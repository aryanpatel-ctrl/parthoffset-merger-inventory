/**
 * Material Rules (phase 2, spec section 1): every control used in a real browser: add, the option picker by the operation's
 * kind, refusals in the server's words, change of a draft, change of an approved rule as a new draft beside the rule in
 * force, approve, deactivate, activate, operation filter, search, Show history, Download Excel; a read-only user and one
 * who may not approve see only what they hold.
 */
import { test, expect } from "./fixtures";

const said = (page, words) => expect(page.locator(".chakra-alert").filter({ hasText: words }).first()).toBeVisible();
const dialog = (page) => page.getByRole("dialog");
const menuItem = (page, words) => page.locator(".chakra-menu__menuitem:visible").filter({ hasText: words });
const open = (page, testId) => page.getByTestId(testId).getByRole("button").click();
const pick = async (page, testId, words) => {
  await open(page, testId);
  await menuItem(page, words).first().click();
};
const pickItem = async (page, words) => {
  await open(page, "rule-item");
  await page.getByPlaceholder("Search...").last().fill(words);
  await menuItem(page, words).first().click();
};
const clear = async (box) => {
  await box.click();
  await box.selectText();
  await box.press("Backspace");
  await expect(box).toHaveValue("");
};
const save = (page) => dialog(page).getByRole("button", { name: "Save" }).click();
const today = () => new Date().toLocaleDateString("en-CA", { timeZone: "Asia/Kolkata" });
const inDays = (n) => new Date(Date.now() + n * 864e5).toLocaleDateString("en-CA", { timeZone: "Asia/Kolkata" });

test("a rule is added: the option follows the operation, refusals are said, a draft changes where it stands and is approved", async ({ page, seed }) => {
  await seed.seedOrderMasters();
  await page.goto("/admin/material-rules");
  await expect(page.getByText("No material rules here.")).toBeVisible();

  await page.getByRole("button", { name: "Add rule" }).click();
  await expect(dialog(page).getByText("No job reads it until it is approved")).toBeVisible();

  // No basis: asked here, in plain words; then the server's own refusals, one by one
  await save(page);
  await said(page, "Choose what the quantity is per");
  await pick(page, "rule-basis", "per plate");
  await save(page);
  await said(page, "operation");

  // The option picker: hidden for an operation with no options, its own kind's only for the others
  await pick(page, "rule-operation", "Printing");
  await expect(page.getByTestId("rule-option")).toHaveCount(0);
  await pick(page, "rule-operation", "Pasting");
  await open(page, "rule-option");
  await expect(menuItem(page, "Side+Bottom")).toBeVisible();
  await expect(menuItem(page, "Gloss Thermal")).toHaveCount(0);
  await page.keyboard.press("Escape");
  await pick(page, "rule-operation", "Lamination");
  await open(page, "rule-option");
  await expect(menuItem(page, "Gloss Thermal")).toBeVisible();
  await expect(menuItem(page, "Side+Bottom")).toHaveCount(0);
  await menuItem(page, "Gloss Thermal").click();

  // The item's own unit comes in; the rest refused until it is right
  await pickItem(page, "Process Cyan");
  await expect(dialog(page).getByLabel("Unit")).toHaveValue("Kg");
  await save(page);
  await said(page, "makes no plates");
  await pick(page, "rule-basis", "per printing sheet");
  await save(page);
  await said(page, "The quantity per basis is a number above 0");
  await dialog(page).getByLabel("Quantity", { exact: true }).fill("0.25");
  await dialog(page).getByLabel("Waste %").fill("101");
  await save(page);
  await said(page, "The waste allowance is a percent from 0 to 100");
  await dialog(page).getByLabel("Waste %").fill("5");
  await clear(dialog(page).getByLabel("Unit"));
  await dialog(page).getByLabel("Unit").fill("Sheets");
  await save(page);
  await said(page, "is not one of Process Cyan's units");
  await clear(dialog(page).getByLabel("Unit"));
  await dialog(page).getByLabel("Unit").fill("Kg");
  await dialog(page).getByLabel("Notes").fill("First rate");
  await save(page);
  await said(page, "Material rule saved");

  const row = page.getByRole("row").filter({ hasText: "Process Cyan" });
  await expect(row).toContainText("Lamination");
  await expect(row).toContainText("Gloss Thermal");
  await expect(row).toContainText("0.25 Kg");
  await expect(row).toContainText("per printing sheet");
  await expect(row).toContainText("5%");
  await expect(row).toContainText(today());
  const state = row.getByText("Draft", { exact: true });
  await expect(state).toBeVisible();
  await expect(state).toHaveCSS("background-color", "rgb(254, 252, 191)");

  // The same subject again: refused
  await page.getByRole("button", { name: "Add rule" }).click();
  await pick(page, "rule-operation", "Lamination");
  await pick(page, "rule-option", "Gloss Thermal");
  await pickItem(page, "Process Cyan");
  await pick(page, "rule-basis", "per piece");
  await dialog(page).getByLabel("Quantity", { exact: true }).fill("1");
  await save(page);
  await said(page, "already has an active rule for that material");
  await dialog(page).getByRole("button", { name: "Close" }).click();

  // A draft changes where it stands: still one row
  await row.getByRole("button", { name: "Change" }).click();
  await expect(dialog(page).getByText("No job reads it until it is approved")).toBeVisible();
  await expect(page.getByTestId("rule-operation")).toHaveCount(0);
  await dialog(page).getByLabel("Quantity", { exact: true }).fill("0.3");
  await save(page);
  await said(page, "Material rule saved");
  await expect(row).toHaveCount(1);
  await expect(row).toContainText("0.3 Kg");

  await row.getByRole("button", { name: "Approve" }).click();
  await said(page, "Process Cyan: rule approved");
  await expect(row.getByText("Approved", { exact: true })).toBeVisible();
  await expect(row.getByText("Approved", { exact: true })).toHaveCSS("background-color", "rgb(198, 246, 213)");
  await expect(row.getByRole("button", { name: "Approve" })).toHaveCount(0);
});

test("changing an approved rule saves a new draft, the rule in force runs until that is approved, and the old one goes to the history", async ({ page, api, seed }) => {
  await seed.seedOrderMasters();
  const { items } = await api.get("/inventory/material-rules/options");
  const ink = items.find((i) => i.name === "Process Black");
  const made = await api.post("/inventory/material-rules", { operation: "printing", itemId: ink._id, basis: "per_sheet", quantity: 2, effectiveFrom: today() });
  await api.post(`/inventory/material-rules/${made._id}/approve`, {});

  await page.goto("/admin/material-rules");
  const rows = page.getByRole("row").filter({ hasText: "Process Black" });
  await expect(rows).toHaveCount(1);
  await rows.getByRole("button", { name: "Change" }).click();
  await expect(dialog(page).getByText("Changing its figures saves a new draft: this rule keeps running until that draft is approved")).toBeVisible();

  // Only the notes: on this rule, no draft
  await dialog(page).getByLabel("Notes").fill("Checked by the press room");
  await save(page);
  await said(page, "Material rule saved");
  await expect(rows).toHaveCount(1);

  // The figures: a new draft, from a later date, both rows shown
  await rows.getByRole("button", { name: "Change" }).click();
  await dialog(page).getByLabel("Quantity", { exact: true }).fill("3");
  await dialog(page).getByLabel("Start date").fill(inDays(10));
  await save(page);
  await said(page, "Saved as a new draft. The rule in force keeps running until it is approved");
  await expect(rows).toHaveCount(2);
  const draft = rows.filter({ has: page.getByText("Draft", { exact: true }) });
  const inForce = rows.filter({ has: page.getByText("Approved", { exact: true }) });
  await expect(draft).toContainText("3 Kg");
  await expect(draft).toContainText(inDays(10));
  await expect(inForce).toContainText("2 Kg");
  await expect(inForce).toContainText(today());
  await expect(inForce.locator("td").nth(7)).toHaveText("");

  // The draft approved closes the rule in force the day before it starts
  await draft.getByRole("button", { name: "Approve" }).click();
  await said(page, "Process Black: rule approved");
  await expect(rows.filter({ hasText: "3 Kg" }).getByText("Approved", { exact: true })).toBeVisible();
  await expect(rows.filter({ hasText: "2 Kg" })).toContainText(inDays(9));

  // Changed again and approved the same day it starts: the new rule takes the old one's place, the old one only in the history
  await rows.filter({ hasText: "3 Kg" }).getByRole("button", { name: "Change" }).click();
  await dialog(page).getByLabel("Quantity", { exact: true }).fill("4");
  await save(page);
  await said(page, "Saved as a new draft");
  await expect(rows.filter({ hasText: "4 Kg" }).getByText("Draft", { exact: true })).toBeVisible();
  await rows.filter({ hasText: "4 Kg" }).getByRole("button", { name: "Approve" }).click();
  await said(page, "Process Black: rule approved");
  await expect(rows.filter({ hasText: "3 Kg" })).toHaveCount(0);
  await page.getByText("Show history").click();
  await expect(rows.filter({ hasText: "3 Kg" })).toContainText("Inactive");
});

test("filter, search, deactivate, Show history, activate and Excel; a second rule blocks activation and that is said", async ({ page, api, seed }, info) => {
  await seed.seedOrderMasters();
  const { items } = await api.get("/inventory/material-rules/options");
  const id = (name) => items.find((i) => i.name === name)._id;
  await api.post("/inventory/material-rules", { operation: "printing", itemId: id("Process Cyan"), basis: "per_impression", quantity: 1 });
  await api.post("/inventory/material-rules", { operation: "packing", itemId: id("Process Magenta"), basis: "fixed_setup", quantity: 2 });
  await page.goto("/admin/material-rules");
  const cyan = page.getByRole("row").filter({ hasText: "Process Cyan" });
  const magenta = page.getByRole("row").filter({ hasText: "Process Magenta" });
  await expect(cyan).toContainText("per impression");
  await expect(magenta).toContainText("per job (fixed setup)");

  await pick(page, "operation-filter", "Packing");
  await expect(cyan).toHaveCount(0);
  await expect(magenta).toHaveCount(1);
  await open(page, "operation-filter");
  await menuItem(page, "All operations").click();
  await expect(cyan).toHaveCount(1);

  const box = page.getByLabel("Search rules");
  await box.fill("no such material");
  await expect(page.getByText("No material rules here.")).toBeVisible();
  await clear(box);
  await box.fill("Magenta");
  await expect(cyan).toHaveCount(0);
  await expect(magenta).toHaveCount(1);
  await clear(box);
  await expect(cyan).toHaveCount(1);

  const downloading = page.waitForEvent("download");
  await page.getByRole("button", { name: "Download Excel" }).click();
  const file = await downloading;
  expect(file.suggestedFilename()).toBe("MaterialRules.xlsx");
  await file.saveAs(info.outputPath("rules.xlsx"));

  await cyan.getByRole("button", { name: "Deactivate" }).click();
  await said(page, "Process Cyan: rule is inactive");
  await expect(cyan).toHaveCount(0);
  await page.getByText("Show history").click();
  await expect(cyan).toContainText("Inactive");
  await expect(cyan.getByRole("button", { name: "Change" })).toHaveCount(0);

  // While it is inactive another rule takes its place: activating it is refused, in the server's words
  await page.getByRole("button", { name: "Add rule" }).click();
  await pick(page, "rule-operation", "Printing");
  await pickItem(page, "Process Cyan");
  await pick(page, "rule-basis", "per piece");
  await dialog(page).getByLabel("Quantity", { exact: true }).fill("9");
  await save(page);
  await said(page, "Material rule saved");
  await expect(dialog(page)).toHaveCount(0);
  await cyan.filter({ hasText: "Inactive" }).getByRole("button", { name: "Activate" }).click();
  await said(page, "already has an active rule for that material");
  await cyan.filter({ hasText: "per piece" }).getByRole("button", { name: "Deactivate" }).click();
  await said(page, "Process Cyan: rule is inactive");
  await cyan.filter({ hasText: "per impression" }).getByRole("button", { name: "Activate" }).click();
  await said(page, "Process Cyan: rule is active");
  await expect(cyan.filter({ hasText: "per impression" }).getByText("Inactive")).toHaveCount(0);
  await expect(cyan.filter({ hasText: "per impression" }).getByRole("button", { name: "Change" })).toBeVisible();
});

test("materialRule_read alone sees the rules and changes nothing; update without approve has no Approve; the menu is under Master", async ({ page, api, seed, pageAs }) => {
  await seed.seedOrderMasters();
  const { items } = await api.get("/inventory/material-rules/options");
  await api.post("/inventory/material-rules", { operation: "printing", itemId: items.find((i) => i.name === "Process Cyan")._id, basis: "per_sheet", quantity: 1 });

  await page.goto("/admin/dashboard");
  await page.getByRole("button", { name: "Master", exact: true }).first().click();
  await page.getByRole("link", { name: "Material Rules", exact: true }).click();
  await expect(page).toHaveURL(/\/admin\/material-rules$/);

  const reader = await seed.createUser({ name: "Rule Reader", permissions: ["materialRule_read"] });
  const seen = await pageAs(reader.token);
  await seen.goto("/admin/material-rules");
  const row = seen.getByRole("row").filter({ hasText: "Process Cyan" });
  await expect(row).toContainText("Draft");
  await expect(seen.getByRole("button", { name: "Download Excel" })).toBeVisible();
  for (const name of ["Add rule", "Change", "Approve", "Deactivate", "Activate"]) await expect(seen.getByRole("button", { name })).toHaveCount(0);

  const changer = await seed.createUser({ name: "Rule Changer", permissions: ["materialRule_read", "materialRule_update"] });
  const other = await pageAs(changer.token);
  await other.goto("/admin/material-rules");
  await expect(other.getByRole("row").filter({ hasText: "Process Cyan" }).getByRole("button", { name: "Change" })).toBeVisible();
  await expect(other.getByRole("button", { name: "Add rule" })).toHaveCount(0);
  await expect(other.getByRole("button", { name: "Approve" })).toHaveCount(0);
});

test("a rate per 1,000 is saved and said in words; a per plate rate has no such choice", async ({ page, seed }) => {
  await seed.seedOrderMasters();
  await page.goto("/admin/material-rules");
  await page.getByRole("button", { name: "Add rule" }).click();
  await pick(page, "rule-operation", "Pasting");
  await pickItem(page, "Process");
  await pick(page, "rule-basis", "per piece");
  await pick(page, "rule-per", "Each 1,000");
  await dialog(page).getByLabel("Quantity", { exact: true }).fill("2.5");
  await save(page);
  await said(page, "saved");
  await expect(page.getByRole("row").filter({ hasText: "for each 1,000" })).toHaveCount(1);

  await page.getByRole("button", { name: "Add rule" }).click();
  await pick(page, "rule-operation", "Printing");
  await pick(page, "rule-basis", "per plate");
  await expect(page.getByTestId("rule-per")).toHaveCount(0);
});
