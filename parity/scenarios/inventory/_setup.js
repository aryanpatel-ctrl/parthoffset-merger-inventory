/**
 * Shared steps of the inventory (buying) scenarios, all through the API as the screens call it.
 * Masters: the order-flow masters (Art Card 300 GSM paper in Sheets, bought by the Ream of 500 Sheets; CMYK process
 * inks in Kg), a store bin, and three suppliers of paper and ink:
 *   local    registered in Gujarat (our state: CGST + SGST)
 *   outside  registered in Maharashtra (another state: IGST)
 *   small    unregistered in Gujarat (charges no GST)
 * Job: 12,000 cartons at 6 UPS = 2,000 sheets of paper + 1 Kg of each process ink (orderFlow/_chain.js).
 */
import { idOf, rowsOf } from '../../lib/client.js';
import { masters as orderMasters, orderToArtWork, jobSheetOf, jobCardOf, mrOf } from '../orderFlow/_chain.js';

export const PAPER = 'Art Card - 300 GSM - ITC';
export const INKS = ['Process Cyan', 'Process Magenta', 'Process Yellow', 'Process Black'];
export const SHEETS_PER_REAM = 500;

/** A calendar day n days from today, India time (YYYY-MM-DD), as the forms send it */
export const day = (n) => new Date(Date.now() + n * 864e5).toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' });

/** A GSTIN with its check character (state code + PAN + entity + Z): accepted by a strict GSTIN check too */
const CH = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ';
export const gstin = (first14) => {
  let sum = 0;
  [...first14].forEach((c, i) => { const p = CH.indexOf(c) * (i % 2 ? 2 : 1); sum += Math.floor(p / 36) + (p % 36); });
  return first14 + CH[(36 - (sum % 36)) % 36];
};

/** { status, message } of any answer: what a refusal says */
export const answer = (res) => ({ status: res.status, message: res.body?.message ?? null });

const SUPPLIERS = {
  local: { supplierName: 'Parity Papers Ahmedabad', gstRegistrationType: 'registered', gstNo: gstin('24AAACP1234A1Z'), state: { name: 'Gujarat', iso2: 'GJ' }, city: { name: 'Ahmedabad' }, email: 'patelaryan2707+papers-ahmedabad-example-com@gmail.com', phoneNo: '9876500001' },
  outside: { supplierName: 'Parity Mills Mumbai', gstRegistrationType: 'registered', gstNo: gstin('27AAACM5678B1Z'), state: { name: 'Maharashtra', iso2: 'MH' }, city: { name: 'Mumbai' }, email: 'patelaryan2707+mills-mumbai-example-com@gmail.com', phoneNo: '9876500002' },
  small: { supplierName: 'Parity Traders Vadodara', gstRegistrationType: 'unregistered', state: { name: 'Gujarat', iso2: 'GJ' }, city: { name: 'Vadodara' }, email: 'patelaryan2707+traders-vadodara-example-com@gmail.com', phoneNo: '9876500003' },
};

/** The masters the buying scenarios need, made through the master screens' APIs */
export const masters = async (t) => {
  const m = await orderMasters(t);
  // The paper is stocked in Sheets and bought by the Ream (purchase unit on the paper master)
  await t.api.ok.put(`/paper/${idOf(m.paper)}`, { purchaseUoms: [{ uom: 'Ream', conversionFactor: SHEETS_PER_REAM }] });
  const inks = rowsOf(await t.api.ok.get('/ink-and-chemical?limit=50'));
  const ink = Object.fromEntries(INKS.map((n) => [n, inks.find((i) => i.materialName === n)]));
  const store = await t.api.ok.post('/inventory/locations', { warehouse: 'Parity Store', zone: 'A', rack: '1', locationCode: 'PAR-A1', locationType: 'warehouse' });
  const suppliers = {};
  for (const [key, s] of Object.entries(SUPPLIERS)) {
    suppliers[key] = await t.api.ok.post('/supplier', { ...s, country: { name: 'India', iso2: 'IN' }, itemTypes: ['paper', 'ink'] });
  }
  return { ...m, ink, store, suppliers };
};

/** A stock line of the paper / an ink in the store bin (for a stock adjustment) */
export const paperStock = (m, qty, batchNumber, rate = 4) => ({
  itemType: 'paper', item: idOf(m.paper), itemModel: 'Paper', itemName: PAPER, location: idOf(m.store), batchNumber, unit: 'Sheets', adjustmentQty: qty, rate,
});
export const inkStock = (m, name, qty, batchNumber, rate = 450) => ({
  itemType: 'ink', item: idOf(m.ink[name]), itemModel: 'InkAndChemical', itemName: name, location: idOf(m.store), batchNumber, unit: 'Kg', adjustmentQty: qty, rate,
});

/**
 * A stock adjustment made, submitted, approved when it waits for approval (second user) and posted, as the
 * Stock Adjustment screen does. Answers the first refusal ({ step, status, message }) or the posted figures.
 */
export const adjust = async (t, lines, { type = 'increase', reasonCode = 'found', reason = 'stock found in the store' } = {}) => {
  const made = await t.api.post('/inventory/adjustments', { adjustmentType: type, reasonCode, reasonDescription: reason, items: lines });
  if (made.status >= 400) return { step: 'create', ...answer(made) };
  const id = idOf(made.body.data);
  const submitted = await t.api.post(`/inventory/adjustments/${id}/submit`);
  if (submitted.status >= 400) return { step: 'submit', ...answer(submitted) };
  if (submitted.body?.data?.adjustmentStatus === 'pending_approval') {
    const approved = await t.approver.post(`/inventory/adjustments/${id}/approve`);
    if (approved.status >= 400) return { step: 'approve', ...answer(approved) };
  }
  const posted = await t.api.post(`/inventory/adjustments/${id}/post`);
  if (posted.status >= 400) {
    const after = await t.api.ok.get(`/inventory/adjustments/${id}`);
    return { step: 'post', ...answer(posted), adjustmentStatus: after.adjustmentStatus };
  }
  const doc = posted.body.data;
  return { step: 'posted', adjustmentStatus: doc.adjustmentStatus, lines: (doc.items || []).map((l) => ({ item: l.itemName, before: l.systemQty, after: l.newQty, rate: l.rate, value: l.value })) };
};

/** On hand / reserved / free of an item, as the MR form shows it for a new line */
export const freeStock = async (t, itemType, item) => {
  const s = await t.api.ok.get(`/inventory/material-requisition/free-stock?itemType=${itemType}&item=${idOf(item)}`);
  return { onHand: s.onHand, reserved: s.reserved, free: s.free, reservedFor: (s.reservedFor || []).map((h) => ({ mr: h.requisitionNo, qty: h.qty })).sort((a, b) => a.mr.localeCompare(b.mr)) };
};

/** Order → SOB → ArtWork → Job Sheet → Job Card (12,000 cartons at 6 UPS = 2,000 sheets) */
export const jobCard = async (t, m, { quantity = 12000 } = {}) => {
  const o = await orderToArtWork(t, m, { quantity });
  const sheet = await jobSheetOf(t, m, [o], { quantity });
  return jobCardOf(t, sheet);
};

/** The Job Card's MR (draft): paper + the process inks */
export const jobCardMr = async (t, m, opts) => mrOf(t, await jobCard(t, m, opts));

export const mrPath = (mr) => `/inventory/material-requisition/${idOf(mr)}`;
export const getMr = (t, mr) => t.api.ok.get(mrPath(mr));
export const lineId = (mr, name) => idOf(mr.items.find((l) => l.itemName === name)._id);

/** Inventory › Review: a decision per line { itemName: { decision, approvedQty?, reason? } }, by the approver */
export const decide = async (t, mr, decisions, who = t.approver) => {
  const fresh = await getMr(t, mr);
  return who.post(`${mrPath(mr)}/review-lines`, {
    lines: Object.entries(decisions).map(([name, d]) => ({ lineId: lineId(fresh, name), ...d })),
  });
};

/** Every line approved as asked */
export const approveAll = (mr) => Object.fromEntries(mr.items.map((l) => [l.itemName, { decision: 'approved' }]));

/** Send for RFQ (Review step 3), all waiting lines or the named ones */
export const sendForRfq = async (t, mr, names = null) => {
  const fresh = await getMr(t, mr);
  return t.approver.post(`${mrPath(mr)}/send-for-rfq`, names ? { lineIds: names.map((n) => lineId(fresh, n)) } : {});
};

/** The MR's plan per line, as the MR / Review / RFQ screens show it (GET /:id/rfq-plan) */
export const planOf = async (t, mr) => {
  const plan = await t.api.ok.get(`${mrPath(mr)}/rfq-plan`);
  return plan.items.map((p) => ({
    item: p.itemName, unit: p.unit, asked: p.quantity, decision: p.review?.decision || null, approved: p.review?.approvedQty ?? null,
    available: p.availableStock, reserved: p.reservedQty, free: p.freeStock, need: p.need, inRfq: p.rfqQty, onOrder: p.onOrder,
    toBuy: p.toBuy, toRfq: p.toRfq, waitingForSend: !!p.sendPending,
  }));
};
/** Plan figures below zero ("item: figure"), for the rule that none ever is */
export const negatives = (plan) => plan.flatMap((p) => ['available', 'reserved', 'free', 'need', 'inRfq', 'onOrder', 'toBuy', 'toRfq']
  .filter((f) => Number(p[f]) < 0).map((f) => `${p.item}: ${f}`));

/** One line of the plan */
export const planLine = async (t, mr, name) => (await planOf(t, mr)).find((p) => p.item === name);

/** The MR's own status fields (what the MR page and Inventory › Review show) */
export const mrState = (mr) => ({
  mr: mr.requisitionNo, status: mr.mrStatus, waitingForSend: !!mr.awaitingRfqSend, rejectedOpen: mr.rejectedOpen || 0,
  history: (mr.reviewHistory || []).map((h) => h.action),
});

/** The decisions and the figures frozen with them, per line */
export const decisionsOf = (mr) => mr.items.map((l) => ({
  item: l.itemName, asked: l.quantity, decision: l.review?.decision || null, approved: l.review?.approvedQty ?? null, reason: l.review?.reason || null,
  atReview: l.stockAtReview ? { available: l.stockAtReview.available, toRfq: l.stockAtReview.toRfq } : null,
}));

/** A Job Card MR submitted and approved line by line (default: everything as asked) */
export const approvedJobCardMr = async (t, m, decisions = null) => {
  const mr = await jobCardMr(t, m);
  await t.api.ok.post(`${mrPath(mr)}/submit`);
  const res = await decide(t, mr, decisions || approveAll(mr));
  if (res.status >= 400) throw new Error(`review → ${res.status}: ${res.body?.message}`);
  return getMr(t, mr);
};

/** A Job Card MR approved as asked and sent for RFQ (nothing in stock: every line waits to be bought) */
export const mrSentForRfq = async (t, m) => {
  const mr = await approvedJobCardMr(t, m);
  const sent = await sendForRfq(t, mr);
  if (sent.status >= 400) throw new Error(`send for RFQ → ${sent.status}: ${sent.body?.message}`);
  return getMr(t, mr);
};

/** The RFQ list's "Waiting for RFQ" rows of an MR (one per item type): [{ itemType, items }] */
export const waitingRows = async (t, mr) => rowsOf(await t.api.ok.get('/inventory/rfq?rfqStatus=waiting_for_rfq&limit=100'))
  .filter((r) => idOf(r.materialRequisition?._id || r.materialRequisition) === idOf(mr))
  .map((r) => ({ itemType: r.itemType, items: r.itemsToRfq }))
  .sort((a, b) => a.itemType.localeCompare(b.itemType));

// ------------------------------------------------------------------------------------------------ RFQ and quotes
/** RFQ lines of the MR: the paper in Ream (reams of 500 Sheets), the inks in Kg */
export const paperRfqLine = (m, mr, reams) => ({ itemType: 'paper', item: idOf(m.paper), itemModel: 'Paper', itemName: PAPER, quantity: reams, unit: 'Ream', mrItemId: lineId(mr, PAPER) });
export const inkRfqLines = (m, mr, names = INKS) => names.map((n) => ({ itemType: 'ink', item: idOf(m.ink[n]), itemModel: 'InkAndChemical', itemName: n, quantity: 1, unit: 'Kg', mrItemId: lineId(mr, n) }));

/** The Create RFQ form's body: the MR's lines to these suppliers, our payment terms */
export const rfqBody = (mr, items, suppliers, extra = {}) => ({
  materialRequisition: idOf(mr), validUntil: day(7), suppliers: suppliers.map((s) => ({ supplier: idOf(s) })), items, paymentTerms: 'net_45', ...extra,
});

/** An RFQ made and sent (manual: the buyer shares the links himself) */
export const sentRfq = async (t, mr, items, suppliers, extra = {}) => {
  const rfq = await t.api.ok.post('/inventory/rfq', rfqBody(mr, items, suppliers, extra));
  await t.api.ok.post(`/inventory/rfq/${idOf(rfq)}/send`, { sendVia: 'manual' });
  return t.api.ok.get(`/inventory/rfq/${idOf(rfq)}`);
};

/** A quotation as the purchase team enters it: lines [{ itemName, quotedQty, unit, rate, gstPercent, deliveryDays? }] in RFQ line order */
export const quoteBody = (supplier, lines, extra = {}) => ({
  supplier: idOf(supplier), validUntil: day(30), items: lines.map((l, i) => ({ rfqItemIndex: i, ...l })), ...extra,
});
export const recordQuote = (t, rfq, supplier, lines, extra = {}) => t.api.post(`/inventory/rfq/${idOf(rfq)}/quote`, quoteBody(supplier, lines, extra));
export const quoteOk = async (t, rfq, supplier, lines, extra = {}) => {
  const res = await recordQuote(t, rfq, supplier, lines, extra);
  if (res.status >= 400) throw new Error(`quote → ${res.status}: ${res.body?.message}`);
  return res.body.data.quote;
};

/** The money of a quotation as the app priced it (the quotation keeps one GST total; IGST or CGST + SGST is isInterState) */
export const quoteFacts = (q) => ({
  quote: q.quoteNumber, interState: !!q.isInterState, terms: q.paymentTerms || null, revision: q.revision || 0,
  lines: (q.items || []).map((l) => ({ item: l.itemName, qty: l.quotedQty, unit: l.unit, rate: l.rate, gstPercent: l.gstPercent, taxable: l.amount, gst: l.gstAmount, total: l.totalAmount })),
  taxable: q.subtotal, gst: q.totalGst, charges: (q.freightCharges || 0) + (q.packingCharges || 0) + (q.otherCharges || 0), total: q.grandTotal, landed: q.landedTotal,
});

/** The RFQ's status and each supplier's answer (sorted by supplier) */
export const rfqFacts = async (t, rfq) => {
  const r = await t.api.ok.get(`/inventory/rfq/${idOf(rfq)}`);
  return {
    rfq: r.rfqNumber, status: r.rfqStatus, terms: r.paymentTerms || null, review: r.quotationReview ? r.quotationReview.status : null,
    suppliers: (r.suppliers || []).map((s) => ({ supplier: s.supplierName, answer: s.responseStatus })).sort((a, b) => a.supplier.localeCompare(b.supplier)),
  };
};

// ------------------------------------------------------------------------------------------------ Quotation review
export const csPath = (cs) => `/inventory/quotation-review/${idOf(cs)}`;

/** Send for Quotation Review (buyer): the CS (comparative statement) */
export const sendForReview = async (t, rfq, remarks = 'quotations in') => {
  const res = await t.api.post(`/inventory/rfq/${idOf(rfq)}/send-for-review`, { remarks });
  if (res.status >= 400) throw new Error(`send for review → ${res.status}: ${res.body?.message}`);
  return res.body.data;
};

/** The frozen comparison of a CS: per line every quotation, per supplier its totals (sorted by supplier) */
export const csFacts = (cs) => ({
  cs: cs.csNumber, status: cs.status, version: cs.version, split: !!cs.split, selected: [...(cs.selectedSuppliers || [])].sort(),
  lines: (cs.snapshot?.lines || []).map((l) => ({
    item: l.itemName, qty: l.quantity, unit: l.unit,
    quotes: (l.quotes || []).map((c) => ({ supplier: c.supplierName, qty: c.quotedQty, rate: c.rate, gstPercent: c.gstPercent, amount: c.amount, lowest: !!c.lowest })).sort((a, b) => a.supplier.localeCompare(b.supplier)),
  })),
  suppliers: (cs.snapshot?.suppliers || []).map((s) => ({ supplier: s.supplierName, taxable: s.subtotal, gst: s.gstAmount, charges: s.charges, total: s.grandTotal, landed: s.landedTotal, complete: !!s.complete, lowest: !!s.lowest, terms: s.paymentTerms || null }))
    .sort((a, b) => a.supplier.localeCompare(b.supplier)),
  history: (cs.history || []).map((h) => ({ step: h.type, version: h.version, remark: h.comment || null })),
});

// ------------------------------------------------------------------------------------------------ Purchase orders
export const poPath = (po) => `/inventory/purchase-order/${idOf(po)}`;

/** A PO as the buyer sees it: number (none while draft), status, hold, supplier, terms, lines and money */
export const poFacts = (po) => ({
  po: po.poNumber || null, status: po.poStatus, onHold: !!po.hold?.active, supplier: po.supplierName || po.supplier?.supplierName, terms: po.paymentTerms || null,
  source: po.source?.kind || null, interState: !!po.isInterState, transport: po.modeOfTransport || null,
  lines: (po.items || []).map((l) => ({
    item: l.itemName, qty: l.quantity, unit: l.unit, factor: l.conversionFactor, rate: l.rate, gstPercent: l.gstPercent,
    taxable: l.taxableAmount, cgst: l.cgstAmount, sgst: l.sgstAmount, igst: l.igstAmount, total: l.amount,
  })),
  taxable: po.taxableAmount, cgst: po.cgstAmount, sgst: po.sgstAmount, igst: po.igstAmount, gst: po.totalGstAmount,
  charges: { freight: po.freightCharges || 0, packing: po.packingCharges || 0, other: po.otherCharges || 0 }, total: po.totalAmount,
});

/** The buyer completes a draft PO (delivery date, mode of transport), submits it and marks it sent (manual) */
export const completeAndSend = async (t, po, { transport = 'road' } = {}) => {
  const draft = await t.api.ok.get(poPath(po));
  await t.api.ok.put(poPath(po), { expectedDeliveryDate: day(10), modeOfTransport: transport, __v: draft.__v });
  await t.api.ok.post(`${poPath(po)}/submit`);
  await t.api.ok.post(`${poPath(po)}/send-to-vendor`, { sendVia: 'manual' });
  return t.api.ok.get(poPath(po));
};

/**
 * The paper bought from one supplier through the review: MR sent for RFQ → paper RFQ (4 Ream) to the local and
 * outside suppliers → both quote → sent for review → the reviewer (second user) selects the local supplier's quotation
 * → Send for PO. Answers { mr, rfq, cs, po (draft), quotes: { local, outside } }.
 */
export const paperPoThroughReview = async (t, m) => {
  const { local, outside } = m.suppliers;
  const mr = await mrSentForRfq(t, m);
  const rfq = await sentRfq(t, mr, [paperRfqLine(m, mr, 4)], [local, outside]);
  const quotes = {
    local: await quoteOk(t, rfq, local, [{ itemName: PAPER, quotedQty: 4, unit: 'Ream', rate: 2000, gstPercent: 12, deliveryDays: 3 }]),
    outside: await quoteOk(t, rfq, outside, [{ itemName: PAPER, quotedQty: 4, unit: 'Ream', rate: 2050, gstPercent: 12, deliveryDays: 5 }]),
  };
  const cs = await sendForReview(t, rfq);
  await t.approver.ok.post(`${csPath(cs)}/select`, { quoteId: idOf(quotes.local), selectionReason: 'lowest rate' });
  const sent = await t.approver.ok.post(`${csPath(cs)}/send-for-po`);
  return { mr, rfq, cs, quotes, po: await t.api.ok.get(poPath(sent.purchaseOrders[0])) };
};
