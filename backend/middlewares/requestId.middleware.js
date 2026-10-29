/**
 * Request ID Middleware
 * Adds a unique request ID to each request for tracking and debugging
 */

const { v4: uuidv4 } = require('uuid');

/**
 * Generates a unique request ID and attaches it to the request object
 * Also adds it to response headers for client-side tracking
 */
const requestId = (req, res, next) => {
  // Use existing request ID from header or generate new one
  const id = req.headers['x-request-id'] || uuidv4();

  // Attach to request object
  req.requestId = id;

  // Add to response headers
  res.setHeader('X-Request-ID', id);

  next();
};

module.exports = { requestId };
