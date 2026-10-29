const ApiError = require('../utils/ApiError');
const logger = require('../utils/logger');
const { ERROR_CODES } = require('../config/constants');

/**
 * Convert non-ApiError errors to ApiError
 */
const errorConverter = (err, req, res, next) => {
  let error = err;

  if (!(error instanceof ApiError)) {
    const statusCode = error.statusCode || 500;
    const message = error.message || 'Internal Server Error';
    error = new ApiError(message, statusCode, ERROR_CODES.INTERNAL_ERROR);
    if (err.errorFields) error.errorFields = err.errorFields;
  }

  next(error);
};

/**
 * Handle specific error types
 */
const errorHandler = (err, req, res, next) => {
  let { statusCode, message, errorCode } = err;

  const formatFieldLabel = (field) =>
    String(field || "")
      .replace(/([A-Z])/g, " $1")
      .replace(/[_-]+/g, " ")
      .trim()
      .replace(/^./, (s) => s.toUpperCase());

  const buildDuplicateMessage = (field) => {
    const normalizedField = String(field || "");
    if (!normalizedField) return "This value already exists.";

    if (normalizedField === "permissionValue" || normalizedField === "permissionName") {
      return "Permission already exists";
    }

    if (normalizedField === "roleName") {
      return "Role name already exists";
    }

    return `${formatFieldLabel(normalizedField)} already exists`;
  };

  const duplicateField =
    Object.keys(err.keyValue || {})[0] ||
    (typeof message === "string"
      ? (message.match(/dup key:\s*\{\s*([^:]+):/i)?.[1] || "").replace(/['"]/g, "").trim()
      : "");

  // Mongoose validation error
  if (err.name === 'ValidationError') {
    statusCode = 400;
    errorCode = ERROR_CODES.VALIDATION_ERROR;
    const errors = Object.values(err.errors).map((e) => e.message);
    message = `Validation failed: ${errors.join(', ')}`;
  }

  // Mongoose duplicate key error
  if (err.code === 11000 || /duplicate key/i.test(message || "")) {
    statusCode = 409;
    errorCode = ERROR_CODES.ALREADY_EXISTS;
    message = buildDuplicateMessage(duplicateField);
  }

  // Mongoose cast error (invalid ObjectId / field type)
  if (err.name === 'CastError') {
    statusCode = 400;
    errorCode = ERROR_CODES.VALIDATION_ERROR;
    const fieldLabel = err.path ? formatFieldLabel(err.path) : 'parameter';
    const valText = err.value !== undefined ? (typeof err.value === 'object' ? JSON.stringify(err.value) : err.value) : 'value';
    message = `Invalid ${fieldLabel}: ${valText}`;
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
    path: req.path,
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
 * Handle 404 errors
 */
const notFoundHandler = (req, res, next) => {
  next(ApiError.notFound(`Route not found: ${req.method} ${req.originalUrl}`));
};

module.exports = {
  errorConverter,
  errorHandler,
  notFoundHandler,
};
