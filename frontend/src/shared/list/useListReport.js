/**
 * One list's state and its two reads (owner 2026-11-09: one list look for the flow, Customer PO to Job Card Scheduling).
 *
 * Where the user is lives in the address (?tab, ?q, ?sort, ?page and each filter), so refresh and Back keep it, and a link
 * from another page (the home page's cards: location.state.activeTab) opens its tab. Only the search is debounced: a tab,
 * a filter, a sort or a page asks at once, and a page already read shows at once from the cache while it is checked again.
 * The counts are read apart, keyed on the search and the filters only: switching tab, page or sort does not read them again.
 *
 *   tabs     [{ key, query, count(counts) }]: query is the tab's part of the address (status=pending&card=none)
 *   filters  the filter keys sent as they are (categoryId, paperTypeId)
 *   tabOf    a tab asked by another page, in this list's words
 *   initial  the tab it opens on (the first one if not said)
 */
import { useCallback, useEffect, useMemo, useState } from "react";
import { useLocation, useSearchParams } from "react-router-dom";
import { keepPreviousData, useQuery } from "@tanstack/react-query";
import apiClient from "../../api/client";
import { useDebounce } from "../../hooks/useDebounce";

const SEARCH_DELAY = 300;
const FRESH = 15_000;

export const PAGE_SIZES = [5, 10, 20, 50, 100];

export function useListReport({ name, path, countsPath, tabs, filters = [], tabOf = (t) => t, limit: usualLimit = 25, extra = "", initial = tabs[0].key }) {
  const location = useLocation();
  const [params, setParams] = useSearchParams();
  const fromState = location.state?.activeTab ? tabOf(location.state.activeTab) : null;
  const tab = tabs.some((t) => t.key === params.get("tab")) ? params.get("tab") : fromState && tabs.some((t) => t.key === fromState) ? fromState : initial;
  const asked = params.get("q") || "";
  const sort = params.get("sort") || "";
  const page = Math.max(1, Number(params.get("page")) || 1);
  // The page size the user picked (ERPNext: 20 / 100 / 500), kept in the address
  const limit = PAGE_SIZES.includes(Number(params.get("limit"))) ? Number(params.get("limit")) : usualLimit;
  const filterValues = useMemo(() => Object.fromEntries(filters.map((f) => [f, params.get(f) || ""])), [filters, params]);

  // Several changes at once, replacing the address (Back leaves the list, not each keystroke); any change but the page goes to page 1
  const change = useCallback((next) => {
    setParams((was) => {
      const out = new URLSearchParams(was);
      for (const [k, v] of Object.entries(next)) { if (v === "" || v === null || v === undefined) out.delete(k); else out.set(k, String(v)); }
      if (!("page" in next)) out.delete("page");
      if (out.get("tab") === initial) out.delete("tab");
      return out;
    }, { replace: true });
  }, [setParams, initial]);

  // The search as typed, sent once typing stops
  const [typed, setTyped] = useState(asked);
  const debounced = useDebounce(typed.trim(), SEARCH_DELAY);
  useEffect(() => { if (debounced !== asked) change({ q: debounced }); }, [debounced]); // eslint-disable-line react-hooks/exhaustive-deps
  // A tab asked by another page while this one is open
  useEffect(() => { if (fromState && fromState !== tab) change({ tab: fromState }); }, [location.state?.activeTab]); // eslint-disable-line react-hooks/exhaustive-deps

  const current = tabs.find((t) => t.key === tab) ?? tabs[0];
  const filterQuery = filters.filter((f) => filterValues[f]).map((f) => `${f}=${encodeURIComponent(filterValues[f])}`).join("&");
  const common = [asked && `q=${encodeURIComponent(asked)}`, filterQuery, extra].filter(Boolean).join("&");
  const rows = useQuery({
    queryKey: [name, "rows", tab, common, sort, page, limit],
    queryFn: async () => (await apiClient.get(`${path}?${[`page=${page}`, `limit=${limit}`, current.query, common, sort && `sort=${encodeURIComponent(sort)}`].filter(Boolean).join("&")}`))?.data ?? null,
    placeholderData: keepPreviousData,
    staleTime: FRESH,
  });
  const counts = useQuery({
    queryKey: [name, "counts", common],
    queryFn: async () => (await apiClient.get(`${countsPath}${common ? `?${common}` : ""}`))?.data ?? null,
    enabled: !!countsPath,
    placeholderData: keepPreviousData,
    staleTime: FRESH,
  });

  return {
    tab, setTab: (key) => change({ tab: key }),
    typed, setTyped, asked,
    sort, setSort: (key) => change({ sort: key }),
    limit, setLimit: (n) => change({ limit: n === usualLimit ? "" : n }),
    // What the list asks, without its page: the export asks the same (GET <path>/export?…)
    exportQuery: [current.query, common, sort && `sort=${encodeURIComponent(sort)}`].filter(Boolean).join("&"),
    path,
    page, setPage: (n) => change({ page: n > 1 ? n : "" }),
    filterValues, setFilter: (key, value, also = {}) => change({ [key]: value, ...also }),
    list: rows.data?.data ?? [],
    // The rest of the list's answer (a list may send more than its rows: the Operation Cards' workstations)
    response: rows.data ?? null,
    paging: rows.data?.pagination ?? null,
    counts: counts.data,
    isLoading: rows.isLoading,
    isFetching: rows.isFetching,
    isError: rows.isError,
    refetch: () => { rows.refetch(); counts.refetch(); },
  };
}
