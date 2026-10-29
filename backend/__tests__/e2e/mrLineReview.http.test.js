/**
 * Per-line review of an MR (SAP item-wise release / PeopleSoft line approval): approve (in full or less), reject
 * or hold each item. Approved items go to RFQ / PO at once, rejected ones never, held ones only once released;
 * a held Job Card line keeps its stock reservation, a rejected one drops it.
 */
const db = require('../helpers/db');
const fx = require('../helpers/fixtures');
const { api, makeUser } = require('../helpers/http');
const { expectConsistent } = require('../helpers/invariants');
const Supplier = require('../../modules/master/models/supplier.model');
const Paper = require('../../modules/master/models/paper.model');
const JobSheetPreparation = require('../../modules/production/models/jobSheetPreparation.model');
const { JobCardGenerate } = require('../../modules/process_approval/models');

beforeAll(db.connect);
afterAll(db.disconnect);

const day = (n) => new Date(Date.now() + n * 864e5).toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' });
const idOf = (v) => String(v?._id || v);
const rowsOf = (r) => (Array.isArray(r) ? r : r?.data || r?.rows || []);
let A; let B; let approver; let bin; let supplier; let paper;

beforeAll(async () => {
  A = api(await makeUser({ name: 'Store', superAdmin: true }));
  approver = await makeUser({ name: 'Approver', superAdmin: true });
  B = api(approver);
  bin = await fx.location();
  supplier = await Supplier.create({ supplierName: 'Phone Parts Co', gstRegistrationType: 'unregistered', state: 'Gujarat', status: 1 });
  paper = await Paper.create({ quality: 'Art Card', gsm: 300, mill: 'ITC', sizeWidth: '23', sizeLength: '36', stockUom: 'Sheets', hsnCode: '4810', status: 1 });
});

const submittedMr = async (items) => {
  const mr = await A.ok.post('/inventory/material-requisition', {
    origin: 'advance_purchase', purpose: { category: 'bulk_discount', text: 'season build' }, requestingDepartment: 'production',
    requiredDate: day(10), items: items.map(([itemName, quantity]) => ({ itemType: 'other', itemName, quantity, unit: 'Nos' })),
  });
  await A.ok.post(`/inventory/material-requisition/${mr._id}/submit`);
  return A.ok.get(`/inventory/material-requisition/${mr._id}`);
};
const lineId = (mr, name) => idOf(mr.items.find((l) => l.itemName === name)._id);
const planOf = async (mrId) => {
  const plan = await A.ok.get(`/inventory/material-requisition/${mrId}/rfq-plan`);
  // toRfq here: what the line still has to buy (toBuy); the RFQ list only takes it once the line is sent for RFQ
  return Object.fromEntries(plan.items.map((p) => [p.itemName, { need: p.need, toRfq: p.toBuy ?? p.toRfq }]));
};
const requiredOf = async (mrId) => {
  const plan = await A.ok.get(`/inventory/material-requisition/${mrId}/rfq-plan`);
  return Object.fromEntries(plan.items.map((p) => [p.itemName, p.required]));
};
const review = (mr, lines, comment = 'checked the build plan') => B.post(`/inventory/material-requisition/${mr._id}/review-lines`, { comment, lines });
const rfqFor = (mr, name, quantity) => A.post('/inventory/rfq', {
  materialRequisition: mr._id, validUntil: day(5), suppliers: [{ supplier: idOf(supplier) }],
  items: [{ itemType: 'other', itemName: name, quantity, unit: 'Nos', mrItemIndex: mr.items.findIndex((l) => l.itemName === name) }],
});
const directPo = (mr, name, quantity) => A.post('/inventory/purchase-order', {
  supplier: idOf(supplier), materialRequisition: mr._id, expectedDeliveryDate: day(5),
  items: [{ itemType: 'other', itemName: name, quantity, unit: 'Nos', rate: 10, mrItemIndex: mr.items.findIndex((l) => l.itemName === name) }],
});
const scopeHas = async (scope, mr) => rowsOf(await B.ok.get(`/inventory/material-requisition/review-queue?reviewStatus=${scope}&limit=200`)).some((r) => idOf(r) === idOf(mr));

test('mobile build MR: screens approved for less, batteries approved, screws on hold, sockets rejected; then the hold is released', async () => {
  const mr = await submittedMr([['Screen', 500], ['Battery', 300], ['Screw', 1000], ['Socket', 200]]);
  const all = {
    Screen: { decision: 'approved', approvedQty: 300, reason: 'only 300 phones this month' },
    Battery: { decision: 'approved' },
    Screw: { decision: 'hold' },
    Socket: { decision: 'rejected', reason: 'old model, not needed' },
  };
  const lines = (over = {}) => Object.entries({ ...all, ...over }).filter(([, d]) => d).map(([name, d]) => ({ lineId: lineId(mr, name), ...d }));

  // Refused: an item without a decision, a reject / cut without a reason, more than asked
  const missing = await review(mr, lines({ Socket: null }));
  expect(missing.status).toBe(400);
  expect(missing.body.message).toMatch(/Decide every item: Socket/);
  expect((await review(mr, lines({ Socket: { decision: 'rejected' } }))).body.message).toMatch(/Socket.*reason for rejecting/);
  expect((await review(mr, lines({ Screen: { decision: 'approved', approvedQty: 300 } }))).body.message).toMatch(/Screen.*approving less/);
  expect((await review(mr, lines({ Screen: { decision: 'approved', approvedQty: 600, reason: 'more please' } }))).body.message).toMatch(/600 is more than the 500/);
  // No overall comment is asked (user decision 2026-10-23): each item carries its own reason
  // The requester does not decide on their own MR (a role without "Approve own MR"; the Super Admin requester A holds
  // every right, so a supervisor who may approve raises one here)
  const S = api(await makeUser({ name: 'Supervisor', permissions: ['materialRequisition_read', 'materialRequisition_create', 'materialRequisition_update', 'materialRequisition_approve'] }));
  const ownMr = await S.ok.post('/inventory/material-requisition', {
    origin: 'advance_purchase', purpose: { category: 'bulk_discount', text: 'own build' }, requestingDepartment: 'production',
    requiredDate: day(10), items: [{ itemType: 'other', itemName: 'Own board', quantity: 5, unit: 'Nos' }],
  });
  await S.ok.post(`/inventory/material-requisition/${ownMr._id}/submit`);
  const ownLine = idOf((await S.ok.get(`/inventory/material-requisition/${ownMr._id}`)).items[0]._id);
  expect((await S.post(`/inventory/material-requisition/${ownMr._id}/review-lines`, { comment: 'self', lines: [{ lineId: ownLine, decision: 'approved' }] })).status).toBe(403);
  expect((await S.ok.get(`/inventory/material-requisition/${ownMr._id}`)).mrStatus).toBe('pending_approval');
  expect((await A.ok.get(`/inventory/material-requisition/${mr._id}`)).mrStatus).toBe('pending_approval');

  const decided = await review(mr, lines());
  expect(decided.status).toBe(200);
  expect(decided.body.data).toMatchObject({ outcome: 'approved', counts: { approved: 2, cut: 1, hold: 1, rejected: 1 } });
  const approved = await A.ok.get(`/inventory/material-requisition/${mr._id}`);
  expect(approved.mrStatus).toBe('approved');
  const reviewOf = (name) => approved.items.find((l) => l.itemName === name).review;
  expect(reviewOf('Screen')).toMatchObject({ decision: 'approved', approvedQty: 300, reason: 'only 300 phones this month' });
  // A hold is just the status: no date, no reason
  expect(reviewOf('Screw')).toMatchObject({ decision: 'hold' });
  expect(reviewOf('Screw').reason).toBeUndefined();
  expect(reviewOf('Socket')).toMatchObject({ decision: 'rejected' });
  // The history names every decision
  expect(approved.reviewHistory.at(-1).comment).toMatch(/Approved for less: Screen 300 of 500.*On hold: Screw.*Rejected: Socket/);

  // Only the approved quantities are to buy; held and rejected items are not
  expect(await planOf(mr._id)).toEqual({
    Screen: { need: 300, toRfq: 300 }, Battery: { need: 300, toRfq: 300 }, Screw: { need: 1000, toRfq: 0 }, Socket: { need: 0, toRfq: 0 },
  });
  // Approved, not sent yet: not on the RFQ list; Send for RFQ (Inventory › Review, step 3) puts it there, once
  // The figures the approver decided on are kept with the decision (stock 0 here: to buy = approved quantity)
  expect(Object.fromEntries(approved.items.map((l) => [l.itemName, [l.stockAtReview?.available, l.stockAtReview?.toRfq]])))
    .toEqual({ Screen: [0, 300], Battery: [0, 300], Screw: [0, 1000], Socket: [0, 0] });
  // What each line needs to buy, whatever its decision: the held Screw still shows its 1,000 for the approver
  expect(await requiredOf(mr._id)).toEqual({ Screen: 300, Battery: 300, Screw: 1000, Socket: 0 });
  const waitingNow = async () => rowsOf(await A.ok.get('/inventory/rfq?rfqStatus=waiting_for_rfq&limit=200')).filter((r) => idOf(r.materialRequisition?._id) === idOf(mr));
  expect(approved.awaitingRfqSend).toBe(true);
  expect(await waitingNow()).toEqual([]);
  const sent = await B.ok.post(`/inventory/material-requisition/${mr._id}/send-for-rfq`);
  expect(sent).toMatchObject({ awaitingRfqSend: false });
  expect(sent.sentForRfqAt).toBeTruthy();
  expect((await B.post(`/inventory/material-requisition/${mr._id}/send-for-rfq`)).body.message).toMatch(/already sent for RFQ/);
  const waiting = await waitingNow();
  expect(waiting.map((r) => r.itemsToRfq)).toEqual([2]);
  // RFQ / PO: a held or rejected item is refused with the reason, more than approved is refused
  expect((await rfqFor(approved, 'Screw', 1000)).body.message).toMatch(/Screw.*is on hold; it cannot be bought until the approver releases it/);
  expect((await rfqFor(approved, 'Socket', 200)).body.message).toMatch(/Socket.*rejected by the approver/);
  expect((await directPo(approved, 'Screw', 10)).body.message).toMatch(/Screw.*on hold/);
  expect((await rfqFor(approved, 'Screen', 400)).status).toBe(400);
  expect((await rfqFor(approved, 'Screen', 300)).status).toBe(201);
  // In Review: only under "In process" (approved, an item on hold, one rejected), never under two buttons
  expect(await scopeHas('in_process', mr)).toBe(true);
  expect(await scopeHas('pending', mr)).toBe(false);
  expect(await scopeHas('approved', mr)).toBe(false);
  expect((await B.ok.get('/inventory/material-requisition/review-stats')).inProcess).toBeGreaterThanOrEqual(1);
  await expectConsistent('line review: approved with a hold');

  // Release: only held items are decided again on an approved MR
  const again = await B.post(`/inventory/material-requisition/${mr._id}/review-lines`, { lines: [{ lineId: lineId(mr, 'Battery'), decision: 'rejected', reason: 'changed my mind' }] });
  expect(again.status).toBe(400);
  expect(again.body.message).toMatch(/only items on hold.*Battery/);
  const released = await B.ok.post(`/inventory/material-requisition/${mr._id}/review-lines`, { lines: [{ lineId: lineId(mr, 'Screw'), decision: 'approved', approvedQty: 800, reason: 'price came down, 800 is enough' }] });
  expect(released).toMatchObject({ outcome: 'released' });
  expect((await planOf(mr._id)).Screw).toEqual({ need: 800, toRfq: 800 });
  // Battery is still rejected (not accepted by the requester): In process
  expect(await scopeHas('in_process', mr)).toBe(true);
  const after = await A.ok.get(`/inventory/material-requisition/${mr._id}`);
  expect(after.mrStatus).toBe('approved');
  expect(after.reviewHistory.at(-1)).toMatchObject({ action: 'hold_released' });
  // The released item can be requested now: a new RFQ for it
  // Released (approved) after the first send: sent for RFQ on its own, then bought
  await B.ok.post(`/inventory/material-requisition/${mr._id}/send-for-rfq`);
  expect((await rfqFor(after, 'Screw', 800)).status).toBe(201);
  await expectConsistent('hold released');
});

test('every item on hold: the MR stays in review; deciding them later approves it. Every item rejected: back to the requester, cleared on resubmit', async () => {
  const mr = await submittedMr([['Glue', 40], ['Tape', 20]]);
  const held = await B.ok.post(`/inventory/material-requisition/${mr._id}/review-lines`, {
    comment: 'wait for the new supplier',
    lines: mr.items.map((l) => ({ lineId: idOf(l._id), decision: 'hold' })),
  });
  expect(held).toMatchObject({ outcome: 'held', counts: { hold: 2, approved: 0 } });
  let fresh = await A.ok.get(`/inventory/material-requisition/${mr._id}`);
  expect(fresh.mrStatus).toBe('under_review');
  expect(fresh.approvedAt ?? null).toBeNull();
  // Every item on hold, not approved: only under "In process"
  expect(await scopeHas('pending', mr)).toBe(false);
  expect(await scopeHas('in_process', mr)).toBe(true);
  expect((await rfqFor(fresh, 'Glue', 40)).status).toBe(400); // not approved yet
  // Still waiting for review: every item is decided again
  const decided = await B.ok.post(`/inventory/material-requisition/${mr._id}/review-lines`, {
    comment: 'quotes in, go ahead',
    lines: [{ lineId: lineId(mr, 'Glue'), decision: 'approved' }, { lineId: lineId(mr, 'Tape'), decision: 'hold' }],
  });
  expect(decided).toMatchObject({ outcome: 'approved' });
  expect(await planOf(mr._id)).toEqual({ Glue: { need: 40, toRfq: 40 }, Tape: { need: 20, toRfq: 0 } });

  // Approve all replaces the hold of an earlier hold-only review with an approval on every line, naming the
  // approver (point-in-time rule 2026-10-24: Review shows who decided and when, never "waiting")
  const mr2 = await submittedMr([['Ink cleaner', 5]]);
  await B.ok.post(`/inventory/material-requisition/${mr2._id}/review-lines`, { comment: 'later', lines: [{ lineId: idOf(mr2.items[0]._id), decision: 'hold' }] });
  await B.ok.post(`/inventory/material-requisition/${mr2._id}/approve`, { comment: 'counted, buy it' });
  // Approved MRs reach the RFQ list once sent from Inventory › Review (nothing to buy: refused, harmless)
  await B.post(`/inventory/material-requisition/${mr2._id}/send-for-rfq`);
  fresh = await A.ok.get(`/inventory/material-requisition/${mr2._id}`);
  expect(fresh.items[0].review).toMatchObject({ decision: 'approved' });
  expect(String(fresh.items[0].review.by?._id || fresh.items[0].review.by)).toBe(approver.id);
  expect((await planOf(mr2._id))['Ink cleaner']).toEqual({ need: 5, toRfq: 5 });

  // Every item rejected: the MR is rejected; resubmitting clears the line decisions
  const mr3 = await submittedMr([['Old film', 10], ['Old plate', 4]]);
  const rejected = await B.ok.post(`/inventory/material-requisition/${mr3._id}/review-lines`, {
    comment: 'not for this machine',
    lines: mr3.items.map((l) => ({ lineId: idOf(l._id), decision: 'rejected', reason: 'machine was replaced' })),
  });
  expect(rejected).toMatchObject({ outcome: 'rejected' });
  fresh = await A.ok.get(`/inventory/material-requisition/${mr3._id}`);
  expect(fresh.mrStatus).toBe('rejected');
  expect(fresh.rejectionReason).toMatch(/not for this machine.*Rejected: Old film/);
  expect(fresh.items.every((l) => l.review?.decision === 'rejected')).toBe(true);
  await A.ok.post(`/inventory/material-requisition/${mr3._id}/submit`);
  fresh = await A.ok.get(`/inventory/material-requisition/${mr3._id}`);
  expect(fresh.mrStatus).toBe('pending_approval');
  expect(fresh.items.every((l) => !l.review?.decision)).toBe(true);
  await expectConsistent('hold-only and all-rejected reviews');
});

test('Job Card MR: a held paper line keeps its stock reservation (nothing bought); rejected later, the reservation is dropped', async () => {
  // 90 sheets in stock
  const po = await A.ok.post('/inventory/purchase-order', { supplier: idOf(supplier), expectedDeliveryDate: day(4), items: [{ itemType: 'paper', itemModel: 'Paper', item: idOf(paper), itemName: 'Art Card - 300 GSM - ITC', quantity: 90, unit: 'Sheets', rate: 8 }] });
  await A.ok.post(`/inventory/purchase-order/${po._id}/submit`);
  const p = await A.ok.get(`/inventory/purchase-order/${po._id}`);
  if (p.poStatus === 'pending_approval') await B.ok.post(`/inventory/purchase-order/${po._id}/approve`, { comment: 'ok' });
  await A.ok.post(`/inventory/purchase-order/${po._id}/send-to-vendor`, { sendVia: 'manual' });
  const grn = await A.ok.post('/inventory/grn', { purchaseOrder: po._id, receiptDate: day(0), items: [{ poItemIndex: 0, receivedQty: 90, storageLocation: String(bin._id), batchNumber: 'JC1' }] });
  await A.ok.post(`/inventory/grn/${grn._id}/submit-qc`);
  await A.ok.post(`/inventory/grn/${grn._id}/complete-qc`, { items: [{ itemIndex: 0, acceptedQty: 90 }] });

  const sheet = await JobSheetPreparation.create({ jobCardNo: 'JC-3001', status: 1 });
  const jobCard = await JobCardGenerate.create({ jobCardNo: sheet._id, status: 1, jobCardStatus: 'pending', quality: 'Art Card', gsm: 300, mill: 'ITC', sheetSize: '23x36', totalSheet: 70 });
  const draft = await A.ok.post(`/inventory/material-requisition/simple-from-job-card/${jobCard._id}`, {});
  await A.ok.put(`/inventory/material-requisition/${draft._id}`, { items: [...draft.items, { itemType: 'other', itemName: 'Corrugated sheet', quantity: 30, unit: 'Nos' }] });
  await A.ok.post(`/inventory/material-requisition/${draft._id}/submit`);
  const mr = await A.ok.get(`/inventory/material-requisition/${draft._id}`);
  const paperLine = mr.items.find((l) => l.itemType === 'paper');
  expect(paperLine.quantity).toBe(70);

  await B.ok.post(`/inventory/material-requisition/${mr._id}/review-lines`, {
    comment: 'paper on hold',
    lines: [
      { lineId: idOf(paperLine._id), decision: 'hold' },
      { lineId: lineId(mr, 'Corrugated sheet'), decision: 'approved' },
    ],
  });
  const stockRow = async () => (await A.ok.get('/inventory/stock/items?limit=100')).data.find((r) => r.itemName === 'Art Card - 300 GSM - ITC');
  // Held: the 70 sheets stay reserved for the Job Card; nothing to buy for paper
  expect(await stockRow()).toMatchObject({ quantity: 90, reserved: 70, free: 20 });
  const plan = await A.ok.get(`/inventory/material-requisition/${mr._id}/rfq-plan`);
  expect(plan.items.find((l) => l.itemType === 'paper')).toMatchObject({ toRfq: 0 });
  // Rejected later: the reservation is dropped, all 90 free
  await B.ok.post(`/inventory/material-requisition/${mr._id}/review-lines`, { lines: [{ lineId: idOf(paperLine._id), decision: 'rejected', reason: 'job cancelled by the client' }] });
  expect(await stockRow()).toMatchObject({ quantity: 90, reserved: 0, free: 90 });
  await expectConsistent('job card line held then rejected');
});
