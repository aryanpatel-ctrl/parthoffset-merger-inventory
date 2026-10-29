/**
 * Shared kit for the RFQ / Quotation Review / supplier-link break tests (in-memory DB only, sendVia 'manual').
 *   const K = require('./_kit');  beforeAll(K.connect); afterAll(K.disconnect); beforeEach(() => K.fresh({ review: true }));
 */
const request = require('supertest');
const mongoose = require('mongoose');
const db = require('../../helpers/db');
const fx = require('../../helpers/fixtures');
const { api, makeUser, server } = require('../../helpers/http');
const { expectConsistent } = require('../../helpers/invariants');
const Supplier = require('../../../modules/master/models/supplier.model');

const { VendorRFQ, VendorQuote, PurchaseOrder, QuotationReview } = fx.models;

// India dates only
const day = (n) => new Date(Date.now() + n * 864e5).toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' });
const idOf = (v) => String(v?._id || v);
const r6 = (v) => Math.round((Number(v) || 0) * 1e6) / 1e6;

const BUYER_PERMS = ['vendorRFQ_create', 'vendorRFQ_read', 'vendorRFQ_update', 'vendorRFQ_cancel', 'purchaseOrder_read', 'purchaseOrder_update',
  'purchaseOrder_send', 'purchaseOrder_cancel', 'purchaseOrder_delete', 'quotationReview_read', 'materialRequisition_read'];
const REVIEWER_PERMS = ['quotationReview_read', 'quotationReview_approve'];

const K = {
  day, idOf, r6, BUYER_PERMS, REVIEWER_PERMS, models: { VendorRFQ, VendorQuote, PurchaseOrder, QuotationReview }, expectConsistent, Supplier, makeUser, api, fx,
  connect: db.connect,
  disconnect: db.disconnect,
  seq: 0,
};

/** Fresh DB: people, three suppliers; review ON or OFF (a settings row either way) */
K.fresh = async ({ review = false } = {}) => {
  await db.clear();
  K.R = api(await makeUser({ name: 'Requester', superAdmin: true }));
  K.B = api(await makeUser({ name: 'Approver', superAdmin: true }));
  K.SUPER = api(await makeUser({ name: 'Owner', superAdmin: true }));
  K.BUYER = api(await makeUser({ name: 'Buyer', permissions: BUYER_PERMS }));
  K.REV = api(await makeUser({ name: 'Reviewer', permissions: REVIEWER_PERMS }));
  K.REV2 = api(await makeUser({ name: 'ReviewerTwo', permissions: REVIEWER_PERMS }));
  const base = { gstRegistrationType: 'unregistered', state: 'Gujarat', status: 1, itemTypes: ['other'] };
  K.s1 = await Supplier.create({ ...base, supplierName: 'Break Mill One' });
  K.s2 = await Supplier.create({ ...base, supplierName: 'Break Mill Two' });
  K.s3 = await Supplier.create({ ...base, supplierName: 'Break Mill Three' });
  K.base = base;
  await fx.setting('quotation_review_required', review, 'approval');
};

/** Approved advance MR sent for RFQ: lines = [[name, qty, extra?]] */
K.mkMr = async (lines, { send = true } = {}) => {
  const mr = await K.R.ok.post('/inventory/material-requisition', {
    origin: 'advance_purchase', purpose: { category: 'safety_stock', text: 'break test buffer' }, requestingDepartment: 'production', requiredDate: day(12),
    items: lines.map(([itemName, quantity, extra = {}]) => ({ itemType: 'other', itemName, quantity, unit: 'Nos', ...extra })),
  });
  await K.R.ok.post(`/inventory/material-requisition/${mr._id}/submit`);
  await K.B.ok.post(`/inventory/material-requisition/${mr._id}/approve`, { comment: 'approved for the break test' });
  if (send) await K.B.ok.post(`/inventory/material-requisition/${mr._id}/send-for-rfq`);
  return K.R.ok.get(`/inventory/material-requisition/${mr._id}`);
};

K.rfqBody = (mr, lines, suppliers, extra = {}) => ({
  materialRequisition: idOf(mr), validUntil: day(5), suppliers: suppliers.map((s) => ({ supplier: idOf(s) })),
  items: lines.map(([name, quantity, more = {}]) => ({ itemType: 'other', itemName: name, quantity, unit: 'Nos', mrItemIndex: mr.items.findIndex((l) => l.itemName === name), ...more })),
  ...extra,
});

/** A unique item name */
K.name = (label = 'Item') => { K.seq += 1; return `${label} ${K.seq}`; };

/**
 * MR + RFQ (BUYER unless who given) to s1..s3, sent; quotes recorded by staff:
 *   lines = [[name, qty]], quotes = [{ s: 's1', rates: [..], qty?: [..], validUntil? }]
 */
K.rfqWithQuotes = async ({ lines, quotes = [{ s: 's1', rates: [10] }, { s: 's2', rates: [12] }], who = 'BUYER', suppliers = ['s1', 's2', 's3'] } = {}) => {
  const L = lines || [[K.name('Board'), 100]];
  const mr = await K.mkMr(L);
  const rfq = await K[who].ok.post('/inventory/rfq', K.rfqBody(mr, L, suppliers.map((s) => K[s])));
  await K[who].ok.post(`/inventory/rfq/${rfq._id}/send`, { sendVia: 'manual' });
  const recorded = [];
  for (const q of quotes) { // eslint-disable-line no-restricted-syntax
    // eslint-disable-next-line no-await-in-loop
    recorded.push(await K.quote(rfq, K[q.s], L.map(([n, qty], i) => [n, q.qty?.[i] ?? qty, q.rates[i]]), { who, validUntil: q.validUntil }));
  }
  return { mr, rfq: await K.getRfq(rfq), lines: L, quotes: recorded };
};

K.quoteBody = (rfq, s, rows, { validUntil } = {}) => ({
  supplier: idOf(s), validUntil: validUntil || day(30),
  items: rows.map(([name, quotedQty, rate, more = {}]) => ({ rfqItemIndex: rfq.items.findIndex((i) => i.itemName === name), itemName: name, quotedQty, unit: 'Nos', rate, gstPercent: 0, deliveryDays: 3, ...more })),
});
K.quote = async (rfq, s, rows, { who = 'BUYER', validUntil } = {}) => (await K[who].ok.post(`/inventory/rfq/${idOf(rfq)}/quote`, K.quoteBody(rfq, s, rows, { validUntil }))).quote;

K.getRfq = (rfq) => K.SUPER.ok.get(`/inventory/rfq/${idOf(rfq)}`);
K.plan = async (mr) => Object.fromEntries((await K.SUPER.ok.get(`/inventory/material-requisition/${idOf(mr)}/rfq-plan`)).items
  .map((p) => [p.itemName, { need: r6(p.need), toRfq: r6(p.toRfq), rfq: r6(p.rfqQty), po: r6(p.onOrder) }]));

K.sendForReview = async (rfq, who = 'BUYER', body = {}) => {
  const res = await K[who].post(`/inventory/rfq/${idOf(rfq)}/send-for-review`, body);
  if (res.status !== 201) throw new Error(`send-for-review → ${res.status}: ${res.body?.message}`);
  return res.body.data;
};
K.csPost = (who, cs, action, body = {}) => K[who].post(`/inventory/quotation-review/${idOf(cs)}/${action}`, body);
K.csOk = async (who, cs, action, body = {}) => {
  const res = await K.csPost(who, cs, action, body);
  if (res.status >= 400) throw new Error(`CS ${action} → ${res.status}: ${res.body?.message}`);
  return res.body.data;
};
K.getCs = (cs, who = 'REV') => K[who].ok.get(`/inventory/quotation-review/${idOf(cs)}`);

K.sendPo = async (poId, who = 'BUYER') => {
  await K[who].ok.post(`/inventory/purchase-order/${idOf(poId)}/submit`);
  await K[who].ok.post(`/inventory/purchase-order/${idOf(poId)}/send-to-vendor`, { sendVia: 'manual' });
};
K.livePos = (rfq) => PurchaseOrder.find({ linkedRfq: idOf(rfq), status: { $ne: 2 }, poStatus: { $ne: 'cancelled' } }).lean();

/** The supplier entry's quotation link token (staff route; no email) */
K.tokenOf = async (rfq, s) => {
  const entry = (await K.getRfq(rfq)).suppliers.find((e) => idOf(e.supplier) === idOf(s));
  const { url } = await K.SUPER.ok.get(`/inventory/rfq/${idOf(rfq)}/suppliers/${idOf(entry._id)}/link`);
  return url.split('/').pop();
};
K.entryOf = async (rfq, s) => (await K.getRfq(rfq)).suppliers.find((e) => idOf(e.supplier) === idOf(s));

K.portal = {
  get: (token) => request(server).get(`/vendor-quote/api/${token}`).set('Accept', 'application/json'),
  quote: (token, body) => request(server).post(`/vendor-quote/api/${token}/quote`).set('Accept', 'application/json').send(body),
  decline: (token, body) => request(server).post(`/vendor-quote/api/${token}/decline`).set('Accept', 'application/json').send(body),
  extend: (token, body) => request(server).post(`/vendor-quote/api/${token}/extend`).set('Accept', 'application/json').send(body),
};
/** A portal body answering every RFQ line: rows = [[qty, rate]] in RFQ line order */
K.portalBody = (rows, extra = {}) => ({
  validUntil: day(20), contactName: 'Sales desk',
  items: rows.map(([quotedQty, rate], i) => (quotedQty === null ? { rfqItemIndex: i, isAvailable: false } : { rfqItemIndex: i, isAvailable: true, quotedQty, rate, gstPercent: 0, deliveryDays: 3 })),
  ...extra,
});

/** 4xx (never 5xx) */
K.refused = (res, re) => {
  expect({ status: res.status, ok: res.status >= 400 && res.status < 500 }).toEqual({ status: res.status, ok: true });
  if (re) expect([res.body?.message, ...(res.body?.errors || [])].filter(Boolean).join(' | ')).toMatch(re);
  return res;
};
K.noFive = (results) => results.forEach((r) => expect(r.status).toBeLessThan(500));
K.wins = (results) => results.filter((r) => r.status < 300).length;

/** Awards of an RFQ, compact */
K.awardsOf = async (rfq) => (await K.getRfq(rfq)).awards.map((a) => ({ line: a.rfqItemIndex, quote: idOf(a.quote), qty: a.quantity, po: a.purchaseOrder ? idOf(a.purchaseOrder) : null, released: !!a.releasedFrom }));

K.mongoose = mongoose;
module.exports = K;
