// Node smoke test (npm run test:query) for the browser-free parts of the query layer (keys, client defaults, invalidation)
import assert from "node:assert/strict";
const FE = new URL("../src/api/query", import.meta.url).href;
const { qk } = await import(`${FE}/keys.js`);
const { queryClient, getErrorMessage, isAbortError } = await import(`${FE}/queryClient.js`);
const { invalidateRelated, RELATED } = await import(`${FE}/invalidation.js`);

assert.deepEqual(qk.inventory.po.detail("abc"), ["inventory", "po", "detail", "abc"]);
assert.deepEqual(qk.inventory.po.list({ page: 1 }), ["inventory", "po", "list", { page: 1 }]);
assert.deepEqual(qk.dropdown.request("/supplier/dropdown", "status=all"), ["dropdown", "/supplier/dropdown", "status=all"]);

// error messages: server body first
const err = Object.assign(new Error("API request failed"), { status: 400, data: { status: false, message: "PO is not in draft" } });
assert.equal(getErrorMessage(err), "PO is not in draft");
assert.equal(getErrorMessage(Object.assign(new Error("x"), { data: { errors: ["first"] } })), "first");
assert.ok(isAbortError(Object.assign(new Error("aborted"), { name: "AbortError" })));

// seed cache
const set = (key) => queryClient.setQueryData(key, { ok: true });
set(qk.inventory.po.list({ page: 1 }));
set(qk.inventory.po.detail("p1"));
set(qk.inventory.grn.list({}));
set(qk.inventory.stock.detail("s1"));
set(qk.inventory.adjustment.list({}));
set(qk.dropdown.request("/inventory/purchase-order/pending-receipt", ""));
set(qk.dropdown.request("/supplier/dropdown", "status=all"));
set(qk.inventory.gateEntry.list({}));
set(["inventory", "gateEntry", "open", "po1"]); // the GRN form's gate entry picker

invalidateRelated(queryClient, "grn");
const stale = (key) => queryClient.getQueryState(key).isInvalidated;
assert.ok(stale(qk.inventory.po.list({ page: 1 })), "GRN change invalidates PO lists");
assert.ok(stale(qk.inventory.po.detail("p1")), "GRN change invalidates PO detail");
assert.ok(stale(qk.inventory.grn.list({})));
assert.ok(stale(qk.inventory.stock.detail("s1")), "GRN change invalidates stock");
assert.ok(stale(qk.dropdown.request("/inventory/purchase-order/pending-receipt", "")), "pending-receipt dropdown");
// A GRN takes / gives back its gate entry (claimForGrn / releaseFromGrn)
assert.ok(stale(qk.inventory.gateEntry.list({})), "GRN change invalidates gate entry lists");
assert.ok(stale(["inventory", "gateEntry", "open", "po1"]), "GRN change invalidates the GRN form's open gate entries");
assert.ok(!stale(qk.inventory.adjustment.list({})), "adjustments untouched");
assert.ok(!stale(qk.dropdown.request("/supplier/dropdown", "status=all")), "supplier dropdown untouched");
assert.ok(Array.isArray(RELATED.po) && RELATED.debitNote.length === 2);
console.log("query layer smoke test: OK");
queryClient.clear();
