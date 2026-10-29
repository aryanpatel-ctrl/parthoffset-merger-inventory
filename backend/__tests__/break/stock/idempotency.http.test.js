/**
 * BREAK: double posting. The same action fired several times at once must post exactly one row set, and a reversal
 * must never be posted twice. Every attack asserts the CORRECT behaviour; a failing test is a weakness.
 */
const h = require('./_helpers');

const { ctx, opening, qtyOf, ledgerRows, chainOf, issueDraft, expectConsistent, ok, rowOf, ledger, withTransaction } = h;
h.setup();

const fire = (n, fn) => Promise.all(Array.from({ length: n }, (_, i) => fn(i)));
const wins = (results) => results.filter(ok).length;
const no5xx = (results) => results.forEach((r) => expect(r.status).toBeLessThan(500));
const originals = (rows) => rows.filter((r) => !r.reversalOf);
const reversals = (rows) => rows.filter((r) => r.reversalOf);
const eachReversedOnce = (rows) => {
  const count = new Map();
  reversals(rows).forEach((r) => count.set(String(r.reversalOf), (count.get(String(r.reversalOf)) || 0) + 1));
  return [...count.values()].every((c) => c === 1) && count.size === originals(rows).length;
};

describe('3. double posting', () => {
  test('3.1 one issue confirmed 4 times at once: one ledger row set; cancelled 4 times at once: one reversal each', async () => {
    const row = await opening({ itemName: 'Dup ink', quantity: 10, batch: 'D1' });
    const d = await issueDraft({ items: [{ itemType: 'other', itemName: 'Dup ink', issuedQty: 3, unit: 'Kg' }] });
    const confirms = await fire(4, (i) => (i % 2 ? ctx.A : ctx.B).post(`/inventory/material-issue/${d._id}/issue`));
    no5xx(confirms);
    expect(wins(confirms)).toBe(1);
    expect(await ledgerRows(d._id)).toHaveLength(1);
    expect(await qtyOf(row._id)).toBe(7);
    const cancels = await fire(4, (i) => (i % 2 ? ctx.A : ctx.B).post(`/inventory/material-issue/${d._id}/cancel`, { reason: 'double click storm' }));
    no5xx(cancels);
    expect(wins(cancels)).toBe(1);
    const rows = await ledgerRows(d._id);
    expect(rows).toHaveLength(2);
    expect(eachReversedOnce(rows)).toBe(true);
    expect(await qtyOf(row._id)).toBe(10);
    expect((await chainOf(row._id)).problems).toEqual([]);
    await expectConsistent('3.1');
  });

  test('3.2 one transfer submitted 4 times at once: two rows; cancelled 4 times: two reversals', async () => {
    const row = await opening({ itemName: 'Dup board', quantity: 10, batch: 'D2' });
    const t = await ctx.A.ok.post('/inventory/stock-transfers', { purpose: 'transfer', fromLocation: String(ctx.bin._id), toLocation: String(ctx.bin2._id), items: [{ inventoryStock: String(row._id), quantity: 4 }] });
    const subs = await fire(4, () => ctx.A.post(`/inventory/stock-transfers/${t._id}/submit`));
    no5xx(subs);
    expect(wins(subs)).toBe(1);
    expect(await ledgerRows(t._id)).toHaveLength(2);
    expect([await qtyOf(row._id), (await rowOf('Dup board', ctx.bin2._id, 'D2')).quantity]).toEqual([6, 4]);
    const cancels = await fire(4, () => ctx.B.post(`/inventory/stock-transfers/${t._id}/cancel`, { reason: 'moved by mistake' }));
    no5xx(cancels);
    expect(wins(cancels)).toBe(1);
    expect(eachReversedOnce(await ledgerRows(t._id))).toBe(true);
    expect([await qtyOf(row._id), (await rowOf('Dup board', ctx.bin2._id, 'D2')).quantity]).toEqual([10, 0]);
    await expectConsistent('3.2');
  });

  test('3.3 one adjustment posted 4 times at once: one row; cancelled 4 times: one reversal', async () => {
    const row = await opening({ itemName: 'Dup glue', quantity: 10, batch: 'D3' });
    const adj = await h.adjustment({ adjustmentType: 'decrease', items: [{ itemType: 'other', itemName: 'Dup glue', inventoryStock: String(row._id), location: String(ctx.bin._id), batchNumber: 'D3', unit: 'Kg', adjustmentQty: -2 }] });
    const posts = await fire(4, (i) => (i % 2 ? ctx.A : ctx.B).post(`/inventory/adjustments/${adj._id}/post`));
    no5xx(posts);
    expect(wins(posts)).toBe(1);
    expect(await ledgerRows(adj._id)).toHaveLength(1);
    expect(await qtyOf(row._id)).toBe(8);
    const cancels = await fire(4, () => ctx.A.post(`/inventory/adjustments/${adj._id}/cancel`, { reason: 'counted wrong' }));
    no5xx(cancels);
    expect(wins(cancels)).toBe(1);
    expect(eachReversedOnce(await ledgerRows(adj._id))).toBe(true);
    expect(await qtyOf(row._id)).toBe(10);
    await expectConsistent('3.3');
  });

  test('3.4 approve and post of a pending adjustment at the same moment: posted at most once, never posted unapproved', async () => {
    await h.fx.setting('adjustment_approval_threshold', 10, 'stock');
    const row = await opening({ itemName: 'Dup film', quantity: 100, rate: 10, batch: 'D4' });
    const adj = await ctx.A.ok.post('/inventory/adjustments', { adjustmentType: 'decrease', reasonCode: 'damaged', reasonDescription: 'roll torn', items: [{ itemType: 'other', itemName: 'Dup film', inventoryStock: String(row._id), location: String(ctx.bin._id), batchNumber: 'D4', unit: 'Kg', adjustmentQty: -5 }] });
    const sub = await ctx.A.ok.post(`/inventory/adjustments/${adj._id}/submit`);
    expect(sub.adjustmentStatus).toBe('pending_approval');
    const [approve, post] = await Promise.all([ctx.B.post(`/inventory/adjustments/${adj._id}/approve`), ctx.B.post(`/inventory/adjustments/${adj._id}/post`)]);
    no5xx([approve, post]);
    const final = await ctx.A.ok.get(`/inventory/adjustments/${adj._id}`);
    const rows = await ledgerRows(adj._id);
    if (ok(post)) expect([final.adjustmentStatus, rows.length, !!final.approvedBy]).toEqual(['posted', 1, true]);
    else expect([final.adjustmentStatus, rows.length]).toEqual(['approved', 0]);
    await h.fx.setting('adjustment_approval_threshold', 10000, 'stock');
    await expectConsistent('3.4');
  });

  test('3.5 submit and cancel of one transfer draft at the same moment: the stock matches the final status', async () => {
    const row = await opening({ itemName: 'Dup roll', quantity: 10, batch: 'D5' });
    const t = await ctx.A.ok.post('/inventory/stock-transfers', { purpose: 'transfer', fromLocation: String(ctx.bin._id), toLocation: String(ctx.bin2._id), items: [{ inventoryStock: String(row._id), quantity: 10 }] });
    const both = await Promise.all([ctx.A.post(`/inventory/stock-transfers/${t._id}/submit`), ctx.B.post(`/inventory/stock-transfers/${t._id}/cancel`, { reason: 'not needed after all' })]);
    no5xx(both);
    const final = (await ctx.A.ok.get(`/inventory/stock-transfers/${t._id}`)).transferStatus;
    const rows = await ledgerRows(t._id);
    const net = rows.reduce((s, r) => s + (String(r.inventoryStock) === String(row._id) ? r.quantity : 0), 0);
    if (final === 'submitted') expect([await qtyOf(row._id), net]).toEqual([0, -10]);
    else expect([final, await qtyOf(row._id), net]).toEqual(['cancelled', 10, 0]);
    await expectConsistent('3.5');
  });

  test('3.6 a return and the cancel of the same issue at the same moment: never both', async () => {
    const row = await opening({ itemName: 'Dup plate', quantity: 10, batch: 'D6' });
    const d = await issueDraft({ items: [{ itemType: 'other', itemName: 'Dup plate', issuedQty: 6, unit: 'Kg' }] });
    await ctx.A.ok.post(`/inventory/material-issue/${d._id}/issue`);
    const [ret, cancel] = await Promise.all([
      ctx.A.post(`/inventory/material-issue/${d._id}/return`, { itemIndex: 0, returnedQty: 2, reason: 'left over' }),
      ctx.B.post(`/inventory/material-issue/${d._id}/cancel`, { reason: 'wrong job card' }),
    ]);
    no5xx([ret, cancel]);
    expect(ok(ret) && ok(cancel)).toBe(false);
    const issue = await ctx.A.ok.get(`/inventory/material-issue/${d._id}`);
    expect(await qtyOf(row._id)).toBe(issue.issueStatus === 'cancelled' ? 10 : 6);
    await expectConsistent('3.6');
  });

  test('3.7 one return cancelled 3 times at once: reversed once', async () => {
    const row = await opening({ itemName: 'Dup tin', quantity: 10, batch: 'D7' });
    const d = await issueDraft({ items: [{ itemType: 'other', itemName: 'Dup tin', issuedQty: 6, unit: 'Kg' }] });
    await ctx.A.ok.post(`/inventory/material-issue/${d._id}/issue`);
    await ctx.A.ok.post(`/inventory/material-issue/${d._id}/return`, { itemIndex: 0, returnedQty: 4, reason: 'left over' });
    const cancels = await fire(3, () => ctx.A.post(`/inventory/material-issue/${d._id}/returns/0/cancel`, { reason: 'keyed twice' }));
    no5xx(cancels);
    expect(wins(cancels)).toBe(1);
    expect(await qtyOf(row._id)).toBe(4);
    const rows = await ledgerRows(d._id);
    const returnRows = rows.filter((r) => /:return-0:/.test(String(r.idempotencyKey)));
    expect(returnRows).toHaveLength(1);
    expect(rows.filter((r) => String(r.reversalOf) === String(returnRows[0]._id))).toHaveLength(1);
    expect((await ctx.A.ok.get(`/inventory/material-issue/${d._id}`)).items[0].returnedQty).toBe(0);
    await expectConsistent('3.7');
  });

  test('3.8 reverseMovement called twice (service) reverses once; the same idempotency key posted at once posts once', async () => {
    const row = await opening({ itemName: 'Dup carton', quantity: 10, batch: 'D8' });
    const refId = new h.mongoose.Types.ObjectId();
    const post = () => withTransaction((s) => ledger.postStockMovement({ stockId: row._id, itemName: 'Dup carton', qty: -3, transactionType: 'issue', referenceType: 'Opening', referenceId: refId, idempotencyKey: `dup:${refId}`, userId: ctx.store._id }, s));
    const outs = await Promise.allSettled([post(), post(), post()]);
    outs.forEach((o) => { if (o.status === 'rejected') expect({ msg: String(o.reason.message).slice(0, 300), code: o.reason.code, labels: o.reason.errorLabels || o.reason.errorLabelSet, status: o.reason.statusCode }).toEqual(expect.objectContaining({ status: expect.any(Number) })); });
    expect(await ledgerRows(refId)).toHaveLength(1);
    expect(await qtyOf(row._id)).toBe(7);
    const rev = () => ledger.reverseMovement({ referenceType: 'Opening', referenceId: refId }, { reason: 'twice', userId: ctx.store._id });
    const [r1, r2] = await Promise.allSettled([rev(), rev()]);
    const reversed = [r1, r2].filter((r) => r.status === 'fulfilled').reduce((t, r) => t + r.value.reversed, 0);
    expect(reversed).toBe(1);
    expect(await qtyOf(row._id)).toBe(10);
    expect(eachReversedOnce(await ledgerRows(refId))).toBe(true);
    await expectConsistent('3.8');
  });

  test('3.10 the same form submission (clientRequestId) fired 3 times at once creates ONE material issue and ONE transfer; another id makes another', async () => {
    const MaterialIssue = h.mongoose.model('MaterialIssue');
    const StockTransfer = h.mongoose.model('StockTransfer');
    const row = await opening({ itemName: 'Dup click', quantity: 10, batch: 'D10' });
    const issueBody = { issueDate: h.day(0), issuedTo: ctx.store.id, clientRequestId: 'form-issue-1', items: [{ itemType: 'other', itemName: 'Dup click', issuedQty: 1, unit: 'Kg' }] };
    const issues = await fire(3, () => ctx.A.post('/inventory/material-issue', issueBody));
    no5xx(issues);
    issues.forEach((r) => expect(r.status).toBe(201));
    expect(new Set(issues.map((r) => String(r.body.data._id))).size).toBe(1);
    expect(await MaterialIssue.countDocuments({ clientRequestId: 'form-issue-1' })).toBe(1);
    // Later retry of the same submission: the same draft again; confirming it twice still posts once
    const again = await ctx.A.post('/inventory/material-issue', issueBody);
    expect([again.status, String(again.body.data._id)]).toEqual([201, String(issues[0].body.data._id)]);
    const confirms = await fire(2, () => ctx.A.post(`/inventory/material-issue/${issues[0].body.data._id}/issue`));
    expect(wins(confirms)).toBe(1);
    expect(await qtyOf(row._id)).toBe(9);
    // Another user with the same id is another submission
    const other = await ctx.B.post('/inventory/material-issue', issueBody);
    expect(other.status).toBe(201);
    expect(String(other.body.data._id)).not.toBe(String(issues[0].body.data._id));

    const moveBody = { purpose: 'transfer', fromLocation: String(ctx.bin._id), toLocation: String(ctx.bin2._id), clientRequestId: 'form-move-1', items: [{ inventoryStock: String(row._id), quantity: 2 }] };
    const moves = await fire(3, () => ctx.A.post('/inventory/stock-transfers', moveBody));
    no5xx(moves);
    moves.forEach((r) => expect(r.status).toBe(201));
    expect(new Set(moves.map((r) => String(r.body.data._id))).size).toBe(1);
    expect(await StockTransfer.countDocuments({ clientRequestId: 'form-move-1' })).toBe(1);
    const fresh = await ctx.A.post('/inventory/stock-transfers', { ...moveBody, clientRequestId: 'form-move-2' });
    expect(String(fresh.body.data._id)).not.toBe(String(moves[0].body.data._id));
    expect((await ctx.A.post('/inventory/stock-transfers', { ...moveBody, clientRequestId: 'x'.repeat(65) })).status).toBe(400);
  });

  test('3.9 three generate-adjustments of one audit at once: one adjustment', async () => {
    const shelf = await h.fx.location({ fullName: 'Dup count shelf' });
    await opening({ itemName: 'Dup count', quantity: 10, location: shelf });
    const audit = await ctx.A.ok.post('/inventory/audits', { auditTitle: 'Dup count', auditDate: h.day(0), locations: [String(shelf._id)] });
    await ctx.A.ok.post(`/inventory/audits/${audit._id}/initialize`);
    await ctx.A.ok.post(`/inventory/audits/${audit._id}/start`);
    await ctx.A.ok.post(`/inventory/audits/${audit._id}/count/0`, { physicalQty: 6 });
    await ctx.A.ok.post(`/inventory/audits/${audit._id}/submit`);
    await ctx.B.ok.post(`/inventory/audits/${audit._id}/complete`, { remarks: 'ok' });
    const runs = await fire(3, (i) => (i % 2 ? ctx.A : ctx.B).post(`/inventory/audits/${audit._id}/generate-adjustments`));
    no5xx(runs);
    expect(wins(runs)).toBe(1);
    expect(await h.fx.models.StockAdjustment.countDocuments({ inventoryAudit: audit._id })).toBe(1);
  });
});
