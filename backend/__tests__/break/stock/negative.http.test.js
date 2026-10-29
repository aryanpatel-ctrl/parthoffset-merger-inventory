/**
 * BREAK: negative stock. Every attack asserts the CORRECT behaviour; a failing test is a weakness.
 */
const h = require('./_helpers');

const { ctx, day, opening, rowOf, qtyOf, ledgerRows, chainOf, directIssue, issueDraft, transferDraft, expectConsistent, ok } = h;
h.setup();

describe('1. negative stock', () => {
  test('1.1 a direct issue of more than the free stock is refused and moves nothing', async () => {
    const row = await opening({ itemName: 'Neg ink', quantity: 10, batch: 'N1' });
    const { draft, res } = await directIssue('Neg ink', 10.000001);
    expect(res.status).toBe(400);
    expect(await qtyOf(row._id)).toBe(10);
    expect(await ledgerRows(draft._id)).toHaveLength(0);
    expect((await ctx.A.ok.get(`/inventory/material-issue/${draft._id}`)).issueStatus).toBe('draft');
    await expectConsistent('1.1');
  });

  test('1.2 five issues of 4 confirmed at once against the last 10: exactly two win, stock 2, never negative', async () => {
    const row = await opening({ itemName: 'Neg board', quantity: 10, batch: 'N2' });
    const drafts = [];
    for (let i = 0; i < 5; i += 1) drafts.push(await issueDraft({ items: [{ itemType: 'other', itemName: 'Neg board', issuedQty: 4, unit: 'Kg' }] })); // eslint-disable-line no-await-in-loop
    const results = await Promise.all(drafts.map((d) => ctx.A.post(`/inventory/material-issue/${d._id}/issue`)));
    results.forEach((r) => expect(r.status).toBeLessThan(500));
    expect(results.filter(ok)).toHaveLength(2);
    expect(await qtyOf(row._id)).toBe(2);
    const { problems, final } = await chainOf(row._id);
    expect(problems).toEqual([]);
    expect(final).toBe(2);
    await expectConsistent('1.2');
  });

  test('1.3 issue vs transfer vs scrap vs adjustment-decrease of 6 each racing on one lot of 10: at most one wins', async () => {
    const row = await opening({ itemName: 'Neg glue', quantity: 10, batch: 'N3' });
    const issue = await issueDraft({ items: [{ itemType: 'other', itemName: 'Neg glue', issuedQty: 6, unit: 'Kg', inventoryStock: String(row._id) }] });
    const move = await ctx.A.ok.post('/inventory/stock-transfers', { purpose: 'transfer', fromLocation: String(ctx.bin._id), toLocation: String(ctx.bin2._id), items: [{ inventoryStock: String(row._id), quantity: 6 }] });
    const scrap = await ctx.A.ok.post('/inventory/stock-transfers', { purpose: 'scrap', fromLocation: String(ctx.bin._id), reason: 'torn', items: [{ inventoryStock: String(row._id), quantity: 6 }] });
    const adj = await h.adjustment({ adjustmentType: 'decrease', items: [{ itemType: 'other', itemName: 'Neg glue', inventoryStock: String(row._id), location: String(ctx.bin._id), batchNumber: 'N3', unit: 'Kg', adjustmentQty: -6 }] });
    const results = await Promise.all([
      ctx.A.post(`/inventory/material-issue/${issue._id}/issue`),
      ctx.A.post(`/inventory/stock-transfers/${move._id}/submit`),
      ctx.B.post(`/inventory/stock-transfers/${scrap._id}/submit`),
      ctx.B.post(`/inventory/adjustments/${adj._id}/post`),
    ]);
    results.forEach((r) => expect(r.status).toBeLessThan(500));
    expect(results.filter(ok)).toHaveLength(1);
    expect(await qtyOf(row._id)).toBe(4);
    expect((await chainOf(row._id)).problems).toEqual([]);
    await expectConsistent('1.3');
  });

  test('1.4 a back-dated issue that would make a LATER point negative is refused; one that fits keeps the whole chain right', async () => {
    const row = await opening({ itemName: 'Neg film', quantity: 10, batch: 'N4', date: day(-10) });
    // day -2: 8 issued → 2 left from then on
    const { res: first } = await directIssue('Neg film', 8, {}, ctx.A).then(async (x) => x);
    expect(first.status).toBe(200);
    // (issued today) – now back-date: an issue of 5 on day -5 would leave the lot at -3 after today's 8
    const late = await issueDraft({ issueDate: day(-5), items: [{ itemType: 'other', itemName: 'Neg film', issuedQty: 5, unit: 'Kg' }] });
    const refused = await ctx.A.post(`/inventory/material-issue/${late._id}/issue`);
    expect(refused.status).toBe(400);
    expect(await qtyOf(row._id)).toBe(2);
    // 2 on day -5 fits (10 then, 0 at the lowest afterwards)
    const fits = await issueDraft({ issueDate: day(-5), items: [{ itemType: 'other', itemName: 'Neg film', issuedQty: 2, unit: 'Kg' }] });
    expect((await ctx.A.post(`/inventory/material-issue/${fits._id}/issue`)).status).toBe(200);
    const chain = await chainOf(row._id);
    expect(chain.problems).toEqual([]);
    expect([chain.final, chain.stored]).toEqual([0, 0]);
    await expectConsistent('1.4');
  });

  test('1.5 a back-dated issue dated before the goods arrived is refused (the stock did not exist on that day)', async () => {
    const row = await opening({ itemName: 'Neg tape', quantity: 10, batch: 'N5', date: day(-1) });
    const early = await issueDraft({ issueDate: day(-3), items: [{ itemType: 'other', itemName: 'Neg tape', issuedQty: 5, unit: 'Kg' }] });
    const res = await ctx.A.post(`/inventory/material-issue/${early._id}/issue`);
    expect(res.status).toBe(400);
    expect(await qtyOf(row._id)).toBe(10);
    // Same through a transfer dated before the receipt
    const t = await transferDraft({ fromLocation: String(ctx.bin._id), toLocation: String(ctx.bin2._id), transferDate: day(-3), items: [{ inventoryStock: String(row._id), quantity: 5 }] });
    expect(t.status).toBeLessThan(300);
    expect((await ctx.A.post(`/inventory/stock-transfers/${t.body.data._id}/submit`)).status).toBe(400);
    expect(await qtyOf(row._id)).toBe(10);
    await expectConsistent('1.5');
  });

  test('1.6 two back-dated issues that each fit alone but not together, confirmed at once: one is refused', async () => {
    const row = await opening({ itemName: 'Neg varnish', quantity: 10, batch: 'N6', date: day(-10) });
    expect((await directIssue('Neg varnish', 4)).res.status).toBe(200); // today: 6 left, lowest after day -5 = 6
    const a = await issueDraft({ issueDate: day(-5), items: [{ itemType: 'other', itemName: 'Neg varnish', issuedQty: 5, unit: 'Kg' }] });
    const b = await issueDraft({ issueDate: day(-5), items: [{ itemType: 'other', itemName: 'Neg varnish', issuedQty: 5, unit: 'Kg' }] });
    const results = await Promise.all([ctx.A.post(`/inventory/material-issue/${a._id}/issue`), ctx.B.post(`/inventory/material-issue/${b._id}/issue`)]);
    results.forEach((r) => expect(r.status).toBeLessThan(500));
    expect(results.filter(ok)).toHaveLength(1);
    expect(await qtyOf(row._id)).toBe(1);
    expect((await chainOf(row._id)).problems).toEqual([]);
    await expectConsistent('1.6');
  });

  test('1.7 cancelling a GRN whose stock was partly issued is refused; nothing moves', async () => {
    const po = await h.sentPo({ itemName: 'Neg sheet', quantity: 50, rate: 5 });
    const grn = await h.receive(po, { quantity: 50, batch: 'NG1' });
    expect((await directIssue('Neg sheet', 30)).res.status).toBe(200);
    const res = await ctx.A.post(`/inventory/grn/${grn._id}/cancel`, { reason: 'wrong supplier after all' });
    expect(res.status).toBe(400);
    expect((await rowOf('Neg sheet', ctx.bin._id, 'NG1')).quantity).toBe(20);
    expect((await ctx.A.ok.get(`/inventory/grn/${grn._id}`)).grnStatus).toBe('posted');
    expect((await ctx.A.ok.get(`/inventory/purchase-order/${po._id}`)).items[0].receivedQty).toBe(50);
    await expectConsistent('1.7');
  });

  test('1.8 returns: more than issued refused; two returns of 6 of an issue of 10 at once: only one; a bulk return naming the line twice is capped', async () => {
    const row = await opening({ itemName: 'Neg plate', quantity: 20, batch: 'N8' });
    const { draft } = await directIssue('Neg plate', 10);
    expect((await ctx.A.post(`/inventory/material-issue/${draft._id}/return`, { itemIndex: 0, returnedQty: 10.5, reason: 'too many' })).status).toBe(400);
    const both = await Promise.all([
      ctx.A.post(`/inventory/material-issue/${draft._id}/return`, { itemIndex: 0, returnedQty: 6, reason: 'left over A' }),
      ctx.B.post(`/inventory/material-issue/${draft._id}/return`, { itemIndex: 0, returnedQty: 6, reason: 'left over B' }),
    ]);
    both.forEach((r) => expect(r.status).toBeLessThan(500));
    expect(both.filter(ok)).toHaveLength(1);
    expect(await qtyOf(row._id)).toBe(16);
    const bulk = await ctx.A.post(`/inventory/material-issue/${draft._id}/return`, { returnReason: 'bulk', items: [{ itemIndex: 0, returnedQty: 3 }, { itemIndex: 0, returnedQty: 3 }] });
    expect(bulk.status).toBe(400);
    expect(await qtyOf(row._id)).toBe(16);
    const issue = await ctx.A.ok.get(`/inventory/material-issue/${draft._id}`);
    expect(issue.items[0].returnedQty).toBe(6);
    expect((await chainOf(row._id)).problems).toEqual([]);
    await expectConsistent('1.8');
  });

  test('1.9 a return whose goods were moved to another bin and partly re-issued cannot be cancelled', async () => {
    const row = await opening({ itemName: 'Neg roll', quantity: 10, batch: 'N9' });
    const { draft } = await directIssue('Neg roll', 10);
    await ctx.A.ok.post(`/inventory/material-issue/${draft._id}/return`, { itemIndex: 0, returnedQty: 10, reason: 'job cancelled' });
    // The 10 returned are moved to bin 2 and 3 of them issued from there
    const { res: moved } = await h.transfer({ fromLocation: String(ctx.bin._id), toLocation: String(ctx.bin2._id), items: [{ inventoryStock: String(row._id), quantity: 10 }] });
    expect(moved.status).toBe(200);
    expect((await directIssue('Neg roll', 3)).res.status).toBe(200);
    const res = await ctx.A.post(`/inventory/material-issue/${draft._id}/returns/0/cancel`, { reason: 'return keyed by mistake' });
    expect(res.status).toBe(400);
    expect(await qtyOf(row._id)).toBe(0);
    expect((await rowOf('Neg roll', ctx.bin2._id, 'N9')).quantity).toBe(7);
    await expectConsistent('1.9');
  });

  test('1.10 a direct issue that names a QUARANTINE lot (goods an open purchase return holds) is refused', async () => {
    const { grn } = await h.rejectedDelivery({ itemName: 'Neg held board', quantity: 20, rejected: 8, batch: 'NQ1' });
    const q = await h.quarantineBin();
    // The receipt's rejected goods: their own quarantine row "QC-<GRN no>" (the lot NQ1 is the usable row)
    const qb = `QC-${grn.grnNumber}`;
    const held = await rowOf('Neg held board', q._id, qb);
    expect(held.quantity).toBe(8);
    const d = await issueDraft({ items: [{ itemType: 'other', itemName: 'Neg held board', issuedQty: 5, unit: 'Kg', inventoryStock: String(held._id) }] });
    const res = await ctx.A.post(`/inventory/material-issue/${d._id}/issue`);
    expect({ status: res.status, quarantineLeft: (await rowOf('Neg held board', q._id, qb)).quantity }).toEqual({ status: 400, quarantineLeft: 8 });
    await expectConsistent('1.10');
  });

  test('1.11 a direct issue that names an EXPIRED lot is refused (an expired lot is never issued, S10)', async () => {
    const expired = await opening({ itemName: 'Neg old ink', quantity: 10, batch: 'NE0', expiryDate: new Date(`${day(-2)}T00:00:00+05:30`) });
    await opening({ itemName: 'Neg old ink', quantity: 10, batch: 'NE1' });
    const d = await issueDraft({ items: [{ itemType: 'other', itemName: 'Neg old ink', issuedQty: 3, unit: 'Kg', inventoryStock: String(expired._id) }] });
    const res = await ctx.A.post(`/inventory/material-issue/${d._id}/issue`);
    expect({ status: res.status, expiredLeft: await qtyOf(expired._id) }).toEqual({ status: 400, expiredLeft: 10 });
    await expectConsistent('1.11');
  });

  test('1.12 issue quantity zero / negative / not a number is refused at the door', async () => {
    await opening({ itemName: 'Neg zero', quantity: 5, batch: 'NZ' });
    for (const issuedQty of [0, -1, 'abc']) {
      // eslint-disable-next-line no-await-in-loop
      const r = await ctx.A.post('/inventory/material-issue', { issueDate: day(0), issuedTo: ctx.store.id, items: [{ itemType: 'other', itemName: 'Neg zero', issuedQty, unit: 'Kg' }] });
      expect({ issuedQty, status: r.status }).toEqual({ issuedQty, status: 400 });
    }
  });
  test('1.13 one issue with two lines of 6 on the same lot of 10 is refused whole (no partial issue)', async () => {
    const row = await opening({ itemName: 'Neg twin', quantity: 10, batch: 'NT' });
    const line = { itemType: 'other', itemName: 'Neg twin', issuedQty: 6, unit: 'Kg', inventoryStock: String(row._id) };
    const d = await issueDraft({ items: [line, { ...line }] });
    const res = await ctx.A.post(`/inventory/material-issue/${d._id}/issue`);
    expect(res.status).toBe(400);
    expect(await qtyOf(row._id)).toBe(10);
    expect(await ledgerRows(d._id)).toHaveLength(0);
    await expectConsistent('1.13');
  });

  test('1.14 goods cannot be moved into a bin that is switched off (isActive false)', async () => {
    const row = await opening({ itemName: 'Neg closed bin', quantity: 10, batch: 'NC' });
    const closed = await h.fx.location({ fullName: 'Closed rack', isActive: false });
    const t = await transferDraft({ fromLocation: String(ctx.bin._id), toLocation: String(closed._id), items: [{ inventoryStock: String(row._id), quantity: 2 }] });
    let submit = null;
    if (t.status < 400) submit = await ctx.A.post(`/inventory/stock-transfers/${t.body.data._id}/submit`);
    expect({ draft: t.status, submit: submit?.status ?? null, left: await qtyOf(row._id) }).toEqual(expect.objectContaining({ left: 10 }));
  });
});

