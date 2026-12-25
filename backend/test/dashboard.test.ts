/**
 * The dashboard on the database: the order flow's pending and total per stage, orders per day, categories, order
 * modes and top clients, the ArtWork split, process steps per kind, the inventory counts (MRs waiting for review,
 * RFQs, POs open / overdue / on hold, GRNs in QC, low stock, adjustments) and dispatch (ready: its pieces in finished goods; drafts); each within
 * the plants the caller may read that document in, left out without the right; behind dashboard_read; it never
 * writes (a read-only transaction). The current app's three older calls (summary-counts, chart-stats,
 * process-approval-stats) in its shapes over the same figures.
 */
import { randomUUID } from 'node:crypto';
import type { INestApplication } from '@nestjs/common';
import bcrypt from 'bcryptjs';
import { Pool } from 'pg';
import { afterAll, beforeAll, beforeEach, describe, expect, inject, test } from 'vitest';
import { readOnly } from '../src/common/read-only';
import { AccessService } from '../src/core/authz/access.service';
import { DocumentService } from '../src/core/documents/documents.service';
import { OrgService } from '../src/core/org/org.service';
import { gstinCheckChar } from '../src/core/tax/gstin';
import { Ctx, DbService } from '../src/db/db.service';
import { AuthService } from '../src/modules/auth/auth.service';
import { DashboardService } from '../src/modules/dashboard/dashboard.service';
import { localToday } from '../src/common/local-dates';
import { ReorderService } from '../src/modules/stock/reorder.service';
import { CategoriesService } from '../src/modules/masters/categories.service';
import { ClientsService } from '../src/modules/masters/clients.service';
import { ItemsService } from '../src/modules/masters/items.service';
import { OrderModesService } from '../src/modules/masters/order-modes.service';
import { PaperTypesService } from '../src/modules/masters/paper-types.service';
import { ProductsService } from '../src/modules/masters/products.service';
import { SuppliersService } from '../src/modules/masters/suppliers.service';
import { JobSheetService } from '../src/modules/production/job-sheet.service';
import { OrderFlowService } from '../src/modules/sales/order-flow.service';
import { OrderInput, OrdersService } from '../src/modules/sales/orders.service';
import { SobService } from '../src/modules/sales/sob.service';
import { StockLedgerService } from '../src/modules/stock/stock-ledger.service';
import { startApp } from './helpers';
import { allowInvariantBreaks } from './invariants';

allowInvariantBreaks(['parent-link'], 'The dashboard counts: documents written straight into the registry, without the documents they come from');

/** These sheets have no imposed PDF: completed with the reason, their inks estimated from the sheets (JobSheetService.complete) */
const NO_PDF = { withoutPdfReason: 'No PDF in this test: inks estimated' };

let app: INestApplication;
let http: Awaited<ReturnType<typeof startApp>>['http'];
let owner: Pool;
let db: DbService;
let t: {
  tenantId: string; companyId: string; ahd: string; vapi: string; email: string; courier: string; client: string; delta: string; product: string; product2: string; deltaProduct: string;
  paper: string; bought: string; supplier: string; users: Record<string, { id: string; token: string }>;
};

const inT = <T>(work: (ctx: Ctx) => Promise<T>) => db.inContext({ tenantId: t.tenantId, userId: t.users.admin.id }, work);
const as = (name: string) => ({ Authorization: `Bearer ${t.users[name].token}` });
const summary = async (name: string, query = '') => (await http().get(`/admin/dashboard/summary${query}`).set(as(name))).body;
const today = () => localToday('Asia/Kolkata');
const inDays = (d: number) => new Date(Date.now() + d * 864e5).toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' });
let numbers = 0;
/** A document of another module, as it stands (its own tables aside: the dashboard counts the registry) */
const doc = async (docType: string, status: string, plantId: string | null) => {
  const id = randomUUID();
  numbers += 1;
  await owner.query(`insert into documents (id, tenant_id, doc_type, number, status, company_id, plant_id) values ($1, $2, $3, $4, $5, $6, $7)`, [id, t.tenantId, docType, `${docType}-T${numbers}`, status, t.companyId, plantId]);
  return id;
};
const po = async (status: string, deliveryDate: string, onHold = false) => {
  const id = await doc('PO', status, t.ahd);
  await owner.query(`insert into purchase_orders (id, tenant_id, company_id, plant_id, supplier_id, source, payment_terms, is_inter_state, taxable_amount, cgst_amount, sgst_amount, igst_amount, total_amount, delivery_date, on_hold)
    values ($1, $2, $3, $4, $5, 'manual', '30 days', false, 0, 0, 0, 0, 0, $6, $7)`, [id, t.tenantId, t.companyId, t.ahd, t.supplier, deliveryDate, onHold]);
  // Its one line, due on the PO's date (overdue is a line still to come past its date: ERPNext's PO Item schedule_date)
  const line = status === 'sent' ? 'open' : status;
  await owner.query(`insert into po_lines (tenant_id, po_id, line_no, item_id, quantity, uom, quantity_stock, factor, rate, gst_percent, taxable_amount, gst_amount, amount, received_stock, status)
    values ($1, $2, 1, $3, 10, 'Kg', 10, 1, 0, 0, 0, 0, 0, $4, $5)`, [t.tenantId, id, t.bought, line === 'received' ? 10 : line === 'partially_received' ? 4 : 0, line]);
};
const step = async (kind: string, status: string, sheetId: string, artworkId: string | null = null) => {
  const id = await doc('PS', status, t.ahd);
  await owner.query(`insert into process_steps (id, tenant_id, company_id, plant_id, kind, sheet_id, artwork_id, details) values ($1, $2, $3, $4, $5, $6, $7, '{}'::jsonb)`, [id, t.tenantId, t.companyId, t.ahd, kind, sheetId, artworkId]);
};
const order = (input: Partial<OrderInput>) => inT(async (ctx) => (await app.get(OrdersService).create(ctx, { plantId: t.ahd, orderModeId: t.email, clientId: t.client, productId: t.product, quantity: 10000, ...input }))[0]);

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
    const pt = await app.get(PaperTypesService).create(ctx, { name: 'Art Card' });
    const cat = await app.get(CategoriesService).create(ctx, { name: 'Box', paperTypeIds: [pt.id] });
    const modes = app.get(OrderModesService);
    const clients = app.get(ClientsService);
    const address = { kind: 'office', address: 'Andheri', state: 'Maharashtra', city: 'Mumbai', district: 'Mumbai', pincode: '400093' };
    const client = await clients.create(ctx, { name: 'Acme Pharma Ltd', gstin: '27AAACA1234A1Z' + gstinCheckChar('27AAACA1234A1Z'), addresses: [address] });
    const delta = await clients.create(ctx, { name: 'Delta Labs Ltd', gstin: '27AAACD5678B1Z' + gstinCheckChar('27AAACD5678B1Z'), addresses: [address] });
    const products = app.get(ProductsService);
    return {
      companyId: c.id, ahd: ahd.id, vapi: vapi.id, client: client.id, delta: delta.id,
      email: (await modes.create(ctx, { name: 'EMail' })).id, courier: (await modes.create(ctx, { name: 'Courier' })).id,
      product: (await products.create(ctx, { name: 'Demo 40 carton', categoryId: cat.id, clientId: client.id, gsm: 300, rate: 12.5 })).id,
      product2: (await products.create(ctx, { name: 'Demo 20 carton', categoryId: cat.id, clientId: client.id, gsm: 300, rate: 9 })).id,
      deltaProduct: (await products.create(ctx, { name: 'Delta 10 carton', categoryId: cat.id, clientId: delta.id, gsm: 300, rate: 7 })).id,
      paper: (await app.get(ItemsService).create(ctx, { itemType: 'paper', attributes: { quality: 'Art Card', gsm: 300, mill: 'Demo Mill', widthIn: 20, lengthIn: 30 } })).id,
      // What the fixture POs order (not the paper: its reorder level counts what is on order)
      bought: (await app.get(ItemsService).create(ctx, { itemType: 'paper', attributes: { quality: 'Art Card', gsm: 350, mill: 'Demo Mill', widthIn: 20, lengthIn: 30 } })).id,
      supplier: (await app.get(SuppliersService).create(ctx, { name: 'Example Paper Mart', gstRegistrationType: 'unregistered' })).id,
    };
  });
  const hash = await bcrypt.hash('pw', 4);
  const role = async (name: string, perms: string[]) => (await owner.query(`insert into roles (tenant_id, name, permissions) values ($1, $2, $3) returning id`, [tenantId, name, perms])).rows[0].id;
  const manager = ['dashboard_read', 'orderreceivedreport_read', 'salesOrderBooking_read', 'artWork_read', 'jobSheetPreparation_read', 'jobcardgenerate_read', 'materialRequisition_read',
    'purchaseOrder_read', 'grn_read', 'dispatch_read', 'printingPlate_read', 'stock_read'];
  const assignments: [string, string, string | null][] = [
    ['admin', await role('Admin', ['*']), null],
    ['manager', await role('AHD manager', manager), made.ahd],
    ['store', await role('Vapi store', ['dashboard_read', 'materialRequisition_read']), made.vapi],
    ['sales', await role('Sales', ['orderreceivedreport_read']), null],
  ];
  const users: Record<string, { id: string; token: string }> = {};
  for (const [name, roleId, plantId] of assignments) {
    const [{ id }] = (await owner.query(`insert into users (tenant_id, user_name, name, password_hash) values ($1, $2, $2, $3) returning id`, [tenantId, name, hash])).rows;
    await db.inContext({ tenantId }, (ctx) => app.get(AccessService).assignRole(ctx, { userId: id, roleId, plantId }));
    users[name] = { id, token: (await http().post('/admin/auth/login').send({ userName: name, password: 'pw', company: 'parth' })).body.accessToken };
  }
  t = { tenantId, ...made, users };

  // An order made to its completed Job Sheet, its pieces in finished goods (ready to dispatch); one pending at Ahmedabad, one at Vapi
  const done = await order({ quantity: 10000 });
  const { sheetId, aw } = await inT(async (ctx) => {
    const { sob } = await app.get(OrderFlowService).completeOrder(ctx, done.id);
    await app.get(SobService).update(ctx, sob.id, { processSide: 'front', front: { colors: { c: true, m: false, y: false, k: true } } });
    await app.get(OrderFlowService).completeSob(ctx, sob.id);
    const aw = (await app.get(DocumentService).flow(ctx, sob.id)).find((f) => f.depth === 1 && f.docType === 'AW')?.id as string;
    await ctx.tx.execute(`update documents set status = 'approved' where id = '${aw}'` as never);
    await ctx.tx.execute(`update artworks set locked_at = now() where id = '${aw}'` as never);
    const sheet = await app.get(JobSheetService).create(ctx, { plantId: t.ahd, paperItemId: t.paper, paperCut: 2, wastage: 100, frontImageUrl: 'https://files.example/front.png', rows: [{ artworkId: aw, ups: 4, productionQty: 10000 }] });
    await app.get(JobSheetService).complete(ctx, sheet.id, NO_PDF);
    const fg = (await app.get(OrgService).manufacturingPlaces(ctx, t.ahd)).fg;
    const [p] = (await owner.query('select p.id, p.name, p.status from products p where p.id = $1', [t.product])).rows;
    const item = await app.get(ItemsService).finishedFor(ctx, p);
    await app.get(StockLedgerService).post(ctx, { idempotencyKey: `TEST-FG:${done.id}`, lines: [{ movementType: 'production_receipt', itemId: item.id, storageLocationId: fg.id, stockType: 'unrestricted' as const, specialStock: 'order' as const, specialRef: done.id, batch: sheet.number as string, quantity: 10000, rate: 1 }] }, { fromDocument: true });
    return { sheetId: sheet.id, aw };
  });
  await order({ productId: t.product2, quantity: 500 });
  await order({ plantId: t.vapi, clientId: t.delta, productId: t.deltaProduct, orderModeId: t.courier, quantity: 700 });

  // The other modules' documents as they stand
  await doc('MR', 'pending_approval', t.ahd);
  await doc('MR', 'pending_approval', t.ahd);
  await doc('MR', 'under_review', t.vapi);
  await doc('MR', 'approved', t.ahd);
  await doc('RFQ', 'sent', t.ahd);
  await doc('ADJ', 'pending_approval', t.ahd);
  await doc('GRN', 'sent_to_qc', t.ahd);
  await doc('GRN', 'draft', t.ahd);
  await doc('DSP', 'draft', t.ahd);
  await po('sent', inDays(-2));
  await po('partially_received', inDays(3));
  await po('sent', inDays(-5), true);
  await po('received', inDays(-9));
  await step('printing_plate', 'sent', sheetId);
  await step('die_drawing', 'done', sheetId);
  await step('coating_plate', 'cancelled', sheetId);
  // A foils step its team saved as a draft (owner decision 2026-10-31): counted apart from pending
  await step('foils', 'draft', sheetId, aw);
  // An emboss step sent to its vendor: the current app's dashboard counts it complete ("1 Sent"), and with the vendor
  await step('emboss', 'sent', sheetId, aw);
  // A reorder level above what is in stock (none): low
  await inT((ctx) => app.get(ReorderService).createRule(ctx, undefined, { companyId: t.companyId, itemId: t.paper, reorderLevel: 100, reorderQty: 500, leadTimeDays: 5 }));
});

describe('the dashboard summary', () => {
  test('everything, for whoever reads every document', async () => {
    const res = await summary('admin');
    expect([res.status, res.message]).toEqual([true, 'Dashboard summary fetched successfully']);
    expect(res.data).toMatchObject({
      timeZone: 'Asia/Kolkata', today: today(),
      pending: { orderReceived: 2, salesOrderBooking: 0, artwork: 0, jobsheet: 0 },
      total: { orderReceived: 3, salesOrderBooking: 1, artwork: 1, jobsheet: 1 },
      ordersDaily: [{ date: today(), received: 3, completed: 1 }],
      categories: { labels: ['Box'], data: [3] },
      orderModes: { labels: ['EMail', 'Courier'], data: [2, 1] },
      topClients: [{ id: t.client, name: 'Acme Pharma Ltd', total: 10500 }, { id: t.delta, name: 'Delta Labs Ltd', total: 700 }],
      artworkStats: { labels: ['Pending', 'Sent for Approval', 'Complete'], data: [0, 0, 1] },
      processApproval: {
        labels: ['Foils', 'Emboss', 'Die Drawing', 'Print Plate', 'Coating Plate'],
        complete: [0, 1, 1, 1, 0], pending: [0, 0, 0, 0, 0], withVendor: [0, 1, 0, 1, 0], responded: [0, 0, 0, 0, 0], draft: [1, 0, 0, 0, 0],
      },
      inventory: {
        mrWaitingForReview: 3, stockAdjustmentsPendingApproval: 1, rfqs: { open: 1, draft: 0, waitingForQuotes: 1, inQuotationReview: 0 }, quotationReviewsPending: 0,
        purchaseOrders: { open: 2, overdue: 1, onHold: 1 }, grns: { inQc: 1, draft: 1 }, purchaseReturnsOpen: 0, lowStock: { total: 1, critical: 1, high: 0, medium: 0 },
      },
      dispatch: { readyToDispatch: 1, drafts: 1 },
    });
  });

  test('each figure within the plants the caller may read it in; left out without the right; behind dashboard_read', async () => {
    const m = (await summary('manager')).data;
    expect([m.pending, m.total.orderReceived, m.ordersDaily, m.orderModes, m.topClients.map((c: { name: string }) => c.name)]).toEqual([
      { orderReceived: 1, salesOrderBooking: 0, artwork: 0, jobsheet: 0 }, 2, [{ date: today(), received: 2, completed: 1 }], { labels: ['EMail'], data: [2] }, ['Acme Pharma Ltd'],
    ]);
    // Only the printing plate's right: the other kinds left out. The plate sent to its vendor counts complete, as the old
    // team's dashboard (owner 2026-12-21), and is still with the vendor
    expect(m.processApproval).toEqual({ labels: ['Foils', 'Emboss', 'Die Drawing', 'Print Plate', 'Coating Plate'], complete: [null, null, null, 1, null], pending: [null, null, null, 0, null], withVendor: [null, null, null, 1, null], responded: [null, null, null, 0, null], draft: [null, null, null, 0, null] });
    expect(m.inventory).toEqual({
      mrWaitingForReview: 2, stockAdjustmentsPendingApproval: null, rfqs: null, quotationReviewsPending: null, purchaseOrders: { open: 2, overdue: 1, onHold: 1 }, grns: { inQc: 1, draft: 1 },
      purchaseReturnsOpen: null, lowStock: { total: 1, critical: 1, high: 0, medium: 0 },
    });
    expect(m.dispatch).toEqual({ readyToDispatch: 1, drafts: 1 });

    const s = (await summary('store', '?tz=Mars/Base')).data;
    expect([s.timeZone, s.pending.orderReceived, s.total.jobsheet, s.ordersDaily, s.artworkStats, s.processApproval, s.inventory.mrWaitingForReview, s.inventory.purchaseOrders, s.inventory.lowStock, s.dispatch])
      .toEqual(['Asia/Kolkata', null, null, null, null, null, 1, null, null, null]);
    // The tenant's day (masters.time_zone), whatever zone the browser sends
    expect((await summary('admin', '?tz=Europe/London')).data.timeZone).toBe('Asia/Kolkata');
    expect(await summary('sales')).toEqual({ status: false, message: 'You do not have the right to do this (dashboard_read)' });
  });

  test('pending as TEAM\'s summary counts (2026-12-21 compare): every SOB not complete, ArtWorks pending or with the client only, process steps not sent yet only', async () => {
    const [{ id: sheetId }] = (await owner.query(`select id from documents where tenant_id = $1 and doc_type = 'JS'`, [t.tenantId])).rows;
    await doc('SOB', 'pending', t.ahd);
    await doc('SOB', 'pending_approval', t.ahd);
    await doc('SOB', 'cancelled', t.ahd);
    await doc('AW', 'pending', t.ahd);
    await doc('AW', 'approval_pending', t.ahd);
    await doc('AW', 'correction_required', t.ahd);
    await doc('AW', 'rejected', t.ahd);
    await step('die_drawing', 'pending', sheetId);
    await step('die_drawing', 'correction_required', sheetId);
    await step('printing_plate', 'rejected', sheetId);
    const res = (await summary('admin')).data;
    expect([res.pending.salesOrderBooking, res.pending.artwork, res.processApproval.pending]).toEqual([2, 2, [0, 0, 1, 0, 0]]);
    const counts = (await http().get('/admin/dashboard/summary-counts').set(as('admin'))).body.data;
    expect([counts.pendingItems.salesOrderBooking, counts.pendingItems.artwork, counts.totalItems.salesOrderBooking, counts.totalItems.artwork]).toEqual([2, 2, 3, 5]);
  });

  test('never writes: a read-only transaction', async () => {
    const state = async () => (await owner.query(`select (select count(*) from change_log) as c, (select count(*) from outbox_events) as o, (select max(updated_at)::text from documents) as d`)).rows[0];
    const before = await state();
    await summary('admin');
    await summary('manager');
    for (const path of ['summary-counts', 'chart-stats', 'process-approval-stats']) await http().get(`/admin/dashboard/${path}`).set(as('admin'));
    expect(await state()).toEqual(before);
    const who = await app.get(AuthService).principal(t.users.admin.token);
    const inReadOnly = await inT(async (ctx) => app.get(DashboardService).summary(await readOnly(ctx), who, {}));
    expect(inReadOnly.inventory.lowStock).toEqual({ total: 1, critical: 1, high: 0, medium: 0 });
  });
});

describe('the current app\'s three dashboard calls (its dashboard page reads them)', () => {
  const get = async (name: string, path: string) => (await http().get(`/admin/dashboard/${path}`).set(as(name))).body;
  const LABELS = ['Foils', 'Emboss', 'Die Drawing', 'Print Plate', 'Coating Plate'];

  test('summary-counts, chart-stats and process-approval-stats in the current app\'s shapes, over the summary\'s figures', async () => {
    expect(await get('admin', 'summary-counts')).toEqual({
      status: true, message: 'Summary counts fetched successfully',
      data: {
        pendingItems: { orderReceived: 2, salesOrderBooking: 0, artwork: 0, jobsheet: 0 },
        totalItems: { orderReceived: 3, salesOrderBooking: 1, artwork: 1, jobsheet: 1, completedOrders: 1 },
      },
    });
    const charts = await get('admin', 'chart-stats');
    // Owner 2026-12-03 (the home page's dashboard): orders per day and, six months, pieces ordered and produced
    const { ordersDaily, monthly, ...older } = charts.data;
    expect(Array.isArray(ordersDaily)).toBe(true);
    expect(monthly).toHaveLength(6);
    expect(monthly.reduce((t: number, m: { ordered: number }) => t + m.ordered, 0)).toBe(charts.data.topClients.reduce((t: number, c: { total: number }) => t + c.total, 0));
    expect([charts.message, older]).toEqual(['Chart stats fetched successfully', {
      categoryData: { labels: ['Box'], data: [3] },
      orderModeStats: { labels: ['EMail', 'Courier'], data: [2, 1] },
      artworkStats: { labels: ['Pending', 'Approval Pending', 'Approved', 'Correction Required', 'Rejected'], data: [0, 0, 1, 0, 0] },
      topClients: [
        { id: t.client, label: 'Acme Pharma Ltd', val: '10,500 units', total: 10500, width: 100 },
        { id: t.delta, label: 'Delta Labs Ltd', val: '700 units', total: 700, width: 7 },
      ],
    }]);
    const steps = await get('admin', 'process-approval-stats');
    expect([steps.message, steps.data]).toEqual(['Process approval stats fetched successfully', {
      labels: LABELS, complete: [0, 1, 1, 1, 0], pending: [0, 0, 0, 0, 0], withVendor: [0, 1, 0, 1, 0], responded: [0, 0, 0, 0, 0], draft: [1, 0, 0, 0, 0],
    }]);
  });

  test('each within the caller\'s plants, left out without the right; behind dashboard_read', async () => {
    expect((await get('manager', 'summary-counts')).data).toEqual({
      pendingItems: { orderReceived: 1, salesOrderBooking: 0, artwork: 0, jobsheet: 0 },
      totalItems: { orderReceived: 2, salesOrderBooking: 1, artwork: 1, jobsheet: 1, completedOrders: 1 },
    });
    expect((await get('manager', 'chart-stats')).data.topClients.map((c: { label: string; width: number }) => [c.label, c.width])).toEqual([['Acme Pharma Ltd', 100]]);
    expect((await get('manager', 'process-approval-stats')).data).toEqual({
      labels: LABELS, complete: [null, null, null, 1, null], pending: [null, null, null, 0, null], withVendor: [null, null, null, 1, null], responded: [null, null, null, 0, null],
      draft: [null, null, null, 0, null],
    });
    expect((await get('store', 'summary-counts')).data).toEqual({
      pendingItems: { orderReceived: null, salesOrderBooking: null, artwork: null, jobsheet: null },
      totalItems: { orderReceived: null, salesOrderBooking: null, artwork: null, jobsheet: null, completedOrders: null },
    });
    expect((await get('store', 'chart-stats')).data).toEqual({ categoryData: null, orderModeStats: null, artworkStats: null, topClients: null, ordersDaily: null, monthly: null });
    expect((await get('store', 'process-approval-stats')).data).toBeNull();
    for (const path of ['summary-counts', 'chart-stats', 'process-approval-stats']) {
      expect(await get('sales', path)).toEqual({ status: false, message: 'You do not have the right to do this (dashboard_read)' });
    }
  });
});

describe('the home page: what needs attention (owner 2026-11-09)', () => {
  const home = async (name: string) => (await http().get('/admin/dashboard/home').set(as(name))).body;
  const byKey = (cards: { key: string; count: number }[]) => Object.fromEntries(cards.map((c) => [c.key, c.count]));

  test('a card per kind of waiting work, counted in the database, each opening its list; only the cards the caller may see; behind dashboard_read', async () => {
    // One order 20 days old (15 days to deliver): late; one made today is due in 15 days, so neither late nor due this week
    await owner.query(`update orders_received set order_date = $1 where quantity = 500`, [inDays(-20)]);
    const a = (await home('admin')).data;
    expect(byKey(a.cards)).toMatchObject({
      ordersToComplete: 2, ordersLate: 1, ordersDueSoon: 0, requisitionsToApprove: 3, rfqsWaiting: 1, adjustmentsToApprove: 1, grnsInQc: 1,
      dispatchDrafts: 1, readyToDispatch: 1, posOverdue: 1, stepsWithVendor: 2, stepsWithUs: 0, lowStock: 1, cpoToAccept: 0,
    });
    // Material Planning is gone: no card counts its proposals; low stock opens the MR page's Low stock list
    expect(byKey(a.cards).materialToBuy).toBeUndefined();
    expect(a.cards.find((c: { key: string }) => c.key === 'lowStock')).toMatchObject({ path: '/admin/inventory/material-requisition?view=low' });
    // "Due soon" says the days of its setting (7 by default)
    expect(a.cards.find((c: { key: string }) => c.key === 'ordersDueSoon')).toMatchObject({ title: 'Orders due in 7 days', hint: 'Not dispatched yet, due within 7 days' });
    const card = (key: string) => a.cards.find((c: { key: string }) => c.key === key);
    expect(card('artworksToCorrect')).toMatchObject({ group: 'Sales', tone: 'red', path: '/admin/art-work', tab: 'correction_required' });
    expect(card('requisitionsToApprove')).toMatchObject({ group: 'Store', tone: 'orange', path: '/admin/inventory/review' });
    // The steps with the vendor: the list of the first kind that has them (an emboss, then a printing plate)
    expect(card('stepsWithVendor')).toMatchObject({ path: '/admin/emboss', tone: 'blue' });

    // The Ahmedabad manager: Ahmedabad's work only, and no card of a right not held (approving, RFQs, adjustments)
    const m = byKey((await home('manager')).data.cards);
    expect(m).toMatchObject({ ordersToComplete: 1, ordersLate: 1, posOverdue: 1, grnsInQc: 1, readyToDispatch: 1, stepsWithVendor: 1 });
    for (const key of ['requisitionsToApprove', 'rfqsWaiting', 'adjustmentsToApprove', 'reviewsToDecide']) expect(m[key]).toBeUndefined();
    // Vapi's store: only what its one right sees
    expect(Object.keys(byKey((await home('store')).data.cards))).toEqual([]);
    expect(await home('sales')).toEqual({ status: false, message: 'You do not have the right to do this (dashboard_read)' });
  });
});
