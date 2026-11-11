/**
 * Twenty jobs through the whole order flow, Customer PO to a released, scheduled Job Card (owner 2026-11-09: "put 20
 * entries through the full flow and try every scenario, so we know the green flag is right"). One factory, built once;
 * the jobs share its stock, presses and calendar, as on a real floor. Every step is the real one: the client decides on
 * the ArtWork through its link, a plate is marked made, stock comes in, the MR holds it, Release checks it all, the
 * days are planned against the presses' hours. Nothing is set in the database to get past a step.
 *
 *   J1   one product, start to finish: the happy path
 *   J2-4 a Customer PO of three products, accepted into three Orders; J3 and J4 ganged on one sheet
 *   J5   a repeat order
 *   J6   an order in batches
 *   J7   an SOB under an approval rule: sent back, fixed, approved
 *   J8   the client asks for changes; a new version approved
 *   J9   the client rejects; we approve the final design ourselves
 *   J10  a link withdrawn, sent again, a reminder; then approved
 *   J11  a Job Sheet refused while its ArtWork waits; completed once approved
 *   J12  a Gang Job that fails its checks (no press), fixed, approved through a rule
 *   J13  an approved SOB's printing changes: its approved ArtWork goes back to Changes asked
 *   J14  the order grows after its Job Card: the card grows and its demand follows
 *   J15  Release refused while paper is short; released once it comes in
 *   J16  Release refused while the plate is not made
 *   J17  on hold: no Release until resumed
 *   J18  Release with a warning (fewer sheets than the order): needs a reason
 *   J19  unreleased with a reason, its press changed, released again
 *   J20  cancelled: refused while its Job Card is open, then the card, then the order
 *   and the floor as a whole: no machine day booked over its hours by two planners at once, stock never held twice
 */
import type { INestApplication } from '@nestjs/common';
import bcrypt from 'bcryptjs';
import { Pool } from 'pg';
import { PDFDocument, PDFName } from 'pdf-lib';
import { afterAll, beforeAll, describe, expect, inject, test } from 'vitest';
import { AccessService } from '../src/core/authz/access.service';
import { DocumentService } from '../src/core/documents/documents.service';
import { DomainError } from '../src/core/domain-error';
import { OrgService } from '../src/core/org/org.service';
import { SettingsService } from '../src/core/settings/settings.service';
import { gstinCheckChar } from '../src/core/tax/gstin';
import { WorkflowService } from '../src/core/workflow/workflow.service';
import { Ctx, DbService } from '../src/db/db.service';
import { localToday } from '../src/common/local-dates';
import { ArtworkService } from '../src/modules/artwork/artwork.service';
import { AuthService } from '../src/modules/auth/auth.service';
import { JobReleaseService } from '../src/modules/manufacturing/job-release.service';
import { JobScheduleService } from '../src/modules/manufacturing/job-schedule.service';
import { CategoriesService } from '../src/modules/masters/categories.service';
import { ClientsService } from '../src/modules/masters/clients.service';
import { ItemsService } from '../src/modules/masters/items.service';
import { MachinesService } from '../src/modules/masters/machines.service';
import { OrderModesService } from '../src/modules/masters/order-modes.service';
import { PaperTypesService } from '../src/modules/masters/paper-types.service';
import { ProductsService } from '../src/modules/masters/products.service';
import { RoutingsService } from '../src/modules/masters/routings.service';
import { ProcessStepsService } from '../src/modules/process-steps/process-steps.service';
import { GangJobService } from '../src/modules/production/gang-job.service';
import { JobCardService } from '../src/modules/production/job-card.service';
import { JobAvailabilityService } from '../src/modules/production/job-availability.service';
import { JobSheetService } from '../src/modules/production/job-sheet.service';
import { InkCalculatorService } from '../src/modules/production/ink-calculator.service';
import { CustomerPosService } from '../src/modules/sales/customer-pos.service';
import { OrderFlowService } from '../src/modules/sales/order-flow.service';
import { OrderInput, OrdersService } from '../src/modules/sales/orders.service';
import { SobService } from '../src/modules/sales/sob.service';
import { StockLedgerService } from '../src/modules/stock/stock-ledger.service';
import { startApp } from './helpers';

/** These sheets have no imposed PDF: completed with the reason, their inks asked at 1 Kg a colour (JobSheetService.complete) */
const NO_PDF = { withoutPdfReason: 'No PDF in this test: inks at 1 Kg a colour' };

let app: INestApplication;
let http: Awaited<ReturnType<typeof startApp>>['http'];
let owner: Pool;
let db: DbService;
let f: {
  tenantId: string; companyId: string; ahd: string; store: string; mode: string; client: string; products: string[]; paperType: string; paper: string;
  press: string; press2: string; inks: Record<'c' | 'm' | 'y' | 'k', string>; users: Record<string, { id: string; token: string }>;
};
const jobs: Record<string, { cardId?: string; sheetId?: string; orderIds: string[]; sobIds: string[]; awIds: string[] }> = {};

const refusal = (p: Promise<unknown>) => p.then(() => null, (e: Error & { cause?: Error }) => (e instanceof DomainError ? e.message : e.cause?.message || e.message));
const inT = <T>(work: (ctx: Ctx) => Promise<T>, name = 'admin') => db.inContext({ tenantId: f.tenantId, userId: f.users[name].id }, work);
const who = (name = 'admin') => app.get(AuthService).principal(f.users[name].token);
const today = () => localToday('Asia/Kolkata');
const dayAfter = (n: number) => localToday('Asia/Kolkata', new Date(Date.now() + n * 864e5));
const svc = {
  orders: () => app.get(OrdersService), flow: () => app.get(OrderFlowService), sobs: () => app.get(SobService), aws: () => app.get(ArtworkService),
  sheets: () => app.get(JobSheetService), gangs: () => app.get(GangJobService), cards: () => app.get(JobCardService), steps: () => app.get(ProcessStepsService),
  release: () => app.get(JobReleaseService), schedule: () => app.get(JobScheduleService), ledger: () => app.get(StockLedgerService), docs: () => app.get(DocumentService),
  workflow: () => app.get(WorkflowService), cpos: () => app.get(CustomerPosService),
};
/** An imposed sheet's PDF (four process colours on a quarter of the page each), read as the screen reads it */
const imposedPdf = async () => {
  const doc = await PDFDocument.create();
  const page = doc.addPage([1000, 1000]);
  const c = doc.context;
  page.node.set(PDFName.of('Contents'), c.register(c.stream('1 0 0 0 k 0 0 250 1000 re f 0 1 0 0 k 250 0 250 1000 re f 0 0 1 0 k 500 0 250 1000 re f 0 0 0 1 k 750 0 250 1000 re f')));
  const pdf = Buffer.from(await doc.save({ useObjectStreams: false }));
  const ink = app.get(InkCalculatorService);
  const measured = await ink.measure({ originalname: 'imposed.pdf', buffer: pdf });
  return inT((ctx) => ink.keep(ctx, 'imposed.pdf', measured));
};
const statusOf = async (id: string) => (await owner.query('select status from documents where id = $1', [id])).rows[0]?.status as string;

// ── the steps of the flow, each the real one ──
const CMYK = { processSide: 'front', front: { colors: { c: true, m: true, y: true, k: true } } };
const takeOrder = async (input: Partial<OrderInput> = {}, product = 0) => (await inT((ctx) => svc.orders().create(ctx, { plantId: f.ahd, orderModeId: f.mode, clientId: f.client, productId: f.products[product], quantity: 10000, ...input })))[0];
/** Order completed (its SOB made), the SOB's process said and completed (its ArtWork made) */
const toArtwork = async (orderId: string, process: Record<string, unknown> = CMYK) => {
  const { sob } = await inT((ctx) => svc.flow().completeOrder(ctx, orderId));
  await inT((ctx) => svc.sobs().update(ctx, sob.id, process));
  const done = await inT((ctx) => svc.flow().completeSob(ctx, sob.id));
  const aw = await inT((ctx) => svc.aws().openOfSob(ctx, sob.id));
  return { sobId: sob.id, sobStatus: done.status as string, awId: aw?.id as string };
};
/** The design sent to the client through its link: the secret and the device that opened it */
const sendToClient = async (awId: string) => {
  await inT((ctx) => svc.aws().update(ctx, awId, { nvz: ['Batch No'] }));
  const sent = await inT((ctx) => svc.aws().sendLink(ctx, awId, { driveLinks: ['https://drive.google.com/file/d/1AbCdEf/view'], artworkEmail: 'patelaryan2707+flow@gmail.com' } as never));
  const link = (sent.links as { kind: string; linkPath: string }[]).find((l) => l.kind !== 'viewer') as { linkPath: string };
  const token = (/[?&]token=([0-9a-f]{64})/.exec(link.linkPath) as RegExpExecArray)[1];
  const opened = await http().get(`/api/public/art-work/parth/${token}`);
  expect(opened.status).toBe(200);
  return { token, device: opened.headers['x-device-id'] as string };
};
const clientSays = (link: { token: string; device: string }, decision: string, notes?: string) =>
  http().post(`/api/public/art-work/parth/${link.token}/decision`).set('X-Device-Id', link.device).send({ decision, ...(notes ? { notes } : {}), clientName: 'Ravi Mehta' });
const approvedByClient = async (awId: string) => {
  const link = await sendToClient(awId);
  expect((await clientSays(link, 'Approve')).status).toBe(200);
  expect(await statusOf(awId)).toBe('approved');
};
/** A Job Sheet on the main press, its PDF not read (ink from the rules), and completed */
const sheetOf = (rows: { artworkId: string; ups: number; productionQty: number; [k: string]: unknown }[], extra: Record<string, unknown> = {}) =>
  inT((ctx) => svc.sheets().create(ctx, { plantId: f.ahd, paperItemId: f.paper, paperCut: 1, wastage: 100, jobSize: '20 x 30', machineId: f.press, frontImageUrl: 'https://files.example/front.png', rows, ...extra } as never));
const completeSheet = (id: string) => inT((ctx) => svc.sheets().complete(ctx, id, NO_PDF));
const cardOf = (sheetId: string) => inT((ctx) => svc.cards().generate(ctx, { jobSheetId: sheetId }));
/** The job's material asked (its demand, approved from the start) */
const demandOf = (cardId: string) => inT((ctx) => svc.cards().demandOf(ctx, cardId));
/** Its printing plate made in house: made from the sheet and marked done */
const plateMade = async (sheetId: string) => {
  const made = await inT((ctx) => svc.steps().makeFromSheet(ctx, { jobSheetId: sheetId, kind: 'printing_plate' }));
  return inT((ctx) => svc.steps().markDone(ctx, made.steps[0].id, { note: 'plates made in house' }));
};
const stockIn = (itemId: string, quantity: number) => inT((ctx) => svc.ledger().post(ctx, { lines: [{ movementType: 'opening', itemId, storageLocationId: f.store, quantity, rate: 2 }] }));
const check = (cardId: string) => inT((ctx) => svc.release().readyCheck(ctx, cardId));
const blocksOf = async (cardId: string) => ((await check(cardId)).blocks as string[]);
const release = (cardId: string, reason?: string) => inT((ctx) => svc.release().release(ctx, cardId, reason ? { reason } : {}), 'planner');
const planDays = (cardId: string, from = dayAfter(1)) => inT((ctx) => svc.schedule().autoPlan(ctx, cardId, { from }), 'planner');
/** One job, single product, from its order to a Job Card with its material asked and its plate made */
const toCard = async (key: string, order: { id: string }, opts: { ups?: number; production?: number; plate?: boolean } = {}) => {
  const a = await toArtwork(order.id);
  await approvedByClient(a.awId);
  const sheet = await sheetOf([{ artworkId: a.awId, ups: opts.ups ?? 4, productionQty: opts.production ?? 10000 }]);
  await completeSheet(sheet.id);
  const card = await cardOf(sheet.id);
  await demandOf(card.id);
  if (opts.plate !== false) await plateMade(sheet.id);
  jobs[key] = { cardId: card.id, sheetId: sheet.id, orderIds: [order.id], sobIds: [a.sobId], awIds: [a.awId] };
  return { ...a, sheet, card };
};

beforeAll(async () => {
  ({ app, http } = await startApp());
  owner = new Pool({ connectionString: inject('ownerUrl') });
  db = app.get(DbService);
  await owner.query(`truncate table ${(await owner.query(`select string_agg(quote_ident(tablename), ', ') as t from pg_tables where schemaname = 'public'`)).rows[0].t} restart identity cascade`);
  const [{ id: tenantId }] = (await owner.query(`insert into tenants (code, name) values ('parth', 'Parth Offset') returning id`)).rows;
  const made = await db.inContext({ tenantId }, async (ctx) => {
    const org = app.get(OrgService);
    const c = await org.createCompany(ctx, { code: 'PARTH', name: 'Parth Offset', gstin: '24AAACP1234A1Z' + gstinCheckChar('24AAACP1234A1Z') });
    const ahd = await org.createPlant(ctx, { companyId: c.id, code: 'AHD', name: 'Ahmedabad' });
    const store = await org.createStorageLocation(ctx, { plantId: ahd.id, code: 'STORE', name: 'Main store' });
    const pt = await app.get(PaperTypesService).create(ctx, { name: 'Art Card' });
    const cat = await app.get(CategoriesService).create(ctx, { name: 'Box', paperTypeIds: [pt.id] });
    const mode = await app.get(OrderModesService).create(ctx, { name: 'EMail' });
    const client = await app.get(ClientsService).create(ctx, { name: 'Mehta Pharma Pvt Ltd', gstin: '27AAPFU0939F1ZV', addresses: [{ kind: 'office', address: '17 B Mahal Industrial Estate', state: 'Maharashtra', city: 'Mumbai', district: 'Mumbai', pincode: '400093' }] });
    const products = app.get(ProductsService);
    const items = app.get(ItemsService);
    const machines = app.get(MachinesService);
    const ink = async (name: string) => (await items.create(ctx, { itemType: 'ink', name })).id;
    const productIds = [];
    for (const name of ['Paracetamol 500 mg Carton', 'Cetirizine 10 mg Carton', 'Ibuprofen 400 mg Carton', 'Amoxicillin 250 mg Carton', 'Pantop 40 Carton', 'Azithro 500 Carton']) {
      productIds.push((await products.create(ctx, { name, categoryId: cat.id, clientId: client.id, gsm: 300, rate: 5 })).id);
    }
    const press = await machines.create(ctx, { name: 'Heidelberg CD 102', machineType: 'Printing', operationKinds: ['printing'], maxColours: 6, speedPerHour: 8000, makeReadyMinutes: 30, capacityHoursPerDay: 16 } as never);
    const press2 = await machines.create(ctx, { name: 'Komori LS 40', machineType: 'Printing', operationKinds: ['printing'], maxColours: 6, speedPerHour: 6000, makeReadyMinutes: 45, capacityHoursPerDay: 16 } as never);
    const guillotine = await machines.create(ctx, { name: 'Guillotine', machineType: 'Cutting', operationKinds: ['gang_separation'] } as never);
    const bench = await machines.create(ctx, { name: 'Packing bench', machineType: 'Packing', operationKinds: ['packing'] } as never);
    return {
      companyId: c.id, ahd: ahd.id, store: store.id, mode: mode.id, client: client.id, paperType: pt.id, products: productIds, categoryId: cat.id,
      paper: (await items.create(ctx, { itemType: 'paper', attributes: { quality: 'Art Card', gsm: 300, mill: 'ITC', widthIn: 20, lengthIn: 30 } })).id,
      press: press.id, press2: press2.id, guillotine: guillotine.id, bench: bench.id,
      inks: { c: await ink('Process Cyan'), m: await ink('Process Magenta'), y: await ink('Process Yellow'), k: await ink('Process Black') },
    };
  });
  const hash = await bcrypt.hash('pw', 4);
  const role = async (name: string, perms: string[]) => (await owner.query(`insert into roles (tenant_id, name, permissions) values ($1, $2, $3) returning id`, [tenantId, name, perms])).rows[0].id;
  const users: Record<string, { id: string; token: string }> = {};
  for (const [name, perms] of [['admin', ['*']], ['planner', ['jobSheetPreparation_read', 'jobSheetPreparation_update', 'jobcardgenerate_read', 'jobcardgenerate_update']], ['sales', ['orderreceivedreport_read', 'orderreceivedreport_create', 'orderreceivedreport_update', 'salesOrderBooking_read', 'salesOrderBooking_update']]] as const) {
    const [{ id }] = (await owner.query(`insert into users (tenant_id, user_name, name, password_hash) values ($1, $2, $2, $3) returning id`, [tenantId, name, hash])).rows;
    await db.inContext({ tenantId }, async (ctx) => app.get(AccessService).assignRole(ctx, { userId: id, roleId: await role(name, [...perms]), plantId: name === 'admin' ? null : made.ahd }));
    users[name] = { id, token: (await http().post('/admin/auth/login').send({ userName: name, password: 'pw', company: 'parth' })).body.accessToken };
  }
  f = { tenantId, ...made, users };
  // The plant's routing (printing on the Job Sheet's press, then packing), its process inks, its stock
  await inT(async (ctx) => {
    await app.get(RoutingsService).create(ctx, await who(), { categoryId: made.categoryId, plantId: made.ahd, steps: [{ operation: 'printing' }, { operation: 'gang_separation', workCentreId: made.guillotine }, { operation: 'packing', workCentreId: made.bench, required: true }] } as never);
    await app.get(SettingsService).set(ctx, 'production.process_inks', made.inks);
  });
  for (const k of ['c', 'm', 'y', 'k'] as const) await stockIn(f.inks[k], 100);
  await stockIn(f.paper, 40000);
});
afterAll(async () => { await app.close(); await owner.end(); });

describe('twenty jobs through the whole flow', () => {
  test('J1 one product, start to finish: order, SOB, the client approves through its link, Job Sheet, Job Card, plate, Release, days planned', async () => {
    const order = await takeOrder({ poNo: 'MPPL/PO/J1', artworkNumber: 'AW-J1' });
    const job = await toCard('J1', order);
    expect(await statusOf(order.id)).toBe('complete');
    expect(job.card.status).toBe('open');
    expect(await blocksOf(job.card.id)).toEqual([]);
    await release(job.card.id);
    expect(await statusOf(job.card.id)).toBe('released');
    const planned = await planDays(job.card.id);
    expect(planned.steps.every((s: { plannedDay: string | null }) => !!s.plannedDay)).toBe(true);
  });

  test('J2-J4 a Customer PO of three products, accepted into three Orders; J2 alone, J3 and J4 ganged on one sheet through an approved Gang Job', async () => {
    const po = await inT((ctx) => svc.cpos().create(ctx, { plantId: f.ahd, clientId: f.client, orderModeId: f.mode, poNo: 'MPPL/PO/2026/J2', poDate: today(), requestedDelivery: dayAfter(30), lines: [1, 2, 3].map((p) => ({ productId: f.products[p], paperTypeId: f.paperType, quantity: 8000, rate: 4.5 })) }));
    const accepted = await inT((ctx) => svc.cpos().accept(ctx, po.id));
    const orderIds = accepted.lines.map((l: { orderId: string | null }) => l.orderId as string);
    expect(orderIds.every(Boolean)).toBe(true);
    await toCard('J2', { id: orderIds[0] }, { production: 8000 });
    expect(await blocksOf(jobs.J2.cardId as string)).toEqual([]);
    await release(jobs.J2.cardId as string);

    const a = await toArtwork(orderIds[1]);
    const b = await toArtwork(orderIds[2]);
    await approvedByClient(a.awId);
    await approvedByClient(b.awId);
    const cut = { separatedWidthIn: 10, separatedLengthIn: 15, separatedSheetsPerParent: 2 };
    const sheet = await sheetOf([{ artworkId: a.awId, ups: 4, productionQty: 8000, ...cut }, { artworkId: b.awId, ups: 4, productionQty: 8000, ...cut }], { frontInkReadingId: (await imposedPdf()).id });
    await completeSheet(sheet.id);
    // A sheet of two products makes its Job Card only from an approved Gang Job
    expect(await refusal(cardOf(sheet.id))).toMatch(/Its approved Gang Job comes first/);
    const gang = await inT((ctx) => svc.gangs().create(ctx, { jobSheetId: sheet.id }));
    const sent = await inT((ctx) => svc.gangs().submit(ctx, gang.id));
    expect(sent.status).toBe('approved');
    const card = await cardOf(sheet.id);
    const productCards = await inT((ctx) => svc.cards().products(ctx, card.id));
    expect(productCards).toHaveLength(2);
    await demandOf(card.id);
    await plateMade(sheet.id);
    jobs.J3 = { cardId: card.id, sheetId: sheet.id, orderIds: orderIds.slice(1), sobIds: [a.sobId, b.sobId], awIds: [a.awId, b.awId] };
    expect(await blocksOf(card.id)).toEqual([]);
    await release(card.id);
    expect(await statusOf(card.id)).toBe('released');
  });

  test('J5 a repeat order: it names the artwork it repeats, and runs through as any job', async () => {
    expect(await refusal(takeOrder({ artworkKind: 'repeat' }, 4))).toMatch(/names the artwork number it repeats/);
    const order = await takeOrder({ artworkKind: 'repeat', artworkNumber: 'AW-J5-REPEAT' }, 4);
    await toCard('J5', order);
    await release(jobs.J5.cardId as string);
    expect(await statusOf(jobs.J5.cardId as string)).toBe('released');
  });

  test('J6 an order in batches: the sheet plans each batch, and the job runs through', async () => {
    const order = await takeOrder({ quantity: undefined, batchRequired: true, batches: [{ name: 'B1', quantity: 6000 }, { name: 'B2', quantity: 4000 }] }, 5);
    const a = await toArtwork(order.id);
    await approvedByClient(a.awId);
    const [b1, b2] = (await inT((ctx) => svc.orders().get(ctx, order.id))).batches;
    const sheet = await sheetOf([{ artworkId: a.awId, batches: [{ batchId: b1.id, ups: 2, productionQty: 6000 }, { batchId: b2.id, ups: 2, productionQty: 4000 }] } as never]);
    expect(sheet.sheetQuantity).toBe(3000);
    await completeSheet(sheet.id);
    const card = await cardOf(sheet.id);
    await demandOf(card.id);
    await plateMade(sheet.id);
    jobs.J6 = { cardId: card.id, sheetId: sheet.id, orderIds: [order.id], sobIds: [a.sobId], awIds: [a.awId] };
    expect(await blocksOf(card.id)).toEqual([]);
    await release(card.id);
  });

  test('J7 an SOB under an approval rule: it waits, is sent back with a reason, fixed, approved; only then its ArtWork', async () => {
    await inT((ctx) => svc.workflow().createRule(ctx, { docType: 'SOB', name: 'Engineering head', steps: [{ label: 'Engineering head', permission: 'salesOrderBooking_approve' }] }));
    try {
      const order = await takeOrder({}, 1);
      const { sob } = await inT((ctx) => svc.flow().completeOrder(ctx, order.id));
      await inT((ctx) => svc.sobs().update(ctx, sob.id, CMYK));
      expect((await inT((ctx) => svc.flow().completeSob(ctx, sob.id))).status).toBe('pending_approval');
      expect(await inT((ctx) => svc.aws().openOfSob(ctx, sob.id))).toBeFalsy();
      await inT(async (ctx) => svc.flow().decideSob(ctx, await who(), sob.id, 'reject', 'Wrong board direction'));
      expect(await statusOf(sob.id)).toBe('pending');
      await inT((ctx) => svc.sobs().update(ctx, sob.id, { boardDirection: 'along_length' }));
      await inT((ctx) => svc.flow().completeSob(ctx, sob.id));
      await inT(async (ctx) => svc.flow().decideSob(ctx, await who(), sob.id, 'approve'));
      expect(await statusOf(sob.id)).toBe('complete');
      const aw = await inT((ctx) => svc.aws().openOfSob(ctx, sob.id));
      expect(aw?.id).toBeTruthy();
      jobs.J7 = { orderIds: [order.id], sobIds: [sob.id], awIds: [aw?.id as string] };
    } finally {
      // The rule is this job's: the jobs after it complete their SOBs as before
      await owner.query(`update approval_rules set status = 0 where doc_type = 'SOB'`);
    }
  });

  test('J8 the client asks for changes on V1; V2 is sent and approved; the Job Sheet takes V2', async () => {
    const order = await takeOrder({}, 2);
    const a = await toArtwork(order.id);
    const v1 = await sendToClient(a.awId);
    expect((await clientSays(v1, 'Need Correction', 'logo bigger')).status).toBe(200);
    expect(await statusOf(a.awId)).toBe('correction_required');
    const v2 = await (async () => {
      const sent = await inT((ctx) => svc.aws().sendLink(ctx, a.awId, { driveLinks: ['https://drive.google.com/file/d/2XyZ/view'], artworkEmail: 'patelaryan2707+flow@gmail.com' } as never));
      const token = (/[?&]token=([0-9a-f]{64})/.exec((sent.links as { kind: string; linkPath: string }[]).find((l) => l.kind !== 'viewer')?.linkPath as string) as RegExpExecArray)[1];
      const opened = await http().get(`/api/public/art-work/parth/${token}`);
      return { token, device: opened.headers['x-device-id'] as string };
    })();
    // The old link no longer decides
    expect((await clientSays(v1, 'Approve')).body.status).toBe(false);
    expect((await clientSays(v2, 'Approve')).status).toBe(200);
    const aw = await inT((ctx) => svc.aws().get(ctx, a.awId));
    expect([aw.status, aw.currentVersion]).toEqual(['approved', 2]);
    const sheet = await sheetOf([{ artworkId: a.awId, ups: 4, productionQty: 10000 }]);
    await completeSheet(sheet.id);
    expect((await inT((ctx) => svc.sheets().get(ctx, sheet.id))).rows[0].artworkVersion).toBe(2);
    jobs.J8 = { sheetId: sheet.id, orderIds: [order.id], sobIds: [a.sobId], awIds: [a.awId] };
  });

  test('J9 the client rejects; we approve the final design ourselves with its NVZ', async () => {
    const order = await takeOrder({}, 3);
    const a = await toArtwork(order.id);
    const link = await sendToClient(a.awId);
    expect((await clientSays(link, 'Reject', 'wrong product name')).status).toBe(200);
    expect(await statusOf(a.awId)).toBe('rejected');
    // Rejected, the design is redone: approved by us once corrected (a correction first, as the client's no asks)
    expect(await refusal(inT((ctx) => svc.aws().approveInternal(ctx, a.awId, { imageUrl: 'https://files.example/final.png' })))).toMatch(/it is rejected/);
    const again = await sendToClient(a.awId);
    expect((await clientSays(again, 'Need Correction', 'one more change')).status).toBe(200);
    await inT((ctx) => svc.aws().approveInternal(ctx, a.awId, { imageUrl: 'https://files.example/final.png', note: 'approved on the phone by Ravi' }));
    expect(await statusOf(a.awId)).toBe('approved');
    jobs.J9 = { orderIds: [order.id], sobIds: [a.sobId], awIds: [a.awId] };
  });

  test('J10 a link withdrawn (it stops), sent again, a reminder; then approved', async () => {
    const order = await takeOrder({}, 4);
    const a = await toArtwork(order.id);
    const first = await sendToClient(a.awId);
    await inT((ctx) => svc.aws().withdraw(ctx, a.awId, 'wrong file sent'));
    expect(await statusOf(a.awId)).toBe('pending');
    expect((await clientSays(first, 'Approve')).body.status).toBe(false);
    const second = await sendToClient(a.awId);
    const reminded = await inT((ctx) => svc.aws().sendReminder(ctx, a.awId, {}));
    // The reminder replaced the live link on the device that opened it: the old one no longer decides, the new one does
    const fresh = { token: (/[?&]token=([0-9a-f]{64})/.exec((reminded.links as { kind: string; linkPath: string }[]).find((l) => l.kind !== 'viewer')?.linkPath as string) as RegExpExecArray)[1], device: second.device };
    expect((await clientSays(second, 'Approve')).body.status).toBe(false);
    // The reminder replaced the live link on the same device: it decides
    const live = (await owner.query(`select count(*)::int as n from artwork_tokens where artwork_id = $1 and revoked_at is null and kind <> 'viewer'`, [a.awId])).rows[0].n;
    expect(live).toBe(1);
    expect(await statusOf(a.awId)).toBe('approval_pending');
    expect((await clientSays(fresh, 'Approve')).status).toBe(200);
    expect(await statusOf(a.awId)).toBe('approved');
    jobs.J10 = { orderIds: [order.id], sobIds: [a.sobId], awIds: [a.awId] };
  });

  test('J11 a Job Sheet is refused while its ArtWork waits for the client; completed once approved, then its Job Card', async () => {
    const order = await takeOrder({}, 5);
    const a = await toArtwork(order.id);
    const link = await sendToClient(a.awId);
    const sheet = await sheetOf([{ artworkId: a.awId, ups: 4, productionQty: 10000 }]);
    expect(await refusal(completeSheet(sheet.id))).toMatch(/must be approved/);
    expect(await refusal(cardOf(sheet.id))).toBeTruthy();
    expect((await clientSays(link, 'Approve')).status).toBe(200);
    await completeSheet(sheet.id);
    const card = await cardOf(sheet.id);
    jobs.J11 = { cardId: card.id, sheetId: sheet.id, orderIds: [order.id], sobIds: [a.sobId], awIds: [a.awId] };
  });

  test('J12 a Gang Job that fails its checks (no press, no separated size) is not sent; fixed on its sheet, it goes through an approval rule', async () => {
    const o1 = await takeOrder({}, 0);
    const o2 = await takeOrder({}, 1);
    const a = await toArtwork(o1.id);
    const b = await toArtwork(o2.id);
    await approvedByClient(a.awId);
    await approvedByClient(b.awId);
    const reading = await imposedPdf();
    const sheet = await sheetOf([{ artworkId: a.awId, ups: 4, productionQty: 10000 }, { artworkId: b.awId, ups: 4, productionQty: 10000 }], { machineId: undefined, frontInkReadingId: reading.id });
    await completeSheet(sheet.id);
    const gang = await inT((ctx) => svc.gangs().create(ctx, { jobSheetId: sheet.id }));
    expect(await refusal(inT((ctx) => svc.gangs().submit(ctx, gang.id)))).toMatch(/can't go for approval/);
    // Fixed on the sheet: reopened, its press and separated sizes given, completed again
    await inT((ctx) => svc.sheets().reopen(ctx, sheet.id, 'press and cut sizes added'));
    const cut = { separatedWidthIn: 10, separatedLengthIn: 15, separatedSheetsPerParent: 2 };
    await inT((ctx) => svc.sheets().update(ctx, sheet.id, { machineId: f.press, frontInkReadingId: reading.id, rows: [{ artworkId: a.awId, ups: 4, productionQty: 10000, ...cut }, { artworkId: b.awId, ups: 4, productionQty: 10000, ...cut }], reason: 'press and cut sizes added' } as never));
    await completeSheet(sheet.id);
    await inT((ctx) => svc.workflow().createRule(ctx, { docType: 'GJ', name: 'Planning head', steps: [{ label: 'Planning head', permission: 'gangJob_approve' }] }));
    expect((await inT((ctx) => svc.gangs().submit(ctx, gang.id))).status).toBe('pending_approval');
    expect((await inT(async (ctx) => svc.gangs().decide(ctx, await who(), gang.id, 'approve'))).status).toBe('approved');
    const card = await cardOf(sheet.id);
    jobs.J12 = { cardId: card.id, sheetId: sheet.id, orderIds: [o1.id, o2.id], sobIds: [a.sobId, b.sobId], awIds: [a.awId, b.awId] };
  });

  test('J13 an approved SOB changes its printing: it says why, and its approved ArtWork goes back to Changes asked until approved again', async () => {
    const order = await takeOrder({}, 2);
    const a = await toArtwork(order.id);
    await approvedByClient(a.awId);
    expect(await refusal(inT((ctx) => svc.sobs().update(ctx, a.sobId, { front: { colors: { c: true, m: true, y: true, k: true, pantone: false } }, sizeInMm: '125x60x70' })))).toMatch(/say why it changes/);
    await inT((ctx) => svc.sobs().update(ctx, a.sobId, { sizeInMm: '125x60x70', reason: 'the client changed the carton size' }));
    expect(await statusOf(a.awId)).toBe('correction_required');
    const again = await sendToClient(a.awId);
    expect((await clientSays(again, 'Approve')).status).toBe(200);
    expect(await statusOf(a.awId)).toBe('approved');
    jobs.J13 = { orderIds: [order.id], sobIds: [a.sobId], awIds: [a.awId] };
  });

  test('J14 the order grows after its Job Card: the card grows with it and its demand follows', async () => {
    const order = await takeOrder({ quantity: 6000 }, 3);
    const job = await toCard('J14', order, { production: 6000 });
    const before = job.card.sheetQuantity;
    await inT((ctx) => svc.flow().updateQuantity(ctx, job.sobId, { quantity: 8000, reason: 'Client Change Request' }));
    const preview = await inT((ctx) => svc.cards().increasePreview(ctx, job.card.id));
    expect(preview).toBeTruthy();
    const grown = await inT(async (ctx) => svc.cards().orderIncrease(ctx, await who(), job.card.id));
    expect(grown).toBeTruthy();
    const after = await inT((ctx) => svc.cards().get(ctx, job.card.id));
    expect(after.sheetQuantity).toBeGreaterThan(before);
  });

  test('J15 Release refused while the paper is short; released once it comes in', async () => {
    const order = await takeOrder({ quantity: 200000 }, 4);
    const job = await toCard('J15', order, { production: 200000, ups: 2 });
    const blocks = await blocksOf(job.card.id);
    expect(blocks.join(' ')).toMatch(/Paper|Stock/);
    expect(await refusal(release(job.card.id))).toBeTruthy();
    await stockIn(f.paper, 120000);
    expect(await blocksOf(job.card.id)).toEqual([]);
    await release(job.card.id);
    expect(await statusOf(job.card.id)).toBe('released');
  });

  test('J16 Release refused while its printing plate is not made', async () => {
    const order = await takeOrder({}, 5);
    const job = await toCard('J16', order, { plate: false });
    expect((await blocksOf(job.card.id)).join(' ')).toMatch(/plate/i);
    expect(await refusal(release(job.card.id))).toBeTruthy();
    await plateMade(job.sheet.id);
    expect(await blocksOf(job.card.id)).toEqual([]);
    await release(job.card.id);
  });

  test('J17 a job on hold: no Release until it is resumed', async () => {
    const order = await takeOrder({}, 0);
    const job = await toCard('J17', order);
    await inT((ctx) => svc.release().hold(ctx, job.card.id, { reason: 'client payment pending' }), 'planner');
    expect((await blocksOf(job.card.id)).join(' ')).toMatch(/hold/i);
    expect(await refusal(release(job.card.id))).toBeTruthy();
    await inT((ctx) => svc.release().resume(ctx, job.card.id), 'planner');
    await release(job.card.id);
    expect(await statusOf(job.card.id)).toBe('released');
  });

  test('J18 a die-cut job: refused while its routing has no die-cut step; given a routing that has one, released with a warning (its die is needed only after printing) and a reason', async () => {
    // Without a die-cut step on its routing, the job's steps can't be planned: Release is refused, saying what to add
    const first = await takeOrder({}, 1);
    const a1 = await toArtwork(first.id, { ...CMYK, dieCut: true });
    await approvedByClient(a1.awId);
    const s1 = await sheetOf([{ artworkId: a1.awId, ups: 4, productionQty: 10000 }]);
    await completeSheet(s1.id);
    const c1 = await cardOf(s1.id);
    expect((await blocksOf(c1.id)).join(' ')).toMatch(/routing has no step for Die-cut/);
    // The product's own routing, with die-cutting and stripping: a new job of it plans every step
    await inT(async (ctx) => {
      const machines = app.get(MachinesService);
      const die = await machines.create(ctx, { name: 'Die press', machineType: 'Die Cutting', operationKinds: ['die_cut'] } as never);
      const strip = await machines.create(ctx, { name: 'Strip bench', machineType: 'Stripping', operationKinds: ['stripping'] } as never);
      const bench = (await owner.query(`select id from machines where name = 'Packing bench'`)).rows[0].id;
      await app.get(RoutingsService).create(ctx, await who(), { productId: f.products[1], plantId: f.ahd, steps: [{ operation: 'printing' }, { operation: 'die_cut', workCentreId: die.id }, { operation: 'stripping', workCentreId: strip.id }, { operation: 'packing', workCentreId: bench, required: true }] } as never);
    });
    const order = await takeOrder({}, 1);
    const a = await toArtwork(order.id, { ...CMYK, dieCut: true });
    await approvedByClient(a.awId);
    const sheet = await sheetOf([{ artworkId: a.awId, ups: 4, productionQty: 10000 }]);
    await completeSheet(sheet.id);
    const card = await cardOf(sheet.id);
    await demandOf(card.id);
    await plateMade(sheet.id);
    jobs.J18 = { cardId: card.id, sheetId: sheet.id, orderIds: [order.id], sobIds: [a.sobId], awIds: [a.awId] };
    const c = await check(card.id);
    expect(c.blocks).toEqual([]);
    expect((c.warnings as string[]).join(' ')).toMatch(/Die/i);
    expect(await refusal(release(card.id))).toMatch(/Why release it as it stands/);
    await release(card.id, 'the die comes before printing ends');
    expect(await statusOf(card.id)).toBe('released');
  });

  test('J19 unreleased with a reason, its press changed, released again: one open release at a time', async () => {
    const order = await takeOrder({}, 2);
    const job = await toCard('J19', order);
    await release(job.card.id);
    expect(await refusal(inT((ctx) => svc.release().unrelease(ctx, job.card.id, {}), 'planner'))).toBeTruthy();
    await inT((ctx) => svc.release().unrelease(ctx, job.card.id, { reason: 'press 1 is down this week' }), 'planner');
    expect(await statusOf(job.card.id)).toBe('open');
    await inT((ctx) => svc.cards().setPress(ctx, job.card.id, f.press2), 'planner');
    await release(job.card.id);
    const open = (await owner.query('select count(*)::int as n from job_card_releases where card_id = $1 and unreleased_at is null', [job.card.id])).rows[0].n;
    expect([await statusOf(job.card.id), open]).toEqual(['released', 1]);
  });

  test('J20 cancelled: refused while its Job Card or Job Sheet is open (it names them); once they go, the order takes its SOB and ArtWork with it', async () => {
    const order = await takeOrder({}, 3);
    const job = await toCard('J20', order);
    const cancelOrder = () => inT((ctx) => svc.flow().cancelOrder(ctx, order.id, 'client cancelled the order'));
    expect(await refusal(cancelOrder())).toMatch(/open/);
    // Nothing was cancelled by the refusal
    expect([await statusOf(job.sobId), await statusOf(job.awId)]).toEqual(['complete', 'approved']);
    expect(await refusal(inT((ctx) => svc.cards().cancel(ctx, job.card.id, '')))).toBeTruthy();
    await inT((ctx) => svc.cards().cancel(ctx, job.card.id, 'client cancelled the order'));
    await inT((ctx) => svc.sheets().cancel(ctx, job.sheet.id, 'client cancelled the order'));
    await cancelOrder();
    expect([await statusOf(job.card.id), await statusOf(job.sheet.id), await statusOf(job.awId), await statusOf(job.sobId), await statusOf(order.id)]).toEqual(['cancelled', 'cancelled', 'cancelled', 'cancelled', 'cancelled']);
    const why = (await owner.query(`select reason from change_log where doc_id = $1 and reason is not null order by seq desc limit 1`, [job.awId])).rows[0].reason;
    expect(why).toBe('client cancelled the order');
  });

  test('the floor as a whole: two planners at once never book a press over its hours; stock is never held twice; every released job is planned', async () => {
    const released = (await owner.query(`select d.id from documents d where d.doc_type = 'JC' and d.status = 'released'`)).rows.map((r) => r.id as string);
    expect(released.length).toBeGreaterThanOrEqual(10);
    // Every released job planned at once, by two planners side by side
    const half = Math.ceil(released.length / 2);
    await Promise.all([
      (async () => { for (const id of released.slice(0, half)) await planDays(id); })(),
      (async () => { for (const id of released.slice(half)) await planDays(id); })(),
    ]);
    const unplanned = (await owner.query(`select count(*)::int as n from job_card_operations o join documents d on d.id = o.card_id where d.status = 'released' and o.status = 'planned' and o.planned_day is null`)).rows[0].n;
    expect(unplanned).toBe(0);
    // No press day over its hours
    const over = (await owner.query(`
      select o.machine_id, o.planned_day, sum(o.setup_minutes + o.run_minutes) as minutes, max(m.capacity_hours_per_day) * 60 as capacity
      from job_card_operations o join machines m on m.id = o.machine_id join documents d on d.id = o.card_id
      where d.status = 'released' and o.planned_day is not null and m.capacity_hours_per_day is not null
      group by o.machine_id, o.planned_day having sum(o.setup_minutes + o.run_minutes) > max(m.capacity_hours_per_day) * 60 and count(*) > 1`)).rows;
    expect(over).toEqual([]);
    // Stock never held twice: what every open job holds of a material, together, is at most what is in store to use
    const open = (await owner.query(`select d.id from documents d where d.doc_type = 'JC' and d.status not in ('cancelled', 'complete')`)).rows.map((r) => r.id as string);
    const held = new Map<string, { held: number; eligible: number; name: string }>();
    for (const id of open) {
      const report = await inT((ctx) => app.get(JobAvailabilityService).ofCard(ctx, id));
      for (const l of (report?.lines ?? []) as { itemId: string; itemName: string; heldForThisJob: number; eligibleStock: number }[]) {
        const was = held.get(l.itemId) ?? { held: 0, eligible: l.eligibleStock, name: l.itemName };
        held.set(l.itemId, { ...was, held: was.held + l.heldForThisJob });
      }
    }
    expect(held.size).toBeGreaterThan(0);
    const twice = [...held.values()].filter((h) => h.held > h.eligible + 1e-6).map((h) => `${h.name}: ${h.held} held of ${h.eligible}`);
    expect(twice).toEqual([]);
    // And something is held: the released jobs' paper is set aside for them
    expect([...held.values()].some((h) => h.held > 0)).toBe(true);
    // Each job's documents link up: its Job Card leads back to its order
    for (const [key, job] of Object.entries(jobs)) {
      if (!job.cardId) continue;
      const flow = await inT((ctx) => svc.docs().flow(ctx, job.cardId as string));
      for (const orderId of job.orderIds) expect([key, flow.some((d) => d.id === orderId)]).toEqual([key, true]);
    }
  });
});
