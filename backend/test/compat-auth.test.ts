/**
 * The compatibility layer's sign-in (src/compat/auth), over HTTP under /compat/admin: the current app's answers and
 * codes (main:backend/modules/auth/controllers/auth.controller.js) on the platform's sessions, the current user in its shape
 * (populated roles, permissions in its keys), the first login, logout, refresh, forgotten password, impersonation, and
 * the shell's notifications. The platform's own /admin API stays as it is.
 */
import type { INestApplication } from '@nestjs/common';
import bcrypt from 'bcryptjs';
import { Pool } from 'pg';
import { afterAll, beforeAll, beforeEach, describe, expect, inject, test } from 'vitest';
import { NO_PERMISSION } from '../src/compat/compat-http';
import { legacyId, movedUuid } from '../src/compat/compat-ids';
import { allCurrentKeys } from '../src/compat/rights-map';
import { startApp } from './helpers';

let app: INestApplication;
let http: Awaited<ReturnType<typeof startApp>>['http'];
let owner: Pool;
let tenantId: string;
let ids: Record<string, string>;
const PW = 'Demo@1234';
const BAD_LOGIN = 'Invalid user name or password';
/** A platform id as the compat layer answers it (24 hex) */
const L = (uuid: string) => legacyId(uuid) as string;

const login = (userName: unknown, password: unknown = PW) => http().post('/compat/admin/auth/login').send({ userName, password });
const tokenOf = async (userName: string, password = PW) => {
  const res = await login(userName, password);
  if (!res.body.accessToken) throw new Error(`login ${userName}: ${JSON.stringify(res.body)}`);
  return res.body as { accessToken: string; refreshToken: string };
};
const as = (token: string) => ({
  get: (path: string) => http().get(`/compat/admin${path}`).set('Authorization', `Bearer ${token}`),
  post: (path: string, body: object = {}) => http().post(`/compat/admin${path}`).set('Authorization', `Bearer ${token}`).send(body),
  patch: (path: string, body: object = {}) => http().patch(`/compat/admin${path}`).set('Authorization', `Bearer ${token}`).send(body),
});
const currentUser = (token: string) => as(token).get('/auth/currentUser');
const resetLinks = async () => (await owner.query(`select payload from outbox_events where type = 'USER.password_reset' order by seq`)).rows.map((r) => r.payload);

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
  const r = (await owner.query(`insert into roles (tenant_id, name, permissions) values ($1, 'Super Admin', '{}'),
    ($1, 'Buyer', '{rfq_read,rfq_send,rfq_quote,stock_read,materialRequisition_read,materialRequisition_approve,materialRequisition_approve_own}') returning id, name`, [tenantId])).rows;
  await owner.query(`update roles set all_rights = true where tenant_id = $1 and name = 'Super Admin'`, [tenantId]);
  const u = (await owner.query(`insert into users (tenant_id, user_name, name, email, password_hash) values
    ($1, 'root', 'Root', 'patelaryan2707+root@gmail.com', $2), ($1, 'bina', 'Bina Buyer', 'patelaryan2707+bina@gmail.com', $2),
    ($1, 'nobody', 'No Role', 'patelaryan2707+nobody@gmail.com', $2) returning id, user_name`, [tenantId, hash])).rows;
  ids = Object.fromEntries(u.map((x) => [x.user_name, x.id]));
  const role = Object.fromEntries(r.map((x) => [x.name, x.id]));
  await owner.query(`insert into user_roles (tenant_id, user_id, role_id) values ($1, $2, $3), ($1, $4, $5)`, [tenantId, ids.root, role['Super Admin'], ids.bina, role.Buyer]);
});

describe('login, as the current app answers it', () => {
  test('missing or non-text fields: 400 with its words and error code', async () => {
    expect((await login(undefined)).body).toEqual({ status: false, message: 'Username is required', errorCode: 'ERR_2001' });
    expect((await login('bina', '')).status).toBe(400);
    expect((await login('bina', '')).body.message).toBe('Password is required');
    expect((await login({ $ne: null }, 'x')).body).toMatchObject({ status: false, message: 'User name and password must be plain text' });
  });

  test('a wrong password and an unknown user: the same 401', async () => {
    const wrong = await login('bina', 'Wrong@1234');
    const unknown = await login('ghost', 'Wrong@1234');
    expect([wrong.status, unknown.status]).toEqual([401, 401]);
    expect(wrong.body).toEqual({ status: false, message: BAD_LOGIN, errorCode: 'ERR_1001' });
    expect(unknown.body).toEqual(wrong.body);
  });

  test('a login: the tokens at the top level, "Login successful"', async () => {
    const res = await login('bina');
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ accessToken: expect.any(String), refreshToken: expect.any(String), message: 'Login successful', status: true });
  });

  test('the platform\'s own /admin login answers as before', async () => {
    const res = await http().post('/admin/auth/login').send({ userName: 'bina' });
    expect(res.body).toEqual({ status: false, message: 'User name and password are required' });
  });
});

describe('the current user (GET /auth/currentUser)', () => {
  test('the user document: _id, roles populated with their rights, permissions in the current app\'s keys', async () => {
    const { accessToken } = await tokenOf('bina');
    const res = await currentUser(accessToken);
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ status: true, message: 'User found' });
    const user = res.body.data;
    expect(user).toMatchObject({ _id: L(ids.bina), id: L(ids.bina), name: 'Bina Buyer', userName: 'bina', email: 'patelaryan2707+bina@gmail.com', status: 1, isFirstLogin: false, department: null, designation: null });
    expect(user.roles).toHaveLength(1);
    expect(user.roles[0]).toMatchObject({ roleName: 'Buyer', status: 1 });
    expect(user.roles[0]._id).toBe(user.roles[0].id);
    const keys = ['inventoryStock_read', 'materialIssue_read', 'materialRequisition_approve', 'materialRequisition_approveOwn', 'materialRequisition_read', 'stockTransfer_read', 'vendorRFQ_read', 'vendorRFQ_update'];
    expect(user.roles[0].permissions).toEqual(keys);
    // Every signed-in user also holds the notifications' key (lead decision 2026-10-31: notifications need no right)
    expect(user.permissions).toEqual([...keys, 'notification_read'].sort());
    expect(user.permissions).not.toContain('rfq_read');
  });

  test('a Super Admin: its role by that name and every key', async () => {
    const { accessToken } = await tokenOf('root');
    const user = (await currentUser(accessToken)).body.data;
    expect(user.roles.map((r: { roleName: string }) => r.roleName)).toEqual(['Super Admin']);
    expect(user.permissions).toEqual(allCurrentKeys());
    expect(user.permissions).toEqual(expect.arrayContaining(['vendorRFQ_read', 'inventoryStock_read', 'user_read', 'dashboard_read']));
  });

  test('everyone\'s notifications: the key only for the right held for the whole tenant (as the server reads it)', async () => {
    const [{ id: companyId }] = (await owner.query(`insert into companies (tenant_id, code, name) values ($1, 'ACME', 'Acme') returning id`, [tenantId])).rows;
    const [{ id: roleId }] = (await owner.query(`insert into roles (tenant_id, name, permissions) values ($1, 'Inbox', '{notification_read_all,stock_read}') returning id`, [tenantId])).rows;
    await owner.query(`insert into user_roles (tenant_id, user_id, role_id, company_id) values ($1, $2, $3, $4)`, [tenantId, ids.nobody, roleId, companyId]);
    const scoped = (await currentUser((await tokenOf('nobody')).accessToken)).body.data;
    expect(scoped.permissions).toContain('inventoryStock_read');
    expect(scoped.permissions).not.toContain('notification_readAll');
    await owner.query(`update user_roles set company_id = null where user_id = $1`, [ids.nobody]);
    const wide = (await currentUser((await tokenOf('nobody')).accessToken)).body.data;
    expect(wide.permissions).toContain('notification_readAll');
  });

  test('a user with no role: signed in, no permission', async () => {
    const { accessToken } = await tokenOf('nobody');
    expect((await currentUser(accessToken)).body.data).toMatchObject({ roles: [], permissions: ['notification_read'] });
  });

  test('no token, a forged token: 401 in the current shape (the screens go back to sign-in)', async () => {
    expect((await http().get('/compat/admin/auth/currentUser')).body).toEqual({ status: false, message: 'Not signed in', errorCode: 'ERR_1001' });
    const forged = await http().get('/compat/admin/auth/currentUser').set('Authorization', 'Bearer abc.def.ghi');
    expect([forged.status, forged.body.message]).toEqual([401, 'Invalid token']);
  });
});

describe('logout and refresh', () => {
  test('logout ends this device\'s session: its token no longer works', async () => {
    const { accessToken } = await tokenOf('bina');
    const out = await as(accessToken).post('/auth/logout');
    expect([out.status, out.body]).toEqual([200, { status: true, message: 'Logged out successfully' }]);
    const after = await currentUser(accessToken);
    expect([after.status, after.body.message]).toEqual([401, 'Session expired: sign in again']);
  });

  test('refresh: new tokens, the refresh token replaced; the old one used again ends the session', async () => {
    const first = await tokenOf('bina');
    const refreshed = await http().post('/compat/admin/auth/refresh').send({ refreshToken: first.refreshToken });
    expect(refreshed.body).toEqual({ accessToken: expect.any(String), refreshToken: expect.any(String), message: 'Token refreshed', status: true });
    expect((await currentUser(refreshed.body.accessToken)).status).toBe(200);
    const again = await http().post('/compat/admin/auth/refresh').send({ refreshToken: first.refreshToken });
    expect([again.status, again.body.errorCode]).toEqual([401, 'ERR_1001']);
    expect((await currentUser(refreshed.body.accessToken)).status).toBe(401);
  });
});

describe('first login with a temporary password', () => {
  test('login asks for the change; same or wrong password refused with 400; the change signs in at once', async () => {
    const { accessToken: rootToken } = await tokenOf('root');
    const reset = await as(rootToken).post(`/user/${L(ids.bina)}/reset-password`);
    expect(reset.body).toMatchObject({ status: true, message: 'Password reset successfully', data: { newPassword: expect.any(String) } });
    const temporary = reset.body.data.newPassword as string;
    const first = await login('bina', temporary);
    expect(first.body).toEqual({ status: true, requirePasswordChange: true, tempToken: expect.any(String), message: 'Password change required before continuing' });
    const change = (body: object) => http().post('/compat/admin/auth/first-time-change-password').send({ tempToken: first.body.tempToken, ...body });
    expect((await change({ currentPassword: temporary })).body).toEqual({ status: false, message: 'All fields are required', errorCode: 'ERR_2001' });
    expect((await change({ currentPassword: 'Nope@1234', newPassword: 'Fresh@1234' })).body).toMatchObject({ status: false, message: 'Current password is incorrect' });
    const same = await change({ currentPassword: temporary, newPassword: temporary });
    expect([same.status, same.body.message]).toEqual([400, 'New password must be different from your temporary password']);
    const short = await change({ currentPassword: temporary, newPassword: 'Ab@1' });
    expect([short.status, short.body.message]).toEqual([400, 'The new password has at least 8 characters']);
    const done = await change({ currentPassword: temporary, newPassword: 'Fresh@1234' });
    expect(done.body).toEqual({ status: true, message: 'Password updated successfully', accessToken: expect.any(String), refreshToken: expect.any(String) });
    expect((await currentUser(done.body.accessToken)).body.data).toMatchObject({ userName: 'bina', isFirstLogin: false });
    expect((await login('bina', 'Fresh@1234')).body.message).toBe('Login successful');
    // The temporary token is spent
    const reuse = await change({ currentPassword: 'Fresh@1234', newPassword: 'Other@1234' });
    expect([reuse.status, reuse.body.message]).toEqual([401, 'Session expired. Please log in again.']);
  });

  test('a temporary password set by someone without the right: 403 in the current app\'s words; a MongoDB id: 404', async () => {
    const { accessToken } = await tokenOf('bina');
    const refused = await as(accessToken).post(`/user/${L(ids.nobody)}/reset-password`);
    expect([refused.status, refused.body.message, refused.body.errorCode]).toEqual([403, NO_PERMISSION, 'ERR_1004']);
    expect(refused.body.detail).toMatch(/user_update/);
    const { accessToken: rootToken } = await tokenOf('root');
    const mongo = await as(rootToken).post('/user/6ae5d121e65943b755e3d722/reset-password');
    expect([mongo.status, mongo.body.message]).toEqual([404, 'User not found']);
  });
});

describe('forgotten password', () => {
  test('the current app\'s answers: the email required; the same answer whether or not the account exists', async () => {
    expect((await http().post('/compat/admin/auth/forgot-password').send({})).body).toEqual({ status: false, message: 'Email is required', errorCode: 'ERR_2001' });
    expect((await http().post('/compat/admin/auth/forgot-password').send({ email: 'x' })).body.message).toBe('Enter a valid email address');
    const known = await http().post('/compat/admin/auth/forgot-password').send({ email: 'patelaryan2707+bina@gmail.com' });
    const unknown = await http().post('/compat/admin/auth/forgot-password').send({ email: 'patelaryan2707+ghost@gmail.com' });
    expect(known.body).toEqual({ status: true, message: 'If the account exists, a reset email was sent' });
    expect(unknown.body).toEqual(known.body);
  });

  test('reset with the link\'s token: a bad token 400, the same password 400, a new one signs in', async () => {
    await http().post('/compat/admin/auth/forgot-password').send({ email: 'patelaryan2707+bina@gmail.com' });
    const [link] = await resetLinks();
    const token = String(link.linkPath).split('/').pop();
    const reset = (body: object) => http().post('/compat/admin/auth/reset-password').send(body);
    expect((await reset({ token: 'abc', password: 'Fresh@1234' })).body).toEqual({ status: false, message: 'Invalid reset token', errorCode: 'ERR_2001' });
    expect((await reset({ token })).body.message).toBe('Token and password are required');
    const same = await reset({ token, password: PW });
    expect([same.status, same.body.message]).toEqual([400, 'New password must be different from the current one']);
    expect((await reset({ token, password: 'Fresh@1234' })).body).toEqual({ status: true, message: 'Password updated successfully' });
    expect((await login('bina', 'Fresh@1234')).body.message).toBe('Login successful');
  });
});

describe('impersonation', () => {
  test('the current app\'s answer: the token, the user in its shape, who impersonates', async () => {
    const { accessToken } = await tokenOf('root');
    const res = await as(accessToken).post(`/auth/impersonate/${L(ids.bina)}`);
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ status: true, message: 'Impersonating Bina Buyer', token: expect.any(String), impersonatedBy: { _id: L(ids.root), name: 'Root' } });
    expect(res.body.user).toMatchObject({ _id: L(ids.bina), userName: 'bina', roles: [{ roleName: 'Buyer' }] });
    expect(res.body.user.permissions).toContain('vendorRFQ_read');
    const asBina = (await currentUser(res.body.token)).body.data;
    expect(asBina).toMatchObject({ _id: L(ids.bina), impersonatedBy: { _id: L(ids.root), name: 'Root' } });
  });

  test('without the right: 403 in the current app\'s words; an unknown or MongoDB id: 404', async () => {
    const { accessToken } = await tokenOf('bina');
    const refused = await as(accessToken).post(`/auth/impersonate/${L(ids.nobody)}`);
    expect([refused.status, refused.body.message]).toEqual([403, NO_PERMISSION]);
    const { accessToken: rootToken } = await tokenOf('root');
    expect((await as(rootToken).post('/auth/impersonate/6ae5d121e65943b755e3d722')).body).toEqual({ status: false, message: 'Target user not found', errorCode: 'ERR_3001' });
    expect((await as(rootToken).post('/auth/impersonate/00000000-0000-4000-8000-000000000000')).status).toBe(404);
  });
});

describe('notifications (the app shell\'s bell)', () => {
  test('the list is a plain array (the shell reads data as one); mark read by a MongoDB id: 404', async () => {
    const { accessToken } = await tokenOf('bina');
    const list = await as(accessToken).get('/notification?unreadOnly=true');
    expect(list.body).toEqual({ status: true, message: 'Notifications fetched successfully', data: [] });
    expect((await as(accessToken).patch('/notification/6ae5d121e65943b755e3d722/read')).status).toBe(404);
    expect((await as(accessToken).patch('/notification/read-all')).body).toMatchObject({ status: true, message: 'All notifications marked as read' });
  });

  test('a notification in the current app\'s shape', async () => {
    await owner.query(`insert into notifications (tenant_id, user_id, event_id, event_type, kind, message, actor) values ($1, $2, gen_random_uuid(), 'TEST.event', 'System Notification', 'Hello Bina', 'System')`, [tenantId, ids.bina]);
    const { accessToken } = await tokenOf('bina');
    const [n] = (await as(accessToken).get('/notification?unreadOnly=true')).body.data;
    expect(n).toMatchObject({ type: 'System Notification', message: 'Hello Bina', isRead: false, createdBy: 'System', recipientUserId: { _id: L(ids.bina), name: 'Bina Buyer' }, artWorkId: null });
    expect(n._id).toMatch(/^[0-9a-f]{24}$/);
    expect(n._id).toBe(n.id);
    await as(accessToken).patch(`/notification/${n._id}/read`);
    expect((await as(accessToken).get('/notification?unreadOnly=true')).body.data).toEqual([]);
  });
});

describe('legacy ids: the screens\' 24-hex ids both ways', () => {
  test('a record moved from the current app (<its MongoDB _id> + 00000000) answers its MongoDB id, and is found by it', async () => {
    const mongo = '6ae5d121e65943b755e3d722';
    const hash = await bcrypt.hash(PW, 4);
    await owner.query(`insert into users (id, tenant_id, user_name, name, email, password_hash) values ($1, $2, 'moved', 'Moved User', 'patelaryan2707+moved@gmail.com', $3)`, [movedUuid(mongo), tenantId, hash]);
    const { accessToken } = await tokenOf('moved');
    expect((await currentUser(accessToken)).body.data).toMatchObject({ _id: mongo, id: mongo, userName: 'moved' });
    const { accessToken: rootToken } = await tokenOf('root');
    const res = await as(rootToken).post(`/auth/impersonate/${mongo}`);
    expect(res.body).toMatchObject({ status: true, message: 'Impersonating Moved User', user: { _id: mongo } });
    expect((await as(rootToken).post(`/user/${mongo}/reset-password`)).body.data.newPassword).toEqual(expect.any(String));
  });

  test('a new platform row answers the first 24 hex characters of its UUID; another company\'s legacy id is not found here', async () => {
    const { accessToken } = await tokenOf('root');
    const res = await as(accessToken).post(`/auth/impersonate/${L(ids.nobody)}`);
    expect(res.body.user._id).toBe(ids.nobody.replace(/-/g, '').slice(0, 24));
    const [other] = (await owner.query(`insert into tenants (code, name) values ('bravo', 'Bravo') returning id`)).rows;
    const [stranger] = (await owner.query(`insert into users (tenant_id, user_name, name, email, password_hash) values ($1, 'x', 'Stranger', 'patelaryan2707+stranger@gmail.com', 'x') returning id`, [other.id])).rows;
    const res2 = await as(accessToken).post(`/auth/impersonate/${L(stranger.id)}`);
    expect([res2.status, res2.body.message]).toEqual([404, 'Target user not found']);
  });
});
