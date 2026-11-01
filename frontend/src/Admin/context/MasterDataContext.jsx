import React, { createContext, useContext, useState, useEffect, useCallback, useRef } from "react";
import { apiClient } from "../../api/client";
import { STORAGE_KEYS } from "../../config/constants";

const STORAGE_KEY = STORAGE_KEYS.MASTER_DATA || "master_data_cache_v1";
const CACHE_TTL = 30 * 60 * 1000;

const MASTER_DATA_KEYS = [
  "categories",
  "paperTypes",
  "products",
  "clients",
  "vendors",
  "suppliers",
  "papers",
  "inkAndChemicals",
  "users",
  "departments",
  "machines",
  "orderModes",
  "coatings",
  "laminations",
  "pestings",
  "bindings",
  "offsetDies",
  "embossBlocks",
  "foilsBlocks",
];

const CRITICAL_FETCH_CONFIG = [
  { key: "categories", endpoint: "/category", params: { status: 1, limit: 500 } },
  { key: "paperTypes", endpoint: "/paper-type", params: { status: 1, limit: 1000 } },
];

const SECONDARY_FETCH_CONFIG = [
  { key: "products", endpoint: "/product", params: { status: 1, limit: 15000 } },
  { key: "clients", endpoint: "/client", params: { status: "all", limit: 10000 } },
  { key: "vendors", endpoint: "/vendor", params: { status: 1, limit: 1000 } },
  { key: "suppliers", endpoint: "/supplier", params: { status: 1, limit: 1000 } },
  { key: "papers", endpoint: "/paper", params: { status: 1, limit: 1000 } },
  { key: "inkAndChemicals", endpoint: "/ink-and-chemical", params: { status: 1, limit: 20000 } },
  { key: "users", endpoint: "/user", params: { status: 1, limit: 500 } },
  { key: "departments", endpoint: "/department", params: { status: 1, limit: 500 } },
  { key: "machines", endpoint: "/machine", params: { status: 1, limit: 500 } },
  { key: "orderModes", endpoint: "/order-mode", params: { status: 1, limit: 500 } },
  { key: "coatings", endpoint: "/coating", params: { status: 1, limit: 500 } },
  { key: "laminations", endpoint: "/lamination", params: { status: 1, limit: 500 } },
  { key: "pestings", endpoint: "/pesting", params: { status: 1, limit: 500 } },
  { key: "bindings", endpoint: "/binding", params: { status: 1, limit: 500 } },
  { key: "offsetDies", endpoint: "/offset-die", params: { status: 1, limit: 500 } },
  { key: "embossBlocks", endpoint: "/emboss-block", params: { status: 1, limit: 500 } },
  { key: "foilsBlocks", endpoint: "/foils-block", params: { status: 1, limit: 500 } },
];

const MASTER_FETCH_CONFIG = [...CRITICAL_FETCH_CONFIG, ...SECONDARY_FETCH_CONFIG];

const normalizeResponse = (response, defaultValue = []) => {
  if (!response) return defaultValue;
  const responseData = response.data || response;
  let data = responseData;
  if (responseData?.data?.data) {
    data = responseData.data.data;
  } else if (responseData?.data) {
    data = responseData.data;
  }
  if (data?.docs && Array.isArray(data.docs)) {
    data = data.docs;
  }
  if (Array.isArray(defaultValue)) {
    return Array.isArray(data) ? data : defaultValue;
  }
  return data ?? defaultValue;
};

const MasterDataContext = createContext(null);

export const useMasterData = () => {
  const ctx = useContext(MasterDataContext);
  if (!ctx) {
    throw new Error("useMasterData must be used within MasterDataProvider");
  }
  return ctx;
};

const readFromStorage = () => {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    return parsed || null;
  } catch (e) {
    return null;
  }
};

const writeToStorage = (data) => {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(data));
  } catch (e) {
    if (e && e.name === "QuotaExceededError") {
      try {
        // If localStorage 5MB quota is ever exceeded due to large objects,
        // create a lightweight version preserving all essential identifiers and names
        // so NO records are ever lost in the cache.
        const trimmedData = {};
        if (data?.data) {
          Object.keys(data.data).forEach((key) => {
            const arr = data.data[key];
            if (Array.isArray(arr)) {
              trimmedData[key] = arr.map((item) => ({
                _id: item._id,
                name: item.name || item.productName || item.clientName || item.materialName || item.supplierName || item.vendorName || "",
                productName: item.productName,
                productCode: item.productCode,
                clientName: item.clientName,
                clientCode: item.clientCode,
                materialName: item.materialName,
                itemCode: item.itemCode,
                client: item.client,
                category: item.category,
                paperType: item.paperType,
                status: item.status,
              }));
            } else {
              trimmedData[key] = arr;
            }
          });
        }
        localStorage.setItem(
          STORAGE_KEY,
          JSON.stringify({ data: trimmedData, timestamp: data?.timestamp || Date.now() })
        );
      } catch (_) {
        // Fallback: React state in memory already has all records without any quota limit
      }
    }
  }
};

export const clearMasterDataCache = () => {
  try {
    localStorage.removeItem(STORAGE_KEY);
  } catch (_) {}
};

/** The same list again (a reload that changed nothing): kept as it is, so nothing on the page re-renders mid-typing */
const sameList = (a, b) => a === b || (Array.isArray(a) && Array.isArray(b) && a.length === b.length && JSON.stringify(a) === JSON.stringify(b));

export const MasterDataProvider = ({ children }) => {
  const initialData = () => {
    const stored = readFromStorage();
    if (stored && stored.data) {
      const result = {};
      MASTER_DATA_KEYS.forEach((k) => {
        result[k] = stored.data[k] || [];
      });
      return result;
    }
    return MASTER_DATA_KEYS.reduce((acc, k) => {
      acc[k] = [];
      return acc;
    }, {});
  };

  const [data, setData] = useState(initialData);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState(null);
  const fetchingRef = useRef(false);
  const timestampRef = useRef(readFromStorage()?.timestamp || 0);
  const errorsRef = useRef({});

  const fetchOne = useCallback(async (config, force = false) => {
    const { key, endpoint, params } = config;
    try {
      const queryString = new URLSearchParams(params || {}).toString();
      const url = queryString ? `${endpoint}?${queryString}` : endpoint;
      const response = await apiClient.get(url);
      const result = normalizeResponse(response, []);
      errorsRef.current[key] = null;
      return result;
    } catch (err) {
      errorsRef.current[key] = err.message || "Failed";
      return null;
    }
  }, []);

  const fetchAll = useCallback(async (force = false) => {
    if (fetchingRef.current && !force) return;
    fetchingRef.current = true;
    setLoading(true);
    setError(null);

    try {
      // Step 1: Immediately fetch critical masters needed for app navigation (categories, paperTypes)
      const criticalEntries = await Promise.all(
        CRITICAL_FETCH_CONFIG.map(async (cfg) => {
          const result = await fetchOne(cfg, force);
          return [cfg.key, result != null ? result : (data[cfg.key] || [])];
        })
      );

      const criticalData = {};
      criticalEntries.forEach(([k, v]) => {
        criticalData[k] = v;
      });

      setData((prev) => {
        const changed = Object.entries(criticalData).filter(([k, v]) => !sameList(prev[k], v));
        return changed.length ? { ...prev, ...Object.fromEntries(changed) } : prev;
      });

      writeToStorage({
        data: criticalData,
        timestamp: Date.now(),
      });

      // Step 2: Fetch non-critical masters in background after 1.5s delay to leave browser network sockets free
      setTimeout(async () => {
        try {
          const secondaryEntries = await Promise.all(
            SECONDARY_FETCH_CONFIG.map(async (cfg) => {
              const result = await fetchOne(cfg, force);
              return [cfg.key, result != null ? result : (data[cfg.key] || [])];
            })
          );

          const fullData = { ...criticalData };
          secondaryEntries.forEach(([k, v]) => {
            fullData[k] = v;
          });

          const timestamp = Date.now();
          timestampRef.current = timestamp;

          // Only what really changed replaces the lists held: an unchanged reload keeps the same state (no re-render)
          setData((prev) => {
            const changed = Object.entries(fullData).filter(([k, v]) => v && v.length > 0 && !sameList(prev[k], v));
            return changed.length ? { ...prev, ...Object.fromEntries(changed) } : prev;
          });

          writeToStorage({
            data: fullData,
            timestamp,
          });
        } catch (_) {}
      }, 1500);

      const hasAnyError = Object.values(errorsRef.current).some(Boolean);
      if (hasAnyError) {
        setError({ ...errorsRef.current });
      }
    } catch (err) {
      setError(err.message || "Failed to load master data");
    } finally {
      fetchingRef.current = false;
      setLoading(false);
    }
  }, [fetchOne, data]);

  const refreshOne = useCallback(async (key) => {
    const cfg = MASTER_FETCH_CONFIG.find((c) => c.key === key);
    if (!cfg) return;
    setLoading(true);
    const result = await fetchOne(cfg, true);
    if (result != null) {
      setData((prev) => {
        const next = { ...prev, [key]: result };
        const stored = readFromStorage() || { data: {}, timestamp: 0 };
        stored.data[key] = result;
        writeToStorage(stored);
        return next;
      });
    }
    setLoading(false);
  }, [fetchOne]);

  useEffect(() => {
    const hasToken = localStorage.getItem(STORAGE_KEYS.ACCESS_TOKEN);
    if (!hasToken) return;

    const storedTs = timestampRef.current;
    const age = Date.now() - storedTs;
    const hasAnyEmpty = MASTER_DATA_KEYS.some((k) => !data[k] || data[k].length === 0);

    if (hasAnyEmpty || storedTs === 0 || age > CACHE_TTL) {
      fetchAll(true);
    } else {
      fetchAll(false);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const value = {
    data,
    loading,
    error,
    refreshAll: () => fetchAll(true),
    refreshOne,
    get: (key) => data[key] || [],
  };

  return (
    <MasterDataContext.Provider value={value}>
      {children}
    </MasterDataContext.Provider>
  );
};

export default MasterDataContext;
