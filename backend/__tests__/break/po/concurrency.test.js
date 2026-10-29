/**
 * BREAK (PO, category 2): the same or conflicting actions at the same moment. Never 5xx, never two winners where only
 * one may win, numbers never duplicated, expectConsistent after.
 */
const P = require('./poKit');

const { k, refused, okRes, poBody, newPo, getPo, rawPo, send, sentPo, act, receive, newGrn, gate, uniq, approvedMr, poQtyOf, expectConsistent, idOf, PurchaseOrder, GateEntry } = P;
P.setup();

const no5xx = (rs) => rs.forEach((r) => expect({ status: r.status < 500, msg: r.status < 500 ? '' : r.body?.message }).toEqual({ status: true, msg: '' }));
const wins = (rs) => rs.filter((r) => r.status < 300 && r.body?.status !== false);

test('C1 double Send of one draft: one PO number, sent once', async () => {
  const po = await newPo(poBody({ supplier: k.sUnreg, lines: [[uniq('C1 glue'), 5, 5]] }));
  const c0 = await P.counter();
  const rs = await Promise.all([send(po), send(po), send(po)]);
  no5xx(rs);
  expect(wins(rs).length).toBeGreaterThanOrEqual(1);
  const p = await rawPo(po);
  expect(p.poStatus).toBe('sent_to_vendor');
  expect(await P.counter()).toBe(c0 + 1);
  await expectConsistent('C1');
});

test('C2 ten different drafts sent at once: ten distinct, gap-free numbers', async () => {
  const drafts = [];
  for (let i = 0; i < 10; i += 1) drafts.push(await newPo(poBody({ supplier: k.sUnreg, lines: [[uniq('C2 ink'), 2, 5]] }))); // eslint-disable-line no-await-in-loop
  const c0 = await P.counter();
  const rs = await Promise.all(drafts.map((d) => send(d)));
  no5xx(rs);
  expect(wins(rs)).toHaveLength(10);
  const numbers = (await PurchaseOrder.find({ _id: { $in: drafts.map((d) => d._id) } }).select('poNumber').lean()).map((p) => p.poNumber);
  expect(new Set(numbers).size).toBe(10);
  const seqs = numbers.map((n) => Number(n.split('-')[2])).sort((a, b) => a - b);
  expect(seqs).toEqual(Array.from({ length: 10 }, (_, i) => c0 + 1 + i));
  const all = await PurchaseOrder.find({ poNumber: { $exists: true, $ne: null } }).select('poNumber').lean();
  expect(new Set(all.map((p) => p.poNumber)).size).toBe(all.length);
});

test('C3 Send vs Cancel of the same approved PO: ends either cancelled (and nothing counts on the MR) or sent; never both half-done', async () => {
  for (let round = 0; round < 3; round += 1) {
    /* eslint-disable no-await-in-loop */
    const name = uniq('C3 board');
    const mr = await approvedMr([[name, 50]]);
    const po = await newPo(poBody({ supplier: k.sUnreg, mr, lines: [[name, 50, 5, 0]] }));
    okRes(await act(po, 'submit'));
    const rs = await Promise.all([send(po), act(po, 'cancel', { reason: 'not needed any more' })]);
    no5xx(rs);
    const p = await rawPo(po);
    if (p.poStatus === 'cancelled') {
      expect(p.docstatus).toBe(2);
      expect((await poQtyOf(mr))[name]).toBe(0);
    } else {
      expect(p.poStatus).toBe('sent_to_vendor');
      expect((await poQtyOf(mr))[name]).toBe(50);
    }
    await expectConsistent(`C3.${round}`);
    /* eslint-enable no-await-in-loop */
  }
});

test('C4 Hold vs Send of an approved PO: never sent while on hold', async () => {
  for (let round = 0; round < 3; round += 1) {
    /* eslint-disable no-await-in-loop */
    const po = await newPo(poBody({ supplier: k.sUnreg, lines: [[uniq('C4 tape'), 5, 5]] }));
    okRes(await act(po, 'submit'));
    const rs = await Promise.all([act(po, 'hold', { reason: 'client payment pending' }), send(po)]);
    no5xx(rs);
    const p = await rawPo(po);
    // Both may win only as "sent, then held" (the supplier is told); never "held, then sent"
    if (p.hold?.active && p.poStatus === 'sent_to_vendor') {
      const heldAt = new Date(p.hold.at).getTime();
      expect(new Date(p.sentToVendorAt).getTime()).toBeLessThanOrEqual(heldAt);
    }
    /* eslint-enable no-await-in-loop */
  }
});

test('C5 two short closes of the same open quantity at once: only one closes it', async () => {
  const po = await sentPo(poBody({ supplier: k.sUnreg, lines: [[uniq('C5 roll'), 100, 5]] }));
  await receive(po, [[po.items[0], 40]]);
  const body = { lines: [{ poItemId: idOf(po.items[0]._id), qty: 60 }], reason: 'mill stopped this grade' };
  const rs = await Promise.all([act(po, 'short-close', body, k.B), act(po, 'short-close', body, k.B)]);
  no5xx(rs);
  expect(wins(rs)).toHaveLength(1);
  const l = (await rawPo(po)).items[0];
  expect(l.shortClosedQty).toBe(60);
  expect((await rawPo(po)).poStatus).toBe('closed');
  await expectConsistent('C5');
});

test('C6 Cancel PO vs Gate entry create at the same moment: never an OPEN gate entry against a CANCELLED PO', async () => {
  const bad = [];
  for (let round = 0; round < 8; round += 1) {
    /* eslint-disable no-await-in-loop */
    const po = await sentPo(poBody({ supplier: k.sUnreg, lines: [[uniq('C6 glue'), 20, 5]] }));
    const rs = await Promise.all([
      act(po, 'cancel', { reason: 'supplier backed out' }),
      gate({ purchaseOrder: idOf(po), vehicleNumber: 'GJ01AB1234', items: [{ poItemId: idOf(po.items[0]._id), challanQty: 20 }] }),
    ]);
    no5xx(rs);
    const p = await rawPo(po);
    const open = await GateEntry.countDocuments({ purchaseOrder: po._id, entryStatus: 'open', status: 1 });
    if (p.poStatus === 'cancelled' && open > 0) bad.push({ round, poNumber: p.poNumber, statuses: rs.map((r) => r.status) });
    /* eslint-enable no-await-in-loop */
  }
  // Control: one after the other, the gate refuses a cancelled PO (so the failures above are the race window)
  const seq = await sentPo(poBody({ supplier: k.sUnreg, lines: [[uniq('C6 ctl'), 20, 5]] }));
  okRes(await act(seq, 'cancel', { reason: 'supplier backed out' }));
  refused(await gate({ purchaseOrder: idOf(seq), items: [{ poItemId: idOf(seq.items[0]._id), challanQty: 20 }] }), /Cancelled|cannot be received/);
  expect(bad).toEqual([]);
});

test('C7 Revise vs GRN create: a revision never starts with a GRN in progress (an open GRN blocks revise)', async () => {
  for (let round = 0; round < 3; round += 1) {
    /* eslint-disable no-await-in-loop */
    const po = await sentPo(poBody({ supplier: k.sUnreg, lines: [[uniq('C7 ink'), 50, 5]] }));
    const rs = await Promise.all([act(po, 'revise', { reason: 'mill raised the price' }), newGrn(po, [[po.items[0], 10]])]);
    no5xx(rs);
    const p = await rawPo(po);
    const openGrns = await P.GRN.countDocuments({ purchaseOrder: po._id, status: 1, grnStatus: { $nin: ['posted', 'cancelled'] } });
    // Allowed: revise refused + GRN made, or revise first then GRN during the revision. Either way consistent.
    expect(p.revision === 1 || openGrns === 1).toBe(true);
    await expectConsistent(`C7.${round}`);
    /* eslint-enable no-await-in-loop */
  }
});

test('C8 Create PO preview → two Confirms at once: one draft PO, the MR ordered once', async () => {
  const name = uniq('C8 glue');
  const mr = await approvedMr([[name, 12]]);
  const shown = okRes(await k.A.post('/inventory/purchase-order/from-mr/preview', { materialRequisition: idOf(mr), itemType: 'other' }));
  const confirm = () => k.A.post('/inventory/purchase-order/from-mr', { materialRequisition: idOf(mr), itemType: 'other', expected: shown.fingerprint });
  const rs = await Promise.all([confirm(), confirm(), confirm()]);
  no5xx(rs);
  expect(rs.filter((r) => r.status === 201)).toHaveLength(1);
  expect(await PurchaseOrder.countDocuments({ materialRequisition: mr._id, status: 1 })).toBe(1);
  expect((await poQtyOf(mr))[name]).toBe(12);
  await expectConsistent('C8');
});

test('C9 Confirm with a stale fingerprint (a manual PO took part of the MR after the preview): refused, nothing saved', async () => {
  const name = uniq('C9 glue');
  const mr = await approvedMr([[name, 20]]);
  const shown = okRes(await k.A.post('/inventory/purchase-order/from-mr/preview', { materialRequisition: idOf(mr), itemType: 'other' }));
  await newPo(poBody({ supplier: k.sUnreg, mr, lines: [[name, 5, 5, 0]] }));
  const res = await k.A.post('/inventory/purchase-order/from-mr', { materialRequisition: idOf(mr), itemType: 'other', expected: shown.fingerprint });
  refused(res, /changed since you opened it/, 409);
  expect(await PurchaseOrder.countDocuments({ materialRequisition: mr._id, status: 1 })).toBe(1);
  expect((await poQtyOf(mr))[name]).toBe(5);
});

test('C10 five manual POs at once for the same MR line, each for the full need: only one is saved', async () => {
  const name = uniq('C10 roll');
  const mr = await approvedMr([[name, 30]]);
  const rs = await Promise.all(Array.from({ length: 5 }, () => k.A.post('/inventory/purchase-order', poBody({ supplier: k.sUnreg, mr, lines: [[name, 30, 5, 0]] }))));
  no5xx(rs);
  expect(rs.filter((r) => r.status === 201)).toHaveLength(1);
  expect((await poQtyOf(mr))[name]).toBe(30);
  await expectConsistent('C10');
});

test('C11 two GRNs from the same gate entry at once: one GRN takes it', async () => {
  const po = await sentPo(poBody({ supplier: k.sUnreg, lines: [[uniq('C11 board'), 40, 5]] }));
  const ge = okRes(await gate({ purchaseOrder: idOf(po), vehicleNumber: 'GJ05XY9999', items: [{ poItemId: idOf(po.items[0]._id), challanQty: 20 }] }));
  const rs = await Promise.all([newGrn(po, [[po.items[0], 20]], { gateEntry: idOf(ge) }), newGrn(po, [[po.items[0], 20]], { gateEntry: idOf(ge) })]);
  no5xx(rs);
  expect(rs.filter((r) => r.status === 201)).toHaveLength(1);
  expect(await P.GRN.countDocuments({ purchaseOrder: po._id, status: 1 })).toBe(1);
  expect((await GateEntry.findById(ge._id).lean()).entryStatus).toBe('received');
});

test('C12 two people revise the same sent PO at once: one revision', async () => {
  const po = await sentPo(poBody({ supplier: k.sUnreg, lines: [[uniq('C12 film'), 10, 5]] }));
  const rs = await Promise.all([act(po, 'revise', { reason: 'mill raised the price' }), act(po, 'revise', { reason: 'mill raised the price' })]);
  no5xx(rs);
  expect(wins(rs)).toHaveLength(1);
  const p = await rawPo(po);
  expect({ revision: p.revision, versions: p.revisions.length }).toEqual({ revision: 1, versions: 1 });
});

test('C13 Supplier confirm vs buyer Revise at the same moment: never "confirmed" on a revision the supplier did not see', async () => {
  for (let round = 0; round < 3; round += 1) {
    /* eslint-disable no-await-in-loop */
    const po = await sentPo(poBody({ supplier: k.sUnreg, lines: [[uniq('C13 glue'), 10, 5]] }));
    const token = await P.tokenOf(po);
    const rs = await Promise.all([P.portal.confirm(token, { confirmedDeliveryDate: P.day(5), revision: 0 }), act(po, 'revise', { reason: 'mill raised the price' })]);
    no5xx(rs);
    const p = await rawPo(po);
    if (p.revision === 1 && rs[0].status === 200) expect(p.revisions[0].supplierResponse?.status).toBe('confirmed');
    if (p.revision === 1) expect(p.poStatus).toBe('draft');
    /* eslint-enable no-await-in-loop */
  }
});
