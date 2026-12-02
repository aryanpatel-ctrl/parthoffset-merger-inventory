import { Client } from 'pg';
import type { TestProject } from 'vitest/node';
import { runMigrations } from '../src/db/migrate';
import { testOnlyStatusRows } from './fixtures/doc-statuses';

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
  }
}

export default async function setup(project: TestProject) {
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

  return async () => {
    const a = new Client({ connectionString: ADMIN_URL });
    await a.connect();
    await a.query(`drop database if exists ${dbName} with (force)`);
    await a.end();
  };
}
