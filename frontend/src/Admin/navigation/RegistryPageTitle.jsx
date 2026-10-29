import { Helmet } from "react-helmet";
import { useLocation } from "react-router-dom";
import { useRegistryCrumbs } from "./useRegistryCrumbs";

export const TITLE_SUFFIX = "Parthoffset";

/**
 * Browser-tab title for Inventory pages, from the same source as the breadcrumb (route registry title
 * + the document number from the query cache): "Purchase Orders | Parthoffset",
 * "New Purchase Order | Parthoffset", "Purchase Order PO-2026-0012 | Parthoffset".
 * Inventory pages do not set their own <title>. Every other page renders nothing here and keeps its own
 * <Helmet> title (a page's Helmet is deeper in the tree, so it would win anyway).
 */
export default function RegistryPageTitle() {
  const { pathname } = useLocation();
  const registry = useRegistryCrumbs(pathname);
  if (!registry || registry.route.module?.name !== "Inventory") return null;
  return (
    <Helmet>
      <title>{`${registry.title} | ${TITLE_SUFFIX}`}</title>
    </Helmet>
  );
}
