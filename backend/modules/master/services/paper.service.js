const BaseService = require('../../../core/services').BaseService;
const { assertMasterNotInUse } = require('./masterReferences');
const Paper = require('../models').Paper;

/**
 * Paper Service
 * Handles all paper-related business logic
 */
class PaperService extends BaseService {
  constructor() {
    super(Paper, 'Paper', {
      // Deleted tab: deleted rows can be listed and opened (read-only), as before the merge
      showDeleted: true,
      searchFields: ['quality', 'mill', 'productGroupName', 'otherStockCode'],
      numericSearchFields: ['gsm'],
      // Dropdown search matches the option label word by word: "maplitho 70", "70 gsm jk", "23x36"
      dropdownSearchFields: ['sizeWidth', 'sizeLength', 'finish'],
      searchStopWords: ['gsm'],
      dropdownSizeFields: ['sizeWidth', 'sizeLength'],
      dropdownSelect: '_id quality gsm sizeWidth sizeLength mill finish packing purchaseRate otherStockCode productGroupName stockUom status',
      dropdownSort: { quality: 1, gsm: 1 },
      defaultPopulate: ['createdBy'],
      softDelete: true,
    });
  }

  /** Soft delete, refused while open documents still use this Paper (disable it instead) */
  async delete(id, userId = null, reason = 'No reason provided') {
    await assertMasterNotInUse('Paper', id);
    return super.delete(id, userId, reason);
  }

  /**
   * Find papers by GSM range
   * @param {number} minGsm - Minimum GSM
   * @param {number} maxGsm - Maximum GSM
   * @returns {Promise<Document[]>}
   */
  async findByGsmRange(minGsm, maxGsm) {
    return this.model.find({
      gsm: { $gte: minGsm, $lte: maxGsm },
      status: { $ne: 2 },
    });
  }

  /**
   * Find papers by quality
   * @param {string} quality - Paper quality
   * @returns {Promise<Document[]>}
   */
  async findByQuality(quality) {
    return this.model.find({
      quality: { $regex: quality, $options: 'i' },
      status: { $ne: 2 },
    });
  }

}

module.exports = new PaperService();
