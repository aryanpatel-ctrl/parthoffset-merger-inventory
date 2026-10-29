const mongoose = require('mongoose');

/**
 * Inventory Stock Schema
 * Represents current stock levels at specific locations
 * One record per item + location + batch combination
 */
const inventoryStockSchema = new mongoose.Schema(
  {
    // Item reference (polymorphic)
    itemType: {
      type: String,
      enum: ['paper', 'ink', 'films', 'packing', 'other'],
      required: true,
    },
    item: {
      type: mongoose.Schema.Types.ObjectId,
      refPath: 'itemModel',
    },
    itemModel: {
      type: String,
      enum: ['Paper', 'InkAndChemical'],
    },

    // Denormalized for faster queries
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

    // Location
    location: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'InventoryLocation',
    },
    locationName: {
      type: String,
      trim: true,
    },

    // Batch tracking
    batchNumber: {
      type: String,
      trim: true,
    },
    expiryDate: {
      type: Date,
    },

    // Stock quantities
    quantity: {
      type: Number,
      required: true,
      default: 0,
    },
    reservedQty: {
      type: Number,
      default: 0,
    },
    availableQty: {
      type: Number,
      default: 0,
    },

    // Unit
    unit: {
      type: String,
      required: true,
      trim: true,
    },

    // Valuation
    // The unit stock is kept in (same as unit; the item master's stockUom) and the batch's re-test date (#30, #36)
    stockUom: { type: String, trim: true },
    retestDate: { type: Date },
    rate: {
      type: Number,
      default: 0,
    },
    value: {
      type: Number,
      default: 0,
    },

    // Stock levels for alerts
    minLevel: {
      type: Number,
    },
    maxLevel: {
      type: Number,
    },
    reorderLevel: {
      type: Number,
    },

    // First receipt of the stock on hand (the lot's age, Stock Aging): set once by the stock ledger, never moved by
    // a return / top-up / transfer in; restarts only when a fresh receipt lands in an empty row
    firstInDate: {
      type: Date,
    },
    // Timestamps for last movement (the document's posting date)
    lastInDate: {
      type: Date,
    },
    lastOutDate: {
      type: Date,
    },

    // ========== NEW FIELDS FOR JOB WORK RESERVATION TRACKING ==========
    // Track reservations per job card (for job work flow)
    // This is OPTIONAL - existing functionality continues to work without it
    jobCardReservations: [
      {
        jobCard: {
          type: mongoose.Schema.Types.ObjectId,
          ref: 'JobCardGenerate',
        },
        materialIssue: {
          type: mongoose.Schema.Types.ObjectId,
          ref: 'MaterialIssue',
        },
        reservedQty: {
          type: Number,
          default: 0,
        },
        sentQty: {
          type: Number,
          default: 0,  // Qty already sent via Job Work Outward
        },
        reservedAt: {
          type: Date,
          default: Date.now,
        },
      },
    ],

    // Track stock at different locations (warehouse vs at vendor)
    // This is OPTIONAL - for enhanced tracking
    locationBreakdown: [
      {
        locationType: {
          type: String,
          enum: ['warehouse', 'production', 'at_vendor', 'in_transit'],
          default: 'warehouse',
        },
        location: {
          type: mongoose.Schema.Types.ObjectId,
          ref: 'InventoryLocation',
        },
        vendorId: {
          type: mongoose.Schema.Types.ObjectId,
          ref: 'Vendor',
        },
        vendorName: {
          type: String,
          trim: true,
        },
        quantity: {
          type: Number,
          default: 0,
        },
        challanRef: {
          type: mongoose.Schema.Types.ObjectId,
          ref: 'JobWorkChallan',
        },
      },
    ],
    // ========== END NEW FIELDS ==========

    // Soft delete pattern: 0=inactive, 1=active, 2=deleted
    status: {
      type: Number,
      required: true,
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

// Compound index for unique stock entry
// Includes itemName and itemType to handle cases where item ObjectId is null
inventoryStockSchema.index(
  { item: 1, location: 1, batchNumber: 1 },
  { unique: true, partialFilterExpression: { item: { $type: 'objectId' }, status: 1 }, name: 'item_location_batch_live_unique' }
);
inventoryStockSchema.index(
  {
    item: 1,
    itemName: 1,
    itemType: 1,
    location: 1,
    batchNumber: 1,
  },
  // Live rows only (S12): a soft-deleted row must not block the same item + bin + batch from being received again
  { unique: true, partialFilterExpression: { status: 1 }, name: 'item_itemName_itemType_location_batchNumber_live_unique' }
);

// Other indexes for faster queries
inventoryStockSchema.index({ itemType: 1, status: 1 });
inventoryStockSchema.index({ location: 1, status: 1 });
inventoryStockSchema.index({ itemName: 'text', itemCode: 'text' });
inventoryStockSchema.index({ quantity: 1, minLevel: 1 }); // For low stock alerts

// Pre-save hook to calculate availableQty and value
inventoryStockSchema.pre('save', function (next) {
  // Calculate available quantity
  this.availableQty = Math.max(0, this.quantity - this.reservedQty);

  // Calculate value
  this.value = this.quantity * (this.rate || 0);

  next();
});

// Virtual for checking if low stock
inventoryStockSchema.virtual('isLowStock').get(function () {
  if (this.minLevel && this.quantity <= this.minLevel) {
    return true;
  }
  return false;
});

// Virtual for checking if needs reorder
inventoryStockSchema.virtual('needsReorder').get(function () {
  if (this.reorderLevel && this.quantity <= this.reorderLevel) {
    return true;
  }
  return false;
});

// ========== NEW METHOD FOR JOB WORK ==========
// Get available qty for job work from a specific job card's reservation
inventoryStockSchema.methods.getAvailableForJobWork = function(jobCardId) {
  if (!this.jobCardReservations || this.jobCardReservations.length === 0) {
    return 0;
  }
  const reservation = this.jobCardReservations.find(
    r => r.jobCard && r.jobCard.toString() === jobCardId.toString()
  );
  if (!reservation) return 0;
  return Math.max(0, (reservation.reservedQty || 0) - (reservation.sentQty || 0));
};
// ========== END NEW METHOD ==========

// Ensure virtuals are included in JSON
inventoryStockSchema.set('toJSON', { virtuals: true });
inventoryStockSchema.set('toObject', { virtuals: true });

// No audit plugin: the stock ledger (InventoryTransaction) is the audit trail for stock, and auditing
// every stock write doubled the database work of each receipt / issue

const InventoryStock = mongoose.model('InventoryStock', inventoryStockSchema);

module.exports = InventoryStock;
