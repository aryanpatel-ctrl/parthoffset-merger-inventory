/**
 * Stock adjustments on the database, as the current app: made as a draft and valued at the lots (stock found in an
 * empty lot at the rate given), the type giving the signs; submitted to the approval workflow at its value (deciding
 * your own needs stockAdjustment_approve_own); posted only once approved, on its posting date, as count differences:
 * never below zero, a decrease of stock really gone even from what a job holds (owner 2026-11-26), never goods a purchase return holds;
 * edited as a draft or after a rejection; cancelled with a reason, a posted one by reversing its posting (needs
 * stockAdjustment_post, refused when its stock was used since or is reserved); each line keeps its figures as
 * approved and as posted.
 */
import { randomUUID } from 'node:crypto';
import type { INestApplication } from '@nestjs/common';
import bcrypt from 'bcryptjs';
import { Pool } from 'pg';
import { afterAll, beforeAll, beforeEach, describe, expect, inject, test } from 'vitest';
import { ReservationService } from '../src/modules/stock/reservation.service';
import { AccessService } from '../src/core/authz/access.service';
import { DocumentService } from '../src/core/documents/documents.service';
import { WorkflowService } from '../src/core/workflow/workflow.service';
import { localToday } from '../src/common/local-dates';
import { GrnService } from '../src/modules/receiving/grn.service';
import { MrService } from '../src/modules/stock/mr.service';
import { AdjustmentInput, AdjustmentLineInput, StockAdjustmentService } from '../src/modules/stock/stock-adjustment.service';
import { PostingInput, StockLedgerService } from '../src/modules/stock/stock-ledger.service';
import { buyingSetup, inDays, refusal, registerTestJob } from './fixtures/purchasing';
import { startApp } from './helpers';

let app: INestApplication;
let http: Awaited<ReturnType<typeof startApp>>['http'];
let owner: Pool;
let s: Awaited<ReturnType<typeof buyingSetup>>;

const ROLES: Record<string, string[]> = {
  // The store manager makes and posts adjustments; the approver decides them; Dev and Priya may approve, Priya her own too
  // (stock_backdate: 0229 gives it to whoever posts stock adjustments, ERPNext's Role Allowed to Create/Edit Back-dated Transactions)
  asha: ['stockAdjustment_create', 'stockAdjustment_update', 'stockAdjustment_read', 'stockAdjustment_post', 'stock_read', 'stock_backdate'],
  vikram: ['stockAdjustment_approve', 'stockAdjustment_read'],
  dev: ['stockAdjustment_create', 'stockAdjustment_update', 'stockAdjustment_approve', 'stockAdjustment_read'],
  priya: ['stockAdjustment_create', 'stockAdjustment_update', 'stockAdjustment_approve', 'stockAdjustment_approve_own', 'stockAdjustment_read'],
  kiran: ['stockAdjustment_create', 'stockAdjustment_update', 'stockAdjustment_read'],
};

beforeAll(async () => {
  ({ app, http } = await startApp({ DEFAULT_TENANT_CODE: 'acme' }));
  owner = new Pool({ connectionString: inject('ownerUrl') });
  registerTestJob(app);
});
afterAll(async () => { await app.close(); await owner.end(); });
beforeEach(async () => {
  s = await buyingSetup(app, owner, http);
  const hash = await bcrypt.hash('pw', 4);
  for (const [name, perms] of Object.entries(ROLES)) {
    const [{ id: roleId }] = (await owner.query(`insert into roles (tenant_id, name, permissions) values ($1, $2, $3) returning id`, [s.t.tenantId, `${name} role`, perms])).rows;
    const [{ id }] = (await owner.query(`insert into users (tenant_id, user_name, name, password_hash) values ($1, $2, $2, $3) returning id`, [s.t.tenantId, name, hash])).rows;
    await s.inT((ctx) => app.get(AccessService).assignRole(ctx, { userId: id, roleId, plantId: s.t.ahd }));
    s.t.users[name] = { id, token: (await http().post('/admin/auth/login').send({ userName: name, password: 'pw' })).body.accessToken };
  }
});

const adjustments = () => app.get(StockAdjustmentService);
const ledger = () => app.get(StockLedgerService);
const create = (input: AdjustmentInput, by = 'asha') => s.inT(async (ctx) => adjustments().create(ctx, { plantId: s.t.ahd, reasonCode: 'damaged', ...input }, await s.who(by)), by);
const update = (id: string, input: AdjustmentInput, by = 'asha') => s.inT(async (ctx) => adjustments().update(ctx, id, input, await s.who(by)), by);
const submit = (id: string, by = 'asha') => s.inT(async (ctx) => adjustments().submit(ctx, id, await s.who(by)), by);
const decide = (id: string, decision: 'approve' | 'reject', by = 'vikram', comment?: string) => s.inT(async (ctx) => adjustments().decide(ctx, await s.who(by), id, decision, comment), by);
const postAdj = (id: string, by = 'asha') => s.inT(async (ctx) => adjustments().post(ctx, id, await s.who(by)), by);
const cancel = (id: string, reason: string, by = 'asha') => s.inT(async (ctx) => adjustments().cancel(ctx, id, reason, await s.who(by)), by);
const get = (id: string) => s.inT((ctx) => adjustments().get(ctx, id));
/** Made, submitted and approved by another person */
const approved = async (input: AdjustmentInput) => {
  const adj = await create(input);
  await submit(adj.id);
  return decide(adj.id, 'approve');
};
const post = (input: PostingInput) => s.inT((ctx) => ledger().post(ctx, input));
const opening = (itemId: string, quantity: number, rate: number, batch: string, postingDate?: string, storageLocationId = s.t.store) => post({ postingDate, lines: [{ movementType: 'opening', itemId, storageLocationId, batch, quantity, rate }] });
const lot = async (itemId: string, batch: string, storageLocationId = s.t.store, stockType = 'unrestricted') => {
  const rows = await s.inT((ctx) => ledger().balances(ctx, { itemId }));
  return rows.find((r) => r.batch === batch && r.storageLocationId === storageLocationId && r.stockType === stockType)?.quantity ?? 0;
};
const paperLine = (quantity: number, extra: Partial<AdjustmentLineInput> = {}) => ({ itemId: s.t.paper, storageLocationId: s.t.store, batch: 'OPEN-P1', quantity, ...extra });
/** An approved job MR of the paper: it reserves usable stock */
const jobMr = async (quantity: number) => {
  const mrs = app.get(MrService);
  const jobId = await s.inT(async (ctx) => { const id = randomUUID(); await app.get(DocumentService).register(ctx, { id, docType: 'TJOB', companyId: s.t.companyId, plantId: s.t.ahd }); return id; });
  const mr = await s.inT((ctx) => mrs.create(ctx, { mrType: 'job', plantId: s.t.ahd, jobDocId: jobId, lines: [{ itemId: s.t.paper, quantity }] }), 'ravi');
  await s.inT((ctx) => mrs.submit(ctx, mr.id), 'ravi');
  await s.inT(async (ctx) => mrs.review(ctx, await s.who('meena'), mr.id, mr.lines.map((l) => ({ lineId: l.id, decision: 'approve' as const }))), 'meena');
  return s.inT((ctx) => mrs.get(ctx, mr.id));
};

describe('approval and posting', () => {
  test('a draft valued at the lots, submitted at its value, approved by another person, posted as count differences; each line keeps its figures as approved and as posted', async () => {
    await opening(s.t.paper, 2500, 4, 'OPEN-P1');
    const adj = await create({ adjustmentType: 'correction', reasonText: 'water damage in the store', lines: [paperLine(-600), { itemId: s.t.ink, storageLocationId: s.t.store, batch: 'C-1', quantity: 2, rate: 450 }] });
    expect(adj).toMatchObject({
      number: expect.stringMatching(/^ADJ-\d{4}-0001$/), status: 'draft', postingDate: inDays(0),
      lines: [{ quantity: -600, systemQty: 2500, rate: 4, value: 2400, posted: null }, { quantity: 2, systemQty: 0, rate: 450, givenRate: 450, value: 900 }],
    });
    // Its reason is kept by the Reasons master's id (audit 2026-11-23): read back as its code and its words
    expect(adj).toMatchObject({ reasonCode: 'damaged', reasonLabel: 'Damaged' });
    const [kept] = (await owner.query(`select r.kind, r.code from stock_adjustments a join reasons r on r.id = a.reason_id where a.id = $1`, [adj.id])).rows;
    expect(kept).toEqual({ kind: 'stock_adjustment', code: 'DAMAGED' });
    const submitted = await submit(adj.id);
    expect(submitted).toMatchObject({ status: 'pending_approval', submittedValue: 3300 });
    // The approver sees it in the inbox; someone without the right can't decide it; it isn't posted before approval
    const inbox = await s.inT(async (ctx) => app.get(WorkflowService).inbox(ctx, await s.who('vikram')), 'vikram');
    expect(inbox).toMatchObject([{ docType: 'ADJ', number: adj.number, amount: 3300, step: 'Approve' }]);
    expect(await refusal(decide(adj.id, 'approve', 'asha'))).toBe(`You do not have the right to decide "Approve" on ${adj.number} for this company / plant (stockAdjustment_approve)`);
    expect(await refusal(postAdj(adj.id))).toBe(`${adj.number} is pending approval: only an approved Stock Reconciliation is posted`);
    expect((await decide(adj.id, 'approve')).status).toBe('approved');
    expect(await lot(s.t.paper, 'OPEN-P1')).toBe(2500);
    // Posted by someone with the post right only
    expect(await refusal(postAdj(adj.id, 'kiran'))).toBe(`You do not have the right to post ${adj.number} for this company / plant (stockAdjustment_post)`);
    const { adjustment, materialDocument } = await postAdj(adj.id);
    expect(materialDocument.movements.map((m) => [m.movementType, m.quantity, m.value])).toEqual([['adjustment_out', -600, -2400], ['adjustment_in', 2, 900]]);
    expect(adjustment).toMatchObject({
      status: 'posted', postedValue: 3300, postingDocId: materialDocument.id,
      lines: [{ value: 2400, posted: { value: -2400, lotBefore: 2500, lotAfter: 1900 } }, { value: 900, posted: { value: 900, lotBefore: 0, lotAfter: 2 } }],
    });
    expect(await refusal(postAdj(adj.id))).toBe(`${adj.number} is posted: only an approved Stock Reconciliation is posted`);
    const flow = await s.inT((ctx) => app.get(DocumentService).flow(ctx, adj.id));
    expect(flow.map((f) => [f.docType, f.relation, f.depth])).toEqual([['MATDOC', 'posted_as', 1]]);
    // Count differences come only from an approved adjustment
    expect(await refusal(post({ lines: [{ movementType: 'adjustment_in', itemId: s.t.paper, storageLocationId: s.t.store, batch: 'OPEN-P1', quantity: 10 }] }))).toBe('Line 1: a stock reconciliation (more) is posted from its document, not directly');
    expect(await refusal(post({ lines: [{ movementType: 'adjustment_out', itemId: s.t.paper, storageLocationId: s.t.store, batch: 'OPEN-P1', quantity: 10 }] }))).toBe('Line 1: a stock reconciliation (less) is posted from its document, not directly');
    expect(await s.inT((ctx) => ledger().reconcile(ctx))).toEqual([]);
  });

  test('deciding your own adjustment needs stockAdjustment_approve_own (a role right); a rejection needs its reason and sends it back to be edited and submitted again; while waiting it is neither edited nor cancelled', async () => {
    await opening(s.t.paper, 100, 4, 'OPEN-P1');
    const mine = await create({ adjustmentType: 'correction', reasonCode: 'found', lines: [paperLine(10)] }, 'dev');
    await submit(mine.id, 'dev');
    expect(await refusal(decide(mine.id, 'approve', 'dev'))).toBe(`${mine.number} is your own: deciding it needs the right stockAdjustment_approve_own`);
    const priyas = await create({ adjustmentType: 'correction', reasonCode: 'found', lines: [paperLine(5)] }, 'priya');
    await submit(priyas.id, 'priya');
    expect((await decide(priyas.id, 'approve', 'priya')).status).toBe('approved');

    expect(await refusal(update(mine.id, { remarks: 'recounted' }, 'dev'))).toBe(`${mine.number} is waiting for approval: to change it, the approver rejects it`);
    expect(await refusal(cancel(mine.id, 'not needed now', 'dev'))).toBe(`${mine.number} is waiting for approval: the approver rejects it first`);
    expect(await refusal(decide(mine.id, 'reject'))).toBe('A reason is required to reject');
    expect((await decide(mine.id, 'reject', 'vikram', 'count the shelf again first')).status).toBe('rejected');
    const edited = await update(mine.id, { lines: [paperLine(8)] }, 'dev');
    expect(edited.lines.map((l) => [l.quantity, l.value])).toEqual([[8, 32]]);
    expect((await submit(mine.id, 'dev')).status).toBe('pending_approval');
    const history = await s.inT((ctx) => app.get(WorkflowService).history(ctx, mine.id));
    expect(history.map((h) => [h.status, h.decisions.map((d) => [d.decision, d.comment])])).toEqual([['pending', []], ['rejected', [['reject', 'count the shelf again first']]]]);
  });

  test('the type gives the signs; stock found in an empty lot needs its rate, in a lot with stock it comes in at the lot\'s average; units; the posting date: not in the future, not in a closed period, back-dated it posts on that date', async () => {
    // Increases and decreases are Stock Entries now (0232); Opening Stock only adds
    expect(await refusal(create({ adjustmentType: 'increase', lines: [paperLine(5)] }))).toBe('Stock is added by a Stock Entry of type Material Receipt now (Inventory › Stock Entry); a Stock Reconciliation sets what a lot holds');
    expect(await refusal(create({ adjustmentType: 'write_off', lines: [paperLine(-5)] }))).toBe('Stock is taken out by a Stock Entry of type Material Issue now (Inventory › Stock Entry); a Stock Reconciliation sets what a lot holds');
    expect(await refusal(create({ adjustmentType: 'opening', lines: [paperLine(-5, { rate: 4 })] }))).toBe('An opening stock reconciliation can only add stock: Art Card - 300 GSM - ITC (-5). Use the purpose Stock Reconciliation to add on some lines and remove on others.');
    expect(await refusal(create({ adjustmentType: 'audit', lines: [paperLine(5)] }))).toBe('A stock count\'s Stock Reconciliation is made by its stock count, not by hand');
    expect(await refusal(create({ reasonCode: undefined, lines: [paperLine(5)] }))).toMatch(/^Why is the stock adjusted\?/);
    expect(await refusal(create({ lines: [paperLine(0)] }))).toBe('Line 1: give the qty the lot holds (or the quantity found more, above 0, or less, below 0)');
    expect(await refusal(create({ lines: [paperLine(5, { rate: 4 }), paperLine(-2)] }))).toBe('Line 2 repeats line 1 (the same stock): change the quantity there instead');
    expect(await refusal(create({ lines: [{ itemId: s.t.ink, storageLocationId: s.t.store, batch: 'C-1', quantity: 2 }] }))).toBe('Line 1: Main store, batch C-1 has no Process Cyan to take a rate from: give the valuation rate of the stock found');
    // A line's location is the adjustment's plant's (here without the plant check of the user's rights)
    expect(await refusal(s.inT((ctx) => adjustments().create(ctx, { plantId: s.t.vapi, reasonCode: 'found', lines: [{ itemId: s.t.ink, storageLocationId: s.t.store, quantity: 2, rate: 450 }] })))).toBe('Line 1: Main store is not at the reconciliation\'s plant');
    expect(await refusal(create({ postingDate: '2999-01-01', lines: [paperLine(5, { rate: 4 })] }))).toBe("Stock can't be posted on a future date (2999-01-01)");
    // Frozen stock (Stock Settings: Freeze Stocks Older Than 62 days by default)
    const old = localToday('UTC', new Date(Date.parse(`${localToday('Asia/Kolkata')}T00:00:00Z`) - 62 * 864e5));
    expect(await refusal(create({ postingDate: old, lines: [paperLine(5, { rate: 4 })] }))).toBe(`Stock transactions 62 days old or older are frozen (Freeze Stocks Older Than 62 days). Only a user with the right to edit frozen stock (stock_frozen_edit) may post on ${old}`);

    await opening(s.t.paper, 100, 4, 'OPEN-P1', inDays(-3));
    // 1 Ream found = 500 Sheets at the lot's own 4 a sheet (a rate typed for a lot with stock is not used)
    const found = await approved({ adjustmentType: 'correction', reasonCode: 'found', postingDate: inDays(-2), lines: [paperLine(1, { uom: 'Ream', rate: 9999 })] });
    expect(found.lines[0]).toMatchObject({ quantity: 500, entryQuantity: 1, entryUom: 'Ream', systemQty: 100, rate: 4, value: 2000 });
    const { materialDocument } = await postAdj(found.id);
    expect(materialDocument).toMatchObject({ postingDate: inDays(-2), movements: [{ movementType: 'adjustment_in', quantity: 500, value: 2000, entryQuantity: 1, entryUom: 'Ream' }] });
  });

  test('a back-dated adjustment keeps the lot as it stood on its date (STOCK-24): stock moved after that date is not its before and after', async () => {
    await opening(s.t.paper, 100, 4, 'OPEN-P1', inDays(-3));
    const found = await approved({ adjustmentType: 'correction', reasonCode: 'found', postingDate: inDays(-2), lines: [paperLine(5)] });
    // Used today, before the adjustment is posted
    await post({ lines: [{ movementType: 'issue', itemId: s.t.paper, storageLocationId: s.t.store, batch: 'OPEN-P1', quantity: 30 }] });
    const { adjustment } = await postAdj(found.id);
    expect(adjustment.lines[0].posted).toMatchObject({ lotBefore: 100, lotAfter: 105 });
    expect(await lot(s.t.paper, 'OPEN-P1')).toBe(75);
  });
});

describe('what a decrease may take', () => {
  test('stock really gone leaves even when a job holds it (owner 2026-11-26: water damage must be recorded); the job then holds what is left; never below zero', async () => {
    await opening(s.t.paper, 2500, 4, 'OPEN-P1');
    await opening(s.t.ink, 5, 450, 'C-1');
    await jobMr(2000);
    const damaged = await approved({ adjustmentType: 'correction', lines: [paperLine(-600)] });
    await postAdj(damaged.id);
    expect([(await get(damaged.id)).status, await lot(s.t.paper, 'OPEN-P1')]).toEqual(['posted', 1900]);
    // The job's hold is what is left: 1,900 of the 2,000 it asks (short 100)
    const a = await s.inT((ctx) => app.get(ReservationService).allocation(ctx, s.t.paper, s.t.ahd));
    expect([[...a.reserved.values()].reduce((x, y) => x + y, 0), a.free]).toEqual([1900, 0]);
    const freeGone = await approved({ adjustmentType: 'correction', lines: [paperLine(-400)] });
    await postAdj(freeGone.id);
    expect(await lot(s.t.paper, 'OPEN-P1')).toBe(1500);
    const tooMuch = await approved({ adjustmentType: 'correction', reasonCode: 'lost', lines: [{ itemId: s.t.ink, storageLocationId: s.t.store, batch: 'C-1', quantity: -6 }] });
    expect(await refusal(postAdj(tooMuch.id))).toBe('Not enough stock of Process Cyan in Main store, batch C-1: 5 Kg there, 6 needed');
  });

  test('goods a purchase return holds in quarantine are never adjusted away; what it does not hold may be', async () => {
    const { po: p } = await s.sentPo('local');
    const grns = app.get(GrnService);
    const grn = await s.inT(async (ctx) => grns.create(ctx, { poId: p.id, storageLocationId: s.t.store, lines: p.lines.map((l) => ({ poLineId: l.id, quantity: l.quantity })) }, await s.who('sunil')), 'sunil');
    await s.inT(async (ctx) => grns.sendToQc(ctx, grn.id, await s.who('sunil')), 'sunil');
    const { purchaseReturnId } = await s.inT(async (ctx) => grns.recordQc(ctx, await s.who('qadir'), grn.id, { lines: [{ lineId: grn.lines[0].id, accepted: 2700, rejected: 300, reason: 'physical_damage' }, { lineId: grn.lines[1].id, accepted: 5 }] }), 'qadir');
    const batch = `QC-${grn.number}`;
    // 20 more sheets found in the same quarantine lot (not the return's)
    const extra = await approved({ adjustmentType: 'correction', reasonCode: 'found', lines: [{ itemId: s.t.paper, storageLocationId: s.t.qc, batch, stockType: 'blocked', quantity: 20 }] });
    await postAdj(extra.id);
    const pr = await s.inT((ctx) => app.get(DocumentService).get(ctx, purchaseReturnId as string));
    const away = await approved({ adjustmentType: 'correction', lines: [{ itemId: s.t.paper, storageLocationId: s.t.qc, batch, stockType: 'blocked', quantity: -300 }] });
    expect(await refusal(postAdj(away.id))).toBe(`Line 1: 300 Sheets of Art Card - 300 GSM - ITC in QC area, batch ${batch} are held by ${pr.number} (returned to the supplier, kept, retested or scrapped there): only 20 Sheets can be adjusted`);
    const free = await approved({ adjustmentType: 'correction', lines: [{ itemId: s.t.paper, storageLocationId: s.t.qc, batch, stockType: 'blocked', quantity: -20 }] });
    await postAdj(free.id);
    expect(await lot(s.t.paper, batch, s.t.qc, 'blocked')).toBe(300);
  });
});

describe('cancel', () => {
  test('a posted one by reversing its posting (needs stockAdjustment_post); refused when what it added was used since or is now reserved; a draft, rejected or approved one as it is; always with a reason', async () => {
    await opening(s.t.paper, 100, 4, 'OPEN-P1');
    const added = await approved({ adjustmentType: 'correction', reasonCode: 'found', lines: [paperLine(50)] });
    await postAdj(added.id);
    expect(await refusal(cancel(added.id, 'counted twice', 'kiran'))).toBe(`You do not have the right to cancel ${added.number}: it is posted, and cancelling reverses its stock movements for this company / plant (stockAdjustment_post)`);
    expect(await refusal(cancel(added.id, 'no'))).toBe(`Give the reason for cancelling ${added.number} (at least 5 characters)`);
    // All 150 issued: what it added is gone
    await post({ lines: [{ movementType: 'issue', itemId: s.t.paper, storageLocationId: s.t.store, batch: 'OPEN-P1', quantity: 150 }] });
    expect(await refusal(cancel(added.id, 'counted twice'))).toBe(`${added.number} can't be cancelled: Not enough stock of Art Card - 300 GSM - ITC in Main store, batch OPEN-P1: 0 Sheets there, 50 needed. The stock it added was already issued or used`);
    // Back in stock but held by an MR: still refused, naming it
    await opening(s.t.paper, 60, 4, 'OPEN-P1');
    const mr = await jobMr(60);
    expect(await refusal(cancel(added.id, 'counted twice'))).toBe(`${added.number} can't be cancelled: Only 0 Sheets of Art Card - 300 GSM - ITC can be taken here: 60 Sheets are reserved for ${mr.number}`);
    await s.inT((ctx) => app.get(MrService).cancel(ctx, mr.id, 'job dropped by the client'), 'ravi');
    const cancelled = await cancel(added.id, 'counted twice');
    expect(cancelled).toMatchObject({ status: 'cancelled', reversalDocId: expect.any(String) });
    expect(await lot(s.t.paper, 'OPEN-P1')).toBe(10);
    expect(await refusal(postAdj(added.id))).toBe(`${added.number} is cancelled: only an approved Stock Reconciliation is posted`);
    // Before posting nothing moves
    const draft = await create({ adjustmentType: 'correction', reasonCode: 'found', lines: [paperLine(5)] });
    expect(await cancel(draft.id, 'entered by mistake')).toMatchObject({ status: 'cancelled' });
    const ready = await approved({ adjustmentType: 'correction', reasonCode: 'found', lines: [paperLine(5)] });
    expect(await cancel(ready.id, 'found it was counted already')).toMatchObject({ status: 'cancelled', reversalDocId: null });
    expect(await lot(s.t.paper, 'OPEN-P1')).toBe(10);
  });
});

describe('through the API', () => {
  test('create, submit, approve, post with the answers the screens read; rights by plant', async () => {
    await opening(s.t.paper, 100, 4, 'OPEN-P1');
    const call = (path: string, by: string, body: object = {}) => http().post(`/admin/stock-adjustments${path}`).set('Authorization', `Bearer ${s.t.users[by].token}`).send(body);
    const made = await call('', 'asha', { plantId: s.t.ahd, adjustmentType: 'correction', reasonCode: 'found', lines: [paperLine(10)] });
    expect(made.body).toMatchObject({ status: true, message: 'Stock adjustment saved as draft', data: { status: 'draft', approvals: [] } });
    const id = made.body.data.id;
    expect((await call(`/${id}/submit`, 'asha')).body).toMatchObject({ message: 'Stock adjustment submitted for approval', data: { status: 'pending_approval', submittedValue: 40 } });
    expect((await call(`/${id}/approve`, 'vikram')).body).toMatchObject({ message: 'Decision saved', data: { status: 'approved', approvals: [{ status: 'approved', decisions: [{ decision: 'approve' }] }] } });
    const posted = await call(`/${id}/post`, 'asha');
    expect(posted.body).toMatchObject({ message: 'Stock adjustment posted', data: { status: 'posted', materialDocument: { movements: [{ movementType: 'adjustment_in', quantity: 10 }] } } });
    // Vapi is not Asha's plant
    const vapi = await call('', 'asha', { plantId: s.t.vapi, adjustmentType: 'correction', reasonCode: 'found', lines: [paperLine(10)] });
    expect([vapi.status, vapi.body.message]).toEqual([403, 'You do not have the right to adjust stock for this company / plant (stockAdjustment_create)']);
    const read = await http().get(`/admin/stock-adjustments/${id}`).set('Authorization', `Bearer ${s.t.users.ravi.token}`);
    expect([read.status, read.body.message]).toEqual([403, 'You do not have the right to do this (stockAdjustment_read)']);
  });

  test('the item box offers the whole item master, also what never was in stock, and says the size', async () => {
    const made = (await owner.query(`insert into items (tenant_id, code, name, item_type, stock_uom, attributes)
      values ($1, 'NEVER-1', 'FBB - 350 GSM', 'paper', 'Sheets', '{"widthIn": 23, "lengthIn": 15, "mill": "IPT"}') returning id`, [s.t.tenantId])).rows[0];
    const ask = async (search: string) => (await http().get('/compat/admin/inventory/stock/all-items').query({ search }).set('Authorization', `Bearer ${s.t.users.asha.token}`)).body.data;
    for (const words of ['350 23x15', 'never-1', 'ipt fbb 23 x 15']) {
      expect(await ask(words), words).toEqual([expect.objectContaining({ code: 'NEVER-1', said: 'FBB - 350 GSM - 23 × 15 in - IPT' })]);
    }
    expect(await ask('350 40x60')).toEqual([]);
    expect(made.id).toBeTruthy();
  });
});
