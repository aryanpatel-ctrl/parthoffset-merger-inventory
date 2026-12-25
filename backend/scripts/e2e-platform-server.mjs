/**
 * The browser tests' backend on the platform (frontend/e2e, Playwright with PW_TARGET=platform): the platform in test
 * mode with the compatibility layer, on a throwaway database of the LOCAL PostgreSQL, and a control server next to it
 * with the endpoints of the current app's main:backend/scripts/e2e-server.js (frontend/e2e/fixtures.js calls them).
 *
 *   E2E_PORT=4614 node scripts/e2e-platform-server.mjs        (from platform/; the control server is on E2E_PORT + 1)
 *
 * What it does:
 *   1. builds the platform (tsc → dist, git-ignored), unless E2E_NO_BUILD=1
 *   2. drops the databases its earlier runs left behind (e2e_platform_<pid>_<time>_test whose process is gone), creates
 *      the app's role when missing (never a superuser, never BYPASSRLS) and a new database e2e_platform_<pid>_<time>_test,
 *      applies the migrations
 *   3. starts the app in this process: TEST_MODE=true, a fresh JWT secret, no .env read (the environment is built here
 *      from scratch), email and WhatsApp off (MAIL_TRANSPORT and WHATSAPP_TRANSPORT disabled; MAIL_ALLOWED_RECIPIENTS
 *      the owner's two addresses), CORS for the screens' origin (E2E_PORT − 1000)
 *   4. GET /health on E2E_PORT answers once it is up (Playwright waits for it)
 *   5. on SIGTERM / SIGINT: stops and drops its database
 *
 * The screens call http://localhost:E2E_PORT/compat/admin (VITE_SERVER_URL). The tests' own API clients
 * (frontend/e2e/fixtures.js `api`, journey/support.js `team.api`) call http://localhost:E2E_PORT/admin/…, the current
 * app's paths: on this server /admin/… is answered by /compat/admin/… too (the platform's own /admin API is not used by
 * the browser tests). Set E2E_ADMIN_ALIAS=false to turn that off.
 *
 * Every id the control server answers or takes is a 24-hex legacy id, as the compat layer's (src/compat/compat-ids.ts).
 *
 * Control server (E2E_PORT + 1), the same endpoints as the current app's:
 *   GET  /session        → { token, user, approver: { id, name, token }, supplier, bin, org }
 *   POST /reset          → empties the database and seeds again (a Super Admin, an approver, a supplier, the store bin)
 *   POST /create-user    { name, permissions: [the current app's keys] } → { id, name, token, permissions }
 *   POST /grant          { userId, permissions, remove? } → { permissions } (the user's roles' rights, current keys)
 *   POST /set-password   { userId, password, temporary? } → { ok } (platform only: a known password for the sign-in tests)
 *   POST /seed-order-masters, POST /seed-job-sheet { sheets? }, POST /set-machine-status: the order flow's masters, a complete Job Sheet, a machine's status (scripts/e2e-seed-orders.mjs)
 *   the inventory ones (/seed-stock, /seed-bin, /age-po, /seed-item-stock, /set-setting, /seed-list-docs: the list
 *   buttons' documents in given statuses): scripts/e2e-s2-control.mjs; one not built answers 501 (docs/compat-routes.md)
 *
 * Never a remote database: TEST_ADMIN_DATABASE_URL (default postgres://localhost:5432/postgres) must be localhost.
 */
import { spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import http from 'node:http';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { orderSeeds } from './e2e-seed-orders.mjs';

const platformDir = fileURLToPath(new URL('../', import.meta.url));
const requirePlatform = createRequire(`${platformDir}package.json`);

const PORT = Number(process.env.E2E_PORT || 4614);
const CONTROL_PORT = PORT + 1;
const WEB_ORIGIN = `http://localhost:${PORT - 1000}`;
const ADMIN_URL = process.env.TEST_ADMIN_DATABASE_URL || 'postgres://localhost:5432/postgres';
const APP_ROLE = 'parthoffset_platform_app';
const APP_PASSWORD = 'platform_app_local';
const DB_PREFIX = 'e2e_platform_';
const OWNER_EMAILS = 'patelaryan2707@gmail.com,hetnpatel2004@gmail.com';
const log = (...a) => console.log('[e2e-platform]', ...a);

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

const alive = (pid) => { try { process.kill(pid, 0); return true; } catch (e) { return e.code === 'EPERM'; } };

/** The databases earlier runs of this script left (killed before they could drop them) */
const dropLeftovers = () => admin(async (c) => {
  const { rows } = await c.query(`select datname from pg_database where datname like $1`, [`${DB_PREFIX}%_test`]);
  for (const { datname } of rows) {
    const pid = Number(/^e2e_platform_(\d+)_\d+_test$/.exec(datname)?.[1]);
    if (pid && !alive(pid)) { await c.query(`drop database if exists ${datname} with (force)`); log(`dropped ${datname} (left by a stopped run)`); }
  }
});

const host = new URL(ADMIN_URL).hostname;
if (!['localhost', '127.0.0.1'].includes(host)) throw new Error(`The browser-test server makes databases on the local PostgreSQL only, not ${host}`);

if (process.env.E2E_NO_BUILD !== '1') {
  log('building the platform (tsc)');
  const res = spawnSync(process.execPath, [requirePlatform.resolve('typescript/bin/tsc'), '-p', 'tsconfig.build.json'], { cwd: platformDir, stdio: 'inherit' });
  if (res.status !== 0) throw new Error('The platform did not build');
}

await dropLeftovers();
const dbName = `${DB_PREFIX}${process.pid}_${Date.now()}_test`;
await admin(async (c) => {
  const role = await c.query('select rolsuper, rolbypassrls from pg_roles where rolname = $1', [APP_ROLE]);
  if (!role.rowCount) await c.query(`create role ${APP_ROLE} login password '${APP_PASSWORD}' nosuperuser nobypassrls`);
  else if (role.rows[0].rolsuper || role.rows[0].rolbypassrls) throw new Error(`${APP_ROLE} must not bypass row-level security`);
  await c.query(`create database ${dbName}`);
});
// Attachments (S5c: the PO / MR / RFQ Attachments panels) on a throwaway folder of the OS temp dir, removed on stop
const FILES_DIR = mkdtempSync(path.join(tmpdir(), 'e2e-platform-files-'));
let dropped = false;
const drop = async () => { if (dropped) return; dropped = true; await admin((c) => c.query(`drop database if exists ${dbName} with (force)`)); };

let app = null;
let control = null;
// One stop, whoever asks (our SIGTERM handler, then Nest's shutdown hook raising SIGTERM again after it closed the app)
let stopping = null;
const stop = (code = 0) => (stopping ??= (async () => {
  try { if (control) control.close(); } catch (e) { console.error(e); }
  // Nest's shutdown hook may be closing the app at the same time: a second close only finds the pool ended
  try { if (app) await app.close(); } catch (e) { if (!/end on pool more than once/.test(String(e?.message))) console.error(e); }
  try { await drop(); log(`dropped ${dbName}`); } catch (e) { console.error(e); }
  try { rmSync(FILES_DIR, { recursive: true, force: true }); } catch (e) { console.error(e); }
  process.exit(code);
})());
process.on('SIGTERM', () => stop(0));
process.on('SIGINT', () => stop(0));

try {
  const { runMigrations } = requirePlatform('./dist/db/migrate.js');
  // One shard migrates at a time (2026-12-25): every migration runs in one transaction, and three from scratch at once
  // (0325 drops 53 tables) overflow Postgres's shared lock table ("out of shared memory", max_locks_per_transaction)
  await admin(async (c) => {
    await c.query(`select pg_advisory_lock(hashtext('e2e-platform-migrate'))`);
    try { await runMigrations({ ownerUrl: withDatabase(ADMIN_URL, dbName), appRole: APP_ROLE, extraGrants: ['truncate'] }); }
    finally { await c.query(`select pg_advisory_unlock(hashtext('e2e-platform-migrate'))`); }
  });
  const { loadEnv } = requirePlatform('./dist/config/env.js');
  const { createApp } = requirePlatform('./dist/main.js');
  // Built from scratch: nothing inherited (no DATABASE_URL, no mail or WhatsApp settings), no .env read
  const env = loadEnv({
    NODE_ENV: 'test', PORT: String(PORT), TEST_MODE: 'true', OUTBOX_POLL: process.env.E2E_OUTBOX_POLL === 'false' ? 'false' : 'true',
    // A Job Card's MR approved as it is made unless a test switches the review on (setting production.demand_review)
    JOB_DEMAND_REVIEW: 'false',
    JOB_DEMAND_BUTTON: 'false',
    DATABASE_URL: withDatabase(ADMIN_URL, dbName, { name: APP_ROLE, password: APP_PASSWORD }),
    JWT_SECRET: randomBytes(32).toString('hex'), DEFAULT_TENANT_CODE: 'test',
    MAIL_TRANSPORT: 'disabled', MAIL_ALLOWED_RECIPIENTS: OWNER_EMAILS, WHATSAPP_ENABLED: 'false', WHATSAPP_TRANSPORT: 'disabled',
    PUBLIC_APP_URL: WEB_ORIGIN, CORS_ORIGINS: WEB_ORIGIN,
    FILE_STORAGE: 'disk', FILE_STORAGE_DIR: FILES_DIR,
  });
  app = await createApp(env);
  // The tests' own API clients ask the current app's /admin/… paths: answered by the compat layer here
  if (process.env.E2E_ADMIN_ALIAS !== 'false') {
    app.use((req, _res, next) => {
      // The screens read stored files from the platform's own /admin/files/:id (hooks/useStoredFile.js): left as it is
      if ((req.url === '/admin' || req.url.startsWith('/admin/') || req.url.startsWith('/admin?')) && !req.url.startsWith('/admin/files/')) req.url = `/compat${req.url}`;
      next();
    });
  }
  await app.listen(PORT);
  log(`api on http://localhost:${PORT} (screens: /compat/admin), database ${dbName}`);

  const { AuthService } = requirePlatform('./dist/modules/auth/auth.service.js');
  const { DbService } = requirePlatform('./dist/db/db.service.js');
  const { UsersService } = requirePlatform('./dist/modules/users/users.service.js');
  const { RolesService } = requirePlatform('./dist/modules/users/roles.service.js');
  const { PasswordsService } = requirePlatform('./dist/modules/auth/passwords.service.js');
  const { SuppliersService } = requirePlatform('./dist/modules/masters/suppliers.service.js');
  const { toPlatformRights, toCurrentKeys, EVERY_ROLE_RIGHTS } = requirePlatform('./dist/compat/rights-map.js');
  // Ids as the screens and the tests keep them: 24-hex legacy ids (src/compat/compat-ids.ts)
  const { legacyId, platformId } = requirePlatform('./dist/compat/compat-ids.js');
  const schema = requirePlatform('./dist/db/schema/index.js');
  const svc = {
    auth: app.get(AuthService, { strict: false }), db: app.get(DbService, { strict: false }), users: app.get(UsersService, { strict: false }),
    roles: app.get(RolesService, { strict: false }), passwords: app.get(PasswordsService, { strict: false }), suppliers: app.get(SuppliersService, { strict: false }),
  };

  let session = null;
  let tenantId = null;
  let createdUsers = 0;
  // What a phase's control file adds to every seed (scripts/e2e-s2-control.mjs: afterSeed)
  const afterSeed = [];
  const asAdmin = async (work) => {
    const who = await svc.auth.principal(session.token);
    return svc.db.inContext({ tenantId, userId: who.userId }, (ctx) => work(ctx, who));
  };
  const tokenFor = (userId) => svc.db.forTenant(tenantId, async (tx) => {
    const { eq } = requirePlatform('drizzle-orm');
    const { users } = schema;
    const [u] = await tx.select({ id: users.id, tokenVersion: users.tokenVersion }).from(users).where(eq(users.id, userId)).limit(1);
    if (!u) throw new Error(`No user ${userId}`);
    return (await svc.auth.openSession(tx, tenantId, u)).accessToken;
  });

  /** The platform's test-mode reset (tenant, company, plant, store, two Super Admins), then the current seed's supplier */
  const seed = async () => {
    const res = await fetch(`http://localhost:${PORT}/__test/reset`, { method: 'POST' });
    if (!res.ok) throw new Error(`reset: ${res.status} ${await res.text()}`);
    const base = await res.json();
    tenantId = (await svc.auth.principal(base.token)).tenantId;
    session = { token: base.token };
    const supplier = await asAdmin((ctx) => svc.suppliers.create(ctx, {
      name: 'Shree Paper Mart', gstRegistrationType: 'unregistered', country: 'India', state: 'Gujarat', city: 'Ahmedabad', phone: '9876543210',
      email: 'patelaryan2707+e2e-supplier@gmail.com', itemTypes: ['paper', 'ink', 'other'],
    }));
    createdUsers = 0;
    const L = legacyId;
    session = {
      token: base.token,
      user: { id: L(base.user.id), name: base.user.name },
      approver: { id: L(base.approver.id), name: base.approver.name, token: base.approver.token },
      supplier: { id: L(supplier.id), name: supplier.name ?? 'Shree Paper Mart', email: supplier.email },
      bin: { id: L(base.org.storeId), name: 'Main Store' },
      org: { companyId: L(base.org.companyId), plantId: L(base.org.plantId), storeId: L(base.org.storeId) },
    };
    for (const f of afterSeed) await f();
    return session;
  };

  const handlers = {
    'GET /session': async () => session,
    'POST /reset': async () => seed(),
    // A user holding only the given rights (current app keys, read through rights-map.ts) in a role of its own
    'POST /create-user': async ({ name = 'E2E user', permissions = [] }) => {
      createdUsers += 1;
      const n = createdUsers;
      const slug = String(name).toLowerCase().replace(/[^a-z0-9]+/g, '.').replace(/^\.|\.$/g, '') || 'user';
      const made = await asAdmin(async (ctx, who) => {
        const role = await svc.roles.create(ctx, who, { name: `E2E role ${n} (${name})`, permissions: [...new Set([...toPlatformRights(permissions), ...EVERY_ROLE_RIGHTS])] });
        const tag = `e2e-${slug.replace(/\./g, '-')}-${n}`;
        const user = await svc.users.create(ctx, who, { name, userName: `${slug.replace(/\./g, '')}${n}`, email: `patelaryan2707+${tag}@gmail.com`, roles: [{ roleId: role.id }] });
        return user;
      });
      return { id: legacyId(made.id), name: made.name, userName: made.userName, temporaryPassword: made.temporaryPassword, token: await tokenFor(made.id), permissions };
    },
    'POST /grant': async ({ userId, permissions = [], remove = false }) => asAdmin(async (ctx, who) => {
      const user = await svc.users.get(ctx, await platformId(ctx.tx, schema.users, userId, `No user ${userId}`));
      const roleIds = [...new Set(user.roles.map((a) => a.roleId))];
      const rights = new Set(toPlatformRights(permissions));
      const after = [];
      for (const id of roleIds) {
        const role = await svc.roles.get(ctx, id);
        const next = remove ? role.permissions.filter((p) => !rights.has(p)) : [...new Set([...role.permissions, ...rights])];
        await svc.roles.update(ctx, who, id, { permissions: next });
        after.push(...next);
      }
      return { permissions: toCurrentKeys(new Set(after)) };
    }),
    // A known password (the sign-in tests type it); temporary: changed at the next login (the first-login form)
    'POST /set-password': async ({ userId, password, temporary = false }) => asAdmin(async (ctx) => {
      await svc.passwords.save(ctx, await platformId(ctx.tx, schema.users, userId, `No user ${userId}`), await svc.passwords.hash(await svc.passwords.checked(ctx, password)), { temporary: !!temporary, reason: 'browser test' });
      return { ok: true };
    }),
  };
  // Orders and production (S3): /seed-order-masters, /seed-job-sheet (scripts/e2e-seed-orders.mjs)
  Object.assign(handlers, orderSeeds({ requirePlatform, app, asAdmin, legacyId }));
  // Phase S2's (inventory) endpoints: scripts/e2e-s2-control.mjs
  const { s2Handlers } = await import('./e2e-s2-control.mjs');
  const s2 = await s2Handlers({
    app, requirePlatform, schema, legacyId, platformId,
    session: () => session, tenantId: () => tenantId, asAdmin, get: (Service) => app.get(Service, { strict: false }),
  });
  Object.assign(handlers, s2.handlers);
  afterSeed.push(...s2.afterSeed);
  const NOT_YET = ['/seed-stock', '/seed-bin', '/seed-order-masters', '/age-po', '/seed-item-stock', '/set-setting', '/seed-list-docs'].filter((p) => !Object.keys(handlers).some((h) => h.endsWith(` ${p}`)));

  const readJson = (req) => new Promise((resolve, reject) => {
    let raw = '';
    req.on('data', (c) => { raw += c; });
    req.on('end', () => { try { resolve(raw ? JSON.parse(raw) : {}); } catch (e) { reject(e); } });
    req.on('error', reject);
  });
  control = http.createServer(async (req, res) => {
    const send = (status, body) => { res.writeHead(status, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(body)); };
    const path = new URL(req.url, 'http://x').pathname;
    try {
      const handler = handlers[`${req.method} ${path}`];
      if (handler) return send(200, await handler(await readJson(req)));
      if (NOT_YET.includes(path)) return send(501, { message: `${path} is not built on the platform yet (docs/compat-routes.md: control endpoints)` });
      return send(404, { message: `No control endpoint ${req.method} ${path}` });
    } catch (e) {
      return send(500, { message: e && e.message ? e.message : String(e) });
    }
  });
  await new Promise((resolve) => control.listen(CONTROL_PORT, resolve));
  await seed();
  log(`control on http://localhost:${CONTROL_PORT}`);
} catch (e) {
  console.error(e);
  await stop(1);
}
