/**
 * The daily check of the stored progress, once, by hand (core/progress ProgressQueue.reconcile): what the scheduler
 * does where SCHEDULER=true. Run once after migration 0375 on a server without the scheduler: it posts the reusable
 * waste and the blanks at tooling vendors counted before into the stock ledger. Running it again changes nothing.
 *   npm run build && node scripts/reconcile-progress.cjs     (the environment of the API: DATABASE_URL …)
 */
process.env.SCHEDULER = 'false';
process.env.WHATSAPP_ENABLED = 'false';
const { NestFactory } = require('@nestjs/core');
const { AppModule } = require('../dist/app.module');
const { loadEnv } = require('../dist/config/env');
const { DbService } = require('../dist/db/db.service');
const { ProgressQueue } = require('../dist/core/progress/progress-queue.service');

(async () => {
  const app = await NestFactory.createApplicationContext(AppModule.forRoot(loadEnv()), { logger: ['error'] });
  const db = app.get(DbService);
  const { rows } = await db.pool.query('select id, code from tenants where status = 1');
  for (const { id, code } of rows) {
    const fixed = await db.inContext({ tenantId: id }, (ctx) => app.get(ProgressQueue).reconcile(ctx));
    console.log(`${code}: ${fixed.length ? fixed.map((d) => `${d.label}, ${d.field}: ${d.stored} -> ${d.worked}`).join('\n  ') : 'nothing to put right'}`);
  }
  await app.close();
  process.exit(0);
})().catch((e) => { console.error(e); process.exit(1); });
