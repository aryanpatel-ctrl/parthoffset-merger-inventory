/**
 * BREAK (PO, category 7): gate entry (#29) and unordered deliveries (#34).
 */
const P = require('./poKit');

const { k, refused, okRes, poBody, newPo, rawPo, sentPo, act, receive, newGrn, gate, uniq, idOf, expectConsistent, GateEntry, saveSetting } = P;
P.setup();

const line = (po, qty, i = 0) => ({ poItemId: idOf(po.items[i]._id), challanQty: qty });

test('G1 setting gate_entry_required on: a GRN without a gate entry is refused; with one it is made', async () => {
  const po = await sentPo(poBody({ supplier: k.sUnreg, lines: [[uniq('G1 glue'), 20, 5]] }));
  await saveSetting('gate_entry_required', true);
  try {
    refused(await newGrn(po, [[po.items[0], 10]]), /at the gate first/);
    const ge = okRes(await gate({ purchaseOrder: idOf(po), vehicleNumber: 'GJ01AA1111', items: [line(po, 10)] }));
    const g = okRes(await newGrn(po, [[po.items[0], 10]], { gateEntry: idOf(ge) }));
    expect((await GateEntry.findById(ge._id).lean())).toMatchObject({ entryStatus: 'received' });
    expect(idOf((await GateEntry.findById(ge._id).lean()).grn)).toBe(idOf(g._id));
    // The same entry cannot serve a second GRN
    refused(await newGrn(po, [[po.items[0], 5]], { gateEntry: idOf(ge) }), /received|cannot be made/);
  } finally {
    await saveSetting('gate_entry_required', false);
  }
});

test('G2 gate entry for a draft, cancelled, held or fully received PO: refused', async () => {
  const draft = await newPo(poBody({ supplier: k.sUnreg, lines: [[uniq('G2 a'), 5, 5]] }));
  refused(await gate({ purchaseOrder: idOf(draft), items: [line(draft, 5)] }), /not sent to the supplier/);
  const held = await sentPo(poBody({ supplier: k.sUnreg, lines: [[uniq('G2 b'), 5, 5]] }));
  okRes(await act(held, 'hold', { reason: 'client payment pending' }));
  refused(await gate({ purchaseOrder: idOf(held), items: [line(held, 5)] }), /on hold/);
  const cancelled = await sentPo(poBody({ supplier: k.sUnreg, lines: [[uniq('G2 c'), 5, 5]] }));
  okRes(await act(cancelled, 'cancel', { reason: 'supplier backed out' }));
  refused(await gate({ purchaseOrder: idOf(cancelled), items: [line(cancelled, 5)] }), /Cancelled|cannot be received/);
  const done = await sentPo(poBody({ supplier: k.sUnreg, lines: [[uniq('G2 d'), 5, 5]] }));
  await receive(done, [[done.items[0], 5]]);
  refused(await gate({ purchaseOrder: idOf(done), items: [line(done, 5)] }), /fully received/);
});

test('G3 gate entry naming supplier X with a PO of supplier Y: refused (as the edit and link-po refuse it), not silently re-assigned', async () => {
  const po = await sentPo(poBody({ supplier: k.sLocal, lines: [[uniq('G3 board'), 20, 5]] }));
  const res = await gate({ supplier: idOf(k.sTwo), purchaseOrder: idOf(po), vehicleNumber: 'GJ02BB2222', items: [line(po, 20)] });
  const saved = res.status < 300 ? await GateEntry.findById(res.body.data._id).lean() : null;
  expect({ status: res.status >= 400 ? 'refused' : 'accepted', savedSupplier: saved ? idOf(saved.supplier) : null })
    .toEqual({ status: 'refused', savedSupplier: null });
});

test('G4 unordered entry: link to another supplier\'s PO refused; with a line id of a different PO refused; with its own PO linked', async () => {
  const mine = await sentPo(poBody({ supplier: k.sLocal, lines: [[uniq('G4 glue'), 20, 5]] }));
  const theirs = await sentPo(poBody({ supplier: k.sTwo, lines: [[uniq('G4 ink'), 20, 5]] }));
  const ge = okRes(await gate({ supplier: idOf(k.sLocal), vehicleNumber: 'GJ03CC3333', items: [{ itemName: 'Unknown cartons', unit: 'Nos', challanQty: 3 }] }));
  expect(ge.unordered).toBe(true);
  refused(await newGrn(mine, [[mine.items[0], 3]], { gateEntry: idOf(ge) }), /unordered/);
  refused(await k.A.post(`/inventory/gate-entries/${ge._id}/link-po`, { purchaseOrder: idOf(theirs), items: [line(theirs, 3)] }), /another supplier/);
  refused(await k.A.post(`/inventory/gate-entries/${ge._id}/link-po`, { purchaseOrder: idOf(mine), items: [line(theirs, 3)] }), /not on|item name/);
  okRes(await k.A.post(`/inventory/gate-entries/${ge._id}/link-po`, { purchaseOrder: idOf(mine), items: [line(mine, 3)] }));
  // A GRN of another PO cannot take it
  refused(await newGrn(theirs, [[theirs.items[0], 3]], { gateEntry: idOf(ge) }), /another purchase order/);
  okRes(await newGrn(mine, [[mine.items[0], 3]], { gateEntry: idOf(ge), items: [{ poItemId: idOf(mine.items[0]._id), receivedQty: 3, storageLocation: idOf(k.bin) }] }));
});

test('G5 a received entry cannot be cancelled, returned, edited or re-linked; cancelling its GRN opens it again', async () => {
  const po = await sentPo(poBody({ supplier: k.sUnreg, lines: [[uniq('G5 tape'), 20, 5]] }));
  const ge = okRes(await gate({ purchaseOrder: idOf(po), items: [line(po, 10)] }));
  const g = okRes(await newGrn(po, [[po.items[0], 10]], { gateEntry: idOf(ge) }));
  refused(await k.A.post(`/inventory/gate-entries/${ge._id}/cancel`, { reason: 'entered twice' }), /Only an open gate entry/);
  refused(await k.A.post(`/inventory/gate-entries/${ge._id}/return`, { reason: 'rolls wet in the truck' }), /Only an open gate entry/);
  refused(await k.A.put(`/inventory/gate-entries/${ge._id}`, { vehicleNumber: 'GJ09' }), /can no longer be changed/);
  refused(await k.A.post(`/inventory/gate-entries/${ge._id}/link-po`, { purchaseOrder: idOf(po), items: [line(po, 10)] }), /received/);
  await k.A.ok.delete(`/inventory/grn/${g._id}`);
  expect((await GateEntry.findById(ge._id).lean()).entryStatus).toBe('open');
});

test('G6 challan quantity absurd (1e9 for a 20 Kg line) or 0: refused or at least flagged — report', async () => {
  const po = await sentPo(poBody({ supplier: k.sUnreg, lines: [[uniq('G6 glue'), 20, 5]] }));
  const huge = await gate({ purchaseOrder: idOf(po), items: [line(po, 1e9)] });
  expect({ status: huge.status >= 400 ? 'refused' : 'accepted' }).toEqual({ status: 'refused' });
});

test('G7 challan quantity 0 on every line: refused (nothing on board)', async () => {
  const po = await sentPo(poBody({ supplier: k.sUnreg, lines: [[uniq('G7 glue'), 20, 5]] }));
  const zero = await gate({ purchaseOrder: idOf(po), items: [line(po, 0)] });
  expect({ status: zero.status >= 400 ? 'refused' : 'accepted' }).toEqual({ status: 'refused' });
});

test('G8 an edit cannot move an entry onto a cancelled PO or another supplier\'s PO; nothing changes', async () => {
  const po = await sentPo(poBody({ supplier: k.sLocal, lines: [[uniq('G8 a'), 20, 5]] }));
  const dead = await sentPo(poBody({ supplier: k.sLocal, lines: [[uniq('G8 b'), 20, 5]] }));
  okRes(await act(dead, 'cancel', { reason: 'supplier backed out' }));
  const other = await sentPo(poBody({ supplier: k.sTwo, lines: [[uniq('G8 c'), 20, 5]] }));
  const ge = okRes(await gate({ purchaseOrder: idOf(po), items: [line(po, 10)] }));
  refused(await k.A.put(`/inventory/gate-entries/${ge._id}`, { purchaseOrder: idOf(dead), items: [line(dead, 10)] }), /Cancelled|cannot be received/);
  refused(await k.A.put(`/inventory/gate-entries/${ge._id}`, { purchaseOrder: idOf(other), items: [line(other, 10)] }), /another supplier/);
  expect(idOf((await GateEntry.findById(ge._id).lean()).purchaseOrder)).toBe(idOf(po));
});

test('G9 a PO with an open gate entry cannot be cancelled until the entry is sent back', async () => {
  const po = await sentPo(poBody({ supplier: k.sUnreg, lines: [[uniq('G9 roll'), 20, 5]] }));
  const ge = okRes(await gate({ purchaseOrder: idOf(po), items: [line(po, 20)] }));
  refused(await act(po, 'cancel', { reason: 'supplier backed out' }), /still open at the gate/);
  okRes(await k.A.post(`/inventory/gate-entries/${ge._id}/return`, { reason: 'order is being cancelled' }));
  okRes(await act(po, 'cancel', { reason: 'supplier backed out' }));
  expect((await rawPo(po)).poStatus).toBe('cancelled');
  await expectConsistent('G9');
});

test('G10 a PO with an open gate entry cannot be short closed below what is standing at the gate', async () => {
  const po = await sentPo(poBody({ supplier: k.sUnreg, lines: [[uniq('G10 board'), 100, 5]] }));
  await receive(po, [[po.items[0], 40]]);
  const ge = okRes(await gate({ purchaseOrder: idOf(po), items: [line(po, 60)] }));
  const res = await act(po, 'short-close', { lines: [{ poItemId: idOf(po.items[0]._id), qty: 60 }], reason: 'mill stopped this grade' }, k.B);
  const open = await GateEntry.countDocuments({ purchaseOrder: po._id, entryStatus: 'open' });
  // Expected: refused while 60 stand at the gate (as an open GRN refuses it), else the truck can never be received
  // Consequence when allowed: the PO is Closed and the truck standing at the gate can no longer be received
  const grn = res.status < 300 ? await newGrn(po, [[po.items[0], 60]], { gateEntry: idOf(ge) }) : null;
  expect({ shortClose: res.status >= 400 ? 'refused' : 'closed', open, poStatus: (await rawPo(po)).poStatus, grnFromGate: grn ? grn.status : null })
    .toEqual({ shortClose: 'refused', open: 1, poStatus: 'partially_received', grnFromGate: null });
});

test('G11 the same form submission (clientRequestId) three times at once: one gate entry, every answer is that entry', async () => {
  const po = await sentPo(poBody({ supplier: k.sUnreg, lines: [[uniq('G11 glue'), 20, 5]] }));
  const body = { purchaseOrder: idOf(po), vehicleNumber: 'GJ01CR0001', clientRequestId: `ge-${Date.now()}`, items: [line(po, 20)] };
  const rs = await Promise.all([gate(body), gate(body), gate(body)]);
  rs.forEach((r) => expect(r.status).toBe(201));
  expect(new Set(rs.map((r) => idOf(r.body.data._id))).size).toBe(1);
  expect(await GateEntry.countDocuments({ purchaseOrder: po._id })).toBe(1);
  // Later, the same id again: still the same entry; a new id (a new form) records a second one
  expect(idOf(okRes(await gate(body))._id)).toBe(idOf(rs[0].body.data._id));
  okRes(await gate({ ...body, clientRequestId: `ge-next-${Date.now()}`, items: [line(po, 5)] }));
  expect(await GateEntry.countDocuments({ purchaseOrder: po._id })).toBe(2);
  // The id is at most 64 characters
  refused(await gate({ ...body, clientRequestId: 'x'.repeat(65) }), /clientRequestId|64/);
});

test('G12 the refusals say what to do: another supplier\'s PO names its supplier; short close names the entry at the gate; challan cap', async () => {
  const po = await sentPo(poBody({ supplier: k.sLocal, lines: [[uniq('G12 board'), 100, 5]] }));
  refused(await gate({ supplier: idOf(k.sTwo), purchaseOrder: idOf(po), items: [line(po, 10)] }), new RegExp(`is from ${k.sLocal.supplierName}`));
  refused(await gate({ purchaseOrder: idOf(po), items: [line(po, 1001)] }), /more than 10 times the 100 Kg still open/);
  const extra = okRes(await gate({ purchaseOrder: idOf(po), items: [line(po, 150)] })); // over-delivery within reason is recorded
  okRes(await k.A.post(`/inventory/gate-entries/${extra._id}/return`, { reason: 'more than ordered' }));
  await receive(po, [[po.items[0], 40]]);
  const ge = okRes(await gate({ purchaseOrder: idOf(po), items: [line(po, 50)] }));
  const res = refused(await act(po, 'short-close', { lines: [{ poItemId: idOf(po.items[0]._id), qty: 60 }], reason: 'mill stopped this grade' }, k.B));
  expect(res.body.message).toMatch(new RegExp(`${ge.gateEntryNumber} with 50 Kg`));
  expect(res.body.message).toMatch(/still at the gate: receive or send it back first/);
});
