/**
 * New orders taken to manufacturing's door through the platform's own services (owner 2026-11-17: "by the backend, not
 * the screens, fast"): each a new order of a real 350 GSM Box product → its SOB (CMYK front, die cut, pasting; complete)
 * → its ArtWork approved → a Job Sheet (FBB 350 28×20, its UPS, a press, a 4-colour front PDF read for the ink; complete)
 * → its Job Card (extra sheets for the steps' waste) → Create MR → its review approved → Printing Plate and Die Drawing
 * received. It stops there: the job stands ready on 1 Work Orders, its next step Send for material issue.
 *
 *   node scripts/orders-to-work-orders.mjs [count=2]      (built code: npm run build first; the dev API on 4604 is not touched)
 *
 * Runs on parthoffset_dev as aryan.patel; each step in the platform's change log as any user's would be. Stock the jobs
 * need and do not find is added as opening stock (said in the output).
 */
import { createRequire } from 'node:module';
import { randomBytes } from 'node:crypto';
import path from 'node:path';

const require = createRequire(import.meta.url);
const B = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');
const P = (p) => require(path.join(B, p));
const COUNT = Number(process.argv[2] || 2);
const { loadEnv } = P('dist/config/env.js');
const { createApp } = P('dist/main.js');
const env = loadEnv({
  NODE_ENV: 'development', PORT: '4615', TEST_MODE: 'false', OUTBOX_POLL: 'false',
  DATABASE_URL: 'postgres://parthoffset_platform_app:platform_app_local@localhost:5432/parthoffset_dev',
  JWT_SECRET: randomBytes(32).toString('hex'), DEFAULT_TENANT_CODE: 'parth', MAIL_TRANSPORT: 'disabled', WHATSAPP_ENABLED: 'false', WHATSAPP_TRANSPORT: 'disabled',
  PUBLIC_APP_URL: 'http://localhost:3604', CORS_ORIGINS: 'http://localhost:3604', FILE_STORAGE: 'disk', FILE_STORAGE_DIR: '/tmp/orders-to-work-orders-files',
});
const app = await createApp(env);
await app.init();
const get = (p, n) => app.get(P(p)[n], { strict: false });
const db = get('dist/db/db.service.js', 'DbService');
const svc = {
  orders: get('dist/modules/sales/orders.service.js', 'OrdersService'),
  flow: get('dist/modules/sales/order-flow.service.js', 'OrderFlowService'),
  sobs: get('dist/modules/sales/sob.service.js', 'SobService'),
  artworks: get('dist/modules/artwork/artwork.service.js', 'ArtworkService'),
  ink: get('dist/modules/production/ink-calculator.service.js', 'InkCalculatorService'),
  sheets: get('dist/modules/production/job-sheet.service.js', 'JobSheetService'),
  cards: get('dist/modules/production/job-card.service.js', 'JobCardService'),
  demands: get('dist/modules/production/job-demand.service.js', 'JobDemandService'),
  steps: get('dist/modules/process-steps/process-steps.service.js', 'ProcessStepsService'),
  jobs: get('dist/modules/manufacturing/production-job.service.js', 'ProductionJobService'),
  ledger: get('dist/modules/stock/stock-ledger.service.js', 'StockLedgerService'),
};
const { Pool } = P('node_modules/pg/lib/index.js');
const owner = new Pool({ connectionString: 'postgres://localhost:5432/parthoffset_dev' });
const q = async (t, p = []) => (await owner.query(t, p)).rows;
const [{ tenant_id: tenantId, id: userId }] = await q(`select tenant_id, id from users where user_name = 'aryan.patel'`);
const inT = (work) => db.inContext({ tenantId, userId }, work);
const say = (ok, what, detail = '') => console.log(`${ok ? '✓' : '✗'} ${what}${detail ? `: ${detail}` : ''}`);

// A 4-colour front PDF, as the live run's (its four process colours read for the ink)
const code = '1 0 0 0 k 0 0 250 1000 re f 0 1 0 0 k 250 0 250 1000 re f 0 0 1 0 k 500 0 250 1000 re f 0 0 0 1 k 750 0 250 1000 re f';
const cmykPdf = Buffer.from(`%PDF-1.4\n1 0 obj<</Type/Catalog/Pages 2 0 R>>endobj\n2 0 obj<</Type/Pages/Kids[3 0 R]/Count 1>>endobj\n3 0 obj<</Type/Page/Parent 2 0 R/MediaBox[0 0 1000 1000]/Contents 4 0 R/Resources<<>>>>endobj\n4 0 obj<</Length ${code.length}>>stream\n${code}\nendstream\nendobj\ntrailer<</Root 1 0 R>>\n%%EOF\n`);

const [plant] = await q(`select id from plants order by code limit 1`);
const [store] = await q(`select id from storage_locations where plant_id = $1 and kind = 'store' and status = 1 order by code limit 1`, [plant.id]);
const [paper] = await q(`select id, name from items where code = 'PAPM00005'`);
const [box] = await q(`select id from categories where name = 'Box'`);
const [mode] = await q(`select id from order_modes where status = 1 order by name limit 1`);
const presses = await q(`select id, name from machines where status = 1 and 'printing' = any(operation_kinds) and name in ('KOMORI LITHRONE 640', 'ManRoland-300') order by name`);
const [pasting] = await q(`select id, name from process_options where kind = 'pesting' and status = 1 order by name limit 1`);
const [glue] = await q(`select id from items where code = 'INK00006' and status = 1`); // Pasting Glue
// Real 350 GSM Box products with a size and a rate, each of another client, not ordered yet today
const products = await q(`select p.id, p.name, p.code as product_code, p.client_id from products p
  where p.category_id = $1 and p.gsm = 350 and p.status = 1 and p.size is not null and p.rate is not null and p.client_id is not null
    and not exists (select 1 from orders_received o where o.product_id = p.id)
  order by md5(p.id::text || now()::date::text) limit $2`, [box.id, COUNT * 4]);
const seen = new Set();
const picked = products.filter((p) => !seen.has(p.client_id) && seen.add(p.client_id)).slice(0, COUNT);
const tag = Date.now().toString(36).slice(-4).toUpperCase();

for (const [i, p] of picked.entries()) {
  const quantity = [6000, 10000, 12000, 8000, 15000][i % 5];
  const ups = [8, 10, 6, 12, 9][i % 5];
  const press = presses[i % presses.length];
  console.log(`\nJob ${i + 1}: ${p.product_code} ${p.name}, ${quantity} pieces at ${ups} UPS on ${press.name}`);
  try {
    const result = await inT(async (ctx) => {
      const [order] = await svc.orders.create(ctx, { plantId: plant.id, orderModeId: mode.id, clientId: p.client_id, productId: p.id, categoryId: box.id, quantity, poNo: `BK-${tag}-${i + 1}`, artworkNumber: `AW-BK-${tag}-${i + 1}` });
      const { sob } = await svc.flow.completeOrder(ctx, order.id);
      await svc.sobs.update(ctx, sob.id, { processSide: 'front', front: { colors: { c: true, m: true, y: true, k: true, pantone: false }, pantoneInkIds: [] }, dieCut: true, ...(pasting ? { pestingId: pasting.id } : {}) });
      await svc.flow.completeSob(ctx, sob.id);
      const aw = await svc.artworks.openOfSob(ctx, sob.id);
      await svc.artworks.update(ctx, aw.id, { nvz: ['No'] });
      await svc.artworks.approveInternal(ctx, aw.id, { imageUrl: 'https://res.cloudinary.com/demo/image/upload/sample.jpg', note: 'Approved for the backend run (owner 2026-11-17)' });
      const reading = await svc.ink.keep(ctx, `BK-${tag}-${i + 1}-front.pdf`, await svc.ink.measure({ originalname: `BK-${tag}-${i + 1}-front.pdf`, buffer: cmykPdf }));
      const sheetQty = Math.ceil(quantity / ups);
      const sheet = await svc.sheets.create(ctx, {
        plantId: plant.id, paperItemId: paper.id, paperCut: 1, wastage: 0, jobSize: '28 x 20', machineId: press.id, frontImageUrl: 'https://res.cloudinary.com/demo/image/upload/sample.jpg', frontInkReadingId: reading.id,
        rows: [{ artworkId: aw.id, ups, productionQty: quantity }],
      });
      await svc.sheets.complete(ctx, sheet.id, {});
      const card = await svc.cards.generate(ctx, { jobSheetId: sheet.id });
      // Extra sheets for the steps' waste (each step's machine waste is part fixed: 12% and 80 sheets), so the steps give
      // the whole order; the glue the pasting takes typed in the Material for this job box, as the store would
      await svc.cards.update(ctx, card.id, { wastage: Math.ceil(sheetQty * 0.12) + 80, reason: 'Extra sheets for the steps\' waste' });
      if (pasting && glue) await svc.cards.addMaterial(ctx, card.id, { itemId: glue.id, quantity: Math.max(2, Math.ceil(quantity / 2000)), remark: 'Pasting' });
      // Printing Plate and Die Drawing: made from the sheet and received
      for (const kind of ['printing_plate', 'die_drawing']) {
        const made = await svc.steps.makeFromSheet(ctx, { jobSheetId: sheet.id, kind });
        for (const s of made.steps) await svc.steps.markDone(ctx, s.id, { note: 'Received for the backend run' });
      }
      return { orderId: order.id, sobNumber: sob.number, cardId: card.id, cardNumber: card.number, sheetNumber: sheet.number, sheetQty };
    });
    say(true, 'order → SOB → ArtWork → Job Sheet → Job Card, plate and die received', `${result.sheetNumber}, Job Card ${result.cardNumber}`);

    // Its MR: what the Job Card asks, its stock topped up where the store is short, then approved at its review
    const mr = await inT((ctx) => svc.demands.createMr(ctx, result.cardId));
    const needs = await inT((ctx) => svc.cards.materials(ctx, result.cardId));
    const short = needs.materials.filter((m) => m.short > 0);
    if (short.length) {
      await inT((ctx) => svc.ledger.post(ctx, { lines: short.map((m) => ({ movementType: 'opening', itemId: m.itemId, storageLocationId: store.id, quantity: Math.ceil(m.short * 1.1 * 1000) / 1000 + (m.uom === 'Kg' ? 0.1 : 0), rate: 1 })) }));
      say(true, 'opening stock added where the store was short', short.map((m) => `${m.itemName} ${m.short} ${m.uom}`).join(', '));
    }
    await inT((ctx) => svc.demands.review(ctx, mr.id, 'approve'));
    say(true, `${mr.number} made and approved`);
    const check = await inT((ctx) => svc.jobs.check(ctx, result.cardId));
    const blocks = check.items.filter((x) => x.state === 'block');
    say(!blocks.length, `${result.cardNumber} on 1 Work Orders`, blocks.length ? `still blocked: ${blocks.map((b) => `${b.label}: ${b.detail}`).join('; ')}` : `ready to Send for material issue${check.items.some((x) => x.state === 'warn') ? ` (to check: ${check.items.filter((x) => x.state === 'warn').map((x) => x.detail).join('; ')})` : ''}`);
  } catch (e) {
    say(false, `job ${i + 1}`, String(e?.message || e).slice(0, 400));
  }
}
await owner.end();
await app.close();
process.exit(0);
