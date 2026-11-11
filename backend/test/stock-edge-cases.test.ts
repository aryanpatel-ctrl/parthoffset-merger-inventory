/**
 * The cases found reading MR to stock (2026-11-05), each proven before its fix: a job's replacement after a debit note,
 * an issue in the MR line's own unit, a count on goods all rejected, closing short what a return still owes, an amended
 * GRN keeping its count, a draft slip cancelled with no reason, and floor items off the Waiting to buy list.
 */
import type { INestApplication } from '@nestjs/common';
import { Pool } from 'pg';
import { afterAll, beforeAll, beforeEach, describe, expect, inject, test } from 'vitest';
import { GrnService, QcInput } from '../src/modules/receiving/grn.service';
import { ItemsService } from '../src/modules/masters/items.service';
import { MaterialIssueService } from '../src/modules/stock/material-issue.service';
import { MrService } from '../src/modules/stock/mr.service';
import { PoService } from '../src/modules/purchasing/po.service';
import { PurchaseReturnService } from '../src/modules/receiving/purchase-return.service';
import { PurchasingListsService } from '../src/modules/purchasing/purchasing-lists.service';
import { ReservationService } from '../src/modules/stock/reservation.service';
import { StockLedgerService } from '../src/modules/stock/stock-ledger.service';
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

const grns = () => app.get(GrnService);
const returns = () => app.get(PurchaseReturnService);
const mrs = () => app.get(MrService);
const ledger = () => app.get(StockLedgerService);
const call = (method: 'get' | 'post' | 'put', path: string, who: string, body?: unknown) => {
  const req = http()[method](`/compat/admin/inventory${path}`).set('Authorization', `Bearer ${s.t.users[who].token}`);
  return body === undefined ? req : req.send(body as object);
};
const stock = (itemId: string, quantity: number, batch: string, uom = 'Sheets') => s.inT(async (ctx) => ledger().post(ctx, { lines: [{ movementType: 'opening', itemId, storageLocationId: s.t.store, batch, stockType: 'unrestricted', quantity, uom, rate: 9 }] } as never));
const balances = (itemId: string) => s.inT(async (ctx) => (await ledger().balances(ctx, { itemId })).map((b) => [b.stockType, b.quantity]));
const receive = async (poId: string, lines: { poLineId: string; quantity: number; countedQuantity?: number }[], result: (l: { id: string }[]) => QcInput['lines']) => {
  const grn = await s.inT(async (ctx) => grns().create(ctx, { poId, storageLocationId: s.t.store, lines }, await s.who('sunil')), 'sunil');
  await s.inT(async (ctx) => grns().sendToQc(ctx, grn.id, await s.who('sunil')), 'sunil');
  return s.inT(async (ctx) => grns().recordQc(ctx, await s.who('qadir'), grn.id, { lines: result(grn.lines) }), 'qadir');
};
const decide = (id: string, decision: string) => s.inT(async (ctx) => returns().decide(ctx, await s.who('mohan'), id, { decision, ...(decision === 'replacement' ? { promisedDate: inDays(5) } : {}) }), 'mohan');
const send = (id: string) => s.inT(async (ctx) => returns().send(ctx, await s.who('mohan'), id, { via: 'manual' }), 'mohan');
const closeShort = (poId: string, lineId: string, quantity: number) => s.inT((ctx) => app.get(PoService).shortClose(ctx, poId, { lines: [{ lineId, quantity }], reason: 'supplier stopped this grade' }));

describe('a job whose goods were settled by debit note', () => {
  test('the replacement MR holds stock for the job: the job counts the original line and the replacement together', async () => {
    const { mr, po } = await s.sentPo('local');
    const done = await receive(po.id, po.lines.map((l) => ({ poLineId: l.id, quantity: l.quantity })), ([paper, ink]) => [{ lineId: paper.id, rejected: 300, reason: 'gsm_not_matching' }, { lineId: ink.id, accepted: 5 }]);
    await send(done.purchaseReturnId as string);
    await decide(done.purchaseReturnId as string, 'debit_note');
    const jobMrs = await s.inT((ctx) => mrs().ofJob(ctx, mr.jobDocId as string));
    const reorder = jobMrs.find((m) => m.mrType === 'reorder') as (typeof jobMrs)[number];
    expect(reorder.status).toBe('pending_approval');
    await s.inT(async (ctx) => mrs().review(ctx, await s.who('meena'), reorder.id, reorder.lines.map((l) => ({ lineId: l.id, decision: 'approve' as const }))), 'meena');
    await stock(s.t.paper, 300, 'REPL-1');
    const a = await s.inT((ctx) => app.get(ReservationService).allocation(ctx, s.t.paper, s.t.ahd));
    const held = (await s.inT((ctx) => mrs().ofJob(ctx, mr.jobDocId as string))).flatMap((m) => m.lines).filter((l) => l.itemId === s.t.paper).reduce((t, l) => t + (a.reserved.get(l.id) ?? 0), 0);
    expect(a.onHand).toBe(3000);
    expect(held).toBe(3000);
    expect(a.free).toBe(0);

    // The job takes it on its replacement MR; another job's line could not
    const other = await s.approvedMr();
    expect((await s.inT((ctx) => app.get(ReservationService).allocation(ctx, s.t.paper, s.t.ahd))).reserved.get(other.lines[0].id) ?? 0).toBe(0);
    const line = reorder.lines[0];
    const slip = await s.inT(async (ctx) => app.get(MaterialIssueService).create(ctx, { mrId: reorder.id, issuedTo: s.t.users.ravi.id, lines: [{ mrLineId: line.id, quantity: 300 }] }, await s.who('ravi')), 'ravi');
    expect((await s.inT(async (ctx) => app.get(MaterialIssueService).issue(ctx, slip.id, await s.who('ravi')), 'ravi')).status).toBe('issued');
    expect((await s.inT((ctx) => mrs().figures(ctx, reorder.id)))[0].figures.stillToIssue).toBe(0);
    expect(await s.inT((ctx) => ledger().reconcile(ctx))).toEqual([]);
  });
});

describe('Material Issue in the MR line\'s own unit', () => {
  test('5 Ream on the slip is 2500 Sheets, and stays that when the draft is saved again in the slip\'s own unit', async () => {
    await stock(s.t.paper, 3000, 'R1');
    const mr = await s.inT(async (ctx) => mrs().create(ctx, { mrType: 'supplementary', purposeCategory: 'wastage', purpose: 'spoiled at the press', plantId: s.t.ahd, jobDocId: (await s.approvedMr()).jobDocId, lines: [{ itemId: s.t.paper, quantity: 6, uom: 'Ream' }] } as never, await s.who('ravi')), 'ravi');
    await s.inT((ctx) => mrs().submit(ctx, mr.id), 'ravi');
    await s.inT(async (ctx) => mrs().review(ctx, await s.who('meena'), mr.id, mr.lines.map((l) => ({ lineId: l.id, decision: 'approve' as const }))), 'meena');
    const made = await call('post', '/material-issue', 'ravi', { materialRequisition: mr.id.replace(/-/g, '').slice(0, 24), issuedTo: s.t.users.ravi.id, items: [{ mrItemIndex: 0, issuedQty: 5, unit: 'Ream' }] });
    expect([made.status, made.body.message]).toEqual([201, expect.anything()]);
    expect(made.body.data.items[0]).toMatchObject({ issuedQty: 2500, unit: 'Sheets' });
    const again = await call('put', `/material-issue/${made.body.data._id}`, 'ravi', { items: [{ mrItemIndex: 0, issuedQty: 2500, unit: 'Sheets' }] });
    expect(again.body.data.items[0]).toMatchObject({ issuedQty: 2500, unit: 'Sheets' });
    // The form's From: the places the line can be taken from, and a place picked on the line (a draft says where)
    const places = await call('get', `/material-issue/places?materialRequisition=${mr.id.replace(/-/g, '').slice(0, 24)}`, 'ravi');
    expect(places.body.data).toEqual([expect.objectContaining({ mrItemIndex: 0, unit: 'Sheets', issueLocation: null, places: [expect.objectContaining({ name: 'Main store', quantity: 3000, isIssueLocation: false })] })]);
    const store = places.body.data[0].places[0]._id;
    const picked = await call('put', `/material-issue/${made.body.data._id}`, 'ravi', { items: [{ mrItemIndex: 0, issuedQty: 2500, unit: 'Sheets', fromLocation: store }] });
    expect(picked.body.data.items[0]).toMatchObject({ askedLocation: store, locationName: 'Main store', plannedShort: 0, plannedFrom: [expect.objectContaining({ locationName: 'Main store', batchNumber: 'R1', quantity: 2500 })] });
  });

  test('a draft slip is cancelled with no reason, as its dialog says; an issued one still needs the reason', async () => {
    await stock(s.t.paper, 3000, 'R2');
    const mr = await s.approvedMr();
    const slip = () => s.inT(async (ctx) => app.get(MaterialIssueService).create(ctx, { mrId: mr.id, issuedTo: s.t.users.ravi.id, lines: [{ mrLineId: mr.lines[0].id, quantity: 100 }] }, await s.who('ravi')), 'ravi');
    const draft = await slip();
    expect((await s.inT(async (ctx) => app.get(MaterialIssueService).cancel(ctx, draft.id, '', await s.who('ravi')), 'ravi')).status).toBe('cancelled');
    const out = await slip();
    await s.inT(async (ctx) => app.get(MaterialIssueService).issue(ctx, out.id, await s.who('ravi')), 'ravi');
    expect(await refusal(s.inT(async (ctx) => app.get(MaterialIssueService).cancel(ctx, out.id, '', await s.who('ravi')), 'ravi'))).toBe('Give the reason for cancelling (at least 5 characters)');
  });
});

describe('sheets counted on a delivery bought by weight', () => {
  test('all of it rejected: a count above the weight puts nothing in usable stock; the books still agree', async () => {
    const { po } = await s.sentPo('mumbai');
    await receive(po.id, [{ poLineId: po.lines[0].id, quantity: 6, countedQuantity: 3100 }], ([l]) => [{ lineId: l.id, rejected: 3000, reason: 'wrong_shade' }]);
    expect(await balances(s.t.paper)).toEqual([['blocked', 3000]]);
    expect(await s.inT((ctx) => ledger().reconcile(ctx))).toEqual([]);
  });

  test('a cancelled GRN amended keeps the sheets counted', async () => {
    const { po } = await s.sentPo('mumbai');
    const grn = await s.inT(async (ctx) => grns().create(ctx, { poId: po.id, storageLocationId: s.t.store, lines: [{ poLineId: po.lines[0].id, quantity: 6, countedQuantity: 3100 }] }, await s.who('sunil')), 'sunil');
    await s.inT(async (ctx) => grns().cancel(ctx, grn.id, 'wrong challan typed', await s.who('sunil')), 'sunil');
    const made = await s.inT(async (ctx) => grns().amend(ctx, grn.id, await s.who('sunil')), 'sunil');
    expect(made.lines[0].countedStock).toBe(3100);
  });
});

describe('closing a PO short while a return still owes goods', () => {
  test('what a return waits for stays open; the rest closes; a debit note can still be raised', async () => {
    const { po } = await s.sentPo('local');
    const [paper, ink] = po.lines;
    const done = await receive(po.id, [{ poLineId: paper.id, quantity: 2000 }, { poLineId: ink.id, quantity: 5 }], ([p, i]) => [{ lineId: p.id, rejected: 300, reason: 'gsm_not_matching' }, { lineId: i.id, accepted: 5 }]);
    const prId = done.purchaseReturnId as string;
    const pr = await s.inT((ctx) => returns().get(ctx, prId));
    await send(prId);
    await decide(prId, 'replacement');
    // Open on the line: 3000 − 1700 = 1300, of which 300 is the replacement the return waits for
    expect(await refusal(closeShort(po.id, paper.id, 1100))).toBe(`"${paper.itemName}": only 1000 Sheets can be closed short (1300 Sheets open, 300 Sheets waiting on ${pr.number}).`);
    expect((await closeShort(po.id, paper.id, 1000)).lines[0].closedShortStock).toBe(1000);
    expect((await s.inT((ctx) => returns().get(ctx, prId))).lines[0].owed).toBe(300);

    // Not stuck: the late replacement can still turn into a debit note, which closes the 300
    const switched = await s.inT(async (ctx) => returns().switchToDebitNote(ctx, await s.who('mohan'), prId, { decision: 'debit_note', reason: 'supplier cannot replace it' }), 'mohan');
    expect(switched.purchaseReturn).toMatchObject({ status: 'debit_note_raised', lines: [{ debited: 300, owed: 0 }] });
    expect((await s.inT((ctx) => app.get(PoService).get(ctx, po.id))).lines[0]).toMatchObject({ closedShortStock: 1300, status: 'closed_short' });
  });

  test('a return not decided yet holds its quantity too', async () => {
    const { po } = await s.sentPo('local');
    const [paper, ink] = po.lines;
    const done = await receive(po.id, [{ poLineId: paper.id, quantity: 3000 }, { poLineId: ink.id, quantity: 5 }], ([p, i]) => [{ lineId: p.id, rejected: 300, reason: 'gsm_not_matching' }, { lineId: i.id, accepted: 5 }]);
    const pr = await s.inT((ctx) => returns().get(ctx, done.purchaseReturnId as string));
    expect(await refusal(closeShort(po.id, paper.id, 300))).toBe(`"${paper.itemName}": only 0 Sheets can be closed short (300 Sheets open, 300 Sheets waiting on ${pr.number}).`);
  });
});

describe('Waiting to buy', () => {
  test('a floor item sent for RFQ before it was marked floor is not on the list: the Buying List has it', async () => {
    const mr = await s.approvedMr();
    await s.inT((ctx) => app.get(ItemsService).update(ctx, s.t.ink, { stockSection: 'floor' }));
    const rows = (await s.inT((ctx) => app.get(PurchasingListsService).waitingToBuy(ctx, { mrId: mr.id }, 'all' as never, { page: 1, limit: 50, offset: 0 } as never))).data as { itemId: string }[];
    expect(rows.map((r) => r.itemId)).toEqual([s.t.paper]);
  });
});
