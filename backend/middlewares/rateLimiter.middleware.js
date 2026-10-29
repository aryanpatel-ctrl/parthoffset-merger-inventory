const jwt = require('jsonwebtoken');
const { rateLimit, ipKeyGenerator } = require('express-rate-limit');

const isDevelopment = process.env.NODE_ENV !== 'production';
const WINDOW_15_MIN = 15 * 60 * 1000;

/** The visitor's IP (IPv6 grouped by /56 so one machine cannot rotate addresses) */
const ipKey = (req) => ipKeyGenerator(req.ip || '');

// The limiter runs before cookie-parser, so the cookie is read from the raw header
const cookieToken = (req) => {
  const match = /(?:^|;\s*)accessToken=([^;]+)/.exec(req.headers.cookie || '');
  if (!match) return null;
  try {
    return decodeURIComponent(match[1]);
  } catch (e) {
    return null;
  }
};

/**
 * Logged-in user id from the access token (same places authJWT reads it), or null.
 * The general limiter runs before authJWT, so it checks the token itself; an invalid or expired
 * token falls back to the IP key and authJWT still rejects the request.
 */
const tokenUserId = (req) => {
  const token = req.cookies?.accessToken
    || cookieToken(req)
    || req.headers.authorization?.split(' ')[1];
  if (!token || !process.env.JWT_SECRET) return null;
  try {
    const decoded = jwt.verify(token, process.env.JWT_SECRET);
    return decoded?.id ? String(decoded.id) : null;
  } catch (e) {
    return null;
  }
};

// Office staff share one public IP, so logged-in traffic is counted per user, not per IP
const userOrIpKey = (req) => {
  const userId = tokenUserId(req);
  return userId ? `user:${userId}` : `ip:${ipKey(req)}`;
};

/**
 * General API rate limiter: per logged-in user (per IP when not logged in)
 * Development: 10000 requests per 15 minutes
 * Production: 3000 requests per 15 minutes (a busy ERP screen makes several calls per click)
 * RATE_LIMIT_MAX (environment) sets another limit for both
 */
const apiLimiter = rateLimit({
  windowMs: WINDOW_15_MIN,
  limit: parseInt(process.env.RATE_LIMIT_MAX, 10) || (isDevelopment ? 10000 : 3000),
  keyGenerator: userOrIpKey,
  message: {
    status: false,
    message: 'Too many requests, please try again later.',
  },
  standardHeaders: true,
  legacyHeaders: false,
});

// The login / reset identifier, so one person's typos do not lock out the whole office IP
const identifierOf = (req) => String(req.body?.userName || req.body?.email || '').trim().toLowerCase();

/**
 * Login rate limiter: failed attempts per IP + user name (successful logins are not counted)
 * Development: 50 failed attempts per 15 minutes
 * Production: 10 failed attempts per 15 minutes
 */
const authLimiter = rateLimit({
  windowMs: WINDOW_15_MIN,
  limit: isDevelopment ? 50 : 10,
  keyGenerator: (req) => `login:${ipKey(req)}:${identifierOf(req)}`,
  skipSuccessfulRequests: true,
  message: {
    status: false,
    message: 'Too many login attempts, please try again after 15 minutes.',
  },
  standardHeaders: true,
  legacyHeaders: false,
});

/**
 * Password reset rate limiter (forgot / reset password), per IP
 * Development: 10 attempts per hour
 * Production: 5 attempts per hour
 */
const passwordResetLimiter = rateLimit({
  windowMs: 60 * 60 * 1000, // 1 hour
  limit: isDevelopment ? 10 : 5,
  keyGenerator: (req) => `reset:${ipKey(req)}`,
  message: {
    status: false,
    message: 'Too many password reset attempts, please try again later.',
  },
  standardHeaders: true,
  legacyHeaders: false,
});

module.exports = { apiLimiter, authLimiter, passwordResetLimiter, userOrIpKey };
