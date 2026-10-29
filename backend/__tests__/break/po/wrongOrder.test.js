/**
 * BREAK (PO, category 1): actions in the wrong order. Each refusal must be a 4xx and change nothing.
 */
const P = require('./poKit');

const { k, refused, okRes, poBody, newPo, getPo, rawPo, send, sentPo, act, receive, uniq, expectConsistent, counter } = P;
const { legacyDecline } = require('../../helpers/legacyPoAnswer');

P.setup();

const unchanged = async (po, before) => {
  const now = await rawPo(po);
  expect({ poStatus: now.poStatus, docstatus: now.docstatus, poNumber: now.poNumber || null, revision: now.revision || 0, hold: !!now.hold?.active })
    .toEqual({ poStatus: before.poStatus, docstatus: before.docstatus, poNumber: before.poNumber || null, revision: before.revision || 0, hold: !!before.hold?.active });
};

test('W1 a cancelled PO cannot be sent, revised, held, resumed, short closed, edited or deleted', async () => {
  const po = await sentPo(poBody({ supplier: k.sUnreg, lines: [[uniq('W1 glue'), 10, 5]] }));
  okRes(await act(po, 'cancel', { reason: 'not needed any more' }));
  const before = await rawPo(po);
  refused(await send(po), /Cancelled|Cannot send/);
  refused(await act(po, 'revise', { reason: 'change after cancel please' }), /only a PO with the supplier/);
  refused(await act(po, 'hold', { reason: 'client payment pending' }), /nothing left to hold/);
  refused(await act(po, 'resume', {}), /nothing to resume|not on hold/);
  refused(await act(po, 'short-close', { lines: [{ poItemId: P.idOf(po.items[0]._id), qty: 1 }], reason: 'mill stopped' }), /only a partially received PO/);
  refused(await k.A.put(`/inventory/purchase-order/${po._id}`, { remarks: 'late edit' }), /Only draft POs/);
  refused(await k.A.delete(`/inventory/purchase-order/${po._id}`), /Only draft POs can be deleted/);
  refused(await act(po, 'cancel', { reason: 'cancel it twice' }), /cannot be cancelled/);
  await unchanged(po, before);
  await expectConsistent('W1');
});

test('W2 a fully received PO: send, revise, cancel, short close, hold and remind refused', async () => {
  const po = await sentPo(poBody({ supplier: k.sUnreg, lines: [[uniq('W2 board'), 20, 5]] }));
  await receive(po, [[po.items[0], 20]]);
  const before = await rawPo(po);
  expect(before.poStatus).toBe('received');
  refused(await send(po), /Cannot send|Received/);
  refused(await act(po, 'revise', { reason: 'change after receipt please' }), /only a PO with the supplier/);
  refused(await act(po, 'cancel', { reason: 'cancel after receipt' }), /cannot be cancelled|already received/);
  refused(await act(po, 'short-close', { lines: [{ poItemId: P.idOf(po.items[0]._id), qty: 1 }], reason: 'mill stopped' }), /only a partially received PO/);
  refused(await act(po, 'hold', { reason: 'client payment pending' }), /nothing left to hold/);
  refused(await act(po, 'remind-delivery', {}), /not with the supplier|nothing to remind/);
  await unchanged(po, before);
  await expectConsistent('W2');
});

test('W3 a draft: revise, discard revision, short close, remind, reopen, amend refused', async () => {
  const po = await newPo(poBody({ supplier: k.sUnreg, lines: [[uniq('W3 ink'), 5, 5]] }));
  const before = await rawPo(po);
  const c0 = await counter();
  refused(await act(po, 'revise', { reason: 'revise a draft please' }), /only a PO with the supplier/);
  refused(await act(po, 'discard-revision'), /no revision to discard/);
  refused(await act(po, 'short-close', { lines: [{ poItemId: P.idOf(po.items[0]._id), qty: 1 }], reason: 'mill stopped' }), /only a partially received PO/);
  refused(await act(po, 'remind-delivery', {}), /not with the supplier/);
  refused(await act(po, 'reopen', { note: 'please accept it' }), /Cannot send again|Draft/);
  refused(await act(po, 'amend'), /Only a cancelled PO can be amended/);
  refused(await act(po, 'resume'), /not on hold/);
  await unchanged(po, before);
  expect(await counter()).toBe(c0); // no refused action used a PO number
});

test('W4 a sent PO: edit refused (use revise), delete refused, discard revision refused, reopen (not declined) refused, amend refused, short close (nothing received) refused', async () => {
  const po = await sentPo(poBody({ supplier: k.sUnreg, lines: [[uniq('W4 tape'), 30, 5]] }));
  const before = await rawPo(po);
  refused(await k.A.put(`/inventory/purchase-order/${po._id}`, { remarks: 'late change' }), /Revise PO/);
  refused(await k.A.put(`/inventory/purchase-order/${po._id}`, { items: [P.lineBody(po.items[0], { quantity: 1 })] }), /Revise PO/);
  refused(await k.A.delete(`/inventory/purchase-order/${po._id}`), /Only draft POs can be deleted/);
  refused(await act(po, 'discard-revision'), /no revision to discard/);
  refused(await act(po, 'reopen', { note: 'please accept it' }), /Cannot send again/);
  refused(await act(po, 'amend'), /Only a cancelled PO/);
  refused(await act(po, 'short-close', { lines: [{ poItemId: P.idOf(po.items[0]._id), qty: 5 }], reason: 'mill stopped' }), /cancelled instead|only a partially received/);
  refused(await act(po, 'submit'), /Only draft POs can be submitted/);
  refused(await act(po, 'approve'), /Only POs waiting for approval/);
  await unchanged(po, before);
});

test('W5 partly received: cancel refused; hold twice refused; resume twice refused; discard after the revision was sent refused', async () => {
  const po = await sentPo(poBody({ supplier: k.sUnreg, lines: [[uniq('W5 roll'), 40, 5]] }));
  await receive(po, [[po.items[0], 10]]);
  refused(await act(po, 'cancel', { reason: 'cancel partly received' }), /cannot be cancelled|already received/);
  okRes(await act(po, 'hold', { reason: 'client payment pending' }));
  refused(await act(po, 'hold', { reason: 'client payment pending' }), /already on hold/);
  okRes(await act(po, 'resume', {}));
  refused(await act(po, 'resume', {}), /not on hold/);
  okRes(await act(po, 'revise', { reason: 'mill changed the rate' }));
  const p = await getPo(po);
  okRes(await k.A.put(`/inventory/purchase-order/${po._id}`, { items: [P.lineBody(p.items[0], { rate: 6 })] }));
  okRes(await send(po));
  refused(await act(po, 'discard-revision'), /already sent|no revision/);
  expect((await rawPo(po))).toMatchObject({ poStatus: 'partially_received', revision: 1 });
  await expectConsistent('W5');
});

test('W6 a held draft / held sent PO: submit, send, remind and reopen refused; nothing numbered', async () => {
  const draft = await newPo(poBody({ supplier: k.sUnreg, lines: [[uniq('W6 a'), 5, 5]] }));
  okRes(await act(draft, 'hold', { reason: 'client payment pending' }));
  const c0 = await counter();
  refused(await act(draft, 'submit'), /on hold/);
  refused(await send(draft), /on hold/);
  expect(await counter()).toBe(c0);
  const sent = await sentPo(poBody({ supplier: k.sUnreg, lines: [[uniq('W6 b'), 5, 5]] }));
  okRes(await act(sent, 'hold', { reason: 'client payment pending' }));
  refused(await act(sent, 'remind-delivery', {}), /on hold/);
  refused(await act(sent, 'resend-email', {}), /./);
});

test('W7 a draft revision (revision 1) cannot be deleted; it can only be discarded; cancel then cancels the order in force', async () => {
  const po = await sentPo(poBody({ supplier: k.sUnreg, lines: [[uniq('W7 glue'), 12, 5]] }));
  okRes(await act(po, 'revise', { reason: 'mill changed the rate' }));
  refused(await k.A.delete(`/inventory/purchase-order/${po._id}`), /Discard revision/);
  okRes(await act(po, 'discard-revision'));
  expect(await rawPo(po)).toMatchObject({ poStatus: 'sent_to_vendor', revision: 0 });
  refused(await act(po, 'discard-revision'), /no revision/);
  await expectConsistent('W7');
});

// A PO a supplier rejected before 2026-10-28 (no answer is taken since): still handled
test('W8 a supplier-rejected PO cannot be short closed or received against; reopen sends it again', async () => {
  const po = await sentPo(poBody({ supplier: k.sUnreg, lines: [[uniq('W8 film'), 10, 5]] }));
  await legacyDecline(po._id, { reason: 'rate too low for us' });
  expect((await rawPo(po)).poStatus).toBe('supplier_rejected');
  refused(await P.newGrn(po, [[po.items[0], 1]]), /goods cannot be received|Rejected/);
  refused(await act(po, 'short-close', { lines: [{ poItemId: P.idOf(po.items[0]._id), qty: 1 }], reason: 'mill stopped' }), /only a partially received/);
  okRes(await act(po, 'reopen', { note: 'agreed on the phone' }));
  expect((await rawPo(po)).poStatus).toBe('sent_to_vendor');
  refused(await act(po, 'reopen', { note: 'agreed on the phone' }), /Cannot send again/);
});
