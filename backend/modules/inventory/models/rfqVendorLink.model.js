const mongoose = require('mongoose');

/**
 * Private quotation link given to one supplier for one RFQ.
 *
 * The link token itself is never stored in plain text:
 *  - tokenHash (SHA-256) is used to look the link up when the supplier opens it
 *  - tokenEnc (AES-256-GCM) lets the system put the same link in reminder emails
 * Kept out of the RFQ document (and its audit history) on purpose.
 */
const rfqVendorLinkSchema = new mongoose.Schema(
  {
    vendorRFQ: { type: mongoose.Schema.Types.ObjectId, ref: 'VendorRFQ', required: true },
    // _id of the entry in VendorRFQ.suppliers
    supplierEntry: { type: mongoose.Schema.Types.ObjectId, required: true },
    supplier: { type: mongoose.Schema.Types.ObjectId, ref: 'Supplier', required: true },
    tokenHash: { type: String, required: true, unique: true },
    tokenEnc: { type: String, required: true, select: false },
    // Replaced links stop working at once (active becomes false)
    active: { type: Boolean, default: true },
    revokedAt: { type: Date, default: null },
    // Links do not live forever (P-12): 180 days unless revoked earlier (RFQ cancelled, PO made / complete)
    expiresAt: { type: Date, default: () => new Date(Date.now() + 180 * 864e5) },
    revokedReason: { type: String, trim: true },
    createdBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User' },
  },
  { timestamps: true }
);

// At most one active link per supplier entry, even when two sends run at the same time
rfqVendorLinkSchema.index(
  { vendorRFQ: 1, supplierEntry: 1 },
  { unique: true, partialFilterExpression: { active: true } }
);

module.exports = mongoose.model('RfqVendorLink', rfqVendorLinkSchema);
