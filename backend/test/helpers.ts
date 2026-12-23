import type { INestApplication } from '@nestjs/common';
import { inflateSync } from 'node:zlib';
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
  // A Job Card's MR approved as it is made, as before (owner 2026-11-11: the review is the factory's default); the tests
  // of the review switch it on (extra, or the setting production.demand_review)
  JOB_DEMAND_REVIEW: 'false',
  JOB_DEMAND_BUTTON: 'false',
  ...extra,
});

/** The whole app on the test database, and requests against it */
export const startApp = async (extra: Record<string, string> = {}) => {
  const app: INestApplication = await createApp(testEnv(extra));
  await app.init();
  return { app, http: () => request(app.getHttpServer()) };
};

/**
 * The text drawn on a PDF's pages (pdf-lib writes standard-font text as hex strings, its content streams deflated).
 * Each stream is read by the /Length of its dictionary, not up to "endstream": deflated bytes may end in a line-break
 * byte, which a search for the line before "endstream" cuts off (the page then reads as empty on some days)
 */
export const pdfText = (pdf: Buffer): string => {
  const out: string[] = [];
  const raw = pdf.toString('latin1');
  const re = /(?<!end)stream\r?\n/g;
  for (let m = re.exec(raw); m; m = re.exec(raw)) {
    const start = m.index + m[0].length;
    const length = Number(/\/Length (\d+)\s*[/>]/.exec(raw.slice(raw.lastIndexOf(' obj', m.index), m.index))?.[1]);
    if (!Number.isFinite(length)) continue;
    const bytes = Buffer.from(raw.slice(start, start + length), 'latin1');
    re.lastIndex = start + length;
    let body: string;
    try { body = inflateSync(bytes).toString('latin1'); } catch { body = bytes.toString('latin1'); }
    for (const t of body.matchAll(/<([0-9A-Fa-f]+)> Tj/g)) out.push(Buffer.from(t[1], 'hex').toString('latin1'));
    for (const t of body.matchAll(/\(((?:\\.|[^\\)])*)\) Tj/g)) out.push(t[1]);
  }
  return out.join('\n');
};

/** The parent-link check (test/invariants.ts, where the rules every document keeps are) */
export { CHILD_TYPES, unparented } from './invariants';
