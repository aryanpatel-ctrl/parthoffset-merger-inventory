/**
 * Edge cases through the HTTP API, each scenario on its own documents so a failure names one rule:
 *   - Job Card MR: one main MR per Job Card, stock arriving for it is reserved for it, a second Job Card's MR
 *     cannot issue it, the first one can
 *   - two receipts / two issues racing for the last quantity
 *   - supplier declines on its link → reopen → revise (change order) → short close → Closed
 *   - a physical count with a receipt landing during the count (absolute quantity, not a stale delta)
 *   - quarantine: plain transfer refused, release from quarantine, scrap
 *   - permissions: post / issue / kept need their own rights
 */
const mongoose = require('mongoose');
const db = require('../helpers/db');
const fx = require('../helpers/fixtures');
const { api, makeUser } = require('../helpers/http');
const { expectConsistent } = require('../helpers/invariants');
const { legacyDecline } = require('../helpers/legacyPoAnswer');
const Supplier = require('../../modules/master/models/supplier.model');

const { InventoryStock, InventoryLocation } = fx.models;
const JobCardGenerate = require('../../modules/process_approval/models').JobCardGenerate;

beforeAll(db.connect);
afterAll(db.disconnect);

const day = (n) => new Date(Date.now() + n * 864e5).toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' });
const today = day(0);
const listOf = (r) => (Array.isArray(r) ? r : r?.rows || r?.data || []);
let buyer; let approver; let A; let B; let supplier; let bin;

const rowOf = async (name, locationId, batch) => InventoryStock.findOne({ itemName: name, location: locationId, ...(batch ? { batchNumber: batch } : {}), status: 1 }).lean();
const approvedMr = async (body) => {
  const mr = await A.ok.post('/inventory/material-requisition', { requestingDepartment: 'production', requiredDate: day(10), ...body });
  await A.ok.post(`/inventory/material-requisition/${mr._id}/submit`);
  await B.ok.post(`/inventory/material-requisition/${mr._id}/approve`, { comment: 'approved in the test' });
  await B.post(`/inventory/material-requisition/${mr._id}/send-for-rfq`); // approved lines are bought once sent for RFQ
  return mr;
};
/** Direct PO for one line, submitted and sent (auto-approved under the limit) */
const sentPo = async ({ mr, itemName, quantity, rate = 10, unit = 'Kg', itemType = 'other' }) => {
  const po = await A.ok.post('/inventory/purchase-order', { supplier: String(supplier._id), ...(mr ? { materialRequisition: mr._id } : {}), expectedDeliveryDate: day(5), items: [{ itemType, itemName, quantity, unit, rate, ...(mr ? { mrItemIndex: 0 } : {}) }] });
  await A.ok.post(`/inventory/purchase-order/${po._id}/submit`);
  await A.ok.post(`/inventory/purchase-order/${po._id}/send-to-vendor`, { sendVia: 'manual' });
  return po;
};
const receive = async (po, { quantity, batch, qc = {} }) => {
  const grn = await A.ok.post('/inventory/grn', { purchaseOrder: po._id, receiptDate: today, items: [{ poItemIndex: 0, receivedQty: quantity, storageLocation: String(bin._id), batchNumber: batch }] });
  await A.ok.post(`/inventory/grn/${grn._id}/submit-qc`);
  await A.ok.post(`/inventory/grn/${grn._id}/complete-qc`, { items: [{ itemIndex: 0, acceptedQty: quantity, ...qc }] });  // QC posts to stock in the same action
  return grn;
};
const openReturnOf = async (grnId) => listOf(await A.ok.get(`/inventory/purchase-return/by-grn/${grnId}`)).find((r) => !['cancelled', 'closed'].includes(r.returnStatus));

beforeAll(async () => {
  buyer = await makeUser({ name: 'Buyer', superAdmin: true });
  approver = await makeUser({ name: 'Approver', superAdmin: true });
  A = api(buyer); B = api(approver);
  supplier = await Supplier.create({ supplierName: 'Shree Boards', gstRegistrationType: 'unregistered', state: 'Gujarat', status: 1 });
  bin = await fx.location();
});

describe('Job Card MR and reservation', () => {
  test('one main MR per Job Card; goods bought for it are reserved for it; another Job Card cannot issue them', async () => {
    const jc1 = await JobCardGenerate.create({ status: 1, jobCardStatus: 'pending' });
    const jc2 = await JobCardGenerate.create({ status: 1, jobCardStatus: 'pending' });
    const mr1 = await approvedMr({ origin: 'job_card', jobCard: String(jc1._id), items: [{ itemType: 'other', itemName: 'Board', quantity: 40, unit: 'Kg' }] });
    const second = await A.post('/inventory/material-requisition', { origin: 'job_card', jobCard: String(jc1._id), requestingDepartment: 'production', requiredDate: day(10), items: [{ itemType: 'other', itemName: 'Board', quantity: 5, unit: 'Kg' }] });
    expect(second.status).toBe(409);
    expect(second.body.message).toMatch(/already has/);
    let plan = await A.ok.get(`/inventory/material-requisition/${mr1._id}/rfq-plan`);
    expect(plan.items[0]).toMatchObject({ need: 40, toRfq: 40 });

    const po = await sentPo({ mr: mr1, itemName: 'Board', quantity: 40 });
    await receive(po, { quantity: 40, batch: 'BD1' });
    plan = await A.ok.get(`/inventory/material-requisition/${mr1._id}/rfq-plan`);
    expect(plan.items[0]).toMatchObject({ need: 0, onOrder: 0, toRfq: 0, receivedQty: 40 });
    await expectConsistent('board received for MR1');

    // A second Job Card asks for the same board: the 40 in stock belong to MR1, so it still needs 30
    const mr2 = await approvedMr({ origin: 'job_card', jobCard: String(jc2._id), items: [{ itemType: 'other', itemName: 'Board', quantity: 30, unit: 'Kg' }] });
    plan = await A.ok.get(`/inventory/material-requisition/${mr2._id}/rfq-plan`);
    expect(plan.items[0]).toMatchObject({ need: 30, toRfq: 30 });
    const stock = listOf(await A.ok.get('/inventory/stock', { limit: 100 })).find((r) => r.itemName === 'Board');
    expect(stock).toMatchObject({ quantity: 40, reservedQty: 40, availableQty: 0 });
    expect(stock.reservedFor[0]).toMatchObject({ requisitionNo: mr1.requisitionNo, qty: 40 });

    const forMr2 = await A.ok.post('/inventory/material-issue', { issueDate: today, issuedTo: buyer.id, materialRequisition: mr2._id, items: [{ itemType: 'other', itemName: 'Board', issuedQty: 10, unit: 'Kg', mrItemIndex: 0 }] });
    const refused = await A.post(`/inventory/material-issue/${forMr2._id}/issue`);
    expect(refused.status).toBe(400);
    expect(refused.body.message).toMatch(/reserved for/);
    const forMr1 = await A.ok.post('/inventory/material-issue', { issueDate: today, issuedTo: buyer.id, materialRequisition: mr1._id, items: [{ itemType: 'other', itemName: 'Board', issuedQty: 40, unit: 'Kg', mrItemIndex: 0 }] });
    await A.ok.post(`/inventory/material-issue/${forMr1._id}/issue`);
    expect((await A.ok.get(`/inventory/material-requisition/${mr1._id}`)).mrStatus).toBe('fulfilled');
    expect((await rowOf('Board', bin._id)).quantity).toBe(0);
    await expectConsistent('MR1 issued');
  });
});

describe('races', () => {
  test('two receipts for the last 10 of a PO: one wins; two issues for the last lot: one wins', async () => {
    const po = await sentPo({ itemName: 'Ink black', quantity: 10, unit: 'Kg', rate: 500 });
    const mk = () => A.post('/inventory/grn', { purchaseOrder: po._id, receiptDate: today, items: [{ poItemIndex: 0, receivedQty: 10, storageLocation: String(bin._id), batchNumber: 'IK1' }] });
    const [r1, r2] = await Promise.all([mk(), mk()]);
    const winner = r1.status < 400 ? r1 : r2;
    const loser = r1.status < 400 ? r2 : r1;
    expect(winner.status).toBeLessThan(400);
    expect(loser.status).toBe(400);
    const grnId = winner.body.data?._id || winner.body.data?.data?._id;
    await A.ok.post(`/inventory/grn/${grnId}/submit-qc`);
    await A.ok.post(`/inventory/grn/${grnId}/complete-qc`, { items: [{ itemIndex: 0, acceptedQty: 10 }] });  // QC posts to stock in the same action
    await expectConsistent('ink received');

    const draft = () => A.ok.post('/inventory/material-issue', { issueDate: today, issuedTo: buyer.id, items: [{ itemType: 'other', itemName: 'Ink black', issuedQty: 8, unit: 'Kg' }] });
    const [d1, d2] = await Promise.all([draft(), draft()]);
    const [c1, c2] = await Promise.all([A.post(`/inventory/material-issue/${d1._id}/issue`), A.post(`/inventory/material-issue/${d2._id}/issue`)]);
    expect([c1.status, c2.status].filter((s) => s < 400)).toHaveLength(1);
    expect((await rowOf('Ink black', bin._id, 'IK1')).quantity).toBe(2);
    await expectConsistent('ink issued once');
  });
});

describe('supplier decline (before 2026-10-28) → reopen → revise → short close', () => {
  test('the PO survives the supplier saying no, a change order and a short close, ending Closed', async () => {
    const mr = await approvedMr({ origin: 'advance_purchase', purpose: { category: 'safety_stock', text: 'films buffer' }, items: [{ itemType: 'films', itemName: 'CTP film', quantity: 10, unit: 'Pcs' }] });
    const po = await sentPo({ mr, itemName: 'CTP film', quantity: 10, unit: 'Pcs', rate: 80, itemType: 'films' });
    const link = await A.ok.get(`/inventory/purchase-order/${po._id}/supplier-link`);
    const token = String(link.url || link.link || '').split('/').pop();
    expect(token).toMatch(/^[A-Za-z0-9_-]{43}$/);
    const request = require('supertest');
    const { server } = require('../helpers/http');
    // No supplier answer is taken since 2026-10-28; a PO declined before that is still handled
    expect((await request(server).post(`/vendor-po/api/${token}/decline`).send({ reason: 'machine breakdown', contactName: 'Ramesh' })).status).toBe(410);
    await legacyDecline(po._id, { reason: 'machine breakdown, cannot supply this month', byName: 'Ramesh' });
    let fresh = await A.ok.get(`/inventory/purchase-order/${po._id}`);
    expect(fresh.poStatus).toBe('supplier_rejected');
    expect(fresh.supplierResponse.reason).toMatch(/breakdown/);
    // The MR still counts the PO as ordered until the buyer decides
    expect((await A.ok.get(`/inventory/material-requisition/${mr._id}`)).items[0].poQty).toBe(10);

    await A.ok.post(`/inventory/purchase-order/${po._id}/reopen`, { note: 'spoke on the phone, please confirm' });
    expect((await A.ok.get(`/inventory/purchase-order/${po._id}`)).poStatus).toBe('sent_to_vendor');

    // Change order: the rate goes up; the supplier still has the first version until it is sent again
    const revised = await A.ok.post(`/inventory/purchase-order/${po._id}/revise`, { reason: 'supplier asks 85 per piece from this month' });
    expect(revised).toMatchObject({ poStatus: 'draft', revision: 1, docstatus: 1 });
    const line = (await A.ok.get(`/inventory/purchase-order/${po._id}`)).items[0];
    await A.ok.put(`/inventory/purchase-order/${po._id}`, { items: [{ _id: line._id, itemType: 'films', itemName: 'CTP film', quantity: 10, unit: 'Pcs', rate: 85, mrItemIndex: 0 }], expectedDeliveryDate: day(9), __v: (await A.ok.get(`/inventory/purchase-order/${po._id}`)).__v });
    await A.ok.post(`/inventory/purchase-order/${po._id}/submit`);
    await A.ok.post(`/inventory/purchase-order/${po._id}/send-to-vendor`, { sendVia: 'manual' });
    fresh = await A.ok.get(`/inventory/purchase-order/${po._id}`);
    expect(fresh).toMatchObject({ poStatus: 'sent_to_vendor', revision: 1, subtotal: 850 });
    expect(fresh.revisions).toHaveLength(1);
    // The edited line is the same line: receipts, bills and returns point to it by id
    expect(String(fresh.items[0]._id)).toBe(String(line._id));
    await expectConsistent('PO revised and sent');

    // A second revision is started and discarded: the supplier's version comes back, the line keeps its id
    await A.ok.post(`/inventory/purchase-order/${po._id}/revise`, { reason: 'supplier can deliver only part of it' });
    const version = () => A.ok.get(`/inventory/purchase-order/${po._id}`).then((d) => d.__v);
    await A.ok.put(`/inventory/purchase-order/${po._id}`, { items: [{ _id: line._id, itemType: 'films', itemName: 'CTP film', quantity: 8, unit: 'Pcs', rate: 85, mrItemIndex: 0 }], __v: await version() });
    fresh = await A.ok.get(`/inventory/purchase-order/${po._id}`);
    expect(fresh.items[0]).toMatchObject({ quantity: 8, pendingQty: 8 });
    expect(String(fresh.items[0]._id)).toBe(String(line._id));
    expect((await A.ok.get(`/inventory/material-requisition/${mr._id}`)).items[0].poQty).toBe(8);
    await A.ok.post(`/inventory/purchase-order/${po._id}/discard-revision`);
    fresh = await A.ok.get(`/inventory/purchase-order/${po._id}`);
    expect(fresh).toMatchObject({ poStatus: 'sent_to_vendor', revision: 1 });
    expect(fresh.items[0]).toMatchObject({ quantity: 10, pendingQty: 10 });
    expect((await A.ok.get(`/inventory/material-requisition/${mr._id}`)).items[0].poQty).toBe(10);
    await expectConsistent('second revision discarded');

    // 6 arrive at 85. The supplier raises the price for the rest: the partly received PO is revised; the line
    // cannot go below the 6 received, the 4 still to come arrive at the new rate, the first lot keeps its own
    await receive(po, { quantity: 6, batch: 'F1' });
    await A.ok.post(`/inventory/purchase-order/${po._id}/revise`, { reason: 'supplier asks 90 for the remaining pieces' });
    const cut = await A.put(`/inventory/purchase-order/${po._id}`, { items: [{ _id: line._id, itemType: 'films', itemName: 'CTP film', quantity: 5, unit: 'Pcs', rate: 90, mrItemIndex: 0 }], __v: await version() });
    expect(cut.status).toBe(400);
    expect(cut.body.message).toMatch(/already received/);
    await A.ok.put(`/inventory/purchase-order/${po._id}`, { items: [{ _id: line._id, itemType: 'films', itemName: 'CTP film', quantity: 10, unit: 'Pcs', rate: 90, mrItemIndex: 0 }], __v: await version() });
    await A.ok.post(`/inventory/purchase-order/${po._id}/submit`);
    await A.ok.post(`/inventory/purchase-order/${po._id}/send-to-vendor`, { sendVia: 'manual' });
    fresh = await A.ok.get(`/inventory/purchase-order/${po._id}`);
    expect(fresh).toMatchObject({ poStatus: 'partially_received', revision: 2 });
    expect(fresh.items[0]).toMatchObject({ quantity: 10, rate: 90, receivedQty: 6, pendingQty: 4 });
    expect(fresh.supplierResponse.status).toBe('pending');
    // The supplier's link shows revision 2 to supply (nothing to confirm); the PO stays partly received
    const shown = (await request(server).get(`/vendor-po/api/${token}`)).body.data;
    expect({ state: shown.state, revision: shown.po.revision }).toEqual({ state: 'open', revision: 2 });
    expect((await A.ok.get(`/inventory/purchase-order/${po._id}`)).poStatus).toBe('partially_received');
    const secondLot = await receive(po, { quantity: 4, batch: 'F2' });
    expect((await rowOf('CTP film', bin._id, 'F1'))).toMatchObject({ quantity: 6, rate: 85 });
    expect((await rowOf('CTP film', bin._id, 'F2'))).toMatchObject({ quantity: 4, rate: 90 });
    fresh = await A.ok.get(`/inventory/purchase-order/${po._id}`);
    expect(fresh.poStatus).toBe('received');
    expect(fresh.items[0]).toMatchObject({ receivedQty: 10, pendingQty: 0 });
    await expectConsistent('revised after partial receipt, then completed');
    // A received PO is not revised; cancel the last GRN to reopen it for the short-close part of the story
    expect((await A.post(`/inventory/purchase-order/${po._id}/revise`, { reason: 'nothing left to change' })).status).toBe(400);
    await A.ok.post(`/inventory/grn/${secondLot._id}/cancel`, { reason: 'second lot booked by mistake' });
    expect((await A.ok.get(`/inventory/purchase-order/${po._id}`)).items[0]).toMatchObject({ receivedQty: 6, pendingQty: 4 });

    // The rest will not come: short close the 4 → Closed, and the MR may buy the 4 elsewhere
    const closeMore = await A.post(`/inventory/purchase-order/${po._id}/short-close`, { lines: [{ poItemId: line._id, qty: 5 }], reason: 'supplier cannot deliver the rest' });
    expect(closeMore.status).toBe(400);
    const closed = await A.ok.post(`/inventory/purchase-order/${po._id}/short-close`, { lines: [{ poItemId: line._id, qty: 4 }], reason: 'supplier cannot deliver the rest' });
    expect(closed.poStatus).toBe('closed');
    expect(closed.items[0]).toMatchObject({ receivedQty: 6, shortClosedQty: 4, pendingQty: 0 });
    const plan = await A.ok.get(`/inventory/material-requisition/${mr._id}/rfq-plan`);
    // An advance purchase counts everything ordered as on order (its goods go to free stock); 6 live, 4 to buy again
    expect(plan.items[0]).toMatchObject({ onOrder: 6, receivedQty: 6, toRfq: 4 });
    expect((await A.ok.get(`/inventory/material-requisition/${mr._id}`)).items[0].poQty).toBe(6);
    await expectConsistent('PO closed short');
  });
});

describe('physical count', () => {
  test('a receipt during the count does not get counted twice: the adjustment brings the row to the counted figure', async () => {
    const countBin = await fx.location();
    const po = await sentPo({ itemName: 'Gum', quantity: 100, unit: 'Kg', rate: 3 });
    const grn = await A.ok.post('/inventory/grn', { purchaseOrder: po._id, receiptDate: today, items: [{ poItemIndex: 0, receivedQty: 60, storageLocation: String(countBin._id), batchNumber: 'G1' }] });
    await A.ok.post(`/inventory/grn/${grn._id}/submit-qc`);
    await A.ok.post(`/inventory/grn/${grn._id}/complete-qc`, { items: [{ itemIndex: 0, acceptedQty: 60 }] });  // QC posts to stock in the same action

    const audit = await A.ok.post('/inventory/audits', { auditTitle: 'Gum count', auditDate: today, locations: [String(countBin._id)] });
    await A.ok.post(`/inventory/audits/${audit._id}/initialize`);
    await A.ok.post(`/inventory/audits/${audit._id}/start`);
    // While the shelf is being counted (58 found), 40 more arrive
    const grn2 = await A.ok.post('/inventory/grn', { purchaseOrder: po._id, receiptDate: today, items: [{ poItemIndex: 0, receivedQty: 40, storageLocation: String(countBin._id), batchNumber: 'G1' }] });
    await A.ok.post(`/inventory/grn/${grn2._id}/submit-qc`);
    await A.ok.post(`/inventory/grn/${grn2._id}/complete-qc`, { items: [{ itemIndex: 0, acceptedQty: 40 }] });  // QC posts to stock in the same action
    expect((await rowOf('Gum', countBin._id, 'G1')).quantity).toBe(100);
    await A.ok.post(`/inventory/audits/${audit._id}/count/0`, { physicalQty: 58 });
    await A.ok.post(`/inventory/audits/${audit._id}/submit`);
    await B.ok.post(`/inventory/audits/${audit._id}/complete`, { remarks: 'reviewed' });
    const generated = await B.ok.post(`/inventory/audits/${audit._id}/generate-adjustments`);
    const adjustment = generated.adjustment;
    expect(adjustment.items[0]).toMatchObject({ systemQty: 100, adjustmentQty: -42, newQty: 58 });
    await B.ok.post(`/inventory/adjustments/${adjustment._id}/submit`);
    await B.ok.post(`/inventory/adjustments/${adjustment._id}/post`);
    expect((await rowOf('Gum', countBin._id, 'G1')).quantity).toBe(58);
    await expectConsistent('count posted');
  });
});

describe('quarantine and transfers', () => {
  test('rejected goods cannot be moved with a plain transfer; release and scrap are explicit and reversible', async () => {
    const po = await sentPo({ itemName: 'Varnish', quantity: 20, unit: 'Ltr', rate: 40 });
    const grn = await receive(po, { quantity: 20, batch: 'V1', qc: { acceptedQty: 12, rejectedQty: 8, rejectionReasonCode: 'poor_surface' } });
    const quarantine = await InventoryLocation.findOne({ locationType: 'quarantine' }).lean();
    const held = await rowOf('Varnish', quarantine._id);
    expect(held.quantity).toBe(8);
    const plain = await A.post('/inventory/stock-transfers', { purpose: 'transfer', fromLocation: String(quarantine._id), toLocation: String(bin._id), items: [{ inventoryStock: String(held._id), quantity: 8 }] });
    expect(plain.status).toBe(400);
    expect(plain.body.message).toMatch(/cannot be moved/);

    // The return is cancelled as kept (needs the resolve right), then the goods are released to the bin
    const pr = await openReturnOf(grn._id);
    expect(pr).toBeTruthy();
    await A.ok.post(`/inventory/purchase-return/${pr._id}/cancel`, { reason: 'press accepted the surface', disposition: 'kept' });
    expect((await rowOf('Varnish', bin._id, 'V1')).quantity).toBe(20);
    expect((await rowOf('Varnish', quarantine._id)).quantity).toBe(0);
    expect((await A.ok.get(`/inventory/purchase-order/${po._id}`)).items[0].receivedQty).toBe(20);
    await expectConsistent('kept');

    // Scrap 2 litres: a transfer with no destination; cancelling it brings them back
    const row = await rowOf('Varnish', bin._id, 'V1');
    const scrap = await A.ok.post('/inventory/stock-transfers', { purpose: 'scrap', fromLocation: String(bin._id), reason: 'dried out', items: [{ inventoryStock: String(row._id), quantity: 2 }] });
    await A.ok.post(`/inventory/stock-transfers/${scrap._id}/submit`);
    expect((await rowOf('Varnish', bin._id, 'V1')).quantity).toBe(18);
    await A.ok.post(`/inventory/stock-transfers/${scrap._id}/cancel`, { reason: 'scrapped the wrong tin' });
    expect((await rowOf('Varnish', bin._id, 'V1')).quantity).toBe(20);
    await expectConsistent('scrap cancelled');
  });
});

describe('scrap, then the GRN itself is cancelled', () => {
  test('the short close the scrap put on the PO line is given back when the receipt is cancelled', async () => {
    const po = await sentPo({ itemName: 'Foil', quantity: 100, unit: 'Pcs', rate: 2 });
    const grn = await receive(po, { quantity: 60, batch: 'FL1', qc: { acceptedQty: 50, rejectedQty: 10, rejectionReasonCode: 'other', rejectionReason: 'creased' } });
    const pr = await openReturnOf(grn._id);
    await A.ok.post(`/inventory/purchase-return/${pr._id}/cancel`, { reason: 'creased beyond use, thrown away', disposition: 'scrapped' });
    expect((await A.ok.get(`/inventory/purchase-order/${po._id}`)).items[0]).toMatchObject({ receivedQty: 50, shortClosedQty: 10, pendingQty: 40 });
    await A.ok.post(`/inventory/grn/${grn._id}/cancel`, { reason: 'wrong consignment booked' });
    const line = (await A.ok.get(`/inventory/purchase-order/${po._id}`)).items[0];
    expect(line).toMatchObject({ receivedQty: 0, shortClosedQty: 0, pendingQty: 100 });
    expect((await A.ok.get(`/inventory/purchase-order/${po._id}`)).poStatus).toBe('sent_to_vendor');
    expect((await rowOf('Foil', bin._id, 'FL1'))?.quantity || 0).toBe(0);
    await expectConsistent('GRN cancelled after scrap');
  });
});

describe('approval rules for the pages', () => {
  test('pages read the user\'s own rights (by role); the Super Admin requester approves his own MR', async () => {
    const all = { mr: true, quotationReview: true, qc: true, adjustment: true };
    const none = { mr: false, quotationReview: false, qc: false, adjustment: false };
    const rules = await A.ok.get('/inventory/settings/approval-rules');
    expect(rules.ownRights).toEqual(all);
    expect(rules.ownRightLabels).toEqual({ mr: 'Approve own MR', quotationReview: 'Review own quotation', qc: 'QC own receipt', adjustment: 'Approve own adjustment' });
    expect(rules.selfApproval).toEqual({ po: false });
    // The old settings change nothing any more
    await fx.setting('mr_allow_self_approval', true, 'approval');
    const mr = await A.ok.post('/inventory/material-requisition', { origin: 'advance_purchase', purpose: { category: 'safety_stock', text: 'one-user test' }, requestingDepartment: 'production', requiredDate: day(10), items: [{ itemType: 'other', itemName: 'Self probe', quantity: 1, unit: 'Pcs' }] });
    await A.ok.post(`/inventory/material-requisition/${mr._id}/submit`);
    await A.ok.post(`/inventory/material-requisition/${mr._id}/approve`, { comment: 'approved by the requester' });
    await A.post(`/inventory/material-requisition/${mr._id}/send-for-rfq`); // approved lines are bought once sent for RFQ
    expect((await A.ok.get(`/inventory/material-requisition/${mr._id}`)).mrStatus).toBe('approved');
    await fx.setting('mr_allow_self_approval', false, 'approval');
    // any signed-in user may read the rules: a plain user holds no own right, a role with two holds those two
    const plain = api(await makeUser({ name: 'Plain', permissions: [] }));
    const plainRules = await plain.get('/inventory/settings/approval-rules');
    expect(plainRules.status).toBe(200);
    expect(plainRules.body.data.ownRights).toEqual(none);
    const two = api(await makeUser({ name: 'Two', permissions: ['grn_qcOwn', 'stockAdjustment_approveOwn'] }));
    expect((await two.ok.get('/inventory/settings/approval-rules')).ownRights).toEqual({ ...none, qc: true, adjustment: true });
  });
});

describe('list column filters', () => {
  test('a list\'s column filter (sent as {$and: [pre, {$and: [...]}]}) narrows the rows; a $where inside is ignored', async () => {
    const draft = await A.ok.post('/inventory/purchase-order', { supplier: String(supplier._id), expectedDeliveryDate: day(5), items: [{ itemType: 'other', itemName: 'Filter probe', quantity: 1, unit: 'Pcs', rate: 1 }] });
    // A draft has no number: submitted, it gets one
    expect(draft.poNumber).toBeUndefined();
    await A.ok.post(`/inventory/purchase-order/${draft._id}/submit`);
    const { poNumber } = await A.ok.get(`/inventory/purchase-order/${draft._id}`);
    expect(poNumber).toMatch(/^PO-\d{4}-\d{4}$/);
    const filter = JSON.stringify({ $and: [{}, { $and: [{ poNumber: { $regex: poNumber, $options: 'i' } }, { $where: 'sleep(100)' }] }] });
    const res = await A.ok.get('/inventory/purchase-order', { filter, limit: 50 });
    const rows = res.data || res;
    expect(rows.length).toBe(1);
    expect(rows[0].poNumber).toBe(poNumber);
  });
});

describe('PO form payloads', () => {
  test('"no signatory chosen" ("") saves as none, on create and on edit', async () => {
    const po = await A.ok.post('/inventory/purchase-order', { supplier: String(supplier._id), authorizedSignatory: '', expectedDeliveryDate: day(5), items: [{ itemType: 'other', itemName: 'Twine', quantity: 2, unit: 'Pcs', rate: 4 }] });
    expect(po.authorizedSignatory || null).toBeNull();
    const fresh = await A.ok.get(`/inventory/purchase-order/${po._id}`);
    const edited = await A.ok.put(`/inventory/purchase-order/${po._id}`, { authorizedSignatory: '', remarks: 'edited', __v: fresh.__v });
    expect(edited.authorizedSignatory || null).toBeNull();
  });
});

describe('supplier portal origin', () => {
  test('the portal page calls the API from the address suppliers use (PUBLIC_APP_URL): CORS lets it through', async () => {
    const po = await sentPo({ itemName: 'Labels', quantity: 10, unit: 'Pcs', rate: 3 });
    const link = await A.ok.get(`/inventory/purchase-order/${po._id}/supplier-link`);
    const token = String(link.url).split('/').pop();
    const request = require('supertest');
    const { server } = require('../helpers/http');
    const origin = (process.env.PUBLIC_APP_URL || `http://localhost:${process.env.PORT || 4004}`).replace(/\/+$/, '');
    const res = await request(server).get(`/vendor-po/api/${token}`).set('Origin', origin);
    expect(res.status).toBeLessThan(400);
    expect(res.headers['access-control-allow-origin']).toBe(origin);
    const stranger = await request(server).get(`/vendor-po/api/${token}`).set('Origin', 'http://evil.example');
    expect(stranger.status).toBeGreaterThanOrEqual(400);
  });
});

describe('permissions', () => {
  test('posting a GRN, confirming an issue and keeping rejected goods each need their own right', async () => {
    // (small team: the receiver may inspect his own goods only with the own right grn_qcOwn on his role)
    const clerk = await makeUser({ name: 'Clerk', permissions: ['grn_read', 'grn_create', 'grn_update', 'grn_qcOwn', 'purchaseOrder_read', 'materialIssue_read', 'materialIssue_create', 'materialIssue_update', 'purchaseReturn_read', 'purchaseReturn_update', 'inventoryStock_read'] });
    const C = api(clerk);
    const po = await sentPo({ itemName: 'Staples', quantity: 5, unit: 'Box', rate: 50 });
    const grn = await C.ok.post('/inventory/grn', { purchaseOrder: po._id, receiptDate: today, items: [{ poItemIndex: 0, receivedQty: 5, storageLocation: String(bin._id), batchNumber: 'S1' }] });
    await C.ok.post(`/inventory/grn/${grn._id}/submit-qc`);
    // QC by a clerk without the right to post: the result is saved, the GRN waits for someone who may post
    const qc = await C.ok.post(`/inventory/grn/${grn._id}/complete-qc`, { items: [{ itemIndex: 0, acceptedQty: 3, rejectedQty: 2, rejectionReasonCode: 'other', rejectionReason: 'bent' }] });
    expect(qc).toMatchObject({ posted: false, grnStatus: 'qc_passed' });
    expect(qc.postError).toMatch(/post to stock/);
    expect((await C.post(`/inventory/grn/${grn._id}/post`)).status).toBe(403);
    await A.ok.post(`/inventory/grn/${grn._id}/post`);
    const issue = await C.ok.post('/inventory/material-issue', { issueDate: today, issuedTo: buyer.id, items: [{ itemType: 'other', itemName: 'Staples', issuedQty: 1, unit: 'Box' }] });
    expect((await C.post(`/inventory/material-issue/${issue._id}/issue`)).status).toBe(403);
    const pr = await openReturnOf(grn._id);
    expect((await C.post(`/inventory/purchase-return/${pr._id}/cancel`, { reason: 'we keep them anyway', disposition: 'kept' })).status).toBe(403);
    const scrapped = await C.post(`/inventory/purchase-return/${pr._id}/cancel`, { reason: 'thrown away, bent', disposition: 'scrapped' });
    expect(scrapped.status).toBeLessThan(400);
    expect((await A.ok.get(`/inventory/purchase-order/${po._id}`)).items[0]).toMatchObject({ receivedQty: 3, shortClosedQty: 2 });
    await expectConsistent('permissions scenario');
    expect(mongoose.connection.readyState).toBe(1);
  });
});
