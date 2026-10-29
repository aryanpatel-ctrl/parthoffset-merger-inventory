/**
 * BREAK 1: wrong order. Every action done at the wrong moment must be refused (4xx, nothing changed) and leave the
 * shared invariants true.
 */
const k = require('./_kit');

const { ctx, refused, idOf, day, line } = k;
const { InventoryStock } = k.models;
k.setup();

test('1.1 complete QC on a draft, post a draft / pending-QC GRN, post twice, reset QC after posting', async () => {
  const { A, B } = ctx;
  const { po, itemName } = await k.sentPo({ quantity: 50 });
  const grn = await k.draftGrn(po, 50);
  refused(await B.post(`/inventory/grn/${grn._id}/complete-qc`, k.qcBody(50, 0)), /Cannot complete QC .*draft/);
  refused(await A.post(`/inventory/grn/${grn._id}/post`), /Finish the quality check/);
  await A.ok.post(`/inventory/grn/${grn._id}/submit-qc`);
  refused(await A.post(`/inventory/grn/${grn._id}/post`), /Finish the quality check/);
  refused(await A.post(`/inventory/grn/${grn._id}/submit-qc`), /Cannot submit GRN in 'pending_qc'/);
  await B.ok.post(`/inventory/grn/${grn._id}/complete-qc`, k.qcBody(50, 0));
  refused(await A.post(`/inventory/grn/${grn._id}/post`), /already completed/);
  refused(await B.post(`/inventory/grn/${grn._id}/reset-qc`), /already posted/);
  refused(await B.post(`/inventory/grn/${grn._id}/complete-qc`, k.qcBody(40, 10)), /Cannot complete QC .*posted/);
  expect(await k.totals(itemName)).toMatchObject({ usable: 50, quarantine: 0 });
  await k.step('1.1');
});

test('1.2 skip QC on a GRN that needs QC is refused; edit of the receipt in QC is refused; delete of a non-draft refused', async () => {
  const { A } = ctx;
  const { po } = await k.sentPo({ quantity: 20 });
  const grn = await k.draftGrn(po, 20);
  refused(await A.post(`/inventory/grn/${grn._id}/skip-qc`), /needs a quality check/);
  await A.ok.post(`/inventory/grn/${grn._id}/submit-qc`);
  refused(await A.post(`/inventory/grn/${grn._id}/skip-qc`), /needs a quality check/);
  refused(await A.put(`/inventory/grn/${grn._id}`, { items: [{ poItemIndex: 0, receivedQty: 5 }] }), /is in quality check/);
  refused(await A.delete(`/inventory/grn/${grn._id}`), /Only a draft GRN can be deleted/);
  expect((await k.grnOf(grn)).grnStatus).toBe('pending_qc');
});

test('1.3 cancel a posted GRN whose goods were issued is refused; stock, PO and return unchanged', async () => {
  const { A } = ctx;
  const { po, itemName } = await k.sentPo({ quantity: 40 });
  const { grn } = await k.receive(po, 40, 0);
  // 30 issued to production (straight through the ledger, as an issue does)
  const row = await InventoryStock.findOne({ itemName, location: ctx.bin._id }).lean();
  await require('../../../modules/inventory/services/stockLedger.service').postStockMovement({ stockId: row._id, qty: -30, transactionType: 'issue', movementType: 'issue', userId: ctx.Auser._id, referenceType: 'MaterialIssue', referenceId: k.fx.userId(), idempotencyKey: `break:issue:${grn._id}` });
  refused(await A.post(`/inventory/grn/${grn._id}/cancel`, { reason: 'wrong delivery note' }), /cannot be cancelled.*already issued|Not enough stock/);
  expect((await k.grnOf(grn)).grnStatus).toBe('posted');
  expect(await k.poLine(po)).toMatchObject({ receivedQty: 40 });
  expect(await k.totals(itemName)).toMatchObject({ usable: 10 });
  await k.step('1.3');
});

test('1.4 review beyond the rejected quantity (one shot and over two reviews) is refused', async () => {
  const { B } = ctx;
  const { pr, po } = await k.rejectedDelivery({ quantity: 100, rejected: 30 });
  refused(await B.post(`/inventory/purchase-return/${pr._id}/review`, { note: 'too much at once', lines: line(pr, { keep: 31 }) }), /more than the 30/);
  await B.ok.post(`/inventory/purchase-return/${pr._id}/review`, { note: 'first part kept', lines: line(pr, { keep: 20 }) });
  refused(await B.post(`/inventory/purchase-return/${pr._id}/review`, { note: 'second part kept', lines: line(pr, { keep: 6, scrap: 5 }) }), /more than the 10/);
  const after = await k.prOf(pr);
  expect(after.items[0]).toMatchObject({ keptQty: 20, scrappedQty: 0, returnQty: 10 });
  expect(await k.poLine(po)).toMatchObject({ receivedQty: 90 });
  await k.step('1.4');
});

test('1.5 retest result with no retest open; send with a retest open; decision with a retest open', async () => {
  const { A, B } = ctx;
  const { pr } = await k.rejectedDelivery({ quantity: 50, rejected: 10 });
  refused(await A.post(`/inventory/purchase-return/${pr._id}/retest-result`, { lines: line(pr, { passed: 1, failed: 0 }) }), /Nothing .* waiting for a retest/);
  await B.ok.post(`/inventory/purchase-return/${pr._id}/review`, { note: 'measure again', lines: line(pr, { retest: 4 }) });
  refused(await A.post(`/inventory/purchase-return/${pr._id}/send-to-vendor`, { sendVia: 'manual' }), /re-tested/);
  refused(await B.post(`/inventory/purchase-return/${pr._id}/decision`, { type: 'debit_note' }), /re-tested/);
  refused(await B.post(`/inventory/purchase-return/${pr._id}/cancel`, { reason: 'production uses them', disposition: 'kept' }), /re-tested/);
  expect((await k.prOf(pr)).returnStatus).toBe('draft');
  await k.step('1.5');
});

test('1.6 decision twice; goods dispatched on a draft; dispatch twice moves stock once', async () => {
  const { A, B } = ctx;
  const { pr, itemName } = await k.rejectedDelivery({ quantity: 50, rejected: 10 });
  refused(await A.post(`/inventory/purchase-return/${pr._id}/goods-returned`, { dispatchChallanNo: 'DC-0' }), /Send the return/);
  await A.ok.post(`/inventory/purchase-return/${pr._id}/send-to-vendor`, { sendVia: 'manual' });
  refused(await A.post(`/inventory/purchase-return/${pr._id}/send-to-vendor`, { sendVia: 'manual' }), /already sent/);
  await B.ok.post(`/inventory/purchase-return/${pr._id}/decision`, { type: 'replacement', promisedDate: day(3) });
  refused(await B.post(`/inventory/purchase-return/${pr._id}/decision`, { type: 'debit_note' }), /already has a decision|cannot take a decision/);
  await A.ok.post(`/inventory/purchase-return/${pr._id}/goods-returned`, { dispatchChallanNo: 'DC-1' });
  await A.ok.post(`/inventory/purchase-return/${pr._id}/goods-returned`, { dispatchChallanNo: 'DC-1b' });
  expect(await k.totals(itemName)).toMatchObject({ usable: 40, quarantine: 0 });
  expect((await k.prOf(pr)).dispatchChallanNo).toBe('DC-1b');
  await k.step('1.6');
});

test('1.7 switch to debit note when nothing is missing / not waiting for a replacement is refused', async () => {
  const { A, B } = ctx;
  const { po, pr } = await k.rejectedDelivery({ quantity: 50, rejected: 10 });
  refused(await B.post(`/inventory/purchase-return/${pr._id}/switch-to-debit-note`, { reason: 'supplier is late' }), /not waiting for a replacement/);
  await A.ok.post(`/inventory/purchase-return/${pr._id}/send-to-vendor`, { sendVia: 'manual' });
  await B.ok.post(`/inventory/purchase-return/${pr._id}/decision`, { type: 'replacement', promisedDate: day(3) });
  await k.receive(po, 10, 0);
  expect((await k.prOf(pr)).returnStatus).toBe('replacement_received');
  refused(await B.post(`/inventory/purchase-return/${pr._id}/switch-to-debit-note`, { reason: 'supplier is late' }), /already replaced/);
  await k.step('1.7');
});

test('1.8 cancel a sent return is refused (either disposition)', async () => {
  const { A, B } = ctx;
  const { pr, itemName } = await k.rejectedDelivery({ quantity: 50, rejected: 10 });
  await A.ok.post(`/inventory/purchase-return/${pr._id}/send-to-vendor`, { sendVia: 'manual' });
  refused(await B.post(`/inventory/purchase-return/${pr._id}/cancel`, { reason: 'production uses them', disposition: 'kept' }), /already sent/);
  refused(await B.post(`/inventory/purchase-return/${pr._id}/cancel`, { reason: 'rain soaked it', disposition: 'scrapped' }), /already sent/);
  expect(await k.totals(itemName)).toMatchObject({ quarantine: 10 });
});

test('1.9 settle a debit note above its amount / zero / after cancel; cancel an accepted debit note must dispute first', async () => {
  const { A, B } = ctx;
  const { pr } = await k.rejectedDelivery({ quantity: 50, rejected: 10 });
  const decided = await B.ok.post(`/inventory/purchase-return/${pr._id}/decision`, { type: 'debit_note' });
  const dn = await k.dnOf(decided.debitNote);
  refused(await A.post(`/inventory/debit-note/${dn._id}/settle`, { settledAmount: dn.totalAmount + 0.01 }), /exceeds/);
  refused(await A.post(`/inventory/debit-note/${dn._id}/settle`, { settledAmount: 0 }), /greater than 0/);
  refused(await A.post(`/inventory/debit-note/${dn._id}/settle`, { settledAmount: -5 }));
  refused(await A.post(`/inventory/debit-note/${dn._id}/cancel`, { reason: 'not needed any more' }), /Only draft or disputed/);
  await A.ok.post(`/inventory/debit-note/${dn._id}/settle`, { settledAmount: 10 });
  refused(await A.post(`/inventory/debit-note/${dn._id}/dispute`, { reason: 'too late' }));
  refused(await A.post(`/inventory/debit-note/${dn._id}/settle`, { settledAmount: dn.totalAmount }), /exceeds/);
  const after = await k.dnOf(dn);
  expect({ settled: after.settledAmount, pending: after.pendingAmount, status: after.debitNoteStatus }).toEqual({ settled: 10, pending: k.r2(dn.totalAmount - 10), status: 'partially_settled' });
  await k.step('1.9');
});

test('1.10 supplier decision before the return is sent: no supplier link; staff decision on a draft is the phone path', async () => {
  const { A } = ctx;
  const { pr } = await k.rejectedDelivery({ quantity: 50, rejected: 10 });
  refused(await A.get(`/inventory/purchase-return/${pr._id}/supplier-link`), /Send the return/);
});

test('1.11 cancel posted GRN → amend → QC again: amendment once; second amend refused; the PO counts once', async () => {
  const { A, B } = ctx;
  const { po, itemName } = await k.sentPo({ quantity: 60 });
  const { grn } = await k.receive(po, 60, 0);
  await A.ok.post(`/inventory/grn/${grn._id}/cancel`, { reason: 'counted on the wrong PO line' });
  expect(await k.poLine(po)).toMatchObject({ receivedQty: 0 });
  const [a1, a2] = await Promise.all([A.post(`/inventory/grn/${grn._id}/amend`), B.post(`/inventory/grn/${grn._id}/amend`)]);
  expect([a1.status, a2.status].filter((s) => s < 300)).toHaveLength(1);
  [a1, a2].forEach((r) => expect(r.status).toBeLessThan(500));
  const amendment = (a1.status < 300 ? a1 : a2).body.data;
  refused(await A.post(`/inventory/grn/${grn._id}/amend`));
  await A.ok.post(`/inventory/grn/${amendment._id}/submit-qc`);
  await B.ok.post(`/inventory/grn/${amendment._id}/complete-qc`, k.qcBody(55, 5));
  expect(await k.poLine(po)).toMatchObject({ receivedQty: 55 });
  expect(await k.totals(itemName)).toMatchObject({ usable: 55, quarantine: 5 });
  await k.step('1.11');
});

test('1.12 GRN cancel while its return is in review / after the return was sent is refused', async () => {
  const { A, B } = ctx;
  const { grn, pr } = await k.rejectedDelivery({ quantity: 50, rejected: 10 });
  await A.ok.post(`/inventory/purchase-return/${pr._id}/send-to-vendor`, { sendVia: 'manual' });
  refused(await A.post(`/inventory/grn/${grn._id}/cancel`, { reason: 'wrong delivery note' }), /already sent to the supplier/);
  const other = await k.rejectedDelivery({ quantity: 50, rejected: 10 });
  await B.ok.post(`/inventory/purchase-return/${other.pr._id}/review`, { note: 'two kept for use', lines: line(other.pr, { keep: 2 }) });
  refused(await A.post(`/inventory/grn/${other.grn._id}/cancel`, { reason: 'wrong delivery note' }), /already reviewed/);
  await k.step('1.12');
});

test('1.13 dispute twice / after dispatch / decision after close via the supplier link; bad token', async () => {
  const { A, B } = ctx;
  const { pr } = await k.rejectedDelivery({ quantity: 50, rejected: 10 });
  await A.ok.post(`/inventory/purchase-return/${pr._id}/send-to-vendor`, { sendVia: 'manual' });
  const token = await k.tokenOf(pr);
  expect((await k.portalDecide('x'.repeat(10), { type: 'debit_note', acceptAmount: true })).status).toBe(404);
  expect((await k.portalDecide(`${token.slice(0, -1)}${token.endsWith('a') ? 'b' : 'a'}`, { type: 'debit_note', acceptAmount: true })).status).toBe(404);
  expect((await k.portalDecide(token, { type: 'dispute', disputeReason: 'The sheets are within tolerance' })).status).toBe(200);
  expect((await k.portalDecide(token, { type: 'dispute', disputeReason: 'Disputing once more, again' })).status).toBe(400);
  expect((await k.portalDecide(token, { type: 'debit_note', acceptAmount: true })).status).toBe(400);
  await B.ok.post(`/inventory/purchase-return/${pr._id}/resolve-supplier-dispute`, { accept: false, reason: 'photos show damage' });
  // Upheld: the supplier may now choose, but never dispute a second time
  expect((await k.portalDecide(token, { type: 'dispute', disputeReason: 'Disputing once more, again' })).status).toBe(400);
  expect((await k.portalDecide(token, { type: 'replacement', promisedDate: day(4) })).status).toBe(200);
  expect((await k.portalDecide(token, { type: 'debit_note', acceptAmount: true })).status).toBe(400);

  // Dispute after dispatch
  const two = await k.rejectedDelivery({ quantity: 50, rejected: 10 });
  await A.ok.post(`/inventory/purchase-return/${two.pr._id}/send-to-vendor`, { sendVia: 'manual' });
  await A.ok.post(`/inventory/purchase-return/${two.pr._id}/goods-returned`, { dispatchChallanNo: 'DC-9' });
  const t2 = await k.tokenOf(two.pr);
  expect((await k.portalDecide(t2, { type: 'dispute', disputeReason: 'The sheets are within tolerance' })).status).toBe(400);
  await k.step('1.13');
});

test('1.14 cancel a posted replacement GRN is refused (its goods closed another return)', async () => {
  const { A, B } = ctx;
  const { po, pr } = await k.rejectedDelivery({ quantity: 50, rejected: 10 });
  await A.ok.post(`/inventory/purchase-return/${pr._id}/send-to-vendor`, { sendVia: 'manual' });
  await B.ok.post(`/inventory/purchase-return/${pr._id}/decision`, { type: 'replacement', promisedDate: day(3) });
  const { grn: repl } = await k.receive(po, 10, 0, { batchNumber: 'REPL-14' });
  refused(await A.post(`/inventory/grn/${repl._id}/cancel`, { reason: 'typed on the wrong PO' }), /counted as the replacement/);
  expect((await k.prOf(pr)).returnStatus).toBe('replacement_received');
  await k.step('1.14');
});
