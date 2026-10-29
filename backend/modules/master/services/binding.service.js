const BaseService = require('../../../core/services').BaseService;
const Binding = require('../models').Binding;

/**
 * Binding Service
 * Handles all binding-related business logic
 */
class BindingService extends BaseService {
  constructor() {
    super(Binding, 'Binding', {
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

module.exports = new BindingService();
