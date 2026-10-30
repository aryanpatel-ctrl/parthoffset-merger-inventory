/**
 * The inventory (buying) scenarios' shared steps on the NEW PLATFORM, through its own API (platform/src/modules/**:
 * /admin/items, /admin/suppliers, /admin/material-requisitions, /admin/stock, /admin/rfqs, /admin/quotation-reviews,
 * /admin/purchase-orders …). Same business steps, same masters and the same fact shapes as scenarios/inventory/_setup.js,
 * so compare.js can put the two side by side.
 *
 * How the platform's answers are put in the current app's shapes (only names and units, never a figure the platform
 * does not have; where the platform has no such thing the fact says so, or is null):
 *   - ids are UUIDs (`id`), links `<name>Id`; numbers are `number` (a draft PO has none: "Draft PO")
 *   - MR line decisions: pending → null, held → 'hold' (approve / hold / reject in, approved / held / rejected out)
 *   - "approved" on a line is the quantity approved when it is less than asked (null when approved as asked), as the
 *     current app stores it; the platform stores the approved quantity always
 *   - the MR plan (current app GET /:id/rfq-plan) from the line figures the MR answers with:
 *       need = short, toBuy = the platform's toRfq (short − in RFQ − on order),
 *       toRfq = toBuy once the approver sent the line for RFQ (0 before: the current app counts "to RFQ" only for
 *       lines sent), waitingForSend = approved, not sent yet and something to buy (what Send for RFQ would send)
 *   - rejectedOpen = rejected lines (the platform has no "accept the rejection" step, so a rejection stays open)
 *   - MR history (current app reviewHistory) from the MR's change documents (GET /admin/documents/:id/changes): to
 *     approved → 'approved', to under review → 'held', lines sent for RFQ → 'sent_for_rfq', held lines decided on an
 *     MR that stays approved → 'hold_released'
 *   - stock: free / reserved / reserved for (current app GET /material-requisition/free-stock) from the platform's
 *     reservation service (test mode GET /__test/allocation: the platform has no such endpoint yet)
 *   - stock adjustments: the platform has no adjustment document (create → submit → approve → post); a count
 *     difference (more) or a scrap posted straight to the ledger is the same stock change (POST /admin/stock/postings)
 *   - RFQ "Waiting for RFQ" rows (current app RFQ list) from the MR lines sent for RFQ with something still to ask
 *     (the platform has no RFQ worklist yet)
 *   - quotation review (CS) facts from the frozen comparison, its awards and the RFQ's quotes; its version = how many
 *     times the RFQ was sent for review (a review sent back is closed, the next one is a new review document)
 *   - quote revisions counted from 0 (the platform's revision 1 is the current app's revision 0)
 *   - a quote's number is its quote document's (QT-{YYYY}-{####}, kept by its revisions), its landed total the one
 *     kept with it; where it came from: source supplier_link → 'vendor_link', buyer → 'manual'
 *   - the supplier's quotation link: the one the RFQ's send answered with (the platform keeps only its hash, so the
 *     link can't be fetched again as the current app's GET /:id/suppliers/:entry/link does); its page and quote at
 *     /api/public/supplier-quote/<company>/<token>, lines by RFQ line id (the current app: by line index)
 *   - a review's per-supplier landed total, complete and lowest from its frozen comparison
 * Steps the platform does not have are recorded as { notOnPlatform: why }.
 */
import { idOf, rowsOf } from '../../lib/client.js';

export const PAPER = 'Art Card - 300 GSM - ITC';
export const INKS = ['Process Cyan', 'Process Magenta', 'Process Yellow', 'Process Black'];
export const SHEETS_PER_REAM = 500;
const UPS = 6;

export const day = (n) => new Date(Date.now() + n * 864e5).toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' });
const r2 = (v) => Math.round((Number(v) + Number.EPSILON) * 100) / 100;
const r6 = (v) => Math.round(Number(v) * 1e6) / 1e6;

const CH = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ';
export const gstin = (first14) => {
  let sum = 0;
  [...first14].forEach((c, i) => { const p = CH.indexOf(c) * (i % 2 ? 2 : 1); sum += Math.floor(p / 36) + (p % 36); });
  return first14 + CH[(36 - (sum % 36)) % 36];
};

export const answer = (res) => ({ status: res.status, message: res.body?.message ?? null });
/** A step the platform does not have */
export const absent = (why) => ({ notOnPlatform: why });

const SUPPLIERS = {
  local: { name: 'Parity Papers Ahmedabad', gstRegistrationType: 'registered', gstin: gstin('24AAACP1234A1Z'), state: 'Gujarat', city: 'Ahmedabad', email: 'patelaryan2707+papers-ahmedabad-example-com@gmail.com', phone: '9876500001' },
  outside: { name: 'Parity Mills Mumbai', gstRegistrationType: 'registered', gstin: gstin('27AAACM5678B1Z'), state: 'Maharashtra', city: 'Mumbai', email: 'patelaryan2707+mills-mumbai-example-com@gmail.com', phone: '9876500002' },
  small: { name: 'Parity Traders Vadodara', gstRegistrationType: 'unregistered', state: 'Gujarat', city: 'Vadodara', email: 'patelaryan2707+traders-vadodara-example-com@gmail.com', phone: '9876500003' },
};

/** Item id → item type, for the RFQ worklist rows (ids are UUIDs: one map serves every scenario) */
const itemTypes = new Map();

/**
 * The masters: the order-flow masters (paper type, category, client, product; the standard order modes come with
 * the reset), the paper (Art Card 300 GSM ITC, 23 × 36 in, in Sheets, bought by the Ream of 500 Sheets only, as the
 * current scenario sets it), the four process inks (Kg), a store location and the three suppliers
 */
export const masters = async (t) => {
  const { api } = t;
  const { plantId } = t.session.org;
  const paperType = await api.ok.post('/paper-types', { name: 'Art Card' });
  const category = await api.ok.post('/categories', { name: 'Box', paperTypeIds: [paperType.id] });
  const orderMode = rowsOf(await api.ok.get('/order-modes?limit=50')).find((o) => o.name === 'EMail');
  const client = await api.ok.post('/clients', {
    name: 'Parity Pharma Pvt Ltd', email: 'hetnpatel2004+parity-pharma-example-com@gmail.com',
    addresses: [{ kind: 'office', address: 'Ahmedabad', state: 'Gujarat', city: 'Ahmedabad', district: 'Ahmedabad', pincode: '380001' }],
  });
  const product = await api.ok.post('/products', { name: 'Parity 500 mg Carton', categoryId: category.id, clientId: client.id, gsm: 300, rate: 12.5, size: '125 x 60 x 70' });
  const paper = await api.ok.post('/items', { itemType: 'paper', attributes: { quality: 'Art Card', gsm: 300, mill: 'ITC', widthIn: 23, lengthIn: 36 }, hsnCode: '4810', rate: 9 });
  await api.ok.patch(`/items/${paper.id}`, { purchaseUoms: [{ uom: 'Ream', factor: SHEETS_PER_REAM }] });
  itemTypes.set(paper.id, 'paper');
  const ink = {};
  for (const name of INKS) {
    ink[name] = await api.ok.post('/items', { itemType: 'ink', name, hsnCode: '3215' });
    itemTypes.set(ink[name].id, 'ink');
  }
  const store = await api.ok.post('/org/storage-locations', { plantId, code: 'PAR-A1', name: 'Parity Store', kind: 'store' });
  const suppliers = {};
  for (const [key, s] of Object.entries(SUPPLIERS)) suppliers[key] = await api.ok.post('/suppliers', { ...s, country: 'India', itemTypes: ['paper', 'ink'] });
  return { paperType, category, orderMode, client, product, paper, ink, store, suppliers };
};

/** A stock line of the paper / an ink in the store (signed quantity, as the current app's adjustment line) */
export const paperStock = (m, qty, batch, rate = 4) => ({ itemId: m.paper.id, itemName: PAPER, storageLocationId: m.store.id, batch, qty, rate });
export const inkStock = (m, name, qty, batch, rate = 450) => ({ itemId: m.ink[name].id, itemName: name, storageLocationId: m.store.id, batch, qty, rate });

const lotQty = async (t, l) => {
  const rows = await t.api.ok.get(`/stock/balances?itemId=${l.itemId}&storageLocationId=${l.storageLocationId}`);
  return rows.filter((b) => b.batch === l.batch && b.stockType === 'unrestricted').reduce((s, b) => s + b.quantity, 0);
};

/**
 * The stock change a current-app adjustment makes, as one posting: increase (stock found) → count difference (more)
 * at the given rate; decrease / write-off (damaged) → scrap. Answers the refusal ({ step: 'post', status, message })
 * or the posted figures per line (lot before → after, rate, value)
 */
export const adjust = async (t, lines, { type = 'increase', reason = 'stock found in the store' } = {}) => {
  // As the current app: an adjustment document, submitted, approved (when it waits for an approver) and posted
  const made = await t.api.post('/stock-adjustments', {
    plantId: t.session.org.plantId, adjustmentType: type, reasonCode: type === 'increase' ? 'found' : 'damaged', reasonText: reason,
    lines: lines.map((l) => ({ itemId: l.itemId, storageLocationId: l.storageLocationId, batch: l.batch, quantity: l.qty, ...(type === 'increase' ? { rate: l.rate } : {}) })),
  });
  if (made.status >= 400) return { step: 'create', ...answer(made) };
  const id = made.body.data.id;
  const submitted = await t.api.post(`/stock-adjustments/${id}/submit`);
  if (submitted.status >= 400) return { step: 'submit', ...answer(submitted) };
  if (submitted.body?.data?.status === 'pending_approval') {
    const approved = await t.approver.post(`/stock-adjustments/${id}/approve`, {});
    if (approved.status >= 400) return { step: 'approve', ...answer(approved) };
  }
  const posted = await t.api.post(`/stock-adjustments/${id}/post`);
  const doc = await t.api.ok.get(`/stock-adjustments/${id}`);
  // Posted: "posted" on both; refused at its posting it stays "approved"
  const adjustmentStatus = doc.status;
  if (posted.status >= 400) return { step: 'post', ...answer(posted), adjustmentStatus };
  return {
    step: 'posted', adjustmentStatus,
    lines: doc.lines.map((l, i) => ({ item: lines[i].itemName, before: l.systemQty, after: l.systemQty + l.quantity, rate: r6(l.rate), value: Math.abs(l.posted?.value ?? l.value) })),
  };
};

/** On hand / reserved / free of an item at the plant, and which MRs hold it (the reservation service) */
export const freeStock = async (t, _itemType, item) => {
  const res = await t.control.get(`/allocation?itemId=${idOf(item.id || item)}&plantId=${t.session.org.plantId}`);
  if (res.status >= 400) throw new Error(`allocation → ${res.status}: ${res.body?.message}`);
  const a = res.body;
  const byMr = new Map();
  for (const r of a.reserved.filter((x) => x.quantity > 0)) byMr.set(r.number, (byMr.get(r.number) || 0) + r.quantity);
  const reserved = [...byMr.values()].reduce((s, q) => s + q, 0);
  return { onHand: a.onHand, reserved, free: a.free, reservedFor: [...byMr].map(([mr, qty]) => ({ mr, qty })).sort((x, y) => x.mr.localeCompare(y.mr)) };
};

const counters = new WeakMap();
const nextSeq = (t) => { const n = (counters.get(t) || 0) + 1; counters.set(t, n); return n; };

/**
 * Order → complete → SOB (process) → complete → Job Card. The Job Card is test mode's stand-in (POST /__test/job-card),
 * made from the SOB (written before the platform had Job Cards; the order-flow set uses the real ones)
 */
export const jobCard = async (t, m, { quantity = 12000 } = {}) => {
  const { api } = t;
  const tag = `P${nextSeq(t)}`;
  const [order] = await api.ok.post('/orders-received', {
    plantId: t.session.org.plantId, orderModeId: m.orderMode.id, clientId: m.client.id, productId: m.product.id, paperTypeId: m.paperType.id,
    quantity, poNo: `PO-${tag}`, poDate: day(-1), artworkKind: 'new', artworkNumber: `AW-${tag}`, extraNotes: 'carton',
  });
  const { sob } = await api.ok.post(`/orders-received/${order.id}/complete`);
  await api.ok.patch(`/sales-order-bookings/${sob.id}`, {
    sizeInMm: '125x60x70', boxStyle: 'Crash Lock Bottom', processSide: 'front', front: { colors: { c: true, m: true, y: true, k: true } }, dieCut: true, cutting: true, folding: true,
  });
  await api.ok.post(`/sales-order-bookings/${sob.id}/complete`);
  const card = await t.control.post('/job-card', { sobId: sob.id });
  if (card.status >= 400) throw new Error(`job card → ${card.status}: ${card.body?.message}`);
  return { ...card.body, quantity };
};

/**
 * The Job Card's MR (draft): what the current app's "MR from Job Card" puts on it, entered as a job MR (the platform
 * has no MR from Job Card yet): quantity ÷ 6 UPS sheets of the paper, 1 Kg of each process ink
 */
export const jobCardMr = async (t, m, opts) => {
  const card = await jobCard(t, m, opts);
  const made = await t.api.ok.post('/material-requisitions', {
    mrType: 'job', plantId: t.session.org.plantId, jobDocId: card.id,
    lines: [{ itemId: m.paper.id, quantity: Math.ceil(card.quantity / UPS) }, ...INKS.map((n) => ({ itemId: m.ink[n].id, quantity: 1 }))],
  });
  return { ...made, history: await mrHistory(t, made) };
};

export const mrPath = (mr) => `/material-requisitions/${idOf(mr.id || mr)}`;
/** The MR with its history as it is now (the current app keeps its review history on the MR itself) */
export const getMr = async (t, mr) => {
  const fresh = await t.api.ok.get(mrPath(mr));
  return { ...fresh, history: await mrHistory(t, fresh) };
};
export const lineId = (mr, name) => mr.lines.find((l) => l.itemName === name).id;

const DECISION = { pending: null, approved: 'approved', held: 'hold', rejected: 'rejected' };
const TO_PLATFORM = { approved: 'approve', hold: 'hold', rejected: 'reject' };
const approvedOf = (l) => (l.decision === 'approved' && l.approvedQty !== null && l.approvedQty !== l.quantity ? l.approvedQty : null);

/** Inventory › Review: a decision per line { itemName: { decision, approvedQty?, reason? } }, by the approver */
export const decide = async (t, mr, decisions, who = t.approver) => {
  const fresh = await getMr(t, mr);
  return who.post(`${mrPath(mr)}/review`, {
    decisions: Object.entries(decisions).map(([name, d]) => ({
      lineId: lineId(fresh, name), decision: TO_PLATFORM[d.decision], ...(d.approvedQty !== undefined ? { quantity: d.approvedQty } : {}), ...(d.reason ? { reason: d.reason } : {}),
    })),
  });
};

/** The review answer's outcome and counts (current app: data.outcome / data.counts), from the MR it answers with */
export const reviewSummary = (res) => {
  const mr = res.status < 400 ? res.body?.data : null;
  if (!mr) return { outcome: null, counts: null };
  const by = (d) => mr.lines.filter((l) => l.decision === d).length;
  return {
    outcome: mr.status,
    counts: { approved: by('approved'), cut: mr.lines.filter((l) => approvedOf(l) !== null).length, rejected: by('rejected'), hold: by('held'), pending: by('pending') },
  };
};

export const approveAll = (mr) => Object.fromEntries(mr.lines.map((l) => [l.itemName, { decision: 'approved' }]));

/** Send for RFQ (Review step 3), all waiting lines or the named ones */
export const sendForRfq = async (t, mr, names = null) => {
  const fresh = await getMr(t, mr);
  return t.approver.post(`${mrPath(mr)}/send-for-rfq`, names ? { lineIds: names.map((n) => lineId(fresh, n)) } : {});
};

const waiting = (l) => l.decision === 'approved' && !l.sentForRfqAt && (l.figures?.toRfq ?? 0) > 0;

const planRow = (l) => {
  const f = l.figures;
  return {
    item: l.itemName, unit: l.uom, asked: l.quantity, decision: DECISION[l.decision], approved: approvedOf(l),
    available: f.available, reserved: f.reserved, free: f.free, need: f.short, inRfq: f.inRfq, onOrder: f.onOrder,
    toBuy: f.toRfq, toRfq: l.sentForRfqAt ? f.toRfq : 0, waitingForSend: waiting(l),
  };
};

/** The MR's plan per line (see the mapping above) */
export const planOf = async (t, mr) => (await getMr(t, mr)).lines.map(planRow);
export const negatives = (plan) => plan.flatMap((p) => ['available', 'reserved', 'free', 'need', 'inRfq', 'onOrder', 'toBuy', 'toRfq']
  .filter((f) => Number(p[f]) < 0).map((f) => `${p.item}: ${f}`));
export const planLine = async (t, mr, name) => (await planOf(t, mr)).find((p) => p.item === name);

const statusTo = (entry) => (entry.changes || []).find((c) => c.field === 'status')?.to;

/** The MR's history in the current app's words, from its change documents */
export const mrHistory = async (t, mr) => {
  const log = await t.api.ok.get(`/documents/${idOf(mr.id || mr)}/changes`);
  const out = [];
  log.forEach((e, i) => {
    if (e.action === 'transition') {
      const to = statusTo(e);
      if (to === 'approved') out.push('approved');
      if (to === 'under_review') out.push('held');
      if (to === 'rejected') out.push('rejected');
    } else if (e.action === 'update') {
      if (e.changes.some((c) => c.to === 'sent for RFQ')) out.push('sent_for_rfq');
      else if (e.changes.some((c) => /^line \d+$/.test(c.field) && c.from === 'held')) {
        const next = log[i + 1];
        if (!(next?.action === 'transition' && statusTo(next) === 'approved')) out.push('hold_released');
      }
    }
  });
  return out;
};

/** The MR's own status fields (what the MR page and Inventory › Review show), as fetched (getMr) */
export const mrState = (mr) => ({
  mr: mr.number, status: mr.status, waitingForSend: mr.lines.some(waiting), rejectedOpen: mr.lines.filter((l) => l.decision === 'rejected').length,
  history: mr.history,
});

export const decisionsOf = (mr) => mr.lines.map((l) => ({
  item: l.itemName, asked: l.quantity, decision: DECISION[l.decision], approved: approvedOf(l), reason: l.decisionReason || null,
  atReview: l.atReview ? { available: l.atReview.available, toRfq: l.atReview.toRfq } : null,
}));

/** A Job Card MR submitted and approved line by line (default: everything as asked) */
export const approvedJobCardMr = async (t, m, decisions = null) => {
  const mr = await jobCardMr(t, m);
  await t.api.ok.post(`${mrPath(mr)}/submit`);
  const res = await decide(t, mr, decisions || approveAll(mr));
  if (res.status >= 400) throw new Error(`review → ${res.status}: ${res.body?.message}`);
  return getMr(t, mr);
};

export const mrSentForRfq = async (t, m) => {
  const mr = await approvedJobCardMr(t, m);
  const sent = await sendForRfq(t, mr);
  if (sent.status >= 400) throw new Error(`send for RFQ → ${sent.status}: ${sent.body?.message}`);
  return getMr(t, mr);
};

const typeOf = async (t, itemId) => {
  if (!itemTypes.has(itemId)) itemTypes.set(itemId, (await t.api.ok.get(`/items/${itemId}`)).itemType);
  return itemTypes.get(itemId);
};

/** "Waiting for RFQ" rows of an MR, one per item type: the lines sent for RFQ that still have something to ask */
export const waitingRows = async (t, mr) => {
  const fresh = await getMr(t, mr);
  const rows = new Map();
  for (const l of fresh.lines.filter((x) => x.decision === 'approved' && x.sentForRfqAt && x.figures.toRfq > 0)) {
    const type = await typeOf(t, l.itemId);
    rows.set(type, (rows.get(type) || 0) + 1);
  }
  return [...rows].map(([itemType, items]) => ({ itemType, items })).sort((a, b) => a.itemType.localeCompare(b.itemType));
};

// ------------------------------------------------------------------------------------------------ RFQ and quotes
/** RFQ lines: quantity in the stock unit (the platform's RFQ line), asked in Ream / Kg */
export const paperRfqLine = (m, mr, reams) => ({ mrLineId: lineId(mr, PAPER), quantity: reams * SHEETS_PER_REAM, uom: 'Ream' });
export const inkRfqLines = (m, mr, names = INKS) => names.map((n) => ({ mrLineId: lineId(mr, n), quantity: 1, uom: 'Kg' }));

export const rfqBody = (mr, lines, suppliers, extra = {}) => ({
  plantId: mr.plantId, lines, suppliers: suppliers.map((s) => s.id), paymentTerms: 'net_45', quoteDeadline: day(7), ...extra,
});
export const rfqPath = (rfq) => `/rfqs/${idOf(rfq.id || rfq)}`;

/** An RFQ made and sent (the platform sends nothing itself: the links go to the mailer and come back to the buyer) */
export const sentRfq = async (t, mr, lines, suppliers, extra = {}) => {
  const rfq = await t.api.ok.post('/rfqs', rfqBody(mr, lines, suppliers, extra));
  await t.api.ok.post(`${rfqPath(rfq)}/send`);
  return t.api.ok.get(rfqPath(rfq));
};

/** A supplier's quotation link from a send's answer: the public page's path for it on the site (not signed in) */
export const supplierLinkPath = (sent, supplier) => {
  const link = sent.body.data.links.find((l) => l.supplierId === supplier.id);
  const [company, token] = link.linkPath.split('/').slice(-2);
  return `/api/public/supplier-quote/${company}/${token}`;
};

/** A quote as the purchase team enters it: lines [{ itemName, quotedQty, unit, rate, gstPercent, deliveryDays? }] */
export const recordQuote = async (t, rfq, supplier, lines, extra = {}) => {
  const r = await t.api.ok.get(rfqPath(rfq));
  const { paymentTerms: _ignored, ...charges } = extra;
  return t.api.post(`${rfqPath(rfq)}/quotes`, {
    supplierId: supplier.id, validUntil: day(30), ...charges,
    lines: lines.map((l) => ({
      rfqLineId: r.lines.find((x) => x.itemName === l.itemName).id, quantity: l.quotedQty, uom: l.unit, rate: l.rate, gstPercent: l.gstPercent,
      ...(l.deliveryDays !== undefined ? { deliveryDays: l.deliveryDays } : {}),
    })),
  });
};

/** The supplier's current quote on the RFQ, with its lines' item names */
export const currentQuote = (rfq, supplier) => {
  const q = rfq.quotes.filter((x) => x.supplierId === supplier.id && x.status === 'current').at(-1);
  return q ? { ...q, lines: q.lines.map((l) => ({ ...l, itemName: rfq.lines.find((x) => x.id === l.rfqLineId)?.itemName })) } : null;
};

export const quoteOk = async (t, rfq, supplier, lines, extra = {}) => {
  const res = await recordQuote(t, rfq, supplier, lines, extra);
  if (res.status >= 400) throw new Error(`quote → ${res.status}: ${res.body?.message}`);
  return currentQuote(res.body.data, supplier);
};

const gstOfQuote = (q) => r2(q.cgstAmount + q.sgstAmount + q.igstAmount);

/**
 * The money of a quote as the platform priced it, its number and the landed total kept with it. Revisions: the
 * platform counts the first quote as revision 1, the current app as revision 0 (shown here from 0)
 */
export const quoteFacts = (q) => ({
  quote: q.number, interState: !!q.isInterState, terms: q.paymentTerms || null, revision: q.revision - 1,
  lines: q.lines.map((l) => ({ item: l.itemName, qty: l.quantity, unit: l.uom, rate: l.rate, gstPercent: l.gstPercent, taxable: l.taxableAmount, gst: l.gstAmount, total: l.amount })),
  taxable: q.taxableAmount, gst: gstOfQuote(q), charges: r2(q.totalAmount - q.taxableAmount - gstOfQuote(q)), total: q.totalAmount, landed: q.landedAmount,
});

/** Where a quote came from, in the current app's words */
export const viaOf = (q) => (q.source === 'supplier_link' ? 'vendor_link' : 'manual');

const reviewsOf = async (t, rfqId) => (await t.api.ok.get(`/documents/${rfqId}/flow`)).flow
  .filter((f) => f.docType === 'QR').sort((a, b) => String(a.number).localeCompare(String(b.number)));

/** The RFQ's status, its review's status and each supplier's answer (sorted by supplier) */
export const rfqFacts = async (t, rfq) => {
  const r = await t.api.ok.get(rfqPath(rfq));
  const reviews = await reviewsOf(t, r.id);
  return {
    rfq: r.number, status: r.status, terms: r.paymentTerms || null, review: reviews.length ? reviews.at(-1).status : null,
    suppliers: r.suppliers.map((s) => ({ supplier: s.name, answer: s.response })).sort((a, b) => a.supplier.localeCompare(b.supplier)),
  };
};

// ------------------------------------------------------------------------------------------------ Quotation review
export const csPath = (cs) => `/quotation-reviews/${idOf(cs.id || cs)}`;

/** Send for Quotation Review (buyer): the platform takes no remark */
export const sendForReview = async (t, rfq) => {
  const res = await t.api.post(`${rfqPath(rfq)}/send-for-review`, {});
  if (res.status >= 400) throw new Error(`send for review → ${res.status}: ${res.body?.message}`);
  return res.body.data;
};

/**
 * The review history across the RFQ's reviews up to this one, in the current app's words. A review sent back and sent
 * again is the same review in its next version (as the current app)
 */
const reviewHistory = async (t, rfqId, upTo) => {
  const out = [];
  for (const r of await reviewsOf(t, rfqId)) {
    let version = 1;
    for (const e of await t.api.ok.get(`/documents/${r.id}/changes`)) {
      const fields = (e.changes || []).map((c) => c.field);
      if (e.action === 'create') out.push({ step: 'sent_for_review', version, remark: null });
      else if (e.action === 'transition' && statusTo(e) === 'sent_back') out.push({ step: 'sent_back', version, remark: e.reason || null });
      else if (e.action === 'transition' && statusTo(e) === 'pending') { version += 1; out.push({ step: 'sent_for_review', version, remark: null }); }
      else if (e.action === 'update' && !fields.includes('version') && out.at(-1)?.step !== 'selected') out.push({ step: 'selected', version, remark: null });
    }
    if (r.id === upTo) break;
  }
  return out;
};

/**
 * The frozen comparison of a review: per line every quote, per supplier its quote's totals, landed total, complete
 * and lowest (sorted by supplier)
 */
export const csFacts = async (t, review) => {
  const cs = await t.api.ok.get(csPath(review));
  const rfq = await t.api.ok.get(rfqPath(cs.rfqId));
  // Sent back and sent again, a review keeps its number and counts its version (as the current app)
  const version = cs.version;
  const quotes = new Map(rfq.quotes.map((q) => [q.id, q]));
  const names = new Map(rfq.suppliers.map((s) => [s.supplierId, s.name]));
  return {
    cs: cs.number, status: cs.status, version, split: cs.comparison.lines.some((l) => cs.awards.filter((a) => a.rfqLineId === l.rfqLineId).length > 1),
    selected: [...new Set(cs.awards.map((a) => names.get(a.supplierId)))].sort(),
    lines: cs.comparison.lines.map((l) => {
      const rl = rfq.lines.find((x) => x.id === l.rfqLineId);
      return {
        item: l.itemName, qty: rl.askedQuantity, unit: rl.askedUom,
        quotes: l.offers.map((o) => ({
          supplier: o.supplierName, qty: o.quantity, rate: o.rate, gstPercent: o.gstPercent,
          amount: quotes.get(o.quoteId)?.lines.find((x) => x.rfqLineId === l.rfqLineId)?.taxableAmount ?? null, lowest: !!o.lowest,
        })).sort((a, b) => a.supplier.localeCompare(b.supplier)),
      };
    }),
    suppliers: cs.comparison.suppliers.map((x) => ({
      supplier: x.supplierName, taxable: x.taxableAmount, gst: x.gstAmount, charges: x.charges, total: x.totalAmount,
      landed: x.landedAmount, complete: x.complete, lowest: x.lowest, terms: x.paymentTerms || null,
    })).sort((a, b) => a.supplier.localeCompare(b.supplier)),
    history: await reviewHistory(t, cs.rfqId, cs.id),
  };
};

/**
 * The reviewer chooses: one supplier for every line it quoted (current app: select one quotation), or per line a
 * split [[supplier, quantity in the RFQ line's unit]]. Answers the first refusal, else the last answer
 */
export const choose = async (t, review, { supplier = null, split = null } = {}) => {
  const cs = await t.approver.ok.get(csPath(review));
  const rfq = await t.approver.ok.get(rfqPath(cs.rfqId));
  let last = null;
  for (const l of cs.comparison.lines) {
    const rl = rfq.lines.find((x) => x.id === l.rfqLineId);
    const perUnit = rl.quantity / rl.askedQuantity;
    const choices = split ? split.map(([s, qty]) => ({ supplierId: s.id, quantity: qty * perUnit })) : [{ supplierId: supplier.id }];
    if (!split && !l.offers.some((o) => o.supplierId === supplier.id)) continue;
    last = await t.approver.post(`${csPath(cs)}/lines/${l.rfqLineId}/award`, { choices });
    if (last.status >= 400) return last;
  }
  return last;
};

// ------------------------------------------------------------------------------------------------ Purchase orders
export const poPath = (po) => `/purchase-orders/${idOf(po.id || po)}`;

/** A PO as the buyer sees it: number (none while draft), status, hold, supplier, terms, lines and money */
export const poFacts = (po) => ({
  po: po.number || null, status: po.status, onHold: !!po.onHold, supplier: po.supplierName, terms: po.paymentTerms || null,
  source: po.source || null, interState: !!po.isInterState, transport: po.modeOfTransport || null,
  lines: po.lines.map((l) => ({
    item: l.itemName, qty: l.quantity, unit: l.uom, factor: r6(l.quantityStock / l.quantity), rate: l.rate, gstPercent: l.gstPercent, taxable: l.taxableAmount,
    // The platform keeps one GST amount per line: CGST = SGST = half of it in our state, IGST all of it from another
    cgst: po.isInterState ? 0 : r2(l.gstAmount / 2), sgst: po.isInterState ? 0 : r2(l.gstAmount / 2), igst: po.isInterState ? l.gstAmount : 0, total: l.amount,
  })),
  taxable: po.taxableAmount, cgst: po.cgstAmount, sgst: po.sgstAmount, igst: po.igstAmount, gst: r2(po.cgstAmount + po.sgstAmount + po.igstAmount),
  charges: { freight: po.freightCharges || 0, packing: po.packingCharges || 0, other: po.otherCharges || 0 }, total: po.totalAmount,
});

/** The buyer completes a draft PO (delivery date, mode of transport) and sends it (numbered now; manual) */
export const completeAndSend = async (t, po, { transport = 'road' } = {}) => {
  await t.api.ok.patch(poPath(po), { deliveryDate: day(10), modeOfTransport: transport });
  await t.api.ok.post(`${poPath(po)}/send`, { via: 'manual' });
  return t.api.ok.get(poPath(po));
};

/**
 * The paper bought from one supplier through the review: MR sent for RFQ → paper RFQ (4 Ream) to the local and
 * outside suppliers → both quote → sent for review → the reviewer selects the local supplier → Send for PO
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
  const chosen = await choose(t, cs, { supplier: local });
  if (chosen.status >= 400) throw new Error(`award → ${chosen.status}: ${chosen.body?.message}`);
  const sent = await t.approver.ok.post(`${csPath(cs)}/send-for-po`);
  return { mr, rfq, cs, quotes, po: await t.api.ok.get(poPath(sent.poIds[0])) };
};
