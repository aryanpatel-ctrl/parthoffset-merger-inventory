/**
 * Login / session security through the HTTP API:
 *   - only an active user (status 1) logs in or acts; an inactive / deleted user is refused at once, token or not
 *   - every token carries tokenVersion; "end all sessions", password change / reset and deactivation end old tokens
 *   - a normal logout ends this device only
 *   - impersonation ends with either person's session or status; a refresh token is never an access token
 */
const jwt = require('jsonwebtoken');
const bcrypt = require('bcrypt');
const st = require('supertest');
const db = require('../helpers/db');
const { api, makeUser, server } = require('../helpers/http');
const { User, Role } = require('../../core/models');

beforeAll(db.connect);
afterAll(db.disconnect);

const PASSWORD = 'Secret@123';
const INACTIVE = 'Your account is inactive. Ask the administrator.';
const ENDED = 'Your session has ended. Please log in again.';

let admin;
beforeAll(async () => {
  admin = api(await makeUser({ name: 'Admin', superAdmin: true }));
});

/** An employee who can read MRs, with a real password */
const employee = async (name) => {
  const u = await makeUser({ name, permissions: ['materialRequisition_read'] });
  await User.updateOne({ _id: u._id }, { $set: { password: await bcrypt.hash(PASSWORD, 4) } });
  return u;
};
const login = (userName, password = PASSWORD) => st(server).post('/admin/auth/login').send({ userName, password });
const tokenOf = (res) => res.body?.accessToken || null;
/** An everyday request with a token (a list the employee may read) */
const act = (token) => api({ token }).get('/inventory/material-requisition');
const me = (token) => st(server).get('/admin/auth/currentUser').set('Authorization', `Bearer ${token}`);

describe('login', () => {
  test('an active user logs in; both tokens carry the current tokenVersion and work', async () => {
    const u = await employee('Active');
    const res = await login(u.user.userName);
    expect(res.status).toBe(200);
    expect(jwt.decode(res.body.accessToken)).toMatchObject({ id: u.id, tokenVersion: 1 });
    expect(jwt.decode(res.body.refreshToken)).toMatchObject({ id: u.id, tokenVersion: 1, typ: 'refresh' });
    expect((await act(res.body.accessToken)).status).toBe(200);
    expect((await me(res.body.accessToken)).status).toBe(200);
  });

  test('an inactive user is refused with the same answer whether the password is right or wrong', async () => {
    const u = await employee('Inactive');
    await User.updateOne({ _id: u._id }, { $set: { status: 0 } });
    const right = await login(u.user.userName);
    const wrong = await login(u.user.userName, 'Wrong@123');
    for (const res of [right, wrong]) expect({ status: res.status, message: res.body.message, token: tokenOf(res) }).toEqual({ status: 403, message: INACTIVE, token: null });
  });

  test('a deleted user is not found; an unknown status (not 1) counts as inactive', async () => {
    const gone = await employee('Deleted');
    await User.updateOne({ _id: gone._id }, { $set: { status: 2 } });
    const res = await login(gone.user.userName);
    // Same answer as an unknown user or a wrong password (no user enumeration)
    expect({ status: res.status, message: res.body.message, token: tokenOf(res) }).toEqual({ status: 401, message: 'Invalid user name or password', token: null });
    const odd = await employee('Odd');
    await User.updateOne({ _id: odd._id }, { $set: { status: 5 } });
    expect((await login(odd.user.userName)).status).toBe(403);
  });

  test('a user saved before tokenVersion existed: login stores 1, and "end sessions" then really ends the token', async () => {
    const u = await employee('Legacy');
    await User.collection.updateOne({ _id: u._id }, { $unset: { tokenVersion: '' } });
    const token = tokenOf(await login(u.user.userName));
    expect(jwt.decode(token).tokenVersion).toBe(1);
    expect((await User.collection.findOne({ _id: u._id })).tokenVersion).toBe(1);
    expect((await act(token)).status).toBe(200);
    expect((await admin.post(`/user/${u.id}/invalidate-sessions`)).status).toBe(200);
    expect((await act(token)).status).toBe(401);
  });
});

describe('a token he already holds', () => {
  test('made inactive / deleted on the Users page: refused on the next request (every route, currentUser too)', async () => {
    for (const how of ['inactive', 'deleted']) {
      const u = await employee(`Gone ${how}`); // eslint-disable-line no-await-in-loop
      const token = tokenOf(await login(u.user.userName)); // eslint-disable-line no-await-in-loop
      expect((await act(token)).status).toBe(200); // eslint-disable-line no-await-in-loop
      const done = how === 'inactive' ? await admin.patch(`/user/${u.id}`, { status: 0 }) : await admin.delete(`/user/${u.id}`); // eslint-disable-line no-await-in-loop
      expect(done.status).toBe(200);
      const res = await act(token); // eslint-disable-line no-await-in-loop
      expect({ how, status: res.status, message: res.body.message }).toEqual({ how, status: 401, message: INACTIVE });
      expect((await me(token)).status).toBe(401); // eslint-disable-line no-await-in-loop
    }
  });

  test('made active again: the old token stays ended, a new login works', async () => {
    const u = await employee('Back');
    const token = tokenOf(await login(u.user.userName));
    await admin.ok.patch(`/user/${u.id}`, { status: 0 });
    await admin.ok.patch(`/user/${u.id}`, { status: 1 });
    const res = await act(token);
    expect({ status: res.status, message: res.body.message }).toEqual({ status: 401, message: ENDED });
    expect((await act(tokenOf(await login(u.user.userName)))).status).toBe(200);
  });

  test('a token without tokenVersion (issued before this rule) is refused: log in once more', async () => {
    const u = await employee('Old token');
    const old = jwt.sign({ id: u.id }, process.env.JWT_SECRET, { expiresIn: '1h' });
    const res = await act(old);
    expect({ status: res.status, message: res.body.message }).toEqual({ status: 401, message: ENDED });
    expect((await me(old)).status).toBe(401);
  });

  test('a refresh token is never accepted as an access token, even with the same secret', async () => {
    const u = await employee('Refresh');
    const refresh = jwt.sign({ id: u.id, tokenVersion: 1, typ: 'refresh' }, process.env.JWT_SECRET, { expiresIn: '1h' });
    expect((await act(refresh)).status).toBe(401);
  });

  test('"end all sessions": every token of that user ends (all devices), other users untouched; parallel clicks all count', async () => {
    const u = await employee('Lost phone');
    const other = await employee('Colleague');
    const phone = tokenOf(await login(u.user.userName));
    const pc = tokenOf(await login(u.user.userName));
    const colleague = tokenOf(await login(other.user.userName));
    const clicks = await Promise.all([1, 2, 3].map(() => admin.post(`/user/${u.id}/invalidate-sessions`)));
    expect(clicks.map((r) => r.status)).toEqual([200, 200, 200]);
    expect((await User.findById(u._id).lean()).tokenVersion).toBe(4); // atomic +1 each, none lost
    expect([(await act(phone)).status, (await act(pc)).status, (await act(colleague)).status]).toEqual([401, 401, 200]);
    const again = tokenOf(await login(u.user.userName));
    expect(jwt.decode(again).tokenVersion).toBe(4);
    expect((await act(again)).status).toBe(200);
  });

  test('"end all sessions" on a user who does not exist: 404, clear message', async () => {
    const res = await admin.post('/user/0123456789abcdef01234567/invalidate-sessions');
    expect({ status: res.status, message: res.body.message }).toEqual({ status: 404, message: 'User not found' });
  });

  test('a password reset by the admin ends the old logins', async () => {
    const u = await employee('Reset');
    const token = tokenOf(await login(u.user.userName));
    expect((await admin.post(`/user/${u.id}/reset-password`)).status).toBe(200);
    expect((await act(token)).status).toBe(401);
  });

  test('normal logout ends this device only: cookies cleared, another device stays logged in', async () => {
    const u = await employee('Logout');
    const pc = tokenOf(await login(u.user.userName));
    const phone = tokenOf(await login(u.user.userName));
    const out = await st(server).post('/admin/auth/logout').set('Authorization', `Bearer ${pc}`);
    expect(out.status).toBe(200);
    expect((out.headers['set-cookie'] || []).join(';')).toMatch(/accessToken=;/);
    expect((await act(phone)).status).toBe(200);
  });
});

describe('impersonation', () => {
  let boss; let bossToken;
  beforeAll(async () => {
    // The impersonate gate needs the exact role name
    const role = await Role.create({ roleId: 999001, roleName: 'Super Admin', permissions: [], status: 1 });
    boss = await makeUser({ name: 'Boss' });
    await User.updateOne({ _id: boss._id }, { $set: { roles: [role._id], password: await bcrypt.hash(PASSWORD, 4) } });
  });
  const freshBoss = async () => {
    bossToken = tokenOf(await login(boss.user.userName));
    return bossToken;
  };
  const impersonate = async (target) => {
    const res = await st(server).post(`/admin/auth/impersonate/${target.id}`).set('Authorization', `Bearer ${bossToken}`);
    return { res, token: res.body.token };
  };

  test('the impersonation token carries both versions and works while both people are active', async () => {
    await freshBoss();
    const t = await employee('Target');
    const { res, token } = await impersonate(t);
    expect(res.status).toBe(200);
    expect(jwt.decode(token)).toMatchObject({ id: t.id, tokenVersion: 1, impersonatedBy: boss.id, impersonatorTokenVersion: expect.any(Number) });
    expect((await act(token)).status).toBe(200);
  });

  test('ends when the target is made inactive, or his sessions are ended', async () => {
    await freshBoss();
    const t1 = await employee('Target inactive');
    const a = await impersonate(t1);
    await admin.ok.patch(`/user/${t1.id}`, { status: 0 });
    expect((await act(a.token)).status).toBe(401);
    const t2 = await employee('Target ended');
    const b = await impersonate(t2);
    await admin.ok.post(`/user/${t2.id}/invalidate-sessions`);
    expect((await act(b.token)).status).toBe(401);
  });

  test('ends when the Super Admin ends his own sessions, is made inactive or loses Super Admin', async () => {
    const t = await employee('Target of boss');
    await freshBoss();
    const a = await impersonate(t);
    await admin.ok.post(`/user/${boss.id}/invalidate-sessions`);
    expect((await act(a.token)).status).toBe(401);

    await freshBoss();
    const b = await impersonate(t);
    expect((await act(b.token)).status).toBe(200);
    const roles = (await User.findById(boss._id).lean()).roles;
    await User.updateOne({ _id: boss._id }, { $set: { roles: [] } });
    expect((await act(b.token)).status).toBe(401);
    await User.updateOne({ _id: boss._id }, { $set: { roles } });
    expect((await act(b.token)).status).toBe(200);

    await User.updateOne({ _id: boss._id }, { $set: { status: 0 } });
    const res = await act(b.token);
    expect({ status: res.status, message: res.body.message }).toEqual({ status: 401, message: 'The impersonation has ended. Please log in again.' });
    await User.updateOne({ _id: boss._id }, { $set: { status: 1 } });
  });

  test('an inactive user cannot be impersonated (400, clear message)', async () => {
    await freshBoss();
    const t = await employee('Sleeping');
    await User.updateOne({ _id: t._id }, { $set: { status: 0 } });
    const { res } = await impersonate(t);
    expect({ status: res.status, token: res.body.token }).toEqual({ status: 400, token: undefined });
    expect(res.body.message).toMatch(/inactive/);
  });
});
