/**
 * Application configuration
 * Centralizes all environment-based settings
 */

function parseTrustProxy(raw, env) {
  const value = raw === undefined || raw === null ? '' : String(raw).trim();
  if (value === '') return env === 'production' ? 1 : 'loopback';
  if (/^\d+$/.test(value)) return Number(value);
  if (value.toLowerCase() === 'false') return false;
  // "true" would trust every X-Forwarded-For (anyone could pick their own IP): one hop instead
  if (value.toLowerCase() === 'true') return 1;
  return value;
}

const appConfig = {
  // Server settings
  port: parseInt(process.env.PORT, 10) || 8001,
  env: process.env.NODE_ENV || 'development',

  // Database
  mongoUri: process.env.MONGO_URI,
  dbName: process.env.DB_NAME || 'parthoffsets',

  // JWT settings
  jwtSecret: process.env.JWT_SECRET,
  jwtExpiresIn: process.env.JWT_EXPIRES_IN || '7d',
  refreshTokenSecret: process.env.REFRESH_TOKEN_SECRET,
  refreshTokenExpiresIn: process.env.REFRESH_TOKEN_EXPIRES_IN || '30d',

  // Encryption
  encryptionSecret: process.env.ENCRYPTION_SECRET,

  // Email settings
  smtp: {
    host: process.env.SMTP_HOST,
    port: parseInt(process.env.SMTP_PORT, 10) || 587,
    secure: process.env.SMTP_SECURE === 'true',
    user: process.env.SMTP_USER,
    pass: process.env.SMTP_PASS,
    fromEmail: process.env.MAIL_FROM_EMAIL,
    fromName: process.env.MAIL_FROM_NAME || 'ParthOffset ERP',
  },

  // Frontend URL (for CORS and emails)
  frontendUrl: process.env.frontend_url || process.env.FRONTEND_URL || 'http://localhost:5174',

  // Express "trust proxy": TRUST_PROXY as a hop count ("1" behind Render's proxy) or a trust name / address list
  // ("loopback", "uniquelocal", "10.0.0.0/8"); without it 1 hop in production, loopback elsewhere
  trustProxy: parseTrustProxy(process.env.TRUST_PROXY, process.env.NODE_ENV || 'development'),

  // Rate limiting
  rateLimitWindowMs: 15 * 60 * 1000, // 15 minutes
  rateLimitMax: parseInt(process.env.RATE_LIMIT_MAX, 10) || 25000, // requests per window

  // Request body limits (JSON / urlencoded; files are multipart and have their own limits)
  bodyLimit: '1mb',
  // The few staff routes that send long lists (app.js LARGE_BODY_ROUTES)
  largeBodyLimit: '5mb',
  // Public supplier quotation sent as JSON instead of multipart
  publicQuoteBodyLimit: '100kb',
  // Public artwork approval: the client's marked-up artwork pages come back as images inside the JSON
  // (was the app-wide 100 MB upload limit; now only this one route)
  artworkApprovalBodyLimit: process.env.ARTWORK_APPROVAL_BODY_LIMIT || '100mb',
  uploadDir: 'uploads',

  // Pagination defaults
  defaultPage: 1,
  defaultLimit: 10,
  maxLimit: 100,
};

// Validate required configs in production
if (appConfig.env === 'production') {
  const required = ['mongoUri', 'jwtSecret', 'refreshTokenSecret'];
  const missing = required.filter(key => !appConfig[key]);

  if (missing.length > 0) {
    throw new Error(`Missing required config: ${missing.join(', ')}`);
  }
}

module.exports = appConfig;
module.exports.parseTrustProxy = parseTrustProxy;
