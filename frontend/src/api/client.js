/**
 * Centralized API Client
 * Handles all HTTP requests with token management and error handling
 */

import { API_BASE_URL, STORAGE_KEYS, HTTP_STATUS } from '../config/constants';
import { errorMessageFor, isNetworkError, NETWORK_ERROR_MESSAGE } from './httpErrors';

// Default request options
const defaultOptions = {
  headers: {
    'Content-Type': 'application/json',
  },
};

/**
 * Get the current access token from localStorage
 * Token is read fresh on each request to avoid stale token issues
 */
const getToken = () => {
  return localStorage.getItem(STORAGE_KEYS.ACCESS_TOKEN);
};

/**
 * Build headers with authentication
 */
const buildHeaders = (customHeaders = {}) => {
  const headers = {
    ...defaultOptions.headers,
    ...customHeaders,
  };

  // If a caller explicitly sets Content-Type to null/undefined (e.g. for FormData),
  // we must remove it so the browser can automatically set it with the correct boundary.
  if (!headers['Content-Type']) {
    delete headers['Content-Type'];
  }

  const token = getToken();
  if (token) {
    headers.Authorization = `Bearer ${token}`;
  }

  return headers;
};

/**
 * Handle API response
 * @param {Response} response - Fetch response object
 * @returns {Promise<Object>} Parsed response data
 */
const handleResponse = async (response) => {
  const contentType = response.headers.get('content-type');
  const isJson = contentType && contentType.includes('application/json');
  const data = isJson ? await response.json() : await response.text();

  // If response is not ok, throw an error
  if (!response.ok) {
    // Same wording for 403 / 404 / 5xx everywhere (the server's own message wins)
    const error = new Error(errorMessageFor(response.status, isJson ? data : null));
    error.status = response.status;
    error.data = data;
    // Someone else changed the document after this user opened it (#63): one app-wide "Reload" dialog
    if (response.status === 409 && isJson && data?.errorCode === 'ERR_3004') {
      window.dispatchEvent(new CustomEvent('doc:version-conflict', { detail: { message: error.message } }));
    }
    throw error;
  }

  return data;
};

/**
 * Handle API errors
 * @param {Error} error - Error object
 */
const handleError = (error) => {
  // Handle unauthorized errors (token expired)
  if (error.status === HTTP_STATUS.UNAUTHORIZED) {
    // Clear tokens and redirect to login
    localStorage.removeItem(STORAGE_KEYS.ACCESS_TOKEN);
    localStorage.removeItem(STORAGE_KEYS.REFRESH_TOKEN);
    localStorage.removeItem(STORAGE_KEYS.USER_DATA);
    // An ended impersonation (either person's sessions ended / made inactive): no stale banner after the next login
    localStorage.removeItem('admin_accessToken_original');
    localStorage.removeItem('admin_impersonation_admin');

    // Only redirect if not already on login page
    if (
      window.location.pathname !== '/admin/sign-in' &&
      window.location.pathname !== '/'
    ) {
      window.location.href = '/admin/sign-in';
    }
  }

  throw error;
};

/**
 * Make an API request
 * @param {string} endpoint - API endpoint (without base URL). An absolute http(s) URL is used as-is
 *   (list pages build full `${VITE_SERVER_URL}/...` URLs).
 * @param {Object} options - Fetch options. `options.signal` (AbortSignal) is passed to fetch, so a
 *   caller (e.g. TanStack Query) can cancel the request; existing call sites need no change.
 * @returns {Promise<Object>} Response data
 */
const request = async (endpoint, options = {}, retryCount = 0) => {
  const url = /^https?:\/\//i.test(endpoint) ? endpoint : `${API_BASE_URL}${endpoint}`;

  const config = {
    ...options,
    headers: buildHeaders(options.headers),
  };
  // A file upload (FormData): the browser sets the multipart Content-Type with its boundary; the JSON default must go
  if (typeof FormData !== 'undefined' && options.body instanceof FormData) delete config.headers['Content-Type'];

  try {
    const response = await fetch(url, config);
    return await handleResponse(response);
  } catch (error) {
    // A cancelled request (page left, newer query) is not an API failure: pass it on untouched
    if (error?.name === 'AbortError') throw error;
    // A GET that failed on the network or with a server error is tried once more after a short pause (TEAM).
    // 4xx answers (not found, no permission, version conflict, ...) would come back the same: not retried.
    const isGet = !options.method || options.method.toUpperCase() === 'GET';
    const retryable = isNetworkError(error) || !error?.status || error.status >= 500;
    if (retryCount < 1 && isGet && retryable && !options.signal?.aborted) {
      await new Promise((resolve) => setTimeout(resolve, 600));
      return request(endpoint, options, retryCount + 1);
    }
    if (isNetworkError(error)) {
      const networkError = new Error(NETWORK_ERROR_MESSAGE);
      networkError.status = 0;
      networkError.cause = error;
      throw networkError;
    }
    return handleError(error);
  }
};

/**
 * API Client with HTTP method helpers
 */
const apiClient = {
  /**
   * GET request
   * @param {string} endpoint - API endpoint
   * @param {Object} options - Additional fetch options
   */
  get: (endpoint, options = {}) => {
    return request(endpoint, {
      ...options,
      method: 'GET',
    });
  },

  /**
   * POST request
   * @param {string} endpoint - API endpoint
   * @param {Object} data - Request body
   * @param {Object} options - Additional fetch options
   */
  post: (endpoint, data, options = {}) => {
    return request(endpoint, {
      ...options,
      method: 'POST',
      body: JSON.stringify(data),
    });
  },

  /**
   * PUT request
   * @param {string} endpoint - API endpoint
   * @param {Object} data - Request body
   * @param {Object} options - Additional fetch options
   */
  put: (endpoint, data, options = {}) => {
    return request(endpoint, {
      ...options,
      method: 'PUT',
      body: JSON.stringify(data),
    });
  },

  /**
   * PATCH request
   * @param {string} endpoint - API endpoint
   * @param {Object} data - Request body
   * @param {Object} options - Additional fetch options
   */
  patch: (endpoint, data, options = {}) => {
    return request(endpoint, {
      ...options,
      method: 'PATCH',
      body: JSON.stringify(data),
    });
  },

  /**
   * DELETE request
   * @param {string} endpoint - API endpoint
   * @param {Object} options - Additional fetch options
   */
  delete: (endpoint, options = {}) => {
    return request(endpoint, {
      ...options,
      method: 'DELETE',
    });
  },

  /**
   * POST with FormData (for file uploads)
   * @param {string} endpoint - API endpoint
   * @param {FormData} formData - Form data with files
   * @param {Object} options - Additional fetch options
   */
  upload: (endpoint, formData, options = {}) => {
    const token = getToken();
    const headers = {
      'Content-Type': null // Signal buildHeaders to delete it
    };
    if (token) {
      headers.Authorization = `Bearer ${token}`;
    }

    return request(endpoint, {
      ...options,
      method: 'POST',
      headers,
      body: formData,
    });
  },
};

// Export both named and default
export { apiClient, request, getToken, buildHeaders };
export default apiClient;
