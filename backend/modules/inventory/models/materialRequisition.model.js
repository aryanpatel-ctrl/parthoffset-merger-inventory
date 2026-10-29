const mongoose = require('mongoose');
const { txSession } = require('../../../core/utils/txContext');
const auditPlugin = require("../../../utils/auditPlugin");
const { lifecycleFields } = require('../../../core/utils/docLifecycle');
const { allowedQty, isBlocked, isRejectedOpen } = require('../services/mrLineReview');

/**
 * Material Requisition Schema
 * Starting point of procurement - production requests materials
 * Workflow: Draft → Pending Approval → Approved → Fulfilled
 */
const materialRequisitionSchema = new mongoose.Schema(
  {
    // Auto-generated: MR-2024-0001
    requisitionNo: {
      type: String,
      required: true,
      unique: true,
      trim: true,
    },

    // Reference to Job Card (optional - can be standalone)
    jobCard: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'JobCardGenerate',
    },

    // Where the need comes from (the agreed inbound standard):
    //  - job_card: material for a Job Card (reserved for it)
    //  - sales_order: raised for a Sales Order (SOB) before its Job Card exists (long-lead material); linked to
    //    the Job Card automatically when that is made; its own receipts are kept for the order meanwhile
    //  - advance_purchase: no job yet (price rise, bulk discount, safety stock...): bought into free stock,
    //    needs a purpose; nothing is issued against it
    // Older MRs without it: a Job Card means job_card, otherwise advance_purchase (originOf in the service)
    origin: { type: String, enum: ['job_card', 'sales_order', 'advance_purchase'] },
    salesOrder: { type: mongoose.Schema.Types.ObjectId, ref: 'SalesOrderBooking' },
    sobNo: { type: String, trim: true },
    // reorder_level: raised from Stock › Low stock (the item's projected stock reached its reorder level)
    purpose: {
      category: { type: String, enum: ['price_increase', 'bulk_discount', 'safety_stock', 'long_lead_time', 'reorder_level', 'other'] },
      text: { type: String, trim: true, maxlength: 500 },
    },

    // Re-order of goods rejected by QC and settled by debit note: the full quantity is bought again
    // (elsewhere), whatever is in stock; linked to the original MR and the purchase return
    isReorder: { type: Boolean, default: false },
    // One MAIN MR per Job Card; more material for the same Job Card later is a SUPPLEMENTARY MR linked to
    // the main one (parentRequisition) with a reason, approved like any MR (the ERPNext production-plan rule:
    // several requests per demand are fine, but never above what the demand needs without a reason)
    mrType: { type: String, enum: ['main', 'supplementary'], default: 'main' },
    supplementaryReason: {
      // wastage / reorder (from a debit note) are extra on purpose: not counted in the Job Card paper limit;
      // order_increase: the sales order grew and the Job Card with it (counted: the Job Card needs it now)
      category: { type: String, enum: ['wastage', 'reorder', 'other', 'order_increase'] },
      text: { type: String, trim: true, maxlength: 500 },
    },
    // Made by "Create supplementary MR" on the SOB page when the order grew (orderIncrease.service)
    orderIncrease: {
      sobNo: { type: String, trim: true },
      from: { type: Number },
      to: { type: Number },
      sheets: { type: Number },
      // Job sheets the Job Card grew by (the paper sheets above come from them ÷ its paper cut); older MRs: = sheets
      jobSheets: { type: Number },
      // true when this MR grew the Job Card (cancelling / deleting it shrinks the Job Card back); false when it only
      // asked for sheets the Job Card already needed
      grewJobCard: { type: Boolean },
    },
    parentRequisition: { type: mongoose.Schema.Types.ObjectId, ref: 'MaterialRequisition' },
    sourcePurchaseReturn: { type: mongoose.Schema.Types.ObjectId, ref: 'PurchaseReturn' },

    // Who requested
    requestedBy: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      required: true,
    },
    department: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'Department',
    },

    // Requesting department (kept for backward compatibility, prefer using 'department' field)
    requestingDepartment: {
      type: String,
    },

    // Customer name (auto-populated from job card)
    customerName: {
      type: String,
      trim: true,
    },

    // When needed
    requiredDate: {
      type: Date,
      required: true,
    },
    urgencyLevel: {
      type: String,
      enum: ['normal', 'high', 'critical'],
      default: 'normal',
    },

    // Items requested
    items: [
      {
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
        // Unit of measure (#36): the line's unit, and its factor to the item's stock unit (quantity × factor = stock qty)
        conversionFactor: { type: Number, default: 1, min: 0 },
        stockUom: { type: String, trim: true },
        // GST classification, from the item master; carried to the RFQ / PO (B6)
        hsnCode: { type: String, trim: true },
        specification: {
          type: String,
          trim: true,
        },
        // Paper-specific fields
        size: {
          type: String, // L×W format (legacy)
          trim: true,
        },
        length: {
          type: String, // Paper length
          trim: true,
        },
        width: {
          type: String, // Paper width
          trim: true,
        },
        gsm: {
          type: Number,
        },
        paperType: {
          type: String,
          trim: true,
        },
        finish: {
          type: String,
          trim: true,
        },
        color: {
          type: String,
          trim: true,
        },
        colour: {
          type: String, // British spelling for frontend compatibility
          trim: true,
        },
        packing: {
          type: String,
          trim: true,
        },
        // Plates-specific fields
        plateType: {
          type: String, // CTP, Positive, Negative, etc.
          trim: true,
        },
        // Films-specific fields
        filmType: {
          type: String, // Positive, Negative, Lamination, etc.
          trim: true,
        },
        // Others-specific fields
        description: {
          type: String,
          trim: true,
        },
        noOfColours: {
          type: String, // 4C, 1C, 2C, etc.
          trim: true,
        },
        availableStock: {
          type: Number, // For display purposes
          default: 0,
        },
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
        // Fulfillment tracking per item
        issuedQty: {
          type: Number,
          default: 0,
        },
        poQty: {
          type: Number,
          default: 0,
        },
        // Part of the quantity handed over to an urgent re-order MR (goods rejected at QC, settled by debit note):
        // the re-order MR buys and issues it, so this line no longer needs it. Recomputed from the debit notes
        // with poQty (purchaseOrder.service recomputeMrPoQty).
        reorderedQty: {
          type: Number,
          default: 0,
        },
        // (No stored "pending" quantity: what is still short, in RFQ, on order or to buy is worked out
        // each time from stock, RFQs and POs; see materialRequisition.service getRfqPlans)
        // Re-order MR: the rate of the rejected PO line it replaces (a new PO above it by more than the
        // tolerance needs approval; setting reorder_price_tolerance_percent)
        referenceRate: {
          type: Number,
        },
        // Substitute line: part of another line's quantity taken as a different material (other GSM / brand),
        // accepted by an approver; the original line keeps the rest
        substituteOf: {
          type: mongoose.Schema.Types.ObjectId,
        },
        substituteReason: {
          type: String,
          trim: true,
        },
        // Production sign-off on a substitute (setting substitute_signoff_required): the line is usable by an
        // RFQ / PO only once approved; refusing reverts the split (quantity back on the original line)
        signOff: {
          status: { type: String, enum: ['pending', 'approved', 'refused'] },
          by: { type: mongoose.Schema.Types.ObjectId, ref: 'User' },
          at: { type: Date },
          note: { type: String, trim: true, maxlength: 500 },
        },
        remarks: {
          type: String,
          trim: true,
        },
        // The approver's decision on this line (per-line review): approved (approvedQty when less than asked),
        // rejected (never bought) or hold (not bought until released).
        // What it means for the quantities: services/mrLineReview.js
        review: {
          // pending: a rejected line the requester changed and sent back for review (SAP: item-wise release restarts)
          decision: { type: String, enum: ['approved', 'rejected', 'hold', 'pending'] },
          approvedQty: { type: Number, min: 0 },
          // The quantity asked when decided (point-in-time, 2026-10-24): a substitute accepted later lowers the line's
          // quantity, never the decision; decisions saved before it have none (mrLineReview.askedAtDecision)
          askedQty: { type: Number, min: 0 },
          reason: { type: String, trim: true, maxlength: 500 },
          by: { type: mongoose.Schema.Types.ObjectId, ref: 'User' },
          at: { type: Date },
          // Rejected: the requester accepted it (the line is dropped, never bought)
          rejectionAccepted: { type: Boolean },
          acceptedBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User' },
          acceptedAt: { type: Date },
          // Resubmitted after a rejection: when, by whom, and the reason it was rejected (shown to the approver)
          resubmittedBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User' },
          resubmittedAt: { type: Date },
          previousReason: { type: String, trim: true, maxlength: 500 },
          // Sent back by the buyer (RFQ page, "Waiting to buy") for the approver to decide again; previousReason = why
          sentBack: { type: Boolean },
          sentBackBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User' },
          sentBackAt: { type: Date },
        },
        // What happened to a line that was rejected, in order (user decision 2026-10-23: the MR page's "Rejected
        // items" step keeps it for traceability): rejected (reason) → resubmitted (quantity from → to) / accepted →
        // approved / hold / rejected again
        rejectionLog: [
          {
            _id: false,
            // sent_back: the buyer sent the approved line back to Review (with the reason), before any RFQ / PO
            event: { type: String, enum: ['rejected', 'resubmitted', 'accepted', 'approved', 'hold', 'sent_back'], required: true },
            at: { type: Date },
            by: { type: mongoose.Schema.Types.ObjectId, ref: 'User' },
            reason: { type: String, trim: true, maxlength: 500 },
            quantityFrom: { type: Number },
            quantityTo: { type: Number },
            approvedQty: { type: Number },
          },
        ],
        // Send for RFQ per line (Inventory > Review step 3): true = approved, not sent yet (no RFQ / PO for it);
        // lines approved before this rule have no value and count as sent
        rfqSendPending: {
          type: Boolean,
        },
        rfqSentAt: {
          type: Date,
        },
        // The figures the approver decided on (Inventory > Review): stock usable at that moment and what had to be
        // bought (approved quantity less that stock). Kept as they were: later stock, RFQs or POs do not change them
        stockAtReview: {
          available: { type: Number },
          toRfq: { type: Number },
          at: { type: Date },
          // Which step saved them: the review (none: saved with a decision) or 'substitute' (a substitute line's own
          // figures, saved when the substitute was accepted: nobody reviewed that line)
          step: { type: String, enum: ['review', 'substitute'] },
          // Projected stock of the item without this MR at that moment (projectedStock.service, 2026-10-26), in the
          // line's unit, and its breakdown in the item's stock unit (projection.unit)
          projected: { type: Number },
          projection: {
            unit: { type: String, trim: true },
            onHand: { type: Number },
            heldForMrs: { type: Number },
            freeNow: { type: Number },
            onOrder: { type: Number },
            inRfq: { type: Number },
            requested: { type: Number },
            wantedByApproved: { type: Number },
            waitingApproval: { type: Number },
            projected: { type: Number },
          },
        },
      },
    ],

    // General remarks
    remarks: {
      type: String,
      trim: true,
    },

    // Workflow Status
    mrStatus: {
      type: String,
      enum: [
        'draft',
        'pending_approval',
        'under_review',
        'approved',
        'rejected',
        'partially_fulfilled',
        'fulfilled',
        'cancelled',
        'closed',
      ],
      default: 'draft',
    },
    // Closed (remaining quantity no longer needed): who, when, why
    closedAt: { type: Date },
    closedBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User' },
    closeReason: { type: String, trim: true, maxlength: 500 },

    // Stock review tracking
    reviewStartedAt: {
      type: Date,
    },
    reviewedBy: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
    },

    // Approval Trail
    submittedAt: {
      type: Date,
    },
    approvedBy: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
    },
    approvedAt: {
      type: Date,
    },
    rejectedBy: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
    },
    rejectedAt: {
      type: Date,
    },
    rejectionReason: {
      type: String,
      trim: true,
    },
    // Reviewer's comment on approval (Inventory > Review)
    approvalComment: {
      type: String,
      trim: true,
    },
    // Send for RFQ (user decision 2026-10-22): an approval no longer puts the MR on the RFQ list by itself; the
    // approver sends it from Inventory > Review (step 3). true = approved, not sent yet. MRs approved before this
    // rule have no value and count as sent (they stay on the RFQ list as they were)
    awaitingRfqSend: {
      type: Boolean,
    },
    // Kept in step with the lines (mrLineReview.lineFlags) for the lists: rejected lines the requester has not
    // resubmitted or accepted yet ("Partly rejected"), and lines resubmitted and waiting for the approver again
    rejectedOpen: {
      type: Number,
    },
    linesInReview: {
      type: Number,
    },
    sentForRfqAt: {
      type: Date,
    },
    sentForRfqBy: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
    },
    // Cancellation (the reason no longer overwrites remarks; older MRs kept it as "Cancelled: <reason>" in remarks)
    cancelReason: {
      type: String,
      trim: true,
    },
    cancelledBy: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
    },
    cancelledAt: {
      type: Date,
    },
    // Internal: bumped inside the RFQ create/update transaction so RFQs for one MR are checked one at a time
    rfqLock: {
      type: Number,
      default: 0,
      select: false,
    },
    // Every review decision, kept across reject -> revise -> resubmit cycles
    reviewHistory: [
      {
        action: { type: String, enum: ['approved', 'substituted', 'substitute_signed_off', 'substitute_refused', 'linked_job_card', 'rejected', 'resubmitted', 'held', 'hold_released', 'sent_for_rfq', 'lines_reviewed', 'rejected_lines_resubmitted', 'rejection_accepted', 'sent_back', 'send_undone',
          // Edit decisions (Review, approved MR): one entry per item whose decision the approver changed
          'decision_changed',
          // An item stock covered at approval needs buying now (that stock went to an older MR): back to "Not sent"
          'send_needed_again'], required: true },
        comment: { type: String, trim: true },
        by: { type: mongoose.Schema.Types.ObjectId, ref: 'User' },
        at: { type: Date, default: Date.now },
      },
    ],

    // Linked documents
    purchaseOrders: [
      {
        type: mongoose.Schema.Types.ObjectId,
        ref: 'PurchaseOrder',
      },
    ],
    materialIssues: [
      {
        type: mongoose.Schema.Types.ObjectId,
        ref: 'MaterialIssue',
      },
    ],

    // Soft delete pattern: 0=inactive, 1=active, 2=deleted
    status: {
      type: Number,
      default: 1,
    },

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
materialRequisitionSchema.add(lifecycleFields('MaterialRequisition'));
materialRequisitionSchema.index({ status: 1, docstatus: 1 });

// Indexes for faster queries
materialRequisitionSchema.index({ mrStatus: 1, requiredDate: 1 });
materialRequisitionSchema.index({ requestedBy: 1, createdAt: -1 });
materialRequisitionSchema.index({ jobCard: 1 });
// Sales Order MRs waiting for their Job Card
materialRequisitionSchema.index({ sobNo: 1, origin: 1 });
materialRequisitionSchema.index({ status: 1, mrStatus: 1 });
// List pages: active records, latest change first
materialRequisitionSchema.index({ status: 1, updatedAt: -1 });
// Review › On hold (per-line review): MRs with a held line
materialRequisitionSchema.index({ 'items.review.decision': 1, mrStatus: 1 });
// Exactly one live urgent re-order MR per purchase return (#63)
materialRequisitionSchema.index(
  { sourcePurchaseReturn: 1 },
  { unique: true, partialFilterExpression: { sourcePurchaseReturn: { $exists: true }, isReorder: true, status: 1, mrStatus: { $in: ['draft', 'pending_approval', 'under_review', 'approved', 'partially_fulfilled', 'fulfilled', 'closed'] } } }
);

/**
 * Update mrStatus after PO / issue quantities change.
 * Before approval, ordering must not finish or skip the review: an MR still under review (legacy flow)
 * only moves to partially_fulfilled, and draft / pending / rejected / cancelled MRs keep their status.
 * After approval, fulfilment means material ISSUED: ordering (poQty) never closes the MR, so it stays
 * available for Material Issue until the goods arrive and are issued.
 */
materialRequisitionSchema.methods.refreshFulfillmentStatus = function ({ receivedByLine = null, replacedByLine = null } = {}) {
  // A cancelled or rejected MR stays that way, whatever happens to its POs / issues later
  if (['cancelled', 'rejected'].includes(this.mrStatus)) return;
  // What a line still needs: its quantity less what its debit-note re-order MRs cover (reorderCover; never stored
  // on the MR: the original MR is not edited after a debit note)
  const lineIndex = new Map(this.items.map((item, i) => [item, i]));
  // A rejected line needs nothing, a line approved for less needs that (per-line review)
  const needOf = (item) => Math.max(0, allowedQty(item) - (replacedByLine?.[lineIndex.get(item)] || 0));
  // A line on hold (or resubmitted, waiting for review again) is still undecided: the MR is not complete while one waits.
  // So is a rejected line the requester has not accepted or resubmitted yet: it needs nothing, but the MR stays open
  // for that choice (resolveRejectedLines works on an approved, open MR), never "fulfilled" over it
  const anyHeld = this.items.some((item) => isBlocked(item) || isRejectedOpen(item));
  // Issued / received covers the need within the precision quantities are kept in (6 decimals; a line issued in
  // thirds: 0.333333 × 3 = 0.999999 of 1), relative for large quantities
  const covers = (got, need) => (Number(got) || 0) >= need - Math.max(1e-6, Math.abs(need) * 1e-6) - 1e-12;
  // Closed stays closed (issues of what was already bought may still happen), unless everything got issued
  if (this.mrStatus === 'closed') {
    if (this.items.every((item) => covers(item.issuedQty, needOf(item)))) this.mrStatus = 'fulfilled';
    return;
  }
  if (!this.approvedAt) {
    const anyCovered = this.items.some((item) => (item.issuedQty || 0) + (item.poQty || 0) > 0);
    if (['under_review', 'partially_fulfilled'].includes(this.mrStatus) && anyCovered) {
      this.mrStatus = 'partially_fulfilled';
    }
    return;
  }

  const allIssued = this.items.every((item) => covers(item.issuedQty, needOf(item)));
  const anyIssued = this.items.some((item) => (item.issuedQty || 0) > 0);
  // An advance purchase (no Job Card, nothing is issued against it: its goods go to free stock) is complete
  // when everything it buys is received (ERPNext "Received"); it opens again if a receipt is cancelled.
  // receivedByLine is given only for such MRs (recomputeMrPoQty)
  if (receivedByLine && !anyIssued) {
    const allReceived = !anyHeld && this.items.length > 0 && this.items.every((item, i) => covers(receivedByLine[i], needOf(item)));
    this.mrStatus = allReceived ? 'fulfilled' : 'approved';
    return;
  }
  if (allIssued && !anyHeld) {
    this.mrStatus = 'fulfilled';
  } else if (anyIssued) {
    this.mrStatus = 'partially_fulfilled';
  } else {
    this.mrStatus = 'approved';
  }
};

// Static method to generate requisition number
materialRequisitionSchema.statics.generateRequisitionNo = async function (session) {
  const Counter = require('../../../core/models').Counter;
  const year = new Date().getFullYear();
  const counterName = `material_requisition_${year}`;

  const counter = await Counter.findOneAndUpdate(
    { name: counterName },
    { $inc: { seq: 1 } },
    { new: true, upsert: true, session: txSession(session) }
  );

  const paddedSeq = String(counter.seq).padStart(4, '0');
  return `MR-${year}-${paddedSeq}`;
};

// Ensure virtuals are included in JSON
materialRequisitionSchema.set('toJSON', { virtuals: true });
materialRequisitionSchema.set('toObject', { virtuals: true });

materialRequisitionSchema.plugin(auditPlugin, { modelName: 'MaterialRequisition' });

const MaterialRequisition = mongoose.model('MaterialRequisition', materialRequisitionSchema);

module.exports = MaterialRequisition;
