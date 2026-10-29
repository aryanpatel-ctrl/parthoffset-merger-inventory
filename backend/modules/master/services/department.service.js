const BaseService = require('../../../core/services').BaseService;
const Department = require('../models').Department;

/**
 * Department Service
 * Handles all department-related business logic
 */
class DepartmentService extends BaseService {
  constructor() {
    super(Department, 'Department', {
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

module.exports = new DepartmentService();
