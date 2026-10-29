/**
 * Core Configuration Index
 * Exports all configuration files from core/config
 */

const appConfig = require('./app.config');
const corsConfig = require('./cors.config');
const database = require('./database');
const constants = require('./constants');
const swaggerConfig = require('./swagger.config');

module.exports = {
  appConfig,
  corsConfig,
  database,
  constants,
  swaggerConfig,
};
