/**
 * PERF benchmark (opt-in, PERF=1): template documents made through the REAL API, one chain per stage of the
 * factory flow. seed.js then clones each chain many times (new ids, numbers, papers, suppliers, dates) so the bulk
 * data has exactly the shapes the app itself writes. Not a test file.
 */
const mongoose = require('mongoose');
const fx = require('../helpers/fixtures');
const { api, makeUser } = require('../helpers/http');
const Supplier = require('../../modules/master/models/supplier.model');
const Paper = require('../../modules/master/models/paper.model');

const day = (n) => new Date(Date.now() + n * 864e5).toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' });
const idOf = (v) => String(v?._id || v);

const ctx = {};

/** Template papers: distinctive names so seed.js can swap them for bulk papers inside every string */
const TPL_PAPERS = 5;
const paperName = (p) => `${p.quality} - ${p.gsm} GSM - ${p.mill}`;

const base = async () => {
  ctx.userA = await makeUser({ name: 'Perfstore', superAdmin: true });
  ctx.userB = await makeUser({ name: 'Perfboss', superAdmin: true });
  ctx.A = api(ctx.userA);
  ctx.B = api(ctx.userB);
  ctx.bin = await fx.location({ fullName: 'Main Store - A - 1', locationCode: 'PERF-A1' });
  ctx.bin2 = await fx.location({ fullName: 'Press Side - P - 1', locationCode: 'PERF-P1' });
  const sbase = { gstRegistrationType: 'unregistered', state: 'Gujarat', status: 1, itemTypes: ['paper', 'other'] };
  ctx.suppliers = [];
  for (let i = 1; i <= 3; i += 1) ctx.suppliers.push(await Supplier.create({ ...sbase, supplierName: `TPLSUP${i} Mills` })); // eslint-disable-line no-await-in-loop
  ctx.papers = [];
  for (let i = 1; i <= TPL_PAPERS; i += 1) { // eslint-disable-next-line no-await-in-loop
    ctx.papers.push(await Paper.create({ quality: `TPLQ${i}`, gsm: 300 + i, mill: 'TPLMILL', sizeWidth: '23', sizeLength: '36', stockUom: 'Sheets', purchaseUoms: [{ uom: 'Sheets', conversionFactor: 1 }], hsnCode: '4802', status: 1 }));
  }
  return ctx;
};

const mrLine = (i, quantity) => {
  const p = ctx.papers[i];
  return { itemType: 'paper', item: idOf(p), itemModel: 'Paper', itemName: paperName(p), quantity, unit: 'Sheets' };
};

let seq = 0;
const newMr = async (lines = 4) => {
  seq += 1;
  const items = Array.from({ length: lines }, (_, i) => mrLine(i, 1000 * (i + 1)));
  return ctx.A.ok.post('/inventory/material-requisition', {
    origin: 'advance_purchase', purpose: { category: 'safety_stock', text: `perf template ${seq}` }, requestingDepartment: 'production',
    requiredDate: day(10), remarks: 'TPLMR', items,
  });
};
const getMr = (id) => ctx.A.ok.get(`/inventory/material-requisition/${idOf(id)}`);
const submit = (mr) => ctx.A.ok.post(`/inventory/material-requisition/${idOf(mr)}/submit`);
const approveAll = async (mr) => {
  const m = await getMr(mr);
  await ctx.B.ok.post(`/inventory/material-requisition/${idOf(mr)}/review-lines`, { lines: m.items.map((l) => ({ lineId: idOf(l._id), decision: 'approved' })) });
};
const sendForRfq = async (mr) => {
  const m = await getMr(mr);
  await ctx.B.ok.post(`/inventory/material-requisition/${idOf(mr)}/send-for-rfq`, { lineIds: m.items.map((l) => idOf(l._id)) });
};
const approvedSentMr = async (lines = 4) => {
  const mr = await newMr(lines);
  await submit(mr);
  await approveAll(mr);
  await sendForRfq(mr);
  return getMr(mr);
};

const newRfq = async (mr) => {
  const rfq = await ctx.A.ok.post('/inventory/rfq', {
    materialRequisition: idOf(mr), validUntil: day(5), suppliers: ctx.suppliers.map((s) => ({ supplier: idOf(s) })),
    items: mr.items.map((l, i) => ({ itemType: l.itemType, item: idOf(l.item), itemModel: 'Paper', itemName: l.itemName, quantity: l.quantity, unit: l.unit, mrItemIndex: i })),
  });
  await ctx.A.ok.post(`/inventory/rfq/${idOf(rfq)}/send`, { sendVia: 'manual' });
  return ctx.A.ok.get(`/inventory/rfq/${idOf(rfq)}`);
};
const quoteAll = async (rfq) => {
  const quotes = [];
  for (const [k, s] of ctx.suppliers.entries()) { // eslint-disable-line no-restricted-syntax
    // eslint-disable-next-line no-await-in-loop
    const { quote } = await ctx.A.ok.post(`/inventory/rfq/${idOf(rfq)}/quote`, {
      supplier: idOf(s), validUntil: day(30),
      items: rfq.items.map((l, i) => ({ rfqItemIndex: i, itemName: l.itemName, quotedQty: l.quantity, unit: l.unit, rate: 2 + k + i, gstPercent: 12, deliveryDays: 3 + k })),
    });
    quotes.push(quote);
  }
  return quotes;
};
const setReview = (on) => fx.setting('quotation_review_required', on, 'approval');
const sendForReview = async (rfq) => (await ctx.A.post(`/inventory/rfq/${idOf(rfq)}/send-for-review`, { remarks: 'compare' })).body.data;
const csSelect = (cs, quote) => ctx.B.ok.post(`/inventory/quotation-review/${idOf(cs)}/select`, { quoteId: idOf(quote), selectionReason: 'lowest' });
const csSendForPo = async (cs) => ctx.B.ok.post(`/inventory/quotation-review/${idOf(cs)}/send-for-po`);
const sendPo = async (po) => {
  await ctx.A.ok.post(`/inventory/purchase-order/${idOf(po)}/submit`);
  const p = await ctx.A.ok.get(`/inventory/purchase-order/${idOf(po)}`);
  if (p.poStatus === 'pending_approval') await ctx.B.ok.post(`/inventory/purchase-order/${idOf(po)}/approve`, { comment: 'ok' });
  if (!['sent_to_vendor', 'acknowledged'].includes((await ctx.A.ok.get(`/inventory/purchase-order/${idOf(po)}`)).poStatus)) {
    await ctx.A.ok.post(`/inventory/purchase-order/${idOf(po)}/send-to-vendor`, { sendVia: 'manual' });
  }
  return ctx.A.ok.get(`/inventory/purchase-order/${idOf(po)}`);
};
/** A direct PO for some MR lines (index list), sent to the supplier */
const directPo = async (mr, idxs, supplier = ctx.suppliers[0]) => {
  const po = await ctx.A.ok.post('/inventory/purchase-order', {
    supplier: idOf(supplier), materialRequisition: idOf(mr), expectedDeliveryDate: day(5), modeOfTransport: 'road',
    items: idxs.map((i) => { const l = mr.items[i]; return { itemType: 'paper', item: idOf(l.item), itemModel: 'Paper', itemName: l.itemName, quantity: l.quantity, unit: 'Sheets', rate: 3 + i, gstPercent: 12, mrItemIndex: i }; }),
  });
  return sendPo(po);
};
let batchSeq = 0;
/** GRN over the PO's lines (fraction of each pending qty), QC accepts all → posted */
const receive = async (po, frac = 1, bin = ctx.bin) => {
  const items = po.items.map((l, i) => {
    batchSeq += 1;
    return { poItemIndex: i, receivedQty: Math.round((l.pendingQty ?? l.quantity) * frac), storageLocation: idOf(bin), batchNumber: `TPLB${batchSeq}X` };
  }).filter((l) => l.receivedQty > 0);
  batchSeq += 1;
  const grn = await ctx.A.ok.post('/inventory/grn', { purchaseOrder: idOf(po), receiptDate: day(0), challanNumber: `TPLCH${batchSeq}X`, items });
  await ctx.A.ok.post(`/inventory/grn/${grn._id}/submit-qc`);
  await ctx.A.ok.post(`/inventory/grn/${grn._id}/complete-qc`, { items: grn.items.map((l, i) => ({ itemIndex: i, acceptedQty: l.receivedQty })) });
  return ctx.A.ok.get(`/inventory/grn/${grn._id}`);
};
const issue = async (mr, idxs, qtyEach) => {
  const mi = await ctx.A.ok.post('/inventory/material-issue', {
    issueDate: day(0), issuedTo: ctx.userA.id,
    items: idxs.map((i) => { const l = mr.items[i]; return { itemType: 'paper', item: idOf(l.item), itemModel: 'Paper', itemName: l.itemName, issuedQty: qtyEach, unit: "Sheets" }; }),
  });
  await ctx.A.ok.post(`/inventory/material-issue/${mi._id}/issue`);
  return mi;
};
const transfer = async (stockRow, quantity) => {
  const t = await ctx.A.ok.post('/inventory/stock-transfers', { purpose: 'transfer', fromLocation: idOf(ctx.bin), toLocation: idOf(ctx.bin2), items: [{ inventoryStock: idOf(stockRow), quantity }] });
  await ctx.A.ok.post(`/inventory/stock-transfers/${t._id}/submit`);
  return t;
};

/**
 * The template chains. Each returns nothing; seed.js diffs the collections before/after to find its documents.
 * `clones` is how many copies seed.js makes (the volume mix).
 */
const TEMPLATES = [
  { name: 'mrDraft', clones: 120, run: async () => { await newMr(3); } },
  { name: 'mrSubmitted', clones: 180, run: async () => { await submit(await newMr(4)); } },
  { name: 'mrApproved', clones: 100, run: async () => { const mr = await newMr(5); await submit(mr); await approveAll(mr); } },
  { name: 'mrSentForRfq', clones: 100, run: async () => { await approvedSentMr(2); } },
  { name: 'rfqSent', clones: 250, run: async () => { await newRfq(await approvedSentMr(3)); } },
  { name: 'rfqQuoted', clones: 250, run: async () => { await quoteAll(await newRfq(await approvedSentMr(4))); } },
  { name: 'csPending', clones: 150, run: async () => { await setReview(true); const rfq = await newRfq(await approvedSentMr(3)); await quoteAll(rfq); await sendForReview(rfq); await setReview(false); } },
  { name: 'csSelected', clones: 100, run: async () => { await setReview(true); const rfq = await newRfq(await approvedSentMr(3)); const q = await quoteAll(rfq); const cs = await sendForReview(rfq); await csSelect(cs, q[0]); await setReview(false); } },
  { name: 'csDraftPo', clones: 150, run: async () => { await setReview(true); const rfq = await newRfq(await approvedSentMr(4)); const q = await quoteAll(rfq); const cs = await sendForReview(rfq); await csSelect(cs, q[0]); await csSendForPo(cs); await setReview(false); } },
  { name: 'csPoSent', clones: 100, run: async () => { await setReview(true); const rfq = await newRfq(await approvedSentMr(3)); const q = await quoteAll(rfq); const cs = await sendForReview(rfq); await csSelect(cs, q[0]); const r = await csSendForPo(cs); await sendPo(r.purchaseOrders[0]); await setReview(false); } },
  {
    name: 'rfqPoReceived', clones: 500, run: async () => {
      const mr = await approvedSentMr(3);
      const rfq = await newRfq(mr);
      const q = await quoteAll(rfq);
      await ctx.A.ok.post(`/inventory/rfq/${idOf(rfq)}/select-quote`, { quoteId: idOf(q[0]), selectionReason: 'cheapest' });
      const made = await ctx.A.ok.post(`/inventory/rfq/${idOf(rfq)}/generate-po`);
      let po = await sendPo(made.purchaseOrders[0]);
      await receive(po, 0.5);
      po = await ctx.A.ok.get(`/inventory/purchase-order/${idOf(po)}`);
      await receive(po, 1);
      const m = await getMr(mr);
      await issue(m, [0, 1, 2], 100);
      await issue(m, [0, 1, 2], 150);
      await issue(m, [0, 1], 50);
    },
  },
  {
    name: 'directPoReceived', clones: 900, run: async () => {
      const mr = await approvedSentMr(4);
      const po1 = await directPo(mr, [0, 1], ctx.suppliers[0]);
      const po2 = await directPo(mr, [2, 3], ctx.suppliers[1]);
      await receive(po1, 1);
      await receive(po2, 1);
      const m = await getMr(mr);
      await issue(m, [0, 1, 2, 3], 100);
      await issue(m, [0, 1, 2, 3], 200);
      await issue(m, [0, 1, 2, 3], 150);
      await issue(m, [0, 2, 3], 50);
      // more small issues: ~40,000 ledger rows over the whole mix
      await issue(m, [0, 1, 2, 3], 40);
      await issue(m, [0, 1, 2, 3], 30);
      await issue(m, [1, 2, 3], 60);
      const row = await fx.models.InventoryStock.findOne({ itemName: m.items[0].itemName, location: ctx.bin._id, status: 1, quantity: { $gte: 100 } }).sort({ quantity: -1 }).lean();
      await transfer(row, 100);
    },
  },
];

module.exports = { base, ctx, TEMPLATES, paperName, day, idOf, approvedSentMr, newMr, submit, approveAll, sendForRfq, newRfq, quoteAll, setReview, sendForReview, csSelect, csSendForPo, sendPo, directPo, receive, issue, transfer, getMr, mongoose };
