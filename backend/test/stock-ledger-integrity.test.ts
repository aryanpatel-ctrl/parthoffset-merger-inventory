/**
 * The stock ledger's integrity in the database (ERPNext comparison 2026-12-01, items 2 and 3): each lot's balance is
 * kept by a trigger from its movement lines (ERPNext's Bin from the Stock Ledger Entry), so it is their sum by
 * construction, also with postings at the same moment; the app's own role can't write a balance; every ledger row names
 * the document line it posts, a reversal the same; the daily check compares each MR line's issued figure with the
 * ledger's.
 */
import type { INestApplication } from '@nestjs/common';
import { Pool } from 'pg';
import { afterAll, beforeAll, beforeEach, describe, expect, inject, test } from 'vitest';
import { SchedulerService } from '../src/integration/scheduler/scheduler.service';
import { MaterialIssueService } from '../src/modules/stock/material-issue.service';
import { IssueCheckService } from '../src/modules/stock/issue-check.service';
import { MrService } from '../src/modules/stock/mr.service';
import { PostingInput, SOURCE_MR_LINE, StockLedgerService } from '../src/modules/stock/stock-ledger.service';
import { DocumentService } from '../src/core/documents/documents.service';
import { StockReportsService } from '../src/modules/reports/stock-reports.service';
import { randomUUID } from 'node:crypto';
import { buyingSetup, refusal, registerTestJob } from './fixtures/purchasing';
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

const ledger = () => app.get(StockLedgerService);
const mrIssueDifferences = (ctx: Parameters<IssueCheckService['mrIssueDifferences']>[0]) => app.get(IssueCheckService).mrIssueDifferences(ctx);
const post = (input: PostingInput, fromDocument = false) => s.inT((ctx) => ledger().post(ctx, input, { fromDocument }));
const opening = (quantity: number, rate: number, batch = '') => post({ lines: [{ movementType: 'opening', itemId: s.t.paper, storageLocationId: s.t.store, batch, quantity, rate }] });
const issue = (quantity: number, batch = '') => post({ lines: [{ movementType: 'issue', itemId: s.t.paper, storageLocationId: s.t.store, batch, quantity }] });
/** Every lot: its balance against the sum of its movements, to the last digit (owner's view, every tenant) */
const drift = async () => (await owner.query(`
  with m as (select tenant_id, storage_location_id, item_id, batch, stock_type, special_stock, special_ref, sum(quantity) q, sum(value) v from stock_movements group by 1, 2, 3, 4, 5, 6, 7)
  select coalesce(b.item_id, m.item_id) as item_id, b.quantity, m.q, b.value, m.v from stock_balances b full join m using (tenant_id, storage_location_id, item_id, batch, stock_type, special_stock, special_ref)
  where b.quantity is distinct from m.q or b.value is distinct from m.v`)).rows;
const lot = async (batch = '', storageLocationId = s.t.store) => (await owner.query(`select quantity::float8 as q, value::float8 as v from stock_balances where item_id = $1 and storage_location_id = $2 and batch = $3`, [s.t.paper, storageLocationId, batch])).rows[0] ?? null;

describe('balances follow the ledger', () => {
  test('a sequence of postings (in, out at the average, a transfer, a reversal, two legs on one lot): every balance is exactly the sum of its lines, value too', async () => {
    await opening(1000, 9);
    await opening(500, 12.37);
    const out = await issue(333);
    await post({ lines: [{ movementType: 'transfer', itemId: s.t.paper, storageLocationId: s.t.store, quantity: 100, toStorageLocationId: s.t.qc, toStockType: 'blocked' }, { movementType: 'transfer', itemId: s.t.paper, storageLocationId: s.t.store, quantity: 7, toStorageLocationId: s.t.qc, toStockType: 'blocked' }] });
    await s.inT((ctx) => ledger().reverse(ctx, out.id, 'issued by mistake'));
    // What is left: 1500 − 333 − 107 + 333
    await issue(1393);
    expect(await drift()).toEqual([]);
    expect(await s.inT((ctx) => ledger().reconcile(ctx))).toEqual([]);
    // The store lot emptied takes all its value (no residue); the blocked lot keeps what moved
    expect(await lot()).toEqual({ q: 0, v: 0 });
    expect((await lot('', s.t.qc)).q).toBe(107);
  });

  test('a lot that has no balance yet is made by its first line; two postings into it at once both count', async () => {
    expect(await lot('NEW')).toBeNull();
    await Promise.all(Array.from({ length: 6 }, (_, i) => opening(10 + i, 5, 'NEW')));
    expect(await lot('NEW')).toEqual({ q: 75, v: 375 });
    expect(await drift()).toEqual([]);
  });

  test('two people at once on one lot: never below zero, the ones that do not fit are refused, balances still the sum', async () => {
    await opening(100, 10);
    const results = await Promise.allSettled(Array.from({ length: 8 }, () => issue(30)));
    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(3);
    results.filter((r): r is PromiseRejectedResult => r.status === 'rejected').forEach((r) => expect((r.reason as Error).message).toMatch(/^Not enough stock of .+ in Main store: 10 Sheets there, 30 needed$/));
    expect(await lot()).toEqual({ q: 10, v: 100 });
    expect(await drift()).toEqual([]);
  });

  test('never below zero: the ledger refuses with what is there; a line written around the ledger is refused by the database too', async () => {
    await opening(50, 10);
    expect(await refusal(issue(51))).toBe('Not enough stock of Art Card - 300 GSM - ITC in Main store: 50 Sheets there, 51 needed');
    expect(await lot()).toEqual({ q: 50, v: 500 });
    // Even the owner writing a line by hand can't take the lot below zero: its balance check refuses the line
    const [m] = (await owner.query(`select * from stock_movements where item_id = $1 limit 1`, [s.t.paper])).rows;
    expect(await refusal(owner.query(`insert into stock_movements (tenant_id, material_doc_id, line_no, movement_type, item_id, storage_location_id, plant_id, company_id, batch, stock_type, quantity, value, entry_quantity, entry_uom, moment)
      values ($1, $2, 99, 'issue', $3, $4, $5, $6, '', 'unrestricted', -60, -600, -60, 'Sheets', now())`, [m.tenant_id, m.material_doc_id, m.item_id, m.storage_location_id, m.plant_id, m.company_id]))).toMatch(/stock_balances_not_negative/);
    expect(await drift()).toEqual([]);
  });

  test('the app\'s own role can\'t write a balance: no insert, update or delete (only the ledger\'s lines change it)', async () => {
    await opening(50, 10);
    const said = (q: string) => refusal(s.inT((ctx) => ctx.tx.execute(q as never)));
    expect(await said(`update stock_balances set quantity = quantity + 1`)).toMatch(/permission denied for table stock_balances/);
    expect(await said(`delete from stock_balances`)).toMatch(/permission denied for table stock_balances/);
    expect(await said(`insert into stock_balances (tenant_id, storage_location_id, item_id, stock_type, plant_id, company_id, quantity) values ('${s.t.tenantId}', '${s.t.store}', '${s.t.ink}', 'unrestricted', '${s.t.ahd}', '${s.t.companyId}', 5)`)).toMatch(/permission denied for table stock_balances/);
    // Nor a ledger line (append only, as before)
    expect(await said(`update stock_movements set quantity = quantity + 1`)).toMatch(/permission denied for table stock_movements/);
    // Reading stays
    expect((await s.inT((ctx) => ledger().balances(ctx, { itemId: s.t.paper })))[0]).toMatchObject({ quantity: 50, value: 500 });
  });
});

describe('the source line of every ledger row', () => {
  test('a line names its document line on both legs of a transfer; its reversal names the same line; a bad source is refused', async () => {
    await opening(100, 10);
    const lineId = randomUUID();
    const moved = await post({ lines: [{ movementType: 'transfer', itemId: s.t.paper, storageLocationId: s.t.store, quantity: 40, toStorageLocationId: s.t.qc, toStockType: 'blocked', source: { docType: 'TRF', lineId } }] }, true);
    expect(moved.movements.map((m) => [m.quantity, m.sourceDocType, m.sourceLineId])).toEqual([[-40, 'TRF', lineId], [40, 'TRF', lineId]]);
    const back = await s.inT((ctx) => ledger().reverse(ctx, moved.id, 'moved by mistake'));
    expect(back.movements.map((m) => [m.sourceDocType, m.sourceLineId])).toEqual([['TRF', lineId], ['TRF', lineId]]);
    expect(await refusal(post({ lines: [{ movementType: 'issue', itemId: s.t.paper, storageLocationId: s.t.store, quantity: 1, source: { docType: 'TRF', lineId: 'not-an-id' } }] }))).toBe('Line 1: its source line is not a document line (a document type and a line id)');
    // The database keeps both halves together
    expect(await refusal(owner.query(`update stock_movements set source_doc_type = null where id = $1`, [moved.movements[0].id]))).toMatch(/stock_movements_source/);
  });

  test('an MR line\'s issues and returns name it; the daily check finds an issued figure the ledger does not show', async () => {
    await opening(1000, 10);
    const jobId = await s.inT(async (ctx) => { const id = randomUUID(); await app.get(DocumentService).register(ctx, { id, docType: 'TJOB', companyId: s.t.companyId, plantId: s.t.ahd }); return id; });
    const mrs = app.get(MrService);
    const mr = await s.inT((ctx) => mrs.create(ctx, { mrType: 'job', plantId: s.t.ahd, jobDocId: jobId, lines: [{ itemId: s.t.paper, quantity: 600 }] }), 'ravi');
    await s.inT((ctx) => mrs.submit(ctx, mr.id), 'ravi');
    await s.inT(async (ctx) => mrs.review(ctx, await s.who('meena'), mr.id, [{ lineId: mr.lines[0].id, decision: 'approve' }]), 'meena');
    const slips = app.get(MaterialIssueService);
    const slip = await s.inT((ctx) => slips.create(ctx, { mrId: mr.id, issuedTo: s.t.users.ravi.id, lines: [{ mrLineId: mr.lines[0].id, quantity: 250 }] }), 'ravi');
    const issued = await s.inT((ctx) => slips.issue(ctx, slip.id), 'ravi');
    await s.inT((ctx) => slips.recordReturn(ctx, slip.id, { lines: [{ lineId: issued.lines[0].id, quantity: 40, returnTo: 'stock', reason: 'job ran short of plates' }] }), 'ravi');
    // Every movement of the line names it (MR line), out and back
    const rows = (await owner.query(`select movement_type, quantity::float8 as q, source_doc_type, source_line_id from stock_movements where item_id = $1 and movement_type <> 'opening' order by created_at, line_no`, [s.t.paper])).rows;
    expect(rows.map((r) => [r.movement_type, r.q, r.source_doc_type, r.source_line_id])).toEqual([['issue', -250, SOURCE_MR_LINE, mr.lines[0].id], ['issue_return', 40, SOURCE_MR_LINE, mr.lines[0].id]]);
    expect(await s.inT((ctx) => mrIssueDifferences(ctx))).toEqual([]);
    const scheduler = app.get(SchedulerService);
    const day = (n: number) => new Date(Date.UTC(2031, 0, n, 6));
    expect((await scheduler.runDue(day(1))).issueMismatches).toBe(0);
    // The line's figure changed outside its documents (it never is: this is what the check is for)
    await owner.query(`update mr_lines set issued_qty = issued_qty + 5 where id = $1`, [mr.lines[0].id]);
    expect(await s.inT((ctx) => mrIssueDifferences(ctx))).toEqual([expect.objectContaining({ mrId: mr.id, lineNo: 1, issuedQty: 215, ledgerQty: 210, difference: 5 })]);
    expect((await scheduler.runDue(day(2))).issueMismatches).toBe(1);
    // Shown where the ledger check is (its report and the Stock Reconcile page), in the plants the reader sees
    const check = await s.inT((ctx) => app.get(StockReportsService).ledgerCheck(ctx, { companyIds: [], plantIds: [s.t.ahd] }));
    expect(check).toMatchObject({ mismatches: [], issueMismatches: [expect.objectContaining({ mrNumber: mr.number, lineNo: 1, difference: 5 })] });
    expect((await s.inT((ctx) => app.get(StockReportsService).ledgerCheck(ctx, { companyIds: [], plantIds: [s.t.vapi] }))).issueMismatches).toEqual([]);
  });
});
