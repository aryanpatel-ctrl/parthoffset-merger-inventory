/**
 * PERF CPU HOTSPOTS (opt-in): PERF=1 npx jest __tests__/perf/hotspots.perf.test.js --runInBand --forceExit
 * Same factory-volume data as bench.perf.test.js (seed.js), then the slowest endpoints under the V8 CPU profiler
 * (inspector, in this process): the app functions with the most self time and inclusive time, with file:line.
 * In-memory replica set only. PERF_SCALE as in the benchmark; PERF_OUT=<file> writes the JSON.
 */
if (process.env.PERF !== '1') {
  test.skip('perf hotspots (set PERF=1 to run)', () => {});
} else {
  const fs = require('fs');
  const path = require('path');
  const inspector = require('inspector');
  const mongoose = require('mongoose');
  const db = require('../helpers/db');
  const T = require('./templates');
  const { seed } = require('./seed');

  const SCALE = Number(process.env.PERF_SCALE || 1);
  const ROOT = path.resolve(__dirname, '../..');
  const out = [];
  beforeAll(db.connect);
  afterAll(async () => {
    if (process.env.PERF_OUT) fs.writeFileSync(process.env.PERF_OUT, JSON.stringify(out, null, 1));
    await db.disconnect();
  });
  jest.setTimeout(2 * 60 * 60 * 1000);

  const session = new inspector.Session();
  session.connect();
  const post = (m, p = {}) => new Promise((res, rej) => session.post(m, p, (e, r) => (e ? rej(e) : res(r))));

  /** Profile one call; top app functions by self and inclusive ms */
  const profile = async (label, call) => {
    await call(); // warm
    await post('Profiler.enable');
    await post('Profiler.setSamplingInterval', { interval: 200 });
    await post('Profiler.start');
    const t0 = Date.now();
    const r = await call();
    const ms = Date.now() - t0;
    const { profile: p } = await post('Profiler.stop');
    await post('Profiler.disable');
    const dt = (p.endTime - p.startTime) / 1000 / Math.max(1, p.samples.length); // ms per sample
    const byId = new Map(p.nodes.map((n) => [n.id, n]));
    const parent = new Map();
    p.nodes.forEach((n) => (n.children || []).forEach((c) => parent.set(c, n.id)));
    const keyOf = (n) => {
      const f = n.callFrame;
      const url = String(f.url || '').replace('file://', '');
      const rel = url.startsWith(ROOT) ? path.relative(ROOT, url) : (url.includes('node_modules') ? url.slice(url.indexOf('node_modules')) : url || '(native)');
      return `${f.functionName || '(anon)'} ${rel}:${f.lineNumber + 1}`;
    };
    const self = new Map();
    const incl = new Map();
    p.nodes.forEach((n) => {
      const k = keyOf(n);
      self.set(k, (self.get(k) || 0) + n.hitCount * dt);
      // inclusive: add this node's hits to itself and every distinct ancestor frame
      const seen = new Set();
      let cur = n.id;
      while (cur !== undefined) {
        const kk = keyOf(byId.get(cur));
        if (!seen.has(kk)) { seen.add(kk); incl.set(kk, (incl.get(kk) || 0) + n.hitCount * dt); }
        cur = parent.get(cur);
      }
    });
    const top = (m, appOnly) => [...m.entries()].filter(([k]) => !appOnly || (!k.includes('node_modules') && !k.includes('(native)') && /\.js:\d+$/.test(k) && !k.includes('__tests__')))
      .sort((a, b) => b[1] - a[1]).slice(0, 12).map(([k, v]) => `${v.toFixed(0)}ms ${k}`);
    const row = { label, status: r.status, ms, selfAll: top(self, false), selfApp: top(self, true), inclApp: top(incl, true) };
    out.push(row);
    console.log(`HOT ${JSON.stringify(row, null, 1)}`); // eslint-disable-line no-console
  };

  test('cpu hotspots at factory volume', async () => {
    await T.base();
    await seed({ scale: SCALE });
    const { A } = T.ctx;
    const C = (n) => mongoose.connection.db.collection(n);
    const mrStatus = await C('materialrequisitions').aggregate([{ $group: { _id: '$mrStatus', n: { $sum: 1 } } }]).toArray();
    console.log(`HOT-MRSTATUS ${JSON.stringify(mrStatus)}`); // eslint-disable-line no-console
    const MR = '/inventory/material-requisition';
    const poRecv = await C('purchaseorders').findOne({ poStatus: 'received' }, { sort: { _id: -1 } });
    const mrId = String(poRecv.materialRequisition || poRecv.materialRequisitions?.[0]);
    const extra = (process.env.PERF_HOT || '').split(',').filter(Boolean);
    const calls = {
      rfqAll: () => A.get('/inventory/rfq', { limit: 20 }),
      rfqWaiting: () => A.get('/inventory/rfq', { limit: 20, rfqStatus: 'waiting_for_rfq' }),
      readyForRfq: () => A.get('/inventory/rfq/ready-for-rfq', { limit: 20 }),
      mrList: () => A.get(MR, { limit: 20 }),
      reviewAll: () => A.get(`${MR}/review-queue`, { reviewStatus: 'all', limit: 20 }),
      mrRfqPlan: () => A.get(`${MR}/${mrId}/rfq-plan`),
      ledger: () => A.get('/inventory/transaction', { limit: 50 }),
      reconcile: () => A.get('/inventory/stock/reconcile'),
      agingAsOf: () => A.get('/inventory/reports/stock-aging', { limit: 50, asOf: T.day(-200) }),
      summaryAsOf: () => A.get('/inventory/reports/stock-summary', { groupBy: 'item', limit: 50, asOf: T.day(-200) }),
      stockItems: () => A.get('/inventory/stock/items', { limit: 20 }),
      dashboard: () => A.get('/inventory/dashboard'),
    };
    const which = extra.length ? extra : Object.keys(calls);
    for (const k of which) await profile(k, calls[k]); // eslint-disable-line no-restricted-syntax, no-await-in-loop
  });
}
