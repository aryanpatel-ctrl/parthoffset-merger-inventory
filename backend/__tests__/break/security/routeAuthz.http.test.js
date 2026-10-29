/**
 * Security QA (break/security): authorization on EVERY inventory route, found by walking the real Express routers
 * (not a hand-written list, so a new route is covered the day it is added).
 *
 *  A. a logged-in user with ZERO permissions: every route answers 403 (only the routes marked "authenticated" may
 *     answer, and they are listed explicitly)
 *  B. a user holding EVERY *_read permission the routes mention: every write route (POST / PUT / PATCH / DELETE)
 *     answers 403, except the ones listed in READ_ONLY_WRITES (POST that only reads)
 *  C. settings: a non-admin cannot switch off Quotation Review or change thresholds
 *
 * Params are filled with fresh ObjectIds, so a route that runs its service before the permission check answers
 * 404 / 400 here instead of 403 and is reported.
 */
jest.mock('nodemailer', () => ({ createTransport: () => ({ sendMail: jest.fn(async () => ({ messageId: 'mock' })), verify: jest.fn(async () => true) }) }));

const fs = require('fs');
const path = require('path');
const mongoose = require('mongoose');
const db = require('../../helpers/db');
const { api, makeUser } = require('../../helpers/http');

beforeAll(db.connect);
afterAll(db.disconnect);

const ROUTES_DIR = path.join(__dirname, '../../../modules/inventory/routes');

/** Mount prefix of every sub-router, read from routes/index.js (router.use('/x', xRoutes | require('./file'))) */
const mountPoints = () => {
  const src = fs.readFileSync(path.join(ROUTES_DIR, 'index.js'), 'utf8');
  const vars = {};
  for (const m of src.matchAll(/const (\w+) = require\('\.\/([\w.]+)'\)/g)) vars[m[1]] = m[2];
  const out = [];
  for (const m of src.matchAll(/router\.use\('([^']+)',\s*(?:(\w+)|require\('\.\/([\w.]+)'\))\)/g)) {
    out.push({ prefix: m[1], file: m[3] || vars[m[2]] });
  }
  return out;
};

/** Every route of every inventory sub-router: { method, path, file } */
const allRoutes = () => {
  const routes = [];
  mountPoints().forEach(({ prefix, file }) => {
    const router = require(path.join(ROUTES_DIR, file)); // eslint-disable-line global-require, import/no-dynamic-require
    router.stack.filter((l) => l.route).forEach((l) => {
      Object.keys(l.route.methods).forEach((method) => routes.push({ method, path: `/inventory${prefix}${l.route.path}`, file }));
    });
  });
  return routes;
};

const fill = (p) => p
  .replace(/:docType/g, 'mr')
  .replace(/:key/g, 'po_allow_self_approval')
  .replace(/:(itemIndex|returnIndex)/g, '0')
  .replace(/:\w+/g, () => String(new mongoose.Types.ObjectId()));

const call = (who, { method, path: p }) => {
  const url = fill(p);
  if (method === 'get') return who.get(url);
  return who[method](url, {});
};

/** Every permission string the inventory routes name (to build the "all read rights" user) */
const permissionStrings = () => {
  const set = new Set();
  fs.readdirSync(ROUTES_DIR).filter((f) => f.endsWith('.js')).forEach((f) => {
    const src = fs.readFileSync(path.join(ROUTES_DIR, f), 'utf8');
    for (const m of src.matchAll(/'([a-zA-Z]+_[a-zA-Z_]+)'/g)) set.add(m[1]);
  });
  return [...set];
};

// Routes intentionally open to any signed-in user (dropdown / option data)
const AUTHENTICATED_ONLY = new Set([
  'get /inventory/settings/gst',
  'get /inventory/settings/approval-rules',
  'get /inventory/settings/enums',
  'get /inventory/locations/dropdown', // bin names for the forms
  'get /inventory/whatsapp/enabled', // the WhatsApp switch (on / off only): the screens grey the buttons out
]);
// POST routes that only read (allowed to a reader)
const READ_ONLY_WRITES = new Set([
  'post /inventory/stock/integrity', // runs the ledger reconcile (read-only, but a full scan) for any stock reader
]);

let routes;
beforeAll(() => {
  routes = allRoutes();
});

test('the route walk finds the inventory routes (sanity: > 250 routes, all mounted files read)', () => {
  expect(routes.length).toBeGreaterThan(250);
  const files = new Set(routes.map((r) => r.file));
  expect(files.size).toBeGreaterThanOrEqual(20);
});

test('A. a signed-in user with ZERO permissions gets 403 on every inventory route (except the listed "authenticated" ones)', async () => {
  const nobody = api(await makeUser({ name: 'Nobody', permissions: [] }));
  const leaks = [];
  for (const r of routes) {
    const key = `${r.method} ${r.path}`;
    if (AUTHENTICATED_ONLY.has(key)) continue; // eslint-disable-line no-continue
    const res = await call(nobody, r); // eslint-disable-line no-await-in-loop
    if (res.status !== 403) leaks.push(`${key} -> ${res.status} ${res.body?.message || ''}`.trim());
  }
  expect(leaks).toEqual([]);
});

test('A2. the "authenticated" routes answer a zero-permission user (documented: no permission needed) and leak nothing sensitive', async () => {
  const nobody = api(await makeUser({ name: 'Nobody2', permissions: [] }));
  for (const key of AUTHENTICATED_ONLY) {
    const [, p] = key.split(' ');
    const res = await nobody.get(p); // eslint-disable-line no-await-in-loop
    expect({ key, status: res.status }).toEqual({ key, status: 200 });
    expect(JSON.stringify(res.body)).not.toMatch(/password|tokenHash|tokenEnc|secret/i);
  }
});

test('B. a user with EVERY *_read permission gets 403 on every write route (POST/PUT/PATCH/DELETE)', async () => {
  const reads = permissionStrings().filter((p) => p.endsWith('_read'));
  expect(reads.length).toBeGreaterThan(10);
  const reader = api(await makeUser({ name: 'Reader', permissions: reads }));
  const leaks = [];
  for (const r of routes) {
    if (r.method === 'get') continue; // eslint-disable-line no-continue
    const key = `${r.method} ${r.path}`;
    if (READ_ONLY_WRITES.has(key)) continue; // eslint-disable-line no-continue
    const res = await call(reader, r); // eslint-disable-line no-await-in-loop
    if (res.status !== 403) leaks.push(`${key} -> ${res.status} ${res.body?.message || ''}`.trim());
  }
  expect(leaks).toEqual([]);
});

test('B2. READ_ONLY_WRITES really are allowed to a reader (documents the exception: a stock reader can start a full ledger reconcile)', async () => {
  const reader = api(await makeUser({ name: 'StockReader', permissions: ['inventoryStock_read'] }));
  const res = await reader.post('/inventory/stock/integrity');
  expect(res.status).toBe(200);
});

describe('C. settings changes by a non-admin', () => {
  test('a user with inventorySettings_read cannot switch off Quotation Review, change tolerance, seed defaults or bulk update', async () => {
    const reader = api(await makeUser({ name: 'SettingsReader', permissions: ['inventorySettings_read', 'inventoryStock_read', 'materialRequisition_approve', 'purchaseOrder_approve'] }));
    const attempts = [
      ['put', '/inventory/settings/quotation_review_required', { settingValue: false }],
      ['put', '/inventory/settings/po_allow_self_approval', { settingValue: true }],
      ['put', '/inventory/settings/over_receipt_tolerance_percent', { settingValue: 100 }],
      ['put', '/inventory/settings', { settings: [{ settingKey: 'quotation_review_required', settingValue: false }] }],
      ['post', '/inventory/settings/seed-defaults', {}],
      ['post', '/inventory/material-requisition/sync-po-qty', {}],
      ['post', '/inventory/whatsapp/test', { to: '911234567890' }],
    ];
    for (const [m, p, body] of attempts) {
      const res = await reader[m](p, body); // eslint-disable-line no-await-in-loop
      expect({ p, status: res.status }).toEqual({ p, status: 403 });
    }
  });

  test('approval rules are read-only for everyone (no write route exists under /settings/approval-rules)', async () => {
    const admin = api(await makeUser({ name: 'RulesAdmin', superAdmin: true }));
    const res = await admin.put('/inventory/settings/approval-rules', { settingValue: true });
    // PUT /:key with key "approval-rules": a setting key, not the rules endpoint; must not change who may approve
    const rules = await admin.ok.get('/inventory/settings/approval-rules');
    expect(rules.selfApproval.po).toBe(false);
    expect([200, 400, 404]).toContain(res.status);
  });
});
