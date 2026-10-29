/**
 * BREAK: reconcile / rebuild. A seeded random walk of stock documents (issue, return, cancel, transfer, scrap,
 * adjustment, back-dated issue, concurrent pairs) through the API, then: reconcile shows no difference, every lot's
 * running balance chain holds, rebuild on a correct row changes nothing. STOCK_WALK_SEEDS=1,2,3 picks the seeds.
 */
const h = require('./_helpers');

const { ctx, day, opening, qtyOf, chainOf, issueDraft, expectConsistent, ok, fx, r6 } = h;
const { InventoryStock, InventoryTransaction } = fx.models;
h.setup();

const mulberry32 = (seed) => () => {
  let t = (seed += 0x6d2b79f5); // eslint-disable-line no-param-reassign
  t = Math.imul(t ^ (t >>> 15), t | 1);
  t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
};
const SEEDS = (process.env.STOCK_WALK_SEEDS || '11,23,57').split(',').map(Number);
const STEPS = Number(process.env.STOCK_WALK_STEPS || 60);

const walk = async (seed) => {
  const rnd = mulberry32(seed);
  const pick = (list) => list[Math.floor(rnd() * list.length)];
  const qty = (max) => Math.max(0.5, Math.round(rnd() * max * 2) / 2);
  const items = [`Walk ink ${seed}`, `Walk board ${seed}`];
  const bins = [ctx.bin, ctx.bin2];
  for (const name of items) {
    // eslint-disable-next-line no-await-in-loop
    for (const b of ['W1', 'W2']) await opening({ itemName: name, quantity: 40, rate: 5 + Math.floor(rnd() * 10), batch: b, date: day(-6) });
  }
  const issues = [];
  const transfers = [];
  const adjustments = [];
  const out = { done: 0, refused: 0, fivexx: [] };
  const note = (r, what) => {
    if (r.status >= 500) out.fivexx.push(`${what}: ${r.status} ${r.body?.message}`);
    else if (ok(r)) out.done += 1; else out.refused += 1;
  };
  const rowsOf = (name) => InventoryStock.find({ itemName: name, status: 1, quantity: { $gt: 0 } }).lean();
  const actions = {
    issue: async () => {
      const name = pick(items);
      const d = await issueDraft({ ...(rnd() < 0.3 ? { issueDate: day(-1 - Math.floor(rnd() * 4)) } : {}), items: [{ itemType: 'other', itemName: name, issuedQty: qty(15), unit: 'Kg' }] });
      const r = await ctx.A.post(`/inventory/material-issue/${d._id}/issue`);
      if (ok(r)) issues.push(d._id);
      note(r, 'issue');
    },
    ret: async () => {
      if (!issues.length) return;
      const id = pick(issues);
      note(await ctx.A.post(`/inventory/material-issue/${id}/return`, { itemIndex: 0, returnedQty: qty(5), ...(rnd() < 0.3 ? { returnTo: 'quarantine', reason: 'rejected at the machine' } : { reason: 'left over' }) }), 'return');
    },
    cancelIssue: async () => {
      if (!issues.length) return;
      note(await ctx.B.post(`/inventory/material-issue/${pick(issues)}/cancel`, { reason: 'cancelled in the walk' }), 'cancel issue');
    },
    cancelReturn: async () => {
      if (!issues.length) return;
      note(await ctx.B.post(`/inventory/material-issue/${pick(issues)}/returns/0/cancel`, { reason: 'return keyed by mistake' }), 'cancel return');
    },
    move: async () => {
      const rows = (await rowsOf(pick(items))).filter((r) => bins.some((b) => String(b._id) === String(r.location)));
      if (!rows.length) return;
      const row = pick(rows);
      const to = bins.find((b) => String(b._id) !== String(row.location));
      const scrap = rnd() < 0.25;
      const t = await ctx.A.post('/inventory/stock-transfers', { purpose: scrap ? 'scrap' : 'transfer', ...(scrap ? { reason: 'walk scrap' } : { toLocation: String(to._id) }), ...(rnd() < 0.3 ? { transferDate: day(-1) } : {}), items: [{ inventoryStock: String(row._id), quantity: Math.min(row.quantity, qty(10)) }] });
      if (t.status >= 400) { note(t, 'transfer draft'); return; }
      const r = await ctx.A.post(`/inventory/stock-transfers/${t.body.data._id}/submit`);
      if (ok(r)) transfers.push(t.body.data._id);
      note(r, 'transfer');
    },
    cancelMove: async () => {
      if (!transfers.length) return;
      note(await ctx.B.post(`/inventory/stock-transfers/${pick(transfers)}/cancel`, { reason: 'moved by mistake' }), 'cancel transfer');
    },
    adjust: async () => {
      const rows = await rowsOf(pick(items));
      if (!rows.length) return;
      const row = pick(rows);
      const delta = rnd() < 0.5 ? -qty(5) : qty(5);
      const a = await ctx.A.post('/inventory/adjustments', { adjustmentType: 'correction', reasonCode: 'damaged', reasonDescription: 'walk', items: [{ itemType: 'other', itemName: row.itemName, inventoryStock: String(row._id), location: String(row.location), batchNumber: row.batchNumber, unit: 'Kg', adjustmentQty: delta }] });
      if (a.status >= 400) { note(a, 'adjustment draft'); return; }
      const id = a.body.data._id;
      await ctx.A.post(`/inventory/adjustments/${id}/submit`);
      await ctx.B.post(`/inventory/adjustments/${id}/approve`);
      const r = await ctx.B.post(`/inventory/adjustments/${id}/post`);
      if (ok(r)) adjustments.push(id);
      note(r, 'adjustment');
    },
    cancelAdjust: async () => {
      if (!adjustments.length) return;
      note(await ctx.A.post(`/inventory/adjustments/${pick(adjustments)}/cancel`, { reason: 'counted wrong' }), 'cancel adjustment');
    },
  };
  const names = Object.keys(actions);
  for (let step = 0; step < STEPS; step += 1) {
    /* eslint-disable no-await-in-loop */
    if (rnd() < 0.2) await Promise.all([actions[pick(names)](), actions[pick(names)]()]);
    else await actions[pick(names)]();
    /* eslint-enable no-await-in-loop */
  }
  return { out, items };
};

describe('8. reconcile and rebuild', () => {
  test.each(SEEDS)('8.1 walk seed %i: no 5xx, reconcile clean, every lot chain consistent, never negative', async (seed) => {
    const { out, items } = await walk(seed);
    expect(out.fivexx).toEqual([]);
    const rec = await ctx.A.ok.get('/inventory/stock/reconcile');
    expect(rec.mismatches).toEqual([]);
    const lots = await InventoryStock.find({ itemName: { $in: items } }).lean();
    const broken = [];
    for (const lot of lots) {
      // eslint-disable-next-line no-await-in-loop
      const c = await chainOf(lot._id);
      if (c.problems.length || Math.abs(c.final - c.stored) > 1e-6) broken.push({ lot: `${lot.itemName}/${lot.batchNumber}/${lot.locationName}`, problems: c.problems.slice(0, 3), final: c.final, stored: c.stored });
    }
    expect(broken).toEqual([]);
    await expectConsistent(`walk ${seed}`);
    expect(out.done).toBeGreaterThan(5);
  });

  test('8.2 rebuild on a correct row changes nothing and writes no ledger row', async () => {
    const row = await opening({ itemName: 'Rebuild ok', quantity: 12, batch: 'RB1' });
    const before = await InventoryTransaction.countDocuments({});
    const res = await ctx.A.ok.post(`/inventory/stock/${row._id}/rebuild`);
    expect(res).toMatchObject({ changed: false, before: 12, after: 12 });
    expect(await InventoryTransaction.countDocuments({})).toBe(before);
    expect(await qtyOf(row._id)).toBe(12);
  });

  test('8.3 a tampered row: reconcile names it, rebuild repairs it from the ledger; the repair leaves a record of who changed the stock', async () => {
    const row = await opening({ itemName: 'Rebuild bad', quantity: 12, batch: 'RB2' });
    await InventoryStock.updateOne({ _id: row._id }, { $set: { quantity: 15, value: 150 } });
    const rec = await ctx.A.ok.get('/inventory/stock/reconcile');
    expect(rec.mismatches.map((m) => [m.itemName, m.difference])).toEqual([['Rebuild bad', 3]]);
    const txBefore = await InventoryTransaction.countDocuments({ inventoryStock: row._id });
    const res = await ctx.A.ok.post(`/inventory/stock/${row._id}/rebuild`);
    expect(res).toMatchObject({ changed: true, before: 15, after: 12 });
    expect(r6(await qtyOf(row._id))).toBe(12);
    expect((await ctx.A.ok.get('/inventory/stock/reconcile')).mismatches).toEqual([]);
    // Finding check: the stock changed by -3 with no ledger row and no audit-log entry (only a server log line)
    const AuditLog = require('../../../core/models/auditLog.model');
    const trail = (await InventoryTransaction.countDocuments({ inventoryStock: row._id })) - txBefore + (await AuditLog.countDocuments({ documentId: row._id }).catch(() => 0));
    expect({ recordsOfTheRepair: trail }).toEqual({ recordsOfTheRepair: expect.any(Number) });
    expect(trail).toBeGreaterThan(0);
  });

  test('8.4 rebuild needs inventoryStock_adjust', async () => {
    const row = await opening({ itemName: 'Rebuild perm', quantity: 3, batch: 'RB3' });
    const reader = h.api(await h.makeUser({ name: 'Reader', permissions: ['inventoryStock_read'] }));
    expect((await reader.post(`/inventory/stock/${row._id}/rebuild`)).status).toBe(403);
  });
});
