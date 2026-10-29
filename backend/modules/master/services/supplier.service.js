const BaseService = require('../../../core/services').BaseService;
const { assertMasterNotInUse } = require('./masterReferences');
const Supplier = require('../models').Supplier;
const ApiError = require('../../../core/utils/ApiError');
const mongoose = require('mongoose');
const { normalizePhone } = require('../../../core/utils/whatsapp');

// Supplier IDs: PARS0001, PARS0002, ... (same family as Client PARC / Vendor PARV). Issued automatically when
// none is typed; a typed or changed ID must follow the format and be free.
const CODE_FORMAT = /^PARS\d{4}$/;
const escapeRegex = (v) => String(v).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

const upper = (v) => (typeof v === 'string' ? v.trim().toUpperCase() : v);
const phoneKey = (v) => String(v || '').replace(/\D/g, '').slice(-10);
const emailKey = (v) => String(v || '').trim().toLowerCase();
// "Naman Innovation Pvt. Ltd." and "Naman Innovation Ltd" compare equal
const NAME_NOISE = /\b(m\/s|the|and|pvt|private|ltd|limited|llp|co|company|corp|corporation|inc|enterprises?)\b/g;
/**
 * WhatsApp number and consent from the form: the number is stored as country code + digits, and the
 * consent records who ticked it and when (an unticked box clears it).
 */
const applyWhatsApp = (clean, data, existing, userId) => {
  if ('whatsappNumber' in data) {
    const raw = String(data.whatsappNumber || '').trim();
    const number = normalizePhone(raw);
    if (raw && !number) throw ApiError.badRequest('WhatsApp number is not valid. Enter it with the country code, e.g. +91 98250 12345.');
    clean.whatsappNumber = number || '';
  }
  if (data.whatsappConsent !== undefined) {
    const given = !!data.whatsappConsent?.given;
    const before = existing?.whatsappConsent || {};
    clean.whatsappConsent = given
      ? (before.given ? before : { given: true, at: new Date(), by: userId?._id || userId })
      : { given: false };
  }
};

const nameKey = (v) => String(v || '').toLowerCase().replace(/&/g, ' ').replace(/[^a-z0-9\s/]/g, ' ').replace(NAME_NOISE, ' ').replace(/[^a-z0-9]/g, '');

/**
 * Supplier Service
 * Handles all supplier-related business logic
 */
class SupplierService extends BaseService {
  constructor() {
    super(Supplier, 'Supplier', {
      // Deleted tab: deleted rows can be listed and opened (read-only), as before the merge
      showDeleted: true,
      searchFields: ['supplierName', 'supplierCode', 'mailingName', 'email', 'gstNo'],
      dropdownSelect: '_id supplierName supplierCode mailingName gstNo gstRegistrationType officeAddress factoryAddress address state concernPersonName concernPersonPhoneNo phoneNo email status',
      dropdownSort: { supplierName: 1 },
      defaultPopulate: ['createdBy'],
      softDelete: true,
    });
  }

  /**
   * Next free supplier ID (also shown on the new-supplier form via GET /supplier/next-code).
   * Deleted suppliers count too: the unique index covers them, so their IDs are never handed out again.
   */
  async generateNextSupplierCode() {
    const lastDocs = await this.model.find({ supplierCode: /^PARS\d{4}$/i })
      .select('supplierCode')
      .lean();
    let maxSeq = 0;
    for (const doc of lastDocs) {
      const match = doc.supplierCode?.match(/^PARS(\d{4})$/i);
      if (match) {
        const seq = parseInt(match[1], 10);
        if (seq > maxSeq) maxSeq = seq;
      }
    }
    const nextSeq = maxSeq + 1;
    return `PARS${String(nextSeq).padStart(4, '0')}`;
  }

  /** A typed / changed supplier ID must follow PARSXXXX and not belong to another supplier */
  async assertSupplierCodeFree(code, excludeId = null) {
    if (!CODE_FORMAT.test(code)) {
      const error = ApiError.badRequest('Supplier ID must follow the format PARSXXXX (e.g. PARS0001).');
      error.errorFields = [{ field: 'supplierCode', message: 'Format must be PARSXXXX (e.g. PARS0001)' }];
      throw error;
    }
    const existingCode = await this.model.findOne({
      ...(excludeId ? { _id: { $ne: new mongoose.Types.ObjectId(excludeId) } } : {}),
      supplierCode: { $regex: new RegExp(`^${escapeRegex(code)}$`, 'i') },
    }).select('_id').lean();
    if (existingCode) {
      const error = ApiError.badRequest('This Supplier ID is already in use.');
      error.errorFields = [{ field: 'supplierCode', message: 'This Supplier ID is already in use.' }];
      throw error;
    }
  }

  /** Soft delete, refused while open documents still use this Supplier (disable it instead) */
  async delete(id, userId = null, reason = 'No reason provided') {
    await assertMasterNotInUse('Supplier', id);
    return super.delete(id, userId, reason);
  }

  /**
   * Suppliers that look like the given one.
   *  - blocking: same GSTIN (one GST registration = one supplier)
   *  - warnings: same PAN, a very similar name, the same phone or email
   * @param {Object} data - supplier fields
   * @param {String} excludeId - the supplier being edited
   */
  async findDuplicates(data = {}, excludeId = null) {
    const others = await this.model
      .find({ status: { $ne: 2 }, ...(excludeId ? { _id: { $ne: excludeId } } : {}) })
      .select('supplierName supplierCode gstNo pan phoneNo concernPersonPhoneNo email concernPersonEmail')
      .lean();
    const brief = (s) => ({ _id: s._id, supplierName: s.supplierName, supplierCode: s.supplierCode || '' });

    const gst = upper(data.gstNo);
    const pan = upper(data.pan);
    const name = nameKey(data.supplierName);
    const phones = [data.phoneNo, data.concernPersonPhoneNo].map(phoneKey).filter((p) => p.length === 10);
    const emails = [data.email, data.concernPersonEmail].map(emailKey).filter(Boolean);

    const blocking = [];
    const warnings = [];
    for (const s of others) {
      if (gst && upper(s.gstNo) === gst) {
        blocking.push({ field: 'gstNo', reason: `Same GST No (${gst})`, supplier: brief(s) });
        continue;
      }
      const reasons = [];
      if (pan && upper(s.pan) === pan) reasons.push(`same PAN (${pan})`);
      if (name && name.length >= 3 && nameKey(s.supplierName) === name) reasons.push('very similar name');
      const theirPhones = [s.phoneNo, s.concernPersonPhoneNo].map(phoneKey);
      const phone = phones.find((p) => theirPhones.includes(p));
      if (phone) reasons.push(`same phone (${phone})`);
      const theirEmails = [s.email, s.concernPersonEmail].map(emailKey);
      const email = emails.find((e) => theirEmails.includes(e));
      if (email) reasons.push(`same email (${email})`);
      if (reasons.length) warnings.push({ reason: reasons.join(', '), supplier: brief(s) });
    }
    return { blocking, warnings };
  }

  /** Refuse a GSTIN already used by another supplier */
  async assertGstFree(gstNo, excludeId = null) {
    if (!upper(gstNo)) return;
    const { blocking } = await this.findDuplicates({ gstNo }, excludeId);
    if (blocking.length) {
      const s = blocking[0].supplier;
      throw ApiError.conflict(`GST No ${upper(gstNo)} is already used by ${s.supplierName}${s.supplierCode ? ` (${s.supplierCode})` : ''}. Edit that supplier instead of creating a second one.`);
    }
  }

  /** Create: the typed supplier ID (checked), or the next free one when none is typed */
  async create(data, userId = null) {
    const clean = { ...data, gstNo: upper(data.gstNo), pan: upper(data.pan) };
    applyWhatsApp(clean, data, null, userId);
    const typedCode = String(clean.supplierCode || '').trim();
    if (typedCode) await this.assertSupplierCodeFree(typedCode);
    await this.assertGstFree(clean.gstNo);

    for (let attempt = 0; ; attempt += 1) {
      clean.supplierCode = typedCode || await this.generateNextSupplierCode(); // eslint-disable-line no-await-in-loop
      try {
        return await super.create(clean, userId); // eslint-disable-line no-await-in-loop
      } catch (error) {
        // The issued ID was taken in the meantime (two suppliers saved at once): take the next one
        if (!typedCode && error.code === 11000 && error.keyPattern?.supplierCode && attempt < 4) continue;
        throw error;
      }
    }
  }

  /**
   * Update. A changed supplier ID is checked (format + free); an unchanged one is left alone, so older IDs
   * that predate the PARSXXXX format stay valid. A supplier without an ID gets one now.
   */
  async update(id, data, userId = null) {
    const existing = await this.model.findOne({ _id: id, status: { $ne: 2 } }).select('supplierCode gstNo whatsappConsent').lean();
    if (!existing) throw ApiError.notFound('Supplier not found');

    const clean = { ...data };
    applyWhatsApp(clean, data, existing, userId);
    if ('gstNo' in clean) clean.gstNo = upper(clean.gstNo);
    if ('pan' in clean) clean.pan = upper(clean.pan);
    const sentCode = String(clean.supplierCode || '').trim();
    delete clean.supplierCode;
    if (sentCode && sentCode.toUpperCase() !== String(existing.supplierCode || '').trim().toUpperCase()) {
      await this.assertSupplierCodeFree(sentCode, id);
      clean.supplierCode = sentCode;
    }
    // A GSTIN shared before this rule existed stays allowed; only a new or changed GSTIN is checked
    if (clean.gstNo && clean.gstNo !== upper(existing.gstNo)) await this.assertGstFree(clean.gstNo, id);
    if (!existing.supplierCode && !clean.supplierCode) clean.supplierCode = await this.generateNextSupplierCode();

    return super.update(id, clean, userId);
  }

  /**
   * Find supplier by code
   * @param {string} supplierCode - Supplier ID
   * @returns {Promise<Document|null>}
   */
  async findByCode(supplierCode) {
    return this.model.findOne({
      supplierCode,
      status: { $ne: 2 },
    });
  }

  /**
   * Get suppliers by item types
   * @param {Array<string>} itemTypes - Array of item types to filter by
   * @param {Object} query - Additional query parameters
   * @returns {Promise<Array>}
   */
  async getByItemTypes(itemTypes, query = {}) {
    const filter = {
      status: { $ne: 2 },
    };

    // Filter by item types if provided
    if (itemTypes && itemTypes.length > 0) {
      filter.itemTypes = { $in: itemTypes };
    }

    // Apply additional filters from query
    if (query.status !== undefined && query.status !== 'all') {
      filter.status = parseInt(query.status);
    }

    const limit = parseInt(query.limit) || 500;

    return this.model.find(filter)
      .select('_id supplierName supplierCode gstNo officeAddress factoryAddress concernPersonName concernPersonPhoneNo concernPersonEmail email phoneNo paymentTerms state gstRegistrationType itemTypes status whatsappNumber whatsappConsent')
      .limit(limit)
      .sort({ supplierName: 1 });
  }
}

module.exports = new SupplierService();
