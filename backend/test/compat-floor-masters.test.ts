/**
 * The Reasons, Floor People and Operation Standards screens' routes under /compat/admin/inventory: answers in the
 * screens' 24-hex ids, the services' refusals passed through, rights per route and per plant.
 */
import type { INestApplication } from '@nestjs/common';
import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'vitest';
import { legacyId } from '../src/compat/compat-ids';
import { OrgService } from '../src/core/org/org.service';
import { DbService } from '../src/db/db.service';
import { users } from '../src/db/schema';
import { AuthService } from '../src/modules/auth/auth.service';
import { MachinesService } from '../src/modules/masters/machines.service';
import { AccessService } from '../src/core/authz/access.service';
import { RolesService } from '../src/modules/users/roles.service';
import { UsersService } from '../src/modules/users/users.service';
import { startApp } from './helpers';

let app: INestApplication;
let http: Awaited<ReturnType<typeof startApp>>['http'];
type Session = { token: string; user: { id: string; name: string }; org: { companyId: string; plantId: string; storeId: string } };
let s: Session;
let tenantId: string;
const L = (uuid: string) => legacyId(uuid) as string;
const HEX = /^[0-9a-f]{24}$/;
const NO_ROW = '0123456789abcdef01234567';
const NO_UUID = '7d5f4a52-0c3b-4c4e-9f1e-2b6c1d0e9a11';

const as = (token: string) => ({
  get: (path: string, query: Record<string, unknown> = {}) => http().get(`/compat/admin${path}`).query(query).set('Authorization', `Bearer ${token}`),
  post: (path: string, body: object = {}) => http().post(`/compat/admin${path}`).set('Authorization', `Bearer ${token}`).send(body),
  put: (path: string, body: object = {}) => http().put(`/compat/admin${path}`).set('Authorization', `Bearer ${token}`).send(body),
});
const admin = () => as(s.token);
const asAdmin = async <T>(work: (ctx: Parameters<Parameters<DbService['inContext']>[1]>[0], who: Awaited<ReturnType<AuthService['principal']>>) => Promise<T>) => {
  const who = await app.get(AuthService).principal(s.token);
  return app.get(DbService).inContext({ tenantId, userId: who.userId }, (ctx) => work(ctx, who));
};
/** A user holding only these rights: everywhere, or at one plant */
const userWith = async (name: string, permissions: string[], plantId?: string) => {
  const made = await asAdmin(async (ctx, who) => {
    const role = await app.get(RolesService).create(ctx, who, { name: `${name} role`, permissions });
    const user = await app.get(UsersService).create(ctx, who, { name, userName: name.toLowerCase(), email: `patelaryan2707+floor-${name.toLowerCase()}@gmail.com`, roles: plantId ? [] : [{ roleId: role.id }] });
    if (plantId) await app.get(AccessService).assignRole(ctx, { userId: user.id, roleId: role.id, plantId });
    return user;
  });
  return app.get(DbService).forTenant(tenantId, async (tx) => {
    const [u] = await tx.select({ id: users.id, tokenVersion: users.tokenVersion }).from(users).where(eq(users.id, made.id));
    return (await app.get(AuthService).openSession(tx, tenantId, u)).accessToken;
  });
};
const machine = (name: string, plantId?: string) => asAdmin((ctx) => app.get(MachinesService).create(ctx, { name, machineType: 'Printing', operationKinds: ['printing'], maxColours: 4, ...(plantId ? { plantId } : {}) }));
const secondPlant = () => asAdmin((ctx) => app.get(OrgService).createPlant(ctx, { companyId: s.org.companyId, code: 'P2', name: 'Second Plant' }));

beforeAll(async () => { ({ app, http } = await startApp()); });
afterAll(async () => { await app.close(); });
beforeEach(async () => {
  s = (await http().post('/__test/reset')).body;
  tenantId = (await app.get(AuthService).principal(s.token)).tenantId;
});

describe('reasons', () => {
  const R = '/inventory/reasons';

  test('the kinds to choose from are the service\'s own', async () => {
    const res = await admin().get(`${R}/options`);
    expect(res.status).toBe(200);
    expect(res.body.data.kinds).toContainEqual({ code: 'qc_reject', label: 'QC reject' });
    expect(res.body.data.kinds.map((k: { code: string }) => k.code)).toEqual(['waste', 'downtime', 'qc_reject', 'qc_cause', 'extra_material', 'close_short', 'job_stop', 'reprint', 'grn_reject', 'rate_change', 'gsm_change', 'stock_adjustment', 'grn_variance', 'mr_purpose', 'mr_supplementary', 'order_close', 'quantity_change', 'process_change', 'artwork_change', 'approval_cancel', 'step_edit', 'die_drawing_change', 'extra_plate', 'record_cancel', 'fg_write_off', 'customer_return', 'mr_cut', 'paper_alternative', 'supply_reassign', 'floor_role', 'plate_type', 'die_type', 'transport_mode', 'return_decision', 'return_disposition', 'issue_return_target', 'qc_status', 'issue_type', 'return_type', 'debit_note_type']);
    // The documents a reason can be limited to (a cancel reason: an order's, a PO's …)
    expect(res.body.data.documents).toContainEqual({ value: 'purchaseOrder', label: 'Purchase Order' });
  });

  test('a form chooses a kind\'s reasons (owner 2026-11-21: the lists that were in the code): anyone, the active ones; the starting list until the company adds its own, which keeps it; asks who; for some documents', async () => {
    // A user with only the pickers' right on the reasons (every role holds it: EVERY_ROLE_RIGHTS)
    const nobody = await userWith('Picker', ['reason_pick']);
    const pick = async (kind: string, token = nobody) => (await as(token).get(R, { kind, pick: '1' })).body.data as { code: string; label: string; needsNote: boolean; needsPerson: boolean; appliesTo: string[] }[];
    // The starting list, for a user with no right on the master (the reason_pick every role has)
    expect((await pick('order_close')).map((r) => [r.code, r.needsNote, r.needsPerson])).toEqual([
      ['OVER_PRINTED', false, true], ['PRODUCTION_ADJUST', false, false], ['MATERIAL_LOSS', false, false], ['SYSTEM_MIGRATION', false, false], ['TESTING', false, false], ['OTHER', true, false],
    ]);
    expect((await as(nobody).get(R, { kind: 'order_close' })).body.data).toHaveLength(6);
    // A cancel reason is for some documents ("default": those with none of their own)
    const cancel = await pick('record_cancel');
    expect(cancel.find((r) => r.code === 'DUPLICATE_PO')?.appliesTo).toEqual(['purchaseOrder']);
    expect(cancel.filter((r) => r.appliesTo.includes('default'))).toHaveLength(5);
    // The company's first own one: the starting list is brought in with it (nothing offered goes away), as it was given
    const made = await admin().post(R, { kind: 'order_close', code: 'SHORT_RUN', label: 'Short run on press', needsPerson: true, appliesTo: ['jobSheetPreparation'] });
    expect([made.status, made.body.data]).toEqual([201, expect.objectContaining({ code: 'SHORT_RUN', needsPerson: true, appliesTo: ['jobSheetPreparation'] })]);
    // In the starting list's order, then the company's own (the screens put the one needing a note last)
    expect((await pick('order_close')).map((r) => r.code)).toEqual(['OVER_PRINTED', 'PRODUCTION_ADJUST', 'MATERIAL_LOSS', 'SYSTEM_MIGRATION', 'TESTING', 'OTHER', 'SHORT_RUN']);
    // Changed (asks who no more, for every document), made inactive: no longer offered
    expect((await admin().put(`${R}/${made.body.data._id}`, { needsPerson: false, appliesTo: [] })).body.data).toMatchObject({ needsPerson: false, appliesTo: [] });
    expect((await admin().put(`${R}/${made.body.data._id}`, { needsPerson: 'yes' })).body.message).toBe('needsPerson is true or false');
    await admin().post(`${R}/${made.body.data._id}/status`, { status: 0 });
    expect((await pick('order_close')).map((r) => r.code)).not.toContain('SHORT_RUN');
  });

  test('added, listed by kind, changed, deactivated and back; the code once per kind; kind and code stay', async () => {
    const made = await admin().post(R, { kind: 'waste', code: 'paper tear', label: 'Paper  tear', needsNote: true });
    expect([made.status, made.body.message]).toEqual([201, 'Reason added']);
    expect(made.body.data).toMatchObject({ kind: 'waste', code: 'PAPER_TEAR', label: 'Paper tear', needsNote: true, status: 1, kindLabel: 'Waste' });
    const id = made.body.data._id;
    expect(id).toMatch(HEX);
    expect(JSON.stringify(made.body)).not.toMatch(/[0-9a-f]{8}-[0-9a-f]{4}-/);

    const twice = await admin().post(R, { kind: 'waste', code: 'PAPER_TEAR', label: 'Again' });
    expect([twice.status, twice.body.message]).toEqual([409, 'Waste reason PAPER_TEAR already exists']);
    expect((await admin().post(R, { kind: 'downtime', code: 'PAPER_TEAR', label: 'Other kind, same code' })).status).toBe(201);
    expect((await admin().post(R, { kind: 'nonsense', code: 'X', label: 'Y' })).status).toBe(400);
    expect((await admin().post(R, { kind: 'waste', code: 'bad code!', label: 'Y' })).status).toBe(400);
    expect((await admin().post(R, { kind: 'waste', code: 'NOWORDS' })).status).toBe(400);

    expect((await admin().get(R, { kind: 'waste' })).body.data.map((r: { label: string }) => r.label)).toEqual(['Paper tear']);
    expect((await admin().get(R, { kind: 'nonsense' })).status).toBe(400);

    const changed = await admin().put(`${R}/${id}`, { label: 'Paper torn', needsNote: false });
    expect([changed.status, changed.body.message]).toEqual([200, 'Reason saved']);
    expect(changed.body.data).toMatchObject({ label: 'Paper torn', needsNote: false, code: 'PAPER_TEAR' });
    expect((await admin().put(`${R}/${id}`, { code: 'OTHER' })).status).toBe(400);
    expect((await admin().put(`${R}/${id}`, { kind: 'downtime' })).status).toBe(400);

    expect((await admin().post(`${R}/${id}/status`, { status: 7 })).status).toBe(400);
    const off = await admin().post(`${R}/${id}/status`, { status: 0 });
    expect([off.status, off.body.data.status]).toEqual([200, 0]);
    expect((await admin().get(R, { kind: 'waste' })).body.data).toEqual([]);
    expect((await admin().get(R, { kind: 'waste', status: 'all' })).body.data).toEqual([expect.objectContaining({ _id: id, status: 0 })]);
    expect((await admin().post(`${R}/${id}/status`, { status: 1 })).body.data.status).toBe(1);
  });

  test('a row that is not there is a 404, a 24-hex id or a well-formed UUID', async () => {
    for (const id of [NO_ROW, NO_UUID, 'not-an-id']) {
      expect((await admin().put(`${R}/${id}`, { label: 'X' })).status).toBe(404);
      expect((await admin().post(`${R}/${id}/status`, { status: 0 })).status).toBe(404);
    }
  });

  test('rights: none refused, read only reads', async () => {
    const nobody = await userWith('Noreason', []);
    expect((await as(nobody).get(R)).status).toBe(403);
    expect((await as(nobody).get(`${R}/options`)).status).toBe(403);
    const reader = await userWith('Reasonreader', ['reason_read']);
    expect((await as(reader).get(R)).status).toBe(200);
    expect((await as(reader).post(R, { kind: 'waste', code: 'A', label: 'B' })).status).toBe(403);
    const { body } = await admin().post(R, { kind: 'waste', code: 'A', label: 'B' });
    expect((await as(reader).put(`${R}/${body.data._id}`, { label: 'C' })).status).toBe(403);
    expect((await as(reader).post(`${R}/${body.data._id}/status`, { status: 0 })).status).toBe(403);
    const adder = await userWith('Reasonadder', ['reason_read', 'reason_create']);
    expect((await as(adder).post(R, { kind: 'waste', code: 'D', label: 'E' })).status).toBe(201);
    expect((await as(adder).put(`${R}/${body.data._id}`, { label: 'C' })).status).toBe(403);
  });
});

describe('floor people', () => {
  const P = '/inventory/floor-people';
  const department = async (name: string) => (await admin().post('/department', { name })).body.data._id as string;

  test('added with a department, a login and work centres; the list and one person; legacy ids everywhere', async () => {
    const press = await machine('Press One');
    const dept = await department('Press Room');
    const options = (await admin().get(`${P}/options`)).body.data;
    expect(options.plants).toEqual([expect.objectContaining({ _id: L(s.org.plantId) })]);
    expect(options.workCentres).toEqual([expect.objectContaining({ _id: L(press.id), name: 'Press One', plantId: L(s.org.plantId) })]);

    const made = await admin().post(P, { name: 'Ramesh  Patel', departmentId: dept, userId: L(s.user.id), workCentreIds: [L(press.id)] });
    expect([made.status, made.body.message]).toEqual([201, 'Shop-floor person added']);
    expect(made.body.data).toMatchObject({ name: 'Ramesh Patel', plantId: L(s.org.plantId), departmentId: dept, userId: L(s.user.id), workCentreIds: [L(press.id)], status: 1 });
    expect(made.body.data.code).toBeTruthy();
    expect(JSON.stringify(made.body)).not.toMatch(/[0-9a-f]{8}-[0-9a-f]{4}-/);

    const one = await admin().get(`${P}/${made.body.data._id}`);
    expect(one.body.data).toMatchObject({ _id: made.body.data._id, departmentName: 'Press Room', workCentres: [expect.objectContaining({ _id: L(press.id), name: 'Press One' })] });

    const list = (await admin().get(P)).body.data;
    expect(list.pagination.total).toBe(1);
    expect(list.data).toEqual([expect.objectContaining({ code: made.body.data.code, departmentName: 'Press Room', workCentres: ['Press One'] })]);
  });

  test('the list\'s search, plant, work centre and inactive filters; a limit above the platform\'s 200 a page', async () => {
    const second = await secondPlant();
    const one = await machine('Press A');
    const two = await machine('Press B', second.id);
    const a = (await admin().post(P, { code: 'ab1', name: 'Asha', workCentreIds: [L(one.id)] })).body.data;
    const b = (await admin().post(P, { code: 'ab2', name: 'Bharat', plantId: L(second.id), workCentreIds: [L(two.id)] })).body.data;
    const names = async (query: Record<string, unknown>) => (await admin().get(P, query)).body.data.data.map((r: { name: string }) => r.name);
    expect(a.code).toBe('AB1');
    expect(await names({})).toEqual(['Asha', 'Bharat']);
    expect(await names({ q: 'bhar' })).toEqual(['Bharat']);
    expect(await names({ q: 'AB1' })).toEqual(['Asha']);
    expect(await names({ plantId: L(second.id) })).toEqual(['Bharat']);
    expect(await names({ workCentreId: L(one.id) })).toEqual(['Asha']);
    expect(await names({ limit: 1000 })).toEqual(['Asha', 'Bharat']);
    expect((await admin().get(P, { plantId: NO_ROW })).status).toBe(404);
    expect((await admin().get(P, { workCentreId: NO_ROW })).status).toBe(404);
    expect((await admin().post(`${P}/${b._id}/status`, { status: 0 })).body.data.status).toBe(0);
    expect(await names({})).toEqual(['Asha']);
    expect(await names({ status: 'all' })).toEqual(['Asha', 'Bharat']);
    expect((await admin().post(`${P}/${b._id}/status`, { status: 1 })).body.data.status).toBe(1);
  });

  test('a change touches only what is sent; lists replace; blank clears; code and plant stay', async () => {
    const press = await machine('Press One');
    const bench = await machine('Bench One');
    const dept = await department('Press Room');
    const made = (await admin().post(P, { name: 'Ramesh', departmentId: dept, userId: L(s.user.id), workCentreIds: [L(press.id)] })).body.data;
    const url = `${P}/${made._id}`;

    const named = await admin().put(url, { name: 'Ramesh K' });
    expect([named.status, named.body.message]).toEqual([200, 'Shop-floor person saved']);
    expect(named.body.data).toMatchObject({ name: 'Ramesh K', departmentId: dept, userId: L(s.user.id), workCentreIds: [L(press.id)] });

    expect((await admin().put(url, { workCentreIds: [L(bench.id)] })).body.data.workCentres.map((w: { name: string }) => w.name)).toEqual(['Bench One']);
    expect((await admin().put(url, { workCentreIds: [] })).body.data.workCentreIds).toEqual([]);
    expect((await admin().put(url, { departmentId: null, userId: null })).body.data).toMatchObject({ departmentId: null, userId: null, name: 'Ramesh K' });

    expect((await admin().put(url, { code: 'OTHER' })).status).toBe(400);
    const second = await secondPlant();
    expect((await admin().put(url, { plantId: L(second.id) })).status).toBe(400);
    expect((await admin().put(url, { plantId: L(s.org.plantId) })).status).toBe(200);
  });

  test('employees (owner 2026-11-19): a role (an operator unless given) and a mobile (10 digits, +91 and spaces aside); both changed and cleared; refused in words', async () => {
    const options = (await admin().get(`${P}/options`)).body.data;
    expect(options.roles.map((r: { label: string }) => r.label)).toEqual(['Operator', 'Assistant operator', 'Helper', 'Supervisor']);
    const made = (await admin().post(P, { name: 'Mahesh' })).body.data;
    expect(made).toMatchObject({ role: 'operator', mobile: null });
    const url = `${P}/${made._id}`;
    expect((await admin().put(url, { role: 'helper', mobile: '+91 97237-38044' })).body.data).toMatchObject({ role: 'helper', mobile: '9723738044' });
    expect((await admin().get(P)).body.data.data.find((r: { name: string }) => r.name === 'Mahesh')).toMatchObject({ role: 'helper', mobile: '9723738044' });
    expect((await admin().put(url, { mobile: '' })).body.data).toMatchObject({ role: 'helper', mobile: null });
    const badMobile = await admin().put(url, { mobile: '12345' });
    expect([badMobile.status, badMobile.body.message]).toEqual([400, 'A mobile number is 10 digits, starting 6 to 9']);
    const badRole = await admin().post(P, { name: 'Kiran', role: 'boss' });
    expect([badRole.status, badRole.body.message]).toEqual([400, 'A role is one of: Operator, Assistant operator, Helper, Supervisor']);
  });

  test('refusals: a used code, one user twice, no name, a work centre of another plant, ids not there, no list', async () => {
    const second = await secondPlant();
    const far = await machine('Far Press', second.id);
    const first = (await admin().post(P, { code: 'OPR9', name: 'One', userId: L(s.user.id) })).body.data;
    expect((await admin().post(P, { code: 'opr9', name: 'Two' })).status).toBe(409);
    expect((await admin().post(P, { name: 'Three', userId: L(s.user.id) })).status).toBe(409);
    expect((await admin().post(P, { name: '  ' })).status).toBe(400);
    const elsewhere = await admin().post(P, { name: 'Four', workCentreIds: [L(far.id)] });
    expect([elsewhere.status, elsewhere.body.message]).toEqual([400, 'Far Press stands in another plant']);
    expect((await admin().post(P, { name: 'Five', workCentreIds: L(far.id) })).status).toBe(400);
    for (const id of [NO_ROW, NO_UUID]) {
      expect((await admin().post(P, { name: 'Six', workCentreIds: [id] })).status).toBe(404);
      expect((await admin().post(P, { name: 'Six', departmentId: id })).status).toBe(404);
      expect((await admin().post(P, { name: 'Six', userId: id })).status).toBe(404);
      expect((await admin().post(P, { name: 'Six', plantId: id })).status).toBe(404);
      expect((await admin().get(`${P}/${id}`)).status).toBe(404);
      expect((await admin().put(`${P}/${id}`, { name: 'X' })).status).toBe(404);
      expect((await admin().post(`${P}/${id}/status`, { status: 0 })).status).toBe(404);
    }
    expect((await admin().put(`${P}/${first._id}`, { name: 'One' })).status).toBe(200);
  });

  test('a work centre gone inactive: the person keeps it and can still be renamed, sending it again keeps it (the form sends the whole list), giving it to another is refused, taking it off works', async () => {
    const press = await machine('Old Press');
    const made = (await admin().post(P, { name: 'Ramesh', workCentreIds: [L(press.id)] })).body.data;
    await asAdmin((ctx) => app.get(MachinesService).setStatus(ctx, press.id, 0, 'sold'));
    expect((await admin().get(`${P}/options`)).body.data.workCentres).toEqual([]);
    const url = `${P}/${made._id}`;
    expect((await admin().get(url)).body.data.workCentres).toEqual([expect.objectContaining({ name: 'Old Press' })]);
    expect((await admin().put(url, { name: 'Ramesh K' })).body.data).toMatchObject({ name: 'Ramesh K', workCentreIds: [L(press.id)] });
    const again = await admin().put(url, { name: 'Ramesh K', workCentreIds: [L(press.id)] });
    expect([again.status, again.body.data.workCentreIds]).toEqual([200, [L(press.id)]]);
    const other = (await admin().post(P, { name: 'Suresh' })).body.data;
    const refused = await admin().put(`${P}/${other._id}`, { workCentreIds: [L(press.id)] });
    expect([refused.status, refused.body.message]).toEqual([400, 'Old Press is inactive']);
    expect((await admin().put(url, { workCentreIds: [] })).body.data.workCentreIds).toEqual([]);
  });

  test('rights: per route, and at another plant the service refuses', async () => {
    const second = await secondPlant();
    const nobody = await userWith('Nofloor', []);
    expect((await as(nobody).get(P)).status).toBe(403);
    expect((await as(nobody).get(`${P}/options`)).status).toBe(403);
    const reader = await userWith('Floorreader', ['floorPerson_read']);
    const made = (await admin().post(P, { name: 'Ramesh' })).body.data;
    expect((await as(reader).get(`${P}/${made._id}`)).status).toBe(200);
    expect((await as(reader).post(P, { name: 'X' })).status).toBe(403);
    expect((await as(reader).put(`${P}/${made._id}`, { name: 'X' })).status).toBe(403);
    expect((await as(reader).post(`${P}/${made._id}/status`, { status: 0 })).status).toBe(403);

    const local = await userWith('Floorlocal', ['floorPerson_read', 'floorPerson_create', 'floorPerson_update'], second.id);
    expect((await as(local).post(P, { name: 'Here', plantId: L(second.id) })).status).toBe(201);
    expect((await as(local).post(P, { name: 'There', plantId: L(s.org.plantId) })).status).toBe(403);
    expect((await as(local).put(`${P}/${made._id}`, { name: 'X' })).status).toBe(403);
    expect((await as(local).post(`${P}/${made._id}/status`, { status: 0 })).status).toBe(403);
  });
});

describe('operation standards', () => {
  const O = '/inventory/operation-standards';
  const printing = { operation: 'printing', speedPerHour: '8000', makeReadyMinutes: '30', makeReadyWaste: '150', runningWastePct: '2.5' };

  test('the operations, sources and plants to choose from', async () => {
    const { data } = (await admin().get(`${O}/options`)).body;
    expect(data.operations[0]).toEqual({ code: 'sheeting', label: 'Sheeting' });
    expect(data.operations).toContainEqual({ code: 'die_cut', label: 'Die-cut' });
    expect(data.sources).toEqual(['estimate', 'factory']);
    expect(data.plants).toEqual([expect.objectContaining({ _id: L(s.org.plantId) })]);
  });

  test('every plant\'s and one plant\'s kept apart; setting again edits the row; 0 is a figure, blank clears', async () => {
    const every = await admin().post(O, printing);
    expect([every.status, every.body.message]).toEqual([201, 'Standard values saved']);
    expect(every.body.data).toMatchObject({ plantId: null, plantName: null, label: 'Printing', speedUnit: 'sheets', speedPerHour: 8000, makeReadyMinutes: 30, makeReadyWaste: 150, runningWastePct: 2.5, source: 'factory' });
    expect(every.body.data._id).toMatch(HEX);
    const own = await admin().post(O, { ...printing, plantId: L(s.org.plantId), speedPerHour: 6000, source: 'estimate', notes: 'Old press' });
    expect(own.body.data).toMatchObject({ plantId: L(s.org.plantId), speedPerHour: 6000, source: 'estimate', notes: 'Old press' });
    expect((await admin().get(O)).body.data).toHaveLength(2);

    const again = await admin().post(O, { ...printing, plantId: L(s.org.plantId), speedPerHour: 6500, makeReadyWaste: 0, runningWastePct: 0, makeReadyMinutes: '', source: 'estimate', notes: 'Old press' });
    expect(again.body.data).toMatchObject({ _id: own.body.data._id, speedPerHour: 6500, makeReadyWaste: 0, runningWastePct: 0, makeReadyMinutes: null, source: 'estimate', notes: 'Old press' });
    expect((await admin().get(O)).body.data).toHaveLength(2);
  });

  test('refusals: no figure, a figure out of range, an unknown operation, a plant not there', async () => {
    const none = await admin().post(O, { operation: 'printing', speedPerHour: '', makeReadyMinutes: '', makeReadyWaste: '', runningWastePct: '' });
    expect([none.status, none.body.message]).toEqual([400, expect.stringContaining('give at least one figure')]);
    expect((await admin().post(O, { ...printing, speedPerHour: 0 })).status).toBe(400);
    expect((await admin().post(O, { ...printing, runningWastePct: 101 })).status).toBe(400);
    expect((await admin().post(O, { ...printing, operation: 'nonsense' })).status).toBe(400);
    expect((await admin().post(O, { ...printing, source: 'guess' })).status).toBe(400);
    for (const plantId of [NO_ROW, NO_UUID, 12345]) expect((await admin().post(O, { ...printing, plantId })).status).toBe(404);
    expect((await admin().get(O)).body.data).toEqual([]);
  });

  test('rights: read only reads; a plant\'s right is that plant\'s, never every plant\'s', async () => {
    const second = await secondPlant();
    const nobody = await userWith('Nostandard', []);
    expect((await as(nobody).get(O)).status).toBe(403);
    expect((await as(nobody).get(`${O}/options`)).status).toBe(403);
    const reader = await userWith('Standardreader', ['operationStandard_read']);
    expect((await as(reader).get(O)).status).toBe(200);
    expect((await as(reader).post(O, printing)).status).toBe(403);

    const local = await userWith('Standardlocal', ['operationStandard_read', 'operationStandard_update'], second.id);
    expect((await as(local).post(O, { ...printing, plantId: L(second.id) })).status).toBe(201);
    expect((await as(local).post(O, printing)).status).toBe(403);
    expect((await as(local).post(O, { ...printing, plantId: L(s.org.plantId) })).status).toBe(403);
    expect((await admin().get(O)).body.data).toHaveLength(1);
  });

  test('a wrong standard is removed: the row stays inactive, the list drops it, and it can be set again', async () => {
    const made = await admin().post('/inventory/operation-standards', { operation: 'folding', speedPerHour: 100, source: 'factory' });
    const id = made.body.data._id;
    const gone = await admin().post(`/inventory/operation-standards/${id}/remove`, { reason: 'Typed wrong' });
    expect([gone.status, gone.body.data.status]).toEqual([200, 0]);
    expect((await admin().get('/inventory/operation-standards')).body.data.filter((r: { operation: string }) => r.operation === 'folding')).toEqual([]);
    expect((await admin().post('/inventory/operation-standards', { operation: 'folding', speedPerHour: 200, source: 'factory' })).status).toBe(201);
    expect((await admin().post(`/inventory/operation-standards/${'0'.repeat(24)}/remove`, {})).status).toBe(404);
  });
});

describe('the Tool master (owner 2026-11-19: die, plate, emboss block … in one list, plates too)', () => {
  const T = '/inventory/tools';
  const tab = (...kinds: string[]) => ({ filter: JSON.stringify({ $and: [{ toolTab: { $in: kinds } }] }), page: 1, limit: 10 });
  const codes = async (query: Record<string, unknown>) => (await admin().get(T, query)).body.data.data.map((t: { code: string }) => t.code);

  test('every kind added in one form; a tab per kind and one for the inactive; searched; a plate has no die type; its code once per kind', async () => {
    expect((await admin().get(`${T}/options`)).body.data.kinds.map((k: { label: string }) => k.label)).toEqual(['Printing Plate', 'Coating Plate', 'Offset Die', 'Emboss Block', 'Foils Block', 'Spot UV Film']);
    const plate = await admin().post(T, { kind: 'printing_plate', code: 'pp-1024', name: 'Kesar box plates', artworkNumber: 'A-12', ups: 4, reference: 'Rack 3' });
    expect([plate.status, plate.body.data]).toEqual([201, expect.objectContaining({ code: 'PP-1024', kind: 'printing_plate', kindLabel: 'Printing Plate', artworkNumber: 'A-12', ups: 4, status: 1 })]);
    await admin().post(T, { kind: 'offset_die', code: 'D-77', name: 'Kesar die', artworkNumber: 'A-12', dieType: 'Rotary' });
    await admin().post(T, { kind: 'coating_plate', code: 'CP-5', name: 'Varnish plate', artworkNumber: 'B-3' });

    expect((await codes({ page: 1, limit: 10 })).sort()).toEqual(['CP-5', 'D-77', 'PP-1024']);
    expect(await codes(tab('printing_plate'))).toEqual(['PP-1024']);
    expect(await codes({ ...tab('offset_die'), search: 'kesar' })).toEqual(['D-77']);
    const listed = (await admin().get(T, tab('printing_plate'))).body.data.data[0];
    expect(listed).toMatchObject({ kindLabel: 'Printing Plate', madeBy: null, toolTab: 'printing_plate' });

    expect((await admin().post(`${T}/${plate.body.data._id}/status`, { status: 0 })).body.data.status).toBe(0);
    expect(await codes(tab('printing_plate'))).toEqual([]);
    expect(await codes(tab('inactive'))).toEqual(['PP-1024']);
    expect((await admin().put(`${T}/${plate.body.data._id}`, { name: 'Kesar plates (old)' })).body.data.name).toBe('Kesar plates (old)');

    const dieType = await admin().post(T, { kind: 'printing_plate', code: 'PP-2', name: 'x', artworkNumber: 'A-1', dieType: 'Flat' });
    expect([dieType.status, dieType.body.message]).toEqual([400, 'Only an offset die has a die type']);
    const twice = await admin().post(T, { kind: 'printing_plate', code: 'PP-1024', name: 'again', artworkNumber: 'A-1' });
    expect([twice.status, twice.body.message]).toEqual([409, 'Printing Plate PP-1024 already exists']);
    const forNothing = await admin().post(T, { kind: 'coating_plate', code: 'CP-9', name: 'loose' });
    expect(forNothing.body.message).toBe('Say what the coating plate is for: its product and / or the design number');
  });
});
