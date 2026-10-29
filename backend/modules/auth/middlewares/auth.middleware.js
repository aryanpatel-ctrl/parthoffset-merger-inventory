const jwt = require('jsonwebtoken');
const User = require('../../../core/models').User;
const { ApiError } = require('../../../core/utils');
const { asyncHandler } = require('../../../core/utils');
const config = require('../../../core/config/app.config');
const { checkSession } = require('../services/session.service');

/**
 * Authenticate user via JWT token
 */
const authenticate = asyncHandler(async (req, res, next) => {
  // Get token from cookie or header (never from the URL: it would end up in logs and browser history)
  const token =
    req.cookies?.accessToken ||
    req.headers.authorization?.split(' ')[1];

  if (!token) {
    throw ApiError.unauthorized('Access token required');
  }

  // Verify token
  const decoded = jwt.verify(token, config.jwtSecret);

  // Same rule as authJWT: active user, current tokenVersion, impersonator still allowed
  const live = await checkSession(decoded);
  if (!live.user) {
    throw ApiError.unauthorized(live.message);
  }
  const user = await User.findById(decoded.id).select('-password');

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

    if (user && (await checkSession(decoded)).user) {
      req.user = user._id;
      req.userDoc = user;
    }
  } catch (error) {
    // Token invalid, continue without user
  }

  next();
});

module.exports = { authenticate, optionalAuth };
