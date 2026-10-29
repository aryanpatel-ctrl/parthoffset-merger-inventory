const { AsyncLocalStorage } = require('async_hooks');

/**
 * Per-request context (logged-in user, IP, user agent) available anywhere in the request's async chain,
 * e.g. inside Mongoose hooks. Used by the audit plugin so every change is attributed to the person who
 * made it, not to whatever happens to be stored in a document's updatedBy field.
 */
const storage = new AsyncLocalStorage();

/** Express middleware: run the rest of the request inside a context (place after authJWT) */
const requestContextMiddleware = (req, res, next) => {
  storage.run(
    {
      userId: req.user?._id || req.user || null,
      ipAddress: req.ip || null,
      userAgent: req.get ? req.get('user-agent') || null : null,
    },
    next
  );
};

/** Current request context, or null outside a request (scripts, seeds, background jobs) */
const getRequestContext = () => storage.getStore() || null;

module.exports = { requestContextMiddleware, getRequestContext };
