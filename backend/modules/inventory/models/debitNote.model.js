const mongoose = require('mongoose');
const { txSession } = require('../../../core/utils/txContext');
const auditPlugin = require('../../../utils/auditPlugin');
const { lifecycleFields } = require('../../../core/utils/docLifecycle');
const { supplierSnapshotDef, companySnapshotDef } = require('../services/partySnapshot');

/**
 * Debit Note Schema
 * Financial document to claim credit/refund from vendor for returned goods
 * Workflow: Draft → Sent → Accepted → Settled
 */
const debitNoteSchema = new mongoose.Schema(
  {
    // Auto-generated: DN-2024-0001
    debitNoteNumber: {
      type: String,
      required: true,
      unique: true,
      trim: true,
    },

    // Reference to Purchase Return
    purchaseReturn: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'PurchaseReturn',
      required: true,
    },

    // Amounts were worked out line by line (see the pre-save hook)
    computedTotals: { type: Boolean, default: false },
    // Supplier in another state: IGST (else CGST + SGST)
    isInterState: { type: Boolean, default: false },

    // Supplier the debit note is raised on
    supplier: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'Supplier',
    },
    // The supplier and our company as on the day the debit note was raised (name, GSTIN, address, email): shown,
    // printed and emailed from here, whatever the supplier master or the company settings say later
    supplierSnapshot: supplierSnapshotDef,
    companySnapshot: companySnapshotDef,
    // Older notes raised on a Vendor record
    vendor: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'Vendor',
    },

    // Reference documents (for easy lookup)
    purchaseOrder: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'PurchaseOrder',
    },
    grn: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'GRN',
    },

    // Debit Note Details
    debitNoteDate: {
      type: Date,
      required: true,
    },
    dueDate: {
      type: Date,
    },

    // Financial Type
    debitNoteType: {
      type: String,
      enum: ['goods_return', 'price_difference', 'quality_claim', 'shortage'],
      default: 'goods_return',
    },

    // Items (from Purchase Return)
    items: [
      {
        description: {
          type: String,
          required: true,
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
        hsnCode: {
          type: String,
          trim: true,
        },
        gstPercent: {
          type: Number,
          default: 18,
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
    debitNoteStatus: {
      type: String,
      enum: ['draft', 'sent', 'accepted', 'partially_settled', 'settled', 'disputed', 'cancelled'],
      default: 'draft',
    },

    // Communication Tracking
    sentToVendorAt: {
      type: Date,
    },
    sentToVendorBy: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
    },
    vendorAcknowledgedAt: {
      type: Date,
    },

    // Settlement Tracking
    settledAmount: {
      type: Number,
      default: 0,
    },
    pendingAmount: {
      type: Number,
      default: 0,
    },
    settledAgainst: {
      type: String,
      trim: true,
    },
    settledDate: {
      type: Date,
    },
    settlementRemarks: {
      type: String,
      trim: true,
    },
    settledBy: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
    },

    // Bank Settlement Details (if settled via bank)
    bankDetails: {
      bankName: { type: String, trim: true },
      accountNumber: { type: String, trim: true },
      transactionRef: { type: String, trim: true },
      transactionDate: { type: Date },
    },

    // Settlement History (for partial settlements)
    settlementHistory: [
      {
        amount: { type: Number, required: true },
        settledAgainst: { type: String, trim: true },
        settledDate: { type: Date, required: true },
        remarks: { type: String, trim: true },
        settledBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User' },
      },
    ],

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

    // Attachments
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
debitNoteSchema.add(lifecycleFields('DebitNote'));
debitNoteSchema.index({ status: 1, docstatus: 1 });

// Indexes for faster queries
debitNoteSchema.index({ debitNoteStatus: 1, debitNoteDate: -1 });
debitNoteSchema.index({ purchaseReturn: 1 });
// Exactly one live debit note per purchase return (#63): two users settling the same return at once cannot both win
debitNoteSchema.index(
  { purchaseReturn: 1, debitNoteType: 1 },
  { unique: true, partialFilterExpression: { purchaseReturn: { $exists: true }, status: 1, debitNoteStatus: { $in: ['draft', 'sent', 'accepted', 'partially_settled', 'settled', 'disputed'] } } }
);
debitNoteSchema.index({ vendor: 1, createdAt: -1 });
debitNoteSchema.index({ status: 1, debitNoteStatus: 1 });
// List pages: active records, latest change first
debitNoteSchema.index({ status: 1, updatedAt: -1 });
debitNoteSchema.index({ supplier: 1, createdAt: -1 });

// Pre-save hook to calculate amounts and pending
debitNoteSchema.pre('save', function (next) {
  // Notes raised from a purchase return carry exact amounts (PO rate after discount, its GST %, IGST/CGST+SGST)
  if (this.computedTotals) {
    this.pendingAmount = Math.round(((this.totalAmount || 0) - (this.settledAmount || 0)) * 100) / 100;
    return next();
  }
  // Older notes without exact amounts: priced by the GST engine (the same calculation as the PO), only when
  // new or its lines change (posted figures are never re-priced)
  if (this.items && this.items.length > 0 && (this.isNew || this.isModified('items'))) {
    const { priceTaxableLines } = require('../services/gstEngine');
    const isInterState = this.isInterState || this.items.some((item) => (item.igstAmount || 0) > 0);
    const money = priceTaxableLines(
      this.items.map((item) => ({ amount: (item.quantity || 0) * (item.rate || 0), gstPercent: item.gstPercent })),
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

  // Calculate pending amount
  this.pendingAmount = Math.round(((this.totalAmount || 0) - (this.settledAmount || 0)) * 100) / 100;

  next();
});

// Static method to generate debit note number
debitNoteSchema.statics.generateDebitNoteNumber = async function (session) {
  const Counter = require('../../../core/models').Counter;
  const year = new Date().getFullYear();
  const counterName = `debit_note_${year}`;

  const counter = await Counter.findOneAndUpdate(
    { name: counterName },
    { $inc: { seq: 1 } },
    { new: true, upsert: true, session: txSession(session) }
  );

  const paddedSeq = String(counter.seq).padStart(4, '0');
  return `DN-${year}-${paddedSeq}`;
};

// Virtual to check if fully settled
debitNoteSchema.virtual('isFullySettled').get(function () {
  return (this.settledAmount || 0) >= (this.totalAmount || 0);
});

// Virtual to check if partially settled
debitNoteSchema.virtual('isPartiallySettled').get(function () {
  const settled = this.settledAmount || 0;
  const total = this.totalAmount || 0;
  return settled > 0 && settled < total;
});

// Virtual for recovery percentage
debitNoteSchema.virtual('recoveryPercent').get(function () {
  if (!this.totalAmount || this.totalAmount === 0) return 0;
  return Math.round(((this.settledAmount || 0) / this.totalAmount) * 100);
});

// Ensure virtuals are included in JSON
debitNoteSchema.set('toJSON', { virtuals: true });
debitNoteSchema.set('toObject', { virtuals: true });

debitNoteSchema.plugin(auditPlugin, { modelName: 'DebitNote' });

const DebitNote = mongoose.model('DebitNote', debitNoteSchema);

module.exports = DebitNote;
