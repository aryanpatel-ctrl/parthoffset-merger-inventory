const BaseService = require('../../../core/services').BaseService;
const OffsetDie = require('../models').OffsetDie;

/**
 * OffsetDie Service
 * Handles all offset die-related business logic
 */
class OffsetDieService extends BaseService {
  constructor() {
    super(OffsetDie, 'OffsetDie', {
      // Deleted tab: deleted rows can be listed and opened (read-only), as before the merge
      showDeleted: true,
      searchFields: ['toolCode', 'toolName', 'jobCardNo', 'dieType'],
      defaultPopulate: ['clientName', 'vendorName', 'createdBy'],
      softDelete: true,
    });
  }
}

module.exports = new OffsetDieService();
