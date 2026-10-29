/**
 * Edit decisions (Inventory › Review on an approved MR, user decision 2026-10-25): the approver changes the decision
 * of any line no RFQ / PO / issue holds (approved ↔ approved less ↔ on hold ↔ rejected); a changed line needs a
 * reason (hold / reject / approve less); a line sent for RFQ but in no RFQ yet is taken back in the same save; each
 * change has its history entry and its figures saved at that moment; the requester never edits; two approvers at once:
 * one wins, the other is told to reload.
 */
const db = require('../helpers/db');
const fx = require('../helpers/fixtures');
const { api, makeUser } = require('../helpers/http');
const { expectConsistent } = require('../helpers/invariants');
const Supplier = require('../../modules/master/models/supplier.model');
const { MaterialRequisition } = require('../../modules/inventory/models');
const { Role } = require('../../core/models');

beforeAll(db.connect);
afterAll(db.disconnect);

const day = (n) => new Date(Date.now() + n * 864e5).toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' });
const idOf = (v) => String(v?._id || v);
const MR = '/inventory/material-requisition';
let A; let B; let B2; let approver; let supplier;

beforeAll(async () => {
  A = api(await makeUser({ name: 'Store', superAdmin: true }));
  approver = await makeUser({ name: 'Approver', superAdmin: true });
  B = api(approver);
  B2 = api(await makeUser({ name: 'Second', superAdmin: true }));
  supplier = await Supplier.create({ supplierName: 'Edit Parts Co', gstRegistrationType: 'unregistered', state: 'Gujarat', status: 1 });
});

/** An advance-purchase MR of "other" items, submitted by the store and approved in full by the approver */
const approvedMr = async (items) => {
  const mr = await A.ok.post(MR, {
    origin: 'advance_purchase', purpose: { category: 'bulk_discount', text: 'season build' }, requestingDepartment: 'production',
    requiredDate: day(10), items: items.map(([itemName, quantity]) => ({ itemType: 'other', itemName, quantity, unit: 'Nos' })),
  });
  await A.ok.post(`${MR}/${mr._id}/submit`);
  await B.ok.post(`${MR}/${mr._id}/approve`, { comment: 'approved for the build' });
  return A.ok.get(`${MR}/${mr._id}`);
};
const raw = (mr) => MaterialRequisition.findById(idOf(mr)).lean();
const lineOf = (doc, name) => doc.items.find((l) => l.itemName === name);
const lineId = (doc, name) => idOf(lineOf(doc, name)._id);
const versionOf = async (mr) => ((await raw(mr)).reviewHistory || []).length;
const edit = async (who, mr, lines, version) => who.put(`${MR}/${idOf(mr)}/review-lines/edit`, {
  reviewVersion: version ?? await versionOf(mr),
  lines: lines.map(([name, d]) => ({ lineId: lineId(mr, name), ...d })),
});
const lastHistory = async (mr, n = 1) => (await raw(mr)).reviewHistory.slice(-n);
const planOf = async (mr) => Object.fromEntries((await A.ok.get(`${MR}/${idOf(mr)}/rfq-plan`)).items.map((p) => [p.itemName, p.toBuy]));
const rfqFor = (mr, name, quantity) => A.post('/inventory/rfq', {
  materialRequisition: idOf(mr), validUntil: day(5), suppliers: [{ supplier: idOf(supplier) }],
  items: [{ itemType: 'other', itemName: name, quantity, unit: 'Nos', mrItemIndex: mr.items.findIndex((l) => l.itemName === name) }],
});
const directPo = (mr, name, quantity) => A.post('/inventory/purchase-order', {
  supplier: idOf(supplier), materialRequisition: idOf(mr), expectedDeliveryDate: day(5),
  items: [{ itemType: 'other', itemName: name, quantity, unit: 'Nos', rate: 10, mrItemIndex: mr.items.findIndex((l) => l.itemName === name) }],
});
const scopeHas = async (scope, mr) => {
  const res = await B.ok.get(`${MR}/review-queue`, { reviewStatus: scope, limit: 200 });
  return (Array.isArray(res) ? res : res?.data || []).some((r) => idOf(r) === idOf(mr));
};
const feedOf = async (mr) => {
  const d = await B.ok.get(`/inventory/activity/mr/${idOf(mr)}`);
  return (d?.entries || d || []).map((e) => e.text);
};

describe('edit decisions on an approved MR', () => {
  let mr;
  beforeAll(async () => {
    mr = await approvedMr([['Screen', 500], ['Battery', 300], ['Screw', 1000], ['Socket', 200], ['Glue', 50]]);
  });

  test('approved → hold needs a reason; with it: on hold, off the RFQ list, history entry, figures saved again', async () => {
    const before = await raw(mr);
    const atBefore = new Date(lineOf(before, 'Screw').stockAtReview.at).getTime();
    const missing = await edit(B, mr, [['Screw', { decision: 'hold' }]]);
    expect(missing.status).toBe(400);
    expect(missing.body.message).toMatch(/"Screw": give the reason for putting it on hold/);
    await new Promise((r) => setTimeout(r, 15));
    const res = await edit(B, mr, [['Screw', { decision: 'hold', reason: 'waiting for the client' }]]);
    expect(res.status).toBe(200);
    expect(res.body.data).toMatchObject({ outcome: 'changed', changed: 1 });
    const after = await raw(mr);
    const screw = lineOf(after, 'Screw');
    expect(screw.review).toMatchObject({ decision: 'hold', reason: 'waiting for the client', by: approver._id });
    expect(screw.rfqSendPending).toBe(false);
    expect(new Date(screw.stockAtReview.at).getTime()).toBeGreaterThan(atBefore);
    expect(screw.stockAtReview).toMatchObject({ available: 0, toRfq: 1000 });
    expect(after.mrStatus).toBe('approved');
    expect((await lastHistory(mr))[0]).toMatchObject({ action: 'decision_changed', comment: 'Screw from Approved to On hold: waiting for the client' });
    expect(await feedOf(mr)).toContain('changed Screw from Approved to On hold: waiting for the client');
    expect(await scopeHas('in_process', mr)).toBe(true);
    expect((await planOf(mr)).Screw).toBe(0);
    await expectConsistent('edit: approved → hold');
  });

  test('approved → rejected (reason), approve less (reason); an unchanged line is not written', async () => {
    expect((await edit(B, mr, [['Socket', { decision: 'rejected' }]])).body.message).toMatch(/"Socket": give the reason for rejecting it/);
    expect((await edit(B, mr, [['Battery', { decision: 'approved', approvedQty: 200 }]])).body.message).toMatch(/"Battery": give the reason for approving less/);
    expect((await edit(B, mr, [['Battery', { decision: 'approved', approvedQty: 400, reason: 'more please' }]])).body.message).toMatch(/400 is more than the 300/);
    const res = await edit(B, mr, [
      ['Socket', { decision: 'rejected', reason: 'old model, not needed' }],
      ['Battery', { decision: 'approved', approvedQty: 200, reason: 'only 200 phones this month' }],
      ['Screen', { decision: 'approved' }],
    ]);
    expect(res.status).toBe(200);
    expect(res.body.data.changed).toBe(2);
    const after = await raw(mr);
    expect(lineOf(after, 'Socket').review).toMatchObject({ decision: 'rejected', reason: 'old model, not needed' });
    expect(lineOf(after, 'Socket').rejectionLog.map((e) => e.event)).toEqual(['rejected']);
    expect(lineOf(after, 'Battery').review).toMatchObject({ decision: 'approved', approvedQty: 200, askedQty: 300 });
    expect(after.rejectedOpen).toBe(1);
    expect((await lastHistory(mr, 2)).map((h) => h.comment)).toEqual([
      'Socket from Approved to Rejected: old model, not needed',
      'Battery from Approved to Approved 200 of 300 Pcs: only 200 phones this month',
    ]);
    expect(await planOf(mr)).toMatchObject({ Battery: 200, Socket: 0, Screen: 500 });
    // Nothing changed: refused
    const same = await edit(B, mr, [['Battery', { decision: 'approved', approvedQty: 200, reason: 'same again' }], ['Screw', { decision: 'hold' }]]);
    expect(same.status).toBe(400);
    expect(same.body.message).toMatch(/Nothing changed/);
    await expectConsistent('edit: reject + approve less');
  });

  test('held → approved works as a release; rejected → approved keeps the rejection trail', async () => {
    const res = await edit(B, mr, [['Screw', { decision: 'approved' }], ['Socket', { decision: 'approved' }]]);
    expect(res.status).toBe(200);
    const after = await raw(mr);
    expect(lineOf(after, 'Screw')).toMatchObject({ review: { decision: 'approved' }, rfqSendPending: true });
    expect(lineOf(after, 'Socket')).toMatchObject({ review: { decision: 'approved' }, rfqSendPending: true });
    expect(lineOf(after, 'Socket').rejectionLog.map((e) => e.event)).toEqual(['rejected', 'approved']);
    expect(after.rejectedOpen).toBe(0);
    expect(after.awaitingRfqSend).toBe(true);
    expect((await lastHistory(mr, 2)).map((h) => h.comment)).toEqual(['Screw from On hold to Approved', 'Socket from Rejected to Approved']);
    expect(await planOf(mr)).toMatchObject({ Screw: 1000, Socket: 200 });
    expect(await scopeHas('approved', mr)).toBe(true);
    await expectConsistent('edit: hold released, rejection undone');
  });

  test('a line in an open RFQ or a PO is locked, naming the document; decision-locks says the same', async () => {
    await B.ok.post(`${MR}/${idOf(mr)}/send-for-rfq`, { lineIds: [lineId(mr, 'Screen'), lineId(mr, 'Battery')] });
    const rfq = (await rfqFor(mr, 'Screen', 500)).body.data;
    expect(rfq?.rfqNumber).toBeTruthy();
    const po = await directPo(mr, 'Battery', 200);
    expect(po.status).toBe(201);
    const poNo = po.body.data.poNumber || 'Draft PO';
    const inRfq = await edit(B, mr, [['Screen', { decision: 'hold', reason: 'client paused the job' }]]);
    expect(inRfq.status).toBe(400);
    expect(inRfq.body.message).toBe(`"Screen": In ${rfq.rfqNumber}: cancel it first, then change its decision.`);
    const inPo = await edit(B, mr, [['Battery', { decision: 'rejected', reason: 'client paused the job' }]]);
    expect(inPo.status).toBe(400);
    expect(inPo.body.message).toContain(`"Battery": In ${poNo}: cancel it first`);
    const locks = await B.ok.get(`${MR}/${idOf(mr)}/decision-locks`);
    expect(locks.selfLocked).toBe('');
    expect(Object.fromEntries(locks.lines.map((l) => [lineOf(mr, mr.items.find((x) => idOf(x._id) === l.lineId).itemName).itemName, l.locked]))).toMatchObject({
      Screen: `In ${rfq.rfqNumber}: cancel it first`, Battery: `In ${poNo}: cancel it first`, Screw: '', Glue: '',
    });
    // Nothing was written by the refusals
    const after = await raw(mr);
    expect(lineOf(after, 'Screen').review.decision).toBe('approved');
    expect(lineOf(after, 'Battery').review.decision).toBe('approved');
    await expectConsistent('edit: locked lines');
  });

  test('a line sent for RFQ (no RFQ yet) is locked: "Undo send first"; after Undo send it can be changed; not sent: editable', async () => {
    await B.ok.post(`${MR}/${idOf(mr)}/send-for-rfq`, { lineIds: [lineId(mr, 'Glue')] });
    let doc = await raw(mr);
    expect(lineOf(doc, 'Glue')).toMatchObject({ rfqSendPending: false });
    expect(lineOf(doc, 'Glue').rfqSentAt).toBeTruthy();
    const sent = await edit(B, mr, [['Glue', { decision: 'approved', approvedQty: 30, reason: 'thirty is enough now' }]]);
    expect(sent.status).toBe(400);
    expect(sent.body.message).toBe('"Glue": Sent for RFQ: Undo send first, or the buyer sends it back, then change its decision.');
    const locks = await B.ok.get(`${MR}/${idOf(mr)}/decision-locks`);
    const lockOf = (name) => locks.lines.find((l) => l.lineId === lineId(mr, name)).locked;
    expect(lockOf('Glue')).toBe('Sent for RFQ: Undo send first, or the buyer sends it back');
    // Approved but not sent: editable (nothing locks it)
    expect(lineOf(doc, 'Screw').rfqSendPending).toBe(true);
    expect(lockOf('Screw')).toBe('');
    expect((await raw(mr)).reviewHistory.length).toBe(doc.reviewHistory.length);
    // Undo send (no RFQ yet): editable again
    await B.ok.post(`${MR}/${idOf(mr)}/undo-send`, { lineIds: [lineId(mr, 'Glue')] });
    expect((await B.ok.get(`${MR}/${idOf(mr)}/decision-locks`)).lines.find((l) => l.lineId === lineId(mr, 'Glue')).locked).toBe('');
    const res = await edit(B, mr, [['Glue', { decision: 'approved', approvedQty: 30, reason: 'thirty is enough now' }]]);
    expect(res.status).toBe(200);
    doc = await raw(mr);
    expect(lineOf(doc, 'Glue')).toMatchObject({ rfqSendPending: true, review: { decision: 'approved', approvedQty: 30 } });
    expect((await lastHistory(mr))[0].comment).toBe('Glue from Approved to Approved 30 of 50 Pcs: thirty is enough now');
    expect(await planOf(mr)).toMatchObject({ Glue: 30 });
    // Not sent again yet: an RFQ for it is refused until it is sent
    expect((await rfqFor(mr, 'Glue', 30)).status).toBe(400);
    await expectConsistent('edit: sent lines locked, undo send unlocks');
  });

  test('the requester cannot edit (unless his role holds "Approve own MR"; Super Admin holds it); two approvers at once: one wins', async () => {
    // A supervisor who may approve other people's MRs raises one; the approver approves it
    const sup = await makeUser({ name: 'Supervisor', permissions: ['materialRequisition_read', 'materialRequisition_create', 'materialRequisition_update', 'materialRequisition_approve'] });
    const S = api(sup);
    const own = await S.ok.post(MR, {
      origin: 'advance_purchase', purpose: { category: 'bulk_discount', text: 'own build' }, requestingDepartment: 'production',
      requiredDate: day(10), items: [{ itemType: 'other', itemName: 'Own screw', quantity: 10, unit: 'Nos' }],
    });
    await S.ok.post(`${MR}/${own._id}/submit`);
    await B.ok.post(`${MR}/${own._id}/approve`, { comment: 'approved for the build' });
    const ownMr = await S.ok.get(`${MR}/${own._id}`);
    const self = await edit(S, ownMr, [['Own screw', { decision: 'hold', reason: 'my own change' }]]);
    expect({ status: self.status, message: self.body.message }).toEqual({ status: 403, message: expect.stringMatching(/You requested MR-.*: only a role with 'Approve own MR' may change its decisions/) });
    expect((await S.ok.get(`${MR}/${own._id}/decision-locks`)).selfLocked).toBe("You raised this MR: only a role with 'Approve own MR' may decide it");
    // The old setting no longer allows it; the own right on his role does
    await fx.setting('mr_allow_self_approval', true, 'approval');
    expect((await edit(S, ownMr, [['Own screw', { decision: 'hold', reason: 'my own change' }]])).status).toBe(403);
    await fx.setting('mr_allow_self_approval', false, 'approval');
    await Role.updateOne({ _id: sup.role._id }, { $addToSet: { permissions: 'materialRequisition_approveOwn' } });
    expect((await S.ok.get(`${MR}/${own._id}/decision-locks`)).selfLocked).toBe('');
    expect((await edit(S, ownMr, [['Own screw', { decision: 'hold', reason: 'self change is allowed now' }]])).status).toBe(200);
    // The Super Admin requester (A) holds every right, the own right too
    expect((await A.ok.get(`${MR}/${idOf(mr)}/decision-locks`)).selfLocked).toBe('');
    const allowed = await edit(A, mr, [['Screw', { decision: 'hold', reason: 'self change by the Super Admin' }]]);
    expect(allowed.status).toBe(200);
    const version = await versionOf(mr);
    const both = await Promise.all([
      edit(B, mr, [['Screw', { decision: 'approved' }]], version),
      edit(B2, mr, [['Screw', { decision: 'rejected', reason: 'second approver rejects' }]], version),
    ]);
    expect(both.map((r) => r.status).sort()).toEqual([200, 400]);
    const lost = both.find((r) => r.status === 400);
    expect(lost.body.message).toMatch(/was just changed \(a decision edited\) by .*Reload it|changed in the meantime/);
    const doc = await raw(mr);
    const winner = both.find((r) => r.status === 200) === both[0] ? 'approved' : 'rejected';
    expect(lineOf(doc, 'Screw').review.decision).toBe(winner);
    expect(doc.reviewHistory.length).toBe(version + 1);
    // A stale page (old version) is refused too
    const stale = await edit(B, mr, [['Glue', { decision: 'rejected', reason: 'stale page tries' }]], version);
    expect(stale.status).toBe(400);
    expect(stale.body.message).toMatch(/Reload it/);
    await expectConsistent('edit: concurrency');
  });
});

describe('the MR status follows the edited decisions', () => {
  test('every item rejected, nothing bought: back to the requester (Rejected)', async () => {
    const mr = await approvedMr([['Lone board', 40]]);
    const res = await edit(B, mr, [['Lone board', { decision: 'rejected', reason: 'job was cancelled' }]]);
    expect(res.status).toBe(200);
    expect(res.body.data.outcome).toBe('rejected');
    const doc = await raw(mr);
    expect(doc).toMatchObject({ mrStatus: 'rejected', approvedAt: null, awaitingRfqSend: false });
    expect(doc.reviewHistory.slice(-2).map((h) => h.action)).toEqual(['decision_changed', 'rejected']);
    expect(await scopeHas('rejected', mr)).toBe(true);
    // Not approved any more: no edit
    expect((await edit(B, mr, [['Lone board', { decision: 'approved' }]])).body.message).toMatch(/decisions are changed on an approved, open MR/);
    await expectConsistent('edit: all rejected');
  });

  test('every item on hold: stays approved, In process (as a held release keeps it)', async () => {
    const mr = await approvedMr([['Held board', 40], ['Held tape', 10]]);
    const res = await edit(B, mr, [['Held board', { decision: 'hold', reason: 'client payment pending' }], ['Held tape', { decision: 'hold', reason: 'client payment pending' }]]);
    expect(res.status).toBe(200);
    const doc = await raw(mr);
    expect(doc).toMatchObject({ mrStatus: 'approved', awaitingRfqSend: false });
    expect(await scopeHas('in_process', mr)).toBe(true);
    expect(await scopeHas('approved', mr)).toBe(false);
    await expectConsistent('edit: all held');
  });

  test('the first review is not an edit: refused while the MR waits for review', async () => {
    const mr = await A.ok.post(MR, {
      origin: 'advance_purchase', purpose: { category: 'bulk_discount', text: 'season build' }, requestingDepartment: 'production',
      requiredDate: day(10), items: [{ itemType: 'other', itemName: 'Fresh board', quantity: 5, unit: 'Nos' }],
    });
    await A.ok.post(`${MR}/${mr._id}/submit`);
    const doc = await A.ok.get(`${MR}/${mr._id}`);
    const res = await edit(B, doc, [['Fresh board', { decision: 'approved' }]]);
    expect(res.status).toBe(400);
    expect(res.body.message).toMatch(/waiting for its first review/);
  });

  test('a resubmitted line (rejected, changed by the requester) is decided with the edit; pending lines all at once', async () => {
    const mr = await approvedMr([['Pend A', 10], ['Pend B', 20], ['Pend C', 30]]);
    await edit(B, mr, [['Pend A', { decision: 'rejected', reason: 'too many, ask 5' }], ['Pend B', { decision: 'rejected', reason: 'too many, ask 15' }]]);
    await A.ok.post(`${MR}/${idOf(mr)}/rejected-lines`, { lines: [{ lineId: lineId(mr, 'Pend A'), action: 'resubmit', quantity: 5 }, { lineId: lineId(mr, 'Pend B'), action: 'resubmit', quantity: 15 }] });
    const one = await edit(B, mr, [['Pend A', { decision: 'approved' }]]);
    expect(one.body.message).toMatch(/Decide every resubmitted item: Pend B/);
    // A resubmitted line held needs no reason (as at a first review)
    const res = await edit(B, mr, [['Pend A', { decision: 'approved' }], ['Pend B', { decision: 'hold' }], ['Pend C', { decision: 'approved', approvedQty: 25, reason: 'twenty five will do' }]]);
    expect(res.status).toBe(200);
    const doc = await raw(mr);
    expect(lineOf(doc, 'Pend A').rejectionLog.map((e) => e.event)).toEqual(['rejected', 'resubmitted', 'approved']);
    expect(lineOf(doc, 'Pend B').rejectionLog.map((e) => e.event)).toEqual(['rejected', 'resubmitted', 'hold']);
    expect(doc.linesInReview).toBe(0);
    expect((await lastHistory(mr, 3)).map((h) => h.comment)).toEqual([
      'Pend A from Resubmitted to Approved', 'Pend B from Resubmitted to On hold', 'Pend C from Approved to Approved 25 of 30 Pcs: twenty five will do',
    ]);
    await expectConsistent('edit: resubmitted lines');
  });
});
