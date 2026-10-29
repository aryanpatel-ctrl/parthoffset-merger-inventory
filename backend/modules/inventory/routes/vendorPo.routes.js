const path = require('path');
const express = require('express');
const rateLimit = require('express-rate-limit');
const vendorPo = require('../services/vendorPo.service');
const { isValidTokenFormat } = require('../services/vendorLink.service');
const logger = require('../../../utils/logger');

/**
 * Public supplier purchase order page: /vendor-po/:token
 * No login; the private token in the link identifies the PO. Mounted before the authenticated /admin routes.
 */
const router = express.Router();
const PAGE_DIR = path.join(__dirname, '../../../public/vendor-po');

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
  limiter(60 * 60 * 1000, 20, 'Too many responses from this link. Please wait a while and try again.', (req) => `po-link:${req.params.token}`),
];
const validToken = (req, res, next) => (isValidTokenFormat(req.params.token)
  ? next()
  : res.status(404).json({ status: false, message: vendorPo.LINK_NOT_FOUND_MESSAGE }));
const wrap = (fn) => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);
const send = (res, message, data) => res.json({ status: true, message, data });

router.get('/api/:token', noLeak, readLimiter, validToken, wrap(async (req, res) => {
  send(res, 'Purchase order', await vendorPo.getPage(req.params.token));
}));

router.get('/api/:token/pdf', noLeak, readLimiter, validToken, wrap(async (req, res) => {
  const { pdf, fileName } = await vendorPo.getPdf(req.params.token);
  res.setHeader('Content-Type', 'application/pdf');
  res.setHeader('Content-Disposition', `attachment; filename="${fileName}"`);
  res.send(pdf);
}));

// No confirmation is asked any more (owner decision 2026-10-28): an older copy of the page that still posts an
// answer is told so, and nothing is recorded
router.post(['/api/:token/confirm', '/api/:token/decline'], noLeak, writeLimiter, (req, res) => {
  res.status(410).json({ status: false, message: 'No confirmation is needed: please supply as per this order. Reload the page to see it.' });
});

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
  if (statusCode === 500) logger.error('Supplier PO page error', { error: err.message, stack: err.stack });
  res.status(statusCode).json({
    status: false,
    message: statusCode === 500 ? 'Something went wrong on our side. Please try again in a few minutes.' : err.message,
    errors: statusCode === 500 ? undefined : err.errors,
  });
});

module.exports = router;
