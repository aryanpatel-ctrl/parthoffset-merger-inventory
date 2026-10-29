const express = require('express');
const router = express.Router();
const auditLogController = require('../controllers/auditLog.controller');
const auditLogValidator = require('../../../validators/auditLog.validator');
const { validateParams, validateQuery } = require('../../../core/middlewares/validate.middleware');

/**
 * AuditLog Routes
 * Base path: /admin/audit-logs
 */

// Get statistics (before :id routes to avoid conflicts)
router.get(
  '/statistics',
  validateQuery(auditLogValidator.getStatistics.query),
  auditLogController.getStatistics
);

// Get available modules for filtering
router.get('/modules', auditLogController.getAvailableModules);

// Get document history
router.get(
  '/document/:documentId',
  validateParams(auditLogValidator.getDocumentHistory.params),
  auditLogController.getDocumentHistory
);

// Get module activity
router.get(
  '/module/:moduleName',
  validateParams(auditLogValidator.getModuleActivity.params),
  validateQuery(auditLogValidator.getModuleActivity.query),
  auditLogController.getModuleActivity
);

// Get user activity
router.get(
  '/user/:userId',
  validateParams(auditLogValidator.getUserActivity.params),
  validateQuery(auditLogValidator.getUserActivity.query),
  auditLogController.getUserActivity
);

// Compare versions
router.get(
  '/compare/:id1/:id2',
  validateParams(auditLogValidator.compareVersions.params),
  auditLogController.compareVersions
);

// Get all audit logs (with pagination and filters)
router.get('/', validateQuery(auditLogValidator.getAll.query), auditLogController.getAll);

// Get single audit log by ID
router.get('/:id', validateParams(auditLogValidator.getById.params), auditLogController.getById);

module.exports = router;
