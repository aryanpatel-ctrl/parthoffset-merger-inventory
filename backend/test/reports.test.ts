/**
 * Production reports on the database, through their routes: the Pending Qty report (orders with a live SOB, the Job
 * Sheets planning them as a running balance, per batch; the active view and the history; the current page's filters
 * and search; Set to 0 only on the latest sheet, with a reason, the pending the person saw, and its own right for the
 * sheet's plant); Product-Wise Progress from the document flow (each stage, the summary, the filters, the detail
 * page) and the Job Card track; the document lists with the old report pages' filters (dates, statuses with the
 * report tabs' words, cancelled for Cancelled Records, client / category / paper ids); every route's right.
 */
import type { INestApplication } from '@nestjs/common';
import bcrypt from 'bcryptjs';
import { Pool } from 'pg';
import { afterAll, beforeAll, beforeEach, describe, expect, inject, test } from 'vitest';
import { AccessService } from '../src/core/authz/access.service';
import { OrgService } from '../src/core/org/org.service';
import { DocumentService } from '../src/core/documents/documents.service';
import { gstinCheckChar } from '../src/core/tax/gstin';
import { Ctx, DbService } from '../src/db/db.service';
import { ArtworkService } from '../src/modules/artwork/artwork.service';
import { DispatchService } from '../src/modules/dispatch/dispatch.service';
import { localToday } from '../src/common/local-dates';
import { CategoriesService } from '../src/modules/masters/categories.service';
import { ClientsService } from '../src/modules/masters/clients.service';
import { ItemsService } from '../src/modules/masters/items.service';
import { OrderModesService } from '../src/modules/masters/order-modes.service';
import { PaperTypesService } from '../src/modules/masters/paper-types.service';
import { ProductsService } from '../src/modules/masters/products.service';
import { ReasonsService } from '../src/modules/masters/reasons.service';
import { ProcessStepsService } from '../src/modules/process-steps/process-steps.service';
import { JobCardService } from '../src/modules/production/job-card.service';
import { jobComplete } from './fixtures/jobs';
import { FinishedGoodsOpeningService } from '../src/modules/manufacturing/fg-opening.service';
import { JobSheetInput, JobSheetService } from '../src/modules/production/job-sheet.service';
import { OrderFlowService } from '../src/modules/sales/order-flow.service';
import { OrderInput, OrdersService } from '../src/modules/sales/orders.service';
import { SobService } from '../src/modules/sales/sob.service';
import { XLSX_MIME } from '../src/integration/excel/xlsx';
import { download, readSheet } from './fixtures/list-export';
import { startApp } from './helpers';
import { allowInvariantBreaks } from './invariants';

// An order is cancelled straight in the database (its SOB left as it is) to see the reports leave it out
allowInvariantBreaks(['cancel-guard'], 'orders cancelled by SQL to test that the reports hide them');

/** These sheets have no imposed PDF: completed with the reason, their inks estimated from the sheets (JobSheetService.complete) */
const NO_PDF = { withoutPdfReason: 'No PDF in this test: inks estimated' };

let app: INestApplication;
let http: Awaited<ReturnType<typeof startApp>>['http'];
let owner: Pool;
let db: DbService;
let t: {
  tenantId: string; companyId: string; ahd: string; vapi: string; mode: string; client: string; client2: string; product: string; product2: string; product3: string; productOther: string;
  box: string; label: string; artCard: string; duplex: string; paper: string; users: Record<string, { id: string; token: string }>;
};

const gstin = (first14: string) => first14 + gstinCheckChar(first14);
const inT = <T>(work: (ctx: Ctx) => Promise<T>, name = 'admin') => db.inContext({ tenantId: t.tenantId, userId: t.users[name].id }, work);
const as = (name: string) => ({ Authorization: `Bearer ${t.users[name].token}` });
const today = () => localToday('Asia/Kolkata');
const daysAgo = (n: number) => new Date(Date.parse(`${today()}T00:00:00Z`) - n * 864e5).toISOString().slice(0, 10);
const sheets = () => app.get(JobSheetService);
const flow = () => app.get(OrderFlowService);
const owners = (sql: string, params: unknown[] = []) => owner.query(sql, params);

/**
 * An order (pending); completed: its SOB; processed: the SOB complete (its ArtWork made); approved: the ArtWork
 * approved by us. An order date further back than a new order may have is set afterwards (an order taken earlier)
 */
const order = async ({ orderDate, ...input }: Partial<OrderInput> = {}, upTo: 'pending' | 'completed' | 'processed' | 'approved' = 'approved', plantId?: string) => {
  const made = await made_(input, upTo, plantId);
  if (orderDate) {
    await owners('update orders_received set order_date = $2 where id = $1', [made.order.id, orderDate]);
    made.order.orderDate = orderDate;
  }
  return made;
};
const made_ = (input: Partial<OrderInput>, upTo: string, plantId?: string) => inT(async (ctx) => {
  const paperTypeId = input.productId === t.product2 ? t.duplex : t.artCard;
  const [o] = await app.get(OrdersService).create(ctx, { plantId: plantId ?? t.ahd, orderModeId: t.mode, clientId: t.client, productId: t.product, quantity: 10000, paperTypeId, ...input });
  if (upTo === 'pending') return { order: await app.get(OrdersService).get(ctx, o.id), sob: null as unknown as string, aw: null as unknown as string };
  const { sob } = await flow().completeOrder(ctx, o.id);
  if (upTo === 'completed') return { order: await app.get(OrdersService).get(ctx, o.id), sob: sob.id, aw: null as unknown as string };
  await app.get(SobService).update(ctx, sob.id, { processSide: 'front', front: { colors: { c: true, m: true, y: true, k: true, pantone: false } } });
  await flow().completeSob(ctx, sob.id);
  const aw = (await app.get(DocumentService).flow(ctx, sob.id)).find((f) => f.depth === 1 && f.docType === 'AW')?.id as string;
  if (upTo === 'approved') {
    await app.get(ArtworkService).update(ctx, aw, { nvz: ['No'] });
    await app.get(ArtworkService).approveInternal(ctx, aw, { imageUrl: 'https://files.example/final.jpg' });
  }
  return { order: await app.get(OrdersService).get(ctx, o.id), sob: sob.id, aw };
});
const sheetInput = (rows: JobSheetInput['rows'], plantId?: string): JobSheetInput => ({
  plantId: plantId ?? t.ahd, paperItemId: t.paper, paperCut: 2, wastage: 100, frontImageUrl: 'https://files.example/front.png', rows,
});
const plan = (rows: JobSheetInput['rows'], plantId?: string) => inT((ctx) => sheets().create(ctx, sheetInput(rows, plantId)));
const complete = (sheetId: string) => inT((ctx) => sheets().complete(ctx, sheetId, NO_PDF));
const card = (sheetId: string) => inT((ctx) => app.get(JobCardService).generate(ctx, { jobSheetId: sheetId }));
const pendingRows = async (query = '', name = 'admin') => {
  const res = await http().get(`/admin/reports/pending-qty${query}`).set(as(name));
  expect(res.status).toBe(200);
  return res.body;
};
const setZero = (body: Record<string, unknown>, name = 'closer') => http().post('/admin/reports/pending-qty/set-pending-zero').set(as(name)).send(body);
/** A report's download: its file name, sheet, headings and rows (each cell's value) */
const sheetOf = async (path: string, name = 'admin') => {
  const file = await download(http, path, as(name));
  expect(file.status, String(file.body)).toBe(200);
  expect(file.headers['content-type']).toBe(XLSX_MIME);
  return { disposition: file.headers['content-disposition'], ...(await readSheet(file.body as Buffer)) };
};
const day = (d: string) => new Date(`${d}T00:00:00Z`);
const PENDING_HEADINGS = ['Date', 'Product Name', 'PO NO.', 'Artwork No', 'SOB ID', 'Batch No.', 'Client', 'Category', 'Paper Type', 'Job Card No.', 'Order Qty', 'Prod. Qty', 'Pending Qty'];
const progress = async (query = '', name = 'admin') => {
  const res = await http().get(`/admin/reports/product-progress${query}`).set(as(name));
  expect(res.status).toBe(200);
  return res.body;
};

beforeAll(async () => {
  ({ app, http } = await startApp());
  owner = new Pool({ connectionString: inject('ownerUrl') });
  db = app.get(DbService);
});
afterAll(async () => { await app.close(); await owner.end(); });

beforeEach(async () => {
  await owners(`truncate table ${(await owners(`select string_agg(quote_ident(tablename), ', ') as t from pg_tables where schemaname = 'public'`)).rows[0].t} restart identity cascade`);
  const [{ id: tenantId }] = (await owners(`insert into tenants (code, name) values ('parth', 'Parth Offset') returning id`)).rows;
  const made = await db.inContext({ tenantId }, async (ctx) => {
    const org = app.get(OrgService);
    const c = await org.createCompany(ctx, { code: 'PARTH', name: 'Parth Offset', gstin: gstin('24AAACP1234A1Z') });
    const ahd = await org.createPlant(ctx, { companyId: c.id, code: 'AHD', name: 'Ahmedabad' });
    const vapi = await org.createPlant(ctx, { companyId: c.id, code: 'VAPI', name: 'Vapi' });
    const artCard = await app.get(PaperTypesService).create(ctx, { name: 'Art Card' });
    const duplex = await app.get(PaperTypesService).create(ctx, { name: 'Duplex Board' });
    const box = await app.get(CategoriesService).create(ctx, { name: 'Box', paperTypeIds: [artCard.id, duplex.id] });
    const label = await app.get(CategoriesService).create(ctx, { name: 'Label', paperTypeIds: [artCard.id] });
    const mode = await app.get(OrderModesService).create(ctx, { name: 'EMail' });
    const office = { kind: 'office', address: '17 B Mahal Industrial Estate', state: 'Maharashtra', city: 'Mumbai', district: 'Mumbai', pincode: '400093' };
    const client = await app.get(ClientsService).create(ctx, { name: 'Sun Pharma Ltd', gstin: '27AAPFU0939F1ZV', addresses: [office] });
    const client2 = await app.get(ClientsService).create(ctx, { name: 'Zydus Lifesciences', gstin: gstin('24AABCZ1234C1Z'), addresses: [{ ...office, state: 'Gujarat', city: 'Ahmedabad', district: 'Ahmedabad', pincode: '380015' }] });
    const products = app.get(ProductsService);
    return {
      companyId: c.id, ahd: ahd.id, vapi: vapi.id, mode: mode.id, client: client.id, client2: client2.id, box: box.id, label: label.id, artCard: artCard.id, duplex: duplex.id,
      product: (await products.create(ctx, { name: 'Pantop 40 carton', categoryId: box.id, clientId: client.id, gsm: 300, rate: 12.5 })).id,
      product2: (await products.create(ctx, { name: 'Pantop 20 carton', categoryId: box.id, clientId: client.id, gsm: 350, rate: 9 })).id,
      product3: (await products.create(ctx, { name: 'Pantop label', categoryId: label.id, clientId: client.id, gsm: 90, rate: 2 })).id,
      productOther: (await products.create(ctx, { name: 'Glycomet carton', categoryId: box.id, clientId: client2.id, gsm: 300, rate: 11 })).id,
      paper: (await app.get(ItemsService).create(ctx, { itemType: 'paper', attributes: { quality: 'Art Card', gsm: 300, mill: 'ITC', widthIn: 20, lengthIn: 30 } })).id,
    };
  });
  const hash = await bcrypt.hash('pw', 4);
  const role = async (name: string, perms: string[]) => (await owners(`insert into roles (tenant_id, name, permissions) values ($1, $2, $3) returning id`, [tenantId, name, perms])).rows[0].id;
  const assignments: [string, string[], string | null][] = [
    ['admin', ['*'], null],
    ['reader', ['pendingQty_read'], made.ahd],
    ['designer', ['artWork_read'], made.ahd],
    ['closer', ['pendingQty_read', 'pendingQty_update'], made.ahd],
    ['vapiCloser', ['pendingQty_read', 'pendingQty_update', 'productWiseProgress_read'], made.vapi],
    ['manager', ['productWiseProgress_read'], made.ahd],
    ['sales', ['orderreceivedreport_read', 'salesOrderBooking_read', 'artWork_read', 'jobSheetPreparation_read', 'jobcardgenerate_read', 'printingPlate_read'], made.ahd],
  ];
  const users: Record<string, { id: string; token: string }> = {};
  for (const [name, perms, plantId] of assignments) {
    const roleId = await role(`${name} role`, perms);
    const [{ id }] = (await owners(`insert into users (tenant_id, user_name, name, password_hash) values ($1, $2, $3, $4) returning id`, [tenantId, name, `${name[0].toUpperCase()}${name.slice(1)} Shah`, hash])).rows;
    await db.inContext({ tenantId }, (ctx) => app.get(AccessService).assignRole(ctx, { userId: id, roleId, plantId }));
    users[name] = { id, token: (await http().post('/admin/auth/login').send({ userName: name, password: 'pw', company: 'parth' })).body.accessToken };
  }
  t = { tenantId, ...made, users };
});

describe('Pending Qty', () => {
  test('orders with a live SOB, their Job Sheets as a running balance; Set to 0 only on the latest sheet, then the order leaves the active view for the history', async () => {
    const a = await order({ poNo: 'PO-7781' });
    await order({}, 'pending');
    const unplanned = await order({ productId: t.product2, quantity: 5000 });
    const s1 = await plan([{ artworkId: a.aw, ups: 4, productionQty: 6000 }]);
    const s2 = await plan([{ artworkId: a.aw, ups: 4, productionQty: 3500 }]);
    await complete(s1.id);
    const jc = await card(s1.id);

    const page = await pendingRows();
    expect(page).toMatchObject({ status: true, message: 'Pending quantity report fetched successfully', pagination: { total: 2, page: 1, limit: 10, totalPages: 1 } });
    const row = page.data.find((r: { orderId: string }) => r.orderId === a.order.id);
    expect(row).toMatchObject({
      orderNo: a.order.number, poNo: 'PO-7781', productName: 'Pantop 40 carton', clientName: 'Sun Pharma Ltd', categoryName: 'Box', paperTypeName: 'Art Card',
      orderQty: 10000, productionQty: 9500, pendingQuantity: 500, pendingQtyDisplay: '-500', pendingQtyTotal: 500, exceedQtyTotal: 0, canClosePendingQty: true, jobSheetId: s2.id,
      jobCardNo: jc.number, isOrderGrouped: false,
    });
    expect(row.batches.map((l: Record<string, unknown>) => [l.jobSheetNumber, l.orderQty, l.productionQty, l.pendingQuantity, l.canClosePendingQty, l.jobCardNo])).toEqual([
      [s1.number, 10000, 6000, 4000, false, jc.number], [s2.number, 4000, 3500, 500, true, '-'],
    ]);
    // An order on no Job Sheet: all of it pending; an order still pending (no SOB): not in the report
    expect(page.data.find((r: { orderId: string }) => r.orderId === unplanned.order.id)).toMatchObject({ pendingQuantity: 5000, canClosePendingQty: false, batches: [] });

    // The download (the current app's PendingQtyReport.xlsx): every order of the report, in its order; an order with
    // more than one entry: its row, then each entry's (what was left before it, what it counts, what is left after)
    const file = await sheetOf('/admin/reports/pending-qty/export?limit=1');
    expect([file.disposition, file.name, file.header]).toEqual(['attachment; filename="PendingQtyReport.xlsx"', 'Pending Qty Report', PENDING_HEADINGS]);
    const head = (r: Record<string, unknown>) => [day(r.date as string), r.productName, r.poNo, r.artworkNumber, r.sobNo];
    const aRow = page.data.find((r: { orderId: string }) => r.orderId === a.order.id);
    const uRow = page.data.find((r: { orderId: string }) => r.orderId === unplanned.order.id);
    const rowsOfA = [
      [...head(aRow), '-', 'Sun Pharma Ltd', 'Box', 'Art Card', jc.number, 10000, 9500, '-500'],
      [...head(aRow), '-', 'Sun Pharma Ltd', 'Box', 'Art Card', jc.number, 10000, 6000, '-4000'],
      [...head(aRow), '-', 'Sun Pharma Ltd', 'Box', 'Art Card', '-', 4000, 3500, '-500'],
    ];
    const rowsOfU = [[...head(uRow), '-', 'Sun Pharma Ltd', 'Box', 'Duplex Board', '-', 5000, 0, '-5000']];
    expect(file.rows).toEqual(page.data[0].orderId === a.order.id ? [...rowsOfA, ...rowsOfU] : [...rowsOfU, ...rowsOfA]);
    // Its right, as the report's
    expect((await http().get('/admin/reports/pending-qty/export').set(as('manager'))).body).toEqual({ status: false, message: 'You do not have the right to do this (artWork_read or pendingQty_read or pendingQtyReportUpdated_read)' });

    // Only on the latest sheet; a reason (the current page's list) and the pending the person saw
    expect((await setZero({ jobSheetId: s1.id, orderId: a.order.id, setToZeroReason: 'Production Adjustment' })).body).toEqual({ status: false, message: `Set the pending of ${a.order.number} to 0 on ${s2.number}, its latest Job Sheet` });
    expect((await setZero({ jobSheetId: s2.id, orderId: a.order.id })).body.message).toBe('Please select a reason.');
    expect((await setZero({ jobSheetId: s2.id, orderId: a.order.id, setToZeroReason: 'Other', setToZeroReasonText: ' ' })).body.message).toBe('Please enter a reason.');
    expect((await setZero({ jobSheetId: s2.id, orderId: a.order.id, setToZeroReason: 'Over Quantity Printed Mistake' })).body.message).toBe('Please select a user.');
    // The reasons are the Reasons master's (owner 2026-11-21: was a list in the code): one not there is refused; one the
    // company adds that names who asks for the user, one that needs a note for its text, by its words or its code
    expect((await setZero({ jobSheetId: s2.id, orderId: a.order.id, setToZeroReason: 'Machine broke' })).body.message)
      .toBe('The reason is one of: Over Quantity Printed Mistake, Production Adjustment, Material / Operational Loss, System Migration, Testing, Other (Master › Reasons › Pending quantity set to 0)');
    await inT((ctx) => app.get(ReasonsService).create(ctx, { kind: 'order_close', code: 'SHORT_RUN', label: 'Short run on press', needsPerson: true }));
    await inT((ctx) => app.get(ReasonsService).create(ctx, { kind: 'order_close', code: 'CLIENT_OK', label: 'Client accepted less', needsNote: true }));
    expect((await setZero({ jobSheetId: s2.id, orderId: a.order.id, setToZeroReason: 'short run on press' })).body.message).toBe('Please select a user.');
    expect((await setZero({ jobSheetId: s2.id, orderId: a.order.id, setToZeroReason: 'CLIENT_OK' })).body.message).toBe('Please enter a reason.');
    expect((await setZero({ jobSheetId: s2.id, orderId: a.order.id, setToZeroReason: 'Testing', previousPendingQty: 400 })).body.message)
      .toMatch(/is now 500 \(not 400\)/);
    expect((await setZero({ jobSheetId: s2.id, orderId: a.order.id, setToZeroReason: 'Testing', previousPendingQty: 400 })).body.message)
      .toBe(`The pending quantity of ${a.order.number} is now 500 (not 400): look at it again before setting it to 0`);
    // Without orderId (the current page sends the sheet and the row's SOB number): the sheet's order with that SOB, or its only order
    const sobNo = (await owners('select number from documents where id = $1', [a.sob])).rows[0].number;
    for (const named of [{ sobNo }, { sobNo: '-' }, {}]) {
      expect((await setZero({ jobSheetId: s2.id, ...named, setToZeroReason: 'Testing', previousPendingQty: 400 })).body.message)
        .toBe(`The pending quantity of ${a.order.number} is now 500 (not 400): look at it again before setting it to 0`);
    }
    expect((await setZero({ jobSheetId: s2.id, sobNo: 'SOB-NONE', setToZeroReason: 'Testing' })).body).toEqual({ status: false, message: 'Matching row not found in the job sheet.' });
    // Its own right, for the sheet's plant (the current app: Super Admin only)
    expect((await setZero({ jobSheetId: s2.id, orderId: a.order.id, setToZeroReason: 'Testing' }, 'reader')).status).toBe(403);
    expect((await setZero({ jobSheetId: s2.id, orderId: a.order.id, setToZeroReason: 'Testing' }, 'vapiCloser')).body.message).toMatch(/^You do not have the right to set pending quantities to 0 on JS-\d{4}-0002 for this company \/ plant \(pendingQty_update\)$/);

    const closed = await setZero({ jobSheetId: s2.id, orderId: a.order.id, setToZeroReason: 'Over Quantity Printed Mistake', setToZeroReasonUser: t.users.reader.id, previousPendingQty: 500 });
    expect(closed.status).toBe(201);
    expect(closed.body).toMatchObject({ status: true, message: 'Pending quantity successfully set to 0.', data: { closure: { pendingQty: 500, orderQty: 10000, producedQty: 9500, reason: 'Over Quantity Printed Mistake by Reader Shah', closedBy: t.users.closer.id } } });
    expect(closed.body.data.sheet.rows[0]).toMatchObject({ closedQty: 500, pendingQty: 0 });
    expect((await setZero({ jobSheetId: s2.id, orderId: a.order.id, setToZeroReason: 'Testing' })).body.message).toBe(`Nothing is pending on ${a.order.number}: it is already 0`);

    const after = await pendingRows();
    expect(after.data.map((r: { orderId: string }) => r.orderId)).toEqual([unplanned.order.id]);
    const history = await pendingRows('?showClosedHistory=true');
    expect(history.data).toHaveLength(1);
    expect(history.data[0]).toMatchObject({
      orderId: a.order.id, jobSheetId: s2.id, jobSheetNumber: s2.number, orderQty: 10000, productionQty: 9500, pendingQuantity: 0, earlierPendingQty: 500, earlierPendingQtyDisplay: '-500',
      closedReason: 'Over Quantity Printed Mistake by Reader Shah', closedByName: 'Closer Shah', pendingQtyManuallyClosed: true,
    });
    // The history's download (PendingQtyHistoryReport.xlsx): each Set to 0 with the pending it closed and why
    const closedFile = await sheetOf('/admin/reports/pending-qty/export?showClosedHistory=true');
    expect([closedFile.disposition, closedFile.name, closedFile.header]).toEqual(['attachment; filename="PendingQtyHistoryReport.xlsx"', 'Pending Qty History Report', [...PENDING_HEADINGS, 'OLD PENDING QTY', 'CLOSED REASON']]);
    expect(closedFile.rows).toEqual([[day(history.data[0].date), 'Pantop 40 carton', 'PO-7781', history.data[0].artworkNumber, history.data[0].sobNo, '-', 'Sun Pharma Ltd', 'Box', 'Art Card', '-', 10000, 9500, '0', '-500', 'Over Quantity Printed Mistake by Reader Shah']]);
    // The active one now: only the order still pending
    expect((await sheetOf('/admin/reports/pending-qty/export')).rows.map((r) => r[11])).toEqual([0]);
    // The change log of the sheet keeps it
    const changes = (await http().get(`/admin/documents/${s2.id}/changes`).set(as('admin'))).body.data;
    expect(changes.some((c: { reason: string }) => c.reason === 'Over Quantity Printed Mistake by Reader Shah')).toBe(true);
  });

  test('an order in batches: one balance per batch, only those with something left; Set to 0 by batch (its name, as the current page sends it)', async () => {
    const b = await order({ productId: t.product2, quantity: undefined, batchRequired: true, batches: [{ name: 'B1', quantity: 6000, mfgDate: '10/2026', expDate: '09/2028' }, { name: 'B2', quantity: 4000, mfgDate: '10/2026', expDate: '09/2028' }, { name: 'B3', quantity: 2000, mfgDate: '10/2026', expDate: '09/2028' }] });
    const [b1, b2, b3] = b.order.batches;
    const s1 = await plan([{ artworkId: b.aw, batches: [{ batchId: b1.id, ups: 2, productionQty: 6500 }, { batchId: b2.id, ups: 2, productionQty: 1000 }, { batchId: b3.id, ups: 2, productionQty: 2000 }] }]);
    const [row] = (await pendingRows()).data;
    expect(row).toMatchObject({ isOrderGrouped: true, orderQty: 10000, productionQty: 7500, pendingQuantity: 2500, pendingQtyTotal: 3000, exceedQtyTotal: 500, jobSheetId: null });
    expect(row.groups.map((g: Record<string, unknown>) => [g.batchName, g.pendingQty, g.pendingQtyDisplay])).toEqual([['B1', -500, '+500'], ['B2', 3000, '-3000']]);
    expect(row.batches.map((l: Record<string, unknown>) => [l.batchName, l.jobSheetId, l.canClosePendingQty])).toEqual([['B1', s1.id, true], ['B2', s1.id, true]]);

    expect((await setZero({ jobSheetId: s1.id, orderId: b.order.id, setToZeroReason: 'Testing' })).body.message).toBe(`${b.order.number} is in batches: which batch's pending is set to 0? (batchId)`);
    expect((await setZero({ jobSheetId: s1.id, orderId: b.order.id, batchName: 'B9', setToZeroReason: 'Testing' })).body.message).toBe('The order has no batch B9');
    const over = await setZero({ jobSheetId: s1.id, orderId: b.order.id, batchName: 'b1', setToZeroReason: 'Material / Operational Loss', previousPendingQty: -500 });
    expect(over.body.data.closure).toMatchObject({ batchId: b1.id, batchName: 'B1', pendingQty: -500 });
    const [left] = (await pendingRows()).data;
    expect(left.groups.map((g: { batchName: string }) => g.batchName)).toEqual(['B2']);
    // The download: an order in batches with one entry left is one row, with its batch's name
    expect((await sheetOf('/admin/reports/pending-qty/export')).rows.map((r) => [r[5], r[10], r[11], r[12]])).toEqual([['B2', 4000, 1000, '-3000']]);
    expect(left).toMatchObject({ pendingQuantity: 3000, exceedQtyTotal: 0 });
    // The Job Sheet counts it as production does: nothing more to plan for B1
    const s2 = await plan([{ artworkId: b.aw, batches: [{ batchId: b2.id, ups: 2, productionQty: 3000 }] }]);
    expect((await pendingRows()).data).toEqual([]);
    expect(s2.rows[0].batches[0]).toMatchObject({ name: 'B2', pendingQty: 0 });
  });

  test('the current page\'s filters (order dates, categories, paper types, client, search), its paging, the readers\' rights (any one) and plants', async () => {
    const a = await order({ orderDate: daysAgo(10) });
    const b = await order({ productId: t.product2, orderDate: daysAgo(3) });
    const c = await order({ productId: t.product3, orderDate: daysAgo(1), poNo: 'PO-LBL-9' });
    const d = await order({ clientId: t.client2, productId: t.productOther }, 'approved', t.vapi);
    const ids = async (q: string, name = 'admin') => (await pendingRows(q, name)).data.map((r: { orderNo: string }) => r.orderNo).sort();
    expect(await ids('')).toEqual([a, b, c, d].map((x) => x.order.number).sort());
    expect(await ids(`?fromDate=${daysAgo(5)}&toDate=${daysAgo(2)}`)).toEqual([b.order.number]);
    expect(await ids(`?categoryIds=${t.label}`)).toEqual([c.order.number]);
    expect(await ids(`?categoryId=${t.box}&paperTypeId=${t.duplex}`)).toEqual([b.order.number]);
    expect(await ids(`?paperTypeIds=${t.artCard},${t.duplex}&clientId=${t.client}`)).toEqual([a, b, c].map((x) => x.order.number).sort());
    expect(await ids('?q=lbl-9')).toEqual([c.order.number]);
    expect(await ids('?search=glycomet')).toEqual([d.order.number]);
    const paged = await pendingRows('?limit=2&page=2');
    expect(paged.pagination).toEqual({ total: 4, page: 2, limit: 2, totalPages: 2, hasNextPage: false, hasPrevPage: true });
    expect(paged.data).toHaveLength(2);
    // Any of the current app's rights reads it, for the plants they hold it at
    expect(await ids('', 'designer')).toEqual([a, b, c].map((x) => x.order.number).sort());
    expect(await ids('', 'vapiCloser')).toEqual([d.order.number]);
    // The download takes the same filters and plants: one row per order here (none is on a Job Sheet), every one, no page
    const sobsOf = async (q: string, name = 'admin') => (await sheetOf(`/admin/reports/pending-qty/export?limit=1&${q}`, name)).rows.map((r) => r[4]).sort();
    const sobOf = async (q: string, name = 'admin') => (await pendingRows(`?limit=100&${q}`, name)).data.map((r: { sobNo: string }) => r.sobNo).sort();
    for (const q of ['', `categoryIds=${t.label}`, `fromDate=${daysAgo(5)}&toDate=${daysAgo(2)}`, 'q=lbl-9', `clientId=${t.client}`]) expect([q, await sobsOf(q)]).toEqual([q, await sobOf(q)]);
    expect(await sobsOf('', 'vapiCloser')).toEqual(await sobOf('', 'vapiCloser'));
    expect(await sobsOf('', 'designer')).toHaveLength(3);
    expect((await http().get('/admin/reports/pending-qty').set(as('manager'))).body).toEqual({ status: false, message: 'You do not have the right to do this (artWork_read or pendingQty_read or pendingQtyReportUpdated_read)' });
    expect((await http().get('/admin/reports/pending-qty?fromDate=2026-10-30&toDate=2026-10-01').set(as('admin'))).body).toEqual({ status: false, message: 'To date can\'t be earlier than from date' });
    expect((await http().get('/admin/reports/pending-qty?categoryId=nope').set(as('admin'))).body.message).toBe('Not a valid category id: nope');
    // A cancelled order is not in it
    await owners(`update documents set status = 'cancelled' where id = $1`, [a.order.id]);
    expect(await ids('')).toEqual([b, c, d].map((x) => x.order.number).sort());
  });
});

describe('Product-Wise Progress', () => {
  test('each order at the first stage not done, from the document flow; the summary, filters, the detail page and its rights', async () => {
    const pending = await order({ etcDays: 10 }, 'pending');
    const atSob = await order({ productId: t.product2 }, 'completed');
    const atArtwork = await order({ productId: t.product3 }, 'processed');
    const atSheet = await order({ orderDate: daysAgo(14) });
    const atCard = await order({ clientId: t.client2, productId: t.productOther });
    const atDispatch = await order({ quantity: 4000, orderDate: daysAgo(12), etcDays: 13 });
    const sheet = await plan([{ artworkId: atCard.aw, ups: 4, productionQty: 10000 }]);
    await complete(sheet.id);
    const sheet2 = await plan([{ artworkId: atDispatch.aw, ups: 4, productionQty: 4000 }]);
    await complete(sheet2.id);
    const jc = await card(sheet2.id);
    await inT((ctx) => jobComplete(app, ctx, jc.id));

    const page = await progress();
    expect(page.status).toBe(true);
    const byOrder = new Map(page.data.map((r: { orderId: string }) => [r.orderId, r]));
    const stageOf = (o: { order: { id: string } }) => {
      const r = byOrder.get(o.order.id) as Record<string, unknown> & { stageProgress: { step: number } };
      return [r.currentStage, r.stageProgress.step, r.jobSheetStatusDisplay, r.jobCardStatusDisplay];
    };
    expect([pending, atSob, atArtwork, atSheet, atCard, atDispatch].map(stageOf)).toEqual([
      ['Order Received', 1, 'Pending', 'Pending'], ['SOB', 2, 'Pending', 'Pending'], ['ArtWork', 3, 'Pending', 'Pending'],
      ['Job Sheet', 4, 'Not Generated', 'Pending'], ['Job Card', 5, 'Completed', 'Not Generated'], ['Dispatch', 6, 'Completed', 'Completed'],
    ]);
    const card6 = byOrder.get(atDispatch.order.id) as Record<string, unknown>;
    expect(card6).toMatchObject({
      orderNo: atDispatch.order.number, productName: 'Pantop 40 carton', client: 'Sun Pharma Ltd', paperSpec: '300 GSM Art Card', qty: 4000, jobSheetNo: sheet2.number, jobCardNo: jc.number,
      isSobCompleted: true, isArtworkCompleted: true, artworkStatus: 'approved', orderAgeDays: 13, etcDays: 13, daysLeft: 1, status: 'At Risk', daysElapsed: '13 days',
      stageIds: { orderId: atDispatch.order.id, sobId: atDispatch.sob, artworkId: atDispatch.aw, jobSheetIds: [sheet2.id], jobCardIds: [jc.id] },
    });
    expect((byOrder.get(atSheet.order.id) as Record<string, unknown>).status).toBe('At Risk');
    expect((byOrder.get(pending.order.id) as Record<string, unknown>)).toMatchObject({ status: 'On Track', etcDays: 10, orderAgeDays: 1, daysInStage: '1 day' });
    expect(page.summary).toMatchObject({ total: 5, inOrderReceived: 1, inSob: 1, inArtwork: 1, inJobSheet: 1, inJobCard: 1, inDispatch: 1, atRisk: 2, onTrack: 4, overdue: 0, completedMonth: 0, clients: ['Sun Pharma Ltd', 'Zydus Lifesciences'], dispatchBuilt: true });
    expect(page.pagination).toEqual({ total: 6, page: 1, limit: 10, totalPages: 1, hasNextPage: false, hasPrevPage: false });

    const orders = async (q: string, name = 'admin') => (await progress(q, name)).data.map((r: { orderNo: string }) => r.orderNo).sort();
    expect(await orders('?stage=Job Card')).toEqual([atCard.order.number]);
    expect(await orders('?stage=artwork')).toEqual([atArtwork.order.number]);
    expect(await orders('?stage=All Stages&client=zydus lifesciences')).toEqual([atCard.order.number]);
    expect(await orders(`?clientId=${t.client2}`)).toEqual([atCard.order.number]);
    expect(await orders('?status=at risk')).toEqual([atSheet.order.number, atDispatch.order.number].sort());
    expect(await orders('?overdueOnly=true')).toEqual([]);
    expect(await orders(`?q=${encodeURIComponent(jc.number)}`)).toEqual([atDispatch.order.number]);
    expect(await orders('?search=pantop label')).toEqual([atArtwork.order.number]);
    expect((await progress('?all=true&limit=2')).data).toHaveLength(6);

    // The download (the current page's export, as Excel): every order of the same query, its stage's number columns
    const everyOrder = (await progress('?all=true')).data as Record<string, unknown>[];
    const file = await sheetOf('/admin/reports/product-progress/export?limit=2');
    expect([file.disposition, file.name]).toEqual([`attachment; filename="Product_Wise_Progress_Report_${today()}.xlsx"`, 'Product Wise Progress']);
    expect(file.header).toEqual(['PRODUCT NAME', 'SOB NO', 'JOB SHEET NO', 'JOB CARD NO', 'CLIENT', 'ORDER ID', 'QTY', 'CURRENT STAGE', 'STAGE PROGRESS', 'DAYS ELAPSED', 'DUE DATE', 'STATUS']);
    expect(file.rows.map((r) => r[5])).toEqual(everyOrder.map((r) => r.orderNo));
    const atDispatchRow = everyOrder.find((r) => r.orderId === atDispatch.order.id) as Record<string, unknown>;
    expect(file.rows.find((r) => r[5] === atDispatch.order.number)).toEqual([
      `Pantop 40 carton (${atDispatchRow.productCode})`, atDispatchRow.sobNo, sheet2.number, jc.number, 'Sun Pharma Ltd', atDispatch.order.number, 4000, 'Dispatch', 'Stage 6/6', '13 days',
      day(atDispatchRow.dueOn as string), 'At Risk',
    ]);
    // A stage asked: its columns as the current page shows them (Job Card: no Job Sheet number; Order Received: no numbers)
    const atCardFile = await sheetOf('/admin/reports/product-progress/export?stage=Job Card');
    expect([atCardFile.header, atCardFile.rows.map((r) => r[4])]).toEqual([['PRODUCT NAME', 'SOB NO', 'JOB CARD NO', 'CLIENT', 'ORDER ID', 'QTY', 'CURRENT STAGE', 'STAGE PROGRESS', 'DAYS ELAPSED', 'DUE DATE', 'STATUS'], [atCard.order.number]]);
    expect((await sheetOf('/admin/reports/product-progress/export?stage=Order Received')).header.slice(0, 3)).toEqual(['PRODUCT NAME', 'CLIENT', 'ORDER ID']);
    expect((await sheetOf('/admin/reports/product-progress/export?stage=Job Sheet')).header.slice(0, 4)).toEqual(['PRODUCT NAME', 'SOB NO', 'JOB SHEET NO', 'CLIENT']);
    expect((await sheetOf('/admin/reports/product-progress/export?status=at risk')).rows.map((r) => r[5]).sort()).toEqual([atSheet.order.number, atDispatch.order.number].sort());
    // Its right and plants, as the report's
    expect((await http().get('/admin/reports/product-progress/export').set(as('reader'))).status).toBe(403);
    expect((await sheetOf('/admin/reports/product-progress/export', 'vapiCloser')).rows).toEqual([]);
    expect((await http().get('/admin/reports/product-progress/export?stage=Printing').set(as('admin'))).body.message).toBe('Stage is one of: Order Received, SOB, ArtWork, Job Sheet, Job Card, Dispatch');
    expect((await http().get('/admin/reports/product-progress?stage=Printing').set(as('admin'))).body.message).toBe('Stage is one of: Order Received, SOB, ArtWork, Job Sheet, Job Card, Dispatch');
    // Its own right (the current app: Admins and Super Admins), for the plants held
    expect((await http().get('/admin/reports/product-progress').set(as('reader'))).status).toBe(403);
    expect(await orders('', 'vapiCloser')).toEqual([]);
    expect((await progress('', 'manager')).pagination.total).toBe(6);

    // The detail page: the six stages with their documents
    const detail = (await http().get(`/admin/reports/product-progress/${atDispatch.order.id}`).set(as('manager'))).body.data;
    expect(detail.stages.map((s: Record<string, unknown>) => [s.name, s.status])).toEqual([
      ['Order Received', 'Completed'], ['SOB', 'Completed'], ['ArtWork', 'Completed'], ['Job Sheet', 'Completed'], ['Job Card', 'Completed'], ['Dispatch', 'Pending Dispatch'],
    ]);
    expect(detail.stages[4].documents).toEqual([{ id: jc.id, number: jc.number, status: 'completed' }]);
    expect(detail.stages[5].note).toBeNull(); // dispatch is built: nothing dispatched yet
    expect((await http().get(`/admin/reports/product-progress/${atDispatch.order.id}`).set(as('vapiCloser'))).body).toEqual({ status: false, message: 'Order not found' });
  });

  test('a cancelled document sends the order back to its stage; something still to plan keeps it at Job Sheet; a cancelled order is not shown', async () => {
    const a = await order();
    const s1 = await plan([{ artworkId: a.aw, ups: 4, productionQty: 6000 }]);
    await complete(s1.id);
    const stage = async () => ((await progress()).data.find((r: { orderId: string }) => r.orderId === a.order.id) ?? null)?.currentStage ?? null;
    expect(await stage()).toBe('Job Sheet');
    const s2 = await plan([{ artworkId: a.aw, ups: 4, productionQty: 4000 }]);
    expect(await stage()).toBe('Job Sheet');
    await complete(s2.id);
    expect(await stage()).toBe('Job Card');
    await inT((ctx) => sheets().cancel(ctx, s2.id, 'Planned twice by mistake'));
    expect(await stage()).toBe('Job Sheet');
    // Closed by hand: nothing left to plan
    await setZero({ jobSheetId: s1.id, orderId: a.order.id, reason: 'Client took 6000 only' }, 'admin');
    expect(await stage()).toBe('Job Card');
    await owners(`update documents set status = 'cancelled' where id = $1`, [a.order.id]);
    expect(await stage()).toBeNull();
  });

  test('Dispatch: a part dispatch keeps the order at Pending Dispatch; once fully dispatched (closed) the stage is done with its dispatches; a cancelled dispatch opens it again', async () => {
    const a = await order({ quantity: 4000 });
    const sheet = await plan([{ artworkId: a.aw, ups: 4, productionQty: 4000 }]);
    await complete(sheet.id);
    const jc = await card(sheet.id);
    await inT((ctx) => jobComplete(app, ctx, jc.id));
    // Its pieces in the finished goods store, as a finished job the move brought (manufacturing F7)
    await inT((ctx) => app.get(FinishedGoodsOpeningService).openMoved(ctx));
    const send = (dispatchQty: number, challanNo: string) => inT((ctx) => app.get(DispatchService).create(ctx, { clientId: t.client, challanNo, lines: [{ orderId: a.order.id, dispatchQty }], dispatchNow: true }));
    const stages = async () => (await http().get(`/admin/reports/product-progress/${a.order.id}`).set(as('admin'))).body.data.stages;
    const doc = (d: { id: string; number: string | null }) => ({ id: d.id, number: d.number, status: 'dispatched' });

    const part = await send(1500, 'DC/G1');
    expect((await stages())[5]).toMatchObject({ name: 'Dispatch', status: 'Pending Dispatch', endedOn: null, note: null, documents: [doc(part)] });
    const rest = await send(2500, 'DC/G2');
    expect((await stages())[5]).toMatchObject({ status: 'Completed', endedOn: today(), documents: [doc(part), doc(rest)] });
    const page = await progress('?all=true');
    expect(page.data.find((r: { orderId: string }) => r.orderId === a.order.id).stageProgress.isDone).toBe(true);
    expect(page.summary.completedMonth).toBe(1);

    await inT((ctx) => app.get(DispatchService).cancel(ctx, rest.id, 'Wrong vehicle booked'));
    expect((await stages())[5]).toMatchObject({ status: 'Pending Dispatch', endedOn: null, documents: [doc(part)] });
  });

  test('the Job Card track: the sheet\'s process steps on their workflows, from the card, the sheet or the order', async () => {
    const a = await order();
    const sheet = await plan([{ artworkId: a.aw, ups: 4, productionQty: 10000 }]);
    const before = (await http().get(`/admin/reports/product-progress/job-card-track?orderId=${a.order.id}`).set(as('manager'))).body.data;
    expect(before).toMatchObject({ jobSheetId: sheet.id, jobSheetNo: sheet.number, hasJobCard: false, jobCardNo: '-', productName: 'Pantop 40 carton', clientName: 'Sun Pharma Ltd' });
    expect(before.processes.map((p: Record<string, unknown>) => [p.key, p.isRequired, p.step, p.totalSteps, p.label])).toEqual([['printing_plate', true, 0, 4, 'Not Sent for Process Yet']]);
    const [plate] = (await inT((ctx) => app.get(ProcessStepsService).makeFromSheet(ctx, { jobSheetId: sheet.id, kind: 'printing_plate' }))).steps;
    await complete(sheet.id);
    const jc = await card(sheet.id);
    const track = (await http().get(`/admin/reports/product-progress/job-card-track?jobCardId=${jc.id}`).set(as('manager'))).body;
    expect(track).toMatchObject({ status: true, message: 'Job card process track fetched successfully', data: { jobCardId: jc.id, jobCardNo: jc.number, hasJobCard: true } });
    expect(track.data.processes).toEqual([expect.objectContaining({ key: 'printing_plate', name: 'Printing Plate', isMovedToProcess: true, step: 1, totalSteps: 4, label: 'Ready to Send', number: plate.number, status: 'pending' })]);
    expect(track.data.availableJobCards).toEqual([{ id: jc.id, number: jc.number, status: 'open' }]);
    expect((await http().get(`/admin/reports/product-progress/job-card-track?jobSheetId=${sheet.id}`).set(as('manager'))).body.data.jobCardNo).toBe(jc.number);
    expect((await http().get('/admin/reports/product-progress/job-card-track').set(as('manager'))).body.message).toBe('Which Job Card? (jobCardId, jobSheetId or orderId)');
    expect((await http().get(`/admin/reports/product-progress/job-card-track?jobCardId=${jc.id}`).set(as('vapiCloser'))).body.message).toBe('Job Sheet not found');
    expect((await http().get(`/admin/reports/product-progress/job-card-track?jobCardId=${jc.id}`).set(as('designer'))).status).toBe(403);
  });
});

describe('document lists with the old report pages\' filters', () => {
  test('dates, statuses (the report tabs\' words; cancelled: Cancelled Records), ids; on orders, SOBs, ArtWorks, Job Sheets, Job Cards and process steps', async () => {
    const a = await order({ orderDate: daysAgo(10) });
    const b = await order({ productId: t.product2, orderDate: daysAgo(2) }, 'processed');
    const c = await order({ productId: t.product3 }, 'pending');
    await inT((ctx) => app.get(OrdersService).cancel(ctx, c.order.id, 'Client called it off'));
    const list = async (path: string, name = 'sales') => {
      const res = await http().get(path).set(as(name));
      expect(res.status, JSON.stringify(res.body)).toBe(200);
      return res.body.data.data.map((r: { number: string }) => r.number).sort();
    };
    // Orders received: order dates, status (completed / deleted as the report's tabs), category, paper type, product
    expect(await list(`/admin/orders-received?fromDate=${daysAgo(5)}`)).toEqual([b.order.number, c.order.number].sort());
    expect(await list(`/admin/orders-received?toDate=${daysAgo(5)}`)).toEqual([a.order.number]);
    expect(await list('/admin/orders-received?status=deleted')).toEqual([c.order.number]);
    expect(await list('/admin/orders-received?status=completed')).toEqual([a.order.number, b.order.number].sort());
    expect(await list('/admin/orders-received?status=pending,cancelled')).toEqual([c.order.number]);
    expect(await list(`/admin/orders-received?categoryId=${t.label}`)).toEqual([c.order.number]);
    expect(await list(`/admin/orders-received?paperTypeId=${t.duplex}`)).toEqual([b.order.number]);
    expect(await list(`/admin/orders-received?productId=${t.product},${t.product2}&status=all`)).toEqual([a.order.number, b.order.number].sort());
    expect((await http().get('/admin/orders-received?fromDate=yesterday').set(as('sales'))).body).toEqual({ status: false, message: 'From date is a date like 2026-10-30 ("yesterday")' });
    // SOBs (the days made), ArtWorks (the report's need_correction too)
    const sobNumbers = (await owners(`select number from documents where doc_type = 'SOB' order by number`)).rows.map((r) => r.number);
    expect(await list(`/admin/sales-order-bookings?fromDate=${today()}&toDate=${today()}`)).toEqual(sobNumbers);
    expect(await list(`/admin/sales-order-bookings?toDate=${daysAgo(1)}`)).toEqual([]);
    expect(await list('/admin/sales-order-bookings?status=completed')).toEqual(sobNumbers);
    const awNumbers = (await owners(`select d.number, d.status from documents d where doc_type = 'AW' order by number`)).rows;
    expect(await list('/admin/art-work?status=approved')).toEqual(awNumbers.filter((r) => r.status === 'approved').map((r) => r.number));
    expect(await list(`/admin/art-work?status=pending&orderId=${b.order.id}`)).toEqual(awNumbers.filter((r) => r.status === 'pending').map((r) => r.number));
    expect(await list('/admin/art-work?status=need_correction')).toEqual([]);
    // Job Sheets and Job Cards (pending: open), process steps (complete: done; the die drawing's sending date)
    const s1 = await plan([{ artworkId: a.aw, ups: 4, productionQty: 10000 }]);
    await inT(async (ctx) => app.get(ProcessStepsService).makeFromSheet(ctx, { jobSheetId: s1.id, kind: 'printing_plate' }));
    await complete(s1.id);
    const jc = await card(s1.id);
    expect(await list('/admin/job-sheets?status=completed')).toEqual([s1.number]);
    expect(await list(`/admin/job-sheets?orderId=${a.order.id}&fromDate=${today()}`)).toEqual([s1.number]);
    expect(await list(`/admin/job-sheets?orderId=${b.order.id}`)).toEqual([]);
    expect(await list(`/admin/job-sheets?paperItemId=${t.paper}&status=deleted`)).toEqual([]);
    expect(await list('/admin/job-cards?status=pending')).toEqual([jc.number]);
    expect(await list(`/admin/job-cards?jobSheetId=${s1.id}&toDate=${daysAgo(1)}`)).toEqual([]);
    expect(await list('/admin/job-cards?status=cancelled')).toEqual([]);
    await inT((ctx) => app.get(JobCardService).cancel(ctx, jc.id, 'Paper not in stock'));
    expect(await list('/admin/job-cards?status=deleted')).toEqual([jc.number]);
    const steps = await list(`/admin/process-steps?kind=printing_plate&orderId=${a.order.id}`);
    expect(steps).toEqual([]);
    expect(await list(`/admin/process-steps?kind=printing_plate&jobSheetId=${s1.id}&status=pending&fromDate=${today()}`)).toHaveLength(1);
    expect(await list('/admin/process-steps?kind=printing_plate&status=complete')).toEqual([]);
    expect(await list(`/admin/process-steps?kind=printing_plate&sentFrom=${daysAgo(30)}`)).toEqual([]);
  });
});
