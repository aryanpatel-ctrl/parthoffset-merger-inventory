const mongoose = require('mongoose');
const { txSession } = require('../../../core/utils/txContext');
const Counter = require('../../../core/models').Counter;
const { supplierSnapshotDef } = require('../services/partySnapshot');
const { QUOTATION_REVIEW_STATUS } = require('../../../core/config/constants');

/**
 * Quotation Review (comparative statement, CS-YYYY-NNNN; user decision 2026-10-25). The buyer sends an RFQ's
 * quotations for review; the reviewer selects the supplier(s) on it (single / split award, the RFQ's own selection)
 * and sends the award for PO. The comparison the reviewer decided on is frozen here at send-for-review (point-in-time
 * rule): rates, quantities, GST, charges, totals, delivery, validity, the lowest flags and the suppliers as they were.
 * One CS per RFQ: a CS sent back to the buyer is sent again as a new version of the same CS (the earlier snapshot is
 * kept in previousSnapshots); a cancelled CS is history and a new one can be made. Business logic:
 * services/quotationReview.service.js.
 */
const { ObjectId, Mixed } = mongoose.Schema.Types;

// One quotation on one RFQ line, as compared
const quoteCellSchema = new mongoose.Schema({
  quoteId: { type: ObjectId, ref: 'VendorQuote' },
  quoteNumber: { type: String },
  supplier: { type: ObjectId, ref: 'Supplier' },
  supplierName: { type: String },
  quotedQty: { type: Number },
  rate: { type: Number },
  gstPercent: { type: Number },
  amount: { type: Number },
  deliveryDays: { type: Number },
  validUntil: { type: Date },
  expired: { type: Boolean },
  lowest: { type: Boolean },
  available: { type: Boolean },
  // A different GSM / size / make offered (shown as "Alt" on the comparison)
  alternate: { type: String },
}, { _id: false });

const snapshotSchema = new mongoose.Schema({
  at: { type: Date },
  version: { type: Number },
  lines: [{
    _id: false,
    rfqItemIndex: { type: Number },
    rfqItemId: { type: ObjectId },
    itemName: { type: String },
    itemType: { type: String },
    unit: { type: String },
    quantity: { type: Number },
    quotes: [quoteCellSchema],
  }],
  suppliers: [{
    _id: false,
    supplier: { type: ObjectId, ref: 'Supplier' },
    supplierName: { type: String },
    // The supplier as it was at send-for-review (partySnapshot)
    supplierSnapshot: supplierSnapshotDef,
    quoteId: { type: ObjectId, ref: 'VendorQuote' },
    quoteNumber: { type: String },
    subtotal: { type: Number },
    gstAmount: { type: Number },
    charges: { type: Number },
    grandTotal: { type: Number },
    landedTotal: { type: Number },
    // Prices every RFQ line (only a complete quotation can be "lowest")
    complete: { type: Boolean },
    lowest: { type: Boolean },
    deliveryDays: { type: Number },
    validUntil: { type: Date },
    expired: { type: Boolean },
    paymentTerms: { type: String },
  }],
}, { _id: false });

const quotationReviewSchema = new mongoose.Schema(
  {
    csNumber: { type: String, required: true, unique: true, trim: true },
    vendorRFQ: { type: ObjectId, ref: 'VendorRFQ', required: true },
    // Copies for the list and its search (an RFQ number never changes)
    rfqNumber: { type: String, trim: true },
    materialRequisitions: [{ type: ObjectId, ref: 'MaterialRequisition' }],
    requisitionNos: [{ type: String }],

    status: { type: String, enum: Object.values(QUOTATION_REVIEW_STATUS), default: QUOTATION_REVIEW_STATUS.PENDING_REVIEW },
    // The RFQ while the CS is not cancelled (unique): one live CS per RFQ, even when two buyers send at once
    openFor: { type: ObjectId, ref: 'VendorRFQ' },
    // Snapshot version: 1 at the first send, +1 each time it is sent again after a send-back
    version: { type: Number, default: 1 },

    sentBy: { type: ObjectId, ref: 'User' },
    sentAt: { type: Date },
    remarks: { type: String, trim: true },

    // The comparison the reviewer decides on (frozen at send-for-review), and the ones of earlier versions
    snapshot: snapshotSchema,
    previousSnapshots: [snapshotSchema],

    // The reviewer's decision (names as at the award: the RFQ award's supplier copies)
    selectedSuppliers: [{ type: String }],
    selectedBy: { type: ObjectId, ref: 'User' },
    selectedAt: { type: Date },
    selectionReason: { type: String, trim: true },
    split: { type: Boolean, default: false },

    purchaseOrders: [{ type: ObjectId, ref: 'PurchaseOrder' }],
    sentForPoBy: { type: ObjectId, ref: 'User' },
    sentForPoAt: { type: Date },

    returnRemark: { type: String, trim: true },
    returnedBy: { type: ObjectId, ref: 'User' },
    returnedAt: { type: Date },

    cancelReason: { type: String, trim: true },
    cancelledBy: { type: ObjectId, ref: 'User' },
    cancelledAt: { type: Date },

    // Every action: who, when, why (sent_for_review, selected, selection_undone, sent_back, sent_for_po, cancelled,
    // award_dropped, reawarded, reopened_for_po)
    history: [{
      _id: false,
      type: { type: String, required: true },
      by: { type: ObjectId, ref: 'User' },
      at: { type: Date, default: Date.now },
      comment: { type: String, trim: true },
      version: { type: Number },
      detail: { type: Mixed },
    }],

    createdBy: { type: ObjectId, ref: 'User' },
    updatedBy: { type: ObjectId, ref: 'User' },
  },
  { timestamps: true }
);

quotationReviewSchema.index({ openFor: 1 }, { unique: true, sparse: true });
quotationReviewSchema.index({ vendorRFQ: 1, createdAt: -1 });
quotationReviewSchema.index({ status: 1, updatedAt: -1 });

// CS-2026-0001 (drawn inside the caller's transaction: a refused send uses no number)
quotationReviewSchema.statics.generateCsNumber = async function (session) {
  const year = new Date().getFullYear();
  const counter = await Counter.findOneAndUpdate(
    { name: `quotationReview_${year}` },
    { $inc: { seq: 1 } },
    { new: true, upsert: true, session: txSession(session) }
  );
  return `CS-${year}-${String(counter.seq).padStart(4, '0')}`;
};

module.exports = mongoose.model('QuotationReview', quotationReviewSchema);
