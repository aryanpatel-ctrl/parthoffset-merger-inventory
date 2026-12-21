/**
 * Production masters like ERPNext (report 2026-12-01 item 10 and the Employee row; migrations 0214, 0215):
 *   The Operation master: every company has the 16 built-in operations as rows (a new one as it is made); every column
 *   that keeps an operation's code links it (an unknown code is refused by the database, the code lists by a trigger);
 *   the five the flow needs stay active (the service and the database); a built-in one's name and list place are its
 *   row's, which the rules read.
 *   Machine Types: a code and a name once; a machine links its type (a typed name the master lacks is added as the
 *   setting allows; an inactive one is not taken by a new machine, one a machine has stays); a new machine starts with
 *   its type's hours; the database refuses a type that is not a row.
 *   Plate types and die types: Master › Reasons kinds, linked by id; the database refuses a reason of another kind.
 *   Employee roles: linked by id to Master › Reasons › Employee role; an inactive role is not given, a kept one stays.
 */
import type { INestApplication } from '@nestjs/common';
import bcrypt from 'bcryptjs';
import { Pool } from 'pg';
import { afterAll, beforeAll, beforeEach, describe, expect, inject, test } from 'vitest';
import { AccessService } from '../src/core/authz/access.service';
import type { Principal } from '../src/core/authz/authz';
import { OrgService } from '../src/core/org/org.service';
import { SettingsService } from '../src/core/settings/settings.service';
import { Ctx, DbService } from '../src/db/db.service';
import { machineTypeRightsOf } from '../src/data-move/rights';
import { FloorPeopleService } from '../src/modules/masters/floor-people.service';
import { MachineTypesService } from '../src/modules/masters/machine-types.service';
import { MachinesService } from '../src/modules/masters/machines.service';
import { OperationTypesService } from '../src/modules/masters/operation-types.service';
import { ReasonsService } from '../src/modules/masters/reasons.service';
import { ToolsService } from '../src/modules/masters/tools.service';
import { OPERATION_KIND_LIST } from '../src/modules/masters/domain/operations';
import { startApp } from './helpers';

let app: INestApplication;
let http: Awaited<ReturnType<typeof startApp>>['http'];
let owner: Pool;
let t: { tenantId: string; plantId: string; userId: string };

const inT = <T>(work: (ctx: Ctx) => Promise<T>) => app.get(DbService).inContext({ tenantId: t.tenantId, userId: t.userId }, work);
const refusal = async (p: Promise<unknown>) => { try { await p; return null; } catch (e) { return (e as Error).message; } };
/** A statement as the database's owner, acting as the company: null, or the database's refusal */
const said = async (q: string, params: unknown[] = []) => {
  const c = await owner.connect();
  try {
    await c.query('begin');
    await c.query(`select set_config('app.tenant_id', $1, true)`, [t.tenantId]);
    await c.query(q, params);
    await c.query('rollback');
    return null;
  } catch (e) { await c.query('rollback'); return (e as Error).message; } finally { c.release(); }
};
const userWith = async (name: string, permissions: string[]) => {
  const [{ id: roleId }] = (await owner.query(`insert into roles (tenant_id, name, permissions) values ($1, $2, $3) returning id`, [t.tenantId, `${name} role`, permissions])).rows;
  const [{ id }] = (await owner.query(`insert into users (tenant_id, user_name, name, password_hash) values ($1, $2, $2, $3) returning id`, [t.tenantId, name, await bcrypt.hash('pw', 4)])).rows;
  await app.get(DbService).inContext({ tenantId: t.tenantId }, (ctx) => app.get(AccessService).assignRole(ctx, { userId: id, roleId, plantId: t.plantId }));
  return (await http().post('/admin/auth/login').send({ userName: name, password: 'pw' })).body.accessToken as string;
};
const api = (token: string) => ({
  get: (path: string) => http().get(`/compat/admin${path}`).set('Authorization', `Bearer ${token}`),
  post: (path: string, body: object = {}) => http().post(`/compat/admin${path}`).set('Authorization', `Bearer ${token}`).send(body),
  put: (path: string, body: object = {}) => http().put(`/compat/admin${path}`).set('Authorization', `Bearer ${token}`).send(body),
});

beforeAll(async () => {
  ({ app, http } = await startApp({ DEFAULT_TENANT_CODE: 'parth' }));
  owner = new Pool({ connectionString: inject('ownerUrl') });
});
afterAll(async () => { await app.close(); await owner.end(); });

beforeEach(async () => {
  await owner.query(`truncate table ${(await owner.query(`select string_agg(quote_ident(tablename), ', ') as t from pg_tables where schemaname = 'public'`)).rows[0].t} restart identity cascade`);
  const [{ id: tenantId }] = (await owner.query(`insert into tenants (code, name) values ('parth', 'Parth Offset') returning id`)).rows;
  const plantId = await app.get(DbService).inContext({ tenantId }, async (ctx) => {
    const org = app.get(OrgService);
    const c = await org.createCompany(ctx, { code: 'PARTH', name: 'Parth Offset' });
    return (await org.createPlant(ctx, { companyId: c.id, code: 'AHD', name: 'Ahmedabad' })).id;
  });
  const [{ id: userId }] = (await owner.query(`insert into users (tenant_id, user_name, name, password_hash) values ($1, 'setup', 'Setup', 'x') returning id`, [tenantId])).rows;
  t = { tenantId, plantId, userId };
});

describe('the Operation master (0214)', () => {
  test('a new company has every built-in operation as a row, in the platform\'s words, active (Gang separation off: no gang jobs since 2026-12-02)', async () => {
    const rows = (await owner.query(`select code, label, stage, status, is_builtin from operation_types where tenant_id = $1 order by created_at, code`, [t.tenantId])).rows;
    expect(rows.map((r) => r.code).sort()).toEqual([...OPERATION_KIND_LIST].sort());
    expect(rows.every((r) => r.is_builtin && r.status === (r.code === 'gang_separation' ? 0 : 1))).toBe(true);
    expect(rows.find((r) => r.code === 'die_cut')).toMatchObject({ label: 'Die-cut', stage: 'convert' });
    // The Process Master's list has an id for each, built-in ones too
    const list = await inT((ctx) => app.get(OperationTypesService).list(ctx));
    expect(list.filter((x) => x.builtIn).every((x) => typeof x.id === 'string')).toBe(true);
  });

  test('every column keeping an operation\'s code links the master: an unknown code is refused, a known one taken', async () => {
    const fk = /violates foreign key constraint "(\w+)"/;
    expect(await said(`insert into operation_standards (tenant_id, operation, speed_per_hour) values ($1, 'braille', 100)`, [t.tenantId])).toMatch(fk);
    expect((await said(`insert into operation_standards (tenant_id, operation, speed_per_hour) values ($1, 'braille', 100)`, [t.tenantId]))?.match(fk)?.[1]).toBe('operation_standards_operation_fk');
    expect(await said(`insert into operation_standards (tenant_id, operation, speed_per_hour) values ($1, 'printing', 100)`, [t.tenantId])).toBeNull();
    expect(await said(`insert into operation_requirements (tenant_id, code) values ($1, 'braille')`, [t.tenantId])).toMatch(/operation_requirements_operation_fk/);
    // The keys every table has (routing steps, Operation Cards, plan steps, QC lists, demand and Job Card material lines)
    const fks = (await owner.query(`select conname from pg_constraint where contype = 'f' and confrelid = 'operation_types'::regclass order by 1`)).rows.map((r) => r.conname);
    expect(fks).toEqual(['job_card_materials_operation_fk', 'job_card_plan_steps_operation_fk', 'job_material_demand_lines_operation_fk', 'operation_card_rows_sub_operation_fk',
      'operation_card_sub_operations_sub_operation_fk', 'operation_cards_for_operation_fk', 'operation_cards_operation_fk', 'operation_requirements_operation_fk',
      'operation_standards_operation_fk', 'operation_sub_operations_parent_fk', 'operation_sub_operations_sub_operation_fk', 'qc_check_lists_operation_fk', 'routing_steps_operation_fk']);
    // A code list: a machine's operations
    const press = await inT((ctx) => app.get(MachinesService).create(ctx, { name: 'Heidelberg', machineType: 'Printing', operationKinds: ['printing'], maxColours: 4 }));
    expect(await said(`update machines set operation_kinds = array['printing', 'braille'] where id = $1`, [press.id])).toBe('machines.operation_kinds: braille is not an operation of this company (Master › Process Master)');
    // The factory's own, once made, is an operation like a built-in one
    await inT((ctx) => app.get(OperationTypesService).create(ctx, { label: 'Braille', stage: 'piece' }));
    expect(await said(`update machines set operation_kinds = array['printing', 'braille'] where id = $1`, [press.id])).toBeNull();
  });

  test('a built-in one renamed and taken off the list on its row; the rules read the row; the five the flow needs stay on (service and database)', async () => {
    const ops = app.get(OperationTypesService);
    await inT((ctx) => ops.setBuiltIn(ctx, 'sheeting', { label: 'Cutting' }));
    await inT((ctx) => ops.setBuiltIn(ctx, 'folding', { active: false }));
    const row = (code: string) => owner.query(`select label, status from operation_types where tenant_id = $1 and code = $2`, [t.tenantId, code]).then((r) => r.rows[0]);
    expect([await row('sheeting'), await row('folding')]).toEqual([{ label: 'Cutting', status: 1 }, { label: 'Folding', status: 0 }]);
    const kinds = await inT((ctx) => ops.catalogue(ctx));
    expect([kinds.label('sheeting'), kinds.def('folding').active, kinds.def('printing').active]).toEqual(['Cutting', false, true]);
    // Back to its platform name (blank), on the list again by its id (the Process Master's status button)
    await inT((ctx) => ops.setBuiltIn(ctx, 'sheeting', { label: '' }));
    const foldingId = (await owner.query(`select id from operation_types where tenant_id = $1 and code = 'folding'`, [t.tenantId])).rows[0].id;
    await inT((ctx) => ops.setStatus(ctx, foldingId, 1));
    expect([await row('sheeting'), await row('folding')]).toEqual([{ label: 'Sheeting', status: 1 }, { label: 'Folding', status: 1 }]);
    expect(await refusal(inT((ctx) => ops.setBuiltIn(ctx, 'printing', { active: false })))).toBe('Printing stays on the list: every job is printed');
    expect(await said(`update operation_types set status = 0 where tenant_id = $1 and code = 'printing'`, [t.tenantId])).toMatch(/operation_types_always_on/);
    // A custom one can't take a built-in code, nor a built-in row a custom code
    expect(await said(`insert into operation_types (tenant_id, code, label, stage) values ($1, 'printing', 'Printing 2', 'sheet')`, [t.tenantId])).toMatch(/operation_types_code_form|operation_types_code/);
    expect(await said(`insert into operation_types (tenant_id, code, label, stage, is_builtin) values ($1, 'braille', 'Braille', 'piece', true)`, [t.tenantId])).toMatch(/operation_types_code_form/);
    // A built-in one's stage and per side are the platform's
    const printingId = (await owner.query(`select id from operation_types where tenant_id = $1 and code = 'printing'`, [t.tenantId])).rows[0].id;
    expect(await refusal(inT((ctx) => ops.update(ctx, printingId, { perSide: false })))).toBe('Printing is built in: where it runs and how are the platform\'s; change its name or what it needs');
    // ERPNext Operation's description: a built-in one's too
    expect((await inT((ctx) => ops.update(ctx, printingId, { description: 'Offset, up to 6 colours a pass' }))).description).toBe('Offset, up to 6 colours a pass');
  });
});

describe('Master › Workstation Types (0215)', () => {
  test('a machine links its type: typed names find or add a row; inactive is not taken for a new machine, kept by one that has it; its hours start a new machine', async () => {
    const types = app.get(MachineTypesService);
    const machines = app.get(MachinesService);
    const printing = await inT((ctx) => types.create(ctx, { name: 'Printing machine', workingHoursPerDay: 16 }));
    expect(printing).toMatchObject({ code: 'PRINTING_MACHINE', name: 'Printing machine', workingHoursPerDay: 16, status: 1 });
    expect(await refusal(inT((ctx) => types.create(ctx, { name: 'PRINTING  machine' })))).toBe('Workstation Type Printing machine (PRINTING_MACHINE) already exists');
    const press = await inT((ctx) => machines.create(ctx, { name: 'Heidelberg', machineType: 'printing machine' }));
    expect(press).toMatchObject({ machineTypeId: printing.id, machineType: 'Printing machine', capacityHoursPerDay: 16 });
    // Its own hours win
    expect((await inT((ctx) => machines.create(ctx, { name: 'Komori', machineTypeId: printing.id, capacityHoursPerDay: 10 }))).capacityHoursPerDay).toBe(10);
    // A typed type the master lacks is added (setting on by default); off: refused
    const cutter = await inT((ctx) => machines.create(ctx, { name: 'Polar', machineType: 'Cutting' }));
    expect(cutter.machineType).toBe('Cutting');
    await inT((ctx) => app.get(SettingsService).set(ctx, 'masters.add_typed_values', false));
    expect(await refusal(inT((ctx) => machines.create(ctx, { name: 'Bobst', machineType: 'Die cutting' })))).toBe('Workstation Type Die cutting is not in Master › Workstation Types: add it there first');
    // Inactive: no new machine takes it; the one that has it keeps it through an edit
    await inT((ctx) => types.setStatus(ctx, printing.id, 0));
    expect(await refusal(inT((ctx) => machines.create(ctx, { name: 'Roland', machineTypeId: printing.id })))).toBe('Workstation Type Printing machine is inactive in Master › Workstation Types: choose an active one');
    expect((await inT((ctx) => machines.update(ctx, press.id, { machineType: 'Printing machine', name: 'Heidelberg CD' }))).machineType).toBe('Printing machine');
    // A rename shows on the machine; the database refuses a type that is not a row
    await inT((ctx) => types.update(ctx, printing.id, { name: 'Offset press' }));
    expect((await inT((ctx) => machines.get(ctx, press.id))).machineType).toBe('Offset press');
    expect(await said(`update machines set machine_type_id = gen_random_uuid() where id = $1`, [press.id])).toMatch(/machines_machine_type_fk/);
    // The list filters by the type's name
    expect((await inT((ctx) => machines.list(ctx, { machineType: 'offset press' }))).data.map((m) => m.name)).toEqual(['Heidelberg CD', 'Komori']);
  });

  test('the Machine Types page: its own rights; the Machine form\'s box offers the active ones to who edits machines', async () => {
    const boss = await userWith('boss', ['machine_read', 'machine_update', 'machineType_read', 'machineType_create', 'machineType_update']);
    const planner = await userWith('planner', ['machine_read', 'machine_update']);
    const made = await api(boss).post('/inventory/machine-types', { name: 'Die cutting machine', workingHoursPerDay: '12', description: 'Bobst and the old platen' });
    expect([made.status, made.body.data]).toMatchObject([201, { code: 'DIE_CUTTING_MACHINE', workingHoursPerDay: 12 }]);
    expect((await api(planner).post('/inventory/machine-types', { name: 'Folder gluer' })).status).toBe(403);
    expect((await api(planner).get('/inventory/machine-types')).status).toBe(403);
    expect((await api(planner).get('/inventory/machine-types/options')).body.data.map((r: { name: string }) => r.name)).toEqual(['Die cutting machine']);
    const id = made.body.data._id ?? made.body.data.id;
    expect((await api(boss).post(`/inventory/machine-types/${id}/status`, { status: 0, reason: 'Sold' })).body.data.status).toBe(0);
    expect((await api(planner).get('/inventory/machine-types/options')).body.data).toEqual([]);
    expect((await api(boss).get(`/inventory/machine-types/${id}`)).body.data.history.map((h: { action: string }) => h.action)).toEqual(['create', 'update']);
    // The data move gives the rights as the machine master's (as the migration did)
    expect(machineTypeRightsOf(['machine_read', 'machine_update', 'item_read'])).toEqual(['machineType_read', 'machineType_update']);
  });
});

describe('plate types, die types and employee roles from Master › Reasons (0215)', () => {
  test('a machine\'s plate type and a die\'s type: typed words find or add their row; the database refuses a reason of another kind', async () => {
    const press = await inT((ctx) => app.get(MachinesService).create(ctx, { name: 'Heidelberg', plateType: 'ctp' }));
    // The starting list's CTP (its code, any case)
    expect(press.plateType).toBe('CTP');
    const thermal = await inT((ctx) => app.get(MachinesService).update(ctx, press.id, { plateType: 'Thermal CTcP' }));
    expect(thermal.plateType).toBe('Thermal CTcP');
    const [{ id: downtime }] = (await owner.query(`insert into reasons (tenant_id, kind, code, label) values ($1, 'downtime', 'POWER', 'Power cut') returning id`, [t.tenantId])).rows;
    expect(await said(`update machines set plate_type_id = $1 where id = $2`, [downtime, press.id])).toBe(`machines.plate_type_id: ${downtime} is not a plate_type of Master › Reasons`);
    // A die type for an offset die only
    const tools = app.get(ToolsService);
    const die = await inT((ctx) => tools.create(ctx, { kind: 'offset_die', code: 'D1', name: 'Carton die', artworkNumber: 'A-1', dieType: 'rotary' }));
    expect(die).toMatchObject({ dieType: 'Rotary' });
    expect(await refusal(inT((ctx) => tools.create(ctx, { kind: 'emboss_block', code: 'E1', name: 'Logo block', artworkNumber: 'A-1', dieType: 'Flat' })))).toBe('Only an offset die has a die type');
    expect(await said(`update tools set die_type_id = $1 where id = $2`, [downtime, die.id])).toBe(`tools.die_type_id: ${downtime} is not a die_type of Master › Reasons`);
  });

  test('an employee\'s role is a link: operator by default; an inactive role is not given, a kept one stays; the database refuses another kind', async () => {
    const people = app.get(FloorPeopleService);
    const actor: Principal = { userId: t.userId, tenantId: t.tenantId, userName: 'setup', name: 'Setup', roles: [], permissions: [], superAdmin: true, grants: ['floorPerson_create', 'floorPerson_update'].map((permission) => ({ permission, companyId: null, plantId: null })) };
    const p = await inT((ctx) => people.create(ctx, actor, { name: 'Mahesh', plantId: t.plantId }));
    expect(p).toMatchObject({ role: 'operator', roleLabel: 'Operator' });
    const helper = await inT((ctx) => people.update(ctx, actor, p.id, { role: 'Helper' }));
    expect(helper).toMatchObject({ role: 'helper', roleLabel: 'Helper' });
    const helperId = helper.roleId;
    await inT((ctx) => app.get(ReasonsService).setStatus(ctx, helperId, 0));
    expect(await refusal(inT((ctx) => people.create(ctx, actor, { name: 'Kiran', plantId: t.plantId, role: 'helper' })))).toBe('A role is one of: Operator, Assistant operator, Supervisor');
    expect((await inT((ctx) => people.update(ctx, actor, p.id, { role: 'helper', name: 'Mahesh P' }))).role).toBe('helper');
    const [{ id: downtime }] = (await owner.query(`insert into reasons (tenant_id, kind, code, label) values ($1, 'downtime', 'POWER', 'Power cut') returning id`, [t.tenantId])).rows;
    expect(await said(`update floor_people set role_id = $1 where id = $2`, [downtime, p.id])).toBe(`floor_people.role_id: ${downtime} is not a floor_role of Master › Reasons`);
    expect(await said(`update floor_people set role_id = null where id = $1`, [p.id])).toMatch(/null value in column "role_id"/);
  });
});
