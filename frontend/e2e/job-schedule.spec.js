/**
 * A job on the floor (manufacturing M1c, M1d; attacks of 2026-11-05), on its Manufacturing screens: Jobs on Floor, a job's own
 * page, the schedule board. A date is typed key by key here on purpose: filling the field at once hid a bug a person meets at
 * the first key.
 */
import { test, expect } from "./fixtures";

test.use({ locale: "en-IN", timezoneId: "Asia/Kolkata" });

const ahead = (days) => {
  const d = new Date(Date.now() + 5.5 * 36e5 + days * 864e5).toISOString().slice(0, 10);
  const [y, m, day] = d.split("-");
  return { iso: d, keys: `${day}${m}${y}` };
};
const jobTab = (id, tab) => `/admin/manufacturing/jobs/${id}${tab ? `?tab=${tab}` : ""}`;
const stage = (page) => page.getByTestId("job-floor-stage");
const stepsTable = (page) => page.getByTestId("job-steps");

/** Release through its page: no process inks are set on this test plant, so it asks why it goes as it stands */
const release = async (page, id) => {
  await page.goto(jobTab(id));
  await page.getByRole("button", { name: "Release to the floor" }).click();
  await page.getByPlaceholder("Why release it as it stands?").fill("Inks are not set up on this test plant");
  await page.getByRole("alertdialog").getByRole("button", { name: "Release to the floor" }).click();
  await expect(stage(page)).toHaveText(/Released/);
};
const openSteps = async (page, id) => {
  await page.goto(jobTab(id, "steps"));
  await expect(stepsTable(page)).toBeVisible({ timeout: 30000 });
};
const dayField = (page, n) => page.getByRole("textbox", { name: `Day for step ${n}` });
const typeKeys = async (page, field, keys) => {
  await field.click({ position: { x: 12, y: 8 } });
  await page.keyboard.type(keys, { delay: 30 });
};
const clickAway = (page) => stepsTable(page).locator("thead").click();

test("Jobs on Floor: the figures filter the list; a waiting job says why; a job opens on its own page; the Job Card only points to it", async ({ page, seed }) => {
  const job = await seed.seedFloorJob();
  await page.goto("/admin/manufacturing/jobs");
  const row = page.getByTestId("floor-job").filter({ hasText: job.jobCardNo });
  await expect(row).toContainText("Release it", { timeout: 30000 });
  await expect(page.getByTestId("tile-ready")).toContainText("1");

  await page.getByTestId("tile-waiting").click();
  await expect(page.getByTestId("floor-empty")).toHaveText("No job is waiting.");
  await page.getByTestId("tile-ready").click();
  await expect(row).toBeVisible();
  await page.getByRole("textbox", { name: "Search jobs" }).fill("nothing like this");
  await expect(page.getByTestId("floor-empty")).toContainText("No job matches");
  await page.getByRole("textbox", { name: "Search jobs" }).fill(job.jobCardNo);
  await row.click();
  await expect(page).toHaveURL(new RegExp(`/manufacturing/jobs/${job.id}`));
  await expect(page.getByTestId("job-stage-path")).toContainText("In production");
  await expect(page.getByTestId("job-rows")).toContainText("Paracetamol 500 mg Carton");
  await expect(page.getByTestId("job-documents")).toContainText("Job Sheet");

  await page.goto(`/admin/job-card-generate/update/${job.id}`);
  const line = page.getByTestId("job-card-floor-line");
  await expect(line).toContainText("Ready to release", { timeout: 30000 });
  await expect(page.getByRole("button", { name: "Release to the floor" })).toHaveCount(0);
  await expect(page.getByTestId("job-steps")).toHaveCount(0);
  await line.getByRole("link", { name: "Open in Manufacturing" }).click();
  await expect(page).toHaveURL(new RegExp(`/manufacturing/jobs/${job.id}`));
});

test("a day typed by keyboard: nothing sent until it is done, kept after a refresh; a half-typed year dropped; a past day refused", async ({ page, seed }) => {
  const job = await seed.seedFloorJob();
  await release(page, job.id);
  await openSteps(page, job.id);
  const sent = [];
  page.on("request", (r) => { if (r.method() === "PATCH" && r.url().includes("/operations/")) sent.push(JSON.parse(r.postData())); });

  await typeKeys(page, dayField(page, 1), ahead(5).keys);
  expect(sent).toEqual([]);
  await clickAway(page);
  await expect.poll(() => sent.length).toBe(1);
  expect(sent[0].plannedDay).toBe(ahead(5).iso);
  await expect(page.getByText(/has passed/)).toHaveCount(0);

  sent.length = 0;
  await typeKeys(page, dayField(page, 2), ahead(5).keys.slice(0, 6));
  await clickAway(page);
  await page.waitForTimeout(400);
  expect(sent).toEqual([]);
  await expect(dayField(page, 2)).toHaveValue("");

  await typeKeys(page, dayField(page, 2), "01012020");
  await page.keyboard.press("Enter");
  await expect(page.getByRole("status")).toContainText("has passed");
  await expect(dayField(page, 2)).toHaveValue("");

  await page.reload();
  await expect(dayField(page, 1)).toHaveValue(ahead(5).iso, { timeout: 30000 });
});

test("a machine moved needs a reason, its time follows; the order follows the job; the history says who and why, in names", async ({ page, seed }) => {
  const job = await seed.seedFloorJob();
  await release(page, job.id);
  await openSteps(page, job.id);
  const rows = stepsTable(page).locator("tbody tr");
  await expect(rows).toHaveCount(5);
  await expect(rows.nth(0)).toContainText("38 min");

  const machine = page.getByRole("combobox", { name: "Machine for step 1" });
  await machine.selectOption({ label: "Komori E2E" });
  const dialog = page.getByRole("alertdialog");
  await dialog.getByRole("button", { name: "Keep it where it is" }).click();
  await expect(machine.locator("option:checked")).toHaveText("Heidelberg E2E");
  await machine.selectOption({ label: "Komori E2E" });
  await dialog.getByPlaceholder("Why does the machine change?").fill("Heidelberg down for service");
  await dialog.getByRole("button", { name: "Move it" }).click();
  await expect(rows.nth(0)).toContainText("Changed after release");
  await expect(rows.nth(0)).toContainText("1 h 15 min");

  // Guillotine can't go above printing; pasting and folding are the planner's choice
  await page.getByRole("button", { name: "Move step 2 up" }).click();
  await expect(page.getByRole("status")).toContainText("can't run before Printing");
  await page.getByRole("button", { name: "Move step 4 up" }).click();
  await expect(rows.nth(2)).toContainText("Folding");
  await expect(rows.nth(3)).toContainText("Pasting");

  await page.getByRole("tab", { name: "History" }).click();
  const history = page.getByTestId("plan-history");
  await expect(history).toContainText("Heidelberg E2E → Komori E2E");
  await expect(history).toContainText("Heidelberg down for service");
  await expect(history).toContainText(/Step order: Folding.*: 4 → 3/);
  await expect(history).toContainText("Status: open → released");

  await page.goto(jobTab(job.id, "steps"));
  await expect(page.getByRole("combobox", { name: "Machine for step 1" }).locator("option:checked")).toHaveText("Komori E2E", { timeout: 30000 });
  await expect(rows.nth(2)).toContainText("Folding");
});

test("unrelease asks why, says what goes, and puts the job back; who only sees the job has no Release", async ({ page, seed, pageAs }) => {
  const job = await seed.seedFloorJob();
  await release(page, job.id);
  await page.getByRole("button", { name: "Actions" }).click();
  await page.getByRole("menuitem", { name: "Unrelease" }).click();
  const dialog = page.getByRole("alertdialog");
  await expect(dialog).toContainText("planned days and step changes go with it");
  await dialog.getByPlaceholder("Why is it coming back from the floor?").fill("Client changed the artwork");
  await dialog.getByRole("button", { name: "Unrelease" }).click();
  await expect(stage(page)).toHaveText(/Ready to release/);

  const reader = await seed.createUser({ name: "Floor Reader", permissions: ["jobcardgenerate_read"] });
  const view = await pageAs(reader.token);
  await view.goto(jobTab(job.id));
  await expect(stage(view)).toHaveText(/Ready to release/, { timeout: 30000 });
  await expect(view.getByRole("button", { name: "Release to the floor" })).toHaveCount(0);
  await expect(view.getByRole("button", { name: "Actions" })).toHaveCount(0);
});

test("the board: machines in the order of the work; dragged from the pool, to another day; a machine that can't run it stays dark; one that can asks why; a machine out of use needs attention", async ({ page, seed }) => {
  const job = await seed.seedFloorJob();
  await release(page, job.id);
  // Days of next week, whatever today is
  const monday = (() => { const d = new Date(`${ahead(0).iso}T00:00:00Z`); return new Date(d.getTime() + (7 - ((d.getUTCDay() + 6) % 7)) * 864e5).toISOString().slice(0, 10); })();
  const tuesday = new Date(new Date(`${monday}T00:00:00Z`).getTime() + 864e5).toISOString().slice(0, 10);
  await page.goto("/admin/manufacturing/job-schedule");
  await page.getByRole("button", { name: "Next week" }).click();
  await expect(page.getByTestId("schedule-board")).toBeVisible({ timeout: 30000 });
  await expect(page.getByTestId("schedule-group").first()).toHaveText("Printing");
  const pool = page.getByTestId("schedule-unplanned");
  await expect(pool.getByTestId("pool-step")).toHaveCount(5);
  await expect(page.getByTestId("tile-unplanned")).toContainText("5");

  // Dragged from the pool onto a day of its own machine
  await pool.getByTestId("pool-step").first().dragTo(page.getByTestId(`schedule-cell-Heidelberg E2E-${monday}`));
  const planned = page.getByTestId(`schedule-cell-Heidelberg E2E-${monday}`).getByTestId("schedule-step");
  await expect(planned).toContainText(job.jobCardNo);
  await expect(pool.getByTestId("pool-step")).toHaveCount(4);

  await planned.dragTo(page.getByTestId(`schedule-cell-Heidelberg E2E-${tuesday}`));
  const moved = page.getByTestId(`schedule-cell-Heidelberg E2E-${tuesday}`).getByTestId("schedule-step");
  await expect(moved).toBeVisible();
  await page.getByTestId("schedule-pool").getByRole("button", { name: /Attention/ }).click();
  await expect(page.getByTestId("schedule-attention")).toContainText("No job needs attention");
  await page.getByLabel("Idle machines").check({ force: true });

  // A finishing bench can't print: nothing happens
  await moved.dragTo(page.getByTestId(`schedule-cell-Finishing Bench E2E-${tuesday}`));
  await page.waitForTimeout(300);
  await expect(page.getByRole("alertdialog")).toHaveCount(0);
  await expect(moved).toBeVisible();

  // The other press can: it asks why, and may be backed out of
  await moved.dragTo(page.getByTestId(`schedule-cell-Komori E2E-${tuesday}`));
  const dialog = page.getByRole("alertdialog");
  await dialog.getByRole("button", { name: "Keep it where it is" }).click();
  await expect(moved).toBeVisible();
  await moved.dragTo(page.getByTestId(`schedule-cell-Komori E2E-${tuesday}`));
  await dialog.getByPlaceholder("Why does the machine change?").fill("Heidelberg down for service");
  await dialog.getByRole("button", { name: "Move it" }).click();
  await expect(page.getByTestId(`schedule-cell-Komori E2E-${tuesday}`).getByTestId("schedule-step")).toContainText(job.jobCardNo);

  await seed.setMachineStatus("Komori E2E", 0);
  await page.reload();
  await page.getByRole("button", { name: "Next week" }).click();
  await page.getByTestId("tile-attention").click();
  await expect(page.getByTestId("schedule-attention")).toContainText("which is not in use", { timeout: 30000 });
});

test("two planners on one job: the second holds an older plan and is told to reload; nothing of the first's is lost", async ({ page, seed, pageAs, api }) => {
  const job = await seed.seedFloorJob();
  await release(page, job.id);
  await openSteps(page, job.id);
  const other = await pageAs(seed.token);
  await openSteps(other, job.id);
  await expect(dayField(other, 1)).toBeVisible();

  await dayField(page, 1).fill(ahead(5).iso);
  await expect(dayField(page, 1)).toHaveValue(ahead(5).iso);
  await expect.poll(async () => (await api.get(`/job-card-generate/${job.id}/operations`))[0].plannedDay).toBe(ahead(5).iso);

  await dayField(other, 2).fill(ahead(6).iso);
  await expect(other.getByText(/changed by someone else/i).first()).toBeVisible();
  expect((await api.get(`/job-card-generate/${job.id}/operations`))[1].plannedDay).toBeNull();
});

test("who only reads sees the plan and changes nothing", async ({ page, seed, pageAs }) => {
  const job = await seed.seedFloorJob();
  await release(page, job.id);
  await openSteps(page, job.id);
  await dayField(page, 1).fill(ahead(0).iso);
  await expect.poll(async () => dayField(page, 1).inputValue()).toBe(ahead(0).iso);
  await page.getByRole("tab", { name: "History" }).click();
  await expect(page.getByTestId("plan-history")).toContainText("day");

  const reader = await seed.createUser({ name: "Floor Reader", permissions: ["jobcardgenerate_read"] });
  const view = await pageAs(reader.token);
  await view.goto("/admin/manufacturing/job-schedule");
  const step = view.getByTestId("schedule-step").first();
  await expect(step).toBeVisible({ timeout: 30000 });
  await expect(step).toHaveAttribute("draggable", "false");
  await expect(view.getByTestId("schedule-unplanned").locator("input,select")).toHaveCount(0);
  await step.getByRole("link").click();
  await expect(view).toHaveURL(new RegExp(`/manufacturing/jobs/${job.id}`));
  await expect(stepsTable(view)).toBeVisible({ timeout: 30000 });
  await expect(stepsTable(view).locator("input,select,button")).toHaveCount(0);
});

test("two quick changes of one job on the board are the planner's own: both land, nobody is told someone else changed it", async ({ page, seed, api }) => {
  const job = await seed.seedFloorJob();
  await release(page, job.id);
  await page.goto("/admin/manufacturing/job-schedule");
  const pool = page.getByTestId("schedule-unplanned");
  await expect(pool.getByTestId("pool-step")).toHaveCount(5, { timeout: 30000 });
  await pool.getByRole("textbox", { name: `Day for ${job.jobCardNo} step 1` }).fill(ahead(2).iso);
  await pool.getByRole("textbox", { name: `Day for ${job.jobCardNo} step 2` }).fill(ahead(3).iso);
  await expect(pool.getByTestId("pool-step")).toHaveCount(3);
  await expect(page.getByText(/changed by someone else/i)).toHaveCount(0);
  const steps = await api.get(`/job-card-generate/${job.id}/operations`);
  expect(steps.slice(0, 2).map((s) => s.plannedDay)).toEqual([ahead(2).iso, ahead(3).iso]);
});

test("an open board shows what another person did, once it is looked at again", async ({ page, seed, api }) => {
  const job = await seed.seedFloorJob();
  await release(page, job.id);
  await page.goto("/admin/manufacturing/job-schedule");
  const pool = page.getByTestId("schedule-unplanned");
  await expect(pool.getByTestId("pool-step")).toHaveCount(5, { timeout: 30000 });
  const steps = await api.get(`/job-card-generate/${job.id}/operations`);
  await api.patch(`/job-card-generate/${job.id}/operations/${steps[0]._id}`, { plannedDay: ahead(2).iso });
  await page.evaluate(() => window.dispatchEvent(new Event("visibilitychange")));
  await expect(pool.getByTestId("pool-step")).toHaveCount(4);
  await expect(page.getByTestId("schedule-updated")).toBeVisible();
});

test("what could not be checked reads as not known, never as a nought", async ({ page, seed }) => {
  const job = await seed.seedFloorJob();
  await page.route("**/job-floor/signals*", (r) => r.fulfill({ status: 500, contentType: "application/json", body: "{}" }));
  await page.route("**/job-schedule/attention*", (r) => r.fulfill({ status: 500, contentType: "application/json", body: "{}" }));
  await page.goto("/admin/manufacturing/jobs");
  await expect(page.getByTestId("floor-unknown")).toBeVisible({ timeout: 30000 });
  await expect(page.getByTestId("tile-waiting")).toContainText("-");
  await expect(page.getByTestId("tile-waiting")).not.toContainText("0");
  await expect(page.getByTestId("floor-job").filter({ hasText: job.jobCardNo })).toContainText("Not checked");

  await page.goto("/admin/manufacturing/job-schedule");
  await page.getByTestId("tile-attention").click();
  await expect(page.getByTestId("schedule-attention")).toContainText("could not be read", { timeout: 30000 });
});

test("a release the server refuses says why on the page, whatever tab is open", async ({ page, seed }) => {
  const job = await seed.seedFloorJob();
  await page.goto(`/admin/manufacturing/jobs/${job.id}`);
  await expect(stage(page)).toBeVisible({ timeout: 30000 });
  await page.route("**/release", (r) => r.fulfill({ status: 409, contentType: "application/json", body: JSON.stringify({ status: false, message: "Paper reserved: 900 short" }) }));
  await page.getByRole("button", { name: "Release to the floor" }).click();
  await page.getByPlaceholder("Why release it as it stands?").fill("Inks are not set up here");
  await page.getByRole("alertdialog").getByRole("button", { name: "Release to the floor" }).click();
  await expect(page.getByRole("alertdialog")).toContainText("Paper reserved: 900 short");
  await expect(stage(page)).not.toHaveText(/Released/);
});

test("hold: a reason, the page and the list say so, the board marks it; resume clears it", async ({ page, seed }) => {
  const job = await seed.seedFloorJob();
  await release(page, job.id);
  await page.getByRole("button", { name: "Actions" }).click();
  await page.getByRole("menuitem", { name: "Put on hold" }).click();
  const dialog = page.getByRole("alertdialog");
  await dialog.getByPlaceholder("Why is it on hold?").fill("Client payment pending");
  await dialog.getByRole("button", { name: "Put on hold" }).click();
  await expect(stage(page)).toHaveText(/On hold/);
  await expect(page.getByRole("status")).toContainText("Client payment pending");

  await page.goto("/admin/manufacturing/jobs");
  await expect(page.getByTestId("tile-hold")).toContainText("1", { timeout: 30000 });
  const row = page.getByTestId("floor-job").filter({ hasText: job.jobCardNo });
  await expect(row).toContainText("Client payment pending");
  await row.click();
  await expect(stage(page)).toHaveText(/On hold/);
  await page.getByRole("button", { name: "Actions" }).click();
  await page.getByRole("menuitem", { name: "Resume" }).click();
  await expect(stage(page)).toHaveText(/Released/);
  await page.getByRole("tab", { name: "History" }).click();
  await expect(page.getByTestId("plan-history")).toContainText("Hold: on hold → running");
});

test("several ready jobs chosen and released at one go; the answer says what became of each", async ({ page, seed }) => {
  const job = await seed.seedFloorJob();
  await page.goto("/admin/manufacturing/jobs");
  const row = page.getByTestId("floor-job").filter({ hasText: job.jobCardNo });
  await expect(row).toContainText("Release it", { timeout: 30000 });
  await row.getByRole("checkbox").check({ force: true });
  await expect(page).toHaveURL(/manufacturing\/jobs$/);
  await page.getByTestId("release-bar").getByRole("button", { name: "Release selected" }).click();
  const dialog = page.getByRole("alertdialog");
  await dialog.getByPlaceholder("Why release them as they stand?").fill("Inks are not set up on this test plant");
  await dialog.getByRole("button", { name: "Release" }).click();
  await expect(page.getByTestId("release-result")).toContainText("1 released, 0 refused");
  await expect(row).toContainText("Released");
});

test("the order of a day: set in its dialog and by dragging; the days planned forward; the delivery date; the paper; the file", async ({ page, seed }) => {
  const job = await seed.seedFloorJob();
  await release(page, job.id);
  await openSteps(page, job.id);
  await page.getByRole("textbox", { name: "Plan from" }).fill(ahead(1).iso);
  await page.getByTestId("plan-forward").getByRole("button", { name: "Plan the days" }).click();
  await expect(page.getByTestId("plan-forward")).toHaveCount(0);
  await expect(dayField(page, 5)).toHaveValue(ahead(1).iso);
  await expect(page.getByTestId("job-print-sheet")).toBeHidden();
  await page.emulateMedia({ media: "print" });
  await expect(page.getByTestId("job-print-sheet")).toBeVisible();
  await expect(page.getByTestId("job-print-sheet")).toContainText("Heidelberg E2E");
  await page.emulateMedia({ media: "screen" });

  await page.getByRole("tab", { name: "Flow" }).click();
  await expect(page.getByTestId("job-rows")).toContainText(/\d{2} [A-Z][a-z]{2} \d{4}/);

  await page.goto("/admin/manufacturing/job-schedule");
  await expect(page.getByTestId("schedule-board")).toBeVisible({ timeout: 30000 });
  const open = page.getByRole("button", { name: new RegExp(`Run order Finishing Bench E2E ${ahead(1).iso}`) });
  await expect(open).toBeVisible();
  await open.click();
  const dialog = page.getByTestId("run-order");
  await expect(dialog.getByTestId("run-order-step")).toHaveCount(4);
  await expect(dialog.getByTestId("run-order-step").first()).toContainText("Guillotine");
  await dialog.getByRole("button", { name: `Move ${job.jobCardNo} later` }).first().click();
  await expect(dialog.getByTestId("run-order-step").first()).toContainText("Pasting");
  await dialog.getByRole("button", { name: "Save the order" }).click();
  await expect(dialog).toHaveCount(0);
  const cell = page.getByTestId(`schedule-cell-Finishing Bench E2E-${ahead(1).iso}`).getByTestId("schedule-step");
  await expect(cell.first()).toContainText("Pasting");
  await cell.nth(2).dragTo(cell.first());
  await expect(cell.first()).toContainText("Folding");
  await page.reload();
  await expect(cell.first()).toContainText("Folding", { timeout: 30000 });

  const download = page.waitForEvent("download");
  await page.getByRole("button", { name: "Download as Excel" }).click();
  expect((await download).suggestedFilename()).toMatch(/^job-schedule-.*\.xlsx$/);
});

test("someone with several plants chooses one, and the page asks for that plant; someone with one sees no choice", async ({ page, seed }) => {
  await seed.seedFloorJob();
  await page.goto("/admin/manufacturing/jobs");
  await expect(page.getByTestId("floor-job")).toHaveCount(1, { timeout: 30000 });
  await expect(page.getByRole("combobox", { name: "Plant" })).toHaveCount(0);

  const other = "bbbbbbbbbbbbbbbbbbbbbbbb";
  await page.route("**/job-floor/plants", (r) => r.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ status: true, data: [{ _id: "aaaaaaaaaaaaaaaaaaaaaaaa", name: "Ahmedabad" }, { _id: other, name: "Vapi" }] }) }));
  await page.goto("/admin/manufacturing/jobs");
  const asked = page.waitForRequest((r) => r.url().includes("/job-floor?") && r.url().includes(`plantId=${other}`));
  await page.getByRole("combobox", { name: "Plant" }).selectOption({ label: "Vapi" });
  await asked;
  await expect(page).toHaveURL(new RegExp(`plant=${other}`));
});

test("an order shows its delivery date: its date plus its ETC", async ({ page, seed }) => {
  await seed.seedOrderMasters();
  await page.goto("/admin/order-received/create");
  const today = new Date(Date.now() + 5.5 * 36e5).toISOString().slice(0, 10);
  const due = new Date(new Date(`${today}T00:00:00Z`).getTime() + 15 * 864e5);
  const words = new Intl.DateTimeFormat("en-IN", { timeZone: "UTC", day: "2-digit", month: "short", year: "numeric" }).format(due);
  await expect(page.getByTestId("order-delivery-date")).toHaveText(`Delivery date ${words}`, { timeout: 30000 });
});

test("at 1 AM a new order is today's, not yesterday's (the day in India, not in UTC)", async ({ page, seed }) => {
  await seed.seedOrderMasters();
  await page.clock.setFixedTime(new Date("2026-03-10T19:30:00Z")); // 11 Mar, 1:00 AM in India; still 10 Mar in UTC
  await page.goto("/admin/order-received/create");
  await expect(page.getByTestId("order-delivery-date")).toHaveText("Delivery date 26 Mar 2026", { timeout: 30000 });
});

test("the Job Card list and report: one status filter, the flow's statuses with their counts; refresh and Back keep it", async ({ page, seed }) => {
  const job = await seed.seedFloorJob();
  await seed.seedJobCard();
  await release(page, job.id);

  for (const path of ["/admin/job-card-generate", "/admin/jobcardschedullingreport"]) {
    await page.goto(path);
    const filter = page.getByTestId("job-status-filter");
    await expect(filter).toContainText("Open 1", { timeout: 30000 });
    await expect(filter).toContainText("Released 1");
    await expect(page.getByRole("button", { name: "Pending", exact: true })).toHaveCount(0);
    await expect(page.getByRole("option", { name: "Stock Shortfall" })).toHaveCount(0);
    const rows = page.locator("tbody tr");
    await expect(rows).toHaveCount(2);
    await page.getByTestId("job-status-released").click();
    await expect(rows).toHaveCount(1);
    await expect(rows.first()).toContainText(job.jobCardNo);
    await expect(rows.first()).toContainText(/released/i);
    await page.getByTestId("job-status-produced").click();
    await expect(page.getByText("Showing 1 to", { exact: false })).toHaveCount(0);
    await page.getByTestId("job-status-released").click();
    await page.reload();
    await expect(page.getByTestId("job-status-released")).toHaveAttribute("aria-pressed", "true", { timeout: 30000 });
    await expect(rows).toHaveCount(1);
  }
});

test("a job made with no press is not stuck: the press is chosen on its page, with its MR open, and it goes", async ({ page, seed }) => {
  const job = await seed.seedFloorJob({ noPress: true });
  await page.goto(jobTab(job.id, "steps"));
  await expect(page.getByRole("status")).toContainText("no press", { timeout: 30000 });
  await expect(page.getByRole("button", { name: "Release to the floor" })).toHaveCount(0);
  await page.getByRole("combobox", { name: "Press" }).selectOption({ label: "Heidelberg E2E" });
  await expect(page.getByRole("button", { name: "Release to the floor" })).toBeVisible();
  await expect(stepsTable(page).locator("tbody tr").first()).toContainText("Heidelberg E2E");
  await page.getByRole("button", { name: "Release to the floor" }).click();
  await page.getByPlaceholder("Why release it as it stands?").fill("Inks are not set up on this test plant");
  await page.getByRole("alertdialog").getByRole("button", { name: "Release to the floor" }).click();
  await expect(stage(page)).toHaveText(/Released/);
  await expect(page.getByTestId("job-press")).toHaveCount(0);
});

test("a plate ordered by phone: Mark Received on its page is what Release waits for; a wrong click is undone with a reason; a job on the floor keeps it", async ({ page, seed, api }) => {
  const job = await seed.seedFloorJob();
  const vendor = await api.post("/vendor", { vendorCode: "PARV0902", vendorName: "Shreeji Plates", phoneNo: "9876543210", email: "patelaryan2707+plates@gmail.com", officeAddress: "Naroda", status: 1 });
  const list = await api.get("/printing-plate?limit=20");
  const plate = (list?.data ?? list).find((p) => (p.jobCardNo?._id || p.jobCardNo) === job.sheetId) ?? (list?.data ?? list)[0];
  await page.goto(`/admin/printing-plate/update/${plate._id}`);
  const box = page.getByTestId("step-received");
  await expect(box).toContainText("Received: printing plate.", { timeout: 30000 });

  await box.getByRole("button", { name: "Undo" }).click();
  await expect(box.getByRole("button", { name: "Take Back" })).toBeDisabled();
  await box.getByRole("textbox").click();
  await page.keyboard.type("marked by mistake", { delay: 20 });
  await box.getByRole("button", { name: "Take Back" }).click();
  await expect(box).toContainText("Has the printing plate come in?");

  await page.goto(jobTab(job.id, "release"));
  await expect(page.getByText(/Still open: PS-/).first()).toBeVisible({ timeout: 30000 });
  await expect(page.getByRole("button", { name: "Release to the floor" })).toHaveCount(0);

  // The vendor chosen on the page goes with Mark Received
  await page.goto(`/admin/printing-plate/update/${plate._id}`);
  await page.getByText("Select Vendor Name").first().click({ force: true });
  await page.keyboard.type("Shreeji", { delay: 25 });
  await page.getByRole("menuitem", { name: /Shreeji Plates/ }).click();
  await box.getByRole("button", { name: "Mark Received" }).click();
  await expect(box).toContainText("Received: printing plate.");
  const saved = await api.get(`/printing-plate/${plate._id}`);
  const named = (saved?.data ?? saved).vendorName;
  expect(named?._id || named).toBe(vendor?.data?._id || vendor?._id);

  await release(page, job.id);
  await page.goto(`/admin/printing-plate/update/${plate._id}`);
  await box.getByRole("button", { name: "Undo" }).click();
  await box.getByRole("textbox").click();
  await page.keyboard.type("trying to go back", { delay: 20 });
  await box.getByRole("button", { name: "Take Back" }).click();
  await expect(page.getByText(/Can't take back PS-.* is released/).first()).toBeVisible();
  await expect(box).toContainText("Received: printing plate.");
});

test("a Job Card's Extra Sheet with No cut: saved, and the paper sheets follow", async ({ page, seed, api }) => {
  const card = await seed.seedJobCard();
  const before = await api.get(`/job-card-generate/${card.id}`);
  const sheets = Number((before?.data ?? before).jobSheetQuantity);
  await page.goto(`/admin/job-card-generate/update/${card.id}`);
  await page.locator(".chakra-switch").first().click();
  const extra = page.getByText("Extra Sheet", { exact: false }).first().locator('xpath=ancestor::div[contains(@class,"chakra-form-control")][1]').locator("input[type=number]");
  await extra.click();
  await page.keyboard.type("100", { delay: 30 });
  await page.getByText("1/1 (No cut)").locator("xpath=..").click();
  await page.getByRole("button", { name: "Update", exact: true }).click();
  await expect(page).not.toHaveURL(/update/, { timeout: 30000 });
  const after = await api.get(`/job-card-generate/${card.id}`);
  expect((after?.data ?? after)).toMatchObject({ wastage: 100, paperCut: 1, paperSheetQty: sheets + 100 });
});

test("whoever may raise an MR raises a Job Card's, from the list: not the Super Admin's alone", async ({ seed, pageAs }) => {
  const card = await seed.seedJobCard();
  const user = await seed.createUser({ name: "MR Raiser", permissions: ["materialRequisition_create", "materialRequisition_read", "jobcardgenerate_read"] });
  const page = await pageAs(user.token);
  await page.goto("/admin/job-card-generate?tab=open");
  const row = page.locator("tbody tr").filter({ hasText: card.jobCardNo }).first();
  await row.getByRole("button", { name: "Create Material Requisition" }).click();
  await expect(page).toHaveURL(/material-requisition/, { timeout: 30000 });
});

test("an open job on hold can't be released until it is resumed; Jobs on Floor shows the sheets from the store and the good sheets needed", async ({ page, seed }) => {
  const job = await seed.seedFloorJob();
  await page.goto(jobTab(job.id));
  await expect(page.getByRole("button", { name: "Release to the floor" })).toBeVisible({ timeout: 30000 });
  await page.getByRole("button", { name: "Actions" }).click();
  await page.getByRole("menuitem", { name: "Put on hold" }).click();
  const dialog = page.getByRole("alertdialog");
  await dialog.getByPlaceholder("Why is it on hold?").pressSequentially("Client payment pending");
  await dialog.getByRole("button", { name: "Put on hold" }).click();
  await expect(stage(page)).toHaveText(/On hold/);
  await expect(page.getByRole("status")).toContainText("Client payment pending");
  await expect(page.getByRole("button", { name: "Release to the floor" })).toHaveCount(0);

  await page.goto("/admin/manufacturing/jobs");
  const table = page.getByTestId("jobs-on-floor");
  await expect(table.getByRole("columnheader", { name: "Sheets From Store" })).toBeVisible({ timeout: 30000 });
  await expect(table.getByRole("columnheader", { name: "Good Sheets Needed" })).toBeVisible();

  await page.goto(jobTab(job.id));
  await page.getByRole("button", { name: "Actions" }).click();
  await page.getByRole("menuitem", { name: "Resume" }).click();
  await expect(page.getByRole("button", { name: "Release to the floor" })).toBeVisible({ timeout: 30000 });
  await expect(page.getByTestId("job-materials").getByRole("columnheader", { name: "Free Stock" })).toBeVisible();
});

test("what a job needs from the store shows on its Manufacturing page and its Job Card: needed, held, short", async ({ page, seed }) => {
  const job = await seed.seedFloorJob();
  await page.goto(jobTab(job.id));
  const table = page.getByTestId("job-materials");
  await expect(table).toContainText("Material for this job", { timeout: 30000 });
  await expect(table.getByTestId("job-material").first()).toContainText("Sheets");
  await page.goto(`/admin/job-card-generate/update/${job.id}`);
  await expect(page.getByTestId("job-materials").getByTestId("job-material").first()).toContainText("Sheets", { timeout: 30000 });
});

test("short ink stops a release; with the right to go on it asks why; the plant's rule is changed on Jobs on Floor", async ({ page, seed, api }) => {
  const job = await seed.seedFloorJob();
  // This test plant has no process inks, so the short ink comes from the check as the server gives it
  const short = "Inks and other materials: Short: Cyan 0.02 Kg";
  await page.route(`**/job-card-generate/${job.id}/ready-check`, async (route) => {
    const res = await route.fetch();
    const body = await res.json();
    await route.fulfill({ response: res, json: { ...body, data: { ...body.data, blocks: [short], warnings: [], overridable: true } } });
  });
  await page.goto(jobTab(job.id));
  await expect(page.getByRole("status")).toContainText("You can release it with a reason", { timeout: 30000 });
  await page.getByRole("button", { name: "Release to the floor" }).click();
  const dialog = page.getByRole("alertdialog");
  await expect(dialog).toContainText(short);
  await dialog.getByPlaceholder("Why release it as it stands?").pressSequentially("Ink arrives tomorrow morning");
  await dialog.getByRole("button", { name: "Release to the floor" }).click();
  await expect(stage(page)).toHaveText(/Released/);

  await page.goto("/admin/manufacturing/jobs");
  const rule = page.getByRole("combobox", { name: "Ink short at release" });
  await expect(rule).toHaveValue("block", { timeout: 30000 });
  await rule.selectOption({ label: "Only warn" });
  await expect.poll(async () => (await api.get("/job-floor/release-rule")).materialShort).toBe("warn");
  await page.reload();
  await expect(rule).toHaveValue("warn", { timeout: 30000 });
  await rule.selectOption({ label: "Stop the release" });
  await expect.poll(async () => (await api.get("/job-floor/release-rule")).materialShort).toBe("block");
});
