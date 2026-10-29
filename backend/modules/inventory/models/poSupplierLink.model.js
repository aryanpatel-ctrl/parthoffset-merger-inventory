const mongoose = require('mongoose');

/**
 * Private link that lets a supplier view and confirm one purchase order.
 * Same protection as RFQ quotation links: the token is stored only as a hash (lookup) and an
 * encrypted copy (to put the same link in a resent email). One active link per PO.
 */
const poSupplierLinkSchema = new mongoose.Schema(
  {
    purchaseOrder: { type: mongoose.Schema.Types.ObjectId, ref: 'PurchaseOrder', required: true },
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

poSupplierLinkSchema.index({ purchaseOrder: 1 }, { unique: true, partialFilterExpression: { active: true } });

module.exports = mongoose.model('PoSupplierLink', poSupplierLinkSchema);
