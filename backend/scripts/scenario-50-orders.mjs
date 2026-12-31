/**
 * Fifty orders from the factory's own data, Sales Order to Dispatch (autonomous run 2026-12-25), on the walk copy
 * (parthoffset_flowcheck; the dev database only with SCENARIO_DB=parthoffset_dev and SCENARIO_DEV_BACKUP). Each order copies a real one-product order of the factory export
 * (its client, product, paper type, GSM, quantity, its SOB's process, its Job Sheet's paper, UPS, size, cut, wastage)
 * and is taken through the platform's own services as factory.check: Order → SOB → ArtWork (approved) → Job Sheet
 * (the ink read from one of the five real prepress PDFs) → Job Plan → Work Order + MR → procurement → Schedule Board
 * → release → issue → Shop Floor → In-process QC → finished goods → Final QC → complete → close → dispatch.
 * Every refusal is logged as a finding, not a stop; the next run goes on from the saved state.
 *
 *   (source ~/parthoffset-dev/env.sh; node scripts/scenario-50-orders.mjs <phase>)
 *   phase: orders | plans | stock | schedule | floor | finish | dispatch | report | all
 *
 * SCENARIO_FOUR=1 (owner 2026-12-26): the four changes on the way: our blanks sent to the tooling vendors both ways (phase
 * blanks) and counted there by hand against the app, tools rejected at QC (the vendor's mistake, ours, a Received taken
 * back), sheets held / rejected / decided / made up / closed short, job work back in two receipts; phase four checks it all.
 *
 * SCENARIO_MIX=<sheets with 2-4 orders>,<sheets with one> and SCENARIO_PART=<i>/<n> (owner 2026-12-30: 80 new orders): real
 * factory sheets with all their orders together, run in n processes at once, on the floor's new flow (Make Ready, Production,
 * Good / Sorting / Scrap, Blanking per order); phase mixCheck adds it all up from the database.
 *
 * Built code only (npm run build first). Its own API on 4613; 4604 / 4605 are not touched.
 */
import { createRequire } from 'node:module';
import fs from 'node:fs';
import path from 'node:path';

const require = createRequire(import.meta.url);
const B = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');
const P = (p) => require(path.join(B, p));
const DB = process.env.SCENARIO_DB || 'parthoffset_flowcheck';
// The dev database only when the owner asks for it (2026-12-25: "go through in the dev side so I see it on localhost"), and
// only with its backup made first: SCENARIO_DEV_BACKUP names that dump. Never the UAT copy
const ON_DEV = DB === 'parthoffset_dev';
if (DB.includes('uat')) throw new Error('The run writes: never the UAT database');
if (ON_DEV && !(process.env.SCENARIO_DEV_BACKUP && fs.existsSync(process.env.SCENARIO_DEV_BACKUP))) throw new Error('The dev database only with its backup first: SCENARIO_DEV_BACKUP=<the dump>');
const OUT = process.env.SCENARIO_OUT || '/tmp/scenario-50-orders';
fs.mkdirSync(OUT, { recursive: true });
const PORT = Number(process.env.SCENARIO_PORT || 4613);
// A run's own order and artwork numbers (another run on the same database names its own: SCENARIO_PREFIX)
const PFX = process.env.SCENARIO_PREFIX || 'R50';
const phase = process.argv[2] || 'all';
let only = process.argv[3] ? process.argv[3].split(',') : null;
const state = fs.existsSync(`${OUT}/state.json`) ? JSON.parse(fs.readFileSync(`${OUT}/state.json`, 'utf8')) : { orders: {} };
const save = () => fs.writeFileSync(`${OUT}/state.json`, JSON.stringify(state, null, 2));
const note = (kind, stepName, detail) => {
  const line = { at: new Date().toISOString(), phase, kind, step: stepName, detail };
  console.log(`${kind === 'ok' ? '✓' : kind === 'gap' ? '◆' : kind === 'fail' ? '✗' : '·'} ${stepName}${detail ? `: ${typeof detail === 'string' ? detail : JSON.stringify(detail)}` : ''}`);
  fs.appendFileSync(`${OUT}/log.jsonl`, `${JSON.stringify(line)}\n`);
};
const step = async (name, fn, { quiet = false } = {}) => {
  try {
    const out = await fn();
    if (!quiet) note('ok', name, out && typeof out === 'object' && !Array.isArray(out) ? out.summary ?? undefined : out);
    return out ?? true;
  } catch (e) {
    note('fail', name, String(e?.message || e).slice(0, 600));
    return null;
  }
};
/** The machine runs another job (this run's other processes): wait for it as an operator does, up to 4 minutes */
const whenFree = async (fn) => {
  for (let i = 0; ; i++) {
    try { return await fn(); } catch (e) { if (i >= 240 || !/is running WO-/.test(String(e?.message))) throw e; await new Promise((r) => setTimeout(r, 1000)); }
  }
};
/** An attack: expected to be refused; a pass is a gap */
const refused = async (name, fn, match) => {
  try {
    const out = await fn();
    note('gap', `${name} was NOT refused`, out?.summary ?? null);
    return false;
  } catch (e) {
    const msg = String(e?.message || e);
    if (match && !match.test(msg)) { note('gap', `${name}: refused, but not as expected`, msg.slice(0, 400)); return false; }
    note('ok', `${name}: refused`, msg.slice(0, 300));
    return true;
  }
};

process.env.DATABASE_URL = `postgres://parthoffset_platform_app@localhost:5433/${DB}`;
const { loadEnv } = P('dist/config/env.js');
const { createApp } = P('dist/main.js');
const env = loadEnv({
  NODE_ENV: 'development', PORT: String(PORT), TEST_MODE: 'false', OUTBOX_POLL: 'false',
  DATABASE_URL: process.env.DATABASE_URL, JWT_SECRET: process.env.JWT_SECRET, DEFAULT_TENANT_CODE: 'parth', MAIL_TRANSPORT: 'disabled', WHATSAPP_ENABLED: 'false', WHATSAPP_TRANSPORT: 'disabled',
  PUBLIC_APP_URL: `http://localhost:${ON_DEV ? 3604 : 3605}`, CORS_ORIGINS: `http://localhost:${ON_DEV ? 3604 : 3605}`, FILE_STORAGE: 'disk',
  // On dev the files go where the dev API keeps them, so the screens on 3604 open them
  FILE_STORAGE_DIR: ON_DEV ? path.join(process.env.HOME, 'parthoffset-dev/files') : `${OUT}/files`,
});
const app = await createApp(env);
app.use((req, _res, next) => { if (req.url === '/admin' || req.url.startsWith('/admin/') || req.url.startsWith('/admin?')) req.url = `/compat${req.url}`; next(); });
await app.listen(PORT);
const get = (p, name) => app.get(P(p)[name], { strict: false });
const M = 'dist/modules/';
const svc = {
  db: get('dist/db/db.service.js', 'DbService'), auth: get(`${M}auth/auth.service.js`, 'AuthService'),
  settings: get('dist/core/settings/settings.service.js', 'SettingsService'), docs: get('dist/core/documents/documents.service.js', 'DocumentService'),
  org: get('dist/core/org/org.service.js', 'OrgService'),
  orders: get(`${M}sales/orders.service.js`, 'OrdersService'), flow: get(`${M}sales/order-flow.service.js`, 'OrderFlowService'),
  sobs: get(`${M}sales/sob.service.js`, 'SobService'), artworks: get(`${M}artwork/artwork.service.js`, 'ArtworkService'),
  sheets: get(`${M}production/job-sheet.service.js`, 'JobSheetService'), ink: get(`${M}production/ink-calculator.service.js`, 'InkCalculatorService'),
  plans: get(`${M}manufacturing/job-plan.service.js`, 'JobPlanService'), wos: get(`${M}manufacturing/work-order.service.js`, 'WorkOrderService'),
  board: get(`${M}manufacturing/schedule.service.js`, 'ScheduleService'), floor: get(`${M}manufacturing/shop-floor.service.js`, 'ShopFloorService'),
  floorMat: get(`${M}manufacturing/floor-material.service.js`, 'FloorMaterialService'), completion: get(`${M}manufacturing/completion.service.js`, 'CompletionService'),
  jobWork: get(`${M}manufacturing/job-work.service.js`, 'JobWorkService'), downtime: get(`${M}manufacturing/downtime.service.js`, 'DowntimeService'),
  steps: get(`${M}process-steps/process-steps.service.js`, 'ProcessStepsService'),
  mrs: get(`${M}stock/mr.service.js`, 'MrService'), issues: get(`${M}stock/material-issue.service.js`, 'MaterialIssueService'),
  ledger: get(`${M}stock/stock-ledger.service.js`, 'StockLedgerService'), transfers: get(`${M}stock/stock-transfer.service.js`, 'StockTransferService'),
  people: get(`${M}masters/floor-people.service.js`, 'FloorPeopleService'), machines: get(`${M}masters/machines.service.js`, 'MachinesService'),
  dispatch: get(`${M}dispatch/dispatch.service.js`, 'DispatchService'), delivery: get(`${M}dispatch/delivery.service.js`, 'DeliveryService'), returns: get(`${M}dispatch/customer-return.service.js`, 'CustomerReturnService'),
  labels: get(`${M}dispatch/shipping-label.service.js`, 'ShippingLabelService'), coas: get(`${M}dispatch/certificate-of-analysis.service.js`, 'CertificateOfAnalysisService'), items: get(`${M}masters/items.service.js`, 'ItemsService'),
  options: get(`${M}masters/process-options.service.js`, 'ProcessOptionsService'),
  sheetFlow: get(`${M}manufacturing/sheet-flow.service.js`, 'SheetFlowService'),
  standards: get(`${M}masters/finish-standards.service.js`, 'FinishStandardsService'),
  rfqs: get(`${M}purchasing/rfq.service.js`, 'RfqService'), reviews: get(`${M}purchasing/quotation-review.service.js`, 'QuotationReviewService'),
  pos: get(`${M}purchasing/po.service.js`, 'PoService'), grns: get(`${M}receiving/grn.service.js`, 'GrnService'),
  links: get(`${M}process-steps/process-step-links.service.js`, 'ProcessStepLinksService'),
  tools: get(`${M}masters/tools.service.js`, 'ToolsService'), direct: get(`${M}purchasing/direct-po.service.js`, 'DirectPoService'),
  vendorStock: get(`${M}process-steps/vendor-stock.service.js`, 'VendorStockService'),
  qcLists: get(`${M}masters/qc-check-list.service.js`, 'QcCheckListService'),
};
const schema = P('dist/db/schema/index.js');
const { Pool } = P('node_modules/pg/lib/index.js');
// Reads for lookups and the report, as the database's owner; writes only through the services
const owner = new Pool({ connectionString: `postgres://localhost:5433/${DB}` });
const q = async (text, params = []) => (await owner.query(text, params)).rows;
const [{ tenant_id: tenantId, id: userId }] = await q(`select tenant_id, id from users where user_name = 'factory.check'`);
const token = await svc.db.forTenant(tenantId, async (tx) => {
  const { eq } = P('node_modules/drizzle-orm/index.js');
  const [u] = await tx.select({ id: schema.users.id, tokenVersion: schema.users.tokenVersion }).from(schema.users).where(eq(schema.users.id, userId)).limit(1);
  return (await svc.auth.openSession(tx, tenantId, u)).accessToken;
});
const who = await svc.auth.principal(token);
const asMeOnce = (work) => svc.db.inContext({ tenantId, userId }, (ctx) => work(ctx, who));
// SCENARIO_TWICE=1 (owner 2026-12-26: every edge case): every action sent twice at the same moment, as a double click or two
// people do; one may win or both may answer, but what they did is counted once (phase four checks it). A refusal that is not
// in our own words (a deadlock, a unique key) is a gap
const TWICE = process.env.SCENARIO_TWICE === '1';
const READS = /\.(get|console|view|plan|figures|orderStatus|shortage|balance)\(/g;
const asMe = !TWICE ? asMeOnce : async (work) => {
  const both = await Promise.allSettled([asMeOnce(work), asMeOnce(work)]);
  const src = work.toString().replace(/\s+/g, ' ');
  const writes = /svc\.\w+\.\w+\(/.test(src.replace(READS, ''));
  const ok = both.filter((x) => x.status === 'fulfilled');
  for (const x of both.filter((b) => b.status === 'rejected')) if (!x.reason?.httpStatus && !/^(Waste|Receipt waste)/.test(x.reason?.message ?? '')) note('gap', `twice at once: not our own words: ${src.slice(0, 140)}`, String(x.reason?.cause?.message ?? x.reason?.message ?? x.reason).slice(0, 300));
  if (writes) state.twice = { ...(state.twice ?? {}), [ok.length]: ((state.twice ?? {})[ok.length] ?? 0) + 1 };
  if (writes && ok.length === 2) note('info', 'twice at once: both answered', src.slice(0, 200));
  if (!ok.length) throw both[0].reason;
  return ok[0].value;
};
const api = async (method, p, data) => {
  const r = await fetch(`http://localhost:${PORT}/admin${p}`, { method, headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json', Accept: 'application/json' }, body: data === undefined ? undefined : JSON.stringify(data) });
  let body = null;
  try { body = await r.json(); } catch { body = null; }
  if (r.status >= 400 || body?.status === false) throw new Error(`${method} ${p} → ${r.status}: ${body?.message ?? ''}${body?.errors ? ` ${JSON.stringify(body.errors)}` : ''}`);
  return body?.data;
};
const day = (n = 0) => new Date(Date.now() + n * 864e5).toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' });
const [{ id: plantId }] = await q(`select id from plants where code = 'MAIN'`);

const PDFS = [
  '261030-A_KM TWS 700 & KM TWS 600_KOTI_1500_COPY.pdf', '261030-C_JAIN SOAP_MIX_350_ULTIMA_3000_COPY.pdf', '261030-D_BURGAR_1667_COPY.pdf',
  '261030-F_MIX_JOB_ULTIMA_3000_COPY.pdf', '261030-G_MIX_JOB_ULTIMA_1000_COPY.pdf',
].map((f) => path.join(process.env.HOME, 'Downloads', f));

const SOB_FIELDS = ['sizeInMm', 'boxStyleId', 'labelTypeId', 'boardDirection', 'processSide', 'front', 'back', 'dieCut', 'emboss', 'embossTypeIds', 'dieCutEmboss', 'cutting', 'folding', 'bindingId', 'bindingIds', 'pestingId', 'backToBackPesting', 'windowPesting', 'otherOperations'];

// ── orders: 50 real one-product orders copied, each to a completed Job Sheet ──
const pick = async () => {
  if (state.picked?.length) return state.picked;
  // One-product completed sheets of the export: one per client first (most recent), then the rest by product, to 50
  const rows = await q(`
    with one as (select sheet_id from job_sheet_rows group by sheet_id having count(*) = 1)
    select s.id as sheet_id, d.number as sheet_number, r.order_id, r.sob_id, r.ups, r.production_qty, o.client_id, o.product_id, s.paper_item_id, s.created_at
    from job_sheets s join one on one.sheet_id = s.id join documents d on d.id = s.id join job_sheet_rows r on r.sheet_id = s.id
    join orders_received o on o.id = r.order_id join documents od on od.id = o.id join products p on p.id = o.product_id
    where d.status = 'complete' and r.ups > 0 and o.quantity > 0 and p.status = 1 and r.sob_id is not null
    order by s.created_at desc`);
  // SCENARIO_SHEETS=a,b,c: those factory sheets only, in that order (owner 2026-12-25: 5 orders end to end)
  const named = process.env.SCENARIO_SHEETS ? process.env.SCENARIO_SHEETS.split(',') : null;
  if (named) {
    state.picked = named.map((n, i) => {
      // The factory's own sheet (the oldest of that number), never one an earlier run made
      const r = rows.filter((x) => x.sheet_number === n).at(-1);
      if (!r) throw new Error(`Sheet ${n} is not a complete one-product factory sheet`);
      return { key: `R${String(i + 1).padStart(2, '0')}`, sheetId: r.sheet_id, sheetNumber: r.sheet_number, orderId: r.order_id, sobId: r.sob_id };
    });
    save();
    return state.picked;
  }
  const chosen = [];
  const clients = new Set();
  const products = new Set();
  for (const r of rows) if (!clients.has(r.client_id)) { clients.add(r.client_id); products.add(r.product_id); chosen.push(r); }
  for (const r of rows) if (chosen.length < 52 && !products.has(r.product_id)) { products.add(r.product_id); chosen.push(r); }
  state.picked = chosen.slice(0, 52).map((r, i) => ({ key: `R${String(i + 1).padStart(2, '0')}`, sheetId: r.sheet_id, sheetNumber: r.sheet_number, orderId: r.order_id, sobId: r.sob_id }));
  save();
  return state.picked;
};

const readings = async () => {
  if (state.readings?.length === PDFS.length) return state.readings;
  state.readings = [];
  for (const f of PDFS) {
    const r = await step(`ink read from ${path.basename(f)}`, () => asMe(async (ctx) => {
      const measured = await svc.ink.measure({ originalname: path.basename(f), buffer: fs.readFileSync(f) });
      const kept = await svc.ink.keep(ctx, path.basename(f), measured);
      return { id: kept.id, summary: `${measured.plates.map((p) => `${p.name} ${p.coveragePct}%`).join(', ')}; page ${measured.pageWidthIn} x ${measured.pageLengthIn} in` };
    }));
    if (r) state.readings.push({ id: r.id, file: path.basename(f), says: r.summary });
  }
  save();
  return state.readings;
};

// ── setup: masters the factory's own orders need (data finding F1: the export's SOBs name 9 foil types, the master has none) ──
const setup = async () => {
  const foils = await q(`select distinct initcap(lower(trim(f))) as f from sales_order_bookings s, jsonb_array_elements_text(coalesce(s.front->'foilsDetails', '[]'::jsonb) || coalesce(s.back->'foilsDetails', '[]'::jsonb)) f where trim(f) <> ''`);
  const have = (await q(`select lower(name) as n from process_options where kind = 'foil_type'`)).map((r) => r.n);
  for (const { f } of foils) if (!have.includes(f.toLowerCase())) await step(`foil type ${f} added (Master › Process Options)`, () => asMe((ctx) => svc.options.create(ctx, { kind: 'foil_type', name: f })).then((x) => ({ summary: x.name })));
  // Data finding F3: the lamination options the orders ask had no row of Master › Coating & Lamination, and its rows no
  // film or glue item: each option linked to its film, the films and the adhesive made as items kept in Kg (decided, logged)
  const opt = async (name) => (await q(`select id from process_options where kind = 'lamination' and name = $1`, [name]))[0]?.id;
  const itemNamed = async (name, type, attributes) => (await q('select id from items where name = $1', [name]))[0]?.id
    ?? (await asMe((ctx) => svc.items.create(ctx, { itemType: type, name, stockUom: 'Kg', attributes }))).id;
  const glue = await step('item Lamination Adhesive (Water based), Kg', () => itemNamed('Lamination Adhesive (Water based)', 'ink', { kind: 'chemical' }));
  const FILMS = [
    { row: '12 Mic Gloss BOPP (Wet)', options: ['Gloss'], item: 'BOPP Gloss Film 12 Mic', microns: 12 },
    { row: '15 Mic Matte BOPP (Wet)', options: ['Matte'], item: 'BOPP Matte Film 15 Mic', microns: 15 },
    { row: '12 Mic Metallized PET (Wet)', options: ['Silver', 'Golden', '3D Silver'], item: 'Metallized PET Film 12 Mic', microns: 12 },
    { row: '24 Mic Thermal Matte BOPP', options: ['Matte Thermal'], item: 'Thermal Matte BOPP Film 24 Mic', microns: 24 },
    { row: '24 Mic Thermal Gloss BOPP', options: ['Gloss Thermal'], item: 'Thermal Gloss BOPP Film 24 Mic', microns: 24, make: { density: 0.96, spoilagePct: 3, setupKg: 1.5, wetGlueGsm: 0, rollWidthsMm: [530, 635, 740] } },
    { row: '30 Mic Velvet Thermal BOPP', options: ['Velvet'], item: 'Velvet (Soft-touch) Thermal BOPP Film 30 Mic', microns: 30, make: { density: 0.95, spoilagePct: 3, setupKg: 1.5, wetGlueGsm: 0, rollWidthsMm: [530, 635, 740] } },
    { row: '25 Mic Pearl BOPP (Wet)', options: ['Pearl'], item: 'Pearl BOPP Film 25 Mic', microns: 25, make: { density: 0.7, spoilagePct: 3, setupKg: 1.5, wetGlueGsm: 14, rollWidthsMm: [530, 635, 740] } },
  ];
  // Data finding F5: what comes back from a job worker always goes through QC, and these processes had no check list
  const LISTS = {
    die_cut: ['Cut clean, no ragged edges', 'Creases fold clean', 'Size as the die'],
    die_cut_emboss: ['Cut clean, no ragged edges', 'Emboss depth even', 'Size as the die'],
    lamination: ['No bubbles or peeling', 'No wrinkles in the film', 'Sheet flat (no curl)'],
    foil: ['Foil fully covered', 'Foil in register with the print'],
    binding: ['Pages in order', 'Binding holds'],
  };
  const haveLists = (await q(`select operation from qc_check_lists where stage = 'in_process' and status = 1`).catch(() => [])).map((r) => r.operation);
  for (const [operation, points] of Object.entries(LISTS)) {
    if (haveLists.includes(operation)) continue;
    await step(`in-process QC check list for ${operation}`, () => asMe((ctx) => svc.qcLists.create(ctx, { name: `${operation.replace(/_/g, ' ')} in-process QC`, stage: 'in_process', operation, parameters: points.map((parameter) => ({ parameter, expected: 'Pass' })) })).then((x) => ({ summary: `${x.name} v${x.version}` })));
  }
  for (const f of FILMS) {
    await step(`lamination ${f.row} for ${f.options.join(', ')}, film ${f.item}`, async () => {
      const film = await itemNamed(f.item, 'films', { material: 'BOPP', thicknessMicron: f.microns });
      const optionIds = (await Promise.all(f.options.map(opt))).filter(Boolean);
      const [row] = await q('select id, wet_glue_gsm from lamination_film_standards where name = $1', [f.row]);
      return asMe(async (ctx) => {
        const wet = row ? Number(row.wet_glue_gsm) > 0 : f.make.wetGlueGsm > 0;
        const values = { optionIds, filmItemId: film, ...(wet ? { glueItemId: glue } : {}) };
        const out = row ? await svc.standards.update(ctx, 'film', row.id, values) : await svc.standards.create(ctx, 'film', { name: f.row, microns: f.microns, ...f.make, ...values });
        return { summary: `${out.name}: ${f.options.join(', ')}` };
      });
    });
  }
};

const orders = async () => {
  const picked = await pick();
  const reads = await readings();
  note('info', `${picked.length} real orders picked`, picked.map((p) => p.sheetNumber).join(', '));
  for (const [i, p] of picked.entries()) {
    if (only && !only.includes(p.key)) continue;
    const s = state.orders[p.key] ?? (state.orders[p.key] = { from: p.sheetNumber });
    if (s.sheetId) continue;
    const [old] = await q(`select o.*, s.paper_item_id, s.job_size, s.paper_cut, s.wastage, s.machine_id, s.front_image_url, s.back_image_url, r.ups, r.production_qty
      from orders_received o join job_sheet_rows r on r.order_id = o.id join job_sheets s on s.id = r.sheet_id where o.id = $1 and s.id = $2`, [p.orderId, p.sheetId]);
    const reading = reads[i % reads.length];
    // Each its own transaction: a refusal later never takes back what was made before it
    if (s.orderId && !(await q('select 1 from orders_received where id = $1', [s.orderId])).length) { delete s.orderId; delete s.sobId; delete s.artworkId; }
    if (s.sobId && !(await q('select 1 from documents where id = $1', [s.sobId])).length) delete s.sobId;
    if (!s.orderId) {
      const rateDiffers = old.rate !== null && (await q('select rate from products where id = $1', [old.product_id]))[0]?.rate !== old.rate;
      const o = await step(`${p.key} (from ${p.sheetNumber}): order ${old.production_qty || old.quantity} pcs`, () => asMe(async (ctx) => {
        const [order] = await svc.orders.create(ctx, {
          plantId, orderModeId: old.order_mode_id, clientId: old.client_id, productId: old.product_id, paperTypeId: old.paper_type_id, gsm: old.gsm ?? undefined,
          quantity: old.production_qty || old.quantity, poNo: `${PFX}-${p.key}`, poDate: day(0), artworkNumber: `${PFX}-AW-${p.key}`, etcDays: old.etc_days ?? 10,
          deliveryClientId: old.delivery_client_id ?? undefined, deliveryAddressId: old.delivery_address_id ?? undefined, gsmChangeReason: 'GSM Change',
          ...(rateDiffers ? { rate: Number(old.rate), rateChangeReason: 'Other: as the factory order it copies' } : {}),
        });
        return { id: order.id, number: order.number, summary: order.number };
      }));
      if (!o) continue;
      s.orderId = o.id; s.orderNumber = o.number; save();
    }
    if (!s.sobId) {
      const sb = await step(`${p.key}: order completed, its SOB`, () => asMe(async (ctx) => {
        const { sob } = await svc.flow.completeOrder(ctx, s.orderId);
        return { id: sob.id, number: sob.number, summary: sob.number };
      }));
      if (!sb) continue;
      s.sobId = sb.id; s.sobNumber = sb.number; save();
    }
    const sobDone = await step(`${p.key}: ${s.sobNumber} as the factory's (process side, colours, finishing)`, () => asMe(async (ctx) => {
      const sob = await svc.sobs.get(ctx, s.sobId);
      if (sob.status !== 'pending') return { summary: `already ${sob.status}` };
      const was = await svc.sobs.get(ctx, p.sobId);
      const input = Object.fromEntries(SOB_FIELDS.filter((k) => was[k] !== undefined).map((k) => [k, was[k]]));
      // The export's SOB with no process side, or both sides with no back colour (data finding F2): the planner says the side from the colours
      const coloured = (side) => side && Object.values(side.colors ?? {}).some(Boolean);
      const side = input.processSide;
      if (!side || (side === 'both' && !coloured(input.back)) || (side === 'back' && !coloured(input.back))) {
        input.processSide = coloured(input.front) && coloured(input.back) ? 'both' : coloured(input.back) ? 'back' : 'front';
        if (!coloured(input.front) && input.processSide === 'front') input.front = { ...(input.front ?? {}), colors: { c: true, m: true, y: true, k: true, pantone: false } };
        note('info', `${p.key}: the factory's SOB says process side ${side ?? 'none'}${side === 'both' ? ' with no back colours' : ''}: taken as ${input.processSide}`);
      }
      await svc.sobs.update(ctx, s.sobId, input);
      await svc.flow.completeSob(ctx, s.sobId);
      return { summary: 'completed' };
    }));
    if (!sobDone) continue;
    const made = await step(`${p.key}: ArtWork approved`, () => asMe(async (ctx) => {
      const aw = await svc.artworks.openOfSob(ctx, s.sobId);
      if (aw.status !== 'approved') {
        await svc.artworks.update(ctx, aw.id, { nvz: ['No'] });
        await svc.artworks.approveInternal(ctx, aw.id, { imageUrl: `https://files.example/r50/${p.key}.jpg`, note: `Approved for the 50-order run (as ${p.sheetNumber})` });
      }
      return { id: aw.id, number: aw.number, summary: aw.number };
    }));
    if (made) { s.artworkId = made.id; s.artworkNumber = made.number; save(); }
    if (!made) continue;
    const sheet = await step(`${p.key}: Job Sheet as ${p.sheetNumber} (UPS ${old.ups}, ${old.job_size}, cut ${old.paper_cut}, wastage ${old.wastage}), ink from ${reading.file}`, () => asMe(async (ctx) => {
      const js = await svc.sheets.create(ctx, {
        plantId, paperItemId: old.paper_item_id, paperCut: old.paper_cut || 1, wastage: old.wastage ?? 0, jobSize: old.job_size, machineId: old.machine_id ?? undefined,
        frontImageUrl: old.front_image_url || `https://files.example/r50/${p.key}-front.jpg`, backImageUrl: old.back_image_url ?? undefined, frontInkReadingId: reading.id,
        rows: [{ artworkId: s.artworkId, ups: old.ups, productionQty: old.production_qty || old.quantity }],
      });
      const done = await svc.sheets.complete(ctx, js.id);
      s.sheetId = js.id; s.sheetNumber = done.number; save();
      return { summary: `${done.number}: ${done.sheetQuantity} sheets${done.completionWarnings?.length ? `; warnings: ${done.completionWarnings.join(' | ')}` : ''}` };
    }));
    if (!sheet) continue;
  }
};

// ── the mix (SCENARIO_MIX): factory sheets of 2-4 orders and of one, each order its own Order → SOB → ArtWork, one Job Sheet ──
const MIX = process.env.SCENARIO_MIX ? process.env.SCENARIO_MIX.split(',').map(Number) : null;
const pickMix = async () => {
  if (state.picked?.length) return state.picked;
  const [part, parts] = (process.env.SCENARIO_PART || '0/1').split('/').map(Number);
  const rows = await q(`select r.sheet_id, d.number as sheet_number, count(*)::int as n, min(o.client_id::text) as client,
      json_agg(json_build_object('orderId', r.order_id, 'sobId', r.sob_id, 'ups', r.ups, 'pcs', coalesce(nullif(r.production_qty, 0), o.quantity)) order by r.line_no) as orders
    from job_sheet_rows r join orders_received o on o.id = r.order_id join products p on p.id = o.product_id join documents d on d.id = r.sheet_id join job_sheets s on s.id = r.sheet_id
    where d.status = 'complete' and d.number ~ '^[0-9]{6}-[A-Z]$' and o.po_no !~ '^(R[0-9]|FLOW|TEST|X8)' group by 1, 2, s.created_at
    having count(*) <= 4 and bool_and(r.ups > 0 and o.quantity > 0 and p.status = 1 and r.sob_id is not null) order by s.created_at desc`);
  const clients = new Set();
  const spread = (list) => { const first = list.filter((r) => !clients.has(r.client) && clients.add(r.client)); return [...first, ...list.filter((r) => !first.includes(r))]; };
  const many = [2, 3, 4].flatMap((n) => spread(rows.filter((r) => r.n === n)).slice(0, Math.floor(MIX[0] / 3)));
  const single = spread(rows.filter((r) => r.n === 1)).slice(0, MIX[1]);
  const all = [...many.map((r, i) => ({ ...r, key: `M${String(i + 1).padStart(2, '0')}` })), ...single.map((r, i) => ({ ...r, key: `S${String(i + 1).padStart(2, '0')}` }))];
  state.picked = all.filter((_, i) => i % parts === part).map((r) => ({ key: r.key, sheetId: r.sheet_id, sheetNumber: r.sheet_number, orders: r.orders }));
  save();
  return state.picked;
};
const copyOrder = async (tag, m, from, sheetNumber) => {
  const [old] = await q('select * from orders_received where id = $1', [from.orderId]);
  if (!m.orderId) {
    const rateDiffers = old.rate !== null && (await q('select rate from products where id = $1', [old.product_id]))[0]?.rate !== old.rate;
    const o = await step(`${tag}: order ${from.pcs} pcs`, () => asMe(async (ctx) => {
      const [order] = await svc.orders.create(ctx, {
        plantId, orderModeId: old.order_mode_id, clientId: old.client_id, productId: old.product_id, paperTypeId: old.paper_type_id, gsm: old.gsm ?? undefined,
        quantity: from.pcs, poNo: `${PFX}-${tag}`, poDate: day(0), artworkNumber: `${PFX}-AW-${tag}`, etcDays: old.etc_days ?? 10,
        deliveryClientId: old.delivery_client_id ?? undefined, deliveryAddressId: old.delivery_address_id ?? undefined, gsmChangeReason: 'GSM Change',
        ...(rateDiffers ? { rate: Number(old.rate), rateChangeReason: 'Other: as the factory order it copies' } : {}),
      });
      return { id: order.id, number: order.number, summary: order.number };
    }));
    if (!o) return false;
    Object.assign(m, { orderId: o.id, orderNumber: o.number, clientId: old.client_id }); save();
  }
  if (!m.sobId) {
    const sb = await step(`${tag}: its SOB, as the factory's`, () => asMe(async (ctx) => { const { sob } = await svc.flow.completeOrder(ctx, m.orderId); return { id: sob.id, number: sob.number, summary: sob.number }; }));
    if (!sb) return false;
    Object.assign(m, { sobId: sb.id, sobNumber: sb.number }); save();
  }
  if (!m.sobDone) {
    const ok = await step(`${tag}: ${m.sobNumber} completed`, () => asMe(async (ctx) => {
      const was = await svc.sobs.get(ctx, from.sobId);
      const input = Object.fromEntries(SOB_FIELDS.filter((k) => was[k] !== undefined).map((k) => [k, was[k]]));
      const coloured = (side) => side && Object.values(side.colors ?? {}).some(Boolean);
      if (!input.processSide || (input.processSide !== 'front' && !coloured(input.back))) {
        input.processSide = coloured(input.front) && coloured(input.back) ? 'both' : coloured(input.back) ? 'back' : 'front';
        if (!coloured(input.front) && input.processSide === 'front') input.front = { ...(input.front ?? {}), colors: { c: true, m: true, y: true, k: true, pantone: false } };
      }
      // The planner fills in what the factory's old SOB left out: a pasted box's height (its glue is worked out from it)
      if (input.pestingId && String(input.sizeInMm ?? '').split(/x/i).length === 2) { input.sizeInMm = `${input.sizeInMm}x40`; note('info', `${tag}: pasted with no height: taken as`, input.sizeInMm); }
      await svc.sobs.update(ctx, m.sobId, input);
      await svc.flow.completeSob(ctx, m.sobId);
      return { summary: `side ${input.processSide}` };
    }));
    if (!ok) return false;
    m.sobDone = true; save();
  }
  if (!m.artworkId) {
    const aw = await step(`${tag}: ArtWork approved`, () => asMe(async (ctx) => {
      const a = await svc.artworks.openOfSob(ctx, m.sobId);
      await svc.artworks.update(ctx, a.id, { nvz: ['No'] });
      await svc.artworks.approveInternal(ctx, a.id, { imageUrl: `https://files.example/x80/${tag}.jpg`, note: `Approved for the 80-order run (as ${sheetNumber})` });
      return { id: a.id, number: a.number, summary: a.number };
    }));
    if (!aw) return false;
    m.artworkId = aw.id; save();
  }
  return true;
};
const ordersMix = async () => {
  const picked = await pickMix();
  const reads = await readings();
  note('info', `${picked.length} jobs, ${picked.reduce((t, p) => t + p.orders.length, 0)} orders`, picked.map((p) => `${p.key} ${p.sheetNumber} x${p.orders.length}`).join(', '));
  for (const [i, p] of picked.entries()) {
    if (only && !only.includes(p.key)) continue;
    const s = state.orders[p.key] ?? (state.orders[p.key] = { from: p.sheetNumber, members: p.orders.map(() => ({})) });
    if (s.sheetId) continue;
    let all = true;
    for (const [n, m] of s.members.entries()) all = (await copyOrder(p.orders.length > 1 ? `${p.key}.${n + 1}` : p.key, m, p.orders[n], p.sheetNumber)) && all;
    if (!all) continue;
    Object.assign(s, { orderId: s.members[0].orderId, orderNumber: s.members[0].orderNumber, sobId: s.members[0].sobId, sobNumber: s.members[0].sobNumber, artworkId: s.members[0].artworkId });
    const [old] = await q('select * from job_sheets where id = $1', [p.sheetId]);
    const back = (await q('select 1 from sales_order_bookings where id = any($1) and process_side <> $2 limit 1', [s.members.map((m) => m.sobId), 'front'])).length > 0;
    // Laminated and unlaminated orders on one sheet: the laminated ones are separated first, each its share of the sheet by UPS
    const film = (await q(`select id, (coalesce(jsonb_array_length(front->'laminationIds'), 0) + coalesce(jsonb_array_length(back->'laminationIds'), 0)) > 0 as f from sales_order_bookings where id = any($1)`, [s.members.map((m) => m.sobId)]));
    const filmOf = (m) => film.find((x) => x.id === m.sobId)?.f;
    const mixed = s.members.some(filmOf) && !s.members.every(filmOf);
    const [w, l] = String(old.job_size).split(/x/i).map(Number);
    const allUps = p.orders.reduce((t, o) => t + o.ups, 0);
    const own = (m, n) => (mixed && filmOf(m) ? { separatedWidthIn: w, separatedLengthIn: Math.round((l * p.orders[n].ups * 100) / allUps) / 100, separatedSheetsPerParent: 1 } : {});
    await step(`${p.key}: Job Sheet of ${s.members.length} order(s) as ${p.sheetNumber}`, () => asMe(async (ctx) => {
      const js = await svc.sheets.create(ctx, {
        plantId, paperItemId: old.paper_item_id, paperCut: old.paper_cut || 1, wastage: old.wastage || 100, jobSize: old.job_size, machineId: old.machine_id ?? undefined,
        frontImageUrl: old.front_image_url || `https://files.example/x80/${p.key}-front.jpg`, frontInkReadingId: reads[i % reads.length].id,
        ...(back ? { backImageUrl: old.back_image_url || `https://files.example/x80/${p.key}-back.jpg`, backInkReadingId: reads[(i + 2) % reads.length].id } : { backImageUrl: old.back_image_url ?? undefined }),
        rows: s.members.map((m, n) => ({ artworkId: m.artworkId, ups: p.orders[n].ups, productionQty: p.orders[n].pcs, ...own(m, n) })),
      });
      const done = await svc.sheets.complete(ctx, js.id);
      s.sheetId = js.id; s.sheetNumber = done.number; save();
      return { summary: `${done.number}: ${done.sheetQuantity} sheets${done.completionWarnings?.length ? `; ${done.completionWarnings.join(' | ')}` : ''}` };
    }));
  }
};

// ── plans: Job Plan from each sheet, approved; its Work Order and MR, sent to procurement ──
const each = async (want, fn) => {
  for (const [key, s] of Object.entries(state.orders)) {
    if (only && !only.includes(key)) continue;
    if (!want(s)) continue;
    await fn(key, s);
    save();
  }
};
const plansPhase = async () => {
  await each((s) => s.sheetId && !s.woId, async (key, s) => {
    if (!s.planId) {
      const made = await step(`${key}: Job Plan from ${s.sheetNumber}`, () => asMe(async (ctx) => {
        const p = await svc.plans.fromJobSheet(ctx, s.sheetId);
        return { id: p.id, number: p.number, summary: `${p.number}: ${p.targetQty} pcs at ${p.ups} UPS, ${p.netSheets}/${p.grossSheets} sheets; route ${p.steps.map((x) => x.operation).join(' → ')}; ${p.lines.length} lines (${p.calcStatus})${p.blockers.length ? `; blockers: ${p.blockers.join(' | ')}` : ''}` };
      }));
      if (!made) return;
      s.planId = made.id; s.planNumber = made.number;
    }
    // SCENARIO_PLAN=1 (owner 2026-12-26): what the old Job Card had, changed on the plan: 25 more extra sheets, the paper
    // cut in 2 with its Sheeting step first, the trim waste; carried on to the Work Order and the floor
    if (process.env.SCENARIO_PLAN === '1' && s.planEdited !== s.planId) {
      await step(`${key}: ${s.planNumber}: 25 extra sheets, paper cut in 2, trim waste`, () => asMe(async (ctx) => {
        const p = await svc.plans.get(ctx, s.planId);
        if (p.status !== 'draft') return { summary: `${p.status}: left as it is` };
        const cut = await svc.plans.update(ctx, s.planId, { paperCut: 2, extraSheets: p.extraSheets + 25, trimWaste: '5 mm' });
        if (!p.steps.some((x) => x.operation === 'sheeting') && !cut.blockers.some((b) => /paper is cut in 2/.test(b))) throw new Error('approvable without its cutting step');
        const route = p.steps.some((x) => x.operation === 'sheeting') ? p.steps : [{ seq: 1, operation: 'sheeting', after: [], yieldPct: 100, setupLoss: 0 }, ...p.steps.map((x) => ({ ...x, seq: x.seq + 1, after: x.after.length ? x.after.map((n) => n + 1) : [1] }))];
        const now = await svc.plans.update(ctx, s.planId, { steps: route.map(({ seq, operation, after, yieldPct, setupLoss }) => ({ seq, operation, after, yieldPct, setupLoss })) });
        return { summary: `${now.printingSheets} job sheets from ${now.paperSheets} paper sheets; ${now.steps.map((x) => x.label).join(' > ')}` };
      }));
      s.planEdited = s.planId;
    }
    const ok = await step(`${key}: ${s.planNumber} approved`, () => asMe(async (ctx) => {
      const p = await svc.plans.get(ctx, s.planId);
      if (p.status === 'draft' && p.blockers.length) await svc.plans.recalculate(ctx, s.planId);
      if (p.status !== 'approved') await svc.plans.approve(ctx, s.planId);
      return { summary: 'approved' };
    }));
    if (!ok) return;
    const wo = await step(`${key}: Work Order from ${s.planNumber}, MR sent to procurement`, () => asMe(async (ctx) => {
      const w = await svc.wos.fromJobPlan(ctx, s.planId);
      const sent = await svc.wos.sendMr(ctx, w.id);
      return { id: w.id, number: w.number, mrId: sent.mr?.id, mrNumber: sent.mr?.number, summary: `${w.number} (${sent.status}), ${sent.mr?.number}: ${sent.mr?.lines.map((l) => `${l.itemName} ${l.quantity} ${l.uom}${l.atFloor ? ' [floor]' : ''}`).join('; ')}` };
    }));
    if (!wo) return;
    Object.assign(s, { woId: wo.id, woNumber: wo.number, mrId: wo.mrId, mrNumber: wo.mrNumber });
  });
};

// ── fix: what the planner does about a plan that can't be approved (each a finding of the run) ──
const fixPhase = async () => {
  // A plan made before a coating called "No" asked nothing (fixed in the 80-order run): cancelled, made again from its sheet
  await each((s) => s.planId && !s.woId, async (key, s) => {
    const p = await asMe((ctx) => svc.plans.get(ctx, s.planId));
    if (p.status !== 'draft' || !p.blockers.some((b) => /Coating: No \(/.test(b))) return;
    const ok = await step(`${key}: ${s.planNumber} cancelled, to be made again`, () => asMe((ctx) => svc.plans.cancel(ctx, s.planId, 'Its coating is "No": no coating step is needed')).then(() => ({ summary: 'cancelled' })));
    if (ok) { s.planId = null; s.planNumber = null; }
  });
  // Master: the pasting options with no glue factor (data finding F4): Four Corner 2 seams, Pocket Type 1.5 (decided, logged)
  for (const [name, factor] of [['Four Corner', 2], ['Pocket Type', 1.5]]) {
    const [o] = await q(`select id, glue_factor from process_options where kind = 'pesting' and name = $1`, [name]);
    if (o && o.glue_factor === null) await step(`glue factor ${factor} on the pasting option ${name}`, () => asMe((ctx) => svc.options.update(ctx, o.id, { glueFactor: factor, reason: 'Run 2026-12-25: the plan could not work out its glue' })).then(() => ({ summary: 'saved' })));
  }
  await each((s) => s.planId && !s.woId, async (key, s) => {
    const p = await asMe((ctx) => svc.plans.get(ctx, s.planId));
    if (p.status !== 'draft') return;
    const blockers = p.blockers.join(' | ');
    // Back printed but no PDF read for it: the plan cancelled, the sheet reopened, the back PDF read, completed again, a new plan
    if (/the back is printed but its PDF is not read/.test(blockers)) {
      const reads = state.readings;
      const back = reads[(Object.keys(state.orders).indexOf(key) + 2) % reads.length];
      const ok = await step(`${key}: back PDF ${back.file}: ${s.planNumber} cancelled, ${s.sheetNumber} reopened, completed again`, () => asMe(async (ctx) => {
        await svc.plans.cancel(ctx, s.planId, 'The back PDF was not read on the Job Sheet');
        await svc.sheets.reopen(ctx, s.sheetId, 'The back PDF to be read');
        const sheet = await svc.sheets.get(ctx, s.sheetId);
        await svc.sheets.update(ctx, s.sheetId, { backInkReadingId: back.id, backImageUrl: sheet.backImageUrl || `https://files.example/r50/${key}-back.jpg`, reason: 'The back PDF read' });
        const done = await svc.sheets.complete(ctx, s.sheetId);
        return { summary: `${done.number} revision ${done.revision}` };
      }));
      if (ok) { delete s.planId; delete s.planNumber; }
      return;
    }
    // Pieces after sheets with nothing cutting them (the SOB asks no die cut): the planner adds the guillotine before the first piece step
    if (/takes pcs but comes after/.test(blockers)) {
      await step(`${key}: Guillotine cutting added to ${s.planNumber}'s route`, () => asMe(async (ctx) => {
        const steps = p.steps.map(({ seq, operation, after, yieldPct, setupLoss }) => ({ seq, operation, after, yieldPct, setupLoss }));
        const i = steps.findIndex((x) => ['packing', 'pasting', 'stripping', 'folding', 'binding'].includes(x.operation));
        const fixed = [...steps.slice(0, i), { operation: 'guillotine', yieldPct: 100, setupLoss: 0 }, ...steps.slice(i)].map((x, n) => ({ ...x, seq: n + 1, after: n ? [n] : [] }));
        const out = await svc.plans.update(ctx, s.planId, { steps: fixed });
        return { summary: `${out.steps.map((x) => x.operation).join(' → ')}; blockers: ${out.blockers.join(' | ') || 'none'}` };
      }));
      return;
    }
    if (/glue factor/.test(blockers)) { await step(`${key}: ${s.planNumber} worked out again`, () => asMe((ctx) => svc.plans.recalculate(ctx, s.planId)).then((x) => ({ summary: x.blockers.join(' | ') || 'no blockers' }))); return; }
    // An SOB with a pasting but no height: the SOB itself is wrong; reopening it while its sheet stands is tried and logged
    if (/has no height/.test(blockers)) {
      await refused(`${key}: ${s.sobNumber} reopened (to give its height) while ${s.sheetNumber} and ${s.planNumber} stand`, () => asMe((ctx) => svc.sobs.reopen(ctx, s.sobId, 'Its size needs the height for the glue')));
      return;
    }
    note('info', `${key}: ${s.planNumber} still blocked`, blockers);
  });
};

// ── look: a plan's figures and lines with how they were worked out, for a hand check ──
const look = async () => {
  await each((s) => s.planId, async (key, s) => {
    const d = await asMe((ctx) => svc.plans.get(ctx, s.planId));
    console.log(`${key} ${d.number} target ${d.targetQty} ups ${d.ups} net ${d.netSheets} gross ${d.grossSheets} printing ${d.printingSheets} paper ${d.paperSheets} cut ${d.paperCut}`);
    for (const x of d.steps) console.log(`   step ${x.seq} ${x.operation} ${x.inQty} ${x.inUnit} -> ${x.outQty} ${x.outUnit} | ${x.how ?? ''}`);
    for (const l of d.lines) console.log(`   line ${l.kind} ${l.itemName} ${l.quantity} ${l.unit} | ${(l.how ?? '').slice(0, 300)}`);
  });
};

// ── stock: each MR reviewed; floor items from the store's opening to the floor; paper and film bought and received ──
const loc = async (kind) => (await q(`select id from storage_locations where plant_id = $1 and kind = $2 order by code limit 1`, [plantId, kind]))[0]?.id;
const stockPhase = async () => {
  const store = await loc('store');
  const floorLoc = await loc('production');
  // 1. Every MR reviewed: each line approved
  await each((s) => s.mrId && !s.reviewed, async (key, s) => {
    const ok = await step(`${key}: ${s.mrNumber} reviewed, every line approved`, () => asMe(async (ctx, me) => {
      const mr = await svc.mrs.get(ctx, s.mrId);
      if (mr.status === 'pending_approval' || mr.status === 'submitted') await svc.mrs.review(ctx, me, s.mrId, mr.lines.map((l) => ({ lineId: l.id, decision: 'approve' })));
      const wo = await svc.wos.get(ctx, s.woId);
      return { summary: wo.mr.lines.map((l) => `${l.itemName}: ${l.status}`).join('; ') };
    }));
    if (ok) s.reviewed = true;
  });
  // 2. The floor items (inks, coatings, glue): the export has no stock, so an opening in the store (decided, logged), then
  //    one Store → Floor transfer of what the jobs ask (each item's need less what the floor has, rounded up to 0.5 Kg)
  //    Topped up again for the orders not yet stocked (the scenarios' orders come after the first transfer)
  state.floorFor ??= state.floorStocked ? Object.values(state.orders).map((s) => s.woId).filter(Boolean) : [];
  const toStock = Object.entries(state.orders).filter(([k, s]) => (!only || only.includes(k)) && s.woId && !state.floorFor.includes(s.woId)).map(([, s]) => s.woId);
  if (toStock.length) {
    const need = await q(`select ml.item_id, i.name, sum(ml.quantity)::float8 as q, coalesce((select sum(b.quantity) from stock_balances b where b.item_id = ml.item_id and b.storage_location_id = $1 and b.stock_type = 'unrestricted'), 0)::float8 as have
      from mr_lines ml join items i on i.id = ml.item_id join material_requisitions m on m.id = ml.mr_id
      where m.job_doc_id = any($2) and i.item_type = 'ink' group by 1, 2`, [floorLoc, toStock]);
    // Each item's need for these jobs (+10 %), on top of what the floor has: what is there is held by the earlier jobs
    const moves = need.map((n) => ({ ...n, move: Math.ceil(n.q * 1.1 * 2) / 2 })).filter((n) => n.move > 0);
    const opened = !moves.length || await step(`store opening for ${moves.length} floor items (inks, coatings, glue) of ${toStock.length} jobs`, () => asMe((ctx) => svc.ledger.post(ctx, {
      postingDate: day(0), reason: 'Opening: the factory export carries no stock (order run)', lines: moves.map((m) => ({ movementType: 'opening', itemId: m.item_id, storageLocationId: store, quantity: m.move + 5, rate: 600 })),
    })).then(() => ({ summary: moves.map((m) => `${m.name} ${m.move + 5}`).join(', ') })));
    if (opened) {
      const moved = !moves.length || await step('Store → Floor transfer of what the jobs ask', () => asMe(async (ctx, me) => {
        const t = await svc.transfers.create(ctx, { plantId, purpose: 'transfer', fromLocationId: store, toLocationId: floorLoc, transferDate: day(0), reason: 'The jobs\' inks, coatings and glue to the floor', lines: moves.map((m) => ({ itemId: m.item_id, storageLocationId: store, stockType: 'unrestricted', quantity: m.move, uom: 'Kg' })) }, me);
        const done = await svc.transfers.submit(ctx, t.id, me);
        return { summary: `${done.number ?? t.number}: ${moves.length} items` };
      }));
      if (moved) { state.floorStocked = true; state.floorFor.push(...toStock); save(); }
    }
  }
  // 3. Paper and film bought: per MR one RFQ to two suppliers of the kind, both quote, the cheaper awarded, its PO sent and received in full
  const paperSuppliers = (await q(`select id, name from suppliers where status = 1 and (name ilike '%paper%' or name ilike '%board%') order by name`));
  const [films] = await q(`select id, name from suppliers where name = 'Ambica Films'`);
  const [chem] = await q(`select id, name from suppliers where name = 'Toyo Ink India Pvt.Ltd.'`);
  let n = 0;
  await each((s) => s.reviewed && !s.bought, async (key, s) => {
    n += 1;
    const lines = await q(`select ml.id, ml.quantity::float8 as q, i.stock_uom as uom, i.name, i.item_type, i.attributes, i.id as item_id
      from mr_lines ml join items i on i.id = ml.item_id where ml.mr_id = $1 and i.item_type <> 'ink' order by ml.line_no`, [s.mrId]);
    const status = new Map((await asMe((ctx) => svc.wos.get(ctx, s.woId))).mr.lines.map((l) => [l.id, l.status]));
    // S05's paper was bought by its own scenario
    const toBuy = lines.filter((l) => status.get(l.id) !== 'Fully reserved' && !(s.boughtShort && l.item_type === 'paper'));
    if (!toBuy.length) { s.bought = true; return; }
    for (const kind of ['paper', 'films']) {
      const mine = toBuy.filter((l) => l.item_type === kind);
      if (!mine.length) continue;
      const suppliers = kind === 'paper' ? [paperSuppliers[n % paperSuppliers.length], paperSuppliers[(n + 7) % paperSuppliers.length]] : [films, chem].filter(Boolean);
      const rateOf = (l) => {
        if (kind === 'films') return 185;
        const a = l.attributes ?? {};
        const sqm = (Number(a.widthIn) || 20) * (Number(a.lengthIn) || 30) * 0.00064516;
        return Math.round(sqm * (Number(a.gsm) || 300) / 1000 * 78 * 100) / 100;
      };
      const bought = await step(`${key}: ${mine.map((l) => `${l.name} ${l.q} ${l.uom}`).join(', ')} bought from ${suppliers.map((x) => x.name).join(' / ')}`, () => asMe(async (ctx, me) => {
        await svc.mrs.sendForRfq(ctx, me, s.mrId, mine.map((l) => l.id)).catch((e) => { if (!/already|sent/i.test(e.message)) throw e; });
        const rfq = await svc.rfqs.create(ctx, { plantId, lines: mine.map((l) => ({ mrLineId: l.id })), suppliers: suppliers.map((x) => x.id), paymentTerms: 'net_30', quoteDeadline: day(3) }, me);
        await svc.rfqs.send(ctx, rfq.id, me);
        const full = await svc.rfqs.get(ctx, rfq.id);
        for (const [i, sup] of suppliers.entries()) {
          await svc.rfqs.recordQuote(ctx, rfq.id, { supplierId: sup.id, validUntil: day(15), lines: full.lines.map((rl) => ({ rfqLineId: rl.id, rate: Math.round(rateOf(mine.find((l) => l.id === rl.mrLineId) ?? mine[0]) * (i ? 1.04 : 1) * 100) / 100, gstPercent: kind === 'paper' ? 12 : 18 })) }, me);
        }
        const review = await svc.reviews.sendRfqForReview(ctx, rfq.id, me);
        for (const rl of full.lines) await svc.reviews.award(ctx, me, review.id, rl.id, [{ supplierId: suppliers[0].id }]);
        const { poIds } = await svc.reviews.sendForPo(ctx, me, review.id);
        const out = [];
        for (const poId of poIds) {
          await svc.pos.update(ctx, poId, { deliveryDate: day(2), modeOfTransport: 'road' });
          const po = await svc.pos.send(ctx, poId, 'manual', me);
          // The mix: every 4th job's material comes in two challans
          const got = MIX && n % 4 === 1 && po.lines.every((l) => l.quantity > 10) ? [(l) => Math.floor(l.quantity * 0.6), (l) => Math.round((l.quantity - Math.floor(l.quantity * 0.6)) * 1000) / 1000] : [(l) => l.quantity];
          for (const [k, part] of got.entries()) {
            const grn = await svc.grns.create(ctx, { poId, storageLocationId: store, receiptDate: day(0), challanNo: `CH-${MIX ? `${PFX}-` : ''}${key}-${kind}${k ? `-${k + 1}` : ''}`, challanDate: day(0), lines: po.lines.map((l) => ({ poLineId: l.id, quantity: part(l) })) }, me);
            await svc.grns.sendToQc(ctx, grn.id, me);
            await svc.grns.recordQc(ctx, me, grn.id, { lines: grn.lines.map((l) => ({ lineId: l.id, accepted: l.quantity })) });
            out.push(`${po.number} → ${grn.number}`);
          }
        }
        return { summary: `${full.number}; ${out.join(', ')}` };
      }));
      if (!bought) return;
    }
    s.bought = true;
  });
  // 4. Ready to schedule once everything is held
  await each((s) => s.bought && !s.ready, async (key, s) => {
    const ok = await step(`${key}: ${s.woNumber} ready to schedule`, () => asMe(async (ctx) => {
      const wo = await svc.wos.get(ctx, s.woId);
      if (wo.status === 'material_pending') await svc.wos.markReady(ctx, s.woId);
      const now = await svc.wos.get(ctx, s.woId);
      return { summary: `${now.status}; ${now.mr.lines.map((l) => `${l.itemName}: ${l.status}`).join('; ')}` };
    }));
    if (ok) s.ready = true;
  });
};

// ── the four changes (SCENARIO_FOUR): the blanks at the tooling vendors, and what the count there must be by hand ──
const FOUR = process.env.SCENARIO_FOUR === '1';
const TOOL_VENDORS = { printing_plate: 'Shreeji Corporation', coating_plate: 'Shreeji Corporation', die_drawing: 'Shreeji Cut & Bend', emboss: 'Shah Pre Press', foils: 'Shah Pre Press' };
const vendorIdOf = async (kind) => (await q('select id from suppliers where name = $1', [TOOL_VENDORS[kind]]))[0].id;
const vendorCount = async (kind) => (await asMe(async (ctx) => svc.vendorStock.balance(ctx, await vendorIdOf(kind), kind))).balance;
/** The count at the vendor is what the run works out by hand, else a gap */
const countCheck = async (kind, why) => {
  const [is, must] = [await vendorCount(kind), state.blanks[kind]];
  note(is === must ? 'ok' : 'gap', `count of ${kind} at ${TOOL_VENDORS[kind]} after ${why}`, `${is} there${is === must ? '' : `, must be ${must}`}`);
};
const blanksPhase = async () => {
  state.blanks ??= {}; state.blanksDone ??= {};
  const store = await loc('store');
  const [paras] = await q(`select id from suppliers where name = 'Paras Graphics'`);
  const inStore = async (itemId) => Number((await q(`select coalesce(sum(quantity), 0) as q from stock_balances where item_id = $1`, [itemId]))[0].q);
  // Way 1: bought into our store, then sent to the vendor; way 2: the PO delivered straight to the vendor
  const PLAN = [['printing_plate', 'TEST Blank printing plate 1030 x 790', 500, 'store'], ['die_drawing', 'TEST Die board', 40, 'vendor'], ['emboss', 'TEST Emboss block blank', 30, 'store'], ['foils', 'TEST Foil block blank', 30, 'vendor'], ['coating_plate', 'TEST Blank coating plate', 50, 'vendor']];
  for (const [kind, name, quantity, way] of PLAN) {
    if (state.blanksDone[kind]) continue;
    const vendorId = await vendorIdOf(kind);
    const before = await vendorCount(kind);
    const ok = await step(`${quantity} ${name} to ${TOOL_VENDORS[kind]} ${way === 'store' ? 'through our store' : 'straight on the PO'}`, async () => {
      const itemId = (await q('select id from items where name = $1', [name]))[0]?.id ?? (await asMe((ctx) => svc.items.create(ctx, { itemType: 'other', name, stockUom: 'Nos', hsnCode: '8442', gstRate: 18 }))).id;
      const had = await inStore(itemId);
      const said = await asMe(async (ctx, me) => {
        const po = await svc.direct.create(ctx, me, { supplierId: paras.id, plantId, deliveryDate: day(2), modeOfTransport: 'road', lines: [{ itemId, quantity, rate: 100 }], ...(way === 'vendor' ? { deliverToSupplierId: vendorId, deliverToKind: kind } : {}) });
        const sent = await svc.pos.send(ctx, po.id, 'manual', me);
        const grn = await svc.grns.create(ctx, { poId: po.id, storageLocationId: store, receiptDate: day(0), challanNo: `${PFX}-${kind}`, lines: [{ poLineId: sent.lines[0].id, quantity }] }, me);
        await svc.grns.sendToQc(ctx, grn.id, me);
        await svc.grns.recordQc(ctx, me, grn.id, { lines: [{ lineId: grn.lines[0].id, accepted: quantity }] });
        return `${sent.number} → ${grn.number}`;
      });
      if (way === 'vendor') { if (await inStore(itemId) !== had) throw new Error('our store changed'); return { summary: said }; }
      if (await inStore(itemId) !== had + quantity) throw new Error('our store did not get them');
      const batch = (await q(`select batch from stock_balances where item_id = $1 and quantity >= $2 and stock_type = 'unrestricted'`, [itemId, quantity]))[0].batch;
      const trf = await asMe(async (ctx, me) => {
        const x = await svc.transfers.create(ctx, { plantId, purpose: 'send_to_vendor', toSupplierId: vendorId, vendorStockKind: kind, transferDate: day(0), reason: 'Order run', lines: [{ itemId, storageLocationId: store, batch, quantity }] }, me);
        await svc.transfers.submit(ctx, x.id, me);
        return x.number;
      });
      if (await inStore(itemId) !== had) throw new Error('our store still has them');
      return { summary: `${said} → ${trf}` };
    });
    if (!ok) continue;
    state.blanks[kind] = before + quantity; state.blanksDone[kind] = true; save();
    await countCheck(kind, 'they were sent');
  }
};
// What QC finds in each order's tools: whose mistake; R05's Received was taken back
const TOOL_FAULTS = { 'R01/printing_plate': 'vendor', 'R01/emboss': 'ours', 'R02/printing_plate': 'ours', 'R02/die_drawing': 'vendor', 'R03/die_drawing': 'ours', 'R04/printing_plate': 'vendor', 'R04/die_drawing': 'vendor' };
const toolQc = async (key, s, t, st) => {
  s.toolSeen ??= {};
  const at = `${key}/${t.kind}`;
  if (at === 'R05/printing_plate' && !s.toolSeen[`${at}/undo`]) {
    s.toolSeen[`${at}/undo`] = true;
    await asMe((ctx) => svc.steps.undoDone(ctx, t.stepId, 'Counted wrong: one plate is not in'));
    state.blanks[t.kind] += 0;
    await countCheck(t.kind, `${key}'s Received was taken back`);
    return { summary: 'Received taken back' };
  }
  const fault = TOOL_FAULTS[at];
  if (fault && !s.toolSeen[at]) {
    s.toolSeen[at] = true;
    await refused(`${key}: ${t.label} rejected with nobody's mistake said`, () => asMe((ctx) => svc.steps.qc(ctx, t.stepId, { passed: st.qc.pieces - 1, rejected: 1, note: 'Scratched' })), /Whose mistake/);
    await asMe((ctx) => svc.steps.qc(ctx, t.stepId, { passed: st.qc.pieces - 1, rejected: 1, fault, note: fault === 'ours' ? 'We gave the wrong size' : 'Scratched in transport' }));
    if (fault === 'ours') state.blanks[t.kind] -= 1;
    await countCheck(t.kind, `${key}'s QC rejected 1, ${fault === 'ours' ? 'our' : 'the vendor\'s'} mistake`);
    if ((await asMe((ctx) => svc.wos.get(ctx, s.woId))).tools.find((x) => x.kind === t.kind)?.ready) note('gap', `${key}: ${t.label} is ready while its remake is out`);
    return { summary: `1 rejected (${fault}), back to the vendor` };
  }
  await asMe((ctx) => svc.steps.qc(ctx, t.stepId, { passed: st.qc.pieces, rejected: 0 }));
  return { summary: `QC passed (${st.qc.pieces})` };
};

// ── tools: each tool the job needs through Process Approval (requested, sent, the vendor answers ready, received or approved, registered) ──
const OWNER_MAIL = 'patelaryan2707+r50@gmail.com';
const toolsPhase = async () => {
  await each((s) => s.ready && !s.toolsReady, async (key, s) => {
    for (let round = 0; round < 9; round += 1) {
      const wo = await asMe((ctx) => svc.wos.get(ctx, s.woId));
      const open = wo.tools.filter((t) => !t.ready);
      if (!open.length) { s.toolsReady = true; note('ok', `${key}: every tool ready`, wo.tools.map((t) => t.says).join('; ') || 'none needed'); return; }
      for (const t of open) {
        let sentPieces = null;
        const ok = await step(`${key}: ${t.label} (${t.says})`, () => asMe(async (ctx) => {
          if (!t.stepId) {
            const made = await svc.steps.makeFromSheet(ctx, { jobSheetId: s.sheetId, kind: t.kind, ...(t.kind === 'die_drawing' ? { drawingType: 'manual' } : {}) });
            return { summary: `requested: ${made.steps.map((x) => x.number).join(', ')}` };
          }
          const st = await svc.steps.get(ctx, t.stepId);
          if (['pending', 'draft', 'correction_required'].includes(st.status)) {
            const vendor = FOUR ? { supplierId: await vendorIdOf(t.kind), sendToVendor: false } : {};
            const { step: gone, links } = await svc.steps.send(ctx, t.stepId, { ...vendor, sendToManual: true, manualEmails: OWNER_MAIL, fileUrl: `https://files.example/r50/${key}-${t.kind}.pdf`, fileName: `${key}-${t.kind}.pdf`, requirements: 'As the Job Sheet' });
            const link = links.find((l) => l.linkPath) ?? links[0];
            const [, , company, token] = link.linkPath.split('/').slice(-4).length === 4 ? ['', ...link.linkPath.split('/').slice(-3)] : link.linkPath.split('/');
            state.links ??= {}; state.links[t.stepId] = { company, token };
            if (FOUR) sentPieces = { kind: t.kind, used: gone.vendorStock.usedHere, d: gone.details };
            return { summary: `sent (${links.length} link)` };
          }
          if (['sent', 'viewed'].includes(st.status)) {
            const l = state.links?.[t.stepId];
            // A remake is asked by phone: received again, no link
            if (FOUR && st.currentRound > 1) { await svc.steps.markDone(ctx, t.stepId, { note: 'Remake received' }); return { summary: 'remake received' }; }
            if (!l) throw new Error('no link kept for the vendor');
            await svc.links.respond(l.company, l.token, { answer: 'ready', message: `${t.label} ready (50-order run)`, attachmentUrl: `https://files.example/r50/${key}-${t.kind}-proof.pdf` });
            return { summary: 'the vendor answered ready' };
          }
          if (st.status === 'responded') {
            if (t.kind === 'die_drawing') { await svc.steps.review(ctx, t.stepId, { action: 'approve', comments: 'Approved (run)' }); return { summary: 'approved' }; }
            await svc.steps.markDone(ctx, t.stepId, { note: 'Received' });
            return { summary: 'received' };
          }
          // The drawing approved: the die itself is received next (owner 2026-12-26)
          if (st.status === 'drawing_approved') { await svc.steps.markDone(ctx, t.stepId, { note: 'Received' }); return { summary: 'received' }; }
          // Received: every piece checked OK (its QC), its tool into the Tool master
          if (FOUR && st.status === 'done' && st.qc.state === 'waiting') return { summary: 'received: QC next', qcNext: st };
          if (st.status === 'done' && st.qc.state === 'waiting') { await svc.steps.qc(ctx, t.stepId, { passed: st.qc.pieces, rejected: 0 }); return { summary: 'QC passed' }; }
          if (['done', 'approved'].includes(st.status) && !st.toolId) {
            const out = await svc.steps.registerTool(ctx, t.stepId, { code: `${MIX ? PFX : 'R50'}-${key}-${t.kind}`.slice(0, 40).toUpperCase() });
            return { summary: `registered ${out.tool.code} (${out.tool.condition})` };
          }
          if (st.toolId) {
            const tool = await svc.tools.get(ctx, st.toolId);
            // Scenario: R07's plate found damaged on inspection, repaired, inspected again
            if (tool.condition === 'inspect' && key === 'R07' && t.kind === 'printing_plate' && !s.plateDamaged) {
              await svc.tools.move(ctx, st.toolId, 'inspect_damaged', { note: 'Scratch across the plate (scenario)' });
              s.plateDamaged = true;
              return { summary: `${tool.code} damaged on inspection` };
            }
            if (tool.condition === 'damaged') { await svc.tools.move(ctx, st.toolId, 'repaired', { note: 'Plate remade by the vendor' }); return { summary: `${tool.code} repaired` }; }
            if (tool.condition === 'inspect') { await svc.tools.move(ctx, st.toolId, 'inspect_ok', {}); return { summary: `${tool.code} inspected: OK` }; }
            return { summary: `${tool.code} ${tool.condition}` };
          }
          return { summary: `left: ${st.status}, no tool` };
        }));
        if (!ok) return;
        if (sentPieces) {
          // By hand: a plate a colour a side, one die, one block (a foil block a side)
          const d = sentPieces.d;
          const must = d.kind === 'printing_plate' ? d.frontPlates + d.backPlates : d.kind === 'coating_plate' ? d.plates : d.kind === 'foils' ? Math.max(1, (d.front?.on ? 1 : 0) + (d.back?.on ? 1 : 0)) : 1;
          state.blanks[sentPieces.kind] -= must;
          if (sentPieces.used !== must) note('gap', `${key}: ${t.label} took ${sentPieces.used} of ours, must be ${must}`);
          await countCheck(sentPieces.kind, `${key}'s ${must} were sent for`);
        }
        if (ok.qcNext && !(await step(`${key}: ${t.label} QC`, () => toolQc(key, s, t, ok.qcNext)))) return;
      }
    }
  });
};

// ── schedule: operators for the copy (one per kind of work, named by the run); the operations that can be placed now placed
// in route order and released. Owner 2026-12-25: an operation is placed (and released) only once the one before it is
// finished and its QC passed, so the later ones are placed by the floor phase as their turn comes ──
const operators = async () => {
  if (state.operators?.qc) return state.operators;
  // People an earlier run made are used again (their codes are one each)
  const known = new Map((await q(`select code, id from floor_people where code like 'R50-%'`)).map((r) => [r.code, r.id]));
  const kinds = (await q(`select code from operation_types where status = 1`)).map((r) => r.code);
  // Found by the skill they were made for, never by the order the operations happen to be read in
  const bySkill = new Map((await q(`select s.operation, min(p.id::text) as id from floor_person_skills s join floor_people p on p.id = s.person_id where p.code like 'R50-OP%' and p.status = 1 group by s.operation`)).map((r) => [r.operation, r.id]));
  const ms = await q(`select id, operation_kinds from machines where plant_id = $1 or plant_id is null`, [plantId]);
  const out = {};
  for (const [i, k] of kinds.entries()) {
    const wcs = ms.filter((m) => (m.operation_kinds ?? []).includes(k)).map((m) => m.id);
    if (bySkill.has(k)) { out[k] = bySkill.get(k); continue; }
    if (known.has(`R50-OP${i + 1}`)) { note('fail', `operator for ${k}: code R50-OP${i + 1} is another's`); continue; }
    const made = await step(`operator R50 Op ${i + 1} for ${k}`, () => asMe((ctx, me) => svc.people.create(ctx, me, { code: `R50-OP${i + 1}`, name: `R50 Operator ${i + 1}`, plantId, workCentreIds: wcs, skills: [{ operation: k }] })).then((x) => ({ id: x.id, summary: x.name })));
    if (made) out[k] = made.id;
  }
  const qc = known.has('R50-QC1') ? { id: known.get('R50-QC1') } : await step('QC inspector R50 QC', () => asMe((ctx, me) => svc.people.create(ctx, me, { code: 'R50-QC1', name: 'R50 QC Inspector', plantId, workCentreIds: [], skills: [] })).then((x) => ({ id: x.id, summary: x.name })));
  out.qc = qc?.id;
  state.operators = out; save();
  return out;
};
// Processes only job workers do here: placed at one of them, not by hand
const OUT_ONLY = ['die_cut', 'die_cut_emboss', 'lamination', 'foil', 'binding'];
// One operation placed on the first day it fits from day +from: a free machine, else a job worker for a process only job
// workers do (or one that can't be done by hand), else by hand
const placeOne = async (key, s, op, from, shiftId) => {
  const n = Object.keys(state.orders).indexOf(key);
  const m = op.machines.find((x) => !x.why);
  const named = op.jobWorkers.filter((w) => w.does); const jwk = !m && named.length && (OUT_ONLY.includes(op.operation) || !op.modes.includes('manual')) ? named[n % named.length] : null;
  for (let d = from; d < from + (MIX ? 90 : 20); d += 1) {
    const input = m ? { mode: 'machine', machineId: m.id, date: day(d), shiftId } : jwk ? { mode: 'outside', machineId: jwk.id, sendDate: day(d), returnDate: day(d + 1) } : { mode: 'manual', date: day(d), shiftId };
    try {
      await asMe((ctx) => svc.board.place(ctx, s.woId, op.seq, input));
      note('ok', `${key}: ${op.seq} ${op.label} placed`, `${input.mode} ${m?.name ?? jwk?.name ?? ''} day +${d}`);
      return { d, input };
    } catch (e) {
      if (!/room|free|busy|before|after|past|over/i.test(e.message)) { note('fail', `${key}: ${op.seq} ${op.label} placed`, e.message); return null; }
    }
  }
  note('fail', `${key}: ${op.seq} ${op.label}: no place found`);
  return null;
};
// An operation's turn on the floor: placed (if not yet) and released (if not yet)
const putOnFloor = async (key, s, seq, shiftId) => {
  const op = (await asMe((ctx) => svc.board.plan(ctx, s.woId))).operations.find((o) => o.seq === seq);
  if (!op.slot) {
    if (op.placeWhy) { note('fail', `${key}: ${seq} ${op.label} placed`, op.placeWhy); return false; }
    if (!(await placeOne(key, s, op, 1, shiftId))) return false;
  }
  const now = (await asMe((ctx) => svc.wos.get(ctx, s.woId))).operations.find((o) => o.seq === seq);
  if (now.released) return true;
  return !!(await step(`${key}: ${seq} ${op.label} released`, () => asMe((ctx) => svc.board.releaseOperation(ctx, s.woId, seq)).then(() => ({ summary: 'released' }))));
};
const schedulePhase = async () => {
  await operators();
  const [day1] = await q(`select id from shifts where plant_id = $1 and name = 'Day'`, [plantId]);
  await each((s) => s.toolsReady && !s.released, async (key, s) => {
    const p = await asMe((ctx) => svc.board.plan(ctx, s.woId));
    let from = 1;
    for (const op of p.operations) {
      // Not yet: it is placed once the operation before it is finished and its QC passed (the floor phase)
      if (op.slot || op.placeWhy) continue;
      const placed = await placeOne(key, s, op, from, day1.id);
      if (!placed) return;
      from = placed.input.mode === 'outside' ? placed.d + 1 : placed.d;
    }
    s.scheduled = true;
    if (s.holdRelease) return;
    const rel = await step(`${key}: what is placed released`, () => asMe(async (ctx) => {
      const wo = await svc.wos.get(ctx, s.woId);
      const notYet = [];
      const done = [];
      for (const op of wo.operations) {
        if (op.released || !op.placed || op.waitsFor?.length) continue;
        try { await svc.board.releaseOperation(ctx, s.woId, op.seq); done.push(op.seq); } catch (e) { notYet.push(`${op.seq} ${op.label}: ${e.message}`); }
      }
      if (notYet.length) throw new Error(notYet.join(' | '));
      return { summary: `${(await svc.wos.get(ctx, s.woId)).status}; released ${done.join(', ') || 'none'}` };
    }));
    if (rel) s.released = true;
  });
};

// ── floor: each operation in route order: its material issued, started, its output recorded in lots, QC, finished; outside ones on a job work order ──
const WASTE = 'MAKE_READY';
const floorPhase = async () => {
  const ops = await operators();
  const [day1] = await q(`select id from shifts where plant_id = $1 and name = 'Day'`, [plantId]);
  await each((s) => s.released && !s.ran, async (key, s) => {
    for (let guard = 0; guard < 40; guard += 1) {
      const wo = await asMe((ctx) => svc.wos.get(ctx, s.woId));
      const next = wo.operations.find((o) => o.state !== 'Done' && o.after.every((b) => wo.operations.find((x) => x.seq === b)?.state === 'Done'));
      if (!next) { s.ran = wo.operations.every((o) => o.state === 'Done'); if (!s.ran) note('fail', `${key}: stuck`, wo.operations.map((o) => `${o.seq} ${o.label} ${o.state}`).join('; ')); return; }
      const done = await runOperation(key, s, wo, next, ops, day1.id);
      if (!done) return;
    }
  });
};
const pointsOf = (c) => (c.qc?.template?.points ?? []).map((p) => ({ parameter: p.parameter, value: p.numeric ? (Number(p.min ?? 0) + Number(p.max ?? 0)) / 2 || 1 : (p.expected ?? 'Pass') }));
// Start: the first-sheet QC result given with it when the Start asks for it (owner 2026-12-25)
const startInput = (c, operatorId, shiftId, qcId) => ({ operatorId, shiftId, ...(c.qc?.firstSheetAtStart ? { firstSheet: { inspectorId: qcId, points: pointsOf(c), note: 'First sheet checked at Start' } } : {}) });
// The four changes: each order's sheets are not all good. where: the first operation in house, or the first at a job worker
const SHEET_FAULTS = {
  R01: { where: 'house', held: 20, rejected: 30, heldThen: { accepted: 15, rejected: 5 }, decide: [{ sorted: 20, rework: 10, scrap: 5, cause: 'MACHINE' }], settle: 'close' },
  R02: { where: 'house', rejected: 40, decide: [{ useAsIs: 40, cause: 'STEP_BEFORE', concession: 'Customer accepts a light shade' }] },
  R03: { where: 'house', rejected: 50, decide: [{ scrap: 50, cause: 'OPERATOR' }], settle: 'makeup' },
  R04: { where: 'job', rejected: 25, decide: [{ sorted: 15, scrap: 10, cause: 'JOB_WORKER' }], settle: 'close' },
  R05: { where: 'job', rejected: 12, decide: [{ scrap: 12, cause: 'JOB_WORKER', undo: true }, { sorted: 12, cause: 'JOB_WORKER' }] },
};
const accounted = (x) => x.accepted + x.held + x.rework + x.rejected + x.pending + x.scrapped;
const faultyLot = async (key, s, seq, qcId, c, lot, f) => {
  const label = `${key}: QC of ${c.op.label} entry ${lot.entryNo}`;
  const see = () => asMe((ctx) => svc.floor.console(ctx, s.woId, seq));
  const inspect = (input) => asMe((ctx) => svc.floor.inspect(ctx, s.woId, seq, { entryNo: lot.entryNo, inspectorId: qcId, points: pointsOf(c), ...input }));
  const all = accounted(c.qc.totals);
  const whole = async (what) => { const x = (await see()).qc.totals; if (accounted(x) !== all) note('gap', `${label}: ${what}: ${accounted(x)} accounted of ${all}`, x); return x; };
  const held = f.held ?? 0;
  await inspect({ kind: 'lot', accepted: lot.pending - held - f.rejected, held, rejected: f.rejected, ...(held ? { holdReason: 'Shade to check' } : {}) });
  note('ok', `${label}`, `${lot.pending - held - f.rejected} accepted, ${held} held, ${f.rejected} rejected`);
  await whole('checked');
  await refused(`${key}: ${c.op.label} finished with rejected not decided`, () => asMe((ctx) => svc.floor.finish(ctx, s.woId, seq, { reason: 'PAPER_SHORT', note: 'trying early' })));
  if (held) { await inspect({ kind: 'recheck', from: 'held', ...f.heldThen }); note('ok', `${label}: held checked again`, f.heldThen); await whole('held checked again'); }
  for (const { undo, ...d } of f.decide) {
    const before = (await see()).qc.totals;
    const out = await asMe((ctx) => svc.floor.decide(ctx, s.woId, seq, { entryNo: lot.entryNo, ...d }));
    const now = await whole('decided');
    if (now.scrapped - before.scrapped !== (d.scrap ?? 0) || now.accepted - before.accepted !== (d.sorted ?? 0) + (d.useAsIs ?? 0)) note('gap', `${label}: the decision's figures`, { before, now });
    note('ok', `${label}: rejected decided`, out.decided.words);
    if (d.rework) { await inspect({ kind: 'recheck', from: 'rework', accepted: d.rework }); note('ok', `${label}: rework checked again`, `${d.rework} accepted`); await whole('rework checked again'); }
    if (undo) {
      await asMe((ctx) => svc.floor.cancelDecision(ctx, s.woId, seq, out.qc.decisions[0].id, 'Looked again: they can be sorted'));
      const back = await whole('decision taken back');
      if (back.rejected !== before.rejected) note('gap', `${label}: the decision taken back`, back);
      note('ok', `${label}: decision taken back`, `${back.rejected} rejected wait again`);
    }
  }
  return true;
};
const qcLots = async (key, s, seq, qcId) => {
  const c = await asMe((ctx) => svc.floor.console(ctx, s.woId, seq));
  for (const lot of (c.qc?.lots ?? []).filter((l) => l.pending > 0 || l.sortingPending > 0)) {
    const f = FOUR && SHEET_FAULTS[key];
    if (f && !s.sheetFault && f.where === (c.op.plannedMode === 'outside' ? 'job' : 'house') && lot.pending > 100) {
      s.sheetFault = seq; save();
      if (!(await step(`${key}: ${c.op.label} with rejected sheets`, () => faultyLot(key, s, seq, qcId, c, lot, f).then(() => ({ summary: 'decided' }))))) return false;
      continue;
    }
    const mixed = MIX && c.qc.rejectsToScrap && c.flow?.count.scrap && !lot.jobWorkId;
    const bad = mixed ? Math.floor(lot.pending * 0.005) : 0; const badSorting = mixed ? Math.floor(lot.sortingPending * 0.5) : 0;
    const split = { accepted: lot.pending - bad, rejected: bad, ...(bad ? { cause: 'MACHINE' } : {}), sortingRejected: badSorting };
    const ok = await step(`${key}: QC of ${c.op.label} entry ${lot.entryNo} (${lot.pending}${lot.sortingPending ? ` and ${lot.sortingPending} sorting` : ''})`, () => asMe((ctx) => svc.floor.inspect(ctx, s.woId, seq, { kind: 'lot', entryNo: lot.entryNo, inspectorId: qcId, points: pointsOf(c), ...split })).then((x) => ({ summary: x.inspected.words })));
    if (!ok) return false;
    if (bad || badSorting) {
      // Its rejects are its own scrap at once; the rest goes on
      const e = c.entries.find((x) => x.entryNo === lot.entryNo);
      const [on] = await q(`select (o.scrap_qty + coalesce((select sum(d.scrap_qty) from work_order_qc_decisions d where d.output_id = o.id and d.cancelled_at is null), 0) + coalesce((select sum(i.sorting_rejected_qty) from work_order_inspections i where i.output_id = o.id and i.cancelled_at is null), 0))::int as scrap from work_order_outputs o where o.id = $1`, [e.id]);
      if (on.scrap !== e.scrap + bad + badSorting) note('gap', `${key}: ${c.op.label} scrap after QC`, `${on.scrap}, must be ${e.scrap + bad + badSorting}`);
    }
  }
  return true;
};
const runOperation = async (key, s, wo, op, ops, shiftId) => {
  // Its turn: placed and released now that the one before it is finished and its QC passed
  if (!(await putOnFloor(key, s, op.seq, shiftId))) return false;
  const c = await asMe((ctx) => svc.floor.console(ctx, s.woId, op.seq));
  const R = op.outQty / op.inQty;
  const label = `${key}: ${op.seq} ${op.label}`;
  // Its store material asked and issued (an operation with store lines: the board for the first). At a job worker there is
  // no issue: its material goes with the challan straight from the store (owner 2026-12-25)
  const needsIssue = c.op.plannedMode !== 'outside' && ((wo.mr?.lines ?? []).some((l) => l.stepSeq === op.seq && !l.atFloor) || (op.seq === wo.operations[0].seq && (wo.mr?.lines ?? []).some((l) => !l.stepSeq && !l.atFloor)));
  if (needsIssue && !(op.issueRequests ?? []).some((r) => ['issued', 'partially_returned'].includes(r.status))) {
    const ok = await step(`${label}: its material asked and issued`, () => asMe(async (ctx, me) => {
      let slip = (op.issueRequests ?? []).find((r) => r.status === 'draft');
      if (!slip) slip = (await svc.wos.requestIssue(ctx, s.woId, op.seq)).operations.find((o) => o.seq === op.seq).issueRequests.find((r) => r.status === 'draft');
      const out = await svc.issues.issue(ctx, slip.id, me);
      return { summary: `${out.number ?? slip.number} ${out.status ?? ''}` };
    }));
    if (!ok) return false;
  }
  // Outside: a job work order for all of it, sent, received (1 % the job worker's waste), its lots through QC, closed
  if (c.op.plannedMode === 'outside') {
    return step(`${label} at the job worker`, () => (async () => {
      // One already sent (a run stopped after its challan) is carried on with
      const [open] = await q(`select j.id from job_work_orders j join documents d on d.id = j.id where j.wo_id = $1 and j.seq = $2 and d.status = 'sent'`, [s.woId, op.seq]);
      const jw = open ?? await asMe((ctx) => svc.jobWork.create(ctx, { woId: s.woId, seq: op.seq, expectedReturn: day(2), vehicle: 'GJ01AB1234' }));
      const sent = open ? await asMe((ctx) => svc.jobWork.get(ctx, jw.id)) : await asMe((ctx) => svc.jobWork.send(ctx, jw.id));
      for (const m of sent.materials) note('ok', `${label}: ${m.itemName} went with the challan`, `${m.quantity} ${m.uom} from the ${m.source}`);
      const qty = sent.quantity ?? jw.quantity;
      const wasteIn = Math.floor(qty * 0.01);
      // The inward receipt (owner 2026-12-25): what came back and the good; the waste worked out
      let r;
      if (FOUR) {
        // Back in two receipts; what can't be right is refused on the way
        const first = Math.floor(qty * 0.6);
        await refused(`${label}: its challan sent twice`, () => asMe((ctx) => svc.jobWork.send(ctx, jw.id)));
        await refused(`${label}: ${qty + 1} back of ${qty} sent`, () => asMe((ctx) => svc.jobWork.receive(ctx, jw.id, { good: Math.floor((qty + 1) * R), back: qty + 1 })));
        r = await asMe((ctx) => svc.jobWork.receive(ctx, jw.id, { good: Math.floor(first * R), back: first }));
        if (r.outside !== qty - first) note('gap', `${label}: outside after the first receipt`, `${r.outside}, must be ${qty - first}`);
        await refused(`${label}: closed with ${qty - first} still outside`, () => asMe((ctx) => svc.jobWork.close(ctx, jw.id, {})), /still at the job worker/);
        r = await asMe((ctx) => svc.jobWork.receive(ctx, jw.id, { good: Math.floor((qty - first - wasteIn) * R), back: qty - first }));
        await refused(`${label}: closed before QC`, () => asMe((ctx) => svc.jobWork.close(ctx, jw.id, {})), /QC first/);
      } else {
        const sorting = MIX && c.op.outUnit !== 'pcs' && op.seq !== wo.operations.at(-1).seq ? Math.floor(qty * 0.02 * R) : 0;
        r = await asMe((ctx) => svc.jobWork.receive(ctx, jw.id, { good: Math.floor((qty - wasteIn) * R) - sorting, ...(sorting ? { sorting } : {}), back: qty }));
        if (sorting && r.receipts.at(-1).sorting !== sorting) note('gap', `${label}: the receipt's Sorting`, `${r.receipts.at(-1).sorting}, must be ${sorting}`);
      }
      const last = r.receipts.at(-1);
      if (!FOUR && last.waste !== Math.floor(qty * R) - last.good - (last.sorting ?? 0)) throw new Error(`Receipt waste ${last.waste} is not ${Math.floor(qty * R)} - ${last.good}`);
      if (!(await qcLots(key, s, op.seq, ops.qc))) throw new Error('QC of the job work receipt failed');
      // Its tools came back with the goods (owner 2026-12-25: they are back before it closes)
      if (FOUR && (sent.goesWith?.tools ?? []).some((t) => t.out)) await refused(`${label}: closed with its tool still out`, () => asMe((ctx) => svc.jobWork.close(ctx, jw.id, {})));
      for (const t of sent.goesWith?.tools ?? []) if (t.out) await asMe((ctx) => svc.jobWork.toolBack(ctx, jw.id, t.toolId, {}));
      const shut = await asMe((ctx) => svc.jobWork.close(ctx, jw.id, { note: 'All back' }));
      for (const m of shut.materials) note(m.left === 0 && Math.abs(m.quantity - m.used - m.backQty) < 0.001 ? 'ok' : 'gap', `${label}: ${m.itemName} accounted for`, `${m.quantity} ${m.uom} sent, ${m.used} used, ${m.backQty} back to the ${m.source}`);
      const c2 = await asMe((ctx) => svc.floor.console(ctx, s.woId, op.seq));
      if (c2.run && c2.run.status !== 'done') await asMe((ctx) => svc.floor.finish(ctx, s.woId, op.seq, c2.inputLeft > 0 ? { reason: 'PAPER_SHORT', note: 'rest at the job worker as waste' } : {}));
      return { summary: `${sent.number}: ${qty} ${op.inUnit} sent, ${r.received?.good ?? '?'} good back` };
    })());
  }
  if (PHONE) return phoneRun(key, s, op, ops, label);
  if (!c.run) {
    const operatorId = ops[op.operation];
    const ok = await step(`${label} started${c.qc?.firstSheetAtStart ? ' (first sheet passed at Start)' : ''}`, () => whenFree(() => asMe((ctx) => svc.floor.start(ctx, s.woId, op.seq, startInput(c, operatorId, shiftId, ops.qc)))).then((x) => ({ summary: `${x.run?.status}${c.qc?.firstSheetAtStart ? `, first sheet ${x.qc?.firstSheet}` : ''}` })));
    if (!ok) return false;
  }
  let now = await asMe((ctx) => svc.floor.console(ctx, s.woId, op.seq));
  if (now.flow) return newFlow(key, s, op, ops, label);
  if (now.qc?.firstSheetNeeded && now.qc.firstSheet !== 'approved') {
    const ok = await step(`${label}: first sheet QC`, () => asMe((ctx) => svc.floor.inspect(ctx, s.woId, op.seq, { kind: 'first_sheet', inspectorId: ops.qc, points: pointsOf(now) })).then((x) => ({ summary: x.qc.firstSheet })));
    if (!ok) return false;
  }
  // Two lots: 60 % then the rest, 1.5 % waste
  for (const share of [0.6, 1]) {
    now = await asMe((ctx) => svc.floor.console(ctx, s.woId, op.seq));
    if (now.recordWhy) { if (share === 1) break; note('info', `${label}: not recorded`, now.recordWhy); break; }
    const left = now.inputLeft;
    const input = share === 1 ? left : Math.floor(left * share);
    if (input <= 0) continue;
    const waste = Math.floor(input * 0.015 * R);
    const good = Math.floor(input * R) - waste;
    // Owner 2026-12-25: the sheets run and the good are typed, the waste worked out (checked here)
    const ok = await step(`${label}: ${good} good of ${input} ${op.inUnit} run`, () => asMe((ctx) => svc.floor.record(ctx, s.woId, op.seq, { scanId: `R50-${key}-${op.seq}-${share}`, good, run: input })).then((x) => {
      const e = x.entries.at(-1);
      if (e.waste !== Math.floor(input * R) - good) throw new Error(`Waste ${e.waste} is not ${Math.floor(input * R)} - ${good}`);
      return { summary: `waste ${e.waste} worked out (${e.wasteReason})` };
    }));
    if (!ok) return false;
    if (now.qc?.lotsNeeded && !(await qcLots(key, s, op.seq, ops.qc))) return false;
  }
  now = await asMe((ctx) => svc.floor.console(ctx, s.woId, op.seq));
  return step(`${label} finished`, () => asMe((ctx) => svc.floor.finish(ctx, s.woId, op.seq, now.inputLeft > 0 ? { reason: 'PAPER_SHORT', note: 'what is left counted as short' } : {})).then((x) => ({ summary: `${x.run?.good} good, ${x.run?.waste} waste` })));
};

/**
 * The floor's own steps (owner 2026-12-28): Make Ready (setup sheets: scrap, then sorting, then good; tool and first sheet
 * checked), Production (some paused), stopped, counted as Good, Sorting and Scrap; Blanking per sales order, its Sorting checked
 */
const newFlow = async (key, s, op, ops, label) => {
  const see = () => asMe((ctx) => svc.floor.console(ctx, s.woId, op.seq));
  const F = (name, ...a) => asMe((ctx) => svc.sheetFlow[name](ctx, s.woId, op.seq, ...a));
  const n = Object.keys(state.orders).indexOf(key);
  let c = await see();
  if (c.flow.phase === 'make_ready') {
    const ok = await step(`${label}: Make Ready`, async () => {
      let left = Math.min(c.flow.opening.total > 200 ? 30 : 4, Math.floor(c.flow.opening.total / 10));
      if (c.op.inUnit !== 'sheets' || op.operation === 'sheeting') left = 0;
      const said = [];
      // Scrap only where it may be used (Die-cut, Pasting), named by its process; then sorting, then good (owner 2026-12-31)
      const uses = [];
      if (c.flow.canScrap) for (const x of c.flow.scraps) { const take = Math.min(left, x.there); if (take > 0) { uses.push({ category: 'scrap', fromSeq: x.seq, quantity: take }); left -= take; said.push(`${take} ${x.label} scrap`); } }
      for (const cat of ['sorting', 'good']) { const take = Math.min(left, c.flow.left[cat]); if (take > 0) { uses.push({ category: cat, quantity: take }); left -= take; said.push(`${take} ${cat}`); } }
      const runs = c.flow.opening.good + c.flow.opening.sorting - uses.filter((u) => !u.fromSeq).reduce((t, u) => t + u.quantity, 0);
      if (c.flow.opening.scrap) note('gap', `${label}: scrap in its input`, c.flow.opening);
      if (c.flow.tools.length && !c.flow.toolsOkAt) c = await F('toolsOk');
      if (c.flow.stopMakeReadyWhy && /first sheet/i.test(c.flow.stopMakeReadyWhy)) {
        await refused(`${label}: Make Ready stopped before its first sheet`, () => F('stopMakeReady'), /first sheet/i);
        c = await asMe((ctx) => svc.floor.inspect(ctx, s.woId, op.seq, { kind: 'first_sheet', inspectorId: ops.qc, points: pointsOf(c) }));
      }
      if (!c.flow.canScrap && c.flow.scraps.some((x) => x.there > 0)) await refused(`${label}: an earlier process's scrap used here`, () => F('stopMakeReady', { uses: [{ category: 'scrap', quantity: 1, fromSeq: c.flow.scraps.find((x) => x.there > 0).seq }] }), /can't use scrap/);
      c = await F('stopMakeReady', { uses });
      if (c.flow.left.total !== runs) note('gap', `${label}: what goes into Production`, `${c.flow.left.total}, must be ${runs}`);
      return { summary: `setup ${said.join(', ') || 'no sheets'}` };
    });
    if (!ok) return false;
    c = await see();
  }
  if (c.flow.phase === 'ready' && !(await step(`${label}: Production started`, () => F('startProduction'), { quiet: true }))) return false;
  c = await see();
  if (c.flow.phase === 'production') {
    if (n % 3 === 0) {
      if (c.run.status !== 'paused') await asMe((ctx) => svc.floor.pause(ctx, s.woId, op.seq, { reason: 'BREAK' }));
      await refused(`${label}: stopped while paused`, () => F('stopProduction'), /paused/);
      await whenFree(() => asMe((ctx) => svc.floor.resume(ctx, s.woId, op.seq)));
    }
    if (!(await step(`${label}: Production stopped`, () => F('stopProduction'), { quiet: true }))) return false;
    c = await see();
  }
  if (c.flow.phase === 'count') {
    const f = c.flow.count;
    const input = { scanId: `${PFX}-${key}-${op.seq}` };
    if (f.orders) input.orders = f.orders.map((o) => { const waste = Math.min(o.good, Math.floor(o.must * 0.005)); return { orderId: o.orderId, good: o.good - waste, sorting: o.sorting, waste }; });
    else if (f.sorting) { const sorting = f.starts.sorting + Math.floor(f.starts.good * 0.02); const scrap = f.starts.scrap + Math.floor(f.starts.good * 0.01); Object.assign(input, { sorting, scrap, good: f.must - sorting - scrap }); }
    else { const waste = Math.floor(f.must * 0.005); Object.assign(input, { good: f.must - waste, waste }); }
    if (n % 3 === 1) await refused(`${label}: counted one too few`, () => F('count', f.orders ? { orders: input.orders.map((o, i) => (i ? o : { ...o, good: o.good - 1 })) } : { ...input, scanId: undefined, good: input.good - 1 }), /must make/);
    // Pressed twice at the same moment: counted once
    const ok = await step(`${label}: counted`, async () => {
      const both = await Promise.allSettled([F('count', input), F('count', input)]);
      if (!both.some((x) => x.status === 'fulfilled')) throw both[0].reason;
      c = await see();
      const mine = c.entries.filter((e) => !e.cancelledAt);
      const rows = f.orders ? f.orders.length : 1;
      if (mine.length !== rows) note('gap', `${label}: counted twice`, `${mine.length} entries, must be ${rows}`);
      return { summary: input.orders ? input.orders.map((o) => `${o.good} good ${o.sorting} sorting ${o.waste} waste`).join('; ') : `${input.good} good${f.sorting ? `, ${input.sorting} sorting, ${input.scrap} scrap` : `, ${input.waste} waste`} of ${f.must}` };
    });
    if (!ok) return false;
  }
  for (const o of c.flow.sorting.filter((x) => x.at === null)) {
    const bad = Math.floor(o.quantity * 0.2);
    if (!(await step(`${label}: ${o.sobNumber}'s ${o.quantity} Sorting pieces checked`, () => F('sorted', { orderId: o.orderId, good: o.quantity - bad, ...(bad ? { reason: 'CUTTING' } : {}) }).then(() => ({ summary: `${o.quantity - bad} good, ${bad} bad` }))))) return false;
  }
  if (!(await qcLots(key, s, op.seq, ops.qc))) return false;
  c = await see();
  if (c.run?.status !== 'done') { note('fail', `${label}: not done after its count and QC`, `${c.run?.status} ${c.finishWhy ?? ''}`); return false; }
  return true;
};

// ── the operator's phone (SCENARIO_PHONE=1, owner 2026-12-26): every in-house operation is sent to its operator and done
// through their own link on the running dev API, as the phone page does it; the supervisor's side through the screens' API.
// Each order is a business situation of its own (BUSINESS); no operator here has a mobile number, so nothing goes on WhatsApp ──
const PHONE = process.env.SCENARIO_PHONE === '1';
const LIVE = process.env.SCENARIO_LIVE || 'http://localhost:4604';
const { legacyId } = P('dist/compat/compat-ids.js');
const http = async (method, url, body, headers = {}) => {
  const r = await fetch(`${LIVE}${url}`, { method, headers: { 'Content-Type': 'application/json', ...headers }, body: body === undefined ? undefined : JSON.stringify(body) });
  const j = await r.json().catch(() => ({}));
  if (r.status >= 400 || j.status === false) throw new Error(`${r.status} ${j.code ?? j.errorCode ?? ''} ${j.message ?? ''}`.trim());
  return j.data;
};
const boss = (method, url, body) => http(method, `/compat/admin${url}`, body, { Authorization: `Bearer ${token}` });
const phoneOf = async (woId, seq) => {
  const { url } = await boss('POST', `/shop-floor/${legacyId(woId)}/${seq}/operator/copy`, {});
  const at = `/api/public${new URL(url).pathname}`;
  const key = `${woId}.${seq}`;
  return { url, key, page: () => http('GET', at), job: async () => (await http('GET', at)).jobs.find((j) => j.key === key) ?? null, press: (action, body = {}) => http('POST', `${at}/${action}`, { job: key, ...body }) };
};
let scan = 0;
const newScan = () => `phone-${PFX}-${Date.now()}-${scan += 1}`;
const giveTo = (woId, seq, personId) => boss('POST', `/shop-floor/${legacyId(woId)}/${seq}/operator/send`, { personId: legacyId(personId) });
const must = (name, ok, detail) => note(ok ? 'ok' : 'gap', name, detail);
/** A second operator of the same work, for the second shift */
const relief = async (operation) => {
  const code = `R50-S-${operation}`.slice(0, 20);
  const [had] = await q('select id from floor_people where code = $1', [code]);
  if (had) return had.id;
  const wcs = (await q('select id from machines where $1 = any(operation_kinds) and (plant_id = $2 or plant_id is null)', [operation, plantId])).map((r) => r.id);
  return (await asMe((ctx, me) => svc.people.create(ctx, me, { code, name: `R50 Second shift ${operation.replace(/_/g, ' ')}`, plantId, workCentreIds: wcs, skills: [{ operation }] }))).id;
};
const BUSINESS = {
  R01: 'an ordinary order; a tea break; sent on one challan with R02',
  R02: 'the press breaks down in the middle of the run',
  R03: 'a bad first sheet, more sheets asked, a dirty plate, the shift changes',
  R04: 'the customer wants part of it before the job is complete',
  R05: 'the operator makes mistakes: wrong counts, double taps, Finish too early, a lost phone; a damaged plate',
  R06: 'the customer puts the order on hold, then raises the quantity while it runs',
  R07: 'an urgent order that must go before the others',
  R08: 'the customer cancels after printing',
};
const phoneRun = async (key, s, op, ops, label) => {
  const seq = op.seq;
  const me = ops[op.operation];
  const con = () => asMe((ctx) => svc.floor.console(ctx, s.woId, seq));
  const firstOp = !op.after.length;
  s.told ??= {};
  const once = async (name, fn) => { if (s.told[`${seq}/${name}`]) return true; const ok = await step(`${label}: ${name}`, fn); if (ok) { s.told[`${seq}/${name}`] = 1; save(); } return ok; };
  const story = async (when, fn) => { if (!s.told[`${seq}/${when}`]) { await fn(); s.told[`${seq}/${when}`] = 1; save(); } };
  if (!s.told[`${seq}/sent`]) {
    if (!(await step(`${label}: sent to the operator's phone`, async () => { const r = await giveTo(s.woId, seq, me); return { summary: r?.holder?.name ?? 'sent' }; }))) return false;
    s.told[`${seq}/sent`] = 1; save();
  }
  // R10: its printing is done by hand on the phone page in a browser
  if (key === 'R10' && firstOp && (await con()).run?.status !== 'done' && !(await con()).run?.operatorDoneAt) return false;
  let ph = await phoneOf(s.woId, seq);
  let job = await ph.job();
  if (!job && (await con()).run?.status !== 'done' && !(await con()).run?.operatorDoneAt && !s.told[`${seq}/finished`]) { note('fail', `${label}: not on the phone`); return false; }
  if (job) must(`${label}: the phone shows the job`, job.productName && job.process, `${job.number} ${job.process} on ${job.machine ?? 'hand'}, make ${job.outQty} ${job.outUnit}: ${job.state}`);
  const points = (bad) => (job.firstSheet?.points ?? []).map((p, i) => ({ parameter: p.parameter, value: p.numeric ? String((Number(p.min ?? 0) + Number(p.max ?? 0)) / 2 || 1) : bad && i === 0 ? 'Fail' : 'Pass' }));

  if (key === 'R05' && firstOp) await story('before start', async () => {
    await refused(`${label}: Finish before Start`, () => ph.press('finish', { good: 10, waste: 0, scanId: newScan() }));
    await refused(`${label}: a job that is not theirs`, () => ph.press('start', { job: `${state.orders.R01.woId}.1` }));
    await refused(`${label}: a first sheet not answered`, () => ph.press('first-sheet', { points: [] }));
  });
  if (job && ['ready', 'first_sheet'].includes(job.state)) {
    if (key === 'R03' && firstOp && job.firstSheet) {
      if (!(await once('first sheet NOT OK', async () => { const r = await ph.press('first-sheet', { points: points(true), photo: `data:image/jpeg;base64,${Buffer.from([0xff, 0xd8, 0xff, 0xd9]).toString('base64')}`, reason: 'COLOUR' }); if (r.firstSheetResult !== 'rejected') throw new Error(r.firstSheetResult); return { summary: 'corrected and checked again' }; }))) return false;
      must(`${label}: nothing runs on a bad first sheet`, !(await con()).run || (await con()).qc.firstSheet !== 'approved', 'not running');
      must(`${label}: the operation is held as Rejected`, (await ph.job()).state === 'rejected', (await con()).op.state);
      await once('the supervisor lets them check again', async () => { const { reports } = await boss('GET', `/shop-floor/${legacyId(s.woId)}/${seq}/operator`); await boss('POST', `/shop-floor/${legacyId(s.woId)}/${seq}/operator/reports/${(reports[0].id ?? reports[0]._id)}`, { answer: 'recheck' }); return { summary: 'answered' }; });
      job = await ph.job();
    }
    if (!(await step(`${label}: START on the phone${job.firstSheet ? ', first sheet OK' : ''}`, async () => {
      // A double tap: started once
      const both = await Promise.allSettled([1, 2].map(() => (job.firstSheet ? ph.press('first-sheet', { points: points(false) }) : ph.press('start'))));
      if (!both.some((x) => x.status === 'fulfilled')) throw both[0].reason;
      const j = await ph.job(); if (j.state !== 'running') throw new Error(`it is ${j.state}`);
      return { summary: `running on ${j.machine ?? 'hand'}` };
    }))) return false;
  }
  if (job?.state === 'wait') { note('fail', `${label}: the phone waits`, `${job.waits.join(', ')}: ${(await con()).startWhy.join(' | ')}`); return false; }

  const R = op.outQty / op.inQty;
  // A share of what is left counted as good and waste (1.5 % waste)
  const make = async (share) => { const j = await ph.job(); const input = share === 1 ? j.inputLeft : Math.floor(j.inputLeft * share); const all = Math.floor(input * R + 1e-6); const waste = Math.floor(all * 0.015); return { good: all - waste, waste, scanId: newScan() }; };
  const goodOf = async () => (await con()).run?.good ?? 0;
  const pause = async (reason, share, words) => step(`${label}: PAUSE, ${words}`, async () => { const before = await goodOf(); const m = reason === 'BREAK' ? {} : await make(share); await ph.press('pause', { reason, ...m }); const after = await goodOf(); if (after - before !== (m.good ?? 0)) throw new Error(`${after - before} counted, ${m.good} typed`); return { summary: m.good === undefined ? 'no count asked' : `${m.good} good, ${m.waste} waste` }; });
  const again = () => step(`${label}: START AGAIN`, async () => { await ph.press('resume'); let j = await ph.job(); let said = 'running';
    // After a repair the first sheet is checked again
    if (j.state === 'first_sheet') { job = j; await ph.press('first-sheet', { points: points(false) }); j = await ph.job(); said = 'first sheet checked again, running'; }
    if (j.state !== 'running') throw new Error(j.state); return { summary: said }; });

  if (key === 'R01' && firstOp) await story('tea', async () => { await pause('BREAK', 0, 'tea break'); await again(); });

  if (key === 'R02' && firstOp) await story('breakdown', async () => {
    await pause('NO_MATERIAL', 0.3, 'waiting for material, 30 % made'); await again();
    await step(`${label}: MACHINE BROKEN on the phone`, async () => { await ph.press('machine'); const j = await ph.job(); if (j.state !== 'count' || !(await con()).downtime.open) throw new Error(`${j.state}, no breakdown entry`); return { summary: `${(await con()).downtime.open.number} opened, the count is asked` }; });
    await refused(`${label}: started again while it is broken`, () => ph.press('resume'));
    await step(`${label}: what was made before it broke counted`, async () => { const m = await make(0.3); await ph.press('count', m); return { summary: `${m.good} good, ${m.waste} waste` }; });
    must(`${label}: the phone says the machine is being repaired`, (await ph.job()).blocked === 'machine', 'blocked');
    const dt = (await con()).downtime.open;
    for (const [action, words] of [['repair', 'Fitter called'], ['test', '20 test sheets'], ['fail', 'Ghosting on the test sheets'], ['test', '50 test sheets fine'], ['release', 'Back in service']]) await step(`${label}: maintenance: ${action}`, () => asMe((ctx) => svc.downtime.step(ctx, dt.id, action, { note: words })).then((x) => ({ summary: x.statusWord })));
    must(`${label}: the phone lets them go on`, (await ph.job()).blocked === null, 'ready again');
    await again();
  });

  if (key === 'R03' && firstOp) await story('hard run', async () => {
    const m0 = (await ph.job()).materials.find((m) => m.store);
    if (m0) {
      await refused(`${label}: more than the whole plan asked`, () => ph.press('material', { material: m0.id, quantity: m0.planned + 1, reason: 'SPOILED' }));
      await step(`${label}: HELP, 30 more ${m0.name} (sheets spoiled)`, async () => { const p = await ph.press('material', { material: m0.id, quantity: 30, reason: 'SPOILED' }); return { summary: p.jobs.find((j) => j.key === ph.key).asks.map((a) => a.status).join() }; });
      await refused(`${label}: asked twice`, () => ph.press('material', { material: m0.id, quantity: 30, reason: 'SPOILED' }));
      await step(`${label}: the supervisor approves, the store gives them`, () => asMe(async (ctx, who2) => {
        const x = (await svc.floor.console(ctx, s.woId, seq)).material.extras.find((e) => e.status === 'asked');
        const [it] = await q('select item_id from mr_lines where id = $1', [m0.id]);
        await svc.ledger.post(ctx, { postingDate: day(0), reason: 'Opening: the extra sheets (order run)', lines: [{ movementType: 'opening', itemId: it.item_id, storageLocationId: await loc('store'), quantity: 30, rate: 10 }] });
        await svc.floorMat.approve(ctx, s.woId, x.id, {});
        const e = (await svc.floor.console(ctx, s.woId, seq)).material.extras.find((y) => y.id === x.id);
        await svc.issues.issue(ctx, e.issue.id, who2);
        return { summary: `${e.issue.number} issued` };
      }));
      must(`${label}: the phone says they are given`, (await ph.job()).asks.some((a) => a.given), JSON.stringify((await ph.job()).asks.map((a) => [a.status, a.given])));
    }
    const tool = (await ph.job()).tools[0];
    if (tool) {
      await step(`${label}: HELP, ${tool.label} problem`, async () => { await ph.press('tool', { tool: tool.id }); return { summary: (await ph.job()).state }; });
      await step(`${label}: counted after the stop`, async () => { await ph.press('count', await make(0.4)); const j = await ph.job(); if (j.blocked !== 'tool') throw new Error(`${j.state} ${j.blocked}`); return { summary: 'waits for the plate' }; });
      await refused(`${label}: started again before the supervisor answers`, () => ph.press('resume'));
      const rep = async () => (await boss('GET', `/shop-floor/${legacyId(s.woId)}/${seq}/operator`)).reports.find((r) => r.kind === 'tool' && r.status !== 'done');
      await step(`${label}: the supervisor says Ready (cleaned)`, async () => { await boss('POST', `/shop-floor/${legacyId(s.woId)}/${seq}/operator/reports/${(await rep()).id}`, { answer: 'ready' }); return { summary: 'answered' }; });
      await again();
    }
    // Shift over: the second operator takes it
    const second = await relief(op.operation);
    await refused(`${label}: given to the second operator while the first still runs it`, () => giveTo(s.woId, seq, second));
    await pause('SHIFT_OVER', 0.5, 'shift over');
    const old = ph;
    await step(`${label}: given to the second shift's operator`, async () => { await giveTo(s.woId, seq, second); ph = await phoneOf(s.woId, seq); if (await old.job()) throw new Error('still on the first phone'); if (!(await ph.job())) throw new Error('not on the second phone'); return { summary: (await ph.page()).name }; });
    await refused(`${label}: the first operator presses on it still`, () => old.press('resume'));
    await again();
  });

  if (key === 'R05' && firstOp) await story('mistakes', async () => {
    const j = await ph.job();
    const max = Math.floor(j.inputLeft * R);
    for (const [words, body] of [['more than there is', { good: max + 1, waste: 0 }], ['a minus count', { good: -5, waste: 0 }], ['half a sheet', { good: 10.5, waste: 0 }]]) await refused(`${label}: PAUSE with ${words}`, () => ph.press('pause', { reason: 'NO_MATERIAL', ...body, scanId: newScan() }));
    await refused(`${label}: PAUSE with no reason`, () => ph.press('pause', { good: 5, waste: 0, scanId: newScan() }));
    await step(`${label}: the same count sent twice at once (a weak signal)`, async () => { const m = await make(0.5); await Promise.allSettled([1, 2, 3].map(() => ph.press('pause', { reason: 'NO_MATERIAL', ...m }))); const g = await goodOf(); if (g !== m.good) throw new Error(`${g} counted, must be ${m.good}`); return { summary: `${g} counted once` }; });
    await again();
    const tool = (await ph.job()).tools[0];
    if (tool) {
      await ph.press('tool', { tool: tool.id }); await ph.press('count', { good: 0, waste: 0, scanId: newScan() });
      const at = `/shop-floor/${legacyId(s.woId)}/${seq}/operator`;
      const rep = (await boss('GET', at)).reports.find((r) => r.kind === 'tool' && r.status !== 'done');
      await step(`${label}: the ${tool.label} is damaged: out of use`, async () => { await boss('POST', `${at}/reports/${rep.id}`, { answer: 'damaged' }); const [x] = await q('select condition from tools where id = $1', [tool.id]); return { summary: x?.condition }; });
      await refused(`${label}: said Ready while it is still damaged`, () => boss('POST', `${at}/reports/${rep.id}`, { answer: 'ready' }));
      await step(`${label}: repaired, inspected, ready again`, async () => { await asMe(async (ctx) => { await svc.tools.move(ctx, tool.id, 'repaired', { note: 'Scratch cleaned' }); const c = (await svc.tools.get(ctx, tool.id)).condition; if (c === 'inspect') await svc.tools.move(ctx, tool.id, 'inspect_ok'); }); await boss('POST', `${at}/reports/${rep.id}`, { answer: 'ready' }); return { summary: (await ph.job()).state }; });
      await again();
    }
    await step(`${label}: the phone is lost: its link stopped, a new one made`, async () => {
      await boss('POST', `/shop-floor/${legacyId(s.woId)}/${seq}/operator/stop`, {});
      const dead = await ph.page().then(() => false, (e) => /404/.test(e.message));
      if (!dead) throw new Error('the old link still opens');
      ph = await phoneOf(s.woId, seq); if (!(await ph.job())) throw new Error('not on the new link');
      return { summary: 'the old link opens nothing' };
    });
    await step(`${label}: FINISH pressed too early, given back`, async () => {
      await ph.press('finish', { good: 100, waste: 0, scanId: newScan(), reason: 'OTHER', leftOver: [] });
      if (await ph.job()) throw new Error('still on the phone after Finish');
      await boss('POST', `/shop-floor/${legacyId(s.woId)}/${seq}/operator/back`, {});
      const b = await ph.job(); if (b?.state !== 'running') throw new Error(`back as ${b?.state}`);
      return { summary: 'running again' };
    });
  });

  if (key === 'R04' && op.operation === 'packing') await story('part first', async () => {
    await pause('DAY_OVER', 0.4, 'day over, 40 % packed');
    if (!(await qcLots(key, s, seq, ops.qc))) return;
    await sendFinished(key, s, 'part before the job is complete');
    await again();
  });

  // FINISH: the rest counted
  if (await ph.job()) {
    const ok = await step(`${label}: FINISH on the phone`, async () => {
      const cancelled = key === 'R08' && firstOp;
      const m = await make(cancelled ? 0.4 : 1);
      const r = await ph.press('finish', { ...m, reason: cancelled ? 'OTHER' : 'PAPER_SHORT', leftOver: [] });
      if (await ph.job()) throw new Error('still on the phone');
      return { summary: `${m.good} good, ${m.waste} waste; ${r.finished === 'qc' ? 'with QC' : 'done'}` };
    });
    if (!ok) return false;
  }
  if (!(await qcLots(key, s, seq, ops.qc))) return false;
  const end = await con();
  if (end.run?.status !== 'done') { note('gap', `${label}: not done after QC`, `${end.run?.status}: ${end.finishWhy ?? ''} left ${end.inputLeft}`); return false; }
  note('ok', `${label}: done`, `${end.run.good} good, ${end.run.waste} waste`);
  if (key === 'R09' && firstOp) return false;
  if (key === 'R06' && firstOp) await story('hold and raise', async () => {
    await step(`${key}: the customer puts ${s.orderNumber} on hold`, () => asMe((ctx) => svc.orders.hold(ctx, s.orderId, 'Payment to be cleared first')).then(() => ({ summary: 'on hold; the floor goes on' })));
  });
  return true;
};
/** What is ready received, through Final QC, and sent */
const sendFinished = async (key, s, words) => {
  const order = await asMe((ctx) => svc.orders.get(ctx, s.orderId));
  return step(`${key}: ${words}: received, Final QC, dispatched`, async () => {
    await asMe((ctx) => svc.completion.receive(ctx, s.woId, { postingDate: day(0) }));
    const v = await asMe((ctx) => svc.completion.view(ctx, s.woId));
    for (const r of v.receipts.filter((x) => x.status === 'posted' && x.waitsQc)) await asMe((ctx) => svc.completion.finalQc(ctx, s.woId, r.id, { lines: r.lines.map((l) => ({ lineNo: l.lineNo, accepted: l.quantity, rejected: 0 })), note: 'Final QC' }));
    const free = (await asMe((ctx) => svc.dispatch.figures(ctx, [s.orderId]))).fg(s.orderId);
    const d = await asMe((ctx) => svc.dispatch.create(ctx, { clientId: order.clientId, challanNo: `${PFX}/${key}/${words.length}`, challanDate: day(0), vehicleNo: 'GJ01AB1234', lines: [{ orderId: s.orderId, dispatchQty: free }], dispatchNow: true }));
    return { summary: `${free} pieces on ${d.number}; the work order is ${(await asMe((ctx) => svc.wos.get(ctx, s.woId))).status}` };
  });
};

// ── replan: an operation put "by hand" that only job workers do (die cut, lamination, foil): unreleased, taken off, placed at the job worker, released ──
const replanPhase = async () => {
  const [day1] = await q(`select id from shifts where plant_id = $1 and name = 'Day'`, [plantId]);
  await each((s) => s.released && !s.replanned && !s.ran, async (key, s) => {
    const p = await asMe((ctx) => svc.board.plan(ctx, s.woId));
    const n = Object.keys(state.orders).indexOf(key);
    const first = p.operations.findIndex((op) => op.slot?.mode === 'manual' && op.jobWorkers.some((w) => w.does) && OUT_ONLY.includes(op.operation));
    if (first < 0) { s.replanned = true; return; }
    const tail = p.operations.slice(first).filter((o) => o.slot);
    const ok = await step(`${key}: ${tail.map((o) => o.label).join(', ')} taken off (a job worker does ${p.operations[first].label}), placed again, released`, () => asMe(async (ctx) => {
      for (const op of [...tail].reverse()) {
        if (op.released) await svc.board.unreleaseOperation(ctx, s.woId, op.seq, 'Placed again: a job worker does it, not by hand');
        await svc.board.takeOff(ctx, s.woId, op.seq, 'Placed again: a job worker does it, not by hand');
      }
      let d = Math.max(1, Math.round((new Date(p.operations[first].slot.date) - new Date(day(0))) / 864e5));
      const said = [];
      for (const op of tail) {
        const m = op.machines.find((x) => !x.why);
        let input;
        if (op.jobWorkers.some((w) => w.does) && OUT_ONLY.includes(op.operation)) { const named = op.jobWorkers.filter((w) => w.does); const jwk = named[n % named.length]; input = { mode: 'outside', machineId: jwk.id, sendDate: day(d), returnDate: day(d + 1) }; said.push(`${op.label} at ${jwk.name}`); d += 1; }
        else if (m) { input = { mode: 'machine', machineId: m.id, date: day(d), shiftId: day1.id }; said.push(`${op.label} on ${m.name}`); }
        else { input = { mode: 'manual', date: day(d), shiftId: day1.id }; said.push(`${op.label} by hand`); }
        let placed = false;
        for (let k = 0; k < 15 && !placed; k += 1) {
          try { await svc.board.place(ctx, s.woId, op.seq, input); placed = true; } catch (e) {
            if (!/room|free|busy|shift/i.test(e.message) || input.mode === 'outside') throw e;
            d += 1; input = { ...input, date: day(d) };
          }
        }
        if (!placed) throw new Error(`${op.label}: no room found`);
      }
      const w = await svc.wos.get(ctx, s.woId);
      for (const op of tail) if (!w.operations.find((o) => o.seq === op.seq)?.waitsFor?.length) await svc.board.releaseOperation(ctx, s.woId, op.seq);
      return { summary: said.join(', ') };
    }));
    if (ok) s.replanned = true;
  });
};

// ── settle: what QC scrapped made up by a make-up Work Order (run as an order of its own, key + M) or closed short ──
const settlePhase = async () => {
  for (const [key, s] of Object.entries(state.orders)) {
    // SCENARIO_SETTLE=M01=close,S01=makeup: how a short job of any run is settled
    const how = (FOUR && SHEET_FAULTS[key]?.settle) || (process.env.SCENARIO_SETTLE ?? '').split(',').find((x) => x.startsWith(`${key}=`))?.split('=')[1];
    if (!how || !s.ran || s.settled || (only && !only.includes(key))) continue;
    const short = await asMe((ctx) => svc.wos.shortage(ctx, s.woId));
    note('info', `${key}: short by QC scrap`, `${short.pieces} ${short.unit}: ${short.lines.map((l) => `${l.scrap} at ${l.label}`).join(', ')}`);
    const why = (await asMe((ctx) => svc.completion.view(ctx, s.woId))).completeWhy ?? '';
    note(/short by QC scrap/.test(why) ? 'ok' : 'gap', `${key}: complete is held by the scrap`, why.slice(0, 200));
    if (how === 'close') {
      if (await step(`${key}: closed short`, () => asMe((ctx) => svc.wos.closeShort(ctx, s.woId, { reason: 'CUSTOMER', note: 'Customer takes what is made' })).then(() => ({ summary: `${short.pieces} pcs` })))) s.settled = true;
    } else {
      const m = await step(`${key}: make-up Work Order`, () => asMe(async (ctx) => {
        const made = (await svc.wos.makeUp(ctx, s.woId, {})).made;
        const sent = await svc.wos.sendMr(ctx, made.id);
        return { id: made.id, number: sent.number, mrId: sent.mr.id, mrNumber: sent.mr.number, summary: `${sent.number}: ${sent.targetQty} pcs, ${sent.mr.lines.map((l) => `${l.itemName} ${l.quantity} ${l.uom}`).join('; ')}` };
      }));
      if (m) {
        s.settled = true;
        state.orders[`${key}M`] = { from: s.from, makeUpOf: key, orderId: s.orderId, orderNumber: s.orderNumber, sheetId: s.sheetId, sheetNumber: s.sheetNumber, planId: s.planId, planNumber: s.planNumber, woId: m.id, woNumber: m.number, mrId: m.mrId, mrNumber: m.mrNumber };
      }
    }
    save();
  }
};

// ── four: the four changes checked on the run's own figures, read from the database, not from the app's words ──
const fourCheck = async () => {
  for (const kind of Object.keys(state.blanks ?? {})) await countCheck(kind, 'the whole run');
  const say = (ok, what, detail) => note(ok ? 'ok' : 'gap', what, detail);
  for (const [key, s] of Object.entries(state.orders)) {
    if (!s.woId) continue;
    const wo = await asMe((ctx) => svc.wos.get(ctx, s.woId));
    let before = null;
    const chain = [];
    for (const op of wo.operations) {
      const [o] = await q(`select coalesce(sum(input_qty), 0)::float8 as used, coalesce(sum(good_qty), 0)::int as good, coalesce(sum(waste_qty), 0)::int as waste from work_order_outputs where wo_id = $1 and seq = $2 and cancelled_at is null`, [s.woId, op.seq]);
      const [d] = await q(`select coalesce(sum(scrap_qty), 0)::int as scrap from work_order_qc_decisions where wo_id = $1 and seq = $2 and cancelled_at is null`, [s.woId, op.seq]);
      const c = await asMe((ctx) => svc.floor.console(ctx, s.woId, op.seq));
      const x = c.qc?.totals;
      if (x && (x.held || x.rework || x.rejected || x.pending)) say(false, `${key}: ${op.label} done with sheets not decided`, x);
      if (x && c.qc.lots.length && accounted(x) !== o.good) say(false, `${key}: ${op.label} QC accounts for ${accounted(x)} of ${o.good} good`);
      if (before !== null && o.used > before) say(false, `${key}: ${op.label} ran ${o.used}, QC let ${before} go on`);
      if (Math.abs(o.good + o.waste - o.used * (op.outQty / op.inQty)) > 1) say(false, `${key}: ${op.label} ran ${o.used}, gave ${o.good} + ${o.waste} waste`);
      before = o.good - d.scrap;
      chain.push(`${op.label} ${o.used}→${before}${d.scrap ? ` (${d.scrap} scrapped)` : ''}`);
    }
    note('info', `${key} ${wo.number} ${wo.status}`, chain.join(', '));
    say(wo.status === 'closed', `${key}: ${wo.number} closed`, wo.status);
    const [fg] = await q(`select coalesce(sum(l.quantity), 0)::int as q from work_order_receipt_lines l join work_order_receipts r on r.id = l.receipt_id where r.wo_id = $1 and r.reversal_doc_id is null`, [s.woId]);
    say(fg.q === before, `${key}: finished goods are what the last operation gave`, `${fg.q} of ${before}`);
    const [wip] = await q(`select coalesce(sum(b.quantity), 0)::float8 as q from stock_balances b join storage_locations l on l.id = b.storage_location_id where b.special_stock = 'job' and b.special_ref = $1 and l.kind <> 'fg'`, [s.woId]);
    say(wip.q === 0, `${key}: nothing of it left in work in process or at a job worker`, String(wip.q));
    const jws = await q(`select d.number, d.status from job_work_orders j join documents d on d.id = j.id where j.wo_id = $1`, [s.woId]);
    say(jws.every((j) => ['closed', 'cancelled'].includes(j.status)), `${key}: job work`, jws.map((j) => `${j.number} ${j.status}`).join(', ') || 'none');
    const out = await q(`select t.code from job_work_order_tools x join job_work_orders j on j.id = x.jwo_id join tools t on t.id = x.tool_id where j.wo_id = $1 and x.back_at is null and x.handed_to_jwo_id is null`, [s.woId]);
    say(!out.length, `${key}: its tools are back`, out.map((x) => x.code).join(', ') || 'all in');
  }
  const [bad] = await q(`select count(*)::int as n from stock_balances where quantity < 0`);
  say(bad.n === 0, 'no stock below 0', String(bad.n));
  const [diff] = await q(`select count(*)::int as n from (select item_id, storage_location_id, batch, stock_type, special_stock, special_ref, sum(quantity) as q from stock_movements group by 1, 2, 3, 4, 5, 6) m
    full join stock_balances b using (item_id, storage_location_id, batch, stock_type, special_stock, special_ref) where coalesce(m.q, 0) <> coalesce(b.quantity, 0)`);
  say(diff.n === 0, 'every stock balance is the sum of its movements', `${diff.n} differ`);
};

// ── finish: what the last step gave received into finished goods, Final QC, completed (why when short), closed ──
const finishPhase = async () => {
  await each((s) => s.ran && !s.closed, async (key, s) => {
    const n = Object.keys(state.orders).indexOf(key);
    if (!s.received && (await asMe((ctx) => svc.completion.view(ctx, s.woId))).available === 0) s.received = true;
    if (!s.received) {
      const r = await step(`${key}: finished goods received`, () => asMe(async (ctx) => {
        const v = await svc.completion.receive(ctx, s.woId, { postingDate: day(0) });
        const last = v.receipts.at(-1);
        return { summary: `${last.number}: ${last.quantity} pcs (${v.received} of ${v.target})${last.lines.length > 1 ? `; ${last.lines.map((l) => `${l.orderNumber} ${l.quantity}`).join(', ')}` : ''}` };
      }));
      if (!r) return;
      s.received = true;
    }
    const qc = await step(`${key}: Final QC`, () => asMe(async (ctx) => {
      const v = await svc.completion.view(ctx, s.woId);
      const out = [];
      for (const r of v.receipts.filter((x) => x.status === 'posted' && x.waitsQc)) {
        // Every 7th job: 2 % rejected (print smudge), to quarantine
        const lines = r.lines.map((l) => { const rej = n % 7 === 3 ? Math.ceil(l.quantity * 0.02) : 0; return { lineNo: l.lineNo, accepted: l.quantity - rej, rejected: rej, reason: rej ? 'Print smudge on the panel' : undefined }; });
        await svc.completion.finalQc(ctx, s.woId, r.id, { lines, note: 'Final QC (run)' });
        out.push(`${r.number}: ${lines.map((l) => `${l.accepted} accepted${l.rejected ? `, ${l.rejected} rejected` : ''}`).join('; ')}`);
      }
      return { summary: out.join(' | ') || 'nothing waiting' };
    }));
    if (!qc) return;
    // What is left in the job's work in process (a film's last Kg: the challan takes the share of what printing gave) goes back
    // to the store unused, at the step its MR line is for, before the job completes
    const left = await q(`select b.item_id, sum(b.quantity)::float8 as q from stock_balances b join storage_locations l on l.id = b.storage_location_id
      where b.special_stock = 'job' and b.special_ref = $1 and b.quantity > 0 and l.kind = 'wip' group by 1`, [s.woId]);
    if (left.length) {
      const wo = await asMe((ctx) => svc.wos.get(ctx, s.woId));
      for (const w of left) {
        const line = wo.mr?.lines.find((l) => l.itemId === w.item_id);
        if (!line) continue;
        await step(`${key}: ${w.q} ${line.uom} ${line.itemName} returned unused`, () => asMe((ctx) => svc.floorMat.returnUnused(ctx, s.woId, line.stepSeq, { returnDate: day(0), lines: [{ mrLineId: line.id, quantity: w.q, returnTo: 'stock', reason: 'Left after the job worker\'s share' }] })).then(() => ({ summary: 'returned' })));
      }
    }
    const done = await step(`${key}: completed`, () => asMe(async (ctx) => {
      const v = await svc.completion.view(ctx, s.woId);
      if (v.completeWhy) throw new Error(v.completeWhy.replace(/\n/g, ' | '));
      const short = v.received < v.target;
      await svc.completion.complete(ctx, s.woId, { note: short ? `${v.target - v.received} short: the sheet carried no wastage allowance` : v.orders?.some((o) => o.short > 0) ? `${v.orders.filter((o) => o.short > 0).map((o) => `${o.sobNumber}: ${o.short}`).join(', ')} short: lost on the floor` : undefined });
      const rec = v.reconciliation.filter((l) => Math.abs(l.difference) > 0.0005);
      return { summary: `${v.received} of ${v.target}${short ? ' (short, said why)' : ''}; reconciliation ${rec.length ? `DIFFERENCES: ${rec.map((l) => `${l.itemName} ${l.difference}`).join(', ')}` : 'all 0'}` };
    }));
    if (!done) return;
    const closed = await step(`${key}: closed`, () => asMe((ctx) => svc.completion.close(ctx, s.woId)).then(() => ({ summary: 'closed' })));
    if (closed) s.closed = true;
  });
};

// ── dispatch: the accepted pieces sent on a challan (one order in two parts), delivered ──
const dispatchMix = async () => {
  // A make-up job has no orders of its own: its pieces leave with the job it makes up
  await each((s) => s.closed && !s.dispatched && s.members, async (key, s) => {
    let all = true;
    const n = Object.keys(state.orders).indexOf(key);
    for (const [i, m] of s.members.entries()) {
      if (m.dispatched) continue;
      const tag = s.members.length > 1 ? `${key}.${i + 1}` : key;
      const free = (await asMe((ctx) => svc.dispatch.figures(ctx, [m.orderId]))).fg(m.orderId);
      if (!(free > 0)) { note('fail', `${tag}: nothing free to dispatch`, String(free)); all = false; continue; }
      const send = (qty, no) => asMe((ctx) => svc.dispatch.create(ctx, { clientId: m.clientId, challanNo: `${PFX}/${tag}/${no}`, challanDate: day(0), vehicleNo: 'GJ01AB1234', transporter: 'Own vehicle', lines: [{ orderId: m.orderId, dispatchQty: qty }], dispatchNow: true }));
      const sentQty = async () => Number((await q(`select coalesce(sum(l.quantity), 0) as q from dispatch_lines l join documents d on d.id = l.dispatch_id where l.order_id = $1 and d.status not in ('cancelled', 'draft')`, [m.orderId]))[0].q);
      await refused(`${tag}: ${free + 1} sent when ${free} are free`, () => send(free + 1, 'X'));
      // Never more than ordered goes: what was made over stays in finished goods
      const before = await sentQty();
      const ordered = Number((await q('select quantity from orders_received where id = $1', [m.orderId]))[0].quantity);
      const goes = Math.min(free, ordered - before);
      if (goes < free) await refused(`${tag}: ${goes + 1} sent when ${goes} are left of the order`, () => send(goes + 1, 'Y'));
      const parts = n % 5 === 1 && goes > 1 ? [Math.floor(goes / 2), goes - Math.floor(goes / 2)] : [goes];
      let ok = true;
      for (const [k, qty] of parts.entries()) ok = ok && !!(await step(`${tag}: ${qty} pcs dispatched${parts.length > 1 ? ` (part ${k + 1} of 2)` : ''}`, () => send(qty, k + 1).then((d) => ({ summary: `${d.number ?? d.challanNo}: ${d.status}` }))));
      if (!ok) { all = false; continue; }
      const sent = await sentQty();
      if (sent !== before + goes) note('gap', `${tag}: sent`, `${sent}, must be ${before + goes}`);
      if (goes < free) note('info', `${tag}: made over the order, kept in finished goods`, String(free - goes));
      const order = await asMe((ctx) => svc.orders.get(ctx, m.orderId));
      if (order.status !== 'closed') await step(`${tag}: ${order.number} (${order.status}) closed short`, () => asMe((ctx) => svc.orders.closeShort(ctx, m.orderId, 'Customer takes what was dispatched')).then((o) => ({ summary: o.status })));
      m.dispatched = sent; save();
    }
    if (all) s.dispatched = true;
  });
};

/** The mix added up from the database by hand, not from the app's words */
const mixCheck = async () => {
  const say = (ok, what, detail) => note(ok ? 'ok' : 'gap', what, detail);
  let good = 0;
  for (const [key, s] of Object.entries(state.orders)) {
    if (!s.woId) { say(false, `${key}: no work order`); continue; }
    const wo = await asMe((ctx) => svc.wos.get(ctx, s.woId));
    const bad = [];
    for (const op of wo.operations) {
      const [o] = await q(`select coalesce(sum(input_qty), 0)::float8 as used, coalesce(sum(good_qty + sorting_qty + scrap_qty + waste_qty), 0)::float8 as out from work_order_outputs where wo_id = $1 and seq = $2 and cancelled_at is null`, [s.woId, op.seq]);
      if (Math.abs(o.out - o.used * (op.outQty / op.inQty)) > Math.max(1, wo.orders?.length ?? 1)) bad.push(`${op.seq} ${op.label}: ${o.used} in, ${o.out} out at ${op.outQty}/${op.inQty}`);
    }
    if (wo.status !== 'closed') bad.push(`work order ${wo.status}`);
    const [wip] = await q(`select coalesce(sum(abs(b.quantity)), 0)::float8 as q from stock_balances b join storage_locations l on l.id = b.storage_location_id where b.special_stock = 'job' and b.special_ref = $1 and l.kind <> 'fg'`, [s.woId]);
    if (wip.q) bad.push(`${wip.q} left in work in process`);
    const jws = await q(`select d.number, d.status from job_work_orders j join documents d on d.id = j.id where j.wo_id = $1 and d.status not in ('closed', 'cancelled')`, [s.woId]);
    if (jws.length) bad.push(`open job work ${jws.map((j) => j.number).join()}`);
    const [held] = await q(`select count(*)::int as n from mr_lines ml join documents d on d.id = ml.mr_id where ml.mr_id = $1 and d.status not in ('closed', 'fulfilled', 'cancelled')`, [s.mrId]);
    if (held.n) bad.push('its material request is still open');
    for (const [i, m] of (s.members ?? []).entries()) {
      const [fg] = await q(`select coalesce(sum(coalesce(l.accepted, l.quantity)), 0)::int as made, coalesce((select sum(dl.quantity) from dispatch_lines dl join documents d on d.id = dl.dispatch_id where dl.order_id = $2 and d.status not in ('cancelled', 'draft')), 0)::int as sent from work_order_receipt_lines l join work_order_receipts r on r.id = l.receipt_id where r.wo_id = $1 and l.order_id = $2 and r.reversal_doc_id is null`, [s.woId, m.orderId]);
      const [o] = await q('select quantity::int as q from orders_received where id = $1', [m.orderId]);
      if (fg.sent !== Math.min(fg.made, o.q) || !fg.sent) bad.push(`order ${i + 1}: ${o.q} ordered, ${fg.made} made, ${fg.sent} sent`); else good += 1;
    }
    say(!bad.length, `${key}: ${wo.number}, ${(s.members?.length ?? 1)} order(s)`, bad.join(' | ') || 'every figure agrees');
  }
  note('info', 'orders dispatched and agreeing', good);
  say((await q('select count(*)::int as n from stock_balances where quantity < 0'))[0].n === 0, 'no stock below 0');
  const [diff] = await q(`select count(*)::int as n from (select item_id, storage_location_id, batch, stock_type, special_stock, special_ref, sum(quantity) as q from stock_movements group by 1, 2, 3, 4, 5, 6) m
    full join stock_balances b using (item_id, storage_location_id, batch, stock_type, special_stock, special_ref) where coalesce(m.q, 0) <> coalesce(b.quantity, 0)`);
  say(diff.n === 0, 'every stock balance is the sum of its movements', `${diff.n} differ`);
};

const dispatchPhase = async () => {
  if (MIX) { await dispatchMix(); return; }
  await each((s) => s.closed && !s.dispatched, async (key, s) => {
    const n = Object.keys(state.orders).indexOf(key);
    const order = await asMe((ctx) => svc.orders.get(ctx, s.orderId));
    const free = (await asMe((ctx) => svc.dispatch.figures(ctx, [s.orderId]))).fg(s.orderId);
    if (s.makeUpOf && !(free > 0)) { s.dispatched = true; save(); note('ok', `${key}: its pieces left with ${s.makeUpOf}'s dispatch`); return; }
    if (!(free > 0)) { note('fail', `${key}: nothing free to dispatch`, String(free)); return; }
    // Attack: more than is free
    await refused(`${key}: dispatch ${free + 1} when ${free} are free`, () => asMe((ctx) => svc.dispatch.create(ctx, { clientId: order.clientId, challanNo: `R50X/${key}`, challanDate: day(0), lines: [{ orderId: s.orderId, dispatchQty: free + 1 }], dispatchNow: true })));
    const parts = n % 5 === 1 ? [Math.floor(free / 2), free - Math.floor(free / 2)] : [free];
    for (const [i, qty] of parts.entries()) {
      const ok = await step(`${key}: ${qty} pcs dispatched${parts.length > 1 ? ` (part ${i + 1} of ${parts.length})` : ''}`, () => asMe(async (ctx) => {
        const d = await svc.dispatch.create(ctx, { clientId: order.clientId, challanNo: `${PFX}/${key}/${i + 1}`, challanDate: day(0), vehicleNo: 'GJ01AB1234', transporter: 'Own vehicle', lines: [{ orderId: s.orderId, dispatchQty: qty }], dispatchNow: true });
        return { summary: `${d.number ?? d.challanNo}: ${d.status}` };
      }));
      if (!ok) return;
    }
    const st = await asMe((ctx) => svc.dispatch.orderStatus(ctx, s.orderId)).catch((e) => ({ error: e.message }));
    note('info', `${key}: ${order.number} after dispatch`, st);
    s.dispatched = true;
  });
  // What was made short (every factory Job Sheet has wastage 0, finding F7) is closed short on the order, with why
  await each((s) => s.dispatched && !s.closedShort, async (key, s) => {
    const order = await asMe((ctx) => svc.orders.get(ctx, s.orderId));
    if (order.status !== 'complete') { note('info', `${key}: ${order.number} is ${order.status}: nothing to close short`); s.closedShort = true; return; }
    await refused(`${key}: close short with no reason`, () => asMe((ctx) => svc.orders.closeShort(ctx, s.orderId, '')));
    const ok = await step(`${key}: ${order.number} closed short`, () => asMe(async (ctx) => {
      const o = await svc.orders.closeShort(ctx, s.orderId, 'Made short on the floor (Job Sheet wastage was 0); customer takes what was dispatched');
      return { summary: o.status };
    }));
    if (ok) s.closedShort = true;
  });
};

// ── S05 short: made ready (planning starts), placed; its first operation not released while 80 sheets are short; the rest
// received on the same PO; then released (PDF page 24: material reserved before release) ──
const s05Short = async () => {
  const s = state.orders.S05;
  if (!s?.boughtShort || s.shortDone) return;
  s.bought = true; save();
  await runFor(['S05'], stockPhase, toolsPhase);
  s.holdRelease = true; save();
  await runFor(['S05'], schedulePhase);
  const wo = await asMe((ctx) => svc.wos.get(ctx, s.woId));
  const op1 = wo.operations[0];
  const paper = wo.mr.lines.find((l) => /GSM|gsm|Paper|Board|FBB|Art/i.test(l.itemName) && !l.atFloor);
  note('info', `S05: ${wo.number} ${wo.status}; ${paper?.itemName}: ${paper?.status}`, op1.releaseWhy);
  await refused(`S05: ${op1.seq} ${op1.label} released with its paper short`, () => asMe((ctx) => svc.board.releaseOperation(ctx, s.woId, op1.seq)), /not released/);
  // Its own PO (an earlier run's S05 has the same challan numbers): kept when bought, else this run's latest
  const [g] = s.shortPoId ? [{ po_id: s.shortPoId, po_line_id: s.shortPoLineId }] : await q(`select g.po_id, gl.po_line_id from grns g join grn_lines gl on gl.grn_id = g.id where g.challan_no = 'CH-S05-1' order by g.created_at desc limit 1`);
  const [pl] = await q(`select quantity::float8 as q from po_lines where id = $1`, [g.po_line_id]);
  const [got] = await q(`select coalesce(sum(il.accepted_qty), 0)::float8 as a from grn_inspection_lines il join grn_lines gl on gl.id = il.grn_line_id where gl.po_line_id = $1`, [g.po_line_id]).catch(() => [{ a: null }]);
  const rest = got?.a != null ? pl.q - got.a : Math.ceil((pl.q - Math.floor(pl.q * 0.6)) * 0.1);
  const store = await loc('store');
  const g3 = await step(`S05: third GRN ${rest} (the rejected part sent again), accepted`, () => asMe(async (ctx, me) => {
    const grn = await svc.grns.create(ctx, { poId: g.po_id, storageLocationId: store, receiptDate: day(0), challanNo: 'CH-S05-3', challanDate: day(0), lines: [{ poLineId: g.po_line_id, quantity: rest }] }, me);
    await svc.grns.sendToQc(ctx, grn.id, me);
    await svc.grns.recordQc(ctx, me, grn.id, { lines: [{ lineId: grn.lines[0].id, accepted: rest }] });
    const w = await svc.wos.get(ctx, s.woId);
    const p2 = await svc.pos.get(ctx, g.po_id);
    return { summary: `${grn.number}; PO ${p2.status}; ${paper?.itemName}: ${w.mr.lines.find((l) => l.id === paper?.id)?.status}` };
  }));
  if (!g3) return;
  s.holdRelease = false; save();
  await runFor(['S05'], schedulePhase, replanPhase);
  s.shortDone = true; save();
};

// ── checks: S02's raised quantity is left to plan on a second Job Sheet (its first, complete, keeps its 5000) ──
const checks = async () => {
  // S09: its extra ask (no store stock to issue it) is rejected once the operation finished without it
  const s9 = state.orders.S09;
  if (s9?.ran && !s9.closed) {
    const waiting = await q(`select id, seq from work_order_extras where wo_id = $1 and status = 'asked'`, [s9.woId]);
    for (const x of waiting) await step(`S09: extra ask on operation ${x.seq} rejected (finished without it)`, () => asMe((ctx) => svc.floorMat.reject(ctx, s9.woId, x.id, { note: 'Operation finished without it' })).then(() => ({ summary: 'rejected' })));
  }
  const s = state.orders.S02;
  if (s?.qtyChanged) await step('S02: what is left to plan after the raise', () => asMe(async (ctx) => {
    const d = await svc.sheets.draftFromOrders(ctx, [s.orderId], s.orderNumber ?? 'S02');
    return { summary: d.rows.map((r) => `${r.orderNumber}: ${r.productionQty} of ${r.orderQuantity} still to plan`).join('; ') };
  }));
};

// ── scenarios: twelve more real orders, each taken to a point and then pushed off the happy path (PDF pages 26-37, the owner's list) ──
const runFor = async (keys, ...fns) => { const was = only; only = keys; try { for (const f of fns) await f(); } finally { only = was; } };
const consoleOf = (s, seq) => asMe((ctx) => svc.floor.console(ctx, s.woId, seq));
const stockPhaseReviewOnly = async (s, key) => {
  if (s.reviewed) return;
  const ok = await step(`${key}: ${s.mrNumber} reviewed, every line approved`, () => asMe(async (ctx, me) => {
    const mr = await svc.mrs.get(ctx, s.mrId);
    if (mr.status !== 'approved') await svc.mrs.review(ctx, me, s.mrId, mr.lines.map((l) => ({ lineId: l.id, decision: 'approve' })));
    return { summary: 'approved' };
  }));
  if (ok) s.reviewed = true;
};
const scenarios = async () => {
  // Twelve more real one-product sheets, not among the fifty
  if (!state.picked.some((p) => p.key.startsWith('S'))) {
    // Not one of the fifty, and not a Job Sheet this run made (a copy of a copy)
    const taken = new Set([...state.picked.map((p) => p.sheetId), ...Object.values(state.orders).map((s) => s.sheetId).filter(Boolean)]);
    const rows = await q(`with one as (select sheet_id from job_sheet_rows group by sheet_id having count(*) = 1)
      select s.id as sheet_id, d.number as sheet_number, r.order_id, r.sob_id from job_sheets s join one on one.sheet_id = s.id join documents d on d.id = s.id
      join job_sheet_rows r on r.sheet_id = s.id join orders_received o on o.id = r.order_id join products p on p.id = o.product_id join sales_order_bookings sb on sb.id = r.sob_id
      where d.status = 'complete' and r.ups > 0 and p.status = 1 and sb.process_side = 'front' and sb.pesting_id is null and o.quantity between 1000 and 20000 order by s.created_at desc limit 80`);
    const extra = rows.filter((r) => !taken.has(r.sheet_id)).slice(0, 12);
    state.picked.push(...extra.map((r, i) => ({ key: `S${String(i + 1).padStart(2, '0')}`, sheetId: r.sheet_id, sheetNumber: r.sheet_number, orderId: r.order_id, sobId: r.sob_id })));
    save();
  }
  const S = (k) => state.orders[k];
  const all = state.picked.filter((p) => p.key.startsWith('S')).map((p) => p.key);
  // S01: the order cancelled once its SOB and ArtWork are made (before a Job Sheet): what hangs off it goes with it
  await runFor(['S01'], async () => {
    const p = state.picked.find((x) => x.key === 'S01');
    state.orders.S01 ??= { from: p.sheetNumber };
    const s = S('S01');
    if (!s.orderId) {
      const [old] = await q('select * from orders_received where id = $1', [p.orderId]);
      const o = await step('S01: order', () => asMe(async (ctx) => { const [x] = await svc.orders.create(ctx, { plantId, orderModeId: old.order_mode_id, clientId: old.client_id, productId: old.product_id, paperTypeId: old.paper_type_id, quantity: old.quantity, poNo: 'R50-S01', poDate: day(0), deliveryClientId: old.delivery_client_id ?? undefined, deliveryAddressId: old.delivery_address_id ?? undefined }); const { sob } = await svc.flow.completeOrder(ctx, x.id); return { id: x.id, sob: sob.id, summary: `${x.number}, ${sob.number}` }; }));
      if (o) { s.orderId = o.id; s.sobId = o.sob; save(); }
    }
    if (s.orderId && !s.cancelled) {
      await refused('S01: order cancelled with a two-letter reason', () => asMe((ctx) => svc.flow.cancelOrder(ctx, s.orderId, 'no')));
      const ok = await step('S01: order cancelled (customer withdrew)', () => asMe(async (ctx) => { await svc.flow.cancelOrder(ctx, s.orderId, 'The customer withdrew the order'); const sob = await svc.sobs.get(ctx, s.sobId); return { summary: `order ${(await svc.orders.get(ctx, s.orderId)).status}, ${sob.number} ${sob.status}` }; }));
      if (ok) s.cancelled = true;
    }
  });
  // The rest through to a released work order (S02 and S03 stop at their plan)
  await runFor(all.filter((k) => k !== 'S01'), orders);
  await runFor(all.filter((k) => !['S01'].includes(k)), plansPhase, fixPhase, plansPhase);
  // S02: the quantity raised after its Work Order exists (MR approved): what follows
  await runFor(['S02'], async () => {
    const s = S('S02');
    if (!s?.woId || s.qtyChanged) return;
    const order = await asMe((ctx) => svc.orders.get(ctx, s.orderId));
    await step(`S02: ${order.number} raised from ${order.quantity} to ${order.quantity + 1000} (Update Quantity) with its work order ${s.woNumber} made`, () => asMe(async (ctx, me) => {
      await svc.flow.updateQuantity(ctx, s.sobId, { quantity: order.quantity + 1000, reason: 'The customer added 1000 pieces' }, me);
      const sheet = await svc.sheets.get(ctx, s.sheetId);
      const wo = await svc.wos.get(ctx, s.woId);
      return { summary: `sheet ${sheet.number} ${sheet.status} (rows ${sheet.rows.map((r) => r.productionQty).join(',')}), plan ${(await svc.plans.get(ctx, s.planId)).status}, WO ${wo.status} target ${wo.targetQty}` };
    }));
    s.qtyChanged = true;
  });
  // S03: the ArtWork taken back (reverted) while its Work Order waits for material
  await runFor(['S03'], async () => {
    const s = S('S03');
    if (!s?.woId || s.awReverted) return;
    await refused(`S03: ${s.artworkNumber} reverted while ${s.woNumber} is open`, () => asMe((ctx) => svc.artworks.revert(ctx, s.artworkId, 'The client changed the colour')));
    await refused(`S03: ${s.sheetNumber} reopened while ${s.planNumber} / ${s.woNumber} are open`, () => asMe((ctx) => svc.sheets.reopen(ctx, s.sheetId, 'Layout to change')));
    await refused(`S03: ${s.orderNumber} cancelled while ${s.woNumber} is open`, () => asMe((ctx) => svc.flow.cancelOrder(ctx, s.orderId, 'The customer withdrew the order')));
    await step(`S03: ${s.orderNumber} put on hold, ${s.woNumber} then`, () => asMe(async (ctx) => { await svc.orders.hold(ctx, s.orderId, 'Payment overdue'); return { summary: (await svc.wos.get(ctx, s.woId)).status }; }));
    // Kept as it is (report §3): a hold stops new documents, not what is already in production, so this goes through
    await step(`S03: ${s.woNumber} made ready while its order is on hold (production goes on)`, () => asMe(async (ctx, me) => {
      const mr = await svc.mrs.get(ctx, s.mrId);
      if (mr.status !== 'approved') await svc.mrs.review(ctx, me, s.mrId, mr.lines.map((l) => ({ lineId: l.id, decision: 'approve' })));
      return { summary: (await svc.wos.markReady(ctx, s.woId))?.status ?? 'ready' };
    }));
    await step(`S03: ${s.orderNumber} resumed`, () => asMe((ctx) => svc.orders.resume(ctx, s.orderId, 'Paid')).then(() => ({ summary: 'resumed' })));
    s.awReverted = true;
  });
  // S04-S12 bought, tooled, scheduled, released (S05 its paper received in two GRNs, the second part rejected at QC)
  const onward = all.filter((k) => !['S01', 'S02', 'S03'].includes(k));
  // S05: its paper in two GRNs, 10 % of the second rejected at QC: the MR line part held; the shortfall bought again
  await runFor(['S05'], async () => {
    const s = S('S05');
    if (!s?.mrId || s.bought) return;
    await stockPhaseReviewOnly(s, 'S05');
    const store = await loc('store');
    const [line] = await q(`select ml.id, ml.quantity::float8 as q, i.name, i.attributes from mr_lines ml join items i on i.id = ml.item_id where ml.mr_id = $1 and i.item_type = 'paper'`, [s.mrId]);
    const sup = (await q(`select id, name from suppliers where status = 1 and name ilike '%paper%' order by name limit 2`));
    const po = await step(`S05: ${line.name} ${line.q} on one PO`, () => asMe(async (ctx, me) => {
      await svc.mrs.sendForRfq(ctx, me, s.mrId, [line.id]).catch(() => null);
      const rfq = await svc.rfqs.create(ctx, { plantId, lines: [{ mrLineId: line.id }], suppliers: [sup[0].id], paymentTerms: 'net_30', quoteDeadline: day(3) }, me);
      await svc.rfqs.send(ctx, rfq.id, me);
      const full = await svc.rfqs.get(ctx, rfq.id);
      await svc.rfqs.recordQuote(ctx, rfq.id, { supplierId: sup[0].id, validUntil: day(15), lines: full.lines.map((rl) => ({ rfqLineId: rl.id, rate: 6.5, gstPercent: 12 })) }, me);
      const review = await svc.reviews.sendRfqForReview(ctx, rfq.id, me);
      for (const rl of full.lines) await svc.reviews.award(ctx, me, review.id, rl.id, [{ supplierId: sup[0].id }]);
      const { poIds } = await svc.reviews.sendForPo(ctx, me, review.id);
      await svc.pos.update(ctx, poIds[0], { deliveryDate: day(2), modeOfTransport: 'road' });
      const sent = await svc.pos.send(ctx, poIds[0], 'manual', me);
      return { id: poIds[0], lineId: sent.lines[0].id, qty: sent.lines[0].quantity, summary: sent.number };
    }));
    if (!po) return;
    // Its own PO kept (the challan numbers repeat from run to run)
    s.shortPoId = po.id; s.shortPoLineId = po.lineId; save();
    const first = Math.floor(po.qty * 0.6);
    const g1 = await step(`S05: first GRN ${first} of ${po.qty}, all accepted`, () => asMe(async (ctx, me) => {
      const grn = await svc.grns.create(ctx, { poId: po.id, storageLocationId: store, receiptDate: day(0), challanNo: 'CH-S05-1', challanDate: day(0), lines: [{ poLineId: po.lineId, quantity: first }] }, me);
      await svc.grns.sendToQc(ctx, grn.id, me);
      await svc.grns.recordQc(ctx, me, grn.id, { lines: [{ lineId: grn.lines[0].id, accepted: first }] });
      const wo = await svc.wos.get(ctx, s.woId);
      return { summary: `${grn.number}; MR line now ${wo.mr.lines.find((l) => l.id === line.id).status}; WO ready: ${wo.readyWhy.join('; ') || 'yes'}` };
    }));
    if (!g1) return;
    const rest = po.qty - first;
    const rej = Math.ceil(rest * 0.1);
    const g2 = await step(`S05: second GRN ${rest}, ${rej} rejected at QC (GSM not matching)`, () => asMe(async (ctx, me) => {
      const grn = await svc.grns.create(ctx, { poId: po.id, storageLocationId: store, receiptDate: day(0), challanNo: 'CH-S05-2', challanDate: day(0), lines: [{ poLineId: po.lineId, quantity: rest }] }, me);
      await svc.grns.sendToQc(ctx, grn.id, me);
      await svc.grns.recordQc(ctx, me, grn.id, { lines: [{ lineId: grn.lines[0].id, accepted: rest - rej, rejected: rej, reason: 'gsm_not_matching' }] });
      const wo = await svc.wos.get(ctx, s.woId);
      const p2 = await svc.pos.get(ctx, po.id);
      return { summary: `${grn.number}; PO ${p2.status} (line ${p2.lines[0].status}); MR line ${wo.mr.lines.find((l) => l.id === line.id).status}` };
    }));
    if (!g2) return;
    // Ready to schedule needs the approved MR only (owner 2026-12-24); each operation's material is checked at its release
    s.boughtShort = true; save();
  });
  await runFor(onward.filter((k) => k !== 'S05'), stockPhase);
  await runFor(onward, toolsPhase, schedulePhase, replanPhase);
  return onward;
};

// ── attacks: on the floor and at the end, each on its own scenario order (S04-S12), every refusal or slip logged ──
const issueAndStart = async (key, s, seq, ops, shiftId) => {
  await putOnFloor(key, s, seq, shiftId);
  const wo = await asMe((ctx) => svc.wos.get(ctx, s.woId));
  const op = wo.operations.find((o) => o.seq === seq);
  if (!(op.issueRequests ?? []).some((r) => ['issued', 'partially_returned'].includes(r.status)) && (wo.mr?.lines ?? []).some((l) => !l.atFloor && (l.stepSeq === seq || (!l.stepSeq && seq === wo.operations[0].seq)))) {
    await asMe(async (ctx, me) => {
      let slip = (op.issueRequests ?? []).find((r) => r.status === 'draft');
      if (!slip) slip = (await svc.wos.requestIssue(ctx, s.woId, seq)).operations.find((o) => o.seq === seq).issueRequests.find((r) => r.status === 'draft');
      await svc.issues.issue(ctx, slip.id, me);
    });
  }
  const c = await consoleOf(s, seq);
  if (!c.run) await asMe((ctx) => svc.floor.start(ctx, s.woId, seq, startInput(c, ops[op.operation], shiftId, ops.qc)));
  return consoleOf(s, seq);
};
const attacks = async () => {
  const S = (k) => state.orders[k];
  const ops = await operators();
  const [day1] = await q(`select id from shifts where plant_id = $1 and name = 'Day'`, [plantId]);
  const [second] = await q(`select id from shifts where plant_id = $1 and name = 'Second'`, [plantId]);
  const rec = (s, seq, input) => asMe((ctx) => svc.floor.record(ctx, s.woId, seq, input));
  // S04: made urgent after its MR went to procurement
  if (S('S04')?.released && !S('S04').attacked) {
    const s = S('S04');
    await refused(`S04: ${s.woNumber} made urgent once released`, () => asMe((ctx) => svc.wos.update(ctx, s.woId, { priority: 'urgent' })));
    s.attacked = true; save();
    // The press runs one job at a time: this one goes through the floor before the next is started
    await runFor([Object.keys(state.orders).find((k) => state.orders[k] === s)], floorPhase);
  }
  // S08: wrong numbers, a double click, a wrong entry cancelled and recorded again
  if (S('S08')?.released && !S('S08').attacked) {
    const s = S('S08');
    const c = await issueAndStart('S08', s, 1, ops, day1.id);
    const seq = c.op.seq;
    await refused('S08: record -5 good', () => rec(s, seq, { scanId: 'S08-a', good: -5 }), /whole number/);
    await refused('S08: record 2.5 good', () => rec(s, seq, { scanId: 'S08-b', good: 2.5 }), /whole number/);
    await refused('S08: record 999,999,999 good', () => rec(s, seq, { scanId: 'S08-c', good: 999999999 }));
    await refused('S08: record 0 good 0 waste', () => rec(s, seq, { scanId: 'S08-d', good: 0, waste: 0 }));
    // Owner 2026-12-25: the waste is worked out (its reason Process waste unless one is chosen): more good than the sheets
    // run make is what is refused now
    await refused('S08: record more good than the sheets run make', () => rec(s, seq, { scanId: 'S08-e', good: Math.floor(10 * c.op.outQty / c.op.inQty) + 1, run: 10 }), /is more than/);
    // A double click: the same scan sent twice at once
    const both = await Promise.allSettled([rec(s, seq, { scanId: 'S08-dbl', good: 100, waste: 2, wasteReason: 'MAKE_READY' }), rec(s, seq, { scanId: 'S08-dbl', good: 100, waste: 2, wasteReason: 'MAKE_READY' })]);
    const entries = (await q(`select count(*)::int as n, coalesce(sum(good_qty), 0)::int as good from work_order_outputs where wo_id = $1 and seq = $2 and cancelled_at is null`, [s.woId, seq]))[0];
    note(entries.n === 1 && entries.good === 100 ? 'ok' : 'gap', 'S08: the same scan sent twice at once posts once', { results: both.map((b) => b.status === 'fulfilled' ? `ok${b.value.repeated ? ` (repeated entry ${b.value.repeated})` : ''}` : `refused: ${String(b.reason?.message).slice(0, 120)}`), entries });
    await refused('S08: the same scan again with another count', () => rec(s, seq, { scanId: 'S08-dbl', good: 90 }), /another count needs a new scan/);
    // A wrong entry: 500 typed for 50, cancelled with why, recorded again
    const wrong = await step('S08: 500 recorded (should have been 50)', () => rec(s, seq, { scanId: 'S08-wrong', good: 500 }).then((x) => ({ summary: `entries ${x.entries.length}` })));
    if (wrong) {
      const no = (await consoleOf(s, seq)).entries.at(-1).entryNo;
      await refused('S08: the wrong entry cancelled with no reason', () => asMe((ctx) => svc.floor.cancelEntry(ctx, s.woId, seq, no, '')));
      await step(`S08: entry ${no} cancelled, 50 recorded`, () => asMe(async (ctx) => { await svc.floor.cancelEntry(ctx, s.woId, seq, no, 'Typed 500 for 50'); await svc.floor.record(ctx, s.woId, seq, { scanId: 'S08-right', good: 50 }); const c2 = await svc.floor.console(ctx, s.woId, seq); return { summary: `good ${c2.run.good}, waste ${c2.run.waste}, ready ${c2.inputLeft}` }; }));
      await refused('S08: a cancelled scan used again', () => rec(s, seq, { scanId: 'S08-wrong', good: 50 }));
    }
    s.attacked = true; save();
    // The press runs one job at a time: this one goes through the floor before the next is started
    await runFor([Object.keys(state.orders).find((k) => state.orders[k] === s)], floorPhase);
  }
  // S09: extra material after spoilage, a shift handover with a short count (lost), the unused returned
  if (S('S09')?.released && !S('S09').attacked) {
    const s = S('S09');
    const c = await issueAndStart('S09', s, 1, ops, day1.id);
    const seq = c.op.seq;
    const board = c.materials.find((m) => !m.atFloor) ?? c.materials[0];
    const third = Math.floor(c.inputLeft / 3);
    await step(`S09: ${third - 40} good, 40 waste (a bad make-ready)`, () => rec(s, seq, { scanId: 'S09-1', good: Math.floor((third - 40) * c.op.outQty / c.op.inQty), waste: Math.floor(40 * c.op.outQty / c.op.inQty), wasteReason: 'MAKE_READY' }).then(() => ({ summary: 'recorded' })));
    await refused('S09: extra material asked with no reason', () => asMe((ctx) => svc.floorMat.ask(ctx, s.woId, seq, { mrLineId: board.mrLineId, quantity: 40, reason: '', entryNo: 1 })));
    await refused('S09: extra material of -40', () => asMe((ctx) => svc.floorMat.ask(ctx, s.woId, seq, { mrLineId: board.mrLineId, quantity: -40, reason: 'Spoiled at make-ready', entryNo: 1 })));
    const asked = await step(`S09: 40 ${board.uom} more ${board.itemName} asked (spoiled at make-ready)`, () => asMe((ctx) => svc.floorMat.ask(ctx, s.woId, seq, { mrLineId: board.mrLineId, quantity: 40, reason: 'Spoiled at make-ready', entryNo: 1 })).then((x) => ({ id: x.material?.extras?.at(-1)?.id, summary: x.material?.extras?.map((e) => `${e.quantity} ${e.status}`).join(', ') })));
    if (asked?.id) {
      await refused('S09: approved 60 when 40 were asked', () => asMe((ctx) => svc.floorMat.approve(ctx, s.woId, asked.id, { quantity: 60 })));
      await step('S09: the extra approved, its slip issued', () => asMe(async (ctx, me) => {
        await svc.floorMat.approve(ctx, s.woId, asked.id, { quantity: 40, note: 'OK' });
        const wo = await svc.wos.get(ctx, s.woId);
        const slip = wo.operations.find((o) => o.seq === seq).issueRequests.find((r) => r.status === 'draft');
        // The copy's store may have none left after the earlier runs: 40 put in by an opening first (decided, logged)
        if (slip) await svc.issues.issue(ctx, slip.id, me).catch(async (e) => {
          if (!/Not enough stock/.test(e.message)) throw e;
          const [it] = await q('select item_id from mr_lines where id = $1', [board.mrLineId]);
          await svc.ledger.post(ctx, { postingDate: day(0), reason: 'Opening: the extra sheets for S09 (the copy\'s store has none left)', lines: [{ movementType: 'opening', itemId: it.item_id, storageLocationId: await loc('store'), quantity: 40, rate: 10 }] });
          note('info', `S09: 40 ${board.itemName} put in the store by an opening (none left on the copy)`);
          await svc.issues.issue(ctx, slip.id, me);
        });
        const line = wo.mr.lines.find((l) => l.id === board.mrLineId);
        return { summary: `MR line ${line.quantity} (planned ${line.planned}, extra ${line.extra}), slip ${slip?.number ?? 'none'}` };
      }));
    }
    const now = await consoleOf(s, seq);
    const sys = now.material.unused.find((u) => u.mrLineId === board.mrLineId)?.unused ?? 0;
    await step(`S09: handover to the second shift, ${board.itemName} counted 5 short of ${sys}`, () => asMe((ctx) => svc.floorMat.handover(ctx, s.woId, seq, { toOperatorId: ops[c.op.operation], toShiftId: second.id, meterReading: '12345', note: 'Shift change', counts: now.material.unused.map((u) => ({ mrLineId: u.mrLineId, counted: u.mrLineId === board.mrLineId ? u.unused - 5 : u.unused })) })).then((x) => ({ summary: `open handover ${x.material.openHandoverId ? 'yes' : 'no'}` })));
    const h = (await consoleOf(s, seq)).material;
    if (h.openHandoverId) {
      await refused('S09: a second handover while the first difference is open', () => asMe((ctx) => svc.floorMat.handover(ctx, s.woId, seq, { toOperatorId: ops[c.op.operation], toShiftId: day1.id, counts: [] })));
      await step('S09: the difference resolved as lost', () => asMe((ctx) => svc.floorMat.resolve(ctx, s.woId, h.openHandoverId, { resolution: 'lost', note: 'Five sheets torn, not found' })).then(() => ({ summary: 'lost posted' })));
    }
    const after = await consoleOf(s, seq);
    const half = Math.floor(after.inputLeft / 2);
    await step(`S09: ${half} more recorded`, () => rec(s, seq, { scanId: 'S09-2', good: Math.floor(half * after.op.outQty / after.op.inQty) }).then(() => ({ summary: 'recorded' })));
    const left = (await consoleOf(s, seq)).material.unused.find((u) => u.mrLineId === board.mrLineId);
    if (left?.unused > 0) {
      await refused(`S09: ${left.unused + 1} returned when ${left.unused} are unused`, () => asMe((ctx) => svc.floorMat.returnUnused(ctx, s.woId, seq, { returnDate: day(0), lines: [{ mrLineId: board.mrLineId, quantity: left.unused + 1, returnTo: 'stock', reason: 'Not needed' }] })));
      const back = Math.floor(left.unused / 2);
      await step(`S09: ${back} ${board.itemName} returned unused`, () => asMe((ctx) => svc.floorMat.returnUnused(ctx, s.woId, seq, { returnDate: day(0), lines: [{ mrLineId: board.mrLineId, quantity: back, returnTo: 'stock', reason: 'The run needs less' }] })).then(() => ({ summary: 'returned' })));
    }
    s.attacked = true; save();
    // The press runs one job at a time: this one goes through the floor before the next is started
    await runFor([Object.keys(state.orders).find((k) => state.orders[k] === s)], floorPhase);
  }
  // S10: the press breaks down mid-run: downtime, repair, a failed test, repaired, tested, released, resumed
  if (S('S10')?.released && !S('S10').attacked) {
    const s = S('S10');
    const c = await issueAndStart('S10', s, 1, ops, day1.id);
    const seq = c.op.seq;
    await step('S10: 30 % recorded', () => rec(s, seq, { scanId: 'S10-1', good: Math.floor(c.inputLeft * 0.3 * c.op.outQty / c.op.inQty) }).then(() => ({ summary: 'recorded' })));
    const machineId = c.run.machineId;
    const dt = await step('S10: the press down (breakdown) while running', () => asMe((ctx) => svc.downtime.create(ctx, { machineId, woId: s.woId, seq, reason: 'BREAKDOWN', fault: 'Ink duct roller jammed' })).then((x) => ({ id: x.id, summary: `${x.label}: ${x.statusWord}; op ${(x.op?.state) ?? '-'}` })));
    if (dt) {
      await refused('S10: output recorded while the press is down', () => rec(s, seq, { scanId: 'S10-x', good: 10 }));
      await refused('S10: a second downtime on the same press', () => asMe((ctx) => svc.downtime.create(ctx, { machineId, reason: 'POWER' })));
      for (const [action, note2] of [['repair', 'Fitter called'], ['test', '20 test sheets'], ['fail', 'Ghosting on the test sheets'], ['test', '50 test sheets fine'], ['release', 'Back in service']]) {
        await step(`S10: downtime ${action}`, () => asMe((ctx) => svc.downtime.step(ctx, dt.id, action, { note: note2 })).then((x) => ({ summary: x.statusWord })));
      }
      await step('S10: resumed', () => asMe((ctx) => svc.floor.resume(ctx, s.woId, seq)).then((x) => ({ summary: x.run?.status })));
    }
    s.attacked = true; save();
    // The press runs one job at a time: this one goes through the floor before the next is started
    await runFor([Object.keys(state.orders).find((k) => state.orders[k] === s)], floorPhase);
  }
  // S11: masters turned off while in use (the machine of a placed card, the operator of a running run, the paper of an open MR)
  if (S('S11')?.released && !S('S11').attacked) {
    const s = S('S11');
    const c = await issueAndStart('S11', s, 1, ops, day1.id);
    const seq = c.op.seq;
    const machineId = c.run.machineId;
    await refused('S11: the running press turned off (Master › Machines)', () => asMe((ctx) => svc.machines.setStatus(ctx, machineId, 0, 'Sold')), /is in use/);
    await refused('S11: the running operator turned off', () => asMe((ctx, me) => svc.people.setStatus(ctx, me, c.run.operatorId, 0, 'Left the company')), /is running/);
    // A machine with only cards placed (none running): one placed for a card not started yet, of any work order (S11's
    // later steps are placed only as their turn comes, owner 2026-12-25)
    const [later] = await q(`select s.machine_id, m.name from schedule_slots s join machines m on m.id = s.machine_id where s.status = 'assigned' and s.mode = 'machine'
      and s.machine_id <> $1 and not exists (select 1 from work_order_runs r where r.wo_id = s.wo_id and r.seq = s.seq)
      and not exists (select 1 from work_order_runs r where r.machine_id = s.machine_id and r.status in ('running', 'paused')) order by s.created_at desc limit 1`, [machineId]);
    if (later) await refused(`S11: ${later.name} with a card placed turned off`, () => asMe((ctx) => svc.machines.setStatus(ctx, later.machine_id, 0, 'Sold')), /has work placed on it/);
    s.attacked = true; save();
    // The press runs one job at a time: this one goes through the floor before the next is started
    await runFor([Object.keys(state.orders).find((k) => state.orders[k] === s)], floorPhase);
  }
};

// ── end attacks: finished goods on S12 (bad numbers, two at once, a cancelled receipt, Final QC that doesn't add up, all rejected) ──
const endAttacks = async () => {
  const s = state.orders.S12;
  if (!s?.ran || s.endAttacked) return;
  const v = await asMe((ctx) => svc.completion.view(ctx, s.woId));
  await refused('S12: receive 0 pieces', () => asMe((ctx) => svc.completion.receive(ctx, s.woId, { quantity: 0 })));
  await refused('S12: receive -10 pieces', () => asMe((ctx) => svc.completion.receive(ctx, s.woId, { quantity: -10 })));
  await refused(`S12: receive ${v.available + 1} when ${v.available} are ready`, () => asMe((ctx) => svc.completion.receive(ctx, s.woId, { quantity: v.available + 1 })));
  await refused('S12: complete before receiving', () => asMe((ctx) => svc.completion.complete(ctx, s.woId, { note: 'trying early' })));
  const half = Math.floor(v.available / 2);
  const both = await Promise.allSettled([asMe((ctx) => svc.completion.receive(ctx, s.woId, { quantity: half })), asMe((ctx) => svc.completion.receive(ctx, s.woId, { quantity: v.available - half + 1 }))]);
  const after = await asMe((ctx) => svc.completion.view(ctx, s.woId));
  note(after.received <= v.available ? 'ok' : 'gap', `S12: two receipts at once (${half} and ${v.available - half + 1} of ${v.available})`, { results: both.map((b) => (b.status === 'fulfilled' ? 'ok' : String(b.reason?.message).slice(0, 120))), received: after.received });
  const first = after.receipts.find((r) => r.status === 'posted');
  if (first) {
    await step(`S12: ${first.number} cancelled (wrong count)`, () => asMe((ctx) => svc.completion.cancelReceipt(ctx, s.woId, first.id, 'Counted the wrong pallet')).then((x) => ({ summary: `received now ${x.received}, available ${x.available}` })));
    await refused(`S12: ${first.number} cancelled again`, () => asMe((ctx) => svc.completion.cancelReceipt(ctx, s.woId, first.id, 'Counted the wrong pallet')));
  }
  const again = await step('S12: what is ready received again', () => asMe((ctx) => svc.completion.receive(ctx, s.woId, {})).then((x) => ({ id: x.receipts.at(-1).id, lines: x.receipts.at(-1).lines, summary: `${x.receipts.at(-1).number} ${x.receipts.at(-1).quantity}` })));
  if (again) {
    const l = again.lines[0];
    await refused('S12: Final QC that does not add up', () => asMe((ctx) => svc.completion.finalQc(ctx, s.woId, again.id, { lines: [{ lineNo: l.lineNo, accepted: l.quantity - 10, rejected: 5, reason: 'smudge' }] })));
    await refused('S12: rejects with no reason', () => asMe((ctx) => svc.completion.finalQc(ctx, s.woId, again.id, { lines: [{ lineNo: l.lineNo, accepted: l.quantity - 10, rejected: 10 }] })));
    await refused('S12: close before complete', () => asMe((ctx) => svc.completion.close(ctx, s.woId)));
    await step('S12: Final QC rejects all (wrong shade)', () => asMe((ctx) => svc.completion.finalQc(ctx, s.woId, again.id, { lines: again.lines.map((x) => ({ lineNo: x.lineNo, accepted: 0, rejected: x.quantity, reason: 'Wrong shade against the approved proof' })) })).then((x) => ({ summary: `accepted ${x.accepted}, rejected ${x.rejected}` })));
    await refused('S12: cancel a receipt after its Final QC', () => asMe((ctx) => svc.completion.cancelReceipt(ctx, s.woId, again.id, 'Too late to cancel')));
    const free = (await asMe((ctx) => svc.dispatch.figures(ctx, [s.orderId]))).fg(s.orderId);
    note(free === 0 ? 'ok' : 'gap', 'S12: nothing free to dispatch when all were rejected', String(free));
  }
  s.endAttacked = true; save();
};

// ── dispatch, label, COA, delivery and customer return attacked on one closed work order's pieces; all undone at the end ──
const dispatchAttacks = async () => {
  const key = Object.keys(state.orders).find((k) => (!only || only.includes(k)) && state.orders[k].closed && !state.orders[k].dispatched && !state.orders[k].makeUpOf);
  if (!key) { note('info', 'dispatch attacks: no closed work order with its pieces still here'); return; }
  const s = state.orders[key];
  const order = await asMe((ctx) => svc.orders.get(ctx, s.orderId));
  const freeNow = async () => (await asMe((ctx) => svc.dispatch.figures(ctx, [s.orderId]))).fg(s.orderId);
  const below0 = async () => Number((await q('select count(*) as n from stock_balances where quantity < 0'))[0].n);
  const free = await freeNow();
  const send = (n, qty, more = {}) => asMe((ctx) => svc.dispatch.create(ctx, { clientId: order.clientId, challanNo: `${PFX}X/${key}/${n}`, challanDate: day(0), lines: [{ orderId: s.orderId, dispatchQty: qty }], dispatchNow: true, ...more }));
  const is = (name, got, must) => note(JSON.stringify(got) === JSON.stringify(must) ? 'ok' : 'gap', name, `${JSON.stringify(got)}${JSON.stringify(got) === JSON.stringify(must) ? '' : `, must be ${JSON.stringify(must)}`}`);
  const raced = (all) => all.filter((x) => x.status === 'fulfilled').length;
  const D = `${key} dispatch`;
  for (const [n, bad] of [0, -5, 2.5, 'ten', 999999999].entries()) await refused(`${D} of ${bad} pieces`, () => send(`bad${n}`, bad));
  await refused(`${D} dated 1,000 days ahead`, () => send('late', 10, { challanDate: day(1000) }));
  // All the free pieces twice at once: one goes
  const two = await Promise.allSettled([send('r1', free), send('r2', free)]);
  is(`${D}: all ${free} pieces on two challans at the same moment: one goes`, raced(two), 1);
  const first = two.find((x) => x.status === 'fulfilled').value;
  is(`${D}: nothing left free`, await freeNow(), 0);
  await refused(`${D}: one more piece when all went`, () => send('over', 1));
  await asMe((ctx) => svc.dispatch.cancel(ctx, first.id, 'The attack test undone'));
  is(`${D}: cancelled, its pieces are free again`, await freeNow(), free);
  await refused(`${D}: cancelled twice`, () => asMe((ctx) => svc.dispatch.cancel(ctx, first.id, 'The attack test undone')));
  const part = Math.floor(free / 2);
  const d = await send('p1', part);
  await refused(`${D}: the same challan number again`, () => send('p1', 1));
  is(`${D}: part gone, the rest free`, await freeNow(), free - part);
  // Labels: never more pieces than went on the challan, also when two are made at once
  const line = d.lines[0].id;
  const label = (quantity, dispatchLineId = line) => asMe((ctx) => svc.labels.create(ctx, { dispatchLineId, billingAddress: 'Test sender', shippingAddress: 'Test receiver', quantity, nos: quantity, bundle: 1, totalBoxes: 1 }));
  await refused(`${key} label of ${part + 1} pieces on a challan of ${part}`, () => label(part + 1));
  for (const bad of [0, -1, 1.5]) await refused(`${key} label of ${bad} pieces`, () => label(bad));
  const labels = await Promise.allSettled([label(part), label(part)]);
  is(`${key} label of all ${part} pieces made twice at the same moment: one is kept`, raced(labels), 1);
  for (const l of labels.filter((x) => x.status === 'rejected')) note('info', 'the other label', l.reason.message);
  await refused(`${key} label on a cancelled challan`, () => label(1, first.lines[0].id));
  // Certificate: one a challan, also when saved twice at once
  const coa = (dispatchId) => asMe((ctx) => svc.coas.save(ctx, { sobId: s.sobId, dispatchId, coaDate: day(0), challanNo: d.challanNo, quantity: `${part} PCS`, coaData: {} }, () => {}));
  await refused(`${key} certificate for a cancelled challan`, () => coa(first.id));
  const certs = await Promise.allSettled([coa(d.id), coa(d.id)]);
  for (const c of certs.filter((x) => x.status === 'rejected')) note('gap', 'a certificate saved', c.reason.message);
  is(`${key} certificate saved twice at the same moment: one certificate`, new Set(certs.filter((x) => x.value).map((x) => x.value.id)).size, 1);
  // Delivered: once; never more damaged or short than went
  const deliver = (o) => asMe((ctx) => svc.delivery.confirm(ctx, d.id, { receivedBy: 'Store keeper', ...o }));
  await refused(`${key} delivered with nobody named`, () => deliver({ receivedBy: '' }));
  await refused(`${key} delivered tomorrow`, () => deliver({ deliveredAt: day(1) }));
  await refused(`${key} ${part + 1} damaged of ${part}`, () => deliver({ note: 'wet', lines: [{ lineId: line, damaged: part + 1 }] }));
  await refused(`${key} damaged with no note`, () => deliver({ lines: [{ lineId: line, damaged: 1 }] }));
  is(`${key} Delivered pressed twice at the same moment: once`, raced(await Promise.allSettled([deliver({}), deliver({})])), 1);
  await refused(`${key} a delivered challan cancelled`, () => asMe((ctx) => svc.dispatch.cancel(ctx, d.id, 'The attack test undone')));
  // Customer return: never more back than went, also at once
  const back = (quantity) => asMe((ctx) => svc.returns.create(ctx, d.id, { reasonCode: 'QUALITY', note: 'Smudged', lines: [{ lineId: line, quantity }] }));
  for (const bad of [0, -3, 1.5, part + 1]) await refused(`${key} customer return of ${bad} of ${part}`, () => back(bad));
  const backs = await Promise.allSettled([back(part), back(part)]);
  is(`${key} all ${part} pieces returned twice at the same moment: once`, raced(backs), 1);
  is(`${key} returned pieces are in quarantine, not free to send`, await freeNow(), free - part);
  const ret = backs.find((x) => x.status === 'fulfilled').value;
  await asMe((ctx) => svc.returns.cancel(ctx, ret.id, 'The attack test undone'));
  await asMe((ctx) => svc.delivery.undo(ctx, d.id, 'The attack test undone'));
  // The challan cancelled with its certificate and label standing: what is left of them
  const gone = await Promise.allSettled([asMe((ctx) => svc.dispatch.cancel(ctx, d.id, 'The attack test undone'))]);
  const left = await asMe(async (ctx) => ({ coa: (await svc.coas.get(ctx, certs.find((x) => x.value).value.id)).status, label: (await svc.labels.get(ctx, labels.find((x) => x.value).value.id)).status }));
  note(gone[0].status !== 'fulfilled' || left.coa !== 'cancelled' || left.label === 1 ? 'gap' : 'ok', `${key}: the challan cancelled with its certificate and label standing`, { challan: gone[0].reason?.message ?? 'cancelled', ...left });
  is(`${key}: everything undone, the pieces are free as before`, await freeNow(), free);
  is('stock below 0 anywhere', await below0(), 0);
};

const urgentPhase = async () => {
  const s = state.orders.R07;
  if (!s || s.urgent) return;
  await step(`R07: ${s.woNumber} made urgent`, () => asMe((ctx) => svc.wos.update(ctx, s.woId, { priority: 'urgent' })).then((w) => ({ summary: w.priority })));
  s.urgent = true; save();
};
const urgentCheck = async () => {
  const mine = Object.values(state.orders).filter((s) => s.woNumber).map((s) => s.woNumber);
  const list = (await boss('GET', '/shop-floor/work-orders?limit=100')).data ?? [];
  const at = list.map((x) => x.number ?? x.woNumber).filter((n) => mine.includes(n));
  must('the urgent order is first of these on the Shop Floor', at[0] === state.orders.R07.woNumber, at.join(', '));
};

// R06: resumed, the quantity raised while it runs; the extra on a second Job Sheet and Work Order of the same order
const raisePhase = async () => {
  const s = state.orders.R06;
  if (!s || state.orders.R06B) return;
  if ((await asMe((ctx) => svc.orders.get(ctx, s.orderId))).onHold !== false && !s.resumed && !(await step(`R06: ${s.orderNumber} resumed (paid)`, () => asMe((ctx) => svc.orders.resume(ctx, s.orderId, 'Paid')).then(() => ({ summary: 'resumed' }))))) return;
  const was = await asMe((ctx) => svc.orders.get(ctx, s.orderId));
  if (!(await step(`R06: the customer raises it ${was.quantity} → ${was.quantity + 1000} while ${s.woNumber} runs`, () => asMe((ctx) => svc.flow.updateQuantity(ctx, s.sobId, { quantity: was.quantity + 1000, reason: 'The customer needs 1,000 more' })).then(() => ({ summary: 'raised' }))))) return;
  must(`R06: ${s.woNumber} keeps its own quantity`, (await asMe((ctx) => svc.wos.get(ctx, s.woId))).targetQty === was.quantity, `${was.quantity}`);
  const made = await step('R06: a second Job Sheet for the 1,000', () => asMe(async (ctx) => {
    const d = await svc.sheets.draftFromOrders(ctx, [s.orderId], s.orderNumber);
    if (d.rows[0]?.productionQty !== 1000) throw new Error(`offers ${d.rows[0]?.productionQty}, must be 1000`);
    const x = await svc.sheets.get(ctx, s.sheetId);
    const js = await svc.sheets.create(ctx, { plantId, paperItemId: x.paperItemId, paperCut: x.paperCut, wastage: 0, jobSize: x.jobSize, frontImageUrl: x.frontImageUrl, backImageUrl: x.backImageUrl ?? undefined,
      frontInkReadingId: x.frontInkReadingId ?? undefined, backInkReadingId: x.backInkReadingId ?? undefined, rows: [{ artworkId: s.artworkId, ups: x.rows[0].ups, productionQty: 1000 }] });
    const done = await svc.sheets.complete(ctx, js.id);
    return { id: js.id, number: done.number, summary: `${done.number}: ${done.sheetQuantity} sheets` };
  }));
  if (made) state.orders.R06B = { from: 'R06', orderId: s.orderId, orderNumber: s.orderNumber, sobId: s.sobId, sobNumber: s.sobNumber, artworkId: s.artworkId, artworkNumber: s.artworkNumber, sheetId: made.id, sheetNumber: made.number, makeUpOf: 'R06' };
  save();
};
const sendNow = async (n, parts, more = {}) => {
  const order = await asMe((ctx) => svc.orders.get(ctx, parts[0][0].orderId));
  return asMe((ctx) => svc.dispatch.create(ctx, { clientId: order.clientId, challanNo: `${PFX}/${n}`, challanDate: day(0), vehicleNo: 'GJ01AB1234', transporter: 'Own vehicle', lines: parts.map(([s, dispatchQty]) => ({ orderId: s.orderId, dispatchQty })), dispatchNow: true, ...more }));
};
const freeOf = async (s) => (await asMe((ctx) => svc.dispatch.figures(ctx, [s.orderId]))).fg(s.orderId);
// The customer's side of it: two orders on one challan with a label and a certificate each; short on delivery; a return
const customerPhase = async () => {
  const { R01: a, R02: b, R03: c, R05: e } = state.orders;
  if (a?.closed && b?.closed && !a.dispatched) {
    const qty = [await freeOf(a), await freeOf(b)];
    const d = await step(`R01 + R02: both orders of the customer on one challan (${qty.join(' + ')})`, () => sendNow('ONE', [[a, qty[0]], [b, qty[1]]]).then((x) => ({ ...x, summary: `${x.number}: ${x.lines.length} lines` })));
    if (d) {
      a.dispatched = b.dispatched = true; save();
      for (const [i, s] of [a, b].entries()) {
        const line = d.lines.find((l) => l.orderId === s.orderId);
        await step(`${['R01', 'R02'][i]}: its shipping label from the challan`, () => asMe(async (ctx) => { const f = await svc.labels.prefill(ctx, line.id); if (f.quantity !== qty[i]) throw new Error(`filled ${f.quantity}`); const l = await svc.labels.create(ctx, { dispatchLineId: line.id, billingAddress: f.billingAddress || 'Parth Offset', shippingAddress: f.shippingAddress || 'As per the order', quantity: f.quantity, nos: 100, bundle: 5, partialShipperHandling: 'separate' }); return { summary: `${l.totalBoxes} boxes` }; }));
        await step(`${['R01', 'R02'][i]}: its own certificate for the same challan`, () => asMe(async (ctx) => { const w = await svc.coas.details(ctx, { dispatchId: d.id, sobId: s.sobId }); const x = await svc.coas.save(ctx, { sobId: s.sobId, dispatchId: d.id, coaDate: day(0), challanNo: d.challanNo, quantity: String(w.quantity ?? qty[i]), coaData: {} }, () => {}); return { summary: `${x.number}: ${w.quantity}, ${w.packing}` }; }));
      }
    }
  }
  if (e?.closed && !e.dispatched) {
    const free = await freeOf(e);
    const d = await step(`R05: ${free} dispatched`, () => sendNow('R05', [[e, free]]).then((x) => ({ ...x, summary: x.number })));
    if (d) {
      e.dispatched = true; save();
      await step('R05: delivered 40 short, 10 damaged', () => asMe((ctx) => svc.delivery.confirm(ctx, d.id, { receivedBy: 'Store keeper', note: 'One bundle missing, one wet', lines: [{ lineId: d.lines[0].id, short: 40, damaged: 10 }] })).then(() => ({ summary: 'said on the delivery' })));
      const st = await asMe((ctx) => svc.dispatch.orderStatus(ctx, e.orderId));
      must('R05: the 40 short are owed again', st.pending === st.quantity - (free - 40) || st.dispatched === free - 40, JSON.stringify({ ordered: st.quantity ?? st.ordered, dispatched: st.dispatched, pending: st.pending, status: st.status }));
    }
  }
  if (c?.closed && !c.dispatched) {
    const free = await freeOf(c);
    const d = await step(`R03: ${free} dispatched`, () => sendNow('R03', [[c, free]]).then((x) => ({ ...x, summary: x.number })));
    if (d) {
      c.dispatched = true; save();
      const before = await asMe((ctx) => svc.dispatch.orderStatus(ctx, c.orderId));
      await step('R03: the customer sends 100 back (quality complaint)', () => asMe((ctx) => svc.returns.create(ctx, d.id, { reasonCode: 'QUALITY', note: 'Coating scratched', lines: [{ lineId: d.lines[0].id, quantity: 100 }] })).then((r) => ({ summary: r.number })));
      const st = await asMe((ctx) => svc.dispatch.orderStatus(ctx, c.orderId));
      must('R03: the 100 are owed to the customer again', st.pending === before.pending + 100, `${before.pending} → ${st.pending} to go`);
      must('R03: what came back can not be sent again as it is', (await freeOf(c)) === 0, `${await freeOf(c)} free`);
    }
  }
};
// R09: the customer cancels when it is printed already
const cancelPhase = async () => {
  const s = state.orders.R09;
  if (!s?.woId || s.cancelTried) return;
  const say = async (name, fn) => { try { const x = await fn(); note('info', name, `done: ${x?.status ?? ''}`); } catch (e) { note('info', name, e.message.slice(0, 400)); } };
  await say(`R09: ${s.orderNumber} cancelled after printing`, () => asMe((ctx) => svc.flow.cancelOrder(ctx, s.orderId, 'The customer cancelled the order')));
  await say(`R09: ${s.woNumber} cancelled after printing`, () => asMe((ctx) => svc.wos.cancel(ctx, s.woId, 'The customer cancelled the order')));
  await say(`R09: ${s.woNumber} completed as it stands`, () => asMe((ctx) => svc.completion.complete(ctx, s.woId, { note: 'The customer cancelled' })));
  await say(`R09: ${s.orderNumber} closed short`, () => asMe((ctx) => svc.orders.closeShort(ctx, s.orderId, 'The customer cancelled the order')));
};

// What is still owed after a short job, a short delivery and a return: what a new Job Sheet offers; the scrap way out of R09
const owedPhase = async () => {
  for (const key of ['R01', 'R02']) {
    const s = state.orders[key];
    if (s.labelled) continue;
    const [line] = await q(`select l.id from dispatch_lines l where l.order_id = $1`, [s.orderId]);
    if (await step(`${key}: its shipping label from the challan`, () => asMe(async (ctx) => { const f = await svc.labels.prefill(ctx, line.id); const x = await svc.labels.create(ctx, { dispatchLineId: line.id, billingAddress: f.billingAddress || 'Parth Offset', shippingAddress: f.shippingAddress || 'As per the order', quantity: f.quantity, nos: 100, bundle: 5, partialShipperHandling: 'separate' }); return { summary: `${f.quantity} in ${x.totalBoxes} boxes` }; }))) s.labelled = true;
  }
  for (const key of ['R05', 'R03']) {
    const s = state.orders[key];
    const st = await asMe((ctx) => svc.dispatch.orderStatus(ctx, s.orderId));
    try { const d = await asMe((ctx) => svc.sheets.draftFromOrders(ctx, [s.orderId], s.orderNumber)); note('info', `${key}: ${st.pending} to go; a new Job Sheet offers`, d.rows[0].productionQty); } catch (e) { note('info', `${key}: ${st.pending} to go; a new Job Sheet`, e.message); }
  }
};
const scrapPhase = async () => {
  const s = state.orders.R09;
  const ops = await operators();
  const [day1] = await q(`select id from shifts where plant_id = $1 and name = 'Day'`, [plantId]);
  for (const op of (await asMe((ctx) => svc.wos.get(ctx, s.woId))).operations.slice(1)) {
    let c = await asMe((ctx) => svc.floor.console(ctx, s.woId, op.seq));
    if (c.run?.status === 'done') continue;
    if (!(await putOnFloor(`R09 scrapped`, s, op.seq, day1.id))) return;
    const ok = await step(`R09: ${op.seq} ${op.label}: every sheet scrapped, finished`, async () => {
      if (!c.run) await asMe((ctx) => svc.floor.start(ctx, s.woId, op.seq, startInput(c, ops[op.operation], day1.id, ops.qc)));
      c = await asMe((ctx) => svc.floor.console(ctx, s.woId, op.seq));
      const left = c.inputLeft;
      await asMe((ctx) => svc.floor.record(ctx, s.woId, op.seq, { scanId: `scrap-${op.seq}`, good: 0, run: left }));
      const x = await asMe((ctx) => svc.floor.finish(ctx, s.woId, op.seq, {}));
      return { summary: `${left} in, ${x.run.good} good, ${x.run.waste} waste` };
    });
    if (!ok) return;
  }
};

// The three builds of 2026-12-26 on the orders left stuck: R09 (its job stopped on its page) closed short; R03's return (60 good,
// 25 of 30 reworked, 15 scrapped, decided on Rejected Goods) sent again; what R03 and R05 still owe on a new Job Sheet each
const builtPhase = async () => {
  const { R03: c, R05: e, R09: x } = state.orders;
  const wo = await asMe((ctx) => svc.wos.get(ctx, x.woId));
  must(`R09: ${x.woNumber} stopped and closed`, wo.status === 'closed' && !!wo.stopped, JSON.stringify(wo.stopped));
  if (!x.shut && await step(`R09: ${x.orderNumber} closed short`, () => asMe((ctx) => svc.orders.closeShort(ctx, x.orderId, 'The customer cancelled the order')).then(() => ({ summary: 'closed' })))) { x.shut = true; save(); }
  for (const [key, s] of [['R03', c], ['R05', e]]) {
    const again = state.orders[`${key}B`];
    if (again) {
      // Made again: exactly what is owed goes (what was made over it stays in the store)
      if (again.closed && !again.dispatched) {
        const { pending } = await asMe((ctx) => svc.dispatch.orderStatus(ctx, s.orderId));
        if (pending && await step(`${key}: the ${pending} still owed sent`, () => sendNow(`${key}-3`, [[s, pending]]).then((d) => ({ summary: d.number })))) {
          again.dispatched = true;
          const st = await asMe((ctx) => svc.dispatch.orderStatus(ctx, s.orderId));
          must(`${key}: ${s.orderNumber} is sent in full`, st.pending === 0, `${st.pending} to go`);
        }
      }
      continue;
    }
    if (!s.reopened && await step(`${key}: ${s.orderNumber} reopened for dispatch`, () => asMe((ctx) => svc.orders.reopenForDispatch(ctx, s.orderId, 'The customer wants the rest')).then(() => ({ summary: 'open' })))) { s.reopened = true; save(); }
    if (key === 'R03' && !s.sentAgain) {
      const free = await freeOf(s);
      must('R03: 85 of the 100 returned are free to send', free === 85, `${free}`);
      if (await step(`R03: the ${free} sent again`, () => sendNow('R03-2', [[s, free]]).then((d) => ({ summary: d.number })))) { s.sentAgain = true; save(); }
    }
    const st = await asMe((ctx) => svc.dispatch.orderStatus(ctx, s.orderId));
    const made = await step(`${key}: a new Job Sheet for the pieces still owed`, () => asMe(async (ctx) => {
      const d = await svc.sheets.draftFromOrders(ctx, [s.orderId], s.orderNumber);
      const owed = d.rows[0]?.productionQty;
      if (owed !== st.pending) throw new Error(`offers ${owed}, ${st.pending} are to go`);
      const y = await svc.sheets.get(ctx, s.sheetId);
      const js = await svc.sheets.create(ctx, { plantId, paperItemId: y.paperItemId, paperCut: y.paperCut, wastage: 20, jobSize: y.jobSize, frontImageUrl: y.frontImageUrl, backImageUrl: y.backImageUrl ?? undefined,
        frontInkReadingId: y.frontInkReadingId ?? undefined, backInkReadingId: y.backInkReadingId ?? undefined, rows: [{ artworkId: s.artworkId, ups: y.rows[0].ups, productionQty: owed }] });
      const done = await svc.sheets.complete(ctx, js.id);
      return { id: js.id, number: done.number, summary: `${done.number}: ${owed} pieces, ${done.sheetQuantity} sheets` };
    }));
    if (made) state.orders[`${key}B`] = { from: key, orderId: s.orderId, orderNumber: s.orderNumber, sobId: s.sobId, sobNumber: s.sobNumber, artworkId: s.artworkId, artworkNumber: s.artworkNumber, sheetId: made.id, sheetNumber: made.number, makeUpOf: key };
    save();
  }
};

const report = async () => {
  const keys = Object.keys(state.orders);
  const reached = (k) => ['sheetId', 'planId', 'woId', 'scheduled', 'released', 'ran', 'received', 'closed', 'dispatched'].filter((f) => state.orders[k][f]).at(-1) ?? 'order';
  const by = {};
  for (const k of keys) (by[reached(k)] ??= []).push(k);
  note('info', 'where each order stands', Object.fromEntries(Object.entries(by).map(([k, v]) => [k, v.length])));
};

const PHASES = { built: async () => { if (PHONE) await builtPhase(); }, owed: async () => { if (PHONE) await owedPhase(); }, scrapped: async () => { if (PHONE) await scrapPhase(); }, raise: async () => { if (PHONE) await raisePhase(); }, customer: async () => { if (PHONE) await customerPhase(); }, cancelled: async () => { if (PHONE) await cancelPhase(); }, urgent: async () => { if (PHONE) await urgentPhase(); }, urgentCheck: async () => { if (PHONE) await urgentCheck(); }, blanks: async () => { if (FOUR) await blanksPhase(); }, setup, orders: async () => (MIX ? ordersMix() : orders()), plans: plansPhase, fix: async () => { await fixPhase(); if (MIX && phase === 'all') { await plansPhase(); await fixPhase(); await plansPhase(); } }, look, stock: stockPhase, tools: toolsPhase, schedule: schedulePhase, replan: replanPhase, floor: floorPhase, settle: settlePhase, finish: finishPhase, dispatch: dispatchPhase, mixCheck: async () => { if (MIX) await mixCheck(); }, scenarios: async () => { if (!MIX) await scenarios(); }, s05: s05Short, checks: async () => { if (!MIX) await checks(); }, attacks: async () => { if (!MIX) await attacks(); }, endAttacks: async () => { if (!MIX) await endAttacks(); }, dispatchAttacks: async () => { if (!MIX) await dispatchAttacks(); }, four: async () => { if (FOUR || TWICE) await fourCheck(); }, report };
try {
  for (const [name, fn] of Object.entries(PHASES)) if (phase === name || phase === 'all') await fn();
} finally {
  save();
  await owner.end();
  await app.close();
}
