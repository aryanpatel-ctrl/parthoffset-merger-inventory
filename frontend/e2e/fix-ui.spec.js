/**
 * Small UI fixes of 2026-10-24 through the screens:
 *   - a validation refusal shows the field message, not "Validation failed"
 *   - PO list: Amend only on a PO cancelled after it had its number (a draft cancelled before has nothing to amend)
 *   - RFQ: after the first quote the page is on Compare; in edit mode the next quote is recorded from there; the
 *     Compare grid writes the unit as everywhere else ("50 Kg")
 *   - Review step 3: an item approved for less shows the approved quantity (and what was asked)
 *   - Gate entry: its page has an Activity (who recorded it, who changed the vehicle)
 */
import { test, expect, API, reviewAward } from "./fixtures";
import { serverMessageOf, errorMessageFor } from "../src/api/httpErrors.js";

const day = (n) => new Date(Date.now() + n * 864e5).toLocaleDateString("en-CA", { timeZone: "Asia/Kolkata" });
const idOf = (v) => String(v?._id || v);
const headOf = (page) => page.locator("[data-print-hide='true']").filter({ has: page.locator("h1") }).first();

test("a validation refusal: the toast text is the first field message", async () => {
  const body = { status: false, message: "Validation failed", errors: ['"reason" length must be at least 5 characters long'] };
  expect(serverMessageOf(body)).toBe("reason length must be at least 5 characters long");
  expect(errorMessageFor(400, body)).toBe("reason length must be at least 5 characters long");
  // A real message wins; a generic heading with nothing under it stays as it is
  expect(serverMessageOf({ message: "PO-2026-0001 is on hold", errors: ["x"] })).toBe("PO-2026-0001 is on hold");
  expect(serverMessageOf({ message: "Validation failed" })).toBe("Validation failed");
});

test("PO list: Amend only on a cancelled PO that had its number", async ({ page, api }) => {
  const draftCo = idOf(await api.post("/supplier", { supplierName: "FixUI Draft Co", gstRegistrationType: "unregistered", itemTypes: ["other"], status: 1 }));
  const sentCo = idOf(await api.post("/supplier", { supplierName: "FixUI Sent Co", gstRegistrationType: "unregistered", itemTypes: ["other"], status: 1 }));
  const line = { itemType: "other", itemName: "FixUI board", quantity: 10, unit: "Kg", rate: 10 };
  const draft = await api.post("/inventory/purchase-order", { supplier: draftCo, expectedDeliveryDate: day(5), modeOfTransport: "road", items: [line] });
  await api.post(`/inventory/purchase-order/${idOf(draft)}/cancel`, { reason: "made by mistake" });
  const sent = await api.post("/inventory/purchase-order", { supplier: sentCo, expectedDeliveryDate: day(5), modeOfTransport: "road", items: [line] });
  await api.post(`/inventory/purchase-order/${idOf(sent)}/send-to-vendor`, { sendVia: "manual" });
  await api.post(`/inventory/purchase-order/${idOf(sent)}/cancel`, { reason: "client cancelled the job" });

  await page.goto("/admin/inventory/purchase-order?view=all");
  const rowOf = (name) => page.getByRole("row").filter({ hasText: name });
  // Amend sits in the row's ⋮ menu
  await rowOf("FixUI Sent Co").getByRole("button", { name: "Actions" }).click();
  await expect(page.locator(".chakra-popover__content:visible").getByRole("button", { name: "Amend" })).toBeVisible();
  // Escape closes it, whether or not the menu has the keyboard
  await page.keyboard.press("Escape");
  await expect(page.locator(".chakra-popover__content:visible")).toHaveCount(0);
  await expect(rowOf("FixUI Draft Co")).toBeVisible();
  await rowOf("FixUI Draft Co").getByRole("button", { name: "Actions" }).click();
  await expect(page.locator(".chakra-popover__content:visible").getByRole("button", { name: "View" })).toBeVisible();
  await expect(page.locator(".chakra-popover__content:visible").getByRole("button", { name: "Amend" })).toHaveCount(0);
  await page.keyboard.press("Escape");
});

test("RFQ: after the first quote the page is on Compare (view-only with Quotation Review: no Select), the second is recorded from there; units as elsewhere", async ({ page, api, apiAs, seed }) => {
  const approverApi = await apiAs(seed.approver.token);
  const second = idOf(await api.post("/supplier", { supplierName: "FixUI Second Co", gstRegistrationType: "unregistered", itemTypes: ["other"], status: 1 }));
  const mr = await api.post("/inventory/material-requisition", { origin: "advance_purchase", purpose: { category: "safety_stock", text: "buffer" }, requestingDepartment: "production", requiredDate: day(10), items: [{ itemType: "other", itemName: "FixUI glue", quantity: 50, unit: "Kg" }] });
  const mrId = idOf(mr);
  await api.post(`/inventory/material-requisition/${mrId}/submit`);
  await approverApi.post(`/inventory/material-requisition/${mrId}/approve`, { comment: "approved for the e2e run" });
  await approverApi.post(`/inventory/material-requisition/${mrId}/send-for-rfq`).catch(() => {});
  const rfq = await api.post("/inventory/rfq", { materialRequisition: mrId, validUntil: day(5), suppliers: [{ supplier: seed.supplier.id }, { supplier: second }], items: [{ itemType: "other", itemName: "FixUI glue", quantity: 50, unit: "Kg", mrItemIndex: 0 }] });
  const rfqId = idOf(rfq);
  await api.post(`/inventory/rfq/${rfqId}/send`, { sendVia: "manual" });
  await api.post(`/inventory/rfq/${rfqId}/quote`, { supplier: seed.supplier.id, validUntil: day(30), items: [{ rfqItemIndex: 0, itemName: "FixUI glue", quotedQty: 50, unit: "Kg", rate: 10 }] });

  await page.goto(`/admin/inventory/vendor-rfq/${rfqId}`);
  await expect(page.getByRole("button", { name: "View Compare" })).toHaveAttribute("aria-current", "step");
  await expect(page.locator("#rfq-compare")).toContainText("50 Kg");
  await expect(page.locator("#rfq-compare")).not.toContainText("50 kg");
  // Compare is view-only (Quotation Review on): no Edit, no Select; its action is Send for Quotation Review, and the
  // quotes still awaited are recorded from here
  await expect(headOf(page).getByRole("button", { name: "Send for Quotation Review" })).toBeEnabled();
  await expect(headOf(page).getByRole("button", { name: "Edit", exact: true })).toHaveCount(0);
  await expect(page.locator("#rfq-compare").getByRole("button", { name: "Select", exact: true })).toHaveCount(0);
  // One supplier is still waiting: Record quote… opens its quote at once
  await headOf(page).getByRole("button", { name: "Record quote…" }).click();
  await expect(page.getByRole("dialog", { name: /Record Quote from FixUI Second Co/ })).toBeVisible();
});

test("Review step 3: an item approved for less shows the approved quantity", async ({ api, apiAs, pageAs, seed }) => {
  const approverApi = await apiAs(seed.approver.token);
  const mr = await api.post("/inventory/material-requisition", { origin: "advance_purchase", purpose: { category: "safety_stock", text: "buffer" }, requestingDepartment: "production", requiredDate: day(10), items: [{ itemType: "other", itemName: "FixUI tape", quantity: 8, unit: "Kg" }] });
  const mrId = idOf(mr);
  await api.post(`/inventory/material-requisition/${mrId}/submit`);
  const fresh = await api.get(`/inventory/material-requisition/${mrId}`);
  await approverApi.post(`/inventory/material-requisition/${mrId}/review-lines`, { lines: [{ lineId: idOf(fresh.items[0]._id), decision: "approved", approvedQty: 5, reason: "five are enough this month" }] });
  const approver = await pageAs(seed.approver.token);
  await approver.goto(`/admin/inventory/review/${mrId}`);
  await expect(approver.getByText("Approved items (1)")).toBeVisible();
  const row = approver.locator("#mr-items").getByRole("row", { name: /FixUI tape/ });
  await expect(row).toContainText("5 Kg");
  await expect(row).toContainText("of 8 Kg asked");
});

test("Gate entry: its page shows who recorded it and who changed the vehicle", async ({ page, api, seed }) => {
  const po = await api.post("/inventory/purchase-order", { supplier: seed.supplier.id, expectedDeliveryDate: day(5), modeOfTransport: "road", items: [{ itemType: "other", itemName: "FixUI kraft", quantity: 20, unit: "Kg", rate: 10 }] });
  await api.post(`/inventory/purchase-order/${idOf(po)}/send-to-vendor`, { sendVia: "manual" });
  const full = await api.get(`/inventory/purchase-order/${idOf(po)}`);
  const gate = await api.post("/inventory/gate-entries", { purchaseOrder: idOf(po), vehicleNumber: "GJ01AA1111", items: [{ poItemId: idOf(full.items[0]._id), challanQty: 20 }] });
  // The vehicle corrected (the API client of the fixtures has no PUT)
  await page.request.put(`${API}/admin/inventory/gate-entries/${idOf(gate)}`, { headers: { Authorization: `Bearer ${seed.token}` }, data: { vehicleNumber: "GJ01AA2222" } });
  await page.goto(`/admin/inventory/gate-entry/edit/${idOf(gate)}`);
  const activity = page.getByRole("heading", { name: "Activity" }).locator("xpath=ancestor::div[2]");
  await expect(activity).toContainText("created this");
  await expect(activity).toContainText("GJ01AA2222");
});

test("PO cancelled after its review (owner rule 2026-10-30): its quantity is back on the MR to buy again; nothing is left to release on the review", async ({ page, api, apiAs, seed }) => {
  const approverApi = await apiAs(seed.approver.token);
  const failed = idOf(await api.post("/supplier", { supplierName: "FixUI Failed Co", gstRegistrationType: "unregistered", itemTypes: ["other"], status: 1 }));
  const other = idOf(await api.post("/supplier", { supplierName: "FixUI Other Co", gstRegistrationType: "unregistered", itemTypes: ["other"], status: 1 }));
  const mr = await api.post("/inventory/material-requisition", { origin: "advance_purchase", purpose: { category: "safety_stock", text: "buffer" }, requestingDepartment: "production", requiredDate: day(10), items: [{ itemType: "other", itemName: "FixUI resin", quantity: 40, unit: "Kg" }] });
  const mrId = idOf(mr);
  await api.post(`/inventory/material-requisition/${mrId}/submit`);
  await approverApi.post(`/inventory/material-requisition/${mrId}/approve`, { comment: "approved for the e2e run" });
  await approverApi.post(`/inventory/material-requisition/${mrId}/send-for-rfq`).catch(() => {});
  const rfqId = idOf(await api.post("/inventory/rfq", { materialRequisition: mrId, validUntil: day(5), suppliers: [{ supplier: failed }, { supplier: other }], items: [{ itemType: "other", itemName: "FixUI resin", quantity: 40, unit: "Kg", mrItemIndex: 0 }] }));
  await api.post(`/inventory/rfq/${rfqId}/send`, { sendVia: "manual" });
  const q1 = await api.post(`/inventory/rfq/${rfqId}/quote`, { supplier: failed, validUntil: day(30), items: [{ rfqItemIndex: 0, itemName: "FixUI resin", quotedQty: 40, unit: "Kg", rate: 10 }] });
  await api.post(`/inventory/rfq/${rfqId}/quote`, { supplier: other, validUntil: day(30), items: [{ rfqItemIndex: 0, itemName: "FixUI resin", quotedQty: 40, unit: "Kg", rate: 11 }] });
  // Quotation Review: the approver selects and sends for PO; the PO is sent, then cancelled
  const { csId, purchaseOrder: po } = await reviewAward(api, approverApi, rfqId, { quoteId: idOf(q1.quote || q1), selectionReason: "cheapest" }, { toPo: true });
  await api.post(`/inventory/purchase-order/${idOf(po)}/send-to-vendor`, { sendVia: "manual" });
  await api.post(`/inventory/purchase-order/${idOf(po)}/cancel`, { reason: "supplier could not deliver" });
  // The review keeps nothing to release: the platform says where the quantity went
  await expect(approverApi.post(`/inventory/quotation-review/${csId}/drop-award`, { purchaseOrderId: idOf(po), reason: "buy it from someone else" }))
    .rejects.toThrow(/A cancelled purchase order leaves nothing on the review: its quantity is back on its MR, to buy again there/);
  // The MR waits to be bought again (Waiting to buy); its RFQ is not "Released"
  await page.goto("/admin/inventory/vendor-rfq?view=waiting");
  await expect(page.getByRole("row").filter({ hasText: mr.requisitionNo })).toHaveCount(1, { timeout: 15_000 });
  await page.goto(`/admin/inventory/vendor-rfq/${rfqId}`);
  // (Sent for PO: no notice at all since 2026-12-22, so none that says Released)
  await expect(page.locator("[data-notice]").filter({ hasText: "Released" })).toHaveCount(0);
});

test("Material Issue: a return is cancelled from its row (reason asked), shown struck through; then the issue can be cancelled", async ({ page, api, apiAs, seed }) => {
  await seed.seedStock({ itemName: "FixUI kraft roll", quantity: 60, rate: 10, unit: "Kg", batchNumber: "FR1" });
  // An MR made by hand (any approved MR with items left is issued, 2026-12-24)
  const mr = await api.post("/inventory/material-requisition", { origin: "advance_purchase", purpose: { category: "safety_stock", text: "for the e2e run" }, requestingDepartment: "production", requiredDate: day(10), items: [{ itemType: "other", itemName: "FixUI kraft roll", quantity: 40, unit: "Kg" }] });
  const mrId = idOf(mr);
  await api.post(`/inventory/material-requisition/${mrId}/submit`);
  await (await apiAs(seed.approver.token)).post(`/inventory/material-requisition/${mrId}/approve`, { comment: "approved for the e2e run" });
  const issue = await api.post("/inventory/material-issue", { issueDate: day(0), issuedTo: seed.user.id, materialRequisition: mrId, items: [{ itemType: "other", itemName: "FixUI kraft roll", issuedQty: 30, unit: "Kg", mrItemIndex: 0 }] });
  const issueId = idOf(issue);
  await api.post(`/inventory/material-issue/${issueId}/issue`);
  await api.post(`/inventory/material-issue/${issueId}/return`, { itemIndex: 0, returnedQty: 5, reason: "left over after the run" });

  await page.goto(`/admin/manufacturing/material-issue/${issueId}`);
  await page.getByRole("button", { name: "Cancel return 1" }).click();
  const dialog = page.getByRole("alertdialog", { name: /Cancel return 1 of/ });
  await dialog.getByRole("textbox").fill("keyed against the wrong issue");
  await dialog.getByRole("button", { name: "Cancel return" }).click();
  await expect(dialog).toBeHidden();
  const returns = page.locator("#issue-returns");
  await expect(returns).toContainText("Cancelled");
  await expect(returns).toContainText("keyed against the wrong issue");
  await expect(page.getByRole("button", { name: "Cancel return 1" })).toHaveCount(0);
  const after = await api.get(`/inventory/material-issue/${issueId}`);
  expect(after).toMatchObject({ issueStatus: "issued", items: [expect.objectContaining({ returnedQty: 0 })] });
  expect(after.returns[0].cancelled).toBe(true);
});
