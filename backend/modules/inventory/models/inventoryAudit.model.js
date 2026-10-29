const mongoose = require('mongoose');
const { txSession } = require('../../../core/utils/txContext');
const Counter = require('../../../core/models').Counter;
const auditPlugin = require("../../../utils/auditPlugin");

/**
 * Inventory Audit Schema
 * For physical stock count and reconciliation
 */
const inventoryAuditSchema = new mongoose.Schema(
  {
    // Auto-generated: AUD-2024-0001
    auditNumber: {
      type: String,
      required: true,
      unique: true,
      trim: true,
    },

    // Audit title/description
    auditTitle: {
      type: String,
      required: true,
      trim: true,
    },

    // Audit date range
    auditDate: {
      type: Date,
      required: true,
      default: Date.now,
    },
    startDate: {
      type: Date,
    },
    endDate: {
      type: Date,
    },

    // Scope of audit
    auditType: {
      type: String,
      enum: ['full', 'partial', 'cycle', 'spot'],
      default: 'full',
    },

    // Location scope (if partial audit)
    locations: [
      {
        type: mongoose.Schema.Types.ObjectId,
        ref: 'InventoryLocation',
      },
    ],

    // Item type scope (if partial audit)
    itemTypes: [
      {
        type: String,
        enum: ['paper', 'ink', 'films', 'packing', 'other'],
      },
    ],

    // Audit team
    conductedBy: [
      {
        type: mongoose.Schema.Types.ObjectId,
        ref: 'User',
      },
    ],
    supervisedBy: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
    },

    // Audit items - the physical count data
    items: [
      {
        // Reference to inventory stock
        inventoryStock: {
          type: mongoose.Schema.Types.ObjectId,
          ref: 'InventoryStock',
          required: true,
        },

        // Denormalized item details
        itemType: {
          type: String,
        },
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

        // Location details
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

        // Unit
        unit: {
          type: String,
          required: true,
          trim: true,
        },

        // System quantity (at audit start)
        systemQty: {
          type: Number,
          required: true,
          default: 0,
        },

        // The book quantity of the row WHEN the count (and the recount) was entered (SAP freeze book / Odoo: the
        // count is compared with the stock at that moment). The adjustment posts counted − this, so a receipt or
        // issue after the count stays in stock. Null on counts entered before 2026-10-24 (adjusted against the
        // stock at generation instead).
        systemQtyAtCount: { type: Number, default: null },
        systemQtyAtRecount: { type: Number, default: null },

        // Physical count
        physicalQty: {
          type: Number,
          default: null, // null means not yet counted
        },

        // Variance
        variance: {
          type: Number,
          default: 0,
        }, // physicalQty - systemQty

        variancePercent: {
          type: Number,
          default: 0,
        },

        // Valuation
        rate: {
          type: Number,
          min: 0,
          default: 0,
        },
        systemValue: {
          type: Number,
          default: 0,
        },
        physicalValue: {
          type: Number,
          default: 0,
        },
        varianceValue: {
          type: Number,
          default: 0,
        },

        // Count status
        countStatus: {
          type: String,
          enum: ['pending', 'counted', 'recounted', 'verified'],
          default: 'pending',
        },

        // Count details
        countedBy: {
          type: mongoose.Schema.Types.ObjectId,
          ref: 'User',
        },
        countedAt: {
          type: Date,
        },

        // Recount (if variance is significant)
        recountQty: {
          type: Number,
        },
        recountedBy: {
          type: mongoose.Schema.Types.ObjectId,
          ref: 'User',
        },
        recountedAt: {
          type: Date,
        },

        // Remarks
        remarks: {
          type: String,
          trim: true,
        },

        // Adjustment reference (if created)
        adjustmentId: {
          type: mongoose.Schema.Types.ObjectId,
          ref: 'StockAdjustment',
        },
      },
    ],

    // Summary statistics
    summary: {
      totalItems: {
        type: Number,
        default: 0,
      },
      itemsCounted: {
        type: Number,
        default: 0,
      },
      itemsWithVariance: {
        type: Number,
        default: 0,
      },
      totalSystemValue: {
        type: Number,
        default: 0,
      },
      totalPhysicalValue: {
        type: Number,
        default: 0,
      },
      totalVarianceValue: {
        type: Number,
        default: 0,
      },
      positiveVarianceValue: {
        type: Number,
        default: 0,
      },
      negativeVarianceValue: {
        type: Number,
        default: 0,
      },
    },

    // Audit workflow status
    auditStatus: {
      type: String,
      enum: ['draft', 'in_progress', 'pending_review', 'completed', 'cancelled'],
      default: 'draft',
    },

    // Review details
    reviewedBy: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
    },
    reviewedAt: {
      type: Date,
    },
    reviewRemarks: {
      type: String,
      trim: true,
    },

    // Adjustment generation
    adjustmentsGenerated: {
      type: Boolean,
      default: false,
    },
    adjustmentIds: [
      {
        type: mongoose.Schema.Types.ObjectId,
        ref: 'StockAdjustment',
      },
    ],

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

// Indexes for efficient queries
inventoryAuditSchema.index({ auditStatus: 1, status: 1 });
inventoryAuditSchema.index({ auditDate: -1 });
inventoryAuditSchema.index({ auditType: 1 });
inventoryAuditSchema.index({ 'items.inventoryStock': 1 });
inventoryAuditSchema.index({ createdBy: 1 });

// Pre-save: Calculate variance and summary
inventoryAuditSchema.pre('save', function (next) {
  let totalItems = this.items.length;
  let itemsCounted = 0;
  let itemsWithVariance = 0;
  let totalSystemValue = 0;
  let totalPhysicalValue = 0;
  let totalVarianceValue = 0;
  let positiveVarianceValue = 0;
  let negativeVarianceValue = 0;

  this.items.forEach((item) => {
    // Calculate system value
    item.systemValue = (item.systemQty || 0) * (item.rate || 0);
    totalSystemValue += item.systemValue;

    // Calculate physical value and variance if counted
    if (item.physicalQty !== null && item.physicalQty !== undefined) {
      itemsCounted++;

      // Use recount qty if available
      const finalQty = item.recountQty !== null && item.recountQty !== undefined
        ? item.recountQty
        : item.physicalQty;

      // Against the book at the time of the count that is used (recount: its own), else the snapshot at start
      const recounted = item.recountQty !== null && item.recountQty !== undefined;
      const atCount = recounted && item.systemQtyAtRecount !== null && item.systemQtyAtRecount !== undefined
        ? item.systemQtyAtRecount
        : item.systemQtyAtCount;
      const bookQty = atCount !== null && atCount !== undefined ? atCount : (item.systemQty || 0);

      item.physicalValue = finalQty * (item.rate || 0);
      item.variance = Math.round((finalQty - bookQty) * 1e6) / 1e6;
      item.varianceValue = item.variance * (item.rate || 0);

      // Calculate variance percentage
      if (bookQty && bookQty !== 0) {
        item.variancePercent = ((item.variance / bookQty) * 100).toFixed(2);
      } else {
        item.variancePercent = item.variance !== 0 ? 100 : 0;
      }

      totalPhysicalValue += item.physicalValue;
      totalVarianceValue += item.varianceValue;

      if (item.variance !== 0) {
        itemsWithVariance++;
        if (item.varianceValue > 0) {
          positiveVarianceValue += item.varianceValue;
        } else {
          negativeVarianceValue += item.varianceValue;
        }
      }
    }
  });

  this.summary = {
    totalItems,
    itemsCounted,
    itemsWithVariance,
    totalSystemValue,
    totalPhysicalValue,
    totalVarianceValue,
    positiveVarianceValue,
    negativeVarianceValue,
  };

  next();
});

// Static method to generate audit number
inventoryAuditSchema.statics.generateAuditNumber = async function (session) {
  const year = new Date().getFullYear();
  const prefix = `AUD-${year}-`;

  const counter = await Counter.findOneAndUpdate(
    { name: `inventoryAudit_${year}` },
    { $inc: { seq: 1 } },
    { new: true, upsert: true, session: txSession(session) }
  );

  const sequenceNumber = String(counter.seq).padStart(4, '0');
  return `${prefix}${sequenceNumber}`;
};

// Virtual for completion percentage
inventoryAuditSchema.virtual('completionPercent').get(function () {
  // Safe when the audit was loaded without its summary
  if (!this.summary || !this.summary.totalItems) return 0;
  return ((this.summary.itemsCounted / this.summary.totalItems) * 100).toFixed(1);
});

// Ensure virtuals are included in JSON
inventoryAuditSchema.set('toJSON', { virtuals: true });
inventoryAuditSchema.set('toObject', { virtuals: true });

inventoryAuditSchema.plugin(auditPlugin, { modelName: 'InventoryAudit' });

// List pages: deleted rows filtered by status, newest edited first (ListingLayout sends sort=-updatedAt)
inventoryAuditSchema.index({ status: 1, updatedAt: -1 });

module.exports = mongoose.model('InventoryAudit', inventoryAuditSchema);
