/**
 * BREAK 4: permissions, own rights, mass assignment, invalid ids. Refusals are 401/403/400/404 and never change
 * anything.
 */
const k = require('./_kit');

const { ctx, refused, idOf, day, line } = k;
const { GRN, PurchaseReturn, DebitNote } = k.models;
k.setup();

const role = async (name, permissions) => {
  const u = await k.makeUser({ name, permissions });
  return { u, c: k.api(u) };
};
const STORE = ['grn_create', 'grn_read', 'grn_update', 'grn_qc', 'purchaseOrder_read', 'purchaseReturn_read', 'purchaseReturn_update'];

test('4.1 receiver QC without grn_qcOwn → 403; viewer posts → 403; inspector without grn_post: QC saved, not posted', async () => {
  const { A } = ctx;
  const store = await role('Store', STORE);
  const viewer = await role('Viewer', ['grn_read']);
  const inspector = await role('Inspector', ['grn_read', 'grn_qc']);
  const { po, itemName } = await k.sentPo({ quantity: 20 });
  const grn = await store.c.ok.post('/inventory/grn', k.grnBody(po, 20));
  await store.c.ok.post(`/inventory/grn/${grn._id}/submit-qc`);
  refused(await store.c.post(`/inventory/grn/${grn._id}/complete-qc`, k.qcBody(20, 0)), /QC own receipt/, 403);
  refused(await viewer.c.post(`/inventory/grn/${grn._id}/complete-qc`, k.qcBody(20, 0)), /permission/i, 403);
  const qc = await inspector.c.ok.post(`/inventory/grn/${grn._id}/complete-qc`, k.qcBody(15, 5));
  expect(qc).toMatchObject({ posted: false });
  expect(await k.totals(itemName)).toMatchObject({ usable: 0, quarantine: 0 });
  refused(await viewer.c.post(`/inventory/grn/${grn._id}/post`), /permission/i, 403);
  refused(await inspector.c.post(`/inventory/grn/${grn._id}/post`), /permission/i, 403);
  refused(await store.c.post(`/inventory/grn/${grn._id}/post`), /permission/i, 403);
  await A.ok.post(`/inventory/grn/${grn._id}/post`);
  expect(await k.totals(itemName)).toMatchObject({ usable: 15, quarantine: 5 });
  await k.step('4.1');
});

test('4.2 resolve-only return routes refused for the store (review, decision, switch, dispute resolution, cancel as kept)', async () => {
  const { A } = ctx;
  const store = await role('Store', STORE);
  const { pr, itemName } = await k.rejectedDelivery({ quantity: 30, rejected: 10 });
  refused(await store.c.post(`/inventory/purchase-return/${pr._id}/review`, { note: 'keep them all', lines: line(pr, { keep: 10 }) }), /permission/i, 403);
  refused(await store.c.post(`/inventory/purchase-return/${pr._id}/cancel`, { reason: 'production uses them', disposition: 'kept' }), /permission/i, 403);
  refused(await store.c.post(`/inventory/purchase-return/${pr._id}/decision`, { type: 'debit_note' }), /permission/i, 403);
  await A.ok.post(`/inventory/purchase-return/${pr._id}/send-to-vendor`, { sendVia: 'manual' });
  refused(await store.c.post(`/inventory/purchase-return/${pr._id}/resolve-supplier-dispute`, { accept: true, reason: 'fine after all' }), /permission/i, 403);
  refused(await store.c.post(`/inventory/purchase-return/${pr._id}/switch-to-debit-note`, { reason: 'late supplier' }), /permission/i, 403);
  expect(await k.totals(itemName)).toMatchObject({ quarantine: 10 });
  expect((await PurchaseReturn.findById(pr._id).lean()).decision?.type || null).toBeNull();
});

test('4.3 retest result by the person who received the GRN needs the own right (it is a quality check of his own receipt)', async () => {
  const { B } = ctx;
  const store = await role('Store', STORE);
  const inspector = await role('Inspector', ['grn_read', 'grn_qc']);
  const { po, itemName } = await k.sentPo({ quantity: 30 });
  const grn = await store.c.ok.post('/inventory/grn', k.grnBody(po, 30));
  await store.c.ok.post(`/inventory/grn/${grn._id}/submit-qc`);
  await inspector.c.ok.post(`/inventory/grn/${grn._id}/complete-qc`, k.qcBody(20, 10));
  await ctx.A.ok.post(`/inventory/grn/${grn._id}/post`);
  const pr = await k.prOf((await k.grnOf(grn)).purchaseReturn);
  await B.ok.post(`/inventory/purchase-return/${pr._id}/review`, { note: 'inspector to measure again', lines: line(pr, { retest: 10 }) });
  // The receiver (no grn_qcOwn) "passes" the retest of his own receipt
  const res = await store.c.post(`/inventory/purchase-return/${pr._id}/retest-result`, { lines: line(pr, { passed: 10, failed: 0 }) });
  expect({ status: res.status, usable: (await k.totals(itemName)).usable }).toEqual({ status: 403, usable: 20 });
});

test('4.4 settle / dispute / cancel a debit note without the rights → 403', async () => {
  const { B } = ctx;
  const store = await role('Store', [...STORE, 'debitNote_read']);
  const { pr } = await k.rejectedDelivery({ quantity: 30, rejected: 10 });
  const decided = await B.ok.post(`/inventory/purchase-return/${pr._id}/decision`, { type: 'debit_note' });
  const dnId = idOf(decided.debitNote);
  refused(await store.c.post(`/inventory/debit-note/${dnId}/settle`, { settledAmount: 1 }), /permission/i, 403);
  refused(await store.c.post(`/inventory/debit-note/${dnId}/dispute`, { reason: 'x' }), /permission/i, 403);
  refused(await store.c.post(`/inventory/debit-note/${dnId}/resolve-dispute`, { action: 'cancel', reason: 'withdrawn now' }), /permission/i, 403);
  expect((await DebitNote.findById(dnId).lean()).debitNoteStatus).toBe('accepted');
});

test('4.5 mass assignment on GRN create / draft edit: status, posting, QC figures, ledger links, number are ignored', async () => {
  const { A, B } = ctx;
  const { po, itemName } = await k.sentPo({ quantity: 20 });
  const fake = idOf(k.fx.userId());
  const res = await A.post('/inventory/grn', {
    ...k.grnBody(po, 20, { acceptedQty: 5, rejectedQty: 15, qcStatus: 'passed', rate: 0.01 }),
    grnStatus: 'posted', postedToInventory: true, docstatus: 1, grnNumber: 'GRN-HACK', inventoryTransactions: [fake], qualityCheckDone: true, purchaseReturn: fake, supplier: fake, createdBy: fake,
  });
  expect(res.status).toBe(201);
  const g = await GRN.findById(res.body.data._id).lean();
  expect({ status: g.grnStatus, posted: !!g.postedToInventory, docstatus: g.docstatus, number: g.grnNumber === 'GRN-HACK', tx: (g.inventoryTransactions || []).length, qc: !!g.qualityCheckDone, pr: !!g.purchaseReturn, supplier: idOf(g.supplier), line: { accepted: g.items[0].acceptedQty, rejected: g.items[0].rejectedQty, qc: g.items[0].qcStatus, rate: g.items[0].rate } })
    .toEqual({ status: 'draft', posted: false, docstatus: 0, number: false, tx: 0, qc: false, pr: false, supplier: idOf(ctx.supplier), line: { accepted: 20, rejected: 0, qc: 'pending', rate: 10 } });
  const edit = await A.put(`/inventory/grn/${g._id}`, { grnStatus: 'pending_qc', postedToInventory: true, purchaseOrder: idOf(po), items: [{ poItemIndex: 0, receivedQty: 20, acceptedQty: 1, rejectedQty: 19, rate: 0.01 }] });
  expect(edit.status).toBe(200);
  const e = await GRN.findById(g._id).lean();
  expect({ status: e.grnStatus, posted: !!e.postedToInventory, accepted: e.items[0].acceptedQty, rejected: e.items[0].rejectedQty, rate: e.items[0].rate }).toEqual({ status: 'draft', posted: false, accepted: 20, rejected: 0, rate: 10 });
  await A.ok.post(`/inventory/grn/${g._id}/submit-qc`);
  await B.ok.post(`/inventory/grn/${g._id}/complete-qc`, k.qcBody(20, 0));
  expect(await k.totals(itemName)).toMatchObject({ usable: 20, value: 200 });
  await k.step('4.5');
});

test('4.6 mass assignment on purchase return / debit note PUT: only remarks change', async () => {
  const { A, B } = ctx;
  const { pr } = await k.rejectedDelivery({ quantity: 30, rejected: 10 });
  await A.ok.put(`/inventory/purchase-return/${pr._id}`, { remarks: 'note', items: [{ returnQty: 999, rejectedQty: 999, rate: 999, amount: 1 }], returnType: 'excess', disposition: 'scrap' });
  const p = await PurchaseReturn.findById(pr._id).lean();
  expect({ q: p.items[0].returnQty, r: p.items[0].rate, type: p.returnType, disp: p.disposition, remarks: p.remarks }).toEqual({ q: 10, r: 10, type: 'rejection', disp: 'return_to_vendor', remarks: 'note' });
  const decided = await B.ok.post(`/inventory/purchase-return/${pr._id}/decision`, { type: 'debit_note' });
  const before = await DebitNote.findById(idOf(decided.debitNote)).lean();
  await A.put(`/inventory/debit-note/${before._id}`, { remarks: 'dn note', totalAmount: 1, settledAmount: 99999, debitNoteStatus: 'settled', pendingAmount: 0 });
  const after = await DebitNote.findById(before._id).lean();
  expect({ total: after.totalAmount, settled: after.settledAmount, status: after.debitNoteStatus, lines: after.items.length }).toEqual({ total: before.totalAmount, settled: 0, status: 'accepted', lines: before.items.length });
});

test('4.7 invalid / unknown ids and list filter operators never 500', async () => {
  const { A } = ctx;
  const unknown = idOf(k.fx.userId());
  expect((await A.get('/inventory/grn/not-an-id')).status).toBe(400);
  expect((await A.post(`/inventory/grn/${unknown}/post`)).status).toBe(404);
  expect((await A.post(`/inventory/grn/${unknown}/complete-qc`, k.qcBody(1, 0))).status).toBe(404);
  expect((await A.post(`/inventory/purchase-return/${unknown}/review`, { note: 'unknown return', lines: [{ lineId: unknown, keep: 1 }] })).status).toBe(404);
  expect((await A.post(`/inventory/debit-note/${unknown}/settle`, { settledAmount: 1 })).status).toBe(404);
  expect((await A.post('/inventory/grn', { ...k.grnBody(unknown, 1) })).status).toBe(404);
  const list = await A.get('/inventory/grn', { filter: JSON.stringify({ $where: 'sleep(2000) || true', grnStatus: { $ne: null } }) });
  expect(list.status).toBeLessThan(500);
  const injected = await A.get('/inventory/grn', { filter: '{"status":{"$in":[0,1,2]}}' });
  expect(injected.status).toBeLessThan(500);
});

test('4.8 supplier link: operators / unknown fields in the body; decision after the return closed; a token of another return', async () => {
  const { A, B } = ctx;
  const one = await k.rejectedDelivery({ quantity: 30, rejected: 10 });
  await A.ok.post(`/inventory/purchase-return/${one.pr._id}/send-to-vendor`, { sendVia: 'manual' });
  const t1 = await k.tokenOf(one.pr);
  expect((await k.portalDecide(t1, { type: { $ne: null } })).status).toBe(400);
  expect((await k.portalDecide(t1, { type: 'debit_note', acceptAmount: true, recoveredCharges: { freight: 1e6 }, returnStatus: 'closed' })).status).toBe(200);
  const p = await PurchaseReturn.findById(one.pr._id).populate('debitNote').lean();
  // The supplier never adds charges to its own debit note
  expect({ status: p.returnStatus, charges: p.debitNote.items.length }).toEqual({ status: 'debit_note_raised', charges: 1 });
  await A.ok.post(`/inventory/purchase-return/${one.pr._id}/goods-returned`, { dispatchChallanNo: 'DC-L' });
  await B.ok.post(`/inventory/debit-note/${idOf(p.debitNote)}/settle`, { settledAmount: p.debitNote.totalAmount });
  expect((await k.prOf(one.pr)).returnStatus).toBe('closed');
  expect((await k.portalDecide(t1, { type: 'replacement', promisedDate: day(3) })).status).toBe(400);
  expect((await k.portalDecide(t1, { type: 'dispute', disputeReason: 'we dispute after closing' })).status).toBe(400);
});
