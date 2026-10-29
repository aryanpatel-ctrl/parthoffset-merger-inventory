/**
 * MR ↔ Review, forward and backward, through the HTTP API (user flow 2026-10-22):
 *   MR page: draft → edit → Submit for approval (Cancel MR only on a draft)
 *   Review:  step 2 decide every line (approve / approve less / hold / reject) → step 3 Send for RFQ → RFQ list
 *   Back:    rejected → fixed on the MR page → resubmitted (old decisions cleared); all held → decided later;
 *            a held item approved after the send → sent again
 * Every step ends with the stock / document invariants (expectConsistent).
 */
const db = require('../helpers/db');
const { api, makeUser } = require('../helpers/http');
const { expectConsistent } = require('../helpers/invariants');
const Supplier = require('../../modules/master/models/supplier.model');

beforeAll(db.connect);
afterAll(db.disconnect);

const day = (n) => new Date(Date.now() + n * 864e5).toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' });
const idOf = (v) => String(v?._id || v);
const rowsOf = (r) => (Array.isArray(r) ? r : r?.data || r?.rows || []);
let A; let B; let supplier;

beforeAll(async () => {
  A = api(await makeUser({ name: 'Requester', superAdmin: true }));
  B = api(await makeUser({ name: 'Approver', superAdmin: true }));
  supplier = await Supplier.create({ supplierName: 'Flow Supplier', gstRegistrationType: 'unregistered', state: 'Gujarat', status: 1 });
});

const draftMr = (items) => A.ok.post('/inventory/material-requisition', {
  origin: 'advance_purchase', purpose: { category: 'safety_stock', text: 'buffer' }, requestingDepartment: 'production',
  requiredDate: day(10), items: items.map(([itemName, quantity]) => ({ itemType: 'other', itemName, quantity, unit: 'Nos' })),
});
const get = (mr) => A.ok.get(`/inventory/material-requisition/${idOf(mr)}`);
const submit = (mr) => A.post(`/inventory/material-requisition/${idOf(mr)}/submit`);
const lineOf = (mr, name) => idOf(mr.items.find((l) => l.itemName === name)._id);
const decide = (mr, decisions, comment = 'checked') => B.post(`/inventory/material-requisition/${idOf(mr)}/review-lines`, {
  comment, lines: Object.entries(decisions).map(([name, d]) => ({ lineId: lineOf(mr, name), ...d })),
});
const send = (mr) => B.post(`/inventory/material-requisition/${idOf(mr)}/send-for-rfq`);
const waiting = async (mr) => rowsOf(await A.ok.get('/inventory/rfq?rfqStatus=waiting_for_rfq&limit=500')).filter((r) => idOf(r.materialRequisition?._id) === idOf(mr));
const readyIds = async () => rowsOf(await A.ok.get('/inventory/rfq/ready-for-rfq?limit=500')).map((r) => idOf(r._id || r.materialRequisition?._id));
const queueHas = async (scope, mr) => rowsOf(await B.ok.get(`/inventory/material-requisition/review-queue?reviewStatus=${scope}&limit=500`)).some((r) => idOf(r) === idOf(mr));
// What each line still has to buy (the RFQ list takes it once the line is sent for RFQ)
const toRfqOf = async (mr) => Object.fromEntries((await A.ok.get(`/inventory/material-requisition/${idOf(mr)}/rfq-plan`)).items.map((p) => [p.itemName, p.toBuy ?? p.toRfq]));
const rfqFor = (mr, name, quantity) => A.post('/inventory/rfq', {
  materialRequisition: idOf(mr), validUntil: day(5), suppliers: [{ supplier: idOf(supplier) }],
  items: [{ itemType: 'other', itemName: name, quantity, unit: 'Nos', mrItemIndex: mr.items.findIndex((l) => l.itemName === name) }],
});

test('forward: draft → edit → submit → every line decided → step 3 → Send for RFQ → RFQ list → RFQ', async () => {
  const mr = await draftMr([['Glue', 10], ['Tape', 5]]);
  // Draft: editable, not in review, not on the RFQ list
  expect(await queueHas('pending', mr)).toBe(false);
  const edited = await A.ok.put(`/inventory/material-requisition/${mr._id}`, { items: [{ itemType: 'other', itemName: 'Glue', quantity: 12, unit: 'Nos' }, { itemType: 'other', itemName: 'Tape', quantity: 5, unit: 'Nos' }] });
  expect(edited.items.map((l) => l.quantity)).toEqual([12, 5]);
  // Sending for RFQ before approval: refused
  expect((await send(mr)).body.message).toMatch(/not approved/);

  expect((await submit(mr)).status).toBe(200);
  // Double submit: one only
  expect((await submit(mr)).status).toBeGreaterThanOrEqual(400);
  expect(await queueHas('pending', mr)).toBe(true);
  // Submitted: the MR side can no longer change it
  expect((await A.put(`/inventory/material-requisition/${mr._id}`, { remarks: 'late change' })).status).toBeGreaterThanOrEqual(400);

  const pending = await get(mr);
  expect(pending.items.every((l) => !l.review?.decision)).toBe(true);
  // A decision for only one line on the first review: refused (every item must be decided)
  expect((await decide(pending, { Glue: { decision: 'approved' } })).body.message).toMatch(/Decide every item/);
  // Every line decided: approved, not sent yet
  const res = await decide(pending, { Glue: { decision: 'approved' }, Tape: { decision: 'approved' } });
  expect(res.status).toBe(200);
  const approved = await get(mr);
  expect(approved).toMatchObject({ mrStatus: 'approved', awaitingRfqSend: true });
  expect(await waiting(mr)).toEqual([]);
  expect(await readyIds()).not.toContain(idOf(mr));
  expect(await queueHas('approved', mr)).toBe(true);

  // Send for RFQ: on the list (one row: one item type), twice refused, two at once: one wins
  const [s1, s2] = await Promise.all([send(mr), send(mr)]);
  expect([s1.status, s2.status].sort()).toEqual([200, 400]);
  const sent = await get(mr);
  expect(sent).toMatchObject({ awaitingRfqSend: false });
  expect(sent.sentForRfqAt).toBeTruthy();
  expect(idOf(sent.sentForRfqBy)).toBeTruthy();
  expect(sent.reviewHistory.at(-1).action).toBe('sent_for_rfq');
  expect((await waiting(mr)).map((r) => r.itemsToRfq)).toEqual([2]);
  expect(await readyIds()).toContain(idOf(mr));

  // The buyer raises the RFQ: nothing left waiting
  expect((await rfqFor(sent, 'Glue', 12)).status).toBe(201);
  expect((await rfqFor(sent, 'Tape', 5)).status).toBe(201);
  expect(await waiting(mr)).toEqual([]);
  await expectConsistent();
});

test('backward: rejected line by line → fixed on the MR page → resubmitted with a clean review → approved', async () => {
  const mr = await draftMr([['Ink tin', 3], ['Rag', 50]]);
  await submit(mr);
  const pending = await get(mr);
  // Rejection needs its reason; every line rejected sends the MR back
  expect((await decide(pending, { 'Ink tin': { decision: 'rejected' }, Rag: { decision: 'rejected', reason: 'not needed now' } })).status).toBe(400);
  expect((await decide(pending, { 'Ink tin': { decision: 'rejected', reason: 'wrong colour' }, Rag: { decision: 'rejected', reason: 'not needed now' } })).status).toBe(200);
  const rejected = await get(mr);
  expect(rejected.mrStatus).toBe('rejected');
  expect(rejected.awaitingRfqSend).toBeFalsy();
  expect(await queueHas('rejected', mr)).toBe(true);
  expect((await send(mr)).body.message).toMatch(/not approved/);

  // Back on the MR side: edited and resubmitted; the old decisions do not come back
  await A.ok.put(`/inventory/material-requisition/${mr._id}`, { items: [{ itemType: 'other', itemName: 'Ink tin', quantity: 2, unit: 'Nos' }, { itemType: 'other', itemName: 'Rag', quantity: 20, unit: 'Nos' }] });
  expect((await submit(mr)).status).toBe(200);
  const again = await get(mr);
  expect(again).toMatchObject({ mrStatus: 'pending_approval' });
  expect(again.rejectedAt).toBeFalsy();
  expect(again.items.every((l) => !l.review?.decision)).toBe(true);
  expect(again.reviewHistory.map((h) => h.action)).toEqual(['rejected', 'resubmitted']);

  // Whole-MR reject (the older path) also goes back and clears the decisions
  await B.ok.post(`/inventory/material-requisition/${mr._id}/reject`, { reason: 'quantities still too high' });
  expect((await get(mr)).mrStatus).toBe('rejected');
  await submit(mr);
  const third = await get(mr);
  expect(await decide(third, { 'Ink tin': { decision: 'approved' }, Rag: { decision: 'approved', approvedQty: 10, reason: 'half is enough' } })).toMatchObject({ status: 200 });
  expect(await toRfqOf(mr)).toEqual({ 'Ink tin': 2, Rag: 10 });
  expect((await send(mr)).status).toBe(200);
  await expectConsistent();
});

test('backward: everything held stays in review; decided later; a hold released after the send is sent again', async () => {
  const mr = await draftMr([['Screw', 100], ['Nut', 100]]);
  await submit(mr);
  // All held: still in review (not approved, nothing to send)
  expect((await decide(await get(mr), { Screw: { decision: 'hold' }, Nut: { decision: 'hold' } })).status).toBe(200);
  expect((await get(mr)).mrStatus).toBe('under_review');
  expect(await queueHas('in_process', mr)).toBe(true);
  expect((await send(mr)).body.message).toMatch(/not approved/);

  // Decided later: Screw approved, Nut still held
  expect((await decide(await get(mr), { Screw: { decision: 'approved' }, Nut: { decision: 'hold' } })).status).toBe(200);
  expect(await get(mr)).toMatchObject({ mrStatus: 'approved', awaitingRfqSend: true });
  expect((await send(mr)).status).toBe(200);
  expect((await waiting(mr)).map((r) => r.itemsToRfq)).toEqual([1]);
  // The held item cannot be bought
  expect((await rfqFor(await get(mr), 'Nut', 100)).body.message).toMatch(/on hold/);

  // The hold released (approved): Nut waits for its own Send for RFQ; Screw, sent before, stays on the list (per line)
  expect((await B.post(`/inventory/material-requisition/${mr._id}/review-lines`, { lines: [{ lineId: lineOf(await get(mr), 'Nut'), decision: 'approved' }] })).status).toBe(200);
  expect(await get(mr)).toMatchObject({ awaitingRfqSend: true });
  expect((await waiting(mr)).map((r) => r.itemsToRfq)).toEqual([1]);
  expect((await rfqFor(await get(mr), 'Nut', 100)).body.message).toMatch(/not sent for RFQ yet/);
  expect((await send(mr)).status).toBe(200);
  expect((await waiting(mr)).map((r) => r.itemsToRfq)).toEqual([2]);
  await expectConsistent();
});

test('approved, not sent: no RFQ or PO for it; sent: once; a draft is cancelled from the MR side; a cancelled MR cannot be sent', async () => {
  const mr = await draftMr([['Label', 1000]]);
  await submit(mr);
  await decide(await get(mr), { Label: { decision: 'approved' } });
  // Approved but not sent for RFQ: the RFQ / PO side cannot take it yet (SAP: an item not released is not bought)
  expect((await rfqFor(await get(mr), 'Label', 1000)).body.message).toMatch(/not sent for RFQ yet/);
  expect((await send(mr)).status).toBe(200);
  expect((await rfqFor(await get(mr), 'Label', 1000)).status).toBe(201);
  expect((await send(mr)).body.message).toMatch(/already sent/);

  const draft = await draftMr([['Spare blade', 2]]);
  expect((await A.post(`/inventory/material-requisition/${draft._id}/cancel`, { reason: 'raised by mistake' })).status).toBe(200);
  expect((await get(draft)).mrStatus).toBe('cancelled');
  expect((await submit(draft)).status).toBeGreaterThanOrEqual(400);
  expect((await send(draft)).body.message).toMatch(/not approved/);
  await expectConsistent();
});

test('an MR approved before the Send for RFQ rule (no flag) stays on the RFQ list', async () => {
  const mr = await draftMr([['Old order', 7]]);
  await submit(mr);
  await decide(await get(mr), { 'Old order': { decision: 'approved' } });
  // As saved before the rule: no flag at all, on the MR or its lines
  await require('../../modules/inventory/models').MaterialRequisition.updateOne({ _id: mr._id }, { $unset: { awaitingRfqSend: '', 'items.$[].rfqSendPending': '' } });
  expect((await waiting(mr)).map((r) => r.itemsToRfq)).toEqual([1]);
  expect((await send(mr)).body.message).toMatch(/already sent/);
});

test('Send for RFQ one line at a time (step 3 button on each line): the other line waits for its own send', async () => {
  const mr = await draftMr([['Board', 50], ['Gum', 4]]);
  await submit(mr);
  await decide(await get(mr), { Board: { decision: 'approved' }, Gum: { decision: 'approved' } });
  const approved = await get(mr);
  // Board only
  const sent = await B.post(`/inventory/material-requisition/${mr._id}/send-for-rfq`, { lineIds: [lineOf(approved, 'Board')] });
  expect(sent.status).toBe(200);
  const after = await get(mr);
  expect(after.items.map((l) => [l.itemName, l.rfqSendPending])).toEqual([['Board', false], ['Gum', true]]);
  expect(after.awaitingRfqSend).toBe(true);
  expect((await waiting(mr)).map((r) => r.itemsToRfq)).toEqual([1]);
  expect((await rfqFor(after, 'Gum', 4)).body.message).toMatch(/not sent for RFQ yet/);
  // Board again: refused; Gum: sent, nothing waits any more
  expect((await B.post(`/inventory/material-requisition/${mr._id}/send-for-rfq`, { lineIds: [lineOf(approved, 'Board')] })).body.message).toMatch(/already sent/);
  expect((await B.post(`/inventory/material-requisition/${mr._id}/send-for-rfq`, { lineIds: [lineOf(approved, 'Gum')] })).status).toBe(200);
  expect(await get(mr)).toMatchObject({ awaitingRfqSend: false });
  expect((await waiting(mr)).map((r) => r.itemsToRfq)).toEqual([2]);
  await expectConsistent();
});

test('Review list: four statuses from the items inside, every MR under exactly one (pending / in process / approved / rejected)', async () => {
  const SCOPES = ['pending', 'in_process', 'approved', 'rejected'];
  const scopesOf = async (mr) => {
    const hits = [];
    for (const sc of SCOPES) if (await queueHas(sc, mr)) hits.push(sc);
    return hits;
  };
  const pending = await draftMr([['P1', 1], ['P2', 1]]); await submit(pending);
  const held = await draftMr([['H1', 1], ['H2', 1]]); await submit(held);
  await decide(await get(held), { H1: { decision: 'hold' }, H2: { decision: 'hold' } });
  const partly = await draftMr([['A1', 1], ['A2', 1], ['A3', 1]]); await submit(partly);
  await decide(await get(partly), { A1: { decision: 'approved' }, A2: { decision: 'hold' }, A3: { decision: 'rejected', reason: 'not needed' } });
  const full = await draftMr([['F1', 1], ['F2', 4]]); await submit(full);
  await decide(await get(full), { F1: { decision: 'approved' }, F2: { decision: 'approved', approvedQty: 2, reason: 'two is enough' } });
  const rej = await draftMr([['R1', 1]]); await submit(rej);
  await decide(await get(rej), { R1: { decision: 'rejected', reason: 'not needed now' } });

  expect(await scopesOf(pending)).toEqual(['pending']);
  expect(await scopesOf(held)).toEqual(['in_process']);   // every item on hold
  expect(await scopesOf(partly)).toEqual(['in_process']); // approved + hold + rejected
  expect(await scopesOf(full)).toEqual(['approved']);
  expect(await scopesOf(rej)).toEqual(['rejected']);
  // The held item approved later: the open rejection keeps it In process (approved + rejected is still a mix)
  await B.ok.post(`/inventory/material-requisition/${partly._id}/review-lines`, { lines: [{ lineId: lineOf(await get(partly), 'A2'), decision: 'approved' }] });
  expect(await scopesOf(partly)).toEqual(['in_process']);
  // The requester accepts the rejection (A3 dropped for good): nothing left to decide → Approved
  await A.ok.post(`/inventory/material-requisition/${partly._id}/rejected-lines`, { lines: [{ lineId: lineOf(await get(partly), 'A3'), action: 'accept' }] });
  expect(await scopesOf(partly)).toEqual(['approved']);
  // The requester resubmits a rejected item instead: waiting again → In process
  const back = await draftMr([['B1', 1], ['B2', 3]]); await submit(back);
  await decide(await get(back), { B1: { decision: 'approved' }, B2: { decision: 'rejected', reason: 'three is too many' } });
  await A.ok.post(`/inventory/material-requisition/${back._id}/rejected-lines`, { lines: [{ lineId: lineOf(await get(back), 'B2'), action: 'resubmit', quantity: 1 }] });
  expect(await scopesOf(back)).toEqual(['in_process']);
  // The counts add up: each MR once
  const stats = await B.ok.get('/inventory/material-requisition/review-stats');
  expect(stats.total).toBe(stats.pending + stats.inProcess + stats.approved + stats.rejected + stats.ended);
});

test('rejected items keep their history (rejectionLog): rejected → resubmitted (quantity) → approved; rejected → accepted', async () => {
  const mr = await draftMr([['Keep', 2], ['Again', 40], ['Drop', 3]]);
  await submit(mr);
  await decide(await get(mr), { Keep: { decision: 'approved' }, Again: { decision: 'rejected', reason: 'too many, ask 20' }, Drop: { decision: 'rejected', reason: 'not needed now' } });
  const logOf = async (name) => (await get(mr)).items.find((l) => l.itemName === name).rejectionLog.map((e) => [e.event, e.reason || e.quantityTo || e.approvedQty || null]);
  expect(await logOf('Again')).toEqual([['rejected', 'too many, ask 20']]);
  expect(await logOf('Keep')).toEqual([]);

  const r = await A.post(`/inventory/material-requisition/${mr._id}/rejected-lines`, { lines: [
    { lineId: lineOf(await get(mr), 'Again'), action: 'resubmit', quantity: 20 },
    { lineId: lineOf(await get(mr), 'Drop'), action: 'accept' },
  ] });
  expect(r.status).toBe(200);
  const resubmitted = (await get(mr)).items.find((l) => l.itemName === 'Again').rejectionLog;
  expect(resubmitted.map((e) => e.event)).toEqual(['rejected', 'resubmitted']);
  expect(resubmitted[1]).toMatchObject({ quantityFrom: 40, quantityTo: 20 });
  expect(resubmitted[1].by?.name).toMatch(/^Requester/);
  expect(await logOf('Drop')).toEqual([['rejected', 'not needed now'], ['accepted', null]]);

  // Decided again by the approver: the history goes on
  expect((await B.post(`/inventory/material-requisition/${mr._id}/review-lines`, { lines: [{ lineId: lineOf(await get(mr), 'Again'), decision: 'approved' }] })).status).toBe(200);
  expect((await get(mr)).items.find((l) => l.itemName === 'Again').rejectionLog.map((e) => e.event)).toEqual(['rejected', 'resubmitted', 'approved']);
  await expectConsistent();
});

test('backward from the RFQ side: send back to Review (refused while in an RFQ, allowed after Cancel RFQ); undo send', async () => {
  const mr = await draftMr([['Board', 10], ['Gum', 2]]);
  await submit(mr);
  await decide(await get(mr), { Board: { decision: 'approved' }, Gum: { decision: 'approved' } });
  expect((await send(mr)).status).toBe(200);
  const sentMr = await get(mr);

  // Undo send (approver) before any RFQ: Gum back to "not sent"; off the RFQ list
  expect((await B.post(`/inventory/material-requisition/${mr._id}/undo-send`, { lineIds: [lineOf(sentMr, 'Gum')] })).status).toBe(200);
  expect((await get(mr)).items.find((l) => l.itemName === 'Gum').rfqSendPending).toBe(true);
  expect((await waiting(mr)).map((r) => r.itemsToRfq)).toEqual([1]);

  // Board goes to an RFQ: send back is refused, naming the RFQ; undo send too
  const rfq = await rfqFor(sentMr, 'Board', 10);
  expect(rfq.status).toBe(201);
  const rfqNo = rfq.body.data.rfqNumber;
  const refused = await A.post(`/inventory/material-requisition/${mr._id}/send-back`, { itemType: 'other', reason: 'price doubled, confirm qty' });
  expect(refused.status).toBe(400);
  expect(refused.body.message).toMatch(new RegExp(`Board.*${rfqNo}.*Cancel that first`));
  expect((await B.post(`/inventory/material-requisition/${mr._id}/undo-send`, { lineIds: [lineOf(sentMr, 'Board')] })).body.message).toMatch(new RegExp(rfqNo));

  // Cancel the RFQ → Board waits to buy again → sent back with the reason (a short reason refused)
  expect((await A.post(`/inventory/rfq/${rfq.body.data._id}/cancel`, { reason: 'supplier list wrong, redo' })).status).toBe(200);
  expect((await A.post(`/inventory/material-requisition/${mr._id}/send-back`, { lineIds: [lineOf(sentMr, 'Board')], reason: 'no' })).status).toBe(400);
  expect((await A.post(`/inventory/material-requisition/${mr._id}/send-back`, { lineIds: [lineOf(sentMr, 'Board')], reason: 'price doubled, confirm qty' })).status).toBe(200);
  const back = (await get(mr)).items.find((l) => l.itemName === 'Board');
  expect(back.review).toMatchObject({ decision: 'pending', sentBack: true, previousReason: 'price doubled, confirm qty' });
  expect(back.rejectionLog.map((e) => e.event)).toEqual(['sent_back']);
  expect(await waiting(mr)).toEqual([]);
  // Waiting for a decision again on an approved MR: In process (user decision 2026-10-23)
  expect(await queueHas('in_process', mr)).toBe(true);
  // Not on the MR side's "Rejected items" (nothing was rejected): the MR stays "Submitted", rejectedOpen 0
  expect((await get(mr)).rejectedOpen).toBe(0);

  // The approver decides again: approved for less → sent again → waiting to buy
  expect((await B.post(`/inventory/material-requisition/${mr._id}/review-lines`, { lines: [{ lineId: lineOf(sentMr, 'Board'), decision: 'approved', approvedQty: 6, reason: 'six at the new price' }] })).status).toBe(200);
  expect((await B.post(`/inventory/material-requisition/${mr._id}/send-for-rfq`, { lineIds: [lineOf(sentMr, 'Board')] })).status).toBe(200);
  expect((await get(mr)).items.find((l) => l.itemName === 'Board').rejectionLog.map((e) => e.event)).toEqual(['sent_back', 'approved']);
  expect((await waiting(mr)).map((r) => r.itemsToRfq)).toEqual([1]);
  await expectConsistent();
});
