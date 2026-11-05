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
const button = (page, name) => page.getByRole("button", { name, exact: true });

test("Buying List: a reorder level → listed with the badge → tick → Create MR → the MR page shows the line and its hint", async ({ page, api, seed }) => {
  await seed.seedStock({ itemName: "Reorder tape", quantity: 5, rate: 10, unit: "Pcs", batchNumber: "RT1" });

  await test.step("All reorder levels: add one for the tape (20 Pcs, buy 50, 4 days)", async () => {
    await page.goto("/admin/inventory/low-stock");
    // The first view is chosen when nothing is
    await expect(page.getByRole("button", { name: /^To buy/ })).toHaveAttribute("aria-pressed", "true");
    await expect(page.getByText("Nothing to buy: no item is short for a job, and no reorder levels yet (add them under All reorder levels).")).toBeVisible();
    await page.getByRole("button", { name: /^All reorder levels/ }).click();
    await expect(page).toHaveURL(/view=all/);
    await button(page, "Add reorder level").click();
    const dialog = page.getByRole("dialog");
    await dialog.getByLabel("Item type").selectOption("other");
    await dialog.getByLabel("Item name").fill("Reorder tape");
    await dialog.getByLabel("Unit").selectOption("Pcs");
    await dialog.getByLabel("Reorder level").fill("20");
    await dialog.getByLabel("Reorder quantity").fill("50");
    await dialog.getByLabel("Lead time").fill("4");
    await dialog.getByRole("button", { name: "Save" }).click();
    await expect(dialog).toBeHidden();
    const rule = page.getByTestId("reorder-rule-row").filter({ hasText: "Reorder tape" });
    await expect(rule).toContainText("20 Pcs");
    await expect(rule).toContainText("Below level");
    // A second level for the same item is refused, with the one it has
    await button(page, "Add reorder level").click();
    await dialog.getByLabel("Item type").selectOption("other");
    await dialog.getByLabel("Item name").fill("reorder  TAPE");
    await dialog.getByLabel("Unit").selectOption("Pcs");
    await dialog.getByLabel("Reorder level").fill("5");
    await dialog.getByLabel("Reorder quantity").fill("5");
    await dialog.getByRole("button", { name: "Save" }).click();
    await expect(dialog.getByText(/already has a reorder level \(20 Pcs, reorder 50 Pcs\)\. Edit that one instead\./)).toBeVisible();
    await dialog.getByRole("button", { name: "Cancel" }).click();
  });

  await test.step("To buy: the tape with its figures, the suggested 50 and the sidebar badge 1", async () => {
    await page.getByRole("button", { name: "To buy (1)" }).click();
    const row = page.getByTestId("low-stock-row").filter({ hasText: "Reorder tape" });
    await expect(row.getByTestId("projected-value")).toHaveText("5");
    await expect(row.getByRole("spinbutton", { name: "Quantity Reorder tape" })).toHaveValue("50");
    await expect(page.getByTestId("nav-badge-lowStock")).toHaveText("1");
    await expect(button(page, "Create MR (0 items)")).toBeDisabled();
    await row.getByRole("checkbox", { name: "Tick Reorder tape" }).check({ force: true });
    await expect(button(page, "Create MR (1 item)")).toBeEnabled();
    await shot(page, "low-stock");
  });

  let mrId;
  await test.step("Create MR: one draft advance MR opens in edit mode with the tape line and its hint", async () => {
    await button(page, "Create MR (1 item)").click();
    await expect(page).toHaveURL(/\/admin\/inventory\/material-requisition\/[0-9a-f]{24}/);
    mrId = page.url().match(/material-requisition\/([0-9a-f]{24})/)[1];
    const mr = await api.get(`/inventory/material-requisition/${mrId}`);
    expect(mr).toMatchObject({ mrStatus: "draft", origin: "advance_purchase", requestingDepartment: "store", purpose: { category: "reorder_level" } });
    expect(mr.items.map((l) => [l.itemName, l.quantity, l.unit])).toEqual([["Reorder tape", 50, "Pcs"]]);
    // Edit mode (Save / Submit for approval), the line as made
    await expect(button(page, "Submit for approval")).toBeVisible();
    await expect(page.getByText("Advance purchase · Reorder level: Reorder: below reorder level")).toBeVisible();
    const items = page.locator("#mr-items");
    await expect(items.getByRole("spinbutton").first()).toHaveValue("50");
    // The hint leaves the MR itself out: 5 on hand, nothing coming
    await expect(items.getByTestId("projected-hint").first()).toHaveText("Free 5 · Coming 0 · Projected 5 Pcs");
  });

  await test.step("The same item on a second line: marked under it before Save; Save sends nothing", async () => {
    const items = page.locator("#mr-items");
    await items.getByRole("button", { name: "Add row" }).click();
    await items.getByPlaceholder("Item name").nth(1).fill("Reorder tape");
    await items.getByRole("spinbutton").nth(1).fill("7");
    await expect(items.getByTestId("duplicate-line-error")).toHaveText("Reorder tape is already on line 1. Change its quantity instead.");
    await shot(page, "mr-hint-duplicate");
    await button(page, "Save").click();
    await expect(page.getByText("Row 2: Reorder tape is already on line 1. Change its quantity instead.")).toBeVisible();
    expect((await api.get(`/inventory/material-requisition/${mrId}`)).items).toHaveLength(1);
    await button(page, "Cancel").click();
  });

  await test.step("Back on the Buying List: the draft MR's 50 is requested, so the tape is no longer low and the badge is gone", async () => {
    await page.goto("/admin/inventory/low-stock");
    await expect(page.getByRole("button", { name: "To buy (0)" })).toBeVisible();
    await expect(page.getByText("Nothing to buy: no item is short for a job or at or below its reorder level.")).toBeVisible();
    await expect(page.getByTestId("nav-badge-lowStock")).toHaveCount(0);
    await page.getByRole("button", { name: "To buy (0)" }).click(); // the chosen one again: all reorder levels
    const rule = page.getByTestId("reorder-rule-row").filter({ hasText: "Reorder tape" });
    await expect(rule).toContainText("Enough");
    await expect(rule.getByTestId("projected-value")).toHaveText("55");
  });
});

test("New MR form: the quantity hint and the same item twice marked under the later line", async ({ page, seed }) => {
  await seed.seedStock({ itemName: "Form glue", quantity: 12, rate: 100, unit: "Kg", batchNumber: "FG1" });
  await page.goto("/admin/inventory/material-requisition/new");
  await page.getByRole("button", { name: "Why buy in advance?" }).click();
  await page.getByRole("menuitem", { name: "Safety stock" }).click();
  await page.getByRole("button", { name: "Select Department" }).click();
  await page.getByRole("menuitem", { name: "Printing" }).click();
  await page.getByRole("button", { name: "Select Item Types" }).click();
  await page.getByRole("menuitem", { name: "Other" }).click();
  await page.keyboard.press("Escape");
  const panel = page.getByRole("tabpanel");
  await panel.getByPlaceholder("Enter item name").first().fill("Form glue");
  await panel.getByPlaceholder("Qty").first().fill("3");
  await expect(panel.getByTestId("projected-hint").first()).toHaveText(/^Free 12 · Coming 0 · Projected 12 /);
  await panel.getByRole("button", { name: /Add Row/ }).click();
  await panel.getByPlaceholder("Enter item name").nth(1).fill("form  GLUE");
  await panel.getByPlaceholder("Qty").nth(1).fill("2");
  // (the form writes item names with a capital first letter)
  await expect(panel.getByTestId("duplicate-line-error")).toHaveText("Form  GLUE is already on line 1. Change its quantity instead.");
  await button(page, "Save as Draft").click();
  await expect(page.getByRole("alert").filter({ hasText: "Form  GLUE is already on line 1. Change its quantity instead." })).toBeVisible();
  await expect(page).toHaveURL(/\/material-requisition\/new$/);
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
