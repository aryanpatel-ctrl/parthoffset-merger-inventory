/**
 * Planning Policy (owner 2026-11-06): how an item or a whole item type is planned and bought, from a date. A default for
 * a whole type, then a change that becomes a new version with the old one in the history.
 */
import { test, expect } from "./fixtures";

test("a default for all inks is saved, and a change is a new version with the old one kept", async ({ page }) => {
  await page.goto("/admin/planning-policy");

  await page.getByRole("button", { name: "Add policy" }).click();
  await page.locator("label").filter({ hasText: "Whole item type" }).click();
  await expect(page.getByLabel("Reorder point")).toHaveCount(0);
  await page.getByLabel("Pack multiple").fill("200");
  await page.getByLabel("Minimum order quantity").fill("50");
  await page.getByRole("button", { name: "Save" }).click();
  await expect(page.locator(".chakra-alert").filter({ hasText: "Planning policy saved" })).toBeVisible();

  const row = page.getByRole("row").filter({ hasText: "All Ink" });
  await expect(row).toHaveCount(1);
  await expect(row).toContainText("200");
  await expect(row).toContainText("In force");

  await row.getByRole("button", { name: "Change" }).click();
  await page.getByLabel("Pack multiple").fill("100");
  const later = new Date(Date.now() + 10 * 864e5).toLocaleDateString("en-CA", { timeZone: "Asia/Kolkata" });
  await page.getByLabel("Start date").fill(later);
  await page.getByRole("button", { name: "Save" }).click();
  await expect(page.locator(".chakra-alert").filter({ hasText: "Planning policy saved" }).first()).toBeVisible();

  await expect(page.getByRole("row").filter({ hasText: "All Ink" }).filter({ hasText: "Starts later" })).toContainText("100");
  await expect(page.getByRole("row").filter({ hasText: "All Ink" }).filter({ hasText: "In force" })).toContainText("200");

  // The search reaches the server: another word finds nothing, the type's name finds both rows
  await page.getByLabel("Search policies").fill("no such item");
  await expect(page.getByText("No policies here.")).toBeVisible();
  await page.getByLabel("Search policies").fill("ink");
  await expect(page.getByRole("row").filter({ hasText: "All Ink" })).toHaveCount(2);

  // Show history adds what was removed
  await page.getByRole("row").filter({ hasText: "Starts later" }).getByRole("button", { name: "Remove" }).click();
  await expect(page.getByRole("row").filter({ hasText: "Starts later" })).toHaveCount(0);
  await page.getByText("Show history").click();
  await expect(page.getByRole("row").filter({ hasText: "Removed" })).toHaveCount(1);
  if (process.env.PW_SHOT) await page.screenshot({ path: process.env.PW_SHOT, fullPage: true });
});

test("the policies download as Excel and the file loads back unchanged; a file that is not a workbook is refused", async ({ page, api }, info) => {
  await api.post("/inventory/planning-policies", { itemType: "ink", packMultiple: 200, effectiveFrom: new Date().toLocaleDateString("en-CA", { timeZone: "Asia/Kolkata" }) });
  await page.goto("/admin/planning-policy");
  await expect(page.getByRole("row").filter({ hasText: "All Ink" }).filter({ hasText: "In force" })).toContainText("200");

  const downloading = page.waitForEvent("download");
  await page.getByRole("button", { name: "Download Excel" }).click();
  const file = info.outputPath("policies.xlsx");
  await (await downloading).saveAs(file);

  await page.getByTestId("policy-file").setInputFiles(file);
  await expect(page.locator(".chakra-alert").filter({ hasText: " unchanged" })).toBeVisible();

  await page.getByTestId("policy-file").setInputFiles({ name: "wrong.xlsx", mimeType: "text/plain", buffer: Buffer.from("not a workbook") });
  await expect(page.locator(".chakra-alert").filter({ hasText: "not an Excel workbook" })).toBeVisible();
});

test("the existing Supplier Terms screen saves an item's terms to the real table", async ({ page, seed }) => {
  await seed.seedOrderMasters();
  await page.goto("/admin/inventory/supplier-terms");
  await page.getByRole("button", { name: "Add terms" }).click();
  await page.locator("select").first().selectOption({ index: 1 });
  // The item from the item master (owner 2026-11-21: never typed), its unit from the item's own
  await page.getByLabel("Type", { exact: true }).selectOption("ink");
  const item = page.getByLabel("Item", { exact: true });
  await expect(item.locator("option", { hasText: "Process Cyan" })).toHaveCount(1, { timeout: 30_000 });
  await item.selectOption({ label: "Process Cyan" });
  await page.locator("label").filter({ hasText: "MOQ" }).locator("..").locator("input").fill("400");
  await page.locator("label").filter({ hasText: "Pack size" }).locator("..").locator("input").fill("200");
  await page.getByRole("button", { name: "Save" }).click();
  await expect(page.locator(".chakra-alert").filter({ hasText: "Saved" }).first()).toBeVisible();
  await expect(page.getByRole("row").filter({ hasText: "Process Cyan" })).toContainText("200 Kg");
  await page.reload();
  await expect(page.getByRole("row").filter({ hasText: "Process Cyan" })).toContainText("400 Kg");

  // A change from a later date is a new version beside the one in force; removing it shows under Show history
  const later = new Date(Date.now() + 10 * 864e5).toLocaleDateString("en-CA", { timeZone: "Asia/Kolkata" });
  await page.getByRole("row").filter({ hasText: "Process Cyan" }).getByRole("button", { name: "Edit" }).click();
  await page.locator("label").filter({ hasText: "Pack size" }).locator("..").locator("input").fill("100");
  await page.getByLabel("Start date").fill(later);
  await page.getByRole("button", { name: "Save" }).click();
  const waiting = page.getByRole("row").filter({ hasText: "Starts later" });
  await expect(waiting).toContainText("100 Kg");
  await expect(page.getByRole("row").filter({ hasText: "In force" })).toContainText("200 Kg");
  await waiting.getByRole("button", { name: "Delete" }).click();
  await expect(waiting).toHaveCount(0);
  await page.getByText("Show history").click();
  await expect(page.getByRole("row").filter({ hasText: "Removed" })).toContainText("100 Kg");
});

test("Min-Max, lot sizing and review are saved and shown; what they need is refused and said", async ({ page, api }) => {
  await api.post("/inventory/planning-policies", { itemType: "ink", packMultiple: 20, effectiveFrom: new Date().toLocaleDateString("en-CA", { timeZone: "Asia/Kolkata" }) });
  await page.goto("/admin/planning-policy");
  const row = page.getByRole("row").filter({ hasText: "All Ink" });
  await row.getByRole("button", { name: "Change" }).click();

  // A whole type has no Max box: one figure can't fit every item
  await expect(page.getByLabel("Max", { exact: true })).toHaveCount(0);
  await page.getByTestId("lot-sizing").getByRole("button").click();
  await page.getByText("Min-Max (fill to the Max)", { exact: true }).click();
  await page.getByTestId("review-method").getByRole("button").click();
  await page.getByText("Periodic", { exact: true }).last().click();

  // Periodic with no days: refused, and the reason shown
  await page.getByRole("button", { name: "Save" }).click();
  await expect(page.locator(".chakra-alert").filter({ hasText: "needs its period" }).first()).toBeVisible();

  await page.getByLabel("Review every").fill("7");
  await page.getByRole("button", { name: "Save" }).click();
  await expect(page.locator(".chakra-alert").filter({ hasText: "Planning policy saved" }).first()).toBeVisible();
  await expect(row).toContainText("Min-Max");
  await expect(row).toContainText("Every 7 days");
});
