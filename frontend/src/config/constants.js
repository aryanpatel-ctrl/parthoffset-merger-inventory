/**
 * Application-wide constants
 * Mirrors backend constants for consistency
 */

// Dynamic API Configuration (supports localhost, 192.168.x.x LAN IPs, and custom domains automatically)
const getApiBaseUrl = () => {
  const envUrl = import.meta.env.VITE_SERVER_URL || 'http://localhost:4004/admin';
  if (typeof window !== 'undefined' && window.location) {
    const host = window.location.hostname;
    if (host && host !== 'localhost' && host !== '127.0.0.1') {
      return envUrl.replace(/localhost|127\.0\.0\.1/, host);
    }
  }
  return envUrl;
};

const getPhotoUrl = () => {
  const envPhoto = import.meta.env.VITE_PHOTO_URL || 'http://localhost:4004/uploads';
  if (typeof window !== 'undefined' && window.location) {
    const host = window.location.hostname;
    if (host && host !== 'localhost' && host !== '127.0.0.1') {
      return envPhoto.replace(/localhost|127\.0\.0\.1/, host);
    }
  }
  return envPhoto;
};

export const API_BASE_URL = getApiBaseUrl();
export const PUBLIC_API_BASE_URL = API_BASE_URL.replace(/\/admin$/, '');
export const PHOTO_URL = getPhotoUrl();

// Storage Keys
export const STORAGE_KEYS = {
  ACCESS_TOKEN: 'admin_accessToken',
  REFRESH_TOKEN: 'admin_refreshToken',
  USER_DATA: 'admin_userData',
  THEME: 'admin_theme',
  MASTER_DATA: 'master_data_cache_v1',
  DROPDOWN_CACHE: 'ddc_',
};

// Status values (soft delete pattern)
export const STATUS = {
  INACTIVE: 0,
  ACTIVE: 1,
  DELETED: 2,
};

// Status labels for display
export const STATUS_LABELS = {
  0: 'Inactive',
  1: 'Active',
  2: 'Deleted',
};

// Pagination defaults
export const PAGINATION = {
  DEFAULT_PAGE: 1,
  DEFAULT_LIMIT: 10,
  MAX_LIMIT: 200,
  PAGE_SIZE_OPTIONS: [10, 25, 50, 100],
};

// Sort options
export const SORT = {
  ASC: 1,
  DESC: -1,
  DEFAULT: '-createdAt',
};

// Order statuses
export const ORDER_STATUS = {
  PENDING: 'pending',
  COMPLETE: 'complete',
  CANCELLED: 'cancelled',
};

// Artwork statuses
export const ARTWORK_STATUS = {
  PENDING: 'pending',
  IN_PROGRESS: 'in_progress',
  COMPLETE: 'complete',
  APPROVED: 'approved',
  REJECTED: 'rejected',
};

// Job statuses
export const JOB_STATUS = {
  PENDING: 'pending',
  IN_PROGRESS: 'in_progress',
  COMPLETE: 'complete',
  ON_HOLD: 'on_hold',
};

// Permission actions
export const PERMISSION_ACTIONS = {
  CREATE: 'create',
  READ: 'read',
  UPDATE: 'update',
  DELETE: 'delete',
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

// File upload settings
export const UPLOAD = {
  MAX_FILE_SIZE: 50 * 1024 * 1024, // 50MB
  ALLOWED_IMAGE_TYPES: ['image/jpeg', 'image/png', 'image/gif', 'image/webp'],
  ALLOWED_DOC_TYPES: ['application/pdf', 'application/msword'],
};

// Date formats
export const DATE_FORMATS = {
  DISPLAY: 'DD/MM/YYYY',
  DISPLAY_TIME: 'DD/MM/YYYY HH:mm',
  API: 'YYYY-MM-DD',
  API_TIME: 'YYYY-MM-DDTHH:mm:ss.SSSZ',
};

// Default export for convenience
export default {
  API_BASE_URL,
  PHOTO_URL,
  STORAGE_KEYS,
  STATUS,
  STATUS_LABELS,
  PAGINATION,
  SORT,
  ORDER_STATUS,
  ARTWORK_STATUS,
  JOB_STATUS,
  PERMISSION_ACTIONS,
  HTTP_STATUS,
  UPLOAD,
  DATE_FORMATS,
};
