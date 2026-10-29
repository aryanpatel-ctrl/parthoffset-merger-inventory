const crypto = require('crypto');
const PoSupplierLink = require('../models/poSupplierLink.model');
const { hashToken, encrypt, decrypt, getPublicBaseUrl, isValidTokenFormat, notExpired, isExpired } = require('./vendorLink.service');

/** Supplier link for a purchase order: {PUBLIC_APP_URL}/vendor-po/{token} */

const buildUrl = (token) => {
  const base = getPublicBaseUrl() || `http://localhost:${process.env.PORT || 4004}`;
  return `${base}/vendor-po/${token}`;
};

/** The PO's active link, created on first use */
const getOrCreateLink = async ({ poId, supplierId, userId }, retried = false) => {
  const existing = await PoSupplierLink.findOne({ purchaseOrder: poId, active: true }).select('+tokenEnc');
  // Past its expiry (P-12) a link no longer opens: replaced by a new one instead of being handed out again
  if (existing && isExpired(existing)) {
    existing.set({ active: false, revokedAt: new Date(), revokedReason: 'Expired: replaced by a new link' });
    await existing.save();
  } else if (existing) {
    try {
      const token = decrypt(existing.tokenEnc);
      return { url: buildUrl(token), token, created: false };
    } catch (error) {
      existing.set({ active: false, revokedAt: new Date(), revokedReason: 'Encryption key changed' });
      await existing.save();
    }
  }
  const token = crypto.randomBytes(32).toString('base64url');
  try {
    await PoSupplierLink.create({ purchaseOrder: poId, supplier: supplierId, tokenHash: hashToken(token), tokenEnc: encrypt(token), createdBy: userId || undefined });
    return { url: buildUrl(token), token, created: true };
  } catch (error) {
    if (error.code === 11000 && !retried) return getOrCreateLink({ poId, supplierId, userId }, true);
    throw error;
  }
};

/** Replace the PO's link (the old one stops working) */
const regenerateLink = async ({ poId, supplierId, userId, reason }) => {
  await PoSupplierLink.updateMany(
    { purchaseOrder: poId, active: true },
    { $set: { active: false, revokedAt: new Date(), revokedReason: reason || 'Replaced by a new link' } }
  );
  return getOrCreateLink({ poId, supplierId, userId });
};

const findActiveByToken = async (token) => {
  if (!isValidTokenFormat(token)) return null;
  return PoSupplierLink.findOne({ tokenHash: hashToken(token), active: true, ...notExpired() }).lean();
};

/** Stop the PO's link (the order is complete or cancelled; P-12) */
const revokeForPo = async (poId, reason, session = null) => {
  await PoSupplierLink.updateMany(
    { purchaseOrder: poId, active: true },
    { $set: { active: false, revokedAt: new Date(), revokedReason: reason || 'Order closed' } },
    session ? { session } : {}
  );
};

module.exports = { getOrCreateLink, regenerateLink, findActiveByToken, isValidTokenFormat, revokeForPo };
