const bcrypt = require('bcrypt');
const mongoose = require('mongoose');
const BaseService = require('../../../core/services').BaseService;
const { User, Role } = require('../../../core/models');
const { Designation } = require('../../master/models');
const { generateUsername, generatePassword } = require('../../../utils/credentialGenerator');
const { ApiError } = require('../../../core/utils');
const { logger } = require('../../../core/utils');
const { endAllSessions, normalizeTokenVersion } = require('./session.service');
const { getAuthUser } = require('../../../core/utils/authCache');
const { isSuperAdminRoleName, isSuperAdminUser } = require('../../../core/utils/hasPermission');
const { getRequestContext } = require('../../../core/utils/requestContext');
const { userHasPermissionAnySpelling } = require('../../../middlewares/permission.middleware');

// A role named like "Admin" passes every route check (the team's rule, middlewares/permission.middleware)
const isAdminRoleName = (name) => String(name || '').toLowerCase().replace(/\s/g, '').includes('admin');
const idOf = (v) => String(v?._id || v || '');
const rightsOf = (list) => (Array.isArray(list) ? list.map((p) => String(p || '').trim()).filter(Boolean) : []);
const shortList = (list) => `${list.slice(0, 5).join(', ')}${list.length > 5 ? ` and ${list.length - 5} more` : ''}`;
// The logged-in user making the change: passed by the controller, else the request's own (null: a script / seed)
const editorOf = (userId) => userId || getRequestContext()?.userId || null;

/**
 * User Service
 * Handles all user-related business logic including:
 * - Auto-generation of username and password
 * - Password hashing
 * - Welcome email sending
 */
class UserService extends BaseService {
  constructor() {
    super(User, 'User', {
      searchFields: ['name', 'email', 'userName'],
      // Dropdown: role names are read to pick designers (roles[].roleName)
      dropdownSelect: '_id name userName email roles status',
      dropdownSort: { name: 1 },
      dropdownPopulate: [{ path: 'roles', select: 'roleName' }],
      // createdBy comes without password / tokens (BaseService guards every populated user)
      defaultPopulate: ['department', 'designation', 'roles', 'createdBy'],
      softDelete: true,
      // The User page's "Deleted" tab lists deleted users (and opens them read-only)
      showDeleted: true,
    });
  }

  /**
   * Who may give which rights (review finding 2026-10-29: anyone with user_update could make any user, himself
   * included, a Super Admin or give him any right):
   *  - the Super Admin role is given or taken away only by a Super Admin; only he changes a Super Admin's password
   *  - an Admin role (named like "Admin": it passes every route check) only by an Admin or a Super Admin
   *  - another role, an extra right or a lifted revoked right only by someone who holds those rights himself
   * Super Admins and the team's Admins hold every right, so their user screens work as before. Taking rights away
   * (removing a plain role, an extra right, revoking one) is not limited.
   * @param {*} editorId - the logged-in user (none: a script / seed, not checked)
   * @param {Object|null} before - the user as stored, roles with their roleName (null: a new user)
   * @param {Object} data - roles, extraPermissions, revokedPermissions, password as requested
   */
  async assertMayGrant(editorId, before, data = {}) {
    if (!editorId) return;
    const editor = (await getAuthUser(editorId)) || { roles: [] };
    if (isSuperAdminUser(editor)) return;
    const editorIsAdmin = (editor.roles || []).some((r) => isAdminRoleName(r?.roleName));
    const holds = (right) => editorIsAdmin || userHasPermissionAnySpelling(editor, right);

    if (data.password && (before?.roles || []).some((r) => isSuperAdminRoleName(r?.roleName))) {
      throw ApiError.forbidden("Only a Super Admin can change a Super Admin's password.");
    }

    if (Array.isArray(data.roles)) {
      const had = (before?.roles || []).map(idOf).filter(Boolean);
      const wants = data.roles.map(idOf).filter(Boolean);
      const added = wants.filter((id) => !had.includes(id));
      const removed = had.filter((id) => !wants.includes(id));
      const changed = [...added, ...removed].filter((id) => mongoose.Types.ObjectId.isValid(id));
      const roles = changed.length ? await Role.find({ _id: { $in: changed } }).select('roleName permissions').lean() : [];
      roles.forEach((role) => {
        const giving = added.includes(String(role._id));
        const verb = giving ? 'give' : 'take away';
        if (isSuperAdminRoleName(role.roleName)) throw ApiError.forbidden(`Only a Super Admin can ${verb} the ${role.roleName} role.`);
        if (isAdminRoleName(role.roleName) && !editorIsAdmin) throw ApiError.forbidden(`Only an Admin can ${verb} the ${role.roleName} role.`);
        const missing = giving ? rightsOf(role.permissions).filter((p) => !holds(p)) : [];
        if (missing.length) throw ApiError.forbidden(`You cannot give the ${role.roleName} role: it has rights you do not have yourself (${shortList(missing)}).`);
      });
    }

    const hadExtra = rightsOf(before?.extraPermissions);
    const addedExtra = rightsOf(data.extraPermissions).filter((p) => !hadExtra.includes(p));
    const lifted = Array.isArray(data.revokedPermissions)
      ? rightsOf(before?.revokedPermissions).filter((p) => !rightsOf(data.revokedPermissions).includes(p))
      : [];
    const missing = [...new Set([...addedExtra, ...lifted])].filter((p) => !holds(p));
    if (missing.length) throw ApiError.forbidden(`You cannot give rights you do not have yourself: ${shortList(missing)}.`);
  }

  /**
   * Override create to handle credential generation
   * @param {Object} data - User data
   * @param {string} userId - Creating user's ID
   * @returns {Promise<Object>} Created user with plainPassword for email
   */
  async create(data, userId = null) {
    await this.assertMayGrant(editorOf(userId), null, data);
    const userData = { ...data };

    // Generate username if not provided
    if (!userData.userName) {
      let designationName = 'user';

      if (userData.designation) {
        const designationDoc = await Designation.findById(userData.designation);
        if (designationDoc) {
          designationName = designationDoc.name;
        }
      }

      userData.userName = generateUsername(userData.name, designationName);
    }

    // Generate password if not provided
    let plainPassword = null;
    if (!userData.password) {
      plainPassword = generatePassword();
      userData.password = plainPassword;
    } else {
      plainPassword = userData.password;
    }

    // Hash password
    const salt = await bcrypt.genSalt(10);
    userData.password = await bcrypt.hash(plainPassword, salt);

    // Set audit fields
    if (userId) {
      userData.createdBy = userId;
      userData.updatedBy = userId;
    }

    // Mark as first login so user must change password on first access
    userData.isFirstLogin = true;

    // Create user
    const user = await this.model.create(userData);

    logger.info('User created', {
      id: user._id,
      userName: user.userName,
      createdBy: userId,
    });

    // Send welcome email (async, don't wait)
    this._sendWelcomeEmail(user, plainPassword).catch(err => {
      logger.error('Failed to send welcome email', {
        userId: user._id,
        error: err.message,
      });
    });

    // Return user without password but with plain password for response
    const userObj = user.toObject();
    delete userObj.password;

    return {
      ...userObj,
      _generatedPassword: plainPassword, // For admin to share with user
    };
  }

  /**
   * Override update to handle password hashing
   * @param {string} id - User ID
   * @param {Object} data - Update data
   * @param {string} userId - Updating user's ID
   * @returns {Promise<Document>}
   */
  async update(id, data, userId = null) {
    const updateData = { ...data };

    // Roles, rights or the password changing: checked against what the editor may give (assertMayGrant). A user
    // not found is left to the update's own "not found".
    const setsPassword = !!data.password && !(String(data.password).startsWith('$2b$') && String(data.password).length === 60);
    const editor = editorOf(userId);
    if (editor && (setsPassword || ['roles', 'extraPermissions', 'revokedPermissions'].some((k) => data[k] !== undefined))) {
      const before = mongoose.Types.ObjectId.isValid(String(id))
        ? await this.model.findById(id).select('roles extraPermissions revokedPermissions').populate('roles', 'roleName').lean()
        : null;
      if (before) await this.assertMayGrant(editor, before, { ...data, password: setsPassword ? data.password : undefined });
    }

    // Hash password if provided and not already hashed
    if (updateData.password) {
      if (!updateData.password.startsWith('$2b$') || updateData.password.length !== 60) {
        const salt = await bcrypt.genSalt(10);
        updateData.password = await bcrypt.hash(updateData.password, salt);
      } else {
        // Already hashed, don't update
        delete updateData.password;
      }
    }

    // Made inactive (0) or deleted (2): his tokens end with it, so making him active again later does
    // not bring back an old login; one atomic write with the status
    if (updateData.status !== undefined && updateData.status !== null && Number(updateData.status) !== 1) {
      await normalizeTokenVersion(id);
      updateData.$inc = { tokenVersion: 1 };
    }

    const user = await super.update(id, updateData, userId);

    // Remove password from response
    const userObj = user.toObject ? user.toObject() : user;
    delete userObj.password;

    return userObj;
  }

  /**
   * Override delete (soft delete, status 2): his tokens end with it, as when made inactive in update()
   */
  async delete(id, userId = null, reason) {
    const doc = await super.delete(id, userId, reason);
    await endAllSessions(id);
    return doc;
  }

  /**
   * Override getAll to exclude password
   */
  async getAll(query = {}, options = {}) {
    const result = await super.getAll(query, {
      ...options,
      select: '-password -refreshToken -resetToken',
    });
    return result;
  }

  /**
   * Override getById to exclude password
   */
  async getById(id, options = {}) {
    const user = await super.getById(id, {
      ...options,
      select: '-password -refreshToken -resetToken',
    });
    return user;
  }

  /**
   * Change user password
   * @param {string} userId - User ID
   * @param {string} currentPassword - Current password
   * @param {string} newPassword - New password
   * @returns {Promise<boolean>}
   */
  async changePassword(userId, currentPassword, newPassword) {
    const user = await this.model.findById(userId);

    if (!user) {
      throw ApiError.notFound('User not found');
    }

    // Verify current password
    const isMatch = await bcrypt.compare(currentPassword, user.password);
    if (!isMatch) {
      throw ApiError.badRequest('Current password is incorrect');
    }

    // Hash new password
    const salt = await bcrypt.genSalt(10);
    const hashedPassword = await bcrypt.hash(newPassword, salt);

    // Update password and increment token version to invalidate sessions (one atomic write)
    await endAllSessions(userId, { password: hashedPassword });

    logger.info('User password changed', { userId });

    return true;
  }

  /**
   * Reset user password (admin action)
   * @param {string} userId - User ID
   * @returns {Promise<string>} New plain password
   */
  async resetPassword(userId) {
    const user = await this.model.findById(userId);

    if (!user) {
      throw ApiError.notFound('User not found');
    }
    // A Super Admin's password is reset only by a Super Admin (else whoever may edit users could log in as him; the
    // editor is the request's logged-in user)
    const target = await this.model.findById(userId).select('roles').populate('roles', 'roleName').lean();
    await this.assertMayGrant(editorOf(null), target, { password: 'reset' });

    const plainPassword = generatePassword();
    const salt = await bcrypt.genSalt(10);
    const hashedPassword = await bcrypt.hash(plainPassword, salt);

    // New password and every session ended in one atomic write; the next login must change it (first-login flow)
    await endAllSessions(userId, { password: hashedPassword, isFirstLogin: true });

    logger.info('User password reset by admin', { userId });

    return plainPassword;
  }

  /**
   * Update user permissions
   * @param {string} userId - User ID
   * @param {Object} permissions - { extraPermissions, revokedPermissions }
   * @param {string} updatedBy - Updating user's ID
   * @returns {Promise<Document>}
   */
  async updatePermissions(userId, permissions, updatedBy = null) {
    const updateData = {};

    if (permissions.extraPermissions) {
      updateData.extraPermissions = permissions.extraPermissions;
    }

    if (permissions.revokedPermissions) {
      updateData.revokedPermissions = permissions.revokedPermissions;
    }

    return this.update(userId, updateData, updatedBy);
  }

  /**
   * Find user by email
   * @param {string} email - User email
   * @returns {Promise<Document|null>}
   */
  async findByEmail(email) {
    return this.model.findOne({
      email: email.toLowerCase(),
      status: { $ne: 2 },
    });
  }

  /**
   * Find user by username
   * @param {string} userName - Username
   * @returns {Promise<Document|null>}
   */
  async findByUserName(userName) {
    return this.model.findOne({
      userName,
      status: { $ne: 2 },
    });
  }

  /**
   * Invalidate all user sessions
   * @param {string} userId - User ID
   * @returns {Promise<void>}
   */
  async invalidateSessions(userId) {
    // tokenVersion + 1 in one atomic write: every token issued before (access, refresh, impersonation) is refused
    const user = await endAllSessions(userId, { refreshToken: null });

    if (!user) {
      throw ApiError.notFound('User not found');
    }

    logger.info('User sessions invalidated', { userId });
  }

  /**
   * Send welcome email to new user
   * @private
   */
  async _sendWelcomeEmail(user, plainPassword) {
    try {
      const { sendWelcomeEmail } = require('../../../utils/emailService');
      await sendWelcomeEmail(
        user.email,
        user.name,
        user.userName,
        plainPassword
      );
      logger.info('Welcome email sent', { userId: user._id });
    } catch (error) {
      // Don't throw - email failure shouldn't fail user creation
      logger.error('Failed to send welcome email', {
        userId: user._id,
        error: error.message,
      });
    }
  }

  // Dropdown: BaseService.getDropdown (active users, dropdownSelect, roles with their roleName)
}

module.exports = new UserService();
