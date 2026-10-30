/**
 * The new platform (../platform) as a parity target, on a throwaway database of the LOCAL PostgreSQL only:
 *   1. builds it (tsc → platform/dist, git-ignored), unless --no-build
 *   2. creates the app's own role when missing (never a superuser, never BYPASSRLS, as platform/test/global-setup.ts)
 *      and a new database parity_<pid>_<time>_test (test mode answers only on a database whose name ends in _test)
 *   3. applies the migrations as the owner, the app role gets its rights (plus TRUNCATE, for POST /__test/reset)
 *   4. starts dist/main.js in test mode (TEST_MODE=true, OUTBOX_POLL=false: no business events are processed, so
 *      nothing is ever sent to a supplier) with a fresh JWT secret, and resets it once
 *   stop(): stops the server and drops the database.
 * The environment passed to the server is built here from scratch: no .env file is read, no inherited DATABASE_URL.
 *   TEST_ADMIN_DATABASE_URL  a local admin connection (default postgres://localhost:5432/postgres as the OS user)
 */
import { spawn, spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const platformDir = fileURLToPath(new URL('../../platform/', import.meta.url));
// pg comes from the platform's own dependencies (the parity kit has none)
const requirePlatform = createRequire(`${platformDir}package.json`);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const ADMIN_URL = process.env.TEST_ADMIN_DATABASE_URL || 'postgres://localhost:5432/postgres';
const APP_ROLE = 'parthoffset_platform_app';
const APP_PASSWORD = 'platform_app_local';

const withDatabase = (url, dbName, user) => {
  const u = new URL(url);
  u.pathname = `/${dbName}`;
  if (user) { u.username = user.name; u.password = user.password; }
  return u.toString();
};

const admin = async (work) => {
  const { Client } = requirePlatform('pg');
  const c = new Client({ connectionString: ADMIN_URL });
  await c.connect();
  try { return await work(c); } finally { await c.end(); }
};

export const startPlatform = async ({ port = 4300, build = true } = {}) => {
  const host = new URL(ADMIN_URL).hostname;
  if (!['localhost', '127.0.0.1'].includes(host)) throw new Error(`The parity run creates databases on the local PostgreSQL only, not ${host}`);
  if (build) {
    const res = spawnSync(process.execPath, [requirePlatform.resolve('typescript/bin/tsc'), '-p', 'tsconfig.build.json'], { cwd: platformDir, stdio: 'inherit' });
    if (res.status !== 0) throw new Error('The platform did not build');
  }
  const dbName = `parity_${process.pid}_${Date.now()}_test`;
  await admin(async (c) => {
    const role = await c.query('select rolsuper, rolbypassrls from pg_roles where rolname = $1', [APP_ROLE]);
    if (!role.rowCount) await c.query(`create role ${APP_ROLE} login password '${APP_PASSWORD}' nosuperuser nobypassrls`);
    else if (role.rows[0].rolsuper || role.rows[0].rolbypassrls) throw new Error(`${APP_ROLE} must not bypass row-level security`);
    await c.query(`create database ${dbName}`);
  });
  const drop = () => admin((c) => c.query(`drop database if exists ${dbName} with (force)`));
  let child = null;
  try {
    const { runMigrations } = requirePlatform('./dist/db/migrate.js');
    await runMigrations({ ownerUrl: withDatabase(ADMIN_URL, dbName), appRole: APP_ROLE, extraGrants: ['truncate'] });
    child = spawn(process.execPath, ['dist/main.js'], {
      cwd: platformDir,
      env: {
        PATH: process.env.PATH, HOME: process.env.HOME, NODE_ENV: 'test', PORT: String(port),
        DATABASE_URL: withDatabase(ADMIN_URL, dbName, { name: APP_ROLE, password: APP_PASSWORD }),
        JWT_SECRET: randomBytes(32).toString('hex'), TEST_MODE: 'true', OUTBOX_POLL: 'false',
      },
      stdio: ['ignore', 'ignore', 'pipe'],
    });
    let stderr = '';
    child.stderr.on('data', (d) => { stderr = (stderr + d).slice(-4000); });
    const control = `http://localhost:${port}/__test`;
    const until = Date.now() + 60000;
    for (;;) {
      try {
        const res = await fetch(`${control}/reset`, { method: 'POST' });
        if (res.ok) break;
      } catch { /* not up yet */ }
      if (child.exitCode !== null || Date.now() > until) throw new Error(`The platform did not start\n${stderr}`);
      await sleep(300);
    }
    const server = child;
    return {
      name: 'platform', baseUrl: `http://localhost:${port}/admin`, control, database: dbName,
      stop: async () => {
        server.kill();
        await new Promise((r) => { if (server.exitCode !== null) r(); else server.once('exit', r); });
        await drop();
      },
    };
  } catch (e) {
    if (child) child.kill();
    await sleep(300);
    await drop();
    throw e;
  }
};
