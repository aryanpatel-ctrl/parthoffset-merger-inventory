/**
 * MRP and procurement (final flow stage 12), on the database: a job's demand is read; a shortage is proposed, not bought; a
 * buy proposal becomes a Purchase Requisition with its own number and one approval; approved, its lines go straight to an RFQ
 * or a PO with no MR between; what is already asked or ordered is never asked again. A job's demand (and an extra request
 * on its job) buys from its own review since 2026-11-11, as any MR.
 */
import { randomUUID } from 'node:crypto';
import type { INestApplication } from '@nestjs/common';
import { Pool } from 'pg';
import { afterAll, beforeAll, beforeEach, describe, expect, inject, test } from 'vitest';
import { DocumentService } from '../src/core/documents/documents.service';
import { PlanningService } from '../src/modules/planning/planning.service';
import { DirectPoService } from '../src/modules/purchasing/direct-po.service';
import { PoService } from '../src/modules/purchasing/po.service';
import { RfqService } from '../src/modules/purchasing/rfq.service';
import { MrService } from '../src/modules/stock/mr.service';
import { ProjectedStockService } from '../src/modules/stock/projected-stock.service';
import { StockLedgerService } from '../src/modules/stock/stock-ledger.service';
import { buyingSetup, inDays, registerTestJob, refusal } from './fixtures/purchasing';
import { startApp } from './helpers';

let app: INestApplication;
let http: Awaited<ReturnType<typeof startApp>>['http'];
let owner: Pool;
let s: Awaited<ReturnType<typeof buyingSetup>>;

const plan = () => app.get(PlanningService);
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

/** A job's demand, as the Job Card makes it: approved, holding stock */
const demand = async (quantity: number, itemId = s.t.paper) => s.inT(async (ctx) => {
  const job = randomUUID();
  await app.get(DocumentService).register(ctx, { id: job, docType: 'TJOB', companyId: s.t.companyId, plantId: s.t.ahd });
  const id = randomUUID();
  await app.get(DocumentService).register(ctx, { id, docType: 'JMD', companyId: s.t.companyId, plantId: s.t.ahd, number: `JMD-${id.slice(0, 6)}` });
  await mrs().syncDemand(ctx, { id, companyId: s.t.companyId, plantId: s.t.ahd, jobDocId: job, requiredBy: inDays(14), lines: [{ itemId, quantity, uom: 'Sheets', specification: 'Test job' }] });
  // Made by hand here: its MR made and approved as the demand service does with the review off (a JMD starts as a draft)
  await app.get(DocumentService).transition(ctx, { id, action: 'request' });
  await app.get(DocumentService).transition(ctx, { id, action: 'approve' });
  return mrs().get(ctx, id);
});
const run = () => s.inT((ctx) => plan().run(ctx, { companyId: s.t.companyId }), 'nita');
const of = (r: Awaited<ReturnType<typeof run>>, itemId = s.t.paper) => r.proposals.filter((p) => p.itemId === itemId);
const stock = (quantity: number, itemId = s.t.paper) => s.inT((ctx) => app.get(StockLedgerService).post(ctx, { lines: [{ movementType: 'opening', itemId, storageLocationId: s.t.store, quantity, rate: 1 }] }));
const prqOf = async (r: Awaited<ReturnType<typeof run>>) => s.inT(async (ctx) => plan().requisition(ctx, await s.who('ravi'), of(r).filter((p) => p.action === 'buy').map((p) => p.id)), 'ravi');
const decide = (id: string, decision: 'approve' | 'reject', comment?: string) => s.inT(async (ctx) => plan().decide(ctx, await s.who('meena'), id, decision, comment), 'meena');

describe('a run', () => {
  test('what jobs need against stock: short is proposed with its demand kept, and nothing is bought', async () => {
    const d = await demand(1000);
    await stock(300);
    const r = await run();
    expect(of(r).map((p) => [p.action, p.quantity, p.shortage, p.status])).toEqual([['buy', 700, 700, 'open']]);
    expect(of(r)[0].demand).toEqual([{ number: d.number, quantity: 1000 }]);
    expect(of(r)[0].requiredBy).toBe(inDays(14));
    expect((await owner.query(`select count(*)::int as n from purchase_orders`)).rows[0].n).toBe(0);
    expect((await owner.query(`select count(*)::int as n from documents where doc_type = 'PRQ'`)).rows[0].n).toBe(0);
  });

  test('stock covers it: said, nothing to do', async () => {
    await demand(100);
    await stock(100);
    expect(of(await run()).map((p) => [p.action, p.quantity])).toEqual([['covered', 0]]);
  });

  test('each run replaces what nobody acted on, and keeps the run', async () => {
    await demand(100);
    const first = await run();
    const second = await run();
    expect(of(first)[0].id).not.toBe(of(second)[0].id);
    expect((await owner.query(`select status, count(*)::int as n from mrp_proposals group by 1 order by 1`)).rows).toEqual([{ status: 'open', n: 1 }, { status: 'superseded', n: 1 }]);
    expect((await owner.query('select count(*)::int as n from mrp_runs')).rows[0].n).toBe(2);
  });

  test('dismissed: gone until a later run finds it', async () => {
    await demand(100);
    const r = await run();
    const after = await s.inT((ctx) => plan().dismiss(ctx, of(r)[0].id), 'nita');
    expect(of(after)[0].status).toBe('dismissed');
    expect(await refusal(s.inT((ctx) => plan().dismiss(ctx, of(r)[0].id), 'nita'))).toMatch(/is dismissed$/);
    expect(of(await run()).map((p) => p.status)).toEqual(['open']);
  });
});

describe('a job\'s demand buys from its review (owner 2026-11-11: Material Planning gone)', () => {
  test('it asks and holds, is in no "requested", and what stock lacks goes to an RFQ from it', async () => {
    const d = await demand(100);
    const p = (await s.inT((ctx) => app.get(ProjectedStockService).projectedFor(ctx, s.t.companyId, [s.t.paper]))).get(s.t.paper);
    expect([p?.wanted, p?.requested]).toEqual([100, 0]);
    expect((await s.inT((ctx) => mrs().figures(ctx, d.id)))[0].figures.toRfq).toBe(100);
    await s.inT(async (ctx) => mrs().sendForRfq(ctx, await s.who('meena'), d.id), 'meena');
    expect((await s.inT((ctx) => mrs().get(ctx, d.id))).lines[0].sentForRfqAt).toBeTruthy();
  });
});

describe('a wrong receipt taken back', () => {
  test('it may take what an open job holds, which then shows short', async () => {
    const d = await demand(100);
    const stockDoc = await stock(100);
    // The job holds all of it
    expect((await s.inT((ctx) => mrs().figures(ctx, d.id)))[0].figures.reserved).toBe(100);
    const reverse = (receiptReversal: boolean) => s.inT((ctx) => app.get(StockLedgerService).reverse(ctx, stockDoc.id, 'Wrong consignment', { receiptReversal }), 'ravi');
    expect(await refusal(reverse(false))).toMatch(/reserved/);
    await reverse(true);
    expect((await s.inT((ctx) => mrs().figures(ctx, d.id)))[0].figures.reserved).toBe(0);
  });
});

describe('an extra request on a job with its demand', () => {
  test('it holds stock and what stock lacks goes to an RFQ from it, as its demand does', async () => {
    const d = await demand(100);
    const extra = await s.inT((ctx) => mrs().create(ctx, { mrType: 'supplementary', purposeCategory: 'wastage', purpose: 'Spoiled on press', plantId: s.t.ahd, jobDocId: d.jobDocId as string, lines: [{ itemId: s.t.paper, quantity: 50 }] }), 'ravi');
    await s.inT((ctx) => mrs().submit(ctx, extra.id), 'ravi');
    const m = await s.inT((ctx) => mrs().get(ctx, extra.id));
    await s.inT(async (ctx) => mrs().review(ctx, await s.who('meena'), extra.id, m.lines.map((l) => ({ lineId: l.id, decision: 'approve' as const }))), 'meena');
    expect((await s.inT((ctx) => mrs().figures(ctx, extra.id)))[0].figures.toRfq).toBe(50);
    await s.inT(async (ctx) => mrs().sendForRfq(ctx, await s.who('meena'), extra.id), 'meena');
    expect((await s.inT((ctx) => mrs().get(ctx, extra.id))).lines[0].sentForRfqAt).toBeTruthy();
  });
});

describe('a Purchase Requisition', () => {
  test('its own document and number, one approval; approved, straight to buying; never asked twice', async () => {
    await demand(1000);
    const r = await run();
    const prq = await prqOf(r);
    expect([prq.number, prq.status, prq.mrType]).toEqual([expect.stringMatching(/^PRQ-\d{4}-\d{4}$/), 'pending_approval', 'advance']);
    expect(prq.lines.map((l) => [l.itemId, l.quantity])).toEqual([[s.t.paper, 1000]]);
    expect((await owner.query(`select status, prq_id from mrp_proposals where id = $1`, [of(r)[0].id])).rows[0]).toEqual({ status: 'requisitioned', prq_id: prq.id });
    // Asked: the next run buys nothing more, and names it
    // Waiting for approval: not supply, said apart, nothing asked twice
    const waiting = await run();
    expect(of(waiting).map((p) => [p.action, p.quantity])).toEqual([['wait_approval', 1000]]);
    expect(of(waiting)[0].why).toContain(prq.number);
    const done = await decide(prq.id, 'approve');
    expect([done.status, done.lines.every((l) => l.decision === 'approved' && l.sentForRfqAt !== null)]).toEqual(['approved', true]);
    // Approved: now it is supply
    expect(of(await run()).map((p) => [p.action, p.quantity])).toEqual([['wait_supply', 1000]]);
  });

  test('kept as a draft: asked, so nothing is asked twice; submitted later, it waits for its approval', async () => {
    await demand(100);
    const draft = await s.inT(async (ctx) => plan().requisition(ctx, await s.who('ravi'), of(await run()).map((p) => p.id), { submit: false }), 'ravi');
    expect(draft.status).toBe('draft');
    expect(of(await run()).map((p) => [p.action, p.quantity])).toEqual([['wait_approval', 100]]);
    expect((await s.inT((ctx) => mrs().submit(ctx, draft.id), 'ravi')).status).toBe('pending_approval');
  });

  test('its requesting department: the one chosen, else the department of the person making it', async () => {
    const [{ id: stores }] = (await owner.query(`insert into departments (tenant_id, name) values ($1, 'Stores') returning id`, [s.t.tenantId])).rows;
    const [{ id: printing }] = (await owner.query(`insert into departments (tenant_id, name) values ($1, 'Printing') returning id`, [s.t.tenantId])).rows;
    await owner.query('update users set department_id = $1 where id = $2', [stores, s.t.users.ravi.id]);
    await demand(100);
    expect((await prqOf(await run())).departmentId).toBe(stores);
    await demand(50, s.t.paper);
    const chosen = await s.inT(async (ctx) => plan().requisition(ctx, await s.who('ravi'), of(await run()).filter((p) => p.action === 'buy').map((p) => p.id), { departmentId: printing }), 'ravi');
    expect(chosen.departmentId).toBe(printing);
    const forStock = await s.inT(async (ctx) => plan().stockRequisition(ctx, await s.who('ravi'), { plantId: s.t.ahd, reason: 'Season build', lines: [{ itemId: s.t.paper, quantity: 10 }] }), 'ravi');
    expect(forStock.departmentId).toBe(stores);
  });

  test('the menu badge counts what waits for someone in the latest run: an open Buy, not one asked or covered', async () => {
    await demand(100);
    expect(await s.inT((ctx) => plan().waiting(ctx, s.t.companyId), 'nita')).toEqual({ total: 0 });
    const r = await run();
    expect(await s.inT((ctx) => plan().waiting(ctx, s.t.companyId), 'nita')).toEqual({ total: 1 });
    await prqOf(r);
    expect(await s.inT((ctx) => plan().waiting(ctx, s.t.companyId), 'nita')).toEqual({ total: 0 });
  });

  test('cancelled and amended, its copy is a Purchase Requisition too: numbered from it, on the requisitions list, not the MR list', async () => {
    await demand(100);
    const prq = await prqOf(await run());
    await s.inT((ctx) => mrs().cancel(ctx, prq.id, 'Wrong supplier asked'), 'ravi');
    const copy = await s.inT(async (ctx) => mrs().amend(ctx, await s.who('ravi'), prq.id), 'ravi');
    expect(copy.number).toBe(`${prq.number}-1`);
    expect((await owner.query('select doc_type from documents where id = $1', [copy.id])).rows[0].doc_type).toBe('PRQ');
  });

  test('rejected with a reason: nothing is asked any more, and the next run proposes it again', async () => {
    await demand(100);
    const prq = await prqOf(await run());
    expect(await refusal(decide(prq.id, 'reject'))).toBe('A reason is required to reject');
    expect((await decide(prq.id, 'reject', 'Budget is closed')).status).toBe('rejected');
    expect(of(await run()).map((p) => [p.action, p.quantity])).toEqual([['buy', 100]]);
  });

  test('what a run can\'t make one from is refused', async () => {
    await demand(100);
    await stock(100);
    const r = await run();
    expect(await refusal(s.inT(async (ctx) => plan().requisition(ctx, await s.who('ravi'), of(r).map((p) => p.id)), 'ravi'))).toBe('Only a Buy proposal becomes a requisition');
    expect(await refusal(s.inT(async (ctx) => plan().requisition(ctx, await s.who('ravi'), []), 'ravi'))).toBe('Tick at least one proposal');
    const open = await (async () => { await demand(500); return run(); })();
    const ids = of(open).filter((p) => p.action === 'buy').map((p) => p.id);
    await s.inT(async (ctx) => plan().requisition(ctx, await s.who('ravi'), ids), 'ravi');
    expect(await refusal(s.inT(async (ctx) => plan().requisition(ctx, await s.who('ravi'), ids), 'ravi'))).toMatch(/already requisitioned/);
  });

  test('approved, its line goes to an RFQ with no MR between, and a PO made for it stands as supply with its date', async () => {
    await demand(1000);
    const prq = await prqOf(await run());
    await decide(prq.id, 'approve');
    const rfq = await s.inT(async (ctx) => app.get(RfqService).create(ctx, { plantId: s.t.ahd, lines: [{ mrLineId: prq.lines[0].id }], suppliers: [s.t.mumbai], paymentTerms: 'net_30', quoteDeadline: inDays(5) } as never), 'nita');
    expect(rfq.number).toMatch(/^RFQ-/);
    await s.inT(async (ctx) => app.get(RfqService).cancel(ctx, rfq.id, 'Buying direct at the known rate'), 'nita');
    const po = await s.inT(async (ctx) => app.get(DirectPoService).create(ctx, undefined, { supplierId: s.t.local, mrId: prq.id, deliveryDate: inDays(30), paymentTerms: 'net_30', lines: [{ itemId: s.t.paper, mrLineId: prq.lines[0].id, quantity: 1000, rate: 2 }] } as never), 'nita');
    const r = await run();
    expect(of(r).map((p) => p.action)).toEqual(['expedite']);
    expect(of(r)[0].why).toContain('after the job needs it');
    expect(of(r)[0].supply).toEqual([expect.objectContaining({ number: po.number ?? 'Draft PO', quantity: 1000, expectedOn: inDays(30) })]);
  });

  test('all of it on a PO it reads Ordered; all of it received it is fulfilled (PRQ-2026-0001 stayed approved); a receipt taken back makes it approved again', async () => {
    await demand(1000);
    const prq = await prqOf(await run());
    await decide(prq.id, 'approve');
    const listed = async () => (await s.inT((ctx) => plan().requisitions(ctx, s.t.companyId))).find((r) => r.id === prq.id) as { status: string; buying: string | null };
    expect(await listed()).toMatchObject({ status: 'approved', buying: 'to_buy' });
    const made = await s.inT(async (ctx) => app.get(DirectPoService).create(ctx, undefined, { supplierId: s.t.local, mrId: prq.id, deliveryDate: inDays(30), modeOfTransport: 'road', paymentTerms: 'net_30', lines: [{ itemId: s.t.paper, mrLineId: prq.lines[0].id, quantity: 1000, rate: 2 }] } as never), 'nita');
    const pos = app.get(PoService);
    // A direct PO's own discount and terms are kept when edited (they were silently ignored); bad ones are refused
    const edited = await s.inT((ctx) => pos.update(ctx, made.id, { discountPercent: 5, paymentTerms: 'net_45' }), 'nita');
    expect([edited.discountPercent, edited.paymentTerms, edited.taxableAmount]).toEqual([5, 'net_45', 1900]);
    expect(await refusal(s.inT((ctx) => pos.update(ctx, made.id, { discountPercent: 120 }), 'nita'))).toBe('The discount is a % from 0 to 100');
    expect(await refusal(s.inT((ctx) => pos.update(ctx, made.id, { paymentTerms: 'net_400' }), 'nita'))).toMatch(/^Choose payment terms from the list/);
    expect(await refusal(s.inT((ctx) => pos.update(ctx, made.id, { freightCharges: -500 }), 'nita'))).toBe('Freight is an amount of 0 or more');
    await s.inT((ctx) => pos.update(ctx, made.id, { discountPercent: 0 }), 'nita');
    const po = await s.inT(async (ctx) => pos.send(ctx, made.id, 'manual', await s.who('nita')), 'nita');
    expect(await listed()).toMatchObject({ status: 'approved', buying: 'ordered' });
    const line = po.lines[0].id;
    await s.inT((ctx) => pos.receive(ctx, po.id, [{ lineId: line, quantity: 400 }], 'GRN 1: accepted at QC'));
    expect(await listed()).toMatchObject({ status: 'approved', buying: 'ordered' });
    await s.inT((ctx) => pos.receive(ctx, po.id, [{ lineId: line, quantity: 600 }], 'GRN 2: accepted at QC'));
    expect(await listed()).toMatchObject({ status: 'fulfilled', buying: 'received' });
    await s.inT((ctx) => pos.unreceive(ctx, po.id, [{ lineId: line, quantity: 600 }], 'GRN 2 cancelled'));
    expect(await listed()).toMatchObject({ status: 'approved', buying: 'ordered' });
    // An MR (not a requisition) keeps its own rule: fulfilled only by its issues
    const mr = await s.approvedMr();
    await s.inT((ctx) => mrs().followReceipts(ctx, mr.lines.map((l) => l.id)));
    expect((await s.inT((ctx) => mrs().get(ctx, mr.id))).status).toBe('approved');
  });
});
