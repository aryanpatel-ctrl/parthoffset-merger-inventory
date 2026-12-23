/**
 * Approval Rules and Routings (feature 2 of the audit, owner 2026-11-07): every control of both screens used in a real
 * browser: a rule added with both lists, changed, deactivated, seen with Show inactive, activated, refusals shown; the
 * standard routing shown, a category's and a product's routing added, changed, reordered, deactivated and activated,
 * routingStepsOf's refusals shown. Routings is the Job Sheet Preparation list (owner 2026-11-17): Create, each row's Actions ⋮
 * (View, Edit), Deactivate / Activate beside it, the All / Active / Inactive tabs, and the standard routing as a row only viewed.
 */
import { test, expect, deactivate } from "./fixtures";

const said = (page, words) => expect(page.locator(".chakra-alert").filter({ hasText: words }).first()).toBeVisible();
// The form (a modal): a list row's Actions menu is a popover, also a dialog
const dialog = (page) => page.locator(".chakra-modal__content");
const save = (page) => dialog(page).getByRole("button", { name: "Save" }).click();
const option = (page, words) => page.locator('[role="menu"]:visible').getByText(words, { exact: true });
// Opened again if the menu closed under it: a form just opened (Routings' Create reads the standard routings first)
// takes the focus as it settles, which closes a menu opened in that moment
const pick = async (page, opener, words) => {
  await expect(async () => {
    if (!(await option(page, words).isVisible())) await dialog(page).getByRole("button", { name: opener }).click();
    await option(page, words).click({ timeout: 2000 });
  }).toPass({ timeout: 15_000 });
};
const clear = async (box) => {
  await box.click();
  await box.selectText();
  await box.press("Backspace");
  await expect(box).toHaveValue("");
};
const pickRight = async (page, step, right) => {
  await dialog(page).getByTestId(`step-${step}`).getByRole("button", { name: /right|Inventory:/ }).click();
  await page.getByPlaceholder(/search/i).last().fill(right);
  await page.getByText(right, { exact: false }).last().click();
};

/** A list row's Actions ⋮: its menu */
const menu = async (page, row) => {
  await row.getByRole("button", { name: "Actions" }).click();
  return page.locator(".chakra-popover__content:visible");
};
const edit = async (page, row) => (await menu(page, row)).getByRole("button", { name: "Edit", exact: true }).click();
const tab = (page, name) => page.getByTestId("routings-tabs").getByRole("button", { name, exact: true }).click();
const statusOf = (row, status) => row.locator(`[data-status="${status}"]`);

test("Approval Rules: added from the real lists, refusals said, changed, deactivated, seen with Show inactive, activated", async ({ page }) => {
  await page.goto("/admin/approval-rules");
  // The browser tests' own seeded rule (scripts/e2e-s2/seed.mjs): shown as it is; out of the way, the list says it is empty
  const seeded = page.getByRole("row").filter({ hasText: "No approval up to 10000" });
  await expect(seeded).toContainText("Below ₹10,000.01");
  await expect(seeded).toContainText("None: approved at once");
  await seeded.getByRole("button", { name: "Deactivate" }).click();
  await expect(page.getByText("No approval rules here")).toBeVisible();

  await page.getByRole("button", { name: "Add rule" }).click();
  await save(page);
  await said(page, "Choose the document type");

  await pick(page, "Choose the document", "Stock Reconciliation");
  await expect(dialog(page).getByText("With no rule, this document takes: Approve.")).toBeVisible();
  await dialog(page).getByLabel("Name").fill("Large adjustments");
  await dialog(page).getByLabel("Amount from").fill("5000");
  await dialog(page).getByLabel("Below").fill("1000");
  await dialog(page).getByLabel("Step 1 label").fill("Store head");
  await pickRight(page, 1, "Approve Stock Reconciliations");
  await save(page);
  await said(page, "The band's upper amount must be above its lower amount");

  await clear(dialog(page).getByLabel("Below"));

  // Two steps, moved and one removed
  await dialog(page).getByRole("button", { name: "Add step" }).click();
  await dialog(page).getByLabel("Step 2 label").fill("Plant head");
  await pickRight(page, 2, "Post approved Stock Reconciliations");
  await dialog(page).getByTestId("step-2").getByRole("button", { name: "Up" }).click();
  await expect(dialog(page).getByLabel("Step 1 label")).toHaveValue("Plant head");
  await dialog(page).getByTestId("step-1").getByRole("button", { name: "Down" }).click();
  await expect(dialog(page).getByLabel("Step 1 label")).toHaveValue("Store head");
  await dialog(page).getByRole("button", { name: "Add step" }).click();
  await dialog(page).getByTestId("step-3").getByRole("button", { name: "Remove" }).click();
  await expect(dialog(page).getByLabel("Step 3 label")).toHaveCount(0);

  // The scope from the lists
  await pick(page, "All companies", "Test Company Pvt Ltd");
  await pick(page, "All plants", "Main Plant");
  await save(page);
  await said(page, "Rule Large adjustments saved");

  const row = page.getByRole("row").filter({ hasText: "Large adjustments" });
  await expect(row).toContainText("Stock Reconciliation");
  await expect(row).toContainText("Main Plant");
  await expect(row).toContainText("₹5,000 and above");
  await expect(row).toContainText("1. Store head: Approve Stock Reconciliations");
  await expect(row).toContainText("2. Plant head: Post approved Stock Reconciliations");

  await row.getByRole("button", { name: "Change" }).click();
  await expect(dialog(page).getByRole("button", { name: "Stock Reconciliation", exact: true })).toBeDisabled();
  await dialog(page).getByLabel("Below").fill("20000");
  await dialog(page).getByLabel("Name").fill("Mid adjustments");
  await dialog(page).getByTestId("step-2").getByRole("button", { name: "Remove" }).click();
  await save(page);
  const changed = page.getByRole("row").filter({ hasText: "Mid adjustments" });
  await expect(changed).toContainText("₹5,000 to below ₹20,000");
  await expect(changed).not.toContainText("Plant head");

  await deactivate(page, changed.getByRole("button", { name: "Deactivate" }));
  await expect(changed).toHaveCount(0);
  await page.getByText("Show inactive").click();
  await expect(changed).toContainText("Inactive");
  await changed.getByRole("button", { name: "Activate" }).click();
  await expect(changed.getByText("Active", { exact: true })).toBeVisible();

  // No steps and no upper amount: refused and said; the rule stays as it was
  await changed.getByRole("button", { name: "Change" }).click();
  await dialog(page).getByTestId("step-1").getByRole("button", { name: "Remove" }).click();
  await clear(dialog(page).getByLabel("Below"));
  await save(page);
  await said(page, "An approval rule needs 1 to 10 steps");
});

test("Routings: the standard routing shown, a category's and a product's added, changed, reordered, deactivated, activated, step rules said", async ({ page, seed, api }) => {
  await seed.seedOrderMasters();
  await api.put("/process-master/packing", { machineIds: [], jobWorkerIds: [], normallyAt: { kind: "factory" } });
  await page.goto("/admin/routings");

  // The standard routing: the list's one row (no category or product has its own yet); viewed, never changed
  const standardRow = page.getByRole("row").filter({ has: page.getByTestId("standard-routing-row") });
  await expect(standardRow).toContainText("Standard routing");
  await expect(page.locator("tbody tr")).toHaveCount(1);
  await expect(standardRow.getByRole("button", { name: "Deactivate" })).toHaveCount(0);
  const actions = await menu(page, standardRow);
  await expect(actions.getByRole("button", { name: "Edit", exact: true })).toBeDisabled();
  await actions.getByRole("button", { name: "View", exact: true }).click();
  const standard = page.getByTestId("standard-routing");
  await expect(standard).toContainText("Standard routing");
  await expect(standard.getByRole("row").filter({ hasText: "Packing" })).toContainText("Required");
  await expect(standard.getByRole("row").filter({ hasText: "Printing" })).toContainText("When the SOB asks");
  await expect(standard.getByRole("button")).toHaveCount(0);
  await dialog(page).getByRole("button", { name: "Close" }).click();
  await expect(standard).toHaveCount(0);

  // A new routing starts from the standard's steps
  await page.getByRole("button", { name: "Create" }).click();
  await expect(dialog(page).getByText("Add routing")).toBeVisible();
  await expect(dialog(page).getByTestId("step-1").getByRole("button", { name: "Sheeting" })).toBeVisible();
  await expect(dialog(page).getByRole("button", { name: "The whole category" })).toBeDisabled();
  await save(page);
  await said(page, "Which category is the routing for");

  await pick(page, "Choose the category", "Box");
  // Down to Sheeting, Printing and Packing: all between them removed
  const rows = dialog(page).locator('[data-testid^="step-"]');
  const count = await rows.count();
  for (let i = count - 1; i >= 3; i -= 1) await dialog(page).getByTestId(`step-${i}`).getByRole("button", { name: "Remove" }).click();
  await expect(rows).toHaveCount(3);
  await expect(dialog(page).getByTestId("step-3").getByRole("button", { name: "Packing" })).toBeVisible();

  // Packing before printing: the rule's refusal, in its words
  await dialog(page).getByTestId("step-3").getByRole("button", { name: "Up" }).click();
  await save(page);
  await said(page, "can't come after Packing");
  await dialog(page).getByTestId("step-2").getByRole("button", { name: "Down" }).click();

  // Sheeting asked, printing required, one more step chosen from the list
  await dialog(page).getByRole("button", { name: "Step 2 runs" }).click();
  await expect(dialog(page).getByRole("button", { name: "Step 2 runs" })).toHaveText("Required");
  await dialog(page).getByRole("button", { name: "Add step" }).click();
  await dialog(page).getByTestId("step-4").getByRole("button", { name: "Choose the operation" }).click();
  await option(page, "Pasting").click();
  await dialog(page).getByTestId("step-4").getByRole("button", { name: "Up" }).click();
  await save(page);
  await said(page, "Routing saved");

  const box = page.getByRole("row").filter({ has: page.getByRole("cell", { name: "Box", exact: true }) });
  await expect(box).toContainText("Sheeting (if asked), Printing, Pasting (if asked), Packing");

  // A second one for the category: refused
  await page.getByRole("button", { name: "Create" }).click();
  await pick(page, "Choose the category", "Box");
  await save(page);
  await said(page, "That category already has an active routing at this plant");

  // The product's own
  await dialog(page).getByRole("button", { name: "The whole category" }).click();
  await option(page, "Paracetamol 500 mg Carton").click();
  await save(page);
  await said(page, "Routing saved");
  const product = page.getByRole("row").filter({ hasText: "Paracetamol 500 mg Carton" });
  await expect(product).toContainText("Paracetamol 500 mg Carton (Box)");

  // Changed: one step goes, one becomes asked
  await edit(page, box);
  await dialog(page).getByTestId("step-1").getByRole("button", { name: "Remove" }).click();
  await dialog(page).getByRole("button", { name: "Step 3 runs" }).click();
  await expect(dialog(page).getByRole("button", { name: "Step 3 runs" })).toHaveText("When the SOB asks");
  await save(page);
  await expect(box).toContainText("Printing, Pasting (if asked), Packing (if asked)");

  // Deactivated: gone from Active (the tab the page opens on), under Inactive; activated, back under Active
  await deactivate(page, product.getByRole("button", { name: "Deactivate" }));
  await said(page, "Routing of Paracetamol 500 mg Carton (Box) is inactive");
  await expect(product).toHaveCount(0);
  await tab(page, "Inactive");
  await expect(statusOf(product, "inactive")).toHaveText("Inactive");
  await expect(box).toHaveCount(0);
  await product.getByRole("button", { name: "Activate" }).click();
  await said(page, "Routing of Paracetamol 500 mg Carton (Box) is active");
  await expect(product).toHaveCount(0);
  await tab(page, "All");
  await expect(statusOf(product, "active")).toHaveText("Active");
  await expect(box).toBeVisible();
});

test("Routings: a second plant is chosen in the form and starts empty; routing_read alone sees it all and changes nothing", async ({ page, seed, api, pageAs }) => {
  await seed.seedOrderMasters();
  const { companies } = await api.get("/inventory/approval-rules/options");
  await api.post("/inventory/organisation/plants", { companyId: companies[0]._id, code: "VAPI", name: "Vapi Works" });
  await page.goto("/admin/routings");

  await page.getByRole("button", { name: "Create" }).click();
  await pick(page, "Choose the category", "Box");
  await pick(page, "Main Plant", "Vapi Works");
  await expect(dialog(page).locator('[data-testid^="step-"]')).toHaveCount(0);
  await save(page);
  await said(page, "A routing has at least one step");
  await dialog(page).getByRole("button", { name: "Add step" }).click();
  await save(page);
  await said(page, "An operation is one of");
  await dialog(page).getByTestId("step-1").getByRole("button", { name: "Choose the operation" }).click();
  await option(page, "Packing").click();
  await save(page);
  const row = page.getByRole("row").filter({ hasText: "Vapi Works" });
  await expect(row).toContainText("Box");
  await expect(row).toContainText("Packing (if asked)");

  const reader = await seed.createUser({ name: "Routing Reader", permissions: ["routing_read"] });
  const seen = await pageAs(reader.token);
  await seen.goto("/admin/routings");
  const seenRow = seen.getByRole("row").filter({ hasText: "Vapi Works" });
  await expect(seenRow).toContainText("Packing (if asked)");
  // Reads only: no Create, no Deactivate, and the row's Actions menu has View and no Edit
  await expect(seen.getByRole("button", { name: "Create" })).toHaveCount(0);
  await expect(seen.getByRole("button", { name: "Deactivate" })).toHaveCount(0);
  const actions = await menu(seen, seenRow);
  await expect(actions.getByRole("button", { name: "View", exact: true })).toBeVisible();
  await expect(actions.getByRole("button", { name: "Edit", exact: true })).toHaveCount(0);
  await actions.getByRole("button", { name: "View", exact: true }).click();
  await expect(seen.getByTestId("routing-view")).toContainText("Packing");
});
