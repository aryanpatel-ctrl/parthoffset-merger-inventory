/**
 * GRN fixes of 2026-10-26 (W1-W8 of the GRN break tests), the paths the break tests do not cover themselves:
 *  - a draft edit never takes the inspector / QC date / QC notes from the client
 *  - a draft edit keeps the line's shelf-life dates, HSN and challan figures it does not send
 *  - a GRN made after the revision's new rate was typed (not sent) is priced at the version the supplier has
 *  - Complete QC on a GRN already checked names who checked it
 *  - receipt dates: a few days before the PO is accepted, well before it refused
 * In-memory database only (helpers/db), the real Express app; India dates.
 */
const k = require('../break/grn/_kit');

const { ctx, idOf, day, refused } = k;
const { GRN, InventoryStock } = k.models;
k.setup();

test('draft edit ignores qualityCheckedBy / qualityCheckDate / qualityCheckNotes; Complete QC records the inspector', async () => {
  const { A, B } = ctx;
  const { po } = await k.sentPo({ quantity: 10 });
  const grn = await k.draftGrn(po, 10);
  const forged = idOf(k.fx.userId());
  const upd = await A.put(`/inventory/grn/${grn._id}`, { qualityCheckedBy: forged, qualityCheckDate: new Date().toISOString(), qualityCheckNotes: 'Passed by the QC head', remarks: 'edited' });
  expect(upd.status).toBe(200);
  const saved = await GRN.findById(grn._id).lean();
  expect({ by: saved.qualityCheckedBy || null, date: saved.qualityCheckDate || null, notes: saved.qualityCheckNotes || null, remarks: saved.remarks }).toEqual({ by: null, date: null, notes: null, remarks: 'edited' });
  await A.ok.post(`/inventory/grn/${grn._id}/submit-qc`);
  await B.ok.post(`/inventory/grn/${grn._id}/complete-qc`, k.qcBody(10, 0));
  expect(idOf((await GRN.findById(grn._id).lean()).qualityCheckedBy)).toBe(idOf(ctx.Buser));
  // A second Complete QC (stale page) says who already checked it, in words
  const again = await B.post(`/inventory/grn/${grn._id}/complete-qc`, k.qcBody(10, 0));
  refused(again, /already checked by Manager/);
});

test('draft edit keeps the shelf-life dates, HSN and challan of a line it does not send', async () => {
  const { A } = ctx;
  const { po } = await k.sentPo({ quantity: 50 });
  const grn = await k.draftGrn(po, 50, { challanQty: 50, manufacturingDate: day(-20), expiryDate: day(200), retestDate: day(90) });
  await A.ok.put(`/inventory/grn/${grn._id}`, { items: [{ poItemIndex: 0, receivedQty: 50, batchNumber: 'EDITED' }] });
  const l = (await GRN.findById(grn._id).lean()).items[0];
  const ymd = (d) => (d ? new Date(d).toISOString().slice(0, 10) : null);
  expect({ batch: l.batchNumber, challan: l.challanQty, hsn: l.hsnCode, mfg: ymd(l.manufacturingDate), exp: ymd(l.expiryDate), retest: ymd(l.retestDate), rate: l.rate })
    .toEqual({ batch: 'EDITED', challan: 50, hsn: '4810', mfg: day(-20), exp: day(200), retest: day(90), rate: 10 });
  // A count that now differs from the challan needs the reason, with it the edit goes through
  refused(await A.put(`/inventory/grn/${grn._id}`, { items: [{ poItemIndex: 0, receivedQty: 48 }] }), /Give the reason/);
  await A.ok.put(`/inventory/grn/${grn._id}`, { items: [{ poItemIndex: 0, receivedQty: 48, varianceReason: { code: 'transit_shortage' } }] });
  expect((await GRN.findById(grn._id).lean()).items[0]).toMatchObject({ receivedQty: 48, challanQty: 50, varianceReason: { code: 'transit_shortage' } });
});

test('GRN made while a revision with a new (unsent) rate is open: receipt, stock and return at the rate the supplier has', async () => {
  const { A, B } = ctx;
  const { po, itemName } = await k.sentPo({ quantity: 100, rate: 10, gstPercent: 18 });
  await k.receive(po, 40, 0);
  await A.ok.post(`/inventory/purchase-order/${po._id}/revise`, { reason: 'mill asks for a new price list' });
  const l = (await k.poOf(po)).items[0];
  await A.ok.put(`/inventory/purchase-order/${po._id}`, { items: [{ _id: idOf(l._id), itemType: l.itemType, itemName: l.itemName, quantity: l.quantity, unit: l.unit, rate: 12, gstPercent: l.gstPercent, hsnCode: l.hsnCode, mrItemIndex: 0 }] });
  // The new rate is typed into the revision; the truck brings goods of the order the supplier has
  const grn = await k.grnInQc(po, 60);
  const g0 = await GRN.findById(grn._id).lean();
  expect({ rate: g0.items[0].rate, poRevision: g0.poRevision }).toEqual({ rate: 10, poRevision: 0 });
  await B.ok.post(`/inventory/grn/${grn._id}/complete-qc`, k.qcBody(50, 10));
  const g = await k.grnOf(grn);
  const pr = await k.prOf(g.purchaseReturn);
  const row = await InventoryStock.findOne({ itemName, location: ctx.bin._id }).lean();
  expect({ returnRate: pr.items[0].rate, subtotal: pr.subtotal, stockRate: k.r2(row.rate) }).toEqual({ returnRate: 10, subtotal: 100, stockRate: 10 });
  await k.step('revision rate');
});

test('receipt dated a few days before the PO is accepted, well before it refused', async () => {
  const { A } = ctx;
  const { po } = await k.sentPo({ quantity: 10 });
  refused(await A.post('/inventory/grn', { ...k.grnBody(po, 10), receiptDate: day(-30) }), /before PO-.* was raised|before .* was raised/);
  const ok = await A.ok.post('/inventory/grn', { ...k.grnBody(po, 10), receiptDate: day(-3) });
  // ...and a draft edit is held to the same rule
  refused(await A.put(`/inventory/grn/${ok._id}`, { receiptDate: day(-30) }), /was raised/);
});
