/**
 * API barrel export
 * Usage:
 * import { apiClient, ENDPOINTS } from '../api';
 * import { authService, userService } from '../api/services';
 */

export * from './client';
export * from './endpoints';

// Default exports
export { default as apiClient } from './client';
export { default as endpoints } from './endpoints';

// Re-export all services
export * from './services';
