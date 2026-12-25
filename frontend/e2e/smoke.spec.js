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

  // Stores: Stock Transfer, Stock Entry and Stock Reconciliation (ERPNext's name for the adjustment); Material Issue
  // is a Manufacturing page since 2026-12-25 (owner)
  await page.goto("/admin/inventory/stock-transfer");
  for (const name of ["Stock Transfer", "Stock Entry", "Stock Reconciliation"]) await expect(link(page, name)).toBeVisible();

  // Stock: its four pages straight on the list (no folder); no separate Stock Ledger (an item's movements are on
  // its page in Stock Balance)
  await page.goto("/admin/inventory/stock-aging");
  for (const name of ["Stock Balance", "Stock Aging", "Quarantine", "Ledger Check"]) await expect(link(page, name)).toBeVisible();
  await expect(link(page, "Stock Ledger")).toHaveCount(0);
  await page.screenshot({ path: "test-results/sidebar-stock.png" });
});

test("sidebar: no Manufacturing pages (removed 2026-12-24) but the stock list; the factory's masters in Master", async ({ page }) => {
  // A master's page opens the Master folder by itself
  await page.goto("/admin/machine");
  for (const name of ["Machines", "Process Master", "Tools", "Employees"]) await expect(link(page, name)).toBeVisible({ timeout: 30_000 });
  for (const name of ["Process Types", "Operation Standards"]) await expect(link(page, name)).toHaveCount(0);
  // The only manufacturing address left is the stock list's (kept for bookmarks)
  await expect(page.locator("a[href^=\"/admin/manufacturing/\"]:not([href=\"/admin/manufacturing/tracking\"])")).toHaveCount(0);
});
