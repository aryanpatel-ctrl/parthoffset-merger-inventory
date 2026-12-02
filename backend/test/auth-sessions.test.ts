/**
 * Signing in on the database, over HTTP: sessions (refresh replaces the refresh token, a copied one ends the session,
 * logout ends this device only, logout everywhere), the lock-out (failed logins per IP + user name, password links
 * per IP; the limits are settings), the first login with a temporary password, the forgotten password (one-time
 * hashed link to the mailer, the same answer whether or not the account exists), changing your own password, and
 * impersonation (its own right, never of someone with more rights, time-limited, recorded).
 */
import type { INestApplication } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import bcrypt from 'bcryptjs';
import { Pool } from 'pg';
import { afterAll, beforeAll, beforeEach, describe, expect, inject, test } from 'vitest';
import { startApp } from './helpers';

let app: INestApplication;
let http: Awaited<ReturnType<typeof startApp>>['http'];
let owner: Pool;
let tenantId: string;
let ids: Record<string, string>;
const PW = 'Demo@1234';

const login = (userName: string, password = PW, company?: string) => http().post('/admin/auth/login').send({ userName, password, ...(company ? { company } : {}) });
const tokenOf = async (userName: string, password = PW) => {
  const res = await login(userName, password);
  if (!res.body.accessToken) throw new Error(`login ${userName}: ${JSON.stringify(res.body)}`);
  return res.body as { accessToken: string; refreshToken: string };
};
const as = (token: string) => ({
  get: (path: string) => http().get(`/admin${path}`).set('Authorization', `Bearer ${token}`),
  post: (path: string, body: object = {}) => http().post(`/admin${path}`).set('Authorization', `Bearer ${token}`).send(body),
  patch: (path: string, body: object) => http().patch(`/admin${path}`).set('Authorization', `Bearer ${token}`).send(body),
  put: (path: string, body: object) => http().put(`/admin${path}`).set('Authorization', `Bearer ${token}`).send(body),
  del: (path: string) => http().delete(`/admin${path}`).set('Authorization', `Bearer ${token}`),
});
const me = (token: string) => as(token).get('/auth/me');
const linkEvents = async () => (await owner.query(`select payload from outbox_events where type = 'USER.password_reset' order by seq`)).rows.map((r) => r.payload);
const tokenFromLink = (linkPath: string) => linkPath.split('/').pop() as string;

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
  const [acme, bravo] = (await owner.query(`insert into tenants (code, name) values ('acme', 'Acme'), ('bravo', 'Bravo') returning id`)).rows;
  tenantId = acme.id;
  const hash = await bcrypt.hash(PW, 4);
  const r = (await owner.query(`insert into roles (tenant_id, name, permissions) values ($1, 'Super Admin', '{}'),
    ($1, 'Admin', '{user_read,user_create,user_update,user_impersonate,access_manage,stock_read,materialRequisition_read}'),
    ($1, 'Store', '{stock_read,materialRequisition_read}'), ($1, 'Buyer', '{rfq_read,rfq_create}') returning id, name`, [tenantId])).rows;
  await owner.query(`update roles set all_rights = true where tenant_id = $1 and name = 'Super Admin'`, [tenantId]);
  const u = (await owner.query(`insert into users (tenant_id, user_name, name, email, password_hash) values
    ($1, 'root', 'Root', 'patelaryan2707+root@gmail.com', $2), ($1, 'admin', 'Asha Admin', 'patelaryan2707+asha@gmail.com', $2), ($1, 'ravi', 'Ravi', 'patelaryan2707+ravi@gmail.com', $2),
    ($1, 'bina', 'Bina Buyer', 'patelaryan2707+bina@gmail.com', $2) returning id, user_name`, [tenantId, hash])).rows;
  ids = Object.fromEntries(u.map((x) => [x.user_name, x.id]));
  const role = Object.fromEntries(r.map((x) => [x.name, x.id]));
  await owner.query(`insert into user_roles (tenant_id, user_id, role_id) values ($1, $2, $3), ($1, $4, $5), ($1, $6, $7), ($1, $8, $9)`,
    [tenantId, ids.root, role['Super Admin'], ids.admin, role.Admin, ids.ravi, role.Store, ids.bina, role.Buyer]);
  await owner.query(`insert into users (tenant_id, user_name, name, email, password_hash) values ($1, 'ravi', 'Bravo Ravi', 'patelaryan2707+ravi@gmail.com', $2)`, [bravo.id, hash]);
});

describe('sessions', () => {
  test('a login is a session: refresh gives new tokens and replaces the refresh token; the old one used again ends the session', async () => {
    const first = await tokenOf('ravi');
    expect((await me(first.accessToken)).body.data).toMatchObject({ userName: 'ravi', impersonatedBy: null });
    const refreshed = await http().post('/admin/auth/refresh').send({ refreshToken: first.refreshToken });
    expect(refreshed.body).toMatchObject({ status: true, message: 'Token refreshed' });
    expect(refreshed.body.refreshToken).not.toBe(first.refreshToken);
    // The first access token still works (same session) until the copied refresh token shows up
    expect((await me(refreshed.body.accessToken)).status).toBe(200);
    const replay = await http().post('/admin/auth/refresh').send({ refreshToken: first.refreshToken });
    expect([replay.status, replay.body.message]).toEqual([401, 'Session expired: sign in again']);
    // Someone else had the session's tokens: all of them stop
    expect((await me(refreshed.body.accessToken)).body).toEqual({ status: false, message: 'Session expired: sign in again' });
    expect((await http().post('/admin/auth/refresh').send({ refreshToken: refreshed.body.refreshToken })).status).toBe(401);
    expect((await owner.query(`select revoked_reason from user_sessions where user_id = $1`, [ids.ravi])).rows).toEqual([{ revoked_reason: 'an earlier refresh token was used again' }]);
    // Nothing but a refresh token refreshes; an access token is never a refresh token
    expect((await http().post('/admin/auth/refresh').send({ refreshToken: first.accessToken })).body).toEqual({ status: false, message: 'Invalid token' });
    expect((await http().post('/admin/auth/refresh').send({ refreshToken: { $ne: 1 } })).status).toBe(401);
    expect((await me(first.refreshToken)).status).toBe(401);
  });

  test('logout ends this device only; logout everywhere ends them all; the list of sessions; ending one of them', async () => {
    const laptop = await tokenOf('ravi');
    const phone = await tokenOf('ravi');
    const sessions = (await as(laptop.accessToken).get('/auth/sessions')).body.data;
    expect(sessions.map((s: { current: boolean }) => s.current)).toEqual([false, true]);
    expect(sessions[0]).toMatchObject({ ip: expect.stringContaining('127.0.0.1'), impersonatedBy: null });
    expect((await as(laptop.accessToken).post('/auth/logout')).body).toEqual({ status: true, message: 'Logged out successfully' });
    expect((await me(laptop.accessToken)).status).toBe(401);
    expect((await http().post('/admin/auth/refresh').send({ refreshToken: laptop.refreshToken })).status).toBe(401);
    expect((await me(phone.accessToken)).status).toBe(200);

    const third = await tokenOf('ravi');
    const [other] = (await as(third.accessToken).get('/auth/sessions')).body.data.filter((s: { current: boolean }) => !s.current);
    expect((await as(third.accessToken).del(`/auth/sessions/${other.id}`)).body.message).toBe('Session ended');
    expect((await me(phone.accessToken)).status).toBe(401);
    // Someone else's session is not found
    const bina = await tokenOf('bina');
    const [binaSession] = (await as(bina.accessToken).get('/auth/sessions')).body.data;
    expect((await as(third.accessToken).del(`/auth/sessions/${binaSession.id}`)).body).toEqual({ status: false, message: 'Session not found' });

    await tokenOf('ravi');
    expect((await as(third.accessToken).post('/auth/logout-everywhere')).body).toEqual({ status: true, message: 'Signed out everywhere', data: { ended: 2 } });
    expect((await me(third.accessToken)).status).toBe(401);
    expect((await me(bina.accessToken)).status).toBe(200);
    expect((await tokenOf('ravi')).accessToken).toBeTruthy();
  });

  test('a session past its end, a deactivated user, an older token version: refused; a token signed without a session: refused', async () => {
    const t = await tokenOf('ravi');
    await owner.query(`update user_sessions set expires_at = now() - interval '1 second'`);
    expect((await me(t.accessToken)).body.message).toBe('Session expired: sign in again');
    expect((await http().post('/admin/auth/refresh').send({ refreshToken: t.refreshToken })).status).toBe(401);
    const forged = app.get(JwtService).sign({ sub: ids.ravi, tid: tenantId, tv: 1, typ: 'access' });
    expect((await me(forged)).body.message).toBe('Session expired: sign in again');
  });
});

describe('the lock-out', () => {
  test('failed logins per IP + user name, the limit and window are settings; a success adds nothing; the window passing lets in again', async () => {
    const root = (await tokenOf('root')).accessToken;
    expect((await as(root).put('/settings/auth.login_max_failures', { value: 3 })).body.data).toEqual({ value: 3, from: 'tenant' });
    expect((await as(root).put('/settings/auth.login_max_failures', { value: 0 })).status).toBe(422);
    await tokenOf('ravi');
    for (let i = 0; i < 3; i += 1) expect((await login('ravi', 'wrong')).status).toBe(401);
    const locked = await login('Ravi ', PW);
    expect([locked.status, locked.body]).toEqual([429, { status: false, message: 'Too many login attempts, please try again after 15 minutes.' }]);
    expect((await login('ravi', PW)).status).toBe(429);
    // Another user name from the same office IP is not locked out; an unknown name counts like a wrong password
    expect((await login('bina', PW)).status).toBe(200);
    for (let i = 0; i < 3; i += 1) await login('ghost', 'x');
    expect((await login('ghost', 'x')).status).toBe(429);
    // Another company's own counts
    expect((await login('ravi', PW, 'bravo')).status).toBe(200);
    await owner.query(`update auth_attempts set at = at - interval '16 minutes'`);
    expect((await login('ravi', PW)).status).toBe(200);
    expect((await owner.query(`select count(*)::int as n from auth_attempts where key like '%|ravi'`)).rows[0].n).toBe(3);
    await login('ravi', 'wrong');
    // Older attempts are let go as new ones are counted
    expect((await owner.query(`select count(*)::int as n from auth_attempts where key like '%|ravi'`)).rows[0].n).toBe(1);
  });

  test('plain text only; nothing about which user names exist', async () => {
    expect((await http().post('/admin/auth/login').send({ userName: { $ne: null }, password: PW })).body).toEqual({ status: false, message: 'User name and password must be plain text' });
    expect((await http().post('/admin/auth/login').send({ userName: 'ravi' })).body.message).toBe('User name and password are required');
    expect((await login('ravi', 'wrong')).body).toEqual((await login('nobody', 'wrong')).body);
    // An inactive account is told so, whatever the password (lead decision 2026-10-31, as the current app)
    await owner.query(`update users set status = 0 where id = $1`, [ids.bina]);
    expect((await login('bina')).body).toEqual({ status: false, message: 'Your account is inactive. Ask the administrator.' });
    expect((await login('bina', 'wrong')).status).toBe(403);
  });
});

describe('temporary passwords and the first login', () => {
  test('a user with a temporary password changes it first (the current app\'s flow), then is signed in', async () => {
    const root = (await tokenOf('root')).accessToken;
    const temp = (await as(root).post(`/users/${ids.ravi}/password`, {})).body.data.temporaryPassword;
    expect(temp).toHaveLength(12);
    const first = await login('ravi', temp);
    expect(first.body).toEqual({ status: true, requirePasswordChange: true, tempToken: expect.any(String), message: 'Password change required before continuing' });
    const { tempToken } = first.body;
    // The temporary token is no session
    expect((await me(tempToken)).body).toEqual({ status: false, message: 'Invalid token' });
    const change = (body: object) => http().post('/admin/auth/first-time-change-password').send({ tempToken, ...body });
    expect((await change({ currentPassword: 'nope', newPassword: 'Fresh#Pass1' })).body).toEqual({ status: false, message: 'Current password is incorrect' });
    expect((await change({ currentPassword: temp, newPassword: temp })).body.message).toBe('New password must be different from your temporary password');
    expect((await change({ currentPassword: temp, newPassword: 'short' })).body.message).toBe('The new password has at least 8 characters');
    expect((await change({ currentPassword: temp })).body.message).toBe('All fields are required');
    const done = await change({ currentPassword: temp, newPassword: 'Fresh#Pass1' });
    expect(done.body).toMatchObject({ status: true, message: 'Password updated successfully', accessToken: expect.any(String), refreshToken: expect.any(String) });
    expect((await me(done.body.accessToken)).body.data.userName).toBe('ravi');
    // Used: the temporary token and the temporary password are done
    expect((await change({ currentPassword: 'Fresh#Pass1', newPassword: 'Other#Pass2' })).body.message).toBe('Session expired. Please log in again.');
    expect((await login('ravi', temp)).status).toBe(401);
    expect((await login('ravi', 'Fresh#Pass1')).body).toMatchObject({ status: true, message: 'Login successful' });
    expect((await http().post('/admin/auth/first-time-change-password').send({ tempToken: 'x.y.z', currentPassword: 'a', newPassword: 'b' })).status).toBe(401);
  });

  test('wrong temporary passwords count towards the lock-out', async () => {
    const root = (await tokenOf('root')).accessToken;
    await as(root).put('/settings/auth.login_max_failures', { value: 2 });
    const temp = (await as(root).post(`/users/${ids.ravi}/password`, { password: 'Given#Temp1' })).body.data.temporaryPassword;
    expect(temp).toBe('Given#Temp1');
    const { tempToken } = (await login('ravi', temp)).body;
    for (let i = 0; i < 2; i += 1) await http().post('/admin/auth/first-time-change-password').send({ tempToken, currentPassword: 'bad', newPassword: 'Fresh#Pass1' });
    const locked = await http().post('/admin/auth/first-time-change-password').send({ tempToken, currentPassword: temp, newPassword: 'Fresh#Pass1' });
    expect([locked.status, locked.body.message]).toEqual([429, 'Too many password checks, please try again after 15 minutes.']);
  });
});

describe('the forgotten password', () => {
  test('the same answer whether or not the account exists; a one-time hashed link to the mailer; used once, ends the sessions', async () => {
    const before = await tokenOf('ravi');
    const ask = (email: unknown, company?: string) => http().post('/admin/auth/forgot-password').send({ email, ...(company ? { company } : {}) });
    const known = await ask('Patelaryan2707+Ravi@Gmail.Com');
    const unknown = await ask('patelaryan2707+nobody@gmail.com');
    expect(known.body).toEqual({ status: true, message: 'If the account exists, a reset email was sent' });
    expect(unknown.body).toEqual(known.body);
    expect((await ask('patelaryan2707+ravi@gmail.com', 'no-such-company')).body).toEqual(known.body);
    expect((await ask('')).body.message).toBe('Email is required');
    expect((await ask('not-an-email')).body.message).toBe('Enter a valid email address');
    // One event, for the account in this company only; the raw link only in it, its hash only in the database
    const events = await linkEvents();
    expect(events).toEqual([{ userId: ids.ravi, linkPath: expect.stringMatching(/^\/admin\/resetpassword\/acme\.[0-9a-f]{64}$/), expiresAt: expect.any(String), validMinutes: 60 }]);
    const raw = tokenFromLink(events[0].linkPath);
    expect((await owner.query(`select count(*)::int as n from password_tokens where token_hash = $1`, [raw])).rows[0].n).toBe(0);
    expect(new Date(events[0].expiresAt).getTime() - Date.now()).toBeGreaterThan(59 * 60000);

    const reset = (body: object) => http().post('/admin/auth/reset-password').send(body);
    expect((await reset({ token: raw, password: PW })).body.message).toBe('New password must be different from the current one');
    expect((await reset({ token: 'abc', password: 'x' })).body).toEqual({ status: false, message: 'Invalid reset token' });
    expect((await reset({ token: raw })).body.message).toBe('Token and password are required');
    expect((await reset({ token: raw, password: 'Reset#Pass1' })).body).toEqual({ status: true, message: 'Password updated successfully' });
    expect((await me(before.accessToken)).status).toBe(401);
    expect((await reset({ token: raw, password: 'Again#Pass2' })).body.message).toBe('Invalid reset token');
    expect((await login('ravi', 'Reset#Pass1')).body.message).toBe('Login successful');
  });

  test('a newer link withdraws the earlier one; an expired one says so; a deactivated user\'s link stops', async () => {
    const root = (await tokenOf('root')).accessToken;
    // More requests from this IP than the 5 an hour of the default
    await as(root).put('/settings/auth.reset_max_attempts', { value: 20 });
    await http().post('/admin/auth/forgot-password').send({ email: 'patelaryan2707+ravi@gmail.com' });
    await http().post('/admin/auth/forgot-password').send({ email: 'patelaryan2707+ravi@gmail.com' });
    const [older, newer] = (await linkEvents()).map((e) => tokenFromLink(e.linkPath));
    const reset = (token: string) => http().post('/admin/auth/reset-password').send({ token, password: 'Reset#Pass1' });
    expect((await reset(older)).body.message).toBe('Invalid reset token');
    await owner.query(`update password_tokens set expires_at = now() - interval '1 minute' where used_at is null and withdrawn_at is null`);
    expect((await reset(newer)).body.message).toBe('Reset token has expired');
    await http().post('/admin/auth/forgot-password').send({ email: 'patelaryan2707+ravi@gmail.com' });
    const third = tokenFromLink((await linkEvents())[2].linkPath);
    await as(root).post(`/users/${ids.ravi}/status`, { status: 0, reason: 'left' });
    expect((await reset(third)).body.message).toBe('Invalid reset token');
  });

  test('password links are counted per IP: the limit and window are settings', async () => {
    const root = (await tokenOf('root')).accessToken;
    await as(root).put('/settings/auth.reset_max_attempts', { value: 2 });
    expect((await http().post('/admin/auth/forgot-password').send({ email: 'patelaryan2707+a@gmail.com' })).status).toBe(200);
    expect((await http().post('/admin/auth/reset-password').send({ token: 'f'.repeat(64), password: 'Reset#Pass1' })).body.message).toBe('Invalid reset token');
    const third = await http().post('/admin/auth/forgot-password').send({ email: 'patelaryan2707+ravi@gmail.com' });
    expect([third.status, third.body.message]).toEqual([429, 'Too many password reset attempts, please try again after 1 hour.']);
    expect(await linkEvents()).toEqual([]);
  });
});

describe('your own password', () => {
  test('with the current one; different from it; every session ends, including this one', async () => {
    const t = await tokenOf('ravi');
    const other = await tokenOf('ravi');
    const change = (body: object) => as(t.accessToken).post('/auth/change-password', body);
    expect((await change({ currentPassword: 'wrong', newPassword: 'Fresh#Pass1' })).body).toEqual({ status: false, message: 'Current password is incorrect' });
    expect((await change({ currentPassword: PW, newPassword: PW })).body.message).toBe('New password must be different from the current one');
    expect((await change({ newPassword: 'Fresh#Pass1' })).body.message).toBe('Current password is required');
    expect((await change({ currentPassword: PW, newPassword: 'Fresh#Pass1' })).body).toEqual({ status: true, message: 'Password changed successfully: sign in again with the new one' });
    expect([(await me(t.accessToken)).status, (await me(other.accessToken)).status]).toEqual([401, 401]);
    expect((await login('ravi', 'Fresh#Pass1')).status).toBe(200);
    const changes = (await owner.query(`select changes, reason, user_id from change_log where doc_id = $1 order by seq`, [ids.ravi])).rows;
    expect(changes).toEqual([{ changes: [{ field: 'password', from: null, to: 'changed' }], reason: 'changed by the user', user_id: ids.ravi }]);
  });

  test('wrong current passwords count towards the lock-out', async () => {
    const root = (await tokenOf('root')).accessToken;
    await as(root).put('/settings/auth.login_max_failures', { value: 2 });
    const t = (await tokenOf('ravi')).accessToken;
    for (let i = 0; i < 2; i += 1) await as(t).post('/auth/change-password', { currentPassword: 'bad', newPassword: 'Fresh#Pass1' });
    expect((await as(t).post('/auth/change-password', { currentPassword: PW, newPassword: 'Fresh#Pass1' })).status).toBe(429);
  });
});

describe('impersonation', () => {
  test('with the right, of someone whose rights the administrator holds; time-limited; recorded; changes meanwhile name the administrator', async () => {
    const asha = (await tokenOf('admin')).accessToken;
    const start = await as(asha).post(`/auth/impersonate/${ids.ravi}`, { reason: 'Ravi cannot see his MRs' });
    expect(start.body).toMatchObject({
      status: true, message: 'Impersonating Ravi', token: expect.any(String),
      user: { id: ids.ravi, name: 'Ravi', userName: 'ravi', email: 'patelaryan2707+ravi@gmail.com', status: 1 },
      impersonatedBy: { id: ids.admin, name: 'Asha Admin', userName: 'admin' },
    });
    expect(start.body.refreshToken).toBeUndefined();
    expect(new Date(start.body.expiresAt).getTime() - Date.now()).toBeLessThanOrEqual(60 * 60000);
    const acting = start.body.token;
    expect((await me(acting)).body.data).toMatchObject({ userName: 'ravi', roles: ['Store'], impersonatedBy: { userId: ids.admin, name: 'Asha Admin' } });
    // The start is on Ravi's change log, by Asha
    expect((await owner.query(`select action, user_id, reason, changes->0->'to'->>'by' as by from change_log where doc_id = $1`, [ids.ravi])).rows)
      .toEqual([{ action: 'impersonate', user_id: ids.admin, reason: 'Ravi cannot see his MRs', by: 'admin' }]);
    // A change made while acting: Ravi's, made by Asha
    const root = (await tokenOf('root')).accessToken;
    await as(root).post('/departments', { name: 'Stores' });
    await owner.query(`update roles set permissions = permissions || '{department_create}' where name = 'Store'`);
    await owner.query(`update roles set permissions = permissions || '{department_create}' where name = 'Admin'`);
    const made = (await as(acting).post('/departments', { name: 'Dispatch' })).body.data;
    expect((await owner.query(`select user_id, impersonated_by from change_log where doc_id = $1`, [made.id])).rows).toEqual([{ user_id: ids.ravi, impersonated_by: ids.admin }]);
    // Changes outside the impersonation name nobody else
    expect((await owner.query(`select count(*)::int as n from change_log where impersonated_by is not null`)).rows[0].n).toBe(1);
    // Not from an impersonation, not your password, not "everywhere"
    expect((await as(acting).post(`/auth/impersonate/${ids.bina}`)).status).toBe(403);
    expect((await as(acting).post('/auth/change-password', { currentPassword: PW, newPassword: 'Fresh#Pass1' })).body.message).toBe('You are acting as Ravi: their password is theirs to change');
    expect((await as(acting).post('/auth/logout-everywhere')).status).toBe(403);
    // Ravi sees it among his sessions, by whom
    const ravi = (await tokenOf('ravi')).accessToken;
    expect((await as(ravi).get('/auth/sessions')).body.data.map((s: { impersonatedBy: string | null }) => s.impersonatedBy)).toEqual([null, 'Asha Admin']);
    // Logout ends it
    expect((await as(acting).post('/auth/logout')).status).toBe(200);
    expect((await me(acting)).status).toBe(401);
    expect((await owner.query(`select revoked_reason from user_sessions where impersonator_id = $1`, [ids.admin])).rows).toEqual([{ revoked_reason: 'impersonation ended' }]);
  });

  test('never a Super Admin, never someone with a right the administrator lacks, never yourself, never without the right', async () => {
    const asha = (await tokenOf('admin')).accessToken;
    expect((await as(asha).post(`/auth/impersonate/${ids.root}`)).body).toEqual({ status: false, message: 'Cannot impersonate a Super Admin' });
    expect((await as(asha).post(`/auth/impersonate/${ids.bina}`)).body).toEqual({ status: false, message: "You can't act as Bina Buyer: they hold rights you do not have yourself (rfq_read, rfq_create)" });
    expect((await as(asha).post(`/auth/impersonate/${ids.admin}`)).body.message).toBe('You are already signed in as yourself');
    expect((await as(asha).post('/auth/impersonate/7b0e2f0c-1111-4222-8333-944455556666')).body.message).toBe('User not found');
    const ravi = (await tokenOf('ravi')).accessToken;
    expect((await as(ravi).post(`/auth/impersonate/${ids.bina}`)).body.message).toBe('You do not have the right to do this (user_impersonate)');
    await owner.query(`update users set status = 0 where id = $1`, [ids.bina]);
    const root = (await tokenOf('root')).accessToken;
    expect((await as(root).post(`/auth/impersonate/${ids.bina}`)).body.message).toBe('Cannot impersonate an inactive user. Make the user active first.');
    // A Super Admin may act as anyone else
    expect((await as(root).post(`/auth/impersonate/${ids.admin}`)).body.status).toBe(true);
  });

  test('ends with its minutes (a setting), and when the administrator is deactivated or loses the right', async () => {
    const root = (await tokenOf('root')).accessToken;
    expect((await as(root).put('/settings/auth.impersonation_minutes', { value: 5 })).status).toBe(200);
    const asha = (await tokenOf('admin')).accessToken;
    const short = (await as(asha).post(`/auth/impersonate/${ids.ravi}`)).body;
    expect(new Date(short.expiresAt).getTime() - Date.now()).toBeLessThanOrEqual(5 * 60000);
    await owner.query(`update user_sessions set expires_at = now() - interval '1 second' where impersonator_id is not null`);
    expect((await me(short.token)).status).toBe(401);

    const second = (await as(asha).post(`/auth/impersonate/${ids.ravi}`)).body.token;
    await owner.query(`update roles set permissions = array_remove(permissions, 'user_impersonate') where name = 'Admin'`);
    expect((await me(second)).body).toEqual({ status: false, message: 'The impersonation has ended: sign in again' });
    await owner.query(`update roles set permissions = permissions || '{user_impersonate}' where name = 'Admin'`);
    expect((await me(second)).status).toBe(200);

    expect((await as(root).post(`/users/${ids.admin}/status`, { status: 0, reason: 'left' })).status).toBe(200);
    expect((await me(second)).status).toBe(401);
  });
});
