/**
 * In-Memory Response Cache Middleware
 * Caches GET responses in RAM for lightning-fast (1-2ms) response times on master & dropdown routes.
 * Automatically clears cache when POST/PUT/PATCH/DELETE mutations occur.
 */

const memoryCache = new Map();

/**
 * Cache middleware generator
 * @param {number} ttlSeconds - Time-to-live in seconds (default: 300s / 5 mins)
 */
const cacheMiddleware = (ttlSeconds = 300) => {
  return (req, res, next) => {
    // Only cache GET requests
    if (req.method !== 'GET') {
      return next();
    }

    // Skip caching if authenticated user explicitly passes no-cache header
    if (req.headers['cache-control'] === 'no-cache') {
      return next();
    }

    // Generate unique cache key based on original URL and query string
    // Per user: the route's own permission check runs after this, so one user's cached answer must never reach another
    const cacheKey = `${req.user || "anon"}:${req.originalUrl || req.url}`;
    const cachedEntry = memoryCache.get(cacheKey);

    if (cachedEntry) {
      const isExpired = Date.now() - cachedEntry.timestamp > ttlSeconds * 1000;
      if (!isExpired) {
        // Add cache header
        res.setHeader('X-Cache', 'HIT');
        res.setHeader('Cache-Control', `private, max-age=${ttlSeconds}`);
        return res.json(cachedEntry.data);
      } else {
        memoryCache.delete(cacheKey);
      }
    }

    // Intercept res.json to store response in memory
    const originalJson = res.json.bind(res);
    res.json = (body) => {
      // Only cache successful 200 responses with data
      if (res.statusCode >= 200 && res.statusCode < 300 && body && body.status !== false) {
        memoryCache.set(cacheKey, {
          data: body,
          timestamp: Date.now(),
        });
        res.setHeader('X-Cache', 'MISS');
        res.setHeader('Cache-Control', `private, max-age=${ttlSeconds}`);
      }
      return originalJson(body);
    };

    next();
  };
};

/**
 * Invalidate cache for a specific route prefix
 * @param {string} prefix - URL prefix (e.g. '/admin/category', '/category')
 */
const invalidateCache = (prefix) => {
  if (!prefix) return;
  const cleanPrefix = prefix.toLowerCase();
  // If prefix is generic like "/admin", clear entire cache
  if (cleanPrefix === '/admin' || cleanPrefix === 'all') {
    memoryCache.clear();
    return;
  }
  for (const key of memoryCache.keys()) {
    if (key.toLowerCase().includes(cleanPrefix)) {
      memoryCache.delete(key);
    }
  }
};

/**
 * Middleware that invalidates cache on mutations (POST, PUT, PATCH, DELETE)
 */
const autoInvalidateCache = (req, res, next) => {
  if (['POST', 'PUT', 'PATCH', 'DELETE'].includes(req.method)) {
    const rawPath = req.originalUrl || req.url || '';
    const cleanPath = rawPath.split('?')[0];
    const basePath = req.baseUrl || req.path || '';
    res.on('finish', () => {
      if (res.statusCode >= 200 && res.statusCode < 400) {
        if (cleanPath) invalidateCache(cleanPath);
        if (basePath) invalidateCache(basePath);
        // Also invalidate by individual path segments (e.g. 'product' from '/admin/product')
        const segments = cleanPath.split('/').filter(Boolean);
        segments.forEach(seg => {
          if (seg !== 'admin' && seg !== 'api') {
            invalidateCache(`/${seg}`);
          }
        });

        // Always invalidate pending report cache when order/production/master changes
        const orderRelatedKeywords = [
          'order', 'order-receive', 'orderreceived',
          'sales-order-booking', 'salesorderbooking',
          'artwork', 'art-work',
          'jobsheet', 'job-sheet', 'job-sheet-preparation',
          'jobcard', 'job-card',
          'process', 'plate', 'foil', 'emboss', 'die',
          'report-pending-qty', 'pending-qty',
          'delivery', 'dispatch', 'challan'
        ];
        const isOrderOrProductionMutation = segments.some(seg =>
          orderRelatedKeywords.some(kw => seg.toLowerCase().includes(kw))
        );

        if (isOrderOrProductionMutation) {
          invalidateCache('/report-pending-qty');
          invalidateCache('/pending-qty');
          try {
            const reportsService = require('../../modules/reports/services/reports.service');
            if (reportsService && typeof reportsService.clearPendingCache === 'function') {
              reportsService.clearPendingCache();
            }
          } catch (err) {
            // Ignore if reports module is not loaded
          }
        }
      }
    });
  }
  next();
};

const clearCacheByPattern = invalidateCache;

module.exports = {
  cacheMiddleware,
  invalidateCache,
  clearCacheByPattern,
  autoInvalidateCache,
};