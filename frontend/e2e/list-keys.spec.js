/**
 * Keys on every list (owner 2026-12-22, Tally's speed): ↓ / ↑ move a highlighted row, Enter opens it, Ctrl+B makes a
 * new one. Not while typing in the search box. Shown on the MR list; every list on ListingLayout has the same keys.
 */
import { test, expect } from "./fixtures";

const day = (n) => new Date(Date.now() + n * 864e5).toLocaleDateString("en-CA", { timeZone: "Asia/Kolkata" });
const idOf = (d) => d.data?._id || d._id;

test("MR list: ↓ ↑ move the highlight, Enter opens the row, Ctrl+B a new MR; typing in the search box is left alone", async ({ page, api }) => {
  const tag = `Keys glue ${Date.now() % 100000}`;
  const ids = [];
  for (const n of [1, 2]) {
    const mr = await api.post("/inventory/material-requisition", {
      origin: "advance_purchase", purpose: { category: "safety_stock", text: "buffer" }, requestingDepartment: "production",
      requiredDate: day(10), items: [{ itemType: "other", itemName: `${tag} ${n}`, quantity: n, unit: "Kg" }],
    });
    ids.push(idOf(mr));
  }

  await page.goto("/admin/inventory/material-requisition");
  const rows = page.locator("tbody tr");
  await expect(rows.first()).toBeVisible({ timeout: 30_000 });
  const active = page.locator("tbody tr[data-active='true']");
  await expect(active).toHaveCount(0);

  // ↓ highlights the first row, ↓ again the second, ↑ back to the first
  await page.evaluate(() => document.activeElement?.blur());
  await page.keyboard.press("ArrowDown");
  await expect(rows.nth(0)).toHaveAttribute("data-active", "true");
  await page.keyboard.press("ArrowDown");
  await expect(rows.nth(1)).toHaveAttribute("data-active", "true");
  await expect(active).toHaveCount(1);
  await page.keyboard.press("ArrowUp");
  await expect(rows.nth(0)).toHaveAttribute("data-active", "true");

  // Typing in the search box: the arrows stay the box's own
  const search = page.getByPlaceholder(/Search/).first();
  await search.click();
  await page.keyboard.press("ArrowDown");
  await expect(rows.nth(0)).toHaveAttribute("data-active", "true");
  await search.blur();

  // Enter opens the highlighted row's MR page
  await page.keyboard.press("Enter");
  await expect(page).toHaveURL(/\/admin\/inventory\/material-requisition\/[0-9a-f]{24}$/, { timeout: 15_000 });

  // Back on the list, Ctrl+B opens a new MR
  await page.goto("/admin/inventory/material-requisition");
  await expect(rows.first()).toBeVisible({ timeout: 30_000 });
  await page.evaluate(() => document.activeElement?.blur());
  await page.keyboard.press("Control+b");
  await expect(page).toHaveURL(/\/admin\/inventory\/material-requisition\/new/, { timeout: 15_000 });
});
