// Node smoke test (npm run test:nav) for the sidebar path matching (src/Admin/navigation/pathMatch.js)
import assert from "node:assert/strict";
const { normalizePath, isPathActive, joinLink, bestActiveLink, flattenLinks, groupHasActive } = await import(
  new URL("../src/Admin/navigation/pathMatch.js", import.meta.url).href
);

assert.equal(normalizePath("/admin/inventory/grn/"), "/admin/inventory/grn");
assert.equal(normalizePath("/admin/inventory/grn?page=2#x"), "/admin/inventory/grn");
assert.equal(normalizePath("/"), "/");
assert.equal(normalizePath(""), "");

// a link is active on its own page and its sub pages (view / edit / create), not on prefix siblings
const PO = "/admin/inventory/purchase-order";
assert.ok(isPathActive(PO, PO));
assert.ok(isPathActive(`${PO}/`, PO));
assert.ok(isPathActive(`${PO}/edit/66f0c0ffee`, PO));
assert.ok(isPathActive(`${PO}/create`, PO));
assert.ok(!isPathActive("/admin/inventory/purchase-order-x", PO));
assert.ok(!isPathActive("/admin/inventory/purchase-return", PO));
assert.ok(!isPathActive("/admin/inventory", PO));
// the old bug: every group header linked to "/admin" and matched every page
assert.ok(!isPathActive(PO, "/admin/dashboard"));
assert.ok(!isPathActive("/admin/inventory/dashboard", "/admin/dashboard"));

assert.equal(joinLink("/admin", "/inventory/grn"), "/admin/inventory/grn");
assert.equal(joinLink("/admin/", "inventory/grn"), "/admin/inventory/grn");
assert.equal(joinLink("/admin", "/admin/inventory/grn"), "/admin/inventory/grn");

// longest match wins
assert.equal(bestActiveLink(["/admin/inventory", "/admin/inventory/grn"], "/admin/inventory/grn/edit/1"), "/admin/inventory/grn");
assert.equal(bestActiveLink(["/admin/inventory/stock", "/admin/inventory/stock-adjustment"], "/admin/inventory/stock-adjustment/create"), "/admin/inventory/stock-adjustment");
assert.equal(bestActiveLink(["/admin/a"], "/admin/b"), null);

const groups = [
  { name: "Inventory", link: "/admin", subComponents: [{ name: "PO", link: "/inventory/purchase-order" }, { name: "GRN", link: "/inventory/grn" }] },
  { name: "Master", link: "/admin", subComponents: [{ name: "User", link: "/user" }] },
];
assert.deepEqual(flattenLinks(groups[0].subComponents, groups[0].link), ["/admin/inventory/purchase-order", "/admin/inventory/grn"]);
assert.ok(groupHasActive(groups[0], `${PO}/edit/1`), "Inventory group holds the PO form");
assert.ok(!groupHasActive(groups[1], `${PO}/edit/1`), "Master group does not");
assert.ok(groupHasActive(groups[1], "/admin/user/update/9"));
assert.ok(!groupHasActive({ link: "/admin", subComponents: [] }, PO), "empty group");

console.log("nav path smoke test: OK");
