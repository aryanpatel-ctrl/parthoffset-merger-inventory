const { Joi } = require('../../../validators');
const { ISSUE_RETURN_TARGETS } = require('../services/enums');
const { notAfterToday } = require('../../../core/utils/businessDate'); // today = company time zone, not UTC
const { ISSUE_STATUS } = require('../../../config/constants');

// Issue item schema
const issueItemSchema = Joi.object({
  itemType: Joi.string()
    .valid('paper', 'ink', 'films', 'packing', 'other')
    .required()
    .messages({
      'any.only': 'Item type must be one of: paper, ink, films, packing, other',
      'any.required': 'Item type is required',
    }),
  item: Joi.string()
    .pattern(/^[0-9a-fA-F]{24}$/)
    .allow(null, '')
    .messages({
      'string.pattern.base': 'Item must be a valid ObjectId',
    }),
  // Films / packing / other lines have no master item, so no model either (null)
  itemModel: Joi.string()
    .valid('Paper', 'InkAndChemical')
    .when('item', {
      is: Joi.exist().not(null, ''),
      then: Joi.required(),
      otherwise: Joi.optional().allow(null),
    }),
  itemCode: Joi.string().trim().allow('', null),
  itemName: Joi.string().trim().required().messages({
    'any.required': 'Item name is required',
    'string.empty': 'Item name cannot be empty',
  }),
  specification: Joi.string().trim().allow('', null),
  // Informational only: the service takes the requested / remaining quantity from the MR line itself
  requestedQty: Joi.number().min(0).allow(null),
  issuedQty: Joi.number().positive().required().messages({
    'number.positive': 'Issued quantity must be positive',
    'any.required': 'Issued quantity is required',
  }),
  unit: Joi.string().trim().required().messages({
    'any.required': 'Unit is required',
    'string.empty': 'Unit cannot be empty',
  }),
  inventoryStock: Joi.string()
    .pattern(/^[0-9a-fA-F]{24}$/)
    .allow(null, '')
    .messages({
      'string.pattern.base': 'Inventory stock must be a valid ObjectId',
    }),
  batchNumber: Joi.string().trim().allow('', null),
  fromLocation: Joi.string()
    .pattern(/^[0-9a-fA-F]{24}$/)
    .allow(null, '')
    .messages({
      'string.pattern.base': 'Location must be a valid ObjectId',
    }),
  locationName: Joi.string().trim().allow('', null),
  rate: Joi.number().min(0).default(0),
  // Worked out by the server from the item master / stock / MR line (B8); accepted so a form may echo them back
  conversionFactor: Joi.number().min(0).allow(null),
  stockUom: Joi.string().trim().allow('', null),
  stockQty: Joi.number().min(0).allow(null),
  mrItemIndex: Joi.number().integer().min(0).allow(null),
  // _id of the MR line (preferred over mrItemIndex)
  mrItemId: Joi.string().pattern(/^[0-9a-fA-F]{24}$/).allow(null, '').messages({
    'string.pattern.base': 'MR line must be a valid ObjectId',
  }),
  remarks: Joi.string().trim().allow('', null),
});

// Create issue schema
const createSchema = Joi.object({
  materialRequisition: Joi.string()
    .pattern(/^[0-9a-fA-F]{24}$/)
    .allow(null, '')
    .messages({
      'string.pattern.base': 'Material Requisition must be a valid ObjectId',
    }),
  jobCard: Joi.string()
    .pattern(/^[0-9a-fA-F]{24}$/)
    .allow(null, '')
    .messages({
      'string.pattern.base': 'Job Card must be a valid ObjectId',
    }),
  issueDate: Joi.date().iso().custom(notAfterToday).required().messages({
    'date.max': 'Issue date cannot be in the future',
    'any.required': 'Issue date is required',
  }),
  issueType: Joi.string()
    .valid('full', 'partial')
    .default('full'),
  issuedTo: Joi.string()
    .pattern(/^[0-9a-fA-F]{24}$/)
    .required()
    .messages({
      'string.pattern.base': 'Issued To must be a valid ObjectId',
      'any.required': 'Issued To is required',
    }),
  operator: Joi.string()
    .pattern(/^[0-9a-fA-F]{24}$/)
    .allow(null, '')
    .messages({
      'string.pattern.base': 'Operator must be a valid ObjectId',
    }),
  department: Joi.string()
    .pattern(/^[0-9a-fA-F]{24}$/)
    .allow(null, '')
    .messages({
      'string.pattern.base': 'Department must be a valid ObjectId',
    }),
  items: Joi.array().items(issueItemSchema).min(1).required().messages({
    'array.min': 'At least one item is required',
    'any.required': 'Items are required',
  }),
  remarks: Joi.string().trim().allow('', null),
  // Optional: one id per form submission, so a double click / retry returns the issue already created
  clientRequestId: Joi.string().trim().max(64).allow(null, ''),
});

// Update issue schema
const updateSchema = Joi.object({
  materialRequisition: Joi.string()
    .pattern(/^[0-9a-fA-F]{24}$/)
    .allow(null, ''),
  jobCard: Joi.string()
    .pattern(/^[0-9a-fA-F]{24}$/)
    .allow(null, ''),
  issueDate: Joi.date().iso().custom(notAfterToday),
  issueType: Joi.string().valid('full', 'partial'),
  issuedTo: Joi.string()
    .pattern(/^[0-9a-fA-F]{24}$/),
  operator: Joi.string()
    .pattern(/^[0-9a-fA-F]{24}$/)
    .allow(null, ''),
  department: Joi.string()
    .pattern(/^[0-9a-fA-F]{24}$/)
    .allow(null, ''),
  items: Joi.array().items(issueItemSchema).min(1),
  remarks: Joi.string().trim().allow('', null),
}).min(1).messages({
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

// Job Card ID parameter schema
const jobCardIdParamSchema = Joi.object({
  jobCardId: Joi.string()
    .pattern(/^[0-9a-fA-F]{24}$/)
    .required()
    .messages({
      'string.pattern.base': 'Invalid Job Card ID format',
      'any.required': 'Job Card ID is required',
    }),
});

// MR ID parameter schema
const mrIdParamSchema = Joi.object({
  mrId: Joi.string()
    .pattern(/^[0-9a-fA-F]{24}$/)
    .required()
    .messages({
      'string.pattern.base': 'Invalid MR ID format',
      'any.required': 'MR ID is required',
    }),
});

// Single return item schema
const returnItemSchema = Joi.object({
  itemIndex: Joi.number().integer().min(0).required().messages({
    'number.min': 'Item index cannot be negative',
    'any.required': 'Item index is required',
  }),
  returnQuantity: Joi.number().positive().messages({
    'number.positive': 'Return quantity must be positive',
  }),
  returnedQty: Joi.number().positive().messages({
    'number.positive': 'Returned quantity must be positive',
  }),
  reason: Joi.string().trim().allow('', null),
}).custom((value, helpers) => {
  // Accept either returnQuantity or returnedQty
  const qty = value.returnQuantity || value.returnedQty;
  if (!qty || qty <= 0) {
    return helpers.error('any.custom', { message: 'Return quantity is required and must be positive' });
  }
  // Normalize to returnedQty
  value.returnedQty = qty;
  return value;
});

// The return posts on its date (back-dated: the period lock applies); never a future date (India calendar day)
const returnDateSchema = Joi.date().iso().custom(notAfterToday).allow(null, '').messages({
  'date.max': 'The return date cannot be in the future',
  'date.base': 'The return date must be a valid date',
  'date.format': 'The return date must be a valid date',
});

// Return schema - supports both single item and bulk array (picked by the presence of items, so a wrong field
// gets its own message instead of "does not match any of the allowed types")
const returnSchema = Joi.alternatives().conditional(Joi.object({ items: Joi.exist() }).unknown(), {
  // Bulk mode: { returnDate, returnReason, items: [...] }
  then: Joi.object({
    returnDate: returnDateSchema,
    returnTo: Joi.string().valid(...ISSUE_RETURN_TARGETS.map((t) => t.value)).default('stock'),
    returnReason: Joi.string().trim().allow('', null),
    reason: Joi.string().trim().allow('', null),
    items: Joi.array().items(returnItemSchema).min(1).required().messages({
      'array.min': 'At least one return item is required',
      'any.required': 'Items are required for bulk return',
    }),
  }),
  // Single item mode: { itemIndex, returnedQty, reason }
  otherwise: Joi.object({
    returnDate: returnDateSchema,
    itemIndex: Joi.number().integer().min(0).required().messages({
      'number.min': 'Item index cannot be negative',
      'any.required': 'Item index is required',
    }),
    returnedQty: Joi.number().positive().required().messages({
      'number.positive': 'Returned quantity must be positive',
      'any.required': 'Returned quantity is required',
    }),
    reason: Joi.string().trim().allow('', null),
    returnTo: Joi.string().valid(...ISSUE_RETURN_TARGETS.map((t) => t.value)).default('stock'),
  }),
});

// Cancel schema
const cancelSchema = Joi.object({
  reason: Joi.string().trim().allow('', null),
});

// Cancel one return from the floor: /:id/returns/:returnIndex/cancel
const returnIndexParamSchema = Joi.object({
  id: Joi.string().pattern(/^[0-9a-fA-F]{24}$/).required().messages({ 'string.pattern.base': 'Invalid ID format' }),
  returnIndex: Joi.number().integer().min(0).required().messages({ 'number.base': 'Say which return to cancel', 'number.min': 'Say which return to cancel' }),
});
const cancelReturnSchema = Joi.object({
  reason: Joi.string().trim().min(5).max(500).required().messages({
    'any.required': 'Give the reason for cancelling the return',
    'string.min': 'Give the reason for cancelling the return (at least 5 characters)',
    'string.empty': 'Give the reason for cancelling the return',
  }),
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
  issueStatus: Joi.string().valid(...Object.values(ISSUE_STATUS)),
  jobCard: Joi.string().pattern(/^[0-9a-fA-F]{24}$/),
  materialRequisition: Joi.string().pattern(/^[0-9a-fA-F]{24}$/),
  issuedTo: Joi.string().pattern(/^[0-9a-fA-F]{24}$/),
  filter: Joi.string().allow('', null),
});

module.exports = {
  createSchema,
  updateSchema,
  idParamSchema,
  jobCardIdParamSchema,
  mrIdParamSchema,
  returnSchema,
  cancelSchema,
  returnIndexParamSchema,
  cancelReturnSchema,
  querySchema,
};
