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
import { ReservationService } from '../src/modules/stock/reservation.service';
import { ProjectedStockService } from '../src/modules/stock/projected-stock.service';
import { StockLedgerService } from '../src/modules/stock/stock-ledger.service';
import { GrnService } from '../src/modules/receiving/grn.service';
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
  await app.get(DocumentService).register(ctx, { id, docType: 'JMD', companyId: s.t.companyId, plantId: s.t.ahd, number: `JMD-${id.slice(0, 6)}`, from: { id: job, relation: 'material_demand' } });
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

  test('held at its review, then approved; its only item rejected afterwards, nothing bought: the approval is withdrawn (Rejected)', async () => {
    await demand(100);
    const prq = await prqOf(await run());
    const lineId = prq.lines[0].id;
    const review = (decision: 'hold' | 'approve') => s.inT(async (ctx) => mrs().review(ctx, await s.who('meena'), prq.id, [{ lineId, decision }]), 'meena');
    expect((await review('hold')).status).toBe('under_review');
    expect((await review('approve')).status).toBe('approved');
    const after = await s.inT(async (ctx) => mrs().changeDecisions(ctx, await s.who('meena'), prq.id, [{ lineId, decision: 'reject', reason: 'Another plant sends it' }]), 'meena');
    expect(after.status).toBe('rejected');
  });

  test('approved: closed with a reason, opened again (approved), then withdrawn (cancelled)', async () => {
    await demand(100);
    const prq = await prqOf(await run());
    await decide(prq.id, 'approve');
    expect(await refusal(s.inT((ctx) => mrs().close(ctx, prq.id, ''), 'ravi'))).toBe(`A reason is required to close ${prq.number}`);
    expect((await s.inT((ctx) => mrs().close(ctx, prq.id, 'Bought at the counter'), 'ravi')).status).toBe('closed');
    expect((await s.inT((ctx) => mrs().reopen(ctx, prq.id, 'Counter had none'), 'ravi')).status).toBe('approved');
    expect((await s.inT((ctx) => mrs().withdraw(ctx, prq.id, 'The old supplier owes it again'), 'ravi')).status).toBe('cancelled');
  });

  test('what a run can\'t make one from is refused', async () => {
    await demand(100);
    await stock(100);
    const r = await run();
    expect(await refusal(s.inT(async (ctx) => plan().requisition(ctx, await s.who('ravi'), of(r).map((p) => p.id)), 'ravi'))).toBe('Nothing to order, the selected rows are already covered by stock or existing orders');
    expect(await refusal(s.inT(async (ctx) => plan().requisition(ctx, await s.who('ravi'), []), 'ravi'))).toBe('Please select a row to create orders');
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
    expect(await refusal(s.inT((ctx) => pos.update(ctx, made.id, { paymentTerms: 'net_400' }), 'nita'))).toMatch(/^Choose a Payment Terms Template from the list/);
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

describe('firm holds and own goods (owner 2026-11-17)', () => {
  const reserved = async (lineId: string) => s.inT(async (ctx) => (await app.get(ReservationService).allocation(ctx, s.t.paper, s.t.ahd)).reserved.get(lineId) ?? 0);
  /** A sent PO of paper whose line is bought for this MR line (as a PO from its RFQ would be) */
  const poFor = async (mrLineId: string, quantity: number) => {
    const draft = await s.inT((ctx) => app.get(DirectPoService).create(ctx, undefined, { supplierId: s.t.local, plantId: s.t.ahd, deliveryDate: inDays(30), paymentTerms: 'net_30', lines: [{ itemId: s.t.paper, quantity, rate: 2 }] } as never), 'nita');
    await owner.query('update po_lines set mr_line_id = $1 where po_id = $2', [mrLineId, draft.id]);
    return s.inT(async (ctx) => app.get(PoService).send(ctx, draft.id, 'manual', await s.who('nita')), 'nita');
  };
  const receive = (po: { id: string; lines: { id: string }[] }, quantity: number) => s.inT((ctx) => app.get(PoService).receive(ctx, po.id, [{ lineId: po.lines[0].id, quantity }], 'GRN accepted at QC'));
  const moveAhead = (mrId: string, lineId: string) => s.inT(async (ctx) => mrs().moveHold(ctx, await s.who('meena'), mrId, lineId, 'client moved the date up'), 'meena');

  test('a Job Card\'s MR approved again after its card grew keeps its place in the queue and its decision time', async () => {
    const a = await demand(600);
    const b = await demand(600);
    await stock(1000);
    expect([await reserved(a.lines[0].id), await reserved(b.lines[0].id)]).toEqual([600, 400]);
    const decided = (await owner.query('select decided_at, held_since from mr_lines where id = $1', [a.lines[0].id])).rows[0];
    // Its card asks more: the extra waits for the review, then is approved
    const { grew } = await s.inT((ctx) => mrs().syncDemand(ctx, { id: a.id, companyId: s.t.companyId, plantId: s.t.ahd, jobDocId: a.jobDocId as string, requiredBy: inDays(14), lines: [{ itemId: s.t.paper, quantity: 700, uom: 'Sheets', specification: 'Test job' }] }, { review: true }));
    expect(grew).toBe(true);
    await s.inT((ctx) => mrs().approveDemandLines(ctx, a.id), 'meena');
    expect([await reserved(a.lines[0].id), await reserved(b.lines[0].id)]).toEqual([700, 300]);
    expect((await owner.query('select decided_at, held_since from mr_lines where id = $1', [a.lines[0].id])).rows[0]).toEqual(decided);
  });

  test('an issue from free stock does not eat the goods bought for the line: received later, they are still its own', async () => {
    const a = await demand(200);
    await stock(100);
    // 100 issued before anything it bought came: from stock that was there
    await s.inT((ctx) => mrs().issue(ctx, { mrId: a.id, lineId: a.lines[0].id, storageLocationId: s.t.store, quantity: 100 }));
    const b = await demand(300);
    await moveAhead(b.id, b.lines[0].id);
    // Its own 100 arrive: B is ahead in the queue, but those goods are A's
    const po = await poFor(a.lines[0].id, 100);
    await receive(po, 100);
    await stock(100);
    expect([await reserved(a.lines[0].id), await reserved(b.lines[0].id)]).toEqual([100, 0]);
    expect((await owner.query('select issued_qty, issued_own_qty from mr_lines where id = $1', [a.lines[0].id])).rows[0]).toEqual({ issued_qty: '100.000', issued_own_qty: '0.000' });
    // Issued now, it takes its own goods
    await s.inT((ctx) => mrs().issue(ctx, { mrId: a.id, lineId: a.lines[0].id, storageLocationId: s.t.store, quantity: 60 }));
    expect((await owner.query('select issued_own_qty from mr_lines where id = $1', [a.lines[0].id])).rows[0].issued_own_qty).toBe('60.000');
    expect(await reserved(a.lines[0].id)).toBe(40);
  });

  test('a job completed while a PO for it is still open keeps only what was received for it; the rest goes to the next job', async () => {
    const a = await demand(300);
    const po = await poFor(a.lines[0].id, 300);
    await receive(po, 100);
    await stock(300);
    const b = await demand(300);
    expect([await reserved(a.lines[0].id), await reserved(b.lines[0].id)]).toEqual([300, 0]);
    // Done, its MR still open for the PO (it could not close): it holds its own 100, no more
    await owner.query(`update documents set status = 'completed' where id = $1`, [a.jobDocId]);
    expect([await reserved(a.lines[0].id), await reserved(b.lines[0].id)]).toEqual([100, 200]);
  });

  test('a purchase planned through MRP is tied to the job lines it was for: what it receives is theirs, in planning\'s order, never more than each needs', async () => {
    const a = await demand(300);
    const a2 = await demand(200);
    const r = await run();
    expect(of(r)[0].covers).toEqual([{ lineId: a.lines[0].id, quantity: 300 }, { lineId: a2.lines[0].id, quantity: 200 }]);
    const prq = await prqOf(r);
    expect((await owner.query('select demand_line_id, seq, quantity from mr_line_pegs where supply_line_id = $1 order by seq', [prq.lines[0].id])).rows)
      .toEqual([{ demand_line_id: a.lines[0].id, seq: 0, quantity: '300.000' }, { demand_line_id: a2.lines[0].id, seq: 1, quantity: '200.000' }]);
    await decide(prq.id, 'approve');
    const made = await s.inT((ctx) => app.get(DirectPoService).create(ctx, undefined, { supplierId: s.t.local, mrId: prq.id, deliveryDate: inDays(30), paymentTerms: 'net_30', lines: [{ itemId: s.t.paper, mrLineId: prq.lines[0].id, quantity: 500, rate: 2 }] } as never), 'nita');
    const po = await s.inT(async (ctx) => app.get(PoService).send(ctx, made.id, 'manual', await s.who('nita')), 'nita');
    // A job needing it sooner put ahead of both
    const b = await demand(500);
    await moveAhead(b.id, b.lines[0].id);
    await receive(po, 400);
    await stock(400);
    expect([await reserved(a.lines[0].id), await reserved(a2.lines[0].id), await reserved(b.lines[0].id)]).toEqual([300, 100, 0]);
  });

  test('the hold history: what an MRP purchase receives on its GRN is said received for the job lines it was pegged to, in planning\'s order (owner 2026-11-17)', async () => {
    const a = await demand(300);
    const a2 = await demand(200);
    const log = async (mrId: string) => (await owner.query(`select user_id, meta from change_log where doc_id = $1 and kind = 'hold' order by seq`, [mrId])).rows.map((r) => [r.user_id, r.meta.text]);
    // Approved as its demand: holds nothing yet, all of it short
    expect(await log(a.id)).toEqual([[null, 'held 0 Sheets of Art Card - 300 GSM - ITC; 300 short']]);
    const prq = await prqOf(await run());
    await decide(prq.id, 'approve');
    const made = await s.inT((ctx) => app.get(DirectPoService).create(ctx, undefined, { supplierId: s.t.local, mrId: prq.id, deliveryDate: inDays(30), paymentTerms: 'net_30', lines: [{ itemId: s.t.paper, mrLineId: prq.lines[0].id, quantity: 400, rate: 2 }] } as never), 'nita');
    const po = await s.inT(async (ctx) => app.get(PoService).send(ctx, made.id, 'manual', await s.who('nita')), 'nita');
    const grns = app.get(GrnService);
    const grn = await s.inT(async (ctx) => grns.create(ctx, { poId: po.id, storageLocationId: s.t.store, lines: [{ poLineId: po.lines[0].id, quantity: 400 }] }, await s.who('sunil')), 'sunil');
    await s.inT(async (ctx) => grns.sendToQc(ctx, grn.id, await s.who('sunil')), 'sunil');
    await s.inT(async (ctx) => grns.recordQc(ctx, await s.who('qadir'), grn.id, { lines: [{ lineId: grn.lines[0].id, accepted: 400 }] }), 'qadir');
    // Posted with its QC (by the inspector): A first, all it needs; A2 the rest
    expect((await log(a.id)).at(-1)).toEqual([s.t.users.qadir.id, `received 300 Sheets of Art Card - 300 GSM - ITC bought for it on ${grn.number}: holds 300; 0 short; 300 its own`]);
    expect((await log(a2.id)).at(-1)).toEqual([s.t.users.qadir.id, `received 100 Sheets of Art Card - 300 GSM - ITC bought for it on ${grn.number}: holds 100; 100 short; 100 its own`]);
  });
});
