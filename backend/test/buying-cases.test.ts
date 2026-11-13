/**
 * One MR flow, many buying cases (owner 2026-11-11): the item master decides how a short MR line is bought. An item
 * bought for the job (paper; the Store tick) goes to an RFQ from its MR; an item bought for stock (inks, glue: the Floor
 * tick, or a Buying Type of common stock / replenishment) holds what stock has and its shortage is on the Low stock
 * list, never an RFQ of its own; job-specific wins over the Floor tick. The Release check says where it is bought; the
 * supplier's PO adds the same item's lines into one; the RFQ list says when an item waits on several MRs.
 */
import { randomUUID } from 'node:crypto';
import type { INestApplication } from '@nestjs/common';
import { Pool } from 'pg';
import { afterAll, beforeAll, beforeEach, describe, expect, inject, test } from 'vitest';
import { DocumentService } from '../src/core/documents/documents.service';
import { readyCheckOf } from '../src/modules/manufacturing/domain/ready-check';
import { FLOOR_USE_AT_ENTRY, MaterialIssueService } from '../src/modules/stock/material-issue.service';
import { MrService } from '../src/modules/stock/mr.service';
import { SettingsService } from '../src/core/settings/settings.service';
import { StockLedgerService } from '../src/modules/stock/stock-ledger.service';
import { PlanningPolicyService } from '../src/modules/stock/planning-policy.service';
import { ReorderService } from '../src/modules/stock/reorder.service';
import { mergedForSupplier } from '../src/integration/pdf/document-pdf.service';
import { waitingRows } from '../src/compat/inventory/rfq/old-rfq';
import { buyingSetup, inDays, registerTestJob } from './fixtures/purchasing';
import { startApp } from './helpers';

let app: INestApplication;
let http: Awaited<ReturnType<typeof startApp>>['http'];
let owner: Pool;
let s: Awaited<ReturnType<typeof buyingSetup>>;
const mrs = () => app.get(MrService);

beforeAll(async () => {
  ({ app, http } = await startApp({ DEFAULT_TENANT_CODE: 'acme' }));
  owner = new Pool({ connectionString: inject('ownerUrl') });
  registerTestJob(app);
});
afterAll(async () => { await owner.end(); await app.close(); });
beforeEach(async () => {
  await owner.query('truncate tenants cascade');
  s = await buyingSetup(app, owner, http);
});

/** A job's MR as the Job Card makes it, approved with the review off */
const jobMr = async (itemId: string, quantity: number, uom: string) => s.inT(async (ctx) => {
  const job = randomUUID();
  await app.get(DocumentService).register(ctx, { id: job, docType: 'TJOB', companyId: s.t.companyId, plantId: s.t.ahd });
  const id = randomUUID();
  await app.get(DocumentService).register(ctx, { id, docType: 'JMD', companyId: s.t.companyId, plantId: s.t.ahd, number: `JMD-${id.slice(0, 6)}` });
  await mrs().syncDemand(ctx, { id, companyId: s.t.companyId, plantId: s.t.ahd, jobDocId: job, requiredBy: inDays(14), lines: [{ itemId, quantity, uom, specification: 'Test job' }] });
  await app.get(DocumentService).transition(ctx, { id, action: 'request' });
  await app.get(DocumentService).transition(ctx, { id, action: 'approve' });
  return mrs().get(ctx, id);
});
const refusalOf = (p: Promise<unknown>) => p.then(() => null, (e: Error) => e.message);
const figuresOf = async (mrId: string) => (await s.inT((ctx) => mrs().figures(ctx, mrId)))[0].figures;
const policy = (itemId: string, buyingType: string) => s.inT(async (ctx) => app.get(PlanningPolicyService).save(ctx, undefined, { companyId: s.t.companyId, itemId, buyingType, effectiveFrom: inDays(0) } as never));
const floor = (itemId: string) => owner.query(`update items set stock_section = 'floor' where id = $1`, [itemId]);
const lowItems = async () => (await s.inT((ctx) => app.get(ReorderService).low(ctx, 'all', { companyId: s.t.companyId }))).rows.map((r) => r.itemId);

describe('the item master decides how a short line is bought', () => {
  test('bought for the job (the Store tick, paper): its shortage goes to an RFQ from its MR, not the Low stock list', async () => {
    const mr = await jobMr(s.t.paper, 100, 'Sheets');
    expect(await figuresOf(mr.id)).toMatchObject({ toRfq: 100, onBuyingList: 0 });
    expect(await lowItems()).not.toContain(s.t.paper);
  });

  test('bought for stock (the Floor tick, ink): it holds what stock has, its shortage is on the Low stock list, no RFQ', async () => {
    await floor(s.t.ink);
    const mr = await jobMr(s.t.ink, 2, 'Kg');
    expect(await figuresOf(mr.id)).toMatchObject({ toRfq: 0, onBuyingList: 2 });
    expect(await lowItems()).toContain(s.t.ink);
  });

  test('a Buying Type wins over the tick: common stock on a store item buys for stock; job-specific on a floor item buys for the job', async () => {
    await policy(s.t.paper, 'common_stock');
    expect(await figuresOf((await jobMr(s.t.paper, 100, 'Sheets')).id)).toMatchObject({ toRfq: 0, onBuyingList: 100 });
    expect(await lowItems()).toContain(s.t.paper);
    await floor(s.t.ink);
    await policy(s.t.ink, 'job_specific');
    expect(await figuresOf((await jobMr(s.t.ink, 2, 'Kg')).id)).toMatchObject({ toRfq: 2, onBuyingList: 0 });
    expect(await lowItems()).not.toContain(s.t.ink);
  });
});

describe('where it is bought is said', () => {
  const base = { artworks: [], tools: [], mr: { number: 'JMD-1', status: 'approved', stockComplete: false }, paper: null, output: [], notes: [], planBlocks: [], demand: null, hold: null, unpriced: { names: [], block: false } };
  test('the Release check names an item bought for stock and where to buy it', () => {
    const check = readyCheckOf({ ...base, short: [{ name: 'Cyan', short: 0.04, uom: 'Kg', forStock: true }, { name: 'Film', short: 2, uom: 'Kg', forStock: false }] } as never);
    const line = check.items.find((i: { key: string }) => i.key === 'materials') as { state: string; detail: string };
    expect(line.state).toBe('block');
    expect(line.detail).toMatch(/^Short: Cyan 0\.04 Kg, Film 2 Kg\. Cyan: bought for stock, on the Low stock list \(MR page\): create an MR for stock$/);
  });

  test('the supplier\'s PO adds the same item\'s lines into one; different items of one name never', () => {
    const line = (itemId: string, quantity: number) => ({ itemId, itemName: 'FBB - 350 GSM', uom: 'Sheets', rate: 9.5, gstPercent: 12, discountPercent: 0, quantity, taxableAmount: quantity * 9.5 });
    const merged = mergedForSupplier([line('a', 1200), line('a', 2100), line('b', 500)]);
    expect(merged.map((l) => [l.itemId, l.quantity, l.taxableAmount])).toEqual([['a', 3300, 31350], ['b', 500, 4750]]);
    expect(mergedForSupplier([line('a', 100), { ...line('a', 100), rate: 10, taxableAmount: 1000 }])).toHaveLength(2);
  });

  test('the RFQ list says when an item waits on several MRs, with the total', () => {
    const w = (mrId: string, mrNumber: string, itemId: string, toBuy: number) => ({ mrLineId: randomUUID(), mrId, mrNumber, mrType: 'job', lineNo: 1, itemType: 'paper', itemName: 'FBB - 350 GSM', toBuy, inRfq: 0, requiredBy: null, urgency: 'normal', sentForRfqAt: null, reorderOf: null, itemId, uom: 'Sheets' });
    const rows = waitingRows([w('m1', 'JMD-1', 'a', 1200), w('m2', 'JMD-2', 'a', 2100), w('m3', 'JMD-3', 'b', 500)]);
    const of = (n: string) => rows.find((r) => (r.materialRequisition as { requisitionNo: string }).requisitionNo === n) as { alsoOn: unknown[] };
    expect(of('JMD-1').alsoOn).toEqual([{ itemName: 'FBB - 350 GSM', mrs: ['JMD-2'], total: 3300, unit: 'Sheets', count: 2 }]);
    expect(of('JMD-3').alsoOn).toEqual([]);
  });
});

describe('floor stock is used at the Production Entry, not issued (owner 2026-11-11)', () => {
  const issues = () => app.get(MaterialIssueService);
  const stock = (itemId: string, quantity: number) => s.inT((ctx) => app.get(StockLedgerService).post(ctx, { lines: [{ movementType: 'opening', itemId, storageLocationId: s.t.store, quantity, rate: 1 }] }));
  const on = () => s.inT((ctx) => app.get(SettingsService).set(ctx, FLOOR_USE_AT_ENTRY, true));
  const issue = (mrId: string, mrLineId: string, quantity: number) => s.inT(async (ctx) => issues().create(ctx, { mrId, issuedTo: s.t.users.ravi.id, lines: [{ mrLineId, quantity }] } as never));

  test('switched on, an ink on a job\'s MR is marked used at entry and refused on a slip; the job\'s paper is issued', async () => {
    await on();
    await floor(s.t.ink);
    await stock(s.t.ink, 5);
    await stock(s.t.paper, 100);
    const ink = await jobMr(s.t.ink, 2, 'Kg');
    const paper = await jobMr(s.t.paper, 100, 'Sheets');
    const places = await s.inT((ctx) => issues().placesFor(ctx, ink.id));
    expect(places.map((p) => p.atEntry)).toEqual([true]);
    expect(await refusalOf(issue(ink.id, ink.lines[0].id, 2))).toBe('"Process Cyan" is floor stock: what the job uses is recorded at its Production Entry, not issued');
    // Still held for the job: Release checks it
    expect((await figuresOf(ink.id)).reserved).toBe(2);
    expect((await s.inT((ctx) => issues().placesFor(ctx, paper.id))).map((p) => p.atEntry)).toEqual([false]);
    expect((await issue(paper.id, paper.lines[0].id, 100)).status).toBe('draft');
  });

  test('switched off (the default of these tests), floor stock is issued as before', async () => {
    await floor(s.t.ink);
    await stock(s.t.ink, 5);
    const ink = await jobMr(s.t.ink, 2, 'Kg');
    expect((await s.inT((ctx) => issues().placesFor(ctx, ink.id))).map((p) => p.atEntry)).toEqual([false]);
    expect((await issue(ink.id, ink.lines[0].id, 2)).status).toBe('draft');
  });
});
