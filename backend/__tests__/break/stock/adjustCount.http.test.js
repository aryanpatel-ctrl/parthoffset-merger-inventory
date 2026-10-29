/**
 * BREAK: stock adjustments (approval, posting, atomicity) and the physical count (inventory audit). Every attack
 * asserts the CORRECT behaviour; a failing test is a weakness.
 */
const h = require('./_helpers');

const { ctx, day, opening, qtyOf, ledgerRows, expectConsistent, api, makeUser, fx, issueDraft } = h;
h.setup();

const ADJ_PERMS = ['stockAdjustment_read', 'stockAdjustment_create', 'stockAdjustment_update', 'stockAdjustment_approve', 'stockAdjustment_post', 'inventoryStock_read'];
const AUDIT_PERMS = ['inventoryAudit_read', 'inventoryAudit_create', 'inventoryAudit_update', 'inventoryAudit_approve', 'inventoryStock_read', 'stockAdjustment_read', 'stockAdjustment_create', 'stockAdjustment_update'];
const line = (row, qty, extra = {}) => ({ itemType: 'other', itemName: row.itemName, inventoryStock: String(row._id), location: String(row.location), batchNumber: row.batchNumber, unit: 'Kg', adjustmentQty: qty, ...extra });
const threshold = (v) => fx.setting('adjustment_approval_threshold', v, 'stock');

const countAudit = async (shelf, who = ctx.A, title = 'Break count') => {
  const audit = await who.ok.post('/inventory/audits', { auditTitle: title, auditDate: day(0), auditType: 'spot', locations: [String(shelf._id)] });
  const init = await who.ok.post(`/inventory/audits/${audit._id}/initialize`);
  await who.ok.post(`/inventory/audits/${audit._id}/start`);
  return { id: audit._id, items: init.items };
};

describe('5a. stock adjustments', () => {
  test('5.1 segregation: an adjustment under the value threshold is approved by its own creator at submit (no second person)', async () => {
    await threshold(10000);
    const clerk = api(await makeUser({ name: 'SoloClerk', permissions: ADJ_PERMS }));
    const row = await opening({ itemName: 'Adj solo', quantity: 100, rate: 10, batch: 'S1' });
    const adj = await clerk.ok.post('/inventory/adjustments', { adjustmentType: 'decrease', reasonCode: 'damaged', reasonDescription: 'gone', items: [line(row, -99)] });
    const sub = await clerk.ok.post(`/inventory/adjustments/${adj._id}/submit`);
    // Correct (four-eyes) behaviour: someone other than the creator approves a stock write-off
    expect({ status: sub.adjustmentStatus, approvedBySomeoneElse: String(sub.approvedBy?._id || sub.approvedBy || '') !== String(sub.createdBy?._id || sub.createdBy) })
      .toEqual({ status: 'pending_approval', approvedBySomeoneElse: true });
  });

  test('5.2 a huge increase at rate 0 (new row) has value 0 and so needs no approval at all', async () => {
    await threshold(10000);
    const adj = await ctx.A.ok.post('/inventory/adjustments', { adjustmentType: 'increase', reasonCode: 'found', reasonDescription: 'found in the yard', items: [{ itemType: 'other', itemName: 'Adj free lunch', location: String(ctx.bin._id), batchNumber: 'FL', unit: 'Kg', adjustmentQty: 1000000, rate: 0 }] });
    expect({ totalValue: adj.totalValue, requiresApproval: adj.requiresApproval }).toEqual({ totalValue: 0, requiresApproval: true });
  });

  test('5.3 the creator approves his own adjustment only with stockAdjustment_approveOwn', async () => {
    await threshold(10);
    const plainUser = await makeUser({ name: 'NoOwn', permissions: ADJ_PERMS });
    const ownerUser = await makeUser({ name: 'WithOwn', permissions: [...ADJ_PERMS, 'stockAdjustment_approveOwn'] });
    const row = await opening({ itemName: 'Adj own', quantity: 100, rate: 10, batch: 'S3' });
    for (const [who, expected] of [[plainUser, 403], [ownerUser, 200]]) {
      const me = api(who);
      /* eslint-disable no-await-in-loop */
      const adj = await me.ok.post('/inventory/adjustments', { adjustmentType: 'decrease', reasonCode: 'damaged', reasonDescription: 'torn', items: [line(row, -5)] });
      expect((await me.ok.post(`/inventory/adjustments/${adj._id}/submit`)).adjustmentStatus).toBe('pending_approval');
      expect({ who: who.user.name, status: (await me.post(`/inventory/adjustments/${adj._id}/approve`)).status }).toEqual({ who: who.user.name, status: expected });
      /* eslint-enable no-await-in-loop */
    }
    await threshold(10000);
  });

  test('5.4 only an approved adjustment posts: draft, pending, rejected and cancelled are refused, nothing moves', async () => {
    await threshold(10);
    const row = await opening({ itemName: 'Adj states', quantity: 100, rate: 10, batch: 'S4' });
    const mk = () => ctx.A.ok.post('/inventory/adjustments', { adjustmentType: 'decrease', reasonCode: 'damaged', reasonDescription: 'x', items: [line(row, -5)] });
    const draft = await mk();
    const pending = await mk(); await ctx.A.ok.post(`/inventory/adjustments/${pending._id}/submit`);
    const rejected = await mk(); await ctx.A.ok.post(`/inventory/adjustments/${rejected._id}/submit`); await ctx.B.ok.post(`/inventory/adjustments/${rejected._id}/reject`, { reason: 'no proof' });
    const cancelled = await mk(); await ctx.A.ok.post(`/inventory/adjustments/${cancelled._id}/cancel`, { reason: 'not needed' });
    for (const a of [draft, pending, rejected, cancelled]) {
      // eslint-disable-next-line no-await-in-loop
      expect((await ctx.B.post(`/inventory/adjustments/${a._id}/post`)).status).toBe(400);
    }
    expect(await qtyOf(row._id)).toBe(100);
    await threshold(10000);
  });

  test('5.5 sign and rate rules: decrease with +, increase with −, negative rate are refused', async () => {
    const row = await opening({ itemName: 'Adj signs', quantity: 10, batch: 'S5' });
    const bad = [
      { adjustmentType: 'decrease', items: [line(row, 3)] },
      { adjustmentType: 'increase', items: [line(row, -3)] },
      { adjustmentType: 'increase', items: [{ itemType: 'other', itemName: 'Adj negative rate', location: String(ctx.bin._id), unit: 'Kg', adjustmentQty: 3, rate: -5 }] },
    ];
    for (const body of bad) {
      // eslint-disable-next-line no-await-in-loop
      const r = await ctx.A.post('/inventory/adjustments', { reasonCode: 'damaged', ...body });
      expect({ type: body.adjustmentType, status: r.status }).toEqual({ type: body.adjustmentType, status: 400 });
    }
  });

  test('5.6 a two-line adjustment whose second line cannot post posts nothing (all or nothing)', async () => {
    const a = await opening({ itemName: 'Adj atomic A', quantity: 10, batch: 'S6' });
    const b = await opening({ itemName: 'Adj atomic B', quantity: 10, batch: 'S6' });
    const { adj, res } = await h.postAdjustment({ adjustmentType: 'decrease', items: [line(a, -2), line(b, -1000)] });
    expect(res.status).toBe(400);
    expect([await qtyOf(a._id), await qtyOf(b._id)]).toEqual([10, 10]);
    expect(await ledgerRows(adj._id)).toHaveLength(0);
    expect((await ctx.A.ok.get(`/inventory/adjustments/${adj._id}`)).adjustmentStatus).toBe('approved');
    await expectConsistent('5.6');
  });

  test('5.7 a line naming one stock row but another item / bin cannot post against the row silently', async () => {
    const row = await opening({ itemName: 'Adj real item', quantity: 10, batch: 'S7' });
    const { adj, res } = await h.postAdjustment({ adjustmentType: 'decrease', items: [{ ...line(row, -2), itemName: 'Adj some other item', location: String(ctx.bin2._id) }] });
    const posted = await ctx.A.ok.get(`/inventory/adjustments/${adj._id}`);
    // Correct: refused, or the posted line shows the item and bin it really changed
    const lineShown = posted.items[0];
    const honest = res.status === 400 || (lineShown.itemName === 'Adj real item' && String(lineShown.location?._id || lineShown.location) === String(ctx.bin._id));
    expect({ status: res.status, itemShown: lineShown.itemName, binShown: lineShown.location?.fullName, rowChanged: await qtyOf(row._id), honest }).toEqual(expect.objectContaining({ honest: true }));
  });
});

describe('5b. physical count', () => {
  test('5.8 count, receipt, recount, issue, generate: posts counted − books at the recount; generate twice refused', async () => {
    const shelf = await fx.location({ fullName: 'Count shelf 1' });
    const row = await opening({ itemName: 'Cnt board', quantity: 10, rate: 5, location: shelf });
    const { id } = await countAudit(shelf);
    await ctx.A.ok.post(`/inventory/audits/${id}/count/0`, { physicalQty: 7 });
    await opening({ itemName: 'Cnt board', quantity: 5, rate: 5, location: shelf }); // books 15
    await ctx.A.ok.post(`/inventory/audits/${id}/recount/0`, { recountQty: 12 }); // −3 at the recount
    const d = await issueDraft({ items: [{ itemType: 'other', itemName: 'Cnt board', issuedQty: 2, unit: 'Kg' }] });
    await ctx.A.ok.post(`/inventory/material-issue/${d._id}/issue`); // books 13, shelf 10
    await ctx.A.ok.post(`/inventory/audits/${id}/submit`);
    await ctx.B.ok.post(`/inventory/audits/${id}/complete`, { remarks: 'ok' });
    const gen = await ctx.B.ok.post(`/inventory/audits/${id}/generate-adjustments`);
    expect(gen.adjustment.items[0].adjustmentQty).toBe(-3);
    expect((await ctx.B.post(`/inventory/audits/${id}/generate-adjustments`)).status).toBe(400);
    await ctx.B.ok.post(`/inventory/adjustments/${gen.adjustment._id}/submit`);
    await ctx.B.ok.post(`/inventory/adjustments/${gen.adjustment._id}/post`);
    expect(await qtyOf(row._id)).toBe(10);
    await expectConsistent('5.8');
  });

  test('5.9 a negative or non-number count is refused (count, recount, bulk); a bulk count naming a line that does not exist is refused', async () => {
    const shelf = await fx.location({ fullName: 'Count shelf 2' });
    await opening({ itemName: 'Cnt ink', quantity: 4, location: shelf });
    const { id } = await countAudit(shelf);
    expect((await ctx.A.post(`/inventory/audits/${id}/count/0`, { physicalQty: -1 })).status).toBe(400);
    expect((await ctx.A.post(`/inventory/audits/${id}/count/0`, { physicalQty: 'lots' })).status).toBe(400);
    expect((await ctx.A.post(`/inventory/audits/${id}/bulk-count`, { counts: [{ itemIndex: 0, physicalQty: -2 }] })).status).toBe(400);
    await ctx.A.ok.post(`/inventory/audits/${id}/count/0`, { physicalQty: 4 });
    expect((await ctx.A.post(`/inventory/audits/${id}/recount/0`, { recountQty: -4 })).status).toBe(400);
    const ghost = await ctx.A.post(`/inventory/audits/${id}/bulk-count`, { counts: [{ itemIndex: 0, physicalQty: 4 }, { itemIndex: 99, physicalQty: 1 }] });
    expect(ghost.status).toBe(400);
  });

  // 5.10 (changed 2026-10-26 with the fix): the original drove two audits of one bin through initialize with `.ok`,
  // but a second OPEN count of the same rows is now refused at initialize / start, so the scenario is rebuilt with
  // the two counts overlapping the only ways still possible (the second starts once the first is completed, before its
  // adjustment posts). The assertion is unchanged: the shelf ends at the counted 7, not corrected twice.
  const completeCount = async (a, qty) => {
    await ctx.A.ok.post(`/inventory/audits/${a.id}/count/0`, { physicalQty: qty });
    await ctx.A.ok.post(`/inventory/audits/${a.id}/submit`);
    await ctx.B.ok.post(`/inventory/audits/${a.id}/complete`, { remarks: 'ok' });
  };
  const generateAndPost = async (a) => {
    const gen = await ctx.B.post(`/inventory/audits/${a.id}/generate-adjustments`);
    if (gen.status >= 400) return { generate: gen.status, message: gen.body.message };
    const adjId = gen.body.data.adjustment._id;
    await ctx.B.ok.post(`/inventory/adjustments/${adjId}/submit`);
    return { generate: gen.status, post: (await ctx.B.post(`/inventory/adjustments/${adjId}/post`)).status };
  };

  test('5.10 two audits of the same bin counted before either posts: the shelf ends at the counted quantity, not corrected twice', async () => {
    const shelf = await fx.location({ fullName: 'Count shelf 3' });
    const row = await opening({ itemName: 'Cnt tape', quantity: 10, rate: 1, location: shelf });
    const first = await countAudit(shelf, ctx.A, 'Count team 1');
    // A second open count of the same bin is refused while the first is still counting
    const second = await ctx.A.ok.post('/inventory/audits', { auditTitle: 'Count team 2', auditDate: day(0), auditType: 'spot', locations: [String(shelf._id)] });
    const refused = await ctx.A.post(`/inventory/audits/${second._id}/initialize`);
    expect(refused.status).toBe(400);
    expect(refused.body.message).toMatch(/already being counted/);
    // Team 1 counts 7 (books 10) and is signed off; team 2 then counts the same shelf: 7 again, books still 10
    await completeCount(first, 7);
    await ctx.A.ok.post(`/inventory/audits/${second._id}/initialize`);
    await ctx.A.ok.post(`/inventory/audits/${second._id}/start`);
    const secondAudit = { id: second._id };
    await completeCount(secondAudit, 7);
    const results = [await generateAndPost(first), await generateAndPost(secondAudit)];
    expect(results[0]).toEqual({ generate: 200, post: 200 });
    expect(results[1].generate).toBe(400);
    expect(results[1].message).toMatch(/already corrected after this count/);
    expect({ results, shelf: await qtyOf(row._id) }).toEqual({ results: expect.any(Array), shelf: 7 });
    await expectConsistent('5.10');
  });

  test('5.10b two completed counts of one bin: the second generate waits for the first adjustment; generated at once, only one posts', async () => {
    const shelf = await fx.location({ fullName: 'Count shelf 3b' });
    const row = await opening({ itemName: 'Cnt twine', quantity: 10, rate: 1, location: shelf });
    const first = await countAudit(shelf, ctx.A, 'Twine team 1');
    await completeCount(first, 7);
    const second = await countAudit(shelf, ctx.A, 'Twine team 2');
    await completeCount(second, 7);
    // Generated at the same moment: whatever gets through, posting them leaves the shelf at 7
    const gens = await Promise.all([first, second].map((a) => ctx.B.post(`/inventory/audits/${a.id}/generate-adjustments`)));
    gens.forEach((g) => expect(g.status).toBeLessThan(500));
    const posts = [];
    for (const g of gens.filter((x) => x.status < 400)) {
      /* eslint-disable no-await-in-loop */
      const adjId = g.body.data.adjustment._id;
      await ctx.B.ok.post(`/inventory/adjustments/${adjId}/submit`);
      posts.push((await ctx.B.post(`/inventory/adjustments/${adjId}/post`)).status);
      /* eslint-enable no-await-in-loop */
    }
    expect(posts.filter((st) => st === 200)).toHaveLength(1);
    expect(await qtyOf(row._id)).toBe(7);
    // The one refused (or left out) cannot correct it later either
    for (const a of [first, second]) {
      // eslint-disable-next-line no-await-in-loop
      const again = await ctx.B.post(`/inventory/audits/${a.id}/generate-adjustments`);
      expect(again.status).toBe(400);
    }
    expect(await qtyOf(row._id)).toBe(7);
    await expectConsistent('5.10b');
  });

  test('5.11 the counter cannot sign off (complete) the review of his own count', async () => {
    const counter = api(await makeUser({ name: 'Counter', permissions: AUDIT_PERMS }));
    const shelf = await fx.location({ fullName: 'Count shelf 4' });
    await opening({ itemName: 'Cnt film', quantity: 10, rate: 1, location: shelf });
    const { id } = await countAudit(shelf, counter, 'Own count');
    await counter.ok.post(`/inventory/audits/${id}/count/0`, { physicalQty: 2 });
    await counter.ok.post(`/inventory/audits/${id}/submit`);
    expect((await counter.post(`/inventory/audits/${id}/complete`, { remarks: 'looks right to me' })).status).toBe(403);
  });
});
