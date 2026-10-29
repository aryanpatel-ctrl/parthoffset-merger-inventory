/**
 * BREAK 3: permissions and roles, with real permission keys on limited roles (no Super Admin).
 */
const db = require('../../helpers/db');
const { api, makeUser } = require('../../helpers/http');
const { build, MR, day, idOf } = require('./setup');

beforeAll(db.connect);
afterAll(db.disconnect);
jest.setTimeout(5 * 60 * 1000);

let h;
const STORE = ['materialRequisition_read', 'materialRequisition_create', 'materialRequisition_update'];
const APPROVER = ['materialRequisition_read', 'materialRequisition_approve'];
let store; let store2; let approverOnly; let viewer; let updater; let selfApprover; let ownRight; let buyer;

beforeAll(async () => {
  h = await build();
  store = api(await makeUser({ name: 'Pstore', permissions: STORE }));
  store2 = api(await makeUser({ name: 'Pstoretwo', permissions: STORE }));
  approverOnly = api(await makeUser({ name: 'Pappr', permissions: APPROVER }));
  viewer = api(await makeUser({ name: 'Pview', permissions: ['materialRequisition_read'] }));
  updater = api(await makeUser({ name: 'Pupd', permissions: ['materialRequisition_read', 'materialRequisition_update'] }));
  selfApprover = api(await makeUser({ name: 'Pself', permissions: [...STORE, 'materialRequisition_approve', 'materialRequisition_cancel'] }));
  ownRight = api(await makeUser({ name: 'Pown', permissions: [...STORE, 'materialRequisition_approve', 'materialRequisition_approveOwn'] }));
  buyer = api(await makeUser({ name: 'Pbuy', permissions: ['materialRequisition_read', 'vendorRFQ_read', 'vendorRFQ_create'] }));
});

const mkSubmitted = async (who, name, qty = 5) => {
  const mr = await who.ok.post(MR, {
    origin: 'advance_purchase', purpose: { category: 'safety_stock', text: 'perm test' }, requestingDepartment: 'production',
    requiredDate: day(10), items: [{ itemType: 'other', itemName: name, quantity: qty, unit: 'Nos' }, { itemType: 'other', itemName: `${name} 2`, quantity: qty, unit: 'Nos' }],
  });
  await who.ok.post(`${MR}/${mr._id}/submit`);
  return h.raw(mr);
};
const snap = async (mr) => { const d = await h.raw(mr); return { s: d.mrStatus, n: (d.reviewHistory || []).length, dec: d.items.map((l) => l.review?.decision || null), p: d.items.map((l) => !!l.rfqSendPending) }; };

test('store user (create/read/update) on every approver route: 403, nothing changes', async () => {
  const mr = await mkSubmitted(store, 'Perm board');
  const l0 = idOf(mr.items[0]._id);
  const id = idOf(mr);
  const before = await snap(mr);
  const calls = {
    approve: () => store.post(`${MR}/${id}/approve`, { comment: 'self approve' }),
    reviewLines: () => store.post(`${MR}/${id}/review-lines`, { lines: mr.items.map((l) => ({ lineId: idOf(l._id), decision: 'approved' })) }),
    editDecisions: () => store.put(`${MR}/${id}/review-lines/edit`, { lines: [{ lineId: l0, decision: 'approved' }] }),
    decisionLocks: () => store.get(`${MR}/${id}/decision-locks`),
    reject: () => store.post(`${MR}/${id}/reject`, { reason: 'reject my own mr please' }),
    sendForRfq: () => store.post(`${MR}/${id}/send-for-rfq`),
    undoSend: () => store.post(`${MR}/${id}/undo-send`, { lineIds: [l0] }),
    substitute: () => store.post(`${MR}/${id}/substitute`, { lineId: l0, quantity: 1, reason: 'other brand ok', substitute: { itemName: 'Other board' } }),
    sendBack: () => store.post(`${MR}/${id}/send-back`, { lineIds: [l0], reason: 'send it back now' }),
    cancel: () => store.post(`${MR}/${id}/cancel`, { reason: 'cancel by store' }),
    del: () => store.delete(`${MR}/${id}`),
    pending: () => store.get(`${MR}/pending-approvals`),
    queue: () => store.get(`${MR}/review-queue`),
    stats: () => store.get(`${MR}/review-stats`),
    sync: () => store.post(`${MR}/sync-po-qty`),
  };
  for (const [label, call] of Object.entries(calls)) {
    // eslint-disable-next-line no-await-in-loop
    const res = await call();
    expect({ label, status: res.status }).toEqual({ label, status: 403 });
  }
  expect(await snap(mr)).toEqual(before);
});

test('viewer (read only): create, update, delete, submit, cancel, close, reopen, amend, rejected-lines, from-job-card, order-increase: 403', async () => {
  const mr = await mkSubmitted(store, 'Perm viewer');
  const draft = await store.ok.post(MR, { origin: 'advance_purchase', purpose: { category: 'safety_stock' }, requestingDepartment: 'production', requiredDate: day(10), items: [{ itemType: 'other', itemName: 'V draft', quantity: 1, unit: 'Nos' }] });
  const jc = await h.simpleJobCard(100);
  const fake = '0123456789abcdef01234567';
  const calls = {
    create: () => viewer.post(MR, { origin: 'advance_purchase', purpose: { category: 'safety_stock' }, requestingDepartment: 'production', requiredDate: day(10), items: [{ itemType: 'other', itemName: 'X', quantity: 1, unit: 'Nos' }] }),
    update: () => viewer.put(`${MR}/${draft._id}`, { remarks: 'viewer edit' }),
    del: () => viewer.delete(`${MR}/${draft._id}`),
    submit: () => viewer.post(`${MR}/${draft._id}/submit`),
    cancel: () => viewer.post(`${MR}/${mr._id}/cancel`, { reason: 'viewer cancel' }),
    close: () => viewer.post(`${MR}/${mr._id}/close`, { reason: 'viewer close' }),
    reopen: () => viewer.post(`${MR}/${mr._id}/reopen`),
    amend: () => viewer.post(`${MR}/${mr._id}/amend`),
    rejectedLines: () => viewer.post(`${MR}/${mr._id}/rejected-lines`, { lines: [] }),
    fromJobCard: () => viewer.post(`${MR}/from-job-card/${jc._id}`, {}),
    simpleFromJobCard: () => viewer.post(`${MR}/simple-from-job-card/${jc._id}`, {}),
    orderIncrease: () => viewer.post(`${MR}/order-increase/${fake}`),
    orderIncreaseUndo: () => viewer.post(`${MR}/order-increase/${fake}/undo`),
    approve: () => viewer.post(`${MR}/${mr._id}/approve`, { comment: 'viewer approves' }),
  };
  for (const [label, call] of Object.entries(calls)) {
    // eslint-disable-next-line no-await-in-loop
    const res = await call();
    expect({ label, status: res.status }).toEqual({ label, status: 403 });
  }
  expect((await h.raw(draft)).remarks || null).toBeNull();
  expect((await viewer.get(`${MR}/${mr._id}`)).status).toBe(200);
});

test('a user with update only (no cancel right) cannot cancel; with only approve cannot submit / edit / create', async () => {
  const mr = await mkSubmitted(store, 'Perm upd');
  expect((await updater.post(`${MR}/${mr._id}/cancel`, { reason: 'cancel it please' })).status).toBe(403);
  expect((await approverOnly.post(`${MR}/${mr._id}/submit`)).status).toBe(403);
  expect((await approverOnly.put(`${MR}/${mr._id}`, { remarks: 'x' })).status).toBe(403);
  expect((await approverOnly.post(MR, {})).status).toBe(403);
  expect((await h.raw(mr)).mrStatus).toBe('pending_approval');
});

test('requester with approve but WITHOUT "Approve own MR": approve, review-lines, edit decisions, reject of own MR → 403; decision-locks says so', async () => {
  const mr = await mkSubmitted(selfApprover, 'Self board');
  const id = idOf(mr);
  const before = await snap(mr);
  const lines = mr.items.map((l) => ({ lineId: idOf(l._id), decision: 'approved' }));
  expect((await selfApprover.post(`${MR}/${id}/approve`, { comment: 'my own' })).status).toBe(403);
  expect((await selfApprover.post(`${MR}/${id}/review-lines`, { lines })).status).toBe(403);
  expect((await selfApprover.post(`${MR}/${id}/reject`, { reason: 'withdraw my own one' })).status).toBe(403);
  expect(await snap(mr)).toEqual(before);
  // Someone else approves it; the requester still cannot change decisions on it
  expect((await h.decide(mr, { 'Self board': { decision: 'approved' }, 'Self board 2': { decision: 'hold' } })).status).toBe(200);
  const mid = await snap(mr);
  expect((await selfApprover.put(`${MR}/${id}/review-lines/edit`, { lines: [{ lineId: idOf(mr.items[0]._id), decision: 'rejected', reason: 'not needed now' }] })).status).toBe(403);
  expect((await selfApprover.post(`${MR}/${id}/review-lines`, { lines: [{ lineId: idOf(mr.items[1]._id), decision: 'approved' }] })).status).toBe(403);
  expect(await snap(mr)).toEqual(mid);
  expect((await selfApprover.ok.get(`${MR}/${id}/decision-locks`)).selfLocked).toMatch(/Approve own MR/);
  await h.check('self approval refused', mr);
});

test('requester with approve but WITHOUT "Approve own MR": accepting a substitute on own approved MR (an approver decision) is refused', async () => {
  const mr = await mkSubmitted(selfApprover, 'Self subst', 10);
  expect((await h.decide(mr, { 'Self subst': { decision: 'approved' }, 'Self subst 2': { decision: 'approved' } })).status).toBe(200);
  expect((await h.sendFor(mr)).status).toBe(200);
  // Control: another approver may accept it (proves the call itself is valid)
  const ctl = await mkSubmitted(store, 'Ctl subst', 10);
  await h.decide(ctl, { 'Ctl subst': { decision: 'approved' }, 'Ctl subst 2': { decision: 'approved' } });
  await h.sendFor(ctl);
  expect((await selfApprover.post(`${MR}/${idOf(ctl)}/substitute`, { lineId: idOf(ctl.items[0]._id), quantity: 4, reason: 'other gsm is fine', substitute: { itemName: 'Ctl subst alt' } })).status).toBe(200);
  const res = await selfApprover.post(`${MR}/${idOf(mr)}/substitute`, { lineId: idOf(mr.items[0]._id), quantity: 4, reason: 'other gsm is fine', substitute: { itemName: 'Self subst alt' } });
  expect({ status: res.status, items: (await h.raw(mr)).items.length }).toEqual({ status: 403, items: 2 });
});

test('requester with approve + "Approve own MR": every decision route on own MR allowed', async () => {
  const mr = await mkSubmitted(ownRight, 'Own ok');
  expect((await ownRight.post(`${MR}/${mr._id}/review-lines`, { lines: [{ lineId: idOf(mr.items[0]._id), decision: 'approved' }, { lineId: idOf(mr.items[1]._id), decision: 'hold' }] })).status).toBe(200);
  expect((await ownRight.post(`${MR}/${mr._id}/review-lines`, { lines: [{ lineId: idOf(mr.items[1]._id), decision: 'approved' }] })).status).toBe(200);
  expect((await ownRight.put(`${MR}/${mr._id}/review-lines/edit`, { lines: [{ lineId: idOf(mr.items[1]._id), decision: 'rejected', reason: 'found old stock' }] })).status).toBe(200);
  expect((await ownRight.ok.get(`${MR}/${mr._id}/decision-locks`)).selfLocked).toBe('');
  const mr2 = await mkSubmitted(ownRight, 'Own reject');
  expect((await ownRight.post(`${MR}/${mr2._id}/reject`, { reason: 'withdrawn by myself' })).status).toBe(200);
  await h.check('own right', mr);
});

test('buyer (RFQ rights only): send back allowed; review, send-for-rfq, undo-send, edit decisions refused', async () => {
  const mr = await h.approvedSent([['Buy a', 3], ['Buy b', 3]]);
  const l0 = idOf(mr.items[0]._id);
  expect((await buyer.post(`${MR}/${mr._id}/send-for-rfq`)).status).toBe(403);
  expect((await buyer.post(`${MR}/${mr._id}/undo-send`, { lineIds: [l0] })).status).toBe(403);
  expect((await buyer.put(`${MR}/${mr._id}/review-lines/edit`, { lines: [{ lineId: l0, decision: 'hold' }] })).status).toBe(403);
  expect((await buyer.post(`${MR}/${mr._id}/send-back`, { lineIds: [l0], reason: 'price went up a lot' })).status).toBe(200);
  expect((await buyer.post(`${MR}/${mr._id}/review-lines`, { lines: [{ lineId: l0, decision: 'approved' }] })).status).toBe(403);
  await h.check('buyer', mr);
});

test('rejected-lines by a store user who is NOT the requester: resubmit / accept of someone else\'s rejected line is refused', async () => {
  const mr = await mkSubmitted(store, 'Other rl');
  expect((await h.decide(mr, { 'Other rl': { decision: 'approved' }, 'Other rl 2': { decision: 'rejected', reason: 'wrong size given' } })).status).toBe(200);
  const res = await store2.post(`${MR}/${mr._id}/rejected-lines`, { lines: [{ lineId: idOf(mr.items[1]._id), action: 'resubmit', quantity: 500 }] });
  const after = await h.raw(mr);
  expect({ status: res.status, decision: after.items[1].review?.decision, qty: after.items[1].quantity }).toEqual({ status: 403, decision: 'rejected', qty: 5 });
});

test('observation: another store user may edit / submit / delete someone else\'s draft (no owner check)', async () => {
  const draft = await store.ok.post(MR, { origin: 'advance_purchase', purpose: { category: 'safety_stock' }, requestingDepartment: 'production', requiredDate: day(10), items: [{ itemType: 'other', itemName: 'Others draft', quantity: 1, unit: 'Nos' }] });
  const edit = await store2.put(`${MR}/${draft._id}`, { remarks: 'edited by a colleague' });
  // Recorded, not asserted as wrong: the role decides (ERPNext behaves the same without user permissions)
  expect([200, 403]).toContain(edit.status);
  // eslint-disable-next-line no-console
  console.log(`OBSERVATION colleague edit of a draft: ${edit.status}`);
});
