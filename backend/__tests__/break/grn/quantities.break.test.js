/**
 * BREAK 3: quantities, units, bins, dates. Bad numbers are refused before anything moves; unit conversions survive
 * every path; the invariants hold.
 */
const k = require('./_kit');

const { ctx, refused, idOf, day } = k;
const { GRN, InventoryStock } = k.models;
k.setup();
afterEach(async () => {
  await k.fx.setting('over_receipt_tolerance_percent', 0);
  await k.fx.setting('require_batch_number', false);
});

test('3.1 received 0 / negative / beyond ordered + tolerance refused; fractional accepted; exactly the tolerance accepted', async () => {
  const { A } = ctx;
  await k.fx.setting('over_receipt_tolerance_percent', 5);
  const { po } = await k.sentPo({ quantity: 10 });
  refused(await A.post('/inventory/grn', k.grnBody(po, 0)), /more than 0/);
  refused(await A.post('/inventory/grn', k.grnBody(po, -3)), /negative/);
  refused(await A.post('/inventory/grn', k.grnBody(po, 10.51)), /can still be received/);
  refused(await A.post('/inventory/grn', k.grnBody(po, 'abc')));
  refused(await A.post('/inventory/grn', k.grnBody(po, { $gt: 0 })));
  const g1 = await k.draftGrn(po, 3.3);
  const g2 = await k.draftGrn(po, 7.2);
  refused(await A.post('/inventory/grn', k.grnBody(po, 0.01)), /can still be received/);
  expect((await GRN.countDocuments({ purchaseOrder: po._id, grnStatus: 'draft' }))).toBe(2);
  // the draft edit is held to the same limit
  refused(await A.put(`/inventory/grn/${g1._id}`, { items: [{ poItemIndex: 0, receivedQty: 3.31 }] }), /can still be received/);
  expect((await k.grnOf(g2)).items[0].receivedQty).toBe(7.2);
  await k.step('3.1');
});

test('3.2 QC: accepted + rejected ≠ received, negative, reject without reason, "other" without text, unknown / duplicate line', async () => {
  const { A, B } = ctx;
  const { po } = await k.sentPo({ quantity: 20 });
  const grn = await k.grnInQc(po, 20);
  const url = `/inventory/grn/${grn._id}/complete-qc`;
  refused(await B.post(url, k.qcBody(15, 4)), /must equal received/);
  refused(await B.post(url, { items: [{ itemIndex: 0, acceptedQty: 25 }] }), /negative/);
  refused(await B.post(url, { items: [{ itemIndex: 0, acceptedQty: 15, rejectedQty: 5 }] }), /choose the rejection reason/);
  refused(await B.post(url, { items: [{ itemIndex: 0, acceptedQty: 15, rejectedQty: 5, rejectionReasonCode: 'other' }] }), /describe the rejection reason/);
  refused(await B.post(url, { items: [{ itemIndex: 3, acceptedQty: 20 }] }), /Unknown GRN line/);
  refused(await B.post(url, { items: [{ itemIndex: 0, acceptedQty: 20 }, { itemIndex: 0, acceptedQty: 20 }] }), /appears twice/);
  refused(await B.post(url, { items: [{ itemIndex: 0, acceptedQty: { $gt: 1 } }] }));
  refused(await B.post(url, { items: [{ itemIndex: 0, acceptedQty: 20 }], qualityCheckDate: day(1) }), /future/);
  expect((await k.grnOf(grn)).grnStatus).toBe('pending_qc');
  await A.ok.post(url, { items: [{ itemIndex: 0, acceptedQty: 19.999, rejectedQty: 0.001, rejectionReasonCode: 'moisture_high' }] });
  await k.step('3.2');
});

test('3.3 batch / lot required by setting: create without batch refused, with batch accepted', async () => {
  const { A } = ctx;
  await k.fx.setting('require_batch_number', true);
  const { po } = await k.sentPo({ quantity: 10 });
  refused(await A.post('/inventory/grn', k.grnBody(po, 10, { batchNumber: '  ' })), /batch \/ lot number is required/);
  const grn = await k.draftGrn(po, 10, { batchNumber: 'LOT-1' });
  // ...and a draft edit cannot blank it
  const edit = await A.put(`/inventory/grn/${grn._id}`, { items: [{ poItemIndex: 0, receivedQty: 10, batchNumber: '' }] });
  const after = await k.grnOf(grn);
  expect({ edit: edit.status, batch: after.items[0].batchNumber || null }).toEqual({ edit: expect.any(Number), batch: 'LOT-1' });
});

test('3.4 quarantine / scrap bin as the GRN location or warehouse is refused (create and edit)', async () => {
  const { A } = ctx;
  const q = await require('../../../modules/inventory/services/inventoryLocation.service').ensureQuarantine();
  const scrap = await k.fx.location({ locationType: 'scrap', locationCode: 'BRK-SCRAP' });
  const { po } = await k.sentPo({ quantity: 10 });
  refused(await A.post('/inventory/grn', k.grnBody(po, 10, { storageLocation: idOf(q) })), /not a store bin/);
  refused(await A.post('/inventory/grn', { ...k.grnBody(po, 10, { storageLocation: undefined }), receivingWarehouse: idOf(scrap) }), /not a store bin/);
  const grn = await k.draftGrn(po, 10);
  refused(await A.put(`/inventory/grn/${grn._id}`, { items: [{ poItemIndex: 0, receivedQty: 10, storageLocation: idOf(q) }] }), /not a store bin/);
});

test('3.5 a GRN rejected in full (qc_failed) posts: nothing to stock, all to quarantine, PO still waits for everything', async () => {
  const { B } = ctx;
  const { po, itemName } = await k.sentPo({ quantity: 30 });
  const grn = await k.grnInQc(po, 30);
  const res = await B.ok.post(`/inventory/grn/${grn._id}/complete-qc`, k.qcBody(0, 30));
  expect(res.posted).toBe(true);
  const g = await k.grnOf(grn);
  expect(g.grnStatus).toBe('posted');
  expect(await k.totals(itemName)).toMatchObject({ usable: 0, quarantine: 30 });
  expect(await k.poLine(po)).toMatchObject({ receivedQty: 0, pendingQty: 30 });
  const pr = await k.prOf(g.purchaseReturn);
  expect(pr.items[0]).toMatchObject({ rejectedQty: 30, returnQty: 30 });
  await k.step('3.5');
});

test('3.6 receipt dated in the future refused; receipt dated before the PO was sent refused', async () => {
  const { A } = ctx;
  const { po } = await k.sentPo({ quantity: 10 });
  refused(await A.post('/inventory/grn', { ...k.grnBody(po, 10), receiptDate: day(1) }), /future/);
  const old = await A.post('/inventory/grn', { ...k.grnBody(po, 10), receiptDate: day(-400) });
  expect({ status: old.status, note: 'a GRN dated 400 days before its PO existed' }).toEqual({ status: 400, note: expect.any(String) });
});

test('3.7 QC dated before the goods were received is refused', async () => {
  const { B } = ctx;
  const { po } = await k.sentPo({ quantity: 10 });
  const grn = await k.grnInQc(po, 10);
  const res = await B.post(`/inventory/grn/${grn._id}/complete-qc`, { ...k.qcBody(10, 0), qualityCheckDate: day(-30) });
  const g = await GRN.findById(grn._id).lean();
  expect({ status: res.status, qcBeforeReceipt: !!g.qualityCheckDate && new Date(g.qualityCheckDate) < new Date(g.receiptDate) }).toEqual({ status: 400, qcBeforeReceipt: false });
});

test('3.8 Ream bought, Sheets stocked: receipt → reject → keep → dispatch all convert (1 Ream = 500 Sheets)', async () => {
  const { A, B } = ctx;
  const { po, itemName } = await k.reamPo({ quantity: 10, rate: 2000 });
  const { pr } = await k.receive(po, 10, 2);
  expect(await k.totals(itemName)).toMatchObject({ usable: 4000, quarantine: 1000 });
  await B.ok.post(`/inventory/purchase-return/${pr._id}/review`, { note: 'one ream usable after all', lines: k.line(pr, { keep: 1 }) });
  await A.ok.post(`/inventory/purchase-return/${pr._id}/send-to-vendor`, { sendVia: 'manual' });
  await A.ok.post(`/inventory/purchase-return/${pr._id}/goods-returned`, { dispatchChallanNo: 'DC-R' });
  expect(await k.totals(itemName)).toMatchObject({ usable: 4500, quarantine: 0 });
  expect(await k.poLine(po)).toMatchObject({ receivedQty: 9 });
  await k.step('3.8');
});

test('3.9 Ream bought, Sheets stocked: a draft GRN edited before QC keeps its unit conversion (8 Ream = 4000 Sheets)', async () => {
  const { A, B } = ctx;
  const { po, itemName } = await k.reamPo({ quantity: 10, rate: 2000 });
  const grn = await k.draftGrn(po, 10);
  expect((await GRN.findById(grn._id).lean()).items[0]).toMatchObject({ conversionFactor: 500, stockUom: 'Sheets' });
  // The receiver corrects the count before sending it to QC
  await A.ok.put(`/inventory/grn/${grn._id}`, { items: [{ poItemIndex: 0, receivedQty: 8 }] });
  const edited = (await GRN.findById(grn._id).lean()).items[0];
  await A.ok.post(`/inventory/grn/${grn._id}/submit-qc`);
  await B.post(`/inventory/grn/${grn._id}/complete-qc`, k.qcBody(8, 0));
  const rows = await InventoryStock.find({ itemName }).lean();
  expect({ lineAfterEdit: { conversionFactor: edited.conversionFactor, stockUom: edited.stockUom || null }, stock: rows.map((r) => [r.quantity, r.unit]) })
    .toEqual({ lineAfterEdit: { conversionFactor: 500, stockUom: 'Sheets' }, stock: [[4000, 'Sheets']] });
});

test('3.10 a draft edit keeps the challan quantity and still asks for the variance reason when the count differs', async () => {
  const { A } = ctx;
  const { po } = await k.sentPo({ quantity: 100 });
  refused(await A.post('/inventory/grn', k.grnBody(po, 90, { challanQty: 100 })), /Give the reason/);
  const grn = await k.draftGrn(po, 100, { challanQty: 100, hsnCode: '4810' });
  const edit = await A.put(`/inventory/grn/${grn._id}`, { items: [{ poItemIndex: 0, receivedQty: 90 }] });
  const l = (await GRN.findById(grn._id).lean()).items[0];
  expect({ editStatus: edit.status, challanQty: l.challanQty ?? null, hsnCode: l.hsnCode || null })
    .toEqual({ editStatus: 400, challanQty: 100, hsnCode: '4810' });
});

test('3.11 review with Mongo operators / unknown line / negative is refused; nothing moves', async () => {
  const { B } = ctx;
  const { pr, itemName } = await k.rejectedDelivery({ quantity: 20, rejected: 5 });
  const url = `/inventory/purchase-return/${pr._id}/review`;
  refused(await B.post(url, { note: 'operator in qty', lines: [{ lineId: idOf(pr.items[0]._id), keep: { $gt: 0 } }] }));
  refused(await B.post(url, { note: 'operator in id', lines: [{ lineId: { $ne: null }, keep: 1 }] }));
  refused(await B.post(url, { note: 'negative keep', lines: k.line(pr, { keep: -2 }) }));
  refused(await B.post(url, { note: 'unknown line', lines: [{ lineId: idOf(k.fx.userId()), keep: 1 }] }), /no longer on/);
  refused(await B.post(url, { note: 'given twice', lines: [...k.line(pr, { keep: 1 }), ...k.line(pr, { scrap: 1 })] }), /given twice/);
  expect(await k.totals(itemName)).toMatchObject({ usable: 15, quarantine: 5 });
});

test('3.12 goods dispatched with a date in the future is refused', async () => {
  const { A, B } = ctx;
  const { pr } = await k.rejectedDelivery({ quantity: 20, rejected: 5 });
  await A.ok.post(`/inventory/purchase-return/${pr._id}/send-to-vendor`, { sendVia: 'manual' });
  await B.ok.post(`/inventory/purchase-return/${pr._id}/decision`, { type: 'replacement', promisedDate: day(3) });
  const res = await A.post(`/inventory/purchase-return/${pr._id}/goods-returned`, { dispatchDate: day(60), dispatchChallanNo: 'DC-F' });
  expect({ status: res.status, dispatchDate: (await k.prOf(pr)).dispatchDate || null }).toEqual({ status: 400, dispatchDate: null });
});
