const BaseService = require('../../../core/services').BaseService;
const EmbossBlock = require('../models').EmbossBlock;

class EmbossBlockService extends BaseService {
  constructor() {
    super(EmbossBlock, 'EmbossBlock', {
      // Deleted tab: deleted rows can be listed and opened (read-only), as before the merge
      showDeleted: true,
      searchFields: ['toolCode', 'toolName', 'ref'],
      defaultPopulate: ['clientName', 'vendorName', 'createdBy', 'updatedBy'],
    });
  }

  /**
   * Find EmbossBlock by client
   * @param {string} clientId - Client ObjectId
   * @returns {Promise<Array>}
   */
  async findByClient(clientId) {
    return EmbossBlock.find({
      clientName: clientId,
      status: { $ne: 2 },
    }).populate(this.options.defaultPopulate);
  }

  /**
   * Find EmbossBlock by vendor
   * @param {string} vendorId - Vendor ObjectId
   * @returns {Promise<Array>}
   */
  async findByVendor(vendorId) {
    return EmbossBlock.find({
      vendorName: vendorId,
      status: { $ne: 2 },
    }).populate(this.options.defaultPopulate);
  }

  /**
   * Find EmbossBlock by tool code
   * @param {string} toolCode - Tool code
   * @returns {Promise<Object>}
   */
  async findByToolCode(toolCode) {
    return EmbossBlock.findOne({
      toolCode,
      status: { $ne: 2 },
    }).populate(this.options.defaultPopulate);
  }
}

module.exports = new EmbossBlockService();
