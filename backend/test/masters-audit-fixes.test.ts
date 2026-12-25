/**
 * The masters' audit fixes (2026-11-23 audit, MASTERS-*), on the database: inactive process options still listed for
 * their own screen, inactive categories and paper types refused on new orders, a tool's client always its product's,
 * one right per master, no twin items, job workers made inactive leaving the Process Master saveable, blank standard
 * rows taken off, a machine's place following its job worker, an employee keeping a place made inactive since, the
 * product edit's reason, the category list's order count and one set of stage words.
 */
import type { INestApplication } from '@nestjs/common';
import { eq, sql } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'vitest';
import { legacyId } from '../src/compat/compat-ids';
import { Principal } from '../src/core/authz/authz';
import { DomainError } from '../src/core/domain-error';
import { Ctx, DbService } from '../src/db/db.service';
import { users as usersTable } from '../src/db/schema';
import { AuthService } from '../src/modules/auth/auth.service';
import { CategoriesService } from '../src/modules/masters/categories.service';
import { ClientsService } from '../src/modules/masters/clients.service';
import { STAGE_LABELS } from '../src/modules/masters/domain/operations';
import { FloorPeopleService } from '../src/modules/masters/floor-people.service';
import { ItemsService } from '../src/modules/masters/items.service';
import { MachinesService } from '../src/modules/masters/machines.service';
import { OperationTypesService } from '../src/modules/masters/operation-types.service';
import { OrderModesService } from '../src/modules/masters/order-modes.service';
import { PaperTypesService } from '../src/modules/masters/paper-types.service';
import { ProcessMasterService } from '../src/modules/masters/process-master.service';
import { ProductsService } from '../src/modules/masters/products.service';
import { SuppliersService } from '../src/modules/masters/suppliers.service';
import { ToolsService } from '../src/modules/masters/tools.service';
import { OrdersService } from '../src/modules/sales/orders.service';
import { RolesService } from '../src/modules/users/roles.service';
import { UsersService } from '../src/modules/users/users.service';
import { startApp } from './helpers';

let app: INestApplication;
let http: Awaited<ReturnType<typeof startApp>>['http'];
let admin: string;
let who: Principal;
let org: { companyId: string; plantId: string };

const as = (token: string) => ({
  get: (path: string) => http().get(`/compat/admin${path}`).set('Authorization', `Bearer ${token}`),
  post: (path: string, body: object = {}) => http().post(`/compat/admin${path}`).set('Authorization', `Bearer ${token}`).send(body),
  put: (path: string, body: object = {}) => http().put(`/compat/admin${path}`).set('Authorization', `Bearer ${token}`).send(body),
});
const inT = <T>(work: (ctx: Ctx) => Promise<T>) => app.get(DbService).inContext({ tenantId: who.tenantId, userId: who.userId }, work);
const refusal = (p: Promise<unknown>) => p.then(() => null, (e: Error & { cause?: Error }) => (e instanceof DomainError ? e.message : e.cause?.message || e.message));
const daysAgo = (n: number) => new Date(Date.now() - n * 864e5).toISOString().slice(0, 10);

/** A user holding only these rights, in a role of its own */
const userWith = async (name: string, permissions: string[]) => {
  const db = app.get(DbService);
  const auth = app.get(AuthService);
  const made = await db.inContext({ tenantId: who.tenantId, userId: who.userId }, async (ctx) => {
    const role = await app.get(RolesService).create(ctx, who, { name: `Role of ${name}`, permissions });
    const slug = name.toLowerCase().replace(/[^a-z]+/g, '');
    return app.get(UsersService).create(ctx, who, { name, userName: slug, email: `patelaryan2707+masters-fix-${slug}@gmail.com`, roles: [{ roleId: role.id }] });
  });
  return db.forTenant(who.tenantId, async (tx) => {
    const [u] = await tx.select({ id: usersTable.id, tokenVersion: usersTable.tokenVersion }).from(usersTable).where(eq(usersTable.id, made.id)).limit(1);
    return (await auth.openSession(tx, who.tenantId, u)).accessToken;
  });
};

/** A paper type, a Box category on it, two clients and a product of the first */
const masters = async () => inT(async (ctx) => {
  const paper = await app.get(PaperTypesService).create(ctx, { name: 'Art Card' });
  const box = await app.get(CategoriesService).create(ctx, { name: 'Box', paperTypeIds: [paper.id] });
  const office = { kind: 'office', address: '17 B Mahal Industrial Estate', state: 'Maharashtra', city: 'Mumbai', district: 'Mumbai', pincode: '400093' };
  const sun = await app.get(ClientsService).create(ctx, { name: 'Sun Pharma Ltd', addresses: [office] });
  const zydus = await app.get(ClientsService).create(ctx, { name: 'Zydus Lifesciences', addresses: [office] });
  const product = await app.get(ProductsService).create(ctx, { name: 'Pantop 40 carton', categoryId: box.id, clientId: sun.id, gsm: 300 });
  return { paper, box, sun, zydus, product };
});

beforeAll(async () => { ({ app, http } = await startApp()); });
afterAll(async () => { await app.close(); });
beforeEach(async () => {
  const reset = (await http().post('/__test/reset')).body;
  admin = reset.token;
  org = reset.org;
  who = await app.get(AuthService).principal(admin);
});

describe('Process Options (MASTERS-01)', () => {
  test('an inactive option is listed with status=all and as deleted, so it can be made active again; the edit keeps its reason', async () => {
    const gloss = (await as(admin).post('/lamination', { name: 'Gloss' })).body.data;
    const matt = (await as(admin).post('/lamination', { name: 'Matt' })).body.data;
    expect((await as(admin).put(`/lamination/${matt._id}`, { status: 0, reason: 'Not used now' })).status).toBe(200);
    const names = async (q: string) => (await as(admin).get(`/lamination?${q}&limit=500`)).body.data.data.map((o: { name: string }) => o.name).sort();
    expect(await names('status=all')).toEqual(['Gloss', 'Matt']);
    expect(await names('status=1')).toEqual(['Gloss']);
    expect(await names('status=deleted')).toEqual(['Matt']);
    expect((await as(admin).put(`/lamination/${matt._id}`, { status: 1 })).body.data.status).toBe(1);
    expect(gloss.status).toBe(1);
  });
});

describe('orders and inactive masters (MASTERS-02)', () => {
  test('a product of an inactive category, or an inactive paper type, is refused on a new order', async () => {
    const m = await masters();
    const [mode] = (await inT((ctx) => app.get(OrderModesService).list(ctx, {}))).data;
    const order = (input: object) => refusal(inT((ctx) => app.get(OrdersService).create(ctx, {
      plantId: org.plantId, orderModeId: mode.id, clientId: m.sun.id, productId: m.product.id, quantity: 1000, poNo: 'PO-1', poDate: daysAgo(1), confirmDuplicate: true, ...input,
    })));
    await inT((ctx) => app.get(PaperTypesService).setStatus(ctx, m.paper.id, 0));
    expect(await order({ paperTypeId: m.paper.id })).toBe('Paper type Art Card is inactive');
    await inT((ctx) => app.get(PaperTypesService).setStatus(ctx, m.paper.id, 1));
    expect(await order({ paperTypeId: m.paper.id })).toBeNull();
    // The category's list counts that order
    const listed = (await as(admin).get('/category?limit=10')).body.data.data.find((c: { name: string }) => c.name === 'Box');
    expect(listed.usedInOrders).toBe(1);
    await inT((ctx) => app.get(CategoriesService).setStatus(ctx, m.box.id, 0));
    expect(await order({})).toBe('Category Box is inactive: product Pantop 40 carton can\'t be ordered');
  });
});

describe('tools and their product\'s client (MASTERS-05, MASTERS-06, MASTERS-20)', () => {
  test('another client than the product\'s is refused; the product moving to another client takes its tools along; the edit reason is kept', async () => {
    const m = await masters();
    const die = await inT((ctx) => app.get(ToolsService).create(ctx, { kind: 'offset_die', code: 'D-1', name: 'Pantop die', productId: m.product.id }));
    expect(die.clientId).toBe(m.sun.id);
    expect(await refusal(inT((ctx) => app.get(ToolsService).update(ctx, die.id, { clientId: m.zydus.id })))).toBe('Pantop 40 carton is another client\'s product');
    // No client sent: the product's stays
    expect((await inT((ctx) => app.get(ToolsService).update(ctx, die.id, { clientId: null }))).clientId).toBe(m.sun.id);
    await inT((ctx) => app.get(ProductsService).update(ctx, m.product.id, { clientId: m.zydus.id }));
    expect((await inT((ctx) => app.get(ToolsService).get(ctx, die.id))).clientId).toBe(m.zydus.id);

    await as(admin).put(`/product/${legacyId(m.product.id)}`, { productName: 'Pantop 40 carton (new)', editReasons: ['Name corrected'] });
    const changes = (await http().get(`/admin/documents/${m.product.id}/changes`).set('Authorization', `Bearer ${admin}`)).body.data;
    expect(changes.some((c: { reason: string | null }) => c.reason === 'Name corrected')).toBe(true);
  });
});

describe('one right per master (MASTERS-07)', () => {
  test('the Tools page changes a die only with the die\'s own right; process types are written with the Process Master\'s', async () => {
    const m = await masters();
    const die = await inT((ctx) => app.get(ToolsService).create(ctx, { kind: 'offset_die', code: 'D-2', name: 'Die two', productId: m.product.id }));
    const film = await inT((ctx) => app.get(ToolsService).create(ctx, { kind: 'spot_uv_film', code: 'F-1', name: 'Film one', artworkNumber: 'A-1' }));
    const machineOnly = await userWith('Machine Only', ['machine_read', 'machine_update', 'machine_create']);
    const die403 = await as(machineOnly).put(`/inventory/tools/${legacyId(die.id)}`, { name: 'Die renamed' });
    expect(die403.status).toBe(403);
    expect((await as(machineOnly).post(`/inventory/tools/${legacyId(die.id)}/status`, { status: 0 })).status).toBe(403);
    expect((await as(machineOnly).put(`/inventory/tools/${legacyId(film.id)}`, { name: 'Film renamed' })).status).toBe(200);
    expect((await as(machineOnly).post('/inventory/tools', { kind: 'offset_die', code: 'D-3', name: 'x', artworkNumber: 'A-2' })).status).toBe(403);

    const routingOnly = await userWith('Routing Only', ['routing_read', 'routing_create', 'routing_update']);
    expect((await as(routingOnly).post('/inventory/process-types', { label: 'Braille dots', stage: 'piece' })).status).toBe(403);
    expect((await as(machineOnly).post('/inventory/process-types', { label: 'Braille dots', stage: 'piece' })).status).toBe(201);
  });
});

describe('items (MASTERS-10)', () => {
  test('an active item of the same type and name is refused, made or renamed; another type may share the name', async () => {
    const items = app.get(ItemsService);
    const glue = await inT((ctx) => items.create(ctx, { itemType: 'other', name: 'Pasting glue', stockUom: 'Kg' }));
    expect(await refusal(inT((ctx) => items.create(ctx, { itemType: 'other', name: ' PASTING glue ', stockUom: 'Kg' })))).toBe(`Other PASTING glue already exists (${glue.code}): use that one`);
    const tape = await inT((ctx) => items.create(ctx, { itemType: 'other', name: 'Tape', stockUom: 'Nos' }));
    expect(await refusal(inT((ctx) => items.update(ctx, tape.id, { name: 'Pasting glue' })))).toMatch(/already exists/);
    expect(await refusal(inT((ctx) => items.create(ctx, { itemType: 'packing', name: 'Pasting glue', stockUom: 'Kg' })))).toBeNull();
    // Inactive: a new one may take the name, and the old one can't come back beside it
    await inT((ctx) => items.setStatus(ctx, glue.id, 0));
    await inT((ctx) => items.create(ctx, { itemType: 'other', name: 'Pasting glue', stockUom: 'Kg' }));
    expect(await refusal(inT((ctx) => items.setStatus(ctx, glue.id, 1)))).toMatch(/already exists/);
  });
});

describe('the Process Master (MASTERS-03, MASTERS-16, MASTERS-21)', () => {
  test('a job worker made inactive leaves the row and does not block a save; a blank standard row is taken off; one set of stage words', async () => {
    const suppliersSvc = app.get(SuppliersService);
    const pm = app.get(ProcessMasterService);
    const worker = await inT((ctx) => suppliersSvc.create(ctx, { name: 'Art Effect', gstRegistrationType: 'unregistered', roles: ['tooling'] }));
    const row = await inT((ctx) => pm.set(ctx, 'lamination', { jobWorkerIds: [worker.id], normallyAt: { kind: 'jobWorker', id: worker.id } }));
    expect(row?.jobWorkers.map((w) => w.id)).toEqual([worker.id]);
    await inT((ctx) => suppliersSvc.setStatus(ctx, worker.id, 0));
    const after = (await inT((ctx) => pm.list(ctx))).rows.find((r) => r.code === 'lamination');
    expect(after?.jobWorkers).toEqual([]);
    expect(after?.normallyAt).toEqual({ kind: 'factory' });
    // An older screen sending it back is not refused
    expect(await refusal(inT((ctx) => pm.set(ctx, 'lamination', { jobWorkerIds: [worker.id], normallyAt: { kind: 'factory' } })))).toBeNull();

    await as(admin).put('/process-master/lamination', { standards: [{ plantId: legacyId(org.plantId), speedPerHour: 3000 }] });
    expect((await as(admin).get('/process-master/lamination')).body.data.standards).toHaveLength(1);
    await as(admin).put('/process-master/lamination', { standards: [{ plantId: legacyId(org.plantId), speedPerHour: '', makeReadyMinutes: '', makeReadyWaste: '', runningWastePct: '' }] });
    expect((await as(admin).get('/process-master/lamination')).body.data.standards).toHaveLength(0);

    const types = await inT((ctx) => app.get(OperationTypesService).list(ctx));
    expect(types.find((t) => t.code === 'printing')?.stageLabel).toBe(STAGE_LABELS.sheet);
    expect((await inT((ctx) => pm.list(ctx))).options.stages).toEqual([{ value: 'sheet', label: STAGE_LABELS.sheet }, { value: 'piece', label: STAGE_LABELS.piece }]);
  });
});

describe('machines and employees (MASTERS-23, MASTERS-26)', () => {
  test('a machine given a job worker becomes that job worker\'s place; list rows carry their place; an employee keeps a place made inactive since', async () => {
    const machines = app.get(MachinesService);
    const press = await inT((ctx) => machines.create(ctx, { name: 'Komori 1', operationKinds: ['printing'], maxColours: 4, plantId: org.plantId }));
    const folder = await inT((ctx) => machines.create(ctx, { name: 'Folder 1', operationKinds: ['pasting'], plantId: org.plantId }));
    expect(press.placeKind).toBe('machine');
    const listed = await inT((ctx) => machines.list(ctx, { status: 'all' }));
    expect(listed.data.every((m) => m.placeKind === 'machine')).toBe(true);
    const worker = await inT((ctx) => app.get(SuppliersService).create(ctx, { name: 'Midas Print', gstRegistrationType: 'unregistered', roles: ['job_work'] }));
    expect((await inT((ctx) => machines.update(ctx, folder.id, { supplierId: worker.id }))).placeKind).toBe('job_worker');
    expect((await inT((ctx) => machines.update(ctx, folder.id, { supplierId: null }))).placeKind).toBe('machine');

    const people = app.get(FloorPeopleService);
    const person = await inT((ctx) => people.create(ctx, who, { name: 'Ramesh', plantId: org.plantId, workCentreIds: [press.id], role: 'operator' }));
    await inT((ctx) => machines.setStatus(ctx, press.id, 0, 'Sold'));
    const kept = await inT((ctx) => people.update(ctx, who, person.id, { workCentreIds: [press.id, folder.id] }));
    expect([...kept.workCentreIds].sort()).toEqual([press.id, folder.id].sort());
    const other = await inT((ctx) => people.create(ctx, who, { name: 'Suresh', plantId: org.plantId, role: 'operator' }));
    expect(await refusal(inT((ctx) => people.update(ctx, who, other.id, { workCentreIds: [press.id] })))).toBe('Komori 1 is inactive');
  });
});

describe('choice lists from the server (MASTERS-15)', () => {
  test('the Organisation screen reads the location kinds in the platform\'s words; the platform\'s own places are not added there', async () => {
    const kinds = (await as(admin).get('/inventory/organisation/location-kinds')).body.data.kinds as { value: string; label: string; addable: boolean }[];
    expect(kinds.find((k) => k.value === 'production')).toEqual({ value: 'production', label: 'Production', addable: true });
    expect(kinds.filter((k) => !k.addable).map((k) => k.value).sort()).toEqual(['vendor', 'wip']);
  });

  test('the Category form\'s process forms and the Planning Policy\'s choices come with the enums', async () => {
    const res = await as(admin).get('/inventory/settings/enums');
    const enums = res.body.data?.processForms ? res.body.data : res.body;
    expect(enums.processForms).toContainEqual({ value: 'calendar', label: 'Calendar (binding)' });
    expect(enums.buyingTypes.map((o: { label: string }) => o.label)).toEqual(['Job-specific', 'Common stock', 'Replenishment']);
    expect(enums.lotSizings.map((o: { value: string }) => o.value)).toEqual(['fixed_quantity', 'lot_for_lot', 'min_max']);
    expect(enums.reviewMethods).toEqual([{ value: 'continuous', label: 'Continuous' }, { value: 'periodic', label: 'Periodic' }]);
  });
});

describe('a supplier edit checks what it changes (2026-12-25)', () => {
  test('an imported phone the old app took does not block adding an item type; a phone typed now is still checked', async () => {
    const svc = () => app.get(SuppliersService);
    const s = await inT((ctx) => svc().create(ctx, { name: 'Old Paper Mart', gstRegistrationType: 'unregistered', itemTypes: ['other'] }));
    // As the factory export brought it: two numbers in one field
    await inT((ctx) => ctx.tx.execute(sql`update suppliers set phone = ${'079-22171011, 9825012345 / 9909912345'} where id = ${s.id}`));
    const after = await inT((ctx) => svc().update(ctx, s.id, { itemTypes: ['other', 'paper'] }));
    expect(after.itemTypes).toEqual(['other', 'paper']);
    expect(after.phone).toBe('079-22171011, 9825012345 / 9909912345');
    await expect(inT((ctx) => svc().update(ctx, s.id, { phone: 'call me' }))).rejects.toThrow('Not a valid phone: call me');
  });
});
