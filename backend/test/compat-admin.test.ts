/**
 * The compatibility layer's users admin, audit logs, dashboard and reports (src/compat/admin), over HTTP under
 * /compat/admin: the current app's paths, shapes, words and codes (main:backend/modules/auth, master, audit, dashboard,
 * reports) on the platform's services and rights, with the screens' 24-hex ids both ways.
 */
import type { INestApplication } from '@nestjs/common';
import bcrypt from 'bcryptjs';
import { Pool } from 'pg';
import { afterAll, beforeAll, beforeEach, describe, expect, inject, test, vi } from 'vitest';
import { rightId } from '../src/compat/admin/admin-shapes';
import { NO_PERMISSION } from '../src/compat/compat-http';
import { legacyId } from '../src/compat/compat-ids';
import { allCurrentKeys } from '../src/compat/rights-map';
import { XLSX_MIME } from '../src/integration/excel/xlsx';
import { startApp } from './helpers';

let app: INestApplication;
let http: Awaited<ReturnType<typeof startApp>>['http'];
let owner: Pool;
let tenantId: string;
let ids: Record<string, string>;
let role: Record<string, string>;
let tokens: Record<string, string>;
const PW = 'Demo@1234';
const L = (uuid: string) => legacyId(uuid) as string;
const HEX24 = /^[0-9a-f]{24}$/;

const as = (name: string) => {
  const auth = { Authorization: `Bearer ${tokens[name]}` };
  return {
    get: (path: string) => http().get(`/compat/admin${path}`).set(auth),
    post: (path: string, body: object = {}) => http().post(`/compat/admin${path}`).set(auth).send(body),
    put: (path: string, body: object = {}) => http().put(`/compat/admin${path}`).set(auth).send(body),
  };
};
const rightsOf = async (roleId: string) => (await owner.query('select permissions from roles where id = $1', [roleId])).rows[0].permissions.sort();

beforeAll(async () => {
  ({ app, http } = await startApp({ DEFAULT_TENANT_CODE: 'acme' }));
  owner = new Pool({ connectionString: inject('ownerUrl') });
});

afterAll(async () => {
  await app.close();
  await owner.end();
});

beforeEach(async () => {
  await owner.query(`truncate table ${(await owner.query(`select string_agg(quote_ident(tablename), ', ') as t from pg_tables where schemaname = 'public'`)).rows[0].t} restart identity cascade`);
  const [acme] = (await owner.query(`insert into tenants (code, name) values ('acme', 'Acme') returning id`)).rows;
  tenantId = acme.id;
  const hash = await bcrypt.hash(PW, 4);
  role = Object.fromEntries((await owner.query(`insert into roles (tenant_id, name, permissions) values ($1, 'Super Admin', '{}'),
    ($1, 'Buyer', '{rfq_read,rfq_send,user_pick}'), ($1, 'Designer', '{artWork_read,artWork_update,user_pick}'),
    ($1, 'Log Reader', '{deletelogs_read}') returning id, name`, [tenantId])).rows.map((r) => [r.name, r.id]));
  await owner.query('update roles set all_rights = true where id = $1', [role['Super Admin']]);
  const u = (await owner.query(`insert into users (tenant_id, user_name, name, email, password_hash) values
    ($1, 'root', 'Root Admin', 'patelaryan2707+root@gmail.com', $2), ($1, 'bina', 'Bina Buyer', 'patelaryan2707+bina@gmail.com', $2),
    ($1, 'dev', 'Dev Designer', 'patelaryan2707+dev@gmail.com', $2), ($1, 'lara', 'Lara Logs', 'hetnpatel2004+lara@gmail.com', $2) returning id, user_name`, [tenantId, hash])).rows;
  ids = Object.fromEntries(u.map((x) => [x.user_name, x.id]));
  await owner.query(`insert into user_roles (tenant_id, user_id, role_id) values ($1, $2, $3), ($1, $4, $5), ($1, $6, $7), ($1, $8, $9)`,
    [tenantId, ids.root, role['Super Admin'], ids.bina, role.Buyer, ids.dev, role.Designer, ids.lara, role['Log Reader']]);
  tokens = {};
  for (const name of ['root', 'bina', 'dev', 'lara']) {
    const res = await http().post('/compat/admin/auth/login').send({ userName: name, password: PW });
    tokens[name] = res.body.accessToken;
  }
});

describe('users, as the current Users screen reads and writes them', () => {
  test('the list: 24-hex ids, roles / department populated, the current app\'s statuses; its right', async () => {
    const dept = (await as('root').post('/department', { name: 'Stores', status: 1 })).body.data;
    await as('root').put(`/user/${L(ids.bina)}`, { department: dept._id });
    const res = await as('root').get('/user/?join=roles&sort=-updatedAt&status=all&page=1&limit=10&filter=%7B%22%24and%22%3A%5B%7B%7D%2C%7B%7D%5D%7D');
    expect(res.status).toBe(200);
    expect(res.body.message).toBe('Users fetched successfully');
    const bina = res.body.data.data.find((r: { userName: string }) => r.userName === 'bina');
    expect(bina).toMatchObject({ _id: L(ids.bina), id: L(ids.bina), name: 'Bina Buyer', status: 1, department: { _id: dept._id, name: 'Stores' }, roles: [{ _id: L(role.Buyer), roleName: 'Buyer', permissions: ['user_pick', 'vendorRFQ_read', 'vendorRFQ_update'] }] });
    expect(res.body.data.pagination).toMatchObject({ total: 4, page: 1, limit: 10 });
    // Search, the Deleted tab (inactive here), a status no platform row has
    expect((await as('root').get('/user?search=lara')).body.data.data.map((r: { userName: string }) => r.userName)).toEqual(['lara']);
    expect((await as('root').get('/user?status=deleted')).body.data.data).toEqual([]);
    expect((await as('root').get('/user?status=2')).body.data.pagination.total).toBe(0);
    expect((await as('lara').get('/user')).body).toMatchObject({ status: false, message: NO_PERMISSION, errorCode: 'ERR_1004' });
  });

  test('S5c: the list with user_pick only (the app shell\'s preload): the active users\' names, paged; the inactive ones need user_read', async () => {
    const res = await as('bina').get('/user?status=1&limit=2');
    expect(res.status).toBe(200);
    expect(res.body.data.pagination).toMatchObject({ total: 4, page: 1, limit: 2, totalPages: 2, hasNextPage: true });
    expect(res.body.data.data).toEqual([
      { _id: L(ids.bina), id: L(ids.bina), name: 'Bina Buyer', userName: 'bina', status: 1, isDesigner: false, roles: [] },
      { _id: L(ids.dev), id: L(ids.dev), name: 'Dev Designer', userName: 'dev', status: 1, isDesigner: true, roles: [] },
    ]);
    expect((await as('bina').get('/user?status=1&search=lara')).body.data.data.map((r: { userName: string }) => r.userName)).toEqual(['lara']);
    expect((await as('bina').get('/user?status=deleted')).status).toBe(403);
    expect((await as('bina').get('/user?status=0')).status).toBe(403);
    // The user record and its edits still need user_read / user_update
    expect((await as('bina').get(`/user/${L(ids.dev)}`)).status).toBe(403);
  });

  test('the pickers: active users, the designers (artWork_update) marked isDesigner', async () => {
    const res = await as('bina').get('/user/dropdown');
    expect(res.body.message).toBe('Users fetched for dropdown');
    const dev = res.body.data.find((r: { userName: string }) => r.userName === 'dev');
    // Owner 2026-11-21: the screens read isDesigner, never a role name (no made-up "Designer" role is sent)
    expect(dev).toEqual({ _id: L(ids.dev), id: L(ids.dev), name: 'Dev Designer', userName: 'dev', status: 1, isDesigner: true, roles: [] });
    expect(res.body.data.find((r: { userName: string }) => r.userName === 'bina').roles).toEqual([]);
    expect((await as('lara').get('/user/dropdown')).status).toBe(403);
    // The read right serves the pickers too, as in the current app
    await owner.query(`update roles set permissions = '{deletelogs_read,user_read}' where id = $1`, [role['Log Reader']]);
    const relog = await http().post('/compat/admin/auth/login').send({ userName: 'lara', password: PW });
    tokens.lara = relog.body.accessToken;
    expect((await as('lara').get('/user/dropdown')).status).toBe(200);
  });

  test('create, edit, the list\'s Cancel and Cancelled Records\' revoke; one user by its legacy id', async () => {
    const made = await as('root').post('/user', { name: 'Kiran Store', email: 'patelaryan2707+kiran@gmail.com', userName: '', number: '9876543210', roles: [L(role.Buyer)], extraPermissions: [], revokedPermissions: [], status: 1 });
    expect(made.status).toBe(201);
    expect(made.body).toMatchObject({ status: true, message: 'User created successfully', data: { name: 'Kiran Store', number: '9876543210', isFirstLogin: true, roles: [{ roleName: 'Buyer' }] } });
    expect(made.body.data._id).toMatch(HEX24);
    expect(made.body.data._generatedPassword).toEqual(expect.any(String));
    const id = made.body.data._id;
    const one = (await as('root').get(`/user/${id}`)).body;
    expect(one).toMatchObject({ status: true, message: 'User fetched successfully', data: { _id: id, userName: made.body.data.userName } });
    // The form sends the whole record back: only what changed is saved
    const edited = await as('root').put(`/user/${id}`, { ...one.data, name: 'Kiran S', roles: [L(role.Designer)] });
    expect(edited.body).toMatchObject({ status: true, message: 'User updated successfully', data: { name: 'Kiran S', roles: [{ roleName: 'Designer' }] } });
    const cancelled = await as('root').put(`/user/${id}`, { status: 3, editReasons: 'left the company', cancelReason: 'left the company' });
    expect(cancelled.body.data.status).toBe(0);
    expect((await as('root').get('/user?status=deleted')).body.data.data.map((r: { _id: string }) => r._id)).toEqual([id]);
    // It leaves the Active tab (status=all), as the current app's Cancel
    expect((await as('root').get('/user?status=all&limit=50')).body.data.data.map((r: { _id: string }) => r._id)).not.toContain(id);
    // An inactive account is told so at sign-in (lead decision 2026-10-31, the current app's words)
    const signIn = await http().post('/compat/admin/auth/login').send({ userName: made.body.data.userName, password: made.body.data._generatedPassword });
    expect([signIn.status, signIn.body.message]).toEqual([403, 'Your account is inactive. Ask the administrator.']);
    expect((await as('root').put(`/user/${id}`, { status: 1, isRevoked: true })).body.data.status).toBe(1);
    expect((await owner.query(`select reason from change_log where doc_id = (select id from users where user_name = $1) and reason is not null`, [made.body.data.userName])).rows.map((r) => r.reason)).toContain('left the company');
    // The current app's words for a missing name; another company's id and a made-up one: not found
    expect((await as('root').post('/user', { email: 'patelaryan2707+x@gmail.com' })).body).toMatchObject({ status: false, message: 'User name is required', errorCode: 'ERR_2001' });
    expect((await as('root').get('/user/0123456789abcdef01234567')).body).toMatchObject({ status: false, message: 'User not found' });
  });
});

describe('roles and the rights list, in the current app\'s keys', () => {
  test('the screens\' keys of a user: notifications for everyone, a report key with its document\'s read right, the inventory dashboard with dashboard_read', async () => {
    const lara = (await as('lara').get('/auth/currentUser')).body.data.permissions;
    expect(lara).toEqual(['deleteLogs_read', 'deletelogs_read', 'notification_read']);
    const dev = (await as('dev').get('/auth/currentUser')).body.data.permissions;
    expect(dev).toEqual(expect.arrayContaining(['artWork_read', 'artWorkReport_read', 'notification_read']));
    await owner.query(`update roles set permissions = '{dashboard_read}' where id = $1`, [role['Log Reader']]);
    expect((await as('lara').get('/auth/currentUser')).body.data.permissions).toEqual(expect.arrayContaining(['dashboard_read', 'inventoryDashboard_read']));
  });

  test('a role made with the current keys; saved back unchanged it keeps its rights exactly; a key taken off takes its rights', async () => {
    const made = await as('root').post('/role', { roleName: 'Stores Head', roleId: 9, permissions: ['grn_read', 'vendorRFQ_update'], status: 1 });
    expect(made.status).toBe(201);
    expect(made.body).toMatchObject({ message: 'Role created successfully', data: { roleName: 'Stores Head', status: 1 } });
    const id = made.body.data._id;
    expect(await rightsOf((await owner.query('select id from roles where name = $1', ['Stores Head'])).rows[0].id)).toEqual(['grn_read', 'rfq_quote', 'rfq_send']);
    // Buyer holds rfq_send only: shown as vendorRFQ_update; sent back as it was, rfq_quote is not added
    const buyer = (await as('root').get(`/role/${L(role.Buyer)}`)).body.data;
    expect(buyer).toMatchObject({ _id: L(role.Buyer), roleName: 'Buyer', permissions: ['user_pick', 'vendorRFQ_read', 'vendorRFQ_update'] });
    expect((await as('root').put(`/role/${L(role.Buyer)}`, { ...buyer })).body.message).toBe('Role updated successfully');
    expect(await rightsOf(role.Buyer)).toEqual(['rfq_read', 'rfq_send', 'user_pick']);
    await as('root').put(`/role/${L(role.Buyer)}`, { ...buyer, permissions: ['user_pick', 'vendorRFQ_read'] });
    expect(await rightsOf(role.Buyer)).toEqual(['rfq_read', 'user_pick']);
    // The Super Admin role shows every key; saved back unchanged it is fine, changed it is refused (the platform's rule)
    const sa = (await as('root').get(`/role/${L(role['Super Admin'])}`)).body.data;
    expect(sa.permissions).toEqual(allCurrentKeys());
    expect((await as('root').put(`/role/${sa._id}`, sa)).status).toBe(200);
    expect((await as('root').put(`/role/${sa._id}`, { ...sa, roleName: 'Boss' })).status).toBe(400);
    // The list, its Cancel, and the words for a missing name
    expect((await as('root').get('/role?status=all&limit=500')).body.data.data.map((r: { roleName: string }) => r.roleName)).toContain('Stores Head');
    expect((await as('root').put(`/role/${id}`, { status: 3, cancelReason: 'not used' })).body.data.status).toBe(0);
    expect((await as('root').get('/role/?status=deleted')).body.data.data.map((r: { _id: string }) => r._id)).toEqual([id]);
    expect((await as('root').post('/role', { permissions: [] })).body.message).toBe('Role name is required');
    expect((await as('bina').get('/role')).status).toBe(403);
  });

  test('the rights: the Permission list, one right, the forms\' modules; writes refused', async () => {
    const list = (await as('root').get('/permission/?search=materialRequisition&page=1&limit=5')).body.data;
    expect(list.data).toHaveLength(5);
    expect(list.data[0]).toMatchObject({ permissionValue: expect.stringMatching(/^materialRequisition_/), moduleName: 'materialRequisition', permissionCategory: 'inventory', status: 1 });
    const read = (await as('root').get(`/permission/${rightId('user_read')}`)).body.data;
    expect(read).toMatchObject({ _id: rightId('user_read'), permissionValue: 'user_read', moduleName: 'user', actionType: 'read', permissionCategory: 'general' });
    const all = (await as('root').get('/permission/all')).body;
    expect(all.message).toBe('All modules fetched successfully');
    expect(all.data.data.find((m: { value: string }) => m.value === 'user')).toMatchObject({ name: 'User', actions: expect.arrayContaining(['read', 'create', 'update']) });
    expect((await as('root').post('/permission', { permissionName: 'x' })).status).toBe(400);
    expect((await as('root').put(`/permission/${read._id}`, { description: read.description, status: 1 })).status).toBe(200);
    expect((await as('root').put(`/permission/${read._id}`, { status: 3 })).status).toBe(400);
    expect((await as('root').get('/permission/0123456789abcdef01234567')).body.message).toBe('Permission not found');
  });
});

describe('departments and designations', () => {
  test('create, dropdown, rename, Cancel and revoke, the duplicate and missing-name words', async () => {
    const made = await as('root').post('/designation', { name: 'Helper', status: 1 });
    expect(made.status).toBe(201);
    expect(made.body).toMatchObject({ message: 'Designation created successfully', data: { name: 'Helper', status: 1 } });
    const id = made.body.data._id;
    expect((await as('root').get('/designation/dropdown')).body).toMatchObject({ message: 'Designations fetched for dropdown', data: [{ _id: id, name: 'Helper', status: 1 }] });
    expect((await as('root').put(`/designation/${id}`, { ...made.body.data, name: 'Senior Helper' })).body.data.name).toBe('Senior Helper');
    expect((await as('root').put(`/designation/${id}`, { status: 3, cancelReason: 'merged' })).body.data.status).toBe(0);
    expect((await as('root').get('/designation/dropdown')).body.data).toEqual([]);
    expect((await as('root').get('/designation/dropdown?status=all')).body.data).toHaveLength(1);
    expect((await as('root').put(`/designation/${id}`, { status: 1, isRevoked: true })).body.data.status).toBe(1);
    const list = (await as('root').get('/designation/?sort=-updatedAt&status=all&page=1&limit=10')).body.data;
    expect(list.data[0]).toMatchObject({ _id: id, name: 'Senior Helper', createdAt: expect.any(String) });
    expect((await as('root').post('/department', { name: '' })).body).toMatchObject({ status: false, message: 'Department name is required' });
    await as('root').post('/department', { name: 'Stores' });
    expect((await as('root').post('/department', { name: 'stores' })).status).toBe(409);
    expect((await as('bina').get('/department/dropdown')).status).toBe(403);
  });
});

describe('audit logs', () => {
  test('the list in the current app\'s words, its modules and one change with before / after; your own changes only without audit_read', async () => {
    const dept = (await as('root').post('/department', { name: 'Stores' })).body.data;
    await as('root').put(`/department/${dept._id}`, { name: 'Main Stores', editReasons: 'renamed' });
    const list = (await as('root').get('/audit-logs?moduleName=Department&sort=-createdAt&status=all&page=1&limit=10')).body;
    expect(list.message).toBe('Audit logs retrieved successfully');
    expect(list.data.data.map((r: { action: string; moduleName: string }) => [r.action, r.moduleName])).toEqual([['UPDATE', 'Department'], ['CREATE', 'Department']]);
    const row = list.data.data[0];
    expect(row).toMatchObject({ _id: expect.stringMatching(HEX24), changedFields: ['name'], reason: 'renamed', userId: { _id: L(ids.root), name: 'Root Admin' }, documentId: dept._id });
    expect((await as('root').get('/audit-logs?action=CREATE&moduleName=Department')).body.data.data).toHaveLength(1);
    expect((await as('root').get('/audit-logs/modules')).body).toMatchObject({ message: 'Available modules retrieved successfully', data: expect.arrayContaining(['Department']) });
    const one = (await as('root').get(`/audit-logs/${row._id}`)).body;
    expect(one).toMatchObject({ message: 'Audit log retrieved successfully', data: { previousData: { name: 'Stores' }, newData: { name: 'Main Stores' } } });
    // Lara (deletelogs_read only): her own changes, none; asking for someone else's is refused
    expect((await as('lara').get('/audit-logs')).body.data.data).toEqual([]);
    expect((await as('lara').get(`/audit-logs?userId=${L(ids.root)}`)).status).toBe(403);
    expect((await as('lara').get(`/audit-logs/${row._id}`)).body).toMatchObject({ status: false, message: 'Audit log not found' });
    expect((await as('bina').get('/audit-logs')).body.message).toBe(NO_PERMISSION);
  });
});

describe('dashboard, reports and the small shared routes', () => {
  test('the dashboard\'s three calls in the current shapes', async () => {
    const counts = (await as('root').get('/dashboard/summary-counts')).body;
    expect(counts).toMatchObject({ status: true, message: 'Summary counts fetched successfully', data: { pendingItems: { orderReceived: 0 }, totalItems: { completedOrders: 0 } } });
    expect((await as('root').get('/dashboard/chart-stats')).body.data.artworkStats.labels).toEqual(['Pending', 'Approval Pending', 'Approved', 'Correction Required', 'Rejected']);
    expect((await as('root').get('/dashboard/process-approval-stats')).body.data.labels).toHaveLength(5);
    expect((await as('bina').get('/dashboard/summary-counts')).status).toBe(403);
  });

  test('Pending Qty, Product-Wise Progress, the Job Card track, Set to 0 and the downloads', async () => {
    const pending = (await as('root').get('/report-pending-qty/pending-qty?categoryIds=&paperTypeIds=&sort=-updatedAt&status=all&page=1&limit=10')).body;
    expect(pending).toEqual({ status: true, message: 'Pending quantity report fetched successfully', data: [], pagination: { total: 0, page: 1, limit: 10, totalPages: 0, hasNextPage: false, hasPrevPage: false } });
    const progress = (await as('root').get('/report-product-progress/list?limit=5')).body;
    expect(progress).toMatchObject({ status: true, message: 'Product-wise progress fetched successfully', data: [], summary: { total: 0, clients: [] }, pagination: { total: 0 } });
    expect((await as('root').get('/report-product-progress/job-card-track?id=0123456789abcdef01234567')).body.data).toMatchObject({ success: false, processes: [] });
    expect((await as('root').post('/report-pending-qty/set-pending-zero', { jobSheetId: '0123456789abcdef01234567', setToZeroReason: 'Testing' })).body).toMatchObject({ status: false, message: 'Job sheet not found.' });
    for (const path of ['/report-pending-qty/pending-qty-download?showClosedHistory=true', '/order-received-download/order-received?status=pending', '/report-artwork/artwork?status=all',
      '/report-foils/foils?status=complete', '/report-die-drawing/die-drawing?status=active&fromDate=2026-10-01&toDate=2026-10-31', '/report-jobcard/job-card?status=deleted']) {
      const res = await as('root').get(path);
      expect([path, res.status, res.headers['content-type']]).toEqual([path, 200, XLSX_MIME]);
    }
    expect((await as('bina').get('/report-artwork/artwork')).body.message).toBe(NO_PERMISSION);
  });

  test('the duplicate check on blur and the pincode lookup', async () => {
    const check = (body: object, name = 'root') => as(name).post('/custom-api/existingField', body);
    expect((await check({ collection: 'users', field: 'userName', value: 'BINA', objectId: '' })).body).toEqual({ status: false, message: 'userName already exists in users' });
    expect((await check({ collection: 'users', field: 'userName', value: 'bina', objectId: L(ids.bina) })).body.status).toBe(true);
    expect((await check({ collection: 'users', field: 'userName', value: 'nobody' })).body.status).toBe(true);
    // Without the collection's read right, nothing is looked up
    expect((await check({ collection: 'users', field: 'userName', value: 'root' }, 'bina')).body.status).toBe(true);
    expect((await check({ collection: 'users', field: 'userName' })).body).toMatchObject({ status: false, message: 'Missing required parameters: value' });
    // The pincode lookup (Het 2026-11-21): India Post's public service, faked here (no outside call from a test)
    const post = vi.spyOn(globalThis, 'fetch').mockImplementation(async (url) => {
      const pin = String(url).split('/').pop();
      if (pin === '110099') throw new Error('down');
      const body = pin === '380001'
        ? [{ Status: 'Success', PostOffice: [{ Name: 'Navrangpura', State: 'Gujarat', District: 'Ahmedabad' }, { Name: 'Ellisbridge', State: 'Gujarat', District: 'Ahmedabad' }] }]
        : [{ Status: 'Error', PostOffice: null }];
      return new Response(JSON.stringify(body), { headers: { 'content-type': 'application/json' } });
    });
    try {
      expect((await as('bina').get('/location/pincode/380001')).body).toEqual({ status: true, data: { found: true, pincode: '380001', state: 'Gujarat', district: 'Ahmedabad', cities: [{ id: 'Navrangpura', name: 'Navrangpura' }, { id: 'Ellisbridge', name: 'Ellisbridge' }], source: 'postalpincode' } });
      expect((await as('bina').get('/location/pincode/999999')).body.data).toMatchObject({ found: false, reason: 'not_found', pincode: '999999' });
      expect((await as('bina').get('/location/pincode/110099')).body.data).toMatchObject({ found: false, reason: 'error' });
      // Not a pincode: never asked
      const asked = post.mock.calls.length;
      expect((await as('bina').get('/location/pincode/12ab')).body.data).toMatchObject({ found: false, reason: 'not_found' });
      expect(post.mock.calls.length).toBe(asked);
    } finally {
      post.mockRestore();
    }
  });
});
