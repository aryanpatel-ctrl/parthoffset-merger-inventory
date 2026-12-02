/**
 * Authentication Service
 * Handles login, logout, password reset, and user session
 * Replaces: authApiAdapter.js
 */

import apiClient from '../client';
import { ENDPOINTS } from '../endpoints';
import { STORAGE_KEYS } from '../../config/constants';
import { queryClient } from "../query/queryClient";
import { clearMasterDataCache } from "../../Admin/context/MasterDataContext";

// Master lists some screens keep in localStorage under fixed keys (not tagged to a sign-in)
const SIGNED_IN_CACHE_PREFIXES = ['audit_', 'pendingqty_masters_'];

/** What one user's screens cached must never show to the next person on the same PC */
const clearSignedInCaches = () => {
  clearMasterDataCache();
  try {
    Object.keys(localStorage)
      .filter((k) => SIGNED_IN_CACHE_PREFIXES.some((p) => k.startsWith(p)))
      .forEach((k) => localStorage.removeItem(k));
  } catch { /* storage blocked */ }
};

export const authService = {
  /**
   * User login
   * @param {Object} credentials - { userName, password }
   * @returns {Promise<Object>} Response with tokens and user data
   */
  login: async (credentials) => {
    const response = await apiClient.post('/auth/login', {
      userName: credentials.userName,
      password: credentials.password,
      latitude: credentials.latitude ?? null,
      longitude: credentials.longitude ?? null,
      accuracy: credentials.accuracy ?? null,
    });

    // Store tokens on successful login
    // Note: Backend sends tokens at root level, not inside 'data'
    if (response.status) {
      const { accessToken, refreshToken, user } = response;
      // A session that ended without a logout left the last user's lists behind
      if (accessToken) clearSignedInCaches();
      if (accessToken) {
        localStorage.setItem(STORAGE_KEYS.ACCESS_TOKEN, accessToken);
      }
      if (refreshToken) {
        localStorage.setItem(STORAGE_KEYS.REFRESH_TOKEN, refreshToken);
      }
      if (user) {
        localStorage.setItem(STORAGE_KEYS.USER_DATA, JSON.stringify(user));
      }
    }

    return response;
  },

  /**
   * Get current authenticated user
   * @returns {Promise<Object>} Current user data
   */
  getCurrentUser: async () => {
    return apiClient.get('/auth/currentUser');
  },

  /**
   * User logout
   * @returns {Promise<Object>} Logout response
   */
  logout: async () => {
    try {
      const response = await apiClient.post('/auth/logout', {});
      return response;
    } finally {
      // Always clear local storage on logout
      localStorage.removeItem(STORAGE_KEYS.ACCESS_TOKEN);
      localStorage.removeItem(STORAGE_KEYS.REFRESH_TOKEN);
      localStorage.removeItem(STORAGE_KEYS.USER_DATA);
      // Nothing cached for this user may show to the next one
      queryClient.clear();
      clearSignedInCaches();
    }
  },

  /**
   * Request password reset email
   * @param {string} email - User's email address
   * @returns {Promise<Object>} Response
   */
  forgotPassword: async (email) => {
    return apiClient.post('/auth/forgot-password', { email });
  },

  /**
   * Reset password with token
   * @param {Object} data - { token, password }
   * @returns {Promise<Object>} Response
   */
  resetPassword: async (data) => {
    return apiClient.post('/auth/reset-password', {
      token: data.token,
      password: data.password,
    });
  },

  /**
   * Check if password is valid (for reset validation)
   * @param {Object} data - { password, token }
   * @returns {Promise<Object>} Validation response
   */
  checkPassword: async (data) => {
    return apiClient.post('/auth/check-password', {
      password: data.password,
      token: data.token,
    });
  },

  /**
   * Complete first-time password change using temp token
   * @param {Object} data - { tempToken, currentPassword, newPassword }
   * @returns {Promise<Object>} Response with real tokens on success
   */
  firstTimeChangePassword: async (data) => {
    const response = await apiClient.post('/auth/first-time-change-password', {
      tempToken: data.tempToken,
      currentPassword: data.currentPassword,
      newPassword: data.newPassword,
    });
    // On success store the real tokens
    if (response.status && response.accessToken) {
      localStorage.setItem(STORAGE_KEYS.ACCESS_TOKEN, response.accessToken);
      if (response.refreshToken) {
        localStorage.setItem(STORAGE_KEYS.REFRESH_TOKEN, response.refreshToken);
      }
    }
    return response;
  },

  /**
   * Impersonate another user (admin only)
   * @param {string} userId - User ID to impersonate
   * @returns {Promise<Object>} New session data
   *
   * Note: Token storage is handled by startImpersonation() in UserContext
   * to properly save the original admin token first before swapping.
   */
  impersonate: async (userId) => {
    return apiClient.post(`/auth/impersonate/${userId}`, {});
  },

  /**
   * Check if user is authenticated
   * @returns {boolean} Whether user has valid token
   */
  isAuthenticated: () => {
    return !!localStorage.getItem(STORAGE_KEYS.ACCESS_TOKEN);
  },

  /**
   * Get stored user data
   * @returns {Object|null} User data from storage
   */
  getStoredUser: () => {
    const userData = localStorage.getItem(STORAGE_KEYS.USER_DATA);
    return userData ? JSON.parse(userData) : null;
  },
};

export default authService;
