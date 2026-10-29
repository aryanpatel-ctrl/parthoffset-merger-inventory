const mongoose = require('mongoose');
const auditPlugin = require("../../../utils/auditPlugin");

/**
 * Inventory Location Schema
 * Represents warehouse/shelf/bin locations for inventory storage
 */
const inventoryLocationSchema = new mongoose.Schema(
  {
    // Location code: LOC-001
    locationCode: {
      type: String,
      required: true,
      unique: true,
      trim: true,
    },

    // Hierarchy
    warehouse: {
      type: String,
      required: true,
      trim: true,
    },
    zone: {
      type: String,
      trim: true,
    },
    rack: {
      type: String,
      trim: true,
    },
    shelf: {
      type: String,
      trim: true,
    },
    bin: {
      type: String,
      trim: true,
    },

    // Full name (auto-generated): "Main Store - A-3-Top"
    // What the place is for (#58 / 2b): goods in quarantine are in stock but never available
    locationType: { type: String, enum: ['warehouse', 'receiving', 'quarantine', 'production', 'at_vendor', 'in_transit', 'scrap'], default: 'warehouse' },
    fullName: {
      type: String,
      required: true,
      trim: true,
    },

    // Capacity
    capacity: {
      type: Number,
    },
    capacityUnit: {
      type: String,
      trim: true,
    },

    // What can be stored here
    allowedItemTypes: [{
      type: String,
      enum: ['paper', 'ink', 'films', 'packing', 'other'],
    }],

    // Is this location active?
    isActive: {
      type: Boolean,
      default: true,
    },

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

// Index for faster queries
inventoryLocationSchema.index({ warehouse: 1, zone: 1, rack: 1 });
inventoryLocationSchema.index({ status: 1 });

// Pre-save hook to generate fullName
inventoryLocationSchema.pre('save', function (next) {
  if (this.isModified('warehouse') || this.isModified('zone') || this.isModified('rack') || this.isModified('shelf') || this.isModified('bin')) {
    const parts = [this.warehouse];
    if (this.zone) parts.push(this.zone);
    if (this.rack) parts.push(this.rack);
    if (this.shelf) parts.push(this.shelf);
    if (this.bin) parts.push(this.bin);
    this.fullName = parts.join(' - ');
  }
  next();
});

inventoryLocationSchema.plugin(auditPlugin, { modelName: 'InventoryLocation' });

// List pages: deleted rows filtered by status, newest edited first (ListingLayout sends sort=-updatedAt)
inventoryLocationSchema.index({ status: 1, updatedAt: -1 });

const InventoryLocation = mongoose.model('InventoryLocation', inventoryLocationSchema);

module.exports = InventoryLocation;
