/**
 * BREAK 6: the urgent re-order MR raised by a debit note. Only when something was closed short; never twice for one
 * shortage; withdrawn with the debit note when nothing was bought; the original MR's plan counts it once.
 */
const k = require('./_kit');

const { ctx, refused, idOf, day } = k;
const { MaterialRequisition, PurchaseReturn } = k.models;
const Supplier = k.models.Supplier;
k.setup();
afterEach(() => k.fx.setting('over_receipt_tolerance_percent', 0));

const liveReorders = (pr) => MaterialRequisition.find({ sourcePurchaseReturn: pr._id, isReorder: true, mrStatus: { $ne: 'cancelled' }, status: { $ne: 2 } }).lean();
const planOf = async (mrId) => (await ctx.A.ok.get(`/inventory/material-requisition/${idOf(mrId)}/rfq-plan`)).items[0];
const mrLine = async (mrId) => (await ctx.A.ok.get(`/inventory/material-requisition/${idOf(mrId)}`)).items[0];

/** debit note → dispute → withdrawn (cancel): the return opens again */
const withdraw = async (dnId) => {
  await ctx.A.ok.post(`/inventory/debit-note/${dnId}/dispute`, { reason: 'supplier says within tolerance' });
  return ctx.A.post(`/inventory/debit-note/${dnId}/resolve-dispute`, { action: 'cancel', reason: 'joint inspection: goods were fine' });
};

test('6.1 no re-order MR when nothing closed short: goods beyond the order (tolerance) and a replacement already re-delivered', async () => {
  const { A, B } = ctx;
  await k.fx.setting('over_receipt_tolerance_percent', 10);
  const { po } = await k.sentPo({ quantity: 100 });
  const { pr } = await k.receive(po, 110, 10);
  expect(pr.items[0]).toMatchObject({ excessQty: 10 });
  await A.ok.post(`/inventory/purchase-return/${pr._id}/send-to-vendor`, { sendVia: 'manual' });
  const d = await B.ok.post(`/inventory/purchase-return/${pr._id}/decision`, { type: 'debit_note' });
  expect({ status: d.returnStatus, dn: !!d.debitNote, mr: (await liveReorders(pr)).length }).toEqual({ status: 'closed', dn: false, mr: 0 });

  const two = await k.sentPo({ quantity: 50 });
  const { pr: pr2 } = await k.receive(two.po, 50, 10);
  await k.receive(two.po, 10, 0); // the supplier re-sends the 10 before answering
  const d2 = await B.ok.post(`/inventory/purchase-return/${pr2._id}/decision`, { type: 'debit_note' });
  expect({ status: d2.returnStatus, dn: !!d2.debitNote, mr: (await liveReorders(pr2)).length }).toEqual({ status: 'replacement_received', dn: false, mr: 0 });
  await k.step('6.1');
});

test('6.2 debit note → withdrawn → debit note again: one live re-order MR; the original MR plan covers 10 once', async () => {
  const { B } = ctx;
  const { mr, pr, po } = await k.rejectedDelivery({ quantity: 100, rejected: 10 });
  const d1 = await B.ok.post(`/inventory/purchase-return/${pr._id}/decision`, { type: 'debit_note' });
  const mr1 = idOf(d1.urgentRequisition);
  expect(await mrLine(mr)).toMatchObject({ poQty: 90, replacedQty: 10 });
  expect((await withdraw(idOf(d1.debitNote))).status).toBe(200);
  expect((await MaterialRequisition.findById(mr1).lean()).mrStatus).toBe('cancelled');
  expect(await mrLine(mr)).toMatchObject({ poQty: 100, replacedQty: 0 });
  expect(await k.poLine(po)).toMatchObject({ shortClosedQty: 0 });
  await k.step('6.2 withdrawn');
  const d2 = await B.ok.post(`/inventory/purchase-return/${pr._id}/decision`, { type: 'debit_note' });
  expect(idOf(d2.urgentRequisition)).not.toBe(mr1);
  expect((await liveReorders(pr)).map((m) => m.items[0].quantity)).toEqual([10]);
  expect(await mrLine(mr)).toMatchObject({ poQty: 90, replacedQty: 10 });
  expect((await planOf(mr)).toRfq || 0).toBe(0);
  await k.step('6.2 again');
});

test('6.3 withdrawn debit note whose re-order MR is already on an RFQ: the shortage is never owed twice (PO again + live re-order MR)', async () => {
  const { A, B } = ctx;
  const other = await Supplier.create({ supplierName: 'Break Other Mill', gstRegistrationType: 'registered', gstNo: '24BBBBB0000B1Z5', state: 'Gujarat', status: 1, itemTypes: ['other'] });
  const { mr, pr, po, itemName } = await k.rejectedDelivery({ quantity: 100, rejected: 10 });
  const d1 = await B.ok.post(`/inventory/purchase-return/${pr._id}/decision`, { type: 'debit_note' });
  const mr1 = idOf(d1.urgentRequisition);
  await B.ok.post(`/inventory/material-requisition/${mr1}/approve`, { comment: 'buy the 10 again' });
  await B.post(`/inventory/material-requisition/${mr1}/send-for-rfq`);
  await A.ok.post('/inventory/rfq', { materialRequisition: mr1, validUntil: day(5), suppliers: [{ supplier: idOf(other) }], items: [{ itemType: 'other', itemName, quantity: 10, unit: 'Kg', mrItemIndex: 0 }] });
  const res = await withdraw(idOf(d1.debitNote));
  const pol = await k.poLine(po);
  const live = await liveReorders(pr);
  const owedOnPo = pol.pendingQty;
  const owedOnReorder = live.reduce((t, m) => t + m.items[0].quantity, 0);
  // Observed for the report, then the rule: the 10 are expected either from the old PO or from the re-order, not both
  const observed = { withdraw: res.status, message: res.body?.message, poPending: owedOnPo, reorderLive: owedOnReorder, originalLine: await mrLine(mr) };
  let second = null;
  if (res.status < 300) {
    // The supplier then answers "debit note" once more: a second re-order MR for the same 10?
    const d2 = await B.post(`/inventory/purchase-return/${pr._id}/decision`, { type: 'debit_note' });
    second = { status: d2.status, liveReorders: (await liveReorders(pr)).map((m) => [m.requisitionNo, m.items[0].quantity]) };
  }
  // Either the withdrawal is refused (the re-order is being bought), or afterwards the shortage is owed once and the
  // return can still be settled by a debit note (one re-order MR)
  const originalCover = observed.originalLine.poQty + observed.originalLine.replacedQty;
  expect({ owedTwice: owedOnPo >= 10 && owedOnReorder >= 10, originalCover, secondDebitNote: second ? second.status < 300 : true, reorderMrsAfterSecondDn: second ? second.liveReorders.length : 1 })
    .toEqual({ owedTwice: false, originalCover: 100, secondDebitNote: true, reorderMrsAfterSecondDn: 1 });
});

test('6.4 withdrawn debit note whose re-order was already ordered on a PO: the withdrawal is refused, nothing changes', async () => {
  const { A, B } = ctx;
  const other = await Supplier.create({ supplierName: 'Break PO Mill', gstRegistrationType: 'registered', gstNo: '24CCCCC0000C1Z5', state: 'Gujarat', status: 1, itemTypes: ['other'] });
  const { pr, po, itemName } = await k.rejectedDelivery({ quantity: 100, rejected: 10 });
  const d1 = await B.ok.post(`/inventory/purchase-return/${pr._id}/decision`, { type: 'debit_note' });
  const mr1 = idOf(d1.urgentRequisition);
  await B.ok.post(`/inventory/material-requisition/${mr1}/approve`, { comment: 'buy the 10 again' });
  await B.post(`/inventory/material-requisition/${mr1}/send-for-rfq`);
  await A.ok.post('/inventory/purchase-order', { supplier: idOf(other), materialRequisition: mr1, expectedDeliveryDate: day(5), items: [{ itemType: 'other', itemName, quantity: 10, unit: 'Kg', rate: 11, mrItemIndex: 0 }] });
  await A.ok.post(`/inventory/debit-note/${idOf(d1.debitNote)}/dispute`, { reason: 'supplier says within tolerance' });
  refused(await A.post(`/inventory/debit-note/${idOf(d1.debitNote)}/resolve-dispute`, { action: 'cancel', reason: 'joint inspection: fine' }), /already ordered again/);
  expect(await k.poLine(po)).toMatchObject({ shortClosedQty: 10 });
  expect((await MaterialRequisition.findById(mr1).lean()).mrStatus).not.toBe('cancelled');
  expect((await PurchaseReturn.findById(pr._id).lean()).returnStatus).toBe('debit_note_raised');
  await k.step('6.4');
});

test('6.5 the re-order MR asks for exactly the debited quantity, in the PO unit, linked to the original MR', async () => {
  const { A, B } = ctx;
  const { mr, pr } = await k.rejectedDelivery({ quantity: 100, rejected: 30 });
  await B.ok.post(`/inventory/purchase-return/${pr._id}/review`, { note: 'keep 5, scrap 5', lines: k.line(pr, { keep: 5, scrap: 5 }) });
  await A.ok.post(`/inventory/purchase-return/${pr._id}/send-to-vendor`, { sendVia: 'manual' });
  const d = await B.ok.post(`/inventory/purchase-return/${pr._id}/decision`, { type: 'debit_note' });
  const re = await MaterialRequisition.findById(idOf(d.urgentRequisition)).lean();
  expect({ qty: re.items[0].quantity, unit: re.items[0].unit, parent: idOf(re.parentRequisition), reorder: re.isReorder }).toEqual({ qty: 20, unit: 'Kg', parent: idOf(mr._id), reorder: true });
  // Original MR: 75 received (70 + 5 kept), 5 scrapped and 20 debited no longer on order
  expect(await mrLine(mr)).toMatchObject({ poQty: 75, replacedQty: 20 });
  await k.step('6.5');
});

test('6.6 bought in Ream for an MR in Sheets: the re-order MR covers the debited Sheets on the original line, never bought twice', async () => {
  const { A, B } = ctx;
  ctx.seq += 1;
  const paper = await k.models.Paper.create({ quality: `Break Ream MR ${ctx.seq}`, gsm: 300, stockUom: 'Sheets', purchaseUoms: [{ uom: 'Ream', conversionFactor: 500 }], status: 1 });
  const itemName = `Break Ream MR ${ctx.seq} - 300 GSM`;
  const mr = await A.ok.post('/inventory/material-requisition', {
    origin: 'advance_purchase', purpose: { category: 'safety_stock', text: 'buffer' }, requestingDepartment: 'production', requiredDate: day(10),
    items: [{ itemType: 'paper', item: idOf(paper), itemModel: 'Paper', itemName, quantity: 1000, unit: 'Sheets' }],
  });
  await A.ok.post(`/inventory/material-requisition/${mr._id}/submit`);
  await B.ok.post(`/inventory/material-requisition/${mr._id}/approve`, { comment: 'approved for the test' });
  await B.post(`/inventory/material-requisition/${mr._id}/send-for-rfq`);
  const po = await A.ok.post('/inventory/purchase-order', {
    supplier: idOf(ctx.supplier), materialRequisition: mr._id, expectedDeliveryDate: day(5),
    items: [{ itemType: 'paper', item: idOf(paper), itemModel: 'Paper', itemName, quantity: 2, unit: 'Ream', rate: 2000, gstPercent: 12, hsnCode: '4810', mrItemIndex: 0 }],
  });
  await k.sendPo(po);
  // 2 Ream (1,000 Sheets) received, 0.4 Ream (200 Sheets) rejected and settled by a debit note
  const { pr } = await k.receive(await k.poOf(po), 2, 0.4);
  await A.ok.post(`/inventory/purchase-return/${pr._id}/send-to-vendor`, { sendVia: 'manual' });
  const d = await B.ok.post(`/inventory/purchase-return/${pr._id}/decision`, { type: 'debit_note' });
  const re = await MaterialRequisition.findById(idOf(d.urgentRequisition)).lean();
  expect([re.items[0].quantity, re.items[0].unit, re.items[0].conversionFactor]).toEqual([0.4, 'Ream', 500]);
  // The original MR: it needs 800 (1,000 less the 200 the re-order covers, not 0.4) and has nothing left to buy (before:
  // 999.6 needed and 199.6 to buy, the 200 Sheets bought twice)
  const plan = await planOf(mr);
  expect([plan.need, plan.toBuy]).toEqual([800, 0]);
  await k.step('6.6');
});
