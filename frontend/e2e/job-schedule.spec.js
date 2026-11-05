/**
 * A job on the floor (manufacturing M1c, M1d; attacks of 2026-11-05): Release, a day typed by keyboard as a person types it,
 * a machine moved with a reason, the order of the steps, the plan's history, the board, two planners at once, a reader.
 * A date is typed key by key here on purpose: filling the field at once hid a bug a person meets at the first key.
 */
import { test, expect } from "./fixtures";

test.use({ locale: "en-IN", timezoneId: "Asia/Kolkata" });

const ahead = (days) => {
  const d = new Date(Date.now() + 5.5 * 36e5 + days * 864e5).toISOString().slice(0, 10);
  const [y, m, day] = d.split("-");
  return { iso: d, keys: `${day}${m}${y}` };
};
const openJob = async (page, id) => {
  await page.goto(`/admin/job-card-generate/update/${id}`);
  const box = page.getByTestId("job-card-release");
  await expect(box).toBeVisible({ timeout: 30000 });
  return box;
};
const release = async (box) => {
  // No process inks are set on this test plant: the release asks why it goes as it stands
  await box.getByRole("textbox", { name: "Reason" }).fill("Inks are not set up on this test plant");
  await box.getByRole("button", { name: "Release to the floor" }).click();
  await expect(box.getByTestId("job-card-flow-status")).toHaveText(/released/i);
  await expect(box.getByRole("textbox", { name: "Day for step 1" })).toBeVisible();
};
const dayField = (box, n) => box.getByRole("textbox", { name: `Day for step ${n}` });
const typeKeys = async (page, field, keys) => {
  await field.click({ position: { x: 12, y: 8 } });
  await page.keyboard.type(keys, { delay: 30 });
};
const clickAway = (box) => box.getByText("Job steps").first().click();

test("a day typed by keyboard: nothing sent until it is done, kept after a refresh; a half-typed year dropped; a past day refused", async ({ page, seed }) => {
  const job = await seed.seedFloorJob();
  const box = await openJob(page, job.id);
  await release(box);
  const sent = [];
  page.on("request", (r) => { if (r.method() === "PATCH" && r.url().includes("/operations/")) sent.push(JSON.parse(r.postData())); });

  await typeKeys(page, dayField(box, 1), ahead(5).keys);
  expect(sent).toEqual([]);
  await clickAway(box);
  await expect.poll(() => sent.length).toBe(1);
  expect(sent[0].plannedDay).toBe(ahead(5).iso);
  await expect(box.getByTestId("release-error")).toHaveCount(0);

  sent.length = 0;
  await typeKeys(page, dayField(box, 2), ahead(5).keys.slice(0, 6));
  await clickAway(box);
  await page.waitForTimeout(400);
  expect(sent).toEqual([]);
  await expect(dayField(box, 2)).toHaveValue("");

  await typeKeys(page, dayField(box, 2), "01012020");
  await page.keyboard.press("Enter");
  await expect(box.getByTestId("release-error")).toContainText("has passed");
  await expect(dayField(box, 2)).toHaveValue("");

  await page.reload();
  await expect(dayField(box, 1)).toHaveValue(ahead(5).iso, { timeout: 30000 });
});

test("a machine moved needs a reason, its time follows, the release stays seen; the order follows the job; the history says who and why", async ({ page, seed }) => {
  const job = await seed.seedFloorJob();
  const box = await openJob(page, job.id);
  await release(box);
  const rows = box.getByTestId("job-steps").locator("tbody tr");
  await expect(rows).toHaveCount(5);
  await expect(rows.nth(0)).toContainText("38 min");

  const machine = box.getByRole("combobox", { name: "Machine for step 1" });
  await machine.selectOption({ label: "Komori E2E" });
  await box.getByRole("button", { name: "Keep it where it is" }).click();
  await expect(machine.locator("option:checked")).toHaveText("Heidelberg E2E");
  await machine.selectOption({ label: "Komori E2E" });
  await box.getByRole("button", { name: "Move it" }).click();
  await expect(box.getByTestId("release-error")).toContainText("say why the machine changes");
  await box.getByRole("textbox", { name: "Why the machine changes" }).fill("Heidelberg down for service");
  await box.getByRole("button", { name: "Move it" }).click();
  await expect(rows.nth(0)).toContainText("changed after release");
  await expect(rows.nth(0)).toContainText("75 min");

  // Guillotine can't go above printing; pasting and folding are the planner's choice
  await box.getByRole("button", { name: "Move step 2 up" }).click();
  await expect(box.getByTestId("release-error")).toContainText("can't run before Printing");
  await box.getByRole("button", { name: "Move step 4 up" }).click();
  await expect(rows.nth(2)).toContainText("Folding");
  await expect(rows.nth(3)).toContainText("Pasting");

  await box.locator("[data-testid=plan-history] summary").click();
  const history = box.getByTestId("plan-history");
  await expect(history).toContainText("Heidelberg E2E → Komori E2E");
  await expect(history).toContainText("Reason: Heidelberg down for service");
  await expect(history).toContainText("Step order");

  await page.reload();
  await expect(box.getByRole("combobox", { name: "Machine for step 1" }).locator("option:checked")).toHaveText("Komori E2E", { timeout: 30000 });
  await expect(rows.nth(2)).toContainText("Folding");
});

test("the board: a step planned from the list, dragged to another day; over a machine's row it stays; a machine out of use needs attention", async ({ page, seed }) => {
  const job = await seed.seedFloorJob();
  await release(await openJob(page, job.id));
  // A day of this board's week that leaves another after it
  const monday = (() => { const d = new Date(`${ahead(0).iso}T00:00:00Z`); return new Date(d.getTime() + (7 - ((d.getUTCDay() + 6) % 7)) * 864e5).toISOString().slice(0, 10); })();
  const tuesday = new Date(new Date(`${monday}T00:00:00Z`).getTime() + 864e5).toISOString().slice(0, 10);
  await page.goto("/admin/manufacturing/job-schedule");
  await page.getByRole("button", { name: "Next week" }).click();
  await expect(page.getByTestId("schedule-board")).toBeVisible({ timeout: 30000 });
  const list = page.getByTestId("schedule-unplanned");
  await expect(list.locator("tbody tr")).toHaveCount(5);
  await list.getByRole("textbox", { name: `Day for ${job.jobCardNo} step 1` }).fill(monday);
  const planned = page.getByTestId(`schedule-cell-Heidelberg E2E-${monday}`).getByTestId("schedule-step");
  await expect(planned).toContainText(job.jobCardNo);
  await expect(list.locator("tbody tr")).toHaveCount(4);

  await planned.dragTo(page.getByTestId(`schedule-cell-Heidelberg E2E-${tuesday}`));
  await expect(page.getByTestId(`schedule-cell-Heidelberg E2E-${tuesday}`).getByTestId("schedule-step")).toBeVisible();
  await page.getByTestId(`schedule-cell-Heidelberg E2E-${tuesday}`).getByTestId("schedule-step").dragTo(page.getByTestId(`schedule-cell-Komori E2E-${tuesday}`));
  await page.waitForTimeout(400);
  await expect(page.getByTestId(`schedule-cell-Heidelberg E2E-${tuesday}`).getByTestId("schedule-step")).toBeVisible();

  await seed.setMachineStatus("Heidelberg E2E", 0);
  await page.reload();
  await expect(page.getByTestId("schedule-attention")).toContainText("which is not in use", { timeout: 30000 });
});

test("two planners on one job: the second holds an older plan and is told to reload; nothing of the first's is lost", async ({ page, seed, pageAs, api }) => {
  const job = await seed.seedFloorJob();
  const box = await openJob(page, job.id);
  await release(box);
  const other = await pageAs(seed.token);
  const otherBox = await openJob(other, job.id);
  await expect(dayField(otherBox, 1)).toBeVisible();

  await dayField(box, 1).fill(ahead(5).iso);
  await expect(dayField(box, 1)).toHaveValue(ahead(5).iso);
  await expect.poll(async () => (await api.get(`/job-card-generate/${job.id}/operations`))[0].plannedDay).toBe(ahead(5).iso);

  await dayField(otherBox, 2).fill(ahead(6).iso);
  await expect(other.getByText(/changed by someone else/i).first()).toBeVisible();
  expect((await api.get(`/job-card-generate/${job.id}/operations`))[1].plannedDay).toBeNull();
});

test("who only reads sees the plan and changes nothing; the job opens to read", async ({ page, seed, pageAs }) => {
  const job = await seed.seedFloorJob();
  const box = await openJob(page, job.id);
  await release(box);
  await dayField(box, 1).fill(ahead(0).iso);
  await expect.poll(async () => dayField(box, 1).inputValue()).toBe(ahead(0).iso);
  const reader = await seed.createUser({ name: "Floor Reader", permissions: ["jobcardgenerate_read"] });
  const view = await pageAs(reader.token);
  await view.goto("/admin/manufacturing/job-schedule");
  const step = view.getByTestId("schedule-step").first();
  await expect(step).toBeVisible({ timeout: 30000 });
  await expect(step).toHaveAttribute("draggable", "false");
  await expect(view.getByTestId("schedule-unplanned").locator("input,select")).toHaveCount(0);
  await step.getByRole("link").click();
  await expect(view).toHaveURL(new RegExp(`/job-card-generate/view/${job.id}`));
  const panel = view.getByTestId("job-card-release");
  await expect(panel.getByTestId("job-steps")).toBeVisible({ timeout: 30000 });
  await expect(panel.locator("input,select,button")).toHaveCount(0);
});
