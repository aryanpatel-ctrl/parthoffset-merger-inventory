/**
 * Attacks on every route at once (the current app's security/routeAuthz and the "invalid ids never 500" attacks of
 * each area), read from the running app, so a route added later is attacked too:
 *   R1 no token, a garbage token: 401 on every route but the public ones
 *   R2 signed in with no right: 403 on every route that names a right (the marker is honoured, not only written)
 *   R3 every read right, no other: every write that names only non-read rights is refused (403)
 *   R4 a Super Admin sending malformed, unknown and 24-hex ids into every route with a parameter: never a 5xx
 *   R5 another company's Super Admin with this company's real ids and numbers in every route: never this company's data
 */
import { mkdtempSync } from 'node:fs';
import { Agent } from 'node:http';
import { tmpdir } from 'node:os';
import path from 'node:path';
import type { INestApplication } from '@nestjs/common';
import { Pool } from 'pg';
import { afterAll, beforeAll, beforeEach, describe, expect, inject, test } from 'vitest';
import { legacyId } from '../../src/compat/compat-ids';
import { registerTestJob } from '../fixtures/purchasing';
import { startApp } from '../helpers';
import { AttackSetup, attackSetup, fillPath, isReadRight, LiveRoute, liveRoutes } from './_kit';

let app: INestApplication;
let http: Awaited<ReturnType<typeof startApp>>['http'];
let owner: Pool;
let s: AttackSetup;
let routes: LiveRoute[];
/** One open connection for the whole walk: a new one per request runs the machine out of ports past about 16,000 requests */
const walk = new Agent({ keepAlive: true, maxSockets: 1 });

beforeAll(async () => {
  ({ app, http } = await startApp({ DEFAULT_TENANT_CODE: 'acme', MAIL_TRANSPORT: 'memory', FILE_STORAGE: 'disk', FILE_STORAGE_DIR: mkdtempSync(path.join(tmpdir(), 's6-routes-')) }));
  owner = new Pool({ connectionString: inject('ownerUrl') });
  registerTestJob(app);
  routes = liveRoutes(app);
  await app.listen(0);
});
afterAll(async () => { walk.destroy(); await app.close(); await owner.end(); });
beforeEach(async () => { s = await attackSetup(app, owner, http); });

const call = (r: LiveRoute, path: string, token?: string) => {
  const verb = r.verb === 'ALL' ? 'get' : r.verb.toLowerCase() as 'get' | 'post' | 'put' | 'patch' | 'delete' | 'head' | 'options';
  const req = http()[verb](path).agent(walk);
  if (token) req.set('Authorization', `Bearer ${token}`);
  return ['post', 'put', 'patch'].includes(verb) ? req.send({}) : req;
};
const UUID = '7d5f4a52-0c3b-4c4e-9f1e-2b6c1d0e9a11';
/** The caller's own session routes end the token the walk uses (logout, logout everywhere, a password change): walked apart */
const ENDS_SESSION = /\/auth\/(logout|logout-everywhere|change-password)$/;
const guarded = () => routes.filter((r) => !r.isPublic);
const walkable = () => guarded().filter((r) => !ENDS_SESSION.test(r.path));

describe('every route, as registered', () => {
  test('the walk finds the routes (sanity: > 400, the platform\'s and the screens\' (compat) ones, all marked)', () => {
    expect(routes.length).toBeGreaterThan(400);
    expect(routes.filter((r) => r.path.startsWith('/compat/admin')).length).toBeGreaterThan(150);
    // Every route says who may call it (test/unit/route-rights.test.ts reads the code; this reads the running app)
    expect(routes.filter((r) => [r.isPublic, r.signedIn, !!r.rightInService, r.permission.length > 0].filter(Boolean).length !== 1).map((r) => `${r.verb} ${r.path}`)).toEqual([]);
  });

  test('R1 no token, and a garbage token: 401 on every route but the public ones', async () => {
    const wrong: string[] = [];
    for (const r of guarded()) {
      const path = fillPath(r.path, UUID);
      for (const token of [undefined, 'garbage.token.value']) {
        const res = await call(r, path, token);
        if (res.status !== 401) wrong.push(`${r.verb} ${r.path} ${token ? 'garbage' : 'none'}: ${res.status}`);
      }
    }
    expect(wrong).toEqual([]);
  });

  test('R2 signed in with no right: 403 on every route that names a right; the routes whose right is checked in the service never answer data or 5xx', async () => {
    const wrong: string[] = [];
    for (const r of walkable()) {
      const res = await call(r, fillPath(r.path, UUID), s.acme.tokens.zero.access);
      if (res.status === 401) wrong.push(`${r.verb} ${r.path}: 401 (the walk's session ended)`);
      if (r.permission.length && res.status !== 403) wrong.push(`${r.verb} ${r.path} [${r.permission.join('|')}]: ${res.status}`);
      if (r.rightInService && (res.status >= 500 || (res.status < 300 && hasRecords(res.body)))) wrong.push(`${r.verb} ${r.path} (in service): ${res.status} ${JSON.stringify(res.body).slice(0, 120)}`);
      if (res.status >= 500) wrong.push(`${r.verb} ${r.path}: ${res.status}`);
    }
    expect(wrong).toEqual([]);
  });

  test('R3 every read right and no other: every write naming only non-read rights is refused with 403', async () => {
    const wrong: string[] = [];
    for (const r of walkable().filter((x) => x.verb !== 'GET' && x.permission.length && !x.permission.some(isReadRight))) {
      const res = await call(r, fillPath(r.path, UUID), s.acme.tokens.reader.access);
      if (res.status !== 403) wrong.push(`${r.verb} ${r.path} [${r.permission.join('|')}]: ${res.status}`);
    }
    expect(wrong).toEqual([]);
    // The writes a reader may make, each a refusal or a read that changes nothing: the screens' old Quotation Review
    // buttons on the RFQ (they say "select in Quotation Review"; re-award / release are not on the platform), the stock
    // row's "rebuild" (a check against the ledger: balances change only with their postings), the supplier form's
    // duplicate check, the Job Sheet's ink and coating / lamination sums (worked out, nothing kept). Listed so a new one is a decision
    expect(guarded().filter((x) => x.verb !== 'GET' && x.permission.length && x.permission.some(isReadRight)).map((r) => `${r.verb} ${r.path} [${r.permission.join('|')}]`).sort()).toEqual([
      'POST /compat/admin/inventory/rfq/:id/drop-award [rfq_read]', 'POST /compat/admin/inventory/rfq/:id/generate-po [rfq_read]',
      'POST /compat/admin/inventory/rfq/:id/reaward [rfq_read]', 'POST /compat/admin/inventory/rfq/:id/select-quote [rfq_read]',
      'POST /compat/admin/inventory/rfq/:id/undo-selection [rfq_read]', 'POST /compat/admin/inventory/stock/:id/rebuild [stock_read]',
      'POST /compat/admin/job-sheet-preparation/finish-calculate [jobSheetPreparation_read]', 'POST /compat/admin/job-sheet-preparation/ink-calculate [jobSheetPreparation_read]', 'POST /compat/admin/supplier/check-duplicates [supplier_read]',
    ]);
  });

  test('R4 a Super Admin sending malformed, unknown, 24-hex, operator and very long ids into every route with a parameter: never a 5xx', async () => {
    const wrong: string[] = [];
    const values = ['not-an-id', UUID, '0123456789abcdef01234567', '{"$ne":null}', '..%2F..%2Fetc%2Fpasswd', 'x'.repeat(3000), '-1', '1e309'];
    for (const r of walkable().filter((x) => x.path.includes(':'))) {
      for (const v of values) {
        const res = await call(r, fillPath(r.path, v), s.acme.tokens.root.access);
        if (res.status === 401) wrong.push(`${r.verb} ${r.path}: 401 (the walk's session ended)`);
        if (res.status >= 500) wrong.push(`${r.verb} ${r.path} ${v.slice(0, 20)}: ${res.status} ${res.body?.message}`);
      }
    }
    expect(wrong).toEqual([]);
  });
});

/** An answer carrying records: a non-empty list, or an object with an id */
function hasRecords(body: unknown): boolean {
  const data = (body as { data?: unknown })?.data;
  if (Array.isArray(data)) return data.length > 0;
  if (data && typeof data === 'object') {
    const d = data as Record<string, unknown>;
    if (Array.isArray(d.data)) return d.data.length > 0;
    if (Array.isArray(d.items)) return d.items.length > 0;
    return 'id' in d || '_id' in d;
  }
  return false;
}

describe('another company\'s Super Admin', () => {
  test('R5 this company\'s real ids (UUID and the screens\' 24-hex) and numbers in every GET route of the other company: never this company\'s record', async () => {
    const { mr, po } = await s.sentPo('local');
    // Bravo numbers its documents too (its first MR is also MR-…-0001): the ids and acme's own names are the marks
    const secrets = [mr.id, po.id, s.t.paper, s.t.local, s.t.mumbai, s.t.users.nita.id, s.t.store, s.t.companyId, 'Gujarat Board House', 'Shree Paper Mart', 'Acme Cartons', 'Art Card'];
    const ids = [mr.id, po.id, s.t.paper, s.t.local, s.t.users.nita.id, s.t.store];
    const leaks: string[] = [];
    const gets = guarded().filter((r) => r.verb === 'GET');
    for (const r of gets) {
      const variants: [string, string | null][] = r.path.includes(':')
        ? ids.flatMap((id) => [[fillPath(r.path, id), id], [fillPath(r.path, legacyId(id) as string), id]] as [string, string][])
        : [[r.path, null], [`${r.path}?search=${encodeURIComponent(mr.number)}`, null], [`${r.path}?search=${encodeURIComponent(po.number as string)}`, null]];
      for (const [path, asked] of variants) {
        const res = await call(r, path, s.bravo.tokens.root.access);
        let text = typeof res.body === 'object' ? JSON.stringify(res.body) : String(res.text ?? '');
        // The id asked for, echoed back ("no activity for …"), is not a leak
        if (asked) text = text.split(asked).join('').split(legacyId(asked) as string).join('');
        const found = secrets.filter((x) => text.includes(x) || (legacyId(x) !== x && text.includes(legacyId(x) as string)));
        if (res.status < 300 && found.length) leaks.push(`${r.path} → ${path.slice(0, 80)}: ${found.join(', ')}`);
        if (res.status >= 500) leaks.push(`${path.slice(0, 80)}: ${res.status}`);
      }
    }
    expect(leaks).toEqual([]);
  });

  test('R6 this company\'s real ids (UUID and the screens\' 24-hex) in every write route of the other company: never a 2xx on them, never a 5xx, and this company\'s records unchanged', async () => {
    const { mr, po } = await s.sentPo('local');
    const targets: [string, string][] = [['material_requisitions', mr.id], ['purchase_orders', po.id], ['items', s.t.paper], ['suppliers', s.t.local],
      ['users', s.t.users.nita.id], ['storage_locations', s.t.store]];
    // The rows as stored, read past row-level security (the owner's connection)
    const rows = async () => Promise.all(targets.map(async ([table, id]) => JSON.stringify((await owner.query(`select * from ${table} where id = $1`, [id])).rows)));
    const before = await rows();
    const ids = targets.map(([, id]) => id);
    const wrong: string[] = [];
    for (const r of walkable().filter((x) => x.verb !== 'GET' && x.path.includes(':'))) {
      for (const id of ids) {
        for (const asked of [id, legacyId(id) as string]) {
          const res = await call(r, fillPath(r.path, asked), s.bravo.tokens.root.access);
          if (res.status === 401) wrong.push(`${r.verb} ${r.path}: 401 (the walk's session ended)`);
          if (res.status >= 500) wrong.push(`${r.verb} ${r.path} ${asked}: ${res.status} ${res.body?.message}`);
          // A 2xx is only allowed when it says nothing was found or done (an empty list, a no-op): never a record of this company
          if (res.status < 300 && (hasRecords(res.body) || JSON.stringify(res.body ?? '').includes(id))) wrong.push(`${r.verb} ${r.path} ${asked}: ${res.status} ${JSON.stringify(res.body).slice(0, 120)}`);
        }
      }
    }
    expect(wrong).toEqual([]);
    expect(await rows()).toEqual(before);
  });
});
