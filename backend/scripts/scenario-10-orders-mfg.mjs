/**
 * Ten orders, store stock to dispatch (backend/docs/scenario-10-orders-mfg.md), run against a real database (parthoffset_dev)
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
const OUT = process.env.SCENARIO_OUT || '/tmp/scenario-10-orders-mfg';
fs.mkdirSync(OUT, { recursive: true });
const PORT = 4613;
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
  jobs: get('dist/modules/manufacturing/production-job.service.js', 'ProductionJobService'),
  opc: get('dist/modules/manufacturing/operation-card.service.js', 'OperationCardService'),
  receipts: get('dist/modules/manufacturing/production-receipt.service.js', 'ProductionReceiptService'),
  fgqc: get('dist/modules/manufacturing/fg-quality.service.js', 'FgQualityService'),
  steps: get('dist/modules/process-steps/process-steps.service.js', 'ProcessStepsService'),
  issues: get('dist/modules/stock/material-issue.service.js', 'MaterialIssueService'),
  items: get('dist/modules/masters/items.service.js', 'ItemsService'),
  transfers: get('dist/modules/stock/stock-transfer.service.js', 'StockTransferService'),
  jobWork: get('dist/modules/manufacturing/job-work.service.js', 'JobWorkService'),
  downtime: get('dist/modules/manufacturing/downtime.service.js', 'DowntimeService'),
  rework: get('dist/modules/manufacturing/rework.service.js', 'ReworkService'),
  dispatch: get('dist/modules/dispatch/dispatch.service.js', 'DispatchService'),
  cost: get('dist/modules/manufacturing/job-cost.service.js', 'JobCostService'),
  reports: get('dist/modules/manufacturing/manufacturing-reports.service.js', 'ManufacturingReportsService'),
  lists: get('dist/modules/manufacturing/qc-check-list.service.js', 'QcCheckListService'),
  floor: get('dist/modules/stock/floor-top-up.service.js', 'FloorTopUpService'),
  storage: get('dist/modules/stock/storage-policy.service.js', 'StoragePolicyService'), storage: get('dist/modules/stock/storage-policy.service.js', 'StoragePolicyService'),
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


const cards = async () => q(`select c.id, d.number, d.status from job_cards c join documents d on d.id = c.id where d.status <> 'cancelled' order by d.number`);

// ── probe: each open job's pre-production check ──
const probe = async () => {
  for (const c of await cards()) {
    const chk = await asMe((ctx) => svc.jobs.check(ctx, c.id)).catch((e) => ({ error: e.message }));
    note('info', `${c.number} (${c.status}) check`, chk.error ?? { blocks: chk.blocks, warnings: chk.warnings, items: (chk.items ?? []).map((i) => `${i.state} ${i.key}: ${i.label ?? ''} ${i.detail ?? ''}`.trim()) });
  }
};

// ── prep: each job's printing plates made (the CTP step on its sheet); PR-2026-0002's vendor sends a replacement ──
const prep = async () => {
  for (const c of await cards()) {
    const [{ sheet_id: sheetId }] = await q('select sheet_id from job_cards where id = $1', [c.id]);
    await step(`${c.number}: its printing plates made (CTP)`, () => asMe(async (ctx) => {
      const have = (await svc.steps.ofSheet(ctx, sheetId)).filter?.((x) => x.kind === 'printing_plate' && x.status !== 'cancelled') ?? [];
      const made = have.length ? { steps: have } : await svc.steps.makeFromSheet(ctx, { jobSheetId: sheetId, kind: 'printing_plate' });
      const out = [];
      for (const st0 of made.steps) {
        const now = await svc.steps.get(ctx, st0.id);
        if (now.status !== 'done') await svc.steps.markDone(ctx, st0.id, { note: 'Plates exposed on the CTP' });
        out.push(`${now.number ?? ''} ${(await svc.steps.get(ctx, st0.id)).status}`);
      }
      return { summary: out.join(', ') };
    }));
  }
  // The replacement of the 20 sheets rejected on GRN-2026-0009 (PE's re-order): the vendor's decision, then delivered
  const [pr] = await q(`select p.id, d.number, d.status from purchase_returns p join documents d on d.id = p.id where d.number = 'PR-2026-0002'`);
  const id = legacyId(pr.id);
  if (pr.status === 'draft') await step(`${pr.number}: sent to the vendor`, () => api('POST', `/inventory/purchase-return/${id}/send-to-vendor`, { sendVia: 'manual' }).then((x) => ({ summary: x?.returnStatus })));
  await step(`${pr.number}: the vendor's decision: replacement`, () => api('POST', `/inventory/purchase-return/${id}/decision`, { type: 'replacement', remarks: 'Vendor replaces the 20 sheets' }).then((x) => ({ summary: x?.returnStatus })));
  await step(`${pr.number}: the rejected sheets sent back`, () => api('POST', `/inventory/purchase-return/${id}/goods-returned`, { dispatchDate: day(0), dispatchChallanNo: 'RET/02', vehicleNumber: 'GJ01CD5678' }).then((x) => ({ summary: x?.returnStatus })));
  const [po] = await q(`select p.id, d.number from purchase_orders p join documents d on d.id = p.id where d.number = 'PO-2026-0008'`);
  const full = await api('GET', `/inventory/purchase-order/${legacyId(po.id)}`);
  note('info', `${po.number} before the replacement`, { status: full.poStatus, lines: (full.items ?? []).map((l) => ({ ordered: l.quantity, received: l.receivedQty, pending: l.pendingQty })) });
  const due = (full.items ?? []).map((l) => ({ id: String(l._id), q: l.pendingQty || 10 }));
  const gate = await step(`${po.number}: the replacement delivered (gate entry)`, () => api('POST', '/inventory/gate-entries', { purchaseOrder: legacyId(po.id), vehicleNumber: 'GJ01AB1234', challanNumber: 'AR/151', items: due.map((d) => ({ poItemId: d.id, challanQty: d.q })) }).then((r) => ({ ...r, summary: r.gateEntryNumber })));
  if (!gate) return;
  const grn = await step(`${po.number}: GRN of the replacement`, () => api('POST', '/inventory/grn', { purchaseOrder: legacyId(po.id), gateEntry: gate._id, receiptDate: day(0), items: due.map((d, i) => ({ poItemIndex: i, receivedQty: d.q, storageLocation: legacyId(storeId), batchNumber: `RE-2-${i + 1}` })) }).then((r) => ({ ...r, summary: r.grnNumber })));
  if (!grn) return;
  await step('the replacement accepted at QC', async () => {
    await api('POST', `/inventory/grn/${grn._id}/submit-qc`, {});
    const g = await api('GET', `/inventory/grn/${grn._id}`);
    await api('POST', `/inventory/grn/${grn._id}/complete-qc`, { items: (g.items ?? []).map((l, i) => ({ itemIndex: i, acceptedQty: Number(l.receivedQty), rejectedQty: 0 })) });
    return { summary: 'in stock' };
  });
  const after = await api('GET', `/inventory/purchase-return/${id}`);
  note('info', `${pr.number} after the replacement`, { status: after.returnStatus });
};

// ── submit: each job to production (ERPNext: the Work Order submitted); its Operation Cards (ERPNext: Job Cards) ──
const submit = async () => {
  state.jobs = state.jobs ?? {};
  for (const c of await cards()) {
    if (c.status !== 'open') { note('info', `${c.number} is ${c.status}`, ''); continue; }
    const chk = await asMe((ctx) => svc.jobs.check(ctx, c.id));
    if (chk.blocks?.length) { note('fail', `${c.number}: still blocked`, chk.blocks); continue; }
    if (c.number === 'JC-2026-0001') {
      await step(`${c.number}: submitted without a word on its warning (refused?)`, () => asMe((ctx) => svc.jobs.submit(ctx, c.id)).then((x) => ({ summary: x.status })));
    }
    const done = await step(`${c.number}: submitted to production`, () => asMe((ctx) => svc.jobs.submit(ctx, c.id, { reason: chk.warnings?.length ? 'Customer accepts up to 3% short' : null })).then((x) => ({ ...x, summary: `${x.status}; ${(x.operations ?? []).map((o) => `${o.number} ${o.operation} on ${o.machineName ?? '?'}`).join(', ')}` })));
    if (done) state.jobs[c.number] = { id: c.id, operations: (done.operations ?? []).map((o) => ({ id: o.id, number: o.number, operation: o.operation, machine: o.machineName })) };
    save();
  }
  note('info', 'the machine plan (booked at submit)', await q(`select d.number, o.operation, m.name as machine, to_char(o.planned_start at time zone 'Asia/Kolkata', 'DD Mon HH24:MI') as starts, to_char(o.planned_end at time zone 'Asia/Kolkata', 'DD Mon HH24:MI') as ends
    from operation_cards o join documents d on d.id = o.id left join machines m on m.id = o.machine_id where d.status <> 'cancelled' order by o.planned_start nulls last limit 40`));
};

// ── reroute: two jobs given the carton's real process (the scenario's SOBs had colours only): back to open, the SOB
//    changed (die-cut, pasting; JC-2 also thermal lamination, done outside), submitted again ──
const reroute = async () => {
  const [pest] = await q(`select id from process_options where kind = 'pesting' and name = 'Side+Bottom'`);
  const [lam] = await q(`select id from process_options where kind = 'lamination' and name = 'Gloss Thermal'`);
  for (const [num, extra] of [['JC-2026-0001', {}], ['JC-2026-0002', { laminationIds: [lam.id] }]]) {
    const [c] = await q(`select c.id, c.sheet_id from job_cards c join documents d on d.id = c.id where d.number = $1`, [num]);
    const [sob] = await q(`select b.id, d.number, d.status from job_sheet_rows r join artworks a on a.id = r.artwork_id join sales_order_bookings b on b.id = a.sob_id join documents d on d.id = b.id where r.sheet_id = $1`, [c.sheet_id]);
    await step(`${num}: back to open (its process to be completed)`, () => asMe((ctx) => svc.jobs.withdraw(ctx, c.id, { reason: 'Die-cut and pasting were left off the SOB' })).then((x) => ({ summary: x.status })));
    const change = { reason: 'Die-cut and pasting were left off the SOB', dieCut: true, pestingId: pest.id, front: { colors: { c: true, m: true, y: true, k: true, pantone: false }, pantoneInkIds: [], ...extra } };
    const upd = await step(`${num}: its ${sob.number} (${sob.status}) given die-cut, Side+Bottom pasting${extra.laminationIds ? ', thermal gloss lamination' : ''}`, () => asMe((ctx) => svc.sobs.update(ctx, sob.id, change)).then((x) => ({ summary: x.status })));
    if (!upd) {
      await step(`${num}: ${sob.number} reopened to change it`, () => asMe((ctx) => svc.sobs.reopen(ctx, sob.id, 'Die-cut and pasting were left off')).then((x) => ({ summary: x.status })));
      await step(`${num}: ${sob.number} changed`, () => asMe((ctx) => svc.sobs.update(ctx, sob.id, change)).then((x) => ({ summary: x.status })));
      await step(`${num}: ${sob.number} completed again`, () => asMe((ctx) => svc.flow.completeSob(ctx, sob.id)).then(() => ({ summary: 'complete' })));
    }
    const after = await q(`select d.number, d.status from documents d where d.id in ($1, $2)`, [c.id, sob.id]);
    note('info', `${num}: its documents after the change`, after);
    const chk = await asMe((ctx) => svc.jobs.check(ctx, c.id)).catch((e) => ({ error: e.message }));
    note('info', `${num}: its check now`, chk.error ?? { blocks: chk.blocks, warnings: chk.warnings });
    const done = await step(`${num}: submitted again`, () => asMe((ctx) => svc.jobs.submit(ctx, c.id, { reason: 'Customer accepts up to 3% short' })).then((x) => ({ ...x, summary: `${x.status}; ${(x.operations ?? []).map((o) => `${o.number} ${o.operation} on ${o.machineName ?? '?'}`).join(', ')}` })));
    if (done) { state.jobs = state.jobs ?? {}; state.jobs[num] = { id: c.id, operations: (done.operations ?? []).map((o) => ({ id: o.id, number: o.number, operation: o.operation, machine: o.machineName })) }; save(); }
  }
};

const mrOf = async (number) => (await q(`select m.id, d.number, d.status from material_requisitions m join documents d on d.id = m.id where d.number = $1`, [number]))[0];

/** An item's approved MR lines bought: one RFQ (a line per MR line), one quote, reviewed, PO sent, received and accepted */
const buy = async (tag, itemCode, mrNumbers, supplierName, rate, unit) => {
  const it = await item(itemCode);
  const sources = [];
  for (const n of mrNumbers) {
    const m = await mrOf(n);
    await api('POST', `/inventory/material-requisition/${legacyId(m.id)}/send-for-rfq`, {}).catch(() => null);
    const [ml] = await q('select line_no from mr_lines where mr_id = $1 and item_id = $2', [m.id, it.id]);
    const p = await api('GET', `/inventory/material-requisition/${legacyId(m.id)}/rfq-plan`);
    const toBuy = (p.items ?? p)[ml.line_no - 1]?.toBuy;
    sources.push({ materialRequisition: legacyId(m.id), mrItemIndex: ml.line_no - 1, quantity: toBuy, mr: n });
  }
  note('info', `${tag}: to buy`, sources.map((x) => `${x.mr} ${x.quantity} ${unit}`));
  const want = sources.filter((x) => x.quantity > 0);
  if (!want.length) return null;
  const sup = await supplier(supplierName);
  const [{ item_type: itemType }] = await q('select item_type from items where id = $1', [it.id]);
  const rfq = await step(`${tag}: RFQ for ${it.name} to ${supplierName}`, () => api('POST', '/inventory/rfq', {
    materialRequisition: want[0].materialRequisition, validUntil: day(5), suppliers: [{ supplier: legacyId(sup.id) }],
    items: [{ itemType, itemName: it.name, quantity: want.reduce((t, x) => t + x.quantity, 0), unit, sources: want.map(({ mr: _m, ...x }) => x) }],
  }).then((r) => ({ ...r, summary: r.rfqNumber })));
  if (!rfq) return null;
  await api('POST', `/inventory/rfq/${rfq._id}/send`, { sendVia: 'manual' });
  const r = await api('GET', `/inventory/rfq/${rfq._id}`);
  const qt = await api('POST', `/inventory/rfq/${rfq._id}/quote`, { supplier: legacyId(sup.id), validUntil: day(30), items: (r.items ?? []).map((l, i) => ({ rfqItemIndex: i, itemName: it.name, quotedQty: l.quantity, unit, rate, gstPercent: 18 })) });
  const cs = await api('POST', `/inventory/rfq/${rfq._id}/send-for-review`, {});
  await api('POST', `/inventory/quotation-review/${cs._id}/select`, { quoteId: (qt.quote ?? qt)._id, selectionReason: 'Only quote' });
  const made = await api('POST', `/inventory/quotation-review/${cs._id}/send-for-po`, {});
  const poId = made.purchaseOrders[0]._id;
  await api('PUT', `/inventory/purchase-order/${poId}`, { expectedDeliveryDate: day(2) });
  await api('POST', `/inventory/purchase-order/${poId}/send-to-vendor`, { sendVia: 'manual' });
  const po = await api('GET', `/inventory/purchase-order/${poId}`);
  const gate = await api('POST', '/inventory/gate-entries', { purchaseOrder: poId, vehicleNumber: 'GJ01AB1234', challanNumber: `${tag}/1`, items: (po.items ?? []).map((l) => ({ poItemId: String(l._id), challanQty: l.quantity })) });
  const grn = await api('POST', '/inventory/grn', { purchaseOrder: poId, gateEntry: gate._id, receiptDate: day(0), items: (po.items ?? []).map((l, i) => ({ poItemIndex: i, receivedQty: l.quantity, storageLocation: legacyId(storeId), batchNumber: `${tag}-1-${i + 1}` })) });
  await api('POST', `/inventory/grn/${grn._id}/submit-qc`, {});
  const g = await api('GET', `/inventory/grn/${grn._id}`);
  await api('POST', `/inventory/grn/${grn._id}/complete-qc`, { items: (g.items ?? []).map((l, i) => ({ itemIndex: i, acceptedQty: Number(l.receivedQty), rejectedQty: 0 })) });
  note('ok', `${tag}: ${po.poNumber} bought and received`, { lines: (po.items ?? []).map((l) => `${l.quantity} ${l.unit} @ ${l.rate}, HSN ${l.hsnCode}`), total: po.totalAmount });
  return po;
};

// ── materials: the changed jobs' new material: MRs approved; JC-2's film bought; glue bought for stock and moved to the
//    floor (its floor Min/Max); the dies made; JC-1 and JC-2 submitted again ──
const materials = async () => {
  for (const n of ['JMD-2026-0001', 'JMD-2026-0002']) {
    const m = await mrOf(n);
    if (m.status === 'pending_approval') await step(`${n}: its new lines approved at review`, () => api('POST', `/inventory/material-requisition/${legacyId(m.id)}/approve`, { comment: 'Die-cut and pasting added' }).then((x) => ({ summary: `${x?.stockShortfalls?.length ?? 0} short` })));
  }
  await buy('FILM', 'FLM00002', ['JMD-2026-0002'], 'Film Supplier', 210, 'Kg');
  // Glue: a floor item, bought for stock (an advance MR), its floor kept between 2 and 6 Kg
  const glue = await item('INK00006');
  const adv = await step('GLUE: an MR for stock, 10 Kg of Pasting Glue', () => asMe(async (ctx) => {
    const m = await svc.mrs.create(ctx, { mrType: 'advance', plantId, purposeCategory: 'reorder_level', purpose: 'Floor stock for pasting', lines: [{ itemId: glue.id, quantity: 10 }] });
    await svc.mrs.submit(ctx, m.id);
    return { ...m, summary: m.number };
  }));
  if (adv) {
    await step(`${adv.number}: approved`, () => api('POST', `/inventory/material-requisition/${legacyId(adv.id)}/approve`, { comment: 'Glue for the floor' }).then(() => ({ summary: 'approved' })));
    await buy('GLUE', 'INK00006', [adv.number], 'Abstract Chemical', 160, 'Kg');
  }
  await step('GLUE: floor Min 2 / Max 6 Kg, filled from the store', () => asMe((ctx) => svc.storage.save(ctx, { plantId, itemId: glue.id, issueLocationId: floorId, floorMin: 2, floorMax: 6, replenishFromLocationId: storeId })).then(() => ({ summary: 'saved' })));
  await step('the floor below its Min: the store asked (Ask the store)', () => asMe((ctx) => svc.floor.request(ctx, plantId, undefined, who)).then((x) => ({ summary: x.map((t) => `${t.number}: ${t.lines.map((l) => `${l.itemName ?? ''} ${l.quantity}`).join(', ')}`).join('; ') || 'nothing to ask' })));
  for (const t of await q(`select t.id, d.number from stock_transfers t join documents d on d.id = t.id where d.status = 'draft' and t.to_location_id = $1 order by d.number`, [floorId])) {
    await step(`${t.number}: the store moves it to the floor (submitted)`, () => asMe((ctx) => svc.transfers.submit(ctx, t.id, who)).then((x) => ({ summary: x.status })));
  }
  note('info', 'the floor now', await q(`select i.name, sum(b.quantity)::float8 as q from stock_balances b join items i on i.id = b.item_id where b.storage_location_id = $1 and b.quantity <> 0 group by 1 order by 1`, [floorId]));
  for (const num of ['JC-2026-0001', 'JC-2026-0002']) {
    const [c] = await q(`select c.id, c.sheet_id from job_cards c join documents d on d.id = c.id where d.number = $1`, [num]);
    await step(`${num}: its die drawing and die made`, () => asMe(async (ctx) => {
      const have = (await svc.steps.ofSheet(ctx, c.sheet_id)).filter?.((x) => x.kind === 'die_drawing' && x.status !== 'cancelled') ?? [];
      const made = have.length ? { steps: have } : await svc.steps.makeFromSheet(ctx, { jobSheetId: c.sheet_id, kind: 'die_drawing' });
      for (const st0 of made.steps) if ((await svc.steps.get(ctx, st0.id)).status !== 'done') await svc.steps.markDone(ctx, st0.id, { note: 'Die made by the die maker' });
      return { summary: made.steps.map((x) => x.number ?? x.id).join(', ') };
    }));
    const chk = await asMe((ctx) => svc.jobs.check(ctx, c.id));
    note('info', `${num}: its check`, { blocks: chk.blocks, warnings: chk.warnings });
    const done = await step(`${num}: submitted again`, () => asMe((ctx) => svc.jobs.submit(ctx, c.id, { reason: 'Customer accepts up to 6% short' })).then((x) => ({ ...x, summary: `${x.status}; ${(x.operations ?? []).map((o) => `${o.number} ${o.operation} on ${o.machineName ?? '?'}`).join(', ')}` })));
    if (done) { state.jobs = state.jobs ?? {}; state.jobs[num] = { id: c.id }; save(); }
  }
};

// ── issue: each job's store material to its work in process (ERPNext: Material Transfer for Manufacture); floor items
//    (ink, glue) are used at the steps instead. JC-1's Pick List first ──
const issue = async () => {
  const [jc1] = await q(`select id from documents where number = 'JC-2026-0001'`);
  const pick = await asMe((ctx) => svc.jobs.pickList(ctx, jc1.id)).catch((e) => ({ error: e.message }));
  note('info', 'JC-2026-0001: its Pick List', pick.error ?? (pick.lines ?? pick.items ?? pick));
  for (const c of await cards()) {
    if (!['not_started', 'in_process'].includes(c.status)) continue;
    const mrsOfJob = await q(`select m.id, d.number from material_requisitions m join documents d on d.id = m.id where m.job_doc_id = $1 and m.mr_type in ('job', 'reorder', 'supplementary') and d.status = 'approved' order by d.number`, [c.id]);
    if (!mrsOfJob.length) { note('fail', `${c.number}: no approved MR`, ''); continue; }
    for (const m of mrsOfJob) {
    const full = await asMe((ctx) => svc.mrs.get(ctx, m.id));
    const sections = new Map((await q(`select id, stock_section, name from items where id = any($1)`, [full.lines.map((l) => l.itemId)])).map((r) => [r.id, r]));
    const lines = full.lines.filter((l) => sections.get(l.itemId)?.stock_section !== 'floor' && l.stillToIssue > 0);
    const floor = full.lines.filter((l) => sections.get(l.itemId)?.stock_section === 'floor').map((l) => `${sections.get(l.itemId).name} ${l.quantity}`);
    if (!lines.length) continue;
    const slip = await step(`${c.number} (${m.number}): issue ${lines.map((l) => `${sections.get(l.itemId).name} ${l.stillToIssue}`).join(', ')} (floor, used at the steps: ${floor.join(', ') || 'none'})`, () => asMe(async (ctx, me) => {
      const made = await svc.issues.create(ctx, { mrId: m.id, issuedTo: userId, lines: lines.map((l) => ({ mrLineId: l.id, quantity: l.stillToIssue })) }, me);
      const done = await svc.issues.issue(ctx, made.id);
      return { ...done, summary: `${done.number} ${done.status}` };
    }));
    if (slip) note('info', `${c.number} now`, (await q(`select status from documents where id = $1`, [c.id]))[0]);
    }
  }
  for (const c of await cards()) {
    const w = await asMe((ctx) => svc.jobs.wipOf(ctx, c.id)).catch((e) => ({ error: e.message }));
    note('info', `${c.number}: its work in process`, w.error ?? (w.lines ?? w.items ?? w).map?.((l) => `${l.itemName} ${l.quantity} ${l.uom ?? ''} ₹${l.value ?? ''}`) ?? w);
  }
};

const opsOf = async (cardId) => q(`select o.id, d.number, d.status, o.operation, o.seq, m.name as machine, m.outside from operation_cards o join documents d on d.id = o.id
  left join machines m on m.id = o.machine_id where o.card_id = $1 and d.status <> 'cancelled' order by o.seq`, [cardId]);
const peek = async () => {
  const [c] = await q(`select id from documents where number = $1`, [process.argv[3] || 'JC-2026-0001']);
  for (const o of await opsOf(c.id)) {
    const g = await asMe((ctx) => svc.opc.get(ctx, o.id));
    const { rows: _r, ...head } = g;
    note('info', `${o.number} ${o.operation} (${o.machine}${o.outside ? ', outside' : ''})`, JSON.stringify(head).slice(0, 900));
  }
};

const reasonOf = async (kind, code) => (await q('select id from reasons where kind = $1 and code = $2', [kind, code]))[0].id;
const at = (h, m = 0) => `${day(0)}T${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}`;

// ── run: every step of every job entered as the floor does it (ERPNext: Job Card time logs and completed qty) ──
const run = async () => {
  const W = { mr: await reasonOf('waste', 'MAKE_READY'), reg: await reasonOf('waste', 'REGISTER'), colour: await reasonOf('waste', 'COLOUR'), paper: await reasonOf('waste', 'PAPER'), other: await reasonOf('waste', 'OTHER') };
  const [press] = await q(`select id from machines where name = 'KOMORI LITHRONE 640'`);
  for (const c of await cards()) {
    if (c.status !== 'in_process') { note('info', `${c.number} is ${c.status}`, ''); continue; }
    if (c.number === 'JC-2026-0003') {
      // The press breaks down for 45 minutes during JC-3's printing
      const reasonId = await reasonOf('downtime', 'BREAKDOWN');
      await step('the press breaks down 45 minutes (KOMORI, Machine breakdown)', () => asMe((ctx) => svc.downtime.create(ctx, { plantId, machineId: press.id, reasonId, from: at(9, 0), to: at(9, 45), note: 'Ink duct roller jammed' })).then((x) => ({ summary: `${x.number ?? ''} ${x.minutes ?? ''} min` })));
    }
    for (const o of await opsOf(c.id)) {
      if (o.status === 'completed') continue;
      const g = await asMe((ctx) => svc.opc.get(ctx, o.id));
      const form = await asMe((ctx) => svc.opc.entryForm(ctx, o.id));
      const avail = g.totals.available;
      // Waste: most steps under their allowance; JC-3's printing over it (register trouble after the breakdown)
      const over = c.number === 'JC-2026-0003' && o.operation === 'printing';
      const waste = Math.min(avail, Math.round(Number(g.allowance) * (over ? 1.6 : 0.8)));
      const good = Math.max(0, avail - waste);
      const wasteLines = waste ? (o.operation === 'printing' ? [{ phase: 'make_ready', reasonId: W.mr, quantity: Math.round(waste * 0.6) }, { phase: 'running', reasonId: over ? W.reg : W.colour, quantity: waste - Math.round(waste * 0.6) }] : [{ phase: 'running', reasonId: W.other, quantity: waste }]) : [];
      const floorUse = (form.floorStock ?? []).filter((f) => (o.operation === 'printing' && /\((C|M|Y|K)\)$/.test(f.itemName)) || (o.operation === 'pasting' && /Glue/.test(f.itemName)))
        .map((f) => ({ mrLineId: f.mrLineId, quantity: Math.round(f.stillToUse * 0.9 * 1000) / 1000 })).filter((f) => f.quantity > 0);
      const entry = {
        entryDate: day(0), shiftId: form.shifts?.[0]?.id, operatorId: form.people?.[0]?.id, makeReadyMinutes: Math.round(g.setupMinutes), runningMinutes: Math.round(g.runMinutes * 1.1),
        good, waste: wasteLines, final: true, materials: floorUse, ...(over ? { overWasteReasonId: W.reg, note: 'Register trouble after the ink duct repair' } : {}),
      };
      if (o.outside) {
        // Outside: the job's work goes to the job worker on a challan; back with the step's entry; the job worker's bill
        const jwf = await asMe((ctx) => svc.jobWork.form(ctx, o.id)).catch((e) => ({ error: e.message }));
        note('info', `${o.number}: the challan form`, jwf.error ?? JSON.stringify(jwf).slice(0, 500));
        const ch = await step(`${c.number} ${o.number} ${o.operation}: challan to ${o.machine} (${avail} ${g.unitIn}, at ₹0.90 a sheet)`, () => asMe((ctx) => svc.jobWork.create(ctx, o.id, { challanDate: day(0), dueBack: day(2), vehicleNo: 'GJ01XY4455', rate: 0.9, lines: (jwf.lots ?? []).filter((l) => /FBB|Art Card|Film/.test(l.itemName)).map((l) => ({ itemId: l.itemId, batch: l.batch, quantity: /Film/.test(l.itemName) ? l.quantity : avail, source: 'wip' })) }))
          .then((x) => ({ ...x, summary: `${x.number} ${x.status}` })));
        if (!ch) continue;
        const full = await asMe((ctx) => svc.jobWork.get(ctx, ch.id));
        await step(`${c.number} ${o.number}: back from ${o.machine} (inward, the step's entry)`, () => asMe((ctx) => svc.jobWork.inward(ctx, ch.id, { inwardDate: day(0), supplierDocNo: 'NL/88', lines: (full.lines ?? []).map((l) => ({ lineNo: l.lineNo, back: /Film/.test(l.itemName ?? '') ? 0 : l.quantity, used: /Film/.test(l.itemName ?? '') ? l.quantity : 0 })), entry }))
          .then((x) => ({ summary: `${x.status}` })));
        await step(`${c.number} ${o.number}: the job worker's bill`, () => asMe((ctx) => svc.jobWork.addBill(ctx, ch.id, { billNo: 'NL/INV/301', billDate: day(0), amount: Math.round(good * 0.9 * 100) / 100, taxAmount: Math.round(good * 0.9 * 0.18 * 100) / 100 })).then((x) => ({ summary: `${x.status ?? 'billed'}` })));
        continue;
      }
      await step(`${c.number} ${o.number} ${o.operation}: ${good} good + ${waste} waste of ${avail} ${g.unitIn}${floorUse.length ? `, floor stock used ${floorUse.map((f) => f.quantity).join('/')}` : ''}${over ? ' (over its allowance of ' + g.allowance + ')' : ''}`,
        () => asMe((ctx) => svc.opc.addEntry(ctx, o.id, entry)).then((x) => ({ summary: `${x.status}; gave ${x.totals?.given ?? '?'} ${x.unitOut}` })));
    }
    note('info', `${c.number} after its steps`, (await q(`select status from documents where id = $1`, [c.id]))[0]);
  }
  note('info', 'the floor now', await q(`select i.name, sum(b.quantity)::float8 as q from stock_balances b join items i on i.id = b.item_id where b.storage_location_id = $1 and b.quantity <> 0 group by 1 order by 1`, [floorId]));
  note('info', 'floor top-up transfers', await q(`select d.number, d.status, i.name, l.quantity::float8 as q from stock_transfers t join documents d on d.id = t.id join stock_transfer_lines l on l.transfer_id = t.id join items i on i.id = l.item_id order by 1, 3`));
};

// JC-2: its steps after lamination were closed empty while lamination had not been done; reversed, newest first
const fixjc2 = async () => {
  const [c] = await q(`select id from documents where number = 'JC-2026-0002'`);
  for (const o of (await opsOf(c.id)).filter((x) => x.seq > 2).reverse()) {
    if (o.status !== 'completed') continue;
    await step(`JC-2026-0002 ${o.number} ${o.operation}: its empty final entry reversed`, () => asMe((ctx) => svc.opc.reverseLast(ctx, o.id, 'Closed by mistake: lamination not back yet')).then((x) => ({ summary: x.status })));
  }
};
const qcform = async () => {
  const [r] = await q(`select id from documents where number = $1`, [process.argv[3] || 'PRD-2026-0001']);
  note('info', 'the QC form', JSON.stringify(await asMe((ctx) => svc.fgqc.form(ctx, r.id))).slice(0, 2500));
};
const jwform = async () => {
  const [o] = await q(`select id from documents where number = $1`, [process.argv[3] || 'OPC-2026-0031']);
  note('info', 'the challan form', await asMe((ctx) => svc.jobWork.form(ctx, o.id)));
};

// ── finish: each job's pieces received into finished goods (ERPNext: Manufacture entry), checked (Quality Inspection);
//    JC-4 received short as final (its loss booked); JC-5's 300 print defects reworked; JC-7's 50 off-colour kept rejected ──
const finish = async () => {
  const R = { print: await reasonOf('qc_reject', 'PRINT'), colour: await reasonOf('qc_reject', 'COLOUR') };
  for (const c of await cards()) {
    if (c.status !== 'in_process') continue;
    const form = await asMe((ctx) => svc.receipts.finishForm(ctx, c.id));
    const short = c.number === 'JC-2026-0004' ? 500 : 0;
    const lines = form.rows.filter((r) => r.max > 0).map((r) => ({ sobId: r.sobId, orderId: r.orderId, quantity: r.max - short }));
    const prd = await step(`${c.number}: received ${lines.map((l) => l.quantity).join(' + ')} pieces (made ${form.rows.map((r) => r.made).join(' + ')} of ${form.toMake})${short ? `, ${short} short as final (lost on the floor)` : ''}`,
      () => asMe((ctx) => svc.receipts.finish(ctx, c.id, { lines, final: true, note: short ? '500 crushed in the pasting conveyor, not counted' : null })).then((x) => ({ ...x, summary: `${x.number} ${x.status}; job ${x.jobStatus ?? ''}` })));
    if (!prd) continue;
    const r = await asMe((ctx) => svc.receipts.get(ctx, prd.id));
    const decide = (r.lines ?? []).map((l, i) => {
      const rej = c.number === 'JC-2026-0005' ? 300 : c.number === 'JC-2026-0007' ? 50 : 0;
      return { lineNo: l.lineNo ?? i + 1, accepted: Number(l.quantity) - rej, rejected: rej, ...(rej ? { rejectReasonId: c.number === 'JC-2026-0005' ? R.print : R.colour } : {}) };
    });
    const chk = await step(`${c.number}: ${r.number} checked: ${decide.map((d) => `${d.accepted} accepted${d.rejected ? `, ${d.rejected} rejected` : ''}`).join('; ')}`,
      () => asMe((ctx) => svc.fgqc.decide(ctx, prd.id, { sampleSize: 50, lines: decide, note: decide.some((d) => d.rejected) ? 'Rejected on inspection' : null })).then((x) => ({ ...x, summary: `${x.number} ${x.status}` })));
    if (chk && c.number === 'JC-2026-0005') {
      const rw = await step('JC-2026-0005: its 300 rejected pieces reworked (sorted and touched up)', () => asMe((ctx) => svc.rework.fgRework(ctx, chk.id, { lineNo: 1, quantity: 300, operation: 'packing', note: 'Sort the spotted cartons, touch up the good ones' })).then((x) => ({ ...x, summary: x.id })));
      if (rw) {
        await step('JC-2026-0005: the rework card entered: 240 saved, 60 scrap', () => asMe(async (ctx) => {
          const W = await reasonOf('waste', 'OTHER');
          const done = await svc.opc.addEntry(ctx, rw.id, { entryDate: day(0), good: 240, waste: [{ phase: 'running', reasonId: W, quantity: 60 }], final: true, runningMinutes: 90 });
          return { summary: `${done.number} ${done.status}` };
        }));
        const back = await step('JC-2026-0005: the 240 reworked pieces received again', () => asMe((ctx) => svc.receipts.receiveRework(ctx, rw.id, { quantity: 240, final: true })).then((x) => ({ ...x, summary: `${x.number} ${x.status}` })));
        if (back) await step('JC-2026-0005: the reworked pieces checked: all 240 accepted', () => asMe(async (ctx) => {
          const rr = await svc.receipts.get(ctx, back.id);
          const x = await svc.fgqc.decide(ctx, back.id, { sampleSize: 20, lines: (rr.lines ?? []).map((l, i) => ({ lineNo: l.lineNo ?? i + 1, accepted: Number(l.quantity), rejected: 0 })) });
          return { summary: `${x.number} ${x.status}` };
        }));
      }
    }
    note('info', `${c.number} after`, (await q(`select status from documents where id = $1`, [c.id]))[0]);
  }
  note('info', 'finished goods now (by order)', await q(`select d.number as order_no, b.stock_type, sum(b.quantity)::float8 as q, round(sum(b.value)::numeric, 2)::float8 as value
    from stock_balances b join storage_locations l on l.id = b.storage_location_id left join documents d on d.id::text = b.special_ref
    where l.kind in ('fg', 'quarantine') and b.quantity <> 0 and b.item_id in (select id from items where item_type = 'finished_good' or true) group by 1, 2 order by 1, 2`).catch((e) => e.message));
};

// ── qc: every receipt not checked yet, its check list answered; JC-5's rejected pieces reworked and received again ──
const qc = async () => {
  const R = { print: await reasonOf('qc_reject', 'PRINT'), colour: await reasonOf('qc_reject', 'COLOUR') };
  const W = await reasonOf('waste', 'OTHER');
  const open = await q(`select r.id, d.number, jd.number as job from production_receipts r join documents d on d.id = r.id join documents jd on jd.id = r.card_id
    where d.status = 'posted' and not exists (select 1 from fg_quality_checks f join documents fd on fd.id = f.id where f.receipt_id = r.id and fd.status <> 'cancelled') order by d.number`);
  for (const r of open) {
    const form = await asMe((ctx) => svc.fgqc.form(ctx, r.id));
    if (form.done) continue;
    const rej = r.job === 'JC-2026-0005' ? 300 : r.job === 'JC-2026-0007' ? 50 : 0;
    const lines = form.lines.map((l) => ({
      lineNo: l.lineNo, accepted: l.quantity - rej, rejected: rej, ...(rej ? { rejectReasonId: r.job === 'JC-2026-0005' ? R.print : R.colour } : {}),
      checks: l.checks.map((c) => ({ parameter: c.parameter, value: c.expected ?? (c.numeric ? c.min : 'OK'), result: rej && /Colour|Print/i.test(c.parameter) ? 'fail' : 'pass' })),
    }));
    const done = await step(`${r.job} ${r.number} checked on its check list: ${lines.map((l) => `${l.accepted} accepted${l.rejected ? `, ${l.rejected} rejected` : ''}`).join('; ')}`,
      () => asMe((ctx) => svc.fgqc.decide(ctx, r.id, { sampleSize: 50, lines })).then((x) => ({ ...x, summary: `${x.number} ${x.status}` })));
    if (done && r.job === 'JC-2026-0005' && rej) state.jc5check = done.id;
    save();
  }
  if (state.jc5check && !state.jc5rework) {
    const rw = await step('JC-2026-0005: its 300 rejected pieces reworked (sorted and touched up)', () => asMe((ctx) => svc.rework.fgRework(ctx, state.jc5check, { lineNo: 1, quantity: 300, operation: 'packing', note: 'Sort the spotted cartons, touch up the good ones' })).then((x) => ({ ...x, summary: x.id })));
    if (rw) { state.jc5rework = rw.id; save(); }
  }
  if (!state.jc5rework) {
    const [x] = await q(`select o.id from operation_cards o join documents d on d.id = o.id join documents jd on jd.id = o.card_id where o.kind = 'rework' and jd.number = 'JC-2026-0005' and d.status <> 'cancelled' limit 1`);
    if (x) { state.jc5rework = x.id; save(); }
  }
  if (state.jc5rework) {
    const cardNow = await asMe((ctx) => svc.opc.get(ctx, state.jc5rework));
    if (cardNow.status !== 'completed') await step('JC-2026-0005: the rework card entered: 240 saved, 60 scrap (over its allowance of 0: reason given)', () => asMe((ctx) => svc.opc.addEntry(ctx, state.jc5rework, { entryDate: day(0), good: 240, waste: [{ phase: 'running', reasonId: W, quantity: 60 }], final: true, runningMinutes: 90, overWasteReasonId: W, note: 'Spots too deep to touch up' })).then((x) => ({ summary: `${x.number} ${x.status}` })));
    const back = await step('JC-2026-0005: the 240 reworked pieces received again', () => asMe((ctx) => svc.receipts.receiveRework(ctx, state.jc5rework, { quantity: 240, final: true })).then((x) => ({ ...x, summary: `${x.number} ${x.status}` })));
    if (back) {
      const form = await asMe((ctx) => svc.fgqc.form(ctx, back.id));
      await step('JC-2026-0005: the reworked pieces checked: all 240 accepted', () => asMe((ctx) => svc.fgqc.decide(ctx, back.id, { sampleSize: 20, lines: form.lines.map((l) => ({ lineNo: l.lineNo, accepted: l.quantity, rejected: 0, checks: l.checks.map((c) => ({ parameter: c.parameter, value: c.expected ?? 'OK', result: 'pass' })) })) })).then((x) => ({ summary: `${x.number} ${x.status}` })));
    }
  }
  note('info', 'jobs now', await q(`select d.number, d.status from job_cards c join documents d on d.id = c.id order by 1`));
  note('info', 'finished goods (by order, stock type)', await q(`select b.special_ref as order_ref, i.name, b.stock_type, l.kind, sum(b.quantity)::float8 as q, round(sum(b.value)::numeric, 2)::float8 as value
    from stock_balances b join storage_locations l on l.id = b.storage_location_id join items i on i.id = b.item_id
    where i.item_type = 'finished' and b.quantity <> 0 group by 1, 2, 3, 4 order by 2, 3`));
};

// ── dispatch: what QC accepted goes to each client (ERPNext: Delivery Note against the Sales Order); one challan per client ──
const dispatch = async () => {
  const orders = await q(`select o.id, d.number, d.status, o.client_id, c.name as client, o.quantity::float8 as qty, o.po_no
    from orders_received o join documents d on d.id = o.id join clients c on c.id = o.client_id where o.po_no like 'SCN-%' and d.status <> 'cancelled' order by o.po_no`);
  const statusOf = (id) => asMe((ctx) => svc.dispatch.orderStatus(ctx, id));
  // The rejected pieces can't go: JC-7's order asked for all it has, quarantine included
  const o7 = orders.find((o) => o.po_no === 'SCN-7-1');
  const s7 = await statusOf(o7.id);
  await step(`${o7.number}: send ${s7.inStock + 50} (its 50 rejected pieces too): refused?`, () => asMe((ctx) => svc.dispatch.create(ctx, { clientId: o7.client_id, challanNo: 'DC/TEST/1', challanDate: day(0), lines: [{ orderId: o7.id, dispatchQty: s7.inStock + 50 }], dispatchNow: true })).then((x) => ({ summary: `${x.number} ${x.status}` })));
  // Order 1 in two parts
  const o1 = orders.find((o) => o.po_no === 'SCN-1-1');
  await step(`${o1.number}: a first part of 6,000 to ${o1.client}`, () => asMe((ctx) => svc.dispatch.create(ctx, { clientId: o1.client_id, challanNo: 'DC/101', challanDate: day(0), vehicleNo: 'GJ01TR1001', transporter: 'VRL', lines: [{ orderId: o1.id, dispatchQty: 6000 }], dispatchNow: true })).then((x) => ({ summary: `${x.number} ${x.status}` })));
  // Every client: one challan for all its orders, what is in stock
  const byClient = new Map();
  for (const o of orders) byClient.set(o.client_id, [...(byClient.get(o.client_id) ?? []), o]);
  let n = 102;
  for (const [clientId, list] of byClient) {
    const lines = [];
    for (const o of list) { const st0 = await statusOf(o.id); if (st0.inStock > 0) lines.push({ orderId: o.id, dispatchQty: st0.inStock, label: `${o.number} ${st0.inStock}` }); }
    if (!lines.length) continue;
    await step(`DC/${n}: ${list[0].client}: ${lines.map((l) => l.label).join(', ')}`, () => asMe((ctx) => svc.dispatch.create(ctx, { clientId, challanNo: `DC/${n}`, challanDate: day(0), vehicleNo: 'GJ01TR1002', transporter: 'VRL', lines: lines.map(({ label: _l, ...x }) => x), dispatchNow: true })).then((x) => ({ summary: `${x.number} ${x.status}` })));
    n += 1;
  }
  for (const o of orders) {
    const st0 = await statusOf(o.id);
    note('info', `${o.number} (${o.client})`, { status: st0.status, ordered: st0.ordered, produced: st0.produced, dispatched: st0.dispatched, pending: st0.pending, dispatchStatus: st0.dispatchStatus, inStock: st0.inStock });
  }
};

// ── close: each order sent short closed (the customer accepts it; ERPNext: Close on the Sales Order); each job's cost
//    sheet, planned against actual; the manufacturing reports ──
const close = async () => {
  const orders = await q(`select o.id, d.number, d.status from orders_received o join documents d on d.id = o.id where o.po_no like 'SCN-%' and d.status = 'complete' order by o.po_no`);
  for (const o of orders) {
    const st0 = await asMe((ctx) => svc.dispatch.orderStatus(ctx, o.id));
    if (st0.pending <= 0 || st0.inStock > 0) continue;
    await step(`${o.number}: closed short (${st0.dispatched} of ${st0.ordered} sent; the customer accepts it)`, () => asMe((ctx) => svc.orders.close(ctx, o.id, 'Customer accepts the short quantity')).then((x) => ({ summary: x.status })));
  }
  for (const c of await cards()) {
    if (c.status === 'cancelled') continue;
    const sh = await asMe((ctx) => svc.cost.sheet(ctx, c.id)).catch((e) => ({ error: e.message }));
    note('info', `${c.number}: cost sheet`, sh.error ?? JSON.stringify(sh).slice(0, 700));
  }
  const range = { plantIds: [plantId], from: day(-1), to: day(1) };
  for (const r of ['jobs', 'waste', 'material', 'loss', 'qc', 'poorQuality']) {
    const out = await asMe((ctx) => svc.reports[r](ctx, range)).catch((e) => ({ error: e.message }));
    note('info', `report: ${r}`, out.error ?? JSON.stringify(out).slice(0, 900));
  }
};

// ── after the fixes: the Job Sheet's own shortfall warning; the carton check list's step-only parameters ──
const after = async () => {
  for (const n of ['JS-2026-0003', 'JS-2026-0001', 'JS-2026-0002']) {
    const [sh] = await q(`select id from documents where number = $1`, [n]);
    const said = await asMe(async (ctx) => svc.sheets.checks(ctx, await svc.sheets.get(ctx, sh.id)));
    note('info', `${n}: its checks`, said.filter((w) => /the steps give/.test(w)));
  }
  const WHEN = { 'Glue bond': ['pasting'], 'Coating, lamination and foil': ['coating', 'lamination', 'foil', 'spot_uv'], 'Size and creasing against the die drawing': ['die_cut'] };
  for (const l of await asMe((ctx) => svc.lists.list(ctx, { stage: 'final' }))) {
    if (!l.parameters.some((p) => WHEN[p.parameter])) continue;
    await step(`${l.name}: its step-only parameters (${Object.keys(WHEN).join('; ')})`, () => asMe((ctx) => svc.lists.update(ctx, l.id, {
      name: l.name, stage: l.stage, categoryIds: l.categoryIds,
      parameters: l.parameters.map((p) => ({ parameter: p.parameter, numeric: p.numeric, min: p.min, max: p.max, expected: p.expected, unit: p.unit, whenOperations: WHEN[p.parameter] ?? p.whenOperations ?? [] })),
    })).then((x) => ({ summary: x.parameters.filter((p) => p.whenOperations).map((p) => `${p.parameter}: ${p.whenOperations.join('/')}`).join('; ') })));
  }
};

try {
  if (phase === 'probe') await probe();
  if (phase === 'after') await after();
  if (phase === 'close' || phase === 'all') await close();
  if (phase === 'dispatch' || phase === 'all') await dispatch();
  if (phase === 'qc' || phase === 'all') await qc();
  if (phase === 'finish' || phase === 'all') await finish();
  if (phase === 'jwform') await jwform();
  if (phase === 'qcform') await qcform();
  if (phase === 'fixjc2') { await fixjc2(); await run(); }
  if (phase === 'run' || phase === 'all') await run();
  if (phase === 'peek') await peek();
  if (phase === 'issue' || phase === 'all') await issue();
  if (phase === 'materials' || phase === 'all') await materials();
  if (phase === 'reroute' || phase === 'all') await reroute();
  if (phase === 'submit' || phase === 'all') await submit();
  if (phase === 'prep' || phase === 'all') await prep();
  if (phase === 'check' || phase === 'all') await probe();
} finally {
  save();
  await owner.end();
  await app.close();
}
