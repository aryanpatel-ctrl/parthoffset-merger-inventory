/**
 * System Settings (owner 2026-11-07): every control of the screen used in a real browser: the level chooser, a number
 * box, a choice, a yes or no, the multi-pick, a text box; a refusal shown in the server's words; a value carried down
 * from the company to the plant and then set for the plant; and a reader who can change nothing.
 */
import { test, expect } from "./fixtures";

const toast = (page, words) => expect(page.locator(".chakra-alert").filter({ hasText: words }).first()).toBeVisible();
const row = (page, key) => page.getByTestId(`setting-${key}`);
const STEP = "manufacturing.standard_production_days";
const WASTE = "manufacturing.release.late";
const QC = "manufacturing.release.tools_at_release";
const BATCH = "receiving.batch_required";
const REPLY = "mail.reply_to";
const RFQ = "purchasing.rfq_by_item_type";
const MIN_PASSWORD = "auth.password_min_length";
const pick = (page, words) => page.locator(".chakra-menu__menuitem:visible").filter({ hasText: words }).first().click();
const levelTo = async (page, words) => {
  await page.getByTestId("level").getByRole("button").click();
  await pick(page, words);
};
const save = (r) => r.getByRole("button", { name: "Save" }).click();

test("every control saves, a refusal is shown, a company's value reaches its plant, a plant has its own", async ({ page, seed }) => {
  await seed.seedOrderMasters();
  await page.goto("/admin/system-settings");

  // A number box: its limits and default shown, a value above them refused in the server's words and not saved
  const step = row(page, STEP);
  await expect(step).toContainText("0 to 365");
  await expect(step.getByTestId("default")).toHaveText("7"); // a work order's material is needed 7 days before its due date
  await expect(step.getByTestId("from")).toHaveText("Default");
  await expect(step.getByRole("button", { name: "Save" })).toBeDisabled();
  await step.getByRole("spinbutton").fill("400");
  await save(step);
  await toast(page, "Standard production days");
  await expect(step.getByTestId("from")).toHaveText("Default");
  await step.getByRole("spinbutton").fill("12");
  await save(step);
  await expect(step.getByTestId("from")).toHaveText("This company");
  await expect(step.getByRole("spinbutton")).toHaveValue("12");

  // A choice
  const waste = row(page, WASTE);
  await expect(waste.getByTestId("default")).toHaveText("Release it, showing it is late");
  await waste.getByRole("button", { name: "Release it, showing it is late" }).click();
  await pick(page, "Keep it back");
  await save(waste);
  await expect(waste.getByTestId("from")).toHaveText("This company");

  // A yes or no
  const batch = row(page, BATCH);
  await expect(batch.getByTestId("default")).toHaveText("No");
  await batch.getByText("Yes", { exact: true }).click();
  await save(batch);
  await expect(batch.getByTestId("from")).toHaveText("This company");

  // The multi-pick of tool kinds (all by default): Foil blocks taken off
  const qc = row(page, QC);
  await expect(qc.getByTestId("default")).toHaveText("Printing plates, Coating plates, Dies, Emboss blocks, Foil blocks");
  // A scroll closes this menu: it is brought into view first, then clicked as a mouse does (a box lies over its trigger)
  await qc.scrollIntoViewIfNeeded();
  await page.waitForTimeout(300);
  const trigger = await qc.locator("[aria-haspopup]").boundingBox();
  await page.mouse.click(trigger.x + 30, trigger.y + trigger.height / 2);
  await page.locator(".chakra-menu__menu-list:visible").getByText("Foil blocks", { exact: true }).click();
  await page.keyboard.press("Escape");
  await save(qc);
  await expect(qc.getByTestId("from")).toHaveText("This company");

  // A text box that may be empty: a bad address refused, a good one kept
  const reply = row(page, REPLY);
  await reply.getByRole("textbox").fill("not an email");
  await save(reply);
  await toast(page, "Replies to emails sent to suppliers go to this address");
  await reply.getByRole("textbox").fill("buyer@example.com");
  await save(reply);
  await expect(reply.getByTestId("from")).toHaveText("This company");

  // Set under another level: said, and no Save
  await expect(row(page, MIN_PASSWORD)).toContainText("Set under All companies.");
  await expect(row(page, MIN_PASSWORD).getByRole("button", { name: "Save" })).toHaveCount(0);

  // Reloaded: all still there
  await page.reload();
  await expect(row(page, STEP).getByRole("spinbutton")).toHaveValue("12");
  await expect(row(page, WASTE).getByRole("button", { name: "Keep it back" })).toBeVisible();
  await expect(row(page, BATCH).getByRole("radio", { name: "Yes" })).toBeChecked();
  await expect(row(page, QC).getByTestId("from")).toHaveText("This company");
  await expect(row(page, REPLY).getByRole("textbox")).toHaveValue("buyer@example.com");

  // The plant: the company's value reaches it, then it has its own; the company keeps its value
  await levelTo(page, "›");
  await expect(row(page, STEP).getByRole("spinbutton")).toHaveValue("12");
  await expect(row(page, STEP).getByTestId("from")).toHaveText("This company");
  await expect(row(page, RFQ)).toContainText("Set under All companies or a company.");
  await expect(row(page, RFQ).getByRole("button", { name: "Save" })).toHaveCount(0);
  await row(page, BATCH).locator("label").filter({ hasText: /^No$/ }).click();
  await save(row(page, BATCH));
  await expect(row(page, BATCH).getByTestId("from")).toHaveText("This plant");

  // All companies: what only it may set
  await levelTo(page, "All companies");
  const min = row(page, MIN_PASSWORD);
  await expect(min).toContainText("6 to 64");
  await min.getByRole("spinbutton").fill("10");
  await save(min);
  await expect(min.getByTestId("from")).toHaveText("All companies");
});

test("the factory's numbers (owner 2026-11-22): the aging buckets typed with commas, a wrong list refused; the label sheet\'s boxes; the purchasing defaults", async ({ page, seed }) => {
  await seed.seedOrderMasters();
  await page.goto("/admin/system-settings");
  await levelTo(page, "All companies");
  // A list of numbers: typed with commas, saved and read back; one that is not numbers refused in the server's words
  const aging = row(page, "reports.stock_aging_limits");
  await expect(aging.getByTestId("default")).toHaveText("30, 60, 90, 180");
  await aging.getByRole("textbox").fill("45, 90, x");
  await save(aging);
  await toast(page, "Stock aging buckets");
  await aging.getByRole("textbox").fill("45, 90, 365");
  await save(aging);
  await expect(aging.getByTestId("from")).toHaveText("All companies");
  await page.reload();
  await levelTo(page, "All companies");
  await expect(row(page, "reports.stock_aging_limits").getByRole("textbox")).toHaveValue("45, 90, 365");
  // The label sheet: a box for each figure; labels that do not fit an A4 page refused
  const sheet = row(page, "dispatch.label_layout");
  await sheet.getByLabel("Labels across").fill("3");
  await save(sheet);
  await toast(page, "must fit on an A4 page");
  await sheet.getByLabel("Labels across").fill("2");
  await sheet.getByLabel("Labels down").fill("5");
  await sheet.getByLabel("Label height (mm)").fill("55");
  await save(sheet);
  await expect(sheet.getByTestId("from")).toHaveText("All companies");
  // A new RFQ's payment terms: a choice in words
  const terms = row(page, "purchasing.default_payment_terms");
  await expect(terms.getByTestId("default")).toHaveText("Net 30 days");
  await terms.getByRole("button", { name: "Net 30 days" }).click();
  await pick(page, "Net 45 days");
  await save(terms);
  await expect(terms.getByTestId("from")).toHaveText("All companies");
});

test("reached from the Settings menu", async ({ page }) => {
  await page.goto("/admin/shifts");
  // The Settings folder opened (it may sit low in a long sidebar), then its System Settings
  await page.getByText("Settings", { exact: true }).first().click();
  await page.getByText("System Settings", { exact: true }).first().click();
  await expect(page).toHaveURL(/system-settings/);
  await expect(row(page, RFQ)).toBeVisible();
});

test("a reader sees every setting and can change none; without the right the screen stays shut", async ({ seed, pageAs }) => {
  const reader = await seed.createUser({ name: "Settings Reader", permissions: ["inventorySettings_read"] });
  const page = await pageAs(reader.token);
  await page.goto("/admin/system-settings");
  await expect(page.getByText("You can see these settings but not change them here.")).toBeVisible();
  await expect(row(page, STEP)).toBeVisible();
  await expect(page.getByRole("button", { name: "Save", exact: true })).toHaveCount(0);
  await expect(row(page, STEP).getByRole("spinbutton")).toBeDisabled();
  await expect(row(page, BATCH).getByRole("radio", { name: "Yes" })).toBeDisabled();
  await expect(row(page, WASTE).getByRole("button", { name: "Release it, showing it is late" })).toBeDisabled();
  await expect(row(page, REPLY).getByRole("textbox")).toBeDisabled();

  const other = await seed.createUser({ name: "No Settings", permissions: ["item_read"] });
  const shut = await pageAs(other.token);
  await shut.goto("/admin/system-settings");
  await expect(shut.getByTestId(`setting-${STEP}`)).toHaveCount(0);
});

test("a setting of several values is saved box by box, and Clear takes a level's value off", async ({ page, seed }) => {
  await seed.seedOrderMasters();
  await page.goto("/admin/system-settings");
  const ink = row(page, "production.ink_rates");
  await expect(ink.getByLabel("Coated paper (g/m²)", { exact: true })).toHaveValue("1.2");
  await ink.getByLabel("Coated paper (g/m²)", { exact: true }).fill("1.5");
  await ink.getByLabel(/^Uncoated qualities, for a paper with no Paper Type/).fill("Maplitho, Bond");
  await save(ink);
  await toast(page, "Saved for");
  await expect(ink.getByTestId("from")).not.toHaveText("Default");
  await ink.getByRole("button", { name: "Clear" }).click();
  await toast(page, "no longer sets this");
  await expect(ink.getByLabel("Coated paper (g/m²)", { exact: true })).toHaveValue("1.2");
  await expect(ink.getByRole("button", { name: "Clear" })).toHaveCount(0);

  const alerts = row(page, "mail.alert_emails");
  await alerts.getByLabel("Purchase alerts, emails with commas").fill("not an email");
  await save(alerts);
  await expect(page.locator(".chakra-alert").filter({ hasText: "Not saved" }).first()).toBeVisible();
});
