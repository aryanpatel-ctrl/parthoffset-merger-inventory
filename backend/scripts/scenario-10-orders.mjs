/**
 * Ten orders, order to a complete Job Sheet (backend/docs/scenario-10-orders.md), run against a real database
 * (parthoffset_dev) through the platform's own services and its HTTP API, as the user aryan.patel. Every step is logged
 * with what the system answered; a refusal is kept as a finding, not a stop. Manufacturing after the Job Sheet (the Job
 * Card, its MR and what was bought for it) was removed on 2026-12-24 and is being built again: the run stops at the sheet.
 *
 *   node scripts/scenario-10-orders.mjs <phase>      phase: setup | orders | report
 *   (default: all, in that order). Lines marked FIX check a gap of scenario-10-orders-findings.md
 *
 * Built code only (npm run build first). The API listens on 4612 for the run; the dev API (4604) is not touched.
 */
import { createRequire } from 'node:module';
import { randomBytes } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

const require = createRequire(import.meta.url);
const B = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');
const P = (p) => require(path.join(B, p));
const OUT = process.env.SCENARIO_OUT || '/tmp/scenario-10-orders';
fs.mkdirSync(OUT, { recursive: true });
const PORT = 4612;
const phase = process.argv[2] || 'all';
const state = fs.existsSync(`${OUT}/state.json`) ? JSON.parse(fs.readFileSync(`${OUT}/state.json`, 'utf8')) : {};
const save = () => fs.writeFileSync(`${OUT}/state.json`, JSON.stringify(state, null, 2));
const log = [];
const note = (kind, step, detail) => {
  const line = { at: new Date().toISOString(), kind, step, detail };
  log.push(line);
  console.log(`${kind === 'ok' ? '✓' : kind === 'gap' ? '◆' : kind === 'fail' ? '✗' : '·'} ${step}${detail ? `: ${typeof detail === 'string' ? detail : JSON.stringify(detail)}` : ''}`);
  fs.appendFileSync(`${OUT}/log.jsonl`, `${JSON.stringify(line)}\n`);
};
const step = async (name, fn) => {
  try {
    const out = await fn();
    note('ok', name, out && typeof out === 'object' && !Array.isArray(out) ? out.summary ?? undefined : out);
    return out;
  } catch (e) {
    note('fail', name, String(e?.message || e).slice(0, 400));
    return null;
  }
};

const { loadEnv } = P('dist/config/env.js');
const { createApp } = P('dist/main.js');
const env = loadEnv({
  NODE_ENV: 'development', PORT: String(PORT), TEST_MODE: 'false', OUTBOX_POLL: 'false',
  DATABASE_URL: 'postgres://parthoffset_platform_app:platform_app_local@localhost:5432/parthoffset_dev',
  JWT_SECRET: randomBytes(32).toString('hex'), DEFAULT_TENANT_CODE: 'parth', MAIL_TRANSPORT: 'disabled', WHATSAPP_ENABLED: 'false', WHATSAPP_TRANSPORT: 'disabled',
  PUBLIC_APP_URL: 'http://localhost:3604', CORS_ORIGINS: 'http://localhost:3604', FILE_STORAGE: 'disk', FILE_STORAGE_DIR: `${OUT}/files`,
});
const app = await createApp(env);
app.use((req, _res, next) => { if (req.url === '/admin' || req.url.startsWith('/admin/') || req.url.startsWith('/admin?')) req.url = `/compat${req.url}`; next(); });
await app.listen(PORT);
const get = (p, name) => app.get(P(p)[name], { strict: false });
const svc = {
  db: get('dist/db/db.service.js', 'DbService'), auth: get('dist/modules/auth/auth.service.js', 'AuthService'),
  settings: get('dist/core/settings/settings.service.js', 'SettingsService'),
  orders: get('dist/modules/sales/orders.service.js', 'OrdersService'), flow: get('dist/modules/sales/order-flow.service.js', 'OrderFlowService'),
  sobs: get('dist/modules/sales/sob.service.js', 'SobService'), artworks: get('dist/modules/artwork/artwork.service.js', 'ArtworkService'),
  sheets: get('dist/modules/production/job-sheet.service.js', 'JobSheetService'),
  mrs: get('dist/modules/stock/mr.service.js', 'MrService'), ledger: get('dist/modules/stock/stock-ledger.service.js', 'StockLedgerService'),
  docs: get('dist/core/documents/documents.service.js', 'DocumentService'),
  ink: get('dist/modules/production/ink-calculator.service.js', 'InkCalculatorService'),
  items: get('dist/modules/masters/items.service.js', 'ItemsService'), storage: get('dist/modules/stock/storage-policy.service.js', 'StoragePolicyService'),
};
const { sql } = P('node_modules/drizzle-orm/index.js');
const { legacyId } = P('dist/compat/compat-ids.js');
const schema = P('dist/db/schema/index.js');

// Reads for the run's own lookups and report: the database's owner (local), never for a write
const { Pool } = P('node_modules/pg/lib/index.js');
const owner = new Pool({ connectionString: 'postgres://localhost:5432/parthoffset_dev' });
// The user the run acts as: aryan.patel (Super Admin), its tenant
const [{ tenant_id: tenantId, id: userId }] = (await owner.query(`select tenant_id, id from users where user_name = 'aryan.patel'`)).rows;
const token = await svc.db.forTenant(tenantId, async (tx) => {
  const { eq } = P('node_modules/drizzle-orm/index.js');
  const [u] = await tx.select({ id: schema.users.id, tokenVersion: schema.users.tokenVersion }).from(schema.users).where(eq(schema.users.id, userId)).limit(1);
  return (await svc.auth.openSession(tx, tenantId, u)).accessToken;
});
const who = await svc.auth.principal(token);
const asMe = (work) => svc.db.inContext({ tenantId, userId }, (ctx) => work(ctx, who));
const q = async (text, params = []) => (await owner.query(text, params)).rows;
const api = async (method, p, data) => {
  const r = await fetch(`http://localhost:${PORT}/admin${p}`, { method, headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json', Accept: 'application/json' }, body: data === undefined ? undefined : JSON.stringify(data) });
  let body = null;
  try { body = await r.json(); } catch { body = null; }
  if (r.status >= 400 || body?.status === false) throw new Error(`${method} ${p} → ${r.status}: ${body?.message ?? ''}${body?.errors ? ` ${JSON.stringify(body.errors)}` : ''}`);
  return body?.data;
};
const day = (n = 0) => new Date(Date.now() + n * 864e5).toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' });

// Masters by code / name
const item = async (code) => (await q('select id, name, stock_uom from items where code = $1', [code]))[0];
const supplier = async (name) => (await q('select id, name from suppliers where name = $1', [name]))[0];
const product = async (code) => (await q('select p.id, p.name, p.client_id, p.gsm, p.category_id from products p where p.code = $1', [code]))[0];
const [{ id: plantId, company_id: companyId }] = await q(`select id, company_id from plants where code = 'MAIN'`);
const [{ id: storeId }] = await q(`select id from storage_locations where plant_id = $1 and kind = 'store' order by code limit 1`, [plantId]);
const [{ id: floorId }] = await q(`select id from storage_locations where plant_id = $1 and kind = 'production' order by code limit 1`, [plantId]);
const [{ id: emailMode }] = await q(`select id from order_modes where name = 'EMail'`);
const [{ id: fbbType }] = await q(`select id from paper_types where name = 'FBB'`);
const [{ id: artCardType }] = await q(`select id from paper_types where name = 'Art Card'`);
const [{ id: press }] = await q(`select id from machines where name = 'KOMORI LITHRONE 640'`);

const ORDERS = [
  { n: 1, products: ['P00001BO'], qty: [10000], paper: 'PAPM00005', ups: [8], sheets: 1250, wastage: 100, size: '20 x 28' },
  { n: 2, products: ['P00002BO'], qty: [6000], paper: 'PAPM00005', ups: [6], sheets: 1000, wastage: 80, size: '20 x 28' },
  { n: 3, products: ['P00004BO'], qty: [8000], paper: 'PAPM00005', ups: [8], sheets: 1000, wastage: 80, size: '20 x 28' },
  { n: 4, products: ['P00006BO'], qty: [6000], paper: 'PAPM00015', ups: [6], sheets: 1000, wastage: 80, size: '18 x 23' },
  { n: 5, products: ['P00036BO'], qty: [12000], paper: 'PAPM00003', ups: [12], sheets: 1000, wastage: 80, size: '19.5 x 25' },
  { n: 6, products: ['P00041BO'], qty: [5000], paper: 'PAPM00023', ups: [5], sheets: 1000, wastage: 60, size: '17 x 23' },
  { n: 7, products: ['P00085BO'], qty: [9000], paper: 'PAPM00315', ups: [9], sheets: 1000, wastage: 80, size: '18 x 25', type: 'art' },
  { n: 8, products: ['P00045BO'], qty: [10000], paper: 'PAPM00023', ups: [10], sheets: 1000, wastage: 80, size: '17 x 23' },
  { n: 9, products: ['P00055BO', 'P00057BO'], qty: [4000, 4000], paper: 'PAPM00005', ups: [4, 4], sheets: 1000, wastage: 80, size: '20 x 28' },
  { n: 10, products: ['P00061BO'], qty: [7000], paper: 'PAPM00007', ups: [7], sheets: 1000, wastage: 70, size: '21 x 23' },
];

// ── setup: the masters' missing HSN codes, the floor levels, the opening stock ──
const setup = async () => {
  // The two items every job's material rules add (CTP plates, packing boxes) had no HSN: their standard codes
  for (const [code, hsn] of [['OTH00001', '3701'], ['PKG00001', '4819']]) {
    const it = await item(code);
    await step(`HSN ${hsn} on ${it.name} (${code}), missing in the masters`, () => asMe((ctx) => svc.items.update(ctx, it.id, { hsnCode: hsn })).then((x) => ({ summary: x.hsnCode })));
  }
  const INKS = ['INK00002', 'INK00003', 'INK00004', 'INK00005'];
  // Gap 4: the floor kept between Min 6 and Max 10 Kg of each process ink, filled from the store
  for (const code of INKS) {
    const it = await item(code);
    await step(`floor Min 6 / Max 10 Kg for ${it.name}, filled from the store`, () => asMe((ctx) => svc.storage.save(ctx, { plantId, itemId: it.id, issueLocationId: floorId, floorMin: 6, floorMax: 10, replenishFromLocationId: storeId })).then(() => ({ summary: 'saved' })));
  }
  const opening = [['PAPM00015', storeId, 300, 14], ['PAPM00003', storeId, 2000, 15], ...INKS.map((c) => [c, storeId, 20, 900])];
  for (const [code, loc, qty, rate] of opening) {
    const it = await item(code);
    await step(`opening ${qty} ${it.stock_uom} ${it.name} (${code}) in the store`, () => asMe((ctx) => svc.ledger.post(ctx, {
      postingDate: day(0), reason: 'Opening for the ten-order scenario', lines: [{ movementType: 'opening', itemId: it.id, storageLocationId: loc, quantity: qty, rate }],
    })).then(() => ({ summary: 'posted' })));
  }
  const inks = await Promise.all(INKS.map(item));
  await step('opening 5 Kg of each process ink on the floor (one posting)', () => asMe((ctx) => svc.ledger.post(ctx, {
    postingDate: day(0), reason: 'Opening for the ten-order scenario', lines: inks.map((it) => ({ movementType: 'opening', itemId: it.id, storageLocationId: floorId, quantity: 5, rate: 900 })),
  })).then(() => ({ summary: 'posted' })));
  const trf = await q(`select d.number, d.status, i.name, l.quantity::float8 as q from stock_transfers t join documents d on d.id = t.id join stock_transfer_lines l on l.transfer_id = t.id join items i on i.id = l.item_id where t.to_location_id = $1 order by d.number, i.name`, [floorId]);
  note(trf.length === 4 && trf.every((r) => r.q === 5 && r.status === 'draft') ? 'ok' : 'fail', 'FIX 4: the floor below its Min (5 < 6) asked the store by itself, up to the Max (5 Kg each)', trf);
};

// ── orders: order → SOB → ArtWork → Job Sheet, completed ──
const orders = async () => {
  state.orders = state.orders ?? {};
  for (const o of ORDERS) {
    const key = `O${o.n}`;
    if (state.orders[key]?.sheetId) { note('info', `${key} already made`, state.orders[key].sheetNumber); continue; }
    const made = await step(`${key}: order(s) ${o.products.join(' + ')} for ${o.qty.join(' + ')} pieces`, () => asMe(async (ctx) => {
      const out = { awIds: [] };
      for (const [i, code] of o.products.entries()) {
        const p = await product(code);
        const [order] = await svc.orders.create(ctx, { plantId, orderModeId: emailMode, clientId: p.client_id, productId: p.id, paperTypeId: o.type === 'art' ? artCardType : fbbType, quantity: o.qty[i], poNo: `SCN-${o.n}-${i + 1}`, poDate: day(0), artworkNumber: `SCN-AW-${o.n}-${i + 1}` });
        const { sob } = await svc.flow.completeOrder(ctx, order.id);
        await svc.sobs.update(ctx, sob.id, { processSide: 'front', front: { colors: { c: true, m: true, y: true, k: true, pantone: false }, pantoneInkIds: [] } });
        await svc.flow.completeSob(ctx, sob.id);
        const aw = await svc.artworks.openOfSob(ctx, sob.id);
        await svc.artworks.update(ctx, aw.id, { nvz: ['No'] });
        // Prepress checks done, approved, then locked (Rev3 §01 steps 03-05: the Job Sheet completes only on a locked ArtWork)
        await svc.artworks.setChecks(ctx, aw.id, { checks: Object.fromEntries((await svc.artworks.prepress(ctx, aw.id)).checks.map((c) => [c.key, true])) });
        await svc.artworks.approveInternal(ctx, aw.id, { imageUrl: 'https://res.cloudinary.com/demo/image/upload/scenario-artwork.jpg', note: 'Approved for the ten-order scenario' });
        await svc.artworks.lock(ctx, aw.id, { evidence: 'https://mail.example/client-approval', note: 'Locked for the run' });
        out.awIds.push(aw.id);
        out[`order${i + 1}`] = order.number;
      }
      return out;
    }));
    if (!made) continue;
    // Owner 2026-12-02: no gang jobs: a Job Sheet is for one product, so an order of several products is not run here
    if (o.products.length > 1) { note('info', `${key}: ${o.products.length} products on one sheet`, 'skipped: a Job Sheet is for one product since 2026-12-02'); continue; }
    const paper = await item(o.paper);
    const sheet = await step(`${key}: Job Sheet on ${paper.name} (${o.paper}) ${o.size}, ${o.sheets} sheets + ${o.wastage} wastage`, () => asMe(async (ctx) => {
      const s = await svc.sheets.create(ctx, {
        plantId, paperItemId: paper.id, paperCut: 1, wastage: o.wastage, jobSize: o.size, machineId: press, frontImageUrl: 'https://res.cloudinary.com/demo/image/upload/scenario-front.jpg',
        rows: made.awIds.map((artworkId, i) => ({ artworkId, ups: o.ups[i], productionQty: o.qty[i] })),
      });
      await svc.sheets.complete(ctx, s.id, { withoutPdfReason: 'Scenario: no imposed PDF, inks at 1 Kg a colour' });
      const full = await svc.sheets.get(ctx, s.id);
      return { ...full, summary: `${full.number}: ${full.paperSheets ?? '?'} paper sheets` };
    }));
    if (!sheet) continue;
    state.orders[key] = { ...made, sheetId: sheet.id, sheetNumber: sheet.number };
    save();
  }
};

const report = async () => {
  note('info', 'stock now (store, floor, quarantine; free = no special stock)', await q(`
    select i.code, i.name, l.kind, b.stock_type, sum(b.quantity)::float as qty
    from stock_balances b join items i on i.id = b.item_id join storage_locations l on l.id = b.storage_location_id
    where b.quantity <> 0 group by 1, 2, 3, 4 order by 1, 3`));
  note('info', 'POs', await q(`select d.number, d.status, p.mode_of_transport from purchase_orders p join documents d on d.id = p.id order by 1`));
  note('info', 'floor top-up transfers', await q(`select d.number, d.status, i.name, l.quantity::float8 as q from stock_transfers t join documents d on d.id = t.id join stock_transfer_lines l on l.transfer_id = t.id join items i on i.id = l.item_id order by 1, 3`));
  note('info', 'MRs', await q(`select d.number, d.status, jd.number as job, jd.status as job_status from material_requisitions m join documents d on d.id = m.id left join documents jd on jd.id = m.job_doc_id order by 1`));
};

try {
  if (phase === 'setup' || phase === 'all') await setup();
  if (phase === 'orders' || phase === 'all') await orders();
  if (phase === 'report' || phase === 'all') await report();
} finally {
  save();
  await owner.end();
  await app.close();
}
