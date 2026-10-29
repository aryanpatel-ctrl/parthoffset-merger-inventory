const BaseService = require('../../../core/services').BaseService;
const { assertMasterNotInUse } = require('./masterReferences');
const InkAndChemical = require('../models').InkAndChemical;

/**
 * InkAndChemical Service
 * Handles all ink and chemical-related business logic
 */
class InkAndChemicalService extends BaseService {
  constructor() {
    super(InkAndChemical, 'InkAndChemical', {
      // Deleted tab: deleted rows can be listed and opened (read-only), as before the merge
      showDeleted: true,
      searchFields: ['materialName', 'materialQuality', 'itemCode', 'productGroupName'],
      dropdownSelect: '_id materialName PANTONENAME name materialQuality itemCode productGroupName unitSymbol stockUom purchaseUnit purchaseRate status',
      dropdownSort: { materialName: 1 },
      defaultPopulate: ['supplierName', 'createdBy'],
      softDelete: true,
    });
  }

  /** Soft delete, refused while open documents still use this InkAndChemical (disable it instead) */
  async delete(id, userId = null, reason = 'No reason provided') {
    await assertMasterNotInUse('InkAndChemical', id);
    return super.delete(id, userId, reason);
  }

}

module.exports = new InkAndChemicalService();
