const { Joi } = require('../../../validators');
const { notAfterToday } = require('../../../core/utils/businessDate'); // today = company time zone, not UTC
const { CHALLAN_STATUS } = require('../../../config/constants');

// Challan item schema for outward
const outwardItemSchema = Joi.object({
  itemType: Joi.string()
    .valid('paper', 'ink', 'films', 'packing', 'other')
    .default('other'),
  itemName: Joi.string().trim().required().messages({
    'any.required': 'Item name is required',
    'string.empty': 'Item name cannot be empty',
  }),
  specification: Joi.string().trim().allow('', null),
  batchNumber: Joi.string().trim().allow('', null),
  sentQty: Joi.number().positive().required().messages({
    'number.positive': 'Sent quantity must be positive',
    'any.required': 'Sent quantity is required',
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
  fromLocation: Joi.string()
    .pattern(/^[0-9a-fA-F]{24}$/)
    .allow(null, '')
    .messages({
      'string.pattern.base': 'Location must be a valid ObjectId',
    }),
  rate: Joi.number().min(0).default(0),
  remarks: Joi.string().trim().allow('', null),
});

// Challan item schema for inward
const inwardItemSchema = Joi.object({
  itemType: Joi.string()
    .valid('paper', 'ink', 'films', 'packing', 'other')
    .default('other'),
  itemName: Joi.string().trim().required().messages({
    'any.required': 'Item name is required',
    'string.empty': 'Item name cannot be empty',
  }),
  specification: Joi.string().trim().allow('', null),
  batchNumber: Joi.string().trim().allow('', null),
  sentQty: Joi.number().min(0).default(0),
  receivedQty: Joi.number().min(0).required().messages({
    'number.min': 'Received quantity cannot be negative',
    'any.required': 'Received quantity is required',
  }),
  goodQty: Joi.number().min(0).required().messages({
    'number.min': 'Good quantity cannot be negative',
    'any.required': 'Good quantity is required',
  }),
  rejectedQty: Joi.number().min(0).default(0),
  unit: Joi.string().trim().required().messages({
    'any.required': 'Unit is required',
    'string.empty': 'Unit cannot be empty',
  }),
  inventoryStock: Joi.string()
    .pattern(/^[0-9a-fA-F]{24}$/)
    .allow(null, ''),
  toLocation: Joi.string()
    .pattern(/^[0-9a-fA-F]{24}$/)
    .allow(null, ''),
  rate: Joi.number().min(0).default(0),
  remarks: Joi.string().trim().allow('', null),
});

// Create outward challan schema
const createOutwardSchema = Joi.object({
  jobCard: Joi.string()
    .pattern(/^[0-9a-fA-F]{24}$/)
    .allow(null, '')
    .messages({
      'string.pattern.base': 'Job Card must be a valid ObjectId',
    }),
  vendor: Joi.string()
    .pattern(/^[0-9a-fA-F]{24}$/)
    .required()
    .messages({
      'string.pattern.base': 'Vendor must be a valid ObjectId',
      'any.required': 'Vendor is required',
    }),
  process: Joi.string().trim().required().messages({
    'any.required': 'Process is required',
    'string.empty': 'Process cannot be empty',
  }),
  processType: Joi.string()
    .valid('lamination', 'die_cutting', 'foil_stamping', 'embossing', 'uv_coating', 'binding', 'varnishing', 'other')
    .allow(null, ''),
  processDescription: Joi.string().trim().allow('', null),
  wastagePercent: Joi.number().min(0).max(100).default(0),
  challanDate: Joi.date().iso().custom(notAfterToday).required().messages({
    'date.max': 'Challan date cannot be in the future',
    'any.required': 'Challan date is required',
  }),
  expectedReturnDate: Joi.date().iso().min(Joi.ref('challanDate')).allow(null),
  items: Joi.array().items(outwardItemSchema).min(1).required().messages({
    'array.min': 'At least one item is required',
    'any.required': 'Items are required',
  }),
  jobWorkCharges: Joi.number().min(0).default(0),
  remarks: Joi.string().trim().allow('', null),
});

// Create inward challan schema
const createInwardSchema = Joi.object({
  outwardChallanRef: Joi.string()
    .pattern(/^[0-9a-fA-F]{24}$/)
    .required()
    .messages({
      'string.pattern.base': 'Outward challan reference must be a valid ObjectId',
      'any.required': 'Outward challan reference is required',
    }),
  challanDate: Joi.date().iso().custom(notAfterToday).required().messages({
    'date.max': 'Challan date cannot be in the future',
    'any.required': 'Challan date is required',
  }),
  items: Joi.array().items(inwardItemSchema).min(1).messages({
    'array.min': 'At least one item is required',
  }),
  jobWorkCharges: Joi.number().min(0).default(0),
  remarks: Joi.string().trim().allow('', null),
});

// Update challan schema
const updateSchema = Joi.object({
  process: Joi.string().trim(),
  processType: Joi.string()
    .valid('lamination', 'die_cutting', 'foil_stamping', 'embossing', 'uv_coating', 'binding', 'varnishing', 'other')
    .allow(null, ''),
  processDescription: Joi.string().trim().allow('', null),
  wastagePercent: Joi.number().min(0).max(100),
  challanDate: Joi.date().iso().custom(notAfterToday),
  expectedReturnDate: Joi.date().iso().allow(null),
  items: Joi.array().items(
    Joi.alternatives().try(outwardItemSchema, inwardItemSchema)
  ).min(1),
  jobWorkCharges: Joi.number().min(0),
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

// Vendor ID parameter schema
const vendorIdParamSchema = Joi.object({
  vendorId: Joi.string()
    .pattern(/^[0-9a-fA-F]{24}$/)
    .required()
    .messages({
      'string.pattern.base': 'Invalid Vendor ID format',
      'any.required': 'Vendor ID is required',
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

// Update status schema
const updateStatusSchema = Joi.object({
  status: Joi.string()
    .valid(CHALLAN_STATUS.IN_PROCESS, CHALLAN_STATUS.READY)
    .required()
    .messages({
      'any.only': 'Status must be either in_process or ready',
      'any.required': 'Status is required',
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
    Joi.number().valid(0, 1, 2, 3),
    Joi.string().valid('all', '0', '1', '2')
  ),
  challanType: Joi.string().valid('outward', 'inward'),
  challanStatus: Joi.string().valid(...Object.values(CHALLAN_STATUS)),
  vendor: Joi.string().pattern(/^[0-9a-fA-F]{24}$/),
  vendorId: Joi.string().pattern(/^[0-9a-fA-F]{24}$/),
  jobCard: Joi.string().pattern(/^[0-9a-fA-F]{24}$/),
  filter: Joi.string().allow('', null),
});

module.exports = {
  createOutwardSchema,
  createInwardSchema,
  updateSchema,
  idParamSchema,
  vendorIdParamSchema,
  jobCardIdParamSchema,
  updateStatusSchema,
  cancelSchema,
  querySchema,
};
