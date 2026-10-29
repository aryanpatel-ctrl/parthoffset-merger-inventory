/**
 * Config barrel export
 * Usage: import { API_BASE_URL, PERMISSIONS, ADMIN_ROUTES } from '@config';
 * Usage: import { ITEM_TYPES, UNITS } from '@config';
 */

export * from './constants';
export * from './permissions';
export * from './routes';
export * from './inventoryConstants';

// Default exports for convenience
export { default as constants } from './constants';
export { default as permissions } from './permissions';
export { default as routes } from './routes';
export { default as inventoryConstants } from './inventoryConstants';
