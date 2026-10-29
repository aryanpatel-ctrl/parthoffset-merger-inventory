const BaseService = require('../../../core/services').BaseService;
const Coating = require('../models').Coating;

/**
 * Coating Service
 * Handles all coating-related business logic
 */
class CoatingService extends BaseService {
  constructor() {
    super(Coating, 'Coating', {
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

module.exports = new CoatingService();
