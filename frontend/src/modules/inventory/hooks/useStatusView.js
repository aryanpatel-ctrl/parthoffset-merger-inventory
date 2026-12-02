/**
 * The status buttons' state of an inventory list (StatusViewButtons): the chosen view (?view=, kept in the URL so
 * Back / reload keeps it), its ListingLayout preFilters and endpoint, the counts (GET /<doctype>/counts) and
 * changeView(key). The views are STATUS_VIEWS in ../listConfigs.
 */
import { useMemo } from "react";
import { useListSearchParams } from "../../../Admin/layouts/listUrlMemory";
import { useStatsQuery } from "../../../api/query";
import { INVENTORY_LISTS, STATUS_VIEWS, statusViewFilter, statusViewOf } from "../listConfigs";

/** The list's chosen view, its preFilters / endpoint, the counts and changeView(key) */
export default function useStatusView(listKey, { onChange } = {}) {
  const list = INVENTORY_LISTS[listKey];
  const config = STATUS_VIEWS[listKey];
  const [params, setParams] = useListSearchParams();
  const activeView = statusViewOf(listKey, params);
  const preFilters = useMemo(() => statusViewFilter(listKey, activeView), [listKey, activeView]);
  // The counts (GET /<doctype>/counts) are refreshed whenever a document of the list changes (invalidation map)
  const { data: counts } = useStatsQuery(null, list.counts.fetch, { key: list.counts.key });

  const changeView = (view) => {
    onChange?.();
    const next = new URLSearchParams(window.location.search);
    // Always written, also "all": a bare URL means "reopen the remembered view" (listUrlMemory)
    next.set("view", view === activeView ? "all" : view);
    // Switching views starts from page 1 (the list keeps its page in the URL)
    next.delete("page");
    setParams(next, { replace: true });
  };

  return { listKey, views: config.views, label: config.label, docType: config.docType, activeView, changeView, preFilters, url: list.url(params), counts };
}
