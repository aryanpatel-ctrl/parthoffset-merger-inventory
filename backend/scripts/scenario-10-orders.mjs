/**
 * Ten orders, order to store stock (backend/docs/scenario-10-orders.md), run against a real database (parthoffset_dev)
 * through the platform's own services and its HTTP API, as the user claude.test. Every step is logged with what the
 * system answered; a refusal is kept as a finding, not a stop.
 *
 *   node scripts/scenario-10-orders.mjs <phase>      phase: setup | orders | buy | report (default: all, in order)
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
  sheets: get('dist/modules/production/job-sheet.service.js', 'JobSheetService'), cards: get('dist/modules/production/job-card.service.js', 'JobCardService'),
  gangs: get('dist/modules/production/gang-job.service.js', 'GangJobService'), demands: get('dist/modules/production/job-demand.service.js', 'JobDemandService'),
  mrs: get('dist/modules/stock/mr.service.js', 'MrService'), ledger: get('dist/modules/stock/stock-ledger.service.js', 'StockLedgerService'),
  docs: get('dist/core/documents/documents.service.js', 'DocumentService'),
  ink: get('dist/modules/production/ink-calculator.service.js', 'InkCalculatorService'),
};
const { sql } = P('node_modules/drizzle-orm/index.js');
const { legacyId } = P('dist/compat/compat-ids.js');
const schema = P('dist/db/schema/index.js');

// Reads for the run's own lookups and report: the database's owner (local), never for a write
const { Pool } = P('node_modules/pg/lib/index.js');
const owner = new Pool({ connectionString: 'postgres://localhost:5432/parthoffset_dev' });
// The user the run acts as: claude.test (Super Admin), its tenant
const [{ tenant_id: tenantId, id: userId }] = (await owner.query(`select tenant_id, id from users where user_name = 'claude.test'`)).rows;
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

// ── setup: the owner's flow settings, the opening stock ──
const setup = async () => {
  await step('setting production.demand_on_button = true (owner 2026-11-11: the Job Card\'s Create MR)', () => asMe((ctx) => svc.settings.set(ctx, 'production.demand_on_button', true)));
  await step('setting production.demand_review = true (owner 2026-11-11: an MR waits for its review)', () => asMe((ctx) => svc.settings.set(ctx, 'production.demand_review', true)));
  const opening = [
    ['PAPM00015', storeId, 300, 14], ['PAPM00003', storeId, 2000, 15],
    ...['INK00002', 'INK00003', 'INK00004', 'INK00005'].flatMap((c) => [[c, storeId, 20, 900], [c, floorId, 5, 900]]),
  ];
  for (const [code, loc, qty, rate] of opening) {
    const it = await item(code);
    await step(`opening ${qty} ${it.stock_uom} ${it.name} (${code}) in ${loc === storeId ? 'the store' : 'the floor'}`, () => asMe((ctx) => svc.ledger.post(ctx, {
      postingDate: day(0), reason: 'Opening for the ten-order scenario', lines: [{ movementType: 'opening', itemId: it.id, storageLocationId: loc, quantity: qty, rate }],
    })).then(() => ({ summary: 'posted' })));
  }
};

// ── orders: order → SOB → ArtWork → Job Sheet (→ Gang Job) → Job Card → its MR (Create MR) ──
const orders = async () => {
  state.orders = state.orders ?? {};
  for (const o of ORDERS) {
    const key = `O${o.n}`;
    if (state.orders[key]?.cardId) { note('info', `${key} already made`, state.orders[key].cardNumber); continue; }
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
        await svc.artworks.approveInternal(ctx, aw.id, { imageUrl: 'https://res.cloudinary.com/demo/image/upload/scenario-artwork.jpg', note: 'Approved for the ten-order scenario' });
        out.awIds.push(aw.id);
        out[`order${i + 1}`] = order.number;
      }
      return out;
    }));
    if (!made) continue;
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
    if (o.products.length > 1) {
      await step(`${key}: Gang Job for the ganged sheet, submitted and approved`, () => asMe(async (ctx, me) => {
        const g = await svc.gangs.create(ctx, { jobSheetId: sheet.id });
        await svc.gangs.submit(ctx, g.id);
        await svc.gangs.decide(ctx, me, g.id, 'approve', 'Approved for the scenario');
        return { summary: g.number };
      }));
    }
    const card = await step(`${key}: Job Card from ${sheet.number}`, () => asMe(async (ctx) => {
      const c = await svc.cards.generate(ctx, { jobSheetId: sheet.id });
      return { ...c, summary: c.number };
    }));
    if (!card) continue;
    const mr = await step(`${key}: Create MR on ${card.number}`, () => asMe(async (ctx) => {
      const res = await svc.demands.createMr(ctx, card.id);
      return { ...res, summary: JSON.stringify(res).slice(0, 200) };
    }));
    state.orders[key] = { ...made, sheetId: sheet.id, sheetNumber: sheet.number, cardId: card.id, cardNumber: card.number, mr: mr ? true : false };
    save();
  }
};

// ── order 9: the gang job as a real one is made: its imposed PDF (the shared ink measured), each product's separated sheet ──
const gang = async () => {
  state.orders = state.orders ?? {};
  if (!state.orders.O9?.sheetId) {
    const [js] = await q(`select d.id, d.number from documents d where d.doc_type = 'JS' and d.number = 'JS-2026-0009'`);
    if (!js) { note('fail', 'O9: no Job Sheet to gang', ''); return; }
    state.orders.O9 = { sheetId: js.id, sheetNumber: js.number };
  }
  const st = state.orders.O9;
  if (st.cardId) { note('info', 'O9 already has its Job Card', st.cardNumber); return; }
  const { PDFDocument } = P('node_modules/pdf-lib/cjs/index.js');
  const doc = await PDFDocument.create();
  const page = doc.addPage([1440, 2016]);
  // Four process colours, each a quarter of the sheet (as the tests' CMYK PDF)
  const ops = '1 0 0 0 k 0 0 360 2016 re f 0 1 0 0 k 360 0 360 2016 re f 0 0 1 0 k 720 0 360 2016 re f 0 0 0 1 k 1080 0 360 2016 re f';
  const stream = doc.context.flateStream(ops);
  page.node.set(P('node_modules/pdf-lib/cjs/index.js').PDFName.of('Contents'), doc.context.register(stream));
  const pdf = Buffer.from(await doc.save());
  const reading = await step('O9: the imposed PDF read for its ink (CMYK)', () => asMe(async (ctx) => {
    const measured = await svc.ink.measure({ originalname: 'JS-2026-0009-front.pdf', buffer: pdf });
    const kept = await svc.ink.keep(ctx, 'JS-2026-0009-front.pdf', measured);
    return { ...kept, summary: kept.plates?.map((x) => `${x.name} ${x.coveragePct}%`).join(', ') };
  }));
  if (!reading) return;
  const ok = await step('O9: Job Sheet reopened, its PDF and each product\'s separated sheet (10 x 28 in, 2 from the 20 x 28 paper), completed again', () => asMe(async (ctx) => {
    await svc.sheets.reopen(ctx, st.sheetId, 'Its imposed PDF and the separated sheets for the gang');
    const sheet = await svc.sheets.get(ctx, st.sheetId);
    await svc.sheets.update(ctx, st.sheetId, {
      frontInkReadingId: reading.id,
      rows: sheet.rows.map((r) => ({ artworkId: r.artworkId, ups: r.ups, productionQty: r.productionQty, separatedWidthIn: 10, separatedLengthIn: 28, separatedSheetsPerParent: 1 })),
    });
    await svc.sheets.complete(ctx, st.sheetId, {});
    return { summary: 'complete' };
  }));
  if (!ok) return;
  const g = await step('O9: Gang Job submitted and approved', () => asMe(async (ctx, me) => {
    const made = await svc.gangs.create(ctx, { jobSheetId: st.sheetId }).catch(async () => {
      const [g0] = await q(`select g.id, d.number from gang_jobs g join documents d on d.id = g.id where g.sheet_id = $1`, [st.sheetId]);
      return g0;
    });
    const before = await svc.gangs.get(ctx, made.id);
    if (before.status === 'draft') await svc.gangs.submit(ctx, made.id);
    if ((await svc.gangs.get(ctx, made.id)).status === 'pending_approval') await svc.gangs.decide(ctx, me, made.id, 'approve', 'Approved for the scenario');
    return { summary: `${before.number}: ${(await svc.gangs.get(ctx, made.id)).status}` };
  }));
  if (!g) return;
  const card = await step('O9: Job Card from the ganged sheet', () => asMe(async (ctx) => { const c = await svc.cards.generate(ctx, { jobSheetId: st.sheetId }); return { ...c, summary: c.number }; }));
  if (!card) return;
  await step(`O9: Create MR on ${card.number}`, () => asMe(async (ctx) => { const r = await svc.demands.createMr(ctx, card.id); return { summary: `${r.number} ${r.status}` }; }));
  Object.assign(st, { cardId: card.id, cardNumber: card.number, mr: true });
  save();
};

// ── review: each Job Card's MR approved (its review, item by item, all approved); what each line holds and is short ──
const review = async () => {
  const mrs = await q(`select m.id, d.number, d.status, jd.number as job from material_requisitions m join documents d on d.id = m.id left join documents jd on jd.id = m.job_doc_id where m.system_demand order by d.number`);
  for (const m of mrs) {
    if (m.status === 'pending_approval') {
      await step(`${m.number} (${m.job}): approved at its review`, async () => {
        const res = await api('POST', `/inventory/material-requisition/${legacyId(m.id)}/approve`, { comment: 'Approved for the ten-order scenario' });
        return { summary: `${res?.stockShortfalls?.length ?? 0} short` };
      });
    }
    const full = await api('GET', `/inventory/material-requisition/${legacyId(m.id)}`);
    const lines = (full.items ?? []).map((l) => ({
      item: l.itemName, uom: l.unit, need: l.quantity ?? l.requestedQty, approved: l.approvedQty, held: l.reservedQty ?? l.heldQty, free: l.availableQty, short: l.shortQty ?? l.toRfq, status: l.lineStatus ?? l.status,
    }));
    note('info', `${m.number} (${m.job}) lines`, lines);
  }
};

const plan = async () => {
  const mrs = await q(`select m.id, d.number, jd.number as job from material_requisitions m join documents d on d.id = m.id left join documents jd on jd.id = m.job_doc_id where m.system_demand order by d.number`);
  for (const m of mrs) {
    const p = await api('GET', `/inventory/material-requisition/${legacyId(m.id)}/rfq-plan`).catch((e) => ({ error: e.message }));
    const lines = (p?.items ?? p?.lines ?? p ?? []);
    note('info', `${m.number} (${m.job}) RFQ plan`, Array.isArray(lines) ? lines.map((l) => ({ item: l.itemName, need: l.need ?? l.required, toBuy: l.toBuy, held: l.reservedQty ?? l.held, free: l.availableStock ?? l.available, send: l.sendPending })) : lines);
  }
};

// ── buy: each MR sent for RFQ; one RFQ an item (the shared paper's four MRs on one line); quotes; review; PO ──
const V = { V1: 'Arham Papers', V2: 'Asian Papers', V3: 'Shree Ashtavinayak Papers Pvt.Ltd', V4: 'Shree Gajanan Paper Corporation' };
const jmd = async (n) => (await q(`select m.id, d.number from material_requisitions m join documents d on d.id = m.id where d.number = $1`, [n]))[0];
const BUYS = [
  { key: 'PA', item: 'PAPM00005', from: [['JMD-2026-0001', 0], ['JMD-2026-0002', 0], ['JMD-2026-0003', 0], ['JMD-2026-0010', 0]], quotes: { V1: 16.5, V2: 16.0, V3: 15.2 }, pick: 'V2' },
  { key: 'PB', item: 'PAPM00015', from: [['JMD-2026-0004', 0]], quotes: { V1: 14.5, V2: 15.0 }, pick: 'V1' },
  { key: 'PD', item: 'PAPM00315', from: [['JMD-2026-0007', 0]], quotes: { V1: 14.2, V2: 14.0, V4: 13.8 }, pick: 'V4' },
  { key: 'PE', item: 'PAPM00023', from: [['JMD-2026-0006', 0], ['JMD-2026-0008', 0]], quotes: { V1: 15.8 }, pick: 'V1' },
  { key: 'PF', item: 'PAPM00007', from: [['JMD-2026-0009', 0]], quotes: { V2: 16.0 }, pick: 'V2' },
];
const buy = async () => {
  state.buys = state.buys ?? {};
  // Every Job Card's MR: its short lines sent for RFQ
  for (let n = 1; n <= 10; n += 1) {
    const m = await jmd(`JMD-2026-${String(n).padStart(4, '0')}`);
    if (state.sent?.[m.number]) continue;
    const ok = await step(`${m.number}: send for RFQ`, () => api('POST', `/inventory/material-requisition/${legacyId(m.id)}/send-for-rfq`, {}).then((r) => ({ summary: JSON.stringify(r).slice(0, 160) })));
    if (ok) { state.sent = { ...(state.sent ?? {}), [m.number]: true }; save(); }
  }
  for (const b of BUYS) {
    const st = state.buys[b.key] = state.buys[b.key] ?? {};
    const it = await item(b.item);
    const sources = [];
    for (const [number, index] of b.from) {
      const m = await jmd(number);
      const [ml] = await q('select id, quantity from mr_lines where mr_id = $1 and line_no = $2', [m.id, index + 1]);
      sources.push({ materialRequisition: legacyId(m.id), mrItemIndex: index, mrLineId: ml.id, mr: number });
    }
    // The RFQ: made once (found again by its MR lines)
    if (!st.rfqId) {
      const [found] = await q('select r.id from rfq_lines l join rfqs r on r.id = l.rfq_id join documents d on d.id = r.id where l.mr_line_id = $1 and d.status <> $2 limit 1', [sources[0].mrLineId, 'cancelled']);
      if (found) st.rfqId = legacyId(found.id);
    }
    const sup = {};
    for (const k of Object.keys(b.quotes)) sup[k] = await supplier(V[k]);
    if (!st.rfqId) {
      const plans = [];
      for (const x of sources) {
        const p = await api('GET', `/inventory/material-requisition/${x.materialRequisition}/rfq-plan`);
        plans.push((p.items ?? p)[x.mrItemIndex].toBuy);
      }
      const rfq = await step(`${b.key}: one RFQ for ${it.name}, ${sources.map((x, i) => `${x.mr} ${plans[i]}`).join(' + ')} sheets, to ${Object.keys(b.quotes).join(', ')}`, () => api('POST', '/inventory/rfq', {
        materialRequisition: sources[0].materialRequisition, validUntil: day(5), suppliers: Object.values(sup).map((x) => ({ supplier: legacyId(x.id) })),
        items: [{ itemType: 'paper', itemName: it.name, quantity: plans.reduce((t, x) => t + x, 0), unit: 'Sheets', sources: sources.map((x, i) => ({ materialRequisition: x.materialRequisition, mrItemIndex: x.mrItemIndex, quantity: plans[i] })) }],
      }).then((r) => ({ ...r, summary: `${r.rfqNumber ?? ''}` })));
      if (!rfq) continue;
      st.rfqId = rfq._id;
      await step(`${b.key}: RFQ sent (by hand)`, () => api('POST', `/inventory/rfq/${st.rfqId}/send`, { sendVia: 'manual' }).then(() => ({ summary: 'sent' })));
      save();
    }
    const rfq = await api('GET', `/inventory/rfq/${st.rfqId}`);
    const lines = rfq.items ?? [];
    note('info', `${b.key}: ${rfq.rfqNumber} lines (one per MR line)`, lines.map((l) => ({ item: l.itemName, qty: l.quantity, mr: l.materialRequisition?.requisitionNo ?? l.mrNumber ?? l.sourceMr })));
    // Each supplier quotes every line (the same rate)
    st.quotes = st.quotes ?? {};
    for (const [k, rate] of Object.entries(b.quotes)) {
      if (st.quotes[k]) continue;
      const qt = await step(`${b.key}: ${V[k]} quotes ₹${rate} a sheet on its ${lines.length} line(s)`, () => api('POST', `/inventory/rfq/${st.rfqId}/quote`, {
        supplier: legacyId(sup[k].id), validUntil: day(30), items: lines.map((l, i) => ({ rfqItemIndex: i, itemName: it.name, quotedQty: l.quantity, unit: 'Sheets', rate })),
      }).then((r) => ({ ...r, summary: `quote ${(r.quote ?? r)?.quoteNumber ?? ''}` })));
      if (qt) { st.quotes[k] = (qt.quote ?? qt)._id; save(); }
    }
    if (!st.csId) {
      const cs = await step(`${b.key}: sent for Quotation Review`, () => api('POST', `/inventory/rfq/${st.rfqId}/send-for-review`, {}).then((r) => ({ ...r, summary: r.reviewNumber ?? '' })));
      if (!cs) continue;
      st.csId = cs._id;
      await step(`${b.key}: ${V[b.pick]} selected on review`, () => api('POST', `/inventory/quotation-review/${st.csId}/select`, { quoteId: st.quotes[b.pick], selectionReason: b.key === 'PA' ? 'Lowest local rate (V3 cheaper but IGST and freight from Maharashtra)' : 'Best rate' }).then(() => ({ summary: 'selected' })));
      save();
    }
    if (!st.poId) {
      const made = await step(`${b.key}: Send for PO`, () => api('POST', `/inventory/quotation-review/${st.csId}/send-for-po`, {}).then((r) => ({ ...r, summary: `${(r?.purchaseOrders ?? []).length} draft PO(s)` })));
      const po = made?.purchaseOrders?.[0];
      if (!po) continue;
      st.poId = po._id;
      save();
    }
    let full = await api('GET', `/inventory/purchase-order/${st.poId}`);
    if (full.poStatus === 'draft') {
      await step(`${b.key}: the draft PO's mode of transport (road) and delivery date, then sent to the vendor`, async () => {
        await api('PUT', `/inventory/purchase-order/${st.poId}`, { modeOfTransport: 'road', expectedDeliveryDate: day(5) });
        await api('POST', `/inventory/purchase-order/${st.poId}/send-to-vendor`, { sendVia: 'manual' });
        full = await api('GET', `/inventory/purchase-order/${st.poId}`);
        return { summary: `${full.poNumber} ${full.poStatus}` };
      });
    }
    full = await api('GET', `/inventory/purchase-order/${st.poId}`);
    st.poNumber = full.poNumber;
    note('info', `${b.key}: ${full.poNumber}`, { status: full.poStatus, supplier: full.supplier?.supplierName ?? full.supplierName, lines: (full.items ?? []).map((l) => ({ qty: l.quantity, rate: l.rate, mr: l.materialRequisition?.requisitionNo ?? l.mrNumber })), subtotal: full.subtotal, cgst: full.cgstAmount ?? full.cgst, sgst: full.sgstAmount ?? full.sgst, igst: full.igstAmount ?? full.igst, total: full.totalAmount ?? full.grandTotal });
    save();
  }
};

// ── receive: gate entry → GRN → QC → posted to stock; PD in two deliveries; PE with a QC rejection, its return and debit note ──
const DELIVERIES = [
  { key: 'PA', parts: [{ challan: 'AP/4410', qty: null }] },
  { key: 'PB', parts: [{ challan: 'AR/118', qty: null }] },
  { key: 'PD', parts: [{ challan: 'SG/77', qty: [600] }, { challan: 'SG/81', qty: [480] }] },
  { key: 'PE', parts: [{ challan: 'AR/131', qty: null, reject: [100, 100] }] },
];
const receive = async () => {
  state.received = state.received ?? {};
  for (const d of DELIVERIES) {
    const b = state.buys?.[d.key];
    if (!b?.poId) { note('fail', `${d.key}: no PO to receive`, ''); continue; }
    for (const [pi, part] of d.parts.entries()) {
      const tag = `${d.key}#${pi + 1}`;
      if (state.received[tag]) continue;
      const po = await api('GET', `/inventory/purchase-order/${b.poId}`);
      const lines = po.items ?? [];
      const qtyOf = (i) => (part.qty ? (part.qty[i] ?? 0) : lines[i].pendingQty ?? lines[i].quantity);
      const gate = await step(`${tag}: gate entry for ${po.poNumber}, challan ${part.challan}`, () => api('POST', '/inventory/gate-entries', {
        purchaseOrder: b.poId, vehicleNumber: 'GJ01AB1234', challanNumber: part.challan, items: lines.map((l, i) => ({ poItemId: String(l._id), challanQty: qtyOf(i) })).filter((x) => x.challanQty > 0),
      }).then((r) => ({ ...r, summary: r.gateEntryNumber })));
      if (!gate) continue;
      const grn = await step(`${tag}: GRN into the store`, () => api('POST', '/inventory/grn', {
        purchaseOrder: b.poId, gateEntry: gate._id, receiptDate: day(0), items: lines.map((l, i) => ({ poItemIndex: i, receivedQty: qtyOf(i), storageLocation: legacyId(storeId), batchNumber: `${d.key}-${pi + 1}-${i + 1}` })).filter((x) => x.receivedQty > 0),
      }).then((r) => ({ ...r, summary: r.grnNumber })));
      if (!grn) continue;
      const g0 = await api('GET', `/inventory/grn/${grn._id}`);
      await step(`${tag}: ${g0.grnNumber} sent to QC`, () => api('POST', `/inventory/grn/${grn._id}/submit-qc`, {}).then(() => ({ summary: 'in QC' })));
      const g1 = await api('GET', `/inventory/grn/${grn._id}`);
      await step(`${tag}: QC ${part.reject ? `rejects ${part.reject.join(' + ')} sheets (moisture)` : 'accepts all'}`, () => api('POST', `/inventory/grn/${grn._id}/complete-qc`, {
        items: (g1.items ?? []).map((l, i) => {
          const rej = part.reject?.[i] ?? 0;
          return { itemIndex: i, acceptedQty: Number(l.receivedQty) - rej, rejectedQty: rej, ...(rej ? { rejectionReasonCode: 'moisture_high' } : {}) };
        }),
      }).then(() => ({ summary: 'decided' })));
      await step(`${tag}: ${g0.grnNumber} posted to stock`, () => api('POST', `/inventory/grn/${grn._id}/post`, {}).then(() => ({ summary: 'posted' })));
      const after = await api('GET', `/inventory/purchase-order/${b.poId}`);
      note('info', `${tag}: ${after.poNumber} after it`, { status: after.poStatus, lines: (after.items ?? []).map((l) => ({ ordered: l.quantity, received: l.receivedQty, pending: l.pendingQty })) });
      state.received[tag] = { grnId: grn._id, grnNumber: g0.grnNumber };
      save();
    }
  }
};

// PE's GRN left in QC by the first run: its QC finished (100 + 100 rejected, moisture)
const qcpe = async () => {
  const [g] = await q(`select g.id, d.number, d.status from grns g join documents d on d.id = g.id where d.number = 'GRN-2026-0005'`);
  const full = await api('GET', `/inventory/grn/${legacyId(g.id)}`);
  await step(`PE#1: ${g.number} QC rejects 100 + 100 sheets (moisture content high)`, () => api('POST', `/inventory/grn/${legacyId(g.id)}/complete-qc`, {
    items: (full.items ?? []).map((l, i) => ({ itemIndex: i, acceptedQty: Number(l.receivedQty) - 100, rejectedQty: 100, rejectionReasonCode: 'moisture_high' })),
  }).then(() => ({ summary: 'decided' })));
  const after = await api('GET', `/inventory/grn/${legacyId(g.id)}`);
  note('info', `PE#1: ${g.number} after QC`, { status: after.grnStatus ?? after.status, lines: (after.items ?? []).map((l) => ({ received: l.receivedQty, accepted: l.acceptedQty, rejected: l.rejectedQty })) });
  if (!['completed', 'posted'].includes(String(after.grnStatus))) await step(`PE#1: ${g.number} posted to stock`, () => api('POST', `/inventory/grn/${legacyId(g.id)}/post`, {}).then(() => ({ summary: 'posted' })));
  const po = await api('GET', `/inventory/purchase-order/${state.buys.PE.poId}`);
  note('info', `PE#1: ${po.poNumber} after it`, { status: po.poStatus, lines: (po.items ?? []).map((l) => ({ ordered: l.quantity, received: l.receivedQty, pending: l.pendingQty })) });
  const pr = await api('GET', `/inventory/purchase-return/by-grn/${legacyId(g.id)}`).catch((e) => ({ error: e.message }));
  note('info', 'PE#1: its purchase return', pr);
  state.received['PE#1'] = { grnId: legacyId(g.id), grnNumber: g.number };
  save();
};

// ── PE's return: all 200 go back, the vendor's decision a debit note; the goods sent back ──
const returnpe = async () => {
  const [r] = await q(`select pr.id, d.number, d.status from purchase_returns pr join documents d on d.id = pr.id order by d.number limit 1`);
  const id = legacyId(r.id);
  const full = await api('GET', `/inventory/purchase-return/${id}`);
  if (full.returnStatus === 'draft') {
    await step(`${r.number}: reviewed, all 200 rejected sheets go back (none kept, retested or scrapped)`, () => api('POST', `/inventory/purchase-return/${id}/review`, {
      lines: (full.items ?? []).map((l) => ({ lineId: l._id, keep: 0, retest: 0, scrap: 0 })), note: 'Moisture: back to the vendor',
    }).then((x) => ({ summary: x?.returnStatus })));
  }
  const reviewed = await api('GET', `/inventory/purchase-return/${id}`);
  if (['reviewed', 'pending_dispatch', 'ready'].includes(String(reviewed.returnStatus)) || !reviewed.sentAt) {
    await step(`${r.number}: sent to the vendor`, () => api('POST', `/inventory/purchase-return/${id}/send-to-vendor`, { sendVia: 'manual' }).then((x) => ({ summary: x?.returnStatus })));
  }
  await step(`${r.number}: the vendor's decision: a debit note`, () => api('POST', `/inventory/purchase-return/${id}/decision`, { type: 'debit_note', remarks: 'Vendor agrees to credit the moist sheets' }).then((x) => ({ summary: `${x?.returnStatus} ${x?.debitNote?.debitNoteNumber ?? ''} ₹${x?.debitNote?.totalAmount ?? ''}` })));
  await step(`${r.number}: goods sent back`, () => api('POST', `/inventory/purchase-return/${id}/goods-returned`, { dispatchDate: day(0), dispatchChallanNo: 'RET/01', vehicleNumber: 'GJ01CD5678' }).then((x) => ({ summary: x?.returnStatus })));
  const after = await api('GET', `/inventory/purchase-return/${id}`);
  note('info', `${r.number} after it`, { status: after.returnStatus, debitNote: after.debitNote ? { number: after.debitNote.debitNoteNumber, total: after.debitNote.totalAmount } : null, lines: (after.items ?? []).map((l) => ({ returned: l.returnedQty, hsn: l.hsnCode })) });
  const po = await api('GET', `/inventory/purchase-order/${state.buys.PE.poId}`);
  note('info', `${po.poNumber} after the debit note`, { status: po.poStatus, lines: (po.items ?? []).map((l) => ({ ordered: l.quantity, received: l.receivedQty, pending: l.pendingQty })) });
  const urgent = await q(`select d.number, d.status, m.mr_type, (select string_agg(i.name || ' ' || ml.quantity, ', ') from mr_lines ml join items i on i.id = ml.item_id where ml.mr_id = m.id) from material_requisitions m join documents d on d.id = m.id where not m.system_demand order by d.number`);
  note('info', 'MRs made since (not a Job Card\'s)', urgent);
};

// ── order 10 cancelled after its MR and PO: its Job Card, Job Sheet, ArtWork, SOB and order; then its PO received anyway ──
const cancel10 = async () => {
  const [o] = await q(`select o.id, d.number from orders_received o join documents d on d.id = o.id where o.po_no = 'SCN-10-1'`);
  const [c] = await q(`select id, number from documents where number = 'JC-2026-0009'`);
  const [s0] = await q(`select id, number from documents where number = 'JS-2026-0010'`);
  const why = 'Client cancelled the order (scenario)';
  await step(`O10: cancel the order ${o.number} straight away`, () => asMe((ctx) => svc.orders.cancel(ctx, o.id, why)).then(() => ({ summary: 'cancelled' })));
  await step(`O10: cancel its Job Card ${c.number} (its MR JMD-2026-0009 approved, PO-2026-0005 sent)`, () => asMe((ctx) => svc.cards.cancel(ctx, c.id, why)).then(() => ({ summary: 'cancelled' })));
  const [jmd9] = await q(`select d.number, d.status from material_requisitions m join documents d on d.id = m.id where d.number = 'JMD-2026-0009'`);
  note('info', 'O10: its MR after the Job Card\'s cancel', jmd9);
  const po5 = await api('GET', `/inventory/purchase-order/${state.buys.PF.poId}`);
  note('info', 'O10: its PO after it', { number: po5.poNumber, status: po5.poStatus });
  await step(`O10: cancel its Job Sheet ${s0.number}`, () => asMe((ctx) => svc.sheets.cancel(ctx, s0.id, why)).then(() => ({ summary: 'cancelled' })));
  const [aw] = await q(`select a.id, d.number from artworks a join documents d on d.id = a.id join sales_order_bookings b on b.id = a.sob_id where b.order_id = $1`, [o.id]).catch(() => [null]);
  if (aw) await step(`O10: cancel its ArtWork ${aw.number}`, () => asMe((ctx) => svc.artworks.cancel(ctx, aw.id, why)).then(() => ({ summary: 'cancelled' })));
  const [sob] = await q(`select b.id, d.number from sales_order_bookings b join documents d on d.id = b.id where b.order_id = $1`, [o.id]).catch(() => [null]);
  if (sob) await step(`O10: cancel its SOB ${sob.number}`, () => asMe((ctx) => svc.sobs.cancel(ctx, sob.id, why)).then(() => ({ summary: 'cancelled' })));
  await step(`O10: cancel the order ${o.number}`, () => asMe((ctx) => svc.orders.cancel(ctx, o.id, why)).then(() => ({ summary: 'cancelled' })));
  // The vendor delivers PF anyway: where it goes, what it is free for
  const po = await api('GET', `/inventory/purchase-order/${state.buys.PF.poId}`);
  const gate = await step(`O10: ${po.poNumber} delivered anyway (gate entry)`, () => api('POST', '/inventory/gate-entries', { purchaseOrder: state.buys.PF.poId, vehicleNumber: 'GJ01EF9012', challanNumber: 'AP/4430', items: (po.items ?? []).map((l) => ({ poItemId: String(l._id), challanQty: l.pendingQty ?? l.quantity })) }).then((r) => ({ ...r, summary: r.gateEntryNumber })));
  if (gate) {
    const grn = await step(`O10: GRN of ${po.poNumber}`, () => api('POST', '/inventory/grn', { purchaseOrder: state.buys.PF.poId, gateEntry: gate._id, receiptDate: day(0), items: (po.items ?? []).map((l, i) => ({ poItemIndex: i, receivedQty: l.pendingQty ?? l.quantity, storageLocation: legacyId(storeId), batchNumber: 'PF-1' })) }).then((r) => ({ ...r, summary: r.grnNumber })));
    if (grn) {
      await step('O10: its GRN to QC, accepted', async () => {
        await api('POST', `/inventory/grn/${grn._id}/submit-qc`, {});
        const g = await api('GET', `/inventory/grn/${grn._id}`);
        await api('POST', `/inventory/grn/${grn._id}/complete-qc`, { items: (g.items ?? []).map((l, i) => ({ itemIndex: i, acceptedQty: Number(l.receivedQty), rejectedQty: 0 })) });
        return { summary: 'in stock' };
      });
    }
  }
};

const report = async () => {
  note('info', 'stock now (store, floor, quarantine; free = no special stock)', await q(`
    select i.code, i.name, l.kind, b.stock_type, sum(b.quantity)::float as qty
    from stock_balances b join items i on i.id = b.item_id join storage_locations l on l.id = b.storage_location_id
    where b.quantity <> 0 group by 1, 2, 3, 4 order by 1, 3`));
  note('info', 'POs', await q(`select d.number, d.status from purchase_orders p join documents d on d.id = p.id order by 1`));
  note('info', 'MRs', await q(`select d.number, d.status, jd.number as job, jd.status as job_status from material_requisitions m join documents d on d.id = m.id left join documents jd on jd.id = m.job_doc_id order by 1`));
  for (const n of ['JMD-2026-0001', 'JMD-2026-0004', 'JMD-2026-0005', 'JMD-2026-0007', 'JMD-2026-0008', 'JMD-2026-0010']) {
    const [m] = await q(`select m.id from material_requisitions m join documents d on d.id = m.id where d.number = $1`, [n]);
    const p = await api('GET', `/inventory/material-requisition/${legacyId(m.id)}/rfq-plan`).catch((e) => ({ error: e.message }));
    note('info', `${n}: paper line now`, (p.items ?? p)[0] ? (({ itemName, need, toBuy, reservedQty, availableStock, comingQty, inRfq, onOrder }) => ({ itemName, need, toBuy, held: reservedQty, free: availableStock, coming: comingQty, inRfq, onOrder }))((p.items ?? p)[0]) : p);
  }
};

try {
  if (phase === 'setup' || phase === 'all') await setup();
  if (phase === 'orders' || phase === 'all') await orders();
  if (phase === 'gang' || phase === 'all') await gang();
  if (phase === 'review' || phase === 'all') await review();
  if (phase === 'plan') await plan();
  if (phase === 'buy' || phase === 'all') await buy();
  if (phase === 'receive' || phase === 'all') await receive();
  if (phase === 'qcpe') await qcpe();
  if (phase === 'returnpe') await returnpe();
  if (phase === 'cancel10') await cancel10();
  if (phase === 'report' || phase === 'all') await report();
} finally {
  save();
  await owner.end();
  await app.close();
}
