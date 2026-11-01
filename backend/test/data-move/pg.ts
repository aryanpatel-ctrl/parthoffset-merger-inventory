import { Client } from 'pg';
import { runMigrations } from '../../src/db/migrate';

/**
 * Throwaway PostgreSQL databases for the data-move tests, on the local server only (as test/global-setup.ts): the
 * app's own role (row-level security applies), migrations applied, dropped at the end.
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

export const createTestDatabase = async (label = 'dm') => {
  const host = new URL(ADMIN_URL).hostname;
  if (!['localhost', '127.0.0.1'].includes(host)) throw new Error(`The data-move tests use the local PostgreSQL only, not ${host}`);
  const dbName = `${label}_${process.pid}_${Date.now()}_test`;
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
  const databaseUrl = withDatabase(ADMIN_URL, dbName, { name: APP_ROLE, password: APP_PASSWORD });
  return {
    dbName, ownerUrl, databaseUrl,
    /** Every table emptied (between scenarios) */
    truncate: async () => {
      const c = new Client({ connectionString: databaseUrl });
      await c.connect();
      try {
        const res = await c.query<{ name: string }>(`select quote_ident(tablename) as name from pg_tables where schemaname = 'public'`);
        await c.query(`truncate table ${res.rows.map((r) => r.name).join(', ')} cascade`);
      } finally { await c.end(); }
    },
    drop: async () => {
      const a = new Client({ connectionString: ADMIN_URL });
      await a.connect();
      try { await a.query(`drop database if exists ${dbName} with (force)`); } finally { await a.end(); }
    },
  };
};
