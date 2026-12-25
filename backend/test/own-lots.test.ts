/**
 * A job's own lots (owner 2026-11-17, stock-holding Phase C): an issue for a job takes first the lots received for its
 * MR line (its POs' GRN batches, and those of the PRQ lines planning pegged to it), then the usual order; a free lot
 * before a lot another job bought; a batch the user chose stays chosen. The held-in view says, per job line, which lots
 * its hold sits in. And the speed of the holds: allocations() for many items at once in a bounded number of queries.
 */
import { randomUUID } from 'node:crypto';
import type { INestApplication } from '@nestjs/common';
import { Pool } from 'pg';
import { afterAll, beforeAll, beforeEach, describe, expect, inject, test } from 'vitest';
import { AccessService } from '../src/core/authz/access.service';
import { DocumentService } from '../src/core/documents/documents.service';
import { OrgService } from '../src/core/org/org.service';
import { SettingsService } from '../src/core/settings/settings.service';
import { Ctx } from '../src/db/db.service';
import { ItemsService } from '../src/modules/masters/items.service';
import { DirectPoService } from '../src/modules/purchasing/direct-po.service';
import { PoService } from '../src/modules/purchasing/po.service';
import { GrnInput, GrnService } from '../src/modules/receiving/grn.service';
import { MaterialIssueService } from '../src/modules/stock/material-issue.service';
import { allocate } from '../src/modules/stock/domain/mr-rules';
import { MrService } from '../src/modules/stock/mr.service';
import { HeldInService } from '../src/modules/stock/held-in.service';
import { HOLD_ORDER, ReservationService } from '../src/modules/stock/reservation.service';
import { StockLedgerService } from '../src/modules/stock/stock-ledger.service';
import { buyingSetup, inDays, refusal, registerTestJob } from './fixtures/purchasing';
import { startApp } from './helpers';
import { allowInvariantBreaks } from './invariants';

allowInvariantBreaks(['parent-link'], 'The speed check copies 200 job demands in SQL without their links: only the holds are timed');

let app: INestApplication;
let http: Awaited<ReturnType<typeof startApp>>['http'];
let owner: Pool;
let s: Awaited<ReturnType<typeof buyingSetup>>;

const mrs = () => app.get(MrService);
const holds = () => app.get(ReservationService);

beforeAll(async () => {
  ({ app, http } = await startApp({ DEFAULT_TENANT_CODE: 'acme' }));
  owner = new Pool({ connectionString: inject('ownerUrl') });
  registerTestJob(app);
});
afterAll(async () => { await owner.end(); await app.close(); });
beforeEach(async () => {
  s = await buyingSetup(app, owner, http);
  // The jobs' MRs are asked and approved at Vapi too (the random jobs of both plants)
  for (const name of ['ravi', 'meena']) {
    const [{ id: roleId }] = (await owner.query(`select id from roles where tenant_id = $1 and name = $2`, [s.t.tenantId, `${name} role`])).rows;
    await s.inT((ctx) => app.get(AccessService).assignRole(ctx, { userId: s.t.users[name].id, roleId, plantId: s.t.vapi }));
  }
});

/** A job's MR (mrType job, on a test job), submitted and approved line by line: it holds stock */
const demand = async (lines: { itemId: string; quantity: number }[], plantId = s.t.ahd) => {
  const job = await s.inT(async (ctx) => { const id = randomUUID(); await app.get(DocumentService).register(ctx, { id, docType: 'TJOB', companyId: s.t.companyId, plantId }); return id; });
  const mr = await s.inT((ctx) => mrs().create(ctx, { mrType: 'job', plantId, jobDocId: job, lines: lines.map((l) => ({ ...l, uom: 'Kg' })) }), 'ravi');
  await s.inT((ctx) => mrs().submit(ctx, mr.id), 'ravi');
  await s.inT(async (ctx) => mrs().review(ctx, await s.who('meena'), mr.id, mr.lines.map((l) => ({ lineId: l.id, decision: 'approve' as const }))), 'meena');
  return s.inT((ctx) => mrs().get(ctx, mr.id));
};

const grns = () => app.get(GrnService);
const slips = () => app.get(MaterialIssueService);
/** Goods received on a GRN in a batch and accepted at QC (usable stock, bought for the PO line's MR line) */
const received = async (input: GrnInput) => {
  const grn = await s.inT(async (ctx) => grns().create(ctx, input, await s.who('sunil')), 'sunil');
  await s.inT(async (ctx) => grns().sendToQc(ctx, grn.id, await s.who('sunil')), 'sunil');
  await s.inT(async (ctx) => grns().recordQc(ctx, await s.who('qadir'), grn.id, { lines: grn.lines.map((l) => ({ lineId: l.id, accepted: l.quantity })) }), 'qadir');
  return grn;
};
/** Paper put in stock as opening stock in a batch */
const opening = (batch: string, quantity: number) => s.inT((ctx) => app.get(StockLedgerService).post(ctx, { lines: [{ movementType: 'opening', itemId: s.t.paper, storageLocationId: s.t.store, batch, quantity, rate: 9 }] }));
/** An issue slip for an MR line, issued: the lots it was taken from */
const issued = async (mrId: string, mrLineId: string, quantity: number, batch?: string) => s.inT(async (ctx) => {
  const slip = await slips().create(ctx, { mrId, issuedTo: s.t.users.ravi.id, lines: [{ mrLineId, quantity, ...(batch ? { batch } : {}) }] });
  const planned = slip.lines[0].plannedFrom?.map((f) => [f.batch, f.quantity]);
  const done = await slips().issue(ctx, slip.id);
  return { planned, lots: done.lines[0].lots.map((l) => [l.batch, l.quantity]) };
});
const paperLine = (mr: { lines: { id: string; itemId: string }[] }) => mr.lines.find((l) => l.itemId === s.t.paper) as { id: string };

describe('a job demand issued in full', () => {
  test('fulfilled; stock back from the floor on its slip makes it approved again, needing that stock', async () => {
    await opening('FREE', 100000);
    const jmd = await demand([{ itemId: s.t.paper, quantity: 50 }]);
    const line = jmd.lines[0];
    const slip = await s.inT(async (ctx) => slips().issue(ctx, (await slips().create(ctx, { mrId: jmd.id, issuedTo: s.t.users.ravi.id, lines: [{ mrLineId: line.id, quantity: line.stillToIssue }] })).id));
    expect((await s.inT((ctx) => mrs().get(ctx, jmd.id))).status).toBe('fulfilled');
    await s.inT((ctx) => slips().recordReturn(ctx, slip.id, { lines: [{ lineId: slip.lines[0].id, quantity: 10, returnTo: 'stock', reason: 'left over after the run' }] }));
    const after = await s.inT((ctx) => mrs().get(ctx, jmd.id));
    expect([after.status, after.lines[0].stillToIssue]).toEqual(['approved', 10]);
  });
});

describe('an issue for a job takes its own lots first (owner 2026-11-17)', () => {
  test('its own received batch, though an older free batch is there; a batch the user chose stays chosen', async () => {
    const { mr, po } = await s.sentPo('local');
    // Older than the delivery: in stock before it came
    await opening('OLD-FREE', 2000);
    await received({ poId: po.id, storageLocationId: s.t.store, lines: [{ poLineId: po.lines[0].id, quantity: 3000, batch: 'MILL-OWN' }] });
    const line = paperLine(mr);
    expect((await s.inT((ctx) => holds().allocation(ctx, s.t.paper, s.t.ahd))).demands.find((d) => d.lineId === line.id)?.own).toBe(3000);
    // The draft says it, the issue does it: its own batch, not the older free one
    expect(await issued(mr.id, line.id, 1000)).toEqual({ planned: [['MILL-OWN', 1000]], lots: [['MILL-OWN', 1000]] });
    expect((await owner.query('select issued_own_qty from mr_lines where id = $1', [line.id])).rows[0].issued_own_qty).toBe('1000.000');
    // Asked for the free batch by name: that batch
    expect(await issued(mr.id, line.id, 500, 'OLD-FREE')).toEqual({ planned: [['OLD-FREE', 500]], lots: [['OLD-FREE', 500]] });
    // The rest from its own batch again
    expect((await issued(mr.id, line.id, 1500)).lots).toEqual([['MILL-OWN', 1500]]);
  });

  test('a free lot before a lot another job bought, though that one is older; another job\'s lot only within what is free; what the holds sit in says so', async () => {
    const { mr: a, po } = await s.sentPo('local');
    await received({ poId: po.id, storageLocationId: s.t.store, lines: [{ poLineId: po.lines[0].id, quantity: 3000, batch: 'A-OWN' }] });
    await opening('FREE-NEW', 1000);
    const b = await s.approvedMr();
    const [la, lb] = [paperLine(a), paperLine(b)];
    // Held in: A sits in its own lot, B in the free one it would be issued
    const view = await s.inT((ctx) => app.get(HeldInService).of(ctx, [s.t.paper], [s.t.ahd]));
    expect(view.get(la.id)).toMatchObject({ reserved: 3000, ownQty: 3000, own: [{ batch: 'A-OWN', quantity: 3000, locationName: 'Main store' }], fromFree: { quantity: 0, lots: [] } });
    expect(view.get(lb.id)).toMatchObject({ reserved: 1000, ownQty: 0, own: [], fromFree: { quantity: 1000, lots: [{ batch: 'FREE-NEW', quantity: 1000, boughtFor: null }] } });
    expect((await issued(b.id, lb.id, 1000)).lots).toEqual([['FREE-NEW', 1000]]);
    // Only A's lot is left: B's next issue would take it, and A holds it all
    expect(await refusal(issued(b.id, lb.id, 500))).toMatch(new RegExp(`reserved for ${a.number}`));
  });

  test('held in: a job with goods of its own and free stock: its own lot, then the free lots by the issue rule; over the API', async () => {
    await opening('FREE-1', 1500);
    const { mr, po } = await s.sentPo('local');
    await received({ poId: po.id, storageLocationId: s.t.store, lines: [{ poLineId: po.lines[0].id, quantity: 1000, batch: 'MILL-A' }] });
    await opening('FREE-2', 1000);
    const line = paperLine(mr);
    const res = await http().get(`/admin/stock/held-in?itemId=${s.t.paper}&plantId=${s.t.ahd}`).set('Authorization', `Bearer ${s.t.users.sunil.token}`);
    expect(res.status).toBe(200);
    expect(res.body.data).toEqual([{
      lineId: line.id, itemId: s.t.paper, plantId: s.t.ahd, mrId: mr.id, number: mr.number, reserved: 3000, ownQty: 1000,
      own: [{ storageLocationId: s.t.store, locationName: 'Main store', batch: 'MILL-A', quantity: 1000, boughtFor: null }],
      fromFree: { quantity: 2000, lots: [{ storageLocationId: s.t.store, locationName: 'Main store', batch: 'FREE-1', quantity: 1500, boughtFor: null }, { storageLocationId: s.t.store, locationName: 'Main store', batch: 'FREE-2', quantity: 500, boughtFor: null }] },
    }]);
    expect((await http().get(`/admin/stock/held-in?itemId=x&plantId=${s.t.ahd}`).set('Authorization', `Bearer ${s.t.users.sunil.token}`)).status).toBe(422);
  });
});

/** Each query a context's transaction runs, counted */
const counting = (ctx: Ctx) => {
  let n = 0;
  const tx = new Proxy(ctx.tx, {
    get(target, prop, receiver) {
      const v = Reflect.get(target, prop, receiver);
      if (typeof v !== 'function') return v;
      if (['execute', 'select', 'selectDistinct', 'insert', 'update', 'delete'].includes(String(prop))) return (...args: unknown[]) => { n += 1; return v.apply(target, args); };
      return v.bind(target);
    },
  });
  return { ctx: { ...ctx, tx } as Ctx, queries: () => n };
};

/** A small fixed random sequence (the same data on every run) */
const random = (seed: number) => () => { seed = (seed * 1103515245 + 12345) % 2147483648; return seed / 2147483648; };

describe('allocations() for many items at once', () => {
  test('the same as allocation() of each item at each plant, for random jobs, stock, issues and goods bought for a line', async () => {
    const rnd = random(17);
    const vapiStore = await s.inT((ctx) => app.get(OrgService).createStorageLocation(ctx, { plantId: s.t.vapi, code: 'VSTORE', name: 'Vapi store' }));
    // Vapi's holds go by the job's need date, Ahmedabad's by who held first
    await s.inT((ctx) => app.get(SettingsService).set(ctx, HOLD_ORDER, 'need_date', { plantId: s.t.vapi }));
    const itemIds: string[] = [];
    for (let i = 0; i < 6; i += 1) itemIds.push((await s.inT((ctx) => app.get(ItemsService).create(ctx, { itemType: 'ink', name: `Mix ink ${i}`, hsnCode: '3215', gstRate: 18, stockSection: 'store' }))).id);
    const jobs = [];
    for (let j = 0; j < 14; j += 1) {
      const plantId = rnd() < 0.5 ? s.t.ahd : s.t.vapi;
      const picked = itemIds.filter(() => rnd() < 0.5);
      if (!picked.length) picked.push(itemIds[j % itemIds.length]);
      jobs.push(await demand(picked.map((itemId) => ({ itemId, quantity: 1 + Math.floor(rnd() * 40) })), plantId));
    }
    for (const itemId of itemIds) {
      await s.inT((ctx) => app.get(StockLedgerService).post(ctx, { lines: [
        { movementType: 'opening', itemId, storageLocationId: s.t.store, quantity: Math.floor(rnd() * 120), rate: 1 },
        { movementType: 'opening', itemId, storageLocationId: vapiStore.id, quantity: Math.floor(rnd() * 120), rate: 1 },
      ].filter((l) => l.quantity > 0) }));
    }
    // Some lines got goods bought for them (a PO line for the MR line, received), some were issued
    for (const mr of jobs) {
      for (const line of mr.lines) {
        if (rnd() < 0.3 && mr.plantId === s.t.ahd) {
          const draft = await s.inT((ctx) => app.get(DirectPoService).create(ctx, undefined, { supplierId: s.t.local, plantId: mr.plantId, deliveryDate: inDays(30), paymentTerms: 'net_30', lines: [{ itemId: line.itemId, quantity: 10, rate: 2 }] } as never), 'nita');
          await owner.query('update po_lines set mr_line_id = $1 where po_id = $2', [line.id, draft.id]);
          const po = await s.inT(async (ctx) => app.get(PoService).send(ctx, draft.id, 'manual', await s.who('nita')), 'nita');
          await s.inT((ctx) => app.get(PoService).receive(ctx, po.id, [{ lineId: po.lines[0].id, quantity: Math.ceil(rnd() * 10) }], 'GRN accepted at QC'));
        }
        if (rnd() < 0.2) {
          const at = mr.plantId === s.t.ahd ? s.t.store : vapiStore.id;
          await s.inT((ctx) => mrs().issue(ctx, { mrId: mr.id, lineId: line.id, storageLocationId: at, quantity: 1 })).catch(() => undefined);
        }
      }
    }
    // Two jobs no longer running: they hold only their own goods
    await owner.query(`update documents set status = 'completed' where id = any($1)`, [[jobs[0].jobDocId, jobs[1].jobDocId]]);
    const plants = [s.t.ahd, s.t.vapi];
    const all = await s.inT((ctx) => holds().allocations(ctx, itemIds, plants));
    for (const itemId of itemIds) {
      for (const plantId of plants) {
        const one = await s.inT((ctx) => holds().allocation(ctx, itemId, plantId));
        // And the rule itself, from the item's own demands
        const again = allocate(one.onHand, one.demands);
        expect(all.get(`${itemId}|${plantId}`)).toEqual(one);
        expect([again.free, [...again.reserved]]).toEqual([one.free, [...one.reserved]]);
      }
    }
  }, 120000);

  test('200 jobs of 20 items each: a bounded number of queries, well under a second', async () => {
    const itemIds: string[] = [];
    for (let i = 0; i < 200; i += 1) itemIds.push((await s.inT((ctx) => app.get(ItemsService).create(ctx, { itemType: 'ink', name: `Perf ink ${i}`, hsnCode: '3215', gstRate: 18, stockSection: 'store' }))).id);
    await s.inT((ctx) => app.get(StockLedgerService).post(ctx, { lines: itemIds.map((itemId) => ({ movementType: 'opening', itemId, storageLocationId: s.t.store, quantity: 500, rate: 1 })) }));
    const first = await demand(itemIds.slice(0, 20).map((itemId) => ({ itemId, quantity: 30 })));
    const jobDoc = first.jobDocId as string;
    // 199 more jobs like it, each on 20 other items (copied in the database: the service makes one, the rest are its copies)
    const c = await owner.connect();
    try {
      await c.query('begin');
      await c.query(`create temp table perf_map on commit drop as select g, gen_random_uuid() as job, gen_random_uuid() as mr from generate_series(1, 199) g`);
      await c.query(`insert into documents select (jsonb_populate_record(null::documents, to_jsonb(d) || jsonb_build_object('id', m.job, 'number', 'PJ-' || m.g))).* from documents d, perf_map m where d.id = $1`, [jobDoc]);
      await c.query(`insert into documents select (jsonb_populate_record(null::documents, to_jsonb(d) || jsonb_build_object('id', m.mr, 'number', 'PMR-' || m.g))).* from documents d, perf_map m where d.id = $1`, [first.id]);
      await c.query(`insert into material_requisitions select (jsonb_populate_record(null::material_requisitions, to_jsonb(r) || jsonb_build_object('id', m.mr, 'job_doc_id', m.job))).* from material_requisitions r, perf_map m where r.id = $1`, [first.id]);
      await c.query(`insert into mr_lines select (jsonb_populate_record(null::mr_lines, to_jsonb(l) || jsonb_build_object('id', gen_random_uuid(), 'mr_id', m.mr,
          'item_id', ($2::uuid[])[((m.g * 7 + l.line_no) % 200) + 1], 'held_since', l.decided_at + m.g * interval '1 second'))).*
        from mr_lines l, perf_map m where l.mr_id = $1`, [first.id, itemIds]);
      await c.query('commit');
    } finally { c.release(); }
    expect((await owner.query(`select count(*)::int as n from mr_lines`)).rows[0].n).toBe(4000);
    // Timed: one call for every item (the stock list), and a job's 20 items one by one against one call
    const timed = async <T>(work: (ctx: Ctx) => Promise<T>) => s.inT(async (ctx) => {
      const counted = counting(ctx);
      const t0 = performance.now();
      const out = await work(counted.ctx);
      return { out, ms: Math.round(performance.now() - t0), queries: counted.queries() };
    });
    await timed((ctx) => holds().allocations(ctx, itemIds, [s.t.ahd]));
    const whole = await timed((ctx) => holds().allocations(ctx, itemIds, [s.t.ahd]));
    const job = itemIds.slice(0, 20);
    const oneByOne = await timed(async (ctx) => { for (const id of job) await holds().allocation(ctx, id, s.t.ahd); });
    const together = await timed((ctx) => holds().allocations(ctx, job, [s.t.ahd]));
    console.log(`allocations: 200 items x 4000 lines ${whole.ms} ms in ${whole.queries} queries; a job's 20 items one by one ${oneByOne.ms} ms in ${oneByOne.queries} queries, in one call ${together.ms} ms in ${together.queries} queries`);
    expect(whole.out.size).toBe(200);
    // Every line is someone's demand, each item's 500 held by its jobs (about 20 of them, 30 each)
    expect([...whole.out.values()].reduce((t, a) => t + a.demands.length, 0)).toBe(4000);
    expect([...whole.out.values()].every((a) => a.onHand === 500 && a.free === Math.max(0, 500 - a.demands.length * 30))).toBe(true);
    expect(whole.queries).toBeLessThanOrEqual(10);
    expect(together.queries).toBeLessThanOrEqual(10);
    // The query counts above are the guarantee; the clock only catches a gross slowdown (a busy machine or parallel test
    // processes slow it: 2 s alone and 9.5 s with five processes, both on 2026-12-22, with nothing wrong)
    expect(whole.ms).toBeLessThan(30_000);
  }, 300000);
});
