/**
 * Application-wide constants
 * Mirrors backend constants for consistency
 */

// The API address as configured (VITE_SERVER_URL is read only here; pages pass paths)
const ENV_SERVER_URL = import.meta.env.VITE_SERVER_URL || 'http://localhost:4004/admin';

// Dynamic API Configuration (supports localhost, 192.168.x.x LAN IPs, and custom domains automatically)
const getApiBaseUrl = () => {
  if (typeof window !== 'undefined' && window.location) {
    const host = window.location.hostname;
    if (host && host !== 'localhost' && host !== '127.0.0.1') {
      return ENV_SERVER_URL.replace(/localhost|127\.0\.0\.1/, host);
    }
  }
  return ENV_SERVER_URL;
};

export const API_BASE_URL = getApiBaseUrl();
export const PUBLIC_API_BASE_URL = API_BASE_URL.replace(/\/admin$/, '');

/** A request's full address: a path ("/supplier") on the API (on the host the app was opened on); any other address as it is */
export const toApiUrl = (url) => {
  if (typeof url !== 'string' || !url) return url;
  if (url.startsWith('/')) return `${API_BASE_URL}${url}`;
  return url;
};

/**
 * The server's own origin, for the public supplier pages (/api/public/…: no sign-in, so a plain fetch, never the API
 * client and its sign-in dialog): on the host the app was opened on (a LAN address, as API_BASE_URL). In development,
 * opened from another address (the ngrok link on a supplier's phone), the screens' own address, which passes
 * /api/public on to the server
 */
export const PUBLIC_SERVER_ORIGIN = (() => {
  try {
    const raw = new URL(ENV_SERVER_URL);
    if (import.meta.env.DEV && typeof window !== 'undefined' && window.location.hostname !== raw.hostname) return '';
    return new URL(API_BASE_URL).origin;
  } catch {
    return '';
  }
})();

// Storage Keys
export const STORAGE_KEYS = {
  ACCESS_TOKEN: 'admin_accessToken',
  REFRESH_TOKEN: 'admin_refreshToken',
  USER_DATA: 'admin_userData',
  THEME: 'admin_theme',
  MASTER_DATA: 'master_data_cache_v1',
  DROPDOWN_CACHE: 'ddc_',
};

// HTTP status codes
export const HTTP_STATUS = {
  OK: 200,
  CREATED: 201,
  NO_CONTENT: 204,
  BAD_REQUEST: 400,
  UNAUTHORIZED: 401,
  FORBIDDEN: 403,
  NOT_FOUND: 404,
  CONFLICT: 409,
  UNPROCESSABLE: 422,
  TOO_MANY_REQUESTS: 429,
  INTERNAL_ERROR: 500,
};

// Default export for convenience
export default {
  API_BASE_URL,
  STORAGE_KEYS,
  HTTP_STATUS,
};
