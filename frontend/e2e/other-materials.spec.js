/**
 * Other Materials (feature 2 of the audit, owner 2026-11-06): film, packing and other bought items entered on purpose, not
 * only typed on an MR line. Every control of the screen is used: add with a purchase unit, search, type filter, change,
 * deactivate, Show inactive, activate, and a refusal shown.
 */
import { test, expect } from "./fixtures";

const dialog = (page) => page.getByRole("dialog");
const choose = async (page, testId, words) => {
  await page.getByTestId(testId).getByRole("button").click();
  await page.getByText(words, { exact: true }).last().click();
};

test("a film and a blank plate are added, found, changed and deactivated on the screen", async ({ page }) => {
  await page.goto("/admin/other-materials");

  await page.getByRole("button", { name: "Add material" }).click();
  await dialog(page).getByLabel("Name", { exact: true }).fill("BOPP Film 18 Micron");
  await choose(page, "buy-unit", "Roll");
  await dialog(page).getByLabel("Stock in one purchase unit").fill("25");
  // HSN and GST come from Master › GST HSN Code and the Taxes grid (report 2026-12-01): left empty here
  await dialog(page).getByRole("button", { name: "Save" }).click();
  const film = page.getByRole("row").filter({ hasText: "BOPP Film 18 Micron" });
  await expect(film).toContainText("1 Roll = 25 Kg");
  await expect(film).toContainText("FLM");

  await page.getByRole("button", { name: "Add material" }).click();
  await choose(page, "material-type", "Other");
  await dialog(page).getByLabel("Name", { exact: true }).fill("Blank CTP Plate");
  await choose(page, "stock-unit", "Nos");
  await dialog(page).getByRole("button", { name: "Save" }).click();
  const plate = page.getByRole("row").filter({ hasText: "Blank CTP Plate" });
  await expect(plate).toContainText("Nos");

  await page.getByLabel("Search materials").fill("BOPP");
  await expect(plate).toHaveCount(0);
  await expect(film).toHaveCount(1);
  const box = page.getByLabel("Search materials");
  await box.click();
  for (let i = 0; i < 4; i += 1) await page.keyboard.press("Backspace");
  await expect(box).toHaveValue("");
  await expect(plate).toHaveCount(1);
  await choose(page, "type-filter", "Other");
  await expect(film).toHaveCount(0);
  await expect(plate).toHaveCount(1);
  await choose(page, "type-filter", "All types");
  await expect(film).toHaveCount(1);

  await film.getByRole("button", { name: "Change" }).click();
  await choose(page, "inventory", "Floor Inventory");
  await dialog(page).getByRole("button", { name: "Save" }).click();
  await expect(film).toContainText("Floor");

  await film.getByRole("button", { name: "Deactivate" }).click();
  // Made inactive with a reason from Master › Reasons: Deactivate waits for it
  const ask = page.getByRole("alertdialog").filter({ hasText: "Deactivate BOPP Film 18 Micron" });
  await expect(ask.getByRole("button", { name: "Deactivate" })).toBeDisabled();
  await ask.getByRole("button", { name: "Select Reason" }).click();
  await page.getByRole("menuitem").first().click();
  await page.keyboard.press("Escape");
  await ask.getByRole("button", { name: "Deactivate" }).click();
  await expect(ask).toHaveCount(0);
  await expect(film).toHaveCount(0);
  await page.getByText("Show inactive").click();
  await expect(film).toContainText("Inactive");
  await film.getByRole("button", { name: "Activate" }).click();
  await expect(film).toContainText("Active");

  // A name missing: refused, and the reason shown
  await page.getByRole("button", { name: "Add material" }).click();
  await dialog(page).getByRole("button", { name: "Save" }).click();
  await expect(page.locator(".chakra-alert").filter({ hasText: "Not saved" }).first()).toBeVisible();
});
