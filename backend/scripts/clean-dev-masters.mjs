// parthoffset_dev's masters cleaned through the platform's services (each change in its change log), as claude.test
import { createRequire } from 'node:module';
import { randomBytes } from 'node:crypto';
import path from 'node:path';
const require = createRequire(import.meta.url);
const B = '/Users/aryanpatel/Desktop/parthoffset-platform/backend';
const P = (p) => require(path.join(B, p));
const { loadEnv } = P('dist/config/env.js');
const { createApp } = P('dist/main.js');
const env = loadEnv({ NODE_ENV: 'development', PORT: '4614', TEST_MODE: 'false', OUTBOX_POLL: 'false', DATABASE_URL: 'postgres://parthoffset_platform_app:platform_app_local@localhost:5432/parthoffset_dev',
  JWT_SECRET: randomBytes(32).toString('hex'), DEFAULT_TENANT_CODE: 'parth', MAIL_TRANSPORT: 'disabled', WHATSAPP_ENABLED: 'false', WHATSAPP_TRANSPORT: 'disabled', PUBLIC_APP_URL: 'http://localhost:3604', CORS_ORIGINS: 'http://localhost:3604', FILE_STORAGE: 'disk', FILE_STORAGE_DIR: '/tmp/x' });
const app = await createApp(env);
await app.init();
const get = (p, n) => app.get(P(p)[n], { strict: false });
const db = get('dist/db/db.service.js', 'DbService');
const clients = get('dist/modules/masters/clients.service.js', 'ClientsService');
const products = get('dist/modules/masters/products.service.js', 'ProductsService');
const items = get('dist/modules/masters/items.service.js', 'ItemsService');
const { Pool } = P('node_modules/pg/lib/index.js');
const owner = new Pool({ connectionString: 'postgres://localhost:5432/parthoffset_dev' });
const q = async (t, p = []) => (await owner.query(t, p)).rows;
const [{ tenant_id: tenantId, id: userId }] = await q(`select tenant_id, id from users where user_name = 'claude.test'`);
const inT = (work) => db.inContext({ tenantId, userId }, work);
const log = (ok, what, detail = '') => console.log(`${ok ? '✓' : '✗'} ${what}${detail ? `: ${detail}` : ''}`);
const step = async (what, fn) => { try { const r = await fn(); log(true, what, r ?? ''); return r; } catch (e) { log(false, what, String(e.message).slice(0, 300)); return null; } };

// 1. The old app's test clients and their products: inactive (kept for the history)
for (const c of await q(`select id, name, code from clients where status = 1 and name in ('Testing', 'Testing1', 'ShIva Tiwari')`)) {
  for (const p of await q(`select id, code, name from products where client_id = $1 and status = 1`, [c.id])) {
    await step(`product ${p.code} ${p.name} (test client ${c.name}) inactive`, () => inT((ctx) => products.setStatus(ctx, p.id, 0, 'Test data from the old app')).then(() => 'inactive'));
  }
  await step(`client ${c.code} ${c.name} inactive (test data)`, () => inT((ctx) => clients.setStatus(ctx, c.id, 0, 'Test data from the old app')).then(() => 'inactive'));
}

// 2. The same company twice (same GSTIN, same name): its products on one, the other inactive
for (const g of ['24AAECN6831D1ZQ', '24AELPS5026H1ZE', '24AFXPP2927F1Z3']) {
  const both = await q(`select c.id, c.code, c.name, (select count(*) from products p where p.client_id = c.id and p.status = 1)::int as n from clients c where c.gstin = $1 and c.status = 1 order by 4 desc, c.code`, [g]);
  if (both.length < 2) continue;
  const [keep, ...others] = both;
  for (const o of others) {
    for (const p of await q(`select id, code, name from products where client_id = $1 and status = 1`, [o.id])) {
      const moved = await step(`product ${p.code} ${p.name}: to ${keep.code} ${keep.name}`, () => inT((ctx) => products.update(ctx, p.id, { clientId: keep.id, reason: `${o.code} was the same company as ${keep.code}` })).then(() => 'moved'));
      if (!moved) await step(`product ${p.code} inactive (${keep.code} has it already)`, () => inT((ctx) => products.setStatus(ctx, p.id, 0, `Duplicate of a product of ${keep.code}`)).then(() => 'inactive'));
    }
    await step(`client ${o.code} ${o.name} inactive: duplicate of ${keep.code} ${keep.name}`, () => inT((ctx) => clients.setStatus(ctx, o.id, 0, `Duplicate of ${keep.code} (same GSTIN ${g})`)).then(() => 'inactive'));
  }
}

// 3. Papers named with their size: "Art Card - 300 GSM" was three different papers
const fmt = (n) => String(Math.round(Number(n) * 100) / 100);
let renamed = 0;
for (const p of await q(`select id, name, attributes from items where item_type = 'paper' and status = 1 order by code`)) {
  const a = p.attributes;
  if (!a?.widthIn || !a?.lengthIn) { log(false, `paper ${p.name}`, 'no size in its master'); continue; }
  const name = [a.quality, `${a.gsm} GSM`, a.mill, `${fmt(a.widthIn)} x ${fmt(a.lengthIn)} in`].filter(Boolean).join(' - ');
  if (name === p.name) continue;
  const ok = await inT((ctx) => items.update(ctx, p.id, { name, reason: 'The size in the name: papers of one quality and GSM told apart' })).then(() => true, (e) => { log(false, `paper ${p.name} → ${name}`, e.message); return false; });
  if (ok) renamed += 1;
}
log(true, 'papers named with their size', `${renamed}`);

// 4. Finished goods items with the finished goods' HSN
for (const i of await q(`select id, name from items where item_type = 'finished' and hsn_code is null`)) {
  await step(`finished goods ${i.name}: HSN 481920`, () => inT((ctx) => items.update(ctx, i.id, { hsnCode: '481920', reason: 'Finished goods HSN (folding cartons)' })).then(() => 'set'));
}

await owner.end();
await app.close();
