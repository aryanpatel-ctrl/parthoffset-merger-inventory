const BaseService = require('../../../core/services').BaseService;
const Machine = require('../models').Machine;

/**
 * Machine Service
 * Handles all machine-related business logic
 */
class MachineService extends BaseService {
  constructor() {
    super(Machine, 'Machine', {
      // Deleted tab: deleted rows can be listed and opened (read-only), as before the merge
      showDeleted: true,
      searchFields: ['machineIdentifier', 'machineName', 'plateType', 'underDepartment', 'machineOperator'],
      dropdownSelect: '_id machineIdentifier machineName machineType underDepartment plateSizeLength plateSizeWidth status',
      dropdownSort: { machineName: 1 },
      defaultPopulate: ['createdBy'],
      softDelete: true,
    });
  }

}

module.exports = new MachineService();
