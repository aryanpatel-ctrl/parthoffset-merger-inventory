/**
 * The Low stock list on the one MR page (owner 2026-11-11): what is bought for stock, not for a job. An item at its
 * reorder level is listed with what to buy; ticked, Create MR for stock makes one draft MR for stock with it and opens
 * it, to be checked and submitted.
 */
import { test, expect } from "./fixtures";

test("an item at its reorder level is on the MR page's Low stock list; Create MR for stock makes its draft MR", async ({ page, api, seed }) => {
  const name = `Low gum ${Date.now() % 100000}`;
  await seed.seedStock({ itemName: name, quantity: 4, rate: 5, unit: "Kg", batchNumber: "LG1" });
  await api.post("/inventory/reorder/rules", { itemType: "other", itemName: name, unit: "Kg", reorderLevel: 10, reorderQty: 25, leadTimeDays: 7 });

  await page.goto("/admin/inventory/material-requisition");
  await page.getByTestId("open-low-stock").click();
  await expect(page).toHaveURL(/view=low/);
  const list = page.getByTestId("low-stock");
  const row = list.locator("tbody tr").filter({ hasText: name }).first();
  await expect(row).toBeVisible({ timeout: 30_000 });
  await expect(row).toContainText("At reorder level");
  await expect(list.getByRole("button", { name: /^Create MR for stock/ })).toBeDisabled();
  await row.getByRole("checkbox").check({ force: true });
  const buy = row.getByRole("spinbutton", { name: `Buy ${name}` });
  await expect(buy).not.toHaveValue("");
  await buy.fill("30");
  await list.getByRole("button", { name: "Create MR for stock (1)" }).click();
  const dialog = page.getByRole("dialog");
  await dialog.getByRole("button", { name: "Select Department" }).click();
  await page.getByText("Printing", { exact: true }).last().click();
  await dialog.getByRole("button", { name: "Make the MR" }).click();

  await expect(page).toHaveURL(/\/inventory\/material-requisition\/[0-9a-f]{24}$/, { timeout: 30_000 });
  const mr = await api.get(`/inventory/material-requisition/${page.url().split("/").pop()}`);
  expect(mr).toMatchObject({ mrStatus: "draft", origin: "advance_purchase", purpose: { category: "reorder_level" } });
  expect(mr.requisitionNo).toMatch(/^MR-/);
  expect(mr.items[0]).toMatchObject({ itemName: name, quantity: 30, unit: "Kg" });

  // Back on the list: asked on that MR, it is low no more (4 in stock + 30 asked is above its level), so never bought twice
  await page.goto("/admin/inventory/material-requisition?view=low");
  await expect(page.getByTestId("low-stock")).toBeVisible({ timeout: 30_000 });
  await expect(page.getByTestId("low-stock").getByText("Loading…")).toHaveCount(0, { timeout: 30_000 });
  await expect(page.getByTestId("low-stock").locator("tbody tr").filter({ hasText: name })).toHaveCount(0);
});
