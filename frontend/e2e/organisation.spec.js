/**
 * Organisation and Shifts (feature 1 of the audit, owner 2026-11-06): every control of both screens used in a real browser:
 * edit the company, add and change a plant, add, change, deactivate and activate a location, a refusal shown, add and
 * change a shift, deactivate it, see it under the Inactive tab, and activate it.
 */
import { test, expect, deactivate } from "./fixtures";

const saved = (page, words) => expect(page.locator(".chakra-alert").filter({ hasText: words }).first()).toBeVisible();
const dialog = (page) => page.getByRole("dialog");

test("Organisation: company, plant and location edited on the screen; deactivating with no reason is refused and said", async ({ page, seed }) => {
  await seed.seedOrderMasters();
  await page.goto("/admin/organisation");

  await page.getByRole("button", { name: "Change company" }).first().click();
  await dialog(page).getByLabel("Legal name").fill("Parth Offset Test Pvt Ltd");
  await dialog(page).getByRole("button", { name: "Save" }).click();
  await saved(page, "Organisation saved");
  await expect(page.getByTestId("company").first()).toContainText("Parth Offset Test Pvt Ltd");

  await page.getByRole("button", { name: "Add plant" }).first().click();
  await dialog(page).getByLabel("Code").fill("e2e1");
  await dialog(page).getByLabel("Name").fill("Vapi Works");
  await dialog(page).getByRole("button", { name: "Save" }).click();
  const plant = page.getByTestId("plant-E2E1");
  await expect(plant).toContainText("Vapi Works");

  // ERPNext's word: a plant's places are Warehouses, their kind its Warehouse Type
  await plant.getByRole("button", { name: "Add Warehouse" }).click();
  await dialog(page).getByLabel("Code").fill("FG1");
  await dialog(page).getByLabel("Name").fill("Finished goods store");
  await dialog(page).getByRole("button", { name: "Store" }).click();
  await page.getByText("Finished goods", { exact: true }).click();
  await dialog(page).getByRole("button", { name: "Save" }).click();
  const place = plant.getByRole("row").filter({ hasText: "FG1" });
  await expect(place).toContainText("Finished goods");

  await place.getByRole("button", { name: "Change" }).click();
  await expect(dialog(page).getByLabel("Code")).toHaveCount(0);
  await dialog(page).getByLabel("Name").fill("FG Store");
  await dialog(page).getByRole("button", { name: "Save" }).click();
  await expect(plant.getByRole("row").filter({ hasText: "FG Store" })).toBeVisible();

  await plant.getByRole("row").filter({ hasText: "FG1" }).getByRole("button", { name: "Deactivate" }).click();
  await dialog(page).getByLabel("Reason").fill("Not opened yet");
  await dialog(page).getByRole("button", { name: "Save" }).click();
  await expect(plant.getByRole("row").filter({ hasText: "FG1" })).toContainText("Inactive");
  await plant.getByRole("row").filter({ hasText: "FG1" }).getByRole("button", { name: "Activate" }).click();
  await expect(plant.getByRole("row").filter({ hasText: "FG1" })).toContainText("Active");

  // No reason: refused, and the refusal is shown
  await plant.getByRole("row").filter({ hasText: "FG1" }).getByRole("button", { name: "Deactivate" }).click();
  await dialog(page).getByRole("button", { name: "Save" }).click();
  await saved(page, "Give a reason");
});

test("Shifts: added, changed, deactivated, seen under Inactive, activated", async ({ page }) => {
  // The Job Sheet Preparation list (owner 2026-11-17): Create, the row's Actions ⋮ › Edit, the All / Active / Inactive tabs
  const modal = page.locator(".chakra-modal__content");
  const tab = (name) => page.getByTestId("shifts-tabs").getByRole("button", { name, exact: true }).click();
  await page.goto("/admin/shifts");
  await page.getByRole("button", { name: "Create" }).click();
  await expect(modal.getByText("Add shift")).toBeVisible();
  await modal.getByLabel("Name").fill("General");
  await modal.getByLabel("Starts").fill("09:00");
  await modal.getByLabel("Ends").fill("18:00");
  await modal.getByRole("button", { name: "Save" }).click();
  const row = page.getByRole("row").filter({ hasText: "General" });
  await expect(row).toContainText("09:00");

  await row.getByRole("button", { name: "Actions" }).click();
  await page.locator(".chakra-popover__content:visible").getByRole("button", { name: "Edit", exact: true }).click();
  await modal.getByLabel("Ends").fill("17:30");
  await modal.getByRole("button", { name: "Save" }).click();
  await expect(row).toContainText("17:30");

  await deactivate(page, row.getByRole("button", { name: "Deactivate" }));
  await saved(page, "General is inactive");
  await expect(row).toHaveCount(0);
  await tab("Inactive");
  await expect(row.locator('[data-status="inactive"]')).toHaveText("Inactive");
  await row.getByRole("button", { name: "Activate" }).click();
  await saved(page, "General is active");
  await expect(row).toHaveCount(0);
  await tab("Active");
  await expect(row.locator('[data-status="active"]')).toHaveText("Active");
});
