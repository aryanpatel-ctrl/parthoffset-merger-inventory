/**
 * Role & Permission Service
 * Handles role management and permission operations
 * Replaces: roleApiAdapter.js, permissionApiAdapter.js
 */

import apiClient from '../client';
import { ENDPOINTS, buildQueryParams } from '../endpoints';

export const roleService = {
  // ==================== ROLE OPERATIONS ====================

  /**
   * Get all roles
   * @param {Object} params - Query parameters
   * @returns {Promise<Object>} List of roles
   */
  getAll: async (params = {}) => {
    const queryString = buildQueryParams(params);
    return apiClient.get(`${ENDPOINTS.ROLE.LIST}${queryString}`);
  },

  /**
   * Get role by ID
   * @param {string} id - Role ID
   * @returns {Promise<Object>} Role details with permissions
   */
  getById: async (id) => {
    return apiClient.get(ENDPOINTS.ROLE.DETAIL(id));
  },

  /**
   * Create new role
   * @param {Object} data - Role data { name, permissions, status }
   * @returns {Promise<Object>} Created role
   */
  create: async (data) => {
    return apiClient.post(ENDPOINTS.ROLE.CREATE, data);
  },

  /**
   * Update existing role
   * @param {string} id - Role ID
   * @param {Object} data - Updated role data
   * @returns {Promise<Object>} Updated role
   */
  update: async (id, data) => {
    return apiClient.put(ENDPOINTS.ROLE.UPDATE(id), data);
  },

  /**
   * Delete role
   * @param {string} id - Role ID
   * @returns {Promise<Object>} Delete response
   */
  delete: async (id) => {
    return apiClient.delete(ENDPOINTS.ROLE.DELETE(id));
  },

  // ==================== PERMISSION OPERATIONS ====================

  /**
   * Get all permissions with pagination
   * @param {Object} params - Query parameters
   * @returns {Promise<Object>} List of permissions with pagination
   */
  getAllPermissions: async (params = {}) => {
    const defaultParams = {
      status: 1,
      limit: 1000,
      ...params,
    };
    const queryString = buildQueryParams(defaultParams);
    return apiClient.get(`${ENDPOINTS.PERMISSION.LIST}${queryString}`);
  },

  /**
   * Get all permissions without pagination (for role edit page)
   * @returns {Promise<Object>} Complete list of all permissions
   */
  getAllPermissionsUnpaginated: async () => {
    return apiClient.get(ENDPOINTS.PERMISSION.ALL);
  },

  /**
   * Get all permissions as a flat list (for permission matrix UI)
   * @returns {Promise<Object>} Flat list of permission documents
   */
  getAllPermissionsFlat: async () => {
    return apiClient.get(ENDPOINTS.PERMISSION.FLAT);
  },

  /**
   * Get permission by ID
   * @param {string} id - Permission ID
   * @returns {Promise<Object>} Permission details
   */
  getPermissionById: async (id) => {
    return apiClient.get(ENDPOINTS.PERMISSION.DETAIL(id));
  },

  /**
   * Create new permission
   * @param {Object} data - Permission data
   * @returns {Promise<Object>} Created permission
   */
  createPermission: async (data) => {
    return apiClient.post(ENDPOINTS.PERMISSION.CREATE, data);
  },

  /**
   * Update permission
   * @param {string} id - Permission ID
   * @param {Object} data - Updated permission data
   * @returns {Promise<Object>} Updated permission
   */
  updatePermission: async (id, data) => {
    return apiClient.put(ENDPOINTS.PERMISSION.UPDATE(id), data);
  },

  /**
   * Delete permission
   * @param {string} id - Permission ID
   * @returns {Promise<Object>} Delete response
   */
  deletePermission: async (id) => {
    return apiClient.delete(ENDPOINTS.PERMISSION.DELETE(id));
  },
};

export default roleService;
