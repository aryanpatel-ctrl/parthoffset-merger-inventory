/**
 * Reasons, Floor People and Operation Standards: every control of the three screens used in a real browser: add, change,
 * deactivate, activate, Show inactive, search and filters, the choices in the forms, a refusal shown, a Save with
 * nothing changed saying nothing, and a user who may only read.
 */
import { test, expect, API } from "./fixtures";

const saved = (page, words) => expect(page.locator(".chakra-alert").filter({ hasText: words }).first()).toBeVisible();
const dialog = (page) => page.getByRole("dialog");
const save = (page) => dialog(page).getByRole("button", { name: "Save" }).click();
const close = (page) => dialog(page).getByRole("button", { name: "Close" }).click();
/** A CustomSelect: its button by what it shows, then the option's words */
const pick = async (page, scope, showing, option) => {
  await scope.getByRole("button", { name: showing, exact: true }).click();
  await page.locator(".chakra-menu__menuitem:visible").getByText(option, { exact: true }).click();
};
/** Every write the screen sends to this path */
const writesTo = (page, path) => {
  const seen = [];
  page.on("request", (r) => { if (r.url().includes(path) && r.method() !== "GET" && r.method() !== "OPTIONS") seen.push(`${r.method()} ${r.url()}`); });
  return seen;
};
const compat = (page, token) => {
  const headers = { Authorization: `Bearer ${token}` };
  return {
    get: async (path) => (await (await page.request.get(`${API}/compat/admin${path}`, { headers })).json()).data,
    post: async (path, data) => (await (await page.request.post(`${API}/compat/admin${path}`, { headers, data })).json()).data,
  };
};
const secondPlant = async (back) => {
  const [company] = await back.get("/inventory/organisation");
  return back.post("/inventory/organisation/plants", { companyId: company._id, code: "E2E2", name: "Vapi Works" });
};

test("Reasons: added, refused twice, changed, filtered by kind, deactivated, seen with Show inactive, activated; a reader only reads", async ({ page, seed, pageAs }) => {
  await page.goto("/admin/reasons");
  const row = page.getByRole("row").filter({ hasText: "E2E_TEAR" });

  await page.getByRole("button", { name: "Add reason" }).click();
  await pick(page, dialog(page), "Choose the kind", "Waste");
  await dialog(page).getByLabel("Code").fill("e2e_tear");
  await expect(dialog(page).getByLabel("Code")).toHaveValue("E2E_TEAR");
  await dialog(page).getByLabel("Reason").fill("Paper tear on feeder");
  await dialog(page).getByText("The entry must add a note").click();
  await save(page);
  await saved(page, "Reason E2E_TEAR saved");
  await expect(dialog(page)).toHaveCount(0);
  await expect(row).toContainText("Waste");
  await expect(row).toContainText("Paper tear on feeder");
  await expect(row.getByRole("cell", { name: "Yes", exact: true })).toBeVisible();

  // The same code of the same kind: refused, said, nothing added, the form stays
  await page.getByRole("button", { name: "Add reason" }).click();
  await pick(page, dialog(page), "Choose the kind", "Waste");
  await dialog(page).getByLabel("Code").fill("E2E_TEAR");
  await dialog(page).getByLabel("Reason").fill("Again");
  await save(page);
  await saved(page, "Waste reason E2E_TEAR already exists");
  await expect(dialog(page)).toBeVisible();
  await close(page);
  await expect(row).toHaveCount(1);

  // No kind chosen: refused and said
  await page.getByRole("button", { name: "Add reason" }).click();
  await dialog(page).getByLabel("Code").fill("E2E_NOKIND");
  await dialog(page).getByLabel("Reason").fill("No kind");
  await save(page);
  await saved(page, "A reason is for one of");
  await close(page);

  await row.getByRole("button", { name: "Change" }).click();
  await expect(dialog(page).getByLabel("Code")).toHaveCount(0);
  await dialog(page).getByLabel("Reason").fill("Paper torn");
  await dialog(page).getByText("The entry must add a note").click();
  await save(page);
  await expect(row).toContainText("Paper torn");
  await expect(row.getByRole("cell", { name: "No", exact: true })).toBeVisible();

  // Nothing changed: nothing sent
  const writes = writesTo(page, "/inventory/reasons");
  await row.getByRole("button", { name: "Change" }).click();
  await save(page);
  await expect(dialog(page)).toHaveCount(0);
  expect(writes).toEqual([]);

  // The kind filter
  await page.getByRole("button", { name: "Add reason" }).click();
  await pick(page, dialog(page), "Choose the kind", "Downtime");
  await dialog(page).getByLabel("Code").fill("E2E_STOP");
  await dialog(page).getByLabel("Reason").fill("Press stopped");
  await save(page);
  const other = page.getByRole("row").filter({ hasText: "E2E_STOP" });
  await expect(other).toContainText("Downtime");
  await pick(page, page, "All kinds", "Waste");
  await expect(other).toHaveCount(0);
  await expect(row).toBeVisible();
  await pick(page, page, "Waste", "All kinds");
  await expect(other).toBeVisible();

  await row.getByRole("button", { name: "Deactivate" }).click();
  await saved(page, "E2E_TEAR is inactive");
  await expect(row).toHaveCount(0);
  await page.getByText("Show inactive").click();
  await expect(row).toContainText("Inactive");
  await row.getByRole("button", { name: "Activate" }).click();
  await expect(row).toContainText("Active");
  await page.reload();
  await expect(row).toContainText("Paper torn");

  const reader = await seed.createUser({ name: "Reason reader", permissions: ["reason_read"] });
  const readerPage = await pageAs(reader.token);
  await readerPage.goto("/admin/reasons");
  await expect(readerPage.getByRole("row").filter({ hasText: "E2E_TEAR" })).toBeVisible();
  await expect(readerPage.getByRole("button", { name: "Add reason" })).toHaveCount(0);
  await expect(readerPage.getByRole("button", { name: "Change" })).toHaveCount(0);
  await expect(readerPage.getByRole("button", { name: "Deactivate" })).toHaveCount(0);
});

test("Floor People: added with department, login and work centres, changed, searched, filtered, deactivated and back; a work centre gone inactive; a reader only reads", async ({ page, seed, pageAs }) => {
  await seed.seedFloorJob();
  const back = compat(page, seed.token);
  await back.post("/department", { name: "E2E Press Room" });
  await back.post("/department", { name: "E2E Finishing" });
  await secondPlant(back);
  // Add waits for the plants: a form opened before them would have no plant chosen
  let release;
  const held = new Promise((done) => { release = done; });
  await page.route("**/inventory/floor-people/options", async (route) => { await held; await route.continue(); });
  await page.goto("/admin/floor-people");
  await expect(page.getByRole("button", { name: "Add person" })).toBeDisabled();
  release();
  await expect(page.getByRole("button", { name: "Add person" })).toBeEnabled();
  const ramesh = page.getByRole("row").filter({ hasText: "Ramesh" });
  const sita = page.getByRole("row").filter({ hasText: "Sita" });

  await page.getByRole("button", { name: "Add person" }).click();
  await dialog(page).getByLabel("Name").fill("Ramesh Patel");
  await pick(page, dialog(page), "No department", "E2E Press Room");
  await dialog(page).getByRole("button", { name: "No login" }).click();
  await page.locator("input[placeholder='Search...']:visible").fill(seed.user.name);
  await page.locator(".chakra-menu__menuitem:visible").getByText(seed.user.name, { exact: true }).click();
  await dialog(page).getByText("Heidelberg E2E").click();
  await dialog(page).getByText("Komori E2E").click();
  await save(page);
  await expect(dialog(page)).toHaveCount(0);
  await expect(ramesh).toContainText("E2E Press Room");
  await expect(ramesh).toContainText("Heidelberg E2E, Komori E2E");

  // A code by hand at the second plant, whose work centres the form changes to; ticked ones go when the plant changes
  await page.getByRole("button", { name: "Add person" }).click();
  await dialog(page).getByLabel("Code").fill("sita1");
  await dialog(page).getByLabel("Name").fill("Sita Rao");
  const firstPlant = (await back.get("/inventory/floor-people/options")).plants.find((p) => p.name !== "Vapi Works").name;
  await dialog(page).getByText("Heidelberg E2E").click();
  await pick(page, dialog(page), firstPlant, "Vapi Works");
  await expect(dialog(page).getByText("No work centres at this plant.")).toBeVisible();
  await save(page);
  await saved(page, "Sita Rao (SITA1) saved");
  await expect(sita).toContainText("Vapi Works");

  // The same code: refused and said
  await page.getByRole("button", { name: "Add person" }).click();
  await dialog(page).getByLabel("Code").fill("SITA1");
  await dialog(page).getByLabel("Name").fill("Sita Again");
  await save(page);
  await saved(page, "Shop-floor person code SITA1 is already used");
  await expect(dialog(page)).toBeVisible();
  await close(page);

  // Opened again: what the list does not show is on the form
  await ramesh.getByRole("button", { name: "Change" }).click();
  await expect(dialog(page).getByText(`Plant: ${firstPlant}`)).toBeVisible();
  await expect(dialog(page).getByRole("button", { name: seed.user.name, exact: true })).toBeVisible();
  await expect(dialog(page).getByRole("checkbox", { name: "Heidelberg E2E" })).toBeChecked();
  await dialog(page).getByLabel("Name").fill("Ramesh K Patel");
  await pick(page, dialog(page), "E2E Press Room", "E2E Finishing");
  await dialog(page).getByText("Komori E2E").click();
  await dialog(page).getByText("Finishing Bench E2E").click();
  await save(page);
  await expect(ramesh).toContainText("Ramesh K Patel");
  await expect(ramesh).toContainText("E2E Finishing");
  await expect(ramesh).toContainText("Finishing Bench E2E, Heidelberg E2E");

  // Department and login taken off
  await ramesh.getByRole("button", { name: "Change" }).click();
  await pick(page, dialog(page), "E2E Finishing", "No department");
  await dialog(page).getByRole("button", { name: seed.user.name, exact: true }).click();
  await page.locator(".chakra-menu__menuitem:visible").getByText("No login", { exact: true }).click();
  await save(page);
  await expect(ramesh).not.toContainText("E2E Finishing");
  await ramesh.getByRole("button", { name: "Change" }).click();
  await expect(dialog(page).getByRole("button", { name: "No login", exact: true })).toBeVisible();

  // Nothing changed: nothing sent
  const writes = writesTo(page, "/inventory/floor-people");
  await save(page);
  await expect(dialog(page)).toHaveCount(0);
  expect(writes).toEqual([]);

  // The search, by name and by code
  const search = page.getByRole("textbox", { name: "Search", exact: true });
  await search.fill("ramesh");
  await expect(sita).toHaveCount(0);
  await expect(ramesh).toBeVisible();
  await search.click();
  for (let i = 0; i < 6; i += 1) await page.keyboard.press("Backspace");
  await expect(search).toHaveValue("");
  await expect(sita).toBeVisible();
  await search.fill("SITA1");
  await expect(ramesh).toHaveCount(0);
  await search.click();
  for (let i = 0; i < 5; i += 1) await page.keyboard.press("Backspace");
  await expect(search).toHaveValue("");

  // The plant and work centre filters
  await pick(page, page, "All plants", "Vapi Works");
  await expect(ramesh).toHaveCount(0);
  await expect(sita).toBeVisible();
  await pick(page, page, "Vapi Works", "All plants");
  await expect(ramesh).toBeVisible();
  await pick(page, page, "All work centres", "Heidelberg E2E");
  await expect(sita).toHaveCount(0);
  await expect(ramesh).toBeVisible();
  await pick(page, page, "Heidelberg E2E", "Komori E2E");
  await expect(ramesh).toHaveCount(0);
  await expect(page.getByText("No people here.")).toBeVisible();
  await pick(page, page, "Komori E2E", "All work centres");
  await expect(ramesh).toBeVisible();

  await sita.getByRole("button", { name: "Deactivate" }).click();
  await saved(page, "Sita Rao is inactive");
  await expect(sita).toHaveCount(0);
  await page.getByText("Show inactive").click();
  await expect(sita).toContainText("Inactive");
  await sita.getByRole("button", { name: "Activate" }).click();
  await expect(sita).toContainText("Active");

  // A work centre gone inactive stays on the form: the person can still be renamed, and it can be taken off
  await seed.setMachineStatus("Heidelberg E2E", 0);
  await page.reload();
  await ramesh.getByRole("button", { name: "Change" }).click();
  await expect(dialog(page).getByRole("checkbox", { name: "Heidelberg E2E" })).toBeChecked();
  await dialog(page).getByLabel("Name").fill("Ramesh Patel");
  await save(page);
  await saved(page, "Ramesh Patel");
  await expect(ramesh).toContainText("Heidelberg E2E");
  await ramesh.getByRole("button", { name: "Change" }).click();
  await dialog(page).getByText("Heidelberg E2E").click();
  await save(page);
  await expect(ramesh).not.toContainText("Heidelberg E2E");

  const reader = await seed.createUser({ name: "Floor reader", permissions: ["floorPerson_read"] });
  const readerPage = await pageAs(reader.token);
  await readerPage.goto("/admin/floor-people");
  await expect(readerPage.getByRole("row").filter({ hasText: "Ramesh" })).toBeVisible();
  await expect(readerPage.getByRole("button", { name: "Add person" })).toHaveCount(0);
  await expect(readerPage.getByRole("button", { name: "Change" })).toHaveCount(0);
  await expect(readerPage.getByRole("button", { name: "Deactivate" })).toHaveCount(0);
});

test("Operation Standards: set for every plant and for one, existing values brought onto the form, changed, cleared, filtered by plant, refusals shown; a reader only reads", async ({ page, seed, pageAs }) => {
  const back = compat(page, seed.token);
  await secondPlant(back);
  await page.goto("/admin/operation-standards");
  const firstPlant = (await back.get("/inventory/operation-standards/options")).plants.find((p) => p.name !== "Vapi Works").name;
  const figure = (label) => dialog(page).getByLabel(label);
  const every = page.getByRole("row").filter({ hasText: "Every plant" });
  const own = page.getByRole("row").filter({ hasText: "Vapi Works" });

  await page.getByRole("button", { name: "Set values" }).click();
  await pick(page, dialog(page), "Choose the operation", "Printing");
  await figure("Speed per hour").fill("8000");
  await figure("Make-ready minutes").fill("30");
  await figure("Make-ready waste").fill("150");
  await figure("Running waste %").fill("2.5");
  await dialog(page).getByLabel("Notes").fill("From the floor");
  await save(page);
  await saved(page, "Printing saved for every plant");
  await expect(every).toContainText("8000 sheets");
  await expect(every).toContainText("Factory");
  await expect(every).toContainText("From the floor");

  // The second plant's own, an estimate; 0 is a figure
  await page.getByRole("button", { name: "Set values" }).click();
  await pick(page, dialog(page), "Choose the operation", "Printing");
  // Printing for every plant has values: they come onto the form and it says so
  await expect(figure("Speed per hour")).toHaveValue("8000");
  await expect(dialog(page).getByText("This already has values")).toBeVisible();
  await pick(page, dialog(page), "Every plant", "Vapi Works");
  // That plant has none: the form is empty again
  await expect(figure("Speed per hour")).toHaveValue("");
  await expect(dialog(page).getByText("This already has values")).toHaveCount(0);
  await figure("Speed per hour").fill("6000");
  await figure("Running waste %").fill("0");
  await pick(page, dialog(page), "Factory", "Estimate");
  await save(page);
  await saved(page, "Printing saved for Vapi Works");
  await expect(own).toContainText("6000 sheets");
  await expect(own).toContainText("Estimate");
  await expect(own.getByRole("cell", { name: "0", exact: true })).toBeVisible();

  // Changed: the other figures, the source and the notes stay; a figure blanked is cleared
  await every.getByRole("button", { name: "Change" }).click();
  await expect(figure("Make-ready waste")).toHaveValue("150");
  await figure("Speed per hour").fill("7500");
  await figure("Make-ready waste").fill("");
  await save(page);
  await saved(page, "Printing saved for every plant");
  await expect(every).toContainText("7500 sheets");
  await expect(every).toContainText("2.5");
  await expect(every).toContainText("From the floor");
  await expect(every.getByRole("cell", { name: "-", exact: true })).toBeVisible();
  const rows = await back.get("/inventory/operation-standards");
  expect(rows.find((r) => !r.plantId)).toMatchObject({ speedPerHour: 7500, makeReadyMinutes: 30, makeReadyWaste: null, runningWastePct: 2.5, source: "factory", notes: "From the floor" });

  // Nothing changed: nothing sent
  const writes = writesTo(page, "/inventory/operation-standards");
  await every.getByRole("button", { name: "Change" }).click();
  await save(page);
  await expect(dialog(page)).toHaveCount(0);
  expect(writes).toEqual([]);

  // Refusals: shown, nothing saved, the form stays
  await own.getByRole("button", { name: "Change" }).click();
  await figure("Speed per hour").fill("0");
  await save(page);
  await saved(page, "The speed is a whole number");
  await close(page);
  await expect(own).toContainText("6000 sheets");

  await page.getByRole("button", { name: "Set values" }).click();
  await pick(page, dialog(page), "Choose the operation", "Die-cut");
  await save(page);
  await saved(page, "Die-cut: give at least one figure");
  await close(page);
  await expect(page.getByRole("row").filter({ hasText: "Die-cut" })).toHaveCount(0);

  // The plant filter: that plant's own and every plant's
  await pick(page, page, "All plants", firstPlant);
  await expect(own).toHaveCount(0);
  await expect(every).toBeVisible();
  await pick(page, page, firstPlant, "Vapi Works");
  await expect(own).toBeVisible();
  await expect(every).toBeVisible();
  await page.reload();
  await expect(own).toContainText("6000 sheets");

  const reader = await seed.createUser({ name: "Standard reader", permissions: ["operationStandard_read"] });
  const readerPage = await pageAs(reader.token);
  await readerPage.goto("/admin/operation-standards");
  await expect(readerPage.getByRole("row").filter({ hasText: "Every plant" })).toContainText("7500 sheets");
  await expect(readerPage.getByRole("button", { name: "Set values" })).toHaveCount(0);
  await expect(readerPage.getByRole("button", { name: "Change" })).toHaveCount(0);
});
