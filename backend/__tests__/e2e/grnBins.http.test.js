/**
 * Received goods always go into a bin (found in the live test: a GRN posted without one made a stock row with no
 * location). A line without a bin takes the GRN's receiving warehouse; still none is refused before QC / when
 * QC is skipped and at posting; the stock ledger itself refuses a movement without a location.
 */
const mongoose = require('mongoose');
const db = require('../helpers/db');
const fx = require('../helpers/fixtures');
const { api, makeUser } = require('../helpers/http');
const { expectConsistent } = require('../helpers/invariants');
const Supplier = require('../../modules/master/models/supplier.model');
const { postStockMovement } = require('../../modules/inventory/services/stockLedger.service');

beforeAll(db.connect);
afterAll(db.disconnect);

const day = (n) => new Date(Date.now() + n * 864e5).toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' });
const idOf = (v) => String(v?._id || v);
let A; let bin; let supplier; let user;

beforeAll(async () => {
  user = await makeUser({ name: 'Store', superAdmin: true });
  A = api(user);
  bin = await fx.location();
  supplier = await Supplier.create({ supplierName: 'Bin test supplier', gstRegistrationType: 'unregistered', state: 'Gujarat', status: 1 });
});

const sentPo = async (itemName, quantity) => {
  const po = await A.ok.post('/inventory/purchase-order', { supplier: idOf(supplier), expectedDeliveryDate: day(5), items: [{ itemType: 'other', itemName, quantity, unit: 'Kg', rate: 10 }] });
  await A.ok.post(`/inventory/purchase-order/${po._id}/submit`);
  await A.ok.post(`/inventory/purchase-order/${po._id}/send-to-vendor`, { sendVia: 'manual' });
  return po;
};

test('a GRN line without a bin is refused before QC; the receiving warehouse fills it in', async () => {
  const po = await sentPo('Bin board', 20);
  // No bin on the line, no warehouse: refused when it goes to QC (the GRN can still be edited then)
  const bare = await A.ok.post('/inventory/grn', { purchaseOrder: po._id, receiptDate: day(0), items: [{ poItemIndex: 0, receivedQty: 8 }] });
  const refused = await A.post(`/inventory/grn/${bare._id}/submit-qc`);
  expect(refused.status).toBe(400);
  expect(refused.body.message).toMatch(/Choose the bin \(Location\) for "Bin board" before sending it to QC/);
  // The bin added on the draft: goes through
  await A.ok.put(`/inventory/grn/${bare._id}`, { items: [{ _id: bare.items[0]._id, poItemIndex: 0, receivedQty: 8, storageLocation: idOf(bin) }] });
  await A.ok.post(`/inventory/grn/${bare._id}/submit-qc`);
  await A.ok.post(`/inventory/grn/${bare._id}/complete-qc`, { items: [{ itemIndex: 0, acceptedQty: 8, rejectedQty: 0 }] });  // QC posts to stock in the same action
  // A receiving warehouse on the GRN gives its lines their bin
  const viaWarehouse = await A.ok.post('/inventory/grn', { purchaseOrder: po._id, receiptDate: day(0), receivingWarehouse: idOf(bin), items: [{ poItemIndex: 0, receivedQty: 12 }] });
  await A.ok.post(`/inventory/grn/${viaWarehouse._id}/submit-qc`);
  const grn = await A.ok.get(`/inventory/grn/${viaWarehouse._id}`);
  expect(idOf(grn.items[0].storageLocation)).toBe(idOf(bin));
  await A.ok.post(`/inventory/grn/${viaWarehouse._id}/complete-qc`, { items: [{ itemIndex: 0, acceptedQty: 12, rejectedQty: 0 }] });  // QC posts to stock in the same action
  const rows = await mongoose.model('InventoryStock').find({ itemName: 'Bin board' }).lean();
  expect(rows.every((r) => r.location)).toBe(true);
  expect(rows.reduce((t, r) => t + r.quantity, 0)).toBe(20);
  await expectConsistent('GRNs with bins');
});

test('the stock ledger refuses a movement without a location', async () => {
  await expect(postStockMovement({ itemType: 'other', itemName: 'Nowhere board', unit: 'Kg', qty: 5, rate: 10, transactionType: 'opening', userId: user._id })).rejects.toThrow(/Choose the bin \(location\)/);
  expect(await mongoose.model('InventoryStock').countDocuments({ itemName: 'Nowhere board' })).toBe(0);
});
