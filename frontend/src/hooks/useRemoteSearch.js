import { useCallback, useRef, useState } from "react";
import { apiClient } from "../api/client";
import { queryClient, STALE } from "../api/query/queryClient";
import { qk } from "../api/query/keys";

/**
 * Server search for long master lists (papers, suppliers, 3,000+ inks): forms load a small first page
 * (or nothing), and what the user types is searched on the server; matches are kept and added to the
 * dropdown's options.
 *
 * Usage:
 *   const { found, search, remember } = useRemoteSearch("/paper/dropdown");
 *   const options = mergeById(firstPage, found);
 *   <CustomSelect isSearchable onSearch={search}>...</CustomSelect>
 *
 * - search(term): one request per term (TanStack Query cache, 5 min, same key = same request), small
 *   limit; resolves with the matching ids so CustomSelect also shows rows matched on fields that are not
 *   in the label (code, GST No.). An answer for an older term than the latest one typed is ignored.
 * - remember(rows): adds known rows (e.g. the saved document's populated supplier) so a selected value
 *   always has its label and details even if no search returned it.
 * - fetchByIds(ids): loads rows by _id (dropdown endpoints accept ?ids=a,b) and remembers them.
 *
 * @param {string} endpoint - list or /dropdown API (supports ?search=)
 * @param {Object} params - fixed query params (e.g. { status: 1 })
 * @param {number} limit - matches per search
 */

// Same response shapes as the dropdown hook: { data: [...] } or { data: { data | docs: [...] } }
const rowsOf = (res) => {
  const body = res?.data ?? res;
  if (Array.isArray(body)) return body;
  if (Array.isArray(body?.data)) return body.data;
  if (Array.isArray(body?.docs)) return body.docs;
  return [];
};

/** Sorted query string (part of the cache key, so the same search is one cached request) */
const sortedQs = (query) =>
  new URLSearchParams(Object.keys(query).sort().map((k) => [k, String(query[k])])).toString();

const fetchCached = (endpoint, query) => {
  const qs = sortedQs(query);
  return queryClient.fetchQuery({
    queryKey: qk.dropdown.request(endpoint, qs),
    queryFn: () => apiClient.get(`${endpoint}?${qs}`),
    staleTime: STALE.dropdown,
    meta: { silent: true }, // a failed search just shows no matches
    retry: false,
  });
};

export const useRemoteSearch = (endpoint, params = {}, limit = 20) => {
  const [found, setFound] = useState([]);
  const latestTerm = useRef("");
  const paramsKey = JSON.stringify(params);

  // Add rows (dedupe by _id); a row already known only changes when the new one brings new fields
  const remember = useCallback((rows) => {
    const list = (Array.isArray(rows) ? rows : [rows]).filter((r) => r && typeof r === "object" && r._id);
    if (!list.length) return;
    setFound((prev) => {
      let changed = false;
      const next = [...prev];
      list.forEach((row) => {
        const at = next.findIndex((p) => String(p._id) === String(row._id));
        if (at === -1) {
          next.push(row);
          changed = true;
        } else if (Object.keys(row).some((k) => !(k in next[at]))) {
          next[at] = { ...next[at], ...row };
          changed = true;
        }
      });
      return changed ? next : prev;
    });
  }, []);

  const search = useCallback(async (term) => {
    const key = String(term || "").trim().toLowerCase();
    if (key.length < 2) return undefined;
    latestTerm.current = key;
    try {
      const res = await fetchCached(endpoint, { ...JSON.parse(paramsKey), search: key, limit });
      if (latestTerm.current !== key) return undefined; // a newer term was typed meanwhile
      const rows = rowsOf(res);
      remember(rows);
      return rows.map((r) => String(r._id));
    } catch {
      return undefined; // not cached: typing the term again retries
    }
  }, [endpoint, paramsKey, limit, remember]);

  const fetchByIds = useCallback(async (ids) => {
    const list = [...new Set((Array.isArray(ids) ? ids : [ids]).map((v) => String(v?._id || v || "")).filter(Boolean))];
    if (!list.length) return [];
    try {
      const rows = rowsOf(await fetchCached(endpoint, { ...JSON.parse(paramsKey), ids: list.sort().join(","), limit: list.length }));
      remember(rows);
      return rows;
    } catch {
      return [];
    }
  }, [endpoint, paramsKey, remember]);

  return { found, search, remember, fetchByIds };
};

/** Rows of `a` followed by rows of the other lists not already in it (by _id) */
export const mergeById = (a = [], ...rest) => {
  const seen = new Set(a.map((r) => String(r._id)));
  const out = [...a];
  rest.forEach((list) => (list || []).forEach((r) => {
    if (r && !seen.has(String(r._id))) {
      seen.add(String(r._id));
      out.push(r);
    }
  }));
  return out;
};

export default useRemoteSearch;
