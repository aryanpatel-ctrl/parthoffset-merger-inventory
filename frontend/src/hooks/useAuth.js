/**
 * useAuth Hook
 * Authentication utilities built on top of UserContext
 * Provides login, logout, token management, and user state
 *
 * Usage:
 * const { user, isAuthenticated, login, logout, getToken } = useAuth();
 */

import { useCallback, useMemo } from 'react';
import { useNavigate } from 'react-router-dom';
import { useUser } from '../Admin/context/UserContext';
import { useApiCall } from '../Admin/context/ApiCallContext';
import { queryClient } from "../api/query/queryClient";

const serverUrl = import.meta.env.VITE_SERVER_URL;

// Storage keys
const STORAGE_KEYS = {
  ACCESS_TOKEN: 'admin_accessToken',
  REFRESH_TOKEN: 'admin_refreshToken',
  ORIGINAL_TOKEN: 'admin_accessToken_original',
  IMPERSONATION_ADMIN: 'admin_impersonation_admin',
  JUST_EXITED_IMPERSONATION: 'admin_just_exited_impersonation',
};

/**
 * Authentication hook
 * @returns {object} Auth utilities and state
 */
export const useAuth = () => {
  const {
    user,
    updateUser,
    resetUser,
    permission,
    isSuperAdmin,
    isImpersonating,
    impersonationMeta,
    startImpersonation,
    exitImpersonation,
  } = useUser();
  const { callApi } = useApiCall();

  /**
   * Check if user is authenticated
   */
  const isAuthenticated = useMemo(() => {
    return !!user && !!getToken();
  }, [user]);

  /**
   * Get current access token
   * @returns {string|null} Access token or null
   */
  function getToken() {
    return localStorage.getItem(STORAGE_KEYS.ACCESS_TOKEN);
  }

  /**
   * Get refresh token
   * @returns {string|null} Refresh token or null
   */
  function getRefreshToken() {
    return localStorage.getItem(STORAGE_KEYS.REFRESH_TOKEN);
  }

  /**
   * Set tokens in localStorage
   * @param {string} accessToken - Access token
   * @param {string} refreshToken - Refresh token (optional)
   */
  const setTokens = useCallback((accessToken, refreshToken) => {
    if (accessToken) {
      localStorage.setItem(STORAGE_KEYS.ACCESS_TOKEN, accessToken);
    }
    if (refreshToken) {
      localStorage.setItem(STORAGE_KEYS.REFRESH_TOKEN, refreshToken);
    }
  }, []);

  /**
   * Clear all auth tokens
   */
  const clearTokens = useCallback(() => {
    localStorage.removeItem(STORAGE_KEYS.ACCESS_TOKEN);
    localStorage.removeItem(STORAGE_KEYS.REFRESH_TOKEN);
    localStorage.removeItem(STORAGE_KEYS.ORIGINAL_TOKEN);
    localStorage.removeItem(STORAGE_KEYS.IMPERSONATION_ADMIN);
  }, []);

  /**
   * Login with username and password
   * @param {string} username - Username
   * @param {string} password - Password
   * @returns {Promise<object>} Login result
   */
  const login = useCallback(async (username, password) => {
    const response = await callApi({
      url: `${serverUrl}/auth/login`,
      method: 'POST',
      body: JSON.stringify({ username, password }),
      showSuccessToast: true,
      showErrorToast: true,
      needsAuthorization: false,
    });

    if (response.status && response.data?.data) {
      const { accessToken, refreshToken, user: userData } = response.data.data;
      setTokens(accessToken, refreshToken);
      updateUser(userData);
      return { success: true, user: userData };
    }

    return { success: false, message: response.message || 'Login failed' };
  }, [callApi, setTokens, updateUser]);

  /**
   * Logout user
   * @param {function} navigateFn - Optional navigate function
   */
  const logout = useCallback(async (navigateFn) => {
    try {
      // Call logout API to invalidate token on server
      await callApi({
        url: `${serverUrl}/auth/logout`,
        method: 'POST',
        showSuccessToast: false,
        showErrorToast: false,
      });
    } catch (error) {
      // Ignore errors, proceed with local logout
    }

    // Clear local state (and every cached query: nothing may show to the next user)
    clearTokens();
    resetUser();
    queryClient.clear();

    // Navigate to login
    if (typeof navigateFn === 'function') {
      navigateFn('/admin/sign-in', { replace: true });
    } else {
      window.location.href = '/admin/sign-in';
    }
  }, [callApi, clearTokens, resetUser]);

  /**
   * Fetch current user data
   * @returns {Promise<object>} User data or null
   */
  const fetchCurrentUser = useCallback(async () => {
    const token = getToken();
    if (!token) return null;

    const response = await callApi({
      url: `${serverUrl}/auth/current-user`,
      method: 'GET',
      showSuccessToast: false,
      showErrorToast: false,
    });

    if (response.status && response.data?.data) {
      updateUser(response.data.data);
      return response.data.data;
    }

    return null;
  }, [callApi, updateUser]);

  /**
   * Check if session is still valid
   * @returns {Promise<boolean>} Whether session is valid
   */
  const checkSession = useCallback(async () => {
    const token = getToken();
    if (!token) return false;

    const response = await callApi({
      url: `${serverUrl}/auth/current-user`,
      method: 'GET',
      showSuccessToast: false,
      showErrorToast: false,
      needsLoader: false,
    });

    return response.status === true;
  }, [callApi]);

  /**
   * Impersonate another user (admin only)
   * @param {string} userId - User ID to impersonate
   * @returns {Promise<object>} Result
   */
  const impersonate = useCallback(async (userId) => {
    const response = await callApi({
      url: `${serverUrl}/auth/impersonate/${userId}`,
      method: 'POST',
      showSuccessToast: true,
    });

    if (response.status && response.data?.data) {
      const { token: impersonationToken, user: impersonatedUser, adminUser } = response.data.data;
      startImpersonation(impersonationToken, impersonatedUser, adminUser);
      return { success: true };
    }

    return { success: false, message: response.message };
  }, [callApi, startImpersonation]);

  /**
   * Exit impersonation and restore admin session
   * @param {function} navigateFn - Optional navigate function
   */
  const stopImpersonation = useCallback((navigateFn) => {
    exitImpersonation(navigateFn);
  }, [exitImpersonation]);

  return {
    // User state
    user,
    permission,
    isAuthenticated,
    isSuperAdmin,
    isImpersonating,
    impersonationMeta,

    // Auth actions
    login,
    logout,
    fetchCurrentUser,
    checkSession,

    // Token management
    getToken,
    getRefreshToken,
    setTokens,
    clearTokens,

    // Impersonation
    impersonate,
    stopImpersonation,

    // User context actions
    updateUser,
    resetUser,
  };
};

export default useAuth;
