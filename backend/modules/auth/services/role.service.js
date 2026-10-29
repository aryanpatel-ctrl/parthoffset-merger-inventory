const BaseService = require('../../../core/services').BaseService;
const Role = require('../../../core/models').Role;
const { logger, ApiError } = require('../../../core/utils');
const { isSuperAdminRoleName, isSuperAdminUser } = require('../../../core/utils/hasPermission');
const { getAuthUser } = require('../../../core/utils/authCache');

// A role whose name contains "admin" passes every route check (the team's rule, permission.middleware)
const isAdminRoleName = (name) => String(name || '').toLowerCase().replace(/\s/g, '').includes('admin');
const rightsOf = (list) => (Array.isArray(list) ? list.map((p) => String(p || '').trim()).filter(Boolean) : []);

/**
 * Role Service
 * Handles all role-related business logic
 */
class RoleService extends BaseService {
  constructor() {
    super(Role, 'Role', {
      // Deleted tab: deleted rows can be listed and opened (read-only), as before the merge
      showDeleted: true,
      searchFields: ['roleName'],
      defaultPopulate: ['createdBy'],
      softDelete: true,
    });
  }

  /**
   * Override create to auto-generate roleId
   * @param {Object} data - Role data
   * @param {string} userId - Creating user's ID
   * @returns {Promise<Document>}
   */
  /**
   * A role named like the Super Admin role holds every right, so only a Super Admin may give a role such a name
   * (otherwise anyone with role create / update rights could make himself a Super Admin)
   */
  async assertMayUseRoleName(roleName, userId) {
    if (roleName === undefined) return;
    if (isSuperAdminRoleName(roleName)) {
      const actor = userId ? await getAuthUser(userId) : null;
      if (!isSuperAdminUser(actor)) {
        throw ApiError.forbidden('Only a Super Admin can create or rename a role to a Super Admin role name');
      }
      return;
    }
    // An "admin" name passes every route check: only an Admin / Super Admin may give a role such a name
    if (isAdminRoleName(roleName) && !(await this.isAdminEditor(userId))) {
      throw ApiError.forbidden('Only an Admin can create or rename a role to a name with "admin" in it');
    }
  }

  /** The editor is a Super Admin or holds an admin-named role (the team's admins: they manage every right) */
  async isAdminEditor(userId) {
    const actor = userId ? await getAuthUser(userId) : null;
    if (!actor) return !userId; // a call from the server itself (seed / script), never from a request
    return isSuperAdminUser(actor) || (actor.roles || []).some((r) => isAdminRoleName(r?.roleName));
  }

  /**
   * Rights added to a role must be rights the editor holds (an Admin / Super Admin holds all): otherwise anyone with
   * role create / update could give his own role any right
   */
  async assertMayGrantRights(permissions, before, userId) {
    if (!Array.isArray(permissions) || await this.isAdminEditor(userId)) return;
    const { userHasPermissionAnySpelling } = require('../../../middlewares/permission.middleware');
    const actor = await getAuthUser(userId);
    const had = rightsOf(before?.permissions);
    const missing = rightsOf(permissions).filter((p) => !had.includes(p) && !userHasPermissionAnySpelling(actor, p));
    if (missing.length) {
      throw ApiError.forbidden(`You cannot give rights you do not have yourself (${missing.slice(0, 5).join(', ')}${missing.length > 5 ? ` and ${missing.length - 5} more` : ''}).`);
    }
  }

  async create(data, userId = null) {
    await this.assertMayUseRoleName(data?.roleName, userId);
    await this.assertMayGrantRights(data?.permissions, null, userId);
    // Auto-generate roleId
    const lastRole = await this.model.findOne({}, { roleId: 1 }).sort({ roleId: -1 });
    const roleId = (lastRole?.roleId || 0) + 1;

    const roleData = {
      ...data,
      roleId,
    };

    logger.info('Creating role with auto-generated roleId', { roleId });

    return super.create(roleData, userId);
  }

  async update(id, data, userId = null) {
    await this.assertMayUseRoleName(data?.roleName, userId);
    if (Array.isArray(data?.permissions)) {
      const before = await this.model.findById(id).select('permissions').lean();
      await this.assertMayGrantRights(data.permissions, before, userId);
    }
    return super.update(id, data, userId);
  }

  /**
   * Find role by name
   * @param {string} roleName - Role name
   * @returns {Promise<Document|null>}
   */
  async findByName(roleName) {
    return this.model.findOne({
      roleName,
      status: { $ne: 2 }
    });
  }

  /**
   * Get all permissions for a role
   * @param {string} roleId - Role ID
   * @returns {Promise<string[]>}
   */
  async getPermissions(roleId) {
    const role = await this.getById(roleId);
    return role?.permissions || [];
  }

  /**
   * Add permissions to a role
   * @param {string} roleId - Role ID
   * @param {string[]} permissions - Permissions to add
   * @param {string} userId - Updating user's ID
   * @returns {Promise<Document>}
   */
  async addPermissions(roleId, permissions, userId = null) {
    const role = await this.getById(roleId);
    const currentPermissions = new Set(role.permissions || []);

    permissions.forEach(p => currentPermissions.add(p));

    return this.update(roleId, {
      permissions: Array.from(currentPermissions)
    }, userId);
  }

  /**
   * Remove permissions from a role
   * @param {string} roleId - Role ID
   * @param {string[]} permissions - Permissions to remove
   * @param {string} userId - Updating user's ID
   * @returns {Promise<Document>}
   */
  async removePermissions(roleId, permissions, userId = null) {
    const role = await this.getById(roleId);
    const currentPermissions = new Set(role.permissions || []);

    permissions.forEach(p => currentPermissions.delete(p));

    return this.update(roleId, {
      permissions: Array.from(currentPermissions)
    }, userId);
  }
}

module.exports = new RoleService();
