const BaseService = require('../../../core/services').BaseService;
const Lamination = require('../models').Lamination;

/**
 * Lamination Service
 * Handles all lamination-related business logic
 */
class LaminationService extends BaseService {
  constructor() {
    super(Lamination, 'Lamination', {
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

module.exports = new LaminationService();
