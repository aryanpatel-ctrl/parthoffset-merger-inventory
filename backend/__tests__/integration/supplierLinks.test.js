/**
 * Supplier links (vendorLink / poLink / returnLink): hashed tokens, one active link per entry, expiry (P-12) and
 * revocation when the RFQ is cancelled or the PO is made / complete.
 */
const mongoose = require('mongoose');
const db = require('../helpers/db');
const fx = require('../helpers/fixtures');
const vendorLinks = require('../../modules/inventory/services/vendorLink.service');
const poLinks = require('../../modules/inventory/services/poLink.service');
const rfqService = require('../../modules/inventory/services/vendorRFQ.service');
const RfqVendorLink = require('../../modules/inventory/models/rfqVendorLink.model');
const PoSupplierLink = require('../../modules/inventory/models/poSupplierLink.model');
const Supplier = require('../../modules/master/models/supplier.model');

const { MaterialRequisition } = fx.models;

beforeAll(db.connect);
afterEach(db.clear);
afterAll(db.disconnect);

const user = fx.userId();
const plus = (d) => new Date(Date.now() + d * 864e5);

const draftRfq = async () => {
  const supplier = await Supplier.create({ supplierName: 'A', gstRegistrationType: 'unregistered', state: 'Gujarat', status: 1 });
  const mr = await MaterialRequisition.create({
    requisitionNo: await MaterialRequisition.generateRequisitionNo(), requestedBy: user, requiredDate: plus(10), origin: 'job_card',
    jobCard: new mongoose.Types.ObjectId(), mrStatus: 'approved', docstatus: 1, approvedAt: new Date(), approvedBy: user,
    items: [{ itemType: 'other', itemName: 'Kraft paper', itemCode: 'KP', quantity: 10, unit: 'Kg' }], status: 1, createdBy: user,
  });
  const rfq = await rfqService.create({ materialRequisition: mr._id, rfqDate: new Date(), validUntil: plus(5), suppliers: [{ supplier: supplier._id }], items: [{ itemType: 'other', itemName: 'Kraft paper', itemCode: 'KP', quantity: 10, unit: 'Kg', mrItemIndex: 0 }] }, user);
  return { rfq, supplier, entry: rfq.suppliers[0] };
};

test('a link is found by its token until it expires or is revoked; the same entry keeps one link', async () => {
  const { rfq, supplier, entry } = await draftRfq();
  const first = await vendorLinks.getOrCreateLink({ rfqId: rfq._id, supplierEntryId: entry._id, supplierId: supplier._id, userId: user });
  const again = await vendorLinks.getOrCreateLink({ rfqId: rfq._id, supplierEntryId: entry._id, supplierId: supplier._id, userId: user });
  expect(again.token).toBe(first.token);
  expect(again.created).toBe(false);
  expect(await RfqVendorLink.countDocuments({ vendorRFQ: rfq._id })).toBe(1);
  const stored = await RfqVendorLink.findOne({ vendorRFQ: rfq._id }).lean();
  expect(stored.tokenHash).not.toBe(first.token);
  expect(stored.expiresAt.getTime()).toBeGreaterThan(Date.now() + 170 * 864e5);

  expect(await vendorLinks.findActiveByToken(first.token)).not.toBeNull();
  expect(await vendorLinks.findActiveByToken('not-a-token')).toBeNull();
  await RfqVendorLink.updateOne({ _id: stored._id }, { $set: { expiresAt: plus(-1) } });
  expect(await vendorLinks.findActiveByToken(first.token)).toBeNull();
});

test('cancelling the RFQ revokes its links', async () => {
  const { rfq, supplier, entry } = await draftRfq();
  const { token } = await vendorLinks.getOrCreateLink({ rfqId: rfq._id, supplierEntryId: entry._id, supplierId: supplier._id, userId: user });
  await rfqService.cancel(rfq._id, user, 'raised by mistake');
  expect(await vendorLinks.findActiveByToken(token)).toBeNull();
  expect((await RfqVendorLink.findOne({ vendorRFQ: rfq._id }).lean())).toMatchObject({ active: false, revokedReason: 'RFQ cancelled' });
});

test('a PO link stops working when the PO is cancelled', async () => {
  const supplier = await Supplier.create({ supplierName: 'B', gstRegistrationType: 'unregistered', state: 'Gujarat', status: 1 });
  const poService = require('../../modules/inventory/services/purchaseOrder.service');
  const po = await poService.create({ supplier: supplier._id, expectedDeliveryDate: plus(7), items: [{ itemType: 'other', itemName: 'Kraft paper', quantity: 5, unit: 'Kg', rate: 10 }] }, user);
  const { token } = await poLinks.getOrCreateLink({ poId: po._id, supplierId: supplier._id, userId: user });
  expect(await poLinks.findActiveByToken(token)).not.toBeNull();
  await poService.cancel(po._id, user, 'not needed any more');
  expect(await poLinks.findActiveByToken(token)).toBeNull();
  expect((await PoSupplierLink.findOne({ purchaseOrder: po._id }).lean()).active).toBe(false);
});
