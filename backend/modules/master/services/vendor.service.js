const BaseService = require('../../../core/services').BaseService;
const { assertMasterNotInUse } = require('./masterReferences');
const Vendor = require('../models').Vendor;
const Counter = require('../../../core/models/counter.model');
const ApiError = require('../../../core/utils/ApiError');
const mongoose = require('mongoose');

/**
 * Vendor Service
 * Handles all vendor-related business logic
 */
class VendorService extends BaseService {
  constructor() {
    super(Vendor, 'Vendor', {
      // Deleted tab: deleted rows can be listed and opened (read-only), as before the merge
      showDeleted: true,
      searchFields: ['vendorName', 'vendorCode', 'mailingName', 'email', 'gstNo'],
      dropdownSelect: '_id vendorName vendorCode gstNo address officeAddress factoryAddress concernPersonName concernPersonPhoneNo concernPersonEmail phoneNo email paymentTerms status',
      dropdownSort: { vendorName: 1 },
      defaultPopulate: ['createdBy', 'machineId'],
      softDelete: true,
    });
  }

  async generateNextVendorCode() {
    const lastDocs = await this.model.find({ vendorCode: /^PARV\d{4}$/i })
      .select('vendorCode')
      .lean();
    let maxSeq = 0;
    for (const doc of lastDocs) {
      const match = doc.vendorCode?.match(/^PARV(\d{4})$/i);
      if (match) {
        const seq = parseInt(match[1], 10);
        if (seq > maxSeq) maxSeq = seq;
      }
    }
    const nextSeq = maxSeq + 1;
    return `PARV${String(nextSeq).padStart(4, '0')}`;
  }

  async create(data, userId = null) {
    if (!data.vendorCode || !String(data.vendorCode).trim()) {
      data.vendorCode = await this.generateNextVendorCode();
    } else {
      const codeFormat = /^PARV\d{4}$/;
      if (!codeFormat.test(String(data.vendorCode).trim())) {
        const error = ApiError.badRequest('Vendor ID must follow the format PARVXXXX (e.g. PARV0001).');
        error.errorFields = [{ field: 'vendorCode', message: 'Format must be PARVXXXX (e.g. PARV0001)' }];
        throw error;
      }

      const escapedCode = String(data.vendorCode).trim().replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      const existingCode = await this.model.findOne({ vendorCode: { $regex: new RegExp(`^${escapedCode}$`, 'i') }, status: { $ne: 2 } });
      if (existingCode) {
        const error = ApiError.badRequest('This Vendor ID is already in use.');
        error.errorFields = [{ field: 'vendorCode', message: 'This Vendor ID is already in use.' }];
        throw error;
      }
    }
    return super.create(data, userId);
  }

  async update(id, data, userId = null) {
    const cleanVendorId = typeof id === 'string' ? id.split('__sub_')[0].trim() : String(id || '').trim();
    if (!cleanVendorId || !mongoose.Types.ObjectId.isValid(cleanVendorId)) {
      throw ApiError.badRequest('Invalid Vendor ID');
    }
    if (data.vendorCode) {
      const codeFormat = /^PARV\d{4}$/;
      if (!codeFormat.test(String(data.vendorCode).trim())) {
        const error = ApiError.badRequest('Vendor ID must follow the format PARVXXXX (e.g. PARV0001).');
        error.errorFields = [{ field: 'vendorCode', message: 'Format must be PARVXXXX (e.g. PARV0001)' }];
        throw error;
      }
      const escapedCode = String(data.vendorCode).trim().replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      const existingCode = await this.model.findOne({ 
        _id: { $ne: new mongoose.Types.ObjectId(cleanVendorId) }, 
        vendorCode: { $regex: new RegExp(`^${escapedCode}$`, 'i') }, 
        status: { $ne: 2 } 
      });
      if (existingCode) {
        const error = ApiError.badRequest('This Vendor ID is already in use.');
        error.errorFields = [{ field: 'vendorCode', message: 'This Vendor ID is already in use.' }];
        throw error;
      }
    }
    if (!data.machineId || data.machineId === "" || !mongoose.Types.ObjectId.isValid(data.machineId)) {
      delete data.machineId;
    }
    return super.update(cleanVendorId, data, userId);
  }

  /** Soft delete, refused while open documents still use this Vendor (disable it instead) */
  async delete(id, userId = null, reason = 'No reason provided') {
    await assertMasterNotInUse('Vendor', id);
    return super.delete(id, userId, reason);
  }

  /**
   * Find vendor by code
   * @param {string} vendorCode - Vendor ID
   * @returns {Promise<Document|null>}
   */
  async findByCode(vendorCode) {
    return this.model.findOne({
      vendorCode,
      status: { $ne: 2 },
    });
  }
}

module.exports = new VendorService();
