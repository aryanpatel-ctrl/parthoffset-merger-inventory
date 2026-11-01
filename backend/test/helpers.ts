import type { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { inject } from 'vitest';
import { loadEnv } from '../src/config/env';
import { createApp } from '../src/main';

export const testEnv = (extra: Record<string, string> = {}) => loadEnv({
  NODE_ENV: 'test',
  DATABASE_URL: inject('databaseUrl'),
  JWT_SECRET: 'test-secret-that-is-at-least-32-characters-long',
  TEST_MODE: 'true',
  OUTBOX_POLL: 'false',
  ...extra,
});

/** The whole app on the test database, and requests against it */
export const startApp = async (extra: Record<string, string> = {}) => {
  const app: INestApplication = await createApp(testEnv(extra));
  await app.init();
  return { app, http: () => request(app.getHttpServer()) };
};
