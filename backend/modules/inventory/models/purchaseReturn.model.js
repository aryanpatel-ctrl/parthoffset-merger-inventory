const mongoose = require('mongoose');
const { txSession } = require('../../../core/utils/txContext');
const auditPlugin = require('../../../utils/auditPlugin');
const { lifecycleFields } = require('../../../core/utils/docLifecycle');
const { supplierSnapshotDef, companySnapshotDef } = require('../services/partySnapshot');

/**
 * Purchase Return Schema
 * Document to track rejected items returned to vendor after GRN QC
 * Workflow: Draft → Submitted → Sent to Vendor → Acknowledged → Resolved → Closed
 */
const purchaseReturnSchema = new mongoose.Schema(
  {
    // Auto-generated: PR-2024-0001
    returnNumber: {
      type: String,
      required: true,
      unique: true,
      trim: true,
    },

    // Reference to GRN with rejections
    grn: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'GRN',
      required: true,
    },

    // Reference to Purchase Order (from GRN)
    purchaseOrder: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'PurchaseOrder',
      required: true,
    },

    // Supplier (from GRN)
    supplier: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'Supplier',
      required: true,
    },
    // The supplier and our company as when the return was made: the return page, its emails and the supplier's
    // return page show these, not the masters as they are now
    supplierSnapshot: supplierSnapshotDef,
    companySnapshot: companySnapshotDef,

    // Return Details
    returnDate: {
      type: Date,
      required: true,
    },
    returnType: {
      type: String,
      enum: ['rejection', 'excess', 'damaged_in_transit', 'wrong_item'],
      default: 'rejection',
    },

    // Items being returned (from GRN rejected items)
    items: [
      {
        // Reference to GRN item
        grnItemIndex: {
          type: Number,
          required: true,
        },
        // PO line the goods were ordered on (replacement and short-close work on it)
        poItemIndex: { type: Number },
        // Line ids of the GRN line rejected and of its PO line (set on returns created from a GRN)
        grnItemId: { type: mongoose.Schema.Types.ObjectId },
        poItemId: { type: mongoose.Schema.Types.ObjectId },
        itemType: {
          type: String,
          enum: ['paper', 'ink', 'films', 'packing', 'other'],
          required: true,
        },
        item: {
          type: mongoose.Schema.Types.ObjectId,
          refPath: 'items.itemModel',
        },
        itemModel: {
          type: String,
          enum: ['Paper', 'InkAndChemical'],
        },
        itemCode: {
          type: String,
          trim: true,
        },
        itemName: {
          type: String,
          required: true,
          trim: true,
        },
        specification: {
          type: String,
          trim: true,
        },
        unit: {
          type: String,
          required: true,
          trim: true,
        },

        // Quantities
        rejectedQty: {
          type: Number,
          required: true,
          min: 0,
        },
        returnQty: {
          type: Number,
          required: true,
          min: 0,
        },
        // Replacement goods received for this line so far (accepted at QC)
        replacedQty: { type: Number, default: 0, min: 0 },
        // Part of the rejection beyond the order when it was received (over-receipt tolerance: the PO line already had
        // everything it ordered). Only taken back: never replaced, debited or re-ordered (shown on the return)
        excessQty: { type: Number, default: 0, min: 0 },
        // What this line closed short on the PO line when its debit note was raised (given back exactly on cancel)
        shortClosedQty: { type: Number, default: 0, min: 0 },
        // Review of the rejected goods (Material Review: use as is / retest / scrap / return). Each part leaves
        // returnQty: kept = accepted after all with a deviation (into stock, counts as received on the PO);
        // retest = back to Quality Check (still in quarantine); scrapped = written off (the PO stops waiting for it)
        keptQty: { type: Number, default: 0, min: 0 },
        retestQty: { type: Number, default: 0, min: 0 },
        scrappedQty: { type: Number, default: 0, min: 0 },
        // What a review scrap closed short on the PO line (kept apart from the debit note's shortClosedQty: a scrap
        // already left returnQty, so it is never owed again)
        scrapClosedQty: { type: Number, default: 0, min: 0 },

        // Rejection Details (copied from GRN)
        rejectionReason: {
          type: String,
          trim: true,
        },
        rejectionReasonCode: {
          type: String,
          enum: [
            'gsm_not_matching',
            'size_incorrect',
            'physical_damage',
            'wrong_shade',
            'moisture_high',
            'poor_surface',
            'wrong_brand',
            'expired',
            'quantity_mismatch',
            'other',
          ],
        },

        // Pricing: the taxable value per unit at receipt (the PO line as it was when the goods were received), with
        // its GST % and HSN. Every later amount of the line (review, debit note) is worked out from these, never from
        // the PO as it is now. taxableRate keeps it unrounded (rate is shown to 2 decimals); older returns have none
        taxableRate: { type: Number, min: 0 },
        rate: {
          type: Number,
          required: true,
          min: 0,
        },
        gstPercent: {
          type: Number,
          default: 18,
        },
        hsnCode: {
          type: String,
          trim: true,
        },
        cgstAmount: {
          type: Number,
          default: 0,
        },
        sgstAmount: {
          type: Number,
          default: 0,
        },
        igstAmount: {
          type: Number,
          default: 0,
        },
        amount: {
          type: Number,
          required: true,
        },

        // Item-level remarks
        remarks: {
          type: String,
          trim: true,
        },
      },
    ],

    // Financial Summary
    subtotal: {
      type: Number,
      required: true,
    },
    cgstAmount: {
      type: Number,
      default: 0,
    },
    sgstAmount: {
      type: Number,
      default: 0,
    },
    igstAmount: {
      type: Number,
      default: 0,
    },
    totalGstAmount: {
      type: Number,
      default: 0,
    },
    totalAmount: {
      type: Number,
      required: true,
    },

    // Workflow Status
    returnStatus: {
      type: String,
      enum: [
        'draft',
        'submitted',
        'sent_to_vendor',
        'acknowledged',
        'credit_received',
        'replacement_received',
        'replacement_pending',
        'debit_note_raised',
        'closed',
        'cancelled',
        'disputed',
      ],
      default: 'draft',
    },
    // The supplier disputed the rejection (#47) and how the buyer answered
    supplierDispute: {
      reason: { type: String, trim: true },
      byName: { type: String, trim: true },
      at: Date,
      resolution: { type: String, enum: ['upheld', 'accepted'] },
      resolutionNote: { type: String, trim: true },
      resolvedAt: Date,
      resolvedBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User' },
    },

    // ---- The supplier's decision (on its return page, or recorded by staff) ----
    decision: {
      type: { type: String, enum: ['replacement', 'debit_note', null] },
      at: { type: Date },
      via: { type: String, enum: ['supplier_link', 'staff', null] },
      by: { type: mongoose.Schema.Types.ObjectId, ref: 'User' }, // staff member who recorded it
      byName: { type: String, trim: true }, // supplier contact who chose it
      // Charges recovered from the supplier on the debit note for the rejected goods (#stage 9): the share of
      // inward freight / unloading paid on them, added as debit-note lines (setting for their GST %)
      recoveredCharges: {
        freight: { type: Number, min: 0, default: 0 },
        unloading: { type: Number, min: 0, default: 0 },
      },
      promisedDate: { type: Date }, // replacement: delivered by
      remarks: { type: String, trim: true },
    },
    // Earlier decisions (e.g. a replacement switched to a debit note)
    decisionHistory: [
      {
        type: { type: String },
        at: { type: Date },
        byName: { type: String, trim: true },
        promisedDate: { type: Date },
        replacedBecause: { type: String, trim: true },
        replacedBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User' },
        replacedAt: { type: Date },
      },
    ],
    // ---- Replacement goods ----
    replacement: {
      expectedQty: { type: Number, default: 0 },
      receivedQty: { type: Number, default: 0 },
      grns: [{ type: mongoose.Schema.Types.ObjectId, ref: 'GRN' }],
      receivedAt: { type: Date },
      lastReminderAt: { type: Date },
      reminderCount: { type: Number, default: 0 },
    },
    // Urgent MR raised to buy the quantity elsewhere (debit note)
    urgentRequisition: { type: mongoose.Schema.Types.ObjectId, ref: 'MaterialRequisition' },
    // Inter-state supplier (IGST) as on the PO
    isInterState: { type: Boolean, default: false },

    // ---- Email to the supplier and its return page ----
    emailTo: { type: String, trim: true },
    emailStatus: { type: String, enum: ['not_sent', 'sent', 'failed', null], default: 'not_sent' },
    emailError: { type: String, trim: true },
    emailSentAt: { type: Date },
    emailCount: { type: Number, default: 0 },
    supplierFirstViewedAt: { type: Date },
    supplierLastViewedAt: { type: Date },
    supplierViewCount: { type: Number, default: 0 },
    // Emails, page opened, decisions, reminders (shown in Activity)
    // Every review decision on the rejected goods, per line (who, what, how much, why)
    reviewLog: [
      {
        action: { type: String, enum: ['accepted', 'retest', 'scrapped', 'retest_passed', 'retest_failed'], required: true },
        lineId: { type: mongoose.Schema.Types.ObjectId },
        itemName: { type: String, trim: true },
        qty: { type: Number, min: 0 },
        unit: { type: String, trim: true },
        note: { type: String, trim: true, maxlength: 500 },
        by: { type: mongoose.Schema.Types.ObjectId, ref: 'User' },
        at: { type: Date, default: Date.now },
      },
    ],
    communicationLog: [
      {
        type: {
          type: String,
          enum: ['created', 'email_sent', 'email_failed', 'link_opened', 'decision', 'decision_changed', 'reminder_sent', 'goods_returned', 'replacement_received', 'debit_note_settled', 'cancelled', 'supplier_disputed', 'dispute_resolved', 'reviewed', 'retest_result', 'closed'],
          required: true,
        },
        by: { type: mongoose.Schema.Types.ObjectId, ref: 'User' },
        byName: { type: String, trim: true },
        detail: { type: String, trim: true },
        at: { type: Date, default: Date.now },
      },
    ],

    // Disposition (what happens to rejected items)
    disposition: {
      type: String,
      enum: ['return_to_vendor', 'scrap', 'rework', 'hold'],
      default: 'return_to_vendor',
    },
    dispositionRemarks: {
      type: String,
      trim: true,
    },

    // Submission tracking
    submittedAt: {
      type: Date,
    },
    submittedBy: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
    },

    // Sent to vendor tracking
    sentToVendorAt: {
      type: Date,
    },
    sentToVendorBy: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
    },

    // Vendor Response
    vendorAcknowledgedAt: {
      type: Date,
    },
    vendorResponse: {
      type: String,
      enum: ['accepted', 'partial', 'disputed', 'replacement_offered'],
    },
    vendorRemarks: {
      type: String,
      trim: true,
    },

    // Resolution
    resolutionType: {
      type: String,
      enum: ['credit_note', 'replacement', 'price_adjustment', 'rejected', 'scrap'],
    },
    resolutionDate: {
      type: Date,
    },
    resolutionRemarks: {
      type: String,
      trim: true,
    },
    resolvedBy: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
    },

    // Linked Documents
    debitNote: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'DebitNote',
    },
    replacementGRN: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'GRN',
    },
    stockAdjustment: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'StockAdjustment',
    },

    // Physical Return Tracking (when physically sending back)
    dispatchDate: {
      type: Date,
    },
    dispatchChallanNo: {
      type: String,
      trim: true,
    },
    transporterName: {
      type: String,
      trim: true,
    },
    vehicleNumber: {
      type: String,
      trim: true,
    },
    lrNumber: {
      type: String,
      trim: true,
    },

    // Closure tracking
    closedAt: {
      type: Date,
    },
    closedBy: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
    },

    // Cancellation
    cancelledAt: {
      type: Date,
    },
    cancelledBy: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
    },
    cancellationReason: {
      type: String,
      trim: true,
    },

    // Attachments (photos of rejected items, vendor communication)
    attachments: [
      {
        name: { type: String, trim: true },
        path: { type: String, trim: true },
      },
    ],

    // General remarks
    remarks: {
      type: String,
      trim: true,
    },
    // Amounts were worked out line by line from the PO (rate after discount, its GST %, IGST or CGST+SGST)
    computedTotals: { type: Boolean, default: false },

    // Soft delete pattern: 0=inactive, 1=active, 2=deleted
    status: {
      type: Number,
      default: 1,
    },

    createdBy: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
    },
    updatedBy: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
    },
  },
  {
    timestamps: true,
  }
);

// Document lifecycle: docstatus 0 draft / 1 submitted / 2 cancelled, and the cancelled document an amendment replaces
purchaseReturnSchema.add(lifecycleFields('PurchaseReturn'));
purchaseReturnSchema.index({ status: 1, docstatus: 1 });

// Indexes for faster queries
purchaseReturnSchema.index({ returnStatus: 1, returnDate: -1 });
purchaseReturnSchema.index({ grn: 1 });
purchaseReturnSchema.index({ purchaseOrder: 1 });
purchaseReturnSchema.index({ vendor: 1, createdAt: -1 });
purchaseReturnSchema.index({ status: 1, returnStatus: 1 });
// List pages: active records, latest change first
purchaseReturnSchema.index({ status: 1, updatedAt: -1 });
purchaseReturnSchema.index({ supplier: 1, createdAt: -1 });
purchaseReturnSchema.index({ purchaseOrder: 1, returnStatus: 1 });

// Pre-save hook to calculate amounts (returns made by the GRN carry exact amounts already: computedTotals).
// Older returns without them are priced by the GST engine (the same calculation as the PO).
purchaseReturnSchema.pre('save', function (next) {
  if (this.computedTotals) return next();
  // A saved return keeps its amounts unless its lines change (posted figures are never re-priced)
  if (!this.isNew && !this.isModified('items')) return next();
  if (this.items && this.items.length > 0) {
    const { priceTaxableLines } = require('../services/gstEngine');
    // Older records may lack isInterState: IGST already on a line means other-state
    const isInterState = this.isInterState || this.items.some((item) => (item.igstAmount || 0) > 0);
    const money = priceTaxableLines(
      this.items.map((item) => ({ amount: (item.returnQty || 0) * (item.rate || 0), gstPercent: item.gstPercent })),
      { isInterState }
    );
    this.items.forEach((item, i) => {
      const line = money.lines[i];
      item.amount = line.amount;
      item.gstPercent = line.gstPercent;
      item.cgstAmount = line.cgstAmount;
      item.sgstAmount = line.sgstAmount;
      item.igstAmount = line.igstAmount;
    });
    this.subtotal = money.subtotal;
    this.cgstAmount = money.cgstAmount;
    this.sgstAmount = money.sgstAmount;
    this.igstAmount = money.igstAmount;
    this.totalGstAmount = money.totalGstAmount;
    this.totalAmount = money.totalAmount;
  }
  next();
});

// Static method to generate return number
purchaseReturnSchema.statics.generateReturnNumber = async function (session) {
  const Counter = require('../../../core/models').Counter;
  const year = new Date().getFullYear();
  const counterName = `purchase_return_${year}`;

  const counter = await Counter.findOneAndUpdate(
    { name: counterName },
    { $inc: { seq: 1 } },
    { new: true, upsert: true, session: txSession(session) }
  );

  const paddedSeq = String(counter.seq).padStart(4, '0');
  return `PR-${year}-${paddedSeq}`;
};

// Virtual to get total return quantity
purchaseReturnSchema.virtual('totalReturnQty').get(function () {
  if (!this.items || this.items.length === 0) return 0;
  return this.items.reduce((sum, item) => sum + (item.returnQty || 0), 0);
});

// Virtual to check if has debit note
purchaseReturnSchema.virtual('hasDebitNote').get(function () {
  return !!this.debitNote;
});

// Ensure virtuals are included in JSON
purchaseReturnSchema.set('toJSON', { virtuals: true });
purchaseReturnSchema.set('toObject', { virtuals: true });

purchaseReturnSchema.plugin(auditPlugin, {
  modelName: 'PurchaseReturn',
  excludeFields: ['communicationLog', 'supplierFirstViewedAt', 'supplierLastViewedAt', 'supplierViewCount', 'emailStatus', 'emailError', 'emailSentAt', 'emailCount', 'emailTo'],
});

const PurchaseReturn = mongoose.model('PurchaseReturn', purchaseReturnSchema);

module.exports = PurchaseReturn;
