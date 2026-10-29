/**
 * Shared builders for the PO "break" tests (not a test file). In-memory DB only (helpers/db), the real Express app
 * (helpers/http), manual sends only (sendVia 'manual'), supplier link tokens read through the buyer's own
 * "supplier link" route. India dates only.
 */
const mongoose = require('mongoose');
const request = require('supertest');
const db = require('../../helpers/db');
const fx = require('../../helpers/fixtures');
const { api, makeUser, server } = require('../../helpers/http');
const { expectConsistent } = require('../../helpers/invariants');
const Supplier = require('../../../modules/master/models/supplier.model');
const { clearGstSettingsCache } = require('../../../modules/inventory/services/gstSettings');

const { PurchaseOrder, MaterialRequisition, GRN, GateEntry } = fx.models;

const day = (n) => new Date(Date.now() + n * 864e5).toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' });
const idOf = (v) => String(v?._id || v);
const r2 = (v) => Math.round((Number(v) || 0) * 100) / 100;

const k = { A: null, B: null, sLocal: null, sTwo: null, sInter: null, sUnreg: null, sComp: null, bin: null, seq: 0 };
const uniq = (base) => { k.seq += 1; return `${base} ${k.seq}`; };

const setup = () => {
  beforeAll(db.connect);
  afterAll(db.disconnect);
  beforeAll(async () => {
    clearGstSettingsCache();
    k.A = api(await makeUser({ name: 'Buyer', superAdmin: true }));
    k.B = api(await makeUser({ name: 'Approver', superAdmin: true }));
    const t = { status: 1, itemTypes: ['other'] };
    k.sLocal = await Supplier.create({ ...t, supplierName: 'Break Local Mill', gstRegistrationType: 'registered', gstNo: '24AAAAA0000A1Z5', state: 'Gujarat' });
    k.sTwo = await Supplier.create({ ...t, supplierName: 'Break Second Mill', gstRegistrationType: 'registered', gstNo: '24BBBBB0000B1Z5', state: 'Gujarat' });
    k.sInter = await Supplier.create({ ...t, supplierName: 'Break Mumbai Mill', gstRegistrationType: 'registered', gstNo: '27CCCCC0000C1Z5', state: 'Maharashtra' });
    k.sUnreg = await Supplier.create({ ...t, supplierName: 'Break Small Trader', gstRegistrationType: 'unregistered', state: 'Gujarat' });
    k.sComp = await Supplier.create({ ...t, supplierName: 'Break Composition Dealer', gstRegistrationType: 'composition', gstNo: '24DDDDD0000D1Z5', state: 'Gujarat' });
    k.bin = await fx.location();
  });
  return k;
};

/** A 4xx answer (never 2xx / 5xx) */
const refused = (res, pattern, status) => {
  if (!(res.status >= 400 && res.status < 500)) {
    throw new Error(`expected a refusal (4xx)${pattern ? ` matching ${pattern}` : ''}, got ${res.status}: ${res.body?.message || String(res.text || '').slice(0, 200)}`);
  }
  if (status) expect(res.status).toBe(status);
  if (pattern) expect(res.body?.errors ? `${res.body.message} ${JSON.stringify(res.body.errors)}` : res.body?.message).toMatch(pattern);
  return res;
};
const okRes = (res) => {
  if (res.status >= 400 || res.body?.status === false) throw new Error(`expected success, got ${res.status}: ${res.body?.message} ${JSON.stringify(res.body?.errors || '')}`);
  return res.body.data;
};

const approvedMr = async (items) => {
  const mr = await k.A.ok.post('/inventory/material-requisition', {
    origin: 'advance_purchase', purpose: { category: 'safety_stock', text: 'break po qa' }, requestingDepartment: 'production',
    requiredDate: day(10), items: items.map(([itemName, quantity]) => ({ itemType: 'other', itemName, quantity, unit: 'Kg' })),
  });
  await k.A.ok.post(`/inventory/material-requisition/${mr._id}/submit`);
  await k.B.ok.post(`/inventory/material-requisition/${mr._id}/approve`, { comment: 'approved for the test' });
  await k.B.post(`/inventory/material-requisition/${mr._id}/send-for-rfq`);
  return k.A.ok.get(`/inventory/material-requisition/${mr._id}`);
};
const getMr = (mr) => k.A.ok.get(`/inventory/material-requisition/${idOf(mr)}`);
const poQtyOf = async (mr) => Object.fromEntries((await getMr(mr)).items.map((l) => [l.itemName, l.poQty || 0]));
const plan = async (mr) => Object.fromEntries((await k.A.ok.get(`/inventory/material-requisition/${idOf(mr)}/rfq-plan`)).items
  .map((p) => [p.itemName, { toRfq: p.toRfq ?? 0, rfq: p.rfqQty ?? 0, po: p.onOrder ?? 0 }]));

/** lines: [itemName, quantity, rate, mrItemIndex?, extra?] */
const poBody = ({ supplier = k.sLocal, mr, lines, ...extra }) => ({
  supplier: idOf(supplier), ...(mr ? { materialRequisition: idOf(mr) } : {}), expectedDeliveryDate: day(7),
  items: lines.map(([itemName, quantity, rate, mrItemIndex, more]) => ({
    itemType: 'other', itemName, quantity, unit: 'Kg', rate, gstPercent: 18,
    ...(mrItemIndex !== undefined && mrItemIndex !== null ? { mrItemIndex } : {}), ...(more || {}),
  })),
  ...extra,
});
const newPo = (body, who = k.A) => who.ok.post('/inventory/purchase-order', body);
const getPo = (po) => k.A.ok.get(`/inventory/purchase-order/${idOf(po)}`);
const rawPo = (po) => PurchaseOrder.findById(idOf(po)).lean();
const lineBody = (l, over = {}) => ({
  _id: idOf(l._id), itemType: l.itemType, itemName: l.itemName, quantity: l.quantity, unit: l.unit, rate: l.rate, gstPercent: l.gstPercent,
  ...(Number.isInteger(l.mrItemIndex) ? { mrItemIndex: l.mrItemIndex } : {}), ...(l.mrItemId ? { mrItemId: idOf(l.mrItemId) } : {}),
  ...over,
});
const send = (po, who = k.A) => who.post(`/inventory/purchase-order/${idOf(po)}/send-to-vendor`, { sendVia: 'manual' });
const sentPo = async (body) => {
  const po = await newPo(body);
  okRes(await send(po));
  return getPo(po);
};
const act = (po, action, body = {}, who = k.A) => who.post(`/inventory/purchase-order/${idOf(po)}/${action}`, body);

const grnBody = (po, lines, extra = {}) => ({
  purchaseOrder: idOf(po), receiptDate: day(0),
  items: lines.map(([line, qty, more]) => ({ poItemId: idOf(line._id), receivedQty: qty, storageLocation: idOf(k.bin), ...(more || {}) })),
  ...extra,
});
const newGrn = (po, lines, extra, who = k.A) => who.post('/inventory/grn', grnBody(po, lines, extra));
/** GRN made, sent to QC, everything accepted → posted */
const receive = async (po, lines, extra) => {
  const grn = okRes(await newGrn(po, lines, extra));
  await k.A.ok.post(`/inventory/grn/${grn._id}/submit-qc`);
  await k.A.ok.post(`/inventory/grn/${grn._id}/complete-qc`, { items: grn.items.map((l, i) => ({ itemIndex: i, acceptedQty: l.receivedQty })) });
  const posted = await k.A.ok.get(`/inventory/grn/${grn._id}`);
  expect(posted.grnStatus).toBe('posted');
  return posted;
};
const gate = (body, who = k.A) => who.post('/inventory/gate-entries', body);

/** The supplier's private link token (through the buyer's "supplier link" route) */
const tokenOf = async (po) => {
  const link = await k.A.ok.get(`/inventory/purchase-order/${idOf(po)}/supplier-link`);
  return String(link.url).split('/').pop();
};
const portal = {
  page: (token) => request(server).get(`/vendor-po/api/${token}`),
  pdf: (token) => request(server).get(`/vendor-po/api/${token}/pdf`),
  // Gone since 2026-10-28 (no supplier answer is taken): kept to prove an old page posting one gets 410
  confirm: (token, body) => request(server).post(`/vendor-po/api/${token}/confirm`).send(body),
  decline: (token, body) => request(server).post(`/vendor-po/api/${token}/decline`).send(body),
};
const counter = async () => (await mongoose.connection.collection('counters').findOne({ name: `purchase_order_${new Date().getFullYear()}` }))?.seq || 0;
const saveSetting = async (key, value) => { await fx.setting(key, value); clearGstSettingsCache(); };

module.exports = {
  k, setup, uniq, refused, okRes, approvedMr, getMr, poQtyOf, plan, poBody, newPo, getPo, rawPo, lineBody, send, sentPo, act,
  grnBody, newGrn, receive, gate, tokenOf, portal, counter, saveSetting, day, idOf, r2, fx, expectConsistent, makeUser, api,
  PurchaseOrder, MaterialRequisition, GRN, GateEntry, Supplier,
};
