/**
 * User Service
 * Handles user CRUD operations
 * Replaces: userApiAdapter.js
 */

import apiClient from '../client';
import { ENDPOINTS, buildQueryParams } from '../endpoints';

export const userService = {
  /**
   * Get all users with optional pagination and filters
   * @param {Object} params - Query parameters { page, limit, search, status, join }
   * @returns {Promise<Object>} List of users with pagination
   */
  getAll: async (params = {}) => {
    const defaultParams = {
      limit: 1000,
      join: 'roles',
      ...params,
    };
    const queryString = buildQueryParams(defaultParams);
    return apiClient.get(`${ENDPOINTS.USER.LIST}${queryString}`);
  },

  /**
   * Get user by ID
   * @param {string} id - User ID
   * @returns {Promise<Object>} User details
   */
  getById: async (id) => {
    return apiClient.get(ENDPOINTS.USER.DETAIL(id));
  },

  /**
   * Create new user
   * @param {Object} data - User data
   * @returns {Promise<Object>} Created user
   */
  create: async (data) => {
    return apiClient.post(ENDPOINTS.USER.CREATE, data);
  },

  /**
   * Update existing user
   * @param {string} id - User ID
   * @param {Object} data - Updated user data
   * @returns {Promise<Object>} Updated user
   */
  update: async (id, data) => {
    return apiClient.put(ENDPOINTS.USER.UPDATE(id), data);
  },

  /**
   * Delete user (soft delete - sets status to 2)
   * @param {string} id - User ID
   * @returns {Promise<Object>} Delete response
   */
  delete: async (id) => {
    return apiClient.delete(ENDPOINTS.USER.DELETE(id));
  },

  /**
   * Update user status
   * @param {string} id - User ID
   * @param {number} status - New status (0=inactive, 1=active, 2=deleted)
   * @returns {Promise<Object>} Updated user
   */
  updateStatus: async (id, status) => {
    return apiClient.put(ENDPOINTS.USER.UPDATE(id), { status });
  },

  /**
   * Get user profile (current user's profile)
   * @returns {Promise<Object>} Profile data
   */
  getProfile: async () => {
    return apiClient.get('/user/profile');
  },

  /**
   * Update user profile
   * @param {Object} data - Profile data to update
   * @returns {Promise<Object>} Updated profile
   */
  updateProfile: async (data) => {
    return apiClient.put('/user/profile', data);
  },
};

export default userService;
