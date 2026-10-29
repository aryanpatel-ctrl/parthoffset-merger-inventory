/**
 * BREAK 2: concurrency. Two people (or a double click) doing the same or conflicting things at the same moment.
 * Never a 500; exactly one wins where only one may; then stock = ledger, quarantine, PO received / closed short and
 * MR figures are checked with the shared invariants.
 */
const k = require('./_kit');

const { ctx, idOf, day, line } = k;
const { PurchaseReturn, DebitNote, MaterialRequisition, GRN, InventoryTransaction } = k.models;
k.setup();
afterEach(() => k.fx.setting('over_receipt_tolerance_percent', 0));

const no500 = (rs) => rs.forEach((r) => expect(r.status).toBeLessThan(500));
const wins = (rs) => rs.filter((r) => r.status < 300).length;

test('2.1 two GRNs on the same PO line at once beyond ordered + tolerance: one refused', async () => {
  const { A, B } = ctx;
  await k.fx.setting('over_receipt_tolerance_percent', 10);
  const { po } = await k.sentPo({ quantity: 100 });
  const rs = await Promise.all([A.post('/inventory/grn', k.grnBody(po, 60)), B.post('/inventory/grn', k.grnBody(po, 60)), A.post('/inventory/grn', k.grnBody(po, 50))]);
  no500(rs);
  const open = await GRN.find({ purchaseOrder: po._id, grnStatus: 'draft' }).lean();
  const claimed = open.reduce((t, g) => t + g.items[0].receivedQty, 0);
  expect({ claimed, created: open.length }).toEqual({ claimed: 110, created: wins(rs) });
  await k.step('2.1');
});

test('2.2 post and reset-QC at the same moment (QC saved by an inspector without the post right): one wins, state coherent', async () => {
  const { A } = ctx;
  const inspector = k.api(await k.makeUser({ name: 'Inspector', permissions: ['grn_read', 'grn_qc'] }));
  for (let i = 0; i < 4; i += 1) {
    // eslint-disable-next-line no-await-in-loop
    const { po, itemName } = await k.sentPo({ quantity: 20 });
    // eslint-disable-next-line no-await-in-loop
    const grn = await k.grnInQc(po, 20);
    // eslint-disable-next-line no-await-in-loop
    const qc = await inspector.ok.post(`/inventory/grn/${grn._id}/complete-qc`, k.qcBody(15, 5));
    expect(qc.posted).toBe(false);
    // eslint-disable-next-line no-await-in-loop
    const rs = await Promise.all([A.post(`/inventory/grn/${grn._id}/post`), inspector.post(`/inventory/grn/${grn._id}/reset-qc`)]);
    no500(rs);
    expect(wins(rs)).toBe(1);
    // eslint-disable-next-line no-await-in-loop
    const g = await GRN.findById(grn._id).lean();
    // eslint-disable-next-line no-await-in-loop
    const t = await k.totals(itemName);
    if (g.grnStatus === 'posted') expect({ t, pr: !!g.purchaseReturn }).toEqual({ t: { usable: 15, quarantine: 5, value: expect.any(Number) }, pr: true });
    else expect({ status: g.grnStatus, usable: t.usable, quarantine: t.quarantine, ledger: await InventoryTransaction.countDocuments({ referenceId: grn._id }) }).toEqual({ status: 'pending_qc', usable: 0, quarantine: 0, ledger: 0 });
  }
  await k.step('2.2');
});

test('2.3 post and cancel of a QC-done (not posted) GRN at the same moment: never posted AND cancelled', async () => {
  const { A, B } = ctx;
  const inspector = k.api(await k.makeUser({ name: 'Inspector', permissions: ['grn_read', 'grn_qc'] }));
  for (let i = 0; i < 4; i += 1) {
    // eslint-disable-next-line no-await-in-loop
    const { po, itemName } = await k.sentPo({ quantity: 20 });
    // eslint-disable-next-line no-await-in-loop
    const grn = await k.grnInQc(po, 20);
    // eslint-disable-next-line no-await-in-loop
    await inspector.ok.post(`/inventory/grn/${grn._id}/complete-qc`, k.qcBody(20, 0));
    // eslint-disable-next-line no-await-in-loop
    const rs = await Promise.all([A.post(`/inventory/grn/${grn._id}/post`), B.post(`/inventory/grn/${grn._id}/cancel`, { reason: 'wrong supplier at the gate' })]);
    no500(rs);
    // eslint-disable-next-line no-await-in-loop
    const g = await GRN.findById(grn._id).lean();
    // eslint-disable-next-line no-await-in-loop
    const t = await k.totals(itemName);
    // eslint-disable-next-line no-await-in-loop
    const pol = await k.poLine(po);
    expect({ status: g.grnStatus, usable: t.usable, received: pol.receivedQty })
      .toEqual(g.grnStatus === 'posted' ? { status: 'posted', usable: 20, received: 20 } : { status: 'cancelled', usable: 0, received: 0 });
  }
  await k.step('2.3');
});

test('2.4 submit-QC and cancel of a draft GRN at the same moment: a cancelled GRN never comes back as pending QC', async () => {
  const { A, B } = ctx;
  const bad = [];
  let zombie = null;
  for (let i = 0; i < 12; i += 1) {
    // eslint-disable-next-line no-await-in-loop
    const { po } = await k.sentPo({ quantity: 10 });
    // eslint-disable-next-line no-await-in-loop
    const grn = await k.draftGrn(po, 10);
    // eslint-disable-next-line no-await-in-loop
    const rs = await Promise.all([
      A.post(`/inventory/grn/${grn._id}/submit-qc`),
      new Promise((r) => setTimeout(r, i % 4)).then(() => B.post(`/inventory/grn/${grn._id}/cancel`, { reason: 'delivery refused at the gate' })),
    ]);
    no500(rs);
    // eslint-disable-next-line no-await-in-loop
    const g = await GRN.findById(grn._id).lean();
    // docstatus 2 (cancelled) must go with grnStatus cancelled (submit-QC after a cancel must not bring it back)
    if ((g.docstatus === 2) !== (g.grnStatus === 'cancelled')) {
      bad.push({ try: i, grnStatus: g.grnStatus, docstatus: g.docstatus, remarks: g.remarks, statuses: rs.map((r) => r.status) });
      if (!zombie) zombie = { po, grn };
    }
  }
  if (zombie) {
    // What the resurrected GRN does: it still claims the PO quantity (a new delivery of the full order is refused),
    // and its QC can be completed
    const again = await A.post('/inventory/grn', k.grnBody(zombie.po, 10));
    const qc = await B.post(`/inventory/grn/${zombie.grn._id}/complete-qc`, k.qcBody(10, 0));
    bad.push({ consequences: { newGrnForTheOrder: again.status, newGrnMessage: again.body?.message, completeQcOnCancelled: qc.status, posted: qc.body?.data?.posted, postError: qc.body?.data?.postError } });
  }
  expect(bad).toEqual([]);
});

test('2.5 two reviews at once (keep 10 + keep 10 of 15 rejected): one applied, nothing kept twice', async () => {
  const { A, B } = ctx;
  const { po, pr, itemName } = await k.rejectedDelivery({ quantity: 50, rejected: 15 });
  const rs = await Promise.all([
    B.post(`/inventory/purchase-return/${pr._id}/review`, { note: 'ten usable by press 1', lines: line(pr, { keep: 10 }) }),
    A.post(`/inventory/purchase-return/${pr._id}/review`, { note: 'ten usable by press 2', lines: line(pr, { keep: 10 }) }),
  ]);
  no500(rs);
  expect(wins(rs)).toBe(1);
  const after = await k.prOf(pr);
  expect(after.items[0]).toMatchObject({ keptQty: 10, returnQty: 5 });
  expect(await k.totals(itemName)).toMatchObject({ usable: 45, quarantine: 5 });
  expect(await k.poLine(po)).toMatchObject({ receivedQty: 45 });
  await k.step('2.5');
});

test('2.6 retest result twice at once (pass 5 / fail 5 at the same moment): recorded once', async () => {
  const { A, B } = ctx;
  const { po, pr, itemName } = await k.rejectedDelivery({ quantity: 50, rejected: 10 });
  await B.ok.post(`/inventory/purchase-return/${pr._id}/review`, { note: 'measure all ten again', lines: line(pr, { retest: 10 }) });
  const rs = await Promise.all([
    A.post(`/inventory/purchase-return/${pr._id}/retest-result`, { lines: line(pr, { passed: 10, failed: 0 }) }),
    B.post(`/inventory/purchase-return/${pr._id}/retest-result`, { lines: line(pr, { passed: 0, failed: 10 }) }),
  ]);
  no500(rs);
  expect(wins(rs)).toBe(1);
  const after = await k.prOf(pr);
  expect(after.items[0].retestQty).toBe(0);
  expect(after.items[0].keptQty + after.items[0].returnQty).toBe(10);
  const t = await k.totals(itemName);
  expect(t.usable + t.quarantine).toBe(50);
  expect(await k.poLine(po)).toMatchObject({ receivedQty: 40 + after.items[0].keptQty });
  await k.step('2.6');
});

test('2.7 replacement and debit note decided at the same moment (staff + supplier link): one decision, at most one debit note', async () => {
  const { A, B } = ctx;
  for (let i = 0; i < 3; i += 1) {
    // eslint-disable-next-line no-await-in-loop
    const { pr, po } = await k.rejectedDelivery({ quantity: 50, rejected: 10 });
    // eslint-disable-next-line no-await-in-loop
    await A.ok.post(`/inventory/purchase-return/${pr._id}/send-to-vendor`, { sendVia: 'manual' });
    // eslint-disable-next-line no-await-in-loop
    const token = await k.tokenOf(pr);
    // eslint-disable-next-line no-await-in-loop
    const rs = await Promise.all([
      B.post(`/inventory/purchase-return/${pr._id}/decision`, { type: 'replacement', promisedDate: day(3) }),
      A.post(`/inventory/purchase-return/${pr._id}/decision`, { type: 'debit_note' }),
      k.portalDecide(token, { type: 'debit_note', acceptAmount: true }),
    ]);
    no500(rs);
    expect(wins(rs)).toBe(1);
    // eslint-disable-next-line no-await-in-loop
    const dns = await DebitNote.countDocuments({ purchaseReturn: pr._id });
    // eslint-disable-next-line no-await-in-loop
    const mrs = await MaterialRequisition.countDocuments({ sourcePurchaseReturn: pr._id });
    // eslint-disable-next-line no-await-in-loop
    const ret = await PurchaseReturn.findById(pr._id).lean();
    expect({ dns, mrs }).toEqual(ret.decision.type === 'debit_note' ? { dns: 1, mrs: 1 } : { dns: 0, mrs: 0 });
    // eslint-disable-next-line no-await-in-loop
    expect((await k.poLine(po)).shortClosedQty).toBe(ret.decision.type === 'debit_note' ? 10 : 0);
  }
  await k.step('2.7');
});

test('2.8 switch-to-debit-note twice at once: one debit note, one re-order MR, closed short once', async () => {
  const { A, B } = ctx;
  const { pr, po } = await k.rejectedDelivery({ quantity: 50, rejected: 10 });
  await A.ok.post(`/inventory/purchase-return/${pr._id}/send-to-vendor`, { sendVia: 'manual' });
  await B.ok.post(`/inventory/purchase-return/${pr._id}/decision`, { type: 'replacement', promisedDate: day(3) });
  const rs = await Promise.all([
    B.post(`/inventory/purchase-return/${pr._id}/switch-to-debit-note`, { reason: 'supplier is three weeks late' }),
    A.post(`/inventory/purchase-return/${pr._id}/switch-to-debit-note`, { reason: 'supplier stopped answering' }),
  ]);
  no500(rs);
  expect(wins(rs)).toBe(1);
  expect(await DebitNote.countDocuments({ purchaseReturn: pr._id })).toBe(1);
  expect(await MaterialRequisition.countDocuments({ sourcePurchaseReturn: pr._id })).toBe(1);
  expect(await k.poLine(po)).toMatchObject({ shortClosedQty: 10, pendingQty: 0 });
  await k.step('2.8');
});

test('2.9 goods dispatched twice at once and a settlement at the same moment: stock out once; the return closes once', async () => {
  const { A, B } = ctx;
  const { pr, itemName } = await k.rejectedDelivery({ quantity: 50, rejected: 10 });
  await A.ok.post(`/inventory/purchase-return/${pr._id}/send-to-vendor`, { sendVia: 'manual' });
  const decided = await B.ok.post(`/inventory/purchase-return/${pr._id}/decision`, { type: 'debit_note' });
  const dn = await k.dnOf(decided.debitNote);
  const rs = await Promise.all([
    A.post(`/inventory/purchase-return/${pr._id}/goods-returned`, { dispatchChallanNo: 'DC-A' }),
    B.post(`/inventory/purchase-return/${pr._id}/goods-returned`, { dispatchChallanNo: 'DC-B' }),
    A.post(`/inventory/debit-note/${dn._id}/settle`, { settledAmount: dn.totalAmount, settledAgainst: 'Bill 77' }),
  ]);
  no500(rs);
  const ret = await PurchaseReturn.findById(pr._id).lean();
  const dnAfter = await DebitNote.findById(dn._id).lean();
  const outs = await InventoryTransaction.find({ idempotencyKey: new RegExp(`^PurchaseReturn:${pr._id}:dispatch`) }).lean();
  expect({ outs: outs.length, quarantine: (await k.totals(itemName)).quarantine, settled: dnAfter.debitNoteStatus === 'settled' }).toEqual({ outs: 1, quarantine: 0, settled: true });
  expect(ret.returnStatus).toBe('closed');
  await k.step('2.9');
});

test('2.10 two settlements of a disputed-then-accepted note and a dispute at once: never disputed with money, never over-settled', async () => {
  const { A, B } = ctx;
  const { pr } = await k.rejectedDelivery({ quantity: 50, rejected: 10 });
  const decided = await B.ok.post(`/inventory/purchase-return/${pr._id}/decision`, { type: 'debit_note' });
  const dn = await k.dnOf(decided.debitNote);
  const part = k.r2(dn.totalAmount * 0.6);
  const rs = await Promise.all([
    A.post(`/inventory/debit-note/${dn._id}/settle`, { settledAmount: part }),
    B.post(`/inventory/debit-note/${dn._id}/settle`, { settledAmount: part }),
    A.post(`/inventory/debit-note/${dn._id}/dispute`, { reason: 'supplier says within tolerance' }),
  ]);
  no500(rs);
  const after = await DebitNote.findById(dn._id).lean();
  expect(after.settledAmount).toBeLessThanOrEqual(after.totalAmount);
  expect(after.debitNoteStatus === 'disputed' && after.settledAmount > 0).toBe(false);
  expect(after.settlementHistory.length).toBeLessThanOrEqual(1);
});

test('2.11 replacement GRN posted twice at once: the replacement is counted once', async () => {
  const { A, B } = ctx;
  const inspector = k.api(await k.makeUser({ name: 'Inspector', permissions: ['grn_read', 'grn_qc'] }));
  const { pr, po, itemName } = await k.rejectedDelivery({ quantity: 50, rejected: 10 });
  await A.ok.post(`/inventory/purchase-return/${pr._id}/send-to-vendor`, { sendVia: 'manual' });
  await B.ok.post(`/inventory/purchase-return/${pr._id}/decision`, { type: 'replacement', promisedDate: day(3) });
  const repl = await k.grnInQc(po, 10, { batchNumber: 'REPL-RACE' });
  await inspector.ok.post(`/inventory/grn/${repl._id}/complete-qc`, k.qcBody(10, 0));
  const rs = await Promise.all([A.post(`/inventory/grn/${repl._id}/post`), B.post(`/inventory/grn/${repl._id}/post`)]);
  no500(rs);
  expect(wins(rs)).toBe(1);
  const ret = await PurchaseReturn.findById(pr._id).lean();
  expect({ replaced: ret.items[0].replacedQty, status: ret.returnStatus, grns: ret.replacement.grns.length }).toEqual({ replaced: 10, status: 'replacement_received', grns: 1 });
  expect(await k.totals(itemName)).toMatchObject({ usable: 50 });
  await k.step('2.11');
});

test('2.12 review keep and send-to-supplier at the same moment, retest and send at the same moment: never a sent return with a retest open', async () => {
  const { A, B } = ctx;
  for (let i = 0; i < 4; i += 1) {
    // eslint-disable-next-line no-await-in-loop
    const { pr } = await k.rejectedDelivery({ quantity: 50, rejected: 10 });
    // eslint-disable-next-line no-await-in-loop
    const rs = await Promise.all([
      B.post(`/inventory/purchase-return/${pr._id}/review`, { note: 'measure some again', lines: line(pr, { retest: 3 }) }),
      new Promise((r) => setTimeout(r, i)).then(() => A.post(`/inventory/purchase-return/${pr._id}/send-to-vendor`, { sendVia: 'manual' })),
    ]);
    no500(rs);
    // eslint-disable-next-line no-await-in-loop
    const ret = await PurchaseReturn.findById(pr._id).lean();
    expect({ try: i, sentWithRetest: ret.returnStatus === 'sent_to_vendor' && ret.items[0].retestQty > 0 }).toEqual({ try: i, sentWithRetest: false });
  }
  await k.step('2.12');
});

test('2.13 debit note decision and a new GRN for the same PO line at the same moment: never debited AND received', async () => {
  const { A, B } = ctx;
  for (let i = 0; i < 4; i += 1) {
    // eslint-disable-next-line no-await-in-loop
    const { po, pr } = await k.rejectedDelivery({ quantity: 50, rejected: 10 });
    // eslint-disable-next-line no-await-in-loop
    const rs = await Promise.all([
      B.post(`/inventory/purchase-return/${pr._id}/decision`, { type: 'debit_note' }),
      new Promise((r) => setTimeout(r, i)).then(() => A.post('/inventory/grn', k.grnBody(po, 10))),
    ]);
    no500(rs);
    // eslint-disable-next-line no-await-in-loop
    const pol = await k.poLine(po);
    // eslint-disable-next-line no-await-in-loop
    const open = await GRN.find({ purchaseOrder: po._id, grnStatus: 'draft' }).lean();
    const inGrns = open.reduce((t, g) => t + g.items[0].receivedQty, 0);
    expect({ try: i, over: pol.receivedQty + pol.shortClosedQty + inGrns > 50 }).toEqual({ try: i, over: false });
  }
  await k.step('2.13');
});
