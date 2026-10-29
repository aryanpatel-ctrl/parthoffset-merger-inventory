/**
 * CORS configuration
 * Whitelist-based CORS with credentials support
 */

const appConfig = require('./app.config');


// Allowed origins whitelist
const whitelist = [
  'http://localhost:5173',
  'http://localhost:5174',
  'http://localhost:3000',
    'http://erp.parthoffset.shridaay.com',
  'https://erp.parthoffset.shridaay.com',      // Production
  'http://erpuat.parthoffset.shridaay.com',
  'https://erpuat.parthoffset.shridaay.com',
  appConfig.frontendUrl,
  // Add production domains here
  // 'https://parthoffset.com',
  // 'https://admin.parthoffset.com',
].filter(Boolean); // Remove any undefined values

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
