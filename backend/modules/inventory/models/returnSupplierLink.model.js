const mongoose = require('mongoose');

/**
 * Private link that lets a supplier see a purchase return and choose replacement or debit note.
 * Same protection as the RFQ / PO links: only a hash (lookup) and an encrypted copy are stored. One active
 * link per return.
 */
const returnSupplierLinkSchema = new mongoose.Schema(
  {
    purchaseReturn: { type: mongoose.Schema.Types.ObjectId, ref: 'PurchaseReturn', required: true },
    supplier: { type: mongoose.Schema.Types.ObjectId, ref: 'Supplier', required: true },
    tokenHash: { type: String, required: true, unique: true },
    tokenEnc: { type: String, required: true, select: false },
    active: { type: Boolean, default: true },
    revokedAt: { type: Date, default: null },
    // Links do not live forever (P-12): 180 days unless revoked earlier (RFQ cancelled, PO made / complete)
    expiresAt: { type: Date, default: () => new Date(Date.now() + 180 * 864e5) },
    revokedReason: { type: String, trim: true },
    createdBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User' },
  },
  { timestamps: true }
);

returnSupplierLinkSchema.index({ purchaseReturn: 1 }, { unique: true, partialFilterExpression: { active: true } });

module.exports = mongoose.model('ReturnSupplierLink', returnSupplierLinkSchema);
