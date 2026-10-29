/**
 * BREAK 5: money. Returns and debit notes at the receipt rate (never a later / unsent PO rate), GST and recovered
 * charges, landed cost spread, after-QC released value.
 */
const k = require('./_kit');

const { ctx, idOf, day, line, r2 } = k;
const { InventoryStock, DebitNote, GRN } = k.models;
k.setup();

const quarantineRate = async (itemName) => {
  const q = await k.quarantineBin();
  return r2((await InventoryStock.findOne({ itemName, location: q._id }).lean())?.rate);
};

test('5.1 PO revision opened before the receipt and re-priced while the GRN is in QC (not sent yet): return, quarantine and stock stay at the receipt rate', async () => {
  const { A, B } = ctx;
  const { po, itemName } = await k.sentPo({ quantity: 100, rate: 10, gstPercent: 18 });
  await k.receive(po, 40, 0);
  // The buyer starts a revision (the order in force stays the one the supplier has: rate 10)
  await A.ok.post(`/inventory/purchase-order/${po._id}/revise`, { reason: 'mill asks for a new price list' });
  // Goods arrive while the revision is being prepared (receiving stays open)
  const grn = await k.grnInQc(po, 60);
  expect((await GRN.findById(grn._id).lean()).items[0].rate).toBe(10);
  // The buyer types the new price into the revision; it is not sent to the supplier
  const p = await k.poOf(po);
  const l = p.items[0];
  const put = await A.put(`/inventory/purchase-order/${po._id}`, { items: [{ _id: idOf(l._id), itemType: l.itemType, itemName: l.itemName, quantity: l.quantity, unit: l.unit, rate: 12, gstPercent: l.gstPercent, hsnCode: l.hsnCode, mrItemIndex: 0 }] });
  await B.ok.post(`/inventory/grn/${grn._id}/complete-qc`, k.qcBody(40, 20));
  const g = await k.grnOf(grn);
  const pr = await k.prOf(g.purchaseReturn);
  const usableRow = await InventoryStock.findOne({ itemName, location: ctx.bin._id }).lean();
  expect({ revisionEdit: put.status, grnRate: g.items[0].rate, returnRate: pr.items[0].rate, returnSubtotal: pr.subtotal, quarantineRate: await quarantineRate(itemName), stockRate: r2(usableRow.rate) })
    .toEqual({ revisionEdit: 200, grnRate: 10, returnRate: 10, returnSubtotal: 200, quarantineRate: 10, stockRate: 10 });
});

test('5.2 debit note = qty still owed × receipt rate + GST, + recovered charges; after a part kept on review', async () => {
  const { B } = ctx;
  const { pr } = await k.rejectedDelivery({ quantity: 100, rejected: 30, rate: 10, gstPercent: 18 });
  await B.ok.post(`/inventory/purchase-return/${pr._id}/review`, { note: 'ten usable for the job', lines: line(pr, { keep: 10 }) });
  const decided = await B.ok.post(`/inventory/purchase-return/${pr._id}/decision`, { type: 'debit_note', recoveredCharges: { freight: 50, unloading: 0 } });
  const dn = await k.dnOf(decided.debitNote);
  expect({ lines: dn.items.map((i) => [i.quantity, i.rate, i.amount]), subtotal: dn.subtotal, gst: dn.totalGstAmount, total: dn.totalAmount, cgstEqSgst: dn.cgstAmount === dn.sgstAmount || dn.igstAmount > 0 })
    .toEqual({ lines: [[20, 10, 200], [1, 50, 50]], subtotal: 250, gst: 36, total: 286, cgstEqSgst: true });
  await k.step('5.2');
});

test('5.3 a line discount: GRN, return and debit note at the discounted taxable rate', async () => {
  const { A, B } = ctx;
  ctx.seq += 1;
  const itemName = `Break disc ${ctx.seq}`;
  const po = await A.ok.post('/inventory/purchase-order', {
    supplier: idOf(ctx.supplier), expectedDeliveryDate: day(5),
    items: [{ itemType: 'other', itemName, quantity: 100, unit: 'Kg', rate: 20, discountPercent: 10, gstPercent: 12 }],
  });
  await k.sendPo(po);
  const { grn, pr } = await k.receive(po, 100, 10);
  expect(grn.items[0].rate).toBe(18);
  const decided = await B.ok.post(`/inventory/purchase-return/${pr._id}/decision`, { type: 'debit_note' });
  const dn = await k.dnOf(decided.debitNote);
  expect({ prRate: pr.items[0].rate, dnRate: dn.items[0].rate, subtotal: dn.subtotal, gst: dn.totalGstAmount, stock: (await k.totals(itemName)).value }).toEqual({ prRate: 18, dnRate: 18, subtotal: 180, gst: 21.6, stock: 1800 });
});

test('5.4 landed cost: freight spread over the lines by taxable value; quarantine at the same landed rate; kept goods keep it', async () => {
  const { A, B } = ctx;
  const { po, itemNames } = await k.sentPo({ freight: 150, lines: [{ quantity: 100, rate: 10 }, { quantity: 50, rate: 20 }] });
  const grn = await A.ok.post('/inventory/grn', {
    purchaseOrder: idOf(po), receiptDate: day(0),
    items: [0, 1].map((i) => ({ poItemIndex: i, receivedQty: i ? 50 : 100, storageLocation: idOf(ctx.bin), batchNumber: `LC${i}` })),
  });
  await A.ok.post(`/inventory/grn/${grn._id}/submit-qc`);
  await B.ok.post(`/inventory/grn/${grn._id}/complete-qc`, { items: [{ itemIndex: 0, acceptedQty: 90, rejectedQty: 10, rejectionReasonCode: 'physical_damage' }, { itemIndex: 1, acceptedQty: 50 }] });
  const rateOf = async (name) => r2((await InventoryStock.findOne({ itemName: name, location: ctx.bin._id }).lean()).rate);
  // 1000 and 1000 taxable: 75 freight each → 10.75 and 21.5
  expect({ r0: await rateOf(itemNames[0]), r1: await rateOf(itemNames[1]), q0: await quarantineRate(itemNames[0]) }).toEqual({ r0: 10.75, r1: 21.5, q0: 10.75 });
  const g = await k.grnOf(grn);
  const pr = await k.prOf(g.purchaseReturn);
  await B.ok.post(`/inventory/purchase-return/${pr._id}/review`, { note: 'four usable after all', lines: line(pr, { keep: 4 }) });
  const after = await k.grnOf(grn);
  expect({ rate: await rateOf(itemNames[0]), released: after.afterQc.releasedValue }).toEqual({ rate: 10.75, released: { total: 43, lines: [expect.objectContaining({ quantity: 4, value: 43 })] } });
  expect(g.stockValue.total).toBe(r2(90 * 10.75 + 50 * 21.5));
  await k.step('5.4');
});

test('5.5 dispatching the rejected goods writes off exactly their quarantine value; the debit note claims the PO taxable value', async () => {
  const { A, B } = ctx;
  const { pr, itemName } = await k.rejectedDelivery({ quantity: 100, rejected: 20, rate: 10, freight: 100, gstPercent: 18 });
  const before = await k.totals(itemName);
  expect(before.value).toBe(1100);
  await A.ok.post(`/inventory/purchase-return/${pr._id}/send-to-vendor`, { sendVia: 'manual' });
  const decided = await B.ok.post(`/inventory/purchase-return/${pr._id}/decision`, { type: 'debit_note' });
  await A.ok.post(`/inventory/purchase-return/${pr._id}/goods-returned`, { dispatchChallanNo: 'DC-M' });
  const dn = await DebitNote.findById(idOf(decided.debitNote)).lean();
  expect({ stockValue: (await k.totals(itemName)).value, dnSubtotal: dn.subtotal }).toEqual({ stockValue: 880, dnSubtotal: 200 });
  await k.step('5.5');
});
