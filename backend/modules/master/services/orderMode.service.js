const BaseService = require('../../../core/services').BaseService;
const OrderMode = require('../models').OrderMode;

/**
 * OrderMode Service
 * Handles all order mode-related business logic
 */
class OrderModeService extends BaseService {
  constructor() {
    super(OrderMode, 'OrderMode', {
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

module.exports = new OrderModeService();
