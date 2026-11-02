/**
 * Manufacturing masters (M0b): the operations a machine runs, a job worker's work centre, and the routings per plant
 * and category (a product's own override): their steps in the floor's order, each default work centre one of the
 * plant's that runs the operation, one active routing per plant, category and product, the plant's rights.
 */
import type { INestApplication } from '@nestjs/common';
import bcrypt from 'bcryptjs';
import { Pool } from 'pg';
import { afterAll, beforeAll, beforeEach, describe, expect, inject, test } from 'vitest';
import { AccessService } from '../src/core/authz/access.service';
import { OrgService } from '../src/core/org/org.service';
import { DbService } from '../src/db/db.service';
import { CategoriesService } from '../src/modules/masters/categories.service';
import { ClientsService } from '../src/modules/masters/clients.service';
import { MachinesService } from '../src/modules/masters/machines.service';
import { PaperTypesService } from '../src/modules/masters/paper-types.service';
import { ProductsService } from '../src/modules/masters/products.service';
import { SuppliersService } from '../src/modules/masters/suppliers.service';
import { startApp } from './helpers';

let app: INestApplication;
let http: Awaited<ReturnType<typeof startApp>>['http'];
let owner: Pool;
let t: {
  tenantId: string; ahd: string; vapi: string; box: string; label: string; carton: string; otherCarton: string; worker: string; paperMill: string;
  press: string; vapiPress: string; dieCutter: string; laminator: string; outsideLam: string; tokens: Record<string, string>;
};

const as = (name: string) => ({ Authorization: `Bearer ${t.tokens[name]}` });
const post = (name: string, path: string, body: unknown) => http().post(`/admin${path}`).set(as(name)).send(body as object);
const patch = (name: string, path: string, body: unknown) => http().patch(`/admin${path}`).set(as(name)).send(body as object);
const get = (name: string, path: string) => http().get(`/admin${path}`).set(as(name));
const unregistered = { gstRegistrationType: 'unregistered' };

beforeAll(async () => {
  ({ app, http } = await startApp());
  owner = new Pool({ connectionString: inject('ownerUrl') });
});
afterAll(async () => { await app.close(); await owner.end(); });

beforeEach(async () => {
  await owner.query(`truncate table ${(await owner.query(`select string_agg(quote_ident(tablename), ', ') as t from pg_tables where schemaname = 'public'`)).rows[0].t} restart identity cascade`);
  const [{ id: tenantId }] = (await owner.query(`insert into tenants (code, name) values ('parth', 'Parth Offset') returning id`)).rows;
  const db = app.get(DbService);
  const made = await db.inContext({ tenantId }, async (ctx) => {
    const org = app.get(OrgService);
    const c = await org.createCompany(ctx, { code: 'PARTH', name: 'Parth Offset' });
    const ahd = await org.createPlant(ctx, { companyId: c.id, code: 'AHD', name: 'Ahmedabad' });
    const vapi = await org.createPlant(ctx, { companyId: c.id, code: 'VAPI', name: 'Vapi' });
    const pt = await app.get(PaperTypesService).create(ctx, { name: 'Art Card' });
    const box = await app.get(CategoriesService).create(ctx, { name: 'Box', paperTypeIds: [pt.id] });
    const label = await app.get(CategoriesService).create(ctx, { name: 'Label', paperTypeIds: [pt.id] });
    const office = { kind: 'office', address: '17 B Mahal Industrial Estate', state: 'Maharashtra', city: 'Mumbai', district: 'Mumbai', pincode: '400093' };
    const client = await app.get(ClientsService).create(ctx, { name: 'Sun Pharma Ltd', gstRegistrationType: 'unregistered', addresses: [office] });
    const products = app.get(ProductsService);
    const carton = await products.create(ctx, { name: 'Pantop 40 carton', categoryId: box.id, clientId: client.id, gsm: 300, rate: 12.5 });
    const otherCarton = await products.create(ctx, { name: 'Pantop 20 label', categoryId: label.id, clientId: client.id, gsm: 300, rate: 2 });
    const sup = app.get(SuppliersService);
    const worker = await sup.create(ctx, { name: 'Shree Laminators', ...unregistered, roles: ['job_work'] });
    const paperMill = await sup.create(ctx, { name: 'Shree Paper Mart', ...unregistered });
    const m = app.get(MachinesService);
    const press = await m.create(ctx, { name: 'Heidelberg CD 102', machineType: 'Printing Machine', maxColours: 6 });
    const vapiPress = await m.create(ctx, { name: 'Komori LS 40', machineType: 'Printing Machine', plantId: vapi.id });
    const dieCutter = await m.create(ctx, { name: 'Bobst SP 102', machineType: 'Die Cutting Machine' });
    const laminator = await m.create(ctx, { name: 'Thermal Laminator', machineType: 'Lamination Machine' });
    const outsideLam = await m.create(ctx, { name: 'Shree Laminators (job work)', machineType: 'Lamination', supplierId: worker.id });
    return { ahd: ahd.id, vapi: vapi.id, box: box.id, label: label.id, carton: carton.id, otherCarton: otherCarton.id, worker: worker.id, paperMill: paperMill.id,
      press: press.id, vapiPress: vapiPress.id, dieCutter: dieCutter.id, laminator: laminator.id, outsideLam: outsideLam.id };
  });
  const hash = await bcrypt.hash('pw', 4);
  const role = async (name: string, perms: string[]) => (await owner.query(`insert into roles (tenant_id, name, permissions) values ($1, $2, $3) returning id`, [tenantId, name, perms])).rows[0].id;
  const head = ['routing_read', 'routing_create', 'routing_update', 'machine_read', 'machine_create', 'machine_update'];
  const assignments: [string, string, string | null][] = [
    ['head', await role('Production head', head), null],
    ['vapiHead', await role('Vapi production head', head), made.vapi],
    ['viewer', await role('Viewer', ['routing_read']), null],
  ];
  const tokens: Record<string, string> = {};
  for (const [name, roleId, plantId] of assignments) {
    const [{ id }] = (await owner.query(`insert into users (tenant_id, user_name, name, password_hash) values ($1, $2, $2, $3) returning id`, [tenantId, name, hash])).rows;
    await db.inContext({ tenantId }, (ctx) => app.get(AccessService).assignRole(ctx, { userId: id, roleId, plantId }));
    tokens[name] = (await http().post('/admin/auth/login').send({ userName: name, password: 'pw', company: 'parth' })).body.accessToken;
  }
  t = { tenantId, ...made, tokens };
});

describe('work centres: their operations and job workers', () => {
  test('a new machine runs its type\'s usual operations (to be checked), or the ones given; a job worker\'s work centre is that supplier\'s (role job work)', async () => {
    const press = (await get('head', `/machines/${t.press}`)).body.data;
    expect([press.operationKinds, press.maxColours, press.outside]).toEqual([['printing'], 6, false]);
    expect((await get('head', `/machines/${t.dieCutter}`)).body.data.operationKinds).toEqual(['die_cut', 'die_cut_emboss']);
    const outside = (await get('head', `/machines/${t.outsideLam}`)).body.data;
    expect([outside.outside, outside.supplierId, outside.operationKinds]).toEqual([true, t.worker, ['lamination']]);
    // Given: in the floor's order, each once; the figures with their checks
    const gluer = await post('head', '/machines', {
      name: 'Bobst Folder Gluer', machineType: 'Pesting Machine', operationKinds: ['folding', 'pasting', 'pasting'], crewSize: 3, runningWastePct: '1.5%', labourRatePerHour: '₹250',
      capacityHoursPerDay: '16 hrs', makeReadyWasteSheets: 40,
    });
    expect(gluer.body.data).toMatchObject({ operationKinds: ['pasting', 'folding'], speedUnit: 'pieces', crewSize: 3, runningWastePct: 1.5, labourRatePerHour: 250, capacityHoursPerDay: 16, makeReadyWasteSheets: 40 });
    const refused = async (body: Record<string, unknown>) => (await post('head', '/machines', { name: 'Refused', ...body })).body.message;
    expect(await refused({ operationKinds: ['printing', 'gluing'] })).toBe('An operation is one of: sheeting, printing, coating, lamination, foil, spot_uv, emboss, die_cut, die_cut_emboss, guillotine, stripping, pasting, folding, binding, packing (not gluing)');
    expect(await refused({ maxColours: 14 })).toBe('The most colours in one pass is at most 12');
    expect(await refused({ runningWastePct: 120 })).toBe('The running waste is a share from 0 to 100 %');
    expect(await refused({ capacityHoursPerDay: 25 })).toBe('The capacity is a number of hours a day, more than 0 and at most 24');
    expect(await refused({ supplierId: t.paperMill })).toBe('Shree Paper Mart is not a job worker: give the supplier the job work role first');
    // The plant's machines that run an operation
    expect((await get('head', '/machines?operation=lamination')).body.data.data.map((m: { name: string }) => m.name)).toEqual(['Shree Laminators (job work)', 'Thermal Laminator']);
    // Edited: its operations; taken off the job worker
    expect((await patch('head', `/machines/${t.laminator}`, { operationKinds: ['lamination', 'coating'] })).body.data.operationKinds).toEqual(['coating', 'lamination']);
    expect((await patch('head', `/machines/${t.outsideLam}`, { supplierId: null })).body.data).toMatchObject({ outside: false, supplierId: null });
    // The fixed list, for the forms
    const kinds = (await get('viewer', '/operation-kinds')).body.data;
    expect(kinds.map((k: { code: string }) => k.code)).toEqual(['sheeting', 'printing', 'coating', 'lamination', 'foil', 'spot_uv', 'emboss', 'die_cut', 'die_cut_emboss', 'guillotine', 'stripping', 'pasting', 'folding', 'binding', 'packing']);
    expect(kinds.find((k: { code: string }) => k.code === 'die_cut')).toMatchObject({ stage: 'convert', unitIn: 'Sheets', unitOut: 'Pcs', tools: ['die_drawing'] });
    // The database refuses an unknown operation, an outside machine without its supplier
    const bad = (sql: string) => owner.query(sql, [t.tenantId, t.ahd]).then(() => null, (e: Error) => e.message);
    expect(await bad(`insert into machines (tenant_id, plant_id, code, name, operation_kinds) values ($1, $2, 'X1', 'X1', '{gluing}')`)).toMatch(/machines_operations/);
    expect(await bad(`insert into machines (tenant_id, plant_id, code, name, outside) values ($1, $2, 'X2', 'X2', true)`)).toMatch(/machines_outside/);
  });
});

describe('routings', () => {
  const carton = () => [
    { operation: 'sheeting', required: true }, { operation: 'printing', required: true, workCentreId: t.press }, { operation: 'coating' },
    { operation: 'lamination', workCentreId: t.laminator, mayRunOutside: true }, { operation: 'die_cut', workCentreId: t.dieCutter, mayRunOutside: true },
    { operation: 'stripping' }, { operation: 'pasting' }, { operation: 'packing', required: true },
  ];

  test('a category\'s at a plant (the main one unless said): its steps in the floor\'s order, each default work centre one that runs it there', async () => {
    const made = await post('head', '/routings', { categoryId: t.box, steps: carton(), notes: 'cartons' });
    expect([made.status, made.body.message]).toEqual([201, 'Routing created']);
    expect(made.body.data).toMatchObject({ plantId: t.ahd, plantName: 'Ahmedabad', categoryName: 'Box', productId: null, notes: 'cartons', status: 1 });
    expect(made.body.data.steps.map((s: { seq: number; operation: string; required: boolean; workCentreName: string | null }) => [s.seq, s.operation, s.required, s.workCentreName])).toEqual([
      [1, 'sheeting', true, null], [2, 'printing', true, 'Heidelberg CD 102'], [3, 'coating', false, null], [4, 'lamination', false, 'Thermal Laminator'],
      [5, 'die_cut', false, 'Bobst SP 102'], [6, 'stripping', false, null], [7, 'pasting', false, null], [8, 'packing', true, null],
    ]);
    expect(made.body.data.steps[4]).toMatchObject({ label: 'Die-cut', stage: 'convert', unitIn: 'Sheets', unitOut: 'Pcs', mayRunOutside: true });

    const refused = async (steps: unknown[], extra: Record<string, unknown> = {}) => (await post('head', '/routings', { categoryId: t.label, steps, ...extra })).body.message;
    expect(await refused([])).toBe('A routing has at least one step');
    expect(await refused([{ operation: 'die_cut' }, { operation: 'printing' }])).toBe('Printing can\'t come after Die-cut: sheeting first, then the sheet\'s operations, the one that makes pieces, the pieces\' operations, packing last');
    expect(await refused([{ operation: 'packing' }, { operation: 'pasting' }])).toBe('Pasting can\'t come after Packing: sheeting first, then the sheet\'s operations, the one that makes pieces, the pieces\' operations, packing last');
    expect(await refused([{ operation: 'printing' }, { operation: 'Printing' }])).toBe('Printing is in the routing twice');
    expect(await refused([{ operation: 'guillotine' }, { operation: 'stripping' }])).toBe('Stripping comes after a die-cut: add the die-cut before it');
    expect(await refused([{ operation: 'printing', workCentreId: t.dieCutter }])).toBe('Printing: Bobst SP 102 does not run printing (add it to the machine\'s operations first)');
    expect(await refused([{ operation: 'printing', workCentreId: t.vapiPress }])).toBe('Printing: Komori LS 40 stands in another plant');
    expect(await refused([{ operation: 'lamination', workCentreId: t.outsideLam }])).toBe('Lamination: Shree Laminators (job work) is a job worker\'s: let the step run outside (mayRunOutside) to make it the default');
    expect(await refused([{ operation: 'printing', required: 'yes' }])).toBe('Step 1: required is true or false');
    // The job worker's as the default where it may run outside
    expect((await post('head', '/routings', { categoryId: t.label, steps: [{ operation: 'printing' }, { operation: 'lamination', workCentreId: t.outsideLam, mayRunOutside: true }] })).status).toBe(201);
    // One active routing per plant and category: the second is refused; Vapi has its own
    expect((await post('head', '/routings', { categoryId: t.box, steps: [{ operation: 'printing' }] })).body.message).toBe('That category already has an active routing at this plant: edit that one');
    const vapi = await post('head', '/routings', { categoryId: t.box, plantId: t.vapi, steps: [{ operation: 'printing', workCentreId: t.vapiPress }, { operation: 'packing' }] });
    expect([vapi.status, vapi.body.data.plantName]).toEqual([201, 'Vapi']);
    expect((await get('viewer', `/routings?plantId=${t.vapi}`)).body.data.data.map((r: { categoryName: string; steps: string[] }) => [r.categoryName, r.steps])).toEqual([['Box', ['printing', 'packing']]]);
  });

  test('a product\'s own routing under its category; a job takes its product\'s, else its category\'s; edits keep their change document; inactive frees the place', async () => {
    const box = (await post('head', '/routings', { categoryId: t.box, steps: carton() })).body.data;
    // The product's own: its category taken from it, another category refused
    expect((await post('head', '/routings', { productId: t.carton, categoryId: t.label, steps: [{ operation: 'printing' }] })).body.message).toBe('Pantop 40 carton is not of that category: a product\'s routing is under its own category');
    const own = (await post('head', '/routings', { productId: t.carton, steps: [{ operation: 'printing', workCentreId: t.press }, { operation: 'die_cut_emboss', workCentreId: t.dieCutter }, { operation: 'packing' }] })).body.data;
    expect([own.categoryId, own.productName]).toEqual([t.box, 'Pantop 40 carton']);
    const forJob = async (productId?: string) => (await get('viewer', `/routings/for-job?plantId=${t.ahd}&categoryId=${t.box}${productId ? `&productId=${productId}` : ''}`)).body.data;
    expect((await forJob(t.carton)).id).toBe(own.id);
    expect((await forJob()).id).toBe(box.id);
    expect(await (async () => (await get('viewer', `/routings/for-job?plantId=${t.vapi}&categoryId=${t.box}`)).body.data)()).toBeNull();

    // Edited: the steps replaced, the change document says from and to; the plant or category never change
    const edited = await patch('head', `/routings/${own.id}`, { steps: [{ operation: 'printing', workCentreId: t.press }, { operation: 'die_cut', workCentreId: t.dieCutter }, { operation: 'stripping' }, { operation: 'packing' }], reason: 'no emboss now' });
    expect(edited.body.data.steps.map((s: { operation: string }) => s.operation)).toEqual(['printing', 'die_cut', 'stripping', 'packing']);
    const [change] = (await owner.query(`select changes, reason from change_log where doc_id = $1 and action = 'update'`, [own.id])).rows;
    expect([change.reason, change.changes[0].field, change.changes[0].from.map((s: { operation: string }) => s.operation), change.changes[0].to.map((s: { operation: string }) => s.operation)])
      .toEqual(['no emboss now', 'steps', ['printing', 'die_cut_emboss', 'packing'], ['printing', 'die_cut', 'stripping', 'packing']]);
    expect((await patch('head', `/routings/${own.id}`, { plantId: t.vapi })).body.message).toBe('A routing\'s plant, category and product stay: make a new routing for another');
    // Inactive: the job takes its category's again; a new one may be made, and the old one can't be active beside it
    expect((await post('head', `/routings/${own.id}/status`, { status: 0, reason: 'product dropped' })).body.data.status).toBe(0);
    expect((await forJob(t.carton)).id).toBe(box.id);
    const again = (await post('head', '/routings', { productId: t.carton, steps: [{ operation: 'printing' }, { operation: 'packing' }] })).body.data;
    expect((await post('head', `/routings/${own.id}/status`, { status: 1 })).body.message).toBe('That product already has an active routing at this plant: edit that one');
    expect((await forJob(t.carton)).id).toBe(again.id);
  });

  test('the plant\'s rights: Vapi\'s production head makes and edits Vapi\'s routings only; reading needs routing_read', async () => {
    const ahd = (await post('head', '/routings', { categoryId: t.box, steps: [{ operation: 'printing' }] })).body.data;
    const refused = await post('vapiHead', '/routings', { categoryId: t.label, plantId: t.ahd, steps: [{ operation: 'printing' }] });
    expect([refused.status, refused.body.message]).toEqual([403, 'You do not have the right to make routings here for this company / plant (routing_create)']);
    expect((await post('vapiHead', '/routings', { categoryId: t.label, plantId: t.vapi, steps: [{ operation: 'printing', workCentreId: t.vapiPress }] })).status).toBe(201);
    expect((await patch('vapiHead', `/routings/${ahd.id}`, { notes: 'x' })).status).toBe(403);
    expect((await post('viewer', '/routings', { categoryId: t.label, steps: [{ operation: 'printing' }] })).status).toBe(403);
    expect((await get('viewer', `/routings/${ahd.id}`)).status).toBe(200);
    // The database: an unknown operation, a second active routing of a key
    const bad = (sql: string, p: unknown[]) => owner.query(sql, p).then(() => null, (e: Error) => e.message);
    expect(await bad(`insert into routing_steps (tenant_id, routing_id, seq, operation) values ($1, $2, 9, 'gluing')`, [t.tenantId, ahd.id])).toMatch(/routing_steps_operation_known/);
    expect(await bad(`insert into routings (tenant_id, plant_id, category_id) values ($1, $2, $3)`, [t.tenantId, t.ahd, t.box])).toMatch(/routings_one_active/);
  });
});
