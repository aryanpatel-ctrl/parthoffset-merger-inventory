/**
 * S5b debit notes and returns: the supplier disputes a debit note (recorded with its reason); it agrees after all
 * (raised again) or the debit note is cancelled: its re-order MR withdrawn (refused while it is bought or issued), what
 * it closed short on the PO due again, the return waiting for the supplier's decision again (a new debit note next).
 * A late replacement switched to a debit note for what is still owed.
 */
import type { INestApplication } from '@nestjs/common';
import { Pool } from 'pg';
import { afterAll, beforeAll, beforeEach, describe, expect, inject, test } from 'vitest';
import { DocumentService } from '../src/core/documents/documents.service';
import { DebitNoteService } from '../src/modules/inventory/debit-note.service';
import { GrnService } from '../src/modules/inventory/grn.service';
import { PoService } from '../src/modules/inventory/po.service';
import { MrService } from '../src/modules/inventory/mr.service';
import { PurchaseReturnService } from '../src/modules/inventory/purchase-return.service';
import { RfqService } from '../src/modules/inventory/rfq.service';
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

const as = (name: string) => ({ Authorization: `Bearer ${s.t.users[name].token}` });
const grns = () => app.get(GrnService);
const returns = () => app.get(PurchaseReturnService);
/** The Mumbai PO (6 Ream = 3000 sheets) received; the QC rejects 500 sheets; the return sent by hand */
const sentReturn = async () => {
  const { po } = await s.sentPo('mumbai');
  const grn = await s.inT(async (ctx) => grns().create(ctx, { poId: po.id, storageLocationId: s.t.store, lines: [{ poLineId: po.lines[0].id, quantity: 6 }] }, await s.who('sunil')), 'sunil');
  await s.inT(async (ctx) => grns().sendToQc(ctx, grn.id, await s.who('sunil')), 'sunil');
  const done = await s.inT(async (ctx) => grns().recordQc(ctx, await s.who('qadir'), grn.id, { lines: [{ lineId: grn.lines[0].id, accepted: 2500, rejected: 500, reason: 'physical_damage' }] }), 'qadir');
  const prId = done.purchaseReturnId as string;
  await s.inT(async (ctx) => returns().send(ctx, await s.who('mohan'), prId, { via: 'manual' }), 'mohan');
  return { po, prId };
};
const decide = (prId: string, decision: string, extra = {}) => s.inT(async (ctx) => returns().decide(ctx, await s.who('mohan'), prId, { decision, ...extra }), 'mohan');
const po = (id: string) => s.inT((ctx) => app.get(PoService).get(ctx, id));
const pr = (id: string) => s.inT((ctx) => returns().get(ctx, id));

describe('debit note disputes', () => {
  test('disputed (a reason), agreed after all; then disputed and cancelled: re-order withdrawn, the PO due again, the return open for a new decision and a new debit note', async () => {
    const { po: p, prId } = await sentReturn();
    const { debitNote, reorderMrs } = await decide(prId, 'debit_note');
    const dnId = (debitNote as { id: string }).id;
    expect((await po(p.id)).lines[0]).toMatchObject({ closedShortStock: 500 });
    const D = `/admin/debit-notes/${dnId}`;
    expect((await http().post(`${D}/dispute`).set(as('kavya')).send({ reason: 'rate is wrong' })).status).toBe(403);
    expect((await http().post(`${D}/dispute`).set(as('mohan')).send({ reason: 'no' })).body.message).toBe('Give the reason the supplier disputes it (at least 5 characters)');
    const disputed = await http().post(`${D}/dispute`).set(as('mohan')).send({ reason: 'the supplier says 450 sheets only' });
    expect(disputed.body.data).toMatchObject({ status: 'disputed', disputeReason: 'the supplier says 450 sheets only' });
    expect((await http().post(`${D}/settle`).set(as('mohan')).send({ reference: 'CN-1' })).body.message).toMatch(/already settled|disputed/);
    expect((await http().post(`${D}/resolve-dispute`).set(as('mohan')).send({ action: 'agree', reason: 'supplier agreed on the phone' })).body.data.status).toBe('raised');
    await http().post(`${D}/dispute`).set(as('mohan')).send({ reason: 'disputed again by the supplier' });
    const cancelled = await http().post(`${D}/resolve-dispute`).set(as('mohan')).send({ action: 'cancel', reason: 'withdrawn after the call' });
    expect(cancelled.status).toBe(201);
    expect(cancelled.body.data).toMatchObject({ status: 'cancelled' });
    expect(cancelled.body.data.cancelledAt).not.toBeNull();
    // The re-order MR withdrawn, the PO line due again, the return waits for a decision
    const mrStatus = (await owner.query('select status from documents where id = $1', [reorderMrs[0].id])).rows[0].status;
    expect(mrStatus).toBe('cancelled');
    expect((await po(p.id)).lines[0]).toMatchObject({ closedShortStock: 0, status: 'partially_received' });
    expect((await po(p.id)).status).toBe('partially_received');
    const back = await pr(prId);
    expect(back).toMatchObject({ status: 'sent', decision: null, debitNoteId: null });
    expect(back.lines[0]).toMatchObject({ debited: 0, owed: 500 });
    // A new decision: a new debit note
    const again = await decide(prId, 'debit_note');
    expect((again.debitNote as { number: string }).number).not.toBe(cancelled.body.data.number);
    // A debit note not disputed can't be cancelled
    expect(await refusal(s.inT(async (ctx) => returns().cancelDebitNote(ctx, await s.who('mohan'), (again.debitNote as { id: string }).id, 'not wanted now'), 'mohan')))
      .toBe("Cannot cancel debit note in 'raised' status. Only a disputed debit note can be cancelled (its return then waits for the supplier's decision again).");
  });

  test('a cancel is refused while the re-order MR is being bought (on an RFQ) — the goods would be owed twice', async () => {
    const { prId } = await sentReturn();
    const { debitNote, reorderMrs } = await decide(prId, 'debit_note');
    const dnId = (debitNote as { id: string }).id;
    // The re-order approved and put on an RFQ
    const mrs = app.get(MrService);
    const mr = await s.inT((ctx) => mrs.get(ctx, reorderMrs[0].id));
    await s.inT(async (ctx) => mrs.review(ctx, await s.who('meena'), mr.id, mr.lines.map((l) => ({ lineId: l.id, decision: 'approve' as const }))), 'meena');
    await s.inT(async (ctx) => mrs.sendForRfq(ctx, await s.who('meena'), mr.id), 'meena');
    const rfq = await s.inT(async (ctx) => app.get(RfqService).create(ctx, { plantId: s.t.ahd, lines: [{ mrLineId: mr.lines[0].id }], suppliers: [s.t.local], paymentTerms: 'net_30', quoteDeadline: inDays(5) }, await s.who('nita')), 'nita');
    await s.inT((ctx) => app.get(DebitNoteService).dispute(ctx, dnId, 'the supplier disputes it'), 'mohan');
    const label = (await s.inT((ctx) => app.get(DocumentService).get(ctx, rfq.id))).label;
    expect(await refusal(s.inT(async (ctx) => returns().cancelDebitNote(ctx, await s.who('mohan'), dnId, 'withdrawn after the call'), 'mohan')))
      .toBe(`The re-order MR ${mr.number} is already on ${label}: cancelling the debit note would owe the quantity twice (from ${(debitNote as { number: string }).number}'s supplier again and from the re-order). Cancel ${label} first, then cancel the debit note.`);
  });

  test('remarks kept after it is raised; a late replacement switched to a debit note for what is still owed', async () => {
    const { prId } = await sentReturn();
    await decide(prId, 'replacement', { promisedDate: inDays(3) });
    expect((await pr(prId)).status).toBe('replacement_pending');
    const R = `/admin/purchase-returns/${prId}/switch-to-debit-note`;
    expect((await http().post(R).set(as('mohan')).send({ reason: 'late' })).body.message).toBe('Give the reason (at least 5 characters)');
    const switched = await http().post(R).set(as('mohan')).send({ reason: 'not delivered by the promised date' });
    expect(switched.status).toBe(201);
    expect(switched.body.data.purchaseReturn).toMatchObject({ status: 'debit_note_raised', decision: 'debit_note' });
    const dn = switched.body.data.debitNote;
    expect(dn.number).toMatch(/^DN-/);
    const remarks = await http().patch(`/admin/debit-notes/${dn.id}`).set(as('mohan')).send({ remarks: 'credit note expected next week' });
    expect(remarks.body.data.remarks).toBe('credit note expected next week');
    expect((await http().post(R).set(as('mohan')).send({ reason: 'not delivered by the promised date' })).body.message).toMatch(/is not waiting for a replacement/);
  });
});
