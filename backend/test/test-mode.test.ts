/**
 * The parity tests' control endpoints (test mode): reset gives a fresh company and two signed-in Super Admins.
 */
import type { INestApplication } from '@nestjs/common';
import { afterAll, beforeAll, expect, test } from 'vitest';
import { startApp } from './helpers';

let app: INestApplication;
let http: Awaited<ReturnType<typeof startApp>>['http'];

beforeAll(async () => { ({ app, http } = await startApp()); });
afterAll(async () => { await app.close(); });

test('reset → session with two Super Admins whose tokens work', async () => {
  const reset = await http().post('/__test/reset');
  expect(reset.status).toBe(200);
  const session = await http().get('/__test/session');
  expect(session.body.token).toBe(reset.body.token);
  for (const token of [reset.body.token, reset.body.approver.token]) {
    const me = await http().get('/admin/auth/me').set('Authorization', `Bearer ${token}`);
    expect(me.body.data).toMatchObject({ roles: ['Super Admin'], superAdmin: true });
  }
});

test('a second reset starts again from empty', async () => {
  await http().post('/__test/reset');
  const again = await http().post('/__test/reset');
  const me = await http().get('/admin/auth/me').set('Authorization', `Bearer ${again.body.token}`);
  expect(me.body.data.userName).toBe('e2e');
});

test('without test mode the endpoints do not exist', async () => {
  const off = await startApp({ TEST_MODE: 'false' });
  try {
    expect((await off.http().post('/__test/reset')).status).toBe(404);
  } finally {
    await off.app.close();
  }
});
