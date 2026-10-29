const { Joi, patterns } = require('../../../validators');

/**
 * Create machine validation schema
 */
const createMachineSchema = Joi.object({
  machineIdentifier: Joi.string().trim().max(100).required().messages({
    'string.empty': 'Machine Name is required',
    'any.required': 'Machine Name is required',
  }),
  machineName: Joi.string().trim().max(100).allow('', null),
  machineType: Joi.string().trim().max(100).allow('', null),
  plateType: Joi.string().trim().max(100).allow('', null),
  underDepartment: Joi.string().trim().max(100).allow('', null),
  machineSpeed: Joi.string().trim().max(50).allow('', null),
  machineOperator: Joi.string().trim().max(100).allow('', null),
  assistantOperator: Joi.string().trim().max(100).allow('', null),
  // For Printing machine - User List (stores user ID)
  userList: Joi.string().trim().max(50).allow('', null),
  // For Printing machine - Plate Size
  plateSizeLength: Joi.string().trim().max(50).allow('', null),
  plateSizeWidth: Joi.string().trim().max(50).allow('', null),
  gripper: Joi.string().trim().max(50).allow('', null),
  makeReadyTime: Joi.string().trim().max(50).allow('', null),
  jobChangeOverTime: Joi.string().trim().max(50).allow('', null),
  costPerHour: Joi.string().trim().max(50).allow('', null),
  maximumSheetSizeLength: Joi.string().trim().max(50).allow('', null),
  maximumSheetSizeWidth: Joi.string().trim().max(50).allow('', null),
  minimumSheetSizeLength: Joi.string().trim().max(50).allow('', null),
  minimumSheetSizeWidth: Joi.string().trim().max(50).allow('', null),
  status: patterns.status.default(1),
});

/**
 * Update machine validation schema
 */
const updateMachineSchema = Joi.object({
  machineIdentifier: Joi.string().trim().max(100).allow('', null),
  machineName: Joi.string().trim().max(100).allow('', null),
  machineType: Joi.string().trim().max(100).allow('', null),
  plateType: Joi.string().trim().max(100).allow('', null),
  underDepartment: Joi.string().trim().max(100).allow('', null),
  machineSpeed: Joi.string().trim().max(50).allow('', null),
  machineOperator: Joi.string().trim().max(100).allow('', null),
  assistantOperator: Joi.string().trim().max(100).allow('', null),
  // For Printing machine - User List (stores user ID)
  userList: Joi.string().trim().max(50).allow('', null),
  // For Printing machine - Plate Size
  plateSizeLength: Joi.string().trim().max(50).allow('', null),
  plateSizeWidth: Joi.string().trim().max(50).allow('', null),
  gripper: Joi.string().trim().max(50).allow('', null),
  makeReadyTime: Joi.string().trim().max(50).allow('', null),
  jobChangeOverTime: Joi.string().trim().max(50).allow('', null),
  costPerHour: Joi.string().trim().max(50).allow('', null),
  maximumSheetSizeLength: Joi.string().trim().max(50).allow('', null),
  maximumSheetSizeWidth: Joi.string().trim().max(50).allow('', null),
  minimumSheetSizeLength: Joi.string().trim().max(50).allow('', null),
  minimumSheetSizeWidth: Joi.string().trim().max(50).allow('', null),
  status: patterns.status,
});

module.exports = {
  createMachineSchema,
  updateMachineSchema,
};
