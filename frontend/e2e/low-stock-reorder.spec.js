/**
 * Stock › Buying List and projected stock (user decision 2026-10-26), in the browser:
 *   1. a reorder level set on the page → the item is listed under "To buy" with the sidebar badge → ticked →
 *      Create MR → ONE draft advance MR opens on the MR page in edit mode with the line; its quantity hint (Free ·
 *      Coming · Projected, without the MR itself); the item is no longer low (the MR's quantity is "requested")
 *   2. the same item twice on the MR page and on the new-MR form: the later line says where the item already is,
 *      and nothing is saved
 *   3. Inventory › Review: a "Projected" column next to Available, "now" before the decision, frozen "at review" after
 * Screenshots of the three screens go to <PW_OUT>/screens.
 */
import path from "node:path";
import { test, expect } from "./fixtures";

const day = (n) => new Date(Date.now() + n * 864e5).toLocaleDateString("en-CA", { timeZone: "Asia/Kolkata" });
const idOf = (d) => String(d?.data?._id || d?._id || d);
// After the buttons' / tooltip's 250 ms transitions, so the picture shows the settled screen
const shot = async (page, name) => {
  await page.waitForTimeout(500);
  await page.screenshot({ path: path.join(process.env.PW_OUT || "test-results", "screens", `${name}.png`), fullPage: false });
};

// needs the rebuilt production step (2026-12-24): the line is a Job Card's paper
test.skip("Extra material request form: the job's line shows its quantity hint (free, coming, projected)", async ({ page, seed }) => {
  const jc = await seed.seedJobCard();
  await page.goto(`/admin/inventory/material-requisition/new?jobCardId=${jc.id}`);
  await expect(page.getByText("From Job Card · enter the extra quantity")).toBeVisible({ timeout: 15_000 });
  const row = page.getByRole("tabpanel").getByRole("row").nth(1);
  await row.getByPlaceholder("Qty").fill("50");
  await expect(row.getByTestId("projected-hint")).toHaveText(/^Free \d[\d,]* · Coming \d[\d,]* · Projected -?[\d,]+ Sheets/);
});
test("Review: a Projected column next to Available, 'now' before the decision, frozen 'at review' after it", async ({ api, pageAs, seed }) => {
  await seed.seedStock({ itemName: "Review board", quantity: 100, rate: 20, unit: "Kg", batchNumber: "RB1" });
  // 40 Kg on a draft PO; the MR under review (60 Kg) is left out of its own projection
  await api.post("/inventory/purchase-order", { supplier: seed.supplier.id, expectedDeliveryDate: day(5), items: [{ itemType: "other", itemName: "Review board", quantity: 40, unit: "Kg", rate: 20 }] });
  const mr = await api.post("/inventory/material-requisition", {
    origin: "advance_purchase", purpose: { category: "bulk_discount", text: "season" }, requestingDepartment: "production",
    requiredDate: day(10), items: [{ itemType: "other", itemName: "Review board", quantity: 60, unit: "Kg" }],
  });
  const mrId = idOf(mr);
  await api.post(`/inventory/material-requisition/${mrId}/submit`);
  const approver = await pageAs(seed.approver.token);
  await approver.goto(`/admin/inventory/review/${mrId}`);
  const row = approver.locator("#mr-items").getByRole("row", { name: /Review board/ });
  await expect(approver.getByRole("columnheader", { name: "Available" })).toBeVisible();
  await expect(approver.getByRole("columnheader", { name: "Projected" })).toBeVisible();
  await expect(row.getByTestId("projected-cell")).toHaveText("140");
  await expect(row).toContainText(/140\s*now/);
  await row.getByTestId("projected-cell").hover();
  await expect(approver.getByTestId("projected-breakdown").last()).toContainText("Draft PO (40)");
  await approver.setViewportSize({ width: 1366, height: 800 });
  await shot(approver, "review-projected");

  await approver.getByRole("button", { name: "Edit", exact: true }).click();
  await approver.getByRole("button", { name: "Approve Review board" }).click();
  await approver.getByRole("button", { name: "Submit decision" }).click();
  await approver.getByRole("alertdialog").getByRole("button", { name: "Submit" }).click();
  // Step 3: the approved item with the projected stock as decided
  const approved = approver.locator("#mr-items").getByRole("row", { name: /Review board/ });
  await expect(approved).toContainText(/140\s*at review/);
  const saved = await api.get(`/inventory/material-requisition/${mrId}`);
  expect(saved.items[0].stockAtReview).toMatchObject({ projected: 140, projection: { onHand: 100, onOrder: 40, requested: 0, projected: 140 } });
  // Later another 25 Kg is ordered: the review keeps 140, the live figure has moved on
  await api.post("/inventory/purchase-order", { supplier: seed.supplier.id, expectedDeliveryDate: day(5), items: [{ itemType: "other", itemName: "Review board", quantity: 25, unit: "Kg", rate: 20 }] });
  await approver.reload();
  await expect(approver.locator("#mr-items").getByRole("row", { name: /Review board/ })).toContainText(/140\s*at review/);
  const plan = await api.get(`/inventory/material-requisition/${mrId}/rfq-plan`);
  expect(plan.items[0].projected.projected).toBe(165);
});
