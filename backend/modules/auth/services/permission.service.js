const BaseService = require('../../../core/services').BaseService;
const Permission = require('../../../core/models').Permission;
const { ApiError } = require('../../../core/utils');
const { logger } = require('../../../core/utils');

/**
 * Permission Service
 * Handles all permission-related business logic
 *
 * Note: Permission model has immutable fields (permissionName, permissionValue,
 * moduleName, actionType) that cannot be edited after creation.
 */
class PermissionService extends BaseService {
  constructor() {
    super(Permission, 'Permission', {
      searchFields: ['permissionName', 'permissionValue', 'moduleName', 'description'],
      defaultPopulate: ['createdBy'],
      softDelete: true,
      // The Permission page's "Deleted" tab lists deleted permissions (and opens them read-only)
      showDeleted: true,
    });
  }

  static INVENTORY_MODULES = new Set([
    'inventoryDashboard',
    'inventoryLocation',
    'inventoryStock',
    'materialRequisition',
    'purchaseOrder',
    'grn',
    'materialIssue',
    'jobWorkChallan',
    'jobWorkOutward',
    'jobWorkInward',
    'stockAdjustment',
    'inventoryAudit',
    'vendorRFQ',
    'purchaseReturn',
    'debitNote',
    'inventoryReport',
    'inventoryReports',
    'inventorySettings',
    'vendorManagement',
    'documentManagement',
    'inventoryApprovals',
    // Inventory rights added with the procurement flow
    'materialRequisition_substitute',
    'quotationReview',
    'gateEntry',
    'stockTransfer',
    'supplierTerms',
    'jobWork',
  ]);

  /**
   * Override update to handle immutable fields
   * The model has Mongoose middleware to block locked fields,
   * but we also filter them here for clearer error messages
   */
  async update(id, data, userId = null) {
    // Remove immutable fields from update data (model will also block them)
    const lockedFields = ['permissionName', 'permissionValue', 'moduleName', 'actionType', 'permissionCategory'];
    const cleanData = { ...data };

    lockedFields.forEach(field => {
      if (cleanData[field] !== undefined) {
        logger.warn(`Attempted to update locked field: ${field}`, {
          permissionId: id,
          userId
        });
        delete cleanData[field];
      }
    });

    return super.update(id, cleanData, userId);
  }

  /**
   * Find permission by value
   * @param {string} value - Permission value
   * @returns {Promise<Document|null>}
   */
  async findByValue(value) {
    return this.model.findOne({
      permissionValue: value,
      status: { $ne: 2 }
    });
  }

  /**
   * Get all permissions grouped by module
   * @returns {Promise<Object>}
   */
  async getGroupedByModule() {
    const permissions = await this.model.find({
      status: { $ne: 2 },
      isActive: true
    }).lean();

    const grouped = {};
    permissions.forEach(perm => {
      const module = perm.moduleName || 'Other';
      if (!grouped[module]) {
        grouped[module] = [];
      }
      grouped[module].push(perm);
    });

    return grouped;
  }

  /**
   * Get all permissions without pagination
   * Used for role edit page where all permissions need to be displayed
   * @returns {Promise<Array>}
   */
  async getAllWithoutPagination() {
    return this.model.find({
      status: { $ne: 2 }
    }).sort({ moduleName: 1, permissionName: 1 }).lean();
  }

  /**
   * Split a permissionValue into its module base and its action (the last part, whatever it is: read, create, …,
   * approve, settle, approveOwn, qcOwn …). Supports multi-segment keys:
   * "jobcardgenerate_stock_read" -> { base: "jobcardgenerate_stock", action: "read" }; a value without "_" is a
   * module with no action.
   */
  _splitPermissionValue(permissionValue) {
    if (!permissionValue) return { base: null, action: null };
    const parts = String(permissionValue).split('_');
    if (parts.length < 2) return { base: parts[0] || null, action: null };
    const action = parts.pop();
    return { base: parts.join('_') || null, action: action || null };
  }

  /**
   * Extract module base key from permissionValue (supports multi-segment keys).
   * e.g. "jobcardgenerate_stock_read" -> "jobcardgenerate_stock"
   */
  _extractModuleBase(permissionValue) {
    return this._splitPermissionValue(permissionValue).base;
  }

  _formatModuleName(mod) {
    return mod
      .replace(/([A-Z])/g, ' $1')
      .replace(/^./, (str) => str.toUpperCase())
      .trim();
  }

  _resolvePermissionCategory(permission) {
    if (permission?.permissionCategory === 'inventory' || permission?.permissionCategory === 'general') {
      return permission.permissionCategory;
    }

    const baseName = this._extractModuleBase(permission?.permissionValue || permission?.value);
    return PermissionService.INVENTORY_MODULES.has(baseName) ? 'inventory' : 'general';
  }

  /**
   * Get unique modules for permission management UI
   * Returns list of modules with name/value for the ManagePermissions component
   * @returns {Promise<Array>}
   */
  async getUniqueModules() {
    const permissions = await this.model.find({
      status: { $ne: 2 },
      $or: [{ isActive: true }, { isActive: { $exists: false } }],
    }).lean();

    // base module -> its display name, category and the actions that exist for it (read, create, ..., approve,
    // post, approveOwn ...), e.g. "materialRequisition_create" -> "materialRequisition" + "create"
    const moduleMap = new Map();

    permissions.forEach((p) => {
      const { base: baseName, action } = this._splitPermissionValue(p.permissionValue);
      if (!baseName) return;

      if (!moduleMap.has(baseName)) {
        moduleMap.set(baseName, { name: null, permissionCategory: this._resolvePermissionCategory(p), actions: new Set() });
      }

      const entry = moduleMap.get(baseName);
      if (action) entry.actions.add(action);
      const displayName = p.name || (p.permissionName
        ? String(p.permissionName).replace(/\s+(read|create|update|delete)$/i, '').trim()
        : null);

      if (displayName && (!entry.name || p.actionType === 'read')) {
        entry.name = displayName;
      }
      if (!entry.permissionCategory || entry.permissionCategory === 'general') {
        entry.permissionCategory = this._resolvePermissionCategory(p);
      }
    });

    // Format for frontend: { permissionCategory, value: "materialRequisition", name: "Material Requisition",
    // actions: [...] }
    return Array.from(moduleMap.entries())
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([value, { name, permissionCategory, actions }]) => ({
        permissionCategory,
        value,
        name: name || this._formatModuleName(value),
        actions: Array.from(actions).sort(),
      }));
  }
}

module.exports = new PermissionService();
