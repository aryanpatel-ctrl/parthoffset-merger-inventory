/**
 * AGGRESSIVE QA of the RFQ stage (2026-10-24): MR lines sent for RFQ → RFQ create → send → quotes (staff + supplier
 * link) → compare / award (single, split) → undo → Send for PO (draft PO without number) → back again (delete /
 * cancel the draft, re-award, drop award, cancel the RFQ). Every step forward and backward, several at the same
 * moment (Promise.all), checked after every step with the shared invariants (expectConsistent) plus the MR rfq-plan
 * figures (rfqQty / toRfq / onOrder / toBuy), RFQ status, quote statuses, awards, POs and history entries.
 *
 * Real bugs are kept failing and named "fixed: ...". A 4xx with nothing changed is a correct refusal (REFUSED-OK).
 */
const request = require('supertest');
const mongoose = require('mongoose');
const db = require('../helpers/db');
const { api, makeUser, server } = require('../helpers/http');
const { expectConsistent } = require('../helpers/invariants');
const Supplier = require('../../modules/master/models/supplier.model');
const Paper = require('../../modules/master/models/paper.model');

beforeAll(db.connect);
afterAll(async () => {
  // eslint-disable-next-line no-console
  console.log(`aggrRfq: ~${calls} HTTP calls, ${refusedOk} correct refusals (REFUSED-OK)`);
  await db.disconnect();
});

const day = (n) => new Date(Date.now() + n * 864e5).toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' });
const idOf = (v) => String(v?._id || v);
const rowsOf = (r) => (Array.isArray(r) ? r : r?.data || r?.rows || []);
const r6 = (v) => Math.round((Number(v) || 0) * 1e6) / 1e6;

// ------------------------------------------------------------------ counting clients
let calls = 0;
let refusedOk = 0;
const counted = (client) => {
  const wrap = (obj) => Object.fromEntries(Object.entries(obj).filter(([k]) => k !== 'ok').map(([k, fn]) => [k, (...a) => { calls += 1; return fn(...a); }]));
  const c = wrap(client);
  c.ok = wrap(client.ok);
  return c;
};
/** A correct refusal: 4xx (never 5xx), optional message check */
const refused = (res, re, label = '') => {
  try {
    expect(res.status).toBeGreaterThanOrEqual(400);
    expect(res.status).toBeLessThan(500);
    // The message, plus the field messages of a validation refusal (the top message is only "Validation failed")
    if (re) expect([res.body?.message, ...(res.body?.errors || [])].filter(Boolean).join(' | ')).toMatch(re);
  } catch (e) {
    e.message = `${label} expected a refusal, got ${res.status} ${JSON.stringify(res.body?.message)}: ${e.message}`;
    throw e;
  }
  refusedOk += 1;
  return res;
};
const portal = {
  get: (token) => { calls += 1; return request(server).get(`/vendor-quote/api/${token}`).set('Accept', 'application/json'); },
  quote: (token, body) => { calls += 1; return request(server).post(`/vendor-quote/api/${token}/quote`).set('Accept', 'application/json').send(body); },
};

let A; let B; let RAW;
let seq = 0;
const base = { gstRegistrationType: 'unregistered', state: 'Gujarat', status: 1 };
const supplier = async (name, itemTypes = ['other']) => {
  seq += 1;
  return Supplier.create({ ...base, supplierName: `Aggr ${name} ${seq}`, ...(itemTypes ? { itemTypes } : {}) });
};

beforeAll(async () => {
  const buyer = await makeUser({ name: 'AggrBuyer', superAdmin: true });
  A = counted(api(buyer));
  RAW = counted(api(buyer, { fillPoTransport: false }));
  B = counted(api(await makeUser({ name: 'AggrApprover', superAdmin: true })));
});

// ------------------------------------------------------------------ MR / plan helpers
/** An approved advance-purchase MR; send: its lines sent for RFQ from Review */
const mkMr = async (items, { send = true } = {}) => {
  const mr = await A.ok.post('/inventory/material-requisition', {
    origin: 'advance_purchase', purpose: { category: 'safety_stock', text: 'aggressive rfq test' }, requestingDepartment: 'production', requiredDate: day(12),
    items: items.map(([itemName, quantity, extra = {}]) => ({ itemType: 'other', itemName, quantity, unit: 'Nos', ...extra })),
  });
  await A.ok.post(`/inventory/material-requisition/${mr._id}/submit`);
  await B.ok.post(`/inventory/material-requisition/${mr._id}/approve`, { comment: 'approved for the aggressive test' });
  if (send) await B.ok.post(`/inventory/material-requisition/${mr._id}/send-for-rfq`);
  return A.ok.get(`/inventory/material-requisition/${mr._id}`);
};
const plan = async (mr) => Object.fromEntries((await A.ok.get(`/inventory/material-requisition/${idOf(mr)}/rfq-plan`)).items
  .map((p) => [p.itemName, { need: r6(p.need), toBuy: r6(p.toBuy), toRfq: r6(p.toRfq), rfq: r6(p.rfqQty), po: r6(p.onOrder) }]));
const expectPlan = async (mr, expected, label) => {
  const now = await plan(mr);
  Object.entries(expected).forEach(([name, figures]) => {
    try { expect(now[name]).toMatchObject(figures); } catch (e) { e.message = `${label} · ${name}: ${e.message}`; throw e; }
  });
  await expectConsistent(label);
  return now;
};
const indexIn = (mr, name) => mr.items.findIndex((l) => l.itemName === name);
const rfqBody = (mr, lines, suppliers, extra = {}) => ({
  materialRequisition: idOf(mr), validUntil: day(5), suppliers: suppliers.map((s) => ({ supplier: idOf(s) })),
  items: lines.map(([name, quantity, more = {}]) => ({ itemType: 'other', itemName: name, quantity, unit: 'Nos', mrItemIndex: indexIn(mr, name), ...more })),
  ...extra,
});
const newRfq = (mr, lines, suppliers, extra) => A.ok.post('/inventory/rfq', rfqBody(mr, lines, suppliers, extra));
const getRfq = (rfq) => A.ok.get(`/inventory/rfq/${idOf(rfq)}`);
const send = (rfq) => A.ok.post(`/inventory/rfq/${idOf(rfq)}/send`, { sendVia: 'manual' });
const quoteBody = (rfq, s, rows, extra = {}) => ({
  supplier: idOf(s), validUntil: day(30),
  items: rows.map(([name, quotedQty, rate, more = {}]) => ({ rfqItemIndex: rfq.items.findIndex((i) => i.itemName === name), itemName: name, quotedQty, unit: 'Nos', rate, ...more })),
  ...extra,
});
const quote = async (rfq, s, rows, extra) => (await A.ok.post(`/inventory/rfq/${idOf(rfq)}/quote`, quoteBody(rfq, s, rows, extra))).quote;
const lineIdx = (rfq, name) => rfq.items.findIndex((i) => i.itemName === name);
const awardsOf = async (rfq) => (await getRfq(rfq)).awards.map((a) => ({ line: a.rfqItemIndex, quote: idOf(a.quote), qty: a.quantity, po: a.purchaseOrder ? idOf(a.purchaseOrder) : null, released: !!a.releasedFrom }));
const quoteStatuses = async (rfq) => Object.fromEntries((await A.ok.get(`/inventory/rfq/${idOf(rfq)}`)).suppliers
  .filter((s) => s.quoteId).map((s) => [idOf(s.quoteId._id || s.quoteId), s.quoteId.quoteStatus]));
const livePosOf = async (rfq) => mongoose.model('PurchaseOrder').find({ linkedRfq: idOf(rfq), status: { $ne: 2 }, poStatus: { $ne: 'cancelled' } }).lean();
const logTypes = async (rfq) => ((await getRfq(rfq)).communicationLog || []).map((l) => l.type);
const tokenOf = async (rfq, s) => {
  const entry = (await getRfq(rfq)).suppliers.find((e) => idOf(e.supplier) === idOf(s));
  const { url } = await A.ok.get(`/inventory/rfq/${idOf(rfq)}/suppliers/${idOf(entry._id)}/link`);
  return url.split('/').pop();
};
const entryOf = async (rfq, s) => (await getRfq(rfq)).suppliers.find((e) => idOf(e.supplier) === idOf(s));
/** The selected quotes must be exactly the awarded ones (and nothing selected without an award) */
const expectQuotesMatchAwards = async (rfq, label) => {
  const r = await getRfq(rfq);
  const awarded = new Set((r.awards || []).map((a) => idOf(a.quote)));
  const statuses = await quoteStatuses(rfq);
  Object.entries(statuses).forEach(([q, st]) => {
    expect({ label, q, selected: st === 'selected' }).toEqual({ label, q, selected: awarded.has(q) });
  });
};

// =================================================================================== 1. create: quantity rules
describe('1. RFQ create: quantity ≤ what the MR still needs', () => {
  test('more than toRfq refused on every path (link, no link, same line twice, wrong link, not sent, unapproved); exact fits accepted', async () => {
    const T = 'C1';
    const s1 = await supplier('C1-one');
    const mr = await mkMr([[`${T} Board`, 100], [`${T} Glue`, 50]]);
    await expectPlan(mr, { [`${T} Board`]: { toRfq: 100, rfq: 0 }, [`${T} Glue`]: { toRfq: 50 } }, 'C1 start');

    refused(await A.post('/inventory/rfq', rfqBody(mr, [[`${T} Board`, 101]], [s1])), /only 100 .*still needs an RFQ \(requested 101\)/, 'C1 101');
    // No link: matched by the name, still checked
    const noLink = rfqBody(mr, [[`${T} Board`, 101]], [s1]);
    delete noLink.items[0].mrItemIndex;
    refused(await A.post('/inventory/rfq', noLink), /still needs an RFQ/, 'C1 no link');
    // The same MR line twice on one RFQ: summed
    refused(await A.post('/inventory/rfq', rfqBody(mr, [[`${T} Board`, 60], [`${T} Board`, 60]], [s1])), /requested 120/, 'C1 twice');
    // A wrong link (Glue's line for Board)
    const wrong = rfqBody(mr, [[`${T} Board`, 10]], [s1]);
    wrong.items[0].mrItemIndex = 1;
    refused(await A.post('/inventory/rfq', wrong), /is not the item on line 2/, 'C1 wrong link');
    // A link to a line that does not exist
    const missing = rfqBody(mr, [[`${T} Board`, 10]], [s1]);
    missing.items[0].mrItemIndex = 9;
    refused(await A.post('/inventory/rfq', missing), /line 10|does not exist/, 'C1 missing line');
    await expectPlan(mr, { [`${T} Board`]: { toRfq: 100, rfq: 0 } }, 'C1 refusals changed nothing');
    expect(await mongoose.model('VendorRFQ').countDocuments({ materialRequisition: mr._id })).toBe(0);

    // 60 now, then 41 refused, 40 accepted: exactly 100 covered
    const r1 = await newRfq(mr, [[`${T} Board`, 60]], [s1]);
    expect(r1.rfqNumber).toMatch(/^RFQ-\d{4}-\d{4}$/);
    await expectPlan(mr, { [`${T} Board`]: { toRfq: 40, rfq: 60 } }, 'C1 60 in RFQ');
    refused(await A.post('/inventory/rfq', rfqBody(mr, [[`${T} Board`, 41]], [s1])), /only 40/, 'C1 41');
    const r2 = await newRfq(mr, [[`${T} Board`, 40], [`${T} Glue`, 50]], [s1]);
    await expectPlan(mr, { [`${T} Board`]: { toRfq: 0, rfq: 100 }, [`${T} Glue`]: { toRfq: 0, rfq: 50 } }, 'C1 fully covered');
    refused(await A.post('/inventory/rfq', rfqBody(mr, [[`${T} Glue`, 0.001]], [s1])), /only 0/, 'C1 nothing left');
    // Refused RFQs used no number (the series has no gaps)
    const n1 = Number(r1.rfqNumber.split('-').pop());
    expect(Number(r2.rfqNumber.split('-').pop())).toBe(n1 + 1);

    // An MR approved but NOT sent for RFQ (Review): nothing can go to an RFQ yet
    const notSent = await mkMr([[`${T} Tape`, 20]], { send: false });
    await expectPlan(notSent, { [`${T} Tape`]: { toRfq: 0 } }, 'C1 not sent');
    refused(await A.post('/inventory/rfq', rfqBody(notSent, [[`${T} Tape`, 1]], [s1])), /approved but not sent for RFQ yet/, 'C1 not sent RFQ');
    // ...and it is not on the RFQ list's "waiting for RFQ" rows; once sent, it is
    const waiting = async (m) => rowsOf(await A.ok.get('/inventory/rfq', { rfqStatus: 'waiting_for_rfq', limit: 100 })).filter((r) => idOf(r.materialRequisition?._id) === idOf(m));
    expect(await waiting(notSent)).toHaveLength(0);
    await B.ok.post(`/inventory/material-requisition/${notSent._id}/send-for-rfq`);
    expect(await waiting(notSent)).toHaveLength(1);
    // Fully covered MR: no longer waiting
    expect(await waiting(mr)).toHaveLength(0);

    // An MR still waiting for approval: refused
    const draft = await A.ok.post('/inventory/material-requisition', { origin: 'advance_purchase', purpose: { category: 'safety_stock', text: 'not approved' }, requestingDepartment: 'production', requiredDate: day(12), items: [{ itemType: 'other', itemName: `${T} Ink`, quantity: 5, unit: 'Nos' }] });
    refused(await A.post('/inventory/rfq', { materialRequisition: draft._id, validUntil: day(5), suppliers: [{ supplier: idOf(s1) }], items: [{ itemType: 'other', itemName: `${T} Ink`, quantity: 5, unit: 'Nos', mrItemIndex: 0 }] }), /approved Material Requisition/, 'C1 draft MR');
    await expectConsistent('C1 end');
  });

  test('two (and five) RFQs for the same MR line at the same moment: never more than the MR needs', async () => {
    const T = 'C2';
    const s1 = await supplier('C2-one');
    const mr = await mkMr([[`${T} Board`, 100], [`${T} Glue`, 100]]);
    const both = await Promise.all([0, 1].map(() => A.post('/inventory/rfq', rfqBody(mr, [[`${T} Board`, 100]], [s1]))));
    const codes = both.map((r) => r.status).sort();
    expect(codes.filter((c) => c === 201)).toHaveLength(1);
    expect(codes.every((c) => c < 500)).toBe(true);
    await expectPlan(mr, { [`${T} Board`]: { rfq: 100, toRfq: 0 } }, 'C2 two at once');

    const five = await Promise.all([0, 1, 2, 3, 4].map(() => A.post('/inventory/rfq', rfqBody(mr, [[`${T} Glue`, 30]], [s1]))));
    expect(five.every((r) => r.status < 500)).toBe(true);
    const made = five.filter((r) => r.status === 201).length;
    expect(made).toBe(3); // 3 × 30 = 90 ≤ 100; a 4th would be 120
    await expectPlan(mr, { [`${T} Glue`]: { rfq: 90, toRfq: 10 } }, 'C2 five at once');
    const stored = await mongoose.model('VendorRFQ').find({ materialRequisition: mr._id, status: { $ne: 2 } }).lean();
    expect(stored).toHaveLength(4);
    expect(new Set(stored.map((r) => r.rfqNumber)).size).toBe(4); // no duplicate number
  });

  test('editing the draft PO of a line combining two MRs lowers BOTH MRs\' "on order" (chaos seed 212: only the PO\'s own MR was recalculated)', async () => {
    const T = 'C3b';
    const s1 = await supplier('C3b-one');
    const mr1 = await mkMr([[`${T} Board`, 100]]);
    const mr2 = await mkMr([[`${T} Board`, 50]]);
    const sources = [{ materialRequisition: idOf(mr1), mrItemIndex: 0, quantity: 100 }, { materialRequisition: idOf(mr2), mrItemIndex: 0, quantity: 50 }];
    const rfq = await A.ok.post('/inventory/rfq', { validUntil: day(5), suppliers: [{ supplier: idOf(s1) }], items: [{ itemType: 'other', itemName: `${T} Board`, quantity: 150, unit: 'Nos', sources }] });
    await send(rfq);
    const q1 = await quote(rfq, s1, [[`${T} Board`, 150, 10]]);
    await A.ok.post(`/inventory/rfq/${rfq._id}/select-quote`, { quoteId: idOf(q1) });
    const { purchaseOrders: [po] } = await A.ok.post(`/inventory/rfq/${rfq._id}/generate-po`);
    await expectPlan(mr1, { [`${T} Board`]: { po: 100 } }, 'C3b mr1 on order');
    await expectPlan(mr2, { [`${T} Board`]: { po: 50 } }, 'C3b mr2 on order');
    // The draft lowered to 60: the oldest source (MR1) keeps 60, MR2 nothing; both MRs say so at once
    const full = await A.ok.get(`/inventory/purchase-order/${po._id}`);
    const items = full.items.map((l) => ({ _id: l._id, itemType: l.itemType, itemName: l.itemName, quantity: 60, rate: l.rate, gstPercent: l.gstPercent, unit: l.unit }));
    await A.ok.put(`/inventory/purchase-order/${po._id}`, { items, __v: full.__v });
    const poQtyOf = async (mr) => (await mongoose.model('MaterialRequisition').findById(idOf(mr)).lean()).items[0].poQty;
    expect({ mr1: await poQtyOf(mr1), mr2: await poQtyOf(mr2) }).toEqual({ mr1: 60, mr2: 0 });
    await expectConsistent('C3b combined line lowered on the draft PO');
  });

  test('one RFQ line combining two MRs (sources): covers both, split award, PO lines keep their MRs; mixed item types refused', async () => {
    const T = 'C3';
    const s1 = await supplier('C3-one');
    const s2 = await supplier('C3-two');
    const mr1 = await mkMr([[`${T} Board`, 100]]);
    const mr2 = await mkMr([[`${T} Board`, 50], [`${T} Varnish`, 10, { itemType: 'ink' }]]);
    // Sum of the sources ≠ the line: refused; a source above its MR's need: refused
    const line = (qty, a, b) => ({ itemType: 'other', itemName: `${T} Board`, quantity: qty, unit: 'Nos', sources: [{ materialRequisition: idOf(mr1), mrItemIndex: 0, quantity: a }, { materialRequisition: idOf(mr2), mrItemIndex: 0, quantity: b }] });
    refused(await A.post('/inventory/rfq', { validUntil: day(5), suppliers: [{ supplier: idOf(s1) }], items: [line(140, 100, 50)] }), /add up to 150/, 'C3 sum');
    refused(await A.post('/inventory/rfq', { validUntil: day(5), suppliers: [{ supplier: idOf(s1) }], items: [line(160, 100, 60)] }), /only 50/, 'C3 over source');
    // Mixed item types on one RFQ (other + ink from MR2)
    refused(await A.post('/inventory/rfq', { materialRequisition: idOf(mr2), validUntil: day(5), suppliers: [{ supplier: idOf(s1) }], items: [
      { itemType: 'other', itemName: `${T} Board`, quantity: 50, unit: 'Nos', mrItemIndex: 0 },
      { itemType: 'ink', itemName: `${T} Varnish`, quantity: 10, unit: 'Nos', mrItemIndex: 1 },
    ] }), /one item type/, 'C3 mixed');
    // A supplier who sells only paper, asked for 'other': refused
    const paperOnly = await supplier('C3-paper', ['paper']);
    refused(await A.post('/inventory/rfq', { validUntil: day(5), suppliers: [{ supplier: idOf(paperOnly) }], items: [line(150, 100, 50)] }), /does not supply/, 'C3 wrong supplier type');
    await expectPlan(mr1, { [`${T} Board`]: { toRfq: 100, rfq: 0 } }, 'C3 refusals');

    const rfq = await A.ok.post('/inventory/rfq', { validUntil: day(5), suppliers: [{ supplier: idOf(s1) }, { supplier: idOf(s2) }], items: [line(150, 100, 50)] });
    await expectPlan(mr1, { [`${T} Board`]: { toRfq: 0, rfq: 100 } }, 'C3 mr1 covered');
    await expectPlan(mr2, { [`${T} Board`]: { toRfq: 0, rfq: 50 }, [`${T} Varnish`]: { toRfq: 10 } }, 'C3 mr2 covered');
    // Either MR on its own: nothing more
    refused(await A.post('/inventory/rfq', rfqBody(mr2, [[`${T} Board`, 1]], [s1])), /only 0/, 'C3 mr2 again');

    await send(rfq);
    const q1 = await quote(rfq, s1, [[`${T} Board`, 150, 10]]);
    const q2 = await quote(rfq, s2, [[`${T} Board`, 150, 11]]);
    await A.ok.post(`/inventory/rfq/${rfq._id}/select-quote`, { awards: [{ rfqItemIndex: 0, quoteId: idOf(q1), quantity: 90 }, { rfqItemIndex: 0, quoteId: idOf(q2), quantity: 60 }], selectionReason: 'split the board' });
    const made = await A.ok.post(`/inventory/rfq/${rfq._id}/generate-po`);
    expect(made.purchaseOrders).toHaveLength(2);
    const po1 = made.purchaseOrders.find((p) => idOf(p.supplier) === idOf(s1));
    const po2 = made.purchaseOrders.find((p) => idOf(p.supplier) === idOf(s2));
    expect(po1.items[0].sources.map((x) => x.quantity)).toEqual([90]);
    expect(po2.items[0].sources.map((x) => x.quantity)).toEqual([10, 50]);
    await expectPlan(mr1, { [`${T} Board`]: { po: 100, rfq: 0, toRfq: 0 } }, 'C3 mr1 on order');
    await expectPlan(mr2, { [`${T} Board`]: { po: 50, rfq: 0, toRfq: 0 } }, 'C3 mr2 on order');
    // The second PO (10 for MR1 + 50 for MR2) cancelled: its 60 is open on the RFQ again, for both MRs
    await A.ok.post(`/inventory/purchase-order/${po2._id}/cancel`, { reason: 'supplier two backed out' });
    expect((await getRfq(rfq)).rfqStatus).toBe('closed');
    await expectPlan(mr1, { [`${T} Board`]: { po: 90, rfq: 10, toRfq: 0 } }, 'C3 mr1 after cancel');
    await expectPlan(mr2, { [`${T} Board`]: { po: 0, rfq: 50, toRfq: 0 } }, 'C3 mr2 after cancel');
    // Released to a new RFQ: both MRs can be requested again
    await A.ok.post(`/inventory/rfq/${rfq._id}/drop-award`, { purchaseOrderId: idOf(po2), reason: 'buy the rest on a new RFQ' });
    await expectPlan(mr1, { [`${T} Board`]: { po: 90, rfq: 0, toRfq: 10 } }, 'C3 mr1 released');
    await expectPlan(mr2, { [`${T} Board`]: { po: 0, rfq: 0, toRfq: 50 } }, 'C3 mr2 released');
  });

  test('an RFQ for an MR cannot carry an extra line that is not on the MR (user rule 2026-10-24): refused, MR plan untouched', async () => {
    const T = 'C4';
    const s1 = await supplier('C4-one');
    const mr = await mkMr([[`${T} Board`, 100]]);
    const body = rfqBody(mr, [[`${T} Board`, 100]], [s1]);
    body.items.push({ itemType: 'other', itemName: `${T} Something else`, quantity: 5000, unit: 'Nos' });
    const res = await A.post('/inventory/rfq', body);
    expect(res.status).toBe(400);
    expect(res.body.message).toMatch(/is not on Material Requisition/);
    await expectPlan(mr, { [`${T} Board`]: { rfq: 0, toRfq: 100 } }, 'C4 extra line refused');
  });
});

// =================================================================================== 2. draft edit / delete / send
describe('2. draft RFQ: edit, delete, send (and races)', () => {
  test('edit a draft (qty up to toRfq, stale version refused), delete it (quantity back); sent RFQ cannot be edited / deleted', async () => {
    const T = 'D1';
    const s1 = await supplier('D1-one');
    const s2 = await supplier('D1-two');
    const mr = await mkMr([[`${T} Board`, 100]]);
    const rfq = await newRfq(mr, [[`${T} Board`, 60]], [s1]);
    const fresh = await getRfq(rfq);
    const edited = await A.ok.put(`/inventory/rfq/${rfq._id}`, { items: rfqBody(mr, [[`${T} Board`, 100]], [s1]).items, __v: fresh.__v });
    expect(edited.items[0].quantity).toBe(100);
    await expectPlan(mr, { [`${T} Board`]: { rfq: 100, toRfq: 0 } }, 'D1 edited to 100');
    refused(await A.put(`/inventory/rfq/${rfq._id}`, { items: rfqBody(mr, [[`${T} Board`, 101]], [s1]).items, __v: edited.__v }), /only 100/, 'D1 edit 101');
    // The version the screen opened is old now
    refused(await A.put(`/inventory/rfq/${rfq._id}`, { items: rfqBody(mr, [[`${T} Board`, 50]], [s1]).items, __v: fresh.__v }), null, 'D1 stale version');
    expect((await getRfq(rfq)).items[0].quantity).toBe(100);
    // Suppliers changed; a supplier twice refused
    const v = (await getRfq(rfq)).__v;
    await A.ok.put(`/inventory/rfq/${rfq._id}`, { suppliers: [{ supplier: idOf(s1) }, { supplier: idOf(s2) }], __v: v });
    refused(await A.put(`/inventory/rfq/${rfq._id}`, { suppliers: [{ supplier: idOf(s1) }, { supplier: idOf(s1) }], __v: v + 1 }), /twice/, 'D1 supplier twice');
    expect((await getRfq(rfq)).suppliers).toHaveLength(2);
    await expectConsistent('D1 suppliers edited');

    // Delete the draft: the 100 is back to request
    await A.ok.delete(`/inventory/rfq/${rfq._id}`);
    await expectPlan(mr, { [`${T} Board`]: { rfq: 0, toRfq: 100 } }, 'D1 deleted');
    refused(await A.delete(`/inventory/rfq/${rfq._id}`), /not found/i, 'D1 delete twice');
    refused(await A.post(`/inventory/rfq/${rfq._id}/send`, { sendVia: 'manual' }), /not found/i, 'D1 send deleted');

    // A sent RFQ: no edit, no delete
    const r2 = await newRfq(mr, [[`${T} Board`, 100]], [s1]);
    await send(r2);
    refused(await A.put(`/inventory/rfq/${r2._id}`, { remarks: 'late change', __v: (await getRfq(r2)).__v }), /Only draft/, 'D1 edit sent');
    refused(await A.delete(`/inventory/rfq/${r2._id}`), /Only draft/, 'D1 delete sent');
    // Sending a draft whose deadline has passed: refused (the deadline is set again first)
    const r3mr = await mkMr([[`${T} Glue`, 10]]);
    const r3 = await A.ok.post('/inventory/rfq', { ...rfqBody(r3mr, [[`${T} Glue`, 10]], [s1]), validUntil: day(0), rfqDate: day(0) });
    refused(await A.post(`/inventory/rfq/${r3._id}/send`, { sendVia: 'manual' }), /deadline has already passed/, 'D1 send past deadline');
    expect((await getRfq(r3)).rfqStatus).toBe('draft');
    await expectConsistent('D1 end');
  });

  test('delete and send of the same draft at the same moment: never both (a sent RFQ must not vanish)', async () => {
    const T = 'D2';
    const s1 = await supplier('D2-one');
    const outcomes = [];
    for (let round = 0; round < 6; round += 1) {
      // eslint-disable-next-line no-await-in-loop
      const mr = await mkMr([[`${T} Board ${round}`, 10]]);
      // eslint-disable-next-line no-await-in-loop
      const rfq = await newRfq(mr, [[`${T} Board ${round}`, 10]], [s1]);
      // eslint-disable-next-line no-await-in-loop
      const [sent, deleted] = await Promise.all([
        A.post(`/inventory/rfq/${rfq._id}/send`, { sendVia: 'manual' }),
        A.delete(`/inventory/rfq/${rfq._id}`),
      ]);
      // eslint-disable-next-line no-await-in-loop
      const stored = await mongoose.model('VendorRFQ').findById(rfq._id).lean();
      outcomes.push({ round, send: sent.status, del: deleted.status, rfqStatus: stored.rfqStatus, deleted: stored.status === 2 });
      expect(sent.status).toBeLessThan(500);
      expect(deleted.status).toBeLessThan(500);
    }
    // Never: the send answered "sent" and the delete answered "deleted" (a sent RFQ deleted, its suppliers asked for nothing)
    expect(outcomes.filter((o) => o.send === 200 && o.del === 200)).toEqual([]);
    // Never: a deleted RFQ that is marked sent
    expect(outcomes.filter((o) => o.deleted && o.rfqStatus !== 'draft')).toEqual([]);
  });

  test('send three times at once: sent once, one "marked as sent" entry', async () => {
    const T = 'D3';
    const s1 = await supplier('D3-one');
    const mr = await mkMr([[`${T} Board`, 10]]);
    const rfq = await newRfq(mr, [[`${T} Board`, 10]], [s1]);
    const res = await Promise.all([0, 1, 2].map(() => A.post(`/inventory/rfq/${rfq._id}/send`, { sendVia: 'manual' })));
    expect(res.map((r) => r.status).sort()).toEqual([200, 400, 400]);
    res.filter((r) => r.status === 400).forEach((r) => refused(r, /already sent|Only draft/, 'D3'));
    expect((await logTypes(rfq)).filter((t) => t === 'manual_sent')).toHaveLength(1);
    expect((await getRfq(rfq)).rfqStatus).toBe('sent');
    await expectPlan(mr, { [`${T} Board`]: { rfq: 10, toRfq: 0 } }, 'D3 sent once');
  });
});

// =================================================================================== 3. suppliers after send
describe('3. suppliers after sending: add, withdraw, ask again', () => {
  test('add / withdraw / re-add, quoted supplier cannot be withdrawn, status follows, links follow, history kept', async () => {
    const T = 'S1';
    const [s1, s2, s3] = [await supplier('S1-one'), await supplier('S1-two'), await supplier('S1-three')];
    const paperOnly = await supplier('S1-paper', ['paper']);
    const mr = await mkMr([[`${T} Board`, 100]]);
    const rfq = await newRfq(mr, [[`${T} Board`, 100]], [s1, s2]);
    // Before sending: no link, no adding
    const draftEntry = (await getRfq(rfq)).suppliers[0];
    refused(await A.get(`/inventory/rfq/${rfq._id}/suppliers/${draftEntry._id}/link`), /Send the RFQ first/, 'S1 link on draft');
    refused(await A.post(`/inventory/rfq/${rfq._id}/suppliers`, { supplierIds: [idOf(s3)], sendVia: 'manual' }), /waiting for quotations/, 'S1 add on draft');
    await send(rfq);

    await A.ok.post(`/inventory/rfq/${rfq._id}/suppliers`, { supplierIds: [idOf(s3)], sendVia: 'manual' });
    let r = await getRfq(rfq);
    expect(r.suppliers.map((e) => e.responseStatus)).toEqual(['pending', 'pending', 'pending']);
    expect(r.suppliers[2].addedAfterSend).toBe(true);
    refused(await A.post(`/inventory/rfq/${rfq._id}/suppliers`, { supplierIds: [idOf(s3)], sendVia: 'manual' }), /already part/, 'S1 add twice');
    refused(await A.post(`/inventory/rfq/${rfq._id}/suppliers`, { supplierIds: [idOf(paperOnly)], sendVia: 'manual' }), /does not supply/, 'S1 add wrong type');
    refused(await A.post(`/inventory/rfq/${rfq._id}/suppliers`, { supplierIds: [idOf(new mongoose.Types.ObjectId())], sendVia: 'manual' }), /not found/, 'S1 add unknown');
    expect((await getRfq(rfq)).suppliers).toHaveLength(3);

    // s1 quotes → partially received; s1 cannot be withdrawn now
    await quote(rfq, s1, [[`${T} Board`, 100, 10]]);
    expect((await getRfq(rfq)).rfqStatus).toBe('partially_received');
    const e1 = await entryOf(rfq, s1);
    refused(await A.post(`/inventory/rfq/${rfq._id}/suppliers/${e1._id}/withdraw`, { reason: 'changed mind' }), /already quoted/, 'S1 withdraw quoted');
    // Withdraw s2 and s3 (pending): only s1 is asked, and it quoted → all received
    const e2 = await entryOf(rfq, s2);
    const e3 = await entryOf(rfq, s3);
    await A.ok.post(`/inventory/rfq/${rfq._id}/suppliers/${e2._id}/withdraw`, { reason: 'wrong supplier' });
    expect((await getRfq(rfq)).rfqStatus).toBe('partially_received');
    refused(await A.post(`/inventory/rfq/${rfq._id}/suppliers/${e2._id}/withdraw`, { reason: 'again' }), /already withdrawn/, 'S1 withdraw twice');
    await A.ok.post(`/inventory/rfq/${rfq._id}/suppliers/${e3._id}/withdraw`, { reason: 'not needed' });
    expect((await getRfq(rfq)).rfqStatus).toBe('all_received');
    // A withdrawn supplier: no quote, no link
    refused(await A.post(`/inventory/rfq/${rfq._id}/quote`, quoteBody(rfq, s2, [[`${T} Board`, 100, 9]])), /withdrawn/, 'S1 quote withdrawn');
    refused(await A.get(`/inventory/rfq/${rfq._id}/suppliers/${e2._id}/link`), /withdrawn/, 'S1 link withdrawn');
    // Asked again: pending again, can quote
    await A.ok.post(`/inventory/rfq/${rfq._id}/suppliers`, { supplierIds: [idOf(s2)], sendVia: 'manual' });
    r = await getRfq(rfq);
    expect(r.rfqStatus).toBe('partially_received');
    expect(r.suppliers.find((e) => idOf(e.supplier) === idOf(s2)).responseStatus).toBe('pending');
    const q2 = await quote(rfq, s2, [[`${T} Board`, 100, 9]]);
    expect((await getRfq(rfq)).rfqStatus).toBe('all_received'); // s3 is still withdrawn, s1 + s2 quoted: everyone asked answered
    // History: added, withdrawn ×2, asked again, quotes recorded
    const types = await logTypes(rfq);
    expect(types.filter((t) => t === 'supplier_added')).toHaveLength(2);
    expect(types.filter((t) => t === 'supplier_withdrawn')).toHaveLength(2);
    expect(types.filter((t) => t === 'quote_recorded')).toHaveLength(2);
    await expectPlan(mr, { [`${T} Board`]: { rfq: 100, toRfq: 0 } }, 'S1 suppliers moved');

    // After a supplier is selected: no add, no withdraw
    await A.ok.post(`/inventory/rfq/${rfq._id}/select-quote`, { quoteId: idOf(q2), selectionReason: 'cheapest' });
    refused(await A.post(`/inventory/rfq/${rfq._id}/suppliers`, { supplierIds: [idOf(s3)], sendVia: 'manual' }), /waiting for quotations/, 'S1 add after select');
    refused(await A.post(`/inventory/rfq/${rfq._id}/suppliers/${e3._id}/withdraw`, {}), /waiting for quotations/, 'S1 withdraw after select');
    await expectConsistent('S1 end');
  });

  test('the status after withdrawing: s1 + s2 quoted, s3 withdrawn → every asked supplier answered = all received', async () => {
    const T = 'S2';
    const [s1, s2, s3] = [await supplier('S2-one'), await supplier('S2-two'), await supplier('S2-three')];
    const mr = await mkMr([[`${T} Board`, 100]]);
    const rfq = await newRfq(mr, [[`${T} Board`, 100]], [s1, s2, s3]);
    await send(rfq);
    await quote(rfq, s1, [[`${T} Board`, 100, 10]]);
    await A.ok.post(`/inventory/rfq/${rfq._id}/suppliers/${(await entryOf(rfq, s3))._id}/withdraw`, { reason: 'not needed' });
    await quote(rfq, s2, [[`${T} Board`, 100, 9]]);
    expect((await getRfq(rfq)).rfqStatus).toBe('all_received');
    await expectConsistent('S2');
  });
});

// =================================================================================== 4. quotes
describe('4. quotes: staff, supplier link, partial, edit, expiry, rate 0, GST', () => {
  test('quote qty > RFQ qty refused on every path (staff, staff edit, supplier link, link revision); partial accepted; edit after selection refused', async () => {
    const T = 'Q1';
    const [s1, s2, s3] = [await supplier('Q1-one'), await supplier('Q1-two'), await supplier('Q1-three')];
    const mr = await mkMr([[`${T} Board`, 100], [`${T} Glue`, 40]]);
    const rfq = await newRfq(mr, [[`${T} Board`, 100], [`${T} Glue`, 40]], [s1, s2, s3]);
    // Draft: no quote
    refused(await A.post(`/inventory/rfq/${rfq._id}/quote`, quoteBody(rfq, s1, [[`${T} Board`, 100, 10]])), /sent RFQs/, 'Q1 quote on draft');
    await send(rfq);
    // Staff entry
    refused(await A.post(`/inventory/rfq/${rfq._id}/quote`, quoteBody(rfq, s1, [[`${T} Board`, 101, 10], [`${T} Glue`, 40, 3]])), /cannot be more/, 'Q1 staff 101');
    refused(await A.post(`/inventory/rfq/${rfq._id}/quote`, quoteBody(rfq, s1, [[`${T} Board`, -1, 10]])), null, 'Q1 staff negative');
    const badLine = quoteBody(rfq, s1, [[`${T} Board`, 10, 10]]);
    badLine.items[0].rfqItemIndex = 7;
    refused(await A.post(`/inventory/rfq/${rfq._id}/quote`, badLine), /not on/, 'Q1 unknown line');
    refused(await A.post(`/inventory/rfq/${rfq._id}/quote`, quoteBody(rfq, await supplier('Q1-stranger'), [[`${T} Board`, 10, 10]])), /not in the RFQ supplier list/, 'Q1 stranger');
    expect((await getRfq(rfq)).rfqStatus).toBe('sent');
    const q1 = await quote(rfq, s1, [[`${T} Board`, 100, 10], [`${T} Glue`, 40, 3]]);
    refused(await A.post(`/inventory/rfq/${rfq._id}/quote`, quoteBody(rfq, s1, [[`${T} Board`, 90, 9]])), /already received/, 'Q1 twice');
    // Two staff entries for s3 at the same moment: one quote only
    const twin = await Promise.all([0, 1].map(() => A.post(`/inventory/rfq/${rfq._id}/quote`, quoteBody(rfq, s3, [[`${T} Board`, 50, 12], [`${T} Glue`, 40, 4]]))));
    expect(twin.map((x) => x.status).sort()).toEqual([200, twin.find((x) => x.status !== 200)?.status].sort());
    expect(twin.every((x) => x.status < 500)).toBe(true);
    expect(await mongoose.model('VendorQuote').countDocuments({ vendorRFQ: rfq._id, supplier: s3._id, status: { $ne: 2 } })).toBe(1);

    // Supplier link (s2): page open; more than asked refused; partial accepted; revised; revision above refused
    const token = await tokenOf(rfq, s2);
    const page = await portal.get(token);
    expect(page.status).toBe(200);
    const item = (i, qty, rate) => ({ rfqItemIndex: i, isAvailable: true, quotedQty: qty, rate, gstPercent: 18, deliveryDays: 5 });
    const boardI = lineIdx(rfq, `${T} Board`);
    const glueI = lineIdx(rfq, `${T} Glue`);
    const over = await portal.quote(token, { validUntil: day(20), items: [item(boardI, 101, 9), item(glueI, 40, 3)] });
    refused(over, /we need 100/, 'Q1 portal 101');
    refused(await portal.quote(token, { validUntil: day(20), items: [item(boardI, 70, 9)] }), /answer every item/, 'Q1 portal missing line');
    refused(await portal.quote(token, { validUntil: day(-3), items: [item(boardI, 70, 9), item(glueI, 40, 3)] }), /validity/, 'Q1 portal past validity');
    refused(await portal.quote(token, { validUntil: day(20), items: [item(boardI, 70, 0), item(glueI, 40, 3)] }), /Rate must be more than 0/, 'Q1 portal rate 0');
    const partial = await portal.quote(token, { validUntil: day(20), items: [item(boardI, 70, 9), item(glueI, 40, 3)] });
    expect(partial.status).toBe(200);
    expect((await getRfq(rfq)).rfqStatus).toBe('all_received');
    const q2doc = await mongoose.model('VendorQuote').findOne({ vendorRFQ: rfq._id, supplier: s2._id, status: { $ne: 2 } }).lean();
    expect(q2doc).toMatchObject({ submittedVia: 'vendor_link', quoteStatus: 'received' });
    expect(q2doc.items[boardI].quotedQty).toBe(70);
    const revise = await portal.quote(token, { validUntil: day(20), items: [item(boardI, 80, 8.5), item(glueI, 40, 3)] });
    expect(revise.status).toBe(200);
    refused(await portal.quote(token, { validUntil: day(20), items: [item(boardI, 100.5, 8.5), item(glueI, 40, 3)] }), /we need 100/, 'Q1 portal revision over');
    const q2rev = await mongoose.model('VendorQuote').findById(q2doc._id).lean();
    expect(q2rev).toMatchObject({ revision: 1 });
    expect(q2rev.items[boardI].quotedQty).toBe(80);

    // Staff edit of the link quote: without the version → 409; old version → 409; over → 400; right → saved
    const editItems = (qty) => [{ rfqItemIndex: boardI, itemName: `${T} Board`, quotedQty: qty, unit: 'Nos', rate: 8.5 }, { rfqItemIndex: glueI, itemName: `${T} Glue`, quotedQty: 40, unit: 'Nos', rate: 3 }];
    refused(await A.put(`/inventory/rfq/quote/${q2doc._id}`, { items: editItems(90) }), /through its link/, 'Q1 staff edit no version');
    refused(await A.put(`/inventory/rfq/quote/${q2doc._id}`, { items: editItems(90), revision: 0 }), /revised/, 'Q1 staff edit old version');
    refused(await A.put(`/inventory/rfq/quote/${q2doc._id}`, { items: editItems(100.01), revision: 1 }), /cannot be more/, 'Q1 staff edit over');
    await A.ok.put(`/inventory/rfq/quote/${q2doc._id}`, { items: editItems(90), revision: 1 });
    // Staff edit of a staff quote over the RFQ: refused
    refused(await A.put(`/inventory/rfq/quote/${idOf(q1)}`, { items: [{ rfqItemIndex: boardI, itemName: `${T} Board`, quotedQty: 150, unit: 'Nos', rate: 10 }] }), /cannot be more/, 'Q1 staff edit s1 over');
    expect((await mongoose.model('VendorQuote').findById(idOf(q1)).lean()).items[boardI].quotedQty).toBe(100);
    await expectConsistent('Q1 quotes in');

    // Award the partial quote 90 + s1 10 on Board, Glue to s3
    const q3 = await mongoose.model('VendorQuote').findOne({ vendorRFQ: rfq._id, supplier: s3._id, status: { $ne: 2 } }).lean();
    refused(await A.post(`/inventory/rfq/${rfq._id}/select-quote`, { awards: [{ rfqItemIndex: boardI, quoteId: idOf(q2doc), quantity: 91 }] }), /quoted 90/, 'Q1 award over partial');
    await A.ok.post(`/inventory/rfq/${rfq._id}/select-quote`, { awards: [
      { rfqItemIndex: boardI, quoteId: idOf(q2doc), quantity: 90 }, { rfqItemIndex: boardI, quoteId: idOf(q1), quantity: 10 },
      { rfqItemIndex: glueI, quoteId: idOf(q3), quantity: 40 },
    ], selectionReason: 'cheapest per line' });
    expect(await quoteStatuses(rfq)).toEqual({ [idOf(q1)]: 'selected', [idOf(q2doc)]: 'selected', [idOf(q3)]: 'selected' });
    // After selection: the link is closed, staff edits refused
    refused(await portal.quote(token, { validUntil: day(20), items: [item(boardI, 90, 8), item(glueI, 40, 3)] }), /closed|can no longer be changed/, 'Q1 portal after select');
    refused(await A.put(`/inventory/rfq/quote/${idOf(q1)}`, { items: editItems(10) }), /Only received|no longer takes/, 'Q1 staff edit after select');
    await expectPlan(mr, { [`${T} Board`]: { rfq: 100, toRfq: 0, po: 0 }, [`${T} Glue`]: { rfq: 40 } }, 'Q1 awarded');
  });

  test('fixed: a staff change of a quotation (rate 10 → 7, qty 100 → 80) leaves no entry in the RFQ history', async () => {
    const T = 'Q2';
    const s1 = await supplier('Q2-one');
    const mr = await mkMr([[`${T} Board`, 100]]);
    const rfq = await newRfq(mr, [[`${T} Board`, 100]], [s1]);
    await send(rfq);
    const q = await quote(rfq, s1, [[`${T} Board`, 100, 10]]);
    const before = (await getRfq(rfq)).communicationLog.length;
    await A.ok.put(`/inventory/rfq/quote/${idOf(q)}`, { items: [{ rfqItemIndex: 0, itemName: `${T} Board`, quotedQty: 80, unit: 'Nos', rate: 7 }] });
    const after = await getRfq(rfq);
    const feed = JSON.stringify(await A.ok.get(`/inventory/activity/rfq/${rfq._id}`));
    // A rate cut from 10 to 7 by staff must be traceable on the RFQ (communication log or activity)
    const logged = after.communicationLog.length > before || feed.includes(q.quoteNumber) && /edit|chang|updat|revis/i.test(feed);
    expect({ step: 'Q2 quote edited by staff', historyEntry: logged }).toEqual({ step: 'Q2 quote edited by staff', historyEntry: true });
  });

  test('expired quote cannot be awarded (until extended); expiry between award and Send for PO; rate 0 and missing / wrong GST', async () => {
    const T = 'Q3';
    const [s1, s2] = [await supplier('Q3-one'), await supplier('Q3-two')];
    // A GST-registered supplier (an unregistered one charges no GST: its lines are 0% by rule)
    seq += 1;
    const s3 = await Supplier.create({ ...base, gstRegistrationType: 'registered', supplierName: `Aggr Q3-registered ${seq}`, itemTypes: ['other'] });
    const mr = await mkMr([[`${T} Board`, 100]]);
    const rfq = await newRfq(mr, [[`${T} Board`, 100]], [s1, s2, s3]);
    await send(rfq);
    // s1: a quotation already expired when entered (validUntil yesterday): the server accepts it
    const q1res = await A.post(`/inventory/rfq/${rfq._id}/quote`, quoteBody(rfq, s1, [[`${T} Board`, 100, 8]], { validUntil: day(-1) }));
    expect(q1res.status).toBe(200);
    const q1 = q1res.body.data.quote;
    // s2: rate 0
    const q2 = await quote(rfq, s2, [[`${T} Board`, 100, 0]]);
    // s3: GST not an allowed rate → refused; GST left out → the default 18
    refused(await A.post(`/inventory/rfq/${rfq._id}/quote`, quoteBody(rfq, s3, [[`${T} Board`, 100, 9, { gstPercent: 7 }]])), /GST|rate/i, 'Q3 GST 7');
    const q3 = await quote(rfq, s3, [[`${T} Board`, 100, 9]]);
    expect((await mongoose.model('VendorQuote').findById(idOf(q3)).lean()).items[0].gstPercent).toBe(18);
    expect((await getRfq(rfq)).rfqStatus).toBe('all_received');

    refused(await A.post(`/inventory/rfq/${rfq._id}/select-quote`, { quoteId: idOf(q1) }), /has expired/, 'Q3 award expired');
    refused(await A.post(`/inventory/rfq/${rfq._id}/select-quote`, { awards: [{ rfqItemIndex: 0, quoteId: idOf(q1), quantity: 50 }, { rfqItemIndex: 0, quoteId: idOf(q3), quantity: 50 }] }), /has expired/, 'Q3 split with expired');
    refused(await A.post(`/inventory/rfq/${rfq._id}/select-quote`, { quoteId: idOf(q2) }), /no available item with a quantity and a price/, 'Q3 award rate 0');
    refused(await A.post(`/inventory/rfq/${rfq._id}/select-quote`, { awards: [{ rfqItemIndex: 0, quoteId: idOf(q2), quantity: 10 }] }), /did not quote this item/, 'Q3 split rate 0');
    expect((await getRfq(rfq)).rfqStatus).toBe('all_received');
    expect((await getRfq(rfq)).awards).toEqual([]);

    // Extended (confirmed by phone): awardable
    refused(await A.post(`/inventory/rfq/${rfq._id}/quotes/${idOf(q1)}/extend`, { validUntil: day(10), note: 'ok' }), /confirmed/, 'Q3 extend no note');
    await A.ok.post(`/inventory/rfq/${rfq._id}/quotes/${idOf(q1)}/extend`, { validUntil: day(10), note: 'confirmed by phone today' });
    await A.ok.post(`/inventory/rfq/${rfq._id}/select-quote`, { quoteId: idOf(q1), selectionReason: 'cheapest after extension' });
    expect(await quoteStatuses(rfq)).toMatchObject({ [idOf(q1)]: 'selected', [idOf(q2)]: 'rejected', [idOf(q3)]: 'rejected' });
    // It runs out before Send for PO (time passes): no PO, the award stays
    await mongoose.model('VendorQuote').updateOne({ _id: idOf(q1) }, { $set: { validUntil: new Date(Date.now() - 2 * 864e5) } });
    const late = refused(await A.post(`/inventory/rfq/${rfq._id}/generate-po`), /expired/, 'Q3 send for PO expired');
    expect(late.body.message).toMatch(/Ask the supplier to extend it/);
    expect(await livePosOf(rfq)).toHaveLength(0);
    await expectPlan(mr, { [`${T} Board`]: { rfq: 100, po: 0, toRfq: 0 } }, 'Q3 expired at send for PO');
    // Re-awarded to the other valid quotation (from the expired quote)
    await A.ok.post(`/inventory/rfq/${rfq._id}/reaward`, { fromQuoteId: idOf(q1), quoteId: idOf(q3), reason: 'q1 ran out, take s3' });
    const made = await A.ok.post(`/inventory/rfq/${rfq._id}/generate-po`);
    expect(idOf(made.purchaseOrder.supplier)).toBe(idOf(s3));
    expect(made.purchaseOrder.poNumber).toBeUndefined();
    await expectPlan(mr, { [`${T} Board`]: { rfq: 0, po: 100, toRfq: 0 } }, 'Q3 PO from s3');
    await expectQuotesMatchAwards(rfq, 'Q3');
  });

  test('fixed: a removed quotation cannot be entered again (staff 409, supplier link 500): the soft-deleted quote still holds the unique {vendorRFQ, supplier} index', async () => {
    const T = 'Q4';
    const [s1, s2] = [await supplier('Q4-one'), await supplier('Q4-two')];
    const mr = await mkMr([[`${T} Board`, 100]]);
    const rfq = await newRfq(mr, [[`${T} Board`, 100]], [s1, s2]);
    await send(rfq);
    const q1 = await quote(rfq, s1, [[`${T} Board`, 100, 80]]);
    refused(await A.post(`/inventory/rfq/${rfq._id}/quotes/${idOf(q1)}/remove`, { reason: 'x' }), /reason/, 'Q4 remove no reason');
    await A.ok.post(`/inventory/rfq/${rfq._id}/quotes/${idOf(q1)}/remove`, { reason: 'typed 80 instead of 8' });
    expect((await entryOf(rfq, s1)).responseStatus).toBe('pending');
    expect((await getRfq(rfq)).rfqStatus).toBe('sent');
    expect(await logTypes(rfq)).toContain('quote_removed');
    await expectConsistent('Q4 removed');
    // The correct quotation, entered by staff ("a correct one can be entered")
    const staff = await A.post(`/inventory/rfq/${rfq._id}/quote`, quoteBody(rfq, s1, [[`${T} Board`, 100, 8]]));
    // ...or by the supplier on its link ("or the supplier quotes again on its link")
    const token = await tokenOf(rfq, s1);
    const viaLink = await portal.quote(token, { validUntil: day(20), items: [{ rfqItemIndex: 0, isAvailable: true, quotedQty: 100, rate: 8, gstPercent: 18, deliveryDays: 4 }] });
    await expectConsistent('Q4 re-entry tried');
    expect({ staff: staff.status, staffMessage: staff.body?.message, link: viaLink.status }).toEqual({ staff: 200, staffMessage: expect.anything(), link: 200 });
  });

  test('remove a quotation: refused once a supplier is selected', async () => {
    const T = 'Q5';
    const [s1, s2] = [await supplier('Q5-one'), await supplier('Q5-two')];
    const mr = await mkMr([[`${T} Board`, 100]]);
    const rfq = await newRfq(mr, [[`${T} Board`, 100]], [s1, s2]);
    await send(rfq);
    const q1 = await quote(rfq, s1, [[`${T} Board`, 100, 8]]);
    await quote(rfq, s2, [[`${T} Board`, 100, 9]]);
    await A.ok.post(`/inventory/rfq/${rfq._id}/select-quote`, { quoteId: idOf(q1) });
    refused(await A.post(`/inventory/rfq/${rfq._id}/quotes/${idOf(q1)}/remove`, { reason: 'too late now' }), /undo the selection first/, 'Q5 remove after select');
    expect((await quoteStatuses(rfq))[idOf(q1)]).toBe('selected');
    await expectConsistent('Q5');
  });
});

// =================================================================================== 5. award / undo
describe('5. award: single, split, undo, re-award, races', () => {
  const setup3 = async (T, quoted = [100, 100, 50]) => {
    const [s1, s2, s3] = [await supplier(`${T}-one`), await supplier(`${T}-two`), await supplier(`${T}-three`)];
    const mr = await mkMr([[`${T} Board`, 100]]);
    const rfq = await newRfq(mr, [[`${T} Board`, 100]], [s1, s2, s3]);
    await send(rfq);
    const q1 = await quote(rfq, s1, [[`${T} Board`, quoted[0], 10]]);
    const q2 = await quote(rfq, s2, [[`${T} Board`, quoted[1], 11]]);
    const q3 = await quote(rfq, s3, [[`${T} Board`, quoted[2], 9]]);
    return { s1, s2, s3, mr, rfq, q1, q2, q3 };
  };

  test('split rules: sum > RFQ refused, above a quote refused, same quote twice refused; less than the line leaves the rest to buy; undo; re-award the other supplier', async () => {
    const T = 'A1';
    const { mr, rfq, q1, q2, q3 } = await setup3(T);
    const aw = (q, quantity) => ({ rfqItemIndex: 0, quoteId: idOf(q), quantity });
    refused(await A.post(`/inventory/rfq/${rfq._id}/select-quote`, { awards: [aw(q1, 60), aw(q2, 50)] }), /add up to 110/, 'A1 sum 110');
    refused(await A.post(`/inventory/rfq/${rfq._id}/select-quote`, { awards: [aw(q3, 60)] }), /quoted 50/, 'A1 over q3');
    refused(await A.post(`/inventory/rfq/${rfq._id}/select-quote`, { awards: [aw(q1, 30), aw(q1, 30)] }), /awarded twice/, 'A1 twice');
    refused(await A.post(`/inventory/rfq/${rfq._id}/select-quote`, { awards: [aw(q1, 0)] }), /more than 0/, 'A1 zero');
    refused(await A.post(`/inventory/rfq/${rfq._id}/select-quote`, { awards: [{ rfqItemIndex: 3, quoteId: idOf(q1), quantity: 5 }] }), /Line 4 is not on/, 'A1 line 4');
    refused(await A.post(`/inventory/rfq/${rfq._id}/select-quote`, { awards: [aw(new mongoose.Types.ObjectId(), 5)] }), /is not on/, 'A1 foreign quote');
    expect((await getRfq(rfq)).rfqStatus).toBe('all_received');
    await expectQuotesMatchAwards(rfq, 'A1 nothing awarded');

    // 50 to s3 + 30 to s1: 20 of the line not awarded → back to buy on the MR
    await A.ok.post(`/inventory/rfq/${rfq._id}/select-quote`, { awards: [aw(q3, 50), aw(q1, 30)], selectionReason: 'cheapest first' });
    expect((await getRfq(rfq)).rfqStatus).toBe('closed');
    await expectQuotesMatchAwards(rfq, 'A1 split');
    await expectPlan(mr, { [`${T} Board`]: { rfq: 80, toRfq: 20, po: 0 } }, 'A1 split 80 of 100');
    // Second selection while closed: refused
    refused(await A.post(`/inventory/rfq/${rfq._id}/select-quote`, { quoteId: idOf(q2) }), /after receiving quotes/, 'A1 select again');

    // Undo: back to all received, every quote selectable
    refused(await A.post(`/inventory/rfq/${rfq._id}/undo-selection`, { reason: 'no' }), /reason/, 'A1 undo no reason');
    await A.ok.post(`/inventory/rfq/${rfq._id}/undo-selection`, { reason: 'supplier three can do more by phone' });
    const back = await getRfq(rfq);
    expect(back).toMatchObject({ rfqStatus: 'all_received', awards: [] });
    expect(Object.values(await quoteStatuses(rfq))).toEqual(['received', 'received', 'received']);
    await expectPlan(mr, { [`${T} Board`]: { rfq: 100, toRfq: 0 } }, 'A1 undone');
    // Re-award to the other supplier, full
    await A.ok.post(`/inventory/rfq/${rfq._id}/select-quote`, { quoteId: idOf(q2), selectionReason: 'one supplier for all' });
    expect(await awardsOf(rfq)).toEqual([{ line: 0, quote: idOf(q2), qty: 100, po: null, released: false }]);
    await expectQuotesMatchAwards(rfq, 'A1 re-awarded');
    // Undo / select ×3 in a row: no drift
    for (let i = 0; i < 3; i += 1) {
      // eslint-disable-next-line no-await-in-loop
      await A.ok.post(`/inventory/rfq/${rfq._id}/undo-selection`, { reason: `round ${i} undo again` });
      // eslint-disable-next-line no-await-in-loop
      await A.ok.post(`/inventory/rfq/${rfq._id}/select-quote`, { awards: [aw(i % 2 ? q1 : q2, 70), aw(q3, 30)] });
      // eslint-disable-next-line no-await-in-loop
      await expectPlan(mr, { [`${T} Board`]: { rfq: 100, toRfq: 0, po: 0 } }, `A1 round ${i}`);
      // eslint-disable-next-line no-await-in-loop
      await expectQuotesMatchAwards(rfq, `A1 round ${i}`);
    }
    const feed = JSON.stringify(await A.ok.get(`/inventory/activity/rfq/${rfq._id}`));
    expect(feed).toMatch(/undid the supplier selection/);
    expect((await logTypes(rfq)).filter((t) => t === 'selection_undone')).toHaveLength(4);
  });

  test('award vs award, award vs undo, undo vs undo at the same moment: one wins, quotes match awards', async () => {
    const T = 'A2';
    const { mr, rfq, q1, q2 } = await setup3(T);
    const two = await Promise.all([
      A.post(`/inventory/rfq/${rfq._id}/select-quote`, { quoteId: idOf(q1), selectionReason: 'buyer one' }),
      B.post(`/inventory/rfq/${rfq._id}/select-quote`, { quoteId: idOf(q2), selectionReason: 'buyer two' }),
    ]);
    expect(two.every((r) => r.status < 500)).toBe(true);
    expect(two.filter((r) => r.status === 200)).toHaveLength(1);
    const winner = two[0].status === 200 ? q1 : q2;
    expect((await awardsOf(rfq)).map((a) => a.quote)).toEqual([idOf(winner)]);
    await expectQuotesMatchAwards(rfq, 'A2 award vs award');

    const undos = await Promise.all([0, 1].map(() => A.post(`/inventory/rfq/${rfq._id}/undo-selection`, { reason: 'two clicks on undo' })));
    expect(undos.every((r) => r.status < 500)).toBe(true);
    expect(undos.filter((r) => r.status === 200)).toHaveLength(1);
    expect((await logTypes(rfq)).filter((t) => t === 'selection_undone')).toHaveLength(1);
    await expectQuotesMatchAwards(rfq, 'A2 undo vs undo');

    // Undo vs select from the closed state, many rounds: every result consistent
    for (let i = 0; i < 4; i += 1) {
      // eslint-disable-next-line no-await-in-loop
      await A.ok.post(`/inventory/rfq/${rfq._id}/select-quote`, { quoteId: idOf(q1) });
      // eslint-disable-next-line no-await-in-loop
      const [u, s] = await Promise.all([
        A.post(`/inventory/rfq/${rfq._id}/undo-selection`, { reason: `race round ${i}` }),
        B.post(`/inventory/rfq/${rfq._id}/select-quote`, { quoteId: idOf(q2) }),
      ]);
      expect([u.status, s.status].every((c) => c < 500)).toBe(true);
      // eslint-disable-next-line no-await-in-loop
      const r = await getRfq(rfq);
      if (r.rfqStatus === 'closed') expect(r.awards.length).toBeGreaterThan(0);
      else expect(r.awards).toEqual([]);
      // eslint-disable-next-line no-await-in-loop
      await expectQuotesMatchAwards(rfq, `A2 race ${i}`);
      // eslint-disable-next-line no-await-in-loop
      if (r.rfqStatus === 'closed') await A.ok.post(`/inventory/rfq/${rfq._id}/undo-selection`, { reason: `reset round ${i}` });
    }
    await expectPlan(mr, { [`${T} Board`]: { rfq: 100, toRfq: 0, po: 0 } }, 'A2 end');
  });

  test('a user without the RFQ approve permission cannot award, undo or Send for PO (nor cancel without cancel permission)', async () => {
    const T = 'A3';
    const { mr, rfq, q1 } = await setup3(T);
    const clerk = counted(api(await makeUser({ name: 'RfqClerk', permissions: ['vendorRFQ_read', 'vendorRFQ_create', 'vendorRFQ_update', 'materialRequisition_read'] })));
    // Can read and enter quotes
    expect((await clerk.get(`/inventory/rfq/${rfq._id}`)).status).toBe(200);
    const sel = refused(await clerk.post(`/inventory/rfq/${rfq._id}/select-quote`, { quoteId: idOf(q1) }), /permission/, 'A3 select');
    expect(sel.status).toBe(403);
    expect((await getRfq(rfq)).rfqStatus).toBe('all_received');
    refused(await clerk.post(`/inventory/rfq/${rfq._id}/cancel`, { reason: 'clerk cancels' }), /permission/, 'A3 cancel');
    await A.ok.post(`/inventory/rfq/${rfq._id}/select-quote`, { quoteId: idOf(q1) });
    refused(await clerk.post(`/inventory/rfq/${rfq._id}/undo-selection`, { reason: 'clerk wants undo' }), /permission/, 'A3 undo');
    refused(await clerk.post(`/inventory/rfq/${rfq._id}/generate-po`), /permission/, 'A3 send for PO');
    expect(await livePosOf(rfq)).toHaveLength(0);
    expect((await getRfq(rfq)).rfqStatus).toBe('closed');
    await expectPlan(mr, { [`${T} Board`]: { rfq: 100, po: 0 } }, 'A3 nothing changed');
  });
});

// =================================================================================== 6. Send for PO and back
describe('6. Send for PO → draft PO, and back', () => {
  const selected = async (T, { split = false } = {}) => {
    const [s1, s2] = [await supplier(`${T}-one`), await supplier(`${T}-two`)];
    const mr = await mkMr([[`${T} Board`, 100], [`${T} Glue`, 50]]);
    const rfq = await newRfq(mr, [[`${T} Board`, 100], [`${T} Glue`, 50]], [s1, s2]);
    await send(rfq);
    const q1 = await quote(rfq, s1, [[`${T} Board`, 100, 10], [`${T} Glue`, 50, 4]]);
    const q2 = await quote(rfq, s2, [[`${T} Board`, 100, 11], [`${T} Glue`, 50, 3]]);
    const r = await getRfq(rfq);
    if (split) {
      await A.ok.post(`/inventory/rfq/${rfq._id}/select-quote`, { awards: [{ rfqItemIndex: lineIdx(r, `${T} Board`), quoteId: idOf(q1), quantity: 100 }, { rfqItemIndex: lineIdx(r, `${T} Glue`), quoteId: idOf(q2), quantity: 50 }] });
    } else {
      await A.ok.post(`/inventory/rfq/${rfq._id}/select-quote`, { quoteId: idOf(q1) });
    }
    return { s1, s2, mr, rfq: r, q1, q2 };
  };

  test('Send for PO twice at once: one set of draft POs; again later refused; drafts have no number; MR history says draft', async () => {
    const T = 'P1';
    const { mr, rfq } = await selected(T, { split: true });
    const res = await Promise.all([A.post(`/inventory/rfq/${rfq._id}/generate-po`), B.post(`/inventory/rfq/${rfq._id}/generate-po`), A.post(`/inventory/rfq/${rfq._id}/generate-po`)]);
    expect(res.every((r) => r.status < 500)).toBe(true);
    expect(res.filter((r) => r.status === 200)).toHaveLength(1);
    const pos = await livePosOf(rfq);
    expect(pos).toHaveLength(2);
    expect(pos.map((p) => p.poNumber)).toEqual([undefined, undefined]);
    expect(pos.every((p) => p.poStatus === 'draft')).toBe(true);
    refused(await A.post(`/inventory/rfq/${rfq._id}/generate-po`), /already generated|must be selected/, 'P1 again');
    const r = await getRfq(rfq);
    expect(r).toMatchObject({ rfqStatus: 'po_generated', purchaseOrderGenerated: true });
    expect(r.awards.every((a) => a.purchaseOrder)).toBe(true);
    await expectPlan(mr, { [`${T} Board`]: { po: 100, rfq: 0, toRfq: 0 }, [`${T} Glue`]: { po: 50, rfq: 0 } }, 'P1 drafts');
    expect(JSON.stringify(await A.ok.get(`/inventory/activity/mr/${mr._id}`))).toMatch(/made a draft PO \(not ordered yet\)/);
    // Undo with drafts: refused (names them)
    refused(await A.post(`/inventory/rfq/${rfq._id}/undo-selection`, { reason: 'too late now' }), /2 draft POs were already made/, 'P1 undo');
    // Cancel the RFQ with live POs: refused
    refused(await A.post(`/inventory/rfq/${rfq._id}/cancel`, { reason: 'cancel it' }), /already has a purchase order/, 'P1 cancel RFQ');
    await expectConsistent('P1 end');
  });

  test('Send for PO vs Undo selection at the same moment: never a draft PO for an RFQ without its award', async () => {
    const T = 'P2';
    for (let i = 0; i < 4; i += 1) {
      // eslint-disable-next-line no-await-in-loop
      const { mr, rfq } = await selected(`${T}${i}`);
      // eslint-disable-next-line no-await-in-loop
      const [g, u] = await Promise.all([A.post(`/inventory/rfq/${rfq._id}/generate-po`), B.post(`/inventory/rfq/${rfq._id}/undo-selection`, { reason: 'race with send for PO' })]);
      expect([g.status, u.status].every((c) => c < 500)).toBe(true);
      expect([g.status, u.status].filter((c) => c === 200)).toHaveLength(1);
      // eslint-disable-next-line no-await-in-loop
      const r = await getRfq(rfq);
      // eslint-disable-next-line no-await-in-loop
      const pos = await livePosOf(rfq);
      if (g.status === 200) {
        expect(r.rfqStatus).toBe('po_generated');
        expect(pos).toHaveLength(1);
      } else {
        expect(r.rfqStatus).toBe('all_received');
        expect(pos).toHaveLength(0);
      }
      // eslint-disable-next-line no-await-in-loop
      await expectPlan(mr, { [`${T}${i} Board`]: { toRfq: 0 } }, `P2 race ${i}`);
    }
  });

  test('cancel the draft PO: award released (marked from it), Send for PO / undo refused, re-award to the other supplier → Send for PO again', async () => {
    const T = 'P3';
    const { s2, mr, rfq, q1, q2 } = await selected(T);
    const { purchaseOrder: po } = await A.ok.post(`/inventory/rfq/${rfq._id}/generate-po`);
    refused(await A.post(`/inventory/purchase-order/${po._id}/cancel`, { reason: 'no' }), /reason/, 'P3 cancel no reason');
    await A.ok.post(`/inventory/purchase-order/${po._id}/cancel`, { reason: 'supplier one backed out' });
    expect(await awardsOf(rfq)).toEqual(expect.arrayContaining([expect.objectContaining({ quote: idOf(q1), po: null, released: true })]));
    expect((await getRfq(rfq)).rfqStatus).toBe('closed');
    await expectPlan(mr, { [`${T} Board`]: { po: 0, rfq: 100, toRfq: 0 }, [`${T} Glue`]: { po: 0, rfq: 50 } }, 'P3 PO cancelled');
    refused(await A.post(`/inventory/rfq/${rfq._id}/generate-po`), /came back from a purchase order that was cancelled/, 'P3 send for PO again');
    refused(await A.post(`/inventory/rfq/${rfq._id}/undo-selection`, { reason: 'try once more' }), /was cancelled: give its quantity/, 'P3 undo');
    // Re-award to the same supplier: refused
    refused(await A.post(`/inventory/rfq/${rfq._id}/reaward`, { purchaseOrderId: idOf(po), quoteId: idOf(q1), reason: 'same one again' }), /different/, 'P3 reaward same');
    const opts = await A.ok.get(`/inventory/rfq/${rfq._id}/fallback-options`, { purchaseOrderId: idOf(po) });
    expect(opts.options.map((o) => idOf(o.quoteId))).toEqual([idOf(q2)]);
    // Re-award twice at once: one wins
    const two = await Promise.all([0, 1].map(() => A.post(`/inventory/rfq/${rfq._id}/reaward`, { purchaseOrderId: idOf(po), quoteId: idOf(q2), reason: 'runner-up takes it' })));
    expect(two.every((r) => r.status < 500)).toBe(true);
    expect(two.filter((r) => r.status === 200)).toHaveLength(1);
    expect((await awardsOf(rfq)).every((a) => a.quote === idOf(q2) && !a.released)).toBe(true);
    await expectQuotesMatchAwards(rfq, 'P3 re-awarded');
    const again = await A.ok.post(`/inventory/rfq/${rfq._id}/generate-po`);
    expect(idOf(again.purchaseOrder.supplier)).toBe(idOf(s2));
    expect(again.purchaseOrder.items.map((l) => [l.quantity, l.rate]).sort()).toEqual([[100, 11], [50, 3]].sort());
    await expectPlan(mr, { [`${T} Board`]: { po: 100, rfq: 0, toRfq: 0 }, [`${T} Glue`]: { po: 50 } }, 'P3 new draft from s2');
  });

  test('delete the draft PO: award selected again (not "released"), Send for PO makes a new draft, undo works', async () => {
    const T = 'P4';
    const { mr, rfq, q1 } = await selected(T);
    const { purchaseOrder: po } = await A.ok.post(`/inventory/rfq/${rfq._id}/generate-po`);
    // Delete twice at once
    const del = await Promise.all([0, 1].map(() => A.delete(`/inventory/purchase-order/${po._id}`)));
    expect(del.every((r) => r.status < 500)).toBe(true);
    expect(del.filter((r) => r.status === 200)).toHaveLength(1);
    expect(await awardsOf(rfq)).toEqual(expect.arrayContaining([expect.objectContaining({ quote: idOf(q1), po: null, released: false })]));
    await expectPlan(mr, { [`${T} Board`]: { po: 0, rfq: 100 } }, 'P4 deleted');
    const again = await A.ok.post(`/inventory/rfq/${rfq._id}/generate-po`);
    await expectPlan(mr, { [`${T} Board`]: { po: 100, rfq: 0 } }, 'P4 again');
    await A.ok.delete(`/inventory/purchase-order/${again.purchaseOrder._id}`);
    await A.ok.post(`/inventory/rfq/${rfq._id}/undo-selection`, { reason: 'draft deleted, choose again' });
    expect((await getRfq(rfq)).rfqStatus).toBe('all_received');
    await expectPlan(mr, { [`${T} Board`]: { po: 0, rfq: 100, toRfq: 0 } }, 'P4 undone');
  });

  test('lower the quantity on the draft PO, then cancel it: award and MR figures add up (nothing lost, nothing twice)', async () => {
    const T = 'P5';
    const { s2, mr, rfq, q2 } = await selected(T);
    const { purchaseOrder: po } = await A.ok.post(`/inventory/rfq/${rfq._id}/generate-po`);
    const full = await A.ok.get(`/inventory/purchase-order/${po._id}`);
    const items = full.items.map((l) => ({ _id: l._id, itemType: l.itemType, itemName: l.itemName, quantity: l.itemName === `${T} Board` ? 60 : l.quantity, rate: l.rate, gstPercent: l.gstPercent, unit: l.unit }));
    await A.ok.put(`/inventory/purchase-order/${po._id}`, { items, __v: full.__v });
    expect((await awardsOf(rfq)).find((a) => a.line === lineIdx(rfq, `${T} Board`)).qty).toBe(60);
    await expectPlan(mr, { [`${T} Board`]: { po: 60, rfq: 0, toRfq: 40 } }, 'P5 lowered');
    // Raise it above the quotation: refused
    const items2 = items.map((l) => (l.itemName === `${T} Board` ? { ...l, quantity: 101 } : l));
    refused(await A.put(`/inventory/purchase-order/${po._id}`, { items: items2 }), /quoted 100/, 'P5 raise over quote');

    await A.ok.post(`/inventory/purchase-order/${po._id}/cancel`, { reason: 'supplier one backed out' });
    const aw = await awardsOf(rfq);
    expect(aw.find((a) => a.line === lineIdx(rfq, `${T} Board`))).toMatchObject({ qty: 60, po: null, released: true });
    const after = await expectPlan(mr, { [`${T} Board`]: { po: 0, rfq: 60, toRfq: 40 }, [`${T} Glue`]: { po: 0, rfq: 50, toRfq: 0 } }, 'P5 cancelled');
    expect(after[`${T} Board`].rfq + after[`${T} Board`].toRfq).toBe(100);
    // Re-award to s2: only the 60 (the 40 is still to buy) → draft for 60
    await A.ok.post(`/inventory/rfq/${rfq._id}/reaward`, { purchaseOrderId: idOf(po), quoteId: idOf(q2), reason: 'runner-up takes the open part' });
    const again = await A.ok.post(`/inventory/rfq/${rfq._id}/generate-po`);
    expect(idOf(again.purchaseOrder.supplier)).toBe(idOf(s2));
    expect(again.purchaseOrder.items.find((l) => l.itemName === `${T} Board`).quantity).toBe(60);
    await expectPlan(mr, { [`${T} Board`]: { po: 60, rfq: 0, toRfq: 40 }, [`${T} Glue`]: { po: 50 } }, 'P5 re-awarded draft');
    // The 40 on a second RFQ
    const s9 = await supplier('P5-nine');
    const r2 = await newRfq(mr, [[`${T} Board`, 40]], [s9]);
    refused(await A.post('/inventory/rfq', rfqBody(mr, [[`${T} Board`, 1]], [s9])), /only 0/, 'P5 nothing more');
    await A.ok.post(`/inventory/rfq/${r2._id}/cancel`, { reason: 'not now' });
    await expectPlan(mr, { [`${T} Board`]: { po: 60, rfq: 0, toRfq: 40 } }, 'P5 end');
  });

  test('fixed: "release to a new RFQ" of the only award (its PO cancelled) reopens the old RFQ instead: a new RFQ is refused (toRfq 0) and the failed supplier can be selected again at once', async () => {
    const T = 'P6';
    const [s1, s2] = [await supplier(`${T}-one`), await supplier(`${T}-two`)];
    const s9 = await supplier(`${T}-nine`);
    const mr = await mkMr([[`${T} Board`, 100]]);
    const rfq = await newRfq(mr, [[`${T} Board`, 100]], [s1, s2]);
    await send(rfq);
    const q1 = await quote(rfq, s1, [[`${T} Board`, 100, 10]]);
    await quote(rfq, s2, [[`${T} Board`, 100, 11]]);
    await A.ok.post(`/inventory/rfq/${rfq._id}/select-quote`, { quoteId: idOf(q1) });
    const { purchaseOrder: po } = await A.ok.post(`/inventory/rfq/${rfq._id}/generate-po`);
    await A.ok.post(`/inventory/purchase-order/${po._id}/send-to-vendor`, { sendVia: 'manual' });
    await A.ok.post(`/inventory/purchase-order/${po._id}/cancel`, { reason: 'supplier one failed us' });
    // Same supplier again on the cancelled PO's quantity: refused (the rule)
    refused(await A.post(`/inventory/rfq/${rfq._id}/reaward`, { purchaseOrderId: idOf(po), quoteId: idOf(q1), reason: 'same one again' }), /different/, 'P6 reaward same');
    const dropped = await A.ok.post(`/inventory/rfq/${rfq._id}/drop-award`, { purchaseOrderId: idOf(po), reason: 'buy on a new RFQ' });
    const now = await expectPlan(mr, {}, 'P6 dropped');
    expect(now[`${T} Board`].rfq + now[`${T} Board`].toRfq + now[`${T} Board`].po).toBe(100); // never lost
    // What the buyer asked for: a NEW RFQ for the released 100
    const fresh = await A.post('/inventory/rfq', rfqBody(mr, [[`${T} Board`, 100]], [s9]));
    // ...and the failed supplier must not get the quantity back by a plain selection
    const reselect = dropped.rfqStatus === 'closed' ? { status: 'n/a' } : await A.post(`/inventory/rfq/${rfq._id}/select-quote`, { quoteId: idOf(q1) });
    expect({ oldRfqStatus: dropped.rfqStatus, toRfq: now[`${T} Board`].toRfq, newRfq: fresh.status, failedSupplierReselected: reselect.status === 200 })
      .toEqual({ oldRfqStatus: expect.anything(), toRfq: 100, newRfq: 201, failedSupplierReselected: false });
  });
});

// =================================================================================== 7. RFQ cancel at each status
describe('7. RFQ cancel at every status', () => {
  test('draft / sent / partly / all in / selected / after a cancelled PO: cancelled, quantity back, links stop; with a live PO: refused', async () => {
    const T = 'X1';
    const [s1, s2] = [await supplier('X1-one'), await supplier('X1-two')];
    const cases = ['draft', 'sent', 'partially_received', 'all_received', 'closed', 'released'];
    for (const status of cases) {
      const name = `${T} ${status}`;
      // eslint-disable-next-line no-await-in-loop
      const mr = await mkMr([[name, 30]]);
      // eslint-disable-next-line no-await-in-loop
      const rfq = await newRfq(mr, [[name, 30]], [s1, s2]);
      let token = null;
      let po = null;
      if (status !== 'draft') {
        // eslint-disable-next-line no-await-in-loop
        await send(rfq);
        // eslint-disable-next-line no-await-in-loop
        token = await tokenOf(rfq, s2);
      }
      let q1 = null;
      if (['partially_received', 'all_received', 'closed', 'released'].includes(status)) q1 = await quote(rfq, s1, [[name, 30, 5]]); // eslint-disable-line no-await-in-loop
      if (['all_received', 'closed', 'released'].includes(status)) await quote(rfq, s2, [[name, 30, 6]]); // eslint-disable-line no-await-in-loop
      if (['closed', 'released'].includes(status)) await A.ok.post(`/inventory/rfq/${rfq._id}/select-quote`, { quoteId: idOf(q1) }); // eslint-disable-line no-await-in-loop
      if (status === 'released') {
        po = (await A.ok.post(`/inventory/rfq/${rfq._id}/generate-po`)).purchaseOrder; // eslint-disable-line no-await-in-loop
        // eslint-disable-next-line no-await-in-loop
        refused(await A.post(`/inventory/rfq/${rfq._id}/cancel`, { reason: 'with a draft PO' }), /already has a purchase order/, 'X1 live draft');
        await A.ok.post(`/inventory/purchase-order/${po._id}/cancel`, { reason: 'supplier backed out' }); // eslint-disable-line no-await-in-loop
      }
      // eslint-disable-next-line no-await-in-loop
      expect((await getRfq(rfq)).rfqStatus).toBe(status === 'released' ? 'closed' : status);
      // Cancel twice at once: one wins
      // eslint-disable-next-line no-await-in-loop
      const two = await Promise.all([0, 1].map(() => A.post(`/inventory/rfq/${rfq._id}/cancel`, { reason: `cancel at ${status}` })));
      expect({ status, codes: two.map((r) => r.status).sort() }).toEqual({ status, codes: [200, two.find((r) => r.status !== 200)?.status ?? 200].sort() });
      expect(two.every((r) => r.status < 500)).toBe(true);
      // eslint-disable-next-line no-await-in-loop
      const r = await getRfq(rfq);
      expect({ status, rfqStatus: r.rfqStatus, docstatus: r.docstatus, reason: r.cancelReason }).toEqual({ status, rfqStatus: 'cancelled', docstatus: 2, reason: `cancel at ${status}` });
      // eslint-disable-next-line no-await-in-loop
      await expectPlan(mr, { [name]: { rfq: 0, toRfq: 30, po: 0 } }, `X1 cancelled at ${status}`);
      // eslint-disable-next-line no-await-in-loop
      if (token) expect((await portal.get(token)).status).toBe(404);
      // Nothing works on a cancelled RFQ
      // eslint-disable-next-line no-await-in-loop
      refused(await A.post(`/inventory/rfq/${rfq._id}/send`, { sendVia: 'manual' }), null, `X1 send after cancel ${status}`);
      // eslint-disable-next-line no-await-in-loop
      refused(await A.post(`/inventory/rfq/${rfq._id}/select-quote`, { quoteId: idOf(q1 || new mongoose.Types.ObjectId()) }), null, `X1 select after cancel ${status}`);
      // eslint-disable-next-line no-await-in-loop
      refused(await A.post(`/inventory/rfq/${rfq._id}/generate-po`), null, `X1 PO after cancel ${status}`);
      // eslint-disable-next-line no-await-in-loop
      const feed = JSON.stringify(await A.ok.get(`/inventory/activity/rfq/${rfq._id}`));
      expect({ status, cancelledInHistory: /Cancelled/.test(feed) && feed.includes(`cancel at ${status}`) }).toEqual({ status, cancelledInHistory: true });
    }
  });

  test('an RFQ cancelled after a supplier was selected: quantity back; observed: the quotation stays "selected" (nothing reads it, cosmetic)', async () => {
    const T = 'X3';
    const [s1, s2] = [await supplier('X3-one'), await supplier('X3-two')];
    const mr = await mkMr([[`${T} Board`, 30]]);
    const rfq = await newRfq(mr, [[`${T} Board`, 30]], [s1, s2]);
    await send(rfq);
    const q1 = await quote(rfq, s1, [[`${T} Board`, 30, 5]]);
    await quote(rfq, s2, [[`${T} Board`, 30, 6]]);
    await A.ok.post(`/inventory/rfq/${rfq._id}/select-quote`, { quoteId: idOf(q1) });
    await A.ok.post(`/inventory/rfq/${rfq._id}/cancel`, { reason: 'job dropped by client' });
    const r = await getRfq(rfq);
    await expectPlan(mr, { [`${T} Board`]: { rfq: 0, toRfq: 30 } }, 'X3 cancelled');
    const statuses = await quoteStatuses(rfq);
    expect(r.rfqStatus).toBe('cancelled');
    // eslint-disable-next-line no-console
    console.log('X3 observed after cancel:', JSON.stringify({ q1: statuses[idOf(q1)], awardsLeft: r.awards.length, selectedSupplier: !!r.selectedSupplier }));
  });

  test('cancel vs select at the same moment: either cancelled (no award) or selected (not cancelled)', async () => {
    const T = 'X2';
    const [s1] = [await supplier('X2-one')];
    for (let i = 0; i < 4; i += 1) {
      // eslint-disable-next-line no-await-in-loop
      const mr = await mkMr([[`${T} Board ${i}`, 10]]);
      // eslint-disable-next-line no-await-in-loop
      const rfq = await newRfq(mr, [[`${T} Board ${i}`, 10]], [s1]);
      await send(rfq); // eslint-disable-line no-await-in-loop
      const q = await quote(rfq, s1, [[`${T} Board ${i}`, 10, 5]]); // eslint-disable-line no-await-in-loop
      // eslint-disable-next-line no-await-in-loop
      const [c, s] = await Promise.all([A.post(`/inventory/rfq/${rfq._id}/cancel`, { reason: 'race' }), B.post(`/inventory/rfq/${rfq._id}/select-quote`, { quoteId: idOf(q) })]);
      expect([c.status, s.status].every((x) => x < 500)).toBe(true);
      const r = await getRfq(rfq); // eslint-disable-line no-await-in-loop
      if (r.rfqStatus === 'cancelled') expect(r.awards.length === 0 || c.status === 200).toBe(true);
      else expect(r.rfqStatus).toBe('closed');
      await expectQuotesMatchAwards(rfq, `X2 ${i}`); // eslint-disable-line no-await-in-loop
      await expectConsistent(`X2 ${i}`); // eslint-disable-line no-await-in-loop
    }
  });
});

// =================================================================================== 8. order increase: reused quotes
describe('8. order increase: an old quote reused for a bigger quantity (rate-based)', () => {
  test('fixed: a carried quote on an order-increase RFQ is capped at the old quoted quantity, so the increase cannot be fully awarded', async () => {
    const T = 'O1';
    const [s1, s2, s3] = [await supplier('O1-one'), await supplier('O1-two'), await supplier('O1-three')];
    const main = await mkMr([[`${T} Board`, 100]]);
    const rfq1 = await newRfq(main, [[`${T} Board`, 100]], [s1, s2]);
    await send(rfq1);
    const q1 = await quote(rfq1, s1, [[`${T} Board`, 100, 5]]);
    const q2 = await quote(rfq1, s2, [[`${T} Board`, 100, 6]]);
    await A.ok.post(`/inventory/rfq/${rfq1._id}/select-quote`, { quoteId: idOf(q1) });
    await A.ok.post(`/inventory/rfq/${rfq1._id}/generate-po`);
    // The sales order grew: a supplementary MR for 150 more (set up as orderIncrease.service makes it)
    const inc = await mkMr([[`${T} Board`, 150]]);
    await mongoose.connection.collection('materialrequisitions').updateOne({ _id: new mongoose.Types.ObjectId(idOf(inc)) }, {
      $set: { mrType: 'supplementary', parentRequisition: new mongoose.Types.ObjectId(idOf(main)), supplementaryReason: { category: 'order_increase', text: 'order 10,000 → 25,000' } },
    });
    const sourcing = await A.ok.get(`/inventory/material-requisition/${inc._id}/shortfall-sourcing`);
    expect(sourcing).toMatchObject({ applies: true, kind: 'order_increase', rfq: { rfqNumber: rfq1.rfqNumber } });
    // Rate-based: both old quotes are "enough" for 150 (750 at ₹5, 900 at ₹6)
    const byQuote = Object.fromEntries(sourcing.options.map((o) => [idOf(o.quoteId), o]));
    expect(byQuote[idOf(q2)]).toMatchObject({ enough: true, total: 900 });

    const rfq2 = await A.ok.post('/inventory/rfq', { ...rfqBody(inc, [[`${T} Board`, 150]], [s3]), carriedQuotes: [{ fromQuote: idOf(q2) }] });
    await send(rfq2);
    const r2 = await getRfq(rfq2);
    const carried = r2.suppliers.find((e) => idOf(e.supplier) === idOf(s2));
    expect(carried.responseStatus).toBe('quoted');
    const cq = await mongoose.model('VendorQuote').findById(idOf(carried.quoteId)).lean();
    // eslint-disable-next-line no-console
    console.log('O1 carried quote:', JSON.stringify({ quotedQty: cq.items[0].quotedQty, rate: cq.items[0].rate, remarks: cq.remarks }));
    // UX: an order increase is not a "re-order after a debit note"
    const remarkOk = !/debit note/i.test(cq.remarks || '');
    // Selecting the carried quote should award the whole 150 at ₹6 (rate-based, user decision 2026-10-23)
    await A.ok.post(`/inventory/rfq/${rfq2._id}/select-quote`, { quoteId: idOf(cq._id), selectionReason: 'reuse the old rate' });
    const plan2 = await expectPlan(inc, {}, 'O1 carried quote selected');
    expect({ quotedQty: cq.items[0].quotedQty, awarded: (await awardsOf(rfq2))[0]?.qty, toRfq: plan2[`${T} Board`].toRfq, remarkOk })
      .toEqual({ quotedQty: 150, awarded: 150, toRfq: 0, remarkOk: true });
  });
});

// =================================================================================== 9. units
describe('9. units: MR in Sheets, RFQ in Ream (purchase unit 1 Ream = 100 Sheets)', () => {
  test('fixed: the RFQ quantity in Ream is counted on the MR as Sheets (no conversion): 17.5 Ream leaves 1,732.5 Sheets "to RFQ"; 1,750 Ream is accepted for a 1,750-sheet MR', async () => {
    const paper = await Paper.create({ quality: 'Aggr Art Card', gsm: 351, mill: 'ITC', sizeWidth: '23', sizeLength: '36', stockUom: 'Sheets', purchaseUoms: [{ uom: 'Ream', conversionFactor: 100 }], hsnCode: '4810', status: 1 });
    const name = 'Aggr Art Card - 351 GSM - ITC';
    const line = { itemType: 'paper', item: idOf(paper), itemModel: 'Paper' };
    const mr = await mkMr([[name, 1750, { ...line, unit: 'Sheets' }]]);
    const mill = await supplier('U1-mill', ['paper']);
    // 1,750 Ream = 175,000 Sheets: far more than the MR's 1,750 Sheets → must be refused
    const huge = await A.post('/inventory/rfq', { materialRequisition: idOf(mr), validUntil: day(5), suppliers: [{ supplier: idOf(mill) }], items: [{ ...line, itemName: name, quantity: 1750, unit: 'Ream', mrItemIndex: 0 }] });
    const hugeRefused = huge.status === 400;
    if (huge.status === 201) await A.ok.post(`/inventory/rfq/${huge.body.data._id}/cancel`, { reason: 'test: too much' });
    // 17.5 Ream = exactly the MR
    const rfq = await A.ok.post('/inventory/rfq', { materialRequisition: idOf(mr), validUntil: day(5), suppliers: [{ supplier: idOf(mill) }], items: [{ ...line, itemName: name, quantity: 17.5, unit: 'Ream', mrItemIndex: 0 }] });
    expect(rfq.items[0]).toMatchObject({ unit: 'Ream', conversionFactor: 100 });
    const p = (await plan(mr))[name];
    // A second RFQ for the "rest" in Sheets: must be refused (the MR is covered)
    const twice = await A.post('/inventory/rfq', { materialRequisition: idOf(mr), validUntil: day(5), suppliers: [{ supplier: idOf(mill) }], items: [{ ...line, itemName: name, quantity: 100, unit: 'Sheets', mrItemIndex: 0 }] });
    if (twice.status === 201) await A.ok.post(`/inventory/rfq/${twice.body.data._id}/cancel`, { reason: 'test: double cover' });
    await expectConsistent('U1');
    expect({ rfqQty: p.rfq, toRfq: p.toRfq, hugeRefused, secondRfqRefused: twice.status === 400 })
      .toEqual({ rfqQty: 1750, toRfq: 0, hugeRefused: true, secondRfqRefused: true });
  });

  test('fixed: MR, RFQ and quote all in Kg for a paper stocked in Sheets (the screens path): Send for PO → PO factor 1 → 100 Kg received = 100 Sheets in stock', async () => {
    const paper = await Paper.create({ quality: 'Aggr Duplex', gsm: 300, mill: 'KG', sizeWidth: '23', sizeLength: '36', stockUom: 'Sheets', hsnCode: '4810', status: 1 });
    const name = 'Aggr Duplex - 300 GSM - KG';
    const line = { itemType: 'paper', item: idOf(paper), itemModel: 'Paper' };
    const mr = await mkMr([[name, 100, { ...line, unit: 'Kg' }]]);
    const factor = mr.items[0].conversionFactor; // sheets per Kg from GSM × size
    expect(factor).toBeGreaterThan(6);
    const mill = await supplier('U3-mill', ['paper']);
    const rfq = await A.ok.post('/inventory/rfq', { materialRequisition: idOf(mr), validUntil: day(5), suppliers: [{ supplier: idOf(mill) }], items: [{ ...line, itemName: name, quantity: 100, unit: 'Kg', mrItemIndex: 0 }] });
    expect(rfq.items[0].conversionFactor).toBeCloseTo(factor, 6);
    await send(rfq);
    const { quote: q } = await A.ok.post(`/inventory/rfq/${rfq._id}/quote`, { supplier: idOf(mill), validUntil: day(30), items: [{ rfqItemIndex: 0, itemName: name, quotedQty: 100, unit: 'Kg', rate: 80, gstPercent: 12 }] });
    await A.ok.post(`/inventory/rfq/${rfq._id}/select-quote`, { quoteId: idOf(q) });
    const { purchaseOrder: po } = await A.ok.post(`/inventory/rfq/${rfq._id}/generate-po`);
    await expectPlan(mr, { [name]: { po: 100, toRfq: 0 } }, 'U3 PO in Kg');
    await A.ok.post(`/inventory/purchase-order/${po._id}/submit`);
    if ((await A.ok.get(`/inventory/purchase-order/${po._id}`)).poStatus === 'pending_approval') await B.ok.post(`/inventory/purchase-order/${po._id}/approve`, { comment: 'ok' });
    await A.ok.post(`/inventory/purchase-order/${po._id}/send-to-vendor`, { sendVia: 'manual' });
    const bin = await require('../helpers/fixtures').location();
    const grn = await A.ok.post('/inventory/grn', { purchaseOrder: po._id, receiptDate: day(0), items: [{ poItemIndex: 0, receivedQty: 100, storageLocation: String(bin._id), batchNumber: 'U3-R1' }] });
    await A.ok.post(`/inventory/grn/${grn._id}/submit-qc`);
    await A.ok.post(`/inventory/grn/${grn._id}/complete-qc`, { items: [{ itemIndex: 0, acceptedQty: 100 }] });
    await expectConsistent('U3 received');
    const stockQty = (await mongoose.model('InventoryStock').find({ itemName: name, status: 1 }).lean()).reduce((t, r) => t + r.quantity, 0);
    expect({ poConversionFactor: po.items[0].conversionFactor, stockSheets: Math.round(stockQty) }).toEqual({ poConversionFactor: factor, stockSheets: Math.round(100 * factor) });
  });

  test('fixed: Send for PO from a quotation in Ream makes PO lines with conversion factor 1 (10 Ream = 10 Sheets on the MR and in stock)', async () => {
    const paper = await Paper.create({ quality: 'Aggr Maplitho', gsm: 352, mill: 'JK', sizeWidth: '23', sizeLength: '36', stockUom: 'Sheets', purchaseUoms: [{ uom: 'Ream', conversionFactor: 100 }], hsnCode: '4802', status: 1 });
    const name = 'Aggr Maplitho - 352 GSM - JK';
    const line = { itemType: 'paper', item: idOf(paper), itemModel: 'Paper' };
    const mr = await mkMr([[name, 1000, { ...line, unit: 'Sheets' }]]);
    const mill = await supplier('U2-mill', ['paper']);
    const rfq = await A.ok.post('/inventory/rfq', { materialRequisition: idOf(mr), validUntil: day(5), suppliers: [{ supplier: idOf(mill) }], items: [{ ...line, itemName: name, quantity: 10, unit: 'Ream', mrItemIndex: 0 }] });
    await send(rfq);
    refused(await A.post(`/inventory/rfq/${rfq._id}/quote`, { supplier: idOf(mill), validUntil: day(30), items: [{ rfqItemIndex: 0, itemName: name, quotedQty: 11, unit: 'Ream', rate: 700 }] }), /cannot be more/, 'U2 quote 11 Ream');
    const { quote: q } = await A.ok.post(`/inventory/rfq/${rfq._id}/quote`, { supplier: idOf(mill), validUntil: day(30), items: [{ rfqItemIndex: 0, itemName: name, quotedQty: 10, unit: 'Ream', rate: 700, gstPercent: 12 }] });
    await A.ok.post(`/inventory/rfq/${rfq._id}/select-quote`, { quoteId: idOf(q) });
    const { purchaseOrder: po } = await A.ok.post(`/inventory/rfq/${rfq._id}/generate-po`);
    expect(po.items[0]).toMatchObject({ unit: 'Ream', quantity: 10 });
    const mrNow = await A.ok.get(`/inventory/material-requisition/${mr._id}`);
    await expectConsistent('U2 PO in Ream');
    const onOrder = (await plan(mr))[name].po;
    // Received in full (10 Ream): stock should be 1,000 Sheets
    await A.ok.post(`/inventory/purchase-order/${po._id}/submit`);
    if ((await A.ok.get(`/inventory/purchase-order/${po._id}`)).poStatus === 'pending_approval') await B.ok.post(`/inventory/purchase-order/${po._id}/approve`, { comment: 'ok' });
    await A.ok.post(`/inventory/purchase-order/${po._id}/send-to-vendor`, { sendVia: 'manual' });
    const bin = await require('../helpers/fixtures').location();
    const grn = await A.ok.post('/inventory/grn', { purchaseOrder: po._id, receiptDate: day(0), items: [{ poItemIndex: 0, receivedQty: 10, storageLocation: String(bin._id), batchNumber: 'U2-R1' }] });
    await A.ok.post(`/inventory/grn/${grn._id}/submit-qc`);
    await A.ok.post(`/inventory/grn/${grn._id}/complete-qc`, { items: [{ itemIndex: 0, acceptedQty: 10 }] });
    await expectConsistent('U2 received');
    const stockQty = (await mongoose.model('InventoryStock').find({ itemName: name, status: 1 }).lean()).reduce((t, r) => t + r.quantity, 0);
    expect({ poConversionFactor: po.items[0].conversionFactor, mrPoQty: mrNow.items[0].poQty, onOrder, stockSheets: stockQty })
      .toEqual({ poConversionFactor: 100, mrPoQty: 1000, onOrder: 1000, stockSheets: 1000 });
  });
});
