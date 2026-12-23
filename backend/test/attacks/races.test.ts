/**
 * Races (the current app's break/*\/concurrency attacks, on the platform): two people, or a double click, doing the
 * same thing at the same moment. Whatever the order, one wins, the other is told, and the stock is never negative:
 *   C1 two transfers of one lot submitted at once, together more than the lot
 *   C2 one transfer submitted twice at once (a double click): posted once
 *   C3 two issue slips of one MR issued at once, together more than the stock
 *   C4 one issue slip issued twice at once: issued once
 *   C5 fifteen MRs created and submitted at once: fifteen numbers, none twice, none skipped
 *   C6 the same MR review sent twice at once: one decision recorded
 */
import type { INestApplication } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { Pool } from 'pg';
import { afterAll, beforeAll, beforeEach, describe, expect, inject, test } from 'vitest';
import { DocumentService } from '../../src/core/documents/documents.service';
import { OrgService } from '../../src/core/org/org.service';
import { MaterialIssueService } from '../../src/modules/stock/material-issue.service';
import { MrService } from '../../src/modules/stock/mr.service';
import { StockLedgerService } from '../../src/modules/stock/stock-ledger.service';
import { StockTransferService } from '../../src/modules/stock/stock-transfer.service';
import { buyingSetup, registerTestJob } from '../fixtures/purchasing';
import { startApp } from '../helpers';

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

const ledger = () => app.get(StockLedgerService);
const opening = (batch: string, quantity: number, rate = 10) => s.inT(async (ctx) => ledger().post(ctx, {
  lines: [{ movementType: 'opening', itemId: s.t.paper, storageLocationId: s.t.store, batch, quantity, rate }], reason: 'opening',
}, { actor: await s.who('ravi') }), 'ravi');
/** Every paper lot with stock, and the lowest quantity of any (never below 0) */
const lots = () => s.inT(async (ctx) => (await ledger().balances(ctx, { itemId: s.t.paper })).map((b) => ({ at: b.location, batch: b.batch, type: b.stockType, qty: b.quantity })));
const total = async () => (await lots()).reduce((n, l) => n + l.qty, 0);
const lowest = async () => Math.min(0, ...(await lots()).map((l) => l.qty));
const press = () => s.inT((ctx) => app.get(OrgService).createStorageLocation(ctx, { plantId: s.t.ahd, code: 'PRESS', name: 'Press side', kind: 'store' }));
const won = (r: PromiseSettledResult<unknown>[]) => r.filter((x) => x.status === 'fulfilled').length;
const told = (r: PromiseSettledResult<unknown>[]) => r.filter((x) => x.status === 'rejected').map((x) => String((x as PromiseRejectedResult).reason?.message ?? x));

describe('stock transfers at once', () => {
  test('C1 two transfers of one lot submitted at once, together more than the lot: one moves, the other is told; the lot never goes below 0', async () => {
    await opening('K1', 600);
    const to = await press();
    const transfers = app.get(StockTransferService);
    const draft = () => s.inT(async (ctx) => transfers.create(ctx, { purpose: 'transfer', toLocationId: to.id, lines: [{ itemId: s.t.paper, storageLocationId: s.t.store, batch: 'K1', quantity: 400 }] }, await s.who('ravi')), 'ravi');
    const [a, b] = [await draft(), await draft()];
    const both = await Promise.allSettled([a, b].map((t) => s.inT(async (ctx) => transfers.submit(ctx, t.id, await s.who('ravi')), 'ravi')));
    expect(won(both)).toBe(1);
    expect(told(both)).toEqual(['Not enough stock of Art Card - 300 GSM - ITC in Main store, batch K1: 200 Sheets there, 400 needed']);
    expect(await lowest()).toBe(0);
    expect(await total()).toBe(600);
    expect((await lots()).filter((l) => l.qty > 0).map((l) => [l.at, l.qty]).sort()).toEqual([['Main store', 200], ['Press side', 400]]);
  });

  test('C2 one transfer submitted twice at once (a double click): moved once', async () => {
    await opening('K1', 600);
    const to = await press();
    const transfers = app.get(StockTransferService);
    const t = await s.inT(async (ctx) => transfers.create(ctx, { purpose: 'transfer', toLocationId: to.id, lines: [{ itemId: s.t.paper, storageLocationId: s.t.store, batch: 'K1', quantity: 100 }] }, await s.who('ravi')), 'ravi');
    const both = await Promise.allSettled([1, 2].map(() => s.inT(async (ctx) => transfers.submit(ctx, t.id, await s.who('ravi')), 'ravi')));
    expect(won(both)).toBe(1);
    expect((await lots()).filter((l) => l.qty > 0).map((l) => [l.at, l.qty]).sort()).toEqual([['Main store', 500], ['Press side', 100]]);
  });
});

describe('material issues at once', () => {
  const approved = async () => { const mr = await s.approvedMr(); return s.inT((ctx) => app.get(MrService).get(ctx, mr.id)); };

  test('C3 two issue slips of one MR issued at once, together more than the stock: one issues, the other is told; never below 0, the MR counts only what left', async () => {
    await opening('K1', 1000);
    const mr = await approved();
    const issues = app.get(MaterialIssueService);
    const slip = () => s.inT(async (ctx) => issues.create(ctx, { mrId: mr.id, issuedTo: s.t.users.ravi.id, lines: [{ mrLineId: mr.lines[0].id, quantity: 800 }] }, await s.who('ravi')), 'ravi');
    const [a, b] = [await slip(), await slip()];
    const both = await Promise.allSettled([a, b].map((x) => s.inT(async (ctx) => issues.issue(ctx, x.id, await s.who('ravi')), 'ravi')));
    expect(won(both)).toBe(1);
    expect(told(both)).toHaveLength(1);
    expect(await lowest()).toBe(0);
    expect(await total()).toBe(200);
    expect((await s.inT((ctx) => app.get(MrService).get(ctx, mr.id))).lines[0]).toMatchObject({ issuedQty: 800 });
  });

  test('C3b two issue slips of one MR line at once, together more than the line and well within the stock: only one issues', async () => {
    await opening('K1', 10000);
    const mr = await approved();
    const issues = app.get(MaterialIssueService);
    const slip = () => s.inT(async (ctx) => issues.create(ctx, { mrId: mr.id, issuedTo: s.t.users.ravi.id, lines: [{ mrLineId: mr.lines[0].id, quantity: 1800 }] }, await s.who('ravi')), 'ravi');
    const [a, b] = [await slip(), await slip()];
    const both = await Promise.allSettled([a, b].map((x) => s.inT(async (ctx) => issues.issue(ctx, x.id, await s.who('ravi')), 'ravi')));
    expect(won(both)).toBe(1);
    expect(told(both)).toHaveLength(1);
    expect(await total()).toBe(8200);
    expect((await s.inT((ctx) => app.get(MrService).get(ctx, mr.id))).lines[0]).toMatchObject({ issuedQty: 1800, stillToIssue: 1200 });
  });

  test('C3c a return cancelled after the line was issued again: refused, a line is never issued past what was approved', async () => {
    await opening('K1', 10000);
    const mr = await approved();
    const issues = app.get(MaterialIssueService);
    const who = () => s.who('ravi');
    const slip = async () => { const m = await s.inT(async (ctx) => issues.create(ctx, { mrId: mr.id, issuedTo: s.t.users.ravi.id, lines: [{ mrLineId: mr.lines[0].id, quantity: 3000 }] }, await who()), 'ravi'); return s.inT(async (ctx) => issues.issue(ctx, m.id, await who()), 'ravi'); };
    const a = await slip();
    await s.inT(async (ctx) => issues.recordReturn(ctx, a.id, { lines: [{ lineId: a.lines[0].id, quantity: 3000, reason: 'came back unused' }] }, await who()), 'ravi');
    await slip();
    await expect(s.inT(async (ctx) => issues.cancelReturn(ctx, a.id, 1, 'wrong return', await who()), 'ravi')).rejects.toThrow(/needs only 0 Sheets more/);
    expect((await s.inT((ctx) => app.get(MrService).get(ctx, mr.id))).lines[0]).toMatchObject({ issuedQty: 3000, stillToIssue: 0 });
    expect(await total()).toBe(7000);
  });

  test('C3d an MR cancelled while a slip is issuing to it, not yet saved: the cancel waits, sees the stock out and is refused', async () => {
    await opening('K1', 10000);
    const issues = app.get(MaterialIssueService);
    const mr = await approved();
    const made = await s.inT(async (ctx) => issues.create(ctx, { mrId: mr.id, issuedTo: s.t.users.ravi.id, lines: [{ mrLineId: mr.lines[0].id, quantity: 10 }] }, await s.who('ravi')), 'ravi');
    let finish = () => {};
    const held = new Promise<void>((r) => { finish = r; });
    let started = () => {};
    const issuing = new Promise<void>((r) => { started = r; });
    const issue = s.inT(async (ctx) => { await issues.issue(ctx, made.id, await s.who('ravi')); started(); await held; }, 'ravi');
    await issuing;
    const cancel = s.inT((ctx) => app.get(MrService).cancel(ctx, mr.id, 'not needed any more'), 'ravi');
    await new Promise((r) => { setTimeout(r, 300); });
    finish();
    const [done, refused] = await Promise.allSettled([issue, cancel]);
    expect(done.status).toBe('fulfilled');
    expect(refused.status).toBe('rejected');
    expect(await s.inT((ctx) => app.get(MrService).get(ctx, mr.id))).toMatchObject({ status: 'approved' });
  });

  test('C4 one issue slip issued twice at once: issued once', async () => {
    await opening('K1', 1000);
    const mr = await approved();
    const issues = app.get(MaterialIssueService);
    const x = await s.inT(async (ctx) => issues.create(ctx, { mrId: mr.id, issuedTo: s.t.users.ravi.id, lines: [{ mrLineId: mr.lines[0].id, quantity: 300 }] }, await s.who('ravi')), 'ravi');
    const both = await Promise.allSettled([1, 2].map(() => s.inT(async (ctx) => issues.issue(ctx, x.id, await s.who('ravi')), 'ravi')));
    expect(won(both)).toBe(1);
    expect(await total()).toBe(700);
    expect((await s.inT((ctx) => app.get(MrService).get(ctx, mr.id))).lines[0]).toMatchObject({ issuedQty: 300 });
  });
});

describe('MRs at once', () => {
  const newMr = async () => {
    const jobId = await s.inT(async (ctx) => { const id = randomUUID(); await app.get(DocumentService).register(ctx, { id, docType: 'TJOB', companyId: s.t.companyId, plantId: s.t.ahd }); return id; });
    return s.inT((ctx) => app.get(MrService).create(ctx, { mrType: 'job', plantId: s.t.ahd, jobDocId: jobId, lines: [{ itemId: s.t.paper, quantity: 100 }] }), 'ravi');
  };

  test('C5 fifteen MRs created and submitted at once: fifteen numbers, none twice, none skipped', async () => {
    const made = await Promise.all(Array.from({ length: 15 }, () => newMr()));
    await Promise.all(made.map((m) => s.inT((ctx) => app.get(MrService).submit(ctx, m.id), 'ravi')));
    const numbers = await Promise.all(made.map(async (m) => (await s.inT((ctx) => app.get(MrService).get(ctx, m.id))).number as string));
    expect(new Set(numbers).size).toBe(15);
    const seq = numbers.map((n) => Number(n.split('-').pop())).sort((x, y) => x - y);
    expect(seq).toEqual(Array.from({ length: 15 }, (_, i) => seq[0] + i));
  });

  test('C6 the same MR review sent twice at once: one decision recorded, the other is told', async () => {
    const mr = await newMr();
    const mrs = app.get(MrService);
    await s.inT((ctx) => mrs.submit(ctx, mr.id), 'ravi');
    const decide = () => s.inT(async (ctx) => mrs.review(ctx, await s.who('meena'), mr.id, mr.lines.map((l) => ({ lineId: l.id, decision: 'approve' as const }))), 'meena');
    const both = await Promise.allSettled([decide(), decide()]);
    expect(won(both)).toBe(1);
    expect(told(both)).toHaveLength(1);
    const after = await s.inT((ctx) => mrs.get(ctx, mr.id));
    expect(after.status).toBe('approved');
    // Approved once: one change of its status to approved in its history (the query once named columns that do not
    // exist and its error was swallowed, so it checked nothing: found 2026-12-22)
    const decisions = await owner.query(`select count(*)::int as n from change_log where doc_id = $1 and changes @> '[{"field": "status", "to": "approved"}]'`, [mr.id]);
    expect(decisions.rows[0].n).toBe(1);
  });
});
