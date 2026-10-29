const mongoose = require('mongoose');
const { txSession } = require('../../../core/utils/txContext');
const Counter = require('../../../core/models').Counter;
const auditPlugin = require("../../../utils/auditPlugin");
const { lifecycleFields } = require('../../../core/utils/docLifecycle');

/**
 * Stock Adjustment Schema
 * For manual inventory adjustments (+/-) with approval workflow
 */
const stockAdjustmentSchema = new mongoose.Schema(
  {
    // Auto-generated: ADJ-2024-0001
    adjustmentNumber: {
      type: String,
      required: true,
      unique: true,
      trim: true,
    },

    // Adjustment date
    adjustmentDate: {
      type: Date,
      required: true,
      default: Date.now,
    },

    // Adjustment type (user-selected)
    adjustmentType: {
      type: String,
      enum: ['increase', 'decrease', 'write_off', 'correction', 'opening', 'audit'],
      default: 'correction',
    },

    // Reason for adjustment
    reasonCode: {
      type: String,
      enum: ['damaged', 'lost', 'found', 'expired', 'correction', 'opening', 'transfer', 'audit', 'other'],
      required: true,
    },

    // Detailed reason description
    reasonDescription: {
      type: String,
      trim: true,
    },

    // Reference to audit (if adjustment from audit)
    inventoryAudit: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'InventoryAudit',
    },

    // Items being adjusted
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

        // Denormalized item details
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

        // Reference to inventory stock record
        inventoryStock: {
          type: mongoose.Schema.Types.ObjectId,
          ref: 'InventoryStock',
        },

        // Location
        location: {
          type: mongoose.Schema.Types.ObjectId,
          ref: 'InventoryLocation',
        },
        locationName: {
          type: String,
          trim: true,
        },

        // Batch details
        batchNumber: {
          type: String,
          trim: true,
        },

        // Quantities
        // On open GRNs, not posted yet (#62): shown to the counter, not part of the delta
        pendingReceiptQty: { type: Number, default: 0 },
        systemQty: {
          type: Number,
          default: 0,
        },
        adjustmentQty: {
          type: Number,
          required: true,
        }, // Positive for increase, Negative for decrease
        newQty: {
          type: Number,
        }, // systemQty + adjustmentQty

        // Unit
        unit: {
          type: String,
          required: true,
          trim: true,
        },

        // Valuation
        rate: {
          type: Number,
          min: 0,
          default: 0,
        },
        value: {
          type: Number,
          default: 0,
        }, // |adjustmentQty| * rate

        // Item-level remarks
        remarks: {
          type: String,
          trim: true,
        },

        // Transaction reference (after posting)
        transactionId: {
          type: mongoose.Schema.Types.ObjectId,
          ref: 'InventoryTransaction',
        },
      },
    ],

    // Total adjustment value (sum of all items)
    totalValue: {
      type: Number,
      default: 0,
    },

    // Workflow status
    adjustmentStatus: {
      type: String,
      enum: ['draft', 'pending_approval', 'approved', 'rejected', 'posted', 'cancelled'],
      default: 'draft',
    },

    // Approval workflow
    requiresApproval: {
      type: Boolean,
      default: false,
    },
    approvalThreshold: {
      type: Number,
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

    // Posting details
    postedToInventory: {
      type: Boolean,
      default: false,
    },
    postedAt: {
      type: Date,
    },
    postedBy: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
    },

    // General remarks
    remarks: {
      type: String,
      trim: true,
    },

    // Soft delete (0=inactive, 1=active, 2=deleted)
    status: {
      type: Number,
      default: 1,
      enum: [0, 1, 2],
    },

    // Audit trail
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
stockAdjustmentSchema.add(lifecycleFields('StockAdjustment'));
stockAdjustmentSchema.index({ status: 1, docstatus: 1 });

// Indexes for efficient queries
stockAdjustmentSchema.index({ adjustmentStatus: 1, status: 1 });
stockAdjustmentSchema.index({ adjustmentDate: -1 });
stockAdjustmentSchema.index({ reasonCode: 1 });
stockAdjustmentSchema.index({ inventoryAudit: 1 });
stockAdjustmentSchema.index({ createdBy: 1 });

// Pre-save: Calculate newQty and value for each item
stockAdjustmentSchema.pre('save', function (next) {
  let totalValue = 0;

  this.items.forEach((item) => {
    // A posted line (it has its ledger row) keeps the figures the ledger posted: postToInventory writes the stock
    // before / after, the rate and the value of that row. Only a draft's estimate is worked out here
    if (!item.transactionId) {
      // Calculate new quantity
      item.newQty = (item.systemQty || 0) + item.adjustmentQty;

      // Calculate value (absolute value of adjustment)
      item.value = Math.abs(item.adjustmentQty) * (item.rate || 0);
    }
    totalValue += item.value || 0;
  });

  this.totalValue = totalValue;
  next();
});

// Static method to generate adjustment number
stockAdjustmentSchema.statics.generateAdjustmentNumber = async function (session) {
  const year = new Date().getFullYear();
  const prefix = `ADJ-${year}-`;

  const counter = await Counter.findOneAndUpdate(
    { name: `stockAdjustment_${year}` },
    { $inc: { seq: 1 } },
    { new: true, upsert: true, session: txSession(session) }
  );

  const sequenceNumber = String(counter.seq).padStart(4, '0');
  return `${prefix}${sequenceNumber}`;
};

// Virtual for calculated adjustment direction (based on items)
stockAdjustmentSchema.virtual('calculatedDirection').get(function () {
  const hasIncrease = this.items.some((item) => item.adjustmentQty > 0);
  const hasDecrease = this.items.some((item) => item.adjustmentQty < 0);

  if (hasIncrease && hasDecrease) return 'mixed';
  if (hasIncrease) return 'increase';
  if (hasDecrease) return 'decrease';
  return 'none';
});

// Ensure virtuals are included in JSON
stockAdjustmentSchema.set('toJSON', { virtuals: true });
stockAdjustmentSchema.set('toObject', { virtuals: true });

stockAdjustmentSchema.plugin(auditPlugin, { modelName: 'StockAdjustment' });

// List pages: deleted rows filtered by status, newest edited first (ListingLayout sends sort=-updatedAt)
stockAdjustmentSchema.index({ status: 1, updatedAt: -1 });

module.exports = mongoose.model('StockAdjustment', stockAdjustmentSchema);
