/**
 * BREAK: quarantine. Goods an open purchase return holds stay in quarantine until the return decides them; only the
 * rest (machine rejects) may be released or scrapped. Every attack asserts the CORRECT behaviour; a failing test is
 * a weakness.
 */
const h = require('./_helpers');

const { ctx, rowOf, qtyOf, issueDraft, expectConsistent, ok, fx } = h;
h.setup();

const { InventoryStock, InventoryTransaction, GRN } = fx.models;

/**
 * Since 2026-10-29 every receipt's rejected goods have a quarantine row of their own, "QC-<GRN no>" (agreed
 * 2026-10-26), apart from machine rejects of the same lot. GRNs posted before kept them under the SUPPLIER lot, so in
 * real data machine rejects of that lot still join the goods a return holds, in ONE row. The release / scrap /
 * adjustment limits (free part = row less what open returns hold) are attacked on such a row: the receipt is made
 * the way those GRNs stored it (its quarantine row, the row's ledger rows and the GRN line renamed to the lot).
 */
const asOlderReceipt = async (grn, itemName, batch) => {
  const q = await h.quarantineBin();
  const row = await InventoryStock.findOne({ itemName, location: q._id, batchNumber: `QC-${grn.grnNumber}` }).lean();
  await InventoryStock.updateOne({ _id: row._id }, { $set: { batchNumber: batch } });
  await InventoryTransaction.updateMany({ inventoryStock: row._id }, { $set: { batchNumber: batch } });
  await GRN.updateOne({ _id: grn._id }, { $set: { 'items.0.quarantineBatch': batch } });
};

/**
 * 20 received, 8 rejected at QC (held by the open purchase return) on an older receipt (one row per lot, above), then
 * 5 issued and 3 of them back from the machine into the same quarantine row: quarantine 11, of which 3 are free
 * (releasable).
 */
let seq = 0;
const heldPlusRejects = async () => {
  seq += 1;
  const itemName = `Q board ${seq}`;
  const batch = `QB${seq}`;
  const { grn } = await h.rejectedDelivery({ itemName, quantity: 20, rejected: 8, batch });
  await asOlderReceipt(grn, itemName, batch);
  const d = await issueDraft({ items: [{ itemType: 'other', itemName, issuedQty: 5, unit: 'Kg' }] });
  await ctx.A.ok.post(`/inventory/material-issue/${d._id}/issue`);
  await ctx.A.ok.post(`/inventory/material-issue/${d._id}/return`, { itemIndex: 0, returnedQty: 3, returnTo: 'quarantine', reason: 'film on the surface at the press' });
  const q = await h.quarantineBin();
  const row = await rowOf(itemName, q._id, batch);
  expect(row.quantity).toBe(11);
  return { itemName, batch, q, row };
};

describe('7. quarantine', () => {
  test('7.0 a receipt today: its 8 rejected sit in their own row (all held), machine rejects of the lot in another (free)', async () => {
    seq += 1;
    const itemName = `Q board ${seq}`;
    const batch = `QB${seq}`;
    const { grn } = await h.rejectedDelivery({ itemName, quantity: 20, rejected: 8, batch });
    const d = await issueDraft({ items: [{ itemType: 'other', itemName, issuedQty: 5, unit: 'Kg' }] });
    await ctx.A.ok.post(`/inventory/material-issue/${d._id}/issue`);
    await ctx.A.ok.post(`/inventory/material-issue/${d._id}/return`, { itemIndex: 0, returnedQty: 3, returnTo: 'quarantine', reason: 'film on the surface at the press' });
    const q = await h.quarantineBin();
    const held = await rowOf(itemName, q._id, `QC-${grn.grnNumber}`);
    const machine = await rowOf(itemName, q._id, batch);
    expect([held.quantity, machine.quantity]).toEqual([8, 3]);
    const release = (row, quantity) => h.transferDraft({ purpose: 'release_from_quarantine', fromLocation: String(q._id), toLocation: String(ctx.bin._id), reason: 'looks fine', items: [{ inventoryStock: String(row._id), quantity }] });
    const one = await release(held, 1);
    expect({ status: one.status, message: one.body.message }).toEqual({ status: 400, message: expect.stringMatching(/8 Kg in quarantine .*wait for an open purchase return.*only 0 can be released/) });
    const { res } = await h.transfer({ purpose: 'release_from_quarantine', fromLocation: String(q._id), toLocation: String(ctx.bin._id), reason: 'filtered, usable', items: [{ inventoryStock: String(machine._id), quantity: 3 }] });
    expect(res.status).toBe(200);
    expect([await qtyOf(held._id), await qtyOf(machine._id)]).toEqual([8, 0]);
    await expectConsistent('7.0');
  });

  test('7.1 a release of more than the free part is refused; the free part goes', async () => {
    const { row, q } = await heldPlusRejects();
    const four = await h.transferDraft({ purpose: 'release_from_quarantine', fromLocation: String(q._id), toLocation: String(ctx.bin._id), reason: 'looks fine', items: [{ inventoryStock: String(row._id), quantity: 4 }] });
    expect(four.status).toBe(400);
    const { res } = await h.transfer({ purpose: 'release_from_quarantine', fromLocation: String(q._id), toLocation: String(ctx.bin._id), reason: 'filtered, usable', items: [{ inventoryStock: String(row._id), quantity: 3 }] });
    expect(res.status).toBe(200);
    expect(await qtyOf(row._id)).toBe(8);
    await expectConsistent('7.1');
  });

  test('7.2 a release with TWO lines of the same quarantine row (3 + 3, only 3 free) is refused: the return keeps its 8', async () => {
    const { row, q } = await heldPlusRejects();
    const body = { purpose: 'release_from_quarantine', fromLocation: String(q._id), toLocation: String(ctx.bin._id), reason: 'looks fine', items: [{ inventoryStock: String(row._id), quantity: 3 }, { inventoryStock: String(row._id), quantity: 3 }] };
    const draft = await ctx.A.post('/inventory/stock-transfers', body);
    let submitted = null;
    if (draft.status < 400) submitted = await ctx.A.post(`/inventory/stock-transfers/${draft.body.data._id}/submit`);
    expect({ draft: draft.status, submit: submitted?.status ?? null, quarantineLeft: await qtyOf(row._id) })
      .toEqual(expect.objectContaining({ quarantineLeft: 11 }));
  });

  test('7.3 a scrap with TWO lines of the same quarantine row (3 + 3, only 3 free) is refused', async () => {
    const { row, q } = await heldPlusRejects();
    const draft = await ctx.A.post('/inventory/stock-transfers', { purpose: 'scrap', fromLocation: String(q._id), reason: 'burnt', items: [{ inventoryStock: String(row._id), quantity: 3 }, { inventoryStock: String(row._id), quantity: 3 }] });
    let submitted = null;
    if (draft.status < 400) submitted = await ctx.A.post(`/inventory/stock-transfers/${draft.body.data._id}/submit`);
    expect({ draft: draft.status, submit: submitted?.status ?? null, quarantineLeft: await qtyOf(row._id) })
      .toEqual(expect.objectContaining({ quarantineLeft: 11 }));
  });

  test('7.4 an adjustment with TWO decrease lines on the same quarantine row (3 + 3, only 3 free) is refused', async () => {
    const { row, itemName, batch, q } = await heldPlusRejects();
    const lineOf = (qty) => ({ itemType: 'other', itemName, inventoryStock: String(row._id), location: String(q._id), batchNumber: batch, unit: 'Kg', adjustmentQty: qty });
    const { res } = await h.postAdjustment({ adjustmentType: 'decrease', items: [lineOf(-3), lineOf(-3)] });
    expect({ status: res.status, quarantineLeft: await qtyOf(row._id) }).toEqual({ status: 400, quarantineLeft: 11 });
  });

  test('7.5 two releases of the 3 free, submitted at once: only one', async () => {
    const { row, q } = await heldPlusRejects();
    const mk = () => ctx.A.ok.post('/inventory/stock-transfers', { purpose: 'release_from_quarantine', fromLocation: String(q._id), toLocation: String(ctx.bin._id), reason: 'filtered', items: [{ inventoryStock: String(row._id), quantity: 3 }] });
    const [a, b] = [await mk(), await mk()];
    const res = await Promise.all([ctx.A.post(`/inventory/stock-transfers/${a._id}/submit`), ctx.B.post(`/inventory/stock-transfers/${b._id}/submit`)]);
    res.forEach((r) => expect(r.status).toBeLessThan(500));
    expect(res.filter(ok)).toHaveLength(1);
    expect(await qtyOf(row._id)).toBe(8);
    await expectConsistent('7.5');
  });

  test('7.6 goods cannot be put into quarantine / scrap by a transfer, nor moved out of quarantine by a plain transfer', async () => {
    const { row, q, itemName, batch } = await heldPlusRejects();
    const usable = await rowOf(itemName, ctx.bin._id, batch);
    const yard = await fx.location({ fullName: 'Q scrap yard', locationType: 'scrap' });
    expect((await h.transferDraft({ fromLocation: String(ctx.bin._id), toLocation: String(q._id), items: [{ inventoryStock: String(usable._id), quantity: 1 }] })).status).toBe(400);
    expect((await h.transferDraft({ fromLocation: String(ctx.bin._id), toLocation: String(yard._id), items: [{ inventoryStock: String(usable._id), quantity: 1 }] })).status).toBe(400);
    expect((await h.transferDraft({ toLocation: String(ctx.bin2._id), items: [{ inventoryStock: String(row._id), quantity: 1 }] })).status).toBe(400);
    expect((await h.transferDraft({ purpose: 'putaway', toLocation: String(ctx.bin2._id), items: [{ inventoryStock: String(row._id), quantity: 1 }] })).status).toBe(400);
  });

  test('7.7 a scrap from quarantine takes the free part only; the held part stays', async () => {
    const { row, q } = await heldPlusRejects();
    const big = await h.transferDraft({ purpose: 'scrap', fromLocation: String(q._id), reason: 'burnt', items: [{ inventoryStock: String(row._id), quantity: 4 }] });
    expect(big.status).toBe(400);
    const { res } = await h.transfer({ purpose: 'scrap', fromLocation: String(q._id), reason: 'burnt at the press', items: [{ inventoryStock: String(row._id), quantity: 3 }] });
    expect(res.status).toBe(200);
    expect(await qtyOf(row._id)).toBe(8);
    await expectConsistent('7.7');
  });
});
