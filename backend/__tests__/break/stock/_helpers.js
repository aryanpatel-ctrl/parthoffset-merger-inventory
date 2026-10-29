/**
 * Shared builders for the stock-side break tests (not a test file itself). In-memory DB only (helpers/db.js).
 * Every helper goes through the real HTTP API, except opening stock (straight through the ledger service, the way
 * the other stock suites do it) and a few direct service calls named in the tests.
 */
const mongoose = require('mongoose');
const db = require('../../helpers/db');
const fx = require('../../helpers/fixtures');
const { api, makeUser } = require('../../helpers/http');
const { expectConsistent } = require('../../helpers/invariants');
const Supplier = require('../../../modules/master/models/supplier.model');
const ledger = require('../../../modules/inventory/services/stockLedger.service');
const withTransaction = require('../../../core/utils/withTransaction');

const { InventoryStock, InventoryLocation, InventoryTransaction } = fx.models;

/** India calendar day n days from today, YYYY-MM-DD */
const day = (n) => new Date(Date.now() + n * 864e5).toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' });
const r2 = (v) => Math.round((Number(v) || 0) * 100) / 100;
const r6 = (v) => Math.round((Number(v) || 0) * 1e6) / 1e6;
const idOf = (v) => String(v?._id || v);
const listOf = (r) => (Array.isArray(r) ? r : r?.rows || r?.data || []);
const ok = (r) => r.status < 400 && r.body?.status !== false;

const ctx = { A: null, B: null, store: null, manager: null, supplier: null, bin: null, bin2: null };

const setup = () => {
  beforeAll(db.connect);
  afterAll(db.disconnect);
  beforeAll(async () => {
    ctx.store = await makeUser({ name: 'Store', superAdmin: true });
    ctx.manager = await makeUser({ name: 'Manager', superAdmin: true });
    ctx.A = api(ctx.store);
    ctx.B = api(ctx.manager);
    ctx.supplier = await Supplier.create({ supplierName: 'Break Stock Mills', gstRegistrationType: 'unregistered', state: 'Gujarat', status: 1 });
    ctx.bin = await fx.location({ fullName: 'Break Store - A' });
    ctx.bin2 = await fx.location({ fullName: 'Break Store - B' });
  });
  return ctx;
};

/** Opening stock through the ledger; date = YYYY-MM-DD (back-dated allowed) */
const opening = async ({ itemName, quantity, rate = 10, unit = 'Kg', batch, location = ctx.bin, itemType = 'other', item, itemModel, date, expiryDate }) => {
  const { stock } = await withTransaction((s) => ledger.postStockMovement({
    itemType, itemName, item, itemModel, itemCode: itemName.toUpperCase().replace(/\s+/g, '-'), location: location._id, locationName: location.fullName,
    batchNumber: batch, expiryDate, unit, qty: quantity, rate, transactionType: 'opening', referenceType: 'Opening', referenceNumber: 'OPENING',
    postingDate: date, allowBackdate: true,
    idempotencyKey: `opening:${itemName}:${batch}:${location._id}:${Math.random()}`, userId: ctx.store._id, remarks: 'opening stock for the break test',
  }, s));
  return stock;
};

const rowOf = (name, locationId, batch) => InventoryStock.findOne({ itemName: name, location: locationId, batchNumber: batch || null, status: 1 }).lean();
const qtyOf = async (stockId) => r6((await InventoryStock.findById(stockId).lean())?.quantity);
const totalOf = async (name) => r6((await InventoryStock.find({ itemName: name, status: 1 }).lean()).reduce((t, r) => t + (r.quantity || 0), 0));
const ledgerRows = (referenceId) => InventoryTransaction.find({ referenceId }).sort({ createdAt: 1, _id: 1 }).lean();
const quarantineBin = () => InventoryLocation.findOne({ locationType: 'quarantine' }).lean();

/** Every row of a lot in ledger order: balanceBefore = previous balanceAfter, after = before + qty, last = the row's quantity */
const chainOf = async (stockId) => {
  const rows = await InventoryTransaction.find({ inventoryStock: stockId }).sort(ledger.LEDGER_ORDER).lean();
  const problems = [];
  let running = 0;
  rows.forEach((r, i) => {
    if (Math.abs(r6(r.balanceBefore) - r6(running)) > 1e-6) problems.push({ i, txn: r.transactionId, field: 'balanceBefore', stored: r.balanceBefore, expected: r6(running) });
    running = r6(running + r.quantity);
    if (Math.abs(r6(r.balanceAfter) - running) > 1e-6) problems.push({ i, txn: r.transactionId, field: 'balanceAfter', stored: r.balanceAfter, expected: running });
    if (running < -1e-9) problems.push({ i, txn: r.transactionId, field: 'negative', running });
  });
  return { rows, problems, final: running, stored: await qtyOf(stockId) };
};

const issueDraft = (body, who = ctx.A) => who.ok.post('/inventory/material-issue', { issueDate: day(0), issuedTo: ctx.store.id, ...body });
const directIssue = async (itemName, qty, extra = {}, who = ctx.A) => {
  const d = await issueDraft({ items: [{ itemType: 'other', itemName, issuedQty: qty, unit: 'Kg', ...extra }] }, who);
  return { draft: d, res: await who.post(`/inventory/material-issue/${d._id}/issue`) };
};

const jcMr = async (itemName, quantity, line = {}) => {
  const { JobCardGenerate } = require('../../../modules/process_approval/models');
  const jc = await JobCardGenerate.create({ status: 1, jobCardStatus: 'pending' });
  const mr = await ctx.A.ok.post('/inventory/material-requisition', {
    requestingDepartment: 'production', requiredDate: day(10), origin: 'job_card', jobCard: String(jc._id),
    items: [{ itemType: 'other', itemName, quantity, unit: 'Kg', ...line }],
  });
  await ctx.A.ok.post(`/inventory/material-requisition/${mr._id}/submit`);
  await ctx.B.ok.post(`/inventory/material-requisition/${mr._id}/approve`, { comment: 'approved in the break test' });
  await ctx.B.post(`/inventory/material-requisition/${mr._id}/send-for-rfq`);
  return ctx.A.ok.get(`/inventory/material-requisition/${mr._id}`);
};
const issueFor = (mr, itemName, qty) => issueDraft({ materialRequisition: mr._id, items: [{ itemType: 'other', itemName, issuedQty: qty, unit: 'Kg', mrItemIndex: 0 }] });

const transferDraft = (body, who = ctx.A) => who.post('/inventory/stock-transfers', { purpose: 'transfer', ...body });
const transfer = async (body, who = ctx.A) => {
  const t = await who.ok.post('/inventory/stock-transfers', { purpose: 'transfer', ...body });
  return { draft: t, res: await who.post(`/inventory/stock-transfers/${t._id}/submit`) };
};

const adjustment = async (body, who = ctx.A, approver = ctx.B) => {
  const adj = await who.ok.post('/inventory/adjustments', { adjustmentType: 'correction', reasonCode: 'damaged', reasonDescription: 'break test', ...body });
  const s = await who.ok.post(`/inventory/adjustments/${adj._id}/submit`);
  if (s.adjustmentStatus === 'pending_approval') await approver.ok.post(`/inventory/adjustments/${adj._id}/approve`);
  return adj;
};
const postAdjustment = async (body, who = ctx.A) => {
  const adj = await adjustment(body, who);
  return { adj, res: await who.post(`/inventory/adjustments/${adj._id}/post`) };
};

const sentPo = async ({ mr, itemName, quantity, rate = 10, unit = 'Kg' }) => {
  const { A, B, supplier } = ctx;
  const po = await A.ok.post('/inventory/purchase-order', { supplier: String(supplier._id), ...(mr ? { materialRequisition: mr._id } : {}), expectedDeliveryDate: day(5), items: [{ itemType: 'other', itemName, quantity, unit, rate, ...(mr ? { mrItemIndex: 0 } : {}) }] });
  await A.ok.post(`/inventory/purchase-order/${po._id}/submit`);
  if ((await A.ok.get(`/inventory/purchase-order/${po._id}`)).poStatus === 'pending_approval') await B.ok.post(`/inventory/purchase-order/${po._id}/approve`, { comment: 'ok' });
  await A.ok.post(`/inventory/purchase-order/${po._id}/send-to-vendor`, { sendVia: 'manual' });
  return A.ok.get(`/inventory/purchase-order/${po._id}`);
};
const receive = async (po, { quantity, rejected = 0, batch, location = ctx.bin, receiptDate = day(0) }) => {
  const { A } = ctx;
  const grn = await A.ok.post('/inventory/grn', { purchaseOrder: po._id, receiptDate, items: [{ poItemIndex: 0, receivedQty: quantity, storageLocation: String(location._id), batchNumber: batch }] });
  await A.ok.post(`/inventory/grn/${grn._id}/submit-qc`);
  await A.ok.post(`/inventory/grn/${grn._id}/complete-qc`, { items: [{ itemIndex: 0, acceptedQty: quantity - rejected, rejectedQty: rejected, ...(rejected ? { rejectionReasonCode: 'physical_damage' } : {}) }] });
  const posted = await A.ok.get(`/inventory/grn/${grn._id}`);
  expect(posted.grnStatus).toBe('posted');
  return posted;
};

/** An advance-purchase delivery with `rejected` sent to quarantine and held by an open purchase return */
let advSeq = 0;
const rejectedDelivery = async ({ itemName, quantity = 20, rejected = 8, rate = 10, batch }) => {
  const { A, B } = ctx;
  advSeq += 1;
  const mr = await A.ok.post('/inventory/material-requisition', {
    origin: 'advance_purchase', purpose: { category: 'safety_stock', text: 'buffer' }, requestingDepartment: 'production',
    requiredDate: day(10), items: [{ itemType: 'other', itemName, quantity, unit: 'Kg' }],
  });
  await A.ok.post(`/inventory/material-requisition/${mr._id}/submit`);
  await B.ok.post(`/inventory/material-requisition/${mr._id}/approve`, { comment: 'approved for the test' });
  await B.post(`/inventory/material-requisition/${mr._id}/send-for-rfq`);
  const po = await sentPo({ mr, itemName, quantity, rate });
  const grn = await receive(po, { quantity, rejected, batch: batch || `RJ${advSeq}` });
  return { mr, po, grn };
};

const lock = (value) => ctx.A.ok.put('/inventory/settings/stock_posting_locked_before', { value });

module.exports = {
  ctx, setup, day, r2, r6, idOf, listOf, ok, opening, rowOf, qtyOf, totalOf, ledgerRows, quarantineBin, chainOf,
  issueDraft, directIssue, jcMr, issueFor, transferDraft, transfer, adjustment, postAdjustment, sentPo, receive, rejectedDelivery, lock,
  expectConsistent, fx, ledger, withTransaction, mongoose, api, makeUser,
};
