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

test("the board: machines in the order of the work; a step planned from the pool, dragged to another day; over another machine's row it stays; a machine out of use needs attention", async ({ page, seed }) => {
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
  await page.getByRole("switch", { name: "Idle machines" }).or(page.getByLabel("Idle machines")).first().check({ force: true });
  await moved.dragTo(page.getByTestId(`schedule-cell-Komori E2E-${tuesday}`));
  await page.waitForTimeout(400);
  await expect(moved).toBeVisible();

  await seed.setMachineStatus("Heidelberg E2E", 0);
  await page.reload();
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
