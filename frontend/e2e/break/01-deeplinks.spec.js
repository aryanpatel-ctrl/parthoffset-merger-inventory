/**
 * Break tests: deep links, unknown ids, ids of another document type, junk query parameters, the browser Back
 * button and a refresh in the middle of an action. Each test states the correct behaviour; a failure is a weakness.
 */
import { test, expect, pillOf, day, idOf, headBtn, currentStep, sentPo } from "../journey/support";
import { approvedMr, pendingMr, draftMr, pendingQcGrn, supplierOf, notWhite } from "./helpers";

test.use({ actionTimeout: 15_000 });
const Z = "000000000000000000000000";
const mainText = async (page) => {
  const full = (await page.locator("#root").innerText()).replace(/\s+/g, " ");
  return full.split(/Hi, [^ ]+ [^ ]+ [A-Z]{2} /)[1] || full;
};

test("unknown id on every document page and edit route: a clear 'not found' with a way back, never an empty create form", async ({ page }) => {
  test.setTimeout(240_000);
  const urls = [
    "material-requisition", "review", "vendor-rfq", "vendor-rfq/edit", "quotation-review", "purchase-order", "purchase-order/edit",
    "gate-entry/edit", "grn", "grn/edit", "quality-check", "purchase-return", "debit-note", "material-issue", "material-issue/edit",
    "material-issue/return", "stock-adjustment", "stock-adjustment/edit", "stock-transfer/edit",
  ].map((p) => `/admin/inventory/${p}/${Z}`);
  const bad = [];
  for (const u of urls) {
    await page.goto(u);
    await page.waitForLoadState("networkidle");
    await page.waitForTimeout(500);
    await notWhite(page);
    const text = await mainText(page);
    if (!/not found|does not exist|no longer exists/i.test(text)) bad.push(`${u} → "${text.slice(0, 120)}"`);
  }
  expect(bad, "pages that do not say the document was not found").toEqual([]);
});

test("malformed id ('abc') and an id of another document type: the page says it is not there, no crash", async ({ page, admin, seed }) => {
  const supplier = await supplierOf(admin, "Deep Link Co");
  const { poId } = await sentPo(admin, { supplier, items: [{ itemType: "other", itemName: "Deep link board", quantity: 5, unit: "Kg", rate: 10 }] });
  const mrId = await draftMr(admin, "Deep link glue");
  const bad = [];
  for (const u of [
    "/admin/inventory/purchase-order/abc", "/admin/inventory/material-requisition/abc", "/admin/inventory/grn/abc", "/admin/inventory/quality-check/abc",
    `/admin/inventory/material-requisition/${poId}`, `/admin/inventory/purchase-order/${mrId}`, `/admin/inventory/grn/${poId}`,
    `/admin/inventory/quality-check/${mrId}`, `/admin/inventory/vendor-rfq/${poId}`, `/admin/inventory/quotation-review/${poId}`,
    `/admin/inventory/gate-entry/edit/${poId}`, `/admin/inventory/stock-transfer/edit/${mrId}`,
  ]) {
    await page.goto(u);
    await page.waitForLoadState("networkidle");
    await page.waitForTimeout(400);
    await notWhite(page);
    const text = await mainText(page);
    if (!/not found|invalid|does not exist/i.test(text)) bad.push(`${u} → "${text.slice(0, 120)}"`);
  }
  expect(bad).toEqual([]);
  void seed;
});

test("junk query on a submitted MR (?edit=1&step=99&x=<script>): read-only, a real step current, no Save offered", async ({ page, admin, apiAs, seed }) => {
  const mrId = await pendingMr(admin, "Junk query glue");
  await page.goto(`/admin/inventory/material-requisition/${mrId}?edit=1&step=99&x=%3Cscript%3Ealert(1)%3C%2Fscript%3E`);
  await expect(pillOf(page)).toHaveText("Submitted for approval");
  await expect(currentStep(page)).toHaveAccessibleName(/^View /);
  await expect(headBtn(page, "Save")).toHaveCount(0);
  await expect(page.getByPlaceholder("Notes or special instructions")).toHaveCount(0);
  void apiAs; void seed;
});

test("junk query on a sent PO (?edit=1&step=-3): the page opens on a real step and is not editable in place", async ({ page, admin }) => {
  const supplier = await supplierOf(admin, "Junk PO Co");
  const { poId } = await sentPo(admin, { supplier, items: [{ itemType: "other", itemName: "Junk PO board", quantity: 5, unit: "Kg", rate: 10 }] });
  await page.goto(`/admin/inventory/purchase-order/${poId}?edit=1&step=-3`);
  await expect(pillOf(page)).toHaveText("Sent to supplier");
  await expect(currentStep(page)).toHaveAccessibleName(/^View /);
  await expect(page.getByRole("button", { name: "Save", exact: true })).toHaveCount(0);
  await notWhite(page);
});

test("?edit=1 on a Review of an MR the user may not decide (his own): the page does not open edit mode", async ({ team }) => {
  const suresh = await team.api("supervisor");
  const mrId = await pendingMr(suresh, "Edit param own glue");
  const p = await team.page("supervisor");
  await p.goto(`/admin/inventory/review/${mrId}?edit=1`);
  await expect(currentStep(p)).toHaveAccessibleName("View Review");
  await expect(headBtn(p, "Submit decision")).toHaveCount(0);
  await expect(p.getByRole("button", { name: "Approve Edit param own glue" })).toHaveCount(0);
});

test("Back after Submit for approval: the MR is not editable again from the history entry", async ({ page, admin }) => {
  const mrId = await draftMr(admin, "Back glue");
  await page.goto("/admin/inventory/material-requisition");
  await page.goto(`/admin/inventory/material-requisition/${mrId}`);
  await headBtn(page, "Edit").click();
  await headBtn(page, "Submit for approval").click();
  await expect(pillOf(page)).toHaveText("Submitted for approval");
  await page.goBack();
  await page.goForward();
  await expect(pillOf(page)).toHaveText("Submitted for approval");
  await expect(headBtn(page, "Edit")).toHaveCount(0);
});

test("Back after Confirm Issue then Confirm again: never more issued than the MR asked", async ({ page, admin, apiAs, seed }) => {
  await seed.seedStock({ itemName: "Back issue kraft", quantity: 100, rate: 10, unit: "Kg", batchNumber: "BI1" });
  const jc = await seed.seedJobCard();
  const mr = await admin.post("/inventory/material-requisition", { origin: "job_card", jobCard: jc.id, mrType: "supplementary", supplementaryReason: { category: "wastage", text: "extra for the e2e run" }, requestingDepartment: "production", requiredDate: day(10), items: [{ itemType: "other", itemName: "Back issue kraft", quantity: 40, unit: "Kg" }] });
  const mrId = idOf(mr);
  await admin.post(`/inventory/material-requisition/${mrId}/submit`);
  await (await apiAs(seed.approver.token)).post(`/inventory/material-requisition/${mrId}/approve`, { comment: "approved ok" });
  await seed.jobCardStage(jc.id, "submitted"); // Material goes to a job submitted to production (F3)
  await page.goto("/admin/inventory/material-issue");
  await page.goto("/admin/inventory/material-issue/new");
  await page.getByRole("button", { name: "Select Job Card", exact: true }).click();
  await page.getByRole("menuitem", { name: jc.jobCardNo }).click();
  // The job has its Job Material Demand too: the extra request is picked
  await page.getByRole("button", { name: "Select MR" }).click();
  await page.getByRole("menuitem", { name: /^MR-/ }).click();
  await page.getByRole("button", { name: "Select Person" }).click();
  await page.getByRole("menuitem", { name: /E2E Admin/ }).click();
  await page.getByRole("row", { name: /Back issue kraft/ }).getByRole("spinbutton").fill("40");
  await page.getByRole("button", { name: "Confirm Issue" }).click();
  await expect(page).toHaveURL(/\/inventory\/material-issue\/[0-9a-f]{24}$/);
  await page.goBack();
  await page.waitForTimeout(1500);
  console.log("AFTER BACK", page.url());
  const confirm = page.getByRole("button", { name: "Confirm Issue" });
  if (await confirm.count() && await confirm.isEnabled()) {
    const qty = page.getByRole("row", { name: /Back issue kraft/ }).getByRole("spinbutton");
    if (await qty.count()) await qty.fill("40");
    if (await confirm.isEnabled()) await confirm.click();
    await page.waitForTimeout(2000);
  }
  const issues = (await admin.get("/inventory/material-issue", { limit: 50 }));
  const list = (Array.isArray(issues) ? issues : issues.data || []).filter((i) => String(i.materialRequisition?._id || i.materialRequisition) === mrId && i.issueStatus !== "cancelled");
  const total = list.reduce((n, i) => n + i.items.reduce((m, l) => m + (l.issuedQty || 0), 0), 0);
  expect(total, "issued in all against an MR for 40").toBeLessThanOrEqual(40);
  const stock = await admin.stockRows("Back issue kraft");
  expect(stock.reduce((n, r) => n + r.quantity, 0)).toBeGreaterThanOrEqual(60);
});

test("refresh with the Send-PO dialog open: nothing sent, still a draft without a number", async ({ page, admin }) => {
  const supplier = await supplierOf(admin, "Refresh PO Co");
  const po = await admin.post("/inventory/purchase-order", { supplier, expectedDeliveryDate: day(5), modeOfTransport: "road", items: [{ itemType: "other", itemName: "Refresh board", quantity: 5, unit: "Kg", rate: 10 }] });
  const poId = idOf(po);
  await page.goto(`/admin/inventory/purchase-order/${poId}`);
  await headBtn(page, "Edit").click();
  await headBtn(page, "Send to supplier…").click();
  await expect(page.getByRole("dialog", { name: /Send the PO to/ })).toBeVisible();
  await page.reload();
  await expect(pillOf(page)).toHaveText("Draft");
  const after = await admin.get(`/inventory/purchase-order/${poId}`);
  expect(after.poStatus).toBe("draft");
  expect(after.poNumber || null).toBeNull();
});

test("refresh with QC figures typed (not completed): still Pending QC, nothing stored", async ({ team, admin, seed }) => {
  const store = await team.api("storekeeper");
  const { grnId } = await pendingQcGrn({ admin, store, binId: seed.bin.id }, "Refresh QC glue");
  const p = await team.page("inspector");
  await p.goto(`/admin/inventory/quality-check/${grnId}`);
  const row = p.getByRole("row", { name: /Refresh QC glue/ });
  await row.getByRole("spinbutton", { name: "Rejected Refresh QC glue" }).fill("7");
  await p.reload();
  await expect(pillOf(p)).toHaveText("Pending QC");
  const grn = await admin.get(`/inventory/grn/${grnId}`);
  expect(grn.grnStatus).toBe("pending_qc");
  expect(grn.items[0].rejectedQty || 0).toBe(0);
});

test("leaving a dirty MR edit by the sidebar: the user is warned (or the change survives)", async ({ page, admin }) => {
  const mrId = await draftMr(admin, "Unsaved glue");
  await page.goto(`/admin/inventory/material-requisition/${mrId}`);
  await headBtn(page, "Edit").click();
  await page.getByPlaceholder("Notes or special instructions").fill("typed, never saved");
  let dialogSeen = false;
  page.on("dialog", async (d) => { dialogSeen = true; await d.dismiss(); });
  // Click another page in the sidebar (Purchase Order)
  await page.getByRole("link", { name: "Purchase Order", exact: true }).first().click();
  await page.waitForTimeout(1500);
  const inAppWarning = await page.getByRole("alertdialog").filter({ hasText: /unsaved|discard|leave/i }).count();
  const stayed = /material-requisition/.test(page.url());
  console.log("DIRTY LEAVE", { dialogSeen, inAppWarning, stayed, url: page.url() });
  expect(dialogSeen || inAppWarning > 0 || stayed, "a dirty form left without any warning loses the typing silently").toBe(true);
});

test("approved MR, Review page reopened with ?step=99: a real step is current and no blank body", async ({ team }) => {
  const ravi = await team.api("requester");
  const asha = await team.api("approver");
  const mrId = await approvedMr(ravi, asha, "Step glue", 10);
  const p = await team.page("approver");
  await p.goto(`/admin/inventory/review/${mrId}?step=99`);
  await expect(currentStep(p)).toHaveAccessibleName(/^View /);
  await expect(p.locator("#mr-items")).toBeVisible();
});
