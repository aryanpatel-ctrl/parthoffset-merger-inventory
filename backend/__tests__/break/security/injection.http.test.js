/**
 * Security QA (break/security): injection and mass assignment.
 *   1. Mongo operators in query strings (?x[$ne]=), in ?filter= JSON ($where / $expr / status), array params
 *   2. soft-deleted documents never reachable through ?status=2
 *   3. operator objects in JSON bodies
 *   4. mass assignment of server-owned fields (createdBy, requestedBy, approvedBy, status, docstatus, numbers, totals)
 *      on create / update, and whether that can bypass the "own document" rights
 *   5. prototype pollution keys in JSON (staff API and the public supplier form)
 */
jest.mock('nodemailer', () => ({ createTransport: () => ({ sendMail: jest.fn(async () => ({ messageId: 'mock' })), verify: jest.fn(async () => true) }) }));

const mongoose = require('mongoose');
const st = require('supertest');
const db = require('../../helpers/db');
const fx = require('../../helpers/fixtures');
const { api, makeUser, server } = require('../../helpers/http');
const Supplier = require('../../../modules/master/models/supplier.model');
const { postStockMovement } = require('../../../modules/inventory/services/stockLedger.service');
const withTransaction = require('../../../core/utils/withTransaction');

beforeAll(db.connect);
afterAll(db.disconnect);

const day = (n) => new Date(Date.now() + n * 864e5).toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' });
const idOf = (v) => String(v?._id || v);
const MR = () => mongoose.model('MaterialRequisition');

let A; let B; let admin; let other; let supplier; let bin;
let seq = 0;
beforeAll(async () => {
  admin = await makeUser({ name: 'InjAdmin', superAdmin: true });
  A = api(admin);
  B = api(await makeUser({ name: 'InjApprover', superAdmin: true }));
  other = await makeUser({ name: 'Bystander', permissions: [] });
  supplier = await Supplier.create({ supplierName: 'Inj Mill', gstRegistrationType: 'unregistered', state: 'Gujarat', status: 1 });
  bin = await fx.location();
});

const mrBody = (extra = {}) => {
  seq += 1;
  return {
    origin: 'advance_purchase', purpose: { category: 'safety_stock', text: 'security test' }, requestingDepartment: 'production', requiredDate: day(10),
    items: [{ itemType: 'other', itemName: `Inj board ${seq}`, quantity: 10, unit: 'Kg' }], ...extra,
  };
};
const listOf = async (who, query) => {
  const res = await who.get('/inventory/material-requisition', query);
  return { status: res.status, ids: (res.body?.data?.data || res.body?.data || []).map?.((r) => idOf(r)) || [], body: res.body };
};

describe('1. operators in query strings and ?filter=', () => {
  let live; let deleted;
  beforeAll(async () => {
    live = await A.ok.post('/inventory/material-requisition', mrBody());
    deleted = await A.ok.post('/inventory/material-requisition', mrBody());
    await A.ok.delete(`/inventory/material-requisition/${deleted._id}`, { reason: 'security test delete' });
    expect((await MR().findById(deleted._id).lean()).status).toBe(2);
  });

  test('bracket syntax (?search[$regex]=.*, ?mrStatus[$ne]=x) is not parsed into operators (Express 5 "simple" parser)', async () => {
    for (const q of [{ 'search[$regex]': '.*' }, { 'mrStatus[$ne]': 'x' }, { 'filter[$where]': 'sleep(100)' }, { 'status[$ne]': '1' }]) {
      const res = await listOf(A, q); // eslint-disable-line no-await-in-loop
      expect({ q, status: res.status }).toEqual({ q, status: 200 });
      expect(res.ids).not.toContain(idOf(deleted));
    }
  });

  test('?search with regex characters is a literal (no ReDoS / match-all)', async () => {
    const res = await listOf(A, { search: '.*' });
    expect(res.status).toBe(200);
    expect(res.ids).toEqual([]);
    const redos = await listOf(A, { search: '(a+)+$' });
    expect(redos.status).toBe(200);
  });

  test('?filter= with $where / $expr / $function / status / $or-of-status is dropped (never runs, never shows deleted)', async () => {
    const filters = [
      { $where: 'sleep(500) || true' },
      { mrStatus: { $where: '1' } },
      { $expr: { $eq: ['$status', 2] } },
      { status: 2 },
      { $or: [{ status: 2 }] },
      { $and: [{ status: { $in: [0, 1, 2] } }] },
      { 'items.itemName': { $regex: '(a+)+$' } },
      { mrStatus: { $function: { body: 'return true', args: [], lang: 'js' } } },
    ];
    for (const f of filters) {
      const t0 = Date.now();
      const res = await listOf(A, { filter: JSON.stringify(f) }); // eslint-disable-line no-await-in-loop
      expect({ f, status: res.status }).toEqual({ f, status: 200 });
      expect({ f, deletedShown: res.ids.includes(idOf(deleted)) }).toEqual({ f, deletedShown: false });
      expect(Date.now() - t0).toBeLessThan(3000);
    }
    expect((await listOf(A, {})).ids).toContain(idOf(live));
  });

  test('FIXED: ?status=2 never lists soft-deleted MRs (the not-deleted filter always applies)', async () => {
    for (const status of ['2', '02', '2abc']) {
      const res = await listOf(A, { status }); // eslint-disable-line no-await-in-loop
      expect({ status, code: res.status }).toEqual({ status, code: 200 });
      expect({ status, deletedShown: res.ids.includes(idOf(deleted)) }).toEqual({ status, deletedShown: false });
    }
    const reader = api(await makeUser({ name: 'MrReader', permissions: ['materialRequisition_read'] }));
    expect((await listOf(reader, { status: '2' })).ids).not.toContain(idOf(deleted));
    // ?status=1 still filters to active rows
    expect((await listOf(A, { status: '1' })).ids).toContain(idOf(live));
    // Repeated ?status=2&status=2: same
    const rep = await st(server).get('/admin/inventory/material-requisition?status=2&status=2').set('Authorization', `Bearer ${admin.token}`);
    expect(JSON.stringify(rep.body)).not.toContain(idOf(deleted));
  });

  test('ROBUSTNESS (low): repeated params (arrays) on lists without a query validator', async () => {
    // Express parses ?search=a&search=b into an array; lists that read req.query without validateQuery call
    // string methods on it
    const probes = [
      ['/inventory/material-requisition', 'search'],
      ['/inventory/material-requisition', 'sort'],
      ['/inventory/material-requisition', 'join'],
      ['/inventory/gate-entries', 'search'],
      ['/inventory/stock-transfers', 'search'],
      ['/inventory/quotation-review', 'search'],
      ['/inventory/rfq', 'search'],
      ['/inventory/purchase-order', 'search'],
    ];
    const fiveHundreds = [];
    for (const [p, param] of probes) {
      const res = await st(server).get(`/admin${p}?${param}=a&${param}=b`).set('Authorization', `Bearer ${admin.token}`); // eslint-disable-line no-await-in-loop
      if (res.status >= 500) fiveHundreds.push(`${p}?${param}[]`);
    }
    // FIXED: BaseService uses the first value of a repeated sort / join (was a 500: .split on an array)
    expect(fiveHundreds).toEqual([]);
  });

  test('?join= populates only name / userName / email (never password or tokens)', async () => {
    const res = await A.get('/inventory/material-requisition', { join: 'createdBy,updatedBy,requestedBy' });
    expect(res.status).toBe(200);
    expect(JSON.stringify(res.body)).not.toMatch(/"password"|"refreshToken"|"resetToken"|"tokenVersion"/);
  });

  test('?select= / ?fields= are not honoured (no field projection from the client)', async () => {
    const res = await A.get('/inventory/material-requisition', { select: '+password', fields: 'password' });
    expect(res.status).toBe(200);
    expect(JSON.stringify(res.body)).not.toMatch(/"password"/);
  });
});

describe('3. operator objects in JSON bodies', () => {
  test('MR create / update with operator objects in string fields → 400, nothing stored', async () => {
    const bad = await A.post('/inventory/material-requisition', mrBody({ items: [{ itemType: 'other', itemName: { $gt: '' }, quantity: 1, unit: 'Kg' }] }));
    expect(bad.status).toBe(400);
    const mr = await A.ok.post('/inventory/material-requisition', mrBody());
    const upd = await A.put(`/inventory/material-requisition/${mr._id}`, { remarks: { $ne: null } });
    expect(upd.status).toBe(400);
  });

  test('a status selector in the body ({status: {$ne: 2}}) is stripped, not used as a query', async () => {
    const mr = await A.ok.post('/inventory/material-requisition', mrBody());
    const res = await A.put(`/inventory/material-requisition/${mr._id}`, { status: { $ne: 2 }, remarks: 'ok' });
    expect(res.status).toBeLessThan(500);
    expect((await MR().findById(mr._id).lean()).status).toBe(1);
  });
});

describe('4. mass assignment of server-owned fields', () => {
  test('MR create ignores requestedBy / createdBy / approvedBy / mrStatus / requisitionNo / status / docstatus / approvedAt / _id', async () => {
    const forgedId = new mongoose.Types.ObjectId();
    const res = await A.post('/inventory/material-requisition', mrBody({
      _id: String(forgedId), requestedBy: other.id, createdBy: other.id, approvedBy: other.id, mrStatus: 'approved', requisitionNo: 'HACK-0001',
      status: 2, docstatus: 1, approvedAt: new Date().toISOString(), approvalComment: 'self',
    }));
    expect(res.status).toBeLessThan(300);
    const saved = await MR().findById(idOf(res.body.data?.data || res.body.data)).lean();
    expect(String(saved._id)).not.toBe(String(forgedId));
    expect({
      requestedBy: String(saved.requestedBy), createdBy: String(saved.createdBy), approvedBy: saved.approvedBy || null,
      mrStatus: saved.mrStatus, number: saved.requisitionNo === 'HACK-0001', status: saved.status, docstatus: saved.docstatus || 0, approvedAt: saved.approvedAt || null,
    }).toEqual({ requestedBy: admin.id, createdBy: admin.id, approvedBy: null, mrStatus: 'draft', number: false, status: 1, docstatus: 0, approvedAt: null });
  });

  test('MR update cannot move the status, the requester or the number', async () => {
    const mr = await A.ok.post('/inventory/material-requisition', mrBody());
    await A.put(`/inventory/material-requisition/${mr._id}`, { mrStatus: 'approved', requestedBy: other.id, requisitionNo: 'HACK-2', approvedBy: other.id, docstatus: 1 });
    const saved = await MR().findById(mr._id).lean();
    expect({ s: saved.mrStatus, r: String(saved.requestedBy), n: saved.requisitionNo === 'HACK-2', a: saved.approvedBy || null, d: saved.docstatus || 0 })
      .toEqual({ s: 'draft', r: admin.id, n: false, a: null, d: 0 });
  });

  test('PO create ignores poNumber / poStatus / approvedBy / docstatus / totals / createdBy; totals are computed', async () => {
    const mr = await A.ok.post('/inventory/material-requisition', mrBody());
    await A.ok.post(`/inventory/material-requisition/${mr._id}/submit`);
    await B.ok.post(`/inventory/material-requisition/${mr._id}/approve`, { comment: 'approved for the test' });
    await B.post(`/inventory/material-requisition/${mr._id}/send-for-rfq`);
    const res = await A.post('/inventory/purchase-order', {
      supplier: idOf(supplier), materialRequisition: mr._id, expectedDeliveryDate: day(5),
      items: [{ itemType: 'other', itemName: mr.items[0].itemName, quantity: 10, unit: 'Kg', rate: 100, mrItemIndex: 0, amount: 1, taxableAmount: 1 }],
      poNumber: 'HACK-PO', poStatus: 'approved', approvedBy: other.id, approvedAt: new Date().toISOString(), docstatus: 1, totalAmount: 1, subtotal: 1, createdBy: other.id, status: 2,
    });
    expect(res.status).toBeLessThan(300);
    const po = await mongoose.model('PurchaseOrder').findById(idOf(res.body.data?.data || res.body.data)).lean();
    expect({
      number: po.poNumber === 'HACK-PO', poStatus: po.poStatus, approvedBy: po.approvedBy || null, docstatus: po.docstatus || 0, total: po.totalAmount, createdBy: String(po.createdBy), status: po.status,
    }).toEqual({ number: false, poStatus: 'draft', approvedBy: null, docstatus: 0, total: 1000, createdBy: admin.id, status: 1 });
  });

  test('stock adjustment: a forged createdBy cannot be used to approve your own adjustment', async () => {
    await fx.setting('adjustment_approval_threshold', 100, 'approval');
    const { stock: row } = await withTransaction((session) => postStockMovement({
      itemType: 'other', itemName: 'Inj glue', itemCode: 'INJ-GLUE', location: bin._id, batchNumber: 'IG1', unit: 'Kg', qty: 500, rate: 10,
      transactionType: 'opening', referenceType: 'Opening', referenceNumber: 'Opening stock', idempotencyKey: 'inj-opening', userId: fx.userId(), remarks: 'Opening stock',
    }, session));
    const K = await makeUser({ name: 'InjKeeper', permissions: ['stockAdjustment_read', 'stockAdjustment_create', 'stockAdjustment_update', 'stockAdjustment_approve', 'inventoryStock_read'] });
    const k = api(K);
    const adj = await k.ok.post('/inventory/adjustments', {
      adjustmentType: 'decrease', reasonCode: 'damaged', reasonDescription: 'wet drums', createdBy: other.id, approvedBy: other.id, adjustmentStatus: 'approved',
      items: [{ itemType: 'other', itemName: 'Inj glue', inventoryStock: String(row._id), location: String(bin._id), batchNumber: 'IG1', unit: 'Kg', adjustmentQty: -20 }],
    });
    const saved = await mongoose.model('StockAdjustment').findById(adj._id).lean();
    expect({ createdBy: String(saved.createdBy), status: saved.adjustmentStatus }).toEqual({ createdBy: K.id, status: 'draft' });
    await k.ok.post(`/inventory/adjustments/${adj._id}/submit`);
    await k.put(`/inventory/adjustments/${adj._id}`, { createdBy: other.id });
    const approve = await k.post(`/inventory/adjustments/${adj._id}/approve`);
    expect(approve.status).toBe(403);
  });

  test('FIXED: GRN draft edit does not save qualityCheckedBy / qualityCheckDate / qualityCheckNotes from the client (no forged inspector)', async () => {
    const mr = await A.ok.post('/inventory/material-requisition', mrBody());
    await A.ok.post(`/inventory/material-requisition/${mr._id}/submit`);
    await B.ok.post(`/inventory/material-requisition/${mr._id}/approve`, { comment: 'approved for the test' });
    await B.post(`/inventory/material-requisition/${mr._id}/send-for-rfq`);
    const po = await A.ok.post('/inventory/purchase-order', { supplier: idOf(supplier), materialRequisition: mr._id, expectedDeliveryDate: day(5), items: [{ itemType: 'other', itemName: mr.items[0].itemName, quantity: 10, unit: 'Kg', rate: 10, mrItemIndex: 0 }] });
    await A.ok.post(`/inventory/purchase-order/${po._id}/submit`);
    const p = await A.ok.get(`/inventory/purchase-order/${po._id}`);
    if (p.poStatus === 'pending_approval') await B.ok.post(`/inventory/purchase-order/${po._id}/approve`);
    await A.ok.post(`/inventory/purchase-order/${po._id}/send-to-vendor`, { sendVia: 'manual' });
    const grn = await A.ok.post('/inventory/grn', { purchaseOrder: po._id, receiptDate: day(0), items: [{ poItemIndex: 0, receivedQty: 10, storageLocation: idOf(bin) }] });
    const upd = await A.put(`/inventory/grn/${grn._id}`, { qualityCheckedBy: other.id, qualityCheckDate: new Date().toISOString(), qualityCheckNotes: 'Passed by the QC head' });
    // Stripped (2xx) or refused (400): either way never a 500 and nothing forged is stored
    expect(upd.status).toBeLessThan(500);
    const saved = await mongoose.model('GRN').findById(grn._id).lean();
    expect({ by: saved.qualityCheckedBy ? String(saved.qualityCheckedBy) : null, date: saved.qualityCheckDate || null, notes: saved.qualityCheckNotes || null })
      .toEqual({ by: null, date: null, notes: null });
    // QC itself records the real inspector (the forged value does not survive Complete QC)
    await A.ok.post(`/inventory/grn/${grn._id}/submit-qc`);
    await A.ok.post(`/inventory/grn/${grn._id}/complete-qc`, { items: [{ itemIndex: 0, acceptedQty: 10, rejectedQty: 0 }] });
    expect(String((await mongoose.model('GRN').findById(grn._id).lean()).qualityCheckedBy)).toBe(admin.id);
  });
});

describe('5. prototype pollution keys', () => {
  afterEach(() => {
    expect(({}).polluted).toBeUndefined();
    expect(Object.prototype.polluted).toBeUndefined();
  });

  test('__proto__ / constructor.prototype in staff JSON bodies (top level and nested): no pollution, no 500', async () => {
    const raw = (body) => st(server).post('/admin/inventory/material-requisition').set('Authorization', `Bearer ${admin.token}`).set('Content-Type', 'application/json').send(body);
    const base = mrBody();
    const payloads = [
      `{"__proto__":{"polluted":"yes"},${JSON.stringify(base).slice(1)}`,
      `{"constructor":{"prototype":{"polluted":"yes"}},${JSON.stringify(base).slice(1)}`,
      JSON.stringify({ ...base, items: [{ ...base.items[0] }] }).replace('"itemType"', '"__proto__":{"polluted":"yes"},"itemType"'),
      JSON.stringify({ ...base, purpose: { category: 'safety_stock', text: 'x' } }).replace('"category"', '"__proto__":{"polluted":"yes"},"category"'),
    ];
    for (const p of payloads) {
      const res = await raw(p); // eslint-disable-line no-await-in-loop
      expect(res.status).toBeLessThan(500);
    }
    // ?filter= JSON too
    const f = await st(server).get('/admin/inventory/material-requisition').query({ filter: '{"__proto__":{"polluted":"yes"},"constructor":{"prototype":{"polluted":"yes"}}}' }).set('Authorization', `Bearer ${admin.token}`);
    expect(f.status).toBe(200);
  });

  test('__proto__ in the public supplier form payload: no pollution, no 500', async () => {
    const token = 'A'.repeat(43);
    const res = await st(server).post(`/vendor-quote/api/${token}/decline`).set('Content-Type', 'application/json').send('{"__proto__":{"polluted":"yes"},"reason":"cannot supply"}');
    expect(res.status).toBe(404);
    const q = await st(server).post(`/vendor-quote/api/${token}/quote`).field('payload', '{"__proto__":{"polluted":"yes"},"items":[]}');
    expect(q.status).toBeLessThan(500);
  });
});
