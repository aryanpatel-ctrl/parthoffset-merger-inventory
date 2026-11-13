/**
 * A job on the floor (manufacturing M1c; attacks of 2026-11-05), on its Manufacturing screens: Jobs on Floor and a job's own
 * page, up to its Release. What comes after Release (the schedule board, job work) was taken out on 2026-11-11, to be built
 * again from step 1.
 */
import { test, expect } from "./fixtures";

test.use({ locale: "en-IN", timezoneId: "Asia/Kolkata" });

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

test("unrelease asks why, says what goes, and puts the job back; who only sees the job has no Release", async ({ page, seed, pageAs }) => {
  const job = await seed.seedFloorJob();
  await release(page, job.id);
  await page.getByRole("button", { name: "Actions" }).click();
  await page.getByRole("menuitem", { name: "Unrelease" }).click();
  const dialog = page.getByRole("alertdialog");
  await expect(dialog).toContainText("Its steps go with it");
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

test("what could not be checked reads as not known, never as a nought", async ({ page, seed }) => {
  const job = await seed.seedFloorJob();
  await page.route("**/job-floor/signals*", (r) => r.fulfill({ status: 500, contentType: "application/json", body: "{}" }));
  await page.goto("/admin/manufacturing/jobs");
  await expect(page.getByTestId("floor-unknown")).toBeVisible({ timeout: 30000 });
  await expect(page.getByTestId("tile-waiting")).toContainText("-");
  await expect(page.getByTestId("tile-waiting")).not.toContainText("0");
  await expect(page.getByTestId("floor-job").filter({ hasText: job.jobCardNo })).toContainText("Not checked");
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

test("hold: a reason, the page and the list say so; resume clears it; its history says so", async ({ page, seed }) => {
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

test("a released job prints its steps for the floor; what it makes shows its delivery date", async ({ page, seed }) => {
  const job = await seed.seedFloorJob();
  await release(page, job.id);
  await openSteps(page, job.id);
  await expect(stepsTable(page).locator("input,select")).toHaveCount(0);
  await expect(page.getByTestId("job-print-sheet")).toBeHidden();
  await page.emulateMedia({ media: "print" });
  await expect(page.getByTestId("job-print-sheet")).toBeVisible();
  await expect(page.getByTestId("job-print-sheet")).toContainText("Heidelberg E2E");
  await page.emulateMedia({ media: "screen" });

  await page.getByRole("tab", { name: "Flow" }).click();
  await expect(page.getByTestId("job-rows")).toContainText(/\d{2} [A-Z][a-z]{2} \d{4}/);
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

// The system makes each Job Card's MR (its JMD, owner 2026-11-07): the old list's MR icon opens it, nobody raises one
test("a Job Card's MR is the system's: the list's MR icon opens it, for whoever may read MRs", async ({ seed, pageAs }) => {
  const card = await seed.seedJobCard();
  const user = await seed.createUser({ name: "MR Reader", permissions: ["materialRequisition_read", "jobcardgenerate_read"] });
  const page = await pageAs(user.token);
  await page.goto("/admin/job-card-generate?tab=open");
  const row = page.locator("tbody tr").filter({ hasText: card.jobCardNo }).first();
  await expect(row.getByRole("button", { name: "Create MR" })).toHaveCount(0);
  await row.getByRole("button", { name: "Open its MR" }).click();
  await expect(page).toHaveURL(/material-requisition\/[0-9a-f]{24}/, { timeout: 30000 });
  await expect(page.getByText(/JMD-/).first()).toBeVisible({ timeout: 30000 });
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

test("short ink stops a release for everyone: no Release button, it says what it waits for, and no rule to change", async ({ page, seed }) => {
  const job = await seed.seedFloorJob();
  // This test plant has no process inks, so the short ink comes from the check as the server gives it
  const short = "Inks and other materials: Short: Cyan 0.02 Kg";
  await page.route(`**/job-card-generate/${job.id}/ready-check`, async (route) => {
    const res = await route.fetch();
    const body = await res.json();
    await route.fulfill({ response: res, json: { ...body, data: { ...body.data, blocks: [short], warnings: [] } } });
  });
  await page.goto(jobTab(job.id));
  await expect(page.getByRole("status")).toContainText(short, { timeout: 30000 });
  await expect(page.getByRole("button", { name: "Release to the floor" })).toHaveCount(0);
  await page.goto("/admin/manufacturing/jobs");
  await expect(page.getByTestId("jobs-on-floor")).toBeVisible({ timeout: 30000 });
  await expect(page.getByRole("combobox", { name: "Ink short at release" })).toHaveCount(0);
});
