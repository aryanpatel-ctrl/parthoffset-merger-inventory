/**
 * CORS configuration
 * Whitelist-based CORS with credentials support
 */

const appConfig = require('./app.config');

// Local addresses (Vite, the local app, this server, and the frontendUrl fallback http://localhost:5174 when
// FRONTEND_URL is not set): never in production, where any page running on a visitor's own machine at such an address
// could call the API with his login (credentials: true; review finding 2026-10-29). Every other origin stays.
const isLocalOrigin = (origin) => /^https?:\/\/(localhost|127\.0\.0\.1|\[::1\])(:\d+)?$/i.test(String(origin || ''));
const allowLocal = process.env.NODE_ENV !== 'production';

// Allowed origins whitelist
const whitelist = [
  'http://localhost:5173',
  'http://localhost:5174',
  'http://localhost:3004',
    'http://erp.parthoffset.shridaay.com',
  'https://erp.parthoffset.shridaay.com',      // Production
  'http://erpuat.parthoffset.shridaay.com',
  'https://erpuat.parthoffset.shridaay.com',
  appConfig.frontendUrl,
  // The supplier pages (quote / PO / return links) are served by this server itself and call its API from the
  // address suppliers reach it on (PUBLIC_APP_URL), so that origin is one of ours
  (process.env.PUBLIC_APP_URL || '').trim().replace(/\/+$/, ''),
  `http://localhost:${process.env.PORT || 4004}`,
  // Add production domains here
  // 'https://parthoffset.com',
  // 'https://admin.parthoffset.com',
].filter(Boolean) // Remove any undefined values
  .filter((origin) => allowLocal || !isLocalOrigin(origin));

/**
 * CORS options with dynamic origin checking
 */
const corsConfig = {
  origin: function (origin, callback) {
    // Allow requests with no origin (mobile apps, curl, Postman)
    if (!origin) {
      return callback(null, true);
    }

    // Check if origin is in whitelist
    if (whitelist.includes(origin)) {
      return callback(null, true);
    }

    // In development, allow all origins
    if (appConfig.env === 'development') {
      return callback(null, true);
    }

    // Reject unknown origins in production
    return callback(new Error('Not allowed by CORS'));
  },

  // Allow credentials (cookies, authorization headers)
  credentials: true,

  // Allowed methods
  methods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'],

  // Allowed headers
  allowedHeaders: [
    'Content-Type',
    'Authorization',
    'X-Requested-With',
    'Accept',
    'Origin',
  ],

  // Expose headers to client
  exposedHeaders: ['Content-Range', 'X-Content-Range'],

  // Preflight cache duration (24 hours)
  maxAge: 86400,
};

module.exports = corsConfig;
