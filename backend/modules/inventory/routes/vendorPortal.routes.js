const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const express = require('express');
const multer = require('multer');
const rateLimit = require('express-rate-limit');
const vendorPortal = require('../services/vendorPortal.service');
const { isValidTokenFormat } = require('../services/vendorLink.service');
const logger = require('../../../utils/logger');

/**
 * Public supplier quotation page: /vendor-quote/:token
 * No login; the private token in the link identifies the RFQ and the supplier.
 * Mounted before the authenticated /admin routes.
 */
const router = express.Router();

const PAGE_DIR = path.join(__dirname, '../../../public/vendor-quote');

// ------------------------------------------------------------------ protections

// Links must never leak through the Referer header, be cached or indexed
const noLeak = (req, res, next) => {
  res.setHeader('Referrer-Policy', 'no-referrer');
  res.setHeader('X-Robots-Tag', 'noindex, nofollow');
  res.setHeader('Cache-Control', 'no-store');
  next();
};

const limiter = (windowMs, max, message, keyGenerator) =>
  rateLimit({
    windowMs,
    max,
    standardHeaders: true,
    legacyHeaders: false,
    message: { status: false, message },
    ...(keyGenerator ? { keyGenerator } : {}),
  });
const readLimiter = limiter(15 * 60 * 1000, 300, 'Too many requests. Please wait a few minutes and try again.');
// Submissions: per link (one supplier cannot flood), and a wider per-IP cap (suppliers can share an office network)
const writePerLink = limiter(60 * 60 * 1000, 30, 'Too many submissions from this link. Please wait a while and try again.', (req) => `link:${req.params.token}`);
const writePerIp = limiter(60 * 60 * 1000, 200, 'Too many submissions. Please wait a while and try again.');
const writeLimiter = [writePerIp, writePerLink];

const validToken = (req, res, next) => {
  if (!isValidTokenFormat(req.params.token)) {
    return res.status(404).json({ status: false, message: vendorPortal.LINK_NOT_FOUND_MESSAGE });
  }
  return next();
};

// ------------------------------------------------------------------ uploads

const ALLOWED_FILES = {
  '.pdf': ['application/pdf'],
  '.jpg': ['image/jpeg'],
  '.jpeg': ['image/jpeg'],
  '.png': ['image/png'],
  '.webp': ['image/webp'],
  '.xls': ['application/vnd.ms-excel'],
  '.xlsx': ['application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'],
  '.doc': ['application/msword'],
  '.docx': ['application/vnd.openxmlformats-officedocument.wordprocessingml.document'],
  '.csv': ['text/csv', 'application/vnd.ms-excel'],
};

const upload = multer({
  storage: multer.diskStorage({
    destination: (req, file, cb) => {
      vendorPortal
        .uploadFolderFor(req.params.token)
        .then((folder) => (folder ? cb(null, folder) : cb(Object.assign(new Error('This quotation link is not valid.'), { statusCode: 404 }))))
        .catch(cb);
    },
    // Random stored name: the original name is kept in the quote record only
    filename: (req, file, cb) => cb(null, `${Date.now()}-${crypto.randomBytes(8).toString('hex')}${path.extname(file.originalname).toLowerCase()}`),
  }),
  limits: { fileSize: 10 * 1024 * 1024, files: vendorPortal.MAX_ATTACHMENTS, fields: 10, fieldSize: 512 * 1024 },
  fileFilter: (req, file, cb) => {
    const ext = path.extname(file.originalname).toLowerCase();
    const types = ALLOWED_FILES[ext];
    if (!types || !types.includes(file.mimetype)) {
      return cb(Object.assign(new Error(`"${file.originalname}" is not an accepted file. Use PDF, image, Excel or Word files.`), { statusCode: 400 }));
    }
    return cb(null, true);
  },
});

const MULTER_MESSAGES = {
  LIMIT_FILE_SIZE: 'A file is larger than 10 MB',
  LIMIT_FILE_COUNT: `You can attach at most ${vendorPortal.MAX_ATTACHMENTS} files`,
  LIMIT_UNEXPECTED_FILE: 'Unexpected file field',
};

const handleUpload = (req, res, next) =>
  upload.array('attachments', vendorPortal.MAX_ATTACHMENTS)(req, res, (err) => {
    if (!err) return next();
    const message = MULTER_MESSAGES[err.code] || err.message || 'Upload failed';
    return res.status(err.statusCode || 400).json({ status: false, message });
  });

/** The form sends its data as one JSON field next to the files */
const parsePayload = (req) => {
  if (typeof req.body?.payload === 'string') {
    try {
      return JSON.parse(req.body.payload);
    } catch {
      return null;
    }
  }
  return req.body;
};

/** Files multer already wrote for a request that is refused here (as the service does on its own refusals) */
const discardFiles = (files = []) => {
  (Array.isArray(files) ? files : []).forEach((f) => f?.path && fs.promises.unlink(f.path).catch(() => {}));
};

const send = (res, message, data) => res.json({ status: true, message, data });

const wrap = (fn) => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);

// ------------------------------------------------------------------ API

router.get('/api/:token', noLeak, readLimiter, validToken, wrap(async (req, res) => {
  send(res, 'Quotation page', await vendorPortal.getPage(req.params.token));
}));

router.post('/api/:token/quote', noLeak, writeLimiter, validToken, handleUpload, wrap(async (req, res) => {
  const payload = parsePayload(req);
  if (!payload) {
    // Bad JSON / "null" / "0" in the form field: its files are not kept on the disk (review finding 2026-10-29)
    discardFiles(req.files);
    return res.status(400).json({ status: false, message: 'The form data could not be read. Please reload the page.' });
  }
  const data = await vendorPortal.submitQuote(req.params.token, payload, req.files || [], { ip: req.ip });
  return send(res, data.quote?.revision ? 'Your quotation has been updated' : 'Your quotation has been submitted', data);
}));

router.post('/api/:token/extend', noLeak, writeLimiter, validToken, express.json({ limit: '20kb' }), wrap(async (req, res) => {
  send(res, 'Your quotation validity has been extended', await vendorPortal.extendValidity(req.params.token, req.body || {}));
}));

router.post('/api/:token/decline', noLeak, writeLimiter, validToken, express.json({ limit: '20kb' }), wrap(async (req, res) => {
  send(res, 'Your response has been recorded', await vendorPortal.decline(req.params.token, req.body || {}));
}));

router.get('/api/:token/attachments/:attachmentId', noLeak, readLimiter, validToken, wrap(async (req, res) => {
  await vendorPortal.sendQuoteFile(res, await vendorPortal.getAttachment(req.params.token, req.params.attachmentId));
}));

// ------------------------------------------------------------------ page

// Asset links in index.html carry ?v=N: bump it whenever app.css / app.js change
// The GST engine shared with the ERP (generated by scripts/sync-gst-engine.js)
router.use('/assets/shared', express.static(path.join(PAGE_DIR, '../shared'), { maxAge: '1h', index: false }));
router.use('/assets', express.static(path.join(PAGE_DIR, 'assets'), { maxAge: '1h', index: false }));

router.get('/:token', noLeak, readLimiter, (req, res) => {
  // The page has no inline script; it only talks to this server
  res.setHeader(
    'Content-Security-Policy',
    "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data:; connect-src 'self'; form-action 'self'; frame-ancestors 'none'; base-uri 'none'; object-src 'none'"
  );
  res.sendFile(path.join(PAGE_DIR, 'index.html'));
});

// Errors of the public API: plain message, never internals
// eslint-disable-next-line no-unused-vars
router.use((err, req, res, next) => {
  // A duplicate (two saves of the same quotation at once) or a write conflict with the buyer: "reload", not a 500
  const transient = err && (err.code === 112 || (typeof err.hasErrorLabel === 'function' && err.hasErrorLabel('TransientTransactionError')));
  if (err && (err.code === 11000 || transient) && !err.statusCode) {
    err.statusCode = 409;
    err.message = 'The quotation changed at the same moment (the buyer may have recorded it). Please reload the page and try again.';
  }
  const statusCode = err.statusCode && err.statusCode < 500 ? err.statusCode : 500;
  if (statusCode === 500) logger.error('Vendor quotation page error', { error: err.message, stack: err.stack });
  res.status(statusCode).json({
    status: false,
    message: statusCode === 500 ? 'Something went wrong on our side. Please try again in a few minutes.' : err.message,
    errors: statusCode === 500 ? undefined : err.errors,
  });
});

module.exports = router;
