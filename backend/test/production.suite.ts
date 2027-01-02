/**
 * Job Sheets on the database: a sheet with two artworks and an order's batches split across sheets (printing sheets,
 * pending, the production limit); completed only with every artwork approved (a cancelled one doesn't count); the
 * order's quantity reaching pending sheets only (the current app's Update Quantity bug); typed numbers; the ink of a
 * job from its PDF; coating and lamination from their masters; rights by plant. (The Job Card and everything after
 * the Job Sheet were removed on 2026-12-24, to be built again; step 1, the Job Plan, then step 2, the Work Order, are the
 * last groups.)
 */
import { randomUUID } from 'node:crypto';
import { rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { INestApplication } from '@nestjs/common';
import bcrypt from 'bcryptjs';
import { Pool } from 'pg';
import { PDFDocument, PDFName } from 'pdf-lib';
import { sql } from 'drizzle-orm';
import { afterAll, afterEach, beforeAll, beforeEach, describe as vitestDescribe, expect, inject, test } from 'vitest';
import { legacyId } from '../src/compat/compat-ids';
import { AccessService } from '../src/core/authz/access.service';
import { DocumentTypeRegistry } from '../src/core/documents/document-types';
import { DocumentService } from '../src/core/documents/documents.service';
import { defineLifecycle } from '../src/core/documents/lifecycle';
import { DomainError } from '../src/core/domain-error';
import { OrgService } from '../src/core/org/org.service';
import { SettingsService } from '../src/core/settings/settings.service';
import { FinishStandardsService } from '../src/modules/masters/finish-standards.service';
import { gstinCheckChar } from '../src/core/tax/gstin';
import { Ctx, DbService } from '../src/db/db.service';
import { kgOfGrams } from '../src/modules/production/domain/ink-rules';
import { InkCalculatorService } from '../src/modules/production/ink-calculator.service';
import { FinishCalculatorService } from '../src/modules/production/finish-calculator.service';
import { localToday } from '../src/common/local-dates';
import { roundTo } from '../src/common/numbers';
import { CategoriesService } from '../src/modules/masters/categories.service';
import { ClientsService } from '../src/modules/masters/clients.service';
import { ItemsService } from '../src/modules/masters/items.service';
import { MachinesService } from '../src/modules/masters/machines.service';
import { ProcessOptionsService } from '../src/modules/masters/process-options.service';
import { OrderModesService } from '../src/modules/masters/order-modes.service';
import { PaperTypesService } from '../src/modules/masters/paper-types.service';
import { ProductsService } from '../src/modules/masters/products.service';
import { ToolsService } from '../src/modules/masters/tools.service';
import { JobSheetInput, JobSheetService } from '../src/modules/production/job-sheet.service';
import { OrderFlowService } from '../src/modules/sales/order-flow.service';
import { OrderInput, OrdersService } from '../src/modules/sales/orders.service';
import { SobService } from '../src/modules/sales/sob.service';
import { JobDetailsService } from '../src/modules/manufacturing/job-details.service';
import { JobPlanService } from '../src/modules/manufacturing/job-plan.service';
import { FIRST_SHEET_AT_START, MAKER_MAY_APPROVE, NEXT_STEP_STARTS, PLACE_AFTER_DONE, QC_EVERY_PROCESS, RELEASE_AFTER_DAYS, RELEASE_LATE, REUSABLE_ACROSS_JOBS, SHEET_FLOW, STANDARD_PRODUCTION_DAYS } from '../src/modules/manufacturing/manufacturing-types';
import { InProcessQcService } from '../src/modules/manufacturing/in-process-qc.service';
import { addDays } from '../src/modules/manufacturing/domain/work-order-rules';
import { WorkOrderService } from '../src/modules/manufacturing/work-order.service';
import { MrJobHooks } from '../src/modules/stock/mr-job-hooks';
import { MrService } from '../src/modules/stock/mr.service';
import { MaterialIssueService } from '../src/modules/stock/material-issue.service';
import { ProcessStepsService } from '../src/modules/process-steps/process-steps.service';
import { ScheduleService } from '../src/modules/manufacturing/schedule.service';
import { SheetFlowService } from '../src/modules/manufacturing/sheet-flow.service';
import { FloorReportService } from '../src/modules/manufacturing/floor-report.service';
import { ShopFloorService } from '../src/modules/manufacturing/shop-floor.service';
import { JobWorkService } from '../src/modules/manufacturing/job-work.service';
import { workUnderWay } from '../src/modules/manufacturing/held-work-views';
import { OperatorLinkService } from '../src/modules/manufacturing/operator-link.service';
import { FloorMaterialService } from '../src/modules/manufacturing/floor-material.service';
import { CompletionService } from '../src/modules/manufacturing/completion.service';
import { DeliveryService, SHORT_DELIVERY_OWED } from '../src/modules/dispatch/delivery.service';
import { DispatchService } from '../src/modules/dispatch/dispatch.service';
import { CustomerReturnService } from '../src/modules/dispatch/customer-return.service';
import { FgDecisionService } from '../src/modules/manufacturing/fg-decision.service';
import { DowntimeService } from '../src/modules/manufacturing/downtime.service';
import { CapaService } from '../src/modules/manufacturing/capa.service';
import { ReusableWasteService } from '../src/modules/manufacturing/reusable-waste.service';
import { ScrapService } from '../src/modules/manufacturing/scrap.service';
import { WipService } from '../src/modules/manufacturing/wip.service';
import { ScanService } from '../src/modules/manufacturing/scan.service';
import { MaintenanceService } from '../src/modules/manufacturing/maintenance.service';
import { FloorPeopleService } from '../src/modules/masters/floor-people.service';
import { OperationTypesService } from '../src/modules/masters/operation-types.service';
import { QcCheckListService } from '../src/modules/masters/qc-check-list.service';
import { QcInstrumentsService } from '../src/modules/masters/qc-instruments.service';
import { IssueCheckService } from '../src/modules/stock/issue-check.service';
import { StockLedgerService } from '../src/modules/stock/stock-ledger.service';
import { StockTransferService } from '../src/modules/stock/stock-transfer.service';
import { AuthService } from '../src/modules/auth/auth.service';
import { startApp, unparented } from './helpers';

/**
 * The production tests, run in parts (test/production-1.test.ts …): every test starts from an empty database of its own
 * (beforeEach below), so any share of them runs alone. Each group goes whole to one part.
 */
export function productionTests(part: number, parts: number) {
let groups = 0;
const describe = ((name: string, body: () => void) => {
  if (groups++ % parts === part) vitestDescribe(name, body);
}) as typeof vitestDescribe;

/** These sheets have no imposed PDF: completed with the reason, their inks asked at 1 Kg a colour (JobSheetService.complete) */
const NO_PDF = { withoutPdfReason: 'No PDF in this test: inks at 1 Kg a colour' };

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
const year = () => localToday('Asia/Kolkata').slice(0, 4);
const FILES = join(tmpdir(), `production-test-${randomUUID()}`);
const sheets = () => app.get(JobSheetService);
const flow = () => app.get(OrderFlowService);
// An ArtWork set approved here is locked too, as the prepress lead would (Rev3 §01 step 05; artwork.lock_required is on)
const setStatus = (id: string, status: string) => owner.query('update documents set status = $2 where id = $1', [id, status])
  .then((r) => (status === 'approved' ? owner.query('update artworks set locked_at = coalesce(locked_at, now()) where id = $1', [id]).then(() => r) : r));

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

// Every document made from another one carries its parent link (ERP deep dive 2026-12-22): checked after each test
afterEach(async () => { expect(await unparented(owner), 'documents with no parent link').toEqual([]); });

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
  const maker = ['jobSheetPreparation_create', 'jobSheetPreparation_read', 'jobSheetPreparation_update', 'jobcardgenerate_create', 'jobcardgenerate_read', 'jobcardgenerate_update'];
  const planner = maker;
  const assignments: [string, string, string | null][] = [
    ['admin', await role('Admin', ['*']), null],
    ['planner', await role('Planner', planner), made.ahd],
    ['maker', await role('Maker', maker), made.ahd],
    // The other plant's planner: sees none of Ahmedabad's work (the plant scope)
    ['vapiPlanner', await role('Vapi planner', [...planner, 'workOrder_qc', 'scrap_declare']), made.vapi],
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
  // These tests plan a work order ahead (every operation placed, released in route order); the default, an operation
  // placed once the one before is finished and its QC passed (owner 2026-12-25), is tested on its own
  await inT((ctx) => app.get(SettingsService).set(ctx, PLACE_AFTER_DONE, false));
  // They also check a first sheet after the start; the default, its result given at Start (owner 2026-12-25), is tested on its own
  await inT((ctx) => app.get(SettingsService).set(ctx, FIRST_SHEET_AT_START, false));
  // And run the flow before Make Ready and Production (its setting off); that flow has its own group, the last one
  await inT((ctx) => app.get(SettingsService).set(ctx, SHEET_FLOW, false));
});

describe('Job Sheets', () => {
  test('many sales orders a sheet, an order\'s batches split across sheets: printing and paper sheets, pending, the production limit', async () => {
    const a = await order();
    const b = await order({ productId: t.product2, quantity: undefined, batchRequired: true, batches: [{ name: 'B1', quantity: 6000, mfgDate: '10/2026', expDate: '09/2028' }, { name: 'B2', quantity: 4000, mfgDate: '10/2026', expDate: '09/2028' }] });
    const [b1, b2] = b.order.batches;
    const s1 = await plan([{ artworkId: b.aw, batches: [{ batchId: b1.id, ups: 2, productionQty: 6000 }] }]);
    // Batch B1 6,000 at 2 UPS = 3,000 printing sheets; paper (3,000 + 100) ÷ 2
    expect(s1).toMatchObject({ number: expect.stringMatching(new RegExp(`^JS-${year()}-0001$`)), status: 'pending', sheetQuantity: 3000, paperSheets: 1550, paperName: 'Art Card - 300 GSM - ITC' });
    expect(s1.rows.map((r) => [r.orderNumber, r.ups, r.productionQty, r.orderQuantity, r.pendingQty, r.batches.map((x) => [x.name, x.ups, x.productionQty, x.pendingQty])])).toEqual([
      [b.order.number, 2, 6000, 10000, 4000, [['B1', 2, 6000, 0]]],
    ]);
    const docFlow = await inT((ctx) => app.get(DocumentService).flow(ctx, s1.id));
    expect(docFlow.filter((f) => f.depth === -1).map((f) => [f.id, f.relation])).toEqual([[b.aw, 'planned_in']]);
    await plan([{ artworkId: a.aw, ups: 4, productionQty: 10000 }]);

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
    // Owner 2026-12-28: many sales orders on one Job Sheet, each its own row; the sheets are the row's that needs the most
    expect(await refusal(plan([{ artworkId: c.aw, ups: 1, productionQty: 1 }, { artworkId: c.aw, ups: 1, productionQty: 1 }]))).toMatch(/^Row 2/);
    const e = await order();
    const both = await inT((ctx) => sheets().update(ctx, s2.id, { rows: [{ artworkId: b.aw, batches: [{ batchId: b2.id, ups: 1, productionQty: 4000 }] }, { artworkId: e.aw, ups: 2, productionQty: 10000 }] }));
    expect([both.rows.map((r) => r.orderNumber), both.sheetQuantity]).toEqual([[b.order.number, e.order.number], 5000]);
    await setStatus(c.aw, 'cancelled');
    expect(await refusal(plan([{ artworkId: c.aw, ups: 1, productionQty: 1 }]))).toMatch(/^Row 1: ArtWork .+ is cancelled$/);
    await setStatus(c.aw, 'pending');
    // With no extra allowed for the plant, production stays within what is pending
    await inT((ctx) => app.get(SettingsService).set(ctx, 'production.max_over_order', 0, { plantId: t.ahd }));
    expect(await refusal(plan([{ artworkId: c.aw, ups: 1, productionQty: 10001 }]))).toMatch(/at most 10000 \(10000 pending \+ 0\)$/);

    // Cancelled, a sheet's plan is pending again; edited, the plan is replaced and the flow follows
    await inT((ctx) => sheets().cancel(ctx, s2.id, 'merged into another sheet'));
    expect((await inT((ctx) => sheets().get(ctx, s1.id))).rows[0].pendingQty).toBe(4000);
    const edited = await inT((ctx) => sheets().update(ctx, s1.id, { rows: [{ artworkId: b.aw, batches: [{ batchId: b1.id, ups: 2, productionQty: 6000 }, { batchId: b2.id, ups: 1, productionQty: 4000 }] }], reason: 'both batches on one sheet' }));
    // B1 6,000 at 2 UPS = 3,000 sheets, B2 4,000 at 1 UPS = 4,000: the sheet runs 4,000. Never completed, it is still
    // revision 1 (the revision moves only when a completed sheet is reopened)
    expect([edited.sheetQuantity, edited.revision, edited.rows.map((r) => r.ups)]).toEqual([4000, 1, [3]]);
    expect((await inT((ctx) => app.get(DocumentService).flow(ctx, s1.id))).filter((f) => f.depth === -1).map((f) => f.id)).toEqual([b.aw]);
    expect((await owner.query(`select reason from change_log where doc_id = $1 and action = 'update'`, [s1.id])).rows.map((r) => r.reason)).toEqual(['both batches on one sheet']);
  });

  test('completed only when every artwork on it is approved (a cancelled ArtWork doesn\'t count); then fixed until reopened', async () => {
    const a = await order();
    const sheet = await plan([{ artworkId: a.aw, ups: 4, productionQty: 10000 }]);
    const complete = () => inT((ctx) => sheets().complete(ctx, sheet.id, NO_PDF));
    expect(await refusal(complete())).toMatch(/^JS-\d{4}-0001 can't be completed: every artwork on JS-\d{4}-0001 must be approved \(.+ is pending\)$/);
    await setStatus(a.aw, 'cancelled');
    expect(await refusal(complete())).toMatch(/\(.+ is cancelled: take it off the sheet\)$/);
    await setStatus(a.aw, 'approved');
    const done = await complete();
    expect([done.status, done.completedAt !== null, done.rows.map((r) => r.completedQty)]).toEqual(['complete', true, [10000]]);
    expect(await refusal(inT((ctx) => sheets().update(ctx, sheet.id, { notes: 'x' })))).toMatch(/is complete: reopen it to change the plan$/);
    const reopened = await inT((ctx) => sheets().reopen(ctx, sheet.id, 'UPS to change'));
    expect([reopened.status, reopened.rows.map((r) => r.completedQty), done.revision, reopened.revision]).toEqual(['pending', [0], 1, 2]);
    // One reopen, its changes and the complete are one revision (JS-2026-0003 went 1 to 3: the reopen and the edit each added one)
    const changed = await inT((ctx) => sheets().update(ctx, sheet.id, { rows: [{ artworkId: a.aw, ups: 5, productionQty: 10000 }] }));
    const changedAgain = await inT((ctx) => sheets().update(ctx, sheet.id, { notes: 'UPS 5 on A' }));
    expect([changed.revision, changedAgain.revision, (await complete()).revision]).toEqual([2, 2, 2]);
  });

  test('the order\'s quantity reaches pending sheets only, where production was not planned by hand; complete sheets keep theirs', async () => {
    const a = await order();
    const c = await order({ productId: t.product2 });
    const d = await order({ productId: t.product3, quantity: undefined, batchRequired: true, batches: [{ name: 'D1', quantity: 6000, mfgDate: '10/2026', expDate: '09/2028' }, { name: 'D2', quantity: 4000, mfgDate: '10/2026', expDate: '09/2028' }] });
    const followed = await plan([{ artworkId: a.aw, ups: 4, productionQty: 10000 }]);
    const byHand = await plan([{ artworkId: c.aw, ups: 4, productionQty: 8000 }]);
    const [d1, d2] = d.order.batches;
    const batches = await plan([{ artworkId: d.aw, batches: [{ batchId: d1.id, ups: 2, productionQty: 6000 }, { batchId: d2.id, ups: 2, productionQty: 4000 }] }]);
    const uq = (o: Awaited<ReturnType<typeof order>>, input: Parameters<OrderFlowService['updateQuantity']>[2]) => inT((ctx) => flow().updateQuantity(ctx, o.sob.id, input));

    // The current app counted every active sheet as complete: a pending sheet never followed. Here it does
    await uq(a, { quantity: 16000, reason: 'client increased the order' });
    const after = await inT((ctx) => sheets().get(ctx, followed.id));
    expect([after.rows[0].productionQty, after.sheetQuantity, after.revision]).toEqual([16000, 4000, 1]);
    expect((await owner.query(`select reason from change_log where doc_id = $1 and action = 'update'`, [followed.id])).rows[0].reason).toMatch(/: quantity 10000 → 16000 \(Update Quantity on .+: client increased the order\)$/);
    await uq(c, { quantity: 12000, reason: 'more' });
    expect((await inT((ctx) => sheets().get(ctx, byHand.id))).rows[0].productionQty).toBe(8000);

    // Batches: each follows; a batch the order drops leaves the pending plan
    await uq(d, { quantity: 9000, reason: 'D2 dropped', batches: [{ id: d1.id, name: 'D1', quantity: 9000 }] });
    const batched = await inT((ctx) => sheets().get(ctx, batches.id));
    expect([batched.rows[0].batches.map((x) => [x.name, x.productionQty]), batched.rows[0].ups, batched.sheetQuantity]).toEqual([[['D1', 9000]], 2, 4500]);

    // On a complete sheet a dropped batch stays, by its name (the order no longer has its id)
    const e = await order({ productId: t.product2, quantity: undefined, batchRequired: true, batches: [{ name: 'E1', quantity: 500, mfgDate: '10/2026', expDate: '09/2028' }, { name: 'E2', quantity: 700, mfgDate: '10/2026', expDate: '09/2028' }] });
    const doneSheet = await plan([{ artworkId: e.aw, batches: e.order.batches.map((x) => ({ batchId: x.id, ups: 1, productionQty: x.quantity })) }]);
    await setStatus(e.aw, 'approved');
    await inT((ctx) => sheets().complete(ctx, doneSheet.id, NO_PDF));
    await uq(e, { quantity: 500, reason: 'E2 dropped', batches: [{ id: e.order.batches[0].id, name: 'E1', quantity: 500 }] });
    expect((await inT((ctx) => sheets().get(ctx, doneSheet.id))).rows[0].batches.map((x) => [x.name, x.batchId === null, x.productionQty, x.orderQuantity])).toEqual([['E1', false, 500, 500], ['E2', true, 700, null]]);

    // A complete sheet keeps the figures it had
    await setStatus(a.aw, 'approved');
    await inT((ctx) => sheets().complete(ctx, followed.id, NO_PDF));
    await uq(a, { quantity: 20000, reason: 'again' });
    expect((await inT((ctx) => sheets().get(ctx, followed.id))).rows[0].productionQty).toBe(16000);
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
  });
});

describe('the machine a sheet is printed on (owner 2026-11-02: Job Sheets linked to their machine)', () => {
  test('by its name or code (case aside) or id, a machine of the sheet\'s plant and active', async () => {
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
  });
});

describe('API and rights', () => {
  test('planners of Ahmedabad plan Job Sheets there, not at Vapi; cancel needs the _delete right', async () => {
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
    expect((await http().post(`/admin/job-sheets/${id}/complete`).set(as('planner')).send(NO_PDF)).body.data.status).toBe('complete');
    expect((await http().post(`/admin/job-sheets/${id}/cancel`).set(as('planner')).send({ reason: 'x' })).status).toBe(403);
  });
});

/**
 * A job's PDF with known plates (1000 × 1000 pt): operators in `code`, its spot colours as /S0, /S1 …, overprint as /OP.
 * C1 is what a spot looks like on screen: a plain CMYK read would fold it into C, M and K
 */
const jobPdf = async (code: string, opts: { spots?: string[]; pages?: number; size?: [number, number] } = {}) => {
  const doc = await PDFDocument.create();
  const page = doc.addPage(opts.size ?? [1000, 1000]);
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
/** A complete sheet of one order (its artwork approved) */
const sheetWith = async (o: Awaited<ReturnType<typeof order>>, extra: Partial<JobSheetInput>) => {
  const sheet = await plan([{ artworkId: o.aw, ups: 4, productionQty: o.order.quantity }], extra);
  await setStatus(o.aw, 'approved');
  await inT((ctx) => sheets().complete(ctx, sheet.id, NO_PDF));
  return sheet;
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

  test('the ink calculator asks the Kg of the PDF, the Pantone by its name in the ink master, the sum shown how it was reached', async () => {
    await allProcessInks();
    const pantone = await inT((ctx) => app.get(ItemsService).create(ctx, { itemType: 'ink', name: 'P 289 C' }));
    const reading = await readPdf(await jobPdf(PANTONE_JOB, { spots: ['PANTONE 289 C'] }));
    // 2,500 printing sheets + 100 wastage, Art Card is coated: 1.2 g/m²
    const kg = (name: string) => kgOfGrams(2600 * (plateIn(reading, name)?.inkedSqm ?? 0) * 1.2);
    const done = await inT((ctx) => ink().plan(ctx, { plantId: t.ahd, sheets: 2600, paperItemId: t.paper, readings: { front: reading.id } }));
    const line = (itemId: string) => done.lines.find((l) => l.itemId === itemId);
    expect(line(t.inks.c)?.quantity).toBe(kg('Cyan'));
    expect(line(t.inks.k)?.quantity).toBe(kg('Black'));
    expect(line(pantone.id)?.quantity).toBe(kg('PANTONE 289 C'));
    expect(line(pantone.id)?.quantity).toBeCloseTo(0.117, 2);
    expect(line(pantone.id)?.specification).toBe(`2,600 sheets × ${plateIn(reading, 'PANTONE 289 C')?.inkedSqm} m² × 1.2 g/m²`);
    // No plate of magenta or yellow in the file, so none asked
    expect(line(t.inks.m)).toBeUndefined();
    expect([done.sheets, done.gsm, done.paper, done.sidesRead]).toEqual([2600, 1.2, 'coated', ['front']]);
    expect(done.rows.map((r) => [r.plate, r.kg])).toEqual([['Cyan', kg('Cyan')], ['Black', kg('Black')], ['PANTONE 289 C', kg('PANTONE 289 C')]]);
    // The Job Sheet's panel shows the same sum; a reader of Job Sheets only
    const url = '/compat/admin/job-sheet-preparation/ink-calculate';
    const body = { sheets: 2500, wastage: 100, paperItemId: legacyId(t.paper), frontInkReading: legacyId(reading.id), plantId: legacyId(t.ahd) };
    const shown = await http().post(url).set(as('planner')).send(body);
    expect(shown.status).toBe(200);
    expect(shown.body.data.rows.map((r: { plate: string; kg: number }) => [r.plate, r.kg])).toEqual([['Cyan', kg('Cyan')], ['Black', kg('Black')], ['PANTONE 289 C', kg('PANTONE 289 C')]]);
    expect((await http().post(url).set(as('store')).send(body)).status).toBe(403);
  });

  test('a Pantone plate finds its ink by its code however either is written; two active inks of one code are said, not guessed', async () => {
    await allProcessInks();
    // The master writes it "Pantone 289C", the designer's PDF "PMS 289 C": the same ink
    const pantone = await inT((ctx) => app.get(ItemsService).create(ctx, { itemType: 'ink', name: 'Pantone 289C' }));
    const reading = await readPdf(await jobPdf(PANTONE_JOB, { spots: ['PMS 289 C'] }));
    const planned = () => inT((ctx) => ink().plan(ctx, { plantId: t.ahd, sheets: 2600, paperItemId: t.paper, readings: { front: reading.id } }));
    expect((await planned()).lines.find((l) => l.itemId === pantone.id)?.quantity).toBeCloseTo(0.117, 2);
    // A second active ink of the same code: the plate is not asked, and why is said
    const twin = await inT((ctx) => app.get(ItemsService).create(ctx, { itemType: 'ink', name: 'P 289 C' }));
    const second = await planned();
    expect(second.lines.some((l) => l.itemId === pantone.id || l.itemId === twin.id)).toBe(false);
    expect(second.skipped).toContain('PMS 289 C: Pantone 289C and P 289 C are the same ink in the ink master: keep one active (Master › Master Data Check)');
    await inT((ctx) => app.get(ItemsService).setStatus(ctx, twin.id, 0, 'kept twice'));
  });


  test('a side with no PDF has its ink estimated from the sheets at the coverage set (owner 2026-12-12: not a fixed 1 Kg), says so, and is marked estimated', async () => {
    await allProcessInks();
    // The fixed % only (earlier PDFs not used: their own test below)
    await inT((ctx) => app.get(SettingsService).set(ctx, 'production.ink_coverage_from_pdfs', false));
    try {
      const back = (sheets: number) => inT((ctx) => ink().estimate(ctx, { plantId: t.ahd, side: 'back', sheets, paperItemId: t.paper, cut: 2, colours: { c: true, m: false, y: false, k: false, pantoneInkIds: [] } }));
      // The back: 2,600 sheets × 0.1935 m² × 25% × 1.2 g/m² ÷ 1000 = 0.151 Kg of cyan
      const est = await back(2600);
      expect(est.lines.map((l) => [l.itemId, l.quantity, l.estimated])).toEqual([[t.inks.c, 0.151, true]]);
      expect(est.skipped).toContain('The back has no PDF read: its ink is estimated at 25% coverage a colour (System Settings › Production), not measured. Upload the back PDF to work it out');
      // A bigger job asks more: the estimate follows the sheets, and the coverage is a setting
      await inT((ctx) => app.get(SettingsService).set(ctx, 'production.ink_coverage_unread', 50));
      try {
        expect((await back(2600)).lines[0].quantity).toBe(0.302);
        expect((await back(5200)).lines[0].quantity).toBe(0.604);
      } finally {
        await inT((ctx) => app.get(SettingsService).set(ctx, 'production.ink_coverage_unread', 25));
      }
    } finally {
      await inT((ctx) => app.get(SettingsService).set(ctx, 'production.ink_coverage_from_pdfs', true));
    }
  });

  test('a side with no PDF takes the coverage measured on earlier PDFs (owner 2026-12-13): the same product\'s, else the factory\'s, else the setting; said which', async () => {
    await allProcessInks();
    const calc = app.get(InkCalculatorService);
    // The product printed before with a PDF: its back with none is estimated at what its PDFs measured
    const reading = await readPdf(await jobPdf('0 0 0 1 k 0 0 1000 1000 re f'));
    const o = await order({}, { processSide: 'both', back: { colors: { c: true, m: false, y: false, k: false, pantone: false } } });
    await sheetWith(o, { frontInkReadingId: reading.id });
    const own = await inT((ctx) => calc.coverageFor(ctx, null, [o.order.id]));
    expect(own).toMatchObject({ from: 'product' });
    expect(own.readings).toBeGreaterThanOrEqual(1);
    const est = await inT((ctx) => calc.estimate(ctx, { plantId: t.ahd, side: 'back', sheets: 2600, paperItemId: t.paper, cut: 2, colours: { c: true, m: false, y: false, k: false, pantoneInkIds: [] }, orderIds: [o.order.id] }));
    expect(est.skipped).toContain(`The back has no PDF read: its ink is estimated at ${own.pct}% coverage a colour (the average measured on this product's last ${own.readings} PDF${own.readings === 1 ? '' : 's'}), not measured. Upload the back PDF to work it out`);
    // The sheets × their m² × the measured % × the g/m², said on the line
    expect(est.lines[0]?.quantity).toBeGreaterThan(0);
    expect(est.lines[0]?.specification).toContain(`× ${own.pct}% coverage ×`);
    // No order named: the factory's recent PDFs, once it has 5 (fewer: the setting)
    for (let i = 1; i <= 4; i += 1) {
      const more = await readPdf(await jobPdf(`0 0 0 1 k 0 0 ${200 * i} 1000 re f`));
      await sheetWith(await order({ productId: t.product2 }), { frontInkReadingId: more.id });
    }
    expect(await inT((ctx) => calc.coverageFor(ctx, null, []))).toMatchObject({ from: 'factory' });
    await inT((ctx) => app.get(SettingsService).set(ctx, 'production.ink_coverage_from_pdfs', false));
    try {
      expect(await inT((ctx) => calc.coverageFor(ctx, null, [o.order.id]))).toEqual({ pct: 25, from: 'setting', readings: 0 });
    } finally {
      await inT((ctx) => app.get(SettingsService).set(ctx, 'production.ink_coverage_from_pdfs', true));
    }
  });

  test('a back PDF only for a job printed on the back (owner 2026-12-04): refused on a front-only job, new or edited; taken once its SOB prints on the back', async () => {
    const back = (k: boolean) => ({ colors: { c: false, m: false, y: false, k, pantone: false } });
    const reading = await readPdf(await jobPdf('0 0 0 1 k 0 0 1000 1000 re f'));
    const front = await order({}, { processSide: 'front', front: back(true), back: back(false) });
    const words = 'This job prints nothing on the back (no back colour on its SOB): no back PDF. Tick the back colours on the SOB first if the back is printed';
    expect(await refusal(plan([{ artworkId: front.aw, ups: 4, productionQty: front.order.quantity }], { frontInkReadingId: reading.id, backInkReadingId: reading.id }))).toBe(words);
    const sheet = await plan([{ artworkId: front.aw, ups: 4, productionQty: front.order.quantity }], { frontInkReadingId: reading.id });
    expect(await refusal(inT((ctx) => sheets().update(ctx, sheet.id, { backInkReadingId: reading.id })))).toBe(words);
    expect(await refusal(inT((ctx) => sheets().update(ctx, sheet.id, { backImageUrl: 'files/back.pdf' } as never)))).toBe(words);
    // Printed on the back: taken
    const both = await order({ productId: t.product2 }, { processSide: 'both', front: back(true), back: back(true) });
    const ok = await plan([{ artworkId: both.aw, ups: 4, productionQty: both.order.quantity }], { frontInkReadingId: reading.id, backInkReadingId: reading.id });
    expect(ok.backInkReadingId).toBe(reading.id);
  });

  test('a printed side with no PDF read: Complete asks no reason and says nothing (owner 2026-12-24: the ink is what the PDF reads, no rule)', async () => {
    const reading = await readPdf(await jobPdf('0 0 0 1 k 0 0 1000 1000 re f'));
    const o = await order({}, { processSide: 'both', front: { colors: { c: false, m: false, y: false, k: true, pantone: false } }, back: { colors: { c: false, m: false, y: false, k: true, pantone: false } } });
    const sheet = await plan([{ artworkId: o.aw, ups: 4, productionQty: o.order.quantity }], { frontInkReadingId: reading.id });
    await setStatus(o.aw, 'approved');
    const done = await inT((ctx) => sheets().complete(ctx, sheet.id));
    expect(done.status).toBe('complete');
    expect(done.completionWarnings.filter((w: string) => /PDF/.test(w))).toEqual([]);
    // On the screens' form: completed the same, no reason sent
    const screen = await order({ productId: t.product3 }, { processSide: 'front', front: { colors: { c: true, m: false, y: false, k: false, pantone: false } } });
    const plainSheet = await plan([{ artworkId: screen.aw, ups: 4, productionQty: screen.order.quantity }]);
    await setStatus(screen.aw, 'approved');
    const yes = await http().patch(`/compat/admin/job-sheet-preparation/${legacyId(plainSheet.id)}`).set(as('admin')).send({ jobSheetStatus: 'complete' });
    expect([yes.body.status, yes.body.data?.jobSheetStatus]).toEqual([true, 'complete']);
  });


  test('pasting glue on Master › Process Options (owner\'s master-table PDF): a pasting option\'s side seams and its glue item; another kind has none', async () => {
    const admin = as('admin');
    const glue = await inT(async (ctx) => (await app.get(ItemsService).create(ctx, { itemType: 'other', name: 'Pasting glue calc', stockUom: 'Kg' })).id);
    // Saved over the screens' API: so many side seams and its item; another kind has none; a factor out of range refused
    const saved = (await http().post('/compat/admin/pesting').set(admin).send({ name: 'Side+Bottom calc', glueFactor: '2.2', glueItemId: legacyId(glue) }).expect(201)).body.data;
    expect([saved.glueFactor, saved.glueItemName]).toEqual([2.2, 'Pasting glue calc']);
    expect((await http().put(`/compat/admin/pesting/${saved._id ?? saved.id}`).set(admin).send({ glueFactor: 11 })).body.message).toMatch(/The glue is a number of side seams from 0 to 10/);
    expect(await refusal(inT((ctx) => app.get(ProcessOptionsService).create(ctx, { kind: 'coating', name: 'Glued coating calc', glueFactor: 1 })))).toBe('Only a pasting option has a glue');
  });

  test('packing by pack size (Rev3): a product\'s packing item and pieces in one pack on Master › Product; a product learns its row\'s pieces in one pack', async () => {
    const admin = as('admin');
    const box = await inT(async (ctx) => (await app.get(ItemsService).create(ctx, { itemType: 'packing', name: 'Corrugated box calc', stockUom: 'Nos' })).id);
    const url = `/compat/admin/product/${legacyId(t.product)}`;
    const saved = (await http().put(url).set(admin).send({ packingItemId: legacyId(box), piecesPerPack: '300' }).expect(200)).body.data;
    expect([saved.packingItemName, saved.piecesPerPack]).toEqual(['Corrugated box calc', 300]);
    expect((await http().put(url).set(admin).send({ piecesPerPack: 0 })).body.message).toMatch(/The pieces in one pack is a whole number from 1 to 100,000/);
    expect((await http().put(url).set(admin).send({ packingItemId: legacyId(t.paper) })).body.message).toMatch(/is paper: choose the packing item/);
    // A product with no pieces in one pack learns the row's when its sheet completes
    const two = await order({ productId: t.product2, quantity: 2000 });
    const twoSheet = await plan([{ artworkId: two.aw, ups: 4, productionQty: 2000, piecesPerPack: 250 }]);
    await setStatus(two.aw, 'approved');
    expect((await inT((ctx) => sheets().complete(ctx, twoSheet.id, NO_PDF))).status).toBe('complete');
    expect((await inT((ctx) => app.get(ProductsService).get(ctx, t.product2))).piecesPerPack).toBe(250);
  });

  test('a spot with a designer\'s own name is the one Pantone the job names; one not in the master is said and not asked', async () => {
    await allProcessInks();
    const named = await readPdf(await jobPdf('/S0 cs 1 scn 0 0 500 1000 re f', { spots: ['Client Blue'] }));
    const first = await inT((ctx) => ink().plan(ctx, { plantId: t.ahd, sheets: 2600, paperItemId: t.paper, readings: { front: named.id }, namedPantones: [t.inks.pantone] }));
    expect(first.lines.find((l) => l.itemId === t.inks.pantone)?.quantity).toBeGreaterThan(0);
    expect(first.skipped).toContain('Client Blue is taken as Pantone 186 C, the Pantone the job names');

    const two = await readPdf(await jobPdf('/S0 cs 1 scn 0 0 500 1000 re f /S1 cs 1 scn 500 0 500 1000 re f', { spots: ['PANTONE 999 C', 'PANTONE 998 C'] }));
    const second = await inT((ctx) => ink().plan(ctx, { plantId: t.ahd, sheets: 2600, paperItemId: t.paper, readings: { front: two.id }, namedPantones: [t.inks.pantone] }));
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

  test('a paper\'s Paper Type says if it is uncoated (owner 2026-11-22), whatever its quality is called; a paper of another type than its orders\' is said on its Job Sheet', async () => {
    await allProcessInks();
    await inT((ctx) => app.get(SettingsService).set(ctx, 'production.ink_rates', { coatedGsm: 1.2, uncoatedGsm: 2.2, uncoatedQualities: [], spotMinimumKg: 0 }));
    const types = app.get(PaperTypesService);
    const uncoated = await inT((ctx) => types.create(ctx, { name: 'Uncoated Test', uncoated: true }));
    const reading = await readPdf(await jobPdf('0 0 0 1 k 0 0 1000 1000 re f'));
    const plain = await inT((ctx) => ink().plan(ctx, { plantId: t.ahd, sheets: 1000, paperQuality: 'B Grade', paperItemId: t.paper, readings: { front: reading.id } }));
    expect([plain.gsm, plain.paper]).toEqual([1.2, 'coated']);
    // The paper given that type: uncoated, although its quality is in no list
    const had = (await owner.query('select paper_type_id from items where id = $1', [t.paper])).rows[0].paper_type_id;
    await owner.query('update items set paper_type_id = $2 where id = $1', [t.paper, uncoated.id]);
    try {
      const typed = await inT((ctx) => ink().plan(ctx, { plantId: t.ahd, sheets: 1000, paperQuality: 'B Grade', paperItemId: t.paper, readings: { front: reading.id } }));
      expect([typed.gsm, typed.paper]).toEqual([2.2, 'uncoated']);
      // Its Job Sheet: the order is for another paper type than the paper's: said, naming both
      const o = await order();
      const sheet = await plan([{ artworkId: o.aw, ups: 4, productionQty: o.order.quantity }]);
      const orderType = (await owner.query('select pt.name from orders_received o join paper_types pt on pt.id = o.paper_type_id where o.id = $1', [o.order.id])).rows[0]?.name;
      const said = await inT((ctx) => app.get(JobSheetService).paperTypeMismatches(ctx, t.paper, [o.order.id]));
      expect(said).toEqual(orderType ? [expect.stringMatching(new RegExp(`^${o.order.number} is for ${orderType}, but the paper .* is Uncoated Test$`))] : []);
      if (orderType) expect((await inT((ctx) => app.get(JobSheetService).get(ctx, sheet.id))).warnings).toEqual(expect.arrayContaining(said));
    } finally {
      await owner.query('update items set paper_type_id = $2 where id = $1', [t.paper, had]);
    }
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
    await inT((ctx) => sheets().complete(ctx, sheet.id, NO_PDF));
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


  test('the job keeps its typed number on its Job Sheet, once (another case is the same number); none typed, the range', async () => {
    const url = '/compat/admin/job-sheet-preparation';
    const a = await order();
    const made = await http().post(url).set(as('planner')).send({
      plantId: legacyId(t.ahd), paperType: legacyId(t.paperType), artWork: [legacyId(a.aw)], jobPaperSize: '20x30', frontImage: 'https://files.example/front.png', jobCardNo: ' 261030-A ',
      artWorkDetails: [{ artWorkId: legacyId(a.aw), ups: 4, productionQty: a.order.quantity, gsm: 300 }],
    });
    expect([made.status, made.body.data?.jobCardNo]).toEqual([201, '261030-A']);
    const b = await order({ productId: t.product2 });
    const same = await http().post(url).set(as('planner')).send({
      plantId: legacyId(t.ahd), paperType: legacyId(t.paperType), artWork: [legacyId(b.aw)], jobPaperSize: '20x30', frontImage: 'https://files.example/front.png', jobCardNo: '261030-a',
      artWorkDetails: [{ artWorkId: legacyId(b.aw), ups: 4, productionQty: b.order.quantity, gsm: 300 }],
    });
    // Another case is the same number (the current app's rule)
    expect(same.body.message).toBe('Job Sheet number 261030-a is already used');
    expect(await refusal(plan([{ artworkId: b.aw, ups: 4, productionQty: b.order.quantity }], { number: 'not a number!' }))).toMatch(/A Job Sheet number is letters, digits/);
    // Nothing typed: the numbers of the range, as before
    const auto = await plan([{ artworkId: b.aw, ups: 4, productionQty: b.order.quantity }]);
    expect(auto.number).toMatch(/^JS-\d{4}-\d+$/);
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
    // Changed as the form changes it (the batch line's UPS: the row is its lines)
    const changed = again.artWorkDetails.map((d: Record<string, unknown>) => ({ ...d, artWorkBatches: (d.artWorkBatches as Record<string, unknown>[]).map((x) => ({ ...x, ups: 8 })) }));
    expect((await http().put(`${url}/${legacyId(sheet.id)}`).set(as('planner')).send({ artWorkDetails: changed })).status).toBeGreaterThanOrEqual(400);
    const other = await order({ productId: t.product2 });
    expect(await refusal(plan([{ artworkId: other.aw, batches: [{ batchId: randomUUID(), ups: 1, productionQty: 1 }] }]))).toMatch(/is not in batches$/);
  });

  test('a batch number typed on the old app (C-029, not a batch of the order): the form gets the row\'s pending, and a changed row keeps it', async () => {
    const url = '/compat/admin/job-sheet-preparation';
    const o = await order();
    const sheet = await plan([{ artworkId: o.aw, ups: 4, productionQty: o.order.quantity }]);
    const [row] = (await owner.query('select id, ups, production_qty from job_sheet_rows where sheet_id = $1', [sheet.id])).rows;
    await owner.query(`insert into job_sheet_batches (tenant_id, row_id, line_no, batch_id, batch_name, ups, production_qty) values ($1, $2, 1, null, 'C-029', $3, $4)`, [t.tenantId, row.id, row.ups, row.production_qty]);
    const doc = (await http().get(`${url}/${legacyId(sheet.id)}`).set(as('planner'))).body.data;
    // Was 0 pending (so the form allowed only the setting's extra): now the order's, as the save checks the row
    const [line] = doc.artWorkDetails[0].artWorkBatches;
    expect([line.batchName, line.orderQty, line.openingPendingQty, line.pendingQty]).toEqual(['C-029', o.order.quantity, o.order.quantity, 0]);
    // The row changed on the form (its UPS): saved, the typed batch number kept with the new UPS
    const changed = doc.artWorkDetails.map((d: Record<string, unknown>) => ({ ...d, artWorkBatches: (d.artWorkBatches as Record<string, unknown>[]).map((b) => ({ ...b, ups: 6 })) }));
    const saved = await http().put(`${url}/${legacyId(sheet.id)}`).set(as('planner')).send({ artWorkDetails: changed });
    expect([saved.status, saved.body.message]).toEqual([200, 'JobSheetPreparation updated successfully']);
    const after = await inT((ctx) => sheets().get(ctx, sheet.id));
    expect([after.rows[0].ups, after.rows[0].batches.map((b) => [b.name, b.ups, b.productionQty])]).toEqual([6, [['C-029', 6, o.order.quantity]]]);
    // The lone default "Batch 1" on a changed row still goes, as before
    await owner.query(`update job_sheet_batches set batch_name = 'Batch 1' where row_id = (select id from job_sheet_rows where sheet_id = $1)`, [sheet.id]);
    const again = (await http().get(`${url}/${legacyId(sheet.id)}`).set(as('planner'))).body.data;
    const ups8 = again.artWorkDetails.map((d: Record<string, unknown>) => ({ ...d, artWorkBatches: (d.artWorkBatches as Record<string, unknown>[]).map((b) => ({ ...b, ups: 8 })) }));
    expect((await http().put(`${url}/${legacyId(sheet.id)}`).set(as('planner')).send({ artWorkDetails: ups8 })).status).toBe(200);
    expect((await inT((ctx) => sheets().get(ctx, sheet.id))).rows[0].batches).toEqual([]);
  });
});

describe('the Job Sheet as the technical gate (final flow step 5)', () => {
  const complete = (id: string) => inT((ctx) => sheets().complete(ctx, id, NO_PDF));
  /** The SOB's front laminated: what the process asks of it */
  const laminated = async () => {
    const option = await inT((ctx) => app.get(ProcessOptionsService).create(ctx, { kind: 'lamination', name: `Matt ${randomUUID().slice(0, 6)}` }));
    return { front: { colors: { c: true, m: true, y: true, k: true }, laminationIds: [option.id] } };
  };

  test('a repeat order whose die or plate is not in the Tool master is said on the Job Sheet; with them, or as a new design, nothing', async () => {
    const repeat = await order({ artworkKind: 'repeat', artworkNumber: 'PT-DES-9' }, { dieCut: true });
    const sheet = await plan([{ artworkId: repeat.aw, ups: 4, productionQty: 10000 }]);
    const said = async () => (await inT(async (ctx) => sheets().checks(ctx, await sheets().get(ctx, sheet.id)))).filter((w) => /Tool master/.test(w));
    // Plates are tools too (owner 2026-11-19): its printing plate is said as well
    expect(await said()).toEqual([
      `${repeat.order.number}: a repeat order, and no active printing plate for this product or design is in the Tool master (Printing). Enter the one you have, or its step makes a new one`,
      `${repeat.order.number}: a repeat order, and no active offset die for this product or design is in the Tool master (Die-cut). Enter the one you have, or its step makes a new one`,
    ]);
    // Its die and plate entered by its design number: nothing more to say
    await inT((ctx) => app.get(ToolsService).create(ctx, { kind: 'offset_die', code: 'DIE-PT-9', name: 'Pantop 9 die', artworkNumber: 'PT-DES-9', ups: 4 }));
    await inT((ctx) => app.get(ToolsService).create(ctx, { kind: 'printing_plate', code: 'PP-PT-9', name: 'Pantop 9 plates', artworkNumber: 'PT-DES-9', ups: 4 }));
    expect(await said()).toEqual([]);
    const fresh = await order({ productId: t.product2 }, { dieCut: true });
    const sheet2 = await plan([{ artworkId: fresh.aw, ups: 4, productionQty: 10000 }]);
    expect((await inT(async (ctx) => sheets().checks(ctx, await sheets().get(ctx, sheet2.id)))).filter((w) => /Tool master/.test(w))).toEqual([]);
  });

  test('Complete records each row\'s ArtWork revision; a reopen clears it', async () => {
    const a = await order();
    await owner.query('update artworks set current_version = 2 where id = $1', [a.aw]);
    const sheet = await plan([{ artworkId: a.aw, ups: 4, productionQty: 10000 }]);
    expect(sheet.rows[0].artworkRevision).toBeNull();
    await setStatus(a.aw, 'approved');
    const done = await complete(sheet.id);
    expect([done.rows[0].artworkVersion, done.rows[0].artworkRevision]).toEqual([2, 'R02']);
    const back = await inT((ctx) => sheets().reopen(ctx, sheet.id, 'Change'));
    expect([back.rows[0].artworkVersion, back.completionWarnings]).toEqual([null, []]);
  });


  test('a row\'s separated sheet is kept through an edit of the plan, cleared on purpose, audited, and refused in part', async () => {
    const a = await order();
    const cut = { separatedWidthIn: 10, separatedLengthIn: '15', separatedSheetsPerParent: 1 };
    const sheet = await plan([{ artworkId: a.aw, ups: 4, productionQty: 10000, ...cut }]);
    expect(sheet.rows.map((r) => [r.separatedWidthIn, r.separatedLengthIn, r.separatedSheetsPerParent])).toEqual([[10, 15, 1]]);
    const edited = await inT((ctx) => sheets().update(ctx, sheet.id, { rows: [{ artworkId: a.aw, ups: 5, productionQty: 10000 }] }));
    expect([edited.rows[0].ups, edited.rows[0].separatedWidthIn, edited.revision]).toEqual([5, 10, 1]);
    const logged = await owner.query(`select changes from change_log where doc_id = $1 and action = 'update'`, [sheet.id]);
    expect(JSON.stringify(logged.rows.map((r) => r.changes))).toContain('ups');
    const cleared = await inT((ctx) => sheets().update(ctx, sheet.id, { rows: [{ artworkId: a.aw, ups: 5, productionQty: 10000, separatedWidthIn: null, separatedLengthIn: null, separatedSheetsPerParent: null }] }));
    expect(cleared.rows[0].separatedWidthIn).toBeNull();
    expect(JSON.stringify((await owner.query(`select changes from change_log where doc_id = $1 and action = 'update'`, [sheet.id])).rows.map((r) => r.changes))).toContain('separated');
    expect(await refusal(inT((ctx) => sheets().update(ctx, sheet.id, { rows: [{ artworkId: a.aw, ups: 5, productionQty: 10000, separatedWidthIn: 10 }] })))).toMatch(/^Row 1: give the separated sheet's width/);
    expect(await refusal(plan([{ artworkId: (await order({ productId: t.product3 })).aw, ups: 1, productionQty: 10000, separatedWidthIn: 10, separatedLengthIn: 0, separatedSheetsPerParent: 1 }]))).toMatch(/size in inches/);
  });

  test('a PDF bigger than the sheet, a thin plate and a process no material answers warn, stay on record, and never stop Complete', async () => {
    const big = await readPdf(await jobPdf('0 0 0 1 k 0 0 1440 2160 re f /S0 cs 1 scn 0 0 25 25 re f', { size: [1440, 2160], spots: ['Client Tint'] }));
    expect([big.pageWidthIn, big.pageLengthIn]).toEqual([20, 30]);
    const a = await order({}, await laminated());
    const sheet = await plan([{ artworkId: a.aw, ups: 4, productionQty: 10000 }], { frontInkReadingId: big.id });
    const said = await inT(async (ctx) => sheets().checks(ctx, await sheets().get(ctx, sheet.id)));
    expect(said[0]).toBe('The front PDF page is 20 × 30, bigger than one of 2 cut from the 20 × 30 paper. Nothing is cropped: check it with prepress');
    expect(said.join()).toMatch(/Client Tint \(front\) covers only 0\.0\d%/);
    await setStatus(a.aw, 'approved');
    const done = await complete(sheet.id);
    expect(done.status).toBe('complete');
    expect(done.completionWarnings).toEqual(said);
    const logged = await owner.query(`select changes from change_log where doc_id = $1 and action = 'update'`, [sheet.id]);
    expect(JSON.stringify(logged.rows.map((r) => r.changes))).toContain('completionWarnings');
  });

  test('a row\'s pieces in one pack is kept as given, and none is refused', async () => {
    const a = await order();
    const sheet = await plan([{ artworkId: a.aw, ups: 4, productionQty: 10000 }]);
    const row = { artworkId: a.aw, ups: 4, productionQty: 10000 };
    expect((await inT((ctx) => sheets().update(ctx, sheet.id, { rows: [{ ...row, piecesPerPack: 500 }] }))).rows[0].piecesPerPack).toBe(500);
    expect(await refusal(inT((ctx) => sheets().update(ctx, sheet.id, { rows: [{ ...row, piecesPerPack: 0 }] })))).toMatch(/pieces in one pack/);
    expect((await inT((ctx) => sheets().update(ctx, sheet.id, { rows: [{ ...row, piecesPerPack: null }] }))).rows[0].piecesPerPack).toBeNull();
  });

  test('on the screens: the checks read as saved, a completed sheet shows what was said then, and they need the read right', async () => {
    const url = '/compat/admin/job-sheet-preparation';
    // A repeat design whose die is not in the Tool master: said (owner 2026-11-17: no more "add a material rule" here)
    const a = await order({ artworkKind: 'repeat', artworkNumber: `PT-CHK-${randomUUID().slice(0, 6)}` }, { ...(await laminated()), dieCut: true });
    const sheet = await plan([{ artworkId: a.aw, ups: 4, productionQty: 10000 }]);
    const id = legacyId(sheet.id);
    const open = await http().get(`${url}/${id}/checks`).set('Authorization', `Bearer ${t.users.admin.token}`).expect(200);
    expect(open.body.data.warnings.join()).toContain('Tool master');
    expect(open.body.data.warnings.join()).not.toMatch(/material rule/);
    const put = await http().put(`${url}/${id}`).set('Authorization', `Bearer ${t.users.admin.token}`).send({ artWorkDetails: [{ artWorkId: legacyId(a.aw), ups: 4, productionQty: 10000, separatedWidthIn: 10, separatedLengthIn: 15, separatedSheetsPerParent: 1 }] }).expect(200);
    expect(put.body.data.artWorkDetails[0].separatedWidthIn).toBe(10);
    await setStatus(a.aw, 'approved');
    await complete(sheet.id);
    const done = await http().get(`${url}/${id}/checks`).set('Authorization', `Bearer ${t.users.admin.token}`).expect(200);
    expect(done.body.data.warnings.join()).toContain('Tool master');
    // Reopened from the form, which sends every field with the status
    const back = await http().put(`${url}/${id}`).set('Authorization', `Bearer ${t.users.admin.token}`).send({ jobSheetStatus: 'pending', reason: 'a new die is needed', extraNotes: 'A new die', artWorkDetails: [{ artWorkId: legacyId(a.aw), ups: 4, productionQty: 10000, piecesPerPack: 500 }] }).expect(200);
    expect([back.body.data.jobSheetStatus, back.body.data.extraNotes, back.body.data.artWorkDetails[0].piecesPerPack]).toEqual(['pending', 'A new die', 500]);
    await http().get(`${url}/${id}/checks`).expect(401);
  });
});

describe('a document\'s trail on its display page', () => {
  test('where it came from and what was made from it, by page id, and who changed what; only for its readers', async () => {
    const o = await order();
    const sheet = await plan([{ artworkId: o.aw, ups: 4, productionQty: o.order.quantity }]);
    const url = `/compat/admin/documents/${legacyId(o.order.id)}/trail`;
    const res = await http().get(url).set('Authorization', `Bearer ${t.users.admin.token}`).expect(200);
    const { document, flow, history } = res.body.data;
    expect(document).toMatchObject({ _id: legacyId(o.order.id), docType: 'OR', number: o.order.number });
    expect(flow.map((f: { docType: string }) => f.docType)).toEqual(expect.arrayContaining(['SOB', 'JS']));
    expect(flow.find((f: { docType: string }) => f.docType === 'JS')).toMatchObject({ _id: legacyId(sheet.id), number: sheet.number });
    expect(history[0]).toMatchObject({ action: 'create', by: 'admin' });
    // The planner reads Job Sheets, not orders
    await http().get(url).set('Authorization', `Bearer ${t.users.planner.token}`).expect(403);
    await http().get(url).expect(401);
  });
});

describe('coating and lamination worked out like the ink, from the PDF\'s masters (owner 2026-12-10, 2026-12-12)', () => {
  test('a job coated both sides and laminated on the front: varnish and film from Master › Coating & Lamination on the Job Sheet\'s panel; roll widths and drain-back; more sheets ask no dead-load or setup Kg', async () => {
    const made = await inT(async (ctx) => {
      const items = app.get(ItemsService);
      const options = app.get(ProcessOptionsService);
      const standards = app.get(FinishStandardsService);
      const varnish = (await items.create(ctx, { itemType: 'other', name: 'UV gloss varnish', stockUom: 'Kg' })).id;
      const film = (await items.create(ctx, { itemType: 'films', name: 'Thermal gloss BOPP 18 micron', stockUom: 'Kg' })).id;
      const coating = (await options.create(ctx, { kind: 'coating', name: 'UV Gloss calc' })).id;
      const lamination = (await options.create(ctx, { kind: 'lamination', name: 'Gloss Thermal calc' })).id;
      const coat = (await standards.create(ctx, 'coating', { name: 'Full Gloss UV calc', optionIds: [coating], itemId: varnish, coatedGsm: 4.5, uncoatedGsm: 7.5, wastagePct: 5, deadLoadKg: 3 })).id;
      // Worked out in Kg: a film item kept in Nos is refused (it would be asked as so many Nos)
      const rolls = (await items.create(ctx, { itemType: 'films', name: 'BOPP film counted in rolls' })).id;
      await expect(standards.create(ctx, 'film', { name: 'Nos film calc', optionIds: [], filmItemId: rolls, microns: 18, density: 0.96, spoilagePct: 3, setupKg: 1.5 }))
        .rejects.toThrow('BOPP film counted in rolls is kept in Nos: a coating or film is worked out in Kg, so its item is kept in Kg');
      const roll = (await standards.create(ctx, 'film', { name: '18 Mic Thermal Gloss calc', optionIds: [lamination], filmItemId: film, microns: 18, density: 0.96, spoilagePct: 3, setupKg: 1.5 })).id;
      return { varnish, film, coating, lamination, coat, roll };
    });
    const cmyk = { c: true, m: true, y: true, k: true };
    const o = await order({}, { processSide: 'both', front: { colors: cmyk, coatingIds: [made.coating], laminationIds: [made.lamination] }, back: { colors: cmyk, coatingIds: [made.coating] } });
    const sobNo = o.sob.number;
    // 2,600 printing sheets (2,500 + 100), Art Card 20 × 30 in (coated) cut in 2: 0.193548 m² a sheet.
    // Varnish, both sides: 2 × 2,600 × 0.193548 × 4.5 g = 4,529.0232 g, + 5% = 4,755.47 g → 4.756 Kg, + 3 Kg dead-load once
    // Film: 2,600 × 0.193548 × 18 µm × 0.96 = 8,695.72 g, + 3% = 8,956.60 g → 8.957 Kg, + 1.5 Kg setup
    const panelOf = async (paperCut: number) => (await http().post('/compat/admin/job-sheet-preparation/finish-calculate').set(as('planner'))
      .send({ sobNos: [sobNo], sheets: 2500, wastage: 100, paperItemId: legacyId(t.paper), paperCut }).expect(200)).body.data;
    const panel = await panelOf(2);
    expect(panel.lines.map((l: { itemId: string; quantity: number }) => [l.itemId, l.quantity])).toEqual([[legacyId(made.varnish), 7.756], [legacyId(made.film), 10.457]]);
    expect(panel.lines[0].specification).toContain('+ 3 Kg dead-load (pan or duct), once for the job');
    expect(panel.sheetSqm).toBe(0.1935);
    expect(panel.rows.map((r: { side: string; what: string; kg: number }) => [r.side, r.what, r.kg])).toEqual([['front', 'coat', 2.378], ['front', 'film', 8.957], ['back', 'coat', 2.378]]);
    expect(panel.rows[1].how).toContain('× 18 µm × 0.96 g/cm³ ÷ 1000 + 3% spoilage');

    // Roll widths stocked, and the varnish's drain-back: the uncut 20 × 30 in sheet feeds its 508 mm side, so the 520 mm roll (+12 mm)
    await inT(async (ctx) => {
      await app.get(FinishStandardsService).update(ctx, 'film', made.roll, { rollWidthsMm: '635, 520' });
      await app.get(FinishStandardsService).update(ctx, 'coating', made.coat, { drainRecoveryPct: 80 });
    });
    // 2,600 × 0.52 m × 0.762 m × 18 µm × 0.96 = 17,802.27 g, + 3% = 18,336.34 g → 18.337 Kg, + 1.5 setup
    const uncut = await panelOf(1);
    expect(uncut.lines.map((l: { quantity: number }) => l.quantity)).toEqual([12.511, 19.837]);
    expect(uncut.rows.find((r: { what: string }) => r.what === 'film').kg).toBe(18.337);

    // A reprint of 500 sheets (the duct already filled): their varnish and film, no dead-load or setup again
    const plans = await inT(async (ctx) => app.get(FinishCalculatorService).plan(ctx, {
      plantId: t.ahd, sheets: 500, paperItemId: t.paper, cut: 2, withFixed: false, rows: [], readings: {},
      sobs: [{ sobId: o.sob.id, processSide: 'both', front: { colors: cmyk, coatingIds: [made.coating], laminationIds: [made.lamination] } as never, back: { colors: cmyk, coatingIds: [made.coating] } as never }],
    }));
    await inT((ctx) => app.get(FinishStandardsService).update(ctx, 'film', made.roll, { rollWidthsMm: [] }));
    expect(plans.lines.map((l) => l.itemId)).toEqual([made.varnish, made.film]);
    expect(plans.lines.every((l) => !l.specification.includes('once for the job'))).toBe(true);
  });

  test('the masters over the screens\' API: a row keeps its figures, items and options; a figure missing or paper refused; a wet film asks its glue; an option with no row is said on the job', async () => {
    const admin = as('admin');
    const [film, glue, wet, golden] = await inT(async (ctx) => [
      (await app.get(ItemsService).create(ctx, { itemType: 'films', name: 'Gloss BOPP 12 calc', stockUom: 'Kg' })).id,
      (await app.get(ItemsService).create(ctx, { itemType: 'other', name: 'Laminating glue calc', stockUom: 'Kg' })).id,
      (await app.get(ProcessOptionsService).create(ctx, { kind: 'lamination', name: 'Wet Gloss calc' })).id,
      (await app.get(ProcessOptionsService).create(ctx, { kind: 'lamination', name: 'Golden calc' })).id,
    ]);
    const saved = (await http().post('/compat/admin/lamination-film').set(admin).send({ name: '12 Mic Gloss BOPP calc', microns: '12', density: 0.91, spoilagePct: 3, setupKg: 1.5, wetGlueGsm: 13.5, filmItemId: film, glueItemId: glue, optionIds: [wet] }).expect(201)).body.data;
    expect(saved).toMatchObject({ name: '12 Mic Gloss BOPP calc', microns: 12, density: 0.91, spoilagePct: 3, setupKg: 1.5, wetGlueGsm: 13.5, rollWidthsMm: [], filmItemName: 'Gloss BOPP 12 calc', glueItemName: 'Laminating glue calc', options: [{ name: 'Wet Gloss calc' }] });
    const id = saved._id ?? saved.id;
    // The screens send back what they got: their ids
    const again = (await http().put(`/compat/admin/lamination-film/${id}`).set(admin).send({ filmItemId: saved.filmItemId, optionIds: saved.optionIds, setupKg: 2 }).expect(200)).body.data;
    expect(again).toMatchObject({ setupKg: 2, filmItemName: 'Gloss BOPP 12 calc', options: [{ name: 'Wet Gloss calc' }] });
    expect((await http().put(`/compat/admin/lamination-film/${id}`).set(admin).send({ rollWidthsMm: '740, 530 635' }).expect(200)).body.data.rollWidthsMm).toEqual([530, 635, 740]);
    expect((await http().put(`/compat/admin/lamination-film/${id}`).set(admin).send({ rollWidthsMm: '53.5' })).body.message).toMatch(/A roll width is whole mm from 50 to 3000/);
    await http().put(`/compat/admin/lamination-film/${id}`).set(admin).send({ rollWidthsMm: '' }).expect(200);
    expect((await http().put(`/compat/admin/lamination-film/${id}`).set(admin).send({ microns: '' })).body.message).toMatch(/Microns is a number above 0/);
    expect((await http().put(`/compat/admin/lamination-film/${id}`).set(admin).send({ filmItemId: t.paper })).body.message).toMatch(/is paper: a coating or film doesn't use it/);
    expect((await http().post('/compat/admin/coating-standard').set(admin).send({ name: 'No figures calc' })).body.message).toMatch(/g\/m² on coated board is a number above 0/);
    expect((await http().get('/compat/admin/coating-standard').set(admin).expect(200)).body.data.data.map((r: { name: string }) => r.name)).not.toContain('No figures calc');
    await http().put(`/compat/admin/lamination-film/${id}`).set(admin).send({ setupKg: 1.5 }).expect(200);

    const o = await order({}, { processSide: 'both', front: { colors: { c: true }, laminationIds: [wet] }, back: { colors: { c: true }, laminationIds: [golden] } });
    const panel = (await http().post('/compat/admin/job-sheet-preparation/finish-calculate').set(as('planner'))
      .send({ sobNos: [o.sob.number], sheets: 2500, wastage: 100, paperItemId: legacyId(t.paper), paperCut: 2 }).expect(200)).body.data;
    // Film: 2,600 × 0.193548 × 12 × 0.91 = 5,495.21 g, + 3% = 5,660.07 g → 5.661 Kg, + 1.5; glue: 2,600 × 0.193548 × 13.5 = 6,793.53 g → 6.794 Kg
    expect(panel.lines.find((l: { itemId: string }) => l.itemId === legacyId(film))).toMatchObject({ quantity: 7.161, kind: 'lamination' });
    expect(panel.lines.find((l: { itemId: string }) => l.itemId === legacyId(glue))).toMatchObject({ quantity: 6.794, kind: 'lamination' });
    expect(panel.rows.find((r: { what: string }) => r.what === 'glue').how).toContain('× 13.5 g/m² wet glue ÷ 1000');
    expect(panel.notes).toContain('Golden calc (back): no row of Master › Coating & Lamination is for it, so nothing is worked out for it');
  });

  test('a coating the factory calls "No" (93 real bookings) asks no coating step and no material; the booking keeps it', async () => {
    const no = await inT(async (ctx) => (await app.get(ProcessOptionsService).create(ctx, { kind: 'coating', name: 'No' })).id);
    const o = await order({}, { processSide: 'front', front: { colors: { c: true, k: true }, coatingIds: [no] } });
    const panel = (await http().post('/compat/admin/job-sheet-preparation/finish-calculate').set(as('planner'))
      .send({ sobNos: [o.sob.number], sheets: 1000, wastage: 100, paperItemId: legacyId(t.paper), paperCut: 1 }).expect(200)).body.data;
    expect([panel.lines, panel.notes]).toEqual([[], []]);
    const sheet = await plan([{ artworkId: o.aw, ups: 4, productionQty: o.order.quantity }]);
    const asked = (await inT((ctx) => app.get(JobSheetService).askedOperations(ctx, sheet.id))).map((x) => x.operation);
    expect(asked).toContain('printing');
    expect(asked).not.toContain('coating');
    expect((await inT((ctx) => app.get(SobService).get(ctx, o.sob.id))).front?.coatingIds).toEqual([no]);
  });
});

// Step 1 of the manufacturing rebuild (owner 2026-12-24, backend/docs/manufacturing-plan-2026-12-24.md): the Job Plan
describe('the Job Plan made from a completed Job Sheet (manufacturing step 1, PDF tests 01-05)', () => {
  const plans = () => app.get(JobPlanService);
  const steps = (p: { steps: { seq: number; operation: string; after: number[]; yieldPct: number; setupLoss: number }[] }) =>
    p.steps.map(({ seq, operation, after, yieldPct, setupLoss }) => ({ seq, operation, after, yieldPct, setupLoss }));
  /** The route's steps before Packing, then these processes one after another (die_cut: sheets → pieces) */
  const fixedRoute = (route: ReturnType<typeof steps>, then: string[]) => {
    const before = route.filter((x) => x.operation !== 'packing');
    return [...before, ...then.map((operation, i) => ({ seq: before.length + i + 1, operation, after: [before.length + i], yieldPct: 100, setupLoss: 0 }))];
  };

  test('once a sheet; route and quantities from the sheet; a circle refused; incomplete blocks; the maker cannot approve; open, it holds the sheet', async () => {
    await allProcessInks();
    const reading = await readPdf(await jobPdf('0 0 0 1 k 0 0 1000 1000 re f'));
    const black = { colors: { c: false, m: false, y: false, k: true, pantone: false } };
    const o = await order({}, { processSide: 'front', front: black });
    // 10,000 at 4 UPS = 2,500 printing sheets + 100 wastage; paper cut 2
    const sheet = await plan([{ artworkId: o.aw, ups: 4, productionQty: o.order.quantity }], { frontInkReadingId: reading.id });
    expect(await refusal(inT((ctx) => plans().fromJobSheet(ctx, sheet.id), 'maker'))).toMatch(/^JS-\d{4}-0001 is pending: a Job Plan is made from a completed Job Sheet$/);
    await setStatus(o.aw, 'approved');
    await inT((ctx) => sheets().complete(ctx, sheet.id));

    // Pressed twice at the same moment: one plan, the other is told of it
    const both = await Promise.allSettled([1, 2].map(() => inT((ctx) => plans().fromJobSheet(ctx, sheet.id), 'maker')));
    expect(both.filter((x) => x.status === 'rejected').map((x) => (x as PromiseRejectedResult).reason.message)).toEqual([expect.stringMatching(/ already has its plan \(.*\): open it$/)]);
    const made = (both.find((x) => x.status === 'fulfilled') as PromiseFulfilledResult<Awaited<ReturnType<JobPlanService['get']>>>).value;
    // PDF test 01: net 2,500, gross 2,600 with the Job Sheet's wastage; the paper 2,600 ÷ 2
    expect(made).toMatchObject({ number: expect.stringMatching(new RegExp(`^JP-${year()}-0001$`)), status: 'draft', targetQty: 10000, ups: 4, netSheets: 2500, grossSheets: 2600, printingSheets: 2600, paperSheets: 1300 });
    // The paper is cut first (1,300 paper sheets cut in 2), then printed
    // In house or outside and the machine or job worker are the floor's, when a step starts (owner 2026-12-24)
    expect(Object.keys(made.steps[0]).filter((k) => ['allowed', 'mode', 'machineId'].includes(k))).toEqual([]);
    expect(made.steps.slice(0, 2)).toMatchObject([{ seq: 1, operation: 'sheeting', after: [], inQty: 1300, inUnit: 'paper sheets', outQty: 2600 }, { seq: 2, operation: 'printing', after: [1], inQty: 2600, inUnit: 'sheets' }]);
    expect(made.lines.find((l) => l.kind === 'board')).toMatchObject({ itemId: t.paper, quantity: 1300, unit: 'sheets', status: 'complete' });
    // PDF test 02: the ink from the PDF read (black solid on the whole page), never typed
    const k = made.lines.find((l) => l.kind === 'ink');
    expect(k).toMatchObject({ itemId: t.inks.k, unit: 'Kg', status: 'complete' });
    expect(k?.quantity).toBeGreaterThan(0);
    expect((await inT((ctx) => app.get(DocumentService).flow(ctx, made.id))).filter((f) => f.depth === -1).map((f) => [f.id, f.relation])).toEqual([[sheet.id, 'planned_as']]);
    // Once a sheet: the second is refused, naming the first
    expect(await refusal(inT((ctx) => plans().fromJobSheet(ctx, sheet.id)))).toMatch(new RegExp(`^JS-\\d{4}-0001 already has its plan \\(.*JP-${year()}-0001\\): open it$`));

    // The SOB asks Packing but no step that makes pieces: the route says so and the plan is not approved
    expect(made.routeProblems).toEqual(['Packing takes pcs but comes after Printing, which gives sheets']);
    expect(made.blockers).toContain('Packing takes pcs but comes after Printing, which gives sheets');
    const route = steps(made);

    // PDF test 04: a route that goes round in a circle is refused, and nothing is saved
    const fixed = fixedRoute(route, ['die_cut', 'pasting', 'packing']);
    const circle = fixed.map((x) => (x.seq === 1 ? { ...x, after: [fixed.length] } : x));
    expect(await refusal(inT((ctx) => plans().update(ctx, made.id, { steps: circle }), 'maker'))).toMatch(/^The route goes round in a circle: (\w[^→]*) → .*Packing → \1$/);
    expect(steps(await inT((ctx) => plans().get(ctx, made.id)))).toEqual(route);

    // PDF test 05 / exception 12: a line with what it needs missing is Incomplete (never 0) and blocks the approval
    const packed = await inT((ctx) => plans().update(ctx, made.id, { steps: fixed }), 'maker');
    expect([packed.routeProblems, packed.calcStatus]).toEqual([[], 'incomplete']);
    const gaps = ['the SOB names no pasting option', 'the SOB\'s size has no height (L x W x H in mm)'];
    expect(packed.lines.find((l) => l.kind === 'glue')).toMatchObject({ quantity: null, status: 'incomplete', missing: gaps });
    expect(packed.blockers).toContain(`Glue: ${gaps.join('; ')}`);
    // Packing stays a step, with no material (owner 2026-12-24: packing material is not managed in the platform)
    const back = await inT((ctx) => plans().update(ctx, made.id, { steps: fixedRoute(route, ['die_cut', 'packing']) }), 'maker');
    expect([back.steps.at(-1)?.operation, back.lines.map((l) => l.kind)]).toEqual(['packing', ['board', 'ink']]);
    expect([back.calcStatus, back.blockers]).toEqual(['complete', ['The one who made the plan cannot approve it']]);

    // The maker cannot approve their own plan (unless the setting allows it); another user with the right can
    expect(await refusal(inT((ctx) => plans().approve(ctx, made.id), 'maker'))).toBe(`${made.number} cannot be approved: The one who made the plan cannot approve it`);
    const approved = await inT((ctx) => plans().approve(ctx, made.id));
    expect([approved.status, approved.approvedBy]).toEqual(['approved', t.users.admin.id]);
    expect(await refusal(inT((ctx) => plans().update(ctx, made.id, { notes: 'later' })))).toBe(`${made.number} is approved: only a draft plan is changed`);

    // Open, the plan holds its sheet: the sheet is not reopened under it
    expect(await refusal(inT((ctx) => sheets().reopen(ctx, sheet.id, 'change the UPS')))).toMatch(new RegExp(`${made.number} \\(approved\\) is still open`));
    expect(await refusal(inT((ctx) => plans().cancel(ctx, made.id, 'no')))).toBe('Say why it is cancelled (at least 5 characters)');
    expect((await inT((ctx) => plans().cancel(ctx, made.id, 'the UPS changes'))).status).toBe('cancelled');
    // Cancelled, the sheet takes a new plan, or is reopened once that one is cancelled too
    const again = await inT((ctx) => plans().fromJobSheet(ctx, sheet.id), 'maker');
    expect(again.number).toMatch(new RegExp(`^JP-${year()}-0002$`));
    await inT((ctx) => plans().cancel(ctx, again.id, 'the UPS changes'));
    expect((await inT((ctx) => sheets().reopen(ctx, sheet.id, 'change the UPS'))).status).toBe('pending');
  });

  test('what the old Job Card had, on the plan (owner 2026-12-26): the job\'s details, extra sheets / paper cut / trim waste, stock and short, print, process Excel, the list\'s report; the order is locked by its Work Order', async () => {
    await allProcessInks();
    const reading = await readPdf(await jobPdf('0 0 0 1 k 0 0 1000 1000 re f'));
    const o = await order({}, { processSide: 'front', front: { colors: { c: false, m: false, y: false, k: true, pantone: false } } });
    const sheet = await plan([{ artworkId: o.aw, ups: 4, productionQty: o.order.quantity }], { frontInkReadingId: reading.id });
    await setStatus(o.aw, 'approved');
    await inT((ctx) => sheets().complete(ctx, sheet.id));
    const made = await inT((ctx) => plans().fromJobSheet(ctx, sheet.id), 'maker');
    const url = `/compat/admin/job-plan/${legacyId(made.id)}`;
    const save = (body: object) => http().put(url).set(as('maker')).send(body);
    const bytes = (path: string) => http().get(path).set(as('maker')).buffer(true).parse((r, done) => { const c: Buffer[] = []; r.on('data', (x) => c.push(x)); r.on('end', () => done(null, Buffer.concat(c))); });

    let v = (await http().get(url).set(as('maker'))).body.data;
    expect(v).toMatchObject({ extraSheets: 100, trimWaste: null, job: { jobTypeWord: expect.stringMatching(/^(New|Repeat) Job$/), sheetSizeIn: '20 x 30', sheetSizeCm: '50.8 x 76.2', front: { colours: ['K'], printingPlates: 1 }, back: { used: false } } });
    expect(v.job.products).toHaveLength(1);
    expect(v.stock).toHaveLength(v.lines.length);
    // Stock and short against the plant's free stock: the board short by all of it, then by none
    const board = v.lines.findIndex((l: { kind: string }) => l.kind === 'board');
    const before = v.stock[board];
    expect(before.short).toBe(Math.max(0, 1300 - before.inStock));
    await inT((ctx) => app.get(StockLedgerService).post(ctx, { lines: [{ movementType: 'opening', itemId: t.paper, storageLocationId: t.store, quantity: 1000, rate: 2 }] }));
    v = (await http().get(url).set(as('maker'))).body.data;
    expect([v.stock[board].inStock, v.stock[board].short]).toEqual([before.inStock + 1000, Math.max(0, 1300 - before.inStock - 1000)]);

    // Saved: 200 extra and a cut of 4: 2,700 job sheets, 675 paper sheets, all worked out again
    const saved = await save({ extraSheets: 200, paperCut: 4, trimWaste: ' 5 mm ' });
    expect(saved.body.data).toMatchObject({ extraSheets: 200, paperCut: 4, trimWaste: '5 mm', grossSheets: 2700, printingSheets: 2700, paperSheets: 675 });
    expect(saved.body.data.lines[board].quantity).toBe(675);
    for (const [body, words] of [[{ extraSheets: -1 }, /extra sheets/], [{ extraSheets: 1.5 }, /extra sheets/], [{ paperCut: 0 }, /paper cut/], [{ trimWaste: 'x'.repeat(21) }, /at most 20/]] as const) {
      const bad = await save(body);
      expect(bad.status).toBeGreaterThanOrEqual(400);
      expect(bad.body.message).toMatch(words);
    }
    // The cut's picture goes with its number (owner 2026-12-26): one of its pieces only, cleared with another number, told to the cutter
    expect((await save({ paperCut: 3, paperCutPattern: '3rows' })).body.data).toMatchObject({ paperCut: 3, paperCutPattern: '3rows', paperSheets: 900 });
    expect((await save({ paperCutPattern: '2x2' })).body.message).toBe('That cut gives 4 pieces, not 3');
    expect((await save({ paperCutPattern: 'zigzag' })).body.message).toBe('Choose one of the paper cut pictures');
    expect((await inT((ctx) => app.get(JobDetailsService).sheetPlan(ctx, made.id))).paperCutWords).toBe('3 (horizontal)');
    expect((await save({ paperCut: 4 })).body.data).toMatchObject({ paperCut: 4, paperCutPattern: null, paperSheets: 675 });
    expect((await inT((ctx) => plans().get(ctx, made.id))).printingSheets).toBe(2700);
    // Counted by each step's losses, the extra sheets are not typed
    await owner.query(`update job_plans set allowance = 'steps' where id = $1`, [made.id]);
    expect((await save({ extraSheets: 300 })).body.message).toMatch(/counts losses by each step/);
    await owner.query(`update job_plans set allowance = $2 where id = $1`, [made.id, made.allowance]);

    // A draft is not printed; approved, it is, and the Excel of its processes comes
    expect((await http().get(`${url}/pdf`).set(as('maker'))).status).toBe(409);
    await inT(async (ctx) => plans().update(ctx, made.id, { steps: fixedRoute(steps(await plans().get(ctx, made.id)), ['die_cut', 'packing']) }), 'maker');
    // The paper cut in 4 needs its cutting step: off the route, the plan is not approved
    const cutFirst = steps(await inT((ctx) => plans().get(ctx, made.id)));
    const uncut = await inT((ctx) => plans().update(ctx, made.id, { steps: cutFirst.filter((x) => x.operation !== 'sheeting').map((x, i) => ({ ...x, seq: i + 1, after: i ? [i] : [] })) }), 'maker');
    expect(uncut.blockers).toContain('The paper is cut in 4: add Sheeting to the route');
    await inT((ctx) => plans().update(ctx, made.id, { steps: cutFirst }), 'maker');
    await inT((ctx) => plans().approve(ctx, made.id));
    const pdf = await bytes(`${url}/pdf`);
    expect([pdf.status, (pdf.body as Buffer).subarray(0, 5).toString()]).toEqual([200, '%PDF-']);
    const excel = await bytes(`${url}/process-excel`);
    expect([excel.status, (excel.body as Buffer).subarray(0, 2).toString()]).toEqual([200, 'PK']);

    // The list: found by the customer, by the day it was made; its report
    const today = localToday('Asia/Kolkata');
    const client = v.job.clientName as string;
    const listed = async (q: string) => (await http().get(`/compat/admin/job-plan?${q}`).set(as('maker'))).body.data;
    const rowsOf = (d: { data?: unknown[] } | unknown[]) => (Array.isArray(d) ? d : d.data ?? []) as { number: string; clientName: string; sobNumber: string }[];
    expect(rowsOf(await listed(`search=${encodeURIComponent(client)}&from=${today}&to=${today}`)).find((r) => r.number === made.number)).toMatchObject({ clientName: client, sobNumber: expect.stringMatching(/SOB/) });
    expect(rowsOf(await listed(`from=${addDays(today, 1)}`))).toEqual([]);
    expect((await http().get('/compat/admin/job-plan?from=2026-02-31').set(as('maker'))).body.message).toBe('From is a date (YYYY-MM-DD)');
    const report = await bytes(`/compat/admin/job-plan/export?from=${today}`);
    expect([report.status, (report.body as Buffer).subarray(0, 2).toString()]).toEqual([200, 'PK']);
    expect((await http().get(`${url}/whole`).set(as('store'))).status).toBe(403);

    // On to the Work Order: the same details and the plan's sheets, its print, the whole job
    const wo = await inT((ctx) => app.get(WorkOrderService).fromJobPlan(ctx, made.id), 'maker');
    const woUrl = `/compat/admin/work-order/${legacyId(wo.id)}`;
    expect((await http().get(`${woUrl}/details`).set(as('maker'))).body.data).toMatchObject({ sheetSizeIn: '20 x 30', front: { colours: ['K'] }, plan: { paperCut: 4, paperSheets: 675, extraSheets: 200, printingSheets: 2700, trimWaste: '5 mm' } });
    const woPdf = await bytes(`${woUrl}/pdf`);
    expect([woPdf.status, (woPdf.body as Buffer).subarray(0, 5).toString()]).toEqual([200, '%PDF-']);
    // Its MR says what is held and issued from here: no stock figures on the plan
    expect((await http().get(url).set(as('maker'))).body.data.stock).toBeNull();
    const whole = (await http().get(`${woUrl}/whole`).set(as('maker'))).body.data;
    expect(whole.progress.steps.slice(0, 3).map((s: { key: string; percent: number }) => [s.key, s.percent])).toEqual([['job_plan', 100], ['work_order', 100], ['material', 0]]);
    expect(whole.progress.percent).toBeLessThan(100);
    expect(whole.documents.map((d: { label: string }) => d.label)).toEqual(expect.arrayContaining([wo.number]));

    // The order is not edited under its Work Order
    expect(await refusal(inT((ctx) => app.get(OrdersService).update(ctx, o.order.id, { comment: 'late change' } as never)))).toBe(`The order can't be edited once its Work Order is made (${o.order.number}: ${wo.number})`);
  });

  test('an older sheet of several products: the UPS together; no packing material even with the product\'s box set; the maker may approve when the setting says so', async () => {
    await allProcessInks();
    const reading = await readPdf(await jobPdf('0 0 0 1 k 0 0 1000 1000 re f'));
    const black = { colors: { c: false, m: false, y: false, k: true, pantone: false } };
    const o = await order({}, { processSide: 'front', front: black });
    const sheet = await plan([{ artworkId: o.aw, ups: 4, productionQty: 10000 }], { frontInkReadingId: reading.id });
    await setStatus(o.aw, 'approved');
    await inT((ctx) => sheets().complete(ctx, sheet.id));
    // An older (before 2026-12-02) sheet with a second product on it, 2 UPS of 5,000
    const p = await order({ productId: t.product2, quantity: 5000 }, { processSide: 'front', front: black });
    const [row] = (await owner.query('select * from job_sheet_rows where sheet_id = $1', [sheet.id])).rows;
    const cols = Object.keys(row).filter((c) => c !== 'id');
    const vals = cols.map((c) => ({ line_no: 2, order_id: p.order.id, sob_id: p.sob.id, artwork_id: p.aw, ups: 2, production_qty: 5000 } as Record<string, unknown>)[c] ?? row[c]);
    await owner.query(`insert into job_sheet_rows (${cols.join(', ')}) values (${cols.map((_, i) => `$${i + 1}`).join(', ')})`, vals);
    const box = await inT((ctx) => app.get(ItemsService).create(ctx, { itemType: 'packing', name: 'Corrugated box 5 ply' }));
    await owner.query('update products set packing_item_id = $1, pieces_per_pack = 100 where id = any($2)', [box.id, [t.product, t.product2]]);

    const made = await inT((ctx) => plans().fromJobSheet(ctx, sheet.id), 'maker');
    // 15,000 pieces at 6 UPS a sheet: net 2,500 of the sheet's 2,600 gross
    expect(made).toMatchObject({ targetQty: 15000, ups: 6, netSheets: 2500, grossSheets: 2600 });
    const packed = await inT((ctx) => plans().update(ctx, made.id, { steps: fixedRoute(steps(made), ['die_cut', 'packing']) }), 'maker');
    expect([packed.calcStatus, packed.lines.some((l) => (l.kind as string) === 'packing')]).toEqual(['complete', false]);
    await inT((ctx) => app.get(SettingsService).set(ctx, MAKER_MAY_APPROVE, true, { plantId: t.ahd }));
    expect((await inT((ctx) => plans().approve(ctx, made.id), 'maker')).status).toBe('approved');
  });
});

// Step 2 of the manufacturing rebuild (owner 2026-12-24, the 40-page PDF pages 4, 16, 21, 24): the Work Order and its one MR
describe('the Work Order made once from an approved Job Plan, with its process orders and one MR (manufacturing step 2, PDF tests 06-08)', () => {
  const plans = () => app.get(JobPlanService);
  const orders = () => app.get(WorkOrderService);
  const mrs = () => app.get(MrService);

  /** A completed one-product sheet (10,000 at 4 UPS, black from its PDF) and its plan, route Sheeting → Printing → Die cut → Packing */
  const approvedPlan = async (orderInput: Partial<OrderInput> = {}) => {
    await allProcessInks();
    const reading = await readPdf(await jobPdf('0 0 0 1 k 0 0 1000 1000 re f'));
    const o = await order(orderInput, { processSide: 'front', front: { colors: { c: false, m: false, y: false, k: true, pantone: false } } });
    const n1 = o.order.batches.length;
    const sheet = await plan([n1 ? { artworkId: o.aw, batches: o.order.batches.map((b) => ({ batchId: b.id, ups: 4 / n1, productionQty: b.quantity })) } : { artworkId: o.aw, ups: 4, productionQty: o.order.quantity }], { frontInkReadingId: reading.id });
    await setStatus(o.aw, 'approved');
    await inT((ctx) => sheets().complete(ctx, sheet.id));
    const made = await inT((ctx) => plans().fromJobSheet(ctx, sheet.id), 'maker');
    const route = made.steps.filter((x) => x.operation !== 'packing').map(({ seq, operation, after, yieldPct, setupLoss }) => ({ seq, operation, after, yieldPct, setupLoss }));
    const n = route.length;
    await inT((ctx) => plans().update(ctx, made.id, { steps: [...route, { seq: n + 1, operation: 'die_cut', after: [n], yieldPct: 100, setupLoss: 0 }, { seq: n + 2, operation: 'packing', after: [n + 1], yieldPct: 100, setupLoss: 0 }] }), 'maker');
    return { o, sheet, plan: made };
  };

  test('made once from an approved plan; need-by proposed; process orders without machine; one MR with every line, no stock; sent, cancelled, made again', async () => {
    const { o, plan: draft } = await approvedPlan();
    // PDF test 05: an Incomplete line keeps the plan a draft, and a draft plan makes no work order (nothing is left behind)
    expect(await refusal(inT((ctx) => orders().fromJobPlan(ctx, draft.id), 'maker'))).toBe(`${draft.number} is draft: a work order is made from an approved Job Plan`);
    expect((await owner.query('select count(*)::int as n from work_orders')).rows[0].n).toBe(0);
    const p = await inT((ctx) => plans().approve(ctx, draft.id));

    // PDF test 07: due day 8 with 7 standard production days → the material is needed by day 1
    const today = localToday('Asia/Kolkata');
    await owner.query('update orders_received set order_date = $1, etc_days = 8 where id = $2', [today, o.order.id]);
    expect((await inT((ctx) => app.get(SettingsService).get<number>(ctx, STANDARD_PRODUCTION_DAYS))).value).toBe(7);
    const wo = await inT((ctx) => orders().fromJobPlan(ctx, p.id), 'maker');
    expect(wo).toMatchObject({
      number: expect.stringMatching(new RegExp(`^WO-${year()}-0001$`)), status: 'created', jobPlanNumber: p.number, targetQty: 10000,
      dueDate: addDays(today, 8), needBy: addDays(today, 1), needByProposed: addDays(today, 1), standardDays: 7, priority: 'normal',
    });
    expect(wo.needByHow).toBe(`due ${addDays(today, 8)} less 7 standard production days = ${addDays(today, 1)}`);
    expect((await inT((ctx) => app.get(DocumentService).flow(ctx, wo.id))).filter((f) => f.depth === -1).map((f) => [f.id, f.relation])).toEqual([[p.id, 'made_as']]);
    // One process order a route step, as planned; machine, shift and operator empty until scheduling
    expect(wo.operations.map((x) => [x.seq, x.operation, x.inQty, x.outQty])).toEqual(p.steps.map((x) => [x.seq, x.operation, x.inQty, x.outQty]));
    expect(wo.operations.every((x) => x.machine === null && x.shift === null && x.operator === null)).toBe(true);
    // PDF test 08: one MR, a draft, with every line of the plan, needed by the need-by date; status only, no stock figure
    expect(wo.mr).toMatchObject({ number: expect.stringMatching(/^MR-/), status: 'draft', requiredBy: addDays(today, 1) });
    expect(wo.mr?.lines.map((l) => [l.itemId, l.quantity, l.status])).toEqual(p.lines.map((l) => [l.itemId, l.quantity, 'Open']));
    expect(Object.keys(wo.mr?.lines[0] ?? {}).filter((k) => /stock|available|free|projected/i.test(k))).toEqual([]);
    // Procurement's MR lists name the work order's SOB and customer (MrJobHooks.describe)
    const told = (await inT((ctx) => app.get(MrJobHooks).describe(ctx, [{ id: wo.id, docType: 'WO' }]))).get(wo.id);
    expect([told?.sobNumbers, told?.customers.length]).toEqual([[o.sob.number], 1]);

    // PDF test 06: once a plan; the second press names the first (the screen opens it)
    expect(await refusal(inT((ctx) => orders().fromJobPlan(ctx, p.id)))).toBe(`${p.number} already has its work order (${wo.number}): open it`);
    expect(await inT((ctx) => orders().liveOf(ctx, p.id))).toEqual({ id: wo.id, number: wo.number });
    // Open, it holds its plan
    expect(await refusal(inT((ctx) => plans().cancel(ctx, p.id, 'the UPS changes')))).toBe(`Can't cancel ${p.number}: ${wo.number} (created), ${wo.mr?.number} (draft) are still open. Deal with them first.`);
    // One MR a work order, as its plan says: a second MR, or a line changed, is refused
    const mrId = wo.mr?.id as string;
    expect(await refusal(inT((ctx) => mrs().create(ctx, { mrType: 'job', plantId: t.ahd, jobDocId: wo.id, lines: [{ itemId: t.paper, quantity: 1300 }] })))).toBe(`${wo.number} has its MR already: one MR a work order`);
    const board = p.lines.find((l) => l.kind === 'board');
    expect(await refusal(inT((ctx) => mrs().update(ctx, mrId, { lines: (wo.mr?.lines ?? []).map((l) => ({ id: l.id, itemId: l.itemId, quantity: l.itemId === board?.itemId ? 1400 : l.quantity })) }))))
      .toBe(`${wo.number}'s MR asks what its plan says (a change is a new plan): ${board?.itemName} is 1400, the plan says 1300`);

    // The need-by date: another than proposed keeps its reason, never after the due date; the draft MR follows
    expect(await refusal(inT((ctx) => orders().update(ctx, wo.id, { needBy: addDays(today, 3) }), 'maker'))).toBe(`Say why the material is needed by ${addDays(today, 3)}, not ${addDays(today, 1)} as proposed (at least 5 characters)`);
    expect(await refusal(inT((ctx) => orders().update(ctx, wo.id, { needBy: addDays(today, 9), needByReason: 'late board' }), 'maker'))).toBe(`The material need-by date can't be after the due date (${addDays(today, 8)})`);
    const moved = await inT((ctx) => orders().update(ctx, wo.id, { needBy: addDays(today, 3), needByReason: 'press booked till then', priority: 'urgent' }), 'maker');
    expect([moved.needBy, moved.needByReason, moved.priority, moved.mr?.requiredBy]).toEqual([addDays(today, 3), 'press booked till then', 'urgent', addDays(today, 3)]);
    expect((await inT((ctx) => mrs().get(ctx, mrId))).urgency).toBe('critical');

    // Sent to procurement (PDF page 4 step 05): Material pending; then it is not changed here
    const sent = await inT((ctx) => orders().sendMr(ctx, wo.id), 'maker');
    expect(sent.status).toBe('material_pending');
    expect(sent.mr?.status).not.toBe('draft');
    expect(await refusal(inT((ctx) => orders().update(ctx, wo.id, { notes: 'later' })))).toBe(`${wo.number} is material pending: it is changed only while it is Created`);
    // Its priority still follows a customer's call
    expect((await inT((ctx) => orders().update(ctx, wo.id, { priority: 'high' }), 'maker')).priority).toBe('high');
    // The MR cancelled: Created again; its page makes the MR again
    await inT((ctx) => mrs().cancel(ctx, mrId, 'wrong board grade'));
    const back = await inT((ctx) => orders().get(ctx, wo.id));
    expect([back.status, back.mr, back.cancelledMrs.map((m) => m.id)]).toEqual(['created', null, [mrId]]);
    const again = await inT((ctx) => orders().remakeMr(ctx, wo.id), 'maker');
    expect([again.mr?.status, again.mr?.requiredBy, again.mr?.lines.length]).toEqual(['draft', addDays(today, 3), p.lines.length]);
    expect(await refusal(inT((ctx) => orders().remakeMr(ctx, wo.id)))).toBe(`${wo.number} has its MR (${again.mr?.number}): open it`);

    // Cancelled with a reason, its draft MR with it; the plan then takes a new one, unless the order is on hold
    expect(await refusal(inT((ctx) => orders().cancel(ctx, wo.id, 'no')))).toBe('Say why it is cancelled (at least 5 characters)');
    const cancelled = await inT((ctx) => orders().cancel(ctx, wo.id, 'customer moved the date'));
    expect(cancelled.status).toBe('cancelled');
    expect((await inT((ctx) => mrs().get(ctx, again.mr?.id as string))).status).toBe('cancelled');
    await owner.query('update orders_received set held_at = now(), held_by = $1, hold_reason = $2 where id = $3', [t.users.admin.id, 'payment due', o.order.id]);
    expect(await refusal(inT((ctx) => orders().fromJobPlan(ctx, p.id)))).toMatch(/^.+ is on hold: resume it first$/);
    await owner.query('update orders_received set held_at = null, held_by = null, hold_reason = null where id = $1', [o.order.id]);
    expect((await inT((ctx) => orders().fromJobPlan(ctx, p.id))).number).toMatch(new RegExp(`^WO-${year()}-0002$`));
  });

  test('Ready to schedule once its MR is approved; each MR line says how it stands; released operation by operation, each with its own checks; no issue before release, not even a draft', async () => {
    const { plan: draft } = await approvedPlan();
    const p = await inT((ctx) => plans().approve(ctx, draft.id));
    const wo = await inT((ctx) => orders().fromJobPlan(ctx, p.id), 'maker');
    expect(await refusal(inT((ctx) => orders().markReady(ctx, wo.id)))).toBe(`${wo.number} is created: only a work order waiting for material is made ready to schedule`);
    const sent = await inT((ctx) => orders().sendMr(ctx, wo.id), 'maker');
    const mrId = sent.mr?.id as string;
    expect(sent.readyWhy).toEqual([`${sent.mr?.number} is pending approval`]);
    expect(await refusal(inT((ctx) => orders().markReady(ctx, wo.id)))).toBe(`${wo.number} is not ready to schedule: ${sent.mr?.number} is pending approval`);

    // Approved with no stock: nothing held, nothing coming: the board is Decided (not sent for an RFQ yet), the ink, a floor
    // item, waits on the Buying List; the work order may be scheduled now (owner 2026-12-24: planning starts once the MR is
    // approved; each operation's own material is checked at its release)
    const admin = await app.get(AuthService).principal(t.users.admin.token);
    const lines = sent.mr?.lines ?? [];
    await inT((ctx) => mrs().review(ctx, admin, mrId, lines.map((l) => ({ lineId: l.id, decision: 'approve' as const }))));
    const decided = await inT((ctx) => orders().get(ctx, wo.id));
    expect(decided.mr?.lines.map((l) => l.status)).toEqual(['Decided', 'On Buying List']);
    expect(decided.readyWhy).toEqual([]);
    await inT(async (ctx) => mrs().sendForRfq(ctx, admin, mrId, [lines[0].id]));
    expect((await inT((ctx) => orders().get(ctx, wo.id))).mr?.lines[0].status).toBe('Sent for RFQ');

    // No issue to it before its release, refused already when the issue slip is drafted
    expect(await refusal(inT((ctx) => app.get(MaterialIssueService).create(ctx, { mrId, issuedTo: t.users.admin.id, lines: [{ mrLineId: lines[0].id, quantity: 1, storageLocationId: t.store }] }, admin))))
      .toBe(`${sent.mr?.number} is for ${wo.number}: material is issued once the work order is released`);

    // The stock comes in: the first line part held, then all; then Ready to schedule, and Material pending again when its MR is cancelled
    const post = (itemId: string, quantity: number) => inT((ctx) => app.get(StockLedgerService).post(ctx, { lines: [{ movementType: 'opening', itemId, storageLocationId: t.store, quantity, rate: 10 }] }));
    await post(lines[0].itemId, lines[0].quantity / 2);
    expect((await inT((ctx) => orders().get(ctx, wo.id))).mr?.lines[0].status).toBe('Part reserved');
    await post(lines[0].itemId, lines[0].quantity / 2);
    for (const l of lines.slice(1)) await post(l.itemId, l.quantity);
    const held = await inT((ctx) => orders().get(ctx, wo.id));
    expect([held.mr?.lines.map((l) => l.status), held.readyWhy]).toEqual([lines.map(() => 'Fully reserved'), []]);
    // Tooling Requests: its sheet's printing plate is to request; raised (its Process Approval step), it is in the works
    const mine = async () => (await inT((ctx) => orders().tooling(ctx, {}))).data.filter((r) => r.woId === wo.id);
    const before = await mine();
    expect(before.map((r) => [r.kind, r.state, r.word])).toContainEqual(['printing_plate', 'not_requested', 'Not requested']);
    expect((await inT((ctx) => orders().tooling(ctx, { tab: 'to_request' }))).data.some((r) => r.woId === wo.id && r.kind === 'printing_plate')).toBe(true);
    await inT((ctx) => app.get(ProcessStepsService).makeFromSheet(ctx, { jobSheetId: held.jobSheetId, kind: 'printing_plate' }));
    const plate = (await mine()).find((r) => r.kind === 'printing_plate');
    expect([plate?.state, plate?.word, plate?.stepNumber]).toEqual(['requested', 'Requested: not sent to the vendor yet', expect.any(String)]);
    expect((await inT((ctx) => orders().toolingCounts(ctx))).in_progress).toBeGreaterThanOrEqual(1);
    const ready = await inT((ctx) => orders().markReady(ctx, wo.id), 'maker');
    expect([ready.status, ready.readyWhy]).toEqual(['ready_to_schedule', []]);
    expect(await refusal(inT((ctx) => orders().markReady(ctx, wo.id)))).toBe(`${wo.number} is ready to schedule: only a work order waiting for material is made ready to schedule`);

    // ---- The Schedule Board (PDF pages 6, 20, 22): machine and shift by the planner, in route order, a slot exclusive
    const board = () => app.get(ScheduleService);
    const [op1, op2] = ready.operations;
    expect([op1.operation, op2.operation]).toEqual(['sheeting', 'printing']);
    const tomorrow = addDays(localToday('Asia/Kolkata'), 1);
    const shift = async (name: string, from: string, to: string) => (await owner.query('insert into shifts (tenant_id, plant_id, name, starts_at, ends_at) values ($1, $2, $3, $4, $5) returning id', [t.tenantId, t.ahd, name, from, to])).rows[0].id as string;
    const machine = (code: string, name: string, kind: string, speed?: number) => inT((ctx) => app.get(MachinesService).create(ctx, { code, name, plantId: t.ahd, operationKinds: [kind], ...(speed ? { speedPerHour: speed, makeReadyMinutes: 15 } : {}), ...(kind === 'printing' ? { maxColours: 4 } : {}) }));
    const cutter = await machine('SCH-1', 'Schedule Cutter', 'sheeting', 10000);
    const slow = await machine('SCH-2', 'Cutter With No Speed', 'sheeting');
    const printer = await machine('SCH-3', 'Schedule Press', 'printing', 10000);
    expect(await refusal(inT((ctx) => board().place(ctx, wo.id, op1.seq, { mode: 'machine', machineId: cutter.id, date: tomorrow })))).toBe('This plant has no shifts: add them in Master › Shifts');
    const early = await shift('Early', '08:00', '08:20');
    const day = await shift('Day', '09:00', '21:00');
    const planned = await inT((ctx) => board().plan(ctx, wo.id));
    const minutes = Math.ceil(15 + (op1.inQty / 10000) * 60);
    expect(planned.operations[0].machines).toContainEqual(expect.objectContaining({ id: cutter.id, name: 'Schedule Cutter', minutes, why: null }));
    expect(planned.operations[0].machines.find((m) => m.id === slow.id)?.why).toBe('Cutter With No Speed has no speed and no make-ready (setup) minutes: set them in Master › Machines, the run time is worked out from them');
    // In route order: printing waits for sheeting
    expect(await refusal(inT((ctx) => board().place(ctx, wo.id, op2.seq, { mode: 'machine', machineId: printer.id, date: tomorrow, shiftId: day })))).toBe(`Place operation ${op1.seq} (${op1.label}) first: ${op2.label} comes after it`);
    // Too long for the 20-minute shift: refused with the next free shift; no speed; a day past
    expect(await refusal(inT((ctx) => board().place(ctx, wo.id, op1.seq, { mode: 'machine', machineId: cutter.id, date: tomorrow, shiftId: early }))))
      .toBe(`Schedule Cutter has 20 minutes free in Early on ${tomorrow}; ${op1.label} needs ${minutes}. Next free: Day on ${tomorrow} at 09:00`);
    expect(await refusal(inT((ctx) => board().place(ctx, wo.id, op1.seq, { mode: 'machine', machineId: slow.id, date: tomorrow, shiftId: day })))).toMatch(/^Cutter With No Speed has no speed/);
    expect(await refusal(inT((ctx) => board().place(ctx, wo.id, op1.seq, { mode: 'machine', machineId: cutter.id, date: '2020-01-01', shiftId: day })))).toBe('2020-01-01 is past: place it today or later');
    const hm = (m: number) => `${String(9 + Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;
    const placed = await inT((ctx) => board().place(ctx, wo.id, op1.seq, { mode: 'machine', machineId: cutter.id, date: tomorrow, shiftId: day }));
    expect(placed.operations[0].slot).toMatchObject({ mode: 'machine', machineName: 'Schedule Cutter', shiftName: 'Day', date: tomorrow, minutes, time: `09:00–${hm(minutes)}` });
    expect(await refusal(inT((ctx) => board().place(ctx, wo.id, op1.seq, { mode: 'machine', machineId: cutter.id, date: tomorrow, shiftId: day })))).toBe(`Operation ${op1.seq} (${op1.label}) is placed already: take it off first to place it again`);
    expect((await inT((ctx) => orders().get(ctx, wo.id))).operations[0]).toMatchObject({ machine: 'Schedule Cutter', shift: `${tomorrow.slice(8, 10)} ${['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'][Number(tomorrow.slice(5, 7)) - 1]} Day`, placedOn: `${tomorrow} Day` });

    // Its plate registered Ready (the Process Approval step done with its tool): printing reserves it for its slot, after sheeting
    const plateTool = (await owner.query(`insert into tools (tenant_id, kind, code, name, artwork_number) values ($1, 'printing_plate', 'PL-SCH-1', 'Plate set', 'AW-SCH') returning id`, [t.tenantId])).rows[0].id as string;
    await owner.query(`update process_steps set tool_id = $1 where id = $2`, [plateTool, plate?.stepId]);
    await owner.query(`update documents set status = 'done' where id = $1`, [plate?.stepId]);
    // The default (owner 2026-12-25): printing is placed once sheeting is finished and its QC passed; the card says why on hover
    await inT((ctx) => app.get(SettingsService).set(ctx, PLACE_AFTER_DONE, true));
    const waits = `${op1.seq} ${op1.label} is not finished yet: ${op2.label} is placed once it is finished and its QC passed`;
    expect(await refusal(inT((ctx) => board().place(ctx, wo.id, op2.seq, { mode: 'machine', machineId: printer.id, date: tomorrow, shiftId: day })))).toBe(waits);
    expect((await inT((ctx) => board().plan(ctx, wo.id))).operations.map((o) => o.placeWhy)).toEqual(ready.operations.map((o, i) => (i === 0 ? null : `${ready.operations.find((x) => x.seq === o.after[0])?.seq} ${ready.operations.find((x) => x.seq === o.after[0])?.label} is not finished yet: ${o.label} is placed once it is finished and its QC passed`)));
    await inT((ctx) => app.get(SettingsService).set(ctx, PLACE_AFTER_DONE, false));
    const printed = await inT((ctx) => board().place(ctx, wo.id, op2.seq, { mode: 'machine', machineId: printer.id, date: tomorrow, shiftId: day }));
    const printMinutes = Math.ceil(15 + (op2.inQty / 10000) * 60);
    expect(printed.operations[1].slot?.time).toBe(`${hm(minutes)}–${hm(minutes + printMinutes)}`);
    expect((await owner.query(`select status from tool_reservations where tool_id = $1`, [plateTool])).rows.map((r) => r.status)).toEqual(['active']);
    expect((await mine()).find((r) => r.kind === 'printing_plate')).toMatchObject({ toolCode: 'PL-SCH-1', state: 'reserved', word: 'Ready, reserved for its slot' });
    // The board for that day: each on its machine; the ready list counts what is placed
    const theDay = await inT((ctx) => board().board(ctx, { date: tomorrow, plantId: t.ahd }));
    expect(theDay.machines.find((m) => m.id === printer.id)?.slots.map((x) => [x.woNumber, x.seq, x.label])).toEqual([[wo.number, op2.seq, op2.label]]);
    expect(theDay.ready.find((r) => r.id === wo.id)).toMatchObject({ placed: 2 });
    // The Schedule Board's list (owner 2026-12-24): each work order's operations, how many are placed, its last day; the planner's order
    const listed = (await inT((ctx) => orders().list(ctx, { statuses: ['ready_to_schedule'], order: 'plan' }))).data;
    expect(listed.find((r) => r.id === wo.id)).toMatchObject({ operations: placed.operations.length, placed: 2, ends: tomorrow });
    // The same on the Shop Floor's list (the Schedule Board merged into it, owner 2026-12-25): To schedule, its cards To place / Placed
    const onFloor = (await inT((ctx) => app.get(ShopFloorService).orders(ctx, { tab: 'schedule' }))).data.find((r) => r.woId === wo.id);
    expect(onFloor).toMatchObject({ tab: 'schedule', operations: placed.operations.length, placed: 2, ends: tomorrow, done: 0 });
    expect(onFloor?.now).toBe(`To place: ${placed.operations.slice(2).map((o) => `${o.seq} ${o.label}`).join(', ')}`);
    expect((await inT((ctx) => app.get(ShopFloorService).board(ctx, wo.id))).cards.map((c) => c.state)).toEqual(placed.operations.map((o, i) => (i < 2 ? 'Placed' : 'To place')));
    const rank = (p: string) => ({ urgent: 0, high: 1 } as Record<string, number>)[p] ?? 2;
    expect(listed.map((r) => rank(r.priority))).toEqual(listed.map((r) => rank(r.priority)).sort((a, b) => a - b));
    // Sheeting can't be taken off while printing, after it, is placed; printing taken off frees its plate
    expect(await refusal(inT((ctx) => board().takeOff(ctx, wo.id, op1.seq)))).toBe(`Take off operation ${op2.seq} (${op2.label}) first: it comes after this one`);
    await inT((ctx) => board().takeOff(ctx, wo.id, op2.seq, 'wrong shift'));
    expect((await owner.query(`select status from tool_reservations where tool_id = $1`, [plateTool])).rows.map((r) => r.status)).toEqual(['released']);
    // The plate held by another slot at that time: refused, naming it
    await owner.query(`insert into schedule_slots (tenant_id, wo_id, seq, mode, shift_id, slot_date, starts_at, ends_at, status) values ($1, $2, 99, 'manual', $3, $4, now(), now() + interval '1 hour', 'cancelled')`, [t.tenantId, wo.id, day, tomorrow]);
    const other = (await owner.query(`select id from schedule_slots where seq = 99`)).rows[0].id;
    await owner.query(`insert into tool_reservations (tenant_id, tool_id, slot_id, wo_id, starts_at, ends_at) select $1, $2, $3, $4, starts_at, ends_at from schedule_slots where wo_id = $4 and seq = $5 and status = 'cancelled'`, [t.tenantId, plateTool, other, wo.id, op2.seq]);
    expect(await refusal(inT((ctx) => board().place(ctx, wo.id, op2.seq, { mode: 'machine', machineId: printer.id, date: tomorrow, shiftId: day })))).toMatch(new RegExp(`^PL-SCH-1 is reserved for ${wo.number} from \\d\\d:\\d\\d .+: choose another time$`));
    // Sheeting by hand once no cutter is on (taken off, the cutters turned off): it takes its shift, and printing may
    // share that shift from its start (work by hand has no run time), never before it
    await owner.query(`update tool_reservations set status = 'released' where slot_id = $1`, [other]);
    await inT((ctx) => board().takeOff(ctx, wo.id, op1.seq));

    // ---- Machine capability (the architecture flow, APS): its status set by hand, the paper's weight, the sheet's size
    const onCutter = () => refusal(inT((ctx) => board().place(ctx, wo.id, op1.seq, { mode: 'machine', machineId: cutter.id, date: tomorrow, shiftId: day })));
    const setCutter = (v: Record<string, unknown>) => inT((ctx) => app.get(MachinesService).update(ctx, cutter.id, v));
    await setCutter({ floorStatus: 'Maintenance' });
    expect(await onCutter()).toBe('Schedule Cutter is set to Maintenance (Master › Machines): place it on another machine or at a job worker');
    expect((await inT((ctx) => board().plan(ctx, wo.id))).operations[0].machines.find((m) => m.id === cutter.id)?.why).toBe('Schedule Cutter is set to Maintenance (Master › Machines): place it on another machine or at a job worker');
    await setCutter({ floorStatus: null, minGsm: 900, maxGsm: 1000 });
    expect(await onCutter()).toMatch(/^Schedule Cutter takes paper of 900 to 1000 GSM and this job's paper is \d+ GSM$/);
    expect(await refusal(setCutter({ minGsm: 500, maxGsm: 400 }))).toBe('The lightest paper (500 GSM) is above the heaviest (400 GSM)');
    await setCutter({ minGsm: null, maxGsm: null, maxSheetLengthIn: 5, maxSheetWidthIn: 5 });
    expect(await onCutter()).toMatch(/is bigger than Schedule Cutter's largest sheet \(5 × 5 in\)$/);
    await setCutter({ maxSheetLengthIn: null, maxSheetWidthIn: null });

    // ---- Planned maintenance (APS: no job during planned maintenance): its time is taken; done or cancelled frees it
    const upkeep = () => app.get(MaintenanceService);
    expect(await refusal(inT((ctx) => upkeep().plan(ctx, { machineId: cutter.id, from: `${tomorrow}T09:00`, to: `${tomorrow}T08:00`, work: 'Oil change' })))).toBe('It ends after it starts');
    expect(await refusal(inT((ctx) => upkeep().plan(ctx, { machineId: cutter.id, from: '2020-01-01T09:00', to: '2020-01-01T10:00', work: 'Oil change' })))).toBe('That time is past: plan it from now on');
    expect(await refusal(inT((ctx) => upkeep().plan(ctx, { machineId: cutter.id, from: `${tomorrow}T09:00`, to: `${tomorrow}T21:00`, work: ' ' })))).toBe('Say what is to be done');
    const service = await inT((ctx) => upkeep().plan(ctx, { machineId: cutter.id, from: `${tomorrow}T09:00`, to: `${tomorrow}T21:00`, work: 'Oil change and blade grinding' }));
    expect([service.status, service.statusWord, service.machineName, service.minutes]).toEqual(['planned', 'Planned', 'Schedule Cutter', 720]);
    expect(await refusal(inT((ctx) => upkeep().plan(ctx, { machineId: cutter.id, from: `${tomorrow}T20:00`, to: `${tomorrow}T22:00`, work: 'Belts' })))).toBe('Schedule Cutter has maintenance planned then already (Oil change and blade grinding)');
    expect(await onCutter()).toMatch(new RegExp(`^Schedule Cutter has 0 minutes free in Day on ${tomorrow} \\(maintenance planned 09:00–21:00: Oil change and blade grinding\\); ${op1.label} needs ${minutes}\\.`));
    expect(await refusal(inT((ctx) => upkeep().close(ctx, service.id, 'cancelled', 'no')))).toMatch(/^Say why it is cancelled/);
    const done = await inT((ctx) => upkeep().close(ctx, service.id, 'done', 'Oil changed, blade ground'));
    expect([done.status, done.note]).toEqual(['done', 'Oil changed, blade ground']);
    expect(await refusal(inT((ctx) => upkeep().close(ctx, service.id, 'done', '')))).toBe('It is done already');
    // Its time is free again; a card placed there is not planned over
    await inT((ctx) => board().place(ctx, wo.id, op1.seq, { mode: 'machine', machineId: cutter.id, date: tomorrow, shiftId: day }));
    expect(await refusal(inT((ctx) => upkeep().plan(ctx, { machineId: cutter.id, from: `${tomorrow}T09:00`, to: `${tomorrow}T10:00`, work: 'Belts' }))))
      .toBe(`${wo.number} operation ${op1.seq} is placed on Schedule Cutter then: take it off the machine first, or plan the maintenance for another time`);
    await inT((ctx) => board().takeOff(ctx, wo.id, op1.seq));
    expect((await inT((ctx) => upkeep().list(ctx, { tab: 'done' }))).counts).toMatchObject({ planned: 0, done: 1 });

    // ---- Holidays (the machine's Holiday List, else the plant's): a holiday takes no card unless the setting lets it be worked
    const [{ id: listId }] = (await owner.query(`insert into holiday_lists (tenant_id, holiday_list_name, from_date, to_date) values ($1, 'Schedule holidays', $2, $2) returning id`, [t.tenantId, tomorrow])).rows;
    await owner.query(`insert into holidays (tenant_id, holiday_list_id, line_no, holiday_date, description) values ($1, $2, 1, $3, 'Uttarayan')`, [t.tenantId, listId, tomorrow]);
    await owner.query('update machines set holiday_list_id = $2 where id = $1', [cutter.id, listId]);
    expect(await onCutter()).toBe(`${tomorrow} is a holiday (Uttarayan, Schedule holidays): choose another day`);
    await inT((ctx) => app.get(SettingsService).set(ctx, 'manufacturing.schedule.on_holidays', true));
    expect(await onCutter()).toBeNull();
    await inT((ctx) => board().takeOff(ctx, wo.id, op1.seq));
    await inT((ctx) => app.get(SettingsService).set(ctx, 'manufacturing.schedule.on_holidays', false));
    await owner.query('update machines set holiday_list_id = null where id = $1', [cutter.id]);
    expect(await refusal(inT((ctx) => board().place(ctx, wo.id, op1.seq, { mode: 'manual', date: tomorrow, shiftId: day })))).toBe(`${op1.label} is done on a machine (Cutter With No Speed, Schedule Cutter): place it on one`);
    await owner.query(`update machines set status = 0 where id = any($1)`, [[cutter.id, slow.id]]);
    const byHand = await inT((ctx) => board().place(ctx, wo.id, op1.seq, { mode: 'manual', date: tomorrow, shiftId: day }));
    expect(byHand.operations[0].slot).toMatchObject({ mode: 'manual', where: `By hand, ${tomorrow} Day`, time: '09:00–21:00' });
    const after = await inT((ctx) => board().place(ctx, wo.id, op2.seq, { mode: 'machine', machineId: printer.id, date: tomorrow, shiftId: day }));
    expect(after.operations[1].slot?.time).toBe(`09:00–${hm(printMinutes)}`);
    expect(await refusal(inT((ctx) => board().place(ctx, wo.id, op1.seq, { mode: 'manual', date: tomorrow, shiftId: early })))).toMatch(/placed already/);

    // ---- Release (PDF page 8; owner 2026-12-24): operation by operation on its card, in route order, each its own checklist
    const checked = await inT((ctx) => orders().get(ctx, wo.id));
    const [k1, k2] = checked.operations;
    expect(k1.releaseChecks.map((c) => c.key)).toEqual(['artwork', 'calculation', 'material', 'tools', 'schedule', 'order', 'holds', 'due']);
    // Only its own slot is needed (owner 2026-12-24): sheeting may go with the later ones not placed yet; one not placed may not
    expect(k1.releaseWhy).toEqual([]);
    expect(k1.releaseChecks.find((c) => c.key === 'schedule')?.says).toMatch(new RegExp(`^${k1.label} placed; not placed yet: 3 `));
    expect(k2.releaseWhy).toContain(`Route order: Release ${k1.seq} ${k1.label} first: ${k2.label} comes after it`);
    const k3 = checked.operations[2];
    expect(await refusal(inT((ctx) => board().releaseOperation(ctx, wo.id, k3.seq)))).toMatch(new RegExp(`^Operation ${k3.seq} \\(${k3.label}\\) is not released: Schedule: ${k3.label} is not placed yet: place it on the board`));
    // The rest placed: each where the board offers it (a machine with speed, by hand, or a job worker)
    let afterDay = addDays(tomorrow, 1);
    for (const op of checked.operations.filter((o) => !o.placed)) {
      const offer = (await inT((ctx) => board().plan(ctx, wo.id))).operations.find((o) => o.seq === op.seq)!;
      const m = offer.machines.find((x) => !x.why);
      const input = m ? { mode: 'machine', machineId: m.id, date: afterDay, shiftId: day } : offer.modes.includes('manual') ? { mode: 'manual', date: afterDay, shiftId: day } : { mode: 'outside', machineId: offer.jobWorkers[0].id, sendDate: afterDay, returnDate: afterDay };
      await inT((ctx) => board().place(ctx, wo.id, op.seq, input));
      afterDay = addDays(afterDay, 1);
    }
    const placedAll = await inT((ctx) => orders().get(ctx, wo.id));
    const [p1, p2, p3, p4] = placedAll.operations;
    expect(placedAll.operations.every((o) => o.placed)).toBe(true);
    // Sheeting may go; printing waits for it (route order) and has its own plate ready; die cutting (no die on this sheet) only for printing
    expect(p1.releaseWhy).toEqual([]);
    expect(p1.releaseChecks.find((c) => c.key === 'tools')?.says).toBe('None needed at release');
    expect(p2.releaseChecks.find((c) => c.key === 'tools')?.says).toMatch(/^Printing Plate ready/);
    expect(p2.releaseWhy).toEqual([`Route order: Release ${p1.seq} ${p1.label} first: ${p2.label} comes after it`]);
    expect(p3.operation).toBe('die_cut');
    expect(p3.releaseWhy).toEqual([`Route order: Release ${p2.seq} ${p2.label} first: ${p3.label} comes after it`]);
    // The plate not ready (damaged): printing kept back naming it, sheeting not; a late finish stops a release only with the setting
    await owner.query(`update tools set condition = 'damaged' where id = $1`, [plateTool]);
    const damaged = await inT((ctx) => orders().get(ctx, wo.id));
    expect([damaged.operations[0].releaseWhy, damaged.operations[1].releaseWhy[0]]).toEqual([[], 'Tools: Not ready: Printing Plate (PL-SCH-1: Damaged)']);
    await owner.query(`update tools set condition = 'ready' where id = $1`, [plateTool]);
    await inT((ctx) => app.get(SettingsService).set(ctx, RELEASE_AFTER_DAYS, 60, { plantId: t.ahd }));
    await inT((ctx) => app.get(SettingsService).set(ctx, RELEASE_LATE, 'stop', { plantId: t.ahd }));
    const lateView = await inT((ctx) => orders().get(ctx, wo.id));
    expect(lateView.operations[0].releaseChecks.find((c) => c.key === 'due')).toMatchObject({ ok: false, blocks: true });
    expect(lateView.operations[0].releaseWhy).toEqual([expect.stringMatching(/^Due date: Last operation .+ days late \(raise its priority or agree a new date with sales\)$/)]);
    await inT((ctx) => app.get(SettingsService).set(ctx, RELEASE_LATE, 'allow', { plantId: t.ahd }));
    // Sheeting released: the work order Released; sheeting Ready, the rest not released; its slot kept, the later ones still placeable
    await owner.query(`update tool_reservations set status = 'released' where wo_id = $1 and tool_id = $2 and status = 'active'`, [wo.id, plateTool]);
    await inT((ctx) => board().releaseOperation(ctx, wo.id, op1.seq));
    const first = await inT((ctx) => orders().get(ctx, wo.id));
    expect([first.status, first.operations[0].released, first.operations[0].state, first.operations[1].state]).toEqual(['released', true, 'Ready', 'Not released']);
    expect(await refusal(inT((ctx) => board().releaseOperation(ctx, wo.id, op1.seq)))).toBe(`Operation ${op1.seq} (${op1.label}) is released already`);
    expect(await refusal(inT((ctx) => board().takeOff(ctx, wo.id, op1.seq)))).toBe(`Operation ${op1.seq} (${op1.label}) is released: take it back to scheduling on its card to change its slot`);
    expect((await inT((ctx) => board().plan(ctx, wo.id))).canPlace).toBe(true);
    expect(await refusal(inT((ctx) => orders().requestIssue(ctx, wo.id, op2.seq)))).toBe(`Operation ${op2.seq} (${op2.label}) is not released yet: its material is issued once it is released`);
    // Placed ahead, then the setting on (owner 2026-12-25): printing is released once sheeting is finished and its QC passed
    await inT((ctx) => app.get(SettingsService).set(ctx, PLACE_AFTER_DONE, true));
    const waitsRelease = `${op1.seq} ${op1.label} is not finished yet: ${op2.label} is released once it is finished and its QC passed`;
    expect((await inT((ctx) => orders().get(ctx, wo.id))).operations[1].releaseChecks.find((c) => c.key === 'order')).toMatchObject({ ok: false, blocks: true, says: waitsRelease });
    expect(await refusal(inT((ctx) => board().releaseOperation(ctx, wo.id, op2.seq)))).toBe(`Operation ${op2.seq} (${op2.label}) is not released: Route order: ${waitsRelease}`);
    await inT((ctx) => app.get(SettingsService).set(ctx, PLACE_AFTER_DONE, false));
    // Printing released: a plate made after it was placed (no reservation yet) is reserved for its slot now; packing not before die cutting
    await inT((ctx) => board().releaseOperation(ctx, wo.id, op2.seq));
    expect((await owner.query(`select s.seq from tool_reservations r join schedule_slots s on s.id = r.slot_id where r.wo_id = $1 and r.tool_id = $2 and r.status = 'active'`, [wo.id, plateTool])).rows).toEqual([{ seq: op2.seq }]);
    expect(await refusal(inT((ctx) => board().releaseOperation(ctx, wo.id, p4.seq)))).toBe(`Operation ${p4.seq} (${p4.label}) is not released: Route order: Release ${p3.seq} ${p3.label} first: ${p4.label} comes after it`);
    const released = await inT((ctx) => orders().get(ctx, wo.id));
    expect(released.operations.map((o) => o.state)).toEqual(['Ready', `Waiting for ${op1.seq}`, ...released.operations.slice(2).map(() => 'Not released')]);
    expect(await refusal(inT((ctx) => mrs().cancel(ctx, mrId, 'the customer cancelled')))).toBe(`${wo.number} is released: take its operations back to scheduling on the Shop Floor before ${held.mr?.number} is cancelled`);
    // ---- Material Issue (PDF page 9): an operation's issue request is a draft slip of the stores with its lines
    const firstOp = released.operations[0];
    const forFirst = released.mr!.lines.filter((l) => l.stepSeq === firstOp.seq);
    expect(forFirst.length).toBeGreaterThan(0);
    expect(released.mr!.lines.every((l) => released.operations.some((o) => o.seq === l.stepSeq))).toBe(true);
    expect(firstOp.issueWhy).toBe('');
    const asked = await inT((ctx) => orders().requestIssue(ctx, wo.id, firstOp.seq), 'maker');
    const slip = asked.operations[0].issueRequests[0];
    expect(slip.status).toBe('draft');
    // The slip says what it is for and carries only that operation's lines (owner 2026-12-25), on its page and the list
    const page = (await http().get(`/compat/admin/inventory/material-issue/${legacyId(slip.id)}`).set(as('admin')).expect(200)).body.data;
    expect([page.workOrder?._id, page.workOrder?.number, page.workOrder?.seq, page.workOrder?.operation, page.items.length]).toEqual([legacyId(wo.id), wo.number, firstOp.seq, firstOp.label, forFirst.filter((l) => !l.atFloor).length]);
    expect(page.workOrder.runsOn).toBeTruthy();
    const row = (await http().get('/compat/admin/inventory/material-issue').set(as('admin')).expect(200)).body.data.data.find((r: { _id: string }) => r._id === legacyId(slip.id));
    expect(row?.workOrder?.number).toBe(wo.number);
    const mi = await inT((ctx) => app.get(MaterialIssueService).get(ctx, slip.id));
    expect([mi.remarks, mi.lines.map((l) => [l.mrLineId, Number(l.quantity)])]).toEqual([`For ${wo.number} operation ${firstOp.seq} ${firstOp.label}, ${firstOp.placedOn}`, forFirst.filter((l) => !l.atFloor).map((l) => [l.id, l.stillToIssue])]);
    expect(asked.operations[0].issueWhy).toBe(`${slip.number} is still a draft: the store issues it`);
    expect(await refusal(inT((ctx) => orders().requestIssue(ctx, wo.id, firstOp.seq)))).toBe(`${slip.number} for operation ${firstOp.seq} (${firstOp.label}) is still a draft: issue it or cancel it first`);
    // Its order put on hold after the release (owner 2027-01-01, gap 1): nothing leaves the store for it until it is resumed
    const [{ order_id: heldOrder }] = (await owner.query<{ order_id: string }>(`select r.order_id from job_sheet_rows r join work_orders w on w.job_sheet_id = r.sheet_id where w.id = $1`, [wo.id])).rows;
    const heldNo = (await inT((ctx) => app.get(OrdersService).hold(ctx, heldOrder, 'Customer is changing the text'))).number;
    expect(await refusal(inT((ctx) => app.get(MaterialIssueService).issue(ctx, slip.id)))).toMatch(new RegExp(`^${heldNo} is on hold since .*: Customer is changing the text\\. Resume it to issue material to it$`));
    await inT((ctx) => app.get(OrdersService).resume(ctx, heldOrder));
    // The store issues it: into the job's work in process, the MR lines issued; nothing more to ask for that operation
    await inT((ctx) => app.get(MaterialIssueService).issue(ctx, slip.id));
    const issued = await inT((ctx) => orders().get(ctx, wo.id));
    expect(issued.mr!.lines.filter((l) => l.stepSeq === firstOp.seq && !l.atFloor).map((l) => [l.status, l.stillToIssue])).toEqual(forFirst.filter((l) => !l.atFloor).map(() => ['Issued', 0]));
    expect((await owner.query(`select count(*)::int as n from stock_movements where special_stock = 'job' and special_ref = $1 and quantity > 0`, [wo.id])).rows[0].n).toBeGreaterThan(0);
    expect(issued.operations[0].issueWhy).toBe('All of its store material is issued');
    // Issued material keeps it released: no back to scheduling, no cancel, until the slip is undone
    expect(await refusal(inT((ctx) => orders().unreleaseOperation(ctx, wo.id, firstOp.seq, 'the press is down for a day')))).toBe(`${slip.number} is issued for operation ${firstOp.seq} (${firstOp.label}): return it on the slip first`);
    expect(await refusal(inT((ctx) => orders().cancel(ctx, wo.id, 'the customer cancelled')))).toBe(`${wo.number} has material issued to it: return it on its issue slips first`);
    await inT((ctx) => app.get(MaterialIssueService).cancel(ctx, slip.id, 'issued by mistake'));
    expect((await inT((ctx) => orders().get(ctx, wo.id))).operations[0].issueWhy).toBe('');

    // Back to scheduling with why, the last released first; its slots kept; the last one back: Ready to schedule again
    expect(await refusal(inT((ctx) => orders().unreleaseOperation(ctx, wo.id, op1.seq, 'no')))).toMatch(/^Say why it goes back to scheduling/);
    expect(await refusal(inT((ctx) => orders().unreleaseOperation(ctx, wo.id, op1.seq, 'the press is down for a day')))).toBe(`Take operation ${op2.seq} (${op2.label}) back first: it comes after this one`);
    const half = await inT((ctx) => board().unreleaseOperation(ctx, wo.id, op2.seq, 'the press is down for a day'));
    expect([half.status, half.operations[1].released]).toEqual(['released', false]);
    const back = await inT((ctx) => orders().unreleaseOperation(ctx, wo.id, op1.seq, 'the press is down for a day'));
    expect([back.status, back.operations.every((o) => o.placed), back.operations.some((o) => o.released), back.operations[0].state]).toEqual(['ready_to_schedule', true, false, null]);

    // Its MR cancelled: back to Created, its slots taken off with it, and it is placed no more
    await inT((ctx) => mrs().cancel(ctx, mrId, 'the customer cancelled'));
    expect((await owner.query(`select seq from schedule_slots where wo_id = $1 and status = 'assigned'`, [wo.id])).rows).toEqual([]);
    expect(await refusal(inT((ctx) => board().place(ctx, wo.id, op1.seq, { mode: 'machine', machineId: cutter.id, date: tomorrow, shiftId: day })))).toBe(`${wo.number} is created: only a work order Ready to schedule is placed on the board`);
  });

  test('the Shop Floor (PDF pages 10-11): started in house once ready, paused with why, output recorded with the material it used, finished once its input is accounted for', async () => {
    const board = () => app.get(ScheduleService);
    const floor = () => app.get(ShopFloorService);
    const admin = await app.get(AuthService).principal(t.users.admin.token);
    // A work order released with its board issued (as the steps before: MR approved, all held, placed, plate ready)
    const { plan: draft } = await approvedPlan();
    const p = await inT((ctx) => plans().approve(ctx, draft.id));
    const wo = await inT((ctx) => orders().fromJobPlan(ctx, p.id), 'maker');
    const sent = await inT((ctx) => orders().sendMr(ctx, wo.id), 'maker');
    const mrId = sent.mr!.id;
    const lines = sent.mr!.lines;
    await inT((ctx) => mrs().review(ctx, admin, mrId, lines.map((l) => ({ lineId: l.id, decision: 'approve' as const }))));
    const floorPlace = await inT((ctx) => app.get(OrgService).createStorageLocation(ctx, { plantId: t.ahd, code: 'FLOOR', name: 'Production floor', kind: 'production' }));
    const atFloor = await inT(async (ctx) => app.get(MaterialIssueService).usedAtStep(ctx, { mrType: 'job', jobDocId: wo.id, plantId: t.ahd, lines }));
    for (const l of lines) await inT((ctx) => app.get(StockLedgerService).post(ctx, { lines: [{ movementType: 'opening', itemId: l.itemId, storageLocationId: atFloor.has(l.itemId) ? floorPlace.id : t.store, quantity: l.quantity, rate: 10 }] }));
    await inT((ctx) => orders().markReady(ctx, wo.id), 'maker');
    await inT((ctx) => app.get(ProcessStepsService).makeFromSheet(ctx, { jobSheetId: wo.jobSheetId, kind: 'printing_plate' }));
    const step = (await inT((ctx) => orders().get(ctx, wo.id))).tools.find((x) => x.kind === 'printing_plate');
    const plateTool = (await owner.query(`insert into tools (tenant_id, kind, code, name, artwork_number) values ($1, 'printing_plate', 'PL-SF-1', 'Plate set', 'AW-SF') returning id`, [t.tenantId])).rows[0].id as string;
    await owner.query(`update process_steps set tool_id = $1 where id = $2`, [plateTool, step?.stepId]);
    await owner.query(`update documents set status = 'done' where id = $1`, [step?.stepId]);
    const day = (await owner.query(`insert into shifts (tenant_id, plant_id, name, starts_at, ends_at) values ($1, $2, 'Day', '09:00', '21:00') returning id`, [t.tenantId, t.ahd])).rows[0].id as string;
    const press = await inT((ctx) => app.get(MachinesService).create(ctx, { code: 'SF-3', name: 'Floor Press', plantId: t.ahd, operationKinds: ['printing'], speedPerHour: 10000, makeReadyMinutes: 15, maxColours: 4 }));
    const press2 = await inT((ctx) => app.get(MachinesService).create(ctx, { code: 'SF-4', name: 'Second Press', plantId: t.ahd, operationKinds: ['printing'], speedPerHour: 10000, makeReadyMinutes: 15, maxColours: 4 }));
    let when = addDays(localToday('Asia/Kolkata'), 1);
    for (const op of (await inT((ctx) => orders().get(ctx, wo.id))).operations) {
      const offer = (await inT((ctx) => board().plan(ctx, wo.id))).operations.find((o) => o.seq === op.seq)!;
      const m = offer.machines.find((x) => x.id === press.id) ?? offer.machines.find((x) => !x.why);
      const input = m ? { mode: 'machine', machineId: m.id, date: when, shiftId: day } : offer.modes.includes('manual') ? { mode: 'manual', date: when, shiftId: day } : { mode: 'outside', machineId: offer.jobWorkers[0].id, sendDate: when, returnDate: when };
      await inT((ctx) => board().place(ctx, wo.id, op.seq, input));
      when = addDays(when, 1);
    }
    // Sheeting and printing released on their cards (owner 2026-12-24: operation by operation); the rest not yet
    for (const o of (await inT((ctx) => orders().get(ctx, wo.id))).operations.slice(0, 2)) await inT((ctx) => board().releaseOperation(ctx, wo.id, o.seq));
    const released = await inT((ctx) => orders().get(ctx, wo.id));
    const [op1, op2] = released.operations;
    expect([op1.operation, op2.operation]).toEqual(['sheeting', 'printing']);
    expect(released.operations.slice(2).map((o) => [o.released, o.state])).toEqual(released.operations.slice(2).map(() => [false, 'Not released']));
    const slip = (await inT((ctx) => orders().requestIssue(ctx, wo.id, op1.seq), 'maker')).operations[0].issueRequests[0];
    await inT((ctx) => app.get(MaterialIssueService).issue(ctx, slip.id));
    const board1 = released.mr!.lines.find((l) => l.stepSeq === op1.seq && !l.atFloor)!;
    const inks = released.mr!.lines.filter((l) => l.stepSeq === op2.seq && l.atFloor);
    expect(inks.length).toBeGreaterThan(0);

    // Its operators (Master › Employees): one runs the press and has the skills, one has none
    const people = app.get(FloorPeopleService);
    const ravi = await inT((ctx) => people.create(ctx, admin, { code: 'OP-SF1', name: 'Ravi', plantId: t.ahd, workCentreIds: [press.id], skills: [{ operation: 'sheeting' }, { operation: 'printing' }] }));
    const mohan = await inT((ctx) => people.create(ctx, admin, { code: 'OP-SF2', name: 'Mohan', plantId: t.ahd, workCentreIds: [], skills: [] }));

    // Readiness (PDF page 10 step 03): printing waits for sheeting's good output; sheeting may start
    const c1 = await inT((ctx) => floor().console(ctx, wo.id, op1.seq));
    expect([c1.canStart, c1.start.people.map((x) => [x.name, x.why])]).toEqual([true, [['Ravi', null], ['Mohan', `Mohan has no ${op1.label} skill (their skills, on Employees)`]]]);
    // One at a time (owner 2026-12-24, the default): printing starts once sheeting is finished. The rest of this test runs
    // the setting's other way, the next starting once the one before has good output, to try work overlapping
    expect((await inT((ctx) => floor().console(ctx, wo.id, op2.seq))).startWhy).toEqual([`Waiting for ${op1.seq} ${op1.label}: it starts once ${op1.label} is finished`]);
    await inT((ctx) => app.get(SettingsService).set(ctx, NEXT_STEP_STARTS, 'output', { plantId: t.ahd }));
    expect((await inT((ctx) => floor().console(ctx, wo.id, op2.seq))).startWhy).toEqual([`Waiting for ${op1.seq} ${op1.label}: no good output from it yet`]);
    expect(await refusal(inT((ctx) => floor().start(ctx, wo.id, op1.seq, {})))).toBe('Who runs it? Choose the operator (Master › Employees)');
    expect(await refusal(inT((ctx) => floor().start(ctx, wo.id, op1.seq, { operatorId: mohan.id })))).toBe(`Mohan has no ${op1.label} skill (their skills, on Employees)`);
    // Helpers with the operator (the architecture flow, production entry): never the operator, each a person of the plant
    expect(await refusal(inT((ctx) => floor().start(ctx, wo.id, op1.seq, { operatorId: ravi.id, helperIds: [ravi.id] })))).toBe('Ravi runs it: the operator is not also a helper');
    const started = await inT((ctx) => floor().start(ctx, wo.id, op1.seq, { operatorId: ravi.id, helperIds: [mohan.id, mohan.id] }));
    expect(started.run?.helpers).toEqual([{ id: mohan.id, name: 'Mohan' }]);
    expect([started.run?.status, started.run?.operatorName, started.run?.machineName, started.run?.shiftName]).toEqual(['running', 'Ravi', null, 'Day']);
    expect((await inT((ctx) => orders().get(ctx, wo.id))).status).toBe('running');
    expect(await refusal(inT((ctx) => floor().start(ctx, wo.id, op1.seq, { operatorId: ravi.id })))).toMatch(/is started already/);

    // Output entries: counts whole, waste with its reason, never more input than issued; the board leaves the work in process
    expect(await refusal(inT((ctx) => floor().record(ctx, wo.id, op1.seq, {})))).toBe(`Give the good ${op1.outUnit} (and the ${op1.inUnit} run)`);
    expect(await refusal(inT((ctx) => floor().record(ctx, wo.id, op1.seq, { good: 1.5 })))).toBe(`Good ${op1.outUnit} is a whole number, 0 or more`);
    // Owner 2026-12-25: the good and the sheets run are typed, the waste worked out; more good than the run makes is refused
    expect(await refusal(inT((ctx) => floor().record(ctx, wo.id, op1.seq, { good: op1.outQty, run: op1.inQty / 2 })))).toMatch(/^\d+ good .* is more than the .* run make \(\d+ /);
    expect(await refusal(inT((ctx) => floor().record(ctx, wo.id, op1.seq, { good: op1.outQty * 2 })))).toMatch(new RegExp(`^Only ${op1.inQty} ${op1.inUnit} are ready for ${op1.label} \\(what was issued for it\\)`));
    const half = Math.floor(op1.outQty / 2);
    const e1 = await inT((ctx) => floor().record(ctx, wo.id, op1.seq, { good: half - 10, waste: 10, wasteReason: 'MAKE_READY' }));
    const used1 = e1.entries[0].input;
    expect(e1.entries[0]).toMatchObject({ entryNo: 1, good: half - 10, waste: 10, wasteReason: 'Make-ready spoilage', operatorName: 'Ravi' });
    expect(e1.entries[0].materials.map((m) => [m.itemName, m.source])).toEqual([[board1.itemName, 'wip']]);
    const wipLeft = async () => Number((await owner.query(`select coalesce(sum(quantity), 0) as q from stock_balances where special_stock = 'job' and special_ref = $1 and item_id = $2`, [wo.id, board1.itemId])).rows[0].q);
    expect(await wipLeft()).toBeCloseTo(board1.quantity - e1.entries[0].materials[0].quantity, 3);

    // Paused with a downtime reason: nothing recorded until it is resumed
    expect(await refusal(inT((ctx) => floor().pause(ctx, wo.id, op1.seq, {})))).toBe('Why is it paused? Choose a reason (Master › Reasons)');
    expect(await refusal(inT((ctx) => floor().pause(ctx, wo.id, op1.seq, { reason: 'BREAKDOWN' })))).toBe('"Machine breakdown" needs a note: say what happened');
    const paused = await inT((ctx) => floor().pause(ctx, wo.id, op1.seq, { reason: 'NO_MATERIAL' }));
    expect([paused.run?.status, paused.run?.word, paused.op.state]).toEqual(['paused', 'Paused: Waiting for material', 'Paused: Waiting for material']);
    expect(await refusal(inT((ctx) => floor().record(ctx, wo.id, op1.seq, { good: 1 })))).toBe(`${op1.label} is paused: resume it first`);
    expect((await inT((ctx) => floor().resume(ctx, wo.id, op1.seq))).run?.status).toBe('running');

    // It waits for the floor to have its inks (owner 2026-12-25, the default): the inks taken back to the store, Start
    // names each and Floor supply; Floor supply's draft is named until the store posts it; then it may start
    for (const l of inks) await inT((ctx) => app.get(StockLedgerService).post(ctx, { lines: [{ movementType: 'transfer', itemId: l.itemId, storageLocationId: floorPlace.id, toStorageLocationId: t.store, quantity: l.quantity }] }));
    const noInk = (await inT((ctx) => floor().console(ctx, wo.id, op2.seq))).startWhy;
    expect(noInk).toEqual(inks.map((l) => `"${l.itemName}": 0 ${l.uom} on the floor, it needs ${l.quantity} ${l.uom}: ask the store (Floor supply)`));
    const supplied = await inT((ctx) => floor().floorSupply(ctx, wo.id, op2.seq));
    const trf = supplied.transfers[0];
    expect([supplied.transfers.length, supplied.startWhy, supplied.floorSupply.why]).toEqual([1, inks.map((l) => `"${l.itemName}": 0 ${l.uom} on the floor, it needs ${l.quantity} ${l.uom}: ${trf.number} asks the store for it, the store posts it (Stores › Stock Transfer)`), `Asked of the store already: ${trf.number}, the store posts it (Stores › Stock Transfer)`]);
    expect(await refusal(inT((ctx) => floor().start(ctx, wo.id, op2.seq, { operatorId: ravi.id })))).toMatch(new RegExp(`can't start: "${inks[0].itemName}": 0 `));
    await inT((ctx) => app.get(StockTransferService).submit(ctx, trf.id));
    expect((await inT((ctx) => floor().console(ctx, wo.id, op2.seq))).startWhy).toEqual([]);

    // Printing now may start (sheeting gave good output): on its planned press, its plate issued to it; another press
    // needs why; the operator must run that press
    expect(await refusal(inT((ctx) => floor().start(ctx, wo.id, op2.seq, { operatorId: ravi.id, machineId: press2.id })))).toMatch(/^Say why it is started this way .+it is planned on another machine$/);
    expect(await refusal(inT((ctx) => floor().start(ctx, wo.id, op2.seq, { operatorId: ravi.id, machineId: press2.id, wayReason: 'Floor Press is cleaned today' })))).toBe('Ravi doesn\'t run Second Press (the machines they run, on Employees)');
    // Another press is asked what it can take, as at placing (walk 2026-12-31: a job could be started on a press that cannot run it)
    await inT((ctx) => app.get(MachinesService).update(ctx, press2.id, { floorStatus: 'Maintenance' }));
    expect(await refusal(inT((ctx) => floor().start(ctx, wo.id, op2.seq, { operatorId: ravi.id, machineId: press2.id, wayReason: 'Floor Press is cleaned today' })))).toBe('Second Press is set to Maintenance (Master › Machines): place it on another machine or at a job worker');
    await inT((ctx) => app.get(MachinesService).update(ctx, press2.id, { floorStatus: null }));
    const printing = await inT((ctx) => floor().start(ctx, wo.id, op2.seq, { operatorId: ravi.id }));
    expect(printing.run?.machineName).toBe('Floor Press');
    // A machine or operator in use is not turned off (run 2026-12-25, S11): the press running, the second with a card only
    const woNo = (await inT((ctx) => orders().get(ctx, wo.id))).number;
    expect(await refusal(inT((ctx) => app.get(MachinesService).setStatus(ctx, press.id, 0, 'Sold')))).toBe(`Floor Press is in use: ${woNo} operation ${op2.seq} (running). Finish it on the Shop Floor first`);
    expect(await refusal(inT((ctx) => app.get(FloorPeopleService).setStatus(ctx, admin, ravi.id, 0, 'Left the company')))).toBe(`Ravi is running ${woNo} operation ${op1.seq} (running), ${woNo} operation ${op2.seq} (running). Finish it on the Shop Floor first`);
    expect((await inT((ctx) => app.get(FloorPeopleService).setStatus(ctx, admin, mohan.id, 0, 'Left the company'))).status).toBe(0);
    await inT((ctx) => app.get(FloorPeopleService).setStatus(ctx, admin, mohan.id, 1, 'Back'));
    expect((await inT((ctx) => app.get(MachinesService).setStatus(ctx, press2.id, 0, 'Sold'))).status).toBe(0);
    await inT((ctx) => app.get(MachinesService).setStatus(ctx, press2.id, 1, 'Back'));
    expect((await owner.query(`select condition, issued_doc_id from tools where id = $1`, [plateTool])).rows[0]).toEqual({ condition: 'issued', issued_doc_id: wo.id });
    // Its input is sheeting's good output so far; the inks come off the floor on their MR lines, the plan's share by default
    expect(await refusal(inT((ctx) => floor().record(ctx, wo.id, op2.seq, { good: op2.outQty })))).toMatch(new RegExp(`^Only ${half - 10} ${op2.inUnit} are ready for ${op2.label} \\(the good output of ${op1.seq} ${op1.label} so far\\)`));
    const p1 = await inT((ctx) => floor().record(ctx, wo.id, op2.seq, { good: half - 10 }));
    expect(p1.entries[0].materials.map((m) => m.source)).toEqual(inks.map(() => 'floor'));
    const inkLine = (await inT((ctx) => mrs().get(ctx, mrId))).lines.find((l) => l.id === inks[0].id)!;
    expect(inkLine.issuedQty).toBeCloseTo(p1.entries[0].materials[0].quantity, 3);
    expect(await refusal(inT((ctx) => floor().finish(ctx, wo.id, op2.seq, {})))).toBe(`Finish ${op1.seq} ${op1.label} first: more may still come from it`);
    // A sheeting entry printing already used is not cancelled
    expect(await refusal(inT((ctx) => floor().cancelEntry(ctx, wo.id, op1.seq, 1, 'wrong count')))).toBe(`${op2.seq} ${op2.label} used ${half - 10} ${op2.inUnit} of ${op1.label}'s output: cancel its entries first`);
    // A printing entry cancelled: its ink back on the floor and on its MR line; recorded again
    await inT((ctx) => floor().cancelEntry(ctx, wo.id, op2.seq, 1, 'wrong count'));
    expect((await inT((ctx) => mrs().get(ctx, mrId))).lines.find((l) => l.id === inks[0].id)?.issuedQty).toBe(0);
    await inT((ctx) => floor().record(ctx, wo.id, op2.seq, { good: half - 10 }));

    // Sheeting finished once its input is all used; printing finished short with why; the plate back, Ready (inspection off)
    const rest = op1.outQty - half;
    await inT((ctx) => floor().record(ctx, wo.id, op1.seq, { good: rest }));
    expect(await wipLeft()).toBeCloseTo(0, 3);
    const s1 = await inT((ctx) => floor().finish(ctx, wo.id, op1.seq, {}));
    expect([s1.run?.status, s1.op.state, used1 > 0]).toEqual(['done', 'Done', true]);
    expect(await refusal(inT((ctx) => floor().record(ctx, wo.id, op1.seq, { good: 1 })))).toBe(`${op1.label} is finished`);
    expect(await refusal(inT((ctx) => floor().finish(ctx, wo.id, op2.seq, {})))).toMatch(/ready for it are not used: why\? Choose a reason/);
    const s2 = await inT((ctx) => floor().finish(ctx, wo.id, op2.seq, { reason: 'PAPER_SHORT', note: 'kept for the next run' }));
    expect([s2.run?.status, s2.run?.shortReasonLabel, s2.run?.shortNote]).toEqual(['done', 'Paper finished', 'kept for the next run']);
    expect((await owner.query(`select condition, usage_count from tools where id = $1`, [plateTool])).rows[0]).toEqual({ condition: 'ready', usage_count: half - 10 });
    expect((await owner.query(`select status from tool_reservations where tool_id = $1`, [plateTool])).rows.map((r) => r.status)).toEqual(['released']);

    // Running: its board and its MR are locked; the list shows each operation where it stands; the ledger agrees
    expect(await refusal(inT((ctx) => orders().unreleaseOperation(ctx, wo.id, op2.seq, 'the press is down for a day')))).toBe(`Operation ${op2.seq} (${op2.label}) is started on the shop floor: it stays released`);
    expect(await refusal(inT((ctx) => mrs().cancel(ctx, mrId, 'the customer cancelled')))).toMatch(/has stock issued to it/);
    expect(await refusal(inT((ctx) => mrs().close(ctx, mrId, 'the customer took less')))).toBe(`${wo.number} is running on the shop floor: ${sent.mr?.number} is not changed now`);
    expect((await inT((ctx) => board().plan(ctx, wo.id))).placeWhy).toBeNull();
    expect(await refusal(inT((ctx) => board().takeOff(ctx, wo.id, op2.seq)))).toBe(`Operation ${op2.seq} (${op2.label}) is released: take it back to scheduling on its card to change its slot`);
    expect((await inT((ctx) => floor().console(ctx, wo.id, released.operations[2].seq))).startWhy).toEqual([`${released.operations[2].label} is not released yet: release it on its card on the Shop Floor`]);
    const list = await inT((ctx) => floor().list(ctx, {}));
    // Not released yet: still to schedule (the Schedule Board is merged into the Shop Floor, owner 2026-12-25)
    expect(list.data.filter((r) => r.woId === wo.id).map((r) => [r.seq, r.state, r.tab])).toEqual(released.operations.map((o, i) => [o.seq, i < 2 ? 'Done' : 'Placed', i < 2 ? 'done' : 'schedule']));
    // In house or outside is decided once, on the board (owner 2026-12-25): one placed outside and released is not run
    // on the shop floor (no way to choose at the start); it reads Job work there, waiting for that step
    const op3 = released.operations[2];
    await owner.query(`update schedule_slots set mode = 'outside', machine_id = coalesce(machine_id, $3), send_date = coalesce(slot_date, current_date), return_date = coalesce(slot_date, current_date) + 1 where wo_id = $1 and seq = $2 and status = 'assigned'`, [wo.id, op3.seq, press.id]);
    await owner.query(`update work_order_operations set released_at = now() where wo_id = $1 and seq = $2`, [wo.id, op3.seq]);
    const outside = `${op3.label} is placed at a job worker on its card: it runs there (Job Work), not on a machine here. To run it in house, take it back to scheduling and place it on a machine`;
    const c3 = await inT((ctx) => floor().console(ctx, wo.id, op3.seq));
    expect([c3.startWhy, 'ways' in c3.start, 'plannedWay' in c3.start]).toEqual([[outside], false, false]);
    // Its material starts with what the operations before it gave on (owner 2026-12-25)
    expect(c3.inputs.map((x) => [x.seq, x.gave, x.uom, x.planned, x.used])).toEqual(c3.beforeForward.map((b) => [b.seq, b.forward, op3.inUnit, op3.inQty, 0]));
    expect(c3.inputs.length).toBe(op3.after.length);
    expect(c3.inputs.every((x) => x.left === c3.inputLeft)).toBe(true);
    expect(await refusal(inT((ctx) => floor().start(ctx, wo.id, op3.seq, { operatorId: ravi.id })))).toBe(`${op3.label} can't start: ${outside}`);
    expect((await inT((ctx) => floor().list(ctx, {}))).data.find((r) => r.woId === wo.id && r.seq === op3.seq)).toMatchObject({ state: 'Job work', tab: 'waiting' });
    // The Shop Floor by work order (owner 2026-12-25): one row each, its operations counted; it opens a board of cards
    const row = (await inT((ctx) => floor().orders(ctx, {}))).data.find((r) => r.woId === wo.id);
    expect(row).toMatchObject({ woNumber: wo.number, operations: released.operations.length, done: 2, running: 0, ready: 0, tab: 'waiting' });
    expect(row?.now).toContain(`${op3.seq} ${op3.label}: Job work`);
    expect((await inT((ctx) => floor().orders(ctx, { tab: 'running' }))).data.some((r) => r.woId === wo.id)).toBe(false);
    expect((await inT((ctx) => floor().orderCounts(ctx))).waiting).toBeGreaterThanOrEqual(1);
    const board2 = await inT((ctx) => floor().board(ctx, wo.id));
    expect(board2.wo.number).toBe(wo.number);
    expect(board2.cards.map((c) => [c.seq, c.tab])).toEqual(released.operations.map((o, i) => [o.seq, i < 2 ? 'done' : i === 2 ? 'waiting' : 'schedule']));
    expect(row).toMatchObject({ placed: released.operations.length });
    expect(row?.ends).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    expect(board2.cards.map((c) => c.after.map((a) => a.seq))).toEqual(released.operations.map((o) => o.after));
    expect(board2.cards[0].finishedAt).not.toBeNull();
    expect(await inT((ctx) => app.get(IssueCheckService).mrIssueDifferences(ctx))).toEqual([]);
    await inT((ctx) => app.get(SettingsService).set(ctx, NEXT_STEP_STARTS, 'finished', { plantId: t.ahd }));
  });

  /**
   * A work order on the floor (as the steps before it: MR approved, all held, every operation placed, the plate ready),
   * its first `release` operations released, the first one's board issued, the floor holding its inks; two operators
   * (Ravi runs the press and every skill; Mohan, QC, runs nothing)
   */
  const onTheFloor = async (release: number, code: string, film?: { itemId: string; quantity: number }, boardBatch?: string, orderInput: Partial<OrderInput> = {}) => {
    const board = () => app.get(ScheduleService);
    const admin = await app.get(AuthService).principal(t.users.admin.token);
    const { plan: draft } = await approvedPlan(orderInput);
    // A film the die-cut step uses (as a lamination's at a job worker): a line of the plan for that step
    if (film) {
      const seq = (await inT((ctx) => plans().get(ctx, draft.id))).steps.find((x) => x.operation === 'die_cut')!.seq;
      const [{ n }] = (await owner.query('select coalesce(max(line_no), 0)::int as n from job_plan_lines where plan_id = $1', [draft.id])).rows;
      await owner.query(`insert into job_plan_lines (tenant_id, plan_id, line_no, kind, step_seq, item_id, item_name, quantity, unit, how, status, missing)
        values ($1, $2, $3, 'film', $4, $5, 'Film for the job worker', $6, 'Kg', 'test', 'complete', '{}')`, [t.tenantId, draft.id, n + 1, seq, film.itemId, film.quantity]);
    }
    const p = await inT((ctx) => plans().approve(ctx, draft.id));
    const wo = await inT((ctx) => orders().fromJobPlan(ctx, p.id), 'maker');
    const sent = await inT((ctx) => orders().sendMr(ctx, wo.id), 'maker');
    const mrId = sent.mr!.id;
    const lines = sent.mr!.lines;
    await inT((ctx) => mrs().review(ctx, admin, mrId, lines.map((l) => ({ lineId: l.id, decision: 'approve' as const }))));
    const [existing] = (await owner.query(`select id from storage_locations where tenant_id = $1 and code = 'FLOOR'`, [t.tenantId])).rows;
    const floorPlace = existing ?? await inT((ctx) => app.get(OrgService).createStorageLocation(ctx, { plantId: t.ahd, code: 'FLOOR', name: 'Production floor', kind: 'production' }));
    const atFloor = await inT(async (ctx) => app.get(MaterialIssueService).usedAtStep(ctx, { mrType: 'job', jobDocId: wo.id, plantId: t.ahd, lines }));
    for (const l of lines) {
      // The film in two batches: Z-FIRST received first, A-SECOND after it (issued in that order, used by batch)
      if (film && l.itemId === film.itemId) {
        for (const [batch, share] of [['Z-FIRST', 0.6], ['A-SECOND', 0.4]] as const) await inT((ctx) => app.get(StockLedgerService).post(ctx, { lines: [{ movementType: 'opening', itemId: l.itemId, storageLocationId: t.store, batch, quantity: roundTo(l.quantity * share, 3), rate: 10 }] }));
        continue;
      }
      await inT((ctx) => app.get(StockLedgerService).post(ctx, { lines: [{ movementType: 'opening', itemId: l.itemId, storageLocationId: atFloor.has(l.itemId) ? floorPlace.id : t.store, ...(boardBatch && !atFloor.has(l.itemId) ? { batch: boardBatch } : {}), quantity: l.quantity, rate: 10 }] }));
    }
    await inT((ctx) => orders().markReady(ctx, wo.id), 'maker');
    await inT((ctx) => app.get(ProcessStepsService).makeFromSheet(ctx, { jobSheetId: wo.jobSheetId, kind: 'printing_plate' }));
    const step = (await inT((ctx) => orders().get(ctx, wo.id))).tools.find((x) => x.kind === 'printing_plate');
    const plateTool = (await owner.query(`insert into tools (tenant_id, kind, code, name, artwork_number) values ($1, 'printing_plate', $2, 'Plate set', $3) returning id`, [t.tenantId, `PL-${code}`, `AW-${code}`])).rows[0].id as string;
    await owner.query(`update process_steps set tool_id = $1 where id = $2`, [plateTool, step?.stepId]);
    await owner.query(`update documents set status = 'done' where id = $1`, [step?.stepId]);
    const [shift] = (await owner.query(`select id from shifts where tenant_id = $1 and plant_id = $2 and name = 'Day'`, [t.tenantId, t.ahd])).rows;
    const day = (shift ?? (await owner.query(`insert into shifts (tenant_id, plant_id, name, starts_at, ends_at) values ($1, $2, 'Day', '09:00', '21:00') returning id`, [t.tenantId, t.ahd])).rows[0]).id as string;
    const press = await inT((ctx) => app.get(MachinesService).create(ctx, { code: `${code}-P`, name: `${code} Press`, plantId: t.ahd, operationKinds: ['printing'], speedPerHour: 10000, makeReadyMinutes: 15, maxColours: 4 }));
    let when = addDays(localToday('Asia/Kolkata'), 1);
    for (const op of (await inT((ctx) => orders().get(ctx, wo.id))).operations) {
      const offer = (await inT((ctx) => board().plan(ctx, wo.id))).operations.find((o) => o.seq === op.seq)!;
      const m = offer.machines.find((x) => x.id === press.id) ?? offer.machines.find((x) => !x.why);
      const input = m ? { mode: 'machine', machineId: m.id, date: when, shiftId: day } : offer.modes.includes('manual') ? { mode: 'manual', date: when, shiftId: day } : { mode: 'outside', machineId: offer.jobWorkers[0].id, sendDate: when, returnDate: when };
      await inT((ctx) => board().place(ctx, wo.id, op.seq, input));
      when = addDays(when, 1);
    }
    for (const o of (await inT((ctx) => orders().get(ctx, wo.id))).operations.slice(0, release)) await inT((ctx) => board().releaseOperation(ctx, wo.id, o.seq));
    const released = await inT((ctx) => orders().get(ctx, wo.id));
    const op1 = released.operations[0];
    if (release) {
      const slip = (await inT((ctx) => orders().requestIssue(ctx, wo.id, op1.seq), 'maker')).operations[0].issueRequests[0];
      await inT((ctx) => app.get(MaterialIssueService).issue(ctx, slip.id));
    }
    const people = app.get(FloorPeopleService);
    const kinds = released.operations.map((o) => ({ operation: o.operation }));
    const ravi = await inT((ctx) => people.create(ctx, admin, { code: `${code}-R`, name: `Ravi ${code}`, plantId: t.ahd, workCentreIds: [press.id], skills: kinds }));
    const mohan = await inT((ctx) => people.create(ctx, admin, { code: `${code}-M`, name: `Mohan ${code}`, plantId: t.ahd, workCentreIds: [], skills: [] }));
    return { wo, p, mrId, lines, released, ops: released.operations, ravi, mohan, press, day, floorPlace, plateTool, admin };
  };

  test('owner 2027-01-02: a step is not released without a material rejected at Review until it is asked again or its rejection accepted; the MR waits for that answer', async () => {
    const floor = () => app.get(ShopFloorService);
    const job = await onTheFloor(1, 'MRJ');
    const { wo, ravi, mrId, admin } = job;
    const [op1, op2] = job.ops;
    await inT((ctx) => floor().start(ctx, wo.id, op1.seq, { operatorId: ravi.id }));
    await inT((ctx) => floor().record(ctx, wo.id, op1.seq, { good: op1.outQty }));
    await inT((ctx) => floor().finish(ctx, wo.id, op1.seq, {}));
    const ink = job.released.mr!.lines.find((l) => l.stepSeq === op2.seq)!;
    const material = async () => (await inT((ctx) => orders().get(ctx, wo.id))).operations.find((o) => o.seq === op2.seq)!.releaseChecks.find((c) => c.key === 'material')!;
    // As rejected at the review before the job ran (decisions are not changed while it runs)
    const reject = () => owner.query(`update mr_lines set decision = 'rejected', approved_qty = null, decision_reason = 'Wrong shade' where id = $1`, [ink.id]);
    expect((await material()).ok).toBe(true);
    const release = () => inT((ctx) => app.get(ScheduleService).releaseOperation(ctx, wo.id, op2.seq));

    await reject();
    expect((await material()).says).toContain(`Rejected, resubmit it or accept the rejection on ${job.released.mr!.number}`);
    expect(await refusal(release())).toMatch(/is not released: Material: .*Rejected, resubmit it or accept the rejection/);
    // Asked again and approved: ready as before
    await inT((ctx) => mrs().resubmitRejected(ctx, admin, mrId, [{ lineId: ink.id, quantity: ink.quantity }]));
    expect((await material()).ok).toBe(false);
    await inT((ctx) => mrs().review(ctx, admin, mrId, [{ lineId: ink.id, decision: 'approve' as const }]));
    expect((await material()).ok).toBe(true);

    // Rejected again, the rest of the MR issued: it is not fulfilled over the open rejection; accepted, it is, and the step goes on without it
    await reject();
    await owner.query(`update mr_lines set issued_qty = approved_qty where mr_id = $1 and decision = 'approved'`, [mrId]);
    expect((await inT((ctx) => mrs().fulfilIfDone(ctx, mrId))).status).toBe('approved');
    expect(await refusal(release())).toMatch(/Material: .*Rejected/);
    expect((await inT((ctx) => mrs().acceptRejection(ctx, mrId, [ink.id]))).status).toBe('fulfilled');
    await release();
    expect((await inT((ctx) => orders().get(ctx, wo.id))).operations.find((o) => o.seq === op2.seq)!.released).toBe(true);
  });

  test('a later step is released once its MR is fulfilled (2026-12-25: the first step took everything; found by the order run)', async () => {
    const floor = () => app.get(ShopFloorService);
    const job = await onTheFloor(1, 'MF1');
    const { wo, ravi, mrId } = job;
    const [op1, op2] = job.ops;
    await inT((ctx) => floor().start(ctx, wo.id, op1.seq, { operatorId: ravi.id }));
    await inT((ctx) => floor().record(ctx, wo.id, op1.seq, { good: op1.outQty }));
    await inT((ctx) => floor().finish(ctx, wo.id, op1.seq, {}));
    // Here the MR keeps other lines open: made fulfilled as S04's was once its first step took the last of it
    await owner.query(`update documents set status = 'fulfilled' where id = $1`, [mrId]);
    const before = (await inT((ctx) => orders().get(ctx, wo.id))).operations.find((o) => o.seq === op2.seq)!;
    expect(before.releaseChecks.find((c) => c.key === 'material')?.ok ?? true).toBe(true);
    await inT((ctx) => app.get(ScheduleService).releaseOperation(ctx, wo.id, op2.seq));
    expect((await inT((ctx) => orders().get(ctx, wo.id))).operations.find((o) => o.seq === op2.seq)!.released).toBe(true);
  });

  test('the first sheet checked at Start (owner 2026-12-25, the default): Start asks its result; a Fail does not start it; a Pass starts it, its start time then, output open', async () => {
    const floor = () => app.get(ShopFloorService);
    await inT((ctx) => app.get(OperationTypesService).setNeeds(ctx, 'printing', { inProcessCheck: true, firstPieceCheck: true }));
    const job = await onTheFloor(1, 'FS1');
    const { wo, ravi, mohan } = job;
    const [op1, op2] = job.ops;
    await inT((ctx) => app.get(QcCheckListService).create(ctx, { name: 'Printing first sheet FS1', stage: 'in_process', operation: 'printing', parameters: [
      { parameter: 'Registration', expected: 'Pass' }, { parameter: 'Carton length', numeric: true, min: 199.5, max: 200.5, unit: 'mm' },
    ] }));
    await inT((ctx) => app.get(ScheduleService).releaseOperation(ctx, wo.id, op2.seq));
    await inT((ctx) => floor().start(ctx, wo.id, op1.seq, { operatorId: ravi.id }));
    await inT((ctx) => floor().record(ctx, wo.id, op1.seq, { good: op1.outQty }));
    await inT((ctx) => floor().finish(ctx, wo.id, op1.seq, {}));
    await inT((ctx) => app.get(SettingsService).set(ctx, FIRST_SHEET_AT_START, true));
    const before = await inT((ctx) => floor().console(ctx, wo.id, op2.seq));
    expect([before.qc.firstSheetAtStart, before.qc.template?.points.length, before.canStart]).toEqual([true, 2, true]);
    const pass = [{ parameter: 'Registration', value: 'Pass' }, { parameter: 'Carton length', value: 200 }];
    const start = (firstSheet?: { inspectorId: string; points: { parameter: string; value: unknown }[] }) => inT((ctx) => floor().start(ctx, wo.id, op2.seq, { operatorId: ravi.id, ...(firstSheet ? { firstSheet } : {}) }));
    expect(await refusal(start())).toBe('Printing asks first-sheet QC: give its result at Start (the inspector and every check point); it starts once a first sheet passes');
    expect(await refusal(start({ inspectorId: ravi.id, points: pass }))).toBe(`${ravi.name} ran Printing: another person inspects it`);
    expect(await refusal(start({ inspectorId: mohan.id, points: pass.slice(0, 1) }))).toMatch(/^Mark every check point: Carton length/);
    // Out of its limits: not started, nothing kept; the setup is adjusted and a new first sheet checked
    expect(await refusal(start({ inspectorId: mohan.id, points: [pass[0], { parameter: 'Carton length', value: 201 }] }))).toBe('The first sheet failed QC: adjust the setup and check a new first sheet; Printing starts once one passes');
    expect((await owner.query('select count(*)::int as n from work_order_runs where wo_id = $1 and seq = $2', [wo.id, op2.seq])).rows[0].n).toBe(0);
    // Passed: started now, its first sheet approved by Mohan, output open at once
    const started = await start({ inspectorId: mohan.id, points: pass });
    expect([started.run?.status, started.qc.firstSheet, started.recordWhy, started.qc.firstSheetAtStart]).toEqual(['running', 'approved', null, false]);
    expect(started.qc.records.map((r) => [r.kind, r.result, r.inspectorName])).toEqual([['first_sheet', 'approved', mohan.name]]);
    await inT((ctx) => floor().record(ctx, wo.id, op2.seq, { good: 10, run: 10 }));
    // A process asking no first sheet starts as before
    expect((await inT((ctx) => floor().console(ctx, wo.id, op1.seq))).qc.firstSheetAtStart).toBe(false);
  });

  test('the operator\'s phone (owner 2026-12-26): given by the supervisor, first sheet by the operator, pause and finish count good, waste and material, help stops it or asks; QC then finishes it', async () => {
    const floor = () => app.get(ShopFloorService);
    const phone = () => app.get(OperatorLinkService);
    await inT((ctx) => app.get(OperationTypesService).setNeeds(ctx, 'printing', { inProcessCheck: true, firstPieceCheck: true }));
    const job = await onTheFloor(1, 'PH1');
    const { wo, ravi, mohan, plateTool, press } = job;
    const [op1, op2] = job.ops;
    await inT((ctx) => app.get(QcCheckListService).create(ctx, { name: 'Printing PH1', stage: 'in_process', operation: 'printing', parameters: [
      { parameter: 'Registration', expected: 'Pass' }, { parameter: 'Carton length', numeric: true, min: 199.5, max: 200.5, unit: 'mm' },
    ] }));
    // Dynamic QC (0368): a list for this product is asked before the operation's own, one for its customer after the
    // product's; its points carry the target, the instrument and the samples; taken off, the operation's list is asked again
    const lists = () => app.get(QcCheckListService);
    const made = (await owner.query(`select o.product_id, o.client_id from work_orders w join orders_received o on o.id = w.order_id where w.id = $1`, [wo.id])).rows[0];
    const templateOf = async () => (await inT((ctx) => app.get(InProcessQcService).templateFor(ctx, wo.id, 'printing', ['printing'])))?.name;
    expect(await templateOf()).toBe('Printing PH1');
    const shade = { parameter: 'Delta-E', numeric: true, max: 2, target: 1, samples: 3, instrument: 'Spectrophotometer', unit: 'dE' };
    expect(await refusal(inT((ctx) => lists().create(ctx, { name: 'Bad target', stage: 'in_process', operation: 'printing', productIds: [made.product_id], parameters: [{ ...shade, target: 3 }] })))).toBe('Row 1: the target (3) is outside its min and max');
    expect(await refusal(inT((ctx) => lists().create(ctx, { name: 'Bad samples', stage: 'in_process', operation: 'printing', productIds: [made.product_id], parameters: [{ ...shade, samples: 11 }] })))).toBe('Row 1: 1 to 10 samples are read');
    expect(await refusal(inT((ctx) => lists().create(ctx, { name: 'Final for a product', stage: 'final', productIds: [made.product_id], parameters: [shade] })))).toBe('Only an in-process check list is for named products or customers');
    const forClient = await inT((ctx) => lists().create(ctx, { name: 'Printing for the customer', stage: 'in_process', operation: 'printing', clientIds: [made.client_id], parameters: [{ parameter: 'Customer shade card', expected: 'Pass' }] }));
    expect(await templateOf()).toBe('Printing for the customer');
    const forProduct = await inT((ctx) => lists().create(ctx, { name: 'Printing for the product', stage: 'in_process', operation: 'printing', productIds: [made.product_id], parameters: [shade] }));
    expect(forProduct.parameters[0]).toMatchObject({ target: 1, samples: 3, instrument: 'Spectrophotometer', spec: 'At most 2 dE (target 1, 3 samples, by Spectrophotometer)' });
    expect(forProduct.products).toHaveLength(1);
    expect(await refusal(inT((ctx) => lists().create(ctx, { name: 'Printing for the product again', stage: 'in_process', operation: 'printing', productIds: [made.product_id], parameters: [shade] })))).toMatch(/^Printing for the product already covers one of those products/);
    const asked = await inT((ctx) => app.get(InProcessQcService).templateFor(ctx, wo.id, 'printing', ['printing']));
    expect([asked?.name, asked?.points]).toEqual(['Printing for the product', [{ parameter: 'Delta-E', numeric: true, min: null, max: 2, expected: null, unit: 'dE', target: 1, instrument: 'Spectrophotometer', samples: 3 }]]);
    await inT((ctx) => lists().setActive(ctx, forProduct.id, false));
    await inT((ctx) => lists().setActive(ctx, forClient.id, false));
    expect(await templateOf()).toBe('Printing PH1');
    await inT((ctx) => app.get(ScheduleService).releaseOperation(ctx, wo.id, op2.seq));
    await inT((ctx) => floor().start(ctx, wo.id, op1.seq, { operatorId: ravi.id }));
    await inT((ctx) => floor().record(ctx, wo.id, op1.seq, { good: op1.outQty }));
    await inT((ctx) => floor().finish(ctx, wo.id, op1.seq, {}));

    // Given to Ravi (authorised), not to Mohan; not sent on WhatsApp here (no mobile), the link copied instead
    const give = (personId: string, extra = {}) => inT((ctx) => phone().send(ctx, wo.id, op2.seq, { personId, ...extra }, 'off in this test'));
    expect(await refusal(give(mohan.id))).toBeTruthy();
    expect((await give(ravi.id)).message).toMatch(/^Not sent on WhatsApp \(no mobile number/);
    const linkPath = async (personId: string) => (await inT((ctx) => (phone() as unknown as { linkOf: (c: Ctx, id: string) => Promise<{ path: string }> }).linkOf(ctx, personId))).path;
    const path = await linkPath(ravi.id);
    expect(await linkPath(ravi.id)).toBe(path);
    const url = `/api/public${path}`;
    const get = async () => (await http().get(url)).body.data;
    const press1 = async (action: string, body: Record<string, unknown> = {}) => { const r = await http().post(`${url}/${action}`).send({ job: key, ...body }); return r.status === 200 ? r.body.data : r.body.errorCode ?? r.body.message; };
    let page = await get();
    expect([page.name, page.jobs.length, page.jobs[0].state, page.jobs[0].inQty]).toEqual([ravi.name, 1, 'ready', op2.inQty]);
    const key = page.jobs[0].key as string;
    // Nothing of the customer or a price on it; another link opens nothing
    expect(JSON.stringify(page)).not.toMatch(/client|customer|price|rate"/i);
    expect((await http().get(url.replace(/.{4}$/, '0000'))).status).toBe(404);

    // Start waits for the first sheet; one point not OK: nothing runs, the supervisor sees it; all OK: it runs
    expect(await press1('start')).toBe('first_sheet');
    const pts = (length: number) => ({ points: [{ parameter: 'Registration', value: 'Pass' }, { parameter: 'Carton length', value: length }] });
    expect(await press1('first-sheet', { points: pts(200).points.slice(0, 1) })).toBe('missing');
    // Not OK: its photo and why are asked (owner 2026-12-27), "Other" in words too; all of it told to the supervisor
    const photo = `data:image/jpeg;base64,${Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 0, 0xff, 0xd9]).toString('base64')}`;
    expect(page.reasons.sheet.map((r: { code: string }) => r.code)).toEqual(expect.arrayContaining(['COLOUR', 'REGISTER', 'SIZE', 'OTHER']));
    expect(await press1('first-sheet', { ...pts(205), reason: 'SIZE' })).toBe('photo_needed');
    expect(await press1('first-sheet', { ...pts(205), photo })).toBe('reason_needed');
    expect(await press1('first-sheet', { ...pts(205), photo, reason: 'NOT_LISTED' })).toBe('reason_needed');
    expect(await press1('first-sheet', { ...pts(205), photo, reason: 'OTHER', note: ' ' })).toBe('note_needed');
    expect((await press1('first-sheet', { ...pts(205), photo, reason: 'OTHER', note: 'Cut mark missing' })).firstSheetResult).toBe('rejected');
    expect((await inT((ctx) => phone().panel(ctx, wo.id, op2.seq))).reports.map((r) => [r.result, r.note])).toEqual([['rejected', 'Other: Cut mark missing']]);
    // Held (owner 2026-12-27): the operation reads Rejected and the operator can't go on until the supervisor has acted
    const stateNow = async () => [(await get()).jobs[0].state, (await inT((ctx) => floor().console(ctx, wo.id, op2.seq))).op.state];
    expect(await stateNow()).toEqual(['rejected', 'Rejected']);
    expect(await press1('first-sheet', pts(200))).toBe('rejected');
    expect(await press1('start')).toBe('first_sheet');
    const held = (await inT((ctx) => floor().board(ctx, wo.id))).cards.find((x) => x.seq === op2.seq);
    expect([held?.state, held?.tab, held?.rejectedWhy]).toEqual(['Rejected', 'ready', 'Other: Cut mark missing']);
    const [report] = (await inT((ctx) => phone().panel(ctx, wo.id, op2.seq))).reports;
    expect(await refusal(inT((ctx) => phone().answer(ctx, wo.id, op2.seq, report.id, 'ready')))).toBe('Choose what is done with it');
    await inT((ctx) => phone().answer(ctx, wo.id, op2.seq, report.id, 'recheck'));
    expect(await refusal(inT((ctx) => phone().answer(ctx, wo.id, op2.seq, report.id, 'recheck')))).toBe('It is answered already');
    expect(await stateNow()).toEqual(['ready', 'Ready']);
    page = await press1('first-sheet', pts(200));
    expect([page.firstSheetResult, page.jobs[0].state]).toEqual(['approved', 'running']);
    let c = await inT((ctx) => floor().console(ctx, wo.id, op2.seq));
    expect([c.run?.operatorName, c.qc.firstSheet, c.qc.records.map((r) => r.inspectorName)]).toEqual([ravi.name, 'approved', [ravi.name]]);
    expect((await inT((ctx) => phone().panel(ctx, wo.id, op2.seq))).reports.map((r) => [r.kind, r.result])).toEqual([['first_sheet', 'approved'], ['first_sheet', 'rejected']]);

    // A tea break asks no count; day over asks it, once however often it is pressed
    page = await press1('pause', { reason: 'BREAK' });
    expect([page.jobs[0].state, page.jobs[0].good]).toEqual(['paused', 0]);
    expect((await press1('resume')).jobs[0].state).toBe('running');
    expect(await press1('pause', { reason: 'DAY_OVER', scanId: 'x', good: op2.inQty + 1, waste: 0 })).toBe('too_many');
    const day = { reason: 'DAY_OVER', scanId: 'PH-1', good: 600, waste: 20 };
    page = await press1('pause', day);
    expect([page.jobs[0].state, page.jobs[0].good, page.jobs[0].waste, page.jobs[0].pause.code]).toEqual(['paused', 600, 20, 'DAY_OVER']);
    expect((await press1('pause', day)).repeated).toBe(true);
    c = await inT((ctx) => floor().console(ctx, wo.id, op2.seq));
    expect([c.entries.length, c.entries[0].operatorName, c.inputUsed]).toEqual([1, ravi.name, 620]);
    await press1('resume');

    // More material asked: it waits for approval, the job runs on; not asked twice
    const ink = page.jobs[0].materials[0];
    expect((await press1('material', { material: ink.id, quantity: ink.planned / 10, reason: 'SHORT' })).jobs[0].asks[0]).toMatchObject({ status: 'asked', name: ink.name });
    expect(await press1('material', { material: ink.id, quantity: 1, reason: 'SHORT' })).toBe('asked_already');

    // The plate: it stops, its count owed; started again once the supervisor says it is ready
    page = await press1('tool', { tool: plateTool });
    expect([page.jobs[0].state, page.jobs[0].blocked]).toEqual(['count', 'tool']);
    expect(await press1('resume')).toBe('count');
    expect((await press1('count', { scanId: 'PH-2', good: 10, waste: 0 })).jobs[0]).toMatchObject({ state: 'paused', good: 610, blocked: 'tool' });
    expect(await press1('resume')).toBe('tool');
    const plate = (await inT((ctx) => phone().panel(ctx, wo.id, op2.seq))).reports[0];
    expect([plate.kind, plate.status, plate.toolCode]).toEqual(['tool', 'open', 'PL-PH1']);
    await inT((ctx) => phone().answer(ctx, wo.id, op2.seq, plate.id, 'damaged'));
    expect((await owner.query('select condition from tools where id = $1', [plateTool])).rows[0].condition).toBe('damaged');
    expect(await refusal(inT((ctx) => phone().answer(ctx, wo.id, op2.seq, plate.id, 'ready')))).toMatch(/make it Ready in Tooling first/);
    await owner.query(`update tools set condition = 'ready' where id = $1`, [plateTool]);
    await inT((ctx) => phone().answer(ctx, wo.id, op2.seq, plate.id, 'ready'));
    expect((await press1('resume')).jobs[0].state).toBe('running');

    // The machine: down at once, its count asked after (none made: nothing recorded); resumed once maintenance released it
    page = await press1('machine');
    expect([page.jobs[0].state, page.jobs[0].blocked]).toEqual(['count', 'machine']);
    expect((await press1('count', { good: 0, waste: 0 })).jobs[0].state).toBe('paused');
    expect(await press1('resume')).toBe('machine_down');
    const [stop] = (await owner.query('select id, fault from machine_downtimes where machine_id = $1', [press.id])).rows;
    expect(stop.fault).toBe(`Machine broken: ${ravi.name}, told from the phone`);
    for (const [step, note] of [['repair', 'Fitter called'], ['test', '50 test sheets fine'], ['release', 'Back in service']]) await inT((ctx) => app.get(DowntimeService).step(ctx, stop.id, step, { note }));
    // A repaired machine asks its first sheet again (step 11), on the phone too
    page = await press1('resume');
    expect(page.jobs[0].state).toBe('first_sheet');
    expect((await press1('first-sheet', pts(200))).jobs[0].state).toBe('running');

    // Finish with some not made: why is asked; then it waits for QC and leaves the phone, and QC's check finishes it
    const last = { scanId: 'PH-3', good: 100, waste: 0 };
    expect(await press1('finish', last)).toBe('why_less');
    page = await press1('finish', { ...last, reason: (await get()).reasons.short[0].code });
    expect([page.finished, page.jobs]).toEqual(['qc', []]);
    c = await inT((ctx) => floor().console(ctx, wo.id, op2.seq));
    expect([c.op.state, c.run?.good, c.run?.status]).toEqual(['With QC', 710, 'running']);
    expect(await press1('pause', { reason: 'BREAK' })).toBe('not_yours');
    const inspect = (entryNo: number, accepted: number) => inT((ctx) => floor().inspect(ctx, wo.id, op2.seq, { kind: 'lot', entryNo, inspectorId: mohan.id, points: pts(200).points, accepted }));
    expect(await refusal(inT((ctx) => floor().inspect(ctx, wo.id, op2.seq, { kind: 'lot', entryNo: 1, inspectorId: ravi.id, points: pts(200).points, accepted: 600 })))).toMatch(/another person inspects it/);
    await inspect(1, 600);
    await inspect(2, 10);
    expect((await inspect(3, 100)).run?.status).toBe('done');

    // The link stopped: it opens nothing; the next one is another
    await inT((ctx) => phone().stop(ctx, ravi.id));
    expect((await http().get(url)).status).toBe(404);
    expect(await linkPath(ravi.id)).not.toBe(path);
  });

  test('the operator\'s phone where QC must approve the first sheet, and a job given on to the next operator', async () => {
    const floor = () => app.get(ShopFloorService);
    const phone = () => app.get(OperatorLinkService);
    await inT((ctx) => app.get(OperationTypesService).setNeeds(ctx, 'sheeting', { inProcessCheck: true, firstPieceCheck: true, firstPieceByQc: true }));
    await inT((ctx) => app.get(QcCheckListService).create(ctx, { name: 'Sheeting PH2', stage: 'in_process', operation: 'sheeting', parameters: [{ parameter: 'Size', expected: 'Pass' }] }));
    const job = await onTheFloor(1, 'PH2');
    const { wo, ravi, mohan, admin } = job;
    const [op1] = job.ops;
    const linkPath = async (personId: string) => `/api/public${(await inT((ctx) => (phone() as unknown as { linkOf: (c: Ctx, id: string) => Promise<{ path: string }> }).linkOf(ctx, personId))).path}`;
    const give = (personId: string) => inT((ctx) => phone().send(ctx, wo.id, op1.seq, { personId }, 'off'));
    await give(ravi.id);
    const url = await linkPath(ravi.id);
    const key = `${wo.id}.${op1.seq}`;
    const act = async (at: string, action: string, body: Record<string, unknown> = {}) => { const r = await http().post(`${at}/${action}`).send({ job: key, ...body }); return r.status === 200 ? r.body.data : r.body.errorCode ?? r.body.message; };
    const points = [{ parameter: 'Size', value: 'Pass' }];
    let page = await act(url, 'first-sheet', { points });
    expect([page.firstSheetResult, page.jobs[0].state]).toEqual(['wait_qc', 'wait_qc']);
    // Rejected by QC: held the same way, until the supervisor lets them check again
    await inT((ctx) => floor().inspect(ctx, wo.id, op1.seq, { kind: 'first_sheet', inspectorId: mohan.id, points: [{ parameter: 'Size', value: 'Fail' }], note: 'Colour is light' }));
    expect((await http().get(url)).body.data.jobs[0].state).toBe('rejected');
    const heldRow = await inT((ctx) => floor().board(ctx, wo.id)).then((b) => b.cards.find((x) => x.seq === op1.seq));
    expect([heldRow?.state, heldRow?.tab, heldRow?.rejectedWhy]).toEqual(['Rejected', 'running', 'QC: Colour is light']);
    expect(await act(url, 'first-sheet', { points })).toBe('rejected');
    await inT(async (ctx) => phone().answer(ctx, wo.id, op1.seq, (await phone().panel(ctx, wo.id, op1.seq)).reports[0].id, 'recheck'));
    expect((await act(url, 'first-sheet', { points })).jobs[0].state).toBe('wait_qc');
    await inT((ctx) => floor().inspect(ctx, wo.id, op1.seq, { kind: 'first_sheet', inspectorId: mohan.id, points }));
    page = (await http().get(url)).body.data;
    expect(page.jobs[0].state).toBe('running');
    expect((await inT((ctx) => phone().panel(ctx, wo.id, op1.seq))).reports[0].status).toBe('done');

    const sita = await inT((ctx) => app.get(FloorPeopleService).create(ctx, admin, { code: 'PH2-S', name: 'Sita PH2', plantId: t.ahd, workCentreIds: job.press ? [job.press.id] : [], skills: [{ operation: 'sheeting' }] }));
    expect(await refusal(give(sita.id))).toMatch(/they press Pause/);
    await act(url, 'pause', { reason: 'SHIFT_OVER', scanId: 'S-1', good: 50, waste: 0 });
    await give(sita.id);
    expect((await http().get(url)).body.data.jobs).toEqual([]);
    const next = await linkPath(sita.id);
    expect((await http().get(next)).body.data.jobs[0]).toMatchObject({ state: 'paused', good: 50 });
    expect((await act(next, 'resume')).jobs[0].state).toBe('running');
    expect((await inT((ctx) => floor().console(ctx, wo.id, op1.seq))).run?.operatorName).toBe('Sita PH2');

    // Finished with board left over: the store counts it back; the first sheet's photo is a file of the work order
    const board = (await http().get(next)).body.data.jobs[0].materials.find((m: { store: boolean }) => m.store);
    const jpg = `data:image/jpeg;base64,${Buffer.from([0xff, 0xd8, 0xff, 0xd9]).toString('base64')}`;
    const tool = await act(next, 'machine', { photo: jpg });
    expect(typeof tool === 'string' ? tool : tool.jobs[0].blocked).toMatch(/supervisor|machine/);
    const isDown = typeof tool !== 'string';
    if (isDown) {
      expect((await inT((ctx) => phone().panel(ctx, wo.id, op1.seq))).reports[0].photoFileId).toBeTruthy();
      await act(next, 'count', { good: 0, waste: 0 });
      const [stop] = (await owner.query('select id from machine_downtimes where wo_id = $1', [wo.id])).rows;
      for (const [step, note] of [['repair', 'Fitter called'], ['test', '50 test sheets fine'], ['release', 'Back in service']]) await inT((ctx) => app.get(DowntimeService).step(ctx, stop.id, step, { note }));
      await act(next, 'resume');
      await act(next, 'first-sheet', { points });
      await inT((ctx) => floor().inspect(ctx, wo.id, op1.seq, { kind: 'first_sheet', inspectorId: mohan.id, points }));
    }
    const reason = (await http().get(next)).body.data.reasons.short[0].code;
    const left = await act(next, 'finish', { scanId: 'S-2', good: 10, waste: 0, reason, leftOver: [{ id: board.id, quantity: board.planned * 100 }] });
    expect(left).toBe('left_too_many');
    page = await act(next, 'finish', { scanId: 'S-2', good: 10, waste: 0, reason, leftOver: [{ id: board.id, quantity: 5 }] });
    expect(page.finished).toBe('qc');
    const back = (await inT((ctx) => phone().panel(ctx, wo.id, op1.seq))).reports.find((r) => r.kind === 'left_over')!;
    expect([back.status, back.quantity, back.itemName]).toEqual(['open', 5, board.name]);
    const there = async () => (await inT((ctx) => floor().console(ctx, wo.id, op1.seq))).materials.find((m) => m.mrLineId === board.id)!.there;
    const was = await there();
    await inT((ctx) => phone().answer(ctx, wo.id, op1.seq, back.id, 'returned'));
    expect(await there()).toBe(roundTo(was - 5, 3));
    expect(await refusal(inT((ctx) => phone().answer(ctx, wo.id, op1.seq, back.id, 'none')))).toBe('It is answered already');
  });

  test('in-process QC (PDF pages 11-12, 25, 32): a process asking QC needs its template to be released; the first sheet passes before output; each lot split, only accepted goes on; held and rework checked again; finished once all is accounted for', async () => {
    const floor = () => app.get(ShopFloorService);
    const board = () => app.get(ScheduleService);
    const lists = () => app.get(QcCheckListService);
    // Printing asks QC of its first sheet and of each lot (Process Master)
    await inT((ctx) => app.get(OperationTypesService).setNeeds(ctx, 'printing', { inProcessCheck: true, firstPieceCheck: true }));
    const job = await onTheFloor(1, 'QC1');
    const { wo, ravi, mohan } = job;
    const [op1, op2, op3] = job.ops;
    expect([op1.operation, op2.operation, op3.operation]).toEqual(['sheeting', 'printing', 'die_cut']);
    // PDF page 12 step 02: without its template printing is not released
    const why = (await inT((ctx) => orders().get(ctx, wo.id))).operations[1].releaseWhy;
    expect(why).toContain('In-process QC: Printing asks QC of the first sheet and each lot but has no QC template: set one on the Process Master or make an in-process check list for it (Master › QC Check Lists)');
    expect(await refusal(inT((ctx) => board().releaseOperation(ctx, wo.id, op2.seq)))).toMatch(/no QC template/);
    const tpl = await inT((ctx) => lists().create(ctx, { name: 'Printing in-process QC1', stage: 'in_process', operation: 'printing', parameters: [
      { parameter: 'Registration', expected: 'Pass' }, { parameter: 'Shade', expected: 'Pass' }, { parameter: 'Carton length', numeric: true, min: 199.5, max: 200.5, unit: 'mm' },
    ] }));
    expect(tpl.version).toBe(1);
    expect((await inT((ctx) => orders().get(ctx, wo.id))).operations[1].releaseChecks.find((c) => c.key === 'qc')).toMatchObject({ ok: true, says: 'Printing in-process QC1 v1 for the first sheet and each lot' });
    await inT((ctx) => board().releaseOperation(ctx, wo.id, op2.seq));
    await inT((ctx) => board().releaseOperation(ctx, wo.id, op3.seq));

    // Sheeting asks no QC: run and finished as before
    await inT((ctx) => floor().start(ctx, wo.id, op1.seq, { operatorId: ravi.id }));
    expect((await inT((ctx) => floor().console(ctx, wo.id, op1.seq))).qc).toMatchObject({ firstSheetNeeded: false, lotsNeeded: false, why: 'This process asks no in-process QC (Process Master)' });
    await inT((ctx) => floor().record(ctx, wo.id, op1.seq, { good: op1.outQty }));
    await inT((ctx) => floor().finish(ctx, wo.id, op1.seq, {}));
    expect(op2.inQty).toBeGreaterThan(1100);

    // Printing started: no output until its first sheet passes (PDF page 12 step 03)
    await inT((ctx) => floor().start(ctx, wo.id, op2.seq, { operatorId: ravi.id }));
    // The run keeps the QC it started with: the Process Master changed meanwhile leaves it
    await inT((ctx) => app.get(OperationTypesService).setNeeds(ctx, 'printing', { inProcessCheck: false, firstPieceCheck: false }));
    expect((await inT((ctx) => floor().console(ctx, wo.id, op2.seq))).qc).toMatchObject({ firstSheetNeeded: true, lotsNeeded: true });
    await inT((ctx) => app.get(OperationTypesService).setNeeds(ctx, 'printing', { inProcessCheck: true, firstPieceCheck: true }));
    let c = await inT((ctx) => floor().console(ctx, wo.id, op2.seq));
    expect([c.qc.firstSheet, c.recordWhy, c.qc.template?.points.length, c.qc.inspectors.map((x) => [x.name, x.why])]).toEqual(['waiting', 'The first sheet waits for QC: no output is recorded until a first sheet passes (In-process QC)', 3,
      [[mohan.name, null], [ravi.name, 'Ran this operation: another person inspects it']]]);
    expect(await refusal(inT((ctx) => floor().record(ctx, wo.id, op2.seq, { good: 10 })))).toBe('Printing: The first sheet waits for QC: no output is recorded until a first sheet passes (In-process QC)');
    const pass = [{ parameter: 'Registration', value: 'Pass' }, { parameter: 'Shade', value: 'Pass' }, { parameter: 'Carton length', value: 200 }];
    const qc = (input: Record<string, unknown>) => inT((ctx) => floor().inspect(ctx, wo.id, op2.seq, { inspectorId: mohan.id, points: pass, ...input }));
    // The inspector is not the operator; every point marked
    expect(await refusal(qc({ kind: 'first_sheet', inspectorId: ravi.id }))).toBe(`${ravi.name} ran Printing: another person inspects it`);
    expect(await refusal(qc({ kind: 'first_sheet', points: pass.slice(0, 2) }))).toMatch(/^Mark every check point: Carton length/);
    // Out of its limits: a Fail, the first sheet rejected; output stays blocked until a new sheet passes
    const bad = await qc({ kind: 'first_sheet', points: [...pass.slice(0, 2), { parameter: 'Carton length', value: 201 }] });
    expect([bad.inspected.result, bad.qc.firstSheet, bad.recordWhy]).toEqual(['rejected', 'rejected', 'The first sheet failed QC: adjust the setup and send a new first sheet to QC']);
    expect((await qc({ kind: 'first_sheet' })).qc.firstSheet).toBe('approved');
    expect(await refusal(qc({ kind: 'first_sheet' }))).toBe('Printing\'s first sheet passed QC already');

    // A lot of 1,000: waits for QC; die cutting has nothing to take yet
    await inT((ctx) => floor().record(ctx, wo.id, op2.seq, { good: 1000 }));
    c = await inT((ctx) => floor().console(ctx, wo.id, op3.seq));
    expect(c.beforeForward).toEqual([{ seq: op2.seq, label: 'Printing', forward: 0, underQc: true }]);
    // PDF page 32: 900 accepted, 100 held with why; a failed point accepts nothing; the split must add up
    expect(await refusal(qc({ kind: 'lot', entryNo: 1, accepted: 900, held: 100 }))).toBe('Say why it is held (at least 3 characters)');
    expect(await refusal(qc({ kind: 'lot', entryNo: 1, accepted: 900, held: 90, holdReason: 'shade to check' }))).toMatch(/add up to 990/);
    expect(await refusal(qc({ kind: 'lot', entryNo: 1, accepted: 900, held: 100, holdReason: 'shade to check', points: [{ parameter: 'Registration', value: 'Fail' }, ...pass.slice(1)] }))).toMatch(/nothing can be accepted/);
    const split = await qc({ kind: 'lot', entryNo: 1, accepted: 900, held: 100, holdReason: 'shade to check' });
    expect(split.qc.lots).toEqual([expect.objectContaining({ entryNo: 1, good: 1000, pending: 0, accepted: 900, held: 100 })]);
    // The PDF's test: 900 go on; another sheet before the hold is decided is refused
    expect(await refusal(qc({ kind: 'lot', entryNo: 1, quantity: 1, accepted: 1 }))).toBe('Nothing of this lot is waiting for QC');
    expect((await inT((ctx) => floor().console(ctx, wo.id, op3.seq))).beforeForward[0].forward).toBe(900);
    // Finishing waits for QC to account for all of it
    expect(await refusal(inT((ctx) => floor().finish(ctx, wo.id, op2.seq, { reason: 'PAPER_SHORT' })))).toBe('Printing can\'t finish yet. QC first: 100 held (entry 1)');
    // The held 100 checked again: 60 pass, 30 to rework, 10 rejected; the rework checked again: 28 pass, 2 rejected
    await qc({ kind: 'recheck', entryNo: 1, from: 'held', accepted: 60, rework: 30, rejected: 10 });
    expect(await refusal(qc({ kind: 'recheck', entryNo: 1, from: 'held', accepted: 1 }))).toBe('Nothing of it is left to check again');
    const reworked = await qc({ kind: 'recheck', entryNo: 1, from: 'rework', accepted: 28, rejected: 2 });
    expect([reworked.qc.lots[0].word, reworked.qc.totals]).toEqual(['Rejected: decide (988 accepted, 12 rejected)', { accepted: 988, held: 0, rework: 0, rejected: 12, pending: 0, sorted: 0, useAsIs: 0, scrapped: 0, sortingPending: 0, sortingRejected: 0 }]);

    // A second lot cancelled with its entry: its QC goes with it, and what goes on drops back
    await inT((ctx) => floor().record(ctx, wo.id, op2.seq, { good: 50 }));
    await qc({ kind: 'lot', entryNo: 2, accepted: 50 });
    expect((await inT((ctx) => floor().console(ctx, wo.id, op3.seq))).beforeForward[0].forward).toBe(1038);
    await inT((ctx) => floor().cancelEntry(ctx, wo.id, op2.seq, 2, 'counted twice'));
    expect((await inT((ctx) => floor().console(ctx, wo.id, op3.seq))).beforeForward[0].forward).toBe(988);
    expect((await owner.query(`select count(*)::int as n from work_order_inspections where wo_id = $1 and cancelled_at is not null`, [wo.id])).rows[0].n).toBe(1);

    // The template changed: version 2; the records keep version 1 and the points they were marked on
    await inT((ctx) => lists().update(ctx, tpl.id, { name: tpl.name, stage: 'in_process', operation: 'printing', parameters: [{ parameter: 'Registration', expected: 'Pass' }] }));
    const recs = (await inT((ctx) => floor().console(ctx, wo.id, op2.seq))).qc.records;
    expect(recs.every((r) => r.templateVersion === 1 && r.points.length === 3)).toBe(true);
    expect((await inT((ctx) => lists().get(ctx, tpl.id))).version).toBe(2);

    // QC's queue: the lot done, the first sheet approved
    const queue = await inT((ctx) => floor().qcQueue(ctx, {}));
    expect(queue.data.filter((r) => r.woId === wo.id).map((r) => [r.what, r.tab, r.word])).toEqual([['First sheet', 'done', 'First sheet approved'], ['Entry 1', 'rejected', 'Rejected: decide (988 accepted, 12 rejected)']]);
    // Over the API: the right is QC's own (the maker has none of it)
    const url = `/compat/admin/shop-floor/${legacyId(wo.id)}/${op2.seq}/qc`;
    expect((await http().post(url).set(as('maker')).send({ kind: 'lot', entryNo: 1 })).status).toBe(403);
    expect((await http().get('/compat/admin/shop-floor/qc-queue?tab=done').set(as('maker'))).body.data.counts.done).toBeGreaterThanOrEqual(1);

    // Rejected sheets (owner 2026-12-26): every one decided before the step finishes; QC decides, no settings
    expect(await refusal(inT((ctx) => floor().finish(ctx, wo.id, op2.seq, { reason: 'PAPER_SHORT' })))).toBe('Printing can\'t finish yet. QC first: 12 rejected wait for a decision (entry 1)');
    const decide = (input: Record<string, unknown>) => inT((ctx) => floor().decide(ctx, wo.id, op2.seq, { entryNo: 1, ...input }));
    expect(await refusal(decide({ sorted: 12 }))).toMatch(/Whose are the rejected sheets\? Choose a reason/);
    expect(await refusal(decide({ sorted: 5, scrap: 5, cause: 'MACHINE' }))).toMatch(/add up to 10: they must make the 12 rejected/);
    expect(await refusal(decide({ sorted: 10, useAsIs: 2, cause: 'MACHINE' }))).toBe('Say why it is used as is (the concession, at least 3 characters)');
    expect(await refusal(decide({ quantity: 13, sorted: 13, cause: 'MACHINE' }))).toBe('Only 12 rejected wait for a decision (13 given)');
    expect(await refusal(decide({ scrap: 12, cause: 'OTHER' }))).toMatch(/needs a note/);
    // Over the API: QC's right
    expect((await http().post(`${url}/decision`).set(as('maker')).send({ entryNo: 1, scrap: 12, cause: 'MACHINE' })).status).toBe(403);
    // 12 rejected: 4 found good on sorting, 2 used as is (the customer's OK), 3 to rework, 3 scrap; our machine
    // The customer's OK is recorded (owner 2027-01-01): who agreed, and when
    expect(await refusal(decide({ sorted: 10, useAsIs: 2, cause: 'MACHINE', concession: 'Customer accepts a light shade' }))).toBe('Who at the customer agreed that 2 are used as is? Give their name');
    expect(await refusal(decide({ sorted: 10, useAsIs: 2, cause: 'MACHINE', concession: 'Customer accepts a light shade', customerBy: 'Mr Shah', customerOn: '2999-01-01' }))).toBe('The day the customer agreed is after today');
    let d = await decide({ sorted: 4, useAsIs: 2, rework: 3, scrap: 3, customerBy: 'Mr Shah', cause: 'MACHINE', concession: 'Customer accepts a light shade' });
    expect([d.decided.words, d.qc.lots[0].word, d.qc.totals, d.qc.decideWhy]).toEqual(['4 sorted good, 2 used as is, 3 rework, 3 scrap', 'Rework (994 accepted (2 used as is), 3 in rework, 3 scrapped)',
      { accepted: 994, held: 0, rework: 3, rejected: 0, pending: 0, sorted: 4, useAsIs: 2, scrapped: 3, sortingPending: 0, sortingRejected: 0 }, 'Nothing rejected waits for a decision']);
    expect(d.qc.decisions.map((x) => [x.entryNo, x.quantity, x.cause, x.concession, x.customerBy, x.shortage])).toEqual([[1, 12, 'Our machine', 'Customer accepts a light shade', 'Mr Shah', null]]);
    expect((await inT((ctx) => floor().console(ctx, wo.id, op3.seq))).beforeForward[0].forward).toBe(994);
    expect(await refusal(decide({ scrap: 1, cause: 'MACHINE' }))).toBe('Nothing rejected on this lot waits for a decision');
    // A mistake: cancelled with why (nothing rests on it yet), decided again
    expect(await refusal(inT((ctx) => floor().cancelDecision(ctx, wo.id, op2.seq, d.qc.decisions[0].id, 'x')))).toMatch(/Say why the decision is cancelled/);
    const undone = await inT((ctx) => floor().cancelDecision(ctx, wo.id, op2.seq, d.qc.decisions[0].id, 'counted the sorted twice'));
    expect([undone.qc.totals.rejected, undone.qc.totals.accepted, undone.qc.decisions[0].cancelReason]).toEqual([12, 988, 'counted the sorted twice']);
    d = await decide({ sorted: 4, useAsIs: 2, rework: 3, scrap: 3, customerBy: 'Mr Shah', cause: 'MACHINE', concession: 'Customer accepts a light shade' });
    // CAPA on the decision (the architecture flow: a QC failure has its corrective and preventive action): raised by a
    // button, one open a decision, done only with the cause, both actions and how it was checked
    const capa = () => app.get(CapaService);
    const decisionId = d.qc.decisions[0].id;
    expect(await refusal(inT((ctx) => capa().raise(ctx, { decisionId, problem: 'x' })))).toMatch(/Say the problem/);
    const raised = await inT((ctx) => capa().raise(ctx, { decisionId, problem: '3 sheets scrapped: shade varied across the run' }));
    expect([raised.number, raised.woId, raised.seq, raised.status, raised.cause, raised.doneWhy]).toEqual(['CAPA-0001', wo.id, op2.seq, 'open', 'Our machine', 'the root cause, the corrective action, the preventive action']);
    expect(await refusal(inT((ctx) => capa().raise(ctx, { decisionId, problem: 'the same again' })))).toBe('CAPA-0001 is open for this decision already');
    expect(await refusal(inT((ctx) => capa().close(ctx, raised.id, 'done', 'checked on the next job')))).toBe('CAPA-0001 is done once the root cause, the corrective action, the preventive action are written');
    await inT((ctx) => capa().update(ctx, raised.id, { rootCause: 'Ink duct not washed between jobs', corrective: 'Duct washed, job rerun', preventive: 'Duct wash on the make-ready check list', dueDate: '2020-01-01' }));
    expect((await inT((ctx) => capa().list(ctx, { tab: 'overdue' }))).counts).toMatchObject({ open: 1, overdue: 1, done: 0 });
    expect(await refusal(inT((ctx) => capa().close(ctx, raised.id, 'done', 'ok')))).toMatch(/Say how it was checked/);
    const closed = await inT((ctx) => capa().close(ctx, raised.id, 'done', 'No shade change on the next three jobs'));
    expect([closed.status, closed.statusWord, closed.overdue]).toEqual(['done', 'Done', false]);
    expect(await refusal(inT((ctx) => capa().update(ctx, raised.id, { corrective: 'again' })))).toBe('CAPA-0001 is done already');
    // On its own (a complaint), by the work order's number as typed; cancelled with why
    const own = await inT((ctx) => capa().raise(ctx, { woNumber: wo.number, problem: 'Customer complaint: glue flap opening' }));
    expect([own.number, own.woId, own.seq, own.decisionId]).toEqual(['CAPA-0002', wo.id, null, null]);
    expect(await refusal(inT((ctx) => capa().raise(ctx, { woNumber: 'NO-SUCH-WO', problem: 'Something else found' })))).toBe('No work order NO-SUCH-WO');
    expect((await inT((ctx) => capa().close(ctx, own.id, 'cancelled', 'raised twice by mistake'))).status).toBe('cancelled');
    // Scrap as stock (the architecture flow: declaration, scrap yard stock, sale): the job's waste by weight, what the
    // bin weighed into the scrap yard, sold out of it; each cancelled with why, never below zero
    const scrap = () => app.get(ScrapService);
    const est = await inT((ctx) => scrap().estimate(ctx, wo.id));
    expect([est.woNumber, est.declaredKg, est.lines.every((l) => l.waste + l.scrap > 0)]).toEqual([wo.number, 0, true]);
    expect(await refusal(inT((ctx) => scrap().declare(ctx, { woId: wo.id, quantity: 0 })))).toBe('What the scrap weighs: a weight above 0');
    expect(await refusal(inT((ctx) => scrap().declare(ctx, { plantId: t.ahd, quantity: 5 })))).toBe('Say what scrap it is (it comes from no work order)');
    const scn = await inT((ctx) => scrap().declare(ctx, { woId: wo.id, quantity: 12.5 }));
    expect([scn.number.startsWith('SCN-'), scn.woId, scn.itemName, scn.uom, scn.quantity, scn.status]).toEqual([true, wo.id, 'Paper scrap', 'Kg', 12.5, 'posted']);
    expect((await inT((ctx) => scrap().estimate(ctx, wo.id))).declaredKg).toBe(12.5);
    expect((await inT((ctx) => scrap().stock(ctx))).map((x) => [x.itemName, x.quantity])).toEqual([['Paper scrap', 12.5]]);
    expect(await refusal(inT((ctx) => scrap().sell(ctx, { plantId: t.ahd, buyer: 'Raddi Traders', quantity: 20 })))).toBe('Only 12.5 Kg of Paper scrap are in the scrap yard (20 given)');
    expect(await refusal(inT((ctx) => scrap().sell(ctx, { plantId: t.ahd, quantity: 5 })))).toBe('Who buys it? (the buyer)');
    const scs = await inT((ctx) => scrap().sell(ctx, { plantId: t.ahd, buyer: 'Raddi Traders', quantity: 10, rate: 14, vehicleNo: 'gj01ab1234' }));
    expect([scs.number.startsWith('SCS-'), scs.party, scs.quantity, scs.rate, scs.vehicleNo]).toEqual([true, 'Raddi Traders', 10, 14, 'GJ01AB1234']);
    expect((await inT((ctx) => scrap().stock(ctx)))[0].quantity).toBe(2.5);
    // The note's scrap is partly sold: it can't be taken back until the sale is
    expect(await refusal(inT((ctx) => scrap().cancel(ctx, 'note', scn.id, 'weighed the wrong bin')))).not.toBeNull();
    expect((await inT((ctx) => scrap().cancel(ctx, 'sale', scs.id, 'buyer did not come'))).status).toBe('cancelled');
    expect((await inT((ctx) => scrap().cancel(ctx, 'note', scn.id, 'weighed the wrong bin'))).status).toBe('cancelled');
    expect(await inT((ctx) => scrap().stock(ctx))).toEqual([]);
    expect((await inT((ctx) => scrap().list(ctx, {}))).counts).toMatchObject({ in: 0, out: 0, cancelled: 2 });
    // Another paper taken in place of the one planned (Review › Stock ▸): no step waits for the one it stands in for, and
    // it is used at that one's step (a job on its customer's own paper could not start, 2027-01-01)
    const boards = (await inT((ctx) => app.get(WorkOrderService).get(ctx, wo.id))).mr!.lines;
    const swapLine = boards.find((l) => !l.atFloor && l.stepSeqs.length === 1)!;
    const [was] = (await owner.query('select approved_qty, issued_qty from mr_lines where id = $1', [swapLine.id])).rows;
    const other = randomUUID();
    await owner.query(`insert into mr_lines select (jsonb_populate_record(l, jsonb_build_object('id', $2::text, 'line_no', 99, 'alternative_of', l.id::text, 'issued_qty', 0, 'specification', 'the other paper'))).* from mr_lines l where l.id = $1`, [swapLine.id, other]);
    await owner.query('update mr_lines set approved_qty = 0, issued_qty = 0 where id = $1', [swapLine.id]);
    const swapped = (await inT((ctx) => app.get(WorkOrderService).get(ctx, wo.id))).mr!.lines;
    expect(swapped.filter((l) => [swapLine.id, other].includes(l.id)).map((l) => [l.id === other, l.stepSeqs, l.planned > 0])).toEqual([[false, [], false], [true, swapLine.stepSeqs, true]]);
    expect(swapped.find((l) => l.id === swapLine.id)!.status).toBe('Other paper used');
    await owner.query('delete from mr_lines where id = $1', [other]);
    await owner.query('update mr_lines set approved_qty = $2, issued_qty = $3 where id = $1', [swapLine.id, was.approved_qty, was.issued_qty]);
    // The job ran on its customer's own paper, whose scrap is theirs (owner 2027-01-01): kept apart as their item, only
    // given back to them, at no price
    const papers = (await owner.query(`select distinct i.id, i.owner_client_id, i.scrap_owner from mr_lines l join material_requisitions m on m.id = l.mr_id join items i on i.id = l.item_id where m.job_doc_id = $1 and i.item_type = 'paper' and l.issued_qty > 0`, [wo.id])).rows;
    expect(papers.length).toBeGreaterThan(0);
    const [{ id: whose, name: theirName }] = (await owner.query('select c.id, c.name from work_orders w join orders_received o on o.id = w.order_id join clients c on c.id = o.client_id where w.id = $1', [wo.id])).rows;
    await owner.query(`update items set owner_client_id = $1, scrap_owner = 'customer' where id = any($2)`, [whose, papers.map((p) => p.id)]);
    expect((await inT((ctx) => scrap().estimate(ctx, wo.id))).owner).toEqual({ clientId: whose, name: theirName, all: true });
    const theirs = await inT((ctx) => scrap().declare(ctx, { woId: wo.id, quantity: 8 }));
    expect(theirs.itemName).toBe(`Paper scrap, ${theirName}`);
    expect(await refusal(inT((ctx) => scrap().sell(ctx, { plantId: t.ahd, itemId: theirs.itemId, buyer: 'Raddi Traders', quantity: 8 })))).toBe(`Paper scrap, ${theirName} belongs to ${theirName}: it goes back to them, it can't be sold to Raddi Traders`);
    expect(await refusal(inT((ctx) => scrap().sell(ctx, { plantId: t.ahd, itemId: theirs.itemId, quantity: 8, rate: 5 })))).toContain('at no price');
    const given = await inT((ctx) => scrap().sell(ctx, { plantId: t.ahd, itemId: theirs.itemId, quantity: 8 }));
    expect([given.party, given.statusWord, given.rate]).toEqual([theirName, 'Given back', 0]);
    expect(await inT((ctx) => scrap().stock(ctx))).toEqual([]);
    for (const p of papers) await owner.query('update items set owner_client_id = $1, scrap_owner = $2 where id = $3', [p.owner_client_id, p.scrap_owner, p.id]);
    // Work in process between the steps (the architecture flow: the process-wise WIP ledger), read from the floor's own
    // records: after Printing 994 passed wait for the next step and 3 are in rework
    const wipOf = async () => (await inT((ctx) => app.get(WipService).list(ctx, { limit: 100 }))).data.filter((r) => r.woId === wo.id && r.seq === op2.seq).map((r) => [r.state, r.quantity, r.waitsFor]);
    expect(await wipOf()).toEqual([['passed', 994, op3.process], ['rework', 3, op2.process]]);
    expect((await inT((ctx) => app.get(WipService).list(ctx, { tab: 'rework', q: wo.number }))).data.map((r) => [r.after, r.stateWord, r.unit])).toEqual([[`${op2.seq} ${op2.label}`, 'In rework', op2.outUnit]]);
    // Plant scope (owner 2026-12-31): a read limited to Vapi sees none of Ahmedabad's work orders, plans, floor, WIP or
    // QC queue, and its counts are empty; limited to Ahmedabad, or not limited, all of it
    const seen = (plantIds?: string[]) => inT(async (plain) => {
      const ctx = plantIds ? { ...plain, plantIds } : plain;
      return {
        workOrders: (await app.get(WorkOrderService).list(ctx, { limit: 100 })).data.some((r) => r.id === wo.id),
        counts: Object.values(await app.get(WorkOrderService).counts(ctx)).reduce((a, b) => a + b, 0) > 0,
        plans: (await app.get(JobPlanService).list(ctx, { limit: 100 })).data.length > 0,
        planCounts: Object.values(await app.get(JobPlanService).counts(ctx)).reduce((a, b) => a + b, 0) > 0,
        floor: (await app.get(ShopFloorService).orders(ctx, { limit: 100 })).data.some((r) => r.woId === wo.id),
        operations: (await app.get(ShopFloorService).counts(ctx)).all > 0,
        wip: (await app.get(WipService).list(ctx, { limit: 100 })).data.some((r) => r.woId === wo.id),
        qc: (await app.get(ShopFloorService).qcQueue(ctx, { limit: 100 })).data.some((r) => r.woId === wo.id),
        scrap: (await scrap().list(ctx, {})).counts.cancelled > 0,
      };
    });
    const every = (v: boolean) => ({ workOrders: v, counts: v, plans: v, planCounts: v, floor: v, operations: v, wip: v, qc: v, scrap: v });
    expect(await seen([t.vapi])).toEqual(every(false));
    expect(await seen([])).toEqual(every(false));
    expect(await seen([t.ahd])).toEqual(every(true));
    expect(await seen()).toEqual(every(true));
    // Over the routes: Ahmedabad's planner lists and opens it; Vapi's planner sees an empty list and "not found"
    const listed = async (name: string) => (await http().get('/compat/admin/work-order?limit=100').set(as(name))).body.data.data.map((r: { number: string }) => r.number);
    expect(await listed('planner')).toContain(wo.number);
    expect(await listed('vapiPlanner')).toEqual([]);
    expect((await http().get(`/compat/admin/work-order/${legacyId(wo.id)}`).set(as('planner'))).status).toBe(200);
    expect((await http().get(`/compat/admin/work-order/${legacyId(wo.id)}`).set(as('vapiPlanner'))).status).toBe(404);
    expect((await http().get('/compat/admin/shop-floor/work-orders/counts').set(as('vapiPlanner'))).body.data.all).toBe(0);
    // Writes on rows with no document of their own are checked at their plant too: Vapi's QC and scrap rights do not
    // reach an Ahmedabad work order's CAPA or scrap; nothing is kept of a refused CAPA
    const capas = async () => Number((await owner.query('select count(*) from capa_records')).rows[0].count);
    const before = await capas();
    const vapi = (path: string, body: object, put = false) => (put ? http().put(path) : http().post(path)).set(as('vapiPlanner')).send(body);
    expect((await vapi('/compat/admin/capa', { woId: legacyId(wo.id), problem: 'Raised from the wrong plant' })).status).toBe(403);
    expect((await vapi('/compat/admin/capa', { woNumber: wo.number, problem: 'Raised from the wrong plant' })).status).toBe(403);
    expect(await capas()).toBe(before);
    expect((await vapi(`/compat/admin/capa/${legacyId(own.id)}`, { rootCause: 'Changed from the wrong plant' }, true)).status).toBe(403);
    expect((await vapi('/compat/admin/scrap/notes', { woId: legacyId(wo.id), quantity: 1 })).status).toBe(403);
    // Barcode scanning: the work order's number (typed in small letters too) answers with its operations and where each
    // stands, its operation's code with that operation; only to who may read it; an unknown code is refused
    const all = { grants: [{ permission: '*', companyId: null, plantId: null }] } as never;
    const scanned = await inT((ctx) => app.get(ScanService).resolve(ctx, all, ` ${wo.number.toLowerCase()} `));
    expect(scanned.matches).toHaveLength(1);
    expect(scanned.matches[0]).toMatchObject({ kind: 'document', docType: 'WO', id: wo.id, code: wo.number });
    expect(scanned.matches[0].operations?.find((o) => o.seq === op2.seq)).toMatchObject({ label: op2.label });
    const scannedOp = await inT((ctx) => app.get(ScanService).resolve(ctx, all, `${wo.number}/${op2.seq}`));
    expect(scannedOp.matches).toEqual([expect.objectContaining({ kind: 'operation', woId: wo.id, seq: op2.seq, code: `${wo.number}/${op2.seq}` })]);
    expect(await refusal(inT((ctx) => app.get(ScanService).resolve(ctx, all, `${wo.number}/99`)))).toBe(`${wo.number} has no operation 99`);
    expect(await refusal(inT((ctx) => app.get(ScanService).resolve(ctx, { grants: [] }, wo.number)))).toBe(`Nothing found for ${wo.number}`);
    expect(await refusal(inT((ctx) => app.get(ScanService).resolve(ctx, all, 'NO-SUCH-0001')))).toBe('Nothing found for NO-SUCH-0001');
    expect(Object.keys(await app.get(ScanService).pictures([wo.number, `${wo.number}/${op2.seq}`, wo.number]))).toEqual([wo.number, `${wo.number}/${op2.seq}`]);
    // The rework is checked again as any rework: 2 pass, 1 rejected, which waits for its own decision
    await qc({ kind: 'recheck', entryNo: 1, from: 'rework', accepted: 2, rejected: 1 });
    expect(await refusal(inT((ctx) => floor().cancelDecision(ctx, wo.id, op2.seq, d.qc.decisions[0].id, 'changed my mind')))).toBe('Its 3 rework were checked again already: the decision stays');
    expect(await wipOf()).toEqual([['passed', 996, op3.process], ['rejected', 1, op2.process]]);
    expect(await refusal(inT((ctx) => floor().finish(ctx, wo.id, op2.seq, { reason: 'PAPER_SHORT' })))).toBe('Printing can\'t finish yet. QC first: 1 rejected wait for a decision (entry 1)');
    d = await decide({ scrap: 1, cause: 'OPERATOR' });
    expect([d.qc.lots[0].word, d.qc.totals.scrapped, d.qc.totals.accepted]).toEqual(['996 accepted (2 used as is), 4 scrapped', 4, 996]);

    // Now finished: what is left of its input with why
    const done = await inT((ctx) => floor().finish(ctx, wo.id, op2.seq, { reason: 'PAPER_SHORT', note: 'rest kept' }));
    expect(done.run?.status).toBe('done');

    // The scrap leaves the job short: the work order can't complete before it is made up or closed short
    const lastOp = job.ops[job.ops.length - 1];
    const perSheet = lastOp.outQty / op2.outQty;
    let short = await inT((ctx) => orders().shortage(ctx, wo.id));
    expect([short.lines.map((l) => [l.seq, l.scrap]), short.pieces, short.makeUpWhy]).toEqual([[[op2.seq, 3], [op2.seq, 1]], Math.ceil(3 * perSheet - 1e-9) + Math.ceil(1 * perSheet - 1e-9), null]);
    expect((await inT((ctx) => app.get(CompletionService).view(ctx, wo.id))).completeWhy).toMatch(new RegExp(`${short.pieces} ${lastOp.outUnit} short by QC scrap \\(3 ${op2.outUnit} at ${op2.seq} Printing, 1 ${op2.outUnit} at ${op2.seq} Printing\\): make it up or close it short first`));
    // Make up: a make-up work order for the same job, its target the pieces short, its operations and MR the plan's share
    const plan = await inT((ctx) => app.get(JobPlanService).get(ctx, wo.jobPlanId));
    const made = await inT((ctx) => orders().makeUp(ctx, wo.id, {}));
    const mu = await inT((ctx) => orders().get(ctx, made.made.id));
    expect([mu.status, mu.targetQty, mu.makeUpOf?.id, mu.jobPlanId, mu.orderId, mu.mr?.status, made.lines.length, made.makeUps.map((x) => x.id)]).toEqual(['created', short.pieces, wo.id, wo.jobPlanId, wo.orderId, 'draft', 0, [made.made.id]]);
    expect(mu.operations.map((o) => [o.seq, o.inQty])).toEqual(job.ops.map((o) => [o.seq, Math.ceil((o.inQty * short.pieces) / plan.targetQty - 1e-9)]));
    // So many pieces out of each sheet stays so on the make-up's plan
    for (const [i, o] of job.ops.entries()) if (o.outQty % o.inQty === 0) expect(mu.operations[i].outQty).toBe(mu.operations[i].inQty * (o.outQty / o.inQty));
    expect(mu.mr?.lines.length).toBe(plan.lines.length);
    expect((await inT((ctx) => app.get(WorkOrderService).liveOf(ctx, wo.jobPlanId)))?.id).toBe(wo.id);
    expect((await inT((ctx) => floor().console(ctx, wo.id, op2.seq))).qc.decisions.filter((x) => !x.cancelledAt).map((x) => [x.shortage, x.makeUpNumber])).toEqual([['make_up', mu.number], ['make_up', mu.number]]);
    expect(await refusal(inT((ctx) => orders().makeUp(ctx, wo.id, {})))).toBe('Nothing scrapped by QC is still to settle');
    // The make-up cancelled: short again; closed short with a reason instead
    await inT((ctx) => orders().cancel(ctx, mu.id, 'customer takes fewer'));
    short = await inT((ctx) => orders().shortage(ctx, wo.id));
    expect(short.lines.length).toBe(2);
    expect(await refusal(inT((ctx) => orders().closeShort(ctx, wo.id, {})))).toMatch(/Why is it not made up .* Choose a reason/);
    expect(await refusal(inT((ctx) => orders().closeShort(ctx, wo.id, { reason: 'CUSTOMER' })))).toBe('"Customer took less" needs a note: say why');
    short = await inT((ctx) => orders().closeShort(ctx, wo.id, { reason: 'CUSTOMER', note: 'agreed on the call' }));
    expect([short.lines.length, short.makeUpWhy]).toEqual([0, 'Nothing scrapped by QC is still to settle']);
    expect((await inT((ctx) => app.get(CompletionService).view(ctx, wo.id))).completeWhy ?? '').not.toMatch(/short by QC scrap/);
    await inT((ctx) => app.get(OperationTypesService).setNeeds(ctx, 'printing', { inProcessCheck: false, firstPieceCheck: false }));
  });

  /** A job worker (a supplier with the job work role) and its outside work centre for these operations */
  const jobWorker = async (code: string, kinds: string[]) => {
    const sup = (await owner.query(`insert into suppliers (tenant_id, code, name, roles) values ($1, $2, $3, '{job_work}') returning id`, [t.tenantId, `JW${code}`, `${code} Job Works`])).rows[0].id as string;
    return inT((ctx) => app.get(MachinesService).create(ctx, { code: `${code}-JW`, name: `${code} Job Works`, plantId: t.ahd, operationKinds: kinds, supplierId: sup }));
  };

  test('attack: in-process QC and job work pressed twice at once, given numbers that make no sense, done out of order: once each, every sheet accounted for', async () => {
    const floor = () => app.get(ShopFloorService);
    const board = () => app.get(ScheduleService);
    const jw = () => app.get(JobWorkService);
    const both = async (a: () => Promise<unknown>, b: () => Promise<unknown> = a) => (await Promise.all([refusal(a()), refusal(b())])).filter((r) => r === null).length;
    const job = await onTheFloor(2, 'ATK');
    const { wo, ravi, mohan, press, day } = job;
    const [op1, op2, op3] = job.ops;
    const cutter = await jobWorker('ATK', ['die_cut']);
    for (const o of [...job.ops.slice(2)].reverse()) await inT((ctx) => board().takeOff(ctx, wo.id, o.seq));
    const when = addDays(localToday('Asia/Kolkata'), 3);
    await inT((ctx) => board().place(ctx, wo.id, op3.seq, { mode: 'outside', machineId: cutter.id, sendDate: when, returnDate: addDays(when, 2) }));
    await inT((ctx) => app.get(QcCheckListService).create(ctx, { name: 'Die cut receipt ATK', stage: 'in_process', operation: 'die_cut', parameters: [{ parameter: 'Cut clean', expected: 'Pass' }] }));
    await inT((ctx) => board().releaseOperation(ctx, wo.id, op3.seq));
    await inT((ctx) => floor().start(ctx, wo.id, op1.seq, { operatorId: ravi.id }));
    await inT((ctx) => floor().record(ctx, wo.id, op1.seq, { good: op1.outQty }));
    await inT((ctx) => floor().finish(ctx, wo.id, op1.seq, {}));
    await inT((ctx) => floor().start(ctx, wo.id, op2.seq, { operatorId: ravi.id, machineId: press.id, shiftId: day }));
    await inT((ctx) => floor().record(ctx, wo.id, op2.seq, { good: 1000 }));
    await inT((ctx) => floor().finish(ctx, wo.id, op2.seq, { reason: 'PAPER_SHORT', note: 'printed what was asked' }));
    const R = op3.outQty / op3.inQty;

    // Made twice at once for all of it: one draft; a second for the same sheets refused; sent twice at once: once
    const make = () => inT((ctx) => jw().create(ctx, { woId: wo.id, seq: op3.seq, quantity: 1000 }));
    expect(await both(make)).toBe(1);
    expect(await refusal(make())).toMatch(/is not sent yet with 1000 .*Send it, or cancel it$/);
    const [made] = (await inT((ctx) => jw().list(ctx, { woId: wo.id }))).data;
    expect(await both(() => inT((ctx) => jw().send(ctx, made.id)))).toBe(1);
    const at = (await inT((ctx) => jw().list(ctx, { woId: wo.id }))).data.filter((x) => x.status === 'sent');
    expect(at.map((x) => x.outside)).toEqual([1000]);
    const id = at[0].id;
    const got = () => inT((ctx) => jw().get(ctx, id));
    // The job worker's paper says the operation's own details of the job
    expect((await got()).job.facts).toContainEqual({ label: 'UPS', value: '4' });
    const receive = (input: Record<string, unknown>) => inT((ctx) => jw().receive(ctx, id, input as never));
    const close = () => inT((ctx) => jw().close(ctx, id, {}));
    for (const bad of [{ good: -1, back: 10 }, { good: 1.5, back: 10 }, { good: 0, back: 0 }, { good: 10 * R, back: -10 }, { good: 1001 * R, back: 1001 }, { good: 'all' }]) expect(await refusal(receive(bad)), JSON.stringify(bad)).not.toBeNull();
    expect((await got()).outside).toBe(1000);
    // Two receipts of 600 of the 1,000 at once: one is taken
    expect(await both(() => receive({ good: 600 * R, back: 600 }))).toBe(1);
    expect([(await got()).outside, (await got()).received]).toEqual([400, { input: 600, good: 600 * R, sorting: 0, waste: 0 }]);
    expect(await refusal(close())).toMatch(/400 .* still at the job worker/);
    expect(await refusal(inT((ctx) => jw().cancel(ctx, id, 'it never went out')))).not.toBeNull();
    await receive({ good: 380 * R, back: 400 });
    expect(await refusal(close())).toMatch(/QC first/);

    // QC: figures that make no sense, then the same lot checked twice at once
    const good = 600 * R;
    const qc = (input: Record<string, unknown>) => inT((ctx) => floor().inspect(ctx, wo.id, op3.seq, { inspectorId: mohan.id, points: [{ parameter: 'Cut clean', value: 'Pass' }], ...input }));
    for (const bad of [{ accepted: good + 10, rejected: -10 }, { accepted: good + 1 }, { accepted: good - 0.5, rejected: 0.5 }, { accepted: -5, rejected: good + 5 }]) expect(await refusal(qc({ kind: 'lot', entryNo: 1, ...bad })), JSON.stringify(bad)).not.toBeNull();
    expect(await both(() => qc({ kind: 'lot', entryNo: 1, accepted: good - 30, rejected: 30 }))).toBe(1);
    await qc({ kind: 'lot', entryNo: 2, accepted: 380 * R });
    const totals = async () => (await inT((ctx) => floor().console(ctx, wo.id, op3.seq))).qc.totals;
    const sum = (x: Awaited<ReturnType<typeof totals>>) => x.accepted + x.held + x.rework + x.rejected + x.pending + x.scrapped;
    expect([(await totals()).rejected, sum(await totals())]).toEqual([30, 980 * R]);
    expect(await refusal(close())).toMatch(/30 rejected wait for a decision/);
    const decide = (input: Record<string, unknown>) => inT((ctx) => floor().decide(ctx, wo.id, op3.seq, { entryNo: 1, cause: 'JOB_WORKER', ...input }));
    for (const bad of [{ sorted: 40, scrap: -10 }, { sorted: 29.5, scrap: 0.5 }, { entryNo: 9, scrap: 30 }, { cause: 'NOBODY', scrap: 30 }, {}]) expect(await refusal(decide(bad)), JSON.stringify(bad)).not.toBeNull();
    // Decided twice at once: 30 once, never 60
    expect(await both(() => decide({ scrap: 30 }), () => decide({ sorted: 30 }))).toBe(1);
    const first = (await inT((ctx) => floor().console(ctx, wo.id, op3.seq))).qc.decisions[0];
    expect([(await totals()).rejected, sum(await totals())]).toEqual([0, 980 * R]);
    // Taken back twice at once: once; decided 10 of 30, then the rest; what is reworked is checked again
    const undo = () => inT((ctx) => floor().cancelDecision(ctx, wo.id, op3.seq, first.id, 'decided on the wrong lot'));
    expect(await both(undo)).toBe(1);
    await decide({ quantity: 10, scrap: 10 });
    expect(await refusal(close())).toMatch(/20 rejected wait for a decision/);
    await decide({ quantity: 20, sorted: 15, rework: 5 });
    expect(await refusal(close())).toMatch(/5 in rework/);
    await qc({ kind: 'recheck', entryNo: 1, from: 'rework', accepted: 5 });
    expect([(await totals()).accepted, (await totals()).scrapped, sum(await totals())]).toEqual([980 * R - 10, 10, 980 * R]);
    // Closed twice at once: once; nothing more comes in on it
    expect(await both(close)).toBe(1);
    expect(await refusal(receive({ good: 1, back: 1 }))).not.toBeNull();
    await inT((ctx) => floor().finish(ctx, wo.id, op3.seq, { reason: 'PAPER_SHORT', note: 'all there was' }));
    // The next operation is given only what QC let go on
    if (job.ops[3]) expect((await inT((ctx) => floor().console(ctx, wo.id, job.ops[3].seq))).beforeForward.map((b) => b.forward)).toEqual([980 * R - 10]);
    // The scrap made up twice at once: one make-up
    expect(await both(() => inT((ctx) => orders().makeUp(ctx, wo.id, {})))).toBe(1);
    expect((await inT((ctx) => orders().shortage(ctx, wo.id))).makeUps.length).toBe(1);
  });

  test('job work from the plan (PDF pages 13, 30): a card placed at a job worker needs a QC form to be released; sent on its job work order for at most what is still to run; received good and the job worker\'s waste; each receipt through QC; closed once nothing is outside', async () => {
    const floor = () => app.get(ShopFloorService);
    const board = () => app.get(ScheduleService);
    const jw = () => app.get(JobWorkService);
    const job = await onTheFloor(2, 'JW1');
    const { wo, ravi, mohan, press, day } = job;
    const [op1, op2, op3] = job.ops;
    const cutter = await jobWorker('JW1', ['die_cut']);
    // Die cutting placed at the job worker on the Shop Floor
    const later = job.ops.slice(3);
    for (const o of [...later].reverse()) await inT((ctx) => board().takeOff(ctx, wo.id, o.seq));
    await inT((ctx) => board().takeOff(ctx, wo.id, op3.seq));
    const when = addDays(localToday('Asia/Kolkata'), 3);
    await inT((ctx) => board().place(ctx, wo.id, op3.seq, { mode: 'outside', machineId: cutter.id, sendDate: when, returnDate: addDays(when, 2) }));
    for (const o of later) {
      const offer = (await inT((ctx) => board().plan(ctx, wo.id))).operations.find((x) => x.seq === o.seq)!;
      const m = offer.machines.find((x) => !x.why);
      await inT((ctx) => board().place(ctx, wo.id, o.seq, m ? { mode: 'machine', machineId: m.id, date: addDays(when, 3), shiftId: day } : { mode: 'manual', date: addDays(when, 3), shiftId: day }));
    }
    // What comes back is always checked: no QC form, no release
    const why = (await inT((ctx) => orders().get(ctx, wo.id))).operations[2].releaseWhy;
    expect(why).toContain(`In-process QC: ${op3.label} asks QC of the lots back from the job worker but has no QC template: set one on the Process Master or make an in-process check list for it (Master › QC Check Lists)`);
    await inT((ctx) => app.get(QcCheckListService).create(ctx, { name: 'Die cut receipt JW1', stage: 'in_process', operation: 'die_cut', parameters: [{ parameter: 'Cut clean', expected: 'Pass' }] }));
    await inT((ctx) => board().releaseOperation(ctx, wo.id, op3.seq));
    // Not started on the shop floor; job work is made from its card, once those before it are finished
    // Owner 2026-12-25: its job work draft is offered once the operation before it is finished
    expect((await inT((ctx) => floor().console(ctx, wo.id, op3.seq))).jobWork).toMatchObject({ outside: 0, stillToRun: 0, why: `Waiting for ${op2.seq} ${op2.label}: its job work is made once ${op2.label} is finished` });
    await inT((ctx) => floor().start(ctx, wo.id, op1.seq, { operatorId: ravi.id }));
    await inT((ctx) => floor().record(ctx, wo.id, op1.seq, { good: op1.outQty }));
    await inT((ctx) => floor().finish(ctx, wo.id, op1.seq, {}));
    await inT((ctx) => floor().start(ctx, wo.id, op2.seq, { operatorId: ravi.id, machineId: press.id, shiftId: day }));
    await inT((ctx) => floor().record(ctx, wo.id, op2.seq, { good: 1000 }));
    const G = 1000;
    const R = op3.outQty / op3.inQty;
    expect(Number.isInteger(R)).toBe(true);
    // Printing still running: no job work draft yet (owner 2026-12-25), the page offers it once printing is finished
    expect(await refusal(inT((ctx) => jw().create(ctx, { woId: wo.id, seq: op3.seq, quantity: 700 })))).toBe(`Waiting for ${op2.seq} ${op2.label}: ${op3.label}'s job work is made once it is finished`);
    expect(await refusal(inT((ctx) => jw().create(ctx, { woId: wo.id, seq: op2.seq })))).toMatch(/runs in house: job work is made from its machine's breakdown entry/);
    await inT((ctx) => floor().finish(ctx, wo.id, op2.seq, { reason: 'PAPER_SHORT', note: 'printed what was asked' }));
    expect((await inT((ctx) => floor().console(ctx, wo.id, op3.seq))).jobWork.why).toBeNull();
    const draft = await inT((ctx) => jw().create(ctx, { woId: wo.id, seq: op3.seq, quantity: 700 }));
    expect([draft.status, draft.source, draft.jobWorker, draft.quantity, draft.expectedReturn]).toEqual(['draft', 'plan', cutter.name, 700, addDays(when, 2)]);
    expect(await refusal(inT((ctx) => jw().create(ctx, { woId: wo.id, seq: op3.seq, quantity: G + 1 })))).toBe(`Only ${G} ${op3.inUnit} of ${op3.label} are still to run: this sends ${G + 1}`);
    expect(await refusal(inT((ctx) => jw().create(ctx, { woId: wo.id, seq: op3.seq, quantity: 2.5 })))).toMatch(/A whole number above 0/);
    // The draft speaks for its 700: the rest can go on another, twice at the same moment makes one, then nothing is left to put on one
    expect(await refusal(inT((ctx) => jw().create(ctx, { woId: wo.id, seq: op3.seq, quantity: G })))).toBe(`${draft.number} is not sent yet with 700 ${op3.inUnit}: only ${G - 700} more can go. Send it, or cancel it`);
    const pressed = await Promise.allSettled([1, 2].map(() => inT((ctx) => jw().create(ctx, { woId: wo.id, seq: op3.seq }))));
    const rest = pressed.filter((x) => x.status === 'fulfilled').map((x) => (x as PromiseFulfilledResult<Awaited<ReturnType<JobWorkService['get']>>>).value);
    expect(rest.map((x) => x.quantity)).toEqual([G - 700]);
    expect((pressed.find((x) => x.status === 'rejected') as PromiseRejectedResult).reason.message).toBe(`${draft.number}, ${rest[0].number} are not sent yet with ${G} ${op3.inUnit}. Send them, or cancel one`);
    await inT((ctx) => jw().cancel(ctx, rest[0].id, 'made by mistake'));
    // Sent: the run is at the job worker (no operator), what is still to run drops by 700
    const sent = await inT((ctx) => jw().send(ctx, draft.id));
    expect([sent.status, sent.outside, sent.stillToRun, sent.place]).toEqual(['sent', 700, G - 700, `${cutter.name} (job work)`]);
    expect(await refusal(inT((ctx) => jw().send(ctx, draft.id)))).toMatch(/It is at the job worker already/);
    let c = await inT((ctx) => floor().console(ctx, wo.id, op3.seq));
    expect([c.run?.way, c.run?.operatorId, c.op.state, c.recordWhy, c.jobWork.outside, c.jobWork.stillToRun]).toEqual(['job_work', null, 'At the job worker', `It runs at the job worker: receive what comes back on its job work order (${sent.number})`, 700, G - 700]);
    expect(await refusal(inT((ctx) => floor().record(ctx, wo.id, op3.seq, { good: 2 })))).toBe(`${op3.label} runs at the job worker: receive what comes back on its job work order`);
    expect(await refusal(inT((ctx) => floor().pause(ctx, wo.id, op3.seq, { reason: 'NO_MATERIAL' })))).toBe(`${op3.label} runs at the job worker: nothing to pause here`);
    // Receipts (PDF page 13 example): 650 sheets accounted (600 good, 50 the job worker's waste), more than outside refused
    expect(await refusal(inT((ctx) => jw().receive(ctx, draft.id, { good: 701 * R })))).toBe(`Only 700 ${op3.inUnit} are at the job worker on it: this receipt accounts for 701`);
    expect(await refusal(inT((ctx) => jw().receive(ctx, draft.id, { good: 651 * R, back: 650 })))).toMatch(/is more than the 650 .* run make/);
    // The inward receipt (owner 2026-12-25): 650 back, 600 good; the 50 waste worked out (Process waste), the good to QC
    let r = await inT((ctx) => jw().receive(ctx, draft.id, { good: 600 * R, back: 650 }));
    expect([r.outside, r.received, r.receipts[0].qc?.pending, r.receipts[0].wasteReason, r.tab]).toEqual([50, { input: 650, good: 600 * R, sorting: 0, waste: 50 * R }, 600 * R, 'Process waste', 'inward']);
    expect(r.closeWhy).toBe(`50 ${op3.inUnit} are still at the job worker: receive them (good, or the job worker's waste with its reason) first`);
    expect(await refusal(inT((ctx) => floor().finish(ctx, wo.id, op3.seq, {})))).toBe(`${sent.number} is still open: close it (or cancel a draft) before ${op3.label} finishes`);
    r = await inT((ctx) => jw().receive(ctx, draft.id, { good: 20 * R, waste: 30 * R, wasteReason: 'MAKE_READY' }));
    expect([r.outside, r.receiveWhy]).toEqual([0, 'Nothing is outside on it']);
    // Each receipt through QC before it goes on or the order closes
    expect(r.closeWhy).toBe(`QC first: ${620 * R} wait for QC (entry 1, 2)`);
    const pass = [{ parameter: 'Cut clean', value: 'Pass' }];
    const qc = (input: Record<string, unknown>) => inT((ctx) => floor().inspect(ctx, wo.id, op3.seq, { inspectorId: mohan.id, points: pass, ...input }));
    await qc({ kind: 'lot', entryNo: 1, accepted: 600 * R - 5, held: 5, holdReason: 'edges to check' });
    await qc({ kind: 'lot', entryNo: 2, accepted: 20 * R });
    expect((await inT((ctx) => jw().get(ctx, draft.id))).closeWhy).toBe('QC first: 5 held (entry 1)');
    // Rejected of what the job worker sent back: the order waits until QC decides it, as in house
    await qc({ kind: 'recheck', entryNo: 1, from: 'held', rejected: 5 });
    expect((await inT((ctx) => jw().get(ctx, draft.id))).closeWhy).toMatch(/5 rejected wait for a decision \(entry 1\)/);
    const decide = (input: Record<string, unknown>) => inT((ctx) => floor().decide(ctx, wo.id, op3.seq, { entryNo: 1, cause: 'JOB_WORKER', ...input }));
    const lost = await decide({ sorted: 3, scrap: 2 });
    expect([lost.qc.totals.accepted, lost.qc.totals.scrapped, lost.qc.totals.rejected]).toEqual([620 * R - 2, 2, 0]);
    // Only what is good goes on; the decision was a mistake: cancelled, all five sorted good
    expect((await inT((ctx) => floor().console(ctx, wo.id, op3.seq))).qc.totals.accepted).toBe(620 * R - 2);
    await inT((ctx) => floor().cancelDecision(ctx, wo.id, op3.seq, lost.qc.decisions[0].id, 'looked again, all fine'));
    expect((await decide({ sorted: 5 })).qc.totals.accepted).toBe(620 * R);
    const closed = await inT((ctx) => jw().close(ctx, draft.id, { note: 'all back' }));
    expect((await inT((ctx) => floor().console(ctx, wo.id, op3.seq))).op.state).toBe('Back from the job worker');
    expect([closed.status, closed.outside, closed.closeWhy, closed.receipts.map((x) => x.qc?.word)]).toEqual(['closed', 0, 'It is closed', [`${600 * R} accepted`, `${20 * R} accepted`]]);
    expect(await refusal(inT((ctx) => floor().cancelEntry(ctx, wo.id, op3.seq, 1, 'counted twice')))).toBe(`Entry 1 came back on ${sent.number}, which is closed: it stays`);
    // The rest: another order for it (still to run by default), cancelled with why; finished short
    const second = await inT((ctx) => jw().create(ctx, { woId: wo.id, seq: op3.seq }));
    expect(second.quantity).toBe(G - 700);
    expect(await refusal(inT((ctx) => jw().cancel(ctx, second.id, 'x')))).toMatch(/Say why it is cancelled/);
    // A draft that never went holds the finish until it is cancelled
    expect(await refusal(inT((ctx) => floor().finish(ctx, wo.id, op3.seq, { reason: 'PAPER_SHORT', note: 'customer took less' })))).toMatch(/is still open/);
    await inT((ctx) => jw().cancel(ctx, second.id, 'the customer took less'));
    const list = await inT((ctx) => jw().list(ctx, { woId: wo.id }));
    expect([list.counts, list.data.map((x) => [x.number, x.status, x.good, x.outside])]).toEqual([{ all: 3, draft: 0, challan: 0, inward: 0, sent: 0, closed: 1, cancelled: 2 }, [[second.number, 'cancelled', 0, 0], [rest[0].number, 'cancelled', 0, 0], [sent.number, 'closed', 620 * R, 0]]]);
    c = await inT((ctx) => floor().finish(ctx, wo.id, op3.seq, { reason: 'PAPER_SHORT', note: 'customer took less' }));
    expect([c.run?.status, c.run?.good, c.run?.waste]).toEqual(['done', 620 * R, 80 * R]);
    // Over the API: the right is its own (the maker has none of it)
    expect((await http().post(`/compat/admin/job-work/${legacyId(second.id)}/send`).set(as('maker'))).status).toBe(403);
    expect((await http().get(`/compat/admin/job-work?tab=closed`).set(as('maker'))).body.data.counts.closed).toBeGreaterThanOrEqual(1);
    expect(await inT((ctx) => app.get(IssueCheckService).mrIssueDifferences(ctx))).toEqual([]);
  });

  test('job work with its own store material (owner 2026-12-25): no issue slip at a job worker; the challan sends the sheets and the film straight from the store; used at the job worker and counted once; what is left goes back to the store', async () => {
    const floor = () => app.get(ShopFloorService);
    const board = () => app.get(ScheduleService);
    const jw = () => app.get(JobWorkService);
    const filmId = (await inT((ctx) => app.get(ItemsService).create(ctx, { itemType: 'films', name: 'BOPP film for JWF', stockUom: 'Kg' }))).id;
    const job = await onTheFloor(2, 'JWF', { itemId: filmId, quantity: 10 });
    const { wo, ravi, mohan, press, day } = job;
    const [op1, op2, op3] = job.ops;
    const cutter = await jobWorker('JWF', ['die_cut']);
    const later = job.ops.slice(3);
    for (const o of [...later].reverse()) await inT((ctx) => board().takeOff(ctx, wo.id, o.seq));
    await inT((ctx) => board().takeOff(ctx, wo.id, op3.seq));
    const when = addDays(localToday('Asia/Kolkata'), 3);
    await inT((ctx) => board().place(ctx, wo.id, op3.seq, { mode: 'outside', machineId: cutter.id, sendDate: when, returnDate: addDays(when, 2) }));
    await inT((ctx) => app.get(QcCheckListService).create(ctx, { name: 'Die cut receipt JWF', stage: 'in_process', operation: 'die_cut', parameters: [{ parameter: 'Cut clean', expected: 'Pass' }] }));
    await inT((ctx) => board().releaseOperation(ctx, wo.id, op3.seq));
    await inT((ctx) => floor().start(ctx, wo.id, op1.seq, { operatorId: ravi.id }));
    await inT((ctx) => floor().record(ctx, wo.id, op1.seq, { good: op1.outQty }));
    await inT((ctx) => floor().finish(ctx, wo.id, op1.seq, {}));
    await inT((ctx) => floor().start(ctx, wo.id, op2.seq, { operatorId: ravi.id, machineId: press.id, shiftId: day }));
    await inT((ctx) => floor().record(ctx, wo.id, op2.seq, { good: 1000 }));
    await inT((ctx) => floor().finish(ctx, wo.id, op2.seq, { reason: 'PAPER_SHORT', note: 'printed what was asked' }));
    // No issue slip for an operation at a job worker: its film goes on the challan
    expect((await inT((ctx) => orders().get(ctx, wo.id))).operations.find((o) => o.seq === op3.seq)!.issueWhy).toBe('Its store material goes straight from the store with the sheets on the job work challan (Make job work)');
    expect(await refusal(inT((ctx) => orders().requestIssue(ctx, wo.id, op3.seq), 'maker'))).toBe(`Operation ${op3.seq} (${op3.label}) is placed at a job worker: its store material goes straight from the store with the sheets on the job work challan (Make job work)`);
    // The draft: the film from the store, its share for 700 by default; one more sent on purpose (it comes back)
    const draft = await inT((ctx) => jw().create(ctx, { woId: wo.id, seq: op3.seq, quantity: 700 }));
    const share = roundTo((10 * 700) / op3.inQty, 3);
    type Mat = { mrLineId: string; itemName: string; source: string; send: boolean; quantity: number; share: number; there: number; why: string | null };
    const film0 = (draft.goesWith as { materials: Mat[] }).materials.find((m) => m.itemName === 'BOPP film for JWF')!;
    expect([film0.source, film0.send, film0.quantity, film0.share, film0.there, film0.why, draft.sendWhy]).toEqual(['store', true, share, share, 10, null, null]);
    // More than the store has is refused at Send, said on its hover
    let d = await inT((ctx) => jw().setGoesWith(ctx, draft.id, { materials: [{ mrLineId: film0.mrLineId, send: true, quantity: 11 }] }));
    expect(d.sendWhy).toMatch(/^"BOPP film for JWF": (only [\d.]+ Kg more of it (is|are) planned for the job, 11 to send|the store has 10 Kg of it for this job, 11 to send)/);
    await inT((ctx) => jw().setGoesWith(ctx, draft.id, { materials: [{ mrLineId: film0.mrLineId, send: true, quantity: roundTo(share + 1, 3) }] }));
    const sent = await inT((ctx) => jw().send(ctx, draft.id));
    expect(sent.materials.map((m) => [m.itemName, m.source, m.quantity])).toEqual([['BOPP film for JWF', 'store', roundTo(share + 1, 3)]]);
    const inStore = async () => roundTo((await owner.query('select quantity::float8 as q from stock_balances where item_id = $1 and storage_location_id = $2 and quantity > 0', [filmId, t.store])).rows.reduce((n: number, r: { q: number }) => n + r.q, 0), 3);
    expect(await inStore()).toBe(roundTo(10 - share - 1, 3));
    // Nothing went through work in process
    expect((await owner.query(`select count(*)::int as n from stock_movements m join storage_locations l on l.id = m.storage_location_id where m.item_id = $1 and l.kind = 'wip'`, [filmId])).rows[0].n).toBe(0);
    // A second order while the first is out (Send more to the job worker): its film from the store too, its share for 200
    const more = await inT((ctx) => jw().create(ctx, { woId: wo.id, seq: op3.seq, quantity: 200 }));
    const film1 = (more.goesWith as { materials: Mat[] }).materials.find((m) => m.itemName === 'BOPP film for JWF')!;
    expect([film1.source, film1.send, film1.share, film1.there, film1.why, more.sendWhy]).toEqual(['store', true, roundTo((10 * 200) / op3.inQty, 3), roundTo(10 - share - 1, 3), null, null]);
    await inT((ctx) => jw().cancel(ctx, more.id, 'one order is enough for now'));
    // Back: all good, through QC, closed; the job worker used its share, the one more goes back to the store it left
    const R = op3.outQty / op3.inQty;
    await inT((ctx) => jw().receive(ctx, draft.id, { good: 700 * R }));
    await inT((ctx) => floor().inspect(ctx, wo.id, op3.seq, { kind: 'lot', entryNo: 1, inspectorId: mohan.id, points: [{ parameter: 'Cut clean', value: 'Pass' }], accepted: 700 * R }));
    const closed = await inT((ctx) => jw().close(ctx, draft.id, { note: 'all back' }));
    expect(closed.materials.map((m) => [m.source, m.used, m.backQty, m.left])).toEqual([['store', share, 1, 0]]);
    expect(await inStore()).toBe(roundTo(10 - share, 3));
    const line = (await inT((ctx) => orders().get(ctx, wo.id))).mr!.lines.find((l) => l.itemId === filmId)!;
    expect(line.issuedQty).toBe(share);
    // Counted once: what the job worker used, nothing left in work in process
    const film = (await inT((ctx) => app.get(CompletionService).view(ctx, wo.id))).reconciliation.find((l) => l.itemName === 'BOPP film for JWF');
    expect(film).toMatchObject({ used: 0, usedAtJobWorker: share, inWip: 0, difference: 0 });
    expect(await inT((ctx) => app.get(IssueCheckService).mrIssueDifferences(ctx))).toEqual([]);
  });

  test('what goes with a job work order (owner 2026-12-25): its material as chosen (a floor item ticked off the floor), its tools (one not sent says why; one at the job worker stays there for the next order), other things on the challan; tools and things that must come back are back, or kept with why, before it closes; the material count stays 0', async () => {
    type Goes = {
      chosen: boolean;
      materials: { mrLineId: string; itemName: string; source: string; send?: boolean; quantity: number; share?: number; why?: string | null; used?: number; backQty?: number; left?: number }[];
      tools: { toolId: string | null; label: string; send?: boolean; ready?: boolean; says?: string; out?: boolean; takeOver?: { label: string } | null; handedTo?: { label: string } | null; damaged?: boolean; backNote?: string | null }[];
      others: { id: string; description: string; quantity: number; unit: string; mustReturn: boolean; backQty: number; stillOut: number; keptReason: string | null }[];
    };
    const goes = (r: { goesWith: unknown }) => r.goesWith as Goes;
    const floor = () => app.get(ShopFloorService);
    const board = () => app.get(ScheduleService);
    const jw = () => app.get(JobWorkService);
    const job = await onTheFloor(1, 'JWG');
    const { wo, ravi, mohan, day, plateTool, floorPlace } = job;
    const [op1, op2] = job.ops;
    expect(op2.operation).toBe('printing');
    // Printing placed at a job worker (its plate and its inks are what may go with it)
    const printer = await jobWorker('JWG', ['printing']);
    const later = job.ops.slice(2);
    for (const o of [...later].reverse()) await inT((ctx) => board().takeOff(ctx, wo.id, o.seq));
    await inT((ctx) => board().takeOff(ctx, wo.id, op2.seq));
    const when = addDays(localToday('Asia/Kolkata'), 3);
    await inT((ctx) => board().place(ctx, wo.id, op2.seq, { mode: 'outside', machineId: printer.id, sendDate: when, returnDate: addDays(when, 2) }));
    for (const o of later) {
      const offer = (await inT((ctx) => board().plan(ctx, wo.id))).operations.find((x) => x.seq === o.seq)!;
      const m = offer.machines.find((x) => !x.why);
      await inT((ctx) => board().place(ctx, wo.id, o.seq, m ? { mode: 'machine', machineId: m.id, date: addDays(when, 3), shiftId: day } : { mode: 'manual', date: addDays(when, 3), shiftId: day }));
    }
    await inT((ctx) => app.get(QcCheckListService).create(ctx, { name: 'Printing receipt JWG', stage: 'in_process', operation: 'printing', parameters: [{ parameter: 'Shade', expected: 'Pass' }] })).catch(() => null);
    await inT((ctx) => board().releaseOperation(ctx, wo.id, op2.seq));
    await inT((ctx) => floor().start(ctx, wo.id, op1.seq, { operatorId: ravi.id }));
    await inT((ctx) => floor().record(ctx, wo.id, op1.seq, { good: op1.outQty }));
    await inT((ctx) => floor().finish(ctx, wo.id, op1.seq, {}));

    // The draft: its inks are floor items (not sent unless ticked), its plate goes by default, nothing else yet
    const a = await inT((ctx) => jw().create(ctx, { woId: wo.id, seq: op2.seq, quantity: 600 }));
    expect(goes(a).chosen).toBe(true);
    expect(goes(a).materials.length).toBeGreaterThan(0);
    expect(goes(a).materials.every((m) => m.source === 'floor' && !m.send && m.quantity === 0)).toBe(true);
    const plate = goes(a).tools.find((x) => x.toolId === plateTool)!;
    expect([plate.send, plate.ready, goes(a).others, a.sendWhy]).toEqual([true, true, [], null]);
    // A tool not sent says why (the job worker has its own); ticked again it goes
    expect(await refusal(inT((ctx) => jw().setGoesWith(ctx, a.id, { tools: [{ toolId: plateTool, send: false }] })))).toBe(`${plate.label} does not go: say why (at least 5 characters), the job worker has its own?`);
    let d = await inT((ctx) => jw().setGoesWith(ctx, a.id, { tools: [{ toolId: plateTool, send: false, reason: 'they print with their own plates' }] }));
    expect(goes(d).tools.find((x) => x.toolId === plateTool)!.send).toBe(false);
    await inT((ctx) => jw().setGoesWith(ctx, a.id, { tools: [{ toolId: plateTool, send: true }] }));
    // The black ink ticked off the floor: its share by default; more than its MR line has room for is refused at Send
    const black = goes(a).materials.find((m) => m.itemName === 'Process Black')!;
    d = await inT((ctx) => jw().setGoesWith(ctx, a.id, { materials: [{ mrLineId: black.mrLineId, send: true, quantity: 5 }] }));
    expect(d.sendWhy).toMatch(/^"Process Black": only [\d.]+ \w+ more of it (is|are) planned for the job, 5 to send: ask for extra \(Extra material\) or send less$/);
    expect(await refusal(inT((ctx) => jw().send(ctx, a.id)))).toMatch(/can't go: "Process Black": only/);
    d = await inT((ctx) => jw().setGoesWith(ctx, a.id, { materials: [{ mrLineId: black.mrLineId, send: true }] }));
    const share = goes(d).materials.find((m) => m.mrLineId === black.mrLineId)!.share!;
    expect(share).toBeGreaterThan(0);
    expect(goes(d).materials.find((m) => m.mrLineId === black.mrLineId)).toMatchObject({ send: true, quantity: share, why: null });
    // Other things on the challan: what, how many, its unit; whether it must come back
    expect(await refusal(inT((ctx) => jw().setGoesWith(ctx, a.id, { others: [{ description: ' ', quantity: 1, unit: 'Nos' }] })))).toBe('Line 1: say what it is (a sample, a proof, a reference carton…)');
    expect(await refusal(inT((ctx) => jw().setGoesWith(ctx, a.id, { others: [{ description: 'Approved sample', quantity: 0, unit: 'Nos' }] })))).toBe('Line 1 (Approved sample): how many? More than 0');
    d = await inT((ctx) => jw().setGoesWith(ctx, a.id, { others: [{ description: 'Approved sample', quantity: 2, unit: 'Nos', mustReturn: true }, { description: 'Printed proof', quantity: 1, unit: 'Nos', mustReturn: false }] }));
    expect([goes(d).others.map((o) => [o.description, o.quantity, o.mustReturn]), d.sendWhy]).toEqual([[['Approved sample', 2, true], ['Printed proof', 1, false]], null]);
    // Over the API: its own right; ids as the screens send them
    expect((await http().put(`/compat/admin/job-work/${legacyId(a.id)}/goes-with`).set(as('maker')).send({ others: [] })).status).toBe(403);
    const api = await http().put(`/compat/admin/job-work/${legacyId(a.id)}/goes-with`).set(as('admin')).send({ tools: [{ toolId: legacyId(plateTool), send: true }], materials: [{ mrLineId: legacyId(black.mrLineId), send: true }] });
    expect([api.status, api.body.data.goesWith.tools.find((x: { toolId: string }) => x.toolId === legacyId(plateTool))?.send]).toEqual([200, true]);

    // Sent: the ink off the floor (issued on its MR line as it goes), the plate issued to the job worker
    const onFloor = async () => Number((await owner.query('select coalesce(sum(quantity), 0) as q from stock_balances where item_id = $1 and storage_location_id = $2', [t.inks.k, floorPlace.id])).rows[0].q);
    const before = await onFloor();
    const sent = await inT((ctx) => jw().send(ctx, a.id));
    expect(goes(sent).chosen).toBe(false);
    expect(goes(sent).materials.map((m) => [m.itemName, m.source, m.quantity])).toEqual([['Process Black', 'floor', share]]);
    expect(goes(sent).tools.map((x) => [x.toolId, x.out])).toEqual([[plateTool, true]]);
    expect(goes(sent).others.map((o) => o.stillOut)).toEqual([2, 0]);
    expect(roundTo(before - await onFloor(), 3)).toBe(share);
    expect((await owner.query('select condition, out_supplier_id, out_order_id from tools where id = $1', [plateTool])).rows[0]).toEqual({ condition: 'issued', out_supplier_id: printer.supplierId, out_order_id: a.id });
    // The Shop Floor page tells where its plate is: at the job worker, on which order, since when, its last move
    const plateOnFloor = async () => (await inT((ctx) => floor().console(ctx, wo.id, op2.seq))).tools.find((x) => x.toolId === plateTool)!;
    expect(await plateOnFloor()).toMatchObject({ toolCode: 'PL-JWG', conditionLabel: 'Issued', where: `At ${printer.name} on ${sent.label}`, outOrder: { id: a.id, label: sent.label }, lastMove: { label: 'Issue' } });
    expect((await plateOnFloor()).since).not.toBeNull();
    const issued = async () => (await inT((ctx) => orders().get(ctx, wo.id))).mr!.lines.find((l) => l.id === black.mrLineId)!.issuedQty;
    expect(await issued()).toBe(share);
    expect(await inT((ctx) => app.get(IssueCheckService).mrIssueDifferences(ctx))).toEqual([]);

    // The rest on a second order to the same job worker: the plate is there already, it stays there for it
    // The Process Master's "goes with job work" (owner 2026-12-26): a new draft starts with them; the sheets are its first line
    const types = () => app.get(OperationTypesService);
    expect(await refusal(inT((ctx) => types().setJobWorkSends(ctx, 'printing', [{ description: 'x' }])))).toBe('Goes with job work row 1: say what goes (at least 2 characters)');
    await inT((ctx) => types().setJobWorkSends(ctx, 'printing', [{ description: 'Colour proof', quantity: 1, unit: 'Nos', mustReturn: false }]));
    const b = await inT((ctx) => jw().create(ctx, { woId: wo.id, seq: op2.seq, quantity: 100 }));
    expect([goes(b).others.map((o) => [o.description, o.quantity, o.unit, o.mustReturn]), b.sheets]).toEqual([[['Colour proof', 1, 'Nos', false]], { quantity: 100, unit: op2.inUnit, from: [`${op1.seq} ${op1.label}`], received: 0, outside: 0 }]);
    expect(a.sheets).toMatchObject({ quantity: 600, from: [`${op1.seq} ${op1.label}`] });
    await inT((ctx) => types().setJobWorkSends(ctx, 'printing', []));
    const there = goes(b).tools.find((x) => x.toolId === plateTool)!;
    expect([there.ready, there.says, b.sendWhy]).toEqual([true, `At ${printer.name} on ${sent.label} already: it stays there for this one`, null]);
    const bSent = await inT((ctx) => jw().send(ctx, b.id));
    expect(goes(bSent).tools.map((x) => [x.toolId, x.out])).toEqual([[plateTool, true]]);
    expect(goes(await inT((ctx) => jw().get(ctx, a.id))).tools.map((x) => [x.out, x.handedTo?.label])).toEqual([[false, bSent.label]]);
    expect((await owner.query('select condition, out_order_id from tools where id = $1', [plateTool])).rows[0]).toEqual({ condition: 'issued', out_order_id: b.id });
    expect(await refusal(inT((ctx) => jw().toolBack(ctx, a.id, plateTool, {})))).toBe(`PL-JWG stayed at the job worker for ${bSent.label}: mark it back there`);

    // Back from the first: all good, less ink than its share used; through QC
    const R = op2.outQty / op2.inQty;
    const tpl = (await inT((ctx) => floor().console(ctx, wo.id, op2.seq))).qc.template!;
    const marks = tpl.points.map((p) => ({ parameter: p.parameter, value: p.numeric ? ((p.min ?? 0) + (p.max ?? p.min ?? 0)) / 2 : p.expected ?? 'Pass' }));
    const used = roundTo(share / 2, 3);
    await inT((ctx) => jw().receive(ctx, a.id, { good: 600 * R, materials: [{ mrLineId: black.mrLineId, quantity: used }] }));
    await inT((ctx) => floor().inspect(ctx, wo.id, op2.seq, { kind: 'lot', entryNo: 1, inspectorId: mohan.id, points: marks, accepted: 600 * R }));
    // Its plate went on with the next order; its sample must come back: part back, the rest kept with why
    let r = await inT((ctx) => jw().get(ctx, a.id));
    expect(r.closeWhy).toBe('Approved sample (2 Nos) must come back: mark it back, or kept by the job worker with why, first');
    const sample = goes(r).others[0];
    expect(await refusal(inT((ctx) => jw().itemBack(ctx, a.id, sample.id, { quantity: 3 })))).toBe('Only 2 Nos of "Approved sample" are still out (3 back)');
    r = await inT((ctx) => jw().itemBack(ctx, a.id, sample.id, { quantity: 1 }));
    expect([goes(r).others[0].stillOut, r.closeWhy]).toEqual([1, 'Approved sample (1 Nos) must come back: mark it back, or kept by the job worker with why, first']);
    expect(await refusal(inT((ctx) => jw().itemKept(ctx, a.id, sample.id, { reason: 'x' })))).toBe('Why does the job worker keep "Approved sample"? Say it (at least 5 characters)');
    const kept = await http().post(`/compat/admin/job-work/${legacyId(a.id)}/items/${legacyId(sample.id)}/kept`).set(as('admin')).send({ reason: 'they keep one for the repeat run' });
    expect([kept.status, kept.body.data.closeWhy]).toEqual([200, null]);
    const closedA = await inT((ctx) => jw().close(ctx, a.id, {}));
    // What it did not use came back onto the floor and off its MR line
    expect(goes(closedA).materials.map((m) => [m.quantity, m.used, m.backQty, m.left])).toEqual([[share, used, roundTo(share - used, 3), 0]]);
    expect(roundTo(before - await onFloor(), 3)).toBe(used);
    expect(await issued()).toBe(used);

    // The second back: its plate damaged (what happened said), to the damaged tools; then it closes
    await inT((ctx) => jw().receive(ctx, b.id, { good: 100 * R }));
    await inT((ctx) => floor().inspect(ctx, wo.id, op2.seq, { kind: 'lot', entryNo: 2, inspectorId: mohan.id, points: marks, accepted: 100 * R }));
    r = await inT((ctx) => jw().get(ctx, b.id));
    expect(r.closeWhy).toBe(`${plate.label} is still at the job worker: mark it back (Tool back) first`);
    expect(await refusal(inT((ctx) => jw().close(ctx, b.id, {})))).toBe(`${bSent.label} can't close: ${plate.label} is still at the job worker: mark it back (Tool back) first`);
    expect(await refusal(inT((ctx) => jw().toolBack(ctx, b.id, plateTool, { damaged: true })))).toBe('What happened to PL-JWG? Say it (at least 5 characters)');
    r = await inT((ctx) => jw().toolBack(ctx, b.id, plateTool, { damaged: true, note: 'Plate scratched on the second run' }));
    expect([goes(r).tools.map((x) => [x.out, x.damaged, x.backNote]), r.closeWhy]).toEqual([[[false, true, 'Plate scratched on the second run']], null]);
    expect((await owner.query('select condition, out_supplier_id, out_order_id from tools where id = $1', [plateTool])).rows[0]).toEqual({ condition: 'damaged', out_supplier_id: null, out_order_id: null });
    expect(await plateOnFloor()).toMatchObject({ where: 'Damaged: blocked until repaired', outOrder: null, since: null, lastMove: { note: 'Plate scratched on the second run' } });
    await inT((ctx) => jw().close(ctx, b.id, {}));
    expect(await refusal(inT((ctx) => jw().toolBack(ctx, b.id, plateTool, {})))).toBe(`${bSent.label} is closed: tools come back on a sent order`);

    // The count: the ink used at the job worker once, nothing left anywhere, the ledger agrees with the MR line
    const ink = (await inT((ctx) => app.get(CompletionService).view(ctx, wo.id))).reconciliation.find((l) => l.mrLineId === black.mrLineId);
    expect(ink).toMatchObject({ atFloor: true, issued: used, used: 0, usedAtJobWorker: used, atJobWorker: 0, difference: 0 });
    expect(await inT((ctx) => app.get(IssueCheckService).mrIssueDifferences(ctx))).toEqual([]);
  });

  test('any process may go to any job worker (owner 2026-12-27): the master does not limit it; the first step (its board from the store) at a supplier no process names, the next at one named for another process', async () => {
    const floor = () => app.get(ShopFloorService);
    const board = () => app.get(ScheduleService);
    const jw = () => app.get(JobWorkService);
    const { wo, ops, mohan } = await onTheFloor(0, 'ANY');
    const [op1, op2] = ops;
    for (const o of [...ops].reverse()) await inT((ctx) => board().takeOff(ctx, wo.id, o.seq));
    // A supplier with the job work role and no process in the master; another named for binding only; one not a job worker; one turned off
    const add = async (code: string, roles: string, status = 1) => (await owner.query('insert into suppliers (tenant_id, code, name, roles, status) values ($1, $2, $3, $4, $5) returning id', [t.tenantId, code, `${code} Works`, roles, status])).rows[0].id as string;
    const plain = await add('ANYPLAIN', '{job_work}');
    const seller = await add('ANYSELL', '{material}');
    const off = await add('ANYOFF', '{job_work}', 0);
    const binder = await jobWorker('ANYB', ['binding']);
    const namedFor = await jobWorker('ANYN', [op1.operation]);
    // Offered for every operation: in house still first, the ones the master names for it at the top
    const offers = (await inT((ctx) => board().plan(ctx, wo.id))).operations;
    for (const o of offers) {
      expect(o.modes[0]).not.toBe('outside');
      expect(o.modes).toContain('outside');
      expect(o.jobWorkers.map((w) => w.supplierId)).toEqual(expect.arrayContaining([plain, binder.supplierId, namedFor.supplierId]));
      expect(o.jobWorkers.some((w) => [seller, off].includes(w.supplierId))).toBe(false);
      const does = o.jobWorkers.map((w) => w.does);
      expect(does).toEqual([...does].sort((x, y) => Number(y) - Number(x)));
    }
    expect(offers[0].jobWorkers.find((w) => w.id === namedFor.id)?.does).toBe(true);
    const when = addDays(localToday('Asia/Kolkata'), 1);
    const days = { sendDate: when, returnDate: addDays(when, 1) };
    for (const id of [seller, off, null]) expect(await refusal(inT((ctx) => board().place(ctx, wo.id, op1.seq, { mode: 'outside', machineId: id, ...days })))).toMatch(/^Choose the job worker for/);
    // Placed as the screens do, by the id the list gave (the supplier's: it has no line yet): its line is made, once
    const place = () => http().post(`/compat/admin/work-order/${legacyId(wo.id)}/schedule/${op1.seq}`).set(as('admin')).send({ mode: 'outside', machineId: legacyId(plain), ...days });
    const placed = await place();
    expect([placed.status, placed.body.data?.operations?.[0]?.slot?.machineName]).toEqual([200, 'ANYPLAIN Works']);
    await inT((ctx) => board().takeOff(ctx, wo.id, op1.seq));
    expect((await place()).status).toBe(200);
    const lines = (await owner.query('select id, operation_kinds, outside, status from machines where supplier_id = $1', [plain])).rows;
    expect(lines).toEqual([{ id: lines[0].id, operation_kinds: [], outside: true, status: 1 }]);
    expect(await refusal(inT((ctx) => board().place(ctx, wo.id, op2.seq, { mode: 'outside', machineId: binder.id, sendDate: localToday('Asia/Kolkata'), returnDate: when })))).toMatch(/before the operation it comes after is done/);
    await inT((ctx) => board().place(ctx, wo.id, op2.seq, { mode: 'outside', machineId: binder.id, sendDate: addDays(when, 2), returnDate: addDays(when, 3) }));
    for (const o of [op1, op2]) await inT((ctx) => app.get(QcCheckListService).create(ctx, { name: `${o.label} receipt ANY`, stage: 'in_process', operation: o.operation, parameters: [{ parameter: 'As asked', expected: 'Pass' }] })).catch(() => null);
    // Each all the way: its draft, sent, back, through QC, closed; the first takes its board straight from the store
    const run = async (op: typeof op1, worker: string) => {
      await inT((ctx) => board().releaseOperation(ctx, wo.id, op.seq));
      const page = (await inT((ctx) => floor().console(ctx, wo.id, op.seq))).jobWork;
      expect([page.why, page.workers[0].planned, page.workers.filter((w) => w.planned).length]).toEqual([null, true, 1]);
      const draft = await inT((ctx) => jw().create(ctx, { woId: wo.id, seq: op.seq }));
      expect([draft.jobWorker, draft.quantity, draft.sendWhy]).toEqual([worker, op.inQty, null]);
      const sent = await inT((ctx) => jw().send(ctx, draft.id));
      await inT((ctx) => jw().receive(ctx, draft.id, { good: op.outQty, back: op.inQty }));
      const marks = (await inT((ctx) => floor().console(ctx, wo.id, op.seq))).qc.template!.points.map((p) => ({ parameter: p.parameter, value: 'Pass' }));
      await inT((ctx) => floor().inspect(ctx, wo.id, op.seq, { kind: 'lot', entryNo: 1, inspectorId: mohan.id, points: marks, accepted: op.outQty }));
      for (const x of (sent.goesWith as { tools: { toolId: string; out: boolean }[] }).tools.filter((y) => y.out)) await inT((ctx) => jw().toolBack(ctx, draft.id, x.toolId, {}));
      expect((await inT((ctx) => jw().close(ctx, draft.id, {}))).status).toBe('closed');
      await inT((ctx) => floor().finish(ctx, wo.id, op.seq, {}));
      return sent;
    };
    const first = await run(op1, 'ANYPLAIN Works');
    expect(first.materials.map((m) => m.source)).toEqual(['store']);
    expect((await inT((ctx) => floor().board(ctx, wo.id))).cards.find((o) => o.seq === op1.seq)?.jobWork.map((j) => j.worker)).toEqual(['ANYPLAIN Works']);
    // Back before its planned day: the next goes to its job worker the same day (walk 2026-12-27)
    await inT((ctx) => board().takeOff(ctx, wo.id, op2.seq));
    await inT((ctx) => board().place(ctx, wo.id, op2.seq, { mode: 'outside', machineId: binder.id, sendDate: localToday('Asia/Kolkata'), returnDate: when }));
    await run(op2, 'ANYB Job Works');
    expect(await inT((ctx) => app.get(IssueCheckService).mrIssueDifferences(ctx))).toEqual([]);
  });

  test('a machine breakdown (PDF pages 14, 35): the running step paused, the machine blocked until released; the rest sent to a job worker while it is down; in house runs only what was kept; the downtime report', async () => {
    const floor = () => app.get(ShopFloorService);
    const jw = () => app.get(JobWorkService);
    const dts = () => app.get(DowntimeService);
    const job = await onTheFloor(2, 'DT1');
    const { wo, ravi, mohan, press, day } = job;
    const [op1, op2] = job.ops;
    await inT((ctx) => app.get(QcCheckListService).create(ctx, { name: 'Printing receipt DT1', stage: 'in_process', operation: 'printing', parameters: [{ parameter: 'Shade', expected: 'Pass' }] }));
    await inT((ctx) => floor().start(ctx, wo.id, op1.seq, { operatorId: ravi.id }));
    await inT((ctx) => floor().record(ctx, wo.id, op1.seq, { good: op1.outQty }));
    await inT((ctx) => floor().finish(ctx, wo.id, op1.seq, {}));
    await inT((ctx) => floor().start(ctx, wo.id, op2.seq, { operatorId: ravi.id, machineId: press.id, shiftId: day }));
    await inT((ctx) => floor().record(ctx, wo.id, op2.seq, { good: 1200 }));
    const input = op2.inQty;
    // The press breaks down: the running step is paused with the reason, its figures kept
    expect(await refusal(inT((ctx) => dts().create(ctx, { machineId: press.id, reason: 'BREAKDOWN' })))).toBe('"Machine breakdown" needs a note: say what the fault is');
    const dt = await inT((ctx) => dts().create(ctx, { machineId: press.id, reason: 'BREAKDOWN', fault: 'Gripper bar broken' }));
    expect([dt.status, dt.statusWord, dt.op?.label, dt.lastGood, dt.awaitingQc, dt.next, dt.jobWorkWhy]).toEqual(['open', 'Open', op2.label, 1200, 0, { action: 'repair', label: 'Start repair' }, null]);
    // The other jobs planned on it are listed while it is down, the stopped one not among them (owner 2027-01-02)
    expect(dt.affected).toEqual([]);
    const next = await onTheFloor(1, 'DT2');
    await owner.query(`update schedule_slots set machine_id = $1 where wo_id = $2 and seq = $3`, [press.id, next.wo.id, next.ops[1].seq]);
    expect((await inT((ctx) => dts().get(ctx, dt.id))).affected).toMatchObject([{ woId: next.wo.id, woNumber: next.wo.number, seq: next.ops[1].seq, label: op2.label, state: 'Planned', due: expect.stringMatching(/^\d{4}-\d\d-\d\d$/) }]);
    let c = await inT((ctx) => floor().console(ctx, wo.id, op2.seq));
    expect([c.run?.status, c.op.state, c.downtime.open?.number, c.jobWork.downtimeId, c.jobWork.stillToRun]).toEqual(['paused', 'Paused: Machine breakdown', dt.number, dt.id, input - 1200]);
    expect(await refusal(inT((ctx) => dts().create(ctx, { machineId: press.id, reason: 'BREAKDOWN', fault: 'again' })))).toBe(`${press.name} is down already: ${dt.number} is open`);
    expect(await refusal(inT((ctx) => floor().resume(ctx, wo.id, op2.seq)))).toBe(`Its machine is down (${dt.number}, open): it resumes once maintenance releases it`);
    // Job work for what is still to run (PDF page 14: input − processed − sent outside), at a printer outside
    const printer = await jobWorker('DT1', ['binding']);
    expect(await refusal(inT((ctx) => jw().create(ctx, { woId: wo.id, seq: op2.seq, downtimeId: dt.id, machineId: printer.id, quantity: 500 })))).toBe('When does it come back? Give the expected return day');
    const back = addDays(localToday('Asia/Kolkata'), 2);
    expect(await refusal(inT((ctx) => jw().create(ctx, { woId: wo.id, seq: op2.seq, downtimeId: dt.id, machineId: printer.id, quantity: input - 1199, expectedReturn: back })))).toBe(`Only ${input - 1200} ${op2.inUnit} of ${op2.label} are still to run: this sends ${input - 1199}`);
    expect(await refusal(inT((ctx) => jw().create(ctx, { woId: wo.id, seq: op2.seq, downtimeId: dt.id, machineId: press.id, quantity: 500, expectedReturn: back })))).toBe(`${press.name} is an in-house machine, not a job worker`);
    const order = await inT((ctx) => jw().create(ctx, { woId: wo.id, seq: op2.seq, downtimeId: dt.id, machineId: printer.id, quantity: 500, expectedReturn: back, vehicle: 'GJ01AB1234', ewayBill: '351234567890' }));
    const out = await inT((ctx) => jw().send(ctx, order.id));
    expect([out.status, out.source, out.downtime?.number, out.outside, out.vehicle, out.hold]).toEqual(['sent', 'downtime', dt.number, 500, 'GJ01AB1234', null]);
    // Its order on hold while sheets are at the job worker (owner 2027-01-02): our team says who there stopped it
    const ordersOf = (await inT((ctx) => floor().console(ctx, wo.id, op2.seq))).wo.orders;
    await inT((ctx) => app.get(OrdersService).hold(ctx, ordersOf[0].orderId, 'Customer asks to wait'));
    expect((await inT((ctx) => jw().get(ctx, order.id))).hold?.needsStop).toBe(true);
    expect(await refusal(inT((ctx) => jw().holdStopped(ctx, order.id, { toldTo: ' ' })))).toBe('Who at the job worker said it is stopped? Give their name');
    expect((await inT((ctx) => jw().holdStopped(ctx, order.id, { toldTo: 'Mr Patel' }))).hold).toMatchObject({ needsStop: false, stopped: { by: 'Mr Patel' } });
    expect((await inT((ctx) => workUnderWay(ctx, ordersOf[0].orderId))).filter((w) => w.jobWorkId).map((w) => [w.jobWorkId, w.stoppedBy])).toEqual([[order.id, 'Mr Patel']]);
    await inT((ctx) => app.get(OrdersService).resume(ctx, ordersOf[0].orderId, null));
    expect(await refusal(inT((ctx) => jw().holdStopped(ctx, order.id, { toldTo: 'Mr Patel' })))).toMatch(/^Nothing of an order on hold is at the job worker/);
    c = await inT((ctx) => floor().console(ctx, wo.id, op2.seq));
    expect([c.run?.way, c.jobWork.outside, c.jobWork.stillToRun]).toEqual(['in_house', 500, input - 1700]);
    // Repair, test (how), release: one button each; job work only while open or under repair
    expect(await refusal(inT((ctx) => dts().step(ctx, dt.id, 'release', {})))).toBe(`${dt.number} is open: its next step is Start repair`);
    await inT((ctx) => dts().step(ctx, dt.id, 'repair', { note: 'Fitter called' }));
    expect(await refusal(inT((ctx) => dts().step(ctx, dt.id, 'test', {})))).toBe('Say how it was tested (at least 5 characters)');
    const tested = await inT((ctx) => dts().step(ctx, dt.id, 'test', { note: '50 test sheets fine' }));
    expect([tested.status, tested.jobWorkWhy]).toEqual(['tested', 'Job work is made while the machine is open or under repair (it is tested)']);
    expect(await refusal(inT((ctx) => jw().create(ctx, { woId: wo.id, seq: op2.seq, downtimeId: dt.id, machineId: printer.id, quantity: 1, expectedReturn: back })))).toBe(`${dt.number} is tested: job work is made while the machine is open or under repair`);
    expect(await refusal(inT((ctx) => dts().cancel(ctx, dt.id, 'entered by mistake')))).toBe(`${dt.number} is tested: only an open entry is cancelled`);
    // PDF page 17: a failed test goes back under repair (what failed said), then is tested again
    expect(tested.back).toEqual({ action: 'fail', label: 'Failed test' });
    expect(await refusal(inT((ctx) => dts().step(ctx, dt.id, 'fail', { note: 'no' })))).toBe('Say what failed in the test (at least 5 characters)');
    const failed = await inT((ctx) => dts().step(ctx, dt.id, 'fail', { note: 'Ghosting on the test sheets' }));
    expect([failed.status, failed.testedAt, failed.back, failed.next?.action]).toEqual(['under_repair', null, null, 'test']);
    // The failed test stays on its steps with the test that failed (run 2026-12-25: it was in the change log only)
    expect(failed.failedTests.map((f) => [f.testNote, f.why, !!f.testedAt, !!f.failedAt])).toEqual([['50 test sheets fine', 'Ghosting on the test sheets', true, true]]);
    const retested = await inT((ctx) => dts().step(ctx, dt.id, 'test', { note: '50 more test sheets fine' }));
    expect([retested.testNote, retested.failedTests.length]).toEqual(['50 more test sheets fine', 1]);
    await inT((ctx) => dts().step(ctx, dt.id, 'release', { note: 'Back in service' }));
    expect((await inT((ctx) => dts().get(ctx, dt.id))).affected).toEqual([]);
    // An entry made by mistake is cancelled while open, with why (another press, nothing stopped)
    const spare = await inT((ctx) => app.get(MachinesService).create(ctx, { code: 'DT1-S', name: 'DT1 Spare Press', plantId: t.ahd, operationKinds: ['printing'], speedPerHour: 8000, makeReadyMinutes: 15, maxColours: 4 }));
    const wrong = await inT((ctx) => dts().create(ctx, { machineId: spare.id, reason: 'POWER' }));
    expect(await refusal(inT((ctx) => dts().cancel(ctx, wrong.id, 'oops')))).toBe('Say why it is cancelled (at least 5 characters)');
    expect((await inT((ctx) => dts().cancel(ctx, wrong.id, 'Entered on the wrong press'))).status).toBe('cancelled');
    // Released: it resumes; in house runs only what was kept
    await inT((ctx) => floor().resume(ctx, wo.id, op2.seq));
    expect(await refusal(inT((ctx) => floor().record(ctx, wo.id, op2.seq, { good: input - 1699 })))).toBe(`Only ${input - 1700} ${op2.inUnit} are still to run in house (500 at the job worker): this entry uses ${input - 1699}`);
    await inT((ctx) => floor().record(ctx, wo.id, op2.seq, { good: input - 1700 }));
    // The job worker's 500 back: through QC (always, though printing asks no lot QC), then closed; printing finished
    await inT((ctx) => jw().receive(ctx, order.id, { good: 490, waste: 10, wasteReason: 'MAKE_READY' }));
    c = await inT((ctx) => floor().console(ctx, wo.id, op2.seq));
    expect([c.qc.lots.map((l) => [l.entryNo, l.pending]), c.finishWhy]).toEqual([[[3, 490]], `${out.number} is still open: close it (or cancel a draft) first`]);
    expect((await inT((ctx) => floor().console(ctx, wo.id, job.ops[2].seq))).beforeForward[0].forward).toBe(input - 500);
    await inT((ctx) => floor().inspect(ctx, wo.id, op2.seq, { kind: 'lot', entryNo: 3, inspectorId: mohan.id, points: [{ parameter: 'Shade', value: 'Pass' }], accepted: 490 }));
    expect((await inT((ctx) => floor().console(ctx, wo.id, job.ops[2].seq))).beforeForward[0].forward).toBe(input - 10);
    // Its plate went from the paused run with the challan (owner 2026-12-25): back before it closes, with the run again
    const plateLabel = (await inT((ctx) => orders().get(ctx, wo.id))).tools.find((x) => x.toolId === job.plateTool)!.label;
    expect((await inT((ctx) => jw().get(ctx, order.id))).closeWhy).toBe(`${plateLabel} is still at the job worker: mark it back (Tool back) first`);
    await inT((ctx) => jw().toolBack(ctx, order.id, job.plateTool, {}));
    expect((await owner.query('select condition, issued_doc_id, out_supplier_id from tools where id = $1', [job.plateTool])).rows[0]).toEqual({ condition: 'issued', issued_doc_id: wo.id, out_supplier_id: null });
    await inT((ctx) => jw().close(ctx, order.id, {}));
    expect((await inT((ctx) => floor().finish(ctx, wo.id, op2.seq, {}))).run?.status).toBe('done');
    const closed = await inT((ctx) => dts().step(ctx, dt.id, 'close', {}));
    expect([closed.status, closed.jobWork.map((j) => [j.number, j.status]), closed.minutes >= 0]).toEqual(['closed', [[out.number, 'closed']], true]);
    const report = await inT((ctx) => dts().list(ctx, { machineId: press.id }));
    expect([report.counts.closed, report.byMachine.map((m) => [m.machineName, m.entries])]).toEqual([1, [[press.name, 1]]]);
    expect((await http().post('/compat/admin/downtime').set(as('maker')).send({ machineId: legacyId(press.id), reason: 'NO_MATERIAL' })).status).toBe(403);
  });

  test('machine down with sheets waiting for QC (owner 2026-12-27): its job work is not even made until QC has checked them, held and rejected included; then it is made and goes', async () => {
    const floor = () => app.get(ShopFloorService);
    const jw = () => app.get(JobWorkService);
    const job = await onTheFloor(2, 'DTQ');
    const { wo, ravi, mohan, press, day } = job;
    const [op1, op2] = job.ops;
    await inT((ctx) => app.get(QcCheckListService).create(ctx, { name: 'Printing QC DTQ', stage: 'in_process', operation: 'printing', parameters: [{ parameter: 'Shade', expected: 'Pass' }] })).catch(() => null);
    await inT((ctx) => floor().start(ctx, wo.id, op1.seq, { operatorId: ravi.id }));
    await inT((ctx) => floor().record(ctx, wo.id, op1.seq, { good: op1.outQty }));
    await inT((ctx) => floor().finish(ctx, wo.id, op1.seq, {}));
    await inT((ctx) => floor().start(ctx, wo.id, op2.seq, { operatorId: ravi.id, machineId: press.id, shiftId: day }));
    // Printing's lots are checked
    await owner.query('update work_order_runs set qc_lots = true where wo_id = $1 and seq = $2', [wo.id, op2.seq]);
    await inT((ctx) => floor().record(ctx, wo.id, op2.seq, { good: 500 }));
    await inT((ctx) => floor().record(ctx, wo.id, op2.seq, { good: 300 }));
    const dt = await inT((ctx) => app.get(DowntimeService).create(ctx, { machineId: press.id, reason: 'BREAKDOWN', fault: 'Gripper bar broken' }));
    expect(dt.op?.waitingQc).toBe(800);
    const worker = await jobWorker('DTQ', ['binding']);
    const make = () => inT((ctx) => jw().create(ctx, { woId: wo.id, seq: op2.seq, downtimeId: dt.id, machineId: worker.id, expectedReturn: addDays(localToday('Asia/Kolkata'), 2) }));
    const waits = (n: number) => `QC first: ${n} ${op2.outUnit} of ${op2.label} wait for QC. Its job work is made once they are checked`;
    expect(await refusal(make())).toBe(waits(800));
    const marks = (await inT((ctx) => floor().console(ctx, wo.id, op2.seq))).qc.template!.points.map((p) => ({ parameter: p.parameter, value: 'Pass' }));
    const check = (entryNo: number, split: Record<string, unknown>) => inT((ctx) => floor().inspect(ctx, wo.id, op2.seq, { kind: 'lot', entryNo, inspectorId: mohan.id, points: marks, ...split }));
    await check(1, { accepted: 500 });
    // One lot of two checked: still QC first
    expect(await refusal(make())).toBe(waits(300));
    await check(2, { accepted: 280, held: 10, rejected: 10, holdReason: 'shade to check' });
    const order = await make();
    expect([order.status, order.quantity]).toEqual(['draft', op2.inQty - 800]);
    expect((await inT((ctx) => jw().send(ctx, order.id))).status).toBe('sent');
    expect((await inT((ctx) => app.get(DowntimeService).get(ctx, dt.id))).op?.waitingQc).toBe(0);
    // All back, checked, its plate back and closed: printing finishes with the machine still down, its breakdown stays open
    const rest = op2.inQty - 800;
    await inT((ctx) => jw().receive(ctx, order.id, { good: rest - 50, back: rest }));
    await check(3, { accepted: rest - 50 });
    await inT((ctx) => floor().inspect(ctx, wo.id, op2.seq, { kind: 'recheck', entryNo: 2, from: 'held', inspectorId: mohan.id, points: marks, accepted: 10 }));
    await inT((ctx) => floor().decide(ctx, wo.id, op2.seq, { entryNo: 2, cause: 'JOB_WORKER', scrap: 10 }));
    await inT((ctx) => jw().toolBack(ctx, order.id, job.plateTool, {}));
    expect((await inT((ctx) => jw().close(ctx, order.id, {}))).status).toBe('closed');
    expect((await inT((ctx) => floor().console(ctx, wo.id, op2.seq))).finishWhy).toBeNull();
    expect((await inT((ctx) => floor().finish(ctx, wo.id, op2.seq, {}))).run?.status).toBe('done');
    expect((await inT((ctx) => app.get(DowntimeService).get(ctx, dt.id))).status).toBe('open');
    expect((await inT((ctx) => floor().console(ctx, wo.id, job.ops[2].seq))).beforeForward[0].forward).toBe(op2.inQty - 60);
    // Finished, it holds its press's time no more: the rest of that day is free for another job (owner 2026-12-27)
    const date = (await owner.query('select slot_date::text as d from schedule_slots where wo_id = $1 and seq = $2', [wo.id, op2.seq])).rows[0].d as string;
    const that = await inT((ctx) => app.get(ScheduleService).board(ctx, { date, plantId: t.ahd }));
    // The day's picture still shows it, as done (the machine-wise view); nothing still to run holds the press
    const mine = that.machines.flatMap((m) => m.slots).filter((x) => x.woId === wo.id && x.seq === op2.seq);
    expect(mine.map((x) => x.done)).toEqual([true]);
    expect(that.machines.flatMap((m) => m.slots).filter((x) => x.woId === wo.id && !x.done)).toEqual([]);
    // Every step done: what it really made decides its shortage, not the sheets scrapped on the way (walk 2026-12-27)
    const shortOf = () => inT((ctx) => orders().shortage(ctx, wo.id));
    expect((await shortOf()).lines.map((l) => l.scrap)).toEqual([10]);
    await owner.query('delete from schedule_slots where wo_id = $1 and seq > $2', [wo.id, op2.seq]);
    await owner.query('delete from work_order_operations where wo_id = $1 and seq > $2', [wo.id, op2.seq]);
    const madeOf = (more: number) => owner.query('update work_orders set target_qty = $2 where id = $1', [wo.id, op2.inQty - 60 + more]);
    await madeOf(0);
    expect([(await shortOf()).pieces, (await shortOf()).lines, (await shortOf()).makeUpWhy]).toEqual([0, [], 'Nothing scrapped by QC is still to settle']);
    await madeOf(7);
    expect([(await shortOf()).pieces, (await shortOf()).lines.map((l) => [l.scrap, l.pieces]), (await shortOf()).makeUpWhy]).toEqual([7, [[10, 7]], null]);
  });

  test('extra material, unused back and the shift handover (PDF pages 23, 26, 29): spoilage posted once per scan; more asked with why, approved into the MR and a draft slip; unused back by lot; a handover difference blocks the disputed quantity until resolved', async () => {
    const floor = () => app.get(ShopFloorService);
    const mat = () => app.get(FloorMaterialService);
    const job = await onTheFloor(1, 'EX1');
    const { wo, ravi, mohan, press, day, mrId, admin } = job;
    const [op1] = job.ops;
    const line = (await inT((ctx) => orders().get(ctx, wo.id))).mr!.lines.find((l) => l.stepSeq === op1.seq && !l.atFloor)!;
    const planned = line.planned;
    expect([line.extra, line.lostQty, line.disputed, planned]).toEqual([0, 0, 0, line.quantity]);
    const wip = async () => Number((await owner.query(`select coalesce(sum(quantity), 0) as q from stock_balances where special_stock = 'job' and special_ref = $1 and item_id = $2 and stock_type = 'unrestricted'`, [wo.id, line.itemId])).rows[0].q);
    expect(await refusal(inT((ctx) => mat().ask(ctx, wo.id, op1.seq, { mrLineId: line.id, quantity: 10, reason: 'Press spoiled them' })))).toBe(`${op1.label} is not started: its planned material is issued first`);
    await inT((ctx) => floor().start(ctx, wo.id, op1.seq, { operatorId: ravi.id }));

    // The press spoils a quarter: one loss event for its scan, however often it is posted (PDF page 26 test)
    const spoilt = Math.floor(op1.outQty / 4);
    const e1 = await inT((ctx) => floor().record(ctx, wo.id, op1.seq, { scanId: 'SCAN-EX1-1', waste: spoilt, wasteReason: 'MAKE_READY' }));
    const used = e1.entries[0].input;
    const boardUsed = e1.entries[0].materials[0].quantity;
    const again = await inT((ctx) => floor().record(ctx, wo.id, op1.seq, { scanId: 'SCAN-EX1-1', waste: spoilt, wasteReason: 'MAKE_READY' }));
    expect([again.repeated, again.entries.length, await wip()]).toEqual([1, 1, roundTo(planned - boardUsed, 3)]);
    expect(await refusal(inT((ctx) => floor().record(ctx, wo.id, op1.seq, { scanId: 'SCAN-EX1-1', waste: spoilt + 1, wasteReason: 'MAKE_READY' })))).toBe(`Scan SCAN-EX1-1 is entry 1 already (0 good, ${spoilt} waste): another count needs a new scan`);
    expect((await inT((ctx) => floor().console(ctx, wo.id, op1.seq))).inputLeft).toBeCloseTo(op1.inQty - used, 3);

    // More asked with why; one ask a line at a time; refused beyond the whole plan, without why, for an entry with no waste
    expect(await refusal(inT((ctx) => mat().ask(ctx, wo.id, op1.seq, { quantity: 10, reason: 'Press spoiled them' })))).toBe(`Which material of ${op1.label}? Pick one of its MR lines`);
    expect(await refusal(inT((ctx) => mat().ask(ctx, wo.id, op1.seq, { mrLineId: line.id, quantity: 0, reason: 'Press spoiled them' })))).toBe(`"${line.itemName}": the extra is more than 0`);
    expect(await refusal(inT((ctx) => mat().ask(ctx, wo.id, op1.seq, { mrLineId: line.id, quantity: planned + 1, reason: 'Press spoiled them' })))).toBe(`"${line.itemName}": ${planned + 1} ${line.uom} is more than its whole plan (${planned}): make another work order for that`);
    expect(await refusal(inT((ctx) => mat().ask(ctx, wo.id, op1.seq, { mrLineId: line.id, quantity: 10, reason: 'oops' })))).toBe('Why is more needed? (at least 5 characters)');
    expect(await refusal(inT((ctx) => mat().ask(ctx, wo.id, op1.seq, { mrLineId: line.id, quantity: 10, reason: 'Press spoiled them', entryNo: 7 })))).toBe(`${op1.label} has no entry 7`);
    let c = await inT((ctx) => mat().ask(ctx, wo.id, op1.seq, { mrLineId: line.id, quantity: boardUsed, reason: 'Gripper fault spoiled the board', entryNo: 1 }));
    const ask = c.material.extras[0];
    expect([ask.status, ask.quantity, ask.entryNo, c.material.askWhy]).toEqual(['asked', boardUsed, 1, null]);
    expect(await refusal(inT((ctx) => mat().ask(ctx, wo.id, op1.seq, { mrLineId: line.id, quantity: 5, reason: 'Press spoiled them' })))).toBe(`More "${line.itemName}" is asked already: approve or reject that first`);

    // Approved (never more than asked): the MR line asks and holds that much more, its draft slip made for the store
    expect(await refusal(inT((ctx) => mat().approve(ctx, wo.id, ask.id, { quantity: boardUsed + 1 })))).toBe(`${boardUsed} ${line.uom} was asked: no more than that is approved`);
    c = await inT((ctx) => mat().approve(ctx, wo.id, ask.id, { note: 'Checked the count' }));
    const ok = c.material.extras[0];
    expect([ok.status, ok.approvedQty, ok.issue?.status]).toEqual(['approved', boardUsed, 'draft']);
    expect(await refusal(inT((ctx) => mat().approve(ctx, wo.id, ask.id, {})))).toBe('That ask is approved already');
    const grown = (await inT((ctx) => orders().get(ctx, wo.id))).mr!.lines.find((l) => l.id === line.id)!;
    expect([grown.quantity, grown.planned, grown.extra, grown.stillToIssue]).toEqual([roundTo(planned + boardUsed, 3), planned, boardUsed, boardUsed]);
    // The store issues it by lot: what is ready again covers what was spoiled
    await inT((ctx) => app.get(StockLedgerService).post(ctx, { lines: [{ movementType: 'opening', itemId: line.itemId, storageLocationId: t.store, quantity: boardUsed, rate: 10 }] }));
    await inT((ctx) => app.get(MaterialIssueService).issue(ctx, ok.issue!.id));
    c = await inT((ctx) => floor().console(ctx, wo.id, op1.seq));
    expect(c.inputLeft).toBeCloseTo(op1.inQty, 0);
    expect(await wip()).toBeCloseTo(planned, 3);
    // A second ask, rejected with why
    c = await inT((ctx) => mat().ask(ctx, wo.id, op1.seq, { mrLineId: line.id, quantity: 5, reason: 'Some more for safety' }));
    expect(await refusal(inT((ctx) => mat().reject(ctx, wo.id, c.material.extras[0].id, { note: 'no' })))).toBe('Why is it rejected? (at least 5 characters)');
    c = await inT((ctx) => mat().reject(ctx, wo.id, c.material.extras[0].id, { note: 'The plan already covers it' }));
    expect(c.material.extras.map((x) => x.status)).toEqual(['rejected', 'approved']);

    // Half of it run; the shift hands over (PDF page 29): Sita counts 10 short, a discrepancy opens and blocks the 10
    await inT((ctx) => floor().record(ctx, wo.id, op1.seq, { scanId: 'SCAN-EX1-2', good: Math.floor(op1.outQty / 2) }));
    const sita = await inT((ctx) => app.get(FloorPeopleService).create(ctx, admin, { code: 'EX1-S', name: 'Sita EX1', plantId: t.ahd, workCentreIds: [press.id], skills: job.ops.map((o) => ({ operation: o.operation })) }));
    const before = await wip();
    expect(await refusal(inT((ctx) => mat().handover(ctx, wo.id, op1.seq, { counts: [{ mrLineId: line.id, counted: before }] })))).toBe('Who takes over?');
    expect(await refusal(inT((ctx) => mat().handover(ctx, wo.id, op1.seq, { toOperatorId: ravi.id, counts: [{ mrLineId: line.id, counted: before }] })))).toBe('The incoming operator or shift is another than the one running it now');
    expect(await refusal(inT((ctx) => mat().handover(ctx, wo.id, op1.seq, { toOperatorId: mohan.id, counts: [{ mrLineId: line.id, counted: before }] })))).toMatch(/^Mohan EX1 (doesn't run|has no)/);
    expect(await refusal(inT((ctx) => mat().handover(ctx, wo.id, op1.seq, { toOperatorId: sita.id, counts: [] })))).toBe(`Count "${line.itemName}" (what is unused at the machine)`);
    expect(await refusal(inT((ctx) => mat().handover(ctx, wo.id, op1.seq, { toOperatorId: sita.id, counts: [{ mrLineId: line.id, counted: -1 }] })))).toBe(`"${line.itemName}": the count is 0 or more`);
    c = await inT((ctx) => mat().handover(ctx, wo.id, op1.seq, { toOperatorId: sita.id, toShiftId: day, meterReading: '120450', counts: [{ mrLineId: line.id, counted: roundTo(before - 10, 3) }] }));
    const h = c.material.handovers[0];
    expect([h.status, h.from, h.to, h.counts[0].difference, c.run?.operatorName, c.material.openHandoverId, c.material.unused[0].disputed]).toEqual(['open', ravi.name, 'Sita EX1', -10, 'Sita EX1', h.id, 10]);
    expect(await wip()).toBeCloseTo(before, 3);
    expect(c.material.handoverWhy).toBe('The last handover has a difference open: it is resolved first');
    expect(await refusal(inT((ctx) => mat().handover(ctx, wo.id, op1.seq, { toOperatorId: ravi.id, counts: [{ mrLineId: line.id, counted: before }] })))).toBe('The last handover has a difference open: it is resolved first');
    expect(await refusal(inT((ctx) => mat().resolve(ctx, wo.id, h.id, { resolution: 'lost' })))).toBe('How was it settled? (at least 5 characters)');
    expect(await refusal(inT((ctx) => mat().resolve(ctx, wo.id, h.id, { note: 'Recounted twice' })))).toBe('Found (the system stands) or lost (the count stands)?');
    // Resolved lost: the 10 out of the job's work in process as its consumption, apart from the entries; what is ready drops
    const readyBefore = c.inputLeft;
    c = await inT((ctx) => mat().resolve(ctx, wo.id, h.id, { resolution: 'lost', note: 'Torn sheets thrown away' }));
    expect([c.material.handovers[0].status, c.material.handovers[0].resolution, c.material.unused[0].disputed, c.entries.length]).toEqual(['resolved', 'lost', 0, 2]);
    expect(await wip()).toBeCloseTo(before - 10, 3);
    expect(c.inputLeft).toBeCloseTo(readyBefore - (10 * op1.inQty) / planned, 1);
    expect(await refusal(inT((ctx) => mat().resolve(ctx, wo.id, h.id, { resolution: 'found', note: 'Recounted twice' })))).toBe('It is resolved already');
    // Counts that match hand over plainly
    const now = await wip();
    c = await inT((ctx) => mat().handover(ctx, wo.id, op1.seq, { toOperatorId: ravi.id, counts: [{ mrLineId: line.id, counted: now }] }));
    expect([c.material.handovers[0].status, c.run?.operatorName]).toEqual(['matched', ravi.name]);

    // Unused back (PDF page 23): never more than is unused; into its lot in the store, or quarantine (damaged); the MR line holds less
    const quarantine = (await owner.query(`select id from storage_locations where tenant_id = $1 and plant_id = $2 and kind = 'quarantine' limit 1`, [t.tenantId, t.ahd])).rows[0]
      ?? await inT((ctx) => app.get(OrgService).createStorageLocation(ctx, { plantId: t.ahd, code: 'QUAR-EX1', name: 'Quarantine', kind: 'quarantine' }));
    const unused = await wip();
    expect(await refusal(inT((ctx) => mat().returnUnused(ctx, wo.id, op1.seq, { lines: [{ mrLineId: line.id, quantity: unused + 1, reason: 'Run finished early' }] })))).toBe(`"${line.itemName}": only ${unused} ${line.uom} are unused in the job's work in process: ${unused + 1} can't go back`);
    expect(await refusal(inT((ctx) => mat().returnUnused(ctx, wo.id, op1.seq, { lines: [{ mrLineId: line.id, quantity: 2, reason: 'no' }] })))).toBe(`"${line.itemName}": why does it go back? (at least 5 characters)`);
    await inT((ctx) => mat().returnUnused(ctx, wo.id, op1.seq, { lines: [{ mrLineId: line.id, quantity: 2, returnTo: 'quarantine', reason: 'Edges damaged by water' }] }));
    c = await inT((ctx) => mat().returnUnused(ctx, wo.id, op1.seq, { lines: [{ mrLineId: line.id, quantity: 3, reason: 'Not needed for this run' }] }));
    expect(await wip()).toBeCloseTo(unused - 5, 3);
    expect(Number((await owner.query(`select coalesce(sum(quantity), 0) as q from stock_balances where item_id = $1 and storage_location_id = $2 and stock_type = 'blocked'`, [line.itemId, quarantine.id])).rows[0].q)).toBeCloseTo(2, 3);
    const after = (await inT((ctx) => mrs().get(ctx, mrId))).lines.find((l) => l.id === line.id)!;
    expect([after.stillToIssue, after.approvedQty]).toEqual([0, roundTo(planned + boardUsed - 5, 3)]);

    // Finished: nothing more asked of it; the ledger agrees with the MR lines; only the extra-issue right approves
    await inT((ctx) => floor().finish(ctx, wo.id, op1.seq, { reason: 'PAPER_SHORT', note: 'returned the rest' }));
    expect(await refusal(inT((ctx) => mat().ask(ctx, wo.id, op1.seq, { mrLineId: line.id, quantity: 5, reason: 'Press spoiled them' })))).toBe(`${op1.label} is finished`);
    expect(await inT((ctx) => app.get(IssueCheckService).mrIssueDifferences(ctx))).toEqual([]);
    expect((await http().post(`/compat/admin/shop-floor/${legacyId(wo.id)}/${op1.seq}/extras/${legacyId(ask.id)}/approve`).set(as('maker')).send({})).status).toBe(403);
  });

  test('unused back when an extra came from another batch the run used first (2026-12-25, the order run S09): it goes back on the slip whose batch is still there', async () => {
    const floor = () => app.get(ShopFloorService);
    const mat = () => app.get(FloorMaterialService);
    const job = await onTheFloor(1, 'RB1', undefined, 'Z-ORIG');
    const { wo, ravi } = job;
    const [op1] = job.ops;
    const line = (await inT((ctx) => orders().get(ctx, wo.id))).mr!.lines.find((l) => l.stepSeq === op1.seq && !l.atFloor)!;
    const wip = async (batch?: string) => Number((await owner.query(`select coalesce(sum(quantity), 0) as q from stock_balances where special_stock = 'job' and special_ref = $1 and item_id = $2 and stock_type = 'unrestricted'${batch !== undefined ? ' and batch = $3' : ''}`, batch !== undefined ? [wo.id, line.itemId, batch] : [wo.id, line.itemId])).rows[0].q);
    await inT((ctx) => floor().start(ctx, wo.id, op1.seq, { operatorId: ravi.id }));
    // 20 more asked, approved and issued from batch A-EXTRA (sorted before Z-ORIG: the run takes it first)
    let c = await inT((ctx) => mat().ask(ctx, wo.id, op1.seq, { mrLineId: line.id, quantity: 20, reason: 'Gripper fault spoiled the board' }));
    c = await inT((ctx) => mat().approve(ctx, wo.id, c.material.extras[0].id, { note: 'Checked the count' }));
    await inT((ctx) => app.get(StockLedgerService).post(ctx, { lines: [{ movementType: 'opening', itemId: line.itemId, storageLocationId: t.store, batch: 'A-EXTRA', quantity: 20, rate: 10 }] }));
    await inT((ctx) => app.get(MaterialIssueService).issue(ctx, c.material.extras[0].issue!.id));
    expect(await wip('A-EXTRA')).toBeCloseTo(20, 3);
    // 30 sheets run: the 20 of A-EXTRA first, then 10 of Z-ORIG
    await inT((ctx) => floor().record(ctx, wo.id, op1.seq, { scanId: 'SCAN-RB1-1', good: Math.floor((30 * op1.outQty) / op1.inQty), run: 30 }));
    expect(await wip('A-EXTRA')).toBeCloseTo(0, 3);
    const left = await wip();
    // 5 back: the newest slip (the extra's) has none of its batch left, so they come off the first slip's Z-ORIG
    const store = async () => Number((await owner.query(`select coalesce(sum(quantity), 0) as q from stock_balances where item_id = $1 and storage_location_id = $2 and batch = 'Z-ORIG' and stock_type = 'unrestricted'`, [line.itemId, t.store])).rows[0].q);
    const inStore = await store();
    await inT((ctx) => mat().returnUnused(ctx, wo.id, op1.seq, { lines: [{ mrLineId: line.id, quantity: 5, reason: 'Not needed for this run' }] }));
    expect(await wip()).toBeCloseTo(left - 5, 3);
    expect(await store()).toBeCloseTo(inStore + 5, 3);
    expect(await inT((ctx) => app.get(IssueCheckService).mrIssueDifferences(ctx))).toEqual([]);
  });

  test('finished goods, Final QC, completion and close (step 13): only what the last operation gave on is received, for its order as quality stock; QC accepts or rejects with why; complete once all is accounted for (its MR closes); closed once QC decided everything; dispatch sees it', async () => {
    const floor = () => app.get(ShopFloorService);
    const done = () => app.get(CompletionService);
    const job = await onTheFloor(1, 'FG1');
    const { wo, ravi, mrId } = job;
    const [op1] = job.ops;
    // A machine with a card of an open Work Order placed on it is not turned off (run 2026-12-25, S11)
    const printCard = job.ops.find((o) => o.operation === 'printing')!;
    expect(await refusal(inT((ctx) => app.get(MachinesService).setStatus(ctx, job.press.id, 0, 'Sold')))).toBe(`${job.press.name} has work placed on it: ${job.released.number} operation ${printCard.seq}. Take those cards off the Shop Floor (or place them on another machine) first`);
    expect((await inT((ctx) => floor().console(ctx, wo.id, printCard.seq))).job.facts).toContainEqual({ label: 'Front colours', value: '1 (K)' });
    // A one-operation work order: its sheeting is the last operation
    await owner.query('delete from schedule_slots where wo_id = $1 and seq > $2', [wo.id, op1.seq]);
    await owner.query('delete from work_order_operations where wo_id = $1 and seq > $2', [wo.id, op1.seq]);
    const orderId = (await owner.query('select order_id from work_orders where id = $1', [wo.id])).rows[0].order_id as string;
    let v = await inT((ctx) => done().view(ctx, wo.id));
    expect([v.available, v.receiveWhy, v.completeWhy]).toEqual([0, 'Once it runs on the shop floor', 'Once it runs on the shop floor']);
    // The operator reads the operation's own details of the job, from its plan (owner 2026-12-26)
    expect((await inT((ctx) => floor().console(ctx, wo.id, op1.seq))).job.facts.map((f) => f.label)).toEqual(expect.arrayContaining(['Paper', 'Paper cut', 'Job sheet size (inch)']));
    await inT((ctx) => floor().start(ctx, wo.id, op1.seq, { operatorId: ravi.id }));
    const first = Math.floor(op1.outQty / 2);
    await inT((ctx) => floor().record(ctx, wo.id, op1.seq, { good: first }));
    v = await inT((ctx) => done().view(ctx, wo.id));
    expect([v.available, v.received, v.receiveWhy, v.finalQc]).toEqual([first, 0, null, true]);
    expect(v.completeWhy).toContain(`Finish ${op1.seq} ${op1.label} first`);
    expect(await refusal(inT((ctx) => done().receive(ctx, wo.id, { quantity: first + 1 })))).toBe(`Only ${first} pieces are ready from ${op1.label} and not received yet (${first + 1} given)`);
    expect(await refusal(inT((ctx) => done().receive(ctx, wo.id, { quantity: 2.5 })))).toBe('The pieces received is a whole number, 0 or more');

    // Received in two: quality stock of its order in the finished goods store, its batch the work order's number
    v = await inT((ctx) => done().receive(ctx, wo.id, { quantity: 400 }));
    const r1 = v.receipts[0];
    expect([r1.status, r1.quantity, r1.waitsQc, r1.lines.map((l) => [l.orderId, l.batch, l.quantity])]).toEqual(['posted', 400, true, [[orderId, wo.number, 400]]]);
    v = await inT((ctx) => done().receive(ctx, wo.id, {}));
    const r2 = v.receipts[1];
    expect([r2.quantity, v.available, v.received, v.waitingQc]).toEqual([first - 400, 0, first, first]);
    const fg = async (type: string) => Number((await owner.query(`select coalesce(sum(b.quantity), 0) as q from stock_balances b join storage_locations l on l.id = b.storage_location_id
      where b.special_stock = 'order' and b.special_ref = $1 and b.stock_type = $2 and l.kind = $3`, [orderId, type, type === 'blocked' ? 'quarantine' : 'fg'])).rows[0].q);
    expect([await fg('quality'), await fg('unrestricted')]).toEqual([first, 0]);
    const figures = await inT((ctx) => app.get(DispatchService).figures(ctx, [orderId]));
    expect([figures.fg(orderId), figures.waiting(orderId)]).toEqual([0, first]);
    expect(Number((await owner.query('select rate from work_order_receipts where id = $1', [r1.id])).rows[0].rate)).toBeGreaterThan(0);

    // Final QC: the pieces add up; rejected says why; accepted usable for dispatch, rejected to quarantine blocked
    if (!(await owner.query(`select 1 from storage_locations where tenant_id = $1 and plant_id = $2 and kind = 'quarantine'`, [t.tenantId, t.ahd])).rows.length) {
      expect(await refusal(inT((ctx) => done().finalQc(ctx, wo.id, r1.id, { lines: [{ lineNo: 1, accepted: 390, rejected: 10, reason: 'Ink smudge on the panel' }] })))).toMatch(/^The plant has no quarantine location/);
      await inT((ctx) => app.get(OrgService).createStorageLocation(ctx, { plantId: t.ahd, code: 'QUAR-FG1', name: 'Quarantine', kind: 'quarantine' }));
    }
    expect(await refusal(inT((ctx) => done().finalQc(ctx, wo.id, r1.id, { lines: [{ lineNo: 1, accepted: 390, rejected: 5 }] })))).toBe('Line 1: accepted and rejected add up to its 400 pieces (395 given)');
    expect(await refusal(inT((ctx) => done().finalQc(ctx, wo.id, r1.id, { lines: [{ lineNo: 1, accepted: 390, rejected: 10 }] })))).toBe('Line 1: why are 10 rejected? (at least 5 characters)');
    v = await inT((ctx) => done().finalQc(ctx, wo.id, r1.id, { lines: [{ lineNo: 1, accepted: 390, rejected: 10, reason: 'Ink smudge on the panel' }] }));
    expect([v.receipts[0].status, v.accepted, v.rejected, await fg('unrestricted'), await fg('blocked')]).toEqual(['checked', 390, 10, 390, 10]);
    expect(await refusal(inT((ctx) => done().finalQc(ctx, wo.id, r1.id, { lines: [{ lineNo: 1, accepted: 400, rejected: 0 }] })))).toBe(`${r1.number} is checked: its Final QC is done`);
    expect((await inT((ctx) => app.get(DispatchService).figures(ctx, [orderId]))).fg(orderId)).toBe(390);
    // The second receipt cancelled while it waits: its pieces ready to receive again; a checked one stays
    expect(await refusal(inT((ctx) => done().cancelReceipt(ctx, wo.id, r2.id, 'no')))).toBe('Why is it cancelled? (at least 5 characters)');
    expect(await refusal(inT((ctx) => done().cancelReceipt(ctx, wo.id, r1.id, 'Counted twice')))).toBe(`${r1.number} is checked: only a receipt waiting for its Final QC is cancelled`);
    v = await inT((ctx) => done().cancelReceipt(ctx, wo.id, r2.id, 'Counted twice by mistake'));
    expect([v.receipts[1].status, v.available, v.received, await fg('quality')]).toEqual(['cancelled', first - 400, 400, 0]);

    // The rest run and received; completed short with why; its MR closed (nothing more held for it)
    await inT((ctx) => floor().record(ctx, wo.id, op1.seq, { good: op1.outQty - first }));
    await inT((ctx) => floor().finish(ctx, wo.id, op1.seq, {}));
    v = await inT((ctx) => done().view(ctx, wo.id));
    expect(v.completeWhy).toBe(`${op1.outQty - 400} pieces are ready and not received: receive them first`);
    v = await inT((ctx) => done().receive(ctx, wo.id, {}));
    const r3 = v.receipts[2];
    expect([v.completeWhy, v.received]).toEqual([null, op1.outQty]);
    expect(v.reconciliation.filter((l) => !l.atFloor).map((l) => [l.difference, l.inWip])).toEqual(v.reconciliation.filter((l) => !l.atFloor).map(() => [0, 0]));
    const short = op1.outQty < v.target;
    if (short) expect(await refusal(inT((ctx) => done().complete(ctx, wo.id, {})))).toBe(`${op1.outQty} of ${v.target} pieces were made: say why it is completed short (at least 5 characters)`);
    // Its sales order is not closed short while the Work Order is still in production (run 2026-12-25)
    const so = (await owner.query('select status from documents where id = $1', [orderId])).rows[0].status as string;
    expect(so).toBe('complete');
    expect(await refusal(inT((ctx) => app.get(OrdersService).closeShort(ctx, orderId, 'customer needs no more')))).toMatch(/still in production for it/);
    v = await inT((ctx) => done().complete(ctx, wo.id, { note: 'One operation test job' }));
    expect([(await inT((ctx) => orders().get(ctx, wo.id))).status, (await inT((ctx) => mrs().get(ctx, mrId))).status]).toEqual(['completed', 'closed']);
    expect(v.receiveWhy).toBe('It is completed');
    expect(await refusal(inT((ctx) => done().complete(ctx, wo.id, {})))).toBe('It is completed already');
    // Closed once Final QC decided everything
    expect(await refusal(inT((ctx) => done().close(ctx, wo.id)))).toBe(`Final QC first: ${r3.number}`);
    await inT((ctx) => done().finalQc(ctx, wo.id, r3.id, { lines: r3.lines.map((l) => ({ lineNo: l.lineNo, accepted: l.quantity, rejected: 0 })) }));
    v = await inT((ctx) => done().close(ctx, wo.id));
    expect([(await inT((ctx) => orders().get(ctx, wo.id))).status, v.accepted, v.rejected, v.closeWhy]).toEqual(['closed', op1.outQty - 10, 10, 'It is closed already']);
    // Its operations still say Done once it is closed
    expect((await inT((ctx) => orders().get(ctx, wo.id))).operations.every((o) => o.state === 'Done')).toBe(true);
    // The whole job at a glance: every step but the dispatch is done
    const whole = await inT((ctx) => app.get(JobDetailsService).whole(ctx, job.p.id));
    expect(whole.progress.steps.filter((x) => x.percent < 100).map((x) => x.key)).toEqual(['dispatch']);
    expect((await inT((ctx) => app.get(DispatchService).figures(ctx, [orderId]))).fg(orderId)).toBe(op1.outQty - 10);
    expect(await inT((ctx) => app.get(IssueCheckService).mrIssueDifferences(ctx))).toEqual([]);
    expect((await http().post(`/compat/admin/work-order/${legacyId(wo.id)}/receive`).set(as('maker')).send({})).status).toBe(403);
  });

  /** What a new Job Sheet would offer of an order now (0: nothing left to plan) */
  const offered = (orderId: string) => inT((ctx) => sheets().draftFromOrders(ctx, [orderId], 'test')).then((d) => d.rows[0].productionQty, (e: Error) => { if (/nothing is left to plan/.test(e.message)) return 0; throw e; });
  const oneOperation = async (woId: string, seq: number) => {
    await owner.query('delete from schedule_slots where wo_id = $1 and seq > $2', [woId, seq]);
    await owner.query('delete from work_order_operations where wo_id = $1 and seq > $2', [woId, seq]);
    return (await owner.query('select order_id from work_orders where id = $1', [woId])).rows[0].order_id as string;
  };
  const quarantine = async () => {
    if ((await owner.query(`select 1 from storage_locations where tenant_id = $1 and plant_id = $2 and kind = 'quarantine'`, [t.tenantId, t.ahd])).rows.length) return;
    await inT((ctx) => app.get(OrgService).createStorageLocation(ctx, { plantId: t.ahd, code: 'QUAR', name: 'Quarantine', kind: 'quarantine' }));
  };
  /** No stock below zero, and every balance is what its movements add up to */
  const stockIsWhole = async () => {
    expect((await owner.query('select count(*)::int as n from stock_balances where quantity < 0')).rows[0].n).toBe(0);
    expect(await inT((ctx) => app.get(IssueCheckService).mrIssueDifferences(ctx))).toEqual([]);
  };

  test('Stop job (owner 2026-12-26): not before anything is issued; a reason; the material not used back in the store, what is half made scrapped and kept on it, its run ended, board and MR given up; closed at once; all its pieces to plan again', async () => {
    const floor = () => app.get(ShopFloorService);
    const done = () => app.get(CompletionService);
    const { plan: early } = await approvedPlan();
    const unissued = await inT((ctx) => plans().approve(ctx, early.id).then((p) => orders().fromJobPlan(ctx, p.id)));
    expect((await inT((ctx) => done().view(ctx, unissued.id))).stop).toBeNull();
    expect(await refusal(inT((ctx) => done().stop(ctx, unissued.id, { reason: 'CUSTOMER_CANCELLED' })))).toBe(`Nothing is issued to ${unissued.number} yet: cancel it`);

    const job = await onTheFloor(2, 'ST1');
    const { wo, ravi, mrId } = job;
    const [op1] = job.ops;
    const orderId = (await owner.query('select order_id from work_orders where id = $1', [wo.id])).rows[0].order_id as string;
    const board = job.lines.find((l) => l.stepSeq === op1.seq)!;
    const inStore = async () => Number((await owner.query('select coalesce(sum(quantity), 0) as q from stock_balances where item_id = $1 and storage_location_id = $2', [board.itemId, t.store])).rows[0].q);
    const storeBefore = await inStore();
    await inT((ctx) => floor().start(ctx, wo.id, op1.seq, { operatorId: ravi.id }));
    const made = Math.floor(op1.outQty / 4);
    await inT((ctx) => floor().record(ctx, wo.id, op1.seq, { good: made }));
    const s = (await inT((ctx) => done().view(ctx, wo.id))).stop!;
    expect(s.why).toBeNull();
    expect(s.scrap).toEqual([{ seq: op1.seq, label: op1.label, quantity: made, unit: op1.outUnit }]);
    expect(s.material.length).toBeGreaterThan(0);
    const back = s.material.filter((m) => m.itemName === board.itemName).reduce((x, m) => x + m.quantity, 0);
    expect(back).toBeGreaterThan(0);
    expect(back).toBeLessThan(board.quantity);
    expect(await refusal(inT((ctx) => done().stop(ctx, wo.id, {})))).toMatch(/^Why is the job stopped\? Choose a reason/);
    expect(await refusal(inT((ctx) => done().stop(ctx, wo.id, { reason: 'OTHER' })))).toMatch(/needs a note/);
    // Its right is Complete's
    expect((await http().post(`/compat/admin/work-order/${legacyId(wo.id)}/stop`).set(as('maker')).send({ reason: 'CUSTOMER_CANCELLED' })).status).toBe(403);
    expect(await offered(orderId)).toBe(0);
    const both = await Promise.allSettled([1, 2].map(() => inT((ctx) => done().stop(ctx, wo.id, { reason: 'CUSTOMER_CANCELLED', note: 'Order withdrawn' }))));
    expect(both.map((r) => r.status).sort()).toEqual(['fulfilled', 'rejected']);
    const after = await inT((ctx) => orders().get(ctx, wo.id));
    expect([after.status, after.stopped?.note, after.stopped?.scrap]).toEqual(['closed', 'Order withdrawn', s.scrap]);
    expect((await inStore()) - storeBefore).toBeCloseTo(back, 3);
    expect((await inT((ctx) => mrs().get(ctx, mrId))).status).toBe('closed');
    expect(after.operations.map((o) => o.state)).toEqual(after.operations.map((o) => (o.seq === op1.seq ? 'Stopped' : 'Not done')));
    expect((await owner.query(`select count(*)::int as n from work_order_runs where wo_id = $1 and status <> 'done'`, [wo.id])).rows[0].n).toBe(0);
    expect((await owner.query(`select count(*)::int as n from tool_reservations where wo_id = $1 and status = 'active'`, [wo.id])).rows[0].n).toBe(0);
    expect((await owner.query(`select count(*)::int as n from stock_balances b where b.stock_type = 'wip' and b.special_ref = $1 and b.quantity > 0`, [wo.id])).rows[0].n).toBe(0);
    expect(await refusal(inT((ctx) => floor().record(ctx, wo.id, op1.seq, { good: 1 })))).toBeTruthy();
    // Nothing was made: the whole order is offered again, and it may be closed short now
    expect(await offered(orderId)).toBe(10000);
    await inT((ctx) => app.get(OrdersService).closeShort(ctx, orderId, 'customer withdrew the order'));
    await stockIsWhole();
  });

  test('Stop job with pieces finished: received first, then stopped; it closes after their Final QC; only the missing pieces are to plan', async () => {
    const floor = () => app.get(ShopFloorService);
    const done = () => app.get(CompletionService);
    await quarantine();
    const job = await onTheFloor(1, 'ST2');
    const { wo, ravi } = job;
    const [op1] = job.ops;
    const orderId = await oneOperation(wo.id, op1.seq);
    await inT((ctx) => floor().start(ctx, wo.id, op1.seq, { operatorId: ravi.id }));
    await inT((ctx) => floor().record(ctx, wo.id, op1.seq, { good: 500 }));
    const stop = () => inT((ctx) => done().stop(ctx, wo.id, { reason: 'DESIGN_CHANGED' }));
    expect(await refusal(stop())).toBe('500 pieces are ready and not received: receive them first');
    await inT((ctx) => done().receive(ctx, wo.id, {}));
    let v = await stop();
    expect((await inT((ctx) => orders().get(ctx, wo.id))).status).toBe('completed');
    // Not closed yet: nothing of it is offered while its pieces wait for QC
    expect(await offered(orderId)).toBe(0);
    v = await inT((ctx) => done().finalQc(ctx, wo.id, v.receipts[0].id, { lines: [{ lineNo: 1, accepted: 500, rejected: 0 }] }));
    await inT((ctx) => done().close(ctx, wo.id));
    expect(await offered(orderId)).toBe(9500);
    expect((await inT((ctx) => app.get(DispatchService).figures(ctx, [orderId]))).fg(orderId)).toBe(500);
    await stockIsWhole();
  });

  test('owner 2027-01-01: an order on hold stops the next start and a challan; the pieces a job will give are said while it runs; Final QC marks its check points; rejects used as is with the customer\'s OK', async () => {
    const floor = () => app.get(ShopFloorService);
    const done = () => app.get(CompletionService);
    const sales = () => app.get(OrdersService);
    await quarantine();
    const job = await onTheFloor(1, 'HF1');
    const { wo, ravi } = job;
    const [op1] = job.ops;
    const orderId = await oneOperation(wo.id, op1.seq);
    // On hold after its release: it can't start, and says why; resumed, it starts
    const held = (await inT((ctx) => sales().hold(ctx, orderId, 'Customer is changing the text'))).number;
    expect((await inT((ctx) => floor().console(ctx, wo.id, op1.seq))).startWhy).toEqual([expect.stringMatching(new RegExp(`^${held} is on hold since .*: Customer is changing the text\\. Resume it to start ${op1.label}$`))]);
    expect(await refusal(inT((ctx) => floor().start(ctx, wo.id, op1.seq, { operatorId: ravi.id })))).toMatch(/is on hold since/);
    await inT((ctx) => sales().resume(ctx, orderId, 'Text agreed'));
    expect(await inT((ctx) => floor().forecast(ctx, wo.id))).toBeNull();
    await inT((ctx) => floor().start(ctx, wo.id, op1.seq, { operatorId: ravi.id }));
    // Put on hold while it runs (owner 2027-01-02): the floor is told, Stopped pauses it, and it goes on only once resumed
    expect(await refusal(inT((ctx) => floor().holdStopped(ctx, wo.id, op1.seq)))).toMatch(/^No order of .* is on hold$/);
    const told = async () => (await owner.query<{ payload: { right: string; message: string } }>(`select payload from outbox_events where type = 'ORDER.held' and doc_id = $1 order by created_at, id`, [wo.id])).rows.map(({ payload: { right, message } }) => ({ right, message }));
    expect(await told()).toEqual([]);
    await inT((ctx) => sales().hold(ctx, orderId, 'Customer is changing the text'));
    expect(await told()).toEqual([{ right: 'workOrder_floor', message: expect.stringMatching(new RegExp(`^Stop: ${held} is on hold \\(Customer is changing the text\\) · .*operation ${op1.seq} ${op1.label}`)) }]);
    const way = async () => (await inT((ctx) => workUnderWay(ctx, orderId))).map((w) => [w.woId, w.seq, w.jobWorkId, !!w.stoppedAt, w.stoppedBy]);
    expect(await way()).toEqual([[wo.id, op1.seq, null, false, null]]);
    let h = await inT((ctx) => floor().console(ctx, wo.id, op1.seq));
    expect([h.run?.status, h.hold?.needsStop, h.hold?.orders, h.hold?.stopped]).toEqual(['running', true, [held], null]);
    await inT((ctx) => floor().record(ctx, wo.id, op1.seq, { good: 1000 }));
    h = await inT((ctx) => floor().holdStopped(ctx, wo.id, op1.seq, { personId: ravi.id }));
    expect([h.run?.status, h.op.state, h.hold?.needsStop, h.hold?.stopped?.by]).toEqual(['paused', 'Paused: Order on hold', false, ravi.name]);
    expect(await way()).toEqual([[wo.id, op1.seq, null, true, ravi.name]]);
    expect(await refusal(inT((ctx) => floor().resume(ctx, wo.id, op1.seq)))).toMatch(new RegExp(`^${held} is on hold since`));
    await inT((ctx) => sales().resume(ctx, orderId, 'Text agreed'));
    expect((await told()).map((x) => x.message.split(' · ')[0])).toEqual([expect.stringMatching(/^Stop: /), `${held} is resumed, it may go on`]);
    expect((await inT((ctx) => floor().console(ctx, wo.id, op1.seq))).hold).toBeNull();
    await inT((ctx) => floor().resume(ctx, wo.id, op1.seq));
    // Held again: the earlier stop does not answer it
    await inT((ctx) => sales().hold(ctx, orderId, 'A second change of text'));
    expect((await inT((ctx) => floor().console(ctx, wo.id, op1.seq))).hold?.needsStop).toBe(true);
    await inT((ctx) => sales().resume(ctx, orderId, null));
    const f1 = (await inT((ctx) => floor().forecast(ctx, wo.id)))!;
    expect(f1.orders).toHaveLength(1);
    // What it will give goes down by what is lost (wasted beyond the plan), and is never more than it can still make
    const loss = Math.floor(op1.outQty / 4);
    await inT((ctx) => floor().record(ctx, wo.id, op1.seq, { good: 500, waste: loss, wasteReason: 'MAKE_READY' }));
    const f2 = (await inT((ctx) => floor().forecast(ctx, wo.id)))!;
    expect(f1.orders[0].expected - f2.orders[0].expected).toBe(loss);
    expect([f2.orders[0].short, f2.at?.seq]).toEqual([Math.max(0, f2.orders[0].quantity - f2.orders[0].expected), op1.seq]);

    // Final QC's own check list (every category): every point marked, nothing accepted on a failed one
    const lists = app.get(QcCheckListService);
    const mine = (await inT((ctx) => lists.list(ctx, { stage: 'final' }))).find((l) => !l.categoryIds.length)
      ?? await inT((ctx) => lists.create(ctx, { name: 'Final HF1', stage: 'final', parameters: [{ parameter: 'Carton height', numeric: true, min: 99, max: 101, unit: 'mm' }, { parameter: 'Pasting', expected: 'Holds' }] }));
    let v = await inT((ctx) => done().receive(ctx, wo.id, { quantity: 1000 }));
    const r = v.receipts[0];
    expect(r.lines[0].template?.points.map((p) => p.parameter)).toEqual(['Carton height', 'Pasting']);
    const check = (line: Record<string, unknown>) => inT((ctx) => done().finalQc(ctx, wo.id, r.id, { lines: [{ lineNo: 1, ...line }] }));
    expect(await refusal(check({ accepted: 1000, rejected: 0 }))).toBe('Line 1: mark every check point: Carton height, Pasting');
    expect(await refusal(check({ accepted: 1000, rejected: 0, points: [{ parameter: 'Carton height', value: '103' }, { parameter: 'Pasting', value: 'Pass' }] }))).toMatch(/^Line 1: Carton height failed: nothing can be accepted/);
    v = await check({ accepted: 900, rejected: 100, reason: 'Ink smudge on the panel', points: [{ parameter: 'Carton height', value: '100' }, { parameter: 'Pasting', value: 'Pass' }] });
    expect([v.receipts[0].lines[0].qcTemplate, v.receipts[0].lines[0].qcPoints?.map((p) => [p.parameter, p.value, p.pass])]).toEqual(['Final HF1 v1', [['Carton height', '100', true], ['Pasting', 'Pass', true]]]);
    await inT((ctx) => lists.setActive(ctx, mine.id, false));

    // 60 of the rejects used as is: free for dispatch, with who at the customer agreed
    const fgd = app.get(FgDecisionService);
    const lot = (await inT((ctx) => fgd.lots(ctx, [t.ahd]))).find((l) => l.orderId === orderId)!;
    const decide = (x: Record<string, unknown>) => inT((ctx) => fgd.decide(ctx, { orderId, itemId: lot.itemId, storageLocationId: lot.storageLocationId, batch: lot.batch, ...x }));
    expect(await refusal(decide({ useAsIs: 60 }))).toBe('Say why they are used as is (at least 3 characters)');
    expect(await refusal(decide({ useAsIs: 60, concession: 'Smudge is on the inner flap' }))).toBe('Who at the customer agreed that 60 are used as is? Give their name');
    await decide({ useAsIs: 60, concession: 'Smudge is on the inner flap', customerBy: 'Mr Shah' });
    expect((await inT((ctx) => app.get(DispatchService).figures(ctx, [orderId]))).fg(orderId)).toBe(960);
    expect((await inT((ctx) => fgd.list(ctx, [t.ahd]))).find((d) => d.orderId === orderId)).toMatchObject({ useAsIs: 60, customerBy: 'Mr Shah', customerOn: expect.stringMatching(/^\d{4}-/) });
    await stockIsWhole();
  });

  test('owner 2027-01-01: drying time holds the next start; what one job worker made goes straight to the next, or comes here first; an instrument past its calibration reads nothing', async () => {
    const floor = () => app.get(ShopFloorService);
    const board = () => app.get(ScheduleService);
    const jw = () => app.get(JobWorkService);
    const lists = app.get(QcCheckListService);
    const tools = app.get(QcInstrumentsService);
    await quarantine();
    const job = await onTheFloor(1, 'JJ1');
    const { wo, ravi, mohan, day } = job;
    const [op1, op2, op3] = job.ops;
    const printer = await jobWorker('JJ1P', ['printing']);
    const cutter = await jobWorker('JJ1C', ['die_cut']);
    const later = job.ops.slice(3);
    for (const o of job.ops.slice(1).reverse()) await inT((ctx) => board().takeOff(ctx, wo.id, o.seq));
    const when = addDays(localToday('Asia/Kolkata'), 3);
    await inT((ctx) => board().place(ctx, wo.id, op2.seq, { mode: 'outside', machineId: printer.id, sendDate: when, returnDate: addDays(when, 2) }));
    await inT((ctx) => board().place(ctx, wo.id, op3.seq, { mode: 'outside', machineId: cutter.id, sendDate: addDays(when, 2), returnDate: addDays(when, 4) }));
    for (const o of later) {
      const offer = (await inT((ctx) => board().plan(ctx, wo.id))).operations.find((x) => x.seq === o.seq)!;
      const m = offer.machines.find((x) => !x.why);
      await inT((ctx) => board().place(ctx, wo.id, o.seq, m ? { mode: 'machine', machineId: m.id, date: addDays(when, 5), shiftId: day } : { mode: 'manual', date: addDays(when, 5), shiftId: day }));
    }
    const today = localToday('Asia/Kolkata');
    expect(await refusal(inT((ctx) => tools.create(ctx, { code: 'DM-1', name: 'Densitometer', calibratedOn: today, dueOn: addDays(today, -1) })))).toBe('The next calibration can\'t be before the last one');
    const meter = await inT((ctx) => tools.create(ctx, { code: 'DM-1', name: 'Densitometer', calibratedOn: addDays(today, -366), dueOn: addDays(today, -1) }));
    expect(await refusal(inT((ctx) => tools.create(ctx, { code: 'dm-1', name: 'Another one' })))).toBe('Code dm-1 is Densitometer\'s already');
    const made = [
      await inT((ctx) => lists.create(ctx, { name: 'Print receipt JJ1', stage: 'in_process', operation: 'printing', parameters: [{ parameter: 'Density', numeric: true, min: 1, max: 2, instrumentId: meter.id }] })),
      await inT((ctx) => lists.create(ctx, { name: 'Die cut receipt JJ1', stage: 'in_process', operation: 'die_cut', parameters: [{ parameter: 'Cut clean', expected: 'Pass' }] })),
    ];
    for (const op of [op2, op3]) await inT((ctx) => board().releaseOperation(ctx, wo.id, op.seq));
    await inT((ctx) => floor().start(ctx, wo.id, op1.seq, { operatorId: ravi.id }));
    await inT((ctx) => floor().record(ctx, wo.id, op1.seq, { good: 1000 }));
    await inT((ctx) => floor().finish(ctx, wo.id, op1.seq, { reason: 'PAPER_SHORT', note: 'what was asked' }));

    // Still drying: its challan waits; the time over, it goes
    const types = app.get(OperationTypesService);
    expect(await refusal(inT((ctx) => types.setWait(ctx, op1.operation, -5)))).toBe('The drying time is 0 to 10,080 minutes (7 days)');
    await inT((ctx) => types.setWait(ctx, op1.operation, 240));
    const first = await inT((ctx) => jw().create(ctx, { woId: wo.id, seq: op2.seq }));
    expect(await refusal(inT((ctx) => jw().send(ctx, first.id)))).toMatch(new RegExp(`${op1.seq} ${op1.label} is still drying: it goes on from .* \\(4 hours after it was made\\)`));
    await owner.query(`update work_order_outputs set created_at = created_at - interval '5 hours' where wo_id = $1`, [wo.id]);
    await inT((ctx) => jw().send(ctx, first.id));
    await inT((ctx) => types.setWait(ctx, op1.operation, 0));

    // 600 stay at the printer for the next one, 400 came back here
    await inT((ctx) => jw().receive(ctx, first.id, { good: 600, stays: true }));
    await inT((ctx) => jw().receive(ctx, first.id, { good: 400 }));
    const qc = (seq: number, entryNo: number, accepted: number, point: Record<string, string>) => inT((ctx) => floor().inspect(ctx, wo.id, seq, { kind: 'lot', inspectorId: mohan.id, entryNo, accepted, points: [point] }));
    // Its instrument is past its date: nothing is read until it is calibrated
    expect(await refusal(qc(op2.seq, 1, 600, { parameter: 'Density', value: '1.4' }))).toMatch(new RegExp(`^Densitometer \\(DM-1\\) was due for calibration on ${addDays(today, -1)}`));
    await inT((ctx) => tools.update(ctx, meter.id, { code: 'DM-1', name: 'Densitometer', calibratedOn: today, dueOn: addDays(today, 365), certificateNo: 'CAL/27/1' }));
    await qc(op2.seq, 1, 600, { parameter: 'Density', value: '1.4' });
    await qc(op2.seq, 2, 400, { parameter: 'Density', value: '1.5' });
    expect((await inT((ctx) => jw().get(ctx, first.id))).stillThere).toBe(600);
    await inT((ctx) => jw().toolBack(ctx, first.id, job.plateTool, {}));
    await inT((ctx) => jw().close(ctx, first.id, { note: 'all printed' }));
    await inT((ctx) => floor().finish(ctx, wo.id, op2.seq, {}));

    // The next one: what is here goes by itself; the whole from here is refused, naming where the rest is
    const all = await inT((ctx) => jw().create(ctx, { woId: wo.id, seq: op3.seq, quantity: 1000 }));
    expect(all.away.map((a) => [a.jwoId, a.left])).toEqual([[first.id, 600]]);
    expect(await refusal(inT((ctx) => jw().send(ctx, all.id)))).toMatch(new RegExp(`600 .* are still at JJ1P Job Works \\(${first.number}\\), 400 are here`));
    await inT((ctx) => jw().cancel(ctx, all.id, 'from two places'));
    const direct = await inT((ctx) => jw().create(ctx, { woId: wo.id, seq: op3.seq, quantity: 500, fromJwoId: first.id }));
    expect(direct.goodsFrom).toMatchObject({ id: first.id, supplierName: 'JJ1P Job Works' });
    // Changed on the draft: from us there are only 400; back to the job worker before it goes
    expect((await inT((ctx) => jw().update(ctx, direct.id, { fromJwoId: null }))).sendWhy).toMatch(/600 .* are still at JJ1P Job Works .*, 400 are here/);
    expect((await inT((ctx) => jw().update(ctx, direct.id, { fromJwoId: first.id }))).sendWhy).toBeNull();
    await inT((ctx) => jw().send(ctx, direct.id));
    expect((await inT((ctx) => jw().get(ctx, first.id))).stillThere).toBe(100);
    // The last 100 are brought here, never more than are there
    expect(await refusal(inT((ctx) => jw().cameHere(ctx, first.id, { quantity: 101 })))).toBe('Only 100 are still at JJ1P Job Works (101 given)');
    expect((await inT((ctx) => jw().cameHere(ctx, first.id, {}))).stillThere).toBe(0);
    expect(await refusal(inT((ctx) => jw().cameHere(ctx, first.id, {})))).toBe(`Nothing of ${first.number} is left at the job worker`);
    const rest = await inT((ctx) => jw().create(ctx, { woId: wo.id, seq: op3.seq }));
    expect([rest.quantity, rest.goodsFrom]).toEqual([500, null]);
    expect((await inT((ctx) => jw().send(ctx, rest.id))).status).toBe('sent');
    for (const m of made) await inT((ctx) => lists.setActive(ctx, m.id, false));
  });

  test('owner 2027-01-01: a sample job first: the job is not released until the customer approves; changes asked, another sample is made', async () => {
    const job = await onTheFloor(0, 'SM1');
    const { wo, ravi } = job;
    const api = `/compat/admin/work-order/${legacyId(wo.id)}`;
    expect(await refusal(inT((ctx) => orders().makeSample(ctx, wo.id, { pieces: 0 })))).toBe('How many sample pieces? A whole number above 0');
    expect(await refusal(inT((ctx) => orders().makeSample(ctx, wo.id, { pieces: 10000 })))).toBe('A sample is fewer than the job\'s 10000 pieces (10000 given)');
    const made = (await http().post(`${api}/sample`).set(as('admin')).send({ pieces: 40 })).body.data;
    expect(made.samples).toHaveLength(1);
    const first = (await inT((ctx) => orders().get(ctx, wo.id))).samples[0];
    expect(await refusal(inT((ctx) => orders().makeSample(ctx, wo.id, { pieces: 40 })))).toBe(`${first.number} waits for the customer's word`);
    const release = () => refusal(inT((ctx) => app.get(ScheduleService).releaseOperation(ctx, wo.id, job.ops[0].seq)));
    expect(await release()).toContain(`The sample ${first.number} waits for the customer's approval`);
    const answer = (id: string, x: Record<string, unknown>) => inT((ctx) => orders().sampleAnswer(ctx, id, x));
    expect(await refusal(answer(wo.id, { result: 'approved', by: 'Mr Shah' }))).toMatch(/is not a sample job$/);
    expect(await refusal(answer(first.id, { result: 'approved', by: 'Mr Shah' }))).toBe('Once the sample is made');
    const s1 = await inT((ctx) => orders().get(ctx, first.id));
    expect([s1.targetQty, s1.sample?.result, s1.mr?.status]).toEqual([40, null, 'draft']);
    // Made on the floor as any small job (its material and release are the same steps, not walked again here)
    const run = async (id: string) => {
      await owner.query(`update documents set status = 'running' where id = $1`, [id]);
      await owner.query(`with r as (insert into work_order_runs (tenant_id, wo_id, seq, operator_id, status, way, finished_at) select $1, $2, seq, $3, 'done', 'in_house', now() from work_order_operations where wo_id = $2 order by seq limit 1 returning id, seq)
        insert into work_order_outputs (tenant_id, run_id, wo_id, seq, entry_no, good_qty, waste_qty, input_qty, operator_id) select $1, id, $2, seq, 1, 40, 0, 40, $3 from r`, [t.tenantId, id, ravi.id]);
    };
    await run(first.id);
    expect(await refusal(answer(first.id, { result: 'changes', by: 'Mr Shah' }))).toMatch(/^What does the customer want changed/);
    expect(await refusal(answer(first.id, { result: 'approved' }))).toMatch(/^Who at the customer said so\?/);
    await answer(first.id, { result: 'changes', by: 'Mr Shah', note: 'The red is too dark' });
    expect(await release()).toContain(`The customer asked changes on the sample ${first.number}`);
    await inT((ctx) => orders().makeSample(ctx, wo.id, { pieces: 40 }));
    const second = (await inT((ctx) => orders().get(ctx, wo.id))).samples[1];
    await run(second.id);
    await answer(second.id, { result: 'approved', by: 'Mr Shah' });
    const now = await inT((ctx) => orders().get(ctx, wo.id));
    expect([now.samples.map((x) => x.result), now.sampleWhy]).toEqual([['changes', 'approved'], `The customer approved ${second.number}`]);
    expect(await release()).toBeNull();
    // A sample is no make-up: nothing of it counts as made up
    expect((await inT((ctx) => orders().shortage(ctx, wo.id))).makeUps).toEqual([]);
  });

  test('Rejected Goods (owner 2026-12-26): QC\'s rejects and a customer\'s return decided good again, rework or scrap, never more than are there; rework\'s result; cancelled while its pieces are there; what is still owed is planned again', async () => {
    const floor = () => app.get(ShopFloorService);
    const done = () => app.get(CompletionService);
    const fgd = () => app.get(FgDecisionService);
    await quarantine();
    const job = await onTheFloor(1, 'RG1');
    const { wo, ravi } = job;
    const [op1] = job.ops;
    const orderId = await oneOperation(wo.id, op1.seq);
    await inT((ctx) => floor().start(ctx, wo.id, op1.seq, { operatorId: ravi.id }));
    await inT((ctx) => floor().record(ctx, wo.id, op1.seq, { good: 1000 }));
    let v = await inT((ctx) => done().receive(ctx, wo.id, {}));
    v = await inT((ctx) => done().finalQc(ctx, wo.id, v.receipts[0].id, { lines: [{ lineNo: 1, accepted: 900, rejected: 100, reason: 'Ink smudge on the panel' }] }));
    await inT((ctx) => done().stop(ctx, wo.id, { reason: 'CUSTOMER_CANCELLED' }));
    expect(await offered(orderId)).toBe(9000);
    const free = () => inT((ctx) => app.get(DispatchService).figures(ctx, [orderId])).then((f) => f.fg(orderId));
    const lot = async () => (await inT((ctx) => fgd().lots(ctx, [t.ahd]))).find((l) => l.orderId === orderId);
    const l = (await lot())!;
    expect([l.quantity, l.left, l.from, l.why, l.batch]).toEqual([100, 100, 'Final QC', 'Ink smudge on the panel', wo.number]);
    const pieces = { orderId, itemId: l.itemId, storageLocationId: l.storageLocationId, batch: l.batch };
    const decide = (x: Record<string, unknown>) => inT((ctx) => fgd().decide(ctx, { ...pieces, ...x }));
    const why = (await inT((ctx) => fgd().reasons(ctx))).find((r) => !r.needsNote) ?? (await inT((ctx) => fgd().reasons(ctx)))[0];
    expect(await refusal(decide({}))).toBe('How many are good, used as is, for rework or scrap?');
    expect(await refusal(decide({ good: 101 }))).toBe('Only 100 pieces are left to decide (101 given)');
    expect(await refusal(decide({ good: 1.5 }))).toBe('Good again is a whole number, 0 or more');
    expect(await refusal(decide({ good: -1 }))).toBe('Good again is a whole number, 0 or more');
    expect(await refusal(decide({ scrap: 5 }))).toMatch(/^Why are 5 scrapped\?/);
    const d = await decide({ good: 40, rework: 30, scrap: 20, reason: why.code, note: 'sorted by hand' });
    expect([await free(), (await lot())!.quantity, (await lot())!.left]).toEqual([940, 40, 10]);
    expect(await offered(orderId)).toBe(9020);
    expect(await refusal(decide({ good: 11 }))).toBe('Only 10 pieces are left to decide (11 given); 30 are at rework');
    // Two at the same moment never decide the same pieces
    const two = await Promise.allSettled([1, 2].map(() => decide({ good: 10 })));
    expect(two.map((r) => r.status).sort()).toEqual(['fulfilled', 'rejected']);
    expect(await refusal(inT((ctx) => fgd().reworked(ctx, d.id, { good: 29 })))).toBe('Good and scrap add up to the 30 pieces at rework (29 given)');
    await inT((ctx) => fgd().reworked(ctx, d.id, { good: 25, scrap: 5, reason: why.code, note: 'five torn' }));
    expect(await refusal(inT((ctx) => fgd().reworked(ctx, d.id, { good: 30 })))).toMatch(/has no rework open$/);
    expect([await free(), await lot(), await offered(orderId)]).toEqual([975, undefined, 9025]);
    // Cancelled: every piece of it back to decide, nothing lost any more; decided again the same way
    expect(await refusal(inT((ctx) => fgd().cancel(ctx, d.id, 'no')))).toMatch(/^Why is it cancelled\?/);
    await inT((ctx) => fgd().cancel(ctx, d.id, 'Counted wrongly'));
    expect([await free(), (await lot())!.left, await offered(orderId)]).toEqual([910, 90, 9000]);
    expect(await refusal(inT((ctx) => fgd().cancel(ctx, d.id, 'Counted wrongly')))).toMatch(/is cancelled already$/);
    await decide({ good: 90 });
    expect(await free()).toBe(1000);

    // Sent, 100 come back: the good ones go out again, the scrapped ones are to plan
    const send = (challanNo: string, quantity: number) => inT((ctx) => app.get(DispatchService).create(ctx, { clientId: t.client, challanNo, lines: [{ orderId, dispatchQty: quantity }], dispatchNow: true }));
    const sent = await send('RG/1', 1000);
    await inT((ctx) => app.get(CustomerReturnService).create(ctx, sent.id, { reasonCode: 'transit_damage', lines: [{ lineId: sent.lines[0].id, quantity: 100 }] }));
    const back = (await lot())!;
    expect([back.from, back.left]).toEqual(['Customer return', 100]);
    const last = await decide({ good: 60, scrap: 40, reason: why.code, note: 'wet in the lorry' });
    expect([await free(), await offered(orderId)]).toEqual([60, 9040]);
    await send('RG/2', 60);
    expect(await free()).toBe(0);
    expect(await refusal(inT((ctx) => fgd().cancel(ctx, last.id, 'Wrong again')))).toBeTruthy();

    // The page: each tab's rows and counts; its right is Final QC's
    const page = async (tab: string) => (await http().get(`/compat/admin/fg-quarantine?tab=${tab}`).set(as('admin'))).body;
    expect([(await page('decide')).data?.data?.length ?? (await page('decide')).data.length, (await page('done')).counts ?? (await page('done')).data.counts]).toEqual([0, { decide: 0, rework: 0, done: 4 }]);
    expect((await http().post('/compat/admin/fg-quarantine').set(as('maker')).send(pieces)).status).toBe(403);

    // The owed pieces on a new Job Sheet: then nothing is left
    const aw = (await owner.query('select artwork_id from job_sheet_rows where order_id = $1 limit 1', [orderId])).rows[0].artwork_id as string;
    expect(await refusal(plan([{ artworkId: aw, ups: 4, productionQty: 9040 }]))).toBeNull();
    expect(await offered(orderId)).toBe(0);
    await stockIsWhole();
  });

  test('pieces still owed of an order in batches: each batch\'s missing ones, a short delivery adds to them; set to 0 by hand they stay 0', async () => {
    const floor = () => app.get(ShopFloorService);
    const done = () => app.get(CompletionService);
    await quarantine();
    const job = await onTheFloor(1, 'BT1', undefined, undefined, { quantity: undefined, batchRequired: true, batches: [
      { name: 'B1', quantity: 6000, mfgDate: '10/2026', expDate: '09/2028' }, { name: 'B2', quantity: 4000, mfgDate: '10/2026', expDate: '09/2028' }] });
    const { wo, ravi } = job;
    const [op1] = job.ops;
    const orderId = await oneOperation(wo.id, op1.seq);
    const [b1, b2] = (await inT((ctx) => app.get(OrdersService).get(ctx, orderId))).batches;
    await inT((ctx) => floor().start(ctx, wo.id, op1.seq, { operatorId: ravi.id }));
    await inT((ctx) => floor().record(ctx, wo.id, op1.seq, { good: 700 }));
    const v = await inT((ctx) => done().receive(ctx, wo.id, {}));
    await inT((ctx) => done().finalQc(ctx, wo.id, v.receipts[0].id, { lines: v.receipts[0].lines.map((l) => ({ lineNo: l.lineNo, accepted: l.quantity, rejected: 0 })) }));
    expect(await offered(orderId)).toBe(0);
    await inT((ctx) => done().stop(ctx, wo.id, { reason: 'CUSTOMER_CANCELLED' }));
    const perBatch = async () => (await inT((ctx) => sheets().draftFromOrders(ctx, [orderId], 'test'))).rows[0].batches.map((b) => [b.name, b.productionQty]);
    // 700 made, not sent: the last batch's pieces are missing first, then the first's
    expect(await perBatch()).toEqual([['B1', 5300], ['B2', 4000]]);
    await inT((ctx) => app.get(SettingsService).set(ctx, SHORT_DELIVERY_OWED, true));
    const sent = await inT((ctx) => app.get(DispatchService).create(ctx, { clientId: t.client, challanNo: 'BT/1', lines: [{ orderId, batchId: b1.id, dispatchQty: 700 }], dispatchNow: true }));
    expect(await perBatch()).toEqual([['B1', 5300], ['B2', 4000]]);
    await inT((ctx) => app.get(DeliveryService).confirm(ctx, sent.id, { receivedBy: 'Store keeper', note: 'one bundle missing', lines: [{ lineId: sent.lines[0].id, short: 50 }] }));
    expect(await perBatch()).toEqual([['B1', 5350], ['B2', 4000]]);
    // Not wanted any more: B2 set to 0 by hand on its latest Job Sheet
    await inT((ctx) => sheets().closePending(ctx, { jobSheetId: wo.jobSheetId, orderId, batchId: b2.id, reason: 'not needed by the customer', expectedPendingQty: 4000 }));
    expect(await perBatch()).toEqual([['B1', 5350]]);
    await stockIsWhole();
  });

  test('QC on every process (owner 2026-12-25, setting manufacturing.qc.every_process): the first sheet in house and each lot, whatever the Process Master ticks; off, as it ticks', async () => {
    const qc = () => app.get(InProcessQcService);
    const off = await inT((ctx) => qc().gateOf(ctx, 'pasting'));
    expect([off.firstSheet, off.lots]).toEqual([false, false]);
    await inT((ctx) => app.get(SettingsService).set(ctx, QC_EVERY_PROCESS, true));
    const on = await inT((ctx) => qc().gateOf(ctx, 'pasting'));
    expect([on.firstSheet, on.lots]).toEqual([true, true]);
    await inT((ctx) => app.get(SettingsService).set(ctx, QC_EVERY_PROCESS, false));
  });
});
describe('many sales orders on one Job Sheet: Make Ready, then Production; Good, Sorting and Scrap; Blanking parts the orders (owner 2026-12-28)', () => {
  const plans = () => app.get(JobPlanService);
  const orders = () => app.get(WorkOrderService);
  const floor = () => app.get(ShopFloorService);
  const flowSvc = () => app.get(SheetFlowService);
  const board = () => app.get(ScheduleService);
  const phone = () => app.get(OperatorLinkService);

  /** The owner's example: SO-001 at 2 UPS, SO-002 and SO-003 at 1, 1,000 sheets; Cutting, Printing, UV Drip Off, Die-cut, Blanking, Pasting (SO-001 only), Packing */
  const job = async (opts: { extra?: { ups: number; quantity: number }[]; processes?: string[] } = {}) => {
    await inT((ctx) => app.get(SettingsService).set(ctx, SHEET_FLOW, true));
    await inT((ctx) => app.get(SettingsService).set(ctx, QC_EVERY_PROCESS, false));
    await inT((ctx) => app.get(SettingsService).set(ctx, MAKER_MAY_APPROVE, true));
    await allProcessInks();
    const admin = await app.get(AuthService).principal(t.users.admin.token);
    const drip = await inT((ctx) => app.get(OperationTypesService).create(ctx, { label: 'UV Drip Off', stage: 'sheet' }));
    const reading = await readPdf(await jobPdf('0 0 0 1 k 0 0 1000 1000 re f'));
    const front = { colors: { c: false, m: false, y: false, k: true, pantone: false } };
    const want = [{ product: t.product, ups: 2, quantity: 1800 }, { product: t.product2, ups: 1, quantity: 900 }, { product: t.product3, ups: 1, quantity: 900 }, ...(opts.extra ?? []).map((x) => ({ product: t.product2, ...x }))];
    const made = [];
    for (const w of want) made.push(await order({ productId: w.product, quantity: w.quantity }, { processSide: 'front', front }));
    const sheet = await plan(made.map((o, i) => ({ artworkId: o.aw, ups: want[i].ups, productionQty: want[i].quantity })), { frontInkReadingId: reading.id, paperCut: 1, wastage: 100 });
    for (const o of made) await setStatus(o.aw, 'approved');
    await inT((ctx) => sheets().complete(ctx, sheet.id));
    const draft = await inT((ctx) => plans().fromJobSheet(ctx, sheet.id));
    const names = opts.processes ?? ['sheeting', 'printing', drip.code, 'die_cut', 'blanking', 'packing'];
    const planned = await inT((ctx) => plans().update(ctx, draft.id, { steps: names.map((operation) => ({ operation })) }));
    await inT((ctx) => plans().approve(ctx, draft.id));
    const wo = await inT((ctx) => orders().fromJobPlan(ctx, draft.id));
    const sent = await inT((ctx) => orders().sendMr(ctx, wo.id));
    const lines = sent.mr!.lines;
    await inT((ctx) => app.get(MrService).review(ctx, admin, sent.mr!.id, lines.map((l) => ({ lineId: l.id, decision: 'approve' as const }))));
    const floorPlace = await inT((ctx) => app.get(OrgService).createStorageLocation(ctx, { plantId: t.ahd, code: 'FLOOR', name: 'Production floor', kind: 'production' }));
    const fg = await inT((ctx) => app.get(OrgService).createStorageLocation(ctx, { plantId: t.ahd, code: 'FG', name: 'Finished goods', kind: 'fg' }));
    const atFloor = await inT(async (ctx) => app.get(MaterialIssueService).usedAtStep(ctx, { mrType: 'job', jobDocId: wo.id, plantId: t.ahd, lines }));
    for (const l of lines) await inT((ctx) => app.get(StockLedgerService).post(ctx, { lines: [{ movementType: 'opening', itemId: l.itemId, storageLocationId: atFloor.has(l.itemId) ? floorPlace.id : t.store, quantity: l.quantity * 1.1, rate: 10 }] }));
    await inT((ctx) => orders().markReady(ctx, wo.id));
    for (const tool of (await inT((ctx) => orders().get(ctx, wo.id))).tools) {
      await inT((ctx) => app.get(ProcessStepsService).makeFromSheet(ctx, { jobSheetId: wo.jobSheetId, kind: tool.kind as never }));
      const stepId = (await inT((ctx) => orders().get(ctx, wo.id))).tools.find((x) => x.kind === tool.kind)?.stepId;
      const id = (await owner.query(`insert into tools (tenant_id, kind, code, name, artwork_number) values ($1, $2, $3, $3, 'AW-MR') returning id`, [t.tenantId, tool.kind, `T-${tool.kind}`])).rows[0].id as string;
      await owner.query(`update process_steps set tool_id = $1 where id = $2`, [id, stepId]);
      await owner.query(`update documents set status = 'done' where id = $1`, [stepId]);
    }
    const day = (await owner.query(`insert into shifts (tenant_id, plant_id, name, starts_at, ends_at) values ($1, $2, 'Day', '08:00', '23:00') returning id`, [t.tenantId, t.ahd])).rows[0].id as string;
    const machineOf: Record<string, string> = {};
    for (const [code, kind] of [['MR-C', 'sheeting'], ['MR-P', 'printing'], ['MR-U', drip.code], ['MR-D', 'die_cut'], ['MR-G', 'pasting']]) {
      machineOf[kind] = (await inT((ctx) => app.get(MachinesService).create(ctx, { code, name: `Machine ${code}`, plantId: t.ahd, operationKinds: [kind], speedPerHour: 10000, makeReadyMinutes: 15, ...(kind === 'printing' ? { maxColours: 4 } : {}) }))).id;
    }
    const ops = (await inT((ctx) => orders().get(ctx, wo.id))).operations;
    const skills = [...new Set([...ops.map((o) => o.operation), 'pasting'])].map((operation) => ({ operation }));
    const person = (code: string, name: string) => inT((ctx) => app.get(FloorPeopleService).create(ctx, admin, { code, name, plantId: t.ahd, workCentreIds: Object.values(machineOf), skills }));
    const ravi = await person('MR-1', 'Ravi');
    const mohan = await person('MR-2', 'Mohan');
    let when = addDays(localToday('Asia/Kolkata'), 1);
    for (const op of ops) {
      const offer = (await inT((ctx) => board().plan(ctx, wo.id))).operations.find((o) => o.seq === op.seq)!;
      const m = offer.machines.find((x) => x.id === machineOf[op.operation]);
      await inT((ctx) => board().place(ctx, wo.id, op.seq, m ? { mode: 'machine', machineId: m.id, date: when, shiftId: day } : { mode: 'manual', date: when, shiftId: day }));
      when = addDays(when, 1);
    }
    for (const op of ops) await inT((ctx) => board().releaseOperation(ctx, wo.id, op.seq));
    const slip = (await inT((ctx) => orders().requestIssue(ctx, wo.id, ops[0].seq))).operations[0].issueRequests[0];
    await inT((ctx) => app.get(MaterialIssueService).issue(ctx, slip.id));
    return { made, sheet, planned, wo, ops, ravi, mohan, admin, fg, drip, day, machineOf };
  };
  type Job = Awaited<ReturnType<typeof job>>;
  const start = (j: Job, seq: number) => inT((ctx) => floor().start(ctx, j.wo.id, seq, { operatorId: j.ravi.id }));
  const see = (j: Job, seq: number) => inT((ctx) => floor().console(ctx, j.wo.id, seq));
  /** Make Ready with these sheets, its checks, Production, stopped: at its count */
  const toCount = async (j: Job, seq: number, uses: { category: string; quantity: number; fromSeq?: number }[] = []) => {
    let c = await start(j, seq);
    if (c.flow?.phase === 'make_ready') {
      for (const u of uses) await inT((ctx) => flowSvc().use(ctx, j.wo.id, seq, u));
      if (c.flow.tools.length) await inT((ctx) => flowSvc().toolsOk(ctx, j.wo.id, seq));
      if (c.flow.firstSheet === 'waiting') await inT((ctx) => floor().inspect(ctx, j.wo.id, seq, { kind: 'first_sheet', inspectorId: j.mohan.id, points: c.qc.template!.points.map((p) => ({ parameter: p.parameter, value: 'Pass' })) }));
      await inT((ctx) => flowSvc().stopMakeReady(ctx, j.wo.id, seq));
      await inT((ctx) => flowSvc().startProduction(ctx, j.wo.id, seq));
    }
    c = await inT((ctx) => flowSvc().stopProduction(ctx, j.wo.id, seq));
    return c;
  };
  const count = (j: Job, seq: number, input: Record<string, unknown>) => inT((ctx) => flowSvc().count(ctx, j.wo.id, seq, input));

  test('the owner\'s example, sheet for sheet: 1,000 sheets, 3 sales orders, to 3,760 pieces, each order on by itself to its receipt; the time report', async () => {
    const j = await job();
    const [so1, so2, so3] = j.made;
    // One operation each up to Blanking; Packing one a sales order
    expect(j.ops.map((o) => [o.seq, o.operation, o.inQty, o.outQty, o.after])).toEqual([
      [1, 'sheeting', 1000, 1000, []], [2, 'printing', 1000, 1000, [1]], [3, j.drip.code, 1000, 1000, [2]], [4, 'die_cut', 1000, 1000, [3]], [5, 'blanking', 1000, 4000, [4]],
      [6, 'packing', 2000, 2000, [5]], [7, 'packing', 1000, 1000, [5]], [8, 'packing', 1000, 1000, [5]],
    ]);
    expect(j.ops.slice(5).map((o) => o.sobNumber)).toEqual([so1.sob.number, so2.sob.number, so3.sob.number]);
    const view = await inT((ctx) => orders().get(ctx, j.wo.id));
    expect(view.orders.map((o) => [o.sobNumber, o.ups, o.quantity])).toEqual([[so1.sob.number, 2, 1800], [so2.sob.number, 1, 900], [so3.sob.number, 1, 900]]);

    // Cutting: 1,000 → 1,000 good
    let c = await toCount(j, 1);
    expect([c.flow?.count.must, c.flow?.count.starts]).toEqual([1000, { good: 1000, sorting: 0, scrap: 0 }]);
    c = await count(j, 1, { good: 1000 });
    expect(c.run?.status).toBe('done');

    // Printing: nothing else is there, so its setup takes Good sheets; used, they are gone
    c = await start(j, 2);
    expect([c.flow?.phase, c.flow?.opening, c.flow?.takesFirst, c.flow?.tools.map((x) => x.kind)]).toEqual(['make_ready', { good: 1000, sorting: 0, scrap: 0, total: 1000 }, 'good', ['printing_plate']]);
    expect(await refusal(inT((ctx) => flowSvc().use(ctx, j.wo.id, 2, { category: 'scrap', quantity: 1, fromSeq: 1 })))).toMatch(/^Printing can't use reusable waste: its Make Ready is not ticked for it \(Master › Processes\)$/);
    c = await inT((ctx) => flowSvc().use(ctx, j.wo.id, 2, { quantity: 20 }));
    expect([c.flow?.left, c.flow?.wasted]).toEqual([{ good: 980, sorting: 0, scrap: 0, total: 980 }, 20]);
    // A wrong one taken off again
    c = await inT((ctx) => flowSvc().use(ctx, j.wo.id, 2, { category: 'good', quantity: 5 }));
    expect(c.flow?.left.total).toBe(975);
    c = await inT((ctx) => flowSvc().unuse(ctx, j.wo.id, 2, c.flow!.uses[1].id));
    expect(c.flow?.left.total).toBe(980);
    // Its plate first; Production only after the Make Ready
    expect(await refusal(inT((ctx) => flowSvc().stopMakeReady(ctx, j.wo.id, 2)))).toMatch(/^Printing: Check the .*plate.* first$/i);
    expect(await refusal(inT((ctx) => flowSvc().startProduction(ctx, j.wo.id, 2)))).toMatch(/^Printing is at "Make Ready"/);
    await inT((ctx) => flowSvc().toolsOk(ctx, j.wo.id, 2));
    c = await inT((ctx) => flowSvc().stopMakeReady(ctx, j.wo.id, 2));
    expect([c.flow?.phase, c.flow?.ticking]).toEqual(['ready', null]);
    await inT((ctx) => flowSvc().startProduction(ctx, j.wo.id, 2));
    // Paused and resumed; nothing is counted at a pause
    expect((await inT((ctx) => floor().pause(ctx, j.wo.id, 2, { reason: 'BREAK' }))).run?.status).toBe('paused');
    expect(await refusal(inT((ctx) => flowSvc().stopProduction(ctx, j.wo.id, 2)))).toBe('Printing is paused: resume it first');
    await inT((ctx) => floor().resume(ctx, j.wo.id, 2));
    await inT((ctx) => flowSvc().stopProduction(ctx, j.wo.id, 2));
    // It must make 980
    expect(await refusal(count(j, 2, { good: 900, sorting: 60, scrap: 10 }))).toBe('the count makes 970, it must make 980 sheets: 10 missing');
    expect(await refusal(count(j, 2, { good: 950, sorting: 60, scrap: 20 }))).toBe('the count makes 1030, it must make 980 sheets: 50 too many');
    // Pressed twice: counted once
    await count(j, 2, { good: 910, sorting: 70, scrap: 0, scanId: 'P1' });
    c = await count(j, 2, { good: 910, sorting: 70, scrap: 0, scanId: 'P1' });
    expect([c.entries.length, c.run?.status]).toEqual([1, 'done']);
    // Counted wrong: cancelled, counted again
    c = await inT((ctx) => floor().cancelEntry(ctx, j.wo.id, 2, 1, 'counted wrong'));
    expect([c.flow?.phase, c.run?.status]).toEqual(['count', 'running']);
    c = await count(j, 2, { good: 900, sorting: 80, scrap: 0, scanId: 'P2' });
    expect(c.run?.status).toBe('done');

    // UV Drip Off: 980 in, its setup 20 of the sorting: 960 on
    c = await start(j, 3);
    expect([c.flow?.opening, c.flow?.takesFirst]).toEqual([{ good: 900, sorting: 80, scrap: 0, total: 980 }, 'sorting']);
    expect(await refusal(inT((ctx) => flowSvc().use(ctx, j.wo.id, 3, { category: 'sorting', quantity: 81 })))).toBe('Only 80 Sorting sheets are there (81 given)');
    c = await inT((ctx) => flowSvc().use(ctx, j.wo.id, 3, { quantity: 20 }));
    expect([c.flow?.uses.map((u) => [u.category, u.quantity]), c.flow?.wasted, c.flow?.left]).toEqual([[['sorting', 20]], 20, { good: 900, sorting: 60, scrap: 0, total: 960 }]);
    await inT((ctx) => flowSvc().stopMakeReady(ctx, j.wo.id, 3));
    await inT((ctx) => flowSvc().startProduction(ctx, j.wo.id, 3));
    await inT((ctx) => flowSvc().stopProduction(ctx, j.wo.id, 3));
    c = await count(j, 3, { good: 900, sorting: 60, scrap: 0 });
    expect([c.run?.status, c.entries[0].good, c.entries[0].waste]).toEqual(['done', 900, 20]);

    // Die-cut: 960 in, 20 sorting for its setup, 940 on
    c = await toCount(j, 4, [{ category: 'sorting', quantity: 20 }]);
    expect(c.flow?.count.must).toBe(940);
    await count(j, 4, { good: 900, sorting: 40 });

    // Blanking: no Make Ready; 940 sheets at 4 UPS part into each order's own pieces
    c = await start(j, 5);
    expect([c.flow?.phase, c.flow?.opening.total]).toEqual(['production', 940]);
    c = await inT((ctx) => flowSvc().stopProduction(ctx, j.wo.id, 5));
    expect(c.flow?.count.orders?.map((o) => [o.sobNumber, o.ups, o.must, o.good, o.sorting])).toEqual([[so1.sob.number, 2, 1880, 1800, 80], [so2.sob.number, 1, 940, 900, 40], [so3.sob.number, 1, 940, 900, 40]]);
    expect(c.flow?.count.must).toBe(3760);
    const parts = c.flow!.count.orders!;
    expect(await refusal(count(j, 5, { orders: [{ orderId: parts[0].orderId, good: 1800, sorting: 70 }] }))).toBe(`${so1.sob.number}: the count makes 1870, it must make 1880 pcs: 10 missing`);
    // Every sales order is counted: one left out is refused, never filled in by itself
    expect(await refusal(count(j, 5, { orders: parts.slice(0, 2).map((o) => ({ orderId: o.orderId, good: o.good, sorting: o.sorting })) }))).toMatch(/its pieces are not counted yet$/);
    c = await count(j, 5, { orders: parts.map((o) => ({ orderId: o.orderId, good: o.good, sorting: o.sorting })) });
    expect([c.run?.status, c.entries.reduce((s, e) => s + e.good, 0)]).toEqual(['done', 3600]);

    // Each order's Sorting pieces checked by itself; SO-001 goes on while the others wait
    const [p1, p2, p3] = parts;
    expect(await refusal(inT((ctx) => flowSvc().sorted(ctx, j.wo.id, 5, { orderId: p1.orderId, good: 81 })))).toBe('Only 80 Sorting pieces are there (81 given)');
    expect(await refusal(inT((ctx) => flowSvc().sorted(ctx, j.wo.id, 5, { orderId: p1.orderId, good: 70 })))).toMatch(/^Why are 10 bad\?/);
    await inT((ctx) => flowSvc().sorted(ctx, j.wo.id, 5, { orderId: p1.orderId, good: 70, reason: 'CUTTING' }));
    expect((await see(j, 6)).inputLeft).toBe(1870);
    c = await toCount(j, 6);
    c = await count(j, 6, { good: 1860, waste: 10 });
    expect(c.run?.status).toBe('done');
    const done = () => inT((ctx) => app.get(CompletionService).view(ctx, j.wo.id));
    expect((await done()).orders?.map((o) => [o.sobNumber, o.available, o.short, o.waitingSorting])).toEqual([[so1.sob.number, 1860, 1800, 0], [so2.sob.number, 0, 900, 40], [so3.sob.number, 0, 900, 40]]);
    // SO-001 is received (and may be dispatched) before the others are packed
    await inT((ctx) => app.get(CompletionService).receive(ctx, j.wo.id, { orders: [{ orderId: p1.orderId, quantity: 1860 }] }));
    let v = await done();
    expect(v.receipts[0].lines.map((l) => [l.orderId, l.quantity])).toEqual([[p1.orderId, 1860]]);
    for (const [seq, p] of [[7, p2], [8, p3]] as const) {
      await inT((ctx) => flowSvc().sorted(ctx, j.wo.id, 5, { orderId: p.orderId, good: 40 }));
      await toCount(j, seq);
      await count(j, seq, { good: 940 });
    }
    await inT((ctx) => app.get(CompletionService).receive(ctx, j.wo.id, {}));
    v = await done();
    expect(v.orders?.map((o) => [o.received, o.available, o.short])).toEqual([[1860, 0, 0], [940, 0, 0], [940, 0, 0]]);
    expect(v.reconciliation.map((r) => r.difference)).toEqual(v.reconciliation.map(() => 0));

    // The report: every process with its Make Ready and Production, setup sheets, what came out
    const report = await inT((ctx) => app.get(FloorReportService).job(ctx, j.wo.id));
    expect(report.rows.map((r) => [r.seq, r.setup, r.good, r.sorting, r.scrap, r.waste])).toEqual([
      // Blanking: of its 160 sorting, 10 were found bad when checked: waste
      [1, 0, 1000, 0, 0, 0], [2, 20, 900, 80, 0, 20], [3, 20, 900, 60, 0, 20], [4, 20, 900, 40, 0, 20], [5, 0, 3600, 150, 0, 10], [6, 0, 1860, 0, 0, 10], [7, 0, 940, 0, 0, 0], [8, 0, 940, 0, 0, 0],
    ]);
    expect([report.rows[1].setupKept, report.pauses.map((p) => p.times)]).toEqual([0, [1]]);
    for (const by of ['process', 'machine', 'operator']) {
      const all = await inT((ctx) => app.get(FloorReportService).compare(ctx, { by }));
      expect([all.by, all.runs, all.rows.reduce((s, r) => s + r.setup, 0)]).toEqual([by, 8, 60]);
    }
    // Machine efficiency (owner 2027-01-01): each machine's time is accounted for, every share between 0 and 100 but the speed's
    const eff = (await inT((ctx) => app.get(FloorReportService).machines(ctx, {}))).rows;
    expect(eff.length).toBeGreaterThan(0);
    for (const m of eff) {
      expect(m.makeReady + m.production + m.stood).toBe(m.planned);
      for (const share of [m.availability, m.quality]) expect(share === null || (share >= 0 && share <= 100)).toBe(true);
    }
    expect((await http().get('/compat/admin/work-order/machine-efficiency').set(as('admin'))).status).toBe(200);
    expect(await refusal(inT((ctx) => app.get(FloorReportService).machines(ctx, { from: '2027-02-01', to: '2027-01-01' })))).toBe('The first day is after the last');
  });

  test('the operator\'s phone, one step at a time; a first sheet not OK holds it; QC checks the count before the next step', async () => {
    const j = await job();
    await inT((ctx) => app.get(QcCheckListService).create(ctx, { name: 'Print check', stage: 'in_process', operation: 'printing', parameters: [{ parameter: 'Colour', expected: 'Pass' }] }));
    await inT((ctx) => app.get(OperationTypesService).setNeeds(ctx, 'printing', { inProcessCheck: true }));
    await toCount(j, 1);
    await count(j, 1, { good: 1000 });
    await inT((ctx) => phone().send(ctx, j.wo.id, 2, { personId: j.ravi.id }, 'off'));
    const url = `/api/public${(await inT((ctx) => (phone() as unknown as { linkOf: (c: Ctx, id: string) => Promise<{ path: string }> }).linkOf(ctx, j.ravi.id))).path}`;
    const act = async (action: string, body: Record<string, unknown> = {}) => { const r = await http().post(`${url}/${action}`).send({ job: `${j.wo.id}.2`, ...body }); return r.status === 200 ? r.body.data.jobs[0] : r.body.errorCode ?? r.body.message; };
    let p = (await http().get(url)).body.data.jobs[0];
    expect([p.state, p.orders.length]).toEqual(['ready', 3]);
    p = await act('start');
    expect([p.state, p.flow.opening.total]).toEqual(['make_ready', 1000]);
    const used = { uses: [{ category: 'good', quantity: 20 }] };
    expect(typeof await act('make-ready-stop', used)).toBe('string');
    p = await act('tools-ok');
    const jpg = `data:image/jpeg;base64,${Buffer.from([0xff, 0xd8, 0xff, 0xd9]).toString('base64')}`;
    p = await act('first-sheet', { points: [{ parameter: 'Colour', value: 'Fail' }], reason: 'COLOUR', photo: jpg });
    expect(p.state).toBe('rejected');
    expect(await act('make-ready-stop')).toBe('rejected');
    await inT(async (ctx) => phone().answer(ctx, j.wo.id, 2, (await phone().panel(ctx, j.wo.id, 2)).reports[0].id, 'recheck'));
    p = await act('first-sheet', { points: [{ parameter: 'Colour', value: 'Pass' }] });
    expect([p.state, p.flow.uses]).toEqual(['make_ready', []]);
    // The sheets it used are given as it stops
    p = await act('make-ready-stop', used);
    expect([p.state, p.flow.left]).toEqual(['make_ready_done', { good: 980, sorting: 0, scrap: 0, total: 980 }]);
    // One of its orders on hold (owner 2027-01-02): no Production until it is resumed; while it runs, Stopped pauses it
    const sales = () => app.get(OrdersService);
    const oneOrder = (await see(j, 2)).wo.orders[0].orderId;
    await inT((ctx) => sales().hold(ctx, oneOrder, 'Customer asks to wait'));
    expect(await act('production-start')).toBe('hold');
    expect(await refusal(inT((ctx) => flowSvc().startProduction(ctx, j.wo.id, 2)))).toMatch(/is on hold since/);
    await inT((ctx) => sales().resume(ctx, oneOrder, null));
    p = await act('production-start');
    expect([p.state, p.hold]).toEqual(['production', null]);
    await inT((ctx) => sales().hold(ctx, oneOrder, 'Customer asks to wait'));
    expect((await http().get(url)).body.data.jobs[0].hold).toEqual({ needsStop: true });
    p = await act('hold-stopped');
    expect([p.state, p.hold, p.pause]).toEqual(['paused', { needsStop: false }, { code: 'ORDER_HOLD', label: 'Order on hold' }]);
    expect(await act('resume')).toBe('hold');
    expect((await see(j, 2)).hold?.stopped?.by).toBe(j.ravi.name);
    await inT((ctx) => sales().resume(ctx, oneOrder, null));
    p = await act('resume');
    expect([p.state, p.hold]).toEqual(['production', null]);
    p = await act('pause', { reason: 'BREAK' });
    expect(p.state).toBe('paused');
    p = await act('resume');
    expect(p.state).toBe('production');
    p = await act('production-stop');
    expect(p.state).toBe('count_out');
    expect(typeof await act('output', { good: 900, sorting: 60, scrap: 0, scanId: 'A' })).toBe('string');
    await act('output', { good: 900, sorting: 60, scrap: 20, scanId: 'B' });
    let c = await see(j, 2);
    expect([c.flow?.phase, c.op.state, c.entries.map((e) => e.good)]).toEqual(['counted', 'With QC', [900]]);
    // Only what QC accepted goes on; its Sorting is checked with it, its scrap stays with Printing
    expect((await see(j, 3)).canStart).toBe(false);
    await inT((ctx) => floor().inspect(ctx, j.wo.id, 2, { kind: 'lot', entryNo: 1, inspectorId: j.mohan.id, points: [{ parameter: 'Colour', value: 'Pass' }], accepted: 900 }));
    c = await see(j, 2);
    expect(c.run?.status).toBe('done');
    c = await see(j, 3);
    expect([c.canStart, c.flow?.opening]).toEqual([true, { good: 900, sorting: 60, scrap: 0, total: 960 }]);
    expect(c.flow?.scraps.map(({ seq, label, made, there, woId }) => ({ seq, label, made, there, woId }))).toEqual([{ seq: 1, label: 'Sheeting', made: 0, there: 0, woId: null }, { seq: 2, label: 'Printing', made: 20, there: 20, woId: null }]);
  });

  test('the owner\'s flow of 2026-12-31, sheet for sheet: scrap stays with its process and never runs in Production; QC checks good and sorting, its rejects scrap at once; only Die-cut and Pasting set up with scrap', async () => {
    const j = await job();
    // Each order's last step pastes instead of packing
    await owner.query(`update work_order_operations set operation = 'pasting' where wo_id = $1 and operation = 'packing'`, [j.wo.id]);
    for (const operation of ['printing', j.drip.code, 'die_cut', 'pasting']) {
      await inT((ctx) => app.get(QcCheckListService).create(ctx, { name: `Check ${operation}`, stage: 'in_process', operation, parameters: [{ parameter: 'As asked', expected: 'Pass' }] }));
      await inT((ctx) => app.get(OperationTypesService).setNeeds(ctx, operation, { inProcessCheck: true, firstPieceCheck: operation === 'pasting' }));
    }
    const qc = (seq: number, more: Record<string, unknown>) => inT((ctx) => floor().inspect(ctx, j.wo.id, seq, { kind: 'lot', entryNo: 1, inspectorId: j.mohan.id, points: [{ parameter: 'As asked', value: 'Pass' }], ...more }));
    const sheetOk = (seq: number) => inT((ctx) => floor().inspect(ctx, j.wo.id, seq, { kind: 'first_sheet', inspectorId: j.mohan.id, points: [{ parameter: 'As asked', value: 'Pass' }] }));
    /** Stopped with the sheets its Make Ready used, given at the stop */
    const run = async (seq: number, uses: Record<string, unknown>[]) => {
      const s = await start(j, seq);
      if (s.flow?.tools.length) await inT((ctx) => flowSvc().toolsOk(ctx, j.wo.id, seq));
      if (s.flow?.firstSheet === 'waiting') await sheetOk(seq);
      const left = (await inT((ctx) => flowSvc().stopMakeReady(ctx, j.wo.id, seq, { uses }))).flow?.left;
      await inT((ctx) => flowSvc().startProduction(ctx, j.wo.id, seq));
      await inT((ctx) => flowSvc().stopProduction(ctx, j.wo.id, seq));
      return left;
    };
    await toCount(j, 1);
    await count(j, 1, { good: 1000 });

    // Printing: 20 good for its setup, 980 run: 950 / 20 / 10; QC rejects 10 good and 10 sorting: 940 / 10, scrap 30
    expect(await run(2, [{ category: 'good', quantity: 20 }])).toEqual({ good: 980, sorting: 0, scrap: 0, total: 980 });
    let c = await count(j, 2, { good: 950, sorting: 20, scrap: 10 });
    expect([c.op.state, c.qc.lots[0].pending, c.qc.lots[0].sortingPending, c.qc.rejectsToScrap]).toEqual(['With QC', 950, 20, true]);
    expect((await see(j, 3)).inputLeft).toBe(0);
    expect(await refusal(qc(2, { accepted: 940, rejected: 10, sortingRejected: 21, cause: 'MACHINE' }))).toBe('Only 20 Sorting are waiting for this check (21 given)');
    expect(await refusal(qc(2, { accepted: 940, rejected: 10, sortingRejected: 1.5, cause: 'MACHINE' }))).toMatch(/whole number/);
    expect(await refusal(qc(2, { accepted: 940, rejected: 10, sortingRejected: 10 }))).toMatch(/^Whose are the rejected sheets\?/);
    c = await qc(2, { accepted: 940, rejected: 10, sortingRejected: 10, cause: 'MACHINE' });
    expect([c.run?.status, c.qc.totals.rejected, c.qc.totals.scrapped, c.qc.lots[0].word, c.qc.decideWhy]).toEqual(['done', 0, 10, '940 accepted, 10 scrapped, 10 sorting, 10 of the sorting scrapped', 'Nothing rejected waits for a decision']);

    // UV Drip Off: 940 / 10, scrap 30 shown, not used; 5 sorting for its setup, 945 run: 920 / 20 / 5; QC takes all
    c = await start(j, 3);
    expect([c.flow?.opening, c.flow?.scraps.map((s) => [s.seq, s.there]), c.flow?.canScrap]).toEqual([{ good: 940, sorting: 10, scrap: 0, total: 950 }, [[1, 0], [2, 30]], false]);
    if (c.flow?.firstSheet === 'waiting') await sheetOk(3);
    expect(await refusal(inT((ctx) => flowSvc().stopMakeReady(ctx, j.wo.id, 3, { uses: [{ category: 'scrap', quantity: 5, fromSeq: 2 }] })))).toMatch(/can't use reusable waste/);
    c = await inT((ctx) => flowSvc().stopMakeReady(ctx, j.wo.id, 3, { uses: [{ category: 'sorting', quantity: 5 }] }));
    expect(c.flow?.left).toEqual({ good: 940, sorting: 5, scrap: 0, total: 945 });
    await inT((ctx) => flowSvc().startProduction(ctx, j.wo.id, 3));
    await inT((ctx) => flowSvc().stopProduction(ctx, j.wo.id, 3));
    await count(j, 3, { good: 920, sorting: 20, scrap: 5 });
    await qc(3, { accepted: 920 });

    // Die-cut: 920 / 20, scrap of Cutting 0, Printing 30, UV 5; its setup takes the 5 of UV: all 940 run
    c = await start(j, 4);
    expect([c.flow?.opening, c.flow?.scraps.map((s) => [s.seq, s.there]), c.flow?.canScrap, c.flow?.takesFirst, c.flow?.scrapFirst]).toEqual([{ good: 920, sorting: 20, scrap: 0, total: 940 }, [[1, 0], [2, 30], [3, 5]], true, 'scrap', 2]);
    if (c.flow?.tools.length) await inT((ctx) => flowSvc().toolsOk(ctx, j.wo.id, 4));
    if (c.flow?.firstSheet === 'waiting') await sheetOk(4);
    const stop = (uses: Record<string, unknown>[]) => inT((ctx) => flowSvc().stopMakeReady(ctx, j.wo.id, 4, { uses }));
    expect(await refusal(stop([{ category: 'scrap', quantity: 6, fromSeq: 3 }]))).toMatch(/^Only 5 UV Drip Off reusable sheets are there \(6 given\)/);
    expect(await refusal(stop([{ category: 'scrap', quantity: 3, fromSeq: 3 }, { category: 'scrap', quantity: 3, fromSeq: 3 }]))).toMatch(/^Only 2 UV Drip Off reusable/);
    expect(await refusal(stop([{ category: 'scrap', quantity: 1 }]))).toBe('Which process\'s reusable waste?');
    expect(await refusal(stop([{ category: 'scrap', quantity: 1, fromSeq: 5 }]))).toBe('Which process\'s reusable waste?');
    expect(await refusal(stop([{ category: 'scrap', quantity: -1, fromSeq: 3 }]))).toMatch(/whole number/);
    expect(await refusal(stop([{ quantity: 4 }]))).toBe('Which sheets: Good, Sorting or Reusable waste?');
    // Refused, nothing of it stays
    expect((await see(j, 4)).flow?.uses).toEqual([]);
    c = await stop([{ category: 'scrap', quantity: 5, fromSeq: 3 }]);
    expect([c.flow?.left, c.flow?.wasted, c.flow?.usedTotal, c.flow?.scraps.map((s) => s.there)]).toEqual([{ good: 920, sorting: 20, scrap: 0, total: 940 }, 0, 5, [0, 30, 0]]);
    await inT((ctx) => flowSvc().startProduction(ctx, j.wo.id, 4));
    await inT((ctx) => flowSvc().stopProduction(ctx, j.wo.id, 4));
    await count(j, 4, { good: 900, sorting: 30, scrap: 10 });
    await qc(4, { accepted: 900 });

    // Blanking: 930 sheets; SO-001 (2 UPS) has 20 waste and 10 of its sorting bad: scrap pieces for its own Pasting only
    c = await toCount(j, 5);
    expect(c.flow?.opening.total).toBe(930);
    const parts = c.flow!.count.orders!;
    await count(j, 5, { orders: parts.map((o, i) => (i ? { orderId: o.orderId, good: o.good, sorting: o.sorting } : { orderId: o.orderId, good: o.good - 20, sorting: o.sorting, waste: 20 })) });
    for (const o of parts) await inT((ctx) => flowSvc().sorted(ctx, j.wo.id, 5, { orderId: o.orderId, good: o.sorting - (o === parts[0] ? 10 : 0), reason: 'CUTTING' }));
    const pasting = j.ops.slice(5);
    c = await start(j, pasting[0].seq);
    await sheetOk(pasting[0].seq);
    expect([c.flow?.unit, c.flow?.scraps.map((s) => [s.seq, s.there]), c.flow?.canScrap]).toEqual(['pcs', [[5, 30]], true]);
    const all = c.flow!.opening.total;
    c = await inT((ctx) => flowSvc().stopMakeReady(ctx, j.wo.id, pasting[0].seq, { uses: [{ category: 'scrap', quantity: 25, fromSeq: 5 }] }));
    expect([c.flow?.left.total, c.flow?.scraps[0].there]).toEqual([all, 5]);
    expect((await see(j, pasting[1].seq)).flow?.scraps.map(({ seq, label, made, there }) => ({ seq, label, made, there }))).toEqual([{ seq: 5, label: 'Blanking', made: 0, there: 0 }]);

    // The report after QC; every sheet of the 1,000 accounted for: 930 on, 30 + 0 + 10 scrap left, 20 + 5 + 5 set up with
    const report = await inT((ctx) => app.get(FloorReportService).job(ctx, j.wo.id));
    expect(report.rows.slice(0, 4).map((r) => [r.seq, r.setup, r.good, r.sorting, r.scrap])).toEqual([[1, 0, 1000, 0, 0], [2, 20, 940, 10, 30], [3, 5, 920, 20, 5], [4, 5, 900, 30, 10]]);
    // Blanking: 20 waste and the 10 of its sorting found bad, in the report and in what the scrap yard is told
    const blank = report.rows.find((r) => r.seq === 5)!;
    expect([blank.waste, blank.good + blank.sorting + blank.waste]).toEqual([30, parts.reduce((t, o) => t + o.good + o.sorting, 0)]);
    expect((await inT((ctx) => app.get(ScrapService).estimate(ctx, j.wo.id))).lines.find((l) => l.seq === 5)?.waste).toBe(30);
    // A count changed after a later setup started stays
    expect(await refusal(inT((ctx) => floor().cancelEntry(ctx, j.wo.id, 2, 1, 'counted wrong')))).toMatch(/started already: the count stays/);
  });

  test('reusable waste and final scrap (owner 2027-01-01): the count and QC say which; only reusable waste sets up a machine, of a process ticked in the Process Master; another job on the same sheet is offered it; moved to final scrap with why; the scrap yard takes only final scrap', async () => {
    const reusable = () => app.get(ReusableWasteService);
    const j = await job();
    for (const operation of ['printing', j.drip.code]) {
      await inT((ctx) => app.get(QcCheckListService).create(ctx, { name: `Check ${operation}`, stage: 'in_process', operation, parameters: [{ parameter: 'As asked', expected: 'Pass' }] }));
      await inT((ctx) => app.get(OperationTypesService).setNeeds(ctx, operation, { inProcessCheck: true }));
    }
    const qc = (seq: number, more: Record<string, unknown>) => inT((ctx) => floor().inspect(ctx, j.wo.id, seq, { kind: 'lot', entryNo: 1, inspectorId: j.mohan.id, points: [{ parameter: 'As asked', value: 'Pass' }], ...more }));
    await toCount(j, 1);
    await count(j, 1, { good: 1000 });

    // What the stock ledger has of it: where, how many, worth nothing
    const ledger = async () => (await owner.query(`select l.kind, b.batch, b.quantity::int as q, b.value::float as v from stock_balances b join items i on i.id = b.item_id and i.system_key = 'reusable_sheets' join storage_locations l on l.id = b.storage_location_id where b.quantity <> 0 and i.tenant_id = $1`, [t.tenantId])).rows.map((r) => [r.kind, r.batch, r.q, r.v]);

    // Printing: 20 good for its setup, 980 run: 950 good, 20 sorting, 7 reusable waste, 3 final scrap
    await toCount(j, 2, [{ category: 'good', quantity: 20 }]);
    expect(await refusal(count(j, 2, { good: 950, sorting: 20, reusable: 7, finalScrap: 4 }))).toMatch(/the count makes 981, it must make 980/);
    expect(await refusal(count(j, 2, { good: 950, sorting: 20, reusable: 7, finalScrap: 3, scrapReason: 'NO_SUCH' }))).toMatch(/Final scrap: its reason is not one of Master › Reasons › Waste/);
    expect(await refusal(count(j, 2, { good: 950, sorting: 20, reusable: 7, finalScrap: -3 }))).toMatch(/whole number/);
    let c = await count(j, 2, { good: 950, sorting: 20, reusable: 7, finalScrap: 3 });
    expect(c.entries.filter((e) => !e.cancelledAt).map((e) => [e.good, e.sorting, e.scrap, e.scrapFinal])).toEqual([[950, 20, 10, 3]]);
    // QC rejects 10 good (4 of them final scrap) and 10 of the sorting (5 final scrap): reusable 7 + 6 + 5 = 18
    expect(await refusal(qc(2, { accepted: 940, rejected: 10, scrapFinal: 11, sortingRejected: 10, cause: 'MACHINE' }))).toMatch(/The final scrap is a whole number from 0 to 10/);
    expect(await refusal(qc(2, { accepted: 940, rejected: 10, sortingRejected: 10, sortingFinal: 11, cause: 'MACHINE' }))).toMatch(/from 0 to 10/);
    await qc(2, { accepted: 940, rejected: 10, scrapFinal: 4, sortingRejected: 10, sortingFinal: 5, cause: 'MACHINE' });

    expect(await ledger()).toEqual([['wip', `${j.wo.number}/2`, 18, 0]]);

    // UV Drip Off is not ticked: it sees Printing's 18 and can't take them; ticked in the Process Master, it can
    c = await start(j, 3);
    expect([c.flow?.scraps.map((x) => [x.seq, x.made, x.there, x.woId]), c.flow?.canScrap]).toEqual([[[1, 0, 0, null], [2, 18, 18, null]], false]);
    await inT((ctx) => app.get(OperationTypesService).setMakeReadyReusable(ctx, j.drip.code, true));
    expect((await see(j, 3)).flow?.canScrap).toBe(true);
    if (c.flow?.firstSheet === 'waiting') await inT((ctx) => floor().inspect(ctx, j.wo.id, 3, { kind: 'first_sheet', inspectorId: j.mohan.id, points: [{ parameter: 'As asked', value: 'Pass' }] }));
    expect(await refusal(inT((ctx) => flowSvc().stopMakeReady(ctx, j.wo.id, 3, { uses: [{ category: 'scrap', quantity: 19, fromSeq: 2 }] })))).toMatch(/^Only 18 Printing reusable sheets are there \(19 given\)/);
    c = await inT((ctx) => flowSvc().stopMakeReady(ctx, j.wo.id, 3, { uses: [{ category: 'scrap', quantity: 8, fromSeq: 2 }] }));
    expect([c.flow?.left, c.flow?.scraps.map((x) => x.there)]).toEqual([{ good: 940, sorting: 10, scrap: 0, total: 950 }, [0, 10]]);

    // The Reusable Waste page: Printing's lot, 18 made, 8 used, 10 there
    const list = await inT((ctx) => reusable().list(ctx, null));
    expect(list.rows.map((r) => [r.woNumber, r.seq, r.process, r.unit, r.made, r.used, r.there])).toEqual([[j.wo.number, 2, 'Printing', 'sheets', 18, 8, 10]]);
    expect(list.totals.there).toBe(10);
    const lot = list.rows[0];

    // Another job on the same sheet and board is offered it; not when the setting is off, not pieces
    const view = await inT((ctx) => orders().get(ctx, j.wo.id));
    const other = { id: randomUUID(), plantId: view.plantId, jobSheetId: view.jobSheetId, jobPlanId: view.jobPlanId };
    expect([lot.sizeKey, lot.gsm].every((x) => x !== null)).toBe(true);
    expect((await inT((ctx) => reusable().offered(ctx, other, 'sheets'))).map((b) => [b.woNumber, b.seq, b.there])).toEqual([[j.wo.number, 2, 10]]);
    expect(await inT((ctx) => reusable().offered(ctx, other, 'pcs'))).toEqual([]);
    expect(await inT((ctx) => reusable().offered(ctx, { ...other, id: j.wo.id }, 'sheets'))).toEqual([]);
    // Only of processes up to the one it sets up: Printing's goes to Printing and after, never to Sheeting before it
    const at = (seq: number) => inT(async (ctx) => (await reusable().offered(ctx, other, 'sheets', { seq, operation: view.operations.find((o) => o.seq === seq)!.operation, route: view.operations })).map((b) => b.seq));
    expect([await at(1), await at(2), await at(3)]).toEqual([[], [2], [2]]);
    // A route without Printing: by the route of the job it is of
    const without = (operation: string) => inT(async (ctx) => (await reusable().offered(ctx, other, 'sheets', { seq: 9, operation, route: [{ seq: 9, operation }] })).map((b) => b.seq));
    expect([await without(j.drip.code), await without(view.operations[0].operation), await without('no_such')]).toEqual([[2], [], []]);
    // Whose (0372): the process says its own job's, the same product's or any on the sheet and board; a die starts as the same product
    const starts = (await owner.query(`select code, reusable_scope as scope from operation_types where tenant_id = $1 and is_builtin and reusable_scope <> 'any' order by code`, [t.tenantId])).rows;
    expect(starts.map((r) => `${r.code} ${r.scope}`)).toEqual(['die_cut product', 'die_cut_emboss product', 'emboss product', 'foil product']);
    const o2 = await order({ productId: t.product2 });
    const sheet2 = await plan([{ artworkId: o2.aw, ups: 2, productionQty: 10000 }]);
    const by = (jobSheetId: string) => inT(async (ctx) => (await reusable().offered(ctx, { ...other, jobSheetId }, 'sheets', { seq: 3, operation: j.drip.code, route: view.operations })).map((b) => b.seq));
    const scope = (value: string) => inT((ctx) => app.get(OperationTypesService).setReusableScope(ctx, j.drip.code, value));
    const both = async () => [await by(view.jobSheetId), await by(sheet2.id)];
    expect(await both()).toEqual([[2], [2]]);
    await scope('product');
    expect(await both()).toEqual([[2], []]);
    await scope('job');
    expect(await both()).toEqual([[], []]);
    expect(await refusal(scope('every'))).toMatch(/^Whose reusable waste/);
    await scope('any');
    // A customer that allows none between jobs: neither its waste to another's job, nor another's to its own
    const other2 = await inT((ctx) => app.get(ClientsService).create(ctx, { name: 'Zydus Ltd', gstRegistrationType: 'unregistered', addresses: [{ kind: 'office', address: '1 Ring Road', state: 'Gujarat', city: 'Ahmedabad', district: 'Ahmedabad', pincode: '380001' }], wasteOwnJobOnly: true }));
    expect(other2.wasteOwnJobOnly).toBe(true);
    await owner.query('update orders_received set client_id = $2 where id = $1', [o2.order.id, other2.id]);
    expect(await both()).toEqual([[2], []]);
    const ownOnly = (id: string, wasteOwnJobOnly: boolean) => inT((ctx) => app.get(ClientsService).update(ctx, id, { wasteOwnJobOnly }));
    await ownOnly(other2.id, false);
    await ownOnly(t.client, true);
    expect(await both()).toEqual([[], []]);
    await ownOnly(t.client, false);
    expect(await both()).toEqual([[2], [2]]);
    await inT((ctx) => app.get(SettingsService).set(ctx, REUSABLE_ACROSS_JOBS, false));
    expect(await inT((ctx) => reusable().offered(ctx, other, 'sheets'))).toEqual([]);
    await inT((ctx) => app.get(SettingsService).set(ctx, REUSABLE_ACROSS_JOBS, true));

    // Moved to final scrap: never more than is there, with a reason of the master
    const move = (more: Record<string, unknown>) => inT((ctx) => reusable().moveToScrap(ctx, { lotId: lot.lotId, ...more }));
    expect(await refusal(move({ quantity: 11, reason: 'PROCESS' }))).toBe('Only 10 sheets are there (11 given)');
    expect(await refusal(move({ quantity: 4 }))).toMatch(/^Why is it final scrap\?/);
    expect(await refusal(move({ quantity: 0, reason: 'PROCESS' }))).toMatch(/whole number above 0/);
    await move({ quantity: 4, reason: 'PROCESS' });
    expect((await inT((ctx) => reusable().list(ctx, null))).rows.map((r) => [r.scrapped, r.there])).toEqual([[4, 6]]);
    expect(await ledger()).toEqual([['wip', `${j.wo.number}/2`, 6, 0]]);
    expect((await see(j, 3)).flow?.scraps.map((x) => x.there)).toEqual([0, 6]);

    // The scrap yard's estimate: Printing made 30 scrap sheets, 6 are still reusable waste and stay out of it
    const est = await inT((ctx) => app.get(ScrapService).estimate(ctx, j.wo.id));
    expect(est.lines.filter((l) => l.seq === 2).map((l) => [l.scrap, l.reusable])).toEqual([[24, 6]]);

    // The count can't be taken back: its reusable waste is used already
    expect(await refusal(inT((ctx) => floor().cancelEntry(ctx, j.wo.id, 2, 1, 'counted wrong')))).toMatch(/started already|already used/);
  });

  test('reusable waste goes out with a job work order (owner 2027-01-01): chosen on the draft and held from then, unused sheets back on the receipt, a cancelled receipt or order undoes it, the rest is used once it closes; the report says what was saved', async () => {
    const jw = () => app.get(JobWorkService);
    // The stock ledger says the same each time: at the job worker, and in our work in process
    const lots = async () => {
      const rows = (await inT((ctx) => app.get(ReusableWasteService).list(ctx, null))).rows.map((r) => [r.seq, r.made, r.used, r.atJobWork, r.there]);
      const at = (await owner.query(`select coalesce(sum(b.quantity) filter (where l.kind = 'vendor'), 0)::int as out, coalesce(sum(b.quantity) filter (where l.kind = 'wip'), 0)::int as here from stock_balances b
        join items i on i.id = b.item_id and i.system_key = 'reusable_sheets' join storage_locations l on l.id = b.storage_location_id where i.tenant_id = $1`, [t.tenantId])).rows[0];
      expect([at.out, at.here], 'the stock ledger').toEqual([rows[0][3], rows[0][4]]);
      return rows;
    };
    const j = await job();
    const sup = (await owner.query(`insert into suppliers (tenant_id, code, name, roles) values ($1, 'JWREU', 'Reuse Job Works', '{job_work}') returning id`, [t.tenantId])).rows[0].id as string;
    const w = await inT((ctx) => app.get(MachinesService).create(ctx, { code: 'REU-JW', name: 'Reuse Job Works', plantId: t.ahd, operationKinds: [j.drip.code], supplierId: sup }));
    for (const seq of [8, 7, 6, 5, 4, 3]) await inT((ctx) => board().unreleaseOperation(ctx, j.wo.id, seq, 'Coating goes out'));
    for (const seq of [8, 7, 6, 5, 4, 3]) await inT((ctx) => board().takeOff(ctx, j.wo.id, seq));
    const when = addDays(localToday('Asia/Kolkata'), 3);
    await inT((ctx) => board().place(ctx, j.wo.id, 3, { mode: 'outside', machineId: w.id, sendDate: when, returnDate: addDays(when, 1) }));
    await inT((ctx) => app.get(QcCheckListService).create(ctx, { name: 'UV receipt', stage: 'in_process', operation: j.drip.code, parameters: [{ parameter: 'As asked', expected: 'Pass' }] }));
    await inT((ctx) => board().releaseOperation(ctx, j.wo.id, 3));
    await toCount(j, 1);
    await count(j, 1, { good: 1000 });
    await toCount(j, 2);
    await count(j, 2, { good: 960, sorting: 0, reusable: 30, finalScrap: 10 });

    // Not ticked in the Process Master: nothing is offered. Ticked: Printing's 30
    const first = await inT((ctx) => jw().create(ctx, { woId: j.wo.id, seq: 3, quantity: 960 }));
    expect(first.goesWith.reusable).toEqual([]);
    await inT((ctx) => app.get(OperationTypesService).setMakeReadyReusable(ctx, j.drip.code, true));
    const choose = (id: string, quantity: unknown) => inT((ctx) => jw().setGoesWith(ctx, id, { reusable: [{ woId: j.wo.id, seq: 2, quantity }] }));
    expect(await refusal(choose(first.id, 31))).toMatch(/^Only 30 sheets of Printing reusable waste are there \(31 given\)/);
    expect(await refusal(choose(first.id, 1.5))).toMatch(/whole number/);
    expect(await refusal(inT((ctx) => jw().setGoesWith(ctx, first.id, { reusable: [{ woId: j.wo.id, seq: 1, quantity: 1 }] })))).toMatch(/not there for this operation/);
    // Held from the draft on; chosen again replaces it; the draft cancelled lets it go
    await choose(first.id, 12);
    expect((await choose(first.id, 20)).goesWith.reusable).toMatchObject([{ seq: 2, own: true, there: 30, quantity: 20 }]);
    expect(await lots()).toEqual([[2, 30, 0, 20, 10]]);
    await inT((ctx) => jw().cancel(ctx, first.id, 'made twice by mistake'));
    expect(await lots()).toEqual([[2, 30, 0, 0, 30]]);

    const order = await inT((ctx) => jw().create(ctx, { woId: j.wo.id, seq: 3, quantity: 960 }));
    await choose(order.id, 20);
    expect((await inT((ctx) => jw().send(ctx, order.id))).goesWith.reusable).toMatchObject([{ label: 'Printing', quantity: 20, back: 0, left: 20 }]);
    const back = (input: Record<string, unknown>) => inT((ctx) => jw().receive(ctx, order.id, input as never));
    expect(await refusal(back({ good: 950, back: 960, reusableBack: 21 }))).toBe('Only 20 reusable sheets are at the job worker (21 given)');
    let r = await back({ good: 950, back: 960, reusableBack: 5 });
    expect(r.goesWith.reusable).toMatchObject([{ quantity: 20, back: 5, left: 15 }]);
    expect(await lots()).toEqual([[2, 30, 0, 15, 15]]);
    // The receipt typed wrong: what came back with it is at the job worker again
    await inT((ctx) => floor().cancelEntry(ctx, j.wo.id, 3, r.receipts[0].entryNo, 'counted wrong'));
    expect(await lots()).toEqual([[2, 30, 0, 20, 10]]);
    r = await back({ good: 950, back: 960, reusableBack: 6 });
    // None of it is final scrap of ours: Printing's 10 only
    const printed = async () => (await inT((ctx) => app.get(ScrapService).estimate(ctx, j.wo.id))).lines.filter((l) => l.seq === 2).map((l) => [l.scrap, l.reusable]);
    expect(await printed()).toEqual([[10, 16]]);
    // Closed: the 14 that did not come back were used there
    await inT((ctx) => ctx.tx.execute(sql`update documents set status = 'closed' where id = ${order.id}`));
    expect(await lots()).toEqual([[2, 30, 14, 0, 16]]);
    expect(await printed()).toEqual([[10, 16]]);

    const report = await inT((ctx) => app.get(FloorReportService).compare(ctx, { by: 'process' }));
    expect(report.rows.filter((x) => x.process === 'Printing').map((x) => [x.reusable, x.scrapFinal, x.saved])).toEqual([[30, 10, 0]]);
    expect(report.totals).toMatchObject({ saved: 0, reusable: 30, runningWaste: 10 });
  });

  test('back from a job worker as good, sorting and waste (owner 2026-12-30): sorting stays apart from the good, for the next step; only the good goes to QC', async () => {
    const jw = () => app.get(JobWorkService);
    const j = await job();
    const sup = (await owner.query(`insert into suppliers (tenant_id, code, name, roles) values ($1, 'JWSRT', 'SRT Job Works', '{job_work}') returning id`, [t.tenantId])).rows[0].id as string;
    const w = await inT((ctx) => app.get(MachinesService).create(ctx, { code: 'SRT-JW', name: 'SRT Job Works', plantId: t.ahd, operationKinds: [j.drip.code], supplierId: sup }));
    for (const seq of [8, 7, 6, 5, 4, 3]) await inT((ctx) => board().unreleaseOperation(ctx, j.wo.id, seq, 'Coating goes out'));
    for (const seq of [8, 7, 6, 5, 4, 3]) await inT((ctx) => board().takeOff(ctx, j.wo.id, seq));
    const when = addDays(localToday('Asia/Kolkata'), 3);
    await inT((ctx) => board().place(ctx, j.wo.id, 3, { mode: 'outside', machineId: w.id, sendDate: when, returnDate: addDays(when, 1) }));
    await inT((ctx) => app.get(QcCheckListService).create(ctx, { name: 'UV receipt', stage: 'in_process', operation: j.drip.code, parameters: [{ parameter: 'As asked', expected: 'Pass' }] }));
    await inT((ctx) => board().releaseOperation(ctx, j.wo.id, 3));
    await toCount(j, 1);
    await count(j, 1, { good: 1000 });
    await toCount(j, 2);
    await count(j, 2, { good: 900, sorting: 100 });
    const order = await inT((ctx) => jw().create(ctx, { woId: j.wo.id, seq: 3, quantity: 1000 }));
    expect(order.takesSorting).toBe(true);
    await inT((ctx) => jw().send(ctx, order.id));
    const back = (input: Record<string, unknown>) => inT((ctx) => jw().receive(ctx, order.id, input as never));
    expect(await refusal(back({ good: 950, sorting: 60, back: 1000 }))).toMatch(/^950 good and 60 sorting sheets is more than the 1000 sheets run make/);
    expect(await refusal(back({ good: 900, sorting: -1, back: 1000 }))).not.toBeNull();
    expect(await refusal(back({ good: 900, sorting: 1.5, back: 1000 }))).not.toBeNull();
    // Part now, the rest later: every sheet accounted for
    let r = await back({ good: 400, sorting: 20, waste: 0 });
    expect([r.received.good, r.received.sorting, r.received.waste, r.outside]).toEqual([400, 20, 0, 580]);
    r = await back({ good: 500, sorting: 50, back: 580 });
    expect([r.received.good, r.received.sorting, r.received.waste, r.outside, r.receipts.map((x) => x.sorting)]).toEqual([900, 70, 30, 0, [20, 50]]);
    const listed = (await inT((ctx) => jw().list(ctx, { woId: j.wo.id }))).data[0];
    expect([listed.good, listed.sorting, listed.waste]).toEqual([900, 70, 30]);
    // A receipt typed wrong: cancelled, its sorting goes with it, and it is received again
    await inT((ctx) => floor().cancelEntry(ctx, j.wo.id, 3, r.receipts[1].entryNo, 'counted wrong'));
    r = await inT((ctx) => jw().get(ctx, order.id));
    expect([r.received.good, r.received.sorting, r.received.waste, r.outside]).toEqual([400, 20, 0, 580]);
    // Three documents (0367): the order, its one challan made when it went, and a receipt each time something came back;
    // the cancelled entry's receipt is cancelled with it; the challan's or a receipt's id opens the order
    expect(r.challan).toMatchObject({ number: expect.stringMatching(/^JWC-\d{4}-\d{4}$/), status: 'sent', quantity: r.quantity });
    expect(r.receipts.map((x) => [/^JWR-\d{4}-\d{4}$/.test(String(x.number)), !!x.cancelledAt])).toEqual([[true, false], [true, true]]);
    expect((await owner.query(`select d.status from job_work_receipts jr join documents d on d.id = jr.id where jr.jwo_id = $1 order by d.number`, [order.id])).rows.map((x) => x.status)).toEqual(['received', 'cancelled']);
    expect((await inT((ctx) => jw().get(ctx, r.challan!.id))).id).toBe(order.id);
    expect((await inT((ctx) => jw().get(ctx, r.receipts[0].receiptId!))).number).toBe(r.number);
    expect((await inT((ctx) => jw().list(ctx, { q: r.receipts[0].number! }))).data.map((x) => x.id)).toEqual([order.id]);
    // The job worker's own challan on the receipt: its number, a date not before ours went and not after today
    expect(await refusal(inT((ctx) => jw().receive(ctx, order.id, { good: 500, sorting: 50, back: 580, vendorChallanDate: '2020-01-01' } as never)))).toBe("The job worker's challan date is before our challan went");
    expect(await refusal(inT((ctx) => jw().receive(ctx, order.id, { good: 500, sorting: 50, back: 580, vendorChallanDate: '2999-01-01' } as never)))).toBe("The job worker's challan date is after today");
    r = await inT((ctx) => jw().receive(ctx, order.id, { good: 500, sorting: 50, back: 580, vendorChallanNo: ' DC/118 ', vendorChallanDate: r.challan!.challanDate, vehicle: 'GJ01AB1234' } as never));
    expect(r.receipts.at(-1)).toMatchObject({ vendorChallanNo: 'DC/118', vendorChallanDate: r.challan!.challanDate, vehicle: 'GJ01AB1234', receiptDate: r.challan!.challanDate });
    await inT((ctx) => floor().cancelEntry(ctx, j.wo.id, 3, r.receipts.at(-1)!.entryNo, 'typed to test the receipt'));
    r = await back({ good: 500, sorting: 50, back: 580 });
    expect([r.received.good, r.received.sorting, r.received.waste, r.outside, r.before[0].sorting, r.before[0].scrap]).toEqual([900, 70, 30, 0, 100, 0]);
    // QC sees the good only
    let c = await see(j, 3);
    expect(c.qc.lots.map((l) => l.good)).toEqual([400, 500]);
    for (const l of c.qc.lots) await inT((ctx) => floor().inspect(ctx, j.wo.id, 3, { kind: 'lot', entryNo: l.entryNo, inspectorId: j.mohan.id, points: (c.qc.template?.points ?? []).map((p) => ({ parameter: p.parameter, value: 'Pass' })), accepted: l.good }));
    await inT((ctx) => jw().close(ctx, order.id, {}));
    await inT((ctx) => floor().finish(ctx, j.wo.id, 3, {}));
    // Die-cut in house: it has them as they came back
    await inT((ctx) => board().place(ctx, j.wo.id, 4, { mode: 'machine', machineId: j.machineOf.die_cut, date: addDays(when, 2), shiftId: j.day }));
    await inT((ctx) => board().releaseOperation(ctx, j.wo.id, 4));
    c = await start(j, 4);
    expect([c.flow?.opening, c.flow?.takesFirst]).toEqual([{ good: 900, sorting: 70, scrap: 0, total: 970 }, 'sorting']);
  });

  test('13 sales orders on one sheet: every one gets its whole quantity, and goes on by itself', async () => {
    const j = await job({ extra: Array.from({ length: 10 }, () => ({ ups: 1, quantity: 900 })) });
    expect(j.ops.length).toBe(5 + 13);
    expect(j.planned.orders).toHaveLength(13);
    for (const seq of [1, 2, 3, 4]) { await toCount(j, seq); await count(j, seq, { good: 1000 }); }
    const c = await toCount(j, 5);
    const parts = c.flow!.count.orders!;
    expect(parts.reduce((s, o) => s + o.must, 0)).toBe(14000);
    await count(j, 5, { orders: parts.map((o) => ({ orderId: o.orderId, good: o.good, sorting: o.sorting })) });
    for (const o of j.ops.slice(5)) { const k = await toCount(j, o.seq); await count(j, o.seq, { good: k.flow!.count.must }); }
    await inT((ctx) => app.get(CompletionService).receive(ctx, j.wo.id, {}));
    const v = await inT((ctx) => app.get(CompletionService).view(ctx, j.wo.id));
    expect(v.orders?.every((o) => o.received >= o.quantity && o.short === 0)).toBe(true);
  });
});
}
