/**
 * BREAK: units of measure and rounding. Every attack asserts the CORRECT behaviour; a failing test is a weakness.
 */
const h = require('./_helpers');
const Paper = require('../../../modules/master/models/paper.model');

const { ctx, day, opening, qtyOf, issueDraft, jcMr, expectConsistent, r6 } = h;
h.setup();

const paperLine = (paper, name, qty, unit, extra = {}) => ({ itemType: 'paper', item: String(paper._id), itemModel: 'Paper', itemName: name, issuedQty: qty, unit, ...extra });

describe('6. units', () => {
  test('6.1 paper stocked in Sheets issued in Ream (500): stock moves 500 per Ream; a half Ream comes back as 250', async () => {
    const paper = await Paper.create({ quality: 'Unit Maplitho', gsm: 70, stockUom: 'Sheets', unitPerPacking: '500', purchaseUoms: [{ uom: 'Ream', conversionFactor: 500 }], status: 1 });
    const row = await opening({ itemName: 'Unit Maplitho', itemType: 'paper', item: paper._id, itemModel: 'Paper', quantity: 1000, rate: 2, unit: 'Sheets', batch: 'U1' });
    const d = await issueDraft({ items: [paperLine(paper, 'Unit Maplitho', 1.5, 'Ream')] });
    expect(d.items[0]).toMatchObject({ conversionFactor: 500, stockQty: 750, stockUom: 'Sheets' });
    await ctx.A.ok.post(`/inventory/material-issue/${d._id}/issue`);
    expect(await qtyOf(row._id)).toBe(250);
    await ctx.A.ok.post(`/inventory/material-issue/${d._id}/return`, { itemIndex: 0, returnedQty: 0.5, reason: 'half ream unused' });
    expect(await qtyOf(row._id)).toBe(500);
    await expectConsistent('6.1');
  });

  test('6.2 paper issued in Kg (GSM × size) and returned in Kg: the lot comes back exactly; stock is never a fraction of a sheet', async () => {
    const paper = await Paper.create({ quality: 'Unit Art', gsm: 100, sizeLength: '20.00 (508.00 mm)', sizeWidth: '30.00 (762.00 mm)', stockUom: 'Sheets', status: 1 });
    const row = await opening({ itemName: 'Unit Art', itemType: 'paper', item: paper._id, itemModel: 'Paper', quantity: 1000, rate: 3, unit: 'Sheets', batch: 'U2' });
    const d = await issueDraft({ items: [paperLine(paper, 'Unit Art', 2, 'Kg')] });
    const kgPerSheet = (100 * 0.508 * 0.762) / 1000;
    expect(d.items[0].conversionFactor).toBeCloseTo(1 / kgPerSheet, 6);
    await ctx.A.ok.post(`/inventory/material-issue/${d._id}/issue`);
    const afterIssue = await qtyOf(row._id);
    await ctx.A.ok.post(`/inventory/material-issue/${d._id}/return`, { itemIndex: 0, returnedQty: 2, reason: 'not used at all' });
    expect(await qtyOf(row._id)).toBe(1000);
    // Sheets are whole: an issue in Kg should round to whole sheets (or be refused), not leave 948.333333 sheets
    expect({ afterIssue, whole: Number.isInteger(afterIssue) }).toEqual({ afterIssue: expect.any(Number), whole: true });
  });

  test('6.3 a unit with no conversion is refused at confirm (issue) and at post (adjustment); nothing moves', async () => {
    const row = await opening({ itemName: 'Unit glue', quantity: 10, unit: 'Kg', batch: 'U3' });
    const d = await issueDraft({ items: [{ itemType: 'other', itemName: 'Unit glue', issuedQty: 1, unit: 'Bundle' }] });
    expect((await ctx.A.post(`/inventory/material-issue/${d._id}/issue`)).status).toBe(400);
    const { res } = await h.postAdjustment({ adjustmentType: 'decrease', items: [{ itemType: 'other', itemName: 'Unit glue', inventoryStock: String(row._id), location: String(ctx.bin._id), batchNumber: 'U3', unit: 'Ltr', adjustmentQty: -1 }] });
    expect(res.status).toBe(400);
    const paper = await Paper.create({ quality: 'Unit Board', gsm: 300, stockUom: 'Sheets', status: 1 });
    await opening({ itemName: 'Unit Board', itemType: 'paper', item: paper._id, itemModel: 'Paper', quantity: 100, unit: 'Sheets', batch: 'U3P' });
    const box = await ctx.A.post('/inventory/material-issue', { issueDate: day(0), issuedTo: ctx.store.id, items: [paperLine(paper, 'Unit Board', 1, 'Box')] });
    if (box.status < 400) expect((await ctx.A.post(`/inventory/material-issue/${box.body.data._id}/issue`)).status).toBe(400);
    expect(await qtyOf(row._id)).toBe(10);
    await expectConsistent('6.3');
  });

  test('6.4 an alias of the stock unit ("kgs") is the same unit', async () => {
    const row = await opening({ itemName: 'Unit alias', quantity: 10, unit: 'Kg', batch: 'U4' });
    const d = await issueDraft({ items: [{ itemType: 'other', itemName: 'Unit alias', issuedQty: 2, unit: 'kgs' }] });
    expect((await ctx.A.post(`/inventory/material-issue/${d._id}/issue`)).status).toBe(200);
    expect(await qtyOf(row._id)).toBe(8);
  });

  test('6.5 thirds: three issues of 10/3 never go negative and leave at most a millionth; the MR of 1 Ream issued as 3 × 1/3 Ream is fulfilled', async () => {
    const row = await opening({ itemName: 'Unit third', quantity: 10, unit: 'Kg', batch: 'U5' });
    for (let i = 0; i < 3; i += 1) {
      // eslint-disable-next-line no-await-in-loop
      const d = await issueDraft({ items: [{ itemType: 'other', itemName: 'Unit third', issuedQty: 10 / 3, unit: 'Kg' }] });
      // eslint-disable-next-line no-await-in-loop
      expect((await ctx.A.post(`/inventory/material-issue/${d._id}/issue`)).status).toBe(200);
    }
    const left = await qtyOf(row._id);
    expect(left).toBeGreaterThanOrEqual(0);
    expect(left).toBeLessThanOrEqual(1e-5);
    // A 4th issue of more than the dust is refused
    const d4 = await issueDraft({ items: [{ itemType: 'other', itemName: 'Unit third', issuedQty: 0.001, unit: 'Kg' }] });
    expect((await ctx.A.post(`/inventory/material-issue/${d4._id}/issue`)).status).toBe(400);

    const paper = await Paper.create({ quality: 'Unit Ream third', gsm: 80, stockUom: 'Sheets', unitPerPacking: '500', purchaseUoms: [{ uom: 'Ream', conversionFactor: 500 }], status: 1 });
    await opening({ itemName: 'Unit Ream third', itemType: 'paper', item: paper._id, itemModel: 'Paper', quantity: 1000, unit: 'Sheets', batch: 'U5P' });
    const mr = await jcMr('Unit Ream third', 1, { itemType: 'paper', item: String(paper._id), itemModel: 'Paper', unit: 'Ream' });
    for (let i = 0; i < 3; i += 1) {
      // eslint-disable-next-line no-await-in-loop
      const d = await issueDraft({ materialRequisition: mr._id, items: [paperLine(paper, 'Unit Ream third', 1 / 3, 'Ream', { mrItemIndex: 0 })] });
      // eslint-disable-next-line no-await-in-loop
      expect((await ctx.A.post(`/inventory/material-issue/${d._id}/issue`)).status).toBe(200);
    }
    const after = await ctx.A.ok.get(`/inventory/material-requisition/${mr._id}`);
    expect({ issuedQty: r6(after.items[0].issuedQty), status: after.mrStatus }).toEqual({ issuedQty: expect.any(Number), status: 'fulfilled' });
    await expectConsistent('6.5');
  });
});
