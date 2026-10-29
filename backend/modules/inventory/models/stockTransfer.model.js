/**
 * Stock Transfer (#58, 2b): goods move between bins without changing stock — putaway from the receiving bin, a
 * plain transfer, a release from quarantine, or a scrap (out only). Submitting posts the ledger movements; a
 * submitted transfer is cancelled by reversal, never edited.
 */
const mongoose = require('mongoose');
const { txSession } = require('../../../core/utils/txContext');
const Counter = require('../../../core/models').Counter;

const stockTransferSchema = new mongoose.Schema(
  {
    transferNumber: { type: String, required: true, unique: true, trim: true },
    purpose: { type: String, enum: ['putaway', 'transfer', 'release_from_quarantine', 'scrap'], required: true, default: 'transfer' },
    fromLocation: { type: mongoose.Schema.Types.ObjectId, ref: 'InventoryLocation' },
    fromLocationName: { type: String, trim: true },
    toLocation: { type: mongoose.Schema.Types.ObjectId, ref: 'InventoryLocation' },
    toLocationName: { type: String, trim: true },
    transferDate: { type: Date, default: Date.now },
    reason: { type: String, trim: true },
    items: [
      {
        // The stock row the goods leave (bin + batch fixed by it)
        inventoryStock: { type: mongoose.Schema.Types.ObjectId, ref: 'InventoryStock', required: true },
        itemType: { type: String, trim: true },
        item: { type: mongoose.Schema.Types.ObjectId, refPath: 'items.itemModel' },
        itemModel: { type: String, enum: ['Paper', 'InkAndChemical', null] },
        itemCode: { type: String, trim: true },
        itemName: { type: String, trim: true, required: true },
        batchNumber: { type: String, trim: true },
        unit: { type: String, trim: true },
        quantity: { type: Number, required: true, min: 0 },
        rate: { type: Number, default: 0 },
        remarks: { type: String, trim: true },
      },
    ],
    transferStatus: { type: String, enum: ['draft', 'submitted', 'cancelled'], default: 'draft' },
    docstatus: { type: Number, enum: [0, 1, 2], default: 0 },
    postedAt: { type: Date },
    postedBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User' },
    cancelledAt: { type: Date },
    cancelledBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User' },
    cancelReason: { type: String, trim: true },
    inventoryTransactions: [{ type: mongoose.Schema.Types.ObjectId, ref: 'InventoryTransaction' }],
    status: { type: Number, enum: [0, 1, 2], default: 1 },
    // The form's one id per "create" (double click / retry / two tabs): the same user + id returns the same transfer
    clientRequestId: { type: String, trim: true, maxlength: 64 },
    createdBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User' },
    updatedBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User' },
  },
  { timestamps: true }
);

stockTransferSchema.index({ transferStatus: 1, transferDate: -1 });
stockTransferSchema.index({ status: 1, updatedAt: -1 });
stockTransferSchema.index({ 'items.inventoryStock': 1 });
// One transfer per form submission (partial: documents without a client id are not constrained)
stockTransferSchema.index({ createdBy: 1, clientRequestId: 1 }, { unique: true, partialFilterExpression: { clientRequestId: { $type: 'string' } } });

stockTransferSchema.statics.generateTransferNumber = async function (session) {
  const year = new Date().getFullYear();
  const counter = await Counter.findOneAndUpdate({ name: `stockTransfer_${year}` }, { $inc: { seq: 1 } }, { new: true, upsert: true, session: txSession(session) });
  return `TRF-${year}-${String(counter.seq).padStart(4, '0')}`;
};

module.exports = mongoose.model('StockTransfer', stockTransferSchema);
