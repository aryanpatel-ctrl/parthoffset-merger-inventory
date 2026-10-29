/**
 * Core Module Index
 * Main export file for all core functionality
 *
 * Usage:
 *   const { ApiError, asyncHandler, logger } = require('./core');
 *   const { appConfig, constants } = require('./core');
 */

const config = require('./config');
const utils = require('./utils');
const middlewares = require('./middlewares');
const db = require('./db');

module.exports = {
  // Config exports
  ...config,
  config,

  // Utils exports
  ...utils,
  utils,

  // Middlewares exports
  ...middlewares,
  middlewares,

  // DB exports
  ...db,
  db,
};
