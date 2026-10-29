const BaseService = require('../../../core/services').BaseService;
const Pesting = require('../models').Pesting;

/**
 * Pesting Service
 * Handles all pesting-related business logic
 */
class PestingService extends BaseService {
  constructor() {
    super(Pesting, 'Pesting', {
      // Deleted tab: deleted rows can be listed and opened (read-only), as before the merge
      showDeleted: true,
      searchFields: ['name'],
      dropdownSelect: '_id name status',
      dropdownSort: { name: 1 },
      defaultPopulate: ['createdBy'],
      softDelete: true,
    });
  }
}

module.exports = new PestingService();
