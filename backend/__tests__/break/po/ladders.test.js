/**
 * BREAK (PO, category 8): long ladders with expectConsistent after every step.
 */
const P = require('./poKit');
const { legacyDecline } = require('../../helpers/legacyPoAnswer');

const { k, refused, okRes, poBody, newPo, getPo, rawPo, send, act, receive, gate, newGrn, uniq, approvedMr, poQtyOf, plan, tokenOf, portal, day, idOf, expectConsistent } = P;
P.setup();

test('LAD1 draft → send (no supplier answer is taken) → revise → send R1 → hold → resume → gate + GRN part → short close', async () => {
  const name = uniq('LAD1 board');
  const mr = await approvedMr([[name, 100]]);
  const po = await newPo(poBody({ supplier: k.sLocal, mr, lines: [[name, 100, 10, 0]] }));
  await expectConsistent('1 draft');
  okRes(await send(po));
  let p = await rawPo(po);
  expect(p).toMatchObject({ poStatus: 'sent_to_vendor', docstatus: 1 });
  const number = p.poNumber;
  await expectConsistent('2 sent');

  const token = await tokenOf(po);
  // The supplier only sees the order (owner decision 2026-10-28): nothing to confirm, the PO stays sent
  expect((await portal.page(token)).body.data.state).toBe('open');
  expect((await portal.confirm(token, { confirmedDeliveryDate: day(6), revision: 0, referenceNo: 'SO-77' })).status).toBe(410);
  expect((await rawPo(po)).poStatus).toBe('sent_to_vendor');
  await expectConsistent('3 with the supplier');

  okRes(await act(po, 'revise', { reason: 'mill raised the rate by one rupee' }));
  const draftRev = await getPo(po);
  expect(draftRev).toMatchObject({ poStatus: 'draft', revision: 1, poNumber: number });
  // The supplier still sees revision 0 while the revision is prepared
  const page = (await portal.page(token)).body.data;
  expect({ state: page.state, rate: page.po.items[0].rate }).toEqual({ state: 'being_revised', rate: 10 });
  okRes(await k.A.put(`/inventory/purchase-order/${po._id}`, { items: [P.lineBody(draftRev.items[0], { rate: 11, quantity: 90 })] }));
  expect((await poQtyOf(mr))[name]).toBe(90);
  await expectConsistent('4 revision drafted');

  okRes(await send(po));
  p = await rawPo(po);
  expect({ st: p.poStatus, rev: p.revision, resp: p.supplierResponse.status, num: p.poNumber, total: p.totalAmount }).toEqual({ st: 'sent_to_vendor', rev: 1, resp: 'pending', num: number, total: 1168.2 });
  const sentPage = (await portal.page(token)).body.data;
  expect({ state: sentPage.state, revision: sentPage.po.revision, rate: sentPage.po.items[0].rate }).toEqual({ state: 'open', revision: 1, rate: 11 });
  await expectConsistent('5 revision sent');

  okRes(await act(po, 'hold', { reason: 'client payment pending' }));
  refused(await gate({ purchaseOrder: idOf(po), items: [{ poItemId: idOf(p.items[0]._id), challanQty: 30 }] }), /on hold/);
  refused(await newGrn(po, [[p.items[0], 30]]), /on hold/);
  await expectConsistent('6 held');
  okRes(await act(po, 'resume', { note: 'payment received' }));
  await expectConsistent('7 resumed');

  const ge = okRes(await gate({ purchaseOrder: idOf(po), vehicleNumber: 'GJ01ZZ0001', challanNumber: 'CH-9', items: [{ poItemId: idOf(p.items[0]._id), challanQty: 30 }] }));
  await receive(po, [[p.items[0], 30]], { gateEntry: idOf(ge) });
  p = await rawPo(po);
  expect({ st: p.poStatus, rec: p.items[0].receivedQty, pend: p.items[0].pendingQty }).toEqual({ st: 'partially_received', rec: 30, pend: 60 });
  await expectConsistent('8 part received');

  okRes(await act(po, 'short-close', { lines: [{ poItemId: idOf(p.items[0]._id), qty: 60 }], reason: 'mill stopped this grade' }, k.B));
  p = await rawPo(po);
  expect({ st: p.poStatus, sc: p.items[0].shortClosedQty, pend: p.items[0].pendingQty }).toEqual({ st: 'closed', sc: 60, pend: 0 });
  expect((await poQtyOf(mr))[name]).toBe(30);
  expect((await plan(mr))[name]).toMatchObject({ po: 30 });
  refused(await newGrn(po, [[p.items[0], 1]]), /fully received|Closed|cannot be received/);
  await expectConsistent('9 closed short');
  // Nothing more to deliver: the supplier's link stops working (P-12), as after the last GRN
  expect((await portal.page(token)).status).toBe(404);
});

test('LAD2 cancel → amend (<no>-1) → send → GRN all → received; the MR counts the amendment once', async () => {
  const name = uniq('LAD2 glue');
  const mr = await approvedMr([[name, 40]]);
  const po = await newPo(poBody({ supplier: k.sTwo, mr, lines: [[name, 40, 7.5, 0]] }));
  okRes(await send(po));
  const number = (await rawPo(po)).poNumber;
  const oldToken = await tokenOf(po);
  await expectConsistent('1 sent');
  okRes(await act(po, 'cancel', { reason: 'wrong delivery address' }));
  expect((await poQtyOf(mr))[name]).toBe(0);
  await expectConsistent('2 cancelled');
  const am = okRes(await act(po, 'amend'));
  const a = await getPo(am);
  expect({ st: a.poStatus, no: a.poNumber, from: idOf(a.amendedFrom), qty: a.items[0].quantity, rec: a.items[0].receivedQty || 0 }).toEqual({ st: 'draft', no: `${number}-1`, from: idOf(po), qty: 40, rec: 0 });
  expect((await poQtyOf(mr))[name]).toBe(40);
  refused(await act(po, 'amend'), /already|amended/i);
  await expectConsistent('3 amended');
  okRes(await send(a));
  expect((await rawPo(a)).poNumber).toBe(`${number}-1`);
  expect((await portal.page(oldToken)).status).toBe(404);
  const token = await tokenOf(a);
  expect((await portal.page(token)).body.data).toMatchObject({ state: 'open', po: { poNumber: `${number}-1` } });
  await expectConsistent('4 amendment sent');
  await receive(a, [[a.items[0], 40]]);
  expect((await rawPo(a)).poStatus).toBe('received');
  expect((await poQtyOf(mr))[name]).toBe(40);
  await expectConsistent('5 received');
});

test('LAD3 forward / back: send → revise → discard → revise → GRN during revision → send (partly received) → an older decline → reopen', async () => {
  const name = uniq('LAD3 roll');
  const po = await newPo(poBody({ supplier: k.sUnreg, lines: [[name, 50, 4]] }));
  okRes(await send(po));
  const token = await tokenOf(po);
  okRes(await act(po, 'revise', { reason: 'first try at a change' }));
  okRes(await act(po, 'discard-revision'));
  expect(await rawPo(po)).toMatchObject({ poStatus: 'sent_to_vendor', revision: 0 });
  await expectConsistent('1 revise + discard');
  okRes(await act(po, 'revise', { reason: 'second try at a change' }));
  const p = await getPo(po);
  // Receiving stays open during the revision
  await receive(po, [[p.items[0], 20]]);
  expect((await rawPo(po))).toMatchObject({ poStatus: 'draft', revision: 1 });
  await expectConsistent('2 received during revision');
  okRes(await k.A.put(`/inventory/purchase-order/${po._id}`, { items: [P.lineBody((await getPo(po)).items[0], { rate: 4.5 })] }));
  refused(await k.A.put(`/inventory/purchase-order/${po._id}`, { items: [P.lineBody((await getPo(po)).items[0], { quantity: 10 })] }), /cannot go below 20/);
  okRes(await send(po));
  expect((await rawPo(po))).toMatchObject({ poStatus: 'partially_received', revision: 1 });
  expect((await portal.page(token)).body.data.state).toBe('open');
  // A decline given before 2026-10-28 (no answer is taken since) is still handled: reopen sends it again
  await legacyDecline(po._id, { reason: 'new rate not acceptable' });
  expect((await rawPo(po))).toMatchObject({ poStatus: 'partially_received', supplierResponse: { status: 'declined' } });
  expect((await portal.page(token)).body.data.state).toBe('declined');
  okRes(await act(po, 'reopen', { note: 'agreed on the phone' }));
  expect((await rawPo(po)).poStatus).toBe('partially_received');
  expect((await portal.page(token)).body.data.state).toBe('open');
  await expectConsistent('3 older decline + reopen');
});
