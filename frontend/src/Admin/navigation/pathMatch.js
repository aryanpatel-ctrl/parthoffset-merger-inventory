/**
 * Sidebar path matching (pure functions, no React: tested by scripts/nav-path.smoke.mjs).
 *
 * A sidebar link is active on its own page and on the pages under it:
 *   /admin/inventory/purchase-order            list
 *   /admin/inventory/purchase-order/edit/123   edit / view / create of a record
 * but not on a sibling that only shares a prefix (/admin/inventory/purchase-order-x).
 */

/** "/a/b/" -> "/a/b"; drops ?query and #hash */
export const normalizePath = (path) => {
  if (!path || typeof path !== "string") return "";
  const clean = path.split(/[?#]/)[0];
  return clean.length > 1 && clean.endsWith("/") ? clean.replace(/\/+$/, "") || "/" : clean;
};

/** The current page is this link's page or one of its sub pages */
export const isPathActive = (currentPath, linkPath) => {
  const current = normalizePath(currentPath);
  const target = normalizePath(linkPath);
  if (!current || !target) return false;
  return current === target || current.startsWith(`${target}/`);
};

/** Full path of a sidebar child: groups store "/admin" and their children "/inventory/grn" */
export const joinLink = (base, child) => {
  if (!child) return normalizePath(base);
  if (!base || child.startsWith(`${normalizePath(base)}/`)) return normalizePath(child);
  return normalizePath(`${normalizePath(base)}/${child.replace(/^\/+/, "")}`);
};

/**
 * The child link that best matches the current page (the longest one), so that
 * /inventory/stock-adjustment does not also light up a shorter /inventory/stock link.
 * @returns {string|null} the winning full link
 */
export const bestActiveLink = (links, currentPath) => {
  let best = null;
  for (const link of links || []) {
    if (isPathActive(currentPath, link) && (!best || normalizePath(link).length > normalizePath(best).length)) {
      best = link;
    }
  }
  return best;
};

/** Every page link of a nav tree (groups flattened), as full paths */
export const flattenLinks = (items, base = "") =>
  (items || []).flatMap((item) =>
    item.subComponents?.length
      ? flattenLinks(item.subComponents, item.link)
      : item.link
        ? [base ? joinLink(base, item.link) : normalizePath(item.link)]
        : []
  );

/** A group holds the current page (at any depth) */
export const groupHasActive = (group, currentPath) =>
  !!bestActiveLink(flattenLinks(group?.subComponents, group?.link), currentPath);
