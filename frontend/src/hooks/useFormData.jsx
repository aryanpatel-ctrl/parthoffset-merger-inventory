/**
 * useFormData Hook
 * Centralized form data loading for edit/view modes
 *
 * This hook provides:
 * - Automatic data fetching when ID is present
 * - Field transformations (ObjectId extraction, date formatting)
 * - Array field handling with item-level transformations
 * - Loading state management
 * - Error handling with callbacks
 * - Refetch capability
 *
 * Usage:
 * const { refetch, dataLoaded } = useFormData({
 *   id,
 *   fetchFn: purchaseOrderService.getById,
 *   setFormData,
 *   setLoading,
 *   onError: (msg) => showError("Error", msg),
 *   fieldMap: {
 *     vendor: { type: 'id' },
 *     expectedDeliveryDate: { type: 'date' },
 *     items: {
 *       type: 'array',
 *       default: [{ ...emptyItem }],
 *       itemMap: { paper: { type: 'id' } }
 *     },
 *   },
 * });
 */

import { useEffect, useCallback, useRef, useState } from "react";
import { extractId } from "../utils/apiHelpers";
import { dataOf } from "../api/rows";
import { formatDateForInput } from "../utils/dateHelpers";

/**
 * Transform a single value based on mapping type
 * @param {*} value - The value to transform
 * @param {Object} mapping - The mapping configuration
 * @param {Object} context - Optional context object (e.g., full item for array transforms)
 */
const transformValue = (value, mapping, context = null) => {
  if (!mapping) {
    return value ?? "";
  }

  // Custom transform takes precedence
  if (mapping.transform && typeof mapping.transform === "function") {
    return mapping.transform(value, context);
  }

  switch (mapping.type) {
    case "id":
      return extractId(value, mapping.default ?? "");

    case "date":
      return formatDateForInput(value) || mapping.default || "";

    case "number": {
      if (value === null || value === undefined) {
        return mapping.default ?? 0;
      }
      const num = Number(value);
      return isNaN(num) ? mapping.default ?? 0 : num;
    }

    case "boolean":
      if (value === null || value === undefined) {
        return mapping.default ?? false;
      }
      return Boolean(value);

    case "string":
      return value ?? mapping.default ?? "";

    default:
      return value ?? mapping.default ?? "";
  }
};

/**
 * Transform array items based on itemMap
 */
const transformArrayItems = (items, itemMap) => {
  if (!Array.isArray(items) || items.length === 0) {
    return [];
  }

  return items.map((item) => {
    if (!itemMap || !item) {
      return item;
    }

    const transformedItem = { ...item };

    Object.keys(itemMap).forEach((itemKey) => {
      const itemMapping = itemMap[itemKey];
      // Include fields that have: value, default, OR transform function
      if (item[itemKey] !== undefined || itemMapping.default !== undefined || itemMapping.transform) {
        // Pass the full original item as context for transforms that need sibling values
        transformedItem[itemKey] = transformValue(item[itemKey], itemMapping, item);
      }
    });

    return transformedItem;
  });
};

/**
 * Transform a fetched document into form data based on a fieldMap (see useFormData)
 * @param {Object} rawData - document from the API
 * @param {Object} fieldMap - field transformations
 */
export const transformFormData = (rawData, fieldMap = {}) => {
  if (!rawData || typeof rawData !== "object") {
    return rawData;
  }

  const result = {};

  // Process all fields from raw data
  Object.keys(rawData).forEach((key) => {
    const value = rawData[key];
    const mapping = fieldMap[key];

    if (!mapping) {
      // No mapping defined - use value as-is or empty string
      result[key] = value ?? "";
      return;
    }

    // Handle array type specially
    if (mapping.type === "array") {
      if (Array.isArray(value) && value.length > 0) {
        result[key] = mapping.itemMap
          ? transformArrayItems(value, mapping.itemMap)
          : value;
      } else {
        result[key] = mapping.default || [];
      }
      return;
    }

    // Handle other types - pass full rawData as context for top-level transforms
    result[key] = transformValue(value, mapping, rawData);
  });

  // Add defaults/transforms for fields in fieldMap that aren't in rawData
  Object.keys(fieldMap).forEach((key) => {
    if (!(key in result)) {
      const mapping = fieldMap[key];
      // If there's a transform function, run it with rawData as context
      if (mapping.transform && typeof mapping.transform === "function") {
        result[key] = mapping.transform(rawData[key], rawData);
      } else if (mapping.default !== undefined) {
        if (mapping.type === "array") {
          result[key] = mapping.default || [];
        } else {
          result[key] = mapping.default;
        }
      }
    }
  });

  return result;
};

/**
 * Hook for loading form data in edit/view mode
 * @param {Object} options - Configuration options
 * @param {String} options.id - Document ID (triggers fetch when present)
 * @param {Function} options.fetchFn - Function to fetch data (should accept id and return promise)
 * @param {Function} options.setFormData - Form data setter function
 * @param {Function} options.setLoading - Loading state setter (optional)
 * @param {Function} options.setInitialData - Initial data setter for dirty tracking (optional)
 * @param {Function} options.onError - Error callback (receives error message)
 * @param {Function} options.onSuccess - Success callback (receives transformed data)
 * @param {Object} options.fieldMap - Map of field transformations
 * @param {Boolean} options.enabled - Whether to fetch (default: true if id exists)
 * @param {Array} options.deps - Additional dependencies for refetch
 * @returns {Object} { refetch, dataLoaded }
 *
 * fieldMap structure:
 * {
 *   fieldName: {
 *     type: 'id' | 'date' | 'array' | 'number' | 'boolean' | 'string',
 *     default: defaultValue,          // Value if field is null/undefined
 *     itemMap: { ... },               // For arrays - transformations for each item
 *     transform: (value) => newValue, // Custom transformation function
 *   }
 * }
 */
export const useFormData = (options) => {
  const {
    id,
    fetchFn,
    setFormData,
    setLoading,
    setInitialData,
    onError,
    onSuccess,
    fieldMap = {},
    enabled = true,
    deps = [],
  } = options;

  const mountedRef = useRef(true);
  const [dataLoaded, setDataLoaded] = useState(false);
  const fetchedIdRef = useRef(null);

  // Transformations are pure (module level, shared with the TanStack Query form loader)
  const transformData = useCallback((rawData) => transformFormData(rawData, fieldMap), [fieldMap]);

  /**
   * Load data from API
   */
  const loadData = useCallback(async () => {
    if (!id || !fetchFn || !enabled) {
      return null;
    }

    // Prevent duplicate fetches for same ID
    if (fetchedIdRef.current === id && dataLoaded) {
      return null;
    }

    setLoading?.(true);
    setDataLoaded(false);

    try {
      const response = await fetchFn(id);
      const data = dataOf(response, null);

      if (!mountedRef.current) {
        return null;
      }

      if (data) {
        const transformed = transformData(data);

        // Support async setFormData callbacks (await handles both sync and async)
        await setFormData(transformed);
        setInitialData?.(transformed);
        fetchedIdRef.current = id;
        setDataLoaded(true);

        onSuccess?.(transformed);
        return transformed;
      } else {
        onError?.("No data found");
        return null;
      }
    } catch (error) {
      if (mountedRef.current) {
        const errorMessage =
          error?.message ||
          error?.data?.message ||
          "Failed to load data";
        onError?.(errorMessage);
      }
      return null;
    } finally {
      if (mountedRef.current) {
        setLoading?.(false);
      }
    }
  }, [
    id,
    fetchFn,
    enabled,
    dataLoaded,
    setLoading,
    setFormData,
    setInitialData,
    onSuccess,
    onError,
    transformData,
  ]);

  /**
   * Force refetch (ignores cached state)
   */
  const refetch = useCallback(async () => {
    fetchedIdRef.current = null;
    setDataLoaded(false);
    return loadData();
  }, [loadData]);

  // Auto-load on mount and when ID changes
  useEffect(() => {
    mountedRef.current = true;

    if (id && fetchFn && enabled) {
      loadData();
    }

    return () => {
      mountedRef.current = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [id, enabled, ...deps]);

  // Reset state when ID changes
  useEffect(() => {
    if (!id) {
      fetchedIdRef.current = null;
      setDataLoaded(false);
    }
  }, [id]);

  return {
    refetch,
    dataLoaded,
    isLoading: !dataLoaded && !!id,
  };
};

/**
 * Simplified version for basic forms that just need ID extraction
 * @param {Object} options - Configuration options
 */
export const useSimpleFormData = (options) => {
  const {
    id,
    fetchFn,
    setFormData,
    setLoading,
    setInitialData,
    onError,
    onSuccess,
    idFields = [],  // Array of field names that should have ID extracted
    dateFields = [], // Array of field names that should be formatted as dates
    enabled = true,
  } = options;

  // Build fieldMap from simple arrays
  const fieldMap = {};

  idFields.forEach((field) => {
    fieldMap[field] = { type: "id" };
  });

  dateFields.forEach((field) => {
    fieldMap[field] = { type: "date" };
  });

  return useFormData({
    id,
    fetchFn,
    setFormData,
    setLoading,
    setInitialData,
    onError,
    onSuccess,
    fieldMap,
    enabled,
  });
};

export default useFormData;
