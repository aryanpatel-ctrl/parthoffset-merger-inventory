const BaseService = require('../../../core/services').BaseService;
const Designation = require('../models').Designation;

/**
 * Designation Service
 * Handles all designation-related business logic
 */
class DesignationService extends BaseService {
  constructor() {
    super(Designation, 'Designation', {
      // Deleted tab: deleted rows can be listed and opened (read-only), as before the merge
      showDeleted: true,
      searchFields: ['name'],
      dropdownSelect: '_id name status',
      dropdownSort: { name: 1 },
      defaultPopulate: ['createdBy'],
      softDelete: true,
    });
  }

  // Add custom methods here if needed
}

module.exports = new DesignationService();
