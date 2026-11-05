/**
 * A job MR's To RFQ is the net requirement (owner 2026-11-05; SAP: stock and receipts first, then lot size, then rounding):
 * what stock holds is held; what a PO or RFQ already coming covers, an advance purchase's too, is not bought again; only
 * the rest goes to RFQ from the MR, in the item's lot. Worked out from the documents, in the same queue as the holds.
 */
import type { INestApplication } from '@nestjs/common';
import { Pool } from 'pg';
import { afterAll, beforeAll, beforeEach, describe, expect, inject, test } from 'vitest';
import { randomUUID } from 'node:crypto';
import { DocumentService } from '../src/core/documents/documents.service';
import { ItemsService } from '../src/modules/masters/items.service';
import { MrService } from '../src/modules/stock/mr.service';
import { StockLedgerService } from '../src/modules/stock/stock-ledger.service';
import { RfqService } from '../src/modules/purchasing/rfq.service';
import { buyingSetup, registerTestJob } from './fixtures/purchasing';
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
const rfqs = () => app.get(RfqService);
const inDays = (n: number) => new Date(Date.now() + n * 864e5).toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' });
const review = async (id: string) => {
  const mr = await s.inT((ctx) => mrs().get(ctx, id));
  await s.inT(async (ctx) => mrs().review(ctx, await s.who('meena'), id, mr.lines.map((l) => ({ lineId: l.id, decision: 'approve' as const }))), 'meena');
  return mr;
};
/** An approved job MR for this much ink, nothing else on it */
const jobMr = async (quantity: number) => {
  const jobId = await s.inT(async (ctx) => { const id = randomUUID(); await app.get(DocumentService).register(ctx, { id, docType: 'TJOB', companyId: s.t.companyId, plantId: s.t.ahd }); return id; });
  const mr = await s.inT((ctx) => mrs().create(ctx, { mrType: 'job', plantId: s.t.ahd, jobDocId: jobId, lines: [{ itemId: s.t.ink, quantity }] }), 'ravi');
  await s.inT((ctx) => mrs().submit(ctx, mr.id), 'ravi');
  await review(mr.id);
  await s.inT(async (ctx) => mrs().sendForRfq(ctx, await s.who('meena'), mr.id), 'meena').catch(() => null);
  return s.inT((ctx) => mrs().get(ctx, mr.id));
};
/** An advance purchase of this much ink, on an RFQ */
const advanceOnRfq = async (quantity: number) => {
  const mr = await s.inT((ctx) => mrs().create(ctx, { mrType: 'advance', plantId: s.t.ahd, purposeCategory: 'bulk_discount', purpose: 'for the floor', lines: [{ itemId: s.t.ink, quantity }] }), 'ravi');
  await s.inT((ctx) => mrs().submit(ctx, mr.id), 'ravi');
  const got = await review(mr.id);
  await s.inT(async (ctx) => mrs().sendForRfq(ctx, await s.who('meena'), mr.id), 'meena');
  return s.inT(async (ctx) => rfqs().create(ctx, { plantId: s.t.ahd, lines: [{ mrLineId: got.lines[0].id }], suppliers: [s.t.local], paymentTerms: 'net_30', quoteDeadline: inDays(5) }, await s.who('nita')), 'nita');
};
const figures = async (id: string) => (await s.inT((ctx) => mrs().figures(ctx, id)))[0].figures;
const stock = (quantity: number) => s.inT(async (ctx) => app.get(StockLedgerService).post(ctx, { lines: [{ movementType: 'opening', itemId: s.t.ink, storageLocationId: s.t.store, quantity, rate: 400 }], reason: 'opening' }, { actor: await s.who('ravi') }), 'ravi');

describe('what a job MR line asks to buy', () => {
  test('in stock: held, nothing to buy', async () => {
    await stock(10);
    expect(await figures((await jobMr(5)).id)).toMatchObject({ reserved: 5, short: 0, coming: 0, toRfq: 0 });
  });

  test('nothing in stock, nothing coming: all of it goes to RFQ from the MR', async () => {
    expect(await figures((await jobMr(5)).id)).toMatchObject({ reserved: 0, short: 5, coming: 0, toRfq: 5 });
  });

  test('an advance purchase already coming covers it: no RFQ, and the line says what covers it', async () => {
    const rfq = await advanceOnRfq(50);
    const f = await figures((await jobMr(5)).id);
    expect(f).toMatchObject({ short: 5, coming: 5, toRfq: 0 });
    expect(f.comingOn).toEqual([rfq.number]);
  });

  test('part covered: only what is left goes to RFQ', async () => {
    await advanceOnRfq(3);
    expect(await figures((await jobMr(5)).id)).toMatchObject({ coming: 3, toRfq: 2 });
  });

  test('two jobs share what is coming in the holds queue: the first is covered, the second buys the rest', async () => {
    await advanceOnRfq(7);
    const a = await jobMr(5); const b = await jobMr(5);
    expect(await figures(a.id)).toMatchObject({ coming: 5, toRfq: 0 });
    expect(await figures(b.id)).toMatchObject({ coming: 2, toRfq: 3 });
  });

  test('the cover goes away: the line goes back to RFQ by itself', async () => {
    const rfq = await advanceOnRfq(50);
    const job = await jobMr(5);
    expect((await figures(job.id)).toRfq).toBe(0);
    await s.inT((ctx) => rfqs().cancel(ctx, rfq.id, 'not buying this now'), 'nita');
    expect(await figures(job.id)).toMatchObject({ coming: 0, toRfq: 5 });
  });

  test('a covered line can not be put on an RFQ: nothing is bought twice', async () => {
    const job = await jobMr(5);
    await advanceOnRfq(50);
    await expect(s.inT(async (ctx) => rfqs().create(ctx, { plantId: s.t.ahd, lines: [{ mrLineId: job.lines[0].id }], suppliers: [s.t.local], paymentTerms: 'net_30', quoteDeadline: inDays(5) }, await s.who('nita')), 'nita')).rejects.toThrow(/nothing left to ask/);
  });

  test("a floor item is asked in its lot, its Reorder Quantity; the rest of that buy covers the next job's line", async () => {
    await s.inT((ctx) => app.get(ItemsService).update(ctx, s.t.ink, { stockSection: 'floor' }));
    await owner.query(`insert into item_reorder_rules (tenant_id, company_id, item_id, reorder_level, reorder_qty, lead_time_days) values ($1, $2, $3, 1, 20, 7)`, [s.t.tenantId, s.t.companyId, s.t.ink]);
    const a = await jobMr(5);
    const made = await s.inT(async (ctx) => rfqs().create(ctx, { plantId: s.t.ahd, lines: [{ mrLineId: a.lines[0].id }], suppliers: [s.t.local], paymentTerms: 'net_30', quoteDeadline: inDays(5) }, await s.who('nita')), 'nita');
    expect(made.lines[0].quantity).toBe(20);
    expect(await figures(a.id)).toMatchObject({ inRfq: 20, toRfq: 0 });
    expect(await figures((await jobMr(5)).id)).toMatchObject({ coming: 5, toRfq: 0 });
  });

  test('a Store Inventory item stays at the exact shortage, whatever its Reorder Quantity', async () => {
    await s.inT((ctx) => app.get(ItemsService).update(ctx, s.t.ink, { stockSection: 'store' }));
    await owner.query(`insert into item_reorder_rules (tenant_id, company_id, item_id, reorder_level, reorder_qty, lead_time_days) values ($1, $2, $3, 1, 20, 7)`, [s.t.tenantId, s.t.companyId, s.t.ink]);
    const a = await jobMr(5);
    const made = await s.inT(async (ctx) => rfqs().create(ctx, { plantId: s.t.ahd, lines: [{ mrLineId: a.lines[0].id }], suppliers: [s.t.local], paymentTerms: 'net_30', quoteDeadline: inDays(5) }, await s.who('nita')), 'nita');
    expect(made.lines[0].quantity).toBe(5);
  });
});
