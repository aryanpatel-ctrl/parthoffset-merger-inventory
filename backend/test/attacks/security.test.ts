/**
 * Tokens, bodies and headers (the current app's break/security authTokens, injection and payloads attacks the
 * platform's own auth tests do not already make):
 *   T1 a token with alg "none", one signed with another secret, one whose user id was swapped (signature kept), and
 *      the right token sent in the URL (?token=): 401
 *   T2 __proto__ / constructor.prototype in a JSON body: no pollution, no 5xx
 *   T3 a body above the limit (1 MB): 413, refused before any route
 *   T4 every answer: not cached, not framed, type not guessed, no referrer, no "Express" banner
 *   T5 behind the server's proxy (TRUST_PROXY=loopback): failed logins counted per caller's address, so someone
 *      guessing a user's password elsewhere does not lock the real user out
 */
import type { INestApplication } from '@nestjs/common';
import jwt from 'jsonwebtoken';
import { Pool } from 'pg';
import { afterAll, beforeAll, beforeEach, describe, expect, inject, test } from 'vitest';
import { buyingSetup, registerTestJob } from '../fixtures/purchasing';
import { startApp } from '../helpers';

let app: INestApplication;
let http: Awaited<ReturnType<typeof startApp>>['http'];
let owner: Pool;
let s: Awaited<ReturnType<typeof buyingSetup>>;

beforeAll(async () => {
  ({ app, http } = await startApp({ DEFAULT_TENANT_CODE: 'acme', TRUST_PROXY: 'loopback' }));
  owner = new Pool({ connectionString: inject('ownerUrl') });
  registerTestJob(app);
});
afterAll(async () => { await app.close(); await owner.end(); });
beforeEach(async () => { s = await buyingSetup(app, owner, http); });

const ME = '/admin/auth/me';
const b64 = (o: object) => Buffer.from(JSON.stringify(o)).toString('base64url');

describe('tokens', () => {
  test('T1 alg none, another secret, a swapped user id, and the token in the URL: 401', async () => {
    const real = s.t.users.ravi.token;
    expect((await http().get(ME).set('Authorization', `Bearer ${real}`)).status).toBe(200);
    const [, body] = real.split('.');
    const claims = JSON.parse(Buffer.from(body, 'base64url').toString());
    const none = `${b64({ alg: 'none', typ: 'JWT' })}.${b64(claims)}.`;
    const otherSecret = jwt.sign(claims, 'another-secret-that-is-at-least-32-characters', { algorithm: 'HS256', noTimestamp: true });
    const swapped = `${real.split('.')[0]}.${b64({ ...claims, sub: s.t.users.meena.id, id: s.t.users.meena.id })}.${real.split('.')[2]}`;
    for (const [name, token] of Object.entries({ none, otherSecret, swapped })) {
      expect((await http().get(ME).set('Authorization', `Bearer ${token}`)).status, name).toBe(401);
    }
    expect((await http().get(`${ME}?token=${real}`)).status).toBe(401);
    expect((await http().get(`${ME}?access_token=${real}`)).status).toBe(401);
  });
});

describe('bodies', () => {
  test('T2 __proto__ and constructor.prototype in a body: no pollution, no 5xx', async () => {
    const as = { Authorization: `Bearer ${s.t.users.ravi.token}` };
    const evil = '{"remarks":"x","__proto__":{"polluted":"yes","isAdmin":true},"constructor":{"prototype":{"polluted2":"yes"}},"lines":[{"__proto__":{"quantity":1}}]}';
    for (const path of ['/admin/material-requisitions', '/admin/auth/login', '/admin/purchase-orders', '/compat/admin/inventory/material-requisition']) {
      const res = await http().post(path).set(as).set('Content-Type', 'application/json').send(evil);
      expect(res.status, path).toBeLessThan(500);
    }
    expect(({} as Record<string, unknown>).polluted).toBeUndefined();
    expect(({} as Record<string, unknown>).polluted2).toBeUndefined();
    expect(({} as Record<string, unknown>).isAdmin).toBeUndefined();
  });

  test('T3 a body above 1 MB is refused (413) before any route; one just under is read', async () => {
    const as = { Authorization: `Bearer ${s.t.users.ravi.token}` };
    const big = await http().post('/admin/material-requisitions').set(as).send({ remarks: 'x'.repeat(1_100_000) });
    expect(big.status).toBe(413);
    expect(big.body).toMatchObject({ status: false });
    const fits = await http().post('/admin/material-requisitions').set(as).send({ remarks: 'x'.repeat(900_000) });
    expect(fits.status).not.toBe(413);
    expect(fits.status).toBeLessThan(500);
  });
});

describe('answers', () => {
  test('T4 not cached, not framed, type not guessed, no referrer, no "Express" banner', async () => {
    for (const res of [await http().get(ME).set('Authorization', `Bearer ${s.t.users.ravi.token}`), await http().get(ME), await http().post('/admin/auth/login').send({ userName: 'ravi', password: 'pw' })]) {
      expect(res.headers['cache-control']).toBe('no-store');
      expect(res.headers['x-content-type-options']).toBe('nosniff');
      expect(res.headers['x-frame-options']).toBe('DENY');
      expect(res.headers['referrer-policy']).toBe('no-referrer');
      expect(res.headers['x-powered-by']).toBeUndefined();
    }
  });

  test('T5 behind the proxy, failed logins count per caller: a guesser elsewhere locks only himself out', async () => {
    const login = (ip: string, password: string) => http().post('/admin/auth/login').set('X-Forwarded-For', ip).send({ userName: 'ravi', password });
    for (let i = 0; i < 10; i++) await login('203.0.113.7', 'wrong');
    expect((await login('203.0.113.7', 'pw')).status).toBe(429);
    // Ravi himself, from the factory
    const real = await login('198.51.100.20', 'pw');
    expect(real.status).toBe(200);
    expect(real.body.accessToken).toBeTruthy();
  });
});
