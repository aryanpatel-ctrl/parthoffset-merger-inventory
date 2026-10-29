/**
 * PERF BENCHMARK (opt-in): PERF=1 npx jest __tests__/perf/bench.perf.test.js --forceExit
 * Skipped in the normal suite. In-memory replica set only (helpers/db.js); never a real database.
 *
 * Factory volume (seed.js: template chains through the real API, cloned), then each endpoint through the real app:
 * 1 warm-up + 5 timed runs (p50 / p95 = the slowest of 5), then 1 run under the MongoDB profiler for the database
 * work it does: ops (queries/commands), docs examined, keys examined, COLLSCANs, the heaviest single op.
 * PERF_SCALE=0.1 for a quick run; PERF_OUT=<file> writes the JSON results.
 */
if (process.env.PERF !== '1') {
  test.skip('perf benchmark (set PERF=1 to run)', () => {});
} else {
  const fs = require('fs');
  const mongoose = require('mongoose');
  const db = require('../helpers/db');
  const fx = require('../helpers/fixtures');
  const T = require('./templates');
  const { seed } = require('./seed');

  const { day, idOf } = T;
  const SCALE = Number(process.env.PERF_SCALE || 1);
  const RUNS = 5;
  const results = [];

  beforeAll(db.connect);
  afterAll(async () => {
    if (process.env.PERF_OUT) fs.writeFileSync(process.env.PERF_OUT, JSON.stringify(results, null, 1));
    await db.disconnect();
  });
  jest.setTimeout(3 * 60 * 60 * 1000);

  const now = () => Number(process.hrtime.bigint()) / 1e6;
  const pdb = () => mongoose.connection.db;
  const profiled = async (fn) => {
    await pdb().command({ profile: 0 });
    await pdb().collection('system.profile').drop().catch(() => {});
    // The default profile collection is capped at 1 MB: big ops ($in of thousands of ids) pushed earlier ops out
    await pdb().createCollection('system.profile', { capped: true, size: 256 * 1024 * 1024 });
    await pdb().command({ profile: 2, slowms: 0 });
    const res = await fn();
    await pdb().command({ profile: 0 });
    const ops = (await pdb().collection('system.profile').find({}).toArray())
      .filter((o) => !String(o.ns).endsWith('system.profile') && !String(o.ns).startsWith('admin.'));
    const sum = (k) => ops.reduce((t, o) => t + (o[k] || 0), 0);
    const heavy = ops.slice().sort((a, b) => (b.docsExamined || 0) - (a.docsExamined || 0))[0];
    const coll = [...new Set(ops.filter((o) => /COLLSCAN/.test(o.planSummary || '') && (o.docsExamined || 0) > 50).map((o) => `${String(o.ns).split('.').pop()}(${o.docsExamined})`))];
    const sorts = ops.filter((o) => o.hasSortStage && (o.docsExamined || o.keysExamined) > 200).length;
    // The shape of each COLLSCAN / blocking-sort op (filter keys, sort, first pipeline stage) to find it in the code
    const shape = (o) => {
      const c = o.command || {};
      const f = c.filter || c.query || (c.pipeline && c.pipeline[0]) || c.q || {};
      const keys = (x) => (x && typeof x === 'object' ? Object.keys(x).map((k) => (k.startsWith('$') && x[k] && typeof x[k] === 'object' && !Array.isArray(x[k]) ? `${k}{${keys(x[k])}}` : k)).join(',') : '');
      return `${String(o.ns).split('.').pop()}.${o.op}${c.aggregate ? '(agg)' : ''}[${keys(f)}]${c.sort ? ` sort=${JSON.stringify(c.sort)}` : ''} ${o.planSummary || ''} docs=${o.docsExamined || 0}`;
    };
    const scanShapes = [...new Set(ops.filter((o) => (/COLLSCAN/.test(o.planSummary || '') && (o.docsExamined || 0) > 50) || (o.hasSortStage && (o.docsExamined || 0) > 200)).map(shape))].slice(0, 12);
    const byNs = {};
    ops.forEach((o) => { const n = String(o.ns).split('.').pop(); byNs[n] = (byNs[n] || 0) + 1; });
    return {
      res, ops: ops.length, docs: sum('docsExamined'), keys: sum('keysExamined'), returned: sum('nreturned'), collscan: coll, blockingSorts: sorts,
      heavy: heavy ? `${String(heavy.ns).split('.').pop()} ${heavy.op} ${heavy.planSummary || ''} docs=${heavy.docsExamined}` : '',
      opsByColl: byNs, scanShapes,
    };
  };
  const pct = (arr, p) => { const s = arr.slice().sort((a, b) => a - b); return s[Math.min(s.length - 1, Math.ceil(p * s.length) - 1)]; };
  const okOf = (r) => r && r.status < 400 && r.body?.status !== false;
  const record = (label, times, prof, extra = {}) => {
    const row = { label, p50: +pct(times, 0.5).toFixed(1), p95: +pct(times, 0.95).toFixed(1), ops: prof.ops, docs: prof.docs, keys: prof.keys, collscan: prof.collscan.join(' '), blockingSorts: prof.blockingSorts, heavy: prof.heavy, opsByColl: prof.opsByColl, scanShapes: prof.scanShapes, ...extra };
    results.push(row);
    console.log(`PERF ${JSON.stringify(row)}`); // eslint-disable-line no-console
  };

  /** A read: warm-up, RUNS timed, one profiled */
  const read = async (label, call) => {
    const first = await call();
    if (!okOf(first)) { console.log(`PERF-FAIL ${label} ${first?.status} ${first?.body?.message}`); results.push({ label, error: `${first?.status} ${first?.body?.message}` }); return; } // eslint-disable-line no-console
    const times = [];
    for (let i = 0; i < RUNS; i += 1) { const t0 = now(); await call(); times.push(now() - t0); } // eslint-disable-line no-await-in-loop
    const prof = await profiled(call);
    const size = JSON.stringify(first.body || '').length || Number(first.headers?.['content-length']) || 0;
    record(label, times, prof, { bytes: size });
  };
  /** A write: setup() untimed (fresh documents each time), act(ctx) timed; RUNS timed + 1 profiled (+1 warm-up) */
  const write = async (label, setup, act) => {
    const times = [];
    let prof = null;
    for (let i = 0; i < RUNS + 2; i += 1) {
      const c = await setup(); // eslint-disable-line no-await-in-loop
      if (i === RUNS + 1) { prof = await profiled(() => act(c)); if (!okOf(prof.res)) console.log(`PERF-FAIL ${label} ${prof.res?.status} ${prof.res?.body?.message}`); break; } // eslint-disable-line no-console, no-await-in-loop
      const t0 = now();
      const r = await act(c); // eslint-disable-line no-await-in-loop
      const ms = now() - t0;
      if (!okOf(r)) { console.log(`PERF-FAIL ${label} ${r?.status} ${r?.body?.message}`); results.push({ label, error: `${r?.status} ${r?.body?.message}` }); return; } // eslint-disable-line no-console
      if (i > 0) times.push(ms);
    }
    record(label, times, prof);
  };

  test('factory volume: reads and writes', async () => {
    const t0 = now();
    await T.base();
    const { counts, papers } = await seed({ scale: SCALE, log: (m) => console.log(`PERF-SEED ${m.slice(0, 4000)}`) }); // eslint-disable-line no-console
    console.log(`PERF-COUNTS ${JSON.stringify(counts)} seededIn=${Math.round(now() - t0)}ms`); // eslint-disable-line no-console
    const { A, B } = T.ctx;
    const C = (n) => pdb().collection(n);

    // Sample documents (cloned ones, not the templates)
    const tplMrIds = new Set();
    const poRecv = await C('purchaseorders').findOne({ poStatus: 'received', grns: { $exists: true, $ne: [] } }, { sort: { _id: -1 } });
    const mrId = idOf(poRecv.materialRequisition || poRecv.materialRequisitions?.[0]);
    const rfq = await C('vendorrfqs').findOne({ rfqStatus: { $in: ['all_received', 'partially_received'] } }, { sort: { _id: -1 } });
    const qr = await C('quotationreviews').findOne({ status: 'pending_review' }, { sort: { _id: -1 } });
    const qrMr = await C('materialrequisitions').findOne({ _id: { $in: (await C('vendorrfqs').findOne({ _id: qr.vendorRFQ })).materialRequisitions || [] } });
    const grn = await C('grns').findOne({ grnStatus: 'posted' }, { sort: { _id: -1 } });
    const stockRow = await C('inventorystocks').findOne({ item: { $type: 'objectId' }, quantity: { $gt: 0 } }, { sort: { _id: -1 } });
    const itemRef = `paper/${idOf(stockRow.item)}`;
    const ledgerOfItem = await C('inventorytransactions').countDocuments({ itemName: stockRow.itemName });
    console.log(`PERF-SAMPLES mr=${mrId} rfq=${idOf(rfq?._id)} qr=${idOf(qr?._id)} po=${idOf(poRecv._id)} grn=${idOf(grn._id)} item=${itemRef} itemLedgerRows=${ledgerOfItem}`); // eslint-disable-line no-console
    void tplMrIds;

    const MR = '/inventory/material-requisition';
    const submittedFilter = JSON.stringify({ mrStatus: { $in: ['pending_approval', 'under_review', 'approved', 'partially_fulfilled', 'fulfilled', 'closed'] }, rejectedOpen: { $in: [0, null] } });
    const mrNo = (await C('materialrequisitions').findOne({ _id: poRecv.materialRequisition || undefined }))?.requisitionNo || 'MR-2026';

    // ------------------------------------------------------------------ reads
    await read('MR list default', () => A.get(MR, { limit: 20 }));
    await read('MR list filter=submitted', () => A.get(MR, { limit: 20, filter: submittedFilter }));
    await read('MR list search (MR no.)', () => A.get(MR, { limit: 20, search: mrNo.slice(-4) }));
    await read('MR list page 50', () => A.get(MR, { limit: 20, page: 50 }));
    await read('MR stats', () => A.get(`${MR}/stats`));
    await read('MR getById', () => A.get(`${MR}/${mrId}`));
    await read('MR rfq-plan', () => A.get(`${MR}/${mrId}/rfq-plan`));
    await read('MR connections', () => A.get(`${MR}/${mrId}/connections`));
    await read('MR free-stock (allocate)', () => A.get(`${MR}/free-stock`, { itemType: 'paper', item: idOf(stockRow.item) }));
    await read('Review queue all', () => A.get(`${MR}/review-queue`, { reviewStatus: 'all', limit: 20 }));
    await read('Review queue pending', () => A.get(`${MR}/review-queue`, { reviewStatus: 'pending', limit: 20 }));
    await read('Review stats', () => A.get(`${MR}/review-stats`));
    await read('RFQ list All (+waiting MRs)', () => A.get('/inventory/rfq', { limit: 20 }));
    await read('RFQ list Awaiting quotes', () => A.get('/inventory/rfq', { limit: 20, rfqStatus: 'sent,partially_received' }));
    await read('RFQ list Waiting to buy', () => A.get('/inventory/rfq', { limit: 20, rfqStatus: 'waiting_for_rfq' }));
    await read('RFQ list Sent for PO page 20', () => A.get('/inventory/rfq', { limit: 20, page: 20, rfqStatus: 'po_generated' }));
    await read('RFQ stats', () => A.get('/inventory/rfq/stats'));
    if (rfq) await read('RFQ getById', () => A.get(`/inventory/rfq/${idOf(rfq._id)}`));
    await read('QR list', () => A.get('/inventory/quotation-review', { limit: 20 }));
    await read('QR list status=pending_review', () => A.get('/inventory/quotation-review', { limit: 20, status: 'pending_review' }));
    await read('QR counts', () => A.get('/inventory/quotation-review/counts'));
    if (qr) await read('QR getById', () => A.get(`/inventory/quotation-review/${idOf(qr._id)}`));
    await read('PO list default', () => A.get('/inventory/purchase-order', { limit: 20 }));
    await read('PO list overdue', () => A.get('/inventory/purchase-order', { limit: 20, overdue: 'true' }));
    await read('PO stats (view counts)', () => A.get('/inventory/purchase-order/stats'));
    await read('PO getById', () => A.get(`/inventory/purchase-order/${idOf(poRecv._id)}`));
    await read('PO pdf', () => A.get(`/inventory/purchase-order/${idOf(poRecv._id)}/pdf`));
    await read('GRN list', () => A.get('/inventory/grn', { limit: 20 }));
    await read('GRN getById', () => A.get(`/inventory/grn/${idOf(grn._id)}`));
    await read('QC list (pending-qc)', () => A.get('/inventory/grn/pending-qc', { limit: 20 }));
    await read('QC list view All (filter)', () => A.get('/inventory/grn', { limit: 20, filter: JSON.stringify({ grnStatus: { $in: ['pending_qc', 'qc_passed', 'qc_failed', 'posted'] } }) }));
    await read('Stock rows list', () => A.get('/inventory/stock', { limit: 20 }));
    await read('Stock Balance (items) list', () => A.get('/inventory/stock/items', { limit: 20 }));
    await read('Stock summary (/stock/summary)', () => A.get('/inventory/stock/summary'));
    await read('Report stock-summary now', () => A.get('/inventory/reports/stock-summary', { groupBy: 'item', limit: 50 }));
    await read('Report stock-summary asOf -200d', () => A.get('/inventory/reports/stock-summary', { groupBy: 'item', limit: 50, asOf: day(-200) }));
    await read('Item page', () => A.get(`/inventory/stock/items/${itemRef}`));
    await read('Item movements (ledger itemRef)', () => A.get('/inventory/transaction', { limit: 50, itemRef }));
    await read('Ledger list (50)', () => A.get('/inventory/transaction', { limit: 50 }));
    await read('Stock aging now', () => A.get('/inventory/reports/stock-aging', { limit: 50 }));
    await read('Stock aging asOf -200d', () => A.get('/inventory/reports/stock-aging', { limit: 50, asOf: day(-200) }));
    await read('Ledger reconcile', () => A.get('/inventory/stock/reconcile'));
    await read('Dashboard', () => A.get('/inventory/dashboard'));
    await read('Activity MR', () => A.get(`/inventory/activity/mr/${mrId}`));
    await read('Activity PO', () => A.get(`/inventory/activity/po/${idOf(poRecv._id)}`));
    if (rfq) await read('Activity RFQ', () => A.get(`/inventory/activity/rfq/${idOf(rfq._id)}`));
    if (qr) await read('Activity CS', () => A.get(`/inventory/activity/quotationReview/${idOf(qr._id)}`));
    await read('Activity GRN', () => A.get(`/inventory/activity/grn/${idOf(grn._id)}`));
    void qrMr;

    // ------------------------------------------------------------------ writes (fresh documents per run)
    const bulkLines = (n, qty = 1000) => Array.from({ length: n }, (_, i) => {
      const p = papers[(i * 37 + Math.floor(Math.random() * 1900)) % papers.length];
      return { itemType: 'paper', item: idOf(p), itemModel: 'Paper', itemName: T.paperName(p), quantity: qty, unit: 'Sheets' };
    });
    const mrOf = async (n = 4) => {
      const mr = await A.ok.post(MR, { origin: 'advance_purchase', purpose: { category: 'safety_stock', text: 'perf write' }, requestingDepartment: 'production', requiredDate: day(10), items: bulkLines(n) });
      await A.ok.post(`${MR}/${mr._id}/submit`);
      return A.ok.get(`${MR}/${mr._id}`);
    };
    await write('W MR approve (review-lines, 4 lines)', () => mrOf(4),
      (mr) => B.post(`${MR}/${mr._id}/review-lines`, { lines: mr.items.map((l) => ({ lineId: idOf(l._id), decision: 'approved' })) }));
    const approvedMr = async (n = 4) => { const mr = await mrOf(n); await B.ok.post(`${MR}/${mr._id}/review-lines`, { lines: mr.items.map((l) => ({ lineId: idOf(l._id), decision: 'approved' })) }); return A.ok.get(`${MR}/${mr._id}`); };
    await write('W MR send-for-rfq', () => approvedMr(4), (mr) => B.post(`${MR}/${mr._id}/send-for-rfq`, { lineIds: mr.items.map((l) => idOf(l._id)) }));

    const rfqQuoted = async () => {
      const mr = await approvedMr(3);
      await B.ok.post(`${MR}/${mr._id}/send-for-rfq`, { lineIds: mr.items.map((l) => idOf(l._id)) });
      const m = await A.ok.get(`${MR}/${mr._id}`);
      const r = await T.newRfq(m);
      const quotes = await T.quoteAll(r);
      return { rfq: r, quotes };
    };
    await T.setReview(true);
    await write('W RFQ send-for-review (3 quotes)', rfqQuoted, ({ rfq: r }) => A.post(`/inventory/rfq/${idOf(r)}/send-for-review`, { remarks: 'perf' }));
    const csPending = async () => { const c = await rfqQuoted(); const cs = (await A.post(`/inventory/rfq/${idOf(c.rfq)}/send-for-review`, { remarks: 'perf' })).body.data; return { ...c, cs }; };
    await write('W CS select', csPending, ({ cs, quotes }) => B.post(`/inventory/quotation-review/${idOf(cs)}/select`, { quoteId: idOf(quotes[0]), selectionReason: 'lowest' }));
    await write('W CS send-for-po', async () => { const c = await csPending(); await B.ok.post(`/inventory/quotation-review/${idOf(c.cs)}/select`, { quoteId: idOf(c.quotes[0]), selectionReason: 'lowest' }); return c; },
      ({ cs }) => B.post(`/inventory/quotation-review/${idOf(cs)}/send-for-po`));
    await T.setReview(false);

    // Papers no cloned MR holds (Job Card MRs reserve free stock of their papers): the GRN / issue / transfer writes
    const Paper = require('../../modules/master/models/paper.model'); // eslint-disable-line global-require
    const freshPapers = await Paper.insertMany(Array.from({ length: 80 }, (_, i) => ({ quality: `Perfwrite Q${i}`, gsm: 100, mill: 'JK', sizeWidth: '20', sizeLength: '30', stockUom: 'Sheets', purchaseUoms: [{ uom: 'Sheets', conversionFactor: 1 }], hsnCode: '4802', status: 1 })));
    let fpi = 0;
    const freshLines = (n, qty = 1000) => Array.from({ length: n }, () => { const p = freshPapers[fpi % freshPapers.length]; fpi += 1; return { itemType: 'paper', item: idOf(p), itemModel: 'Paper', itemName: T.paperName(p), quantity: qty, unit: 'Sheets' }; });
    const draftPo = async (n = 4, fresh = false) => A.ok.post('/inventory/purchase-order', { supplier: idOf(T.ctx.suppliers[0]), expectedDeliveryDate: day(5), modeOfTransport: 'road', items: (fresh ? freshLines(n) : bulkLines(n)).map((l, i) => ({ ...l, rate: 3 + i, gstPercent: 12 })) });
    await write('W PO submit (4 lines)', () => draftPo(4), (po) => A.post(`/inventory/purchase-order/${po._id}/submit`));
    await write('W PO send-to-vendor (manual)', async () => { const po = await draftPo(4); await A.ok.post(`/inventory/purchase-order/${po._id}/submit`); return po; },
      (po) => A.post(`/inventory/purchase-order/${po._id}/send-to-vendor`, { sendVia: 'manual' }));

    let bseq = 0;
    const grnInQc = async () => {
      const po = await draftPo(10, true);
      const sent = await T.sendPo(po);
      const g = await A.ok.post('/inventory/grn', { purchaseOrder: idOf(sent), receiptDate: day(0), items: sent.items.map((l, i) => { bseq += 1; return { poItemIndex: i, receivedQty: l.quantity, storageLocation: idOf(T.ctx.bin), batchNumber: `PW${bseq}` }; }) });
      await A.ok.post(`/inventory/grn/${g._id}/submit-qc`);
      return g;
    };
    await write('W GRN complete-qc + post (10 lines)', grnInQc, (g) => A.post(`/inventory/grn/${g._id}/complete-qc`, { items: g.items.map((l, i) => ({ itemIndex: i, acceptedQty: l.receivedQty })) }));

    // Stock to issue / move: posted GRN lines of the write runs above (10 papers, 1000 each)
    let posted = await C('inventorystocks').find({ batchNumber: /^PW/, quantity: { $gte: 1000 } }).limit(60).toArray();
    let pi = 0;
    await write('W Material issue confirm (4 lines)', async () => {
      const rows = posted.slice(pi, pi + 4); pi += 4;
      return A.ok.post('/inventory/material-issue', { issueDate: day(0), issuedTo: T.ctx.userA.id, items: rows.map((r) => ({ itemType: 'paper', item: idOf(r.item), itemModel: 'Paper', itemName: r.itemName, issuedQty: 10, unit: 'Sheets' })) });
    }, (mi) => A.post(`/inventory/material-issue/${mi._id}/issue`));
    await write('W Stock transfer submit (3 lines)', async () => {
      const rows = posted.slice(pi, pi + 3); pi += 3;
      return A.ok.post('/inventory/stock-transfers', { purpose: 'transfer', fromLocation: idOf(T.ctx.bin), toLocation: idOf(T.ctx.bin2), items: rows.map((r) => ({ inventoryStock: idOf(r._id), quantity: 5 })) });
    }, (t) => A.post(`/inventory/stock-transfers/${t._id}/submit`));

    // Explain plans of the main list queries (what the profiler saw is in each row's heavy / collscan)
    const ex = async (label, coll, filter, sort) => {
      const e = await C(coll).find(filter).sort(sort).limit(20).explain('executionStats');
      const st = e.executionStats;
      const plan = JSON.stringify(e.queryPlanner.winningPlan).match(/"stage":"(\w+)"/g).map((s) => s.slice(9, -1)).join('>');
      console.log(`PERF-EXPLAIN ${label} plan=${plan} docs=${st.totalDocsExamined} keys=${st.totalKeysExamined} ms=${st.executionTimeMillis}`); // eslint-disable-line no-console
    };
    await ex('MR list', 'materialrequisitions', { status: { $in: [0, 1] } }, { createdAt: -1 });
    await ex('PO list', 'purchaseorders', { status: { $in: [0, 1] } }, { createdAt: -1 });
    await ex('GRN list', 'grns', { status: { $in: [0, 1] } }, { createdAt: -1 });
    await ex('Ledger list', 'inventorytransactions', {}, { createdAt: -1, _id: -1 });
    await ex('Ledger reversalOf', 'inventorytransactions', { reversalOf: { $in: [new mongoose.Types.ObjectId()] } }, { _id: 1 });
    await ex('Stock list', 'inventorystocks', { status: { $in: [0, 1] } }, { createdAt: -1 });
    await ex('MR parentRequisition', 'materialrequisitions', { parentRequisition: new mongoose.Types.ObjectId() }, { _id: 1 });
    await ex('MR items.item', 'materialrequisitions', { 'items.item': stockRow.item, mrStatus: { $in: ['approved', 'partially_fulfilled', 'closed'] } }, { approvedAt: 1 });
    await ex('Quotes by RFQ ($ne:2)', 'vendorquotes', { vendorRFQ: rfq?._id, status: { $ne: 2 } }, { _id: 1 });
    await ex('Audit by doc', 'auditlogs', { moduleName: 'MaterialRequisition', documentId: new mongoose.Types.ObjectId(mrId), status: 1 }, { createdAt: 1 });
    // The idempotency-key lookup (stockLedger postStockMovement): which query shape can use the partial unique index
    const key = (await C('inventorytransactions').findOne({ idempotencyKey: { $type: 'string' } })).idempotencyKey;
    for (const [label, f] of [['idem {k}', { idempotencyKey: key }], ['idem {$eq k, $type string}', { idempotencyKey: { $eq: key, $type: 'string' } }]]) { // eslint-disable-line no-restricted-syntax
      const e = await C('inventorytransactions').find(f).limit(1).explain('executionStats'); // eslint-disable-line no-await-in-loop
      console.log(`PERF-EXPLAIN ${label} plan=${JSON.stringify(e.queryPlanner.winningPlan).match(/"stage":"(\w+)"/g).map((x) => x.slice(9, -1)).join('>')} docs=${e.executionStats.totalDocsExamined}`); // eslint-disable-line no-console
    }
    void fx;

    // ------------------------------------------------------------------ what-if: candidate indexes (in-memory DB only)
    if (process.env.PERF_WHATIF !== '0') {
      const add = async (coll, keys, opts = {}) => { await C(coll).createIndex(keys, { name: `perf_${Object.keys(keys).join('_')}`, ...opts }); };
      await add('inventorystocks', { item: 1, status: 1 });
      await add('inventorystocks', { status: 1, createdAt: -1 });
      await add('inventorytransactions', { idempotencyKey: 1 }); // stands in for the query fix: { $eq, $type: 'string' }
      await add('inventorytransactions', { createdAt: -1, _id: -1 });
      await add('inventorytransactions', { reversalOf: 1 });
      await add('inventorytransactions', { transactionDate: -1, createdAt: -1 });
      await add('vendorquotes', { vendorRFQ: 1, status: 1 });
      await add('quotationreviews', { sentAt: -1, createdAt: -1 });
      await add('materialrequisitions', { status: 1, createdAt: -1 });
      await add('purchaseorders', { status: 1, createdAt: -1 });
      await add('grns', { status: 1, createdAt: -1 });
      const X = ' [+idx]';
      await read(`MR list default${X}`, () => A.get(MR, { limit: 20 }));
      await read(`MR free-stock (allocate)${X}`, () => A.get(`${MR}/free-stock`, { itemType: 'paper', item: idOf(stockRow.item) }));
      await read(`Review queue all${X}`, () => A.get(`${MR}/review-queue`, { reviewStatus: 'all', limit: 20 }));
      await read(`QR list${X}`, () => A.get('/inventory/quotation-review', { limit: 20 }));
      await read(`PO list default${X}`, () => A.get('/inventory/purchase-order', { limit: 20 }));
      await read(`GRN list${X}`, () => A.get('/inventory/grn', { limit: 20 }));
      await read(`Stock rows list${X}`, () => A.get('/inventory/stock', { limit: 20 }));
      await read(`Stock Balance (items) list${X}`, () => A.get('/inventory/stock/items', { limit: 20 }));
      await read(`Item page${X}`, () => A.get(`/inventory/stock/items/${itemRef}`));
      await read(`Item movements (ledger itemRef)${X}`, () => A.get('/inventory/transaction', { limit: 50, itemRef }));
      await read(`Ledger list (50)${X}`, () => A.get('/inventory/transaction', { limit: 50 }));
      await read(`Dashboard${X}`, () => A.get('/inventory/dashboard'));
      await read(`Activity RFQ${X}`, () => rfq && A.get(`/inventory/activity/rfq/${idOf(rfq._id)}`));
      await write(`W MR approve (review-lines, 4 lines)${X}`, () => mrOf(4),
        (mr) => B.post(`${MR}/${mr._id}/review-lines`, { lines: mr.items.map((l) => ({ lineId: idOf(l._id), decision: 'approved' })) }));
      await T.setReview(true);
      await write(`W CS select${X}`, csPending, ({ cs, quotes }) => B.post(`/inventory/quotation-review/${idOf(cs)}/select`, { quoteId: idOf(quotes[0]), selectionReason: 'lowest' }));
      await T.setReview(false);
      await write(`W GRN complete-qc + post (10 lines)${X}`, grnInQc, (g) => A.post(`/inventory/grn/${g._id}/complete-qc`, { items: g.items.map((l, i) => ({ itemIndex: i, acceptedQty: l.receivedQty })) }));
      posted = await C('inventorystocks').find({ batchNumber: /^PW/, quantity: 1000 }).limit(60).toArray();
      pi = 0;
      await write(`W Material issue confirm (4 lines)${X}`, async () => {
        const rows = posted.slice(pi, pi + 4); pi += 4;
        return A.ok.post('/inventory/material-issue', { issueDate: day(0), issuedTo: T.ctx.userA.id, items: rows.map((r) => ({ itemType: 'paper', item: idOf(r.item), itemModel: 'Paper', itemName: r.itemName, issuedQty: 10, unit: 'Sheets' })) });
      }, (mi) => A.post(`/inventory/material-issue/${mi._id}/issue`));
      await write(`W Stock transfer submit (3 lines)${X}`, async () => {
        const rows = posted.slice(pi, pi + 3); pi += 3;
        return A.ok.post('/inventory/stock-transfers', { purpose: 'transfer', fromLocation: idOf(T.ctx.bin), toLocation: idOf(T.ctx.bin2), items: rows.map((r) => ({ inventoryStock: idOf(r._id), quantity: 5 })) });
      }, (t) => A.post(`/inventory/stock-transfers/${t._id}/submit`));
    }
  });
}
