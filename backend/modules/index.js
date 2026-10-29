/**
 * Modules Index
 * Central export for all modules (Odoo-style architecture)
 *
 * Usage:
 *   const { auth, master, order, production } = require('./modules');
 *   const { User } = auth.models;
 *   const { Department } = master.models;
 */

const auth = require('./auth');
const master = require('./master');
const order = require('./order');
const production = require('./production');
const processApproval = require('./process_approval');
const inventory = require('./inventory');
const manufacturing = require('./manufacturing');
const reports = require('./reports');
const dashboard = require('./dashboard');
const audit = require('./audit');
const notification = require('./notification');

module.exports = {
  auth,
  master,
  order,
  production,
  processApproval,
  inventory,
  manufacturing,
  reports,
  dashboard,
  audit,
  notification,
};
