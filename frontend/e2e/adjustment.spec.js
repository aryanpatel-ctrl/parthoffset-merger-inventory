/**
 * Correcting stock through the screens: a count finds 3 Kg less, the Stock Reconciliation is typed on the form (each
 * line adds or removes; increases and decreases on their own are Stock Entries since 0232), submitted
 * (auto-approved under the limit), posted from its page, then cancelled from its page; the stock row and the
 * ledger follow each step.
 */
import { test, expect, pillOf, noticeOf } from "./fixtures";

test("adjustment form → page: submit, post, cancel; the stock follows", async ({ page, api, seed }) => {
  const notice = noticeOf(page); const pill = pillOf(page);
  await seed.seedStock({ itemName: "Gum", quantity: 20, rate: 5, unit: "Kg", batchNumber: "G1" });

  await page.goto("/admin/inventory/stock-adjustment/new");
  // Purpose: Stock Reconciliation, the form's default
  await expect(page.getByRole("button", { name: "Stock Reconciliation" })).toBeVisible();
  await page.getByRole("button", { name: "Select reason" }).click();
  await page.getByRole("menuitem", { name: /Damaged/ }).click();
  await page.getByRole("textbox", { name: "Reason Description" }).fill("3 Kg dried out in the tin");
  await page.getByRole("button", { name: "Add Item" }).click();
  await page.getByRole("button", { name: "Select stock" }).click();
  await page.getByRole("menuitem", { name: /Gum/ }).click();
  const row = page.getByRole("row", { name: /Gum/ });
  await expect(row).toContainText("20");
  await row.getByRole("button", { name: /^(Add or remove|Add \+)$/ }).click();
  await page.getByRole("menuitem", { name: /^Remove/ }).click();
  await row.getByRole("spinbutton", { name: "Qty" }).fill("3");
  await expect(row).toContainText("17");
  await page.getByRole("button", { name: "Submit for Approval" }).click();

  // The page: approved at once (₹15 is under the limit), post it
  await expect(page).toHaveURL(/\/inventory\/stock-adjustment\/[0-9a-f]{24}$/);
  const id = page.url().split("/").pop();
  await expect(pill).toHaveText("Approved");
  await page.getByRole("button", { name: "Post to stock" }).click();
  await expect(pill).toHaveText("Posted");
  await expect(notice).toContainText(/Posted/);
  expect(await api.stock("Gum")).toMatchObject({ quantity: 17, rate: 5, value: 85 });
  await page.goto("/admin/manufacturing/tracking");
  await expect(page.getByRole("row", { name: /Gum.*17 Kg/ })).toBeVisible();

  // Cancelled from its page: the 3 come back
  await page.goto(`/admin/inventory/stock-adjustment/${id}`);
  await page.getByRole("button", { name: "Actions" }).click();
  await page.getByRole("menuitem", { name: "Cancel…" }).click();
  const dialog = page.getByRole("alertdialog");
  await dialog.getByRole("textbox").fill("Counted the wrong tin");
  await dialog.getByRole("button", { name: /Cancel (adjustment|document)/ }).click();
  await expect(pill).toHaveText("Cancelled");
  expect(await api.stock("Gum")).toMatchObject({ quantity: 20, value: 100 });
  const rec = await api.reconcile();
  expect(rec.mismatches || rec.data?.mismatches || []).toEqual([]);
});
