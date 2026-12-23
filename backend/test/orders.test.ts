/**
 * Orders received and sales order bookings on the database: numbers as the current app (OR-1, SOB-1) that never
 * clash; an order's figures from its product, its batches adding up to its quantity, its dates; a rate or GSM change
 * recorded on the product (new orders only); completed → its SOB; a cancelled order goes nowhere; nothing cancelled
 * or reopened while a document made from it is open; the SOB's process checked against the production options; an
 * SOB completed → its ArtWork (the ArtWork module's hook); Update Quantity with batches (hook, event); no edits once a
 * Job Card is open.
 */
import { randomUUID } from 'node:crypto';
import type { INestApplication } from '@nestjs/common';
import bcrypt from 'bcryptjs';
import { Pool } from 'pg';
import { afterAll, beforeAll, beforeEach, describe, expect, inject, test } from 'vitest';
import { WorkflowService } from '../src/core/workflow/workflow.service';
import { AuthService } from '../src/modules/auth/auth.service';
import { CustomerPoService } from '../src/modules/reports/customer-po.service';
import { CustomerPosService } from '../src/modules/sales/customer-pos.service';
import { DocumentTypeRegistry } from '../src/core/documents/document-types';
import { DocumentService } from '../src/core/documents/documents.service';
import { defineLifecycle } from '../src/core/documents/lifecycle';
import { DomainError } from '../src/core/domain-error';
import { OrgService } from '../src/core/org/org.service';
import { gstinCheckChar } from '../src/core/tax/gstin';
import { Ctx, DbService } from '../src/db/db.service';
import { localToday } from '../src/common/local-dates';
import { CategoriesService } from '../src/modules/masters/categories.service';
import { ClientsService } from '../src/modules/masters/clients.service';
import { ItemsService } from '../src/modules/masters/items.service';
import { OrderModesService } from '../src/modules/masters/order-modes.service';
import { PaperTypesService } from '../src/modules/masters/paper-types.service';
import { ProcessOptionsService } from '../src/modules/masters/process-options.service';
import { optionIdByName } from '../src/modules/masters/process-option-views';
import { ProductsService } from '../src/modules/masters/products.service';
import { OrderFlowHooks, QuantityChange, SobCompleted } from '../src/modules/sales/order-flow-hooks';
import { OrderFlowService } from '../src/modules/sales/order-flow.service';
import { OrderInput, OrdersService } from '../src/modules/sales/orders.service';
import { SobService } from '../src/modules/sales/sob.service';
import { ArtworkService } from '../src/modules/artwork/artwork.service';
import { startApp } from './helpers';
import { SettingsService } from '../src/core/settings/settings.service';
import { legacyId } from '../src/compat/compat-ids';

let app: INestApplication;
let http: Awaited<ReturnType<typeof startApp>>['http'];
let owner: Pool;
let db: DbService;
let t: {
  tenantId: string; companyId: string; plant: string; mode: string; client: string; otherClient: string; address: string; product: string; boxProduct2: string;
  otherProduct: string; paperType: string; pantone: string; dripOff: string; gloss: string; matt: string; perfect: string; users: Record<string, { id: string; token: string }>;
};
const sobsCompleted: SobCompleted[] = [];
const quantityChanges: QuantityChange[] = [];

const gstin = (first14: string) => first14 + gstinCheckChar(first14);
const refusal = (p: Promise<unknown>) => p.then(() => null, (e: Error & { cause?: Error }) => (e instanceof DomainError ? e.message : e.cause?.message || e.message));
const inT = <T>(work: (ctx: Ctx) => Promise<T>, name: string | null = 'sales') => db.inContext({ tenantId: t.tenantId, userId: name ? t.users[name].id : null }, work);
const today = () => localToday('Asia/Kolkata');
const daysAgo = (n: number) => localToday('Asia/Kolkata', new Date(Date.now() - n * 864e5));
/** A day ahead of today (a PO's delivery dates: never a fixed day, which passes) */
const daysAhead = (n: number) => localToday('Asia/Kolkata', new Date(Date.now() + n * 864e5));
const orders = () => app.get(OrdersService);
const sobs = () => app.get(SobService);
const flow = () => app.get(OrderFlowService);
// Many orders of one PO and product on purpose: the duplicate PO warning confirmed (its own test says it)
const take = (input: Partial<OrderInput> = {}) => inT((ctx) => orders().create(ctx, { plantId: t.plant, orderModeId: t.mode, clientId: t.client, productId: t.product, quantity: 10000, poNo: 'SUN/PO/771', poDate: daysAgo(2), confirmDuplicate: true, ...input }));
const one = async (input: Partial<OrderInput> = {}) => (await take(input))[0];
const complete = (id: string) => inT((ctx) => flow().completeOrder(ctx, id));
const front = { colors: { c: true, m: true, y: true, k: true } };

beforeAll(async () => {
  ({ app, http } = await startApp());
  owner = new Pool({ connectionString: inject('ownerUrl') });
  db = app.get(DbService);
  const types = app.get(DocumentTypeRegistry);
  // A stand-in for the document a later module makes: a Job Card on an order
  if (!types.has('JC')) types.register({ type: 'JC', label: 'Job Card', numberPattern: 'JC-{#}', readRights: ['jobcardgenerate_read'], lifecycle: defineLifecycle({ initial: 'open', closed: ['cancelled'], actions: { cancel: { from: ['open'], to: 'cancelled' } } }) });
  const hooks = app.get(OrderFlowHooks);
  hooks.onSobCompleted(async (_ctx, e) => { sobsCompleted.push(e); });
  hooks.onQuantityChanged(async (_ctx, e) => { quantityChanges.push(e); });
});
afterAll(async () => { await app.close(); await owner.end(); });

beforeEach(async () => {
  await owner.query(`truncate table ${(await owner.query(`select string_agg(quote_ident(tablename), ', ') as t from pg_tables where schemaname = 'public'`)).rows[0].t} restart identity cascade`);
  sobsCompleted.length = 0;
  quantityChanges.length = 0;
  const [{ id: tenantId }] = (await owner.query(`insert into tenants (code, name) values ('parth', 'Parth Offset') returning id`)).rows;
  const made = await db.inContext({ tenantId }, async (ctx) => {
    const org = app.get(OrgService);
    const c = await org.createCompany(ctx, { code: 'PARTH', name: 'Parth Offset', gstin: gstin('24AAACP1234A1Z') });
    const plant = await org.createPlant(ctx, { companyId: c.id, code: 'AHD', name: 'Ahmedabad' });
    const pt = await app.get(PaperTypesService).create(ctx, { name: 'Art Card' });
    const cat = await app.get(CategoriesService).create(ctx, { name: 'Box', paperTypeIds: [pt.id] });
    const mode = await app.get(OrderModesService).create(ctx, { name: 'EMail' });
    const office = { kind: 'office', address: '17 B Mahal Industrial Estate', state: 'Maharashtra', city: 'Mumbai', district: 'Mumbai', pincode: '400093' };
    const factory = { kind: 'factory', name: 'Halol unit', address: 'Plot 25, GIDC', state: 'Gujarat', city: 'Halol', district: 'Panchmahal', pincode: '389350' };
    const client = await app.get(ClientsService).create(ctx, { name: 'Sun Pharma Ltd', gstin: '27AAPFU0939F1ZV', addresses: [office, factory] });
    const other = await app.get(ClientsService).create(ctx, { name: 'Zydus Lifesciences', addresses: [factory] });
    const products = app.get(ProductsService);
    const product = await products.create(ctx, { name: 'Pantop 40 carton', categoryId: cat.id, clientId: client.id, gsm: 300, rate: 12.5, size: '125 x 60 x 70' });
    const product2 = await products.create(ctx, { name: 'Pantop 20 carton', categoryId: cat.id, clientId: client.id, gsm: 280, rate: 9 });
    const otherProduct = await products.create(ctx, { name: 'Zyd carton', categoryId: cat.id, clientId: other.id, gsm: 300 });
    const pantone = await app.get(ItemsService).create(ctx, { itemType: 'ink', name: 'Pantone 186 C', hsnCode: '3215', gstRate: 18 });
    const opts = app.get(ProcessOptionsService);
    return {
      companyId: c.id, plant: plant.id, mode: mode.id, client: client.id, otherClient: other.id, address: client.addresses[1].id as string, product: product.id, boxProduct2: product2.id,
      otherProduct: otherProduct.id, paperType: pt.id, pantone: pantone.id,
      dripOff: (await opts.create(ctx, { kind: 'coating', name: 'Drip Off', needsPlate: true })).id, gloss: (await opts.create(ctx, { kind: 'coating', name: 'Gloss Varnish' })).id,
      matt: (await opts.create(ctx, { kind: 'lamination', name: 'Matt' })).id, perfect: (await opts.create(ctx, { kind: 'binding', name: 'Perfect' })).id,
    };
  });
  const hash = await bcrypt.hash('pw', 4);
  const roles: Record<string, string[]> = {
    // completedOrder_edit: may change a completed SOB (owner 2026-11-21: a right, never a role's name)
    sales: ['orderreceivedreport_create', 'orderreceivedreport_read', 'orderreceivedreport_update', 'salesOrderBooking_read', 'salesOrderBooking_update', 'coating_read', 'completedOrder_edit'],
    admin: ['*'],
  };
  const users: Record<string, { id: string; token: string }> = {};
  for (const [name, perms] of Object.entries(roles)) {
    const [{ id: roleId }] = (await owner.query(`insert into roles (tenant_id, name, permissions) values ($1, $2, $3) returning id`, [tenantId, name, perms])).rows;
    const [{ id }] = (await owner.query(`insert into users (tenant_id, user_name, name, password_hash) values ($1, $2, $2, $3) returning id`, [tenantId, name, hash])).rows;
    await owner.query('insert into user_roles (tenant_id, user_id, role_id) values ($1, $2, $3)', [tenantId, id, roleId]);
    users[name] = { id, token: (await http().post('/admin/auth/login').send({ userName: name, password: 'pw', company: 'parth' })).body.accessToken };
  }
  t = { tenantId, ...made, users };
});

describe('orders received', () => {
  test('numbered as the current app (OR-1 …), figures from the product, pending; several products: one order each, together', async () => {
    const o = await one({ deliveryClientId: t.client, deliveryAddressId: t.address, artworkNumber: 'PNT-40' });
    expect(o).toMatchObject({ number: 'OR-1', status: 'pending', gsm: 300, rate: 12.5, quantity: 10000, etcDays: 15, artworkKind: 'new', clientName: 'Sun Pharma Ltd', productName: 'Pantop 40 carton', orderModeName: 'EMail' });
    // The delivery address as it was when the order was taken
    expect(o.deliveryAddress).toBe('Halol unit, Plot 25, GIDC, Halol, Panchmahal, Gujarat 389350');
    const both = await take({ productId: undefined, productIds: [t.product, t.boxProduct2] });
    expect(both.map((x) => [x.number, x.productName, x.gsm, x.rate])).toEqual([['OR-2', 'Pantop 40 carton', 300, 12.5], ['OR-3', 'Pantop 20 carton', 280, 9]]);
    expect(await refusal(take({ productId: undefined, productIds: [t.product, t.boxProduct2], rate: 10 }))).toMatch(/^Several products take each product's own rate and GSM/);
    // One failing product: none of them is saved
    expect(await refusal(take({ productId: undefined, productIds: [t.boxProduct2, t.otherProduct] }))).toBe("Product PRD00003 (Zyd carton) is Zydus Lifesciences's, not Sun Pharma Ltd's");
    expect((await owner.query('select count(*)::int as n from orders_received')).rows[0].n).toBe(3);
  });

  test('orders taken at the same moment get different numbers, none skipped', async () => {
    // Every one is waited for (a failure leaves no transaction running into the next test)
    const settled = await Promise.allSettled(Array.from({ length: 6 }, () => one()));
    expect(settled.filter((r) => r.status === 'rejected').map((r) => (r as PromiseRejectedResult).reason?.message)).toEqual([]);
    const made = settled.map((r) => (r as PromiseFulfilledResult<Awaited<ReturnType<typeof one>>>).value);
    expect(made.map((o) => o.number).sort((a, b) => Number(a.slice(3)) - Number(b.slice(3)))).toEqual(Array.from({ length: 6 }, (_, i) => `OR-${i + 1}`));
  });

  test('checks: dates, the client\'s own active product, paper types of its category, delivery address of the delivery client, repeat orders name their artwork', async () => {
    expect(await refusal(one({ orderDate: daysAgo(-1) }))).toBe(`The order date can't be in the future (${daysAgo(-1)})`);
    expect(await refusal(one({ orderDate: daysAgo(7) }))).toMatch(/is more than 6 days back/);
    expect(await refusal(one({ orderDate: daysAgo(3), poDate: daysAgo(1) }))).toBe(`The PO date ${daysAgo(1)} is after the order date ${daysAgo(3)}: the client's PO comes first`);
    expect(await refusal(one({ productId: t.otherProduct }))).toBe("Product PRD00003 (Zyd carton) is Zydus Lifesciences's, not Sun Pharma Ltd's");
    expect(await refusal(one({ paperTypeId: randomUUID() }))).toBe("That paper type is not one of the Box category's");
    expect((await one({ paperTypeId: t.paperType })).paperTypeId).toBe(t.paperType);
    expect(await refusal(one({ deliveryClientId: t.otherClient, deliveryAddressId: t.address }))).toBe("That address is not one of the delivery client's");
    expect(await refusal(one({ artworkKind: 'repeat' }))).toBe('A repeat order names the artwork number it repeats');
    expect(await refusal(one({ etcDays: 400 }))).toBe('The ETC (estimated days to complete) is a whole number from 1 to 365');
    // A design number belongs to one product
    await one({ artworkNumber: 'PNT-40' });
    expect(await refusal(one({ productId: t.boxProduct2, artworkNumber: 'pnt-40' }))).toBe('Artwork number pnt-40 is already another product\'s (OR-2)');
    expect((await one({ artworkKind: 'repeat', artworkNumber: 'PNT-40' })).artworkKind).toBe('repeat');
    // A new order may be dated further back when the company allows it
    await owner.query(`insert into settings (tenant_id, key, value) values ($1, 'orders.max_days_back', '10')`, [t.tenantId]);
    expect((await one({ orderDate: daysAgo(7), poDate: daysAgo(8) })).orderDate).toBe(daysAgo(7));
  });

  test('batches: the order\'s quantity is their sum; each named once; kept by id on edits', async () => {
    expect(await refusal(one({ batchRequired: true }))).toBe('This order is in batches: give at least one batch');
    expect(await refusal(one({ batchRequired: true, quantity: 16000, batches: [{ name: 'B1', quantity: 50 }, { name: 'B2', quantity: 50 }] }))).toBe('The batches add up to 100, not the 16000 given: the order\'s quantity is its batches\' sum');
    const o = await one({ batchRequired: true, quantity: undefined, batches: [{ name: 'B1', quantity: 6000, mfgDate: '10/2026', expDate: '09/2028' }, { name: 'B2', quantity: 4000 }] });
    expect([o.quantity, o.batches.map((b) => [b.name, b.quantity, b.mfgDate])]).toEqual([10000, [['B1', 6000, '2026-10-01'], ['B2', 4000, null]]]);
    // Names swapped between the two kept batches, a third added: ids stay
    const edited = await inT((ctx) => flow().updateOrder(ctx, o.id, { batches: [{ ...o.batches[0], name: 'B2' }, { ...o.batches[1], name: 'B1' }, { name: 'B3', quantity: 500 }] }));
    expect(edited.batches.map((b) => [b.id === o.batches[0].id ? 'first' : b.id === o.batches[1].id ? 'second' : 'new', b.name, b.quantity])).toEqual([['first', 'B2', 6000], ['second', 'B1', 4000], ['new', 'B3', 500]]);
    expect(edited.quantity).toBe(10500);
    expect(quantityChanges.map((c) => [c.from, c.to])).toEqual([[10000, 10500]]);
    expect(await refusal(inT((ctx) => flow().updateOrder(ctx, o.id, { batchRequired: false })))).toBe('Batches are given but the order is not in batches (batchRequired)');
  });

  test('a rate or GSM other than the product\'s is the order\'s own, with its reason in the order\'s history; the product master never changes from an order (owner 2026-11-09, as SAP and Dynamics 365)', async () => {
    const first = await one();
    expect(await refusal(one({ rate: 13 }))).toMatch(/reason/i);
    const raised = await one({ rate: 13, rateChangeReason: 'Price Hike' });
    expect(raised.rate).toBe(13);
    const product = await inT((ctx) => app.get(ProductsService).get(ctx, t.product));
    expect(product.rate).toBe(12.5);
    expect((await owner.query(`select count(*)::int as n from outbox_events where type = 'PRODUCT.rate_change'`)).rows[0].n).toBe(0);
    const why = (await owner.query(`select reason, changes from change_log where doc_id = $1 and reason is not null`, [raised.id])).rows[0];
    expect(why.reason).toBe('Rate: Price Hike');
    // The order taken before keeps its rate; a new one takes the product's, still 12.5
    expect((await inT((ctx) => orders().get(ctx, first.id))).rate).toBe(12.5);
    expect((await one()).rate).toBe(12.5);
  });

  test('the duplicate PO warning (owner 2026-11-09, as SAP V4115): the same client, PO and product as an open order is refused with its code, naming it; taken when confirmed; not for another product or once cancelled', async () => {
    const first = await one({ poNo: 'DUP/PO/1', confirmDuplicate: false });
    const again = await inT((ctx) => orders().create(ctx, { plantId: t.plant, orderModeId: t.mode, clientId: t.client, productId: t.product, quantity: 500, poNo: ' dup/po/1 ', poDate: daysAgo(2) })).then(() => null, (e: DomainError) => [e.message, e.code]);
    expect(again).toEqual([`${first.number} already has this product on PO dup/po/1. Take it again as a new order? (To order more of the same, use its Update Quantity.)`, 'DUPLICATE_PO']);
    expect((await one({ poNo: 'DUP/PO/1', confirmDuplicate: true })).number).not.toBe(first.number);
    expect((await one({ poNo: 'DUP/PO/1', productId: t.boxProduct2, confirmDuplicate: false })).number).toBeTruthy();
    await inT((ctx) => orders().cancel(ctx, first.id, 'entered twice'));
  });

  test('the credit limit (owner 2026-11-09, as SAP credit management): over it an order is not completed; released with a reason by whoever holds the right, kept in its history; no limit, no check', async () => {
    const first = await one({ quantity: 6000 });
    await complete(first.id);
    await owner.query('update clients set credit_limit = 100000 where id = $1', [t.client]);
    // 6,000 × 12.5 already open, and 4,000 × 12.5 more: 1,25,000 against 1,00,000
    const second = await one({ quantity: 4000, poNo: 'SUN/PO/772' });
    const refused = await inT((ctx) => flow().completeOrder(ctx, second.id)).then(() => null, (e: DomainError) => [e.code, e.message]);
    expect(refused).toEqual(['CREDIT_LIMIT', 'Sun Pharma Ltd is over its credit limit: its open orders ₹75,000 and this one ₹50,000 make ₹1,25,000, the limit is ₹1,00,000. Someone who may release it does so with a reason']);
    const sales = await app.get(AuthService).principal(t.users.sales.token);
    expect(await refusal(inT((ctx) => flow().completeOrder(ctx, second.id, { actor: sales, releaseReason: 'the client paid by cheque today' })))).toMatch(/needs the right to \(orderreceivedreport_credit\)$/);
    const admin = await app.get(AuthService).principal(t.users.admin.token);
    expect(await refusal(inT((ctx) => flow().completeOrder(ctx, second.id, { actor: admin, releaseReason: 'ok' })))).toMatch(/at least 5 characters/);
    const done = await inT((ctx) => flow().completeOrder(ctx, second.id, { actor: admin, releaseReason: 'the client paid by cheque today' }));
    expect(done.order.status).toBe('complete');
    expect((await owner.query(`select reason from change_log where doc_id = $1 and changes::text like '%creditRelease%'`, [second.id])).rows[0].reason).toBe('the client paid by cheque today');
    // No limit: no check
    await owner.query('update clients set credit_limit = null where id = $1', [t.client]);
    expect((await complete((await one({ quantity: 9000, poNo: 'SUN/PO/773' })).id)).order.status).toBe('complete');
  });

  test('a first delivery promise (owner 2026-11-09): with a standard lead time set, an order due sooner is completed only saying why; none set, no check', async () => {
    await inT((ctx) => app.get(SettingsService).set(ctx, 'orders.standard_lead_days', 10));
    const rushed = await one({ etcDays: 4 });
    const refused = await inT((ctx) => flow().completeOrder(ctx, rushed.id)).then(() => null, (e: DomainError) => e.code);
    expect(refused).toBe('DUE_TOO_SOON');
    const done = await inT((ctx) => flow().completeOrder(ctx, rushed.id, { soonReason: 'the client agreed to a rush job' }));
    expect(done.order.status).toBe('complete');
    expect((await owner.query(`select reason from change_log where doc_id = $1 and changes::text like '%dueSoonerThanLeadTime%'`, [rushed.id])).rows[0].reason).toBe('the client agreed to a rush job');
    expect((await complete((await one({ etcDays: 15, poNo: 'SUN/PO/781' })).id)).order.status).toBe('complete');
    await inT((ctx) => app.get(SettingsService).set(ctx, 'orders.standard_lead_days', null));
    expect((await complete((await one({ etcDays: 2, poNo: 'SUN/PO/782' })).id)).order.status).toBe('complete');
  });

  test('completed: its SOB is made, pending, in the document flow; a cancelled order goes nowhere; nothing cancelled or reopened while its SOB is open', async () => {
    const o = await one();
    const { order, sob } = await complete(o.id);
    expect([order.status, sob.number, sob.status, sob.order.number]).toEqual(['complete', 'SOB-1', 'pending', 'OR-1']);
    const docFlow = await inT((ctx) => app.get(DocumentService).flow(ctx, o.id));
    expect(docFlow.filter((f) => f.relation === 'booked_as').map((f) => [f.label, f.depth])).toEqual([['SOB-1', 1]]);
    expect(docFlow.some((f) => f.relation === 'ordered_as')).toBe(true);
    expect(await refusal(complete(o.id))).toBe("Can't complete OR-1: it is complete");
    expect(await refusal(inT((ctx) => orders().cancel(ctx, o.id, 'client cancelled')))).toBe("Can't cancel OR-1: SOB-1 (pending) is still open. Deal with it first.");
    expect(await refusal(inT((ctx) => orders().reopen(ctx, o.id)))).toBe("Can't reopen OR-1: SOB-1 (pending) is still open. Deal with it first.");
    await inT((ctx) => sobs().cancel(ctx, sob.id, 'client cancelled'));
    // Its SOB cancelled, the order is back to pending by itself (TEAM's); completed again: a new SOB (the cancelled one stays)
    expect((await inT((ctx) => orders().get(ctx, o.id))).status).toBe('pending');
    expect((await complete(o.id)).sob.number).toBe('SOB-2');

    // A cancelled order can't be completed (the current app let it, and made its SOB)
    const dropped = await one();
    expect(await refusal(inT((ctx) => orders().cancel(ctx, dropped.id, '')))).toBe(`A reason is required to cancel ${dropped.number}`);
    const cancelled = await inT((ctx) => orders().cancel(ctx, dropped.id, 'duplicate of OR-1'));
    expect([cancelled.status, cancelled.cancelReason]).toEqual(['cancelled', 'duplicate of OR-1']);
    expect(await refusal(complete(dropped.id))).toBe(`Can't complete ${dropped.number}: it is cancelled`);
    expect(await refusal(inT((ctx) => flow().updateOrder(ctx, dropped.id, { quantity: 5 })))).toBe(`${dropped.number} is cancelled`);
    expect((await owner.query('select count(*)::int as n from sales_order_bookings')).rows[0].n).toBe(2);
  });

  test('client, product and plant are fixed once the order is complete; nothing is edited once a Job Card is made for it, open or completed (its quantity still follows Update Quantity)', async () => {
    const o = await one();
    const { sob } = await complete(o.id);
    expect(await refusal(inT((ctx) => flow().updateOrder(ctx, o.id, { productId: t.boxProduct2 })))).toBe('OR-1 is complete: its product can\'t change (cancel it and take a new order)');
    expect((await inT((ctx) => flow().updateOrder(ctx, o.id, { poNo: 'SUN/PO/772', reason: 'client re-issued the PO' }))).poNo).toBe('SUN/PO/772');
    const jc = await inT((ctx) => app.get(DocumentService).register(ctx, { id: randomUUID(), docType: 'JC', companyId: t.companyId, plantId: t.plant, from: { id: sob.id, relation: 'produced_by' } }));
    const locked = `Order Received cannot be edited after Job Card is generated (OR-1: Job Card ${jc.label})`;
    expect(await refusal(inT((ctx) => flow().updateOrder(ctx, o.id, { poNo: 'X' })))).toBe(locked);
    // As TEAM's: a completed Job Card still locks it (the order list and form read the same, jobCardsOf)
    const was = (await owner.query(`select status from documents where id = $1`, [jc.id])).rows[0].status;
    await owner.query(`update documents set status = 'completed' where id = $1`, [jc.id]);
    expect(await refusal(inT((ctx) => flow().updateOrder(ctx, o.id, { poNo: 'X' })))).toBe(locked);
    expect((await inT((ctx) => orders().jobCardsOf(ctx, [o.id]))).get(o.id)).toEqual([jc.label]);
    // Only a cancelled Job Card leaves it editable
    await owner.query(`update documents set status = 'cancelled' where id = $1`, [jc.id]);
    expect((await inT((ctx) => orders().jobCardsOf(ctx, [o.id]))).get(o.id)).toBeUndefined();
    expect((await inT((ctx) => flow().updateOrder(ctx, o.id, { extraNotes: 'card cancelled', reason: 'notes' }))).extraNotes).toBe('card cancelled');
    await owner.query(`update documents set status = $2 where id = $1`, [jc.id, was]);
    // The SOB's process may still be edited (an open Job Card follows it, owner decision 2026-10-30)
    expect((await inT((ctx) => sobs().update(ctx, sob.id, { sizeInMm: '125x60x70' }))).sizeInMm).toBe('125x60x70');
    const updated = await inT((ctx) => flow().updateQuantity(ctx, sob.id, { quantity: 16000, reason: 'client increased the order' }));
    expect(updated.order.quantity).toBe(16000);
  });
});

describe('ATTACK (robustness check 2026-11-03): a client\'s address an order delivers to', () => {
  test('taking it off the client is refused in words, never a database error; the client keeps it; other edits pass', async () => {
    await one({ deliveryClientId: t.client, deliveryAddressId: t.address, artworkNumber: 'ADDR-1' });
    const clients = () => app.get(ClientsService);
    const before = await inT((ctx) => clients().get(ctx, t.client));
    const office = before.addresses[0];
    const res = await refusal(inT((ctx) => clients().update(ctx, t.client, { addresses: [office] })));
    expect(res).toMatch(/^The address Halol unit is where .+ delivers: it stays on the client/);
    expect((await inT((ctx) => clients().get(ctx, t.client))).addresses.length).toBe(2);
    // Kept, and edited in place, it passes
    const edited = await inT((ctx) => clients().update(ctx, t.client, { addresses: [office, { ...before.addresses[1], pincode: '389351' }] }));
    expect(edited.addresses[1]).toMatchObject({ id: t.address, pincode: '389351' });
  });
});

describe('sales order bookings', () => {
  test('the process checked against the production options and the inks; completed only when it is said; its ArtWork made then (hook)', async () => {
    const { sob } = await complete((await one()).id);
    const edit = (input: Parameters<SobService['update']>[2]) => inT((ctx) => sobs().update(ctx, sob.id, input));
    // The box styles: Master › Process Options › Box style (the company's starting list, owner 2026-11-21), kept by id
    expect(await refusal(inT((ctx) => optionIdByName(ctx, 'box_style', 'Pillow')))).toBe('Box style Pillow is not in Master › Process Options › Box style: add it there first');
    expect(await refusal(edit({ boxStyleId: t.matt }))).toBe(`The box style: ${t.matt} is not a box style`);
    const crash = await inT((ctx) => optionIdByName(ctx, 'box_style', 'crash lock bottom'));
    expect(await refusal(edit({ front: { ...front, coatingIds: [t.matt] } }))).toBe(`The front coatings: ${t.matt} is not a coating`);
    expect(await refusal(edit({ front: { colors: { pantone: true }, pantoneInkIds: [t.dripOff] } }))).toBe(`The front Pantone inks: ${t.dripOff} is not an ink`);
    expect(await refusal(edit({ bindingId: t.matt }))).toBe(`The binding: ${t.matt} is not a binding`);
    expect(await refusal(inT((ctx) => flow().completeSob(ctx, sob.id)))).toBe('SOB-1 needs the process side (front, back or both) before it is completed');
    await edit({ processSide: 'both', front: { ...front, coatingIds: [t.dripOff] } });
    expect(await refusal(inT((ctx) => flow().completeSob(ctx, sob.id)))).toBe("SOB-1 needs the back side's colours before it is completed");
    // Owner 2026-11-21: a binding only where the category's Process form asks one (a box's does not)
    expect(await refusal(edit({ bindingId: t.perfect }))).toBe('Box asks no binding (Master › Category: Process form)');
    const done = await edit({
      boxStyleId: crash, sizeInMm: '125x60x70', back: { colors: { k: true, pantone: true }, pantoneInkIds: [t.pantone], laminationIds: [t.matt] }, dieCut: true,
      reason: 'as the client\'s spec sheet',
    });
    expect(done).toMatchObject({ boxStyleId: crash, boxStyle: 'Crash Lock Bottom', processSide: 'both', dieCut: true, back: { colors: { k: true, pantone: true }, pantoneInkIds: [t.pantone], laminationIds: [t.matt] } });
    const history = await owner.query(`select changes, reason from change_log where doc_id = $1 and action = 'update' order by seq`, [sob.id]);
    expect(history.rows.map((r) => [r.changes.map((c: { field: string }) => c.field).sort(), r.reason])).toEqual([[['front', 'processSide'], null], [['back', 'boxStyleId', 'dieCut', 'sizeInMm'], 'as the client\'s spec sheet']]);
    // Renamed on the master, the SOB shows the new name (it keeps the option, not its words)
    await inT((ctx) => app.get(ProcessOptionsService).update(ctx, crash, { name: 'Crash Lock' }));
    expect((await inT((ctx) => sobs().get(ctx, sob.id))).boxStyle).toBe('Crash Lock');
    await inT((ctx) => app.get(ProcessOptionsService).update(ctx, crash, { name: 'Crash Lock Bottom' }));

    const completed = await inT((ctx) => flow().completeSob(ctx, sob.id));
    expect([completed.status, completed.completedAt !== null]).toEqual(['complete', true]);
    expect(sobsCompleted).toEqual([{ sobId: sob.id, sobNumber: 'SOB-1', orderId: sob.orderId, orderNumber: 'OR-1' }]);
    // Its ArtWork is made and open: the SOB can't go back to pending until it is dealt with
    expect(await refusal(inT((ctx) => sobs().reopen(ctx, sob.id)))).toBe("Can't reopen SOB-1: A-1 (pending) is still open. Deal with it first.");
    // Cancelled (owner 2026-11-09, as SAP's rejection of an order line), it takes its open ArtWork with it, with its reason
    await inT((ctx) => sobs().cancel(ctx, sob.id, 'client cancelled'));
    const aw = (await owner.query(`select id from documents where doc_type = 'AW' and number = 'A-1'`)).rows[0].id;
    expect((await owner.query(`select status from documents where id = $1`, [aw])).rows[0].status).toBe('cancelled');
  });

  test('a product\'s usual specs (owner 2026-11-17): set on the master, wrong ones refused; a first SOB takes its style and grain; its approved SOB fills what is empty; a repeat order\'s SOB starts as the last approved one', async () => {
    const products = app.get(ProductsService);
    const setSpecs = (input: Parameters<ProductsService['update']>[2]) => inT((ctx) => products.update(ctx, t.boxProduct2, input));
    expect(await refusal(setSpecs({ boxStyleId: t.matt }))).toBe(`The box style: ${t.matt} is not a box style`);
    // Added on the master, it is offered (found by name in any case); made inactive, the product keeps it
    const pillow = await inT((ctx) => app.get(ProcessOptionsService).create(ctx, { kind: 'box_style', name: 'Pillow' }));
    expect(await inT((ctx) => optionIdByName(ctx, 'box_style', 'pillow'))).toBe(pillow.id);
    expect((await setSpecs({ boxStyleId: pillow.id })).boxStyle).toBe('Pillow');
    await inT((ctx) => app.get(ProcessOptionsService).setStatus(ctx, pillow.id, 0));
    expect((await setSpecs({ boxStyleId: pillow.id, ups: 4 })).boxStyle).toBe('Pillow');
    expect(await refusal(inT((ctx) => products.update(ctx, t.product, { boxStyleId: pillow.id })))).toBe('The box style: Pillow is inactive');
    await setSpecs({ boxStyleId: null, ups: null });
    expect(await refusal(setSpecs({ boardDirection: 'diagonal' }))).toBe('The grain is along the length or along the width');
    expect(await refusal(setSpecs({ ups: 0 }))).toBe('The usual UPS is a whole number from 1 to 500');
    await setSpecs({ boardDirection: 'along_width' });
    // A first SOB: its style and grain from the product (the style not set yet)
    const first = (await complete((await one({ productId: t.boxProduct2 })).id)).sob;
    expect(first).toMatchObject({ boardDirection: 'along_width', boxStyle: null, dieCut: false });
    const mailer = await inT((ctx) => optionIdByName(ctx, 'box_style', 'Mailer Box'));
    await inT((ctx) => sobs().update(ctx, first.id, { processSide: 'front', front, boxStyleId: mailer, boardDirection: 'along_length', dieCut: true, folding: true }));
    await inT((ctx) => flow().completeSob(ctx, first.id));
    // Approved: the product learns what it had not (the style); its own grain is kept
    expect(await inT((ctx) => products.get(ctx, t.boxProduct2))).toMatchObject({ boxStyle: 'Mailer Box', boardDirection: 'along_width', ups: null });
    const learnt = await owner.query(`select changes from change_log where doc_id = $1 and reason = $2`, [t.boxProduct2, `Its usual specs, from ${first.number}`]);
    expect(learnt.rows.map((r) => r.changes)).toEqual([[{ field: 'boxStyleId', from: null, to: mailer }]]);
    // A repeat order: its SOB starts as the last approved one, the whole process
    const repeat = (await complete((await one({ productId: t.boxProduct2, artworkKind: 'repeat', artworkNumber: 'DS-REP-1' })).id)).sob;
    expect(repeat).toMatchObject({ status: 'pending', processSide: 'front', boxStyle: 'Mailer Box', boardDirection: 'along_length', dieCut: true, folding: true, front: { colors: { c: true, m: true, y: true, k: true } } });
    const made = await owner.query(`select reason from change_log where doc_id = $1 and action = 'create'`, [repeat.id]);
    expect(made.rows[0].reason).toBe(`A repeat order: its process from ${first.number}`);
    // A new design: from the product, not from the last SOB
    const fresh = (await complete((await one({ productId: t.boxProduct2 })).id)).sob;
    expect(fresh).toMatchObject({ boxStyle: 'Mailer Box', boardDirection: 'along_width', dieCut: false, processSide: null });
  });

  test('Update Quantity: a reason; one batch takes the new quantity, several are each given and add up to it; the documents made from the order follow (hook) and it is announced (event)', async () => {
    const plain = await complete((await one()).id);
    const uq = (sobId: string, input: { quantity?: number; batches?: { id?: string; name: string; quantity: number }[]; reason?: string }) => inT((ctx) => flow().updateQuantity(ctx, sobId, input));
    expect(await refusal(uq(plain.sob.id, { quantity: 16000 }))).toBe('Say why the quantity changes (reason)');
    expect((await uq(plain.sob.id, { quantity: 16000, reason: 'client increased the order' })).order.quantity).toBe(16000);
    expect(await refusal(uq(plain.sob.id, { quantity: 16000, reason: 'again' }))).toBe('OR-1 already has 16000');

    // A batch typed in auto mode carries its months before the order is complete (the current app's rule)
    const dated = { mfgDate: '10/2026', expDate: '09/2028' };
    const undated = await one({ batchRequired: true, quantity: undefined, batches: [{ name: 'B1', quantity: 100 }] });
    expect(await refusal(complete(undated.id))).toBe(`Batch B1: give its Mfg date before completing ${undated.number}`);
    const single = await complete((await inT((ctx) => flow().updateOrder(ctx, undated.id, { batches: [{ ...undated.batches[0], ...dated }] }))).id);
    expect((await uq(single.sob.id, { quantity: 16000, reason: 'client increased the order' })).order.batches.map((b) => [b.name, b.quantity])).toEqual([['B1', 16000]]);

    const two = await one({ batchRequired: true, quantity: undefined, batches: [{ name: 'B1', quantity: 50, ...dated }, { name: 'B2', quantity: 50, ...dated }] });
    const { sob } = await complete(two.id);
    expect(await refusal(uq(sob.id, { quantity: 16000, reason: 'more' }))).toBe('OR-3 has 2 batches: give each one\'s new quantity (together 16000)');
    expect(await refusal(uq(sob.id, { quantity: 16000, reason: 'more', batches: [{ id: two.batches[0].id, name: 'B1', quantity: 50 }, { id: two.batches[1].id, name: 'B2', quantity: 50 }] })))
      .toBe('The batches add up to 100, not the 16000 given: the order\'s quantity is its batches\' sum');
    const after = await uq(sob.id, { quantity: 16000, reason: 'more', batches: [{ id: two.batches[0].id, name: 'B1', quantity: 8000 }, { id: two.batches[1].id, name: 'B2', quantity: 8000 }] });
    expect(after.order.batches.map((b) => [b.id, b.quantity])).toEqual([[two.batches[0].id, 8000], [two.batches[1].id, 8000]]);
    const change = quantityChanges.at(-1) as QuantityChange;
    expect(change).toMatchObject({ orderNumber: 'OR-3', sobId: sob.id, from: 100, to: 16000, batches: [{ name: 'B1', from: 50, to: 8000 }, { name: 'B2', from: 50, to: 8000 }], removedBatches: [] });
    expect(change.reason).toBe(`Update Quantity on ${sob.number}: more`);
    expect((await owner.query(`select count(*)::int as n from outbox_events where type = 'OR.quantity_change'`)).rows[0].n).toBe(3);

    await inT((ctx) => sobs().cancel(ctx, sob.id, 'client cancelled'));
    expect(await refusal(uq(sob.id, { quantity: 20000, reason: 'x' }))).toBe(`${sob.number} is cancelled`);
  });

  test('over HTTP, rights per step and per kind of production option; the order\'s document flow', async () => {
    const as = (name: string) => ({ Authorization: `Bearer ${t.users[name].token}` });
    const made = await http().post('/admin/orders-received').set(as('sales')).send({ plantId: t.plant, orderModeId: t.mode, clientId: t.client, productId: t.product, quantity: 5000 });
    expect([made.status, made.body.message, made.body.data[0].number]).toEqual([201, 'Order saved', 'OR-1']);
    const id = made.body.data[0].id;
    const done = await http().post(`/admin/orders-received/${id}/complete`).set(as('sales'));
    expect([done.status, done.body.data.sob.number]).toEqual([201, 'SOB-1']);
    const cancel = await http().post(`/admin/sales-order-bookings/${done.body.data.sob.id}/cancel`).set(as('sales')).send({ reason: 'x' });
    expect([cancel.status, cancel.body.message]).toEqual([403, 'You do not have the right to do this (salesOrderBooking_delete)']);
    expect((await http().get(`/admin/orders-received/${id}/flow`).set(as('sales'))).body.data.map((f: { label: string }) => f.label)).toEqual(['SOB-1']);
    expect((await http().get('/admin/sales-order-bookings?q=OR-1').set(as('sales'))).body.data.data.map((r: { number: string; orderNumber: string }) => [r.number, r.orderNumber])).toEqual([['SOB-1', 'OR-1']]);

    // Production options: each kind its own right (the current app's coating_*, lamination_* …)
    expect((await http().get('/admin/process-options?kind=coating').set(as('sales'))).body.data.data.map((o: { name: string; needsPlate: boolean }) => [o.name, o.needsPlate])).toEqual([['Drip Off', true], ['Gloss Varnish', false]]);
    expect((await http().get('/admin/process-options?kind=lamination').set(as('sales'))).status).toBe(403);
    expect((await http().get('/admin/process-options').set(as('sales'))).body.data.data.map((o: { kind: string }) => o.kind)).toEqual(['coating', 'coating']);
    expect((await http().post('/admin/process-options').set(as('sales')).send({ kind: 'coating', name: 'UV' })).status).toBe(403);
    const dup = await http().post('/admin/process-options').set(as('admin')).send({ kind: 'coating', name: 'drip off' });
    expect([dup.status, dup.body.message]).toEqual([409, 'Coating Drip Off already exists']);
    expect((await http().post('/admin/process-options').set(as('admin')).send({ kind: 'lamination', name: 'Gloss', needsPlate: true })).body.message).toBe('Only a coating may need its own plate');
  });
});

describe('the place of supply (owner decision 2026-10-31: shown, nothing taxed yet)', () => {
  test('on the order and its SOB: the client\'s GST state against the company\'s; another state (IGST), within the state (CGST + SGST), an SEZ unit, export; not known: said, never guessed', async () => {
    const as = (name: string) => ({ Authorization: `Bearer ${t.users[name].token}` });
    // Sun Pharma: its GSTIN is Maharashtra's (27); the company's Gujarat (24)
    const o = await one();
    expect(o.placeOfSupply).toEqual({
      supplyType: 'inter_state', label: 'Another state', taxes: 'IGST', sez: false, clientStateCode: '27', clientState: 'Maharashtra', companyStateCode: '24', companyState: 'Gujarat', note: null,
    });
    // Zydus has no GSTIN: its billing address's state (its only address: Halol, Gujarat)
    const z = await one({ clientId: t.otherClient, productId: t.otherProduct });
    expect(z.placeOfSupply).toMatchObject({ supplyType: 'intra_state', label: 'Within the state', taxes: 'CGST + SGST', clientStateCode: '24', clientState: 'Gujarat', note: null });

    // The order's answer and its SOB's
    const res = await http().get(`/admin/orders-received/${o.id}`).set(as('sales'));
    expect([res.status, res.body.data.placeOfSupply.label, res.body.data.placeOfSupply.taxes]).toEqual([200, 'Another state', 'IGST']);
    const { sob } = await complete(z.id);
    const sobRes = await http().get(`/admin/sales-order-bookings/${sob.id}`).set(as('sales'));
    expect([sobRes.status, sobRes.body.data.placeOfSupply, sobRes.body.data.order.placeOfSupply]).toEqual([200, z.placeOfSupply, z.placeOfSupply]);

    // An SEZ unit is another state even in Gujarat; an overseas client is an export
    const made = await inT(async (ctx) => {
      const clients = app.get(ClientsService);
      const products = app.get(ProductsService);
      const office = { kind: 'office', address: 'Plot 4, Dahej SEZ', state: 'Gujarat', city: 'Bharuch', district: 'Bharuch', pincode: '392130' };
      const sez = await clients.create(ctx, { name: 'Dahej SEZ Pharma', gstRegistrationType: 'sez', gstin: gstin('24AAACD4321B1Z'), addresses: [office] });
      const abroad = await clients.create(ctx, { name: 'Berlin Pharma GmbH', gstRegistrationType: 'overseas', taxId: 'DE811569869', addresses: [{ kind: 'office', address: 'Unter den Linden 1', country: 'Germany', pincode: '10117' }] });
      const cat = (await products.get(ctx, t.product)).categoryId;
      return {
        sez: (await products.create(ctx, { name: 'SEZ carton', categoryId: cat, clientId: sez.id, gsm: 300 })).id, sezClient: sez.id,
        abroad: (await products.create(ctx, { name: 'Export carton', categoryId: cat, clientId: abroad.id, gsm: 300 })).id, abroadClient: abroad.id,
      };
    }, 'admin');
    expect((await one({ clientId: made.sezClient, productId: made.sez })).placeOfSupply)
      .toMatchObject({ supplyType: 'inter_state', label: 'Another state (SEZ unit)', taxes: 'IGST', sez: true, clientStateCode: '24', companyStateCode: '24' });
    expect((await one({ clientId: made.abroadClient, productId: made.abroad })).placeOfSupply)
      .toEqual({ supplyType: 'export', label: 'Export', taxes: 'IGST', sez: false, clientStateCode: null, clientState: null, companyStateCode: '24', companyState: 'Gujarat', note: null });

    // A company without a GSTIN has no GST state: not known, and why (the order is still shown)
    const plain = await inT(async (ctx) => {
      const c = await app.get(OrgService).createCompany(ctx, { code: 'TRADE', name: 'Parth Trading' });
      return (await app.get(OrgService).createPlant(ctx, { companyId: c.id, code: 'SRT', name: 'Surat' })).id;
    }, 'admin');
    // The client's PO number is the first company's Customer PO: another company's Order never joins it
    await expect(one({ plantId: plain })).rejects.toThrow(/Customer PO CPO-\S+ of another company: use another PO number/);
    expect((await one({ plantId: plain, poNo: 'SUN/PO/TRADE-1' })).placeOfSupply).toEqual({
      supplyType: null, label: null, taxes: null, sez: false, clientStateCode: '27', clientState: 'Maharashtra', companyStateCode: null, companyState: null,
      note: 'The company has no GST state (no GSTIN): the place of supply can\'t be compared',
    });

    // Shown as the client stands now (nothing is taxed from it): Zydus registered in Maharashtra makes its order another state's
    await inT((ctx) => app.get(ClientsService).update(ctx, t.otherClient, { gstin: gstin('27AAACZ5678C1Z') }), 'admin');
    expect((await inT((ctx) => orders().get(ctx, z.id))).placeOfSupply).toMatchObject({ supplyType: 'inter_state', clientStateCode: '27' });
  });
});

describe('one customer PO, many products (architecture, section 2)', () => {
  const pos = (q: { q?: string; page?: number; limit?: number } = {}) => inT((ctx) => app.get(CustomerPoService).list(ctx, q, 'all'));

  test('Orders of one client and PO read as one, however the number was spaced or cased; another client\'s same number stays apart; no PO: not here', async () => {
    await take({ productId: undefined, productIds: [t.product, t.boxProduct2], poNo: '261030-G', poDate: '2026-11-05' });
    await take({ productId: t.product, poNo: ' 261030-g ', poDate: '2026-11-05' });
    await take({ clientId: t.otherClient, productId: t.otherProduct, poNo: '261030-G' });
    await take({ productId: t.product, poNo: null });
    const { data, pagination } = await pos();
    expect(pagination.total).toBe(2);
    const sun = data.find((r) => r.clientName === 'Sun Pharma Ltd');
    expect(sun).toMatchObject({ poNo: '261030-G', products: 3, totalQuantity: 30000, totalValue: 340000, unpriced: 0, datesDiffer: false, poDate: '2026-11-05' });
    expect(sun?.orders.map((o) => o.number)).toEqual(['OR-1', 'OR-2', 'OR-3']);
    expect(sun?.orders[0]).toMatchObject({ stage: 'Order Received', done: false, timing: 'On Track' });
  });

  test('a cancelled Order stays listed but out of the totals; a missing rate and differing dates are said; a search finds the whole PO', async () => {
    const [a] = await take({ productId: t.product, poNo: 'CPO-7', poDate: '2026-11-01', quantity: 1000 });
    await take({ productId: t.boxProduct2, poNo: 'CPO-7', poDate: '2026-11-02', quantity: 2000 });
    const [gone] = await take({ productId: t.product, poNo: 'CPO-7', quantity: 5000 });
    await inT((ctx) => app.get(OrdersService).cancel(ctx, gone.id, 'Client dropped it'));
    const [row] = (await pos()).data;
    expect(row).toMatchObject({ products: 2, totalQuantity: 3000, datesDiffer: true, poDate: '2026-11-01' });
    expect(row.orders.map((o) => [o.status, o.stage])).toEqual([['pending', 'Order Received'], ['pending', 'Order Received'], ['cancelled', null]]);
    await owner.query(`update orders_received set rate = null where id = $1`, [a.id]);
    expect((await pos()).data[0].unpriced).toBe(1);
    const found = await pos({ q: 'Pantop 20' });
    expect(found.data[0].orders).toHaveLength(3);
    expect((await pos({ q: 'no such thing' })).data).toEqual([]);
  });

  test('a PO with only cancelled Orders is gone; pages hold', async () => {
    for (const n of ['P1', 'P2', 'P3']) await take({ productId: t.product, poNo: n });
    const page = await pos({ limit: 2, page: 2 });
    expect([page.pagination.total, page.pagination.totalPages, page.data.length]).toEqual([3, 2, 1]);
    const [gone] = await take({ productId: t.product, poNo: 'ALL-OFF' });
    await inT((ctx) => orders().cancel(ctx, gone.id, 'Client dropped it'));
    expect((await pos({ q: 'ALL-OFF' })).data).toEqual([]);
  });
});

describe('SOB approval and revisions (final flow, step 3)', () => {
  const pending = async () => {
    const order = await one();
    await complete(order.id);
    const id = (await inT((ctx) => sobs().openOfOrder(ctx, order.id)))!.id;
    await inT((ctx) => sobs().update(ctx, id, { processSide: 'front', front: { colors: { c: true } } }));
    return id;
  };
  const rule = () => inT((ctx) => app.get(WorkflowService).createRule(ctx, { docType: 'SOB', name: 'Engineering head', steps: [{ label: 'Engineering head', permission: 'salesOrderBooking_approve' }] }));
  const artworks = async () => (await owner.query(`select count(*)::int as n from artworks`)).rows[0].n;

  test('with no rule, completing approves at once as before: V01 frozen, the ArtWork made', async () => {
    const id = await pending();
    const done = await inT((ctx) => flow().completeSob(ctx, id));
    expect([done.status, done.revision]).toEqual(['complete', 1]);
    expect(await artworks()).toBe(1);
    const list = await inT((ctx) => sobs().revisions(ctx, id));
    expect(list.map((r) => [r.label, r.reason])).toEqual([['V01', null]]);
  });

  test('with a rule it waits: no ArtWork, no change, until the approver decides; a rejection sends it back with the reason', async () => {
    await rule();
    const id = await pending();
    expect((await inT((ctx) => flow().completeSob(ctx, id))).status).toBe('pending_approval');
    expect(await artworks()).toBe(0);
    expect(await refusal(inT((ctx) => sobs().update(ctx, id, { comment: 'Late' })))).toMatch(/waiting for approval/);
    const who = await app.get(AuthService).principal(t.users.admin.token);
    expect((await inT((ctx) => app.get(WorkflowService).waitingOn(ctx, who, id)))).toMatchObject({ step: 'Engineering head', steps: 1 });
    await inT((ctx) => flow().decideSob(ctx, who, id, 'reject', 'Wrong board'), 'sales');
    expect((await inT((ctx) => sobs().get(ctx, id))).status).toBe('pending');
    await inT((ctx) => sobs().update(ctx, id, { comment: 'Fixed' }));
    await inT((ctx) => flow().completeSob(ctx, id));
    const done = await inT((ctx) => flow().decideSob(ctx, who, id, 'approve'), 'sales');
    expect([done.status, done.revision]).toEqual(['complete', 1]);
    expect(await artworks()).toBe(1);
    expect(await refusal(inT((ctx) => flow().decideSob(ctx, who, id, 'approve')))).toMatch(/not waiting for approval/);
  });

  test('someone without the step\'s right can\'t decide; taken back it can change again', async () => {
    await rule();
    const id = await pending();
    await inT((ctx) => flow().completeSob(ctx, id));
    const sales = await app.get(AuthService).principal(t.users.sales.token);
    expect(await refusal(inT((ctx) => flow().decideSob(ctx, sales, id, 'approve')))).toMatch(/right/);
    await inT((ctx) => sobs().recall(ctx, id));
    expect((await inT((ctx) => sobs().update(ctx, id, { comment: 'Changed' }))).comment).toBe('Changed');
    expect((await owner.query(`select status from approval_requests where doc_id = $1`, [id])).rows).toEqual([{ status: 'withdrawn' }]);
  });

  test('a change of an approved SOB is its next revision with the reason; the first stays as it was; board direction is checked', async () => {
    const id = await pending();
    await inT((ctx) => sobs().update(ctx, id, { boardDirection: 'along_length' }));
    await inT((ctx) => flow().completeSob(ctx, id));
    await inT((ctx) => sobs().update(ctx, id, { boardDirection: 'along_width', reason: 'Customer asked' }));
    const list = await inT((ctx) => sobs().revisions(ctx, id));
    expect(list.map((r) => [r.label, r.reason])).toEqual([['V02', 'Customer asked'], ['V01', null]]);
    const snaps = (await owner.query(`select revision, snapshot->>'boardDirection' as d from sob_revisions where sob_id = $1 order by revision`, [id])).rows;
    expect(snaps).toEqual([{ revision: 1, d: 'along_length' }, { revision: 2, d: 'along_width' }]);
    expect(await refusal(inT((ctx) => sobs().update(ctx, id, { boardDirection: 'sideways' })))).toMatch(/board direction/);
  });

  test('a completed SOB whose ArtWork is cancelled is reopened: back to pending, no longer completed', async () => {
    const id = await pending();
    await inT((ctx) => flow().completeSob(ctx, id));
    const awId = (await owner.query(`select id from artworks where sob_id = $1`, [id])).rows[0].id as string;
    await inT((ctx) => app.get(ArtworkService).cancel(ctx, awId, 'design dropped'), 'admin');
    const back = await inT((ctx) => sobs().reopen(ctx, id, 'process to change'));
    expect([back.status, back.completedAt]).toEqual(['pending', null]);
  });

  test('a change of an approved SOB (owner 2026-11-09, the ERP check): it says why; under a rule its approver makes it; a printing change sends its approved ArtWork back', async () => {
    const id = await pending();
    await inT((ctx) => flow().completeSob(ctx, id));
    const awId = (await owner.query(`select id from artworks where sob_id = $1`, [id])).rows[0].id as string;
    await owner.query(`update documents set status = 'approved' where id = $1`, [awId]);
    const awStatus = async () => (await owner.query(`select status from documents where id = $1`, [awId])).rows[0].status;
    // No reason: refused, nothing changes
    expect(await refusal(inT((ctx) => sobs().update(ctx, id, { comment: 'Rush' })))).toMatch(/is approved: say why it changes/);
    // A change that is not printing: the design stays approved
    await inT((ctx) => sobs().update(ctx, id, { comment: 'Rush', reason: 'Customer asked to rush' }));
    expect(await awStatus()).toBe('approved');
    // Printing changes: the client approved the design for the old colours, so it goes back with the reason said
    const sob = await inT((ctx) => sobs().get(ctx, id));
    await inT((ctx) => sobs().update(ctx, id, { front: { colors: { c: true, m: true } }, reason: 'Magenta added by the customer' }));
    expect(await awStatus()).toBe('correction_required');
    const why = (await owner.query(`select reason from change_log where doc_id = $1 and reason is not null order by seq desc limit 1`, [awId])).rows[0].reason as string;
    expect(why).toBe(`${sob.number} changed its front printing: approve the design again`);
    // Under an approval rule: only its approver changes it
    await rule();
    const sales = await app.get(AuthService).principal(t.users.sales.token);
    const admin = await app.get(AuthService).principal(t.users.admin.token);
    expect(await refusal(inT((ctx) => sobs().update(ctx, id, { comment: 'Later', reason: 'Customer asked again' }, sales)))).toMatch(/made by its approver \(salesOrderBooking_approve\)/);
    expect((await inT((ctx) => sobs().update(ctx, id, { comment: 'Later', reason: 'Customer asked again' }, admin))).comment).toBe('Later');
  });
});

describe('the Customer PO record (final flow, step 1)', () => {
  const cpos = () => app.get(CustomerPosService);
  const po = (o: object = {}) => ({ plantId: t.plant, clientId: t.client, orderModeId: t.mode, poNo: 'ABC/PO/2026/105', poDate: '2026-10-30', requestedDelivery: daysAhead(36), lines: [{ productId: t.product, paperTypeId: t.paperType, quantity: 1000 }, { productId: t.boxProduct2, paperTypeId: t.paperType, quantity: 2000, rate: 8.5, deliveryDate: daysAhead(30) }], ...o });
  const received = (o: object = {}) => inT((ctx) => cpos().create(ctx, po(o)));

  test('received: a commercial request with its lines and no Order yet; a client has one PO of a number, however spaced or cased', async () => {
    const p = await received();
    expect(p).toMatchObject({ status: 'received', requestedDelivery: daysAhead(36) });
    expect(p.number).toMatch(/^CPO-\d{4}-\d{4}$/);
    expect(p.lines.map((l) => [l.quantity, l.orderId])).toEqual([[1000, null], [2000, null]]);
    expect((await owner.query('select count(*)::int as n from orders_received')).rows[0].n).toBe(0);
    expect(await refusal(received({ poNo: ' abc/po/2026/105 ' }))).toMatch(/already entered/);
    expect((await inT((ctx) => cpos().create(ctx, po({ clientId: t.otherClient, lines: [{ productId: t.otherProduct, quantity: 1 }] })))).clientId).toBe(t.otherClient);
  });

  test('what it refuses: no product, another client\'s product, a bad quantity, delivery before the PO date', async () => {
    expect(await refusal(received({ lines: [] }))).toMatch(/at least one product/);
    expect(await refusal(received({ lines: [{ quantity: 1 }] }))).toMatch(/choose the product/);
    expect(await refusal(received({ lines: [{ productId: t.otherProduct, quantity: 1 }] }))).toMatch(/another client's product/);
    expect(await refusal(received({ lines: [{ productId: t.product, quantity: 1.5 }] }))).toMatch(/whole number/);
    expect(await refusal(received({ requestedDelivery: '2026-10-01' }))).toMatch(/can't be before/);
    // A line's own delivery date too (2026-11-26: it was taken before the PO date); a negative rate said in words
    expect(await refusal(received({ lines: [{ productId: t.product, quantity: 10, deliveryDate: '2026-10-01' }] }))).toBe('Line 1: the delivery date can\'t be before the PO date');
    expect(await refusal(received({ lines: [{ productId: t.product, quantity: 10, rate: -5 }] }))).toBe('Line 1: the rate is a number of 0 or more');
    expect(await refusal(received({ poDate: daysAhead(5), requestedDelivery: daysAhead(40) }))).toBe('The PO date can\'t be in the future: the date the client sent it');
    expect(await refusal(received({ poNo: ' ' }))).toMatch(/PO number is needed/);
  });

  test('a line\'s paper type goes to its Order; a PO is not accepted without one, and refuses one its category doesn\'t use', async () => {
    expect(await refusal(received({ lines: [{ productId: t.product, paperTypeId: randomUUID(), quantity: 1 }] }))).toMatch(/Line 1: that paper type is not one/);
    const p = await received({ poNo: 'NO/PAPER/1', lines: [{ productId: t.product, quantity: 100 }] });
    expect(await refusal(inT((ctx) => cpos().accept(ctx, p.id)))).toBe('Line 1: choose its paper type before accepting');
    await inT((ctx) => cpos().update(ctx, p.id, { lines: [{ productId: t.product, paperTypeId: t.paperType, quantity: 100 }] }));
    const done = await inT((ctx) => cpos().accept(ctx, p.id));
    const made = await inT((ctx) => orders().get(ctx, done.lines[0].orderId as string));
    expect(made.paperTypeId).toBe(t.paperType);
  });

  test('a line\'s artwork number (owner 2026-11-26: the SOB typed it again) is kept, its change in the history, and carried to its Order; at most 20 characters', async () => {
    expect(await refusal(received({ poNo: 'AW/LONG', lines: [{ productId: t.product, paperTypeId: t.paperType, quantity: 10, artworkNumber: 'X'.repeat(21) }] }))).toMatch(/^Line 1: the artwork number/);
    const p = await received({ poNo: 'AW/1', lines: [{ productId: t.product, paperTypeId: t.paperType, quantity: 100, artworkNumber: ' KF-ART-12 ' }, { productId: t.boxProduct2, paperTypeId: t.paperType, quantity: 200 }] });
    expect(p.lines.map((l) => l.artworkNumber)).toEqual(['KF-ART-12', null]);
    await inT((ctx) => cpos().update(ctx, p.id, { lines: [{ productId: t.product, paperTypeId: t.paperType, quantity: 100, artworkNumber: 'KF-ART-13' }, { productId: t.boxProduct2, paperTypeId: t.paperType, quantity: 200 }] }));
    const history = (await owner.query(`select changes from change_log where doc_id = $1 and action = 'update'`, [p.id])).rows.at(-1).changes;
    expect(history[0]).toMatchObject({ field: 'lines', from: [expect.objectContaining({ artworkNumber: 'KF-ART-12' }), expect.anything()], to: [expect.objectContaining({ artworkNumber: 'KF-ART-13' }), expect.anything()] });
    const done = await inT((ctx) => cpos().accept(ctx, p.id));
    const made = await Promise.all(done.lines.map((l) => inT((ctx) => orders().get(ctx, l.orderId as string))));
    expect(made.map((o) => o.artworkNumber)).toEqual(['KF-ART-13', null]);
  });

  test('changed while received; accepted, each line becomes an Order, carrying the rate, and the PO no longer changes', async () => {
    const p = await received();
    await inT((ctx) => cpos().update(ctx, p.id, { notes: 'Rush', lines: [{ productId: t.product, paperTypeId: t.paperType, quantity: 1500 }, { productId: t.boxProduct2, paperTypeId: t.paperType, quantity: 2000, rate: 8.5 }] }));
    const done = await inT((ctx) => cpos().accept(ctx, p.id));
    expect(done.status).toBe('accepted');
    const made = await Promise.all(done.lines.map((l) => inT((ctx) => orders().get(ctx, l.orderId as string))));
    expect(made.map((o) => [o.status, o.poNo, o.poDate, o.quantity, o.rate, o.customerPoId])).toEqual([['pending', p.poNo, '2026-10-30', 1500, 12.5, p.id], ['pending', p.poNo, '2026-10-30', 2000, 8.5, p.id]]);
    expect(await refusal(inT((ctx) => cpos().update(ctx, p.id, { notes: 'Late' })))).toMatch(/change its Orders instead/);
    expect(await refusal(inT((ctx) => cpos().accept(ctx, p.id)))).toMatch(/only a received PO/);
  });

  test('plant scope (owner 2026-11-09, the ERP check): a user of another plant can\'t read, change, accept or cancel a PO, nor make one or an Order here', async () => {
    const p = await received();
    const second = await inT((ctx) => app.get(OrgService).createPlant(ctx, { companyId: t.companyId, code: 'P2', name: 'Second Plant' }), null);
    const hash = await bcrypt.hash('pw', 4);
    const [{ id: roleId }] = (await owner.query(`insert into roles (tenant_id, name, permissions) values ($1, 'elsewhere', $2) returning id`, [t.tenantId, ['orderreceivedreport_create', 'orderreceivedreport_read', 'orderreceivedreport_update']])).rows;
    const [{ id: userId }] = (await owner.query(`insert into users (tenant_id, user_name, name, password_hash) values ($1, 'elsewhere', 'elsewhere', $2) returning id`, [t.tenantId, hash])).rows;
    await owner.query('insert into user_roles (tenant_id, user_id, role_id, company_id, plant_id) values ($1, $2, $3, $4, $5)', [t.tenantId, userId, roleId, t.companyId, second.id]);
    const token = (await http().post('/admin/auth/login').send({ userName: 'elsewhere', password: 'pw', company: 'parth' })).body.accessToken;
    const as = { Authorization: `Bearer ${token}` };
    const url = `/compat/admin/customer-pos/${legacyId(p.id)}`;
    expect((await http().get(url).set(as)).status).toBe(403);
    expect((await http().put(url).set(as).send({ notes: 'x' })).status).toBe(403);
    expect((await http().post(`${url}/accept`).set(as)).status).toBe(403);
    expect((await http().post(`${url}/cancel`).set(as).send({ reason: 'Not ours to cancel' })).status).toBe(403);
    const here = { plantId: legacyId(t.plant), clientId: legacyId(t.client), orderModeId: legacyId(t.mode), poNo: 'ELSE/1', poDate: '2026-10-30', lines: [{ productId: legacyId(t.product), paperTypeId: legacyId(t.paperType), quantity: 10 }] };
    expect((await http().post('/compat/admin/customer-pos').set(as).send(here)).status).toBe(403);
    // A plant the screen sends is checked: an Order of this plant is refused; the PO stays as it was
    expect((await http().post('/compat/admin/order-received').set(as).send({ plantId: legacyId(t.plant), client: legacyId(t.client), products: [legacyId(t.product)], totalQuantity: 10 })).status).toBe(403);
    expect((await inT((ctx) => cpos().get(ctx, p.id))).status).toBe('received');
    // The PO's own plant still works for its people
    expect((await http().get(url).set({ Authorization: `Bearer ${t.users.sales.token}` })).status).toBe(200);
  });

  test('a change keeps its lines in the history; two Accepts at once make the Orders once (owner 2026-11-09, the ERP check)', async () => {
    const p = await received();
    await inT((ctx) => cpos().update(ctx, p.id, { notes: 'Rush', lines: [{ productId: t.product, paperTypeId: t.paperType, quantity: 1500 }, { productId: t.boxProduct2, paperTypeId: t.paperType, quantity: 2000, rate: 8.5 }] }));
    const log = (await owner.query(`select changes from change_log where doc_id = $1 and action = 'update'`, [p.id])).rows[0].changes as { field: string; from: { quantity: number }[]; to: { quantity: number }[] }[];
    expect(log.map((c) => c.field).sort()).toEqual(['lines', 'notes']);
    const lines = log.find((c) => c.field === 'lines') as { from: { quantity: number }[]; to: { quantity: number }[] };
    expect([lines.from[0].quantity, lines.to[0].quantity]).toEqual([1000, 1500]);
    const results = await Promise.all([inT((ctx) => cpos().accept(ctx, p.id)).then(() => 'ok', (e: Error) => e.message), inT((ctx) => cpos().accept(ctx, p.id)).then(() => 'ok', (e: Error) => e.message)]);
    expect(results.filter((r) => r === 'ok')).toHaveLength(1);
    expect((await owner.query(`select count(*)::int as n from orders_received where customer_po_id = $1`, [p.id])).rows[0].n).toBe(2);
  });

  test('all or none: one line that can\'t become an Order leaves the PO received, with no Order', async () => {
    const p = await received();
    await owner.query(`update products set status = 0 where id = $1`, [t.boxProduct2]);
    expect(await refusal(inT((ctx) => cpos().accept(ctx, p.id)))).toMatch(/inactive/);
    await owner.query(`update products set status = 1 where id = $1`, [t.boxProduct2]);
    expect((await owner.query('select count(*)::int as n from orders_received')).rows[0].n).toBe(0);
    expect((await inT((ctx) => cpos().get(ctx, p.id))).status).toBe('received');
  });

  test('an Order taken directly joins its PO, or makes one, so a PO is never entered twice; moved to another number it moves', async () => {
    const a = await one({ poNo: 'DIRECT-1' });
    const b = await one({ productId: t.boxProduct2, poNo: ' direct-1 ' });
    expect(a.customerPoId).toBeTruthy();
    expect(b.customerPoId).toBe(a.customerPoId);
    const p = await inT((ctx) => cpos().get(ctx, a.customerPoId as string));
    expect([p.status, p.lines.length]).toEqual(['accepted', 2]);
    await inT((ctx) => orders().update(ctx, b.id, { quantity: 777 }));
    expect((await inT((ctx) => cpos().get(ctx, p.id))).lines[1].quantity).toBe(777);
    await inT((ctx) => orders().update(ctx, b.id, { poNo: 'DIRECT-2' }));
    expect((await inT((ctx) => cpos().get(ctx, p.id))).lines).toHaveLength(1);
    await inT((ctx) => orders().update(ctx, b.id, { poNo: null }));
    expect((await inT((ctx) => orders().get(ctx, b.id))).customerPoId).toBeNull();
  });

  test('cancelled only with no live Order; a cancelled PO takes no more Orders; older Orders are adopted once', async () => {
    const p = await received();
    await inT((ctx) => cpos().accept(ctx, p.id));
    expect(await refusal(inT((ctx) => cpos().cancel(ctx, p.id, 'Client withdrew it')))).toMatch(/Cancel its Orders first/);
    for (const l of (await inT((ctx) => cpos().get(ctx, p.id))).lines) await inT((ctx) => orders().cancel(ctx, l.orderId as string, 'Client withdrew it'));
    expect(await refusal(inT((ctx) => cpos().cancel(ctx, p.id, '')))).toBeTruthy();
    await inT((ctx) => cpos().cancel(ctx, p.id, 'Client withdrew it'));
    expect(await refusal(one({ poNo: p.poNo }))).toMatch(/is cancelled/);
    const old = await one({ poNo: 'OLD-1' });
    await owner.query(`update customer_po_lines set order_id = null where order_id = $1`, [old.id]);
    await owner.query(`delete from customer_po_lines where po_id = $1`, [old.customerPoId]);
    await owner.query(`update orders_received set customer_po_id = null where id = $1`, [old.id]);
    expect(await inT((ctx) => cpos().adoptOrders(ctx))).toEqual({ joined: 1 });
    expect(await inT((ctx) => cpos().adoptOrders(ctx))).toEqual({ joined: 0 });
    expect((await inT((ctx) => orders().get(ctx, old.id))).customerPoId).toBe(old.customerPoId);
  });

  test('each line\'s delivery date becomes its Order\'s due date, or the PO\'s; one already passed is refused, nothing made', async () => {
    const now = localToday('Asia/Kolkata');
    const later = (n: number) => localToday('Asia/Kolkata', new Date(Date.now() + n * 864e5));
    const p = await received({ poDate: now, requestedDelivery: later(30), lines: [{ productId: t.product, paperTypeId: t.paperType, quantity: 10 }, { productId: t.boxProduct2, paperTypeId: t.paperType, quantity: 20, deliveryDate: later(100) }] });
    const done = await inT((ctx) => cpos().accept(ctx, p.id));
    const made = await Promise.all(done.lines.map((l) => inT((ctx) => orders().get(ctx, l.orderId as string))));
    expect(made.map((o) => o.etcDays)).toEqual([30, 100]);
    expect(done.lines.map((l) => l.deliveryDate)).toEqual([later(30), later(100)]);
    const [row] = (await inT((ctx) => app.get(CustomerPoService).list(ctx, {}, 'all'))).data;
    expect(row.orders.map((o) => o.dueOn)).toEqual([later(30), later(100)]);
    expect(row.firstDueOn).toBe(later(30));
    // A PO older than the PO months back is refused when saved now; one whose delivery date passed is refused on Accept
    expect(await refusal(received({ poNo: 'LATE-0', poDate: '2026-01-01', requestedDelivery: '2026-02-01' }))).toMatch(/months back/);
    const old = await received({ poNo: 'LATE-1', poDate: daysAgo(20), requestedDelivery: daysAgo(5) });
    expect(await refusal(inT((ctx) => cpos().accept(ctx, old.id)))).toMatch(/has passed/);
    expect((await inT((ctx) => cpos().get(ctx, old.id))).status).toBe('received');
  });

  test('the list shows lines not yet ordered and the Orders made', async () => {
    const p = await received();
    const [before] = (await inT((ctx) => app.get(CustomerPoService).list(ctx, {}, 'all'))).data;
    expect(before).toMatchObject({ number: p.number, status: 'received', products: 2, totalQuantity: 3000, requestedDelivery: daysAhead(36) });
    expect(before.orders.map((o) => [o.status, o.number])).toEqual([['not_ordered', null], ['not_ordered', null]]);
    await inT((ctx) => cpos().accept(ctx, p.id));
    const [after] = (await inT((ctx) => app.get(CustomerPoService).list(ctx, {}, 'all'))).data;
    expect(after.orders.map((o) => o.stage)).toEqual(['Order Received', 'Order Received']);
  });

  test('the list\'s tabs (owner 2026-11-09): to accept, accepted, cancelled, each with its count; all is every live PO', async () => {
    const waiting = await received({ poNo: 'TAB-1' });
    const accepted = await received({ poNo: 'TAB-2' });
    await inT((ctx) => cpos().accept(ctx, accepted.id));
    const dropped = await received({ poNo: 'TAB-3' });
    await inT((ctx) => cpos().cancel(ctx, dropped.id, 'Entered twice'));
    const view = app.get(CustomerPoService);
    const numbers = async (status?: string) => (await inT((ctx) => view.list(ctx, { status }, 'all'))).data.map((r) => r.poNo).sort();
    expect([await numbers('received'), await numbers('accepted'), await numbers('cancelled'), await numbers()]).toEqual([['TAB-1'], ['TAB-2'], ['TAB-3'], ['TAB-1', 'TAB-2']]);
    expect(await inT((ctx) => view.counts(ctx, {}, 'all'))).toEqual({ total: 2, byStatus: { received: 1, accepted: 1, completed: 0, on_hold: 0, closed: 0, cancelled: 1 } });
    // The same search as the list
    expect(await inT((ctx) => view.counts(ctx, { q: 'TAB-2' }, 'all'))).toEqual({ total: 1, byStatus: { received: 0, accepted: 1, completed: 0, on_hold: 0, closed: 0, cancelled: 0 } });
    expect(waiting.status).toBe('received');
  });
});

describe('a job\'s material on its SOB', () => {
  test('a laminated process with nothing set up for its film stops nothing: the SOB completes (owner 2026-11-17: the film is typed on its Job Card)', async () => {
    const order = await one();
    await complete(order.id);
    const id = (await inT((ctx) => sobs().openOfOrder(ctx, order.id)))!.id;
    await inT((ctx) => sobs().update(ctx, id, { processSide: 'front', front: { colors: { c: true }, laminationIds: [t.matt] } }));
    await inT((ctx) => flow().completeSob(ctx, id));
  });
});
