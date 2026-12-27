/**
 * Reasons, Floor People and Operation Standards: every control of the three screens used in a real browser: add, change,
 * deactivate, activate, the status tabs, search and filters, the choices in the forms, a refusal shown, a Save with
 * nothing changed saying nothing, and a user who may only read. The lists are the Job Sheet Preparation list (owner
 * 2026-11-17): Create, each row's Actions ⋮ (View, Edit), Deactivate / Activate beside it, and All / Active / Inactive tabs
 */
import { test, expect, API } from "./fixtures";

const saved = (page, words) => expect(page.locator(".chakra-alert").filter({ hasText: words }).first()).toBeVisible();
// The form (a modal): the row's Actions menu is a popover, also a dialog
const dialog = (page) => page.locator(".chakra-modal__content");
const save = (page) => dialog(page).getByRole("button", { name: "Save" }).click();
const close = (page) => dialog(page).getByRole("button", { name: "Close" }).click();
/** A CustomSelect: its button by what it shows, then the option's words */
const pick = async (page, scope, showing, option) => {
  await scope.getByRole("button", { name: showing, exact: true }).click();
  await page.locator(".chakra-menu__menuitem:visible").getByText(option, { exact: true }).click();
  // The list closed (it gives focus back to its box as it closes: a box clicked before then loses its own list)
  await expect(page.locator(".chakra-menu__menuitem:visible")).toHaveCount(0);
};
/** The row's Actions ⋮, then one of its buttons (View, Edit) */
const menu = async (page, row) => {
  await row.getByRole("button", { name: "Actions" }).click();
  return page.locator(".chakra-popover__content:visible");
};
const edit = async (page, row) => (await menu(page, row)).getByRole("button", { name: "Edit", exact: true }).click();
/** A status tab, scoped to its tabs so it never meets a row's buttons */
const tab = (page, tabs, name) => page.getByTestId(tabs).getByRole("button", { name, exact: true }).click();
const statusOf = (row, status) => row.locator(`[data-status="${status}"]`);
/** A reader: no Create, and the row's Actions menu has View and no Edit */
const readsOnly = async (page, row) => {
  await expect(row).toBeVisible();
  await expect(page.getByRole("button", { name: "Create" })).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Deactivate" })).toHaveCount(0);
  const actions = await menu(page, row);
  await expect(actions.getByRole("button", { name: "View", exact: true })).toBeVisible();
  await expect(actions.getByRole("button", { name: "Edit", exact: true })).toHaveCount(0);
  await expect(actions.getByRole("button", { name: "Deactivate", exact: true })).toHaveCount(0);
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

test("Reasons: added, refused twice, changed, filtered by kind, deactivated, seen under Inactive, activated; a reader only reads", async ({ page, seed, pageAs }) => {
  await page.goto("/admin/reasons");
  const row = page.getByRole("row").filter({ hasText: "E2E_TEAR" });

  await page.getByRole("button", { name: "Create" }).click();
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
  await page.getByRole("button", { name: "Create" }).click();
  await pick(page, dialog(page), "Choose the kind", "Waste");
  await dialog(page).getByLabel("Code").fill("E2E_TEAR");
  await dialog(page).getByLabel("Reason").fill("Again");
  await save(page);
  await saved(page, "Waste reason E2E_TEAR already exists");
  await expect(dialog(page)).toBeVisible();
  await close(page);
  await expect(row).toHaveCount(1);

  // No kind chosen: refused and said
  await page.getByRole("button", { name: "Create" }).click();
  await dialog(page).getByLabel("Code").fill("E2E_NOKIND");
  await dialog(page).getByLabel("Reason").fill("No kind");
  await save(page);
  await saved(page, "A reason is for one of");
  await close(page);

  await edit(page, row);
  await expect(dialog(page).getByText("Change Waste reason E2E_TEAR")).toBeVisible();
  await expect(dialog(page).getByLabel("Code")).toHaveCount(0);
  await dialog(page).getByLabel("Reason").fill("Paper torn");
  await dialog(page).getByText("The entry must add a note").click();
  await save(page);
  await expect(row).toContainText("Paper torn");
  await expect(row.getByRole("cell", { name: "No", exact: true })).toBeVisible();

  // Nothing changed: nothing sent
  const writes = writesTo(page, "/inventory/reasons");
  await edit(page, row);
  await save(page);
  await expect(dialog(page)).toHaveCount(0);
  expect(writes).toEqual([]);

  // The kind filter
  await page.getByRole("button", { name: "Create" }).click();
  await pick(page, dialog(page), "Choose the kind", "Downtime");
  await dialog(page).getByLabel("Code").fill("E2E_STOP");
  await dialog(page).getByLabel("Reason").fill("Press stopped");
  await save(page);
  const other = page.getByRole("row").filter({ hasText: "E2E_STOP" });
  await expect(other).toContainText("Downtime");
  await page.getByTestId("reasons-kind").selectOption({ label: "Waste" });
  await expect(other).toHaveCount(0);
  await expect(row).toBeVisible();
  await page.getByTestId("reasons-kind").selectOption({ label: "All kinds" });
  await expect(other).toBeVisible();

  // Deactivated: gone from Active (the tab the page opens on), under Inactive; activated, back under Active
  await row.getByRole("button", { name: "Deactivate" }).click();
  await saved(page, "E2E_TEAR is inactive");
  await expect(row).toHaveCount(0);
  await tab(page, "reasons-tabs", "Inactive");
  await expect(statusOf(row, "inactive")).toHaveText("Inactive");
  await expect(other).toHaveCount(0);
  await row.getByRole("button", { name: "Activate" }).click();
  await saved(page, "E2E_TEAR is active");
  await expect(row).toHaveCount(0);
  await tab(page, "reasons-tabs", "All");
  await expect(statusOf(row, "active")).toHaveText("Active");
  await expect(other).toBeVisible();
  await page.reload();
  await expect(row).toContainText("Paper torn");

  const reader = await seed.createUser({ name: "Reason reader", permissions: ["reason_read"] });
  const readerPage = await pageAs(reader.token);
  await readerPage.goto("/admin/reasons");
  await readsOnly(readerPage, readerPage.getByRole("row").filter({ hasText: "E2E_TEAR" }));
});

test("Employees (was Floor People): added with department, role, mobile, login and machines they run, changed, searched, filtered, deactivated and back; a work centre gone inactive; a reader only reads", async ({ page, seed, pageAs }) => {
  const back = compat(page, seed.token);
  // The work centres a person runs (were made by the floor job's seed, removed with manufacturing 2026-12-24)
  await back.post("/machine", { machineName: "Heidelberg E2E", machineType: "Printing", operationKinds: ["printing"], maxColours: 6 });
  await back.post("/machine", { machineName: "Komori E2E", machineType: "Printing", operationKinds: ["printing"], maxColours: 6 });
  await back.post("/machine", { machineName: "Finishing Bench E2E", machineType: "Finishing", operationKinds: ["guillotine", "pasting", "folding", "packing"] });
  await back.post("/department", { name: "E2E Press Room" });
  await back.post("/department", { name: "E2E Finishing" });
  await secondPlant(back);
  // Create before the plants are in: said, and no form (it would have no plant chosen)
  let release;
  const held = new Promise((done) => { release = done; });
  await page.route("**/inventory/floor-people/options", async (route) => { await held; await route.continue(); });
  await page.goto("/admin/floor-people");
  await page.getByRole("button", { name: "Create" }).click();
  await saved(page, "The plants are not loaded yet");
  await expect(dialog(page)).toHaveCount(0);
  const loaded = page.waitForResponse((r) => r.url().includes("/inventory/floor-people/options"));
  release();
  await loaded;
  const ramesh = page.getByRole("row").filter({ hasText: "Ramesh" });
  const sita = page.getByRole("row").filter({ hasText: "Sita" });

  await page.getByRole("button", { name: "Create" }).click();
  await dialog(page).getByLabel("Name").fill("Ramesh Patel");
  await pick(page, dialog(page), "No department", "E2E Press Room");
  await dialog(page).getByRole("button", { name: "No login" }).click();
  await page.locator("input[placeholder='Search...']:visible").fill(seed.user.name);
  await page.locator(".chakra-menu__menuitem:visible").getByText(seed.user.name, { exact: true }).click();
  await dialog(page).getByText("Heidelberg E2E").click();
  await dialog(page).getByText("Komori E2E").click();
  // Their role and mobile (owner 2026-11-19): an operator unless chosen; a wrong mobile refused in words
  await pick(page, dialog(page), "Operator", "Assistant operator");
  await dialog(page).getByLabel("Mobile").fill("12345");
  await save(page);
  // Said under the Mobile box (a validation message is not a toast)
  await expect(dialog(page).getByText("A mobile number is 10 digits, starting 6 to 9")).toBeVisible();
  await dialog(page).getByLabel("Mobile").fill("+91 97237 38044");
  await save(page);
  await expect(dialog(page)).toHaveCount(0);
  await expect(ramesh).toContainText("E2E Press Room");
  await expect(ramesh).toContainText("Heidelberg E2E, Komori E2E");
  await expect(ramesh).toContainText("Assistant operator");
  await expect(ramesh).toContainText("9723738044");

  // A code by hand at the second plant, whose work centres the form changes to; ticked ones go when the plant changes
  await page.getByRole("button", { name: "Create" }).click();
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
  await page.getByRole("button", { name: "Create" }).click();
  await dialog(page).getByLabel("Code").fill("SITA1");
  await dialog(page).getByLabel("Name").fill("Sita Again");
  await save(page);
  await expect(dialog(page).getByText("Shop-floor person code SITA1 is already used")).toBeVisible();
  await expect(dialog(page)).toBeVisible();
  await close(page);

  // Opened again: what the list does not show is on the form
  await edit(page, ramesh);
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
  await edit(page, ramesh);
  await pick(page, dialog(page), "E2E Finishing", "No department");
  await dialog(page).getByRole("button", { name: seed.user.name, exact: true }).click();
  await page.locator(".chakra-menu__menuitem:visible").getByText("No login", { exact: true }).click();
  await save(page);
  await expect(ramesh).not.toContainText("E2E Finishing");
  await edit(page, ramesh);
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

  // Each person's plant is in the list (its Plant column)
  await expect(ramesh.getByRole("cell", { name: firstPlant, exact: true })).toBeVisible();
  await expect(sita.getByRole("cell", { name: "Vapi Works", exact: true })).toBeVisible();

  // The work centre filter (a work centre is named with its plant when there are several)
  const centre = page.getByTestId("floor-people-work-centre");
  const centreOf = async (name) => centre.locator("option").filter({ hasText: name }).getAttribute("value");
  await centre.selectOption(await centreOf("Heidelberg E2E"));
  await expect(sita).toHaveCount(0);
  await expect(ramesh).toBeVisible();
  await centre.selectOption(await centreOf("Komori E2E"));
  await expect(ramesh).toHaveCount(0);
  await expect(page.getByText("No records found")).toBeVisible();
  await centre.selectOption({ label: "All work centres" });
  await expect(ramesh).toBeVisible();

  // Deactivated (in the row's Actions menu): gone from Active, under Inactive; activated, back under Active
  await (await menu(page, sita)).getByRole("button", { name: "Deactivate", exact: true }).click();
  // Made inactive with a reason from Master › Reasons (owner 2026-12-02): Deactivate waits for it
  const ask = page.getByRole("alertdialog").filter({ hasText: "Deactivate Sita Rao" });
  await expect(ask.getByRole("button", { name: "Deactivate" })).toBeDisabled();
  await ask.getByRole("button", { name: "Select Reason" }).click();
  await page.getByRole("menuitem").first().click();
  await page.keyboard.press("Escape");
  await ask.getByRole("button", { name: "Deactivate" }).click();
  await saved(page, "Sita Rao is inactive");
  await expect(sita).toHaveCount(0);
  await tab(page, "floor-people-tabs", "Inactive");
  await expect(statusOf(sita, "inactive")).toHaveText("Inactive");
  await expect(ramesh).toHaveCount(0);
  await (await menu(page, sita)).getByRole("button", { name: "Activate", exact: true }).click();
  await saved(page, "Sita Rao is active");
  await expect(sita).toHaveCount(0);
  await tab(page, "floor-people-tabs", "Active");
  await expect(statusOf(sita, "active")).toHaveText("Active");

  // A work centre gone inactive stays on the form: the person can still be renamed, and it can be taken off
  await seed.setMachineStatus("Heidelberg E2E", 0);
  await page.reload();
  await edit(page, ramesh);
  await expect(dialog(page).getByRole("checkbox", { name: "Heidelberg E2E" })).toBeChecked();
  await dialog(page).getByLabel("Name").fill("Ramesh Patel");
  await save(page);
  await saved(page, "Ramesh Patel");
  await expect(ramesh).toContainText("Heidelberg E2E");
  await edit(page, ramesh);
  await dialog(page).getByText("Heidelberg E2E").click();
  await save(page);
  await expect(ramesh).not.toContainText("Heidelberg E2E");

  const reader = await seed.createUser({ name: "Floor reader", permissions: ["floorPerson_read"] });
  const readerPage = await pageAs(reader.token);
  await readerPage.goto("/admin/floor-people");
  await readsOnly(readerPage, readerPage.getByRole("row").filter({ hasText: "Ramesh" }));
});

test("Standard figures (owner 2026-11-19: Operation Standards are a section of the Process Master): for every plant and one plant, saved with the process, changed, a figure cleared, a plant's row taken off, refusals shown; a reader only reads", async ({ page, seed, pageAs }) => {
  const back = compat(page, seed.token);
  await secondPlant(back);
  // The old address opens the Process Master
  await page.goto("/admin/operation-standards");
  await expect(page).toHaveURL(/\/admin\/process-master$/);
  const openPrinting = async (p = page) => {
    await p.getByTestId("process-printing").getByRole("button", { name: /^(Edit|View) Printing$/ }).click();
    return p.getByTestId("process-form-printing");
  };
  let form = await openPrinting();
  const figures = form.getByTestId("process-standards");
  await form.getByLabel("Add figures for").selectOption({ label: "Every plant" });
  await figures.getByLabel("Every plant Speed / hour").fill("8000");
  await figures.getByLabel("Every plant Make-ready (min)").fill("30");
  await figures.getByLabel("Every plant Make-ready waste").fill("150");
  await figures.getByLabel("Every plant Running waste %").fill("2.5");
  // The second plant's own, an estimate; 0 is a figure
  await form.getByLabel("Add figures for").selectOption({ label: "Vapi Works" });
  await figures.getByLabel("Vapi Works Speed / hour").fill("6000");
  await figures.getByLabel("Vapi Works Running waste %").fill("0");
  await figures.getByLabel("Vapi Works source").selectOption({ label: "Estimate" });
  await form.getByRole("button", { name: "Save" }).click();
  await expect(form).toHaveCount(0, { timeout: 15_000 });
  await expect(page.getByTestId("process-printing")).toContainText("8000 sheets/h");
  let rows = await back.get("/inventory/operation-standards");
  expect(rows.filter((r) => r.operation === "printing" && r.status === 1).map((r) => [r.plantName ?? "every", r.speedPerHour, r.runningWastePct, r.source])).toEqual([["every", 8000, 2.5, "factory"], ["Vapi Works", 6000, 0, "estimate"]]);

  // Changed: a figure blanked is cleared, the others stay
  form = await openPrinting();
  await expect(form.getByTestId("process-standards").getByLabel("Every plant Make-ready waste")).toHaveValue("150");
  await form.getByTestId("process-standards").getByLabel("Every plant Speed / hour").fill("7500");
  await form.getByTestId("process-standards").getByLabel("Every plant Make-ready waste").fill("");
  await form.getByRole("button", { name: "Save" }).click();
  await expect(form).toHaveCount(0, { timeout: 15_000 });
  rows = await back.get("/inventory/operation-standards");
  expect(rows.find((r) => r.operation === "printing" && !r.plantId && r.status === 1)).toMatchObject({ speedPerHour: 7500, makeReadyMinutes: 30, makeReadyWaste: null, runningWastePct: 2.5 });

  // Refused in words, nothing saved
  form = await openPrinting();
  await form.getByTestId("process-standards").getByLabel("Vapi Works Speed / hour").fill("0");
  await form.getByRole("button", { name: "Save" }).click();
  // Said under the figure (a validation message is not a toast)
  await expect(form.getByText("A whole number from 1 to 1,00,000.")).toBeVisible();
  await form.getByRole("button", { name: "Cancel" }).click();

  // A plant's row taken off
  form = await openPrinting();
  await form.getByRole("button", { name: "Remove Vapi Works figures" }).click();
  await form.getByRole("button", { name: "Save" }).click();
  await expect(form).toHaveCount(0, { timeout: 15_000 });
  rows = await back.get("/inventory/operation-standards");
  expect(rows.filter((r) => r.operation === "printing" && r.status === 1).map((r) => r.plantName ?? "every")).toEqual(["every"]);

  // A reader only reads
  const reader = await seed.createUser({ name: "Process reader", permissions: ["machine_read"] });
  const readerPage = await pageAs(reader.token);
  await readerPage.goto("/admin/process-master");
  form = await openPrinting(readerPage);
  await expect(form.getByTestId("process-standards").getByLabel("Every plant Speed / hour")).toHaveValue("7500");
  await expect(form.getByRole("button", { name: "Save" })).toHaveCount(0);
});
