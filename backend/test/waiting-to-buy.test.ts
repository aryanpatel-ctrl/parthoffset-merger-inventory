/**
 * The "Waiting to buy" list (owner decision 2026-10-31; SAP: open purchase requisitions; the current RFQ list's
 * "Waiting to buy" rows), on the database and over HTTP: the approved MR lines the approver sent for RFQ with something
 * still to buy that no open RFQ asks and no open PO orders, one row per MR line, with the MR's own figures (a job line
 * what its reservation and free stock do not cover, an advance line all it needs); most urgent first; filters (item,
 * item type, supplier history, MR, type, urgency, department, plant, dates, search), paging, counts, the Excel export;
 * the buyers' rights (rfq_read, rfq_create or purchaseOrder_create) per plant.
 */
import type { INestApplication } from '@nestjs/common';
import bcrypt from 'bcryptjs';
import { Pool } from 'pg';
import { afterAll, beforeAll, beforeEach, describe, expect, inject, test, vi } from 'vitest';
import { randomUUID } from 'node:crypto';
import { AccessService } from '../src/core/authz/access.service';
import { DocumentService } from '../src/core/documents/documents.service';
import { MrInput, MrService } from '../src/modules/stock/mr.service';
import { ProcurementHooks } from '../src/modules/stock/procurement-hooks';
import { RfqService } from '../src/modules/purchasing/rfq.service';
import { StockLedgerService } from '../src/modules/stock/stock-ledger.service';
import { ITEM_TYPES, PURCHASED_ITEM_TYPES } from '../src/modules/masters/domain/item-types';
import { buyingSetup, inDays, registerTestJob } from './fixtures/purchasing';
import { expectExportMatchesList } from './fixtures/list-export';
import { startApp } from './helpers';

let app: INestApplication;
let http: Awaited<ReturnType<typeof startApp>>['http'];
let owner: Pool;
let s: Awaited<ReturnType<typeof buyingSetup>>;

const W = '/admin/rfqs/waiting-to-buy';
const PAPER = 'Art Card - 300 GSM - ITC';
/** Besides the buying setup's users: a buyer who only makes POs from earlier quotes, a Vapi buyer, someone with no buying right */
const EXTRA: [string, string[], 'ahd' | 'vapi'][] = [['pooja', ['purchaseOrder_create', 'purchaseOrder_read'], 'ahd'], ['vapiBuyer', ['rfq_read'], 'vapi'], ['outsider', ['stock_read', 'materialRequisition_read'], 'ahd']];

beforeAll(async () => {
  ({ app, http } = await startApp({ DEFAULT_TENANT_CODE: 'acme' }));
  owner = new Pool({ connectionString: inject('ownerUrl') });
  registerTestJob(app);
});
afterAll(async () => { await app.close(); await owner.end(); });
beforeEach(async () => {
  s = await buyingSetup(app, owner, http);
  const hash = await bcrypt.hash('pw', 4);
  for (const [name, perms, plant] of EXTRA) {
    const [{ id: roleId }] = (await owner.query(`insert into roles (tenant_id, name, permissions) values ($1, $2, $3) returning id`, [s.t.tenantId, `${name} role`, perms])).rows;
    const [{ id }] = (await owner.query(`insert into users (tenant_id, user_name, name, password_hash) values ($1, $2, $2, $3) returning id`, [s.t.tenantId, name, hash])).rows;
    await s.inT((ctx) => app.get(AccessService).assignRole(ctx, { userId: id, roleId, plantId: s.t[plant] }));
    s.t.users[name] = { id, token: (await http().post('/admin/auth/login').send({ userName: name, password: 'pw' })).body.accessToken };
  }
});

const as = (name: string) => ({ Authorization: `Bearer ${s.t.users[name].token}` });
const mrs = () => app.get(MrService);
const get = async (path: string, name = 'nita') => {
  const res = await http().get(path).set(as(name));
  expect(res.status, JSON.stringify(res.body)).toBe(200);
  return res.body.data;
};
const rows = async (path: string, name = 'nita') => (await get(path, name)).data as Record<string, unknown>[];
const keys = async (path: string, name = 'nita') => (await rows(path, name)).map((r) => `${r.mrNumber}/${r.lineNo}`);
/** An advance MR (bought in full), approved, sent for RFQ unless `send` is false */
const advance = async (input: MrInput, send = true) => {
  const mr = await s.inT(async (ctx) => mrs().create(ctx, { plantId: s.t.ahd, mrType: 'advance', purposeCategory: 'safety_stock', ...input }, await s.who('ravi')), 'ravi');
  await s.inT((ctx) => mrs().submit(ctx, mr.id), 'ravi');
  await s.inT(async (ctx) => mrs().review(ctx, await s.who('meena'), mr.id, mr.lines.map((l) => ({ lineId: l.id, decision: 'approve' as const }))), 'meena');
  if (send) await s.inT(async (ctx) => mrs().sendForRfq(ctx, await s.who('meena'), mr.id), 'meena');
  return s.inT((ctx) => mrs().get(ctx, mr.id));
};
const opening = (itemId: string, quantity: number) => s.inT((ctx) => app.get(StockLedgerService).post(ctx, { lines: [{ movementType: 'opening', itemId, storageLocationId: s.t.store, quantity, rate: 10 }] }));
/** Every row's to-buy is its MR line's own to-RFQ figure (MrService.figures) */
const sameAsMrFigures = async (list: Record<string, unknown>[]) => {
  for (const r of list) {
    const f = (await s.inT((ctx) => mrs().figures(ctx, r.mrId as string))).find((x) => x.lineId === r.mrLineId)?.figures;
    expect([r.mrNumber, r.lineNo, r.toBuy, r.inRfq, r.onOrder]).toEqual([r.mrNumber, r.lineNo, f?.toRfq, f?.inRfq, f?.onOrder]);
  }
};

/** An approved job MR for this much ink, sent for RFQ; its job in the given status */
const jobInk = async (quantity: number, requiredBy: string, jobStatus?: string) => {
  const jobDocId = await s.inT(async (ctx) => { const id = randomUUID(); await app.get(DocumentService).register(ctx, { id, docType: 'TJOB', companyId: s.t.companyId, plantId: s.t.ahd }); return id; });
  const mr = await s.inT((ctx) => mrs().create(ctx, { mrType: 'job', plantId: s.t.ahd, jobDocId, requiredBy, lines: [{ itemId: s.t.ink, quantity }] }), 'ravi');
  await s.inT((ctx) => mrs().submit(ctx, mr.id), 'ravi');
  await s.inT(async (ctx) => mrs().review(ctx, await s.who('meena'), mr.id, mr.lines.map((l) => ({ lineId: l.id, decision: 'approve' as const }))), 'meena');
  await s.inT(async (ctx) => mrs().sendForRfq(ctx, await s.who('meena'), mr.id), 'meena');
  if (jobStatus) await owner.query(`update documents set status = $1 where id = $2`, [jobStatus, jobDocId]);
  return s.inT((ctx) => mrs().get(ctx, mr.id));
};

describe('the list and the MR are one calculation', () => {
  test('what an advance purchase already brings is not asked to be bought again: part covered, only the rest; fully covered, the line is gone from the list and the counts', async () => {
    const stockBuy = await advance({ lines: [{ itemId: s.t.ink, quantity: 3 }] });
    await s.inT(async (ctx) => app.get(RfqService).create(ctx, { plantId: s.t.ahd, lines: [{ mrLineId: stockBuy.lines[0].id }], suppliers: [s.t.local] }, await s.who('nita')), 'nita');
    const job = await jobInk(5, inDays(10));
    const now = await rows(W);
    expect(now.map((r) => [r.mrNumber, r.toBuy])).toEqual([[job.number, 2]]);
    await sameAsMrFigures(now);

    const more = await advance({ lines: [{ itemId: s.t.ink, quantity: 2 }] });
    await s.inT(async (ctx) => app.get(RfqService).create(ctx, { plantId: s.t.ahd, lines: [{ mrLineId: more.lines[0].id }], suppliers: [s.t.local] }, await s.who('nita')), 'nita');
    expect(await rows(W)).toEqual([]);
    expect(await get(`${W}/counts`)).toMatchObject({ lines: 0, mrs: 0, items: 0 });
  });

  test('stock stays with the job on the floor: the waiting job with the earlier date is the one short', async () => {
    const floor = await jobInk(5, inDays(30), 'released');
    const waiting = await jobInk(5, inDays(5));
    await opening(s.t.ink, 5);
    const now = await rows(W);
    expect(now.map((r) => [r.mrNumber, r.toBuy, r.reserved])).toEqual([[waiting.number, 5, 0]]);
    expect(now.some((r) => r.mrNumber === floor.number)).toBe(false);
    await sameAsMrFigures(now);
  });

  test('goods bought and received for a job stay with that job: the other job in the queue is the one short', async () => {
    const first = await jobInk(5, inDays(5));
    const bought = await jobInk(5, inDays(30));
    await opening(s.t.ink, 5);
    const spy = vi.spyOn(app.get(ProcurementHooks), 'received').mockImplementation(async (_ctx, ids) => new Map(ids.filter((id) => id === bought.lines[0].id).map((id) => [id, 5])));
    try {
      const now = await rows(W);
      expect(now.map((r) => [r.mrNumber, r.toBuy])).toEqual([[first.number, 5]]);
      await sameAsMrFigures(now);
    } finally { spy.mockRestore(); }
  });

  test('a page holds only lines with something to buy, and the total counts only those', async () => {
    await jobInk(5, inDays(1));
    await jobInk(5, inDays(2));
    const covered = await advance({ lines: [{ itemId: s.t.ink, quantity: 50 }] });
    await s.inT(async (ctx) => app.get(RfqService).create(ctx, { plantId: s.t.ahd, lines: [{ mrLineId: covered.lines[0].id }], suppliers: [s.t.local] }, await s.who('nita')), 'nita');
    const buy = await advance({ urgency: 'critical', lines: [{ itemId: s.t.paper, quantity: 100 }] });
    const page = await get(`${W}?limit=1`);
    expect(page.data.map((r: { mrNumber: string }) => r.mrNumber)).toEqual([buy.number]);
    expect(page.pagination).toMatchObject({ total: 1, totalPages: 1, hasNextPage: false });
  });
});

describe('what is waiting to be bought', () => {
  test('approved lines sent for RFQ with something left to buy, as the MR\'s own figures (job lines net of their stock, advance lines in full), most urgent first; gone once asked or ordered', async () => {
    const [{ id: stores }] = (await owner.query(`insert into departments (tenant_id, name) values ($1, 'Stores') returning id`, [s.t.tenantId])).rows;
    const job = await s.approvedMr();
    const urgent = await advance({ urgency: 'critical', requiredBy: inDays(3), departmentId: stores, lines: [{ itemId: s.t.ink, quantity: 20 }] });
    // Approved but not sent for RFQ by the approver, and a draft: not waiting
    await advance({ lines: [{ itemId: s.t.paper, quantity: 400 }] }, false);
    await s.inT(async (ctx) => mrs().create(ctx, { plantId: s.t.ahd, mrType: 'advance', purposeCategory: 'safety_stock', lines: [{ itemId: s.t.paper, quantity: 50 }] }, await s.who('ravi')), 'ravi');

    const list = await rows(W);
    expect(list.map((r) => [r.mrNumber, r.lineNo, r.itemName, r.toBuy, r.uom, r.urgency, r.mrType])).toEqual([
      [urgent.number, 1, 'Process Cyan', 20, 'Kg', 'critical', 'advance'],
      [job.number, 1, PAPER, 3000, 'Sheets', 'normal', 'job'],
      [job.number, 2, 'Process Cyan', 5, 'Kg', 'normal', 'job'],
    ]);
    expect(list[0]).toMatchObject({
      mrId: urgent.id, mrLineId: urgent.lines[0].id, itemType: 'ink', itemTypeLabel: ITEM_TYPES.ink.label, specification: '', approvedQty: 20, stillToIssue: 20, inRfq: 0, onOrder: 0, received: 0,
      requiredBy: inDays(3), urgencyLabel: 'Critical', departmentId: stores, departmentName: 'Stores', jobDocId: null, jobNumber: null, plantId: s.t.ahd, plantName: 'Ahmedabad',
      requestedByName: 'ravi', waitingSince: inDays(0), lastPurchase: null, lastSupplierName: null, reorderOf: null,
    });
    expect(list[1]).toMatchObject({ jobDocId: job.jobDocId, jobNumber: expect.stringMatching(/^JC-/), requiredBy: null, departmentName: null });
    expect((await get(W)).pagination).toEqual({ total: 3, page: 1, limit: 10, totalPages: 1, hasNextPage: false, hasPrevPage: false });
    await sameAsMrFigures(list);

    // 4 Kg of ink in stock: the job's ink line is reserved 4 of it, so only 1 is still to buy; the advance line buys all
    await opening(s.t.ink, 4);
    expect((await rows(W)).map((r) => [r.mrNumber, r.lineNo, r.toBuy, r.reserved, r.free])).toEqual([[urgent.number, 1, 20, 0, 0], [job.number, 1, 3000, 0, 0], [job.number, 2, 1, 4, 0]]);
    // Part of the paper asked in a draft RFQ (an open RFQ): 2000 still to buy; the rest of the ink asked: no longer waiting
    const rfqs = app.get(RfqService);
    await s.inT(async (ctx) => rfqs.create(ctx, { plantId: s.t.ahd, lines: [{ mrLineId: job.lines[0].id, quantity: 1000 }, { mrLineId: job.lines[1].id, quantity: 1 }], suppliers: [s.t.local] }, await s.who('nita')), 'nita');
    const now = await rows(W);
    expect(now.map((r) => [r.mrNumber, r.lineNo, r.toBuy, r.inRfq])).toEqual([[urgent.number, 1, 20, 0], [job.number, 1, 2000, 1000]]);
    await sameAsMrFigures(now);
    // Bought on a PO from an earlier quote, or asked in full: gone from the list (the paper here)
    await s.inT(async (ctx) => rfqs.create(ctx, { plantId: s.t.ahd, lines: [{ mrLineId: job.lines[0].id, quantity: 2000 }], suppliers: [s.t.mumbai] }, await s.who('nita')), 'nita');
    expect(await keys(W)).toEqual([`${urgent.number}/1`]);
  });

  test('filters: item, item type, MR, type, urgency, department, plant, dates (sent for RFQ on), search; paging; the counts; the export', async () => {
    const [{ id: printing }] = (await owner.query(`insert into departments (tenant_id, name) values ($1, 'Printing') returning id`, [s.t.tenantId])).rows;
    const job = await s.approvedMr();
    const high = await advance({ urgency: 'high', departmentId: printing, lines: [{ itemId: s.t.paper, quantity: 500, specification: 'grain long' }] });
    const late = await advance({ requiredBy: inDays(1), lines: [{ itemId: s.t.ink, quantity: 3 }] });
    await owner.query(`update material_requisitions set required_by = $1 where id = $2`, [inDays(-1), late.id]);
    const all = [`${high.number}/1`, `${late.number}/1`, `${job.number}/1`, `${job.number}/2`];
    expect(await keys(W)).toEqual(all);
    expect(await keys(`${W}?itemId=${s.t.ink}`)).toEqual([`${late.number}/1`, `${job.number}/2`]);
    expect(await keys(`${W}?itemType=paper`)).toEqual([`${high.number}/1`, `${job.number}/1`]);
    expect(await keys(`${W}?mrId=${job.id}`)).toEqual([`${job.number}/1`, `${job.number}/2`]);
    expect(await keys(`${W}?mrType=advance`)).toEqual([`${high.number}/1`, `${late.number}/1`]);
    expect(await keys(`${W}?jobDocId=${job.jobDocId}`)).toEqual([`${job.number}/1`, `${job.number}/2`]);
    expect(await keys(`${W}?urgency=high,critical`)).toEqual([`${high.number}/1`]);
    expect(await keys(`${W}?departmentId=${printing}`)).toEqual([`${high.number}/1`]);
    expect(await keys(`${W}?plantId=${s.t.vapi}`)).toEqual([]);
    expect(await keys(`${W}?fromDate=${inDays(0)}&toDate=${inDays(0)}`)).toEqual(all);
    expect(await keys(`${W}?toDate=${inDays(-1)}`)).toEqual([]);
    expect(await keys(`${W}?q=grain`)).toEqual([`${high.number}/1`]);
    expect(await keys(`${W}?q=process cyan`)).toEqual([`${late.number}/1`, `${job.number}/2`]);
    expect(await keys(`${W}?q=${job.number}`)).toEqual([`${job.number}/1`, `${job.number}/2`]);
    // Paging
    const first = await get(`${W}?limit=3`);
    expect([first.data.length, first.pagination.total, first.pagination.hasNextPage]).toEqual([3, 4, true]);
    expect((await rows(`${W}?limit=3&page=2`)).map((r) => `${r.mrNumber}/${r.lineNo}`)).toEqual([`${job.number}/2`]);
    // Wrong filters, with what is wrong
    for (const [q, message] of [['urgency=urgent', 'The urgency is normal, high, critical ("urgent")'], ['itemType=board', `The item type is ${PURCHASED_ITEM_TYPES.join(', ')} ("board")`], ['mrType=urgent', 'The MR type is job, advance, supplementary, reorder ("urgent")']]) {
      const res = await http().get(`${W}?${q}`).set(as('nita'));
      expect([res.status, res.body.message]).toEqual([422, message]);
    }

    // The counts for the same filters: lines, MRs, items, needed before today, per urgency and item type
    const byType = Object.fromEntries(PURCHASED_ITEM_TYPES.map((t) => [t, 0]));
    expect(await get(`${W}/counts`)).toEqual({ lines: 4, mrs: 3, items: 2, overdue: 1, byUrgency: { critical: 0, high: 1, normal: 3 }, byItemType: { ...byType, paper: 2, ink: 2 } });
    expect(await get(`${W}/counts?itemType=ink`)).toEqual({ lines: 2, mrs: 2, items: 1, overdue: 1, byUrgency: { critical: 0, high: 0, normal: 2 }, byItemType: { ...byType, ink: 2 } });

    // The export: the same rows and order, its own columns
    const out = await expectExportMatchesList(http, W, as('nita'), 'waitingToBuy');
    expect(out.cells[0]).toEqual([high.number, 1, PAPER, 'grain long', 'Paper', 500, 'Sheets', null, 'High', 'Printing', null, new Date(`${inDays(0)}T00:00:00Z`), null, null, 'Ahmedabad']);
    await expectExportMatchesList(http, `${W}?itemType=ink`, as('pooja'), 'waitingToBuy');
  });

  test('supplier history: the item bought from (or quoted by) that supplier before; each row says where it was last bought', async () => {
    const { po } = await s.sentPo('local');
    const fresh = await s.approvedMr();
    // Gujarat Board House sold both items on the sent PO; Shree Paper Mart never quoted or sold them
    expect(await keys(`${W}?supplierId=${s.t.local}`)).toEqual([`${fresh.number}/1`, `${fresh.number}/2`]);
    expect(await keys(`${W}?supplierId=${s.t.mumbai}`)).toEqual([]);
    const paper = (await rows(W)).find((r) => r.mrLineId === fresh.lines[0].id);
    expect(paper).toMatchObject({ lastSupplierName: 'Gujarat Board House', lastRate: 9.2, lastPurchase: { supplierId: s.t.local, supplierName: 'Gujarat Board House', poNumber: po.number, rate: 9.2, uom: 'Sheets', on: inDays(0) } });
    // A quote counts as history too: Shree quotes the paper on a new RFQ for another MR
    const other = await s.sentRfq();
    await s.quote(other.rfq.id, { supplierId: s.t.mumbai, validUntil: inDays(10), lines: [{ rfqLineId: other.rfq.lines[0].id, rate: 9, gstPercent: 12 }] });
    expect(await keys(`${W}?supplierId=${s.t.mumbai}`)).toEqual([`${fresh.number}/1`]);
  });
});

describe('rights', () => {
  test('the buyers\' (rfq_read, rfq_create or purchaseOrder_create, as the earlier quotes), each for its plants; 403 without any of them', async () => {
    const job = await s.approvedMr();
    for (const name of ['nita', 'pooja']) expect(await keys(W, name)).toEqual([`${job.number}/1`, `${job.number}/2`]);
    expect(await keys(W, 'vapiBuyer')).toEqual([]);
    for (const path of [W, `${W}/counts`, `${W}/export`]) {
      for (const name of ['outsider', 'ravi']) {
        const res = await http().get(path).set(as(name));
        expect([res.status, res.body.message], `${path} ${name}`).toEqual([403, 'You do not have the right to do this (rfq_read or rfq_create or purchaseOrder_create)']);
      }
    }
  });
});
