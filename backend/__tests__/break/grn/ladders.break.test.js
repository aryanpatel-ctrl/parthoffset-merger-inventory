/**
 * BREAK 7: long ladders, the shared invariants after every rung (stock = ledger, value = qty × rate, PO received =
 * posted GRNs + kept goods, MR poQty).
 */
const k = require('./_kit');

const { ctx, idOf, day, line } = k;
const { PurchaseReturn, MaterialRequisition } = k.models;
k.setup();

test('7.1 GRN → reject 30 → review keep 5 / retest 10 / scrap 5 → retest 6 pass 4 fail → send → replacement → replacement GRN with its own rejections → last replacement → both returns closed → dispatched', async () => {
  const { A, B } = ctx;
  const { mr, po, itemName } = await k.sentPo({ quantity: 100 });
  const { grn, pr } = await k.receive(po, 100, 30);
  await k.step('7.1 a posted');
  await B.ok.post(`/inventory/purchase-return/${pr._id}/review`, { note: 'keep five, re-measure ten, scrap five', lines: line(pr, { keep: 5, retest: 10, scrap: 5 }) });
  expect(await k.poLine(po)).toMatchObject({ receivedQty: 75, shortClosedQty: 5, pendingQty: 20 });
  expect((await k.grnOf(grn)).retestPending).toBe(true);
  await k.step('7.1 b reviewed');
  await A.ok.post(`/inventory/purchase-return/${pr._id}/retest-result`, { note: 'six within tolerance', lines: line(pr, { passed: 6, failed: 4 }) });
  expect((await k.prOf(pr)).items[0]).toMatchObject({ returnQty: 14, keptQty: 11, scrappedQty: 5, retestQty: 0 });
  expect(await k.totals(itemName)).toMatchObject({ usable: 81, quarantine: 14 });
  await k.step('7.1 c retest');
  await A.ok.post(`/inventory/purchase-return/${pr._id}/send-to-vendor`, { sendVia: 'manual' });
  await B.ok.post(`/inventory/purchase-return/${pr._id}/decision`, { type: 'replacement', promisedDate: day(4) });
  await k.step('7.1 d replacement chosen');
  const { pr: pr2 } = await k.receive(po, 14, 4, { batchNumber: 'L71-R1' });
  expect((await k.prOf(pr)).items[0].replacedQty).toBe(10);
  expect(pr2.items[0]).toMatchObject({ rejectedQty: 4, excessQty: 0 });
  await k.step('7.1 e replacement 1');
  await A.ok.post(`/inventory/purchase-return/${pr2._id}/send-to-vendor`, { sendVia: 'manual' });
  await B.ok.post(`/inventory/purchase-return/${pr2._id}/decision`, { type: 'replacement', promisedDate: day(4) });
  await k.receive(po, 4, 0, { batchNumber: 'L71-R2' });
  const [p1, p2] = [await k.prOf(pr), await k.prOf(pr2)];
  expect({ p1: p1.returnStatus, p2: p2.returnStatus }).toEqual({ p1: 'replacement_received', p2: 'replacement_received' });
  expect(await k.poLine(po)).toMatchObject({ receivedQty: 95, shortClosedQty: 5, pendingQty: 0 });
  await k.step('7.1 f replaced');
  await A.ok.post(`/inventory/purchase-return/${pr._id}/goods-returned`, { dispatchChallanNo: 'DC-71a' });
  await A.ok.post(`/inventory/purchase-return/${pr2._id}/goods-returned`, { dispatchChallanNo: 'DC-71b' });
  expect(await k.totals(itemName)).toMatchObject({ usable: 95, quarantine: 0 });
  expect((await ctx.A.ok.get(`/inventory/material-requisition/${mr._id}`)).items[0]).toMatchObject({ poQty: 95 });
  // A further delivery is refused (the line has all it ordered)
  expect((await A.post('/inventory/grn', k.grnBody(po, 1))).status).toBe(400);
  await k.step('7.1 g dispatched');
});

test('7.2 GRN → reject 20 → send → debit note (+ re-order MR) → dispute → withdrawn (MR cancelled) → replacement → replacement GRN → dispatched', async () => {
  const { A, B } = ctx;
  const { mr, po, pr, itemName } = await k.rejectedDelivery({ quantity: 80, rejected: 20 });
  await A.ok.post(`/inventory/purchase-return/${pr._id}/send-to-vendor`, { sendVia: 'manual' });
  const d = await B.ok.post(`/inventory/purchase-return/${pr._id}/decision`, { type: 'debit_note' });
  const reId = idOf(d.urgentRequisition);
  expect(await k.poLine(po)).toMatchObject({ receivedQty: 60, shortClosedQty: 20, pendingQty: 0 });
  await k.step('7.2 a debit note');
  await A.ok.post(`/inventory/debit-note/${idOf(d.debitNote)}/dispute`, { reason: 'supplier disputes the damage' });
  await k.step('7.2 b disputed');
  await A.ok.post(`/inventory/debit-note/${idOf(d.debitNote)}/resolve-dispute`, { action: 'cancel', reason: 'we agree to replacement instead' });
  expect((await MaterialRequisition.findById(reId).lean()).mrStatus).toBe('cancelled');
  expect(await k.poLine(po)).toMatchObject({ shortClosedQty: 0, pendingQty: 20 });
  await k.step('7.2 c withdrawn');
  await B.ok.post(`/inventory/purchase-return/${pr._id}/decision`, { type: 'replacement', promisedDate: day(5) });
  await k.receive(po, 20, 0, { batchNumber: 'L72-R' });
  expect((await k.prOf(pr)).returnStatus).toBe('replacement_received');
  await A.ok.post(`/inventory/purchase-return/${pr._id}/goods-returned`, { dispatchChallanNo: 'DC-72' });
  expect(await k.totals(itemName)).toMatchObject({ usable: 80, quarantine: 0 });
  expect((await ctx.A.ok.get(`/inventory/material-requisition/${mr._id}`)).items[0]).toMatchObject({ poQty: 80, replacedQty: 0 });
  await k.step('7.2 d replaced');
});

test('7.3 GRN reject → cancel (draft return goes with it) → amend → QC rejects differently → return scrapped → GRN cancelled again (short close given back) → amend → accept all', async () => {
  const { A, B } = ctx;
  const { po, itemName } = await k.sentPo({ quantity: 50 });
  const { grn, pr } = await k.receive(po, 50, 10);
  await A.ok.post(`/inventory/grn/${grn._id}/cancel`, { reason: 'wrong batch recorded' });
  expect((await PurchaseReturn.findById(pr._id).lean()).returnStatus).toBe('cancelled');
  expect(await k.totals(itemName)).toMatchObject({ usable: 0, quarantine: 0 });
  await k.step('7.3 a cancelled');
  const am1 = await A.ok.post(`/inventory/grn/${grn._id}/amend`);
  await A.ok.post(`/inventory/grn/${am1._id}/submit-qc`);
  await B.ok.post(`/inventory/grn/${am1._id}/complete-qc`, k.qcBody(45, 5));
  const g1 = await k.grnOf(am1);
  await B.ok.post(`/inventory/purchase-return/${idOf(g1.purchaseReturn)}/cancel`, { reason: 'soaked, thrown away', disposition: 'scrapped' });
  expect(await k.poLine(po)).toMatchObject({ receivedQty: 45, shortClosedQty: 5, pendingQty: 0 });
  await k.step('7.3 b scrapped');
  await A.ok.post(`/inventory/grn/${am1._id}/cancel`, { reason: 'the whole delivery was the wrong grade' });
  expect(await k.poLine(po)).toMatchObject({ receivedQty: 0, shortClosedQty: 0, pendingQty: 50 });
  expect(await k.totals(itemName)).toMatchObject({ usable: 0, quarantine: 0 });
  await k.step('7.3 c cancelled again');
  const am2 = await A.ok.post(`/inventory/grn/${am1._id}/amend`);
  await A.ok.post(`/inventory/grn/${am2._id}/submit-qc`);
  await B.ok.post(`/inventory/grn/${am2._id}/complete-qc`, k.qcBody(50, 0));
  expect(await k.poLine(po)).toMatchObject({ receivedQty: 50, pendingQty: 0 });
  expect(await k.totals(itemName)).toMatchObject({ usable: 50, quarantine: 0, value: 500 });
  await k.step('7.3 d accepted');
});

test('7.4 supplier link ladder: dispute → upheld → replacement by link → switch to debit note after a partial replacement', async () => {
  const { A, B } = ctx;
  const { po, pr, itemName } = await k.rejectedDelivery({ quantity: 60, rejected: 20 });
  await A.ok.post(`/inventory/purchase-return/${pr._id}/send-to-vendor`, { sendVia: 'manual' });
  const token = await k.tokenOf(pr);
  expect((await k.portalDecide(token, { type: 'dispute', disputeReason: 'Shade is within the agreed band' })).status).toBe(200);
  await k.step('7.4 a disputed');
  await B.ok.post(`/inventory/purchase-return/${pr._id}/resolve-supplier-dispute`, { accept: false, reason: 'lab report shows the shade off' });
  expect((await k.portalDecide(token, { type: 'replacement', promisedDate: day(6) })).status).toBe(200);
  await k.receive(po, 8, 0, { batchNumber: 'L74-R' });
  expect((await k.prOf(pr)).items[0].replacedQty).toBe(8);
  await k.step('7.4 b partial replacement');
  const sw = await B.ok.post(`/inventory/purchase-return/${pr._id}/switch-to-debit-note`, { reason: 'the mill cannot make the rest' });
  const dn = await k.dnOf(sw.debitNote);
  expect({ qty: dn.items[0].quantity, sub: dn.subtotal }).toEqual({ qty: 12, sub: 120 });
  expect(await k.poLine(po)).toMatchObject({ receivedQty: 48, shortClosedQty: 12, pendingQty: 0 });
  await A.ok.post(`/inventory/purchase-return/${pr._id}/goods-returned`, { dispatchChallanNo: 'DC-74' });
  await A.ok.post(`/inventory/debit-note/${dn._id}/settle`, { settledAmount: dn.totalAmount, settledAgainst: 'Bill 74' });
  expect((await k.prOf(pr)).returnStatus).toBe('closed');
  expect(await k.totals(itemName)).toMatchObject({ usable: 48, quarantine: 0 });
  await k.step('7.4 c closed');
});
