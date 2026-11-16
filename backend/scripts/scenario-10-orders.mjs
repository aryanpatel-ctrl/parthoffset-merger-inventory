/**
 * Ten orders, order to store stock (backend/docs/scenario-10-orders.md), run against a real database (parthoffset_dev)
 * through the platform's own services and its HTTP API, as the user claude.test. Every step is logged with what the
 * system answered; a refusal is kept as a finding, not a stop.
 *
 *   node scripts/scenario-10-orders.mjs <phase>      phase: setup | orders | gang | review | buy | receive | returnpe | cancel10 | report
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
  sheets: get('dist/modules/production/job-sheet.service.js', 'JobSheetService'), cards: get('dist/modules/production/job-card.service.js', 'JobCardService'),
  gangs: get('dist/modules/production/gang-job.service.js', 'GangJobService'), demands: get('dist/modules/production/job-demand.service.js', 'JobDemandService'),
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
  // Gap 5: a change after the approval takes the Gang Job back to draft, approved again after it
  await step('FIX 5: the ganged sheet reopened after its Gang Job\'s approval: the Gang Job back to draft, then approved again', () => asMe(async (ctx, me) => {
    const [gj] = await q(`select g.id from gang_jobs g join documents d on d.id = g.id where g.sheet_id = $1 and d.status <> 'cancelled'`, [st.sheetId]);
    await svc.sheets.reopen(ctx, st.sheetId, 'A late change to the plan');
    const back = await svc.gangs.get(ctx, gj.id);
    if (back.status !== 'draft') throw new Error(`the Gang Job is ${back.status} after the reopen`);
    await svc.sheets.complete(ctx, st.sheetId, {});
    const again = await svc.gangs.submit(ctx, gj.id);
    if (again.status === 'pending_approval') await svc.gangs.decide(ctx, me, gj.id, 'approve', 'Approved again after the change');
    return { summary: `${back.number}: draft after the reopen, ${(await svc.gangs.get(ctx, gj.id)).status} again` };
  }));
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
  { key: 'PA', item: 'PAPM00005', from: [['JMD-2026-0001', 0], ['JMD-2026-0002', 0], ['JMD-2026-0003', 0], ['JMD-2026-0010', 0]], quotes: { V1: 16.5, V2: 16.0, V3: 15.2 }, freight: { V3: 2500 }, pick: 'V2' },
  { key: 'PB', item: 'PAPM00015', from: [['JMD-2026-0004', 0]], quotes: { V1: 14.5, V2: 15.0 }, pick: 'V1' },
  { key: 'PD', item: 'PAPM00315', from: [['JMD-2026-0007', 0]], quotes: { V1: 14.2, V2: 14.0, V4: 13.8 }, pick: 'V4' },
  { key: 'PE', item: 'PAPM00023', from: [['JMD-2026-0006', 0], ['JMD-2026-0008', 0]], quotes: { V1: 15.8 }, pick: 'V1' },
  { key: 'PF', item: 'PAPM00007', from: [['JMD-2026-0009', 0]], quotes: { V2: 16.0 }, pick: 'V2' },
  // What every job's material rules add, nothing in stock: one RFQ an item for all the jobs' lines
  { key: 'PL', item: 'OTH00001', fromItem: true, unit: 'Nos', itemType: 'other', quotes: { PLATE: 450 }, gst: 18, pick: 'PLATE' },
  { key: 'BX', item: 'PKG00001', fromItem: true, unit: 'Nos', itemType: 'packing', quotes: { BOX: 38 }, gst: 18, pick: 'BOX' },
];
V.PLATE = 'Blank Plate Supplier';
V.BOX = 'Packing Supplier';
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
    const from = b.fromItem
      ? (await q(`select d.number, ml.line_no from mr_lines ml join material_requisitions m on m.id = ml.mr_id join documents d on d.id = m.id where ml.item_id = $1 and m.system_demand and d.status = 'approved' order by d.number`, [it.id])).map((r) => [r.number, r.line_no - 1])
      : b.from;
    for (const [number, index] of from) {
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
      const rfq = await step(`${b.key}: one RFQ for ${it.name}, ${sources.map((x, i) => `${x.mr} ${plans[i]}`).join(' + ')} ${b.unit ?? 'sheets'}, to ${Object.keys(b.quotes).join(', ')}`, () => api('POST', '/inventory/rfq', {
        materialRequisition: sources[0].materialRequisition, validUntil: day(5), suppliers: Object.values(sup).map((x) => ({ supplier: legacyId(x.id) })),
        items: [{ itemType: b.itemType ?? 'paper', itemName: it.name, quantity: plans.reduce((t, x) => t + x, 0), unit: b.unit ?? 'Sheets', sources: sources.map((x, i) => ({ materialRequisition: x.materialRequisition, mrItemIndex: x.mrItemIndex, quantity: plans[i] })).filter((x) => x.quantity > 0) }],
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
      const freight = b.freight?.[k];
      const qt = await step(`${b.key}: ${V[k]} quotes ₹${rate} a ${b.unit === 'Nos' ? 'piece' : 'sheet'} on its ${lines.length} line(s)${freight ? `, freight ₹${freight}` : ''}`, () => api('POST', `/inventory/rfq/${st.rfqId}/quote`, {
        supplier: legacyId(sup[k].id), validUntil: day(30), ...(freight ? { freightCharges: freight } : {}),
        items: lines.map((l, i) => ({ rfqItemIndex: i, itemName: it.name, quotedQty: l.quantity, unit: b.unit ?? 'Sheets', rate, ...(b.gst ? { gstPercent: b.gst } : {}) })),
      }).then((r) => ({ ...r, summary: `quote ${(r.quote ?? r)?.quoteNumber ?? ''}` })));
      if (qt) { st.quotes[k] = (qt.quote ?? qt)._id; save(); }
    }
    if (!st.csId) {
      const cs = await step(`${b.key}: sent for Quotation Review`, () => api('POST', `/inventory/rfq/${st.rfqId}/send-for-review`, {}).then((r) => ({ ...r, summary: r.reviewNumber ?? '' })));
      if (!cs) continue;
      st.csId = cs._id;
      // The comparison the reviewer sees: each supplier's total with its GST and freight
      const view = await api('GET', `/inventory/quotation-review/${st.csId}`).catch((e) => ({ error: e.message }));
      note('info', `${b.key}: the quotes compared`, (view?.quotes ?? view?.suppliers ?? view?.comparison ?? []).map?.((x) => ({ supplier: x.supplier?.supplierName ?? x.supplierName ?? x.name, subtotal: x.subtotal ?? x.taxableAmount, freight: x.freightCharges, cgst: x.cgstAmount, sgst: x.sgstAmount, igst: x.igstAmount, total: x.totalAmount ?? x.grandTotal, landed: x.landedTotal ?? x.landedCost })) ?? view);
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
      // Gap 8: Send for PO gives the draft a mode of transport (the supplier's last PO's, else the plant's default)
      note(full.modeOfTransport ? 'ok' : 'fail', `FIX 8: ${b.key}'s draft PO from Send for PO has a mode of transport`, full.modeOfTransport ?? 'none');
      await step(`${b.key}: the draft PO's delivery date, then sent to the vendor`, async () => {
        await api('PUT', `/inventory/purchase-order/${st.poId}`, { expectedDeliveryDate: day(5) });
        await api('POST', `/inventory/purchase-order/${st.poId}/send-to-vendor`, { sendVia: 'manual' });
        full = await api('GET', `/inventory/purchase-order/${st.poId}`);
        return { summary: `${full.poNumber} ${full.poStatus}` };
      });
    }
    full = await api('GET', `/inventory/purchase-order/${st.poId}`);
    st.poNumber = full.poNumber;
    const noHsn = (full.items ?? []).filter((l) => !l.hsnCode);
    note(noHsn.length ? 'fail' : 'ok', `FIX 2: ${full.poNumber}'s lines carry their HSN`, [...new Set((full.items ?? []).map((l) => l.hsnCode))].join(', '));
    note('info', `${b.key}: ${full.poNumber}`, { status: full.poStatus, supplier: full.supplier?.supplierName ?? full.supplierName, lines: (full.items ?? []).map((l) => ({ qty: l.quantity, rate: l.rate, hsn: l.hsnCode, gst: l.gstPercent })), mode: full.modeOfTransport, subtotal: full.subtotal, cgst: full.cgstAmount ?? full.cgst, sgst: full.sgstAmount ?? full.sgst, igst: full.igstAmount ?? full.igst, total: full.totalAmount ?? full.grandTotal });
    save();
  }
};

// ── receive: gate entry → GRN → QC → posted to stock; PD in two deliveries; PE with a QC rejection, its return and debit note ──
const DELIVERIES = [
  { key: 'PA', parts: [{ challan: 'AP/4410', qty: null }] },
  { key: 'PB', parts: [{ challan: 'AR/118', qty: null }] },
  { key: 'PD', parts: [{ challan: 'SG/77', qty: [600] }, { challan: 'SG/81', qty: [480] }] },
  { key: 'PE', parts: [{ challan: 'AR/131', qty: null, reject: [100, 100] }] },
  { key: 'PL', parts: [{ challan: 'BP/12', qty: null }] },
  { key: 'BX', parts: [{ challan: 'PS/88', qty: null }] },
];
const receive = async () => {
  state.received = state.received ?? {};
  for (const d of DELIVERIES) {
    const b = state.buys?.[d.key];
    if (!b?.poId) { note('fail', `${d.key}: no PO to receive`, ''); continue; }
    const unitOf = d.key === 'PL' || d.key === 'BX' ? 'pieces' : 'sheets';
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
      await step(`${tag}: QC ${part.reject ? `rejects ${part.reject.join(' + ')} ${unitOf} (moisture, a reason from the Reasons master)` : 'accepts all'}`, () => api('POST', `/inventory/grn/${grn._id}/complete-qc`, {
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
    // Gap 9: Return all
    await step(`FIX 9: ${r.number} reviewed with Return all: all 200 rejected sheets go back`, () => api('POST', `/inventory/purchase-return/${id}/review`, {
      returnAll: true, note: 'Moisture: back to the vendor',
    }).then((x) => ({ summary: `${x?.returnStatus} ${(x?.items ?? []).map((l) => l.returnQty).join(' + ')}` })));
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
  const dnLines = await q(`select l.kind, l.hsn_code from debit_note_lines l join debit_notes n on n.id = l.debit_note_id order by l.line_no`);
  note(dnLines.filter((l) => l.kind === 'goods').every((l) => l.hsn_code) ? 'ok' : 'fail', 'FIX 2: the debit note\'s goods lines carry their HSN', dnLines);
  // Gap 3: each job's MR line names the re-order asking again
  for (const n of ['JMD-2026-0006', 'JMD-2026-0008']) {
    const m = await jmd(n);
    const mr = await api('GET', `/inventory/material-requisition/${legacyId(m.id)}`);
    const named = (mr.items ?? []).filter((l) => (l.reorderedOn ?? []).length).map((l) => `${l.itemName}: ${l.reorderedOn.map((x) => `${x.quantity} ${l.unit} asked again on ${x.number}`).join('; ')}`);
    note(named.length ? 'ok' : 'fail', `FIX 3: ${n} names the re-order asking again`, named);
  }
  const urgent = await q(`select d.number, d.status, m.mr_type, (select string_agg(i.name || ' ' || ml.quantity, ', ') from mr_lines ml join items i on i.id = ml.item_id where ml.mr_id = m.id) from material_requisitions m join documents d on d.id = m.id where not m.system_demand order by d.number`);
  note('info', 'MRs made since (not a Job Card\'s)', urgent);
};

// ── PE's 200 short bought again: the two re-order MRs approved, one RFQ and PO, delivered; 20 rejected (a fresh return) ──
const reorderpe = async () => {
  const mrs = await q(`select m.id, d.number, d.status from material_requisitions m join documents d on d.id = m.id where m.mr_type = 'reorder' order by d.number`);
  for (const m of mrs.filter((x) => x.status === 'pending_approval')) {
    await step(`${m.number}: the re-order approved at its review`, () => api('POST', `/inventory/material-requisition/${legacyId(m.id)}/approve`, { comment: 'Re-order of the rejected sheets' }).then(() => ({ summary: 'approved' })));
    await step(`${m.number}: send for RFQ`, () => api('POST', `/inventory/material-requisition/${legacyId(m.id)}/send-for-rfq`, {}).then(() => ({ summary: 'sent' })));
  }
  const it = await item('PAPM00023');
  const sources = [];
  for (const m of mrs) {
    const p = await api('GET', `/inventory/material-requisition/${legacyId(m.id)}/rfq-plan`);
    sources.push({ materialRequisition: legacyId(m.id), mrItemIndex: 0, quantity: (p.items ?? p)[0].toBuy, mr: m.number });
  }
  const v1 = await supplier(V.V1);
  const rfq = await step(`RE: one RFQ for the re-orders, ${sources.map((x) => `${x.mr} ${x.quantity}`).join(' + ')} sheets, to ${V.V1}`, () => api('POST', '/inventory/rfq', {
    materialRequisition: sources[0].materialRequisition, validUntil: day(5), suppliers: [{ supplier: legacyId(v1.id) }],
    items: [{ itemType: 'paper', itemName: it.name, quantity: sources.reduce((t, x) => t + x.quantity, 0), unit: 'Sheets', sources: sources.map(({ mr: _m, ...x }) => x) }],
  }).then((r) => ({ ...r, summary: r.rfqNumber })));
  if (!rfq) return;
  await api('POST', `/inventory/rfq/${rfq._id}/send`, { sendVia: 'manual' });
  const r = await api('GET', `/inventory/rfq/${rfq._id}`);
  const qt = await api('POST', `/inventory/rfq/${rfq._id}/quote`, { supplier: legacyId(v1.id), validUntil: day(30), items: (r.items ?? []).map((l, i) => ({ rfqItemIndex: i, itemName: it.name, quotedQty: l.quantity, unit: 'Sheets', rate: 15.8 })) });
  const cs = await api('POST', `/inventory/rfq/${rfq._id}/send-for-review`, {});
  await api('POST', `/inventory/quotation-review/${cs._id}/select`, { quoteId: (qt.quote ?? qt)._id, selectionReason: 'Same vendor, same rate (replacement of the rejected sheets)' });
  const made = await api('POST', `/inventory/quotation-review/${cs._id}/send-for-po`, {});
  const poId = made.purchaseOrders[0]._id;
  await api('PUT', `/inventory/purchase-order/${poId}`, { expectedDeliveryDate: day(3) });
  await api('POST', `/inventory/purchase-order/${poId}/send-to-vendor`, { sendVia: 'manual' });
  const po = await api('GET', `/inventory/purchase-order/${poId}`);
  note('ok', `RE: ${po.poNumber} sent for the re-orders`, { mode: po.modeOfTransport, lines: (po.items ?? []).map((l) => ({ qty: l.quantity, hsn: l.hsnCode })) });
  state.buys.RE = { poId, poNumber: po.poNumber };
  const gate = await api('POST', '/inventory/gate-entries', { purchaseOrder: poId, vehicleNumber: 'GJ01AB1234', challanNumber: 'AR/140', items: (po.items ?? []).map((l) => ({ poItemId: String(l._id), challanQty: l.quantity })) });
  const grn = await api('POST', '/inventory/grn', { purchaseOrder: poId, gateEntry: gate._id, receiptDate: day(0), items: (po.items ?? []).map((l, i) => ({ poItemIndex: i, receivedQty: l.quantity, storageLocation: legacyId(storeId), batchNumber: `RE-1-${i + 1}` })) });
  await api('POST', `/inventory/grn/${grn._id}/submit-qc`, {});
  const g = await api('GET', `/inventory/grn/${grn._id}`);
  await step('RE: QC rejects 10 + 10 of the replacement sheets (poor surface)', () => api('POST', `/inventory/grn/${grn._id}/complete-qc`, {
    items: (g.items ?? []).map((l, i) => ({ itemIndex: i, acceptedQty: Number(l.receivedQty) - 10, rejectedQty: 10, rejectionReasonCode: 'poor_surface' })),
  }).then(() => ({ summary: 'decided' })));
  const [pr] = await q(`select d.number, d.status from purchase_returns p join documents d on d.id = p.id order by d.number desc limit 1`);
  note('info', 'RE: the fresh purchase return (for the Return all screen)', pr);
  save();
};

// ── order 10 cancelled after its MR and PO: its Job Card, Job Sheet, ArtWork, SOB and order; then its PO received anyway ──
const cancel10 = async () => {
  const [o] = await q(`select o.id, d.number from orders_received o join documents d on d.id = o.id where o.po_no = 'SCN-10-1'`);
  const [c] = await q(`select id, number from documents where number = 'JC-2026-0009'`);
  const [s0] = await q(`select id, number from documents where number = 'JS-2026-0010'`);
  const why = 'Client cancelled the order (scenario)';
  await step(`O10: cancel the order ${o.number} straight away`, () => asMe((ctx) => svc.orders.cancel(ctx, o.id, why)).then(() => ({ summary: 'cancelled' })));
  const cancelled = await step(`O10: cancel its Job Card ${c.number} (its MR JMD-2026-0009 approved, its paper, plates and boxes on sent POs)`, () => asMe((ctx) => svc.cards.cancel(ctx, c.id, why)).then((x) => ({ ...x, summary: 'cancelled' })));
  // Gap 1: what is still bought for it, named; the POs mark those lines
  note(cancelled?.openBuying?.length ? 'ok' : 'fail', 'FIX 1: the cancel names what is still bought for the job', (cancelled?.openBuying ?? []).map((o) => `${o.number} line ${o.lineNo}: ${o.itemName} ${o.open} ${o.uom}`));
  for (const k of ['PF', 'PL', 'BX']) {
    const p = await api('GET', `/inventory/purchase-order/${state.buys[k].poId}`);
    note('info', `FIX 1: ${p.poNumber} lines after the cancel`, (p.items ?? []).map((l) => ({ line: l.lineNo, qty: l.quantity, pending: l.pendingQty, jobCancelled: l.jobCancelled })));
  }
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
  note('info', 'POs', await q(`select d.number, d.status, p.mode_of_transport from purchase_orders p join documents d on d.id = p.id order by 1`));
  note('info', 'floor top-up transfers', await q(`select d.number, d.status, i.name, l.quantity::float8 as q from stock_transfers t join documents d on d.id = t.id join stock_transfer_lines l on l.transfer_id = t.id join items i on i.id = l.item_id order by 1, 3`));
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
  if (phase === 'returnpe' || phase === 'all') await returnpe();
  if (phase === 'cancel10' || phase === 'all') await cancel10();
  if (phase === 'reorderpe' || phase === 'all') await reorderpe();
  if (phase === 'report' || phase === 'all') await report();
} finally {
  save();
  await owner.end();
  await app.close();
}
