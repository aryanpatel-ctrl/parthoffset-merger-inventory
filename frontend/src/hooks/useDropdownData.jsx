/**
 * useDropdownData Hook
 * Centralized dropdown data fetching with caching
 *
 * This hook provides:
 * - Single dropdown fetching with useDropdownData
 * - Multiple dropdowns in parallel with useMultipleDropdowns
 * - In-memory caching with TTL
 * - Transform and filter options
 * - Refetch capability
 *
 * Usage (single dropdown):
 * const { data: vendors, loading, error, refetch } = useDropdownData({
 *   endpoint: "/vendor",
 *   params: { status: 1 },
 * });
 *
 * Usage (multiple dropdowns):
 * const { data, loading, errors } = useMultipleDropdowns({
 *   vendors: { endpoint: "/vendor" },
 *   papers: { endpoint: "/paper" },
 *   inks: { endpoint: "/ink-and-chemical" },
 * });
 * const { vendors = [], papers = [], inks = [] } = data;
 */

import { useState, useEffect, useCallback, useRef, useMemo } from "react";
import { apiClient } from "../api/client";
import { queryClient, STALE } from "../api/query/queryClient";
import { qk } from "../api/query/keys";
import { STORAGE_KEYS } from "../config/constants";

// ============================================
// Cache: the app's TanStack QueryClient (one cache + one invalidation system for the whole app).
// Key: ["dropdown", requestEndpoint, sortedQueryString]. Fresh for 5 minutes; the same key is one
// request however many forms ask at once.
// ============================================
const CACHE_TTL = STALE.dropdown; // 5 minutes

// ============================================
// Browser copy of the lists (TEAM: localStorage persistence). After a page reload a form shows its last
// lists at once and refreshes them in the background; when the server cannot be reached the last list
// (up to a day old) is used instead of an empty dropdown. The copy belongs to one sign-in (a tag of the
// access token), so a different person signing in on this browser never sees it.
// ============================================
const STORAGE_PREFIX = STORAGE_KEYS.DROPDOWN_CACHE || "ddc_";
const STORAGE_VERSION = "v2"; // v1 = the old per-endpoint copies (removed on first write)
const PERSIST_MAX_AGE = 24 * 60 * 60 * 1000;

const sessionTag = () => {
  let token = "";
  try {
    token = localStorage.getItem(STORAGE_KEYS.ACCESS_TOKEN) || "";
  } catch {
    return "";
  }
  let hash = 5381;
  for (let i = 0; i < token.length; i += 1) hash = ((hash << 5) + hash + token.charCodeAt(i)) | 0;
  return (hash >>> 0).toString(36);
};

const storageKeyOf = (queryKey) => `${STORAGE_PREFIX}${STORAGE_VERSION}_${sessionTag()}_${JSON.stringify(queryKey.slice(1))}`;

const storageKeys = () => {
  try {
    return Object.keys(localStorage).filter((k) => k.startsWith(STORAGE_PREFIX));
  } catch {
    return [];
  }
};

const removeStored = (predicate = () => true) => {
  storageKeys().filter(predicate).forEach((k) => {
    try { localStorage.removeItem(k); } catch { /* storage unavailable */ }
  });
};

/** The stored copy of a request ({ data, timestamp }) when younger than maxAge */
const readPersisted = (queryKey, maxAge = PERSIST_MAX_AGE) => {
  try {
    const raw = localStorage.getItem(storageKeyOf(queryKey));
    if (!raw) return undefined;
    const stored = JSON.parse(raw);
    return stored?.timestamp && Date.now() - stored.timestamp < maxAge ? stored : undefined;
  } catch {
    return undefined;
  }
};

let staleCopiesPurged = false;
const writePersisted = (queryKey, data) => {
  const key = storageKeyOf(queryKey);
  // Once per page load: drop copies of other sign-ins / the old format
  if (!staleCopiesPurged) {
    staleCopiesPurged = true;
    const own = `${STORAGE_PREFIX}${STORAGE_VERSION}_${sessionTag()}_`;
    removeStored((k) => !k.startsWith(own));
  }
  const value = JSON.stringify({ data, timestamp: Date.now() });
  try {
    localStorage.setItem(key, value);
  } catch (e) {
    if (e?.name !== "QuotaExceededError") return;
    // Full: drop the five oldest copies and try once more
    const byAge = storageKeys()
      .map((k) => {
        try { return [k, JSON.parse(localStorage.getItem(k))?.timestamp || 0]; } catch { return [k, 0]; }
      })
      .sort((a, b) => a[1] - b[1])
      .slice(0, 5)
      .map(([k]) => k);
    removeStored((k) => byAge.includes(k));
    try { localStorage.setItem(key, value); } catch { /* still full: memory cache only */ }
  }
};

/** Stored copies of an endpoint's requests (key part '["<endpoint>",') */
const removePersistedEndpoint = (endpoint) => {
  const marker = `_${JSON.stringify([endpoint]).slice(0, -1)},`;
  removeStored((k) => k.includes(marker));
};

/**
 * Masters served by a light GET /<master>/dropdown endpoint (only the fields forms read, every
 * active row - the list endpoints stop at 200 rows). Requests for these list endpoints are sent there.
 */
const DROPDOWN_ENDPOINTS = {
  "/supplier": "/supplier/dropdown",
  "/vendor": "/vendor/dropdown",
  "/client": "/client/dropdown",
  "/product": "/product/dropdown",
  "/paper": "/paper/dropdown",
  "/ink-and-chemical": "/ink-and-chemical/dropdown",
  "/department": "/department/dropdown",
  "/designation": "/designation/dropdown",
  "/machine": "/machine/dropdown",
  "/order-mode": "/order-mode/dropdown",
  "/paper-type": "/paper-type/dropdown",
  "/category": "/category/dropdown",
  // Not the process options (coating, lamination, binding, pesting …): a form choosing one reads their list, which
  // answers every role's pick right (the dropdown needs the master's read right, lead decision 2026-11-01)
  "/user": "/user/dropdown",
};
// A caller asking for fewer rows than this means it on purpose (e.g. first 100 inks + server search)
const FULL_LIST_LIMIT = 500;

/** Query params without undefined / null values (URLSearchParams would send "undefined") */
const cleanParams = (params) =>
  Object.entries(params || {}).reduce((acc, [key, value]) => {
    if (value !== undefined && value !== null) acc[key] = value;
    return acc;
  }, {});

/**
 * The request actually sent for an endpoint + params.
 * List endpoint of a master -> its dropdown endpoint, keeping the caller's status meaning:
 * status 1 = active only; status missing / "all" = active + inactive (what the list endpoint returned).
 */
const toRequest = (endpoint, params = {}) => {
  const dropdownEndpoint = DROPDOWN_ENDPOINTS[endpoint];
  const keys = Object.keys(params || {});
  // Searches / filters / sorts still go to the full list endpoint
  if (!dropdownEndpoint || keys.some((k) => !["status", "limit"].includes(k))) {
    return { endpoint, params: cleanParams(params) };
  }
  const next = {};
  const status = params.status === undefined || params.status === null ? "" : String(params.status);
  if (status === "0") next.status = "0";
  else if (status !== "1") next.status = "all";
  const limit = Number(params.limit);
  if (limit > 0 && limit < FULL_LIST_LIMIT) next.limit = String(limit);
  return { endpoint: dropdownEndpoint, params: next };
};

/**
 * Clear all cached dropdown data
 */
export const clearDropdownCache = () => {
  queryClient.removeQueries({ queryKey: qk.dropdown.all });
  removeStored();
};

/**
 * Clear specific cache entry
 * @param {String} cacheKey - Cache key to clear ("<request endpoint>?<sorted query string>")
 */
export const clearCacheEntry = (cacheKey) => {
  const [endpoint, queryString = ""] = String(cacheKey || "").split(/\?(.*)/s);
  const queryKey = qk.dropdown.request(endpoint, queryString);
  queryClient.removeQueries({ queryKey, exact: true });
  removeStored((k) => k === storageKeyOf(queryKey));
};

/**
 * Drop every cached list of a master after it is created / updated / deleted,
 * so the next form opened shows the change.
 * @param {String} endpoint - list endpoint, e.g. "/supplier" (its dropdown endpoint is cleared too)
 */
export const invalidateDropdown = (endpoint) => {
  if (!endpoint) return;
  [endpoint, DROPDOWN_ENDPOINTS[endpoint]].filter(Boolean).forEach((e) => {
    // Stale, not removed: a form still open keeps its list; the next one opened refetches
    queryClient.invalidateQueries({ queryKey: qk.dropdown.endpoint(e), refetchType: "none" });
    // The browser copy is out of date too (a reload must not show the old list as fresh)
    removePersistedEndpoint(e);
  });
};

/**
 * Remove every cached list of an endpoint (TEAM: e.g. clearCacheByEndpoint("/product") after a product is saved);
 * the next form that asks fetches it again
 * @param {String} endpoint - list endpoint, e.g. "/product" (its dropdown endpoint is cleared too)
 */
export const clearCacheByEndpoint = (endpoint) => {
  if (!endpoint) return;
  [endpoint, DROPDOWN_ENDPOINTS[endpoint]].filter(Boolean).forEach((e) => {
    queryClient.removeQueries({ queryKey: qk.dropdown.endpoint(e) });
    removePersistedEndpoint(e);
  });
};

/**
 * Normalize API response to extract data array
 * Handles various response formats from backend
 */
const normalizeResponse = (response, defaultValue = []) => {
  if (!response) return defaultValue;

  // Handle axios/fetch response wrapper
  const responseData = response.data || response;

  // Handle nested data structures
  let data = responseData;
  if (responseData?.data?.data) {
    data = responseData.data.data;
  } else if (responseData?.data) {
    data = responseData.data;
  }

  // Handle paginated responses
  if (data?.docs && Array.isArray(data.docs)) {
    data = data.docs;
  }

  // Ensure array if expected
  if (Array.isArray(defaultValue)) {
    return Array.isArray(data) ? data : defaultValue;
  }

  return data ?? defaultValue;
};

/** Params as a sorted query string (part of the cache key) */
const sortedQueryString = (params) => {
  const sortedParams = Object.keys(params || {})
    .sort()
    .reduce((acc, key) => {
      acc[key] = params[key];
      return acc;
    }, {});
  return new URLSearchParams(sortedParams).toString();
};

/** Cache key of the request actually sent for an endpoint + params */
const requestKeyOf = (endpoint, params) => {
  const request = toRequest(endpoint, params);
  return qk.dropdown.request(request.endpoint, sortedQueryString(request.params));
};

/**
 * The cached raw response for an endpoint + params, or undefined. Lets a form opened a second time
 * render its selects filled at once (no loading state) while a stale entry refreshes behind it.
 */
const readCached = (endpoint, params, useCache = true) => {
  if (!endpoint || !useCache) return undefined;
  const key = requestKeyOf(endpoint, params);
  const cached = queryClient.getQueryData(key);
  if (cached !== undefined) return cached;
  // After a reload: the browser copy (fetchRaw puts it in the query cache and refreshes it when stale)
  return readPersisted(key)?.data;
};

/** The last list fetched for an endpoint + params (up to a day old), for when the server cannot be reached */
const readStale = (endpoint, params, useCache = true) => {
  if (!endpoint || !useCache) return undefined;
  const key = requestKeyOf(endpoint, params);
  const cached = queryClient.getQueryData(key);
  return cached !== undefined ? cached : readPersisted(key)?.data;
};

/**
 * Fetch (or reuse) the raw response for an endpoint + params.
 * Same key = one request: a fresh cached response is reused, and a request already on its way is shared.
 * @returns {Promise<Object>} raw API response (normalized per caller)
 */
const fetchRaw = (endpoint, params, { useCache = true, forceRefresh = false } = {}) => {
  const request = toRequest(endpoint, params);
  const queryString = new URLSearchParams(request.params).toString();
  const url = queryString ? `${request.endpoint}?${queryString}` : request.endpoint;
  if (!useCache) return apiClient.get(url);

  const queryKey = requestKeyOf(endpoint, params);
  // First use after a reload: start from the browser copy with its own age, so a copy younger than the
  // cache time is used as it is and an older one is refreshed now
  if (queryClient.getQueryData(queryKey) === undefined) {
    const stored = readPersisted(queryKey);
    if (stored) queryClient.setQueryData(queryKey, stored.data, { updatedAt: stored.timestamp });
  }

  return queryClient.fetchQuery({
    queryKey,
    queryFn: async () => {
      const response = await apiClient.get(url);
      writePersisted(queryKey, response);
      return response;
    },
    // forceRefresh: always ask the server (a request already running for the key is shared)
    staleTime: forceRefresh ? 0 : CACHE_TTL,
    // Dropdown failures are handled by the caller (empty list + error state), no global toast
    meta: { silent: true },
    retry: false,
  });
};

/** Normalized rows for one caller, with its own filter / transform */
const shapeRows = (response, { defaultValue = [], filter, transform } = {}) => {
  let result = normalizeResponse(response, defaultValue);
  if (Array.isArray(result) && filter && typeof filter === "function") {
    result = result.filter(filter);
  }
  if (Array.isArray(result) && transform && typeof transform === "function") {
    result = result.map(transform);
  }
  return result;
};

// ============================================
// Single Dropdown Hook
// ============================================

/**
 * Hook for fetching dropdown/select data
 * @param {Object} options - Configuration options
 * @param {String} options.endpoint - API endpoint (e.g., "/admin/vendor")
 * @param {Object} options.params - Query params (default: { status: 1, limit: 500 })
 * @param {Boolean} options.enabled - Whether to fetch (default: true)
 * @param {Boolean} options.useCache - Use cache (default: true)
 * @param {Function} options.transform - Transform each item in response
 * @param {Function} options.filter - Filter response data
 * @param {*} options.defaultValue - Default value if fetch fails (default: [])
 * @returns {Object} { data, loading, error, refetch }
 */
export const useDropdownData = (options = {}) => {
  const {
    endpoint,
    params = { status: 1, limit: 500 },
    enabled = true,
    useCache = true,
    transform,
    filter,
    defaultValue = [],
  } = options;

  // Already cached (another form loaded it): start filled, without a loading state
  const [data, setData] = useState(() => {
    const cached = enabled ? readCached(endpoint, params, useCache) : undefined;
    return cached === undefined ? defaultValue : shapeRows(cached, { defaultValue, filter, transform });
  });
  const [loading, setLoading] = useState(
    () => !!endpoint && enabled && readCached(endpoint, params, useCache) === undefined
  );
  const [error, setError] = useState(null);
  const mountedRef = useRef(true);

  // Memoize params to prevent unnecessary re-fetches
  const stableParams = useMemo(() => params, [JSON.stringify(params)]);

  const fetchData = useCallback(
    async (forceRefresh = false) => {
      if (!endpoint || !enabled) {
        setLoading(false);
        return;
      }

      // A cached list stays on screen while it refreshes (no loading flash)
      if (forceRefresh || readCached(endpoint, stableParams, useCache) === undefined) setLoading(true);
      setError(null);

      try {
        const response = await fetchRaw(endpoint, stableParams, { useCache, forceRefresh });
        const result = shapeRows(response, { defaultValue, filter, transform });

        if (mountedRef.current) {
          setData(result);
          setError(null);
        }
      } catch (err) {
        if (mountedRef.current) {
          setError(err.message || "Failed to fetch data");
          // Server not reachable: keep showing the last list (TEAM), else the default
          const stale = readStale(endpoint, stableParams, useCache);
          setData(stale !== undefined ? shapeRows(stale, { defaultValue, filter, transform }) : defaultValue);
        }
      } finally {
        if (mountedRef.current) {
          setLoading(false);
        }
      }
    },
    [endpoint, enabled, useCache, stableParams, filter, transform, defaultValue]
  );

  // Initial fetch
  useEffect(() => {
    mountedRef.current = true;
    fetchData();
    return () => {
      mountedRef.current = false;
    };
  }, [fetchData]);

  // Refetch function (bypasses cache)
  const refetch = useCallback(() => fetchData(true), [fetchData]);

  return { data, loading, error, refetch };
};

// ============================================
// Multiple Dropdowns Hook
// ============================================

/** { key: rows } for every config when ALL are cached, else null */
const readAllCached = (configs, enabled, useCache) => {
  if (!enabled || !useCache || !configs) return null;
  const result = {};
  for (const [key, config] of Object.entries(configs)) {
    const { endpoint, params = { status: 1, limit: 500 }, filter, transform, defaultValue = [] } = config || {};
    if (!endpoint) {
      result[key] = defaultValue;
      continue;
    }
    const cached = readCached(endpoint, params, true);
    if (cached === undefined) return null;
    result[key] = shapeRows(cached, { defaultValue, filter, transform });
  }
  return result;
};

/**
 * Fetch multiple dropdowns in parallel
 * @param {Object} configs - Object of { key: { endpoint, params?, filter?, transform? } }
 * @param {Object} options - Global options
 * @param {Boolean} options.enabled - Whether to fetch (default: true)
 * @param {Boolean} options.useCache - Use cache (default: true)
 * @returns {Object} { data, loading, errors, refetch }
 */
export const useMultipleDropdowns = (configs, options = {}) => {
  const { enabled = true, useCache = true } = options;

  // Every list already cached (e.g. the form was opened before): start filled and not loading,
  // so the form renders at once; the lists still refresh in the background when stale
  const [initial] = useState(() => readAllCached(configs, enabled, useCache));
  const [data, setData] = useState(() => initial || {});
  const [loading, setLoading] = useState(() => !initial && enabled && Object.keys(configs || {}).length > 0);
  const [errors, setErrors] = useState({});
  const mountedRef = useRef(true);

  // Memoize configs to prevent unnecessary re-fetches
  const stableConfigs = useMemo(() => configs, [JSON.stringify(configs)]);

  const fetchAll = useCallback(
    async (forceRefresh = false) => {
      if (!enabled || !stableConfigs || Object.keys(stableConfigs).length === 0) {
        setLoading(false);
        return;
      }

      if (forceRefresh || !readAllCached(stableConfigs, enabled, useCache)) setLoading(true);
      const results = {};
      const errorResults = {};

      await Promise.all(
        Object.entries(stableConfigs).map(async ([key, config]) => {
          try {
            const {
              endpoint,
              params = { status: 1, limit: 500 },
              filter,
              transform,
              defaultValue = [],
            } = config;

            if (!endpoint) {
              results[key] = defaultValue;
              return;
            }

            const response = await fetchRaw(endpoint, params, { useCache, forceRefresh });
            results[key] = shapeRows(response, { defaultValue, filter, transform });
          } catch (err) {
            errorResults[key] = err.message || "Failed to fetch";
            // Server not reachable: the last list (TEAM), else the default
            const { endpoint, params = { status: 1, limit: 500 }, filter, transform, defaultValue = [] } = config || {};
            const stale = readStale(endpoint, params, useCache);
            results[key] = stale !== undefined ? shapeRows(stale, { defaultValue, filter, transform }) : defaultValue;
          }
        })
      );

      if (mountedRef.current) {
        setData(results);
        setErrors(errorResults);
        setLoading(false);
      }
    },
    [stableConfigs, enabled, useCache]
  );

  // Initial fetch
  useEffect(() => {
    mountedRef.current = true;
    fetchAll();
    return () => {
      mountedRef.current = false;
    };
  }, [fetchAll]);

  // Refetch function (bypasses cache)
  const refetch = useCallback(() => fetchAll(true), [fetchAll]);

  return { data, loading, errors, refetch };
};

// ============================================
// Predefined Dropdown Configs
// Common dropdown configurations for reuse
// ============================================

export const DROPDOWN_CONFIGS = {
  categories: {
    endpoint: "/category",
    params: { status: 1, limit: 500 },
  },
  paperTypes: {
    endpoint: "/paper-type",
    params: { status: 1, limit: 1000 },
  },
  orderModes: {
    endpoint: "/order-mode",
    params: { status: 1, limit: 500 },
  },
  products: {
    endpoint: "/product",
    params: { status: 1, limit: 10000 },
  },
  vendors: {
    endpoint: "/vendor",
    params: { status: 1, limit: 1000 },
  },
  clients: {
    endpoint: "/client",
    params: { status: "all", limit: 10000 },
  },
  suppliers: {
    endpoint: "/supplier",
    params: { status: 1, limit: 1000 },
  },
  papers: {
    endpoint: "/paper",
    params: { status: 1, limit: 1000 },
  },
  inkAndChemicals: {
    endpoint: "/ink-and-chemical",
    params: { status: 1, limit: 50000 },
  },
  users: {
    endpoint: "/user",
    params: { status: 1, limit: 500 },
  },
  departments: {
    endpoint: "/department",
    params: { status: 1, limit: 500 },
  },
  machines: {
    endpoint: "/machine",
    params: { status: 1, limit: 500 },
  },
  jobCards: {
    endpoint: "/job-card-generate",
    params: { status: 1, limit: 500 },
  },
  locations: {
    endpoint: "/inventory/locations/dropdown",
    params: {},
  },
  stock: {
    endpoint: "/inventory/stock",
    params: { limit: 500 },
  },
};

/**
 * Fetch cached dropdown rows directly from anywhere in the app (TEAM), e.g.
 * fetchCachedDropdown("/category", { status: 1, limit: 500 }). Same cache as the hooks; when the server cannot
 * be reached the last list (up to a day old) is returned, else [].
 * @returns {Promise<Array>} rows
 */
export const fetchCachedDropdown = async (endpoint, params = { status: 1, limit: 500 }) => {
  try {
    const response = await fetchRaw(endpoint, params);
    return normalizeResponse(response, []);
  } catch (err) {
    console.error(`Error fetching cached dropdown ${endpoint}:`, err);
    const stale = readStale(endpoint, params);
    return stale !== undefined ? normalizeResponse(stale, []) : [];
  }
};

/**
 * Convenience hook for common dropdowns
 * @param {Array} keys - Array of dropdown keys from DROPDOWN_CONFIGS
 * @param {Object} overrides - Override specific configs
 * @returns {Object} { data, loading, errors, refetch }
 */
export const useCommonDropdowns = (keys = [], overrides = {}) => {
  const configs = useMemo(() => {
    const result = {};
    keys.forEach((key) => {
      if (DROPDOWN_CONFIGS[key]) {
        result[key] = { ...DROPDOWN_CONFIGS[key], ...overrides[key] };
      }
    });
    return result;
  }, [keys, JSON.stringify(overrides)]);

  return useMultipleDropdowns(configs);
};

export default useDropdownData;
