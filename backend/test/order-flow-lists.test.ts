/**
 * The order flow's lists and their Excel exports, through their routes: orders received, SOBs, ArtWorks, Job Sheets,
 * Job Cards and process steps. The filters of the current app's report pages (dates, statuses with the report tabs'
 * words, cancelled for Cancelled Records, ids) and search, paging; only the plants where the caller holds the list's
 * read right (403 without it anywhere); the export: the current app's download (its columns, file and sheet names,
 * now with the fields it showed: category, the SOB's date, reference ids, PO numbers, plates and colours …) holding
 * exactly the list's rows for the same query.
 */
import type { INestApplication } from '@nestjs/common';
import bcrypt from 'bcryptjs';
import { Pool } from 'pg';
import { afterAll, beforeAll, beforeEach, describe, expect, inject, test } from 'vitest';
import { AccessService } from '../src/core/authz/access.service';
import { DocumentService } from '../src/core/documents/documents.service';
import { OrgService } from '../src/core/org/org.service';
import { gstinCheckChar } from '../src/core/tax/gstin';
import { Ctx, DbService } from '../src/db/db.service';
import { localToday } from '../src/common/local-dates';
import { CategoriesService } from '../src/modules/masters/categories.service';
import { ClientsService } from '../src/modules/masters/clients.service';
import { ItemsService } from '../src/modules/masters/items.service';
import { MachinesService } from '../src/modules/masters/machines.service';
import { OrderModesService } from '../src/modules/masters/order-modes.service';
import { PaperTypesService } from '../src/modules/masters/paper-types.service';
import { ProcessOptionsService } from '../src/modules/masters/process-options.service';
import { ProductsService } from '../src/modules/masters/products.service';
import { SuppliersService } from '../src/modules/masters/suppliers.service';
import { ArtworkService } from '../src/modules/artwork/artwork.service';
import { ProcessStepsService, SentLink } from '../src/modules/process-steps/process-steps.service';
import { JobCardService } from '../src/modules/production/job-card.service';
import { JobSheetInput, JobSheetService } from '../src/modules/production/job-sheet.service';
import { OrderFlowService } from '../src/modules/sales/order-flow.service';
import { OrderInput, OrdersService } from '../src/modules/sales/orders.service';
import { SobInput, SobService } from '../src/modules/sales/sob.service';
import { ARTWORK_TABS } from '../src/modules/artwork/artwork.service';
import { STEP_TABS } from '../src/modules/process-steps/process-steps.service';
import { JOB_CARD_TABS } from '../src/modules/production/job-card.service';
import { JOB_SHEET_TABS } from '../src/modules/production/job-sheet.service';
import { ORDER_TABS } from '../src/modules/sales/orders.service';
import { SOB_TABS } from '../src/modules/sales/sob.service';
import { gangApproved } from './fixtures/gang';
import { expectCountsMatchList } from './fixtures/list-counts';
import { expectExportMatchesList } from './fixtures/list-export';
import { startApp } from './helpers';

/** These sheets have no imposed PDF: completed with the reason, their inks asked at 1 Kg a colour (JobSheetService.complete) */
const NO_PDF = { withoutPdfReason: 'No PDF in this test: inks at 1 Kg a colour' };

let app: INestApplication;
let http: Awaited<ReturnType<typeof startApp>>['http'];
let owner: Pool;
let db: DbService;
let t: {
  tenantId: string; ahd: string; vapi: string; mode: string; client: string; box: string; label: string; product: string; product2: string; labelProduct: string; paper: string;
  pantone: string; dripOff: string; ajanta: string; users: Record<string, { id: string; token: string }>;
};

const cmyk = { c: true, m: true, y: true, k: true };
const inT = <T>(work: (ctx: Ctx) => Promise<T>) => db.inContext({ tenantId: t.tenantId, userId: t.users.admin.id }, work);
const as = (name: string) => ({ Authorization: `Bearer ${t.users[name].token}` });
const today = () => localToday('Asia/Kolkata');
const daysAgo = (n: number) => new Date(Date.parse(`${today()}T00:00:00Z`) - n * 864e5).toISOString().slice(0, 10);
const flow = () => app.get(OrderFlowService);
const steps = () => app.get(ProcessStepsService);
const STEP_READS = ['printingPlate_read', 'coatingPlate_read', 'dieDrawing_read', 'foils_read', 'emboss_read'];
const READS = ['orderreceivedreport_read', 'salesOrderBooking_read', 'artWork_read', 'jobSheetPreparation_read', 'jobcardgenerate_read', ...STEP_READS];

/**
 * An order; completed: its SOB made (pending); processed: the SOB with this process complete (its ArtWork made);
 * approved: the ArtWork approved by us
 */
const order = async (input: Partial<OrderInput> = {}, sob: SobInput = {}, upTo: 'pending' | 'completed' | 'processed' | 'approved' = 'approved') => inT(async (ctx) => {
  const [o] = await app.get(OrdersService).create(ctx, { plantId: t.ahd, orderModeId: t.mode, clientId: t.client, productId: t.product, quantity: 10000, ...input });
  if (upTo === 'pending') return { order: await app.get(OrdersService).get(ctx, o.id), sobId: '', sobNumber: '', aw: '', awNumber: '' };
  const made = await flow().completeOrder(ctx, o.id);
  await app.get(SobService).update(ctx, made.sob.id, { processSide: 'front', front: { colors: cmyk }, ...sob });
  if (upTo === 'completed') return { order: await app.get(OrdersService).get(ctx, o.id), sobId: made.sob.id, sobNumber: made.sob.number as string, aw: '', awNumber: '' };
  await flow().completeSob(ctx, made.sob.id);
  const aw = (await app.get(DocumentService).flow(ctx, made.sob.id)).find((f) => f.depth === 1 && f.docType === 'AW');
  if (upTo === 'approved') {
    await app.get(ArtworkService).update(ctx, aw?.id as string, { nvz: ['No'] });
    await app.get(ArtworkService).approveInternal(ctx, aw?.id as string, { imageUrl: 'https://files.example/final.jpg' });
  }
  return { order: await app.get(OrdersService).get(ctx, o.id), sobId: made.sob.id, sobNumber: made.sob.number as string, aw: aw?.id as string, awNumber: aw?.label as string };
});
const plan = (rows: JobSheetInput['rows'], extra: Partial<JobSheetInput> = {}) => inT((ctx) => app.get(JobSheetService).create(ctx, {
  // Its press named as typed (case aside); a Vapi sheet names none (the press stands at Ahmedabad, the main plant)
  plantId: t.ahd, paperItemId: t.paper, paperCut: 2, wastage: 100, jobSize: '20 x 30', machineName: (extra.plantId ?? t.ahd) === t.ahd ? 'heidelberg cd 102' : null,
  frontImageUrl: 'https://files.example/front.png', rows, ...extra,
}));
const stepOf = async (sheetId: string, kind: string) => (await inT((ctx) => steps().makeFromSheet(ctx, { jobSheetId: sheetId, kind }))).steps;
const numbers = async (path: string, name = 'sales') => {
  const res = await http().get(path).set(as(name));
  expect(res.status, JSON.stringify(res.body)).toBe(200);
  return (res.body.data.data as { number: string }[]).map((r) => r.number).sort();
};
const rowsOf = async (path: string, name = 'sales') => {
  const res = await http().get(path).set(as(name));
  expect(res.status, JSON.stringify(res.body)).toBe(200);
  return res.body.data as { data: Record<string, unknown>[]; pagination: Record<string, unknown> };
};
const refused = async (path: string, name: string) => {
  const res = await http().get(path).set(as(name));
  return [res.status, res.body.message];
};

beforeAll(async () => {
  ({ app, http } = await startApp());
  owner = new Pool({ connectionString: inject('ownerUrl') });
  db = app.get(DbService);
});
afterAll(async () => { await app.close(); await owner.end(); });

beforeEach(async () => {
  await owner.query(`truncate table ${(await owner.query(`select string_agg(quote_ident(tablename), ', ') as t from pg_tables where schemaname = 'public'`)).rows[0].t} restart identity cascade`);
  const [{ id: tenantId }] = (await owner.query(`insert into tenants (code, name) values ('parth', 'Parth Offset') returning id`)).rows;
  const made = await db.inContext({ tenantId }, async (ctx) => {
    const org = app.get(OrgService);
    const c = await org.createCompany(ctx, { code: 'PARTH', name: 'Parth Offset', gstin: '24AAACP1234A1Z' + gstinCheckChar('24AAACP1234A1Z') });
    const ahd = await org.createPlant(ctx, { companyId: c.id, code: 'AHD', name: 'Ahmedabad' });
    const vapi = await org.createPlant(ctx, { companyId: c.id, code: 'VAPI', name: 'Vapi' });
    const artCard = await app.get(PaperTypesService).create(ctx, { name: 'Art Card' });
    const box = await app.get(CategoriesService).create(ctx, { name: 'Box', paperTypeIds: [artCard.id] });
    const label = await app.get(CategoriesService).create(ctx, { name: 'Label', paperTypeIds: [artCard.id] });
    const mode = await app.get(OrderModesService).create(ctx, { name: 'EMail' });
    const client = await app.get(ClientsService).create(ctx, { name: 'Sun Pharma Ltd', gstin: '27AAPFU0939F1ZV', addresses: [{ kind: 'office', address: '17 B Mahal Industrial Estate', state: 'Maharashtra', city: 'Mumbai', district: 'Mumbai', pincode: '400093' }] });
    const products = app.get(ProductsService);
    const items = app.get(ItemsService);
    return {
      ahd: ahd.id, vapi: vapi.id, mode: mode.id, client: client.id, box: box.id, label: label.id,
      product: (await products.create(ctx, { name: 'Pantop 40 carton', categoryId: box.id, clientId: client.id, gsm: 300, rate: 12.5 })).id,
      product2: (await products.create(ctx, { name: 'Pantop 20 carton', categoryId: box.id, clientId: client.id, gsm: 350, rate: 9 })).id,
      labelProduct: (await products.create(ctx, { name: 'Pantop label', categoryId: label.id, clientId: client.id, gsm: 90, rate: 2 })).id,
      paper: (await items.create(ctx, { itemType: 'paper', attributes: { quality: 'Art Card', gsm: 300, mill: 'ITC', widthIn: 20, lengthIn: 30 } })).id,
      pantone: (await items.create(ctx, { itemType: 'ink', name: 'Pantone 186 C' })).id,
      // The foil the orders name (owner 2026-11-21: a foil from the Foil type master)
      gold: (await app.get(ProcessOptionsService).create(ctx, { kind: 'foil_type', name: 'Gold' })).id,
      dripOff: (await app.get(ProcessOptionsService).create(ctx, { kind: 'coating', name: 'Drip Off', needsPlate: true })).id,
      ajanta: (await app.get(SuppliersService).create(ctx, { name: 'Ajanta Plates', gstRegistrationType: 'unregistered', email: 'patelaryan2707+orders-ajantaplates-in@gmail.com', roles: ['tooling'] })).id,
      machine: (await app.get(MachinesService).create(ctx, { name: 'Heidelberg CD 102', machineType: 'Printing', plateType: 'CTP', plateLengthMm: 790, plateWidthMm: 1030, gripperMm: 10 })).id,
    };
  });
  const hash = await bcrypt.hash('pw', 4);
  const assignments: [string, string[], string | null][] = [
    ['admin', ['*'], null], ['sales', READS, made.ahd], ['vapiSales', READS, made.vapi], ['plates', ['printingPlate_read'], made.ahd], ['outsider', ['dashboard_read'], made.ahd],
  ];
  const users: Record<string, { id: string; token: string }> = {};
  for (const [name, perms, plantId] of assignments) {
    const [{ id: roleId }] = (await owner.query(`insert into roles (tenant_id, name, permissions) values ($1, $2, $3) returning id`, [tenantId, `${name} role`, perms])).rows;
    const [{ id }] = (await owner.query(`insert into users (tenant_id, user_name, name, password_hash) values ($1, $2, $2, $3) returning id`, [tenantId, name, hash])).rows;
    await db.inContext({ tenantId }, (ctx) => app.get(AccessService).assignRole(ctx, { userId: id, roleId, plantId }));
    users[name] = { id, token: (await http().post('/admin/auth/login').send({ userName: name, password: 'pw', company: 'parth' })).body.accessToken };
  }
  t = { tenantId, ...made, users };
});

describe('orders, SOBs and ArtWorks', () => {
  test('their lists by plant and right, search and paging; the downloads with their category and date, the same rows as the list', async () => {
    const a = await order({ poNo: 'PO-7781' }, { referenceId: 'REF-A1' });
    const b = await order({ productId: t.labelProduct, quantity: 2500 }, {}, 'completed');
    const c = await order({ productId: t.product2 }, {}, 'pending');
    await inT((ctx) => app.get(OrdersService).cancel(ctx, c.order.id, 'Client called it off'));
    const v = await order({ plantId: t.vapi }, {}, 'completed');
    await owner.query('update orders_received set order_date = $2 where id = $1', [a.order.id, daysAgo(3)]);

    // Orders received: the plants where the right is held; search, category, paging; the download
    const O = '/admin/orders-received';
    expect(await numbers(O)).toEqual([a.order.number, b.order.number, c.order.number].sort());
    expect(await numbers(O, 'vapiSales')).toEqual([v.order.number]);
    expect(await numbers(O, 'admin')).toEqual([a.order.number, b.order.number, c.order.number, v.order.number].sort());
    expect(await refused(O, 'outsider')).toEqual([403, 'You do not have the right to do this (orderreceivedreport_read)']);
    expect(await refused(`${O}/export`, 'outsider')).toEqual([403, 'You do not have the right to do this (orderreceivedreport_read)']);
    expect(await numbers(`${O}?plantId=${t.vapi}`)).toEqual([]);
    expect(await numbers(`${O}?q=po-7781`)).toEqual([a.order.number]);
    expect(await numbers(`${O}?q=pantop label`)).toEqual([b.order.number]);
    expect(await numbers(`${O}?status=deleted`)).toEqual([c.order.number]);
    expect(await numbers(`${O}?categoryId=${t.label}`)).toEqual([b.order.number]);
    const firstPage = await rowsOf(`${O}?limit=2`);
    expect(firstPage.pagination).toEqual({ total: 3, page: 1, limit: 2, totalPages: 2, hasNextPage: true, hasPrevPage: false });
    expect((await rowsOf(`${O}?limit=2&page=2`)).data.map((r) => r.number)).toEqual([a.order.number]);
    expect(firstPage.data.find((r) => r.id === b.order.id)).toMatchObject({ categoryName: 'Label', clientName: 'Sun Pharma Ltd', productName: 'Pantop label', quantity: 2500 });
    const orders = await expectExportMatchesList(http, O, as('sales'), 'orderReceived');
    expect(orders.cells.find((r) => r[0] === a.order.number)).toEqual([a.order.number, new Date(`${daysAgo(3)}T00:00:00Z`), 'Sun Pharma Ltd', 'Pantop 40 carton', 'PO-7781', 'Box', 10000, 'Complete']);
    await expectExportMatchesList(http, `${O}?status=cancelled`, as('admin'), 'orderReceived');
    await expectExportMatchesList(http, `${O}?fromDate=${today()}&categoryId=${t.box}`, as('admin'), 'orderReceived');
    // Its tab counts (owner decision 2026-10-31): the list's own query, plants and right; each tab as the list gives it
    expect(await expectCountsMatchList(http, O, as('sales'), { tabs: ORDER_TABS })).toEqual({ total: 3, byStatus: { pending: 0, complete: 2, closed: 0, cancelled: 1 }, views: {} });
    expect(await expectCountsMatchList(http, O, as('admin'), { tabs: ORDER_TABS })).toMatchObject({ total: 4 });
    expect(await expectCountsMatchList(http, O, as('vapiSales'), { tabs: ORDER_TABS })).toMatchObject({ total: 1, byStatus: { complete: 1 } });
    await expectCountsMatchList(http, `${O}?categoryId=${t.box}&q=pantop&status=pending`, as('sales'), { tabs: ORDER_TABS });
    expect(await refused(`${O}/counts`, 'outsider')).toEqual([403, 'You do not have the right to do this (orderreceivedreport_read)']);

    // SOBs: made on, its category; the reference id kept for the reports
    const S = '/admin/sales-order-bookings';
    expect(await numbers(S)).toEqual([a.sobNumber, b.sobNumber].sort());
    expect(await numbers(`${S}?status=completed`)).toEqual([a.sobNumber]);
    expect(await numbers(S, 'vapiSales')).toEqual([v.sobNumber]);
    expect(await numbers(`${S}?q=${b.order.number}`)).toEqual([b.sobNumber]);
    expect(await numbers(`${S}?status=pending`)).toEqual([b.sobNumber]);
    expect(await refused(S, 'outsider')).toEqual([403, 'You do not have the right to do this (salesOrderBooking_read)']);
    expect((await rowsOf(S)).data.find((r) => r.id === a.sobId)).toMatchObject({ categoryName: 'Box', referenceId: 'REF-A1', createdOn: today(), orderNumber: a.order.number });
    const sobs = await expectExportMatchesList(http, S, as('sales'), 'salesOrderBooking');
    expect(sobs.cells.find((r) => r[0] === b.sobNumber)).toEqual([b.sobNumber, b.order.number, new Date(`${today()}T00:00:00Z`), 'Sun Pharma Ltd', 'Pantop label', 'Label', 2500, 'Pending']);
    await expectExportMatchesList(http, `${S}?status=completed`, as('admin'), 'salesOrderBooking');
    expect(await expectCountsMatchList(http, S, as('sales'), { tabs: SOB_TABS })).toEqual({ total: 2, byStatus: { pending: 1, pending_approval: 0, complete: 1, cancelled: 0 }, views: {} });
    await expectCountsMatchList(http, `${S}?clientId=${t.client}&fromDate=${today()}`, as('admin'), { tabs: SOB_TABS });
    expect(await refused(`${S}/counts`, 'outsider')).toEqual([403, 'You do not have the right to do this (salesOrderBooking_read)']);

    // ArtWorks
    const A = '/admin/art-work';
    const p = await order({ productId: t.product2 }, {}, 'processed');
    expect(await numbers(A)).toEqual([a.awNumber, p.awNumber].sort());
    expect(await numbers(A, 'vapiSales')).toEqual([]);
    expect(await numbers(`${A}?status=pending`)).toEqual([p.awNumber]);
    expect(await numbers(`${A}?status=approved`)).toEqual([a.awNumber]);
    expect(await numbers(`${A}?q=${a.sobNumber}`)).toEqual([a.awNumber]);
    expect(await refused(`${A}/export`, 'outsider')).toEqual([403, 'You do not have the right to do this (artWork_read)']);
    const aws = await expectExportMatchesList(http, A, as('sales'), 'artWork');
    expect(aws.cells.find((r) => r[0] === a.awNumber)).toEqual([a.awNumber, a.sobNumber, new Date(`${today()}T00:00:00Z`), 'Sun Pharma Ltd', 'Pantop 40 carton', 'Box', 10000, 'Approved']);
    await expectExportMatchesList(http, `${A}?status=pending,approved&clientId=${t.client}`, as('admin'), 'artWork');
    expect(await expectCountsMatchList(http, A, as('sales'), { tabs: ARTWORK_TABS })).toEqual({
      total: 2, byStatus: { pending: 1, approval_pending: 0, approved: 1, correction_required: 0, rejected: 0, cancelled: 0 }, views: {},
    });
    expect((await expectCountsMatchList(http, A, as('vapiSales'), { tabs: ARTWORK_TABS })).total).toBe(0);
  });
});

describe('Job Sheets, Job Cards and process steps', () => {
  test('their lists by plant and right; the Job Sheet, Job Card and five process reports\' downloads with the columns they showed, the same rows as the list', async () => {
    const a = await order({ poNo: 'PO-7781' }, { referenceId: 'REF-A1', processSide: 'both', front: { colors: { ...cmyk, pantone: true }, pantoneInkIds: [t.pantone], foils: true, foilsDetails: ['Gold'] }, back: { colors: { k: true }, coatingIds: [t.dripOff] }, dieCut: true, emboss: true });
    const b = await order({ productId: t.product2, poNo: 'PO-9902' }, { referenceId: 'REF-B2' });
    const pendingAw = await order({ productId: t.labelProduct }, {}, 'processed');
    const sheet = await plan([{ artworkId: a.aw, ups: 4, productionQty: 10000 }, { artworkId: b.aw, ups: 2, productionQty: 10000 }]);
    const waiting = await plan([{ artworkId: pendingAw.aw, ups: 8, productionQty: 10000 }]);
    const [plate] = await stepOf(sheet.id, 'printing_plate');
    const [coating] = await stepOf(sheet.id, 'coating_plate');
    const [die] = await stepOf(sheet.id, 'die_drawing');
    const [foils] = await stepOf(sheet.id, 'foils');
    const [emboss] = await stepOf(sheet.id, 'emboss');
    await inT((ctx) => steps().update(ctx, plate.id, { details: { extras: [{ date: today(), side: 'front', colour: 'k', reason: 'Scratched on press' }] }, reason: 'black redone' }));
    await inT((ctx) => steps().update(ctx, coating.id, { details: { colourCode: 'y', extras: [{ date: today(), count: 2, reason: 'Plate cracked' }] }, reason: 'two more' }));
    // The die drawing sent, answered by the vendor and approved by the designer
    const sent = await inT((ctx) => steps().send(ctx, die.id, { supplierId: t.ajanta, sendToVendor: true, fileUrl: 'https://files.example/die.pdf' }));
    const token = (sent.links.find((l: SentLink) => l.kind === 'vendor') as SentLink).linkPath.split('/').at(-1) as string;
    expect((await http().post(`/api/public/process-step/parth/${token}/response`).send({ answer: 'ready', message: 'Die drawing attached' })).status).toBe(200);
    await inT((ctx) => steps().review(ctx, die.id, { action: 'Approved' }));
    const complete = await inT((ctx) => app.get(JobSheetService).complete(ctx, sheet.id, NO_PDF));
    await inT((ctx) => gangApproved(ctx, app.get(DocumentService), complete));
    const card = await inT((ctx) => app.get(JobCardService).generate(ctx, { jobSheetId: sheet.id }));
    const vapiOrder = await order({ plantId: t.vapi }, {});
    const vapiSheet = await plan([{ artworkId: vapiOrder.aw, ups: 4, productionQty: 10000 }], { plantId: t.vapi });

    // Job Sheets: its ArtWorks and SOBs, approved of all, a Job Card made
    const JS = '/admin/job-sheets';
    expect(await numbers(JS)).toEqual([sheet.number, waiting.number].sort());
    expect(await numbers(JS, 'vapiSales')).toEqual([vapiSheet.number]);
    expect(await numbers(`${JS}?status=completed`)).toEqual([sheet.number]);
    expect(await numbers(`${JS}?orderId=${pendingAw.order.id}`)).toEqual([waiting.number]);
    expect(await refused(JS, 'plates')).toEqual([403, 'You do not have the right to do this (jobSheetPreparation_read)']);
    const sheetRows = (await rowsOf(JS)).data;
    expect(sheetRows.find((r) => r.id === sheet.id)).toMatchObject({ artworkNumbers: [a.awNumber, b.awNumber], sobNumbers: [a.sobNumber, b.sobNumber].sort(), artworkStatus: '2/2', jobCardFlag: 'Done', createdOn: today() });
    expect(sheetRows.find((r) => r.id === waiting.id)).toMatchObject({ artworkNumbers: [pendingAw.awNumber], artworkStatus: '0/1', jobCardFlag: 'Pending' });
    const js = await expectExportMatchesList(http, JS, as('sales'), 'jobSheet');
    expect(js.cells.find((r) => r[0] === sheet.number)).toEqual([sheet.number, new Date(`${today()}T00:00:00Z`), `${a.awNumber}, ${b.awNumber}`, [a.sobNumber, b.sobNumber].sort().join(', '), '2/2', 'Complete', 'Done']);
    await expectExportMatchesList(http, `${JS}?status=pending`, as('admin'), 'jobSheet');
    expect(await expectCountsMatchList(http, JS, as('sales'), { tabs: JOB_SHEET_TABS, views: ['complete_no_card', 'card_made'] })).toEqual({ total: 2, byStatus: { pending: 1, complete: 1, cancelled: 0 }, views: { complete_no_card: 0, card_made: 1 } });
    expect(await expectCountsMatchList(http, JS, as('admin'), { tabs: JOB_SHEET_TABS, views: ['complete_no_card', 'card_made'] })).toMatchObject({ total: 3, byStatus: { pending: 2 } });
    expect(await refused(`${JS}/counts`, 'plates')).toEqual([403, 'You do not have the right to do this (jobSheetPreparation_read)']);

    // Job Cards: the SOBs as the card keeps them, their reference ids, the orders' categories and GSMs
    const JC = '/admin/job-cards';
    expect(await numbers(JC)).toEqual([card.number]);
    expect(await numbers(JC, 'vapiSales')).toEqual([]);
    expect(await numbers(`${JC}?q=${b.order.number}`)).toEqual([card.number]);
    expect((await rowsOf(JC)).data[0]).toMatchObject({ sobNumbers: [a.sobNumber, b.sobNumber].sort(), referenceIds: ['REF-A1', 'REF-B2'], categoryNames: ['Box'], gsms: [300, 350], createdOn: today() });
    const jc = await expectExportMatchesList(http, JC, as('sales'), 'jobCard');
    expect(jc.cells[0]).toEqual([card.number, new Date(`${today()}T00:00:00Z`), [a.sobNumber, b.sobNumber].sort().join(', '), 'REF-A1, REF-B2', 'Box', 'Art Card - 300 GSM - ITC', '300, 350', 'Open']);
    await expectExportMatchesList(http, `${JC}?status=cancelled`, as('admin'), 'jobCard');
    expect(await expectCountsMatchList(http, JC, as('sales'), { tabs: JOB_CARD_TABS })).toEqual({ total: 1, byStatus: { open: 1, not_started: 0, in_process: 0, stopped: 0, completed: 0, closed: 0, cancelled: 0 }, views: {} });
    expect((await expectCountsMatchList(http, JC, as('vapiSales'), { tabs: JOB_CARD_TABS })).total).toBe(0);

    // Process steps: each kind's report download; several kinds at once in one sheet; each kind for the plants of its right
    const P = '/admin/process-steps';
    expect(await numbers(P)).toEqual([plate.number, coating.number, die.number, foils.number, emboss.number].sort());
    expect(await numbers(P, 'plates')).toEqual([plate.number]);
    // Paging (newest first), search, the report tabs' words
    expect((await rowsOf(`${P}?limit=2&page=3`)).pagination).toEqual({ total: 5, page: 3, limit: 2, totalPages: 3, hasNextPage: false, hasPrevPage: true });
    expect((await rowsOf(`${P}?limit=2&page=3`)).data.map((r) => r.number)).toEqual([plate.number]);
    expect(await numbers(`${P}?q=ajanta`)).toEqual([die.number]);
    expect(await numbers(`${P}?status=completed`)).toEqual([]);
    expect(await numbers(`${P}?kind=die_drawing&status=approved&sentFrom=${today()}&sentTo=${today()}`)).toEqual([die.number]);
    expect((await rowsOf(`${JS}?limit=1&page=2`)).data.map((r) => r.number)).toEqual([sheet.number]);
    expect(await numbers(P, 'vapiSales')).toEqual([]);
    expect(await refused(`${P}?kind=foils`, 'plates')).toEqual([403, 'You do not have the right to do this (foils_read)']);
    expect(await refused(`${P}/export?kind=foils`, 'plates')).toEqual([403, 'You do not have the right to do this (foils_read)']);
    const stepRows = (await rowsOf(P)).data;
    const rowOf = (id: string) => stepRows.find((r) => r.id === id);
    // A step of the whole sheet names only the artworks on it that need it, their SOBs and orders (owner decision
    // 2026-10-31): both print; only A has Drip Off and is die cut
    expect(rowOf(plate.id)).toMatchObject({
      plateSize: '790 x 1030', extraPlates: 1, totalPlates: 7, frontColours: ['C', 'M', 'Y', 'K', 'Pantone 186 C'], backColours: ['K'], extraReasons: ['Scratched on press'], referenceIds: ['REF-A1', 'REF-B2'],
      poNumbers: ['PO-7781', 'PO-9902'], artworkNumbers: [a.awNumber, b.awNumber], sobNumbers: [a.sobNumber, b.sobNumber], orderNumbers: [a.order.number, b.order.number],
    });
    expect(rowOf(coating.id)).toMatchObject({
      extraPlates: 2, totalPlates: 3, colour: 'Y', extraReasons: ['Plate cracked'], frontColours: [], referenceIds: ['REF-A1'], poNumbers: ['PO-7781'], productNames: ['Pantop 40 carton'],
      artworkNumbers: [a.awNumber], sobNumbers: [a.sobNumber], orderNumbers: [a.order.number], drawingType: null,
    });
    expect(rowOf(die.id)).toMatchObject({
      status: 'approved', jobSize: '20 x 30', firstSentOn: today(), approvedOn: today(), drawingType: 'auto', referenceIds: ['REF-A1'], poNumbers: ['PO-7781'], productNames: ['Pantop 40 carton'],
      artworkNumbers: [a.awNumber], sobNumbers: [a.sobNumber], orderNumbers: [a.order.number],
    });
    expect(rowOf(foils.id)).toMatchObject({
      artworkNumber: a.awNumber, referenceIds: ['REF-A1'], poNumbers: ['PO-7781'], productNames: ['Pantop 40 carton'], extraPlates: null, colour: null, artworkNumbers: [a.awNumber], sobNumbers: [a.sobNumber],
      orderNumbers: [a.order.number],
    });
    const plates = await expectExportMatchesList(http, `${P}?kind=printing_plate`, as('sales'), 'printingPlate');
    expect(plates.cells).toEqual([[sheet.number, new Date(`${today()}T00:00:00Z`), '790 x 1030', 1, 7, 'C, M, Y, K, Pantone 186 C', 'K', 'Scratched on press', 'Pending']]);
    const coatings = await expectExportMatchesList(http, `${P}?kind=coating_plate`, as('sales'), 'coatingPlate');
    expect(coatings.cells).toEqual([[sheet.number, new Date(`${today()}T00:00:00Z`), '790 x 1030', 2, 3, 'Y', 'Plate cracked', 'Pending']]);
    const dies = await expectExportMatchesList(http, `${P}?kind=die_drawing&sentFrom=${today()}`, as('sales'), 'dieDrawing');
    // A step of the sheet (plates, die drawing): only the SOBs on the sheet that need it (only A is die cut); its type and
    // its status in the download's words (a die drawing approved or done is "Complete")
    expect(dies.cells).toEqual([['REF-A1', sheet.number, '20 x 30', new Date(`${today()}T00:00:00Z`), new Date(`${today()}T00:00:00Z`), 'Auto', 'Complete']]);
    const foilRows = await expectExportMatchesList(http, `${P}?kind=foils`, as('sales'), 'foils');
    expect(foilRows.cells).toEqual([['REF-A1', a.awNumber, sheet.number, 'PO-7781', new Date(`${today()}T00:00:00Z`), 'Pantop 40 carton', 'Pending']]);
    await expectExportMatchesList(http, `${P}?kind=emboss&status=pending`, as('sales'), 'emboss');
    await expectExportMatchesList(http, P, as('sales'), 'processSteps');
    await expectExportMatchesList(http, `${P}?status=cancelled`, as('admin'), 'processSteps');
    // The counts per status: every kind the user reads, or one kind; each kind for the plants of its right
    expect(await expectCountsMatchList(http, P, as('sales'), { tabs: STEP_TABS })).toEqual({
      total: 5, byStatus: { pending: 4, sent: 0, viewed: 0, responded: 0, correction_required: 0, rejected: 0, approved: 1, done: 0, reused: 0, cancelled: 0 }, views: {},
    });
    expect((await expectCountsMatchList(http, `${P}?kind=die_drawing`, as('sales'), { tabs: STEP_TABS })).byStatus).toMatchObject({ approved: 1, pending: 0 });
    expect((await expectCountsMatchList(http, P, as('plates'), { tabs: STEP_TABS })).total).toBe(1);
    expect((await expectCountsMatchList(http, P, as('vapiSales'), { tabs: STEP_TABS })).total).toBe(0);
    expect(await refused(`${P}/counts?kind=foils`, 'plates')).toEqual([403, 'You do not have the right to do this (foils_read)']);
    expect(await refused(`${P}/counts`, 'outsider')).toEqual([403, 'You do not have the right to do this (printingPlate_read)']);
  });
});
