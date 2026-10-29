/**
 * Item–Supplier terms (#14): what one supplier sells one item in — minimum order quantity, pack size, lead time,
 * the supplier's own item code. PO lines for that supplier and item are checked against it.
 */
const mongoose = require('mongoose');

const itemSupplierSchema = new mongoose.Schema(
  {
    supplier: { type: mongoose.Schema.Types.ObjectId, ref: 'Supplier', required: true },
    itemType: { type: String, enum: ['paper', 'ink', 'films', 'packing', 'other'], default: 'other' },
    item: { type: mongoose.Schema.Types.ObjectId, refPath: 'itemModel' },
    itemModel: { type: String, enum: ['Paper', 'InkAndChemical', null] },
    itemName: { type: String, trim: true, required: true },
    supplierItemCode: { type: String, trim: true },
    // In this unit (converted to the line's unit through the item's stock unit when they differ)
    uom: { type: String, trim: true, required: true },
    moq: { type: Number, default: 0, min: 0 },
    packSize: { type: Number, default: 0, min: 0 },
    leadTimeDays: { type: Number, min: 0 },
    remarks: { type: String, trim: true },
    status: { type: Number, enum: [0, 1, 2], default: 1 },
    createdBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User' },
    updatedBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User' },
  },
  { timestamps: true }
);

// One live record per supplier + item (master item, else type + name)
itemSupplierSchema.index({ supplier: 1, item: 1 }, { unique: true, partialFilterExpression: { item: { $type: 'objectId' }, status: 1 } });
itemSupplierSchema.index({ supplier: 1, itemType: 1, itemName: 1 }, { unique: true, partialFilterExpression: { item: null, status: 1 } });

module.exports = mongoose.model('ItemSupplier', itemSupplierSchema);
