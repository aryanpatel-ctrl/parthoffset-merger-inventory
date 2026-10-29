const { Joi } = require('../../../validators');
const { ADJUSTMENT_TYPES } = require('../services/enums');
const { notAfterToday } = require('../../../core/utils/businessDate'); // today = company time zone, not UTC
const { ADJUSTMENT_STATUS, ADJUSTMENT_REASON } = require('../../../config/constants');

// Item schema for adjustment
const adjustmentItemSchema = Joi.object({
  itemType: Joi.string()
    .valid('paper', 'ink', 'films', 'packing', 'other')
    .default('other'),
  item: Joi.string()
    .pattern(/^[0-9a-fA-F]{24}$/)
    .allow(null, '')
    .messages({
      'string.pattern.base': 'Item must be a valid ObjectId',
    }),
  itemModel: Joi.string().valid('Paper', 'InkAndChemical', null).allow(null),
  itemName: Joi.string().trim().required().messages({
    'any.required': 'Item name is required',
    'string.empty': 'Item name cannot be empty',
  }),
  itemCode: Joi.string().trim().allow('', null),
  specification: Joi.string().trim().allow('', null),
  inventoryStock: Joi.string()
    .pattern(/^[0-9a-fA-F]{24}$/)
    .allow(null, '')
    .messages({
      'string.pattern.base': 'Inventory stock must be a valid ObjectId',
    }),
  location: Joi.string()
    .pattern(/^[0-9a-fA-F]{24}$/)
    .allow(null, '')
    .messages({
      'string.pattern.base': 'Location must be a valid ObjectId',
    }),
  locationName: Joi.string().trim().allow('', null),
  batchNumber: Joi.string().trim().allow('', null),
  systemQty: Joi.number().min(0).default(0),
  adjustmentQty: Joi.number().required().messages({
    'any.required': 'Adjustment quantity is required',
  }), // Can be positive or negative
  unit: Joi.string().trim().required().messages({
    'any.required': 'Unit is required',
    'string.empty': 'Unit cannot be empty',
  }),
  rate: Joi.number().min(0).default(0),
  remarks: Joi.string().trim().allow('', null),
});

// Create adjustment schema
const createSchema = Joi.object({
  adjustmentType: Joi.string()
    .valid(...ADJUSTMENT_TYPES)
    .default('correction'),
  adjustmentDate: Joi.date().iso().custom(notAfterToday).default(Date.now).messages({
    'date.max': 'Adjustment date cannot be in the future',
  }),
  reasonCode: Joi.string()
    .valid(...Object.values(ADJUSTMENT_REASON))
    .required()
    .messages({
      'any.required': 'Reason code is required',
      'any.only': `Reason code must be one of: ${Object.values(ADJUSTMENT_REASON).join(', ')}`,
    }),
  reasonDescription: Joi.string().trim().allow('', null),
  // adjustmentStatus is not accepted: a new adjustment is always a draft (see submit / approve / post)
  inventoryAudit: Joi.string()
    .pattern(/^[0-9a-fA-F]{24}$/)
    .allow(null, '')
    .messages({
      'string.pattern.base': 'Inventory audit must be a valid ObjectId',
    }),
  items: Joi.array().items(adjustmentItemSchema).min(1).required().messages({
    'array.min': 'At least one item is required',
    'any.required': 'Items are required',
  }),
  remarks: Joi.string().trim().allow('', null),
});

// Update adjustment schema
const updateSchema = Joi.object({
  adjustmentType: Joi.string()
    .valid(...ADJUSTMENT_TYPES),
  adjustmentDate: Joi.date().iso().custom(notAfterToday),
  // Status / approval / posting fields are not editable: they change only through
  // submit, approve, reject, post and cancel (unknown keys are stripped)
  reasonCode: Joi.string().valid(...Object.values(ADJUSTMENT_REASON)),
  reasonDescription: Joi.string().trim().allow('', null),
  inventoryAudit: Joi.string()
    .pattern(/^[0-9a-fA-F]{24}$/)
    .allow(null, ''),
  items: Joi.array().items(adjustmentItemSchema).min(1),
  remarks: Joi.string().trim().allow('', null),
})
  .min(1)
  .messages({
    'object.min': 'At least one field must be provided for update',
  });

// ID parameter schema
const idParamSchema = Joi.object({
  id: Joi.string()
    .pattern(/^[0-9a-fA-F]{24}$/)
    .required()
    .messages({
      'string.pattern.base': 'Invalid ID format',
      'any.required': 'ID is required',
    }),
});

// Audit ID parameter schema
const auditIdParamSchema = Joi.object({
  auditId: Joi.string()
    .pattern(/^[0-9a-fA-F]{24}$/)
    .required()
    .messages({
      'string.pattern.base': 'Invalid Audit ID format',
      'any.required': 'Audit ID is required',
    }),
});

// Reject schema
const rejectSchema = Joi.object({
  reason: Joi.string().trim().required().messages({
    'any.required': 'Rejection reason is required',
    'string.empty': 'Rejection reason cannot be empty',
  }),
});

// Cancel schema
const cancelSchema = Joi.object({
  reason: Joi.string().trim().allow('', null),
});

// Query schema for listing
const querySchema = Joi.object({
  page: Joi.number().integer().min(1).default(1),
  limit: Joi.number().integer().min(1).max(100).default(10),
  search: Joi.string().trim().allow('', null),
  sort: Joi.string().trim().allow('', null),
  status: Joi.alternatives().try(
    Joi.number().valid(0, 1, 2),
    Joi.string().valid('all', '0', '1', '2')
  ),
  adjustmentStatus: Joi.string().valid(...Object.values(ADJUSTMENT_STATUS)),
  reasonCode: Joi.string().valid(...Object.values(ADJUSTMENT_REASON)),
  fromDate: Joi.date().iso(),
  toDate: Joi.date().iso().min(Joi.ref('fromDate')),
  filter: Joi.string().allow('', null),
});

// Summary query schema
const summaryQuerySchema = Joi.object({
  fromDate: Joi.date().iso(),
  toDate: Joi.date().iso().min(Joi.ref('fromDate')),
});

module.exports = {
  createSchema,
  updateSchema,
  idParamSchema,
  auditIdParamSchema,
  rejectSchema,
  cancelSchema,
  querySchema,
  summaryQuerySchema,
};
