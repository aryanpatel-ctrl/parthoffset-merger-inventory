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
import { rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { INestApplication } from '@nestjs/common';
import bcrypt from 'bcryptjs';
import { Pool } from 'pg';
import { PDFDocument, PDFName } from 'pdf-lib';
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
import { kgOfGrams } from '../src/modules/production/domain/ink-rules';
import { InkCalculatorService } from '../src/modules/production/ink-calculator.service';
import { ShiftsService } from '../src/modules/masters/shifts.service';
import { SuppliersService } from '../src/modules/masters/suppliers.service';
import { DispatchService } from '../src/modules/dispatch/dispatch.service';
import { MaterialIssueService } from '../src/modules/stock/material-issue.service';
import { JobFloorService } from '../src/modules/manufacturing/job-floor.service';
import { MANUFACTURING } from '../src/modules/production/manufacturing-settings.service';
import { JobReleaseService } from '../src/modules/manufacturing/job-release.service';
import { inBatches, JobScheduleService, StepChange } from '../src/modules/manufacturing/job-schedule.service';
import { ProcessStepsService } from '../src/modules/process-steps/process-steps.service';
import { ArtworkService } from '../src/modules/artwork/artwork.service';
import { RoutingsService } from '../src/modules/masters/routings.service';
import { StockLedgerService } from '../src/modules/stock/stock-ledger.service';
import { localToday } from '../src/common/local-dates';
import { CategoriesService } from '../src/modules/masters/categories.service';
import { ClientsService } from '../src/modules/masters/clients.service';
import { ItemsService } from '../src/modules/masters/items.service';
import { MachinesService } from '../src/modules/masters/machines.service';
import { MaterialRulesService } from '../src/modules/masters/material-rules.service';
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
const FILES = join(tmpdir(), `production-test-${randomUUID()}`);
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
  ({ app, http } = await startApp({ FILE_STORAGE: 'disk', FILE_STORAGE_DIR: FILES }));
  owner = new Pool({ connectionString: inject('ownerUrl') });
  db = app.get(DbService);
  const types = app.get(DocumentTypeRegistry);
  // Stand-ins for documents other modules make: an ArtWork (its status set directly), another job
  if (!types.has('AW')) types.register({ type: 'AW', label: 'ArtWork', numberPattern: 'AW-{#}', readRights: ['artWork_read'], lifecycle: defineLifecycle({ initial: 'pending', closed: ['cancelled'], actions: { cancel: { from: ['pending', 'approved'], to: 'cancelled' } } }) });
  if (!types.has('TJOB')) types.register({ type: 'TJOB', label: 'Job', numberPattern: 'TJ-{#}', readRights: ['jobcardgenerate_read'], lifecycle: defineLifecycle({ initial: 'open', closed: ['done'], actions: { finish: { from: ['open'], to: 'done' } } }) });
});
afterAll(async () => { await app.close(); await owner.end(); await rm(FILES, { recursive: true, force: true }); });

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

  test('one flow for every card, no switch: a new card is open, and closes only once produced', async () => {
    const made = (await cardFor(await order())).card;
    expect(made.status).toBe('open');
    expect(await refusal(inT((ctx) => cards().complete(ctx, made.id)))).toBe(`${made.number} is open: a Job Card is completed once it is produced (released, its production entered)`);
    await setStatus(made.id, 'released');
    expect(await refusal(inT((ctx) => cards().complete(ctx, made.id)))).toMatch(/is released: a Job Card is completed once it is produced/);
    await setStatus(made.id, 'produced');
    expect((await inT((ctx) => cards().complete(ctx, made.id))).status).toBe('complete');
  });

  test('released: frozen (no edit, no main MR, its SOB not edited) but supplementary MRs raised; in production: no cancel; produced: no more MRs', async () => {
    const o = await order();
    const { card } = await cardFor(o);
    await setStatus(card.id, 'released');
    expect(await refusal(inT((ctx) => cards().update(ctx, card.id, { wastage: 120 })))).toBe(`${card.number} is released: it can't be edited (unrelease it first)`);
    expect(await refusal(raiseMr(card.id))).toBe(`${card.number} is released: an MR is raised only on an open Job Card`);
    expect(await refusal(inT((ctx) => app.get(SobService).update(ctx, o.sob.id, { sizeInMm: '125x60x70' }))))
      .toBe(`${o.sob.number} can't be edited: Job Card ${card.number} is released on its process (unrelease it first, before production starts)`);
    const extra = await mr({ mrType: 'supplementary', purposeCategory: 'wastage', purpose: 'press waste', jobDocId: card.id, lines: [{ itemId: t.paper, quantity: 10 }] });
    expect(extra.mrType).toBe('supplementary');
    // In production: no more growth with the order, no cancel; a supplementary MR still
    await setStatus(card.id, 'in_production');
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
    await setStatus(card.id, 'produced');
    expect(await refusal(inT((ctx) => cards().complete(ctx, card.id)))).toBe(`Can't complete ${card.number}: ${main.number} (draft) is still open. Deal with it first.`);
    await setStatus(card.id, 'open');
    expect(await refusal(inT((ctx) => cards().cancel(ctx, card.id, 'job moved to Vapi')))).toBe(`Can't cancel ${card.number}: ${main.number} (draft) is still open. Deal with it first.`);
    expect(await refusal(inT((ctx) => cards().update(ctx, card.id, { wastage: 200, paperCut: 3 })))).toBe(`${card.number}'s wastage, paper cut can't change while ${main.number} (draft) is open: only its notes`);
    expect((await inT((ctx) => cards().update(ctx, card.id, { notes: 'run on night shift' }))).notes).toBe('run on night shift');

    await inT((ctx) => mrs().cancel(ctx, main.id, 'raised by mistake'));
    expect((await inT((ctx) => cards().update(ctx, card.id, { wastage: 200 }))).paperSheets).toBe(1350);
    await setStatus(card.id, 'produced');
    const done = await inT((ctx) => cards().complete(ctx, card.id));
    expect([done.status, done.completedAt !== null]).toEqual(['complete', true]);
    expect(await refusal(raiseMr(card.id))).toBe(`${card.number} is complete: an MR is raised only on an open Job Card`);
    expect(await refusal(mr({ mrType: 'supplementary', jobDocId: card.id, lines: [{ itemId: t.paper, quantity: 1 }] }))).toBe(`${card.number} is complete: a supplementary MR is raised only before the Job Card is produced`);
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
      ['Paper', 1300, 0, 1000, 0, 300, 700, 1300], ['Cyan (C)', 1, 0, 5, 0, 0, 5, 1], ['Magenta (M)', 1, 0, 0, 0, 0, 0, 1], ['Yellow (Y)', 1, 0, 0, 0, 0, 0, 1], ['Pantone', 1, 0, 0, 0, 0, 0, 1],
    ]);
    expect(before.skipped).toHaveLength(1);
    const { mr: main } = await raiseMr(card.id);
    await approveAll(main.id);
    await setStatus(card.id, 'released');
    const issued = await inT(async (ctx) => mrs().issue(ctx, { mrId: main.id, lineId: main.lines[0].id, storageLocationId: t.store, quantity: 200 }, await who('admin')));
    expect(issued.mr.lines[0].issuedQty).toBe(200);
    const after = await inT((ctx) => cards().materials(ctx, card.id));
    // 800 left on hand, all this released card's (its stock comes first); 1,300 − 200 issued − 800 reserved = 300 short
    expect(after.materials[0]).toMatchObject({ needed: 1300, requested: 1300, issued: 200, onHand: 800, reserved: 800, reservedForOthers: 0, free: 0, short: 300 });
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

/**
 * A job's PDF with known plates (1000 × 1000 pt): operators in `code`, its spot colours as /S0, /S1 …, overprint as /OP.
 * C1 is what a spot looks like on screen: a plain CMYK read would fold it into C, M and K
 */
const jobPdf = async (code: string, opts: { spots?: string[]; pages?: number } = {}) => {
  const doc = await PDFDocument.create();
  const page = doc.addPage([1000, 1000]);
  for (let i = 1; i < (opts.pages ?? 1); i += 1) doc.addPage([1000, 1000]);
  const c = doc.context;
  const spaces: Record<string, unknown> = {};
  (opts.spots ?? []).forEach((spot, i) => {
    const tint = c.register(c.obj({ FunctionType: 2, N: 1, Domain: [0, 1], C0: [0, 0, 0, 0], C1: [1, 0.72, 0, 0.62] }));
    spaces[`S${i}`] = c.register(c.obj([PDFName.of('Separation'), PDFName.of(spot), PDFName.of('DeviceCMYK'), tint]));
  });
  page.node.set(PDFName.of('Resources'), c.obj({ ColorSpace: c.obj(spaces as never), ExtGState: c.obj({ OP: c.obj({ OP: true, op: true, OPM: 1 }) }) }));
  page.node.set(PDFName.of('Contents'), c.register(c.stream(code)));
  return Buffer.from(await doc.save({ useObjectStreams: false }));
};
/** Cyan 40 % on 40 % of the page = 16 %, black solid on 10 %, the spot solid on 30 % */
const PANTONE_JOB = '0.4 0 0 0 k 600 0 400 1000 re f /S0 cs 1 scn 100 0 300 1000 re f 0 0 0 1 k 0 0 100 1000 re f';
const ink = () => app.get(InkCalculatorService);
const readPdf = async (pdf: Buffer, name = 'job.pdf') => {
  const measured = await ink().measure({ originalname: name, buffer: pdf });
  return inT((ctx) => ink().keep(ctx, name, measured));
};
const plateIn = (reading: { plates: { name: string; coveragePct: number; inkedSqm: number }[] }, name: string) => reading.plates.find((p) => p.name === name);
const cardWith = async (o: Awaited<ReturnType<typeof order>>, extra: Partial<JobSheetInput>) => {
  const sheet = await plan([{ artworkId: o.aw, ups: 4, productionQty: o.order.quantity }], extra);
  await setStatus(o.aw, 'approved');
  await inT((ctx) => sheets().complete(ctx, sheet.id));
  return { sheet, card: await inT((ctx) => cards().generate(ctx, { jobSheetId: sheet.id })) };
};
const allProcessInks = () => inT((ctx) => app.get(SettingsService).set(ctx, 'production.process_inks', { c: t.inks.c, m: t.inks.m, y: t.inks.y, k: t.inks.k }));

const as = (name: string) => ({ Authorization: `Bearer ${t.users[name].token}` });

describe('the ink of a job, from its PDF (owner 2026-11-04)', () => {
  test('the plates of a PDF are read as they are: a Pantone is its own plate, and a CMYK read would have lost it', async () => {
    const r = await readPdf(await jobPdf(PANTONE_JOB, { spots: ['PANTONE 289 C'] }));
    expect(r.plates.map((p: { name: string }) => p.name)).toEqual(['Cyan', 'Magenta', 'Yellow', 'Black', 'PANTONE 289 C']);
    expect(plateIn(r, 'Cyan')?.coveragePct).toBeCloseTo(16, 0);
    expect(plateIn(r, 'Black')?.coveragePct).toBeCloseTo(10, 0);
    expect(plateIn(r, 'PANTONE 289 C')?.coveragePct).toBeCloseTo(30, 0);
    expect(plateIn(r, 'Magenta')?.coveragePct).toBe(0);
    expect(r.pageAreaSqm).toBeCloseTo(0.1245, 3);
    expect(r.warnings).toEqual([]);
    expect(r.sha256).toMatch(/^[0-9a-f]{64}$/);
  });

  test('overprint: black printed over a Pantone leaves the Pantone under it, knock-out does not', async () => {
    const under = '/S0 cs 1 scn 0 0 1000 1000 re f';
    const over = await readPdf(await jobPdf(`${under} /OP gs 0 0 0 1 k 0 0 100 1000 re f`, { spots: ['PANTONE 289 C'] }));
    const out = await readPdf(await jobPdf(`${under} 0 0 0 1 k 0 0 100 1000 re f`, { spots: ['PANTONE 289 C'] }));
    expect(plateIn(over, 'PANTONE 289 C')?.coveragePct).toBeCloseTo(100, 0);
    expect(plateIn(out, 'PANTONE 289 C')?.coveragePct).toBeCloseTo(90, 0);
  });

  test('what can\'t be read is refused in words; what reads wrongly is said', async () => {
    await expect(ink().measure({ buffer: Buffer.from('this is a JPG, honest') })).rejects.toThrow('Only a PDF can be uploaded');
    await expect(ink().measure(undefined)).rejects.toThrow('no file was sent');
    await expect(ink().measure({ buffer: await jobPdf('0 0 0 1 k 0 0 10 10 re f', { pages: 2 }) })).rejects.toThrow('This PDF has 2 pages: upload one PDF for each printed side');
    expect((await ink().measure({ buffer: await jobPdf('1 0 0 rg 0 0 500 1000 re f') })).warnings[0]).toMatch(/^This PDF is in RGB/);
    expect((await ink().measure({ buffer: await jobPdf('q Q') })).warnings).toEqual(['This PDF prints nothing: every plate is empty']);
  });

  test('the Job Card and its MR ask the Kg of the PDF, the Pantone by its name in the ink master, the sum shown how it was reached', async () => {
    await allProcessInks();
    const pantone = await inT((ctx) => app.get(ItemsService).create(ctx, { itemType: 'ink', name: 'P 289 C' }));
    const reading = await readPdf(await jobPdf(PANTONE_JOB, { spots: ['PANTONE 289 C'] }));
    const o = await order();
    const { card } = await cardWith(o, { frontInkReadingId: reading.id });
    // 2,500 printing sheets + 100 wastage, Art Card is coated: 1.2 g/m²
    const kg = (name: string) => kgOfGrams(2600 * (plateIn(reading, name)?.inkedSqm ?? 0) * 1.2);
    const { mr, skipped } = await raiseMr(card.id);
    const line = (itemId: string) => mr.lines.find((l: { itemId: string }) => l.itemId === itemId);
    expect(line(t.inks.c)).toMatchObject({ quantity: kg('Cyan'), uom: 'Kg' });
    expect(line(t.inks.k)?.quantity).toBe(kg('Black'));
    expect(line(pantone.id)?.quantity).toBe(kg('PANTONE 289 C'));
    expect(line(pantone.id)?.quantity).toBeCloseTo(0.117, 2);
    expect(line(pantone.id)?.specification).toBe(`2,600 sheets × ${plateIn(reading, 'PANTONE 289 C')?.inkedSqm} m² × 1.2 g/m²`);
    // No plate of magenta or yellow in the file, so none asked, though the SOB ticks them; said
    expect(line(t.inks.m)).toBeUndefined();
    expect(skipped).toEqual(['The Job Card prints Magenta on the front, which its PDF doesn\'t have', 'The Job Card prints Yellow on the front, which its PDF doesn\'t have']);
    const materials = await inT((ctx) => cards().materials(ctx, card.id));
    expect(materials.materials.find((m: { itemId: string }) => m.itemId === pantone.id)).toMatchObject({ needed: kg('PANTONE 289 C'), requested: kg('PANTONE 289 C') });
    // The Job Card shows the same sum as its Job Sheet, what the card's sheets ask; a reader of Job Cards only is enough
    const url = `/compat/admin/job-card-generate/${legacyId(card.id)}/ink`;
    const shown = await http().get(url).set(as('planner'));
    expect(shown.status).toBe(200);
    expect(shown.body.data).toMatchObject({ sheets: 2600, gsm: 1.2, paper: 'coated', sidesRead: ['front'], skipped });
    expect(shown.body.data.rows.map((r: { plate: string; kg: number }) => [r.plate, r.kg])).toEqual([['Cyan', kg('Cyan')], ['Black', kg('Black')], ['PANTONE 289 C', kg('PANTONE 289 C')]]);
    expect((await http().get(url).set(as('store'))).status).toBe(403);
    const none = await cardFor(await order({ productId: t.product2 }));
    expect((await http().get(`/compat/admin/job-card-generate/${legacyId(none.card.id)}/ink`).set(as('planner'))).body.data).toBeNull();
  });

  test('the MR keeps its figures when the g/m² later changes; the live need follows', async () => {
    await allProcessInks();
    const reading = await readPdf(await jobPdf('0 0 0 1 k 0 0 1000 1000 re f'));
    const { card } = await cardWith(await order(), { frontInkReadingId: reading.id });
    const { mr } = await raiseMr(card.id);
    const before = mr.lines.find((l: { itemId: string }) => l.itemId === t.inks.k)?.quantity as number;
    await inT((ctx) => app.get(SettingsService).set(ctx, 'production.ink_rates', { coatedGsm: 2.4, uncoatedGsm: 2.2, uncoatedQualities: ['Maplitho'], spotMinimumKg: 0 }));
    const still = await inT((ctx) => mrs().get(ctx, mr.id));
    expect(still.lines.find((l: { itemId: string }) => l.itemId === t.inks.k)?.quantity).toBe(before);
    const live = await inT((ctx) => cards().materials(ctx, card.id));
    expect(live.materials.find((m: { itemId: string }) => m.itemId === t.inks.k)?.needed).toBeCloseTo(before * 2, 2);
  });

  test('a side with no PDF asks 1 Kg a colour and says so; a sheet with no PDF is as before', async () => {
    await allProcessInks();
    const reading = await readPdf(await jobPdf('0 0 0 1 k 0 0 1000 1000 re f'));
    const o = await order({}, { processSide: 'both', back: { colors: { c: true, m: false, y: false, k: false, pantone: false } } });
    const { card } = await cardWith(o, { frontInkReadingId: reading.id });
    const { mr, skipped } = await raiseMr(card.id);
    expect(mr.lines.find((l: { itemId: string }) => l.itemId === t.inks.c)?.quantity).toBe(1);
    expect(mr.lines.find((l: { itemId: string }) => l.itemId === t.inks.k)?.quantity).toBeLessThan(1);
    expect(skipped).toContain('The back has no PDF read: its inks are asked at 1 Kg a colour');

    const plain = await cardFor(await order({ productId: t.product2 }));
    const old = await raiseMr(plain.card.id);
    expect(old.mr.lines.filter((l: { itemId: string }) => [t.inks.c, t.inks.m, t.inks.y, t.inks.k].includes(l.itemId)).map((l: { quantity: number }) => l.quantity)).toEqual([1, 1, 1, 1]);
  });

  test('a spot with a designer\'s own name is the one Pantone the job names; one not in the master is said and not asked', async () => {
    await allProcessInks();
    const named = await readPdf(await jobPdf('/S0 cs 1 scn 0 0 500 1000 re f', { spots: ['Client Blue'] }));
    const a = await cardWith(await order(), { frontInkReadingId: named.id });
    const first = await raiseMr(a.card.id);
    expect(first.mr.lines.find((l: { itemId: string }) => l.itemId === t.inks.pantone)?.quantity).toBeGreaterThan(0);
    expect(first.skipped).toContain('Client Blue is taken as Pantone 186 C, the Pantone the job names');

    const two = await readPdf(await jobPdf('/S0 cs 1 scn 0 0 500 1000 re f /S1 cs 1 scn 500 0 500 1000 re f', { spots: ['PANTONE 999 C', 'PANTONE 998 C'] }));
    const b = await cardWith(await order({ productId: t.product2 }), { frontInkReadingId: two.id });
    const second = await raiseMr(b.card.id);
    expect(second.skipped).toEqual(expect.arrayContaining(['PANTONE 998 C is not in the ink master: add it, or name it on the SOB', 'PANTONE 999 C is not in the ink master: add it, or name it on the SOB']));
  });

  test('uncoated paper takes its own g/m²; a Pantone its press minimum; a cutting shape no ink', async () => {
    await allProcessInks();
    await inT((ctx) => app.get(SettingsService).set(ctx, 'production.ink_rates', { coatedGsm: 1.2, uncoatedGsm: 2.2, uncoatedQualities: ['Art Card'], spotMinimumKg: 0.75 }));
    const reading = await readPdf(await jobPdf('0 0 0 1 k 0 0 1000 1000 re f /S0 cs 1 scn 0 0 10 1000 re f /S1 cs 1 scn 500 0 10 1000 re f', { spots: ['Pantone 186 C', 'Dieline'] }));
    const plan2 = await inT((ctx) => ink().plan(ctx, { plantId: t.ahd, sheets: 1000, paperQuality: 'Art Card', readings: { front: reading.id } }));
    expect([plan2.gsm, plan2.paper]).toEqual([2.2, 'uncoated']);
    expect(plan2.rows.map((r: { plate: string }) => r.plate)).toEqual(['Black', 'Pantone 186 C']);
    expect(plan2.lines.find((l: { itemId: string }) => l.itemId === t.inks.pantone)?.quantity).toBe(0.75);
    expect(plan2.lines.find((l: { itemId: string }) => l.itemId === t.inks.k)?.quantity).toBeCloseTo(1000 * 0.1245 * 0.98 * 2.2 / 1000, 1);
    expect(plan2.skipped.join()).toContain('Dieline (front) is left out');
  });

  test('on the screens: the PDF read at once, the Kg worked out for the form, kept with the sheet; rights and refusals', async () => {
    await allProcessInks();
    const url = '/compat/admin/job-sheet-preparation';
    const pdf = await jobPdf(PANTONE_JOB, { spots: ['PANTONE 289 C'] });
    expect((await http().post(`${url}/ink-read`).set(as('store')).attach('file', pdf, 'job.pdf')).status).toBe(403);
    const bad = await http().post(`${url}/ink-read`).set(as('planner')).attach('file', Buffer.from('nope'), 'job.jpg');
    expect([bad.status, bad.body.message]).toEqual([400, 'Only a PDF can be uploaded']);
    const read = await http().post(`${url}/ink-read`).set(as('planner')).attach('file', pdf, '261030-A KM TWS.pdf');
    expect(read.status).toBe(200);
    const reading = read.body.data;
    expect(reading).toMatchObject({ fileName: '261030-A KM TWS.pdf', _id: expect.stringMatching(/^[0-9a-f]{24}$/), preview: expect.stringMatching(/^files\//) });
    const picture = await owner.query('select owner_type, file_name, mime_type from stored_files where id = $1', [reading.preview.replace('files/', '')]);
    expect(picture.rows[0]).toEqual({ owner_type: 'staged', file_name: '261030-A KM TWS.jpg', mime_type: 'image/jpeg' });

    const worked = await http().post(`${url}/ink-calculate`).set(as('planner')).send({ frontInkReading: reading._id, sheets: 1500, wastage: 100, quality: 'FBB' });
    expect(worked.status).toBe(200);
    expect(worked.body.data).toMatchObject({ sheets: 1600, gsm: 1.2, paper: 'coated', sidesRead: ['front'] });
    expect(worked.body.data.rows.map((r: { plate: string }) => r.plate)).toEqual(['Cyan', 'Black', 'PANTONE 289 C']);
    expect(worked.body.data.skipped).toEqual(['PANTONE 289 C is not in the ink master: add it, or name it on the SOB']);

    // The Pantone the job's rows name stands for a plate the master doesn't know, as on the Job Card
    const named = await http().post(`${url}/ink-calculate`).set(as('planner')).send({ frontInkReading: reading._id, sheets: 1500, quality: 'FBB', pantones: [legacyId(t.inks.pantone)] });
    expect(named.body.data.rows.find((r: { plate: string }) => r.plate === 'PANTONE 289 C').itemName).toBe('Pantone 186 C');
    expect(named.body.data.skipped).toEqual(['PANTONE 289 C is taken as Pantone 186 C, the Pantone the job names']);

    const o = await order();
    const sheet = await plan([{ artworkId: o.aw, ups: 4, productionQty: o.order.quantity }]);
    const saved = await http().put(`${url}/${legacyId(sheet.id)}`).set(as('planner')).send({ frontInkReading: reading._id });
    expect(saved.status).toBe(200);
    expect(saved.body.data.frontInkReading).toMatchObject({ fileName: '261030-A KM TWS.pdf' });
    expect((await http().put(`${url}/${legacyId(sheet.id)}`).set(as('planner')).send({ frontInkReading: '0'.repeat(24) })).body.message).toBe('That PDF reading was not found: upload the PDF again');
    expect((await http().get(`${url}/${legacyId(sheet.id)}`).set(as('planner'))).body.data.frontInkReading.plates).toHaveLength(5);
    // Saved the moment it is read, by itself: the picture and the reading, the sheet's other fields untouched, a refresh keeps both
    const alone = await http().put(`${url}/${legacyId(sheet.id)}`).set(as('planner')).send({ frontInkReading: reading._id, frontImage: reading.preview });
    expect(alone.status).toBe(200);
    const again = (await http().get(`${url}/${legacyId(sheet.id)}`).set(as('planner'))).body.data;
    expect([again.frontImage, again.frontInkReading.fileName, again.artWorkDetails.length]).toEqual([reading.preview, '261030-A KM TWS.pdf', 1]);
    expect((await owner.query('select owner_type from stored_files where id = $1', [reading.preview.replace('files/', '')])).rows[0].owner_type).toBe('document');
    // Not on a complete sheet: its plan is closed
    await setStatus(o.aw, 'approved');
    await inT((ctx) => sheets().complete(ctx, sheet.id));
    expect((await http().put(`${url}/${legacyId(sheet.id)}`).set(as('planner')).send({ frontInkReading: reading._id })).body.message).toMatch(/is complete: reopen it to change the plan/);
  });

  test('a sheet moved from the current app and a fresh upload keep their image on an edit (they are no web links)', async () => {
    const url = '/compat/admin/job-sheet-preparation';
    const o = await order();
    const sheet = await plan([{ artworkId: o.aw, ups: 4, productionQty: o.order.quantity }], { frontImageUrl: 'jobSheetPreparation/1793251357689-Screenshot_2026-06-23.png' });
    expect((await http().put(`${url}/${legacyId(sheet.id)}`).set(as('planner')).send({ extraNotes: 'moved sheet edited' })).status).toBe(200);
    const upload = await http().post('/compat/admin/upload').set(as('planner')).attach('files', Buffer.from('\xff\xd8\xff'), 'front.jpg');
    expect([upload.status, upload.body]).toEqual([200, expect.objectContaining({ status: true })]);
    const path = upload.body.files[0];
    const saved = await http().put(`${url}/${legacyId(sheet.id)}`).set(as('planner')).send({ frontImage: path });
    expect([saved.status, saved.body.message]).toEqual([200, 'JobSheetPreparation updated successfully']);
    expect(saved.body.data.frontImage).toBe(path);
    const files = await owner.query('select owner_type, owner_id from stored_files where id = $1', [path.replace('files/', '')]);
    expect(files.rows[0]).toEqual({ owner_type: 'document', owner_id: sheet.id });
    expect(await refusal(plan([{ artworkId: o.aw, ups: 1, productionQty: 1 }], { frontImageUrl: 'not a link' }))).toMatch(/is a link/);
  });

  test('a new sheet from the form: its Paper Type is the paper\'s quality, its rows give the GSM, its size the sheet', async () => {
    const o = await order();
    await setStatus(o.aw, 'approved');
    const made = await http().post('/compat/admin/job-sheet-preparation').set(as('planner')).send({
      plantId: legacyId(t.ahd), paperType: legacyId(t.paperType), artWork: [legacyId(o.aw)], jobPaperSize: '20x30', jobSheetQuantity: '2500', frontImage: 'https://files.example/front.png',
      artWorkDetails: [{ artWorkId: legacyId(o.aw), ups: null, productionQty: null, gsm: 300, artWorkBatches: [{ batchName: 'Batch 1', ups: 4, productionQty: o.order.quantity }] }],
    });
    expect([made.status, made.body.data?.paperItemId, made.body.data?.sheetQuantity]).toEqual([201, legacyId(t.paper), 2500]);
    const none = await http().post('/compat/admin/job-sheet-preparation').set(as('planner')).send({
      plantId: legacyId(t.ahd), paperType: legacyId(t.paperType), artWork: [legacyId(o.aw)], jobPaperSize: '11x12', frontImage: 'https://files.example/front.png',
      artWorkDetails: [{ artWorkId: legacyId(o.aw), ups: 4, productionQty: 1, gsm: 300 }],
    });
    expect(none.body.message).toBe('No paper Art Card - 300 GSM - 11x12 in the paper master');
  });

  test('a new PDF replaces the sheet\'s picture: the old one comes off, so a sheet never runs out of files', async () => {
    const url = '/compat/admin/job-sheet-preparation';
    const o = await order();
    const sheet = await plan([{ artworkId: o.aw, ups: 4, productionQty: o.order.quantity }]);
    const pdf = await jobPdf('0 0 0 1 k 0 0 500 1000 re f');
    const pictures: string[] = [];
    for (let i = 0; i < 22; i += 1) {
      const { body } = await http().post(`${url}/ink-read`).set(as('planner')).attach('file', pdf, `job-${i}.pdf`);
      const saved = await http().put(`${url}/${legacyId(sheet.id)}`).set(as('planner')).send({ frontInkReading: body.data._id, frontImage: body.data.preview });
      expect([i, saved.status]).toEqual([i, 200]);
      pictures.push(body.data.preview);
    }
    const kept = await owner.query('select id from stored_files where owner_id = $1 and deleted_at is null', [sheet.id]);
    expect(kept.rows.map((r: { id: string }) => `files/${r.id}`)).toEqual([pictures[21]]);
    // The same PDF sent again changes nothing: its picture stays
    const again = await http().put(`${url}/${legacyId(sheet.id)}`).set(as('planner')).send({ frontImage: pictures[21] });
    expect(again.status).toBe(200);
    expect((await owner.query('select count(*)::int as n from stored_files where owner_id = $1 and deleted_at is null', [sheet.id])).rows[0].n).toBe(1);
  });

  test('an order increase on a job with its PDF asks the ink of the extra sheets, no press minimum; undone with its MR', async () => {
    await allProcessInks();
    await inT((ctx) => app.get(SettingsService).set(ctx, 'production.ink_rates', { coatedGsm: 1.2, uncoatedGsm: 2.2, uncoatedQualities: [], spotMinimumKg: 0.75 }));
    const reading = await readPdf(await jobPdf('0 0 0 1 k 0 0 1000 1000 re f'));
    const o = await order();
    const { card } = await cardWith(o, { frontInkReadingId: reading.id });
    const { mr } = await raiseMr(card.id);
    await inT((ctx) => mrs().submit(ctx, mr.id));
    await inT((ctx) => flow().updateQuantity(ctx, o.sob.id, { quantity: 12000, reason: 'client increased the order' }));
    const grown = await inT(async (ctx) => cards().orderIncrease(ctx, await who('admin'), card.id));
    // 10,000 at 4 UPS is 2,500 sheets; 12,000 is 3,000: 500 more
    expect(grown.extraSheets).toBe(500);
    const extra = grown.mr?.lines.find((l: { itemId: string }) => l.itemId === t.inks.k);
    expect(extra?.quantity).toBe(kgOfGrams(500 * (plateIn(reading, 'Black')?.inkedSqm ?? 0) * 1.2));
    expect(extra?.specification).toBe(`500 sheets × ${plateIn(reading, 'Black')?.inkedSqm} m² × 1.2 g/m²`);
    expect(grown.mr?.lines.map((l: { uom: string }) => l.uom).sort()).toEqual(['Kg', 'Sheets']);
  });

  test('the job keeps its typed number: on its Job Sheet and Job Card, once; a second card after a cancelled one is -2; none typed, the range', async () => {
    const url = '/compat/admin/job-sheet-preparation';
    const a = await order();
    const made = await http().post(url).set(as('planner')).send({
      plantId: legacyId(t.ahd), paperType: legacyId(t.paperType), artWork: [legacyId(a.aw)], jobPaperSize: '20x30', frontImage: 'https://files.example/front.png', jobCardNo: ' 261030-A ',
      artWorkDetails: [{ artWorkId: legacyId(a.aw), ups: 4, productionQty: a.order.quantity, gsm: 300 }],
    });
    expect([made.status, made.body.data?.jobCardNo]).toEqual([201, '261030-A']);
    const b = await order({ productId: t.product2 });
    const same = await http().post(url).set(as('planner')).send({
      plantId: legacyId(t.ahd), paperType: legacyId(t.paperType), artWork: [legacyId(b.aw)], jobPaperSize: '20x30', frontImage: 'https://files.example/front.png', jobCardNo: '261030-A',
      artWorkDetails: [{ artWorkId: legacyId(b.aw), ups: 4, productionQty: b.order.quantity, gsm: 300 }],
    });
    expect(same.body.message).toBe('Job Sheet number 261030-A is already used');
    expect(await refusal(plan([{ artworkId: b.aw, ups: 4, productionQty: b.order.quantity }], { number: 'not a number!' }))).toMatch(/A Job Sheet number is letters, digits/);

    const sheet = (await inT((ctx) => sheets().list(ctx, { q: '261030-A' }))).data[0];
    await setStatus(a.aw, 'approved');
    await inT((ctx) => sheets().complete(ctx, sheet.id));
    const first = await inT((ctx) => cards().generate(ctx, { jobSheetId: sheet.id }));
    expect(first.number).toBe('261030-A');
    await inT((ctx) => cards().cancel(ctx, first.id, 'wrong paper on the card'));
    const second = await inT((ctx) => cards().generate(ctx, { jobSheetId: sheet.id }));
    expect(second.number).toBe('261030-A-2');

    // Nothing typed: the numbers of the range, as before
    const auto = await plan([{ artworkId: b.aw, ups: 4, productionQty: b.order.quantity }]);
    expect(auto.number).toMatch(/^JS-\d{4}-\d+$/);
    await setStatus(b.aw, 'approved');
    await inT((ctx) => sheets().complete(ctx, auto.id));
    expect((await inT((ctx) => cards().generate(ctx, { jobSheetId: auto.id }))).number).toMatch(/^JC-\d{4}-\d+$/);
  });

  test('a moved sheet\'s default "Batch 1" on an order not in batches: saved as it came, its typed quantity untouched; a real batch still refused', async () => {
    const url = '/compat/admin/job-sheet-preparation';
    const o = await order();
    const sheet = await plan([{ artworkId: o.aw, ups: 4, productionQty: o.order.quantity }]);
    // As the data move leaves it: the current app's default batch (no batch of the order), the quantity as typed there
    const [row] = (await owner.query('select id, ups, production_qty from job_sheet_rows where sheet_id = $1', [sheet.id])).rows;
    await owner.query(`insert into job_sheet_batches (tenant_id, row_id, line_no, batch_id, batch_name, ups, production_qty) values ($1, $2, 1, null, 'Batch 1', $3, $4)`, [t.tenantId, row.id, row.ups, row.production_qty]);
    await owner.query('update job_sheets set sheet_quantity = 1234 where id = $1', [sheet.id]);
    const doc = (await http().get(`${url}/${legacyId(sheet.id)}`).set(as('planner'))).body.data;
    const saved = await http().put(`${url}/${legacyId(sheet.id)}`).set(as('planner')).send({ artWorkDetails: doc.artWorkDetails, extraNotes: 'saved from the form' });
    expect([saved.status, saved.body.message]).toEqual([200, 'JobSheetPreparation updated successfully']);
    const after = await inT((ctx) => sheets().get(ctx, sheet.id));
    expect([after.sheetQuantity, after.notes, after.rows[0].batches.map((b) => b.name)]).toEqual([1234, 'saved from the form', ['Batch 1']]);
    // Over what is pending, as moved data can be: unchanged it still saves, changed it is checked
    await owner.query('update job_sheet_rows set production_qty = 99000 where id = $1', [row.id]);
    await owner.query('update job_sheet_batches set production_qty = 99000 where row_id = $1', [row.id]);
    const again = (await http().get(`${url}/${legacyId(sheet.id)}`).set(as('planner'))).body.data;
    expect((await http().put(`${url}/${legacyId(sheet.id)}`).set(as('planner')).send({ artWorkDetails: again.artWorkDetails, extraNotes: 'over pending' })).status).toBe(200);
    const changed = again.artWorkDetails.map((d: Record<string, unknown>) => ({ ...d, ups: 8 }));
    expect((await http().put(`${url}/${legacyId(sheet.id)}`).set(as('planner')).send({ artWorkDetails: changed })).status).toBeGreaterThanOrEqual(400);
    const other = await order({ productId: t.product2 });
    expect(await refusal(plan([{ artworkId: other.aw, batches: [{ batchId: randomUUID(), ups: 1, productionQty: 1 }] }]))).toMatch(/is not in batches$/);
  });
});

describe('the release of a Job Card to the floor (M1c)', () => {
  const release = () => app.get(JobReleaseService);
  const check = (id: string) => inT((ctx) => release().readyCheck(ctx, id));
  /** A plant ready to run jobs, several presses: a cutter, a pack bench, and a routing that names no press (the Job Sheet does) */
  const routed = async (admin = 'admin', withDie = false) => {
    const actor = await who(admin);
    await owner.query(`update machines set operation_kinds = '{printing}', max_colours = 6, speed_per_hour = 8000, make_ready_minutes = 30, make_ready_waste_sheets = 20, running_waste_pct = 1 where id = $1`, [t.machine]);
    await inT(async (ctx) => {
      const machines = app.get(MachinesService);
      const bench = await machines.create(ctx, { name: 'Packing bench', machineType: 'Packing', operationKinds: ['packing'] } as never);
      const cutter = await machines.create(ctx, { name: 'Cutter', machineType: 'Cutting', operationKinds: ['sheeting'] } as never);
      const [{ category_id: categoryId }] = (await owner.query('select category_id from products where id = $1', [t.product])).rows;
      await app.get(RoutingsService).create(ctx, actor, { categoryId, plantId: t.ahd, steps: [
        { operation: 'sheeting', workCentreId: cutter.id }, { operation: 'printing' },
        ...(withDie ? [
          { operation: 'die_cut', workCentreId: (await machines.create(ctx, { name: 'Die press', machineType: 'Die Cutting', operationKinds: ['die_cut'] } as never)).id },
          { operation: 'stripping', workCentreId: (await machines.create(ctx, { name: 'Strip bench', machineType: 'Stripping', operationKinds: ['stripping'] } as never)).id },
        ] : []),
        { operation: 'packing', workCentreId: bench.id, required: true },
      ] } as never);
    });
  };
  /** A card on the manufacturing flow whose MR is approved */
  const jobReady = async () => {
    await routed();
    const o = await order();
    const { card, sheet } = await cardFor(o);
    const { mr } = await raiseMr(card.id);
    return { o, card, sheet, mr };
  };
  const stock = (itemId: string, quantity: number) => inT((ctx) => app.get(StockLedgerService).post(ctx, { lines: [
    { movementType: 'opening', itemId, storageLocationId: t.store, quantity, rate: 1 },
  ] }));
  /** Its printing plate made */
  const plateDone = async (sheetId: string) => {
    const made = await inT((ctx) => app.get(ProcessStepsService).makeFromSheet(ctx, { jobSheetId: sheetId, kind: 'printing_plate' }));
    await setStatus(made.steps[0].id, 'done');
  };
  /** Everything a release asks: plate made, stock in, MR approved */
  const clear = async (job: Awaited<ReturnType<typeof jobReady>>, { inks = true } = {}) => {
    await plateDone(job.sheet.id);
    await stock(t.paper, 5000);
    if (inks) for (const k of ['c', 'm', 'y', 'k', 'pantone'] as const) await stock(t.inks[k], 10);
    await approveAll(job.mr.id);
  };

  test('every line on the MR must be held for the job: an extra item with no stock stops Release, the short right can go on', async () => {
    await allProcessInks();
    const a = await jobReady();
    const m = await inT((ctx) => mrs().get(ctx, a.mr.id));
    await inT((ctx) => mrs().update(ctx, a.mr.id, { lines: [...m.lines.map((l) => ({ itemId: l.itemId, quantity: l.entryQuantity, uom: l.entryUom, specification: l.specification ?? undefined })), { itemId: t.board, quantity: 50 }] } as never));
    await clear(a);
    const check = await inT((ctx) => release().readyCheck(ctx, a.card.id));
    expect(check.blocks.join()).toMatch(/Corrugated board 50/);
    expect(check.overridable).toBe(true);
    await stock(t.board, 50);
    expect((await inT((ctx) => release().readyCheck(ctx, a.card.id))).blocks).toEqual([]);
  });

  test('free stock is not this job\'s: an ink on Hold stops Release though the stock is there; approved, it is held and the job goes', async () => {
    await allProcessInks();
    const b = await jobReady();
    await plateDone(b.sheet.id);
    await stock(t.paper, 5000);
    for (const k of ['c', 'm', 'y', 'k', 'pantone'] as const) await stock(t.inks[k], 10);
    await inT((ctx) => mrs().submit(ctx, b.mr.id));
    const m = await inT((ctx) => mrs().get(ctx, b.mr.id));
    const ink = m.lines.find((l) => l.itemId !== t.paper) as (typeof m.lines)[number];
    await inT(async (ctx) => mrs().review(ctx, await who('admin'), b.mr.id, m.lines.map((l) => (l.id === ink.id ? { lineId: l.id, decision: 'hold' as const } : { lineId: l.id, decision: 'approve' as const }))));
    expect((await inT((ctx) => release().readyCheck(ctx, b.card.id))).blocks.join()).toMatch(/Inks and other materials: Short: Process Cyan/);
    await inT(async (ctx) => mrs().review(ctx, await who('admin'), b.mr.id, [{ lineId: ink.id, decision: 'approve' as const }]));
    expect((await inT((ctx) => release().readyCheck(ctx, b.card.id))).blocks).toEqual([]);
  });

  test('a die only a step after printing needs warns: released with a reason, its step finished after; the printing plate still refuses', async () => {
    await allProcessInks();
    await routed('admin', true);
    const o = await order({}, { dieCut: true });
    const { card, sheet } = await cardFor(o);
    const { mr } = await raiseMr(card.id);
    const job = { o, card, sheet, mr };
    await stock(t.paper, 5000);
    for (const k of ['c', 'm', 'y', 'k', 'pantone'] as const) await stock(t.inks[k], 10);
    await approveAll(mr.id);
    const before = await check(card.id);
    expect(before.items.find((i) => i.key === 'tool:Printing Plate')).toMatchObject({ state: 'block', detail: 'Not made yet' });
    await plateDone(sheet.id);
    const ready = await check(card.id);
    expect(ready.items.find((i) => i.key === 'tool:Die Drawing')).toMatchObject({ state: 'warn', detail: 'Not made yet. Needed after printing' });
    expect(ready.blocks).toEqual([]);
    expect(await refusal(inT((ctx) => release().release(ctx, card.id)))).toMatch(/^Why release it as it stands\? Die Drawing/);
    await inT((ctx) => release().release(ctx, card.id, { reason: 'die comes next week, printing can start' }));
    expect((await inT((ctx) => cards().get(ctx, card.id))).status).toBe('released');
    // The released job keeps saying so until the die is in, in true words
    const warned = async () => (await inT((ctx) => app.get(JobScheduleService).planOf(ctx, card.id))).warnings.filter((w: string) => /Die Drawing/.test(w));
    expect(await warned()).toEqual(['Die Drawing: not made yet, its step waits for it']);
    // The die can still be made and finished on a released job
    const steps = app.get(ProcessStepsService);
    const made = await inT((ctx) => steps.makeFromSheet(ctx, { jobSheetId: job.sheet.id, kind: 'die_drawing' }));
    expect(await warned()).toEqual([expect.stringMatching(/^Die Drawing .+ is still being made \(pending\): its step waits for it$/)]);
    await inT((ctx) => steps.markDone(ctx, made.steps[0].id, {}));
    expect((await owner.query('select status from documents where id = $1', [made.steps[0].id])).rows[0].status).toBe('done');
    expect(await warned()).toEqual([]);
    // Marked by mistake: it went to the floor without this die, so it can be taken back
    await inT((ctx) => steps.undoDone(ctx, made.steps[0].id, 'the die has not come in yet'));
    expect(await warned()).toEqual([expect.stringMatching(/is still being made/)]);
  });

  test('a card lists what stands in the way, and is refused until it is clear', async () => {
    const { card } = await jobReady();
    const first = await check(card.id);
    expect(first.operations.map((o) => o.operation)).toEqual(['sheeting', 'printing', 'packing']);
    const stateOf = (key: string) => first.items.find((i) => i.key === key)?.state;
    expect(stateOf('artworks')).toBe('ok');
    expect(stateOf('mr')).toBe('block');
    expect(stateOf('paper')).toBe('block');
    expect(first.items.find((i) => i.key === 'tool:Printing Plate')).toMatchObject({ state: 'block', detail: 'Not made yet' });
    expect(await refusal(inT((ctx) => release().release(ctx, card.id)))).toMatch(new RegExp(`^${card.number} can't be released\\. `));
    expect((await inT((ctx) => cards().get(ctx, card.id))).status).toBe('open');
  });

  test('a step with no machine of its own runs where the Machine master says; nothing runs it: refused, in words; a job worker\'s step goes outside, and may move to another (owner 2026-11-05)', async () => {
    await allProcessInks();
    const job = await jobReady();
    await clear(job);
    await owner.query(`update routing_steps set work_centre_id = null where operation = 'packing'`);
    await owner.query(`update machines set status = 0 where name = 'Packing bench'`);
    expect((await check(job.card.id)).blocks).toEqual(['Job steps: Packing: no machine or job worker (set it on the Process Master)']);

    const worker = await inT((ctx) => app.get(SuppliersService).create(ctx, { name: 'Shah Packers', gstin: gstin('24AABCS5678C1Z'), roles: ['job_work'] }));
    await inT((ctx) => app.get(MachinesService).create(ctx, { name: 'Shah Packers', machineType: 'Job Worker', operationKinds: ['packing'], supplierId: worker.id } as never));
    expect((await check(job.card.id)).blocks).toEqual([]);
    const done = await inT((ctx) => release().release(ctx, job.card.id, { reason: 'the client takes what comes' }));
    const packing = done.operations.find((o) => o.operation === 'packing') as (typeof done.operations)[number];
    expect([packing.machineName, packing.outside, packing.supplierId]).toEqual(['Shah Packers', true, worker.id]);
    expect((await owner.query(`select may_run_outside from job_card_operations where card_id = $1 and operation = 'packing'`, [job.card.id])).rows).toEqual([{ may_run_outside: true }]);
    // Its plate stays received while the job is on the floor (owner 2026-11-05)
    const [{ id: plate }] = (await owner.query(`select id from process_steps where sheet_id = $1 and kind = 'printing_plate'`, [job.sheet.id])).rows;
    expect(await refusal(inT((ctx) => app.get(ProcessStepsService).undoDone(ctx, plate, 'trying to go back')))).toMatch(new RegExp(`^Can't take back PS-.+: Job Card ${job.card.number} is released$`));

    // Ours again: a later job takes it, the job on the floor keeps its own
    await owner.query(`update machines set status = 1 where name = 'Packing bench'`);
    const { card: next } = await cardFor(await order());
    await raiseMr(next.id);
    expect((await check(next.id)).operations.find((o) => o.operation === 'packing')?.machineName).toBe('Packing bench');
  });

  test('released: the steps made from its routing and frozen as the baseline, the check kept; a later change of the machine leaves them', async () => {
    await allProcessInks();
    const job = await jobReady();
    await clear(job);
    const ready = await check(job.card.id);
    expect(ready.blocks).toEqual([]);
    // 2,600 sheets less 126 allowed waste, 4 UPS: the steps give 9,896 of the 10,000 pieces
    expect(ready.warnings).toEqual([expect.stringMatching(/^Enough sheets for the order: SOB-[^ ]+: the steps give 9,896 of 10,000 pieces\./)]);
    expect(await refusal(inT((ctx) => release().release(ctx, job.card.id)))).toMatch(/^Why release it as it stands\? Enough sheets for the order/);
    const done = await inT((ctx) => release().release(ctx, job.card.id, { reason: 'the client takes what comes' }));
    expect(done.card.status).toBe('released');
    expect(done.operations.map((o) => [o.baselineSeq, o.liveSeq, o.operation, o.label, o.status])).toEqual([[1, 1, 'sheeting', 'Sheeting', 'planned'], [2, 2, 'printing', 'Printing', 'planned'], [3, 3, 'packing', 'Packing', 'planned']]);
    const printing = done.operations[1];
    expect([printing.machineName, printing.side, printing.colours, printing.outside]).toEqual(['Heidelberg CD 102', 'front', 5, false]);
    expect(printing.plannedIn).toBeGreaterThan(printing.plannedOut);
    const [row] = (await owner.query('select checks, warning_reason, released_by from job_card_releases where card_id = $1', [job.card.id])).rows;
    expect(row.checks.find((i: { key: string }) => i.key === 'mr').state).toBe('ok');
    expect(row.released_by).toBe(t.users.admin.id);

    // Frozen: the machine's waste changes, the released step does not
    await owner.query('update machines set running_waste_pct = 9 where id = $1', [t.machine]);
    expect((await inT((ctx) => release().operationsOf(ctx, job.card.id)))[1].allowance).toBe(printing.allowance);
    expect(await refusal(inT((ctx) => release().release(ctx, job.card.id)))).toMatch(/is released: only an open Job Card is released/);
  });

  test('inks short stop the release: only the right to go on, with a reason, passes it; the plant can make it a warning; paper short never passes', async () => {
    await allProcessInks();
    const job = await jobReady();
    await clear(job, { inks: false });
    const first = await check(job.card.id);
    expect(first.blocks[0]).toMatch(/^MR Stock Complete: .+ stock not complete$/);
    expect(first.blocks[1]).toMatch(/^Inks and other materials: Short: /);
    expect(first.overridable).toBe(true);
    expect(await refusal(inT((ctx) => release().release(ctx, job.card.id, { reason: 'ink arrives tomorrow' })))).toMatch(/can't be released\. MR Stock Complete: .+Inks and other materials: .+Only someone with the right to release with material short can go on$/);
    expect(await refusal(inT((ctx) => release().release(ctx, job.card.id, { mayGoOnShort: true })))).toMatch(/^Why release it as it stands\? MR Stock Complete: .+Inks and other materials/);
    expect((await inT((ctx) => cards().get(ctx, job.card.id))).status).toBe('open');

    // The plant's setting makes it a warning: a reason is enough, no right asked
    await inT((ctx) => app.get(SettingsService).set(ctx, MANUFACTURING.materialShort, 'warn', { plantId: t.ahd }));
    expect(await check(job.card.id)).toMatchObject({ blocks: [], overridable: false });
    await inT((ctx) => app.get(SettingsService).set(ctx, MANUFACTURING.materialShort, 'block', { plantId: t.ahd }));

    const done = await inT((ctx) => release().release(ctx, job.card.id, { reason: 'ink arrives tomorrow', mayGoOnShort: true }));
    expect(done.warnings.join()).toMatch(/Inks and other materials: Short: /);
    expect((await owner.query('select warning_reason from job_card_releases where card_id = $1', [job.card.id])).rows[0].warning_reason).toBe('ink arrives tomorrow');
  });

  test('over the screens: a planner is told to find who may go on, the right passes it; only settings_manage changes the rule', async () => {
    await allProcessInks();
    const job = await jobReady();
    await clear(job, { inks: false });
    const url = `/compat/admin/job-card-generate/${job.card.id.replace(/-/g, '').slice(0, 24)}/release`;
    const refused = await http().post(url).set(as('planner')).send({ reason: 'ink arrives tomorrow' });
    expect(refused.body.status).toBe(false);
    expect(refused.body.message).toMatch(/Only someone with the right to release with material short can go on$/);
    const rule = '/compat/admin/job-floor/release-rule';
    expect((await http().get(rule).query({ plantId: t.ahd.replace(/-/g, '').slice(0, 24) }).set(as('planner'))).body.data).toEqual({ materialShort: 'block' });
    expect((await http().put(rule).set(as('planner')).send({ materialShort: 'warn' })).status).toBe(403);
    const plantId = t.ahd.replace(/-/g, '').slice(0, 24);
    expect((await http().put(rule).set(as('admin')).send({ plantId, materialShort: 'never' })).body.status).toBe(false);
    expect((await http().put(rule).set(as('admin')).send({ plantId, materialShort: 'warn' })).body.data).toEqual({ materialShort: 'warn' });
    await inT((ctx) => app.get(SettingsService).set(ctx, MANUFACTURING.materialShort, 'block', { plantId: t.ahd }));
    const passed = await http().post(url).set(as('admin')).send({ reason: 'ink arrives tomorrow' });
    expect(passed.body.status).toBe(true);
    expect(await inT(async (ctx) => (await cards().get(ctx, job.card.id)).status)).toBe('released');
  });

  test('paper short: the right to go on does not pass it', async () => {
    await allProcessInks();
    const job = await jobReady();
    await plateDone(job.sheet.id);
    for (const k of ['c', 'm', 'y', 'k', 'pantone'] as const) await stock(t.inks[k], 10);
    await approveAll(job.mr.id);
    const first = await check(job.card.id);
    expect(first.overridable).toBe(false);
    expect(await refusal(inT((ctx) => release().release(ctx, job.card.id, { reason: 'paper arrives tomorrow', mayGoOnShort: true })))).toMatch(/can't be released\. MR Stock Complete: .+Paper reserved/);
  });

  test('unreleased with a reason while nothing is issued: the steps go, the history stays, and it can be released again', async () => {
    await allProcessInks();
    const job = await jobReady();
    await clear(job);
    await inT((ctx) => release().release(ctx, job.card.id, { reason: 'the client takes what comes' }));
    expect(await refusal(inT((ctx) => release().unrelease(ctx, job.card.id)))).toBeTruthy();
    expect((await inT((ctx) => release().unrelease(ctx, job.card.id, { reason: 'plate was wrong' }))).status).toBe('open');
    expect(await inT((ctx) => release().operationsOf(ctx, job.card.id))).toEqual([]);
    const [gone] = (await owner.query('select unrelease_reason, unreleased_at from job_card_releases where card_id = $1', [job.card.id])).rows;
    expect(gone.unrelease_reason).toBe('plate was wrong');
    expect(gone.unreleased_at).not.toBeNull();

    await inT((ctx) => release().release(ctx, job.card.id, { reason: 'the client takes what comes' }));
    expect((await owner.query('select count(*)::int as n from job_card_releases where card_id = $1', [job.card.id])).rows[0].n).toBe(2);
    expect(await inT((ctx) => release().operationsOf(ctx, job.card.id))).toHaveLength(3);
  });

  test('the press comes from the Job Sheet: none chosen, or one that does not print, is said and refused', async () => {
    await routed();
    const o = await order();
    const sheet = await plan([{ artworkId: o.aw, ups: 4, productionQty: o.order.quantity }], { machineName: null });
    await setStatus(o.aw, 'approved');
    await inT((ctx) => sheets().complete(ctx, sheet.id));
    const card = await inT((ctx) => cards().generate(ctx, { jobSheetId: sheet.id }));
    expect((await check(card.id)).blocks).toContain(`Job steps: Printing (front): no press (choose it on the job's page)`);

    await owner.query(`update machines set operation_kinds = '{coating}' where id = $1`, [t.machine]);
    const b = await order({ productId: t.product2 });
    const other = await cardFor(b);
    expect((await check(other.card.id)).blocks).toContain('Job steps: Printing (front): Heidelberg CD 102 does not run it (add it to the machine\'s operations)');
  });

  describe('forward and back, one stage at a time', () => {
    const released = async (job: Awaited<ReturnType<typeof jobReady>>) => { await clear(job); return inT((ctx) => release().release(ctx, job.card.id, { reason: 'the client takes what comes' })); };
    const stepsOf = async (id: string) => (await inT((ctx) => release().operationsOf(ctx, id))).map((o) => [o.operation, o.plannedIn, o.allowance, o.plannedOut]);
    const statusOf = async (id: string) => (await inT((ctx) => cards().get(ctx, id))).status;

    test('the ladder: release, unrelease, MR cancelled, card cancelled, revoked, a new MR, released again gives the same steps', async () => {
      await allProcessInks();
      const job = await jobReady();
      await released(job);
      const firstSteps = await stepsOf(job.card.id);
      // Going back past a stage is refused, in words
      expect(await refusal(inT((ctx) => mrs().cancel(ctx, job.mr.id, 'wrong job entirely')))).toMatch(/can't be cancelled: .+ is released on it \(unrelease it first\)/);
      const line = (await inT((ctx) => mrs().get(ctx, job.mr.id))).lines[0];
      expect(await refusal(inT(async (ctx) => mrs().sendBack(ctx, await who('admin'), job.mr.id, { lineIds: [line.id], reason: 'needs another look' })))).toMatch(/can't be sent back: .+unrelease it first/);
      expect(await refusal(inT(async (ctx) => mrs().changeDecisions(ctx, await who('admin'), job.mr.id, [{ lineId: line.id, decision: 'rejected' as never }])))).toMatch(/can't be changed: .+unrelease it first/);
      expect(await refusal(inT((ctx) => mrs().close(ctx, job.mr.id, 'nothing more to buy')))).toMatch(/can't be closed: .+unrelease it first/);
      expect((await inT((ctx) => mrs().get(ctx, job.mr.id))).status).toBe('approved');
      expect(await refusal(inT((ctx) => cards().cancel(ctx, job.card.id, 'client cancelled')))).toBeTruthy();
      expect(await statusOf(job.card.id)).toBe('released');
      // One stage back at a time
      await inT((ctx) => release().unrelease(ctx, job.card.id, { reason: 'going back' }));
      expect([await statusOf(job.card.id), await stepsOf(job.card.id)]).toEqual(['open', []]);
      await inT((ctx) => mrs().cancel(ctx, job.mr.id, 'wrong job entirely'));
      await inT((ctx) => cards().cancel(ctx, job.card.id, 'client cancelled'));
      expect(await statusOf(job.card.id)).toBe('cancelled');
      // And forward again
      await inT((ctx) => cards().revoke(ctx, job.card.id, 'client came back'));
      const again = await raiseMr(job.card.id);
      await approveAll(again.mr.id);
      await inT((ctx) => release().release(ctx, job.card.id, { reason: 'the client takes what comes' }));
      expect(await stepsOf(job.card.id)).toEqual(firstSteps);
      expect((await owner.query('select count(*)::int as n, count(unreleased_at)::int as ended from job_card_releases where card_id = $1', [job.card.id])).rows[0]).toEqual({ n: 2, ended: 1 });
    });

    test('cancelled while released: its steps go and its release ends with the reason', async () => {
      await allProcessInks();
      const job = await jobReady();
      await released(job);
      // A card with no open MR may be cancelled from released
      await owner.query(`update documents set status = 'fulfilled' where id = $1`, [job.mr.id]);
      await inT((ctx) => cards().cancel(ctx, job.card.id, 'client cancelled the job'));
      expect(await stepsOf(job.card.id)).toEqual([]);
      const [row] = (await owner.query('select unrelease_reason, unreleased_at from job_card_releases where card_id = $1', [job.card.id])).rows;
      expect(row.unrelease_reason).toBe('client cancelled the job');
      expect(row.unreleased_at).not.toBeNull();
    });

    test('an order increase on a released job grows its steps, its frozen waste kept; undone, every figure comes back', async () => {
      await allProcessInks();
      const job = await jobReady();
      await released(job);
      const before = await stepsOf(job.card.id);
      expect(before.map((s) => s[0])).toEqual(['sheeting', 'printing', 'packing']);
      await inT((ctx) => flow().updateQuantity(ctx, job.o.sob.id, { quantity: 12000, reason: 'client increased the order' }));
      const grown = await inT(async (ctx) => cards().orderIncrease(ctx, await who('admin'), job.card.id));
      expect(grown.extraSheets).toBe(500);
      const after = await stepsOf(job.card.id);
      // 500 more sheets (paper cut 2: 250 paper sheets), the allowance as frozen
      expect(after[0]).toEqual(['sheeting', Number(before[0][1]) + 250, before[0][2], Number(before[0][3]) + 500]);
      expect(after[1]).toEqual(['printing', Number(before[1][1]) + 500, before[1][2], Number(before[1][3]) + 500]);
      // 500 sheets × 4 UPS
      expect(after[2]).toEqual(['packing', Number(before[2][1]) + 2000, before[2][2], Number(before[2][3]) + 2000]);
      await inT((ctx) => mrs().cancel(ctx, (grown.mr as { id: string }).id, 'client changed their mind'));
      expect(await stepsOf(job.card.id)).toEqual(before);
    });

    test('two clicks at once: one release, one refused; two unreleases: one', async () => {
      await allProcessInks();
      const job = await jobReady();
      await clear(job);
      const go = () => inT((ctx) => release().release(ctx, job.card.id, { reason: 'the client takes what comes' }));
      const both = await Promise.allSettled([go(), go()]);
      expect(both.map((r) => r.status).sort()).toEqual(['fulfilled', 'rejected']);
      expect((await owner.query('select count(*)::int as n from job_card_releases where card_id = $1', [job.card.id])).rows[0].n).toBe(1);
      expect(await stepsOf(job.card.id)).toHaveLength(3);
      const back = () => inT((ctx) => release().unrelease(ctx, job.card.id, { reason: 'going back' }));
      const twice = await Promise.allSettled([back(), back()]);
      expect(twice.map((r) => r.status).sort()).toEqual(['fulfilled', 'rejected']);
      expect(await statusOf(job.card.id)).toBe('open');
    });

    test('material issued: no unrelease until it is returned; a released job stays frozen', async () => {
      await allProcessInks();
      const job = await jobReady();
      await released(job);
      const paperLine = (await inT((ctx) => mrs().get(ctx, job.mr.id))).lines.find((l: { itemId: string }) => l.itemId === t.paper) as { id: string };
      await owner.query('update mr_lines set issued_qty = 10 where id = $1', [paperLine.id]);
      expect(await refusal(inT((ctx) => release().unrelease(ctx, job.card.id, { reason: 'going back' })))).toMatch(/has material issued \(.+\): return it first/);
      expect(await statusOf(job.card.id)).toBe('released');
      expect(await refusal(inT((ctx) => cards().update(ctx, job.card.id, { wastage: 500 })))).toMatch(/unrelease it first/);
      expect(await refusal(inT((ctx) => sheets().reopen(ctx, job.sheet.id, 'change the plan')))).toMatch(/Can't reopen/);
      expect(await refusal(raiseMr(job.card.id))).toMatch(/an MR is raised only on an open Job Card/);
    });

    test('everything issued and the MR fulfilled: the card is not cancelled until the material is back', async () => {
      await allProcessInks();
      const job = await jobReady();
      await released(job);
      for (const l of (await inT((ctx) => mrs().get(ctx, job.mr.id))).lines) {
        await inT(async (ctx) => mrs().issue(ctx, { mrId: job.mr.id, lineId: l.id, storageLocationId: t.store, quantity: l.stillToIssue }, await who('admin')));
      }
      expect((await inT((ctx) => mrs().get(ctx, job.mr.id))).status).toBe('fulfilled');
      expect(await refusal(inT((ctx) => cards().cancel(ctx, job.card.id, 'client cancelled the job')))).toMatch(/has material issued \(.+\): return it first/);
      expect(await statusOf(job.card.id)).toBe('released');
    });

    const slipOf = async (mrId: string) => {
      const issues = app.get(MaterialIssueService);
      const line = (await inT((ctx) => mrs().get(ctx, mrId))).lines.find((l: { itemId: string }) => l.itemId === t.paper) as { id: string; stillToIssue: number };
      const actor = await who('admin');
      const made = await inT((ctx) => issues.create(ctx, { mrId, issuedTo: actor.userId, lines: [{ mrLineId: line.id, quantity: 100 }] }, actor));
      const issued = await inT((ctx) => issues.issue(ctx, made.id, actor));
      return { issues, actor, id: made.id, lineId: issued.lines[0].id, mrLineId: line.id };
    };
    const issuedOn = async (mrId: string, lineId: string) => (await inT((ctx) => mrs().get(ctx, mrId))).lines.find((l: { id: string }) => l.id === lineId)?.issuedQty;

    test('a return cancelled after the job went back: refused, nothing goes out to an open job', async () => {
      await allProcessInks();
      const job = await jobReady();
      await released(job);
      const s = await slipOf(job.mr.id);
      await inT((ctx) => s.issues.recordReturn(ctx, s.id, { lines: [{ lineId: s.lineId, quantity: 100, reason: 'not needed after all' }] }, s.actor));
      await inT((ctx) => release().unrelease(ctx, job.card.id, { reason: 'going back' }));
      expect(await refusal(inT((ctx) => s.issues.cancelReturn(ctx, s.id, 1, 'wrong return', s.actor)))).toMatch(/material goes to a released job/);
      expect(await issuedOn(job.mr.id, s.mrLineId)).toBe(0);
    });

    test('a return cancelled after its MR was cancelled: refused, the cancelled MR shows nothing issued', async () => {
      await allProcessInks();
      const job = await jobReady();
      await released(job);
      const s = await slipOf(job.mr.id);
      await inT((ctx) => s.issues.recordReturn(ctx, s.id, { lines: [{ lineId: s.lineId, quantity: 100, reason: 'not needed after all' }] }, s.actor));
      await inT((ctx) => release().unrelease(ctx, job.card.id, { reason: 'going back' }));
      await inT((ctx) => mrs().cancel(ctx, job.mr.id, 'wrong job entirely'));
      expect(await refusal(inT((ctx) => s.issues.cancelReturn(ctx, s.id, 1, 'wrong return', s.actor)))).toMatch(/is cancelled/);
      expect(await issuedOn(job.mr.id, s.mrLineId)).toBe(0);
    });

    test('material returned: the card can then be cancelled; in production it says so, not "return it first"', async () => {
      await allProcessInks();
      const job = await jobReady();
      await released(job);
      const s = await slipOf(job.mr.id);
      await setStatus(job.card.id, 'in_production');
      expect(await refusal(inT((ctx) => cards().cancel(ctx, job.card.id, 'client cancelled the job')))).toMatch(/in production/);
      await setStatus(job.card.id, 'released');
      await inT((ctx) => s.issues.recordReturn(ctx, s.id, { lines: [{ lineId: s.lineId, quantity: 100, reason: 'job stopped by client' }] }, s.actor));
      await inT((ctx) => release().unrelease(ctx, job.card.id, { reason: 'going back' }));
      await inT((ctx) => mrs().cancel(ctx, job.mr.id, 'wrong job entirely'));
      await inT((ctx) => cards().cancel(ctx, job.card.id, 'client cancelled the job'));
      expect(await statusOf(job.card.id)).toBe('cancelled');
    });

    test('an item only on a supplementary MR, issued: no unrelease until it is returned', async () => {
      await allProcessInks();
      const job = await jobReady();
      await released(job);
      const foil = await inT((ctx) => app.get(ItemsService).create(ctx, { itemType: 'other', name: 'Spare foil roll', stockUom: 'Kg' }));
      await stock(foil.id, 10);
      const extra = await mr({ mrType: 'supplementary', purposeCategory: 'wastage', purpose: 'press waste', jobDocId: job.card.id, lines: [{ itemId: foil.id, quantity: 2 }] });
      await approveAll(extra.id);
      const [line] = (await inT((ctx) => mrs().get(ctx, extra.id))).lines;
      await inT(async (ctx) => mrs().issue(ctx, { mrId: extra.id, lineId: line.id, storageLocationId: t.store, quantity: 2 }, await who('admin')));
      expect(await refusal(inT((ctx) => release().unrelease(ctx, job.card.id, { reason: 'going back' })))).toBe(`${job.card.number} has material issued (Spare foil roll): return it first`);
      expect(await statusOf(job.card.id)).toBe('released');
    });

    test('after release: its artwork can\'t be cancelled; a plate remade leaves the job released, its steps as they were', async () => {
      await allProcessInks();
      const job = await jobReady();
      await released(job);
      const steps = await stepsOf(job.card.id);
      expect(await refusal(inT((ctx) => app.get(ArtworkService).cancel(ctx, job.o.aw, 'design changed')))).toBeTruthy();
      expect((await owner.query('select status from documents where id = $1', [job.o.aw])).rows[0].status).toBe('approved');
      await inT((ctx) => app.get(ProcessStepsService).makeFromSheet(ctx, { jobSheetId: job.sheet.id, kind: 'printing_plate' }));
      expect(await statusOf(job.card.id)).toBe('released');
      expect(await stepsOf(job.card.id)).toEqual(steps);
    });

    test('rights go by plant: a Vapi planner can\'t see or release an Ahmedabad job; each step is in the job\'s history', async () => {
      await allProcessInks();
      const job = await jobReady();
      await clear(job);
      const vapi = await owner.query(`insert into roles (tenant_id, name, permissions) values ($1, 'Vapi planner', $2) returning id`, [t.tenantId, ['jobcardgenerate_read', 'jobcardgenerate_update']]);
      const hash = await bcrypt.hash('pw', 4);
      const [{ id: vid }] = (await owner.query(`insert into users (tenant_id, user_name, name, password_hash) values ($1, 'vapi', 'vapi', $2) returning id`, [t.tenantId, hash])).rows;
      await db.inContext({ tenantId: t.tenantId }, (ctx) => app.get(AccessService).assignRole(ctx, { userId: vid, roleId: vapi.rows[0].id, plantId: t.vapi }));
      const token = (await http().post('/admin/auth/login').send({ userName: 'vapi', password: 'pw', company: 'parth' })).body.accessToken;
      const url = `/compat/admin/job-card-generate/${legacyId(job.card.id)}`;
      expect((await http().get(`${url}/ready-check`).set({ Authorization: `Bearer ${token}` })).status).toBeGreaterThanOrEqual(403);
      expect((await http().post(`${url}/release`).set({ Authorization: `Bearer ${token}` }).send({ reason: 'not my plant' })).status).toBeGreaterThanOrEqual(403);
      expect(await statusOf(job.card.id)).toBe('open');
      await inT((ctx) => release().release(ctx, job.card.id, { reason: 'the client takes what comes' }));
      await inT((ctx) => release().unrelease(ctx, job.card.id, { reason: 'going back' }));
      const history = (await owner.query(`select reason from change_log where doc_id = $1 and action = 'transition' order by seq`, [job.card.id])).rows.map((r: { reason: string }) => r.reason);
      expect(history.slice(-2)).toEqual(['the client takes what comes', 'going back']);
    });
  });

  test('a job with no routing, or a step with no machine, stays open and says which', async () => {
    const { card } = await cardFor(await order());
    const first = await check(card.id);
    expect(first.blocks.join()).toMatch(/has no active routing at this plant/);
  });

  test('on the screens: the check for a Job Card reader, release and unrelease for who may change it', async () => {
    await allProcessInks();
    const job = await jobReady();
    await clear(job);
    const url = `/compat/admin/job-card-generate/${legacyId(job.card.id)}`;
    expect((await http().get(`${url}/ready-check`).set(as('store'))).status).toBe(403);
    expect((await http().post(`${url}/release`).set(as('store')).send({})).status).toBe(403);
    const ready = await http().get(`${url}/ready-check`).set(as('planner'));
    expect([ready.status, ready.body.data.blocks]).toEqual([200, []]);
    expect(ready.body.data.operations.map((o: { label: string }) => o.label)).toEqual(['Sheeting', 'Printing', 'Packing']);
    expect(ready.body.data.operations[1].machineName).toBe('Heidelberg CD 102');
    const done = await http().post(`${url}/release`).set(as('planner')).send({ reason: 'the client takes what comes' });
    expect([done.status, done.body.data.map((o: { machineName: string }) => o.machineName)]).toEqual([200, ['Cutter', 'Heidelberg CD 102', 'Packing bench']]);
    expect((await http().get(`${url}/operations`).set(as('planner'))).body.data).toHaveLength(3);
    expect((await http().post(`${url}/unrelease`).set(as('planner')).send({ reason: 'moved to next week' })).status).toBe(200);
    expect((await http().get(`${url}/ready-check`).set(as('planner'))).body.data.status).toBe('open');
  });

  describe('the schedule of a released job (M1d)', () => {
    const schedule = () => app.get(JobScheduleService);
    const releasedJob = async () => {
      await allProcessInks();
      const job = await jobReady();
      await clear(job);
      await inT((ctx) => release().release(ctx, job.card.id, { reason: 'the client takes what comes' }));
      return job;
    };
    const steps = (id: string) => inT((ctx) => release().operationsOf(ctx, id));
    const stepOf = async (id: string, operation: string) => (await steps(id)).find((o) => o.operation === operation) as Awaited<ReturnType<typeof steps>>[number];
    const change = (cardId: string, stepId: string, input: StepChange) => inT((ctx) => schedule().changeStep(ctx, cardId, stepId, input));
    const dayAfter = (n: number) => new Date(new Date(`${localToday('Asia/Kolkata')}T00:00:00Z`).getTime() + n * 864e5).toISOString().slice(0, 10);
    const press = (over: Record<string, unknown> = {}) => inT((ctx) => app.get(MachinesService).create(ctx, { name: 'Komori 2', machineType: 'Printing', operationKinds: ['printing'], maxColours: 6, speedPerHour: 4000, makeReadyMinutes: 60, ...over } as never));
    const shift = async (name: string, plantId = t.ahd) => inT(async (ctx) => app.get(ShiftsService).create(ctx, await who('admin'), { plantId, name, startsAt: '06:00', endsAt: '14:00' } as never));
    const board = (from = dayAfter(0), to = dayAfter(6)) => inT((ctx) => schedule().board(ctx, { plantId: t.ahd, from, to }));

    test('a step planned on a day and shift goes on the board; a machine over its hours is said, not refused', async () => {
      const job = await releasedJob();
      const printing = await stepOf(job.card.id, 'printing');
      const first = await board();
      expect(first.unscheduled.map((s) => s.operation)).toEqual(['sheeting', 'printing', 'packing']);
      // The steps of each order say whose they are; the sheet's are the whole job's
      expect(first.unscheduled.map((s) => s.sobNumber)).toEqual([null, null, job.o.sob.number]);
      expect((await stepOf(job.card.id, 'packing')).sobNumber).toBe(job.o.sob.number);
      expect(first.machines.flatMap((m) => m.days.flatMap((d) => d.steps))).toEqual([]);
      const morning = await shift('Morning');
      await change(job.card.id, printing.id, { plannedDay: dayAfter(2), plannedShiftId: morning.id });
      await owner.query('update machines set capacity_hours_per_day = 1 where id = $1', [t.machine]);
      const after = await board();
      expect(after.unscheduled.map((s) => s.operation)).toEqual(['sheeting', 'packing']);
      const heidelberg = after.machines.find((m) => m.id === t.machine) as (typeof after.machines)[number];
      const planned = heidelberg.days[2];
      const minutes = Math.round(Number(printing.setupMinutes) + Number(printing.runMinutes));
      expect([planned.day, planned.steps.map((s) => [s.job, s.operation, s.shift]), planned.minutes, heidelberg.capacityMinutes, planned.over]).toEqual([dayAfter(2), [[job.card.number, 'printing', 'Morning']], minutes, 60, false]);
      expect(heidelberg.days[1]).toMatchObject({ minutes: 0, over: false, steps: [] });
      // A second step on that machine that day: over its hours, said and not refused
      const packing = await stepOf(job.card.id, 'packing');
      await owner.query('update job_card_operations set machine_id = $2, setup_minutes = 0, run_minutes = 40 where id = $1', [packing.id, t.machine]);
      await change(job.card.id, packing.id, { plannedDay: dayAfter(2) });
      const crowded = (await board()).machines.find((m) => m.id === t.machine)?.days[2];
      expect([crowded?.minutes, crowded?.over]).toEqual([minutes + 40, true]);
      const audit = (await owner.query(`select changes from change_log where doc_id = $1 and action = 'update' order by seq desc limit 1`, [job.card.id])).rows[0];
      expect(JSON.stringify(audit.changes)).toContain(dayAfter(2));
    });

    test('a machine change needs a reason, keeps the baseline, takes the new machine\'s time; its quantities stay', async () => {
      const job = await releasedJob();
      const before = await stepOf(job.card.id, 'printing');
      const komori = await press();
      expect(await refusal(change(job.card.id, before.id, { machineId: komori.id }))).toMatch(/say why the machine changes/);
      await change(job.card.id, before.id, { machineId: komori.id, reason: 'Heidelberg breakdown' });
      const after = await stepOf(job.card.id, 'printing');
      expect([after.machineId, after.machineName, after.baselineMachineId]).toEqual([komori.id, 'Komori 2', t.machine]);
      expect([after.plannedIn, after.allowance, after.plannedOut]).toEqual([before.plannedIn, before.allowance, before.plannedOut]);
      expect([after.setupMinutes, after.runMinutes]).toEqual([60, Math.round((before.plannedIn / 4000) * 60 * 100) / 100]);
      const history = (await owner.query(`select reason from change_log where doc_id = $1 and reason = 'Heidelberg breakdown'`, [job.card.id])).rows;
      expect(history).toHaveLength(1);
    });

    test('refused: a machine of the wrong kind, inactive, at another plant, of too few colours, or outside for a step that stays in', async () => {
      const job = await releasedJob();
      const printing = await stepOf(job.card.id, 'printing');
      const moved = (machineId: string) => refusal(change(job.card.id, printing.id, { machineId, reason: 'try another press' }));
      const bench = (await steps(job.card.id)).find((o) => o.operation === 'packing')?.machineId as string;
      expect(await moved(bench)).toMatch(/Packing bench does not run printing/);
      expect(await moved((await press({ name: 'Mono', maxColours: 2 })).id)).toMatch(/Mono prints 2 colours at once, this pass has \d/);
      const old = await press({ name: 'Old press' });
      await owner.query('update machines set status = 0 where id = $1', [old.id]);
      expect(await moved(old.id)).toMatch(/Old press is inactive/);
      const vapi = await inT((ctx) => app.get(MachinesService).create(ctx, { plantId: t.vapi, name: 'Vapi press', machineType: 'Printing', operationKinds: ['printing'] } as never));
      expect(await moved(vapi.id)).toMatch(/that machine is not at this plant/);
      const outside = await press({ name: 'Outside press' });
      const worker = await inT((ctx) => app.get(SuppliersService).create(ctx, { name: 'Sabka Printers', gstin: gstin('24AABCS5678C1Z') }));
      await owner.query('update machines set outside = true, supplier_id = $2 where id = $1', [outside.id, worker.id]);
      expect(await moved(outside.id)).toMatch(/this step does not run outside/);
      await expect(moved('not-a-machine')).resolves.toMatch(/that machine is not at this plant/);
      expect(await refusal(change(job.card.id, printing.id, { machineId: null, reason: 'no machine at all' }))).toMatch(/which machine runs it/);
      expect((await stepOf(job.card.id, 'printing')).machineId).toBe(t.machine);
    });

    test('the day: not gone by, a real date; a shift needs a day and its plant; clearing the day clears the shift', async () => {
      const job = await releasedJob();
      const { id } = await stepOf(job.card.id, 'printing');
      expect(await refusal(change(job.card.id, id, { plannedDay: dayAfter(-1) }))).toMatch(/has passed/);
      for (const bad of ['2026-13-45', 'tomorrow', '2026-02-30', 5 as never]) expect(await refusal(change(job.card.id, id, { plannedDay: bad }))).toMatch(/the day is a date/);
      await change(job.card.id, id, { plannedDay: dayAfter(0) });
      const morning = await shift('Morning');
      expect(await refusal(change(job.card.id, id, { plannedShiftId: (await shift('Vapi night', t.vapi)).id }))).toMatch(/that shift is not at this plant/);
      expect(await refusal(change(job.card.id, id, { plannedShiftId: 'junk' }))).toMatch(/that shift is not at this plant/);
      await change(job.card.id, id, { plannedShiftId: morning.id });
      expect((await stepOf(job.card.id, 'printing')).plannedShiftId).toBe(morning.id);
      await change(job.card.id, id, { plannedDay: null });
      const cleared = await stepOf(job.card.id, 'printing');
      expect([cleared.plannedDay, cleared.plannedShiftId]).toEqual([null, null]);
      expect(await refusal(change(job.card.id, id, { plannedShiftId: morning.id }))).toMatch(/choose the day first/);
    });

    test('a day gone by shows as late and can be moved on; a day before the step it waits for is said, not refused', async () => {
      const job = await releasedJob();
      const [sheeting, printing] = await steps(job.card.id);
      const { warnings } = await inT(async (ctx) => {
        await schedule().changeStep(ctx, job.card.id, sheeting.id, { plannedDay: dayAfter(3) });
        return schedule().changeStep(ctx, job.card.id, printing.id, { plannedDay: dayAfter(1) });
      });
      expect(warnings).toEqual([`Printing is planned on ${dayAfter(1)}, before Sheeting on ${dayAfter(3)}`]);
      await owner.query('update job_card_operations set planned_day = $2 where id = $1', [printing.id, dayAfter(-2)]);
      expect((await board()).late.map((s) => s.operation)).toEqual(['printing']);
      // A later change of its machine leaves the old day alone; the day itself moves on
      const komori = await press();
      await change(job.card.id, printing.id, { machineId: komori.id, reason: 'Heidelberg breakdown' });
      await change(job.card.id, printing.id, { plannedDay: dayAfter(4) });
      expect((await board()).late).toEqual([]);
    });

    test('the order: every step once, nothing against the job; the same order twice changes nothing; quantities stay', async () => {
      const job = await releasedJob();
      const all = await steps(job.card.id);
      const ids = all.map((s) => s.id);
      const order = (o: string[]) => refusal(inT((ctx) => schedule().reorder(ctx, job.card.id, o)));
      expect(await order(ids.slice(1))).toMatch(/every step of the job, once/);
      expect(await order([ids[0], ids[0], ids[1]])).toMatch(/every step of the job, once/);
      expect(await order('junk' as never)).toMatch(/every step of the job, once/);
      expect(await order([ids[1], ids[0], ids[2]])).toMatch(/Printing .*can't run before Sheeting/);
      expect(await order([ids[2], ids[1], ids[0]])).toMatch(/can't run before/);
      const audited = async () => (await owner.query(`select count(*)::int as n from change_log where doc_id = $1 and action = 'update'`, [job.card.id])).rows[0].n;
      const was = await audited();
      expect(await order(ids)).toBeNull();
      expect(await audited()).toBe(was);
      expect(await steps(job.card.id)).toEqual(all);
    });

    test('a step started is left alone', async () => {
      const job = await releasedJob();
      const printing = await stepOf(job.card.id, 'printing');
      await owner.query(`update job_card_operations set status = 'in_progress' where id = $1`, [printing.id]);
      expect(await refusal(change(job.card.id, printing.id, { plannedDay: dayAfter(1) }))).toMatch(/has started/);
      expect(await refusal(change(job.card.id, printing.id, { machineId: (await press()).id, reason: 'Heidelberg breakdown' }))).toMatch(/has started/);
    });

    test('forward and back: an open job can\'t be planned; unrelease drops the plan; released again starts clean; a cancelled job leaves the board', async () => {
      await allProcessInks();
      const job = await jobReady();
      await clear(job);
      expect(await refusal(inT((ctx) => schedule().reorder(ctx, job.card.id, [])))).toMatch(/only a released job's steps are planned/);
      const go = () => inT((ctx) => release().release(ctx, job.card.id, { reason: 'the client takes what comes' }));
      await go();
      const printing = await stepOf(job.card.id, 'printing');
      await change(job.card.id, printing.id, { plannedDay: dayAfter(1), machineId: (await press()).id, reason: 'Heidelberg breakdown' });
      await inT((ctx) => release().unrelease(ctx, job.card.id, { reason: 'going back' }));
      expect(await refusal(change(job.card.id, printing.id, { plannedDay: dayAfter(2) }))).toMatch(/only a released job's steps are planned/);
      expect((await board()).unscheduled).toEqual([]);
      await go();
      const fresh = await stepOf(job.card.id, 'printing');
      expect([fresh.plannedDay, fresh.machineId]).toEqual([null, t.machine]);
      await owner.query(`update documents set status = 'fulfilled' where id = $1`, [job.mr.id]);
      await inT((ctx) => cards().cancel(ctx, job.card.id, 'client cancelled the job'));
      const after = await board();
      expect([after.unscheduled, after.machines.flatMap((m) => m.days.flatMap((d) => d.steps))]).toEqual([[], []]);
    });

    test('an order increase keeps the plan and grows the time; undone, the time comes back', async () => {
      const job = await releasedJob();
      const before = await stepOf(job.card.id, 'printing');
      await change(job.card.id, before.id, { plannedDay: dayAfter(1) });
      await inT((ctx) => flow().updateQuantity(ctx, job.o.sob.id, { quantity: 12000, reason: 'client increased the order' }));
      const grown = await inT(async (ctx) => cards().orderIncrease(ctx, await who('admin'), job.card.id));
      const after = await stepOf(job.card.id, 'printing');
      expect(after.plannedDay).toBe(dayAfter(1));
      expect(after.runMinutes).toBeCloseTo(((before.plannedIn + 500) / 8000) * 60, 1);
      await inT((ctx) => mrs().cancel(ctx, (grown.mr as { id: string }).id, 'client changed their mind'));
      const back = await stepOf(job.card.id, 'printing');
      expect([back.plannedIn, back.runMinutes, back.plannedDay]).toEqual([before.plannedIn, before.runMinutes, dayAfter(1)]);
    });

    test('two people at the same moment: both days land in turn, one order, nothing lost', async () => {
      const job = await releasedJob();
      const [sheeting, printing] = await steps(job.card.id);
      await Promise.all([change(job.card.id, sheeting.id, { plannedDay: dayAfter(1) }), change(job.card.id, printing.id, { plannedDay: dayAfter(2) })]);
      expect((await steps(job.card.id)).map((s) => s.plannedDay)).toEqual([dayAfter(1), dayAfter(2), null]);
      const twice = await Promise.all([change(job.card.id, sheeting.id, { plannedDay: dayAfter(3) }), change(job.card.id, sheeting.id, { plannedDay: dayAfter(3) })]);
      expect(twice).toHaveLength(2);
      expect((await owner.query(`select count(*)::int as n from change_log where doc_id = $1 and action = 'update' and changes::text like $2`, [job.card.id, `%${dayAfter(3)}%`])).rows[0].n).toBe(1);
    });

    test('on the screens and the API: by right and plant; another job\'s step is refused; the board by plant', async () => {
      const job = await releasedJob();
      const other = await inT(async () => (await cardFor(await order())).card);
      const url = `/compat/admin/job-card-generate/${legacyId(job.card.id)}`;
      const list = (await http().get(`${url}/operations`).set(as('planner'))).body.data as { _id: string; operation: string }[];
      const printing = list.find((o) => o.operation === 'printing') as { _id: string };
      const body = { plannedDay: dayAfter(1) };
      expect((await http().patch(`${url}/operations/${printing._id}`).set(as('store')).send(body)).status).toBe(403);
      const done = await http().patch(`${url}/operations/${printing._id}`).set(as('planner')).send(body);
      expect([done.status, done.body.data.steps.find((o: { _id: string }) => o._id === printing._id).plannedDay]).toEqual([200, dayAfter(1)]);
      // A step is reached only through its own job
      await setStatus(other.id, 'released');
      expect((await http().patch(`/compat/admin/job-card-generate/${legacyId(other.id)}/operations/${printing._id}`).set(as('planner')).send({ plannedDay: dayAfter(5) })).status).toBe(404);
      const order2 = await http().post(`${url}/operations/order`).set(as('planner')).send({ order: list.map((o) => o._id) });
      expect(order2.status).toBe(200);
      expect((await http().post(`${url}/operations/order`).set(as('planner')).send({ order: [...list].reverse().map((o) => o._id) })).status).toBe(400);
      const compat = await http().get('/compat/admin/job-schedule').query({ from: dayAfter(0), to: dayAfter(6) }).set(as('planner'));
      expect([compat.status, compat.body.data.unscheduled.map((s: { operation: string }) => s.operation)]).toEqual([200, ['sheeting', 'packing']]);
      const options = await http().get(`${url}/plan-options`).set(as('planner'));
      expect(options.body.data.machines.map((m: { name: string }) => m.name)).toContain('Heidelberg CD 102');
      expect(options.body.data.warnings).toEqual([]);
      expect((await http().get('/compat/admin/job-schedule').query({ from: 'x', to: dayAfter(6) }).set(as('planner'))).status).toBe(400);
      expect((await http().get('/compat/admin/job-schedule').query({ from: dayAfter(0), to: dayAfter(6) }).set(as('store'))).status).toBe(403);
      // The platform's own routes
      const platform = await http().get('/admin/job-schedule').query({ plantId: t.ahd, from: dayAfter(0), to: dayAfter(6) }).set(as('planner'));
      expect(platform.status).toBe(200);
      expect((await http().get('/admin/job-schedule').query({ plantId: t.vapi, from: dayAfter(0), to: dayAfter(6) }).set(as('planner'))).status).toBe(403);
      expect((await http().get('/admin/job-schedule').query({ plantId: 'junk', from: dayAfter(0), to: dayAfter(6) }).set(as('planner'))).status).toBe(404);
      expect((await http().get('/admin/job-schedule').query({ plantId: t.ahd, from: dayAfter(0), to: dayAfter(90) }).set(as('planner'))).status).toBe(422);
    });
  });

  describe('what the floor does to a released job (attacks 2026-11-05)', () => {
    const schedule = () => app.get(JobScheduleService);
    const releasedJob = async () => {
      await allProcessInks();
      const job = await jobReady();
      await clear(job);
      await inT((ctx) => release().release(ctx, job.card.id, { reason: 'the client takes what comes' }));
      return job;
    };
    const steps = (id: string) => inT((ctx) => release().operationsOf(ctx, id));
    const warnings = (id: string) => inT((ctx) => schedule().warningsOf(ctx, id));
    const dayAfter = (n: number) => new Date(new Date(`${localToday('Asia/Kolkata')}T00:00:00Z`).getTime() + n * 864e5).toISOString().slice(0, 10);
    const statusOf = async (id: string) => (await owner.query('select status from documents where id = $1', [id])).rows[0].status;
    const paperOf = async (cardId: string) => (await inT((ctx) => cards().materials(ctx, cardId))).materials.find((m) => m.itemId === t.paper) as { needed: number; reserved: number; issued: number; short: number };
    const paperLine = async (mrId: string) => (await inT((ctx) => mrs().get(ctx, mrId))).lines.find((l: { itemId: string }) => l.itemId === t.paper) as { id: string };
    const issue = (mrId: string, lineId: string, quantity: number) => inT(async (ctx) => {
      const slips = app.get(MaterialIssueService);
      const slip = await slips.create(ctx, { mrId, issuedTo: t.users.admin.id, lines: [{ mrLineId: lineId, quantity }] } as never);
      return slips.issue(ctx, slip.id);
    });

    test('its stock is firm: a newer, more urgent job can\'t take it; that job reads short and stays open; off the floor, the dates decide again', async () => {
      await allProcessInks();
      const a = await jobReady();
      await plateDone(a.sheet.id);
      const { needed } = await paperOf(a.card.id);
      await stock(t.paper, needed);
      for (const k of ['c', 'm', 'y', 'k', 'pantone'] as const) await stock(t.inks[k], 10);
      await approveAll(a.mr.id);
      await inT((ctx) => release().release(ctx, a.card.id, { reason: 'the client takes what comes' }));
      expect((await paperOf(a.card.id)).reserved).toBe(needed);
      const { card: urgent } = await cardFor(await order());
      const b = await inT(async (ctx) => cards().raiseMr(ctx, await who('admin'), urgent.id, { requiredBy: dayAfter(1) } as never));
      await approveAll(b.mr.id);
      expect((await paperOf(a.card.id)).reserved).toBe(needed);
      expect((await paperOf(urgent.id)).reserved).toBe(0);
      expect((await inT((ctx) => release().readyCheck(ctx, urgent.id))).blocks.join()).toMatch(/Paper reserved: .+ short/);
      await inT((ctx) => release().unrelease(ctx, a.card.id, { reason: 'going back' }));
      expect((await paperOf(urgent.id)).reserved).toBe(needed);
      expect((await paperOf(a.card.id)).reserved).toBe(0);
    });

    test('material goes to a released job: refused before, taken after', async () => {
      await allProcessInks();
      const job = await jobReady();
      await clear(job);
      const line = await paperLine(job.mr.id);
      expect(await refusal(issue(job.mr.id, line.id, 10))).toMatch(/can't be issued: .+ is open, material goes to a released job/);
      expect((await paperOf(job.card.id)).issued).toBe(0);
      await inT((ctx) => release().release(ctx, job.card.id, { reason: 'the client takes what comes' }));
      await issue(job.mr.id, line.id, 10);
      expect((await paperOf(job.card.id)).issued).toBe(10);
    });

    test('an issue and an unrelease at the same moment: never an open job holding issued material', async () => {
      const job = await releasedJob();
      const line = await paperLine(job.mr.id);
      const both = await Promise.allSettled([issue(job.mr.id, line.id, 10), inT((ctx) => release().unrelease(ctx, job.card.id, { reason: 'going back' }))]);
      expect(both.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
      const status = await statusOf(job.card.id);
      expect([status, (await paperOf(job.card.id)).issued]).toEqual(status === 'open' ? ['open', 0] : ['released', 10]);
    });

    test('dispatch counts what was made: nothing on an open or released job; its pieces once produced', async () => {
      const figures = (id: string) => inT((ctx) => app.get(DispatchService).figures(ctx, [id]));
      const open = await order();
      await cardFor(open);
      const job = await releasedJob();
      expect((await figures(open.order.id)).produced(open.order.id, null)).toBe(0);
      expect((await figures(job.o.order.id)).produced(job.o.order.id, null)).toBe(0);
      await setStatus(job.card.id, 'produced');
      expect((await figures(job.o.order.id)).produced(job.o.order.id, null)).toBe(10000);
    });

    test('an order isn\'t closed under a job on the floor; off the floor it may be', async () => {
      const job = await releasedJob();
      const close = () => inT((ctx) => app.get(OrdersService).close(ctx, job.o.order.id, 'closing it short'));
      expect(await refusal(close())).toMatch(/Can't close this order: .+ \(released\) is on the floor/);
      expect(await statusOf(job.o.order.id)).toBe('complete');
      await inT((ctx) => release().unrelease(ctx, job.card.id, { reason: 'going back' }));
      expect(await refusal(close())).toBeNull();
    });

    test('the order changes under it: said on the job, both ways, until it is dealt with', async () => {
      const job = await releasedJob();
      expect(await warnings(job.card.id)).toEqual([]);
      await inT((ctx) => flow().updateQuantity(ctx, job.o.sob.id, { quantity: 6000, reason: 'client reduced it' }));
      expect(await warnings(job.card.id)).toEqual([expect.stringMatching(/now asks 6,000, this job still makes 10,000: unrelease it/)]);
      await inT((ctx) => flow().updateQuantity(ctx, job.o.sob.id, { quantity: 12000, reason: 'client wants more now' }));
      expect(await warnings(job.card.id)).toEqual([expect.stringMatching(/now asks 12,000, this job was made for 10,000: use the order increase/)]);
      await inT(async (ctx) => cards().orderIncrease(ctx, await who('admin'), job.card.id));
      expect((await warnings(job.card.id)).filter((w) => /now asks/.test(w))).toEqual([]);
    });

    test('paper lost after release, a machine or shift taken out of use: said on the job and the plant\'s list; the shift keeps its name', async () => {
      const job = await releasedJob();
      const [first] = await steps(job.card.id);
      const morning = await inT(async (ctx) => app.get(ShiftsService).create(ctx, await who('admin'), { plantId: t.ahd, name: 'Morning', startsAt: '06:00', endsAt: '14:00' } as never));
      await inT((ctx) => schedule().changeStep(ctx, job.card.id, first.id, { plannedDay: dayAfter(1), plannedShiftId: morning.id }));
      await owner.query('update stock_balances set quantity = 100 where item_id = $1', [t.paper]);
      await owner.query('update shifts set status = 0 where id = $1', [morning.id]);
      await inT((ctx) => app.get(MachinesService).setStatus(ctx, t.machine, 0, 'sold it off'));
      const said = await warnings(job.card.id);
      expect(said).toEqual(expect.arrayContaining([expect.stringMatching(/Art Card.+1,200 Sheets short for this job/), expect.stringMatching(/Printing is on Heidelberg CD 102, which is not in use/), expect.stringMatching(/on the Morning shift, which is not in use/)]));
      expect(await schedule().attention(t.ahd, inT)).toEqual([{ cardId: job.card.id, job: job.card.number, warnings: said }]);
      const [planned] = await steps(job.card.id);
      expect(planned.shiftName).toBe('Morning');
      const board = await inT((ctx) => schedule().board(ctx, { plantId: t.ahd, from: dayAfter(0), to: dayAfter(6) }));
      expect(board.machines.flatMap((m) => m.days.flatMap((d) => d.steps)).map((s) => s.shift)).toEqual(['Morning']);
      expect(board.machines.find((m) => m.id === t.machine)).toMatchObject({ active: false });
    });

    test('a stale screen is refused: a second planner\'s change is never overwritten unseen', async () => {
      const job = await releasedJob();
      const url = `/compat/admin/job-card-generate/${legacyId(job.card.id)}`;
      const list = (await http().get(`${url}/operations`).set(as('planner'))).body.data as { _id: string }[];
      const opened = (await http().get(`${url}/plan-options`).set(as('planner'))).body.data.__v;
      const first = await http().patch(`${url}/operations/${list[0]._id}`).set(as('planner')).send({ plannedDay: dayAfter(1), __v: opened });
      expect(first.status).toBe(200);
      expect(first.body.data.__v).toBeGreaterThan(opened);
      // The second planner still holds the plan as it was when both opened it
      const stale = await http().patch(`${url}/operations/${list[1]._id}`).set(as('planner')).send({ plannedDay: dayAfter(2), __v: opened });
      expect([stale.status, stale.body.errorCode]).toEqual([409, 'ERR_3004']);
      expect((await steps(job.card.id))[1].plannedDay).toBeNull();
      const staleOrder = await http().post(`${url}/operations/order`).set(as('planner')).send({ order: list.map((o) => o._id), __v: opened });
      expect(staleOrder.status).toBe(409);
      // With the latest copy it goes through; a script that sends no version is not checked
      expect((await http().patch(`${url}/operations/${list[1]._id}`).set(as('planner')).send({ plannedDay: dayAfter(2), __v: first.body.data.__v })).status).toBe(200);
      expect((await http().patch(`${url}/operations/${list[1]._id}`).set(as('planner')).send({ plannedDay: dayAfter(3) })).status).toBe(200);
    });

    test('the plan\'s history says who, when and why, in names', async () => {
      const job = await releasedJob();
      const printing = (await steps(job.card.id)).find((o) => o.operation === 'printing') as { id: string };
      const komori = await inT((ctx) => app.get(MachinesService).create(ctx, { name: 'Komori 2', machineType: 'Printing', operationKinds: ['printing'], maxColours: 6 } as never));
      await inT((ctx) => schedule().changeStep(ctx, job.card.id, printing.id, { machineId: komori.id, reason: 'Heidelberg breakdown' }));
      const [last, ...older] = await inT((ctx) => schedule().historyOf(ctx, job.card.id));
      expect(last).toMatchObject({ reason: 'Heidelberg breakdown', by: 'admin' });
      expect(last.changes).toEqual([{ field: 'Step 2 Printing: machine', from: 'Heidelberg CD 102', to: 'Komori 2' }]);
      expect(older.some((h) => h.changes.some((c) => c.field === 'status' && c.to === 'released'))).toBe(true);
    });

    test('the database itself refuses two steps at one place in the order, and a negative quantity', async () => {
      const job = await releasedJob();
      const [a, b] = await steps(job.card.id);
      await expect(owner.query('update job_card_operations set live_seq = $2 where id = $1', [b.id, a.liveSeq])).rejects.toThrow(/job_card_operations_live_seq/);
      await expect(owner.query('update job_card_operations set planned_in = -1 where id = $1', [a.id])).rejects.toThrow(/job_card_operations_quantities/);
    });

    test('a plate made again after release: the job says so until it is ready, its steps as they were', async () => {
      const job = await releasedJob();
      const before = await steps(job.card.id);
      const again = await inT((ctx) => app.get(ProcessStepsService).makeFromSheet(ctx, { jobSheetId: job.sheet.id, kind: 'printing_plate' }));
      expect(await warnings(job.card.id)).toEqual([expect.stringMatching(/is still being made \(pending\): its step waits for it/)]);
      expect(await statusOf(job.card.id)).toBe('released');
      expect(await steps(job.card.id)).toEqual(before);
      await setStatus(again.steps[0].id, 'done');
      expect(await warnings(job.card.id)).toEqual([]);
    });

    test('the dashboard counts a Job Card as pending until it is complete, a released one too', async () => {
      const job = await releasedJob();
      await cardFor(await order());
      const pending = (await http().get('/compat/admin/dashboard/summary-counts').set(as('admin'))).body.data.pendingItems.jobcard;
      expect(pending).toBe(2);
      await setStatus(job.card.id, 'complete');
      expect((await http().get('/compat/admin/dashboard/summary-counts').set(as('admin'))).body.data.pendingItems.jobcard).toBe(1);
    });

    test('on the screens: the list of jobs that need attention, by right', async () => {
      const job = await releasedJob();
      await inT((ctx) => flow().updateQuantity(ctx, job.o.sob.id, { quantity: 6000, reason: 'client reduced it' }));
      const res = await http().get('/compat/admin/job-schedule/attention').set(as('planner'));
      expect([res.status, res.body.data.map((j: { job: string }) => j.job)]).toEqual([200, [job.card.number]]);
      expect((await http().get('/compat/admin/job-schedule/attention').set(as('store'))).status).toBe(403);
    });
  });

  describe('Jobs on Floor', () => {
    const floor = () => app.get(JobFloorService);
    const list = (input: { q?: string; finished?: boolean } = {}) => inT((ctx) => floor().list(ctx, { plantId: t.ahd, ...input }, { page: 1, limit: 200, offset: 0 }));
    const signals = () => floor().signals(t.ahd, inT);
    const released = async () => {
      await allProcessInks();
      const job = await jobReady();
      await clear(job);
      await inT((ctx) => release().release(ctx, job.card.id, { reason: 'the client takes what comes' }));
      return job;
    };

    test('every job, open ones too; each with its people, figures, next step and how much of it is planned', async () => {
      const job = await released();
      const waiting = await cardFor(await order());
      const seen = await list();
      expect(seen.data.map((j) => j.number)).toEqual(expect.arrayContaining([job.card.number, waiting.card.number]));
      expect(seen.counts).toMatchObject({ open: 1, released: 1, complete: 0 });
      const row = seen.data.find((j) => j.number === job.card.number) as (typeof seen.data)[number];
      expect(row).toMatchObject({ status: 'released', customers: ['Sun Pharma Ltd'], sobs: [job.o.sob.number], pieces: 10000, press: 'Heidelberg CD 102', steps: { total: 3, planned: 0, done: 0, late: 0 } });
      expect(row.next).toMatchObject({ label: 'Sheeting', machine: 'Cutter', day: null });
      const steps = await inT((ctx) => release().operationsOf(ctx, job.card.id));
      await owner.query(`update job_card_operations set planned_day = current_date - 2 where id = $1`, [steps[0].id]);
      expect((await list()).data.find((j) => j.number === job.card.number)?.steps).toMatchObject({ planned: 1, late: 1 });
    });

    test('an export of the jobs on their way is not cut to what a screen holds', async () => {
      await released();
      const seen = await inT((ctx) => floor().list(ctx, { plantId: t.ahd }, { page: 1, limit: 100001, offset: 0 }));
      expect(seen.data).toHaveLength(1);
    });

    test('every job on its way comes, whatever page size is asked: the figures must count them all', async () => {
      await released();
      const second = await cardFor(await order());
      const seen = await inT((ctx) => floor().list(ctx, { plantId: t.ahd }, { page: 1, limit: 1, offset: 0 }));
      expect([seen.data.length, seen.pagination.total]).toEqual([2, 2]);
      expect(seen.data.map((j) => j.number)).toContain(second.card.number);
    });

    test('checked in batches, side by side, in the order of the jobs: nothing lost, nothing twice', async () => {
      const opened: number[] = [];
      const open = ((work: never) => { opened.push(1); return inT(work); }) as never;
      const seen = await inBatches(Array.from({ length: 55 }, (_, i) => i), open, async (_ctx, n) => n * 2);
      expect(seen).toEqual(Array.from({ length: 55 }, (_, i) => i * 2));
      expect(opened).toHaveLength(3);
      expect(await inBatches([], open, async () => 1)).toEqual([]);
    });

    test('the search takes a job, customer, SOB or product, a wildcard as itself; finished jobs apart', async () => {
      const job = await released();
      for (const q of [job.card.number, 'sun pharma', job.o.sob.number]) expect((await list({ q })).pagination.total).toBe(1);
      expect((await list({ q: '%' })).pagination.total).toBe(0);
      expect((await list({ finished: true })).data).toEqual([]);
      await setStatus(job.card.id, 'complete');
      expect((await list()).data).toEqual([]);
      expect((await list({ finished: true })).data.map((j) => j.number)).toEqual([job.card.number]);
    });

    test('what an open job waits for, and whether it is ready; a released job needing attention', async () => {
      await allProcessInks();
      const job = await jobReady();
      const waiting = await signals();
      expect(waiting.readiness).toHaveLength(1);
      expect(waiting.readiness[0]).toMatchObject({ cardId: job.card.id, ready: false });
      expect(waiting.readiness[0].waitingFor.map((w) => w.label)).toEqual(expect.arrayContaining(['MR Stock Complete']));
      await clear(job);
      expect((await signals()).readiness[0]).toMatchObject({ ready: true, waitingFor: [] });
      await inT((ctx) => release().release(ctx, job.card.id, { reason: 'the client takes what comes' }));
      await inT((ctx) => flow().updateQuantity(ctx, job.o.sob.id, { quantity: 6000, reason: 'client reduced it' }));
      const after = await signals();
      expect([after.readiness, after.attention.map((a) => a.job)]).toEqual([[], [job.card.number]]);
    });

    test('one job: what it makes, the documents it came from, its release as it stood', async () => {
      const job = await released();
      const seen = await inT((ctx) => floor().job(ctx, job.card.id));
      expect(seen).toMatchObject({ number: job.card.number, status: 'released', press: 'Heidelberg CD 102', plant: 'Ahmedabad' });
      expect(seen.rows).toEqual([expect.objectContaining({ sobNumber: job.o.sob.number, client: 'Sun Pharma Ltd', productionQty: 10000 })]);
      expect(seen.documents.map((d) => d.docType)).toEqual(expect.arrayContaining(['OR', 'SOB', 'AW', 'JS', 'MR']));
      expect(new Set(seen.documents.map((d) => d.id)).size).toBe(seen.documents.length);
      expect(seen.release).toMatchObject({ warningReason: 'the client takes what comes', by: 'admin' });
    });

    test('on the screens and the API: by right and plant', async () => {
      const job = await released();
      const res = await http().get('/compat/admin/job-floor').query({ limit: 200 }).set(as('planner'));
      expect([res.status, res.body.data.data.map((j: { _id: string }) => j._id)]).toEqual([200, [legacyId(job.card.id)]]);
      expect(res.body.data.counts.released).toBe(1);
      expect((await http().get('/compat/admin/job-floor').set(as('store'))).status).toBe(403);
      const signal = await http().get('/compat/admin/job-floor/signals').set(as('planner'));
      expect([signal.status, signal.body.data.readiness]).toEqual([200, []]);
      const one = await http().get(`/compat/admin/job-floor/${legacyId(job.card.id)}`).set(as('planner'));
      expect([one.status, one.body.data.number]).toEqual([200, job.card.number]);
      expect((await http().get(`/compat/admin/job-floor/${legacyId(job.card.id)}`).set(as('store'))).status).toBe(403);
      expect((await http().get('/admin/job-floor').query({ plantId: t.ahd }).set(as('planner'))).status).toBe(200);
      expect((await http().get('/admin/job-floor').query({ plantId: t.vapi }).set(as('planner'))).status).toBe(403);
      expect((await http().get('/admin/job-floor').query({ plantId: 'junk' }).set(as('planner'))).status).toBe(404);
      expect((await http().get(`/admin/job-floor/${job.card.id}`).set(as('planner'))).status).toBe(200);
      const board = await http().get('/compat/admin/job-schedule').query({ from: localToday('Asia/Kolkata'), to: localToday('Asia/Kolkata') }).set(as('planner'));
      expect(board.body.data.machines.map((m: { group: string }) => m.group).slice(0, 2)).toEqual(['Cutting', 'Printing']);
    });
  });

  describe('what a planner needs beside the board (owner 2026-11-05)', () => {
    const schedule = () => app.get(JobScheduleService);
    const floor = () => app.get(JobFloorService);
    const steps = (id: string) => inT((ctx) => release().operationsOf(ctx, id));
    const dayAfter = (n: number) => new Date(new Date(`${localToday('Asia/Kolkata')}T00:00:00Z`).getTime() + n * 864e5).toISOString().slice(0, 10);
    const released = async () => {
      await allProcessInks();
      const job = await jobReady();
      await clear(job);
      await inT((ctx) => release().release(ctx, job.card.id, { reason: 'the client takes what comes' }));
      return job;
    };
    const paperLine = async (mrId: string) => (await inT((ctx) => mrs().get(ctx, mrId))).lines.find((l: { itemId: string }) => l.itemId === t.paper) as { id: string };
    const issue = (mrId: string, lineId: string, quantity: number) => inT(async (ctx) => {
      const slips = app.get(MaterialIssueService);
      const slip = await slips.create(ctx, { mrId, issuedTo: t.users.admin.id, lines: [{ mrLineId: lineId, quantity }] } as never);
      return slips.issue(ctx, slip.id);
    });
    const board = () => inT((ctx) => schedule().board(ctx, { plantId: t.ahd, from: dayAfter(0), to: dayAfter(6) }));

    test('delivery date: the order\'s date plus its ETC; a ganged job takes the earliest; a plan past it is said', async () => {
      const job = await released();
      await owner.query('update orders_received set order_date = $2, etc_days = 3 where id = $1', [job.o.order.id, dayAfter(0)]);
      const seen = await inT((ctx) => floor().job(ctx, job.card.id));
      expect([seen.deliveryDate, seen.rows[0].deliveryDate]).toEqual([dayAfter(3), dayAfter(3)]);
      expect((await inT((ctx) => floor().list(ctx, { plantId: t.ahd }, { page: 1, limit: 10, offset: 0 }))).data[0]).toMatchObject({ deliveryDate: dayAfter(3), overdue: false });
      const [first] = await steps(job.card.id);
      await inT((ctx) => schedule().changeStep(ctx, job.card.id, first.id, { plannedDay: dayAfter(5) }));
      expect(await inT((ctx) => schedule().warningsOf(ctx, job.card.id))).toContain(`Its last step ends on ${dayAfter(5)}, after its delivery date ${dayAfter(3)}`);
      // Super Admin edits the ETC: it follows, nothing is stored to go stale
      await owner.query('update orders_received set etc_days = 30 where id = $1', [job.o.order.id]);
      expect((await inT((ctx) => floor().job(ctx, job.card.id))).deliveryDate).toBe(dayAfter(30));
      await owner.query('update orders_received set order_date = $2, etc_days = 1 where id = $1', [job.o.order.id, dayAfter(-5)]);
      expect((await inT((ctx) => floor().list(ctx, { plantId: t.ahd }, { page: 1, limit: 10, offset: 0 }))).data[0].overdue).toBe(true);
    });

    test('hold: a reason, no material while it lasts, its stock and plan kept; resume; unrelease ends it', async () => {
      const job = await released();
      const line = await paperLine(job.mr.id);
      const hold = (reason?: unknown) => inT((ctx) => release().hold(ctx, job.card.id, { reason }));
      expect(await refusal(hold(''))).toMatch(/Say why it is on hold/);
      await hold('client payment pending');
      expect(await refusal(hold('client payment pending'))).toMatch(/already on hold/);
      expect((await inT((ctx) => cards().get(ctx, job.card.id))).status).toBe('released');
      expect(await refusal(issue(job.mr.id, line.id, 10))).toMatch(/can't be issued: .+ is on hold \(client payment pending\)/);
      expect((await inT((ctx) => cards().materials(ctx, job.card.id))).materials.find((m) => m.itemId === t.paper)?.reserved).toBeGreaterThan(0);
      expect((await inT((ctx) => floor().list(ctx, { plantId: t.ahd }, { page: 1, limit: 10, offset: 0 }))).data[0].hold).toBe('client payment pending');
      expect((await inT((ctx) => floor().job(ctx, job.card.id))).hold).toMatchObject({ reason: 'client payment pending', by: 'admin' });
      await inT((ctx) => release().resume(ctx, job.card.id));
      expect(await refusal(inT((ctx) => release().resume(ctx, job.card.id)))).toMatch(/is not on hold/);
      await issue(job.mr.id, line.id, 10);
      const history = await inT((ctx) => schedule().historyOf(ctx, job.card.id));
      expect(history.flatMap((h) => h.changes.map((c) => `${c.field}: ${c.from} > ${c.to}`))).toEqual(expect.arrayContaining(['Hold: on hold > running', 'Hold: running > on hold']));
      expect(history.find((h) => h.changes.some((c) => c.to === 'on hold'))?.reason).toBe('client payment pending');
    });

    test('a hold stays through an unrelease; an open job on hold is not released, not even by the right to go on short; resumed it goes; two at the same moment: one', async () => {
      const job = await released();
      const both = await Promise.allSettled([inT((ctx) => release().hold(ctx, job.card.id, { reason: 'first person' })), inT((ctx) => release().hold(ctx, job.card.id, { reason: 'other person' }))]);
      expect(both.map((r) => r.status).sort()).toEqual(['fulfilled', 'rejected']);
      await inT((ctx) => release().unrelease(ctx, job.card.id, { reason: 'going back' }));
      expect(await inT((ctx) => release().holdOf(ctx, job.card.id))).toMatchObject({ reason: expect.stringMatching(/person/) });
      const go = (mayGoOnShort: boolean) => inT((ctx) => release().release(ctx, job.card.id, { reason: 'the client takes what comes', mayGoOnShort }));
      expect((await inT((ctx) => release().readyCheck(ctx, job.card.id))).overridable).toBe(false);
      expect(await refusal(go(false))).toMatch(/Not on hold: On hold: \w+ person\. Resume it first/);
      expect(await refusal(go(true))).toMatch(/Not on hold/);
      await inT((ctx) => release().resume(ctx, job.card.id));
      expect((await go(false)).card.status).toBe('released');
    });

    test('run order: every step of the day once; it shows on the board; a step moved off the day loses its place', async () => {
      const a = await released();
      const second = await cardFor(await order());
      const { mr } = await raiseMr(second.card.id);
      await plateDone(second.sheet.id);
      await approveAll(mr.id);
      await inT((ctx) => release().release(ctx, second.card.id, { reason: 'the client takes what comes' }));
      const stepA = (await steps(a.card.id)).find((s) => s.operation === 'printing') as { id: string };
      const stepB = (await steps(second.card.id)).find((s) => s.operation === 'printing') as { id: string };
      await inT(async (ctx) => { await schedule().changeStep(ctx, a.card.id, stepA.id, { plannedDay: dayAfter(1) }); });
      await inT(async (ctx) => { await schedule().changeStep(ctx, second.card.id, stepB.id, { plannedDay: dayAfter(1) }); });
      const order_ = (ids: string[]) => inT((ctx) => schedule().runOrder(ctx, t.ahd, { machineId: t.machine, day: dayAfter(1), order: ids }));
      const onBoard = async () => (await board()).machines.find((m) => m.id === t.machine)?.days[1].steps.map((s) => s.id);
      expect(await onBoard()).toEqual([stepA.id, stepB.id]);
      expect(await refusal(order_([stepB.id]))).toMatch(/This day's plan changed/);
      expect(await refusal(order_([stepB.id, stepB.id]))).toMatch(/This day's plan changed/);
      await order_([stepB.id, stepA.id]);
      expect(await onBoard()).toEqual([stepB.id, stepA.id]);
      expect(await refusal(inT((ctx) => schedule().runOrder(ctx, t.ahd, { machineId: 'junk', day: dayAfter(1), order: [] })))).toMatch(/Say which machine and day/);
      expect(await refusal(inT((ctx) => schedule().runOrder(ctx, t.vapi, { machineId: t.machine, day: dayAfter(1), order: [] })))).toMatch(/not at this plant/);
      const history = await inT((ctx) => schedule().historyOf(ctx, second.card.id));
      expect(JSON.stringify(history)).toContain('place on Heidelberg CD 102');
      await inT(async (ctx) => { await schedule().changeStep(ctx, second.card.id, stepB.id, { plannedDay: dayAfter(2) }); });
      expect((await steps(second.card.id)).find((s) => s.id === stepB.id)?.runPosition).toBeNull();
      await inT(async (ctx) => { await schedule().changeStep(ctx, second.card.id, stepB.id, { plannedDay: dayAfter(1) }); });
      expect(await onBoard()).toEqual([stepA.id, stepB.id]);
    });

    test('a long step: on the board each day with its share; no false overload; the next step waits for its end', async () => {
      const job = await released();
      await owner.query('update machines set capacity_hours_per_day = 1 where id = $1', [t.machine]);
      const list = await steps(job.card.id);
      const printing = list.find((s) => s.operation === 'printing') as { id: string };
      await owner.query('update job_card_operations set setup_minutes = 0, run_minutes = 150 where id = $1', [printing.id]);
      const packing = list.find((s) => s.operation === 'packing') as { id: string };
      await inT(async (ctx) => { await schedule().changeStep(ctx, job.card.id, printing.id, { plannedDay: dayAfter(1) }); });
      await inT(async (ctx) => { await schedule().changeStep(ctx, job.card.id, packing.id, { plannedDay: dayAfter(2) }); });
      const heidelberg = (await board()).machines.find((m) => m.id === t.machine) as { days: { minutes: number; over: boolean; steps: { part: unknown; totalMinutes: number }[] }[] };
      expect(heidelberg.days.slice(1, 4).map((d) => [d.minutes, d.over])).toEqual([[60, false], [60, false], [30, false]]);
      expect(heidelberg.days[2].steps[0]).toMatchObject({ part: { at: 2, of: 3 }, totalMinutes: 150 });
      expect(await inT((ctx) => schedule().warningsOf(ctx, job.card.id))).toEqual([expect.stringMatching(/Packing is planned on .+, before Printing ends on/)]);
    });

    test('planned forward: the steps with no day, in order; refused from a day gone by; twice changes nothing', async () => {
      const job = await released();
      const plan = (from?: unknown) => inT((ctx) => schedule().autoPlan(ctx, job.card.id, { from }));
      expect(await refusal(plan(dayAfter(-1)))).toMatch(/has passed/);
      expect(await refusal(plan('tomorrow'))).toMatch(/is a date/);
      await plan(dayAfter(2));
      const days = (await steps(job.card.id)).map((s) => s.plannedDay);
      expect(days).toEqual([dayAfter(2), dayAfter(2), dayAfter(2)]);
      const history = await inT((ctx) => schedule().historyOf(ctx, job.card.id));
      expect(history[0].reason).toBe(`Planned forward from ${dayAfter(2)}`);
      await plan(dayAfter(9));
      expect((await steps(job.card.id)).map((s) => s.plannedDay)).toEqual(days);
    });

    test('several released at one go: each on its own, one refused leaves the others; by right', async () => {
      await allProcessInks();
      const good = await jobReady();
      await clear(good);
      const stuck = await cardFor(await order());
      const ids = [legacyId(good.card.id), legacyId(stuck.card.id), 'f'.repeat(24)];
      const url = '/compat/admin/job-floor/release';
      expect((await http().post(url).set(as('store')).send({ ids })).status).toBe(403);
      expect((await http().post(url).set(as('planner')).send({ ids: [] })).status).toBe(400);
      // Junk among the jobs is that entry's answer, never the whole call's
      const junk = await http().post(url).set(as('planner')).send({ ids: [1, null, {}, 'nonsense'] });
      expect([junk.status, junk.body.data.map((r: { released: boolean }) => r.released)]).toEqual([200, [false, false, false, false]]);
      expect((await http().post(url).set(as('planner')).send({ ids: Array.from({ length: 51 }, (_, i) => String(i)) })).status).toBe(400);
      expect((await http().post('/admin/job-floor/release').set(as('store')).send({ ids })).status).toBe(403);
      const platform = await http().post('/admin/job-floor/release').set(as('planner')).send({ ids: ['junk', stuck.card.id] });
      expect(platform.body.data.map((r: { released: boolean; message: string }) => [r.released, /not a job|can't be released/.test(r.message)])).toEqual([[false, true], [false, true]]);
      const res = await http().post(url).set(as('planner')).send({ ids, reason: 'the client takes what comes' });
      expect(res.status).toBe(200);
      expect(res.body.data.map((r: { released: boolean }) => r.released)).toEqual([true, false, false]);
      expect(res.body.data[0].number).toBe(good.card.number);
      expect(res.body.data[1].message).toMatch(/can't be released/);
      expect((await inT((ctx) => cards().get(ctx, good.card.id))).status).toBe('released');
      expect((await inT((ctx) => cards().get(ctx, stuck.card.id))).status).toBe('open');
    });

    test('on the screens: hold and resume, the order of a day, planning forward, the files, the plants; by right', async () => {
      const job = await released();
      const url = `/compat/admin/job-card-generate/${legacyId(job.card.id)}`;
      expect((await http().post(`${url}/hold`).set(as('store')).send({ reason: 'not mine to hold' })).status).toBe(403);
      expect((await http().post(`${url}/hold`).set(as('planner')).send({ reason: 'client payment pending' })).status).toBe(200);
      expect((await http().post(`${url}/resume`).set(as('planner')).send({})).status).toBe(200);
      const planned = await http().post(`${url}/operations/plan-forward`).set(as('planner')).send({ from: dayAfter(1) });
      expect([planned.status, planned.body.data.steps.map((s: { plannedDay: string }) => s.plannedDay)]).toEqual([200, [dayAfter(1), dayAfter(1), dayAfter(1)]]);
      expect((await http().post(`${url}/operations/plan-forward`).set(as('planner')).send({ __v: 1 })).status).toBe(409);
      const list = (await http().get(`${url}/operations`).set(as('planner'))).body.data as { _id: string; operation: string; machineId: string }[];
      const printing = list.find((o) => o.operation === 'printing') as { _id: string; machineId: string };
      const order_ = await http().post('/compat/admin/job-schedule/run-order').set(as('planner')).send({ machineId: printing.machineId, day: dayAfter(1), order: [printing._id] });
      expect(order_.status).toBe(200);
      const file = await http().get('/compat/admin/job-floor/export').set(as('planner')).buffer(true).parse((res, cb) => { const b: Buffer[] = []; res.on('data', (c: Buffer) => b.push(c)); res.on('end', () => cb(null, Buffer.concat(b))); });
      expect([file.status, file.headers['content-type']]).toEqual([200, expect.stringContaining('spreadsheetml')]);
      expect((await http().get('/compat/admin/job-floor/export').set(as('store'))).status).toBe(403);
      const sheet = await http().get('/compat/admin/job-schedule/export').query({ from: dayAfter(0), to: dayAfter(6) }).set(as('planner')).buffer(true).parse((res, cb) => { const b: Buffer[] = []; res.on('data', (c: Buffer) => b.push(c)); res.on('end', () => cb(null, Buffer.concat(b))); });
      expect(sheet.status).toBe(200);
      expect((await http().get('/compat/admin/job-floor/plants').set(as('planner'))).body.data.map((p: { name: string }) => p.name)).toEqual(['Ahmedabad']);
      expect((await http().get('/compat/admin/job-floor/plants').set(as('admin'))).body.data).toHaveLength(2);
      expect((await http().post(`/admin/job-cards/${job.card.id}/hold`).set(as('planner')).send({ reason: 'client payment pending' })).status).toBe(201);
      expect((await http().post(`/admin/job-cards/${job.card.id}/resume`).set(as('planner')).send({})).status).toBe(201);
    });
  });

  describe('forward and back with everything on it (attacks 2026-11-05)', () => {
    const schedule = () => app.get(JobScheduleService);
    const steps = (id: string) => inT((ctx) => release().operationsOf(ctx, id));
    const dayAfter = (n: number) => new Date(new Date(`${localToday('Asia/Kolkata')}T00:00:00Z`).getTime() + n * 864e5).toISOString().slice(0, 10);
    const statusOf = async (id: string) => (await owner.query('select status from documents where id = $1', [id])).rows[0].status;
    const released = async () => {
      await allProcessInks();
      const job = await jobReady();
      await clear(job);
      await inT((ctx) => release().release(ctx, job.card.id, { reason: 'the client takes what comes' }));
      return job;
    };
    const issue = (mrId: string, lineId: string, quantity: number) => inT(async (ctx) => {
      const slips = app.get(MaterialIssueService);
      const slip = await slips.create(ctx, { mrId, issuedTo: t.users.admin.id, lines: [{ mrLineId: lineId, quantity }] } as never);
      return { slip: await slips.issue(ctx, slip.id), lines: slip.lines };
    });
    /** What must hold at any moment, whatever was done */
    const sound = async (cardId: string) => {
      const q = async (sql: string) => (await owner.query(sql, [cardId])).rows;
      const [{ status }] = await q('select status from documents where id = $1');
      const seqs = (await q('select live_seq from job_card_operations where card_id = $1 order by live_seq')).map((r) => r.live_seq);
      expect(seqs).toEqual(seqs.map((_, i) => i + 1));
      const holds = (await q('select count(*)::int as n from job_card_holds where card_id = $1 and resumed_at is null'))[0].n;
      expect(holds).toBeLessThanOrEqual(['open', 'released', 'in_production'].includes(status) ? 1 : 0);
      if (!['released', 'in_production', 'produced'].includes(status)) expect(seqs).toEqual([]);
      const openRelease = (await q('select count(*)::int as n from job_card_releases where card_id = $1 and unreleased_at is null'))[0].n;
      expect(openRelease).toBe(['released', 'in_production', 'produced'].includes(status) ? 1 : 0);
    };

    test('the whole ladder: planned, ordered, held, issued, returned, back to open and forward again: nothing left behind', async () => {
      const job = await released();
      const id = job.card.id;
      await inT((ctx) => schedule().autoPlan(ctx, id, { from: dayAfter(1) }));
      const [first] = await steps(id);
      await inT((ctx) => schedule().runOrder(ctx, t.ahd, { machineId: first.machineId, day: dayAfter(1), order: [first.id] }));
      expect((await steps(id))[0].runPosition).toBe(1);
      await inT((ctx) => release().hold(ctx, id, { reason: 'client payment pending' }));
      await sound(id);
      const line = (await inT((ctx) => mrs().get(ctx, job.mr.id))).lines.find((l: { itemId: string }) => l.itemId === t.paper) as { id: string };
      expect(await refusal(issue(job.mr.id, line.id, 10))).toMatch(/is on hold/);
      await inT((ctx) => release().resume(ctx, id));
      const { slip } = await issue(job.mr.id, line.id, 10);
      expect(await refusal(inT((ctx) => release().unrelease(ctx, id, { reason: 'going back' })))).toMatch(/has material issued/);
      expect(await refusal(inT((ctx) => release().hold(ctx, id, { reason: 'no' })))).toMatch(/Say why/);
      const issueLine = (await inT((ctx) => app.get(MaterialIssueService).get(ctx, slip.id))).lines[0] as { id: string };
      await inT((ctx) => app.get(MaterialIssueService).recordReturn(ctx, slip.id, { lines: [{ lineId: issueLine.id, quantity: 10, reason: 'not used on this job' }] } as never));
      await inT((ctx) => release().hold(ctx, id, { reason: 'client asked to wait' }));
      await inT((ctx) => release().unrelease(ctx, id, { reason: 'going back' }));
      await inT((ctx) => release().resume(ctx, id));
      await sound(id);
      expect(await statusOf(id)).toBe('open');
      await inT((ctx) => release().release(ctx, id, { reason: 'the client takes what comes' }));
      await sound(id);
      const again = await steps(id);
      expect(again.every((s) => s.plannedDay === null && s.runPosition === null)).toBe(true);
      expect(await inT((ctx) => release().holdOf(ctx, id))).toBeNull();
    });

    test('everything at the same moment: the same job held, unreleased, planned and reordered: one at a time, and it stays sound', async () => {
      for (let round = 0; round < 3; round += 1) {
        const job = await (round === 0 ? released() : (async () => {
          const o = await order();
          const made = await cardFor(o);
          const { mr } = await raiseMr(made.card.id);
          await plateDone(made.sheet.id);
          await approveAll(mr.id);
          await inT((ctx) => release().release(ctx, made.card.id, { reason: 'the client takes what comes' }));
          return { card: made.card };
        })());
        const id = job.card.id;
        const list = await steps(id);
        await Promise.allSettled([
          inT((ctx) => release().hold(ctx, id, { reason: 'first planner holds' })),
          inT((ctx) => release().unrelease(ctx, id, { reason: 'second planner goes back' })),
          inT((ctx) => schedule().autoPlan(ctx, id, { from: dayAfter(1) })),
          inT((ctx) => schedule().changeStep(ctx, id, list[0].id, { plannedDay: dayAfter(3) })),
          inT((ctx) => schedule().reorder(ctx, id, list.map((s) => s.id))),
          inT((ctx) => release().resume(ctx, id)),
        ]);
        await sound(id);
      }
    });

    test('two people release the same job in one go, and a release beside its MR being cancelled: never a released job without its MR', async () => {
      await allProcessInks();
      const job = await jobReady();
      await clear(job);
      const ids = [legacyId(job.card.id)];
      const send = () => http().post('/compat/admin/job-floor/release').set(as('planner')).send({ ids, reason: 'the client takes what comes' });
      const [a, b] = await Promise.all([send(), send()]);
      expect([...a.body.data, ...b.body.data].filter((r: { released: boolean }) => r.released)).toHaveLength(1);
      await sound(job.card.id);
      await inT((ctx) => release().unrelease(ctx, job.card.id, { reason: 'going back' }));
      await Promise.allSettled([
        inT((ctx) => release().release(ctx, job.card.id, { reason: 'the client takes what comes' })),
        inT((ctx) => mrs().cancel(ctx, job.mr.id, 'wrong job entirely')),
      ]);
      const [card, mrStatus] = [await statusOf(job.card.id), await statusOf(job.mr.id)];
      expect(card === 'released' && mrStatus === 'cancelled').toBe(false);
      await sound(job.card.id);
    });

    test('a job made with no press: stuck until the press is chosen on it, then it can go; a press can\'t be changed once released; a reader can\'t', async () => {
      await allProcessInks();
      const job = await jobReady();
      await clear(job);
      await owner.query('update job_cards set machine_id = null, machine_name = null where id = $1', [job.card.id]);
      expect((await check(job.card.id)).blocks.join()).toMatch(/no press \(choose it on the job's page\)/);
      const url = `/compat/admin/job-card-generate/${legacyId(job.card.id)}`;
      const machine = legacyId(t.machine);
      expect((await http().post(`${url}/press`).set(as('store')).send({ machineId: machine })).status).toBe(403);
      expect((await http().post(`${url}/press`).set(as('planner')).send({ machineId: 'junk' })).status).toBeGreaterThanOrEqual(400);
      const cutter = (await owner.query(`select id from machines where name = 'Cutter'`)).rows[0].id;
      expect((await http().post(`${url}/press`).set(as('planner')).send({ machineId: legacyId(cutter) })).body.message).toMatch(/does not print/);
      // Its MR is approved and open: the press doesn't change what it asks
      const chosen = await http().post(`${url}/press`).set(as('planner')).send({ machineId: machine });
      expect(chosen.status).toBe(200);
      expect((await check(job.card.id)).blocks).toEqual([]);
      await inT((ctx) => release().release(ctx, job.card.id, { reason: 'the client takes what comes' }));
      expect((await http().post(`${url}/press`).set(as('planner')).send({ machineId: machine })).status).toBeGreaterThanOrEqual(400);
    });

    test('a reader of Job Cards can open everything and change nothing', async () => {
      const job = await released();
      const reader = 'store';
      const url = `/compat/admin/job-card-generate/${legacyId(job.card.id)}`;
      const [step] = (await http().get(`${url}/operations`).set(as('planner'))).body.data as { _id: string }[];
      for (const [how, path] of [['post', `${url}/hold`], ['post', `${url}/resume`], ['post', `${url}/unrelease`], ['post', `${url}/operations/plan-forward`], ['post', `${url}/operations/order`], ['patch', `${url}/operations/${step._id}`], ['post', '/compat/admin/job-schedule/run-order'], ['post', '/compat/admin/job-floor/release']] as const) {
        expect((await http()[how](path).set(as(reader)).send({ reason: 'not mine to do', ids: [] })).status, path).toBe(403);
      }
      await sound(job.card.id);
    });
  });
});
