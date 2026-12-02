/**
 * The list request of ListingLayout, shared with the sidebar prefetch so both build the very same
 * query key (a hovered sidebar link warms exactly the page the list will ask for).
 *
 * Also the list's "where you were" state: page, search, status, sort and filters live in the URL
 * (?page=3&q=steel&sort=-poNumber,-updatedAt), and the last URL of each list is remembered for the
 * session, so coming back from the sidebar / a form returns to the same page.
 */

import apiClient from "../../api/client";
import { rowsOf } from "../../api/rows";

export const DEFAULT_SORT = "-updatedAt";
export const DEFAULT_LIMIT = 10;

/** Default status filter of a list (orders lists start on "Placed") */
export const defaultStatusFor = () => "all";

/** The list request URL (search, status, paging, sort and filters as query params) */
export const buildListUrl = ({ url, query, searchFields = [], preFilters = {}, postFilters = {}, sort, status, page, limit }) => {
  let searchParams = "";
  if (query && query.trim() && searchFields.length > 0) {
    searchParams = `&search=${encodeURIComponent(query.trim())}&searchFields=${encodeURIComponent(JSON.stringify(searchFields))}`;
  }

  const filterString = encodeURIComponent(JSON.stringify({ $and: [preFilters, postFilters] }));

  const sortParam = encodeURIComponent(sort || DEFAULT_SORT);
  return url.includes("?")
    ? `${url}&sort=${sortParam}${searchParams}&status=${status}&page=${page}&limit=${limit}&filter=${filterString}`
    : `${url}?sort=${sortParam}${searchParams}&status=${status}&page=${page}&limit=${limit}&filter=${filterString}`;
};

/** Rows (the one reader of every answer shape, api/rows.js) + the page's pagination */
export const parseListBody = (resp) => ({
  rawData: rowsOf(resp),
  pagination: (Array.isArray(resp?.data) ? resp?.pagination : resp?.data?.pagination || resp?.pagination) || {},
});

/** The params object that is part of the query key (keep the field order: keys hash structurally) */
export const makeListParams = ({ url, search = "", searchFields = [], status, page = 1, limit = DEFAULT_LIMIT, sort, preFilters = {}, postFilters = {} }) => ({
  url,
  search: (search || "").trim(),
  searchFields,
  status,
  page,
  limit,
  sort: sort || DEFAULT_SORT,
  preFilters,
  postFilters,
});

/** Fetch one list page: { rows, total } */
export const fetchListPage = async (params, signal) => {
  const body = await apiClient.get(buildListUrl({ ...params, query: params.search }), { signal });
  const { rawData, pagination } = parseListBody(body);
  return { rows: rawData, total: pagination.total || pagination.totalDocuments || 0 };
};

const escapeRegex = (text) => String(text).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** Filter rows ({ columnName, searchType, searchValue }) -> the Mongo-style filter the API takes */
export const filtersToQuery = (filters) => {
  if (!Array.isArray(filters) || filters.length === 0) return {};
  const parts = filters
    .map((f) => {
      if (!f || !f.columnName || !f.searchType || f.searchValue === undefined || f.searchValue === "") return null;

      let value = typeof f.searchValue === "string" ? f.searchValue.trim() : f.searchValue;
      if (value === "") return null;
      // Text searches stay text, typed letters taken as they are (not as a pattern)
      if (f.searchType === "startsWith" || f.searchType === "contains") value = escapeRegex(value);
      // A plain number compares as a number; a code with leading zeros ("00045") stays text
      else if (typeof value === "string" && /^-?(0|[1-9]\d*)(\.\d+)?$/.test(value)) value = Number(value);

      switch (f.searchType) {
        case "eq":
          return { [f.columnName]: { $eq: value } };
        case "neq":
          return { [f.columnName]: { $ne: value } };
        case "gt":
          return { [f.columnName]: { $gt: value } };
        case "gte":
        case ">=":
          return { [f.columnName]: { $gte: value } };
        case "lt":
          return { [f.columnName]: { $lt: value } };
        case "lte":
        case "<=":
          return { [f.columnName]: { $lte: value } };
        case "between": {
          const dates = String(value).split(",");
          return dates.length === 2 ? { [f.columnName]: { $gte: dates[0], $lte: dates[1] } } : null;
        }
        case "startsWith":
          return { [f.columnName]: { $regex: `^${value}`, $options: "i" } };
        case "contains":
          return { [f.columnName]: { $regex: value, $options: "i" } };
        default:
          return null;
      }
    })
    .filter(Boolean);
  return parts.length > 0 ? { $and: parts } : {};
};

/** Only the filter rows that actually filter (blank rows are UI placeholders) */
export const activeFilters = (filters) =>
  (Array.isArray(filters) ? filters : []).filter(
    (f) => f && f.columnName && f.searchType && f.searchValue !== undefined && f.searchValue !== ""
  );

// ---------------- Page size (per list, per session) ----------------

export const limitStorageKey = (pathname, moduleName, url) =>
  `list:${pathname}:${moduleName !== "default" ? moduleName : (url || "").split("?")[0]}:limit`;

export const readStoredLimit = (key) => {
  try {
    return parseInt(sessionStorage.getItem(key), 10) || DEFAULT_LIMIT;
  } catch {
    return DEFAULT_LIMIT;
  }
};

// ---------------- URL state ----------------

/** Query-string keys a list owns */
export const LIST_URL_KEYS = ["page", "q", "status", "sort", "f"];

/** The list state stored in a query string (missing values are undefined) */
export const readListUrlState = (search) => {
  const params = search instanceof URLSearchParams ? search : new URLSearchParams(search || "");
  const page = parseInt(params.get("page"), 10);
  let filters;
  const rawFilters = params.get("f");
  if (rawFilters) {
    try {
      const parsed = JSON.parse(rawFilters);
      if (Array.isArray(parsed)) filters = parsed;
    } catch {
      /* hand-edited URL: ignore */
    }
  }
  return {
    page: page > 0 ? page : undefined,
    search: params.get("q") ?? undefined,
    status: params.get("status") ?? undefined,
    sort: params.get("sort") ?? undefined,
    filters,
  };
};

/**
 * The query string with this list's state written in (defaults are left out, so a list on its first
 * page with nothing typed has a clean URL). Other params (a page's own ?tab=, ?viewId=) are kept.
 */
export const writeListUrlState = (search, state, defaults) => {
  const params = new URLSearchParams(search || "");
  const set = (key, value, fallback) => {
    if (value === undefined || value === null || value === "" || value === fallback) params.delete(key);
    else params.set(key, String(value));
  };
  set("page", state.page, 1);
  set("q", (state.search || "").trim(), "");
  set("status", state.status, defaults.status);
  set("sort", state.sort, defaults.sort || DEFAULT_SORT);
  const filters = activeFilters(state.filters);
  set("f", filters.length ? JSON.stringify(filters) : "", "");
  return params;
};

// ---------------- Remembered list URL (per session) ----------------

const memoryKey = (pathname) => `listUrl:${pathname.replace(/\/+$/, "")}`;
// Only the list's own state and a page's tab / view are remembered; one-off params (?viewId= popup,
// ?poId= pre-selection) are not
const REMEMBERED_KEYS = [...LIST_URL_KEYS, "tab", "view"];

/** Remember the list's current query string, so the next visit opens the same view */
export const rememberListSearch = (pathname, search) => {
  const all = new URLSearchParams(search || "");
  const params = new URLSearchParams();
  all.forEach((value, key) => {
    if (REMEMBERED_KEYS.includes(key)) params.append(key, value);
  });
  const value = params.toString();
  try {
    sessionStorage.setItem(memoryKey(pathname), value ? `?${value}` : "");
  } catch {
    /* storage unavailable */
  }
};

/** The remembered query string ("?page=2&q=x"), "" for a list left on its defaults, null if never seen */
export const recallListSearch = (pathname) => {
  try {
    return sessionStorage.getItem(memoryKey(pathname));
  } catch {
    return null;
  }
};
