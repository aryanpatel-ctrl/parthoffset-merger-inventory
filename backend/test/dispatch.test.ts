/**
 * Dispatches and shipping labels on the database: a draft against an order (the figures each line keeps, the flow
 * order → dispatch, the PO number and ship-to address from the order, the challan once per company whatever its
 * case, freed when cancelled); the lines refused (an order not complete, without a Job Card, of another client or
 * plant, batches, repeats, beyond what was produced); dispatched in parts, the order closed once fully dispatched (no
 * more goes, no edit, no cancel), opened again when a dispatch is cancelled; reopened, more than ordered goes up to what
 * its Job Cards produced (Completed (Extra), owner decision 2026-10-31); an order in batches per batch, its
 * quantity never below what went, a batch on a dispatch never taken off, one only on a cancelled one cleared;
 * transport details only once dispatched (a whole-document save changing only them is taken); two dispatches of one
 * order at once; rights by plant over HTTP, checked before anything of another plant's orders is said; labels filled
 * from a dispatched line, their boxes and print data, edited, deleted and kept.
 */
import type { INestApplication } from '@nestjs/common';
import bcrypt from 'bcryptjs';
import { Pool } from 'pg';
import { afterAll, beforeAll, beforeEach, describe, expect, inject, test } from 'vitest';
import { AccessService } from '../src/core/authz/access.service';
import { DocumentService } from '../src/core/documents/documents.service';
import { DomainError } from '../src/core/domain-error';
import { OrgService } from '../src/core/org/org.service';
import { CustomerReturnService } from '../src/modules/dispatch/customer-return.service';
import { SettingsService } from '../src/core/settings/settings.service';
import { gstinCheckChar } from '../src/core/tax/gstin';
import { Ctx, DbService } from '../src/db/db.service';
import { DispatchInput, DispatchService, OVER_DELIVERY_PCT } from '../src/modules/dispatch/dispatch.service';
import { ShippingLabelService } from '../src/modules/dispatch/shipping-label.service';
import { localToday } from '../src/common/local-dates';
import { CategoriesService } from '../src/modules/masters/categories.service';
import { ClientsService } from '../src/modules/masters/clients.service';
import { ItemsService } from '../src/modules/masters/items.service';
import { StockLedgerService } from '../src/modules/stock/stock-ledger.service';
import { OrderModesService } from '../src/modules/masters/order-modes.service';
import { PaperTypesService } from '../src/modules/masters/paper-types.service';
import { ProductsService } from '../src/modules/masters/products.service';
import { JobCardService } from '../src/modules/production/job-card.service';
import { JobSheetInput, JobSheetService } from '../src/modules/production/job-sheet.service';
import { OrderFlowService } from '../src/modules/sales/order-flow.service';
import { OrderInput, OrdersService } from '../src/modules/sales/orders.service';
import { SobService } from '../src/modules/sales/sob.service';
import { gangApproved } from './fixtures/gang';
import { startApp } from './helpers';

/** These sheets have no imposed PDF: completed with the reason, their inks asked at 1 Kg a colour (JobSheetService.complete) */
const NO_PDF = { withoutPdfReason: 'No PDF in this test: inks at 1 Kg a colour' };

let app: INestApplication;
let http: Awaited<ReturnType<typeof startApp>>['http'];
let owner: Pool;
let db: DbService;
let t: {
  tenantId: string; companyId: string; ahd: string; vapi: string; mode: string; client: string; delta: string; product: string; product2: string; product3: string; deltaProduct: string;
  paper: string; users: Record<string, { id: string; token: string }>;
};

const PLANT_ADDRESS = 'Plot 12, Example Industrial Estate,\nRing Road, Sampleville, Gujarat 380001';
const gstin = (first14: string) => first14 + gstinCheckChar(first14);
const refusal = (p: Promise<unknown>) => p.then(() => null, (e: Error & { cause?: Error }) => (e instanceof DomainError ? e.message : e.cause?.message || e.message));
const inT = <T>(work: (ctx: Ctx) => Promise<T>, name = 'admin') => db.inContext({ tenantId: t.tenantId, userId: t.users[name].id }, work);
const year = () => localToday('Asia/Kolkata').slice(0, 4);
const as = (name: string) => ({ Authorization: `Bearer ${t.users[name].token}` });
const dispatches = () => app.get(DispatchService);
const labels = () => app.get(ShippingLabelService);
const flow = () => app.get(OrderFlowService);
const setStatus = (id: string, status: string) => owner.query('update documents set status = $2 where id = $1', [id, status]);
let challans = 0;

/** An order made into its SOB and ArtWork (the ArtWork module makes it when the SOB completes) */
const order = async (input: Partial<OrderInput> = {}) => inT(async (ctx) => {
  const [o] = await app.get(OrdersService).create(ctx, { plantId: t.ahd, orderModeId: t.mode, clientId: t.client, productId: t.product, quantity: 10000, ...input });
  const { sob } = await flow().completeOrder(ctx, o.id);
  await app.get(SobService).update(ctx, sob.id, { processSide: 'front', front: { colors: { c: true, m: true, y: true, k: true } } });
  await flow().completeSob(ctx, sob.id);
  const aw = (await app.get(DocumentService).flow(ctx, sob.id)).find((f) => f.depth === 1 && f.docType === 'AW')?.id as string;
  return { order: await app.get(OrdersService).get(ctx, o.id), sob: await app.get(SobService).get(ctx, sob.id), aw };
});
/** A complete Job Sheet of these rows (their ArtWorks approved) and its Job Card */
const card = async (rows: JobSheetInput['rows'], aws: string[], plantId = t.ahd) => {
  const sheet = await inT((ctx) => app.get(JobSheetService).create(ctx, { plantId, paperItemId: t.paper, paperCut: 2, wastage: 100, frontImageUrl: 'https://files.example/front.png', rows }));
  for (const aw of aws) await setStatus(aw, 'approved');
  const done = await inT((ctx) => app.get(JobSheetService).complete(ctx, sheet.id, NO_PDF));
  if (done.rows.length > 1) await inT((ctx) => gangApproved(ctx, app.get(DocumentService), done));
  const made = await inT((ctx) => app.get(JobCardService).generate(ctx, { jobSheetId: sheet.id }));
  await finished(made.id);
  return inT((ctx) => app.get(JobCardService).get(ctx, made.id));
};
/**
 * The card completed, its pieces (each row's production) in its plant's finished goods store as its orders' usable
 * stock, as its final receipt and QC would leave them (manufacturing F5–F7; their own tests are production.test's).
 * Once per card: completed again, nothing more comes in
 */
const finished = async (cardId: string) => {
  await setStatus(cardId, 'completed');
  await inT(async (ctx) => {
    const card = await app.get(JobCardService).get(ctx, cardId);
    const rows = await app.get(JobCardService).rowsOfCard(ctx, cardId);
    const fg = (await app.get(OrgService).manufacturingPlaces(ctx, card.plantId)).fg;
    const lines = [];
    for (const r of rows) {
      const [p] = (await owner.query('select p.id, p.name, p.status from products p join orders_received o on o.product_id = p.id where o.id = $1', [r.orderId])).rows;
      const item = await app.get(ItemsService).finishedFor(ctx, p);
      lines.push({ movementType: 'production_receipt', itemId: item.id, storageLocationId: fg.id, stockType: 'unrestricted' as const, specialStock: 'order' as const, specialRef: r.orderId, batch: card.number as string, quantity: r.productionQty, rate: 1 });
    }
    await app.get(StockLedgerService).post(ctx, { idempotencyKey: `TEST-FG:${cardId}`, lines }, { fromDocument: true });
  });
};
/** An order with its Job Card producing `production` pieces */
const produced = async (input: Partial<OrderInput> = {}, production = 10500) => {
  const o = await order(input);
  const jc = await card([{ artworkId: o.aw, ups: 4, productionQty: production }], [o.aw], o.order.plantId);
  return { ...o, card: jc };
};
const draft = (lines: DispatchInput['lines'], extra: Partial<DispatchInput> & { dispatchNow?: boolean } = {}, by = 'admin') => {
  challans += 1;
  return inT((ctx) => dispatches().create(ctx, { clientId: t.client, challanNo: `DC/${challans}`, lines, ...extra }), by);
};
const send = (lines: DispatchInput['lines'], extra: Partial<DispatchInput> = {}) => draft(lines, { ...extra, dispatchNow: true });
const status = (orderId: string) => inT((ctx) => dispatches().orderStatus(ctx, orderId));
const orderOf = (id: string) => inT((ctx) => app.get(OrdersService).get(ctx, id));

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
    const c = await org.createCompany(ctx, { code: 'PARTH', name: 'Parth Offset', legalName: 'Parth Offset Pvt Ltd', gstin: gstin('24AAACP1234A1Z') });
    const ahd = await org.createPlant(ctx, { companyId: c.id, code: 'AHD', name: 'Ahmedabad', address: PLANT_ADDRESS });
    const vapi = await org.createPlant(ctx, { companyId: c.id, code: 'VAPI', name: 'Vapi', address: 'GIDC, Vapi' });
    const pt = await app.get(PaperTypesService).create(ctx, { name: 'Art Card' });
    const cat = await app.get(CategoriesService).create(ctx, { name: 'Box', paperTypeIds: [pt.id] });
    const mode = await app.get(OrderModesService).create(ctx, { name: 'EMail' });
    const clients = app.get(ClientsService);
    const client = await clients.create(ctx, { name: 'Acme Pharma Ltd', gstin: '27AAACA1234A1Z' + gstinCheckChar('27AAACA1234A1Z'), addresses: [{ kind: 'office', address: '17 B Example Industrial Estate', state: 'Maharashtra', city: 'Mumbai', district: 'Mumbai', pincode: '400093' }] });
    const delta = await clients.create(ctx, { name: 'Delta Labs Ltd', gstin: gstin('27AAACD5678B1Z'), addresses: [{ kind: 'office', address: 'Mumbai Central', state: 'Maharashtra', city: 'Mumbai', district: 'Mumbai', pincode: '400008' }] });
    const products = app.get(ProductsService);
    return {
      companyId: c.id, ahd: ahd.id, vapi: vapi.id, mode: mode.id, client: client.id, delta: delta.id,
      product: (await products.create(ctx, { name: 'Demo 40 carton', categoryId: cat.id, clientId: client.id, gsm: 300, rate: 12.5 })).id,
      product2: (await products.create(ctx, { name: 'Demo 20 carton', categoryId: cat.id, clientId: client.id, gsm: 300, rate: 9 })).id,
      product3: (await products.create(ctx, { name: 'Demo 10 carton', categoryId: cat.id, clientId: client.id, gsm: 300, rate: 7 })).id,
      deltaProduct: (await products.create(ctx, { name: 'Delta 10 carton', categoryId: cat.id, clientId: delta.id, gsm: 300, rate: 7 })).id,
      paper: (await app.get(ItemsService).create(ctx, { itemType: 'paper', attributes: { quality: 'Art Card', gsm: 300, mill: 'Demo Mill', widthIn: 20, lengthIn: 30 } })).id,
    };
  });
  const hash = await bcrypt.hash('pw', 4);
  const role = async (name: string, perms: string[]) => (await owner.query(`insert into roles (tenant_id, name, permissions) values ($1, $2, $3) returning id`, [tenantId, name, perms])).rows[0].id;
  const crud = (r: string) => ['create', 'read', 'update', 'delete'].map((a) => `${r}_${a}`);
  const assignments: [string, string, string | null][] = [
    ['admin', await role('Admin', ['*']), null],
    ['dispatcher', await role('Dispatch', [...crud('dispatch'), ...crud('shippingLabel')]), made.ahd],
    ['vapi', await role('Vapi dispatch', ['dispatch_read', 'shippingLabel_read']), made.vapi],
    ['planner', await role('Planner', ['jobcardgenerate_read']), made.ahd],
    ['vapiSales', await role('Vapi sales', ['orderreceivedreport_read', 'orderreceivedreport_update']), made.vapi],
  ];
  const users: Record<string, { id: string; token: string }> = {};
  for (const [name, roleId, plantId] of assignments) {
    const [{ id }] = (await owner.query(`insert into users (tenant_id, user_name, name, password_hash) values ($1, $2, $2, $3) returning id`, [tenantId, name, hash])).rows;
    await db.inContext({ tenantId }, (ctx) => app.get(AccessService).assignRole(ctx, { userId: id, roleId, plantId }));
    users[name] = { id, token: (await http().post('/admin/auth/login').send({ userName: name, password: 'pw', company: 'parth' })).body.accessToken };
  }
  t = { tenantId, ...made, users };
  // The Job Cards here need no MR: no process inks
  await inT((ctx) => app.get(SettingsService).set(ctx, 'production.process_inks', {}));
});

describe('a draft dispatch', () => {
  test('against an order: the figures each line keeps, the flow, the PO number and ship-to address from the order; the challan once per company', async () => {
    const o = await produced({ poNo: 'PO-778', consigneeName: 'Acme Pharma Dewas', consigneeAddress: 'Plot 5, Industrial Area, Dewas' });
    const d = await draft([{ orderId: o.order.id, dispatchQty: 4000 }], {
      challanNo: 'DC/101', vehicleNo: 'gj01ab1234', transporter: '-', eWayBillNo: '3412 5678 9012', boxesCount: 40, grossWeight: 152.5, lrDocketNo: 'LR 77',
    });
    expect(d).toMatchObject({
      number: expect.stringMatching(new RegExp(`^DSP-${year()}-0001$`)), status: 'draft', challanNo: 'DC/101', challanDate: localToday('Asia/Kolkata'), dispatchType: 'standard',
      client: 'Acme Pharma Ltd', poNo: 'PO-778', shipToAddress: 'Plot 5, Industrial Area, Dewas', vehicleNo: 'GJ01AB1234', transporter: null, eWayBillNo: '341256789012',
      boxesCount: 40, grossWeight: 152.5, plantName: 'Ahmedabad', totalQty: 4000,
    });
    expect(d.lines).toEqual([{
      id: expect.any(String), lineNo: 1, orderId: o.order.id, orderNo: o.order.number, sobId: o.sob.id, sobNo: o.sob.number, batchId: null, batchNo: null, productName: 'Demo 40 carton',
      ordered: 10000, produced: 10500, alreadyDisp: 0, balance: 6000, dispatchQty: 4000, uom: 'PCS', status: 'Partial', fgBatch: null,
    }]);
    const docFlow = await inT((ctx) => app.get(DocumentService).flow(ctx, d.id));
    expect(docFlow.filter((f) => f.depth === -1).map((f) => [f.id, f.relation])).toEqual([[o.order.id, 'dispatched_as']]);

    // The same challan again, whatever its case, is refused; a draft counts for nothing yet
    expect(await refusal(draft([{ orderId: o.order.id, dispatchQty: 1 }], { challanNo: 'dc/101' }))).toBe(`Delivery Challan "dc/101" is already saved in the system (${d.number}).`);
    expect(await status(o.order.id)).toMatchObject({ ordered: 10000, produced: 10500, dispatched: 0, pending: 10000, dispatchStatus: 'not_dispatched', jobCards: [o.card.number] });
    // Cancelled, the challan is free again
    expect(await refusal(inT((ctx) => dispatches().cancel(ctx, d.id, 'no')))).toBe(`The reason to cancel ${d.number} needs at least 5 characters`);
    expect((await inT((ctx) => dispatches().cancel(ctx, d.id, 'typed against the wrong order'))).status).toBe('cancelled');
    expect((await draft([{ orderId: o.order.id, dispatchQty: 4000 }], { challanNo: 'DC/101' })).challanNo).toBe('DC/101');
  });

  test('its lines refused: an order not complete or without a Job Card, another client\'s or plant\'s, batches, repeats, beyond what was produced', async () => {
    const o = await produced();
    const [pending] = await inT((ctx) => app.get(OrdersService).create(ctx, { plantId: t.ahd, orderModeId: t.mode, clientId: t.client, productId: t.product2, quantity: 500 }));
    const noCard = await order({ productId: t.product3 });
    const delta = await produced({ clientId: t.delta, productId: t.deltaProduct });
    const batched = await order({ productId: t.product2, quantity: undefined, batchRequired: true, batches: [{ name: 'B1', quantity: 600 }] });
    const line = (orderId: string, dispatchQty = 100, batchId?: string) => ({ orderId, dispatchQty, ...(batchId ? { batchId } : {}) });

    expect(await refusal(draft([line(pending.id)]))).toBe(`Line 1: ${pending.number} is pending: an order is dispatched once it is complete (its SOB made)`);
    expect(await refusal(draft([line(noCard.order.id)]))).toBe(`Line 1: ${noCard.order.number}: nothing is produced for it yet`);
    expect(await refusal(draft([line(o.order.id), line(delta.order.id)]))).toBe(`Line 2: ${delta.order.number} is Delta Labs Ltd's, not this dispatch's client's`);
    expect(await refusal(draft([line(o.order.id)], { plantId: t.vapi }))).toBe(`Line 1: ${o.order.number} is made at another plant: it is dispatched from there`);
    expect(await refusal(draft([line(o.order.id), line(o.order.id)]))).toBe('Line 2 repeats line 1 (the same order)');
    expect(await refusal(draft([line(batched.order.id)]))).toBe(`Line 1: ${batched.order.number} is in batches: say which batch goes (batchId)`);
    expect(await refusal(draft([line(o.order.id, 100, batched.order.batches[0].id)]))).toBe(`Line 1: ${o.order.number} is not in batches`);
    expect(await refusal(draft([line(batched.order.id, 100, o.sob.id)]))).toBe(`Line 1: that batch is not one of ${batched.order.number}'s`);
    expect(await refusal(draft([line(o.order.id, 10501)]))).toBe(`Line 1: ${o.order.number}: at most 10500 more can go (10500 produced, 0 dispatched)`);
    expect(await refusal(draft([line(o.order.id, 0)]))).toBe('Line 1: the dispatch quantity is a whole number of pieces, more than 0');
    expect(await refusal(draft([]))).toBe('Give at least one line: the order and how many pieces go');
    expect(await refusal(draft([line(o.order.id)], { challanNo: ' ' }))).toBe('Challan Number and Client are required');
    expect(await refusal(draft([line(o.order.id)], { challanDate: '2099-01-01' }))).toBe('The challan date can\'t be in the future (2099-01-01)');
    expect(await refusal(draft([line(o.order.id)], { clientId: o.sob.id }))).toBe('Client not found');
    expect(await refusal(draft([line(o.order.id)], { eWayBillNo: 'EWB-1' }))).toBe('An e-way bill number is 12 digits ("EWB-1")');
    // Nothing of the refused ones was kept
    expect((await owner.query(`select count(*)::int as n from dispatches`)).rows[0].n).toBe(0);
  });
});

describe('dispatching', () => {
  test('a customer return (owner 2026-11-22, the ERPNext check): pieces of a line back into quarantine, with a reason; the order counts them back and opens for dispatch again; cancelled, it closes again; the dispatch is not cancelled while it stands', async () => {
    const o = await produced({}, 10000);
    const sent = await send([{ orderId: o.order.id, dispatchQty: 10000 }]);
    expect((await orderOf(o.order.id)).status).toBe('closed');
    const returns = app.get(CustomerReturnService);
    const line = sent.lines[0];
    // A quarantine to take them in
    await inT((ctx) => app.get(OrgService).createStorageLocation(ctx, { plantId: t.ahd, code: 'QC', name: 'QC area', kind: 'quarantine' }));
    expect(await refusal(inT((ctx) => returns.create(ctx, sent.id, { lines: [{ lineId: line.id, quantity: 10 }] })))).toMatch(/^Why did the pieces come back\? \(one of: Damaged in transit, Quality complaint, Wrong product or artwork, More than ordered, Other;/);
    expect(await refusal(inT((ctx) => returns.create(ctx, sent.id, { reasonCode: 'transit_damage', lines: [{ lineId: line.id, quantity: 10001 }] })))).toMatch(/at most 10000 can come back \(10000 sent, 0 back already\)/);
    const back = await inT((ctx) => returns.create(ctx, sent.id, { reasonCode: 'TRANSIT_DAMAGE', note: 'crushed in the truck', lines: [{ lineId: line.id, quantity: 300 }] }));
    expect([back.number, back.status, back.quantity, back.reason]).toEqual([expect.stringMatching(/^CRT-\d{4}-\d{4}$/), 'posted', 300, 'Damaged in transit']);
    // Blocked in quarantine as the order's, in the batch they left in; the order counts them back and is open again
    const lots = (await owner.query(`select l.kind, b.stock_type, b.batch, b.quantity::float as q from stock_balances b join storage_locations l on l.id = b.storage_location_id where b.special_ref = $1 and b.quantity <> 0 and l.kind = 'quarantine'`, [o.order.id])).rows;
    expect(lots).toEqual([{ kind: 'quarantine', stock_type: 'blocked', batch: o.card.number, q: 300 }]);
    expect(await status(o.order.id)).toMatchObject({ status: 'complete', dispatched: 9700, pending: 300 });
    expect((await inT((ctx) => returns.returnable(ctx, sent.id))).lines[0]).toMatchObject({ sent: 10000, returned: 300, returnable: 9700 });
    // The dispatch stands while its return does
    expect(await refusal(inT((ctx) => dispatches().cancel(ctx, sent.id, 'vehicle came back')))).toBe(`${sent.number} has pieces back on ${back.number}: cancel that return first`);
    // The return cancelled: the pieces out of quarantine, the order fully dispatched and closed again
    await inT((ctx) => returns.cancel(ctx, back.id, 'counted at the gate: none came back'));
    expect(await status(o.order.id)).toMatchObject({ status: 'closed', dispatched: 10000, pending: 0 });
  });

  test('a line sends the finished goods batch chosen (owner 2026-11-22), else the oldest first; a batch without the pieces is refused', async () => {
    const o = await produced({}, 10000);
    // A second lot of the order in another batch
    await inT(async (ctx) => {
      const fg = (await app.get(OrgService).manufacturingPlaces(ctx, t.ahd)).fg;
      const [lot] = (await owner.query(`select item_id from stock_balances where special_ref = $1 and quantity > 0 limit 1`, [o.order.id])).rows;
      await app.get(StockLedgerService).post(ctx, { idempotencyKey: `TEST-FG2:${o.order.id}`, lines: [{ movementType: 'production_receipt', itemId: lot.item_id, storageLocationId: fg.id, stockType: 'unrestricted', specialStock: 'order', specialRef: o.order.id, batch: 'ZZ-LATER', quantity: 500, rate: 1 }] }, { fromDocument: true });
    });
    // The screen's list of them (2026-11-26: its route sat after ':id', which answered "Dispatch record not found")
    const lots = await http().get(`/compat/admin/dispatch/fg-lots?sobNo=${encodeURIComponent(o.sob.number as string)}`).set(as('dispatcher'));
    expect([lots.status, lots.body.message, lots.body.data.find((l: { batch: string }) => l.batch === 'ZZ-LATER')]).toEqual([200, 'Usable finished goods by batch', { batch: 'ZZ-LATER', quantity: 500 }]);
    expect(lots.body.data).toHaveLength(2);
    expect(await refusal(draft([{ orderId: o.order.id, dispatchQty: 600, fgBatch: 'ZZ-LATER' }]))).toBe(`Line 1: ${o.order.number} has 500 usable pieces of batch ZZ-LATER, not 600`);
    const d = await send([{ orderId: o.order.id, dispatchQty: 400, fgBatch: 'ZZ-LATER' }]);
    expect(d.lines[0].fgBatch).toBe('ZZ-LATER');
    const doc = await inT((ctx) => app.get(StockLedgerService).get(ctx, d.materialDocId as string));
    expect(doc.movements.map((m) => [m.batch, m.quantity])).toEqual([['ZZ-LATER', -400]]);
  });

  test('an order closed short by hand (owner 2026-11-22, ERPNext: a Sales Order\'s Close): with a reason, not while its job is in production; reopened for dispatch', async () => {
    const o = await produced({}, 10000);
    await send([{ orderId: o.order.id, dispatchQty: 6000 }]);
    const orders = app.get(OrdersService);
    expect(await refusal(inT((ctx) => orders.closeShort(ctx, o.order.id, 'no')))).toBe('Say why the order is closed short (at least 5 characters)');
    await setStatus(o.card.id, 'in_process');
    expect(await refusal(inT((ctx) => orders.closeShort(ctx, o.order.id, 'client needs no more')))).toMatch(new RegExp(`^Can't close ${o.order.number}: .* is still in production for it`));
    await setStatus(o.card.id, 'completed');
    const closed = await inT((ctx) => orders.closeShort(ctx, o.order.id, 'client needs no more'));
    expect(closed.status).toBe('closed');
    expect(await refusal(draft([{ orderId: o.order.id, dispatchQty: 1 }]))).toMatch(/is closed \(fully dispatched\): reopen it for dispatch first/);
    expect((await inT((ctx) => orders.reopenForDispatch(ctx, o.order.id, 'client wants the rest after all'))).status).toBe('complete');
  });

  test('in parts: each line keeps its figures; the order closes once fully dispatched (no more goes, no edit, no cancel); a cancelled dispatch opens it again', async () => {
    const o = await produced({}, 10500);
    const d1 = await send([{ orderId: o.order.id, dispatchQty: 4000 }], { challanNo: 'DC/201' });
    expect([d1.status, d1.lines[0].status, d1.lines[0].balance, d1.dispatchedAt !== null]).toEqual(['dispatched', 'Partial', 6000, true]);
    expect([(await orderOf(o.order.id)).status, (await status(o.order.id)).dispatchStatus]).toEqual(['complete', 'partly_dispatched']);
    expect(await refusal(inT((ctx) => dispatches().dispatch(ctx, d1.id)))).toBe(`Can't dispatch ${d1.number}: it is dispatched`);

    // The rest and 200 more than ordered (Completed (Extra)): within what was produced, and the order closes
    const d2 = await send([{ orderId: o.order.id, dispatchQty: 6200 }], { challanNo: 'DC/202' });
    expect(d2.lines[0]).toMatchObject({ ordered: 10000, produced: 10500, alreadyDisp: 4000, balance: 200, dispatchQty: 6200, status: 'Completed (Extra)' });
    expect(await status(o.order.id)).toMatchObject({ status: 'closed', dispatched: 10200, pending: 0, extra: 200, dispatchStatus: 'fully_dispatched' });
    expect(await status(o.order.id).then((s) => s.dispatches.map((x) => [x.number, x.status, x.dispatchQty]))).toEqual([[d1.number, 'dispatched', 4000], [d2.number, 'dispatched', 6200]]);
    const closing = (await owner.query(`select reason from change_log where doc_id = $1 and changes @> '[{"field": "status", "to": "closed"}]'`, [o.order.id])).rows;
    expect(closing.map((r) => r.reason)).toEqual([`Fully dispatched (${d2.number}, challan DC/202)`]);
    const [event] = (await owner.query(`select payload from outbox_events where type = 'DSP.dispatched' and doc_id = $1`, [d2.id])).rows;
    expect(event.payload).toMatchObject({ number: d2.number, challanNo: 'DC/202', clientName: 'Acme Pharma Ltd', closedOrders: [o.order.number], lines: [{ orderNumber: o.order.number, quantity: 6200, lineStatus: 'Completed (Extra)' }] });

    // Closed: nothing more goes (300 more were produced: only once it is reopened for dispatch), no edit, no cancel
    expect(await refusal(draft([{ orderId: o.order.id, dispatchQty: 1 }]))).toBe(`Line 1: ${o.order.number} is closed (fully dispatched): reopen it for dispatch first ("Reopen for dispatch" on the order)`);
    expect(await refusal(inT((ctx) => app.get(OrdersService).update(ctx, o.order.id, { etcDays: 20 })))).toBe(`${o.order.number} is closed (fully dispatched): it can't be edited`);
    expect(await refusal(inT((ctx) => app.get(OrdersService).cancel(ctx, o.order.id, 'client cancelled')))).toBe(`Can't cancel ${o.order.number}: it is closed`);

    // The second one cancelled: the order is open for dispatch again, and its pieces may go again
    const cancelled = await inT((ctx) => dispatches().cancel(ctx, d2.id, 'returned: wrong cartons loaded'));
    expect([cancelled.status, cancelled.cancelReason, (await orderOf(o.order.id)).status]).toEqual(['cancelled', 'returned: wrong cartons loaded', 'complete']);
    expect(await status(o.order.id)).toMatchObject({ dispatched: 4000, pending: 6000 });
    expect(await refusal(inT((ctx) => dispatches().update(ctx, d2.id, { vehicleNo: 'GJ01' })))).toBe(`${d2.number} is cancelled: it can't be edited`);
    // A dispatched one stands in the flow: the order can't be cancelled while it does
    expect(await refusal(inT((ctx) => app.get(OrdersService).cancel(ctx, o.order.id, 'client cancelled')))).toMatch(new RegExp(`${d1.number} \\(dispatched\\)`));
    expect((await send([{ orderId: o.order.id, dispatchQty: 6000 }])).lines[0].status).toBe('Completed');
    expect((await orderOf(o.order.id)).status).toBe('closed');
  });

  test('the over-delivery allowance (ERPNext): set, a line goes at most that % above what was ordered, even when more was produced; none, up to what was produced', async () => {
    const o = await produced({}, 10500);
    await inT((ctx) => app.get(SettingsService).set(ctx, OVER_DELIVERY_PCT, 2));
    expect(await refusal(send([{ orderId: o.order.id, dispatchQty: 10300 }], { challanNo: 'DC/301' }))).toMatch(/at most 10200 more can go: 10000 ordered, 0 dispatched, and the plant lets 2% more than ordered go/);
    const d = await send([{ orderId: o.order.id, dispatchQty: 10200 }], { challanNo: 'DC/302' });
    expect(d.lines[0]).toMatchObject({ dispatchQty: 10200, status: 'Completed (Extra)' });
  });

  test('an order in batches per batch: closed when every batch has gone; its quantity never below what went; a batch on a dispatch never taken off, one only on a cancelled dispatch cleared', async () => {
    const b = await order({ productId: t.product2, quantity: undefined, batchRequired: true, batches: [{ name: 'B1', quantity: 6000 }, { name: 'B2', quantity: 4000 }] });
    const [b1, b2] = b.order.batches;
    await card([{ artworkId: b.aw, batches: [{ batchId: b1.id, ups: 2, productionQty: 6000 }, { batchId: b2.id, ups: 1, productionQty: 4000 }] }], [b.aw]);
    const first = await send([{ orderId: b.order.id, batchId: b1.id, dispatchQty: 6000 }]);
    expect([first.lines[0].batchNo, first.lines[0].status, (await orderOf(b.order.id)).status]).toEqual(['B1', 'Completed', 'complete']);
    expect((await status(b.order.id)).batches.map((x) => [x.name, x.ordered, x.produced, x.dispatched, x.pending])).toEqual([['B1', 6000, 6000, 6000, 0], ['B2', 4000, 4000, 0, 4000]]);
    expect(await refusal(draft([{ orderId: b.order.id, batchId: b1.id, dispatchQty: 1 }])))
      .toBe(`Line 1: ${b.order.number} batch B1 is fully dispatched (6000 of 6000) and nothing more is produced for it (6000 produced): more goes once its Job Cards make more`);
    const second = await send([{ orderId: b.order.id, batchId: b2.id, dispatchQty: 4000 }]);
    expect((await orderOf(b.order.id)).status).toBe('closed');

    const update = (batches: { id?: string; name: string; quantity: number }[]) => inT((ctx) => flow().updateQuantity(ctx, b.sob.id, { quantity: batches.reduce((s, x) => s + x.quantity, 0), batches, reason: 'client revised the PO' }));
    expect(await refusal(update([{ id: b1.id, name: 'B1', quantity: 5000 }, { id: b2.id, name: 'B2', quantity: 4000 }]))).toBe(`${b.order.number} batch B1 can't go below 6000 pieces: that much is dispatched (${first.number})`);
    // More of B2: the order is open for dispatch again, but only what was produced may go
    await update([{ id: b1.id, name: 'B1', quantity: 6000 }, { id: b2.id, name: 'B2', quantity: 5000 }]);
    expect([(await orderOf(b.order.id)).status, (await status(b.order.id)).pending]).toEqual(['complete', 1000]);
    expect(await refusal(draft([{ orderId: b.order.id, batchId: b2.id, dispatchQty: 1000 }]))).toBe(`Line 1: ${b.order.number} batch B2: at most 0 more can go (4000 produced, 4000 dispatched)`);
    // B2 is on a dispatch: not taken off; once that dispatch is cancelled it may go, the cancelled line keeping its name
    const swap = () => update([{ id: b1.id, name: 'B1', quantity: 6000 }, { name: 'B3', quantity: 5000 }]);
    expect(await refusal(swap())).toBe(`${b.order.number} batch B2 can't be taken off: it is on ${second.number}`);
    await inT((ctx) => dispatches().cancel(ctx, second.id, 'B2 cartons came back'));
    await swap();
    expect((await inT((ctx) => dispatches().get(ctx, second.id))).lines[0]).toMatchObject({ batchId: null, batchNo: 'B2', dispatchQty: 4000 });
    expect((await orderOf(b.order.id)).batches.map((x) => x.name)).toEqual(['B1', 'B3']);
  });

  test('a draft is edited as a whole (its lines checked again); once dispatched only the transport details change, recorded', async () => {
    const o = await produced();
    const other = await produced({ productId: t.product2 });
    const d = await draft([{ orderId: o.order.id, dispatchQty: 1000 }]);
    const edited = await inT((ctx) => dispatches().update(ctx, d.id, { lines: [{ orderId: o.order.id, dispatchQty: 1500 }, { orderId: other.order.id, dispatchQty: 500 }], boxesCount: 25 }));
    expect([edited.totalQty, edited.boxesCount, edited.lines.map((l) => l.orderNo)]).toEqual([2000, 25, [o.order.number, other.order.number]]);
    expect((await inT((ctx) => app.get(DocumentService).flow(ctx, d.id))).filter((f) => f.depth === -1).map((f) => f.id).sort()).toEqual([o.order.id, other.order.id].sort());
    expect(await refusal(inT((ctx) => dispatches().update(ctx, d.id, { clientId: t.delta })))).toBe(`Line 1: ${o.order.number} is Acme Pharma Ltd's, not this dispatch's client's`);
    expect(await refusal(inT((ctx) => dispatches().update(ctx, d.id, { plantId: t.vapi })))).toBe(`${d.number} goes from Ahmedabad, its orders' plant: that can't change`);
    // Taken off again: the flow follows
    await inT((ctx) => dispatches().update(ctx, d.id, { lines: [{ orderId: o.order.id, dispatchQty: 1500 }] }));
    expect((await inT((ctx) => app.get(DocumentService).flow(ctx, d.id))).filter((f) => f.depth === -1).map((f) => f.id)).toEqual([o.order.id]);

    const sent = await inT((ctx) => dispatches().dispatch(ctx, d.id));
    expect(sent.lines[0]).toMatchObject({ dispatchQty: 1500, alreadyDisp: 0, status: 'Partial' });
    const later = await inT((ctx) => dispatches().update(ctx, d.id, { vehicleNo: 'gj05 xy 9999', lrDocketNo: 'LR-55', grossWeight: 80.25, reason: 'vehicle changed at the gate' }));
    expect([later.vehicleNo, later.lrDocketNo, later.grossWeight]).toEqual(['GJ05 XY 9999', 'LR-55', 80.25]);
    const [rec] = (await owner.query(`select changes, reason from change_log where doc_id = $1 and action = 'update' order by seq desc limit 1`, [d.id])).rows;
    expect([rec.reason, rec.changes.map((c: { field: string }) => c.field)]).toEqual(['vehicle changed at the gate', ['lrDocketNo', 'vehicleNo', 'grossWeight']]);
    expect(await refusal(inT((ctx) => dispatches().update(ctx, d.id, { challanNo: 'DC/999', lines: [] }))))
      .toBe(`${d.number} is dispatched: only its transport details change (transporter, lrDocketNo, vehicleNo, eWayBillNo, boxesCount, grossWeight); to change challanNo, lines, cancel it and save the challan again`);
    // Saved back whole (as the current form saves the document): the fields it already has change nothing, the boxes do
    const whole = await inT((ctx) => dispatches().get(ctx, d.id));
    const resaved = await inT((ctx) => dispatches().update(ctx, d.id, { ...whole, boxesCount: 30 } as DispatchInput));
    expect([resaved.boxesCount, resaved.challanNo, resaved.lines.map((l) => l.dispatchQty)]).toEqual([30, whole.challanNo, [1500]]);
    const [last] = (await owner.query(`select changes from change_log where doc_id = $1 and action = 'update' order by seq desc limit 1`, [d.id])).rows;
    expect(last.changes.map((c: { field: string }) => c.field)).toEqual(['boxesCount']);
    expect(await refusal(inT((ctx) => dispatches().update(ctx, d.id, { ...whole, challanNo: ' dc/999 ', lines: whole.lines.map((l) => ({ ...l, dispatchQty: 1400 })) } as DispatchInput))))
      .toMatch(/to change challanNo, lines, cancel it/);
    expect(await refusal(inT((ctx) => dispatches().update(ctx, d.id, { eWayBillNo: '123' })))).toBe('An e-way bill number is 12 digits ("123")');
  });

  test('two dispatches of one order at once: the second waits for the first and may take only what is left', async () => {
    const o = await produced({}, 10000);
    const a = await draft([{ orderId: o.order.id, dispatchQty: 6000 }]);
    const b = await draft([{ orderId: o.order.id, dispatchQty: 6000 }]);
    const both = await Promise.all([a, b].map((d) => refusal(inT((ctx) => dispatches().dispatch(ctx, d.id)))));
    expect(both.filter((r) => r === null)).toHaveLength(1);
    expect(both.find((r) => r !== null)).toBe(`Line 1: ${o.order.number}: at most 4000 more can go (10000 produced, 6000 dispatched)`);
    expect((await status(o.order.id)).dispatched).toBe(6000);
  });
});

describe('production after dispatch (owner decisions 2026-10-30)', () => {
  test('an order fully dispatched while its Job Card is still in production is closed, and the job goes on (owner 2026-11-22): a gang job\'s other product, overs beyond the order', async () => {
    // A gang job: A received and sent in full while the job still runs for B
    const a = await order();
    const b = await order({ productId: t.product2 });
    const gang = await card([{ artworkId: a.aw, ups: 2, productionQty: 10000 }, { artworkId: b.aw, ups: 2, productionQty: 10000 }], [a.aw, b.aw]);
    await setStatus(gang.id, 'in_process');
    const sent = await send([{ orderId: a.order.id, dispatchQty: 10000 }]);
    expect(sent.status).toBe('dispatched');
    expect((await orderOf(a.order.id)).status).toBe('closed');
    expect((await orderOf(b.order.id)).status).toBe('complete');
    expect((await owner.query('select status from documents where id = $1', [gang.id])).rows[0].status).toBe('in_process');
    // B goes in part: its order stays open
    await send([{ orderId: b.order.id, dispatchQty: 4000 }]);
    expect((await orderOf(b.order.id)).status).toBe('complete');
    // A job making more than its order: the order's quantity sent, closed, while the job still makes the overs
    const c = await produced({}, 12000);
    await setStatus(c.card.id, 'in_process');
    await send([{ orderId: c.order.id, dispatchQty: 10000 }]);
    expect(await status(c.order.id)).toMatchObject({ status: 'closed', pending: 0, dispatchStatus: 'fully_dispatched' });
  });

  test('a Job Card is not cancelled once an order it produces for has gone out (dispatched): the message names each order and dispatch; a draft or a cancelled one does not hold it', async () => {
    const a = await order();
    const b = await order({ productId: t.product2 });
    const jc = await card([{ artworkId: a.aw, ups: 2, productionQty: 10000 }, { artworkId: b.aw, ups: 2, productionQty: 10000 }], [a.aw, b.aw]);
    // A card is cancelled only while it is open: the check on what went out is met on one taken back to open
    const cancelCard = async () => {
      await setStatus(jc.id, 'open');
      const refused = await refusal(inT((ctx) => app.get(JobCardService).cancel(ctx, jc.id, 'press broke down')));
      if (refused) await setStatus(jc.id, 'completed');
      return refused;
    };
    expect(await refusal(inT((ctx) => app.get(JobCardService).cancel(ctx, jc.id, 'press broke down')))).toBe(`Can't cancel ${jc.number}: it is completed`);
    // A draft has not gone out: it never holds the card
    const drafted = await draft([{ orderId: a.order.id, dispatchQty: 500 }]);
    const a1 = await send([{ orderId: a.order.id, dispatchQty: 4000 }]);
    expect(await cancelCard()).toBe(`Can't cancel ${jc.number}: ${a.order.number} is dispatched on ${a1.number}. Cancel the dispatch first.`);
    const b1 = await send([{ orderId: b.order.id, dispatchQty: 1000 }]);
    const b2 = await send([{ orderId: b.order.id, dispatchQty: 2000 }]);
    const both = `Can't cancel ${jc.number}: ${a.order.number} is dispatched on ${a1.number}; ${b.order.number} is dispatched on ${b1.number}, ${b2.number}. Cancel the dispatches first.`;
    expect(await cancelCard()).toBe(both);
    // Over HTTP: the same words, 409, and nothing changed
    await setStatus(jc.id, 'open');
    const res = await http().post(`/admin/job-cards/${jc.id}/cancel`).set(as('admin')).send({ reason: 'press broke down' });
    expect([res.status, res.body]).toEqual([409, { status: false, message: both }]);
    expect((await inT((ctx) => app.get(JobCardService).get(ctx, jc.id))).status).toBe('open');
    await setStatus(jc.id, 'completed');
    // A cancelled dispatch gave its pieces back: no longer named
    await inT((ctx) => dispatches().cancel(ctx, b1.id, 'cartons came back'));
    expect(await cancelCard()).toBe(`Can't cancel ${jc.number}: ${a.order.number} is dispatched on ${a1.number}; ${b.order.number} is dispatched on ${b2.number}. Cancel the dispatches first.`);
    await inT((ctx) => dispatches().cancel(ctx, a1.id, 'cartons came back'));
    await inT((ctx) => dispatches().cancel(ctx, b2.id, 'cartons came back'));
    // Every dispatch cancelled (the draft left): the card is cancelled; what is in the finished goods store stays the
    // order's (manufacturing F7), so the draft still goes
    expect(await cancelCard()).toBeNull();
    expect((await inT((ctx) => app.get(JobCardService).get(ctx, jc.id))).status).toBe('cancelled');
    expect(await refusal(inT((ctx) => dispatches().dispatch(ctx, drafted.id)))).toBeNull();
    // A complete card is refused by its lifecycle, as before
    expect(await refusal(inT((ctx) => app.get(JobCardService).revoke(ctx, jc.id)))).toBeNull();
    await setStatus(jc.id, 'completed');
    expect(await refusal(inT((ctx) => app.get(JobCardService).cancel(ctx, jc.id, 'press broke down')))).toBe(`Can't cancel ${jc.number}: it is completed`);
  });

  test('a dispatch and the cancel of a second Job Card of its order at once: taken one at a time, the order never left wrong', async () => {
    for (let i = 0; i < 3; i += 1) {
      const o = await produced({ quantity: 10500 }, 10000);
      const second = await card([{ artworkId: o.aw, ups: 4, productionQty: 500 }], [o.aw], o.order.plantId);
      await setStatus(second.id, 'open');
      const d = await draft([{ orderId: o.order.id, dispatchQty: 3000 }]);
      const [sent, cancelled] = await Promise.all([
        refusal(inT((ctx) => dispatches().dispatch(ctx, d.id))),
        refusal(inT((ctx) => app.get(JobCardService).cancel(ctx, second.id, 'moved to another press'))),
      ]);
      const states = [(await inT((ctx) => dispatches().get(ctx, d.id))).status, (await inT((ctx) => app.get(JobCardService).get(ctx, second.id))).status];
      expect(sent).toBeNull();
      // Dispatched first: the cancel is refused; cancelled first: what the first card produced still goes
      if (cancelled === null) expect(states).toEqual(['dispatched', 'cancelled']);
      else expect([cancelled, states]).toEqual([`Can't cancel ${second.number}: ${o.order.number} is dispatched on ${d.number}. Cancel the dispatch first.`, ['dispatched', 'open']]);
    }
  });

  test('a closed order (fully dispatched) never goes on a Job Sheet, new or existing, until it is opened for dispatch again; one already on a sheet stays', async () => {
    const o = await order();
    const other = await order({ productId: t.product2 });
    const sheets = () => app.get(JobSheetService);
    const sheetOf = (rows: JobSheetInput['rows']) => inT((ctx) => sheets().create(ctx, { plantId: t.ahd, paperItemId: t.paper, paperCut: 2, wastage: 100, frontImageUrl: 'https://files.example/front.png', rows }));
    // Planned on a pending sheet before it closed (kept below), and made on a Job Card
    const before = await sheetOf([{ artworkId: o.aw, ups: 4, productionQty: 500 }]);
    const pending = await sheetOf([{ artworkId: other.aw, ups: 2, productionQty: 2000 }]);
    const jc = await card([{ artworkId: o.aw, ups: 4, productionQty: 10000 }], [o.aw]);
    await send([{ orderId: o.order.id, dispatchQty: 10000 }]);
    // The client asks 2000 more: the card is produced, so it stays as it is (E1) and the extra is a card of its own; they
    // go too, and the order is closed again
    await inT((ctx) => flow().updateQuantity(ctx, o.sob.id, { quantity: 12000, reason: 'client revised the PO' }));
    expect((await orderOf(o.order.id)).status).toBe('complete');
    expect(await refusal(inT((ctx) => app.get(JobCardService).orderIncrease(ctx, undefined, jc.id, {})))).toMatch(/grows with its order only before its production starts/);
    await card([{ artworkId: o.aw, ups: 4, productionQty: 2000 }], [o.aw]);
    const d = await send([{ orderId: o.order.id, dispatchQty: 2000 }]);
    expect((await orderOf(o.order.id)).status).toBe('closed');
    const closed = `${o.order.number} is closed (fully dispatched): reopen it for dispatch first ("Reopen for dispatch" on the order)`;

    // Not on a new sheet (alone or with another order); not added to an existing one
    expect(await refusal(sheetOf([{ artworkId: o.aw, ups: 4, productionQty: 100 }]))).toBe(closed);
    expect(await refusal(sheetOf([{ artworkId: other.aw, ups: 2, productionQty: 100 }, { artworkId: o.aw, ups: 4, productionQty: 100 }]))).toBe(closed);
    const add = (rows: JobSheetInput['rows']) => refusal(inT((ctx) => sheets().update(ctx, pending.id, { rows })));
    expect(await add([{ artworkId: other.aw, ups: 2, productionQty: 2000 }, { artworkId: o.aw, ups: 4, productionQty: 100 }])).toBe(closed);
    expect(await add([{ artworkId: o.aw, ups: 4, productionQty: 100 }])).toBe(closed);
    // Over HTTP, the same words
    const res = await http().post('/admin/job-sheets').set(as('admin')).send({ plantId: t.ahd, paperItemId: t.paper, paperCut: 2, wastage: 100, frontImageUrl: 'https://files.example/front.png', rows: [{ artworkId: o.aw, ups: 4, productionQty: 100 }] });
    expect([res.status, res.body]).toEqual([409, { status: false, message: closed }]);
    expect((await inT((ctx) => sheets().get(ctx, pending.id))).rows.map((r) => r.orderNumber)).toEqual([other.order.number]);
    expect((await owner.query(`select count(*)::int as n from documents where doc_type = 'JS'`)).rows[0].n).toBe(4);
    // The sheet that had it before it closed is still edited, its row kept
    const kept = await inT((ctx) => sheets().update(ctx, before.id, { notes: 'spare sheets for the client' }));
    expect([kept.notes, kept.rows.map((r) => [r.orderNumber, r.productionQty])]).toEqual(['spare sheets for the client', [[o.order.number, 500]]]);

    // Opened for dispatch again (a dispatch of it cancelled): it may go on a sheet again
    await inT((ctx) => dispatches().cancel(ctx, d.id, 'the extra cartons came back'));
    expect((await orderOf(o.order.id)).status).toBe('complete');
    await inT((ctx) => flow().updateQuantity(ctx, o.sob.id, { quantity: 13000, reason: 'client revised the PO again' }));
    expect((await inT((ctx) => sheets().update(ctx, pending.id, { rows: [{ artworkId: other.aw, ups: 2, productionQty: 2000 }, { artworkId: o.aw, ups: 4, productionQty: 100 }] }))).rows.map((r) => r.orderNumber))
      .toEqual([other.order.number, o.order.number]);
    expect((await sheetOf([{ artworkId: o.aw, ups: 4, productionQty: 100 }])).rows.map((r) => r.orderNumber)).toEqual([o.order.number]);
  });
});

describe('a closed order on a pending Job Sheet (owner decision 2026-10-31)', () => {
  test('not refused: the sheet it was on before it closed keeps it, and the sheet\'s answer warns, naming the order; never on a complete sheet; gone once the order is reopened for dispatch', async () => {
    const o = await order();
    const other = await order({ productId: t.product2 });
    const sheets = () => app.get(JobSheetService);
    const sheetOf = (rows: JobSheetInput['rows']) => inT((ctx) => sheets().create(ctx, { plantId: t.ahd, paperItemId: t.paper, paperCut: 2, wastage: 100, frontImageUrl: 'https://files.example/front.png', rows }));
    const before = await sheetOf([{ artworkId: o.aw, ups: 4, productionQty: 500 }]);
    const both = await sheetOf([{ artworkId: other.aw, ups: 2, productionQty: 2000 }, { artworkId: o.aw, ups: 4, productionQty: 100 }]);
    expect([before.warnings, both.warnings]).toEqual([[], []]);
    const jc = await card([{ artworkId: o.aw, ups: 4, productionQty: 10000 }], [o.aw]);
    await send([{ orderId: o.order.id, dispatchQty: 10000 }]);
    expect((await orderOf(o.order.id)).status).toBe('closed');

    const closed = `${o.order.number} is closed (fully dispatched)`;
    const read = async (id: string) => {
      const res = await http().get(`/admin/job-sheets/${id}`).set(as('admin'));
      expect(res.status, JSON.stringify(res.body)).toBe(200);
      return res.body.data;
    };
    expect([(await read(before.id)).warnings, (await read(both.id)).warnings]).toEqual([[closed], [closed]]);
    // Still edited (its row kept), the warning with the answer
    const edited = await inT((ctx) => sheets().update(ctx, both.id, { notes: 'the closed one stays planned' }));
    expect([edited.notes, edited.rows.map((r) => [r.orderNumber, r.productionQty]), edited.warnings]).toEqual(['the closed one stays planned', [[other.order.number, 2000], [o.order.number, 100]], [closed]]);
    // A complete sheet (the Job Card's) has none
    const cardSheet = (await inT((ctx) => app.get(JobCardService).get(ctx, jc.id))).sheetId;
    expect(await read(cardSheet)).toMatchObject({ status: 'complete', warnings: [] });

    // Reopened for dispatch: no warning
    await inT((ctx) => app.get(OrdersService).reopenForDispatch(ctx, o.order.id, 'more pieces asked by the client'));
    expect([(await read(before.id)).warnings, (await read(both.id)).warnings]).toEqual([[], []]);
  });
});

describe('Reopen for dispatch (owner decision 2026-10-31)', () => {
  test('a closed order back to complete by hand: its right for the order\'s plant and a reason of 5 characters or more; in its change log, its event; it may go on a new Job Sheet again; a dispatch takes only what its Job Cards produced', async () => {
    // 10000 on a Job Card and dispatched; 2000 more asked: a card of their own, they go too and the order is closed again
    const o = await order();
    const jc = await card([{ artworkId: o.aw, ups: 4, productionQty: 10000 }], [o.aw]);
    await send([{ orderId: o.order.id, dispatchQty: 10000 }]);
    await inT((ctx) => flow().updateQuantity(ctx, o.sob.id, { quantity: 12000, reason: 'client revised the PO' }));
    await card([{ artworkId: o.aw, ups: 4, productionQty: 2000 }], [o.aw]);
    await send([{ orderId: o.order.id, dispatchQty: 2000 }]);
    expect((await orderOf(o.order.id)).status).toBe('closed');
    const sheetOf = () => inT((ctx) => app.get(JobSheetService).create(ctx, { plantId: t.ahd, paperItemId: t.paper, paperCut: 2, wastage: 100, frontImageUrl: 'https://files.example/front.png', rows: [{ artworkId: o.aw, ups: 4, productionQty: 2000 }] }));
    expect(await refusal(sheetOf())).toBe(`${o.order.number} is closed (fully dispatched): reopen it for dispatch first ("Reopen for dispatch" on the order)`);

    const reopen = (who: string, body: object) => http().post(`/admin/orders-received/${o.order.id}/reopen-for-dispatch`).set(as(who)).send(body);
    const reason = 'the 2000 extra go on their own Job Sheet';
    // Its right: the order's update right, for the order's plant; then the reason
    const noRight = await reopen('dispatcher', { reason });
    expect([noRight.status, noRight.body.message]).toEqual([403, 'You do not have the right to do this (orderreceivedreport_update)']);
    const otherPlant = await reopen('vapiSales', { reason });
    expect([otherPlant.status, otherPlant.body.message]).toEqual([403, `You do not have the right to work on ${o.order.number} for this company / plant (orderreceivedreport_update)`]);
    expect((await reopen('admin', {})).body).toEqual({ status: false, message: `A reason is required to reopen for dispatch ${o.order.number}` });
    expect((await reopen('admin', { reason: '  ok  ' })).body).toEqual({ status: false, message: `The reason to reopen for dispatch ${o.order.number} needs at least 5 characters` });
    expect((await orderOf(o.order.id)).status).toBe('closed');

    const done = await reopen('admin', { reason: `  ${reason} ` });
    expect([done.status, done.body.message, done.body.data.status, done.body.data.number]).toEqual([201, 'Order reopened for dispatch', 'complete', o.order.number]);
    const logged = (await owner.query(`select action, reason, user_id from change_log where doc_id = $1 and changes @> '[{"field": "status", "from": "closed", "to": "complete"}]' order by seq`, [o.order.id])).rows;
    expect(logged.at(-1)).toEqual({ action: 'transition', reason, user_id: t.users.admin.id });
    const events = (await owner.query(`select payload from outbox_events where type = 'OR.reopen_dispatch' and doc_id = $1 order by created_at`, [o.order.id])).rows;
    expect(events.at(-1).payload).toEqual({ number: o.order.number, from: 'closed', to: 'complete', reason, byUserId: t.users.admin.id });
    // Only a closed order
    expect((await reopen('admin', { reason })).body).toEqual({ status: false, message: `Can't reopen for dispatch ${o.order.number}: it is complete` });

    // It may go on a new Job Sheet again: no longer refused as closed; all it ordered is planned, so what it adds
    expect(await refusal(sheetOf())).toMatch(/nothing is pending/);
    await inT((ctx) => flow().updateQuantity(ctx, o.sob.id, { quantity: 14000, reason: 'client wants more again' }));
    expect((await sheetOf()).rows.map((r) => [r.orderNumber, r.productionQty])).toEqual([[o.order.number, 2000]]);
    // Every piece its Job Cards produced went: nothing more goes until the new sheet's Job Card makes more
    expect(await refusal(draft([{ orderId: o.order.id, dispatchQty: 100 }]))).toBe(`Line 1: ${o.order.number}: at most 0 more can go (12000 produced, 12000 dispatched)`);
  });

  test('extra after reopen (owner decision 2026-10-31): beyond what was ordered, up to what its Job Cards produced (Completed (Extra)); closed again once it went', async () => {
    // 10000 ordered, 10500 produced: the 10000 go and the order closes
    const o = await produced({}, 10500);
    await send([{ orderId: o.order.id, dispatchQty: 10000 }]);
    expect((await orderOf(o.order.id)).status).toBe('closed');
    const openNow = async () => (await inT((ctx) => dispatches().openOrders(ctx, { clientId: t.client }, 'all'))).map((r) => [r.orderNumber, r.positions.map((p) => [p.pending, p.extra, p.canGo])]);
    expect(await openNow()).toEqual([]);
    // Reopened for dispatch: the 500 more produced may go, as Completed (Extra), never more
    await inT((ctx) => app.get(OrdersService).reopenForDispatch(ctx, o.order.id, 'client takes the extra 500'));
    expect(await openNow()).toEqual([[o.order.number, [[0, 0, 500]]]]);
    expect(await refusal(draft([{ orderId: o.order.id, dispatchQty: 501 }]))).toBe(`Line 1: ${o.order.number}: at most 500 more can go (10500 produced, 10000 dispatched)`);
    const extra = await send([{ orderId: o.order.id, dispatchQty: 300 }]);
    expect(extra.lines[0]).toMatchObject({ ordered: 10000, produced: 10500, alreadyDisp: 10000, balance: 300, dispatchQty: 300, status: 'Completed (Extra)' });
    // Fully dispatched again: closed again (the 200 left go only after another reopen)
    expect(await status(o.order.id)).toMatchObject({ status: 'closed', ordered: 10000, produced: 10500, dispatched: 10300, pending: 0, extra: 300, dispatchStatus: 'fully_dispatched' });
    expect(await refusal(draft([{ orderId: o.order.id, dispatchQty: 200 }]))).toMatch(/is closed \(fully dispatched\): reopen it for dispatch first/);
    await inT((ctx) => app.get(OrdersService).reopenForDispatch(ctx, o.order.id, 'the last 200 too'));
    expect((await send([{ orderId: o.order.id, dispatchQty: 200 }])).lines[0]).toMatchObject({ alreadyDisp: 10300, balance: 500, status: 'Completed (Extra)' });
    expect(await openNow()).toEqual([]);
    // The first extra cancelled gives its 300 back; still fully dispatched (10200 of 10000), it stays closed
    await inT((ctx) => dispatches().cancel(ctx, extra.id, 'extra cartons came back'));
    expect(await status(o.order.id)).toMatchObject({ status: 'closed', dispatched: 10200, extra: 200 });

    // An order in batches, not closed: a batch fully dispatched takes what more its Job Card made for it
    const b = await order({ productId: t.product2, quantity: undefined, batchRequired: true, batches: [{ name: 'B1', quantity: 6000 }, { name: 'B2', quantity: 4000 }] });
    const [b1, b2] = b.order.batches;
    await card([{ artworkId: b.aw, batches: [{ batchId: b1.id, ups: 2, productionQty: 6400 }, { batchId: b2.id, ups: 1, productionQty: 4000 }] }], [b.aw]);
    await send([{ orderId: b.order.id, batchId: b1.id, dispatchQty: 6000 }]);
    expect((await orderOf(b.order.id)).status).toBe('complete');
    const more = await send([{ orderId: b.order.id, batchId: b1.id, dispatchQty: 400 }]);
    expect(more.lines[0]).toMatchObject({ batchNo: 'B1', ordered: 6000, produced: 6400, alreadyDisp: 6000, balance: 400, status: 'Completed (Extra)' });
    expect((await status(b.order.id)).batches.map((x) => [x.name, x.dispatched, x.pending, x.extra])).toEqual([['B1', 6400, 0, 400], ['B2', 0, 4000, 0]]);
  });
});

describe('over HTTP', () => {
  test('rights by plant; the current app\'s answers; the orders that can go and an order\'s status', async () => {
    const o = await produced();
    const v = await produced({ plantId: t.vapi, productId: t.product2 });
    const body = (orderId: string, challanNo: string) => ({ clientId: t.client, challanNo, lines: [{ orderId, dispatchQty: 1000 }] });
    const made = await http().post('/admin/dispatch').set(as('dispatcher')).send(body(o.order.id, 'DC/301'));
    expect([made.status, made.body.status, made.body.message, made.body.data.status]).toEqual([201, true, 'Dispatch saved as draft', 'draft']);
    const sent = await http().post(`/admin/dispatch/${made.body.data.id}/dispatch`).set(as('dispatcher'));
    expect([sent.body.message, sent.body.data.status]).toEqual(['Dispatched', 'dispatched']);
    // Another plant's order: refused, nothing kept
    const elsewhere = await http().post('/admin/dispatch').set(as('dispatcher')).send(body(v.order.id, 'DC/302'));
    expect([elsewhere.status, elsewhere.body]).toEqual([403, { status: false, message: 'You do not have the right to dispatch from this plant for this company / plant (dispatch_create)' }]);
    // Refused for the plant first: nothing of that plant's order (what it produced) is said
    const tooMuch = await http().post('/admin/dispatch').set(as('dispatcher')).send({ clientId: t.client, challanNo: 'DC/303', lines: [{ orderId: v.order.id, dispatchQty: 999999 }] });
    expect([tooMuch.status, tooMuch.body.message]).toEqual([403, elsewhere.body.message]);
    expect((await owner.query(`select count(*)::int as n from documents where doc_type = 'DSP'`)).rows[0].n).toBe(1);
    const refused = await http().post('/admin/dispatch').set(as('dispatcher')).send(body(o.order.id, 'DC/301'));
    expect([refused.status, refused.body]).toEqual([409, { status: false, message: `Delivery Challan "DC/301" is already saved in the system (${made.body.data.number}).` }]);

    // Lists by plant; a dispatch of another plant is not theirs to open; no right at all: refused
    expect((await http().get('/admin/dispatch').set(as('dispatcher'))).body.data.pagination.total).toBe(1);
    expect((await http().get('/admin/dispatch?q=dc/301').set(as('dispatcher'))).body.data.data.map((r: { orders: string[] }) => r.orders)).toEqual([[o.order.number]]);
    expect((await http().get('/admin/dispatch').set(as('vapi'))).body.data.pagination.total).toBe(0);
    const theirs = await http().get(`/admin/dispatch/${made.body.data.id}`).set(as('vapi'));
    expect([theirs.status, theirs.body.message]).toEqual([403, `You do not have the right to work on ${made.body.data.number} for this company / plant (dispatch_read)`]);
    expect((await http().get('/admin/dispatch').set(as('planner'))).body).toEqual({ status: false, message: 'You do not have the right to do this (dispatch_read)' });
    expect((await http().get(`/admin/dispatch/${o.card.id}`).set(as('admin'))).body).toEqual({ status: false, message: 'Dispatch not found' });

    // What can go now, and one order's status
    const open = (await http().get(`/admin/dispatch/open-orders?clientId=${t.client}`).set(as('dispatcher'))).body.data;
    expect(open.map((r: { orderNumber: string; positions: { pending: number; canGo: number }[] }) => [r.orderNumber, r.positions[0].pending, r.positions[0].canGo])).toEqual([[o.order.number, 9000, 9500]]);
    expect((await http().get(`/admin/dispatch/orders/${o.order.id}`).set(as('dispatcher'))).body.data).toMatchObject({ orderNumber: o.order.number, dispatched: 1000, pending: 9000 });
    expect((await http().get(`/admin/dispatch/orders/${o.order.id}`).set(as('vapi'))).status).toBe(403);
    const cancel = await http().post(`/admin/dispatch/${made.body.data.id}/cancel`).set(as('dispatcher')).send({ reason: 'vehicle did not come' });
    expect([cancel.body.message, cancel.body.data.status]).toEqual(['Dispatch cancelled', 'cancelled']);
  });
});

describe('shipping labels', () => {
  test('filled from a dispatched line (receiver, product, batch, pieces; the plant\'s company and address as sender), its boxes and print data', async () => {
    const b = await order({ productId: t.product2, quantity: undefined, batchRequired: true, batches: [{ name: 'SPL-2611', quantity: 4250 }], consigneeAddress: 'Dewas plant' });
    await card([{ artworkId: b.aw, batches: [{ batchId: b.order.batches[0].id, ups: 2, productionQty: 4250 }] }], [b.aw]);
    const d = await draft([{ orderId: b.order.id, batchId: b.order.batches[0].id, dispatchQty: 4250 }]);
    expect(await refusal(inT((ctx) => labels().create(ctx, { dispatchLineId: d.lines[0].id })))).toBe(`Labels are filled from a dispatched dispatch: ${d.number} is draft`);
    await inT((ctx) => dispatches().dispatch(ctx, d.id));

    const made = await http().post('/admin/shipping-label').set(as('dispatcher'))
      .send({ dispatchLineId: d.lines[0].id, nos: 100, bundle: 5, partialShipperHandling: 'separate', shipperDimension: '30*20*15', netWt: '12', grossWt: '12.8 kg' });
    expect([made.status, made.body.message]).toEqual([201, 'Shipping label created successfully']);
    const l = made.body.data;
    expect(l).toMatchObject({
      companyName: 'Acme Pharma Ltd', shippingAddress: 'Dewas plant', productName: 'Demo 20 carton', contact: 'SPL-2611', quantity: 4250, packing: '100 Nos x 5 Bundle', totalBoxes: 9,
      senderCompanyName: 'Parth Offset Pvt Ltd', billingAddress: PLANT_ADDRESS, dispatchId: d.id, dispatchNumber: d.number, plantId: t.ahd, deleted: false, deliveryAtType: 'office',
    });
    // Another plant's dispatch line: refused for the plant first (nothing of that dispatch is said)
    const v = await produced({ plantId: t.vapi, productId: t.product3 });
    const vd = await draft([{ orderId: v.order.id, dispatchQty: 100 }]);
    const theirs = await http().post('/admin/shipping-label').set(as('dispatcher')).send({ dispatchLineId: vd.lines[0].id });
    expect([theirs.status, theirs.body.message]).toEqual([403, 'You do not have the right to make shipping labels for this plant for this company / plant (shippingLabel_create)']);
    const print = (await http().get(`/admin/shipping-label/${l.id}/print-data`).set(as('dispatcher'))).body.data;
    expect(print).toMatchObject({
      fileName: 'shipping_labels_9_boxes.pdf', pages: 2, layout: { perPage: 8, labelWidthMm: 95, labelHeightMm: 67 },
      sender: { name: 'Parth Offset Pvt Ltd', address: 'Plot 12, Example Industrial Estate, Ring Road, Sampleville, Gujarat 380001' }, receiver: { name: 'Acme Pharma Ltd', address: 'Dewas plant' },
      batchNo: 'SPL-2611', shipperSize: '30x20x15 Cm', netWt: '12 Kg', grossWt: '12.8 Kg', totalBoxes: 9,
    });
    expect([print.boxes.length, print.boxes[0], print.boxes[8]]).toEqual([9, { boxNo: 1, totalBoxes: 9, quantity: 500, quantityText: '500', packing: '100 Nos x 5 Bundle' },
      { boxNo: 9, totalBoxes: 9, quantity: 250, quantityText: '250', packing: '100 Nos x 2 Bundle + 50 Box' }]);

    // Edited: the shippers follow NOS and Bundle; the leftover added to the last
    const edited = await inT((ctx) => labels().update(ctx, l.id, { partialShipperHandling: 'add_to_last', reason: 'one carton less' }));
    expect(edited.totalBoxes).toBe(8);
    expect((await inT((ctx) => labels().printData(ctx, l.id))).boxes[7]).toMatchObject({ quantity: 750, quantityText: '700 + 50 = 750', packing: '100 Nos x 7 Bundle + 50 Box' });
    // New NOS and Bundle: the shippers and the packing follow them (the current form rewrites the packing); a typed one stays
    const repacked = await inT((ctx) => labels().update(ctx, l.id, { nos: 250, bundle: 2 }));
    expect([repacked.totalBoxes, repacked.packing]).toEqual([8, '250 Nos x 2 Bundle']);
    expect((await inT((ctx) => labels().update(ctx, l.id, { packing: '250 pcs a bundle', nos: '250' }))).packing).toBe('250 pcs a bundle');
    expect(await refusal(inT((ctx) => labels().update(ctx, l.id, { nos: null })))).toBe('Please provide both NOS and Bundle, or leave both empty.');
    // Both cleared: the packing and the shippers stay as they were
    expect(await inT(async (ctx) => { const x = await labels().update(ctx, l.id, { nos: null, bundle: null }); return [x.nos, x.packing, x.totalBoxes]; })).toEqual([null, '250 pcs a bundle', 8]);
    // Others: by plant; deleted: kept, read-only, in the deleted list
    expect((await http().get(`/admin/shipping-label/${l.id}`).set(as('vapi'))).status).toBe(403);
    expect((await http().get('/admin/shipping-label').set(as('vapi'))).body.data.pagination.total).toBe(0);
    const gone = await http().delete(`/admin/shipping-label/${l.id}`).set(as('dispatcher')).send({ reason: 'printed twice' });
    expect([gone.body.message, gone.body.data.deleted, gone.body.data.status]).toEqual(['Shipping label deleted successfully', true, 2]);
    expect(await refusal(inT((ctx) => labels().update(ctx, l.id, { netWt: '11' })))).toBe('This shipping label is deleted: it can\'t be edited');
    expect([(await http().get('/admin/shipping-label').set(as('dispatcher'))).body.data.pagination.total, (await http().get('/admin/shipping-label?status=deleted').set(as('dispatcher'))).body.data.pagination.total]).toEqual([0, 1]);
    expect((await owner.query(`select action from change_log where doc_id = $1 order by seq`, [l.id])).rows.map((r) => r.action)).toEqual(['create', 'update', 'update', 'update', 'update', 'delete']);
  });

  test('typed for a plant: its sender by default, the current form\'s checks', async () => {
    expect(await refusal(inT((ctx) => labels().create(ctx, { companyName: 'Delta Labs Ltd' })))).toBe('Which plant sends it? (plantId)');
    const l = await inT((ctx) => labels().create(ctx, { plantId: t.vapi, companyName: 'Delta Labs Ltd', productName: 'Delta 10 carton', packing: 'Loose', quantity: '1200', totalBoxes: 3, shippingAddress: 'Mumbai Central' }));
    expect([l.senderCompanyName, l.billingAddress, l.totalBoxes, l.quantity]).toEqual(['Parth Offset Pvt Ltd', 'GIDC, Vapi', 3, 1200]);
    expect(await refusal(inT((ctx) => labels().create(ctx, { plantId: t.vapi, companyName: 'Delta Labs Ltd', productName: 'X', quantity: 10, shippingAddress: 'Y', nos: 10 })))).toBe('Please provide both NOS and Bundle, or leave both empty.');
    expect((await http().get('/admin/shipping-label').set(as('vapi'))).body.data.data.map((r: { companyName: string }) => r.companyName)).toEqual(['Delta Labs Ltd']);
  });
});

describe('the list by several statuses, and the labels\' PDF (for the compatibility layer, 2026-10-31)', () => {
  test('status takes several words: draft,dispatched is every dispatch not cancelled; one word as before', async () => {
    const o = await produced();
    const drafted = await draft([{ orderId: o.order.id, dispatchQty: 100 }]);
    const sent = await send([{ orderId: o.order.id, dispatchQty: 200 }]);
    const gone = await draft([{ orderId: o.order.id, dispatchQty: 300 }]);
    await inT((ctx) => dispatches().cancel(ctx, gone.id, 'typed twice'));
    const numbers = async (status: string) => (await http().get(`/admin/dispatch?status=${status}`).set(as('dispatcher'))).body.data.data.map((r: { number: string }) => r.number).sort();
    expect(await numbers('draft,dispatched')).toEqual([drafted.number, sent.number].sort());
    expect(await numbers('dispatched')).toEqual([sent.number]);
    expect(await numbers('cancelled')).toEqual([gone.number]);
    expect(await numbers('all')).toEqual([drafted.number, sent.number, gone.number].sort());
  });

  test('GET /admin/shipping-label/:id/pdf: one label per shipper, 8 to an A4 page, its file name; by plant', async () => {
    const l = await inT((ctx) => labels().create(ctx, { plantId: t.ahd, companyName: 'Acme Pharma Ltd', productName: 'Demo 40 carton', quantity: 4250, nos: 100, bundle: 5, partialShipperHandling: 'separate', shippingAddress: 'Dewas plant', contact: 'B-1' }));
    const res = await http().get(`/admin/shipping-label/${l.id}/pdf`).set(as('dispatcher')).buffer(true).parse((r, done) => { const c: Buffer[] = []; r.on('data', (x: Buffer) => c.push(x)); r.on('end', () => done(null, Buffer.concat(c))); });
    expect([res.status, res.headers['content-type'], res.headers['content-disposition']]).toEqual([200, 'application/pdf', 'attachment; filename="shipping_labels_9_boxes.pdf"']);
    const { PDFDocument } = await import('pdf-lib');
    expect((await PDFDocument.load(res.body as Buffer)).getPageCount()).toBe(2);
    // The same label gives the same file
    const again = await inT((ctx) => labels().pdf(ctx, l.id));
    expect(again.content.equals(res.body as Buffer)).toBe(true);
    expect((await http().get(`/admin/shipping-label/${l.id}/pdf`).set(as('vapi'))).status).toBe(403);
  });
});
