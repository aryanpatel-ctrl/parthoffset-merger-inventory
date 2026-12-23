/**
 * The stock ledger on the database: postings, moving-average values, unit conversion, never below zero (also for a
 * back-dated posting), transfers between locations and stock types, reversals, double posts, two people at once,
 * rights by plant, and the balances always equal to their movements.
 */
import { randomUUID } from 'node:crypto';
import type { INestApplication } from '@nestjs/common';
import bcrypt from 'bcryptjs';
import { Pool } from 'pg';
import { afterAll, beforeAll, beforeEach, describe, expect, inject, test } from 'vitest';
import { AccessService } from '../src/core/authz/access.service';
import { DomainError } from '../src/core/domain-error';
import { OrgService } from '../src/core/org/org.service';
import { Ctx, DbService } from '../src/db/db.service';
import { SettingsService } from '../src/core/settings/settings.service';
import { NIL_REF } from '../src/modules/stock/domain/movement-types';
import { localToday } from '../src/common/local-dates';
import { FROZEN_UPTO, FROZEN_UPTO_DAYS, PostingInput, StockLedgerService } from '../src/modules/stock/stock-ledger.service';
import { ItemsService } from '../src/modules/masters/items.service';
import { ReservationService } from '../src/modules/stock/reservation.service';
import { startApp } from './helpers';

let app: INestApplication;
let http: Awaited<ReturnType<typeof startApp>>['http'];
let owner: Pool;
let db: DbService;
let ledger: StockLedgerService;
let t: { tenantId: string; companyId: string; ahd: string; vapi: string; store: string; quarantine: string; vapiStore: string; paper: string; ink: string; tokens: Record<string, string> };

const inT = <T>(work: (ctx: Ctx) => Promise<T>) => db.inContext({ tenantId: t.tenantId }, work);
const post = (input: PostingInput, fromDocument = false) => inT((ctx) => ledger.post(ctx, input, { fromDocument }));
const refusal = (p: Promise<unknown>) => p.then(() => null, (e: Error & { cause?: Error }) => (e instanceof DomainError ? e.message : e.cause?.message || e.message));
const qtyOf = async (lot: { storageLocationId?: string; stockType?: string; batch?: string } = {}, itemId = t.paper) => {
  const rows = await inT((ctx) => ledger.balances(ctx, { itemId }));
  const row = rows.find((r) => r.storageLocationId === (lot.storageLocationId ?? t.store) && r.stockType === (lot.stockType ?? 'unrestricted') && r.batch === (lot.batch ?? ''));
  return row ? { quantity: row.quantity, value: row.value, rate: row.rate } : { quantity: 0, value: 0, rate: 0 };
};
const daysAgo = (n: number) => localToday('Asia/Kolkata', new Date(Date.now() - n * 864e5));

beforeAll(async () => {
  ({ app, http } = await startApp({ DEFAULT_TENANT_CODE: 'acme' }));
  owner = new Pool({ connectionString: inject('ownerUrl') });
  db = app.get(DbService);
  ledger = app.get(StockLedgerService);
});

afterAll(async () => {
  await app.close();
  await owner.end();
});

beforeEach(async () => {
  await owner.query(`truncate table ${(await owner.query(`select string_agg(quote_ident(tablename), ', ') as t from pg_tables where schemaname = 'public'`)).rows[0].t} restart identity cascade`);
  const [{ id: tenantId }] = (await owner.query(`insert into tenants (code, name) values ('acme', 'Acme') returning id`)).rows;
  const org = app.get(OrgService);
  const itemsService = app.get(ItemsService);
  const made = await db.inContext({ tenantId }, async (ctx) => {
    const c = await org.createCompany(ctx, { code: 'ACME', name: 'Acme' });
    const ahd = await org.createPlant(ctx, { companyId: c.id, code: 'AHD', name: 'Ahmedabad' });
    const vapi = await org.createPlant(ctx, { companyId: c.id, code: 'VAPI', name: 'Vapi' });
    const store = await org.createStorageLocation(ctx, { plantId: ahd.id, code: 'STORE', name: 'Main store' });
    const quarantine = await org.createStorageLocation(ctx, { plantId: ahd.id, code: 'QC', name: 'QC area', kind: 'quarantine' });
    const vapiStore = await org.createStorageLocation(ctx, { plantId: vapi.id, code: 'STORE', name: 'Vapi store' });
    const paper = await itemsService.create(ctx, { itemType: 'paper', attributes: { quality: 'Art Card', gsm: 300, mill: 'ITC', widthIn: 23, lengthIn: 36 } });
    const ink = await itemsService.create(ctx, { itemType: 'ink', name: 'Process Cyan' });
    return { companyId: c.id, ahd: ahd.id, vapi: vapi.id, store: store.id, quarantine: quarantine.id, vapiStore: vapiStore.id, paper: paper.id, ink: ink.id };
  });
  // Ravi may post stock at Ahmedabad only
  const hash = await bcrypt.hash('pw', 4);
  const [{ id: roleId }] = (await owner.query(`insert into roles (tenant_id, name, permissions) values ($1, 'Store', '{stock_post,stock_read}') returning id`, [tenantId])).rows;
  const [{ id: ravi }] = (await owner.query(`insert into users (tenant_id, user_name, name, password_hash) values ($1, 'ravi', 'Ravi', $2) returning id`, [tenantId, hash])).rows;
  await db.inContext({ tenantId }, (ctx) => app.get(AccessService).assignRole(ctx, { userId: ravi, roleId, plantId: made.ahd }));
  const ravisToken = (await http().post('/admin/auth/login').send({ userName: 'ravi', password: 'pw' })).body.accessToken;
  t = { tenantId, ...made, tokens: { ravi: ravisToken } };
});

const opening = (quantity: number, rate: number, extra: Partial<PostingInput['lines'][0]> = {}, postingDate?: string) => post({ postingDate, lines: [{ movementType: 'opening', itemId: t.paper, storageLocationId: t.store, quantity, rate, ...extra }] });
const issue = (quantity: number, extra: Partial<PostingInput['lines'][0]> = {}, postingDate?: string) => post({ postingDate, lines: [{ movementType: 'issue', itemId: t.paper, storageLocationId: t.store, quantity, ...extra }] });

describe('postings and values', () => {
  test('a posting is a numbered material document; balances follow; issues leave at the moving average', async () => {
    const first = await opening(1000, 9);
    expect(first).toMatchObject({ number: expect.stringMatching(/^MD-\d{4}-000001$/), status: 'posted', movements: [{ movementType: 'opening', quantity: 1000, value: 9000 }] });
    await opening(1000, 12); // average now (9000 + 12000) / 2000 = 10.5
    expect(await qtyOf()).toEqual({ quantity: 2000, value: 21000, rate: 10.5 });
    const out = await issue(400);
    expect(out.movements[0]).toMatchObject({ quantity: -400, value: -4200 });
    // The last of a lot takes all its value: nothing is left over by rounding
    await issue(1600);
    expect(await qtyOf()).toEqual({ quantity: 0, value: 0, rate: 0 });
    expect(await inT((ctx) => ledger.reconcile(ctx))).toEqual([]);
  });

  test('units: 5 Ream in = 2,500 Sheets at the Ream\'s price; Kg rounds to whole sheets', async () => {
    const res = await opening(5, 4500, { uom: 'Ream' });
    expect(res.movements[0]).toMatchObject({ quantity: 2500, value: 22500, entryQuantity: 5, entryUom: 'Ream' });
    const kg = await issue(10, { uom: 'kg' }); // 10 kg × 6.239948 sheets/kg = 62.4 → 62 sheets
    expect(kg.movements[0].quantity).toBe(-62);
    // 0.05 kg is 0.31 of a sheet: nothing to post
    expect(await refusal(issue(0.05, { uom: 'Kg' }))).toBe('Line 1: 0.05 Kg is less than one Sheets');
  });

  test('never below zero: a clear refusal with what is there; the database itself also refuses', async () => {
    await opening(100, 9);
    expect(await refusal(issue(150))).toBe('Not enough stock of Art Card - 300 GSM - ITC in Main store: 100 Sheets there, 150 needed');
    expect(await qtyOf()).toMatchObject({ quantity: 100 });
    // The app can't write a balance at all (they follow the ledger: 0199); the owner can't make one negative either
    expect(await refusal(inT((ctx) => ctx.tx.execute(`update stock_balances set quantity = -1` as never)))).toMatch(/permission denied/);
    expect(await refusal(owner.query(`update stock_balances set quantity = -1`))).toMatch(/stock_balances_not_negative/);
  });

  test('receipts and returns from production come from their documents; an opening needs its rate; a return from production takes the lot\'s rate', async () => {
    expect(await refusal(post({ lines: [{ movementType: 'receipt', itemId: t.paper, storageLocationId: t.store, quantity: 10, rate: 9 }] }))).toBe('Line 1: a goods receipt is posted from its document, not directly');
    expect(await refusal(opening(10, undefined as unknown as number))).toBe('Line 1: a opening stock needs its rate');
    await opening(100, 9);
    // A return from production only from its issue slip, so the job's MR counts it back (SAP: 262 against its order)
    expect(await refusal(post({ lines: [{ movementType: 'issue_return', itemId: t.paper, storageLocationId: t.store, quantity: 10 }] }))).toBe('Line 1: a return from production is posted from its document, not directly');
    const back = await post({ lines: [{ movementType: 'issue_return', itemId: t.paper, storageLocationId: t.store, quantity: 10 }] }, true);
    expect(back.movements[0]).toMatchObject({ quantity: 10, value: 90 });
  });
});

describe('back-dated postings', () => {
  test('an issue dated 3 days ago is checked at that date and at every later movement', async () => {
    await opening(100, 10, {}, daysAgo(5));
    await issue(80, {}, daysAgo(1)); // stock: 5 days ago 100, yesterday 20
    // 3 days ago there were 100, but taking 50 then leaves yesterday's issue of 80 without stock
    expect(await refusal(issue(50, {}, daysAgo(3)))).toMatch(/for this date: later movements already used it/);
    expect(await issue(20, {}, daysAgo(3))).toMatchObject({ postingDate: daysAgo(3) });
    expect(await qtyOf()).toMatchObject({ quantity: 0 });
    // The ledger is in date order with the lot's running balance
    const rows = await inT((ctx) => ledger.ledger(ctx, { itemId: t.paper }));
    expect(rows.map((r) => [r.postingDate, r.quantity, r.balance])).toEqual([[daysAgo(5), 100, 100], [daysAgo(3), -20, 80], [daysAgo(1), -80, 0]]);
  });

  test('repost (ERPNext: Repost Item Valuation): a back-dated receipt values again the issues after it; the old values are kept', async () => {
    await opening(100, 10, {}, daysAgo(5));
    const out = await issue(50, {}, daysAgo(1)); // at 10: −500
    expect(out.movements[0].value).toBe(-500);
    // 3 days ago 100 more at 20 came in: on that date the lot held 200 worth 3,000 (15 each), so yesterday's 50 left at 750
    const late = await opening(100, 20, {}, daysAgo(3));
    expect(late.movements[0].value).toBe(2000);
    expect((await inT((ctx) => ledger.get(ctx, out.id))).movements[0].value).toBe(-750);
    expect(await qtyOf()).toEqual({ quantity: 150, value: 2250, rate: 15 });
    const kept = await owner.query(`select old_value::float as old, new_value::float as new, cause_doc_id from stock_value_reposts`);
    expect(kept.rows).toEqual([{ old: -500, new: -750, cause_doc_id: late.id }]);
    expect(await inT((ctx) => ledger.reconcile(ctx))).toEqual([]);
    // The app still can't change a movement itself: only the repost does, through its function
    expect(await refusal(inT((ctx) => ctx.tx.execute(`update stock_movements set value = 0` as never)))).toMatch(/permission denied/);
  });

  test('a back-dated issue leaves at that date\'s rate, not today\'s', async () => {
    await opening(100, 10, {}, daysAgo(5));
    await opening(100, 20, {}, daysAgo(1)); // today the lot is worth 15 each; 3 days ago 10
    const out = await issue(50, {}, daysAgo(3));
    expect(out.movements[0].value).toBe(-500);
    expect(await qtyOf()).toEqual({ quantity: 150, value: 2500, rate: 16.666667 });
    expect((await owner.query(`select count(*)::int as n from stock_value_reposts`)).rows[0].n).toBe(0);
  });

  test('the change follows the stock: a transfer after the date moves the new value into the other place, and its issue there too', async () => {
    await opening(100, 10, {}, daysAgo(5));
    const moved = await post({ postingDate: daysAgo(2), lines: [{ movementType: 'transfer', itemId: t.paper, storageLocationId: t.store, quantity: 50, toStorageLocationId: t.vapiStore }] });
    const used = await issue(20, { storageLocationId: t.vapiStore }, daysAgo(1));
    expect(used.movements[0].value).toBe(-200);
    await opening(100, 40, {}, daysAgo(3)); // 3 days ago: 200 worth 5,000 (25 each)
    expect((await inT((ctx) => ledger.get(ctx, moved.id))).movements.map((m) => m.value)).toEqual([-1250, 1250]);
    expect((await inT((ctx) => ledger.get(ctx, used.id))).movements[0].value).toBe(-500);
    expect(await qtyOf({ storageLocationId: t.vapiStore })).toEqual({ quantity: 30, value: 750, rate: 25 });
    expect(await qtyOf()).toEqual({ quantity: 150, value: 3750, rate: 25 });
    expect(await inT((ctx) => ledger.reconcile(ctx))).toEqual([]);
  });

  test('a reversal follows what it reverses; a value given (a receipt\'s rate) is never changed', async () => {
    await opening(100, 10, {}, daysAgo(5));
    const out = await issue(40, {}, daysAgo(2));
    const back = await inT((ctx) => ledger.reverse(ctx, out.id, 'issued by mistake'));
    expect(back.movements[0].value).toBe(400);
    const later = await opening(10, 99, {}, daysAgo(1));
    await opening(100, 30, {}, daysAgo(3)); // 3 days ago: 200 worth 4,000 (20 each)
    expect((await inT((ctx) => ledger.get(ctx, out.id))).movements[0].value).toBe(-800);
    expect((await inT((ctx) => ledger.get(ctx, back.id))).movements[0].value).toBe(800);
    expect((await inT((ctx) => ledger.get(ctx, later.id))).movements[0].value).toBe(990);
    expect(await qtyOf()).toEqual({ quantity: 210, value: 4990, rate: 23.761905 });
  });

  test('an issue before any stock existed is refused, even though there is stock now', async () => {
    await opening(100, 10);
    expect(await refusal(issue(10, {}, daysAgo(2)))).toMatch(/Not enough stock of .* 0 Sheets there, 10 needed/);
  });

  test('Stock Settings (ERPNext): Freeze Stocks Older Than (Days), 62 by default, and Stock Frozen Up To; the right to edit frozen stock passes both', async () => {
    const today = localToday('Asia/Kolkata');
    const back = (n: number) => localToday('UTC', new Date(Date.parse(`${today}T00:00:00Z`) - n * 864e5));
    expect(await refusal(opening(100, 10, {}, back(62)))).toBe(`Stock transactions 62 days old or older are frozen (Freeze Stocks Older Than 62 days). Only a user with the right to edit frozen stock (stock_frozen_edit) may post on ${back(62)}`);
    expect(await opening(100, 10, {}, back(61))).toMatchObject({ postingDate: back(61) });
    await inT((ctx) => app.get(SettingsService).set(ctx, FROZEN_UPTO_DAYS, 0, { companyId: t.companyId }));
    expect(await opening(100, 10, {}, back(400))).toMatchObject({ postingDate: back(400) });
    await inT((ctx) => app.get(SettingsService).set(ctx, FROZEN_UPTO, back(10), { companyId: t.companyId }));
    expect(await refusal(opening(100, 10, {}, back(10)))).toBe(`Stock transactions on or before ${back(10)} are frozen (Stock Frozen Up To). Only a user with the right to edit frozen stock (stock_frozen_edit) may post on ${back(10)}`);
    expect(await opening(100, 10, {}, back(9))).toMatchObject({ postingDate: back(9) });
    expect((await inT((ctx) => ledger.frozenOf(ctx, t.companyId))).openFrom).toBe(back(9));
  });
});

describe('transfers, quality stock, reversals', () => {
  test('quality inspection → unrestricted (QC release) and between plants, values travel with the stock', async () => {
    await opening(500, 10, { stockType: 'quality', storageLocationId: t.quarantine, batch: 'QC-GRN-1' });
    expect(await refusal(issue(10, { storageLocationId: t.quarantine, batch: 'QC-GRN-1' }))).toMatch(/0 Sheets there/); // not unrestricted
    // Quality stock is never issued, nor scrapped or released by a posting of no document: only its QC releases it
    expect(await refusal(issue(10, { storageLocationId: t.quarantine, batch: 'QC-GRN-1', stockType: 'quality' }))).toBe('Line 1: Art Card - 300 GSM - ITC is in quality inspection: it is issued once its QC accepts it');
    const release = { lines: [{ movementType: 'transfer', itemId: t.paper, storageLocationId: t.quarantine, batch: 'QC-GRN-1', stockType: 'quality', quantity: 500, toStorageLocationId: t.store, toStockType: 'unrestricted', toBatch: 'GRN-1' }] };
    expect(await refusal(post(release))).toMatch(/^Line 1: Art Card - 300 GSM - ITC is in quality inspection: it leaves only through its own document/);
    expect(await refusal(post({ lines: [{ movementType: 'scrap', itemId: t.paper, storageLocationId: t.quarantine, batch: 'QC-GRN-1', stockType: 'quality', quantity: 1 }] }))).toMatch(/is in quality inspection: it leaves only through its own document/);
    // As the GRN's QC posts it
    await post(release, true);
    expect(await qtyOf({ batch: 'GRN-1' })).toEqual({ quantity: 500, value: 5000, rate: 10 });
    await post({ lines: [{ movementType: 'transfer', itemId: t.paper, storageLocationId: t.store, batch: 'GRN-1', quantity: 200, toStorageLocationId: t.vapiStore }] });
    expect(await qtyOf({ storageLocationId: t.vapiStore, batch: 'GRN-1' })).toEqual({ quantity: 200, value: 2000, rate: 10 });
    expect(await refusal(post({ lines: [{ movementType: 'transfer', itemId: t.paper, storageLocationId: t.store, batch: 'GRN-1', quantity: 1 }] }))).toBe('Line 1: a transfer needs another storage location, stock type, batch or owner');
  });

  test('a reversal books the exact opposite at the posted values, once; refused when the stock was used since', async () => {
    const receipt = await opening(100, 9);
    await opening(100, 15); // average 12
    const used = await issue(150);
    // Reversing the first opening would take 100 out of the 50 left
    expect(await refusal(inT((ctx) => ledger.reverse(ctx, receipt.id, 'entered twice')))).toMatch(/50 Sheets there, 100 needed/);
    const reversal = await inT((ctx) => ledger.reverse(ctx, used.id, 'issued to the wrong job'));
    expect(reversal.movements[0]).toMatchObject({ quantity: 150, value: 1800 });
    expect(reversal.reversalOf).toBe(used.id);
    expect(await qtyOf()).toEqual({ quantity: 200, value: 2400, rate: 12 });
    expect(await refusal(inT((ctx) => ledger.reverse(ctx, used.id, 'again')))).toMatch(/is already reversed/);
    expect(await refusal(inT((ctx) => ledger.reverse(ctx, reversal.id, 'undo')))).toMatch(/is itself a reversal/);
    expect(await refusal(inT((ctx) => ledger.reverse(ctx, receipt.id, '')))).toBe('A reason is required to reverse a stock posting');
    // The ledger lines themselves can't be changed or deleted by the app
    expect(await refusal(inT((ctx) => ctx.tx.execute(`delete from stock_movements` as never)))).toMatch(/permission denied/);
    expect(await inT((ctx) => ledger.reconcile(ctx))).toEqual([]);
  });
});

describe('reversal into a lot whose average moved', () => {
  test('reversing the receipt that empties a lot takes the lot\'s remaining value: balances always equal their movements', async () => {
    const first = await opening(100, 10);
    await opening(100, 20); // 200 sheets worth 3000 (15 each)
    await issue(100); // out at 15: 100 left worth 1500
    // Reversing the first receipt (posted at 1000) empties the lot, which is worth 1500 now
    const reversal = await inT((ctx) => ledger.reverse(ctx, first.id, 'entered by mistake'));
    expect(reversal.movements[0]).toMatchObject({ quantity: -100, value: -1500 });
    expect(await qtyOf()).toEqual({ quantity: 0, value: 0, rate: 0 });
    expect(await inT((ctx) => ledger.reconcile(ctx))).toEqual([]);
  });
});

describe('safety', () => {
  test('the same posting sent twice (same key) is posted once', async () => {
    const a = await post({ idempotencyKey: 'opening:paper:1', lines: [{ movementType: 'opening', itemId: t.paper, storageLocationId: t.store, quantity: 100, rate: 9 }] });
    const b = await post({ idempotencyKey: 'opening:paper:1', lines: [{ movementType: 'opening', itemId: t.paper, storageLocationId: t.store, quantity: 100, rate: 9 }] });
    expect(b.id).toBe(a.id);
    expect(await qtyOf()).toMatchObject({ quantity: 100 });
  });

  test('ten people issuing at the same moment can never take more than there is', async () => {
    await opening(100, 10);
    const results = await Promise.allSettled(Array.from({ length: 10 }, () => issue(15)));
    const done = results.filter((r) => r.status === 'fulfilled').length;
    expect(done).toBe(6); // 6 × 15 = 90; the 7th would need 105
    // The others were refused for lack of stock (not by a deadlock or a lost update)
    const reasons = results.filter((r): r is PromiseRejectedResult => r.status === 'rejected').map((r) => (r.reason as Error).message);
    expect(reasons).toHaveLength(4);
    reasons.forEach((m) => expect(m).toMatch(/^Not enough stock of Art Card - 300 GSM - ITC in Main store: 10 Sheets there, 15 needed$/));
    expect(await qtyOf()).toMatchObject({ quantity: 10 });
    expect(await inT((ctx) => ledger.reconcile(ctx))).toEqual([]);
  });

  test('rights by plant through the API: Ravi posts at Ahmedabad, not at Vapi; he sees only Ahmedabad stock', async () => {
    const asRavi = (path: string, body?: object) => (body ? http().post(`/admin/stock${path}`).send(body) : http().get(`/admin/stock${path}`)).set('Authorization', `Bearer ${t.tokens.ravi}`);
    await opening(10, 9);
    // A direct posting is a transfer only (moving or blocking stock in place: no document posts it)
    const ok = await asRavi('/postings', { lines: [{ movementType: 'transfer', itemId: t.paper, storageLocationId: t.store, quantity: 4, toStorageLocationId: t.quarantine, toStockType: 'blocked' }] });
    expect(ok.body).toMatchObject({ status: true, message: 'Stock posted' });
    await post({ lines: [{ movementType: 'opening', itemId: t.paper, storageLocationId: t.vapiStore, quantity: 50, rate: 9 }] });
    const refused = await asRavi('/postings', { lines: [{ movementType: 'transfer', itemId: t.paper, storageLocationId: t.vapiStore, quantity: 5, toStockType: 'blocked' }] });
    expect([refused.status, refused.body.message]).toEqual([403, 'You do not have the right to post stock for this company / plant (stock_post)']);
    const seen = (await asRavi(`/balances?itemId=${t.paper}`)).body.data;
    expect(seen.map((r: { location: string; quantity: number }) => [r.location, r.quantity])).toEqual([['Main store', 6], ['QC area', 4]]);
  });

  test('opening stock, an issue and scrap are never posted directly (ERPNext comparison 2026-12-01): each has its document and its approval', async () => {
    const asRavi = (body: object) => http().post('/admin/stock/postings').send(body).set('Authorization', `Bearer ${t.tokens.ravi}`);
    await opening(10, 9);
    const said = async (line: object) => { const r = await asRavi({ lines: [line] }); return [r.status, r.body.message]; };
    expect(await said({ movementType: 'opening', itemId: t.paper, storageLocationId: t.store, quantity: 10, rate: 9 }))
      .toEqual([422, 'Line 1: opening stock is not posted directly: enter it as a Stock Reconciliation of purpose Opening Stock (with its valuation rate), which is approved before it posts']);
    expect(await said({ movementType: 'issue', itemId: t.paper, storageLocationId: t.store, quantity: 1 })).toEqual([422, 'Line 1: issue to production is not posted directly: issue it against its MR (Material Issue)']);
    expect(await said({ movementType: 'scrap', itemId: t.paper, storageLocationId: t.store, quantity: 1 }))
      .toEqual([422, 'Line 1: scrap is not posted directly: take it out with a Stock Entry of type Material Issue, which is approved before it posts']);
    // Nor claims a document line
    const sourced = await asRavi({ lines: [{ movementType: 'transfer', itemId: t.paper, storageLocationId: t.store, quantity: 1, toStockType: 'blocked', source: { docType: 'GRN', lineId: randomUUID() } }] });
    expect([sourced.status, sourced.body.message]).toEqual([422, 'A direct stock posting is not linked to a document line: post it from that document instead']);
    expect(await qtyOf()).toMatchObject({ quantity: 10 });
  });
});

describe('special stock (a Job Card\'s work in process)', () => {
  test('free paper moved into a job\'s stock is its own lot, never usable for others; used up by the job, put back by reversal', async () => {
    const job = randomUUID();
    const wip = await inT((ctx) => app.get(OrgService).createStorageLocation(ctx, { plantId: t.ahd, code: 'WIP', name: 'Production floor', kind: 'production' }));
    await opening(1000, 5);
    // Issued to the job's work in process: a transfer from the free store lot into the job's own lot on the floor
    const moved = await post({ lines: [{ movementType: 'transfer', itemId: t.paper, storageLocationId: t.store, quantity: 400, toStorageLocationId: wip.id, toSpecialStock: 'job', toSpecialRef: job }] });
    const lots = async (freeOnly = false) => (await inT((ctx) => ledger.balances(ctx, { itemId: t.paper, freeOnly })))
      .map((l) => [l.storageLocationId === wip.id ? 'floor' : 'store', l.specialStock, l.specialRef, l.quantity, l.value]);
    expect(await lots()).toEqual([['store', '', NIL_REF, 600, 3000], ['floor', 'job', job, 400, 2000]]);
    expect(await lots(true)).toEqual([['store', '', NIL_REF, 600, 3000]]);
    // The floor is a usable kind of location, but the job's paper is not usable stock: MRs reserve only the free 600
    expect(await inT((ctx) => app.get(ReservationService).usableOnHand(ctx, t.paper, t.ahd))).toBe(600);
    // Nobody takes it as free stock from the floor
    expect(await refusal(issue(10, { storageLocationId: wip.id }))).toMatch(/^Not enough stock of .+ in Production floor: 0 \S+ there, 10 needed$/);
    // The job uses 300 of it, at its rate; more than it has is refused, said as the job's stock
    const used = await post({ lines: [{ movementType: 'issue', itemId: t.paper, storageLocationId: wip.id, quantity: 300, specialStock: 'job', specialRef: job }] });
    expect(used.movements.map((m) => [m.specialStock, m.specialRef, m.quantity, m.value])).toEqual([['job', job, -300, -1500]]);
    expect(await refusal(post({ lines: [{ movementType: 'issue', itemId: t.paper, storageLocationId: wip.id, quantity: 200, specialStock: 'job', specialRef: job }] })))
      .toMatch(/^Not enough stock of .+ in Production floor \(job stock\): 100 \S+ there, 200 needed$/);
    // The transfer is not reversed while the job has used its paper; the use first, then the transfer: all back in the store
    expect(await refusal(inT((ctx) => ledger.reverse(ctx, moved.id, 'issued by mistake')))).toMatch(/^Not enough stock of .+ in Production floor \(job stock\)/);
    await inT((ctx) => ledger.reverse(ctx, used.id, 'not used after all'));
    await inT((ctx) => ledger.reverse(ctx, moved.id, 'issued by mistake'));
    expect(await lots()).toEqual([['store', '', NIL_REF, 1000, 5000]]);
    expect(await inT((ctx) => ledger.reconcile(ctx))).toEqual([]);
  });

  test('special stock names its owner; free stock names none; only job, vendor and order', async () => {
    await opening(100, 5);
    const line = (extra: Partial<PostingInput['lines'][0]>) => post({ lines: [{ movementType: 'transfer', itemId: t.paper, storageLocationId: t.store, quantity: 1, toStorageLocationId: t.quarantine, ...extra }] });
    expect(await refusal(line({ toSpecialStock: 'job' }))).toBe('job stock names its owner (the Job Card)');
    expect(await refusal(line({ toSpecialStock: 'vendor', toSpecialRef: NIL_REF }))).toBe('vendor stock names its owner (the supplier)');
    expect(await refusal(line({ toSpecialStock: 'consignment', toSpecialRef: randomUUID() }))).toBe('Special stock is one of: job, vendor, order (or none: free stock), not "consignment"');
    expect(await refusal(line({ specialRef: randomUUID() }))).toBe('Free stock names no owner');
  });
});
