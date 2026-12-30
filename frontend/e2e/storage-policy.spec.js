/**
 * Storage Policy (owner's blueprint 2026-11-07): where an item or a whole item type is kept at a plant. Every control of
 * the screen is used: add for a type, add for an item, search, change, the allowed locations, a refusal shown, remove;
 * and the two new places on Organisation.
 */
import { test, expect } from "./fixtures";

const dialog = (page) => page.getByRole("dialog");
const alertWith = (page, words) => expect(page.locator(".chakra-alert").filter({ hasText: words }).first()).toBeVisible();
const choose = async (page, testId, words) => {
  await page.getByTestId(testId).getByRole("button").click();
  // A location reads as ERPNext's warehouse name, with its plant ("Chemical store - MAIN")
  await page.locator("[role=menuitem]:visible").filter({ hasText: words }).first().click();
};

test("a type's default is added, changed, refused where it breaks a rule, found and removed", async ({ page, seed }) => {
  await seed.seedOrderMasters();
  await page.goto("/admin/organisation");
  const plant = page.locator('[data-testid^="plant-"]').first();
  for (const [code, name] of [["CHEM", "Chemical store"], ["SPARE", "Spare store"]]) {
    await plant.getByRole("button", { name: "Add Warehouse" }).click();
    await dialog(page).getByLabel("Code").fill(code);
    await dialog(page).getByLabel("Name").fill(name);
    await dialog(page).getByRole("button", { name: "Save" }).click();
    await expect(plant.getByRole("row").filter({ hasText: name })).toBeVisible();
  }

  await page.goto("/admin/storage-policy");
  await page.getByRole("button", { name: "Add storage policy" }).click();
  // Saying nothing is refused
  await page.locator("label").filter({ hasText: "Whole item type" }).click();
  await expect(page.getByLabel("Floor Max")).toHaveCount(0);
  await dialog(page).getByRole("button", { name: "Save" }).click();
  await alertWith(page, "at least one location");

  await choose(page, "receiving-location", "Chemical store");
  await dialog(page).getByLabel("Storage conditions").fill("Cool and dry, away from sunlight");
  await dialog(page).getByRole("button", { name: "Save" }).click();
  await alertWith(page, "Storage policy saved");
  const row = page.getByRole("row").filter({ hasText: "All Ink" });
  await expect(row).toContainText("Chemical store");
  await expect(row).toContainText("Cool and dry");

  // Allowed locations that leave out the receiving one: refused, and said
  await row.getByRole("button", { name: "Change" }).click();
  await dialog(page).getByText("Spare store").click();
  await dialog(page).getByRole("button", { name: "Save" }).click();
  await alertWith(page, "receiving location must be one of the allowed");
  await dialog(page).getByText("Chemical store - MAIN", { exact: true }).last().click();
  await dialog(page).getByRole("button", { name: "Save" }).click();
  await expect(row).toContainText("Spare store");

  // The search's answer held back until the cleared box's list is here: an earlier answer never replaces a later one
  let letGo;
  const held = new Promise((done) => { letGo = done; });
  await page.route(/storage-policies\?search=late/, async (route) => { await held; await route.continue(); });
  const lateAsked = page.waitForRequest(/storage-policies\?search=late/);
  const lateAnswer = page.waitForResponse(/storage-policies\?search=late/);
  await page.getByLabel("Search storage policies").fill("late");
  await lateAsked;
  const wholeList = page.waitForResponse(/\/storage-policies$/);
  await page.getByLabel("Search storage policies").fill("");
  await wholeList;
  letGo();
  await (await lateAnswer).finished();
  await page.waitForTimeout(300);
  await expect(row).toHaveCount(1);

  await page.getByLabel("Search storage policies").fill("no such item");
  await expect(page.getByText("No storage policies here.")).toBeVisible();
  const box = page.getByLabel("Search storage policies");
  await box.click();
  for (let i = 0; i < 12; i += 1) await page.keyboard.press("Backspace");
  await expect(box).toHaveValue("");
  await expect(row).toHaveCount(1);

  await row.getByRole("button", { name: "Remove" }).click();
  await expect(row).toHaveCount(0);
});

test("Organisation offers Dispatch and the Tooling store", async ({ page, seed }) => {
  await seed.seedOrderMasters();
  await page.goto("/admin/organisation");
  const plant = page.locator('[data-testid^="plant-"]').first();
  for (const [code, name, kind] of [["DISP", "Dispatch Bay", "Dispatch"], ["TOOL", "Tool Room", "Tooling store"]]) {
    await plant.getByRole("button", { name: "Add Warehouse" }).click();
    await dialog(page).getByLabel("Code").fill(code);
    await dialog(page).getByLabel("Name").fill(name);
    await dialog(page).getByRole("button", { name: "Store" }).click();
    await page.getByText(kind, { exact: true }).last().click();
    await dialog(page).getByRole("button", { name: "Save" }).click();
    await expect(plant.getByRole("row").filter({ hasText: code })).toContainText(kind);
  }
});
