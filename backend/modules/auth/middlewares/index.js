/**
 * Auth Module - Middlewares Index
 */

const authMiddleware = require('./auth.middleware');
const authJWT = require('./authJWT');
const permissionMiddleware = require('./permission.middleware');

module.exports = {
  authMiddleware,
  authJWT,
  permissionMiddleware,
};
