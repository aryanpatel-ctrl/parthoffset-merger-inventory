const mongoose = require('mongoose');
const auditPlugin = require("../../../utils/auditPlugin");
const { lifecycleFields } = require('../../../core/utils/docLifecycle');

/**
 * Job Work Challan Schema
 * Track materials sent to/received from external vendors for processing
 * Types: Outward (send to vendor) and Inward (receive from vendor)
 */
const jobWorkChallanSchema = new mongoose.Schema(
  {
    // Auto-generated: JWO-2024-0001 (outward) or JWI-2024-0001 (inward)
    challanNumber: {
      type: String,
      required: true,
      unique: true,
      trim: true,
    },

    // Type: outward (send to vendor) or inward (receive from vendor)
    challanType: {
      type: String,
      enum: ['outward', 'inward'],
      required: true,
    },

    // For inward: reference to outward challan
    outwardChallanRef: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'JobWorkChallan',
    },

    // Reference to Job Card (optional)
    jobCard: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'JobCardGenerate',
    },

    // Reference to Material Issue (for tracking source of items)
    // NEW FIELD - OPTIONAL - existing functionality continues to work
    materialIssue: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'MaterialIssue',
    },

    // Vendor doing the job work
    vendor: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'Vendor',
      required: true,
    },

    // Process being done
    process: {
      type: String,
      required: true,
      trim: true,
    },
    processType: {
      type: String,
      enum: ['lamination', 'die_cutting', 'foil_stamping', 'embossing', 'uv_coating', 'binding', 'varnishing', 'other'],
    },
    processDescription: {
      type: String,
      trim: true,
    },
    wastagePercent: {
      type: Number,
      default: 0,
      min: 0,
      max: 100,
    },

    // Dates
    challanDate: {
      type: Date,
      required: true,
    },
    expectedReturnDate: {
      type: Date,
    },
    actualReturnDate: {
      type: Date,
    },

    // Items
    items: [
      {
        itemType: {
          type: String,
          enum: ['paper', 'ink', 'films', 'packing', 'other'],
          default: 'other',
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
        batchNumber: {
          type: String,
          trim: true,
        },
        // For outward
        sentQty: {
          type: Number,
          default: 0,
          min: 0,
        },
        // For inward
        receivedQty: {
          type: Number,
          default: 0,
          min: 0,
        },
        goodQty: {
          type: Number,
          default: 0,
          min: 0,
        },
        rejectedQty: {
          type: Number,
          default: 0,
          min: 0,
        },
        shortageQty: {
          type: Number,
          default: 0,
          min: 0,
        },
        unit: {
          type: String,
          required: true,
          trim: true,
        },
        // Stock reference (for tracking)
        inventoryStock: {
          type: mongoose.Schema.Types.ObjectId,
          ref: 'InventoryStock',
        },
        // Location
        fromLocation: {
          type: mongoose.Schema.Types.ObjectId,
          ref: 'InventoryLocation',
        },
        toLocation: {
          type: mongoose.Schema.Types.ObjectId,
          ref: 'InventoryLocation',
        },
        // Rate for costing (optional)
        rate: {
          type: Number,
          default: 0,
        },
        amount: {
          type: Number,
          default: 0,
        },
        remarks: {
          type: String,
          trim: true,
        },

        // ========== NEW FIELDS FOR MATERIAL ISSUE LINKING ==========
        // Link to material issue for tracking available qty
        // This is OPTIONAL - existing functionality continues to work
        materialIssueRef: {
          type: mongoose.Schema.Types.ObjectId,
          ref: 'MaterialIssue',
        },
        materialIssueItemIndex: {
          type: Number,  // Index of item in material issue items array
        },
        // Auto-calculated wastage fields (for inward challans)
        wastageQty: {
          type: Number,
          default: 0,
          min: 0,
        },
        wastagePercent: {
          type: Number,
          default: 0,
          min: 0,
        },
        wastageReason: {
          type: String,
          enum: ['process_loss', 'rejection', 'shortage', 'damage', 'other', null],
        },
        // ========== END NEW FIELDS ==========
      },
    ],

    // Financial (optional - for costing)
    totalAmount: {
      type: Number,
      default: 0,
    },
    jobWorkCharges: {
      type: Number,
      default: 0,
    },

    // ========== NEW FIELDS FOR WASTAGE TRACKING (Inward only) ==========
    // These are OPTIONAL - auto-calculated on receive
    totalWastageQty: {
      type: Number,
      default: 0,
    },
    totalShortageQty: {
      type: Number,
      default: 0,
    },
    overallWastagePercent: {
      type: Number,
      default: 0,
    },
    // ========== END NEW FIELDS ==========

    // Status
    challanStatus: {
      type: String,
      enum: ['draft', 'sent', 'acknowledged', 'in_process', 'ready', 'received', 'closed', 'cancelled'],
      default: 'draft',
    },

    // Outward specific
    sentAt: {
      type: Date,
    },
    sentBy: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
    },
    vendorAcknowledgedAt: {
      type: Date,
    },

    // Inward specific
    receivedAt: {
      type: Date,
    },
    receivedBy: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
    },
    closedAt: {
      type: Date,
    },
    closedBy: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
    },

    // Linked inward challans (for outward)
    inwardChallans: [
      {
        type: mongoose.Schema.Types.ObjectId,
        ref: 'JobWorkChallan',
      },
    ],

    // Transaction references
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
jobWorkChallanSchema.add(lifecycleFields('JobWorkChallan'));
jobWorkChallanSchema.index({ status: 1, docstatus: 1 });

// Indexes for faster queries
jobWorkChallanSchema.index({ challanType: 1, challanStatus: 1 });
jobWorkChallanSchema.index({ vendor: 1, createdAt: -1 });
jobWorkChallanSchema.index({ jobCard: 1 });
jobWorkChallanSchema.index({ outwardChallanRef: 1 });
jobWorkChallanSchema.index({ status: 1, challanStatus: 1 });

// Pre-save hook to calculate amounts
jobWorkChallanSchema.pre('save', function (next) {
  if (this.items && this.items.length > 0) {
    let totalAmount = 0;

    this.items.forEach((item) => {
      // Calculate shortage for inward
      if (this.challanType === 'inward' && item.sentQty) {
        item.shortageQty = item.sentQty - (item.receivedQty || 0);
        if (item.shortageQty < 0) item.shortageQty = 0;
      }

      // Calculate amount
      const qty = this.challanType === 'outward' ? item.sentQty : item.goodQty;
      item.amount = (qty || 0) * (item.rate || 0);
      totalAmount += item.amount;
    });

    this.totalAmount = totalAmount;
  }
  next();
});

// Static method to generate challan number
jobWorkChallanSchema.statics.generateChallanNumber = async function (challanType) {
  const Counter = require('../../../core/models').Counter;
  const year = new Date().getFullYear();
  const prefix = challanType === 'outward' ? 'JWO' : 'JWI';
  const counterName = `job_work_${challanType}_${year}`;

  const counter = await Counter.findOneAndUpdate(
    { name: counterName },
    { $inc: { seq: 1 } },
    { new: true, upsert: true }
  );

  const paddedSeq = String(counter.seq).padStart(4, '0');
  return `${prefix}-${year}-${paddedSeq}`;
};

// Virtual to check if fully received (for outward)
jobWorkChallanSchema.virtual('isFullyReceived').get(function () {
  if (this.challanType !== 'outward') return false;
  if (!this.items || this.items.length === 0) return false;
  // Check if all sent qty is received via inward challans
  return this.items.every((item) => {
    const totalReceived = (item.receivedQty || 0);
    return totalReceived >= (item.sentQty || 0);
  });
});

// Virtual to get total sent qty
jobWorkChallanSchema.virtual('totalSentQty').get(function () {
  if (!this.items || this.items.length === 0) return 0;
  return this.items.reduce((sum, item) => sum + (item.sentQty || 0), 0);
});

// Virtual to get total received qty
jobWorkChallanSchema.virtual('totalReceivedQty').get(function () {
  if (!this.items || this.items.length === 0) return 0;
  return this.items.reduce((sum, item) => sum + (item.receivedQty || 0), 0);
});

// Virtual to get total good qty
jobWorkChallanSchema.virtual('totalGoodQty').get(function () {
  if (!this.items || this.items.length === 0) return 0;
  return this.items.reduce((sum, item) => sum + (item.goodQty || 0), 0);
});

// Virtual to get total rejected qty
jobWorkChallanSchema.virtual('totalRejectedQty').get(function () {
  if (!this.items || this.items.length === 0) return 0;
  return this.items.reduce((sum, item) => sum + (item.rejectedQty || 0), 0);
});

// Ensure virtuals are included in JSON
jobWorkChallanSchema.set('toJSON', { virtuals: true });
jobWorkChallanSchema.set('toObject', { virtuals: true });

jobWorkChallanSchema.plugin(auditPlugin, { modelName: 'JobWorkChallan' });

// List pages: deleted rows filtered by status, newest edited first (ListingLayout sends sort=-updatedAt)
jobWorkChallanSchema.index({ status: 1, updatedAt: -1 });

const JobWorkChallan = mongoose.model('JobWorkChallan', jobWorkChallanSchema);

module.exports = JobWorkChallan;
