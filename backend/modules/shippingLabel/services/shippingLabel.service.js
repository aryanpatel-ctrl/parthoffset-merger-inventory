const BaseService = require('../../../core/services').BaseService;
const ShippingLabel = require('../models/shippingLabel.model');

/**
 * ShippingLabel Service
 * Handles shipping label creation, query, and CRUD using BaseService.
 */
class ShippingLabelService extends BaseService {
  constructor() {
    super(ShippingLabel, 'ShippingLabel', {
      // Deleted tab: deleted rows can be listed and opened (read-only), as before the merge
      showDeleted: true,
      searchFields: ['companyName', 'contact', 'productName', 'packing', 'quantity'],
      defaultPopulate: ['createdBy'],
      softDelete: true,
    });
  }
}

module.exports = new ShippingLabelService();
