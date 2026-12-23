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

  // Stores: Stock Transfer, Stock Entry and Stock Reconciliation (ERPNext's name for the adjustment; owner 2026-11-17:
  // Material Issue moved to Manufacturing › 3 Issue Material)
  await page.goto("/admin/inventory/stock-transfer");
  for (const name of ["Stock Transfer", "Stock Entry", "Stock Reconciliation"]) await expect(link(page, name)).toBeVisible();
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

test("sidebar: Manufacturing in the owner's final form: Home, the four numbered stages, IPQC, WIP, Plant Floor, the Subcontracting and Finish & Quality folders, one Reports page", async ({ page }) => {
  await page.goto("/admin/manufacturing/jobs");
  await expect(page.getByTestId("jobs-tabs")).toBeVisible({ timeout: 30_000 });
  // Its Home beside the app's own Home
  await expect(page.locator("a[href=\"/admin/manufacturing/home\"]")).toBeVisible();
  for (const name of ["1 Production Planning", "2 Work Orders", "3 Issue Material", "4 Shop Floor", "IPQC Requests", "WIP Transfers", "Plant Floor"]) await expect(link(page, name)).toBeVisible();
  // Owner 2026-11-21: Shop Floor is one page, no folder; the Machine Screen is off the menu for now
  await expect(link(page, "Machine Screen")).toHaveCount(0);
  await expect(folder(page, "4 Shop Floor")).toHaveCount(0);
  // Job Card Scheduling left the Job Card menu: it is Production Planning
  await expect(link(page, "Job Card Scheduling")).toHaveCount(0);
  // Owner 2026-12-02: one Reports page (Machine Planning among its reports); no Close-out or Setup folder
  await expect(page.locator("a[href=\"/admin/manufacturing/reports\"]")).toBeVisible();
  for (const name of ["Machine Planning", "Production Jobs"]) await expect(link(page, name)).toHaveCount(0);
  for (const name of ["6 Close-out", "Setup"]) await expect(folder(page, name)).toHaveCount(0);
  // Each folder closed until asked, then its pages
  const folders = {
    Subcontracting: ["Order", "Transfer Material", "Receipt", "Loss Claims"],
    "5 Finish & Quality": ["Production Receipts", "FG Quality Checks", "Job Work QC", "Rejection Notes"],
  };
  for (const [name, pages] of Object.entries(folders)) {
    await expect(link(page, pages[1])).toHaveCount(0);
    await folder(page, name).click();
    for (const p of pages) await expect(link(page, p)).toBeVisible();
  }
  // A link opens its page, and a page in a folder opens the folder by itself
  await link(page, "Production Receipts").click();
  await expect(page).toHaveURL(/\/admin\/manufacturing\/receipts$/);
  await page.goto("/admin/manufacturing/rejection-note");
  await expect(link(page, "Rejection Notes")).toBeVisible({ timeout: 30_000 });
  // The factory's masters in Master: a master's page opens the Master folder by itself
  await page.goto("/admin/machine");
  for (const name of ["Machines", "Process Master", "Tools", "Employees"]) await expect(link(page, name)).toBeVisible({ timeout: 30_000 });
  for (const name of ["Process Types", "Operation Standards"]) await expect(link(page, name)).toHaveCount(0);
});
