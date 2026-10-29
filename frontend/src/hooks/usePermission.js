/**
 * usePermission Hook
 * Permission checking utilities built on top of UserContext
 *
 * Usage:
 * const { hasPermission, hasAnyPermission, hasAllPermissions } = usePermission();
 *
 * if (hasPermission('client_create')) {
 *   // Show create button
 * }
 *
 * // Check multiple permissions
 * if (hasAnyPermission(['client_read', 'vendor_read'])) {
 *   // User has at least one permission
 * }
 */

import { useMemo, useCallback } from 'react';
import { useUser } from '../Admin/context/UserContext';

/**
 * Permission checking hook
 * @returns {object} Permission utilities
 */
export const usePermission = () => {
  const { permission, isSuperAdmin, user } = useUser();

  // Memoize the permission set for faster lookups
  const permissionSet = useMemo(() => {
    return new Set(permission || []);
  }, [permission]);

  /**
   * Check if user has a specific permission
   * @param {string} permissionName - Permission to check
   * @returns {boolean} Whether user has the permission
   */
  const hasPermission = useCallback((permissionName) => {
    // Super admin has all permissions
    if (isSuperAdmin) return true;

    if (!permissionName) return true;

    return permissionSet.has(permissionName);
  }, [permissionSet, isSuperAdmin]);

  /**
   * Check if user has ANY of the given permissions
   * @param {string[]} permissions - Array of permissions to check
   * @returns {boolean} Whether user has at least one permission
   */
  const hasAnyPermission = useCallback((permissions) => {
    if (isSuperAdmin) return true;

    if (!Array.isArray(permissions) || permissions.length === 0) return true;

    return permissions.some(p => permissionSet.has(p));
  }, [permissionSet, isSuperAdmin]);

  /**
   * Check if user has ALL of the given permissions
   * @param {string[]} permissions - Array of permissions to check
   * @returns {boolean} Whether user has all permissions
   */
  const hasAllPermissions = useCallback((permissions) => {
    if (isSuperAdmin) return true;

    if (!Array.isArray(permissions) || permissions.length === 0) return true;

    return permissions.every(p => permissionSet.has(p));
  }, [permissionSet, isSuperAdmin]);

  /**
   * Check CRUD permissions for an entity
   * @param {string} entity - Entity name (e.g., 'client', 'orderReceived')
   * @returns {object} { canCreate, canRead, canUpdate, canDelete }
   */
  const getEntityPermissions = useCallback((entity) => {
    if (isSuperAdmin) {
      return {
        canCreate: true,
        canRead: true,
        canUpdate: true,
        canDelete: true,
      };
    }

    return {
      canCreate: permissionSet.has(`${entity}_create`),
      canRead: permissionSet.has(`${entity}_read`),
      canUpdate: permissionSet.has(`${entity}_update`),
      canDelete: permissionSet.has(`${entity}_delete`),
    };
  }, [permissionSet, isSuperAdmin]);

  /**
   * Get all permissions the user has
   * @returns {string[]} Array of permission strings
   */
  const getAllPermissions = useCallback(() => {
    return permission || [];
  }, [permission]);

  /**
   * Check if user is authenticated
   * @returns {boolean} Whether user is logged in
   */
  const isAuthenticated = useMemo(() => {
    return !!user;
  }, [user]);

  return {
    hasPermission,
    hasAnyPermission,
    hasAllPermissions,
    getEntityPermissions,
    getAllPermissions,
    isSuperAdmin,
    isAuthenticated,
    permissions: permission || [],
  };
};

export default usePermission;
