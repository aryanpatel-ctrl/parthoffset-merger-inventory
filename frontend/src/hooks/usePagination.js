/**
 * usePagination Hook
 * Encapsulates pagination state management with sessionStorage persistence
 *
 * Usage:
 * const {
 *   page, setPage,
 *   limit, setLimit,
 *   totalDocs, setTotalDocs,
 *   lastPage,
 *   reset
 * } = usePagination({ storageKey: 'users' });
 */

import { useState, useCallback, useMemo, useEffect } from 'react';

/**
 * Pagination state management hook
 * @param {object} options - Configuration options
 * @param {string} options.storageKey - Key prefix for sessionStorage (optional)
 * @param {number} options.defaultLimit - Default items per page (default: 10)
 * @param {number} options.defaultPage - Default starting page (default: 1)
 * @param {boolean} options.persist - Whether to persist to sessionStorage (default: true)
 * @returns {object} Pagination state and controls
 */
export const usePagination = (options = {}) => {
  const {
    storageKey = '',
    defaultLimit = 10,
    defaultPage = 1,
    persist = true,
  } = options;

  // Generate storage keys
  const pageKey = storageKey ? `${storageKey}_page` : 'page';
  const limitKey = storageKey ? `${storageKey}_limit` : 'limit';

  // Initialize from sessionStorage or defaults
  const getInitialPage = () => {
    if (persist) {
      const stored = sessionStorage.getItem(pageKey);
      return stored ? parseInt(stored, 10) : defaultPage;
    }
    return defaultPage;
  };

  const getInitialLimit = () => {
    if (persist) {
      const stored = sessionStorage.getItem(limitKey);
      return stored ? parseInt(stored, 10) : defaultLimit;
    }
    return defaultLimit;
  };

  const [page, setPageState] = useState(getInitialPage);
  const [limit, setLimitState] = useState(getInitialLimit);
  const [totalDocs, setTotalDocs] = useState(0);

  // Calculate last page
  const lastPage = useMemo(() => {
    return Math.max(1, Math.ceil(totalDocs / limit));
  }, [totalDocs, limit]);

  // Calculate pagination info
  const paginationInfo = useMemo(() => {
    const startEntry = totalDocs === 0 ? 0 : (page - 1) * limit + 1;
    const endEntry = Math.min(page * limit, totalDocs);

    return {
      startEntry,
      endEntry,
      totalDocs,
      currentPage: page,
      totalPages: lastPage,
      hasNextPage: page < lastPage,
      hasPrevPage: page > 1,
    };
  }, [page, limit, totalDocs, lastPage]);

  // Set page with persistence
  const setPage = useCallback((newPage) => {
    const validPage = Math.max(1, Math.min(newPage, lastPage || newPage));
    setPageState(validPage);
    if (persist) {
      sessionStorage.setItem(pageKey, validPage.toString());
    }
  }, [lastPage, persist, pageKey]);

  // Set limit with persistence and reset to page 1
  const setLimit = useCallback((newLimit) => {
    setLimitState(newLimit);
    setPageState(1); // Reset to first page when limit changes
    if (persist) {
      sessionStorage.setItem(limitKey, newLimit.toString());
      sessionStorage.setItem(pageKey, '1');
    }
  }, [persist, limitKey, pageKey]);

  // Go to next page
  const nextPage = useCallback(() => {
    if (page < lastPage) {
      setPage(page + 1);
    }
  }, [page, lastPage, setPage]);

  // Go to previous page
  const prevPage = useCallback(() => {
    if (page > 1) {
      setPage(page - 1);
    }
  }, [page, setPage]);

  // Go to first page
  const firstPage = useCallback(() => {
    setPage(1);
  }, [setPage]);

  // Go to last page
  const goToLastPage = useCallback(() => {
    setPage(lastPage);
  }, [setPage, lastPage]);

  // Reset pagination to defaults
  const reset = useCallback(() => {
    setPageState(defaultPage);
    setLimitState(defaultLimit);
    setTotalDocs(0);
    if (persist) {
      sessionStorage.removeItem(pageKey);
      sessionStorage.removeItem(limitKey);
    }
  }, [defaultPage, defaultLimit, persist, pageKey, limitKey]);

  // Update pagination from API response
  const updateFromResponse = useCallback((response) => {
    if (response?.data?.data?.pagination) {
      const { total, totalPages } = response.data.data.pagination;
      setTotalDocs(total || 0);
    } else if (response?.data?.pagination) {
      const { total } = response.data.pagination;
      setTotalDocs(total || 0);
    } else if (typeof response === 'number') {
      setTotalDocs(response);
    }
  }, []);

  // Ensure page doesn't exceed lastPage when totalDocs changes
  useEffect(() => {
    if (lastPage > 0 && page > lastPage) {
      setPage(lastPage);
    }
  }, [lastPage, page, setPage]);

  return {
    // State
    page,
    limit,
    totalDocs,
    lastPage,

    // Setters
    setPage,
    setLimit,
    setTotalDocs,

    // Navigation
    nextPage,
    prevPage,
    firstPage,
    goToLastPage,

    // Utilities
    reset,
    updateFromResponse,
    paginationInfo,

    // For Pagination component compatibility
    paginationProps: {
      page,
      setPage,
      lastPage,
      totalDocs,
      limit,
      setLimit,
    },
  };
};

export default usePagination;
