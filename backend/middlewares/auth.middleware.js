const jwt = require('jsonwebtoken');
const User = require('../models/user.model');
const ApiError = require('../utils/ApiError');
const asyncHandler = require('../utils/asyncHandler');
const config = require('../config/app.config');

/**
 * Authenticate user via JWT token
 */
const authenticate = asyncHandler(async (req, res, next) => {
  // Get token from header, cookie, or query
  const token =
    req.cookies?.accessToken ||
    req.headers.authorization?.split(' ')[1] ||
    req.query.token;

  if (!token) {
    throw ApiError.unauthorized('Access token required');
  }

  // Verify token
  const decoded = jwt.verify(token, config.jwtSecret);

  // Get user
  const user = await User.findById(decoded.id).select('-password');

  if (!user) {
    throw ApiError.unauthorized('User not found');
  }

  if (user.status === 2) {
    throw ApiError.unauthorized('User account is deleted');
  }

  // Check token version if present
  if (decoded.tokenVersion !== undefined && user.tokenVersion !== decoded.tokenVersion) {
    throw ApiError.unauthorized('Invalid session');
  }

  // Attach user to request
  req.user = user._id;
  req.userDoc = user;

  next();
});

/**
 * Optional authentication - doesn't fail if no token
 */
const optionalAuth = asyncHandler(async (req, res, next) => {
  const token =
    req.cookies?.accessToken ||
    req.headers.authorization?.split(' ')[1];

  if (!token) {
    return next();
  }

  try {
    const decoded = jwt.verify(token, config.jwtSecret);
    const user = await User.findById(decoded.id).select('-password');

    if (user && user.status !== 2) {
      req.user = user._id;
      req.userDoc = user;
    }
  } catch (error) {
    // Token invalid, continue without user
  }

  next();
});

module.exports = { authenticate, optionalAuth };
