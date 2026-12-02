/**
 * The order area's audit fixes (2026-11-28): a Customer PO's ordered lines kept through a Change (no second Order on
 * Accept); a PO refused when saved with what its Accept refuses; the order limits read at the order's plant; a batch's
 * manufacturing month checked on the server; Update Quantity's refusal in words; the ETC and close rights the same on
 * every route; a complete order's paper type and GSM kept while a Job Sheet is open; an SOB waiting for approval taken
 * back from its page; its process changes kept in its history.
 */
import { randomUUID } from 'node:crypto';
import type { INestApplication } from '@nestjs/common';
import bcrypt from 'bcryptjs';
import { Pool } from 'pg';
import { afterAll, beforeAll, beforeEach, describe, expect, inject, test } from 'vitest';
import { legacyId } from '../src/compat/compat-ids';
import { DocumentTypeRegistry } from '../src/core/documents/document-types';
import { DocumentService } from '../src/core/documents/documents.service';
import { defineLifecycle } from '../src/core/documents/lifecycle';
import { DomainError } from '../src/core/domain-error';
import { OrgService } from '../src/core/org/org.service';
import { SettingsService } from '../src/core/settings/settings.service';
import { WorkflowService } from '../src/core/workflow/workflow.service';
import { gstinCheckChar } from '../src/core/tax/gstin';
import { Ctx, DbService } from '../src/db/db.service';
import { localToday } from '../src/common/local-dates';
import { CategoriesService } from '../src/modules/masters/categories.service';
import { ClientsService } from '../src/modules/masters/clients.service';
import { OrderModesService } from '../src/modules/masters/order-modes.service';
import { PaperTypesService } from '../src/modules/masters/paper-types.service';
import { ProcessOptionsService } from '../src/modules/masters/process-options.service';
import { ProductsService } from '../src/modules/masters/products.service';
import { CustomerPosService } from '../src/modules/sales/customer-pos.service';
import { OrderFlowService } from '../src/modules/sales/order-flow.service';
import { OrderInput, OrdersService } from '../src/modules/sales/orders.service';
import { SobService } from '../src/modules/sales/sob.service';
import { startApp } from './helpers';

let app: INestApplication;
let http: Awaited<ReturnType<typeof startApp>>['http'];
let owner: Pool;
let db: DbService;
let t: { tenantId: string; companyId: string; plant: string; mode: string; client: string; product: string; product2: string; paperType: string; gloss: string; users: Record<string, { id: string; token: string }> };

const gstin = (first14: string) => first14 + gstinCheckChar(first14);
const refusal = (p: Promise<unknown>) => p.then(() => null, (e: Error & { cause?: Error }) => (e instanceof DomainError ? e.message : e.cause?.message || e.message));
const inT = <T>(work: (ctx: Ctx) => Promise<T>, name = 'admin') => db.inContext({ tenantId: t.tenantId, userId: t.users[name].id }, work);
const daysAgo = (n: number) => localToday('Asia/Kolkata', new Date(Date.now() - n * 864e5));
const daysAhead = (n: number) => localToday('Asia/Kolkata', new Date(Date.now() + n * 864e5));
const orders = () => app.get(OrdersService);
const flow = () => app.get(OrderFlowService);
const cpos = () => app.get(CustomerPosService);
const one = async (input: Partial<OrderInput> = {}) => (await inT((ctx) => orders().create(ctx, { plantId: t.plant, orderModeId: t.mode, clientId: t.client, productId: t.product, quantity: 1000, poNo: 'AUD/1', poDate: daysAgo(2), confirmDuplicate: true, ...input })))[0];
const as = (name: string) => ({ Authorization: `Bearer ${t.users[name].token}` });

beforeAll(async () => {
  ({ app, http } = await startApp());
  owner = new Pool({ connectionString: inject('ownerUrl') });
  db = app.get(DbService);
  const types = app.get(DocumentTypeRegistry);
  // A stand-in for production's Job Sheet when the app has none registered
  if (!types.has('JS')) types.register({ type: 'JS', label: 'Job Sheet', numberPattern: 'JS-{#}', readRights: ['jobSheetPreparation_read'], lifecycle: defineLifecycle({ initial: 'pending', closed: ['cancelled'], actions: { cancel: { from: ['pending'], to: 'cancelled' } } }) });
});
afterAll(async () => { await app.close(); await owner.end(); });

beforeEach(async () => {
  await owner.query(`truncate table ${(await owner.query(`select string_agg(quote_ident(tablename), ', ') as t from pg_tables where schemaname = 'public'`)).rows[0].t} restart identity cascade`);
  const [{ id: tenantId }] = (await owner.query(`insert into tenants (code, name) values ('parth', 'Parth Offset') returning id`)).rows;
  const made = await db.inContext({ tenantId }, async (ctx) => {
    const org = app.get(OrgService);
    const c = await org.createCompany(ctx, { code: 'PARTH', name: 'Parth Offset', gstin: gstin('24AAACP1234A1Z') });
    const plant = await org.createPlant(ctx, { companyId: c.id, code: 'AHD', name: 'Ahmedabad' });
    const pt = await app.get(PaperTypesService).create(ctx, { name: 'Art Card' });
    const cat = await app.get(CategoriesService).create(ctx, { name: 'Box', paperTypeIds: [pt.id] });
    const mode = await app.get(OrderModesService).create(ctx, { name: 'EMail' });
    const client = await app.get(ClientsService).create(ctx, { name: 'Sun Pharma Ltd', addresses: [{ kind: 'office', address: '17 B Mahal Industrial Estate', state: 'Maharashtra', city: 'Mumbai', district: 'Mumbai', pincode: '400093' }] });
    const products = app.get(ProductsService);
    const product = await products.create(ctx, { name: 'Pantop 40 carton', categoryId: cat.id, clientId: client.id, gsm: 300, rate: 12.5 });
    const product2 = await products.create(ctx, { name: 'Pantop 20 carton', categoryId: cat.id, clientId: client.id, gsm: 280, rate: 9 });
    const gloss = await app.get(ProcessOptionsService).create(ctx, { kind: 'coating', name: 'Gloss Varnish' });
    return { companyId: c.id, plant: plant.id, mode: mode.id, client: client.id, product: product.id, product2: product2.id, paperType: pt.id, gloss: gloss.id };
  });
  const hash = await bcrypt.hash('pw', 4);
  const roles: Record<string, string[]> = {
    sales: ['orderreceivedreport_create', 'orderreceivedreport_read', 'orderreceivedreport_update', 'salesOrderBooking_read', 'salesOrderBooking_update', 'completedOrder_edit'],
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

describe('a Customer PO with an Order on it', () => {
  const po = (o: object = {}) => ({ plantId: t.plant, clientId: t.client, orderModeId: t.mode, poNo: 'CPO/AUD/1', poDate: daysAgo(3), requestedDelivery: daysAhead(30), lines: [{ productId: t.product, paperTypeId: t.paperType, quantity: 500 }], ...o });

  test('a Change keeps the line an Order taken directly is on; Accept makes no second Order for it', async () => {
    const p = await inT((ctx) => cpos().create(ctx, po()));
    // Taken directly with the same PO number: it joins the PO still received
    const direct = await one({ productId: t.product2, poNo: p.poNo });
    const joined = await inT((ctx) => cpos().get(ctx, p.id));
    expect(joined.lines.map((l) => [l.productId, l.orderId])).toEqual([[t.product, null], [t.product2, direct.id]]);
    // Changed as the screen sends it (its lines as loaded, the first one changed): the ordered line keeps its Order
    const lines = joined.lines.map((l) => ({ productId: l.productId, paperTypeId: l.paperTypeId, quantity: l.quantity, rate: l.rate, deliveryDate: l.deliveryDate, artworkNumber: l.artworkNumber }));
    const changed = await inT((ctx) => cpos().update(ctx, p.id, { lines: [{ ...lines[0], quantity: 600 }, lines[1]] }));
    expect(changed.lines.map((l) => [l.quantity, l.orderId])).toEqual([[600, null], [1000, direct.id]]);
    // Its figures are its Order's: changed here, refused; taken off, refused while that Order is live
    expect(await refusal(inT((ctx) => cpos().update(ctx, p.id, { lines: [lines[0], { ...lines[1], quantity: 5 }] })))).toBe(`Line 2: Pantop 20 carton is already Order ${direct.number}: change it on that Order`);
    expect(await refusal(inT((ctx) => cpos().update(ctx, p.id, { lines: [lines[0]] })))).toBe(`Pantop 20 carton is already Order ${direct.number}: it stays on this PO. Cancel that Order first to take it off`);
    const done = await inT((ctx) => cpos().accept(ctx, p.id));
    expect(done.status).toBe('accepted');
    expect((await owner.query(`select count(*)::int as n from orders_received where product_id = $1`, [t.product2])).rows[0].n).toBe(1);
    expect((await owner.query(`select count(*)::int as n from orders_received where customer_po_id = $1`, [p.id])).rows[0].n).toBe(2);
  });

  test('a line that lost its Order (before the fix) takes it back on Accept, no second Order', async () => {
    const p = await inT((ctx) => cpos().create(ctx, po()));
    const direct = await one({ productId: t.product2, poNo: p.poNo });
    await owner.query(`update customer_po_lines set order_id = null where order_id = $1`, [direct.id]);
    const done = await inT((ctx) => cpos().accept(ctx, p.id));
    expect(done.lines.find((l) => l.productId === t.product2)?.orderId).toBe(direct.id);
    expect((await owner.query(`select count(*)::int as n from orders_received where product_id = $1`, [t.product2])).rows[0].n).toBe(1);
  });

  test('saved only with what its Accept takes: a rate of 4 decimals, an active mode, a PO date within the months back, a delivery within 365 days', async () => {
    const save = (o: object) => refusal(inT((ctx) => cpos().create(ctx, po(o))));
    expect(await save({ lines: [{ productId: t.product, paperTypeId: t.paperType, quantity: 10, rate: 0.18555 }] })).toBe('Line 1: the rate has at most 4 decimals');
    expect(await save({ poNo: 'R4', lines: [{ productId: t.product, paperTypeId: t.paperType, quantity: 10, rate: 0.1855 }] })).toBeNull();
    expect(await save({ poNo: 'OLD', poDate: daysAgo(200) })).toMatch(/is more than 3 months back$/);
    expect(await save({ poNo: 'FAR', requestedDelivery: daysAhead(400) })).toBe('The delivery date is more than 365 days away: an Order is made within that');
    expect(await save({ poNo: 'FAR2', lines: [{ productId: t.product, paperTypeId: t.paperType, quantity: 10, deliveryDate: daysAhead(366) }] })).toBe('Line 1: the delivery date is more than 365 days away: an Order is made within that');
    await owner.query(`update order_modes set status = 0 where id = $1`, [t.mode]);
    expect(await save({ poNo: 'MODE' })).toBe('Order mode EMail is inactive');
  });

  test('due today is said as today, not "passed"', async () => {
    const p = await inT((ctx) => cpos().create(ctx, po({ poNo: 'TODAY', poDate: daysAgo(1), requestedDelivery: localToday('Asia/Kolkata') })));
    expect(await refusal(inT((ctx) => cpos().accept(ctx, p.id)))).toBe('Line 1: the delivery date is today: an Order needs at least a day. Change it before accepting');
  });
});

describe('an order\'s limits and rights', () => {
  test('the order limits are the order\'s company\'s (as the form reads them)', async () => {
    await inT((ctx) => app.get(SettingsService).set(ctx, 'orders.max_days_back', 1, { companyId: t.companyId }));
    expect(await refusal(one({ orderDate: daysAgo(3), poDate: daysAgo(3) }))).toMatch(/is more than 1 days back/);
    await inT((ctx) => app.get(SettingsService).set(ctx, 'orders.default_days_to_deliver', 21, { companyId: t.companyId, plantId: t.plant }));
    expect((await one()).etcDays).toBe(21);
  });

  test('a batch\'s manufacturing month no older than the setting allows; a kept batch keeps its month', async () => {
    const old = daysAgo(200).slice(0, 7).split('-').reverse().join('/');
    expect(await refusal(one({ batchRequired: true, quantity: undefined, batches: [{ name: 'B1', quantity: 1000, mfgDate: old }] }))).toMatch(/^Batch B1: its manufacturing month .* is more than 3 months back$/);
    const o = await one({ batchRequired: true, quantity: undefined, batches: [{ name: 'B1', quantity: 1000, mfgDate: daysAgo(1).slice(0, 7).split('-').reverse().join('/') }] });
    await owner.query(`update order_batches set mfg_date = $1 where order_id = $2`, [`${daysAgo(200).slice(0, 7)}-01`, o.id]);
    const again = await inT((ctx) => orders().get(ctx, o.id));
    const edited = await inT((ctx) => flow().updateOrder(ctx, o.id, { batches: again.batches.map((b) => ({ ...b, quantity: 1200 })) }));
    expect(edited.quantity).toBe(1200);
  });

  test('Update Quantity with another field is refused in words (422), not a server error', async () => {
    const o = await one();
    const e = await inT((ctx) => orders().update(ctx, o.id, { quantity: 5, poNo: 'X' }, { quantityOnly: true })).then(() => null, (err: DomainError) => err);
    expect([e instanceof DomainError, e?.message, e?.httpStatus]).toEqual([true, 'Update Quantity changes only the quantity and batches', 422]);
  });

  test('the days to deliver need their own right on the platform route too', async () => {
    const o = await one();
    const res = await http().patch(`/admin/orders-received/${o.id}`).set(as('sales')).send({ etcDays: 20 });
    expect([res.status, res.body.message]).toEqual([403, `You do not have the right to change ${o.number}'s days to deliver for this company / plant (orderreceivedreport_etc)`]);
    expect((await http().patch(`/admin/orders-received/${o.id}`).set(as('sales')).send({ quantity: 1200 })).status).toBe(200);
    expect((await http().patch(`/admin/orders-received/${o.id}`).set(as('admin')).send({ etcDays: 20 })).body.data.etcDays).toBe(20);
    // Reopen for dispatch: the close right, as on the order's page
    expect((await http().post(`/admin/orders-received/${o.id}/reopen-for-dispatch`).set(as('sales')).send({ reason: 'more pieces asked' })).status).toBe(403);
  });

  test('a complete order grown over its client\'s credit limit: checked again only when the factory asks it, released with a reason by who may', async () => {
    // 1000 at ₹12.5: ₹12,500 under a ₹20,000 limit
    await owner.query('update clients set credit_limit = 20000 where id = $1', [t.client]);
    const o = await one();
    const { sob } = await inT((ctx) => flow().completeOrder(ctx, o.id));
    const grow = (who: string, newQuantity: number, extra: object = {}) => http().put(`/compat/admin/sales-order-booking/${legacyId(sob.id)}/update-quantity`).set(as(who)).send({ newQuantity, reason: 'Client asked for more', ...extra });
    // Off (as before): grown past the limit without a word
    expect((await grow('sales', 2000)).body.status).toBe(true);
    await inT((ctx) => app.get(SettingsService).set(ctx, 'orders.credit_check_on_increase', true, { companyId: t.companyId }));
    const refused = await grow('sales', 3000);
    expect([refused.status, refused.body.errorCode, refused.body.message]).toEqual([409, 'CREDIT_LIMIT', 'Sun Pharma Ltd is over its credit limit: its open orders ₹0 and this one ₹37,500 make ₹37,500, the limit is ₹20,000. Someone who may release it does so with a reason']);
    expect((await inT((ctx) => orders().get(ctx, o.id))).quantity).toBe(2000);
    // Released: only by who holds the credit right, with a reason kept in the order's history
    expect((await grow('sales', 3000, { creditReleaseReason: 'Accounts agreed to it' })).status).toBe(403);
    expect((await grow('admin', 3000, { creditReleaseReason: 'Accounts agreed to it' })).body.status).toBe(true);
    expect((await owner.query(`select reason from change_log where doc_id = $1 and changes::text like '%creditRelease%'`, [o.id])).rows.map((r) => r.reason)).toEqual(['Accounts agreed to it']);
    // A smaller order is never checked
    expect((await grow('sales', 2500)).body.status).toBe(true);
  });

  test('a complete order\'s GSM and paper type stay while a Job Sheet is open on it', async () => {
    const o = await one({ paperTypeId: t.paperType });
    const { sob } = await inT((ctx) => flow().completeOrder(ctx, o.id));
    const sheet = await inT((ctx) => app.get(DocumentService).register(ctx, { id: randomUUID(), docType: 'JS', companyId: t.companyId, plantId: t.plant, from: { id: sob.id, relation: 'planned_on' } }));
    expect(await refusal(inT((ctx) => flow().updateOrder(ctx, o.id, { gsm: 350, gsmChangeReason: 'GSM Change' })))).toBe(`${o.number}'s GSM can't change: Job Sheet ${sheet.label} is open on it. Cancel the sheet first`);
    // Its PO number still changes (the sheet does not take it)
    expect((await inT((ctx) => flow().updateOrder(ctx, o.id, { poNo: 'AUD/2' }))).poNo).toBe('AUD/2');
  });
});

describe('the SOB page', () => {
  test('an SOB waiting for approval is taken back by its page, which sends its whole form', async () => {
    const o = await one();
    const { sob } = await inT((ctx) => flow().completeOrder(ctx, o.id));
    await inT((ctx) => app.get(WorkflowService).createRule(ctx, { docType: 'SOB', name: 'Engineering head', steps: [{ label: 'Engineering head', permission: 'salesOrderBooking_approve' }] }));
    await inT((ctx) => app.get(SobService).update(ctx, sob.id, { processSide: 'front', front: { colors: { c: true } } }));
    await inT((ctx) => flow().completeSob(ctx, sob.id));
    expect((await inT((ctx) => app.get(SobService).get(ctx, sob.id))).status).toBe('pending_approval');
    const res = await http().patch(`/compat/admin/sales-order-booking/${legacyId(sob.id)}`).set(as('sales')).send({ salesOrderBookingStatus: 'pending', sizeInMm: '120 x 60 x 70' });
    expect(res.body.status).toBe(true);
    const after = await inT((ctx) => app.get(SobService).get(ctx, sob.id));
    expect([after.status, after.sizeInMm]).toEqual(['pending', '120 x 60 x 70']);
  });

  test('an approved SOB\'s process change is in its Process Selection Change History after a reload', async () => {
    const o = await one();
    const { sob } = await inT((ctx) => flow().completeOrder(ctx, o.id));
    await inT((ctx) => app.get(SobService).update(ctx, sob.id, { processSide: 'front', front: { colors: { c: true } } }));
    await inT((ctx) => flow().completeSob(ctx, sob.id));
    const admin = await inT((ctx) => app.get(SobService).get(ctx, sob.id));
    expect(admin.status).toBe('complete');
    await inT((ctx) => app.get(SobService).update(ctx, sob.id, { front: { colors: { c: true, k: true }, coatingIds: [t.gloss] }, reason: 'Client asked for gloss' }));
    const res = await http().get(`/compat/admin/sales-order-booking/${legacyId(sob.id)}`).set(as('sales'));
    const logs = res.body.data.processSelectionLogs;
    expect(logs).toHaveLength(1);
    expect(logs[0]).toMatchObject({ reason: 'Client asked for gloss', updatedByName: 'admin' });
    expect(logs[0].previousSelection).toEqual(expect.arrayContaining(['Front printing: C', 'Front coating: none']));
    expect(logs[0].newSelection).toEqual(expect.arrayContaining(['Front printing: C, K', 'Front coating: Gloss Varnish']));
  });
});
