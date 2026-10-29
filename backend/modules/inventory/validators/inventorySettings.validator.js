const { Joi, patterns } = require('../../../validators');

/**
 * Inventory Settings Validator
 * Validates settings updates to ensure data integrity
 */

// Valid categories for settings
const VALID_CATEGORIES = ['approval', 'notification', 'numbering', 'stock', 'general'];
const VALID_VALUE_TYPES = ['string', 'number', 'boolean', 'object', 'array'];

/**
 * Setting key parameter schema
 */
const keyParamSchema = Joi.object({
  key: Joi.string().trim().min(1).max(100).required().messages({
    'string.empty': 'Setting key is required',
    'string.max': 'Setting key must be at most 100 characters',
  }),
});

/**
 * Update single setting schema
 * Used for PUT /:key
 * Controller expects: { value: ... }
 */
const updateSettingSchema = Joi.object({
  value: Joi.alternatives()
    .try(
      Joi.string().allow(''),
      Joi.number(),
      Joi.boolean(),
      Joi.object(),
      Joi.array()
    )
    .required()
    .messages({
      'any.required': 'Setting value is required',
    }),
});

/**
 * Update multiple settings schema
 * Used for PUT / (bulk update)
 * Accepts settings directly: { key1: value1, key2: value2, ... }
 */
const updateBulkSettingsSchema = Joi.object()
  .pattern(
    Joi.string().trim().min(1).max(100),
    Joi.alternatives().try(
      Joi.string().allow(''),
      Joi.number(),
      Joi.boolean(),
      Joi.object(),
      Joi.array()
    )
  )
  .min(1)
  .messages({
    'object.min': 'At least one setting must be provided',
  });

/**
 * Create setting schema (for admin/seeding)
 */
const createSettingSchema = Joi.object({
  settingKey: Joi.string().trim().min(1).max(100).required().messages({
    'string.empty': 'Setting key is required',
    'string.max': 'Setting key must be at most 100 characters',
  }),
  settingValue: Joi.alternatives()
    .try(
      Joi.string().allow(''),
      Joi.number(),
      Joi.boolean(),
      Joi.object(),
      Joi.array()
    )
    .required(),
  category: Joi.string()
    .valid(...VALID_CATEGORIES)
    .required()
    .messages({
      'any.only': `Category must be one of: ${VALID_CATEGORIES.join(', ')}`,
    }),
  description: Joi.string().trim().max(500).allow('', null),
  valueType: Joi.string()
    .valid(...VALID_VALUE_TYPES)
    .default('string')
    .messages({
      'any.only': `Value type must be one of: ${VALID_VALUE_TYPES.join(', ')}`,
    }),
  isEditable: Joi.boolean().default(true),
  status: patterns.status.default(1),
});

module.exports = {
  keyParamSchema,
  updateSettingSchema,
  updateBulkSettingsSchema,
  createSettingSchema,
  VALID_CATEGORIES,
  VALID_VALUE_TYPES,
};
