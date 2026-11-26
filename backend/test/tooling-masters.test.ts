/**
 * Supplier roles, machines and reusable tools through the API, on the database: every supplier material unless said
 * (existing rows too), tooling vendors listed by role; machines with codes, plate size and gripper in mm, one per
 * name; tools (offset dies, emboss blocks, foils blocks) for a product and / or design number, the client from the
 * product, one code per kind, a die type only on a die, made by a tooling vendor; each kind under its own rights.
 */
import type { INestApplication } from '@nestjs/common';
import bcrypt from 'bcryptjs';
import { Pool } from 'pg';
import { afterAll, beforeAll, beforeEach, describe, expect, inject, test } from 'vitest';
import { OrgService } from '../src/core/org/org.service';
import { DbService } from '../src/db/db.service';
import { CategoriesService } from '../src/modules/masters/categories.service';
import { ClientsService } from '../src/modules/masters/clients.service';
import { PaperTypesService } from '../src/modules/masters/paper-types.service';
import { ProductsService } from '../src/modules/masters/products.service';
import { startApp } from './helpers';

let app: INestApplication;
let http: Awaited<ReturnType<typeof startApp>>['http'];
let owner: Pool;
let tenantId: string;
let tokens: Record<string, string>;
let product: string;
let client: string;
let otherClient: string;
let ahd: string;
let vapi: string;

const as = (name: string) => {
  const auth = { Authorization: `Bearer ${tokens[name]}` };
  return {
    get: (path: string) => http().get(`/admin${path}`).set(auth),
    post: (path: string, body: object) => http().post(`/admin${path}`).set(auth).send(body),
    patch: (path: string, body: object) => http().patch(`/admin${path}`).set(auth).send(body),
  };
};
const unregistered = { gstRegistrationType: 'unregistered' };

beforeAll(async () => {
  ({ app, http } = await startApp());
  owner = new Pool({ connectionString: inject('ownerUrl') });
});
afterAll(async () => { await app.close(); await owner.end(); });

beforeEach(async () => {
  await owner.query(`truncate table ${(await owner.query(`select string_agg(quote_ident(tablename), ', ') as t from pg_tables where schemaname = 'public'`)).rows[0].t} restart identity cascade`);
  [{ id: tenantId }] = (await owner.query(`insert into tenants (code, name) values ('acme', 'Acme') returning id`)).rows;
  const roles: Record<string, string[]> = {
    admin: ['*'],
    buyer: ['supplier_read', 'supplier_create', 'supplier_update'],
    planner: ['machine_read', 'machine_create', 'machine_update'],
    dies: ['offsetDie_read', 'offsetDie_create', 'offsetDie_update', 'embossBlock_read'],
  };
  const hash = await bcrypt.hash('pw', 4);
  tokens = {};
  for (const [name, perms] of Object.entries(roles)) {
    const [{ id: roleId }] = (await owner.query(`insert into roles (tenant_id, name, permissions) values ($1, $2, $3) returning id`, [tenantId, name, perms])).rows;
    const [{ id }] = (await owner.query(`insert into users (tenant_id, user_name, name, password_hash) values ($1, $2, $2, $3) returning id`, [tenantId, name, hash])).rows;
    await owner.query('insert into user_roles (tenant_id, user_id, role_id) values ($1, $2, $3)', [tenantId, id, roleId]);
    tokens[name] = (await http().post('/admin/auth/login').send({ userName: name, password: 'pw', company: 'acme' })).body.accessToken;
  }
  ({ product, client, otherClient, ahd, vapi } = await app.get(DbService).inContext({ tenantId }, async (ctx) => {
    // Two plants: Ahmedabad is the main one (the first by code), where a machine goes when none is said
    const org = app.get(OrgService);
    const co = await org.createCompany(ctx, { code: 'PO', name: 'Parth Offset' });
    const plantA = await org.createPlant(ctx, { companyId: co.id, code: 'AHD', name: 'Ahmedabad' });
    const plantV = await org.createPlant(ctx, { companyId: co.id, code: 'VAPI', name: 'Vapi' });
    const pt = await app.get(PaperTypesService).create(ctx, { name: 'Art Card' });
    const cat = await app.get(CategoriesService).create(ctx, { name: 'Box', paperTypeIds: [pt.id] });
    const office = { kind: 'office', address: '17 B Mahal Industrial Estate', state: 'Maharashtra', city: 'Mumbai', district: 'Mumbai', pincode: '400093' };
    const c = await app.get(ClientsService).create(ctx, { name: 'Sun Pharma Ltd', gstin: '27AAPFU0939F1ZV', addresses: [office] });
    const other = await app.get(ClientsService).create(ctx, { name: 'Cipla Ltd', gstRegistrationType: 'unregistered', addresses: [office] });
    const p = await app.get(ProductsService).create(ctx, { name: 'Pantop 40 carton', categoryId: cat.id, clientId: c.id, gsm: 300, rate: 12.5 });
    return { product: p.id, client: c.id, otherClient: other.id, ahd: plantA.id, vapi: plantV.id };
  }));
});

describe('supplier roles', () => {
  test('material unless said, tooling vendors by role; existing suppliers are material; at least one known role', async () => {
    const paper = (await as('buyer').post('/suppliers', { name: 'Shree Paper Mart', ...unregistered })).body.data;
    expect(paper.roles).toEqual(['material']);
    const plates = (await as('buyer').post('/suppliers', { name: 'Ajanta Plates', ...unregistered, email: 'patelaryan2707+orders-ajantaplates-in@gmail.com', roles: ['tooling'] })).body.data;
    expect([plates.roles, plates.email]).toEqual([['tooling'], 'patelaryan2707+orders-ajantaplates-in@gmail.com']);
    const both = await as('buyer').patch(`/suppliers/${paper.id}`, { roles: ['tooling', 'material'] });
    expect(both.body.data.roles).toEqual(['material', 'tooling']);
    expect((await owner.query(`select changes from change_log where doc_id = $1 and action = 'update'`, [paper.id])).rows[0].changes).toEqual([{ field: 'roles', from: ['material'], to: ['material', 'tooling'] }]);
    // Another edit keeps the roles
    expect((await as('buyer').patch(`/suppliers/${paper.id}`, { city: 'Surat' })).body.data.roles).toEqual(['material', 'tooling']);
    expect((await as('buyer').get('/suppliers?role=tooling')).body.data.data.map((s: { name: string; roles: string[] }) => [s.name, s.roles])).toEqual([['Ajanta Plates', ['tooling']], ['Shree Paper Mart', ['material', 'tooling']]]);
    expect((await as('buyer').post('/suppliers', { name: 'X', ...unregistered, roles: [] })).body.message).toBe('A supplier needs at least one role: material, tooling, job_work');
    expect((await as('buyer').post('/suppliers', { name: 'X', ...unregistered, roles: ['vendor'] })).body.message).toBe('A supplier\'s role is one of: material, tooling, job_work (not vendor)');
    // A row written without roles (as every supplier before them) is material; the database refuses none or others
    await owner.query(`insert into suppliers (tenant_id, code, name) values ($1, 'OLD1', 'Old supplier')`, [tenantId]);
    expect((await owner.query(`select roles from suppliers where code = 'OLD1'`)).rows[0].roles).toEqual(['material']);
    const refused = await owner.query(`insert into suppliers (tenant_id, code, name, roles) values ($1, 'OLD2', 'X', '{}')`, [tenantId]).then(() => null, (e: Error) => e.message);
    expect(refused).toMatch(/suppliers_roles/);
  });
});

describe('machines', () => {
  test('code by pattern or by hand, plate size and gripper in mm, one per name; edited, made inactive; their own rights', async () => {
    const res = await as('planner').post('/machines', { name: 'Heidelberg CD 102', machineType: 'Printing', plateType: 'CTP', plateLengthMm: '790', plateWidthMm: 1030, gripperMm: 10, department: 'Printing' });
    expect([res.status, res.body.message]).toEqual([201, 'Machine created']);
    expect(res.body.data).toMatchObject({ code: 'MCH001', name: 'Heidelberg CD 102', machineType: 'Printing', plateType: 'CTP', plateLengthMm: 790, plateWidthMm: 1030, gripperMm: 10, status: 1 });
    expect((await as('planner').post('/machines', { code: 'kom-1', name: 'Komori LS 40' })).body.data.code).toBe('KOM-1');
    expect((await as('planner').post('/machines', { name: 'heidelberg  cd 102' })).body.message).toBe('Machine MCH001 is already called Heidelberg CD 102');
    expect((await as('planner').post('/machines', { code: 'KOM-1', name: 'Other' })).body.message).toBe('Machine code KOM-1 is already used');
    expect((await as('planner').post('/machines', { name: 'Cutter', plateLengthMm: 790 })).body.message).toBe('Give the plate size as length and width, both');
    expect((await as('planner').post('/machines', { name: 'Cutter', gripperMm: -2 })).body.message).toBe('The gripper is a number of mm, 0 or more');
    const id = res.body.data.id;
    expect((await as('planner').patch(`/machines/${id}`, { gripperMm: 12, reason: 'measured again' })).body.data).toMatchObject({ gripperMm: 12, plateLengthMm: 790 });
    expect((await as('planner').patch(`/machines/${id}`, { code: 'X' })).body.message).toBe('A machine\'s code can\'t change');
    expect((await as('planner').post(`/machines/${id}/status`, { status: 0, reason: 'sold' })).body.data.status).toBe(0);
    expect((await as('planner').get('/machines')).body.data.data.map((m: { code: string }) => m.code)).toEqual(['KOM-1']);
    expect((await as('planner').get('/machines?status=all&q=heidel')).body.data.data.map((m: { code: string }) => m.code)).toEqual(['MCH001']);
    expect((await as('buyer').post('/machines', { name: 'Y' })).status).toBe(403);
    expect((await as('buyer').get('/machines')).status).toBe(403);
  });

  test('work centres (owner 2026-11-02): in a plant (the main one unless said, never moved), speed per hour, minutes, rupees per hour, sheet sizes in inches', async () => {
    const press = (await as('planner').post('/machines', {
      name: 'Heidelberg CD 102', machineType: 'Printing', speedPerHour: '8,000 sheets/hr', makeReadyMinutes: '30 min', changeOverMinutes: 12.5, costPerHour: '₹1,500',
      minSheetLengthIn: '14"', minSheetWidthIn: 10, maxSheetLengthIn: '40 in', maxSheetWidthIn: '28.00 (711.20 mm)',
    })).body.data;
    expect(press).toMatchObject({
      plantId: ahd, speedPerHour: 8000, speedUnit: 'sheets', makeReadyMinutes: 30, changeOverMinutes: 12.5, costPerHour: 1500,
      minSheetLengthIn: 14, minSheetWidthIn: 10, maxSheetLengthIn: 40, maxSheetWidthIn: 28,
    });
    // A pasting machine runs boxes: pieces an hour, unless said (owner 2026-11-21: its processes say so, not its typed type)
    const gluer = (await as('planner').post('/machines', { name: 'Bobst Folder Gluer', machineType: 'Pasting', operationKinds: ['pasting'], plantId: vapi, speedPerHour: 20000 })).body.data;
    expect([gluer.plantId, gluer.speedUnit]).toEqual([vapi, 'pieces']);
    expect((await as('planner').post('/machines', { name: 'Cutter 1', machineType: 'Pasting', speedUnit: 'sheets' })).body.data.speedUnit).toBe('sheets');
    // Refused: a speed that is no whole number above 0, more than a day of minutes, the smallest sheet above the largest
    const refused = async (body: Record<string, unknown>) => (await as('planner').post('/machines', { name: 'Refused', ...body })).body.message;
    expect(await refused({ speedPerHour: 0 })).toBe('The speed is a whole number of sheets (or pieces) an hour, more than 0');
    expect(await refused({ speedPerHour: 'fast' })).toBe('The speed is a whole number of sheets (or pieces) an hour, more than 0');
    expect(await refused({ makeReadyMinutes: 2000 })).toBe('The make-ready time is at most 1,440 minutes (a day)');
    expect(await refused({ costPerHour: -5 })).toBe('The cost per hour is a number of rupees, 0 or more');
    expect(await refused({ minSheetLengthIn: 30, maxSheetLengthIn: 28 })).toBe('The smallest sheet length (30 in) is above the largest (28 in)');
    expect(await refused({ maxSheetWidthIn: 250 })).toBe('The largest sheet width is at most 200 inches');
    expect(await refused({ speedUnit: 'boxes' })).toBe('The speed is counted in sheets or pieces');
    expect(await refused({ plantId: '00000000-0000-4000-8000-000000000000' })).toBe('Plant not found (or not active)');
    // Edited: the figure and its change document; its plant never changes
    expect((await as('planner').patch(`/machines/${press.id}`, { speedPerHour: 9000, reason: 'after the service' })).body.data.speedPerHour).toBe(9000);
    expect((await owner.query(`select changes from change_log where doc_id = $1 and action = 'update'`, [press.id])).rows[0].changes).toEqual([{ field: 'speedPerHour', from: 8000, to: 9000 }]);
    expect((await as('planner').patch(`/machines/${press.id}`, { plantId: vapi })).body.message).toBe('A machine\'s plant can\'t change: make the machine in the other plant');
    // A plant's machines
    expect((await as('planner').get(`/machines?plantId=${vapi}`)).body.data.data.map((m: { name: string }) => m.name)).toEqual(['Bobst Folder Gluer']);
    // The database refuses a machine without a plant, a speed of 0, a smallest sheet above the largest
    const bad = (sql: string, params = [tenantId, ahd]) => owner.query(sql, params).then(() => null, (e: Error) => e.message);
    expect(await bad(`insert into machines (tenant_id, code, name) values ($1, 'X1', 'X1')`, [tenantId])).toMatch(/plant_id/);
    expect(await bad(`insert into machines (tenant_id, plant_id, code, name, speed_per_hour) values ($1, $2, 'X2', 'X2', 0)`)).toMatch(/machines_speed/);
    expect(await bad(`insert into machines (tenant_id, plant_id, code, name, min_sheet_width_in, max_sheet_width_in) values ($1, $2, 'X3', 'X3', 30, 20)`)).toMatch(/machines_sheet_size/);
  });
});

describe('tools', () => {
  test('for a product (its client) and / or design number, one code per kind, a die type only on a die, made by a tooling vendor', async () => {
    const vendor = (await as('admin').post('/suppliers', { name: 'Shiv Dies', ...unregistered, roles: ['tooling'] })).body.data;
    const paperMill = (await as('admin').post('/suppliers', { name: 'Shree Paper Mart', ...unregistered })).body.data;
    const die = await as('dies').post('/tools', { kind: 'offsetDie', code: 'od-101', name: 'Pantop 40 die', productId: product, supplierId: vendor.id, ups: 6, dieType: 'Flatbed', remark: 'rule 2 pt' });
    expect([die.status, die.body.message]).toEqual([201, 'Tool created']);
    expect(die.body.data).toMatchObject({
      kind: 'offset_die', kindLabel: 'Offset Die', code: 'OD-101', productId: product, productName: 'Pantop 40 carton', clientId: client, clientName: 'Sun Pharma Ltd', supplierName: 'Shiv Dies',
      ups: 6, dieType: 'Flatbed', status: 1, sourceStepId: null,
    });
    expect((await as('dies').post('/tools', { kind: 'offset_die', code: 'OD-101', name: 'Again', productId: product })).body.message).toBe('Offset Die OD-101 already exists');
    // The same code is free for another kind
    expect((await as('admin').post('/tools', { kind: 'emboss_block', code: 'OD-101', name: 'Logo block', artworkNumber: 'PNT-40' })).body.data).toMatchObject({ kind: 'emboss_block', productId: null, artworkNumber: 'PNT-40' });
    expect((await as('dies').post('/tools', { kind: 'offset_die', code: 'OD-102', name: 'x' })).body.message).toBe('Say what the offset die is for: its product and / or the design number');
    expect((await as('admin').post('/tools', { kind: 'foils_block', code: 'FB-1', name: 'x', artworkNumber: 'A1', dieType: 'Rotary' })).body.message).toBe('Only an offset die has a die type');
    expect((await as('dies').post('/tools', { kind: 'offset_die', code: 'OD-102', name: 'x', productId: product, clientId: otherClient })).body.message).toBe('Pantop 40 carton is another client\'s product');
    expect((await as('dies').post('/tools', { kind: 'offset_die', code: 'OD-102', name: 'x', productId: product, supplierId: paperMill.id })).body.message).toBe('Shree Paper Mart is not a tooling vendor: give the supplier the tooling role first');
    expect((await as('dies').post('/tools', { kind: 'offset_die', code: 'OD-102', name: 'x', productId: product, ups: 0 })).body.message).toBe('The UPS is a whole number, more than 0');
    expect((await as('dies').post('/tools', { kind: 'offset_die', code: 'OD-102', name: 'x' })).status).toBe(422);

    const id = die.body.data.id;
    expect((await as('dies').patch(`/tools/${id}`, { ups: 8, reason: 'rebuilt' })).body.data).toMatchObject({ ups: 8, dieType: 'Flatbed', productId: product });
    expect((await as('dies').patch(`/tools/${id}`, { kind: 'foils_block' })).body.message).toBe('A tool\'s kind can\'t change: make a new one');
    expect((await as('dies').post(`/tools/${id}/status`, { status: 0, reason: 'worn out' })).body.data.status).toBe(0);
    expect((await as('admin').get('/tools?status=all')).body.data.data.map((t: { kind: string; code: string }) => [t.kind, t.code])).toEqual([['emboss_block', 'OD-101'], ['offset_die', 'OD-101']]);
  });

  test('each kind under its own rights: a die maker reads emboss blocks but makes none, and lists only what he may read', async () => {
    await as('admin').post('/tools', { kind: 'emboss_block', code: 'EB-1', name: 'Logo block', artworkNumber: 'PNT-40' });
    const fb = (await as('admin').post('/tools', { kind: 'foils_block', code: 'FB-1', name: 'Gold foil block', artworkNumber: 'PNT-40' })).body.data;
    expect((await as('dies').post('/tools', { kind: 'emboss_block', code: 'EB-2', name: 'x', artworkNumber: 'A' })).status).toBe(403);
    expect((await as('dies').get('/tools')).body.data.data.map((t: { code: string }) => t.code)).toEqual(['EB-1']);
    expect((await as('dies').get('/tools?kind=foils_block')).status).toBe(403);
    expect((await as('dies').get(`/tools/${fb.id}`)).status).toBe(403);
    expect((await as('dies').patch(`/tools/${fb.id}`, { remark: 'x' })).status).toBe(403);
    expect((await as('buyer').get('/tools')).status).toBe(403);
  });
});
