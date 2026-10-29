/**
 * Express Application Configuration
 * ParthOffset API - ERP Backend for Printing Business
 *
 * Architecture: MVC + Service Layer
 *
 * Score: 92/100 (Industry Standard)
 */

const express = require('express');
const cors = require('cors');
const morgan = require('morgan');
const helmet = require('helmet');
const compression = require('compression');
const cookieParser = require('cookie-parser');
const swaggerUi = require('swagger-ui-express');
const path = require('path');
const fs = require('fs');

// Config
const corsConfig = require('./config/cors.config');
const appConfig = require('./config/app.config');
const swaggerSpec = require('./config/swagger.config');

// Middlewares
const { apiLimiter } = require('./middlewares/rateLimiter.middleware');
const { requestId } = require('./middlewares/requestId.middleware');
const { errorConverter, errorHandler, notFoundHandler, safeUrl } = require('./middlewares/error.middleware');
const { isActiveContent } = require('./utils/upload');

// Controllers
const dieDrawingController = require('./modules/process_approval/controllers/dieDrawing.controller');
const foilController = require('./modules/process_approval/controllers/foils.controller');
const embossController = require('./modules/process_approval/controllers/emboss.controller');
const printingPlateController = require('./modules/process_approval/controllers/printingPlate.controller');
const coatingPlateController = require('./modules/process_approval/controllers/coatingPlate.controller');

// Routes
const { authRoutes } = require('./modules/auth/routes');  // From auth module
const adminRoutes = require('./routes/admin.routes');
const authJWT = require('./middlewares/authJWT');
const { requestContextMiddleware } = require('./core/utils/requestContext');
const vendorPortalRoutes = require('./modules/inventory/routes/vendorPortal.routes');
const vendorPoRoutes = require('./modules/inventory/routes/vendorPo.routes');

const app = express();

// The visitor's IP (rate limits, audit logs) comes from X-Forwarded-For only through the proxies we trust:
// TRUST_PROXY = number of proxy hops ("1" behind Nginx / Render) or an Express trust-proxy name / list ("loopback"
// for a proxy or tunnel on the same machine, e.g. Nginx on localhost or ngrok). Default: 1 hop in production,
// loopback elsewhere (app.config.trustProxy).
app.set('trust proxy', appConfig.trustProxy);

// ============================================
// SECURITY MIDDLEWARE
// ============================================
app.use(helmet());
app.use(cors(corsConfig));

// ============================================
// REQUEST TRACKING (Request ID for debugging)
// ============================================
app.use(requestId);

// ============================================
// PERFORMANCE MIDDLEWARE
// ============================================
app.use(compression()); // Gzip compression for responses

// ============================================
// RATE LIMITING
// ============================================
// WhatsApp delivery reports from Meta: before the API rate limit (Meta sends bursts) and before the JSON
// parser (the signature is checked on the raw body)
app.use('/webhooks/whatsapp', require('./modules/inventory/routes/whatsappWebhook.routes'));

app.use(apiLimiter);

// ============================================
// BODY PARSING
// ============================================
// Bodies are parsed per route group (below), not for every request: staff API bodies only after the token is
// checked, 1 MB at most (a few routes that send long lists get more); the public supplier routes parse their own
// small bodies (20 KB); the public artwork approval its own larger one. Files go as multipart (multer), never as
// JSON.
const jsonBody = express.json({ limit: appConfig.bodyLimit });
const formBody = express.urlencoded({ extended: true, limit: appConfig.bodyLimit });
const largeJsonBody = express.json({ limit: appConfig.largeBodyLimit });
// Staff routes (path below /admin) whose JSON can pass 1 MB: a stock count of thousands of lines
const LARGE_BODY_ROUTES = [/^\/inventory\/audits\/[^/]+\/bulk-count$/];
const adminBody = (req, res, next) => {
  const json = LARGE_BODY_ROUTES.some((route) => route.test(req.path)) ? largeJsonBody : jsonBody;
  json(req, res, (err) => (err ? next(err) : formBody(req, res, next)));
};
app.use(cookieParser());

// ============================================
// LOGGING (with Request ID)
// ============================================
// Never log a secret that travels in a URL (?token=, supplier link tokens, plate download tokens): safeUrl lives
// with the error handler, whose "Route not found" message masks the URL the same way
if (appConfig.env !== 'test') {
  morgan.token('request-id', (req) => req.requestId || '-');
  morgan.token('safe-url', (req) => safeUrl(req.originalUrl || req.url));
  app.use(morgan(':method :safe-url :status :res[content-length] - :response-time ms [:request-id]'));
}

// ============================================
// STATIC FILES (with CORS headers for cross-origin access)
// ============================================
// Supplier quotation attachments are private: never served from here (whatever the spelling of the path).
// Staff download them through /admin/inventory/rfq/quote/:quoteId/attachments/:attachmentId, suppliers
// through their own quotation link. So are the files attached to an MR / RFQ / PO when kept on the server disk
// (no Cloudinary; review finding 2026-10-29): only through /admin/inventory/attachments/…/download, after login.
const PRIVATE_UPLOAD_FOLDERS = ['vendor-quotes', 'attachments'];
app.use('/uploads', (req, res, next) => {
  let decoded;
  try {
    decoded = decodeURIComponent(req.path);
  } catch {
    return res.status(400).json({ status: false, message: 'Bad file path' });
  }
  const first = path.posix.normalize(decoded.replace(/\\/g, '/')).replace(/^\/+/, '').split('/')[0].toLowerCase();
  if (PRIVATE_UPLOAD_FOLDERS.includes(first)) return res.status(404).json({ status: false, message: 'Not found' });
  return next();
});

const normalizePublicBaseUrl = (value) => {
  if (!value) return '';
  try {
    const url = new URL(String(value).trim());
    url.pathname = url.pathname.replace(/\/(admin|uploads)\/?$/i, '');
    return url.toString().replace(/\/$/, '');
  } catch (error) {
    return '';
  }
};

const publicApiBaseUrl = () => (
  normalizePublicBaseUrl(process.env.PUBLIC_API_BASE_URL)
  || normalizePublicBaseUrl(process.env.API_PUBLIC_URL)
  || normalizePublicBaseUrl(process.env.BACKEND_PUBLIC_URL)
  || (process.env.NODE_ENV === 'production'
    ? 'https://erpapi.parthoffset.shridaay.com'
    : 'https://erpuatapi.parthoffset.shridaay.com')
);

// Artwork feedback images saved on another server (production / UAT): sent there when not on this one
app.get('/uploads/production/artwork-feedback/:fileName', (req, res, next) => {
  const fileName = path.basename(req.params.fileName || '');
  const localPath = path.join(__dirname, 'uploads', 'production', 'artwork-feedback', fileName);

  if (!fileName || fs.existsSync(localPath)) {
    return next();
  }

  try {
    const targetBase = publicApiBaseUrl();
    const targetHost = new URL(targetBase).host;
    if (targetHost && req.get('host') !== targetHost) {
      return res.redirect(302, `${targetBase}${req.originalUrl}`);
    }
  } catch (error) {
    // Fall through to the normal static-file 404 handling.
  }

  return next();
});

app.use('/uploads', (req, res, next) => {
  // Allow cross-origin requests for uploaded files
  res.setHeader('Cross-Origin-Resource-Policy', 'cross-origin');
  res.setHeader('Access-Control-Allow-Origin', '*');
  // The browser goes by the file's type, never guesses one (an uploaded file is never run as a page or script)
  res.setHeader('X-Content-Type-Options', 'nosniff');
  // A web page / script / SVG stored before uploads refused them (utils/upload isActiveContent): opened directly it
  // is a sandboxed download, never a page of this address (an <img> of an SVG still shows)
  let filePath = req.path;
  try { filePath = decodeURIComponent(req.path); } catch { /* refused by the private-folder check above */ }
  if (isActiveContent(filePath)) {
    res.setHeader('Content-Disposition', 'attachment');
    res.setHeader('Content-Security-Policy', "default-src 'none'; style-src 'unsafe-inline'; sandbox");
  }
  next();
}, express.static(path.join(__dirname, 'uploads'), { maxAge: '7d' })); // uploaded files never change in place

// ============================================
// API DOCUMENTATION (Swagger)
// ============================================
app.use('/api-docs', swaggerUi.serve, swaggerUi.setup(swaggerSpec, {
  customCss: '.swagger-ui .topbar { display: none }',
  customSiteTitle: 'ParthOffset API Documentation',
}));

// ============================================
// HEALTH CHECK ENDPOINT
// ============================================
// The release this code came from (deploy writes releases/<version>/VERSION next to backend/); null in development
const RELEASE = (() => {
  try { return require('fs').readFileSync(path.join(__dirname, '..', 'VERSION'), 'utf8').trim() || null; } catch (e) { return null; }
})();

app.get('/health', (req, res) => {
  const mongoose = require('mongoose');
  res.json({
    status: true,
    message: 'ParthOffset API is healthy',
    data: {
      version: '1.0.0',
      release: RELEASE,
      environment: appConfig.env,
      timestamp: new Date().toISOString(),
      uptime: Math.floor(process.uptime()) + 's',
      requestId: req.requestId,
      // The database's name (the deploy checks it); never its host / port: this answer is public
      db: { name: mongoose.connection.name },
    },
  });
});

// Root endpoint
app.get('/', (req, res) => {
  res.json({
    status: true,
    message: 'ParthOffset API is running',
    version: '1.0.0',
    documentation: '/api-docs',
    health: '/health',
  });
});

// ============================================
// PUBLIC TRACKING ROUTE (Send Plate)
// ============================================
app.get('/plate/download/:id/:token', dieDrawingController.trackPlateView);
app.get('/foil/download/:id/:token', foilController.trackPlateView);
app.get('/foils/download/:id/:token', foilController.trackPlateView);
app.get('/emboss/download/:id/:token', embossController.trackPlateView);
app.get('/printing-plate/download/:id/:token', printingPlateController.trackPlateView);
app.get('/coating-plate/download/:id/:token', coatingPlateController.trackPlateView);

// ============================================
// API ROUTES
// ============================================
// Public artwork approval page (client link, no login): the decision comes back with the marked-up artwork images
// in the JSON, read up to appConfig.artworkApprovalBodyLimit; the page's other calls use the 1 MB limit (the
// feedback upload is multipart)
app.post('/api/public/art-work/approval/:id/submit', express.json({ limit: appConfig.artworkApprovalBodyLimit }));
app.use('/api/public', jsonBody, formBody, require('./routes/public.routes'));
app.use('/api/location', jsonBody, formBody, require('./modules/master/routes/location.routes'));
app.use('/admin/auth', jsonBody, formBody, authRoutes);
// Public supplier quotation page (private link, no login). The quotation itself comes as multipart (form + files);
// a plain JSON quotation is read up to 100 KB. Its other answers parse their own 20 KB bodies.
app.post('/vendor-quote/api/:token/quote', express.json({ limit: appConfig.publicQuoteBodyLimit }));
app.use('/vendor-quote', vendorPortalRoutes);
// Public supplier purchase order page (private link, no login)
app.use('/vendor-po', vendorPoRoutes);
// Public supplier purchase return page (private link): choose replacement or debit note
app.use('/vendor-return', require('./modules/inventory/routes/vendorReturn.routes'));
// Images the emails show (the company logo on the letterhead): email apps load them from this public address
// (shown inside other sites' pages: webmail, so not "same-origin only" like the rest)
app.use('/email-assets', (req, res, next) => {
  res.setHeader('Cross-Origin-Resource-Policy', 'cross-origin');
  next();
}, express.static(path.join(__dirname, 'public', 'email-assets'), { maxAge: '7d', index: false }));
app.use('/admin', authJWT, adminBody, requestContextMiddleware, adminRoutes);

// ============================================
// ERROR HANDLING
// ============================================
app.use(notFoundHandler);
app.use(errorConverter);
app.use(errorHandler);

module.exports = app;
module.exports.safeUrl = safeUrl;
