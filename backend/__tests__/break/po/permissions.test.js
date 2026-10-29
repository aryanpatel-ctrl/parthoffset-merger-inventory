/**
 * BREAK (PO, category 5): rights, mass assignment, operator injection, invalid ids, foreign line ids.
 */
const P = require('./poKit');

const { k, refused, okRes, poBody, newPo, getPo, rawPo, send, sentPo, act, receive, uniq, makeUser, api, idOf, oid, expectConsistent } = { ...P, oid: () => new (require('mongoose').Types.ObjectId)() };
P.setup();

let viewer; let editor; let sender; let canceller;
beforeAll(async () => {
  viewer = api(await makeUser({ name: 'Viewer', permissions: ['purchaseOrder_read'] }));
  editor = api(await makeUser({ name: 'Editor', permissions: ['purchaseOrder_read', 'purchaseOrder_create', 'purchaseOrder_update'] }));
  sender = api(await makeUser({ name: 'Sender', permissions: ['purchaseOrder_read', 'purchaseOrder_update', 'purchaseOrder_send'] }));
  canceller = api(await makeUser({ name: 'Canceller', permissions: ['purchaseOrder_read', 'purchaseOrder_cancel'] }));
});

test('R1 viewer: create, edit, submit, send, cancel, hold, revise, short close, delete, amend, remind all 403; reading works', async () => {
  const po = await sentPo(poBody({ supplier: k.sUnreg, lines: [[uniq('R1 glue'), 10, 5]] }));
  const draft = await newPo(poBody({ supplier: k.sUnreg, lines: [[uniq('R1 draft'), 10, 5]] }));
  const before = await rawPo(po);
  refused(await viewer.post('/inventory/purchase-order', poBody({ supplier: k.sUnreg, lines: [[uniq('R1 x'), 1, 1]] })), /permission/, 403);
  refused(await viewer.put(`/inventory/purchase-order/${draft._id}`, { remarks: 'x' }), /permission/, 403);
  refused(await viewer.delete(`/inventory/purchase-order/${draft._id}`), /permission/, 403);
  refused(await viewer.post(`/inventory/purchase-order/${draft._id}/submit`), /permission/, 403);
  refused(await send(draft, viewer), /permission/, 403);
  for (const [path, body] of [
    ['cancel', { reason: 'not needed any more' }], ['hold', { reason: 'client payment pending' }], ['revise', { reason: 'mill raised the price' }],
    ['short-close', { lines: [{ poItemId: idOf(po.items[0]._id), qty: 1 }], reason: 'mill stopped' }], ['amend', {}],
    ['remind-delivery', {}], ['reopen', { note: 'please accept' }],
  ]) {
    // eslint-disable-next-line no-await-in-loop
    refused(await act(po, path, body, viewer), /permission/, 403);
  }
  refused(await viewer.get(`/inventory/purchase-order/${po._id}/supplier-link`), /permission/, 403);
  expect((await viewer.get(`/inventory/purchase-order/${po._id}`)).status).toBe(200);
  const after = await rawPo(po);
  expect({ st: after.poStatus, hold: !!after.hold?.active, rev: after.revision || 0 }).toEqual({ st: before.poStatus, hold: false, rev: before.revision || 0 });
});

test('R2 without purchaseOrder_send: Send / revise / reopen 403 even with update; without _approve: short close 403; without _cancel: cancel 403', async () => {
  const draft = await newPo(poBody({ supplier: k.sUnreg, lines: [[uniq('R2 ink'), 10, 5]] }), editor);
  const c0 = await P.counter();
  refused(await send(draft, editor), /permission/, 403);
  expect(await P.counter()).toBe(c0);
  const po = await sentPo(poBody({ supplier: k.sUnreg, lines: [[uniq('R2 roll'), 100, 5]] }));
  await receive(po, [[po.items[0], 10]]);
  refused(await act(po, 'revise', { reason: 'mill raised the price' }, editor), /permission/, 403);
  refused(await act(po, 'short-close', { lines: [{ poItemId: idOf(po.items[0]._id), qty: 5 }], reason: 'mill stopped' }, sender), /permission/, 403);
  refused(await act(po, 'cancel', { reason: 'not needed any more' }, sender), /permission/, 403);
  // The sender may send; the canceller may cancel (only what the rules allow)
  const d2 = await newPo(poBody({ supplier: k.sUnreg, lines: [[uniq('R2 sent'), 10, 5]] }));
  okRes(await send(d2, sender));
  okRes(await act(d2, 'cancel', { reason: 'not needed any more' }, canceller));
  expect((await rawPo(po)).items[0].shortClosedQty || 0).toBe(0);
});

test('R3 mass assignment on create: poStatus, poNumber, docstatus, approvedBy, receivedQty, shortClosedQty, hold, revision, totals are ignored', async () => {
  const fake = idOf(oid());
  const body = poBody({ supplier: k.sUnreg, lines: [[uniq('R3 glue'), 10, 5, null, { receivedQty: 10, shortClosedQty: 3, pendingQty: 0, sources: [{ mr: fake, qty: 10 }] }]] });
  const res = okRes(await k.A.post('/inventory/purchase-order', {
    ...body, poStatus: 'received', poNumber: 'PO-HACK-0001', docstatus: 1, approvedBy: fake, approvedAt: new Date(), sentToVendorAt: new Date(),
    hold: { active: true }, revision: 5, totalAmount: 1, grandTotal: 1, createdBy: fake, status: 1, grns: [fake], linkedRfq: undefined,
  }));
  const p = await rawPo(res);
  expect({
    st: p.poStatus, no: p.poNumber || null, doc: p.docstatus, ap: p.approvedBy || null, sent: p.sentToVendorAt || null, hold: !!p.hold?.active, rev: p.revision || 0,
    rec: p.items[0].receivedQty || 0, sc: p.items[0].shortClosedQty || 0, src: (p.items[0].sources || []).length, total: p.totalAmount,
  }).toEqual({ st: 'draft', no: null, doc: 0, ap: null, sent: null, hold: false, rev: 0, rec: 0, sc: 0, src: 0, total: 50 });
  expect(String(p.createdBy)).not.toBe(fake);
});

test('R4 mass assignment on update: workflow fields in the body of a draft edit are ignored; receivedQty on a line is ignored', async () => {
  const po = await newPo(poBody({ supplier: k.sUnreg, lines: [[uniq('R4 glue'), 10, 5]] }));
  okRes(await k.A.put(`/inventory/purchase-order/${po._id}`, {
    remarks: 'edited', poStatus: 'approved', poNumber: 'PO-HACK-2', docstatus: 1, approvedBy: idOf(oid()), hold: { active: true },
    items: [P.lineBody(po.items[0], { receivedQty: 10, shortClosedQty: 10 })],
  }));
  const p = await rawPo(po);
  expect({ st: p.poStatus, no: p.poNumber || null, doc: p.docstatus, ap: p.approvedBy || null, rec: p.items[0].receivedQty || 0, sc: p.items[0].shortClosedQty || 0, rem: p.remarks })
    .toEqual({ st: 'draft', no: null, doc: 0, ap: null, rec: 0, sc: 0, rem: 'edited' });
});

test('R5 Mongo operators in bodies and query strings: refused at the door or treated as text, never 5xx, never a wider match', async () => {
  const po = await newPo(poBody({ supplier: k.sUnreg, lines: [[uniq('R5 glue'), 10, 5]] }));
  refused(await k.A.post('/inventory/purchase-order', { ...poBody({ supplier: k.sUnreg, lines: [[uniq('R5 x'), 1, 1]] }), supplier: { $ne: null } }), /Supplier|supplier/);
  refused(await k.A.post('/inventory/purchase-order', poBody({ supplier: k.sUnreg, lines: [[uniq('R5 y'), { $gt: 0 }, 1]] })), /quantity|number/i);
  refused(await k.A.post('/inventory/purchase-order', { ...poBody({ supplier: k.sUnreg, lines: [[uniq('R5 z'), 1, 1]] }), materialRequisition: { $exists: true } }), /Material Requisition|must be/);
  refused(await act(po, 'cancel', { reason: { $ne: '' } }), /reason|string/i);
  refused(await act(po, 'short-close', { lines: [{ poItemId: { $ne: null }, qty: 1 }], reason: 'mill stopped' }), /line|Invalid/i);
  refused(await k.A.post('/inventory/gate-entries', { purchaseOrder: { $ne: null }, items: [{ itemName: 'x', challanQty: 1 }] }), /purchaseOrder|must be/);
  const listed = await k.A.get('/inventory/purchase-order', { filter: JSON.stringify({ status: 2, $where: 'sleep(100)', poStatus: { $regex: '.*' } }) });
  expect(listed.status).toBeLessThan(500);
  const odd = await k.A.get('/inventory/purchase-order', { search: '.*(a+)+$' });
  expect(odd.status).toBeLessThan(500);
});

test('R6 invalid ids: malformed → 400, unknown → 404, for read, edit, workflow and gate entry', async () => {
  refused(await k.A.get('/inventory/purchase-order/not-an-id'), /Invalid ID/, 400);
  refused(await k.A.get(`/inventory/purchase-order/${oid()}`), /not found/i, 404);
  refused(await k.A.post(`/inventory/purchase-order/${oid()}/send-to-vendor`, { sendVia: 'manual' }), /not found/i);
  refused(await k.A.post(`/inventory/purchase-order/${oid()}/cancel`, { reason: 'not needed any more' }), /not found/i, 404);
  refused(await k.A.post('/inventory/purchase-order/123/cancel', { reason: 'not needed any more' }), /Invalid ID/, 400);
  refused(await k.A.post('/inventory/purchase-order', poBody({ supplier: { _id: oid() }, lines: [[uniq('R6 x'), 1, 1]] })), /Supplier/);
  refused(await k.A.post('/inventory/purchase-order', { ...poBody({ supplier: k.sUnreg, lines: [[uniq('R6 y'), 1, 1]] }), supplier: idOf(oid()) }), /Supplier not found/);
  refused(await k.A.post('/inventory/gate-entries', { purchaseOrder: idOf(oid()), items: [{ itemName: 'x', challanQty: 1 }] }), /not found/i);
});

test('R7 another PO\'s line ids: an edit cannot take over PO B\'s line, a short close of PO A with B\'s line id is refused', async () => {
  const a = await sentPo(poBody({ supplier: k.sUnreg, lines: [[uniq('R7 a'), 100, 5]] }));
  const b = await sentPo(poBody({ supplier: k.sUnreg, lines: [[uniq('R7 b'), 100, 5]] }));
  await receive(a, [[a.items[0], 10]]);
  await receive(b, [[b.items[0], 10]]);
  refused(await act(a, 'short-close', { lines: [{ poItemId: idOf(b.items[0]._id), qty: 5 }], reason: 'mill stopped' }, k.B), /not on/);
  // A draft edit that sends B's line id: refused (only this PO's own line ids are accepted on an edit); B untouched
  const d = await newPo(poBody({ supplier: k.sUnreg, lines: [[uniq('R7 d'), 5, 5]] }));
  refused(await k.A.put(`/inventory/purchase-order/${d._id}`, { items: [{ ...P.lineBody(d.items[0]), _id: idOf(b.items[0]._id) }] }), /not a line of this PO/);
  const dd = await rawPo(d);
  expect(idOf(dd.items[0]._id)).not.toBe(idOf(b.items[0]._id));
  expect(dd.items[0].receivedQty || 0).toBe(0);
  expect((await rawPo(b)).items[0].receivedQty).toBe(10);
  await expectConsistent('R7');
});

test('R8 a NEW PO cannot be created with a line id copied from another PO (ids are the server\'s)', async () => {
  const b = await sentPo(poBody({ supplier: k.sUnreg, lines: [[uniq('R8 b'), 100, 5]] }));
  const res = okRes(await k.A.post('/inventory/purchase-order', poBody({ supplier: k.sUnreg, lines: [[uniq('R8 a'), 5, 5, null, { _id: idOf(b.items[0]._id) }]] })));
  expect(idOf((await rawPo(res)).items[0]._id)).not.toBe(idOf(b.items[0]._id));
});

test('R9a create with two lines sharing one line id: refused or given distinct ids (else the second line can never be received)', async () => {
  const dup = idOf(oid());
  const res = await k.A.post('/inventory/purchase-order', poBody({ supplier: k.sUnreg, lines: [[uniq('R9 a'), 5, 5, null, { _id: dup }], [uniq('R9 b'), 7, 5, null, { _id: dup }]] }));
  if (res.status >= 400) return;
  const po = res.body.data;
  const ids = (await rawPo(po)).items.map((l) => idOf(l._id));
  if (new Set(ids).size === 2) return;
  // Consequence: receiving the second line (by its position) lands on the first line
  okRes(await send(po));
  const g = await k.A.post('/inventory/grn', { purchaseOrder: idOf(po), receiptDate: P.day(0), items: [{ poItemIndex: 1, receivedQty: 7, storageLocation: idOf(k.bin) }] });
  expect(g.status).toBe(201);
  await k.A.ok.post(`/inventory/grn/${g.body.data._id}/submit-qc`);
  const qc = await k.A.post(`/inventory/grn/${g.body.data._id}/complete-qc`, { items: [{ itemIndex: 0, acceptedQty: 7 }] });
  const after = await rawPo(po);
  expect({ distinctIds: new Set(ids).size, qc: qc.status, received: after.items.map((l) => l.receivedQty || 0) }).toEqual({ distinctIds: 2, qc: 200, received: [0, 7] });
});

test('R9b edit of a draft sending one line id twice: refused or given distinct ids', async () => {
  const d = await newPo(poBody({ supplier: k.sUnreg, lines: [[uniq('R9 c'), 5, 5], [uniq('R9 d'), 6, 5]] }));
  const ed = await k.A.put(`/inventory/purchase-order/${d._id}`, { items: [P.lineBody(d.items[0]), { ...P.lineBody(d.items[1]), _id: idOf(d.items[0]._id) }] });
  if (ed.status >= 400) return;
  const ids = (await rawPo(d)).items.map((l) => idOf(l._id));
  expect(new Set(ids).size).toBe(ids.length);
});

test('R9c revision of a partly received PO repeating a received line\'s id: refused (else the receipt is counted twice)', async () => {
  const name = uniq('R9 recv');
  const po = await sentPo(poBody({ supplier: k.sUnreg, lines: [[name, 100, 5]] }));
  await receive(po, [[po.items[0], 40]]);
  okRes(await act(po, 'revise', { reason: 'mill asked for a split' }));
  const p = await getPo(po);
  const res = await k.A.put(`/inventory/purchase-order/${po._id}`, { items: [P.lineBody(p.items[0]), P.lineBody(p.items[0], { quantity: 50 })] });
  if (res.status >= 400) return;
  okRes(await send(po));
  const after = await rawPo(po);
  const received = after.items.reduce((t, l) => t + (l.receivedQty || 0), 0);
  expect({ lines: after.items.length, distinctIds: new Set(after.items.map((l) => idOf(l._id))).size, totalReceivedOnPo: received }).toEqual({ lines: after.items.length, distinctIds: after.items.length, totalReceivedOnPo: 40 });
});
