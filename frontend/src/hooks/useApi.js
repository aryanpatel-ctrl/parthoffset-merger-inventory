/**
 * useApi Hook
 * Simplified API wrapper with loading and error state management
 * Built on top of ApiCallContext
 *
 * Usage:
 * const { data, loading, error, execute } = useApi();
 *
 * // Execute an API call
 * const result = await execute({
 *   url: '/api/users',
 *   method: 'GET',
 * });
 *
 * // Or with automatic state tracking:
 * const { data, loading, error, fetch } = useApi('/api/users');
 */

import { useState, useCallback, useRef, useEffect } from 'react';
import { useApiCall } from '../Admin/context/ApiCallContext';

/**
 * API hook with state management
 * @param {string} initialUrl - Optional initial URL for auto-fetch
 * @param {object} initialOptions - Optional initial options
 * @returns {object} API state and methods
 */
export const useApi = (initialUrl = null, initialOptions = {}) => {
  const { callApi } = useApiCall();

  const [data, setData] = useState(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState(null);

  // Track if component is mounted to prevent state updates after unmount
  const mountedRef = useRef(true);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  /**
   * Execute an API call with custom options
   * @param {object} options - API call options
   * @returns {Promise<object>} Response data
   */
  const execute = useCallback(async (options = {}) => {
    if (!mountedRef.current) return null;

    setLoading(true);
    setError(null);

    try {
      const response = await callApi({
        showSuccessToast: false,
        showErrorToast: true,
        needsLoader: false, // We manage our own loading state
        ...options,
      });

      if (!mountedRef.current) return null;

      if (response.status) {
        setData(response.data);
        return { success: true, data: response.data };
      } else {
        const errorMsg = response.message || 'Request failed';
        setError(errorMsg);
        return { success: false, error: errorMsg };
      }
    } catch (err) {
      if (!mountedRef.current) return null;

      const errorMsg = err.message || 'An error occurred';
      setError(errorMsg);
      return { success: false, error: errorMsg };
    } finally {
      if (mountedRef.current) {
        setLoading(false);
      }
    }
  }, [callApi]);

  /**
   * Fetch data from URL (GET request)
   * @param {string} url - URL to fetch
   * @param {object} params - Query parameters
   * @returns {Promise<object>} Response data
   */
  const get = useCallback(async (url, params = {}) => {
    // Build query string
    const queryString = Object.keys(params).length > 0
      ? '?' + new URLSearchParams(params).toString()
      : '';

    return execute({
      url: `${url}${queryString}`,
      method: 'GET',
    });
  }, [execute]);

  /**
   * POST request
   * @param {string} url - URL to post to
   * @param {object} body - Request body
   * @param {object} options - Additional options
   * @returns {Promise<object>} Response data
   */
  const post = useCallback(async (url, body = {}, options = {}) => {
    return execute({
      url,
      method: 'POST',
      body: JSON.stringify(body),
      showSuccessToast: true,
      ...options,
    });
  }, [execute]);

  /**
   * PUT request
   * @param {string} url - URL to put to
   * @param {object} body - Request body
   * @param {object} options - Additional options
   * @returns {Promise<object>} Response data
   */
  const put = useCallback(async (url, body = {}, options = {}) => {
    return execute({
      url,
      method: 'PUT',
      body: JSON.stringify(body),
      showSuccessToast: true,
      ...options,
    });
  }, [execute]);

  /**
   * DELETE request
   * @param {string} url - URL to delete
   * @param {object} options - Additional options
   * @returns {Promise<object>} Response data
   */
  const del = useCallback(async (url, options = {}) => {
    return execute({
      url,
      method: 'DELETE',
      showSuccessToast: true,
      ...options,
    });
  }, [execute]);

  /**
   * Reset state
   */
  const reset = useCallback(() => {
    setData(null);
    setError(null);
    setLoading(false);
  }, []);

  /**
   * Refetch with last options (for use with initialUrl)
   */
  const refetch = useCallback(async () => {
    if (initialUrl) {
      return get(initialUrl, initialOptions);
    }
  }, [initialUrl, initialOptions, get]);

  // Auto-fetch if initialUrl is provided
  useEffect(() => {
    if (initialUrl) {
      get(initialUrl, initialOptions);
    }
  }, []); // Only on mount

  return {
    // State
    data,
    loading,
    error,

    // Methods
    execute,
    get,
    post,
    put,
    del,
    delete: del, // Alias
    reset,
    refetch,

    // Raw callApi for advanced usage
    callApi,
  };
};

/**
 * Hook for managing async operations with loading state
 * @param {function} asyncFn - Async function to execute
 * @returns {object} { execute, loading, error, data }
 */
export const useAsyncOperation = (asyncFn) => {
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState(null);
  const [data, setData] = useState(null);

  const execute = useCallback(async (...args) => {
    setLoading(true);
    setError(null);

    try {
      const result = await asyncFn(...args);
      setData(result);
      return { success: true, data: result };
    } catch (err) {
      setError(err.message || 'An error occurred');
      return { success: false, error: err.message };
    } finally {
      setLoading(false);
    }
  }, [asyncFn]);

  return { execute, loading, error, data };
};

export default useApi;
