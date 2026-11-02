const { getAuthUser } = require('../core/utils/authCache');

// The user loaded by authJWT for this request, or from the short cache
const loadUser = (req, userId) => (req.authUser && String(req.authUser._id) === String(userId) ? req.authUser : getAuthUser(userId));
const { ApiError } = require('../core/utils');
const { asyncHandler } = require('../core/utils');
const { isActiveUser, MESSAGES } = require('../modules/auth/services/session.service');

// One permission rule for routes and services (Super Admin holds all; roles + extra − revoked)
const { userHasPermission, isSuperAdminUser } = require('../core/utils/hasPermission');
// Older permission names stored on roles ("art_work_read", "material_requisition_read" …) count as today's names
const {
  addPermissionVariants,
  hasPermissionVariants,
} = require('../utils/permissionNormalizer');

/**
 * Whether a loaded user holds one of the permissions: Super Admin holds all; else the rights of the user's roles +
 * extraPermissions − revokedPermissions, each read with its older / newer spellings (a revoked right removes every
 * spelling of it). Here only a Super Admin role holds everything; the route check (checkPermission) also lets the
 * team's admin-named roles through.
 */
const userHasPermissionAnySpelling = (user, requiredPermission) => {
  if (!user) return false;
  if (isSuperAdminUser(user)) return true;

  const userPermissions = new Set();
  (user.roles || []).forEach((role) => {
    if (role && Array.isArray(role.permissions)) {
      role.permissions.forEach((p) => {
        if (p) addPermissionVariants(userPermissions, String(p));
      });
    }
  });
  if (Array.isArray(user.extraPermissions)) {
    user.extraPermissions.forEach((p) => {
      if (p) addPermissionVariants(userPermissions, String(p));
    });
  }
  if (Array.isArray(user.revokedPermissions)) {
    user.revokedPermissions.forEach((p) => {
      const revokedVariants = new Set();
      addPermissionVariants(revokedVariants, String(p));
      revokedVariants.forEach((variant) => userPermissions.delete(variant));
    });
  }

  // OR logic for arrays
  return hasPermissionVariants(userPermissions, requiredPermission);
};

/** Any of the user's roles named like "Admin" / "Super Admin" (spaces and case ignored): the team's admin roles */
const isAdminNamedRole = (user) => (user.roles || []).some((role) => {
  const name = (role?.roleName || (typeof role === 'string' ? role : '')).toLowerCase().replace(/\s/g, '');
  return name.includes('admin');
});

/**
 * Check if user has required permission(s)
 * @param {string|string[]} requiredPermission - Required permission(s)
 * @returns {Function} Express middleware
 */
const checkPermission = (requiredPermission) => {
  return asyncHandler(async (req, res, next) => {
    const userId = req.user?._id || req.user;

    if (!userId) {
      throw ApiError.unauthorized();
    }

    // Handle "authenticated" shortcut - any logged in user
    if (
      requiredPermission === 'authenticated' ||
      (Array.isArray(requiredPermission) && requiredPermission.includes('authenticated'))
    ) {
      const user = await loadUser(req, userId);
      if (!user) {
        throw ApiError.notFound('User not found');
      }
      // authJWT already refuses them; kept here so no route opens to an inactive / deleted user
      if (!isActiveUser(user)) throw ApiError.unauthorized(MESSAGES.inactive);
      return next();
    }

    // Get user with roles
    const user = await loadUser(req, userId);

    if (!user) {
      throw ApiError.notFound('User not found');
    }
    if (!isActiveUser(user)) throw ApiError.unauthorized(MESSAGES.inactive);

    // The team's rule for routes (kept in the merge, 2026-10-29): a role whose name contains "admin" passes every
    // route check, as the factory's Admin users do today. Checks inside services (e.g. approving one's own MR) still
    // go by the role's rights.
    if (isAdminNamedRole(user)) return next();

    const hasPermission = userHasPermissionAnySpelling(user, requiredPermission);

    if (!hasPermission) {
      throw ApiError.forbidden('You do not have permission for this action');
    }

    next();
  });
};

/**
 * Check if user has specific role
 * @param {string|string[]} roles - Required role(s)
 * @returns {Function} Express middleware
 */
const checkRole = (roles) => {
  const roleList = Array.isArray(roles) ? roles : [roles];

  return asyncHandler(async (req, res, next) => {
    const user = await loadUser(req, req.user?._id || req.user);

    if (!user) {
      throw ApiError.notFound('User not found');
    }

    const hasRole = user.roles.some((role) => roleList.includes(role.roleName));

    if (!hasRole) {
      throw ApiError.forbidden('You do not have the required role');
    }

    next();
  });
};

/**
 * The route check of another route, for one step inside a request (an edit that also does what that route does):
 * the request's user passes it exactly as checkPermission(requiredPermission) would let them through
 */
const passesRouteCheck = async (req, requiredPermission) => {
  const user = await loadUser(req, req.user?._id || req.user);
  if (!user || !isActiveUser(user)) return false;
  return isAdminNamedRole(user) || userHasPermissionAnySpelling(user, requiredPermission);
};

module.exports = { checkPermission, checkRole, userHasPermission, userHasPermissionAnySpelling, passesRouteCheck };
