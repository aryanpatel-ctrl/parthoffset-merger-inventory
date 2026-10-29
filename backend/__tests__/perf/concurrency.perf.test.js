/**
 * PERF CONCURRENCY (opt-in): PERF=1 npx jest __tests__/perf/concurrency.perf.test.js --runInBand --forceExit
 * Hot single documents under parallel requests: the yearly ledger number Counter (every stock movement draws a
 * TXN number inside its transaction) and the per-item InventoryLock. K stock postings are run one after another,
 * then K at the same moment; for each: wall time, failures, and the server's transaction counters (started /
 * aborted / committed) - every abort is a write conflict the driver retried by re-running the whole document post.
 * In-memory replica set only. PERF_SCALE (default 0.1: contention does not depend on volume), PERF_K (default 8).
 */
if (process.env.PERF !== '1') {
  test.skip('perf concurrency (set PERF=1 to run)', () => {});
} else {
  const fs = require('fs');
  const mongoose = require('mongoose');
  const db = require('../helpers/db');
  const T = require('./templates');
  const { seed } = require('./seed');
  const Paper = require('../../modules/master/models/paper.model');

  const SCALE = Number(process.env.PERF_SCALE || 0.1);
  const K = Number(process.env.PERF_K || 8);
  const out = [];
  beforeAll(db.connect);
  afterAll(async () => {
    if (process.env.PERF_OUT) fs.writeFileSync(process.env.PERF_OUT, JSON.stringify(out, null, 1));
    await db.disconnect();
  });
  jest.setTimeout(60 * 60 * 1000);

  const txStats = async () => {
    const s = (await mongoose.connection.db.admin().command({ serverStatus: 1 })).transactions;
    return { started: Number(s.totalStarted), aborted: Number(s.totalAborted), committed: Number(s.totalCommitted) };
  };
  const now = () => Number(process.hrtime.bigint()) / 1e6;
  const okOf = (r) => r && r.status < 400 && r.body?.status !== false;

  /** Run the K acts sequentially, then (fresh setups) in parallel */
  const both = async (label, setup, act) => {
    for (const mode of ['sequential', 'parallel']) { // eslint-disable-line no-restricted-syntax
      const ctxs = [];
      for (let i = 0; i < K; i += 1) ctxs.push(await setup(i)); // eslint-disable-line no-await-in-loop
      const before = await txStats(); // eslint-disable-line no-await-in-loop
      const t0 = now();
      let res;
      if (mode === 'sequential') { res = []; for (const c of ctxs) res.push(await act(c)); } // eslint-disable-line no-restricted-syntax, no-await-in-loop
      else res = await Promise.all(ctxs.map(act)); // eslint-disable-line no-await-in-loop
      const ms = now() - t0;
      const after = await txStats(); // eslint-disable-line no-await-in-loop
      const fails = res.filter((r) => !okOf(r)).map((r) => `${r.status} ${String(r.body?.message || '').slice(0, 120)}`);
      const row = { label, mode, k: K, ms: +ms.toFixed(0), perDoc: +(ms / K).toFixed(0), failed: fails.length, fails: [...new Set(fails)].slice(0, 3), txStarted: after.started - before.started, txAborted: after.aborted - before.aborted, txCommitted: after.committed - before.committed };
      out.push(row);
      console.log(`CONC ${JSON.stringify(row)}`); // eslint-disable-line no-console
    }
  };

  test('hot counters and item locks under parallel posts', async () => {
    await T.base();
    await seed({ scale: SCALE });
    const { A } = T.ctx;
    const fresh = await Paper.insertMany(Array.from({ length: 400 }, (_, i) => ({ quality: `Conc Q${i}`, gsm: 100, mill: 'JK', sizeWidth: '20', sizeLength: '30', stockUom: 'Sheets', purchaseUoms: [{ uom: 'Sheets', conversionFactor: 1 }], hsnCode: '4802', status: 1 })));
    let fi = 0;
    const lines = (n) => Array.from({ length: n }, () => { const p = fresh[fi % fresh.length]; fi += 1; return { itemType: 'paper', item: String(p._id), itemModel: 'Paper', itemName: T.paperName(p), quantity: 1000, unit: 'Sheets', rate: 3, gstPercent: 12 }; });
    let b = 0;
    const grnInQc = async () => {
      const po = await A.ok.post('/inventory/purchase-order', { supplier: String(T.ctx.suppliers[0]._id), expectedDeliveryDate: T.day(5), modeOfTransport: 'road', items: lines(5) });
      const sent = await T.sendPo(po);
      const g = await A.ok.post('/inventory/grn', { purchaseOrder: String(sent._id), receiptDate: T.day(0), items: sent.items.map((l, i) => { b += 1; return { poItemIndex: i, receivedQty: l.quantity, storageLocation: String(T.ctx.bin._id), batchNumber: `CC${b}` }; }) });
      await A.ok.post(`/inventory/grn/${g._id}/submit-qc`);
      return g;
    };
    // 1) GRN posts of DIFFERENT items: only the yearly TXN counter (and the GRN/PO documents) are shared
    await both('GRN complete-qc + post, 5 lines, different items', grnInQc,
      (g) => A.post(`/inventory/grn/${g._id}/complete-qc`, { items: g.items.map((l, i) => ({ itemIndex: i, acceptedQty: l.receivedQty })) }));

    // Stock to issue: one more posted GRN per issue
    const C = (n) => mongoose.connection.db.collection(n);
    const issueOf = async (rows) => A.ok.post('/inventory/material-issue', { issueDate: T.day(0), issuedTo: T.ctx.userA.id, items: rows.map((r) => ({ itemType: 'paper', item: String(r.item), itemModel: 'Paper', itemName: r.itemName, issuedQty: 10, unit: 'Sheets' })) });
    // 2) Material issues of DIFFERENT items (2 lines each)
    await both('Material issue, 2 lines, different items', async () => {
      const g = await grnInQc();
      await A.ok.post(`/inventory/grn/${g._id}/complete-qc`, { items: g.items.map((l, i) => ({ itemIndex: i, acceptedQty: l.receivedQty })) });
      const rows = await C('inventorystocks').find({ batchNumber: { $in: g.items.slice(0, 2).map((l) => l.batchNumber) } }).toArray();
      return issueOf(rows);
    }, (mi) => A.post(`/inventory/material-issue/${mi._id}/issue`));
    // 3) Material issues of the SAME item (per-item InventoryLock), 1 line each
    const g = await grnInQc();
    await A.ok.post(`/inventory/grn/${g._id}/complete-qc`, { items: g.items.map((l, i) => ({ itemIndex: i, acceptedQty: l.receivedQty })) });
    const same = await C('inventorystocks').find({ batchNumber: g.items[0].batchNumber }).toArray();
    await both('Material issue, 1 line, SAME item', () => issueOf(same), (mi) => A.post(`/inventory/material-issue/${mi._id}/issue`));
  });
}
