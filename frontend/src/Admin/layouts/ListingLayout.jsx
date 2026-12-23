import { Box, Stack, HStack, VStack, Spinner, Text } from "@chakra-ui/react";
import React, { useEffect, useState, useCallback, useRef, useMemo } from "react";
import { BiPlus, BiRefresh } from "react-icons/bi";
import TableComponent from "../components/TableComponent";
import { useLocation, useNavigate } from "react-router-dom";
import { useListSearchParams, useRestoredSearch } from "./listUrlMemory";
import SearchBar from "../components/SearchBar";
import Pagination from "../components/Pagination";
import ThinProgress from "../components/ThinProgress";
import { useApiCall } from "../context/ApiCallContext";
import { useUser } from "../context/UserContext";
import EditReasonModal from "../../shared/components/modals/EditReasonModal";
import CustomButton from "../../shared/components/forms/CustomButton";
import CustomIconButton from "../../shared/components/forms/CustomIconButton";
import { keepPreviousData, useQuery, useQueryClient } from "@tanstack/react-query";
import { STALE, getErrorMessage } from "../../api/query/queryClient";
import { invalidateRelated } from "../../api/query/invalidation";
import { invalidateDropdown } from "../../hooks/useDropdownData";
import { useDebounce } from "../../hooks/useDebounce";
import useListKeys from "../../shared/doc/useListKeys";
import { endOfDayIn, startOfDayIn } from "../../utils/companyTime";
import {
  DEFAULT_SORT,
  activeFilters,
  buildListUrl,
  defaultStatusFor,
  fetchListPage,
  filtersToQuery,
  limitStorageKey,
  makeListParams,
  parseListBody,
  readListUrlState,
  readStoredLimit,
  rememberListSearch,
  writeListUrlState,
} from "./listQuery";

const EMPTY_ROWS = [];

// Legacy-mode lists (no queryKey): the last rows of each list URL, painted at once when the list is opened
// again and refreshed behind them (TEAM)
const listingDataCache = new Map();
const LISTING_CACHE_MAX = 100;

/** "2026-10-28" -> the instant that day starts / ends in the company's time zone, as an ISO string */
const companyDayBoundary = (value, endOfDay) => {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return value;
  return new Date(endOfDay ? endOfDayIn(value) : startOfDayIn(value)).toISOString();
};

/** Date-only filter values ("from" / "to" / "between") cover whole days in the company's zone */
const withCompanyDates = (filters) =>
  Array.isArray(filters)
    ? filters.map((f) => {
      if (!f || typeof f.searchValue !== "string") return f;
      if (f.searchType === "gte" || f.searchType === ">=") return { ...f, searchValue: companyDayBoundary(f.searchValue.trim(), false) };
      if (f.searchType === "lte" || f.searchType === "<=") return { ...f, searchValue: companyDayBoundary(f.searchValue.trim(), true) };
      if (f.searchType === "between") {
        const [start, end] = f.searchValue.split(",");
        if (start !== undefined && end !== undefined) {
          return { ...f, searchValue: `${companyDayBoundary(start.trim(), false)},${companyDayBoundary(end.trim(), true)}` };
        }
      }
      return f;
    })
    : filters;

/** "-poNumber,-updatedAt" -> the table's header sort state ({ key: ["poNumber"], direction: "desc" }) */
const sortConfigOf = (sort) => {
  const first = (sort || "").split(",")[0];
  if (!first || sort === DEFAULT_SORT) return null;
  return { key: first.replace(/^-/, "").split("."), direction: first.startsWith("-") ? "desc" : "asc" };
};

/** "/supplier" from "/supplier/?join=x" (to drop that master's cached dropdowns after a delete) */
const endpointOf = (url) => {
  if (!url || typeof url !== "string") return null;
  const path = url.split("?")[0].replace(/\/+$/, "");
  return path || null;
};

export default function ListingLayout({
  columns,
  url,
  updateurl,
  createurl,
  deleteurl,
  deleteMessage,
  // TEAM: buttons before the search box / at the right end of the toolbar
  extraButtonsLeft = null,
  extraButtons = [],
  extraButtonsRight = null,
  selectedRows,
  setSelectedRows,
  reload,
  // Search text: the page's own state when it passes query / setQuery, else the list keeps it (TEAM)
  query: externalQuery,
  setQuery: setExternalQuery,
  // Status filter: the page's own state when it passes status / setStatus, else the list keeps it (TEAM)
  status: externalStatus,
  setStatus: setExternalStatus,
  filters,
  setFilters,
  createPermission = false,
  updatePermission = false,
  deletePermission = false,
  preFilters = {},
  // The list's own order when the user has not clicked a column (e.g. Stock Balance: by item, oldest first)
  defaultSort = DEFAULT_SORT,
  // Told the list's sort ("-orderNo,-updatedAt"; "" for the list's own order): a report's download sends it
  onSortChange: onListSortChange,
  actionsShow,
  showStatus = true,
  statusItems,
  viewPermission = true,
  viewurl = null,
  searchFields = [],
  // ID column / spacer column / row actions in a "⋮" menu: TEAM lists default to no ID column, no spacer and
  // the menu; inventory / manufacturing lists keep the ID column, the spacer and inline actions
  showId,
  showEmpty,
  actionMenu,
  compactActions = true,
  disableEditCondition = null,
  disableDeleteCondition = null,
  hideEditCondition = null,
  // (row) => true hides Delete for that row (instead of showing it greyed out)
  hideDeleteCondition = null,
  actionsWidth = null,
  // (row) => true hides View / Edit / Delete for that row, leaving only renderExtraActions
  hideRowActionsCondition = null,
  renderExtraActions = null,
  // true: the extra actions sit inside the row's Actions popover (TableComponent)
  extraActionsInMenu = false,
  // A ">" before the ID that opens (row) => node under the row (TableComponent)
  renderRowDetails = null,
  rowLabel = null,
  ViewComponent = null,
  moduleName = "default",
  // TEAM: row checkboxes, expandable rows, reason before editing a completed record, custom create / cancel
  showCheckbox = false,
  expandableRows = false,
  expandableRowsDirect = false,
  renderExpandedRow = null,
  isRowExpandable = null,
  showReload,
  onEditClick: customOnEditClick = null,
  onCancelClick: customOnCancelClick = null,
  onCreateClick: customOnCreateClick = null,
  // Opt-in TanStack Query mode: the list is cached under [...queryKey, params] (e.g.
  // qk.inventory.po.lists()). Returning to the list shows it at once and refreshes in the
  // background; paging / searching keeps the current rows until the next ones arrive.
  // Without queryKey the list loads exactly as before.
  queryKey = null,
  // Query mode: what a row delete also makes stale ("po" -> RELATED.po, or a list of keys)
  invalidateOnChange = null,
  // "Remember where you were": page, search, status, sort and filters are kept in the URL
  // (?page=3&q=steel), so Back / reload / a link shows the same view, and the list's last URL is
  // remembered for the session (the sidebar and the route reopen it). Off: state lives in memory only.
  urlState = false,
  // The Job Sheet Preparation look whatever the list's address (owner 2026-11-17: the manufacturing lists, some of which
  // read an /inventory address): its toolbar, Actions ⋮, no ID column
  jobSheetStyle = false,
  // A list read from a slim list-rows endpoint (an ERP list view: only the list's columns, e.g. /job-sheet-preparation/rows)
  // instead of `url`'s whole documents: ({ search, sort, page, limit, preFilters }) => the address to read (legacy mode).
  // `url` stays the documents' address (edit, delete, view). listRow: each row read so (the names the page's columns,
  // actions and popups read)
  listUrl = null,
  listRow = null,
  ...props
}) {
  const { pathname } = useLocation();
  const { isSuperAdmin } = useUser();
  // The URL's params (or, for a list reopened from the sidebar with a bare URL, the remembered ones)
  const [searchParams, setSearchParams] = useListSearchParams();
  const restoredSearch = useRestoredSearch();
  const listSearch = searchParams.toString();
  const defaultStatus = defaultStatusFor(statusItems);
  // The URL's list state, read once when the list opens
  const [initialUrlState] = useState(() => (urlState ? readListUrlState(searchParams) : {}));

  // Get viewId from URL query param for auto-opening popup
  const autoViewId = searchParams.get("viewId");

  const queryMode = Array.isArray(queryKey) && queryKey.length > 0;
  // Inventory / manufacturing lists (OUR branch: query mode / URL state / an inventory endpoint) keep their own
  // list look and behaviour; every other list gets the TEAM's
  const ownListStyle = !jobSheetStyle && (queryMode || urlState || /\/(inventory|manufacturing)(\/|\?|$)/.test(String(url || "")));
  // Owner 2026-12-21: every list LOOKS as Sales Order Booking / Job Sheet: no Sr. No. column unless a page asks, the row's
  // actions behind one ⋮ button (extra actions inside it too), no Reload button unless a page asks. What a list DOES
  // (its status filter, delete vs cancel, edit reasons) still follows ownListStyle
  const finalShowId = ownListStyle ? showId ?? false : false;
  const finalShowEmpty = showEmpty ?? false;
  const finalActionMenu = actionMenu ?? true;
  const finalShowReload = showReload ?? false;
  const finalExtraActionsInMenu = extraActionsInMenu || (ownListStyle && finalActionMenu);

  // Owner 2026-11-21: create / edit / remove follow the rights the page passes (and Super Admin), never a role's name
  const finalCreatePermission = createPermission === false ? false : (createPermission || isSuperAdmin || Boolean(customOnCreateClick));
  const finalUpdatePermission = updatePermission === false ? false : (updatePermission || isSuperAdmin);
  const finalDeletePermission = deletePermission === false ? false : (deletePermission || isSuperAdmin);
  // Per-list storage keys (route + list): the page size chosen on one list no longer leaks into every other list
  const limitKey = limitStorageKey(pathname, moduleName, url);
  const [limit, setLimit] = useState(() => readStoredLimit(limitKey));
  // A list opens on page 1 (the search reset below always did that on mount), or on the URL's page
  const [page, setPage] = useState(() => (urlState ? initialUrlState.page || 1 : 1));
  const [data, setData] = useState([]);
  // Status filter starts at the list's default (or the URL's). It is deliberately not kept in
  // sessionStorage — PendingListing relies on a fresh status on entry.
  const [internalStatus, setInternalStatus] = useState(() => initialUrlState.status ?? defaultStatus);
  const status = externalStatus !== undefined ? externalStatus : internalStatus;
  const setStatus = setExternalStatus !== undefined ? setExternalStatus : setInternalStatus;
  // Server-side sort ("-field,-updatedAt"); column headers change it, newest-updated first by default
  const [sort, setSort] = useState(() => initialUrlState.sort || defaultSort);
  const [initialSortConfig] = useState(() => sortConfigOf(sort));
  useEffect(() => {
    if (onListSortChange) onListSortChange(sort === defaultSort ? "" : sort);
  }, [sort, defaultSort, onListSortChange]);

  // Search text: a urlState list owns it (restored from the URL and passed back up to the page);
  // other lists use the page's query / setQuery as before
  // A page that does not pass query / setQuery: the list keeps the text itself (TEAM)
  const [ownQuery, setOwnQuery] = useState(() => initialUrlState.search || "");
  const ownsQuery = urlState || externalQuery === undefined;
  const searchText = ownsQuery ? ownQuery : externalQuery;
  const setQueryRef = useRef(setExternalQuery);
  setQueryRef.current = setExternalQuery;
  const changeQuery = useCallback((value) => {
    if (ownsQuery) setOwnQuery(value);
    setQueryRef.current?.(value);
  }, [ownsQuery]);

  // Filters: until the page's own filters take over, a urlState list uses the URL's
  const filtersAtMount = useRef(filters);
  const effectiveFilters = urlState && initialUrlState.filters && filters === filtersAtMount.current
    ? initialUrlState.filters
    : filters;
  const filtersJson = JSON.stringify(effectiveFilters || []);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const postFilters = useMemo(() => filtersToQuery(withCompanyDates(effectiveFilters)), [filtersJson]);

  // Tell the page what the URL restored (its search box / filter state)
  useEffect(() => {
    if (!urlState) return;
    if (initialUrlState.search) setQueryRef.current?.(initialUrlState.search);
    if (initialUrlState.filters && setFilters) setFilters(initialUrlState.filters);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    try {
      sessionStorage.setItem(limitKey, String(limit));
    } catch { /* storage unavailable (private mode) */ }
  }, [limitKey, limit]);
  const [lastPage, setLastPage] = useState(0);
  const [totalDocs, setTotalDocs] = useState(0);
  const [isLoading, setIsLoading] = useState(false); // legacy mode: a request is running
  const [loadedOnce, setLoadedOnce] = useState(false); // legacy mode: rows (or "no rows") are on screen
  const [loadError, setLoadError] = useState(null); // legacy mode: the last request failed
  const [paintedFromCache, setPaintedFromCache] = useState(false); // legacy mode: the rows shown came from listingDataCache
  const navigate = useNavigate();
  const { callApi } = useApiCall();
  const queryClient = useQueryClient();

  // Each fetch gets an id; a response is applied only if no newer fetch started meanwhile
  // (typing a search quickly could otherwise show the results of an older query)
  const requestIdRef = useRef(0);

  const getData = async () => {
    const requestId = ++requestIdRef.current;
    const isStale = () => requestId !== requestIdRef.current;
    const newUrl = listUrl
      ? listUrl({ search: (searchText || "").trim(), sort, page, limit, preFilters })
      : buildListUrl({ url, query: searchText, searchFields, preFilters, postFilters, sort, status, page, limit });

    // Seen before: paint the last rows at once, refresh behind them (TEAM)
    const cached = listingDataCache.get(newUrl);
    setPaintedFromCache(!!cached);
    if (cached) {
      setData(cached.rawData);
      setTotalDocs(cached.totalDocuments);
      setLastPage(cached.totalPages);
      setLoadError(null);
      setLoadedOnce(true);
    }
    setIsLoading(true);

    try {

      const response = await callApi({
        url: newUrl,
        method: "GET",
        showSuccessToast: false,
        needsLoader: false,
      });

      if (isStale()) return;

      if (response && response.status) {
        const resp = response.data;
        const body = parseListBody(resp);
        const { pagination } = body;
        const rawData = listRow ? body.rawData.map(listRow) : body.rawData;

        setData(rawData);
        setLoadError(null);

        const totalDocuments =
          pagination.total ||
          pagination.totalDocuments ||
          resp?.totalDocs ||
          resp?.total ||
          (resp?.data && (resp.data.totalDocs || resp.data.total || resp.data.totalDocuments)) ||
          (Array.isArray(rawData) ? rawData.length : 0);
        const totalPages = Math.ceil(totalDocuments / limit);

        listingDataCache.set(newUrl, { rawData, totalDocuments, totalPages, timestamp: Date.now() });
        if (listingDataCache.size > LISTING_CACHE_MAX) {
          listingDataCache.delete(listingDataCache.keys().next().value);
        }

        if (page > totalPages && totalPages > 0) {
          setPage(1);
          if (!urlState) sessionStorage.setItem("page", 1);
        }

        setLastPage(totalPages);
        setTotalDocs(totalDocuments);
      } else if (!cached) {
        // callApi already showed the error toast; the table shows it too, with Retry
        setData([]);
        setLoadError(response?.message || "The list could not be loaded");
      }
    } catch (error) {
      if (isStale()) return;
      console.error("Error in ListingLayout getData:", error);
      if (!cached) {
        setData([]);
        setLoadError(error?.message || "The list could not be loaded");
      }
    } finally {
      if (!isStale()) {
        setIsLoading(false);
        setLoadedOnce(true);
      }
    }
  };

  // ---- Query mode (opt-in via queryKey) ----
  // Only the search text is debounced; paging / sorting / status ask at once (cached pages show instantly)
  const debouncedQuery = useDebounce(searchText || "", 300);
  // Same params builder as the sidebar prefetch (listQuery.js), so a prefetched page is a cache hit
  const listParams = makeListParams({ url, search: debouncedQuery, searchFields, status, page, limit, sort, preFilters, postFilters });
  const listQueryKey = queryMode ? [...queryKey, listParams] : ["listing-layout", "legacy"];
  const listQuery = useQuery({
    queryKey: listQueryKey,
    queryFn: ({ signal }) => fetchListPage(listParams, signal),
    enabled: queryMode,
    placeholderData: keepPreviousData,
    staleTime: STALE.list,
    refetchOnWindowFocus: true,
  });
  const [manualRefreshing, setManualRefreshing] = useState(false);

  // Page past the end (rows deleted / filter narrowed): back to page 1, as the legacy path does
  const queryTotal = listQuery.data?.total ?? 0;
  useEffect(() => {
    if (!queryMode || !listQuery.data || listQuery.isPlaceholderData) return;
    const totalPages = Math.ceil(queryTotal / limit);
    if (page > totalPages && totalPages > 0) {
      setPage(1);
      if (!urlState) sessionStorage.setItem("page", 1);
    }
  }, [queryMode, listQuery.data, listQuery.isPlaceholderData, queryTotal, limit, page, urlState]);

  // Pages that still bump `reload` refresh the cached list
  const reloadSeenRef = useRef(reload);
  useEffect(() => {
    if (!queryMode || reloadSeenRef.current === reload) return;
    reloadSeenRef.current = reload;
    queryClient.invalidateQueries({ queryKey }, { cancelRefetch: false });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [reload, queryMode]);

  const queryKeyRef = useRef(queryKey);
  queryKeyRef.current = queryKey;

  // Stable handle to the latest getData, for children (popup forms reload the list after an action)
  const getDataRef = useRef(getData);
  getDataRef.current = getData;
  const refreshList = useCallback(() => {
    if (queryKeyRef.current?.length) {
      // A refetch already running (the form's own invalidation) is reused, not restarted
      return queryClient.invalidateQueries({ queryKey: queryKeyRef.current }, { cancelRefetch: false });
    }
    return getDataRef.current();
  }, [queryClient]);

  // Reload button: query mode refetches this page (rows stay, a thin bar shows), legacy re-runs getData
  const reloadNow = async () => {
    if (!queryMode) {
      getData();
      return;
    }
    setManualRefreshing(true);
    try {
      await listQuery.refetch();
    } finally {
      setManualRefreshing(false);
    }
  };

  // Column header sort: ask the server so the order covers every page, not just the visible one.
  // -updatedAt is kept as a tie-breaker (and keeps a sane order if a field isn't sortable server-side).
  const handleSortChange = useCallback((path, direction) => {
    const next = path
      ? `${direction === "desc" ? "-" : ""}${path},${DEFAULT_SORT}`
      : defaultSort;
    setSort((prev) => (prev === next ? prev : next));
    setPage(1);
  }, [defaultSort]);

  // Reset to page 1 when the search text changes. A urlState list skips the first run, so a page
  // restored from the URL is not thrown away when the list opens.
  const searchSeenRef = useRef(searchText);
  useEffect(() => {
    if (urlState) {
      if (searchSeenRef.current === searchText) return;
      searchSeenRef.current = searchText;
      setPage(1);
      return;
    }
    setPage(1);
    sessionStorage.setItem("page", 1);
  }, [searchText, urlState]);

  // Keep the list's state in the URL (replace: no history entry per page / keystroke) and remember it
  const filtersInUrl = JSON.stringify(activeFilters(effectiveFilters));
  useEffect(() => {
    if (!urlState) return;
    const actual = new URLSearchParams(window.location.search);
    // A bare URL reopened from memory starts from the remembered params (keeps the page's ?tab= too)
    const base = actual.toString() ? actual : new URLSearchParams(restoredSearch || "");
    const next = writeListUrlState(
      base,
      { page, search: debouncedQuery, status, sort, filters: JSON.parse(filtersInUrl) },
      { status: defaultStatus, sort: defaultSort }
    );
    if (next.toString() !== actual.toString()) setSearchParams(next, { replace: true, preventScrollReset: true });
    rememberListSearch(pathname, next.toString());
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [urlState, page, debouncedQuery, status, sort, filtersInUrl, pathname, defaultStatus, defaultSort]);

  // Legacy mode fetch. Paging / sorting / status / reload fetch at once; only typing in the search
  // box waits 300 ms (the first fetch used to wait too).
  const fetchedSearchRef = useRef(null); // search text of the last fetch (null: none yet)
  useEffect(() => {
    if (queryMode) return undefined;
    const run = () => {
      fetchedSearchRef.current = searchText || "";
      getData();
    };
    const typing = fetchedSearchRef.current !== null && fetchedSearchRef.current !== (searchText || "");
    if (!typing) {
      run();
      return undefined;
    }
    const handler = setTimeout(run, 300);
    return () => clearTimeout(handler);
    //eslint-disable-next-line
  }, [
    page,
    limit,
    url,
    status,
    reload,
    sort,
    JSON.stringify(preFilters),
    JSON.stringify(postFilters),
    searchText,
    queryMode,
  ]);

  const toggleDeletedRow = (row) => {
    // A deleted master must not linger in other forms' cached dropdowns
    const deletedEndpoint = endpointOf(deleteurl);
    if (deletedEndpoint) invalidateDropdown(deletedEndpoint);

    // TEAM lists: a cancelled row leaves every view but the Deleted one; ours: it leaves Active / Inactive
    const statusText = String(status || "").toLowerCase().trim();
    const removeRow = ownListStyle
      ? status === "0" || status === "1"
      : !(statusText === "deleted" || statusText === "2");

    if (queryMode) {
      queryClient.setQueryData(listQueryKey, (old) =>
        old
          ? {
            ...old,
            rows: removeRow
              ? old.rows.filter((item) => item._id !== row._id)
              : old.rows.map((item) => (item._id === row._id ? { ...item, status: 2 } : item)),
          }
          : old
      );
      queryClient.invalidateQueries({ queryKey }, { cancelRefetch: false });
      if (invalidateOnChange) invalidateRelated(queryClient, invalidateOnChange);
      return;
    }

    const newData =
      removeRow
        ? data.filter((item) => item._id !== row._id)
        : data.map((item) => {
          if (item._id === row._id) item.status = 2;
          return item;
        });

    setData(newData);
    getData();
  };

  // TEAM lists: the generic "Status" column only shows on the Deleted view
  const shownColumns = useMemo(() => {
    if (ownListStyle) return columns;
    const isDeletedFilter = ["2", "deleted"].includes(String(status || "").toLowerCase().trim());
    return (columns || []).filter((col) => {
      const colName = String(col.name || "").toLowerCase().trim();
      const colVal = String(col.value || "").toLowerCase().trim();
      if (isDeletedFilter && (colName === "status" || colVal === "status")) return false;
      if (colName === "status" && !isDeletedFilter) return false;
      return true;
    });
  }, [columns, status, ownListStyle]);

  // TEAM: editing a completed process record (die drawing, foils, plates ...) first asks for the reason
  const [isEditReasonModalOpen, setIsEditReasonModalOpen] = useState(false);
  const [pendingEditData, setPendingEditData] = useState(null);
  const handleEditClickIntercept = useCallback((row, proceedCallback) => {
    if (customOnEditClick) {
      customOnEditClick(row, proceedCallback);
      return;
    }
    const statusVal = (
      row.dieDrawingStatus ||
      row.foilsStatus ||
      row.coatingPlateStatus ||
      row.embossStatus ||
      row.printingPlateStatus ||
      row.statusName ||
      ""
    ).toString().toLowerCase();

    const isComplete =
      statusVal === "complete" ||
      statusVal === "completed" ||
      /^sent\s+\d+$/i.test(statusVal);

    if (isComplete) {
      setPendingEditData({ row, proceedCallback });
      setIsEditReasonModalOpen(true);
    } else {
      proceedCallback();
    }
  }, [customOnEditClick]);

  const handleConfirmEditReason = async (selectedReasons) => {
    if (pendingEditData) {
      const row = pendingEditData.row;
      row._editReasons = selectedReasons;

      // Persist the reason to database immediately so it appears in View Details audit log
      if (row._id && url) {
        try {
          const baseUrl = url.split("?")[0];
          const updateEndpoint = `${baseUrl}/${row._id}`;
          const res = await callApi({
            url: updateEndpoint,
            method: "PUT",
            body: JSON.stringify({ _editReasons: selectedReasons }),
            showSuccessToast: false,
            needsLoader: false,
          });
          // Not saved (callApi has shown why): no edit of a completed record without its reason in the log
          if (!res?.status) return false;
          if (res?.data?.data?.plateLogs) {
            row.plateLogs = res.data.data.plateLogs;
          }
          await Promise.resolve(refreshList()).catch((err) => console.error("List not read again after the edit reason:", err));
        } catch (err) {
          console.error("Failed to persist edit reason:", err);
          return false;
        }
      }

      pendingEditData.proceedCallback();
      setPendingEditData(null);
    }
  };

  // Focus recovery (TEAM): back from a form the focused element is gone; focus the list so keys still work
  const containerRef = useRef(null);
  useEffect(() => {
    if (document.activeElement === document.body) {
      containerRef.current?.focus();
    }
  }, []);

  // A new page size starts on page 1 (TEAM)
  const handleSetLimit = useCallback((newLimit) => {
    setLimit(newLimit);
    setPage(1);
  }, []);

  // Create: the page's own handler, else its create URL (selected rows go along, TEAM)
  const handleCreate = () => {
    if (customOnCreateClick) customOnCreateClick();
    else navigate(`/admin${createurl}`, { state: { selectedRows } });
  };

  // Keys on every list (owner 2026-12-22): ↓ ↑ move, Enter opens, Ctrl/⌘+B new
  useListKeys(containerRef, { onCreate: finalCreatePermission && (createurl || customOnCreateClick) ? handleCreate : undefined });

  // A code-split popup form (ViewComponent.preload) is downloaded once the list is idle, so the
  // first View click opens at once without making the list itself heavier
  useEffect(() => {
    const preload = ViewComponent?.preload;
    if (!preload) return undefined;
    if (typeof window.requestIdleCallback === "function") {
      const handle = window.requestIdleCallback(() => preload(), { timeout: 4000 });
      return () => window.cancelIdleCallback?.(handle);
    }
    const t = setTimeout(() => preload(), 2000);
    return () => clearTimeout(t);
  }, [ViewComponent]);

  // Table states: skeleton rows on the first load, old rows + a thin bar while refreshing,
  // an error row with Retry when the list could not be loaded (distinct from "No Data Found")
  const rows = queryMode ? listQuery.data?.rows ?? EMPTY_ROWS : data;
  const firstLoad = queryMode ? listQuery.isPending && !listQuery.isError : !loadedOnce && !loadError;
  const refreshing = queryMode
    ? (listQuery.isFetching && !listQuery.isPending) || manualRefreshing
    : isLoading && loadedOnce;
  const tableError = queryMode
    ? listQuery.isError && !listQuery.data
      ? getErrorMessage(listQuery.error, "The list could not be loaded")
      : null
    : !isLoading && loadError;
  const retry = useCallback(() => {
    if (queryMode) listQuery.refetch();
    else getDataRef.current();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [queryMode, listQuery.refetch]);

  const hasExtraButtons = !!extraButtons && (!Array.isArray(extraButtons) || extraButtons.length > 0);
  const createButtons = finalCreatePermission && (createurl || customOnCreateClick) && (
    <>
      <CustomButton
        designType={1}
        variant={"outline"}
        rightIcon={<BiPlus />}
        onClick={handleCreate}
        display={{ base: "none", sm: "flex" }}
        isDisabled={url.split("/").includes("reviews")}
        size={{ base: "xs", md: "xs" }}
        color={"white"}
        style={{ paddingRight: 15, paddingLeft: 15 }}
        background={"#275B9B"}
        border={"1px solid #ECF4FF"}
        borderRadius={"md"}
        _hover={{
          color: "#275B9B",
          background: "white",
          border: "1px solid #275B9B",
        }}
      >
        Create
      </CustomButton>

      <CustomIconButton
        designType={1}
        variant={"outline"}
        size={"xs"}
        icon={<BiPlus color="#275B9B" />}
        onClick={handleCreate}
        display={{ base: "flex", sm: "none" }}
        isDisabled={url.split("/").includes("reviews")}
      />
    </>
  );
  const reloadButtons = finalShowReload && (
    <>
      <CustomButton
        designType={1}
        variant={"outline"}
        rightIcon={<BiRefresh />}
        onClick={(e) => {
          e.preventDefault();
          e.stopPropagation();
          reloadNow();
        }}
        display={{ base: "none", sm: "flex" }}
        size={{ base: "xs", md: "xs" }}
        style={{ paddingRight: 15, paddingLeft: 15 }}
        // Brand blue outline: Create is the one solid button, Reload the quiet one beside it
        _hover={{
          background: "#ECF4FF",
          border: "1px solid #275B9B",
          color: "#275B9B",
        }}
        border={"1px solid #275B9B"}
        color={"#275B9B"}
        background={"white"}
        borderRadius={"md"}
      >
        Reload
      </CustomButton>
      <CustomIconButton
        designType={1}
        size={"xs"}
        variant={"outline"}
        icon={<BiRefresh color="#275B9B" />}
        onClick={(e) => {
          e.preventDefault();
          e.stopPropagation();
          reloadNow();
        }}
        display={{ base: "flex", sm: "none" }}
      />
    </>
  );

  return (
    <VStack ref={containerRef} tabIndex={-1} outline="none" w={"100%"} h="100%" minH="0" py={1} spacing={2} {...props}>
      {ownListStyle ? (
        <Stack
          direction={{ base: "column", md: "row" }}
          w={"100%"}
          justifyContent={"space-between"}
          px={2}
        >
          <HStack w={{ base: "100%", md: "auto" }} spacing={2} minW={0}>
            {extraButtonsLeft && <Box>{extraButtonsLeft}</Box>}
            <SearchBar
              status={status}
              setStatus={setStatus}
              query={searchText}
              setQuery={changeQuery}
              showStatus={showStatus}
              statusItems={statusItems}
            >
              {/* extraButtons sit right after the search box (no gap) */}
              {hasExtraButtons ? extraButtons : null}
            </SearchBar>
          </HStack>
          <HStack w={hasExtraButtons ? { base: "100%", md: "auto" } : { base: "100%", md: "80%" }} flexShrink={0}>
            {!hasExtraButtons && <Box w={"100%"} />}
            {extraButtonsRight && <Box>{extraButtonsRight}</Box>}
            {createButtons}
            {reloadButtons}
          </HStack>
        </Stack>
      ) : (
        // TEAM toolbar: [left buttons] [status (job cards)] [search] [buttons] ... [right buttons] [Create]
        <Stack
          direction={{ base: "column", md: "row" }}
          w={"100%"}
          justifyContent={"space-between"}
          alignItems="center"
          px={0}
        >
          <HStack w={{ base: "100%", md: "auto" }} spacing={2} flex={1} wrap="wrap">
            {extraButtonsLeft && <Box>{extraButtonsLeft}</Box>}
            <SearchBar
              query={searchText}
              setQuery={changeQuery}
              showStatus={false}
              onlySearch={true}
            />
            <Box>{extraButtons}</Box>
          </HStack>

          <HStack spacing={2} justify="flex-end">
            {extraButtonsRight && <Box>{extraButtonsRight}</Box>}
            {createButtons}
            {reloadButtons}
          </HStack>
        </Stack>
      )}

      <Box
        flex="1"
        w={"100%"}
        position="relative" // ✅ Make container relative for absolute positioning
        minH="0" // ✅ Prevent flex item from expanding past height
      >
        {/* Refreshing: the rows stay readable, a thin bar says new ones are on the way */}
        {ownListStyle && refreshing && <ThinProgress label="Refreshing list" />}

        {/* TEAM lists: loading overlay over the table while rows that were never shown load */}
        {!ownListStyle && !queryMode && isLoading && !paintedFromCache && (
          <Box
            position="absolute"
            top="0"
            left="0"
            right="0"
            bottom="0"
            bg="rgba(255, 255, 255, 0.85)"
            zIndex="20"
            display="flex"
            flexDirection="column"
            alignItems="center"
            justifyContent="center"
            gap={3}
            backdropFilter="blur(1.5px)"
            borderRadius="md"
            minH="220px"
          >
            <Spinner
              thickness="4px"
              speed="0.65s"
              emptyColor="gray.200"
              color="#275B9B"
              size="xl"
            />
            <Text fontSize="sm" color="gray.700" fontWeight="semibold">
              Loading data...
            </Text>
          </Box>
        )}

        <TableComponent
          columns={shownColumns}
          data={rows}
          loading={ownListStyle ? firstLoad : false}
          error={tableError || null}
          onRetry={retry}
          initialSortConfig={initialSortConfig}
          scrollMemoryKey={urlState ? `${pathname}${listSearch ? `?${listSearch}` : ""}` : null}
          updateurl={updateurl}
          deleteurl={deleteurl}
          toggleDeletedRow={toggleDeletedRow}
          deleteMessage={deleteMessage}
          selectedRows={selectedRows}
          setSelectedRows={setSelectedRows}
          updatePermission={finalUpdatePermission}
          deletePermission={finalDeletePermission}
          actionsShow={actionsShow !== undefined ? actionsShow : true}
          viewOnlyCondition={viewPermission}
          viewurl={viewurl}
          showId={finalShowId}
          showEmpty={finalShowEmpty}
          compactActions={compactActions}
          disableEditCondition={disableEditCondition}
          disableDeleteCondition={disableDeleteCondition}
          hideEditCondition={hideEditCondition}
          hideDeleteCondition={hideDeleteCondition}
          actionsWidth={actionsWidth}
          hideRowActionsCondition={hideRowActionsCondition}
          renderExtraActions={renderExtraActions}
          extraActionsInMenu={finalExtraActionsInMenu}
          renderRowDetails={renderRowDetails}
          rowLabel={rowLabel}
          ViewComponent={ViewComponent}
          page={page}
          limit={limit}
          moduleName={moduleName}
          autoViewId={autoViewId}
          onSortChange={handleSortChange}
          onDataChanged={refreshList}
          clearAutoViewId={() => {
            // Remove viewId from URL after popup opens
            searchParams.delete("viewId");
            setSearchParams(searchParams, { replace: true });
          }}
          showCheckbox={showCheckbox}
          expandableRows={expandableRows}
          expandableRowsDirect={expandableRowsDirect}
          renderExpandedRow={renderExpandedRow}
          isRowExpandable={isRowExpandable}
          onEditClick={ownListStyle && !customOnEditClick ? null : handleEditClickIntercept}
          onCancelClick={customOnCancelClick}
          actionMenu={finalActionMenu}
          removeAction={ownListStyle ? "delete" : null}
          formatCellText={!ownListStyle}
        />
      </Box>

      <EditReasonModal
        isOpen={isEditReasonModalOpen}
        onClose={() => {
          setIsEditReasonModalOpen(false);
          setPendingEditData(null);
        }}
        onConfirm={handleConfirmEditReason}
      />

      <Pagination
        page={page}
        setPage={setPage}
        lastPage={queryMode ? Math.ceil(queryTotal / limit) : lastPage}
        totalDocs={queryMode ? queryTotal : totalDocs}
        limit={limit}
        setLimit={handleSetLimit}
      />
    </VStack>
  );
}
