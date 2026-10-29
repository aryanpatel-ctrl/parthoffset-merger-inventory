const BaseService = require('../../../core/services').BaseService;
const FoilsBlock = require('../models').FoilsBlock;

class FoilsBlockService extends BaseService {
  constructor() {
    super(FoilsBlock, 'FoilsBlock', {
      // Deleted tab: deleted rows can be listed and opened (read-only), as before the merge
      showDeleted: true,
      searchFields: ['toolCode', 'toolName', 'ref'],
      defaultPopulate: ['clientName', 'vendorName', 'createdBy', 'updatedBy'],
    });
  }

  /**
   * Find FoilsBlock by client
   * @param {string} clientId - Client ObjectId
   * @returns {Promise<Array>}
   */
  async findByClient(clientId) {
    return FoilsBlock.find({
      clientName: clientId,
      status: { $ne: 2 },
    }).populate(this.options.defaultPopulate);
  }

  /**
   * Find FoilsBlock by vendor
   * @param {string} vendorId - Vendor ObjectId
   * @returns {Promise<Array>}
   */
  async findByVendor(vendorId) {
    return FoilsBlock.find({
      vendorName: vendorId,
      status: { $ne: 2 },
    }).populate(this.options.defaultPopulate);
  }

  /**
   * Find FoilsBlock by tool code
   * @param {string} toolCode - Tool code
   * @returns {Promise<Object>}
   */
  async findByToolCode(toolCode) {
    return FoilsBlock.findOne({
      toolCode,
      status: { $ne: 2 },
    }).populate(this.options.defaultPopulate);
  }
}

module.exports = new FoilsBlockService();
