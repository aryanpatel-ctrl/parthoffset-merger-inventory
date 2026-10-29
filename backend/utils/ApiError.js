const { ERROR_CODES } = require('../config/constants');

class ApiError extends Error {
  constructor(message, statusCode, errorCode = ERROR_CODES.INTERNAL_ERROR) {
    super(message);
    this.statusCode = statusCode;
    this.errorCode = errorCode;
    this.isOperational = true;
    Error.captureStackTrace(this, this.constructor);
  }

  static badRequest(message, errorCode = ERROR_CODES.VALIDATION_ERROR) {
    return new ApiError(message, 400, errorCode);
  }

  static unauthorized(message = 'Unauthorized') {
    return new ApiError(message, 401, ERROR_CODES.UNAUTHORIZED);
  }

  static forbidden(message = 'Forbidden') {
    return new ApiError(message, 403, ERROR_CODES.FORBIDDEN);
  }

  static notFound(message = 'Resource not found') {
    return new ApiError(message, 404, ERROR_CODES.NOT_FOUND);
  }

  static conflict(message, errorCode = ERROR_CODES.ALREADY_EXISTS) {
    return new ApiError(message, 409, errorCode);
  }

  static internal(message = 'Internal server error') {
    return new ApiError(message, 500, ERROR_CODES.INTERNAL_ERROR);
  }
}

module.exports = ApiError;
