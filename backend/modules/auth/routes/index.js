/**
 * Auth Module - Routes Index
 */

const express = require('express');
const authRoutes = require('./auth.routes');
const userRoutes = require('./user.routes');
const roleRoutes = require('./role.routes');
const permissionRoutes = require('./permission.routes');

const router = express.Router();

// Mount routes - auth routes at root, others under their prefix
router.use('/user', userRoutes);
router.use('/role', roleRoutes);
router.use('/permission', permissionRoutes);

module.exports = {
  authRoutes,
  adminRoutes: router,  // Combined admin routes for auth module
  userRoutes,
  roleRoutes,
  permissionRoutes,
};
