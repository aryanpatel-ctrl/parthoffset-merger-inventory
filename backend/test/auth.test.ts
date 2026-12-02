/**
 * Login and signed-in requests, with the current app's answer shapes, across two companies.
 */
import type { INestApplication } from '@nestjs/common';
import bcrypt from 'bcryptjs';
import { Pool } from 'pg';
import { afterAll, beforeAll, describe, expect, inject, test } from 'vitest';
import { startApp } from './helpers';

let app: INestApplication;
let http: Awaited<ReturnType<typeof startApp>>['http'];
let owner: Pool;

beforeAll(async () => {
  owner = new Pool({ connectionString: inject('ownerUrl') });
  await owner.query('truncate table user_roles, users, roles, tenants restart identity cascade');
  const hash = await bcrypt.hash('Demo@1234', 4);
  const t = await owner.query(`insert into tenants (code, name) values ('acme', 'Acme Cartons'), ('bravo', 'Bravo Packaging') returning id, code`);
  const [acme, bravo] = t.rows;
  const role = await owner.query(`insert into roles (tenant_id, name, permissions) values ($1, 'Store', '{materialRequisition_read}') returning id`, [acme.id]);
  const u = await owner.query(`insert into users (tenant_id, user_name, name, password_hash) values ($1, 'store', 'Ravi', $3), ($2, 'store', 'Bravo Store', $3) returning id, tenant_id`, [acme.id, bravo.id, hash]);
  await owner.query('insert into user_roles (tenant_id, user_id, role_id) values ($1, $2, $3)', [acme.id, u.rows[0].id, role.rows[0].id]);
  ({ app, http } = await startApp({ DEFAULT_TENANT_CODE: 'acme' }));
});

afterAll(async () => {
  await app.close();
  await owner.end();
});

describe('login', () => {
  test('answers like the current app: tokens at the top level', async () => {
    const res = await http().post('/admin/auth/login').send({ userName: 'store', password: 'Demo@1234' });
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ status: true, message: 'Login successful' });
    expect(typeof res.body.accessToken).toBe('string');
    expect(typeof res.body.refreshToken).toBe('string');
  });

  test('a wrong password and an unknown user get the same refusal', async () => {
    const wrong = await http().post('/admin/auth/login').send({ userName: 'store', password: 'nope' });
    const unknown = await http().post('/admin/auth/login').send({ userName: 'ghost', password: 'nope' });
    expect([wrong.status, unknown.status]).toEqual([401, 401]);
    expect(wrong.body).toEqual({ status: false, message: 'Invalid user name or password' });
    expect(unknown.body).toEqual(wrong.body);
  });

  test('the same user name in another company is another person', async () => {
    const res = await http().post('/admin/auth/login').send({ userName: 'store', password: 'Demo@1234', company: 'bravo' });
    const me = await http().get('/admin/auth/me').set('Authorization', `Bearer ${res.body.accessToken}`);
    expect(me.body.data).toMatchObject({ userName: 'store', name: 'Bravo Store', roles: [] });
  });
});

describe('signed-in requests', () => {
  test('the token gives the user, their roles and permissions', async () => {
    const { body } = await http().post('/admin/auth/login').send({ userName: 'store', password: 'Demo@1234' });
    const me = await http().get('/admin/auth/me').set('Authorization', `Bearer ${body.accessToken}`);
    expect(me.status).toBe(200);
    expect(me.body).toMatchObject({ status: true, data: { userName: 'store', name: 'Ravi', roles: ['Store'], permissions: ['materialRequisition_read'], superAdmin: false } });
  });

  test('no token, a forged token, or a refresh token used as access: refused', async () => {
    const { body } = await http().post('/admin/auth/login').send({ userName: 'store', password: 'Demo@1234' });
    expect((await http().get('/admin/auth/me')).status).toBe(401);
    expect((await http().get('/admin/auth/me').set('Authorization', 'Bearer abc.def.ghi')).body).toEqual({ status: false, message: 'Invalid token' });
    expect((await http().get('/admin/auth/me').set('Authorization', `Bearer ${body.refreshToken}`)).status).toBe(401);
  });

  test('a raised token version (logout, password change) ends older sessions', async () => {
    const { body } = await http().post('/admin/auth/login').send({ userName: 'store', password: 'Demo@1234' });
    await owner.query(`update users set token_version = token_version + 1 where user_name = 'store' and name = 'Ravi'`);
    const me = await http().get('/admin/auth/me').set('Authorization', `Bearer ${body.accessToken}`);
    expect(me.body).toEqual({ status: false, message: 'Session expired: sign in again' });
    await owner.query(`update users set token_version = token_version - 1 where user_name = 'store' and name = 'Ravi'`);
  });

  test('health is public; it names the database only to a call on the server itself', async () => {
    const res = await http().get('/health');
    expect(res.body).toMatchObject({ status: true, data: { db: { name: expect.stringMatching(/_test$/) } } });
    // Passed on by a proxy from outside: only that it is up
    const outside = await http().get('/health').set('X-Forwarded-For', '203.0.113.9');
    expect(outside.body).toEqual({ status: true, message: 'ParthOffset platform is healthy', data: {} });
  });
});
