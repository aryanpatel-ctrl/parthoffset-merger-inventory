const auditLogService = require('../services/auditLog.service');
const asyncHandler = require('../../../core/utils/asyncHandler');
const ApiResponse = require('../../../core/utils/ApiResponse');

/**
 * AuditLog Controller
 * Handles HTTP requests for audit log operations
 */

/**
 * Get all audit logs with pagination and filtering
 * GET /admin/audit-logs
 */
const getAll = asyncHandler(async (req, res) => {
  const result = await auditLogService.getAll(req.query, req.userDoc || req.user);
  res.json(ApiResponse.success('Audit logs retrieved successfully', result));
});

/**
 * Get single audit log by ID
 * GET /admin/audit-logs/:id
 */
const getById = asyncHandler(async (req, res) => {
  const auditLog = await auditLogService.getById(req.params.id);
  res.json(ApiResponse.success('Audit log retrieved successfully', auditLog));
});

/**
 * Get document history (all changes to a specific document)
 * GET /admin/audit-logs/document/:documentId
 */
const getDocumentHistory = asyncHandler(async (req, res) => {
  const history = await auditLogService.getDocumentHistory(req.params.documentId);
  res.json(ApiResponse.success('Document history retrieved successfully', history));
});

/**
 * Get module activity (recent changes in a module)
 * GET /admin/audit-logs/module/:moduleName
 */
const getModuleActivity = asyncHandler(async (req, res) => {
  const limit = parseInt(req.query.limit) || 50;
  const activity = await auditLogService.getModuleActivity(
    req.params.moduleName,
    limit
  );
  res.json(ApiResponse.success('Module activity retrieved successfully', activity));
});

/**
 * Get user activity (all changes by a user)
 * GET /admin/audit-logs/user/:userId
 */
const getUserActivity = asyncHandler(async (req, res) => {
  const limit = parseInt(req.query.limit) || 50;
  const activity = await auditLogService.getUserActivity(req.params.userId, limit);
  res.json(ApiResponse.success('User activity retrieved successfully', activity));
});

/**
 * Get audit statistics
 * GET /admin/audit-logs/statistics
 */
const getStatistics = asyncHandler(async (req, res) => {
  const statistics = await auditLogService.getStatistics(req.query);
  res.json(ApiResponse.success('Audit statistics retrieved successfully', statistics));
});

/**
 * Get available modules for filtering
 * GET /admin/audit-logs/modules
 */
const getAvailableModules = asyncHandler(async (req, res) => {
  const modules = await auditLogService.getAvailableModules();
  res.json(ApiResponse.success('Available modules retrieved successfully', modules));
});

/**
 * Compare two versions of a document
 * GET /admin/audit-logs/compare/:id1/:id2
 */
const compareVersions = asyncHandler(async (req, res) => {
  const comparison = await auditLogService.compareVersions(
    req.params.id1,
    req.params.id2
  );
  res.json(ApiResponse.success('Version comparison retrieved successfully', comparison));
});

module.exports = {
  getAll,
  getById,
  getDocumentHistory,
  getModuleActivity,
  getUserActivity,
  getStatistics,
  getAvailableModules,
  compareVersions,
};
