/**
 * A list opened without query params (sidebar, breadcrumb, "back to list" buttons, dashboard
 * cards) reopens the page / search / filters / tab it was left on this session.
 *
 * No redirect component: a <Navigate> would render an empty content area for a moment. Instead the
 * route provides the remembered query string, the list renders straight from it
 * (useListSearchParams), and ListingLayout writes it into the URL (replace) as it opens.
 */

import { createContext, useContext, useMemo } from "react";
import { useLocation, useSearchParams } from "react-router-dom";
import { recallListSearch } from "./listQuery";

const RestoredSearchContext = createContext(null);

// A list opened from the sidebar starts on its first filter (user request 2026-10-26): the remembered filter (?view=,
// ?tab=) and its page are not brought back; the rest (search, sort, other filters) is
const withoutFilterChoice = (search) => {
  if (!search) return search;
  const params = new URLSearchParams(search);
  if (!params.has("view") && !params.has("tab")) return search;
  ["view", "tab", "page"].forEach((key) => params.delete(key));
  return params.toString();
};

/** Route wrapper for list pages (Admin.Routes) */
export function RestoreListState({ children }) {
  const { pathname, search } = useLocation();
  const restored = search ? null : withoutFilterChoice(recallListSearch(pathname)) || null;
  return <RestoredSearchContext.Provider value={restored}>{children}</RestoredSearchContext.Provider>;
}

/** The remembered query string while the URL is still bare ("?page=2&tab=pending"), else null */
export const useRestoredSearch = () => useContext(RestoredSearchContext);

/**
 * useSearchParams for a list page: the URL's params, or the remembered ones while the URL has none
 * yet. Same [params, setParams] shape.
 */
export const useListSearchParams = () => {
  const [searchParams, setSearchParams] = useSearchParams();
  const restored = useRestoredSearch();
  const urlString = searchParams.toString();
  const effective = useMemo(
    () => (!urlString && restored ? new URLSearchParams(restored) : new URLSearchParams(urlString)),
    [urlString, restored]
  );
  return [effective, setSearchParams];
};
