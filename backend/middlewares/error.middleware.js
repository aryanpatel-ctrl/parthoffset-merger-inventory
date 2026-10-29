const ApiError = require('../utils/ApiError');
const logger = require('../utils/logger');
const { ERROR_CODES } = require('../config/constants');

/**
 * A URL as it may be logged or shown: never a secret that travels in it. ?token= (download links, artwork approval
 * links) and other token parameters, the supplier link tokens (/vendor-quote|po|return/<token>), the plate download
 * tokens, and any other token-like path part: a JWT, or 32+ random characters with a digit in them (a 24-character
 * record id and a long route name stay readable). Used by the request log (app.js morgan), the error log and the
 * "Route not found" message (review finding 2026-10-29).
 */
const safeUrl = (url = '') => String(url)
  .replace(/([?&](?:token|access_token|accessToken|refresh_token|refreshToken)=)[^&#]*/gi, '$1[hidden]')
  .replace(/^(\/vendor-(?:quote|po|return)(?:\/api)?\/)[^/?#]+/i, '$1[hidden]')
  .replace(/^(\/(?:plate|foils?|emboss|printing-plate|coating-plate)\/download\/[^/?#]+\/)[^/?#]+/i, '$1[hidden]')
  .replace(/eyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]*/g, '[hidden]')
  .replace(/\/(?=[A-Za-z0-9_-]{32,}(?:[/?#]|$))(?=[A-Za-z_-]*\d)[A-Za-z0-9_-]+/g, '/[hidden]');

// Field path for a message: "items.0.quantity" → "items.0.quantity", "_id" → "id"
const fieldName = (path) => (!path || path === '_id' ? 'id' : String(path));

/** A Mongoose validation error as one short line, without the internal "Cast to ObjectId failed for value …" text */
const validationMessage = (err) => {
  const lines = Object.values(err.errors || {}).map((e) => {
    if (e?.name === 'CastError' || e?.kind === 'ObjectId' || /^Cast to /.test(e?.message || '')) return `Invalid value for ${fieldName(e.path)}`;
    if (e?.kind === 'required') return `${fieldName(e.path)} is required`;
    if (e?.kind === 'enum') return `Invalid value for ${fieldName(e.path)}`;
    // Custom validator / min / max messages are written for people; Mongoose default ones mention "Path `x`"
    return String(e?.message || 'Invalid value').replace(/^Path `([^`]+)`/, '$1').replace(/^Validator failed for path `([^`]+)`.*$/, 'Invalid value for $1');
  });
  return lines.length ? `Validation failed: ${[...new Set(lines)].join(', ')}` : 'Validation failed';
};

// Errors that are bugs, not messages for people: a 500 with a fixed text (the details go to the log)
const INTERNAL_ERROR_NAMES = new Set(['TypeError', 'ReferenceError', 'RangeError', 'SyntaxError', 'EvalError', 'URIError', 'MongoServerError', 'MongoError', 'MongooseError', 'MissingSchemaError', 'OverwriteModelError']);

/** "clientName" → "Client Name" */
const formatFieldLabel = (field) =>
  String(field || '')
    .replace(/([A-Z])/g, ' $1')
    .replace(/[_-]+/g, ' ')
    .trim()
    .replace(/^./, (s) => s.toUpperCase());

/** Duplicate-key message for a field ("Role name already exists", "Client Name already exists") */
const buildDuplicateMessage = (field) => {
  const normalizedField = String(field || '');
  if (!normalizedField) return 'This value already exists.';

  if (normalizedField === 'permissionValue' || normalizedField === 'permissionName') {
    return 'Permission already exists';
  }

  if (normalizedField === 'roleName') {
    return 'Role name already exists';
  }

  return `${formatFieldLabel(normalizedField)} already exists`;
};

/** A unique-index refusal (code 11000, or a wrapped error whose text says "duplicate key") */
const isDuplicateKey = (err, message) => err.code === 11000 || /duplicate key/i.test(String(message || err.message || ''));

/** Message of a unique-index refusal: inventory documents say what to do; other fields name the field */
const duplicateMessage = (err, message) => {
  const keys = Object.keys(err.keyPattern || err.keyValue || {});
  if (keys.includes('challanNumber')) {
    return `A GRN for supplier challan ${err.keyValue?.challanNumber || ''} already exists. Open that GRN instead of receiving the same challan twice.`.replace('  ', ' ');
  }
  if (keys.includes('purchaseReturn')) return 'A debit note was already raised for this purchase return by another user. Reload to see it.';
  if (keys.includes('sourcePurchaseReturn')) return 'The urgent re-order MR for this purchase return already exists. Reload to see it.';
  if (keys.includes('vendorRFQ') && keys.includes('supplier')) return "This supplier's quotation for the RFQ was already recorded. Reload to see it.";
  const field = keys[0]
    || (typeof message === 'string' ? (message.match(/dup key:\s*\{\s*([^:]+):/i)?.[1] || '').replace(/['"]/g, '').trim() : '');
  return buildDuplicateMessage(field);
};

/**
 * Convert non-ApiError errors to ApiError
 */
const errorConverter = (err, req, res, next) => {
  let error = err;

  if (!(error instanceof ApiError)) {
    if (error.name === 'CastError') {
      // Bad ObjectId / number in a URL or body (Mongoose cast)
      error = new ApiError(`Invalid ${fieldName(error.path)}`, 400, error.kind === 'ObjectId' ? ERROR_CODES.INVALID_ID : ERROR_CODES.VALIDATION_ERROR);
    } else if (error.name === 'ValidationError' && error.errors) {
      error = new ApiError(validationMessage(error), 400, ERROR_CODES.VALIDATION_ERROR);
    } else if (error.name === 'StrictModeError' || error.name === 'ObjectParameterError' || error.name === 'StrictPopulateError') {
      error = new ApiError('Invalid request', 400, ERROR_CODES.VALIDATION_ERROR);
    } else if (error.name === 'BSONError' || error.name === 'BSONTypeError') {
      // new ObjectId('abc'): "input must be a 24 character hex string …"
      error = new ApiError('Invalid id', 400, ERROR_CODES.INVALID_ID);
    } else if (error.type === 'entity.parse.failed') {
      error = new ApiError('The request body is not valid JSON', 400, ERROR_CODES.VALIDATION_ERROR);
    } else if (error.type === 'entity.too.large') {
      error = new ApiError('The request is too large', 413, ERROR_CODES.VALIDATION_ERROR);
    } else if (error.name === 'TokenExpiredError') {
      error = new ApiError('Token expired', 401, ERROR_CODES.TOKEN_EXPIRED);
    } else if (error.name === 'JsonWebTokenError' || error.name === 'NotBeforeError') {
      error = new ApiError('Invalid token', 401, ERROR_CODES.INVALID_TOKEN);
    } else if (error.name === 'VersionError') {
      // Mongoose optimistic concurrency (#63): the document changed between load and save
      error = new ApiError('This document was changed by someone else after you opened it. Reload to see their changes.', 409, ERROR_CODES.VERSION_CONFLICT);
    } else if (isDuplicateKey(error)) {
      // Unique index: the last barrier against two users doing the same thing at once (#63)
      error = new ApiError(duplicateMessage(error, error.message), 409, ERROR_CODES.ALREADY_EXISTS);
    } else {
      const given = Number(error.statusCode || error.status);
      const statusCode = Number.isInteger(given) && given >= 400 && given <= 599 ? given : 500;
      // A bug (TypeError, a database driver error …) never shows its internal text
      const internal = statusCode >= 500 && (INTERNAL_ERROR_NAMES.has(error.name) || error.name?.startsWith('Mongo') || error.name?.startsWith('BSON'));
      const message = internal ? 'Internal Server Error' : (error.message || 'Internal Server Error');
      // Errors from core/utils/ApiError (another class) keep their own code
      const converted = new ApiError(message, statusCode, error.errorCode || ERROR_CODES.INTERNAL_ERROR);
      converted.stack = error.stack; // the log keeps where it really happened
      error = converted;
    }
    // Field-level messages travel on to the response
    if (err.errorFields) error.errorFields = err.errorFields;
  }

  next(error);
};

/**
 * Handle specific error types
 */
const errorHandler = (err, req, res, next) => {
  let { statusCode, message, errorCode } = err;

  // Mongoose validation error
  if (err.name === 'ValidationError' && err.errors) {
    statusCode = 400;
    errorCode = ERROR_CODES.VALIDATION_ERROR;
    message = validationMessage(err);
  }

  // Mongoose duplicate key error (unique indexes are the last barrier against two users doing the same thing)
  if (err.code === 11000 || /duplicate key/i.test(message || '')) {
    statusCode = 409;
    errorCode = ERROR_CODES.ALREADY_EXISTS;
    message = duplicateMessage(err, message);
  }

  // Mongoose optimistic concurrency: the document changed between load and save (#63)
  if (err.name === 'VersionError') {
    statusCode = 409;
    errorCode = ERROR_CODES.VERSION_CONFLICT;
    message = 'This document was changed by someone else after you opened it. Reload to see their changes.';
  }

  // Mongoose cast error (invalid ObjectId / field type): the path only, never the value or Mongoose's own text
  if (err.name === 'CastError') {
    statusCode = 400;
    errorCode = ERROR_CODES.VALIDATION_ERROR;
    message = `Invalid ${fieldName(err.path)}`;
  }

  // JWT errors
  if (err.name === 'JsonWebTokenError') {
    statusCode = 401;
    errorCode = ERROR_CODES.UNAUTHORIZED;
    message = 'Invalid token';
  }

  if (err.name === 'TokenExpiredError') {
    statusCode = 401;
    errorCode = ERROR_CODES.UNAUTHORIZED;
    message = 'Token expired';
  }

  // Log error
  logger.error(message, {
    errorCode,
    statusCode,
    path: safeUrl(req.path),
    method: req.method,
    userId: req.user?._id || req.user || 'anonymous',
    ip: req.ip,
    stack: err.stack,
  });

  // Send response
  const response = {
    status: false,
    message,
    errorCode,
    ...(err.errorFields && { errorFields: err.errorFields }),
  };

  if (process.env.NODE_ENV === 'development') {
    response.stack = err.stack;
  }

  res.status(statusCode).json(response);
};

/**
 * Handle 404 errors. The URL is masked (safeUrl): the message is logged and answered, and a mistyped supplier link or
 * ?token= download link would otherwise put its token in the logs
 */
const notFoundHandler = (req, res, next) => {
  next(ApiError.notFound(`Route not found: ${req.method} ${safeUrl(req.originalUrl)}`));
};

module.exports = {
  errorConverter,
  errorHandler,
  notFoundHandler,
  safeUrl,
};
