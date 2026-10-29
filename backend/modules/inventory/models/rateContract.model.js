/**
 * Rate Contract / blanket order (#27): a supplier's agreed rate per item for a period, up to a quantity. PO lines
 * that draw on it take its rate; what was released is worked out from those PO lines (never stored).
 */
const mongoose = require('mongoose');
const { txSession } = require('../../../core/utils/txContext');
const { Counter } = require('../../../core/models');

const rateContractSchema = new mongoose.Schema(
  {
    contractNumber: { type: String, required: true, unique: true, trim: true },
    supplier: { type: mongoose.Schema.Types.ObjectId, ref: 'Supplier', required: true },
    supplierRef: { type: String, trim: true },
    validFrom: { type: Date, required: true },
    validTo: { type: Date, required: true },
    items: [{
      itemType: { type: String, enum: ['paper', 'ink', 'films', 'packing', 'other'], default: 'other' },
      item: { type: mongoose.Schema.Types.ObjectId, refPath: 'items.itemModel' },
      itemModel: { type: String, enum: ['Paper', 'InkAndChemical', null] },
      itemName: { type: String, trim: true, required: true },
      unit: { type: String, trim: true, required: true },
      rate: { type: Number, required: true, min: 0 },
      gstPercent: { type: Number, default: 0, min: 0 },
      // Upper limit over the period (0 = no limit)
      maxQty: { type: Number, default: 0, min: 0 },
    }],
    contractStatus: { type: String, enum: ['draft', 'active', 'closed', 'cancelled'], default: 'draft' },
    docstatus: { type: Number, enum: [0, 1, 2], default: 0 },
    activatedAt: Date,
    activatedBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User' },
    closedAt: Date,
    closeReason: { type: String, trim: true },
    remarks: { type: String, trim: true },
    status: { type: Number, enum: [0, 1, 2], default: 1 },
    createdBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User' },
    updatedBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User' },
  },
  { timestamps: true }
);
rateContractSchema.index({ supplier: 1, contractStatus: 1, validTo: 1 });
rateContractSchema.statics.generateNumber = async function (session) {
  const year = new Date().getFullYear();
  const counter = await Counter.findOneAndUpdate({ name: `rateContract_${year}` }, { $inc: { seq: 1 } }, { new: true, upsert: true, session: txSession(session) });
  return `RC-${year}-${String(counter.seq).padStart(4, '0')}`;
};

module.exports = mongoose.model('RateContract', rateContractSchema);
