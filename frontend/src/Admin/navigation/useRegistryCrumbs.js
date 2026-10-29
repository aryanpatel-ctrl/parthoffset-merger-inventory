import { useCallback, useMemo, useSyncExternalStore } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { matchRoute, routeForLink } from "../routesRegistry";
import { recallListSearch } from "../layouts/listQuery";

/**
 * Pages listed in the route registry with a title (inventory, manufacturing): readable names and the
 * document number (read from the query cache once the page has loaded the document), e.g.
 *   Inventory / Purchase Orders / PO-0012      title "Purchase Order PO-0012"
 * Returns null for other pages (they keep the URL-based crumbs and their own tab titles).
 * Shared by the breadcrumb and the browser-tab title (RegistryPageTitle), so both always agree.
 * @returns {{ items: Array<{label, to?}>, title: string, heading: string, route: Object } | null}
 *   title: browser tab ("Material Requisition MR-2026-0012"); heading: the topbar title (no number on document pages)
 */
export const useRegistryCrumbs = (pathname) => {
  const queryClient = useQueryClient();
  const matched = useMemo(() => matchRoute(pathname), [pathname]);
  const route = matched?.route?.title ? matched.route : null;
  const id = matched?.params?.id;

  const subscribe = useCallback((onChange) => queryClient.getQueryCache().subscribe(onChange), [queryClient]);
  const docLabel = useSyncExternalStore(subscribe, () => {
    if (!route?.doc || !id) return null;
    const label = route.doc.label(queryClient.getQueryData(route.doc.key(id)));
    return label ? String(label) : null;
  });

  return useMemo(() => {
    if (!route) return null;
    const items = [];
    if (route.module && route.module.path !== route.path) items.push({ label: route.module.name, to: `/admin${route.module.path}` });
    if (route.parent) {
      const parent = routeForLink(route.parent);
      const remembered = parent?.list ? recallListSearch(`/admin${route.parent}`) || "" : "";
      items.push({ label: parent?.title || route.parent, to: `/admin${route.parent}${remembered}` });
    }
    // A document page shows its number as its own title: the crumbs end at the list (UI standard §3.1)
    if (!route.docPage || !route.parent) items.push({ label: docLabel || route.title });
    const title = docLabel ? `${route.title} ${docLabel}` : route.title;
    // Topbar heading: a document page's number is already its page title, so the topbar names the doctype only
    const heading = route.docPage ? route.title : title;
    return { items, title, heading, route };
  }, [route, docLabel]);
};

export default useRegistryCrumbs;
