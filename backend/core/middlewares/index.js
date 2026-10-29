/**
 * Core Middlewares Index
 * Exports all middleware functions from core/middlewares
 */

const errorHandler = require('./error.middleware');
const rateLimiter = require('./rateLimiter.middleware');
const requestId = require('./requestId.middleware');
const validate = require('./validate.middleware');

module.exports = {
  errorHandler,
  rateLimiter,
  requestId,
  validate,
};
