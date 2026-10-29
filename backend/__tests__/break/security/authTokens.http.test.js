/**
 * Security QA (break/security): authentication.
 *   1. token attacks on an inventory route: none, malformed, expired, other secret, alg "none", unknown / inactive /
 *      deleted user, tokenVersion bump, refresh token as access token
 *   2. where a token is accepted from (header, cookie; ?token= only on GET file downloads) and how URLs are logged
 *   3. login: user enumeration, non-string input, brute force (dev and production limiter), password oracle
 *   4. forgot-password / reset-password: operator injection in the email / token field (mail is mocked, nothing is sent)
 */
jest.mock('nodemailer', () => ({ createTransport: () => ({ sendMail: jest.fn(async () => ({ messageId: 'mock' })), verify: jest.fn(async () => true) }) }));
jest.mock('../../../utils/emailService', () => ({
  sendEmail: jest.fn(async () => ({ success: true })),
  sendWelcomeEmail: jest.fn(async () => ({ success: true })),
  // The team's forgot-password builds its message with it (since the merge)
  passwordResetEmail: jest.fn(({ resetUrl }) => ({ subject: 'Reset your password', html: `<a href="${resetUrl}">reset</a>`, text: resetUrl })),
}));

const jwt = require('jsonwebtoken');
const bcrypt = require('bcrypt');
const express = require('express');
const st = require('supertest');
const db = require('../../helpers/db');
const { makeUser, server } = require('../../helpers/http');
const { User } = require('../../../core/models');
const emailService = require('../../../utils/emailService');

beforeAll(db.connect);
afterAll(db.disconnect);

const PASSWORD = 'Secret@123';
const ROUTE = '/admin/inventory/material-requisition';
const get = (token, how = 'header') => {
  const r = st(server).get(how === 'query' ? `${ROUTE}?token=${encodeURIComponent(token)}` : ROUTE).set('Accept', 'application/json');
  if (how === 'header') r.set('Authorization', `Bearer ${token}`);
  if (how === 'cookie') r.set('Cookie', `accessToken=${token}`);
  return r;
};
const reader = async (name = 'Reader') => {
  const u = await makeUser({ name, permissions: ['materialRequisition_read'] });
  await User.updateOne({ _id: u._id }, { $set: { password: await bcrypt.hash(PASSWORD, 4) } });
  return u;
};
const b64 = (o) => Buffer.from(JSON.stringify(o)).toString('base64url');

describe('1. token attacks (every one must be 401)', () => {
  let u;
  beforeAll(async () => {
    u = await reader('TokenTarget');
  });

  test('baseline: the valid token works', async () => {
    expect((await get(u.token)).status).toBe(200);
  });

  test.each([
    ['no token', null],
    ['garbage', 'not-a-jwt'],
    ['empty bearer', ''],
  ])('%s → 401', async (label, token) => {
    const r = st(server).get(ROUTE);
    if (token !== null) r.set('Authorization', `Bearer ${token}`);
    expect((await r).status).toBe(401);
  });

  test('expired token → 401 "Token expired"', async () => {
    const t = jwt.sign({ id: u.id, tokenVersion: 1, exp: Math.floor(Date.now() / 1000) - 60 }, process.env.JWT_SECRET);
    const res = await get(t);
    expect({ status: res.status, message: res.body.message }).toEqual({ status: 401, message: 'Token expired' });
  });

  test('token signed with another secret (incl. the refresh secret) → 401', async () => {
    expect((await get(jwt.sign({ id: u.id, tokenVersion: 1 }, 'attacker-secret'))).status).toBe(401);
    expect((await get(jwt.sign({ id: u.id, tokenVersion: 1 }, process.env.REFRESH_TOKEN_SECRET))).status).toBe(401);
  });

  test('alg "none" (unsigned) token → 401', async () => {
    const t = `${b64({ alg: 'none', typ: 'JWT' })}.${b64({ id: u.id, tokenVersion: 1 })}.`;
    expect((await get(t)).status).toBe(401);
  });

  test('payload tampered (id swapped, signature kept) → 401', async () => {
    const other = await reader('TamperOther');
    const [h, , s] = u.token.split('.');
    const t = `${h}.${b64({ id: other.id, tokenVersion: 1, iat: Math.floor(Date.now() / 1000) })}.${s}`;
    expect((await get(t)).status).toBe(401);
  });

  test('a real refresh token (REFRESH secret, typ refresh) used as access token → 401', async () => {
    const refresh = jwt.sign({ id: u.id, tokenVersion: 1, typ: 'refresh' }, process.env.REFRESH_TOKEN_SECRET, { expiresIn: '7d' });
    expect((await get(refresh)).status).toBe(401);
  });

  test('token of a user that does not exist → 401', async () => {
    expect((await get(jwt.sign({ id: '0123456789abcdef01234567', tokenVersion: 1 }, process.env.JWT_SECRET))).status).toBe(401);
  });

  test('FIXED: a correctly signed token whose id is not an ObjectId is a 401 (no database cast error, no 500)', async () => {
    for (const id of ['abc', 'abcdefghijkl', { $ne: null }, 12345]) {
      const res = await get(jwt.sign({ id, tokenVersion: 1 }, process.env.JWT_SECRET)); // eslint-disable-line no-await-in-loop
      expect({ id, status: res.status }).toEqual({ id, status: 401 });
    }
    const imp = await get(jwt.sign({ id: u.id, tokenVersion: 1, impersonatedBy: 'abc', impersonatorTokenVersion: 1 }, process.env.JWT_SECRET));
    expect(imp.status).toBe(401);
  });

  test('inactive (status 0) and deleted (status 2) user → 401 on the next request', async () => {
    for (const status of [0, 2]) {
      const v = await reader(`Gone${status}`); // eslint-disable-line no-await-in-loop
      expect((await get(v.token)).status).toBe(200); // eslint-disable-line no-await-in-loop
      await User.updateOne({ _id: v._id }, { $set: { status } }); // eslint-disable-line no-await-in-loop
      expect((await get(v.token)).status).toBe(401); // eslint-disable-line no-await-in-loop
    }
  });

  test('tokenVersion bump (end sessions / password change) → old token 401', async () => {
    const v = await reader('Bumped');
    await User.updateOne({ _id: v._id }, { $inc: { tokenVersion: 1 } });
    expect((await get(v.token)).status).toBe(401);
  });

  test('impersonation token forged without impersonatorTokenVersion → 401', async () => {
    const t = jwt.sign({ id: u.id, tokenVersion: 1, impersonatedBy: '0123456789abcdef01234567' }, process.env.JWT_SECRET);
    expect((await get(t)).status).toBe(401);
  });
});

describe('2. where a token is accepted from', () => {
  test('FIXED: an access token in the URL query string (?token=) is refused on ordinary /admin routes', async () => {
    // URLs end up in logs, proxies and browser history: header or cookie only, except the GET file downloads
    const u = await reader('QueryToken');
    const res = await get(u.token, 'query');
    expect(res.status).toBe(401);
    expect((await get(u.token)).status).toBe(200);
    // Not on a POST either, even to a path that looks like a download
    const post = await st(server).post(`/admin/inventory/material-requisition?token=${encodeURIComponent(u.token)}`).send({});
    expect(post.status).toBe(401);
  });

  test('?token= is still read on GET file download routes (PDF / attachment download): past the login check', async () => {
    const u = await reader('QueryDownload');
    const fake = '0123456789abcdef01234567';
    const download = await st(server).get(`/admin/inventory/attachments/mr/${fake}/${fake}/download?token=${encodeURIComponent(u.token)}`);
    expect(download.status).not.toBe(401);
    const pdf = await st(server).get(`/admin/inventory/purchase-order/${fake}/pdf?token=${encodeURIComponent(u.token)}`);
    expect(pdf.status).not.toBe(401);
  });

  test('logged URLs hide ?token= values and supplier link tokens', () => {
    const { safeUrl } = require('../../../app'); // eslint-disable-line global-require
    expect(safeUrl('/admin/inventory/purchase-order/1/pdf?version=2&token=eyJabc.def.ghi')).toBe('/admin/inventory/purchase-order/1/pdf?version=2&token=[hidden]');
    expect(safeUrl('/x?token=a&b=1')).toBe('/x?token=[hidden]&b=1');
    expect(safeUrl(`/vendor-quote/api/${'Q'.repeat(43)}/quote`)).toBe('/vendor-quote/api/[hidden]/quote');
    expect(safeUrl(`/vendor-po/${'Q'.repeat(43)}`)).toBe('/vendor-po/[hidden]');
  });

  test('cookie token accepted (login sets it httpOnly, Secure, SameSite=Strict: no cross-site CSRF)', async () => {
    const u = await reader('CookieToken');
    expect((await get(u.token, 'cookie')).status).toBe(200);
    const login = await st(server).post('/admin/auth/login').send({ userName: u.user.userName, password: PASSWORD });
    const cookies = (login.headers['set-cookie'] || []).join(';');
    expect(cookies).toMatch(/accessToken=.*HttpOnly/i);
    expect(cookies).toMatch(/SameSite=Strict/i);
    expect(cookies).toMatch(/Secure/i);
  });
});

describe('3. login', () => {
  const login = (body) => st(server).post('/admin/auth/login').set('Accept', 'application/json').send(body);

  test('FIXED: no user enumeration: unknown user, deleted user and wrong password give the same answer', async () => {
    const u = await reader('Enum');
    const gone = await reader('EnumGone');
    await User.updateOne({ _id: gone._id }, { $set: { status: 2 } });
    const unknown = await login({ userName: 'no-such-user-xyz', password: 'x' });
    const wrong = await login({ userName: u.user.userName, password: 'wrong' });
    const deleted = await login({ userName: gone.user.userName, password: PASSWORD });
    const same = { s: 401, m: 'Invalid user name or password' };
    expect({ s: unknown.status, m: unknown.body.message }).toEqual(same);
    expect({ s: wrong.status, m: wrong.body.message }).toEqual(same);
    expect({ s: deleted.status, m: deleted.body.message }).toEqual(same);
  });

  test('FIXED: a non-string userName / password is a 400 without any internal error text', async () => {
    const asObject = await login({ userName: { $ne: null }, password: 'x' });
    expect(asObject.status).toBe(400);
    expect(asObject.body.error).toBeUndefined();
    expect(asObject.body.message).toBe('User name and password must be plain text');
    expect(asObject.body.accessToken).toBeUndefined();
    const u = await reader('PwObj');
    for (const body of [{ userName: u.user.userName, password: { $gt: '' } }, { userName: [u.user.userName], password: PASSWORD }, { userName: u.user.userName, password: 12345678 }, { userName: 'x'.repeat(300), password: PASSWORD }]) {
      const res = await login(body); // eslint-disable-line no-await-in-loop
      expect({ status: res.status, error: res.body.error, token: res.body.accessToken }).toEqual({ status: 400, error: undefined, token: undefined });
    }
  });

  test('regex characters in userName are escaped (".*" does not log in as anyone)', async () => {
    await reader('Regex');
    const res = await login({ userName: '.*', password: PASSWORD });
    expect(res.status).toBe(401);
    expect(res.body.accessToken).toBeUndefined();
  });

  test('brute force on the real app (dev/test limiter): 20 wrong passwords, no lockout; limit header shows 50 / 15 min', async () => {
    const u = await reader('Brute');
    const statuses = [];
    let limit = null;
    for (let i = 0; i < 20; i += 1) {
      const r = await login({ userName: u.user.userName, password: `guess-${i}` }); // eslint-disable-line no-await-in-loop
      statuses.push(r.status);
      limit = r.headers['ratelimit-limit'] || limit;
    }
    expect(new Set(statuses)).toEqual(new Set([401]));
    expect(String(limit)).toBe('50');
    // The right password still works after 20 failures: no account lockout (only the IP+name rate limit)
    expect((await login({ userName: u.user.userName, password: PASSWORD })).status).toBe(200);
  });

  describe('production login limiter (10 failed / 15 min per IP + typed name), on a small app with the real login handler', () => {
    let prodLimiter;
    let mini;
    beforeAll(() => {
      const before = process.env.NODE_ENV;
      jest.isolateModules(() => {
        process.env.NODE_ENV = 'production';
        prodLimiter = require('../../../middlewares/rateLimiter.middleware'); // eslint-disable-line global-require
      });
      process.env.NODE_ENV = before;
      const { login: loginHandler } = require('../../../modules/auth/controllers/auth.controller'); // eslint-disable-line global-require
      mini = express();
      mini.use(express.json());
      mini.post('/login', prodLimiter.authLimiter, loginHandler);
    });
    const tryLogin = (body) => st(mini).post('/login').send(body);

    test('11th wrong attempt for the same name is 429; the same account typed as its e-mail is a second bucket', async () => {
      const u = await reader('ProdBrute');
      const statuses = [];
      for (let i = 0; i < 11; i += 1) statuses.push((await tryLogin({ userName: u.user.userName, password: `g${i}` })).status); // eslint-disable-line no-await-in-loop
      expect(statuses.slice(0, 10)).toEqual(Array(10).fill(401));
      expect(statuses[10]).toBe(429);
      // Same account, typed as the e-mail (login matches userName OR email): a fresh 10 attempts
      const viaEmail = await tryLogin({ userName: u.user.email, password: 'g-email' });
      expect(viaEmail.status).toBe(401);
    });

    test('WEAKNESS (medium, depends on deployment): once limited, the REAL user from the same IP is locked out too', async () => {
      // Keyed by IP + name: on a host where every visitor shares one IP (Render without TRUST_PROXY: req.ip is the
      // proxy), 10 wrong guesses by anyone lock the real user out of login for 15 minutes.
      const u = await reader('Victim');
      for (let i = 0; i < 10; i += 1) await tryLogin({ userName: u.user.userName, password: `x${i}` }); // eslint-disable-line no-await-in-loop
      const real = await tryLogin({ userName: u.user.userName, password: PASSWORD });
      expect(real.status).toBe(429);
    });
  });

  test('FIXED: /auth/check-password is limited to 10 answers per 15 minutes per user + IP (no password oracle)', async () => {
    const u = await reader('Oracle');
    const check = (who, password) => st(server).post('/admin/auth/check-password').set('Authorization', `Bearer ${who.token}`).send({ password });
    const answers = [];
    for (let i = 0; i < 10; i += 1) answers.push((await check(u, `try-${i}`)).status); // eslint-disable-line no-await-in-loop
    expect(new Set(answers)).toEqual(new Set([200]));
    // 11th: refused, even with the right password, so it tells nothing
    const hit = await check(u, PASSWORD);
    expect(hit.status).toBe(429);
    expect(hit.body.isSame).toBeUndefined();
    // Another user from the same IP has his own allowance
    const other = await reader('OracleOther');
    const fresh = await check(other, PASSWORD);
    expect({ status: fresh.status, isSame: fresh.body.isSame }).toEqual({ status: 200, isSame: true });
    // Operator objects in the body: 400, never a query
    expect((await check(other, { $ne: null })).status).toBe(400);
    const tokenObj = await st(server).post('/admin/auth/check-password').send({ password: 'x', token: { $ne: null } });
    expect(tokenObj.status).toBe(400);
  });
});

describe('4. forgot-password', () => {
  beforeEach(() => emailService.sendEmail.mockClear());

  test('FIXED: operator injection in "email" is refused (400): no user picked, no mail, no reset token', async () => {
    const victim = await reader('ResetVictim');
    await User.updateMany({ _id: { $ne: victim._id } }, { $set: { email: null } });
    const res = await st(server).post('/admin/auth/forgot-password').send({ email: { $ne: null } });
    expect(res.status).toBe(400);
    expect(emailService.sendEmail).not.toHaveBeenCalled();
    expect((await User.findById(victim._id).lean()).resetToken).toBeFalsy();
  });

  test('FIXED: $regex in "email" is refused, and a known / unknown address get the same answer (no oracle)', async () => {
    const victim = await reader('RegexVictim');
    const prefix = victim.user.email.slice(0, 6);
    const hit = await st(server).post('/admin/auth/forgot-password').send({ email: { $regex: `^${prefix}` } });
    const miss = await st(server).post('/admin/auth/forgot-password').send({ email: { $regex: '^zzzz-no-one' } });
    expect([hit.status, miss.status]).toEqual([400, 400]);
    expect(hit.body.message).toBe(miss.body.message);
    // A plain known address (typed in another case, with spaces) and an unknown one: same 200 and message
    const known = await st(server).post('/admin/auth/forgot-password').send({ email: `  ${victim.user.email.toUpperCase()} ` });
    const unknown = await st(server).post('/admin/auth/forgot-password').send({ email: 'zzzz-no-one@test.local' });
    expect({ s: known.status, m: known.body.message }).toEqual({ s: 200, m: 'If the account exists, a reset email was sent' });
    expect({ s: unknown.status, m: unknown.body.message }).toEqual({ s: 200, m: 'If the account exists, a reset email was sent' });
    expect(emailService.sendEmail).toHaveBeenCalledTimes(1);
    expect(emailService.sendEmail.mock.calls[0][0].email).toBe(victim.user.email);
  });

  test('reset-password with a non-string or malformed token: 400, never a 500', async () => {
    for (const token of [{ $ne: null }, ['a'], 'not-hex']) {
      const res = await st(server).post('/admin/auth/reset-password').send({ token, password: 'New@12345' }); // eslint-disable-line no-await-in-loop
      expect({ token, status: res.status, error: res.body.error }).toEqual({ token, status: 400, error: undefined });
    }
  });
});
