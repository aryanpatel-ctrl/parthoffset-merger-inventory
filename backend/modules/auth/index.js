/**
 * Auth Module
 * Handles authentication, authorization, users, roles, and permissions
 *
 * Usage:
 *   const auth = require('./modules/auth');
 *   const { User, Role, Permission } = auth.models;
 *   const { authController, userController } = auth.controllers;
 */

const models = require('./models');
const controllers = require('./controllers');
const services = require('./services');
const validators = require('./validators');
const middlewares = require('./middlewares');
const routes = require('./routes');

module.exports = {
  models,
  controllers,
  services,
  validators,
  middlewares,
  routes,

  // Direct exports for convenience
  ...models,
  ...services,
  ...middlewares,
};
