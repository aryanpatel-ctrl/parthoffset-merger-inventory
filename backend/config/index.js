/**
 * Central configuration export
 * All config modules are exported from here for easy imports
 */

const database = require('./database');
const appConfig = require('./app.config');
const corsConfig = require('./cors.config');
const constants = require('./constants');

module.exports = {
  // As per PLAN.md naming
  database,
  app: appConfig,
  cors: corsConfig,
  constants,

  // Also export directly for convenience
  appConfig,
  corsConfig,
  connectDB: database.connectDB,
  disconnectDB: database.disconnectDB,
};
