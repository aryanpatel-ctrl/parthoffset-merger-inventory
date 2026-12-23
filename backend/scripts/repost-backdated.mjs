/**
 * Repost the back-dated postings made before the repost existed (0315; ERPNext: Repost Item Valuation). Until then a
 * back-dated posting took the lot's rate of the day it was entered, and the movements after its date kept their values.
 * This values those movements again, posting by posting in the order they were entered, as the ledger now does at
 * posting time. Quantities never change; every changed value is kept with its old one in stock_value_reposts.
 *
 *   node scripts/repost-backdated.mjs            dry run: says what would change, changes nothing (rolled back)
 *   node scripts/repost-backdated.mjs --apply    changes it
 *
 * Built code (npm run build first). DATABASE_URL: the app's connection (as the API's); MIGRATION_DATABASE_URL: the
 * owner's, to find the tenants. A posting is back-dated when a movement of one of its lots was entered before it and
 * is dated after it.
 */
import { createRequire } from 'node:module';
import { randomBytes } from 'node:crypto';
import path from 'node:path';

const require = createRequire(import.meta.url);
const B = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');
const P = (p) => require(path.join(B, p));
const APPLY = process.argv.includes('--apply');
if (!process.env.DATABASE_URL || !process.env.MIGRATION_DATABASE_URL) {
  console.error('DATABASE_URL (the app\'s) and MIGRATION_DATABASE_URL (the owner\'s) are required');
  process.exit(2);
}
const { loadEnv } = P('dist/config/env.js');
const { createApp } = P('dist/main.js');
const env = loadEnv({
  NODE_ENV: 'development', PORT: '4616', TEST_MODE: 'false', OUTBOX_POLL: 'false', DATABASE_URL: process.env.DATABASE_URL,
  JWT_SECRET: randomBytes(32).toString('hex'), MAIL_TRANSPORT: 'disabled', WHATSAPP_ENABLED: 'false', WHATSAPP_TRANSPORT: 'disabled',
  PUBLIC_APP_URL: 'http://localhost', CORS_ORIGINS: 'http://localhost', FILE_STORAGE: 'disk', FILE_STORAGE_DIR: '/tmp/repost-backdated-files',
});
const app = await createApp(env);
await app.init();
const get = (p, n) => app.get(P(p)[n], { strict: false });
const db = get('dist/db/db.service.js', 'DbService');
const ledger = get('dist/modules/stock/stock-ledger.service.js', 'StockLedgerService');
const { Pool } = P('node_modules/pg/lib/index.js');
const owner = new Pool({ connectionString: process.env.MIGRATION_DATABASE_URL, max: 1 });
const tenants = (await owner.query(`select id, code from tenants order by code`)).rows;
await owner.end();

class DryRun extends Error {}
let total = 0;
for (const t of tenants) {
  try {
    await db.inContext({ tenantId: t.id }, async (ctx) => {
      const backdated = (await ctx.tx.execute(`
        select d.id, d.company_id, d.posting_date, d.created_at,
               (select number from documents where id = d.id) as number
        from material_documents d
        where exists (
          select 1 from stock_movements m join stock_movements x
            on x.storage_location_id = m.storage_location_id and x.item_id = m.item_id and x.batch = m.batch and x.stock_type = m.stock_type
           and x.special_stock = m.special_stock and x.special_ref = m.special_ref
          where m.material_doc_id = d.id and x.created_at < m.created_at and x.moment > m.moment)
        order by d.created_at, d.id`)).rows;
      for (const d of backdated) {
        const n = await ledger.repost(ctx, d.id, d.company_id);
        total += n;
        const moved = (await ctx.tx.execute(`select coalesce(sum(new_value - old_value), 0)::float as v, count(*)::int as n from stock_value_reposts where cause_doc_id = '${d.id}'`)).rows[0];
        console.log(`${t.code} ${d.number ?? d.id} dated ${d.posting_date}: ${n} movement value(s) changed${n ? ` (net ${moved.v.toFixed(2)})` : ''}`);
      }
      if (!APPLY) throw new DryRun();
    });
  } catch (e) {
    if (!(e instanceof DryRun)) throw e;
  }
}
console.log(APPLY ? `Applied: ${total} movement value(s) changed` : `Dry run: ${total} movement value(s) would change; nothing was changed (run with --apply to change them)`);
await app.close();
