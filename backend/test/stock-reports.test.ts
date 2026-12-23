/**
 * Stock reports on the database, through their routes, read from the stock ledger in SQL: stock aging now and as on
 * a day (a lot's age from its batch's first receipt or its oldest stock since it was last empty, whichever is older:
 * a transfer never makes old stock young, and stock without batches keeps its age when moved, in part, together with
 * younger stock, or back by a reversal; out of a batch into another batch or none too; every reversal of an out
 * movement puts the stock back with the age it left with; a reversed receipt doesn't count; held stock listed apart; the buckets,
 * totals, filters and paging), the stock balance now and at the end of a day grouped four ways, and the ledger check
 * (a balance that differs from its movements, a lot without a balance); each with its right and plants.
 */
import type { INestApplication } from '@nestjs/common';
import bcrypt from 'bcryptjs';
import { Pool } from 'pg';
import { afterAll, beforeAll, beforeEach, describe, expect, inject, test } from 'vitest';
import { AccessService } from '../src/core/authz/access.service';
import { OrgService } from '../src/core/org/org.service';
import { SettingsService } from '../src/core/settings/settings.service';
import { Ctx, DbService } from '../src/db/db.service';
import { endOfLocalDay, localToday } from '../src/common/local-dates';
import { FROZEN_UPTO_DAYS, PostingInput, StockLedgerService } from '../src/modules/stock/stock-ledger.service';
import { ItemsService } from '../src/modules/masters/items.service';
import { XLSX_MIME } from '../src/integration/excel/xlsx';
import { download, readSheet } from './fixtures/list-export';
import { startApp } from './helpers';
import { allowInvariantBreaks } from './invariants';

allowInvariantBreaks(['stock-balance'], 'The ledger check report: a balance changed and one deleted behind the ledger on purpose, for it to list');

let app: INestApplication;
let http: Awaited<ReturnType<typeof startApp>>['http'];
let owner: Pool;
let db: DbService;
let t: {
  tenantId: string; companyId: string; ahd: string; vapi: string; store: string; quarantine: string; production: string; vapiStore: string; paper: string; ink: string; board: string;
  tokens: Record<string, string>;
};

const inT = <T>(work: (ctx: Ctx) => Promise<T>) => db.inContext({ tenantId: t.tenantId }, work);
const post = (input: PostingInput) => inT((ctx) => app.get(StockLedgerService).post(ctx, input));
const daysAgo = (n: number) => localToday('Asia/Kolkata', new Date(Date.now() - n * 864e5));
const get = (path: string, who = 'admin') => http().get(path).set({ Authorization: `Bearer ${t.tokens[who]}` });
const aging = async (query = '', who = 'admin') => {
  const res = await get(`/admin/reports/stock-aging${query}`, who);
  expect(res.status, JSON.stringify(res.body)).toBe(200);
  return res.body.data;
};
const lotsOf = (data: { data: Record<string, unknown>[] }) => data.data.map((r) => [r.itemName, r.locationName, r.batchNumber, r.stockType, r.quantity, r.ageDays, r.bucket, r.held]);
/** A report's download: its file name, sheet, headings and rows (each cell's value) */
const sheetOf = async (path: string, who = 'admin') => {
  const file = await download(http, path, { Authorization: `Bearer ${t.tokens[who]}` });
  expect(file.status, String(file.body)).toBe(200);
  expect(file.headers['content-type']).toBe(XLSX_MIME);
  return { disposition: file.headers['content-disposition'], ...(await readSheet(file.body as Buffer)) };
};
const day = (d: string | null) => (d ? new Date(`${d}T00:00:00Z`) : null);

beforeAll(async () => {
  ({ app, http } = await startApp({ DEFAULT_TENANT_CODE: 'acme' }));
  owner = new Pool({ connectionString: inject('ownerUrl') });
  db = app.get(DbService);
});
afterAll(async () => { await app.close(); await owner.end(); });

beforeEach(async () => {
  await owner.query(`truncate table ${(await owner.query(`select string_agg(quote_ident(tablename), ', ') as t from pg_tables where schemaname = 'public'`)).rows[0].t} restart identity cascade`);
  const [{ id: tenantId }] = (await owner.query(`insert into tenants (code, name) values ('acme', 'Acme') returning id`)).rows;
  const made = await db.inContext({ tenantId }, async (ctx) => {
    const org = app.get(OrgService);
    const items = app.get(ItemsService);
    const c = await org.createCompany(ctx, { code: 'ACME', name: 'Acme' });
    const ahd = await org.createPlant(ctx, { companyId: c.id, code: 'AHD', name: 'Ahmedabad' });
    const vapi = await org.createPlant(ctx, { companyId: c.id, code: 'VAPI', name: 'Vapi' });
    const store = await org.createStorageLocation(ctx, { plantId: ahd.id, code: 'STORE', name: 'Main store' });
    const quarantine = await org.createStorageLocation(ctx, { plantId: ahd.id, code: 'QC', name: 'QC area', kind: 'quarantine' });
    const production = await org.createStorageLocation(ctx, { plantId: ahd.id, code: 'PROD', name: 'Press floor', kind: 'production' });
    const vapiStore = await org.createStorageLocation(ctx, { plantId: vapi.id, code: 'STORE', name: 'Vapi store' });
    // Stock may be posted up to 13 months back (for the old lots; Stock Settings' Freeze Stocks Older Than (Days))
    await app.get(SettingsService).set(ctx, FROZEN_UPTO_DAYS, 400, { companyId: c.id });
    return {
      companyId: c.id, ahd: ahd.id, vapi: vapi.id, store: store.id, quarantine: quarantine.id, production: production.id, vapiStore: vapiStore.id,
      paper: (await items.create(ctx, { itemType: 'paper', attributes: { quality: 'Art Card', gsm: 300, mill: 'ITC', widthIn: 23, lengthIn: 36 } })).id,
      ink: (await items.create(ctx, { itemType: 'ink', name: 'Process Cyan' })).id,
      board: (await items.create(ctx, { itemType: 'other', name: 'Corrugated board' })).id,
    };
  });
  const hash = await bcrypt.hash('pw', 4);
  const tokens: Record<string, string> = {};
  for (const [name, perms, plantId] of [['admin', ['*'], null], ['store', ['inventoryReport_read', 'stock_read'], made.ahd], ['vapi', ['inventoryReport_read', 'stock_read'], made.vapi], ['poster', ['stock_post'], made.ahd]] as [string, string[], string | null][]) {
    const [{ id: roleId }] = (await owner.query(`insert into roles (tenant_id, name, permissions) values ($1, $2, $3) returning id`, [tenantId, `${name} role`, perms])).rows;
    const [{ id }] = (await owner.query(`insert into users (tenant_id, user_name, name, password_hash) values ($1, $2, $2, $3) returning id`, [tenantId, name, hash])).rows;
    await db.inContext({ tenantId }, (ctx) => app.get(AccessService).assignRole(ctx, { userId: id, roleId, plantId }));
    tokens[name] = (await http().post('/admin/auth/login').send({ userName: name, password: 'pw' })).body.accessToken;
  }
  t = { tenantId, ...made, tokens };
});

/**
 * Ink: INK-OLD 10 Kg 200 days ago (4 Kg moved to the press floor 5 days ago), INK-NEW 5 Kg 40 days ago; board (no
 * batches) 50 sheets 70 days ago, all issued 60 days ago, 20 more 20 days ago; paper 1,000 sheets in quality stock in
 * the QC area 10 days ago (held); Vapi: INK-V 3 Kg 100 days ago; INK-REV 2 Kg 90 days ago, reversed today
 */
const stockUp = async () => {
  const line = (itemId: string, storageLocationId: string, quantity: number, extra: Record<string, unknown> = {}) => ({ movementType: 'opening', itemId, storageLocationId, quantity, ...extra });
  await post({ postingDate: daysAgo(200), lines: [line(t.ink, t.store, 10, { batch: 'INK-OLD', rate: 400 })] });
  await post({ postingDate: daysAgo(100), lines: [line(t.ink, t.vapiStore, 3, { batch: 'INK-V', rate: 420 })] });
  const rev = await post({ postingDate: daysAgo(90), lines: [line(t.ink, t.store, 2, { batch: 'INK-REV', rate: 430 })] });
  await post({ postingDate: daysAgo(70), lines: [line(t.board, t.store, 50, { rate: 20 })] });
  await post({ postingDate: daysAgo(60), lines: [{ movementType: 'issue', itemId: t.board, storageLocationId: t.store, quantity: 50 }] });
  await post({ postingDate: daysAgo(40), lines: [line(t.ink, t.store, 5, { batch: 'INK-NEW', rate: 450 })] });
  await post({ postingDate: daysAgo(20), lines: [line(t.board, t.store, 20, { rate: 22 })] });
  await post({ postingDate: daysAgo(10), lines: [line(t.paper, t.quarantine, 1000, { batch: 'P-1', stockType: 'quality', rate: 9 })] });
  await post({ postingDate: daysAgo(5), lines: [{ movementType: 'transfer', itemId: t.ink, storageLocationId: t.store, batch: 'INK-OLD', quantity: 4, toStorageLocationId: t.production }] });
  await inT((ctx) => app.get(StockLedgerService).reverse(ctx, rev.id, 'Posted to the wrong batch'));
};

describe('stock aging', () => {
  test('ages from the receipt: a transfer keeps the batch\'s age, an emptied lot starts again, a reversed receipt is gone; held stock apart; buckets and totals', async () => {
    await stockUp();
    const now = await aging();
    expect(lotsOf(now)).toEqual([
      ['Process Cyan', 'Main store', 'INK-OLD', 'unrestricted', 6, 200, 'over_180', false],
      ['Process Cyan', 'Press floor', 'INK-OLD', 'unrestricted', 4, 200, 'over_180', false],
      ['Process Cyan', 'Vapi store', 'INK-V', 'unrestricted', 3, 100, '91_180', false],
      ['Process Cyan', 'Main store', 'INK-NEW', 'unrestricted', 5, 40, '31_60', false],
      ['Corrugated board', 'Main store', '', 'unrestricted', 20, 20, '0_30', false],
      ['Art Card - 300 GSM - ITC', 'QC area', 'P-1', 'quality', 1000, 10, '0_30', true],
    ]);
    expect(now.data[0]).toMatchObject({ value: 2400, rate: 400, unit: 'Kg', expired: false, retestDue: false, retestSuggested: false });
    expect(now.summary).toMatchObject({
      buckets: { '0_30': { lots: 1, quantity: 20, value: 440 }, '31_60': { lots: 1, quantity: 5, value: 2250 }, '61_90': { lots: 0, quantity: 0, value: 0 }, '91_180': { lots: 1, quantity: 3, value: 1260 }, over_180: { lots: 2, quantity: 10, value: 4000 } },
      held: { lots: 1, quantity: 1000, value: 9000 }, totalLots: 5, totalValue: 7950, flagged: { expired: 0, retestDue: 0, retestSuggested: 0, held: 1 }, asOf: null, basis: 'now',
    });
    expect(now.pagination).toEqual({ page: 1, limit: 50, total: 6, pages: 1 });

    // As on 30 days ago: before the transfer, the reversal and the last receipts
    const then = await aging(`?asOf=${daysAgo(30)}`);
    expect(lotsOf(then)).toEqual([
      ['Process Cyan', 'Main store', 'INK-OLD', 'unrestricted', 10, 170, '91_180', false],
      ['Process Cyan', 'Vapi store', 'INK-V', 'unrestricted', 3, 70, '61_90', false],
      ['Process Cyan', 'Main store', 'INK-REV', 'unrestricted', 2, 60, '31_60', false],
      ['Process Cyan', 'Main store', 'INK-NEW', 'unrestricted', 5, 10, '0_30', false],
    ]);
    expect(then.summary).toMatchObject({ asOf: daysAgo(30), basis: 'ledger', totalLots: 4, totalValue: 4000 + 1260 + 860 + 2250 });
    // The board was empty 30 days ago (issued 60 days ago, the 20 came later)
    expect((await aging(`?asOf=${daysAgo(65)}`)).data.find((r: { itemName: string }) => r.itemName === 'Corrugated board')).toMatchObject({ quantity: 50, ageDays: 5 });
  });

  test('filters, paging and the retest setting; its right, for the plants held; a date in the future refused', async () => {
    await stockUp();
    expect(lotsOf(await aging('?bucket=over_180')).map((r) => r[1])).toEqual(['Main store', 'Press floor']);
    expect(lotsOf(await aging('?itemType=other')).map((r) => r[0])).toEqual(['Corrugated board']);
    expect(lotsOf(await aging(`?location=${t.production}`)).map((r) => r[2])).toEqual(['INK-OLD']);
    expect(lotsOf(await aging(`?itemId=${t.ink}&stockType=unrestricted&plantId=${t.ahd}`)).map((r) => r[2])).toEqual(['INK-OLD', 'INK-OLD', 'INK-NEW']);
    const page2 = await aging('?limit=4&page=2');
    expect(page2.pagination).toEqual({ page: 2, limit: 4, total: 6, pages: 2 });
    expect(lotsOf(page2).map((r) => r[0])).toEqual(['Corrugated board', 'Art Card - 300 GSM - ITC']);
    await inT((ctx) => app.get(SettingsService).set(ctx, 'reports.stock_aging_retest_days', 90, { companyId: t.companyId }));
    const flagged = await aging();
    expect(flagged.summary).toMatchObject({ retestDays: 90, flagged: { retestSuggested: 3 } });
    expect(flagged.data.filter((r: { retestSuggested: boolean }) => r.retestSuggested).map((r: { batchNumber: string }) => r.batchNumber)).toEqual(['INK-OLD', 'INK-OLD', 'INK-V']);
    // Only the plants the right is held at
    expect(lotsOf(await aging('', 'vapi'))).toEqual([['Process Cyan', 'Vapi store', 'INK-V', 'unrestricted', 3, 100, '91_180', false]]);
    expect((await aging('', 'store')).pagination.total).toBe(5);
    expect((await get('/admin/reports/stock-aging', 'poster')).body).toEqual({ status: false, message: 'You do not have the right to do this (inventoryReport_read)' });
    expect((await get('/admin/reports/stock-aging?bucket=1_2')).body.message).toBe('Bucket is one of: 0_30, 31_60, 61_90, 91_180, over_180');
    expect((await get(`/admin/reports/stock-aging?asOf=${localToday('Asia/Kolkata', new Date(Date.now() + 3 * 864e5))}`)).body.message).toBe('The "as on" date cannot be in the future');
    expect((await get('/admin/reports/stock-aging?itemType=gold')).body.message).toMatch(/^Item type is one of: paper, ink/);
  });

  test('its download (StockAgingReport.xlsx): every lot of the same query, not a page, the screen\'s columns, in the same order; its right and plants', async () => {
    await stockUp();
    await inT((ctx) => app.get(SettingsService).set(ctx, 'reports.stock_aging_retest_days', 90, { companyId: t.companyId }));
    const lots = (await aging('?limit=200')).data as Record<string, unknown>[];
    const file = await sheetOf('/admin/reports/stock-aging/export?limit=2&page=2');
    expect([file.disposition, file.name]).toEqual(['attachment; filename="StockAgingReport.xlsx"', 'Stock Aging']);
    expect(file.header).toEqual(['Item', 'Item Code', 'Item Type', 'Batch', 'Bin', 'Stock Type', 'First Received', 'Age (days)', 'Age Bucket', 'Qty', 'Unit', 'Rate', 'Value', 'Expiry Date', 'Flags']);
    expect(file.rows).toHaveLength(6);
    expect(file.rows.map((r) => [r[0], r[3], r[4], r[9], r[7]])).toEqual(lots.map((l) => [l.itemName, l.batchNumber || null, l.locationName, l.quantity, l.ageDays]));
    // The oldest lot as the screen shows it: received 200 days ago (its company's day), over 180, re-test (no expiry date, older than 90 days)
    expect(file.rows[0]).toEqual(['Process Cyan', lots[0].itemCode, 'Ink & chemicals', 'INK-OLD', 'Main store', 'Unrestricted', day(daysAgo(200)), 200, 'Over 180 days', 6, 'Kg', 400, 2400, null, 'Re-test']);
    // Held stock in its words, flagged
    expect(file.rows[5]).toEqual(['Art Card - 300 GSM - ITC', lots[5].itemCode, 'Paper', 'P-1', 'QC area', 'Quality Inspection', day(daysAgo(10)), 10, '0–30 days', 1000, 'Sheets', 9, 9000, null, 'Held']);
    // The same filters; the plants of the right; the right itself
    expect((await sheetOf('/admin/reports/stock-aging/export?bucket=over_180')).rows.map((r) => r[4])).toEqual(['Main store', 'Press floor']);
    expect((await sheetOf('/admin/reports/stock-aging/export', 'vapi')).rows.map((r) => r[3])).toEqual(['INK-V']);
    expect((await get('/admin/reports/stock-aging/export', 'poster')).body).toEqual({ status: false, message: 'You do not have the right to do this (inventoryReport_read)' });
    expect((await get('/admin/reports/stock-aging/export?bucket=1_2')).body.message).toBe('Bucket is one of: 0_30, 31_60, 61_90, 91_180, over_180');
  });
});

/**
 * Stock of an item kept without batches keeps its age when it is moved (owner decision 2026-10-30): the in leg of the
 * transfer keeps the age its lot had (aged_from), and the report ages the lot from it
 */
describe('stock age survives moves', () => {
  const transfer = (itemId: string, from: string, to: string, quantity: number, postingDate?: string) => post({ postingDate, lines: [{ movementType: 'transfer', itemId, storageLocationId: from, quantity, toStorageLocationId: to }] });
  const opening = (itemId: string, at: string, quantity: number, rate: number, days: number, batch?: string) => post({ postingDate: daysAgo(days), lines: [{ movementType: 'opening', itemId, storageLocationId: at, quantity, rate, ...(batch ? { batch } : {}) }] });
  const receivedAt = (days: number) => endOfLocalDay(daysAgo(days), 'Asia/Kolkata');

  test('received 40 days ago and moved today: 40 days old in the new place (a move dated back too: as on a day before it, still in the old place)', async () => {
    await opening(t.board, t.store, 50, 20, 40);
    const moved = await transfer(t.board, t.store, t.production, 50);
    expect(moved.movements.map((m) => [m.storageLocationId, m.quantity, m.agedFrom])).toEqual([[t.store, -50, null], [t.production, 50, receivedAt(40)]]);
    expect(lotsOf(await aging())).toEqual([['Corrugated board', 'Press floor', '', 'unrestricted', 50, 40, '31_60', false]]);
    const [lot] = (await aging()).data;
    expect([new Date(lot.since).getTime(), lot.value]).toEqual([receivedAt(40).getTime(), 1000]);

    // Ink without batches, received 40 days ago, moved to Vapi with a date 5 days back
    await opening(t.ink, t.store, 8, 400, 40);
    await transfer(t.ink, t.store, t.vapiStore, 8, daysAgo(5));
    expect(lotsOf(await aging(`?itemId=${t.ink}`))).toEqual([['Process Cyan', 'Vapi store', '', 'unrestricted', 8, 40, '31_60', false]]);
    expect(lotsOf(await aging(`?itemId=${t.ink}&asOf=${daysAgo(10)}`))).toEqual([['Process Cyan', 'Main store', '', 'unrestricted', 8, 30, '0_30', false]]);
    expect(lotsOf(await aging(`?itemId=${t.ink}&asOf=${daysAgo(3)}`))).toEqual([['Process Cyan', 'Vapi store', '', 'unrestricted', 8, 37, '31_60', false]]);
  });

  test('a part move: the part moved and the part left both keep the age, and so does stock moved on again', async () => {
    await opening(t.board, t.store, 100, 20, 40);
    await transfer(t.board, t.store, t.production, 30);
    expect(lotsOf(await aging())).toEqual([
      ['Corrugated board', 'Main store', '', 'unrestricted', 70, 40, '31_60', false],
      ['Corrugated board', 'Press floor', '', 'unrestricted', 30, 40, '31_60', false],
    ]);
    // Moved on from the press floor to Vapi, and to quality stock there: still 40 days
    await transfer(t.board, t.production, t.vapiStore, 10);
    await post({ lines: [{ movementType: 'transfer', itemId: t.board, storageLocationId: t.vapiStore, quantity: 4, toStockType: 'quality' }] });
    expect(lotsOf(await aging())).toEqual([
      ['Corrugated board', 'Main store', '', 'unrestricted', 70, 40, '31_60', false],
      ['Corrugated board', 'Press floor', '', 'unrestricted', 20, 40, '31_60', false],
      ['Corrugated board', 'Vapi store', '', 'unrestricted', 6, 40, '31_60', false],
      ['Corrugated board', 'Vapi store', '', 'quality', 4, 40, '31_60', true],
    ]);
    // A lot emptied and filled again today, then given moved stock: as old as the moved stock
    await post({ lines: [{ movementType: 'issue', itemId: t.board, storageLocationId: t.production, quantity: 20 }] });
    await opening(t.board, t.production, 5, 20, 0);
    expect(lotsOf(await aging(`?location=${t.production}`))).toEqual([['Corrugated board', 'Press floor', '', 'unrestricted', 5, 0, '0_30', false]]);
    await transfer(t.board, t.store, t.production, 10);
    expect(lotsOf(await aging(`?location=${t.production}`))).toEqual([['Corrugated board', 'Press floor', '', 'unrestricted', 15, 40, '31_60', false]]);
  });

  test('two receipts of different ages moved together: the moved stock is as old as the older one', async () => {
    await opening(t.board, t.store, 40, 20, 40);
    await opening(t.board, t.store, 60, 25, 5);
    // Part of it first: the store's age is its oldest stock, and the part moved takes it
    await transfer(t.board, t.store, t.production, 50);
    expect(lotsOf(await aging())).toEqual([
      ['Corrugated board', 'Main store', '', 'unrestricted', 50, 40, '31_60', false],
      ['Corrugated board', 'Press floor', '', 'unrestricted', 50, 40, '31_60', false],
    ]);
    // The rest, in one move: 100 on the press floor, 40 days old
    const rest = await transfer(t.board, t.store, t.production, 50);
    expect(rest.movements[1].agedFrom).toEqual(receivedAt(40));
    expect(lotsOf(await aging())).toEqual([['Corrugated board', 'Press floor', '', 'unrestricted', 100, 40, '31_60', false]]);
  });

  test('a reversed transfer: the stock goes back with the age it left with; where it had gone, the lot keeps only its own stock\'s age', async () => {
    await opening(t.board, t.store, 100, 20, 40);
    await opening(t.board, t.production, 10, 22, 3);
    const moved = await transfer(t.board, t.store, t.production, 100);
    expect(lotsOf(await aging())).toEqual([['Corrugated board', 'Press floor', '', 'unrestricted', 110, 40, '31_60', false]]);
    const back = await inT((ctx) => app.get(StockLedgerService).reverse(ctx, moved.id, 'Moved to the wrong place'));
    expect(back.movements.map((m) => [m.storageLocationId, m.quantity, m.agedFrom])).toEqual([[t.production, -100, null], [t.store, 100, receivedAt(40)]]);
    expect(lotsOf(await aging())).toEqual([
      ['Corrugated board', 'Main store', '', 'unrestricted', 100, 40, '31_60', false],
      ['Corrugated board', 'Press floor', '', 'unrestricted', 10, 3, '0_30', false],
    ]);
    // As on yesterday, before the move and its reversal: as it was
    expect(lotsOf(await aging(`?asOf=${daysAgo(1)}`))).toEqual([
      ['Corrugated board', 'Main store', '', 'unrestricted', 100, 39, '31_60', false],
      ['Corrugated board', 'Press floor', '', 'unrestricted', 10, 2, '0_30', false],
    ]);
  });

  test('batched stock is unchanged: it ages from its batch\'s first receipt, nothing is kept on the move', async () => {
    await opening(t.ink, t.store, 10, 400, 40, 'INK-B');
    const moved = await post({ lines: [{ movementType: 'transfer', itemId: t.ink, storageLocationId: t.store, batch: 'INK-B', quantity: 4, toStorageLocationId: t.production }] });
    expect(moved.movements.map((m) => m.agedFrom)).toEqual([null, null]);
    expect(lotsOf(await aging())).toEqual([
      ['Process Cyan', 'Main store', 'INK-B', 'unrestricted', 6, 40, '31_60', false],
      ['Process Cyan', 'Press floor', 'INK-B', 'unrestricted', 4, 40, '31_60', false],
    ]);
    const back = await inT((ctx) => app.get(StockLedgerService).reverse(ctx, moved.id, 'Moved to the wrong place'));
    expect(back.movements.map((m) => m.agedFrom)).toEqual([null, null]);
    expect(lotsOf(await aging())).toEqual([['Process Cyan', 'Main store', 'INK-B', 'unrestricted', 10, 40, '31_60', false]]);
  });

  // Owner decisions 2026-10-31 (14, 15, 16)
  const reverse = (id: string, reason = 'Posted by mistake') => inT((ctx) => app.get(StockLedgerService).reverse(ctx, id, reason));
  /** A posting its document makes (a goods receipt, a count difference) */
  const postDoc = (input: PostingInput) => inT((ctx) => app.get(StockLedgerService).post(ctx, input, { fromDocument: true }));

  test('out of a batch into no batch, or into another batch: the stock keeps the batch\'s age (it started again), and moved on in that batch still keeps it', async () => {
    await opening(t.ink, t.store, 10, 400, 40, 'INK-B');
    const unbatched = await post({ lines: [{ movementType: 'transfer', itemId: t.ink, storageLocationId: t.store, batch: 'INK-B', quantity: 4, toStorageLocationId: t.production, toBatch: '' }] });
    expect(unbatched.movements.map((m) => [m.batch, m.quantity, m.agedFrom])).toEqual([['INK-B', -4, null], ['', 4, receivedAt(40)]]);
    const rebatched = await post({ lines: [{ movementType: 'transfer', itemId: t.ink, storageLocationId: t.store, batch: 'INK-B', quantity: 3, toStorageLocationId: t.vapiStore, toBatch: 'INK-C' }] });
    expect(rebatched.movements.map((m) => [m.batch, m.agedFrom])).toEqual([['INK-B', null], ['INK-C', receivedAt(40)]]);
    expect(lotsOf(await aging())).toEqual([
      ['Process Cyan', 'Press floor', '', 'unrestricted', 4, 40, '31_60', false],
      ['Process Cyan', 'Main store', 'INK-B', 'unrestricted', 3, 40, '31_60', false],
      ['Process Cyan', 'Vapi store', 'INK-C', 'unrestricted', 3, 40, '31_60', false],
    ]);
    // INK-C has no receipt of its own: moved on in it (to quality stock), it still keeps the age it came with
    const onward = await post({ lines: [{ movementType: 'transfer', itemId: t.ink, storageLocationId: t.vapiStore, batch: 'INK-C', quantity: 1, toStockType: 'quality' }] });
    expect(onward.movements[1].agedFrom).toEqual(receivedAt(40));
    expect(lotsOf(await aging(`?location=${t.vapiStore}`))).toEqual([
      ['Process Cyan', 'Vapi store', 'INK-C', 'unrestricted', 2, 40, '31_60', false],
      ['Process Cyan', 'Vapi store', 'INK-C', 'quality', 1, 40, '31_60', true],
    ]);
    // Moved back into INK-B, which has its own first receipt: nothing to keep, it is 40 days old by it
    const home = await post({ lines: [{ movementType: 'transfer', itemId: t.ink, storageLocationId: t.production, batch: '', quantity: 4, toStorageLocationId: t.store, toBatch: 'INK-B' }] });
    expect(home.movements[1].agedFrom).toEqual(receivedAt(40));
    expect(lotsOf(await aging(`?location=${t.store}`))).toEqual([['Process Cyan', 'Main store', 'INK-B', 'unrestricted', 7, 40, '31_60', false]]);
    // As on a day before the moves: all of it in INK-B at the store
    expect(lotsOf(await aging(`?asOf=${daysAgo(1)}`))).toEqual([['Process Cyan', 'Main store', 'INK-B', 'unrestricted', 10, 39, '31_60', false]]);
  });

  test('a reversed receipt no longer counts toward the lot\'s age, without a batch as in a batch; as on a day before the reversal it still did; moved stock keeps the age without it', async () => {
    const first = await postDoc({ postingDate: daysAgo(40), lines: [{ movementType: 'receipt', itemId: t.board, storageLocationId: t.store, quantity: 50, rate: 20 }] });
    await postDoc({ postingDate: daysAgo(5), lines: [{ movementType: 'receipt', itemId: t.board, storageLocationId: t.store, quantity: 20, rate: 22 }] });
    await reverse(first.id, 'Received against the wrong PO');
    expect(lotsOf(await aging())).toEqual([['Corrugated board', 'Main store', '', 'unrestricted', 20, 5, '0_30', false]]);
    expect(lotsOf(await aging(`?asOf=${daysAgo(1)}`))).toEqual([['Corrugated board', 'Main store', '', 'unrestricted', 70, 39, '31_60', false]]);
    const moved = await transfer(t.board, t.store, t.production, 20);
    expect(moved.movements[1].agedFrom).toEqual(receivedAt(5));
    expect(lotsOf(await aging())).toEqual([['Corrugated board', 'Press floor', '', 'unrestricted', 20, 5, '0_30', false]]);

    // The same in a batch: the lot ages from what is left, not from the reversed receipt
    const old = await opening(t.ink, t.store, 10, 400, 40, 'INK-R');
    await opening(t.ink, t.store, 5, 420, 5, 'INK-R');
    await reverse(old.id);
    expect(lotsOf(await aging(`?itemId=${t.ink}`))).toEqual([['Process Cyan', 'Main store', 'INK-R', 'unrestricted', 5, 5, '0_30', false]]);
    expect(lotsOf(await aging(`?itemId=${t.ink}&asOf=${daysAgo(1)}`))).toEqual([['Process Cyan', 'Main store', 'INK-R', 'unrestricted', 15, 39, '31_60', false]]);
  });

  test('every reversal puts the stock back with the age it left with: an issue, scrap, a count difference; in a batch its first receipt gives it, nothing kept; a batch without a receipt of its own keeps it', async () => {
    // An issue of all of it, reversed: the lot had emptied, the stock comes back 40 days old (it started again)
    await opening(t.board, t.store, 50, 20, 40);
    const issued = await post({ lines: [{ movementType: 'issue', itemId: t.board, storageLocationId: t.store, quantity: 50 }] });
    const back = await reverse(issued.id, 'Issued to the wrong job');
    expect(back.movements.map((m) => [m.quantity, m.agedFrom])).toEqual([[50, receivedAt(40)]]);
    expect(lotsOf(await aging())).toEqual([['Corrugated board', 'Main store', '', 'unrestricted', 50, 40, '31_60', false]]);

    // Scrap dated 5 days back, newer stock since: the scrap reversed brings back stock as old as when it left
    await opening(t.board, t.production, 30, 20, 30);
    const scrapped = await post({ postingDate: daysAgo(5), lines: [{ movementType: 'scrap', itemId: t.board, storageLocationId: t.production, quantity: 30 }] });
    await opening(t.board, t.production, 10, 22, 2);
    expect((await reverse(scrapped.id, 'Not torn after all')).movements[0].agedFrom).toEqual(receivedAt(30));
    expect(lotsOf(await aging(`?location=${t.production}`))).toEqual([['Corrugated board', 'Press floor', '', 'unrestricted', 40, 30, '0_30', false]]);

    // A count difference (less) reversed
    await opening(t.ink, t.vapiStore, 8, 400, 70);
    const counted = await postDoc({ lines: [{ movementType: 'adjustment_out', itemId: t.ink, storageLocationId: t.vapiStore, quantity: 8 }] });
    expect((await reverse(counted.id, 'Counted the wrong rack')).movements[0].agedFrom).toEqual(receivedAt(70));
    expect(lotsOf(await aging(`?location=${t.vapiStore}`))).toEqual([['Process Cyan', 'Vapi store', '', 'unrestricted', 8, 70, '61_90', false]]);

    // In a batch: its first receipt gives the age, nothing is kept on the reversal
    await opening(t.ink, t.store, 10, 400, 60, 'INK-B');
    const batchIssue = await post({ lines: [{ movementType: 'issue', itemId: t.ink, storageLocationId: t.store, batch: 'INK-B', quantity: 10 }] });
    expect((await reverse(batchIssue.id)).movements[0].agedFrom).toBeNull();
    // A batch without a receipt of its own (made by a move out of stock without a batch): its age is kept
    await opening(t.paper, t.store, 100, 9, 50);
    await post({ lines: [{ movementType: 'transfer', itemId: t.paper, storageLocationId: t.store, quantity: 100, toStorageLocationId: t.production, toBatch: 'P-CUT' }] });
    const cutIssue = await post({ lines: [{ movementType: 'issue', itemId: t.paper, storageLocationId: t.production, batch: 'P-CUT', quantity: 100 }] });
    expect((await reverse(cutIssue.id)).movements[0].agedFrom).toEqual(receivedAt(50));
    expect(lotsOf(await aging(`?itemId=${t.ink}&location=${t.store}`))).toEqual([['Process Cyan', 'Main store', 'INK-B', 'unrestricted', 10, 60, '31_60', false]]);
    expect(lotsOf(await aging(`?itemId=${t.paper}`))).toEqual([['Art Card - 300 GSM - ITC', 'Press floor', 'P-CUT', 'unrestricted', 100, 50, '31_60', false]]);
  });
});

describe('stock balance and the ledger check', () => {
  test('the stock now and at the end of a day, by item type, location, item or lot, the most valuable first', async () => {
    await stockUp();
    const byType = (await get('/admin/reports/stock-balance')).body;
    expect(byType).toMatchObject({ status: true, message: 'Stock summary report generated' });
    expect(byType.data.data.map((r: Record<string, unknown>) => [r.itemType, r.totalItems, r.totalQuantity, r.totalValue, r.uniqueItemsCount])).toEqual([
      ['paper', 1, 1000, 9000, 1], ['ink', 4, 18, 7510, 1], ['other', 1, 20, 440, 1],
    ]);
    expect(byType.data.summary).toMatchObject({ totalItems: 6, totalValue: 16950, groupBy: 'itemType', asOf: null, basis: 'now', byStockType: { unrestricted: { lots: 5, value: 7950 }, quality: { lots: 1, value: 9000 } } });
    const byItem = (await get(`/admin/reports/stock-balance?groupBy=item&asOf=${daysAgo(30)}`)).body.data;
    expect(byItem.data.map((r: Record<string, unknown>) => [r.itemName, r.totalQuantity, r.totalValue, r.avgRate, r.batches, r.locations])).toEqual([
      ['Process Cyan', 20, 8370, 418.5, 4, ['Main store', 'Vapi store']],
    ]);
    expect(byItem.summary).toMatchObject({ asOf: daysAgo(30), basis: 'ledger', totalItems: 4 });
    // Free stock only (STOCK-08: as the live Stock Balance counts it): the paper waiting in quality inspection left out
    const free = (await get(`/admin/reports/stock-balance?groupBy=item&asOf=${daysAgo(0)}&freeOnly=1`)).body.data.data;
    const all = (await get(`/admin/reports/stock-balance?groupBy=item&asOf=${daysAgo(0)}`)).body.data.data;
    expect([all.some((r: Record<string, unknown>) => r.totalQuantity === 1000), free.some((r: Record<string, unknown>) => r.totalQuantity === 1000), free.length]).toEqual([true, false, all.length - 1]);
    const byLocation = (await get('/admin/reports/stock-balance?groupBy=location', 'store')).body.data.data;
    expect(byLocation.map((r: Record<string, unknown>) => [r.locationName, r.totalItems, r.totalValue])).toEqual([['QC area', 1, 9000], ['Main store', 3, 5090], ['Press floor', 1, 1600]]);
    const byLot = (await get(`/admin/reports/stock-balance?groupBy=lot&itemId=${t.ink}`, 'vapi')).body.data.data;
    expect(byLot).toEqual([expect.objectContaining({ batchNumber: 'INK-V', locationName: 'Vapi store', totalQuantity: 3, rate: 420, totalValue: 1260, stockType: 'unrestricted' })]);
    expect((await get('/admin/reports/stock-balance?groupBy=bin')).body.message).toBe('Group by one of: itemType, location, item, lot');
    expect((await get('/admin/reports/stock-balance', 'poster')).status).toBe(403);

    // Its download (StockBalanceReport.xlsx): the same query's groups, the columns of its grouping
    const types = await sheetOf('/admin/reports/stock-balance/export');
    expect([types.disposition, types.name, types.header]).toEqual(['attachment; filename="StockBalanceReport.xlsx"', 'Stock Balance', ['Item Type', 'Items', 'Lots', 'Quantity', 'Value']]);
    expect(types.rows).toEqual([['Paper', 1, 1, 1000, 9000], ['Ink & chemicals', 1, 4, 18, 7510], ['Other', 1, 1, 20, 440]]);
    const items = await sheetOf(`/admin/reports/stock-balance/export?groupBy=item&asOf=${daysAgo(30)}`);
    expect([items.header, items.rows]).toEqual([['Item', 'Item Code', 'Type', 'Quantity', 'Unit', 'Avg Rate', 'Value', 'Bins', 'Lots'],
      [['Process Cyan', byItem.data[0].itemCode, 'Ink & chemicals', 20, 'Kg', 418.5, 8370, 'Main store, Vapi store', 4]]]);
    const bins = await sheetOf('/admin/reports/stock-balance/export?groupBy=location', 'store');
    expect(bins.rows.map((r) => [r[0], r[2], r[4]])).toEqual(byLocation.map((r: Record<string, unknown>) => [r.locationName, r.totalItems, r.totalValue]));
    const lots = await sheetOf(`/admin/reports/stock-balance/export?groupBy=lot&itemId=${t.ink}`, 'vapi');
    expect([lots.header, lots.rows]).toEqual([['Item', 'Item Code', 'Item Type', 'Batch', 'Bin', 'Stock Type', 'Quantity', 'Unit', 'Rate', 'Value', 'Expiry Date', 'Expired'],
      [['Process Cyan', byLot[0].itemCode, 'Ink & chemicals', 'INK-V', 'Vapi store', 'Unrestricted', 3, 'Kg', 420, 1260, null, 'No']]]);
    expect((await get('/admin/reports/stock-balance/export', 'poster')).status).toBe(403);
    expect((await get('/admin/reports/stock-balance/export?groupBy=bin')).body.message).toBe('Group by one of: itemType, location, item, lot');
  });

  test('the ledger check: every balance matches its movements; a balance changed behind the ledger\'s back, or gone, is listed', async () => {
    await stockUp();
    expect((await get('/admin/reports/ledger-check')).body).toMatchObject({ status: true, message: 'All 7 stock rows match the stock ledger', data: { stockRows: 7, mismatches: [] } });
    await owner.query(`update stock_balances set quantity = quantity + 1.5 where item_id = $1 and batch = 'INK-NEW'`, [t.ink]);
    await owner.query(`delete from stock_balances where item_id = $1 and storage_location_id = $2`, [t.ink, t.vapiStore]);
    const check = (await get('/admin/reports/ledger-check')).body;
    expect(check.message).toBe('2 of 6 stock rows differ from the stock ledger');
    expect(check.data.mismatches.map((m: Record<string, unknown>) => [m.itemName, m.locationName, m.batch, m.balanceQty, m.ledgerQty, m.quantityDifference, m.valueDifference, m.missingBalance])).toEqual([
      ['Process Cyan', 'Main store', 'INK-NEW', 6.5, 5, 1.5, 0, false],
      ['Process Cyan', 'Vapi store', 'INK-V', null, 3, -3, -1260, true],
    ]);
    // For the plants held: Ahmedabad sees its own difference only
    expect((await get('/admin/reports/ledger-check', 'store')).body.data.mismatches.map((m: { batch: string }) => m.batch)).toEqual(['INK-NEW']);
    expect((await get('/admin/reports/ledger-check', 'poster')).body).toEqual({ status: false, message: 'You do not have the right to do this (stock_read)' });

    // Its download (LedgerCheckReport.xlsx): the rows that differ, as the check lists them; for the plants held; its right
    const file = await sheetOf('/admin/reports/ledger-check/export');
    expect([file.disposition, file.name, file.header]).toEqual(['attachment; filename="LedgerCheckReport.xlsx"', 'Ledger Check',
      ['Item', 'Location', 'Batch', 'Stock Type', 'Stored Qty', 'Ledger Qty', 'Difference', 'Stored Value', 'Ledger Value', 'Value Difference', 'No Stock Row']]);
    expect(file.rows).toEqual([
      ['Process Cyan', 'Main store', 'INK-NEW', 'Unrestricted', 6.5, 5, 1.5, check.data.mismatches[0].balanceValue, check.data.mismatches[0].ledgerValue, 0, 'No'],
      ['Process Cyan', 'Vapi store', 'INK-V', 'Unrestricted', null, 3, -3, null, 1260, -1260, 'Yes'],
    ]);
    expect((await sheetOf('/admin/reports/ledger-check/export', 'store')).rows.map((r) => r[2])).toEqual(['INK-NEW']);
    expect((await get('/admin/reports/ledger-check/export', 'poster')).body).toEqual({ status: false, message: 'You do not have the right to do this (stock_read)' });
  });
});
