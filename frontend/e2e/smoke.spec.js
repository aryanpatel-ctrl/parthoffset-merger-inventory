import { test, expect } from "./fixtures";

const link = (page, name) => page.getByRole("link", { name, exact: true });
const folder = (page, name) => page.getByRole("button", { name, exact: true }).first();

test("sidebar: Inventory, Stores and Stock; Quality Inspection a folder in Inventory that opens by itself; Setup hidden", async ({ page }) => {
  const errors = [];
  page.on("console", (m) => { if (m.type() === "error") errors.push(m.text()); });
  await page.goto("/admin/inventory/purchase-order");
  await expect(page.getByRole("button", { name: /sign in/i })).toHaveCount(0, { timeout: 15_000 });
  for (const section of ["Inventory", "Stores", "Stock"]) await expect(folder(page, section)).toBeVisible();

  // Inventory: buying and receiving in the order of the work; Quality Inspection closed in its folder; no Setup
  await expect(page.locator("a[href=\"/admin/inventory/dashboard\"]")).toBeVisible();
  for (const name of ["Material Requisition (MR)", "Review", "Vendor RFQ", "Purchase Order", "Gate Entry", "Goods Receipt (GRN)"]) {
    await expect(link(page, name)).toBeVisible();
  }
  for (const name of ["Quality Check", "Purchase Return", "Debit Note", "Supplier Terms"]) await expect(link(page, name)).toHaveCount(0);
  for (const name of ["Setup", "Returns"]) await expect(folder(page, name)).toHaveCount(0);
  await folder(page, "Quality Inspection").click();
  for (const name of ["Quality Check", "Purchase Return", "Debit Note"]) await expect(link(page, name)).toBeVisible();
  await page.mouse.move(900, 500);
  await page.screenshot({ path: "test-results/sidebar-inventory.png" });
  expect(errors.filter((e) => !/favicon|React DevTools/i.test(e))).toEqual([]);

  // Opening a page that lives in the folder opens the folder
  await page.goto("/admin/inventory/debit-note");
  await expect(link(page, "Debit Note")).toBeVisible();

  // Stores: Stock Transfer and Stock Adjustment (owner 2026-11-17: Material Issue moved to Manufacturing › 2 Issue Material)
  await page.goto("/admin/inventory/stock-transfer");
  for (const name of ["Stock Transfer", "Stock Adjustment"]) await expect(link(page, name)).toBeVisible();
  await expect(link(page, "Material Issue")).toHaveCount(0);
  // A Material Issue's pages are Manufacturing's now; the old address of the step opens it
  await page.goto("/admin/inventory/material-issue/new");
  await expect(page.getByRole("navigation", { name: "breadcrumb" })).toContainText("Issue Material");
  await expect(link(page, "3 Issue Material")).toBeVisible();
  await page.goto("/admin/manufacturing/issue-material");
  await expect(page).toHaveURL(/\/admin\/inventory\/material-issue$/);

  // Stock: its four pages straight on the list (no folder); no separate Stock Ledger (an item's movements are on
  // its page in Stock Balance)
  await page.goto("/admin/inventory/stock-aging");
  for (const name of ["Stock Balance", "Stock Aging", "Quarantine", "Ledger Check"]) await expect(link(page, name)).toBeVisible();
  await expect(link(page, "Stock Ledger")).toHaveCount(0);
  await page.screenshot({ path: "test-results/sidebar-stock.png" });
});

test("sidebar: Manufacturing in the owner's final form: Home, the six numbered stages (Production Planning first, owner 2026-11-19), Machine Planning, Reports and Setup", async ({ page }) => {
  await page.goto("/admin/manufacturing/jobs");
  await expect(page.getByTestId("jobs-tabs")).toBeVisible({ timeout: 30_000 });
  // Its Home beside the app's own Home
  await expect(page.locator("a[href=\"/admin/manufacturing/home\"]")).toBeVisible();
  for (const name of ["1 Production Planning", "2 Work Orders", "3 Issue Material", "4 Shop Floor", "Machine Planning"]) await expect(link(page, name)).toBeVisible();
  // Owner 2026-11-21: Shop Floor is one page, no folder; the Machine Screen is off the menu for now
  await expect(link(page, "Machine Screen")).toHaveCount(0);
  await expect(folder(page, "4 Shop Floor")).toHaveCount(0);
  // Job Card Scheduling left the Job Card menu: it is Production Planning
  await expect(link(page, "Job Card Scheduling")).toHaveCount(0);
  await expect(page.locator("a[href=\"/admin/manufacturing/reports\"]")).toBeVisible();
  await expect(link(page, "Production Jobs")).toHaveCount(0);
  // Each folder closed until asked, then its pages
  const folders = {
    "5 Finish & Quality": ["Production Receipts", "FG Quality Checks"],
    "6 Close-out": ["Leftovers to Return", "Scrap Yard"],
    // Owner 2026-11-19: the masters (Machines, Process Master, Tools, Employees) are in Master; Setup keeps what manufacturing runs by
    Setup: ["Process Route", "Shifts", "Reasons", "QC Check Lists"],
  };
  for (const [name, pages] of Object.entries(folders)) {
    await expect(link(page, pages[0])).toHaveCount(0);
    await folder(page, name).click();
    for (const p of pages) await expect(link(page, p)).toBeVisible();
  }
  // A link opens its page, and a page in a folder opens the folder by itself
  await link(page, "Shifts").click();
  await expect(page).toHaveURL(/\/admin\/shifts$/);
  await page.goto("/admin/manufacturing/scrap");
  await expect(link(page, "Scrap Yard")).toBeVisible({ timeout: 30_000 });
  // The factory's masters in Master: a master's page opens the Master folder by itself
  await page.goto("/admin/machine");
  for (const name of ["Machines", "Process Master", "Tools", "Employees"]) await expect(link(page, name)).toBeVisible({ timeout: 30_000 });
  for (const name of ["Process Types", "Operation Standards"]) await expect(link(page, name)).toHaveCount(0);
});
