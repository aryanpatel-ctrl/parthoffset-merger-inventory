/**
 * BREAK (PO, category 6): the MR link. A PO linked to an MR orders only MR lines, never more than the MR still needs;
 * after cancel / short close / delete / revision the MR's poQty and RFQ plan are exact.
 */
const P = require('./poKit');

const { k, refused, okRes, poBody, newPo, getPo, rawPo, send, act, receive, uniq, approvedMr, getMr, poQtyOf, plan, idOf, expectConsistent } = P;
P.setup();

test('K1 a line not on the MR, a line pointing at another item\'s MR line, a line id of another MR: refused', async () => {
  const [a, b] = [uniq('K1 board'), uniq('K1 glue')];
  const mr = await approvedMr([[a, 50], [b, 10]]);
  const other = await approvedMr([[uniq('K1 other'), 5]]);
  refused(await k.A.post('/inventory/purchase-order', poBody({ mr, lines: [[uniq('K1 stray'), 5, 5]] })), /is not on/);
  refused(await k.A.post('/inventory/purchase-order', poBody({ mr, lines: [[b, 5, 5, 0]] })), /is not the item on line 1/);
  refused(await k.A.post('/inventory/purchase-order', poBody({ mr, lines: [[a, 5, 5, null, { mrItemId: idOf(other.items[0]._id) }]] })), /not the item|not on|does not exist/);
  refused(await k.A.post('/inventory/purchase-order', poBody({ mr, lines: [[a, 5, 5, 7]] })), /does not exist|not the item/);
  expect(await poQtyOf(mr)).toEqual({ [a]: 0, [b]: 0 });
});

test('K2 quantity above the MR need: refused on create, on edit, and when split over two lines of the same item', async () => {
  const a = uniq('K2 ink');
  const mr = await approvedMr([[a, 30]]);
  refused(await k.A.post('/inventory/purchase-order', poBody({ mr, lines: [[a, 31, 5, 0]] })), /still needs only 30/);
  refused(await k.A.post('/inventory/purchase-order', poBody({ mr, lines: [[a, 20, 5, 0], [a, 11, 5, 0]] })), /still needs only 30/);
  const po = await newPo(poBody({ mr, lines: [[a, 20, 5, 0]] }));
  const other = await newPo(poBody({ supplier: k.sTwo, mr, lines: [[a, 10, 5, 0]] }));
  refused(await k.A.put(`/inventory/purchase-order/${po._id}`, { items: [P.lineBody(po.items[0], { quantity: 21 })] }), /still needs only 20/);
  refused(await k.A.post('/inventory/purchase-order', poBody({ mr, lines: [[a, 0.01, 5, 0]] })), /still needs only 0/);
  expect((await poQtyOf(mr))[a]).toBe(30);
  // Deleting one frees exactly its quantity
  await k.A.ok.delete(`/inventory/purchase-order/${other._id}`);
  expect((await poQtyOf(mr))[a]).toBe(20);
  expect((await plan(mr))[a]).toMatchObject({ po: 20, toRfq: 10 });
  await expectConsistent('K2');
});

test('K3 MR cancelled / closed while a PO draft exists: the cancel or close is refused (or the draft cannot be submitted)', async () => {
  const a = uniq('K3 tape');
  const mr = await approvedMr([[a, 10]]);
  const po = await newPo(poBody({ mr, lines: [[a, 10, 5, 0]] }));
  const cancel = await k.B.post(`/inventory/material-requisition/${mr._id}/cancel`, { reason: 'not needed any more' });
  const close = await k.B.post(`/inventory/material-requisition/${mr._id}/close`, { reason: 'not needed any more' });
  const m = await getMr(mr);
  if (['cancelled', 'closed'].includes(m.mrStatus)) {
    refused(await act(po, 'submit'), /closed|cancelled/);
    refused(await send(po), /closed|cancelled/);
  } else {
    expect(cancel.status).toBeGreaterThanOrEqual(400);
    expect(close.status).toBeGreaterThanOrEqual(400);
  }
  await expectConsistent('K3');
});

test('K4 after cancel / short close / delete / discard the MR poQty and RFQ plan are exact', async () => {
  const [a, b, c] = [uniq('K4 board'), uniq('K4 glue'), uniq('K4 roll')];
  const mr = await approvedMr([[a, 100], [b, 40], [c, 25]]);
  const pa = await newPo(poBody({ mr, lines: [[a, 100, 5, 0]] }));
  const pb = await newPo(poBody({ supplier: k.sTwo, mr, lines: [[b, 40, 5, 1]] }));
  const pc = await newPo(poBody({ supplier: k.sUnreg, mr, lines: [[c, 25, 5, 2]] }));
  expect(await poQtyOf(mr)).toEqual({ [a]: 100, [b]: 40, [c]: 25 });
  await expectConsistent('K4.0');
  // a: sent, 30 received, 70 closed short → 30 stays ordered
  okRes(await send(pa));
  const sa = await getPo(pa);
  await receive(sa, [[sa.items[0], 30]]);
  okRes(await act(pa, 'short-close', { lines: [{ poItemId: idOf(sa.items[0]._id), qty: 70 }], reason: 'mill stopped this grade' }, k.B));
  expect((await poQtyOf(mr))[a]).toBe(30);
  expect((await plan(mr))[a]).toMatchObject({ po: 30 });
  await expectConsistent('K4.1 short close');
  // b: sent then cancelled → 0
  okRes(await send(pb));
  okRes(await act(pb, 'cancel', { reason: 'supplier backed out' }));
  expect((await poQtyOf(mr))[b]).toBe(0);
  expect((await plan(mr))[b]).toMatchObject({ po: 0, toRfq: 40 });
  await expectConsistent('K4.2 cancel');
  // c: draft deleted → 0
  await k.A.ok.delete(`/inventory/purchase-order/${pc._id}`);
  expect((await poQtyOf(mr))[c]).toBe(0);
  expect((await plan(mr))[c]).toMatchObject({ po: 0, toRfq: 25 });
  await expectConsistent('K4.3 delete');
  // b again: a new PO for the freed 40; revision lowers to 25, discard brings back 40
  const pb2 = await newPo(poBody({ supplier: k.sTwo, mr, lines: [[b, 40, 5, 1]] }));
  okRes(await send(pb2));
  okRes(await act(pb2, 'revise', { reason: 'mill can make only 25' }));
  const r = await getPo(pb2);
  okRes(await k.A.put(`/inventory/purchase-order/${pb2._id}`, { items: [P.lineBody(r.items[0], { quantity: 25 })] }));
  expect((await poQtyOf(mr))[b]).toBe(25);
  okRes(await act(pb2, 'discard-revision'));
  expect((await poQtyOf(mr))[b]).toBe(40);
  await expectConsistent('K4.4 revise / discard');
});

test('K5 a revision cannot raise a line above what the MR still needs (the extra would be bought twice)', async () => {
  const a = uniq('K5 glue');
  const mr = await approvedMr([[a, 50]]);
  const po = await newPo(poBody({ mr, lines: [[a, 30, 5, 0]] }));
  await newPo(poBody({ supplier: k.sTwo, mr, lines: [[a, 20, 5, 0]] }));
  okRes(await send(po));
  okRes(await act(po, 'revise', { reason: 'mill wants a bigger lot' }));
  const p = await getPo(po);
  refused(await k.A.put(`/inventory/purchase-order/${po._id}`, { items: [P.lineBody(p.items[0], { quantity: 40 })] }), /still needs only 30/);
  refused(await k.A.put(`/inventory/purchase-order/${po._id}`, { items: [P.lineBody(p.items[0]), { itemType: 'other', itemName: a, quantity: 5, unit: 'Kg', rate: 5, gstPercent: 18, mrItemIndex: 0 }] }), /still needs only/);
  expect((await poQtyOf(mr))[a]).toBe(50);
  await expectConsistent('K5');
});

test('K6 amend of a cancelled PO when the MR was re-ordered meanwhile: refused (never more than the MR needs)', async () => {
  const a = uniq('K6 ink');
  const mr = await approvedMr([[a, 20]]);
  const po = await newPo(poBody({ mr, lines: [[a, 20, 5, 0]] }));
  okRes(await send(po));
  okRes(await act(po, 'cancel', { reason: 'supplier backed out' }));
  await newPo(poBody({ supplier: k.sTwo, mr, lines: [[a, 20, 5, 0]] }));
  refused(await act(po, 'amend'), /still needs only 0/);
  expect((await poQtyOf(mr))[a]).toBe(20);
  await expectConsistent('K6');
});

test('K7 moving a draft to another MR re-sums both MRs; a line of the old MR is refused on the new one', async () => {
  const a = uniq('K7 board');
  const mr1 = await approvedMr([[a, 10]]);
  const mr2 = await approvedMr([[a, 10]]);
  const mr3 = await approvedMr([[uniq('K7 other'), 10]]);
  const po = await newPo(poBody({ mr: mr1, lines: [[a, 10, 5, 0]] }));
  refused(await k.A.put(`/inventory/purchase-order/${po._id}`, { materialRequisition: idOf(mr3), items: [P.lineBody(po.items[0], { mrItemId: undefined, mrItemIndex: undefined })] }), /is not on/);
  okRes(await k.A.put(`/inventory/purchase-order/${po._id}`, { materialRequisition: idOf(mr2), items: [{ itemType: 'other', itemName: a, quantity: 10, unit: 'Kg', rate: 5, gstPercent: 18, _id: idOf(po.items[0]._id) }] }));
  expect((await poQtyOf(mr1))[a]).toBe(0);
  expect((await poQtyOf(mr2))[a]).toBe(10);
  await expectConsistent('K7');
});
