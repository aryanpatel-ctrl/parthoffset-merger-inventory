import { ProcurementHooks } from '../src/modules/stock/procurement-hooks';
import { IncomingSupplyService } from '../src/modules/purchasing/incoming-supply.service';
import { FloorTopUpService } from '../src/modules/stock/floor-top-up.service';
import { StockTransferService } from '../src/modules/stock/stock-transfer.service';
import { LotHoldService } from '../src/modules/stock/lot-hold.service';
import { BatchQualityService } from '../src/modules/stock/batch-quality.service';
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
import { readFileSync } from 'node:fs';
import { rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { INestApplication } from '@nestjs/common';
import bcrypt from 'bcryptjs';
import { Pool } from 'pg';
import { PDFDocument, PDFName } from 'pdf-lib';
import { afterAll, afterEach, beforeAll, beforeEach, describe as vitestDescribe, expect, inject, onTestFinished, test as vitestTest } from 'vitest';
import { legacyId } from '../src/compat/compat-ids';
import { AccessService } from '../src/core/authz/access.service';
import { DocumentTypeRegistry } from '../src/core/documents/document-types';
import { DocumentService } from '../src/core/documents/documents.service';
import { TimelineService } from '../src/core/audit/timeline.service';
import { defineLifecycle } from '../src/core/documents/lifecycle';
import { DomainError } from '../src/core/domain-error';
import { OrgService } from '../src/core/org/org.service';
import { SettingsService } from '../src/core/settings/settings.service';
import { FinishStandardsService } from '../src/modules/masters/finish-standards.service';
import { EXTRA_PIECES, OVER_PRODUCTION_PCT } from '../src/modules/manufacturing/production-receipt.service';
import { gstinCheckChar } from '../src/core/tax/gstin';
import { Ctx, DbService } from '../src/db/db.service';
import { AuthService } from '../src/modules/auth/auth.service';
import { MrInput, MrService } from '../src/modules/stock/mr.service';
import { kgOfGrams } from '../src/modules/production/domain/ink-rules';
import { InkCalculatorService } from '../src/modules/production/ink-calculator.service';
import { SuppliersService } from '../src/modules/masters/suppliers.service';
import { DispatchService } from '../src/modules/dispatch/dispatch.service';
import { BatchTraceService } from '../src/modules/reports/batch-trace.service';
import { FgStockService } from '../src/modules/manufacturing/fg-stock.service';
import { ISSUE_RECEIVER_CONFIRMS, MaterialIssueService } from '../src/modules/stock/material-issue.service';
import { jobComplete } from './fixtures/jobs';
import { CLOSE_NEEDS_LEFTOVERS_BACK, REOPEN_CLOSED, ProductionJobService, SUBMIT_NEEDS_STOCK_COMPLETE } from '../src/modules/manufacturing/production-job.service';
import { DESK_TIME_CHECK, ENFORCE_TIME_LOGS, FINAL_ENTRY_FLOOR_USE, OperationCardService, START_NEEDS_FLOOR_SHARE, WASTE_OVER_ALLOWANCE } from '../src/modules/manufacturing/operation-card.service';
import { HolidayListsService } from '../src/modules/masters/holiday-lists.service';
import { FG_QC_SKIP_CATEGORIES, ProductionReceiptService } from '../src/modules/manufacturing/production-receipt.service';
import { FG_QC_NOT_BY_RECEIVER, FgQualityService } from '../src/modules/manufacturing/fg-quality.service';
import { QC_COUNTS_ONLY } from '../src/modules/manufacturing/domain/qc-readings';
import { PROCESS_FLOW, PROCESS_FLOW_FROM } from '../src/modules/manufacturing/domain/in-process-check';
import { WipTransferService } from '../src/modules/manufacturing/wip-transfer.service';
import { QcRequestService } from '../src/modules/manufacturing/qc-request.service';
import { LossClaimService } from '../src/modules/manufacturing/loss-claim.service';
import { FirstPieceService } from '../src/modules/manufacturing/first-piece.service';
import { JobReconciliationService } from '../src/modules/manufacturing/job-reconciliation.service';
import { FinishedGoodsOpeningService } from '../src/modules/manufacturing/fg-opening.service';
import { DowntimeService } from '../src/modules/manufacturing/downtime.service';
import { JobCostService } from '../src/modules/manufacturing/job-cost.service';
import { ManufacturingReportsService } from '../src/modules/manufacturing/manufacturing-reports.service';
import { ReworkService } from '../src/modules/manufacturing/rework.service';
import { RejectionNoteService } from '../src/modules/manufacturing/rejection-note.service';
import { ProcessQualityService } from '../src/modules/manufacturing/process-quality.service';
import { QcCheckListService } from '../src/modules/manufacturing/qc-check-list.service';
import { ProductionPriorityService } from '../src/modules/manufacturing/production-priority.service';
import { ALLOW_OVERTIME, JOB_WORK_DAYS, MINS_BETWEEN_OPERATIONS, MachinePlanningService, NO_SLOT, PLANNING_DAYS, PLAN_ON_SUBMIT, PRODUCTION_ON_HOLIDAYS } from '../src/modules/manufacturing/machine-planning.service';
import { MachineScreenService } from '../src/modules/manufacturing/machine-screen.service';
import { JobWorkService } from '../src/modules/manufacturing/job-work.service';
import { SubcontractingService } from '../src/modules/manufacturing/subcontracting.service';
import { ScrapService } from '../src/modules/manufacturing/scrap.service';
import { FgPackService } from '../src/modules/manufacturing/fg-pack.service';
import { ReasonsService } from '../src/modules/masters/reasons.service';
import { ShiftsService } from '../src/modules/masters/shifts.service';
import { ProcessStepsService } from '../src/modules/process-steps/process-steps.service';
import { ArtworkService } from '../src/modules/artwork/artwork.service';
import { RoutingsService } from '../src/modules/masters/routings.service';
import { OperationTypesService } from '../src/modules/masters/operation-types.service';
import { ProcessMasterService } from '../src/modules/masters/process-master.service';
import { CHECK_BY, CHECK_REJECTED } from '../src/modules/manufacturing/domain/in-process-check';
import { StockLedgerService } from '../src/modules/stock/stock-ledger.service';
import { localToday } from '../src/common/local-dates';
import { CategoriesService } from '../src/modules/masters/categories.service';
import { ClientsService } from '../src/modules/masters/clients.service';
import { ItemsService } from '../src/modules/masters/items.service';
import { MachinesService } from '../src/modules/masters/machines.service';
import { FloorPeopleService, OPERATOR_CHECK } from '../src/modules/masters/floor-people.service';
import { ProductionPlanService } from '../src/modules/manufacturing/production-plan.service';
import { OperationReadinessService } from '../src/modules/manufacturing/operation-readiness.service';
import { START_EACH_OPERATION } from '../src/modules/manufacturing/operation-readiness.service';
import { LineStockService } from '../src/compat/inventory/stock/line-stock.service';
import { HeldInService } from '../src/modules/stock/held-in.service';
import { scopesFor } from '../src/core/authz/authz';
import { ProcessOptionsService } from '../src/modules/masters/process-options.service';
import { OrderModesService } from '../src/modules/masters/order-modes.service';
import { PaperTypesService } from '../src/modules/masters/paper-types.service';
import { ProductsService } from '../src/modules/masters/products.service';
import { ToolsService } from '../src/modules/masters/tools.service';
import { WorkflowService } from '../src/core/workflow/workflow.service';
import { JobCalculationService } from '../src/modules/production/job-calculation.service';
import { JobAvailabilityService } from '../src/modules/production/job-availability.service';
import { JobDemandService } from '../src/modules/production/job-demand.service';
import { JOB_DEMAND_BUTTON, JOB_DEMAND_REVIEW } from '../src/modules/production/domain/job-demand';
import { HOLD_ORDER, ReservationService } from '../src/modules/stock/reservation.service';
import { JobCardService } from '../src/modules/production/job-card.service';
import { JobSheetInput, JobSheetService } from '../src/modules/production/job-sheet.service';
import { PlanSideService } from '../src/modules/manufacturing/plan-side.service';
import { OrderFlowService } from '../src/modules/sales/order-flow.service';
import { OrderInput, OrdersService } from '../src/modules/sales/orders.service';
import { SobService } from '../src/modules/sales/sob.service';
import { PlanningService } from '../src/modules/planning/planning.service';
import { DirectPoService } from '../src/modules/purchasing/direct-po.service';
import { PoService } from '../src/modules/purchasing/po.service';
import { GrnService } from '../src/modules/receiving/grn.service';
import { startApp, unparented } from './helpers';
import { allowInvariantBreaksInThisTest } from './invariants';

/**
 * The production tests, run in parts (test/production-1.test.ts …): every test starts from an empty database of its own
 * (beforeEach below), so any share of them runs alone. The small groups go whole to one part each (a group with no test
 * is refused); the big one (Submit to Production, most of the time) gives every parts-th test to each part, so each part
 * ends in about the same time.
 */
const SHARED_GROUP = 'Submit to Production';
export function productionTests(part: number, parts: number) {
let groups = 0;
let index = 0;
let shared = false;
const describe = ((name: string, body: () => void) => {
  const mine = name.startsWith(SHARED_GROUP) || groups++ % parts === part;
  if (!mine) return;
  vitestDescribe(name, () => { shared = name.startsWith(SHARED_GROUP); body(); shared = false; });
}) as typeof vitestDescribe;
const test = ((name: string, fn?: Parameters<typeof vitestTest>[1], options?: Parameters<typeof vitestTest>[2]) => {
  if (!shared || index++ % parts === part) vitestTest(name, fn, options);
}) as typeof vitestTest;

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
  await inT((ctx) => sheets().complete(ctx, sheet.id, NO_PDF));
  return { sheet, card: await inT((ctx) => cards().generate(ctx, { jobSheetId: sheet.id, ...extra })) };
};
const raiseMr = (cardId: string, by = 'admin') => inT((ctx) => cards().demandOf(ctx, cardId), by);
const mr = (input: Partial<MrInput>) => inT((ctx) => mrs().create(ctx, { plantId: t.ahd, ...input }));
/**
 * The main plant's Production Floor (owner 2026-11-23: floor items live there, the steps use them there): the one it
 * has, else made now
 */
const floorPlace = async () => {
  const [had] = (await owner.query(`select id from storage_locations where plant_id = $1 and kind = 'production' order by code limit 1`, [t.ahd])).rows;
  if (had) return { id: had.id as string };
  return inT((ctx) => app.get(OrgService).createStorageLocation(ctx, { plantId: t.ahd, code: 'FLOOR', name: 'Production floor', kind: 'production' }));
};
const approveAll = async (mrId: string) => {
  // A job's demand stands approved from the start
  if ((await inT((ctx) => mrs().get(ctx, mrId))).systemDemand) return;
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
  // Checking and closing have their own rights (owner 2026-11-22); the planner holds them, as migration 0167 gave every such role
  const planner = [...maker, 'fgQc_decide', 'processQc_decide', 'productionJob_close'];
  const assignments: [string, string, string | null][] = [
    ['admin', await role('Admin', ['*']), null],
    ['planner', await role('Planner', planner), made.ahd],
    ['maker', await role('Maker', maker), made.ahd],
    ['store', await role('Store', ['materialRequisition_create', 'materialRequisition_read', 'materialRequisition_update']), made.ahd],
    // QC's people (owner 2026-12-15): they check, they don't enter production
    ['qc', await role('QC Inspector', ['jobcardgenerate_read', 'processQc_decide', 'fgQc_decide']), made.ahd],
  ];
  const users: Record<string, { id: string; token: string }> = {};
  for (const [name, roleId, plantId] of assignments) {
    const [{ id }] = (await owner.query(`insert into users (tenant_id, user_name, name, password_hash) values ($1, $2, $2, $3) returning id`, [tenantId, name, hash])).rows;
    await db.inContext({ tenantId }, (ctx) => app.get(AccessService).assignRole(ctx, { userId: id, roleId, plantId }));
    users[name] = { id, token: (await http().post('/admin/auth/login').send({ userName: name, password: 'pw', company: 'parth' })).body.accessToken };
  }
  t = { tenantId, ...made, users };
  await inT((ctx) => app.get(SettingsService).set(ctx, 'production.process_inks', { c: t.inks.c, m: t.inks.m, y: t.inks.y }));
  // A final entry saying its floor stock (owner 2026-12-13) has its own test; the others here make final entries about
  // other things, so the rule is off for them
  await inT((ctx) => app.get(SettingsService).set(ctx, FINAL_ENTRY_FLOOR_USE, false));
  // Start needing the step's share on the floor (audit 2026-12-13) has its own test; the others start on their fixture's stock
  await inT((ctx) => app.get(SettingsService).set(ctx, START_NEEDS_FLOOR_SHARE, false));
  // Tests written before 2026-12-13 close with leftovers still in; the leftovers' own tests turn it on
  await inT((ctx) => app.get(SettingsService).set(ctx, CLOSE_NEEDS_LEFTOVERS_BACK, false));
  // Tests written before 2026-12-14 read check lists; QC by counts only (the default) has its own test
  await inT((ctx) => app.get(SettingsService).set(ctx, QC_COUNTS_ONLY, false));
  // Tests written before 2026-12-14 move a step's output straight on; the final flow (QC request, WIP Transfer) has its own test
  await inT((ctx) => app.get(SettingsService).set(ctx, PROCESS_FLOW, false));
});

describe('Job Sheets', () => {
  test('one product a sheet, an order\'s batches split across sheets: printing and paper sheets, pending, the production limit', async () => {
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
    // Owner 2026-12-02: no gang jobs: a Job Sheet is for one product
    const oneProduct = 'A Job Sheet is for one product: make a Job Sheet for each product';
    expect(await refusal(plan([{ artworkId: c.aw, ups: 1, productionQty: 1 }, { artworkId: c.aw, ups: 1, productionQty: 1 }]))).toBe(oneProduct);
    const e = await order();
    expect(await refusal(plan([{ artworkId: c.aw, ups: 1, productionQty: 1 }, { artworkId: e.aw, ups: 1, productionQty: 1 }]))).toBe(oneProduct);
    expect(await refusal(inT((ctx) => sheets().update(ctx, s2.id, { rows: [{ artworkId: b.aw, batches: [{ batchId: b2.id, ups: 1, productionQty: 4000 }] }, { artworkId: c.aw, ups: 1, productionQty: 1 }] })))).toBe(oneProduct);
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

  test('the order\'s quantity reaches pending sheets only, where production was not planned by hand; complete sheets and Job Cards keep theirs', async () => {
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

    // A complete sheet and its Job Card keep the figures they had
    await setStatus(a.aw, 'approved');
    await inT((ctx) => sheets().complete(ctx, followed.id, NO_PDF));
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

describe('the materials typed on a Job Card (owner 2026-11-17: in place of the material rules)', () => {
  test('film, plates and glue typed on the card are asked with the paper and inks, each as typed, its remark saying what it is for; changed and removed, the MR follows', async () => {
    const made = await inT(async (ctx) => {
      const items = app.get(ItemsService);
      return {
        film: (await items.create(ctx, { itemType: 'films', name: 'BOPP gloss film', stockUom: 'Sqm' })).id,
        plate: (await items.create(ctx, { itemType: 'other', name: 'CTP plate 790 x 1030', stockUom: 'Nos' })).id,
        glue: (await items.create(ctx, { itemType: 'other', name: 'Pasting glue', stockUom: 'Kg' })).id,
        laminated: (await app.get(ProcessOptionsService).create(ctx, { kind: 'lamination', name: 'Gloss BOPP' })).id,
      };
    });
    const { card } = await cardFor(await order({}, { front: { colors: { c: true, m: true, y: true, k: true, pantone: true }, pantoneInkIds: [t.inks.pantone], laminationIds: [made.laminated] } }));
    // Nothing typed yet: the box lists the calculated paper, and says lamination uses a material (it stops nothing)
    const before = await inT((ctx) => cards().materialList(ctx, card.id));
    expect(before.editable).toBe(true);
    expect(before.lines[0]).toMatchObject({ from: 'calculated', itemId: t.paper, quantity: 1300, uom: 'Sheets', remark: 'Paper' });
    expect(before.lines.every((l) => l.from === 'calculated' && l.id === null)).toBe(true);
    // Owner 2026-12-04: no general "no other material is entered" line (the Work Order's check says it per process)
    expect(before.warnings.join()).not.toMatch(/no other material is entered/);

    await inT((ctx) => cards().addMaterial(ctx, card.id, { itemId: made.film, quantity: '530.5', remark: 'Front, gloss' }));
    await inT((ctx) => cards().addMaterial(ctx, card.id, { itemId: made.plate, quantity: 5 }));
    const list = await inT((ctx) => cards().addMaterial(ctx, card.id, { itemId: made.glue, quantity: 2, uom: 'kg', remark: 'Side pasting' }));
    expect(list.lines.filter((l) => l.from === 'entered').map((l) => [l.itemId, l.quantity, l.uom, l.remark])).toEqual([[made.film, 530.5, 'Sqm', 'Front, gloss'], [made.plate, 5, 'Nos', null], [made.glue, 2, 'Kg', 'Side pasting']]);

    const { mr, skipped } = await raiseMr(card.id);
    const line = (m: { lines: { itemId: string; quantity: number; uom: string; specification?: string | null }[] }, itemId: string) => m.lines.find((l) => l.itemId === itemId);
    expect([line(mr, made.film)?.quantity, line(mr, made.film)?.uom, line(mr, made.film)?.specification]).toEqual([530.5, 'Sqm', 'Front, gloss']);
    expect([line(mr, made.plate)?.quantity, line(mr, made.plate)?.specification]).toEqual([5, 'Entered on the Job Card']);
    expect(line(mr, made.glue)?.quantity).toBe(2);
    expect(line(mr, t.paper)?.quantity).toBe(1300);
    // Owner 2026-12-10: a lamination with no materials set says so (its film is typed here instead)
    expect(skipped).toEqual([NO_FRONT_PDF, 'Black (K): no ink is set for it (Settings, Process Inks)', 'Gloss BOPP (front): no row of Master › Coating & Lamination is for it, so nothing is worked out for it']);
    // The demand says where each came from
    const demand = await inT((ctx) => app.get(JobDemandService).required(ctx, card.id));
    expect(demand?.lines.filter((l) => l.itemId === made.film).map((l) => [l.method, l.source])).toEqual([['entered', 'Job Card']]);
    expect((await inT((ctx) => app.get(JobDemandService).stateOf(ctx, card.id)))?.completeness).toBe('complete');

    // Changed and removed: the MR follows, the card's history says it
    const plateLine = list.lines.find((l) => l.itemId === made.plate) as { id: string };
    const glueLine = list.lines.find((l) => l.itemId === made.glue) as { id: string };
    await inT((ctx) => cards().changeMaterial(ctx, card.id, plateLine.id, { quantity: 8, remark: 'Both sides' }));
    await inT((ctx) => cards().removeMaterial(ctx, card.id, glueLine.id));
    const after = (await raiseMr(card.id)).mr;
    expect([line(after, made.plate)?.quantity, line(after, made.plate)?.specification]).toEqual([8, 'Both sides']);
    expect(line(after, made.glue)).toBeUndefined();
    const history = (await owner.query(`select changes from change_log where doc_id = $1 and action = 'update' order by at, id`, [card.id])).rows.flatMap((r) => r.changes).filter((c: { field: string }) => c.field === 'Material');
    expect(history.map((c: { from: string | null; to: string | null }) => [c.from, c.to])).toEqual([
      [null, 'BOPP gloss film 530.5 Sqm'], [null, 'CTP plate 790 x 1030 5 Nos'], [null, 'Pasting glue 2 Kg'],
      ['CTP plate 790 x 1030 5 Nos', 'CTP plate 790 x 1030 8 Nos (Both sides)'], ['Pasting glue 2 Kg', null],
    ]);
  });

  test('paper and the printing inks are calculated, never typed as well (audit JOBCARD-PLANNING-13); the choices leave paper out', async () => {
    await allProcessInks();
    const { card } = await cardFor(await order({ productId: t.product2 }));
    const add = (input: Record<string, unknown>) => refusal(inT((ctx) => cards().addMaterial(ctx, card.id, input)));
    expect(await add({ itemId: t.paper, quantity: 500 })).toMatch(/is paper: the job's paper comes from its Job Sheet .*Ask more paper on a supplementary MR$/);
    const ink = (await inT((ctx) => cards().materialList(ctx, card.id))).lines.find((l) => l.from === 'calculated' && l.operation === 'printing');
    expect(ink).toBeTruthy();
    expect(await add({ itemId: ink?.itemId, quantity: 1 })).toMatch(/is already calculated for printing/);
    expect((await inT((ctx) => cards().materialList(ctx, card.id))).lines.filter((l) => l.from === 'entered')).toEqual([]);
    const options = (await http().get('/compat/admin/job-card-generate/material-options').set(as('admin')).expect(200)).body.data as { itemType: string }[];
    expect(options.length).toBeGreaterThan(0);
    expect(options.some((o) => o.itemType === 'paper')).toBe(false);
  });

  test('what a line may be: an active material, not a finished good, a quantity above 0 in one of its units; only while the card is open', async () => {
    const made = await inT(async (ctx) => {
      const items = app.get(ItemsService);
      return {
        plate: (await items.create(ctx, { itemType: 'other', name: 'Plate for checks', stockUom: 'Nos' })).id,
        old: (await items.create(ctx, { itemType: 'other', name: 'Old glue', stockUom: 'Kg' })).id,
      };
    });
    await inT((ctx) => app.get(ItemsService).setStatus(ctx, made.old, 0, 'used up'));
    const [finished] = (await owner.query(`select id from items where tenant_id = $1 and item_type = 'finished' limit 1`, [t.tenantId])).rows;
    const { card } = await cardFor(await order({ productId: t.product2 }));
    const add = (input: Record<string, unknown>) => refusal(inT((ctx) => cards().addMaterial(ctx, card.id, input)));
    expect(await add({ itemId: made.plate, quantity: 0 })).toBe('The quantity is a number above 0');
    expect(await add({ itemId: made.plate, quantity: 'two' })).toBe('The quantity is a number above 0');
    // The one unit rule (Master › Units decimals), in its words
    expect(await add({ itemId: made.plate, quantity: 1.5 })).toBe('Plate for checks: 1.5 is not a quantity of Nos (whole numbers only)');
    expect(await add({ itemId: made.plate, quantity: 2, uom: 'Kg' })).toBe('Plate for checks is kept in Nos, not Kg');
    expect(await add({ itemId: made.old, quantity: 2 })).toBe('Old glue is inactive');
    if (finished) expect(await add({ itemId: finished.id, quantity: 2 })).toMatch(/is a finished good: a job doesn't use it as a material$/);
    expect(await add({ quantity: 2 })).not.toBeNull();
    expect(await refusal(inT((ctx) => cards().removeMaterial(ctx, card.id, randomUUID())))).toBe('That material is not on this Job Card');

    // Once the card is no longer open its materials stay as they are; the list is read only
    await inT((ctx) => cards().addMaterial(ctx, card.id, { itemId: made.plate, quantity: 4 }));
    await setStatus(card.id, 'not_started');
    expect(await add({ itemId: made.plate, quantity: 2 })).toMatch(/is not started: its materials change while it is open/);
    expect((await inT((ctx) => cards().materialList(ctx, card.id))).editable).toBe(false);
    await setStatus(card.id, 'open');
  });

  test('a typed material made inactive later is said, not asked, and the demand waits for it to be changed', async () => {
    const glue = await inT((ctx) => app.get(ItemsService).create(ctx, { itemType: 'other', name: 'Glue going out', stockUom: 'Kg' }));
    const { card } = await cardFor(await order({ productId: t.product2 }));
    await inT((ctx) => cards().addMaterial(ctx, card.id, { itemId: glue.id, quantity: 2 }));
    await inT((ctx) => app.get(ItemsService).setStatus(ctx, glue.id, 0, 'used up'));
    // Recalculated on the next change of the card (its press here)
    await inT((ctx) => cards().setPress(ctx, card.id, t.machine)).catch(() => null);
    await inT((ctx) => cards().update(ctx, card.id, { wastage: 120 }));
    const list = await inT((ctx) => cards().materialList(ctx, card.id));
    expect(list.lines.find((l) => l.itemId === glue.id)?.inactive).toBe(true);
    expect(list.warnings).toContain('Glue going out is inactive: change it or remove it');
    const demand = await inT((ctx) => app.get(JobDemandService).required(ctx, card.id));
    expect(demand?.lines.some((l) => l.itemId === glue.id)).toBe(false);
    expect((await inT((ctx) => app.get(JobDemandService).stateOf(ctx, card.id)))?.completeness).toBe('incomplete');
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
    await inT((ctx) => sheets().complete(ctx, sheet.id, NO_PDF));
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
    await inT((ctx) => sheets().complete(ctx, sheet.id, NO_PDF));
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
    expect(await refusal(inT((ctx) => flow().updateOrder(ctx, a.order.id, { poNo: 'X' })))).toBe(`Order Received cannot be edited after Job Card is generated (${a.order.number}: Job Card ${card.number})`);
    // The open card follows the SOB's new process (owner decision 2026-10-30), recorded on the card; while an MR of
    // the card is open the SOB is not edited (its paper and inks were worked out from the process)
    await inT((ctx) => app.get(SobService).update(ctx, a.sob.id, { front: { colors: { k: true } }, reason: 'client wants black only' }));
    const followed = await inT((ctx) => cards().get(ctx, card.id));
    expect(followed.process.colours).toMatchObject({ c: false, m: false, y: false, k: true });
    expect((await owner.query(`select reason from change_log where doc_id = $1 and action = 'update' order by seq`, [card.id])).rows.map((r) => r.reason)).toEqual([`${a.sob.number} edited (front)`]);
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
    // Nothing was being bought for it: the cancel names no open RFQ or PO line (scenario-findings.test.ts: one that is)
    expect(cancelled.openBuying).toEqual([]);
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
    await inT((ctx) => sheets().complete(ctx, sheet.id, NO_PDF));
    expect(await refusal(inT((ctx) => cards().revoke(ctx, card.id)))).toBe(`Can't revoke ${card.number}: ${sheet.number} was reopened or changed after the card was made. Make a new Job Card from it.`);
    await inT((ctx) => sheets().cancel(ctx, sheet.id, 'job dropped'));
    expect(await refusal(inT((ctx) => cards().revoke(ctx, card.id)))).toBe(`Can't revoke ${card.number}: ${sheet.number} is cancelled`);
  });

  test('its demand: made with the card, approved, paper sheets and ink estimated with no PDF (a colour without an ink is said); nobody raises, edits, reviews or closes it as an MR; a supplementary MR stays inside the paper limit', async () => {
    const a = await order();
    const { card } = await cardFor(a);
    const made = await raiseMr(card.id, 'store');
    expect(made.mr).toMatchObject({ mrType: 'job', systemDemand: true, status: 'approved', jobDocId: card.id });
    expect(made.mr.number).toBe(`JMD-${card.number.replace(/^JC-/, '')}`);
    expect(made.mr.lines.map((l) => [l.itemName, l.quantity, l.uom, l.decision])).toEqual([
      // 2,600 sheets × 0.1935 m² × 25% coverage × 1.2 g/m² ÷ 1000 = 0.151 Kg a colour (owner 2026-12-12: estimated, not a fixed 1 Kg)
      ['Art Card - 300 GSM - ITC', 1300, 'Sheets', 'approved'], ['Process Cyan', 0.151, 'Kg', 'approved'], ['Process Magenta', 0.151, 'Kg', 'approved'], ['Process Yellow', 0.151, 'Kg', 'approved'], ['Pantone 186 C', 0.151, 'Kg', 'approved'],
    ]);
    expect(made.skipped).toEqual([NO_FRONT_PDF, 'Black (K): no ink is set for it (Settings, Process Inks)']);
    // Raising again gives the same demand, never a second one
    expect((await raiseMr(card.id)).mr.id).toBe(made.mr.id);
    expect((await inT((ctx) => mrs().ofJob(ctx, card.id))).map((m) => m.id)).toEqual([made.mr.id]);
    // It holds and is issued, and is never treated as an MR
    const notAnMr = /is a job's demand: it follows the job's calculation and moves with its Job Card$/;
    expect(await refusal(inT((ctx) => mrs().update(ctx, made.mr.id, { remarks: 'x' })))).toMatch(notAnMr);
    expect(await refusal(inT((ctx) => mrs().submit(ctx, made.mr.id)))).toMatch(notAnMr);
    expect(await refusal(inT(async (ctx) => mrs().review(ctx, await who('admin'), made.mr.id, [{ lineId: made.mr.lines[0].id, decision: 'approve' as const }])))).toMatch(notAnMr);
    expect(await refusal(inT((ctx) => mrs().cancel(ctx, made.mr.id, 'not needed')))).toMatch(notAnMr);
    expect(await refusal(inT((ctx) => mrs().close(ctx, made.mr.id, 'not needed')))).toMatch(notAnMr);
    // What stock lacks is sent for RFQ from it, as any MR's (owner 2026-11-11: Material Planning gone)
    expect(await refusal(inT(async (ctx) => mrs().sendForRfq(ctx, await who('admin'), made.mr.id)))).toBeNull();
    // A supplementary MR for more paper counts against the card's paper; for wastage, outside it
    expect(await refusal(mr({ mrType: 'supplementary', jobDocId: card.id, purpose: 'More paper', lines: [{ itemId: t.paper, quantity: 1 }] }))).toMatch(new RegExp(`^${card.number} needs 1300 paper sheets\\. ${made.mr.number} already asks 1300`));
    expect((await mr({ mrType: 'supplementary', jobDocId: card.id, purposeCategory: 'wastage', purpose: 'Spoiled on press', lines: [{ itemId: t.paper, quantity: 50 }] })).mrType).toBe('supplementary');
  });

  test('its demand moves with the card: closed with it, cancelled with it, and the card\'s figures can still change while it is open', async () => {
    const a = await order();
    const { card } = await cardFor(a);
    const { mr: main } = await raiseMr(card.id);
    const status = async () => (await inT((ctx) => mrs().get(ctx, main.id))).status;
    // The demand doesn't lock the card: it follows it
    const bigger = await inT((ctx) => cards().update(ctx, card.id, { wastage: 200 }));
    expect((await inT((ctx) => mrs().get(ctx, main.id))).lines[0].quantity).toBe(bigger.paperSheets);
    await inT((ctx) => jobComplete(app, ctx, card.id));
    expect(await status()).toBe('closed');
    const b = await cardFor(await order({ productId: t.product2 }));
    const { mr: second } = await raiseMr(b.card.id);
    await inT((ctx) => cards().cancel(ctx, b.card.id, 'job moved to Vapi'));
    expect((await inT((ctx) => mrs().get(ctx, second.id))).status).toBe('cancelled');
    expect(await refusal(raiseMr(b.card.id))).toMatch(/is cancelled: its demand can't be made now$/);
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
      // Its demand asks from the start, and holds what is there; the other job has no date, so it waits behind
      ['Paper', 1300, 1300, 1000, 1000, 0, 0, 300], ['Cyan (C)', 0.151, 0.151, 5, 0.151, 0, 4.849, 0], ['Magenta (M)', 0.151, 0.151, 0, 0, 0, 0, 0.151], ['Yellow (Y)', 0.151, 0.151, 0, 0, 0, 0, 0.151], ['Pantone', 0.151, 0.151, 0, 0, 0, 0, 0.151],
    ]);
    expect(before.skipped).toEqual([NO_FRONT_PDF, 'Black (K): no ink is set for it (Settings, Process Inks)']);
    const { mr: main } = await raiseMr(card.id);
    await approveAll(main.id);
    // Material goes to a job submitted to production (F3)
    await setStatus(card.id, 'not_started');
    const issued = await inT(async (ctx) => mrs().issue(ctx, { mrId: main.id, lineId: main.lines[0].id, storageLocationId: t.store, quantity: 200 }, await who('admin')));
    expect(issued.mr.lines[0].issuedQty).toBe(200);
    const after = await inT((ctx) => cards().materials(ctx, card.id));
    // 800 left on hand, all this card's (its stock comes first); 1,300 − 200 issued − 800 reserved = 300 short
    expect(after.materials[0]).toMatchObject({ needed: 1300, requested: 1300, issued: 200, onHand: 800, reserved: 800, reservedForOthers: 0, free: 0, short: 300 });
    expect(after.materials[1]).toMatchObject({ requested: 0.151, reserved: 0.151, free: 4.849, short: 0 });
  });

  test('an order increase grows the demand once: the card, its paper and its lines together, with no second document', async () => {
    const a = await order({ paperTypeId: t.paperType });
    const { card } = await cardFor(a);
    await inT((ctx) => flow().updateQuantity(ctx, a.sob.id, { quantity: 12000, reason: 'client increased the order' }));
    const grown = await inT(async (ctx) => cards().orderIncrease(ctx, await who('admin'), card.id));
    expect(grown.mr).toBeNull();
    const { mr: demand } = await raiseMr(card.id);
    expect(grown.note).toBe(`${demand.number} now asks ${grown.card.paperSheets} paper sheets`);
    expect(demand.lines[0].quantity).toBe(grown.card.paperSheets);
    expect((await inT((ctx) => mrs().ofJob(ctx, card.id))).map((m) => m.id)).toEqual([demand.id]);
  });

  test('the order increase: one order\'s card grows by its new sheets, its demand asks the extra paper, and undoing it takes both back', async () => {
    const a = await order();
    const { card } = await cardFor(a);
    const { mr: main } = await raiseMr(card.id);
    expect(await refusal(inT((ctx) => cards().orderIncrease(ctx, undefined, card.id)))).toBe(`${a.order.number} has 10000; ${card.number} was made for 10000: nothing to add`);
    await inT((ctx) => flow().updateQuantity(ctx, a.sob.id, { quantity: 16000, reason: 'client increased the order' }));
    const grown = await inT(async (ctx) => cards().orderIncrease(ctx, await who('admin'), card.id));
    // 6,000 more at 4 UPS → +1,500 sheets: 4,000; (4,000 + 100) ÷ 2 = 2,050 paper sheets (+750)
    expect([grown.card.sheetQuantity, grown.card.paperSheets, grown.card.rows[0].orderQuantity, grown.card.rows[0].productionQty, grown.extraSheets, grown.extraPaper, grown.mr]).toEqual([4000, 2050, 16000, 16000, 1500, 750, null]);
    expect((await inT((ctx) => mrs().get(ctx, main.id))).lines[0].quantity).toBe(2050);
  });

  test('the SOB page\'s Order Increase panel: where the SOB stands, and the card and its demand growing together', async () => {
    const a = await order();
    const { card } = await cardFor(a);
    const { mr: main } = await raiseMr(card.id);
    const P = `/compat/admin/inventory/material-requisition/order-increase/${legacyId(a.sob.id)}`;
    const as = { Authorization: `Bearer ${t.users.admin.token}` };
    expect((await http().get(P).set(as)).body.data).toMatchObject({ applies: false, canCreate: false, reason: 'The Job Card already has this quantity.' });
    await inT((ctx) => flow().updateQuantity(ctx, a.sob.id, { quantity: 16000, reason: 'client increased the order' }));
    const st = (await http().get(P).set(as)).body.data;
    // 6,000 more at 4 UPS → +1,500 sheets; (4,000 + 100) ÷ 2 − (2,500 + 100) ÷ 2 = 750 paper sheets more
    expect(st).toMatchObject({ applies: true, mode: 'increase', canCreate: true, from: 10000, to: 16000, extra: 6000, ups: 4, extraJobSheets: 1500, extraSheets: 750, jobCard: { jobCardNo: card.number }, mainMr: { requisitionNo: main.number } });
    expect((await http().post(P).set(as).send({ expected: { mode: 'increase', to: 12000, extraSheets: 750 } })).body.message).toMatch(/changed while this page was open/);
    expect((await http().post(P).set(as).send({ expected: { mode: 'increase', to: 16000, extraSheets: 750 } })).status).toBe(201);
    expect((await http().get(P).set(as)).body.data).toMatchObject({ applies: false, reason: 'The Job Card already has this quantity.' });
    expect((await inT((ctx) => mrs().get(ctx, main.id))).lines[0].quantity).toBe(2050);
    // The order back down: the increase undone, and the card and its demand with it
    await inT((ctx) => flow().updateQuantity(ctx, a.sob.id, { quantity: 10000, reason: 'client reduced it again' }));
    expect((await http().get(P).set(as)).body.data).toMatchObject({ applies: true, mode: 'undo', canUndo: true, from: 16000, to: 10000 });
    const undone = await http().post(`${P}/undo`).set(as).send({});
    expect([undone.status, undone.body.message]).toEqual([200, `${card.number} and its demand are back to 10,000 (was 16,000).`]);
    expect((await inT((ctx) => mrs().get(ctx, main.id))).lines[0].quantity).toBe(1300);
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
    expect((await http().post(`/admin/job-sheets/${id}/complete`).set(as('planner')).send(NO_PDF)).body.data.status).toBe('complete');
    expect((await http().post(`/admin/job-sheets/${id}/cancel`).set(as('planner')).send({ reason: 'x' })).status).toBe(403);
    const card = await http().post('/admin/job-cards').set(as('planner')).send({ jobSheetId: id });
    expect([card.status, card.body.data.number]).toEqual([201, `JC-${year()}-0001`]);
    const cardId = card.body.data.id;
    expect((await http().get(`/admin/job-cards?q=${a.order.number}`).set(as('planner'))).body.data.data.map((r: { number: string; orders: string[] }) => [r.number, r.orders])).toEqual([[`JC-${year()}-0001`, [a.order.number]]]);
    expect((await http().get(`/admin/job-cards/${cardId}/materials`).set(as('planner'))).body.data.materials[0]).toMatchObject({ for: 'Paper', needed: 1300 });
    expect((await http().post(`/admin/job-cards/${cardId}/cancel`).set(as('planner')).send({ reason: 'x' })).status).toBe(403);
    const cardFlow = (await http().get(`/admin/job-cards/${cardId}/flow`).set(as('planner'))).body.data as { docType: string; depth: number; relation: string }[];
    expect(cardFlow.filter((f) => f.depth === -1).map((f) => [f.docType, f.relation]).sort()).toEqual([['JS', 'produced_as'], ['SOB', 'produced_as']]);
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
const cardWith = async (o: Awaited<ReturnType<typeof order>>, extra: Partial<JobSheetInput>) => {
  const sheet = await plan([{ artworkId: o.aw, ups: 4, productionQty: o.order.quantity }], extra);
  await setStatus(o.aw, 'approved');
  await inT((ctx) => sheets().complete(ctx, sheet.id, NO_PDF));
  return { sheet, card: await inT((ctx) => cards().generate(ctx, { jobSheetId: sheet.id })) };
};
const NO_FRONT_PDF = 'The front has no PDF read: its ink is estimated at 25% coverage a colour (System Settings › Production), not measured. Upload the front PDF to work it out';
const allProcessInks = () => inT((ctx) => app.get(SettingsService).set(ctx, 'production.process_inks', { c: t.inks.c, m: t.inks.m, y: t.inks.y, k: t.inks.k }));

const as = (name: string) => ({ Authorization: `Bearer ${t.users[name].token}` });
/** A PDF over the screens' API: its status, whether it is a PDF, its file name */
const pdfOf = async (url: string, who = 'planner') => {
  const r = await http().get(url).set(as(who)).buffer(true).parse((res, done) => { const c: Buffer[] = []; res.on('data', (x: Buffer) => c.push(x)); res.on('end', () => done(null, Buffer.concat(c))); });
  return [r.status, (r.body as Buffer).subarray(0, 4).toString(), String(r.headers['content-disposition'] ?? '').match(/filename="([^"]+)"/)?.[1] ?? null];
};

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
    expect(skipped).toEqual(['The Job Card prints Magenta and Yellow on the front, which its PDF doesn\'t have']);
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

  test('a Pantone plate finds its ink by its code however either is written; two active inks of one code are said, not guessed', async () => {
    await allProcessInks();
    // The master writes it "Pantone 289C", the designer's PDF "PMS 289 C": the same ink
    const pantone = await inT((ctx) => app.get(ItemsService).create(ctx, { itemType: 'ink', name: 'Pantone 289C' }));
    const reading = await readPdf(await jobPdf(PANTONE_JOB, { spots: ['PMS 289 C'] }));
    const first = await raiseMr((await cardWith(await order(), { frontInkReadingId: reading.id })).card.id);
    expect(first.mr.lines.find((l: { itemId: string }) => l.itemId === pantone.id)?.quantity).toBeCloseTo(0.117, 2);
    // A second active ink of the same code: the plate is not asked, and why is said
    const twin = await inT((ctx) => app.get(ItemsService).create(ctx, { itemType: 'ink', name: 'P 289 C' }));
    const second = await raiseMr((await cardWith(await order(), { frontInkReadingId: reading.id })).card.id);
    expect(second.mr.lines.some((l: { itemId: string }) => l.itemId === pantone.id || l.itemId === twin.id)).toBe(false);
    expect(second.skipped).toContain('PMS 289 C: Pantone 289C and P 289 C are the same ink in the ink master: keep one active (Master › Master Data Check)');
    await inT((ctx) => app.get(ItemsService).setStatus(ctx, twin.id, 0, 'kept twice'));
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

  test('a side with no PDF has its ink estimated from the sheets at the coverage set (owner 2026-12-12: not a fixed 1 Kg), says so, and is marked estimated', async () => {
    await allProcessInks();
    // The fixed % only (earlier PDFs not used: their own test below)
    await inT((ctx) => app.get(SettingsService).set(ctx, 'production.ink_coverage_from_pdfs', false));
    try {
    const reading = await readPdf(await jobPdf('0 0 0 1 k 0 0 1000 1000 re f'));
    const o = await order({}, { processSide: 'both', back: { colors: { c: true, m: false, y: false, k: false, pantone: false } } });
    const { card } = await cardWith(o, { frontInkReadingId: reading.id });
    const { mr, skipped } = await raiseMr(card.id);
    // The back: 2,600 sheets × 0.1935 m² × 25% × 1.2 g/m² ÷ 1000 = 0.151 Kg of cyan; the front's black is measured from its PDF
    expect(mr.lines.find((l: { itemId: string }) => l.itemId === t.inks.c)?.quantity).toBe(0.151);
    expect(mr.lines.find((l: { itemId: string }) => l.itemId === t.inks.k)?.quantity).toBeGreaterThan(0);
    expect(skipped).toContain('The back has no PDF read: its ink is estimated at 25% coverage a colour (System Settings › Production), not measured. Upload the back PDF to work it out');
    const demand = await inT((ctx) => app.get(JobDemandService).required(ctx, card.id));
    expect(demand?.lines.filter((l) => l.itemId === t.inks.c).map((l) => [l.method, l.source])).toEqual([['ink_estimated', 'Ink estimated (no PDF)']]);
    expect(demand?.lines.filter((l) => l.itemId === t.inks.k).map((l) => l.method)).toEqual(['ink']);

    // A bigger job asks more: the estimate follows the sheets, and the coverage is a setting
    await inT((ctx) => app.get(SettingsService).set(ctx, 'production.ink_coverage_unread', 50));
    try {
      const plain = await cardFor(await order({ productId: t.product2 }));
      const old = await raiseMr(plain.card.id);
      const inks = old.mr.lines.filter((l: { itemId: string }) => [t.inks.c, t.inks.m, t.inks.y, t.inks.k].includes(l.itemId)).map((l: { quantity: number }) => l.quantity);
      expect(inks).toHaveLength(4);
      expect(new Set(inks).size).toBe(1);
      expect(inks[0]).toBeGreaterThan(0);
      expect(inks[0]).not.toBe(1);
    } finally {
      await inT((ctx) => app.get(SettingsService).set(ctx, 'production.ink_coverage_unread', 25));
    }
    } finally {
      await inT((ctx) => app.get(SettingsService).set(ctx, 'production.ink_coverage_from_pdfs', true));
    }
  });

  test('a side with no PDF takes the coverage measured on earlier PDFs (owner 2026-12-13): the same product\'s, else the factory\'s, else the setting; said which', async () => {
    await allProcessInks();
    const ink = app.get(InkCalculatorService);
    // The product printed before with a PDF: its back with none is estimated at what its PDFs measured
    const reading = await readPdf(await jobPdf('0 0 0 1 k 0 0 1000 1000 re f'));
    const o = await order({}, { processSide: 'both', back: { colors: { c: true, m: false, y: false, k: false, pantone: false } } });
    const { card } = await cardWith(o, { frontInkReadingId: reading.id });
    const { mr, skipped } = await raiseMr(card.id);
    const own = await inT((ctx) => ink.coverageFor(ctx, null, [o.order.id]));
    expect(own).toMatchObject({ from: 'product' });
    expect(own.readings).toBeGreaterThanOrEqual(1);
    expect(skipped).toContain(`The back has no PDF read: its ink is estimated at ${own.pct}% coverage a colour (the average measured on this product's last ${own.readings} PDF${own.readings === 1 ? '' : 's'}), not measured. Upload the back PDF to work it out`);
    // The sheets × their m² × the measured % × the g/m², said on the line
    const cyan = mr.lines.find((l: { itemId: string }) => l.itemId === t.inks.c);
    expect(cyan?.quantity).toBeGreaterThan(0);
    expect(cyan?.specification).toContain(`× ${own.pct}% coverage ×`);
    // No order named: the factory's recent PDFs, once it has 5 (fewer: the setting)
    for (let i = 1; i <= 4; i += 1) {
      const more = await readPdf(await jobPdf(`0 0 0 1 k 0 0 ${200 * i} 1000 re f`));
      await cardWith(await order({ productId: t.product2 }), { frontInkReadingId: more.id });
    }
    expect(await inT((ctx) => ink.coverageFor(ctx, null, []))).toMatchObject({ from: 'factory' });
    await inT((ctx) => app.get(SettingsService).set(ctx, 'production.ink_coverage_from_pdfs', false));
    try {
      expect(await inT((ctx) => ink.coverageFor(ctx, null, [o.order.id]))).toEqual({ pct: 25, from: 'setting', readings: 0 });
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

  test('a printed side with no PDF read stops Complete unless a reason is given; the reason stays with its warnings; a side read, or one that prints nothing, needs none', async () => {
    // SOB-5 printed K on the back with no back PDF, and the sheet completed without a word: its card asked 1.017 Kg of black
    const reading = await readPdf(await jobPdf('0 0 0 1 k 0 0 1000 1000 re f'));
    const o = await order({}, { processSide: 'both', front: { colors: { c: false, m: false, y: false, k: true, pantone: false } }, back: { colors: { c: false, m: false, y: false, k: true, pantone: false } } });
    const sheet = await plan([{ artworkId: o.aw, ups: 4, productionQty: o.order.quantity }], { frontInkReadingId: reading.id });
    await setStatus(o.aw, 'approved');
    const sob = o.sob.number;
    const refused = `${sheet.number} can't be completed: the back has no PDF read (${sob}: K), so its ink would only be estimated, not measured (System Settings › Production). Upload that side's imposed PDF, or complete it with the reason (at least 5 characters)`;
    expect(await refusal(inT((ctx) => sheets().complete(ctx, sheet.id)))).toBe(refused);
    expect(await refusal(inT((ctx) => sheets().complete(ctx, sheet.id, { withoutPdfReason: 'ok' })))).toBe(refused);
    const done = await inT((ctx) => sheets().complete(ctx, sheet.id, { withoutPdfReason: 'Back PDF comes with the next proof' }));
    expect([done.status, done.completionWarnings[0]]).toEqual(['complete', `Completed without the PDF: the back has no PDF read (${sob}: K); its ink is estimated from the sheets, not measured (System Settings › Production). Reason: Back PDF comes with the next proof`]);
    const logged = await owner.query(`select reason from change_log where doc_id = $1 and action = 'update' and changes::text like '%completionWarnings%'`, [sheet.id]);
    expect(logged.rows.map((r) => r.reason)).toEqual(['Back PDF comes with the next proof']);
    // Both sides read: no reason asked
    const both = await order({ productId: t.product2 }, { processSide: 'both', front: { colors: { c: false, m: false, y: false, k: true, pantone: false } }, back: { colors: { c: false, m: false, y: false, k: true, pantone: false } } });
    const read = await plan([{ artworkId: both.aw, ups: 4, productionQty: both.order.quantity }], { frontInkReadingId: reading.id, backInkReadingId: (await readPdf(await jobPdf('0 0 0 1 k 0 0 500 500 re f'))).id });
    await setStatus(both.aw, 'approved');
    expect((await inT((ctx) => sheets().complete(ctx, read.id))).status).toBe('complete');
    // On the screens' form: the same refusal, then the reason it sends
    const screen = await order({ productId: t.product3 }, { processSide: 'front', front: { colors: { c: true, m: false, y: false, k: false, pantone: false } } });
    const plainSheet = await plan([{ artworkId: screen.aw, ups: 4, productionQty: screen.order.quantity }]);
    await setStatus(screen.aw, 'approved');
    const url = `/compat/admin/job-sheet-preparation/${legacyId(plainSheet.id)}`;
    const no = await http().patch(url).set(as('admin')).send({ jobSheetStatus: 'complete' });
    expect([no.body.status, no.body.message]).toEqual([false, expect.stringMatching(/^JS-\S+ can't be completed: the front has no PDF read \(SOB-\S+: C\)/)]);
    const yes = await http().patch(url).set(as('admin')).send({ jobSheetStatus: 'complete', withoutPdfReason: 'Client sends the PDF later' });
    expect(yes.body.data.jobSheetStatus).toBe('complete');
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

  test('an order increase on a job with its PDF grows its ink on the demand, for all the sheets', async () => {
    await allProcessInks();
    await inT((ctx) => app.get(SettingsService).set(ctx, 'production.ink_rates', { coatedGsm: 1.2, uncoatedGsm: 2.2, uncoatedQualities: [], spotMinimumKg: 0.75 }));
    const reading = await readPdf(await jobPdf('0 0 0 1 k 0 0 1000 1000 re f'));
    const o = await order();
    const { card } = await cardWith(o, { frontInkReadingId: reading.id });
    const { mr } = await raiseMr(card.id);
    const before = mr.lines.find((l: { itemId: string }) => l.itemId === t.inks.k)?.quantity as number;
    await inT((ctx) => flow().updateQuantity(ctx, o.sob.id, { quantity: 12000, reason: 'client increased the order' }));
    const grown = await inT(async (ctx) => cards().orderIncrease(ctx, await who('admin'), card.id));
    expect(grown.extraSheets).toBe(500);
    const after = (await inT((ctx) => mrs().get(ctx, mr.id))).lines.find((l) => l.itemId === t.inks.k);
    expect(after?.quantity).toBeGreaterThan(before);
    expect(after?.specification).toContain('× 1.2 g/m²');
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
      plantId: legacyId(t.ahd), paperType: legacyId(t.paperType), artWork: [legacyId(b.aw)], jobPaperSize: '20x30', frontImage: 'https://files.example/front.png', jobCardNo: '261030-a',
      artWorkDetails: [{ artWorkId: legacyId(b.aw), ups: 4, productionQty: b.order.quantity, gsm: 300 }],
    });
    // Another case is the same number (the current app's rule)
    expect(same.body.message).toBe('Job Sheet number 261030-a is already used');
    expect(await refusal(plan([{ artworkId: b.aw, ups: 4, productionQty: b.order.quantity }], { number: 'not a number!' }))).toMatch(/A Job Sheet number is letters, digits/);

    const sheet = (await inT((ctx) => sheets().list(ctx, { q: '261030-A' }))).data[0];
    await setStatus(a.aw, 'approved');
    await inT((ctx) => sheets().complete(ctx, sheet.id, NO_PDF));
    const first = await inT((ctx) => cards().generate(ctx, { jobSheetId: sheet.id }));
    expect(first.number).toBe('261030-A');
    await inT((ctx) => cards().cancel(ctx, first.id, 'wrong paper on the card'));
    const second = await inT((ctx) => cards().generate(ctx, { jobSheetId: sheet.id }));
    expect(second.number).toBe('261030-A-2');

    // Nothing typed: the numbers of the range, as before
    const auto = await plan([{ artworkId: b.aw, ups: 4, productionQty: b.order.quantity }]);
    expect(auto.number).toMatch(/^JS-\d{4}-\d+$/);
    await setStatus(b.aw, 'approved');
    await inT((ctx) => sheets().complete(ctx, auto.id, NO_PDF));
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

  test('a Job Card is refused once the ArtWork moved to another revision after the sheet was completed', async () => {
    const a = await order();
    await owner.query('update artworks set current_version = 1 where id = $1', [a.aw]);
    const sheet = await plan([{ artworkId: a.aw, ups: 4, productionQty: 10000 }]);
    await setStatus(a.aw, 'approved');
    await complete(sheet.id);
    await owner.query('update artworks set current_version = 2 where id = $1', [a.aw]);
    expect(await refusal(inT((ctx) => cards().generate(ctx, { jobSheetId: sheet.id })))).toMatch(/is now R02, and .+ was completed on R01\. Reopen the sheet and complete it again$/);
    await inT((ctx) => sheets().reopen(ctx, sheet.id, 'New design'));
    await complete(sheet.id);
    expect((await inT((ctx) => cards().generate(ctx, { jobSheetId: sheet.id }))).status).toBe('open');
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

describe('the job calculation (final flow step 9)', () => {
  const calc = () => app.get(JobCalculationService);
  const of = (cardId: string) => inT((ctx) => calc().ofCard(ctx, cardId));
  type Line = { scope: string; itemId: string; itemName: string; quantity: number; uom: string; methodLabel: string; source: string; orderNumber: string | null };
  const linesOf = (s: { lines: unknown[] }) => s.lines as Line[];

  test('frozen when the Job Card is made: paper and ink shared, the sheet\'s revision, the PDF\'s SHA-256, the calculator\'s version', async () => {
    await allProcessInks();
    const reading = await readPdf(await jobPdf('1 0 0 0 k 0 0 500 1000 re f 0 0 0 1 k 500 0 500 1000 re f'));
    const o = await order({}, { processSide: 'front', front: { colors: { c: true, k: true } } });
    const { card } = await cardWith(o, { frontInkReadingId: reading.id });
    const { latest, revisions } = await of(card.id);
    expect([latest?.revision, latest?.calculatorVersion, latest?.sheetRevision, revisions.length]).toEqual([1, 3, card.sheetRevision, 1]);
    expect((latest?.inputs as { front: { sha256: string } }).front.sha256).toBe(reading.sha256);
    const lines = linesOf(latest as { lines: unknown[] });
    expect(lines.filter((l) => l.itemId === t.paper).map((l) => [l.scope, l.quantity, l.uom, l.methodLabel])).toEqual([['shared', card.paperSheets, 'Sheets', 'Parent-sheet calculator']]);
    expect(lines.filter((l) => l.methodLabel === 'Ink Calculator').map((l) => l.scope)).toEqual(['shared', 'shared']);
  });

  test('nothing moved, no new revision; a source that moves makes the next one, and the earlier stays as it was', async () => {
    const { card } = await cardFor(await order());
    await inT((ctx) => cards().update(ctx, card.id, { notes: 'Rush' }));
    expect((await of(card.id)).revisions).toHaveLength(1);
    const first = (await of(card.id)).latest;
    await inT((ctx) => cards().update(ctx, card.id, { wastage: card.wastage + 200 }));
    const after = await of(card.id);
    expect(after.revisions.map((r) => r.revision)).toEqual([2, 1]);
    expect((after.latest?.inputs as { wastage: number }).wastage).toBe(card.wastage + 200);
    const kept = (await owner.query('select inputs, lines from material_calculation_snapshots where card_id = $1 and revision = 1', [card.id])).rows[0];
    expect(kept.inputs.wastage).toBe(card.wastage);
    expect(kept.lines).toEqual(first?.lines);
  });

  test('a laminated job with no routing: its steps are not planned, and its plan says why', async () => {
    const option = await inT((ctx) => app.get(ProcessOptionsService).create(ctx, { kind: 'lamination', name: `Matt ${randomUUID().slice(0, 6)}` }));
    const o = await order({}, { processSide: 'front', front: { colors: { c: true }, laminationIds: [option.id] } });
    const sheet = await plan([{ artworkId: o.aw, ups: 4, productionQty: 10000 }]);
    await setStatus(o.aw, 'approved');
    await inT((ctx) => sheets().complete(ctx, sheet.id, NO_PDF));
    const card = await inT((ctx) => cards().generate(ctx, { jobSheetId: sheet.id }));
    // No routing here: its plan says why (that stops the submit on its own); the materials don't wait for it (owner
    // 2026-11-17: paper, ink and what is typed are known without steps). Lamination with nothing typed is a note
    const first = (await of(card.id)).latest;
    expect(first?.state).toBe('approved');
    expect(first?.notes.join()).not.toMatch(/no other material is entered/);
    expect(card.planBlocks?.join()).toMatch(/no active routing/);
  });

  test('on the screens: the latest and its revisions, with the read right', async () => {
    const { card } = await cardFor(await order());
    const url = `/compat/admin/job-card-generate/${legacyId(card.id)}/calculation`;
    const res = await http().get(url).set('Authorization', `Bearer ${t.users.admin.token}`).expect(200);
    expect([res.body.data.latest.revision, res.body.data.revisions.length]).toEqual([1, 1]);
    await http().get(url).expect(401);
  });
});

describe('a document\'s trail on its display page', () => {
  test('where it came from and what was made from it, by page id, and who changed what; only for its readers', async () => {
    const o = await order();
    const { card } = await cardFor(o);
    const url = `/compat/admin/documents/${legacyId(o.order.id)}/trail`;
    const res = await http().get(url).set('Authorization', `Bearer ${t.users.admin.token}`).expect(200);
    const { document, flow, history } = res.body.data;
    expect(document).toMatchObject({ _id: legacyId(o.order.id), docType: 'OR', number: o.order.number });
    expect(flow.map((f: { docType: string }) => f.docType)).toEqual(expect.arrayContaining(['SOB', 'JS', 'JC']));
    expect(flow.find((f: { docType: string }) => f.docType === 'JC')).toMatchObject({ _id: legacyId(card.id), number: card.number });
    expect(history[0]).toMatchObject({ action: 'create', by: 'admin' });
    // The planner reads Job Sheets and Job Cards, not orders
    await http().get(url).set('Authorization', `Bearer ${t.users.planner.token}`).expect(403);
    await http().get(url).expect(401);
  });
});

describe('Job Material Demand (final flow step 10)', () => {
  const demand = () => app.get(JobDemandService);
  const of = (cardId: string) => inT((ctx) => demand().ofCard(ctx, cardId));

  test('made with the Job Card, following its calculation: numbered from the job, required from the calculation, paper on the print run once', async () => {
    const { card } = await cardFor(await order());
    const d = await of(card.id);
    expect([d?.number, d?.status, d?.snapshotRevision, d?.calculatorVersion]).toEqual([`JMD-${card.number.replace(/^JC-/, '')}`, 'approved', 1, 3]);
    const paper = d?.lines.filter((l) => l.itemId === t.paper);
    expect(paper?.map((l) => [l.scope, l.requiredQty, l.uom, l.method, l.source, l.reserved, l.issued, l.returned, l.remaining])).toEqual([['shared', card.paperSheets, 'Sheets', 'parent_sheet', 'Job Sheet', 0, 0, 0, card.paperSheets]]);
  });

  test('a change of the job changes its demand, once, with the change on its history', async () => {
    const { card } = await cardFor(await order());
    await inT((ctx) => cards().update(ctx, card.id, { notes: 'Rush' }));
    expect((await of(card.id))?.snapshotRevision).toBe(1);
    await inT((ctx) => cards().update(ctx, card.id, { wastage: card.wastage + 200 }));
    const d = await of(card.id);
    expect(d?.snapshotRevision).toBe(2);
    const paper = d?.lines.find((l) => l.itemId === t.paper);
    expect(paper?.requiredQty).toBe(Math.ceil((card.sheetQuantity + card.wastage + 200) / card.paperCut));
    const logged = await owner.query(`select changes from change_log where doc_id = $1`, [d?.id]);
    expect(JSON.stringify(logged.rows.map((r) => r.changes))).toContain('calculation');
  });

  test('a demand that asks nothing yet (made before demands held stock) starts asking the next time its card is saved, with nothing else changed', async () => {
    const { card } = await cardFor(await order());
    const d = await of(card.id);
    // As in a database from before the cutover: the demand and its lines, and nothing held, issued or bought on them
    await owner.query('delete from mr_lines where mr_id = $1', [d?.id]);
    await owner.query('delete from material_requisitions where id = $1', [d?.id]);
    await inT((ctx) => cards().update(ctx, card.id, { notes: 'Saved after the cutover' }));
    expect((await of(card.id))?.snapshotRevision).toBe(1);
    const asked = await owner.query('select m.system_demand, l.item_id, l.quantity::float as q from material_requisitions m join mr_lines l on l.mr_id = m.id where m.id = $1 and l.item_id = $2', [d?.id, t.paper]);
    expect(asked.rows).toEqual([{ system_demand: true, item_id: t.paper, q: card.paperSheets }]);
  });

  test('the cutover migration (0118) gives a demand from before 0116 the same stock lines syncDemand does, once', async () => {
    const { card } = await cardFor(await order());
    const d = await of(card.id);
    const lines = async () => (await owner.query('select line_no, item_id, quantity::float as q, entry_uom, decision, approved_qty::float as a, specification from mr_lines where mr_id = $1 order by line_no', [d?.id])).rows;
    const synced = await lines();
    expect(synced.length).toBeGreaterThan(0);
    await owner.query('delete from mr_lines where mr_id = $1', [d?.id]);
    await owner.query('delete from material_requisitions where id = $1', [d?.id]);
    const sql = readFileSync(join(__dirname, '../drizzle/0118_demand_stock_lines.sql'), 'utf8').split('--> statement-breakpoint');
    for (const statement of sql) await owner.query(statement);
    expect(await lines()).toEqual(synced);
    expect((await owner.query('select system_demand, mr_type, job_doc_id from material_requisitions where id = $1', [d?.id])).rows).toEqual([{ system_demand: true, mr_type: 'job', job_doc_id: card.id }]);
    // 0119: its required date, as the Job Card is planned with
    const required = (await owner.query(`select to_char(min(o.order_date + o.etc_days), 'YYYY-MM-DD') as day from job_card_rows r join orders_received o on o.id = r.order_id where r.card_id = $1`, [card.id])).rows[0].day;
    expect(required).toBeTruthy();
    await owner.query(readFileSync(join(__dirname, '../drizzle/0119_demand_required_by.sql'), 'utf8'));
    expect((await owner.query(`select to_char(required_by, 'YYYY-MM-DD') as day from material_requisitions where id = $1`, [d?.id])).rows[0].day).toBe(required);
    // Run again: nothing more
    for (const statement of sql) await owner.query(statement);
    expect(await lines()).toEqual(synced);
  });

  test('it moves with its Job Card: cancelled, revoked', async () => {
    const { card } = await cardFor(await order());
    await inT((ctx) => cards().cancel(ctx, card.id, 'Client held the job'));
    expect((await of(card.id))?.status).toBe('cancelled');
    await inT((ctx) => cards().revoke(ctx, card.id));
    expect((await of(card.id))?.status).toBe('approved');
  });

  test('on the screens, with the read right', async () => {
    const { card } = await cardFor(await order());
    const url = `/compat/admin/job-card-generate/${legacyId(card.id)}/demand`;
    const res = await http().get(url).set('Authorization', `Bearer ${t.users.admin.token}`).expect(200);
    expect(res.body.data.lines[0].scope).toBe('shared');
    await http().get(url).expect(401);
  });
});

describe('Job Card material: the confidence checks (owner 2026-11-11)', () => {
  const demandOf = (cardId: string) => inT((ctx) => app.get(JobDemandService).ofCard(ctx, cardId));
  const dayAfter = (n: number) => new Date(new Date(`${localToday('Asia/Kolkata')}T00:00:00Z`).getTime() + n * 864e5).toISOString().slice(0, 10);
  const statusOf = async (id: string) => (await owner.query('select status from documents where id = $1', [id])).rows[0].status as string;
  const CMYK = '1 0 0 0 k 0 0 250 1000 re f 0 1 0 0 k 250 0 250 1000 re f 0 0 1 0 k 500 0 250 1000 re f 0 0 0 1 k 750 0 250 1000 re f';
  /** The cartons' routing: sheeting, printing on the sheet's press, (pasting), packing */
  const routed = async ({ paste = false } = {}) => {
    const actor = await who('admin');
    await owner.query(`update machines set operation_kinds = '{printing}', max_colours = 6, speed_per_hour = 8000, make_ready_minutes = 30, make_ready_waste_sheets = 20, running_waste_pct = 1 where id = $1`, [t.machine]);
    await inT(async (ctx) => {
      const machines = app.get(MachinesService);
      const machine = (name: string, machineType: string, kind: string) => machines.create(ctx, { name, machineType, operationKinds: [kind] } as never);
      const bench = await machine('Packing bench', 'Packing', 'packing');
      const cutter = await machine('Cutter', 'Cutting', 'sheeting');
      const [{ category_id: categoryId }] = (await owner.query('select category_id from products where id = $1', [t.product])).rows;
      await app.get(RoutingsService).create(ctx, actor, { categoryId, plantId: t.ahd, steps: [
        { operation: 'sheeting', workCentreId: cutter.id }, { operation: 'printing' },
        ...(paste ? [{ operation: 'pasting', workCentreId: (await machine('Gluer', 'Pasting', 'pasting')).id }] : []),
        { operation: 'packing', workCentreId: bench.id, required: true },
      ] } as never);
    });
  };
  const stock = (itemId: string, quantity: number) => inT((ctx) => app.get(StockLedgerService).post(ctx, { lines: [
    { movementType: 'opening', itemId, storageLocationId: t.store, quantity, rate: 1 },
  ] }));
  const inksIn = async () => { for (const k of ['c', 'm', 'y', 'k', 'pantone'] as const) await stock(t.inks[k], 100); };
  const plateDone = async (sheetId: string) => {
    const made = await inT((ctx) => app.get(ProcessStepsService).makeFromSheet(ctx, { jobSheetId: sheetId, kind: 'printing_plate' }));
    await setStatus(made.steps[0].id, 'done');
  };
  /** An open job of one order, its plate made, on its demand */
  const openJob = async (productId = t.product) => {
    const o = await order({ productId });
    const { card, sheet } = await cardFor(o);
    await plateDone(sheet.id);
    const { mr } = await raiseMr(card.id);
    return { o, card, sheet, mr };
  };
  /** All the MR needs is held for the job now */
  const stockComplete = (mrId: string) => inT((ctx) => mrs().stockComplete(ctx, mrId));
  type Material = { itemName: string; needed: number; reserved: number; issued: number; free: number; onHand: number; short: number };
  const paperOf = async (cardId: string) => (await inT((ctx) => cards().materials(ctx, cardId))).materials.find((m) => m.itemId === t.paper) as Material;
  const paperLine = async (mrId: string) => (await inT((ctx) => mrs().get(ctx, mrId))).lines.find((l: { itemId: string }) => l.itemId === t.paper) as { id: string; quantity: number; issuedQty: number; stillToIssue: number };
  const issue = (mrId: string, lineId: string, quantity: number) => inT(async (ctx) => {
    const slips = app.get(MaterialIssueService);
    const slip = await slips.create(ctx, { mrId, issuedTo: t.users.admin.id, lines: [{ mrLineId: lineId, quantity }] } as never);
    return slips.issue(ctx, slip.id);
  });
  /** What is held of the paper never passes what is on hand */
  const heldWithinStock = async () => {
    const a = await inT((ctx) => app.get(ReservationService).allocation(ctx, t.paper, t.ahd));
    const held = [...a.reserved.values()].reduce((x, y) => x + y, 0);
    expect(held).toBeLessThanOrEqual(a.onHand);
    expect(held + a.free).toBeLessThanOrEqual(a.onHand + 1e-9);
  };

  test('D4: two jobs on paper for one, holds by need date (the setting): the one needed first holds it all and is Stock Complete; the other is short; nothing held twice', async () => {
    await allProcessInks();
    await routed();
    await inksIn();
    await inT((ctx) => app.get(SettingsService).set(ctx, HOLD_ORDER, 'need_date'));
    for (let round = 0; round < 3; round += 1) {
      const a = await openJob();
      const b = await openJob(t.product2);
      // Odd rounds: the second job is needed first, so its demand holds the paper
      if (round % 2) await owner.query('update material_requisitions set required_by = $2 where id = $1', [b.mr.id, dayAfter(1)]);
      const { needed } = await paperOf(a.card.id);
      expect((await paperOf(b.card.id)).needed).toBe(needed);
      await stock(t.paper, needed);
      const [winner, loser] = round % 2 ? [b, a] : [a, b];
      expect((await paperOf(winner.card.id)).reserved, `round ${round}`).toBe(needed);
      expect((await paperOf(loser.card.id)).reserved, `round ${round}`).toBe(0);
      expect([await stockComplete(winner.mr.id), await stockComplete(loser.mr.id)], `round ${round}`).toEqual([true, false]);
      await heldWithinStock();
      // The one left behind goes and the winner takes its paper, so the next round starts with no stock and no one waiting
      await inT((ctx) => cards().cancel(ctx, loser.card.id, 'no paper for it this week'));
      await setStatus(winner.card.id, 'not_started');
      await issue(winner.mr.id, (await paperLine(winner.mr.id)).id, needed);
    }
  });

  test('D2: paper on an approved requisition, on a sent PO, or received but in QC is not held for the job; accepted by QC, it is held and the MR is Stock Complete', async () => {
    await allProcessInks();
    await routed();
    await inksIn();
    const a = await openJob();
    const { needed } = await paperOf(a.card.id);
    const actor = await who('admin');
    const stillShort = async () => {
      expect((await paperOf(a.card.id)).reserved).toBe(0);
      expect(await stockComplete(a.mr.id)).toBe(false);
    };
    // A requisition for the paper, approved
    const planning = app.get(PlanningService);
    const prq = await inT((ctx) => planning.stockRequisition(ctx, actor, { plantId: t.ahd, reason: 'paper for the job', lines: [{ itemId: t.paper, quantity: needed }] }));
    expect((await inT((ctx) => planning.decide(ctx, actor, prq.id, 'approve'))).status).toBe('approved');
    await stillShort();
    // A PO for it, sent to the supplier
    const supplier = await inT((ctx) => app.get(SuppliersService).create(ctx, { name: 'Shree Paper Mart', gstin: gstin('24AABCP4321D1Z'), city: 'Ahmedabad', itemTypes: ['paper'] } as never));
    const draft = await inT((ctx) => app.get(DirectPoService).create(ctx, actor, { supplierId: supplier.id, plantId: t.ahd, deliveryDate: dayAfter(5), modeOfTransport: 'road', lines: [{ itemId: t.paper, quantity: needed, rate: 4, gstPercent: 12 }] } as never));
    const po = await inT((ctx) => app.get(PoService).send(ctx, draft.id, 'manual', actor));
    expect(po.number).toBeTruthy();
    await stillShort();
    // Received, in QC: quality stock, not the job's
    const grns = app.get(GrnService);
    const grn = await inT((ctx) => grns.create(ctx, { poId: draft.id, storageLocationId: t.store, challanNo: 'DC-1', lines: [{ poLineId: draft.lines[0].id, quantity: needed }] } as never, actor));
    await inT((ctx) => grns.sendToQc(ctx, grn.id, actor));
    expect((await paperOf(a.card.id)).onHand).toBe(0);
    await stillShort();
    // QC accepts it: usable, held for the job, and it goes
    const inQc = await inT((ctx) => grns.get(ctx, grn.id));
    await inT((ctx) => grns.recordQc(ctx, actor, grn.id, { lines: [{ lineId: inQc.lines[0].id, accepted: needed }] } as never));
    expect((await paperOf(a.card.id)).reserved).toBe(needed);
    expect(await stockComplete(a.mr.id)).toBe(true);
  });

  test('B1: on an open job, a new cut and a new imposed PDF each reach the demand: paper by (sheets + wastage) ÷ cut, ink by the PDF, on a new calculation', async () => {
    await allProcessInks();
    const black = await readPdf(await jobPdf('0 0 0 1 k 0 0 1000 1000 re f'));
    const o = await order({}, { processSide: 'front', front: { colors: { c: true, k: true } } });
    const { sheet, card } = await cardWith(o, { frontInkReadingId: black.id });
    const inksOf = (d: Awaited<ReturnType<typeof demandOf>>) => d?.lines.filter((l) => l.method === 'ink').map((l) => l.itemId);
    const first = await demandOf(card.id);
    expect([first?.snapshotRevision, inksOf(first)]).toEqual([1, [t.inks.k]]);
    // The cut: the paper line and the stock line follow, on revision 2, with the change on its history
    const cut = await inT((ctx) => cards().update(ctx, card.id, { paperCut: 3 }));
    expect(cut.paperSheets).toBe(Math.ceil((card.sheetQuantity + card.wastage) / 3));
    const second = await demandOf(card.id);
    expect(second?.snapshotRevision).toBe(2);
    expect(second?.lines.find((l) => l.itemId === t.paper)?.requiredQty).toBe(cut.paperSheets);
    expect((await paperLine(second?.id as string)).quantity).toBe(cut.paperSheets);
    const logged = await owner.query(`select changes from change_log where doc_id = $1`, [second?.id]);
    expect(JSON.stringify(logged.rows.map((r) => r.changes))).toContain('calculation');
    // The PDF is the Job Sheet's: the card is cancelled, the sheet reopened and given the new PDF, and the new card asks its ink
    await inT((ctx) => cards().cancel(ctx, card.id, 'wrong PDF imposed'));
    expect(await statusOf(second?.id as string)).toBe('cancelled');
    await inT((ctx) => sheets().reopen(ctx, sheet.id, 'new imposed PDF'));
    const cyan = await readPdf(await jobPdf('1 0 0 0 k 0 0 1000 1000 re f'));
    await inT((ctx) => sheets().update(ctx, sheet.id, { frontInkReadingId: cyan.id }));
    await inT((ctx) => sheets().complete(ctx, sheet.id, NO_PDF));
    const next = await inT((ctx) => cards().generate(ctx, { jobSheetId: sheet.id }));
    const third = await demandOf(next.id);
    expect(inksOf(third)).toEqual([t.inks.c]);
    expect((await raiseMr(next.id)).mr.lines.map((l: { itemId: string }) => l.itemId)).not.toContain(t.inks.k);
    const calc = (await inT((ctx) => app.get(JobCalculationService).ofCard(ctx, next.id))).latest;
    expect((calc?.inputs as { front: { sha256: string } }).front.sha256).toBe(cyan.sha256);
  });

  test('D6/C3: an issue to a job takes only its own hold and free stock, never another job\'s; no other outflow takes a held sheet', async () => {
    await allProcessInks();
    await routed();
    await inksIn();
    const a = await openJob();
    const b = await openJob(t.product2);
    const { needed, itemName } = await paperOf(a.card.id);
    await stock(t.paper, needed * 2);
    // B grows: it asks more than it holds, and nothing is free
    await inT((ctx) => flow().updateQuantity(ctx, b.o.sob.id, { quantity: 12000, reason: 'client increased the order' }));
    await inT(async (ctx) => cards().orderIncrease(ctx, await who('admin'), b.card.id));
    const bPaper = await paperOf(b.card.id);
    expect([bPaper.needed, bPaper.reserved, bPaper.free]).toEqual([1550, needed, 0]);
    const aNumber = (await demandOf(a.card.id))?.number;
    const bLine = await paperLine(b.mr.id);
    // Material goes to jobs submitted to production (F3)
    await setStatus(a.card.id, 'not_started');
    await setStatus(b.card.id, 'not_started');
    expect(await refusal(issue(b.mr.id, bLine.id, needed + 1))).toContain(`Only ${needed} Sheets of ${itemName} can be taken here (this MR's ${needed} reserved + 0 free): ${needed} Sheets are reserved for ${aNumber}`);
    await issue(b.mr.id, bLine.id, needed);
    // Left: A's hold only. Scrap or an issue with no MR can't take it
    const ledger = app.get(StockLedgerService);
    const out = (movementType: string) => inT((ctx) => ledger.post(ctx, { reason: 'damaged in the store', lines: [{ movementType, itemId: t.paper, storageLocationId: t.store, quantity: 1 }] } as never));
    expect(await refusal(out('scrap'))).toBe(`Only 0 Sheets of ${itemName} can be taken here: ${needed} Sheets are reserved for ${aNumber}`);
    expect(await refusal(out('issue'))).toBe(`Only 0 Sheets of ${itemName} can be taken here: ${needed} Sheets are reserved for ${aNumber}`);
    expect((await paperOf(a.card.id)).reserved).toBe(needed);
    await heldWithinStock();
    // A takes its own
    const aLine = await paperLine(a.mr.id);
    await issue(a.mr.id, aLine.id, needed);
    expect((await paperOf(a.card.id)).issued).toBe(needed);
  });

  test('issued in full, then its order grew and the extra was rejected at Review: nothing is left to issue, so the MR is fulfilled (ERP deep dive 2026-12-22)', async () => {
    await routed();
    await inT((ctx) => app.get(SettingsService).set(ctx, JOB_DEMAND_REVIEW, true));
    const demands = app.get(JobDemandService);
    const statusOf = async (id: string) => (await owner.query('select status from documents where id = $1', [id])).rows[0].status as string;
    const j = await openJob();
    await inT((ctx) => demands.review(ctx, j.mr.id, 'approve'));
    await stock(t.paper, 100000);
    // The order grows while the job is open: it asks more paper, the extra waits for Review; submitted, the approved
    // part is issued in full
    await inT((ctx) => flow().updateQuantity(ctx, j.o.sob.id, { quantity: 12000, reason: 'client increased the order' }));
    await inT(async (ctx) => cards().orderIncrease(ctx, await who('admin'), j.card.id));
    await setStatus(j.card.id, 'not_started');
    const lines = (await inT((ctx) => mrs().get(ctx, j.mr.id))).lines as { id: string; itemId: string; decision: string; quantity: number; approvedQty: number | null; stillToIssue: number }[];
    const paper = lines.find((l) => l.itemId === t.paper) as (typeof lines)[number];
    expect(paper.quantity).toBeGreaterThan(paper.approvedQty as number);
    await issue(j.mr.id, paper.id, paper.stillToIssue);
    // The inks are floor stock, used at the Operation Cards: taken as used in full here
    for (const l of lines.filter((x) => x.itemId !== t.paper)) await owner.query('update mr_lines set issued_qty = approved_qty where id = $1', [l.id]);
    expect(await statusOf(j.mr.id)).toBe('approved');
    // Every extra rejected: what was approved is all out, nothing waits
    const grown = lines.filter((l) => l.quantity > (l.approvedQty ?? 0));
    await inT((ctx) => demands.reviewLines(ctx, j.mr.id, grown.map((l) => ({ lineId: l.id, decision: 'reject' as const, reason: 'the client takes the old quantity' }))));
    expect(await statusOf(j.mr.id)).toBe('fulfilled');
  });

});

describe('A Job Card\'s MR is reviewed before its stock is held (owner 2026-11-11)', () => {
  const reviewOn = () => inT((ctx) => app.get(SettingsService).set(ctx, JOB_DEMAND_REVIEW, true));
  const demands = () => app.get(JobDemandService);
  const decide = (id: string, decision: 'approve' | 'send_back', reason?: string) => inT((ctx) => demands().review(ctx, id, decision, reason));
  const statusOf = async (id: string) => (await owner.query('select status from documents where id = $1', [id])).rows[0].status as string;
  const stock = (itemId: string, quantity: number) => inT((ctx) => app.get(StockLedgerService).post(ctx, { lines: [
    { movementType: 'opening', itemId, storageLocationId: t.store, quantity, rate: 1 },
  ] }));
  const paperOf = async (cardId: string) => (await inT((ctx) => cards().materials(ctx, cardId))).materials.find((m: { itemId: string }) => m.itemId === t.paper) as { needed: number; reserved: number };
  const paperLine = async (mrId: string) => (await inT((ctx) => mrs().get(ctx, mrId))).lines.find((l: { itemId: string }) => l.itemId === t.paper) as { decision: string; quantity: number; approvedQty: number | null };
  const stockComplete = (mrId: string) => inT((ctx) => mrs().stockComplete(ctx, mrId));
  const job = async () => {
    const o = await order();
    const { card } = await cardFor(o);
    const { mr } = await raiseMr(card.id);
    return { card, mr };
  };

  test('with the review off (the default of these tests) the MR is approved as it is made', async () => {
    const { mr } = await job();
    expect(await statusOf(mr.id)).toBe('approved');
    expect((await paperLine(mr.id)).decision).toBe('approved');
  });

  test('made waiting for its review: nothing held, planning counts it, Release says why; approved, its stock is held', async () => {
    await reviewOn();
    const { card, mr } = await job();
    expect(await statusOf(mr.id)).toBe('pending_approval');
    expect((await inT((ctx) => mrs().get(ctx, mr.id))).lines.every((l: { decision: string }) => l.decision === 'pending')).toBe(true);
    const { needed } = await paperOf(card.id);
    // Planning sees the need while it waits: with no stock, the paper is to buy
    const run = await inT((ctx) => app.get(PlanningService).run(ctx, { companyId: t.companyId }));
    const paper = run.proposals.filter((p: { itemId: string }) => p.itemId === t.paper);
    expect(paper.map((p: { action: string; shortage: number }) => [p.action, p.shortage])).toEqual([['buy', needed]]);
    // In stock, but held for no one until it is approved
    await stock(t.paper, needed + 500);
    expect((await paperOf(card.id)).reserved).toBe(0);
    expect([await statusOf(mr.id), await stockComplete(mr.id)]).toEqual(['pending_approval', false]);
    await decide(mr.id, 'approve');
    expect(await statusOf(mr.id)).toBe('approved');
    expect(await paperLine(mr.id)).toMatchObject({ decision: 'approved', approvedQty: needed });
    expect((await paperOf(card.id)).reserved).toBe(needed);
    // Reviewed: what the job waits for now is stock (only the paper is in stock here, its inks are not)
    expect(await stockComplete(mr.id)).toBe(false);
  });

  test('sent back only with a reason; the Job Card corrected, it waits again; only one waiting is decided', async () => {
    await reviewOn();
    const { card, mr } = await job();
    expect(await refusal(decide(mr.id, 'send_back', ''))).toBe('Say why it is sent back (at least 3 characters)');
    await decide(mr.id, 'send_back', 'The extra sheets are too few');
    expect(await statusOf(mr.id)).toBe('sent_back');
    expect(await refusal(decide(mr.id, 'approve'))).toBe(`${mr.number} is sent back: only an MR waiting for its review is approved or sent back`);
    await inT((ctx) => cards().update(ctx, card.id, { wastage: 150 }));
    expect(await statusOf(mr.id)).toBe('pending_approval');
  });

  test('approved, then it asks more: the approved part stays held, the extra waits and the MR is not Stock Complete; less is lowered at once', async () => {
    await reviewOn();
    const { card, mr } = await job();
    await stock(t.paper, 100000);
    await decide(mr.id, 'approve');
    const before = (await paperOf(card.id)).needed;
    expect((await paperOf(card.id)).reserved).toBe(before);

    await inT((ctx) => cards().update(ctx, card.id, { wastage: 400 }));
    const more = (await paperOf(card.id)).needed;
    expect(more).toBeGreaterThan(before);
    // It stays approved (owner 2026-11-23): only the extra waits, on the Review page
    expect(await statusOf(mr.id)).toBe('approved');
    expect(await paperLine(mr.id)).toMatchObject({ decision: 'approved', quantity: more, approvedQty: before });
    // What was approved stays held; the extra waits for its review, and Stock Complete with it
    expect((await paperOf(card.id)).reserved).toBe(before);
    expect(await stockComplete(mr.id)).toBe(false);
    await decide(mr.id, 'approve');
    expect(await statusOf(mr.id)).toBe('approved');
    expect((await paperOf(card.id)).reserved).toBe(more);

    // Less: lowered at once, its stock freed, no review
    await inT((ctx) => cards().update(ctx, card.id, { wastage: 0 }));
    const less = (await paperOf(card.id)).needed;
    expect(less).toBeLessThan(more);
    expect(await statusOf(mr.id)).toBe('approved');
    expect(await paperLine(mr.id)).toMatchObject({ quantity: less, approvedQty: less });
    expect((await paperOf(card.id)).reserved).toBe(less);
  });
});

describe('A Job Card\'s MR is made by its Create MR button and reviewed item by item (owner 2026-11-11)', () => {
  const settingOn = (key: string) => inT((ctx) => app.get(SettingsService).set(ctx, key, true));
  const demands = () => app.get(JobDemandService);
  const statusOf = async (id: string) => (await owner.query('select status from documents where id = $1', [id])).rows[0].status as string;
  const demandIdOf = async (cardId: string) => (await owner.query('select id from job_material_demands where card_id = $1', [cardId])).rows[0].id as string;
  const stock = (itemId: string, quantity: number) => inT((ctx) => app.get(StockLedgerService).post(ctx, { lines: [
    { movementType: 'opening', itemId, storageLocationId: t.store, quantity, rate: 1 },
  ] }));
  const paperOf = async (cardId: string) => (await inT((ctx) => cards().materials(ctx, cardId))).materials.find((m: { itemId: string }) => m.itemId === t.paper) as { needed: number; reserved: number };
  const stockComplete = (mrId: string) => inT((ctx) => mrs().stockComplete(ctx, mrId));
  const linesOf = async (id: string) => (await inT((ctx) => mrs().get(ctx, id))).lines as { id: string; itemId: string; decision: string; quantity: number; approvedQty: number | null; decisionReason: string | null }[];
  const decide = (id: string, decisions: { lineId: string; decision: 'approve' | 'hold' | 'reject'; reason?: string; quantity?: number }[]) => inT((ctx) => demands().reviewLines(ctx, id, decisions));
  const job = async () => {
    const o = await order();
    const { card } = await cardFor(o);
    return card;
  };
  const madeAndWaiting = async () => {
    await settingOn(JOB_DEMAND_BUTTON);
    await settingOn(JOB_DEMAND_REVIEW);
    const card = await job();
    const made = await inT((ctx) => demands().createMr(ctx, card.id));
    const lines = await linesOf(made.id);
    return { card, id: made.id, number: made.number, paper: lines.find((l) => l.itemId === t.paper) as (typeof lines)[number], others: lines.filter((l) => l.itemId !== t.paper) };
  };

  test('made with the Job Card as a draft: no MR, nothing held, Release says to press Create MR; made, it waits on Review; made once', async () => {
    await settingOn(JOB_DEMAND_BUTTON);
    await settingOn(JOB_DEMAND_REVIEW);
    const card = await job();
    const demandId = await demandIdOf(card.id);
    expect(await statusOf(demandId)).toBe('draft');
    expect((await inT((ctx) => mrs().ofJob(ctx, card.id))).length).toBe(0);
    const made = await inT((ctx) => demands().createMr(ctx, card.id));
    expect(made).toMatchObject({ id: demandId, status: 'pending_approval' });
    expect((await linesOf(demandId)).every((l) => l.decision === 'pending')).toBe(true);
    expect(await refusal(inT((ctx) => demands().createMr(ctx, card.id)))).toBe(`${card.number}'s MR ${made.number} is already made`);
  });

  test('over the screens: Create MR says it is approved with the review off; the list row and the plan page read its MR as the card\'s own page (audit JOBCARD-PLANNING-06, -11, -12)', async () => {
    await settingOn(JOB_DEMAND_BUTTON);
    const card = await job();
    const id = legacyId(card.id);
    const made = await http().post(`/compat/admin/job-card-generate/${id}/mr`).set(as('admin')).expect(200);
    expect(made.body.message).toBe(`${made.body.data.number} made and approved: its stock is held`);
    const one = (await http().get(`/compat/admin/job-card-generate/${id}`).set(as('admin')).expect(200)).body.data;
    const row = (await http().get('/compat/admin/job-card-generate?limit=10').set(as('admin')).expect(200)).body.data.data.find((r: { _id: string }) => r._id === id);
    expect([one.mrCreated, one.demandStatus]).toEqual([true, 'approved']);
    expect([row.materialRequisitionId, row.mrCreated, row.demandStatus]).toEqual([one.materialRequisitionId, one.mrCreated, one.demandStatus]);
    expect((await http().get(`/compat/admin/production-planning/${id}`).set(as('admin')).expect(200)).body.data.mr.number).toBe(made.body.data.number);
    // The details popup's MR lines are named, with their unit; no money is sent
    const details = (await http().get(`/compat/admin/job-card-generate/${id}/full-details`).set(as('admin')).expect(200)).body.data;
    const paper = details.materialRequisitions[0].items.find((l: { itemId: string }) => l.itemId === legacyId(t.paper));
    expect([paper?.itemName, paper?.unit]).toEqual([expect.any(String), 'Sheets']);
    expect(details.financials).toBeUndefined();
    expect(details.summary.totalMaterialItems).toBe(details.materials.materials.length);
  });

  test('with the review off, Create MR makes it approved, holding at once', async () => {
    await settingOn(JOB_DEMAND_BUTTON);
    const card = await job();
    const { needed } = await paperOf(card.id);
    await stock(t.paper, needed);
    expect((await inT((ctx) => demands().createMr(ctx, card.id))).status).toBe('approved');
    expect((await paperOf(card.id)).reserved).toBe(needed);
  });

  test('item by item: an approved item holds at once; some on hold (owner 2026-11-26), it is approved and the held ones wait; released, all approved', async () => {
    const { card, id, paper, others } = await madeAndWaiting();
    const { needed } = await paperOf(card.id);
    await stock(t.paper, needed + 100);
    // Every item needs a decision
    expect(await refusal(decide(id, [{ lineId: paper.id, decision: 'approve' }]))).toMatch(/^Every item needs a decision/);
    await decide(id, [{ lineId: paper.id, decision: 'approve' }, ...others.map((l) => ({ lineId: l.id, decision: 'hold' as const }))]);
    expect(await statusOf(id)).toBe('approved');
    expect((await paperOf(card.id)).reserved).toBe(needed);
    expect(await refusal(decide(id, [{ lineId: paper.id, decision: 'reject', reason: 'not this paper' }]))).toMatch(/is already approved$/);
    await decide(id, others.map((l) => ({ lineId: l.id, decision: 'approve' as const })));
    expect(await statusOf(id)).toBe('approved');
    expect((await linesOf(id)).every((l) => l.decision === 'approved' && l.approvedQty === l.quantity)).toBe(true);
  });

  test('approved for less than the Job Card asks (owner 2026-11-23: enough for the job), with why; never more, never with no reason; the job then needs what was approved', async () => {
    const { id, paper, others } = await madeAndWaiting();
    const rest = others.map((l) => ({ lineId: l.id, decision: 'approve' as const }));
    expect(await refusal(decide(id, [{ lineId: paper.id, decision: 'approve', quantity: paper.quantity - 1 }, ...rest]))).toMatch(/say why less than the Job Card asks is approved/);
    expect(await refusal(decide(id, [{ lineId: paper.id, decision: 'approve', quantity: paper.quantity + 1, reason: 'more' }, ...rest]))).toMatch(/no more than the .* the Job Card asks can be approved/);
    expect(await refusal(decide(id, [{ lineId: paper.id, decision: 'reject' }, ...rest]))).toMatch(/say why it is rejected/);
    await decide(id, [{ lineId: paper.id, decision: 'approve', quantity: paper.quantity - 100, reason: 'Enough for the job' }, ...rest]);
    const after = (await linesOf(id)).find((l) => l.id === paper.id) as { approvedQty: number; quantity: number };
    expect(after.approvedQty).toBe(paper.quantity - 100);
    expect(await statusOf(id)).toBe('approved');
    // Not taken for an extra the Job Card asks: the MR stays approved
    expect((await owner.query('select decision_reason from mr_lines where id = $1', [paper.id])).rows[0].decision_reason).toBe('Approved less: Enough for the job');
  });

  test('an item rejected sends it back, the approved ones still held; the Job Card corrected, the rejected item is asked again', async () => {
    const { card, id, paper, others } = await madeAndWaiting();
    const { needed } = await paperOf(card.id);
    await stock(t.paper, needed + 1000);
    const [first, ...rest] = others;
    await decide(id, [{ lineId: paper.id, decision: 'approve' }, { lineId: first.id, decision: 'reject', reason: 'Wrong film for this job' }, ...rest.map((l) => ({ lineId: l.id, decision: 'approve' as const }))]);
    expect(await statusOf(id)).toBe('sent_back');
    expect((await paperOf(card.id)).reserved).toBe(needed);
    await inT((ctx) => cards().update(ctx, card.id, { wastage: 150 }));
    expect(await statusOf(id)).toBe('pending_approval');
    const again = (await linesOf(id)).find((l) => l.id === first.id);
    expect(again).toMatchObject({ decision: 'pending', decisionReason: 'Resubmitted (rejected: Wrong film for this job)' });
    await decide(id, [{ lineId: first.id, decision: 'approve' }, ...(await linesOf(id)).filter((l) => l.id !== first.id && l.decision === 'approved' && l.quantity > (l.approvedQty ?? 0)).map((l) => ({ lineId: l.id, decision: 'approve' as const }))]);
    expect(await statusOf(id)).toBe('approved');
  });

  test('approved, what stock lacks is sent for RFQ from it, as any MR', async () => {
    const { id, paper, others } = await madeAndWaiting();
    await decide(id, [paper, ...others].map((l) => ({ lineId: l.id, decision: 'approve' as const })));
    const figures = await inT((ctx) => mrs().figures(ctx, id));
    expect(figures.find((f: { lineId: string }) => f.lineId === paper.id)?.figures.toRfq).toBe(paper.quantity);
    await inT(async (ctx) => mrs().sendForRfq(ctx, await who('admin'), id, [paper.id]));
    expect((await linesOf(id)).find((l) => l.id === paper.id)).toBeTruthy();
    expect((await owner.query('select sent_for_rfq_at from mr_lines where id = $1', [paper.id])).rows[0].sent_for_rfq_at).not.toBeNull();
  });

  test('with no MR made it is cancelled with its Job Card and back as a draft with it', async () => {
    await settingOn(JOB_DEMAND_BUTTON);
    const card = await job();
    const demandId = await demandIdOf(card.id);
    await inT((ctx) => cards().cancel(ctx, card.id, 'client cancelled'));
    expect(await statusOf(demandId)).toBe('cancelled');
    await inT((ctx) => cards().revoke(ctx, card.id, 'client came back'));
    expect(await statusOf(demandId)).toBe('draft');
  });
});

describe('Submit to Production (manufacturing F2: ERPNext\'s Work Order submit, stop and re-open)', () => {
  const jobs = () => app.get(ProductionJobService);
  const statusOf = async (id: string) => (await owner.query('select status from documents where id = $1', [id])).rows[0].status as string;
  const ownFloorStock = new Set<string>();
  // Opening stock where the item lives: a floor item (inks) on the Production Floor, any other in the store
  const stock = async (itemId: string, quantity: number) => {
    const [{ stock_section: section }] = (await owner.query('select stock_section from items where id = $1', [itemId])).rows;
    const at = section === 'floor' ? (await floorPlace()).id : t.store;
    // A floor item a test put on the floor itself, at its own price: nothing more opened for it
    if (section === 'floor' && ownFloorStock.has(itemId)) return null;
    return inT((ctx) => app.get(StockLedgerService).post(ctx, { lines: [{ movementType: 'opening', itemId, storageLocationId: at, quantity, rate: 1 }] }));
  };
  const routed = async () => {
    const actor = await who('admin');
    await owner.query(`update machines set operation_kinds = '{printing}', max_colours = 6, speed_per_hour = 8000, make_ready_minutes = 30, make_ready_waste_sheets = 0, running_waste_pct = 0 where id = $1`, [t.machine]);
    await inT(async (ctx) => {
      const machines = app.get(MachinesService);
      const bench = await machines.create(ctx, { name: 'Packing bench', machineType: 'Packing', operationKinds: ['packing'] } as never);
      const cutter = await machines.create(ctx, { name: 'Cutter', machineType: 'Cutting', operationKinds: ['sheeting'] } as never);
      const [{ category_id: categoryId }] = (await owner.query('select category_id from products where id = $1', [t.product])).rows;
      await app.get(RoutingsService).create(ctx, actor, { categoryId, plantId: t.ahd, steps: [{ operation: 'sheeting', workCentreId: cutter.id }, { operation: 'printing' }, { operation: 'packing', workCentreId: bench.id, required: true }] } as never);
    });
  };
  const plateDone = async (sheetId: string) => {
    const made = await inT((ctx) => app.get(ProcessStepsService).makeFromSheet(ctx, { jobSheetId: sheetId, kind: 'printing_plate' }));
    await setStatus(made.steps[0].id, 'done');
  };
  /** An open job: routed, its MR made; its plate made and its material in stock unless asked not to */
  const openJob = async ({ plate = true, stocked = true } = {}) => {
    await allProcessInks();
    const o = await order();
    const { card, sheet } = await cardFor(o);
    if (plate) await plateDone(sheet.id);
    const { mr } = await raiseMr(card.id);
    if (stocked) for (const l of mr.lines) await stock(l.itemId, l.quantity);
    return { o, card, sheet, mr };
  };
  const opcRows = (cardId: string) => owner.query(`select o.seq, o.operation, d.number, d.status, o.planned_in from operation_cards o join documents d on d.id = o.id where o.card_id = $1 order by o.created_at, o.seq`, [cardId]).then((r) => r.rows);

  beforeEach(async () => { await routed(); });

  test('refused while its check blocks, saying each block; once the plate is made and the stock held it goes, freezing the check and making one Operation Card per step', async () => {
    const { card, sheet } = await openJob({ plate: false, stocked: false });
    const before = await inT((ctx) => jobs().check(ctx, card.id));
    expect(before.items.filter((i) => i.state === 'block').map((i) => i.key)).toEqual(expect.arrayContaining(['tool:Printing Plate', 'mr', 'materials']));
    expect(await refusal(inT((ctx) => jobs().submit(ctx, card.id)))).toMatch(new RegExp(`^${card.number} can't be submitted to production\\. .*Printing Plate: Not made yet.*stock not complete`));
    expect(await statusOf(card.id)).toBe('open');
    await plateDone(sheet.id);
    for (const l of (await inT((ctx) => mrs().ofJob(ctx, card.id)))[0].lines) await stock(l.itemId, l.quantity);
    const done = await inT((ctx) => jobs().submit(ctx, card.id), 'planner');
    expect(done.status).toBe('not_started');
    expect(done.operations.map((o) => [o.operation, o.status, o.machineName])).toEqual([['sheeting', 'open', 'Cutter'], ['printing', 'open', expect.any(String)], ['packing', 'open', 'Packing bench']]);
    expect(done.operations.every((o) => /^OPC-\d{4}-\d{4}$/.test(o.number as string))).toBe(true);
    expect(done.operations[1].plannedIn).toBeGreaterThan(0);
    expect(done.submitted?.checks.every((c) => c.state !== 'block')).toBe(true);
    // Its Operation Cards are documents of the job's flow
    const flowOf = await inT((ctx) => app.get(DocumentService).flow(ctx, card.id));
    expect(flowOf.filter((f) => f.docType === 'OPC').length).toBe(3);
    // Submitted once: again is refused
    expect(await refusal(inT((ctx) => jobs().submit(ctx, card.id)))).toBe(`${card.number} is not started: only an open Job Card is submitted to production`);
  });

  test('a process type of the factory\'s own (owner 2026-11-17): added in Setup, ticked on the SOB, in the routing and on a machine; the Job Card plans its step, Submit makes its Operation Card; inactive, no new SOB ticks it', async () => {
    const types = app.get(OperationTypesService);
    const wp = await inT((ctx) => types.create(ctx, { label: 'Window patching', stage: 'piece', usesMaterial: true }));
    expect(wp).toMatchObject({ code: 'window_patching', label: 'Window patching', stage: 'piece', perSide: false, usesMaterial: true, status: 1 });
    expect(await refusal(inT((ctx) => types.create(ctx, { label: 'window  patching', stage: 'piece' })))).toBe('A process type Window patching already exists');
    expect(await refusal(inT((ctx) => types.create(ctx, { label: 'Pasting', stage: 'piece' })))).toBe('Pasting is a built-in process type already: use it as it is');
    expect(await refusal(inT((ctx) => types.create(ctx, { label: 'Braille', stage: 'pack' })))).toBe('Where it runs: on the sheet (sheet) or on the pieces (piece)');
    expect(await refusal(inT((ctx) => types.create(ctx, { label: 'Braille', stage: 'piece', perSide: true })))).toBe('Only an operation on the sheet runs per printed side');
    // A machine runs it, the category's routing has it after printing (only when the SOB asks it)
    const actor = await who('admin');
    await inT(async (ctx) => {
      const window = await app.get(MachinesService).create(ctx, { name: 'Window patcher', machineType: 'Window', operationKinds: ['window_patching'] } as never);
      const [{ id: routingId }] = (await owner.query(`select r.id from routings r join products p on p.category_id = r.category_id where p.id = $1 and r.status = 1`, [t.product])).rows;
      const { steps } = await app.get(RoutingsService).get(ctx, routingId);
      const asked = steps.map((x: { operation: string; workCentreId: string | null; required: boolean }) => ({ operation: x.operation, workCentreId: x.workCentreId, required: x.required }));
      asked.splice(asked.length - 1, 0, { operation: 'window_patching', workCentreId: window.id, required: false });
      await app.get(RoutingsService).update(ctx, actor, routingId, { steps: asked } as never);
    });
    // Ticked on the SOB: its Job Card plans the step, on that machine, in pieces; the card reminds of its material
    await allProcessInks();
    const o = await order({}, { otherOperations: ['window_patching'] });
    expect(o.sob.otherOperations).toEqual(['window_patching']);
    const { card, sheet } = await cardFor(o);
    await plateDone(sheet.id);
    const { mr } = await raiseMr(card.id);
    for (const l of mr.lines) await stock(l.itemId, l.quantity);
    const done = await inT((ctx) => jobs().submit(ctx, card.id, { reason: 'window film comes from the store later' }), 'planner');
    expect(done.operations.map((x) => [x.operation, x.label, x.machineName])).toEqual([
      ['sheeting', 'Sheeting', 'Cutter'], ['printing', 'Printing', expect.any(String)], ['window_patching', 'Window patching', 'Window patcher'], ['packing', 'Packing', 'Packing bench'],
    ]);
    // Not ticked: no step for it
    const plain = await order();
    const plainCard = (await cardFor(plain)).card;
    expect(((await owner.query('select planned_operations from job_cards where id = $1', [plainCard.id])).rows[0].planned_operations as { operation: string }[]).map((x) => x.operation)).not.toContain('window_patching');
    // Made inactive: a new SOB can't tick it; the routing and the job keep it
    await inT((ctx) => types.setStatus(ctx, wp.id, 0, 'no window cartons this season'));
    const later = await inT(async (ctx) => app.get(SobService).get(ctx, plain.sob.id));
    expect(await refusal(inT((ctx) => app.get(SobService).update(ctx, later.id, { otherOperations: ['window_patching'] })))).toBe('Window patching is inactive (Setup › Process Types)');
    expect((await inT((ctx) => jobs().operationsOf(ctx, card.id))).find((x: { operation: string }) => x.operation === 'window_patching')?.label).toBe('Window patching');
  });

  test('the factory\'s own process list (owner 2026-11-26): a SOB can\'t newly ask a process taken off the list, nor be completed asking one; one it asked before may stay while other fields change', async () => {
    const types = app.get(OperationTypesService);
    const offWords = (n: unknown) => `Folding is off the Process Master's list: untick it on ${String(n)}, or put it back on the list (Master › Process Master)`;
    // Asked while folding was on the list, then the list changes
    const pending = await inT(async (ctx) => {
      const [o] = await app.get(OrdersService).create(ctx, { plantId: t.ahd, orderModeId: t.mode, clientId: t.client, productId: t.product, quantity: 5000 });
      const { sob } = await flow().completeOrder(ctx, o.id);
      return app.get(SobService).update(ctx, sob.id, { processSide: 'front', front: { colors: { c: true, m: true, y: true, k: true, pantone: false } }, folding: true });
    });
    await inT((ctx) => types.setBuiltIn(ctx, 'folding', { active: false, reason: 'no folding here' }));
    try {
      expect(await refusal(order({}, { folding: true }))).toMatch(/^Folding is off the Process Master's list: untick it on SOB/);
      // Its other fields still change; completed, it is refused until folding is unticked
      await inT((ctx) => app.get(SobService).update(ctx, pending.id, { sizeInMm: '100 x 80' }));
      expect(await refusal(inT((ctx) => flow().completeSob(ctx, pending.id)))).toBe(offWords(pending.number));
      await inT((ctx) => app.get(SobService).update(ctx, pending.id, { folding: false }));
      expect((await inT((ctx) => flow().completeSob(ctx, pending.id))).status).not.toBe('pending');
    } finally {
      await inT((ctx) => types.setBuiltIn(ctx, 'folding', { active: true }));
    }
  });

  test('the Job Sheet says at planning when its steps fall short of the order, and the wastage that would be enough (the ten-order scenario found it only at submit)', async () => {
    await owner.query(`update machines set make_ready_waste_sheets = 60, running_waste_pct = 2 where id = $1`, [t.machine]);
    const o = await order();
    const said = async (wastage: number) => {
      const sheet = await plan([{ artworkId: o.aw, ups: 4, productionQty: 10000 }], { wastage });
      const out = (await inT(async (ctx) => sheets().checks(ctx, await sheets().get(ctx, sheet.id)))).find((w) => /the steps give/.test(w)) ?? null;
      await inT((ctx) => sheets().cancel(ctx, sheet.id, 'Planned again'));
      return out;
    };
    const short = await said(0);
    expect(short).toMatch(/^SOB-\d+: the steps give [\d,]+ of 10,000 pieces with 0 sheets wastage \(the machines' make-ready and running waste\)\. About \d+ sheets wastage would give them all$/);
    const enough = Number((short as string).match(/About (\d+) sheets/)?.[1]);
    expect(enough).toBeGreaterThan(60);
    expect(await said(enough)).toBeNull();
    expect(await said(enough - 1)).toMatch(/the steps give/);
  });

  test('a warning needs a reason; the plant may let a short job start (D2 off): the shortage only warns', async () => {
    const { card } = await openJob({ stocked: false });
    await inT((ctx) => app.get(SettingsService).set(ctx, SUBMIT_NEEDS_STOCK_COMPLETE, false));
    const check = await inT((ctx) => jobs().check(ctx, card.id));
    expect(check.blocks).toEqual([]);
    expect(check.warnings.join(' ')).toMatch(/stock not complete \(the plant lets a job start short\)/);
    expect(await refusal(inT((ctx) => jobs().submit(ctx, card.id)))).toMatch(/^Why submit it as it stands\? .*\(a reason of 5 characters or more\)$/);
    const done = await inT((ctx) => jobs().submit(ctx, card.id, { reason: 'paper comes tomorrow morning' }));
    expect([done.status, done.submitted?.warningReason]).toEqual(['not_started', 'paper comes tomorrow morning']);
  });

  test('submitted: the card and its SOB are frozen; a supplementary MR still goes; back to open with a reason cancels its Operation Cards, and submitted again makes new ones', async () => {
    const { o, card } = await openJob();
    await inT((ctx) => jobs().submit(ctx, card.id));
    expect(await refusal(inT((ctx) => cards().update(ctx, card.id, { wastage: 120 })))).toBe(`${card.number} is not started: it can't be edited (take it back to open first, on its Production Job page)`);
    expect(await refusal(inT((ctx) => app.get(SobService).update(ctx, o.sob.id, { sizeInMm: '125x60x70', reason: 'client asked for a new size' }))))
      .toBe(`${o.sob.number} can't be edited: Job Card ${card.number} is not started on its process (take it back to open first, on its Production Job page)`);
    expect((await mr({ mrType: 'supplementary', purposeCategory: 'wastage', purpose: 'press waste', jobDocId: card.id, lines: [{ itemId: t.paper, quantity: 10 }] })).mrType).toBe('supplementary');
    expect(await refusal(inT((ctx) => jobs().withdraw(ctx, card.id, { reason: '' })))).toMatch(/A reason is required to take back to open/);
    const back = await inT((ctx) => jobs().withdraw(ctx, card.id, { reason: 'press 1 is down this week' }));
    expect([back.status, back.operations]).toEqual(['open', []]);
    expect((await opcRows(card.id)).map((r) => r.status)).toEqual(['cancelled', 'cancelled', 'cancelled']);
    await inT((ctx) => jobs().submit(ctx, card.id));
    expect((await opcRows(card.id)).map((r) => r.status)).toEqual(['cancelled', 'cancelled', 'cancelled', 'open', 'open', 'open']);
    const [{ n }] = (await owner.query('select count(*)::int as n from job_card_submissions where card_id = $1', [card.id])).rows;
    expect(n).toBe(2);
  });

  test('back to open is refused once material went to the job; stopped with a reason takes no issue until it is opened again', async () => {
    const { card, mr: main } = await openJob();
    await inT((ctx) => jobs().submit(ctx, card.id));
    expect(await refusal(inT((ctx) => jobs().stop(ctx, card.id, { reason: '' })))).toMatch(/A reason is required to stop/);
    const stopped = await inT((ctx) => jobs().stop(ctx, card.id, { reason: 'client payment pending' }));
    expect([stopped.status, stopped.stopped?.reason]).toEqual(['stopped', 'client payment pending']);
    const issue = (quantity: number) => inT(async (ctx) => {
      const slips = app.get(MaterialIssueService);
      const line = (await mrs().get(ctx, main.id)).lines.find((l: { itemId: string }) => l.itemId === t.paper) as { id: string };
      const slip = await slips.create(ctx, { mrId: main.id, issuedTo: t.users.admin.id, lines: [{ mrLineId: line.id, quantity }] } as never);
      return slips.issue(ctx, slip.id);
    });
    expect(await refusal(issue(10))).toMatch(new RegExp(`^Transaction not allowed against stopped Work Order ${card.number}: .+ open it again first`));
    expect((await inT((ctx) => jobs().reopen(ctx, card.id))).status).toBe('not_started');
    await issue(10);
    expect(await refusal(inT((ctx) => jobs().withdraw(ctx, card.id, { reason: 'wrong press chosen' })))).toMatch(/has material issued \(.+\): return it first/);
  });

  test('a submitted job holds firm: a newer job needed sooner waits for stock of its own', async () => {
    const a = await openJob();
    await inT((ctx) => jobs().submit(ctx, a.card.id));
    const b = await openJob({ stocked: false });
    await owner.query('update material_requisitions set required_by = $2 where id = $1', [b.mr.id, localToday('Asia/Kolkata')]);
    const paperOf = async (cardId: string) => (await inT((ctx) => cards().materials(ctx, cardId))).materials.find((m: { itemId: string }) => m.itemId === t.paper) as { needed: number; reserved: number };
    expect((await paperOf(a.card.id)).reserved).toBe((await paperOf(a.card.id)).needed);
    expect((await paperOf(b.card.id)).reserved).toBe(0);
  });

  test('Send for material issue (owner 2026-11-17): a draft Material Issue of its MR, every approved line at what it still needs; back to open cancels it', async () => {
    const { card } = await openJob();
    const done = await inT((ctx) => jobs().submit(ctx, card.id), 'planner');
    expect(done.status).toBe('not_started');
    const issues = async () => (await owner.query(`select d.number, d.status, mi.issued_to, mi.remarks, (select count(*)::int from material_issue_lines l where l.issue_id = mi.id) as lines
      from material_issues mi join documents d on d.id = mi.id join material_requisitions m on m.id = mi.mr_id where m.job_doc_id = $1 order by d.created_at`, [card.id])).rows;
    const [draft] = await issues();
    expect(draft).toMatchObject({ status: 'draft', issued_to: t.users.planner.id, remarks: `Sent for material issue from ${card.number}` });
    expect(draft.lines).toBeGreaterThan(0);
    // Its lines: the MR's approved lines still to issue (floor stock left out), at what each still needs
    const lines = (await owner.query(`select l.quantity::float as q, ml.approved_qty::float as approved from material_issue_lines l join mr_lines ml on ml.id = l.mr_line_id
      join material_issues mi on mi.id = l.issue_id join documents d on d.id = mi.id where d.number = $1`, [draft.number])).rows;
    for (const l of lines) expect(l.q).toBeLessThanOrEqual(l.approved);
    // Back to open: the draft is cancelled with the reason; sent again, a new draft
    await inT((ctx) => jobs().withdraw(ctx, card.id, { reason: 'press 1 is down this week' }), 'planner');
    expect((await issues()).map((i) => i.status)).toEqual(['cancelled']);
    await inT((ctx) => jobs().submit(ctx, card.id), 'planner');
    expect((await issues()).map((i) => i.status)).toEqual(['cancelled', 'draft']);
  });

  test('the Manufacturing board (owner 2026-11-17): a job stands in the column of its stage, with its next step; Production Receipts have their list', async () => {
    const { card } = await openJob();
    const P = '/compat/admin/production-jobs';
    const onBoard = async () => {
      const res = await http().get(`${P}/board`).set(as('planner'));
      expect(res.status).toBe(200);
      return { job: res.body.data.jobs.find((j: { number: string }) => j.number === card.number), counts: res.body.data.counts };
    };
    const open = await onBoard();
    expect(open.job).toMatchObject({ stage: 'to_submit', status: 'open', done: false, leftovers: 0, waitingQc: 0 });
    expect(Object.keys(open.counts)).toEqual(['to_submit', 'waiting_material', 'on_floor', 'to_finish', 'qc', 'to_close']);
    expect(open.counts.to_submit).toBeGreaterThan(0);
    // Submitted: it waits for its material, and Start has its approved MR
    await inT((ctx) => jobs().submit(ctx, card.id), 'planner');
    const waiting = await onBoard();
    expect(waiting.job).toMatchObject({ stage: 'waiting_material', status: 'not_started', steps: 3, stepsDone: 0, note: expect.stringMatching(/^MI-.* waits in Issue Material$/), canFinish: false });
    expect(waiting.job.draftIssue.number).toMatch(/^MI-/);
    expect(waiting.job.mainMrId).toBeTruthy();
    // Stopped: on the floor, said
    await inT((ctx) => jobs().stop(ctx, card.id, { reason: 'Client held the job' }), 'planner');
    expect((await onBoard()).job).toMatchObject({ stage: 'on_floor', status: 'stopped', note: 'Stopped' });
    // Production Receipts: none yet, searched by number; both need the read right
    const receipts = await http().get(`${P}/receipts?q=${card.number}`).set(as('planner'));
    expect([receipts.status, receipts.body.data.data, receipts.body.data.pagination.total]).toEqual([200, [], 0]);
    expect([(await http().get(`${P}/board`)).status, (await http().get(`${P}/receipts`)).status]).toEqual([401, 401]);
  });

  test('over the screens\' API: the list by status with its counts, the job page, submit and stop with their words; the rights', async () => {
    const { card } = await openJob();
    const P = '/compat/admin/production-jobs';
    const list = await http().get(`${P}?status=open`).set(as('planner'));
    expect(list.status).toBe(200);
    expect(list.body.data.data.map((r: { number: string }) => r.number)).toContain(card.number);
    expect(list.body.data.counts).toMatchObject({ open: expect.any(Number), not_started: 0, in_process: 0, stopped: 0 });
    // The one list (Phase 1d): made on a day (in the company's time zone), sorted by a column on the server, as Excel
    const today = new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' });
    const tomorrow = new Date(Date.now() + 864e5).toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' });
    expect((await http().get(`${P}?status=open&fromDate=${today}`).set(as('planner'))).body.data.data.map((r: { number: string }) => r.number)).toContain(card.number);
    expect((await http().get(`${P}?status=open&fromDate=${tomorrow}`).set(as('planner'))).body.data.data).toEqual([]);
    expect((await http().get(`${P}?fromDate=${tomorrow}&toDate=${today}`).set(as('planner'))).body.message).toBe('To date can\'t be earlier than from date');
    const numbers = async (sort: string) => (await http().get(`${P}?sort=${sort}&limit=200`).set(as('planner'))).body.data.data.map((r: { number: string }) => r.number);
    const up = await numbers('number');
    expect(up).toEqual([...up].sort((x: string, y: string) => x.localeCompare(y)));
    expect(await numbers('-number')).toEqual([...up].reverse());
    const xlsx = await http().get(`${P}/export?status=open`).set(as('planner')).buffer(true).parse((r, done) => { const c: Buffer[] = []; r.on('data', (x: Buffer) => c.push(x)); r.on('end', () => done(null, Buffer.concat(c))); });
    expect([xlsx.status, String(xlsx.headers['content-disposition'])]).toEqual([200, expect.stringContaining('ProductionJobs.xlsx')]);
    for (const list of ['operation-cards', 'downtime-entries']) {
      expect((await http().get(`/compat/admin/${list}?sort=-number&fromDate=${today}`).set(as('planner'))).status).toBe(200);
      expect((await http().get(`/compat/admin/${list}/export`).set(as('planner'))).status).toBe(200);
    }
    const page = await http().get(`${P}/${legacyId(card.id)}`).set(as('planner'));
    expect([page.status, page.body.data.status, page.body.data.check.blocks]).toEqual([200, 'open', []]);
    const sent = await http().post(`${P}/${legacyId(card.id)}/submit`).set(as('planner')).send({});
    // Bug 1 (Production Planning Phase 1): what the machines took and what not, with ERPNext's words
    expect([sent.status, sent.body.message]).toEqual([200, expect.stringMatching(new RegExp(`^${card.number} submitted to production: 3 Operation Cards made; 1 booked on machines; not booked: .*Operation Time must be greater than 0 for Operation Sheeting`))]);
    expect((await http().get(`${P}?status=not_started`).set(as('planner'))).body.data.counts.not_started).toBe(1);
    const stop = await http().post(`${P}/${legacyId(card.id)}/stop`).set(as('planner')).send({ reason: 'client payment pending' });
    expect([stop.status, stop.body.data.status]).toEqual([200, 'stopped']);
    expect((await http().post(`${P}/${legacyId(card.id)}/reopen`).set(as('store')).send({})).status).toBe(403);
    // A Job Card cancelled before it went to the floor has its own tab (owner 2026-11-17, as ERPNext's Work Order list)
    const { card: dropped } = await openJob();
    await inT((ctx) => cards().cancel(ctx, dropped.id, 'client cancelled the order'));
    const gone = await http().get(`${P}?status=cancelled`).set(as('planner'));
    expect([gone.body.data.data.map((r: { number: string }) => r.number), gone.body.data.counts.cancelled]).toEqual([[dropped.number], 1]);
  });

  // ── F3: Start, the material into the job's work in process (ERPNext: Material Transfer for Manufacture) ──
  const slips = () => app.get(MaterialIssueService);
  const issueOf = async (mrId: string, itemId: string, quantity: number) => inT(async (ctx) => {
    const line = (await mrs().get(ctx, mrId)).lines.find((l: { itemId: string }) => l.itemId === itemId) as { id: string };
    const slip = await slips().create(ctx, { mrId, issuedTo: t.users.admin.id, lines: [{ mrLineId: line.id, quantity }] } as never);
    return slips().issue(ctx, slip.id);
  });
  const lotsOf = (itemId: string) => owner.query(
    `select l.kind, b.special_stock, b.special_ref, b.quantity::float as quantity, b.value::float as value from stock_balances b join storage_locations l on l.id = b.storage_location_id where b.item_id = $1 and b.quantity <> 0 order by l.kind`, [itemId]).then((r) => r.rows);

  test('F3: an issue to a submitted job goes into its work in process, its own lots, at the value it left with; the first starts the job; an open job takes none', async () => {
    const { card, mr: main } = await openJob();
    expect(await refusal(issueOf(main.id, t.paper, 100))).toBe(`${main.number} can't be issued: ${card.number} is open, submit it to production first (Manufacturing, Production Jobs)`);
    await inT((ctx) => jobs().submit(ctx, card.id));
    const before = (await lotsOf(t.paper)).find((l) => l.kind === 'store');
    const slip = await issueOf(main.id, t.paper, 100);
    expect(slip.status).toBe('issued');
    const after = await lotsOf(t.paper);
    const wip = after.find((l) => l.kind === 'wip');
    expect(wip).toMatchObject({ special_stock: 'job', special_ref: card.id, quantity: 100 });
    expect(after.find((l) => l.kind === 'store')?.quantity).toBe(before.quantity - 100);
    // The value went with it: what left the store is in the job's lot
    expect(wip.value).toBeCloseTo(slip.lines[0].value, 2);
    expect(slip.lines[0].value).toBeGreaterThan(0);
    // The MR line counts it issued; the job is in process and its page shows its WIP
    expect((await inT((ctx) => mrs().get(ctx, main.id))).lines.find((l: { itemId: string }) => l.itemId === t.paper)?.issuedQty).toBe(100);
    const page = await inT((ctx) => jobs().job(ctx, card.id));
    expect([page.status, page.wip.map((w) => [w.itemName, w.quantity]), page.mainMrId]).toEqual(['in_process', [[expect.any(String), 100]], main.id]);
  });

  test('F3: a return takes it back out of the work in process, to stock or quarantine; a cancelled issue too; with nothing out, the job may go back to open', async () => {
    const { card, mr: main } = await openJob();
    await inT((ctx) => jobs().submit(ctx, card.id));
    const slip = await issueOf(main.id, t.paper, 100);
    await inT((ctx) => slips().recordReturn(ctx, slip.id, { lines: [{ lineId: slip.lines[0].id, quantity: 40, returnTo: 'stock', reason: 'sheets left after printing' }] } as never));
    expect((await lotsOf(t.paper)).find((l) => l.kind === 'wip')?.quantity).toBe(60);
    expect((await inT((ctx) => mrs().get(ctx, main.id))).lines.find((l: { itemId: string }) => l.itemId === t.paper)?.issuedQty).toBe(60);
    // Back to open is refused while something is out with it
    expect(await refusal(inT((ctx) => jobs().withdraw(ctx, card.id, { reason: 'wrong press chosen' })))).toMatch(/has material issued/);
    const second = await issueOf(main.id, t.paper, 10);
    await inT((ctx) => slips().cancel(ctx, second.id, 'issued twice by mistake'));
    expect((await lotsOf(t.paper)).find((l) => l.kind === 'wip')?.quantity).toBe(60);
    await inT((ctx) => slips().recordReturn(ctx, slip.id, { lines: [{ lineId: slip.lines[0].id, quantity: 60, returnTo: 'stock', reason: 'job moved to another press' }] } as never));
    expect((await lotsOf(t.paper)).some((l) => l.kind === 'wip')).toBe(false);
    expect((await inT((ctx) => jobs().withdraw(ctx, card.id, { reason: 'job moved to another press' }))).status).toBe('open');
  });

  test('F3: floor stock (an item bought for stock: inks, glue) is not sent to the job: its use is recorded at its Operation Card; a stopped job opened again is back in process', async () => {
    const { card, mr: main } = await openJob();
    await owner.query(`update items set stock_section = 'floor' where id = $1`, [t.inks.c]);
    await inT((ctx) => jobs().submit(ctx, card.id));
    expect(await refusal(issueOf(main.id, t.inks.c, 0.5))).toMatch(/is floor stock: what the job uses is recorded at its Operation Card, not issued$/);
    const places = await inT((ctx) => slips().placesFor(ctx, main.id));
    expect(places.find((p) => p.itemId === t.inks.c)?.atStep).toBe(true);
    expect(places.find((p) => p.itemId === t.paper)?.atStep).toBe(false);
    await issueOf(main.id, t.paper, 10);
    await inT((ctx) => jobs().stop(ctx, card.id, { reason: 'client payment pending' }));
    expect((await inT((ctx) => jobs().reopen(ctx, card.id))).status).toBe('in_process');
  });

  test('Q3: a job\'s Pick List (ERPNext: Pick List, Get Item Locations): what its MRs still issue, where from, bin by bin; less once issued; over the API', async () => {
    const j = await openJob();
    await inT((ctx) => jobs().submit(ctx, j.card.id));
    const list = await inT((ctx) => jobs().pickList(ctx, j.card.id));
    expect([list.job.number, list.mrs[0]?.number, list.short]).toEqual([j.card.number, j.mr.number, []]);
    expect(list.walk.length).toBeGreaterThan(0);
    expect(list.walk.every((w) => w.quantity > 0 && !!w.locationName)).toBe(true);
    expect(list.walk.map((w) => w.locationName)).toEqual([...list.walk.map((w) => w.locationName)].sort((a, b) => a.localeCompare(b)));
    const paperBefore = list.walk.filter((w) => w.itemName === list.mrs[0].lines.find((l) => l.itemId === t.paper)?.itemName).reduce((n, w) => n + w.quantity, 0);
    await issueOf(j.mr.id, t.paper, 10);
    const after = await inT((ctx) => jobs().pickList(ctx, j.card.id));
    const paperAfter = after.walk.filter((w) => w.itemName === after.mrs[0].lines.find((l) => l.itemId === t.paper)?.itemName).reduce((n, w) => n + w.quantity, 0);
    expect(paperAfter).toBeCloseTo(paperBefore - 10, 3);
    const res = await http().get(`/compat/admin/production-jobs/${legacyId(j.card.id)}/pick-list`).set(as('planner'));
    expect([res.status, res.body.data.walk.length]).toEqual([200, after.walk.length]);
    // For the store's walk, printed (the page's print came out blank)
    expect(await pdfOf(`/compat/admin/production-jobs/${legacyId(j.card.id)}/pick-list/pdf`)).toEqual([200, '%PDF', `Pick-List-${j.card.number}.pdf`]);
  });

  // ── F4: Operation Cards, each step's entries (ERPNext: Job Card time logs) ──
  const opcs = () => app.get(OperationCardService);
  const reason = (code: string, label: string) => inT((ctx) => app.get(ReasonsService).create(ctx, { kind: 'waste', code, label } as never));
  /** A job submitted and in process: its paper issued; its Operation Cards in their order */
  const runningJob = async (paper = 100) => {
    const j = await openJob();
    await inT((ctx) => jobs().submit(ctx, j.card.id));
    await issueOf(j.mr.id, t.paper, paper);
    const ops = (await inT((ctx) => jobs().job(ctx, j.card.id))).operations;
    return { ...j, ops };
  };
  const enter = (opcId: string, input: Record<string, unknown>) => inT((ctx) => opcs().addEntry(ctx, opcId, input as never));

  test('Sub Operations (ERPNext Operation › Sub Operations, Job Card › Sub Operations): set on the Process Master; a card made copies them; each entry names one; a later one completes no more than the one before; the last one\'s is the card\'s good', async () => {
    const types = app.get(OperationTypesService);
    expect(await refusal(inT((ctx) => types.setSubOperations(ctx, 'sheeting', [{ subOperation: 'guillotine' }, { subOperation: 'guillotine' }])))).toMatch(/^The operation .+ can not add multiple times$/);
    expect(await refusal(inT((ctx) => types.setSubOperations(ctx, 'sheeting', [{ subOperation: 'sheeting' }])))).toMatch(/^The operation .+ can not be the sub operation$/);
    await inT((ctx) => types.setSubOperations(ctx, 'sheeting', [{ subOperation: 'guillotine', timeInMins: 10 }, { subOperation: 'stripping', timeInMins: 5, description: 'trim the edges' }]));
    try {
      const listed = (await inT((ctx) => app.get(ProcessMasterService).list(ctx))).rows.find((r) => r.code === 'sheeting');
      expect([listed?.subOperations.map((x) => x.subOperation), listed?.totalOperationTime]).toEqual([['guillotine', 'stripping'], 15]);
      const j = await runningJob();
      const sheeting = j.ops[0];
      expect((await inT((ctx) => opcs().get(ctx, sheeting.id))).subOperations.map((x) => [x.subOperation, x.status])).toEqual([['guillotine', 'Pending'], ['stripping', 'Pending']]);
      expect(await refusal(enter(sheeting.id, { good: 10 }))).toMatch(/^Choose the Sub Operation this entry is for: /);
      expect(await refusal(enter(sheeting.id, { good: 10, subOperation: 'stripping' }))).toMatch(/can complete at most 0 Sheets now/);
      expect(await refusal(enter(sheeting.id, { good: 10, subOperation: 'guillotine', final: true }))).toMatch(/final entry is its last Sub Operation's/);
      expect(await refusal(enter(sheeting.id, { good: 101, subOperation: 'guillotine' }))).toMatch(/can take at most 100 Sheets now/);
      await enter(sheeting.id, { good: 60, subOperation: 'guillotine', runningMinutes: 20 });
      let c = await inT((ctx) => opcs().get(ctx, sheeting.id));
      expect([c.totals.good, c.subOperations.map((x) => [x.status, x.completedQty, x.completedTime])]).toEqual([0, [['Complete', 60, 20], ['Pending', 0, 0]]]);
      expect(await refusal(enter(sheeting.id, { good: 61, subOperation: 'stripping' }))).toMatch(/can complete at most 60 Sheets now/);
      const trim = await reason('sub_op_trim', 'Sub operation trim');
      await enter(sheeting.id, { good: 50, subOperation: 'stripping', waste: [{ reasonId: trim.id, quantity: 5 }], overWasteReasonId: trim.id });
      c = await inT((ctx) => opcs().get(ctx, sheeting.id));
      expect([c.totals.good, c.totals.waste, c.rows.map((r) => [r.subOperation, r.completedQty, r.good])]).toEqual([50, 5, [['guillotine', 60, 0], ['stripping', 50, 50]]]);
      // The first one takes no more than the card can, less what it completed beyond the card's good: 100 - 5 waste - 60 cut
      expect(await refusal(enter(sheeting.id, { good: 36, subOperation: 'guillotine' }))).toMatch(/can take at most 35 Sheets now/);
      // A card made before the change keeps its own; the master emptied, a new card has none
      await inT((ctx) => types.setSubOperations(ctx, 'sheeting', []));
      expect((await inT((ctx) => opcs().get(ctx, sheeting.id))).subOperations).toHaveLength(2);
    } finally {
      await inT((ctx) => types.setSubOperations(ctx, 'sheeting', []));
    }
  });

  test('an operation starts on its own needs (owner 2026-11-19): the paper in, the ink still coming, the job goes and its cutting runs; printing waits, saying for what, and starts once its ink is in; the setting off, the job waits for all its material', async () => {
    const j = await openJob({ stocked: false });
    const paperLine = j.mr.lines.find((l) => l.itemId === t.paper) as (typeof j.mr.lines)[number];
    await stock(t.paper, paperLine.quantity);
    // The setting off: the job waits for all of it (as before)
    await inT((ctx) => app.get(SettingsService).set(ctx, START_EACH_OPERATION, false));
    expect((await inT((ctx) => jobs().check(ctx, j.card.id))).items.find((i) => i.key === 'materials')).toMatchObject({ state: 'block' });
    await inT((ctx) => app.get(SettingsService).set(ctx, START_EACH_OPERATION, true));
    // On (the default): only printing's ink is short, so printing waits for it and the job goes
    const check = await inT((ctx) => jobs().check(ctx, j.card.id));
    expect(check.blocks).toEqual([]);
    expect(check.items.find((i) => i.key === 'materials')).toMatchObject({ state: 'ok', detail: 'The first steps\' material is held' });
    expect(check.items.find((i) => i.key === 'materials:later')).toMatchObject({ state: 'warn', detail: expect.stringMatching(/^Printing waits for .+: it starts when it comes$/) });
    await inT((ctx) => jobs().submit(ctx, j.card.id, { reason: 'the ink comes tomorrow' }));
    await issueOf(j.mr.id, t.paper, 100);
    const [sheeting, printing] = (await inT((ctx) => jobs().job(ctx, j.card.id))).operations;
    expect((await inT((ctx) => opcs().get(ctx, sheeting.id))).readiness).toMatchObject({ ready: true, waiting: [] });
    expect(await refusal(enter(sheeting.id, { good: 100 }))).toBeNull();
    const waiting = (await inT((ctx) => opcs().get(ctx, printing.id))).readiness;
    expect(waiting?.ready).toBe(false);
    expect(waiting?.waiting.every((w) => /not in stock yet/.test(w))).toBe(true);
    expect(await refusal(enter(printing.id, { good: 10 }))).toMatch(new RegExp(`^${printing.number} \\(Printing\\) can't start yet: .+not in stock yet`));
    // The ink comes in: held for the job (a store item is issued to it too); printing starts
    for (const l of j.mr.lines.filter((x) => x.itemId !== t.paper)) await stock(l.itemId, l.quantity);
    for (const w of (await inT((ctx) => opcs().get(ctx, printing.id))).readiness?.waiting ?? []) {
      const line = j.mr.lines.find((l) => w.startsWith(`${l.itemName}: in the store`));
      if (line) await issueOf(j.mr.id, line.itemId, line.quantity);
    }
    expect((await inT((ctx) => opcs().get(ctx, printing.id))).readiness).toMatchObject({ ready: true });
    expect(await refusal(enter(printing.id, { good: 10 }))).toBeNull();
  });

  test('the Production Floor is where floor stock is used (owner 2026-11-23): a job sent to production asks the store for the floor items the floor lacks (a draft transfer); printing waits while they are on their way, starts once the store moved them; Ask the store adds nothing then', async () => {
    const supply = app.get(FloorTopUpService);
    await floorPlace();
    const j = await openJob({ stocked: false });
    const paperLine = j.mr.lines.find((l) => l.itemId === t.paper) as (typeof j.mr.lines)[number];
    await stock(t.paper, paperLine.quantity);
    // The inks are in the store only (bought, not moved to the floor)
    const inks = j.mr.lines.filter((l) => l.itemId !== t.paper);
    for (const l of inks) await inT((ctx) => app.get(StockLedgerService).post(ctx, { lines: [{ movementType: 'opening', itemId: l.itemId, storageLocationId: t.store, quantity: l.quantity, rate: 1 }] }));
    const before = await inT((ctx) => supply.floorFigures(ctx, t.ahd, inks.map((l) => l.itemId)));
    await inT((ctx) => jobs().submit(ctx, j.card.id, { reason: 'ink comes to the floor today' }));
    // Its draft transfer: Store → Production Floor, what each ink still needs beyond what the floor has (and nothing coming)
    const [draft] = (await owner.query(`select t.id, d.number from stock_transfers t join documents d on d.id = t.id where d.status = 'draft' and t.reason = $1`, [`Floor supply: ${j.card.number}`])).rows;
    const lacking = inks.filter((l) => (before.get(l.itemId)?.onFloor ?? 0) + (before.get(l.itemId)?.coming ?? 0) < l.quantity);
    expect(!!draft).toBe(lacking.length > 0);
    if (!draft) return;
    const moved = await inT((ctx) => app.get(StockTransferService).get(ctx, draft.id));
    for (const l of lacking) {
      const f = before.get(l.itemId) as { onFloor: number; coming: number };
      expect(moved.lines.filter((x) => x.itemId === l.itemId).reduce((t2, x) => t2 + x.quantity, 0)).toBeCloseTo(l.quantity - f.onFloor - f.coming, 3);
    }
    await issueOf(j.mr.id, t.paper, 100);
    const [sheeting, printing] = (await inT((ctx) => jobs().job(ctx, j.card.id))).operations;
    // A step shows only the floor stock it uses (owner 2026-11-23: the glue the pasting's): the cutting none, the printing its inks
    expect((await inT((ctx) => opcs().entryForm(ctx, sheeting.id))).floorStock).toEqual([]);
    expect(await refusal(inT((ctx) => opcs().askStore(ctx, sheeting.id)))).toBe(`${sheeting.number} uses no floor stock still to use`);
    expect((await inT((ctx) => opcs().entryForm(ctx, printing.id))).floorStock.map((l) => l.itemId).sort()).toEqual(inks.map((l) => l.itemId).sort());
    await enter(sheeting.id, { good: 100 });
    // An ink with none on the floor: printing waits for it, saying it is on its way
    const empty = lacking.filter((l) => (before.get(l.itemId)?.onFloor ?? 0) === 0);
    const waiting = (await inT((ctx) => opcs().get(ctx, printing.id))).readiness;
    if (empty.length) {
      expect(waiting?.ready).toBe(false);
      for (const l of empty) expect(waiting?.waiting).toContain(`${l.itemName}: on its way to the Production Floor (the store's transfer, not moved yet)`);
    }
    // The entry form says where each ink is
    const form = await inT((ctx) => opcs().entryForm(ctx, printing.id));
    for (const l of lacking) expect(form.floorStock.find((x) => x.itemId === l.itemId)).toMatchObject({ coming: expect.any(Number), inStore: expect.any(Number), storeName: 'Main store' });
    // The store moves it: printing starts; asking again adds nothing
    await inT((ctx) => app.get(StockTransferService).submit(ctx, draft.id));
    expect((await inT((ctx) => opcs().get(ctx, printing.id))).readiness).toMatchObject({ ready: true });
    expect(await refusal(inT((ctx) => opcs().askStore(ctx, printing.id)))).toBe('The floor has what the job still needs, or it is on its way already');
    expect(await refusal(enter(printing.id, { good: 10 }))).toBeNull();
  });

  test('floor stock an earlier job holds (2026-11-26, the firm holds of owner 2026-11-17): the later job\'s transfer asks only what it may use, its entry form says who holds the rest, the entry takes no more', async () => {
    await floorPlace();
    await inT((ctx) => app.get(SettingsService).set(ctx, SUBMIT_NEEDS_STOCK_COMPLETE, false));
    const first = await openJob({ stocked: false });
    const later = await openJob({ stocked: false });
    const cyanOf = (m: typeof first.mr) => m.lines.find((l) => l.itemId === t.inks.c) as (typeof m.lines)[number];
    const a = cyanOf(first.mr);
    const b = cyanOf(later.mr);
    // The store has what the first job asks of cyan and half of what the later one asks
    const half = Math.max(0.001, Math.round((b.quantity / 2) * 1000) / 1000);
    await inT((ctx) => app.get(StockLedgerService).post(ctx, { lines: [{ movementType: 'opening', itemId: t.inks.c, storageLocationId: t.store, quantity: a.quantity + half, rate: 1 }] }));
    const alloc = await inT((ctx) => app.get(ReservationService).allocation(ctx, t.inks.c, t.ahd));
    const may = Math.round(Math.min(b.quantity, (alloc.reserved.get(b.id) ?? 0) + alloc.free) * 1000) / 1000;
    expect(may).toBeLessThan(b.quantity);
    const onFloor = (await inT((ctx) => app.get(FloorTopUpService).floorFigures(ctx, t.ahd, [t.inks.c]))).get(t.inks.c)?.onFloor ?? 0;
    await inT((ctx) => jobs().submit(ctx, later.card.id, { reason: 'cyan short: the first job holds it' }));
    // Its transfer asks no more than it may use (before: all the store had, the first job's too)
    const [draft] = (await owner.query(`select t.id from stock_transfers t join documents d on d.id = t.id where d.status = 'draft' and t.reason = $1`, [`Floor supply: ${later.card.number}`])).rows;
    const moving = draft ? (await inT((ctx) => app.get(StockTransferService).get(ctx, draft.id))).lines.filter((x) => x.itemId === t.inks.c).reduce((x, l) => x + l.quantity, 0) : 0;
    expect(moving).toBeCloseTo(Math.max(0, may - onFloor), 3);
    // The printing's entry form: what it may use, and the job that holds the rest
    const [, printing] = (await inT((ctx) => jobs().job(ctx, later.card.id))).operations;
    const line = (await inT((ctx) => opcs().entryForm(ctx, printing.id))).floorStock.find((l) => l.itemId === t.inks.c) as { mayTake: number; heldBy: string[]; stillToUse: number };
    expect([line.mayTake, line.stillToUse]).toEqual([may, b.quantity]);
    expect(line.heldBy).toContain(first.mr.number);
  });

  test('floor stock an earlier job in production still has to use (STOCK-05): the later job\'s transfer asks for its own need, the floor\'s stock being the earlier job\'s', async () => {
    const place = await floorPlace();
    await inT((ctx) => app.get(SettingsService).set(ctx, SUBMIT_NEEDS_STOCK_COMPLETE, false));
    const first = await openJob({ stocked: false });
    const later = await openJob({ stocked: false });
    const a = first.mr.lines.find((l) => l.itemId === t.inks.c) as (typeof first.mr.lines)[number];
    const b = later.mr.lines.find((l) => l.itemId === t.inks.c) as (typeof later.mr.lines)[number];
    // The floor has what the first job needs, the store the later job's and a little more: both held in full
    await inT((ctx) => app.get(StockLedgerService).post(ctx, { lines: [
      { movementType: 'opening', itemId: t.inks.c, storageLocationId: place.id, quantity: a.quantity, rate: 1 },
      { movementType: 'opening', itemId: t.inks.c, storageLocationId: t.store, quantity: b.quantity + 1, rate: 1 },
    ] }));
    const cyanMoving = async (label: string) => {
      const [draft] = (await owner.query(`select t.id from stock_transfers t join documents d on d.id = t.id where d.status = 'draft' and t.reason = $1`, [`Floor supply: ${label}`])).rows;
      return draft ? (await inT((ctx) => app.get(StockTransferService).get(ctx, draft.id))).lines.filter((x) => x.itemId === t.inks.c).reduce((x, l) => x + l.quantity, 0) : 0;
    };
    await inT((ctx) => jobs().submit(ctx, first.card.id, { reason: 'cyan on the floor already' }));
    expect(await cyanMoving(first.card.number)).toBe(0);
    // The later job: the floor's cyan is the first job's to use, so its own need comes from the store (before: none, the floor "had" it)
    await inT((ctx) => jobs().submit(ctx, later.card.id, { reason: 'cyan from the store' }));
    expect(await cyanMoving(later.card.number)).toBeCloseTo(b.quantity, 3);
  });

  test('a floor item all held by an earlier job (2026-11-26): the later job\'s step that uses it waits, saying so, though the floor has some', async () => {
    const place = await floorPlace();
    await inT((ctx) => app.get(SettingsService).set(ctx, SUBMIT_NEEDS_STOCK_COMPLETE, false));
    const first = await openJob({ stocked: false });
    const later = await openJob({ stocked: false });
    const a = first.mr.lines.find((l) => l.itemId === t.inks.c) as (typeof first.mr.lines)[number];
    const alloc = await inT((ctx) => app.get(ReservationService).allocation(ctx, t.inks.c, t.ahd));
    // On the floor exactly what is free for the first job's share; nothing left for the later one
    const top = Math.max(0, Math.round((a.quantity - (alloc.reserved.get(a.id) ?? 0) - alloc.free) * 1000) / 1000);
    if (top > 0) await inT((ctx) => app.get(StockLedgerService).post(ctx, { lines: [{ movementType: 'opening', itemId: t.inks.c, storageLocationId: place.id, quantity: top, rate: 1 }] }));
    const after = await inT((ctx) => app.get(ReservationService).allocation(ctx, t.inks.c, t.ahd));
    const b = later.mr.lines.find((l) => l.itemId === t.inks.c) as (typeof later.mr.lines)[number];
    expect((after.reserved.get(b.id) ?? 0) + after.free).toBe(0);
    for (const j of [first, later]) await stock(t.paper, (j.mr.lines.find((l) => l.itemId === t.paper) as { quantity: number }).quantity);
    await inT((ctx) => jobs().submit(ctx, later.card.id, { reason: 'cyan held for the first job' }));
    await issueOf(later.mr.id, t.paper, 100);
    const [sheeting, printing] = (await inT((ctx) => jobs().job(ctx, later.card.id))).operations;
    await enter(sheeting.id, { good: 100 });
    const ready = (await inT((ctx) => opcs().get(ctx, printing.id))).readiness;
    expect(ready?.ready).toBe(false);
    expect(ready?.waiting.join(' ')).toMatch(/Cyan: what the Production Floor has is held for other jobs; this job's is bought \(Low stock list\)/);
  });

  test('material added after the MR is approved (owner 2026-11-23): the MR stays approved, only the new item waits for review (on the Review page, in process); a later step\'s item only warns, the job goes; approved, it stays approved', async () => {
    const j = await openJob();
    await inT((ctx) => app.get(SettingsService).set(ctx, JOB_DEMAND_REVIEW, true));
    expect(await statusOf(j.mr.id)).toBe('approved');
    const strap = await inT((ctx) => app.get(ItemsService).create(ctx, { itemType: 'other', name: 'Strapping roll', stockUom: 'Nos' }));
    await inT((ctx) => cards().addMaterial(ctx, j.card.id, { itemId: strap.id, quantity: 3, operation: 'packing' }));
    // Still approved: its approved lines keep their stock; the new item waits
    expect(await statusOf(j.mr.id)).toBe('approved');
    const lines = (await inT((ctx) => mrs().get(ctx, j.mr.id))).lines;
    expect(lines.find((l) => l.itemId === strap.id)).toMatchObject({ decision: 'pending', quantity: 3 });
    expect(lines.filter((l) => l.itemId !== strap.id).every((l) => l.decision === 'approved')).toBe(true);
    // On the Review page, in process
    const queue = await http().get('/compat/admin/inventory/material-requisition/review-queue').query({ reviewStatus: 'in_process' }).set(as('admin'));
    expect(queue.body.data.data.map((m: { _id: string }) => m._id)).toContain(legacyId(j.mr.id));
    // Only packing uses it: the job goes, packing waits for it, saying it waits for its review
    const check = await inT((ctx) => jobs().check(ctx, j.card.id));
    expect(check.blocks).toEqual([]);
    expect(check.items.find((i) => i.key === 'materials:later')).toMatchObject({ state: 'warn', detail: expect.stringContaining(`Packing waits for Strapping roll 3 Nos (waits for its review on ${j.mr.number})`) });
    // Approved at its review: the MR stays approved
    const line = lines.find((l) => l.itemId === strap.id) as { id: string };
    // The screen's Save on an approved MR (Edit decisions) decides it
    const saved = await http().put(`/compat/admin/inventory/material-requisition/${legacyId(j.mr.id)}/review-lines/edit`).send({ lines: [{ lineId: legacyId(line.id), decision: 'approved' }] }).set(as('admin'));
    expect([saved.status, saved.body.message]).toEqual([200, '1 decision changed.']);
    expect(await statusOf(j.mr.id)).toBe('approved');
    expect((await inT((ctx) => mrs().get(ctx, j.mr.id))).lines.find((l) => l.itemId === strap.id)?.decision).toBe('approved');
    expect((await http().get('/compat/admin/inventory/material-requisition/review-queue').query({ reviewStatus: 'in_process' }).set(as('admin'))).body.data.data.map((m: { _id: string }) => m._id)).not.toContain(legacyId(j.mr.id));
  });

  test('a Job Card\'s MR with one item on hold and the rest approved (owner 2026-11-26): approved, the held one waits; released from the screen, which sends every line again, all approved', async () => {
    await inT((ctx) => app.get(SettingsService).set(ctx, JOB_DEMAND_REVIEW, true));
    const j = await openJob();
    expect(await statusOf(j.mr.id)).toBe('pending_approval');
    const ink = j.mr.lines.find((l) => l.itemId !== t.paper) as (typeof j.mr.lines)[number];
    const MR = `/compat/admin/inventory/material-requisition/${legacyId(j.mr.id)}`;
    const decided = await http().post(`${MR}/review-lines`).send({ lines: j.mr.lines.map((l) => ({ lineId: legacyId(l.id), decision: l.id === ink.id ? 'hold' : 'approved', ...(l.id === ink.id ? { reason: 'rate check' } : {}) })) }).set(as('admin'));
    // Owner 2026-11-26: approved, the held one waits (only the step that uses it waits)
    expect([decided.status, decided.body.message]).toEqual([200, expect.stringMatching(new RegExp(`^Material requisition approved \\(${j.mr.lines.length - 1} approved, 1 on hold\\)`))]);
    expect(await statusOf(j.mr.id)).toBe('approved');
    expect(JSON.stringify((await inT((ctx) => jobs().check(ctx, j.card.id))).items)).toContain(`waits for its review on ${j.mr.number}`);
    // Released from the screen's Submit decision, which sends every line again: the ones decided as they stand are no change
    const saved = await http().post(`${MR}/review-lines`).send({ lines: j.mr.lines.map((l) => ({ lineId: legacyId(l.id), decision: 'approved' })) }).set(as('admin'));
    expect([saved.status, saved.body.message]).toEqual([200, expect.stringMatching(/^Held items decided/)]);
    expect(await statusOf(j.mr.id)).toBe('approved');
    expect((await inT((ctx) => mrs().get(ctx, j.mr.id))).lines.every((l) => l.decision === 'approved')).toBe(true);
    // Another decision for a line approved before: still refused
    const changed = await http().post(`${MR}/review-lines`).send({ lines: [{ lineId: legacyId(j.mr.lines.find((l) => l.id !== ink.id)?.id as string), decision: 'hold' }] }).set(as('admin'));
    expect(changed.body.message).toMatch(/is already approved$/);
  });

  test('the Review line\'s Stock popup (owner 2026-11-23): only this item in the store (how much, how much free to take for it, what it holds) and the decision; no other jobs shown', async () => {
    const lineStock = app.get(LineStockService, { strict: false });
    const scope = scopesFor(await who('admin'), 'materialRequisition_read');
    const first = await openJob();
    const paperLine = (mr: typeof first.mr) => mr.lines.find((l) => l.itemId === t.paper) as (typeof first.mr.lines)[number];
    await stock(t.paper, 500);
    const second = await openJob({ stocked: false });
    const view = await inT((ctx) => lineStock.of(ctx, scope, second.mr.id, paperLine(second.mr).id));
    expect(view.line).toMatchObject({ mrNumber: second.mr.number, itemId: t.paper, asked: paperLine(second.mr).quantity, approvedQty: paperLine(second.mr).quantity, issued: 0, buying: 0 });
    expect(Object.keys(view).sort()).toEqual(['altReasons', 'comingIn', 'cutReasons', 'line', 'otherPapers', 'stock', 'takeReasons']);
    expect(view.stock.lots.length).toBeGreaterThan(0);
    for (const l of view.stock.lots) expect(Object.keys(l)).not.toContain('heldBy');
    expect(view.stock.freeToTake).toBe(Math.round((view.stock.free + view.line.holdsNow) * 1000) / 1000);
    expect(view.stock.inStore).toBe(view.stock.lots.reduce((t2, l) => t2 + l.quantity, 0));
    expect(view.cutReasons.map((r) => r.label)).toEqual(expect.arrayContaining(['Enough for the job', 'Other']));
    expect(JSON.stringify(view)).not.toContain(first.mr.number);
    expect(await refusal(inT((ctx) => lineStock.of(ctx, scope, second.mr.id, paperLine(first.mr).id)))).toBe('That line is not on this MR');
    // The first job's own popup (STOCK-07): the lots its line holds are free for it to pick again, as its free to take says
    const own = await inT((ctx) => lineStock.of(ctx, scope, first.mr.id, paperLine(first.mr).id));
    expect(own.line.holdsNow).toBeGreaterThan(0);
    expect(own.stock.lots.reduce((t2, l) => t2 + l.free, 0)).toBeGreaterThanOrEqual(own.line.holdsNow);
  });

  test('the reviewer decides the line in Stock ▸ (owner 2026-11-23): approve 800 of 1000 asked, so much from stock, the rest bought; they add up; less than asked needs why; the approval must be for it; the RFQ asks only what is bought', async () => {
    await inT((ctx) => app.get(SettingsService).set(ctx, 'production.demand_review', true));
    const j = await openJob({ stocked: false });
    const pending = await inT((ctx) => mrs().get(ctx, j.mr.id));
    const line = pending.lines.find((l) => l.itemId === t.paper) as (typeof pending.lines)[number];
    await stock(t.paper, 300);
    const admin = await who('admin');
    const choose = (input: Record<string, unknown>) => inT((ctx) => mrs().setStockChoice(ctx, admin, j.mr.id, line.id, input as never));
    const asked = line.quantity;
    const less = asked - 100;
    // Every check, in words
    expect(await refusal(choose({ approvedQty: asked + 1, fromStock: 0 }))).toMatch(/no more than the .* asked can be approved/);
    expect(await refusal(choose({ approvedQty: 0, fromStock: 0 }))).toMatch(/the quantity to approve is a number more than 0/);
    expect(await refusal(choose({ approvedQty: less, fromStock: 301 }))).toMatch(/only 300 .* is free to take from stock now, not 301/);
    expect(await refusal(choose({ approvedQty: less, fromStock: 200, buy: 50 }))).toMatch(/from stock 200 \+ buy 50 must come to/);
    expect(await refusal(choose({ approvedQty: less, fromStock: less + 1 }))).toMatch(/from stock is more than the .* it still needs/);
    expect(await refusal(choose({ approvedQty: less, fromStock: 200 }))).toMatch(/say why .* asked is approved/);
    expect(await refusal(choose({ approvedQty: less, fromStock: 200, reasonId: 'other' }))).toBe(`${line.itemName}: "Other" needs a note`);
    expect(await choose({ approvedQty: less, fromStock: 200, reasonId: 'enough_for_job' })).toMatchObject({ approvedQty: less, fromStock: 200, buy: less - 200, reason: 'Enough for the job' });
    const popup = await inT((ctx) => app.get(LineStockService, { strict: false }).of(ctx, scopesFor(admin, 'materialRequisition_read'), j.mr.id, line.id));
    expect(popup.line.choice).toEqual({ approvedQty: less, fromStock: 200, buy: less - 200, lots: [], alternatives: [] });
    // The approval is for what was chosen
    const decisions = pending.lines.map((l) => ({ lineId: l.id, decision: 'approve' as const, ...(l.id === line.id ? { quantity: less, reason: 'Enough for the job' } : {}) }));
    const demand = app.get(JobDemandService);
    const wrong = pending.lines.map((l) => ({ lineId: l.id, decision: 'approve' as const }));
    expect(await refusal(inT((ctx) => demand.reviewLines(ctx, j.mr.id, wrong)))).toBe(`${line.itemName}: its stock was chosen for ${less} ${line.uom} approved, not ${asked}: approve ${less} or choose again (Stock ▸)`);
    await inT((ctx) => demand.reviewLines(ctx, j.mr.id, decisions));
    const f = (await inT((ctx) => mrs().figures(ctx, j.mr.id))).find((x) => x.lineId === line.id)?.figures as { reserved: number; toRfq: number; stillToIssue: number };
    expect([f.stillToIssue, f.reserved, f.toRfq]).toEqual([less, 200, less - 200]);
    // The job needs what was approved: short only what is still to come
    const paperOf = (await inT((ctx) => app.get(JobCardService).materials(ctx, j.card.id))).materials.find((m) => m.itemId === t.paper) as { needed: number; short: number; approvedLess: boolean };
    expect(paperOf).toMatchObject({ needed: less, short: less - 200, approvedLess: true });
  });

  test('Stock ▸ lists the other papers of the line\'s Paper Type in stock (owner 2026-11-23: all FBB for an FBB line); one taken is its own line, following the line at Approve; the job counts it as its paper', async () => {
    await inT((ctx) => app.get(SettingsService).set(ctx, 'production.demand_review', true));
    // The job's paper and a bigger sheet of the same Paper Type; one of another type is never listed
    await owner.query('update items set paper_type_id = $1 where id = $2', [t.paperType, t.paper]);
    const bigger = await inT((ctx) => app.get(ItemsService).create(ctx, { itemType: 'paper', attributes: { quality: 'Art Card', gsm: 300, mill: 'JK', widthIn: 25, lengthIn: 36 }, paperTypeId: t.paperType }));
    const stranger = await inT((ctx) => app.get(ItemsService).create(ctx, { itemType: 'paper', attributes: { quality: 'Maplitho', gsm: 90, mill: 'JK', widthIn: 25, lengthIn: 36 } }));
    for (const id of [bigger.id, stranger.id]) await inT((ctx) => app.get(StockLedgerService).post(ctx, { lines: [{ movementType: 'opening', itemId: id, storageLocationId: t.store, quantity: 500, rate: 1 }] }));
    const j = await openJob({ stocked: false });
    const pending = await inT((ctx) => mrs().get(ctx, j.mr.id));
    const line = pending.lines.find((l) => l.itemId === t.paper) as (typeof pending.lines)[number];
    const admin = await who('admin');
    const popupOf = () => inT((ctx) => app.get(LineStockService, { strict: false }).of(ctx, scopesFor(admin, 'materialRequisition_read'), j.mr.id, line.id));
    const view = await popupOf();
    expect(view.otherPapers.papers.map((p) => p.itemId)).toEqual([bigger.id]);
    expect(view.otherPapers.papers[0]).toMatchObject({ gsm: 300, widthIn: 25, lengthIn: 36, freeToTake: 500, taken: 0 });
    const choose = (input: Record<string, unknown>) => inT((ctx) => mrs().setStockChoice(ctx, admin, j.mr.id, line.id, input as never));
    const asked = line.quantity;
    // Checked in words
    expect(await refusal(choose({ fromStock: 0, alternatives: [{ itemId: bigger.id, quantity: 501 }] }))).toMatch(/only 500 .* is free to take now, not 501/);
    expect(await refusal(choose({ fromStock: 0, alternatives: [{ itemId: stranger.id, quantity: 10 }] }))).toMatch(/^Other paper 1: not a .* with stock at this plant/);
    expect(await refusal(choose({ fromStock: 0, alternatives: [{ itemId: bigger.id, quantity: 300 }] }))).toMatch(/say why another paper is used/);
    // 300 of the bigger sheet, the rest bought
    const done = await choose({ fromStock: 0, alternatives: [{ itemId: bigger.id, quantity: 300 }], altReasonId: 'bigger_size' });
    expect(done).toMatchObject({ approvedQty: asked, ownQty: asked - 300, fromStock: 0, buy: asked - 300, reason: `${bigger.name} 300 Sheets instead (Same paper, bigger size (cut down))` });
    const after = await inT((ctx) => mrs().get(ctx, j.mr.id));
    const alt = after.lines.find((l) => l.alternativeOf === line.id) as (typeof after.lines)[number];
    expect(alt).toMatchObject({ itemId: bigger.id, quantity: 300, decision: 'pending' });
    expect((await popupOf()).line.choice?.alternatives).toEqual([{ itemId: bigger.id, quantity: 300 }]);
    // Approve: the line for its own part, the other paper follows it
    const decisions = after.lines.filter((l) => !l.alternativeOf).map((l) => ({ lineId: l.id, decision: 'approve' as const, ...(l.id === line.id ? { quantity: asked - 300, reason: done.reason as string } : {}) }));
    await inT((ctx) => app.get(JobDemandService).reviewLines(ctx, j.mr.id, decisions));
    const approved = await inT((ctx) => mrs().get(ctx, j.mr.id));
    expect(approved.lines.find((l) => l.id === alt.id)).toMatchObject({ decision: 'approved', approvedQty: 300 });
    const f = (await inT((ctx) => mrs().figures(ctx, j.mr.id))).find((x) => x.lineId === alt.id)?.figures as { reserved: number };
    expect(f.reserved).toBe(300);
    // The job: the bigger sheet is its paper "instead of", its own paper needs only the rest
    const { materials } = await inT((ctx) => app.get(JobCardService).materials(ctx, j.card.id));
    expect(materials.find((m) => m.itemId === bigger.id)).toMatchObject({ for: `Instead of ${line.itemName}`, insteadOf: t.paper, reserved: 300 });
    expect(materials.find((m) => m.itemId === t.paper)).toMatchObject({ needed: asked - 300 });
    // A Job Card change keeps the other paper's line
    await inT((ctx) => app.get(JobCardService).addMaterial(ctx, j.card.id, { itemId: t.board, quantity: 1, remark: 'Packing' } as never));
    expect((await inT((ctx) => mrs().get(ctx, j.mr.id))).lines.some((l) => l.id === alt.id)).toBe(true);
  });

  test('Stock ▸ Coming in (owner 2026-11-23): an open PO promised to one job is shown with that job; a more urgent job takes part of it with why; the other job goes short and is told; the first goods to arrive are the urgent job\'s', async () => {
    await inT((ctx) => app.get(SettingsService).set(ctx, 'production.demand_review', true));
    const actor = await who('admin');
    const demand = app.get(JobDemandService);
    // Job A: approved, its paper on a PO due in 3 days
    const a = await openJob({ stocked: false });
    const aMr = await inT((ctx) => mrs().get(ctx, a.mr.id));
    await inT((ctx) => demand.reviewLines(ctx, a.mr.id, aMr.lines.map((l) => ({ lineId: l.id, decision: 'approve' as const }))));
    const aLine = aMr.lines.find((l) => l.itemId === t.paper) as (typeof aMr.lines)[number];
    const supplier = await inT((ctx) => app.get(SuppliersService).create(ctx, { name: 'Coming In Paper Co', gstin: gstin('24AABCC9876D1Z'), city: 'Ahmedabad', itemTypes: ['paper'] } as never));
    const draft = await inT((ctx) => app.get(DirectPoService).create(ctx, undefined, { supplierId: supplier.id, plantId: t.ahd, deliveryDate: new Date(new Date(`${localToday("Asia/Kolkata")}T00:00:00Z`).getTime() + 3 * 864e5).toISOString().slice(0, 10), modeOfTransport: 'road', lines: [{ itemId: t.paper, quantity: 500, rate: 4, gstPercent: 12 }] } as never));
    await owner.query('update po_lines set mr_line_id = $1 where po_id = $2', [aLine.id, draft.id]);
    const po = await inT((ctx) => app.get(PoService).send(ctx, draft.id, 'manual', actor));
    // Job B: critical, waiting for review
    const b = await openJob({ stocked: false });
    await owner.query(`update material_requisitions set urgency = 'critical' where id = $1`, [b.mr.id]);
    const bMr = await inT((ctx) => mrs().get(ctx, b.mr.id));
    const bLine = bMr.lines.find((l) => l.itemId === t.paper) as (typeof bMr.lines)[number];
    const incoming = app.get(IncomingSupplyService);
    const seen = await inT((ctx) => incoming.forLine(ctx, b.mr.id, bLine.id));
    const part = seen.parts.find((p) => p.poLineId === draft.lines[0].id) as (typeof seen.parts)[number];
    expect(part).toMatchObject({ poNumber: po.number, quantity: 500, free: false, mine: false, moreUrgent: true, holder: { mrNumber: a.mr.number, job: a.card.number, urgency: 'normal' } });
    const take = (input: Record<string, unknown>) => inT((ctx) => incoming.take(ctx, actor, b.mr.id, bLine.id, { poLineId: part.poLineId, holderLineId: aLine.id, ...input }));
    // Checked in words
    expect(await refusal(take({ quantity: 501, reasonId: 'urgent_order' }))).toMatch(/only 500 .* is promised to .*, not 501/);
    expect(await refusal(take({ quantity: 300 }))).toMatch(/say why it is taken from/);
    // Taken: 300 for B, with why
    const after = await take({ quantity: 300, reasonId: 'urgent_order' });
    expect(after.parts.find((p) => p.mine)).toMatchObject({ quantity: 300 });
    expect(after.parts.find((p) => p.holderLineId === aLine.id)).toMatchObject({ quantity: 200 });
    const fig = async (mrId: string, lineId: string) => (await inT((ctx) => mrs().figures(ctx, mrId))).find((x) => x.lineId === lineId)?.figures as { onOrder: number; toRfq: number };
    expect((await fig(b.mr.id, bLine.id)).onOrder).toBe(300);
    const aFig = await fig(a.mr.id, aLine.id);
    expect(aFig.onOrder).toBe(200);
    expect(aFig.toRfq).toBeGreaterThanOrEqual(300);
    // A's requester is told
    expect((await owner.query(`select count(*)::int as n from outbox_events where type = 'MR.supply_taken' and doc_id = $1`, [a.mr.id])).rows[0].n).toBe(1);
    // 400 arrive: the first 300 are B's own goods, the other 100 A's
    const grns = app.get(GrnService);
    const grn = await inT((ctx) => grns.create(ctx, { poId: draft.id, storageLocationId: t.store, challanNo: 'DC-CI', lines: [{ poLineId: draft.lines[0].id, quantity: 400 }] } as never, actor));
    await inT((ctx) => grns.sendToQc(ctx, grn.id, actor));
    const inQc = await inT((ctx) => grns.get(ctx, grn.id));
    await inT((ctx) => grns.recordQc(ctx, actor, grn.id, { lines: [{ lineId: inQc.lines[0].id, accepted: 400 }] } as never));
    const received = await inT((ctx) => app.get(ProcurementHooks).received(ctx, [aLine.id, bLine.id]));
    expect([received.get(bLine.id), received.get(aLine.id)]).toEqual([300, 100]);
  });

  test('the reviewer chooses how much comes from stock (owner 2026-11-19): the line holds only that, the rest goes to buy; more than it needs refused; all of it again lifts the limit', async () => {
    const j = await openJob();
    const line = j.mr.lines.find((l) => l.itemId === t.paper) as (typeof j.mr.lines)[number];
    const figuresOf = async () => (await inT((ctx) => mrs().figures(ctx, j.mr.id))).find((x) => x.lineId === line.id)?.figures as { reserved: number; toRfq: number };
    expect((await figuresOf()).reserved).toBe(line.quantity);
    const admin = await who('admin');
    expect(await inT((ctx) => mrs().setStockChoice(ctx, admin, j.mr.id, line.id, { fromStock: 100 }))).toMatchObject({ approvedQty: line.quantity, fromStock: 100, buy: line.quantity - 100 });
    const chosen = await figuresOf();
    expect([chosen.reserved, chosen.toRfq]).toEqual([100, line.quantity - 100]);
    const popup = await inT((ctx) => app.get(LineStockService, { strict: false }).of(ctx, scopesFor(admin, 'materialRequisition_read'), j.mr.id, line.id));
    expect(popup.line.choice).toEqual({ approvedQty: line.quantity, fromStock: 100, buy: line.quantity - 100, lots: [], alternatives: [] });
    expect(await refusal(inT((ctx) => mrs().setStockChoice(ctx, admin, j.mr.id, line.id, { fromStock: line.quantity + 1 })))).toBe(`${line.itemName}: ${line.quantity + 1} ${line.uom} from stock is more than the ${line.quantity} ${line.uom} it still needs`);
    expect(await refusal(inT((ctx) => mrs().setStockChoice(ctx, admin, j.mr.id, line.id, { fromStock: -1 })))).toBe(`${line.itemName}: how much comes from stock is a number, 0 or more`);
    await inT((ctx) => mrs().setStockChoice(ctx, admin, j.mr.id, line.id, { fromStock: line.quantity }));
    expect((await figuresOf()).reserved).toBe(line.quantity);
    expect((await owner.query('select buy_qty from mr_lines where id = $1', [line.id])).rows[0].buy_qty).toBeNull();
  });

  test('approving a line whose chosen stock is no longer free is refused, saying so (owner 2026-11-19: stock never moves silently)', async () => {
    await inT((ctx) => app.get(SettingsService).set(ctx, 'production.demand_review', true));
    const j = await openJob({ stocked: false });
    const pending = (await inT((ctx) => mrs().get(ctx, j.mr.id)));
    expect(pending.status).toBe('pending_approval');
    const line = pending.lines.find((l) => l.itemId === t.paper) as (typeof pending.lines)[number];
    await stock(t.paper, 100);
    const admin = await who('admin');
    // More than is free now is refused at once (owner 2026-11-23)
    expect(await refusal(inT((ctx) => mrs().setStockChoice(ctx, admin, j.mr.id, line.id, { fromStock: 150 })))).toMatch(/only 100 .* is free to take from stock now, not 150/);
    await inT((ctx) => mrs().setStockChoice(ctx, admin, j.mr.id, line.id, { fromStock: 100 }));
    // 50 of it goes out meanwhile: the approval refuses, saying so
    await inT((ctx) => app.get(StockLedgerService).post(ctx, { lines: [{ movementType: 'issue', itemId: t.paper, storageLocationId: t.store, quantity: 50 }] }));
    const decisions = pending.lines.map((l) => ({ lineId: l.id, decision: 'approve' as const }));
    const demand = app.get(JobDemandService);
    expect(await refusal(inT((ctx) => demand.reviewLines(ctx, j.mr.id, decisions)))).toBe(`${line.itemName}: you chose 100 ${line.uom} from stock, but only 50 ${line.uom} is free now: change your choice (Stock ▸)`);
    await inT((ctx) => mrs().setStockChoice(ctx, admin, j.mr.id, line.id, { fromStock: 50 }));
    await inT((ctx) => demand.reviewLines(ctx, j.mr.id, decisions));
    const after = (await inT((ctx) => mrs().figures(ctx, j.mr.id))).find((x) => x.lineId === line.id)?.figures as { reserved: number; toRfq: number };
    expect([after.reserved, after.toRfq]).toEqual([50, line.quantity - 50]);
  });

  test('the reviewer chooses the lots (owner 2026-11-19): the hold sits on them, the issue takes them first, another job takes them last; lots that do not add up or a lot over its stock refused', async () => {
    const j = await openJob({ stocked: false });
    const line = j.mr.lines.find((l) => l.itemId === t.paper) as (typeof j.mr.lines)[number];
    const lot = (batch: string, quantity: number) => inT((ctx) => app.get(StockLedgerService).post(ctx, { lines: [{ movementType: 'opening', itemId: t.paper, storageLocationId: t.store, batch, quantity, rate: 1 }] }));
    await lot('B-OLD', line.quantity);
    await lot('B-NEW', line.quantity);
    const admin = await who('admin');
    const heldIn = async () => (await inT((ctx) => app.get(HeldInService).of(ctx, [t.paper], [t.ahd]))).get(line.id);
    // Nothing chosen: the oldest lot first
    expect((await heldIn())?.fromFree.lots.map((l) => l.batch)).toEqual(['B-OLD']);
    // The newer lot chosen: the hold sits on it, the issue takes it first
    await inT((ctx) => mrs().setStockChoice(ctx, admin, j.mr.id, line.id, { fromStock: line.quantity, lots: [{ storageLocationId: t.store, batch: 'B-NEW', quantity: line.quantity }] }));
    expect((await heldIn())?.fromFree.lots.map((l) => l.batch)).toEqual(['B-NEW']);
    const mine = await inT((ctx) => app.get(ReservationService).claimsFor(ctx, t.paper, t.ahd, line.id));
    expect(mine.mine[0]).toBe('B-NEW');
    // Another job's issue takes it last
    const other = await inT((ctx) => app.get(ReservationService).claimsFor(ctx, t.paper, t.ahd, null));
    expect(other.others.has('B-NEW')).toBe(true);
    const popup = await inT((ctx) => app.get(LineStockService, { strict: false }).of(ctx, scopesFor(admin, 'materialRequisition_read'), j.mr.id, line.id));
    expect(popup.line.choice?.lots).toEqual([{ storageLocationId: t.store, batch: 'B-NEW', quantity: line.quantity }]);
    // Refused in words
    expect(await refusal(inT((ctx) => mrs().setStockChoice(ctx, admin, j.mr.id, line.id, { fromStock: line.quantity, lots: [{ storageLocationId: t.store, batch: 'B-NEW', quantity: 10 }] }))))
      .toBe(`The lots chosen come to 10 ${line.uom}, but ${line.quantity} ${line.uom} comes from stock: make them the same`);
    expect(await refusal(inT((ctx) => mrs().setStockChoice(ctx, admin, j.mr.id, line.id, { fromStock: line.quantity, lots: [{ storageLocationId: t.store, batch: 'B-NEW', quantity: line.quantity + 1 }] }))))
      .toBe(`Lot B-NEW has ${line.quantity} ${line.uom}, not ${line.quantity + 1}`);
    expect(await refusal(inT((ctx) => mrs().setStockChoice(ctx, admin, j.mr.id, line.id, { fromStock: 5, lots: [{ storageLocationId: t.store, batch: 'NOPE', quantity: 5 }] }))))
      .toBe(`Lot 1: not usable stock of ${line.itemName} at this plant (reload the stock)`);
    // All of it again with no lots: the oldest first again
    await inT((ctx) => mrs().setStockChoice(ctx, admin, j.mr.id, line.id, { fromStock: line.quantity }));
    expect((await heldIn())?.fromFree.lots.map((l) => l.batch)).toEqual(['B-OLD']);
  });

  test('the Work Order\'s operations lane (owner 2026-11-21): in plan order, the first ready, the next waiting for it; given something, the next is ready; the list says where the job is now', async () => {
    const j = await openJob();
    await inT((ctx) => jobs().submit(ctx, j.card.id));
    // Submitted, its material not issued: every step waits, saying so
    const before = await inT((ctx) => opcs().lane(ctx, j.card.id));
    expect(before.map((s) => [s.operation, s.state])).toEqual([['sheeting', 'waiting'], ['printing', 'waiting'], ['packing', 'waiting']]);
    expect(before[0].reason).toBe('Its material is not issued yet (Issue Material)');
    await issueOf(j.mr.id, t.paper, 100);
    const lane = await inT((ctx) => opcs().lane(ctx, j.card.id));
    expect(lane.map((s) => [s.operation, s.state, s.reason])).toEqual([['sheeting', 'ready', null], ['printing', 'waiting', 'Waits for Sheeting'], ['packing', 'waiting', 'Waits for Printing (front)']]);
    expect(lane[0]).toMatchObject({ machineName: 'Cutter', available: 100 });
    const listed = async () => (await inT((ctx) => jobs().list(ctx, { plantIds: 'all', statuses: ['in_process'] }))).data.find((r) => r.id === j.card.id);
    expect(await listed()).toMatchObject({ stepsDone: 0, stepsTotal: 3, nowAt: 'Sheeting: ready to start' });
    // Sheeting gives some: printing may start (steps overlap), sheeting stays started
    await inT((ctx) => opcs().addEntry(ctx, lane[0].id, { good: 50 } as never));
    const after = await inT((ctx) => opcs().lane(ctx, j.card.id));
    expect(after.map((s) => s.state)).toEqual(['started', 'ready', 'waiting']);
    expect(await listed()).toMatchObject({ nowAt: 'Sheeting: started' });
    // The job page carries it
    expect((await inT((ctx) => jobs().job(ctx, j.card.id))).lane.map((s) => s.operation)).toEqual(['sheeting', 'printing', 'packing']);
  });

  test('F4: a step is entered only once its material went to the job; its first step takes the paper issued, each next what the step before it gave; never more', async () => {
    const j = await openJob();
    await inT((ctx) => jobs().submit(ctx, j.card.id));
    const [cut] = (await inT((ctx) => jobs().job(ctx, j.card.id))).operations;
    expect(await refusal(enter(cut.id, { good: 10 }))).toBe(`${j.card.number} is not started: send its material first (Start, on its Production Job page)`);
    await issueOf(j.mr.id, t.paper, 100);
    const [sheeting, printing, packing] = (await inT((ctx) => jobs().job(ctx, j.card.id))).operations;
    expect([sheeting.label, printing.label, packing.label]).toEqual(['Sheeting', 'Printing', 'Packing']);
    expect((await inT((ctx) => opcs().get(ctx, sheeting.id))).totals.available).toBe(100);
    // A step's sheets and pieces are whole; a waste line that is not a number is refused, not skipped
    expect(await refusal(enter(sheeting.id, { good: 2.5 }))).toBe('Good: 2.5 is not a quantity of Sheets (whole numbers only)');
    expect(await refusal(enter(sheeting.id, { good: 10, waste: [{ quantity: 'abc' }] }))).toBe('Waste line 1: the quantity is a number more than 0');
    expect(await refusal(enter(sheeting.id, { good: 10, waste: [{ quantity: -3 }] }))).toBe('Waste line 1: the quantity is a number more than 0');
    expect(await refusal(enter(sheeting.id, { good: 101 }))).toBe(`${sheeting.number} can take at most 100 Sheets now: the paper issued to the job, less what it took (101 entered)`);
    const after = await enter(sheeting.id, { good: 100 });
    expect([after.status, after.totals.taken, after.totals.given, after.totals.available]).toEqual(['work_in_progress', 100, 200, 0]);
    // Printing takes what sheeting gave: 100 paper sheets cut in two
    const p = await inT((ctx) => opcs().get(ctx, printing.id));
    expect([p.totals.available, p.source.label]).toEqual([200, 'Sheeting']);
    expect(await refusal(enter(printing.id, { good: 150, waste: [] }))).toBeNull();
    // Packing counts pieces: the 150 printed sheets give 600 at 4 UPS (the plan's own ratio, as no die-cut is asked)
    expect(await refusal(enter(packing.id, { good: 601 }))).toMatch(/can take at most 600 Pcs now: what the step before it gave/);
    // Not closed while the step before it is still open (the ten-order scenario: steps closed on nothing, the floor's
    // glue used with them): its final entry waits for printing's, and floor stock goes only with what a step made
    expect(await refusal(enter(packing.id, { good: 100, final: true }))).toBe(`${packing.number} can't take its final entry yet: the step before it (Printing) is still open, so more is to come. Enter what this step did without Final, or finish the step before it first`);
    expect(await refusal(enter(packing.id, { good: 0, final: false, materials: [{ mrLineId: j.mr.lines[0].id, quantity: 1 }] }))).toMatch(/Enter what the step gave good, or its waste|floor stock is used only on an entry that made something/);
    expect(await refusal(enter(packing.id, { good: 100 }))).toBeNull();
  });

  test('F4: waste with no reason asked (owner 2026-12-02); above the allowance it is taken (or the plant blocks it); a final entry closes the step and says what it did not account for', async () => {
    const tear = await reason('TEAR', 'Paper tear');
    const { card, ops: [sheeting, printing] } = await runningJob(100);
    // The cutter has no waste allowance here: any waste is above it; the plant's block refuses it
    await inT((ctx) => app.get(SettingsService).set(ctx, WASTE_OVER_ALLOWANCE, 'block'));
    expect(await refusal(enter(sheeting.id, { good: 90, waste: [{ phase: 'running', quantity: 4 }] }))).toMatch(/waste would be 4 Sheets above its allowance of 0: the plant does not allow it/);
    await inT((ctx) => app.get(SettingsService).set(ctx, WASTE_OVER_ALLOWANCE, 'warn'));
    // A reason given is still a waste reason
    expect(await refusal(enter(sheeting.id, { good: 90, waste: [{ phase: 'running', reasonId: randomUUID(), quantity: 4 }] }))).toMatch(/Waste line 1: that is not a waste reason/);
    // Warn (the default): taken with no reason; one given is kept
    const one = await enter(sheeting.id, { good: 90, waste: [{ phase: 'running', quantity: 3 }, { phase: 'running', reasonId: tear.id, quantity: 1 }] });
    expect([one.totals.waste, one.totals.available, one.rows[0].waste_lines]).toEqual([4, 6, [{ phase: 'running', reason: null, quantity: 3 }, { phase: 'running', reason: 'Paper tear', quantity: 1 }]]);
    // Final on the first step: the 6 sheets it did not take are still blank paper (owner 2026-12-12), not waste; the step
    // takes no more, and they may go back to the store
    const closed = await enter(sheeting.id, { good: 0, final: true });
    expect([closed.status, closed.totals.notAccounted, closed.totals.available]).toEqual(['completed', 0, 0]);
    expect(await refusal(enter(sheeting.id, { good: 1 }))).toMatch(/is completed: it has its final entry/);
    expect(await inT((ctx) => opcs().paperUse(ctx, card.id))).toMatchObject({ taken: 94, blank: 6 });
    // Printing has the 180 sheets the 90 gave; its final entry leaves 10 not accounted for (lost at the step)
    expect((await inT((ctx) => opcs().get(ctx, printing.id))).totals.available).toBe(180);
    const printed = await enter(printing.id, { good: 170, final: true });
    expect([printed.status, printed.totals.notAccounted]).toEqual(['completed', 10]);
  });

  test('F4: the latest entry is reversed with a reason, never once the next step took what it gave; a job with entries does not go back to open', async () => {
    const { card, ops: [sheeting, printing] } = await runningJob(100);
    await enter(sheeting.id, { good: 50 });
    await enter(sheeting.id, { good: 50 });
    await enter(printing.id, { good: 150 });
    expect(await refusal(inT((ctx) => opcs().reverseLast(ctx, sheeting.id, 'typed twice')))).toMatch(/can't be reversed: the next step has already taken 150, more than this step would give without it \(100\)/);
    expect(await refusal(inT((ctx) => jobs().withdraw(ctx, card.id, { reason: 'wrong press chosen' })))).toMatch(/has material issued|has entries on its Operation Cards/);
    await inT((ctx) => opcs().reverseLast(ctx, printing.id, 'wrong count typed'));
    const back = await inT((ctx) => opcs().reverseLast(ctx, sheeting.id, 'typed twice'));
    expect([back.status, back.totals.good, back.rows.map((r) => !!r.reversed)]).toEqual(['work_in_progress', 50, [false, true]]);
    expect((await inT((ctx) => opcs().get(ctx, printing.id))).status).toBe('open');
  });

  test('F4: floor stock (ink) used at a step: from the Production Floor against the job\'s MR line, which counts it issued; back with the entry\'s reversal', async () => {
    await owner.query(`update items set stock_section = 'floor' where id = $1`, [t.inks.c]);
    const floor = await floorPlace();
    await inT((ctx) => app.get(StockLedgerService).post(ctx, { lines: [{ movementType: 'opening', itemId: t.inks.c, storageLocationId: floor.id, quantity: 3, rate: 600 }] }));
    ownFloorStock.add(t.inks.c);
    onTestFinished(() => { ownFloorStock.delete(t.inks.c); });
    const { mr: main, ops: [sheeting, printing] } = await runningJob(100);
    await enter(sheeting.id, { good: 100 });
    const form = await inT((ctx) => opcs().entryForm(ctx, printing.id));
    const cyan = form.floorStock.find((l) => l.itemId === t.inks.c) as { mrLineId: string; stillToUse: number };
    expect(cyan.stillToUse).toBeGreaterThan(0);
    expect(await refusal(enter(printing.id, { good: 100, materials: [{ mrLineId: cyan.mrLineId, quantity: cyan.stillToUse + 1 }] }))).toMatch(/the job holds .* of it .*: raise a supplementary MR for more/);
    const used = Math.min(0.5, cyan.stillToUse);
    const done = await enter(printing.id, { good: 100, materials: [{ mrLineId: cyan.mrLineId, quantity: used }] });
    expect(done.rows[0].materials).toEqual([{ itemName: expect.any(String), batch: '', quantity: used, uom: 'Kg' }]);
    const issued = async () => (await inT((ctx) => mrs().get(ctx, main.id))).lines.find((l: { itemId: string }) => l.itemId === t.inks.c)?.issuedQty;
    expect(await issued()).toBe(used);
    expect((await lotsOf(t.inks.c)).find((l) => l.kind === 'production')?.quantity).toBe(3 - used);
    await inT((ctx) => opcs().reverseLast(ctx, printing.id, 'ink typed on the wrong job'));
    expect(await issued()).toBe(0);
    expect((await lotsOf(t.inks.c)).find((l) => l.kind === 'production')?.quantity).toBe(3);
  });

  test('a step\'s final entry says how much of its floor stock it used (owner 2026-12-13): refused when left out, 0 is an answer; its share offered; the setting off asks nothing', async () => {
    await inT((ctx) => app.get(SettingsService).set(ctx, FINAL_ENTRY_FLOOR_USE, true));
    await owner.query(`update items set stock_section = 'floor' where id = $1`, [t.inks.c]);
    const floor = await floorPlace();
    await inT((ctx) => app.get(StockLedgerService).post(ctx, { lines: [{ movementType: 'opening', itemId: t.inks.c, storageLocationId: floor.id, quantity: 3, rate: 600 }] }));
    ownFloorStock.add(t.inks.c);
    onTestFinished(() => { ownFloorStock.delete(t.inks.c); });
    const { mr: main, ops: [sheeting, printing] } = await runningJob(100);
    // A step that does not use the ink is never asked for it
    await enter(sheeting.id, { good: 100, final: true });
    const form = await inT((ctx) => opcs().entryForm(ctx, printing.id));
    expect(form.floorUseAsked).toBe(true);
    const cyan = form.floorStock.find((l) => l.itemId === t.inks.c) as { mrLineId: string; stillToUse: number; share: number; own: boolean; itemName: string; uom: string };
    // The job's one printing step: all that is still to use is its share
    expect([cyan.own, cyan.share]).toEqual([true, cyan.stillToUse]);
    // Each of its own floor items is named (here the process inks and the Pantone), cyan among them
    const asked = await refusal(enter(printing.id, { good: 100, final: true }));
    expect(asked).toMatch(new RegExp(`^${printing.number}'s final entry: say how much of .*this step used, 0 if none$`));
    expect(asked).toContain(`${cyan.itemName} (${cyan.share} ${cyan.uom} is this step's share of what is still to use)`);
    // Every own line said (cyan's use, the others none)
    const others = form.floorStock.filter((l) => l.own && l.stillToUse > 0 && l.mrLineId !== cyan.mrLineId).map((l) => ({ mrLineId: l.mrLineId, quantity: 0 }));
    // A part entry is not asked
    await enter(printing.id, { good: 40 });
    // Said: what it used comes off the floor against the MR line
    const used = Math.min(0.4, cyan.stillToUse);
    const done = await enter(printing.id, { good: 60, final: true, materials: [{ mrLineId: cyan.mrLineId, quantity: used }, ...others] });
    expect(done.status).toBe('completed');
    expect((await inT((ctx) => mrs().get(ctx, main.id))).lines.find((l: { itemId: string }) => l.itemId === t.inks.c)?.issuedQty).toBe(used);
    // 0 is an answer (none used); and with the setting off nothing is asked
    await inT((ctx) => opcs().reverseLast(ctx, printing.id, 'ink counted wrong'));
    const zero = await enter(printing.id, { good: 60, final: true, materials: [{ mrLineId: cyan.mrLineId, quantity: 0 }, ...others] });
    expect(zero.status).toBe('completed');
    await inT((ctx) => opcs().reverseLast(ctx, printing.id, 'entered again with the setting off'));
    await inT((ctx) => app.get(SettingsService).set(ctx, FINAL_ENTRY_FLOOR_USE, false));
    try {
      expect((await inT((ctx) => opcs().entryForm(ctx, printing.id))).floorUseAsked).toBe(false);
      expect((await enter(printing.id, { good: 60, final: true })).status).toBe('completed');
    } finally {
      // This file's other tests make final entries about other things: the rule stays off for them (see beforeAll)
      await inT((ctx) => app.get(SettingsService).set(ctx, FINAL_ENTRY_FLOOR_USE, false));
    }
  });

  test('F4: over the screens\' API: the list with its counts, a card\'s page and its entry form, an entry and its reversal; the rights', async () => {
    const { ops: [sheeting] } = await runningJob(100);
    const P = '/compat/admin/operation-cards';
    const list = await http().get(`${P}?status=open`).set(as('planner'));
    expect(list.status).toBe(200);
    expect(list.body.data.data.map((r: { number: string }) => r.number)).toContain(sheeting.number);
    expect((await http().get(`${P}/counts`).set(as('planner'))).body.data).toMatchObject({ open: 3, work_in_progress: 0, completed: 0, all: 3 });
    const id = legacyId(sheeting.id);
    expect((await http().get(`${P}/${id}`).set(as('planner'))).body.data.totals.available).toBe(100);
    expect((await http().get(`${P}/${id}/entry-form`).set(as('planner'))).body.data).toMatchObject({ today: expect.any(String), machines: [expect.objectContaining({ name: 'Cutter' })] });
    const half = await http().post(`${P}/${id}/entries`).set(as('planner')).send({ good: 50 });
    expect([half.status, half.body.message, half.body.data.status]).toEqual([200, `${sheeting.number}: entry saved`, 'work_in_progress']);
    // Sent twice (a double click, owner 2026-12-12): the same entry moments later is not saved again
    const twice = await http().post(`${P}/${id}/entries`).set(as('planner')).send({ good: 50 });
    expect([twice.status, twice.body.message]).toEqual([409, `${sheeting.number}: this entry was saved a moment ago (entry 1); it is not saved twice`]);
    expect((await http().get(`${P}/${id}`).set(as('planner'))).body.data.totals.good).toBe(50);
    await http().post(`${P}/${id}/reverse`).set(as('planner')).send({ reason: 'start over again' });
    const saved = await http().post(`${P}/${id}/entries`).set(as('planner')).send({ good: 100 });
    expect([saved.status, saved.body.message, saved.body.data.status]).toEqual([200, `${sheeting.number}: entry saved`, 'work_in_progress']);
    expect((await http().post(`${P}/${id}/reverse`).set(as('store')).send({ reason: 'wrong count typed' })).status).toBe(403);
    expect((await http().post(`${P}/${id}/reverse`).set(as('planner')).send({ reason: 'wrong count typed' })).body.data.status).toBe('open');
  });

  // ── F5: Finish, the Production Receipt (ERPNext: the Work Order's Finish, a Manufacture stock entry) ──
  const receipts = () => app.get(ProductionReceiptService);
  /** A job whose steps ran: 100 paper sheets cut in two, 200 printed, `packed` pieces packed */
  const ranJob = async (packed: number) => {
    const j = await runningJob(100);
    const [sheeting, printing, packing] = j.ops;
    await enter(sheeting.id, { good: 100, runningMinutes: 30 });
    await enter(printing.id, { good: 200, runningMinutes: 60 });
    if (packed) await enter(packing.id, { good: packed });
    return j;
  };
  const fgLots = (cardNumber: string) => owner.query(
    `select b.stock_type, b.special_stock, b.quantity::float as quantity, b.value::float as value from stock_balances b join storage_locations l on l.id = b.storage_location_id where l.kind = 'fg' and b.batch = $1 and b.quantity <> 0`, [cardNumber]).then((r) => r.rows);
  const wipQty = (cardId: string) => owner.query(`select coalesce(sum(b.quantity), 0)::float as q from stock_balances b join storage_locations l on l.id = b.storage_location_id where l.kind = 'wip' and b.special_ref = $1`, [cardId]).then((r) => r.rows[0].q as number);

  test('F5: a product is received up to what its last step gave; its pieces go to the finished goods store as quality stock for its order, valued with the material used and the machine time', async () => {
    await owner.query('update machines set cost_per_hour = 600 where id = $1', [t.machine]);
    const { card } = await ranJob(0);
    const form = await inT((ctx) => receipts().finishForm(ctx, card.id));
    const [row] = form.rows;
    expect([row.made, row.received, row.max]).toEqual([0, 0, 0]);
    expect(await refusal(inT((ctx) => receipts().finish(ctx, card.id, { lines: [{ sobId: row.sobId, orderId: row.orderId, quantity: 1 }] })))).toMatch(/at most 0 pieces now: its last step \(3\. packing\) gave 0, 0 received/);
    const packing = (await inT((ctx) => jobs().job(ctx, card.id))).operations[2];
    await enter(packing.id, { good: 300 });
    expect((await inT((ctx) => receipts().finishForm(ctx, card.id))).rows[0]).toMatchObject({ made: 300, max: 300 });
    expect(await refusal(inT((ctx) => receipts().finish(ctx, card.id, { lines: [{ sobId: row.sobId, orderId: row.orderId, quantity: 301 }] })))).toMatch(/at most 300 pieces now/);
    const wipBefore = await wipQty(card.id);
    const prd = await inT((ctx) => receipts().finish(ctx, card.id, { lines: [{ sobId: row.sobId, orderId: row.orderId, quantity: 300 }] }));
    expect(prd.number).toMatch(/^PRD-\d{4}-\d{4}$/);
    expect(prd.lines.map((l) => [l.quantity, l.batch])).toEqual([[300, card.number]]);
    expect(await fgLots(card.number as string)).toEqual([{ stock_type: 'quality', special_stock: 'order', quantity: 300, value: expect.any(Number) }]);
    // Its material: out of the work in process in the share of what was still to make; its value with the time not charged yet
    const share = 300 / form.toMake;
    expect(wipBefore - (await wipQty(card.id))).toBeCloseTo(wipBefore * share, 2);
    expect(prd.cost.material).toBeGreaterThan(0);
    // The press at 600 an hour for its 60 minutes (the cutter has no rate here), carried as ERPNext does: its time for
    // the pieces received out of the pieces its 200 good sheets are worth
    const { rows: [press] } = await owner.query(`select planned_in, allowance from operation_cards where card_id = $1 and operation = 'printing'`, [card.id]);
    const pressPieces = (200 / (Number(press.planned_in) - Number(press.allowance))) * form.toMake;
    expect(prd.cost.operating).toBeCloseTo(600 * Math.min(1, 300 / pressPieces), 2);
    expect(prd.cost.total).toBeCloseTo(prd.cost.material + prd.cost.operating, 4);
    expect((await inT((ctx) => jobs().job(ctx, card.id))).status).toBe('in_process');
    expect((await inT((ctx) => receipts().finishForm(ctx, card.id))).rows[0]).toMatchObject({ received: 300, max: 0 });
  });

  test('F5: a final receipt completes the job and uses all its work in process; the latest receipt is cancelled with a reason, the job in process again; an earlier one only after it', async () => {
    const { card } = await ranJob(300);
    const row = (await inT((ctx) => receipts().finishForm(ctx, card.id))).rows[0];
    const first = await inT((ctx) => receipts().finish(ctx, card.id, { lines: [{ sobId: row.sobId, orderId: row.orderId, quantity: 100 }] }));
    const last = await inT((ctx) => receipts().finish(ctx, card.id, { lines: [{ sobId: row.sobId, orderId: row.orderId, quantity: 200 }], final: true }));
    expect((await inT((ctx) => jobs().job(ctx, card.id))).status).toBe('completed');
    expect(await wipQty(card.id)).toBe(0);
    expect((await fgLots(card.number as string))[0].quantity).toBe(300);
    expect(await refusal(inT((ctx) => receipts().cancel(ctx, first.id, 'counted wrong')))).toMatch(new RegExp(`is not ${card.number}'s latest receipt: cancel ${last.number} first`));
    await inT((ctx) => receipts().cancel(ctx, last.id, 'cartons counted twice'));
    expect((await inT((ctx) => jobs().job(ctx, card.id))).status).toBe('in_process');
    expect((await fgLots(card.number as string))[0].quantity).toBe(100);
    expect(await wipQty(card.id)).toBeGreaterThan(0);
  });

  test('overs (owner 2026-11-26): 5% more than the production quantity may be received unless the factory says otherwise; 0% takes none', async () => {
    const { card } = await ranJob(300);
    // Asked 290: the 300 packed are 10 over
    await owner.query('update job_card_rows set production_qty = 290 where card_id = $1', [card.id]);
    const row = (await inT((ctx) => receipts().finishForm(ctx, card.id))).rows[0];
    expect(await inT(async (ctx) => (await app.get(SettingsService).get<number>(ctx, OVER_PRODUCTION_PCT)).value)).toBe(5);
    // It made more than it was asked: the overs up to 5% are taken
    expect(row.made).toBeGreaterThan(row.productionQty);
    expect(row.max).toBe(Math.min(row.made, Math.floor(row.productionQty * 1.05)) - row.received);
    await inT((ctx) => app.get(SettingsService).set(ctx, OVER_PRODUCTION_PCT, 0));
    try {
      const none = (await inT((ctx) => receipts().finishForm(ctx, card.id))).rows[0];
      expect(none.max).toBe(Math.min(none.made, none.productionQty) - none.received);
      // ERPNext's words when the planned quantity is what stops it
      expect(await refusal(inT((ctx) => receipts().finish(ctx, card.id, { lines: [{ sobId: none.sobId, orderId: none.orderId, quantity: none.productionQty + 1 }] }))))
        .toMatch(new RegExp(`^Manufactured Qty \\(${none.productionQty + 1}\\) cannot be greater than planned quantity \\(${none.productionQty}\\) in Work Order ${card.number}`));
    } finally {
      await inT((ctx) => app.get(SettingsService).set(ctx, OVER_PRODUCTION_PCT, 5));
    }
  });

  test('extra pieces (owner 2026-12-13): what the last step gave beyond the order and its overs goes into finished goods with the order\'s stock on the last receipt (not counted as received), not lost; shown on the receipt; its cancel takes them back; the setting off leaves them out', async () => {
    const { card } = await ranJob(300);
    // Asked 250: with 5% overs 262 are received for the order, the other 38 are extra
    await owner.query('update job_card_rows set production_qty = 250 where card_id = $1', [card.id]);
    const row = (await inT((ctx) => receipts().finishForm(ctx, card.id))).rows[0];
    expect([row.made, row.cap, row.max, row.beyond]).toEqual([300, 262, 262, 38]);
    const prd = await inT((ctx) => receipts().finish(ctx, card.id, { lines: [{ sobId: row.sobId, orderId: row.orderId, quantity: 262 }], final: true }));
    expect(prd.extra).toEqual({ pieces: 38, lines: [expect.objectContaining({ quantity: 38, batch: card.number })] });
    // The 262 and the 38 extra all wait for QC (audit 2026-12-13: the extra went in usable, never inspected), with the
    // order's stock; the extra are not received for it
    const lots = await fgLots(card.number as string);
    expect(lots.every((l) => l.special_stock === 'order')).toBe(true);
    expect(lots.map((l) => [l.stock_type, l.quantity])).toEqual([['quality', 300]]);
    expect((await inT((ctx) => receipts().finishForm(ctx, card.id))).rows[0].received).toBe(262);
    // They carry their share of the job's value, as each received piece
    expect(lots[0].value).toBeGreaterThan(0);
    // The receipt's QC inspects them with its pieces; the receipt says all 300 wait
    const form = await inT((ctx) => app.get(FgQualityService).form(ctx, prd.id));
    expect(form.lines.map((l) => [l.quantity, l.extra])).toEqual([[300, 38]]);
    expect((await inT((ctx) => receipts().get(ctx, prd.id))).awaitingQc).toBe(300);
    // Cancelled: the extra pieces go back out with the rest
    await inT((ctx) => receipts().cancel(ctx, prd.id, 'counted the extra twice'));
    expect(await fgLots(card.number as string)).toEqual([]);
    // The setting off: none are taken in
    await inT((ctx) => app.get(SettingsService).set(ctx, EXTRA_PIECES, 'off'));
    try {
      const off = await inT((ctx) => receipts().finish(ctx, card.id, { lines: [{ sobId: row.sobId, orderId: row.orderId, quantity: 262 }], final: true }));
      expect(off.extra).toBeNull();
      expect((await fgLots(card.number as string)).map((l) => [l.stock_type, l.quantity])).toEqual([['quality', 262]]);
      await inT((ctx) => receipts().cancel(ctx, off.id, 'setting tried'));
    } finally {
      await inT((ctx) => app.get(SettingsService).set(ctx, EXTRA_PIECES, 'stock'));
    }
    // Inspected: the accepted, the extra too, become usable
    const again = await inT((ctx) => receipts().finish(ctx, card.id, { lines: [{ sobId: row.sobId, orderId: row.orderId, quantity: 262 }], final: true }));
    expect(await refusal(inT((ctx) => qc().decide(ctx, again.id, { lines: [{ lineNo: 1, accepted: 262, rejected: 0 }] })))).toMatch(/accepted, rejected, rework and on hold are whole pieces that add up to the 300 received/);
    await inT((ctx) => qc().decide(ctx, again.id, { lines: [{ lineNo: 1, accepted: 300 }] }));
    expect((await fgLots(card.number as string)).map((l) => [l.stock_type, l.quantity])).toEqual([['unrestricted', 300]]);
  });

  test('the Start dialog\'s people (owner 2026-11-26): each with the machines they run, so the card\'s machine\'s operators come first', async () => {
    const j = await runningJob(100);
    const [sheeting] = j.ops;
    const actor = await who('admin');
    const [{ id: cutter }] = (await owner.query(`select id from machines where name = 'Cutter'`)).rows;
    const mine = await inT((ctx) => app.get(FloorPeopleService).create(ctx, actor, { name: 'Ramesh Cutter', workCentreIds: [cutter] }));
    const other = await inT((ctx) => app.get(FloorPeopleService).create(ctx, actor, { name: 'Anil Helper' }));
    const form = await inT((ctx) => opcs().entryForm(ctx, sheeting.id));
    expect(form.people.find((p) => p.id === mine.id)?.machineIds).toEqual([cutter]);
    expect(form.people.find((p) => p.id === other.id)?.machineIds).toEqual([]);
  });

  test('F5: a receipt that completes the job closes its Operation Cards (owner 2026-11-22): refused while one is paused or on a running timer; worked ones completed, untouched ones cancelled; its cancel puts them back', async () => {
    const { card, ops } = await ranJob(300);
    const row = (await inT((ctx) => receipts().finishForm(ctx, card.id))).rows[0];
    const statusOf = async (id: string) => (await owner.query('select status from documents where id = $1', [id])).rows[0].status as string;
    const before = await Promise.all(ops.map((o: { id: string }) => statusOf(o.id)));
    // Paused: refused, saying which and how
    await owner.query(`update documents set status = 'on_hold' where id = $1`, [ops[2].id]);
    expect(await refusal(inT((ctx) => receipts().finish(ctx, card.id, { lines: [{ sobId: row.sobId, orderId: row.orderId, quantity: 300 }], final: true }))))
      .toMatch(new RegExp(`^${card.number} would be completed, but ${ops[2].number} \\(paused\\) is not done: complete it on the Shop Floor first$`));
    await owner.query(`update documents set status = $2 where id = $1`, [ops[2].id, before[2]]);
    const last = await inT((ctx) => receipts().finish(ctx, card.id, { lines: [{ sobId: row.sobId, orderId: row.orderId, quantity: 300 }], final: true }));
    const after = await Promise.all(ops.map((o: { id: string }) => statusOf(o.id)));
    expect(after).toEqual(before.map((b) => (b === 'open' ? 'cancelled' : b === 'work_in_progress' ? 'completed' : b)));
    expect(after.every((x) => ['completed', 'cancelled'].includes(x))).toBe(true);
    await inT((ctx) => receipts().cancel(ctx, last.id, 'cartons counted twice'));
    expect(await Promise.all(ops.map((o: { id: string }) => statusOf(o.id)))).toEqual(before);
  });

  test('F5: over the screens\' API: the finish form, a receipt and its page; the job\'s page counts what was received', async () => {
    const { card } = await ranJob(300);
    const P = '/compat/admin/production-jobs';
    const form = (await http().get(`${P}/${legacyId(card.id)}/finish-form`).set(as('planner'))).body.data;
    expect(form.rows[0]).toMatchObject({ made: 300, max: 300 });
    const sent = await http().post(`${P}/${legacyId(card.id)}/finish`).set(as('planner')).send({ lines: [{ sobId: form.rows[0].sobId, orderId: form.rows[0].orderId, quantity: 250 }] });
    expect([sent.status, sent.body.message]).toEqual([200, `${sent.body.data.number}: 250 pieces received`]);
    const page = (await http().get(`${P}/receipts/${sent.body.data._id}`).set(as('planner'))).body.data;
    expect([page.status, page.lines[0].quantity, page.cost.pieces]).toEqual(['posted', 250, 250]);
    const job = (await http().get(`${P}/${legacyId(card.id)}`).set(as('planner'))).body.data;
    expect([job.received, job.connections.receipts.length]).toEqual([250, 1]);
  });

  // ── F6: the FG Quality Check (ERPNext: Quality Inspection; SAP: the usage decision) ──
  /**
   * The FG check as an inspector makes it (owner 2026-11-26: each check by hand marked, none passes by itself): a
   * decision with no checks given has every check by hand marked pass, as the screen's inspector does
   */
  const markedAll = async (ctx: Parameters<FgQualityService['form']>[0], receiptId: string, input: Record<string, unknown>) => {
    const lines = (input.lines as { lineNo: number; checks?: unknown[] }[] | undefined) ?? [];
    if (input.checks || lines.some((l) => l.checks)) return input;
    const form = await app.get(FgQualityService).form(ctx, receiptId).catch(() => null);
    if (!form) return input;
    const checksOf = (lineNo: number) => (form.lines.find((l) => l.lineNo === lineNo)?.checks ?? []).map((c) => (c.manual ? { ...c, result: 'pass' } : c));
    return { ...input, lines: form.lines.map((fl) => ({ ...(lines.find((l) => l.lineNo === fl.lineNo) ?? { lineNo: fl.lineNo }), checks: checksOf(fl.lineNo) })) };
  };
  const qc = () => {
    const service = app.get(FgQualityService);
    return Object.assign(Object.create(service) as FgQualityService, {
      decide: async (ctx: Parameters<FgQualityService['decide']>[0], receiptId: string, input: Parameters<FgQualityService['decide']>[2]) => service.decide(ctx, receiptId, await markedAll(ctx, receiptId, input as Record<string, unknown>) as never),
    });
  };
  /** A job's 300 pieces received as quality stock: its receipt */
  const received = async () => {
    const j = await ranJob(300);
    const row = (await inT((ctx) => receipts().finishForm(ctx, j.card.id))).rows[0];
    const prd = await inT((ctx) => receipts().finish(ctx, j.card.id, { lines: [{ sobId: row.sobId, orderId: row.orderId, quantity: 300 }], final: true }));
    return { ...j, prd };
  };
  const fgByType = (cardNumber: string) => owner.query(
    `select l.kind, b.stock_type, b.quantity::float as quantity from stock_balances b join storage_locations l on l.id = b.storage_location_id where b.batch = $1 and b.quantity <> 0 and l.kind in ('fg', 'quarantine') order by l.kind, b.stock_type`, [cardNumber]).then((r) => r.rows);
  const quarantine = () => inT((ctx) => app.get(OrgService).createStorageLocation(ctx, { plantId: t.ahd, code: 'QC', name: 'QC area', kind: 'quarantine' }));

  test('F6: the receipt\'s pieces wait as quality stock; the check splits them: accepted usable, rejected to quarantine blocked with a reason; once inspected the receipt is not cancelled', async () => {
    await quarantine();
    const crushed = await inT((ctx) => app.get(ReasonsService).create(ctx, { kind: 'qc_reject', code: 'CRUSHED', label: 'Crushed cartons' } as never));
    const { card, prd } = await received();
    expect(await fgByType(card.number as string)).toEqual([{ kind: 'fg', stock_type: 'quality', quantity: 300 }]);
    // Owner 2026-12-02: FG Quality Checks' To Inspect tab is the receipts list's to_inspect
    const toInspect = async () => (await inT((ctx) => receipts().list(ctx, { plantIds: 'all', statuses: ['to_inspect'] }))).data.map((r) => r.number);
    expect(await toInspect()).toEqual([prd.number]);
    const form = await inT((ctx) => qc().form(ctx, prd.id));
    expect([form.lines.map((l) => l.quantity), form.lines[0].checks.length, form.hint]).toEqual([[300], 7, null]);
    expect(await refusal(inT((ctx) => qc().decide(ctx, prd.id, { lines: [{ lineNo: 1, accepted: 290, rejected: 10 }] })))).toMatch(/10 rejected: choose its QC reject reason/);
    expect(await refusal(inT((ctx) => qc().decide(ctx, prd.id, { lines: [{ lineNo: 1, accepted: 290, rejected: 5 }] })))).toMatch(/add up to the 300 received/);
    const done = await inT((ctx) => qc().decide(ctx, prd.id, { sampleSize: 50, lines: [{ lineNo: 1, accepted: 290, rejected: 10, rejectReasonId: crushed.id }] }));
    expect([done.number, done.totals]).toEqual([expect.stringMatching(/^FQC-\d{4}-\d{4}$/), { quantity: 300, accepted: 290, rejected: 10, rework: 0, onHold: 0 }]);
    expect(await toInspect()).toEqual([]);
    expect(await fgByType(card.number as string)).toEqual([{ kind: 'fg', stock_type: 'unrestricted', quantity: 290 }, { kind: 'quarantine', stock_type: 'blocked', quantity: 10 }]);
    expect(await refusal(inT((ctx) => qc().decide(ctx, prd.id, {})))).toMatch(/is already inspected on FQC-/);
    expect(await refusal(inT((ctx) => receipts().cancel(ctx, prd.id, 'counted twice')))).toMatch(/is inspected on FQC-.*: cancel that first/);
    expect((await inT((ctx) => jobs().job(ctx, card.id))).qc).toMatchObject({ accepted: 290, rejected: 10 });
    // Cancelled: the pieces wait for their QC again; then the receipt may go
    await inT((ctx) => qc().cancel(ctx, done.id, 'wrong lot inspected'));
    expect(await fgByType(card.number as string)).toEqual([{ kind: 'fg', stock_type: 'quality', quantity: 300 }]);
    await inT((ctx) => receipts().cancel(ctx, prd.id, 'counted twice'));
    expect(await fgByType(card.number as string)).toEqual([]);
  });

  test('Final QC with four buckets (owner 2026-12-20, plan.txt step 27): accepted usable, rejected and rework to quarantine (Start rework takes the rework), on hold stays quality stock until Decide hold splits it; the job does not close with pieces on hold', async () => {
    await quarantine();
    const crushed = await inT((ctx) => app.get(ReasonsService).create(ctx, { kind: 'qc_reject', code: 'CRUSHED4', label: 'Crushed cartons' } as never));
    const { card, prd } = await received();
    expect(await refusal(inT((ctx) => qc().decide(ctx, prd.id, { lines: [{ lineNo: 1, accepted: 250, rejected: 10, rework: 20, onHold: 20 }] })))).toMatch(/10 rejected: choose its QC reject reason/);
    expect(await refusal(inT((ctx) => qc().decide(ctx, prd.id, { lines: [{ lineNo: 1, accepted: 250, rejected: 10, rework: 20, onHold: 20, rejectReasonId: crushed.id }] })))).toMatch(/20 on hold: say why/);
    expect(await refusal(inT((ctx) => qc().decide(ctx, prd.id, { lines: [{ lineNo: 1, accepted: 250, rejected: 10, rework: 20, onHold: 10, holdReason: 'shade to be seen', rejectReasonId: crushed.id }] })))).toMatch(/accepted, rejected, rework and on hold are whole pieces that add up to the 300 received/);
    // Over the API: the four buckets
    const made = await http().post(`/compat/admin/fg-quality-checks/receipt/${legacyId(prd.id)}`).set(as('admin'))
      .send(await inT((ctx) => markedAll(ctx, prd.id, { lines: [{ lineNo: 1, accepted: 250, rejected: 10, rework: 20, onHold: 20, holdReason: 'shade to be seen in daylight', rejectReasonId: legacyId(crushed.id) }] }))).expect(200);
    expect(made.body.message).toMatch(/250 accepted, 10 rejected, 20 to rework, 20 on hold$/);
    const checkId = (await owner.query(`select id from fg_quality_checks where receipt_id = $1`, [prd.id])).rows[0].id as string;
    let c = await inT((ctx) => qc().get(ctx, checkId));
    expect([c.totals, c.lines[0].holdReason, c.lines[0].reworkStarted]).toEqual([{ quantity: 300, accepted: 250, rejected: 10, rework: 20, onHold: 20 }, 'shade to be seen in daylight', 0]);
    expect(await fgByType(card.number as string)).toEqual([{ kind: 'fg', stock_type: 'quality', quantity: 20 }, { kind: 'fg', stock_type: 'unrestricted', quantity: 250 }, { kind: 'quarantine', stock_type: 'blocked', quantity: 30 }]);
    expect((await inT((ctx) => jobs().job(ctx, card.id))).qc).toMatchObject({ accepted: 250, rejected: 10, rework: 20, onHold: 20 });
    const held = await inT((ctx) => jobs().closeCheck(ctx, card.id));
    expect(held.blocks.join(' | ')).toMatch(new RegExp(`20 pieces on ${c.number} is on hold at final QC: Decide hold first`));
    // Each block names its documents with links (plan.txt: the close says what stops it and where)
    expect(held.blockLinks.find((b) => b.text.includes('on hold'))?.docs).toEqual([{ id: checkId, number: c.number, docType: 'FQC' }]);
    // Start rework: the rework bucket goes to a rework card (the FG rework)
    await inT((ctx) => app.get(ReworkService).fgRework(ctx, checkId, { lineNo: 1, quantity: 20, operation: 'packing', note: 'flatten and re-glue' }));
    expect((await inT((ctx) => qc().get(ctx, checkId))).lines[0].reworkStarted).toBe(20);
    // Decide hold: the 20 split; refused when it does not add up, or a rejected has no reason
    expect(await refusal(inT((ctx) => qc().decideHold(ctx, checkId, { lines: [{ lineNo: 1, accepted: 15, rejected: 2 }] })))).toMatch(/add up to the 20 on hold/);
    expect(await refusal(inT((ctx) => qc().decideHold(ctx, checkId, { lines: [{ lineNo: 1, accepted: 15, rejected: 5 }] })))).toMatch(/5 rejected: choose its QC reject reason/);
    c = await inT((ctx) => qc().decideHold(ctx, checkId, { lines: [{ lineNo: 1, accepted: 15, rejected: 5, rejectReasonId: crushed.id }], note: 'shade fine in daylight' }));
    expect([c.totals, c.lines[0].held, c.holdNote]).toEqual([{ quantity: 300, accepted: 265, rejected: 15, rework: 20, onHold: 0 }, 20, 'shade fine in daylight']);
    expect(await refusal(inT((ctx) => qc().decideHold(ctx, checkId, { lines: [] })))).toMatch(/has nothing on hold/);
    expect((await inT((ctx) => jobs().closeCheck(ctx, card.id))).blocks.join(' | ')).not.toMatch(/on hold at final QC/);
  });

  test('Production Reconciliation (owner 2026-12-20, plan.txt step 31): material, steps, pieces and job workers balanced on the Work Order, each with its documents', async () => {
    await quarantine();
    const crushed = await inT((ctx) => app.get(ReasonsService).create(ctx, { kind: 'qc_reject', code: 'CRUSHEDR', label: 'Crushed cartons' } as never));
    const { card, prd } = await received();
    let rec = await inT((ctx) => app.get(JobReconciliationService).of(ctx, card.id));
    // Every step completed: what it took is its good and its waste, nothing unexplained
    expect(rec.steps.length).toBeGreaterThan(0);
    expect(rec.steps.every((s) => s.status === 'completed' && s.unexplained === 0 && s.inProcess === 0)).toBe(true);
    expect(rec.steps.every((s) => Math.abs(s.taken - s.good - s.waste) < 0.001)).toBe(true);
    expect([rec.pieces.received, rec.pieces.waitingQc, rec.pieces.accepted]).toEqual([300, 300, 0]);
    expect(rec.open).toContain('300 pieces wait for final QC');
    expect(rec.balanced).toBe(false);
    await inT((ctx) => qc().decide(ctx, prd.id, { lines: [{ lineNo: 1, accepted: 280, rejected: 5, rework: 5, onHold: 10, holdReason: 'shade to be seen', rejectReasonId: crushed.id }] }));
    rec = await inT((ctx) => app.get(JobReconciliationService).of(ctx, card.id));
    expect([rec.pieces.waitingQc, rec.pieces.accepted, rec.pieces.rejected, rec.pieces.rework, rec.pieces.onHold, rec.pieces.inStock, rec.pieces.blocked]).toEqual([10, 280, 5, 5, 10, 280, 10]);
    expect(rec.pieces.checks.map((c: { number: string }) => c.number)).toEqual([expect.stringMatching(/^FQC-/)]);
    expect(rec.open).toEqual(expect.arrayContaining(['10 pieces wait for final QC', '10 pieces on hold at final QC', '10 pieces blocked in quarantine (rework, write off or release them)']));
    // Material: each item issued = used + returned + still at the job
    expect(rec.material.every((m) => Math.abs(m.issued - m.used - m.returned - m.atJob) < 0.001)).toBe(true);
    // Over the API, with the Work Order's read right
    const api = (await http().get(`/compat/admin/production-jobs/${legacyId(card.id)}/reconciliation`).set(as('planner')).expect(200)).body.data;
    expect([api.pieces.accepted, api.steps.length]).toEqual([280, rec.steps.length]);
  });

  // ── QC check lists (ERPNext: Quality Inspection Template; backend/docs/erpnext-gap-review.md Q1, J5) ──
  const lists = () => app.get(QcCheckListService);
  const categoryOfProduct = async () => (await owner.query('select category_id from products where id = $1', [t.product])).rows[0].category_id as string;
  const cartonList = (categoryIds: string[]) => inT((ctx) => lists().create(ctx, {
    name: `Carton final ${categoryIds.length}`, stage: 'final', categoryIds,
    parameters: [{ parameter: 'Board GSM', numeric: true, min: 290, max: 310, unit: 'g/m²' }, { parameter: 'Barcode grade', numeric: false, expected: 'A' }, { parameter: 'No mixed versions', numeric: false }],
  }));

  test('Q1: a check list is checked as it is saved: a name, its parameters (min not above max, none twice), one final list a category, one default', async () => {
    const cat = await categoryOfProduct();
    expect(await refusal(inT((ctx) => lists().create(ctx, { name: '', parameters: [] })))).toBe('Give the check list a name');
    expect(await refusal(inT((ctx) => lists().create(ctx, { name: 'X', parameters: [] })))).toBe('Add at least one thing to check');
    expect(await refusal(inT((ctx) => lists().create(ctx, { name: 'X', parameters: [{ parameter: 'GSM', numeric: true, min: 310, max: 290 }] })))).toBe('Row 1: the min (310) is above the max (290)');
    expect(await refusal(inT((ctx) => lists().create(ctx, { name: 'X', parameters: [{ parameter: 'GSM' }, { parameter: 'gsm' }] })))).toBe('"gsm" is on the list twice');
    expect(await refusal(inT((ctx) => lists().create(ctx, { name: 'X', stage: 'in_process', parameters: [{ parameter: 'GSM' }] })))).toBe('An in-process check list names its operation');
    const made = await cartonList([cat]);
    expect(made.parameters.map((p) => p.spec)).toEqual(['290 to 310 g/m²', 'Is "A"', 'Judged by hand']);
    expect(await refusal(cartonList([cat]))).toMatch(/already called|already covers one of those categories/);
    expect(await refusal(inT((ctx) => lists().create(ctx, { name: 'Another', categoryIds: [cat], parameters: [{ parameter: 'GSM' }] })))).toBe(`${made.name} already covers one of those categories`);
    await inT((ctx) => lists().create(ctx, { name: 'Default final', parameters: [{ parameter: 'Count' }] }));
    expect(await refusal(inT((ctx) => lists().create(ctx, { name: 'Default 2', parameters: [{ parameter: 'Count' }] })))).toBe('Default final already covers every category without a list of its own');
  });

  test('Q1: each product is checked on its category\'s list: numeric readings within min and max, a text as expected; a failed one is rejected or noted; the sample is 1 to the lot', async () => {
    await cartonList([await categoryOfProduct()]);
    const { prd } = await received();
    const form = await inT((ctx) => qc().form(ctx, prd.id));
    expect([form.lines[0].checkList?.name, form.lines[0].checks.map((c) => c.parameter)]).toEqual(['Carton final 1', ['Board GSM', 'Barcode grade', 'No mixed versions']]);
    const good = [{ parameter: 'Board GSM', readings: [298, 302] }, { parameter: 'Barcode grade', value: 'a' }, { parameter: 'No mixed versions', result: 'pass' as const }];
    expect(await refusal(inT((ctx) => qc().decide(ctx, prd.id, { sampleSize: 301, lines: [{ lineNo: 1, checks: good }] })))).toBe('The sample size (301) is more than the 300 pieces received');
    expect(await refusal(inT((ctx) => qc().decide(ctx, prd.id, { lines: [{ lineNo: 1, checks: [{ parameter: 'Board GSM', readings: [298] }, { parameter: 'Barcode grade', value: 'A' }] }] })))).toMatch(/No mixed versions: pass, fail or not applicable/);
    // GSM 315 fails: nothing rejected needs a note
    const bad = [{ ...good[0], readings: [298, 315] }, good[1], good[2]];
    expect(await refusal(inT((ctx) => qc().decide(ctx, prd.id, { lines: [{ lineNo: 1, checks: bad }] })))).toMatch(/Board GSM failed, and nothing is rejected: say why it is accepted/);
    const done = await inT((ctx) => qc().decide(ctx, prd.id, { sampleSize: 20, lines: [{ lineNo: 1, checks: bad }], note: 'one sheet light, within the client\'s tolerance' }));
    expect([done.sampleSize, done.lines[0].checkListName, done.lines[0].checks.map((c) => [c.parameter, c.result])]).toEqual([20, 'Carton final 1', [['Board GSM', 'fail'], ['Barcode grade', 'pass'], ['No mixed versions', 'pass']]]);
    expect(done.lines[0].checks[0]).toMatchObject({ readings: [298, 315], spec: '290 to 310 g/m²' });
  });

  test('Q1: a parameter of some steps only (Glue bond: pasting) is asked only of a job that has one of them; the others are named as not applicable', async () => {
    const cat = await categoryOfProduct();
    expect(await refusal(inT((ctx) => lists().create(ctx, { name: 'Bad', stage: 'final', categoryIds: [cat], parameters: [{ parameter: 'Glue bond', numeric: false, whenOperations: ['glueing'] }] })))).toBe('Row 1: "glueing" is not an operation');
    await inT((ctx) => lists().create(ctx, {
      name: 'Carton by its steps', stage: 'final', categoryIds: [cat],
      parameters: [{ parameter: 'Print against the OK sheet', numeric: false }, { parameter: 'Glue bond', numeric: false, expected: 'Fibre tear', whenOperations: ['pasting'] }, { parameter: 'Count per shipper', numeric: false, whenOperations: ['packing', 'die_cut'] }],
    }));
    const { prd } = await received();
    const form = await inT((ctx) => qc().form(ctx, prd.id));
    expect([form.lines[0].checks.map((c) => c.parameter), form.lines[0].notApplicable]).toEqual([['Print against the OK sheet', 'Count per shipper'], ['Glue bond']]);
    const done = await inT((ctx) => qc().decide(ctx, prd.id, { lines: [{ lineNo: 1, checks: [{ parameter: 'Print against the OK sheet', result: 'pass' }, { parameter: 'Count per shipper', result: 'pass' }] }] }));
    expect(done.status).toBe('decided');
  });

  test('the in-process check between steps (owner 2026-11-21; ERPNext: Quality Inspection Required, Stop): printing ticked, what it gave waits for its check; rejected it waits again; accepted it goes on; Warn lets the next step go on with a warning', async () => {
    const pqc = () => app.get(ProcessQualityService);
    // The whole card's way (the setting; QC by quantity is its own test below)
    await inT((ctx) => app.get(SettingsService).set(ctx, CHECK_BY, 'whole'));
    await inT((ctx) => lists().create(ctx, { name: 'OK sheet', stage: 'in_process', operation: 'printing', parameters: [{ parameter: 'Density cyan', numeric: true, min: 1.35, max: 1.55 }] }));
    await inT((ctx) => app.get(OperationTypesService).setNeeds(ctx, 'printing', { inProcessCheck: true }));
    const j = await runningJob(100);
    const [sheeting, printing, packing] = j.ops;
    await enter(sheeting.id, { good: 100 });
    const lane = () => inT((ctx) => opcs().lane(ctx, j.card.id));
    // Nothing printed yet: nothing to check
    expect((await lane()).map((s) => [s.state, s.check])).toEqual([['waiting', 'none'], ['ready', 'none'], ['waiting', 'none']]);
    await enter(printing.id, { good: 60 });
    // Printed: it waits for its check, and packing waits for it
    let now = await lane();
    expect(now.map((s) => [s.operation, s.state, s.reason])).toEqual([
      ['sheeting', 'waiting', 'Waits for more paper to be issued to give more'], ['printing', 'qc', 'Waiting for its quality check'], ['packing', 'waiting', 'Quality Inspection of Printing (front) is not submitted'],
    ]);
    expect((await inT((ctx) => opcs().get(ctx, printing.id))).check).toMatchObject({ required: true, state: 'pending', holds: true });
    expect((await inT((ctx) => opcs().get(ctx, packing.id))).totals.available).toBe(0);
    expect(await refusal(enter(packing.id, { good: 10 }))).toBe(`${packing.number} (Packing) can't start yet: Quality Inspection of Printing is not submitted`);
    expect(await refusal(inT((ctx) => opcs().assertCanStart(ctx, { ...packing, id: packing.id, number: packing.number as string, cardId: j.card.id, kind: 'step', status: 'open', operation: 'packing', companyId: t.companyId, plantId: t.ahd })))).toMatch(/can't start yet: Quality Inspection of Printing is not submitted/);
    const waiting = async () => (await inT((ctx) => jobs().list(ctx, { plantIds: 'all', statuses: ['in_process'], waitingQc: true }))).data.map((r) => r.id);
    expect(await waiting()).toContain(j.card.id);
    expect((await inT((ctx) => jobs().list(ctx, { plantIds: 'all', statuses: ['in_process'] }))).data.find((r) => r.id === j.card.id)?.nowAt).toBe('Printing (front): waiting for QC');
    // Rejected: still held, saying so
    await inT((ctx) => pqc().decide(ctx, printing.id, { checks: [{ parameter: 'Density cyan', readings: [1.62] }], note: 'cyan heavy' }));
    now = await lane();
    expect([now[1].state, now[2].reason]).toEqual(['qc_rejected', 'Quality Inspection of Printing (front) is rejected']);
    // Warn (the setting): packing goes on, warned
    await inT((ctx) => app.get(SettingsService).set(ctx, CHECK_REJECTED, 'warn'));
    now = await lane();
    expect([now[2].state, now[2].reason]).toEqual(['ready', 'Warning: Quality Inspection of Printing (front) is rejected']);
    await inT((ctx) => app.get(SettingsService).set(ctx, CHECK_REJECTED, 'stop'));
    // A new check accepted: what it gave goes on, and what it gives later too
    const accepted = await inT((ctx) => pqc().decide(ctx, printing.id, { checks: [{ parameter: 'Density cyan', readings: [1.45] }] }));
    now = await lane();
    expect(now.map((s) => [s.state, s.check])).toEqual([['waiting', 'none'], ['started', 'accepted'], ['ready', 'none']]);
    expect((await inT((ctx) => opcs().get(ctx, packing.id))).totals.available).toBeGreaterThan(0);
    expect(await waiting()).not.toContain(j.card.id);
    await enter(printing.id, { good: 30 });
    expect((await lane())[1].state).toBe('started');
    // Once packing took what the check let go on, the check is not cancelled (owner 2026-11-22)
    await enter(packing.id, { good: 10 });
    expect(await refusal(inT((ctx) => pqc().cancel(ctx, accepted.id, 'readings were wrong')))).toBe(`${accepted.number} can't be cancelled: ${packing.number} already took what ${printing.number} gave after it`);
    await inT((ctx) => app.get(OperationTypesService).setNeeds(ctx, 'printing', { inProcessCheck: false }));
    await inT((ctx) => app.get(SettingsService).set(ctx, CHECK_BY, 'quantity'));
  });

  test('a process that waits for the step before to finish (owner 2026-12-13, the workflow PDF\'s sequential route): it takes nothing until that step\'s final entry; off, steps overlap', async () => {
    await inT((ctx) => app.get(OperationTypesService).setNeeds(ctx, 'printing', { waitsForPrevious: true }));
    const j = await runningJob(100);
    const [sheeting, printing] = j.ops;
    await enter(sheeting.id, { good: 50 });
    expect((await inT((ctx) => opcs().get(ctx, printing.id))).totals.available).toBe(0);
    expect((await inT((ctx) => opcs().lane(ctx, j.card.id)))[1].reason).toBe('Waits for Sheeting to finish');
    expect(await refusal(enter(printing.id, { good: 10 }))).toBe(`${printing.number} (Printing) can't start yet: it waits for Sheeting to finish (the Process Master: waits for the step before)`);
    await enter(sheeting.id, { good: 50, final: true });
    expect((await inT((ctx) => opcs().get(ctx, printing.id))).totals.available).toBeGreaterThan(0);
    // Off (the default): printing starts on what sheeting gave so far
    await inT((ctx) => app.get(OperationTypesService).setNeeds(ctx, 'printing', { waitsForPrevious: false }));
    const k = await runningJob(100);
    await enter(k.ops[0].id, { good: 50 });
    expect((await inT((ctx) => opcs().get(ctx, k.ops[1].id))).totals.available).toBeGreaterThan(0);
  });

  test('correct a posted entry (owner 2026-12-13, the workflow PDF\'s acceptance test): the latest entry is reversed and the corrected one saved in one go, linked both ways with who, when and why', async () => {
    const j = await runningJob(100);
    const [sheeting] = j.ops;
    await enter(sheeting.id, { good: 40 });
    expect(await refusal(inT((ctx) => opcs().correctLast(ctx, sheeting.id, { reason: 'no', entry: { good: 45 } as never })))).toMatch(/^Say why the entry is reversed/);
    const done = await inT((ctx) => opcs().correctLast(ctx, sheeting.id, { reason: 'typed 40, the count was 45', entry: { good: 45 } as never }));
    const [first, second] = [...done.rows].sort((a, b) => a.rowNo - b.rowNo);
    expect([first.good, first.reversed?.reason, first.reversed?.by, first.correctedByRowNo]).toEqual([40, 'typed 40, the count was 45', expect.any(String), second.rowNo]);
    expect([second.good, second.reversed, second.correctsRowNo, done.totals.good]).toEqual([45, null, first.rowNo, 45]);
    // A corrected entry that can't be saved leaves the first one as it was
    expect(await refusal(inT((ctx) => opcs().correctLast(ctx, sheeting.id, { reason: 'the count was 500', entry: { good: 500 } as never })))).toBeTruthy();
    expect((await inT((ctx) => opcs().get(ctx, sheeting.id))).totals.good).toBe(45);
    // Over the screens' API
    const res = await http().post(`/compat/admin/operation-cards/${legacyId(sheeting.id)}/correct`).set(as('planner')).send({ reason: 'the count was 44', good: 44 });
    expect([res.status, res.body.message, res.body.data.totals.good]).toEqual([200, `${sheeting.number}: its latest entry is corrected`, 44]);
  });

  test('Ask more material works out how much (owner 2026-12-13, the workflow PDF\'s machine fault): good still to make + setup − what is still on the floor; then free stock and what is uncovered', async () => {
    const j = await runningJob(100);
    const [sheeting, printing] = j.ops;
    await enter(sheeting.id, { good: 30, waste: [{ phase: 'running', quantity: 20 }] });
    const card = await inT((ctx) => opcs().get(ctx, sheeting.id));
    const form = await inT((ctx) => opcs().askMaterialForm(ctx, sheeting.id, { itemId: t.paper, setup: 5 }));
    const target = card.plannedIn - Number((card as { allowance?: number }).allowance ?? 0);
    expect([form.target, form.good, form.stillGood, form.setup, form.onFloor]).toEqual([target, 30, target - 30, 5, card.totals.available]);
    expect(form.suggested).toBe(Math.ceil(Math.max(0, target - 30 + 5 - card.totals.available)));
    expect(form.uncovered).toBe(Math.max(0, (form.suggested as number) - form.free));
    expect(form.words).toMatch(/good still to make .* \+ 5 setup − .* still on the floor = [\d,]+ Sheets more$/);
    // A later step: the free stock only, how much is typed
    expect((await inT((ctx) => opcs().askMaterialForm(ctx, printing.id, { itemId: t.paper }))).suggested).toBeNull();
  });

  test('QC by quantity (owner 2026-12-13): a check accepts and rejects a count of what the step made; only the accepted go on; the rejected wait for a Rejection Note (rework: a corrective card inspected again; scrap; waste); the job does not close while any waits', async () => {
    const pqc = () => app.get(ProcessQualityService);
    const notes = () => app.get(RejectionNoteService);
    await inT((ctx) => lists().create(ctx, { name: 'OK sheet', stage: 'in_process', operation: 'printing', parameters: [{ parameter: 'Density cyan', numeric: true, min: 1.35, max: 1.55 }] }));
    await inT((ctx) => app.get(OperationTypesService).setNeeds(ctx, 'printing', { inProcessCheck: true }));
    const j = await runningJob(100);
    const [sheeting, printing, packing] = j.ops;
    await enter(sheeting.id, { good: 100 });
    await enter(printing.id, { good: 60 });
    const lane = () => inT((ctx) => opcs().lane(ctx, j.card.id));
    const card = (id: string) => inT((ctx) => opcs().get(ctx, id));
    const pass = [{ parameter: 'Density cyan', readings: [1.45] }];
    // Made, not inspected: nothing goes on yet, said with the count
    let now = await lane();
    expect([now[1].state, now[1].reason, now[2].reason]).toEqual(['qc', expect.stringMatching(/^60 \S+ waiting for its quality check$/), 'Quality Inspection of Printing (front) is not submitted']);
    expect((await card(packing.id)).totals.available).toBe(0);
    const form = await inT((ctx) => pqc().form(ctx, printing.id));
    expect([form.byQuantity, form.made, form.toInspect]).toEqual([true, 60, 60]);
    // 50 accepted, 6 rejected, 4 left for later: the 50 go on
    const first = await inT((ctx) => pqc().decide(ctx, printing.id, { checks: pass, accepted: 50, rejected: 6 }));
    expect([first.result, first.accepted, first.rejected]).toEqual(['accepted', 50, 6]);
    let p = await card(printing.id);
    expect([p.totals.given, p.check.toInspect, p.check.rejectedWaiting]).toEqual([50, 4, 6]);
    expect((await card(packing.id)).totals.available).toBeGreaterThan(0);
    now = await lane();
    expect([now[1].state, now[1].reason, now[2].state]).toEqual(['qc', expect.stringMatching(/^4 \S+ waiting for its quality check$/), 'ready']);
    // Never more than is still to inspect
    expect(await refusal(inT((ctx) => pqc().decide(ctx, printing.id, { checks: pass, accepted: 10 })))).toMatch(/^Accepted and rejected make 10 \S+: more than the 4 \S+ still to inspect \(60 made, 56 inspected before\)$/);
    // A failed reading with nothing rejected says why it is accepted
    expect(await refusal(inT((ctx) => pqc().decide(ctx, printing.id, { checks: [{ parameter: 'Density cyan', readings: [1.62] }], accepted: 4, rejected: 0 })))).toBe('Density cyan failed, and nothing is rejected: say why it is accepted');
    // An entry is not reversed below what was inspected
    expect(await refusal(inT((ctx) => opcs().reverseLast(ctx, printing.id, 'counted the sheets twice')))).toMatch(/can't be reversed: 56 \S+ of it were inspected, more than would be left/);
    // The last 4 accepted: all inspected, the 6 rejected wait for a note; the job can't close
    await inT((ctx) => pqc().decide(ctx, printing.id, { checks: pass }));
    p = await card(printing.id);
    expect([p.totals.given, p.check.state, p.check.toInspect, p.check.rejectedWaiting]).toEqual([54, 'rejected', 0, 6]);
    now = await lane();
    expect([now[1].state, now[1].reason]).toEqual(['qc_rejected', expect.stringMatching(/^6 \S+ rejected at QC wait for a Rejection Note's decision$/)]);
    expect((await inT((ctx) => jobs().closeCheck(ctx, j.card.id))).blocks).toContain(`What the in-process check rejected or put in rework on ${printing.number} waits: Start rework, or a Rejection Note's decision (scrap or waste)`);
    expect((await inT((ctx) => notes().waiting(ctx, [t.ahd]))).map((w) => [w.checkNumber, w.rejected])).toEqual([[first.number, 6]]);
    // Create Rejection Note (once), decide 2 rework, 3 scrap, 1 waste; the check is not cancelled under it
    const note = await inT((ctx) => notes().createForCheck(ctx, first.id));
    expect([note.status, note.rejected, note.rework, note.checkNumber, note.qcReason]).toEqual(['draft', 6, 6, first.number, null]);
    expect(await refusal(inT((ctx) => notes().createForCheck(ctx, first.id)))).toMatch(new RegExp(`are on ${note.number} already`));
    expect(await refusal(inT((ctx) => pqc().cancel(ctx, first.id, 'read on the wrong sheet')))).toBe(`${first.number} can't be cancelled: its rejected pieces are on ${note.number}. Cancel that first`);
    const smudge = await inT((ctx) => app.get(ReasonsService).create(ctx, { kind: 'waste', code: 'SMUDGE', label: 'Smudged' } as never));
    await inT((ctx) => notes().update(ctx, note.id, { rework: 2, scrap: 3, waste: 1, reasonId: smudge.id }));
    const yardBefore = await inT((ctx) => app.get(ScrapService).estimate(ctx, j.card.id));
    const done = await inT((ctx) => notes().submit(ctx, note.id));
    // Its scrap goes into the scrap yard with the job's other waste (its waste, thrown away, does not); the Work Order's
    // grid shows the 4 lost at the check as the step's loss, not as completed (owner 2026-12-13)
    const yardAfter = await inT((ctx) => app.get(ScrapService).estimate(ctx, j.card.id));
    expect([yardBefore.weighable, yardAfter.totalKg > yardBefore.totalKg]).toEqual([true, true]);
    const grid = (await inT((ctx) => jobs().job(ctx, j.card.id))).operationRows.find((r: { id: string }) => r.id === printing.id) as { completedQty: number; processLossQty: number };
    expect([grid.completedQty, grid.processLossQty]).toEqual([56, 4]);
    expect([done.status, done.correctiveNumber, done.correctiveStatus]).toEqual(['submitted', expect.stringMatching(/^OPC-/), 'open']);
    p = await card(printing.id);
    expect([p.totals.given, p.check.state, p.check.rejectedWaiting]).toEqual([54, 'accepted', 0]);
    expect((await inT((ctx) => jobs().closeCheck(ctx, j.card.id))).blocks.join(' | ')).not.toMatch(/in-process|Rejection Note/);
    // The rework made on its corrective card is inspected again before it goes on
    await enter(done.correctiveId as string, { good: 2 });
    p = await card(printing.id);
    expect([p.totals.given, p.check.made, p.check.toInspect, p.check.state]).toEqual([54, 62, 2, 'pending']);
    expect(await refusal(inT((ctx) => notes().cancel(ctx, note.id, 'decided too fast')))).toBe(`Its rework is entered on ${done.correctiveNumber}: reverse those entries first`);
    await inT((ctx) => pqc().decide(ctx, printing.id, { checks: pass }));
    expect((await card(printing.id)).totals.given).toBe(56);
    expect(await refusal(inT((ctx) => opcs().reverseLast(ctx, done.correctiveId as string, 'counted the sheets twice')))).toMatch(new RegExp(`of its step were inspected, with what it reworked for ${note.number}, more than would be left`));
    await inT((ctx) => app.get(OperationTypesService).setNeeds(ctx, 'printing', { inProcessCheck: false }));
  });

  test('a job completed with rejected pieces still undecided (plan.txt walk 2026-12-20): its Rejection Note still scraps or wastes them, so its close is not stuck; rework is refused once it is completed', async () => {
    const pqc = () => app.get(ProcessQualityService);
    const notes = () => app.get(RejectionNoteService);
    await inT((ctx) => lists().create(ctx, { name: 'OK sheet done', stage: 'in_process', operation: 'printing', parameters: [{ parameter: 'Density cyan', numeric: true, min: 1.35, max: 1.55 }] }));
    await inT((ctx) => app.get(OperationTypesService).setNeeds(ctx, 'printing', { inProcessCheck: true }));
    const j = await runningJob(100);
    const [sheeting, printing] = j.ops;
    await enter(sheeting.id, { good: 100 });
    await enter(printing.id, { good: 60 });
    const check = await inT((ctx) => pqc().decide(ctx, printing.id, { checks: [{ parameter: 'Density cyan', readings: [1.45] }], accepted: 54, rejected: 6 }));
    const note = await inT((ctx) => notes().createForCheck(ctx, check.id));
    // The job completed meanwhile (its last receipt) with the 6 still undecided: the close waits for the note
    await owner.query(`update documents set status = 'completed' where id = $1`, [j.card.id]);
    expect((await inT((ctx) => jobs().closeCheck(ctx, j.card.id))).blocks).toContain(`What the in-process check rejected or put in rework on ${printing.number} waits: Start rework, or a Rejection Note's decision (scrap or waste)`);
    const smudge = await inT((ctx) => app.get(ReasonsService).create(ctx, { kind: 'waste', code: 'SMUDGE_DONE', label: 'Smudged at the end' } as never));
    await inT((ctx) => notes().update(ctx, note.id, { rework: 6, scrap: 0, waste: 0 }));
    expect(await refusal(inT((ctx) => notes().submit(ctx, note.id)))).toBe(`${j.card.number} is completed: its rejected pieces are only scrapped or wasted now (rework is decided while it is in process)`);
    await inT((ctx) => notes().update(ctx, note.id, { rework: 0, scrap: 5, waste: 1, reasonId: smudge.id }));
    expect((await inT((ctx) => notes().submit(ctx, note.id))).status).toBe('submitted');
    expect((await inT((ctx) => jobs().closeCheck(ctx, j.card.id))).blocks.join(' | ')).not.toMatch(/in-process|Rejection Note/);
    await inT((ctx) => app.get(OperationTypesService).setNeeds(ctx, 'printing', { inProcessCheck: false }));
  });

  test('Quality Hold (owner 2026-12-14, the flowchart: Quantity Based QC → Hold → Quality Hold → back to QC): a check puts a count on hold with a reason; held pieces neither go on (not under Warn) nor wait for a note; Decide hold accepts and rejects all of them on a later check; the job does not close while any is held', async () => {
    const pqc = () => app.get(ProcessQualityService);
    await inT((ctx) => lists().create(ctx, { name: 'OK sheet hold', stage: 'in_process', operation: 'printing', parameters: [{ parameter: 'Density cyan', numeric: true, min: 1.35, max: 1.55 }] }));
    await inT((ctx) => app.get(OperationTypesService).setNeeds(ctx, 'printing', { inProcessCheck: true }));
    const j = await runningJob(100);
    const [sheeting, printing, packing] = j.ops;
    await enter(sheeting.id, { good: 100 });
    await enter(printing.id, { good: 60 });
    const card = (id: string) => inT((ctx) => opcs().get(ctx, id));
    const pass = [{ parameter: 'Density cyan', readings: [1.45] }];
    // A hold says why
    expect(await refusal(inT((ctx) => pqc().decide(ctx, printing.id, { checks: pass, accepted: 40, onHold: 15 })))).toMatch(/^Say why 15 \S+ are on hold \(at least 5 characters\)$/);
    const held = await inT((ctx) => pqc().decide(ctx, printing.id, { checks: pass, accepted: 40, onHold: 15, holdReason: 'shade off, waiting for the OK sheet' }));
    expect([held.accepted, held.rejected, held.onHold, held.holdReason, held.holdDecidedOn]).toEqual([40, 0, 15, 'shade off, waiting for the OK sheet', null]);
    let p = await card(printing.id);
    expect([p.totals.given, p.check.toInspect, p.check.onHold, p.check.rejectedWaiting]).toEqual([40, 5, 15, 0]);
    // Never more than is still to inspect, the hold counted out
    expect(await refusal(inT((ctx) => pqc().decide(ctx, printing.id, { checks: pass, accepted: 10 })))).toMatch(/^Accepted and rejected make 10 \S+: more than the 5 \S+ still to inspect \(60 made, 40 inspected before, 15 on hold\)$/);
    // The last 5 accepted: only the held wait, said as such; under Warn too they go nowhere
    await inT((ctx) => pqc().decide(ctx, printing.id, { checks: pass }));
    p = await card(printing.id);
    expect([p.totals.given, p.check.state, p.check.toInspect, p.check.onHold]).toEqual([45, 'on_hold', 0, 15]);
    expect((await inT((ctx) => opcs().lane(ctx, j.card.id)))[1]).toMatchObject({ state: 'qc', reason: expect.stringMatching(/^15 \S+ on quality hold: decide the hold$/) });
    await inT((ctx) => app.get(SettingsService).set(ctx, 'manufacturing.in_process_check_missing', 'warn'));
    expect((await card(printing.id)).totals.given).toBe(45);
    await inT((ctx) => app.get(SettingsService).set(ctx, 'manufacturing.in_process_check_missing', 'stop'));
    expect((await inT((ctx) => jobs().closeCheck(ctx, j.card.id))).blocks).toContain(`Part of what ${printing.number} made is on quality hold: decide the hold first (accept or reject the held pieces)`);
    // Decide hold: all 15 at once, with what the second look found
    expect(await refusal(inT((ctx) => pqc().decideHold(ctx, held.id, { accepted: 10, rejected: 0, note: 'client approved the shade' })))).toMatch(/^Accepted and rejected make 10 \S+: the hold is 15 \S+, all of it decided at once$/);
    expect(await refusal(inT((ctx) => pqc().decideHold(ctx, held.id, { accepted: 15, note: 'ok' })))).toBe('Say what the second look found (at least 5 characters)');
    // Over the screens' API (the in-process check's right)
    const D = `/compat/admin/process-quality-checks/${legacyId(held.id)}/decide-hold`;
    expect((await http().post(D).set(as('store')).send({ accepted: 12, rejected: 3, note: 'client approved the shade' })).status).toBe(403);
    const res = (await http().post(D).set(as('planner')).send({ accepted: 12, rejected: 3, note: 'client approved the shade; 3 sheets smudged' }).expect(201)).body;
    expect([res.message, res.data.accepted, res.data.rejected, res.data.decidesHoldOf.number]).toEqual([`${held.number} hold decided on ${res.data.number}: 12 accepted, 3 rejected`, 12, 3, held.number]);
    expect((await inT((ctx) => pqc().get(ctx, held.id))).holdDecidedOn?.number).toBe(res.data.number);
    p = await card(printing.id);
    expect([p.totals.given, p.check.state, p.check.onHold, p.check.rejectedWaiting]).toEqual([57, 'rejected', 0, 3]);
    expect((await card(packing.id)).totals.available).toBeGreaterThan(0);
    // Decided once; the held check is not cancelled under its decision; its 3 rejected go to a Rejection Note as any check's
    expect(await refusal(inT((ctx) => pqc().decideHold(ctx, held.id, { accepted: 15, note: 'once more please' })))).toBe(`${held.number}'s hold is decided on ${res.data.number} already`);
    expect(await refusal(inT((ctx) => pqc().cancel(ctx, held.id, 'read on the wrong sheet')))).toBe(`${held.number} can't be cancelled: its hold is decided on ${res.data.number}. Cancel that first`);
    const decider = (await owner.query('select id from process_quality_checks where hold_of = $1', [held.id])).rows[0].id as string;
    const note = await inT((ctx) => app.get(RejectionNoteService).createForCheck(ctx, decider));
    expect([note.rejected, note.checkNumber]).toEqual([3, res.data.number]);
    expect((await inT((ctx) => jobs().closeCheck(ctx, j.card.id))).blocks.join(' | ')).not.toMatch(/quality hold/);
    await inT((ctx) => app.get(OperationTypesService).setNeeds(ctx, 'printing', { inProcessCheck: false }));
  });

  test('QC by counts only (owner 2026-12-14: "only how many pass and how many fail", the setting, on unless said): no check list, readings or sample; the tick alone asks for the in-process check; FG QC is pass, fail and why failed', async () => {
    await inT((ctx) => app.get(SettingsService).set(ctx, QC_COUNTS_ONLY, true));
    const pqc = () => app.get(ProcessQualityService);
    // No check list set up: the Process Master tick is enough
    await inT((ctx) => app.get(OperationTypesService).setNeeds(ctx, 'printing', { inProcessCheck: true }));
    const j = await runningJob(100);
    const [sheeting, printing] = j.ops;
    await enter(sheeting.id, { good: 100 });
    await enter(printing.id, { good: 60 });
    const card = (id: string) => inT((ctx) => opcs().get(ctx, id));
    let p = await card(printing.id);
    expect([p.check.required, p.totals.given, p.check.toInspect]).toEqual([true, 0, 60]);
    const form = await inT((ctx) => pqc().form(ctx, printing.id));
    expect([form.countsOnly, form.checkList, form.checks, form.hint, form.byQuantity]).toEqual([true, null, [], null, true]);
    // Over the screens' API: pass and fail counted, nothing else asked
    const res = (await http().post(`/compat/admin/process-quality-checks/opc/${legacyId(printing.id)}`).set(as('planner')).send({ accepted: 50, rejected: 10, sampleSize: null, checks: [] }).expect(201)).body;
    expect([res.data.result, res.data.accepted, res.data.rejected, res.data.checks]).toEqual(['accepted', 50, 10, []]);
    p = await card(printing.id);
    expect([p.totals.given, p.check.toInspect, p.check.rejectedWaiting]).toEqual([50, 0, 10]);
    // All of it failed: rejected
    await enter(printing.id, { good: 20 });
    expect((await inT((ctx) => pqc().decide(ctx, printing.id, { accepted: 0, rejected: 20 }))).result).toBe('rejected');
    await inT((ctx) => app.get(OperationTypesService).setNeeds(ctx, 'printing', { inProcessCheck: false }));

    // FG: pass and fail of what was received, why failed; no readings, every piece counted (no sample asked)
    await quarantine();
    const crushed = await inT((ctx) => app.get(ReasonsService).create(ctx, { kind: 'qc_reject', code: 'CRUSHED', label: 'Crushed cartons' } as never));
    const { prd } = await received();
    const fg = await inT((ctx) => qc().form(ctx, prd.id));
    expect([fg.countsOnly, fg.lines.map((l) => l.checks.length), fg.hint]).toEqual([true, [0], null]);
    expect((await http().get(`/compat/admin/fg-quality-checks/form/${legacyId(prd.id)}`).set(as('planner')).expect(200)).body.data.countsOnly).toBe(true);
    expect(await refusal(inT((ctx) => qc().decide(ctx, prd.id, { lines: [{ lineNo: 1, accepted: 290, rejected: 10 }] })))).toMatch(/10 rejected: choose its QC reject reason/);
    const done = await inT((ctx) => qc().decide(ctx, prd.id, { lines: [{ lineNo: 1, accepted: 290, rejected: 10, rejectReasonId: crushed.id }] }));
    expect([done.totals, done.sampleSize, done.checks]).toEqual([{ quantity: 300, accepted: 290, rejected: 10, rework: 0, onHold: 0 }, 300, []]);
  });

  test('the final flow (owner 2026-12-14, compulsory): the Process Master links the QC template; Complete raises an IPQC Request; QC marks each parameter Pass or Defect and splits the batch into accepted, rejected, rework and on hold; only accepted goes on, on a WIP Transfer the next step receives', async () => {
    await inT((ctx) => app.get(SettingsService).set(ctx, QC_COUNTS_ONLY, true));
    await inT((ctx) => app.get(SettingsService).set(ctx, PROCESS_FLOW, true));
    const pqc = () => app.get(ProcessQualityService);
    const wtr = () => app.get(WipTransferService);
    const types = () => app.get(OperationTypesService);
    // The QC template, made for printing, linked on the Process Master (one of another process is refused)
    const tpl = await inT((ctx) => lists().create(ctx, { name: 'Printing IPQC', stage: 'in_process', operation: 'printing', parameters: [{ parameter: 'Registration', numeric: false }, { parameter: 'Colour match', numeric: false }] }));
    const other = await inT((ctx) => lists().create(ctx, { name: 'Packing check', stage: 'in_process', operation: 'packing', parameters: [{ parameter: 'Count', numeric: false }] }));
    expect(await refusal(inT((ctx) => types().setNeeds(ctx, 'printing', { qcTemplateId: other.id })))).toMatch(/^Packing check is not a QC template of Printing/);
    await inT((ctx) => types().setNeeds(ctx, 'printing', { inProcessCheck: true, qcTemplateId: tpl.id }));
    const printingDef = (await inT((ctx) => types().catalogue(ctx))).def('printing');
    expect([printingDef.qcTemplateId, printingDef.reworkAllowed, printingDef.execution, printingDef.partialTransfer]).toEqual([tpl.id, true, 'ask', true]);
    // Over the Process Master's API: the template shown, its choices the active in-process lists
    const pm = (await http().get('/compat/admin/process-master/printing').set(as('admin')).expect(200)).body.data;
    expect([pm.qcTemplate.name, pm.reworkAllowed]).toEqual(['Printing IPQC', true]);

    const j = await runningJob(100);
    const [sheeting, printing, packing] = j.ops;
    const card = (id: string) => inT((ctx) => opcs().get(ctx, id));
    const statuses = async () => (await inT((ctx) => opcs().lane(ctx, j.card.id))).map((r) => [r.statuses.production, r.statuses.qc, r.statuses.transfer]);
    // Sheeting (no QC) completes 100: printing has nothing until it is transferred and received
    await enter(sheeting.id, { good: 100 });
    expect((await card(printing.id)).totals.available).toBe(0);
    const sf = await inT((ctx) => wtr().form(ctx, sheeting.id));
    expect([sf.why, sf.to.map((t) => t.id), sf.available > 0]).toEqual([null, [printing.id], true]);
    const t1 = await inT((ctx) => wtr().transfer(ctx, sheeting.id, {}));
    expect([t1.number, t1.status, t1.quantity, t1.from?.id, t1.to?.id]).toEqual([expect.stringMatching(/^WTR-\d{4}-\d{4}$/), 'in_transit', sf.available, sheeting.id, printing.id]);
    expect((await card(printing.id)).totals.available).toBe(0);
    expect((await inT((ctx) => wtr().form(ctx, sheeting.id))).why).toBe('All its accepted output is sent already');
    expect((await statuses())[0]).toEqual(['In Progress', 'Not Required', 'In Transit']);
    await inT((ctx) => wtr().receive(ctx, t1.id));
    expect((await card(printing.id)).totals.available).toBeGreaterThan(0);
    expect(await statuses()).toEqual([['In Progress', 'Not Required', 'Received'], ['Ready', null, 'Not Available'], ['Waiting for Input', 'Not Required', null]]);
    expect(await refusal(inT((ctx) => wtr().receive(ctx, t1.id)))).toMatch(/is Received: only one in transit is received$/);

    // Printing's Complete raises IPQC Request for its 60; nothing goes on yet; QC's people are told
    await enter(printing.id, { good: 60 });
    let form = await inT((ctx) => pqc().form(ctx, printing.id));
    expect([form.flow, form.marks, form.qcType, form.checkList?.name, form.checks.map((c) => [c.parameter, c.result]), form.requests.map((r) => r.quantity)])
      .toEqual([true, true, 'IPQC', 'Printing IPQC', [['Registration', undefined], ['Colour match', undefined]], [60]]);
    const req1 = form.requests[0];
    expect(req1.number).toMatch(/^IPQC-\d{4}-\d{4}$/);
    expect((await owner.query(`select payload->>'right' as right from outbox_events where type = 'IPQC.raised' and doc_id = $1`, [req1.id])).rows).toEqual([{ right: 'processQc_decide' }]);
    expect((await inT((ctx) => wtr().form(ctx, printing.id))).why).toMatch(/^Nothing accepted to send: 60 \S+ wait for QC$/);
    expect((await statuses())[1]).toEqual(['In Progress', 'Pending', 'Not Available']);
    // Every parameter marked; the four buckets make the whole request
    const marked: { parameter: string; result: 'pass' | 'fail'; note?: string }[] = [{ parameter: 'Registration', result: 'pass' }, { parameter: 'Colour match', result: 'fail', note: 'magenta light' }];
    expect(await refusal(inT((ctx) => pqc().decide(ctx, printing.id, { checks: [{ parameter: 'Registration', result: 'pass' }], accepted: 60 })))).toBe('Colour match: Pass or Defect?');
    expect(await refusal(inT((ctx) => pqc().decide(ctx, printing.id, { checks: marked, accepted: 40, rejected: 5 })))).toMatch(new RegExp(`^Accepted, rejected, rework and on hold make 45 \\S+: ${req1.number} is 60 \\S+, all of it decided at once$`));
    const qc1 = await inT((ctx) => pqc().decide(ctx, printing.id, { checks: marked, accepted: 40, rejected: 5, rework: 10, onHold: 5, holdReason: 'colour to be seen in daylight' }));
    expect([qc1.result, qc1.accepted, qc1.rejected, qc1.rework, qc1.onHold, qc1.request?.number, qc1.checks.map((c) => c.result)]).toEqual(['accepted', 40, 5, 10, 5, req1.number, ['pass', 'fail']]);
    expect((await inT((ctx) => app.get(QcRequestService).get(ctx, req1.id))).status).toBe('inspected');
    let p = await card(printing.id);
    expect([p.check.toInspect, p.check.rejectedWaiting, p.check.onHold]).toEqual([0, 15, 5]);
    expect([p.statuses?.qc, p.statuses?.transfer]).toEqual(['On Hold', 'Available for Transfer']);
    // Rework straight from QC (owner 2026-12-15): Start rework makes its rework card at once, once; the Rejection Note
    // decides only the rejected (Scrap to begin with)
    expect([p.check.rejectedWaiting, p.check.reworkWaiting]).toEqual([15, 10]);
    const started = await inT((ctx) => app.get(RejectionNoteService).startRework(ctx, qc1.id));
    expect([started.part, started.status, started.rework, started.correctiveNumber]).toEqual(['rework', 'submitted', 10, expect.stringMatching(/^OPC-/)]);
    expect(await refusal(inT((ctx) => app.get(RejectionNoteService).startRework(ctx, qc1.id)))).toBe(`${qc1.number}'s rework is started already on ${started.correctiveNumber}`);
    p = await card(printing.id);
    expect([p.check.rejectedWaiting, p.check.reworkWaiting]).toEqual([5, 0]);
    const note = await inT((ctx) => app.get(RejectionNoteService).createForCheck(ctx, qc1.id));
    expect([note.part, note.rejected, note.rework, note.scrap, note.waste]).toEqual(['rejected', 5, 0, 5, 0]);
    expect(await refusal(inT((ctx) => app.get(RejectionNoteService).createForCheck(ctx, qc1.id)))).toMatch(new RegExp(`are on ${note.number} already`));

    // Only the 40 accepted may go to packing, on a transfer it receives; never more, never twice
    const pf = await inT((ctx) => wtr().form(ctx, printing.id));
    expect([pf.why, pf.to.map((t) => t.id), pf.available, pf.available === pf.given]).toEqual([null, [packing.id], pf.given, true]);
    expect(await refusal(inT((ctx) => wtr().transfer(ctx, printing.id, { quantity: pf.available + 1 })))).toMatch(/may send at most/);
    const both = await Promise.allSettled([inT((ctx) => wtr().transfer(ctx, printing.id, { quantity: pf.available })), inT((ctx) => wtr().transfer(ctx, printing.id, { quantity: pf.available }))]);
    expect(both.map((r) => r.status).sort()).toEqual(['fulfilled', 'rejected']);
    const t2 = (both.find((r) => r.status === 'fulfilled') as PromiseFulfilledResult<Awaited<ReturnType<WipTransferService['transfer']>>>).value;
    expect([t2.check?.id, t2.quantity]).toEqual([qc1.id, pf.available]);
    expect((await card(packing.id)).totals.available).toBe(0);
    expect((await statuses())[1][2]).toBe('In Transit');
    await inT((ctx) => wtr().receive(ctx, t2.id));
    expect((await statuses())[1]).toEqual(['In Progress', 'On Hold', 'Received']);
    expect((await card(packing.id)).totals.available).toBeGreaterThan(0);
    // The check is not cancelled once its accepted output was sent on; an inspected entry is not reversed
    expect(await refusal(inT((ctx) => pqc().cancel(ctx, qc1.id, 'read the wrong pile')))).toMatch(/its rejected pieces are on|sent .* on WIP Transfers/);
    expect(await refusal(inT((ctx) => opcs().reverseLast(ctx, printing.id, 'counted the sheets twice')))).toMatch(/can't be reversed/);

    // A second Complete: a second request; reversed while pending, its request goes with it
    await enter(printing.id, { good: 20 });
    form = await inT((ctx) => pqc().form(ctx, printing.id));
    expect(form.requests.map((r) => r.quantity)).toEqual([20]);
    await inT((ctx) => opcs().reverseLast(ctx, printing.id, 'entered on the wrong job'));
    expect((await inT((ctx) => app.get(QcRequestService).get(ctx, form.requests[0].id))).status).toBe('cancelled');
    expect((await inT((ctx) => pqc().form(ctx, printing.id))).requests).toEqual([]);
    // Rework not allowed on the Process Master: refused; part batches off: nothing goes on until the step is completed
    await inT((ctx) => types().setNeeds(ctx, 'printing', { reworkAllowed: false, partialTransfer: false }));
    await enter(printing.id, { good: 10 });
    expect(await refusal(inT((ctx) => pqc().decide(ctx, printing.id, { checks: marked, accepted: 8, rework: 2 })))).toBe('Printing (front) allows no rework (Process Master): put them in Rejected');
    await inT((ctx) => pqc().decide(ctx, printing.id, { checks: marked, accepted: 10 }));
    expect((await inT((ctx) => wtr().form(ctx, printing.id))).why).toBe('Printing (front) sends its output on only once completed (Process Master: Transfer in part batches is off)');
    // The IPQC Requests list (QC's to-do) and the WIP Transfers list over the API
    const reqs = (await http().get('/compat/admin/process-quality-checks/requests?status=inspected').set(as('planner')).expect(200)).body.data;
    expect(reqs.data.map((r: { quantity: number; check: { number: string } | null }) => [r.quantity, !!r.check])).toEqual([[10, true], [60, true]]);
    const moves = (await http().get('/compat/admin/wip-transfers').set(as('planner')).expect(200)).body.data;
    expect(moves.data.map((m: { number: string; statusLabel: string }) => [m.number, m.statusLabel])).toEqual([[t2.number, 'Received'], [t1.number, 'Received']]);
    // The rework card's Complete is checked again: a new IPQC Request on printing (the flowchart's Rework → QC Request)
    await enter(started.correctiveId as string, { good: 10 });
    expect((await inT((ctx) => pqc().form(ctx, printing.id))).requests.map((r) => r.quantity)).toEqual([10]);
    await inT((ctx) => types().setNeeds(ctx, 'printing', { inProcessCheck: false, qcTemplateId: null, reworkAllowed: true, partialTransfer: true }));
  });

  test('minimum transfer quantity (owner 2026-12-21, plan.txt step 3): set on the Process Master; a part batch waits until that much is accepted and sends at least it; once the step is completed its last batch is all that is left', async () => {
    await inT((ctx) => app.get(SettingsService).set(ctx, PROCESS_FLOW, true));
    const wtr = () => app.get(WipTransferService);
    const types = () => app.get(OperationTypesService);
    const j = await runningJob(100);
    const [sheeting] = j.ops;
    // 10 sheets cut give `one` to send; the minimum is three times that
    await enter(sheeting.id, { good: 10 });
    const one = (await inT((ctx) => wtr().form(ctx, sheeting.id))).available;
    expect(one).toBeGreaterThan(0);
    // Over the Process Master's API: a number more than 0, empty for any quantity
    const put = (body: object) => http().put('/compat/admin/process-master/sheeting').set(as('admin')).send(body);
    expect((await put({ minTransfer: -5 })).body.message).toBe('Minimum transfer quantity: a number more than 0 (empty: any quantity)');
    await put({ minTransfer: one * 3 }).expect(200);
    expect((await http().get('/compat/admin/process-master/sheeting').set(as('admin')).expect(200)).body.data.minTransfer).toBe(one * 3);
    const f1 = await inT((ctx) => wtr().form(ctx, sheeting.id));
    expect([f1.available, f1.minTransfer, f1.why]).toEqual([0, one * 3, expect.stringMatching(/accepted to send: it goes on once .* are \(Process Master: minimum transfer quantity\), or all of it once .* is completed$/)]);
    // 30 more cut: 4 × one may go, at least 3 × one at a time
    await enter(sheeting.id, { good: 30 });
    expect((await inT((ctx) => wtr().form(ctx, sheeting.id))).available).toBe(one * 4);
    expect(await refusal(inT((ctx) => wtr().transfer(ctx, sheeting.id, { quantity: one * 2 })))).toMatch(/^[\w ()]+ sends at least .* at a time \(Process Master: minimum transfer quantity\); its last batch, once completed, may be less$/);
    await inT((ctx) => wtr().transfer(ctx, sheeting.id, { quantity: one * 3 }));
    // One × one left: it waits; once the step is completed it goes, all of it (not part of it)
    expect((await inT((ctx) => wtr().form(ctx, sheeting.id))).available).toBe(0);
    await enter(sheeting.id, { good: 0, final: true });
    const last = await inT((ctx) => wtr().form(ctx, sheeting.id));
    expect([last.final, last.available]).toEqual([true, one]);
    if (one > 1) expect(await refusal(inT((ctx) => wtr().transfer(ctx, sheeting.id, { quantity: one - 1 })))).toMatch(/its last batch is all that is left/);
    expect((await inT((ctx) => wtr().transfer(ctx, sheeting.id, {}))).quantity).toBe(one);
    await inT((ctx) => types().setNeeds(ctx, 'sheeting', { minTransfer: null }));
  });

  test('nothing left behind (plan.txt walk 2026-12-20): a step takes its final entry only once the step before has nothing on its way: in rework, waiting for QC, on hold, accepted and not sent on, or in transit', async () => {
    await inT((ctx) => app.get(SettingsService).set(ctx, QC_COUNTS_ONLY, true));
    await inT((ctx) => app.get(SettingsService).set(ctx, PROCESS_FLOW, true));
    const pqc = () => app.get(ProcessQualityService);
    const wtr = () => app.get(WipTransferService);
    const tpl = await inT((ctx) => lists().create(ctx, { name: 'Printing IPQC left', stage: 'in_process', operation: 'printing', parameters: [{ parameter: 'Registration', numeric: false }] }));
    await inT((ctx) => app.get(OperationTypesService).setNeeds(ctx, 'printing', { inProcessCheck: true, qcTemplateId: tpl.id }));
    const marked = [{ parameter: 'Registration', result: 'pass' as const }];
    const j = await runningJob(100);
    const [sheeting, printing, packing] = j.ops;
    const card = (id: string) => inT((ctx) => opcs().get(ctx, id));
    const sendOn = async (fromId: string) => { const m = await inT((ctx) => wtr().transfer(ctx, fromId, {})); return m; };
    await enter(sheeting.id, { good: 100, final: true });
    await inT(async (ctx) => wtr().receive(ctx, (await sendOn(sheeting.id)).id));
    await enter(printing.id, { good: (await card(printing.id)).totals.available, final: true });
    // 10 put in rework at QC; the rest accepted, sent on and received by packing
    const made = (await card(printing.id)).check.toInspect;
    const qc = await inT((ctx) => pqc().decide(ctx, printing.id, { checks: marked, accepted: made - 10, rework: 10 }));
    await inT(async (ctx) => wtr().receive(ctx, (await sendOn(printing.id)).id));
    const finalOf = async () => enter(packing.id, { good: (await card(packing.id)).totals.available, final: true });
    const waits = async () => (await inT((ctx) => opcs().entryForm(ctx, packing.id))).finalWaits;
    const head = `${packing.number} can't take its final entry yet: Printing (${printing.number}) still has `;
    const tail = '. Send them on first, or end them at QC (Decide hold; a Rejection Note\'s scrap or waste)';
    expect(await refusal(finalOf())).toMatch(new RegExp(`10 \\S+ put in rework \\(Start rework\\)`));
    expect(await waits()).toMatch(/put in rework/);
    // Its rework card running: still coming
    const started = await inT((ctx) => app.get(RejectionNoteService).startRework(ctx, qc.id));
    expect(await refusal(finalOf())).toBe(`${head}rework still running on ${started.correctiveNumber}${tail}`);
    // Reworked: waiting for its QC again
    await enter(started.correctiveId as string, { good: 10, final: true });
    expect(await refusal(finalOf())).toMatch(new RegExp(`^${head.replace(/[()]/g, '\\$&')}10 \\S+ waiting for their QC`));
    // Passed: accepted and not sent on; then sent: on its way; received: the final entry goes
    await inT((ctx) => pqc().decide(ctx, printing.id, { checks: marked, accepted: 10 }));
    expect(await refusal(finalOf())).toMatch(/10 \S+ accepted and not sent on \(a WIP Transfer\)/);
    const late = await sendOn(printing.id);
    expect(await refusal(finalOf())).toMatch(/10 \S+ on their way on a WIP Transfer \(receive them\)/);
    await inT((ctx) => wtr().receive(ctx, late.id));
    expect(await waits()).toBeNull();
    await finalOf();
    expect((await card(packing.id)).status).toBe('completed');
    await inT((ctx) => app.get(OperationTypesService).setNeeds(ctx, 'printing', { inProcessCheck: false, qcTemplateId: null }));
  });

  test('the final flow\'s cutover (owner 2026-12-15): entries made before it count as checked and handed on, as before the flow (a check made then still counts); later entries go through IPQC and WIP Transfer', async () => {
    await inT((ctx) => app.get(SettingsService).set(ctx, QC_COUNTS_ONLY, true));
    const pqc = () => app.get(ProcessQualityService);
    const wtr = () => app.get(WipTransferService);
    await inT((ctx) => app.get(OperationTypesService).setNeeds(ctx, 'printing', { inProcessCheck: true }));
    const j = await runningJob(100);
    const [sheeting, printing, packing] = j.ops;
    const card = (id: string) => inT((ctx) => opcs().get(ctx, id));
    // Before the flow: sheeting 100, printing 60 of which a check then accepted 40 and rejected 5 (15 never checked)
    await enter(sheeting.id, { good: 100 });
    await enter(printing.id, { good: 60 });
    await inT((ctx) => pqc().decide(ctx, printing.id, { accepted: 40, rejected: 5 }));
    const printingBefore = (await card(printing.id)).totals.available;
    const packingBefore = (await card(packing.id)).totals.available;
    // The flow comes on from now
    const [{ now }] = (await owner.query(`select to_char(clock_timestamp() at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') as now`)).rows;
    await inT((ctx) => app.get(SettingsService).set(ctx, PROCESS_FLOW, true));
    await inT((ctx) => app.get(SettingsService).set(ctx, PROCESS_FLOW_FROM, now));
    // Nothing stalls: printing still takes what sheeting gave; packing takes printing's 55 (its 15 unchecked count as
    // accepted, the 5 rejected stay rejected); none of it is sent again on a transfer
    let p = await card(printing.id);
    expect([p.totals.available, p.check.toInspect, p.check.rejectedWaiting]).toEqual([printingBefore, 0, 5]);
    expect((await card(packing.id)).totals.available).toBeGreaterThan(packingBefore);
    const packingAtSwitch = (await card(packing.id)).totals.available;
    expect((await inT((ctx) => wtr().form(ctx, sheeting.id))).available).toBe(0);
    expect((await inT((ctx) => wtr().form(ctx, printing.id))).available).toBe(0);
    // A later entry: its IPQC Request, then QC, then a transfer the next step receives
    await enter(printing.id, { good: 10 });
    expect((await inT((ctx) => pqc().form(ctx, printing.id))).requests.map((r) => r.quantity)).toEqual([10]);
    p = await card(printing.id);
    expect(p.check.toInspect).toBe(10);
    expect((await card(packing.id)).totals.available).toBe(packingAtSwitch);
    await inT((ctx) => pqc().decide(ctx, printing.id, { accepted: 10 }));
    const pf = await inT((ctx) => wtr().form(ctx, printing.id));
    expect([pf.why, pf.available > 0]).toEqual([null, true]);
    const t1 = await inT((ctx) => wtr().transfer(ctx, printing.id, {}));
    expect((await inT((ctx) => wtr().form(ctx, printing.id))).available).toBe(0);
    expect((await card(packing.id)).totals.available).toBe(packingAtSwitch);
    await inT((ctx) => wtr().receive(ctx, t1.id));
    expect((await card(packing.id)).totals.available).toBeGreaterThan(packingAtSwitch);
    await inT((ctx) => app.get(SettingsService).clear(ctx, PROCESS_FLOW_FROM));
    await inT((ctx) => app.get(SettingsService).set(ctx, PROCESS_FLOW, false));
    await inT((ctx) => app.get(OperationTypesService).setNeeds(ctx, 'printing', { inProcessCheck: false }));
  });

  test('first-piece QC (owner 2026-12-20, plan.txt rule 6): a ticked process gives no good output until QC passed its first piece; setup waste goes in before; a fail asks again; the operator asks, QC decides', async () => {
    const types = () => app.get(OperationTypesService);
    const fp = () => app.get(FirstPieceService);
    await inT((ctx) => types().setNeeds(ctx, 'printing', { firstPieceCheck: true }));
    expect((await inT((ctx) => types().catalogue(ctx))).def('printing').firstPieceCheck).toBe(true);
    expect((await http().get('/compat/admin/process-master/printing').set(as('admin')).expect(200)).body.data.firstPieceCheck).toBe(true);
    const j = await runningJob(100);
    const [sheeting, printing] = j.ops;
    const card = (id: string) => inT((ctx) => opcs().get(ctx, id));
    // Sheeting is not ticked: it goes on as before
    expect((await card(sheeting.id)).firstPiece).toEqual({ required: false, status: null, id: null, blocked: null });
    await enter(sheeting.id, { good: 100 });
    expect((await card(printing.id)).firstPiece).toMatchObject({ required: true, status: 'none' });
    expect(await refusal(enter(printing.id, { good: 10 }))).toMatch(/its first piece is not checked yet: Request first piece QC/);
    // Setup waste goes in before (an entry with no good)
    await enter(printing.id, { good: 0, waste: [{ phase: 'make_ready', quantity: 3 }] });
    // QC can't decide what was not asked; the operator asks (QC's people told), not twice
    expect(await refusal(inT((ctx) => fp().decide(ctx, printing.id, { result: 'pass' })))).toMatch(/no first piece waits for QC/);
    const opcLegacy = legacyId(printing.id);
    await http().post(`/compat/admin/process-quality-checks/opc/${opcLegacy}/first-piece/request`).set(as('qc')).send({}).expect(403);
    await http().post(`/compat/admin/process-quality-checks/opc/${opcLegacy}/first-piece/request`).set(as('planner')).send({}).expect(201);
    expect((await owner.query(`select payload->>'right' as right from outbox_events where type = 'FirstPiece.requested' and doc_id = $1`, [printing.id])).rows).toEqual([{ right: 'processQc_decide' }]);
    expect(await refusal(inT((ctx) => fp().request(ctx, printing.id)))).toMatch(/already waits for QC/);
    expect(await refusal(enter(printing.id, { good: 10 }))).toMatch(/its first piece waits for QC/);
    // A fail with no template says what is wrong; the operator sets it right and asks again
    expect(await refusal(inT((ctx) => fp().decide(ctx, printing.id, { result: 'fail' })))).toMatch(/Say what is wrong/);
    expect((await inT((ctx) => fp().decide(ctx, printing.id, { result: 'fail', note: 'register out on the gripper side' }))).status).toBe('failed');
    expect(await refusal(enter(printing.id, { good: 10 }))).toMatch(/its first piece failed QC/);
    await inT((ctx) => fp().request(ctx, printing.id));
    // QC passes it over the API (its own right); the run's good output goes in now
    const passed = await http().post(`/compat/admin/process-quality-checks/opc/${opcLegacy}/first-piece/decide`).set(as('qc')).send({ result: 'pass' }).expect(201);
    expect(passed.body.data.status).toBe('passed');
    await enter(printing.id, { good: 10 });
    expect(await refusal(inT((ctx) => fp().request(ctx, printing.id)))).toMatch(/already passed/);
    const f = await inT((ctx) => fp().form(ctx, printing.id));
    expect([f.firstPiece.status, f.history.map((h) => h.status)]).toEqual(['passed', ['passed', 'failed']]);
    // With a QC template: each parameter marked Pass or Defect; any Defect fails it
    const tpl = await inT((ctx) => lists().create(ctx, { name: 'Printing first piece', stage: 'in_process', operation: 'printing', parameters: [{ parameter: 'Registration', numeric: false }, { parameter: 'Colour match', numeric: false }] }));
    await inT((ctx) => types().setNeeds(ctx, 'printing', { qcTemplateId: tpl.id }));
    const j2 = await runningJob(100);
    await enter(j2.ops[0].id, { good: 100 });
    await inT((ctx) => fp().request(ctx, j2.ops[1].id));
    expect(await refusal(inT((ctx) => fp().decide(ctx, j2.ops[1].id, { checks: [{ parameter: 'Registration', result: 'pass' }] })))).toBe('Colour match: Pass or Defect?');
    const failed = await inT((ctx) => fp().decide(ctx, j2.ops[1].id, { checks: [{ parameter: 'Registration', result: 'pass' }, { parameter: 'Colour match', result: 'fail', note: 'cyan heavy' }] }));
    expect(failed.status).toBe('failed');
    // Ticked while a card is mid-run: what it already gave stands, it goes on without asking
    await inT((ctx) => types().setNeeds(ctx, 'printing', { firstPieceCheck: false }));
    const j3 = await runningJob(100);
    await enter(j3.ops[0].id, { good: 100 });
    await enter(j3.ops[1].id, { good: 10 });
    await inT((ctx) => types().setNeeds(ctx, 'printing', { firstPieceCheck: true }));
    expect((await card(j3.ops[1].id)).firstPiece).toMatchObject({ required: true, status: 'passed', id: null });
    await enter(j3.ops[1].id, { good: 10 });
    // Unticked: no longer asked
    await inT((ctx) => types().setNeeds(ctx, 'printing', { firstPieceCheck: false, qcTemplateId: null }));
    await enter(j2.ops[1].id, { good: 10 });
  });

  test('Start checks the run size (owner 2026-12-20, plan.txt rule 5): a run starts only on input that may all be taken now; one sheet never starts a 1,000-sheet run; a resume keeps its size', async () => {
    const screen = () => app.get(MachineScreenService);
    const j = await runningJob(100);
    const [sheeting] = j.ops;
    await owner.query(`update operation_cards set machine_id = $2 where id = $1`, [sheeting.id, t.machine]);
    await owner.query(`update machines set operation_kinds = array(select distinct unnest(operation_kinds || array['sheeting'])) where id = $1`, [t.machine]);
    const may = (await inT((ctx) => opcs().get(ctx, sheeting.id))).totals.available;
    expect(may).toBeGreaterThan(0);
    expect(await refusal(inT((ctx) => screen().start(ctx, sheeting.id, { runSize: may + 1000 })))).toMatch(new RegExp(`a run of [\\d,]+ \\S+ needs [\\d,]+ \\S+ to take; only ${may.toLocaleString('en-IN')} may be taken now`));
    expect(await refusal(inT((ctx) => screen().start(ctx, sheeting.id, { runSize: 0 })))).toBe('The run size is a number more than 0');
    expect(await refusal(inT((ctx) => screen().start(ctx, sheeting.id, { runSize: 'lots' })))).toBe('The run size is a number more than 0');
    // Over the API too: refused, nothing started
    await http().post(`/compat/admin/operation-cards/${legacyId(sheeting.id)}/start`).set(as('planner')).send({ runSize: may + 1 }).expect(409);
    expect((await inT((ctx) => screen().timerOf(ctx, sheeting.id))).runs).toBe(0);
    const size = Math.floor(may / 2);
    await http().post(`/compat/admin/operation-cards/${legacyId(sheeting.id)}/start`).set(as('planner')).send({ runSize: size }).expect(200);
    expect((await inT((ctx) => screen().timerOf(ctx, sheeting.id))).runSize).toBe(size);
    expect((await inT((ctx) => opcs().get(ctx, sheeting.id))).time.timer.runSize).toBe(size);
    // Paused and resumed: the run keeps the size it was started for
    await inT((ctx) => screen().pause(ctx, sheeting.id));
    await inT((ctx) => screen().start(ctx, sheeting.id));
    expect((await inT((ctx) => screen().timerOf(ctx, sheeting.id))).runSize).toBe(size);
    await inT((ctx) => screen().pause(ctx, sheeting.id));
  });

  test('J5: an Operation Card\'s in-process check on its operation\'s list: accepted when every reading passes, rejected when one fails; none set up says where; cancelled with a reason; the rights', async () => {
    const pqc = () => app.get(ProcessQualityService);
    const j = await runningJob(100);
    const printingOp = j.ops[1];
    expect(await refusal(inT((ctx) => pqc().decide(ctx, printingOp.id, {})))).toBe('No in-process check list for Printing (front): set one up under Masters › QC Templates');
    await inT((ctx) => lists().create(ctx, { name: 'OK sheet at printing', stage: 'in_process', operation: 'printing', parameters: [{ parameter: 'Density cyan', numeric: true, min: 1.35, max: 1.55 }, { parameter: 'Registration', numeric: false }] }));
    const ok = await inT((ctx) => pqc().decide(ctx, printingOp.id, { checks: [{ parameter: 'Density cyan', readings: [1.42, 1.45] }, { parameter: 'Registration', result: 'pass' }] }));
    expect([ok.number, ok.result, ok.sampleSize]).toEqual([expect.stringMatching(/^PQC-\d{4}-\d{4}$/), 'accepted', 1]);
    const off = await inT((ctx) => pqc().decide(ctx, printingOp.id, { checks: [{ parameter: 'Density cyan', readings: [1.6] }, { parameter: 'Registration', result: 'pass' }], note: 'cyan heavy, ink key 4 cut' }));
    expect(off.result).toBe('rejected');
    expect((await inT((ctx) => pqc().ofCard(ctx, printingOp.id))).map((c) => c.result)).toEqual(['rejected', 'accepted']);
    expect((await inT((ctx) => pqc().cancel(ctx, off.id, 'read on the wrong sheet'))).status).toBe('cancelled');
    // Over the API: the card shows its checks; the store may not check
    const form = await http().get(`/compat/admin/process-quality-checks/opc/${legacyId(printingOp.id)}/form`).set(as('planner'));
    expect(form.body.data.checkList.name).toBe('OK sheet at printing');
    expect(await pdfOf(`/compat/admin/process-quality-checks/${legacyId(ok.id)}/pdf`)).toEqual([200, '%PDF', `${ok.number}.pdf`]);
    expect((await http().post(`/compat/admin/process-quality-checks/opc/${legacyId(printingOp.id)}`).set(as('store')).send({})).status).toBe(403);
    const card = await http().get(`/compat/admin/operation-cards/${legacyId(printingOp.id)}`).set(as('planner'));
    expect(card.body.data.qualityChecks.map((c: { result: string }) => c.result)).toEqual(['rejected', 'accepted']);
    const made = await http().post('/compat/admin/qc-check-lists').set(as('planner')).send({ name: 'Glue test', stage: 'in_process', operation: 'pasting', parameters: [{ parameter: 'Bond', numeric: false, expected: 'Fibre tear' }] });
    expect([made.status, made.body.message]).toEqual([201, 'Glue test saved']);
    expect((await http().post('/compat/admin/qc-check-lists').set(as('store')).send({ name: 'Nope', parameters: [{ parameter: 'x' }] })).status).toBe(403);
  });

  test('F6: a failed check with nothing rejected needs a note; a category the plant lets skip QC comes in usable and waits for no check', async () => {
    const { prd } = await received();
    const checks = (await inT((ctx) => qc().form(ctx, prd.id))).lines[0].checks.map((c, i) => ({ ...c, result: (i === 0 ? 'fail' : 'pass') as 'fail' | 'pass' }));
    expect(await refusal(inT((ctx) => qc().decide(ctx, prd.id, { checks })))).toMatch(/Print and colour against the OK sheet failed, and nothing is rejected: say why it is accepted/);
    expect((await inT((ctx) => qc().decide(ctx, prd.id, { checks, note: 'colour within the customer\'s tolerance' }))).totals.accepted).toBe(300);
    // The product's category skips QC (D7)
    const [{ category_id: categoryId }] = (await owner.query('select category_id from products where id = $1', [t.product])).rows;
    await inT((ctx) => app.get(SettingsService).set(ctx, FG_QC_SKIP_CATEGORIES, [categoryId]));
    const next = await received();
    expect(await fgByType(next.card.number as string)).toEqual([{ kind: 'fg', stock_type: 'unrestricted', quantity: 300 }]);
    expect((await inT((ctx) => qc().form(ctx, next.prd.id))).lines).toEqual([]);
    expect(await refusal(inT((ctx) => qc().decide(ctx, next.prd.id, {})))).toMatch(/has nothing waiting for its QC/);
    expect((await inT((ctx) => qc().list(ctx, { plantIds: [t.ahd] }))).waiting.map((w) => w.id)).not.toContain(next.prd.id);
  });

  test('F6: over the screens\' API: the receipts waiting, the form, the decision and its page', async () => {
    const { prd } = await received();
    const P = '/compat/admin/fg-quality-checks';
    const list = (await http().get(P).set(as('planner'))).body.data;
    expect(list.waiting.map((w: { number: string }) => w.number)).toContain(prd.number);
    const form = (await http().get(`${P}/form/${legacyId(prd.id)}`).set(as('planner'))).body.data;
    expect(form.lines[0].quantity).toBe(300);
    // Each check by hand marked (owner 2026-11-26); left unmarked it is refused
    const unmarked = await http().post(`${P}/receipt/${legacyId(prd.id)}`).set(as('planner')).send({ lines: [{ lineNo: 1, accepted: 300, rejected: 0 }] });
    expect(unmarked.body.message).toMatch(/: pass, fail or not applicable$/);
    const marked = form.lines[0].checks.map((c: { manual: boolean }) => (c.manual ? { ...c, result: 'pass' } : c));
    const sent = await http().post(`${P}/receipt/${legacyId(prd.id)}`).set(as('planner')).send({ lines: [{ lineNo: 1, accepted: 300, rejected: 0, checks: marked }] });
    expect([sent.status, sent.body.message]).toEqual([200, `${sent.body.data.number}: 300 accepted, 0 rejected`]);
    expect((await http().get(`${P}/${sent.body.data._id}`).set(as('planner'))).body.data.status).toBe('decided');
    expect(await pdfOf(`${P}/${sent.body.data._id}/pdf`)).toEqual([200, '%PDF', `${sent.body.data.number}.pdf`]);
    expect((await http().post(`${P}/${sent.body.data._id}/cancel`).set(as('store')).send({ reason: 'wrong lot inspected' })).status).toBe(403);
    // Making the pieces is not passing them (owner 2026-11-22): Job Card rights alone may not cancel or decide a check
    expect((await http().post(`${P}/${sent.body.data._id}/cancel`).set(as('maker')).send({ reason: 'wrong lot inspected' })).status).toBe(403);
  });
  test('F6: with its setting on, the one who received the pieces may not pass them; someone else does (owner 2026-11-22)', async () => {
    await quarantine();
    const { prd } = await received();
    const all = { lines: [{ lineNo: 1, accepted: 300, rejected: 0 }] };
    await inT((ctx) => app.get(SettingsService).set(ctx, FG_QC_NOT_BY_RECEIVER, true));
    try {
      expect(await refusal(inT((ctx) => qc().decide(ctx, prd.id, all)))).toMatch(/^You received PRD-\d{4}-\d{4}: its QC is made by someone else/);
      expect((await inT((ctx) => qc().decide(ctx, prd.id, all), 'planner')).totals).toMatchObject({ accepted: 300 });
    } finally {
      await inT((ctx) => app.get(SettingsService).set(ctx, FG_QC_NOT_BY_RECEIVER, false));
    }
  });
  // ── F7: Dispatch from FG (ERPNext: Delivery Note) ──
  const fgOf = (orderId: string) => owner.query(
    `select b.stock_type, b.quantity::float as quantity from stock_balances b join storage_locations l on l.id = b.storage_location_id where l.kind = 'fg' and b.special_ref = $1 and b.quantity <> 0 order by b.stock_type`, [orderId]).then((r) => r.rows);
  let challans = 0;
  const dispatchOf = (orderId: string, dispatchQty: number) => {
    challans += 1;
    return inT((ctx) => app.get(DispatchService).create(ctx, { clientId: t.client, challanNo: `DC/F7/${challans}`, lines: [{ orderId, dispatchQty }], dispatchNow: true }));
  };

  test('F7: a dispatch takes only accepted pieces: what waits for QC or was rejected does not go; dispatched, they leave the finished goods store; cancelled, they come back', async () => {
    await quarantine();
    const crushed = await inT((ctx) => app.get(ReasonsService).create(ctx, { kind: 'qc_reject', code: 'CRUSHED', label: 'Crushed cartons' } as never));
    const { o, prd } = await received();
    const orderId = o.order.id;
    expect(await refusal(dispatchOf(orderId, 100))).toBe(`Line 1: ${o.order.number}: nothing is produced for it yet. 300 more are in finished goods waiting for their QC`);
    await inT((ctx) => qc().decide(ctx, prd.id, { lines: [{ lineNo: 1, accepted: 290, rejected: 10, rejectReasonId: crushed.id }] }));
    expect(await refusal(dispatchOf(orderId, 291))).toBe(`Line 1: ${o.order.number}: at most 290 more can go (290 produced, 0 dispatched)`);
    const dsp = await dispatchOf(orderId, 200);
    expect([dsp.status, dsp.lines[0].dispatchQty, dsp.materialDocId]).toEqual(['dispatched', 200, expect.any(String)]);
    expect(await fgOf(orderId)).toEqual([{ stock_type: 'unrestricted', quantity: 90 }]);
    const doc = await inT((ctx) => app.get(StockLedgerService).get(ctx, dsp.materialDocId as string));
    expect(doc.movements.map((m) => [m.movementType, m.quantity, m.batch])).toEqual([['delivery', -200, prd.lines[0].batch]]);
    const status = await inT((ctx) => app.get(DispatchService).orderStatus(ctx, orderId));
    expect([status.produced, status.dispatched, status.inStock, status.waitingQc]).toEqual([290, 200, 90, 0]);
    expect(await refusal(dispatchOf(orderId, 91))).toBe(`Line 1: ${o.order.number}: at most 90 more can go (290 produced, 200 dispatched)`);
    // Cancelled: the delivery is reversed, the pieces in the store again
    await inT((ctx) => app.get(DispatchService).cancel(ctx, dsp.id, 'vehicle did not leave'));
    expect(await fgOf(orderId)).toEqual([{ stock_type: 'unrestricted', quantity: 290 }]);
    expect((await inT((ctx) => app.get(DispatchService).orderStatus(ctx, orderId))).produced).toBe(290);
  });

  test('Finished Goods Stock (owner 2026-11-22, the ERPNext / SAP check): rejected pieces written off with a reason; overs moved to another open order of the same product; each cancelled with a reason; its own right', async () => {
    await quarantine();
    const crushed = await inT((ctx) => app.get(ReasonsService).create(ctx, { kind: 'qc_reject', code: 'CRUSHED', label: 'Crushed cartons' } as never));
    const { o, prd } = await received();
    await inT((ctx) => qc().decide(ctx, prd.id, { lines: [{ lineNo: 1, accepted: 290, rejected: 10, rejectReasonId: crushed.id }] }));
    const fg = app.get(FgStockService);
    const lots = await inT((ctx) => fg.lots(ctx, [t.ahd]));
    const blocked = lots.find((l) => l.order.id === o.order.id && l.stockType === 'blocked')!;
    const usable = lots.find((l) => l.order.id === o.order.id && l.stockType === 'unrestricted')!;
    expect([blocked.quantity, blocked.locationKind, usable.quantity, usable.batch]).toEqual([10, 'quarantine', 290, prd.lines[0].batch]);
    const lotOf = (l: typeof usable) => ({ itemId: l.itemId, storageLocationId: l.storageLocationId, batch: l.batch, stockType: l.stockType, orderId: l.order.id });

    // Written off: a reason from the master (its starting list), never more than the lot
    expect(await refusal(inT((ctx) => fg.move(ctx, { kind: 'write_off', lot: lotOf(blocked), quantity: 10 })))).toMatch(/^Why is it written off\? \(one of: Damaged in store, Rejected at QC, not reworked, Obsolete artwork, Counted short, Other;/);
    expect(await refusal(inT((ctx) => fg.move(ctx, { kind: 'write_off', lot: lotOf(blocked), quantity: 11, reasonCode: 'rejected' })))).toMatch(/^Only 10 of .* is in that lot/);
    expect(await refusal(inT((ctx) => fg.move(ctx, { kind: 'write_off', lot: lotOf(blocked), quantity: 10, reasonCode: 'other' })))).toBe('Say what the other is (a note)');
    const off = await inT((ctx) => fg.move(ctx, { kind: 'write_off', lot: lotOf(blocked), quantity: 10, reasonCode: 'REJECTED' }));
    expect([off.number, off.status, off.reason, off.quantity]).toEqual([expect.stringMatching(/^FGM-\d{4}-\d{4}$/), 'posted', 'Rejected at QC, not reworked', 10]);
    expect((await inT((ctx) => fg.lots(ctx, [t.ahd]))).filter((l) => l.order.id === o.order.id).map((l) => [l.stockType, l.quantity])).toEqual([['unrestricted', 290]]);

    // Moved to another open order of the same product (overs for a repeat order), with why; not to a closed one or another product's
    const repeat = await order({ quantity: 500 });
    const other = await order({ productId: t.product2 });
    const open = await inT((ctx) => fg.ordersFor(ctx, { itemId: usable.itemId, orderId: o.order.id, plantId: t.ahd }));
    expect(open.map((x) => x.id)).toContain(repeat.order.id);
    expect(open.map((x) => x.id)).not.toContain(other.order.id);
    expect(await refusal(inT((ctx) => fg.move(ctx, { kind: 'to_order', lot: lotOf(usable), quantity: 40, toOrderId: other.order.id, note: 'overs for the next order' })))).toBe('The pieces go only to another open order of the same product at this plant');
    expect(await refusal(inT((ctx) => fg.move(ctx, { kind: 'to_order', lot: lotOf(usable), quantity: 40, toOrderId: repeat.order.id })))).toMatch(/^Say why they move to /);
    const moved = await inT((ctx) => fg.move(ctx, { kind: 'to_order', lot: lotOf(usable), quantity: 40, toOrderId: repeat.order.id, note: 'overs kept for the repeat order' }));
    expect([moved.toOrder?.id, moved.quantity]).toEqual([repeat.order.id, 40]);
    // The repeat order may now be dispatched from them; the first keeps 250
    expect((await inT((ctx) => app.get(DispatchService).orderStatus(ctx, repeat.order.id))).inStock).toBe(40);
    expect((await inT((ctx) => app.get(DispatchService).orderStatus(ctx, o.order.id))).inStock).toBe(250);

    // Cancelled with a reason: the stock back where it was
    expect(await refusal(inT((ctx) => fg.cancel(ctx, moved.id, 'no')))).toMatch(/^Say why it is cancelled/);
    await inT((ctx) => fg.cancel(ctx, moved.id, 'repeat order not confirmed'));
    await inT((ctx) => fg.cancel(ctx, off.id, 'found the cartons fine'));
    expect((await inT((ctx) => fg.lots(ctx, [t.ahd]))).filter((l) => l.order.id === o.order.id).map((l) => [l.stockType, l.quantity]).sort()).toEqual([['blocked', 10], ['unrestricted', 290]]);
    expect(await refusal(inT((ctx) => fg.cancel(ctx, off.id, 'twice over')))).toMatch(/is already cancelled/);

    // Its own right over the screens' API: one who enters production may not write off
    const res = await http().post('/compat/admin/fg-stock/moves').set(as('planner')).send({ kind: 'write_off', lot: { ...lotOf(blocked), itemId: legacyId(blocked.itemId), storageLocationId: legacyId(blocked.storageLocationId), orderId: legacyId(o.order.id) }, quantity: 1, reasonCode: 'REJECTED' });
    expect(res.status).toBe(403);
    expect((await http().get('/compat/admin/fg-stock').set(as('planner'))).body.data.reasons.map((r: { code: string }) => r.code)).toEqual(['damaged', 'rejected', 'obsolete', 'count_short', 'other']);
  });

  // ── Manufacturing audit fixes (2026-11-28) ──
  test('audit fix: pieces still waiting for their FG Quality Check are not written off or moved to another order: inspect them first', async () => {
    const { o } = await received();
    const fg = app.get(FgStockService);
    const inQc = (await inT((ctx) => fg.lots(ctx, [t.ahd]))).find((l) => l.order.id === o.order.id && l.stockType === 'quality')!;
    const lot = { itemId: inQc.itemId, storageLocationId: inQc.storageLocationId, batch: inQc.batch, stockType: inQc.stockType, orderId: o.order.id };
    const repeat = await order({ quantity: 500 });
    expect(await refusal(inT((ctx) => fg.move(ctx, { kind: 'write_off', lot, quantity: 10, reasonCode: 'damaged' })))).toMatch(/waits for its FG Quality Check: inspect it first$/);
    expect(await refusal(inT((ctx) => fg.move(ctx, { kind: 'to_order', lot, quantity: 10, toOrderId: repeat.order.id, note: 'overs for the repeat order' })))).toMatch(/waits for its FG Quality Check: inspect it first$/);
    expect((await inT((ctx) => fg.lots(ctx, [t.ahd]))).find((l) => l.order.id === o.order.id && l.stockType === 'quality')?.quantity).toBe(300);
  });

  test('audit fix: a card running or paused on its machine takes no desk entry; the console\'s Complete enters it', async () => {
    const screen = app.get(MachineScreenService);
    const j = await runningJob(100);
    const [sheeting, printingOp] = j.ops;
    await enter(sheeting.id, { good: 100 });
    await inT((ctx) => screen.start(ctx, printingOp.id));
    expect(await refusal(enter(printingOp.id, { good: 10 }))).toBe(`${printingOp.number} is running on its machine: pause or complete it there (Complete enters what it gave)`);
    await inT((ctx) => screen.pause(ctx, printingOp.id));
    expect(await refusal(enter(printingOp.id, { good: 10, final: true }))).toBe(`${printingOp.number} is paused on its machine: resume or complete it there (Complete enters what it gave)`);
    const done = await inT((ctx) => screen.complete(ctx, printingOp.id, { good: 10 }));
    expect([done.totals.good, (await inT((ctx) => screen.timerOf(ctx, printingOp.id))).runs]).toEqual([10, 0]);
    // Its runs entered: the desk may enter it again
    expect((await enter(printingOp.id, { good: 10 })).totals.good).toBe(20);
  });

  test('audit fix: a check list taken off is put back in use only while no other list in use covers its categories', async () => {
    const cat = await categoryOfProduct();
    const first = await cartonList([cat]);
    await inT((ctx) => lists().setActive(ctx, first.id, false));
    const second = await inT((ctx) => lists().create(ctx, { name: 'Carton final again', stage: 'final', categoryIds: [cat], parameters: [{ parameter: 'Count' }] }));
    expect(await refusal(inT((ctx) => lists().setActive(ctx, first.id, true)))).toBe(`${second.name} already covers one of those categories`);
    await inT((ctx) => lists().setActive(ctx, second.id, false));
    expect((await inT((ctx) => lists().setActive(ctx, first.id, true))).active).toBe(true);
  });

  test('audit fix: Shop Floor › Waiting for QC lists a job only when its step\'s check list fits its product\'s category, as the card\'s own check', async () => {
    const other = await inT((ctx) => app.get(CategoriesService).create(ctx, { name: 'Pharma', paperTypeIds: [t.paperType] }));
    await inT((ctx) => lists().create(ctx, { name: 'Pharma OK sheet', stage: 'in_process', operation: 'printing', categoryIds: [other.id], parameters: [{ parameter: 'Density cyan', numeric: true, min: 1.35, max: 1.55 }] }));
    await inT((ctx) => app.get(OperationTypesService).setNeeds(ctx, 'printing', { inProcessCheck: true }));
    const j = await runningJob(100);
    const [sheeting, printingOp] = j.ops;
    await enter(sheeting.id, { good: 100 });
    await enter(printingOp.id, { good: 60 });
    const waiting = async () => (await inT((ctx) => jobs().list(ctx, { plantIds: 'all', statuses: ['in_process'], waitingQc: true }))).data.map((r) => r.id);
    expect((await inT((ctx) => opcs().get(ctx, printingOp.id))).check).toMatchObject({ required: false });
    expect(await waiting()).not.toContain(j.card.id);
    // A list for the product's own category: it waits
    const own = await categoryOfProduct();
    await inT((ctx) => lists().create(ctx, { name: 'Box OK sheet', stage: 'in_process', operation: 'printing', categoryIds: [own], parameters: [{ parameter: 'Density cyan', numeric: true, min: 1.35, max: 1.55 }] }));
    expect(await waiting()).toContain(j.card.id);
  });

  test('audit fix: once final check lists are in use, a product none covers is not inspected on the hardcoded checks: its list is set up first', async () => {
    // Every final list in use taken off: the default carton checks (a business that set none up)
    const inUse = await inT((ctx) => lists().list(ctx, { stage: 'final' }));
    for (const l of inUse) await inT((ctx) => lists().setActive(ctx, l.id, false));
    const { prd } = await received();
    const plain = await inT((ctx) => qc().form(ctx, prd.id));
    expect([plain.hint, plain.lines[0].checkList, plain.lines[0].checks.length]).toEqual([null, null, 7]);
    // A list for another category only: this product waits for its own (or one for any category)
    const pharma = await inT((ctx) => app.get(CategoriesService).create(ctx, { name: 'Pharma final', paperTypeIds: [t.paperType] }));
    const theirs = await inT((ctx) => lists().create(ctx, { name: 'Pharma final checks', stage: 'final', categoryIds: [pharma.id], parameters: [{ parameter: 'Pharmacode' }] }));
    const form = await inT((ctx) => qc().form(ctx, prd.id));
    expect([form.lines[0].checks, form.hint]).toEqual([[], expect.stringMatching(/^No final check list covers .*: set one up under Masters › QC Check Lists/)]);
    expect(await refusal(inT((ctx) => qc().decide(ctx, prd.id, { lines: [{ lineNo: 1, accepted: 300, rejected: 0 }] })))).toBe(form.hint);
    await inT((ctx) => lists().setActive(ctx, theirs.id, false));
    for (const l of inUse) await inT((ctx) => lists().setActive(ctx, l.id, true));
  });

  test('F7: the batch trace goes through the job to the customer (owner 2026-11-22, the ERPNext check): the paper lot names its job, what it made and where it went; the finished batch its job and challan; backward, the job its paper and its dispatches', async () => {
    await quarantine();
    // A paper lot with a batch, older than the job's own stock: the job's issue takes it first (the oldest)
    await inT((ctx) => app.get(StockLedgerService).post(ctx, { lines: [{ movementType: 'opening', itemId: t.paper, storageLocationId: t.store, quantity: 100, rate: 1, batch: 'PAPER-LOT-A' }] }));
    const { o, prd, card } = await received();
    await inT((ctx) => qc().decide(ctx, prd.id, { lines: [{ lineNo: 1, accepted: 300, rejected: 0 }] }));
    const dsp = await dispatchOf(o.order.id, 200);
    const trace = app.get(BatchTraceService);
    // The paper lot the job took (issued into its work in process)
    const [lot] = (await owner.query(`select item_id, batch from stock_movements where movement_type = 'issue_to_job' and special_stock = 'job' and special_ref = $1 and quantity > 0 and batch <> '' limit 1`, [card.id])).rows;
    expect(lot?.batch).toBe('PAPER-LOT-A');
    const paper = await inT((ctx) => trace.trace(ctx, 'all', lot.item_id, lot.batch));
    const self = paper.batches.find((b) => b.level === 0)!;
    expect(self.wentTo.find((l) => l.kind === 'to_job')?.job?.id).toBe(card.id);
    expect(self.totals.matches).toBe(true);
    const fgBatch = prd.lines[0].batch;
    expect(paper.jobs).toEqual([{
      job: expect.objectContaining({ id: card.id }),
      made: [expect.objectContaining({ batch: fgBatch, quantity: 300, order: expect.objectContaining({ id: o.order.id }) })],
      dispatched: [expect.objectContaining({ batch: fgBatch, quantity: 200, dispatch: expect.objectContaining({ id: dsp.id }), challanNo: dsp.challanNo, client: expect.objectContaining({ id: t.client }) })],
      runs: expect.any(Array), jobWork: [],
    }]);
    // The runs that worked it (owner 2026-12-13, the workflow PDF's suspect lot): the job's step entries, the first step's
    // (the ones that took its paper) marked, each with its card, date and good
    const runs = paper.jobs[0].runs;
    const steps = (await owner.query(`select d.number, o.seq from operation_cards o join documents d on d.id = o.id where o.card_id = $1 and o.kind = 'step' order by o.seq`, [card.id])).rows;
    expect(runs.length).toBeGreaterThan(0);
    expect(runs.filter((r) => r.firstStep).map((r) => r.card.number)).toEqual(expect.arrayContaining([steps[0].number]));
    expect(runs.every((r) => r.firstStep === (r.card.number === steps[0].number))).toBe(true);
    expect(runs[0]).toEqual(expect.objectContaining({ rowNo: expect.any(Number), entryDate: expect.stringMatching(/^\d{4}-\d{2}-\d{2}$/), good: expect.any(Number) }));
    // A batch number per run (owner 2026-12-14): each run its card and row; each took from the runs of the step before it,
    // first in, first out; the finished batch from the last step's runs
    const [s1, s2, s3] = steps.map((x) => x.number as string);
    expect(runs.map((r) => [r.code, r.from.map((f) => f.code)])).toEqual([[`${s1}/1`, []], [`${s2}/1`, [`${s1}/1`]], [`${s3}/1`, [`${s2}/1`]]]);
    expect(runs[1].from[0].quantity).toBe(200);
    expect(paper.jobs[0].made[0].fromRuns).toEqual([{ code: `${s3}/1`, quantity: 300 }]);
    // The finished batch: made by its job for its order, 200 delivered to the customer, 100 left (it adds up)
    const [fg] = (await owner.query(`select item_id from stock_movements where movement_type = 'production_receipt' and batch = $1 limit 1`, [fgBatch])).rows;
    const made = (await inT((ctx) => trace.trace(ctx, 'all', fg.item_id, fgBatch))).batches.find((b) => b.level === 0)!;
    expect(made.cameFrom).toEqual([expect.objectContaining({ kind: 'production', quantity: 300, job: expect.objectContaining({ id: card.id }), order: expect.objectContaining({ id: o.order.id }) })]);
    expect(made.wentTo).toEqual([expect.objectContaining({ kind: 'delivery', quantity: 200, client: expect.objectContaining({ id: t.client }), challanNo: dsp.challanNo })]);
    expect([made.totals, made.now.map((n) => n.quantity)]).toEqual([{ in: 300, out: 200, now: 100, matches: true }, [100]]);
    // Backward from the job: the paper it took (the new flow's issue to work in process), what it made, where it went
    const back = await inT((ctx) => trace.job(ctx, 'all', card.id));
    expect(back.materials.map((m) => [m.itemId, m.batch])).toContainEqual([lot.item_id, lot.batch]);
    expect([back.made.map((m) => m.quantity), back.dispatched.map((d) => d.quantity)]).toEqual([[300], [200]]);
  });

  test('Pack IDs and pack holds (owner 2026-12-13, the workflow PDF: "Pack IDs recorded at packing; held packs stay blocked; dispatch allocates only released quantity")', async () => {
    const packs = () => app.get(FgPackService);
    const { o, prd } = await received();
    const orderId = o.order.id;
    expect(await refusal(inT((ctx) => packs().record(ctx, prd.id, { perPack: 0 })))).toBe('Pieces per pack: a whole number, more than 0');
    // 300 pieces in packs of 120: 120, 120 and the rest 60
    const made = await inT((ctx) => packs().record(ctx, prd.id, { perPack: 120 }));
    expect(made.packs.map((p) => [p.code, p.quantity, p.batch])).toEqual([[`${prd.number}/001`, 120, prd.lines[0].batch], [`${prd.number}/002`, 120, prd.lines[0].batch], [`${prd.number}/003`, 60, prd.lines[0].batch]]);
    expect((await inT((ctx) => receipts().get(ctx, prd.id))).packs).toEqual({ count: 3, held: 0 });
    // Still in QC: nothing usable to hold
    expect(await refusal(inT((ctx) => packs().hold(ctx, made.packs[0].id, 'corner crushed in the stack')))).toMatch(/^.+\/001: 120 pieces to hold, 0 usable of batch .+ \(still in QC, already held, or gone out\)$/);
    await inT((ctx) => qc().decide(ctx, prd.id, { lines: [{ lineNo: 1, accepted: 300, rejected: 0 }] }));
    expect(await refusal(inT((ctx) => packs().hold(ctx, made.packs[0].id, 'no')))).toBe('Say why the pack is held (at least 5 characters)');
    const held = await inT((ctx) => packs().hold(ctx, made.packs[0].id, 'corner crushed in the stack'));
    expect([held.held, held.holdReason, held.heldBy]).toEqual([true, 'corner crushed in the stack', expect.any(String)]);
    expect(await fgOf(orderId)).toEqual([{ stock_type: 'blocked', quantity: 120 }, { stock_type: 'unrestricted', quantity: 180 }]);
    // Dispatch takes only what is released; the packs are not recorded again, nor held twice
    expect(await refusal(dispatchOf(orderId, 181))).toMatch(/at most 180 more can go/);
    expect(await refusal(inT((ctx) => packs().record(ctx, prd.id, { perPack: 100 })))).toBe(`${prd.number}/001 is held: release it before the packs are recorded again`);
    expect(await refusal(inT((ctx) => packs().hold(ctx, made.packs[0].id, 'again and again')))).toBe(`${prd.number}/001 is already held: corner crushed in the stack`);
    expect((await inT((ctx) => packs().held(ctx, [t.ahd]))).map((p) => p.code)).toEqual([`${prd.number}/001`]);
    // Released over the API (production's right): usable again, and dispatch takes it
    const L = '/compat/admin/fg-packs';
    expect((await http().post(`${L}/${legacyId(made.packs[0].id)}/release`).set(as('store')).send({})).status).toBe(403);
    const back = (await http().post(`${L}/${legacyId(made.packs[0].id)}/release`).set(as('planner')).send({ note: 'checked: only the outer box' }).expect(200)).body;
    expect([back.message, back.data.held, back.data.holds]).toEqual([`${prd.number}/001 released: usable again`, false, 1]);
    expect(await fgOf(orderId)).toEqual([{ stock_type: 'unrestricted', quantity: 300 }]);
    expect((await http().get(`${L}/of-receipt/${legacyId(prd.id)}`).set(as('planner')).expect(200)).body.data.packs.map((p: { code: string; held: boolean }) => [p.code, p.held])).toEqual([[`${prd.number}/001`, false], [`${prd.number}/002`, false], [`${prd.number}/003`, false]]);
    await dispatchOf(orderId, 300);
  });

  test('F7: a job the move brought finished is completed; its pieces still to go come once as opening finished goods stock, and go from there', async () => {
    // A rebuilt job (one with a Production Receipt) brings its own pieces in: never counted here
    const { o: rebuilt } = await received();
    const o = await order({ quantity: 1000 });
    const moved = await cardFor(o);
    await setStatus(moved.card.id, 'completed');
    // No stock yet: nothing goes
    expect(await refusal(dispatchOf(o.order.id, 100))).toBe(`Line 1: ${o.order.number}: nothing is produced for it yet`);
    const opening = () => inT((ctx) => app.get(FinishedGoodsOpeningService).openMoved(ctx));
    const first = await opening();
    expect(first.posted.map((p) => [p.orderNumber, p.quantity])).toEqual([[o.order.number, 1000]]);
    expect(await fgOf(o.order.id)).toEqual([{ stock_type: 'unrestricted', quantity: 1000 }]);
    // Once per order: again, nothing more comes in
    await opening();
    expect(await fgOf(o.order.id)).toEqual([{ stock_type: 'unrestricted', quantity: 1000 }]);
    const sent = await dispatchOf(o.order.id, 400);
    expect(sent.materialDocId).toEqual(expect.any(String));
    expect(await fgOf(o.order.id)).toEqual([{ stock_type: 'unrestricted', quantity: 600 }]);
    expect(first.posted.map((p) => p.orderNumber)).not.toContain(rebuilt.order.number);
  });

  // ── F8: Return leftovers and Close (ERPNext: Return Components, Close) ──
  const docStatus = (id: string) => owner.query('select status from documents where id = $1', [id]).then((r) => r.rows[0].status as string);
  const docStatusRow = (id: string) => owner.query('select status, number from documents where id = $1', [id]).then((r) => r.rows[0] as { status: string; number: string });
  const finals = async (ops: { id: string }[]) => {
    const tear = await reason('TEAR', 'Paper tear');
    const setup = await reason('SETUP', 'Make-ready sheets');
    for (const o of ops) await enter(o.id, { good: 0, final: true, notAccountedReasonId: setup.id, overWasteReasonId: tear.id });
  };

  test('F8: what is left in its work in process goes back, on the issue slip it came on, its MR line asking it again; only paper its steps did not take (owner 2026-12-12: printed sheets were going back as blank)', async () => {
    const j = await runningJob(100);
    const [sheeting, printing, packing] = j.ops;
    // The cutter took 80 of the 100 sheets issued: 20 are still blank
    await enter(sheeting.id, { good: 80 });
    await enter(printing.id, { good: 160 });
    await enter(packing.id, { good: 200 });
    expect(await inT((ctx) => opcs().paperUse(ctx, j.card.id))).toMatchObject({ issued: 100, taken: 80, blank: 20 });
    // On its issue slip: never a sheet more than is blank
    const slip = (await owner.query("select i.id from material_issues i join documents d on d.id = i.id where i.mr_id = $1 and d.status = 'issued'", [j.mr.id])).rows[0] as { id: string };
    const line = (await inT((ctx) => slips().get(ctx, slip.id))).lines[0];
    expect(await refusal(inT((ctx) => slips().recordReturn(ctx, slip.id, { lines: [{ lineId: line.id, quantity: 21, reason: 'not needed now' }] })))).toMatch(/only 20 Sheets are still unused in the job's work in process \(21 back\): its steps used 80 of the 100 issued/);
    // A receipt uses only what the steps took: the blank sheets stay
    const row = (await inT((ctx) => receipts().finishForm(ctx, j.card.id))).rows[0];
    await inT((ctx) => receipts().finish(ctx, j.card.id, { lines: [{ sobId: row.sobId, orderId: row.orderId, quantity: 200 }], final: true }));
    expect(await wipQty(j.card.id)).toBe(20);
    expect(await refusal(inT((ctx) => jobs().returnLeftovers(ctx, j.card.id, { reason: 'no' })))).toMatch(/give the reason for the return/i);
    const done = await inT((ctx) => jobs().returnLeftovers(ctx, j.card.id, { reason: 'job done, sheets not needed' }));
    expect(await wipQty(j.card.id)).toBe(0);
    expect(done.returned.flatMap((r) => r.lines.map((l) => l.quantity))).toEqual([20]);
    const paper = (await inT((ctx) => mrs().get(ctx, j.mr.id))).lines.find((l: { itemId: string }) => l.itemId === t.paper) as { issuedQty: number };
    expect(paper.issuedQty).toBeCloseTo(80, 3);
    expect(await refusal(inT((ctx) => jobs().returnLeftovers(ctx, j.card.id, { reason: 'once more please' })))).toBe('Nothing is left in its work in process');
  });

  test('F8: leftovers of a job still running: only the blank sheets go back; printed ones stay for its receipt', async () => {
    const { card } = await ranJob(300);
    const row = (await inT((ctx) => receipts().finishForm(ctx, card.id))).rows[0];
    await inT((ctx) => receipts().finish(ctx, card.id, { lines: [{ sobId: row.sobId, orderId: row.orderId, quantity: 300 }] }));
    expect(await wipQty(card.id)).toBeGreaterThan(0);
    // All 100 sheets were cut: none is blank, so none goes back
    expect(await refusal(inT((ctx) => jobs().returnLeftovers(ctx, card.id, { reason: 'job closed short, sheets not needed' })))).toMatch(/^Nothing unused is left in its work in process: the [\d.]+ in it were used at its steps$/);
  });

  test('F8: Close is refused while a step is in progress, pieces are not received or wait for QC; a completed job is done (no Close); its MR holds freed at completion and held again when its receipt is cancelled', async () => {
    const { card, mr, ops } = await ranJob(300);
    const check = await inT((ctx) => jobs().closeCheck(ctx, card.id));
    expect(check.blocks.join(' | ')).toMatch(/are in progress, not completed.*Its last step gave pieces not received yet/);
    expect(check.blocks.join(' | ')).not.toMatch(/Its work in process still holds/);
    expect(await refusal(inT((ctx) => jobs().close(ctx, card.id, { reason: 'client took what was made' })))).toMatch(new RegExp(`^${card.number} can't be closed\\. `));
    await finals(ops);
    const row = (await inT((ctx) => receipts().finishForm(ctx, card.id))).rows[0];
    expect(await docStatus(mr.id)).toBe('approved');
    const prd = await inT((ctx) => receipts().finish(ctx, card.id, { lines: [{ sobId: row.sobId, orderId: row.orderId, quantity: 300 }], final: true }));
    // Completed: done; what its MR held is freed (ERPNext: the reservation released at Completed)
    const done = await inT((ctx) => jobs().job(ctx, card.id));
    expect([done.status, done.processLoss, !!done.actualStart, !!done.actualEnd]).toEqual(['completed', row.productionQty - 300, true, true]);
    expect(await docStatus(mr.id)).toBe('closed');
    // Owner 2026-12-14: a completed job is closed after its closing check; its FG QC first
    expect((await inT((ctx) => jobs().closeCheck(ctx, card.id))).blocks).toEqual([`${prd.number} waits for its QC: inspect it first (FG Quality Checks)`]);
    expect(await refusal(inT((ctx) => jobs().close(ctx, card.id, {})))).toMatch(/waits for its QC: inspect it first/);
    // Its receipt cancelled: in process again, the MR holds again
    await inT((ctx) => receipts().cancel(ctx, prd.id, 'counted twice on the floor'));
    expect([(await inT((ctx) => jobs().job(ctx, card.id))).status, await docStatus(mr.id)]).toEqual(['in_process', 'approved']);
  });

  test('closure after Final QC (owner 2026-12-14, the flowchart: FG Receipt → Final QC → Available FG → Material Reconciliation → Job Closure Validation → Closed): a completed job closes once its pieces are inspected, no pack held, no rejected piece still blocked; no why asked; frozen; re-opened to completed', async () => {
    await quarantine();
    const crushed = await inT((ctx) => app.get(ReasonsService).create(ctx, { kind: 'qc_reject', code: 'CRUSH2', label: 'Crushed in the stack' } as never));
    const { card, prd, o } = await received();
    expect((await inT((ctx) => jobs().job(ctx, card.id))).status).toBe('completed');
    await inT((ctx) => qc().decide(ctx, prd.id, { lines: [{ lineNo: 1, accepted: 290, rejected: 10, rejectReasonId: crushed.id }] }));
    // A pack held, and the 10 rejected still blocked in quarantine: both stop the close, said apart
    const made = await inT((ctx) => app.get(FgPackService).record(ctx, prd.id, { perPack: 100 }));
    await inT((ctx) => app.get(FgPackService).hold(ctx, made.packs[0].id, 'corner crushed in the stack'));
    expect((await inT((ctx) => jobs().closeCheck(ctx, card.id))).blocks).toEqual([
      `Pack ${prd.number}/001 is on hold: release it or take its pieces out of stock first (Production Receipt › Packs)`,
      '10 of its finished pieces are blocked (rejected by FG QC): rework, write off or release them first (Finished Goods Stock)',
    ]);
    expect(await refusal(inT((ctx) => jobs().close(ctx, card.id, {})))).toMatch(new RegExp(`^${card.number} can't be closed\\. Pack `));
    await inT((ctx) => app.get(FgPackService).release(ctx, made.packs[0].id, 'checked: only the outer box'));
    const lot = (await owner.query(`select b.item_id, b.storage_location_id, b.batch from stock_balances b join storage_locations l on l.id = b.storage_location_id where l.kind = 'quarantine' and b.special_ref = $1 and b.quantity > 0`, [o.order.id])).rows[0];
    await inT((ctx) => app.get(FgStockService).move(ctx, { kind: 'release', lot: { itemId: lot.item_id, storageLocationId: lot.storage_location_id, batch: lot.batch, stockType: 'blocked', orderId: o.order.id }, quantity: 10, note: 'second look: only the wrapper was torn' }));
    expect((await inT((ctx) => jobs().closeCheck(ctx, card.id))).blocks).toEqual([]);
    // Closed without a why: the frozen figures, from completed
    const closed = await inT((ctx) => jobs().close(ctx, card.id, {}));
    expect([closed.status, closed.closure?.fromStatus, closed.closure?.reason, closed.closure?.figures]).toEqual(['closed', 'completed', 'Finished: received, checked and settled', expect.objectContaining({ received: 300, accepted: 290, rejected: 10 })]);
    // Over the screens' API a closed job says so; re-opened where allowed, it is completed again
    await inT((ctx) => app.get(SettingsService).set(ctx, REOPEN_CLOSED, true));
    const back = await inT((ctx) => jobs().reopenClosed(ctx, card.id, { reason: 'closed on the wrong job' }));
    expect(back.status).toBe('completed');
    expect((await inT((ctx) => jobs().close(ctx, card.id, { reason: 'checked once more, all fine' }))).status).toBe('closed');
  });

  test('a job closed with an Ask more material MR not approved yet: Close says it cancels it, and does (owner 2026-12-22: a closed job takes no more material)', async () => {
    await quarantine();
    const j = await ranJob(300);
    const asked = await inT(async (ctx) => opcs().askMaterial(ctx, await who('admin'), j.ops[0].id, { itemId: t.paper, quantity: 50, why: 'Machine fault: the feeder jammed' }));
    expect(asked.mr.status).toBe('draft');
    const row = (await inT((ctx) => receipts().finishForm(ctx, j.card.id))).rows[0];
    const prd = await inT((ctx) => receipts().finish(ctx, j.card.id, { lines: [{ sobId: row.sobId, orderId: row.orderId, quantity: 300 }], final: true }));
    await inT((ctx) => qc().decide(ctx, prd.id, { lines: [{ lineNo: 1, accepted: 300, rejected: 0 }] }));
    const check = await inT((ctx) => jobs().closeCheck(ctx, j.card.id));
    expect([check.blocks, check.cancelsMrs]).toEqual([[], [asked.mr.number]]);
    expect((await inT((ctx) => jobs().close(ctx, j.card.id, {}))).status).toBe('closed');
    expect(await docStatus(asked.mr.id)).toBe('cancelled');
  });

  test('W1: the last receipt short of the job books what is short as its process loss', async () => {
    const { card, ops } = await ranJob(300);
    await finals(ops);
    const row = (await inT((ctx) => receipts().finishForm(ctx, card.id))).rows[0];
    await inT((ctx) => receipts().finish(ctx, card.id, { lines: [{ sobId: row.sobId, orderId: row.orderId, quantity: 250 }], final: true }));
    const done = await inT((ctx) => jobs().job(ctx, card.id));
    expect([done.status, done.received, done.processLoss]).toEqual(['completed', 250, row.productionQty - 250]);
  });

  test('W6: a receipt carries each step\'s time in the share of its output received; the last carries what is left; together they carry all of it', async () => {
    await owner.query('update machines set cost_per_hour = 600 where id = $1', [t.machine]);
    const { card, ops } = await ranJob(300);
    const row = (await inT((ctx) => receipts().finishForm(ctx, card.id))).rows[0];
    const first = await inT((ctx) => receipts().finish(ctx, card.id, { lines: [{ sobId: row.sobId, orderId: row.orderId, quantity: 100 }] }));
    const { rows: [{ total }] } = await owner.query(`select coalesce(sum((coalesce(e.make_ready_minutes, 0) + coalesce(e.running_minutes, 0)) / 60.0 * (coalesce(m.cost_per_hour, 0) + coalesce(m.labour_rate_per_hour, 0) * greatest(coalesce(m.crew_size, 1), 1))), 0) as total
      from operation_card_rows e join operation_cards o on o.id = e.card_id left join machines m on m.id = coalesce(e.machine_id, o.machine_id) where o.card_id = $1 and e.reversed_at is null`, [card.id]);
    const { rows: charged } = await owner.query(`select opc_id, pieces, cost from production_receipt_operations where receipt_id = $1`, [first.id]);
    expect(charged.length).toBeGreaterThan(0);
    expect(charged.every((c: { pieces: string }) => Number(c.pieces) <= 100)).toBe(true);
    const { rows: [{ operating_cost: firstCost }] } = await owner.query('select operating_cost from production_receipts where id = $1', [first.id]);
    expect(Number(firstCost)).toBeCloseTo(charged.reduce((t: number, c: { cost: string }) => t + Number(c.cost), 0), 2);
    // A third of the pieces carries no more than the steps' whole time
    expect(Number(firstCost)).toBeLessThan(Number(total));
    await finals(ops);
    const last = await inT((ctx) => receipts().finish(ctx, card.id, { lines: [{ sobId: row.sobId, orderId: row.orderId, quantity: 200 }], final: true }));
    const { rows: [{ sum }] } = await owner.query(`select coalesce(sum(o.cost), 0) as sum from production_receipt_operations o where o.receipt_id in ($1, $2)`, [first.id, last.id]);
    expect(Number(sum)).toBeCloseTo(Number(total), 2);
  });

  test('W5: a stopped job frees what its MR holds; opened again, it holds again', async () => {
    const j = await runningJob(10);
    expect(await docStatus(j.mr.id)).toBe('approved');
    const stopped = await inT((ctx) => jobs().stop(ctx, j.card.id, { reason: 'client payment pending' }));
    expect([stopped.status, await docStatus(j.mr.id)]).toEqual(['stopped', 'closed']);
    // A stopped job takes nothing: no leftovers back, no receipt cancelled
    expect(await refusal(inT((ctx) => jobs().returnLeftovers(ctx, j.card.id, { reason: 'not needed now' })))).toMatch(/is stopped: its leftovers go back while it is in process, completed or closed/);
    const back = await inT((ctx) => jobs().reopen(ctx, j.card.id));
    expect([back.status, await docStatus(j.mr.id)]).toEqual(['in_process', 'approved']);
  });

  test('a stopped job keeps only the goods bought and received for it; opened again, it holds all it held (owner 2026-11-17)', async () => {
    const j = await runningJob(10);
    const line = j.mr.lines.find((l: { itemId: string }) => l.itemId === t.paper) as { id: string };
    // 40 sheets of its paper came on a PO bought for its line (after the 10 issued from stock)
    const supplier = await inT((ctx) => app.get(SuppliersService).create(ctx, { name: 'Shree Paper Mart', gstin: gstin('24AABCP4321D1Z'), city: 'Ahmedabad', itemTypes: ['paper'] } as never));
    const due = new Date(Date.now() + 5 * 864e5).toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' });
    const draft = await inT((ctx) => app.get(DirectPoService).create(ctx, undefined, { supplierId: supplier.id, plantId: t.ahd, deliveryDate: due, modeOfTransport: 'road', lines: [{ itemId: t.paper, quantity: 40, rate: 4, gstPercent: 12 }] } as never));
    await owner.query('update po_lines set mr_line_id = $1 where po_id = $2', [line.id, draft.id]);
    const po = await inT(async (ctx) => app.get(PoService).send(ctx, draft.id, 'manual', await who('admin')));
    await inT((ctx) => app.get(PoService).receive(ctx, po.id, [{ lineId: po.lines[0].id, quantity: 40 }], 'GRN accepted at QC'));
    const held = async () => inT(async (ctx) => {
      const a = await app.get(ReservationService).allocation(ctx, t.paper, t.ahd);
      return { mine: a.reserved.get(line.id) ?? 0, free: a.free, onHand: a.onHand };
    });
    const before = await held();
    expect(before.mine).toBe(before.onHand);
    await inT((ctx) => jobs().stop(ctx, j.card.id, { reason: 'client payment pending' }), 'planner');
    expect(await docStatus(j.mr.id)).toBe('closed');
    // Stopped: its own 40 stay with it, the rest is free for other jobs
    expect(await held()).toEqual({ mine: 40, free: before.onHand - 40, onHand: before.onHand });
    // In the MR's hold history (owner 2026-11-17), by who stopped it and why
    const [{ name: paper }] = (await owner.query('select name from items where id = $1', [t.paper])).rows;
    const n = (x: number) => x.toLocaleString('en-IN');
    const log = async () => (await owner.query(`select user_id, reason, meta from change_log where doc_id = $1 and kind = 'hold' order by seq`, [j.mr.id])).rows.filter((r) => r.meta.hold.lineId === line.id);
    expect((await log()).at(-1)).toMatchObject({
      user_id: t.users.planner.id, reason: 'client payment pending',
      meta: { text: `freed when ${j.card.number} stopped: ${n(before.mine - 40)} Sheets of ${paper} back to free stock; keeps its own 40`, hold: { cause: 'freed', held: 40, own: 40, before: { held: before.mine } } },
    });
    await inT((ctx) => jobs().reopen(ctx, j.card.id));
    expect(await held()).toEqual(before);
    expect((await log()).at(-1).meta).toMatchObject({ text: `held again when ${j.card.number} went on again: ${n(before.mine)} Sheets of ${paper}; 0 short; 40 its own`, hold: { cause: 'restored', held: before.mine } });
    // On the job's own timeline too, its MR named
    const timeline = await inT((ctx) => app.get(TimelineService).of(ctx, j.card.id));
    const mrNumber = (await docStatusRow(j.mr.id)).number;
    expect(timeline.filter((e) => e.kind === 'event' && e.action === 'hold').map((e) => e.text)).toEqual(expect.arrayContaining([
      `freed when ${j.card.number} stopped: ${n(before.mine - 40)} Sheets of ${paper} back to free stock; keeps its own 40 (${mrNumber})`,
      `held again when ${j.card.number} went on again: ${n(before.mine)} Sheets of ${paper}; 0 short; 40 its own (${mrNumber})`,
    ]));
  });

  test('a job short because stock it held was lost says why in its check (owner 2026-11-17, gap 7): a batch expired, said by the system at the next posting of the item, on the MR and the job', async () => {
    const j = await openJob({ stocked: false });
    const line = j.mr.lines.find((l: { itemId: string }) => l.itemId === t.paper) as { id: string; quantity: number };
    for (const l of j.mr.lines) if (l.itemId !== t.paper) await stock(l.itemId, l.quantity);
    const inDays = (d: number) => new Date(Date.now() + d * 864e5).toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' });
    await inT((ctx) => app.get(StockLedgerService).post(ctx, { lines: [{ movementType: 'opening', itemId: t.paper, storageLocationId: t.store, quantity: line.quantity, rate: 1, batch: 'P-9', expiryDate: inDays(30) }] }));
    const detail = async () => (await inT((ctx) => jobs().check(ctx, j.card.id))).items.find((i) => i.key === 'materials')?.detail;
    expect(await detail()).toBe('Everything held for this job');
    // The batch's date passes (yesterday): the check says why at once, from the batch
    const yesterday = inDays(-1);
    await owner.query(`update stock_batches set expiry_date = $1 where batch = 'P-9'`, [yesterday]);
    const [{ name: paper }] = (await owner.query('select name from items where id = $1', [t.paper])).rows;
    const [y, m, d] = yesterday.split('-');
    const on = `${Number(d)} ${['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'][Number(m) - 1]} ${y}`;
    const n = (x: number) => x.toLocaleString('en-IN');
    expect(await detail()).toBe(`Short: ${paper} ${n(line.quantity)} Sheets (batch P-9 expired on ${on})`);
    expect(await owner.query(`select 1 from change_log where kind = 'hold' and meta->'hold'->>'cause' = 'lost'`).then((r) => r.rowCount)).toBe(0);
    // The next posting of the paper: the history says the loss first (by the system), then what the posting gave
    await stock(t.paper, 100);
    const log = (await owner.query(`select user_id, meta from change_log where doc_id = $1 and kind = 'hold' order by seq`, [j.mr.id])).rows.filter((r) => r.meta.hold.lineId === line.id);
    expect(log.slice(-2).map((r) => [r.user_id, r.meta.text])).toEqual([
      [null, `found batch P-9 expired on ${on}: ${n(line.quantity)} Sheets of ${paper} lost; holds 0; ${n(line.quantity)} short`],
      [t.users.admin.id, `posted a stock movement: 100 Sheets of ${paper} came to this line; holds 100; ${n(line.quantity - 100)} short`],
    ]);
    expect(await detail()).toBe(`Short: ${paper} ${n(line.quantity - 100)} Sheets (${n(line.quantity)} Sheets lost: batch P-9 expired on ${on})`);
    // Said once: the next posting says no loss again
    await stock(t.paper, 1);
    expect(await owner.query(`select 1 from change_log where kind = 'hold' and meta->'hold'->>'cause' = 'lost'`).then((r) => r.rowCount)).toBe(1);
    // The job's timeline shows the MR's entries (who: the system)
    const timeline = await inT((ctx) => app.get(TimelineService).of(ctx, j.card.id));
    expect(timeline.find((e) => e.text?.startsWith('found batch P-9'))).toMatchObject({ kind: 'event', by: null });
  });

  test('F8: a job closed short with material still in its work in process: its leftovers go back after the close (ERPNext: Return Components); a closed job is re-opened only where the plant allows it', async () => {
    const j = await runningJob(100);
    // The setting on (the default, owner 2026-12-13): the close waits for the leftovers to go back, saying what and where
    await inT((ctx) => app.get(SettingsService).set(ctx, CLOSE_NEEDS_LEFTOVERS_BACK, true));
    expect((await inT((ctx) => jobs().closeCheck(ctx, j.card.id))).blocks).toEqual([expect.stringMatching(/^Its work in process still holds 100 Sheets Art Card.* at .+: send them back first \(Status › Return Components\)$/)]);
    await inT((ctx) => app.get(SettingsService).set(ctx, CLOSE_NEEDS_LEFTOVERS_BACK, false));
    const check = await inT((ctx) => jobs().closeCheck(ctx, j.card.id));
    expect([check.blocks, check.leftovers]).toEqual([[], [expect.stringMatching(/^100 Sheets Art Card/)]]);
    const closed = await inT((ctx) => jobs().close(ctx, j.card.id, { reason: 'order cut by the client' }));
    expect([closed.status, closed.operations.map((o) => o.status)]).toEqual(['closed', ['cancelled', 'cancelled', 'cancelled']]);
    expect(await docStatus(j.mr.id)).toBe('closed');
    const frozen = (await inT((ctx) => jobs().job(ctx, j.card.id))).closure?.figures;
    const back = await inT((ctx) => jobs().returnLeftovers(ctx, j.card.id, { reason: 'order cut by the client' }));
    expect(back.closure?.figures.materialReturned).toBeCloseTo(back.closure?.figures.materialIssued as number, 2);
    // Only the material that went back changes on a closed job: its pieces stay as they stood at the close
    const pieces = (f?: { toMake: number; received: number; accepted: number; rejected: number; materialIssued: number }) => f && [f.toMake, f.received, f.accepted, f.rejected, f.materialIssued];
    expect(pieces(back.closure?.figures)).toEqual(pieces(frozen));
    expect(await docStatus(j.mr.id)).toBe('closed');
    expect(await refusal(inT((ctx) => jobs().reopenClosed(ctx, j.card.id, { reason: 'the client wants it after all' })))).toMatch(/a closed job is not re-opened\. The setting Re-open closed jobs/);
    await inT((ctx) => app.get(SettingsService).set(ctx, REOPEN_CLOSED, true));
    const again = await inT((ctx) => jobs().reopenClosed(ctx, j.card.id, { reason: 'the client wants it after all' }));
    expect([again.status, again.operations.map((o) => o.status)]).toEqual(['stopped', ['open', 'open', 'open']]);
    // Everything went back: nothing is out with it, so it is not started again
    expect((await inT((ctx) => jobs().reopen(ctx, j.card.id))).status).toBe('not_started');
  });

  test('the floor confirms what arrived (owner 2026-12-13, the workflow PDF: "receiver confirms actual qty; short handover posts only what arrived and leaves the rest open")', async () => {
    await inT((ctx) => app.get(SettingsService).set(ctx, ISSUE_RECEIVER_CONFIRMS, true));
    try {
      const j = await openJob();
      await inT((ctx) => jobs().submit(ctx, j.card.id));
      const slip = await issueOf(j.mr.id, t.paper, 100);
      expect([slip.status, slip.needsReceipt, slip.waitingReceipt]).toEqual(['issued', true, true]);
      const sheeting = (await inT((ctx) => jobs().job(ctx, j.card.id))).operations[0];
      // Not taken until the floor says it arrived
      expect(await refusal(enter(sheeting.id, { good: 10 }))).toBe(`${sheeting.number} (Sheeting) can't start yet: its paper on ${slip.number} (100 sheets) waits for the floor to confirm it arrived (the Material Issue: Confirm receipt)`);
      const line = slip.lines[0];
      expect(await refusal(inT((ctx) => slips().receive(ctx, slip.id, { lines: [{ lineId: line.id, quantity: 101 }] })))).toMatch(/101 Sheets arrived is more than the 100 issued$/);
      expect(await refusal(inT((ctx) => slips().receive(ctx, slip.id, { lines: [{ lineId: line.id, quantity: 90 }] })))).toBe('Say what happened to what did not arrive (at least 5 characters)');
      const got = await inT((ctx) => slips().receive(ctx, slip.id, { note: '10 torn in the trolley', lines: [{ lineId: line.id, quantity: 90 }] }));
      expect([got.status, got.waitingReceipt, got.lines[0].receivedQty, got.lines[0].returnedQty, got.lines[0].outQty, got.receiveNote]).toEqual(['partially_returned', false, 90, 10, 90, '10 torn in the trolley']);
      expect(got.returns[0].reason).toBe('did not arrive on the floor: 10 torn in the trolley');
      // The rest stays open on the MR; the job's work in process has what arrived
      expect((await inT((ctx) => mrs().get(ctx, j.mr.id))).lines.find((l: { itemId: string }) => l.itemId === t.paper)?.issuedQty).toBe(90);
      expect((await lotsOf(t.paper)).filter((l) => l.kind === 'wip').reduce((n, l) => n + l.quantity, 0)).toBe(90);
      expect(await refusal(inT((ctx) => slips().receive(ctx, slip.id, {})))).toBe(`${slip.number} is partially returned: only an issued slip is received`);
      await enter(sheeting.id, { good: 10 });
      // The rest issued on a new slip, confirmed in full over the API (production's right)
      const rest = await issueOf(j.mr.id, t.paper, 10);
      const confirmed = (await http().post(`/compat/admin/inventory/material-issue/${legacyId(rest.id)}/receive`).set(as('planner')).send({}).expect(200)).body.data;
      expect([confirmed.waitingReceipt, confirmed.items[0].receivedQty, confirmed.receivedBy?.name]).toEqual([false, 10, expect.any(String)]);
    } finally {
      await inT((ctx) => app.get(SettingsService).set(ctx, ISSUE_RECEIVER_CONFIRMS, false));
    }
    // Off: a slip is posted to the floor at once, nothing to confirm
    const k = await openJob();
    await inT((ctx) => jobs().submit(ctx, k.card.id));
    const plain = await issueOf(k.mr.id, t.paper, 100);
    expect([plain.needsReceipt, plain.waitingReceipt]).toEqual([false, false]);
    expect(await refusal(inT((ctx) => slips().receive(ctx, plain.id, {})))).toBe(`${plain.number} was posted to the floor at once: nothing to confirm`);
  });

  test('a job closes only once its unused material went back (owner 2026-12-13, the workflow PDF\'s "close with 2 kg still on the floor"): the blank sheets are returned while it is in process, then it closes', async () => {
    await inT((ctx) => app.get(SettingsService).set(ctx, CLOSE_NEEDS_LEFTOVERS_BACK, true));
    const j = await runningJob(100);
    const [sheeting, printing] = j.ops;
    await enter(sheeting.id, { good: 55, waste: [{ phase: 'running', quantity: 5 }], final: true });
    await enter(printing.id, { good: 110, final: true });
    expect(await refusal(inT((ctx) => jobs().close(ctx, j.card.id, { reason: 'order cut by the client' })))).toMatch(/can't be closed\. Its work in process still holds 40 Sheets Art Card.*: send them back first/);
    const back = await inT((ctx) => jobs().returnLeftovers(ctx, j.card.id, { reason: 'order cut by the client' }));
    expect(back.returned.flatMap((r) => r.lines.map((l) => l.quantity))).toEqual([40]);
    expect((await inT((ctx) => jobs().closeCheck(ctx, j.card.id))).blocks).toEqual([]);
    expect((await inT((ctx) => jobs().close(ctx, j.card.id, { reason: 'order cut by the client' }))).status).toBe('closed');
    expect(await wipQty(j.card.id)).toBe(0);
  });

  test('F8: a close uses the sheets its steps printed or wasted; only the blank ones are left to go back; a re-open puts them back; no entry is reversed on a job not in process (owner 2026-12-12)', async () => {
    const j = await runningJob(100);
    const [sheeting, printing] = j.ops;
    await enter(sheeting.id, { good: 55, waste: [{ phase: 'running', quantity: 5 }], final: true });
    await enter(printing.id, { good: 110, final: true });
    const check = await inT((ctx) => jobs().closeCheck(ctx, j.card.id));
    expect([check.blocks, check.leftovers]).toEqual([[], [expect.stringMatching(/^40 Sheets Art Card/)]]);
    await inT((ctx) => jobs().close(ctx, j.card.id, { reason: 'order cut by the client' }));
    expect(await wipQty(j.card.id)).toBe(40);
    expect(await refusal(inT((ctx) => opcs().reverseLast(ctx, printing.id, 'wrong count typed')))).toMatch(/is closed: an entry is reversed only while the job is in process/);
    const back = await inT((ctx) => jobs().returnLeftovers(ctx, j.card.id, { reason: 'order cut by the client' }));
    expect(back.returned.flatMap((r) => r.lines.map((l) => l.quantity))).toEqual([40]);
    expect(await wipQty(j.card.id)).toBe(0);
    await inT((ctx) => app.get(SettingsService).set(ctx, REOPEN_CLOSED, true));
    await inT((ctx) => jobs().reopenClosed(ctx, j.card.id, { reason: 'the client wants it after all' }));
    // The 60 its steps took are in its work in process again
    expect(await wipQty(j.card.id)).toBe(60);
  });

  test('F8: over the screens\' API: the close check, close, return leftovers after it, and re-open where allowed; the rights', async () => {
    const j = await runningJob(100);
    const P = '/compat/admin/production-jobs';
    const id = legacyId(j.card.id);
    expect((await http().get(`${P}/${id}/close-check`).set(as('planner'))).body.data.blocks).toEqual([]);
    const closed = await http().post(`${P}/${id}/close`).set(as('planner')).send({ reason: 'order cut by the client' });
    expect([closed.status, closed.body.message, closed.body.data.status]).toEqual([200, `${j.card.number} closed`, 'closed']);
    expect((await http().post(`${P}/${id}/return-leftovers`).set(as('store')).send({ reason: 'not needed now' })).status).toBe(403);
    // A return posts stock (STOCK-10): the Job Card right alone is not enough, the store's right to post stock is asked too
    const refused = await http().post(`${P}/${id}/return-leftovers`).set(as('planner')).send({ reason: 'not needed now' });
    expect([refused.status, refused.body.message]).toEqual([403, 'You do not have permission for this action']);
    const back = await http().post(`${P}/${id}/return-leftovers`).set(as('admin')).send({ reason: 'not needed now' });
    expect([back.status, back.body.message]).toEqual([200, expect.stringMatching(/: 1 item back from its work in process \(MI-/)]);
    expect((await http().get(`${P}?status=closed`).set(as('planner'))).body.data.data.map((r: { number: string }) => r.number)).toContain(j.card.number);
    expect((await http().post(`${P}/${id}/reopen-closed`).set(as('planner')).send({ reason: 'client wants it again' })).status).toBe(409);
    await inT((ctx) => app.get(SettingsService).set(ctx, REOPEN_CLOSED, true));
    const again = await http().post(`${P}/${id}/reopen-closed`).set(as('planner')).send({ reason: 'client wants it again' });
    expect([again.status, again.body.message]).toEqual([200, `${j.card.number} re-opened: stopped`]);
  });

  // ── F9: Downtime Entry (ERPNext: Downtime Entry and Downtime Analysis) ──
  const downtime = () => app.get(DowntimeService);
  const downReason = (code: string, label: string, needsNote = false) => inT((ctx) => app.get(ReasonsService).create(ctx, { kind: 'downtime', code, label, needsNote } as never));
  const ago = (minutes: number) => new Date(Date.now() - minutes * 60000).toISOString();

  test('F9: a downtime runs until it is ended; a machine is never down twice at once; nothing ends in the future; no note asked (owner 2026-12-03)', async () => {
    const power = await downReason('POWER', 'Power cut');
    const breakdown = await downReason('BREAKDOWN', 'Machine breakdown', true);
    const enter = (input: Record<string, unknown>) => inT((ctx) => downtime().create(ctx, { plantId: t.ahd, machineId: t.machine, reasonId: power.id, ...input }));
    expect(await refusal(enter({ machineId: undefined, from: ago(90) }))).toBe('Choose the machine that stopped');
    expect(await refusal(enter({ from: ago(-30) }))).toMatch(/From is in the future/);
    expect(await refusal(enter({ from: ago(90), to: ago(-30) }))).toMatch(/To is in the future: leave it empty while the machine is still down/);
    expect(await refusal(enter({ from: ago(90), to: ago(95) }))).toBe('To is not after From');
    // Owner 2026-12-03: no note asked (a reason that used to ask one takes the entry without it)
    const quiet = await enter({ reasonId: breakdown.id, from: ago(200), to: ago(190) });
    expect([quiet.status, quiet.note]).toEqual(['ended', null]);
    const run = await enter({ from: ago(90) });
    expect([run.number, run.status, run.to, run.minutes]).toEqual([expect.stringMatching(/^DTE-\d{4}-\d{4}$/), 'running', null, 90]);
    expect(await refusal(enter({ from: ago(60), to: ago(30) }))).toBe(`Heidelberg CD 102 is already down then: ${run.number} (still running: end it first)`);
    const ended = await inT((ctx) => downtime().end(ctx, run.id, { to: ago(30) }));
    expect([ended.status, ended.minutes]).toEqual(['ended', 60]);
    expect(await refusal(enter({ from: ago(40), to: ago(20) }))).toBe(`Heidelberg CD 102 is already down then: ${run.number}`);
    const next = await enter({ reasonId: breakdown.id, from: ago(20), to: ago(10), note: 'gripper bar jammed' });
    expect([next.status, next.minutes, next.reason]).toEqual(['ended', 10, 'Machine breakdown']);
    expect(await refusal(inT((ctx) => downtime().update(ctx, run.id, { to: null })))).toMatch(/is ended: its end can be changed, not taken off/);
    // Cancelled with a reason: its time is free again
    await inT((ctx) => downtime().cancel(ctx, run.id, 'entered on the wrong machine'));
    expect((await enter({ from: ago(40), to: ago(25) })).status).toBe('ended');
  });

  test('F9: Downtime Analysis: minutes by machine and reason; an entry across the edge counts only its part; a cancelled one none. An Operation Card\'s downtime is on its page', async () => {
    const power = await downReason('POWER', 'Power cut');
    const breakdown = await downReason('BREAKDOWN', 'Machine breakdown');
    const cutter = await inT((ctx) => app.get(MachinesService).create(ctx, { name: 'Guillotine', machineType: 'Cutting' } as never));
    const enter = (input: Record<string, unknown>) => inT((ctx) => downtime().create(ctx, { plantId: t.ahd, machineId: t.machine, reasonId: power.id, ...input } as never));
    await enter({ from: '2026-11-10T22:00', to: '2026-11-11T02:00' });
    await enter({ reasonId: breakdown.id, from: '2026-11-11T10:00', to: '2026-11-11T10:45' });
    await enter({ machineId: cutter.id, from: '2026-11-11T12:00', to: '2026-11-11T12:30' });
    const gone = await enter({ machineId: cutter.id, from: '2026-11-11T14:00', to: '2026-11-11T16:00' });
    await inT((ctx) => downtime().cancel(ctx, gone.id, 'never stopped'));
    const day = await inT((ctx) => downtime().analysis(ctx, { plantIds: [t.ahd], from: '2026-11-11', to: '2026-11-11' }));
    expect([day.minutes, day.entries]).toEqual([195, 3]);
    expect(day.machines.map((m) => [m.machineName, m.minutes, m.reasons.map((r) => [r.reason, r.minutes])])).toEqual([
      ['Heidelberg CD 102', 165, [['Power cut', 120], ['Machine breakdown', 45]]],
      ['Guillotine', 30, [['Power cut', 30]]],
    ]);
    expect(day.reasons.map((r) => [r.reason, r.minutes, r.entries])).toEqual([['Power cut', 150, 2], ['Machine breakdown', 45, 1]]);
    expect((await inT((ctx) => downtime().analysis(ctx, { plantIds: [t.ahd], from: '2026-11-10', to: '2026-11-10' }))).minutes).toBe(120);
    // An Operation Card's machine: one on another machine is refused; its own shows on the card's page
    const { ops: [sheeting] } = await runningJob(100);
    expect(await refusal(enter({ from: '2026-11-12T09:00', to: '2026-11-12T09:20', opcId: sheeting.id }))).toBe(`${sheeting.number} runs on Cutter, not Heidelberg CD 102`);
    const onCard = await enter({ machineId: sheeting.machineId, from: '2026-11-12T09:00', to: '2026-11-12T09:20', opcId: sheeting.id });
    expect([onCard.opcNumber, onCard.minutes]).toEqual([sheeting.number, 20]);
    expect((await inT((ctx) => downtime().ofOperationCard(ctx, sheeting.id))).map((d) => d.number)).toEqual([onCard.number]);
  });

  test('F9: over the screens\' API: the form, an entry with the plant\'s local times, its end, the list and the analysis; the rights', async () => {
    const power = await downReason('POWER', 'Power cut');
    const P = '/compat/admin/downtime-entries';
    const form = (await http().get(`${P}/form`).set(as('planner'))).body.data;
    expect([form.machines.map((m: { name: string }) => m.name), form.reasons.map((r: { label: string }) => r.label)]).toEqual([expect.arrayContaining(['Heidelberg CD 102']), ['Power cut']]);
    expect((await http().post(P).set(as('store')).send({})).status).toBe(403);
    const made = await http().post(P).set(as('planner')).send({ plantId: legacyId(t.ahd), machineId: legacyId(t.machine), reasonId: legacyId(power.id), from: '2026-11-12T08:00' });
    expect([made.status, made.body.message, made.body.data.status, made.body.data.from]).toEqual([201, `${made.body.data.number} saved`, 'running', '2026-11-12T08:00']);
    const ended = await http().post(`${P}/${made.body.data._id}/end`).set(as('planner')).send({ to: '2026-11-12T08:40' });
    expect([ended.status, ended.body.message]).toEqual([200, `${made.body.data.number} ended: 40 minutes`]);
    const list = (await http().get(`${P}?status=ended`).set(as('planner'))).body.data;
    expect([list.data.map((r: { number: string }) => r.number), list.counts]).toEqual([[made.body.data.number], { running: 0, ended: 1, cancelled: 0, all: 1 }]);
    const report = (await http().get(`${P}/analysis?from=2026-11-12&to=2026-11-12`).set(as('planner'))).body.data;
    expect([report.minutes, report.machines[0].machineName]).toEqual([40, 'Heidelberg CD 102']);
  });

  // ── F10: Job cost and reports (ERPNext: costing; Work Order Summary, Job Card Summary, Process Loss, BOM Variance) ──
  const costs = () => app.get(JobCostService);
  const reports = () => app.get(ManufacturingReportsService);

  test('F10: the cost sheet: planned frozen at submit (material at the stock rate, each step\'s minutes at its machine\'s rate); actual from what the job used and the time entered; the variance', async () => {
    await owner.query('update machines set cost_per_hour = 600 where id = $1', [t.machine]);
    const j = await runningJob(100);
    const first = await inT((ctx) => costs().sheet(ctx, j.card.id));
    expect(first.estimated).toBe(false);
    const paper = first.materials.find((m) => m.itemId === t.paper) as (typeof first.materials)[number];
    expect([paper.planned.rate, paper.planned.rateFrom, paper.planned.value]).toEqual([1, 'stock', Math.round(paper.planned.quantity * 100) / 100]);
    const printing = first.operations.find((o) => /Printing/.test(o.label)) as (typeof first.operations)[number];
    expect(printing.planned.value).toBeCloseTo((printing.planned.minutes / 60) * 600, 1);
    expect(first.planned.total).toBeCloseTo(first.planned.material + first.planned.operating, 2);
    // Frozen: a dearer press later does not change what was planned
    await owner.query('update machines set cost_per_hour = 900 where id = $1', [t.machine]);
    expect((await inT((ctx) => costs().sheet(ctx, j.card.id))).planned.operating).toBe(first.planned.operating);
    await owner.query('update machines set cost_per_hour = 600 where id = $1', [t.machine]);
    // Its steps run and its pieces come in: the actual is what it used and the time entered
    const [sheeting, printingOp, packing] = j.ops;
    await enter(sheeting.id, { good: 100, runningMinutes: 30 });
    await enter(printingOp.id, { good: 200, runningMinutes: 60 });
    await enter(packing.id, { good: 300 });
    expect((await inT((ctx) => costs().sheet(ctx, j.card.id))).materials.find((m) => m.itemId === t.paper)).toMatchObject({ issued: 100, inWip: 100, actual: { quantity: 0, value: 0 } });
    const row = (await inT((ctx) => receipts().finishForm(ctx, j.card.id))).rows[0];
    await inT((ctx) => receipts().finish(ctx, j.card.id, { lines: [{ sobId: row.sobId, orderId: row.orderId, quantity: 300 }], final: true }));
    const done = await inT((ctx) => costs().sheet(ctx, j.card.id));
    expect(done.materials.find((m) => m.itemId === t.paper)).toMatchObject({ issued: 100, inWip: 0, actual: { quantity: 100, value: 100 } });
    expect(done.operations.find((o) => /Printing/.test(o.label))?.actual).toEqual({ minutes: 60, value: 600 });
    expect([done.actual.pieces, done.actual.total, done.actual.perPiece]).toEqual([300, done.actual.material + done.actual.operating, Math.round(((done.actual.material + done.actual.operating) / 300) * 10000) / 10000]);
    expect(done.variance.total).toBeCloseTo(done.actual.total - done.planned.total, 2);
  });

  test('the Manufacturing workspace number cards (ERPNext): this month\'s Work Orders submitted, the Job Cards being worked, this month\'s Quality Inspections', async () => {
    const before = await inT((ctx) => reports().cards(ctx, { plantIds: [t.ahd] }));
    const j = await runningJob(100);
    await enter(j.ops[0].id, { good: 40 });
    const after = await inT((ctx) => reports().cards(ctx, { plantIds: [t.ahd] }));
    expect([after.monthlyTotalWorkOrders - before.monthlyTotalWorkOrders, after.ongoingJobCards - before.ongoingJobCards, after.month.slice(8)]).toEqual([1, 1, '01']);
    expect(await inT((ctx) => reports().cards(ctx, { plantIds: [] }))).toMatchObject({ monthlyTotalWorkOrders: 0, monthlyCompletedWorkOrders: 0, ongoingJobCards: 0, monthlyQualityInspections: 0 });
  });

  test('F10: the reports: jobs, Operation Cards, waste against allowance, material planned against used, and WIP by job', async () => {
    await owner.query('update machines set cost_per_hour = 600 where id = $1', [t.machine]);
    const running = await runningJob(100);
    const q = { plantIds: [t.ahd] };
    // WIP by job: the running job's paper is in its work in process
    const wip = await inT((ctx) => reports().wip(ctx, q));
    expect(wip.data.filter((d) => d.jobId === running.card.id).map((d) => [d.itemName, d.quantity])).toEqual([[expect.stringMatching(/Art Card/), 100]]);
    const [sheeting, printingOp, packing] = running.ops;
    await enter(sheeting.id, { good: 100, runningMinutes: 30 });
    await enter(printingOp.id, { good: 200, runningMinutes: 60 });
    await enter(packing.id, { good: 300 });
    const row = (await inT((ctx) => receipts().finishForm(ctx, running.card.id))).rows[0];
    await inT((ctx) => receipts().finish(ctx, running.card.id, { lines: [{ sobId: row.sobId, orderId: row.orderId, quantity: 300 }], final: true }));
    const sheet = await inT((ctx) => costs().sheet(ctx, running.card.id));
    const jobs = await inT((ctx) => reports().jobs(ctx, q));
    expect(jobs.data.find((d) => d.id === running.card.id)).toMatchObject({ status: 'completed', received: 300, actualTotal: sheet.actual.total, plannedTotal: sheet.planned.total });
    // The Job Card list finds a completed card under its Completed tab and under All (live statuses): "completed" is the card's own word, not the shared "complete" (owner 2026-11-18)
    for (const asked of ['completed', 'open,not_started,in_process,stopped,completed,closed']) {
      const listed = await inT((ctx) => cards().list(ctx, { status: asked }, 'all', { page: 1, limit: 500, offset: 0 }));
      expect(listed.data.map((d) => d.id)).toContain(running.card.id);
    }
    const ops = await inT((ctx) => reports().operations(ctx, q));
    expect(ops.data.filter((d) => d.jobNumber === running.card.number).map((d) => [d.seq, d.good, d.minutes])).toEqual([[1, 100, 30], [2, 200, 60], [3, 300, 0]]);
    const waste = await inT((ctx) => reports().waste(ctx, q));
    expect(waste.data.map((d) => d.operation)).toEqual(expect.arrayContaining(['Printing']));
    const material = await inT((ctx) => reports().material(ctx, q));
    const paperRow = material.data.find((d) => d.jobId === running.card.id && /Art Card/.test(d.itemName as string)) as (typeof material.data)[number];
    expect([paperRow.usedQty, paperRow.varianceQty]).toEqual([100, Math.round((100 - paperRow.plannedQty) * 1000) / 1000]);
    expect((await inT((ctx) => reports().wip(ctx, q))).data.filter((d) => d.jobId === running.card.id)).toEqual([]);
    expect(await refusal(inT((ctx) => reports().jobs(ctx, { ...q, from: '2026-11-20', to: '2026-11-10' })))).toBe('From is after To');
  });

  test('Q5: the reports ERPNext has: process loss with its value, the QC summary, the cost of poor quality, production analytics; the jobs report\'s age, lead time and loss; the workstation filter\'s machines', async () => {
    const crushed = await inT((ctx) => app.get(ReasonsService).create(ctx, { kind: 'qc_reject', code: 'CRUSH5', label: 'Crushed' } as never));
    await quarantine();
    const { card, ops } = await ranJob(300);
    await finals(ops);
    const row = (await inT((ctx) => receipts().finishForm(ctx, card.id))).rows[0];
    const prd = await inT((ctx) => receipts().finish(ctx, card.id, { lines: [{ sobId: row.sobId, orderId: row.orderId, quantity: 250 }], final: true }));
    await inT((ctx) => qc().decide(ctx, prd.id, { lines: [{ lineNo: 1, accepted: 240, rejected: 10, rejectReasonId: crushed.id }] }));
    const at = { plantIds: [t.ahd] };
    const loss = await inT((ctx) => reports().loss(ctx, at));
    const mine = loss.data.find((d) => d.id === card.id) as (typeof loss.data)[number];
    expect([mine.received, mine.processLoss, mine.lossValue]).toEqual([250, row.productionQty - 250, expect.any(Number)]);
    expect(mine.lossValue).toBeCloseTo(mine.processLoss * mine.perPiece, 2);
    const jobsReport = await inT((ctx) => reports().jobs(ctx, at));
    expect(jobsReport.data.find((d) => d.id === card.id)).toMatchObject({ processLoss: row.productionQty - 250, ageDays: null, leadDays: expect.any(Number) });
    const qcSum = await inT((ctx) => reports().qc(ctx, at));
    expect(qcSum.totals).toMatchObject({ checks: 1, quantity: 250, accepted: 240, rejected: 10, rejectionPct: 4 });
    const prod = await inT((ctx) => reports().production(ctx, { ...at, status: 'weekly' }));
    expect([prod.data.length > 1, prod.totals.received, prod.totals.rejected, prod.totals.completed]).toEqual([true, 250, 10, 1]);
    const copq = await inT((ctx) => reports().poorQuality(ctx, at));
    expect(copq).toMatchObject({ data: [], reprints: [], totals: { cards: 0, reprintSheets: 0 } });
    expect((await inT((ctx) => reports().operations(ctx, at))).machines.map((m) => m.name)).toContain('Heidelberg CD 102');
    // Over the API, each by its name
    for (const k of ['loss', 'qc', 'poorQuality', 'production']) expect((await http().get(`/compat/admin/manufacturing-reports/${k}`).set(as('planner'))).status).toBe(200);
  });

  test('F10: over the screens\' API: a job\'s cost sheet and each report; an unknown report is not found', async () => {
    const j = await runningJob(100);
    const cost = (await http().get(`/compat/admin/production-jobs/${legacyId(j.card.id)}/cost`).set(as('planner'))).body.data;
    expect([cost.estimated, cost.materials.length > 0, cost.operations.length]).toEqual([false, true, 3]);
    for (const r of ['jobs', 'operations', 'waste', 'material', 'wip']) expect((await http().get(`/compat/admin/manufacturing-reports/${r}`).set(as('planner'))).status).toBe(200);
    expect((await http().get('/compat/admin/manufacturing-reports/nothing').set(as('planner'))).status).toBe(404);
    expect((await http().get('/compat/admin/manufacturing-reports/jobs').set(as('store'))).status).toBe(403);
  });

  test('F10: a receipt\'s finished goods carry the floor stock its steps used (ink at 600 a Kg), as its cost sheet counts it (owner 2026-11-15)', async () => {
    await owner.query(`update items set stock_section = 'floor' where id = $1`, [t.inks.c]);
    const floor = await floorPlace();
    await inT((ctx) => app.get(StockLedgerService).post(ctx, { lines: [{ movementType: 'opening', itemId: t.inks.c, storageLocationId: floor.id, quantity: 3, rate: 600 }] }));
    ownFloorStock.add(t.inks.c);
    onTestFinished(() => { ownFloorStock.delete(t.inks.c); });
    const j = await runningJob(100);
    const [sheeting, printingOp, packing] = j.ops;
    await enter(sheeting.id, { good: 100 });
    const cyan = (await inT((ctx) => opcs().entryForm(ctx, printingOp.id))).floorStock.find((l) => l.itemId === t.inks.c) as { mrLineId: string; stillToUse: number };
    const used = Math.min(0.5, cyan.stillToUse);
    await enter(printingOp.id, { good: 200, materials: [{ mrLineId: cyan.mrLineId, quantity: used }] });
    await enter(packing.id, { good: 300 });
    const row = (await inT((ctx) => receipts().finishForm(ctx, j.card.id))).rows[0];
    const prd = await inT((ctx) => receipts().finish(ctx, j.card.id, { lines: [{ sobId: row.sobId, orderId: row.orderId, quantity: 300 }], final: true }));
    // 100 sheets of paper at 1, and the ink
    expect(prd.cost.material).toBeCloseTo(100 + used * 600, 2);
    const sheet = await inT((ctx) => costs().sheet(ctx, j.card.id));
    expect(sheet.actual.material).toBeCloseTo(prd.cost.material, 2);
    expect(sheet.materials.find((m) => m.itemId === t.inks.c)).toMatchObject({ atSteps: used, actual: { quantity: used, value: used * 600 } });
  });

  // ── F11: Rework, reprint, cancelled products (ERPNext: Corrective Job Card) ──
  const rework = () => app.get(ReworkService);
  const cardStatus = (id: string) => owner.query('select status from documents where id = $1', [id]).then((r) => r.rows[0].status as string);

  test('F11: a corrective card reworking a step\'s waste: its good goes on to the next step, never more than was wasted; not reversed below what the next step took (owner 2026-12-12)', async () => {
    const j = await runningJob(100);
    const [sheeting, printingOp] = j.ops;
    // The cutter wasted 10 sheets: 20 halves lost
    await enter(sheeting.id, { good: 90, waste: [{ phase: 'running', quantity: 10 }] });
    expect((await inT((ctx) => opcs().get(ctx, printingOp.id))).totals.available).toBe(180);
    expect(await refusal(inT((ctx) => rework().corrective(ctx, sheeting.id, { quantity: 21, note: 'trimmed the torn ones again', reworksWaste: true })))).toBe(`${sheeting.number} wasted 20 Sheets: at most 20 of its waste can be reworked`);
    const { id } = await inT((ctx) => rework().corrective(ctx, sheeting.id, { quantity: 16, note: 'trimmed the torn ones again', reworksWaste: true }));
    expect(await refusal(inT((ctx) => rework().corrective(ctx, sheeting.id, { quantity: 5, note: 'more of the torn ones', reworksWaste: true })))).toBe(`${sheeting.number} wasted 20 Sheets, 16 already being reworked: at most 4 of its waste can be reworked`);
    await enter(id, { good: 16 });
    // Printing may take the 16 made good again
    expect((await inT((ctx) => opcs().get(ctx, printingOp.id))).totals.available).toBe(196);
    await enter(printingOp.id, { good: 190 });
    expect(await refusal(inT((ctx) => opcs().reverseLast(ctx, id, 'counted wrong')))).toMatch(/can't be reversed: the next step has already taken 190, more than this step would give without it \(180\)/);
  });

  test('F11: a corrective card reworks pieces at a step: it takes only its own quantity, feeds no step, and its time is in the receipt\'s value (unless the plant says not)', async () => {
    await owner.query('update machines set cost_per_hour = 600 where id = $1', [t.machine]);
    const j = await runningJob(100);
    const [sheeting, printingOp, packing] = j.ops;
    await enter(sheeting.id, { good: 100, runningMinutes: 30 });
    await enter(printingOp.id, { good: 200, runningMinutes: 60 });
    expect(await refusal(inT((ctx) => rework().corrective(ctx, printingOp.id, { quantity: 20, note: 'no' })))).toMatch(/Say why they are reworked/);
    expect(await refusal(inT((ctx) => rework().corrective(ctx, printingOp.id, { quantity: 2.5, note: 'ink set-off, printed again' })))).toBe('Sheets are reworked in whole numbers (2.5)');
    const { id } = await inT((ctx) => rework().corrective(ctx, printingOp.id, { quantity: 20, note: 'ink set-off on 20 sheets, printed again' }));
    // ERPNext's Corrective Operation: another process only when ticked Is Corrective Operation; For Operation the step's
    expect(await refusal(inT((ctx) => rework().corrective(ctx, printingOp.id, { quantity: 5, operation: 'coating', note: 'varnish the set-off' })))).toMatch(/is not a Corrective Operation: tick Is Corrective Operation/);
    expect(await refusal(inT((ctx) => rework().corrective(ctx, printingOp.id, { quantity: 5, forOperation: 'coating', note: 'varnish the set-off' })))).toMatch(/^For Operation is the step's process or one of its sub operations/);
    await inT((ctx) => app.get(OperationTypesService).setCorrective(ctx, 'coating', true));
    try {
      const options = await inT((ctx) => rework().correctiveOptions(ctx, printingOp.id, 'printing'));
      expect([options.operations.map((o) => o.code), options.forOperations.map((o) => o.code)]).toEqual([['printing', 'coating'], ['printing']]);
      const other = await inT((ctx) => rework().corrective(ctx, printingOp.id, { quantity: 5, operation: 'coating', note: 'varnish the set-off' }));
      const made = await inT((ctx) => opcs().get(ctx, other.id));
      expect([made.operation, made.forOperation?.code, made.machineId]).toEqual(['coating', 'printing', null]);
      await inT((ctx) => app.get(DocumentService).transition(ctx, { id: other.id, action: 'cancel', reason: 'made for the corrective operation test' }));
    } finally {
      await inT((ctx) => app.get(OperationTypesService).setCorrective(ctx, 'coating', false));
    }
    const card = await inT((ctx) => opcs().get(ctx, id));
    expect([card.kind, card.corrects?.number, card.totals.available, card.machineId, card.forOperation?.code]).toEqual(['corrective', printingOp.number, 20, t.machine, 'printing']);
    expect(await refusal(enter(id, { good: 21 }))).toMatch(/can take at most 20 Sheets now: its 20 Sheets to rework/);
    await enter(id, { good: 20, runningMinutes: 30, final: true });
    // The chain is as it was: packing takes what printing gave, not the rework's
    const before = (await inT((ctx) => opcs().get(ctx, packing.id))).totals.available;
    expect(before).toBeGreaterThan(0);
    expect((await inT((ctx) => jobs().job(ctx, j.card.id))).operations.map((o) => o.kind)).toEqual(['step', 'step', 'step', 'corrective', 'corrective']);
    await enter(packing.id, { good: 300 });
    const row = (await inT((ctx) => receipts().finishForm(ctx, j.card.id))).rows[0];
    const prd = await inT((ctx) => receipts().finish(ctx, j.card.id, { lines: [{ sobId: row.sobId, orderId: row.orderId, quantity: 300 }], final: true }));
    // 60 minutes of printing and 30 of rework on the press at 600 an hour
    expect(prd.cost.operating).toBeCloseTo(900, 2);
  });

  test('F11: rejected finished goods reworked: out of quarantine into the job\'s work in process, a rework card, received again into quality; what was not saved back to quarantine', async () => {
    await quarantine();
    const crushed = await inT((ctx) => app.get(ReasonsService).create(ctx, { kind: 'qc_reject', code: 'CRUSHED', label: 'Crushed cartons' } as never));
    const { card, prd, o } = await received();
    const check = await inT((ctx) => qc().decide(ctx, prd.id, { lines: [{ lineNo: 1, accepted: 290, rejected: 10, rejectReasonId: crushed.id }] }));
    expect(await cardStatus(card.id)).toBe('completed');
    expect(await refusal(inT((ctx) => rework().fgRework(ctx, check.id, { lineNo: 1, quantity: 11, note: 'flatten and re-glue' })))).toBe(`Only 10 of ${check.number}'s rejected pieces are still in quarantine`);
    const { id } = await inT((ctx) => rework().fgRework(ctx, check.id, { lineNo: 1, quantity: 6, operation: 'packing', note: 'flatten and re-glue' }));
    expect(await cardStatus(card.id)).toBe('in_process');
    expect(await fgByType(card.number as string)).toEqual([{ kind: 'fg', stock_type: 'unrestricted', quantity: 290 }, { kind: 'quarantine', stock_type: 'blocked', quantity: 4 }]);
    const rc = await inT((ctx) => opcs().get(ctx, id));
    expect([rc.kind, rc.totals.available, rc.reworkOf?.quantity, rc.unitIn]).toEqual(['rework', 6, 6, 'Pcs']);
    await enter(id, { good: 5 });
    expect(await refusal(inT((ctx) => receipts().receiveRework(ctx, id, { quantity: 6 })))).toMatch(/reworked 5 good pieces, 0 received: at most 5 now/);
    const again = await inT((ctx) => receipts().receiveRework(ctx, id, { quantity: 5, final: true }));
    expect([again.rework?.number, again.lines[0].quantity, again.awaitingQc]).toEqual([rc.number, 5, 5]);
    // 5 back in quality waiting for their QC, the 1 not saved back in quarantine; the job completed again
    expect(await fgByType(card.number as string)).toEqual([{ kind: 'fg', stock_type: 'quality', quantity: 5 }, { kind: 'fg', stock_type: 'unrestricted', quantity: 290 }, { kind: 'quarantine', stock_type: 'blocked', quantity: 5 }]);
    expect(await cardStatus(card.id)).toBe('completed');
    // What the job made is as it was: the rework receipt is not new production (nor in its cost sheet's pieces, the
    // ten-order scenario counted them twice)
    expect((await inT((ctx) => receipts().finishForm(ctx, card.id))).received).toBe(300);
    expect((await inT((ctx) => app.get(JobCostService).sheet(ctx, card.id))).actual.pieces).toBe(300);
    // The rework card is on its operation's machine: its time is costed (the cost of poor quality is never free)
    expect((await owner.query('select machine_id from operation_cards where id = $1', [id])).rows[0].machine_id).not.toBeNull();
    expect((await inT((ctx) => qc().form(ctx, again.id))).lines.map((l) => l.quantity)).toEqual([5]);
    expect(o.order.id).toEqual(expect.any(String));
  });

  test('F11: a job is of one product (owner 2026-12-02: no gang jobs): its product is not stopped alone, the job is stopped or closed', async () => {
    await allProcessInks();
    const a = await order();
    const { sheet, card } = await cardFor(a, 2);
    await plateDone(sheet.id);
    const { mr: main } = await raiseMr(card.id);
    for (const l of main.lines) await stock(l.itemId, l.quantity);
    await inT((ctx) => jobs().submit(ctx, card.id, { reason: 'the client takes what comes' }));
    expect(await refusal(inT((ctx) => rework().stopProduct(ctx, card.id, a.sob.id, { reason: 'the client cancelled its order' })))).toMatch(/makes nothing else: stop or close the job instead/);
  });

  test('F11: a reprint asks its sheets\' paper and inks on a supplementary MR and opens the finished steps for their second pass, keeping what they counted', async () => {
    const misprint = await inT((ctx) => app.get(ReasonsService).create(ctx, { kind: 'reprint', code: 'MISPRINT', label: 'Colour off on a run' } as never));
    const j = await runningJob(100);
    const [sheeting, printingOp] = j.ops;
    const tear = await reason('TEAR', 'Paper tear');
    const setup = await reason('SETUP', 'Make-ready sheets');
    await enter(sheeting.id, { good: 100, final: true, notAccountedReasonId: setup.id, overWasteReasonId: tear.id });
    expect(await cardStatus(sheeting.id)).toBe('completed');
    expect(await refusal(inT((ctx) => rework().reprint(ctx, j.card.id, { sheets: 40 })))).toBe('Choose why it is reprinted (a reprint reason)');
    const done = await inT((ctx) => rework().reprint(ctx, j.card.id, { sheets: 40, reasonId: misprint.id }));
    expect([done.paper, done.reopened]).toEqual([20, 1]);
    const supplementary = await inT((ctx) => mrs().get(ctx, done.mrId));
    expect([supplementary.mrType, supplementary.status, supplementary.purposeCategory, supplementary.lines.find((l) => l.itemId === t.paper)?.quantity]).toEqual(['supplementary', 'draft', 'wastage', 20]);
    // Its sheeting is open again for its second pass; what it counted stays
    const again = await inT((ctx) => opcs().get(ctx, sheeting.id));
    expect([again.status, again.totals.good, again.totals.final]).toEqual(['work_in_progress', 100, false]);
    expect((await inT((ctx) => jobs().job(ctx, j.card.id))).reprints.map((r) => [r.sheets, r.reason])).toEqual([[40, 'Colour off on a run']]);
    expect(printingOp.id).toEqual(expect.any(String));
  });

  test('F11: over the screens\' API: a corrective card, the reprint form and a reprint, a product stopped; the rights', async () => {
    await inT((ctx) => app.get(ReasonsService).create(ctx, { kind: 'reprint', code: 'MISPRINT', label: 'Colour off on a run' } as never));
    const j = await runningJob(100);
    const [sheeting] = j.ops;
    await enter(sheeting.id, { good: 50 });
    const made = await http().post(`/compat/admin/operation-cards/${legacyId(sheeting.id)}/corrective`).set(as('planner')).send({ quantity: 10, note: 'trimmed again, edges uneven' });
    expect([made.status, made.body.data.kind]).toEqual([201, 'corrective']);
    expect((await http().post(`/compat/admin/operation-cards/${legacyId(sheeting.id)}/corrective`).set(as('store')).send({ quantity: 10, note: 'trimmed again' })).status).toBe(403);
    const form = (await http().get(`/compat/admin/production-jobs/${legacyId(j.card.id)}/reprint-form`).set(as('planner'))).body.data;
    expect(form.reasons.map((r: { label: string }) => r.label)).toEqual(['Colour off on a run']);
    const reprint = await http().post(`/compat/admin/production-jobs/${legacyId(j.card.id)}/reprint`).set(as('planner')).send({ sheets: 20, reasonId: form.reasons[0]._id });
    expect([reprint.status, reprint.body.message]).toEqual([200, expect.stringMatching(new RegExp(`^${j.card.number}: reprint of 10 paper sheets asked on MR-`))]);
  });

  // ── F12: Machine planning (ERPNext: capacity planning, the Workstation's working hours, the Holiday List) ──
  const planning = () => app.get(MachinePlanningService);
  const shiftsAt = async () => {
    await owner.query(`insert into shifts (tenant_id, plant_id, name, starts_at, ends_at) values ($1, $2, 'Day', '08:00', '16:00'), ($1, $2, 'Evening', '16:00', '00:00')`, [t.tenantId, t.ahd]);
  };
  const local = (d: Date | string | null) => (d ? new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(new Date(d)).replace(', ', 'T') : null);

  /** A job's steps open again (its submit booked them from now): to be planned from a given day */
  const reopened = async (cardId: string) => {
    await setStatus(cardId, 'not_started');
    await owner.query(`update documents set status = 'open' where id in (select id from operation_cards where card_id = $1)`, [cardId]);
  };
  const daysBetween = (later: string, earlier: string) => (Date.parse(`${later}:00Z`) - Date.parse(`${earlier}:00Z`)) / 864e5;

  test('a step done outside takes the Job Work Days in the plan (audit 2026-12-13, the PDF: include the vendor\'s turnaround): the next step is booked after them; 0 days, at once', async () => {
    await shiftsAt();
    const j = await runningJob(100);
    const [sheeting, printingOp] = j.ops;
    await reopened(j.card.id);
    const worker = await inT((ctx) => app.get(SuppliersService).create(ctx, { name: 'Shree Sheeters', gstin: gstin('24AABCS1234K1Z'), city: 'Ahmedabad', roles: ['job_work'] } as never));
    const centre = await inT((ctx) => app.get(MachinesService).create(ctx, { name: 'Shree Sheeters (job work)', machineType: 'Cutting', supplierId: worker.id, operationKinds: ['sheeting'] } as never));
    await owner.query('update operation_cards set outside = true, supplier_id = $2, machine_id = $3 where id = $1', [sheeting.id, worker.id, centre.id]);
    const pressFrom = async () => ((await inT((ctx) => planning().planJob(ctx, j.card.id, { from: '2026-11-23T08:00' }))).booked.find((b) => b.id === printingOp.id) as { from: string }).from;
    // Sent out on Monday 08:00, back 3 days later: the press from Thursday
    expect(daysBetween(await pressFrom(), '2026-11-23T08:00')).toBeGreaterThanOrEqual(3);
    expect((await owner.query('select booking_note from operation_cards where id = $1', [sheeting.id])).rows[0].booking_note).toBe('done outside (job work): back by 2026-11-26');
    await inT((ctx) => app.get(SettingsService).set(ctx, JOB_WORK_DAYS, 0));
    expect(daysBetween(await pressFrom(), '2026-11-23T08:00')).toBeLessThan(1);
  });

  test('a machine\'s smallest and largest sheet are checked (audit 2026-12-13, the PDF: a machine that can handle the sheet size): the plan does not book a press too small, and says why; the submit check says it', async () => {
    const j = await runningJob(100);
    const printingOp = j.ops[1];
    const press = (await owner.query('select machine_id from operation_cards where id = $1', [printingOp.id])).rows[0].machine_id as string;
    await owner.query(`update items set attributes = coalesce(attributes, '{}'::jsonb) || '{"widthIn": 28, "lengthIn": 40}'::jsonb where id = (select paper_item_id from job_cards where id = $1)`, [j.card.id]);
    expect((await inT((ctx) => planning().sheetMisfits(ctx, j.card.id, [press]))).size).toBe(0);
    await owner.query('update machines set max_sheet_width_in = 15, max_sheet_length_in = 20 where id = $1', [press]);
    const why = (await inT((ctx) => planning().sheetMisfits(ctx, j.card.id, [press]))).get(press);
    expect(why).toMatch(/ is bigger than Heidelberg CD 102's largest sheet \(15 × 20 in\)$/);
    await reopened(j.card.id);
    const plan = await inT((ctx) => planning().planJob(ctx, j.card.id, { from: '2026-11-23T08:00' }));
    expect(plan.skipped.find((x) => x.id === printingOp.id)?.why).toBe(why);
    expect((await inT((ctx) => jobs().check(ctx, j.card.id))).blocks).toContain(`Job steps: ${why}: choose another machine`);
    // Too big for its smallest: said the same way
    await owner.query('update machines set max_sheet_width_in = null, max_sheet_length_in = null, min_sheet_width_in = 30, min_sheet_length_in = 45 where id = $1', [press]);
    expect((await inT((ctx) => planning().sheetMisfits(ctx, j.card.id, [press]))).get(press)).toMatch(/ is smaller than Heidelberg CD 102's smallest sheet \(30 × 45 in\)$/);
  });

  test('F12: a job submitted is booked on its machines, its steps one after another in their working time; a second job\'s printing waits for the press; one booked by hand never over another', async () => {
    await shiftsAt();
    const first = await runningJob(100);
    // Booked at its submit (from now); booked again from Monday 23 November 08:00
    expect((await inT((ctx) => jobs().job(ctx, first.card.id))).operations.some((o) => o.plannedStart)).toBe(true);
    await setStatus(first.card.id, 'not_started');
    await owner.query(`update documents set status = 'open' where id in (select id from operation_cards where card_id = $1)`, [first.card.id]);
    const plan = await inT((ctx) => planning().planJob(ctx, first.card.id, { from: '2026-11-23T08:00' }));
    const press = plan.booked.find((b) => b.machineName === 'Heidelberg CD 102') as { from: string; to: string; id: string };
    expect(press.from >= '2026-11-23T08:00').toBe(true);
    for (let i = 1; i < plan.booked.length; i += 1) expect(plan.booked[i].from >= plan.booked[i - 1].to).toBe(true);
    // A second job on the same press: after the first's printing
    const second = await runningJob(100);
    await setStatus(second.card.id, 'not_started');
    await owner.query(`update documents set status = 'open' where id in (select id from operation_cards where card_id = $1)`, [second.card.id]);
    const plan2 = await inT((ctx) => planning().planJob(ctx, second.card.id, { from: '2026-11-23T08:00' }));
    const press2 = plan2.booked.find((b) => b.machineName === 'Heidelberg CD 102') as { from: string };
    expect(press2.from >= press.to).toBe(true);
    // By hand: over the first's printing refused, naming it; at night (no shift) refused; a free working time taken
    const pressCard2 = (await inT((ctx) => jobs().job(ctx, second.card.id))).operations.find((o) => o.operation === 'printing') as { id: string };
    const printing1 = (await inT((ctx) => jobs().job(ctx, first.card.id))).operations.find((o) => o.operation === 'printing') as { number: string };
    expect(await refusal(inT((ctx) => planning().bookCard(ctx, pressCard2.id, { start: press.from })))).toMatch(new RegExp(`Heidelberg CD 102 is booked then for ${printing1.number}`));
    expect(await refusal(inT((ctx) => planning().bookCard(ctx, pressCard2.id, { start: '2026-11-24T03:00' })))).toMatch(/is not Heidelberg CD 102's working time/);
    const byHand = await inT((ctx) => planning().bookCard(ctx, pressCard2.id, { start: '2026-11-25T08:00' }));
    expect(byHand.from).toBe('2026-11-25T08:00');
    // A holiday: no shift that day, the board shows it
    await inT((ctx) => planning().addHoliday(ctx, t.ahd, { day: '2026-11-26', name: 'Gurpurab' }));
    expect(await refusal(inT((ctx) => planning().bookCard(ctx, pressCard2.id, { start: '2026-11-26T09:00' })))).toMatch(/is not Heidelberg CD 102's working time/);
    expect(await refusal(inT((ctx) => planning().addHoliday(ctx, t.ahd, { day: '2026-11-26', name: 'again' })))).toBe('2026-11-26 is already a holiday (Gurpurab)');
    const board = await inT((ctx) => planning().board(ctx, { plantIds: [t.ahd], from: '2026-11-23', days: 7 }));
    const pressRow = board.machines.find((m) => m.name === 'Heidelberg CD 102') as (typeof board.machines)[number];
    expect(pressRow.bookings.map((b) => b.jobNumber)).toEqual(expect.arrayContaining([first.card.number, second.card.number]));
    expect(board.holidays.map((h) => [h.day, h.name])).toEqual([['2026-11-26', 'Gurpurab']]);
    expect(board.windows.some((w) => w.from.startsWith('2026-11-26'))).toBe(false);
    expect(local(new Date())).toEqual(expect.any(String));
  });

  test('Priority (owner 2026-12-02): Make urgent shows what moves before anything moves, then books the job first and the others after; the press\'s queue follows; the planner\'s drag within the rules; a card moved to another press', async () => {
    await shiftsAt();
    const prio = app.get(ProductionPriorityService);
    const first = await runningJob(100);
    const second = await runningJob(100);
    for (const j of [first, second]) {
      await setStatus(j.card.id, 'not_started');
      await owner.query(`update documents set status = 'open' where id in (select id from operation_cards where card_id = $1)`, [j.card.id]);
      // Booked from now: both compete for the press
      await inT((ctx) => planning().planJob(ctx, j.card.id));
    }
    const printingOf = async (id: string) => (await inT((ctx) => jobs().job(ctx, id))).operations.find((o) => o.operation === 'printing') as { id: string; number: string; machineId: string; plannedStart: Date; plannedEnd: Date };
    const p1 = await printingOf(first.card.id);
    const p2 = await printingOf(second.card.id);
    expect(new Date(p2.plannedStart).getTime()).toBeGreaterThanOrEqual(new Date(p1.plannedEnd).getTime());

    // Refused in words
    expect(await refusal(inT((ctx) => prio.setPriority(ctx, second.card.id, { priority: 'asap', reason: 'client asked it today' })))).toBe('The priority is one of: Urgent, High, Normal, Low');
    expect(await refusal(inT((ctx) => prio.setPriority(ctx, second.card.id, { priority: 'urgent', reason: 'now' })))).toBe(`Say why ${second.card.number}'s priority changes (at least 5 characters)`);

    // The preview: the second first, the first pushed back; nothing moved
    const preview = await inT((ctx) => prio.setPriority(ctx, second.card.id, { priority: 'urgent', reason: 'client asked it today', replan: true, preview: true }));
    expect([preview.preview, preview.from, preview.to, preview.replanned]).toEqual([true, 'normal', 'urgent', true]);
    expect(preview.jobs.map((j) => j.id).sort()).toEqual([first.card.id, second.card.id].sort());
    expect((preview.jobs.find((j) => j.id === first.card.id) as { movedMinutes: number }).movedMinutes).toBeGreaterThan(0);
    expect(preview.jobs.find((j) => j.id === second.card.id)?.isThis).toBe(true);
    expect((await owner.query('select priority from job_cards where id = $1', [second.card.id])).rows[0].priority).toBe('normal');
    expect(new Date((await printingOf(second.card.id)).plannedStart).getTime()).toBe(new Date(p2.plannedStart).getTime());

    // Made urgent: its printing before the first's on the press; the reason in its change log; its page says it
    const done = await inT((ctx) => prio.setPriority(ctx, second.card.id, { priority: 'urgent', reason: 'client asked it today', replan: true }));
    expect(done.preview).toBe(false);
    const q1 = await printingOf(first.card.id);
    const q2 = await printingOf(second.card.id);
    expect(new Date(q2.plannedStart).getTime()).toBeLessThan(new Date(q1.plannedStart).getTime());
    expect((await owner.query(`select reason, changes from change_log where doc_id = $1 and reason = 'client asked it today'`, [second.card.id])).rows[0].changes)
      .toEqual(expect.arrayContaining([{ field: 'Priority', from: 'Normal', to: 'Urgent' }]));
    expect(await inT((ctx) => jobs().job(ctx, second.card.id))).toMatchObject({ priority: 'urgent', priorityReason: 'client asked it today' });

    // The press's queue: the urgent first; the planner can't put the normal before it
    const queue = await inT((ctx) => prio.queueOf(ctx, q1.machineId));
    expect(queue.map((c) => c.id).indexOf(q2.id)).toBeLessThan(queue.map((c) => c.id).indexOf(q1.id));
    const swapped = queue.map((c) => c.id);
    swapped.splice(swapped.indexOf(q1.id), 1);
    swapped.splice(swapped.indexOf(q2.id), 0, q1.id);
    expect(await refusal(inT((ctx) => prio.reorderQueue(ctx, q1.machineId, { order: swapped, moved: q1.id, reason: 'operator prefers it' }))))
      .toMatch(new RegExp(`is Normal: it can't go before ${q2.number} .*which is Urgent`));
    // Both normal again: the planner's order holds, its reason kept on the card
    await inT((ctx) => prio.setPriority(ctx, second.card.id, { priority: 'normal', reason: 'the client can wait after all' }));
    const now = await inT((ctx) => prio.queueOf(ctx, q1.machineId));
    const order = now.map((c) => c.id);
    order.splice(order.indexOf(q1.id), 1);
    order.splice(order.indexOf(q2.id), 0, q1.id);
    const moved = await inT((ctx) => prio.reorderQueue(ctx, q1.machineId, { order, moved: q1.id, reason: 'same plates on the press' }));
    expect(moved.queue.map((c) => c.id).indexOf(q1.id)).toBeLessThan(moved.queue.map((c) => c.id).indexOf(q2.id));
    expect((await owner.query('select queue_note from operation_cards where id = $1', [q1.id])).rows[0].queue_note).toBe('same plates on the press');

    // Moved to another press that prints: booked there; a machine that doesn't print refused
    const other = await inT((ctx) => app.get(MachinesService).create(ctx, { name: 'Komori LS 40', machineType: 'Printing', operationKinds: ['printing'], maxColours: 4 } as never));
    const cutter = await inT((ctx) => app.get(MachinesService).create(ctx, { name: 'Polar 92', machineType: 'Cutting', operationKinds: ['sheeting'] } as never));
    expect(await refusal(inT((ctx) => prio.moveToMachine(ctx, q2.id, { machineId: cutter.id, reason: 'press is busy' })))).toBe('Polar 92 does not do Printing (its Processes It Does, on the Machine master)');
    const away = await inT((ctx) => prio.moveToMachine(ctx, q2.id, { machineId: other.id, reason: 'press is busy' }));
    expect(away.machineName).toBe('Komori LS 40');
    expect((await printingOf(second.card.id)).machineId).toBe(other.id);
  });

  test('F12: two jobs booked at the same moment never take the same free time on a machine (audit JOBCARD-PLANNING-10)', async () => {
    await shiftsAt();
    await inT((ctx) => app.get(SettingsService).set(ctx, PLAN_ON_SUBMIT, false));
    const a = await runningJob(100);
    const b = await runningJob(100);
    for (const j of [a, b]) {
      await setStatus(j.card.id, 'not_started');
      await owner.query(`update documents set status = 'open' where id in (select id from operation_cards where card_id = $1)`, [j.card.id]);
    }
    const [pa, pb] = await Promise.all([a, b].map((j) => inT((ctx) => planning().planJob(ctx, j.card.id, { from: '2026-11-23T08:00' }))));
    const bookings = (await owner.query(`select machine_id, planned_start, planned_end from operation_cards where card_id = any($1) and planned_start is not null order by machine_id, planned_start`, [[a.card.id, b.card.id]])).rows;
    expect(pa.booked.length + pb.booked.length).toBe(bookings.length);
    for (let i = 1; i < bookings.length; i += 1) {
      if (bookings[i].machine_id === bookings[i - 1].machine_id) expect(bookings[i].planned_start >= bookings[i - 1].planned_end).toBe(true);
    }
  });

  test('F12: the plant may book at submit or not; a step with no workstation or minutes is said, not booked', async () => {
    await inT((ctx) => app.get(SettingsService).set(ctx, PLAN_ON_SUBMIT, false));
    const j = await runningJob(100);
    expect((await inT((ctx) => jobs().job(ctx, j.card.id))).operations.every((o) => !o.plannedStart)).toBe(true);
    await owner.query(`update operation_cards set setup_minutes = null, run_minutes = null where card_id = $1 and operation = 'packing'`, [j.card.id]);
    await setStatus(j.card.id, 'not_started');
    const plan = await inT((ctx) => planning().planJob(ctx, j.card.id, { from: '2026-11-23T08:00' }));
    // ERPNext's words: "Operation Time must be greater than 0 for Operation {0}"
    expect(plan.skipped.map((x) => x.why)).toContain('Operation Time must be greater than 0 for Operation Packing');
  });

  // ── Production Planning Phase 3 (owner 2026-12-01; ERPNext: Production Plan on the Job Sheet) ──
  test('Phase 3: the Job Sheet as a Production Plan: status in ERPNext\'s words, ordered once its card runs (bug 5), its summary and required materials', async () => {
    const j = await runningJob(100);
    const side = app.get(PlanSideService);
    const plan = await inT((ctx) => side.plan(ctx, j.sheet.id));
    expect(plan.status).toBe('In Process');
    expect(plan.indicator).toEqual({ label: 'In Process', color: 'orange' });
    expect(plan.totalPlannedQty).toBeGreaterThan(0);
    // Bug 5: its order counts as ordered while its card runs (before, only a completed card counted)
    expect(plan.rows.every((r) => r.orderedQty === r.plannedQty && r.pendingQty === r.plannedQty - r.producedQty)).toBe(true);
    expect(plan.connections.workOrders.map((w) => w.number)).toEqual([j.card.number]);
    expect(plan.connections.materialRequests.length).toBeGreaterThan(0);
    const summary = await inT((ctx) => side.summary(ctx, j.sheet.id));
    const total = summary.data.find((d) => d.total);
    expect(total).toMatchObject({ orderQty: plan.totalPlannedQty, producedQty: 0, pendingQty: plan.totalPlannedQty });
    const req = await inT((ctx) => side.requiredMaterials(ctx, j.sheet.id, {}));
    expect(req.rows.some((r) => r.itemCode && r.reqdQty > 0)).toBe(true);
    expect(req.csv.split('\r\n')[0]).toMatch(/^Item Code,Item Name,Description,Stock UOM,Warehouse,Reqd Qty/);
  });

  test('Phase 3: Create Job Sheet from an order: its ArtWork drafted; two orders refused; an order fully planned is refused with ERPNext\'s words', async () => {
    const o = await order();
    const draft = await inT((ctx) => app.get(JobSheetService).draftFromOrders(ctx, [o.order.id], 'OR'));
    expect(draft.rows.length).toBe(1);
    // A Customer PO of two products: no one sheet for both (owner 2026-12-02)
    const other = await order({ productId: t.product2 });
    expect(await refusal(inT((ctx) => app.get(JobSheetService).draftFromOrders(ctx, [o.order.id, other.order.id], 'CPO-1'))))
      .toBe(`CPO-1 has 2 products to plan (${o.order.number}, ${other.order.number}): a Job Sheet is for one product, make a Job Sheet from each Order`);
    await cardFor(o);
    expect(await refusal(inT((ctx) => app.get(JobSheetService).draftFromOrders(ctx, [o.order.id], 'OR-1')))).toMatch(/^Sales Order OR-1 is not available for production/);
  });

  // ── Production Planning Phase 4 (ERPNext: Work Order › Stock Reservation) ──
  test('Phase 4: Unreserve gives up the job\'s holds with a reason; Reserve puts them back; the Work Order says Stock Reserved or not', async () => {
    const j = await runningJob(100);
    const before = (await inT((ctx) => jobs().job(ctx, j.card.id))).stockReservation;
    expect(before?.lines.length).toBeGreaterThan(0);
    expect(await refusal(inT((ctx) => jobs().unreserve(ctx, j.card.id, { reason: 'x' })))).toBe('Give the reason for unreserving (at least 3 characters)');
    const n = await inT((ctx) => jobs().unreserve(ctx, j.card.id, { reason: 'another job needs the board first' }));
    expect(n).toBeGreaterThan(0);
    const after = (await inT((ctx) => jobs().job(ctx, j.card.id))).stockReservation;
    expect(after?.lines.filter((l) => l.approved).every((l) => l.released)).toBe(true);
    expect(await refusal(inT((ctx) => jobs().unreserve(ctx, j.card.id, { reason: 'again please' })))).toBe('Nothing to unreserve: no approved line holds stock now');
    expect(await inT((ctx) => jobs().reserve(ctx, j.card.id, {}))).toBe(n);
    const back = (await inT((ctx) => jobs().job(ctx, j.card.id))).stockReservation;
    expect(back?.lines.some((l) => l.released)).toBe(false);
    expect((await owner.query(`select count(*)::int as n from change_log where reason = 'another job needs the board first'`)).rows[0].n).toBeGreaterThan(0);
  });

  // ── Production Planning Phase 2 (ERPNext: Workstation Status, Working Hours Enabled, Job Card Time Logs) ──
  test('Phase 2: a workstation under Maintenance is not booked and starts nothing; a disabled hours row is not used', async () => {
    await shiftsAt();
    const j = await runningJob(100);
    await reopenSteps(j.card.id);
    const pressId = (await owner.query(`select machine_id from operation_cards where card_id = $1 and operation = 'printing'`, [j.card.id])).rows[0].machine_id;
    await owner.query(`update machines set floor_status = 'Maintenance' where id = $1`, [pressId]);
    const plan = await inT((ctx) => planning().planJob(ctx, j.card.id, { from: '2026-11-23T08:00' }));
    expect(plan.skipped.map((x) => x.why)).toContain('Workstation Heidelberg CD 102 is under Maintenance');
    await owner.query(`update machines set floor_status = null where id = $1`, [pressId]);
    // Working hours: a row left Enabled off is kept but not used
    await inT((ctx) => planning().setHours(ctx, pressId, { hours: [{ startsAt: '09:00', endsAt: '13:00' }, { startsAt: '13:00', endsAt: '17:00', enabled: false }] }));
    expect(await inT((ctx) => planning().hoursOf(ctx, pressId))).toEqual([{ startsAt: '09:00', endsAt: '13:00' }]);
    expect((await inT((ctx) => planning().allHoursOf(ctx, pressId))).length).toBe(2);
    await expect(owner.query(`update machines set floor_status = 'Broken' where id = $1`, [pressId])).rejects.toThrow(/machines_floor_status/);
  });

  test('Raw material (owner 2026-12-04): the job\'s material issued, used at its steps, wasted by reason and still with it; Ask more material makes a draft wastage MR outside the paper limit, on the timeline; an urgent card pauses the running one', async () => {
    const a = await runningJob(100);
    const sheeting = a.ops[0];
    // The company keeps its own waste reasons (0280 adds Machine fault to those that do)
    await owner.query(`insert into reasons (tenant_id, kind, code, label) values ($1, 'waste', 'MACHINE_FAULT', 'Machine fault') on conflict do nothing`, [t.tenantId]);
    expect((await inT((ctx) => opcs().entryForm(ctx, sheeting.id))).wasteWhys.map((r) => r.code)).toContain('machine_fault');
    // 70 taken: 40 good, 30 waste over its allowance, why (by its code, as the form sends it): a machine fault
    await enter(sheeting.id, { good: 40, waste: [{ phase: 'running', quantity: 30 }], overWasteReasonCode: 'machine_fault' });
    let raw = await inT((ctx) => opcs().rawMaterial(ctx, sheeting.id));
    const paper = raw.items.find((i) => i.kind === 'paper');
    expect([paper?.issued, paper?.used, paper?.withJob, paper?.uom]).toEqual([100, 70, 30, 'Sheets']);
    const step = raw.steps.find((x) => x.opcId === sheeting.id);
    expect([step?.taken, step?.good, step?.waste, step?.wasteBy]).toEqual([70, 40, 30, [{ reason: 'Machine fault', quantity: 30 }]]);
    expect(step?.startedAt).not.toBeNull();
    expect([raw.mayAsk, raw.requests.length, raw.whys.length > 0]).toEqual([true, 0, true]);
    // Ask more material: why is needed; a draft supplementary MR for wastage, its reason saying the card
    expect(await refusal(inT(async (ctx) => opcs().askMaterial(ctx, await who('admin'), sheeting.id, { itemId: t.paper, quantity: 50, why: '' })))).toMatch(/^Say why more is needed/);
    const asked = await inT(async (ctx) => opcs().askMaterial(ctx, await who('admin'), sheeting.id, { itemId: t.paper, quantity: 500, why: 'Machine fault: the feeder jammed' }));
    expect(asked.mr.status).toBe('draft');
    const [mr] = (await owner.query(`select m.mr_type, m.purpose, r.code from material_requisitions m left join reasons r on r.id = m.purpose_reason_id where m.id = $1`, [asked.mr.id])).rows;
    expect([mr.mr_type, mr.code?.toLowerCase(), mr.purpose]).toEqual(['supplementary', 'wastage', expect.stringContaining('Machine fault: the feeder jammed')]);
    raw = await inT((ctx) => opcs().rawMaterial(ctx, sheeting.id));
    expect([raw.requests.map((r) => r.number), raw.items.find((i) => i.kind === 'paper')?.extra]).toEqual([[asked.mr.number], 500]);
    const events = (await inT((ctx) => opcs().get(ctx, sheeting.id))).machineEvents;
    expect(events.map((e) => e.kind)).toEqual(['entry', 'material']);
    expect(events[1].text).toContain(asked.mr.number);

    // Something urgent: the machine runs a card; Start another refuses unless asked to pause it, then the first is on hold
    const b = await runningJob(100);
    await owner.query(`update operation_cards set machine_id = $2 where id = any($1)`, [[sheeting.id, b.ops[0].id], t.machine]);
    await owner.query(`update machines set operation_kinds = array(select distinct unnest(operation_kinds || array['sheeting'])) where id = $1`, [t.machine]);
    await inT((ctx) => screen().start(ctx, sheeting.id));
    expect((await inT((ctx) => opcs().get(ctx, b.ops[0].id))).machineRuns?.number).toBe(sheeting.number);
    expect(await refusal(inT((ctx) => screen().start(ctx, b.ops[0].id)))).toMatch(/runs .+: pause or complete it first$/);
    await inT((ctx) => screen().start(ctx, b.ops[0].id, { pauseOther: true }));
    expect([(await inT((ctx) => screen().timerOf(ctx, sheeting.id))).running, (await inT((ctx) => screen().timerOf(ctx, b.ops[0].id))).running]).toEqual([false, true]);
    expect((await docStatus(sheeting.id))).toBe('on_hold');
    // Its Entries line says all (owner 2026-12-04): how it ended, the workstation, the minutes it ran, who pressed it
    const paused = (await inT((ctx) => opcs().get(ctx, sheeting.id))).machineEvents.filter((e) => e.kind === 'paused').at(-1);
    expect([paused?.text, paused?.machineName, (paused?.minutes ?? 99) < 1, typeof paused?.by]).toEqual(['Paused for an urgent card', expect.any(String), true, 'string']);
    const started = (await inT((ctx) => opcs().get(ctx, sheeting.id))).machineEvents.find((e) => e.kind === 'started');
    expect([started?.text, typeof started?.by, typeof started?.machineName]).toEqual(['Started', 'string', 'string']);
    await inT((ctx) => screen().pause(ctx, b.ops[0].id));
  });

  test('Phase 2: an entry\'s Time Log: to after from, and no clash with another card on the workstation or for the operator (ERPNext\'s words)', async () => {
    const a = await runningJob(100);
    const b = await runningJob(100);
    // Each job's first step (it takes from the paper issued), both on the press
    const cardOf = async (j: typeof a) => (await owner.query(`select o.id, d.number from operation_cards o join documents d on d.id = o.id where o.card_id = $1 and o.kind = 'step' order by o.seq limit 1`, [j.card.id])).rows[0];
    const ca = await cardOf(a);
    const cb = await cardOf(b);
    await owner.query(`update operation_cards set machine_id = $2 where id = any($1)`, [[ca.id, cb.id], t.machine]);
    await owner.query(`update machines set operation_kinds = array(select distinct unnest(operation_kinds || array(select operation from operation_cards where id = any($2)))) where id = $1`, [t.machine, [ca.id, cb.id]]);
    ca.machine_id = t.machine;
    const day = new Date(Date.now() - 2 * 86400000).toISOString().slice(0, 10);
    expect(await refusal(enter(ca.id, { good: 10, fromTime: `${day}T10:00`, toTime: `${day}T09:00` }))).toBe('Row 1: From time must be less than to time');
    expect(await refusal(enter(ca.id, { good: 10, fromTime: `${day}T10:00` }))).toBe('Row 1: From Time and To Time fields are required');
    await enter(ca.id, { good: 10, fromTime: `${day}T10:00`, toTime: `${day}T11:00` });
    const row = (await owner.query(`select running_minutes, from_time from operation_card_rows where card_id = $1`, [ca.id])).rows[0];
    expect(Number(row.running_minutes)).toBe(60);
    expect(await refusal(enter(cb.id, { good: 10, fromTime: `${day}T10:30`, toTime: `${day}T11:30` }))).toBe(`Row 1: From Time and To Time of ${cb.number} is overlapping with ${ca.number}`);
    // Complete from the console (owner 2026-12-04): its time is what its timer measured, never refused for an overlap the
    // operator can't change (here a run over the hour typed for the other card)
    await owner.query(`update job_card_submissions set submitted_at = now() - interval '5 days' where card_id = $1`, [b.card.id]);
    await inT((ctx) => screen().start(ctx, cb.id));
    await inT((ctx) => screen().pause(ctx, cb.id));
    await owner.query(`update operation_card_timers set started_at = $2::timestamptz, ended_at = $3::timestamptz where opc_id = $1 and row_id is null`, [cb.id, `${day}T10:15:00+05:30`, `${day}T10:45:00+05:30`]);
    // ... nor for more than the day has on the machine (here 1,430 minutes typed for the other card that day)
    await owner.query(`update operation_card_rows set running_minutes = 1430 where card_id = $1`, [ca.id]);
    const measured = await inT((ctx) => screen().complete(ctx, cb.id, { good: 10, waste: [], final: false } as never));
    expect(measured.rows.map((r) => [r.runningMinutes, r.good])).toEqual([[30, 10]]);
    await owner.query(`update operation_card_rows set running_minutes = 60 where card_id = $1`, [ca.id]);
    // Job Capacity 2: two cards may run side by side on it
    await owner.query(`update machines set production_capacity = 2 where id = $1`, [ca.machine_id]);
    await enter(cb.id, { good: 10, fromTime: `${day}T10:30`, toTime: `${day}T11:30` });
  });

  // ── Production Planning Phase 1 (owner 2026-12-01; ERPNext: Work Order Planned Start/End Date, Job Capacity,
  //    Workstation Type, Time Between Operations, CapacityError, Job Card Scheduled Time) ──
  const reopenSteps = async (cardId: string) => {
    await setStatus(cardId, 'not_started');
    await owner.query(`update documents set status = 'open' where id in (select id from operation_cards where card_id = $1)`, [cardId]);
  };
  const pressOf = async (cardId: string) => (await inT((ctx) => jobs().job(ctx, cardId))).operations.find((o) => o.operation === 'printing') as { id: string; number: string };

  test('Phase 1: Planned Start Date drives the booking; Planned End Date is the latest booked end; Scheduled Time rows are the working slots', async () => {
    await shiftsAt();
    const j = await runningJob(100);
    await reopenSteps(j.card.id);
    await inT((ctx) => app.get(ProductionJobService).setPlannedStart(ctx, j.card.id, { plannedStartDate: '2026-11-23T10:00' }));
    const job = await inT((ctx) => jobs().job(ctx, j.card.id));
    const starts = job.operationRows.filter((o) => o.plannedStartTime).map((o) => local(o.plannedStartTime) as string);
    expect(starts.length).toBeGreaterThan(0);
    expect(starts.every((x) => x >= '2026-11-23T10:00')).toBe(true);
    const ends = job.operationRows.filter((o) => o.plannedEndTime).map((o) => new Date(o.plannedEndTime as Date).getTime());
    expect(new Date(job.plannedEndDate as Date).getTime()).toBe(Math.max(...ends));
    expect(local(job.plannedStartDate)).toBe('2026-11-23T10:00');
    // Each booked card's Scheduled Time: slots inside its booking, adding up to its planned minutes
    const press = await pressOf(j.card.id);
    const slots = (await owner.query(`select from_time, to_time, time_in_mins from operation_card_scheduled_times where opc_id = $1 order by line_no`, [press.id])).rows;
    const [card] = (await owner.query(`select planned_start, planned_end, coalesce(setup_minutes, 0) + coalesce(run_minutes, 0) as m from operation_cards where id = $1`, [press.id])).rows;
    expect(slots.length).toBeGreaterThan(0);
    expect(new Date(slots[0].from_time).getTime()).toBe(new Date(card.planned_start).getTime());
    expect(new Date(slots[slots.length - 1].to_time).getTime()).toBe(new Date(card.planned_end).getTime());
    expect(Math.round(slots.reduce((t: number, x: { time_in_mins: string }) => t + Number(x.time_in_mins), 0))).toBe(Math.ceil(Number(card.m)));
    // The end before the start is refused by the database
    await expect(owner.query(`update job_cards set planned_end_date = planned_start_date - interval '1 day' where id = $1`, [j.card.id])).rejects.toThrow(/job_cards_planned_dates/);
  });

  test('Phase 1: no free slot within the Capacity Planning days: warned and kept on the card (default), or refused with ERPNext\'s words', async () => {
    await shiftsAt();
    await inT((ctx) => app.get(SettingsService).set(ctx, PLANNING_DAYS, 1));
    const j = await runningJob(100);
    await reopenSteps(j.card.id);
    await owner.query(`update operation_cards set run_minutes = 5000 where card_id = $1 and operation = 'printing'`, [j.card.id]);
    const plan = await inT((ctx) => planning().planJob(ctx, j.card.id, { from: '2026-11-23T08:00' }));
    const why = 'Unable to find the time slot in the next 1 days for the operation Printing. Please increase the \'Capacity Planning For (Days)\' in the Manufacturing Settings.';
    expect(plan.skipped.map((x) => x.why)).toContain(why);
    const press = await pressOf(j.card.id);
    expect((await owner.query(`select booking_note from operation_cards where id = $1`, [press.id])).rows[0].booking_note).toBe(why);
    await inT((ctx) => app.get(SettingsService).set(ctx, NO_SLOT, 'refuse'));
    expect(await refusal(inT((ctx) => planning().planJob(ctx, j.card.id, { from: '2026-11-23T08:00' })))).toBe(why);
  });

  test('Phase 1: Job Capacity: a capacity 2 press runs two jobs side by side; the third waits; the gap between jobs is kept', async () => {
    await shiftsAt();
    await inT((ctx) => app.get(SettingsService).set(ctx, PLAN_ON_SUBMIT, false));
    const jobsMade = [await runningJob(100), await runningJob(100), await runningJob(100)];
    for (const j of jobsMade) await reopenSteps(j.card.id);
    const pressId = (await owner.query(`select machine_id from operation_cards where card_id = $1 and operation = 'printing'`, [jobsMade[0].card.id])).rows[0].machine_id;
    await owner.query(`update machines set production_capacity = 2 where id = $1`, [pressId]);
    await inT((ctx) => app.get(SettingsService).set(ctx, MINS_BETWEEN_OPERATIONS, 15));
    const starts: number[] = [];
    const ends: number[] = [];
    for (const j of jobsMade) {
      const plan = await inT((ctx) => planning().planJob(ctx, j.card.id, { from: '2026-11-23T08:00' }));
      const p = plan.booked.find((b) => b.machineName === 'Heidelberg CD 102') as { from: string; to: string };
      starts.push(new Date(`${p.from}:00+05:30`).getTime()); ends.push(new Date(`${p.to}:00+05:30`).getTime());
    }
    expect(starts[1]).toBe(starts[0]);
    // The third: after the first of the two ends, plus 15 minutes
    expect(starts[2]).toBe(Math.min(ends[0], ends[1]) + 15 * 60_000);
  });

  test('Phase 1: Workstation Type: a step of a type is booked on the free active workstation of the type that finishes it first', async () => {
    await shiftsAt();
    await inT((ctx) => app.get(SettingsService).set(ctx, PLAN_ON_SUBMIT, false));
    const [a, b] = [await runningJob(100), await runningJob(100)];
    for (const j of [a, b]) await reopenSteps(j.card.id);
    const pressId = (await owner.query(`select machine_id from operation_cards where card_id = $1 and operation = 'printing'`, [a.card.id])).rows[0].machine_id;
    // A second press of the same type
    const type = (await owner.query(`select machine_type_id as id from machines where id = $1`, [pressId])).rows[0];
    const other = await inT((ctx) => app.get(MachinesService).create(ctx, { name: 'Komori GL40', machineType: 'Printing' }));
    await owner.query(`update machines m set operation_kinds = p.operation_kinds, plant_id = p.plant_id, speed_per_hour = p.speed_per_hour from machines p where p.id = $1 and m.id = $2`, [pressId, other.id]);
    await owner.query(`update operation_cards set machine_type_id = $2 where card_id = any($1) and operation = 'printing'`, [[a.card.id, b.card.id], type.id]);
    expect(type.id).toBeTruthy();
    const pa = await inT((ctx) => planning().planJob(ctx, a.card.id, { from: '2026-11-23T08:00' }));
    const pb = await inT((ctx) => planning().planJob(ctx, b.card.id, { from: '2026-11-23T08:00' }));
    const pressA = pa.booked.find((x) => x.operation === 'Printing') as { machineName: string; from: string };
    const pressB = pb.booked.find((x) => x.operation === 'Printing') as { machineName: string; from: string };
    // Both start at 08:00, each on its own press of the type
    expect(pressA.from).toBe(pressB.from);
    expect(new Set([pressA.machineName, pressB.machineName]).size).toBe(2);
    expect(other.id).toBeTruthy();
  });

  test('Phase 1: book by hand keeps the step order and moves the steps after it; a stopped job frees its machines and Re-open books them again', async () => {
    await shiftsAt();
    const j = await runningJob(100);
    await reopenSteps(j.card.id);
    // The step after printing gets a workstation too (the fixture has the press only)
    const steps = (await owner.query(`select id, operation, machine_id from operation_cards where card_id = $1 and kind = 'step' order by seq`, [j.card.id])).rows;
    const printing = steps.findIndex((x: { operation: string }) => x.operation === 'printing');
    const cutter = await inT((ctx) => app.get(MachinesService).create(ctx, { name: 'Bobst die cutter', machineType: 'Die cutting' }));
    await owner.query(`update machines set plant_id = (select plant_id from machines where id = $2) where id = $1`, [cutter.id, steps[printing].machine_id]);
    await owner.query(`update operation_cards set machine_id = $2, run_minutes = 60 where id = $1`, [steps[printing + 1].id, cutter.id]);
    const plan = await inT((ctx) => planning().planJob(ctx, j.card.id, { from: '2026-11-23T08:00' }));
    expect(plan.booked.length).toBe(2);
    // Its first two booked steps: the second takes from the first
    const [press, after] = plan.booked;
    // The second booked before the first ends: refused with the sequence words
    expect(await refusal(inT((ctx) => planning().bookCard(ctx, after.id, { start: press.from })))).toMatch(/As per the sequence of the operations in the work order/);
    // The first moved a day later: the steps after it follow it
    const moved = await inT((ctx) => planning().bookCard(ctx, press.id, { start: '2026-11-24T08:00' }));
    expect(moved.later?.booked.every((b) => b.from >= moved.to)).toBe(true);
    // Stopped: its open steps are unbooked (bug 6); re-opened: booked again
    await setStatus(j.card.id, 'in_process');
    await inT((ctx) => app.get(ProductionJobService).stop(ctx, j.card.id, { reason: 'client payment pending' }));
    expect((await owner.query(`select count(*)::int as n from operation_cards o join documents d on d.id = o.id where o.card_id = $1 and d.status = 'open' and o.planned_start is not null`, [j.card.id])).rows[0].n).toBe(0);
    await inT((ctx) => app.get(ProductionJobService).reopen(ctx, j.card.id));
    expect((await owner.query(`select count(*)::int as n from operation_cards o join documents d on d.id = o.id where o.card_id = $1 and d.status = 'open' and o.planned_start is not null`, [j.card.id])).rows[0].n).toBeGreaterThan(0);
  });

  test('F12: over the screens\' API: a job planned, a card booked by hand and unbooked, the board, a holiday; the rights', async () => {
    await shiftsAt();
    const j = await runningJob(100);
    const id = legacyId(j.card.id);
    await setStatus(j.card.id, 'not_started');
    await owner.query(`update documents set status = 'open' where id in (select id from operation_cards where card_id = $1)`, [j.card.id]);
    const planned = await http().post(`/compat/admin/production-jobs/${id}/plan`).set(as('planner')).send({ from: '2026-11-23T08:00' });
    expect([planned.status, planned.body.message]).toEqual([200, expect.stringMatching(new RegExp(`^${j.card.number}: \\d+ steps? booked`))]);
    expect((await http().post(`/compat/admin/production-jobs/${id}/plan`).set(as('store')).send({})).status).toBe(403);
    const board = (await http().get('/compat/admin/machine-planning?from=2026-11-23&days=7').set(as('planner'))).body.data;
    expect(board.machines.find((m: { name: string }) => m.name === 'Heidelberg CD 102').bookings.length).toBe(1);
    const printing = planned.body.data.operations.find((o: { operation: string }) => o.operation === 'printing');
    expect((await http().post(`/compat/admin/operation-cards/${printing._id}/unbook`).set(as('planner'))).status).toBe(200);
    const booked = await http().post(`/compat/admin/operation-cards/${printing._id}/book`).set(as('planner')).send({ start: '2026-11-27T10:00' });
    expect([booked.status, booked.body.message]).toEqual([200, expect.stringMatching(/booked: 2026-11-27 10:00 to 2026-11-27/)]);
    const holiday = await http().post('/compat/admin/machine-planning/holidays').set(as('planner')).send({ day: '2026-12-25', name: 'Christmas' });
    expect([holiday.status, holiday.body.message]).toEqual([201, '2026-12-25 is a holiday: Christmas']);
    // Each holiday says its plant, each machine has its own plant's working time; the page offers the user's plants
    const december = (await http().get(`/compat/admin/machine-planning?from=2026-12-21&days=7&plantId=${legacyId(t.ahd)}`).set(as('planner'))).body.data;
    expect(december.holidays.find((h: { day: string }) => h.day === '2026-12-25')?.plantId).toBe(legacyId(t.ahd));
    expect(december.plantId).toBe(legacyId(t.ahd));
    expect(december.plants.map((p: { _id: string }) => p._id)).toContain(legacyId(t.ahd));
    expect(december.machines.every((m: { windows: unknown }) => Array.isArray(m.windows))).toBe(true);
    expect(december.machines.some((m: { placeKind: string }) => m.placeKind === 'job_worker')).toBe(false);
    expect((await http().post(`/compat/admin/machine-planning/holidays/${holiday.body.data._id}/remove`).set(as('planner'))).status).toBe(200);
  });

  test('Holiday List (ERPNext; 0234): capacity planning skips the days of the machine\'s own list, else its plant\'s, else its company\'s; Allow Production on Holidays books them', async () => {
    await shiftsAt();
    const lists = app.get(HolidayListsService);
    const j = await runningJob(100);
    await setStatus(j.card.id, 'not_started');
    await owner.query(`update documents set status = 'open' where id in (select id from operation_cards where card_id = $1)`, [j.card.id]);
    const press = (await inT((ctx) => jobs().job(ctx, j.card.id))).operations.find((o) => o.operation === 'printing') as { id: string };
    const notWorking = /is not Heidelberg CD 102's working time/;
    const book = (start: string) => refusal(inT((ctx) => planning().bookCard(ctx, press.id, { start })));
    // The company's list: Tuesday 24 November off everywhere; the whole job is planned past it
    const company = await inT((ctx) => lists.create(ctx, { holidayListName: 'Company Holidays 2026', fromDate: '2026-01-01', toDate: '2026-12-31', holidays: [{ holidayDate: '2026-11-24', description: 'Company day' }] }));
    await inT((ctx) => app.get(OrgService).updateCompany(ctx, t.companyId, { defaultHolidayListId: company.id }));
    expect(await book('2026-11-24T09:00')).toMatch(notWorking);
    const plan = await inT((ctx) => planning().planJob(ctx, j.card.id, { from: '2026-11-24T08:00' }));
    expect(plan.booked.length).toBeGreaterThan(0);
    expect(plan.booked.every((b) => b.from >= '2026-11-25')).toBe(true);
    // The plant's own list wins over the company's: the 24th is worked, the 25th is off
    const plant = await inT((ctx) => lists.create(ctx, { holidayListName: 'Ahmedabad Holidays', fromDate: '2026-11-01', toDate: '2026-11-30', holidays: [{ holidayDate: '2026-11-25', description: 'Plant day' }] }));
    await inT((ctx) => app.get(OrgService).updatePlant(ctx, t.ahd, { defaultHolidayListId: plant.id }));
    expect(await book('2026-11-24T09:00')).toBeNull();
    expect(await book('2026-11-25T09:00')).toMatch(notWorking);
    // The machine's own list wins over both
    const own = await inT((ctx) => lists.create(ctx, { holidayListName: 'Press maintenance', fromDate: '2026-11-01', toDate: '2026-11-30', holidays: [{ holidayDate: '2026-11-27', description: 'Press service' }] }));
    await inT((ctx) => app.get(MachinesService).update(ctx, t.machine, { holidayListId: own.id }));
    expect(await book('2026-11-25T09:00')).toBeNull();
    expect(await book('2026-11-27T09:00')).toMatch(notWorking);
    // Allow Production on Holidays: booked on it
    await inT((ctx) => app.get(SettingsService).set(ctx, PRODUCTION_ON_HOLIDAYS, true));
    expect(await book('2026-11-27T09:00')).toBeNull();
    // An inactive list stays with the machine that has it, but no other machine may take it
    await inT((ctx) => lists.setStatus(ctx, own.id, 0, 'Service moved'));
    expect((await inT((ctx) => app.get(MachinesService).update(ctx, t.machine, { name: 'Heidelberg CD 102', holidayListId: own.id }))).holidayListId).toBe(own.id);
    expect(await refusal(inT((ctx) => app.get(OrgService).updatePlant(ctx, t.vapi, { defaultHolidayListId: own.id })))).toBe('Holiday List Press maintenance is inactive: choose an active one');
  });

  test('Holiday List: its holidays between its dates, once each, in date order; Add Weekly Holidays adds every such weekday not there yet; Total Holidays follows the rows', async () => {
    const lists = app.get(HolidayListsService);
    expect(await refusal(inT((ctx) => lists.create(ctx, { holidayListName: 'Bad', fromDate: '2026-12-31', toDate: '2026-01-01' })))).toBe('To Date 2026-01-01 is before From Date 2026-12-31');
    expect(await refusal(inT((ctx) => lists.create(ctx, { holidayListName: 'Bad', fromDate: '2026-01-01', toDate: '2026-01-31', holidays: [{ holidayDate: '2026-02-01', description: 'Out' }] }))))
      .toBe('Holidays row 1: 2026-02-01 is not between the From Date 2026-01-01 and the To Date 2026-01-31');
    const l = await inT((ctx) => lists.create(ctx, {
      holidayListName: 'January 2026', fromDate: '2026-01-01', toDate: '2026-01-31',
      holidays: [{ holidayDate: '2026-01-26', description: 'Republic Day' }, { holidayDate: '2026-01-14', description: 'Uttarayan' }],
    }));
    expect([l.totalHolidays, l.holidays.map((h) => [h.lineNo, h.holidayDate])]).toEqual([2, [[1, '2026-01-14'], [2, '2026-01-26']]]);
    expect(await refusal(inT((ctx) => lists.create(ctx, { holidayListName: 'january 2026', fromDate: '2026-01-01', toDate: '2026-01-31' })))).toBe('Holiday List January 2026 already exists');
    expect(await refusal(inT((ctx) => lists.addWeeklyHolidays(ctx, l.id, {})))).toBe('Choose the Weekly Off day first');
    // Sundays of January 2026: 4, 11, 18, 25
    const sundays = await inT((ctx) => lists.addWeeklyHolidays(ctx, l.id, { weeklyOff: 'Sunday' }));
    expect([sundays.added, sundays.totalHolidays, sundays.weeklyOff]).toEqual([4, 6, 'Sunday']);
    expect(sundays.holidays.filter((h) => h.weeklyOff).map((h) => [h.holidayDate, h.description])).toEqual([['2026-01-04', 'Sunday'], ['2026-01-11', 'Sunday'], ['2026-01-18', 'Sunday'], ['2026-01-25', 'Sunday']]);
    expect(sundays.holidays.map((h) => h.lineNo)).toEqual([1, 2, 3, 4, 5, 6]);
    // Again: nothing more; Monday 26 (Republic Day) is not doubled by Mondays
    expect((await inT((ctx) => lists.addWeeklyHolidays(ctx, l.id, { weeklyOff: 'Sunday' }))).added).toBe(0);
    const mondays = await inT((ctx) => lists.addWeeklyHolidays(ctx, l.id, { weeklyOff: 'Monday' }));
    expect([mondays.added, mondays.totalHolidays]).toEqual([3, 9]);
    // A narrower list can't leave a holiday outside it; a kept day keeps its row
    const keep = mondays.holidays.find((h) => h.holidayDate === '2026-01-14') as { id: string };
    expect(await refusal(inT((ctx) => lists.update(ctx, l.id, { toDate: '2026-01-20' })))).toBe('Holiday 2026-01-25 (Sunday) would not be between the From Date 2026-01-01 and the To Date 2026-01-20: take it off first');
    const narrowed = await inT((ctx) => lists.update(ctx, l.id, { toDate: '2026-01-20', holidays: mondays.holidays.filter((h) => h.holidayDate <= '2026-01-20') }));
    // 14 January, Sundays 4, 11, 18 and Mondays 5, 12, 19
    expect([narrowed.toDate, narrowed.totalHolidays, narrowed.holidays.find((h) => h.holidayDate === '2026-01-14')?.id]).toEqual(['2026-01-20', 7, keep.id]);
    // The database holds it too
    expect(await refusal(owner.query(`insert into holidays (tenant_id, holiday_list_id, holiday_date, description) values ($1, $2, '2026-03-01', 'Out')`, [t.tenantId, l.id]))).toMatch(/is not between the From Date 2026-01-01 and the To Date 2026-01-20/);
  });

  test('Holiday List half days (ERPNext Is Half Day): count 0.5 in Total Holidays; the list\'s Is Half Day goes on the weekly offs it adds; planning still keeps the day off', async () => {
    const lists = app.get(HolidayListsService);
    const l = await inT((ctx) => lists.create(ctx, {
      holidayListName: 'February 2026 half days', fromDate: '2026-02-01', toDate: '2026-02-28',
      holidays: [{ holidayDate: '2026-02-15', description: 'Maha Shivratri', isHalfDay: true }, { holidayDate: '2026-02-26', description: 'Holi' }],
    }));
    expect([l.totalHolidays, l.holidays.map((h) => h.isHalfDay)]).toEqual([1.5, [true, false]]);
    // Saturdays of February 2026 (7, 14, 21, 28) added as half days
    const sat = await inT((ctx) => lists.addWeeklyHolidays(ctx, l.id, { weeklyOff: 'Saturday', isHalfDay: true }));
    expect([sat.added, sat.totalHolidays, sat.isHalfDay, sat.holidays.filter((h) => h.weeklyOff).every((h) => h.isHalfDay)]).toEqual([4, 3.5, true, true]);
    // A half day made whole: the total follows
    const whole = await inT((ctx) => lists.update(ctx, l.id, { holidays: sat.holidays.map((h) => ({ ...h, isHalfDay: h.holidayDate === '2026-02-15' ? false : h.isHalfDay })) }));
    expect(whole.totalHolidays).toBe(4);
    // Capacity planning reads every date of the list (ERPNext's Workstation: get_holidays), a half day too
    expect(await inT((ctx) => lists.datesIn(ctx, l.id))).toContain('2026-02-07');
  });

  test('Machine Planning\'s Add holiday goes on the plant\'s default Holiday List (made when it has none)', async () => {
    const lists = app.get(HolidayListsService);
    await inT((ctx) => planning().addHoliday(ctx, t.ahd, { day: '2026-12-25', name: 'Christmas' }));
    const [{ default_holiday_list_id: listId }] = (await owner.query('select default_holiday_list_id from plants where id = $1', [t.ahd])).rows;
    const list = await inT((ctx) => lists.get(ctx, listId));
    expect([list.holidayListName, list.fromDate, list.toDate, list.holidays.map((h) => h.holidayDate)]).toEqual(['Ahmedabad Holidays', '2026-01-01', '2026-12-31', ['2026-12-25']]);
    // A day of another year widens the list
    const h = await inT((ctx) => planning().addHoliday(ctx, t.ahd, { day: '2027-01-26', name: 'Republic Day' }));
    expect((await inT((ctx) => lists.get(ctx, listId))).toDate).toBe('2027-12-31');
    await inT((ctx) => planning().removeHoliday(ctx, h.id));
    expect((await inT((ctx) => lists.get(ctx, listId))).holidays.map((x) => x.holidayDate)).toEqual(['2026-12-25']);
  });

  test('Manufacturing Settings › Enforce Time Logs: on, a card is completed only with its time; off (the default), as before', async () => {
    const { ops: [sheeting, printing] } = await runningJob(100);
    await inT((ctx) => app.get(SettingsService).set(ctx, ENFORCE_TIME_LOGS, true));
    expect(await refusal(enter(sheeting.id, { good: 100, final: true }))).toBe(`${sheeting.number} can't be completed without its time logs: enter the make-ready or running minutes (Manufacturing Settings › Enforce Time Logs)`);
    expect((await enter(sheeting.id, { good: 100, final: true, runningMinutes: 30 })).status).toBe('completed');
    await inT((ctx) => app.get(SettingsService).clear(ctx, ENFORCE_TIME_LOGS));
    expect((await enter(printing.id, { good: 200, final: true })).status).toBe('completed');
  });

  test('the edit-conflict check on a Production Job (ERPNext comparison 2026-12-01): an action made on a copy someone else changed since is refused', async () => {
    await shiftsAt();
    const j = await runningJob(100);
    const id = legacyId(j.card.id);
    await setStatus(j.card.id, 'not_started');
    await owner.query(`update documents set status = 'open' where id in (select id from operation_cards where card_id = $1)`, [j.card.id]);
    const loaded = (await http().get(`/compat/admin/production-jobs/${id}`).set(as('planner'))).body.data.__v;
    expect(Number.isInteger(loaded) && loaded > 0).toBe(true);
    // Someone plans it first (from the page loaded then): done, and its version moves on
    const first = await http().post(`/compat/admin/production-jobs/${id}/plan`).set(as('planner')).send({ from: '2026-11-23T08:00', __v: loaded });
    expect(first.status).toBe(200);
    const now = (await http().get(`/compat/admin/production-jobs/${id}`).set(as('planner'))).body.data.__v;
    expect(now).not.toBe(loaded);
    // The other copy, loaded before: refused with the Reload message, nothing done
    const stale = await http().post(`/compat/admin/production-jobs/${id}/stop`).set(as('planner')).send({ reason: 'machine broke down', __v: loaded });
    expect([stale.status, stale.body.message, stale.body.errorCode]).toEqual([409, 'This job was changed by someone else after you opened it. Reload to see their changes.', 'ERR_3004']);
    expect((await owner.query(`select status from documents where id = $1`, [j.card.id])).rows[0].status).toBe('not_started');
    // Without a version (an older screen, a script) it is not checked, as before
    expect((await http().post(`/compat/admin/production-jobs/${id}/plan`).set(as('planner')).send({ from: '2026-11-23T08:00' })).status).toBe(200);
  });

  test('Machine hours and the planning settings (ERPNext: the Workstation\'s working hours, Manufacturing Settings): a machine\'s own hours; minutes between operations; products side by side; overtime; production on holidays', async () => {
    await shiftsAt();
    const j = await runningJob(100);
    await setStatus(j.card.id, 'not_started');
    await owner.query(`update documents set status = 'open' where id in (select id from operation_cards where card_id = $1)`, [j.card.id]);
    const { rows: [press] } = await owner.query(`select id, machine_id from operation_cards where card_id = $1 and operation = 'printing'`, [j.card.id]);
    // Its hours: checked, overlap refused; none back to the plant's shifts
    expect(await refusal(inT((ctx) => planning().setHours(ctx, press.machine_id, { hours: [{ startsAt: '9', endsAt: '13:00' }] })))).toBe('Row 1: give the from and to times (HH:mm)');
    expect(await refusal(inT((ctx) => planning().setHours(ctx, press.machine_id, { hours: [{ startsAt: '08:00', endsAt: '12:00' }, { startsAt: '11:00', endsAt: '14:00' }] })))).toMatch(/^Rows 1 and 2 overlap/);
    expect(await refusal(inT((ctx) => planning().setHours(ctx, press.machine_id, { hours: [{ startsAt: '22:00', endsAt: '06:00' }, { startsAt: '05:00', endsAt: '07:00' }] })))).toMatch(/^Rows 1 and 2 overlap/);
    expect((await inT((ctx) => planning().setHours(ctx, press.machine_id, { hours: [{ startsAt: '09:00', endsAt: '13:00' }] }))).hours).toEqual([{ startsAt: '09:00', endsAt: '13:00', enabled: true }]);
    // Planned: the press only in its hours; each step 10 minutes (the default) after the one it takes from
    const at = (local: string) => new Date(`${local}:00Z`).getTime();
    const plan = await inT((ctx) => planning().planJob(ctx, j.card.id, { from: '2026-11-23T08:00' }));
    const printing = plan.booked.find((b) => b.id === press.id) as { from: string; to: string };
    expect(printing.from.slice(11) >= '09:00' && printing.from.slice(11) < '13:00' && printing.to.slice(11) <= '13:00').toBe(true);
    for (let i = 1; i < plan.booked.length; i += 1) expect(at(plan.booked[i].from) - at(plan.booked[i - 1].to)).toBeGreaterThanOrEqual(10 * 60000);
    const board = await inT((ctx) => planning().board(ctx, { plantIds: [t.ahd], from: '2026-11-23', days: 2 }));
    const row = board.machines.find((m) => m.id === press.machine_id) as (typeof board.machines)[number];
    expect([row.hours, row.windows?.[0]]).toEqual([[{ startsAt: '09:00', endsAt: '13:00' }], { from: '2026-11-23T09:00', to: '2026-11-23T13:00' }]);
    expect(board.rules).toEqual({ gapMinutes: 10, overtime: false, onHolidays: false, days: 30 });
    // A step taking from the sheets, not from printing (a ganged product): booked beside printing, not after it
    await inT((ctx) => app.get(SettingsService).set(ctx, MINS_BETWEEN_OPERATIONS, 0));
    await owner.query(`update operation_cards set sob_id = (select sob_id from operation_cards where card_id = $1 and sob_id is not null limit 1) where id = $2`, [j.card.id, press.id]);
    await owner.query(`update operation_cards set sob_id = null where card_id = $1 and operation <> 'printing'`, [j.card.id]);
    const cutter = await inT((ctx) => app.get(MachinesService).create(ctx, { name: 'Polar 115', machineType: 'Cutting' } as never));
    await owner.query(`update operation_cards set machine_id = $2, setup_minutes = 0, run_minutes = 30 where card_id = $1 and operation <> 'printing'`, [j.card.id, cutter.id]);
    const side = await inT((ctx) => planning().planJob(ctx, j.card.id, { from: '2026-11-23T08:00' }));
    const [sheeting, , packing] = j.ops;
    const sheetingAt = side.booked.find((b) => b.id === sheeting.id) as { to: string };
    const packingAt = side.booked.find((b) => b.id === packing.id) as { from: string };
    const printingAt = side.booked.find((b) => b.id === press.id) as { to: string };
    expect([!!sheetingAt, !!packingAt, !!printingAt]).toEqual([true, true, true]);
    expect(packingAt.from >= sheetingAt.to).toBe(true);
    expect(packingAt.from < printingAt.to).toBe(true);
    // By hand: night refused, then allowed with overtime; a holiday and a Sunday refused, then allowed with production on holidays
    expect(await refusal(inT((ctx) => planning().bookCard(ctx, press.id, { start: '2026-11-25T03:00' })))).toMatch(/is not .*'s working time \(its working hours, working days and holidays\)/);
    await inT((ctx) => app.get(SettingsService).set(ctx, ALLOW_OVERTIME, true));
    expect((await inT((ctx) => planning().bookCard(ctx, press.id, { start: '2026-11-25T03:00' }))).from).toBe('2026-11-25T03:00');
    await inT((ctx) => app.get(SettingsService).set(ctx, ALLOW_OVERTIME, false));
    await inT((ctx) => planning().addHoliday(ctx, t.ahd, { day: '2026-11-26', name: 'Gurpurab' }));
    expect(await refusal(inT((ctx) => planning().bookCard(ctx, press.id, { start: '2026-11-26T10:00' })))).toMatch(/is not .*'s working time/);
    expect(await refusal(inT((ctx) => planning().bookCard(ctx, press.id, { start: '2026-11-29T10:00' })))).toMatch(/is not .*'s working time/);
    await inT((ctx) => app.get(SettingsService).set(ctx, PRODUCTION_ON_HOLIDAYS, true));
    expect((await inT((ctx) => planning().bookCard(ctx, press.id, { start: '2026-11-26T10:00' }))).from).toBe('2026-11-26T10:00');
    expect((await inT((ctx) => planning().bookCard(ctx, press.id, { start: '2026-11-29T10:00' }))).from).toBe('2026-11-29T10:00');
    // Over the API, the planner sets the hours; the store may not
    const id = legacyId(press.machine_id);
    const set = await http().post(`/compat/admin/machine-planning/machines/${id}/hours`).set(as('planner')).send({ hours: [] });
    expect([set.status, set.body.message]).toEqual([200, expect.stringMatching(/works the plant's shifts$/)]);
    expect((await http().post(`/compat/admin/machine-planning/machines/${id}/hours`).set(as('store')).send({ hours: [] })).status).toBe(403);
    expect((await http().get(`/compat/admin/machine-planning/machines/${id}/hours`).set(as('planner'))).body.data.hours).toEqual([]);
  });

  // ── F13: the machine screen and the Plant Floor (ERPNext: Job Card Start / Pause / Complete, Workstation, Plant Floor) ──
  const screen = () => app.get(MachineScreenService);
  /** The card's runs moved back: started `ago` minutes ago (a run ended, `long` minutes long) */
  const runsBack = (opcId: string, ago: number, long?: number) => owner.query(
    `update operation_card_timers set started_at = now() - make_interval(mins => $2), ended_at = case when ended_at is null then null else now() - make_interval(mins => $2) + make_interval(mins => $3) end where opc_id = $1 and row_id is null and started_at > now() - interval '1 minute'`,
    [opcId, ago, long ?? 0]);

  test('Start waits until the step before gave something (owner 2026-11-22, the ERPNext check); a machine is never booked for more time than the day has (the setting, stop)', async () => {
    const j = await runningJob(100);
    const [sheeting, printingOp] = j.ops;
    // ERPNext's words (OperationSequenceError)
    expect(await refusal(inT((ctx) => screen().start(ctx, printingOp.id)))).toMatch(new RegExp(`^As per the sequence of the operations in the work order .*, complete the operation .* before the operation Printing\\. \\(${printingOp.number}: .* has given nothing for it so far\\)$`));
    await enter(sheeting.id, { good: 40, runningMinutes: 1000 });
    expect((await inT((ctx) => screen().start(ctx, printingOp.id))).running).toBe(true);
    await inT((ctx) => screen().pause(ctx, printingOp.id));
    // 1,000 minutes on its machine today: 500 more is over the day
    expect(await refusal(enter(sheeting.id, { good: 40, runningMinutes: 500 }))).toMatch(/^Cutter would have 1500 minutes on \d{4}-\d{2}-\d{2}: more than the 1440 the day has \(1000 entered already, 500 in this entry\)\. Enter the real running minutes$/);
    await inT((ctx) => app.get(SettingsService).set(ctx, DESK_TIME_CHECK, 'off'));
    try {
      expect((await enter(sheeting.id, { good: 40, runningMinutes: 500 })).totals.good).toBe(80);
    } finally {
      await inT((ctx) => app.get(SettingsService).set(ctx, DESK_TIME_CHECK, 'stop'));
    }
  });

  test('F13: Start, Pause, Resume and Complete on the machine: its runs are measured and become its entry; one card at a time on a machine', async () => {
    const j = await runningJob(100);
    const [sheeting, printingOp] = j.ops;
    await enter(sheeting.id, { good: 100 });
    expect(await refusal(inT((ctx) => screen().complete(ctx, printingOp.id, { good: 10 })))).toMatch(/has not been started on its machine/);
    expect((await inT((ctx) => screen().start(ctx, printingOp.id))).running).toBe(true);
    expect(await refusal(inT((ctx) => screen().start(ctx, printingOp.id)))).toMatch(/is running already/);
    // A second job's printing on the same press waits
    const other = await runningJob(100);
    await enter(other.ops[0].id, { good: 100 });
    expect(await refusal(inT((ctx) => screen().start(ctx, other.ops[1].id)))).toBe(`Heidelberg CD 102 runs ${printingOp.number}: pause or complete it first`);
    // 30 minutes, paused; resumed for 15 more; completed: one entry of 45 running minutes
    await inT((ctx) => screen().pause(ctx, printingOp.id));
    await runsBack(printingOp.id, 60, 30);
    expect(await refusal(inT((ctx) => screen().pause(ctx, printingOp.id)))).toMatch(/is not running/);
    await inT((ctx) => screen().start(ctx, printingOp.id));
    await runsBack(printingOp.id, 15);
    expect((await inT((ctx) => screen().timerOf(ctx, printingOp.id))).minutes).toBe(45);
    const done = await inT((ctx) => screen().complete(ctx, printingOp.id, { good: 150 }));
    expect([done.rows.at(-1)?.runningMinutes, done.rows.at(-1)?.machineName, done.totals.good]).toEqual([45, 'Heidelberg CD 102', 150]);
    expect((await inT((ctx) => screen().timerOf(ctx, printingOp.id)))).toMatchObject({ running: false, minutes: 0, runs: 0 });
    // Its entry reversed: its runs count again
    await inT((ctx) => opcs().reverseLast(ctx, printingOp.id, 'wrong count on the press'));
    expect((await inT((ctx) => screen().timerOf(ctx, printingOp.id))).minutes).toBe(45);
  });

  test('Start needs the step\'s share of its floor items on the Production Floor, not just some (audit 2026-12-13, the PDF: verify the required floor stock at each start): too little refused, naming it; enough, it starts (the setting off: any amount, as the other tests here)', async () => {
    await inT((ctx) => app.get(SettingsService).set(ctx, START_NEEDS_FLOOR_SHARE, true));
    await owner.query(`update items set stock_section = 'floor' where id = $1`, [t.inks.c]);
    const floor = await floorPlace();
    const put = (quantity: number) => inT((ctx) => app.get(StockLedgerService).post(ctx, { lines: [{ movementType: 'opening', itemId: t.inks.c, storageLocationId: floor.id, quantity, rate: 600 }] }));
    await put(3);
    ownFloorStock.add(t.inks.c);
    onTestFinished(() => { ownFloorStock.delete(t.inks.c); });
    const { ops: [sheeting, printing] } = await runningJob(100);
    await enter(sheeting.id, { good: 100, final: true });
    // Most of it used up by others since: 0.001 Kg left on the floor (the balance set by hand, its movements left as they are)
    allowInvariantBreaksInThisTest(['stock-balance'], 'the floor balance is cut to 0.001 by SQL to test the Start check');
    await owner.query(`update stock_balances set quantity = 0.001 where item_id = $1 and storage_location_id = $2 and quantity > 0`, [t.inks.c, floor.id]);
    const cyan = (await inT((ctx) => opcs().entryForm(ctx, printing.id))).floorStock.find((l) => l.itemId === t.inks.c) as { need: number; itemName: string; uom: string };
    expect(cyan.need).toBeGreaterThan(0.001);
    expect(await refusal(inT((ctx) => screen().start(ctx, printing.id)))).toContain(`can't start yet: the Production Floor has too little ${cyan.itemName} (0.001 of the ${cyan.need} ${cyan.uom} this step needs`);
    // Enough brought to the floor: it starts
    await put(3);
    expect((await inT((ctx) => screen().start(ctx, printing.id))).running).toBe(true);
  });

  test('Complete pressed twice at once (audit 2026-12-13: a double tap could save the run twice): one entry, the second refused', async () => {
    const j = await runningJob(100);
    const [sheeting, printingOp] = j.ops;
    await enter(sheeting.id, { good: 100 });
    await inT((ctx) => screen().start(ctx, printingOp.id));
    await runsBack(printingOp.id, 20);
    const both = await Promise.allSettled([inT((ctx) => screen().complete(ctx, printingOp.id, { good: 50 })), inT((ctx) => screen().complete(ctx, printingOp.id, { good: 50 }))]);
    expect(both.map((r) => r.status).sort()).toEqual(['fulfilled', 'rejected']);
    expect(((both.find((r) => r.status === 'rejected') as PromiseRejectedResult).reason as Error).message).toMatch(/ was completed a moment ago \(entry \d+\); it is not completed twice$/);
    const card = await inT((ctx) => opcs().get(ctx, printingOp.id));
    expect([card.totals.good, card.rows.length]).toEqual([50, 1]);
  });

  test('a paper lot that failed its retest (audit 2026-12-13, the PDF: block the suspect lot on the floor too): the job\'s sheets of it are not taken; Start says why; usable again, they are', async () => {
    const j = await runningJob(100);
    const [sheeting] = j.ops;
    // The fixture's paper has no batch (real paper comes in its supplier's lots): the job's sheets given one (by SQL on
    // the balance, its movements left without it)
    allowInvariantBreaksInThisTest(['stock-balance'], 'the job lot is given a batch by SQL to test a blocked batch');
    await owner.query(`update stock_balances b set batch = 'P-SUSPECT' from storage_locations l where l.id = b.storage_location_id and l.kind = 'wip'
      and b.special_stock = 'job' and b.special_ref = $1 and b.quantity > 0 and b.batch = '' and b.item_id = (select paper_item_id from job_cards where id = $1)`, [j.card.id]);
    const lots = (await owner.query(`select b.company_id, b.item_id, b.batch, b.quantity from stock_balances b join storage_locations l on l.id = b.storage_location_id and l.kind = 'wip'
      where b.special_stock = 'job' and b.special_ref = $1 and b.quantity > 0 and b.batch <> ''`, [j.card.id])).rows;
    expect(lots.length).toBeGreaterThan(0);
    const mark = (status: string) => owner.query(`insert into stock_batches (tenant_id, company_id, item_id, batch, status) select id, $1, $2, $3, $4 from tenants limit 1
      on conflict (tenant_id, company_id, item_id, batch) do update set status = excluded.status`, [lots[0].company_id, lots[0].item_id, lots[0].batch, status]);
    await mark('blocked');
    try {
      expect(await refusal(inT((ctx) => screen().start(ctx, sheeting.id)))).toMatch(new RegExp(`can't start: the job's paper of batch ${lots[0].batch} failed its retest and is blocked \\(\\d+ sheets\\)\\. Issue other paper, or a retest that passes releases it$`));
      expect(await refusal(enter(sheeting.id, { good: 10 }))).toBeTruthy();
    } finally {
      await mark('usable');
    }
    expect((await inT((ctx) => screen().start(ctx, sheeting.id))).running).toBe(true);
  });

  test('a Quality Hold (owner 2026-12-21, plan.txt step 25: paper with a foreign object found): held wherever it is, the job takes no more of it, a return of it goes to blocked stock, other paper is taken in full; released, usable again; rejected, out for good', async () => {
    const holds = () => app.get(LotHoldService);
    const actor = await who('admin');
    const lot = `P-QH-${Date.now() % 1000000}`;
    await inT((ctx) => app.get(StockLedgerService).post(ctx, { lines: [{ movementType: 'opening', itemId: t.paper, storageLocationId: t.store, quantity: 300, rate: 1, batch: lot }] }));
    const j = await openJob();
    await inT((ctx) => jobs().submit(ctx, j.card.id));
    const line = (await inT((ctx) => mrs().get(ctx, j.mr.id))).lines.find((l: { itemId: string }) => l.itemId === t.paper) as { id: string };
    const slip = await inT(async (ctx) => slips().issue(ctx, (await slips().create(ctx, { mrId: j.mr.id, issuedTo: t.users.admin.id, lines: [{ mrLineId: line.id, quantity: 100, storageLocationId: t.store, batch: lot }] } as never)).id));
    const [sheeting] = (await inT((ctx) => jobs().job(ctx, j.card.id))).operations;
    await enter(sheeting.id, { good: 30 });
    const ofLot = () => owner.query(`select l.kind, b.stock_type, b.special_stock, b.quantity::float as quantity from stock_balances b join storage_locations l on l.id = b.storage_location_id
      where b.item_id = $1 and b.batch = $2 and b.quantity <> 0 order by l.kind, b.stock_type`, [t.paper, lot]).then((r) => r.rows.map((x) => [x.kind, x.stock_type, x.special_stock, x.quantity]));

    // Created (a draft: nothing held yet), then placed: the store's lot to blocked stock, the job's kept where it is
    expect(await refusal(inT((ctx) => holds().create(ctx, actor, { plantId: t.ahd, itemId: t.paper, batch: lot, reason: 'bad' })))).toBe('Say what was found (at least 5 characters)');
    const draft = await inT((ctx) => holds().create(ctx, actor, { plantId: t.ahd, itemId: t.paper, batch: lot, reason: 'Foreign object found in the ream', foundAt: 'Sheeting' }));
    expect([draft.status, draft.batchStatus, draft.number]).toEqual(['draft', 'usable', expect.stringMatching(/^QH-\d{4}-\d{4}$/)]);
    expect(await refusal(inT((ctx) => holds().create(ctx, actor, { plantId: t.ahd, itemId: t.paper, batch: lot, reason: 'Another foreign object' })))).toMatch(new RegExp(`is on ${draft.number} already \\(Draft\\)$`));
    const placed = await inT((ctx) => holds().place(ctx, actor, draft.id));
    expect([placed.status, placed.batchStatus, placed.blockDocNumber]).toEqual(['on_hold', 'held', expect.any(String)]);
    expect(await ofLot()).toEqual([['store', 'blocked', '', 200], ['wip', 'unrestricted', 'job', 100]]);
    expect(placed.where.find((w) => w.specialStock === 'job')).toMatchObject({ jobId: j.card.id, jobNumber: j.card.number, quantity: 100 });
    expect(placed.jobs).toEqual([expect.objectContaining({ id: j.card.id, issued: 100, returned: 0, atJob: 100 })]);
    expect(placed.totals).toEqual({ blocked: 200, atJobs: 100, all: 300 });

    // The job: no more of it at its first step (70 sheets may still be blank); not retested, not issued
    expect(await refusal(enter(sheeting.id, { good: 10 }))).toMatch(new RegExp(`can take at most 0 Sheets now: the paper issued to the job less 70 sheets of batch ${lot} \\(${placed.number}, on hold\\) that may still be blank`));
    expect((await inT((ctx) => opcs().entryForm(ctx, sheeting.id))).heldPaper).toMatch(/^70 sheets of batch .* may still be blank in the job's work in process: return them/);
    expect(await refusal(inT((ctx) => app.get(BatchQualityService).retest(ctx, actor, { plantId: t.ahd, itemId: t.paper, batch: lot, result: 'pass', newExpiryDate: '2099-01-01' })))).toBe(`Batch ${lot} is on a Quality Hold: its hold is released or rejected, not retested`);
    // The investigation and the supplier complaint written while it waits; what was found stays as placed
    const noted = await inT((ctx) => holds().update(ctx, actor, draft.id, { investigation: 'Hair and plastic in 3 reams', supplierComplaint: 'Complaint SC-12 sent' }));
    expect([noted.investigation, noted.supplierComplaint]).toEqual(['Hair and plastic in 3 reams', 'Complaint SC-12 sent']);
    expect(await refusal(inT((ctx) => holds().update(ctx, actor, draft.id, { reason: 'Something else' })))).toMatch(/what was found stays as placed/);

    // Its blank sheets returned: to blocked stock, even asked to go back to stock; other paper issued in its place is taken in full
    await inT((ctx) => slips().recordReturn(ctx, slip.id, { lines: [{ lineId: slip.lines[0].id, quantity: 70, returnTo: 'stock', reason: 'held lot taken off the press' }] } as never));
    expect(await ofLot()).toEqual([['store', 'blocked', '', 270], ['wip', 'unrestricted', 'job', 30]]);
    await issueOf(j.mr.id, t.paper, 70);
    expect((await inT((ctx) => opcs().entryForm(ctx, sheeting.id))).heldPaper).toBeNull();
    await enter(sheeting.id, { good: 70 });

    // Released (its own right): usable again, what it blocked (its own move and the return) back
    expect(await refusal(inT((ctx) => holds().release(ctx, actor, draft.id, 'ok')))).toMatch(/^Say why/);
    const released = await inT((ctx) => holds().release(ctx, actor, draft.id, 'Only the wrapper was dirty; the paper is clean'));
    expect([released.status, released.batchStatus, released.decision, released.releaseDocNumber]).toEqual(['released', 'usable', 'release', expect.any(String)]);
    expect(await ofLot()).toEqual([['store', 'unrestricted', '', 270], ['wip', 'unrestricted', 'job', 30]]);
    expect(await refusal(inT((ctx) => holds().cancel(ctx, actor, draft.id, 'made by mistake')))).toMatch(/is Released: a hold placed is released or rejected, not cancelled$/);

    // Held again and rejected: out for good (returned to the supplier or scrapped); never retested
    const again = await inT((ctx) => holds().create(ctx, actor, { plantId: t.ahd, itemId: t.paper, batch: lot, reason: 'More objects found at printing' }));
    await inT((ctx) => holds().place(ctx, actor, again.id));
    expect(await refusal(inT((ctx) => holds().reject(ctx, actor, again.id, { note: 'Supplier agreed to take it back' })))).toBe('How does it go: return it to the supplier, or scrap it?');
    const rejected = await inT((ctx) => holds().reject(ctx, actor, again.id, { disposition: 'return_supplier', note: 'Supplier agreed to take it back' }));
    expect([rejected.status, rejected.batchStatus, rejected.dispositionLabel]).toEqual(['rejected', 'rejected', 'Return to the supplier']);
    expect(await ofLot()).toEqual([['store', 'blocked', '', 270], ['wip', 'unrestricted', 'job', 30]]);
    expect(await refusal(inT((ctx) => holds().release(ctx, actor, again.id, 'changed our mind')))).toMatch(/^Can't release QH-.*: it is Rejected$/);
    expect(await refusal(inT((ctx) => app.get(BatchQualityService).retest(ctx, actor, { plantId: t.ahd, itemId: t.paper, batch: lot, result: 'pass', newExpiryDate: '2099-01-01' })))).toBe(`Batch ${lot} is rejected on its Quality Hold: it is not retested`);
    // A cancelled draft holds nothing
    const lot2 = `${lot}-B`;
    await inT((ctx) => app.get(StockLedgerService).post(ctx, { lines: [{ movementType: 'opening', itemId: t.paper, storageLocationId: t.store, quantity: 5, rate: 1, batch: lot2 }] }));
    const other = await inT((ctx) => holds().create(ctx, actor, { plantId: t.ahd, itemId: t.paper, batch: lot2, reason: 'Suspected damp paper' }));
    expect((await inT((ctx) => holds().cancel(ctx, actor, other.id, 'checked, it was dry'))).status).toBe('cancelled');
    expect((await inT((ctx) => holds().list(ctx, { plantIds: [t.ahd], q: lot }))).data.map((h) => h.status).sort()).toEqual(['cancelled', 'rejected', 'released']);
  });

  test('Complete splits its time by date and shift by itself (owner 2026-12-03): a run from 15:05 to 14:30 the next day is 4 h 55 on its Day, 4 h and 8 h of its Night either side of midnight, 6 h 30 on the next Day; a handover gives each part its operator; Reverse takes them all back', async () => {
    const actor = await who('admin');
    await inT((ctx) => app.get(ShiftsService).create(ctx, actor, { plantId: t.ahd, name: 'Day', startsAt: '08:00', endsAt: '20:00' } as never));
    await inT((ctx) => app.get(ShiftsService).create(ctx, actor, { plantId: t.ahd, name: 'Night', startsAt: '20:00', endsAt: '08:00' } as never));
    try {
      const j = await runningJob(100);
      const [sheeting, printingOp] = j.ops;
      await enter(sheeting.id, { good: 100 });
      await owner.query(`update job_card_submissions set submitted_at = now() - interval '5 days' where card_id = $1`, [j.card.id]);
      await inT((ctx) => screen().start(ctx, printingOp.id));
      await inT((ctx) => screen().pause(ctx, printingOp.id));
      // Left running: from 15:05 two days ago to 14:30 yesterday (the plant's time)
      const d2 = new Date(Date.parse(`${localToday('Asia/Kolkata')}T00:00:00Z`) - 2 * 864e5).toISOString().slice(0, 10);
      const d1 = new Date(Date.parse(`${localToday('Asia/Kolkata')}T00:00:00Z`) - 864e5).toISOString().slice(0, 10);
      await owner.query(`update operation_card_timers set started_at = $2::timestamptz, ended_at = $3::timestamptz where opc_id = $1 and row_id is null`, [printingOp.id, `${d2}T15:05:00+05:30`, `${d1}T14:30:00+05:30`]);
      // What the Complete form shows, and what Complete enters: nothing typed, each part of its date and shift
      const form = await inT((ctx) => opcs().entryForm(ctx, printingOp.id));
      expect(form.measured?.parts.map((p) => [p.date, p.shiftName, p.minutes])).toEqual([[d2, 'Day', 295], [d2, 'Night', 240], [d1, 'Night', 480], [d1, 'Day', 390]]);
      const done = await inT((ctx) => screen().complete(ctx, printingOp.id, { good: 150, waste: [], final: false } as never));
      expect(done.rows.map((r) => [r.entryDate, r.shiftName, r.runningMinutes, r.good])).toEqual([[d2, 'Day', 295, 0], [d2, 'Night', 240, 0], [d1, 'Night', 480, 0], [d1, 'Day', 390, 150]]);
      // Its machine events: started, the shift and the date changing while it ran, completed partly with what it gave
      expect(done.machineEvents.map((e: { kind: string }) => e.kind)).toEqual(['started', 'shift', 'shift', 'shift', 'partly']);
      expect(done.machineEvents.at(-1)?.text).toBe('Completed partly: 150 good, 0 waste');
      expect([done.totals.good, done.time?.minutes]).toEqual([150, 1405]);
      // Reversed: all three go back, and its runs count again
      const back = await inT((ctx) => opcs().reverseLast(ctx, printingOp.id, 'wrong count on the press'));
      expect(back.rows.every((r) => r.reversed)).toBe(true);
      expect((await inT((ctx) => screen().timerOf(ctx, printingOp.id))).minutes).toBe(1405);
      // A handover while it runs (the next shift's operator): it keeps running, the parts each their operator's
      // They run the press (authorised operators, owner 2026-12-21: its processes become their skills)
      const { rows: [{ machine_id: press }] } = await owner.query(`select machine_id from operation_cards where id = $1`, [printingOp.id]);
      const a = await inT((ctx) => app.get(FloorPeopleService).create(ctx, actor, { name: `Night Operator ${Date.now() % 10000}`, workCentreIds: [press] } as never));
      const b = await inT((ctx) => app.get(FloorPeopleService).create(ctx, actor, { name: `Morning Operator ${Date.now() % 10000}`, workCentreIds: [press] } as never));
      expect(a.skills.map((k: { operation: string }) => k.operation)).toContain('printing');
      {
        await inT((ctx) => opcs().reverseLast(ctx, printingOp.id, 'not needed')).catch(() => null);
        await owner.query(`delete from operation_card_timers where opc_id = $1 and row_id is null`, [printingOp.id]);
        await inT((ctx) => screen().start(ctx, printingOp.id, { operatorId: a.id }));
        await owner.query(`update operation_card_timers set started_at = now() - interval '90 minutes' where opc_id = $1 and ended_at is null`, [printingOp.id]);
        expect(await refusal(inT((ctx) => screen().handOver(ctx, printingOp.id, a.id)))).toBe('That operator runs it already');
        await inT((ctx) => screen().handOver(ctx, printingOp.id, b.id));
        const timer = await inT((ctx) => screen().timerOf(ctx, printingOp.id));
        expect([timer.running, timer.runs]).toEqual([true, 2]);
        const after = await inT((ctx) => opcs().get(ctx, printingOp.id));
        expect(after.machineEvents.map((e: { kind: string }) => e.kind)).toContain('handover');
        const parts = await inT((ctx) => opcs().runPartsOf(ctx, printingOp.id));
        expect(parts.map((p) => p.operatorName)).toEqual(expect.arrayContaining([a.name, b.name]));
        // Completed: what it gave shared by the minutes each ran (owner 2026-12-12: before, all went to the last one)
        await owner.query(`update operation_card_timers set started_at = now() - interval '90 minutes', ended_at = now() - interval '30 minutes' where opc_id = $1 and operator_id = $2 and row_id is null`, [printingOp.id, a.id]);
        await owner.query(`update operation_card_timers set started_at = now() - interval '30 minutes' where opc_id = $1 and operator_id = $2 and ended_at is null`, [printingOp.id, b.id]);
        const split = await inT((ctx) => screen().complete(ctx, printingOp.id, { good: 90, waste: [], final: false } as never));
        const goodOf = (name: string) => split.rows.filter((r) => !r.reversed && r.operatorName === name).reduce((t, r) => t + r.good, 0);
        expect([goodOf(a.name), goodOf(b.name), split.totals.good]).toEqual([60, 30, 90]);
      }
    } finally {
      await owner.query(`update floor_people set status = 0 where plant_id = $1 and (name like 'Night Operator%' or name like 'Morning Operator%')`, [t.ahd]);
      // Off again (entries keep them), so the other tests see the plant with no shifts
      await owner.query(`update shifts set status = 0, name = name || ' (test ' || left(id::text, 8) || ')' where plant_id = $1 and name in ('Day', 'Night')`, [t.ahd]);
    }
  });

  test('The Operation Card\'s status (ERPNext: Job Card Open, Work In Progress, On Hold): Start makes it work in progress, Pause on hold, Resume back; an operator runs one card at a time; a breakdown waits for its Complete', async () => {
    const status = async (id: string) => (await inT((ctx) => opcs().get(ctx, id))).status;
    const j = await runningJob(100);
    const [sheeting, printingOp] = j.ops;
    await enter(sheeting.id, { good: 100 });
    expect(await status(printingOp.id)).toBe('open');
    await inT((ctx) => screen().start(ctx, printingOp.id));
    expect(await status(printingOp.id)).toBe('work_in_progress');
    const time = (await inT((ctx) => opcs().get(ctx, printingOp.id))).time;
    expect([time.timer.running, !!time.startedAt, time.completedAt]).toEqual([true, true, null]);
    await inT((ctx) => screen().pause(ctx, printingOp.id));
    expect(await status(printingOp.id)).toBe('on_hold');
    // On hold it is still live: on the list, and the job is not closed over it
    expect((await inT((ctx) => opcs().list(ctx, { plantIds: [t.ahd], status: 'on_hold' }))).data.map((c: { id: string }) => c.id)).toContain(printingOp.id);
    expect((await inT((ctx) => jobs().closeCheck(ctx, j.card.id))).blocks.join(' | ')).toMatch(new RegExp(`${printingOp.number}.* in progress, not completed`));
    await inT((ctx) => screen().start(ctx, printingOp.id));
    expect(await status(printingOp.id)).toBe('work_in_progress');
    const entered = await inT((ctx) => screen().complete(ctx, printingOp.id, { good: 50 }));
    expect(entered.status).toBe('work_in_progress');
    // Its only entry reversed: its runs count again, on hold
    await inT((ctx) => opcs().reverseLast(ctx, printingOp.id, 'wrong count on the press'));
    expect(await status(printingOp.id)).toBe('on_hold');
    // The plant has floor people: Start asks the operator; one operator, one card at a time
    // An employee's role is a Reasons master row (0215)
    const [{ id: operatorRole }] = (await owner.query(`insert into reasons (tenant_id, kind, code, label) values ($1, 'floor_role', 'OPERATOR', 'Operator') on conflict (tenant_id, kind, code) do update set label = excluded.label returning id`, [t.tenantId])).rows;
    await owner.query(`insert into floor_people (tenant_id, plant_id, code, name, role_id) values ($1, $2, 'OPR901', 'Ramesh', $3), ($1, $2, 'OPR902', 'Suresh', $3)`, [t.tenantId, t.ahd, operatorRole]);
    const { rows: [ramesh] } = await owner.query(`select id from floor_people where code = 'OPR901'`);
    const other = await runningJob(100);
    await enter(other.ops[0].id, { good: 100 });
    // Its packing has something to take (a step starts once the one before gave some, owner 2026-11-22)
    await enter(other.ops[1].id, { good: 50 });
    const cutter = await inT((ctx) => app.get(MachinesService).create(ctx, { name: 'Polar 92', machineType: 'Cutting' } as never));
    await owner.query(`update operation_cards set machine_id = $2 where id = $1`, [other.ops[2].id, cutter.id]);
    await owner.query(`update operation_card_timers set operator_id = null where opc_id = $1`, [printingOp.id]);
    expect(await refusal(inT((ctx) => screen().start(ctx, printingOp.id)))).toBe('Who runs it? Choose the operator');
    // Authorised operator (owner 2026-12-21, plan.txt step 15): the machine theirs, the process skill held, not run out
    {
      const { rows: [{ machine_id: press }] } = await owner.query(`select machine_id from operation_cards where id = $1`, [printingOp.id]);
      const why = async () => (await inT((ctx) => opcs().entryForm(ctx, printingOp.id))).people.find((p: { id: string }) => p.id === ramesh.id)?.refused;
      expect(await refusal(inT((ctx) => screen().start(ctx, printingOp.id, { operatorId: ramesh.id })))).toBe(`${printingOp.number}: Ramesh doesn't run Heidelberg CD 102 (the machines they run, on Employees)`);
      expect(await why()).toBe('Ramesh doesn\'t run Heidelberg CD 102 (the machines they run, on Employees)');
      await owner.query(`insert into floor_person_work_centres (tenant_id, person_id, machine_id) values ($1, $2, $3), ($1, $2, $4)`, [t.tenantId, ramesh.id, press, cutter.id]);
      expect(await refusal(inT((ctx) => screen().start(ctx, printingOp.id, { operatorId: ramesh.id })))).toBe(`${printingOp.number}: Ramesh has no Printing skill (their skills, on Employees)`);
      await owner.query(`insert into floor_person_skills (tenant_id, person_id, operation, valid_until) values ($1, $2, 'printing', '2026-01-31'), ($1, $2, $3, null)`, [t.tenantId, ramesh.id, other.ops[2].operation]);
      expect(await refusal(inT((ctx) => screen().start(ctx, printingOp.id, { operatorId: ramesh.id })))).toBe(`${printingOp.number}: Ramesh's Printing skill ran out on 2026-01-31 (renew it on Employees)`);
      // The setting off: anyone of the plant runs it (the Start dialog offers all)
      await inT((ctx) => app.get(SettingsService).set(ctx, OPERATOR_CHECK, 'off'));
      expect(await why()).toBeNull();
      await inT((ctx) => app.get(SettingsService).set(ctx, OPERATOR_CHECK, 'refuse'));
      // Renewed on Employees (no end): they may
      const admin = await who('admin');
      const renewed = await inT((ctx) => app.get(FloorPeopleService).update(ctx, admin, ramesh.id, { skills: [{ operation: 'printing', validUntil: null }, { operation: other.ops[2].operation }] }));
      expect(renewed.skills.map((k: { operation: string; validUntil: string | null }) => [k.operation, k.validUntil])).toEqual(expect.arrayContaining([['printing', null]]));
      expect(await why()).toBeNull();
    }
    await inT((ctx) => screen().start(ctx, printingOp.id, { operatorId: ramesh.id }));
    expect(await refusal(inT((ctx) => screen().start(ctx, other.ops[2].id, { operatorId: ramesh.id })))).toMatch(new RegExp(`^Ramesh is running ${printingOp.number} on Heidelberg CD 102: pause or complete it first`));
    // The press goes down: what runs on it is paused, on hold
    const power = await downReason('POWER', 'Power cut');
    // ERPNext's Downtime Entry names its Operator (required where the plant has floor people)
    expect(await refusal(inT((ctx) => downtime().create(ctx, { plantId: t.ahd, machineId: t.machine, reasonId: power.id, from: new Date(Date.now() - 60000).toISOString() })))).toBe('Operator is required: choose who was on the workstation');
    // Owner 2026-12-03: a breakdown entered while a card runs is refused (Complete it first); Pause is a short stop: on
    // hold, and still a card with its work not entered (a breakdown waits for its Complete too)
    const jobNumber = (await inT((ctx) => opcs().get(ctx, printingOp.id))).job.number;
    const breakdown = () => inT((ctx) => downtime().create(ctx, { plantId: t.ahd, machineId: t.machine, reasonId: power.id, operatorId: ramesh.id, from: new Date(Date.now() - 60000).toISOString() }));
    expect(await refusal(breakdown())).toBe(`${printingOp.number} (${jobNumber}) is running on Heidelberg CD 102: complete it first (enter what it did so far), then enter the downtime`);
    await inT((ctx) => screen().pause(ctx, printingOp.id));
    expect(await status(printingOp.id)).toBe('on_hold');
    expect(await refusal(breakdown())).toBe(`${printingOp.number} (${jobNumber}) is paused on Heidelberg CD 102: complete it first (enter what it did so far), then enter the downtime`);
  });

  test('F13: a machine down takes no Start and pauses what runs on it; a job not in process takes none; the machine screen and the Plant Floor say what each machine does', async () => {
    const power = await downReason('POWER', 'Power cut');
    const j = await runningJob(100);
    const printingOp = j.ops[1];
    await enter(j.ops[0].id, { good: 100 });
    await inT((ctx) => screen().start(ctx, printingOp.id));
    const shown = await inT((ctx) => screen().machine(ctx, t.machine));
    expect([shown.running?.number, shown.down]).toEqual([printingOp.number, null]);
    let floor = await inT((ctx) => screen().floor(ctx, [t.ahd]));
    expect(floor.machines.find((m) => m.name === 'Heidelberg CD 102')).toMatchObject({ state: 'running', running: { number: printingOp.number, jobNumber: j.card.number } });
    // The press stops (owner 2026-12-03): its downtime waits for the card running on it to be completed (what it did
    // before the breakdown); then the machine is down, and no Start until it ends
    expect(await refusal(inT((ctx) => downtime().create(ctx, { plantId: t.ahd, machineId: t.machine, reasonId: power.id, from: new Date(Date.now() - 60000).toISOString() }))))
      .toMatch(new RegExp(`^${printingOp.number} \\(${j.card.number}\\) is running on Heidelberg CD 102: complete it first`));
    await inT((ctx) => screen().complete(ctx, printingOp.id, { good: 30 }));
    const dt = await inT((ctx) => downtime().create(ctx, { plantId: t.ahd, machineId: t.machine, reasonId: power.id, from: new Date(Date.now() - 60000).toISOString() }));
    expect((await inT((ctx) => screen().timerOf(ctx, printingOp.id))).running).toBe(false);
    expect(await refusal(inT((ctx) => screen().start(ctx, printingOp.id)))).toBe(`Heidelberg CD 102 is down (${dt.number}: Power cut): end its downtime first (Stop downtime)`);
    floor = await inT((ctx) => screen().floor(ctx, [t.ahd]));
    expect(floor.machines.find((m) => m.name === 'Heidelberg CD 102')).toMatchObject({ state: 'down', down: { number: dt.number, reason: 'Power cut' } });
    await inT((ctx) => downtime().end(ctx, dt.id, {}));
    expect(floor.machines.find((m) => m.name === 'Cutter')?.state).toBe('idle');
    // A job stopped takes no Start
    await inT((ctx) => jobs().stop(ctx, j.card.id, { reason: 'client payment pending' }));
    expect(await refusal(inT((ctx) => screen().start(ctx, printingOp.id)))).toMatch(/is stopped: its steps run while it is in process/);
  });

  test('Work Order console (owner 2026-12-03): Pause is a short stop (no downtime, a reason refused); a breakdown is Complete, then its Downtime Entry; nothing starts until Stop downtime', async () => {
    const power = await downReason('POWER', 'Power cut');
    const j = await runningJob(100);
    const printingOp = j.ops[1];
    await enter(j.ops[0].id, { good: 100 });
    await inT((ctx) => screen().start(ctx, printingOp.id));
    expect(await refusal(inT((ctx) => screen().pause(ctx, printingOp.id, { reasonId: power.id })))).toBe(`${printingOp.number}: a breakdown is not a pause. Complete it first (enter what it did), then start the downtime`);
    // A plain pause (a tea break): no downtime; Resume runs again
    await inT((ctx) => screen().pause(ctx, printingOp.id));
    expect((await inT((ctx) => screen().timerOf(ctx, printingOp.id))).running).toBe(false);
    expect((await inT((ctx) => downtime().ofOperationCard(ctx, printingOp.id))).length).toBe(0);
    await inT((ctx) => screen().start(ctx, printingOp.id));
    // The breakdown: Complete what it did, then the downtime; Start waits for Stop downtime (never ended by a Start)
    await inT((ctx) => screen().complete(ctx, printingOp.id, { good: 40 }));
    const dt = await inT((ctx) => downtime().create(ctx, { plantId: t.ahd, machineId: t.machine, reasonId: power.id, opcId: printingOp.id, from: new Date(Date.now() - 60000).toISOString() }));
    expect((await inT((ctx) => screen().machine(ctx, t.machine))).down?.number).toBe(dt.number);
    expect(await refusal(inT((ctx) => screen().start(ctx, printingOp.id)))).toBe(`Heidelberg CD 102 is down (${dt.number}: Power cut): end its downtime first (Stop downtime)`);
    await inT((ctx) => downtime().end(ctx, dt.id, {}));
    await inT((ctx) => screen().start(ctx, printingOp.id));
    expect((await inT((ctx) => screen().timerOf(ctx, printingOp.id))).running).toBe(true);
    expect((await inT((ctx) => downtime().ofOperationCard(ctx, printingOp.id))).map((d) => d.status)).toEqual(['ended']);
  });

  test('F13: over the screens\' API: the Plant Floor, a machine\'s screen, Start, Pause and Complete; the rights', async () => {
    const j = await runningJob(100);
    const [sheeting] = j.ops;
    const S = '/compat/admin/operation-cards';
    expect((await http().post(`${S}/${legacyId(sheeting.id)}/start`).set(as('store')).send({})).status).toBe(403);
    expect((await http().post(`${S}/${legacyId(sheeting.id)}/start`).set(as('planner')).send({})).body.data.running).toBe(true);
    const machine = (await http().get(`/compat/admin/machine-screen/${legacyId(sheeting.machineId as string)}`).set(as('planner'))).body.data;
    expect([machine.machine.name, machine.running.number]).toEqual(['Cutter', sheeting.number]);
    expect((await http().get('/compat/admin/machine-screen/floor').set(as('planner'))).body.data.machines.find((m: { name: string }) => m.name === 'Cutter').state).toBe('running');
    expect((await http().post(`${S}/${legacyId(sheeting.id)}/pause`).set(as('planner'))).body.data.running).toBe(false);
    const done = await http().post(`${S}/${legacyId(sheeting.id)}/complete`).set(as('planner')).send({ good: 40 });
    expect([done.status, done.body.message, done.body.data.totals.good]).toEqual([200, `${sheeting.number}: entry saved`, 40]);
  });

  // ── Job work (section 5; GST Rule 55, section 143, ITC-04) ──
  const work = () => app.get(JobWorkService);
  // Owner 2026-12-04: a Subcontracting Receipt only counts; its Quality check passes (or rejects) what came back
  const passQc = async (receiptId: string) => {
    const id = /^[0-9a-f]{24}$/.test(receiptId) ? receiptId : legacyId(receiptId);
    const r = (await http().get(`/compat/admin/subcontracting-receipt/${id}`).set(as('planner')).expect(200)).body.data;
    for (const it of r.items) if (it.qcStatus === 'pending' && it.inwardNo) await http().post(`/compat/admin/job-work/${it.challanId}/inwards/${it.inwardNo}/qc`).set(as('planner')).send({ accepted: it.receivedQty, rejected: 0 }).expect(200);
  };
  const atPlace = (cardId: string, kind: string) => owner.query(`select coalesce(sum(b.quantity), 0)::float as q from stock_balances b join storage_locations l on l.id = b.storage_location_id where l.kind = $2 and b.special_ref = $1`, [cardId, kind]).then((r) => r.rows[0].q as number);
  /** The job's packing done outside, at a job worker (its outside work centre) */
  const packedOutside = async (packingId: string) => {
    const worker = await inT((ctx) => app.get(SuppliersService).create(ctx, { name: 'Shree Packers', gstin: gstin('24AABCS9876K1Z'), city: 'Ahmedabad', roles: ['job_work'] } as never));
    const centre = await inT((ctx) => app.get(MachinesService).create(ctx, { name: 'Shree Packers (job work)', machineType: 'Packing', supplierId: worker.id, operationKinds: ['packing'] } as never));
    await owner.query('update operation_cards set outside = true, supplier_id = $2, machine_id = $3 where id = $1', [packingId, worker.id, centre.id]);
    return worker;
  };

  test('job work as on the floor (owner 2026-11-26): Send to job worker makes a draft, nothing moves; Submit sends it; the inward waits for its QC; QC accepts some and the rejected go back on a draft rework challan; accepted from the rework, the step is final', async () => {
    const j = await runningJob(100);
    const [sheeting, printingOp, packing] = j.ops;
    await enter(sheeting.id, { good: 100, final: true });
    await enter(printingOp.id, { good: 200, final: true });
    await packedOutside(packing.id);
    const form = await inT((ctx) => work().form(ctx, packing.id));
    const may = form.may;
    expect(may).toBeGreaterThan(3);
    // The draft: all the step may take, the paper for it worked out; nothing has left
    const d = await inT((ctx) => work().draft(ctx, packing.id, { vehicleNo: 'gj01ab1234' }));
    expect([d.status, d.kind, d.pieces, d.submittedAt]).toEqual(['draft', 'send', may, null]);
    expect(d.lines.filter((l) => l.itemId === t.paper).reduce((x, l) => x + l.quantity, 0)).toBeGreaterThan(0);
    expect(await atPlace(j.card.id, 'vendor')).toBe(0);
    // Nothing more may go while it is out or on a draft
    expect(await refusal(inT((ctx) => work().draft(ctx, packing.id, { pieces: 1 })))).toMatch(/may send 0 \w+ now/);
    const lane = async () => (await inT((ctx) => opcs().lane(ctx, j.card.id))).find((l) => l.id === packing.id);
    expect((await lane())?.reason).toBe(`Draft challan ${d.number}: Submit sends it to Shree Packers`);
    const sent = await inT((ctx) => work().submit(ctx, d.id));
    expect([sent.status, sent.submittedAt !== null]).toEqual(['sent', true]);
    // Out at the job worker, the step's tool is no longer asked of what comes back (2026-12-15): a need added now (a Spot
    // UV film never chosen) keeps a step from starting, not the job worker's inward and its QC
    await owner.query(`update operation_cards set tool_steps = '{spot_uv_film}' where id = $1`, [packing.id]);
    const outHead = (await owner.query(`select d.status from documents d where d.id = $1`, [packing.id])).rows[0].status;
    expect(outHead).toBe('open');
    expect(await refusal(inT(async (ctx) => opcs().assertCanStart(ctx, { ...(await owner.query(`select o.*, o.card_id as "cardId", o.company_id as "companyId", o.plant_id as "plantId" from operation_cards o where o.id = $1`, [packing.id])).rows[0], id: packing.id, number: 'packing', status: 'open' }))))
      .toMatch(/can't start yet: .*Spot UV film/i);
    expect(await atPlace(j.card.id, 'vendor')).toBeGreaterThan(0);
    expect((await lane())?.reason).toBe(`At Shree Packers: ${d.number}`);
    expect(await refusal(inT((ctx) => work().submit(ctx, d.id)))).toMatch(/only a draft is sent/);
    // Back: the pieces wait for their QC, the step takes nothing yet
    expect(await refusal(inT((ctx) => work().inward(ctx, d.id, { received: may + 1 })))).toMatch(/^Only [\d,.]+ \w+ are still at Shree Packers$/);
    const back = await inT((ctx) => work().inward(ctx, d.id, { received: may, supplierDocNo: 'SP/1' }));
    expect([back.waitingQc, back.lines.every((l) => l.outstanding === 0)]).toEqual([[1], true]);
    expect((await inT((ctx) => opcs().get(ctx, packing.id))).totals.good).toBe(0);
    expect((await lane())?.reason).toBe(`Back from Shree Packers, waiting for QC: ${d.number}`);
    // QC: rejected need a reason; a step with rejected out for rework is not final
    const rej = Math.floor(may / 4);
    const acc = may - rej;
    expect(await refusal(inT((ctx) => work().qc(ctx, d.id, 1, { accepted: acc, rejected: rej })))).toMatch(/^Say why/);
    expect(await refusal(inT((ctx) => work().qc(ctx, d.id, 1, { accepted: acc, rejected: rej, reason: 'crushed corners', final: true })))).toMatch(/wait for a Rejection Note's decision: the step is complete once they are decided$/);
    expect(await refusal(inT((ctx) => work().qc(ctx, d.id, 1, { accepted: acc, rejected: rej, rejectedAs: 'rework', reason: 'crushed corners', final: true })))).toMatch(/it is not final yet$/);
    expect(await refusal(inT((ctx) => work().qc(ctx, d.id, 1, { accepted: acc, rejected: rej + 1, reason: 'crushed corners' })))).toMatch(/^Accepted and rejected make the/);
    // Return QC (owner 2026-12-14, the final flow): the process's QC template, each parameter marked Pass or Defect by
    // the inspector (counts only); the system's own bookings (a Short, Complete) are never asked
    await inT((ctx) => app.get(SettingsService).set(ctx, QC_COUNTS_ONLY, true));
    const rtpl = await inT((ctx) => app.get(QcCheckListService).create(ctx, { name: 'Packing return QC', stage: 'in_process', operation: 'packing', parameters: [{ parameter: 'Glue', numeric: false }, { parameter: 'Count', numeric: false }] }));
    await inT((ctx) => app.get(OperationTypesService).setNeeds(ctx, 'packing', { qcTemplateId: rtpl.id }));
    expect(await refusal(inT((ctx) => work().qc(ctx, d.id, 1, { accepted: acc, rejected: rej, rejectedAs: 'rework', reason: 'crushed corners', inspected: true, marks: [{ parameter: 'Glue', result: 'pass' }] }))))
      .toBe('Return QC on Packing return QC: Count: Pass or Defect?');
    const done = await inT((ctx) => work().qc(ctx, d.id, 1, { accepted: acc, rejected: rej, rejectedAs: 'rework', reason: 'crushed corners', inspected: true,
      marks: [{ parameter: 'Glue', result: 'pass' }, { parameter: 'Count', result: 'fail', note: 'short by a few' }] }));
    const w = done.inwards[0];
    expect([w.qcStatus, w.accepted, w.rejected, w.rejectedAs, w.rework?.status]).toEqual(['partly', acc, rej, 'rework', 'draft']);
    expect(w.qcMarks?.map((m) => [m.parameter, m.result, m.note ?? null])).toEqual([['Glue', 'pass', null], ['Count', 'fail', 'short by a few']]);
    // The Return QC form is the process's: its template, marked
    const rform = await inT((ctx) => app.get(ProcessQualityService).form(ctx, packing.id));
    expect([rform.qcType, rform.marks, rform.checkList?.name, rform.checks.map((c) => c.parameter)]).toEqual(['Return QC', true, 'Packing return QC', ['Glue', 'Count']]);
    expect((await inT((ctx) => opcs().get(ctx, packing.id))).totals.good).toBe(acc);
    expect(await refusal(inT((ctx) => work().qc(ctx, d.id, 1, { accepted: 1 })))).toMatch(/decided already/);
    // The rework: the rejected pieces back to the same job worker; sent, back, accepted as the step's last
    const rw = await inT((ctx) => work().get(ctx, w.rework?.id as string));
    expect([rw.kind, rw.pieces, rw.parentId, rw.supplierName]).toEqual(['rework', rej, d.id, 'Shree Packers']);
    await inT((ctx) => work().submit(ctx, rw.id));
    await inT((ctx) => work().inward(ctx, rw.id, { received: rej - 1 }));
    // Final only once nothing is still out: one piece is still at the job worker
    expect(await refusal(inT((ctx) => work().qc(ctx, rw.id, 1, { accepted: rej - 1, final: true })))).toMatch(new RegExp(`^1 \\w+ of ${packing.number} are still at Shree Packers, on a draft, waiting for QC or for a Rejection Note \\(${rw.number}\\): the step is final once they are in$`));
    await inT((ctx) => work().qc(ctx, rw.id, 1, { accepted: rej - 1 }));
    await inT((ctx) => work().inward(ctx, rw.id, { received: 1 }));
    const last = await inT((ctx) => work().qc(ctx, rw.id, 2, { accepted: 1, final: true }));
    expect(last.inwards.map((x) => x.qcStatus)).toEqual(['accepted', 'accepted']);
    const card = await inT((ctx) => opcs().get(ctx, packing.id));
    expect([card.status, card.totals.good]).toEqual(['completed', may]);
  });

  test('Send to Production Receipt (owner 2026-12-02; ERPNext: Finish makes a draft Manufacture entry): only once every process is complete, nothing drafted by itself; nothing moves until Submit; changed, submitted under its number; a draft cancelled', async () => {
    const j = await runningJob(100);
    const drafts = async () => (await inT((ctx) => receipts().list(ctx, { plantIds: 'all', statuses: ['draft'] }))).data;
    await enter(j.ops[0].id, { good: 100, final: true });
    expect((await inT((ctx) => receipts().receiptState(ctx, j.card.id))).productionFinished).toBe(false);
    expect(await refusal(inT((ctx) => receipts().draft(ctx, j.card.id)))).toMatch(/production is not finished: .* still open\. Complete every process first$/);
    for (const op of j.ops.slice(1)) {
      const card = await inT((ctx) => opcs().get(ctx, op.id));
      await enter(op.id, { good: card.totals.available, final: true });
    }
    // Every process complete: nothing drafted by itself; the Work Order's button shows
    expect(await drafts()).toEqual([]);
    expect(await inT((ctx) => receipts().receiptState(ctx, j.card.id))).toEqual({ productionFinished: true, openDraft: null });
    const first = await inT((ctx) => receipts().draft(ctx, j.card.id));
    expect(await refusal(inT((ctx) => receipts().cancelDraft(ctx, first.id, 'no')))).toMatch(/at least/);
    expect((await inT((ctx) => receipts().cancelDraft(ctx, first.id, 'made by mistake'))).status).toBe('cancelled');
    const d = await inT((ctx) => receipts().draft(ctx, j.card.id));
    expect([d.status, d.final, d.number]).toEqual(['draft', true, expect.stringMatching(/^PRD-/)]);
    // Pressed again: the same draft
    expect((await inT((ctx) => receipts().draft(ctx, j.card.id))).id).toBe(d.id);
    expect((await inT((ctx) => receipts().receiptState(ctx, j.card.id))).openDraft?.number).toBe(d.number);
    const pieces = d.lines.reduce((t, l) => t + l.quantity, 0);
    expect(pieces).toBeGreaterThan(0);
    // Nothing moved yet
    expect((await inT((ctx) => jobs().job(ctx, j.card.id))).status).toBe('in_process');
    expect((await inT((ctx) => receipts().finishForm(ctx, j.card.id))).received).toBe(0);
    // Changed, then submitted: the receipt under the draft's number; the job completed
    await inT((ctx) => receipts().updateDraft(ctx, d.id, { scrapKg: 1.5, note: 'counted at packing' }));
    const done = await inT((ctx) => receipts().submitDraft(ctx, d.id));
    expect([done.id, done.number, done.status, done.cost.pieces, done.final]).toEqual([d.id, d.number, 'posted', pieces, true]);
    expect((await inT((ctx) => jobs().job(ctx, j.card.id))).status).toBe('completed');
    expect(await drafts()).toEqual([]);
    expect(await refusal(inT((ctx) => receipts().submitDraft(ctx, d.id)))).toBe('Only a draft Production Receipt is submitted');
  });

  test('over the screens\' API (owner 2026-12-02, nothing automatic): Send to Production Receipt refused until every process is complete, two presses at once make one draft, a draft with no pieces is not submitted; the outside step\'s Send for Subcontracting Order, Transfer Material and the Receipt list\'s Create', async () => {
    const P = '/compat/admin/production-jobs';
    const j = await runningJob(100);
    const [sheeting, printingOp, packing] = j.ops;
    const job = legacyId(j.card.id);
    const state = async () => (await http().get(`${P}/${job}/receipt-state`).set(as('planner')).expect(200)).body.data;
    expect(await state()).toEqual({ productionFinished: false, openDraft: null });
    const early = await http().post(`${P}/${job}/receipt-draft`).set(as('planner')).send({});
    expect([early.status >= 400, early.body.message]).toEqual([true, expect.stringMatching(/production is not finished: .* still open\. Complete every process first$/)]);
    // The outside step: refused until the step before is complete; then ordered, sent, received over HTTP
    await packedOutside(packing.id);
    await enter(sheeting.id, { good: 100, final: true });
    await enter(printingOp.id, { good: 200 });
    const tooSoon = await http().post(`/compat/admin/subcontracting-order/from-step/${legacyId(packing.id)}`).set(as('planner')).send({ rate: 0.5 });
    expect(tooSoon.body.message).toMatch(/is not complete yet/);
    await enter(printingOp.id, { good: 0, final: true });
    expect((await http().post(`/compat/admin/subcontracting-order/from-step/${legacyId(packing.id)}`).set(as('store')).send({})).status).toBe(403);
    const order = (await http().post(`/compat/admin/subcontracting-order/from-step/${legacyId(packing.id)}`).set(as('planner')).send({ rate: 0.5 }).expect(201)).body.data;
    expect(order.status).toBe('draft');
    await http().post(`/compat/admin/subcontracting-order/${order._id}/submit`).set(as('planner')).send({}).expect(200);
    const challan = (await http().post(`/compat/admin/subcontracting-order/${order._id}/transfer`).set(as('planner')).send({}).expect(201)).body.data;
    expect(challan.status).toBe('draft');
    await http().post(`/compat/admin/job-work/${challan._id}/submit`).set(as('planner')).send({}).expect(200);
    // The Receipt list's Create: the orders with goods out; the receipt filled from what was transferred
    const out = (await http().get('/compat/admin/subcontracting-order?page=1&limit=50').set(as('planner')).expect(200)).body.data.data.filter((o: { out: number }) => o.out > 0);
    expect(out.map((o: { number: string }) => o.number)).toEqual([order.number]);
    const receipt = (await http().post(`/compat/admin/subcontracting-order/${order._id}/receipt`).set(as('planner')).send({}).expect(201)).body.data;
    expect([receipt.status, receipt.items[0].sentQty, receipt.items[0].receivedBefore, receipt.items[0].stillOut]).toEqual(['draft', challan.pieces, 0, challan.pieces]);
    await http().post(`/compat/admin/subcontracting-receipt/${receipt._id}/submit`).set(as('planner')).send({}).expect(200);
    await passQc(receipt._id);
    // Every process complete: still no draft by itself; two presses at once make one draft
    const card = await inT((ctx) => opcs().get(ctx, packing.id));
    if (card.status !== 'completed') await enter(packing.id, { good: 0, final: true });
    expect(await state()).toMatchObject({ productionFinished: true, openDraft: null });
    const both = await Promise.all([http().post(`${P}/${job}/receipt-draft`).set(as('planner')).send({}), http().post(`${P}/${job}/receipt-draft`).set(as('planner')).send({})]);
    expect(both.map((r) => r.status)).toEqual([201, 201]);
    expect(both[0].body.data._id).toBe(both[1].body.data._id);
    const draft = both[0].body.data;
    expect((await state()).openDraft.number).toBe(draft.number);
    // A draft with no pieces is not submitted (it would complete the job as all loss)
    const read = (await http().get(`${P}/receipts/${draft._id}`).set(as('planner')).expect(200)).body.data;
    expect(read.draft).toBe(true);
    await http().put(`${P}/receipts/${draft._id}`).set(as('planner')).send({ lines: read.lines.map((l: { sobId: string; orderId: string }) => ({ sobId: l.sobId, orderId: l.orderId, quantity: 0 })) }).expect(200);
    const empty = await http().post(`${P}/receipts/${draft._id}/submit`).set(as('planner')).send({});
    expect(empty.body.message).toMatch(/^Enter the pieces received/);
    await http().put(`${P}/receipts/${draft._id}`).set(as('planner')).send({ lines: read.lines.map((l: { sobId: string; orderId: string; max: number }) => ({ sobId: l.sobId, orderId: l.orderId, quantity: l.max })) }).expect(200);
    const posted = (await http().post(`${P}/receipts/${draft._id}/submit`).set(as('planner')).send({}).expect(200)).body.data;
    expect([posted._id, posted.status]).toEqual([draft._id, 'posted']);
    expect((await inT((ctx) => jobs().job(ctx, j.card.id))).status).toBe('completed');
    expect((await http().get(`${P}/receipts?page=1&limit=10&filter=${encodeURIComponent(JSON.stringify({ $and: [{ receiptStatus: { $in: ['draft'] } }] }))}`).set(as('planner')).expect(200)).body.data.data).toEqual([]);
  });

  test('Production Receipts\' To Receive tab (owner 2026-12-02): Work Orders in process with a step done or running; none before', async () => {
    const j = await runningJob(100);
    const ready = async () => (await inT((ctx) => jobs().list(ctx, { plantIds: 'all', readyToReceive: true }))).data.map((r) => r.number);
    expect(await ready()).toEqual([]);
    await enter(j.ops[0].id, { good: 100, final: true });
    expect(await ready()).toEqual([j.card.number]);
  });

  test('a job worker Loss Claim (owner 2026-12-13, the workflow PDF\'s vendor balance): a receipt\'s Short is claimed on its own document, sent, then settled as recovered, replaced or waived; the receipt is not cancelled under it', async () => {
    const j = await runningJob(100);
    const [sheeting, printingOp, packing] = j.ops;
    await packedOutside(packing.id);
    await enter(sheeting.id, { good: 100, final: true });
    await enter(printingOp.id, { good: 190, waste: [{ phase: 'running', quantity: 10 }], final: true });
    const base = '/compat/admin/subcontracting-order';
    const order = (await http().post(`${base}/from-step/${legacyId(packing.id)}`).set(as('planner')).send({}).expect(201)).body.data;
    await http().put(`${base}/${order._id}`).set(as('planner')).send({ qty: order.step.available }).expect(200);
    await http().post(`${base}/${order._id}/submit`).set(as('planner')).send({}).expect(200);
    const challan = (await http().post(`${base}/${order._id}/transfer`).set(as('planner')).send({}).expect(201)).body.data;
    await http().post(`/compat/admin/job-work/${challan._id}/submit`).set(as('planner')).send({}).expect(200);
    const sent = challan.pieces as number;
    const receipt = (await http().post(`${base}/${order._id}/receipt`).set(as('planner')).send({}).expect(201)).body.data;
    const R = `/compat/admin/subcontracting-receipt/${receipt._id}`;
    const L = '/compat/admin/loss-claim';
    const challanId = receipt.items[0].challanId;
    await http().put(R).set(as('planner')).send({ items: [{ challanId, receivedQty: sent - 20, shortQty: 20 }] }).expect(200);
    // A draft receipt's short is not lost yet
    expect((await http().post(`${L}/from-receipt/${receipt._id}/${challanId}`).set(as('planner')).send({})).body.message).toMatch(/is a draft: submit it first/);
    await http().post(`${R}/submit`).set(as('planner')).send({}).expect(200);
    // The reconciliation (plan.txt §31 D): the short is lost, not received; sent = received + lost, nothing out
    const vendor = async () => (await inT((ctx) => app.get(JobReconciliationService).of(ctx, j.card.id))).jobWork.map((w) => [w.sent, w.received, w.lost, w.outstanding]);
    expect(await vendor()).toEqual([[sent, sent - 20, 20, 0]]);
    expect((await http().get(`${L}/of-receipt/${receipt._id}`).set(as('planner')).expect(200)).body.data.map((x: { short: number; claimNumber: string | null }) => [x.short, x.claimNumber])).toEqual([[20, null]]);
    const claim = (await http().post(`${L}/from-receipt/${receipt._id}/${challanId}`).set(as('planner')).send({}).expect(201)).body.data;
    expect([claim.number, claim.status, claim.quantity, claim.supplierName, claim.receiptNumber]).toEqual([expect.stringMatching(/^LCL-\d{4}-\d{4}$/), 'draft', 20, 'Shree Packers', receipt.number]);
    expect((await http().post(`${L}/from-receipt/${receipt._id}/${challanId}`).set(as('planner')).send({})).body.message).toMatch(new RegExp(`claimed on ${claim.number} already`));
    expect((await http().put(`${L}/${claim._id}`).set(as('planner')).send({ quantity: 21 })).body.message).toMatch(/21 is more than the 20 .* short on/);
    await http().put(`${L}/${claim._id}`).set(as('planner')).send({ quantity: 18, note: 'their count sheet says 18 torn in the folder' }).expect(200);
    expect((await http().post(`${L}/${claim._id}/settle`).set(as('planner')).send({ outcome: 'recovered', note: 'DN-12' })).body.message).toMatch(/is settled once submitted/);
    const sentClaim = (await http().post(`${L}/${claim._id}/submit`).set(as('planner')).send({}).expect(200)).body;
    expect(sentClaim.message).toBe(`${claim.number} submitted: sent to Shree Packers`);
    // Owner 2026-12-14: the job is not closed while its claim is open
    expect((await inT((ctx) => jobs().closeCheck(ctx, j.card.id))).blocks).toContain(`Loss Claim ${claim.number} is not settled: settle or cancel it first`);
    // The receipt is not cancelled under its claim
    expect((await http().post(`${R}/cancel`).set(as('planner')).send({ reason: 'counted wrong at the gate' })).body.message).toBe(`${receipt.number} can't be cancelled: what it found short is claimed on ${claim.number}. Cancel that first`);
    expect((await http().post(`${L}/${claim._id}/settle`).set(as('planner')).send({ outcome: 'recovered' })).body.message).toMatch(/the debit note's number/);
    expect((await http().post(`${L}/${claim._id}/settle`).set(as('planner')).send({ outcome: 'waived', note: 'ok' })).body.message).toMatch(/Say why it is waived/);
    const settled = (await http().post(`${L}/${claim._id}/settle`).set(as('planner')).send({ outcome: 'recovered', note: 'Debit note DN-12 in the accounts' }).expect(200)).body.data;
    expect([settled.status, settled.outcome, settled.outcomeNote]).toEqual(['settled', 'recovered', 'Debit note DN-12 in the accounts']);
    // Its claim (18 of the 20) claims that same short: never counted twice
    expect(await vendor()).toEqual([[sent, sent - 20, 20, 0]]);
    expect((await http().post(`${L}/${claim._id}/cancel`).set(as('planner')).send({ reason: 'wrong claim made' })).body.message).toMatch(/is settled: it stays as it ended/);
    expect((await http().get(L).set(as('planner')).expect(200)).body.data.data.map((x: { number: string }) => x.number)).toContain(claim.number);
    expect((await http().post(`${L}/${claim._id}/submit`).set(as('store')).send({})).status).toBe(403);
  });

  test('Receipt counts, QC decides (owner 2026-12-04): sent all, 60 short; the receipt takes Received and Short only, the received wait for the Quality check; QC passes most and rejects some as waste; only then is the order complete; cancelling takes it all back', async () => {
    const j = await runningJob(100);
    const [sheeting, printingOp, packing] = j.ops;
    await packedOutside(packing.id);
    await enter(sheeting.id, { good: 100, final: true });
    await enter(printingOp.id, { good: 190, waste: [{ phase: 'running', quantity: 10 }], final: true });
    const base = '/compat/admin/subcontracting-order';
    const order = (await http().post(`${base}/from-step/${legacyId(packing.id)}`).set(as('planner')).send({}).expect(201)).body.data;
    await http().put(`${base}/${order._id}`).set(as('planner')).send({ qty: order.step.available }).expect(200);
    await http().post(`${base}/${order._id}/submit`).set(as('planner')).send({}).expect(200);
    const challan = (await http().post(`${base}/${order._id}/transfer`).set(as('planner')).send({}).expect(201)).body.data;
    await http().post(`/compat/admin/job-work/${challan._id}/submit`).set(as('planner')).send({}).expect(200);
    const sent = challan.pieces as number;
    const back = sent - 60;
    const receipt = (await http().post(`${base}/${order._id}/receipt`).set(as('planner')).send({}).expect(201)).body.data;
    const R = `/compat/admin/subcontracting-receipt/${receipt._id}`;
    const row = (x: object) => ({ items: [{ challanId: receipt.items[0].challanId, ...x }] });
    expect((await http().put(R).set(as('planner')).send(row({ receivedQty: back, shortQty: 61 }))).body.message).toMatch(/Received .* and Short .* are more than the .* still at Shree Packers$/);
    // Accepted / Rejected sent on a receipt are not the receipt's: it only counts
    const saved = (await http().put(R).set(as('planner')).send(row({ receivedQty: back, shortQty: 60, acceptedQty: 5, rejectedQty: back - 5 })).expect(200)).body.data;
    expect([saved.items[0].receivedQty, saved.items[0].shortQty, saved.items[0].acceptedQty, saved.items[0].rejectedQty]).toEqual([back, 60, 0, 0]);
    const done = (await http().post(`${R}/submit`).set(as('planner')).send({}).expect(200)).body.data;
    expect([done.status, done.totalReceived, done.totalShort, done.waitingQc, done.items[0].qcStatus]).toEqual(['completed', back, 60, 1, 'pending']);
    // Audit 2026-12-13: the short is used up at the job worker (its own posting), never booked back into the job's work in
    // process (it showed sheets that never came back); what came back is
    const inwards = (await owner.query(`
      select w.received, w.back_doc_id is not null as back, w.used_doc_id is not null as used from job_work_inwards w join documents d on d.id = w.challan_id
      where d.number = $1 and w.cancelled_at is null order by w.inward_no`, [challan.number])).rows.map((r: { received: string; back: boolean; used: boolean }) => [Number(r.received), r.back, r.used]);
    expect(inwards).toEqual([[back, true, false], [60, false, true]]);
    // ...and the job can't close while what came back waits for its QC (the PDF: resolve open QC before closure)
    expect((await inT((ctx) => jobs().closeCheck(ctx, j.card.id))).blocks).toContain(`What came back on ${challan.number} waits for its QC: inspect it first`);
    // Waiting for QC: the step has only the short as waste, nothing good yet; the order is not complete
    let card = await inT((ctx) => opcs().get(ctx, packing.id));
    expect([card.totals.good, card.totals.waste]).toEqual([0, 60]);
    let o = (await http().get(`${base}/${order._id}`).set(as('planner')).expect(200)).body.data;
    expect([o.status, o.out, o.waitingQc, o.challans[0].waitingQc]).toEqual(['partially_received', 0, back, back]);
    const list = (await http().get('/compat/admin/subcontracting-receipt/waiting-qc').set(as('planner')).expect(200)).body.data;
    const waiting = list.find((x: { challanNumber: string }) => x.challanNumber === challan.number);
    expect([waiting?.received, waiting?.receiptNumber]).toEqual([back, done.number]);
    // QC: passes all but 4, rejects 4 as waste
    await http().post(`/compat/admin/job-work/${challan._id}/inwards/${waiting.inwardNo}/qc`).set(as('planner'))
      .send({ accepted: back - 4, rejected: 4, rejectedAs: 'waste', reason: 'edge crushed in transit' }).expect(200);
    card = await inT((ctx) => opcs().get(ctx, packing.id));
    expect([card.totals.good, card.totals.waste]).toEqual([back - 4, 64]);
    o = (await http().get(`${base}/${order._id}`).set(as('planner')).expect(200)).body.data;
    expect([o.status, o.waitingQc, o.accepted, o.wasted]).toEqual(['completed', 0, back - 4, 64]);
    const after = (await http().get(R).set(as('planner')).expect(200)).body.data;
    expect([after.waitingQc, after.totalAccepted, after.totalRejected, after.items[0].qcStatus]).toEqual([0, back - 4, 4, 'partly']);
    // Cancelled: the received, its QC and the short taken back; all of it at the job worker again
    await http().post(`${R}/cancel`).set(as('planner')).send({ reason: 'counted wrong at the gate' }).expect(200);
    card = await inT((ctx) => opcs().get(ctx, packing.id));
    o = (await http().get(`${base}/${order._id}`).set(as('planner')).expect(200)).body.data;
    expect([card.totals.good, card.totals.waste, o.out]).toEqual([0, 0, sent]);
  });

  test('Rejection Note (owner 2026-12-04: QC judges, a note decides): rejected pieces are held; Complete is refused while anything is out, waiting for QC or for a decision; the note splits rework / scrap / waste; rework goes back on a draft challan; cancelled it holds them again; all back and decided, Complete works', async () => {
    const j = await runningJob(100);
    const [sheeting, printingOp, packing] = j.ops;
    await packedOutside(packing.id);
    await enter(sheeting.id, { good: 100, final: true });
    await enter(printingOp.id, { good: 200, final: true });
    const base = '/compat/admin/subcontracting-order';
    const RN = '/compat/admin/rejection-note';
    const order = (await http().post(`${base}/from-step/${legacyId(packing.id)}`).set(as('planner')).send({}).expect(201)).body.data;
    await http().put(`${base}/${order._id}`).set(as('planner')).send({ qty: order.step.available }).expect(200);
    await http().post(`${base}/${order._id}/submit`).set(as('planner')).send({}).expect(200);
    const challan = (await http().post(`${base}/${order._id}/transfer`).set(as('planner')).send({}).expect(201)).body.data;
    await http().post(`/compat/admin/job-work/${challan._id}/submit`).set(as('planner')).send({}).expect(200);
    const sent = challan.pieces as number;
    const blockers = async () => (await inT((ctx) => opcs().get(ctx, packing.id))).completeBlockers;
    expect(await blockers()).toEqual([`${sent} Pcs still at Shree Packers (${challan.number})`]);
    expect(await refusal(enter(packing.id, { good: 0, final: true }))).toMatch(/can't be completed yet: .* still at Shree Packers/);
    // Received all; QC passes all but 20, rejects 20: held, the step's good is what passed, nothing wasted yet
    const receipt = (await http().post(`${base}/${order._id}/receipt`).set(as('planner')).send({}).expect(201)).body.data;
    await http().post(`/compat/admin/subcontracting-receipt/${receipt._id}/submit`).set(as('planner')).send({}).expect(200);
    expect(await blockers()).toEqual([`${sent} Pcs back on ${challan.number} wait for the Quality check`]);
    // Return QC is QC's work (owner 2026-12-15): the QC Inspector, who may not enter production, makes it; the store may not
    expect((await http().post(`/compat/admin/job-work/${challan._id}/inwards/1/qc`).set(as('store')).send({ accepted: sent })).status).toBe(403);
    const qc = await http().post(`/compat/admin/job-work/${challan._id}/inwards/1/qc`).set(as('qc')).send({ accepted: sent - 20, rejected: 20, reason: 'glue marks on the flap' }).expect(200);
    expect(qc.body.message).toBe('QC saved: 20 rejected wait for a Rejection Note');
    let card = await inT((ctx) => opcs().get(ctx, packing.id));
    expect([card.totals.good, card.totals.waste, card.heldRejections.map((h) => [h.challanNumber, h.rejected, h.noteNumber])]).toEqual([sent - 20, 0, [[challan.number, 20, null]]]);
    expect(card.completeBlockers).toEqual([`20 Pcs rejected on ${challan.number} wait for a decision (Create Rejection Note)`]);
    // Audit 2026-12-13: nor can the job close while rejected pieces wait for their decision
    expect((await inT((ctx) => jobs().closeCheck(ctx, j.card.id))).blocks).toContain(`Rejected pieces on ${challan.number} wait for a Rejection Note's decision (rework, scrap or waste): submit it first`);
    // Held: never sent again as new work
    expect(await refusal(inT((ctx) => work().draft(ctx, packing.id, { pieces: 20 })))).toMatch(/may send 0 Pcs now/);
    let o = (await http().get(`${base}/${order._id}`).set(as('planner')).expect(200)).body.data;
    expect([o.status, o.waitingDecision, o.accepted]).toEqual(['partially_received', 20, sent - 20]);
    expect((await http().get(`${RN}/waiting`).set(as('planner')).expect(200)).body.data.map((x: { challanNumber: string; rejected: number }) => [x.challanNumber, x.rejected])).toEqual([[challan.number, 20]]);
    // Create Rejection Note: a draft, all for rework to begin with; once only
    const note = (await http().post(`${RN}/from-inward/${challan._id}/1`).set(as('planner')).send({}).expect(201)).body.data;
    expect([note.number, note.status, note.rejected, note.rework, note.qcReason]).toEqual([expect.stringMatching(/^RJN-\d{4}-\d{4}$/), 'draft', 20, 20, 'glue marks on the flap']);
    expect((await http().post(`${RN}/from-inward/${challan._id}/1`).set(as('planner')).send({})).body.message).toMatch(new RegExp(`are on ${note.number} already`));
    expect(await blockers()).toEqual([`20 Pcs rejected on ${challan.number} wait for a decision (submit ${note.number})`]);
    expect((await http().put(`${RN}/${note._id}`).set(as('planner')).send({ rework: 12, scrap: 5, waste: 4 })).body.message).toMatch(/more than the 20 Pcs rejected/);
    await http().put(`${RN}/${note._id}`).set(as('planner')).send({ rework: 12, scrap: 5, waste: 2 }).expect(200);
    expect((await http().post(`${RN}/${note._id}/submit`).set(as('planner')).send({})).body.message).toMatch(/Decide all 20 Pcs: Rework, Scrap and Waste make 19/);
    await http().put(`${RN}/${note._id}`).set(as('planner')).send({ waste: 3 }).expect(200);
    expect((await http().post(`${RN}/${note._id}/submit`).set(as('planner')).send({})).body.message).toMatch(/^Choose the reason for the scrap and waste/);
    const glue = await inT((ctx) => app.get(ReasonsService).create(ctx, { kind: 'waste', code: 'GLUE', label: 'Glue marks' } as never));
    await http().put(`${RN}/${note._id}`).set(as('planner')).send({ reasonId: legacyId(glue.id) }).expect(200);
    const done = (await http().post(`${RN}/${note._id}/submit`).set(as('planner')).send({}).expect(200)).body.data;
    expect([done.status, done.reworkChallanNumber, done.reworkChallanStatus, done.reasonLabel]).toEqual(['submitted', expect.stringMatching(/^JWC-/), 'draft', 'Glue marks']);
    card = await inT((ctx) => opcs().get(ctx, packing.id));
    expect([card.totals.good, card.totals.waste, card.heldRejections]).toEqual([sent - 20, 8, []]);
    expect(card.completeBlockers).toEqual([`${done.reworkChallanNumber} is a draft: submit it or cancel it`]);
    expect((await inT((ctx) => jobs().closeCheck(ctx, j.card.id))).blocks).toContain(`${done.reworkChallanNumber} is a draft: send or cancel it first`);
    o = (await http().get(`${base}/${order._id}`).set(as('planner')).expect(200)).body.data;
    expect([o.waitingDecision, o.wasted]).toEqual([0, 8]);
    // Cancelled while its rework is a draft: the rework challan cancelled, the entry reversed, held again
    await http().post(`${RN}/${note._id}/cancel`).set(as('planner')).send({ reason: 'decided too fast' }).expect(200);
    card = await inT((ctx) => opcs().get(ctx, packing.id));
    expect([card.totals.waste, card.heldRejections.length, card.completeBlockers]).toEqual([0, 1, [`20 Pcs rejected on ${challan.number} wait for a decision (Create Rejection Note)`]]);
    // Decided again: 15 rework, 5 waste; the rework goes out and comes back, QC passes it
    const again = (await http().post(`${RN}/from-inward/${challan._id}/1`).set(as('planner')).send({}).expect(201)).body.data;
    await http().put(`${RN}/${again._id}`).set(as('planner')).send({ rework: 15, scrap: 0, waste: 5, reasonId: legacyId(glue.id), note: 'flaps can be re-glued' }).expect(200);
    const decided = (await http().post(`${RN}/${again._id}/submit`).set(as('planner')).send({}).expect(200)).body.data;
    // A submitted note's inward is not cancelled under it
    expect((await http().post(`/compat/admin/subcontracting-receipt/${receipt._id}/cancel`).set(as('planner')).send({ reason: 'counted wrong at the gate' })).body.message).toMatch(new RegExp(`decided on ${again.number}: cancel that first`));
    await http().post(`/compat/admin/job-work/${legacyId(decided.reworkChallanId)}/submit`).set(as('planner')).send({}).expect(200);
    expect(await blockers()).toEqual([`15 Pcs still at Shree Packers (${decided.reworkChallanNumber})`]);
    expect((await http().post(`${RN}/${again._id}/cancel`).set(as('planner')).send({ reason: 'changed my mind' })).body.message).toMatch(/Its rework went to the job worker on .*: cancel that first/);
    const back = (await http().post(`${base}/${order._id}/receipt`).set(as('planner')).send({}).expect(201)).body.data;
    await http().post(`/compat/admin/subcontracting-receipt/${back._id}/submit`).set(as('planner')).send({}).expect(200);
    await passQc(back._id);
    expect(await blockers()).toEqual([]);
    o = (await http().get(`${base}/${order._id}`).set(as('planner')).expect(200)).body.data;
    expect([o.status, o.accepted, o.wasted]).toEqual(['completed', sent - 5, 5]);
    // Everything back, checked and decided: Complete
    await enter(packing.id, { good: 0, final: true });
    card = await inT((ctx) => opcs().get(ctx, packing.id));
    expect([card.status, card.totals.good, card.totals.waste]).toEqual(['completed', sent - 5, 5]);
    const list = (await http().get(`${RN}?page=1&limit=10`).set(as('planner')).expect(200)).body.data.data.map((x: { number: string; status: string }) => [x.number, x.status]);
    expect(list).toEqual([[again.number, 'submitted'], [note.number, 'cancelled']]);
  });

  test('Goes with the order (owner 2026-12-04): the order says its product and where its quantity comes from; store material on it goes out on the challan, its tool is at the job worker until marked Returned and keeps the order from Completed', async () => {
    const j = await runningJob(100);
    const [sheeting, printingOp, packing] = j.ops;
    await packedOutside(packing.id);
    await enter(sheeting.id, { good: 100, final: true });
    await enter(printingOp.id, { good: 190, waste: [{ phase: 'running', quantity: 10 }], final: true });
    const base = '/compat/admin/subcontracting-order';
    const order = (await http().post(`${base}/from-step/${legacyId(packing.id)}`).set(as('planner')).send({ rate: 0.5 }).expect(201)).body.data;
    // First what it is for: the product, the step, and the step before (took, good, waste) giving what it sends
    expect(order.products[0].productName).toEqual(expect.any(String));
    expect([order.before.label, order.before.good, order.before.waste, order.step.label]).toEqual([expect.stringMatching(/^Printing/), 190, 10, expect.stringMatching(/^Packing/)]);
    // A die, store tape and a sample go with it
    const tape = await inT((ctx) => app.get(ItemsService).create(ctx, { itemType: 'packing', name: `Packing tape ${Date.now() % 100000}`, stockUom: 'Nos' } as never));
    await inT((ctx) => app.get(StockLedgerService).post(ctx, { lines: [{ movementType: 'opening', itemId: tape.id, storageLocationId: t.store, quantity: 20, rate: 30 }] }));
    const die = await inT((ctx) => app.get(ToolsService).create(ctx, { kind: 'offset_die', code: `DIE-GW-${Date.now() % 100000}`, name: 'Die of the carton', productId: t.product }));
    const put = (lines: unknown[]) => http().put(`${base}/${order._id}/goes-with`).set(as('planner')).send({ lines });
    expect((await put([{ kind: 'inventory', itemId: legacyId(tape.id) }])).body.message).toMatch(/how much .* goes\?$/);
    expect((await put([{ kind: 'reference', name: '' }])).body.message).toMatch(/say what the reference is/);
    const saved = (await put([{ kind: 'tool', toolId: legacyId(die.id) }, { kind: 'inventory', itemId: legacyId(tape.id), quantity: 6 }, { kind: 'reference', name: 'Approved printed sample', quantity: 2 }]).expect(200)).body.data;
    expect(saved.goesWith.map((g: { kind: string; quantity: number }) => [g.kind, g.quantity])).toEqual([['tool', 1], ['inventory', 6], ['reference', 2]]);
    // Ordered for exactly what the step may take now (so only the tool keeps it from Completed)
    await http().put(`${base}/${order._id}`).set(as('planner')).send({ qty: order.step.available }).expect(200);
    // Transfer Material: the tape on the challan as a store line; sent, the die is at the job worker
    await http().post(`${base}/${order._id}/submit`).set(as('planner')).send({}).expect(200);
    const challan = (await http().post(`${base}/${order._id}/transfer`).set(as('planner')).send({}).expect(201)).body.data;
    expect(challan.lines.filter((l: { source: string }) => l.source === 'store').map((l: { itemName: string; quantity: number }) => [l.itemName, l.quantity])).toEqual([[tape.name, 6]]);
    await http().post(`/compat/admin/job-work/${challan._id}/submit`).set(as('planner')).send({}).expect(200);
    const stockOf = async () => Number((await owner.query(`select coalesce(sum(quantity), 0) q from stock_balances where item_id = $1 and storage_location_id = $2`, [tape.id, t.store])).rows[0].q);
    expect(await stockOf()).toBe(14);
    let now = (await http().get(`${base}/${order._id}`).set(as('planner')).expect(200)).body.data;
    expect(now.toolsOut.map((x: { code: string }) => x.code)).toEqual([die.code]);
    // Out: not put on another order
    const other = await runningJob(100);
    await owner.query('update operation_cards o set outside = true, supplier_id = p.supplier_id, machine_id = p.machine_id from operation_cards p where o.id = $1 and p.id = $2', [other.ops[2].id, packing.id]);
    await enter(other.ops[0].id, { good: 100, final: true });
    await enter(other.ops[1].id, { good: 200, final: true });
    const second = (await http().post(`${base}/from-step/${legacyId(other.ops[2].id)}`).set(as('planner')).send({}).expect(201)).body.data;
    expect((await http().put(`${base}/${second._id}/goes-with`).set(as('planner')).send({ lines: [{ kind: 'tool', toolId: legacyId(die.id) }] })).body.message).toMatch(new RegExp(`${die.code} is at Shree Packers on ${order.number}: mark it returned there first$`));
    // Everything received: not Completed while the die is out; Returned completes it
    const receipt = (await http().post(`${base}/${order._id}/receipt`).set(as('planner')).send({}).expect(201)).body.data;
    await http().post(`/compat/admin/subcontracting-receipt/${receipt._id}/submit`).set(as('planner')).send({}).expect(200);
    await passQc(receipt._id);
    now = (await http().get(`${base}/${order._id}`).set(as('planner')).expect(200)).body.data;
    expect([now.status, now.received >= now.qty, now.toolsOut.length]).toEqual(['partially_received', true, 1]);
    const back = (await http().post(`${base}/${order._id}/tools-returned`).set(as('planner')).send({ toolIds: [now.toolsOut[0]._id] }).expect(200)).body.data;
    expect([back.status, back.toolsOut]).toEqual(['completed', []]);
  });

  test('Subcontracting as ERPNext, no BOM (owner 2026-12-02): Order (service × rate = amount) → Send to Subcontractor → Subcontracting Receipt (draft moves nothing; Submit: inward and QC); ERPNext\'s statuses and words; rejected back on the same order; cancel and close', async () => {
    const sc = () => app.get(SubcontractingService);
    const j = await runningJob(100);
    const [sheeting, printingOp, packing] = j.ops;
    await enter(sheeting.id, { good: 100, final: true });
    await enter(printingOp.id, { good: 200 });
    await packedOutside(packing.id);
    // Owner 2026-12-02: only once the step before is fully complete
    expect(await refusal(inT((ctx) => sc().create(ctx, packing.id)))).toMatch(/is not complete yet: .*'s Subcontracting Order is made once the step before is complete$/);
    await enter(printingOp.id, { good: 0, final: true });
    expect(await refusal(inT((ctx) => sc().create(ctx, printingOp.id)))).toMatch(/only an outside step has a Subcontracting Order$/);
    const plan = await inT((ctx) => opcs().get(ctx, packing.id));
    const room = Math.max(plan.plannedIn, plan.totals.available + plan.totals.taken);
    // The order: the step's pieces still to order, the service at its rate (Amount = Qty × Rate)
    const o = await inT((ctx) => sc().create(ctx, packing.id, { rate: 0.5 }));
    expect([o.number, o.status, o.statusLabel, o.qty, o.rate, o.amount, o.supplierName]).toEqual([expect.stringMatching(/^SCO-\d{4}-\d{4}$/), 'draft', 'Draft', room, 0.5, Math.round(room * 50) / 100, 'Shree Packers']);
    expect(await refusal(inT((ctx) => sc().update(ctx, o.id, { qty: room + 1 })))).toMatch(/may be ordered for [\d,.]+ \w+ more/);
    expect(await refusal(inT((ctx) => sc().update(ctx, o.id, { transactionDate: '2026-01-10', scheduleDate: '2026-01-01' })))).toBe('Required By cannot be before the order Date');
    expect(await refusal(inT((ctx) => sc().transfer(ctx, o.id)))).toBe(`${o.number} is a draft: submit it first`);
    expect((await inT((ctx) => sc().submit(ctx, o.id))).statusLabel).toBe('Open');
    expect(await refusal(inT((ctx) => sc().create(ctx, packing.id)))).toMatch(new RegExp(`is ordered in full \\(${o.number}\\)$`));
    // Transfer Material: a draft Send to Subcontractor at the order's rate; submitted, the order's material status follows
    const ch = await inT((ctx) => sc().transfer(ctx, o.id, { vehicleNo: 'gj01ab1234' }));
    expect([ch.status, ch.subcontractingOrderId, ch.subcontractingOrderNumber, ch.rate]).toEqual(['draft', o.id, o.number, 0.5]);
    await inT((ctx) => work().submit(ctx, ch.id));
    const sent = ch.pieces as number;
    let now = await inT((ctx) => sc().get(ctx, o.id));
    expect([now.sent, now.out, now.statusLabel]).toEqual([sent, sent, sent >= room ? 'Material Transferred' : 'Partial Material Transferred']);
    expect(now.suppliedItems.find((x) => x.itemId === t.paper)?.suppliedQty).toBeGreaterThan(0);
    // The receipt: a draft moves nothing; ERPNext's checks
    const r = await inT((ctx) => sc().newReceipt(ctx, o.id, { supplierDocNo: 'SP/9' }));
    expect([r.number, r.statusLabel, r.items.map((x) => [x.challanNumber, x.receivedQty, x.shortQty])]).toEqual([expect.stringMatching(/^SCR-\d{4}-\d{4}$/), 'Draft', [[ch.number, sent, 0]]]);
    expect(await refusal(inT((ctx) => sc().newReceipt(ctx, o.id)))).toBe(`Row 1: ${ch.number} is on the draft ${r.number}: submit or cancel that first`);
    expect(await refusal(inT((ctx) => sc().updateReceipt(ctx, r.id, { postingDate: '2999-01-01' })))).toBe('Posting Date cannot be future date');
    expect(await refusal(inT((ctx) => sc().updateReceipt(ctx, r.id, { items: [{ challanId: ch.id, receivedQty: 0 }] })))).toBe('Row 1: enter the Received Qty (or what is short)');
    expect(await refusal(inT((ctx) => sc().updateReceipt(ctx, r.id, { items: [{ challanId: ch.id, receivedQty: sent + 1 }] })))).toBe(`Row 1: only ${sent} ${o.uom} of ${ch.number} are still at Shree Packers`);
    const rej = Math.floor(sent / 4);
    const acc = sent - rej;
    // Owner 2026-12-04: the receipt counts; its Quality check (after Submit) passes and rejects
    const counted = await inT((ctx) => sc().submitReceipt(ctx, r.id));
    expect([counted.statusLabel, counted.items[0].inwardNo, counted.items[0].qcStatus, counted.waitingQc]).toEqual(['Completed', 1, 'pending', 1]);
    expect((await inT((ctx) => opcs().get(ctx, packing.id))).totals.good).toBe(0);
    await inT((ctx) => work().qc(ctx, ch.id, 1, { accepted: acc, rejected: rej, rejectedAs: 'rework', reason: 'crushed corners' }));
    const done = await inT((ctx) => sc().receipt(ctx, r.id));
    expect([done.items[0].qcStatus, done.items[0].reworkNumber !== null, done.items[0].amount]).toEqual(['partly', true, Math.round(acc * 50) / 100]);
    expect((await inT((ctx) => opcs().get(ctx, packing.id))).totals.good).toBe(acc);
    expect((await inT((ctx) => work().get(ctx, ch.id))).serviceCharged).toBe(Math.round(acc * 50) / 100);
    now = await inT((ctx) => sc().get(ctx, o.id));
    expect([now.accepted, now.rejected, now.statusLabel]).toEqual([acc, rej, 'Partially Received']);
    // The rejected go back on the same order (a rework challan), and come back on a receipt of it
    const rw = now.challans.find((c) => c.kind === 'rework');
    expect([rw?.status, rw?.pieces]).toEqual(['draft', rej]);
    expect(await refusal(inT((ctx) => sc().close(ctx, o.id, 'job worker stopped')))).toBe(`${o.number} has the draft ${rw?.number}: send or cancel it first`);
    await inT((ctx) => work().submit(ctx, rw?.id as string));
    expect(await refusal(inT((ctx) => sc().close(ctx, o.id, 'job worker stopped')))).toBe(`${rej} ${o.uom} of ${o.number} are still at Shree Packers: receive them first`);
    const r2 = await inT((ctx) => sc().newReceipt(ctx, o.id));
    await inT((ctx) => sc().submitReceipt(ctx, r2.id));
    await passQc(r2.id);
    now = await inT((ctx) => sc().get(ctx, o.id));
    expect([now.received, now.statusLabel]).toEqual([sent, sent >= room ? 'Completed' : 'Partially Received']);
    expect(await refusal(inT((ctx) => sc().cancel(ctx, o.id, 'ordered twice')))).toMatch(/cancel its Send to Subcontractor and Receipts first$/);
    // A receipt cancelled: its inward and the step's entry reversed, the order follows
    await inT((ctx) => sc().cancelReceipt(ctx, r2.id, 'counted wrong'));
    expect((await inT((ctx) => sc().get(ctx, o.id))).statusLabel).toBe('Partially Received');
    expect((await inT((ctx) => opcs().get(ctx, packing.id))).totals.good).toBe(acc);
    // Received again and the step's last: complete; the order closed for what is not coming
    const r3 = await inT((ctx) => sc().newReceipt(ctx, o.id));
    await inT((ctx) => sc().submitReceipt(ctx, r3.id));
    const last = await inT((ctx) => sc().receipt(ctx, r3.id));
    await inT((ctx) => work().qc(ctx, last.items[0].challanId, last.items[0].inwardNo as number, { accepted: last.items[0].receivedQty, rejected: 0, final: true }));
    expect((await inT((ctx) => opcs().get(ctx, packing.id))).status).toBe('completed');
    if (sent < room) expect((await inT((ctx) => sc().close(ctx, o.id, 'the rest is not coming'))).statusLabel).toBe('Closed');
    // The lists
    expect((await inT((ctx) => sc().list(ctx, { plantIds: [j.card.plantId], q: 'shree' }))).data.map((x) => x.number)).toEqual([o.number]);
    expect((await inT((ctx) => sc().receipts(ctx, { plantIds: [j.card.plantId], statuses: ['completed'] }))).data.map((x) => x.number).sort()).toEqual([r.number, r3.number].sort());
  });

  test('job work QC (owner 2026-11-26): rejected that can\'t be redone are the step\'s waste with its reason; a pending inward is cancelled with nothing to reverse; a draft is cancelled with nothing moved', async () => {
    const j = await runningJob(100);
    const [sheeting, printingOp, packing] = j.ops;
    await enter(sheeting.id, { good: 100 });
    await enter(printingOp.id, { good: 200 });
    await packedOutside(packing.id);
    const d0 = await inT((ctx) => work().draft(ctx, packing.id, { pieces: 4 }));
    const gone = await inT((ctx) => work().cancel(ctx, d0.id, 'wrong job worker'));
    expect([gone.status, await atPlace(j.card.id, 'vendor')]).toEqual(['cancelled', 0]);
    const d = await inT((ctx) => work().create(ctx, packing.id, { pieces: 8 }));
    await inT((ctx) => work().inward(ctx, d.id, { received: 8 }));
    const undone = await inT((ctx) => work().cancelInward(ctx, d.id, 1, 'counted at the gate twice'));
    expect([undone.status, undone.waitingQc]).toEqual(['sent', []]);
    await inT((ctx) => work().inward(ctx, d.id, { received: 8 }));
    const reason = await inT((ctx) => app.get(ReasonsService).create(ctx, { kind: 'waste', code: 'TORN', label: 'Torn at the job worker' } as never));
    // A cancelled inward keeps its number: the next is inward 2. The step's waste takes no master reason (owner
    // 2026-12-02); one given is still a waste reason
    expect(await refusal(inT((ctx) => work().qc(ctx, d.id, 2, { accepted: 6, rejected: 2, rejectedAs: 'waste', reason: 'torn flaps', wasteReasonId: randomUUID() })))).toMatch(/not a waste reason/);
    expect(reason.label).toBe('Torn at the job worker');
    const done = await inT((ctx) => work().qc(ctx, d.id, 2, { accepted: 6, rejected: 2, rejectedAs: 'waste', reason: 'torn flaps' }));
    expect([done.inwards[1].rejectedAs, done.inwards[1].rework]).toEqual(['waste', null]);
    expect((await inT((ctx) => opcs().get(ctx, packing.id))).totals).toMatchObject({ good: 6, waste: 2 });
  });

  test('job work: a challan sends the job\'s work in process to the job worker; the inward brings it back as the outside step\'s entry; nothing of the job finishes or closes while it is out', async () => {
    const j = await runningJob(100);
    const [sheeting, printingOp, packing] = j.ops;
    await enter(sheeting.id, { good: 100 });
    await enter(printingOp.id, { good: 200 });
    expect(await refusal(inT((ctx) => work().create(ctx, printingOp.id, { lines: [{ itemId: t.paper, quantity: 10 }] })))).toMatch(/is done in the plant: only an outside step goes to a job worker/);
    await packedOutside(packing.id);
    const form = await inT((ctx) => work().form(ctx, packing.id));
    expect([form.supplier?.name, form.lots.find((l) => l.itemId === t.paper)?.quantity]).toEqual(['Shree Packers', 100]);
    expect(await refusal(inT((ctx) => work().create(ctx, packing.id, { lines: [{ itemId: t.paper, quantity: 101 }] })))).toMatch(/only 100 of .* is in the job's work in process/);
    const ch = await inT((ctx) => work().create(ctx, packing.id, { vehicleNo: 'gj01ab1234', lines: [{ itemId: t.paper, quantity: 60, description: 'Printed cartons, sheets, for packing' }] }));
    expect([ch.number, ch.status, ch.vehicleNo, ch.value, ch.lines[0].outstanding, ch.dueBack > ch.challanDate]).toEqual([expect.stringMatching(/^JWC-\d{4}-\d{4}$/), 'sent', 'GJ01AB1234', 60, 60, true]);
    expect([await atPlace(j.card.id, 'wip'), await atPlace(j.card.id, 'vendor')]).toEqual([40, 60]);
    // Its challan as a PDF, to travel with the goods (the page's print came out blank)
    expect(await pdfOf(`/compat/admin/job-work/${legacyId(ch.id)}/pdf`)).toEqual([200, '%PDF', `${ch.number}.pdf`]);
    // Out at the job worker: no last receipt, no close
    expect((await inT((ctx) => jobs().closeCheck(ctx, j.card.id))).blocks.join(' | ')).toMatch(new RegExp(`Its work is still at the job worker on ${ch.number}`));
    // The inward: 55 sheets back, 5 used up there; the step's entry 300 good
    expect(await refusal(inT((ctx) => work().inward(ctx, ch.id, { lines: [{ lineNo: 1, back: 61 }], entry: { good: 300 } })))).toMatch(/only 60 .* is still at Shree Packers/);
    // A word is refused (it reached the stock postings as NaN)
    expect(await refusal(inT((ctx) => work().inward(ctx, ch.id, { lines: [{ lineNo: 1, back: 'abc', used: 5 }], entry: { good: 300 } } as never)))).toBe('Line 1: what came back is a number');
    const back = await inT((ctx) => work().inward(ctx, ch.id, { supplierDocNo: 'SP/45', lines: [{ lineNo: 1, back: 55, used: 5 }], entry: { good: 300 } }));
    expect([back.status, back.lines[0].back, back.lines[0].used, back.lines[0].outstanding]).toEqual(['received', 55, 5, 0]);
    // Its timeline (Frappe's form timeline): the inward and the print as entries of their own, newest first; the step's
    // entry on the Operation Card's; a comment added, removed only by who wrote it
    const timelineOf = async (docId: string, who = 'planner') => (await http().get(`/compat/admin/documents/${legacyId(docId)}/timeline`).set(as(who))).body.data as { kind: string; text: string | null; by: { name: string } | null; mine: boolean; _id: string }[];
    const tl = await timelineOf(ch.id);
    expect(tl.map((e) => e.kind)).toEqual(expect.arrayContaining(['event', 'print', 'created']));
    expect(tl.find((e) => e.kind === 'event')?.text).toBe('recorded inward 1 (SP/45): line 1 55 back, 5 used there');
    expect(tl.findIndex((e) => e.kind === 'event')).toBeLessThan(tl.findIndex((e) => e.kind === 'print'));
    expect((await timelineOf(packing.id)).find((e) => e.kind === 'event')?.text).toMatch(/^entered 300 \w+ good( as the final entry)? \(entry 1\)$/);
    const said = await http().post(`/compat/admin/documents/${legacyId(ch.id)}/comments`).set(as('planner')).send({ body: '  Vehicle left at 4 pm  ' });
    expect([said.status, said.body.message]).toEqual([201, 'Comment added']);
    expect((await http().post(`/compat/admin/documents/${legacyId(ch.id)}/comments`).set(as('planner')).send({ body: ' ' })).body.message).toBe('Write the comment first');
    const top = (await timelineOf(ch.id))[0];
    expect([top.kind, top.text, top.mine]).toEqual(['comment', 'Vehicle left at 4 pm', true]);
    expect((await http().delete(`/compat/admin/documents/${legacyId(ch.id)}/comments/${top._id}`).set(as('admin'))).body.message).toBe('Only who wrote a comment removes it');
    expect((await http().delete(`/compat/admin/documents/${legacyId(ch.id)}/comments/${top._id}`).set(as('planner'))).body.message).toBe('Comment removed');
    expect((await timelineOf(ch.id)).some((e) => e.kind === 'comment')).toBe(false);
    expect([await atPlace(j.card.id, 'wip'), await atPlace(j.card.id, 'vendor')]).toEqual([95, 0]);
    expect((await inT((ctx) => opcs().get(ctx, packing.id))).totals.good).toBe(300);
    // Its entry goes only with its inward
    expect(await refusal(inT((ctx) => opcs().reverseLast(ctx, packing.id, 'counted wrong')))).toMatch(new RegExp(`is ${ch.number}'s inward 1: cancel that inward on its challan`));
    const undone = await inT((ctx) => work().cancelInward(ctx, ch.id, 1, 'counted at the gate twice'));
    expect([undone.status, undone.lines[0].outstanding, await atPlace(j.card.id, 'vendor'), (await inT((ctx) => opcs().get(ctx, packing.id))).totals.good]).toEqual(['sent', 60, 60, 0]);
    // Nothing came back: the challan cancels, its goods back in the work in process
    const gone = await inT((ctx) => work().cancel(ctx, ch.id, 'the job worker could not take it'));
    expect([gone.status, await atPlace(j.card.id, 'wip')]).toEqual(['cancelled', 100]);
  });

  test('job work, as ERPNext\'s subcontracting: store material goes with the job\'s work; what was used goes into the job\'s work, the rest back to its store; the job worker\'s charge is the step\'s cost; its bill', async () => {
    const j = await runningJob(100);
    const [sheeting, printingOp, packing] = j.ops;
    await enter(sheeting.id, { good: 100 });
    await enter(printingOp.id, { good: 200 });
    await packedOutside(packing.id);
    const form = await inT((ctx) => work().form(ctx, packing.id));
    const ink = form.storeLots.find((l) => l.itemId === t.inks.k) as (typeof form.storeLots)[number];
    expect(ink).toBeDefined();
    const inkLine = { source: 'store' as const, itemId: ink.itemId, batch: ink.batch, storageLocationId: ink.storageLocationId };
    expect(await refusal(inT((ctx) => work().create(ctx, packing.id, { lines: [{ ...inkLine, quantity: 1 }] })))).toBe('Enter what of the job\'s work goes to the job worker');
    expect(await refusal(inT((ctx) => work().create(ctx, packing.id, { lines: [{ itemId: t.paper, quantity: 100 }, { ...inkLine, quantity: ink.quantity + 1 }] })))).toMatch(/asks only .* more of it for the job/);
    expect(await refusal(inT((ctx) => work().create(ctx, packing.id, { rate: -1, lines: [{ itemId: t.paper, quantity: 100 }] })))).toBe('The charge a unit is 0 or more');
    const storeBefore = Number((await owner.query(`select coalesce(sum(quantity), 0) as q from stock_balances where item_id = $1 and storage_location_id = $2 and special_stock = ''`, [ink.itemId, ink.storageLocationId])).rows[0].q);
    const ch = await inT((ctx) => work().create(ctx, packing.id, { rate: 0.5, lines: [{ itemId: t.paper, quantity: 100 }, { ...inkLine, quantity: 0.15 }] }));
    expect([ch.lines.map((l) => l.source), ch.rate, await atPlace(j.card.id, 'vendor')]).toEqual([['wip', 'store'], 0.5, 100.15]);
    // Against the job's MR line for the ink: issued to the job (its hold taken), less what comes back to the store
    const issuedOn = async () => Number((await owner.query('select issued_qty from mr_lines where id = $1', [ch.lines[1].mrLineId])).rows[0].issued_qty);
    expect([ch.lines[1].mrLineId, await issuedOn()]).toEqual([expect.any(String), 0.15]);
    // Back: all 100 sheets; 0.1 of the ink used into the work, 0.05 back to its store; 300 packed, charged 0.5 each
    const back = await inT((ctx) => work().inward(ctx, ch.id, { lines: [{ lineNo: 1, back: 100 }, { lineNo: 2, used: 0.1, back: 0.05 }], entry: { good: 300 } }));
    expect([back.status, back.serviceCharged, back.inwards[0].serviceAmount]).toEqual(['received', 150, 150]);
    expect([await atPlace(j.card.id, 'wip'), await atPlace(j.card.id, 'vendor')]).toEqual([100.1, 0]);
    const storeAfter = Number((await owner.query(`select coalesce(sum(quantity), 0) as q from stock_balances where item_id = $1 and storage_location_id = $2 and special_stock = ''`, [ink.itemId, ink.storageLocationId])).rows[0].q);
    expect(storeAfter).toBeCloseTo(storeBefore - 0.1, 3);
    expect(await issuedOn()).toBeCloseTo(0.1, 3);
    // The charge is the outside step's cost: on the cost sheet, and carried by the receipt with its share of the work
    const sheet = await inT((ctx) => costs().sheet(ctx, j.card.id));
    expect(sheet.operations.find((o) => o.jobWork > 0)).toMatchObject({ jobWork: 150 });
    // The jobs report counts it too, as the cost sheet (the ten-order scenario: it left the job worker's charge out)
    const report = await inT((ctx) => app.get(ManufacturingReportsService).jobs(ctx, { plantIds: [t.ahd] }));
    expect(report.data.find((d) => d.id === j.card.id)?.actualOperating).toBeCloseTo(sheet.actual.operating, 1);
    const row = (await inT((ctx) => receipts().finishForm(ctx, j.card.id))).rows[0];
    const prd = await inT((ctx) => receipts().finish(ctx, j.card.id, { lines: [{ sobId: row.sobId, orderId: row.orderId, quantity: 300 }] }));
    const { rows: [packed] } = await owner.query('select cost from production_receipt_operations where receipt_id = $1 and opc_id = $2', [prd.id, packing.id]);
    expect(Number(packed.cost)).toBeGreaterThan(0);
    // The job worker's bill goes in the accounts software (owner: no purchase invoice): no route records one here
    expect((await http().post(`/compat/admin/job-work/${legacyId(ch.id)}/bills`).set(as('admin')).send({ billNo: 'SP/88', amount: 160 })).status).toBe(404);
  });

  test('job work from the store, and the job\'s materials: the lot bought for the job\'s line comes first and is named; its hold sits in it (owner 2026-11-17)', async () => {
    const j = await runningJob(100);
    const [sheeting, printingOp, packing] = j.ops;
    await enter(sheeting.id, { good: 100 });
    await enter(printingOp.id, { good: 200 });
    await packedOutside(packing.id);
    const inkLine = j.mr.lines.find((l: { itemId: string }) => l.itemId === t.inks.k) as { id: string };
    // 0.1 Kg of its black bought for its line came on a GRN in their own batch (its opening stock, with no batch, is older)
    const actor = await who('admin');
    const supplier = await inT((ctx) => app.get(SuppliersService).create(ctx, { name: 'Ink House', gstin: gstin('24AABCI4321D1Z'), city: 'Ahmedabad', itemTypes: ['ink'] } as never));
    const due = new Date(Date.now() + 5 * 864e5).toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' });
    const draft = await inT((ctx) => app.get(DirectPoService).create(ctx, actor, { supplierId: supplier.id, plantId: t.ahd, deliveryDate: due, modeOfTransport: 'road', lines: [{ itemId: t.inks.k, quantity: 0.1, rate: 600, gstPercent: 18 }] } as never));
    await owner.query('update po_lines set mr_line_id = $1 where po_id = $2', [inkLine.id, draft.id]);
    await inT((ctx) => app.get(PoService).send(ctx, draft.id, 'manual', actor));
    const grns = app.get(GrnService);
    const grn = await inT((ctx) => grns.create(ctx, { poId: draft.id, storageLocationId: t.store, lines: [{ poLineId: draft.lines[0].id, quantity: 0.1, batch: 'INK-OWN' }] } as never, actor));
    await inT((ctx) => grns.sendToQc(ctx, grn.id, actor));
    await inT((ctx) => grns.recordQc(ctx, actor, grn.id, { lines: [{ lineId: grn.lines[0].id, accepted: 0.1 }] } as never));
    const form = await inT((ctx) => work().form(ctx, packing.id));
    const inks = form.storeLots.filter((l) => l.itemId === t.inks.k);
    expect(inks.map((l) => [l.batch, l.ownLot, l.boughtFor])).toEqual([['INK-OWN', true, null], ['', false, null]]);
    // The job's materials say where its black is held: its own lot, the rest from free stock
    const black = (await inT((ctx) => cards().materials(ctx, j.card.id))).materials.find((m) => m.itemId === t.inks.k) as { reserved: number; heldIn: { ownQty: number; own: { batch: string; quantity: number }[]; fromFree: { quantity: number; lots: { batch: string }[] } }[] };
    expect(black.heldIn).toHaveLength(1);
    expect(black.reserved).toBe(0.151);
    expect(black.heldIn[0]).toMatchObject({ ownQty: 0.1, own: [{ batch: 'INK-OWN', quantity: 0.1 }], fromFree: { quantity: 0.051, lots: [{ batch: '', quantity: 0.051 }] } });
    // The user's choice of lot is kept: the older one goes when asked
    const older = inks[1];
    const ch = await inT((ctx) => work().create(ctx, packing.id, { lines: [{ itemId: t.paper, quantity: 100 }, { source: 'store', itemId: older.itemId, batch: older.batch, storageLocationId: older.storageLocationId, quantity: 0.05 }] }));
    expect(ch.lines.map((l) => [l.source, l.batch])).toEqual([['wip', expect.any(String)], ['store', '']]);
  });

  test('job work: the ITC-04 data (sent and received back, with the job worker\'s GSTIN), the challans\' list, over the screens\' API; the rights', async () => {
    const j = await runningJob(100);
    const [sheeting, printingOp, packing] = j.ops;
    await enter(sheeting.id, { good: 100 });
    await enter(printingOp.id, { good: 200 });
    await packedOutside(packing.id);
    const P = '/compat/admin/job-work';
    const form = (await http().get(`${P}/form/${legacyId(packing.id)}`).set(as('planner'))).body.data;
    const paperLot = form.lots.find((l: { itemName: string }) => /Art Card/.test(l.itemName));
    expect((await http().post(`${P}/opc/${legacyId(packing.id)}`).set(as('store')).send({ lines: [] })).status).toBe(403);
    const made = await http().post(`${P}/opc/${legacyId(packing.id)}`).set(as('planner')).send({ lines: [{ itemId: paperLot.itemId, batch: paperLot.batch, quantity: 50 }] });
    // Owner 2026-11-26: a draft first, nothing moved; its Submit sends it
    expect([made.status, made.body.message, made.body.data.status]).toEqual([201, `${made.body.data.number}: draft made, Submit sends it to Shree Packers`, 'draft']);
    const sent = await http().post(`${P}/${made.body.data._id}/submit`).set(as('planner'));
    expect([sent.status, sent.body.message, sent.body.data.status]).toEqual([200, `${made.body.data.number}: sent to Shree Packers`, 'sent']);
    const list = (await http().get(`${P}?status=out`).set(as('planner'))).body.data;
    expect([list.data.map((c: { number: string }) => c.number), list.counts.out]).toEqual([[made.body.data.number], 1]);
    const inward = await http().post(`${P}/${made.body.data._id}/inwards`).set(as('planner')).send({ lines: [{ lineNo: 1, back: 50 }], entry: { good: 300 } });
    expect([inward.status, inward.body.data.status]).toEqual([200, 'received']);
    const itc = await inT((ctx) => reports().itc04(ctx, { plantIds: [t.ahd] }));
    expect(itc.data.map((r) => [r.challan, r.gstin, r.quantity, r.value])).toEqual([[made.body.data.number, gstin('24AABCS9876K1Z'), 50, 50]]);
    expect(itc.received.map((r) => [r.challan, r.back, r.used])).toEqual([[made.body.data.number, 50, 0]]);
    expect((await http().get('/compat/admin/manufacturing-reports/itc04').set(as('planner'))).status).toBe(200);
  });

  // ── Scrap as stock (ERPNext: the Manufacture entry's scrap items, the finished good's cost less the scrap) ──
  const scrap = () => app.get(ScrapService);
  const yardKg = () => owner.query(`select coalesce(sum(b.quantity), 0)::float as q from stock_balances b join storage_locations l on l.id = b.storage_location_id where l.kind = 'scrap' and l.plant_id = $1`, [t.ahd]).then((r) => r.rows[0].q as number);


  // ── Hard cases (owner 2026-11-28 "do all the testing"): two people at once on the floor, each ending with the stock
  // history matching every balance ──
  const settled = (rs: PromiseSettledResult<unknown>[]) => ({ ok: rs.filter((r) => r.status === 'fulfilled').length, refused: rs.filter((r) => r.status === 'rejected').length });
  const ledgerClean = async () => expect(await inT((ctx) => app.get(StockLedgerService).reconcile(ctx))).toEqual([]);

  test('hard case: two entries at once on one step, together more than it was given: one is recorded, the other refused; the step never takes more', async () => {
    const j = await runningJob(100);
    const [sheeting, printingOp] = j.ops;
    await enter(sheeting.id, { good: 100, final: true });
    const available = (await inT((ctx) => opcs().get(ctx, printingOp.id))).totals.available;
    const each = Math.ceil(available * 0.6);
    const rs = await Promise.allSettled([enter(printingOp.id, { good: each }), enter(printingOp.id, { good: each })]);
    expect(settled(rs)).toEqual({ ok: 1, refused: 1 });
    expect((await inT((ctx) => opcs().get(ctx, printingOp.id))).totals.good).toBe(each);
    await ledgerClean();
  });

  test('hard case: two finishes of one job at once, each for all it may receive: received once, the other refused', async () => {
    const { card } = await ranJob(300);
    const row = (await inT((ctx) => receipts().finishForm(ctx, card.id))).rows[0];
    const one = () => inT((ctx) => receipts().finish(ctx, card.id, { lines: [{ sobId: row.sobId, orderId: row.orderId, quantity: row.max }] }));
    const rs = await Promise.allSettled([one(), one()]);
    expect(settled(rs)).toEqual({ ok: 1, refused: 1 });
    expect((await inT((ctx) => receipts().finishForm(ctx, card.id))).rows[0]).toMatchObject({ received: row.max, max: 0 });
    await ledgerClean();
  });

  test('hard case: the paper issued twice at once, each time all the MR asks: issued once, the other refused', async () => {
    const j = await openJob();
    await inT((ctx) => jobs().submit(ctx, j.card.id));
    const need = (j.mr.lines.find((l: { itemId: string }) => l.itemId === t.paper) as { quantity: number }).quantity;
    const rs = await Promise.allSettled([issueOf(j.mr.id, t.paper, need), issueOf(j.mr.id, t.paper, need)]);
    expect(settled(rs)).toEqual({ ok: 1, refused: 1 });
    const inWip = (await owner.query(`select coalesce(sum(b.quantity), 0)::float as q from stock_balances b join storage_locations l on l.id = b.storage_location_id where l.kind = 'wip' and b.item_id = $1 and b.special_ref = $2`, [t.paper, j.card.id])).rows[0].q;
    expect(inWip).toBe(need);
    await ledgerClean();
  });

  test('hard case, job work: two Send to job worker at once make one draft; its Submit twice at once sends once; two inwards of all that is out take one; two QCs of one inward record one', async () => {
    const j = await runningJob(100);
    const [sheeting, printingOp, packing] = j.ops;
    await enter(sheeting.id, { good: 100, final: true });
    await enter(printingOp.id, { good: 200, final: true });
    await packedOutside(packing.id);
    const drafts = await Promise.allSettled([inT((ctx) => work().draft(ctx, packing.id, {})), inT((ctx) => work().draft(ctx, packing.id, {}))]);
    expect(settled(drafts)).toEqual({ ok: 1, refused: 1 });
    const d = (drafts.find((r) => r.status === 'fulfilled') as PromiseFulfilledResult<Awaited<ReturnType<JobWorkService['draft']>>>).value;
    const sends = await Promise.allSettled([inT((ctx) => work().submit(ctx, d.id)), inT((ctx) => work().submit(ctx, d.id))]);
    expect(settled(sends)).toEqual({ ok: 1, refused: 1 });
    const out = d.pieces as number;
    const backs = await Promise.allSettled([inT((ctx) => work().inward(ctx, d.id, { received: out })), inT((ctx) => work().inward(ctx, d.id, { received: out }))]);
    expect(settled(backs)).toEqual({ ok: 1, refused: 1 });
    const qcs = await Promise.allSettled([inT((ctx) => work().qc(ctx, d.id, 1, { accepted: out })), inT((ctx) => work().qc(ctx, d.id, 1, { accepted: out }))]);
    expect(settled(qcs)).toEqual({ ok: 1, refused: 1 });
    expect((await inT((ctx) => opcs().get(ctx, packing.id))).totals.good).toBe(out);
    await ledgerClean();
  });

  test('hard case, job work: a sent challan cancelled brings its goods back to the job\'s work in process; nothing left at the job worker', async () => {
    const j = await runningJob(100);
    const [sheeting, printingOp, packing] = j.ops;
    await enter(sheeting.id, { good: 100, final: true });
    await enter(printingOp.id, { good: 200, final: true });
    await packedOutside(packing.id);
    const wipBefore = await atPlace(j.card.id, 'wip');
    const d = await inT((ctx) => work().draft(ctx, packing.id, {}));
    await inT((ctx) => work().submit(ctx, d.id));
    expect(await atPlace(j.card.id, 'vendor')).toBeGreaterThan(0);
    const cancelled = await inT((ctx) => work().cancel(ctx, d.id, 'lorry did not leave, sent by mistake'));
    expect(cancelled.status).toBe('cancelled');
    expect([await atPlace(j.card.id, 'vendor'), await atPlace(j.card.id, 'wip')]).toEqual([0, wipBefore]);
    // The step may send them again
    expect((await inT((ctx) => work().form(ctx, packing.id))).may).toBe(d.pieces);
    await ledgerClean();
  });
  test('scrap: a job\'s waste, by its paper\'s weight, goes into the scrap yard with its receipt at the scrap\'s rate, off the finished goods\' value; weighed, the weight typed; cancelled, it comes out', async () => {
    const it = await inT((ctx) => scrap().item(ctx));
    expect([it.name, it.uom]).toEqual(['Paper scrap', 'Kg']);
    await owner.query(`update items set rate = 20, rate_uom = 'Kg' where id = $1`, [it.id]);
    const tear = await reason('TEAR', 'Paper tear');
    const j = await runningJob(100);
    const [sheeting, printingOp, packing] = j.ops;
    await enter(sheeting.id, { good: 90, waste: [{ phase: 'running', reasonId: tear.id, quantity: 10 }], overWasteReasonId: tear.id });
    await enter(printingOp.id, { good: 180 });
    await enter(packing.id, { good: 300 });
    const form = await inT((ctx) => receipts().finishForm(ctx, j.card.id));
    // 10 paper sheets of 20 x 30 in at 300 GSM
    expect([form.scrapWeighable, form.scrapKg]).toEqual([true, expect.closeTo(10 * 0.508 * 0.762 * 0.3, 2)]);
    const row = form.rows[0];
    const first = await inT((ctx) => receipts().finish(ctx, j.card.id, { lines: [{ sobId: row.sobId, orderId: row.orderId, quantity: 100 }] }));
    expect([first.cost.scrapKg, first.cost.scrap]).toEqual([form.scrapKg, Math.round(form.scrapKg * 20 * 10000) / 10000]);
    // Its value off the goods in the share received (100 of the 10,000 the job makes)
    expect(first.cost.scrapCredit).toBeCloseTo(first.cost.scrap * (100 / form.toMake), 3);
    expect(first.cost.total).toBeCloseTo(first.cost.material + first.cost.operating - first.cost.scrapCredit, 3);
    expect(await yardKg()).toBeCloseTo(form.scrapKg, 3);
    // Nothing more wasted: the next receipt posts none; one weighed takes the weight typed
    expect((await inT((ctx) => receipts().finishForm(ctx, j.card.id))).scrapKg).toBe(0);
    const second = await inT((ctx) => receipts().finish(ctx, j.card.id, { lines: [{ sobId: row.sobId, orderId: row.orderId, quantity: 100 }], scrapKg: 0.5 }));
    expect(second.cost.scrapKg).toBe(0.5);
    expect(await yardKg()).toBeCloseTo(form.scrapKg + 0.5, 3);
    await inT((ctx) => receipts().cancel(ctx, second.id, 'weighed the wrong bin'));
    expect(await yardKg()).toBeCloseTo(form.scrapKg, 3);
    // The cost sheet takes the scrap off
    const sheet = await inT((ctx) => costs().sheet(ctx, j.card.id));
    expect([sheet.actual.scrapPosted, sheet.actual.scrap]).toEqual([expect.closeTo(first.cost.scrap, 2), expect.closeTo(first.cost.scrapCredit, 2)]);
    expect(sheet.actual.total).toBeCloseTo(sheet.actual.material + sheet.actual.operating - sheet.actual.scrap, 2);
  });

  test('scrap: a Scrap Sale sells the yard\'s scrap to a buyer by weight at a price, never more than is there; cancelled, it is back', async () => {
    const it = await inT((ctx) => scrap().item(ctx));
    const yard = await inT(async (ctx) => (await app.get(OrgService).manufacturingPlaces(ctx, t.ahd)).scrap);
    await inT((ctx) => app.get(StockLedgerService).post(ctx, { lines: [{ movementType: 'scrap_receipt', itemId: it.id, storageLocationId: yard.id, quantity: 50, rate: 18 }] }, { fromDocument: true }));
    expect(await refusal(inT((ctx) => scrap().sell(ctx, { plantId: t.ahd, buyer: 'Shree Kabadi', lines: [{ itemId: it.id, quantity: 51, rate: 22 }] })))).toMatch(/only 50 of Paper scrap is in the scrap yard/);
    expect(await refusal(inT((ctx) => scrap().sell(ctx, { plantId: t.ahd, buyer: ' ', lines: [{ itemId: it.id, quantity: 10, rate: 22 }] })))).toBe('Who buys it? (the buyer)');
    // A blank price is asked, not taken as ₹0; a quantity that is not a number is refused, not dropped
    expect(await refusal(inT((ctx) => scrap().sell(ctx, { plantId: t.ahd, buyer: 'Shree Kabadi', lines: [{ itemId: it.id, quantity: 10, rate: '' }] } as never)))).toBe('Line 1: the price is 0 or more');
    expect(await refusal(inT((ctx) => scrap().sell(ctx, { plantId: t.ahd, buyer: 'Shree Kabadi', lines: [{ itemId: it.id, quantity: 'ten', rate: 22 }] } as never)))).toBe('Line 1: the quantity is a number more than 0');
    const sale = await inT((ctx) => scrap().sell(ctx, { plantId: t.ahd, buyer: 'Shree Kabadi', vehicleNo: 'gj01xy9', lines: [{ itemId: it.id, quantity: 40, rate: 22 }] }));
    expect([sale.number, sale.status, sale.amount, sale.bookValue, sale.vehicleNo]).toEqual([expect.stringMatching(/^SCS-\d{4}-\d{4}$/), 'posted', 880, 720, 'GJ01XY9']);
    expect(await yardKg()).toBe(10);
    const yardNow = await inT((ctx) => scrap().yard(ctx, [t.ahd]));
    expect([yardNow.lots.map((l) => l.quantity), yardNow.sales.map((s) => s.number)]).toEqual([[10], [sale.number]]);
    await inT((ctx) => scrap().cancel(ctx, sale.id, 'the buyer did not come'));
    expect(await yardKg()).toBe(50);
  });

  test('Production Planning carries the Job Card page (owner 2026-11-23): its paper and size, its products and artworks; one Save keeps its extra sheets, cut, job size and notes without making the routing\'s plan its own; fixed while its MR is open, the notes still change', async () => {
    const planning = app.get(ProductionPlanService);
    await allProcessInks();
    const { card } = await cardFor(await order());
    const view = await inT((ctx) => planning.view(ctx, card.id));
    expect(view.job).toMatchObject({ paperItemId: card.paperItemId, paperCut: card.paperCut, sheets: card.sheetQuantity, sheetNumber: expect.any(String), fixedBy: null });
    expect(view.job.products[0]).toMatchObject({ artworkNumber: expect.any(String), ups: expect.any(Number), pieces: expect.any(Number) });
    expect(view.own).toBe(false);

    // The job's figures alone: saved on the card, its steps still its routing's
    const saved = await inT((ctx) => planning.save(ctx, card.id, { job: { wastage: 50, paperCut: 2, jobSize: '11.5x36', notes: 'Guillotine first' } }));
    expect([saved.job.wastage, saved.job.paperCut, saved.job.jobSize, saved.job.notes, saved.own]).toEqual([50, 2, '11.5x36', 'Guillotine first', false]);
    expect(saved.job.paperSheets).toBe(Math.ceil((card.sheetQuantity + 50) / 2));

    // Its MR made: paper, cut, extra sheets fixed (said), the notes still change
    await raiseMr(card.id);
    const fixed = await inT((ctx) => planning.view(ctx, card.id));
    if (fixed.job.fixedBy) {
      expect(fixed.job.fixedBy).toMatch(/is open: only the notes change$/);
      expect(await refusal(inT((ctx) => planning.save(ctx, card.id, { job: { wastage: 60 } })))).toMatch(/can't change while .* open: only its notes$/);
    }
    await inT((ctx) => planning.save(ctx, card.id, { job: { notes: 'Guillotine first, then print' } }));
    expect((await inT((ctx) => planning.view(ctx, card.id))).job.notes).toBe('Guillotine first, then print');
  });

  test('Production Planning: a new Paper Cut that brings in Cutting saves with the steps the page showed; a shown step left out is still refused (owner 2026-12-02, JOB-021126)', async () => {
    const planning = app.get(ProductionPlanService);
    const o = await order();
    const sheet = await plan([{ artworkId: o.aw, ups: 4, productionQty: o.order.quantity }], { paperCut: 1 });
    await setStatus(o.aw, 'approved');
    await inT((ctx) => sheets().complete(ctx, sheet.id, NO_PDF));
    const card = await inT((ctx) => cards().generate(ctx, { jobSheetId: sheet.id }));
    // A paper sheet that gives one printing sheet: nothing to cut, Cutting is not on the page
    const shown = await inT((ctx) => planning.view(ctx, card.id));
    expect(shown.steps.map((s) => s.operation)).not.toContain('sheeting');
    // Paper Cut 2 and Save with the page's steps: saved, Cutting now first (it was refused as "removed")
    const saved = await inT((ctx) => planning.save(ctx, card.id, { job: { paperCut: 2 }, steps: shown.steps.map((s) => ({ id: s.id })) }));
    expect([saved.job.paperCut, saved.steps[0].operation]).toEqual([2, 'sheeting']);
    // A step the page showed and the planner left out is still refused
    expect(await refusal(inT((ctx) => planning.save(ctx, card.id, { steps: saved.steps.filter((s) => s.operation !== 'printing').map((s) => ({ id: s.id })) }))))
      .toMatch(/^Printing can't be removed: the routing requires it or the SOB asks it/);
  });

  test('Production Planning offers every process (owner 2026-12-02): Cutting at Paper Cut 1 is switched on and cuts one to one; a process already running is not added twice', async () => {
    const planning = app.get(ProductionPlanService);
    const o = await order();
    const sheet = await plan([{ artworkId: o.aw, ups: 4, productionQty: o.order.quantity }], { paperCut: 1 });
    await setStatus(o.aw, 'approved');
    await inT((ctx) => sheets().complete(ctx, sheet.id, NO_PDF));
    const card = await inT((ctx) => cards().generate(ctx, { jobSheetId: sheet.id }));
    const shown = await inT((ctx) => planning.view(ctx, card.id));
    expect(shown.addable.sheet.map((a) => a.code)).toEqual(expect.arrayContaining(['sheeting', 'printing', 'die_cut', 'guillotine']));
    expect(shown.addable.pieces.map((a) => a.code)).toEqual(expect.arrayContaining(['pasting', 'packing']));
    expect(shown.steps.map((s) => s.operation)).not.toContain('sheeting');
    // Cutting added first: the routing's step kept behind is switched on (not a second one), one paper sheet to one
    const steps = [{ operation: 'sheeting' }, ...shown.steps.map((s) => ({ id: s.id }))];
    const saved = await inT((ctx) => planning.save(ctx, card.id, { steps }));
    expect([saved.steps[0].operation, saved.steps[0].added, saved.steps.filter((s) => s.operation === 'sheeting').length, saved.job.paperCut]).toEqual(['sheeting', true, 1, 1]);
    expect(saved.steps[0].runs[0].plannedOut).toBe(saved.steps[0].runs[0].plannedIn);
    // Packing runs already: adding it again is refused in words
    const packing = saved.steps.find((s) => s.operation === 'packing') as (typeof saved.steps)[number];
    expect(await refusal(inT((ctx) => planning.save(ctx, card.id, { steps: [...saved.steps.map((s) => ({ id: s.id })), { operation: 'packing', sobId: packing.sobId }] }))))
      .toMatch(/Packing is already in the plan: move it instead of adding it again$/);
    // Taken out again, Cutting is gone from the plan (the planner's own may be removed)
    const without = await inT((ctx) => planning.save(ctx, card.id, { steps: saved.steps.filter((s) => s.operation !== 'sheeting').map((s) => ({ id: s.id })) }));
    expect(without.steps.map((s) => s.operation)).not.toContain('sheeting');
  });

  test('Production Planning says when the steps give fewer pieces than the order, and about how many extra sheets would give them all (owner 2026-11-26: the Work Order said it only once the MR had fixed the paper)', async () => {
    const planning = app.get(ProductionPlanService);
    await owner.query(`update machines set make_ready_waste_sheets = 60, running_waste_pct = 2 where id = $1`, [t.machine]);
    const { card } = await cardFor(await order());
    const shortOf = async () => (await inT((ctx) => planning.view(ctx, card.id))).warnings.find((w) => /the steps give/.test(w)) ?? null;
    const short = await shortOf();
    expect(short).toMatch(/^SOB-\d+: the steps give [\d,]+ of [\d,]+ pieces with [\d,]+ extra sheets\. About [\d,]+ extra sheets would give them all$/);
    const enough = Number((short as string).match(/About ([\d,]+) extra/)?.[1].replace(/,/g, ''));
    expect(enough).toBeGreaterThan(60);
    // Worked backwards from the packing target (owner 2026-12-13, the workflow PDF): each step's input is the next one's
    // plus its loss; the Extra Sheet it gives is the same the forward search found; the step short of it is marked
    const back = (await inT((ctx) => planning.view(ctx, card.id))).backward as NonNullable<Awaited<ReturnType<ProductionPlanService['view']>>['backward']>;
    expect([back.extraSheets, back.enough, back.target]).toEqual([enough, false, card.rows.reduce((n: number, r: { productionQty: number }) => n + r.productionQty, 0)]);
    for (let i = 0; i < back.rows.length - 1; i += 1) if (back.rows[i].unitOut === back.rows[i + 1].unitIn) expect(back.rows[i].needOut).toBe(back.rows[i + 1].needIn);
    expect(back.rows.at(-1)?.needOut).toBe(back.target);
    expect(back.rows.some((r) => r.short)).toBe(true);
    // One sheet fewer still falls short; the figure said gives them all
    await inT((ctx) => planning.save(ctx, card.id, { job: { wastage: enough - 1 } }));
    expect(await shortOf()).toMatch(new RegExp(`with ${(enough - 1).toLocaleString('en-IN')} extra sheets`));
    await inT((ctx) => planning.save(ctx, card.id, { job: { wastage: enough } }));
    expect(await shortOf()).toBeNull();
    const after = (await inT((ctx) => planning.view(ctx, card.id))).backward;
    expect([after?.enough, after?.rows.some((r) => r.short)]).toEqual([true, false]);
    // The Work Order's check points to Production Planning (the Job Card page is in it)
    await inT((ctx) => planning.save(ctx, card.id, { job: { wastage: 0 } }));
    expect((await inT((ctx) => jobs().check(ctx, card.id))).warnings.join(' ')).toMatch(/Add Extra Sheet on Production Planning, or go on knowing it will fall short/);
  });

  test('Production Planning (owner 2026-11-19): the job\'s steps with what each needs, its machines and operators; reordered within the floor\'s order, a process added and removed, a required one kept; the operator runs the machine; frozen at submit, then locked', async () => {
    const planning = app.get(ProductionPlanService);
    const { card } = await openJob();
    const actor = await who('admin');
    const { uv, cutterId, ramesh, suresh } = await inT(async (ctx) => {
      const uvMachine = await app.get(MachinesService).create(ctx, { name: 'UV Coater', machineType: 'Coating', operationKinds: ['spot_uv'] } as never);
      const [{ id }] = (await owner.query(`select id from machines where name = 'Cutter'`)).rows;
      const people = app.get(FloorPeopleService);
      return {
        uv: uvMachine, cutterId: id as string,
        ramesh: await people.create(ctx, actor, { name: 'Ramesh', workCentreIds: [id] }),
        suresh: await people.create(ctx, actor, { name: 'Suresh', workCentreIds: [uvMachine.id] }),
      };
    });

    // Before any change: its routing, copied (not saved); each step's machine, needs and the job's material for it
    const first = await inT((ctx) => planning.view(ctx, card.id));
    expect([first.own, first.editable, first.steps.map((s) => [s.id, s.operation, s.machine?.name ?? null])]).toEqual([false, true, [['new:1', 'sheeting', 'Cutter'], ['new:2', 'printing', expect.any(String)], ['new:3', 'packing', 'Packing bench']]]);
    const [sheeting, printing, packing] = first.steps;
    expect(sheeting.needs.materials).toEqual([expect.objectContaining({ type: 'paper', fromBefore: false, lines: [expect.objectContaining({ from: 'calculated' })] })]);
    expect(printing.needs.materials.map((m) => [m.type, m.fromBefore, m.lines.length > 0])).toEqual([['paper', true, false], ['ink', false, true]]);
    expect(printing.needs.tools).toEqual([expect.objectContaining({ need: 'printing_plate', kind: 'printing_plate', label: 'Printing plate', state: 'ready' })]);
    expect(sheeting.operatorOptions).toEqual([expect.objectContaining({ name: 'Ramesh', role: 'Operator' })]);
    expect(first.addable.sheet.map((a) => a.code)).toContain('spot_uv');

    const save = (steps: object[]) => inT((ctx) => planning.save(ctx, card.id, { steps: steps as never }), 'planner');
    // Out of the floor's order, a required step dropped, an operator who doesn't run the machine: refused in words
    expect(await refusal(save([{ id: printing.id }, { id: sheeting.id }, { id: packing.id }]))).toBe('Sheeting can\'t come after Printing: sheeting first, then the sheet\'s operations, the one that makes pieces, the pieces\' operations, packing last');
    expect(await refusal(save([{ id: sheeting.id }, { id: printing.id }]))).toBe('Packing can\'t be removed: the routing requires it or the SOB asks it (change the SOB to drop it)');
    expect(await refusal(save([{ id: sheeting.id, operatorId: suresh.id }, { id: printing.id }, { id: packing.id }]))).toBe('Sheeting: Suresh doesn\'t run Cutter (the machines they run, on Employees)');
    expect(await refusal(save([{ id: sheeting.id, machineId: uv.id }, { id: printing.id }, { id: packing.id }]))).toBe('Step 1: UV Coater does not do Sheeting (its Processes It Does, on the Machine master)');

    // Spot UV added after printing on its machine with its operator; Ramesh on the cutter
    const saved = await save([{ id: sheeting.id, operatorId: ramesh.id }, { id: printing.id }, { operation: 'spot_uv', machineId: uv.id, operatorId: suresh.id }, { id: packing.id }]);
    expect([saved.own, saved.steps.map((s) => [s.operation, s.machine?.name ?? null, s.operator?.name ?? null, s.added])]).toEqual([true, [
      ['sheeting', 'Cutter', 'Ramesh', false], ['printing', expect.any(String), null, false], ['spot_uv', 'UV Coater', 'Suresh', true], ['packing', 'Packing bench', null, false],
    ]]);
    expect((await owner.query(`select seq, operation, added from job_card_plan_steps where card_id = $1 order by seq`, [card.id])).rows.map((r) => r.operation)).toEqual(['sheeting', 'printing', 'spot_uv', 'packing']);
    const history = (await owner.query(`select changes from change_log where doc_id = $1 and changes::text like '%Production plan%'`, [card.id])).rows;
    expect(history.at(-1).changes[0]).toMatchObject({ field: 'Production plan', from: 'as its routing', to: 'Sheeting → Printing → Spot UV → Packing' });

    // The planner's own step may go again; then back, and submitted: the Operation Cards keep the order, operator and machine
    const ids = saved.steps.map((s) => s.id);
    const without = await save([{ id: ids[0] }, { id: ids[1] }, { id: ids[3] }]);
    expect(without.steps.map((s) => s.operation)).toEqual(['sheeting', 'printing', 'packing']);
    await save([{ id: ids[0] }, { id: ids[1] }, { operation: 'spot_uv', machineId: uv.id, operatorId: suresh.id }, { id: ids[3] }]);
    await inT((ctx) => jobs().submit(ctx, card.id, { reason: 'planned as the floor works today' }), 'planner');
    const opcs = (await owner.query(`select o.seq, o.operation, o.machine_id, o.planned_operator_id from operation_cards o where o.card_id = $1 order by o.seq`, [card.id])).rows;
    expect(opcs.map((o) => [o.operation, o.machine_id === uv.id, o.planned_operator_id])).toEqual([['sheeting', false, ramesh.id], ['printing', false, null], ['spot_uv', true, suresh.id], ['packing', false, null]]);
    expect(opcs[0].machine_id).toBe(cutterId);
    // Locked once it went to production
    expect(await refusal(save([{ id: ids[0] }, { id: ids[1] }, { id: ids[3] }]))).toBe(`${card.number} is not started: its plan is locked once it goes to production (its Operation Cards keep it)`);
    expect((await inT((ctx) => planning.view(ctx, card.id))).editable).toBe(false);
  });

  test('Spot UV\'s film (owner 2026-11-26): a kept tool, no pre-press step makes it; Planning asks it from the Tool master, the Work Order check and the step wait until one is chosen', async () => {
    const planning = app.get(ProductionPlanService);
    const types = app.get(OperationTypesService);
    await inT((ctx) => types.setNeeds(ctx, 'spot_uv', { materials: [], tools: ['spot_uv_film'] }));
    try {
      const { card } = await openJob();
      const uv = await inT((ctx) => app.get(MachinesService).create(ctx, { name: 'UV Screen', machineType: 'Screen', operationKinds: ['spot_uv'] } as never));
      const first = await inT((ctx) => planning.view(ctx, card.id));
      const save = (toolIds?: string[]) => inT(async (ctx) => {
        const now = await planning.view(ctx, card.id);
        const steps = now.steps.filter((s) => s.operation !== 'spot_uv').map((s) => ({ id: s.id }));
        const at = now.steps.find((s) => s.operation === 'spot_uv');
        steps.splice(2, 0, at ? { id: at.id, ...(toolIds ? { toolIds } : {}) } as never : { operation: 'spot_uv', machineId: uv.id, ...(toolIds ? { toolIds } : {}) } as never);
        return planning.save(ctx, card.id, { steps: steps as never });
      }, 'planner');
      expect(first.steps.map((s) => s.operation)).not.toContain('spot_uv');
      const none = await save();
      const step = () => none.steps.find((s) => s.operation === 'spot_uv');
      expect(step()?.needs.tools).toEqual([expect.objectContaining({ need: 'spot_uv_film', kind: 'spot_uv_film', label: 'Spot UV film', kept: true, state: 'none_in_master', options: [] })]);
      expect(none.warnings).toContain('Spot UV needs a spot uv film: add this product\'s in the Tool master (Spot UV Film), then choose it here');
      const toolItem = async () => (await inT((ctx) => jobs().check(ctx, card.id))).items.find((i: { label: string }) => i.label === 'Spot UV film');
      expect(await toolItem()).toMatchObject({ state: 'warn', detail: 'Not chosen: choose it on Production Planning (from the Tool master). Needed after printing' });

      // None in the Tool master at all (owner 2026-12-04, the stress run): the floor says that, not "not chosen"
      const noneYet = (await inT((ctx) => app.get(OperationReadinessService).of(ctx, card.id, [{ key: 'uv', seq: 3, operation: 'spot_uv', toolSteps: ['spot_uv_film'], toolIds: [] }]))).get('uv')?.waiting ?? [];
      if (!(await owner.query(`select 1 from tools where tenant_id = $1 and kind = 'spot_uv_film' and status = 1`, [t.tenantId])).rowCount) expect(noneYet).toContain('Spot UV film: none in the Tool master (add one under Master › Tools, then choose it on Production Planning)');
      // Kept in the Tool master for the product: offered, then chosen; ready
      const film = await inT((ctx) => app.get(ToolsService).create(ctx, { kind: 'spot_uv_film', code: 'SUV-1', name: 'Spot UV positive', productId: t.product }));
      const offered = await inT((ctx) => planning.view(ctx, card.id));
      expect(offered.steps.find((s) => s.operation === 'spot_uv')?.needs.tools[0]).toMatchObject({ state: 'not_chosen', options: [expect.objectContaining({ code: 'SUV-1' })] });
      expect(offered.warnings).toContain('Spot UV needs a spot uv film: choose it on this step');
      const chosen = await save([film.id]);
      expect(chosen.steps.find((s) => s.operation === 'spot_uv')?.needs.tools[0]).toMatchObject({ state: 'ready', chosen: [film.id] });
      expect(chosen.warnings.filter((w: string) => w.startsWith('Spot UV needs'))).toEqual([]);
      expect(await toolItem()).toMatchObject({ state: 'ok', detail: 'Ready' });
      // On the floor: the step waits for its film until one is chosen
      const waits = async (toolIds: string[]) => (await inT((ctx) => app.get(OperationReadinessService).of(ctx, card.id, [{ key: 'uv', seq: 3, operation: 'spot_uv', toolSteps: ['spot_uv_film'], toolIds }]))).get('uv')?.waiting ?? [];
      expect(await waits([])).toContain('Spot UV film: not chosen (Production Planning, or its Operation Card once in production)');
      expect(await waits([film.id])).not.toContain('Spot UV film: not chosen (Production Planning, or its Operation Card once in production)');
      // Only a tool the step needs is taken
      const die = await inT((ctx) => app.get(ToolsService).create(ctx, { kind: 'offset_die', code: 'DIE-SUV', name: 'x', productId: t.product }));
      expect(await refusal(save([die.id]))).toBe(`Step 3: Spot UV needs no offset die (DIE-SUV)`);
    } finally {
      await inT((ctx) => types.setNeeds(ctx, 'spot_uv', { materials: [], tools: [] }));
    }
  });

  // ── Lifecycle actions no other test took (2026-12-23): IPQC reopen, WTR cancel, SCO close/reopen/back to Open/cancel, LCL cancel ──
  test('a WIP Transfer cancelled in transit leaves its pieces with the step that sent them; an IPQC Request whose check is cancelled waits for QC again', async () => {
    await inT((ctx) => app.get(SettingsService).set(ctx, QC_COUNTS_ONLY, true));
    await inT((ctx) => app.get(SettingsService).set(ctx, PROCESS_FLOW, true));
    await inT((ctx) => app.get(OperationTypesService).setNeeds(ctx, 'printing', { inProcessCheck: true }));
    const pqc = () => app.get(ProcessQualityService);
    const wtr = () => app.get(WipTransferService);
    const j = await runningJob(100);
    const [sheeting, printing] = j.ops;
    const card = (id: string) => inT((ctx) => opcs().get(ctx, id));
    await enter(sheeting.id, { good: 100, final: true });
    // Sent, then cancelled while in transit: printing never got it, sheeting may send it again
    const t1 = await inT((ctx) => wtr().transfer(ctx, sheeting.id, {}));
    expect(await refusal(inT((ctx) => wtr().cancel(ctx, t1.id, 'no')))).toMatch(/^Say why the transfer is cancelled/);
    expect((await inT((ctx) => wtr().cancel(ctx, t1.id, 'sent to the wrong step'))).status).toBe('cancelled');
    expect((await card(printing.id)).totals.available).toBe(0);
    expect((await inT((ctx) => wtr().form(ctx, sheeting.id))).available).toBe(t1.quantity);
    expect(await refusal(inT((ctx) => wtr().receive(ctx, t1.id)))).toMatch(/is Cancelled: only one in transit is received$/);
    await inT(async (ctx) => wtr().receive(ctx, (await wtr().transfer(ctx, sheeting.id, {})).id));
    // Printing's entry raises its request; QC decides it (inspected); the check cancelled: the request is pending again
    await enter(printing.id, { good: 60 });
    const req = (await inT((ctx) => pqc().form(ctx, printing.id))).requests[0];
    const check = await inT((ctx) => pqc().decide(ctx, printing.id, { accepted: 60 }));
    const requests = () => inT((ctx) => app.get(QcRequestService).get(ctx, req.id));
    expect((await requests()).status).toBe('inspected');
    await inT((ctx) => pqc().cancel(ctx, check.id, 'read the wrong pile'));
    expect((await requests()).status).toBe('pending');
    expect((await inT((ctx) => pqc().form(ctx, printing.id))).requests.map((r) => [r.id, r.quantity])).toEqual([[req.id, 60]]);
    expect((await card(printing.id)).check.toInspect).toBe(60);
    await inT((ctx) => app.get(OperationTypesService).setNeeds(ctx, 'printing', { inProcessCheck: false }));
  });

  test('a Subcontracting Order closed and re-opened; back to Open when its only Send to Subcontractor is cancelled; then cancelled itself, and the step may be ordered again', async () => {
    const sc = () => app.get(SubcontractingService);
    const j = await runningJob(100);
    const [sheeting, printingOp, packing] = j.ops;
    await enter(sheeting.id, { good: 100, final: true });
    await enter(printingOp.id, { good: 200, final: true });
    await packedOutside(packing.id);
    const o = await inT((ctx) => sc().create(ctx, packing.id));
    await inT((ctx) => sc().submit(ctx, o.id));
    // Closed by hand with nothing out, then re-opened: Open again
    expect((await inT((ctx) => sc().close(ctx, o.id, 'job worker on leave'))).statusLabel).toBe('Closed');
    expect(await refusal(inT((ctx) => sc().transfer(ctx, o.id)))).toBe(`Subcontracting Order ${o.number} is cancelled or closed`);
    expect((await inT((ctx) => sc().reopen(ctx, o.id))).statusLabel).toBe('Open');
    expect(await refusal(inT((ctx) => sc().reopen(ctx, o.id)))).toBe(`${o.number} is Open: only a closed order is re-opened`);
    // Sent, then its challan cancelled: nothing went, the order follows back to Open
    const ch = await inT((ctx) => sc().transfer(ctx, o.id));
    await inT((ctx) => work().submit(ctx, ch.id));
    expect((await inT((ctx) => sc().get(ctx, o.id))).statusLabel).toMatch(/Material Transferred$/);
    expect(await refusal(inT((ctx) => sc().cancel(ctx, o.id, 'ordered twice')))).toMatch(/cancel its Send to Subcontractor and Receipts first$/);
    await inT((ctx) => work().cancel(ctx, ch.id, 'wrong vehicle'));
    expect((await inT((ctx) => sc().get(ctx, o.id))).statusLabel).toBe('Open');
    expect(await atPlace(j.card.id, 'vendor')).toBe(0);
    // Cancelled with its reason; the step's pieces may be ordered again
    const gone = await inT((ctx) => sc().cancel(ctx, o.id, 'ordered with the wrong job worker'));
    expect([gone.status, gone.statusLabel]).toEqual(['cancelled', 'Cancelled']);
    expect(await refusal(inT((ctx) => sc().close(ctx, o.id, 'job worker stopped')))).toMatch(/only a submitted order is closed$/);
    expect((await inT((ctx) => sc().create(ctx, packing.id))).qty).toBe(o.qty);
  });

  test('a Loss Claim cancelled with a reason: the receipt\'s Short may be claimed again, and the receipt cancelled once no live claim is on it', async () => {
    const sc = () => app.get(SubcontractingService);
    const claims = () => app.get(LossClaimService);
    const j = await runningJob(100);
    const [sheeting, printingOp, packing] = j.ops;
    await enter(sheeting.id, { good: 100, final: true });
    await enter(printingOp.id, { good: 200, final: true });
    await packedOutside(packing.id);
    const o = await inT((ctx) => sc().create(ctx, packing.id));
    await inT((ctx) => sc().submit(ctx, o.id));
    const ch = await inT((ctx) => sc().transfer(ctx, o.id));
    await inT((ctx) => work().submit(ctx, ch.id));
    const sent = ch.pieces as number;
    const r = await inT((ctx) => sc().newReceipt(ctx, o.id));
    await inT((ctx) => sc().updateReceipt(ctx, r.id, { items: [{ challanId: ch.id, receivedQty: sent - 20, shortQty: 20 }] }));
    await inT((ctx) => sc().submitReceipt(ctx, r.id));
    const claim = await inT((ctx) => claims().create(ctx, r.id, ch.id));
    await inT((ctx) => claims().submit(ctx, claim.id));
    expect(await refusal(inT((ctx) => claims().cancel(ctx, claim.id, 'no')))).toMatch(/^Say why it is cancelled/);
    const gone = await inT((ctx) => claims().cancel(ctx, claim.id, 'the job worker found the 20'));
    expect([gone.status, gone.cancelReason]).toEqual(['cancelled', 'the job worker found the 20']);
    expect(await refusal(inT((ctx) => claims().cancel(ctx, claim.id, 'cancelled twice')))).toBe(`${claim.number} is already cancelled`);
    expect((await inT((ctx) => jobs().closeCheck(ctx, j.card.id))).blocks).not.toContain(`Loss Claim ${claim.number} is not settled: settle or cancel it first`);
    // The Short is free to claim again; with no live claim on it the receipt may be cancelled
    const again = await inT((ctx) => claims().create(ctx, r.id, ch.id));
    expect([again.status, again.quantity]).toEqual(['draft', 20]);
    await inT((ctx) => claims().cancel(ctx, again.id, 'counted wrong at the gate'));
    expect((await inT((ctx) => sc().cancelReceipt(ctx, r.id, 'counted wrong at the gate'))).statusLabel).toBe('Cancelled');
  });
});

describe('coating and lamination worked out like the ink, from the PDF\'s masters (owner 2026-12-10, 2026-12-12)', () => {
  test('a job coated both sides and laminated on the front: varnish and film from Master › Coating & Lamination, on the material list, the demand and the MR; typed as well refused; more sheets ask no dead-load or setup Kg', async () => {
    const made = await inT(async (ctx) => {
      const items = app.get(ItemsService);
      const options = app.get(ProcessOptionsService);
      const standards = app.get(FinishStandardsService);
      const varnish = (await items.create(ctx, { itemType: 'other', name: 'UV gloss varnish', stockUom: 'Kg' })).id;
      const film = (await items.create(ctx, { itemType: 'films', name: 'Thermal gloss BOPP 18 micron', stockUom: 'Kg' })).id;
      const coating = (await options.create(ctx, { kind: 'coating', name: 'UV Gloss calc' })).id;
      const lamination = (await options.create(ctx, { kind: 'lamination', name: 'Gloss Thermal calc' })).id;
      await standards.create(ctx, 'coating', { name: 'Full Gloss UV calc', optionIds: [coating], itemId: varnish, coatedGsm: 4.5, uncoatedGsm: 7.5, wastagePct: 5, deadLoadKg: 3 });
      await standards.create(ctx, 'film', { name: '18 Mic Thermal Gloss calc', optionIds: [lamination], filmItemId: film, microns: 18, density: 0.96, spoilagePct: 3, setupKg: 1.5 });
      return { varnish, film, coating, lamination };
    });
    const cmyk = { c: true, m: true, y: true, k: true };
    const { card } = await cardFor(await order({}, { processSide: 'both', front: { colors: cmyk, coatingIds: [made.coating], laminationIds: [made.lamination] }, back: { colors: cmyk, coatingIds: [made.coating] } }));
    // 2,600 printing sheets (2,500 + 100), Art Card 20 × 30 in (coated) cut in 2: 0.193548 m² a sheet.
    // Varnish, both sides: 2 × 2,600 × 0.193548 × 4.5 g = 4,529.0232 g, + 5% = 4,755.47 g → 4.756 Kg, + 3 Kg dead-load once
    // Film: 2,600 × 0.193548 × 18 µm × 0.96 = 8,695.72 g, + 3% = 8,956.60 g → 8.957 Kg, + 1.5 Kg setup
    const list = await inT((ctx) => cards().materialList(ctx, card.id));
    const calc = (itemId: string) => list.lines.find((l) => l.itemId === itemId);
    expect(calc(made.varnish)).toMatchObject({ from: 'calculated', quantity: 7.756, uom: 'Kg', operation: 'coating' });
    expect(calc(made.varnish)?.remark).toContain('2,600 sheets × 0.1935 m² × 4.5 g/m² (coated board) ÷ 1000 + 5% wastage');
    expect(calc(made.varnish)?.remark).toContain('+ 3 Kg dead-load (pan or duct), once for the job');
    expect(calc(made.film)).toMatchObject({ from: 'calculated', quantity: 10.457, uom: 'Kg', operation: 'lamination' });
    expect(calc(made.film)?.remark).toContain('2,600 sheets × 0.1935 m² × 18 µm × 0.96 g/cm³ ÷ 1000 + 3% spoilage = 8.957 Kg');

    const { mr } = await raiseMr(card.id);
    expect(mr.lines.filter((l) => [made.varnish, made.film].includes(l.itemId)).map((l) => [l.itemId, l.quantity, l.uom])).toEqual([[made.varnish, 7.756, 'Kg'], [made.film, 10.457, 'Kg']]);

    // Every calculation shown with its working (owner 2026-12-14): the Production Plan's Calculation, the Job Sheet's panel
    const working = (await http().get(`/compat/admin/job-card-generate/${legacyId(card.id)}/working`).set(as('planner')).expect(200)).body.data;
    expect([working.paper.sheets, working.paper.cut, working.paper.paperSheets, working.paper.sheetSqm]).toEqual([2600, 2, 1300, 0.1935]);
    expect(working.finish.rows.map((r: { side: string; what: string; kg: number }) => [r.side, r.what, r.kg])).toEqual([['front', 'coat', 2.378], ['front', 'film', 8.957], ['back', 'coat', 2.378]]);
    expect(working.finish.lines.map((l: { itemName: string; quantity: number }) => [l.itemName, l.quantity])).toEqual([['UV gloss varnish', 7.756], ['Thermal gloss BOPP 18 micron', 10.457]]);
    expect(working.finish.lines[0].how).toContain('+ 3 Kg dead-load (pan or duct), once for the job');
    expect(working.ink.lines.length).toBeGreaterThan(0);
    const [{ number: sobNo }] = (await owner.query('select d.number from documents d where d.id = $1', [card.process.sobs[0].sobId])).rows;
    const panel = (await http().post('/compat/admin/job-sheet-preparation/finish-calculate').set(as('planner'))
      .send({ sobNos: [sobNo], sheets: 2500, wastage: 100, paperItemId: legacyId(t.paper), paperCut: 2 }).expect(200)).body.data;
    expect(panel.lines.map((l: { quantity: number }) => l.quantity)).toEqual([7.756, 10.457]);
    expect(panel.sheetSqm).toBe(0.1935);
    const demand = await inT((ctx) => app.get(JobDemandService).required(ctx, card.id));
    expect(demand?.lines.filter((l) => [made.varnish, made.film].includes(l.itemId)).map((l) => [l.method, l.source])).toEqual([['coating', 'Coating Calculator'], ['lamination', 'Lamination Calculator']]);

    // Typed as well: refused, as the ink is
    expect(await refusal(inT((ctx) => cards().addMaterial(ctx, card.id, { itemId: made.varnish, quantity: 5 })))).toMatch(/is already calculated for coating/);

    // A reprint of 500 sheets: their varnish and film, no dead-load or setup again
    const reprint = await inT((ctx) => cards().reprintMr(ctx, card.id, 500, 'Spoiled on the coater'));
    // 2 × 500 × 0.193548 × 4.5 × 1.05 = 914.514 g; film 500 × 0.193548 × 17.28 × 1.03 = 1,722.42 g
    expect(reprint.mr.lines.filter((l) => [made.varnish, made.film].includes(l.itemId)).map((l) => [l.itemId, l.quantity])).toEqual([[made.varnish, 0.915], [made.film, 1.723]]);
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
    expect(saved).toMatchObject({ name: '12 Mic Gloss BOPP calc', microns: 12, density: 0.91, spoilagePct: 3, setupKg: 1.5, wetGlueGsm: 13.5, filmItemName: 'Gloss BOPP 12 calc', glueItemName: 'Laminating glue calc', options: [{ name: 'Wet Gloss calc' }] });
    const id = saved._id ?? saved.id;
    // The screens send back what they got: their ids
    const again = (await http().put(`/compat/admin/lamination-film/${id}`).set(admin).send({ filmItemId: saved.filmItemId, optionIds: saved.optionIds, setupKg: 2 }).expect(200)).body.data;
    expect(again).toMatchObject({ setupKg: 2, filmItemName: 'Gloss BOPP 12 calc', options: [{ name: 'Wet Gloss calc' }] });
    expect((await http().put(`/compat/admin/lamination-film/${id}`).set(admin).send({ microns: '' })).body.message).toMatch(/Microns is a number above 0/);
    expect((await http().put(`/compat/admin/lamination-film/${id}`).set(admin).send({ filmItemId: t.paper })).body.message).toMatch(/is paper: a coating or film doesn't use it/);
    expect((await http().post('/compat/admin/coating-standard').set(admin).send({ name: 'No figures calc' })).body.message).toMatch(/g\/m² on coated board is a number above 0/);
    expect((await http().get('/compat/admin/coating-standard').set(admin).expect(200)).body.data.data.map((r: { name: string }) => r.name)).not.toContain('No figures calc');
    await http().put(`/compat/admin/lamination-film/${id}`).set(admin).send({ setupKg: 1.5 }).expect(200);

    const { card } = await cardFor(await order({}, { processSide: 'both', front: { colors: { c: true }, laminationIds: [wet] }, back: { colors: { c: true }, laminationIds: [golden] } }));
    const list = await inT((ctx) => cards().materialList(ctx, card.id));
    // Film: 2,600 × 0.193548 × 12 × 0.91 = 5,495.21 g, + 3% = 5,660.07 g → 5.661 Kg, + 1.5; glue: 2,600 × 0.193548 × 13.5 = 6,793.53 g → 6.794 Kg
    expect(list.lines.find((l) => l.itemId === film)).toMatchObject({ quantity: 7.161, operation: 'lamination' });
    expect(list.lines.find((l) => l.itemId === glue)).toMatchObject({ quantity: 6.794, operation: 'lamination' });
    expect(list.lines.find((l) => l.itemId === glue)?.remark).toContain('2,600 sheets × 0.1935 m² × 13.5 g/m² wet glue ÷ 1000 = 6.794 Kg');
    expect(list.warnings).toContain('Golden calc (back): no row of Master › Coating & Lamination is for it, so nothing is worked out for it');
  });
});
}
