const crypto = require('crypto');
const RfqVendorLink = require('../models/rfqVendorLink.model');

/**
 * Private quotation links for suppliers (one per RFQ supplier entry).
 *
 * Link format: {PUBLIC_APP_URL}/vendor-quote/{token}
 *  - token: 32 random bytes (base64url), so it cannot be guessed
 *  - PUBLIC_APP_URL: the address suppliers can reach (e.g. the ngrok https URL of this backend)
 */

const TOKEN_PATTERN = /^[A-Za-z0-9_-]{43}$/;

// Encryption key for the stored copy of each token. VENDOR_LINK_SECRET can be set separately;
// otherwise it is derived from the JWT secret (so it never needs to be committed anywhere).
const encryptionKey = () => {
  const secret = process.env.VENDOR_LINK_SECRET || process.env.JWT_SECRET;
  if (!secret) throw new Error('VENDOR_LINK_SECRET or JWT_SECRET must be set to create supplier links');
  return crypto.createHash('sha256').update(`vendor-link:${secret}`).digest();
};

const hashToken = (token) => crypto.createHash('sha256').update(String(token)).digest('hex');

const encrypt = (plain) => {
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', encryptionKey(), iv);
  const data = Buffer.concat([cipher.update(plain, 'utf8'), cipher.final()]);
  return [iv, cipher.getAuthTag(), data].map((b) => b.toString('base64url')).join('.');
};

const decrypt = (stored) => {
  const [iv, tag, data] = String(stored).split('.').map((p) => Buffer.from(p, 'base64url'));
  const decipher = crypto.createDecipheriv('aes-256-gcm', encryptionKey(), iv);
  decipher.setAuthTag(tag);
  return Buffer.concat([decipher.update(data), decipher.final()]).toString('utf8');
};

/** Public base address suppliers use, without a trailing slash (null when not set) */
const getPublicBaseUrl = () => {
  const url = (process.env.PUBLIC_APP_URL || '').trim().replace(/\/+$/, '');
  return url || null;
};

const buildUrl = (token) => {
  const base = getPublicBaseUrl() || `http://localhost:${process.env.PORT || 4004}`;
  return `${base}/vendor-quote/${token}`;
};

const isValidTokenFormat = (token) => TOKEN_PATTERN.test(String(token || ''));

/** Query part: links that have not expired (P-12) */
const notExpired = () => ({ $or: [{ expiresAt: null }, { expiresAt: { $gt: new Date() } }] });
/** A link document past its expiry */
const isExpired = (link) => !!link?.expiresAt && new Date(link.expiresAt).getTime() <= Date.now();

/**
 * The active link of a supplier entry, created on first use.
 * @returns {Promise<{ url: string, token: string, linkId: string, created: boolean }>}
 */
const getOrCreateLink = async ({ rfqId, supplierEntryId, supplierId, userId }, retried = false) => {
  const existing = await RfqVendorLink.findOne({
    vendorRFQ: rfqId,
    supplierEntry: supplierEntryId,
    active: true,
  }).select('+tokenEnc');

  // Past its expiry (P-12) a link no longer opens: replaced by a new one instead of being handed out again
  if (existing && isExpired(existing)) {
    existing.set({ active: false, revokedAt: new Date(), revokedReason: 'Expired: replaced by a new link' });
    await existing.save();
  } else if (existing) {
    try {
      const token = decrypt(existing.tokenEnc);
      return { url: buildUrl(token), token, linkId: String(existing._id), created: false };
    } catch (error) {
      // The secret changed: the old link can no longer be rebuilt, so replace it
      existing.active = false;
      existing.revokedAt = new Date();
      existing.revokedReason = 'Encryption key changed';
      await existing.save();
    }
  }

  const token = crypto.randomBytes(32).toString('base64url');
  try {
    const link = await RfqVendorLink.create({
      vendorRFQ: rfqId,
      supplierEntry: supplierEntryId,
      supplier: supplierId,
      tokenHash: hashToken(token),
      tokenEnc: encrypt(token),
      createdBy: userId || undefined,
    });
    return { url: buildUrl(token), token, linkId: String(link._id), created: true };
  } catch (error) {
    // Another request created the link a moment ago: use that one
    if (error.code === 11000 && !retried) {
      return getOrCreateLink({ rfqId, supplierEntryId, supplierId, userId }, true);
    }
    throw error;
  }
};

/** Stop the current link of a supplier entry and issue a new one */
const regenerateLink = async ({ rfqId, supplierEntryId, supplierId, userId, reason }) => {
  await RfqVendorLink.updateMany(
    { vendorRFQ: rfqId, supplierEntry: supplierEntryId, active: true },
    { $set: { active: false, revokedAt: new Date(), revokedReason: reason || 'Replaced by a new link' } }
  );
  return getOrCreateLink({ rfqId, supplierEntryId, supplierId, userId });
};

/** Stop every link of an RFQ (e.g. when it is deleted) */
const revokeAllForRfq = async (rfqId, reason, session = null) => {
  await RfqVendorLink.updateMany(
    { vendorRFQ: rfqId, active: true },
    { $set: { active: false, revokedAt: new Date(), revokedReason: reason || 'RFQ closed' } },
    session ? { session } : {}
  );
};

/** Stop the links of the given suppliers on an RFQ (their purchase order was made: the PO carries the terms now) */
const revokeForSuppliers = async (rfqId, supplierIds, reason, session = null) => {
  if (!supplierIds || !supplierIds.length) return;
  await RfqVendorLink.updateMany(
    { vendorRFQ: rfqId, supplier: { $in: supplierIds }, active: true },
    { $set: { active: false, revokedAt: new Date(), revokedReason: reason || 'Purchase order made' } },
    session ? { session } : {}
  );
};

/** Find the active link for a token (null when unknown, replaced, expired or malformed) */
const findActiveByToken = async (token) => {
  if (!isValidTokenFormat(token)) return null;
  return RfqVendorLink.findOne({ tokenHash: hashToken(token), active: true, ...notExpired() }).lean();
};

module.exports = {
  // Token helpers shared with other supplier links (e.g. purchase orders)
  hashToken,
  encrypt,
  decrypt,
  getOrCreateLink,
  regenerateLink,
  revokeAllForRfq,
  revokeForSuppliers,
  notExpired,
  isExpired,
  findActiveByToken,
  getPublicBaseUrl,
  isValidTokenFormat,
};
