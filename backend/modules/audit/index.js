/**
 * Audit Module
 * Handles audit logging
 */

module.exports = {
  models: {
    AuditLog: require('./models/auditLog.model'),
  },
  plugins: {
    auditPlugin: require('./plugins/auditPlugin'),
  },
};
