const Joi = require('joi');

/**
 * Custom ObjectId validator that accepts both:
 * - String ID: "507f1f77bcf86cd799439011"
 * - Populated object: { _id: "507f1f77bcf86cd799439011", name: "John" }
 * Automatically extracts and returns just the ID string.
 */
const objectIdSchema = Joi.alternatives()
  .try(
    // Accept string ID directly
    Joi.string().regex(/^[0-9a-fA-F]{24}$/),
    // Accept object with _id or id field, extract the ID
    Joi.object().custom((value, helpers) => {
      const id = value?._id || value?.id;
      if (id && typeof id === 'string' && /^[0-9a-fA-F]{24}$/.test(id)) {
        return id; // Return just the ID string
      }
      if (id && typeof id === 'object' && id.toString) {
        const strId = id.toString();
        if (/^[0-9a-fA-F]{24}$/.test(strId)) {
          return strId;
        }
      }
      return helpers.error('any.invalid');
    })
  )
  .messages({
    'alternatives.match': '{{#label}} must be a valid ID',
    'any.invalid': '{{#label}} must be a valid ID',
  });

/**
 * Common validation patterns
 */
const patterns = {
  // MongoDB ObjectId - accepts both string and populated objects
  objectId: objectIdSchema,

  // Email
  email: Joi.string().email().lowercase().trim().messages({
    'string.email': '{{#label}} must be a valid email address',
  }),

  // Password
  password: Joi.string().min(6).max(100).messages({
    'string.min': '{{#label}} must be at least 6 characters',
    'string.max': '{{#label}} must be at most 100 characters',
  }),

  // Phone number
  phone: Joi.string()
    .regex(/^[0-9]{10,15}$/)
    .messages({
      'string.pattern.base': '{{#label}} must be a valid phone number',
    }),

  // Name
  name: Joi.string().trim().min(1).max(100).messages({
    'string.min': '{{#label}} is required',
    'string.max': '{{#label}} must be at most 100 characters',
  }),

  // Short text
  text: Joi.string().trim().max(500),

  // Long text
  longText: Joi.string().trim().max(5000),

  // Positive number
  positiveNumber: Joi.number().positive(),

  // Non-negative number
  nonNegativeNumber: Joi.number().min(0),

  // Status
  status: Joi.number().valid(0, 1, 2, 3),

  // Date
  date: Joi.date().iso(),

  // Boolean
  boolean: Joi.boolean(),

  // URL
  url: Joi.string().uri(),

  // GST Number (Indian)
  gstNo: Joi.string()
    .length(15)
    .uppercase()
    .regex(/^[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z]{1}[1-9A-Z]{1}Z[0-9A-Z]{1}$/)
    .messages({
      'string.pattern.base': '{{#label}} must be a valid GST number',
    }),

  // PAN Number (Indian)
  pan: Joi.string()
    .length(10)
    .uppercase()
    .regex(/^[A-Z]{5}[0-9]{4}[A-Z]{1}$/)
    .messages({
      'string.pattern.base': '{{#label}} must be a valid PAN number',
    }),

  // Pincode (Generic string to support international and empty values)
  pincode: Joi.string().allow('', null).max(20).messages({
    'string.max': '{{#label}} must be at most 20 characters',
  }),
};

/**
 * Common query validation schema
 */
const querySchema = Joi.object({
  page: Joi.number().integer().min(1).default(1),
  limit: Joi.number().integer().min(1).max(100).default(10),
  search: Joi.string().trim().max(100),
  sort: Joi.string().trim().max(100),
  filter: Joi.string(),
  status: Joi.alternatives().try(
    Joi.number().valid(0, 1, 2, 3),
    Joi.string().valid('all')
  ),
  populate: Joi.string(),
});

/**
 * ID parameter validation schema
 */
const idParamSchema = Joi.object({
  id: patterns.objectId.required(),
});

module.exports = {
  Joi,
  patterns,
  querySchema,
  idParamSchema,
};
