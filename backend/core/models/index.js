/**
 * Core Models Index
 * Export all core models for use by other modules
 */

module.exports = {
  User: require('./user.model'),
  Role: require('./role.model'),
  Permission: require('./permission.model'),
  ImpersonationLog: require('./impersonationLog.model'),
  AuditLog: require('./auditLog.model'),
  Counter: require('./counter.model'),
};
