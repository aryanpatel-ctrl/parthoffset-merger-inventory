/**
 * Until 2026-10-28 a supplier confirmed or declined a PO on its link (or the buyer recorded it). That is gone: we do
 * not take the supplier's approval of a PO. POs answered before still exist, so their pages and rules must keep
 * working: these set a PO exactly as the old link did (the same fields), for the tests about such older POs.
 */
const mongoose = require('mongoose');

const PurchaseOrder = () => mongoose.model('PurchaseOrder');
const dayOf = (v) => new Date(`${String(v).slice(0, 10)}T00:00:00.000Z`);

/** Confirmed on the link: a sent PO becomes acknowledged (a partly received one keeps its status) */
const legacyConfirm = async (poId, { deliveryDate, byName = 'Supplier desk', referenceNo } = {}) => {
  const po = await PurchaseOrder().findById(poId).lean();
  const at = new Date();
  await PurchaseOrder().collection.updateOne({ _id: po._id }, {
    $set: {
      ...(po.poStatus === 'sent_to_vendor' ? { poStatus: 'acknowledged' } : {}),
      vendorAcknowledgedAt: at,
      confirmedDeliveryDate: deliveryDate ? dayOf(deliveryDate) : po.expectedDeliveryDate,
      'supplierResponse.status': 'confirmed',
      'supplierResponse.at': at,
      'supplierResponse.byName': byName,
      'supplierResponse.via': 'supplier_link',
      ...(referenceNo ? { vendorReferenceNo: referenceNo } : {}),
    },
    $unset: { 'supplierResponse.reason': '' },
  });
};

/** "Can't accept" on the link: a sent PO becomes supplier_rejected (a partly received one keeps its status) */
const legacyDecline = async (poId, { reason = 'cannot supply this', byName = 'Supplier desk' } = {}) => {
  const po = await PurchaseOrder().findById(poId).lean();
  await PurchaseOrder().collection.updateOne({ _id: po._id }, {
    $set: {
      ...(po.poStatus === 'sent_to_vendor' ? { poStatus: 'supplier_rejected' } : {}),
      'supplierResponse.status': 'declined',
      'supplierResponse.at': new Date(),
      'supplierResponse.byName': byName,
      'supplierResponse.reason': reason,
    },
  });
};

module.exports = { legacyConfirm, legacyDecline };
