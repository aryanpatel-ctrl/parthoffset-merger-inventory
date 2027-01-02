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
/** The key of this computer once it is registered as a scanner */
export const SCANNER_KEY = 'scanner-key';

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
  // A registered scanner says which one it is (Stock Transfer, Scan records, Scanners)
  const scanner = localStorage.getItem(SCANNER_KEY);
  if (scanner) headers['X-Scanner'] = scanner;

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
// The sign-in dialog over the page (api/query/SignInAgainDialog.jsx) says it is there: an ended session then asks to sign in
// again in place (Frappe: handle_session_expired), keeping what is typed on the page, instead of leaving for the sign-in page
let signInAgainShown = false;
export const setSignInAgain = (shown) => { signInAgainShown = shown; };

/** An ended session (a 401 on any call but the sign-in): the sign-in dialog over the page, else the sign-in page */
export const onSessionEnded = () => {
  const onSignIn = window.location.pathname === '/admin/sign-in' || window.location.pathname === '/';
  const impersonating = !!localStorage.getItem('admin_impersonation_admin');

  if (!onSignIn && signInAgainShown && !impersonating) {
    // The page stays (the app leaves for the sign-in page once the token is gone, so the ended one stays until the
    // dialog's sign-in replaces it); who was signed in stays known, to sign in again as them
    window.dispatchEvent(new CustomEvent('auth:expired'));
  } else {
    localStorage.removeItem(STORAGE_KEYS.ACCESS_TOKEN);
    localStorage.removeItem(STORAGE_KEYS.REFRESH_TOKEN);
    // An ended impersonation (either person's sessions ended / made inactive): no stale banner after the next login
    localStorage.removeItem('admin_accessToken_original');
    localStorage.removeItem('admin_impersonation_admin');
    localStorage.removeItem(STORAGE_KEYS.USER_DATA);
    // Only redirect if not already on login page
    if (!onSignIn) window.location.href = '/admin/sign-in';
  }
};

const handleError = (error, endpoint = '') => {
  // Handle unauthorized errors (token expired); a refused sign-in itself is its form's to say
  if (error.status === HTTP_STATUS.UNAUTHORIZED && !/\/auth\/login$/.test(pathOf(endpoint))) onSessionEnded();

  throw error;
};

/**
 * The order flow's documents remember their version (owner 2026-11-09, the ERP check: a second save silently overwrote
 * the first). A read of one (GET /order-received/:id, /sales-order-booking/:id, /art-work/:id, /job-sheet-preparation/:id,
 * /customer-pos/:id) keeps the `__v` it came with; its next PUT / PATCH sends it back unless the
 * form sent its own, and the server refuses a save made on an older copy (the app's one "Reload" dialog). A save's answer
 * gives the new version (so a form's own autosave doesn't stop its next save); any other change made through a route of
 * the document forgets it, so a save is then sent unchecked, never refused by mistake.
 */
const VERSIONED = /\/(order-received|sales-order-booking|art-work|job-sheet-preparation|customer-pos)\/([0-9a-f]{24}|[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})(\/[^?]*)?$/i;
const ANY_ID = /[0-9a-f]{24}|[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi;
const versions = new Map();
const pathOf = (endpoint) => String(endpoint).replace(/^https?:\/\/[^/]+/i, '').split('?')[0].replace(/\/+$/, '');

const withVersion = (endpoint, options) => {
  const method = (options.method || 'GET').toUpperCase();
  const m = VERSIONED.exec(pathOf(endpoint));
  if (!m || m[3] || !['PUT', 'PATCH'].includes(method) || typeof options.body !== 'string') return options;
  const known = versions.get(m[2].toLowerCase());
  if (known === undefined) return options;
  try {
    const body = JSON.parse(options.body);
    if (!body || typeof body !== 'object' || Array.isArray(body) || body.__v !== undefined) return options;
    return { ...options, body: JSON.stringify({ ...body, __v: known }) };
  } catch {
    return options;
  }
};

const rememberVersion = (endpoint, options, answer) => {
  const method = (options.method || 'GET').toUpperCase();
  const path = pathOf(endpoint);
  const m = VERSIONED.exec(path);
  const v = answer && typeof answer === 'object' ? answer.data?.__v : undefined;
  if (m && !m[3] && (method === 'GET' || method === 'PUT' || method === 'PATCH')) {
    if (v !== undefined && v !== null) versions.set(m[2].toLowerCase(), v);
    else versions.delete(m[2].toLowerCase());
    return;
  }
  if (method !== 'GET') for (const id of path.match(ANY_ID) || []) versions.delete(id.toLowerCase());
};

/**
 * One save is done once (owner 2027-01-01): each save goes with a key. When no answer came (the connection dropped, the
 * server was restarting) the same save sent again goes with the same key, and the server gives the first answer instead
 * of making a second one. Kept for the tab for ten minutes; an answered save forgets its key
 */
const UNANSWERED = "api:unanswered";
const UNANSWERED_MS = 10 * 60_000;
const readUnanswered = () => {
  try { return Object.fromEntries(Object.entries(JSON.parse(sessionStorage.getItem(UNANSWERED) || "{}")).filter(([, v]) => Date.now() - v.at < UNANSWERED_MS)); } catch { return {}; }
};
const keepUnanswered = (id, key) => {
  try {
    const all = readUnanswered();
    if (!key && !all[id]) return;
    if (key) all[id] = { key, at: Date.now() }; else delete all[id];
    sessionStorage.setItem(UNANSWERED, JSON.stringify(all));
  } catch { /* no session storage: the save still goes, without its memory */ }
};
/** A save in a few letters: its address and what is sent (two 32-bit hashes; the server compares the whole save) */
const nameOfSave = (text) => {
  let a = 5381; let b = 52711;
  for (let i = 0; i < text.length; i += 1) { const c = text.charCodeAt(i); a = (a * 33) ^ c; b = (b * 31) ^ c; a |= 0; b |= 0; }
  return `${(a >>> 0).toString(36)}-${(b >>> 0).toString(36)}-${text.length}`;
};
export const newSaveKey = () => (globalThis.crypto?.randomUUID ? globalThis.crypto.randomUUID() : `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}${Math.random().toString(36).slice(2)}`);
/** No answer came: the save may have been done or not */
export const isUnanswered = (error) => !error?.status || [502, 503, 504].includes(error.status);

/**
 * Make an API request
 * @param {string} endpoint - API endpoint (without base URL), e.g. "/supplier". An absolute http(s) URL is used as-is.
 * @param {Object} options - Fetch options. `options.signal` (AbortSignal) is passed to fetch, so a
 *   caller (e.g. TanStack Query) can cancel the request; existing call sites need no change.
 * @returns {Promise<Object>} Response data
 */
const request = async (endpoint, options = {}, retryCount = 0) => {
  const url = /^https?:\/\//i.test(endpoint) ? endpoint : `${API_BASE_URL}${endpoint}`;

  const sent = withVersion(endpoint, options);
  const config = {
    ...sent,
    headers: buildHeaders(options.headers),
  };
  // A file upload (FormData): the browser sets the multipart Content-Type with its boundary; the JSON default must go
  if (typeof FormData !== 'undefined' && options.body instanceof FormData) delete config.headers['Content-Type'];

  const isSave = (options.method || 'GET').toUpperCase() !== 'GET' && !(typeof FormData !== 'undefined' && options.body instanceof FormData);
  const saveId = isSave && !config.headers['Idempotency-Key'] ? nameOfSave(`${options.method} ${endpoint} ${sent.body ?? ''}`) : null;
  if (saveId) config.headers['Idempotency-Key'] = readUnanswered()[saveId]?.key ?? newSaveKey();

  try {
    const response = await fetch(url, config);
    const answer = await handleResponse(response);
    if (saveId) keepUnanswered(saveId, null);
    rememberVersion(endpoint, options, answer);
    // Something changed: the lists, their counts and the home page read again when next shown (queryClient listens)
    if ((options.method || 'GET').toUpperCase() !== 'GET' && typeof window !== 'undefined') window.dispatchEvent(new CustomEvent('api:changed', { detail: { endpoint } }));
    return answer;
  } catch (error) {
    // A cancelled request (page left, newer query) is not an API failure: pass it on untouched
    if (error?.name === 'AbortError') throw error;
    if (saveId) keepUnanswered(saveId, isUnanswered(error) ? config.headers['Idempotency-Key'] : null);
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
    return handleError(error, endpoint);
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
