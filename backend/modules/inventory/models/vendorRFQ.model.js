const mongoose = require('mongoose');
const { txSession } = require('../../../core/utils/txContext');
const Counter = require('../../../core/models').Counter;
const auditPlugin = require("../../../utils/auditPlugin");
const { lifecycleFields } = require('../../../core/utils/docLifecycle');
const { supplierSnapshotDef } = require('../services/partySnapshot');

/**
 * Vendor RFQ (Request for Quotation) Schema
 * For requesting quotes from multiple vendors
 */
const vendorRFQSchema = new mongoose.Schema(
  {
    // Auto-generated: RFQ-2024-0001
    rfqNumber: {
      type: String,
      required: true,
      unique: true,
      trim: true,
    },

    // Reference to Material Requisition (optional)
    materialRequisition: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'MaterialRequisition',
    },
    // Every MR the document serves (its own MR first; more when lines combine several MRs, #9). Kept by the
    // save hook from the lines' sources; queries "RFQs / POs of an MR" use it with materialRequisition.
    materialRequisitions: [{ type: mongoose.Schema.Types.ObjectId, ref: 'MaterialRequisition' }],

    // RFQ dates
    rfqDate: {
      type: Date,
      required: true,
      default: Date.now,
    },
    validUntil: {
      type: Date,
      required: true,
    },
    expectedDeliveryDate: {
      type: Date,
    },

    // Suppliers to request quotes from
    suppliers: [
      {
        supplier: {
          type: mongoose.Schema.Types.ObjectId,
          ref: 'Supplier',
          required: true,
        },
        sentAt: {
          type: Date,
        },
        sentVia: {
          type: String,
          enum: ['email', 'manual', 'portal', 'whatsapp', 'both'],
          default: 'manual',
        },
        quoteReceived: {
          type: Boolean,
          default: false,
        },
        quoteId: {
          type: mongoose.Schema.Types.ObjectId,
          ref: 'VendorQuote',
        },
        remarks: {
          type: String,
          trim: true,
        },
        // The supplier as it was when the RFQ was sent to it (partySnapshot; drafts and older RFQs: none, the master is shown)
        supplierSnapshot: supplierSnapshotDef,
        // ---- Email delivery (when the RFQ is emailed) ----
        // Address used for the last email (copied from the supplier master at send time)
        email: { type: String, trim: true },
        emailStatus: {
          type: String,
          enum: ['not_sent', 'sending', 'sent', 'failed', 'no_email'],
          default: 'not_sent',
        },
        emailError: { type: String, trim: true },
        emailSentAt: { type: Date },
        emailCount: { type: Number, default: 0 },
        lastReminderAt: { type: Date },
        reminderCount: { type: Number, default: 0 },
        // ---- WhatsApp delivery ----
        waNumber: { type: String, trim: true },
        waStatus: {
          type: String,
          enum: ['not_sent', 'sending', 'sent', 'delivered', 'read', 'failed', 'no_whatsapp'],
          default: 'not_sent',
        },
        waMessageId: { type: String, trim: true },
        waError: { type: String, trim: true },
        waSentAt: { type: Date },
        waDeliveredAt: { type: Date },
        waReadAt: { type: Date },
        waCount: { type: Number, default: 0 },
        // ---- Quotation link activity ----
        firstViewedAt: { type: Date },
        lastViewedAt: { type: Date },
        viewCount: { type: Number, default: 0 },
        // ---- Supplier response ----
        responseStatus: {
          type: String,
          enum: ['pending', 'quoted', 'declined', 'withdrawn'],
          default: 'pending',
        },
        respondedAt: { type: Date },
        respondedVia: { type: String, enum: ['vendor_link', 'manual', null] },
        declineReason: { type: String, trim: true },
        // ---- Added after the RFQ was sent ----
        addedAfterSend: { type: Boolean, default: false },
        addedAt: { type: Date },
        addedBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User' },
        // ---- Reopened for revision (#12): this supplier may change its quotation until then, even after the
        // RFQ deadline or the award (an expired quotation gets a new price / validity)
        revisionOpenUntil: { type: Date },
        revisionOpenedAt: { type: Date },
        revisionOpenedBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User' },
        revisionReason: { type: String, trim: true },
        // ---- Withdrawn by the buyer (no longer asked to quote) ----
        withdrawnAt: { type: Date },
        withdrawnBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User' },
        withdrawReason: { type: String, trim: true },
      },
    ],

    // Items requested
    items: [
      {
        // Item type
        itemType: {
          type: String,
          enum: ['paper', 'ink', 'films', 'packing', 'other'],
          default: 'other',
        },

        // Reference to master item (polymorphic)
        item: {
          type: mongoose.Schema.Types.ObjectId,
          refPath: 'items.itemModel',
        },
        itemModel: {
          type: String,
          enum: ['Paper', 'InkAndChemical', null],
        },

        // Index of the Material Requisition item this line buys (used to stop duplicate RFQs)
        mrItemIndex: {
          type: Number,
          min: 0,
        },
        // _id of that Material Requisition line (the link that survives reordering; the index is kept for older data)
        mrItemId: {
          type: mongoose.Schema.Types.ObjectId,
        },
        // Unit of measure (#36): the line's unit, and its factor to the item's stock unit (quantity × factor = stock qty)
        conversionFactor: { type: Number, default: 1, min: 0 },
        stockUom: { type: String, trim: true },
        // GST classification, from the MR line / item master (B6)
        hsnCode: { type: String, trim: true },
        // Several MRs on one combined line (#9): which MR lines it serves and how much each (in order, oldest MR
        // first). Empty: the line belongs to the document's one MR (materialRequisition + mrItemId / mrItemIndex).
        sources: [
          {
            _id: false,
            materialRequisition: { type: mongoose.Schema.Types.ObjectId, ref: 'MaterialRequisition', required: true },
            mrItemId: { type: mongoose.Schema.Types.ObjectId },
            mrItemIndex: { type: Number, min: 0 },
            quantity: { type: Number, min: 0, required: true },
          },
        ],

        // Item details
        itemName: {
          type: String,
          required: true,
          trim: true,
        },
        itemCode: {
          type: String,
          trim: true,
        },
        specification: {
          type: String,
          trim: true,
        },
        description: {
          type: String,
          trim: true,
        },

        // Structured specification fields (for paper items)
        requestedGsm: {
          type: Number,
        },
        requestedSizeLength: {
          type: String,
          trim: true,
        },
        requestedSizeWidth: {
          type: String,
          trim: true,
        },

        // Quantity
        quantity: {
          type: Number,
          required: true,
          min: 0,
        },
        unit: {
          type: String,
          required: true,
          trim: true,
        },

        // Delivery location
        deliveryLocation: {
          type: String,
          trim: true,
        },

        // Remarks
        remarks: {
          type: String,
          trim: true,
        },
      },
    ],

    // Terms and conditions
    paymentTerms: {
      type: String,
      trim: true,
    },
    deliveryTerms: {
      type: String,
      trim: true,
    },
    specialInstructions: {
      type: String,
      trim: true,
    },

    // RFQ Status
    rfqStatus: {
      type: String,
      enum: ['draft', 'sent', 'partially_received', 'all_received', 'closed', 'po_generated', 'cancelled'],
      default: 'draft',
    },

    // Quote comparison & selection
    selectedSupplier: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'Supplier',
    },
    selectedQuote: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'VendorQuote',
    },
    selectionReason: {
      type: String,
      trim: true,
    },
    selectedAt: {
      type: Date,
    },
    selectedBy: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
    },

    // Split award (#13): what each supplier won on each RFQ line, from its quotation. One award row per
    // supplier per line; a single-supplier award is the usual case. selectedSupplier / selectedQuote keep
    // pointing at the first award, for the screens and older code. Each award gets its own PO (#22: an award
    // whose PO was cancelled may be given to another supplier of the same RFQ, "L2 fallback").
    // Quotes carried over from an earlier RFQ (a re-order MR after a debit note: the old RFQ's other valid quotes).
    // Recorded for this RFQ when it is sent, so they are compared with the new suppliers' quotes
    carriedQuotes: [
      {
        supplier: { type: mongoose.Schema.Types.ObjectId, ref: 'Supplier' },
        fromQuote: { type: mongoose.Schema.Types.ObjectId, ref: 'VendorQuote' },
        fromRfq: { type: mongoose.Schema.Types.ObjectId, ref: 'VendorRFQ' },
        quoteId: { type: mongoose.Schema.Types.ObjectId, ref: 'VendorQuote' },
        // Why it is reused: the sales order grew (order increase) or a debit-note re-order (older entries: none)
        reason: { type: String, enum: ['order_increase', 'debit_note'] },
      },
    ],
    awards: [
      {
        _id: false,
        rfqItemIndex: { type: Number, min: 0, required: true },
        supplier: { type: mongoose.Schema.Types.ObjectId, ref: 'Supplier', required: true },
        quote: { type: mongoose.Schema.Types.ObjectId, ref: 'VendorQuote', required: true },
        quantity: { type: Number, min: 0, required: true },
        // The PO this award was ordered on (null until Create PO); cancelled POs are detached so the award is open again
        purchaseOrder: { type: mongoose.Schema.Types.ObjectId, ref: 'PurchaseOrder' },
        // The cancelled PO this award came back from (open again until re-awarded or ordered)
        releasedFrom: { type: mongoose.Schema.Types.ObjectId, ref: 'PurchaseOrder' },
        // Set when this award replaced a cancelled one (L2 fallback)
        replacesPurchaseOrder: { type: mongoose.Schema.Types.ObjectId, ref: 'PurchaseOrder' },
        // The quoted rate when awarded: a quotation revised after the award is compared with it at Create PO
        rate: { type: Number, min: 0 },
        // What was awarded, frozen at the award (user decision 2026-10-24): `quantity` follows the PO line for the
        // calculations (what is ordered now); screens show "Awarded N (ordered M)". A part split off an award (the
        // rest released from a short-closed PO) carries 0: it was not a new award. Older awards: none (= quantity).
        awardedQty: { type: Number, min: 0 },
        awardedAt: { type: Date },
        // The supplier as it was at the award (partySnapshot)
        supplierSnapshot: supplierSnapshotDef,
      },
    ],

    // PO generation: every award has its PO (true) / the POs made so far
    purchaseOrderGenerated: {
      type: Boolean,
      default: false,
    },
    purchaseOrder: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'PurchaseOrder',
    },
    purchaseOrders: [{ type: mongoose.Schema.Types.ObjectId, ref: 'PurchaseOrder' }],

    // How many days the supplier's quotation must stay valid (asked on the RFQ)
    quotationValidity: { type: Number, min: 1 },

    // Cancellation (remarks are left as they were)
    cancelReason: { type: String, trim: true },
    cancelledAt: { type: Date },
    cancelledBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User' },

    // General remarks
    remarks: {
      type: String,
      trim: true,
    },

    // Response deadline changes
    deadlineHistory: [
      {
        from: { type: Date },
        to: { type: Date },
        reason: { type: String, trim: true },
        by: { type: mongoose.Schema.Types.ObjectId, ref: 'User' },
        at: { type: Date, default: Date.now },
      },
    ],

    // Supplier communication: emails, reminders, link opened, quotes, declines (shown in Activity)
    communicationLog: [
      {
        type: {
          type: String,
          enum: [
            'email_sent', 'email_failed', 'reminder_sent', 'reminder_failed', 'link_opened',
            'quote_submitted', 'quote_revised', 'quote_recorded', 'declined', 'deadline_extended',
            'link_regenerated', 'manual_sent', 'supplier_added', 'supplier_withdrawn',
            'quote_extended', 'quote_extended_by_buyer', 'extension_requested', 'revision_opened', 'award_dropped', 'selection_undone', 'quote_removed', 'quote_edited',
            // Quotation Review (CS) steps shown on the RFQ timeline
            'qr_sent', 'qr_selected', 'qr_undone', 'qr_returned', 'qr_sent_for_po', 'qr_cancelled', 'qr_award_dropped', 'qr_reawarded',
            'whatsapp_sent', 'whatsapp_failed', 'whatsapp_read', 'whatsapp_reply',
          ],
          required: true,
        },
        supplier: { type: mongoose.Schema.Types.ObjectId, ref: 'Supplier' },
        supplierName: { type: String, trim: true },
        // Staff member who did it (null when the supplier did it through the link)
        by: { type: mongoose.Schema.Types.ObjectId, ref: 'User' },
        // Name of the supplier contact who submitted / declined through the link
        byName: { type: String, trim: true },
        detail: { type: String, trim: true },
        // The quotation it is about and its total at that moment (quote_recorded / quote_edited: the history keeps
        // the amount of that step, not the quotation's current total)
        quote: { type: mongoose.Schema.Types.ObjectId, ref: 'VendorQuote' },
        amount: { type: Number },
        // Network address a supplier's link submission came from (audit only, not shown)
        ip: { type: String, trim: true },
        automatic: { type: Boolean, default: false },
        at: { type: Date, default: Date.now },
      },
    ],

    // Automatic reminder bookkeeping (one reminder round per RFQ before the deadline)
    autoReminderAt: { type: Date },

    // Bumped on every change to the supplier list or a supplier response; writes that compute the RFQ
    // status from the responses check it, so two changes at the same moment never leave a wrong status
    responseRev: { type: Number, default: 0 },

    // Quotation Review (user decision 2026-10-25): the CS that holds this RFQ's quotations while it is pending review
    // or a supplier is selected on it (null otherwise). While set, quotations cannot be recorded / changed / removed,
    // suppliers added / withdrawn, validity or the deadline changed, nor the RFQ cancelled (quotationReview.service).
    // Written only by the CS service (raw writes, inside its transactions).
    quotationReviewLock: { type: mongoose.Schema.Types.ObjectId, ref: 'QuotationReview' },
    // Bumped by every action the lock guards (in its transaction): a send-for-review at the same moment conflicts.
    // No defaults on these two: a save of a document loaded earlier never writes them back
    reviewGuardRev: { type: Number },

    // Soft delete (0=inactive, 1=active, 2=deleted)
    status: {
      type: Number,
      default: 1,
      enum: [0, 1, 2],
    },

    // Audit trail
    // Files attached (user decision 2026-10-24; services/attachments.service.js, stored by core/utils/fileStorage)
    attachments: [
      {
        fileName: { type: String, trim: true },
        mimeType: { type: String, trim: true },
        size: { type: Number },
        provider: { type: String, enum: ['cloudinary', 'disk'] },
        key: { type: String },
        uploadedBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User' },
        uploadedAt: { type: Date },
      },
    ],
    createdBy: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      required: true,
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
vendorRFQSchema.add(lifecycleFields('VendorRFQ'));
vendorRFQSchema.index({ status: 1, docstatus: 1 });

// Indexes for efficient queries
vendorRFQSchema.index({ rfqStatus: 1, status: 1 });
vendorRFQSchema.index({ rfqDate: -1 });
vendorRFQSchema.index({ validUntil: 1 });
vendorRFQSchema.index({ 'suppliers.supplier': 1 });
vendorRFQSchema.index({ materialRequisition: 1 });
// The list of MRs follows the document's MR and its lines' sources (see services/mrLinks.js)
vendorRFQSchema.pre('validate', function (next) {
  const { header, ids } = require('../services/mrLinks').mrsFromLines(this);
  if (header && String(this.materialRequisition?._id || this.materialRequisition || '') !== header) this.materialRequisition = header;
  this.materialRequisitions = ids;
  next();
});
vendorRFQSchema.index({ materialRequisitions: 1 });

vendorRFQSchema.index({ createdBy: 1 });
// List pages: active records, latest change first
vendorRFQSchema.index({ status: 1, updatedAt: -1 });

// Static method to generate RFQ number
vendorRFQSchema.statics.generateRFQNumber = async function (session) {
  const year = new Date().getFullYear();
  const prefix = `RFQ-${year}-`;

  const counter = await Counter.findOneAndUpdate(
    { name: `vendorRFQ_${year}` },
    { $inc: { seq: 1 } },
    { new: true, upsert: true, session: txSession(session) }
  );

  const sequenceNumber = String(counter.seq).padStart(4, '0');
  return `${prefix}${sequenceNumber}`;
};

// Virtual for quotes received count
vendorRFQSchema.virtual('quotesReceivedCount').get(function () {
  return (this.suppliers || []).filter((s) => s.quoteReceived).length;
});

// Virtual for total suppliers (withdrawn suppliers are no longer part of the RFQ)
vendorRFQSchema.virtual('totalSuppliers').get(function () {
  return (this.suppliers || []).filter((s) => s.responseStatus !== 'withdrawn').length;
});

// Virtual for is expired
vendorRFQSchema.virtual('isExpired').get(function () {
  return new Date() > this.validUntil;
});

// Ensure virtuals are included in JSON
vendorRFQSchema.set('toJSON', { virtuals: true });
vendorRFQSchema.set('toObject', { virtuals: true });

// Communication entries are already a log of their own; keep them out of the change history
vendorRFQSchema.plugin(auditPlugin, { modelName: 'VendorRFQ', excludeFields: ['communicationLog', 'autoReminderAt', 'responseRev', 'quotationReviewLock', 'reviewGuardRev'] });

module.exports = mongoose.model('VendorRFQ', vendorRFQSchema);
