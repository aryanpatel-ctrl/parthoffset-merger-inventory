/**
 * Shared builders for the inbound robustness tests (not a test file itself). Mirrors e2e/rejectedReview.http.test.js:
 * approved advance MR -> PO sent -> GRN with `rejected` rejected at QC (posted in the same action).
 */
const db = require('./db');
const fx = require('./fixtures');
const { api, makeUser } = require('./http');
const Supplier = require('../../modules/master/models/supplier.model');

const { InventoryStock, InventoryLocation } = fx.models;
const day = (n) => new Date(Date.now() + n * 864e5).toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' });
const idOf = (v) => String(v?._id || v);
const r2 = (v) => Math.round((Number(v) || 0) * 100) / 100;

const ctx = { A: null, B: null, supplier: null, bin: null, seq: 0 };

const setup = () => {
  beforeAll(db.connect);
  afterAll(db.disconnect);
  beforeAll(async () => {
    ctx.A = api(await makeUser({ name: 'Store', superAdmin: true }));
    ctx.B = api(await makeUser({ name: 'Manager', superAdmin: true }));
    ctx.supplier = await Supplier.create({ supplierName: 'Audit Mill', gstRegistrationType: 'unregistered', state: 'Gujarat', status: 1 });
    ctx.bin = await fx.location();
  });
  return ctx;
};

const rejectedDelivery = async ({ quantity = 100, rejected = 30, rate = 10, freight = 0, batch } = {}) => {
  const { A, B, supplier, bin } = ctx;
  ctx.seq += 1;
  const itemName = `Audit board ${ctx.seq}`;
  const mr = await A.ok.post('/inventory/material-requisition', {
    origin: 'advance_purchase', purpose: { category: 'safety_stock', text: 'buffer' }, requestingDepartment: 'production',
    requiredDate: day(10), items: [{ itemType: 'other', itemName, quantity, unit: 'Kg' }],
  });
  await A.ok.post(`/inventory/material-requisition/${mr._id}/submit`);
  await B.ok.post(`/inventory/material-requisition/${mr._id}/approve`, { comment: 'approved for the test' });
  await B.post(`/inventory/material-requisition/${mr._id}/send-for-rfq`); // approved lines are bought once sent for RFQ
  const po = await A.ok.post('/inventory/purchase-order', {
    supplier: idOf(supplier), materialRequisition: mr._id, expectedDeliveryDate: day(5), freightCharges: freight,
    items: [{ itemType: 'other', itemName, quantity, unit: 'Kg', rate, mrItemIndex: 0 }],
  });
  await A.ok.post(`/inventory/purchase-order/${po._id}/submit`);
  const p = await A.ok.get(`/inventory/purchase-order/${po._id}`);
  if (p.poStatus === 'pending_approval') await B.ok.post(`/inventory/purchase-order/${po._id}/approve`);
  await A.ok.post(`/inventory/purchase-order/${po._id}/send-to-vendor`, { sendVia: 'manual' });
  const b = batch === undefined ? `AB${ctx.seq}` : batch;
  const grn = await receive(po, quantity, rejected, b);
  const pr = grn.purchaseReturn ? await A.ok.get(`/inventory/purchase-return/${idOf(grn.purchaseReturn)}`) : null;
  // batch: the supplier lot (usable stock); qBatch: the quarantine row of this receipt's rejected goods
  return { itemName, mr, po, grn, pr, batch: b, qBatch: qcBatch(grn) };
};

/** One more GRN on the PO: `qty` received, `rejected` of it rejected at QC; posted in the same action */
const receive = async (po, qty, rejected = 0, batch) => {
  const { A, bin } = ctx;
  const grn = await A.ok.post('/inventory/grn', { purchaseOrder: po._id, receiptDate: day(0), items: [{ poItemIndex: 0, receivedQty: qty, storageLocation: idOf(bin), ...(batch ? { batchNumber: batch } : {}) }] });
  await A.ok.post(`/inventory/grn/${grn._id}/submit-qc`);
  await A.ok.post(`/inventory/grn/${grn._id}/complete-qc`, { items: [{ itemIndex: 0, acceptedQty: qty - rejected, rejectedQty: rejected, ...(rejected ? { rejectionReasonCode: 'physical_damage' } : {}) }] });
  const posted = await A.ok.get(`/inventory/grn/${grn._id}`);
  expect(posted.grnStatus).toBe('posted');
  return posted;
};

const quarantine = () => InventoryLocation.findOne({ locationType: 'quarantine' }).lean();
/** The quarantine batch of a GRN's rejected goods: always "QC-<GRN no>" (one row per receipt, agreed 2026-10-26) */
const qcBatch = (grn) => `QC-${grn.grnNumber}`;
const rowAt = async (itemName, location, batch) => InventoryStock.findOne({ itemName, location, ...(batch ? { batchNumber: batch } : {}) }).lean();
const usable = async (itemName, batch) => r2((await rowAt(itemName, ctx.bin._id, batch))?.quantity);
/** In quarantine under `batch`: pass the receipt's quarantine batch (qcBatch(grn)), never the supplier lot */
const inQuarantine = async (itemName, batch) => r2((await rowAt(itemName, (await quarantine())._id, batch))?.quantity);
const poLine = async (po) => (await ctx.A.ok.get(`/inventory/purchase-order/${po._id}`)).items[0];
const prOf = (pr) => ctx.A.ok.get(`/inventory/purchase-return/${idOf(pr)}`);
const line = (pr, part) => [{ lineId: idOf(pr.items[0]._id), ...part }];

module.exports = { setup, ctx, rejectedDelivery, receive, quarantine, qcBatch, rowAt, usable, inQuarantine, poLine, prOf, line, day, idOf, r2, fx };
