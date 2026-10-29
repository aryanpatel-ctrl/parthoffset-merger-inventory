const { ERROR_CODES } = require('../config/constants');

/**
 * The top message of a refusal: the first field message ("reason length must be at least 5 characters long"),
 * so a toast that shows only `message` tells what is wrong; every message stays in errors[]
 */
const firstMessage = (details, fallback) => {
  const text = details && details[0] && details[0].message;
  return text ? String(text).replace(/"/g, '') : fallback;
};

/**
 * Validate request body against Joi schema
 * @param {Object} schema - Joi validation schema
 * @returns {Function} Express middleware
 */
const validate = (schema) => {
  return (req, res, next) => {
    // The version the client loaded (optimistic concurrency, #63) travels with every body, outside the schema
    const expectedVersion = req.body && req.body.__v !== undefined ? req.body.__v : undefined;
    const { error, value } = schema.validate(req.body, {
      abortEarly: false,
      stripUnknown: true,
      convert: true,
    });

    if (error) {
      const errorMessages = error.details.map((detail) => detail.message);
      const errorFields = error.details.map((detail) => ({
        field: detail.path.join('.'),
        message: detail.message,
      }));

      // Log validation errors for debugging
      console.log('\n❌ [Validation Error]', req.method, require('./error.middleware').safeUrl(req.originalUrl));
      errorFields.forEach((err) => console.log(`   - ${err.field}: ${err.message}`));
      // A missing logs folder or a full disk never turns this 400 into a 500
      try {
        const dir = require('path').join(__dirname, '../logs');
        require('fs').mkdirSync(dir, { recursive: true });
        require('fs').appendFileSync(require('path').join(dir, 'validation.log'), new Date().toISOString() + ' ' + require('./error.middleware').safeUrl(req.originalUrl) + ' ' + JSON.stringify(errorFields) + '\n');
      } catch (e) { /* logging only */ }

      return res.status(400).json({
        status: false,
        message: firstMessage(error.details, 'Validation failed'),
        errorCode: ERROR_CODES.VALIDATION_ERROR,
        errors: errorMessages,
        errorFields: errorFields,
      });
    }

    // Replace body with validated/sanitized data
    req.body = value;
    if (expectedVersion !== undefined && value && typeof value === 'object') req.body.__v = expectedVersion;
    next();
  };
};

/**
 * Validate request params
 * @param {Object} schema - Joi validation schema
 * @returns {Function} Express middleware
 */
const validateParams = (schema) => {
  return (req, res, next) => {
    const { error, value } = schema.validate(req.params, {
      abortEarly: false,
    });

    if (error) {
      const errorMessages = error.details.map((detail) => detail.message);
      return res.status(400).json({
        status: false,
        message: firstMessage(error.details, 'Invalid parameters'),
        errorCode: ERROR_CODES.VALIDATION_ERROR,
        errors: errorMessages,
      });
    }

    req.params = value;
    next();
  };
};

/**
 * Validate request query
 * @param {Object} schema - Joi validation schema
 * @returns {Function} Express middleware
 */
const validateQuery = (schema) => {
  return (req, res, next) => {
    const { error, value } = schema.validate(req.query, {
      abortEarly: false,
      stripUnknown: true,
    });

    if (error) {
      const errorMessages = error.details.map((detail) => detail.message);
      return res.status(400).json({
        status: false,
        message: firstMessage(error.details, 'Invalid query parameters'),
        errorCode: ERROR_CODES.VALIDATION_ERROR,
        errors: errorMessages,
      });
    }

    req.query = value;
    next();
  };
};

module.exports = { validate, validateParams, validateQuery };
