/**
 * S5a: one stage back at a time (owner decision 2026-10-23, the current app's Undo send and Send back to Review):
 * the approver takes back Send for RFQ, the buyer sends an approved line back to Review with a reason, each only while
 * no RFQ or PO buys the line (the refusal names it); the line is decided again on Review.
 */
import type { INestApplication } from '@nestjs/common';
import { Pool } from 'pg';
import { afterAll, beforeAll, beforeEach, describe, expect, inject, test } from 'vitest';
import { legacyId as L } from '../src/compat/compat-ids';
import { NumberingService } from '../src/core/numbering/numbering.service';
import { MrService } from '../src/modules/stock/mr.service';
import { RfqService } from '../src/modules/purchasing/rfq.service';
import { buyingSetup, inDays, refusal, registerTestJob } from './fixtures/purchasing';
import { startApp } from './helpers';

let app: INestApplication;
let http: Awaited<ReturnType<typeof startApp>>['http'];
let owner: Pool;
let s: Awaited<ReturnType<typeof buyingSetup>>;

beforeAll(async () => {
  ({ app, http } = await startApp({ DEFAULT_TENANT_CODE: 'acme' }));
  owner = new Pool({ connectionString: inject('ownerUrl') });
  registerTestJob(app);
});
afterAll(async () => { await app.close(); await owner.end(); });
beforeEach(async () => { s = await buyingSetup(app, owner, http); });

const mrs = () => app.get(MrService);
const as = (name: string) => ({ Authorization: `Bearer ${s.t.users[name].token}` });

describe('MR one stage back', () => {
  test('undo send: the approver only, only while no RFQ asks the line; then the RFQ is named', async () => {
    const mr = await s.approvedMr();
    const [paper, ink] = mr.lines;
    expect((await http().post(`/admin/material-requisitions/${mr.id}/undo-send`).set(as('nita')).send({ lineIds: [ink.id] })).status).toBe(403);
    const undone = await http().post(`/admin/material-requisitions/${mr.id}/undo-send`).set(as('meena')).send({ lineIds: [ink.id] });
    expect(undone.status).toBe(201);
    expect(undone.body.data.lines.map((l: { sentForRfqAt: string | null }) => !!l.sentForRfqAt)).toEqual([true, false]);
    expect(await refusal(s.inT(async (ctx) => mrs().undoSend(ctx, await s.who('meena'), mr.id, [ink.id]), 'meena'))).toBe(`"${ink.itemName}" is not sent for RFQ, so there is nothing to take back.`);
    const rfq = await s.inT(async (ctx) => app.get(RfqService).create(ctx, { plantId: s.t.ahd, lines: [{ mrLineId: paper.id }], suppliers: [s.t.local], paymentTerms: 'net_30', quoteDeadline: inDays(5) }, await s.who('nita')), 'nita');
    expect(await refusal(s.inT(async (ctx) => mrs().undoSend(ctx, await s.who('meena'), mr.id, [paper.id]), 'meena'))).toBe(`"${paper.itemName}" is in ${rfq.number ?? 'Draft RFQ'}. Cancel that first.`);
  });

  test('send back: the buyer with a reason; the line waits for the approver again and is decided again on Review', async () => {
    const mr = await s.approvedMr();
    const [, ink] = mr.lines;
    const back = (body: object, who = 'nita') => http().post(`/admin/material-requisitions/${mr.id}/send-back`).set(as(who)).send(body);
    expect((await back({ lineIds: [ink.id], reason: 'x' })).body.message).toBe('Give the reason for sending it back (at least 5 characters).');
    expect((await back({ lineIds: [ink.id], reason: 'wrong grade asked' }, 'ravi')).status).toBe(403);
    const sent = await back({ lineIds: [ink.id], reason: 'wrong grade asked' });
    expect(sent.status).toBe(201);
    const line = sent.body.data.lines[1];
    expect(line).toMatchObject({ decision: 'pending', sentForRfqAt: null, decisionReason: 'Sent back by the buyer: wrong grade asked' });
    expect(sent.body.data.status).toBe('approved');
    // Review decides it again, then it is sent for RFQ again
    await s.inT(async (ctx) => mrs().review(ctx, await s.who('meena'), mr.id, [{ lineId: ink.id, decision: 'approve' }]), 'meena');
    await s.inT(async (ctx) => mrs().sendForRfq(ctx, await s.who('meena'), mr.id, [ink.id]), 'meena');
    expect((await s.inT((ctx) => mrs().get(ctx, mr.id))).lines[1]).toMatchObject({ decision: 'approved' });
    const changes = (await owner.query(`select reason from change_log where doc_id = $1 and reason like 'Sent back%'`, [mr.id])).rows;
    expect(changes.map((c: { reason: string }) => c.reason)).toEqual([`Sent back to Review: ${ink.itemName} (wrong grade asked)`]);
  });

  test('a rejected line resubmitted by the requester with a new quantity waits for the approver again; decisions taken are changed while nothing holds the line', async () => {
    const mr = await s.inT((ctx) => mrs().create(ctx, { mrType: 'advance', purposeCategory: 'safety_stock', purpose: 'buffer', plantId: s.t.ahd, lines: [{ itemId: s.t.paper, quantity: 1000 }, { itemId: s.t.ink, quantity: 9 }] }), 'ravi');
    const [paper, ink] = mr.lines;
    await s.inT((ctx) => mrs().submit(ctx, mr.id), 'ravi');
    await s.inT(async (ctx) => mrs().review(ctx, await s.who('meena'), mr.id, [{ lineId: paper.id, decision: 'approve' }, { lineId: ink.id, decision: 'reject', reason: 'too much, ask 4' }]), 'meena');
    const again = await s.inT(async (ctx) => mrs().resubmitRejected(ctx, await s.who('ravi'), mr.id, [{ lineId: ink.id, quantity: 4 }]), 'ravi');
    expect(again.lines[1]).toMatchObject({ decision: 'pending', quantity: 4, decisionReason: 'Resubmitted (rejected: too much, ask 4)' });
    expect(await refusal(s.inT(async (ctx) => mrs().resubmitRejected(ctx, await s.who('ravi'), mr.id, [{ lineId: ink.id }]), 'ravi'))).toBe(`"${ink.itemName}" is not a rejected item waiting for you.`);
    await s.inT(async (ctx) => mrs().review(ctx, await s.who('meena'), mr.id, [{ lineId: ink.id, decision: 'approve' }]), 'meena');

    // The paper's approval changed to hold (not sent yet); once sent for RFQ it is locked until Undo send
    const held = await s.inT(async (ctx) => mrs().changeDecisions(ctx, await s.who('meena'), mr.id, [{ lineId: paper.id, decision: 'hold', reason: 'price check' }]), 'meena');
    expect(held.lines[0]).toMatchObject({ decision: 'held' });
    await s.inT(async (ctx) => mrs().sendForRfq(ctx, await s.who('meena'), mr.id, [ink.id]), 'meena');
    expect(await refusal(s.inT(async (ctx) => mrs().changeDecisions(ctx, await s.who('meena'), mr.id, [{ lineId: ink.id, decision: 'hold', reason: 'price check' }]), 'meena')))
      .toBe(`"${ink.itemName}": Sent for RFQ: Undo send first, or the buyer sends it back, then change its decision.`);
    // The requester has no approve right: refused by the review
    expect(await refusal(s.inT(async (ctx) => mrs().changeDecisions(ctx, await s.who('ravi'), mr.id, [{ lineId: paper.id, decision: 'approve' }]), 'ravi'))).toMatch(/materialRequisition_approve/);
  });

  test('S5c: every item rejected after the approval, nothing bought: the approval is withdrawn (Rejected, edited and submitted again); the current screens see who waits for the approver and the decision edited', async () => {
    const mr = await s.approvedMr();
    const [paper, ink] = mr.lines;
    await http().post(`/admin/material-requisitions/${mr.id}/send-back`).set(as('nita')).send({ lineIds: [paper.id, ink.id], reason: 'rates went up, check the quantity' });
    const old = async () => (await http().get(`/compat/admin/inventory/material-requisition/${L(mr.id)}`).set(as('meena'))).body.data;
    const before = await old();
    expect(before.linesInReview).toBe(2);
    expect(before.items[0].review).toMatchObject({ decision: 'pending', sentBack: true, previousReason: 'rates went up, check the quantity' });
    // The approver approves the ink again and rejects the paper: approved still
    await s.inT(async (ctx) => mrs().review(ctx, await s.who('meena'), mr.id, [{ lineId: ink.id, decision: 'approve' }, { lineId: paper.id, decision: 'reject', reason: 'not needed now' }]), 'meena');
    expect((await s.inT((ctx) => mrs().get(ctx, mr.id))).status).toBe('approved');
    // Then the ink's approval changed to rejected too: every item rejected, nothing bought → Rejected
    const after = await s.inT(async (ctx) => mrs().changeDecisions(ctx, await s.who('meena'), mr.id, [{ lineId: ink.id, decision: 'reject', reason: 'job dropped' }]), 'meena');
    expect(after.status).toBe('rejected');
    const doc = await old();
    expect(doc.mrStatus).toBe('rejected');
    expect(doc.reviewHistory.filter((h: { action: string }) => h.action === 'decision_changed').map((h: { comment: string }) => h.comment)).toEqual([`${ink.itemName} from Approved to Rejected: job dropped`]);
    expect(doc.reviewHistory.filter((h: { action: string }) => h.action === 'hold_released')).toHaveLength(1);
    const activity = (await http().get(`/compat/admin/inventory/activity/mr/${L(mr.id)}`).set(as('meena'))).body.data;
    expect(JSON.stringify(activity)).toContain(`changed ${ink.itemName} from Approved to Rejected: job dropped`);
    // Edited and submitted again
    await s.inT((ctx) => mrs().submit(ctx, mr.id), 'ravi');
    expect((await s.inT((ctx) => mrs().get(ctx, mr.id))).status).toBe('pending_approval');
  });

  test('S5c: a resubmitted item in the current shape: waits for the approver (linesInReview), its rejection\'s reason, who resubmitted it', async () => {
    const mr = await s.inT((ctx) => mrs().create(ctx, { mrType: 'advance', purposeCategory: 'safety_stock', purpose: 'buffer', plantId: s.t.ahd, lines: [{ itemId: s.t.paper, quantity: 1000 }, { itemId: s.t.ink, quantity: 9 }] }), 'ravi');
    const [paper, ink] = mr.lines;
    await s.inT((ctx) => mrs().submit(ctx, mr.id), 'ravi');
    await s.inT(async (ctx) => mrs().review(ctx, await s.who('meena'), mr.id, [{ lineId: paper.id, decision: 'approve' }, { lineId: ink.id, decision: 'reject', reason: 'too much, ask 4' }]), 'meena');
    await s.inT(async (ctx) => mrs().resubmitRejected(ctx, await s.who('ravi'), mr.id, [{ lineId: ink.id, quantity: 4 }]), 'ravi');
    const doc = (await http().get(`/compat/admin/inventory/material-requisition/${L(mr.id)}`).set(as('meena'))).body.data;
    expect(doc.linesInReview).toBe(1);
    expect(doc.items[1].review).toMatchObject({ decision: 'pending', previousReason: 'too much, ask 4', resubmittedBy: { name: 'ravi' } });
    expect(doc.items[1].review.sentBack).toBeUndefined();
  });

  test('a closed MR re-opened (approved again); a cancelled MR amended into a new draft linked from it, the original staying cancelled', async () => {
    const mr = await s.approvedMr();
    await s.inT((ctx) => mrs().close(ctx, mr.id, 'job stopped'), 'ravi');
    const open = await http().post(`/admin/material-requisitions/${mr.id}/reopen`).set(as('ravi')).send({});
    expect([open.status, open.body.data.status]).toEqual([201, 'approved']);
    expect(await refusal(s.inT((ctx) => mrs().reopen(ctx, mr.id), 'ravi'))).toBe(`${mr.number} is not closed.`);

    const adv = await s.inT((ctx) => mrs().create(ctx, { mrType: 'advance', purposeCategory: 'safety_stock', purpose: 'buffer', plantId: s.t.ahd, lines: [{ itemId: s.t.ink, quantity: 7 }] }), 'ravi');
    expect(await refusal(s.inT(async (ctx) => mrs().amend(ctx, await s.who('ravi'), adv.id), 'ravi'))).toMatch(/only a cancelled MR is amended/);
    await s.inT((ctx) => mrs().cancel(ctx, adv.id, 'raised twice'), 'ravi');
    const amended = await http().post(`/admin/material-requisitions/${adv.id}/amend`).set(as('ravi')).send({});
    expect(amended.status).toBe(201);
    expect(amended.body.data).toMatchObject({ status: 'draft', mrType: 'advance', purpose: 'buffer' });
    // S5c: numbered <number>-1, as the current app's amendment
    expect(amended.body.data.number).toBe(`${adv.number}-1`);
    expect(amended.body.data.lines.map((l: { quantity: number }) => l.quantity)).toEqual([7]);
    expect((await s.inT((ctx) => mrs().get(ctx, adv.id))).status).toBe('cancelled');
    const links = (await owner.query(`select relation from document_links where from_id = $1 and to_id = $2`, [adv.id, amended.body.data.id])).rows;
    expect(links).toEqual([{ relation: 'amended_as' }]);
  });

  test('amendment numbers follow the chain, also with a {FY} pattern: MR-2026-27-0001 → -1 → -2 (never MR-2026-27-2)', async () => {
    await s.inT((ctx) => app.get(NumberingService).setPattern(ctx, { docType: 'MR', pattern: 'MR-{FY}-{####}' }), 'ravi');
    const make = () => s.inT((ctx) => mrs().create(ctx, { mrType: 'advance', purposeCategory: 'safety_stock', purpose: 'buffer', plantId: s.t.ahd, lines: [{ itemId: s.t.ink, quantity: 3 }] }), 'ravi');
    const amend = async (id: string) => {
      await s.inT((ctx) => mrs().cancel(ctx, id, 'raised twice'), 'ravi');
      return s.inT(async (ctx) => mrs().amend(ctx, await s.who('ravi'), id), 'ravi');
    };
    const adv = await make();
    expect(adv.number).toMatch(/^MR-\d{4}-\d{2}-\d{4}$/);
    const first = await amend(adv.id);
    expect(first.number).toBe(`${adv.number}-1`);
    const second = await amend(first.id);
    expect(second.number).toBe(`${adv.number}-2`);
  });
});
