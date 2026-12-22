/**
 * Production Jobs (backend/docs/manufacturing-erp-flow.md F2; ERPNext: the Work Order list and form): a ready job is
 * submitted to production from its page, its Operation Cards made; it is stopped with a reason, opened again, and taken
 * back to open with a reason, its Operation Cards cancelled. Every control is used through the screen.
 */
import { test, expect } from "./fixtures";

const status = (page) => page.getByTestId("job-status");

/** A job's row on the Shop Floor list */
const floorRow = (page, job) => page.locator("tbody tr").filter({ has: page.getByTestId(`floor-job-${job.jobCardNo}`) });
/** A sidebar link by its name */
const link = (page, name) => page.getByRole("link", { name, exact: true });
/** A job's row on the Work Orders list */
const jobRow = (page, job) => page.locator("tbody tr").filter({ has: page.getByTestId(`job-${job.jobCardNo}`) });

/** A job's Material Issue on 2 Issue Material (its row found by the job's number) */
const issueRow = (page, job) => page.locator("tbody tr").filter({ has: page.getByTestId(`issue-job-${job.jobCardNo}`) });
/**
 * Issue Material (owner 2026-11-17, as Work Orders): the Work Order's Send for material issue made a draft Material
 * Issue; its row's Actions › Edit opens it, to change what is sent (the tests send part of the paper)
 */
const issueMaterial = async (page, job) => {
  await page.goto("/admin/manufacturing/issue-material");
  await expect(issueRow(page, job)).toContainText("Draft", { timeout: 30_000 });
  await issueRow(page, job).getByRole("button", { name: "Actions" }).click();
  await page.getByRole("button", { name: "Edit" }).click();
  await expect(page).toHaveURL(/\/admin\/inventory\/material-issue\/edit\//);
  // The draft's own quantities are in the form before one is changed
  await expect(page.getByRole("row", { name: /Art Card - 300 GSM/ }).getByRole("spinbutton")).toHaveValue(/[1-9]/, { timeout: 30_000 });
};

test("a ready job is submitted to production, stopped, opened again and taken back to open, all from its page", async ({ page, seed }) => {
  const job = await seed.seedFloorJob();

  // The list (owner 2026-11-17: as Job Sheet Preparation, a tab per status): under All and Open; Actions › Edit opens it
  await page.goto("/admin/manufacturing/jobs");
  const row = jobRow(page, job);
  await expect(row).toBeVisible({ timeout: 30_000 });
  await expect(row).toContainText("Open");
  await row.getByRole("button", { name: "Actions" }).click();
  await page.getByRole("button", { name: "Edit" }).click();
  await expect(page).toHaveURL(new RegExp(`/admin/manufacturing/jobs/edit/${job.id}$`));
  await expect(status(page)).toHaveText("Open");
  // Its three steps (owner 2026-11-17): Open → Ready → Sent for material issue; ready, it stands at Ready, whose story is
  // its check. Only the Work Order: its Overview and Activity tabs, no cost, no side panel
  await expect(page.getByTestId("job-steps")).toHaveAttribute("data-step", "2");
  await expect(page.getByTestId("submit-check")).toContainText("Artworks approved");
  await expect(page.getByTestId("check-plan")).toHaveAttribute("data-state", "ok");
  await expect(page.getByRole("tab")).toHaveText(["Overview", "Activity"]);
  await expect(page.getByTestId("job-sidebar")).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Create" })).toHaveCount(0);
  // A step reached is touchable: Open tells when it was made; one not reached is not (owner 2026-11-17)
  await expect(page.getByRole("button", { name: "View Sent for material issue" })).toHaveCount(0);
  await page.getByRole("button", { name: "View Open" }).click();
  await expect(page.getByTestId("job-steps")).toHaveAttribute("data-viewed", "1");
  await expect(page.getByTestId("step-info-open")).toContainText("Its check passes");

  // Send for material issue: a warning asks its reason first; then a draft Material Issue waits on Issue Material
  await page.getByRole("button", { name: "Send for material issue" }).click();
  const dialog = page.getByRole("alertdialog");
  if (await dialog.isVisible().catch(() => false)) {
    await dialog.getByRole("textbox").fill("the client takes what comes");
    await dialog.getByRole("button", { name: "Send for material issue" }).click();
  }
  await expect(status(page)).toHaveText("Not started", { timeout: 30_000 });
  await expect(page.getByTestId("job-steps")).toHaveAttribute("data-step", "3");
  // Step 3's story: who sent it, and its draft Material Issue, which opens
  await expect(page.getByTestId("step-info-sent")).toContainText("Sent");
  await expect(page.getByTestId("job-issues")).toContainText(/MI-/);
  // Step 2's story now: the check as it was sent
  await page.getByRole("button", { name: "View Ready" }).click();
  await expect(page.getByTestId("submitted-check")).toBeVisible();
  await expect(page.getByRole("button", { name: "Start" })).toHaveCount(0);
  // It waits on Issue Material, its draft there
  await page.goto("/admin/manufacturing/issue-material");
  await expect(issueRow(page, job)).toContainText("Draft", { timeout: 30_000 });
  await page.goto(`/admin/manufacturing/jobs/edit/${job.id}`);

  // Stop with a reason, then Re-open
  await page.getByRole("button", { name: "Status" }).click();
  await page.getByRole("menuitem", { name: "Stop…" }).click();
  await page.getByRole("alertdialog").getByRole("textbox").fill("client payment pending");
  await page.getByRole("alertdialog").getByRole("button", { name: "Stop" }).click();
  await expect(status(page)).toHaveText("Stopped", { timeout: 30_000 });
  await expect(page.getByText("Stopped: client payment pending. Re-open it to go on.")).toBeVisible();
  await page.getByRole("button", { name: "Re-open" }).click();
  await expect(status(page)).toHaveText("Not started", { timeout: 30_000 });

  // Back to open with a reason: open again, its Operation Cards gone from its page
  await page.getByRole("button", { name: "Status" }).click();
  await page.getByRole("menuitem", { name: "Back to open…" }).click();
  await page.getByRole("alertdialog").getByRole("textbox").fill("press 1 is down this week");
  await page.getByRole("alertdialog").getByRole("button", { name: "Back to open" }).click();
  await expect(status(page)).toHaveText("Open", { timeout: 30_000 });
  // Back at Ready: step 3 is not reached any more, so it does not open
  await expect(page.getByTestId("job-steps")).toHaveAttribute("data-step", "2");
  await expect(page.getByRole("button", { name: "View Sent for material issue" })).toHaveCount(0);

  // The list again: open, under Open; the Not started tab leaves it out
  await page.goto("/admin/manufacturing/jobs");
  await page.getByTestId("jobs-tabs").getByRole("button", { name: "Open" }).click();
  await expect(jobRow(page, job)).toContainText("Open", { timeout: 30_000 });
  await page.getByTestId("jobs-tabs").getByRole("button", { name: "Not started" }).click();
  await expect(jobRow(page, job)).toHaveCount(0, { timeout: 30_000 });
});

test("An open job not ready yet: its Edit still has Send for material issue, which says what is missing; later steps do not open", async ({ page, seed }) => {
  // A Job Card with no MR made, no plate: its check blocks
  const card = await seed.seedJobCard();
  await page.goto(`/admin/manufacturing/jobs/edit/${card.id}`);
  await expect(status(page)).toHaveText("Open", { timeout: 30_000 });
  await expect(page.getByTestId("job-steps")).toHaveAttribute("data-step", "1");
  // Step 1 shows the check, what is missing marked
  await expect(page.getByTestId("step-info-open")).toContainText("Not ready yet");
  await expect(page.getByTestId("submit-check").locator('[data-state="block"]').first()).toBeVisible();
  // Ready and Sent are not reached: they do not open
  await expect(page.getByRole("button", { name: "View Ready" })).toHaveCount(0);
  await expect(page.getByRole("button", { name: "View Sent for material issue" })).toHaveCount(0);
  // The next step is there; pressed, it says why not, and nothing is sent
  await page.getByRole("button", { name: "Send for material issue" }).click();
  await expect(page.locator(".chakra-alert").filter({ hasText: "Not ready to send" }).first()).toBeVisible();
  await expect(status(page)).toHaveText("Open");
  // View reads only: no next step there, its Edit leads to it
  await page.goto(`/admin/manufacturing/jobs/${card.id}`);
  await expect(page.getByRole("button", { name: "Send for material issue" })).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Edit" })).toBeVisible({ timeout: 30_000 });
});

test("Start sends the job's material from the store into its work in process: the job is in process and its page shows what is there", async ({ page, seed }) => {
  const job = await seed.seedFloorJob();
  await page.goto(`/admin/manufacturing/jobs/edit/${job.id}`);
  await expect(status(page)).toHaveText("Open", { timeout: 30_000 });
  await page.getByRole("button", { name: "Send for material issue" }).click();
  const dialog = page.getByRole("alertdialog");
  if (await dialog.isVisible().catch(() => false)) {
    await dialog.getByRole("textbox").fill("the client takes what comes");
    await dialog.getByRole("button", { name: "Send for material issue" }).click();
  }
  await expect(status(page)).toHaveText("Not started", { timeout: 30_000 });

  // Issue Material: the job waits there; its one button opens the Material Issue form, its MR already chosen
  await issueMaterial(page, job);
  const row = page.getByRole("row", { name: /Art Card - 300 GSM/ });
  // The form fills its quantities once its data is in: typed after that, and seen kept, before Confirm
  await expect(row.getByRole("spinbutton")).not.toHaveValue("", { timeout: 30_000 });
  await row.getByRole("spinbutton").fill("400");
  await row.getByRole("spinbutton").press("Tab");
  await expect(row.getByRole("spinbutton")).toHaveValue("400");
  await page.getByRole("button", { name: "Confirm Issue" }).click();
  await expect(page).toHaveURL(/\/inventory\/material-issue\/[0-9a-f]{24}$/, { timeout: 30_000 });

  // The job: in process, its paper in its work in process
  await page.goto(`/admin/manufacturing/jobs/edit/${job.id}`);
  await expect(status(page)).toHaveText("In process", { timeout: 30_000 });
  // Its issue, issued, on its step 3; what is in its work in process is on the Leftovers / Material Issue pages
  await expect(page.getByTestId("job-steps")).toHaveAttribute("data-step", "3");
  await expect(page.getByTestId("job-issues")).toContainText("Issued");
  // On Issue Material its issue is Issued now, under the Issued tab, its Edit greyed out
  await page.goto("/admin/manufacturing/issue-material");
  await page.getByTestId("issue-tabs").getByRole("button", { name: "Issued", exact: true }).click();
  await expect(issueRow(page, job)).toContainText("Issued", { timeout: 30_000 });
  await page.getByTestId("issue-tabs").getByRole("button", { name: "Draft", exact: true }).click();
  await expect(issueRow(page, job)).toHaveCount(0, { timeout: 30_000 });
});

test("floor stock is used on the Production Floor (owner 2026-11-23): the entry says where the glue is; Ask the store makes the Store → Floor transfer; more than the floor has can't be entered", async ({ page, seed, api }) => {
  const job = await seed.seedFloorJob({ floorGlue: true, noFloorSupply: true });
  await page.goto(`/admin/manufacturing/jobs/edit/${job.id}`);
  await expect(status(page)).toHaveText("Open", { timeout: 30_000 });
  await page.getByRole("button", { name: "Send for material issue" }).click();
  const dialog = page.getByRole("alertdialog");
  if (await dialog.isVisible().catch(() => false)) {
    await dialog.getByRole("textbox").fill("the client takes what comes");
    await dialog.getByRole("button", { name: "Send for material issue" }).click();
  }
  await expect(status(page)).toHaveText("Not started", { timeout: 30_000 });
  // Its paper issued (a Store item reaches the floor for the job by a Material Issue)
  await issueMaterial(page, job);
  const row = page.getByRole("row", { name: /Art Card - 300 GSM/ });
  await expect(row.getByRole("spinbutton")).not.toHaveValue("", { timeout: 30_000 });
  await row.getByRole("spinbutton").fill("400");
  await row.getByRole("spinbutton").press("Tab");
  await page.getByRole("button", { name: "Confirm Issue" }).click();
  await expect(page).toHaveURL(/\/inventory\/material-issue\/[0-9a-f]{24}$/, { timeout: 30_000 });
  const ops = (await api.get(`/production-jobs/${job.id}`)).operations;
  // The printing's entry has no glue (a step shows only the floor stock it uses: the glue is the pasting's)
  const printing = ops.find((o) => o.seq === 1);
  await page.goto(`/admin/manufacturing/operation-cards/edit/${printing._id}`);
  await expect(page.getByTestId("opc-status")).toHaveText("Open", { timeout: 30_000 });
  await page.getByRole("button", { name: "Status" }).click();
  await page.getByRole("menuitem", { name: "New entry at the desk…" }).click();
  await expect(page.getByTestId("entry-dialog").getByLabel("Good")).toBeVisible({ timeout: 30_000 });
  await expect(page.getByTestId("floor-where-0")).toHaveCount(0);
  await page.getByTestId("entry-dialog").getByRole("button", { name: "Cancel" }).click();
  // The pasting's: the glue, in the store only
  const pasting = ops.find((o) => o.operation === "pasting");
  await page.goto(`/admin/manufacturing/operation-cards/edit/${pasting._id}`);
  await expect(page.getByTestId("opc-status")).toHaveText("Open", { timeout: 30_000 });
  await page.getByRole("button", { name: "Status" }).click();
  await page.getByRole("menuitem", { name: "New entry at the desk…" }).click();
  const entry = page.getByTestId("entry-dialog");
  // The glue is in the store only: none on the floor, said in red, with the store's figure
  const where = entry.getByTestId("floor-where-0");
  await expect(where).toContainText("On the floor 0 Kg", { timeout: 30_000 });
  await expect(where).toContainText("100 Kg");
  // More than the floor has: Save says so, Ask the store
  await entry.getByLabel(/^Used Carton Glue E2E/).fill("1");
  await entry.getByRole("button", { name: "Save entry" }).click();
  await expect(entry.getByTestId("entry-dialog-problems")).toContainText("1 Kg entered, the Production Floor has 0 Kg (Ask the store)");
  // Ask the store: its draft transfer, the glue on its way; nothing left to ask
  await entry.getByTestId("ask-store").click();
  await expect(entry.getByTestId("ask-store-answer")).toContainText("Asked the store: TRF-", { timeout: 30_000 });
  await expect(where).toContainText("on its way 2.5 Kg");
  await expect(entry.getByTestId("ask-store")).toHaveCount(0);
});

test("an Operation Card takes an entry from its page: the step's good, its status and the job's progress follow", async ({ page, seed, api }) => {
  const job = await seed.seedFloorJob();
  await page.goto(`/admin/manufacturing/jobs/edit/${job.id}`);
  await expect(status(page)).toHaveText("Open", { timeout: 30_000 });
  await page.getByRole("button", { name: "Send for material issue" }).click();
  const dialog = page.getByRole("alertdialog");
  if (await dialog.isVisible().catch(() => false)) {
    await dialog.getByRole("textbox").fill("the client takes what comes");
    await dialog.getByRole("button", { name: "Send for material issue" }).click();
  }
  await expect(status(page)).toHaveText("Not started", { timeout: 30_000 });
  await issueMaterial(page, job);
  const row = page.getByRole("row", { name: /Art Card - 300 GSM/ });
  // The form fills its quantities once its data is in: typed after that, and seen kept, before Confirm
  await expect(row.getByRole("spinbutton")).not.toHaveValue("", { timeout: 30_000 });
  await row.getByRole("spinbutton").fill("400");
  await row.getByRole("spinbutton").press("Tab");
  await expect(row.getByRole("spinbutton")).toHaveValue("400");
  await page.getByRole("button", { name: "Confirm Issue" }).click();
  await expect(page).toHaveURL(/\/inventory\/material-issue\/[0-9a-f]{24}$/, { timeout: 30_000 });

  // The job's first Operation Card, from Shop Floor › Operation Cards
  const firstCard = (await api.get(`/production-jobs/${job.id}`)).operations.find((o) => o.seq === 1);
  // Its Edit (owner 2026-11-17: View reads only; Edit has the next step, New entry, on top)
  await page.goto(`/admin/manufacturing/operation-cards/edit/${firstCard._id}`);
  await expect(page).toHaveURL(/\/admin\/manufacturing\/operation-cards\/(edit\/)?[0-9a-f]{24}/);
  await expect(page.getByTestId("opc-status")).toHaveText("Open", { timeout: 30_000 });
  await expect(page.getByTestId("opc-headline")).toContainText("Ready for 400 more");
  // No step bar (owner 2026-12-02): its four figures say where it stands
  await expect(page.getByTestId("opc-steps")).toHaveCount(0);
  await expect(page.getByTestId("opc-available")).toContainText("400");

  // New entry: more than it may take is held; 380 good is saved
  await page.getByRole("button", { name: "Status" }).click();
  await page.getByRole("menuitem", { name: "New entry at the desk…" }).click();
  const entry = page.getByTestId("entry-dialog");
  await entry.getByLabel("Good").fill("401");
  await expect(entry.getByTestId("entry-over")).toContainText("more than the 400 it may take");
  // Save is never greyed out: clicked, it says what to fix and marks the field (the dialog stays)
  await entry.getByRole("button", { name: "Save entry" }).click();
  await expect(entry.getByTestId("entry-dialog-problems")).toContainText("401 entered: more than the 400 it may take");
  await expect(entry.getByLabel("Good")).toHaveAttribute("aria-invalid", "true");
  // With edits, a click outside keeps the dialog
  await page.mouse.click(5, 5);
  await expect(entry).toBeVisible();
  await entry.getByLabel("Good").fill("380");
  // The step's input on top (owner 2026-12-02): the paper issued, used so far, what it may take now
  await expect(entry.getByTestId("entry-input-total")).toContainText("400");
  await expect(entry.getByTestId("entry-input-available")).toContainText("400");
  // Fully complete: all it may take is used, the waste worked out from the good (400 − 380), no reason asked
  await entry.getByLabel("Completion").selectOption("full");
  await expect(entry.getByTestId("entry-waste")).toHaveValue("20");
  await expect(entry.getByTestId("entry-input-this")).toContainText("380 good, 20 waste");
  await expect(entry.getByLabel(/Waste reason|Over waste reason/)).toHaveCount(0);
  // Partially complete: just the good (no input typed, no note); the waste is settled when fully complete
  await entry.getByLabel("Completion").selectOption("partial");
  await expect(entry.getByLabel("Input used")).toHaveCount(0);
  await expect(entry.getByText("Note", { exact: true })).toHaveCount(0);
  await expect(entry.getByTestId("entry-waste")).toHaveValue("0");
  await expect(entry.getByTestId("entry-words")).toContainText("Takes 380 of 400; 20 left");
  await entry.getByRole("button", { name: "Save entry" }).click();
  await expect(page.getByTestId("opc-status")).toHaveText("Work in progress", { timeout: 30_000 });
  await expect(page.getByTestId("opc-headline")).toContainText("Ready for 20 more");
  await expect(page.getByTestId("opc-available")).toContainText("20");
  await page.getByRole("tab", { name: /Entries/ }).click();
  await expect(page.getByTestId("entry-1")).toContainText("380");
  // Its Activity: the entry in the card's timeline (Phase 1: one timeline on every document)
  await page.getByRole("tab", { name: /Activity/ }).click();
  await expect(page.getByTestId("opc-activity")).toContainText(/entered 380 \w+ good \(entry 1\)/);
  await expect(page.getByTestId("opc-activity")).toContainText("created this from");

  // The board: the job on the floor, its card running
  await page.goto("/admin/manufacturing/home");
  await expect(page.getByTestId("stage-on_floor").getByTestId(`board-job-${job.jobCardNo}`)).toContainText("1 running", { timeout: 30_000 });

  // Its last entry, Fully complete: the rest of what it may take is waste, worked out (20 − 15), saved with no reason
  await page.goto(`/admin/manufacturing/operation-cards/edit/${firstCard._id}`);
  await expect(page.getByTestId("opc-available")).toContainText("20", { timeout: 30_000 });
  await page.getByRole("button", { name: "Status" }).click();
  await page.getByRole("menuitem", { name: "New entry at the desk…" }).click();
  const last = page.getByTestId("entry-dialog");
  // Fully complete chosen first: nothing filled in until the good is typed, and Save asks for it
  await last.getByLabel("Completion").selectOption("full");
  await expect(last.getByTestId("entry-waste")).toHaveValue("");
  await last.getByRole("button", { name: "Save entry" }).click();
  await expect(last.getByTestId("entry-dialog-problems")).toContainText("Enter what the step gave good");
  await last.getByLabel("Good").fill("15");
  await expect(last.getByTestId("entry-waste")).toHaveValue("5");
  await last.getByRole("button", { name: "Save entry" }).click();
  await expect(last).toHaveCount(0, { timeout: 30_000 });
  await expect.poll(async () => (await api.get(`/operation-cards/${firstCard._id}`)).totals.final, { timeout: 30_000 }).toBe(true);
  const done = await api.get(`/operation-cards/${firstCard._id}`);
  expect([done.totals.good, done.totals.waste, done.totals.notAccounted]).toEqual([395, 5, 0]);
});

test("Finish receives the job's pieces from its last step: a Production Receipt, its page, the job completed", async ({ page, seed, api }) => {
  // Its Quality Check lists each reading only with QC counts only off (default on since 2026-12-14)
  await api.put("/inventory/system-settings/manufacturing.qc_counts_only", { value: false });
  try {
    const job = await seed.seedFloorJob();
    // Submitted and its paper sent, through the screens
    await page.goto(`/admin/manufacturing/jobs/edit/${job.id}`);
    await expect(status(page)).toHaveText("Open", { timeout: 30_000 });
    await page.getByRole("button", { name: "Send for material issue" }).click();
    const ask = page.getByRole("alertdialog");
    if (await ask.isVisible().catch(() => false)) {
      await ask.getByRole("textbox").fill("the client takes what comes");
      await ask.getByRole("button", { name: "Send for material issue" }).click();
    }
    await expect(status(page)).toHaveText("Not started", { timeout: 30_000 });
    await issueMaterial(page, job);
    const paper = page.getByRole("row", { name: /Art Card - 300 GSM/ });
    await paper.getByRole("spinbutton").fill("400");
    await paper.getByRole("spinbutton").press("Tab");
    await page.getByRole("button", { name: "Confirm Issue" }).click();
    await expect(page).toHaveURL(/\/inventory\/material-issue\/[0-9a-f]{24}$/, { timeout: 30_000 });
    // Each step entered, as the floor's supervisor types them
    const ops = (await api.get(`/production-jobs/${job.id}`)).operations;
    // Each step's last entry (Fully complete): a Production Receipt is made once every process is complete
    // and the floor stock it used (owner 2026-12-13: a final entry says it; its share here)
    // The final flow (owner 2026-12-14): a step takes what the step before sent on its WIP Transfer, its output waits for
    // its in-process check when the Process Master asks one, then goes on to the next step on a WIP Transfer
    for (const [i, op] of ops.entries()) {
      for (const m of (await api.get(`/wip-transfers/opc/${op._id}`)).filter((x) => x.status === "in_transit" && String(x.to?._id ?? x.to) === String(op._id))) {
        await api.post(`/wip-transfers/${m._id ?? m.id}/receive`, {});
      }
      const f = await api.get(`/operation-cards/${op._id}/entry-form`);
      const materials = (f.floorStock ?? []).filter((l) => l.own && Number(l.stillToUse) > 0).map((l) => ({ mrLineId: l._id ?? l.mrLineId, quantity: Number(l.share) }));
      await api.post(`/operation-cards/${op._id}/entries`, { good: 380, final: true, materials });
      const card = await api.get(`/operation-cards/${op._id}`);
      if (card.check?.required && card.check.state !== "accepted") {
        const qc = await api.get(`/process-quality-checks/opc/${op._id}/form`);
        const checks = (qc.checks ?? []).map((c) => (qc.marks ? { parameter: c.parameter, result: "pass", note: null }
          : { parameter: c.parameter, readings: c.numeric ? [String(c.min ?? c.max ?? 1)] : undefined, value: c.expected ?? null, manual: !!c.manual, result: c.manual ? "pass" : undefined, note: null }));
        for (const r of (qc.flow && qc.requests?.length ? qc.requests : [null])) {
          await api.post(`/process-quality-checks/opc/${op._id}`, { inspectionDate: qc.today, sampleSize: 1, note: "", checks, ...(r ? { requestId: r._id ?? r.id, accepted: r.quantity, rejected: 0, rework: 0, onHold: 0 } : {}) });
        }
      }
      if (i < ops.length - 1) {
        const tf = await api.get(`/wip-transfers/opc/${op._id}/form`);
        if (Number(tf.available) > 0) await api.post(`/wip-transfers/opc/${op._id}`, {});
      }
    }

    // Owner 2026-12-02 (ERPNext: Finish makes a draft Manufacture entry): every step complete, the Work Order's Send to
    // Production Receipt makes the receipt as a draft; on its page the last receipt ticked, the scrap weighed, then Submit
    await page.goto(`/admin/manufacturing/jobs/edit/${job.id}`);
    await expect(page.getByTestId("job-status")).toHaveText("In process", { timeout: 30_000 });
    await expect(page.getByRole("button", { name: "Finish", exact: true })).toHaveCount(0);
    await page.getByRole("button", { name: "Send to Production Receipt" }).click();
    await expect(page).toHaveURL(/\/manufacturing\/receipts\/edit\/[0-9a-f]{24}$/, { timeout: 30_000 });
    const receiptUrl = page.url();
    await expect(page.getByTestId("prd-pieces")).toContainText("380");
    // Nothing moves on a draft: the job is still in process
    expect((await api.get(`/production-jobs/${job.id}`)).status).toBe("in_process");
    if (!(await page.getByTestId("prd-final").locator("input").isChecked())) await page.getByTestId("prd-final").locator("span").first().click();
    // The bin weighed: 2.5 Kg of scrap to the scrap yard
    await page.getByTestId("prd-scrap").fill("2.5");
    await page.getByRole("button", { name: "Save", exact: true }).click();
    await page.getByRole("button", { name: "Submit", exact: true }).click();
    await expect(page.getByTestId("prd-status")).toHaveText("Submitted", { timeout: 30_000 });
    await expect(page.getByTestId("prd-pieces")).toContainText("380");
    await expect(page.getByTestId("prd-scrap")).toContainText("2.5 Kg");
    const receiptNo = (await page.getByRole("heading", { level: 1 }).textContent()).trim();
    // Received: the job completed; its receipt listed under Production Receipts
    await page.goto(`/admin/manufacturing/jobs/edit/${job.id}`);
    await expect(page.getByTestId("job-status")).toHaveText("Completed", { timeout: 30_000 });
    await page.goto("/admin/manufacturing/receipts");
    await expect(page.getByTestId(`receipt-${receiptNo}`)).toBeVisible({ timeout: 30_000 });
    await page.goto(receiptUrl);
    await expect(page.getByTestId("prd-status")).toHaveText("Submitted", { timeout: 30_000 });

    // Its Quality Check (F6): every check passes, all 380 accepted
    await page.getByRole("button", { name: "Quality Check" }).click();
    const qc = page.getByTestId("qc-dialog");
    // Its product on the default carton checks (no check list for its category), all 380 accepted
    await expect(qc.getByTestId("qc-product-1")).toContainText("380 received");
    await expect(qc.getByTestId("qc-readings-1")).toContainText("Print and colour against the OK sheet");
    // Each check by hand is marked (owner 2026-11-26: none passes by itself)
    await expect(qc.getByTestId("qc-readings-1")).toContainText("Not checked");
    for (const box of await qc.getByLabel(/^Result: /).all()) await box.selectOption("pass");
    await qc.getByRole("button", { name: "Save decision" }).click();
    await expect(page.getByTestId("prd-check")).toHaveText(/FQC-\d{4}-\d{4}/, { timeout: 30_000 });
    await page.getByTestId("prd-check").click();
    await expect(page.getByTestId("fqc-status")).toHaveText("Decided", { timeout: 30_000 });
    await expect(page.getByTestId("fqc-accepted")).toContainText("380");

    // The Scrap Yard: the receipt's 2.5 Kg came in; 1 Kg sold
    await page.goto("/admin/manufacturing/scrap");
    await expect(page.getByTestId("yard-received")).toContainText(receiptNo, { timeout: 30_000 });
    await page.getByRole("button", { name: "New Scrap Sale" }).click();
    const sale = page.getByTestId("scrap-sale-dialog");
    await sale.getByLabel("Quantity (Kg)").fill("1");
    await sale.getByLabel("Price a Kg").fill("22");
    await sale.getByLabel("Buyer").fill("Shree Kabadi");
    await sale.getByRole("button", { name: "Sell" }).click();
    await expect(page.getByTestId("yard-sales")).toContainText("Shree Kabadi", { timeout: 30_000 });
  } finally {
    await api.put("/inventory/system-settings/manufacturing.qc_counts_only", { value: true });
  }
});

test("A job closed short with its paper in its work in process: Close waits for Return Components, then closes, final (no Re-open)", async ({ page, seed }) => {
  const job = await seed.seedFloorJob();
  await page.goto(`/admin/manufacturing/jobs/edit/${job.id}`);
  await expect(status(page)).toHaveText("Open", { timeout: 30_000 });
  await page.getByRole("button", { name: "Send for material issue" }).click();
  const ask = page.getByRole("alertdialog");
  if (await ask.isVisible().catch(() => false)) {
    await ask.getByRole("textbox").fill("the client takes what comes");
    await ask.getByRole("button", { name: "Send for material issue" }).click();
  }
  await expect(status(page)).toHaveText("Not started", { timeout: 30_000 });
  await issueMaterial(page, job);
  const paper = page.getByRole("row", { name: /Art Card - 300 GSM/ });
  await paper.getByRole("spinbutton").fill("400");
  await paper.getByRole("spinbutton").press("Tab");
  await page.getByRole("button", { name: "Confirm Issue" }).click();
  await expect(page).toHaveURL(/\/inventory\/material-issue\/[0-9a-f]{24}$/, { timeout: 30_000 });

  // The client cut the order: Status ▾ Close… is refused while its paper is still in its work in process
  await page.goto(`/admin/manufacturing/jobs/edit/${job.id}`);
  await expect(status(page)).toHaveText("In process", { timeout: 30_000 });
  await page.getByRole("button", { name: "Status" }).click();
  await page.getByRole("menuitem", { name: "Close…" }).click();
  const close = page.getByTestId("close-dialog");
  await expect(close.getByTestId("close-blocks")).toContainText("Art Card - 300 GSM");
  await expect(close.getByTestId("close-blocks")).toContainText("send them back first (Status › Return Components)");
  await close.getByRole("button", { name: "Not now" }).click();
  await expect(close).toHaveCount(0);

  // ERPNext's Return Components (owner 2026-12-02): Status ▾ Return Components… sends the leftovers back to the store
  await page.getByRole("button", { name: "Status" }).click();
  await page.getByRole("menuitem", { name: "Return Components…" }).click();
  const back = page.getByRole("alertdialog");
  await expect(back.getByTestId("leftovers-form")).toContainText("Art Card - 300 GSM");
  await back.getByRole("textbox").fill("order cut by the client");
  await back.getByRole("button", { name: "Return" }).click();
  await expect(back).toHaveCount(0, { timeout: 30_000 });

  // Now it closes short: its untouched Operation Cards are cancelled
  await page.getByRole("button", { name: "Status" }).click();
  await page.getByRole("menuitem", { name: "Close…" }).click();
  await expect(close.getByTestId("close-does")).toContainText("Operation Cards are cancelled");
  await expect(close.getByTestId("close-figures")).toContainText("Pieces to make");
  await close.getByRole("textbox").fill("order cut by the client");
  await close.getByRole("button", { name: "Close job" }).click();
  await expect(status(page)).toHaveText("Closed", { timeout: 30_000 });
  await expect(page.getByTestId("job-headline")).toContainText("Closed: order cut by the client");
  // A closed job is final: no Re-open
  await page.goto(`/admin/manufacturing/jobs/edit/${job.id}`);
  await expect(status(page)).toHaveText("Closed", { timeout: 30_000 });
  await expect(page.getByTestId("job-closure")).toContainText("Pieces to make");
  await expect(page.getByRole("button", { name: "Re-open" })).toHaveCount(0);
});

test("A machine stopped: a Downtime Entry from its Operation Card, ended, in the list and the Downtime Analysis", async ({ page, seed, api }) => {
  const job = await seed.seedFloorJob();
  const reason = `Paper jam E2E ${Date.now() % 100000}`;
  await api.post("/inventory/reasons", { kind: "downtime", code: `JAM${Date.now() % 100000}`, label: reason });
  await api.post(`/production-jobs/${job.id}/submit`, { reason: "the client takes what comes" });
  const printing = (await api.get(`/production-jobs/${job.id}`)).operations.find((o) => o.operation === "printing");

  // From its Operation Card's machine console: Report downtime, its workstation and card filled in
  await page.goto(`/admin/manufacturing/operation-cards/edit/${printing._id}`);
  await expect(page.getByTestId("opc-status")).toBeVisible({ timeout: 30_000 });
  // Owner 2026-12-03: no Report downtime button on the card (only Start, Pause, Complete): a Downtime Entry names its card
  await page.goto(`/admin/manufacturing/downtime/new?opcId=${printing._id}`);
  await expect(page.getByLabel("Workstation")).toHaveValue(job.press, { timeout: 30_000 });
  await expect(page.getByLabel("Operation Card")).toHaveValue(printing._id);
  await page.getByLabel("Stop reason").selectOption({ label: reason });
  await page.getByLabel("From").fill("2026-11-14T09:00");
  await page.getByRole("button", { name: "Start downtime" }).click();

  // Started with no end: the machine is down now; Stop downtime ends it (now, or a time typed)
  await expect(page).toHaveURL(/\/manufacturing\/downtime\/edit\/[0-9a-f]{24}$/, { timeout: 30_000 });
  await expect(page.getByTestId("dte-status")).toHaveText("Down now");
  await expect(page.getByTestId("dte-headline")).toContainText("is down since 2026-11-14 09:00");
  await expect(page.getByLabel("Remarks")).toHaveCount(0);
  await page.getByRole("button", { name: "Stop downtime" }).click();
  await page.getByTestId("end-downtime-dialog").getByLabel("Ran again at").fill("2026-11-14T10:30");
  await page.getByTestId("end-downtime-dialog").getByRole("button", { name: "Stop downtime" }).click();
  await expect(page.getByTestId("dte-status")).toHaveText("Ended", { timeout: 30_000 });
  const number = (await page.getByRole("heading", { level: 1 }).textContent()).trim();

  // In the list, and in the analysis by workstation and reason
  await page.goto("/admin/manufacturing/downtime");
  await expect(page.locator("tbody tr").filter({ has: page.getByTestId(`dte-${number}`) })).toContainText(reason, { timeout: 30_000 });
  await page.goto("/admin/manufacturing/downtime-analysis");
  await page.getByLabel("From").fill("2026-11-14");
  await expect(page.getByTestId("dta-machine-Heidelberg E2E")).toContainText(reason, { timeout: 30_000 });
  await expect(page.getByTestId("dta-reasons")).toContainText(reason);
  // Each entry, as ERPNext's Downtime Analysis lists them
  await expect(page.getByTestId("dta-list")).toContainText(reason);
});

test("The manufacturing reports a sent job shows in; no cost anywhere for now (owner 2026-11-17)", async ({ page, seed, api }) => {
  const job = await seed.seedFloorJob();
  await api.post(`/production-jobs/${job.id}/submit`, { reason: "the client takes what comes" });
  await page.goto(`/admin/manufacturing/jobs/edit/${job.id}`);
  await expect(page.getByTestId("job-status")).toHaveText("Not started", { timeout: 30_000 });
  await expect(page.getByText("Cost", { exact: true })).toHaveCount(0);

  // Manufacturing Reports: the job in the Production Jobs summary, its steps in the Operation Card summary
  await page.goto("/admin/manufacturing/reports/jobs");
  await expect(page.getByTestId("report-jobs-rows")).toContainText(job.jobCardNo, { timeout: 30_000 });
  // One full-width page, the report picked from its Report dropdown (decision 40)
  await page.getByTestId("report-picker").selectOption("operations");
  await expect(page).toHaveURL(/\/manufacturing\/reports\/operations$/);
  await expect(page.getByTestId("report-operations-rows")).toContainText(job.jobCardNo, { timeout: 30_000 });
});

test("Rework and reprint: a corrective card from a step's page, a reprint from the job's page", async ({ page, seed, api }) => {
  const job = await seed.seedFloorJob();
  const reason = `Colour off E2E ${Date.now() % 100000}`;
  await api.post("/inventory/reasons", { kind: "reprint", code: `RP${Date.now() % 100000}`, label: reason });
  // Submitted and started through the screens, as Finish's test
  await page.goto(`/admin/manufacturing/jobs/edit/${job.id}`);
  await expect(status(page)).toHaveText("Open", { timeout: 30_000 });
  await page.getByRole("button", { name: "Send for material issue" }).click();
  const ask = page.getByRole("alertdialog");
  if (await ask.isVisible().catch(() => false)) {
    await ask.getByRole("textbox").fill("the client takes what comes");
    await ask.getByRole("button", { name: "Send for material issue" }).click();
  }
  await expect(status(page)).toHaveText("Not started", { timeout: 30_000 });
  await issueMaterial(page, job);
  const paper = page.getByRole("row", { name: /Art Card - 300 GSM/ });
  await paper.getByRole("spinbutton").fill("400");
  await paper.getByRole("spinbutton").press("Tab");
  await page.getByRole("button", { name: "Confirm Issue" }).click();
  await expect(page).toHaveURL(/\/inventory\/material-issue\/[0-9a-f]{24}$/, { timeout: 30_000 });
  const printing = (await api.get(`/production-jobs/${job.id}`)).operations.find((o) => o.operation === "printing");
  await api.post(`/operation-cards/${printing._id}/entries`, { good: 380 });

  // Its printing step's Edit: Create ▾ Corrective Operation Card, 20 sheets printed again
  await page.goto(`/admin/manufacturing/operation-cards/edit/${printing._id}`);
  await expect(page.getByTestId("opc-status")).toHaveText("Work in progress", { timeout: 30_000 });
  await page.getByRole("button", { name: "Create" }).click();
  await page.getByRole("menuitem", { name: "Corrective Operation Card" }).click();
  const dialog = page.getByTestId("corrective-dialog");
  await dialog.getByLabel(/Sheets to rework/).fill("20");
  await dialog.getByLabel("Why").fill("ink set-off on 20 sheets");
  await dialog.getByRole("button", { name: "Make card" }).click();
  await expect(page.getByTestId("opc-headline")).toContainText("Corrective card: reworks 20 Sheets", { timeout: 30_000 });

  // The job's page: Status ▾ Reprint…, 40 sheets with its reason
  await page.goto(`/admin/manufacturing/jobs/edit/${job.id}`);
  await expect(status(page)).toHaveText("In process", { timeout: 30_000 });
  await page.getByRole("button", { name: "Status" }).click();
  await page.getByRole("menuitem", { name: "Reprint…" }).click();
  const reprint = page.getByTestId("reprint-dialog");
  await reprint.getByLabel("Printing sheets to reprint").fill("40");
  await reprint.getByLabel("Why").selectOption({ label: reason });
  await reprint.getByRole("button", { name: "Ask the reprint" }).click();
  await expect(page.getByTestId("job-reprints")).toContainText(reason, { timeout: 30_000 });
});

test("Machine Planning: a job submitted is booked on its machines; its bar opens its card; a holiday added; a machine's own working hours", async ({ page, seed, api }) => {
  const job = await seed.seedFloorJob();
  await api.post(`/production-jobs/${job.id}/submit`, { reason: "the client takes what comes" });
  const printing = (await api.get(`/production-jobs/${job.id}`)).operations.find((o) => o.operation === "printing");
  expect(printing.plannedStart).toBeTruthy();
  const day = new Date(printing.plannedStart).toLocaleDateString("en-CA", { timeZone: "Asia/Kolkata" });
  await page.goto("/admin/manufacturing/planning");
  await page.getByLabel("From").fill(day);
  const bar = page.getByTestId(`booking-${printing.number}`);
  await expect(bar).toContainText(job.jobCardNo, { timeout: 30_000 });
  await bar.click();
  await expect(page).toHaveURL(new RegExp(`/manufacturing/operation-cards/${printing._id}$`));
  await expect(page.getByTestId("opc-booked")).not.toContainText("Not booked", { timeout: 30_000 });

  // A holiday of the plant, shown on the board's left
  await page.goto("/admin/manufacturing/planning");
  const holidayDay = `2027-01-${String(10 + (Date.now() % 18)).padStart(2, "0")}`;
  await page.getByLabel("Holiday day").fill(holidayDay);
  await page.getByLabel("Holiday name").fill("E2E holiday");
  await page.getByRole("button", { name: "Add holiday" }).click();
  await expect(page.getByTestId(`holiday-${holidayDay}`)).toBeVisible({ timeout: 30_000 });

  // The press's own working hours, set from its row (ERPNext: the Workstation's working hours); then the plant's shifts again
  await expect(page.getByTestId("planning-sidebar")).toContainText("min between operations");
  const press = printing.machineName;
  await page.getByRole("button", { name: `Hours of ${press}` }).click();
  const hours = page.getByTestId("hours-dialog");
  await hours.getByLabel("Row 1 from").fill("09:00");
  await hours.getByLabel("Row 1 to").fill("13:00");
  await hours.getByRole("button", { name: "+ Add row" }).click();
  await hours.getByLabel("Row 2 from").fill("12:00");
  await hours.getByLabel("Row 2 to").fill("15:00");
  await hours.getByRole("button", { name: "Save hours" }).click();
  await expect(page.getByText(/Rows 1 and 2 overlap/).first()).toBeVisible({ timeout: 30_000 });
  await hours.getByLabel("Row 2 from").fill("14:00");
  await hours.getByLabel("Row 2 to").fill("18:00");
  await hours.getByRole("button", { name: "Save hours" }).click();
  await expect(page.getByTestId(`hours-${press}`)).toHaveText("09:00–13:00, 14:00–18:00", { timeout: 30_000 });
  await page.getByRole("button", { name: `Hours of ${press}` }).click();
  await hours.getByRole("button", { name: "Remove row 2" }).click();
  await hours.getByRole("button", { name: "Remove row 1" }).click();
  await hours.getByRole("button", { name: "Use the plant's shifts" }).click();
  await expect(page.getByTestId(`hours-${press}`)).toHaveText("plant shifts", { timeout: 30_000 });
});

/** Start (or Resume) pressed; the operator chosen when the plant asks one (ERPNext: Start Job asks the employee) */
const pressStart = async (page, button) => {
  await button.click();
  const ask = page.getByTestId("start-dialog");
  if (await ask.waitFor({ state: "visible", timeout: 3_000 }).then(() => true).catch(() => false)) {
    // The dialog also asks the run size (filled with what may be taken); the operator only where floor people are set up
    const operator = ask.getByLabel("Operator");
    if (await operator.count()) await operator.selectOption({ index: 1 });
    await ask.getByRole("button", { name: /^(Start|Resume)$/ }).click();
  }
};

test("All taken (owner 2026-12-04, OPC-2026-27-0122): a first step that took all its planned sheets but was completed partly is In process, says so, and its Complete closes it", async ({ page, seed, api }) => {
  const job = await seed.seedFloorJob();
  await page.goto(`/admin/manufacturing/jobs/edit/${job.id}`);
  await expect(status(page)).toHaveText("Open", { timeout: 30_000 });
  await page.getByRole("button", { name: "Send for material issue" }).click();
  const ask = page.getByRole("alertdialog");
  if (await ask.isVisible().catch(() => false)) {
    await ask.getByRole("textbox").fill("the client takes what comes");
    await ask.getByRole("button", { name: "Send for material issue" }).click();
  }
  await expect(status(page)).toHaveText("Not started", { timeout: 30_000 });
  const ops = (await api.get(`/production-jobs/${job.id}`)).operations.filter((o) => o.status !== "cancelled").sort((a, b) => a.seq - b.seq);
  const first = ops[0];
  const planned = Number((await api.get(`/operation-cards/${first._id}`)).plannedIn);
  await issueMaterial(page, job);
  const paper = page.getByRole("row", { name: /Art Card - 300 GSM/ });
  await paper.getByRole("spinbutton").fill(String(planned));
  await paper.getByRole("spinbutton").press("Tab");
  await page.getByRole("button", { name: "Confirm Issue" }).click();
  await expect(page).toHaveURL(/\/inventory\/material-issue\/[0-9a-f]{24}$/, { timeout: 30_000 });
  // On its machine: started and completed partly with all it was planned to take
  const operatorId = (await api.get(`/operation-cards/${first._id}/entry-form`)).people?.[0]?._id ?? null;
  await api.post(`/operation-cards/${first._id}/in-house`, {}).catch(() => null);
  await api.post(`/operation-cards/${first._id}/start`, { operatorId });
  await api.post(`/operation-cards/${first._id}/complete`, { good: planned, waste: [], final: false });

  await page.goto(`/admin/manufacturing/operation-cards/edit/${first._id}`);
  await expect(page.getByTestId("opc-console-state")).toHaveText("In process", { timeout: 30_000 });
  await expect(page.getByText(/Everything it was planned to take .* is taken: press Complete to close this step/)).toBeVisible();
  await page.getByTestId("opc-complete-rest").click();
  const dialog = page.getByTestId("entry-dialog");
  await dialog.getByRole("button", { name: "Save entry" }).click();
  await expect(page.getByTestId("opc-console-state")).toHaveText("Completed", { timeout: 30_000 });
  await expect(page.getByText(/It takes no more/)).toBeVisible();
  expect((await api.get(`/operation-cards/${first._id}`)).status).toBe("completed");
});

test("Raw material tab (owner 2026-12-04): the job's material issued and used, each step's waste by reason; Ask more material makes a draft MR listed with its reason; its Entries tab says it", async ({ page, seed, api }) => {
  const job = await seed.seedFloorJob();
  await page.goto(`/admin/manufacturing/jobs/edit/${job.id}`);
  await expect(status(page)).toHaveText("Open", { timeout: 30_000 });
  await page.getByRole("button", { name: "Send for material issue" }).click();
  const ask = page.getByRole("alertdialog");
  if (await ask.isVisible().catch(() => false)) {
    await ask.getByRole("textbox").fill("the client takes what comes");
    await ask.getByRole("button", { name: "Send for material issue" }).click();
  }
  await expect(status(page)).toHaveText("Not started", { timeout: 30_000 });
  await issueMaterial(page, job);
  const paper = page.getByRole("row", { name: /Art Card - 300 GSM/ });
  await paper.getByRole("spinbutton").fill("400");
  await paper.getByRole("spinbutton").press("Tab");
  await page.getByRole("button", { name: "Confirm Issue" }).click();
  await expect(page).toHaveURL(/\/inventory\/material-issue\/[0-9a-f]{24}$/, { timeout: 30_000 });
  const first = (await api.get(`/production-jobs/${job.id}`)).operations.filter((o) => o.status !== "cancelled").sort((a, b) => a.seq - b.seq)[0];
  await api.post(`/operation-cards/${first._id}/in-house`, {}).catch(() => null);
  // 300 taken: 250 good, 50 waste
  await api.post(`/operation-cards/${first._id}/entries`, { good: 250, waste: [{ phase: "running", quantity: 50 }], final: false });

  await page.goto(`/admin/manufacturing/operation-cards/edit/${first._id}`);
  await page.getByRole("tab", { name: "Raw material" }).click();
  const paperRow = page.getByTestId(/^raw-item-Art Card - 300 GSM/);
  await expect(page.getByTestId("return-leftovers")).toHaveCount(0);
  const raw = await api.get(`/operation-cards/${first._id}/raw-material`);
  const issued = raw.items.find((i) => i.kind === "paper").issued;
  const fmt = (v) => Number(v).toLocaleString("en-IN");
  await expect(paperRow).toContainText(`${fmt(issued)} sheets`, { timeout: 30_000 });
  await expect(paperRow).toContainText("300 sheets");
  await expect(page.getByTestId("raw-step-1")).toContainText("250");
  await expect(page.getByTestId("raw-leftover-note")).toContainText(`${fmt(issued - 300)} sheets Art Card - 300 GSM`);

  // Nothing asked or returned yet: those tables are not shown (owner 2026-12-04)
  await expect(page.getByTestId("raw-material-requests")).toHaveCount(0);
  await expect(page.getByTestId("raw-material-returns")).toHaveCount(0);
  // Ask more material: a machine fault
  await page.getByTestId("ask-material").click();
  const dialog = page.getByTestId("ask-material-dialog");
  await dialog.getByTestId("ask-material-qty").fill("60");
  await dialog.getByTestId("ask-material-why").selectOption({ label: "Machine fault" });
  await dialog.getByTestId("ask-material-note").fill("the feeder jammed");
  await dialog.getByRole("button", { name: "Make the MR" }).click();
  await expect(dialog).toHaveCount(0, { timeout: 30_000 });
  const request = page.getByTestId("raw-material-requests");
  await expect(request).toContainText("Machine fault: the feeder jammed");
  await expect(request).toContainText("60 sheets Art Card - 300 GSM");
  await expect(request).toContainText("Draft");
  await expect(paperRow).toContainText("60 sheets");
  // In its Entries tab, under the entries (owner 2026-12-04: no Timeline above, nothing said twice)
  await page.reload();
  await expect(page.getByTestId("opc-machine-events")).toHaveCount(0);
  await page.getByRole("tab", { name: /^Entries/ }).click();
  await expect(page.getByTestId("opc-event-material")).toContainText("Machine fault: the feeder jammed", { timeout: 30_000 });
  // One list: the entry and its starts and pauses together, nothing said twice
  await expect(page.getByTestId("entry-1")).toContainText("Completed partly");
  await expect(page.getByTestId("opc-entries")).not.toContainText("Entered at the desk");
});

test("Something urgent (owner 2026-12-04): Start on a card whose press runs another says so, and asks the server to pause that one first", async ({ page, seed, api }) => {
  const job = await seed.seedFloorJob();
  await page.goto(`/admin/manufacturing/jobs/edit/${job.id}`);
  await expect(status(page)).toHaveText("Open", { timeout: 30_000 });
  await page.getByRole("button", { name: "Send for material issue" }).click();
  const ask = page.getByRole("alertdialog");
  if (await ask.isVisible().catch(() => false)) {
    await ask.getByRole("textbox").fill("the client takes what comes");
    await ask.getByRole("button", { name: "Send for material issue" }).click();
  }
  await expect(status(page)).toHaveText("Not started", { timeout: 30_000 });
  await issueMaterial(page, job);
  await page.getByRole("button", { name: "Confirm Issue" }).click();
  await expect(page).toHaveURL(/\/inventory\/material-issue\/[0-9a-f]{24}$/, { timeout: 30_000 });
  const printing = (await api.get(`/production-jobs/${job.id}`)).operations.find((o) => o.operation === "printing");
  await api.post(`/operation-cards/${printing._id}/in-house`, {}).catch(() => null);
  // The press runs another job's card (the two-card pause itself: the server test "Raw material (owner 2026-12-04)")
  await page.route(new RegExp(`/operation-cards/${printing._id}$`), async (route) => {
    if (route.request().method() !== "GET") return route.continue();
    const res = await route.fetch();
    const body = await res.json();
    body.data = { ...body.data, machineRuns: { opcId: "x", number: "OPC-URGENT-1", jobNumber: "JC-OTHER", operation: "Printing (front)" } };
    return route.fulfill({ response: res, json: body });
  });
  let sent = null;
  await page.route(new RegExp(`/operation-cards/${printing._id}/start$`), async (route) => { sent = route.request().postDataJSON(); return route.continue(); });
  await page.goto(`/admin/manufacturing/operation-cards/edit/${printing._id}`);
  await page.getByTestId("opc-console").getByRole("button", { name: "Start" }).click();
  const dialog = page.getByTestId("start-dialog");
  await expect(dialog.getByTestId("start-busy")).toContainText("runs OPC-URGENT-1 now (JC-OTHER · Printing (front))", { timeout: 30_000 });
  await expect(dialog.getByTestId("start-busy")).toContainText("is paused (its time so far kept, it resumes later)");
  const operator = dialog.getByRole("combobox", { name: "Operator" });
  if (await operator.count()) await operator.selectOption({ index: 1 });
  await dialog.getByRole("button", { name: "Pause OPC-URGENT-1 and start" }).click();
  await expect.poll(() => sent?.pauseOther, { timeout: 30_000 }).toBe(true);
  await expect.poll(async () => (await api.get(`/operation-cards/${printing._id}`)).time.timer.running, { timeout: 30_000 }).toBe(true);
  await api.post(`/operation-cards/${printing._id}/pause`, {});
});

test("A card's console: Start, Pause, Resume and Complete a card on the press, its timer becoming its entry; the Plant Floor shows the press", async ({ page, seed, api }) => {
  const job = await seed.seedFloorJob();
  await page.goto(`/admin/manufacturing/jobs/edit/${job.id}`);
  await expect(status(page)).toHaveText("Open", { timeout: 30_000 });
  await page.getByRole("button", { name: "Send for material issue" }).click();
  const ask = page.getByRole("alertdialog");
  if (await ask.isVisible().catch(() => false)) {
    await ask.getByRole("textbox").fill("the client takes what comes");
    await ask.getByRole("button", { name: "Send for material issue" }).click();
  }
  await expect(status(page)).toHaveText("Not started", { timeout: 30_000 });
  await issueMaterial(page, job);
  const paper = page.getByRole("row", { name: /Art Card - 300 GSM/ });
  await paper.getByRole("spinbutton").fill("400");
  await paper.getByRole("spinbutton").press("Tab");
  await page.getByRole("button", { name: "Confirm Issue" }).click();
  await expect(page).toHaveURL(/\/inventory\/material-issue\/[0-9a-f]{24}$/, { timeout: 30_000 });
  const printing = (await api.get(`/production-jobs/${job.id}`)).operations.find((o) => o.operation === "printing");

  // Its console (owner 2026-12-02: the machine's own screen is gone; each card's console starts it): Start runs it with its timer
  await page.goto(`/admin/manufacturing/operation-cards/edit/${printing._id}`);
  const panel = page.getByTestId("opc-console");
  await expect(page.getByTestId("opc-console-state")).toHaveText("Ready to start", { timeout: 30_000 });
  await pressStart(page, panel.getByRole("button", { name: "Start" }));
  await expect(page.getByTestId("opc-console-state")).toHaveText("Running", { timeout: 30_000 });
  await expect(page.getByTestId("opc-timer")).toHaveText(/^\d{2}:\d{2}:\d{2}$/);

  // The Plant Floor board, by machine (owner 2026-12-02): the press in Production, its card running first (no running strip:
  // owner 2026-12-03); the Idle filter hides it, Production shows it; the card opens it
  await page.goto("/admin/manufacturing/machines");
  const onFloor = page.getByTestId("floor-col-Heidelberg E2E");
  await expect(onFloor.getByTestId("floor-machine-state")).toHaveText("Production", { timeout: 30_000 });
  await expect(onFloor.getByTestId("machine-running-card")).toHaveCount(0);
  await expect(onFloor.getByTestId(`floor-card-${printing.number}`)).toContainText(job.jobCardNo);
  await expect(onFloor.getByTestId(`floor-card-${printing.number}`)).toHaveAttribute("data-state", "running");
  await expect(onFloor.getByTestId("floor-open-screen")).toHaveCount(0);
  await page.getByTestId("floor-status-filter").selectOption("Idle");
  await expect(page.getByTestId("floor-col-Heidelberg E2E")).toHaveCount(0);
  await page.getByTestId("floor-status-filter").selectOption("Production");
  await expect(onFloor).toBeVisible();
  await onFloor.getByTestId(`floor-card-${printing.number}`).click();
  await expect(page).toHaveURL(new RegExp(`/admin/manufacturing/operation-cards/(edit/)?${printing._id}`));
  // An old link to a machine's screen opens the Plant Floor
  await page.goto(`/admin/manufacturing/machines/${job.press}`);
  await expect(page).toHaveURL(/\/admin\/manufacturing\/machines$/, { timeout: 30_000 });

  // Paused (a plain pause: no downtime): on hold; resumed, its timer running (ERPNext: the Job Card's Pause Job, Resume Job)
  await page.goto(`/admin/manufacturing/operation-cards/edit/${printing._id}`);
  await expect(page.getByTestId("opc-console-state")).toHaveText("Running", { timeout: 30_000 });
  await panel.getByRole("button", { name: "Pause" }).click();
  await expect(page.getByTestId("pause-dialog")).toBeVisible();
  await page.getByTestId("pause-dialog").getByRole("button", { name: "Pause" }).click();
  await expect(page.getByTestId("opc-status")).toHaveText("On hold", { timeout: 30_000 });
  await pressStart(page, page.getByRole("button", { name: "Resume" }));
  await expect(page.getByTestId("opc-status")).toHaveText("Work in progress", { timeout: 30_000 });
  await expect(page.getByTestId("opc-timer")).toHaveText(/^\d{2}:\d{2}:\d{2}$/);
  await expect(panel.getByRole("button", { name: "Pause" })).toBeVisible();
  // The old Plant Floor address opens the Shop Floor
  await page.goto("/admin/manufacturing/floor");
  await expect(page).toHaveURL(/\/admin\/manufacturing\/shop-floor$/);
  // Complete on its console (owner 2026-12-03): its time worked out by itself, split by date and shift and shown; nothing
  // of time asked: no date, shift, workstation, operator, minutes or times
  await page.goto(`/admin/manufacturing/operation-cards/edit/${printing._id}`);
  await page.getByTestId("opc-console").getByRole("button", { name: "Complete" }).click();
  const complete = page.getByTestId("entry-dialog");
  await expect(complete.getByLabel("Good")).toBeVisible({ timeout: 30_000 });
  // Its time is not shown at all (owner 2026-12-04: "remove it completely"): entered by itself, by date and shift
  await expect(complete.getByTestId("entry-time-parts")).toHaveCount(0);
  for (const box of ["Running minutes", "Make-ready minutes", "Shift", "Workstation", "From Time", "To Time"]) await expect(complete.getByLabel(box, { exact: true })).toHaveCount(0);
  await page.getByLabel("Good").fill("380");
  await page.getByRole("button", { name: "Save entry" }).click();
  await expect.poll(async () => (await api.get(`/operation-cards/${printing._id}`)).totals.good, { timeout: 30_000 }).toBe(380);
  const card = await api.get(`/operation-cards/${printing._id}`);
  expect(card.totals.good).toBe(380);
  // The entry carries what the console measured: the press and the operator chosen at Start
  const saved = card.rows[card.rows.length - 1];
  expect(saved.machineName).toBe("Heidelberg E2E");
});

test("Shop Floor (owner 2026-11-21): the jobs on the floor with their progress and where each is; a job's operations, the unlocked ones open; a breakdown is Complete, then its downtime, until Stop downtime", async ({ page, seed, api }) => {
  const job = await seed.seedFloorJob();
  const reason = `Gripper jam E2E ${Date.now() % 100000}`;
  await api.post("/inventory/reasons", { kind: "downtime", code: `GRIP${Date.now() % 100000}`, label: reason });
  await api.post(`/production-jobs/${job.id}/submit`, { reason: "the client takes what comes" });
  await issueMaterial(page, job);
  const paper = page.getByRole("row", { name: /Art Card - 300 GSM/ });
  await paper.getByRole("spinbutton").fill("400");
  await paper.getByRole("spinbutton").press("Tab");
  await page.getByRole("button", { name: "Confirm Issue" }).click();
  await expect(page).toHaveURL(/\/inventory\/material-issue\/[0-9a-f]{24}$/, { timeout: 30_000 });
  const printing = (await api.get(`/production-jobs/${job.id}`)).operations.find((o) => o.operation === "printing");

  // The Shop Floor, from the menu: the job on the floor, its operations done of its operations, and where it is now
  await page.goto("/admin/manufacturing/home");
  await link(page, "4 Shop Floor").click();
  await expect(page).toHaveURL(/\/admin\/manufacturing\/shop-floor$/);
  await page.getByPlaceholder("Search").first().fill(job.jobCardNo);
  const onFloor = floorRow(page, job);
  await expect(onFloor.getByTestId("job-progress")).toContainText("0 of 5", { timeout: 30_000 });
  await expect(onFloor.getByTestId("job-now-at")).toHaveText("Printing (front): ready to start");
  // The Work Order list stays as it was (owner 2026-11-21)
  await page.goto("/admin/manufacturing/jobs");
  await expect(page.getByTestId("job-progress")).toHaveCount(0);

  // The job's floor page (from the Home board too): its operations in order; printing is ready and opens, the guillotine waits for printing
  await page.goto("/admin/manufacturing/home");
  await page.getByTestId("stage-on_floor").getByTestId(`board-job-${job.jobCardNo}`).click();
  await expect(page).toHaveURL(new RegExp(`/manufacturing/shop-floor/${job.id}$`), { timeout: 30_000 });
  await expect(page.getByTestId("floor-job-headline")).toHaveText("Now at Printing (front): ready to start.", { timeout: 30_000 });
  // The board first (owner 2026-12-02): a column per process in the job's order, each card coloured by its state; printing
  // ready, the next process's card waiting and saying why; the list one click away (kept for this browser)
  await expect(page.getByTestId("board-col-Printing").getByTestId(`board-card-${printing.number}`)).toHaveAttribute("data-state", "ready", { timeout: 30_000 });
  const nextCol = page.getByTestId("shop-floor-board").locator('[data-testid^="board-col-"]').nth(1);
  await expect(nextCol.locator('[data-testid^="board-card-"]').first()).toHaveAttribute("data-state", "waiting");
  await expect(nextCol.locator('[data-testid^="board-card-"]').first()).toContainText("Waits for Printing");
  await page.getByTestId("floor-view-list").click();
  const ops = page.getByTestId("job-operations");
  await expect(ops).toBeVisible({ timeout: 30_000 });
  const first = ops.getByTestId(`lane-${printing.number}`);
  await expect(first.locator("[data-state]")).toHaveAttribute("data-state", "ready");
  const later = ops.locator("tbody tr").nth(1);
  await expect(later.locator("[data-state]")).toHaveAttribute("data-state", "waiting");
  await expect(later.getByTestId("lane-reason")).toContainText("Waits for Printing");
  await expect(later.getByTestId("lane-open")).toHaveCount(0);
  await first.getByTestId("lane-open").click();
  await expect(page).toHaveURL(new RegExp(`/manufacturing/operation-cards/edit/${printing._id}`));

  // Level 3, the console: Start; a breakdown (owner 2026-12-03): Pause offers Machine broken down, which is Complete
  // first (what it did before it), then its Downtime Entry from the card; the press is down until Stop downtime
  const panel = page.getByTestId("opc-console");
  await expect(page.getByTestId("opc-console-state")).toHaveText("Ready to start", { timeout: 30_000 });
  await pressStart(page, panel.getByRole("button", { name: "Start" }));
  await expect(page.getByTestId("opc-console-state")).toHaveText("Running", { timeout: 30_000 });
  await panel.getByRole("button", { name: "Pause" }).click();
  const pause = page.getByTestId("pause-dialog");
  await expect(pause.getByText(/machine down/)).toHaveCount(0);
  await pause.getByTestId("pause-breakdown").click();
  const before = page.getByTestId("entry-dialog");
  await before.getByLabel("Good").fill("100");
  await before.getByRole("button", { name: "Save entry" }).click();
  await expect(page).toHaveURL(new RegExp(`/manufacturing/downtime/new\\?opcId=${printing._id}`), { timeout: 30_000 });
  await expect(page.getByLabel("Operation Card")).toHaveValue(printing._id, { timeout: 30_000 });
  await page.getByLabel("Stop reason").selectOption({ label: reason });
  await page.getByRole("button", { name: "Start downtime" }).click();
  await expect(page).toHaveURL(/\/manufacturing\/downtime\/edit\/[0-9a-f]{24}$/, { timeout: 30_000 });
  await page.goto(`/admin/manufacturing/operation-cards/edit/${printing._id}`);
  await expect(page.getByTestId("opc-console-state")).toHaveText("Machine down", { timeout: 30_000 });
  await expect(page.getByTestId("opc-console-down")).toContainText(reason);
  await expect(page.getByTestId("opc-console-downtime")).toContainText("Still down");
  // Stop downtime once it is ready: the press runs again, its downtime ended
  await page.getByTestId("opc-end-downtime").click();
  await page.getByTestId("end-downtime-dialog").getByRole("button", { name: "Stop downtime" }).click();
  await expect(page.getByTestId("opc-console-down")).toHaveCount(0, { timeout: 30_000 });
  await expect(page.getByTestId("opc-console-downtime")).not.toContainText("Still down");
  const stop = (await api.get(`/operation-cards/${printing._id}`)).downtime[0];
  expect([stop.status, stop.reason]).toEqual(["ended", reason]);
  // On the Downtime page too
  await page.goto("/admin/manufacturing/downtime");
  await expect(page.locator("tbody tr").filter({ has: page.getByTestId(`dte-${stop.number}`) })).toContainText(reason, { timeout: 30_000 });

  // Started again, Complete with what it gave (100 + 280 = 380 of 400, not its last): printing is started, and the
  // guillotine unlocks on what it gave
  await page.goto(`/admin/manufacturing/operation-cards/edit/${printing._id}`);
  await pressStart(page, page.getByTestId("opc-console").getByRole("button", { name: "Start" }));
  await expect(page.getByTestId("opc-console-state")).toHaveText("Running", { timeout: 30_000 });
  await page.getByTestId("opc-console").getByRole("button", { name: "Complete" }).click();
  await page.getByLabel("Good").fill("280");
  await page.getByRole("button", { name: "Save entry" }).click();
  await expect(page.getByTestId("opc-console-state")).not.toHaveText("Running", { timeout: 30_000 });
  await page.goto("/admin/manufacturing/shop-floor");
  await page.getByPlaceholder("Search").first().fill(job.jobCardNo);
  await expect(floorRow(page, job).getByTestId("job-now-at")).toHaveText("Printing (front): started", { timeout: 30_000 });
  // Its job's operations, from the card's right panel (Its operations): its downtime on the right; the guillotine now open
  await page.goto(`/admin/manufacturing/operation-cards/${printing._id}`);
  await page.getByTestId("opc-console").waitFor();
  await page.getByTestId("opc-connections").getByRole("link", { name: /Its operations/ }).click();
  await expect(page).toHaveURL(new RegExp(`/manufacturing/shop-floor/${job.id}$`), { timeout: 30_000 });
  await expect(page.getByTestId("floor-job-connections")).toContainText(stop.number);
  const next = page.getByTestId("job-operations").locator("tbody tr").nth(1);
  // Owner 2026-12-14: the next step waits until what printing gave is checked and transferred to it
  await expect(next.locator("[data-state]")).toHaveAttribute("data-state", "waiting", { timeout: 30_000 });
});

test("Rejection Note (owner 2026-12-04): QC rejects, the pieces wait for a decision; Complete stays disabled; the note splits rework and waste; its rework goes on a draft challan", async ({ page, seed, api }) => {
  const job = await seed.seedFloorJob();
  await page.goto(`/admin/manufacturing/jobs/edit/${job.id}`);
  await expect(status(page)).toHaveText("Open", { timeout: 30_000 });
  await page.getByRole("button", { name: "Send for material issue" }).click();
  const ask = page.getByRole("alertdialog");
  if (await ask.isVisible().catch(() => false)) {
    await ask.getByRole("textbox").fill("the client takes what comes");
    await ask.getByRole("button", { name: "Send for material issue" }).click();
  }
  await expect(status(page)).toHaveText("Not started", { timeout: 30_000 });
  await issueMaterial(page, job);
  const paper = page.getByRole("row", { name: /Art Card - 300 GSM/ });
  await paper.getByRole("spinbutton").fill("400");
  await paper.getByRole("spinbutton").press("Tab");
  await page.getByRole("button", { name: "Confirm Issue" }).click();
  await expect(page).toHaveURL(/\/inventory\/material-issue\/[0-9a-f]{24}$/, { timeout: 30_000 });
  const ops = (await api.get(`/production-jobs/${job.id}`)).operations;
  const printing = ops.find((o) => o.operation === "printing");
  const guillotine = ops.find((o) => o.operation === "guillotine");
  await api.post(`/operation-cards/${printing._id}/entries`, { good: 380 });
  await seed.makeOutside(guillotine._id);
  const challan = await api.post(`/job-work/opc/${guillotine._id}?send=1`, {});
  await api.post(`/job-work/${challan._id}/inwards`, { received: 380 });

  // The card: Complete shows, disabled, why on hover
  await page.goto(`/admin/manufacturing/operation-cards/edit/${guillotine._id}`);
  const blocked = page.getByTestId("opc-complete-blocked");
  await expect(blocked).toBeVisible({ timeout: 30_000 });
  await expect(blocked).toBeDisabled();
  await expect(blocked).toHaveText("Complete");

  // QC on the Job Work QC page: 25 rejected, held for a decision (no rework / waste asked here)
  await page.goto("/admin/manufacturing/job-work-qc");
  await page.getByTestId("jw-qc-rows").getByRole("row").filter({ hasText: "380" }).getByRole("button", { name: "Quality check" }).click();
  const qc = page.getByTestId("jw-qc-dialog");
  await expect(qc.getByText(/rework|Waste reason/)).toHaveCount(0);
  await qc.getByTestId("jw-qc-rejected").fill("25");
  await qc.getByLabel("Why failed").fill("edges not cut square");
  await qc.getByRole("button", { name: "Save QC" }).click();
  await expect(page.locator(".chakra-alert").filter({ hasText: "QC saved" }).first()).toBeVisible({ timeout: 30_000 });
  expect((await api.get(`/operation-cards/${guillotine._id}`)).totals).toMatchObject({ good: 355, waste: 0 });
  const held = page.getByTestId("jw-held-rows").getByRole("row").filter({ hasText: challan.number });
  await expect(held).toContainText("25");
  await held.getByRole("button", { name: "Create Rejection Note" }).click();

  // The note: 20 rework, 5 waste with its reason; Submit
  await expect(page.getByTestId("rjn-status")).toHaveText("Draft", { timeout: 30_000 });
  await expect(page.getByTestId("rjn-rejected")).toHaveText(/^25 /);
  await page.getByTestId("rjn-rework").fill("20");
  await page.getByTestId("rjn-waste").fill("5");
  await expect(page.getByTestId("rjn-headline")).toContainText("Choose the reason");
  const reason = page.getByTestId("rjn-reason");
  await expect(reason.locator("option").nth(1)).toBeAttached({ timeout: 30_000 });
  await reason.selectOption({ index: 1 });
  await page.getByRole("button", { name: "Save" }).click();
  await page.getByRole("button", { name: "Submit" }).click();
  await expect(page.getByTestId("rjn-status")).toHaveText("Submitted", { timeout: 30_000 });
  await expect(page.getByTestId("rjn-rework-challan")).toContainText("draft");
  expect((await api.get(`/operation-cards/${guillotine._id}`)).totals).toMatchObject({ good: 355, waste: 5 });

  // Its rework is a draft challan: Complete still disabled until it is back and checked
  await page.goto(`/admin/manufacturing/operation-cards/edit/${guillotine._id}`);
  await expect(page.getByTestId("opc-complete-blocked")).toBeDisabled({ timeout: 30_000 });
  expect((await api.get(`/operation-cards/${guillotine._id}`)).completeBlockers[0]).toMatch(/is a draft: submit it or cancel it$/);
});

test("Job work: an outside step's challan sends the job's work to the job worker; its inward brings it back as the step's entry", async ({ page, seed, api }) => {
  const job = await seed.seedFloorJob();
  await page.goto(`/admin/manufacturing/jobs/edit/${job.id}`);
  await expect(status(page)).toHaveText("Open", { timeout: 30_000 });
  await page.getByRole("button", { name: "Send for material issue" }).click();
  const ask = page.getByRole("alertdialog");
  if (await ask.isVisible().catch(() => false)) {
    await ask.getByRole("textbox").fill("the client takes what comes");
    await ask.getByRole("button", { name: "Send for material issue" }).click();
  }
  await expect(status(page)).toHaveText("Not started", { timeout: 30_000 });
  await issueMaterial(page, job);
  const paper = page.getByRole("row", { name: /Art Card - 300 GSM/ });
  await paper.getByRole("spinbutton").fill("400");
  await paper.getByRole("spinbutton").press("Tab");
  await page.getByRole("button", { name: "Confirm Issue" }).click();
  await expect(page).toHaveURL(/\/inventory\/material-issue\/[0-9a-f]{24}$/, { timeout: 30_000 });
  const ops = (await api.get(`/production-jobs/${job.id}`)).operations;
  const printing = ops.find((o) => o.operation === "printing");
  const guillotine = ops.find((o) => o.operation === "guillotine");
  await api.post(`/operation-cards/${printing._id}/entries`, { good: 380 });
  const { supplierName } = await seed.makeOutside(guillotine._id);

  // A DRAFT challan of what the step before gave (since 2026-12-02 the card's button is the Subcontracting Order's
  // Transfer Material; the challan page is the same): made through the API, then its page
  const draft = await api.post(`/job-work/opc/${guillotine._id}`, { vehicleNo: "gj01ab1234" });
  expect(draft.pieces).toBe(380);
  await page.goto(`/admin/manufacturing/job-work/edit/${draft._id}`);
  // A draft: nothing has left; its Submit sends it
  await expect(page.getByTestId("jwc-status")).toHaveText("Draft");
  await page.getByRole("button", { name: `Submit: send to ${supplierName}` }).click();
  await expect(page.getByTestId("jwc-status")).toHaveText("At job worker", { timeout: 30_000 });
  await expect(page.getByTestId("jwc-headline")).toContainText(supplierName);

  // The inward: all 380 back; they wait for their QC (the step takes nothing yet)
  await page.getByRole("button", { name: "Record inward" }).click();
  const inward = page.getByTestId("inward-dialog");
  await expect(inward.getByLabel("Came back")).toHaveValue("380");
  await inward.getByLabel("Their document").fill("JW/77");
  await inward.getByRole("button", { name: "Record inward" }).click();
  await expect(page.getByTestId("jwc-headline")).toContainText("waiting for QC", { timeout: 30_000 });
  await expect(page.getByTestId("jwc-inwards")).toContainText("JW/77");
  expect((await api.get(`/operation-cards/${guillotine._id}`)).totals.good).toBe(0);
  // QC: all accepted, the step's 380 good
  await page.getByRole("button", { name: "QC inward 1" }).click();
  await page.getByTestId("jw-qc-dialog").getByRole("button", { name: "Save QC" }).click();
  await expect(page.getByTestId("jwc-status")).toHaveText("Received", { timeout: 30_000 });
  await expect(page.getByTestId("jwc-qc-1")).toContainText("380 accepted");
  expect((await api.get(`/operation-cards/${guillotine._id}`)).totals.good).toBe(380);
  // No cost and no job worker's bill on the page (owner 2026-11-17: no cost for now; supplier bills are the accounts')
  await expect(page.getByTestId("jwc-charged")).toHaveCount(0);
  await expect(page.getByTestId("bill-dialog")).toHaveCount(0);

  // Its timeline: the inward as an entry; a comment added and removed by its writer
  const activity = page.getByTestId("jwc-activity");
  await expect(activity).toContainText("recorded inward 1 (JW/77)");
  // The page reloads after the inward (its box drawn again): type until the comment is there to send
  await expect(async () => {
    await activity.getByLabel("Add a comment").fill("Driver said two bundles were wet");
    await expect(activity.getByTestId("jwc-activity-comment-send")).toBeVisible({ timeout: 2_000 });
  }).toPass({ timeout: 30_000 });
  await activity.getByTestId("jwc-activity-comment-send").click();
  await expect(activity.getByTestId("jwc-activity-entry").first()).toContainText("Driver said two bundles were wet");
  await activity.getByTestId("jwc-activity-comment-remove").click();
  await expect(activity).not.toContainText("Driver said two bundles were wet");

  // Print challan: its PDF opens in a tab (the page's own print came out blank), and the print is in the timeline
  // (headless Chromium can't show a PDF in a tab, so the PDF the tab is given is checked)
  const tab = page.waitForEvent("popup");
  const pdf = page.waitForResponse((r) => /\/job-work\/[0-9a-f]{24}\/pdf$/.test(r.url()));
  // No three-dot menu on the page (owner 2026-11-17): Print is a plain button
  await expect(page.getByRole("button", { name: "More" })).toHaveCount(0);
  await page.getByRole("button", { name: "Print challan" }).click();
  const served = await pdf;
  expect([served.status(), served.headers()["content-type"]]).toEqual([200, "application/pdf"]);
  await (await tab).close();
  await page.reload();
  await expect(page.getByTestId("jwc-activity")).toContainText("printed this", { timeout: 30_000 });
});

test("QC check lists: an in-process list made on its page; the printing card's check takes its readings, rejected when one is out of range", async ({ page, seed, api }) => {
  // Check list readings (the plant's default since 2026-12-14 is counts only: how many passed and failed)
  await api.put("/inventory/system-settings/manufacturing.qc_counts_only", { value: false });
  try {
    const job = await seed.seedFloorJob();
    await api.post(`/production-jobs/${job.id}/submit`, { reason: "the client takes what comes" });
    const printing = (await api.get(`/production-jobs/${job.id}`)).operations.find((o) => o.operation === "printing");
    const name = `OK sheet E2E ${Date.now() % 100000}`;

    // The list (ERPNext: Quality Inspection Template): for the printing step, a density between 1.35 and 1.55
    await page.goto("/admin/manufacturing/qc-check-lists");
    await page.getByRole("button", { name: "Create" }).click();
    const list = page.getByTestId("check-list-dialog");
    await list.getByLabel("Check list name").fill(name);
    await list.getByLabel("For").selectOption("in_process");
    await list.getByLabel("Step").selectOption("printing");
    await list.getByLabel("Parameter 1", { exact: true }).fill("Density cyan");
    await list.getByLabel("Kind 1", { exact: true }).selectOption("number");
    await list.getByLabel("Min 1", { exact: true }).fill("1.35");
    await list.getByLabel("Max 1", { exact: true }).fill("1.55");
    await list.getByRole("button", { name: "Save" }).click();
    await expect(page.getByTestId("qc-lists")).toContainText(name, { timeout: 30_000 });
    await expect(page.getByTestId("qc-lists")).toContainText("1.35 to 1.55");

    // The printing card's in-process check (its Edit): 1.7 is out of range, saved as rejected with a note
    await page.goto(`/admin/manufacturing/operation-cards/edit/${printing._id}`);
    await expect(page.getByTestId("opc-status")).toBeVisible({ timeout: 30_000 });
    await page.getByRole("button", { name: "Create" }).click();
    await page.getByRole("menuitem", { name: "In-process quality check" }).click();
    const check = page.getByTestId("process-qc-dialog");
    for (const box of await check.getByLabel(/^Result: /).all()) await box.selectOption("pass");
    await check.getByLabel("Density cyan reading 1").fill("1.7");
    await expect(check.getByTestId("reading-1")).toContainText("Fail");
    await check.getByLabel("Note", { exact: true }).fill("cyan heavy: ink key 4 cut");
    await check.getByRole("button", { name: "Save as rejected" }).click();
    await expect(page.getByTestId("opc-connections-in-process-checks")).toContainText("Rejected", { timeout: 30_000 });
    // Its own page: the readings, cancelled with a reason
    await page.getByTestId("opc-connections-in-process-checks").getByRole("link").first().click();
    await expect(page.getByTestId("pqc-status")).toHaveText("Rejected", { timeout: 30_000 });
    await expect(page.getByTestId("pqc-readings")).toContainText("1.7");
    // View reads only: Edit has Status ▾ Cancel…
    await page.getByRole("button", { name: "Edit" }).click();
    await expect(page).toHaveURL(/\/in-process-checks\/edit\//);
    await page.getByRole("button", { name: "Status" }).click();
    await page.getByRole("menuitem", { name: "Cancel…" }).click();
    const why = page.getByRole("alertdialog");
    await why.getByRole("textbox").fill("read on the wrong sheet");
    await why.getByRole("button", { name: "Cancel check" }).click();
    await expect(page.getByTestId("pqc-status")).toHaveText("Cancelled", { timeout: 30_000 });
  } finally {
    await api.put("/inventory/system-settings/manufacturing.qc_counts_only", { value: true });
  }
});

test("The in-process check between steps (owner 2026-11-21; ERPNext: Quality Inspection Required, Stop): printing ticked on the Process Master; after Complete its check opens and the next step waits; accepted, the next step waits for its transfer", async ({ page, seed, api }) => {
  // Its check takes readings (Density cyan) only with QC counts only off (default on since 2026-12-14)
  await api.put("/inventory/system-settings/manufacturing.qc_counts_only", { value: false });
  try {
    const job = await seed.seedFloorJob();
    await api.post("/qc-check-lists", { name: "OK sheet E2E", stage: "in_process", operation: "printing", categoryIds: [], parameters: [{ parameter: "Density cyan", numeric: true, min: 1.35, max: 1.55 }] });

    // The Process Master: Printing's "In-process check required", its check list named
    await page.goto("/admin/process-master");
    await page.getByTestId("process-printing").getByRole("button", { name: "Edit Printing" }).click();
    const form = page.getByTestId("process-form-printing");
    await expect(form.getByTestId("process-in-process-check")).toContainText("OK sheet E2E", { timeout: 30_000 });
    await form.getByText("In-process check required").click();
    await form.getByRole("button", { name: "Save" }).click();
    await expect(form).toHaveCount(0, { timeout: 15_000 });
    await expect(page.getByTestId("process-printing")).toContainText("In-process check");

    // The job on the floor
    await api.post(`/production-jobs/${job.id}/submit`, { reason: "the client takes what comes" });
    await issueMaterial(page, job);
    const paper = page.getByRole("row", { name: /Art Card - 300 GSM/ });
    await paper.getByRole("spinbutton").fill("400");
    await paper.getByRole("spinbutton").press("Tab");
    await page.getByRole("button", { name: "Confirm Issue" }).click();
    await expect(page).toHaveURL(/\/inventory\/material-issue\/[0-9a-f]{24}$/, { timeout: 30_000 });
    const printing = (await api.get(`/production-jobs/${job.id}`)).operations.find((o) => o.operation === "printing");

    // Start, Complete: its check opens by itself; closed, the card waits for QC
    await page.goto(`/admin/manufacturing/operation-cards/edit/${printing._id}`);
    const panel = page.getByTestId("opc-console");
    await expect(page.getByTestId("opc-console-qc")).toContainText("asked after its first entry", { timeout: 30_000 });
    await pressStart(page, panel.getByRole("button", { name: "Start" }));
    await expect(page.getByTestId("opc-console-state")).toHaveText("Running", { timeout: 30_000 });
    await panel.getByRole("button", { name: "Complete" }).click();
    await page.getByLabel("Good").fill("200");
    await page.getByRole("button", { name: "Save entry" }).click();
    const check = page.getByTestId("process-qc-dialog");
    await expect(check).toBeVisible({ timeout: 30_000 });
    await check.getByText("Close", { exact: true }).click();
    await expect(page.getByTestId("opc-console-state")).toHaveText("Waiting for QC", { timeout: 30_000 });
    await expect(page.getByTestId("opc-headline")).toContainText("accepted so far go on to the next step");

    // The Shop Floor: the job in Waiting for QC; on its page printing waits for QC and the next step for its check
    await page.goto("/admin/manufacturing/shop-floor");
    await page.getByRole("button", { name: "Waiting for QC" }).click();
    await expect(floorRow(page, job)).toBeVisible({ timeout: 30_000 });
    await expect(floorRow(page, job).getByTestId("job-now-at")).toHaveText("Printing (front): waiting for QC");
    await page.goto(`/admin/manufacturing/shop-floor/${job.id}`);
    // On the board printing's card waits for its quality check; the list below
    await expect(page.getByTestId(`board-card-${printing.number}`)).toHaveAttribute("data-state", "qc", { timeout: 30_000 });
    await page.getByTestId("floor-view-list").click();
    const ops = page.getByTestId("job-operations");
    await expect(ops.getByTestId(`lane-${printing.number}`).locator("[data-state]")).toHaveAttribute("data-state", "qc", { timeout: 30_000 });
    const next = ops.locator("tbody tr").nth(1);
    await expect(next.getByTestId("lane-reason")).toHaveText("Quality Inspection of Printing (front) is not submitted");
    await expect(next.getByTestId("lane-open")).toHaveCount(0);

    // The check (final flow 2026-12-14): its readings noted, the counts decide; all 200 accepted, what it gave goes on
    await ops.getByTestId(`lane-${printing.number}`).getByTestId("lane-open").click();
    await panel.getByRole("button", { name: "Quality check" }).click();
    for (const box of await check.getByLabel(/^Result: /).all()) await box.selectOption("pass");
    await check.getByLabel("Density cyan reading 1").fill("1.45");
    await expect(check.getByLabel("Accepted")).toHaveValue("200");
    await check.getByRole("button", { name: "Save as accepted" }).click();
    await expect(page.getByTestId("opc-console-qc")).toContainText("accepted", { timeout: 30_000 });
    // Accepted, the next step waits for its WIP Transfer (Transfer to next step), not for the check
    await expect(panel.getByRole("button", { name: "Transfer to next step" })).toBeVisible();
    await page.goto(`/admin/manufacturing/shop-floor/${job.id}`);
    await page.getByTestId("floor-view-list").click();
    await expect(page.getByTestId("job-operations").locator("tbody tr").nth(1).locator("[data-state]")).toHaveAttribute("data-state", "waiting", { timeout: 30_000 });
    await page.goto("/admin/manufacturing/shop-floor");
    await page.getByRole("button", { name: "Waiting for QC" }).click();
    await expect(page.getByTestId(`floor-job-${job.jobCardNo}`)).toHaveCount(0, { timeout: 30_000 });
  } finally {
    await api.put("/inventory/system-settings/manufacturing.qc_counts_only", { value: true });
  }
});

test("A job's Pick List (ERPNext: Pick List): reached from its draft Material Issue, its materials bin by bin, its one button opens that draft; the Shop Floor filtered by state; the jobs list's Produced", async ({ page, seed, api }) => {
  const job = await seed.seedFloorJob();
  await api.post(`/production-jobs/${job.id}/submit`, { reason: "the client takes what comes" });
  await page.goto(`/admin/manufacturing/jobs/edit/${job.id}`);
  await expect(status(page)).toHaveText("Not started", { timeout: 30_000 });
  // Its draft Material Issue (made by Send for material issue): Connections › Pick List
  await page.goto("/admin/manufacturing/issue-material");
  await issueRow(page, job).getByRole("button", { name: "Actions" }).click();
  await page.getByRole("button", { name: "View" }).click();
  await expect(page).toHaveURL(/\/admin\/inventory\/material-issue\/[0-9a-f]{24}$/, { timeout: 30_000 });
  const draftUrl = page.url();
  // A page link: in the connections panel (no menu of page links)
  await page.getByRole("link", { name: "Where to pick each material" }).click({ timeout: 30_000 });
  await expect(page).toHaveURL(new RegExp(`/manufacturing/jobs/${job.id}/pick-list$`));
  await expect(page.getByTestId("pick-walk")).toContainText("Art Card", { timeout: 30_000 });
  await expect(page.getByTestId("pick-headline")).toContainText(/pick/);
  // Its one button opens that draft (never a second issue)
  await expect(page.getByRole("button", { name: "Make the Material Issue" })).toHaveCount(0);
  await page.getByRole("button", { name: /^Open MI-/ }).click();
  await expect(page).toHaveURL(new RegExp(`/material-issue/edit/${draftUrl.split("/").pop()}$`));

  // The Shop Floor: Idle machines only, then all
  await page.goto("/admin/manufacturing/machines");
  await page.getByTestId("floor-status-filter").selectOption("Idle");
  await expect(page.getByTestId("floor-status-filter")).toHaveValue("Idle");
  await page.getByTestId("floor-status-filter").selectOption("all");

  // The jobs list says what each job produced: nothing yet
  await page.goto("/admin/manufacturing/jobs");
  await page.getByTestId("jobs-tabs").getByRole("button", { name: "Not started" }).click();
  await expect(jobRow(page, job)).toBeVisible({ timeout: 30_000 });
});

test("Work Orders, as the Job Sheet list: search, a tab per status, a column sort; View reads only and Edit acts", async ({ page, seed }) => {
  const job = await seed.seedFloorJob();
  await page.goto("/admin/manufacturing/jobs");
  await expect(jobRow(page, job)).toBeVisible({ timeout: 30_000 });
  // Search: its number finds it; another word does not
  await page.getByPlaceholder("Search").first().fill("NO-SUCH-JOB");
  await expect(jobRow(page, job)).toHaveCount(0, { timeout: 30_000 });
  await page.getByPlaceholder("Search").first().fill(job.jobCardNo);
  await expect(jobRow(page, job)).toBeVisible({ timeout: 30_000 });
  // Its status's tab shows it, another's does not; no status dropdown
  await expect(page.getByTestId("jobs-status-select")).toHaveCount(0);
  for (const name of ["All", "Open", "Not started", "In process", "Stopped", "Completed", "Closed", "Cancelled"]) await expect(page.getByTestId("jobs-tabs").getByRole("button", { name, exact: true })).toBeVisible();
  await page.getByTestId("jobs-tabs").getByRole("button", { name: "Completed" }).click();
  await expect(jobRow(page, job)).toHaveCount(0, { timeout: 30_000 });
  await page.getByTestId("jobs-tabs").getByRole("button", { name: "Open" }).click();
  await expect(jobRow(page, job)).toBeVisible({ timeout: 30_000 });
  // A column sorts on the server
  const asked = page.waitForRequest((r) => r.url().includes("/production-jobs?") && r.url().includes("sort=number"));
  await page.getByRole("columnheader", { name: /Job Card No/ }).click();
  await asked;
  // View: read only, its Edit button the way to act
  await jobRow(page, job).getByRole("button", { name: "Actions" }).click();
  await page.getByRole("button", { name: "View" }).click();
  await expect(page).toHaveURL(new RegExp(`/admin/manufacturing/jobs/${job.id}$`));
  await expect(status(page)).toHaveText("Open", { timeout: 30_000 });
  await expect(page.getByRole("button", { name: "Send for material issue" })).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Status" })).toHaveCount(0);
  await page.getByRole("button", { name: "Edit" }).click();
  await expect(page).toHaveURL(new RegExp(`/admin/manufacturing/jobs/edit/${job.id}$`));
  await expect(page.getByRole("button", { name: "Send for material issue" })).toBeVisible();
});

test("The reports ERPNext has: production analytics week by week, the QC summary, process loss; a chart; the workstation filter; no cost report (owner 2026-11-17)", async ({ page }) => {
  await page.goto("/admin/manufacturing/reports/production");
  await expect(page.getByTestId("report-figures")).toContainText("Pieces received", { timeout: 30_000 });
  await page.getByLabel("Status").selectOption("weekly");
  await expect(page.getByTestId("report-production-rows")).toContainText("Week of", { timeout: 30_000 });
  // One Reports page with its picker (owner 2026-12-02); no cost report in it
  const picker = page.getByTestId("report-picker");
  await expect(picker.locator("option", { hasText: /cost/i })).toHaveCount(0);
  for (const [key, words] of [["qc", "Rejection rate"], ["loss", "Pieces lost"]]) {
    await picker.selectOption(key);
    await expect(page).toHaveURL(new RegExp(`/manufacturing/reports/${key}$`));
    await expect(page.getByTestId("report-figures")).toContainText(words, { timeout: 30_000 });
  }
  await picker.selectOption("operations");
  await expect(page.getByLabel("Workstation")).toBeVisible({ timeout: 30_000 });
});

test("An operation starts on its own needs (owner 2026-11-19): before its paper is issued the first card says it waits for it; issued, it is Ready", async ({ page, seed, api }) => {
  const job = await seed.seedFloorJob();
  await api.post(`/production-jobs/${job.id}/submit`, { reason: "the client takes what comes" });
  const first = (await api.get(`/production-jobs/${job.id}`)).operations.find((o) => o.seq === 1);

  // Shop Floor › Operation Cards: its Can Start says what it waits for
  await page.goto("/admin/manufacturing/operation-cards");
  await page.getByPlaceholder("Search").first().fill(first.number);
  const ready = page.getByTestId(`opc-ready-${first.number}`);
  await expect(ready).toContainText("Waiting", { timeout: 30_000 });
  await expect(ready).toContainText("not issued to the job yet");

  // Its paper issued: Ready
  await issueMaterial(page, job);
  const row = page.getByRole("row", { name: /Art Card - 300 GSM/ });
  // The form fills its quantities once its data is in: typed after that, and seen kept, before Confirm
  await expect(row.getByRole("spinbutton")).not.toHaveValue("", { timeout: 30_000 });
  await row.getByRole("spinbutton").fill("400");
  await row.getByRole("spinbutton").press("Tab");
  await expect(row.getByRole("spinbutton")).toHaveValue("400");
  await page.getByRole("button", { name: "Confirm Issue" }).click();
  await expect(page).toHaveURL(/\/inventory\/material-issue\/[0-9a-f]{24}$/, { timeout: 30_000 });
  await page.goto("/admin/manufacturing/operation-cards");
  await page.getByPlaceholder("Search").first().fill(first.number);
  await expect(page.getByTestId(`opc-ready-${first.number}`)).toHaveText("Ready", { timeout: 30_000 });
});

test("In house or Outward (owner 2026-12-03): a Ready card asks once; a breakdown waits for the running card's Complete; while down Stop downtime or send the rest Outward to a job worker", async ({ page, seed, api }) => {
  await page.removeLocatorHandler(page.getByTestId("run-at-dialog"));
  const job = await seed.seedFloorJob();
  const reason = `Motor burnt E2E ${Date.now() % 100000}`;
  await api.post("/inventory/reasons", { kind: "downtime", code: `MOT${Date.now() % 100000}`, label: reason });

  // A job worker (owner 2026-12-13: one Supplier screen; job work is its Job work tab, the old address opens it)
  const worker = `Om Pasting Works ${Date.now() % 100000}`;
  await api.post("/job-worker", { name: worker, phone: "9876543210", city: "Ahmedabad" });
  await page.goto("/admin/job-workers");
  await expect(page).toHaveURL(/\/admin\/supplier\?role=job_work/, { timeout: 30_000 });
  await page.getByPlaceholder(/Search/).first().fill(worker);
  await expect(page.getByText(worker)).toBeVisible({ timeout: 30_000 });

  // The job in process (its paper issued)
  await page.goto(`/admin/manufacturing/jobs/edit/${job.id}`);
  await expect(status(page)).toHaveText("Open", { timeout: 30_000 });
  await page.getByRole("button", { name: "Send for material issue" }).click();
  const ask = page.getByRole("alertdialog");
  if (await ask.isVisible().catch(() => false)) {
    await ask.getByRole("textbox").fill("the client takes what comes");
    await ask.getByRole("button", { name: "Send for material issue" }).click();
  }
  await expect(status(page)).toHaveText("Not started", { timeout: 30_000 });
  await issueMaterial(page, job);
  const paper = page.getByRole("row", { name: /Art Card - 300 GSM/ });
  await paper.getByRole("spinbutton").fill("400");
  await paper.getByRole("spinbutton").press("Tab");
  await page.getByRole("button", { name: "Confirm Issue" }).click();
  await expect(page).toHaveURL(/\/inventory\/material-issue\/[0-9a-f]{24}$/, { timeout: 30_000 });
  const printing = (await api.get(`/production-jobs/${job.id}`)).operations.find((o) => o.operation === "printing");

  // The Operation Card page itself never asks (owner 2026-12-03)
  await page.goto(`/admin/manufacturing/operation-cards/edit/${printing._id}`);
  await expect(page.getByTestId("opc-console-state")).toBeVisible({ timeout: 30_000 });
  await expect(page.getByTestId("run-at-dialog")).toHaveCount(0);
  // Opened Ready from the Shop Floor job page: In house or Outward, asked once there. In house: kept, the card opens;
  // opened again, not asked
  await page.goto(`/admin/manufacturing/shop-floor/${job.id}`);
  await page.getByTestId("floor-view-list").click();
  await page.getByTestId("job-operations").getByTestId(`lane-${printing.number}`).getByTestId("lane-open").click();
  const runAt = page.getByTestId("run-at-dialog");
  await expect(runAt).toBeVisible({ timeout: 30_000 });
  await runAt.getByRole("button", { name: "Continue" }).click();
  await expect(runAt.getByTestId("run-at-dialog-problems")).toContainText("Choose In house or Outward");
  await runAt.getByTestId("run-at-in_house").click();
  await runAt.getByRole("button", { name: "Continue" }).click();
  await expect(runAt).toHaveCount(0, { timeout: 30_000 });
  await expect(page).toHaveURL(new RegExp(`/manufacturing/operation-cards/edit/${printing._id}`), { timeout: 30_000 });
  expect((await api.get(`/operation-cards/${printing._id}`)).runAt).toBe("in_house");
  await expect(page.getByTestId("opc-console-state")).toHaveText("Ready to start", { timeout: 30_000 });
  await page.goto(`/admin/manufacturing/shop-floor/${job.id}`);
  await page.getByTestId("floor-view-list").click();
  await page.getByTestId("job-operations").getByTestId(`lane-${printing.number}`).getByTestId("lane-open").click();
  await expect(page).toHaveURL(new RegExp(`/manufacturing/operation-cards/edit/${printing._id}`), { timeout: 30_000 });
  await expect(page.getByTestId("run-at-dialog")).toHaveCount(0);

  // Started on the press; a breakdown entered while it runs is held: Complete it first (300 done before it)
  await pressStart(page, page.getByTestId("opc-console").getByRole("button", { name: "Start" }));
  await expect(page.getByTestId("opc-console-state")).toHaveText("Running", { timeout: 30_000 });
  await page.goto(`/admin/manufacturing/downtime/new?opcId=${printing._id}`);
  await expect(page.getByLabel("Workstation")).toHaveValue(job.press, { timeout: 30_000 });
  await page.getByLabel("Stop reason").selectOption({ label: reason });
  await expect(page.getByTestId("dte-running")).toContainText("is running on this machine");
  await page.getByRole("button", { name: "Start downtime" }).click();
  await expect(page).toHaveURL(/\/downtime\/new/);
  await page.getByTestId("dte-complete-now").click();
  const done = page.getByTestId("entry-dialog");
  await expect(done.getByLabel("Completion")).toHaveValue("partial", { timeout: 30_000 });
  await done.getByLabel("Good").fill("300");
  await done.getByRole("button", { name: "Save entry" }).click();
  await expect(done).toHaveCount(0, { timeout: 30_000 });
  await expect(page.getByTestId("dte-running")).toHaveCount(0, { timeout: 30_000 });
  await page.getByRole("button", { name: "Start downtime" }).click();
  await expect(page).toHaveURL(/\/manufacturing\/downtime\/edit\/[0-9a-f]{24}$/, { timeout: 30_000 });
  expect((await api.get(`/operation-cards/${printing._id}`)).totals.good).toBe(300);

  // The card while its machine is down: no Start; Stop downtime once it is ready, and Start is back
  await page.goto(`/admin/manufacturing/operation-cards/edit/${printing._id}`);
  await expect(page.getByTestId("opc-console-state")).toHaveText("Machine down", { timeout: 30_000 });
  await expect(page.getByTestId("opc-console-down")).toContainText(reason);
  await expect(page.getByTestId("opc-console").getByRole("button", { name: "Start" })).toHaveCount(0);
  await page.getByTestId("opc-end-downtime").click();
  await page.getByTestId("end-downtime-dialog").getByRole("button", { name: "Stop downtime" }).click();
  await expect(page.getByTestId("opc-console-state")).not.toHaveText("Machine down", { timeout: 30_000 });
  await expect(page.getByTestId("opc-console").getByRole("button", { name: /^(Start|Resume)$/ })).toBeVisible();

  // Down again, a long repair: the rest goes Outward to the job worker; Submit makes its draft Subcontracting Order
  await page.goto(`/admin/manufacturing/downtime/new?opcId=${printing._id}`);
  await page.getByLabel("Stop reason").selectOption({ label: reason });
  await expect(page.getByTestId("dte-running")).toHaveCount(0);
  await page.getByRole("button", { name: "Start downtime" }).click();
  await expect(page).toHaveURL(/\/manufacturing\/downtime\/edit\/[0-9a-f]{24}$/, { timeout: 30_000 });
  await page.goto(`/admin/manufacturing/operation-cards/edit/${printing._id}`);
  await page.getByTestId("opc-send-outward").click();
  const out = page.getByTestId("outward-dialog");
  await expect(out.getByTestId("outward-figures")).toContainText("300", { timeout: 30_000 });
  await out.getByLabel("Job worker").selectOption({ label: `${worker} · Ahmedabad` });
  await expect(out.getByTestId("outward-goes")).toContainText("Art Card");
  await out.getByLabel("Qty").fill("100000");
  await out.getByRole("button", { name: "Submit" }).click();
  await expect(out.getByTestId("outward-dialog-problems")).toContainText("At most");
  await out.getByLabel("Qty").fill("100");
  await out.getByRole("button", { name: "Submit" }).click();
  await expect(page).toHaveURL(/\/subcontracting-order\/edit\/[0-9a-f]{24}$/, { timeout: 30_000 });
  const card = await api.get(`/operation-cards/${printing._id}`);
  expect([card.runAt, card.outside, card.supplierName, card.totals.good]).toEqual(["outward", true, worker, 300]);
  const [order] = await api.get(`/subcontracting-order/of-step/${printing._id}`);
  expect([order.status, order.qty]).toEqual(["draft", 100]);
});

test("Plant Floor drag (owner 2026-12-03): while a card is dragged the machines that can't take it say why; dropped there, a Not moved toast and no reason asked", async ({ page, seed, api }) => {
  const job = await seed.seedFloorJob();
  await api.post(`/production-jobs/${job.id}/submit`, { reason: "the client takes what comes" });
  const floor = await api.get("/machine-screen/floor");
  const from = floor.machines.find((m) => (m.cards ?? []).some((c) => c.operationCode === "printing" && c.status === "open"));
  const card = from.cards.find((c) => c.operationCode === "printing");
  const other = floor.machines.find((m) => m.name !== from.name && !(m.operationKinds ?? []).includes("printing"));
  await page.goto("/admin/manufacturing/machines");
  await expect(page.getByTestId("plant-floor-board")).toBeVisible({ timeout: 30_000 });
  const withWork = page.getByRole("checkbox", { name: /With work only/ });
  if (await withWork.isChecked().catch(() => false)) await page.getByText("With work only").click();
  const dragged = page.getByTestId(`floor-card-${card.number}`);
  const col = page.getByTestId(`floor-col-${other.name}`);
  await col.scrollIntoViewIfNeeded();
  const dt = await page.evaluateHandle(() => new DataTransfer());
  await dragged.dispatchEvent("dragstart", { dataTransfer: dt });
  const box = await col.boundingBox();
  await col.dispatchEvent("dragover", { dataTransfer: dt, clientX: box.x + 30, clientY: box.y + 40 });
  await expect(col.getByTestId("floor-col-blocked")).toContainText(`${other.name} does not do Printing`);
  await expect(page.getByTestId(`floor-col-${from.name}`).getByTestId("floor-col-blocked")).toHaveCount(0);
  await col.dispatchEvent("drop", { dataTransfer: dt, clientX: box.x + 30, clientY: box.y + 40 });
  await expect(page.getByText("Not moved").first()).toBeVisible({ timeout: 10_000 });
  await expect(page.getByText(`${other.name} does not do Printing`).last()).toBeVisible();
  await expect(page.getByRole("alertdialog")).toHaveCount(0);
  await expect(page.getByPlaceholder(/Why \(for example/)).toHaveCount(0);
  expect((await api.get(`/operation-cards/${card.opcId}`)).machineName).toBe(from.name);
});
