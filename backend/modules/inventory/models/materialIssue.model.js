const mongoose = require('mongoose');
const { txSession } = require('../../../core/utils/txContext');
const auditPlugin = require("../../../utils/auditPlugin");
const { lifecycleFields } = require('../../../core/utils/docLifecycle');

/**
 * Material Issue Schema
 * Issue materials from inventory to production/job cards
 * Workflow: Draft → Issued → (Partially Returned) → Returned/Cancelled
 */
const materialIssueSchema = new mongoose.Schema(
  {
    // Auto-generated: ISS-2024-0001
    issueNumber: {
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

    // Reference to Job Card (optional)
    jobCard: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'JobCardGenerate',
    },

    // Issue details
    issueDate: {
      type: Date,
      required: true,
    },
    issueType: {
      type: String,
      enum: ['full', 'partial'],
      default: 'full',
    },
    issuedTo: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      required: true,
    },
    operator: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
    },
    department: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'Department',
    },

    // Items issued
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
        // Films / packing / other lines have no master item, so no model either (null)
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
        // Quantities
        requestedQty: {
          type: Number,
          default: 0,
        },
        issuedQty: {
          type: Number,
          required: true,
          min: 0,
        },
        returnedQty: {
          type: Number,
          default: 0,
          min: 0,
        },
        consumedQty: {
          type: Number,
          default: 0,
          min: 0,
        },
        unit: {
          type: String,
          required: true,
          trim: true,
        },
        // Unit of measure (ERPNext model, #36 / B8): the line is in its own unit (usually the MR line's: Ream);
        // stock moves in the item's stock unit (Sheets). stockQty = issuedQty × conversionFactor. Lines saved
        // before these existed are in the stock unit (factor 1). Returns and job work quantities stay in `unit`;
        // stockAllocations are in the stock unit.
        conversionFactor: { type: Number, default: 1, min: 0 },
        stockUom: { type: String, trim: true },
        stockQty: { type: Number, min: 0 },
        // Stock reference
        inventoryStock: {
          type: mongoose.Schema.Types.ObjectId,
          ref: 'InventoryStock',
        },
        batchNumber: {
          type: String,
          trim: true,
        },
        fromLocation: {
          type: mongoose.Schema.Types.ObjectId,
          ref: 'InventoryLocation',
        },
        locationName: {
          type: String,
          trim: true,
        },
        // Costing
        rate: {
          type: Number,
          default: 0,
        },
        amount: {
          type: Number,
          default: 0,
        },
        // MR item reference (if from MR)
        mrItemIndex: {
          type: Number,
        },
        // _id of the MR line (the link used for matching; mrItemIndex is kept for issues made before it existed)
        mrItemId: {
          type: mongoose.Schema.Types.ObjectId,
        },
        remarks: {
          type: String,
          trim: true,
        },

        // ========== NEW FIELDS FOR JOB WORK TRACKING ==========
        // Track how much of this issued qty has been sent to job work
        // This is OPTIONAL - existing functionality continues to work
        sentToJobWorkQty: {
          type: Number,
          default: 0,
          min: 0,
        },
        // Track reservation status for job work flow
        reservationStatus: {
          type: String,
          enum: ['pending', 'reserved', 'partially_sent', 'fully_sent', 'returned'],
          default: 'pending',
        },
        // ========== END NEW FIELDS ==========

        // Where this line's quantity was actually taken from when the issue was confirmed (one entry per
        // stock lot). A return puts stock back into these same lots; their sum is what can be returned.
        stockAllocations: [
          {
            inventoryStock: {
              type: mongoose.Schema.Types.ObjectId,
              ref: 'InventoryStock',
              required: true,
            },
            quantity: {
              type: Number,
              required: true,
              min: 0,
            },
            returnedQty: {
              type: Number,
              default: 0,
              min: 0,
            },
            transaction: {
              type: mongoose.Schema.Types.ObjectId,
              ref: 'InventoryTransaction',
            },
            _id: false,
          },
        ],
      },
    ],

    // Financial summary
    totalAmount: {
      type: Number,
      default: 0,
    },

    // Issue status
    issueStatus: {
      type: String,
      enum: ['draft', 'issued', 'partially_returned', 'returned', 'cancelled'],
      default: 'draft',
    },

    // Issue confirmation
    issuedAt: {
      type: Date,
    },
    issuedBy: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
    },

    // Return tracking
    returns: [
      {
        returnDate: {
          type: Date,
          required: true,
        },
        itemIndex: {
          type: Number,
          required: true,
        },
        returnedQty: {
          type: Number,
          required: true,
          min: 0,
        },
        returnedBy: {
          type: mongoose.Schema.Types.ObjectId,
          ref: 'User',
          required: true,
        },
        // Where the goods went: usable stock, or quarantine (rejected at the machine)
        returnTo: { type: String, enum: ['stock', 'quarantine'], default: 'stock' },
        reason: {
          type: String,
          trim: true,
        },
        // Stock transaction created for return
        transactionId: {
          type: mongoose.Schema.Types.ObjectId,
          ref: 'InventoryTransaction',
        },
      },
    ],

    // Transaction references (created when issuing)
    inventoryTransactions: [
      {
        type: mongoose.Schema.Types.ObjectId,
        ref: 'InventoryTransaction',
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

    // The form's one id per "create" (double click / retry / two tabs): the same user + id returns the same issue
    clientRequestId: { type: String, trim: true, maxlength: 64 },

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
materialIssueSchema.add(lifecycleFields('MaterialIssue'));
materialIssueSchema.index({ status: 1, docstatus: 1 });

// Indexes for faster queries
materialIssueSchema.index({ issueStatus: 1, issueDate: -1 });
materialIssueSchema.index({ materialRequisition: 1 });
materialIssueSchema.index({ jobCard: 1 });
materialIssueSchema.index({ issuedTo: 1, createdAt: -1 });
materialIssueSchema.index({ status: 1, issueStatus: 1 });
// List pages: active records, latest change first
materialIssueSchema.index({ status: 1, updatedAt: -1 });
// One issue per form submission (partial: documents without a client id are not constrained)
materialIssueSchema.index({ createdBy: 1, clientRequestId: 1 }, { unique: true, partialFilterExpression: { clientRequestId: { $type: 'string' } } });

// Pre-save hook to calculate amounts and consumed qty
materialIssueSchema.pre('save', function (next) {
  if (this.items && this.items.length > 0) {
    let totalAmount = 0;

    this.items.forEach((item) => {
      // Calculate consumed qty
      item.consumedQty = (item.issuedQty || 0) - (item.returnedQty || 0);
      if (item.consumedQty < 0) item.consumedQty = 0;

      // Calculate amount: the rate is per stock unit, so on the stock quantity (issuedQty × conversionFactor, B8)
      item.amount = item.issuedQty * (Number(item.conversionFactor) > 0 ? Number(item.conversionFactor) : 1) * (item.rate || 0);
      totalAmount += item.amount;
    });

    this.totalAmount = totalAmount;
  }
  next();
});

// Static method to generate issue number
materialIssueSchema.statics.generateIssueNumber = async function (session) {
  const Counter = require('../../../core/models').Counter;
  const year = new Date().getFullYear();
  const counterName = `material_issue_${year}`;

  const counter = await Counter.findOneAndUpdate(
    { name: counterName },
    { $inc: { seq: 1 } },
    { new: true, upsert: true, session: txSession(session) }
  );

  const paddedSeq = String(counter.seq).padStart(4, '0');
  return `ISS-${year}-${paddedSeq}`;
};

// Virtual to check if fully returned
materialIssueSchema.virtual('isFullyReturned').get(function () {
  if (!this.items || this.items.length === 0) return false;
  return this.items.every((item) => (item.returnedQty || 0) >= (item.issuedQty || 0));
});

// Virtual to check if partially returned
materialIssueSchema.virtual('isPartiallyReturned').get(function () {
  if (!this.items || this.items.length === 0) return false;
  const hasAnyReturn = this.items.some((item) => (item.returnedQty || 0) > 0);
  const notFullyReturned = this.items.some(
    (item) => (item.returnedQty || 0) < (item.issuedQty || 0)
  );
  return hasAnyReturn && notFullyReturned;
});

// Virtual to get total issued qty
materialIssueSchema.virtual('totalIssuedQty').get(function () {
  if (!this.items || this.items.length === 0) return 0;
  return this.items.reduce((sum, item) => sum + (item.issuedQty || 0), 0);
});

// Virtual to get total returned qty
materialIssueSchema.virtual('totalReturnedQty').get(function () {
  if (!this.items || this.items.length === 0) return 0;
  return this.items.reduce((sum, item) => sum + (item.returnedQty || 0), 0);
});

// Ensure virtuals are included in JSON
materialIssueSchema.set('toJSON', { virtuals: true });
materialIssueSchema.set('toObject', { virtuals: true });

materialIssueSchema.plugin(auditPlugin, { modelName: 'MaterialIssue' });

const MaterialIssue = mongoose.model('MaterialIssue', materialIssueSchema);

module.exports = MaterialIssue;
