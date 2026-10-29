/**
 * Master Module
 * Handles all master data: departments, products, clients, vendors, etc.
 *
 * Usage:
 *   const master = require('./modules/master');
 *   const { Department, Product, Client } = master.models;
 */

const models = require('./models');
const controllers = require('./controllers');
const services = require('./services');
const validators = require('./validators');
const routes = require('./routes');

module.exports = {
  models,
  controllers,
  services,
  validators,
  routes,

  // Direct exports for convenience
  ...models,
  ...services,
};
