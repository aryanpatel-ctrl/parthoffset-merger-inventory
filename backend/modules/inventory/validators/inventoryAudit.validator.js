const { Joi } = require('../../../validators');
const { notAfterToday } = require('../../../core/utils/businessDate'); // today = company time zone, not UTC
const { AUDIT_STATUS } = require('../../../config/constants');

// Create audit schema
const createSchema = Joi.object({
  auditTitle: Joi.string().trim().required().messages({
    'any.required': 'Audit title is required',
    'string.empty': 'Audit title cannot be empty',
  }),
  auditDate: Joi.date().iso().custom(notAfterToday).default(Date.now).messages({
    'date.max': 'Audit date cannot be in the future',
  }),
  auditType: Joi.string()
    .valid('full', 'partial', 'cycle', 'spot')
    .default('full')
    .messages({
      'any.only': 'Audit type must be one of: full, partial, cycle, spot',
    }),
  locations: Joi.array()
    .items(
      Joi.string()
        .pattern(/^[0-9a-fA-F]{24}$/)
        .messages({
          'string.pattern.base': 'Each location must be a valid ObjectId',
        })
    )
    .default([]),
  itemTypes: Joi.array()
    .items(
      Joi.string().valid(
        'paper',
        'ink',
        'films',
        'packing',
        'other'
      )
    )
    .default([]),
  conductedBy: Joi.array()
    .items(
      Joi.string()
        .pattern(/^[0-9a-fA-F]{24}$/)
        .messages({
          'string.pattern.base': 'Each user must be a valid ObjectId',
        })
    )
    .default([]),
  supervisedBy: Joi.string()
    .pattern(/^[0-9a-fA-F]{24}$/)
    .allow(null, '')
    .messages({
      'string.pattern.base': 'Supervisor must be a valid ObjectId',
    }),
  remarks: Joi.string().trim().allow('', null),
});

// Update audit schema
const updateSchema = Joi.object({
  auditTitle: Joi.string().trim(),
  auditDate: Joi.date().iso().custom(notAfterToday),
  auditType: Joi.string().valid('full', 'partial', 'cycle', 'spot'),
  locations: Joi.array().items(
    Joi.string().pattern(/^[0-9a-fA-F]{24}$/)
  ),
  itemTypes: Joi.array().items(
    Joi.string().valid(
      'paper',
      'ink',
      'films',
      'packing',
      'other'
    )
  ),
  conductedBy: Joi.array().items(
    Joi.string().pattern(/^[0-9a-fA-F]{24}$/)
  ),
  supervisedBy: Joi.string()
    .pattern(/^[0-9a-fA-F]{24}$/)
    .allow(null, ''),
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

// ID and item index parameter schema
const idItemIndexParamSchema = Joi.object({
  id: Joi.string()
    .pattern(/^[0-9a-fA-F]{24}$/)
    .required()
    .messages({
      'string.pattern.base': 'Invalid ID format',
      'any.required': 'ID is required',
    }),
  itemIndex: Joi.number().integer().min(0).required().messages({
    'number.min': 'Item index must be 0 or greater',
    'any.required': 'Item index is required',
  }),
});

// Record count schema
const recordCountSchema = Joi.object({
  physicalQty: Joi.number().min(0).required().messages({
    'number.min': 'Physical quantity cannot be negative',
    'any.required': 'Physical quantity is required',
  }),
  remarks: Joi.string().trim().allow('', null),
});

// Record recount schema
const recordRecountSchema = Joi.object({
  recountQty: Joi.number().min(0).required().messages({
    'number.min': 'Recount quantity cannot be negative',
    'any.required': 'Recount quantity is required',
  }),
  remarks: Joi.string().trim().allow('', null),
});

// Bulk count item schema
const bulkCountItemSchema = Joi.object({
  itemIndex: Joi.number().integer().min(0).required().messages({
    'number.min': 'Item index must be 0 or greater',
    'any.required': 'Item index is required',
  }),
  physicalQty: Joi.number().min(0).required().messages({
    'number.min': 'Physical quantity cannot be negative',
    'any.required': 'Physical quantity is required',
  }),
  remarks: Joi.string().trim().allow('', null),
});

// Bulk count schema
const bulkCountSchema = Joi.object({
  counts: Joi.array().items(bulkCountItemSchema).min(1).required().messages({
    'array.min': 'At least one count is required',
    'any.required': 'Counts are required',
  }),
});

// Complete review schema
const completeReviewSchema = Joi.object({
  remarks: Joi.string().trim().allow('', null),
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
  auditStatus: Joi.string().valid(...Object.values(AUDIT_STATUS)),
  auditType: Joi.string().valid('full', 'partial', 'cycle', 'spot'),
  fromDate: Joi.date().iso(),
  toDate: Joi.date().iso().min(Joi.ref('fromDate')),
  filter: Joi.string().allow('', null),
});

module.exports = {
  createSchema,
  updateSchema,
  idParamSchema,
  idItemIndexParamSchema,
  recordCountSchema,
  recordRecountSchema,
  bulkCountSchema,
  completeReviewSchema,
  cancelSchema,
  querySchema,
};
