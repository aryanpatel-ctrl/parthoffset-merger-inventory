const mongoose = require('mongoose');
const { txSession } = require('../../../core/utils/txContext');
const auditPlugin = require("../../../utils/auditPlugin");
const { lifecycleFields } = require('../../../core/utils/docLifecycle');
const { supplierSnapshotDef, companySnapshotDef, supplierOf } = require('../services/partySnapshot');

/**
 * Purchase Order Schema
 * Order to vendor based on approved Material Requisition
 * Workflow: Draft → Pending Approval (if > threshold) → Approved → Sent → Received
 */
const purchaseOrderSchema = new mongoose.Schema(
  {
    // PO-2026-0001, given when the draft is submitted (a draft has none: deleted drafts never use a number)
    poNumber: {
      type: String,
      unique: true,
      sparse: true,
      trim: true,
    },

    // Supplier details
    supplier: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'Supplier',
      required: true,
    },

    // Vendor info (denormalized for display)
    supplierGstNo: {
      type: String,
      trim: true,
    },
    supplierAddress: {
      type: String,
      trim: true,
    },
    contactPerson: {
      type: String,
      trim: true,
    },
    contactPhone: {
      type: String,
      trim: true,
    },
    // Point-in-time copies of the supplier and of our company (services/partySnapshot.js, user rule 2026-10-24):
    // taken while the PO is a draft, frozen when it is submitted; the PO's page, list, PDF, emails, WhatsApp and the
    // supplier's portal read these, never the masters. A revision takes fresh copies when it is submitted; the
    // earlier version keeps its own in revisions[].snapshot
    supplierSnapshot: supplierSnapshotDef,
    companySnapshot: companySnapshotDef,

    // Reference to source MR (optional - can create standalone PO)
    materialRequisition: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'MaterialRequisition',
    },
    // Every MR the document serves (its own MR first; more when lines combine several MRs, #9). Kept by the
    // save hook from the lines' sources; queries "RFQs / POs of an MR" use it with materialRequisition.
    materialRequisitions: [{ type: mongoose.Schema.Types.ObjectId, ref: 'MaterialRequisition' }],

    // Reference to RFQ (if created from RFQ)
    linkedRfq: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'VendorRFQ',
    },
    // The Quotation Review (CS) whose award this PO was made from (Send for PO on the CS; user decision 2026-10-25)
    quotationReview: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'QuotationReview',
    },
    // The accepted supplier quote this PO was made from (rates and quantities are locked to it)
    sourceQuote: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'VendorQuote',
    },
    // How the PO was made, stored when it is created and never changed (point in time; owner request 2026-10-28: the
    // PO list showed "-" for a PO bought from an earlier RFQ's quote). linkedRfq stays only for a PO of the RFQ's own
    // awards (it drives that RFQ's awards and the MR's quantities); an earlier RFQ whose quote was reused is source.rfq.
    source: {
      kind: { type: String, enum: ['rfq', 'old_quote', 'rate_contract', 'last_purchase', 'supplier_master', 'manual'] },
      rfq: { type: mongoose.Schema.Types.ObjectId, ref: 'VendorRFQ' }, // old_quote: the earlier RFQ
      reason: { type: String, enum: ['debit_note', 'order_increase'] }, // old_quote: why it was bought again
      ref: { type: String, trim: true }, // rate_contract: its number; last_purchase: the PO bought from before
    },

    // Order items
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
        specification: {
          type: String,
          trim: true,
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
        rate: {
          type: Number,
          required: true,
          min: 0,
        },
        gstPercent: {
          type: Number,
          default: 18,
          min: 0,
          max: 100,
        },
        // Line discount %
        discountPercent: {
          type: Number,
          default: 0,
          min: 0,
          max: 100,
        },
        // Value after discounts, before GST
        taxableAmount: {
          type: Number,
          default: 0,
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
        // Line total = taxable value + GST
        amount: {
          type: Number,
          required: true,
        },
        // Not coming any more (supplier settled rejected goods by debit note): counts as done for the PO
        shortClosedQty: { type: Number, default: 0, min: 0 },
        // Unit of measure (#36): the line's unit, and its factor to the item's stock unit (quantity × factor = stock qty)
        conversionFactor: { type: Number, default: 1, min: 0 },
        stockUom: { type: String, trim: true },
        // Drawn on a rate contract (#27): the line takes its rate; what is released is worked out from these lines
        rateContract: { type: mongoose.Schema.Types.ObjectId, ref: 'RateContract' },
        rateContractLineId: { type: mongoose.Schema.Types.ObjectId },
        // Delivery schedule per line (#26): when each part is due; the parts may not add up to more than the quantity
        deliverySchedule: [
          {
            _id: false,
            date: { type: Date, required: true },
            quantity: { type: Number, required: true, min: 0 },
            remarks: { type: String, trim: true },
          },
        ],
        // Quantity the supplier quoted (POs from an RFQ cannot order more than this)
        quotedQty: {
          type: Number,
        },
        // Tracking received quantity
        receivedQty: {
          type: Number,
          default: 0,
        },
        pendingQty: {
          type: Number,
          default: 0,
        },
        remarks: {
          type: String,
          trim: true,
        },
        // MR item reference (if created from MR)
        mrItemIndex: {
          type: Number,
        },
        // _id of the MR line this orders, and of the RFQ line it was quoted on (links by line id; the index above
        // is kept for POs made before these existed)
        mrItemId: {
          type: mongoose.Schema.Types.ObjectId,
        },
        rfqItemId: {
          type: mongoose.Schema.Types.ObjectId,
        },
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
      },
    ],

    // Financials
    subtotal: {
      type: Number,
      required: true,
    },
    discountPercent: {
      type: Number,
      default: 0,
    },
    discountAmount: {
      type: Number,
      default: 0,
    },
    taxableAmount: {
      type: Number,
      default: 0,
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
    // Supplier in another state: IGST instead of CGST + SGST
    isInterState: {
      type: Boolean,
      default: false,
    },
    // Charges on top of the items (final amounts, GST included where it applies)
    freightCharges: { type: Number, default: 0, min: 0 },
    packingCharges: { type: Number, default: 0, min: 0 },
    otherCharges: { type: Number, default: 0, min: 0 },
    chargesAmount: { type: Number, default: 0 },
    // Supplier tax profile at the time of the order (R2, #15): place of supply and whether GST can be claimed back
    gstRegistrationType: { type: String },
    placeOfSupply: { type: String },
    itcEligible: { type: Boolean, default: true },
    // GST rounded to whole rupees when the PO was priced (setting round_off_gst_values at that time): the GST
    // integrity check prices the PO again the same way
    roundOff: { type: Boolean },
    totalAmount: {
      type: Number,
      default: 0,
    },

    // Delivery details
    expectedDeliveryDate: {
      type: Date,
      required: true,
    },
    deliveryAddress: {
      type: String,
      trim: true,
    },

    // Transport
    modeOfTransport: {
      type: String,
      enum: ['road', 'rail', 'air', 'sea', 'courier', 'other'],
      // Not chosen yet on a draft ("" from the form) = none: it is required only to send (submit checks it)
      set: (v) => (v === '' || v === null ? undefined : v),
    },

    // Terms
    paymentTerms: {
      type: String,
      trim: true,
      default: 'net_30',
    },
    termsAndConditions: {
      type: String,
      trim: true,
    },
    specialInstructions: {
      type: String,
      trim: true,
    },

    // Authorized signatory
    authorizedSignatory: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      // "Not chosen" arrives as "" from the form; it is no signatory, not an id that fails to cast
      set: (v) => (v === '' ? null : v),
    },

    // PO Validity (in days)
    poValidity: {
      type: Number,
      default: 30,
    },

    // Workflow Status
    poStatus: {
      type: String,
      enum: [
        'draft',
        'pending_approval',
        'approved',
        'sent_to_vendor',
        'acknowledged',
        'supplier_rejected',
        'partially_received',
        'received',
        'closed',
        'cancelled',
      ],
      default: 'draft',
    },

    // Approval logic
    requiresApproval: {
      type: Boolean,
      default: false,
    },
    approvalThreshold: {
      type: Number,
    },
    // Why it needs approval besides the value (e.g. a re-order dearer than the rejected PO)
    approvalReason: {
      type: String,
      trim: true,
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

    // Vendor communication
    sentToVendorAt: {
      type: Date,
    },
    // How the PO reached the supplier, and the email delivery
    sentVia: { type: String, enum: ['email', 'manual', 'whatsapp', 'both', null] },
    // WhatsApp delivery of the PO
    waTo: { type: String, trim: true },
    waStatus: { type: String, enum: ['not_sent', 'sending', 'sent', 'delivered', 'read', 'failed', null], default: 'not_sent' },
    waMessageId: { type: String, trim: true },
    waError: { type: String, trim: true },
    waSentAt: { type: Date },
    waDeliveredAt: { type: Date },
    waReadAt: { type: Date },
    waCount: { type: Number, default: 0 },
    emailTo: { type: String, trim: true },
    // Copied on the PO email besides the supplier (typed in the send popup; reused by "Email PO again")
    emailCc: [{ type: String, trim: true, lowercase: true }],
    emailStatus: { type: String, enum: ['not_sent', 'sending', 'sent', 'failed', null], default: 'not_sent' },
    emailError: { type: String, trim: true },
    emailSentAt: { type: Date },
    emailCount: { type: Number, default: 0 },
    // Name the PO email was signed with when this version was first emailed ("Email PO again" signs the same way,
    // even if the buyer's name changes in the user master later)
    sentByName: { type: String, trim: true },
    // Supplier opened the PO page
    supplierFirstViewedAt: { type: Date },
    supplierLastViewedAt: { type: Date },
    supplierViewCount: { type: Number, default: 0 },
    // Supplier's answer on the PO page
    supplierResponse: {
      status: { type: String, enum: ['pending', 'confirmed', 'declined'], default: 'pending' },
      at: { type: Date },
      byName: { type: String, trim: true },
      reason: { type: String, trim: true },
      remarks: { type: String, trim: true },
      // supplier_link: the supplier confirmed on its page; buyer: a buyer recorded it (e.g. confirmed by phone)
      via: { type: String, enum: ['supplier_link', 'buyer'] },
      recordedBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User' },
    },
    // Delivery date the supplier committed to when confirming
    confirmedDeliveryDate: { type: Date },
    // Supplier communication (emails, link opened, confirm / decline), shown in Activity
    communicationLog: [
      {
        type: {
          type: String,
          enum: [
            'email_sent', 'email_failed', 'manual_sent', 'link_opened', 'confirmed', 'declined', 'cancel_email_sent',
            'cancel_email_failed', 'link_regenerated', 'revision_started', 'revision_discarded', 'reopened',
            'whatsapp_sent', 'whatsapp_failed', 'whatsapp_read', 'whatsapp_reply',
            'hold_notice_sent', 'hold_notice_failed',
            'delivery_reminder_sent', 'delivery_reminder_failed', 'delivery_reminder_noted',
          ],
          required: true,
        },
        by: { type: mongoose.Schema.Types.ObjectId, ref: 'User' },
        byName: { type: String, trim: true },
        detail: { type: String, trim: true },
        at: { type: Date, default: Date.now },
      },
    ],
    vendorAcknowledgedAt: {
      type: Date,
    },

    // ---- Hold (e.g. the client's payment is pending) ----
    // A held PO keeps its status but is not submitted, approved, sent or received against until it is resumed. The
    // reason stays internal; a supplier that has the order is told it is on hold (and reminded) and when it resumes.
    hold: {
      active: { type: Boolean, default: false },
      reason: { type: String, trim: true, maxlength: 500 },
      by: { type: mongoose.Schema.Types.ObjectId, ref: 'User' },
      at: { type: Date },
      // Reminders to the supplier while it stays on hold (services/poHoldReminders.js)
      remindedAt: { type: Date },
      reminders: { type: Number, default: 0 },
    },
    holdHistory: [
      {
        // ended: the order finished (received / closed / cancelled) while on hold
        action: { type: String, enum: ['held', 'resumed', 'ended'], required: true },
        reason: { type: String, trim: true },
        by: { type: mongoose.Schema.Types.ObjectId, ref: 'User' },
        at: { type: Date, default: Date.now },
      },
    ],

    // ---- Revisions (change orders) ----
    // 0 = the original order; each revision is sent to the supplier again and replaces the earlier version
    revision: { type: Number, default: 0 },
    revisionReason: { type: String, trim: true },
    revisedAt: { type: Date },
    revisedBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User' },
    // Earlier versions exactly as they were sent, newest last (restored by "Discard revision")
    revisions: [
      {
        revision: { type: Number, required: true },
        snapshot: { type: mongoose.Schema.Types.Mixed, required: true },
        totalAmount: { type: Number },
        sentToVendorAt: { type: Date },
        supplierResponse: { status: String, at: Date, byName: String, reason: String },
        // Why it was replaced, by whom, when
        replacedReason: { type: String, trim: true },
        replacedBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User' },
        replacedAt: { type: Date },
      },
    ],
    vendorReferenceNo: {
      type: String,
      trim: true,
    },

    // Cancellation
    cancelledBy: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
    },
    cancelledAt: {
      type: Date,
    },
    cancellationReason: {
      type: String,
      trim: true,
    },
    // Linked GRNs
    grns: [
      {
        type: mongoose.Schema.Types.ObjectId,
        ref: 'GRN',
      },
    ],
    // Internal: bumped inside the GRN create / edit transaction so GRNs for one PO are checked one at a time
    // (same idea as the MR's rfqLock)
    grnLock: {
      type: Number,
      default: 0,
      select: false,
    },

    // General remarks
    remarks: {
      type: String,
      trim: true,
    },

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
purchaseOrderSchema.add(lifecycleFields('PurchaseOrder'));
purchaseOrderSchema.index({ status: 1, docstatus: 1 });

// Indexes for faster queries
purchaseOrderSchema.index({ poStatus: 1, expectedDeliveryDate: 1 });
purchaseOrderSchema.index({ supplier: 1, createdAt: -1 });
purchaseOrderSchema.index({ linkedRfq: 1 });
purchaseOrderSchema.index({ materialRequisition: 1 });
// The list of MRs follows the document's MR and its lines' sources (see services/mrLinks.js)
purchaseOrderSchema.pre('validate', function (next) {
  const { header, ids } = require('../services/mrLinks').mrsFromLines(this);
  if (header && String(this.materialRequisition?._id || this.materialRequisition || '') !== header) this.materialRequisition = header;
  this.materialRequisitions = ids;
  next();
});
purchaseOrderSchema.index({ materialRequisitions: 1 });

purchaseOrderSchema.index({ status: 1, poStatus: 1 });
// List pages: active records, latest change first
purchaseOrderSchema.index({ status: 1, updatedAt: -1 });
// Hold reminders (hourly): only the POs on hold are indexed
purchaseOrderSchema.index({ 'hold.active': 1, 'hold.remindedAt': 1 }, { partialFilterExpression: { 'hold.active': true } });

// Pre-save hook to calculate totals and pending quantities
// A hold ends with the order: a PO received, closed or cancelled while on hold is no longer on hold (nothing is
// left to resume, and no "go ahead" may be sent for it). Every path that finishes a PO saves it through here.
purchaseOrderSchema.pre('save', function (next) {
  if (this.hold?.active && ['received', 'closed', 'cancelled'].includes(this.poStatus)) {
    this.hold.active = false;
    this.holdHistory.push({ action: 'ended', reason: `Order ${this.poStatus}`, at: new Date() });
  }
  next();
});

purchaseOrderSchema.pre('save', function (next) {
  // Calculate pending quantities for items
  if (this.items && this.items.length > 0) {
    this.items.forEach((item) => {
      item.pendingQty = item.quantity - (item.receivedQty || 0) - (item.shortClosedQty || 0);
      if (item.pendingQty < 0) item.pendingQty = 0;
    });
  }
  next();
});

// Static method to generate PO number
purchaseOrderSchema.statics.generatePONumber = async function (session) {
  const Counter = require('../../../core/models').Counter;
  const year = new Date().getFullYear();
  const counterName = `purchase_order_${year}`;

  const counter = await Counter.findOneAndUpdate(
    { name: counterName },
    { $inc: { seq: 1 } },
    { new: true, upsert: true, session: txSession(session) }
  );

  const paddedSeq = String(counter.seq).padStart(4, '0');
  return `PO-${year}-${paddedSeq}`;
};

// Virtual to check if fully received
purchaseOrderSchema.virtual('isFullyReceived').get(function () {
  if (!this.items || this.items.length === 0) return false;
  return this.items.every((item) => (item.receivedQty || 0) + (item.shortClosedQty || 0) >= item.quantity);
});

// Virtual to check if partially received
purchaseOrderSchema.virtual('isPartiallyReceived').get(function () {
  if (!this.items || this.items.length === 0) return false;
  const hasAnyReceived = this.items.some((item) => (item.receivedQty || 0) > 0);
  const notFullyReceived = this.items.some((item) => (item.receivedQty || 0) + (item.shortClosedQty || 0) < item.quantity);
  return hasAnyReceived && notFullyReceived;
});

// Calculate total received value
purchaseOrderSchema.virtual('receivedValue').get(function () {
  if (!this.items || this.items.length === 0) return 0;
  return this.items.reduce((sum, item) => {
    return sum + (item.receivedQty || 0) * (item.rate || 0);
  }, 0);
});

// Ensure virtuals are included in JSON
/**
 * Line status is DERIVED (#24), never stored: open → partially_received → received, or closed_short when the rest
 * was closed short, cancelled with the PO. Next due date (#26): the first schedule date whose quantity is not in yet.
 */
const lineStatusOf = (po, line) => {
  if (po.poStatus === 'cancelled') return 'cancelled';
  const qty = Number(line.quantity) || 0;
  const received = Number(line.receivedQty) || 0;
  const closed = Number(line.shortClosedQty) || 0;
  if (qty > 0 && received + closed >= qty - 1e-9) return closed > 0 && received < qty - 1e-9 ? 'closed_short' : 'received';
  return received > 0 ? 'partially_received' : 'open';
};
const nextDueOf = (line) => {
  const schedule = [...(line.deliverySchedule || [])].filter((s) => s && s.date).sort((a, b) => new Date(a.date) - new Date(b.date));
  // Received goods and quantity closed short both cover the schedule: nothing is due for them any more
  let covered = (Number(line.receivedQty) || 0) + (Number(line.shortClosedQty) || 0);
  for (const s of schedule) {
    if (covered + 1e-9 < (Number(s.quantity) || 0)) return s.date;
    covered -= Number(s.quantity) || 0;
  }
  return null;
};
/**
 * Overdue (user decision 2026-10-24): a PO with the supplier (sent / confirmed / partly received, not on hold) whose
 * earliest due date of a line still open has passed, by India date. A line is due on its next schedule date (#26),
 * else on the PO's delivery date. { dueDate, daysLate } or null.
 */
const WITH_SUPPLIER = ['sent_to_vendor', 'acknowledged', 'partially_received'];
const IST_DAY = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata', year: 'numeric', month: '2-digit', day: '2-digit' });
const istDay = (v) => IST_DAY.format(new Date(v));
const dueOf = (po) => {
  let due = null;
  (po.items || []).forEach((line) => {
    if (!['open', 'partially_received'].includes(lineStatusOf(po, line))) return;
    const d = nextDueOf(line) || po.expectedDeliveryDate;
    if (d && (!due || new Date(d) < new Date(due))) due = d;
  });
  return due;
};
const overdueOf = (po, now = new Date()) => {
  if (!po || !WITH_SUPPLIER.includes(po.poStatus) || po.hold?.active) return null;
  const due = dueOf(po);
  if (!due) return null;
  const today = istDay(now);
  const dueDay = istDay(due);
  if (dueDay >= today) return null;
  return { dueDate: due, daysLate: Math.round((Date.parse(today) - Date.parse(dueDay)) / 864e5) };
};
purchaseOrderSchema.statics.lineStatusOf = lineStatusOf;
purchaseOrderSchema.statics.nextDueOf = nextDueOf;
purchaseOrderSchema.statics.overdueOf = overdueOf;
purchaseOrderSchema.statics.WITH_SUPPLIER = WITH_SUPPLIER;
const withLineFigures = (doc, ret) => {
  if (Array.isArray(ret.items)) {
    ret.items = ret.items.map((line) => (line && typeof line === 'object' ? { ...line, lineStatus: lineStatusOf(ret, line), nextDue: nextDueOf(line) } : line));
  }
  ret.overdue = overdueOf(ret);
  // The supplier's name as the PO has it (its own copy; the master for a PO made before the copy existed)
  ret.supplierName = supplierOf(ret).name || '';
  return ret;
};
purchaseOrderSchema.set('toJSON', { virtuals: true, transform: (doc, ret) => withLineFigures(doc, ret) });
purchaseOrderSchema.set('toObject', { virtuals: true });

// The communication log is a log of its own; keep it out of the change history
purchaseOrderSchema.plugin(auditPlugin, { modelName: 'PurchaseOrder', excludeFields: [
  'grnLock', 'communicationLog', 'supplierFirstViewedAt', 'supplierLastViewedAt', 'supplierViewCount', 'revisions',
  'waStatus', 'waMessageId', 'waError', 'waSentAt', 'waDeliveredAt', 'waReadAt', 'waCount', 'waTo',
] });

const PurchaseOrder = mongoose.model('PurchaseOrder', purchaseOrderSchema);

module.exports = PurchaseOrder;
