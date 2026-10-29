/**
 * End-to-end through the HTTP API (routes, validators, permissions, error handling — nothing mocked):
 * MR → RFQ → quote → award → PO → send → confirm → GRN (QC split) → quarantine → return (debit note, withdrawn,
 * then replacement) → second GRN → issue → return → cancel; plus a second chain that walks the backward paths
 * (cancel refused while goods are out, cancel after they are back, amend, re-post) and a stock adjustment.
 *
 * After EVERY step the invariants are checked: stock rows equal their ledger, stock value = qty × rate, the PO's
 * received figure equals its posted GRNs, and the MR's ordered figure equals its live POs.
 */
const db = require('../helpers/db');
const fx = require('../helpers/fixtures');
const { api, makeUser } = require('../helpers/http');
const { expectConsistent } = require('../helpers/invariants');
const Supplier = require('../../modules/master/models/supplier.model');

const { InventoryStock, PurchaseOrder, MaterialRequisition, GRN } = fx.models;

beforeAll(db.connect);
afterAll(db.disconnect);

const day = (n) => new Date(Date.now() + n * 864e5).toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' });
const today = day(0);
let buyer; let approver; let store; let supplier; let bin;
let A; // api as buyer (super admin)
let B; // api as approver (super admin)

const stockRow = async (locationId, batch = 'B1') => InventoryStock.findOne({ itemName: 'Kraft paper', location: locationId, batchNumber: batch, status: 1 }).lean();
const listOf = (r) => (Array.isArray(r) ? r : r?.rows || r?.data || r?.returns || []);
const quarantineQty = async () => listOf(await A.ok.get('/inventory/stock/quarantine')).filter((r) => r.itemName === 'Kraft paper').reduce((t, r) => t + (r.quantity || 0), 0);
const getPo = async (id) => A.ok.get(`/inventory/purchase-order/${id}`);
const getMr = async (id) => A.ok.get(`/inventory/material-requisition/${id}`);


beforeAll(async () => {
  buyer = await makeUser({ name: 'Buyer', superAdmin: true });
  approver = await makeUser({ name: 'Approver', superAdmin: true });
  store = await makeUser({ name: 'Store', superAdmin: true });
  A = api(buyer); B = api(approver);
  supplier = await Supplier.create({ supplierName: 'Apex Paper', gstRegistrationType: 'unregistered', state: 'Gujarat', status: 1 });
  bin = await fx.location();
});

describe('chain A: MR → RFQ → PO → GRN with QC split → return → replacement → issue', () => {
  const S = {};

  test('MR: create, submit, approve (not by the requester)', async () => {
    // Raised by a planner who may approve other people's MRs but not his own (no "Approve own MR"; a Super Admin
    // would hold it)
    const planner = api(await makeUser({ name: 'Planner', permissions: ['materialRequisition_read', 'materialRequisition_create', 'materialRequisition_update', 'materialRequisition_approve'] }));
    const created = await planner.ok.post('/inventory/material-requisition', {
      origin: 'advance_purchase', purpose: { category: 'safety_stock', text: 'buffer for the season' }, requestingDepartment: 'production',
      requiredDate: day(10), items: [{ itemType: 'other', itemName: 'Kraft paper', quantity: 100, unit: 'Kg' }],
    });
    S.mr = created._id;
    expect(created).toMatchObject({ mrStatus: 'draft', docstatus: 0 });
    await planner.ok.post(`/inventory/material-requisition/${S.mr}/submit`);
    const self = await planner.post(`/inventory/material-requisition/${S.mr}/approve`, { comment: 'approving my own' });
    expect(self.status).toBe(403);
    expect(self.body.message).toMatch(/only a role with 'Approve own MR' may approve it/);
    const approved = await B.ok.post(`/inventory/material-requisition/${S.mr}/approve`, { comment: 'budget approved' });
    await B.post(`/inventory/material-requisition/${S.mr}/send-for-rfq`); // approved lines are bought once sent for RFQ
    expect(approved.mrStatus || (await getMr(S.mr)).mrStatus).toBe('approved');
    const plan = await A.ok.get(`/inventory/material-requisition/${S.mr}/rfq-plan`);
    expect(plan.items[0]).toMatchObject({ need: 100, toRfq: 100, onOrder: 0 });
    await expectConsistent('MR approved');
  });

  test('RFQ: raised for the need, sent, quoted, awarded; a second RFQ for the same need is refused', async () => {
    const rfq = await A.ok.post('/inventory/rfq', {
      materialRequisition: S.mr, validUntil: day(5), suppliers: [{ supplier: String(supplier._id) }],
      items: [{ itemType: 'other', itemName: 'Kraft paper', quantity: 100, unit: 'Kg', mrItemIndex: 0 }],
    });
    S.rfq = rfq._id;
    const dup = await A.post('/inventory/rfq', { materialRequisition: S.mr, validUntil: day(5), suppliers: [{ supplier: String(supplier._id) }], items: [{ itemType: 'other', itemName: 'Kraft paper', quantity: 10, unit: 'Kg', mrItemIndex: 0 }] });
    expect(dup.status).toBe(400);
    expect(dup.body.message).toMatch(/only 0 Kg still needs an RFQ/);
    await A.ok.post(`/inventory/rfq/${S.rfq}/send`, { sendVia: 'manual' });
    const tooMuch = await A.post(`/inventory/rfq/${S.rfq}/quote`, { supplier: String(supplier._id), validUntil: day(30), items: [{ rfqItemIndex: 0, itemName: 'Kraft paper', quotedQty: 120, unit: 'Kg', rate: 10 }] });
    expect(tooMuch.status).toBe(400);
    const quoted = await A.ok.post(`/inventory/rfq/${S.rfq}/quote`, { supplier: String(supplier._id), validUntil: day(30), items: [{ rfqItemIndex: 0, itemName: 'Kraft paper', quotedQty: 100, unit: 'Kg', rate: 10 }] });
    S.quote = quoted.quote?._id || quoted.quote;
    const awarded = await A.ok.post(`/inventory/rfq/${S.rfq}/select-quote`, { quoteId: String(S.quote), selectionReason: 'only one' });
    expect(awarded.rfqStatus).toBe('closed');
    const plan = await A.ok.get(`/inventory/material-requisition/${S.mr}/rfq-plan`);
    expect(plan.items[0]).toMatchObject({ rfqQty: 100, toRfq: 0 });
    await expectConsistent('RFQ awarded');
  });

  test('PO: generated from the award (draft), submitted (auto-approved under the limit), sent, confirmed', async () => {
    const made = await A.ok.post(`/inventory/rfq/${S.rfq}/generate-po`);
    const po = made.purchaseOrder || made.purchaseOrders?.[0];
    S.po = po._id;
    expect(po).toMatchObject({ poStatus: 'draft', subtotal: 1000, totalAmount: 1000 });
    expect((await getMr(S.mr)).items[0].poQty).toBe(100);
    const again = await A.post(`/inventory/rfq/${S.rfq}/generate-po`);
    expect(again.status).toBe(400);
    // A GRN cannot be made before the PO is sent
    const early = await A.post('/inventory/grn', { purchaseOrder: S.po, receiptDate: today, items: [{ poItemIndex: 0, receivedQty: 10, storageLocation: String(bin._id), batchNumber: 'B1' }] });
    expect(early.status).toBe(400);
    expect(early.body.message).toMatch(/send it to the supplier first/);

    const submitted = await A.ok.post(`/inventory/purchase-order/${S.po}/submit`);
    expect(submitted.poStatus).toBe('approved');
    const sent = await A.ok.post(`/inventory/purchase-order/${S.po}/send-to-vendor`, { sendVia: 'manual' });
    expect(sent.poStatus).toBe('sent_to_vendor');
    // Staff no longer record a supplier's confirmation (only the supplier, on its own PO link); goods can be
    // received on a sent PO either way
    expect((await A.post(`/inventory/purchase-order/${S.po}/acknowledge`, { vendorReferenceNo: 'APX-77' })).status).toBe(404);
    // The PO link stays with the supplier; nothing is in stock yet
    expect(await stockRow(bin._id)).toBeNull();
    await expectConsistent('PO confirmed');
  });

  test('GRN 1: 60 received, QC accepts 50 and rejects 10 → bin 50, quarantine 10, PO partly received, return opened', async () => {
    const grn = await A.ok.post('/inventory/grn', { purchaseOrder: S.po, receiptDate: today, items: [{ poItemIndex: 0, receivedQty: 60, storageLocation: String(bin._id), batchNumber: 'B1' }] });
    S.grn1 = grn._id;
    expect(grn.items[0]).toMatchObject({ rate: 10, orderedQty: 100, receivedQty: 60 });
    // Posting before QC is refused
    const early = await A.post(`/inventory/grn/${S.grn1}/post`);
    expect(early.status).toBe(400);
    await A.ok.post(`/inventory/grn/${S.grn1}/submit-qc`);
    const badSplit = await A.post(`/inventory/grn/${S.grn1}/complete-qc`, { items: [{ itemIndex: 0, acceptedQty: 55, rejectedQty: 10 }] });
    expect(badSplit.status).toBe(400);
    // Completing QC posts to stock in the same action (the user may post)
    const posted = await A.ok.post(`/inventory/grn/${S.grn1}/complete-qc`, { items: [{ itemIndex: 0, acceptedQty: 50, rejectedQty: 10, rejectionReasonCode: 'physical_damage' }] });
    expect(posted).toMatchObject({ posted: true, grnStatus: 'posted' });

    const row = await stockRow(bin._id);
    expect(row).toMatchObject({ quantity: 50, rate: 10, value: 500 });
    expect(await quarantineQty()).toBe(10);
    const po = await getPo(S.po);
    expect(po.poStatus).toBe('partially_received');
    expect(po.items[0]).toMatchObject({ receivedQty: 50, pendingQty: 50 });
    const returns = listOf(await A.ok.get(`/inventory/purchase-return/by-grn/${S.grn1}`));
    expect(returns).toHaveLength(1);
    S.pr = returns[0]._id;
    expect(returns[0].returnStatus).toBe('draft');
    // Double post is refused, stock not doubled
    const twice = await A.post(`/inventory/grn/${S.grn1}/post`);
    expect(twice.status).toBe(400);
    expect((await stockRow(bin._id)).quantity).toBe(50);
    await expectConsistent('GRN 1 posted');
  });

  test('over-receipt is refused: only the open 50 can still be received', async () => {
    const res = await A.post('/inventory/grn', { purchaseOrder: S.po, receiptDate: today, items: [{ poItemIndex: 0, receivedQty: 60, storageLocation: String(bin._id), batchNumber: 'B1' }] });
    expect(res.status).toBe(400);
    expect(res.body.message).toMatch(/only 50 kg can still be received/i);
  });

  test('return: debit note raised → PO closed short by 10 and an urgent re-order MR; the DN is disputed and withdrawn → everything restored', async () => {
    const decided = await A.ok.post(`/inventory/purchase-return/${S.pr}/decision`, { type: 'debit_note' });
    expect(decided.returnStatus).toBe('debit_note_raised');
    S.dn = decided.debitNote?._id || decided.debitNote;
    S.urgentMr = decided.urgentRequisition?._id || decided.urgentRequisition;
    let po = await getPo(S.po);
    expect(po.items[0]).toMatchObject({ receivedQty: 50, shortClosedQty: 10, pendingQty: 40 });
    // The re-order goes to review like any MR, then an approver approves it
    expect(await getMr(S.urgentMr)).toMatchObject({ mrStatus: 'pending_approval', isReorder: true });
    await B.ok.post(`/inventory/material-requisition/${S.urgentMr}/approve`, { comment: 'buy the 10 again' });
    await B.post(`/inventory/material-requisition/${S.urgentMr}/send-for-rfq`); // approved lines are bought once sent for RFQ
    const urgent = await getMr(S.urgentMr);
    expect(urgent).toMatchObject({ mrStatus: 'approved', isReorder: true });
    expect(urgent.items[0].quantity).toBe(10);
    // The original MR hands the 10 over to the re-order: its ordered figure drops to 90
    expect((await getMr(S.mr)).items[0].poQty).toBe(90);
    await expectConsistent('debit note raised');

    const dn = await A.ok.get(`/inventory/debit-note/${S.dn}`);
    expect(dn).toMatchObject({ debitNoteStatus: 'accepted', totalAmount: 100 });
    await A.ok.post(`/inventory/debit-note/${S.dn}/dispute`, { reason: 'supplier says goods were within spec' });
    const withdrawn = await A.ok.post(`/inventory/debit-note/${S.dn}/resolve-dispute`, { action: 'cancel', reason: 'agreed after inspection together' });
    expect(withdrawn.debitNoteStatus).toBe('cancelled');
    po = await getPo(S.po);
    expect(po.items[0]).toMatchObject({ receivedQty: 50, shortClosedQty: 0, pendingQty: 50 });
    expect((await A.ok.get(`/inventory/purchase-return/${S.pr}`)).returnStatus).toBe('sent_to_vendor');
    expect((await getMr(S.urgentMr)).mrStatus).toBe('cancelled');
    expect((await getMr(S.mr)).items[0].poQty).toBe(100);
    await expectConsistent('debit note withdrawn');
  });

  test('return: replacement promised; the rejected goods leave quarantine; GRN 2 completes the PO and the return', async () => {
    const decided = await A.ok.post(`/inventory/purchase-return/${S.pr}/decision`, { type: 'replacement', promisedDate: day(7) });
    expect(decided.returnStatus).toBe('replacement_pending');
    // Goods go back on a truck: quarantine empties (dispatch details)
    const dispatched = await A.ok.post(`/inventory/purchase-return/${S.pr}/goods-returned`, { dispatchChallanNo: 'DC-9', vehicleNumber: 'GJ-01-AB-1234' });
    expect(dispatched.dispatchChallanNo).toBe('DC-9');
    expect(await quarantineQty()).toBe(0);
    await expectConsistent('rejected goods dispatched');

    const grn = await A.ok.post('/inventory/grn', { purchaseOrder: S.po, receiptDate: today, items: [{ poItemIndex: 0, receivedQty: 50, storageLocation: String(bin._id), batchNumber: 'B1' }] });
    S.grn2 = grn._id;
    await A.ok.post(`/inventory/grn/${S.grn2}/submit-qc`);
    await A.ok.post(`/inventory/grn/${S.grn2}/complete-qc`, { items: [{ itemIndex: 0, acceptedQty: 50 }] });  // QC posts to stock in the same action
    expect(await stockRow(bin._id)).toMatchObject({ quantity: 100, value: 1000 });
    const po = await getPo(S.po);
    expect(po.poStatus).toBe('received');
    expect(po.items[0]).toMatchObject({ receivedQty: 100, pendingQty: 0 });
    const pr = await A.ok.get(`/inventory/purchase-return/${S.pr}`);
    expect(pr.returnStatus).toBe('replacement_received');
    expect(pr.items[0].replacedQty).toBe(10);
    // Backward: the replacement GRN cannot be cancelled (it settled the return)
    const cancelGrn = await A.post(`/inventory/grn/${S.grn2}/cancel`, { reason: 'booked by mistake' });
    expect(cancelGrn.status).toBe(400);
    expect(cancelGrn.body.message).toMatch(/replacement/);
    // Backward: a PO with goods received cannot be cancelled
    const cancelPo = await A.post(`/inventory/purchase-order/${S.po}/cancel`, { reason: 'changed our mind' });
    expect(cancelPo.status).toBe(400);
    await expectConsistent('GRN 2 posted');
  });

  test('issue: 30 out, 5 back, cancel refused after a return; a second issue is cancelled and the stock comes back', async () => {
    const issue = await A.ok.post('/inventory/material-issue', { issueDate: today, issuedTo: store.id, items: [{ itemType: 'other', itemName: 'Kraft paper', issuedQty: 30, unit: 'Kg' }] });
    S.issue = issue._id;
    const confirmed = await A.ok.post(`/inventory/material-issue/${S.issue}/issue`);
    expect(confirmed.issueStatus).toBe('issued');
    expect(await stockRow(bin._id)).toMatchObject({ quantity: 70, value: 700 });
    await A.ok.post(`/inventory/material-issue/${S.issue}/return`, { itemIndex: 0, returnedQty: 5, reason: 'left over' });
    const returned = await A.ok.get(`/inventory/material-issue/${S.issue}`);
    expect(returned.returns[0]).toMatchObject({ returnedQty: 5, returnTo: 'stock', reason: 'left over' });
    expect(returned.returns[0].returnedBy.name).toMatch(/^Buyer/);
    expect(await stockRow(bin._id)).toMatchObject({ quantity: 75, value: 750 });
    const tooMany = await A.post(`/inventory/material-issue/${S.issue}/return`, { itemIndex: 0, returnedQty: 26, reason: 'x' });
    expect(tooMany.status).toBe(400);
    const cancelAfterReturn = await A.post(`/inventory/material-issue/${S.issue}/cancel`, { reason: 'undo everything' });
    expect(cancelAfterReturn.status).toBe(400);

    const second = await A.ok.post('/inventory/material-issue', { issueDate: today, issuedTo: store.id, items: [{ itemType: 'other', itemName: 'Kraft paper', issuedQty: 10, unit: 'Kg' }] });
    await A.ok.post(`/inventory/material-issue/${second._id}/issue`);
    expect((await stockRow(bin._id)).quantity).toBe(65);
    const tooBig = await A.ok.post('/inventory/material-issue', { issueDate: today, issuedTo: store.id, items: [{ itemType: 'other', itemName: 'Kraft paper', issuedQty: 66, unit: 'Kg' }] });
    const refused = await A.post(`/inventory/material-issue/${tooBig._id}/issue`);
    expect(refused.status).toBe(400);
    expect(refused.body.message).toMatch(/Only 65 Kg/);
    await A.ok.post(`/inventory/material-issue/${second._id}/cancel`, { reason: 'issued to the wrong job' });
    expect(await stockRow(bin._id)).toMatchObject({ quantity: 75, value: 750 });
    await expectConsistent('issues done');
  });
});

describe('chain B: direct PO, backward paths of the receipt', () => {
  const S = {};

  test('direct PO against a new MR, sent; GRN posted; cancel refused while goods are out; cancel ok after they are back; amend and post again', async () => {
    const mr = await A.ok.post('/inventory/material-requisition', { origin: 'advance_purchase', purpose: { category: 'safety_stock', text: 'second lot' }, requestingDepartment: 'production', requiredDate: day(10), items: [{ itemType: 'other', itemName: 'Kraft paper', quantity: 20, unit: 'Kg' }] });
    await A.ok.post(`/inventory/material-requisition/${mr._id}/submit`);
    await B.ok.post(`/inventory/material-requisition/${mr._id}/approve`, { comment: 'approved for the second lot' });
    await B.post(`/inventory/material-requisition/${mr._id}/send-for-rfq`); // approved lines are bought once sent for RFQ
    const tooMuch = await A.post('/inventory/purchase-order', { supplier: String(supplier._id), materialRequisition: mr._id, expectedDeliveryDate: day(5), items: [{ itemType: 'other', itemName: 'Kraft paper', quantity: 25, unit: 'Kg', rate: 12, mrItemIndex: 0 }] });
    expect(tooMuch.status).toBe(400);
    expect(tooMuch.body.message).toMatch(/still needs only 20 Kg/);
    const po = await A.ok.post('/inventory/purchase-order', { supplier: String(supplier._id), materialRequisition: mr._id, expectedDeliveryDate: day(5), items: [{ itemType: 'other', itemName: 'Kraft paper', quantity: 20, unit: 'Kg', rate: 12, mrItemIndex: 0 }] });
    S.po = po._id;
    await A.ok.post(`/inventory/purchase-order/${S.po}/submit`);
    await A.ok.post(`/inventory/purchase-order/${S.po}/send-to-vendor`, { sendVia: 'manual' });

    const grn = await A.ok.post('/inventory/grn', { purchaseOrder: S.po, receiptDate: today, items: [{ poItemIndex: 0, receivedQty: 20, storageLocation: String(bin._id), batchNumber: 'B2' }] });
    await A.ok.post(`/inventory/grn/${grn._id}/submit-qc`);
    await A.ok.post(`/inventory/grn/${grn._id}/complete-qc`, { items: [{ itemIndex: 0, acceptedQty: 20 }] });  // QC posts to stock in the same action
    // Lot B2 at 12: its own row, its own rate (B1 stays at 10)
    expect(await stockRow(bin._id, 'B2')).toMatchObject({ quantity: 20, rate: 12, value: 240 });
    expect((await stockRow(bin._id, 'B1')).rate).toBe(10);
    await expectConsistent('chain B received');

    // 15 of the 20 are issued (the issue picks the oldest lot: B1 first, so pin the lot)
    const rowB2 = await stockRow(bin._id, 'B2');
    const issue = await A.ok.post('/inventory/material-issue', { issueDate: today, issuedTo: store.id, items: [{ itemType: 'other', itemName: 'Kraft paper', issuedQty: 15, unit: 'Kg', inventoryStock: String(rowB2._id) }] });
    await A.ok.post(`/inventory/material-issue/${issue._id}/issue`);
    expect((await stockRow(bin._id, 'B2')).quantity).toBe(5);
    const blocked = await A.post(`/inventory/grn/${grn._id}/cancel`, { reason: 'wrong lot number' });
    expect(blocked.status).toBe(400);
    expect(blocked.body.message).toMatch(/already issued|Not enough stock/);

    // Back to stock, then the GRN can be cancelled: stock out, PO waits again
    await A.ok.post(`/inventory/material-issue/${issue._id}/return`, { itemIndex: 0, returnedQty: 15, reason: 'job postponed' });
    expect((await stockRow(bin._id, 'B2')).quantity).toBe(20);
    const cancelled = await A.ok.post(`/inventory/grn/${grn._id}/cancel`, { reason: 'wrong lot number' });
    expect(cancelled.grnStatus).toBe('cancelled');
    expect((await stockRow(bin._id, 'B2')).quantity).toBe(0);
    const poAfter = await getPo(S.po);
    expect(poAfter.poStatus).toBe('sent_to_vendor');
    expect(poAfter.items[0]).toMatchObject({ receivedQty: 0, pendingQty: 20 });
    await expectConsistent('chain B GRN cancelled');

    // Amend: a draft copy, QC again, post again
    const amended = await A.ok.post(`/inventory/grn/${grn._id}/amend`);
    expect(amended.grnStatus).toBe('draft');
    expect(amended.grnNumber).toMatch(/-1$/);
    const amendTwice = await A.post(`/inventory/grn/${grn._id}/amend`);
    expect(amendTwice.status).toBe(400);
    await A.ok.post(`/inventory/grn/${amended._id}/submit-qc`);
    await A.ok.post(`/inventory/grn/${amended._id}/complete-qc`, { items: [{ itemIndex: 0, acceptedQty: 20 }] });  // QC posts to stock in the same action
    expect(await stockRow(bin._id, 'B2')).toMatchObject({ quantity: 20, rate: 12 });
    expect((await getPo(S.po)).poStatus).toBe('received');
    await expectConsistent('chain B amended GRN posted');
  });

  test('stock adjustment: a loss is posted and reversed; the ledger and values follow', async () => {
    const rowB2 = await stockRow(bin._id, 'B2');
    const adj = await A.ok.post('/inventory/adjustments', { adjustmentType: 'decrease', reasonCode: 'damaged', reasonDescription: 'water damage', items: [{ itemType: 'other', itemName: 'Kraft paper', inventoryStock: String(rowB2._id), location: String(bin._id), batchNumber: 'B2', unit: 'Kg', adjustmentQty: -4 }] });
    expect(adj.items[0]).toMatchObject({ systemQty: 20, rate: 12 });
    await A.ok.post(`/inventory/adjustments/${adj._id}/submit`);
    const posted = await A.ok.post(`/inventory/adjustments/${adj._id}/post`);
    expect(posted.adjustmentStatus).toBe('posted');
    expect(await stockRow(bin._id, 'B2')).toMatchObject({ quantity: 16, value: 192 });
    await expectConsistent('adjustment posted');
    const cancelled = await A.ok.post(`/inventory/adjustments/${adj._id}/cancel`, { reason: 'counted the wrong rack' });
    expect(cancelled.adjustmentStatus).toBe('cancelled');
    expect(await stockRow(bin._id, 'B2')).toMatchObject({ quantity: 20, value: 240 });
    await expectConsistent('adjustment cancelled');
  });
});

describe('permissions and list filters over HTTP', () => {
  test('an update-only user cannot cancel a PO, a reader cannot filter deleted documents in', async () => {
    const clerk = await makeUser({ name: 'Clerk', permissions: ['purchaseOrder_read', 'purchaseOrder_update'] });
    const C = api(clerk);
    const list = await C.ok.get('/inventory/purchase-order', { limit: 50 });
    const anyPo = listOf(list)[0];
    expect(anyPo).toBeTruthy();
    const forbidden = await C.post(`/inventory/purchase-order/${anyPo._id}/cancel`, { reason: 'not allowed' });
    expect(forbidden.status).toBe(403);
    // A soft-deleted PO is not reachable through the filter
    await PurchaseOrder.updateOne({ _id: anyPo._id }, { $set: { status: 2 } });
    const sneaky = await C.ok.get('/inventory/purchase-order', { filter: JSON.stringify({ status: 2 }), limit: 50 });
    expect(listOf(sneaky).some((p) => String(p._id) === String(anyPo._id))).toBe(false);
    const where = await C.get('/inventory/purchase-order', { filter: JSON.stringify({ $where: 'sleep(10)' }) });
    expect(where.status).toBe(200);
    await PurchaseOrder.updateOne({ _id: anyPo._id }, { $set: { status: 1 } });
    const noToken = await require('supertest')(require('../../app')).get('/admin/inventory/purchase-order');
    expect(noToken.status).toBe(401);
  });
});
