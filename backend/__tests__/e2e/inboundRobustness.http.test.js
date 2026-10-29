/**
 * Inbound robustness (adversarial audit 2026-10-22, each case reproduced first, then fixed): GRN → QC → purchase
 * return → Material Review → debit note → quarantine.
 *   1. a review scrap is not subtracted twice from what the supplier still owes (replacement closes the return)
 *   2. no supplier decision while part of the return is in retest (the retest could never be recorded after)
 *   3. goods a return holds in quarantine are not adjusted away; keeping never creates stock from nothing
 *   4. the same review sent twice at once is applied once (the second gets 409)
 *   5. a dispute and a settlement of a debit note at the same moment never both succeed
 *   6. a replacement delivery with its own rejections: once the PO line has all it ordered, the later return closes
 *   7. review quantities at QC's precision (2.125 Kg can be kept in full)
 */
const { setup, ctx, rejectedDelivery, receive, quarantine, rowAt, usable, inQuarantine, poLine, prOf, line, day, idOf, r2 } = require('../helpers/inbound');
const { expectConsistent } = require('../helpers/invariants');

setup();

test('1. scrap 5 of 30 on review, the supplier replaces the other 25: the return closes; no debit note for them', async () => {
  const { A, B } = ctx;
  const { po, pr } = await rejectedDelivery({ quantity: 100, rejected: 30 });
  await B.ok.post(`/inventory/purchase-return/${pr._id}/review`, { note: 'Five sheets torn beyond use', lines: line(pr, { scrap: 5 }) });
  // The scrap's short close is kept apart from a debit note's
  expect((await prOf(pr)).items[0]).toMatchObject({ returnQty: 25, scrappedQty: 5, scrapClosedQty: 5, shortClosedQty: 0 });
  expect(await poLine(po)).toMatchObject({ receivedQty: 70, shortClosedQty: 5, pendingQty: 25 });
  await A.ok.post(`/inventory/purchase-return/${pr._id}/send-to-vendor`, { sendVia: 'manual' });
  await B.ok.post(`/inventory/purchase-return/${pr._id}/decision`, { type: 'replacement', promisedDate: day(3) });
  await receive(po, 25, 0, 'REPL1');
  expect(await poLine(po)).toMatchObject({ receivedQty: 95, shortClosedQty: 5, pendingQty: 0 });
  const after = await prOf(pr);
  expect({ replacedQty: after.items[0].replacedQty, returnStatus: after.returnStatus }).toEqual({ replacedQty: 25, returnStatus: 'replacement_received' });
  // Nothing is left to debit
  expect((await B.post(`/inventory/purchase-return/${pr._id}/switch-to-debit-note`, { reason: 'replacement incomplete' })).status).toBe(400);
  await expectConsistent('replaced after scrap');
});

test('2. no decision while a retest is open (debit note or replacement); the retest is then recorded normally', async () => {
  const { A, B } = ctx;
  for (const decision of [{ type: 'debit_note' }, { type: 'replacement', promisedDate: day(3) }]) {
    // eslint-disable-next-line no-await-in-loop
    const { grn, pr } = await rejectedDelivery({ quantity: 100, rejected: 30 });
    // eslint-disable-next-line no-await-in-loop
    await B.ok.post(`/inventory/purchase-return/${pr._id}/review`, { note: 'Thickness to be re-measured', lines: line(pr, { retest: 5 }) });
    // eslint-disable-next-line no-await-in-loop
    const decided = await B.post(`/inventory/purchase-return/${pr._id}/decision`, decision);
    expect(decided.status).toBe(400);
    expect(decided.body.message).toMatch(/re-tested/);
    // eslint-disable-next-line no-await-in-loop
    const ret = await prOf(pr);
    expect(ret.returnStatus).toBe('draft');
    // eslint-disable-next-line no-await-in-loop
    expect((await A.post(`/inventory/purchase-return/${pr._id}/retest-result`, { note: 'all good', lines: line(ret, { passed: 5, failed: 0 }) })).status).toBe(200);
    // eslint-disable-next-line no-await-in-loop
    expect((await A.ok.get(`/inventory/grn/${grn._id}`)).retestPending).toBe(false);
  }
  await expectConsistent('retest then decision');
});

const writeOff = async (row, qty) => {
  const { A } = ctx;
  const adj = await A.post('/inventory/adjustments', {
    adjustmentType: 'write_off', reasonCode: 'damaged', reasonDescription: 'rats in quarantine',
    items: [{ itemType: row.itemType, itemName: row.itemName, inventoryStock: String(row._id), location: String(row.location), batchNumber: row.batchNumber, unit: row.unit, adjustmentQty: -qty }],
  });
  if (adj.status !== 201 && adj.status !== 200) return adj;
  const id = adj.body.data._id || adj.body.data.data?._id;
  await A.ok.post(`/inventory/adjustments/${id}/submit`);
  return A.post(`/inventory/adjustments/${id}/post`);
};

test('3. goods a return holds are not adjusted away; keeping (review or cancel as kept) never changes the item total', async () => {
  const { B } = ctx;
  for (const keep of ['review', 'cancel']) {
    // eslint-disable-next-line no-await-in-loop
    const { itemName, pr, batch, qBatch } = await rejectedDelivery({ quantity: 100, rejected: 30 });
    // eslint-disable-next-line no-await-in-loop
    const qRow = await rowAt(itemName, (await quarantine())._id, qBatch);
    // eslint-disable-next-line no-await-in-loop
    const posted = await writeOff(qRow, 10);
    expect(posted.status).toBe(400);
    expect(posted.body.message).toMatch(/wait for an open purchase return/);
    // eslint-disable-next-line no-await-in-loop
    const before = r2((await usable(itemName, batch)) + (await inQuarantine(itemName, qBatch)));
    // eslint-disable-next-line no-await-in-loop
    if (keep === 'review') await B.ok.post(`/inventory/purchase-return/${pr._id}/review`, { note: 'Production will use them all', lines: line(pr, { keep: 30 }) });
    // eslint-disable-next-line no-await-in-loop
    else await B.ok.post(`/inventory/purchase-return/${pr._id}/cancel`, { reason: 'Production will use them', disposition: 'kept' });
    // eslint-disable-next-line no-await-in-loop
    expect({ before, after: r2((await usable(itemName, batch)) + (await inQuarantine(itemName, qBatch))), bin: await usable(itemName, batch), quarantine: await inQuarantine(itemName, qBatch) })
      .toEqual({ before: 100, after: 100, bin: 100, quarantine: 0 });
  }
  await expectConsistent('quarantine guarded');
});

test('4. the same review sent twice at once is applied once', async () => {
  const { B } = ctx;
  for (const part of [{ keep: 10 }, { scrap: 10 }]) {
    // eslint-disable-next-line no-await-in-loop
    const { po, pr } = await rejectedDelivery({ quantity: 100, rejected: 30 });
    const body = { note: 'Ten sheets decided at once', lines: line(pr, part) };
    // eslint-disable-next-line no-await-in-loop
    const [a, b] = await Promise.all([B.post(`/inventory/purchase-return/${pr._id}/review`, body), B.post(`/inventory/purchase-return/${pr._id}/review`, body)]);
    // eslint-disable-next-line no-await-in-loop
    const ret = await prOf(pr);
    // eslint-disable-next-line no-await-in-loop
    const pol = await poLine(po);
    expect({ statuses: [a.status, b.status].sort(), kept: ret.items[0].keptQty, scrapped: ret.items[0].scrappedQty, returnQty: ret.items[0].returnQty, received: pol.receivedQty, closedShort: pol.shortClosedQty })
      .toEqual({ statuses: [200, 409], kept: part.keep || 0, scrapped: part.scrap || 0, returnQty: 20, received: 70 + (part.keep || 0), closedShort: part.scrap || 0 });
  }
  // A page that showed an older review is refused too
  const { pr } = await rejectedDelivery({ quantity: 50, rejected: 10 });
  await B.ok.post(`/inventory/purchase-return/${pr._id}/review`, { note: 'first review', lines: line(pr, { keep: 2 }), reviewSeq: 0 });
  expect((await B.post(`/inventory/purchase-return/${pr._id}/review`, { note: 'stale page', lines: line(pr, { keep: 2 }), reviewSeq: 0 })).status).toBe(409);
  await expectConsistent('double review');
});

test('5. a debit note dispute and a settlement at the same moment never both succeed', async () => {
  const { A, B } = ctx;
  for (let i = 0; i < 8; i += 1) {
    // eslint-disable-next-line no-await-in-loop
    const { pr } = await rejectedDelivery({ quantity: 50, rejected: 10 });
    // eslint-disable-next-line no-await-in-loop
    const decided = await B.ok.post(`/inventory/purchase-return/${pr._id}/decision`, { type: 'debit_note' });
    const dnId = idOf(decided.debitNote);
    // eslint-disable-next-line no-await-in-loop
    await Promise.all([
      new Promise((r) => setTimeout(r, i * 3)).then(() => A.post(`/inventory/debit-note/${dnId}/dispute`, { reason: 'supplier says within tolerance' })),
      B.post(`/inventory/debit-note/${dnId}/settle`, { settledAmount: 40, settledAgainst: 'Bill 1' }),
    ]);
    // eslint-disable-next-line no-await-in-loop
    const dn = await A.ok.get(`/inventory/debit-note/${dnId}`);
    expect({ try: i, disputedWithMoney: dn.debitNoteStatus === 'disputed' && dn.settledAmount > 0 }).toEqual({ try: i, disputedWithMoney: false });
  }
});

test('6. a replacement delivery with its own rejections: once the PO line has all it ordered, the later return closes too', async () => {
  const { A, B } = ctx;
  const { po, pr: r1 } = await rejectedDelivery({ quantity: 100, rejected: 30 });
  await A.ok.post(`/inventory/purchase-return/${r1._id}/send-to-vendor`, { sendVia: 'manual' });
  await B.ok.post(`/inventory/purchase-return/${r1._id}/decision`, { type: 'replacement', promisedDate: day(3) });
  const g2 = await receive(po, 30, 10, 'R2LOT');
  const r2ret = await prOf(idOf(g2.purchaseReturn));
  await A.ok.post(`/inventory/purchase-return/${r2ret._id}/send-to-vendor`, { sendVia: 'manual' });
  await B.ok.post(`/inventory/purchase-return/${r2ret._id}/decision`, { type: 'replacement', promisedDate: day(3) });
  await receive(po, 10, 0, 'R3LOT');
  const pol = await poLine(po);
  const more = await A.post('/inventory/grn', { purchaseOrder: po._id, receiptDate: day(0), items: [{ poItemIndex: 0, receivedQty: 10, storageLocation: String(ctx.bin._id) }] });
  expect({ po: { receivedQty: pol.receivedQty, pendingQty: pol.pendingQty }, r1: (await prOf(r1)).returnStatus, r2: (await prOf(r2ret)).returnStatus, moreGoods: more.status })
    .toEqual({ po: { receivedQty: 100, pendingQty: 0 }, r1: 'replacement_received', r2: 'replacement_received', moreGoods: 400 });
  await expectConsistent('chain');
});

test('7. 2.125 Kg rejected can be kept in full (review at QC precision)', async () => {
  const { B } = ctx;
  const { itemName, pr, qBatch } = await rejectedDelivery({ quantity: 10, rejected: 2.125 });
  await B.ok.post(`/inventory/purchase-return/${pr._id}/review`, { note: 'Production will use them all', lines: line(pr, { keep: 2.125 }) });
  const ret = await prOf(pr);
  expect(ret.items[0]).toMatchObject({ keptQty: 2.125, returnQty: 0 });
  expect(ret.returnStatus).toBe('closed');
  expect(await inQuarantine(itemName, qBatch)).toBe(0);
  await expectConsistent('precision');
});
