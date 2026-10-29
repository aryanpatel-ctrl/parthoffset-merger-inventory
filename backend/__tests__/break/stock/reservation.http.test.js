/**
 * BREAK: stock reserved for open Job Card MRs (derived reservation, stockReservation.service). Every attack asserts
 * the CORRECT behaviour; a failing test is a weakness.
 */
const h = require('./_helpers');

const { ctx, day, opening, rowOf, qtyOf, directIssue, issueDraft, issueFor, jcMr, expectConsistent, ok, r2, fx } = h;
h.setup();

const freeStock = async (itemName, itemType = 'other', item) => {
  const f = await ctx.A.ok.get('/inventory/material-requisition/free-stock', { itemType, itemName, ...(item ? { item: String(item) } : {}) });
  return { onHand: r2(f.onHand), reserved: r2(f.reserved), free: r2(f.free), holders: Object.fromEntries((f.reservedFor || []).map((x) => [x.requisitionNo, r2(x.qty)])) };
};

describe('2. reservations', () => {
  test('2.1 an advance-purchase MR cannot issue; a direct issue only gets the free part of reserved stock', async () => {
    const row = await opening({ itemName: 'Res board', quantity: 30, batch: 'R1' });
    const mr = await jcMr('Res board', 20);
    expect(await freeStock('Res board')).toMatchObject({ onHand: 30, reserved: 20, free: 10 });
    const adv = await ctx.A.ok.post('/inventory/material-requisition', { origin: 'advance_purchase', purpose: { category: 'safety_stock', text: 'buffer' }, requestingDepartment: 'production', requiredDate: day(10), items: [{ itemType: 'other', itemName: 'Res board', quantity: 15, unit: 'Kg' }] });
    await ctx.A.ok.post(`/inventory/material-requisition/${adv._id}/submit`);
    await ctx.B.ok.post(`/inventory/material-requisition/${adv._id}/approve`, { comment: 'approved for the buffer' });
    const againstAdv = await ctx.A.post('/inventory/material-issue', { issueDate: day(0), issuedTo: ctx.store.id, materialRequisition: adv._id, items: [{ itemType: 'other', itemName: 'Res board', issuedQty: 15, unit: 'Kg', mrItemIndex: 0 }] });
    expect(againstAdv.status).toBe(400);
    const { res } = await directIssue('Res board', 11);
    expect(res.status).toBe(400);
    expect(res.body.message).toMatch(new RegExp(`20 Kg is reserved for ${mr.requisitionNo}`));
    expect((await directIssue('Res board', 10)).res.status).toBe(200);
    expect(await qtyOf(row._id)).toBe(20);
    expect(await freeStock('Res board')).toMatchObject({ onHand: 20, reserved: 20, free: 0 });
    await expectConsistent('2.1');
  });

  test('2.2 reserved stock cannot be parked in quarantine / a scrap bin, nor scrapped beyond free', async () => {
    const row = await opening({ itemName: 'Res ink', quantity: 10, batch: 'R2' });
    await jcMr('Res ink', 10);
    const q = await require('../../../modules/inventory/services/inventoryLocation.service').ensureQuarantine();
    const yard = await fx.location({ fullName: 'Res scrap yard', locationType: 'scrap' });
    for (const to of [q, yard]) {
      // eslint-disable-next-line no-await-in-loop
      const r = await h.transferDraft({ fromLocation: String(ctx.bin._id), toLocation: String(to._id), items: [{ inventoryStock: String(row._id), quantity: 1 }] });
      expect({ to: to.fullName, status: r.status }).toEqual({ to: to.fullName, status: 400 });
    }
    const { res } = await h.transfer({ purpose: 'scrap', fromLocation: String(ctx.bin._id), reason: 'dented', items: [{ inventoryStock: String(row._id), quantity: 1 }] });
    expect(res.status).toBe(400);
    expect(await qtyOf(row._id)).toBe(10);
    await expectConsistent('2.2');
  });

  test('2.3 three MRs competing: oldest approval first; the youngest cannot take more than its share; a cancel passes it on', async () => {
    await opening({ itemName: 'Res sheet', quantity: 25, batch: 'R3' });
    const m1 = await jcMr('Res sheet', 10);
    const m2 = await jcMr('Res sheet', 10);
    const m3 = await jcMr('Res sheet', 10);
    expect((await freeStock('Res sheet')).holders).toEqual({ [m1.requisitionNo]: 10, [m2.requisitionNo]: 10, [m3.requisitionNo]: 5 });
    const greedy = await issueFor(m3, 'Res sheet', 6);
    expect((await ctx.A.post(`/inventory/material-issue/${greedy._id}/issue`)).status).toBe(400);
    await ctx.A.ok.post(`/inventory/material-requisition/${m2._id}/cancel`, { reason: 'job merged into another' });
    expect((await freeStock('Res sheet')).holders).toEqual({ [m1.requisitionNo]: 10, [m3.requisitionNo]: 10 });
    expect((await ctx.A.post(`/inventory/material-issue/${greedy._id}/issue`)).status).toBe(200);
    await expectConsistent('2.3');
  });

  test('2.4 reserved stock moved bin to bin is still reserved: another MR cannot take it from the new bin', async () => {
    const row = await opening({ itemName: 'Res roll', quantity: 20, batch: 'R4' });
    const owner = await jcMr('Res roll', 20);
    const { res: moved } = await h.transfer({ fromLocation: String(ctx.bin._id), toLocation: String(ctx.bin2._id), items: [{ inventoryStock: String(row._id), quantity: 20 }] });
    expect(moved.status).toBe(200);
    const thief = await jcMr('Res roll', 5);
    const moved2 = await rowOf('Res roll', ctx.bin2._id, 'R4');
    const d = await issueDraft({ materialRequisition: thief._id, items: [{ itemType: 'other', itemName: 'Res roll', issuedQty: 5, unit: 'Kg', mrItemIndex: 0, inventoryStock: String(moved2._id) }] });
    const res = await ctx.A.post(`/inventory/material-issue/${d._id}/issue`);
    expect(res.status).toBe(400);
    expect(res.body.message).toMatch(new RegExp(owner.requisitionNo));
    expect(await qtyOf(moved2._id)).toBe(20);
    await expectConsistent('2.4');
  });

  test('2.5 an adjustment decreasing two rows of one item (each fits the free stock alone, together not) is refused', async () => {
    const a = await opening({ itemName: 'Res glue', quantity: 10, batch: 'RA' });
    const b = await opening({ itemName: 'Res glue', quantity: 10, batch: 'RB' });
    await jcMr('Res glue', 14); // free 6
    const { res } = await h.postAdjustment({ adjustmentType: 'decrease', items: [
      { itemType: 'other', itemName: 'Res glue', inventoryStock: String(a._id), location: String(ctx.bin._id), batchNumber: 'RA', unit: 'Kg', adjustmentQty: -4 },
      { itemType: 'other', itemName: 'Res glue', inventoryStock: String(b._id), location: String(ctx.bin._id), batchNumber: 'RB', unit: 'Kg', adjustmentQty: -4 },
    ] });
    expect(res.status).toBe(400);
    expect([await qtyOf(a._id), await qtyOf(b._id)]).toEqual([10, 10]);
    await expectConsistent('2.5');
  });

  test('2.6 an MR typed in another case / with spaces still protects its stock from a scrap', async () => {
    const row = await opening({ itemName: 'Res Coated Board', quantity: 10, batch: 'R6' });
    await jcMr('  res coated BOARD ', 10);
    expect(await freeStock('Res Coated Board')).toMatchObject({ reserved: 10, free: 0 });
    const { res } = await h.transfer({ purpose: 'scrap', fromLocation: String(ctx.bin._id), reason: 'wet', items: [{ inventoryStock: String(row._id), quantity: 4 }] });
    expect(res.status).toBe(400);
    expect(await qtyOf(row._id)).toBe(10);
  });

  test('2.7 an MR line without the master link still protects master-linked stock of the same item from scrap / direct issue', async () => {
    const Paper = require('../../../modules/master/models/paper.model');
    const paper = await Paper.create({ quality: 'Res Kraft', gsm: 120, stockUom: 'Kg', status: 1 });
    const row = await opening({ itemName: 'Res Kraft', itemType: 'paper', item: paper._id, itemModel: 'Paper', quantity: 10, unit: 'Kg', batch: 'R7' });
    const mr = await jcMr('Res Kraft', 10, { itemType: 'paper' });
    const view = await freeStock('Res Kraft', 'paper');
    // The name-only MR line counts the master-linked row as its stock (on hand 10, reserved 10)
    expect(view).toMatchObject({ onHand: 10, reserved: 10 });
    const { res: scrap } = await h.transfer({ purpose: 'scrap', fromLocation: String(ctx.bin._id), reason: 'wet edges', items: [{ inventoryStock: String(row._id), quantity: 4 }] });
    expect({ mr: mr.requisitionNo, scrapStatus: scrap.status, left: await qtyOf(row._id) }).toEqual({ mr: mr.requisitionNo, scrapStatus: 400, left: 10 });
  });

  test('2.8 a closed MR keeps its delivered goods: they cannot be scrapped or issued directly', async () => {
    const mr = await jcMr('Res closed film', 30);
    const po = await h.sentPo({ mr, itemName: 'Res closed film', quantity: 30, rate: 12 });
    await h.receive(po, { quantity: 30, batch: 'RC1' });
    await ctx.A.ok.post(`/inventory/material-requisition/${mr._id}/close`, { reason: 'job reduced by the customer' });
    const row = await rowOf('Res closed film', ctx.bin._id, 'RC1');
    const { res: scrap } = await h.transfer({ purpose: 'scrap', fromLocation: String(ctx.bin._id), reason: 'not needed', items: [{ inventoryStock: String(row._id), quantity: 1 }] });
    expect(scrap.status).toBe(400);
    expect((await directIssue('Res closed film', 1)).res.status).toBe(400);
    expect(await qtyOf(row._id)).toBe(30);
    await expectConsistent('2.8');
  });

  test('2.9 a direct issue, a scrap and an adjustment of the free stock (different lots) at once never eat the reservation', async () => {
    const a = await opening({ itemName: 'Res tape', quantity: 10, batch: 'T1' });
    const b = await opening({ itemName: 'Res tape', quantity: 10, batch: 'T2' });
    const c = await opening({ itemName: 'Res tape', quantity: 10, batch: 'T3' });
    const mr = await jcMr('Res tape', 22); // free 8
    const issue = await issueDraft({ items: [{ itemType: 'other', itemName: 'Res tape', issuedQty: 6, unit: 'Kg', inventoryStock: String(a._id) }] });
    const scrap = await ctx.A.ok.post('/inventory/stock-transfers', { purpose: 'scrap', fromLocation: String(ctx.bin._id), reason: 'torn', items: [{ inventoryStock: String(b._id), quantity: 6 }] });
    const adj = await h.adjustment({ adjustmentType: 'decrease', items: [{ itemType: 'other', itemName: 'Res tape', inventoryStock: String(c._id), location: String(ctx.bin._id), batchNumber: 'T3', unit: 'Kg', adjustmentQty: -6 }] });
    const results = await Promise.all([
      ctx.A.post(`/inventory/material-issue/${issue._id}/issue`),
      ctx.B.post(`/inventory/stock-transfers/${scrap._id}/submit`),
      ctx.A.post(`/inventory/adjustments/${adj._id}/post`),
    ]);
    results.forEach((r) => expect(r.status).toBeLessThan(500));
    expect(results.filter(ok)).toHaveLength(1);
    expect(await freeStock('Res tape')).toMatchObject({ onHand: 24, reserved: 22, free: 2, holders: { [mr.requisitionNo]: 22 } });
    await expectConsistent('2.9');
  });
});
