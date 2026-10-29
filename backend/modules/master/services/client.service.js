const BaseService = require('../../../core/services').BaseService;
const { assertMasterNotInUse } = require('./masterReferences');
const Client = require('../models').Client;
const Counter = require('../../../core/models/counter.model');
const ApiError = require('../../../core/utils/ApiError');
const mongoose = require('mongoose');

/**
 * Client Service
 * Handles all client-related business logic
 */
class ClientService extends BaseService {
  constructor() {
    super(Client, 'Client', {
      // Deleted tab: deleted rows can be listed and opened (read-only), as before the merge
      showDeleted: true,
      searchFields: ['clientName', 'mailingName', 'email', 'gstNo', 'pan'],
      dropdownSelect: '_id clientName clientCode officeAddress factoryAddress factoryUnits status',
      dropdownSort: { clientName: 1 },
      defaultPopulate: ['createdBy'],
      softDelete: true,
    });
  }

  async generateNextClientCode() {
    const lastDocs = await this.model.find({ status: { $ne: 2 }, clientCode: /^PARC\d{4}$/i })
      .select('clientCode')
      .lean();
    let maxSeq = 0;
    for (const doc of lastDocs) {
      const match = doc.clientCode?.match(/^PARC(\d{4})$/i);
      if (match) {
        const seq = parseInt(match[1], 10);
        if (seq > maxSeq) maxSeq = seq;
      }
    }
    const nextSeq = maxSeq + 1;
    return `PARC${String(nextSeq).padStart(4, '0')}`;
  }

  async create(data, userId = null) {
    if (!data.clientCode || !String(data.clientCode).trim()) {
      data.clientCode = await this.generateNextClientCode();
    } else {
      const codeFormat = /^PARC\d{4}$/;
      if (!codeFormat.test(String(data.clientCode).trim())) {
        const error = ApiError.badRequest('Client ID must follow the format PARCXXXX (e.g. PARC0001).');
        error.errorFields = [{ field: 'clientCode', message: 'Format must be PARCXXXX (e.g. PARC0001)' }];
        throw error;
      }

      const escapedCode = String(data.clientCode).trim().replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      const existingCode = await this.model.findOne({ clientCode: { $regex: new RegExp(`^${escapedCode}$`, 'i') }, status: { $ne: 2 } });
      if (existingCode) {
        const error = ApiError.badRequest('This Client ID is already in use.');
        error.errorFields = [{ field: 'clientCode', message: 'This Client ID is already in use.' }];
        throw error;
      }
    }
    return super.create(data, userId);
  }

  async update(id, data, userId = null) {
    if (data.clientCode) {
      const codeFormat = /^PARC\d{4}$/;
      if (!codeFormat.test(String(data.clientCode).trim())) {
        const error = ApiError.badRequest('Client ID must follow the format PARCXXXX (e.g. PARC0001).');
        error.errorFields = [{ field: 'clientCode', message: 'Format must be PARCXXXX (e.g. PARC0001)' }];
        throw error;
      }
      const escapedCode = String(data.clientCode).trim().replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      const existingCode = await this.model.findOne({ 
        _id: { $ne: new mongoose.Types.ObjectId(id) }, 
        clientCode: { $regex: new RegExp(`^${escapedCode}$`, 'i') }, 
        status: { $ne: 2 } 
      });
      if (existingCode) {
        const error = ApiError.badRequest('This Client ID is already in use.');
        error.errorFields = [{ field: 'clientCode', message: 'This Client ID is already in use.' }];
        throw error;
      }
    }
    return super.update(id, data, userId);
  }

  /** Soft delete, refused while open documents still use this Client (disable it instead) */
  async delete(id, userId = null, reason = 'No reason provided') {
    await assertMasterNotInUse('Client', id);
    return super.delete(id, userId, reason);
  }

  /**
   * Find client by GST number
   * @param {string} gstNo - GST number
   * @returns {Promise<Document|null>}
   */
  async findByGstNo(gstNo) {
    return this.model.findOne({
      gstNo,
      status: { $ne: 2 },
    });
  }

  /**
   * Find client by PAN
   * @param {string} pan - PAN number
   * @returns {Promise<Document|null>}
   */
  async findByPan(pan) {
    return this.model.findOne({
      pan,
      status: { $ne: 2 },
    });
  }
}

module.exports = new ClientService();
