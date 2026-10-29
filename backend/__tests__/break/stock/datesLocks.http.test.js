/**
 * BREAK: dates, the period lock (stock_posting_locked_before) and back-dated postings. Every attack asserts the
 * CORRECT behaviour; a failing test is a weakness. India dates only.
 */
const h = require('./_helpers');

const { ctx, day, opening, rowOf, qtyOf, chainOf, issueDraft, expectConsistent, lock, api, makeUser, fx, r2, ledger } = h;
h.setup();

beforeAll(async () => { await fx.setting('stock_posting_locked_before', '', 'stock'); ledger.clearLockCache(); });

describe('4. dates and locks', () => {
  test('4.1 future dates are refused on every stock document (tomorrow in India, also as an instant just after midnight IST)', async () => {
    const row = await opening({ itemName: 'Date ink', quantity: 10, batch: 'DT1' });
    const tomorrow = day(1);
    const justAfterMidnight = `${day(1)}T00:30:00+05:30`;
    for (const when of [tomorrow, justAfterMidnight]) {
      /* eslint-disable no-await-in-loop */
      const issue = await ctx.A.post('/inventory/material-issue', { issueDate: when, issuedTo: ctx.store.id, items: [{ itemType: 'other', itemName: 'Date ink', issuedQty: 1, unit: 'Kg' }] });
      const move = await h.transferDraft({ fromLocation: String(ctx.bin._id), toLocation: String(ctx.bin2._id), transferDate: when, items: [{ inventoryStock: String(row._id), quantity: 1 }] });
      const adj = await ctx.A.post('/inventory/adjustments', { adjustmentType: 'decrease', adjustmentDate: when, reasonCode: 'damaged', items: [{ itemType: 'other', itemName: 'Date ink', inventoryStock: String(row._id), unit: 'Kg', adjustmentQty: -1 }] });
      const audit = await ctx.A.post('/inventory/audits', { auditTitle: 'Future count', auditDate: when, locations: [String(ctx.bin._id)] });
      /* eslint-enable no-await-in-loop */
      expect({ when, issue: issue.status, move: move.status, adj: adj.status, audit: audit.status }).toEqual({ when, issue: 400, move: 400, adj: 400, audit: 400 });
    }
    const po = await h.sentPo({ itemName: 'Date sheet', quantity: 5 });
    const grn = await ctx.A.post('/inventory/grn', { purchaseOrder: po._id, receiptDate: tomorrow, items: [{ poItemIndex: 0, receivedQty: 5, storageLocation: String(ctx.bin._id) }] });
    expect(grn.status).toBe(400);
  });

  test('4.2 a return from the floor cannot be dated in the future either', async () => {
    await opening({ itemName: 'Date board', quantity: 10, batch: 'DT2' });
    const d = await issueDraft({ items: [{ itemType: 'other', itemName: 'Date board', issuedQty: 4, unit: 'Kg' }] });
    await ctx.A.ok.post(`/inventory/material-issue/${d._id}/issue`);
    const res = await ctx.A.post(`/inventory/material-issue/${d._id}/return`, { returnDate: day(5), returnReason: 'next week', items: [{ itemIndex: 0, returnedQty: 1 }] });
    expect(res.status).toBe(400);
  });

  test('4.2b a return dated an earlier day posts on that day (ledger date, period lock), never before the issue', async () => {
    const perms = ['materialIssue_read', 'materialIssue_create', 'materialIssue_update', 'materialIssue_issue', 'inventoryStock_read'];
    const clerkUser = await makeUser({ name: 'ReturnClerk', permissions: perms });
    const clerk = api(clerkUser);
    const row = await opening({ itemName: 'Date reel', quantity: 10, batch: 'DT2B', date: day(-9) });
    const d = await issueDraft({ issueDate: day(-4), items: [{ itemType: 'other', itemName: 'Date reel', issuedQty: 6, unit: 'Kg' }] });
    await ctx.A.ok.post(`/inventory/material-issue/${d._id}/issue`);
    // Before the issue date: refused
    const early = await ctx.A.post(`/inventory/material-issue/${d._id}/return`, { returnDate: day(-5), returnReason: 'before it was issued', items: [{ itemIndex: 0, returnedQty: 1 }] });
    expect(early.status).toBe(400);
    // Two days ago: booked at the end of that India day, the chain stays right
    await ctx.A.ok.post(`/inventory/material-issue/${d._id}/return`, { returnDate: day(-2), returnReason: 'left over', items: [{ itemIndex: 0, returnedQty: 2 }] });
    const ret = (await h.ledgerRows(d._id)).find((r) => /:return-0:/.test(String(r.idempotencyKey)));
    expect(new Date(ret.transactionDate).toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' })).toBe(day(-2));
    expect(await qtyOf(row._id)).toBe(6);
    expect((await chainOf(row._id)).problems).toEqual([]);
    // Under the period lock a clerk without stock_backdate cannot date a return before it
    await lock(day(-1));
    const locked = await clerk.post(`/inventory/material-issue/${d._id}/return`, { returnDate: day(-2), returnReason: 'late paperwork', items: [{ itemIndex: 0, returnedQty: 1 }] });
    expect([locked.status, /are locked/.test(locked.body.message)]).toEqual([400, true]);
    expect((await clerk.post(`/inventory/material-issue/${d._id}/return`, { returnDate: day(0), returnReason: 'today', items: [{ itemIndex: 0, returnedQty: 1 }] })).status).toBe(200);
    await lock('');
    expect(await qtyOf(row._id)).toBe(7);
    await expectConsistent('4.2b');
  });

  test('4.3 the period lock refuses a back-dated ADJUSTMENT for a user without stock_backdate and allows it with the right', async () => {
    const perms = ['stockAdjustment_read', 'stockAdjustment_create', 'stockAdjustment_update', 'stockAdjustment_post', 'inventoryStock_read'];
    const clerk = api(await makeUser({ name: 'AdjClerk', permissions: perms }));
    const boss = api(await makeUser({ name: 'AdjBoss', permissions: [...perms, 'stock_backdate'] }));
    const row = await opening({ itemName: 'Date glue', quantity: 10, batch: 'DT3', date: day(-5) });
    await lock(day(0));
    const body = { adjustmentType: 'decrease', adjustmentDate: day(-1), reasonCode: 'damaged', reasonDescription: 'spilt yesterday', items: [{ itemType: 'other', itemName: 'Date glue', inventoryStock: String(row._id), location: String(ctx.bin._id), batchNumber: 'DT3', unit: 'Kg', adjustmentQty: -2 }] };
    const a1 = await clerk.ok.post('/inventory/adjustments', body);
    await clerk.ok.post(`/inventory/adjustments/${a1._id}/submit`);
    const refused = await clerk.post(`/inventory/adjustments/${a1._id}/post`);
    expect(refused.status).toBe(400);
    expect(refused.body.message).toMatch(/are locked/);
    expect(await qtyOf(row._id)).toBe(10);
    expect((await clerk.ok.get(`/inventory/adjustments/${a1._id}`)).adjustmentStatus).toBe('approved');
    expect((await boss.post(`/inventory/adjustments/${a1._id}/post`)).status).toBe(200);
    expect(await qtyOf(row._id)).toBe(8);
    await lock('');
    await expectConsistent('4.3');
  });

  test('4.4 the lock: an issue and a transfer dated the lock day itself go through; the day before does not', async () => {
    const perms = ['materialIssue_read', 'materialIssue_create', 'materialIssue_update', 'materialIssue_issue', 'stockTransfer_read', 'stockTransfer_create', 'stockTransfer_update', 'stockTransfer_post', 'inventoryStock_read'];
    const clerkUser = await makeUser({ name: 'LockClerk', permissions: perms });
    const clerk = api(clerkUser);
    const row = await opening({ itemName: 'Date tape', quantity: 10, batch: 'DT4', date: day(-10) });
    await lock(day(-2));
    const onLockDay = await clerk.ok.post('/inventory/material-issue', { issueDate: day(-2), issuedTo: clerkUser.id, items: [{ itemType: 'other', itemName: 'Date tape', issuedQty: 1, unit: 'Kg' }] });
    expect((await clerk.post(`/inventory/material-issue/${onLockDay._id}/issue`)).status).toBe(200);
    const before = await clerk.ok.post('/inventory/material-issue', { issueDate: day(-3), issuedTo: clerkUser.id, items: [{ itemType: 'other', itemName: 'Date tape', issuedQty: 1, unit: 'Kg' }] });
    const r = await clerk.post(`/inventory/material-issue/${before._id}/issue`);
    expect([r.status, /are locked/.test(r.body.message)]).toEqual([400, true]);
    const t = await clerk.ok.post('/inventory/stock-transfers', { purpose: 'transfer', fromLocation: String(ctx.bin._id), toLocation: String(ctx.bin2._id), transferDate: day(-3), items: [{ inventoryStock: String(row._id), quantity: 1 }] });
    expect((await clerk.post(`/inventory/stock-transfers/${t._id}/submit`)).status).toBe(400);
    expect(await qtyOf(row._id)).toBe(9);
    await lock('');
  });

  test('4.5 back-dated postings in between older and newer rows: every lot keeps a correct running balance chain', async () => {
    const lot = await opening({ itemName: 'Date chain', quantity: 100, rate: 10, batch: 'CH', date: day(-10) });
    // day -2: 30 out; today: 20 in
    const out2 = await issueDraft({ issueDate: day(-2), items: [{ itemType: 'other', itemName: 'Date chain', issuedQty: 30, unit: 'Kg' }] });
    await ctx.A.ok.post(`/inventory/material-issue/${out2._id}/issue`);
    await opening({ itemName: 'Date chain', quantity: 20, rate: 10, batch: 'CH' });
    // back-dated: +10 on day -5, -50 on day -4, 5 moved to bin 2 on day -3
    await opening({ itemName: 'Date chain', quantity: 10, rate: 10, batch: 'CH', date: day(-5) });
    const out4 = await issueDraft({ issueDate: day(-4), items: [{ itemType: 'other', itemName: 'Date chain', issuedQty: 50, unit: 'Kg' }] });
    await ctx.A.ok.post(`/inventory/material-issue/${out4._id}/issue`);
    const { res: moved } = await h.transfer({ fromLocation: String(ctx.bin._id), toLocation: String(ctx.bin2._id), transferDate: day(-3), items: [{ inventoryStock: String(lot._id), quantity: 5 }] });
    expect(moved.status).toBe(200);
    // A back-dated outflow now too big for day -3 onward is refused (lowest after day -3 is 25)
    const tooBig = await issueDraft({ issueDate: day(-3), items: [{ itemType: 'other', itemName: 'Date chain', issuedQty: 26, unit: 'Kg', inventoryStock: String(lot._id) }] });
    expect((await ctx.A.post(`/inventory/material-issue/${tooBig._id}/issue`)).status).toBe(400);
    const a = await chainOf(lot._id);
    const b = await chainOf((await rowOf('Date chain', ctx.bin2._id, 'CH'))._id);
    expect({ a: a.problems, b: b.problems }).toEqual({ a: [], b: [] });
    expect([a.final, a.stored, b.final, b.stored]).toEqual([45, 45, 5, 5]);
    await expectConsistent('4.5');
  });

  test('4.6 the as-on Stock Summary at past days equals the hand-worked figures', async () => {
    // Uses the "Date chain" item from 4.5: +100 d-10, +10 d-5, -50 d-4, (5 moved d-3, same item), -30 d-2, +20 today
    const at = async (n) => {
      const res = await ctx.A.ok.get('/inventory/reports/stock-summary', { groupBy: 'item', asOf: day(n), limit: 100 });
      const line = (res.data || []).find((x) => x.itemName === 'Date chain');
      return line ? r2(line.totalQuantity) : 0;
    };
    expect({ d11: await at(-11), d6: await at(-6), d5: await at(-5), d4: await at(-4), d3: await at(-3), d2: await at(-2), d0: await at(0) })
      .toEqual({ d11: 0, d6: 100, d5: 110, d4: 60, d3: 60, d2: 30, d0: 50 });
  });

  test('4.7 a back-dated adjustment decrease that would make a later point negative is refused', async () => {
    const row = await opening({ itemName: 'Date film', quantity: 10, batch: 'DT7', date: day(-6) });
    const d = await issueDraft({ items: [{ itemType: 'other', itemName: 'Date film', issuedQty: 8, unit: 'Kg' }] });
    await ctx.A.ok.post(`/inventory/material-issue/${d._id}/issue`);
    const { res } = await h.postAdjustment({ adjustmentType: 'decrease', adjustmentDate: day(-3), items: [{ itemType: 'other', itemName: 'Date film', inventoryStock: String(row._id), location: String(ctx.bin._id), batchNumber: 'DT7', unit: 'Kg', adjustmentQty: -5 }] });
    expect(res.status).toBe(400);
    expect(await qtyOf(row._id)).toBe(2);
    expect((await chainOf(row._id)).problems).toEqual([]);
    await expectConsistent('4.7');
  });

  test('4.8 a cancel of a back-dated document posts its reversal today and keeps the chain', async () => {
    const row = await opening({ itemName: 'Date roll', quantity: 20, batch: 'DT8', date: day(-8) });
    const d = await issueDraft({ issueDate: day(-4), items: [{ itemType: 'other', itemName: 'Date roll', issuedQty: 5, unit: 'Kg' }] });
    await ctx.A.ok.post(`/inventory/material-issue/${d._id}/issue`);
    await ctx.A.ok.post(`/inventory/material-issue/${d._id}/cancel`, { reason: 'wrong job card' });
    const rows = (await h.ledgerRows(d._id));
    const rev = rows.find((r) => r.reversalOf);
    expect(h.mongoose.Types.ObjectId.isValid(String(rev._id))).toBe(true);
    expect(new Date(rev.transactionDate).toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' })).toBe(day(0));
    expect((await chainOf(row._id)).problems).toEqual([]);
    expect(await qtyOf(row._id)).toBe(20);
  });
});
