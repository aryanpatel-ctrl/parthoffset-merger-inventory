/* PERF probe (opt-in): runs each template chain once and prints what it wrote */
if (process.env.PERF !== '1') { test.skip('perf probe (set PERF=1)', () => {}); } else {
  const mongoose = require('mongoose');
  const db = require('../helpers/db');
  const T = require('./templates');
  beforeAll(db.connect);
  afterAll(db.disconnect);
  jest.setTimeout(30 * 60 * 1000);
  const counts = async () => Object.fromEntries(await Promise.all((await mongoose.connection.db.collections()).map(async (c) => [c.collectionName, await c.countDocuments()])));
  test('probe', async () => {
    await T.base();
    for (const t of T.TEMPLATES) {
      const before = await counts();
      try { await t.run(); } catch (e) { console.log('FAIL', t.name, e.message); continue; }
      const after = await counts();
      const diff = Object.fromEntries(Object.entries(after).filter(([k, v]) => v !== (before[k] || 0)).map(([k, v]) => [k, v - (before[k] || 0)]));
      console.log(t.name, JSON.stringify(diff));
    }
    const c = mongoose.connection.db;
    console.log('COUNTERS', JSON.stringify(await c.collection('counters').find().toArray()));
    console.log('AUDIT', JSON.stringify(await c.collection('auditlogs').find().limit(2).toArray()));
    console.log('LOCKS', JSON.stringify(await c.collection('inventorylocks').find().limit(3).toArray()));
    console.log('TXN', JSON.stringify(await c.collection('inventorytransactions').find().limit(1).toArray()));
    for (const n of ['materialrequisitions','vendorrfqs','vendorquotes','quotationreviews','purchaseorders','grns','inventorystocks','materialissues','stocktransfers']) { const d = await c.collection(n).find().sort({_id:-1}).limit(1).toArray(); console.log('SIZE', n, JSON.stringify(d[0]||{}).length); }
  });
}
