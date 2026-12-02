/**
 * Users admin over HTTP, on the database: users (temporary password and welcome link, edits, deactivation, temporary
 * passwords set by an administrator, sessions), roles given by company / plant only by someone who holds their rights
 * there, roles from the catalogue of rights, the Super Admin kept, departments and designations, rights and tenant
 * isolation.
 */
import type { INestApplication } from '@nestjs/common';
import bcrypt from 'bcryptjs';
import { Pool } from 'pg';
import { afterAll, beforeAll, beforeEach, describe, expect, inject, test } from 'vitest';
import { OrgService } from '../src/core/org/org.service';
import { DbService } from '../src/db/db.service';
import { startApp } from './helpers';

let app: INestApplication;
let http: Awaited<ReturnType<typeof startApp>>['http'];
let owner: Pool;
let tenantId: string;
let bravoId: string;
let ids: Record<string, string>;
let role: Record<string, string>;
let org: { companyId: string; ahd: string; vap: string };
let t: Record<string, string>;
const PW = 'Demo@1234';
const NO_ID = '7b0e2f0c-1111-4222-8333-944455556666';

const login = (userName: string, password = PW, company?: string) => http().post('/admin/auth/login').send({ userName, password, ...(company ? { company } : {}) });
const tokenOf = async (userName: string, company?: string) => {
  const res = await login(userName, PW, company);
  if (!res.body.accessToken) throw new Error(`login ${userName}: ${JSON.stringify(res.body)}`);
  return res.body.accessToken as string;
};
const as = (token: string) => ({
  get: (path: string) => http().get(`/admin${path}`).set('Authorization', `Bearer ${token}`),
  post: (path: string, body: object = {}) => http().post(`/admin${path}`).set('Authorization', `Bearer ${token}`).send(body),
  patch: (path: string, body: object) => http().patch(`/admin${path}`).set('Authorization', `Bearer ${token}`).send(body),
  del: (path: string) => http().delete(`/admin${path}`).set('Authorization', `Bearer ${token}`),
});
const changesOf = async (docId: string) => (await owner.query(`select action, changes, reason from change_log where doc_id = $1 order by seq`, [docId])).rows
  .map((r) => [r.action, r.changes.map((c: { field: string }) => c.field), r.reason]);

const ADMIN_RIGHTS = ['user_read', 'user_create', 'user_update', 'access_manage', 'role_read', 'role_create', 'role_update', 'department_read', 'department_create',
  'department_update', 'designation_read', 'designation_create', 'designation_update', 'stock_read', 'materialRequisition_read'];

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
  [{ id: tenantId }, { id: bravoId }] = (await owner.query(`insert into tenants (code, name) values ('acme', 'Acme'), ('bravo', 'Bravo') returning id`)).rows;
  org = await app.get(DbService).inContext({ tenantId }, async (ctx) => {
    const o = app.get(OrgService);
    const c = await o.createCompany(ctx, { code: 'ACME', name: 'Acme Cartons' });
    const ahd = await o.createPlant(ctx, { companyId: c.id, code: 'AHD', name: 'Ahmedabad' });
    const vap = await o.createPlant(ctx, { companyId: c.id, code: 'VAP', name: 'Vapi' });
    return { companyId: c.id, ahd: ahd.id, vap: vap.id };
  });
  const hash = await bcrypt.hash(PW, 4);
  role = Object.fromEntries((await owner.query(`insert into roles (tenant_id, name, permissions) values ($1, 'Super Admin', '{}'), ($1, 'Admin', $2),
    ($1, 'Plant Admin', '{access_manage,user_read,role_read,role_update,stock_read,materialRequisition_read,department_create}'), ($1, 'Store', '{stock_read,materialRequisition_read}'),
    ($1, 'Buyer', '{rfq_read,rfq_create}'), ($1, 'HR', '{user_read,user_create}') returning id, name`, [tenantId, ADMIN_RIGHTS])).rows.map((r) => [r.name, r.id]));
  await owner.query('update roles set all_rights = true where id = $1', [role['Super Admin']]);
  ids = Object.fromEntries((await owner.query(`insert into users (tenant_id, user_name, name, email, password_hash) values
    ($1, 'root', 'Root', 'patelaryan2707+root@gmail.com', $2), ($1, 'admin', 'Asha Admin', 'patelaryan2707+asha@gmail.com', $2), ($1, 'plant', 'Pooja Plant', 'patelaryan2707+pooja@gmail.com', $2),
    ($1, 'ravi', 'Ravi', 'patelaryan2707+ravi@gmail.com', $2), ($1, 'bina', 'Bina Buyer', 'patelaryan2707+bina@gmail.com', $2), ($1, 'hr', 'Hema HR', 'patelaryan2707+hema@gmail.com', $2)
    returning id, user_name`, [tenantId, hash])).rows.map((r) => [r.user_name, r.id]));
  await owner.query(`insert into user_roles (tenant_id, user_id, role_id, company_id, plant_id) values
    ($1, $2, $3, null, null), ($1, $4, $5, null, null), ($1, $6, $7, $8, $9), ($1, $10, $11, null, null), ($1, $12, $13, null, null), ($1, $14, $15, null, null)`,
  [tenantId, ids.root, role['Super Admin'], ids.admin, role.Admin, ids.plant, role['Plant Admin'], org.companyId, org.ahd, ids.ravi, role.Store, ids.bina, role.Buyer, ids.hr, role.HR]);
  t = { root: await tokenOf('root'), admin: await tokenOf('admin'), plant: await tokenOf('plant'), ravi: await tokenOf('ravi'), hr: await tokenOf('hr') };
});

describe('users', () => {
  test('created with a temporary password (shown once), changed at the first login; a welcome link to the mailer; a user name made as the current app', async () => {
    const dept = (await as(t.admin).post('/departments', { name: 'Stores' })).body.data;
    const desig = (await as(t.admin).post('/designations', { name: 'Helper' })).body.data;
    const res = await as(t.admin).post('/users', { name: ' Shubh  Dave ', email: 'Patelaryan2707+Shubh@Gmail.Com', phone: '+91 98200 11111', departmentId: dept.id, designationId: desig.id });
    expect([res.status, res.body.message]).toEqual([201, 'User created']);
    const made = res.body.data;
    expect(made).toMatchObject({
      name: 'Shubh Dave', userName: expect.stringMatching(/^shubhdave_helper\d{3}$/), email: 'patelaryan2707+shubh@gmail.com', phone: '+91 98200 11111', status: 1,
      department: { id: dept.id, name: 'Stores' }, designation: { id: desig.id, name: 'Helper' }, roles: [], mustChangePassword: true, liveSessions: 0, lastLoginAt: null,
    });
    expect(made.temporaryPassword).toHaveLength(12);
    expect(JSON.stringify(made)).not.toMatch(/passwordHash|password_hash/);
    // The welcome link goes to the mailer (USER.welcome); never the password
    const events = (await owner.query(`select type, doc_id, payload from outbox_events where type like 'USER.%'`)).rows;
    expect(events).toEqual([{ type: 'USER.welcome', doc_id: made.id, payload: { userId: made.id, linkPath: expect.stringMatching(/^\/admin\/resetpassword\/acme\.[0-9a-f]{64}$/), expiresAt: expect.any(String), validMinutes: 72 * 60, byUserId: ids.admin } }]);
    expect(JSON.stringify(events)).not.toContain(made.temporaryPassword);
    expect(new Date(events[0].payload.expiresAt).getTime() - Date.now()).toBeGreaterThan(71 * 3600000);
    expect((await login(made.userName, made.temporaryPassword)).body.requirePasswordChange).toBe(true);
    // The welcome link sets the password, and then no change is asked
    await http().post('/admin/auth/reset-password').send({ token: events[0].payload.linkPath.split('/').pop(), password: 'Mine#Pass1' });
    expect((await login(made.userName, 'Mine#Pass1')).body.message).toBe('Login successful');
    expect(await changesOf(made.id)).toEqual([
      ['create', ['name', 'userName', 'email', 'phone', 'departmentId', 'designationId'], null],
      ['update', ['password'], 'set from the welcome link'],
    ]);
    // A user name and password given
    const given = (await as(t.admin).post('/users', { name: 'Meena', userName: 'meena.store', email: 'patelaryan2707+meena@gmail.com', password: 'Given#Pass1' })).body.data;
    expect([given.userName, given.temporaryPassword]).toEqual(['meena.store', 'Given#Pass1']);
  });

  test('refused in words: no email, a user name taken (case aside), a short password, an inactive or another company\'s department; roles need access_manage', async () => {
    const bad = async (body: object, token = t.admin) => (await as(token).post('/users', { name: 'X Y', email: 'patelaryan2707+x@gmail.com', ...body })).body.message;
    expect(await bad({ email: '' })).toBe('A user needs an email (their password links go to it)');
    expect(await bad({ email: 'x@' })).toBe('Not a valid email: x@');
    expect(await bad({ userName: 'RAVI' })).toBe('The user name ravi is already taken');
    expect(await bad({ userName: 'r v' })).toBe('A user name is 3 to 50 letters, digits, . _ - or @, without spaces ("r v")');
    expect(await bad({ password: 'short' })).toBe('The password has at least 8 characters');
    expect(await bad({ name: '' })).toBe('A user needs a name');
    expect(await bad({ phone: 'call me' })).toBe('Not a valid phone: call me');
    const dept = (await as(t.admin).post('/departments', { name: 'Old' })).body.data;
    await as(t.admin).post(`/departments/${dept.id}/status`, { status: 0 });
    expect(await bad({ departmentId: dept.id })).toBe('Department Old is inactive');
    const bravoDept = (await owner.query(`insert into departments (tenant_id, name) values ($1, 'Bravo Stores') returning id`, [bravoId])).rows[0].id;
    expect(await bad({ departmentId: bravoDept })).toBe('Department not found');
    expect(await bad({ departmentId: 'nope' })).toBe('Not a valid department id: nope');
    expect(await bad({ roles: [{ roleId: role.Store }] }, t.hr)).toBe('Giving roles needs the right access_manage');
    expect((await as(t.ravi).post('/users', { name: 'X', email: 'patelaryan2707+x@gmail.com' })).status).toBe(403);
    // Nothing was made by the refusals
    expect((await owner.query(`select count(*)::int as n from users where tenant_id = $1`, [tenantId])).rows[0].n).toBe(6);
  });

  test('the list: active by default, by text, department, designation, role; the current app\'s paging; read needs user_read', async () => {
    const dept = (await as(t.admin).post('/departments', { name: 'Purchase' })).body.data;
    await as(t.admin).patch(`/users/${ids.bina}`, { departmentId: dept.id });
    await as(t.root).post(`/users/${ids.hr}/status`, { status: 0, reason: 'left' });
    const names = async (q: string) => (await as(t.admin).get(`/users${q}`)).body.data.data.map((u: { userName: string }) => u.userName);
    expect(await names('')).toEqual(['admin', 'bina', 'plant', 'ravi', 'root']);
    expect(await names('?status=0')).toEqual(['hr']);
    expect(await names('?status=all&q=patelaryan2707%2B')).toHaveLength(6);
    expect(await names('?q=BUYER')).toEqual(['bina']);
    expect(await names(`?departmentId=${dept.id}`)).toEqual(['bina']);
    expect(await names(`?roleId=${role.Store}`)).toEqual(['ravi']);
    expect((await as(t.admin).get(`/users?roleId=${role.Store}`)).body.data.pagination.total).toBe(1);
    const page = (await as(t.admin).get('/users?limit=2&page=2')).body.data;
    expect(page.pagination).toEqual({ total: 5, page: 2, limit: 2, totalPages: 3, hasNextPage: true, hasPrevPage: true });
    expect(page.data[0]).toEqual({
      id: ids.plant, userName: 'plant', name: 'Pooja Plant', email: 'patelaryan2707+pooja@gmail.com', phone: null, status: 1, department: null, designation: null, roles: ['Plant Admin'], mustChangePassword: false,
      departmentId: null, designationId: null, roleIds: [role['Plant Admin']], createdAt: expect.any(String), updatedAt: expect.any(String),
    });
    // Each role's id next to its name, in the same order (the current screens show a user's roles by their ids)
    const bina = (await as(t.admin).get('/users?q=BUYER')).body.data.data[0];
    expect([bina.roles, bina.roleIds, bina.departmentId]).toEqual([['Buyer'], [role.Buyer], dept.id]);
    expect((await as(t.ravi).get('/users')).body).toEqual({ status: false, message: 'You do not have the right to do this (user_read)' });
    const one = (await as(t.admin).get(`/users/${ids.plant}`)).body.data;
    expect(one.roles).toEqual([expect.objectContaining({ role: 'Plant Admin', company: 'Acme Cartons', plant: 'Ahmedabad', plantId: org.ahd })]);
    expect(one.liveSessions).toBe(1);
    expect((await as(t.admin).get(`/users/${NO_ID}`)).body).toEqual({ status: false, message: 'User not found' });
  });

  test('edits with their reasons; a user name or email changed only by someone holding the user\'s rights; a link to the old address stops', async () => {
    const edited = await as(t.admin).patch(`/users/${ids.ravi}`, { name: 'Ravi Kumar', phone: '9820011111', reason: 'full name' });
    expect(edited.body.data).toMatchObject({ name: 'Ravi Kumar', phone: '9820011111' });
    expect(await changesOf(ids.ravi)).toEqual([['update', ['name', 'phone'], 'full name']]);
    expect((await as(t.admin).patch(`/users/${ids.root}`, { email: 'patelaryan2707+mine@gmail.com' })).body)
      .toEqual({ status: false, message: "You can't change the user name or email of Root: they hold rights you do not have yourself (every right (Super Admin))" });
    expect((await as(t.admin).patch(`/users/${ids.bina}`, { userName: 'bina2' })).body.message).toBe("You can't change the user name or email of Bina Buyer: they hold rights you do not have yourself (rfq_read, rfq_create)");
    expect((await as(t.admin).patch(`/users/${ids.root}`, { phone: '9820022222' })).body.data.phone).toBe('9820022222');
    expect((await as(t.admin).patch(`/users/${ids.ravi}`, { userName: 'Admin' })).body.message).toBe('The user name admin is already taken');
    // Your own email, and a user whose rights you hold
    expect((await as(t.admin).patch(`/users/${ids.admin}`, { email: 'patelaryan2707+asha.new@gmail.com' })).status).toBe(200);
    await http().post('/admin/auth/forgot-password').send({ email: 'patelaryan2707+ravi@gmail.com' });
    expect((await as(t.admin).patch(`/users/${ids.ravi}`, { email: 'patelaryan2707+ravi.k@gmail.com', userName: 'ravi.k' })).body.data).toMatchObject({ email: 'patelaryan2707+ravi.k@gmail.com', userName: 'ravi.k' });
    expect((await owner.query(`select count(*)::int as n from password_tokens where user_id = $1 and withdrawn_at is null`, [ids.ravi])).rows[0].n).toBe(0);
    expect((await login('ravi.k')).status).toBe(200);
    // Nothing changed: nothing recorded
    const before = (await changesOf(ids.ravi)).length;
    await as(t.admin).patch(`/users/${ids.ravi}`, { name: 'Ravi Kumar' });
    expect((await changesOf(ids.ravi)).length).toBe(before);
  });

  test('deactivated: every session ends at once, and stays ended when made active again; never yourself; only by someone holding the user\'s rights', async () => {
    const off = await as(t.admin).post(`/users/${ids.ravi}/status`, { status: 0, reason: 'left the company' });
    expect([off.body.message, off.body.data.status]).toEqual(['User status changed', 0]);
    expect((await as(t.ravi).get('/auth/me')).status).toBe(401);
    // An inactive account is told so (as the current app), whatever the password
    expect((await login('ravi')).body).toEqual({ status: false, message: 'Your account is inactive. Ask the administrator.' });
    expect((await login('ravi')).status).toBe(403);
    await as(t.admin).post(`/users/${ids.ravi}/status`, { status: 1 });
    expect((await as(t.ravi).get('/auth/me')).status).toBe(401);
    expect((await login('ravi')).status).toBe(200);
    expect(await changesOf(ids.ravi)).toEqual([['update', ['status'], 'left the company'], ['update', ['status'], null]]);
    expect((await as(t.admin).post(`/users/${ids.admin}/status`, { status: 0 })).body.message).toBe("You can't deactivate yourself");
    expect((await as(t.admin).post(`/users/${ids.root}/status`, { status: 0 })).status).toBe(403);
    expect((await as(t.admin).post(`/users/${ids.ravi}/status`, { status: 2 })).body.message).toBe('Status is 1 (active) or 0 (inactive)');
    expect((await as(t.hr).post(`/users/${ids.ravi}/status`, { status: 0 })).status).toBe(403);
  });

  test('a temporary password set by an administrator: shown once, changed at the next login, sessions end; not a more powerful user\'s, not your own', async () => {
    const set = await as(t.admin).post(`/users/${ids.ravi}/password`, { reason: 'forgot it' });
    expect(set.body.message).toBe('Temporary password set: it is changed at the next login');
    const temp = set.body.data.temporaryPassword;
    expect((await as(t.ravi).get('/auth/me')).status).toBe(401);
    expect((await login('ravi', temp)).body.requirePasswordChange).toBe(true);
    expect((await as(t.admin).get(`/users/${ids.ravi}`)).body.data.mustChangePassword).toBe(true);
    expect(await changesOf(ids.ravi)).toEqual([['update', ['password'], 'forgot it']]);
    expect((await owner.query(`select changes from change_log where doc_id = $1`, [ids.ravi])).rows[0].changes).toEqual([{ field: 'password', from: null, to: 'temporary' }]);
    expect((await as(t.admin).post(`/users/${ids.root}/password`, {})).body.message).toBe("You can't set the password of Root: they hold rights you do not have yourself (every right (Super Admin))");
    expect((await as(t.admin).post(`/users/${ids.admin}/password`, {})).body.message).toBe('Change your own password with your current one (Change password)');
    expect((await as(t.root).post(`/users/${ids.admin}/password`, { password: 'x' })).body.message).toBe('The password has at least 8 characters');
    expect((await as(t.root).post(`/users/${ids.admin}/password`, {})).status).toBe(200);
  });

  test('sessions of a user: seen and ended by an administrator, recorded', async () => {
    await tokenOf('ravi');
    const sessions = (await as(t.admin).get(`/users/${ids.ravi}/sessions`)).body.data;
    expect(sessions).toHaveLength(2);
    expect(sessions[0]).toMatchObject({ current: false, impersonatedBy: null, userAgent: null, ip: expect.any(String) });
    expect((await as(t.admin).post(`/users/${ids.ravi}/end-sessions`, { reason: 'lost phone' })).body).toEqual({ status: true, message: 'Sessions ended', data: { ended: 2 } });
    expect((await as(t.ravi).get('/auth/me')).status).toBe(401);
    expect((await as(t.admin).get(`/users/${ids.ravi}/sessions`)).body.data).toEqual([]);
    expect(await changesOf(ids.ravi)).toEqual([['update', ['sessions'], 'lost phone']]);
    expect((await as(t.ravi).get(`/users/${ids.ravi}/sessions`)).status).toBe(401);
    // Not a more powerful user's (as their password or status): the Super Admin's sessions stay
    expect((await as(t.admin).post(`/users/${ids.root}/end-sessions`, {})).body.message).toBe("You can't end the sessions of Root: they hold rights you do not have yourself (every right (Super Admin))");
    expect((await as(t.root).get('/auth/me')).status).toBe(200);
  });
});

describe('roles given by company and plant', () => {
  test('a role is given only by someone who holds all its rights there; the Super Admin role only by a Super Admin; taken away, recorded', async () => {
    const give = (token: string, userId: string, body: object) => as(token).post(`/users/${userId}/roles`, body);
    const store = await give(t.admin, ids.bina, { roleId: role.Store, plantId: org.vap });
    expect([store.status, store.body.message]).toEqual([201, 'Role given']);
    expect(store.body.data.map((a: { role: string; plant: string | null; companyId: string | null }) => [a.role, a.plant, a.companyId])).toEqual([['Buyer', null, null], ['Store', 'Vapi', org.companyId]]);
    expect((await give(t.admin, ids.bina, { roleId: role.Store, plantId: org.vap })).body.message).toBe('The user already has Store there');
    expect((await give(t.admin, ids.ravi, { roleId: role.Buyer })).body.message).toBe("You can't give the role Buyer for the whole tenant: it has rights you do not have yourself there (rfq_read, rfq_create)");
    expect((await give(t.admin, ids.ravi, { roleId: role['Super Admin'] })).body.message).toBe("You can't give the role Super Admin for the whole tenant: it has rights you do not have yourself there (every right (Super Admin))");
    // The plant's admin: Store at their plant, not at another, not for the whole tenant
    expect((await give(t.plant, ids.bina, { roleId: role.Store, plantId: org.ahd })).status).toBe(201);
    expect((await give(t.plant, ids.hr, { roleId: role.Store, plantId: org.vap })).body.message).toBe("You can't give the role Store for that plant: it has rights you do not have yourself there (stock_read, materialRequisition_read)");
    expect((await give(t.plant, ids.hr, { roleId: role.Store, companyId: org.companyId })).body.message).toMatch(/^You can't give the role Store for that company/);
    // The core route checks the same
    expect((await as(t.admin).post('/access/assignments', { userId: ids.ravi, roleId: role.Buyer })).status).toBe(403);
    expect((await give(t.root, ids.ravi, { roleId: role.Buyer, plantId: org.ahd })).status).toBe(201);
    expect((await as(t.ravi).get('/auth/me')).body.data.permissions).toEqual(expect.arrayContaining(['rfq_read', 'stock_read']));
    expect((await give(t.root, ids.ravi, { roleId: NO_ID })).body.message).toBe('Role not found');
    expect((await give(t.root, ids.ravi, { roleId: role.Store, plantId: NO_ID })).body.message).toBe('Plant not found');
    expect((await give(t.ravi, ids.ravi, { roleId: role.Store })).status).toBe(403);
    // Taken away (other roles: by anyone who manages access)
    const [assignment] = (await as(t.admin).get(`/users/${ids.ravi}/roles`)).body.data.filter((a: { role: string }) => a.role === 'Buyer');
    const taken = await as(t.admin).del(`/users/${ids.ravi}/roles/${assignment.id}?reason=moved`);
    expect([taken.body.message, taken.body.data.map((a: { role: string }) => a.role)]).toEqual(['Role taken away', ['Store']]);
    expect((await as(t.admin).del(`/users/${ids.bina}/roles/${assignment.id}`)).body.message).toBe('Role assignment not found');
    expect(await changesOf(ids.ravi)).toEqual([['update', ['role'], null], ['update', ['role'], 'moved']]);
    // An inactive role is not given
    await as(t.root).post(`/roles/${role.HR}/status`, { status: 0 });
    expect((await give(t.root, ids.ravi, { roleId: role.HR })).body.message).toBe('The role HR is inactive: make it active before giving it');
  });

  test('the Super Admin: the tenant\'s last one keeps the role and stays active; only a Super Admin takes it away', async () => {
    const saOf = async (userId: string, token = t.root) => (await as(token).get(`/users/${userId}/roles`)).body.data.find((a: { role: string }) => a.role === 'Super Admin');
    const rootSa = await saOf(ids.root);
    expect((await as(t.admin).del(`/users/${ids.root}/roles/${rootSa.id}`)).body.message).toBe('Only a Super Admin for the whole tenant can take away the role Super Admin');
    expect((await as(t.root).del(`/users/${ids.root}/roles/${rootSa.id}`)).body).toEqual({ status: false, message: 'Root is the last Super Admin of the tenant: give the role to someone else first' });
    expect((await as(t.root).post(`/users/${ids.root}/status`, { status: 0 })).body.message).toBe("You can't deactivate yourself");
    // A second Super Admin: then either may go
    expect((await as(t.root).post(`/users/${ids.admin}/roles`, { roleId: role['Super Admin'] })).status).toBe(201);
    const asha = await tokenOf('admin');
    expect((await as(asha).post(`/users/${ids.root}/status`, { status: 0, reason: 'retired' })).status).toBe(200);
    const ashaSa = await saOf(ids.admin, asha);
    expect((await as(asha).del(`/users/${ids.admin}/roles/${ashaSa.id}`)).body.message).toBe('Asha Admin is the last Super Admin of the tenant: give the role to someone else first');
    // An inactive Super Admin does not count: making Root active again needs a Super Admin, and then Asha may step down
    await as(asha).post(`/users/${ids.root}/status`, { status: 1 });
    expect((await as(asha).del(`/users/${ids.admin}/roles/${ashaSa.id}`)).status).toBe(200);
    expect((await as(asha).get('/auth/me')).body.data.superAdmin).toBe(false);
  });
});

describe('roles', () => {
  test('rights from the catalogue only; added only by someone who holds them where the role is given; changes recorded', async () => {
    const made = await as(t.admin).post('/roles', { name: ' Stock  Viewer ', permissions: ['stock_read', 'stock_read'] });
    expect([made.status, made.body.data]).toEqual([201, expect.objectContaining({ name: 'Stock Viewer', permissions: ['stock_read'], status: 1, allRights: false, holders: [] })]);
    const bad = async (body: object, token = t.admin) => (await as(token).post('/roles', body)).body.message;
    expect(await bad({ name: 'stock viewer' })).toBe('Role Stock Viewer already exists');
    expect(await bad({ name: 'X', permissions: ['stock_fly'] })).toBe('Not a right the platform checks: stock_fly (the list: GET /admin/permissions)');
    expect(await bad({ name: 'X', permissions: ['*'] })).toBe('Every right ("*") comes only with the role named Super Admin');
    expect(await bad({ name: 'X', permissions: ['rfq_read'] })).toBe("You can't give rights you do not have yourself (rfq_read)");
    expect(await bad({ name: 'SuperAdmin' })).toBe('Only a Super Admin can make a role named Super Admin');
    expect(await bad({ name: 'super admin' })).toBe('Role Super Admin already exists');
    // The plant's admin holds stock_read at their plant only: not where Store is given (the whole tenant)
    expect((await as(t.plant).patch(`/roles/${role.Store}`, { permissions: ['stock_read', 'materialRequisition_read', 'department_create'] })).body.message)
      .toBe("You can't give rights you do not have yourself wherever the role is given (department_create)");
    const viewer = made.body.data.id;
    // Given to nobody yet: rights held anywhere are enough
    expect((await as(t.plant).patch(`/roles/${viewer}`, { permissions: ['stock_read', 'department_create'], reason: 'plant needs it' })).body.data.permissions).toEqual(['department_create', 'stock_read']);
    // Taking rights away needs nothing more
    expect((await as(t.plant).patch(`/roles/${role.Store}`, { permissions: ['stock_read'] })).body.data.permissions).toEqual(['stock_read']);
    expect(await changesOf(viewer)).toEqual([['create', ['name', 'permissions'], null], ['update', ['permissions'], 'plant needs it']]);
    const list = (await as(t.admin).get('/roles?q=a')).body.data.data.map((r: { name: string; holders: number }) => [r.name, r.holders]);
    expect(list).toEqual([['Admin', 1], ['Plant Admin', 1], ['Super Admin', 1]]);
    expect((await as(t.ravi).get('/roles')).status).toBe(403);
  });

  test('an inactive role gives nothing; made active again only by someone who holds its rights where it is given', async () => {
    await as(t.root).post(`/users/${ids.bina}/roles`, { roleId: role.Store, plantId: org.ahd });
    const bina = await tokenOf('bina');
    expect((await as(bina).get('/auth/me')).body.data.permissions).toContain('stock_read');
    expect((await as(t.admin).post(`/roles/${role.Store}/status`, { status: 0, reason: 'merged' })).body.data.status).toBe(0);
    expect((await as(bina).get('/auth/me')).body.data.permissions).not.toContain('stock_read');
    expect((await as(t.admin).get('/roles')).body.data.data.map((r: { name: string }) => r.name)).not.toContain('Store');
    expect((await as(t.admin).get('/roles?status=0')).body.data.data.map((r: { name: string }) => r.name)).toEqual(['Store']);
    // Store is given for the whole tenant (Ravi): the plant's admin can't bring it back
    expect((await as(t.plant).post(`/roles/${role.Store}/status`, { status: 1 })).status).toBe(403);
    expect((await as(t.admin).post(`/roles/${role.Store}/status`, { status: 1 })).body.data.status).toBe(1);
    expect((await as(bina).get('/auth/me')).body.data.permissions).toContain('stock_read');
  });

  test('the Super Admin role keeps its name, has no list and stays active', async () => {
    const sa = role['Super Admin'];
    const fixed = 'The Super Admin role holds every right: it keeps its name, its list of rights is not used, and it stays active';
    expect((await as(t.root).patch(`/roles/${sa}`, { name: 'Boss' })).body.message).toBe(fixed);
    expect((await as(t.root).patch(`/roles/${sa}`, { permissions: ['stock_read'] })).body.message).toBe(fixed);
    expect((await as(t.root).post(`/roles/${sa}/status`, { status: 0 })).body.message).toBe(fixed);
    expect((await as(t.root).patch(`/roles/${sa}`, { name: 'Super Admin' })).status).toBe(200);
    expect((await as(t.root).get(`/roles/${sa}`)).body.data).toMatchObject({ allRights: true, holders: [expect.objectContaining({ userName: 'root' })] });
    expect((await as(t.root).patch(`/roles/${role.Store}`, { name: 'Super  admin' })).body.message).toBe('Role Super Admin already exists');
  });

  test('every right comes from the role\'s all-rights flag, never its name (BACKEND-SHARED-17)', async () => {
    const sa = role['Super Admin'];
    // Spelled another way by a direct edit: still every right, still the Super Admin on sign-in
    await owner.query(`update roles set name = 'Super-Admin (owner)' where id = $1`, [sa]);
    const me = (await as(t.root).get('/auth/me')).body.data;
    expect([me.superAdmin, me.roles]).toEqual([true, ['Super-Admin (owner)']]);
    expect((await as(t.root).get('/users')).status).toBe(200);
    // A role that only has the name gives nothing more than its list; the company keeps one all-rights role
    await owner.query(`update roles set name = 'Super Admin', all_rights = false where id = $1`, [sa]);
    const after = (await as(t.root).get('/auth/me')).body.data;
    expect([after.superAdmin, after.permissions]).toEqual([false, []]);
    expect((await as(t.root).get('/users')).status).toBe(403);
    await owner.query('update roles set all_rights = true where id = $1', [sa]);
    const twice = await owner.query('update roles set all_rights = true where id = $1', [role.Store]).then(() => null, (e: Error) => e.message);
    expect(twice).toMatch(/roles_tenant_all_rights/);
  });

  test('the catalogue of rights for the role screens (role_read)', async () => {
    const res = await as(t.admin).get('/permissions');
    expect(res.body.data.map((m: { module: string }) => m.module)).toEqual(['Administration', 'Masters', 'Sales', 'Production', 'Inventory', 'Dispatch', 'Dashboard', 'Reports']);
    const inventory = res.body.data.find((m: { module: string }) => m.module === 'Inventory').rights;
    expect(inventory.find((r: { key: string }) => r.key === 'materialRequisition_approve_own')).toEqual({ key: 'materialRequisition_approve_own', module: 'Inventory', label: 'Review your own MRs', base: 'materialRequisition_approve' });
    expect((await as(t.ravi).get('/permissions')).status).toBe(403);
  });
});

describe('departments and designations', () => {
  test('one per name (spaces and case aside), edited and deactivated with reasons; an inactive one stays on its users, is not chosen again', async () => {
    const made = await as(t.admin).post('/departments', { name: ' Stores ' });
    expect([made.status, made.body.data]).toEqual([201, expect.objectContaining({ name: 'Stores', status: 1, activeUsers: 0 })]);
    expect((await as(t.admin).post('/departments', { name: 'STORES' })).body).toEqual({ status: false, message: 'Department Stores already exists' });
    expect((await as(t.admin).post('/departments', { name: '' })).body.message).toBe('A department needs a name');
    const id = made.body.data.id;
    await as(t.admin).patch(`/users/${ids.ravi}`, { departmentId: id });
    expect((await as(t.admin).patch(`/departments/${id}`, { name: 'Main Stores', reason: 'renamed' })).body.data).toMatchObject({ name: 'Main Stores', activeUsers: 1 });
    expect((await as(t.admin).post(`/departments/${id}/status`, { status: 0, reason: 'closed' })).body.data.status).toBe(0);
    expect((await as(t.admin).post('/departments', { name: 'main stores' })).body.message).toBe('Department Main Stores already exists (inactive: make it active again instead)');
    // Stays on Ravi (an edit of something else keeps it); not chosen for Bina
    expect((await as(t.admin).patch(`/users/${ids.ravi}`, { name: 'Ravi K' })).body.data.department).toMatchObject({ name: 'Main Stores', status: 0 });
    expect((await as(t.admin).patch(`/users/${ids.bina}`, { departmentId: id })).body.message).toBe('Department Main Stores is inactive');
    expect((await as(t.admin).get('/departments')).body.data.data).toEqual([]);
    expect((await as(t.admin).get('/departments?status=all')).body.data.data).toEqual([{ id, name: 'Main Stores', status: 0, activeUsers: 1, createdAt: expect.any(String), updatedAt: expect.any(String) }]);
    expect(await changesOf(id)).toEqual([['create', ['name'], null], ['update', ['name'], 'renamed'], ['update', ['status'], 'closed']]);
    expect((await as(t.ravi).get('/departments')).body.message).toBe('You do not have the right to do this (department_read)');
    expect((await as(t.plant).post('/departments', { name: 'Dispatch' })).status).toBe(201);
    expect((await as(t.plant).post(`/departments/${id}/status`, { status: 1 })).status).toBe(403);
  });

  test('designations the same', async () => {
    const d = (await as(t.admin).post('/designations', { name: 'Operator' })).body.data;
    expect((await as(t.admin).post('/designations', { name: 'operator' })).body.message).toBe('Designation Operator already exists');
    await as(t.admin).patch(`/users/${ids.ravi}`, { designationId: d.id });
    expect((await as(t.admin).get(`/designations/${d.id}`)).body.data).toMatchObject({ name: 'Operator', activeUsers: 1 });
    expect((await as(t.admin).get('/designations?q=oper')).body.data.data.map((x: { name: string }) => x.name)).toEqual(['Operator']);
    expect((await as(t.admin).patch(`/users/${ids.ravi}`, { designationId: null })).body.data.designation).toBeNull();
    expect((await as(t.ravi).post('/designations', { name: 'X' })).status).toBe(403);
    expect((await as(t.admin).get(`/designations/${NO_ID}`)).body.message).toBe('Designation not found');
  });
});

describe("a user's own rights on top of their roles (the current app's extra and revoked permissions)", () => {
  const put = (token: string, id: string, body: object) => http().put(`/admin/users/${id}/permissions`).set('Authorization', `Bearer ${token}`).send(body);
  const permsOf = async (token: string) => [...(await as(token).get('/auth/me')).body.data.permissions].sort();

  test('extra rights for the whole tenant, revoked ones taken from every role; at the next request; kept on the user and its change log', async () => {
    expect(await permsOf(t.ravi)).toEqual(['materialRequisition_read', 'stock_read']);
    const res = await put(t.admin, ids.ravi, { extraPermissions: ['department_create'], revokedPermissions: ['stock_read'], reason: 'covering for HR' });
    expect([res.status, res.body.message]).toEqual([200, 'User rights updated']);
    expect(res.body.data).toMatchObject({ extraPermissions: ['department_create'], revokedPermissions: ['stock_read'] });
    // The same token: rights are read at every request
    expect(await permsOf(t.ravi)).toEqual(['department_create', 'materialRequisition_read']);
    expect((await as(t.ravi).post('/departments', { name: 'Stores' })).status).toBe(201);
    expect((await as(t.ravi).get('/stock/balances')).body.message).toBe('You do not have the right to do this (stock_read)');
    expect((await changesOf(ids.ravi)).at(-1)).toEqual(['update', ['extraPermissions', 'revokedPermissions'], 'covering for HR']);
    expect((await as(t.admin).get(`/users/${ids.ravi}`)).body.data).toMatchObject({ extraPermissions: ['department_create'], revokedPermissions: ['stock_read'] });
    // A list left out stays; the same lists again change nothing
    expect((await put(t.admin, ids.ravi, { revokedPermissions: [] })).body.data).toMatchObject({ extraPermissions: ['department_create'], revokedPermissions: [] });
    const logged = (await changesOf(ids.ravi)).length;
    await put(t.admin, ids.ravi, { extraPermissions: ['department_create'] });
    expect((await changesOf(ids.ravi)).length).toBe(logged);
    // Extra and revoked: revoked wins, as the current app
    await put(t.admin, ids.ravi, { revokedPermissions: ['department_create'] });
    expect(await permsOf(t.ravi)).toEqual(['materialRequisition_read', 'stock_read']);
  });

  test('a right is given only by someone who holds it as far; taking rights away is not limited; never "*" or an unknown right', async () => {
    const extra = await put(t.admin, ids.ravi, { extraPermissions: ['rfq_read'] });
    expect([extra.status, extra.body.message]).toEqual([403, "You can't give rights you do not have yourself (rfq_read)"]);
    // The plant's administrator holds stock_read for Ahmedabad only: not as an extra right for the whole tenant
    expect((await put(t.plant, ids.bina, { extraPermissions: ['stock_read'] })).body.message).toBe("You can't give rights you do not have yourself (stock_read)");
    // ... but may take it away, and may not give it back where Ravi's role gives it (the whole tenant)
    expect((await put(t.plant, ids.ravi, { revokedPermissions: ['stock_read'] })).status).toBe(200);
    expect((await put(t.plant, ids.ravi, { revokedPermissions: [] })).body.message).toBe("You can't give rights you do not have yourself (stock_read)");
    expect((await put(t.admin, ids.ravi, { revokedPermissions: [] })).body.data.revokedPermissions).toEqual([]);
    expect((await put(t.admin, ids.ravi, { extraPermissions: ['stock_fly'] })).body.message).toBe('Not a right the platform checks: stock_fly (the list: GET /admin/permissions)');
    expect((await put(t.admin, ids.ravi, { extraPermissions: ['*'] })).body.message).toBe('Every right ("*") comes only with the role named Super Admin');
    expect((await put(t.admin, ids.ravi, { revokedPermissions: 'stock_read' })).body.message).toBe('Revoked rights are a list of right names');
    expect((await put(t.hr, ids.ravi, { revokedPermissions: ['stock_read'] })).body.message).toBe('You do not have the right to do this (access_manage)');
    expect((await put(t.admin, NO_ID, { revokedPermissions: [] })).status).toBe(404);
    // The Super Admin role's every right is never revoked
    expect((await put(t.admin, ids.root, { revokedPermissions: ['user_read'] })).status).toBe(200);
    expect((await as(t.root).get('/users')).status).toBe(200);
  });

  test('extra rights count wherever a person is compared: acting as them, changing their sign-in', async () => {
    // Asha may act as others through an extra right of her own
    await put(t.root, ids.admin, { extraPermissions: ['user_impersonate'] });
    expect((await as(t.admin).post(`/auth/impersonate/${ids.ravi}`)).status).toBe(200);
    await put(t.root, ids.ravi, { extraPermissions: ['rfq_read'] });
    // The Admin role lacks rfq_read: Asha can no longer act as Ravi or set his password
    expect((await as(t.admin).post(`/auth/impersonate/${ids.ravi}`)).body.message).toBe("You can't act as Ravi: they hold rights you do not have yourself (rfq_read)");
    expect((await as(t.admin).post(`/users/${ids.ravi}/password`, {})).body.message).toBe("You can't set the password of Ravi: they hold rights you do not have yourself (rfq_read)");
  });
});

describe("the user pickers on forms (user_pick; the current app's GET /admin/user/dropdown)", () => {
  test("the tenant's active users by name: id, name and user name only, never an email, phone, role or right; q and limit", async () => {
    await owner.query(`update roles set permissions = array_append(permissions, 'user_pick') where id = $1`, [role.Buyer]);
    const bina = await tokenOf('bina');
    // Not offered: a deactivated user, another company's
    await owner.query('update users set status = 0 where id = $1', [ids.hr]);
    await owner.query(`insert into users (tenant_id, user_name, name, email, password_hash) values ($1, 'boris', 'Boris of Bravo', 'hetnpatel2004+boris@gmail.com', 'x')`, [bravoId]);
    const all = await as(bina).get('/users/pick');
    expect([all.status, all.body.message]).toEqual([200, 'Users']);
    expect(all.body.data).toEqual([
      { id: ids.admin, name: 'Asha Admin', userName: 'admin' }, { id: ids.bina, name: 'Bina Buyer', userName: 'bina' },
      { id: ids.plant, name: 'Pooja Plant', userName: 'plant' }, { id: ids.ravi, name: 'Ravi', userName: 'ravi' }, { id: ids.root, name: 'Root', userName: 'root' },
    ]);
    expect(all.body.data.map((u: object) => Object.keys(u).sort().join())).toEqual(Array(5).fill('id,name,userName'));
    expect(JSON.stringify(all.body.data)).not.toContain('@');
    const names = async (query: string) => (await as(bina).get(`/users/pick${query}`)).body.data.map((u: { userName: string }) => u.userName);
    // Words of the name or the user name, any case; never the email (it is not shown); % and _ are letters
    expect(await names('?q=POOJA')).toEqual(['plant']);
    expect(await names('?q=bin')).toEqual(['bina']);
    expect(await names('?q=gmail')).toEqual([]);
    expect(await names('?q=%25')).toEqual([]);
    expect(await names('?q=hema')).toEqual([]);
    expect(await names('?limit=2')).toEqual(['admin', 'bina']);
    expect(await names('?limit=nonsense')).toHaveLength(5);
    // The right of its own: seeing users (user_read) is not it; a Super Admin holds it
    expect((await as(t.plant).get('/users/pick')).body).toEqual({ status: false, message: 'You do not have the right to do this (user_pick)' });
    expect((await as(t.ravi).get('/users/pick')).status).toBe(403);
    expect((await as(t.root).get('/users/pick')).body.data).toHaveLength(5);
  });

  test('by a right (owner decisions 2026-10-31: the designers by artWork_update, by assignment): active users given it somewhere by an active role or as their own extra right, less revoked, never through the Super Admin role alone; an unknown right refused', async () => {
    await owner.query(`update roles set permissions = array_append(permissions, 'user_pick') where id = $1`, [role.Buyer]);
    const bina = await tokenOf('bina');
    const hash = await bcrypt.hash(PW, 4);
    const [{ id: designer }, { id: oldDesigners }] = (await owner.query(`insert into roles (tenant_id, name, permissions, status) values
      ($1, 'Designer', '{artWork_update,artWork_read}', 1), ($1, 'Old designers', '{artWork_update}', 0) returning id`, [tenantId])).rows;
    const more = Object.fromEntries((await owner.query(`insert into users (tenant_id, user_name, name, email, password_hash, status) values
      ($1, 'dina', 'Dina Designer', 'patelaryan2707+dina@gmail.com', $2, 1), ($1, 'gone', 'Gita Gone', 'patelaryan2707+gita@gmail.com', $2, 0) returning id, user_name`, [tenantId, hash])).rows
      .map((r) => [r.user_name, r.id]));
    await owner.query(`insert into user_roles (tenant_id, user_id, role_id, company_id, plant_id) values
      ($1, $2, $3, $4, $5), ($1, $6, $3, null, null), ($1, $7, $3, null, null), ($1, $8, $9, null, null)`,
    [tenantId, more.dina, designer, org.companyId, org.vap, more.gone, ids.hr, ids.admin, oldDesigners]);
    // Dina: the Designer role at Vapi only (somewhere is enough); Ravi: his own extra right; Hema: the role, but the right
    // revoked; Pooja: extra and revoked (revoked wins); Gita: inactive; Asha: only an inactive role has it; Root: Super Admin
    // only (its every right is not an assignment of this one: SAP picks by the roles given, never by the superuser)
    await owner.query(`update users set extra_permissions = '{artWork_update}' where id = $1`, [ids.ravi]);
    await owner.query(`update users set revoked_permissions = '{artWork_update}' where id = $1`, [ids.hr]);
    await owner.query(`update users set extra_permissions = '{artWork_update}', revoked_permissions = '{artWork_update}' where id = $1`, [ids.plant]);
    // Another company's designer is never offered
    const [{ id: bravoRole }] = (await owner.query(`insert into roles (tenant_id, name, permissions) values ($1, 'Designer', '{artWork_update}') returning id`, [bravoId])).rows;
    const [{ id: boris }] = (await owner.query(`insert into users (tenant_id, user_name, name, email, password_hash) values ($1, 'boris', 'Boris of Bravo', 'hetnpatel2004+boris@gmail.com', 'x') returning id`, [bravoId])).rows;
    await owner.query('insert into user_roles (tenant_id, user_id, role_id) values ($1, $2, $3)', [bravoId, boris, bravoRole]);

    const designers = await as(bina).get('/users/pick?right=artWork_update');
    expect([designers.status, designers.body.data]).toEqual([200, [
      { id: more.dina, name: 'Dina Designer', userName: 'dina' }, { id: ids.ravi, name: 'Ravi', userName: 'ravi' },
    ]]);
    const names = async (query: string) => (await as(bina).get(`/users/pick${query}`)).body.data.map((u: { userName: string }) => u.userName);
    // With q and limit; spaces around the right; other rights; no right asked: everyone active (the Super Admin too)
    expect(await names('?right=artWork_update&q=ra')).toEqual(['ravi']);
    expect(await names('?right=artWork_update&limit=1')).toEqual(['dina']);
    expect(await names('?right=%20artWork_update%20')).toEqual(['dina', 'ravi']);
    expect(await names('?right=artWork_read')).toEqual(['dina', 'hr']);
    expect(await names('?right=rfq_create')).toEqual(['bina']);
    expect(await names('?right=user_read')).toEqual(['admin', 'hr', 'plant']);
    expect(await names('?right=')).toEqual(['admin', 'bina', 'dina', 'hr', 'plant', 'ravi', 'root']);
    // A Super Admin is listed once the right is given to them by another role or as their own; a revoked right still
    // keeps them off (the Super Admin role's every right stays theirs, but it is not an assignment of this one)
    await owner.query(`update users set extra_permissions = '{rfq_create}' where id = $1`, [ids.root]);
    await owner.query(`insert into user_roles (tenant_id, user_id, role_id, company_id, plant_id) values ($1, $2, $3, $4, $5)`, [tenantId, ids.root, designer, org.companyId, org.ahd]);
    expect(await names('?right=rfq_create')).toEqual(['bina', 'root']);
    expect(await names('?right=artWork_update')).toEqual(['dina', 'ravi', 'root']);
    await owner.query(`update users set revoked_permissions = '{artWork_update}' where id = $1`, [ids.root]);
    expect(await names('?right=artWork_update')).toEqual(['dina', 'ravi']);
    expect(await names('?right=artWork_read')).toEqual(['dina', 'hr', 'root']);
    // The Super Admin role gives none to the picker even when its list names the right (its rights are '*')
    await owner.query(`delete from user_roles where user_id = $1 and role_id = $2`, [ids.root, designer]);
    await owner.query(`update roles set permissions = '{artWork_read}' where id = $1`, [role['Super Admin']]);
    expect(await names('?right=artWork_read')).toEqual(['dina', 'hr']);
    // A right the platform does not check, or every right: refused
    for (const right of ['artWork_fly', '*', 'admin']) {
      const res = await as(bina).get(`/users/pick?right=${encodeURIComponent(right)}`);
      expect([right, res.status, res.body.message]).toEqual([right, 422, `Not a right the platform checks: ${right} (the list: GET /admin/permissions)`]);
    }
    // Still the picker's own right, still names only
    expect((await as(t.ravi).get('/users/pick?right=artWork_update')).body.message).toBe('You do not have the right to do this (user_pick)');
    expect(designers.body.data.map((u: object) => Object.keys(u).sort().join())).toEqual(Array(2).fill('id,name,userName'));
  });
});

describe('tenant isolation', () => {
  test("another company's users, roles and departments are not found; the same user name there is another person", async () => {
    const hash = await bcrypt.hash(PW, 4);
    const [bravoRoot] = (await owner.query(`insert into users (tenant_id, user_name, name, email, password_hash) values ($1, 'root', 'Bravo Root', 'hetnpatel2004+root@gmail.com', $2) returning id`, [bravoId, hash])).rows;
    const [bravoSa] = (await owner.query(`insert into roles (tenant_id, name, all_rights) values ($1, 'Super Admin', true) returning id`, [bravoId])).rows;
    await owner.query('insert into user_roles (tenant_id, user_id, role_id) values ($1, $2, $3)', [bravoId, bravoRoot.id, bravoSa.id]);
    const bravo = await tokenOf('root', 'bravo');
    expect((await as(bravo).get('/users')).body.data.data.map((u: { name: string }) => u.name)).toEqual(['Bravo Root']);
    expect((await as(bravo).get(`/users/${ids.ravi}`)).status).toBe(404);
    expect((await as(bravo).patch(`/users/${ids.ravi}`, { name: 'hacked' })).status).toBe(404);
    expect((await as(bravo).post(`/users/${ids.ravi}/status`, { status: 0 })).status).toBe(404);
    expect((await as(bravo).post(`/users/${bravoRoot.id}/roles`, { roleId: role.Store })).body.message).toBe('Role not found');
    expect((await as(bravo).get(`/roles/${role.Store}`)).status).toBe(404);
    expect((await as(bravo).get('/roles')).body.data.data.map((r: { name: string }) => r.name)).toEqual(['Super Admin']);
    const acmeDept = (await as(t.admin).post('/departments', { name: 'Stores' })).body.data;
    expect((await as(bravo).get(`/departments/${acmeDept.id}`)).status).toBe(404);
    expect((await as(bravo).post('/departments', { name: 'Stores' })).status).toBe(201);
    const made = (await as(bravo).post('/users', { name: 'Ravi of Bravo', userName: 'ravi', email: 'hetnpatel2004+ravi@gmail.com' })).body.data;
    expect(made.userName).toBe('ravi');
    expect((await as(bravo).post(`/auth/impersonate/${ids.ravi}`)).status).toBe(404);
    expect((await as(t.root).get('/users?status=all')).body.data.pagination.total).toBe(6);
  });
});
