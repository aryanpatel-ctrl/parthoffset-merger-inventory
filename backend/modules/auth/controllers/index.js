/**
 * Auth Module - Controllers Index
 */

const authController = require('./auth.controller');
const userController = require('./user.controller');
const roleController = require('./role.controller');
const permissionController = require('./permission.controller');

module.exports = {
  authController,
  userController,
  roleController,
  permissionController,
};
