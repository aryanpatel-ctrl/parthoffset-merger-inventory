/**
 * A job MR's To RFQ is the net requirement (owner 2026-11-05; SAP: stock and receipts first, then lot size, then rounding):
 * what stock holds is held; what a PO or RFQ already coming covers, an advance purchase's too, is not bought again; only
 * the rest goes to RFQ from the MR, in the item's lot. Worked out from the documents, in the same queue as the holds.
 */
import type { INestApplication } from '@nestjs/common';
import { Pool } from 'pg';
import { afterAll, beforeAll, beforeEach, describe, expect, inject, test, vi } from 'vitest';
import { randomUUID } from 'node:crypto';
import { DocumentService } from '../src/core/documents/documents.service';
import { ItemsService } from '../src/modules/masters/items.service';
import { MrService } from '../src/modules/stock/mr.service';
import { ProcurementHooks } from '../src/modules/stock/procurement-hooks';
import { ProjectedStockService } from '../src/modules/stock/projected-stock.service';
import { ReorderService } from '../src/modules/stock/reorder.service';
import { ReservationService } from '../src/modules/stock/reservation.service';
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

  test('a Store Inventory item stays at the exact shortage, whatever its Reorder Quantity', async () => {
    await s.inT((ctx) => app.get(ItemsService).update(ctx, s.t.ink, { stockSection: 'store' }));
    await owner.query(`insert into material_planning_policies (tenant_id, company_id, item_id, reorder_point, reorder_qty, lead_time_days) values ($1, $2, $3, 1, 20, 7)`, [s.t.tenantId, s.t.companyId, s.t.ink]);
    const a = await jobMr(5);
    const made = await s.inT(async (ctx) => rfqs().create(ctx, { plantId: s.t.ahd, lines: [{ mrLineId: a.lines[0].id }], suppliers: [s.t.local], paymentTerms: 'net_30', quoteDeadline: inDays(5) }, await s.who('nita')), 'nita');
    expect(made.lines[0].quantity).toBe(5);
  });
});

describe('floor material: the factory owns the purchase, the job only states its need', () => {
  const floor = () => s.inT((ctx) => app.get(ItemsService).update(ctx, s.t.ink, { stockSection: 'floor' }));
  const list = async () => (await s.inT((ctx) => app.get(ReorderService).low(ctx, 'all', {}))).rows.filter((r) => r.itemId === s.t.ink);

  test('a job line never goes to RFQ: it says what is on the Buying List; ten jobs are one row there', async () => {
    await floor();
    const a = await jobMr(5); const b = await jobMr(3);
    expect(await figures(a.id)).toMatchObject({ short: 5, toRfq: 0, onBuyingList: 5 });
    expect(await figures(b.id)).toMatchObject({ short: 3, toRfq: 0, onBuyingList: 3 });
    await expect(s.inT(async (ctx) => rfqs().create(ctx, { plantId: s.t.ahd, lines: [{ mrLineId: a.lines[0].id }], suppliers: [s.t.local], paymentTerms: 'net_30', quoteDeadline: inDays(5) }, await s.who('nita')), 'nita')).rejects.toThrow(/has not been sent for RFQ|nothing left/);
    const rows = await list();
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ fromJobs: true, suggestedQty: 8, isLow: true });
  });

  test('a stock MR made from the Buying List buys for the short jobs (pegged): what comes is held for them, even a line the reviewer chose to buy', async () => {
    await floor();
    const a = await jobMr(5); const b = await jobMr(3);
    // The reviewer chose for a: buy all 5, take nothing from stock (Review › Stock ▸)
    await owner.query('update mr_lines set buy_qty = 5 where id = $1', [a.lines[0].id]);
    const stockMr = await s.inT((ctx) => mrs().create(ctx, { mrType: 'advance', plantId: s.t.ahd, purposeCategory: 'reorder_level', purpose: 'Low stock', lines: [{ itemId: s.t.ink, quantity: 10 }] }), 'ravi');
    await s.inT((ctx) => mrs().pegForJobs(ctx, stockMr.id, [stockMr.lines[0].id]), 'ravi');
    const pegs = (await owner.query('select demand_line_id, seq, quantity from mr_line_pegs where supply_line_id = $1 order by seq', [stockMr.lines[0].id])).rows;
    // Each short job line, in hold order, for what it is short; the 2 over stay plain stock
    expect(pegs.map((p) => [p.demand_line_id, p.seq, Number(p.quantity)])).toEqual([[a.lines[0].id, 1, 5], [b.lines[0].id, 2, 3]]);
    // Made again it adds nothing: what is coming for them already covers them
    await s.inT((ctx) => mrs().pegForJobs(ctx, stockMr.id, [stockMr.lines[0].id]), 'ravi');
    expect((await owner.query('select count(*)::int as n from mr_line_pegs where supply_line_id = $1', [stockMr.lines[0].id])).rows[0].n).toBe(2);
    // Its 10 received: a holds its 5 (its own through the peg, though it takes nothing from free stock), b its 3, 2 free
    await stock(10);
    const spy = vi.spyOn(app.get(ProcurementHooks), 'received').mockImplementation(async (_ctx, ids) => new Map(ids.filter((id) => id === stockMr.lines[0].id).map((id) => [id, 10])));
    try {
      expect(await figures(a.id)).toMatchObject({ reserved: 5, short: 0 });
      expect(await figures(b.id)).toMatchObject({ reserved: 3, short: 0 });
    } finally { spy.mockRestore(); }
  });

  test('a job\'s re-order line is a job\'s need too: bought and its goods gone, its original MR closed, the item is still on the list', async () => {
    const job = await jobMr(5);
    await floor();
    const again = await s.inT((ctx) => mrs().create(ctx, { mrType: 'reorder', plantId: s.t.ahd, jobDocId: job.jobDocId, lines: [{ itemId: s.t.ink, quantity: 5, parentLineId: job.lines[0].id }] }), 'ravi');
    await s.inT((ctx) => mrs().submit(ctx, again.id), 'ravi');
    await review(again.id);
    await owner.query(`update documents set status = 'closed' where id = $1`, [job.id]);
    const spy = vi.spyOn(app.get(ProcurementHooks), 'ordered').mockImplementation(async (_ctx, ids) => new Map(ids.filter((id) => id === again.lines[0].id).map((id) => [id, 5])));
    try {
      expect((await list()).map((r) => r.suggestedQty)).toEqual([5]);
    } finally { spy.mockRestore(); }
  });

  test('with a Reorder Quantity the row asks that lot, and an item with a rule shows once', async () => {
    await floor();
    await owner.query(`insert into material_planning_policies (tenant_id, company_id, item_id, reorder_point, reorder_qty, lead_time_days) values ($1, $2, $3, 1, 20, 7)`, [s.t.tenantId, s.t.companyId, s.t.ink]);
    await jobMr(5);
    const rows = await list();
    expect(rows).toHaveLength(1);
    expect(rows[0].suggestedQty).toBeGreaterThanOrEqual(20);
  });

  test('a job cancelled in the middle touches nothing: its MR goes, the Advance MR and its RFQ stay for the others', async () => {
    await floor();
    const a = await jobMr(5); const b = await jobMr(5);
    const rfq = await advanceOnRfq(50);
    await s.inT((ctx) => mrs().cancel(ctx, a.id, 'job cancelled by the client'), 'ravi');
    expect((await s.inT((ctx) => rfqs().get(ctx, rfq.id))).status).toBe('draft');
    expect(await figures(b.id)).toMatchObject({ coming: 5, onBuyingList: 0 });
  });

  test('stock in hand on the floor item: held, nothing on the list', async () => {
    await floor();
    await stock(10);
    const a = await jobMr(5);
    expect(await figures(a.id)).toMatchObject({ reserved: 5, onBuyingList: 0 });
    expect(await list()).toEqual([]);
  });
});

describe('store material: the job owns what it bought', () => {
  test('an advance purchase coming is not counted twice in the projected stock: on its RFQ, not also as the job line\'s shortage', async () => {
    await advanceOnRfq(10);
    await jobMr(4);
    const p = (await s.inT((ctx) => app.get(ProjectedStockService).projectedFor(ctx, s.t.companyId, [s.t.ink]))).get(s.t.ink);
    expect(p).toMatchObject({ inRfq: 10, requested: 0, wanted: 4, projected: 6 });
  });

  test('goods received on a job line go to that line first, before an earlier-dated job in the queue', async () => {
    await stock(100);
    const first = await jobMr(100); const second = await jobMr(100);
    const hooks = app.get(ProcurementHooks);
    const spy = vi.spyOn(hooks, 'received').mockImplementation(async (_ctx, ids) => new Map(ids.filter((id) => id === second.lines[0].id).map((id) => [id, 100])));
    try {
      const a = await s.inT((ctx) => app.get(ReservationService).allocation(ctx, s.t.ink, s.t.ahd));
      expect([a.reserved.get(second.lines[0].id), a.reserved.get(first.lines[0].id)]).toEqual([100, 0]);
    } finally { spy.mockRestore(); }
  });
});
