/**
 * Module Configuration - Auto-Detection System
 *
 * Modules are automatically detected based on folder existence.
 * If a module folder exists in /modules/, it will be loaded.
 * If a module folder is deleted, the app continues without it.
 *
 * You can also manually override modules here:
 * - Set to `false` to disable even if folder exists
 * - Set to `true` to explicitly enable (default behavior)
 *
 * IMPORTANT:
 * - 'core' is always required and cannot be disabled
 * - Some modules depend on others (see moduleDependencies)
 */

const fs = require('fs');
const path = require('path');

// Path to modules directory
const modulesDir = path.join(__dirname, '../modules');

/**
 * Manual overrides (optional)
 * Set to `false` to disable a module even if folder exists
 * Leave empty {} for fully automatic detection
 */
const manualOverrides = {
};

/**
 * All possible modules and their folder names
 */
const allModules = [
  'auth',           // User authentication (part of core - always loaded)
  'master',         // Client, Vendor, Product, etc.
  'order',          // OrderReceived, SalesOrderBooking
  'production',     // ArtWork, JobSheetPreparation
  'process_approval', // Foils, Emboss, DieDrawing, etc.
  'inventory',      // MR, PO, GRN, Stock, etc.
  'manufacturing',  // Job Work Outward / Inward
  'reports',        // Reports
  'dashboard',      // Dashboard
  'audit',          // Audit logs
  'notification',   // Notification history
];

/**
 * Check if a module folder exists
 * @param {string} moduleName - Name of the module
 * @returns {boolean}
 */
const moduleExists = (moduleName) => {
  const modulePath = path.join(modulesDir, moduleName);
  try {
    return fs.existsSync(modulePath) && fs.statSync(modulePath).isDirectory();
  } catch {
    return false;
  }
};

/**
 * Check if a module is enabled
 * Priority: manual override > folder existence
 * @param {string} moduleName - Name of the module
 * @returns {boolean}
 */
const isModuleEnabled = (moduleName) => {
  // Core is always enabled
  if (moduleName === 'core') return true;

  // Auth is part of core - always enabled if folder exists
  if (moduleName === 'auth') return moduleExists('auth');

  // Check manual override first
  if (manualOverrides[moduleName] === false) {
    return false;
  }

  // Auto-detect based on folder existence
  return moduleExists(moduleName);
};

/**
 * Get list of enabled modules (auto-detected)
 * @returns {string[]}
 */
const getEnabledModules = () => {
  return allModules.filter(m => isModuleEnabled(m));
};

/**
 * Get list of available modules (folders that exist)
 * @returns {string[]}
 */
const getAvailableModules = () => {
  return allModules.filter(m => moduleExists(m));
};

/**
 * Module dependencies
 * If a module depends on another, the dependency must be enabled/present
 */
const moduleDependencies = {
  core: [],
  auth: ['core'],
  master: ['core'],
  order: ['core', 'master'],
  production: ['core', 'master', 'order'],
  process_approval: ['core', 'production'],
  inventory: ['core', 'master'],
  manufacturing: ['core', 'master', 'inventory'],
  reports: ['core'],
  dashboard: ['core'],
  audit: ['core'],
  notification: ['core'],
};

/**
 * Validate module dependencies
 * Only warns if dependencies are missing (doesn't block startup)
 * @returns {Object} { valid: boolean, errors: string[], warnings: string[] }
 */
const validateDependencies = () => {
  const errors = [];
  const warnings = [];

  for (const [module, deps] of Object.entries(moduleDependencies)) {
    if (isModuleEnabled(module)) {
      for (const dep of deps) {
        if (!isModuleEnabled(dep)) {
          // For optional modules, just warn
          if (dep !== 'core') {
            warnings.push(`Module '${module}' requires '${dep}' - some features may not work`);
          } else {
            // Core is required - this is an error
            errors.push(`Module '${module}' requires 'core' to be enabled`);
          }
        }
      }
    }
  }

  return {
    valid: errors.length === 0,
    errors,
    warnings,
  };
};

/**
 * Print module status on startup
 */
const printModuleStatus = () => {
  console.log('\n=== Module Status ===');
  allModules.forEach(m => {
    const exists = moduleExists(m);
    const enabled = isModuleEnabled(m);
    const override = manualOverrides[m] !== undefined;

    let status = '';
    if (!exists) {
      status = '❌ Not installed (folder missing)';
    } else if (!enabled) {
      status = '⏸️  Disabled (manual override)';
    } else {
      status = '✅ Enabled';
    }

    console.log(`  ${m.padEnd(18)} ${status}`);
  });
  console.log('=====================\n');
};

module.exports = {
  manualOverrides,
  allModules,
  moduleExists,
  isModuleEnabled,
  getEnabledModules,
  getAvailableModules,
  moduleDependencies,
  validateDependencies,
  printModuleStatus,
};
