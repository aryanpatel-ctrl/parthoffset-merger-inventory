const path = require('path');
const express = require('express');
const rateLimit = require('express-rate-limit');
const vendorReturn = require('../services/vendorReturn.service');
const { isValidTokenFormat } = require('../services/vendorLink.service');
const logger = require('../../../utils/logger');

/**
 * Public supplier purchase return page: /vendor-return/:token
 * No login; the private token in the link identifies the return. Mounted before the authenticated /admin routes.
 */
const router = express.Router();
const PAGE_DIR = path.join(__dirname, '../../../public/vendor-return');

const noLeak = (req, res, next) => {
  res.setHeader('Referrer-Policy', 'no-referrer');
  res.setHeader('X-Robots-Tag', 'noindex, nofollow');
  res.setHeader('Cache-Control', 'no-store');
  next();
};
const limiter = (windowMs, max, message, keyGenerator) => rateLimit({
  windowMs, max, standardHeaders: true, legacyHeaders: false, message: { status: false, message }, ...(keyGenerator ? { keyGenerator } : {}),
});
const readLimiter = limiter(15 * 60 * 1000, 300, 'Too many requests. Please wait a few minutes and try again.');
const writeLimiter = [
  limiter(60 * 60 * 1000, 200, 'Too many requests. Please wait a while and try again.'),
  limiter(60 * 60 * 1000, 20, 'Too many responses from this link. Please wait a while and try again.', (req) => `pr-link:${req.params.token}`),
];
const validToken = (req, res, next) => (isValidTokenFormat(req.params.token)
  ? next()
  : res.status(404).json({ status: false, message: vendorReturn.LINK_NOT_FOUND_MESSAGE }));
const wrap = (fn) => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);
const send = (res, message, data) => res.json({ status: true, message, data });

router.get('/api/:token', noLeak, readLimiter, validToken, wrap(async (req, res) => {
  send(res, 'Purchase return', await vendorReturn.getPage(req.params.token));
}));

router.post('/api/:token/decision', noLeak, writeLimiter, validToken, express.json({ limit: '20kb' }), wrap(async (req, res) => {
  send(res, 'Thank you. The buyer has been told.', await vendorReturn.decide(req.params.token, req.body || {}));
}));

router.use('/assets', express.static(path.join(PAGE_DIR, 'assets'), { maxAge: '1h', index: false }));

router.get('/:token', noLeak, readLimiter, (req, res) => {
  res.setHeader(
    'Content-Security-Policy',
    "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data:; font-src 'self'; connect-src 'self'; form-action 'self'; frame-ancestors 'none'; base-uri 'none'; object-src 'none'"
  );
  res.sendFile(path.join(PAGE_DIR, 'index.html'));
});

// eslint-disable-next-line no-unused-vars
router.use((err, req, res, next) => {
  const statusCode = err.statusCode && err.statusCode < 500 ? err.statusCode : 500;
  if (statusCode === 500) logger.error('Supplier return page error', { error: err.message, stack: err.stack });
  res.status(statusCode).json({
    status: false,
    message: statusCode === 500 ? 'Something went wrong on our side. Please try again in a few minutes.' : err.message,
    errors: statusCode === 500 ? undefined : err.errors,
  });
});

module.exports = router;
