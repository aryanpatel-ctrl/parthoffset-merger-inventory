/**
 * Permission resolution, one rule for the route middleware (middlewares/permission.middleware checkPermission) and the
 * services:
 *   - a Super Admin role holds every right
 *   - else: the rights of the user's roles + extraPermissions − revokedPermissions
 *   - a list of rights means "any one of them"
 *
 * "Own" rights (user decision 2026-10-25): acting on your own document (approving the MR you requested, reviewing the
 * quotation you sent, passing the QC of goods you received, approving the stock adjustment you created) is decided by
 * role, never by a global setting. The normal right is still needed (the route checks it); on your own document the
 * matching own right is needed as well.
 */
const { getAuthUser } = require('./authCache');

const OWN_RIGHTS = {
  mr: { permission: 'materialRequisition_approveOwn', label: 'Approve own MR' },
  quotationReview: { permission: 'quotationReview_approveOwn', label: 'Review own quotation' },
  qc: { permission: 'grn_qcOwn', label: 'QC own receipt' },
  adjustment: { permission: 'stockAdjustment_approveOwn', label: 'Approve own adjustment' },
};

/**
 * The one Super Admin rule (permission check, impersonation session check). Today: the role name, without spaces and
 * in any case, CONTAINS "superadmin" ("Super Admin", "SuperAdmin", but also "Super Admin 2" as the test harness names
 * its roles). An exact match ("super admin", any case / spacing) needs the test harness to share one "Super Admin"
 * role first (roleName is unique): see the security report.
 */
const isSuperAdminRoleName = (roleName) => String(roleName || '').toLowerCase().replace(/\s/g, '').includes('superadmin');
const isSuperAdminUser = (user) => (user?.roles || []).some((role) => isSuperAdminRoleName(role?.roleName));

/** Whether a loaded user (getAuthUser) holds one of the permissions; Super Admin holds all */
const userHasPermission = (user, requiredPermission) => {
  if (!user) return false;
  if (isSuperAdminUser(user)) return true;

  // Role permissions + extra permissions - revoked permissions
  const userPermissions = new Set();
  (user.roles || []).forEach((role) => {
    if (role && Array.isArray(role.permissions)) {
      role.permissions.forEach((p) => {
        if (p) userPermissions.add(String(p).trim());
      });
    }
  });
  if (Array.isArray(user.extraPermissions)) {
    user.extraPermissions.forEach((p) => {
      if (p) userPermissions.add(String(p).trim());
    });
  }
  if (Array.isArray(user.revokedPermissions)) {
    user.revokedPermissions.forEach((p) => userPermissions.delete(p));
  }

  // OR logic for arrays
  const requiredList = Array.isArray(requiredPermission) ? requiredPermission : [requiredPermission];
  return requiredList.some((perm) => userPermissions.has(perm));
};

/** Whether the user (by id) holds the right(s), read the way the route middleware reads them */
const hasPermission = async (userId, requiredPermission) => {
  if (!userId) return false;
  return userHasPermission(await getAuthUser(userId), requiredPermission);
};

/** The user's own rights: { mr, quotationReview, qc, adjustment } → true / false (the pages offer only what is allowed) */
const ownRightsOf = async (userId) => {
  const user = userId ? await getAuthUser(userId) : null;
  return Object.fromEntries(Object.entries(OWN_RIGHTS).map(([kind, r]) => [kind, userHasPermission(user, r.permission)]));
};

/**
 * On your own document (isOwn) the own right of `kind` is needed: null when allowed, else the right that is missing
 * ({ permission, label }) for the caller's message
 */
const missingOwnRight = async (userId, kind, isOwn) => {
  if (!isOwn) return null;
  const right = OWN_RIGHTS[kind];
  if (!right) throw new Error(`Unknown own right ${kind}`);
  return (await hasPermission(userId, right.permission)) ? null : right;
};

module.exports = { OWN_RIGHTS, isSuperAdminRoleName, isSuperAdminUser, userHasPermission, hasPermission, ownRightsOf, missingOwnRight };
