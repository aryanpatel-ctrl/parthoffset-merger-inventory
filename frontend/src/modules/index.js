/**
 * Modules Index
 * Central export for all modules
 * Matches backend module structure (plug-and-play)
 *
 * Usage:
 * import { Dashboard } from './modules/dashboard';
 * import { Client, Vendor } from './modules/master';
 */

export * from './auth';
export * from './dashboard';
export * from './master';
export * from './order';
export * from './production';
export * from './process_approval';
export * from './inventory';
export * from './manufacturing';
export * from './reports';
export * from './audit';
