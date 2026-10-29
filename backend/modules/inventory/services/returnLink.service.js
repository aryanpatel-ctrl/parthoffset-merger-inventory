const crypto = require('crypto');
const ReturnSupplierLink = require('../models/returnSupplierLink.model');
const { hashToken, encrypt, decrypt, getPublicBaseUrl, isValidTokenFormat, notExpired, isExpired } = require('./vendorLink.service');

/** Supplier link for a purchase return: {PUBLIC_APP_URL}/vendor-return/{token} */

const buildUrl = (token) => {
  const base = getPublicBaseUrl() || `http://localhost:${process.env.PORT || 4004}`;
  return `${base}/vendor-return/${token}`;
};

/** The return's active link, created on first use */
const getOrCreateLink = async ({ returnId, supplierId, userId }, retried = false) => {
  const existing = await ReturnSupplierLink.findOne({ purchaseReturn: returnId, active: true }).select('+tokenEnc');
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
    await ReturnSupplierLink.create({ purchaseReturn: returnId, supplier: supplierId, tokenHash: hashToken(token), tokenEnc: encrypt(token), createdBy: userId || undefined });
    return { url: buildUrl(token), token, created: true };
  } catch (error) {
    if (error.code === 11000 && !retried) return getOrCreateLink({ returnId, supplierId, userId }, true);
    throw error;
  }
};

const findActiveByToken = async (token) => {
  if (!isValidTokenFormat(token)) return null;
  return ReturnSupplierLink.findOne({ tokenHash: hashToken(token), active: true, ...notExpired() }).lean();
};

module.exports = { getOrCreateLink, findActiveByToken, isValidTokenFormat };
