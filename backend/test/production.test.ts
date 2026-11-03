/**
 * Job Sheets, Job Cards and the MR made from a Job Card, on the database: a sheet with two artworks and an order's
 * batches split across sheets (printing sheets, pending, the production limit); completed only with every artwork
 * approved (a cancelled one doesn't count); the order's quantity reaching pending sheets only (the current app's
 * Update Quantity bug); Job Card numbers (typed for imports), one open card per sheet, the figures of its moment,
 * the sales lock seeing it, cancel and revoke; the card's MR (paper and inks), one main MR, the paper limit at
 * create / edit / submit, no MR on a cancelled or complete card, complete and cancel waiting for its MRs, edits
 * locked while one is open; the material it needs, live; the order increase and its undo; rights by plant.
 */
import { randomUUID } from 'node:crypto';
import type { INestApplication } from '@nestjs/common';
import bcrypt from 'bcryptjs';
import { Pool } from 'pg';
import { afterAll, beforeAll, beforeEach, describe, expect, inject, test } from 'vitest';
import { legacyId } from '../src/compat/compat-ids';
import { AccessService } from '../src/core/authz/access.service';
import { DocumentTypeRegistry } from '../src/core/documents/document-types';
import { DocumentService } from '../src/core/documents/documents.service';
import { defineLifecycle } from '../src/core/documents/lifecycle';
import { DomainError } from '../src/core/domain-error';
import { OrgService } from '../src/core/org/org.service';
import { SettingsService } from '../src/core/settings/settings.service';
import { gstinCheckChar } from '../src/core/tax/gstin';
import { Ctx, DbService } from '../src/db/db.service';
import { AuthService } from '../src/modules/auth/auth.service';
import { MrInput, MrService } from '../src/modules/stock/mr.service';
import { StockLedgerService } from '../src/modules/stock/stock-ledger.service';
import { localToday } from '../src/common/local-dates';
import { CategoriesService } from '../src/modules/masters/categories.service';
import { ClientsService } from '../src/modules/masters/clients.service';
import { ItemsService } from '../src/modules/masters/items.service';
import { MachinesService } from '../src/modules/masters/machines.service';
import { MaterialRulesService } from '../src/modules/masters/material-rules.service';
import { MANUFACTURING } from '../src/modules/production/manufacturing-settings';
import { ProcessOptionsService } from '../src/modules/masters/process-options.service';
import { OrderModesService } from '../src/modules/masters/order-modes.service';
import { PaperTypesService } from '../src/modules/masters/paper-types.service';
import { ProductsService } from '../src/modules/masters/products.service';
import { JobCardService } from '../src/modules/production/job-card.service';
import { JobSheetInput, JobSheetService } from '../src/modules/production/job-sheet.service';
import { OrderFlowService } from '../src/modules/sales/order-flow.service';
import { OrderInput, OrdersService } from '../src/modules/sales/orders.service';
import { SobService } from '../src/modules/sales/sob.service';
import { startApp } from './helpers';

let app: INestApplication;
let http: Awaited<ReturnType<typeof startApp>>['http'];
let owner: Pool;
let db: DbService;
let t: {
  tenantId: string; companyId: string; ahd: string; vapi: string; store: string; mode: string; client: string; product: string; product2: string; product3: string;
  paperType: string; paper: string; board: string; machine: string; inks: Record<'c' | 'm' | 'y' | 'k' | 'pantone', string>; users: Record<string, { id: string; token: string }>;
};

const gstin = (first14: string) => first14 + gstinCheckChar(first14);
const refusal = (p: Promise<unknown>) => p.then(() => null, (e: Error & { cause?: Error }) => (e instanceof DomainError ? e.message : e.cause?.message || e.message));
const inT = <T>(work: (ctx: Ctx) => Promise<T>, name = 'admin') => db.inContext({ tenantId: t.tenantId, userId: t.users[name].id }, work);
const who = (name: string) => app.get(AuthService).principal(t.users[name].token);
const year = () => localToday('Asia/Kolkata').slice(0, 4);
const sheets = () => app.get(JobSheetService);
const cards = () => app.get(JobCardService);
const mrs = () => app.get(MrService);
const flow = () => app.get(OrderFlowService);
const setStatus = (id: string, status: string) => owner.query('update documents set status = $2 where id = $1', [id, status]);

/** An order made into its SOB (front CMYK + Pantone) and its ArtWork (the ArtWork module's, or a stand-in) */
const order = async (input: Partial<OrderInput> = {}, sobProcess: Record<string, unknown> = {}) => inT(async (ctx) => {
  const [o] = await app.get(OrdersService).create(ctx, { plantId: t.ahd, orderModeId: t.mode, clientId: t.client, productId: t.product, quantity: 10000, ...input });
  const { sob } = await flow().completeOrder(ctx, o.id);
  await app.get(SobService).update(ctx, sob.id, { processSide: 'front', front: { colors: { c: true, m: true, y: true, k: true, pantone: true }, pantoneInkIds: [t.inks.pantone] }, ...sobProcess });
  await flow().completeSob(ctx, sob.id);
  const docs = app.get(DocumentService);
  let aw = (await docs.flow(ctx, sob.id)).find((f) => f.depth === 1 && f.docType === 'AW')?.id;
  if (!aw) {
    aw = randomUUID();
    await docs.register(ctx, { id: aw, docType: 'AW', companyId: sob.companyId, plantId: sob.plantId, from: { id: sob.id, relation: 'designed_as' } });
  }
  return { order: await app.get(OrdersService).get(ctx, o.id), sob: await app.get(SobService).get(ctx, sob.id), aw };
});
/** A sheet at Ahmedabad on its press (a Vapi sheet names no machine: the press stands at Ahmedabad) */
const sheetInput = (rows: JobSheetInput['rows'], extra: Partial<JobSheetInput> = {}): JobSheetInput => ({
  plantId: t.ahd, paperItemId: t.paper, paperCut: 2, wastage: 100, jobSize: '20 x 30', machineName: (extra.plantId ?? t.ahd) === t.ahd ? 'Heidelberg CD 102' : null,
  frontImageUrl: 'https://files.example/front.png', rows, ...extra,
});
const plan = (rows: JobSheetInput['rows'], extra: Partial<JobSheetInput> = {}) => inT((ctx) => sheets().create(ctx, sheetInput(rows, extra)));
/** A complete sheet of one order (its artwork approved) and its Job Card */
const cardFor = async (o: Awaited<ReturnType<typeof order>>, ups = 4, extra: { number?: string } = {}) => {
  const sheet = await plan([{ artworkId: o.aw, ups, productionQty: o.order.quantity }]);
  await setStatus(o.aw, 'approved');
  await inT((ctx) => sheets().complete(ctx, sheet.id));
  return { sheet, card: await inT((ctx) => cards().generate(ctx, { jobSheetId: sheet.id, ...extra })) };
};
const raiseMr = (cardId: string, by = 'admin') => inT(async (ctx) => cards().raiseMr(ctx, await who(by), cardId), by);
const mr = (input: Partial<MrInput>) => inT((ctx) => mrs().create(ctx, { plantId: t.ahd, ...input }));
const approveAll = async (mrId: string) => {
  await inT((ctx) => mrs().submit(ctx, mrId));
  const m = await inT((ctx) => mrs().get(ctx, mrId));
  return inT(async (ctx) => mrs().review(ctx, await who('admin'), mrId, m.lines.map((l) => ({ lineId: l.id, decision: 'approve' as const }))));
};

beforeAll(async () => {
  ({ app, http } = await startApp());
  owner = new Pool({ connectionString: inject('ownerUrl') });
  db = app.get(DbService);
  const types = app.get(DocumentTypeRegistry);
  // Stand-ins for documents other modules make: an ArtWork (its status set directly), another job
  if (!types.has('AW')) types.register({ type: 'AW', label: 'ArtWork', numberPattern: 'AW-{#}', readRights: ['artWork_read'], lifecycle: defineLifecycle({ initial: 'pending', closed: ['cancelled'], actions: { cancel: { from: ['pending', 'approved'], to: 'cancelled' } } }) });
  if (!types.has('TJOB')) types.register({ type: 'TJOB', label: 'Job', numberPattern: 'TJ-{#}', readRights: ['jobcardgenerate_read'], lifecycle: defineLifecycle({ initial: 'open', closed: ['done'], actions: { finish: { from: ['open'], to: 'done' } } }) });
});
afterAll(async () => { await app.close(); await owner.end(); });

beforeEach(async () => {
  await owner.query(`truncate table ${(await owner.query(`select string_agg(quote_ident(tablename), ', ') as t from pg_tables where schemaname = 'public'`)).rows[0].t} restart identity cascade`);
  const [{ id: tenantId }] = (await owner.query(`insert into tenants (code, name) values ('parth', 'Parth Offset') returning id`)).rows;
  const made = await db.inContext({ tenantId }, async (ctx) => {
    const org = app.get(OrgService);
    const c = await org.createCompany(ctx, { code: 'PARTH', name: 'Parth Offset', gstin: gstin('24AAACP1234A1Z') });
    const ahd = await org.createPlant(ctx, { companyId: c.id, code: 'AHD', name: 'Ahmedabad' });
    const vapi = await org.createPlant(ctx, { companyId: c.id, code: 'VAPI', name: 'Vapi' });
    const store = await org.createStorageLocation(ctx, { plantId: ahd.id, code: 'STORE', name: 'Main store' });
    const pt = await app.get(PaperTypesService).create(ctx, { name: 'Art Card' });
    const cat = await app.get(CategoriesService).create(ctx, { name: 'Box', paperTypeIds: [pt.id] });
    const mode = await app.get(OrderModesService).create(ctx, { name: 'EMail' });
    const client = await app.get(ClientsService).create(ctx, { name: 'Sun Pharma Ltd', gstin: '27AAPFU0939F1ZV', addresses: [{ kind: 'office', address: '17 B Mahal Industrial Estate', state: 'Maharashtra', city: 'Mumbai', district: 'Mumbai', pincode: '400093' }] });
    const products = app.get(ProductsService);
    const items = app.get(ItemsService);
    const ink = async (name: string) => (await items.create(ctx, { itemType: 'ink', name })).id;
    return {
      companyId: c.id, ahd: ahd.id, vapi: vapi.id, store: store.id, mode: mode.id, client: client.id, paperType: pt.id,
      product: (await products.create(ctx, { name: 'Pantop 40 carton', categoryId: cat.id, clientId: client.id, gsm: 300, rate: 12.5 })).id,
      product2: (await products.create(ctx, { name: 'Pantop 20 carton', categoryId: cat.id, clientId: client.id, gsm: 300, rate: 9 })).id,
      product3: (await products.create(ctx, { name: 'Pantop 10 carton', categoryId: cat.id, clientId: client.id, gsm: 300, rate: 7 })).id,
      paper: (await items.create(ctx, { itemType: 'paper', attributes: { quality: 'Art Card', gsm: 300, mill: 'ITC', widthIn: 20, lengthIn: 30 } })).id,
      board: (await items.create(ctx, { itemType: 'other', name: 'Corrugated board' })).id,
      // A press of the main plant (Ahmedabad: the first plant by code)
      machine: (await app.get(MachinesService).create(ctx, { name: 'Heidelberg CD 102', machineType: 'Printing' })).id,
      inks: { c: await ink('Process Cyan'), m: await ink('Process Magenta'), y: await ink('Process Yellow'), k: await ink('Process Black'), pantone: await ink('Pantone 186 C') },
    };
  });
  const hash = await bcrypt.hash('pw', 4);
  const role = async (name: string, perms: string[]) => (await owner.query(`insert into roles (tenant_id, name, permissions) values ($1, $2, $3) returning id`, [tenantId, name, perms])).rows[0].id;
  const planner = ['jobSheetPreparation_create', 'jobSheetPreparation_read', 'jobSheetPreparation_update', 'jobcardgenerate_create', 'jobcardgenerate_read', 'jobcardgenerate_update'];
  const assignments: [string, string, string | null][] = [
    ['admin', await role('Admin', ['*']), null],
    ['planner', await role('Planner', planner), made.ahd],
    ['store', await role('Store', ['materialRequisition_create', 'materialRequisition_read', 'materialRequisition_update']), made.ahd],
  ];
  const users: Record<string, { id: string; token: string }> = {};
  for (const [name, roleId, plantId] of assignments) {
    const [{ id }] = (await owner.query(`insert into users (tenant_id, user_name, name, password_hash) values ($1, $2, $2, $3) returning id`, [tenantId, name, hash])).rows;
    await db.inContext({ tenantId }, (ctx) => app.get(AccessService).assignRole(ctx, { userId: id, roleId, plantId }));
    users[name] = { id, token: (await http().post('/admin/auth/login').send({ userName: name, password: 'pw', company: 'parth' })).body.accessToken };
  }
  t = { tenantId, ...made, users };
  await inT((ctx) => app.get(SettingsService).set(ctx, 'production.process_inks', { c: t.inks.c, m: t.inks.m, y: t.inks.y }));
});

describe('Job Sheets', () => {
  test('two artworks on one sheet, an order\'s batches split across sheets: printing and paper sheets, pending, the production limit', async () => {
    const a = await order();
    const b = await order({ productId: t.product2, quantity: undefined, batchRequired: true, batches: [{ name: 'B1', quantity: 6000 }, { name: 'B2', quantity: 4000 }] });
    const [b1, b2] = b.order.batches;
    const s1 = await plan([{ artworkId: a.aw, ups: 4, productionQty: 10000 }, { artworkId: b.aw, batches: [{ batchId: b1.id, ups: 2, productionQty: 6000 }] }]);
    // The most a position needs: 10,000 at 4 UPS = 2,500, batch B1 6,000 at 2 UPS = 3,000 → 3,000; paper (3,000 + 100) ÷ 2
    expect(s1).toMatchObject({ number: expect.stringMatching(new RegExp(`^JS-${year()}-0001$`)), status: 'pending', sheetQuantity: 3000, paperSheets: 1550, paperName: 'Art Card - 300 GSM - ITC' });
    expect(s1.rows.map((r) => [r.orderNumber, r.ups, r.productionQty, r.orderQuantity, r.pendingQty, r.batches.map((x) => [x.name, x.ups, x.productionQty, x.pendingQty])])).toEqual([
      [a.order.number, 4, 10000, 10000, 0, []], [b.order.number, 2, 6000, 10000, 4000, [['B1', 2, 6000, 0]]],
    ]);
    const docFlow = await inT((ctx) => app.get(DocumentService).flow(ctx, s1.id));
    expect(docFlow.filter((f) => f.depth === -1).map((f) => [f.id, f.relation])).toEqual([[a.aw, 'planned_in'], [b.aw, 'planned_in']]);

    // B1 is all planned; B2 may take what is pending + 5,000
    expect(await refusal(plan([{ artworkId: b.aw, batches: [{ batchId: b1.id, ups: 2, productionQty: 100 }] }]))).toMatch(/batch B1: nothing is pending \(all of it is planned on other Job Sheets\)$/);
    expect(await refusal(plan([{ artworkId: b.aw, batches: [{ batchId: b2.id, ups: 1, productionQty: 9001 }] }]))).toMatch(/batch B2: at most 9000 \(4000 pending \+ 5000\)$/);
    expect(await refusal(plan([{ artworkId: a.aw, ups: 4, productionQty: 10 }]))).toMatch(/^Row 1 \(.+\): nothing is pending/);
    const s2 = await plan([{ artworkId: b.aw, batches: [{ batchId: b2.id, ups: 1, productionQty: 4000 }] }]);
    expect([s2.sheetQuantity, s2.paperSheets, s2.rows[0].batches[0].pendingQty]).toEqual([4000, 2050, 0]);

    // Checks on the sheet and its rows
    expect(await refusal(plan([{ artworkId: a.aw, ups: 1, productionQty: 1 }], { paperItemId: t.board }))).toBe('Corrugated board is not a paper');
    expect(await refusal(plan([{ artworkId: a.aw, ups: 1, productionQty: 1 }], { frontImageUrl: '' }))).toBe('The front image is required (the uploaded image\'s link)');
    expect(await refusal(plan([{ artworkId: b.aw, ups: 2, productionQty: 1 }]))).toMatch(/is in batches: give the UPS and production of each batch$/);
    expect(await refusal(plan([{ artworkId: a.aw, batches: [{ batchId: b1.id, ups: 1, productionQty: 1 }] }]))).toMatch(/is not in batches$/);
    expect(await refusal(plan([{ artworkId: a.aw, ups: 0, productionQty: 1 }]))).toMatch(/the UPS is a whole number, more than 0$/);
    expect(await refusal(plan([{ artworkId: a.sob.id, ups: 1, productionQty: 1 }]))).toMatch(/^Row 1: SOB-\d+ is not an ArtWork$/);
    const c = await order({ productId: t.product3 });
    expect(await refusal(plan([{ artworkId: c.aw, ups: 1, productionQty: 1 }, { artworkId: c.aw, ups: 1, productionQty: 1 }]))).toBe('Row 2 repeats row 1 (the same ArtWork)');
    await setStatus(c.aw, 'cancelled');
    expect(await refusal(plan([{ artworkId: c.aw, ups: 1, productionQty: 1 }]))).toMatch(/^Row 1: ArtWork .+ is cancelled$/);
    await setStatus(c.aw, 'pending');
    // With no extra allowed for the plant, production stays within what is pending
    await inT((ctx) => app.get(SettingsService).set(ctx, 'production.max_over_order', 0, { plantId: t.ahd }));
    expect(await refusal(plan([{ artworkId: c.aw, ups: 1, productionQty: 10001 }]))).toMatch(/at most 10000 \(10000 pending \+ 0\)$/);

    // Cancelled, a sheet's plan is pending again; edited, the plan is replaced and the flow follows
    await inT((ctx) => sheets().cancel(ctx, s2.id, 'merged into another sheet'));
    expect((await inT((ctx) => sheets().get(ctx, s1.id))).rows[1].pendingQty).toBe(4000);
    const edited = await inT((ctx) => sheets().update(ctx, s1.id, { rows: [{ artworkId: b.aw, batches: [{ batchId: b1.id, ups: 2, productionQty: 6000 }, { batchId: b2.id, ups: 1, productionQty: 4000 }] }], reason: 'A printed alone' }));
    // B1 6,000 at 2 UPS = 3,000 sheets, B2 4,000 at 1 UPS = 4,000: the sheet runs 4,000
    expect([edited.sheetQuantity, edited.revision, edited.rows.map((r) => r.ups)]).toEqual([4000, 2, [3]]);
    expect((await inT((ctx) => app.get(DocumentService).flow(ctx, s1.id))).filter((f) => f.depth === -1).map((f) => f.id)).toEqual([b.aw]);
    expect((await owner.query(`select reason from change_log where doc_id = $1 and action = 'update'`, [s1.id])).rows.map((r) => r.reason)).toEqual(['A printed alone']);
  });

  test('completed only when every artwork on it is approved (a cancelled ArtWork doesn\'t count); then fixed until reopened', async () => {
    const a = await order();
    const b = await order({ productId: t.product2 });
    const sheet = await plan([{ artworkId: a.aw, ups: 4, productionQty: 10000 }, { artworkId: b.aw, ups: 2, productionQty: 10000 }]);
    const complete = () => inT((ctx) => sheets().complete(ctx, sheet.id));
    expect(await refusal(complete())).toMatch(/^JS-\d{4}-0001 can't be completed: every artwork on JS-\d{4}-0001 must be approved \(.+ is pending; .+ is pending\)$/);
    await setStatus(a.aw, 'approved');
    await setStatus(b.aw, 'cancelled');
    expect(await refusal(complete())).toMatch(/\(.+ is cancelled: take it off the sheet\)$/);
    await setStatus(b.aw, 'approved');
    const done = await complete();
    expect([done.status, done.completedAt !== null, done.rows.map((r) => r.completedQty)]).toEqual(['complete', true, [10000, 10000]]);
    expect(await refusal(inT((ctx) => sheets().update(ctx, sheet.id, { notes: 'x' })))).toMatch(/is complete: reopen it to change the plan$/);
    const reopened = await inT((ctx) => sheets().reopen(ctx, sheet.id, 'UPS to change'));
    expect([reopened.status, reopened.rows.map((r) => r.completedQty)]).toEqual(['pending', [0, 0]]);
  });

  test('the order\'s quantity reaches pending sheets only, where production was not planned by hand; complete sheets and Job Cards keep theirs', async () => {
    const a = await order();
    const c = await order({ productId: t.product2 });
    const d = await order({ productId: t.product3, quantity: undefined, batchRequired: true, batches: [{ name: 'D1', quantity: 6000 }, { name: 'D2', quantity: 4000 }] });
    const followed = await plan([{ artworkId: a.aw, ups: 4, productionQty: 10000 }]);
    const byHand = await plan([{ artworkId: c.aw, ups: 4, productionQty: 8000 }]);
    const [d1, d2] = d.order.batches;
    const batches = await plan([{ artworkId: d.aw, batches: [{ batchId: d1.id, ups: 2, productionQty: 6000 }, { batchId: d2.id, ups: 2, productionQty: 4000 }] }]);
    const uq = (o: Awaited<ReturnType<typeof order>>, input: Parameters<OrderFlowService['updateQuantity']>[2]) => inT((ctx) => flow().updateQuantity(ctx, o.sob.id, input));

    // The current app counted every active sheet as complete: a pending sheet never followed. Here it does
    await uq(a, { quantity: 16000, reason: 'client increased the order' });
    const after = await inT((ctx) => sheets().get(ctx, followed.id));
    expect([after.rows[0].productionQty, after.sheetQuantity, after.revision]).toEqual([16000, 4000, 2]);
    expect((await owner.query(`select reason from change_log where doc_id = $1 and action = 'update'`, [followed.id])).rows[0].reason).toMatch(/: quantity 10000 → 16000 \(Update Quantity on .+: client increased the order\)$/);
    await uq(c, { quantity: 12000, reason: 'more' });
    expect((await inT((ctx) => sheets().get(ctx, byHand.id))).rows[0].productionQty).toBe(8000);

    // Batches: each follows; a batch the order drops leaves the pending plan
    await uq(d, { quantity: 9000, reason: 'D2 dropped', batches: [{ id: d1.id, name: 'D1', quantity: 9000 }] });
    const batched = await inT((ctx) => sheets().get(ctx, batches.id));
    expect([batched.rows[0].batches.map((x) => [x.name, x.productionQty]), batched.rows[0].ups, batched.sheetQuantity]).toEqual([[['D1', 9000]], 2, 4500]);

    // On a complete sheet a dropped batch stays, by its name (the order no longer has its id)
    const e = await order({ productId: t.product2, quantity: undefined, batchRequired: true, batches: [{ name: 'E1', quantity: 500 }, { name: 'E2', quantity: 700 }] });
    const doneSheet = await plan([{ artworkId: e.aw, batches: e.order.batches.map((x) => ({ batchId: x.id, ups: 1, productionQty: x.quantity })) }]);
    await setStatus(e.aw, 'approved');
    await inT((ctx) => sheets().complete(ctx, doneSheet.id));
    await uq(e, { quantity: 500, reason: 'E2 dropped', batches: [{ id: e.order.batches[0].id, name: 'E1', quantity: 500 }] });
    expect((await inT((ctx) => sheets().get(ctx, doneSheet.id))).rows[0].batches.map((x) => [x.name, x.batchId === null, x.productionQty, x.orderQuantity])).toEqual([['E1', false, 500, 500], ['E2', true, 700, null]]);

    // A complete sheet and its Job Card keep the figures they had
    await setStatus(a.aw, 'approved');
    await inT((ctx) => sheets().complete(ctx, followed.id));
    const { card } = { card: await inT((ctx) => cards().generate(ctx, { jobSheetId: followed.id })) };
    await uq(a, { quantity: 20000, reason: 'again' });
    expect((await inT((ctx) => sheets().get(ctx, followed.id))).rows[0].productionQty).toBe(16000);
    const kept = await inT((ctx) => cards().get(ctx, card.id));
    expect([kept.sheetQuantity, kept.rows[0].orderQuantity, kept.rows[0].productionQty]).toEqual([4000, 16000, 16000]);
  });
});

describe('ATTACK (robustness check 2026-11-03): Job Sheets at the same moment, a restore, a search', () => {
  test('two Job Sheets saved at the same moment for one order never plan more than it: one is refused', async () => {
    const o = await order();
    const both = await Promise.allSettled([plan([{ artworkId: o.aw, ups: 4, productionQty: 10000 }]), plan([{ artworkId: o.aw, ups: 4, productionQty: 10000 }])]);
    expect(both.map((r) => r.status).sort()).toEqual(['fulfilled', 'rejected']);
    expect(String((both.find((r) => r.status === 'rejected') as PromiseRejectedResult).reason?.message)).toMatch(/nothing is pending/);
    const [{ n }] = (await owner.query(`select coalesce(sum(r.production_qty), 0)::int as n from job_sheet_rows r join documents d on d.id = r.sheet_id where r.order_id = $1 and d.status <> 'cancelled'`, [o.order.id])).rows;
    expect(n).toBe(10000);
  });

  test('a cancelled Job Sheet restored keeps the orders it had (an order closed since is still its own)', async () => {
    const o = await order();
    const sheet = await plan([{ artworkId: o.aw, ups: 4, productionQty: 10000 }]);
    await inT((ctx) => sheets().cancel(ctx, sheet.id, 'planned on the wrong paper'));
    await setStatus(o.order.id, 'closed');
    const back = await inT((ctx) => sheets().restore(ctx, sheet.id, 'paper was right after all'));
    expect(back.status).toBe('pending');
  });

  test('a search for 50% or PO_1 is that text, not a wildcard', async () => {
    const o = await order();
    await plan([{ artworkId: o.aw, ups: 4, productionQty: 10000 }]);
    const found = async (q: string) => (await inT((ctx) => sheets().list(ctx, { q }))).data.length;
    // The sheet's number is JS-YYYY-0001: '%' and '_' alone match nothing literal in it
    expect([await found('JS-'), await found('%'), await found('_')]).toEqual([1, 0, 0]);
    const jc = async (q: string) => (await inT((ctx) => cards().list(ctx, { q }))).data.length;
    expect(await jc('%')).toBe(0);
  });
});

describe('the manufacturing flow of a Job Card (M1a)', () => {
  const switchOn = () => inT(async (ctx) => {
    await app.get(SettingsService).set(ctx, MANUFACTURING.enabled, true, { plantId: t.ahd });
    await app.get(SettingsService).set(ctx, MANUFACTURING.startDate, localToday('Asia/Kolkata'), { plantId: t.ahd });
  });

  test('its flow is fixed when it is made: classic while the plant is off, manufacturing once it is on from its start date; a manufacturing card closes once produced', async () => {
    const before = (await cardFor(await order())).card;
    expect(before.flow).toBe('classic');
    await switchOn();
    const made = (await cardFor(await order({ productId: t.product2 }))).card;
    expect(made.flow).toBe('manufacturing');
    // The card made before keeps today's flow: open → complete
    expect((await inT((ctx) => cards().complete(ctx, before.id))).status).toBe('complete');
    expect(await refusal(inT((ctx) => cards().complete(ctx, made.id)))).toBe(`${made.number} is open: a manufacturing Job Card is completed once it is produced (released, its production entered)`);
    await setStatus(made.id, 'produced');
    expect((await inT((ctx) => cards().complete(ctx, made.id))).status).toBe('complete');
  });

  test('released: frozen (no edit, no main MR, its SOB not edited) but its stock checked and supplementary MRs raised; in production: no stock check or cancel; produced: no more MRs', async () => {
    await switchOn();
    const o = await order();
    const { card } = await cardFor(o);
    await setStatus(card.id, 'released');
    expect(await refusal(inT((ctx) => cards().update(ctx, card.id, { wastage: 120 })))).toBe(`${card.number} is released: it can't be edited (unrelease it first)`);
    expect(await refusal(raiseMr(card.id))).toBe(`${card.number} is released: an MR is raised only on an open Job Card`);
    expect(await refusal(inT((ctx) => app.get(SobService).update(ctx, o.sob.id, { sizeInMm: '125x60x70' }))))
      .toBe(`${o.sob.number} can't be edited: Job Card ${card.number} is released on its process (unrelease it first, before production starts)`);
    const extra = await mr({ mrType: 'supplementary', purposeCategory: 'wastage', purpose: 'press waste', jobDocId: card.id, lines: [{ itemId: t.paper, quantity: 10 }] });
    expect(extra.mrType).toBe('supplementary');
    expect(await inT((ctx) => cards().checkStock(ctx, card.id, { method: 'manual', result: 'stock_available' }))).toBeTruthy();
    // In production: no more growth with the order, no cancel; a supplementary MR still
    await setStatus(card.id, 'in_production');
    expect(await refusal(inT((ctx) => cards().checkStock(ctx, card.id, {})))).toBe(`${card.number} is in production: its stock is checked before its production starts`);
    expect(await refusal(inT((ctx) => cards().cancel(ctx, card.id, 'client cancelled')))).toMatch(/in_production|in production/);
    expect((await mr({ mrType: 'supplementary', purposeCategory: 'wastage', purpose: 'more waste', jobDocId: card.id, lines: [{ itemId: t.paper, quantity: 5 }] })).mrType).toBe('supplementary');
    await setStatus(card.id, 'produced');
    expect(await refusal(mr({ mrType: 'supplementary', purposeCategory: 'wastage', purpose: 'late', jobDocId: card.id, lines: [{ itemId: t.paper, quantity: 1 }] })))
      .toBe(`${card.number} is produced: a supplementary MR is raised only before the Job Card is produced`);
  });
});

describe('the material rules on a Job Card\'s MR (decision 18)', () => {
  test('film per m² of printing sheet for its lamination, plates per colour, glue per piece: asked with the paper and inks, each saying what it is for', async () => {
    const made = await inT(async (ctx) => {
      const options = app.get(ProcessOptionsService);
      const items = app.get(ItemsService);
      return {
        gloss: (await options.create(ctx, { kind: 'lamination', name: 'Gloss BOPP' })).id,
        matt: (await options.create(ctx, { kind: 'lamination', name: 'Matt BOPP' })).id,
        side: (await options.create(ctx, { kind: 'pesting', name: 'Side pasting' })).id,
        film: (await items.create(ctx, { itemType: 'films', name: 'BOPP gloss film', stockUom: 'Sqm' })).id,
        mattFilm: (await items.create(ctx, { itemType: 'films', name: 'BOPP matt film', stockUom: 'Sqm' })).id,
        plate: (await items.create(ctx, { itemType: 'other', name: 'CTP plate 790 x 1030', stockUom: 'Nos' })).id,
        glue: (await items.create(ctx, { itemType: 'other', name: 'Pasting glue', stockUom: 'Kg' })).id,
      };
    });
    const rules = () => app.get(MaterialRulesService);
    await inT(async (ctx) => {
      await rules().create(ctx, { operation: 'lamination', processOptionId: made.gloss, itemId: made.film, basis: 'per_sqm', quantity: 1.05, uom: 'Sqm' });
      await rules().create(ctx, { operation: 'lamination', processOptionId: made.matt, itemId: made.mattFilm, basis: 'per_sqm', quantity: 1.05, uom: 'Sqm' });
      await rules().create(ctx, { operation: 'printing', itemId: made.plate, basis: 'per_plate', quantity: 1, uom: 'Nos' });
      await rules().create(ctx, { operation: 'pasting', itemId: made.glue, basis: 'per_piece', quantity: 0.0002, uom: 'Kg' });
    });
    // CMYK and a Pantone on the front, gloss laminated, side pasted; 10,000 pieces at 4 UPS: 2,500 sheets + 100 wastage
    const o = await order({}, {
      front: { colors: { c: true, m: true, y: true, k: true, pantone: true }, pantoneInkIds: [t.inks.pantone], laminationIds: [made.gloss] }, pestingId: made.side,
    });
    const { card } = await cardFor(o);
    expect([card.sheetQuantity, card.wastage, card.paperCut]).toEqual([2500, 100, 2]);
    const { mr, skipped } = await raiseMr(card.id);
    const line = (itemId: string) => mr.lines.find((l: { itemId: string }) => l.itemId === itemId);
    // 2,600 sheets × (20 × 30 in ÷ 2 = 0.193548 m²) × 1.05 = 528.38604 → 528.387 Sqm; 5 plates (4 process colours, 1 Pantone); 10,000 × 0.0002 Kg
    expect([line(made.film)?.quantity, line(made.film)?.uom]).toEqual([528.387, 'Sqm']);
    expect(line(made.film)?.specification).toBe('Lamination (Gloss BOPP): 1.05 Sqm per m² of printing sheet × 503.225 m²');
    expect([line(made.plate)?.quantity, line(made.plate)?.specification]).toEqual([5, 'Printing: 1 Nos per plate × 5 plates']);
    expect([line(made.glue)?.quantity, line(made.glue)?.specification]).toEqual([2, 'Pasting: 0.0002 Kg per piece × 10,000 pieces']);
    // The matt film is another lamination's: not asked
    expect(line(made.mattFilm)).toBeUndefined();
    expect(line(t.paper)?.quantity).toBe(1300);
    expect(skipped).toEqual(['Black (K): no ink is set for it (setting production.process_inks)']);
    // The card's material, live: the rules' needs beside the paper and inks
    const materials = await inT((ctx) => cards().materials(ctx, card.id));
    expect(materials.materials.find((m: { itemId: string }) => m.itemId === made.film)).toMatchObject({ needed: 528.387, requested: 528.387, for: 'Lamination (Gloss BOPP): 1.05 Sqm per m² of printing sheet × 503.225 m²' });
  });

  test('a rule whose material is inactive is said, not asked; with no rules the MR is as before', async () => {
    const glue = await inT((ctx) => app.get(ItemsService).create(ctx, { itemType: 'other', name: 'Old glue', stockUom: 'Kg' }));
    const side = await inT((ctx) => app.get(ProcessOptionsService).create(ctx, { kind: 'pesting', name: 'Side pasting' }));
    await inT((ctx) => app.get(MaterialRulesService).create(ctx, { operation: 'pasting', itemId: glue.id, basis: 'per_piece', quantity: 0.0002, uom: 'Kg' }));
    await inT((ctx) => app.get(ItemsService).setStatus(ctx, glue.id, 0, 'used up'));
    const { card } = await cardFor(await order({}, { pestingId: side.id }));
    const { mr, skipped } = await raiseMr(card.id);
    expect(mr.lines.some((l: { itemId: string }) => l.itemId === glue.id)).toBe(false);
    expect(skipped).toContain('Pasting: 0.0002 Kg per piece × 10,000 pieces: Old glue is inactive');
  });
});

describe('the machine a sheet is printed on (owner 2026-11-02: Job Sheets linked to their machine)', () => {
  test('by its name or code (case aside) or id, a machine of the sheet\'s plant and active; the Job Card takes it and may change it; empty takes it off', async () => {
    const machines = () => app.get(MachinesService);
    const offVapi = await inT((ctx) => machines().create(ctx, { name: 'Komori LS 40 Vapi', plantId: t.vapi }));
    const sold = await inT((ctx) => machines().create(ctx, { code: 'OLD-1', name: 'Old Dominant' }));
    await inT((ctx) => machines().setStatus(ctx, sold.id, 0, 'sold'));
    const kom = await inT((ctx) => machines().create(ctx, { code: 'KOM-2', name: 'Komori LS 29' }));

    // By name as typed: linked, the master's name kept
    const o = await order();
    const sheet = await plan([{ artworkId: o.aw, ups: 4, productionQty: 10000 }], { machineName: '  heidelberg cd 102 ' });
    expect([sheet.machineId, sheet.machineName]).toEqual([t.machine, 'Heidelberg CD 102']);
    // By code, by id; refused: a name no machine has, another plant's machine, an inactive one
    expect((await inT((ctx) => sheets().update(ctx, sheet.id, { machineName: 'kom-2' }))).machineId).toBe(kom.id);
    expect(await refusal(inT((ctx) => sheets().update(ctx, sheet.id, { machineName: 'Roland 700' })))).toBe('No machine is called Roland 700 in this plant: add it to the machine master, or leave the machine empty');
    expect(await refusal(inT((ctx) => sheets().update(ctx, sheet.id, { machineId: offVapi.id })))).toBe('Komori LS 40 Vapi stands in another plant');
    expect(await refusal(inT((ctx) => sheets().update(ctx, sheet.id, { machineName: 'OLD-1' })))).toBe('No machine is called OLD-1 in this plant: add it to the machine master, or leave the machine empty');
    expect(await refusal(inT((ctx) => sheets().update(ctx, sheet.id, { machineId: sold.id })))).toBe('Old Dominant is inactive');
    const back = await inT((ctx) => sheets().update(ctx, sheet.id, { machineId: t.machine, reason: 'the 102 is free' }));
    expect([back.machineId, back.machineName]).toEqual([t.machine, 'Heidelberg CD 102']);
    const changes = (await owner.query(`select changes from change_log where doc_id = $1 and action = 'update' order by at desc limit 1`, [sheet.id])).rows[0].changes;
    expect(changes).toEqual([{ field: 'machineId', from: kom.id, to: t.machine }, { field: 'machineName', from: 'Komori LS 29', to: 'Heidelberg CD 102' }]);

    // Its Job Card takes the sheet's machine; the card's own edit may change it, or take it off
    await setStatus(o.aw, 'approved');
    await inT((ctx) => sheets().complete(ctx, sheet.id));
    const card = await inT((ctx) => cards().generate(ctx, { jobSheetId: sheet.id }));
    expect([card.machineId, card.machineName]).toEqual([t.machine, 'Heidelberg CD 102']);
    expect((await inT((ctx) => cards().update(ctx, card.id, { machineName: 'Komori LS 29' }))).machineId).toBe(kom.id);
    const off = await inT((ctx) => cards().update(ctx, card.id, { machineName: '' }));
    expect([off.machineId, off.machineName]).toEqual([null, null]);
  });
});

describe('Job Cards', () => {
  test('made from a complete sheet: numbered (or a typed number), the figures of that moment, one open card per sheet; the order and SOB locked while it is open', async () => {
    const a = await order();
    const sheet = await plan([{ artworkId: a.aw, ups: 4, productionQty: 10000 }]);
    expect(await refusal(inT((ctx) => cards().generate(ctx, { jobSheetId: sheet.id })))).toMatch(/^JS-\d{4}-0001 is pending: a Job Card is made from a complete Job Sheet$/);
    await setStatus(a.aw, 'approved');
    await inT((ctx) => sheets().complete(ctx, sheet.id));
    const card = await inT((ctx) => cards().generate(ctx, { jobSheetId: sheet.id }));
    expect(card).toMatchObject({
      number: `JC-${year()}-0001`, status: 'open', sheetNumber: sheet.number, typedNumber: false, sheetQuantity: 2500, wastage: 100, paperCut: 2, paperSheets: 1300,
      paperName: 'Art Card - 300 GSM - ITC', jobSize: '20 x 30', machineName: 'Heidelberg CD 102',
      rows: [{ artworkId: a.aw, orderNumber: a.order.number, sobNumber: a.sob.number, ups: 4, orderQuantity: 10000, productionQty: 10000, batches: [] }],
      process: { colours: { c: true, m: true, y: true, k: true, pantoneInkIds: [t.inks.pantone] }, sobs: [{ sobNumber: a.sob.number, processSide: 'front' }] },
    });
    expect(await refusal(inT((ctx) => cards().generate(ctx, { jobSheetId: sheet.id })))).toBe(`${sheet.number} already has Job Card ${card.number} (open)`);
    // Two at the same moment on another sheet: one card
    const twice = await cardFor(await order({ productId: t.product2 }));
    await inT((ctx) => cards().cancel(ctx, twice.card.id, 'try again'));
    const both = await Promise.all([1, 2].map(() => refusal(inT((ctx) => cards().generate(ctx, { jobSheetId: twice.sheet.id })))));
    expect(both.filter((x) => x === null)).toHaveLength(1);
    expect(both.find((x) => x !== null)).toMatch(new RegExp(`^${twice.sheet.number} already has Job Card JC-\\d{4}-\\d{4} \\(open\\)$`));

    // The order sees the card (once) and refuses edits; Update Quantity still passes; the SOB's process may still change
    const open = await inT((ctx) => app.get(DocumentService).openSuccessors(ctx, a.order.id));
    expect(open.filter((f) => f.docType === 'JC').map((f) => f.label)).toEqual([card.number]);
    expect(await refusal(inT((ctx) => flow().updateOrder(ctx, a.order.id, { poNo: 'X' })))).toBe(`${a.order.number} can't be edited: Job Card ${card.number} is open on it`);
    // The open card follows the SOB's new process (owner decision 2026-10-30), recorded on the card; while an MR of
    // the card is open the SOB is not edited (its paper and inks were worked out from the process)
    await inT((ctx) => app.get(SobService).update(ctx, a.sob.id, { front: { colors: { k: true } }, reason: 'client wants black only' }));
    const followed = await inT((ctx) => cards().get(ctx, card.id));
    expect(followed.process.colours).toMatchObject({ c: false, m: false, y: false, k: true });
    expect((await owner.query(`select reason from change_log where doc_id = $1 and action = 'update' order by seq`, [card.id])).rows.map((r) => r.reason)).toEqual([`${a.sob.number} edited (front)`]);
    const { mr: open1 } = await raiseMr(card.id);
    expect(await refusal(inT((ctx) => app.get(SobService).update(ctx, a.sob.id, { comment: 'pack in fives' }))))
      .toBe(`${a.sob.number} can't be edited while ${open1.number} (draft) of Job Card ${card.number} is open: its paper and inks were worked out from the process. Cancel or close the MR first`);
    await inT((ctx) => app.get(MrService).cancel(ctx, open1.id, 'colours changed again'));
    expect(await refusal(inT((ctx) => sheets().reopen(ctx, sheet.id)))).toBe(`Can't reopen ${sheet.number}: Job Card ${card.number} (open) is made from it. Cancel it first.`);
    expect(await refusal(inT((ctx) => sheets().cancel(ctx, sheet.id, 'x')))).toBe(`Can't cancel ${sheet.number}: Job Card ${card.number} (open) is made from it. Cancel it first.`);

    // A number typed for an import: used once
    const b = await order({ productId: t.product2, poNo: 'B' });
    const imported = await cardFor(b, 4, { number: 'OLD/JC/77' });
    expect([imported.card.number, imported.card.typedNumber]).toEqual(['OLD/JC/77', true]);
    const c = await order({ productId: t.product3 });
    expect(await refusal(cardFor(c, 4, { number: 'OLD/JC/77' }))).toBe('Job Card number OLD/JC/77 is already used');
    expect((await cardFor(await order({ productId: t.product3 }), 4)).card.number).toBe(`JC-${year()}-0004`);
  });

  test('cancel (with a reason) and revoke: back only while its sheet is as it was and has no other card', async () => {
    const a = await order();
    const { sheet, card } = await cardFor(a);
    expect(await refusal(inT((ctx) => cards().cancel(ctx, card.id, '')))).toBe(`A reason is required to cancel ${card.number}`);
    const cancelled = await inT((ctx) => cards().cancel(ctx, card.id, 'wrong machine'));
    expect([cancelled.status, cancelled.cancelReason]).toEqual(['cancelled', 'wrong machine']);
    // The order is free again; the sheet may get a new card, and the old one can't come back beside it
    expect((await inT((ctx) => flow().updateOrder(ctx, a.order.id, { poNo: 'NEW' }))).poNo).toBe('NEW');
    const second = await inT((ctx) => cards().generate(ctx, { jobSheetId: sheet.id }));
    expect(await refusal(inT((ctx) => cards().revoke(ctx, card.id)))).toBe(`Can't revoke ${card.number}: ${sheet.number} already has Job Card ${second.number} (open)`);
    expect(await refusal(inT((ctx) => cards().revoke(ctx, second.id)))).toBe(`Can't revoke ${second.number}: it is open`);
    await inT((ctx) => cards().cancel(ctx, second.id, 'made twice'));
    expect((await inT((ctx) => cards().revoke(ctx, card.id, 'machine was right'))).status).toBe('open');
    await inT((ctx) => cards().cancel(ctx, card.id, 'again'));
    // The sheet reopened (its plan may change): no card of the old plan comes back
    await inT((ctx) => sheets().reopen(ctx, sheet.id, 'UPS change'));
    expect(await refusal(inT((ctx) => cards().revoke(ctx, card.id)))).toBe(`Can't revoke ${card.number}: ${sheet.number} is pending`);
    await inT((ctx) => sheets().complete(ctx, sheet.id));
    expect(await refusal(inT((ctx) => cards().revoke(ctx, card.id)))).toBe(`Can't revoke ${card.number}: ${sheet.number} was reopened or changed after the card was made. Make a new Job Card from it.`);
    await inT((ctx) => sheets().cancel(ctx, sheet.id, 'job dropped'));
    expect(await refusal(inT((ctx) => cards().revoke(ctx, card.id)))).toBe(`Can't revoke ${card.number}: ${sheet.number} is cancelled`);
  });

  test('its MR: paper sheets and 1 Kg per ink (a colour without an ink is said); one main MR; the paper limit at create, edit and submit; supplementary MRs outside it', async () => {
    const a = await order();
    const { card } = await cardFor(a);
    const made = await raiseMr(card.id, 'store');
    // The current app's remarks: the order's paper type (none given: N/A) and the ink lines asked
    expect(made.mr).toMatchObject({ mrType: 'job', status: 'draft', jobDocId: card.id, remarks: 'Auto-generated from Job Card (Paper: N/A, Colors: 4)' });
    expect(made.mr.lines.map((l) => [l.itemName, l.quantity, l.uom])).toEqual([
      ['Art Card - 300 GSM - ITC', 1300, 'Sheets'], ['Process Cyan', 1, 'Kg'], ['Process Magenta', 1, 'Kg'], ['Process Yellow', 1, 'Kg'], ['Pantone 186 C', 1, 'Kg'],
    ]);
    expect(made.skipped).toEqual(['Black (K): no ink is set for it (setting production.process_inks)']);
    expect((await inT((ctx) => app.get(DocumentService).flow(ctx, card.id))).filter((f) => f.depth === 1).map((f) => [f.label, f.relation])).toEqual([[made.mr.number, 'material_for']]);

    const second = `${card.number} already has ${made.mr.number}. For extra material, raise a supplementary MR (with the reason) instead of a second MR.`;
    // S5c: a second MR asking the card's paper again names the sheet figures first (the current app's 01-mr limit); for less paper than is left, or other material: the second-MR refusal
    expect(await refusal(raiseMr(card.id))).toBe(`${card.number} needs 1300 paper sheets. ${made.mr.number} already asks 1300; this MR asks 1300. Raise a supplementary MR for wastage if more sheets are really needed.`);
    expect(await refusal(mr({ mrType: 'job', jobDocId: card.id, lines: [{ itemId: t.inks.c, quantity: 1 }] }))).toBe(second);
    const paperLine = made.mr.lines[0];
    const edit = (quantity: number) => inT((ctx) => mrs().update(ctx, made.mr.id, { lines: made.mr.lines.map((l) => ({ id: l.id, itemId: l.itemId, quantity: l.id === paperLine.id ? quantity : l.quantity })) }));
    expect(await refusal(edit(1301))).toBe(`${card.number} needs 1300 paper sheets. this MR asks 1301. Reduce it to 1300 sheets, or raise a supplementary MR for wastage.`);
    await edit(1200);
    // Extra on purpose (wastage): a supplementary MR, outside the limit; any other reason counts towards it (the current app)
    const extra = await mr({ mrType: 'supplementary', purposeCategory: 'wastage', jobDocId: card.id, lines: [{ itemId: t.paper, quantity: 500 }] });
    expect(extra.status).toBe('draft');
    expect(await refusal(mr({ mrType: 'supplementary', purposeCategory: 'other', jobDocId: card.id, lines: [{ itemId: t.paper, quantity: 500 }] })))
      .toBe(`${card.number} needs 1300 paper sheets. ${made.mr.number} already asks 1200; this MR asks 500. Reduce it to 100 sheets, or raise a supplementary MR for wastage.`);
    // An advance purchase is not for a card; an MR is at the card's plant
    expect(await refusal(mr({ mrType: 'advance', purposeCategory: 'bulk_discount', purpose: 'bulk', jobDocId: card.id, lines: [{ itemId: t.paper, quantity: 1 }] }))).toBe(`An advance purchase is not for a Job Card: raise it without ${card.number}`);
    expect(await refusal(mr({ mrType: 'supplementary', plantId: t.vapi, jobDocId: card.id, lines: [{ itemId: t.paper, quantity: 1 }] }))).toBe(`${card.number} is made at another plant: its MR is for that plant`);

    // Rejected (closed, so the card's paper may change), then submitted again: the limit is checked at submit
    await inT((ctx) => mrs().submit(ctx, made.mr.id));
    await inT(async (ctx) => mrs().review(ctx, await who('admin'), made.mr.id, made.mr.lines.map((l) => ({ lineId: l.id, decision: 'reject' as const, reason: 'cut changes' }))));
    await inT((ctx) => mrs().cancel(ctx, extra.id, 'not needed'));
    const recut = await inT((ctx) => cards().update(ctx, card.id, { paperCut: 4, reason: 'bigger paper' }));
    expect(recut.paperSheets).toBe(650);
    expect(await refusal(inT((ctx) => mrs().submit(ctx, made.mr.id)))).toBe(`${card.number} needs 650 paper sheets. this MR asks 1200. Reduce it to 650 sheets, or raise a supplementary MR for wastage.`);
    await edit(650);
    expect((await inT((ctx) => mrs().submit(ctx, made.mr.id))).status).toBe('pending_approval');
  });

  test('no MR on a cancelled or complete card; complete and cancel wait for its open MRs; its paper and quantities locked while one is open', async () => {
    const a = await order();
    const { card } = await cardFor(a);
    const { mr: main } = await raiseMr(card.id);
    expect(await refusal(inT((ctx) => cards().complete(ctx, card.id)))).toBe(`Can't complete ${card.number}: ${main.number} (draft) is still open. Deal with it first.`);
    expect(await refusal(inT((ctx) => cards().cancel(ctx, card.id, 'job moved to Vapi')))).toBe(`Can't cancel ${card.number}: ${main.number} (draft) is still open. Deal with it first.`);
    expect(await refusal(inT((ctx) => cards().update(ctx, card.id, { wastage: 200, paperCut: 3 })))).toBe(`${card.number}'s wastage, paper cut can't change while ${main.number} (draft) is open: only its notes`);
    expect((await inT((ctx) => cards().update(ctx, card.id, { notes: 'run on night shift' }))).notes).toBe('run on night shift');

    await inT((ctx) => mrs().cancel(ctx, main.id, 'raised by mistake'));
    expect((await inT((ctx) => cards().update(ctx, card.id, { wastage: 200 }))).paperSheets).toBe(1350);
    const done = await inT((ctx) => cards().complete(ctx, card.id));
    expect([done.status, done.completedAt !== null]).toEqual(['complete', true]);
    expect(await refusal(raiseMr(card.id))).toBe(`${card.number} is complete: an MR is raised only on an open Job Card`);
    expect(await refusal(mr({ mrType: 'supplementary', jobDocId: card.id, lines: [{ itemId: t.paper, quantity: 1 }] }))).toBe(`${card.number} is complete: an MR is raised only on an open Job Card`);
    expect(await refusal(inT((ctx) => cards().update(ctx, card.id, { notes: 'x' })))).toBe(`${card.number} is complete: it can't be edited`);

    const other = await cardFor(await order({ productId: t.product2 }));
    await inT((ctx) => cards().cancel(ctx, other.card.id, 'client dropped'));
    expect(await refusal(mr({ mrType: 'job', jobDocId: other.card.id, lines: [{ itemId: t.paper, quantity: 1 }] }))).toBe(`${other.card.number} is cancelled: an MR is raised only on an open Job Card`);
  });

  test('the material it needs, live: needed, asked, issued, on hand, reserved for it and for others, free, short', async () => {
    const a = await order();
    const { card } = await cardFor(a);
    await inT((ctx) => app.get(StockLedgerService).post(ctx, { lines: [
      { movementType: 'opening', itemId: t.paper, storageLocationId: t.store, quantity: 1000, rate: 4 },
      { movementType: 'opening', itemId: t.inks.c, storageLocationId: t.store, quantity: 5, rate: 300 },
    ] }));
    // Another job reserves 300 sheets first
    const otherJob = randomUUID();
    await inT((ctx) => app.get(DocumentService).register(ctx, { id: otherJob, docType: 'TJOB', companyId: t.companyId, plantId: t.ahd }));
    await approveAll((await mr({ mrType: 'job', jobDocId: otherJob, lines: [{ itemId: t.paper, quantity: 300 }] })).id);
    const before = await inT((ctx) => cards().materials(ctx, card.id));
    expect(before.materials.map((m) => [m.for, m.needed, m.requested, m.onHand, m.reserved, m.reservedForOthers, m.free, m.short])).toEqual([
      ['Paper', 1300, 0, 1000, 0, 300, 700, 600], ['Cyan (C)', 1, 0, 5, 0, 0, 5, 0], ['Magenta (M)', 1, 0, 0, 0, 0, 0, 1], ['Yellow (Y)', 1, 0, 0, 0, 0, 0, 1], ['Pantone', 1, 0, 0, 0, 0, 0, 1],
    ]);
    expect(before.skipped).toHaveLength(1);
    const { mr: main } = await raiseMr(card.id);
    await approveAll(main.id);
    const issued = await inT(async (ctx) => mrs().issue(ctx, { mrId: main.id, lineId: main.lines[0].id, storageLocationId: t.store, quantity: 200 }, await who('admin')));
    expect(issued.mr.lines[0].issuedQty).toBe(200);
    const after = await inT((ctx) => cards().materials(ctx, card.id));
    // 800 left on hand: 300 the other job's, 500 this card's; 1,300 − 200 issued − 500 reserved = 600 short
    expect(after.materials[0]).toMatchObject({ needed: 1300, requested: 1300, issued: 200, onHand: 800, reserved: 500, reservedForOthers: 300, free: 0, short: 600 });
    expect(after.materials[1]).toMatchObject({ requested: 1, reserved: 1, free: 4, short: 0 });
  });

  test('the MR\'s remarks are the current app\'s (the order\'s paper type, the ink lines), unless typed; an order increase before the MR says so in the current app\'s words', async () => {
    const a = await order({ paperTypeId: t.paperType });
    const { card } = await cardFor(a);
    await inT((ctx) => flow().updateQuantity(ctx, a.sob.id, { quantity: 12000, reason: 'client increased the order' }));
    const grown = await inT(async (ctx) => cards().orderIncrease(ctx, await who('admin'), card.id));
    expect([grown.mr, grown.note]).toEqual([null, `${card.number} has no MR yet: raise its MR from the Job Card; it will ask for the Job Card's quantity.`]);
    const made = await raiseMr(card.id);
    expect(made.mr.remarks).toBe('Auto-generated from Job Card (Paper: Art Card, Colors: 4)');
    // It asks the grown card's paper sheets
    expect(made.mr.lines[0].quantity).toBe(grown.card.paperSheets);
    const other = await cardFor(await order({ productId: t.product2, paperTypeId: t.paperType }));
    // The header the current form gives: remarks, the requesting department and the urgency (owner decision 2026-10-31)
    const [{ id: printing }] = (await owner.query(`insert into departments (tenant_id, name) values ($1, 'Printing') returning id`, [t.tenantId])).rows;
    const typed = await http().post(`/admin/job-cards/${other.card.id}/material-requisition`).set({ Authorization: `Bearer ${t.users.admin.token}` }).send({ remarks: 'for the night shift', department: printing, urgencyLevel: 'critical' });
    expect(typed.body.data.mr).toMatchObject({ remarks: 'for the night shift', departmentId: printing, departmentName: 'Printing', urgency: 'critical' });
    expect(made.mr).toMatchObject({ departmentId: null, urgency: 'normal' });
  });

  test('the order increase: one order\'s card grows by its new sheets, a supplementary MR asks the extra paper (inside the limit), cancelling it takes the increase back', async () => {
    const a = await order();
    const { card } = await cardFor(a);
    const [{ id: printing }] = (await owner.query(`insert into departments (tenant_id, name) values ($1, 'Printing') returning id`, [t.tenantId])).rows;
    const { mr: main } = await inT(async (ctx) => cards().raiseMr(ctx, await who('admin'), card.id, { departmentId: printing, urgency: 'high' }));
    await inT((ctx) => mrs().submit(ctx, main.id));
    // The department may be made inactive meanwhile: the increase MR still takes the main MR's
    await owner.query(`update departments set status = 0 where id = $1`, [printing]);
    expect(await refusal(inT((ctx) => cards().orderIncrease(ctx, undefined, card.id)))).toBe(`${a.order.number} has 10000; ${card.number} was made for 10000: nothing to add`);
    await inT((ctx) => flow().updateQuantity(ctx, a.sob.id, { quantity: 16000, reason: 'client increased the order' }));
    const grown = await inT(async (ctx) => cards().orderIncrease(ctx, await who('admin'), card.id));
    // 6,000 more at 4 UPS → +1,500 sheets: 4,000; (4,000 + 100) ÷ 2 = 2,050 paper sheets (+750)
    expect([grown.card.sheetQuantity, grown.card.paperSheets, grown.card.rows[0].orderQuantity, grown.card.rows[0].productionQty, grown.extraSheets, grown.extraPaper]).toEqual([4000, 2050, 16000, 16000, 1500, 750]);
    // For the main MR's department, at normal urgency (the current app's order increase MR)
    expect(grown.mr).toMatchObject({ mrType: 'supplementary', status: 'draft', jobDocId: card.id, departmentId: printing, departmentName: 'Printing', urgency: 'normal' });
    expect(grown.mr?.lines.map((l) => [l.itemId, l.quantity])).toEqual([[t.paper, 750]]);
    // The increase MR counts in the card's paper: 1,300 + 750 = 2,050; asking more is refused
    const increaseMr = grown.mr as NonNullable<typeof grown.mr>;
    expect(await refusal(inT((ctx) => mrs().update(ctx, increaseMr.id, { lines: [{ id: increaseMr.lines[0].id, itemId: t.paper, quantity: 751 }] }))))
      .toBe(`${card.number} needs 2050 paper sheets. ${main.number} already asks 1300; this MR asks 751. Reduce it to 750 sheets, or raise a supplementary MR for wastage.`);
    // Undo: cancelling the increase MR puts the card back as it was
    await inT((ctx) => mrs().cancel(ctx, increaseMr.id, 'client went back to 10000'));
    const back = await inT((ctx) => cards().get(ctx, card.id));
    expect([back.sheetQuantity, back.paperSheets, back.rows[0].orderQuantity, back.increases.map((i) => [i.fromQty, i.toQty, i.undoneAt !== null])]).toEqual([2500, 1300, 10000, [[10000, 16000, true]]]);
  });

  test('the SOB page\'s Order Increase panel (the current screens): where the SOB stands, Create supplementary MR, Undo the increase', async () => {
    const a = await order();
    const { card } = await cardFor(a);
    const { mr: main } = await inT(async (ctx) => cards().raiseMr(ctx, await who('admin'), card.id, {}));
    const P = `/compat/admin/inventory/material-requisition/order-increase/${legacyId(a.sob.id)}`;
    const as = { Authorization: `Bearer ${t.users.admin.token}` };
    // The main MR still a draft, the order unchanged: nothing to do
    expect((await http().get(P).set(as)).body.data).toMatchObject({ applies: false, canCreate: false, reason: 'The Job Card already has this quantity.' });
    await inT((ctx) => mrs().submit(ctx, main.id));
    await inT((ctx) => flow().updateQuantity(ctx, a.sob.id, { quantity: 16000, reason: 'client increased the order' }));
    const st = (await http().get(P).set(as)).body.data;
    // 6,000 more at 4 UPS → +1,500 sheets; (4,000 + 100) ÷ 2 − (2,500 + 100) ÷ 2 = 750 paper sheets more
    expect(st).toMatchObject({ applies: true, mode: 'increase', canCreate: true, from: 10000, to: 16000, extra: 6000, ups: 4, extraJobSheets: 1500, extraSheets: 750, jobCard: { jobCardNo: card.number }, mainMr: { requisitionNo: main.number } });
    // A page out of date is refused; the one shown is applied
    expect((await http().post(P).set(as).send({ expected: { mode: 'increase', to: 12000, extraSheets: 750 } })).body.message).toMatch(/changed while this page was open/);
    const made = await http().post(P).set(as).send({ expected: { mode: 'increase', to: 16000, extraSheets: 750 } });
    expect([made.status, made.body.message]).toEqual([201, expect.stringMatching(new RegExp(`^${card.number} now has 16,000 \\(was 10,000\\); MR-\\d{4}-\\d{4} asks for 750 more sheets\\. Check it and submit it for approval\\.$`))]);
    expect((await http().get(P).set(as)).body.data).toMatchObject({ applies: false, reason: 'The Job Card already has this quantity.' });
    // The order back down: undo the increase (its MR not bought yet), the card back to 10,000
    await inT((ctx) => flow().updateQuantity(ctx, a.sob.id, { quantity: 10000, reason: 'client reduced it again' }));
    expect((await http().get(P).set(as)).body.data).toMatchObject({ applies: true, mode: 'undo', canUndo: true, from: 16000, to: 10000, undoMr: { sheets: 750 } });
    const undone = await http().post(`${P}/undo`).set(as).send({});
    expect([undone.status, undone.body.message]).toEqual([200, expect.stringMatching(new RegExp(`^MR-\\d{4}-\\d{4} is cancelled; ${card.number} is back to 10,000 \\(was 16,000\\)\\.$`))]);
    const back = await inT((ctx) => cards().get(ctx, card.id));
    expect([back.sheetQuantity, back.paperSheets, back.rows[0].orderQuantity]).toEqual([2500, 1300, 10000]);
  });

  test('the order increase on a ganged card, by the printing sheets\' rule: a row the sheet already prints grows without paper; one that overtakes asks only the sheets beyond the card', async () => {
    const a = await order();
    const b = await order({ productId: t.product2, quantity: 2000 });
    // A 10,000 at 4 UPS runs the sheet (2,500), B 2,000 at 4 UPS needs 500; (2,500 + 100) ÷ 2 = 1,300 paper sheets
    const sheet = await plan([{ artworkId: a.aw, ups: 4, productionQty: 10000 }, { artworkId: b.aw, ups: 4, productionQty: 2000 }]);
    await setStatus(a.aw, 'approved');
    await setStatus(b.aw, 'approved');
    await inT((ctx) => sheets().complete(ctx, sheet.id));
    const card = await inT((ctx) => cards().generate(ctx, { jobSheetId: sheet.id }));
    const { mr: main } = await inT(async (ctx) => cards().raiseMr(ctx, await who('admin'), card.id, {}));
    const P = `/compat/admin/inventory/material-requisition/order-increase/${legacyId(b.sob.id)}`;
    const as = { Authorization: `Bearer ${t.users.admin.token}` };

    // B 2,000 → 3,000 (750 sheets): the card's 2,500 already print it; no paper, so its draft MR doesn't stop it
    await inT((ctx) => flow().updateQuantity(ctx, b.sob.id, { quantity: 3000, reason: 'client increased the order' }));
    expect((await http().get(P).set(as)).body.data).toMatchObject({ applies: true, mode: 'increase', canCreate: true, from: 2000, to: 3000, extra: 1000, extraJobSheets: 0, extraSheets: 0 });
    const fits = await http().post(P).set(as).send({ expected: { mode: 'increase', to: 3000, extraSheets: 0 } });
    expect([fits.status, fits.body.message, fits.body.data]).toEqual([201, `${card.number} now has 3,000 (was 2,000). The extra fits in the 2500 sheets ${card.number} already prints: no more paper is needed.`, null]);
    let now = await inT((ctx) => cards().get(ctx, card.id));
    expect([now.sheetQuantity, now.paperSheets, now.rows.map((r) => [r.orderQuantity, r.productionQty]), now.increases.map((i) => [i.fromQty, i.toQty, i.extraSheets, i.mrId])])
      .toEqual([2500, 1300, [[10000, 10000], [3000, 3000]], [[2000, 3000, 0, null]]]);
    expect((await inT((ctx) => mrs().ofJob(ctx, card.id))).map((m) => m.id)).toEqual([main.id]);
    // Its history names only what changed: B's production
    const [logged] = (await owner.query(`select changes from change_log where doc_id = $1 and reason like 'Order increase:%'`, [card.id])).rows;
    expect(logged.changes.map((c: { field: string; from: unknown; to: unknown }) => [c.field, c.from, c.to])).toEqual([[`${b.order.number} production`, 2000, 3000]]);
    expect((await http().get(P).set(as)).body.data).toMatchObject({ applies: false, reason: 'The Job Card already has this quantity.' });

    // B 3,000 → 12,000 (3,000 sheets) overtakes A: 500 sheets more, (3,000 + 100) ÷ 2 = 1,550 paper sheets (+250);
    // the current app's ceil(9,000 ÷ 4) would have asked 2,250 sheets more
    await inT((ctx) => mrs().submit(ctx, main.id));
    await inT((ctx) => flow().updateQuantity(ctx, b.sob.id, { quantity: 12000, reason: 'client increased the order again' }));
    const grown = await inT(async (ctx) => cards().orderIncrease(ctx, await who('admin'), card.id, { orderId: b.order.id }));
    expect([grown.card.sheetQuantity, grown.card.paperSheets, grown.extraSheets, grown.extraPaper, grown.mr?.lines.map((l) => l.quantity)]).toEqual([3000, 1550, 500, 250, [250]]);
    now = await inT((ctx) => cards().get(ctx, card.id));
    expect(now.increases.map((i) => [i.fromQty, i.toQty, i.extraSheets, i.mrId])).toEqual([[2000, 3000, 0, null], [3000, 12000, 500, grown.mr?.id]]);
  });
});

describe('API and rights', () => {
  test('planners of Ahmedabad plan and make cards there, not at Vapi; cancel needs the _delete right; the MR needs the MR right and the card\'s read right', async () => {
    const a = await order();
    const as = (name: string) => ({ Authorization: `Bearer ${t.users[name].token}` });
    const made = await http().post('/admin/job-sheets').set(as('planner')).send(sheetInput([{ artworkId: a.aw, ups: 4, productionQty: 10000 }]));
    expect([made.status, made.body.message, made.body.data.sheetQuantity]).toEqual([201, 'Job Sheet saved', 2500]);
    const atVapi = await order({ plantId: t.vapi, productId: t.product2 });
    const vapi = await http().post('/admin/job-sheets').set(as('planner')).send(sheetInput([{ artworkId: atVapi.aw, ups: 4, productionQty: 10000 }], { plantId: t.vapi }));
    expect([vapi.status, vapi.body.message]).toEqual([403, 'You do not have the right to plan Job Sheets here for this company / plant (jobSheetPreparation_create)']);
    expect((await owner.query('select count(*)::int as n from job_sheets')).rows[0].n).toBe(1);
    const vapiSheet = await plan([{ artworkId: atVapi.aw, ups: 4, productionQty: 10000 }], { plantId: t.vapi });
    expect((await http().get(`/admin/job-sheets/${vapiSheet.id}`).set(as('planner'))).status).toBe(403);
    const id = made.body.data.id;
    await setStatus(a.aw, 'approved');
    expect((await http().post(`/admin/job-sheets/${id}/complete`).set(as('planner'))).body.data.status).toBe('complete');
    expect((await http().post(`/admin/job-sheets/${id}/cancel`).set(as('planner')).send({ reason: 'x' })).status).toBe(403);
    const card = await http().post('/admin/job-cards').set(as('planner')).send({ jobSheetId: id });
    expect([card.status, card.body.data.number]).toEqual([201, `JC-${year()}-0001`]);
    const cardId = card.body.data.id;
    expect((await http().get(`/admin/job-cards?q=${a.order.number}`).set(as('planner'))).body.data.data.map((r: { number: string; orders: string[] }) => [r.number, r.orders])).toEqual([[`JC-${year()}-0001`, [a.order.number]]]);
    expect((await http().get(`/admin/job-cards/${cardId}/materials`).set(as('planner'))).body.data.materials[0]).toMatchObject({ for: 'Paper', needed: 1300 });
    expect((await http().post(`/admin/job-cards/${cardId}/cancel`).set(as('planner')).send({ reason: 'x' })).status).toBe(403);
    // The MR: the store may raise MRs but not read cards; the planner reads cards but may not raise MRs
    expect((await http().post(`/admin/job-cards/${cardId}/material-requisition`).set(as('store')).send({})).status).toBe(403);
    expect((await http().post(`/admin/job-cards/${cardId}/material-requisition`).set(as('planner')).send({})).status).toBe(403);
    const raised = await http().post(`/admin/job-cards/${cardId}/material-requisition`).set(as('admin')).send({});
    expect([raised.status, raised.body.message, raised.body.data.mr.lines.length]).toEqual([201, 'MR saved as draft; not asked: Black (K): no ink is set for it (setting production.process_inks)', 5]);
    const cardFlow = (await http().get(`/admin/job-cards/${cardId}/flow`).set(as('planner'))).body.data as { docType: string; depth: number; relation: string }[];
    expect(cardFlow.filter((f) => f.depth === -1).map((f) => [f.docType, f.relation]).sort()).toEqual([['JS', 'produced_as'], ['SOB', 'produced_as']]);
    expect(cardFlow.filter((f) => f.depth === 1).map((f) => [f.docType, f.relation])).toEqual([['MR', 'material_for']]);
  });
});
