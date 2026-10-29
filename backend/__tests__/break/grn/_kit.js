/**
 * Shared builders for the GRN / QC / purchase return / debit note break tests (not a test file itself).
 * In-memory database only (helpers/db), the real Express app (helpers/http), manual sending (no email / WhatsApp).
 * Dates are India dates (Asia/Kolkata).
 */
const request = require('supertest');
const db = require('../../helpers/db');
const fx = require('../../helpers/fixtures');
const { api, makeUser, server } = require('../../helpers/http');
const { expectConsistent } = require('../../helpers/invariants');
const Supplier = require('../../../modules/master/models/supplier.model');
const Paper = require('../../../modules/master/models/paper.model');

const { InventoryStock, InventoryLocation, InventoryTransaction, PurchaseReturn, MaterialRequisition, DebitNote, PurchaseOrder, GRN } = fx.models;

const day = (n) => new Date(Date.now() + n * 864e5).toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' });
const idOf = (v) => String(v?._id || v);
const r2 = (v) => Math.round((Number(v) || 0) * 100) / 100;

const ctx = { A: null, B: null, supplier: null, bin: null, seq: 0, users: {} };

const setup = () => {
  beforeAll(db.connect);
  afterAll(db.disconnect);
  beforeAll(async () => {
    ctx.Auser = await makeUser({ name: 'Store', superAdmin: true });
    ctx.Buser = await makeUser({ name: 'Manager', superAdmin: true });
    ctx.A = api(ctx.Auser);
    ctx.B = api(ctx.Buser);
    ctx.supplier = await Supplier.create({
      supplierName: 'Break Mill', gstRegistrationType: 'registered', gstNo: '24AAAAA0000A1Z5', state: 'Gujarat',
      email: 'break@mill.test', officeAddress: 'Mill Road 1, Ahmedabad', status: 1, itemTypes: ['other', 'paper'],
    });
    ctx.bin = await fx.location();
  });
  return ctx;
};

/** A refusal: 4xx (never a 500) with a message matching `pattern` */
const refused = (res, pattern, status) => {
  expect({ status: res.status, message: res.body?.message }).toEqual({ status: status || expect.any(Number), message: expect.stringMatching(pattern || /./) });
  expect(res.status).toBeGreaterThanOrEqual(400);
  expect(res.status).toBeLessThan(500);
};

const poOf = (po) => ctx.A.ok.get(`/inventory/purchase-order/${idOf(po)}`);
const poLine = async (po, i = 0) => (await poOf(po)).items[i];
const prOf = (pr) => ctx.A.ok.get(`/inventory/purchase-return/${idOf(pr)}`);
const grnOf = (grn) => ctx.A.ok.get(`/inventory/grn/${idOf(grn)}`);
const dnOf = (dn) => ctx.A.ok.get(`/inventory/debit-note/${idOf(dn)}`);
const line = (pr, part, i = 0) => [{ lineId: idOf(pr.items[i]._id), ...part }];
const tokenOf = async (pr) => String((await ctx.A.ok.get(`/inventory/purchase-return/${idOf(pr)}/supplier-link`)).url).split('/').filter(Boolean).pop();
const portalDecide = (token, body) => request(server).post(`/vendor-return/api/${token}/decision`).send(body);

const quarantineBin = () => InventoryLocation.findOne({ locationType: 'quarantine' }).lean();
/** usable (in the test bin), quarantine and total value of an item across its stock rows */
const totals = async (itemName) => {
  const q = await quarantineBin();
  const rows = await InventoryStock.find({ itemName, status: 1 }).lean();
  const sum = (filter) => r2(rows.filter(filter).reduce((t, r) => t + (r.quantity || 0), 0));
  return {
    usable: sum((r) => String(r.location) === String(ctx.bin._id)),
    quarantine: sum((r) => q && String(r.location) === String(q._id)),
    value: r2(rows.reduce((t, r) => t + (r.value || 0), 0)),
  };
};
const ledgerOfGrn = (grnId) => InventoryTransaction.find({ referenceType: 'GRN', referenceId: grnId }).lean();

const sendPo = async (po) => {
  const { A, B } = ctx;
  await A.ok.post(`/inventory/purchase-order/${idOf(po)}/submit`);
  if ((await poOf(po)).poStatus === 'pending_approval') await B.ok.post(`/inventory/purchase-order/${idOf(po)}/approve`);
  await A.ok.post(`/inventory/purchase-order/${idOf(po)}/send-to-vendor`, { sendVia: 'manual' });
};

/**
 * Approved advance MR -> PO for it, sent. lines: [{ quantity, rate, gstPercent, unit, itemName }] (one MR line each).
 * Returns { mr, po, itemName(s) }.
 */
const sentPo = async ({ quantity = 100, rate = 10, gstPercent = 18, freight = 0, lines = null, supplier = null } = {}) => {
  const { A, B } = ctx;
  ctx.seq += 1;
  const defs = (lines || [{ quantity, rate, gstPercent }]).map((l, i) => ({ unit: 'Kg', itemName: `Break board ${ctx.seq}${i ? `-${i}` : ''}`, gstPercent, ...l }));
  const mr = await A.ok.post('/inventory/material-requisition', {
    origin: 'advance_purchase', purpose: { category: 'safety_stock', text: 'buffer' }, requestingDepartment: 'production',
    requiredDate: day(10), items: defs.map((d) => ({ itemType: 'other', itemName: d.itemName, quantity: d.quantity, unit: d.unit })),
  });
  await A.ok.post(`/inventory/material-requisition/${mr._id}/submit`);
  await B.ok.post(`/inventory/material-requisition/${mr._id}/approve`, { comment: 'approved for the test' });
  await B.post(`/inventory/material-requisition/${mr._id}/send-for-rfq`);
  const po = await A.ok.post('/inventory/purchase-order', {
    supplier: idOf(supplier || ctx.supplier), materialRequisition: mr._id, expectedDeliveryDate: day(5), freightCharges: freight,
    items: defs.map((d, i) => ({ itemType: 'other', itemName: d.itemName, quantity: d.quantity, unit: d.unit, rate: d.rate, gstPercent: d.gstPercent, hsnCode: '4810', mrItemIndex: i })),
  });
  await sendPo(po);
  return { mr, po: await poOf(po), itemName: defs[0].itemName, itemNames: defs.map((d) => d.itemName) };
};

/** Paper stocked in Sheets bought in Ream (1 Ream = 500 Sheets), PO sent (no MR) */
const reamPo = async ({ quantity = 10, rate = 2000 } = {}) => {
  ctx.seq += 1;
  const paper = await Paper.create({ quality: `Break Ream ${ctx.seq}`, gsm: 300, stockUom: 'Sheets', purchaseUoms: [{ uom: 'Ream', conversionFactor: 500 }], status: 1 });
  const itemName = `Break Ream ${ctx.seq} - 300 GSM`;
  const po = await ctx.A.ok.post('/inventory/purchase-order', {
    supplier: idOf(ctx.supplier), expectedDeliveryDate: day(5),
    items: [{ itemType: 'paper', item: idOf(paper), itemModel: 'Paper', itemName, quantity, unit: 'Ream', rate, gstPercent: 12 }],
  });
  await sendPo(po);
  return { po: await poOf(po), itemName, paper };
};

const grnBody = (po, qty, extra = {}, i = 0) => ({ purchaseOrder: idOf(po), receiptDate: day(0), items: [{ poItemIndex: i, receivedQty: qty, storageLocation: idOf(ctx.bin), batchNumber: `BB${ctx.seq}`, ...extra }] });
const draftGrn = (po, qty, extra = {}, who = ctx.A) => who.ok.post('/inventory/grn', grnBody(po, qty, extra));
const qcBody = (accepted, rejected, extra = {}) => ({ items: [{ itemIndex: 0, acceptedQty: accepted, rejectedQty: rejected, ...(rejected ? { rejectionReasonCode: 'physical_damage' } : {}), ...extra }] });
const grnInQc = async (po, qty, extra = {}) => {
  const grn = await draftGrn(po, qty, extra);
  await ctx.A.ok.post(`/inventory/grn/${grn._id}/submit-qc`);
  return grn;
};
/** One GRN on the PO: qty received, rejected of it rejected at QC; posted in the same action (super admin) */
const receive = async (po, qty, rejected = 0, extra = {}) => {
  const grn = await grnInQc(po, qty, extra);
  await ctx.B.ok.post(`/inventory/grn/${grn._id}/complete-qc`, qcBody(qty - rejected, rejected));
  const posted = await grnOf(grn);
  expect(posted.grnStatus).toBe('posted');
  return { grn: posted, pr: posted.purchaseReturn ? await prOf(posted.purchaseReturn) : null };
};
/** Approved MR -> PO sent -> GRN `quantity` with `rejected` rejected, posted; the return */
const rejectedDelivery = async ({ quantity = 100, rejected = 30, rate = 10, freight = 0, gstPercent = 18 } = {}) => {
  const { mr, po, itemName } = await sentPo({ quantity, rate, freight, gstPercent });
  const { grn, pr } = await receive(po, quantity, rejected);
  return { mr, po, grn, pr, itemName };
};

const step = (label) => expectConsistent(label);

module.exports = {
  ctx, setup, refused, day, idOf, r2, poOf, poLine, prOf, grnOf, dnOf, line, tokenOf, portalDecide, quarantineBin, totals, ledgerOfGrn,
  sendPo, sentPo, reamPo, grnBody, draftGrn, qcBody, grnInQc, receive, rejectedDelivery, step, fx, makeUser, api, server,
  models: { InventoryStock, InventoryLocation, InventoryTransaction, PurchaseReturn, MaterialRequisition, DebitNote, PurchaseOrder, GRN, Paper, Supplier },
};
