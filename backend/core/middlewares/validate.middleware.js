const { ERROR_CODES } = require('../config/constants');

/**
 * The top message of a refusal: the first field message ("reason length must be at least 5 characters long"),
 * so a toast that shows only `message` tells what is wrong; every message stays in errors[]
 */
const firstMessage = (details, fallback) => {
  const text = details && details[0] && details[0].message;
  return text ? String(text).replace(/"/g, '') : fallback;
};

// Routes whose schemas list every field they accept (inventory / manufacturing): cancelReason / isRevoked are not
// added back to their bodies (they are server-owned there)
const STRICT_BODY_ROUTES = /^\/admin\/(inventory|manufacturing)(\/|\?|$)/;

/** isRevoked as a boolean (true / false / "true" / "false"), or undefined */
const booleanOf = (v) => {
  if (v === true || v === 'true') return true;
  if (v === false || v === 'false') return false;
  return undefined;
};

/** Validation failures also go to logs/validation.log (best effort: never turns a 400 into a 500) */
const logValidationFailure = (req, errorFields) => {
  try {
    const fs = require('fs');
    const path = require('path');
    const dir = path.join(__dirname, '../../logs');
    fs.mkdirSync(dir, { recursive: true });
    fs.appendFileSync(path.join(dir, 'validation.log'), new Date().toISOString() + ' ' + require('../../middlewares/error.middleware').safeUrl(req.originalUrl) + ' ' + JSON.stringify(errorFields) + '\n');
  } catch (e) {
    // logging only
  }
};

/**
 * Validate request body against Joi schema
 * @param {Object} schema - Joi validation schema
 * @returns {Function} Express middleware
 */
const validate = (schema) => {
  return (req, res, next) => {
    // Cancel-with-reason fields travel with the body even where the schema does not list them (not on the
    // inventory / manufacturing routes); plain values only, never operator objects
    const keepCancelFields = !STRICT_BODY_ROUTES.test(req.originalUrl || '');
    const rawCancelReason = req.body?.cancelReason;
    const cancelReason = keepCancelFields && (typeof rawCancelReason === 'string' || rawCancelReason === null)
      ? rawCancelReason
      : undefined;
    const isRevoked = keepCancelFields ? booleanOf(req.body?.isRevoked) : undefined;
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
      console.log('\n❌ [Validation Error]', req.method, require('../../middlewares/error.middleware').safeUrl(req.originalUrl));
      errorFields.forEach((err) => console.log(`   - ${err.field}: ${err.message}`));
      logValidationFailure(req, errorFields);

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
    if (value && typeof value === 'object') {
      // A schema that validates these fields keeps its validated value
      if (cancelReason !== undefined && value.cancelReason === undefined) req.body.cancelReason = cancelReason;
      if (isRevoked !== undefined && value.isRevoked === undefined) req.body.isRevoked = isRevoked;
      if (expectedVersion !== undefined) req.body.__v = expectedVersion;
    }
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
