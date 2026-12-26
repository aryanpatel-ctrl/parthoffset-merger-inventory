import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { Client } from 'pg';
import type { TestProject } from 'vitest/node';
import { loadEnv } from '../src/config/env';
import { DocumentTypeRegistry } from '../src/core/documents/document-types';
import { runMigrations } from '../src/db/migrate';
import { createApp } from '../src/main';
import { TEST_JOB, TEST_JOB_LIFECYCLE } from '../src/modules/test-mode/test-mode.controller';
import { testOnlyStatusRows } from './fixtures/doc-statuses';
import { actionsDefined, type Lifecycles } from './invariants';

/**
 * One throwaway database per test run on the local PostgreSQL, dropped at the end. The app connects as its own role,
 * which row-level security applies to (never a superuser, never BYPASSRLS), exactly as in production.
 *   TEST_ADMIN_DATABASE_URL  a local admin connection (default: postgres://localhost:5432/postgres as the OS user)
 */
const ADMIN_URL = process.env.TEST_ADMIN_DATABASE_URL || 'postgres://localhost:5432/postgres';
const APP_ROLE = 'parthoffset_platform_app';
const APP_PASSWORD = 'platform_app_local';

const withDatabase = (url: string, dbName: string, user?: { name: string; password: string }) => {
  const u = new URL(url);
  u.pathname = `/${dbName}`;
  if (user) { u.username = user.name; u.password = user.password; }
  return u.toString();
};

declare module 'vitest' {
  export interface ProvidedContext {
    databaseUrl: string;
    ownerUrl: string;
    lifecycles: Lifecycles;
  }
}

export default async function setup(project: TestProject) {
  // The error said in words: vitest's own printing of a setup error's stack fails (code.charCodeAt) and hides it
  try {
    return await prepare(project);
  } catch (e) {
    // The message only: reading its stack is what fails
    console.error('test database setup failed:', e instanceof Error ? e.message : String(e));
    throw e;
  }
}

async function prepare(project: TestProject) {
  const host = new URL(ADMIN_URL).hostname;
  if (!['localhost', '127.0.0.1'].includes(host)) throw new Error(`Tests create databases on the local PostgreSQL only, not ${host}`);
  const dbName = `platform_${process.pid}_${Date.now()}_test`;
  const admin = new Client({ connectionString: ADMIN_URL });
  await admin.connect();
  try {
    const role = await admin.query('select rolsuper, rolbypassrls from pg_roles where rolname = $1', [APP_ROLE]);
    if (!role.rowCount) await admin.query(`create role ${APP_ROLE} login password '${APP_PASSWORD}' nosuperuser nobypassrls`);
    else if (role.rows[0].rolsuper || role.rows[0].rolbypassrls) throw new Error(`${APP_ROLE} must not bypass row-level security`);
    await admin.query(`create database ${dbName}`);
  } finally {
    await admin.end();
  }
  const ownerUrl = withDatabase(ADMIN_URL, dbName);
  await runMigrations({ ownerUrl, appRole: APP_ROLE, extraGrants: ['truncate'] });
  // The statuses of the document types the tests register for themselves (documents.status is a foreign key)
  const owner = new Client({ connectionString: ownerUrl });
  await owner.connect();
  try {
    for (const [type, status] of testOnlyStatusRows()) await owner.query('insert into meta.doc_type_statuses (doc_type, status) values ($1, $2) on conflict do nothing', [type, status]);
  } finally {
    await owner.end();
  }
  project.provide('databaseUrl', withDatabase(ADMIN_URL, dbName, { name: APP_ROLE, password: APP_PASSWORD }));
  project.provide('ownerUrl', ownerUrl);
  // Every document type's lifecycle, as the app registers them: the checks after each test file read them (test/invariants.ts)
  const lifecycles = await readLifecycles(withDatabase(ADMIN_URL, dbName, { name: APP_ROLE, password: APP_PASSWORD }));
  project.provide('lifecycles', lifecycles);

  return async () => {
    // Every lifecycle action there is, for the action coverage (each test file writes the ones it took: setup-invariants)
    try {
      const dir = process.env.TEST_RESULTS_DIR || join(__dirname, '../.test-results');
      mkdirSync(dir, { recursive: true });
      // The test-mode Job Card stand-in (TJC) is not a document of the platform: its actions are not counted
      writeFileSync(join(dir, `actions-${process.pid}.json`), JSON.stringify({ defined: actionsDefined(lifecycles).filter((a) => !a.startsWith(`${TEST_JOB}.`)) }));
    } catch (e) { console.error('action coverage not written:', e); }
    const a = new Client({ connectionString: ADMIN_URL });
    await a.connect();
    await a.query(`drop database if exists ${dbName} with (force)`);
    await a.end();
  };
}

/** The app started once on the new database, its registry read: each type's first, closed and numbering statuses and its actions */
async function readLifecycles(databaseUrl: string): Promise<Lifecycles> {
  const app = await createApp(loadEnv({
    NODE_ENV: 'test', DATABASE_URL: databaseUrl, JWT_SECRET: 'test-secret-that-is-at-least-32-characters-long', TEST_MODE: 'true', OUTBOX_POLL: 'false',
  }));
  await app.init();
  try {
    const registry = app.get(DocumentTypeRegistry);
    const types: Lifecycles['types'] = {};
    for (const d of [...registry.list(), { type: TEST_JOB, lifecycle: TEST_JOB_LIFECYCLE, numberOn: undefined }]) {
      types[d.type] = {
        initial: d.lifecycle.initial, closed: d.lifecycle.closed, numberOn: d.numberOn,
        actions: Object.fromEntries(Object.entries(d.lifecycle.actions).map(([k, a]) => [k, { from: a.from, to: a.to, guard: !!a.requiresNoOpenSuccessors }])),
      };
    }
    return { types, passive: registry.passiveLinks() };
  } finally {
    await app.close();
  }
}
