/**
 * Manufacturing masters. M0b: the operations a machine runs, a job worker's work centre, and the routings per plant
 * and category (a product's own override): their steps in the floor's order, each default work centre one of the
 * plant's that runs the operation, one active routing per plant, category and product, the plant's rights. M0c: the
 * shop floor's reasons, a plant's shifts (night shifts past midnight) and its people (no login, the work centres
 * they may run). M0d: the manufacturing places (work in process, finished goods, a job worker's) and the stock ledger
 * refusing every plain movement there. M0e: one finished goods item per product, made by the platform, never bought.
 * M0f: material rules (decision 18), an operation's or one option's material and its quantity. M0g: the manufacturing
 * movements (their places and special stock, posted and undone only by their documents) and settings. Standard
 * values per operation, a plant's standard routing and the manufacturing baseline (the starting values).
 */
import type { INestApplication } from '@nestjs/common';
import bcrypt from 'bcryptjs';
import { Pool } from 'pg';
import { afterAll, beforeAll, beforeEach, describe, expect, inject, test } from 'vitest';
import { AccessService } from '../src/core/authz/access.service';
import { OrgService } from '../src/core/org/org.service';
import { DbService } from '../src/db/db.service';
import { ItemsService } from '../src/modules/masters/items.service';
import { ProcessOptionsService } from '../src/modules/masters/process-options.service';
import { StockLedgerService } from '../src/modules/stock/stock-ledger.service';
import { MrService } from '../src/modules/stock/mr.service';
import { ReorderService } from '../src/modules/stock/reorder.service';
import { DirectPoService } from '../src/modules/purchasing/direct-po.service';
import { SettingsService } from '../src/core/settings/settings.service';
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
  const head = ['routing_read', 'routing_create', 'routing_update', 'machine_read', 'machine_create', 'machine_update', 'reason_read', 'reason_create', 'reason_update',
    'shift_read', 'shift_create', 'shift_update', 'floorPerson_read', 'floorPerson_create', 'floorPerson_update', 'item_read', 'product_update', 'supplier_create',
    'materialRule_read', 'materialRule_create', 'materialRule_update', 'operationStandard_read', 'operationStandard_update'];
  const assignments: [string, string, string | null][] = [
    ['head', await role('Production head', head), null],
    ['vapiHead', await role('Vapi production head', head), made.vapi],
    ['viewer', await role('Viewer', ['routing_read', 'reason_read', 'shift_read', 'floorPerson_read', 'operationStandard_read']), null],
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
  test('a machine keeps its serial number and calibration dates; the next can\'t be before the last', async () => {
    const inT = <T>(work: (ctx: Parameters<Parameters<DbService['inContext']>[1]>[0]) => Promise<T>) => app.get(DbService).inContext({ tenantId: t.tenantId }, work);
    const m = () => app.get(MachinesService);
    const made = await inT((ctx) => m().create(ctx, { name: 'Serial press', machineType: 'Printing Machine', serialNumber: ' SN-100 ', lastCalibratedOn: '2026-01-01', calibrationDueOn: '2027-01-01' }));
    expect(made).toMatchObject({ serialNumber: 'SN-100', lastCalibratedOn: '2026-01-01', calibrationDueOn: '2027-01-01' });
    await expect(inT((ctx) => m().update(ctx, made.id, { calibrationDueOn: '2025-01-01' }))).rejects.toThrow(/can't be before/);
    await expect(inT((ctx) => m().update(ctx, made.id, { lastCalibratedOn: 'soon' }))).rejects.toThrow(/must be a date/);
  });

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
    expect(await refused({ operationKinds: ['printing', 'gluing'] })).toBe('An operation is one of: sheeting, printing, coating, gang_separation, lamination, foil, spot_uv, emboss, die_cut, die_cut_emboss, guillotine, stripping, pasting, folding, binding, packing (not gluing)');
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
    expect(kinds.map((k: { code: string }) => k.code)).toEqual(['sheeting', 'printing', 'coating', 'gang_separation', 'lamination', 'foil', 'spot_uv', 'emboss', 'die_cut', 'die_cut_emboss', 'guillotine', 'stripping', 'pasting', 'folding', 'binding', 'packing']);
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
    // A sheet's or the pieces' operation may come again (a second pass, a second coat); the cut into pieces only once
    expect(await refused([{ operation: 'die_cut' }, { operation: 'die_cut' }])).toBe('Die-cut runs once on a job: it is in the routing twice');
    expect(await refused([{ operation: 'sheeting' }, { operation: 'Sheeting' }])).toBe('Sheeting runs once on a job: it is in the routing twice');
    expect(await refused([{ operation: 'guillotine' }, { operation: 'stripping' }])).toBe('Stripping comes after a die-cut: add the die-cut before it');
    expect(await refused([{ operation: 'printing', workCentreId: t.dieCutter }])).toBe('Printing: Bobst SP 102 does not run printing (add it to the machine\'s operations first)');
    expect(await refused([{ operation: 'printing', workCentreId: t.vapiPress }])).toBe('Printing: Komori LS 40 stands in another plant');
    expect(await refused([{ operation: 'lamination', workCentreId: t.outsideLam }])).toBe('Lamination: Shree Laminators (job work) is a job worker\'s: let the step run outside (mayRunOutside) to make it the default');
    expect(await refused([{ operation: 'printing', required: 'yes' }])).toBe('Step 1: required is true or false');
    const twice = await post('head', '/routings', { categoryId: t.label, steps: [{ operation: 'printing' }, { operation: 'coating' }, { operation: 'coating', required: true }, { operation: 'pasting' }, { operation: 'pasting' }] });
    expect(twice.body.data.steps.map((s: { seq: number; operation: string }) => [s.seq, s.operation])).toEqual([[1, 'printing'], [2, 'coating'], [3, 'coating'], [4, 'pasting'], [5, 'pasting']]);
    await post('head', `/routings/${twice.body.data.id}/status`, { status: 0 });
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

describe('the shop floor: reasons, shifts and people (M0c)', () => {
  test('reasons: a code once per kind, the words and whether a note is needed; kind and code stay; inactive not listed', async () => {
    const tear = await post('head', '/reasons', { kind: 'waste', code: 'paper tear', label: 'Paper tear', needsNote: false });
    expect([tear.status, tear.body.data]).toEqual([201, expect.objectContaining({ kind: 'waste', kindLabel: 'Waste', code: 'PAPER_TEAR', label: 'Paper tear', needsNote: false, status: 1 })]);
    await post('head', '/reasons', { kind: 'Downtime', code: 'POWER', label: 'Power cut' });
    await post('head', '/reasons', { kind: 'waste', code: 'OTHER', label: 'Other', needsNote: true });
    // The same code in another kind is another reason; twice in one kind refused
    expect((await post('head', '/reasons', { kind: 'qc_reject', code: 'OTHER', label: 'Other' })).status).toBe(201);
    expect((await post('head', '/reasons', { kind: 'waste', code: 'other', label: 'Again' })).body.message).toBe('Waste reason OTHER already exists');
    expect((await post('head', '/reasons', { kind: 'breakdown', code: 'X', label: 'X' })).body.message).toBe('A reason is for one of: waste, downtime, qc_reject, close_short, reprint, grn_reject (not breakdown)');
    expect((await post('head', '/reasons', { kind: 'waste', code: 'tear!', label: 'X' })).body.message).toBe('A reason\'s code: capital letters, digits, - or _, up to 20 characters');
    expect((await get('viewer', '/reasons?kind=waste')).body.data.map((r: { code: string; needsNote: boolean }) => [r.code, r.needsNote])).toEqual([['OTHER', true], ['PAPER_TEAR', false]]);
    expect((await patch('head', `/reasons/${tear.body.data.id}`, { label: 'Paper torn at the feeder', needsNote: true })).body.data).toMatchObject({ label: 'Paper torn at the feeder', needsNote: true });
    expect((await patch('head', `/reasons/${tear.body.data.id}`, { code: 'TEAR' })).body.message).toBe('A reason\'s kind and code stay: make a new reason, and make this one inactive');
    await post('head', `/reasons/${tear.body.data.id}/status`, { status: 0, reason: 'merged into OTHER' });
    expect((await get('viewer', '/reasons?kind=waste')).body.data.map((r: { code: string }) => r.code)).toEqual(['OTHER']);
    expect((await post('viewer', '/reasons', { kind: 'waste', code: 'X', label: 'X' })).status).toBe(403);
    // The database refuses an unknown kind, a shift ending when it starts
    const bad = (sql: string, p: unknown[]) => owner.query(sql, p).then(() => null, (e: Error) => e.message);
    expect(await bad(`insert into reasons (tenant_id, kind, code, label) values ($1, 'breakdown', 'X', 'X')`, [t.tenantId])).toMatch(/reasons_kind/);
    expect(await bad(`insert into shifts (tenant_id, plant_id, name, starts_at, ends_at) values ($1, $2, 'Z', '06:00', '06:00')`, [t.tenantId, t.ahd])).toMatch(/shifts_times/);
  });

  test('shifts: a plant\'s, the main one unless said; a night shift runs past midnight; one active of a name per plant; the plant\'s rights', async () => {
    const a = (await post('head', '/shifts', { name: 'A', startsAt: '6:00', endsAt: '14:00' })).body.data;
    expect(a).toMatchObject({ plantId: t.ahd, name: 'A', startsAt: '06:00', endsAt: '14:00', crossesMidnight: false, hours: 8 });
    const night = (await post('head', '/shifts', { name: 'C (night)', startsAt: '22:00', endsAt: '06:00' })).body.data;
    expect([night.crossesMidnight, night.hours]).toEqual([true, 8]);
    await post('head', '/shifts', { name: 'General', startsAt: '09:30', endsAt: '18:00' });
    expect((await get('viewer', `/shifts?plantId=${t.ahd}`)).body.data.map((s: { name: string; hours: number }) => [s.name, s.hours])).toEqual([['A', 8], ['General', 8.5], ['C (night)', 8]]);
    expect((await post('head', '/shifts', { name: 'a', startsAt: '07:00', endsAt: '15:00' })).body.message).toBe('The plant already has a shift called a');
    expect((await post('head', '/shifts', { name: 'B', startsAt: '14:00', endsAt: '14:00' })).body.message).toBe('A shift ends at another time than it starts');
    expect((await post('head', '/shifts', { name: 'B', startsAt: '25:00', endsAt: '14:00' })).body.message).toBe('The start is a time of day, HH:MM (00:00 to 23:59)');
    // Vapi may have its own A; Vapi's head can't set up Ahmedabad's shifts
    expect((await post('vapiHead', '/shifts', { name: 'A', plantId: t.vapi, startsAt: '08:00', endsAt: '16:00' })).status).toBe(201);
    const refused = await post('vapiHead', '/shifts', { name: 'B', plantId: t.ahd, startsAt: '14:00', endsAt: '22:00' });
    expect([refused.status, refused.body.message]).toEqual([403, 'You do not have the right to set up shifts here for this company / plant (shift_create)']);
    expect((await patch('head', `/shifts/${a.id}`, { endsAt: '14:30', reason: 'longer change-over' })).body.data).toMatchObject({ endsAt: '14:30', hours: 8.5 });
    expect((await patch('head', `/shifts/${a.id}`, { plantId: t.vapi })).body.message).toBe('A shift\'s plant stays: make the shift in the other plant');
  });

  test('shop-floor people: no login, a code by pattern or by hand, the work centres of their plant they may run, a user only when they also sign in', async () => {
    const [{ id: printing }] = (await owner.query(`insert into departments (tenant_id, name) values ($1, 'Printing') returning id`, [t.tenantId])).rows;
    const ramesh = await post('head', '/floor-people', { name: 'Ramesh Patel', departmentId: printing, workCentreIds: [t.press, t.laminator] });
    expect([ramesh.status, ramesh.body.message]).toEqual([201, 'Shop-floor person added']);
    expect(ramesh.body.data).toMatchObject({ code: 'OPR001', name: 'Ramesh Patel', plantId: t.ahd, departmentName: 'Printing', userId: null, status: 1 });
    expect(ramesh.body.data.workCentres.map((w: { name: string }) => w.name)).toEqual(['Heidelberg CD 102', 'Thermal Laminator']);
    const suresh = (await post('head', '/floor-people', { code: 'emp-17', name: 'Suresh', workCentreIds: [t.press] })).body.data;
    expect(suresh.code).toBe('EMP-17');
    // Who may run the press
    expect((await get('viewer', `/floor-people?workCentreId=${t.press}`)).body.data.data.map((p: { code: string }) => p.code)).toEqual(['OPR001', 'EMP-17']);
    // Refused: another plant's machine, the same code, a user twice
    expect((await post('head', '/floor-people', { name: 'X', workCentreIds: [t.vapiPress] })).body.message).toBe('Komori LS 40 stands in another plant');
    expect((await post('head', '/floor-people', { code: 'EMP-17', name: 'X' })).body.message).toBe('Shop-floor person code EMP-17 is already used');
    const [{ id: headUser }] = (await owner.query(`select id from users where user_name = 'head'`)).rows;
    expect((await patch('head', `/floor-people/${suresh.id}`, { userId: headUser })).body.data.userName).toBe('head');
    expect((await post('head', '/floor-people', { name: 'Y', userId: headUser })).body.message).toBe('head is already shop-floor person EMP-17');
    // Edited: the work centres replaced, the change document; the code and plant stay
    const moved = await patch('head', `/floor-people/${ramesh.body.data.id}`, { workCentreIds: [t.dieCutter], reason: 'moved to die-cutting' });
    expect(moved.body.data.workCentres.map((w: { name: string }) => w.name)).toEqual(['Bobst SP 102']);
    const [change] = (await owner.query(`select changes from change_log where doc_id = $1 and action = 'update'`, [ramesh.body.data.id])).rows;
    expect(change.changes).toEqual([{ field: 'workCentreIds', from: [t.press, t.laminator].sort(), to: [t.dieCutter] }]);
    expect((await patch('head', `/floor-people/${suresh.id}`, { code: 'X' })).body.message).toBe('A person\'s code can\'t change');
    // Vapi's head adds Vapi's people only
    expect((await post('vapiHead', '/floor-people', { name: 'Z', plantId: t.ahd })).status).toBe(403);
    expect((await post('vapiHead', '/floor-people', { name: 'Z', plantId: t.vapi, workCentreIds: [t.vapiPress] })).body.data.code).toBe('OPR002');
  });
});

describe('the manufacturing places (M0d)', () => {
  const inT = <T>(work: (ctx: Parameters<Parameters<DbService['inContext']>[1]>[0]) => Promise<T>) => app.get(DbService).inContext({ tenantId: t.tenantId }, work);
  const org = () => app.get(OrgService);

  test('a plant\'s one work in process and finished goods stores; a job worker\'s place made with its work centre, one per plant; the database keeps them so', async () => {
    // The job worker's work centre (made at Ahmedabad in the setup) made its place there
    const [place] = (await owner.query(`select code, name, plant_id, kind from storage_locations where supplier_id = $1`, [t.worker])).rows;
    expect(place).toEqual({ code: 'JW-SUP0001', name: 'Shree Laminators (job work)', plant_id: t.ahd, kind: 'vendor' });
    // Asked again: the same place; at Vapi its own
    const again = await inT((ctx) => org().vendorPlaceOf(ctx, t.ahd, { id: t.worker, code: 'SUP0001', name: 'Shree Laminators' }));
    expect(again.code).toBe('JW-SUP0001');
    expect((await inT((ctx) => org().vendorPlaceOf(ctx, t.vapi, { id: t.worker, code: 'SUP0001', name: 'Shree Laminators' }))).plantId).toBe(t.vapi);
    // Work in process: made the first time, then the same; a second is refused
    const wip = await inT((ctx) => org().wipOf(ctx, t.ahd));
    expect([wip.code, wip.name, wip.kind]).toEqual(['WIP', 'Work in process', 'wip']);
    expect((await inT((ctx) => org().wipOf(ctx, t.ahd))).id).toBe(wip.id);
    const refusal = (work: Promise<unknown>) => work.then(() => null, (e: Error) => e.message);
    expect(await refusal(inT((ctx) => org().createStorageLocation(ctx, { plantId: t.ahd, code: 'WIP2', name: 'Another', kind: 'wip' })))).toBe('This plant already has its work in process (WIP)');
    expect(await refusal(inT((ctx) => org().createStorageLocation(ctx, { plantId: t.ahd, code: 'JW1', name: 'X', kind: 'vendor' })))).toBe('A job worker\'s place names its supplier');
    expect(await refusal(inT((ctx) => org().createStorageLocation(ctx, { plantId: t.ahd, code: 'S1', name: 'X', kind: 'store', supplierId: t.worker })))).toBe('Only a job worker\'s place (vendor) names a supplier');
    expect(await refusal(inT((ctx) => org().createStorageLocation(ctx, { plantId: t.ahd, code: 'X1', name: 'X', kind: 'wip-2' })))).toBe('Storage location kind is one of: store, quarantine, production, scrap, transit, wip, fg, vendor, dispatch, tooling');
    // Finished goods: as many stores as the plant keeps
    await inT((ctx) => org().createStorageLocation(ctx, { plantId: t.ahd, code: 'FG1', name: 'Finished goods', kind: 'fg' }));
    await inT((ctx) => org().createStorageLocation(ctx, { plantId: t.ahd, code: 'FG2', name: 'Finished goods (dispatch bay)', kind: 'fg' }));
    // The database: an unknown kind, a job worker's place without its supplier, a second work in process
    const bad = (sql: string, p: unknown[]) => owner.query(sql, p).then(() => null, (e: Error) => e.message);
    expect(await bad(`insert into storage_locations (tenant_id, plant_id, code, name, kind) values ($1, $2, 'K1', 'K', 'shop')`, [t.tenantId, t.ahd])).toMatch(/storage_locations_kind/);
    expect(await bad(`insert into storage_locations (tenant_id, plant_id, code, name, kind) values ($1, $2, 'K2', 'K', 'vendor')`, [t.tenantId, t.ahd])).toMatch(/storage_locations_vendor/);
    expect(await bad(`insert into storage_locations (tenant_id, plant_id, code, name, kind) values ($1, $2, 'K3', 'K', 'wip')`, [t.tenantId, t.ahd])).toMatch(/storage_locations_one_wip/);
  });

  test('a plant\'s manufacturing places (F1): its work in process, finished goods store and scrap yard, made the first time, then the same; its first active one by code; its production floor only when it has one', async () => {
    const first = await inT((ctx) => org().manufacturingPlaces(ctx, t.ahd));
    expect([first.wip.kind, first.fg.kind, first.scrap.kind, first.production]).toEqual(['wip', 'fg', 'scrap', null]);
    expect([first.fg.code, first.fg.name, first.scrap.code, first.scrap.name]).toEqual(['FG', 'Finished goods store', 'SCRAP', 'Scrap yard']);
    const again = await inT((ctx) => org().manufacturingPlaces(ctx, t.ahd));
    expect([again.wip.id, again.fg.id, again.scrap.id]).toEqual([first.wip.id, first.fg.id, first.scrap.id]);
    // The plant's own: an earlier code wins, an inactive one never; a production floor once it has one
    const bay = await inT((ctx) => org().createStorageLocation(ctx, { plantId: t.ahd, code: 'FA', name: 'Finished goods (bay A)', kind: 'fg' }));
    const floor = await inT((ctx) => org().createStorageLocation(ctx, { plantId: t.ahd, code: 'FLOOR', name: 'Production floor', kind: 'production' }));
    const now = await inT((ctx) => org().manufacturingPlaces(ctx, t.ahd));
    expect([now.fg.id, now.production?.id]).toEqual([bay.id, floor.id]);
    // Vapi: its own places, never Ahmedabad's
    const vapi = await inT((ctx) => org().manufacturingPlaces(ctx, t.vapi));
    expect([vapi.wip.plantId, vapi.fg.plantId, vapi.scrap.plantId]).toEqual([t.vapi, t.vapi, t.vapi]);
  });

  test('only manufacturing documents post there: opening stock, a transfer or an issue into or out of them is refused; the current screens never list them', async () => {
    const store = await inT((ctx) => org().createStorageLocation(ctx, { plantId: t.ahd, code: 'STORE', name: 'Main store' }));
    const wip = await inT((ctx) => org().wipOf(ctx, t.ahd));
    const fg = await inT((ctx) => org().createStorageLocation(ctx, { plantId: t.ahd, code: 'FG1', name: 'Finished goods', kind: 'fg' }));
    const [jw] = (await owner.query(`select id from storage_locations where supplier_id = $1`, [t.worker])).rows;
    const glue = await inT((ctx) => app.get(ItemsService).create(ctx, { itemType: 'other', name: 'Pasting glue', stockUom: 'Kg' }));
    const ledger = () => app.get(StockLedgerService);
    const post = (lines: Record<string, unknown>[]) => inT((ctx) => ledger().post(ctx, { lines: lines as never })).then(() => null, (e: Error) => e.message);
    expect(await post([{ movementType: 'opening', itemId: glue.id, storageLocationId: wip.id, quantity: 10, rate: 90 }]))
      .toBe('Line 1: Work in process is a manufacturing place (work in process): only manufacturing documents post there, not this opening stock');
    expect(await post([{ movementType: 'opening', itemId: glue.id, storageLocationId: fg.id, quantity: 10, rate: 90 }])).toMatch(/^Line 1: Finished goods is a manufacturing place \(finished goods\)/);
    expect(await post([{ movementType: 'opening', itemId: glue.id, storageLocationId: store.id, quantity: 10, rate: 90 }])).toBeNull();
    expect(await post([{ movementType: 'transfer', itemId: glue.id, storageLocationId: store.id, toStorageLocationId: jw.id, quantity: 2 }]))
      .toMatch(/^Line 1: Shree Laminators \(job work\) is a manufacturing place \(at a job worker\)/);
    // The current screens' bins: the store only (they know no manufacturing place)
    const bins = await http().get('/compat/admin/inventory/locations/dropdown').set(as('head'));
    expect(bins.body.data.map((b: { locationCode: string }) => b.locationCode)).toEqual(['STORE']);
    const all = await http().get('/compat/admin/inventory/locations').set(as('head'));
    expect(all.body.data.map((b: { locationCode: string }) => b.locationCode)).toEqual(['STORE']);
  });
});

describe('finished goods items (M0e, decision 6)', () => {
  const inT = <T>(work: (ctx: Parameters<Parameters<DbService['inContext']>[1]>[0]) => Promise<T>) => app.get(DbService).inContext({ tenantId: t.tenantId }, work);
  const fgOf = async (productId: string) => (await owner.query(`select id from items where item_type = 'finished' and attributes->>'productId' = $1`, [productId])).rows[0]?.id as string;
  const refusal = (work: Promise<unknown>) => work.then(() => null, (e: Error) => e.message);

  test('made with its product: named as it, in pieces, its client read from the product; its packing, HSN and GST its own; it follows the product', async () => {
    const id = await fgOf(t.carton);
    const fg = (await get('head', `/items/${id}`)).body.data;
    expect(fg).toMatchObject({ itemType: 'finished', code: expect.stringMatching(/^FG\d{5}$/), name: 'Pantop 40 carton', stockUom: 'Pcs', status: 1, attributes: { productId: t.carton } });
    expect(fg.finished).toMatchObject({ productId: t.carton, productName: 'Pantop 40 carton', clientName: 'Sun Pharma Ltd' });
    // Made with the finished goods' HSN (setting masters.finished_goods_hsn, 481920: folding cartons): a challan needs it
    expect(fg.hsnCode).toBe('481920');
    // Its own: pieces per box and bundle, HSN, GST; not its name, not its product
    const items = () => app.get(ItemsService);
    const edited = await inT((ctx) => items().update(ctx, id, { hsnCode: '4819', gstRate: 18, attributes: { piecesPerBox: 50, piecesPerBundle: 500 } }));
    expect([edited.hsnCode, edited.gstRate, edited.attributes]).toEqual(['4819', 18, { productId: t.carton, piecesPerBox: 50, piecesPerBundle: 500 }]);
    expect(await refusal(inT((ctx) => items().update(ctx, id, { name: 'Carton 40' })))).toBe('A finished goods item is named as its product: rename the product');
    expect(await refusal(inT((ctx) => items().update(ctx, id, { attributes: { productId: t.otherCarton } })))).toBe('A finished goods item stays its product\'s');
    expect(await refusal(inT((ctx) => items().setStatus(ctx, id, 0)))).toBe('A finished goods item is active while its product is: change the product');
    expect(await refusal(inT((ctx) => items().create(ctx, { itemType: 'finished', name: 'By hand', attributes: { productId: t.carton } }))))
      .toBe('A finished goods item is made by the platform from its product (one per product), not added by hand');
    // The product renamed, made inactive: its item follows
    const products = () => app.get(ProductsService);
    await inT((ctx) => products().update(ctx, t.carton, { name: 'Pantop 40 carton (new)' }));
    await inT((ctx) => products().setStatus(ctx, t.carton, 0, 'replaced'));
    const after = (await get('head', `/items/${id}`)).body.data;
    expect([after.name, after.status]).toEqual(['Pantop 40 carton (new)', 0]);
    // A product's item asked again: the same one (made now for a product that had none)
    await owner.query(`delete from items where id = $1`, [await fgOf(t.otherCarton)]);
    const made = (await post('head', `/products/${t.otherCarton}/finished-item`, {})).body.data;
    expect([made.name, made.attributes.productId]).toEqual(['Pantop 20 label', t.otherCarton]);
    expect((await post('head', `/products/${t.otherCarton}/finished-item`, {})).body.data.id).toBe(made.id);
    // The database: one per product, always naming one
    const bad = (sql: string, p: unknown[]) => owner.query(sql, p).then(() => null, (e: Error) => e.message);
    expect(await bad(`insert into items (tenant_id, code, item_type, name, stock_uom, attributes) values ($1, 'FGX', 'finished', 'X', 'Pcs', $2)`, [t.tenantId, { productId: t.otherCarton }])).toMatch(/items_finished_per_product/);
    expect(await bad(`insert into items (tenant_id, code, item_type, name, stock_uom) values ($1, 'FGY', 'finished', 'Y', 'Pcs')`, [t.tenantId])).toMatch(/items_finished_product/);
  });

  test('never bought: not on an MR, a PO or a reorder level, and no supplier sells them', async () => {
    const fg = await fgOf(t.carton);
    const mr = await refusal(inT((ctx) => app.get(MrService).create(ctx, { mrType: 'advance', purposeCategory: 'safety_stock', purpose: 'buffer', plantId: t.ahd, lines: [{ itemId: fg, quantity: 100 }] })));
    expect(mr).toBe('Line 1: Pantop 40 carton is a finished goods item: it is made by production, never asked for on an MR or bought');
    const po = await refusal(inT((ctx) => app.get(DirectPoService).create(ctx, undefined, { supplierId: t.paperMill, plantId: t.ahd, deliveryDate: new Date(Date.now() + 5 * 864e5).toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' }), modeOfTransport: 'road', lines: [{ itemId: fg, quantity: 100, rate: 5 }] })));
    expect(po).toBe('Line 1: Pantop 40 carton is a finished goods item: it is made by production, never asked for on an MR or bought');
    const [company] = (await owner.query(`select company_id from plants where id = $1`, [t.ahd])).rows;
    const rule = await refusal(inT((ctx) => app.get(ReorderService).createRule(ctx, undefined, { companyId: company.company_id, itemId: fg, reorderLevel: 10, reorderQty: 100 })));
    expect(rule).toBe('Pantop 40 carton is a finished goods item: it is made by production, never asked for on an MR or bought');
    expect((await post('head', `/suppliers`, { name: 'Box Traders', gstRegistrationType: 'unregistered', itemTypes: ['finished'] })).body.message)
      .toBe('Finished goods are made, not bought (an item type that is bought: paper, ink, films, packing, other)');
  });
});

describe('material rules (M0f, decision 18)', () => {
  test('an operation\'s, or one of its options\', material and quantity: the option of that kind, a bought item in one of its units, plates for printing and coating only, one active per material', async () => {
    const inT = <T>(work: (ctx: Parameters<Parameters<DbService['inContext']>[1]>[0]) => Promise<T>) => app.get(DbService).inContext({ tenantId: t.tenantId }, work);
    const made = await inT(async (ctx) => ({
      gloss: (await app.get(ProcessOptionsService).create(ctx, { kind: 'lamination', name: 'Gloss BOPP' })).id,
      dripOff: (await app.get(ProcessOptionsService).create(ctx, { kind: 'coating', name: 'Drip Off' })).id,
      film: (await app.get(ItemsService).create(ctx, { itemType: 'films', name: 'BOPP gloss film', stockUom: 'Sqm', purchaseUoms: [{ uom: 'Roll', factor: 2000 }] })).id,
    }));
    const fg = (await owner.query(`select id from items where item_type = 'finished' limit 1`)).rows[0].id;
    const film = await post('head', '/material-rules', { operation: 'lamination', processOptionId: made.gloss, itemId: made.film, basis: 'per_sqm', quantity: '1.05', uom: 'Sqm', notes: '5 % overlap' });
    expect([film.status, film.body.data]).toEqual([201, expect.objectContaining({ operation: 'lamination', operationLabel: 'Lamination', optionName: 'Gloss BOPP', itemName: 'BOPP gloss film', basis: 'per_sqm', basisLabel: 'per m² of printing sheet', quantity: 1.05, uom: 'Sqm' })]);
    const refused = async (body: Record<string, unknown>) => (await post('head', '/material-rules', { operation: 'lamination', itemId: made.film, basis: 'per_sqm', quantity: 1, ...body })).body.message;
    expect(await refused({ processOptionId: made.gloss })).toBe('That operation already has an active rule for that material: edit it');
    expect(await refused({ processOptionId: made.dripOff })).toBe('Drip Off is not a lamination option');
    expect(await refused({ operation: 'foil', processOptionId: made.gloss })).toBe('Foil stamping has no options: the rule is for the operation');
    expect(await refused({ itemId: fg })).toMatch(/is a finished goods item: it is made by production, never asked for on an MR or bought$/);
    expect(await refused({ uom: 'Kg' })).toBe('Kg is not one of BOPP gloss film\'s units (Sqm, Roll)');
    expect(await refused({ basis: 'per_plate' })).toBe('Lamination makes no plates: its quantity is per sheet, per m² or per piece');
    expect(await refused({ quantity: 0 })).toBe('The quantity per basis is a number above 0');
    // The same film for the lamination whatever its option is another rule; in rolls too
    expect((await post('head', '/material-rules', { operation: 'lamination', itemId: made.film, basis: 'per_sqm', quantity: 0.0005, uom: 'Roll' })).status).toBe(201);
    // Edited: the quantity and its change document; the operation, option and material stay
    const id = film.body.data.id;
    expect((await patch('head', `/material-rules/${id}`, { quantity: 1.08, reason: 'thicker film' })).body.data.quantity).toBe(1.08);
    expect((await owner.query(`select changes from change_log where doc_id = $1 and action = 'update'`, [id])).rows[0].changes).toEqual([{ field: 'quantity', from: 1.05, to: 1.08 }]);
    expect((await patch('head', `/material-rules/${id}`, { operation: 'coating' })).body.message).toBe('A rule\'s operation, option and material stay: make another rule, and make this one inactive');
    expect((await get('viewer', '/material-rules')).status).toBe(403);
    expect((await get('head', '/material-rules?operation=lamination')).body.data.map((r: { optionName: string | null; uom: string }) => [r.optionName, r.uom])).toEqual([['Gloss BOPP', 'Sqm'], [null, 'Roll']]);
    // The database: an unknown basis, a quantity of 0
    const bad = (sql: string, p: unknown[]) => owner.query(sql, p).then(() => null, (e: Error) => e.message);
    expect(await bad(`insert into material_rules (tenant_id, operation, item_id, basis, quantity, uom) values ($1, 'foil', $2, 'per_year', 1, 'Sqm')`, [t.tenantId, made.film])).toMatch(/material_rules_basis/);
    expect(await bad(`insert into material_rules (tenant_id, operation, item_id, basis, quantity, uom) values ($1, 'foil', $2, 'per_sheet', 0, 'Sqm')`, [t.tenantId, made.film])).toMatch(/material_rules_quantity/);
  });
});

describe('the manufacturing movements (M0g)', () => {
  const inT = <T>(work: (ctx: Parameters<Parameters<DbService['inContext']>[1]>[0]) => Promise<T>) => app.get(DbService).inContext({ tenantId: t.tenantId }, work);
  const refusal = (work: Promise<unknown>) => work.then(() => null, (e: Error) => e.message);
  const JOB = '11111111-2222-4333-8444-555555555555';
  const ORDER = '66666666-7777-4888-8999-aaaaaaaaaaaa';

  test('each posts only in its own places, each side the special stock it is, and only from its document; undone only by it; an issue to a job is an issue', async () => {
    const org = app.get(OrgService);
    const store = await inT((ctx) => org.createStorageLocation(ctx, { plantId: t.ahd, code: 'STORE', name: 'Main store' }));
    const wip = await inT((ctx) => org.wipOf(ctx, t.ahd));
    const fg = await inT((ctx) => org.createStorageLocation(ctx, { plantId: t.ahd, code: 'FG1', name: 'Finished goods', kind: 'fg' }));
    const [jw] = (await owner.query(`select id from storage_locations where supplier_id = $1`, [t.worker])).rows;
    const glue = await inT((ctx) => app.get(ItemsService).create(ctx, { itemType: 'other', name: 'Pasting glue', stockUom: 'Kg' }));
    const fgItem = (await owner.query(`select id from items where item_type = 'finished' and attributes->>'productId' = $1`, [t.carton])).rows[0].id;
    const ledger = () => app.get(StockLedgerService);
    const post = (lines: Record<string, unknown>[], fromDocument = true) => inT((ctx) => ledger().post(ctx, { lines: lines as never }, { fromDocument }));
    await post([{ movementType: 'opening', itemId: glue.id, storageLocationId: store.id, quantity: 50, rate: 100 }], false);
    const toJob = { movementType: 'issue_to_job', itemId: glue.id, storageLocationId: store.id, toStorageLocationId: wip.id, toSpecialStock: 'job', toSpecialRef: JOB, quantity: 20 };

    // Refused: posted directly, into a store, as free stock, from a job's stock where free is taken
    expect(await refusal(post([toJob], false))).toBe('Line 1: an issue to a job is posted from its document, not directly');
    expect(await refusal(post([{ ...toJob, toStorageLocationId: store.id, toBatch: 'X' }]))).toBe('Line 1: this issue to a job goes into work in process, not Main store');
    expect(await refusal(post([{ ...toJob, toSpecialStock: undefined, toSpecialRef: undefined }]))).toBe('Line 1: this issue to a job makes a Job Card\'s stock, not free stock');
    // Issued to the job: in its own lot in work in process (never free stock)
    const issued = await post([toJob]);
    const lots = await inT((ctx) => ledger().balances(ctx, { itemId: glue.id }));
    expect(lots.map((l: { location: string; quantity: number; specialStock: string; specialRef: string }) => [l.location, l.quantity, l.specialStock, l.specialRef]).sort())
      .toEqual([['Main store', 30, '', '00000000-0000-0000-0000-000000000000'], ['Work in process', 20, 'job', JOB]]);
    // Undone only by its document; by it, back at the value it left with
    expect(await refusal(inT((ctx) => ledger().reverse(ctx, issued.id, 'wrong job')))).toBe('This posting is an issue to a job: it is undone by its own document');
    await inT((ctx) => ledger().reverse(ctx, issued.id, 'wrong job', { fromDocument: true }));
    const back = await inT((ctx) => ledger().balances(ctx, { itemId: glue.id, storageLocationId: store.id }));
    expect([back[0].quantity, back[0].value]).toEqual([50, 5000]);
    // The job's stock goes to the job worker and is used there; used in work in process; returned to the store
    await post([toJob]);
    await post([{ movementType: 'to_job_worker', itemId: glue.id, storageLocationId: wip.id, specialStock: 'job', specialRef: JOB, toStorageLocationId: jw.id, quantity: 5 }]);
    await post([{ movementType: 'used_at_job_worker', itemId: glue.id, storageLocationId: jw.id, specialStock: 'job', specialRef: JOB, quantity: 5 }]);
    await post([{ movementType: 'used_by_job', itemId: glue.id, storageLocationId: wip.id, specialStock: 'job', specialRef: JOB, quantity: 10 }]);
    await post([{ movementType: 'return_from_job', itemId: glue.id, storageLocationId: wip.id, specialStock: 'job', specialRef: JOB, toStorageLocationId: store.id, toSpecialStock: '', quantity: 5 }]);
    expect(await refusal(post([{ movementType: 'used_by_job', itemId: glue.id, storageLocationId: store.id, quantity: 1 }]))).toBe('Line 1: this job consumption comes from work in process, not Main store');
    expect(await refusal(post([{ movementType: 'used_by_job', itemId: glue.id, storageLocationId: wip.id, quantity: 1 }]))).toBe('Line 1: this job consumption takes a Job Card\'s stock, not free stock');
    // Finished goods: received for their order in quality stock, passed by final QC, delivered
    await post([{ movementType: 'production_receipt', itemId: fgItem, storageLocationId: fg.id, stockType: 'quality', specialStock: 'order', specialRef: ORDER, batch: 'JC-1', quantity: 1000, rate: 2 }]);
    await post([{ movementType: 'fg_qc', itemId: fgItem, storageLocationId: fg.id, stockType: 'quality', specialStock: 'order', specialRef: ORDER, batch: 'JC-1', toStockType: 'unrestricted', quantity: 990 }]);
    await post([{ movementType: 'delivery', itemId: fgItem, storageLocationId: fg.id, specialStock: 'order', specialRef: ORDER, batch: 'JC-1', quantity: 500 }]);
    expect(await refusal(post([{ movementType: 'production_receipt', itemId: fgItem, storageLocationId: store.id, specialStock: 'order', specialRef: ORDER, quantity: 1, rate: 2 }])))
      .toBe('Line 1: this production receipt goes into finished goods, not Main store');
    const fgLots = await inT((ctx) => ledger().balances(ctx, { itemId: fgItem }));
    expect(fgLots.map((l: { stockType: string; quantity: number; batch: string }) => [l.stockType, l.quantity, l.batch]).sort()).toEqual([['quality', 10, 'JC-1'], ['unrestricted', 490, 'JC-1']]);
    // The glue: 50 − 20 + 5 back = 35 in the store; the job's 20 all accounted for (5 at the job worker, 10 used, 5 back)
    const glueLots = await inT((ctx) => ledger().balances(ctx, { itemId: glue.id }));
    expect(glueLots.map((l: { location: string; quantity: number }) => [l.location, l.quantity]).sort()).toEqual([['Main store', 35]]);
  });
});

describe('standard values, the standard routing and the starting values', () => {
  test('a plant\'s standard routing: no category; a job takes its product\'s, else its category\'s, else the standard; one per plant', async () => {
    const std = await post('head', '/routings', { standard: true, steps: [{ operation: 'printing', workCentreId: t.press }, { operation: 'packing', required: true }] });
    expect([std.status, std.body.data.standard, std.body.data.categoryId, std.body.data.categoryName]).toEqual([201, true, null, null]);
    expect((await post('head', '/routings', { standard: true, categoryId: t.box, steps: [{ operation: 'printing' }] })).body.message).toBe('A standard routing is for every category: give no category or product');
    expect((await post('head', '/routings', { standard: true, steps: [{ operation: 'printing' }] })).body.message).toBe('The plant already has an active standard routing: edit that one');
    expect((await post('head', '/routings', { steps: [{ operation: 'printing' }] })).body.message).toBe('Which category is the routing for? (categoryId; or standard: true for the plant\'s standard routing)');
    const box = (await post('head', '/routings', { categoryId: t.box, steps: [{ operation: 'printing' }, { operation: 'packing' }] })).body.data;
    const own = (await post('head', '/routings', { productId: t.carton, steps: [{ operation: 'printing' }, { operation: 'die_cut' }, { operation: 'packing' }] })).body.data;
    const forJob = async (categoryId: string, productId?: string, plantId = t.ahd) => (await get('viewer', `/routings/for-job?plantId=${plantId}&categoryId=${categoryId}${productId ? `&productId=${productId}` : ''}`)).body.data;
    expect([(await forJob(t.box, t.carton)).id, (await forJob(t.box, t.carton)).takenFrom]).toEqual([own.id, 'product']);
    expect([(await forJob(t.box)).id, (await forJob(t.box)).takenFrom]).toEqual([box.id, 'category']);
    // Label has no routing of its own: the plant's standard
    expect([(await forJob(t.label, t.otherCarton)).id, (await forJob(t.label, t.otherCarton)).takenFrom]).toEqual([std.body.data.id, 'standard']);
    expect(await forJob(t.label, undefined, t.vapi)).toBeNull();
    // Asked without its plant or category: said, never a server error
    expect([(await get('viewer', '/routings/for-job')).status, (await get('viewer', '/routings/for-job')).body.message]).toEqual([422, 'Choose the plant']);
    expect((await get('viewer', `/routings/for-job?plantId=${t.ahd}&categoryId=x`)).body.message).toBe('Not a valid category id: x');
    // Listed first, before the categories'; it stays a standard routing
    expect((await get('viewer', `/routings?plantId=${t.ahd}`)).body.data.data.map((r: { standard: boolean; categoryName: string | null; productName: string | null }) => [r.standard, r.categoryName, r.productName]))
      .toEqual([[true, null, null], [false, 'Box', null], [false, 'Box', 'Pantop 40 carton']]);
    expect((await patch('head', `/routings/${std.body.data.id}`, { categoryId: t.label })).body.message).toBe('A routing\'s plant, category and product stay: make a new routing for another');
    const bad = (q: string, p: unknown[]) => owner.query(q, p).then(() => null, (e: Error) => e.message);
    expect(await bad(`insert into routings (tenant_id, plant_id, product_id) values ($1, $2, $3)`, [t.tenantId, t.vapi, t.carton])).toMatch(/routings_product_category/);
  });

  test('standard values: every plant\'s or one plant\'s, one active per operation (set again: edited, with its change document); the rights', async () => {
    const all = await post('head', '/operation-standards', { operation: 'Printing', speedPerHour: '7,000', makeReadyMinutes: 30, makeReadyWaste: 25, runningWastePct: '1%' });
    expect([all.status, all.body.message]).toEqual([201, 'Standard values saved']);
    expect(all.body.data).toMatchObject({ plantId: null, operation: 'printing', label: 'Printing', speedUnit: 'sheets', speedPerHour: 7000, makeReadyMinutes: 30, makeReadyWaste: 25, runningWastePct: 1, source: 'factory' });
    const pasting = (await post('head', '/operation-standards', { operation: 'pasting', speedPerHour: 10000, source: 'estimate' })).body.data;
    expect([pasting.speedUnit, pasting.source, pasting.makeReadyMinutes]).toEqual(['pieces', 'estimate', null]);
    // Set again: the same row, edited; its change document says from and to
    const again = await post('head', '/operation-standards', { operation: 'printing', speedPerHour: 7500, makeReadyMinutes: 30, makeReadyWaste: 25, runningWastePct: 1, reason: 'measured on the CD 102' });
    expect(again.body.data.id).toBe(all.body.data.id);
    const [change] = (await owner.query(`select changes, reason from change_log where doc_id = $1 and action = 'update'`, [all.body.data.id])).rows;
    expect([change.reason, change.changes]).toEqual(['measured on the CD 102', [{ field: 'speedPerHour', from: 7000, to: 7500 }]]);
    // Vapi's own, by Vapi's head; every plant's needs the right for the whole tenant
    const vapi = await post('vapiHead', '/operation-standards', { plantId: t.vapi, operation: 'printing', makeReadyWaste: 40 });
    expect([vapi.status, vapi.body.data.plantName]).toEqual([201, 'Vapi']);
    const refused = await post('vapiHead', '/operation-standards', { operation: 'printing', makeReadyWaste: 40 });
    expect([refused.status, refused.body.message]).toEqual([403, 'You do not have the right to set every plant\'s standard values (operationStandard_update for the whole tenant)']);
    expect((await post('vapiHead', '/operation-standards', { plantId: t.ahd, operation: 'printing', makeReadyWaste: 40 })).status).toBe(403);
    expect((await post('viewer', '/operation-standards', { operation: 'coating', speedPerHour: 4000 })).status).toBe(403);
    expect((await post('head', '/operation-standards', { operation: 'coating' })).body.message).toBe('Coating: give at least one figure (speed, make-ready time, make-ready waste, running waste)');
    expect((await post('head', '/operation-standards', { operation: 'coating', runningWastePct: 120 })).body.message).toBe('The running waste is a share from 0 to 100 %');
    expect((await post('head', '/operation-standards', { operation: 'coating', speedPerHour: 4000, source: 'guess' })).body.message).toBe('The source is estimate or factory (not guess)');
    // Listed in the floor's order; Vapi's view shows its own beside every plant's
    expect((await get('viewer', `/operation-standards?plantId=${t.vapi}`)).body.data.map((r: { operation: string; plantName: string | null }) => [r.operation, r.plantName]))
      .toEqual([['printing', null], ['printing', 'Vapi'], ['pasting', null]]);
    expect((await get('viewer', '/operation-standards')).body.data.length).toBe(3);
  });

  test('the starting values: estimates for every operation, the plant\'s standard routing, the reasons and two shifts; only what is missing, loaded again adds nothing', async () => {
    // The factory already gave printing's figures and Vapi has its own shift: both kept
    await post('head', '/operation-standards', { operation: 'printing', speedPerHour: 8000 });
    await post('head', '/shifts', { plantId: t.vapi, name: 'General', startsAt: '09:00', endsAt: '18:00' });
    const loaded = await post('head', '/manufacturing-baseline', {});
    expect([loaded.status, loaded.body.message]).toEqual([201, 'Starting values loaded']);
    const r = loaded.body.data;
    expect(r.plant.name).toBe('Ahmedabad');
    expect([r.standards.added.length, r.standards.kept]).toEqual([15, ['Printing']]);
    // The standard routing: every operation; the one machine of an operation its default (lamination the inside one, not the job worker's)
    expect(r.routing.added).toBe(true);
    expect(r.routing.stepsWithoutMachine).toEqual([]);
    // A plain place for each step nothing runs yet; a step a machine runs needs none
    expect(r.workAreas.added).toEqual(['Cutting', 'Coating', 'Foil Stamping', 'Spot UV', 'Emboss', 'Stripping', 'Pasting', 'Folding', 'Binding', 'Packing']);
    expect(r.workAreas.kept).toEqual(['Lamination', 'Die Cutting']);
    const routing = (await get('viewer', `/routings/${r.routing.id}`)).body.data;
    expect(routing.steps.filter((s: { workCentreName: string | null }) => s.workCentreName).map((s: { operation: string; workCentreName: string }) => [s.operation, s.workCentreName]))
      .toEqual([['sheeting', 'Cutting'], ['printing', 'Heidelberg CD 102'], ['coating', 'Coating'], ['gang_separation', 'Cutting'], ['lamination', 'Thermal Laminator'], ['foil', 'Foil Stamping'], ['spot_uv', 'Spot UV'], ['emboss', 'Emboss'],
        ['die_cut', 'Bobst SP 102'], ['die_cut_emboss', 'Bobst SP 102'], ['guillotine', 'Cutting'], ['stripping', 'Stripping'], ['pasting', 'Pasting'], ['folding', 'Folding'], ['binding', 'Binding'], ['packing', 'Packing']]);
    expect([r.reasons.added.length, r.reasons.kept, r.shifts.added]).toEqual([33, [], ['Day', 'Night']]);
    expect(r.materialRules).toMatch(/^Not loaded/);
    // Its manufacturing places, made as they were missing
    expect([r.places.added, r.places.kept]).toEqual([['Work in process', 'Finished goods store', 'Scrap yard'], []]);
    // The estimates are marked so, the factory's printing figure untouched
    const standards = (await get('viewer', '/operation-standards')).body.data;
    expect(standards.find((s: { operation: string }) => s.operation === 'printing')).toMatchObject({ speedPerHour: 8000, source: 'factory', makeReadyWaste: null });
    expect(standards.find((s: { operation: string }) => s.operation === 'die_cut')).toMatchObject({ speedPerHour: 3000, makeReadyMinutes: 60, makeReadyWaste: 30, runningWastePct: 0.5, source: 'estimate' });
    expect(standards.filter((s: { source: string }) => s.source === 'estimate').length).toBe(15);
    // Each through its master: its change document
    const [{ n }] = (await owner.query(`select count(*)::int as n from change_log where doc_type in ('OPERATION_STANDARD', 'REASON', 'SHIFT', 'ROUTING') and action = 'create'`)).rows;
    expect(n).toBe(1 + 1 + 15 + 1 + 33 + 2);

    // Loaded again: nothing added
    const twice = (await post('head', '/manufacturing-baseline', {})).body.data;
    expect([twice.standards.added, twice.workAreas.added, twice.routing.added, twice.routing.id, twice.reasons.added, twice.shifts.kept]).toEqual([[], [], false, r.routing.id, [], ['Day', 'Night']]);
    expect([twice.places.added, twice.places.kept]).toEqual([[], ['Work in process', 'Finished goods store', 'Scrap yard']]);
    // Vapi: the standards are every plant's already; its own routing; its General shift kept
    const vapi = (await post('head', '/manufacturing-baseline', { plantId: t.vapi })).body.data;
    expect([vapi.standards.added.length, vapi.routing.added, vapi.shifts.added, vapi.shifts.kept]).toEqual([0, true, [], ['General']]);

    // The rights: all checked first, nothing loaded half
    const refused = await post('vapiHead', '/manufacturing-baseline', { plantId: t.ahd });
    expect([refused.status, refused.body.message]).toEqual([403, 'Loading the starting values at Ahmedabad needs operationStandard_update (whole tenant), routing_create, shift_create']);
    expect((await post('viewer', '/manufacturing-baseline', {})).status).toBe(403);
  });
});

