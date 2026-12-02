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
  // its check. Only the Work Order: no tabs, no cost, no side panel
  await expect(page.getByTestId("job-steps")).toHaveAttribute("data-step", "2");
  await expect(page.getByTestId("submit-check")).toContainText("Artworks approved");
  await expect(page.getByTestId("check-plan")).toHaveAttribute("data-state", "ok");
  await expect(page.getByRole("tab")).toHaveCount(0);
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
  await page.getByRole("button", { name: "New entry" }).click();
  await expect(page.getByTestId("entry-dialog").getByLabel("Good")).toBeVisible({ timeout: 30_000 });
  await expect(page.getByTestId("floor-where-0")).toHaveCount(0);
  await page.getByTestId("entry-dialog").getByRole("button", { name: "Cancel" }).click();
  // The pasting's: the glue, in the store only
  const pasting = ops.find((o) => o.operation === "pasting");
  await page.goto(`/admin/manufacturing/operation-cards/edit/${pasting._id}`);
  await expect(page.getByTestId("opc-status")).toHaveText("Open", { timeout: 30_000 });
  await page.getByRole("button", { name: "New entry" }).click();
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
  // Its own status bar (owner 2026-11-17): Open, then In progress, Completed
  await expect(page.getByTestId("opc-steps")).toHaveAttribute("data-step", "1");

  // New entry: more than it may take is held; 380 good is saved
  await page.getByRole("button", { name: "New entry" }).click();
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
  await expect(entry.getByTestId("entry-words")).toContainText("Takes 380 of 400; 20 left");
  await entry.getByRole("button", { name: "Save entry" }).click();
  await expect(page.getByTestId("opc-status")).toHaveText("Work in progress", { timeout: 30_000 });
  await expect(page.getByTestId("opc-headline")).toContainText("Ready for 20 more");
  await expect(page.getByTestId("opc-steps")).toHaveAttribute("data-step", "2");
  await page.getByRole("tab", { name: /Entries/ }).click();
  await expect(page.getByTestId("entry-1")).toContainText("380");
  // Its Activity: the entry in the card's timeline (Phase 1: one timeline on every document)
  await page.getByRole("tab", { name: /Activity/ }).click();
  await expect(page.getByTestId("opc-activity")).toContainText(/entered 380 \w+ good \(entry 1\)/);
  await expect(page.getByTestId("opc-activity")).toContainText("created this from");

  // The board: the job on the floor, its card running
  await page.goto("/admin/manufacturing/home");
  await expect(page.getByTestId("stage-on_floor").getByTestId(`board-job-${job.jobCardNo}`)).toContainText("1 running", { timeout: 30_000 });
});

test("Finish receives the job's pieces from its last step: a Production Receipt, its page, the job completed", async ({ page, seed, api }) => {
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
  for (const op of ops) await api.post(`/operation-cards/${op._id}/entries`, { good: 380 });  

  // Step 4 (owner 2026-11-17): the job's pieces are received from Finish & Quality › Production Receipts, not its page
  await page.goto(`/admin/manufacturing/jobs/edit/${job.id}`);
  await expect(page.getByTestId("job-status")).toHaveText("In process", { timeout: 30_000 });
  await expect(page.getByRole("button", { name: "Finish", exact: true })).toHaveCount(0);
  await page.goto("/admin/manufacturing/receipts");
  await page.getByTestId(`receive-${job.jobCardNo}`).click();
  const dialog = page.getByTestId("finish-dialog");
  await expect(dialog.getByTestId("finish-rows")).toContainText("380");
  await dialog.getByTestId("finish-final").click();
  // The bin weighed: 2.5 Kg of scrap to the scrap yard
  await dialog.getByTestId("finish-scrap").fill("2.5");
  await dialog.getByRole("button", { name: "Receive" }).click();
  // Received: the job leaves Ready to receive; its receipt is listed
  await expect(page.getByTestId(`receive-job-${job.jobCardNo}`)).toHaveCount(0, { timeout: 30_000 });
  await expect(page.getByTestId("receipts-list")).toContainText(job.jobCardNo);
  await page.goto(`/admin/manufacturing/jobs/edit/${job.id}`);
  await expect(page.getByTestId("job-status")).toHaveText("Completed", { timeout: 30_000 });

  // Its receipt, from Production Receipts
  await page.goto("/admin/manufacturing/receipts");
  const receiptRow = page.getByTestId("receipts-list").locator("tbody tr").filter({ hasText: job.jobCardNo }).first();
  await receiptRow.getByRole("button", { name: "Actions" }).click();
  await page.getByRole("button", { name: "Edit" }).click();
  await expect(page).toHaveURL(/\/manufacturing\/receipts\/edit\/[0-9a-f]{24}$/, { timeout: 30_000 });
  await expect(page.getByTestId("prd-status")).toHaveText("Posted", { timeout: 30_000 });
  await expect(page.getByTestId("prd-pieces")).toContainText("380");
  await expect(page.getByTestId("prd-scrap")).toContainText("2.5 Kg");
  const receiptNo = (await page.getByRole("heading", { level: 1 }).textContent()).trim();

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
});

test("A job closed short with its paper in its work in process: closed, its leftovers returned after, final (no Re-open)", async ({ page, seed }) => {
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

  // The client cut the order: Status ▾ Close… ends it short with its paper still in its work in process
  await page.goto(`/admin/manufacturing/jobs/edit/${job.id}`);
  await expect(status(page)).toHaveText("In process", { timeout: 30_000 });
  await page.getByRole("button", { name: "Status" }).click();
  await page.getByRole("menuitem", { name: "Close…" }).click();
  const close = page.getByTestId("close-dialog");
  await expect(close.getByTestId("close-does")).toContainText("Operation Cards are cancelled");
  await expect(close.getByTestId("close-does")).toContainText("Leftovers to Return sends it back");
  await expect(close.getByTestId("close-figures")).toContainText("Pieces to make");
  await close.getByRole("textbox").fill("order cut by the client");
  await close.getByRole("button", { name: "Close job" }).click();
  await expect(status(page)).toHaveText("Closed", { timeout: 30_000 });
  await expect(page.getByTestId("job-headline")).toContainText("Closed: order cut by the client");
  await expect(page.getByTestId("job-headline")).toContainText("returned from Close-out › Leftovers to Return");
  await expect(page.getByRole("button", { name: "Return leftovers" })).toHaveCount(0);

  // Step 5 (owner 2026-11-17): its paper goes back from Close-out › Leftovers to Return (ERPNext: Return Components)
  await page.goto("/admin/manufacturing/leftovers");
  await page.getByTestId(`return-${job.jobCardNo}`).click();
  const back = page.getByRole("alertdialog");
  await expect(back.getByTestId("leftovers-form")).toBeVisible();
  await back.getByRole("textbox").fill("order cut by the client");
  await back.getByRole("button", { name: "Return" }).click();
  await expect(page.getByTestId(`leftover-${job.jobCardNo}`)).toHaveCount(0, { timeout: 30_000 });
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
  await page.getByTestId("opc-console").getByRole("button", { name: "Report downtime" }).click();
  await expect(page).toHaveURL(/\/manufacturing\/downtime\/new\?opcId=/);
  await expect(page.getByLabel("Workstation")).toHaveValue(job.press, { timeout: 30_000 });
  await expect(page.getByLabel("Operation Card")).toHaveValue(printing._id);
  await page.getByLabel("Stop reason").selectOption({ label: reason });
  await page.getByLabel("From").fill("2026-11-14T09:00");
  await page.getByRole("button", { name: "Save" }).click();

  // Saved with no end: the machine is down now; End now ends it
  await expect(page).toHaveURL(/\/manufacturing\/downtime\/edit\/[0-9a-f]{24}$/, { timeout: 30_000 });
  await expect(page.getByTestId("dte-status")).toHaveText("Down now");
  await expect(page.getByTestId("dte-headline")).toContainText("is down since 2026-11-14 09:00");
  await page.getByRole("button", { name: "End now" }).click();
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
  await page.getByTestId("reports-sidebar").getByText("Operation Card summary").click();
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
    await ask.getByLabel("Operator").selectOption({ index: 1 });
    await ask.getByRole("button", { name: /^(Start|Resume)$/ }).click();
  }
};

test("The machine screen: Start, Pause, Resume and Complete a card on the press, its timer becoming its entry; the Shop Floor shows the press", async ({ page, seed, api }) => {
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

  // The press's screen: its card in the queue; Start runs it with its timer
  await page.goto(`/admin/manufacturing/machines/${job.press}`);
  const row = page.getByTestId(`queue-${printing.number}`);
  await expect(row).toBeVisible({ timeout: 30_000 });
  await pressStart(page, row.getByRole("button", { name: "Start" }));
  await expect(page.getByTestId("machine-running")).toContainText(printing.number, { timeout: 30_000 });
  await expect(page.getByTestId("machine-state")).toHaveText("Running");
  await expect(page.getByTestId("machine-timer")).toHaveText(/^\d{2}:\d{2}:\d{2}$/);

  // The Plant Floor board, by machine (owner 2026-12-02): the press in Production, running this card for its job (its strip
  // and its card first); the Idle tile hides it, Production shows it; the running strip opens the card
  await page.goto("/admin/manufacturing/machines");
  const onFloor = page.getByTestId("floor-col-Heidelberg E2E");
  await expect(onFloor.getByTestId("floor-machine-state")).toHaveText("Production", { timeout: 30_000 });
  await expect(onFloor.getByTestId("machine-running-card")).toHaveAttribute("data-opc", printing.number);
  await expect(onFloor.getByTestId("machine-running-card")).toContainText(job.jobCardNo);
  await expect(onFloor.getByTestId(`floor-card-${printing.number}`)).toHaveAttribute("data-state", "running");
  await page.getByTestId("floor-status-filter").selectOption("Idle");
  await expect(page.getByTestId("floor-col-Heidelberg E2E")).toHaveCount(0);
  await page.getByTestId("floor-status-filter").selectOption("Production");
  await expect(onFloor).toBeVisible();
  await onFloor.getByTestId("machine-running-card").click();
  await expect(page).toHaveURL(/\/admin\/manufacturing\/operation-cards\/(edit\/)?[0-9a-f]{24}/);
  await page.goto(`/admin/manufacturing/machines/${job.press}`);
  await expect(page.getByTestId("machine-running")).toContainText(printing.number, { timeout: 30_000 });
  // Paused (a plain pause: no downtime): on hold, back in the queue to Resume
  await page.getByRole("button", { name: "Pause" }).click();
  await expect(page.getByTestId("pause-dialog")).toBeVisible();
  await page.getByTestId("pause-dialog").getByRole("button", { name: "Pause" }).click();
  await expect(page.getByTestId(`queue-${printing.number}`).getByRole("button", { name: "Resume" })).toBeVisible({ timeout: 30_000 });
  // Its own page (ERPNext: the Job Card's Resume Job, Pause Job): on hold; resumed there, its timer running
  await page.goto(`/admin/manufacturing/operation-cards/edit/${printing._id}`);
  await expect(page.getByTestId("opc-status")).toHaveText("On hold", { timeout: 30_000 });
  await pressStart(page, page.getByRole("button", { name: "Resume" }));
  await expect(page.getByTestId("opc-status")).toHaveText("Work in progress", { timeout: 30_000 });
  await expect(page.getByTestId("opc-timer")).toHaveText(/^\d{2}:\d{2}:\d{2}$/);
  // Running: its machine console has Pause and Complete (owner 2026-11-21)
  const panel = page.getByTestId("opc-console");
  await expect(panel.getByRole("button", { name: "Complete" })).toBeVisible();
  await expect(panel.getByRole("button", { name: "Pause" })).toBeVisible();
  await expect(page.getByTestId("opc-console-state")).toHaveText("Running");
  // The machines' screens (off the menu for now, owner 2026-11-21; Plant Floor's address opens the Shop Floor): the press running; its screen
  await page.goto("/admin/manufacturing/floor");
  await expect(page).toHaveURL(/\/admin\/manufacturing\/shop-floor$/);
  await page.goto("/admin/manufacturing/machines");
  const pressRow = page.getByTestId("floor-col-Heidelberg E2E");
  await expect(pressRow.getByTestId("floor-machine-state")).toHaveText("Production", { timeout: 30_000 });
  await pressRow.getByTestId("floor-open-screen").click();
  await page.getByTestId("machine-running").getByRole("button", { name: "Complete" }).click();
  // What the console measured is shown, not asked (owner 2026-11-23): its minutes, the press, its runs; Change opens the boxes
  const measured = page.getByTestId("entry-measured");
  await expect(measured).toContainText("From the machine console", { timeout: 30_000 });
  await expect(measured).toContainText("on Heidelberg E2E");
  await expect(measured).toContainText("2 runs");
  await expect(page.getByLabel("Running minutes")).toHaveCount(0);
  await page.getByTestId("entry-measured-change").click();
  await expect(page.getByText("Running minutes")).toBeVisible();
  await expect(page.getByText("From the machine console")).toHaveCount(0);
  await page.getByLabel("Good").fill("380");
  await page.getByRole("button", { name: "Save entry" }).click();
  await expect(page.getByTestId("machine-running")).toContainText("Nothing running", { timeout: 30_000 });
  const card = await api.get(`/operation-cards/${printing._id}`);
  expect(card.totals.good).toBe(380);
  // The entry carries what the console measured: the press and the operator chosen at Start
  const saved = card.rows[card.rows.length - 1];
  expect(saved.machineName).toBe("Heidelberg E2E");
});

test("Shop Floor (owner 2026-11-21): the jobs on the floor with their progress and where each is; a job's operations, the unlocked ones open; the console's Pause with a reason makes a downtime that Resume ends", async ({ page, seed, api }) => {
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

  // Level 3, the console: Start; Pause with a machine reason: the press is down, its Downtime Entry listed
  const panel = page.getByTestId("opc-console");
  await expect(page.getByTestId("opc-console-state")).toHaveText("Ready to start", { timeout: 30_000 });
  await pressStart(page, panel.getByRole("button", { name: "Start" }));
  await expect(page.getByTestId("opc-console-state")).toHaveText("Running", { timeout: 30_000 });
  await panel.getByRole("button", { name: "Pause" }).click();
  const pause = page.getByTestId("pause-dialog");
  await pause.getByText(`${reason}: machine down`).click();
  await pause.getByRole("button", { name: "Pause" }).click();
  await expect(page.getByTestId("opc-console-state")).toHaveText("Machine down", { timeout: 30_000 });
  await expect(page.getByTestId("opc-console-down")).toContainText(reason);
  await expect(page.getByTestId("opc-console-downtime")).toContainText("Still down");
  // Resume ends it: the press runs again, its downtime ended
  await pressStart(page, panel.getByRole("button", { name: "Resume" }));
  await expect(page.getByTestId("opc-console-state")).toHaveText("Running", { timeout: 30_000 });
  await expect(page.getByTestId("opc-console-down")).toHaveCount(0);
  await expect(page.getByTestId("opc-console-downtime")).not.toContainText("Still down");
  const stop = (await api.get(`/operation-cards/${printing._id}`)).downtime[0];
  expect([stop.status, stop.reason]).toEqual(["ended", reason]);
  // On the Downtime page too
  await page.goto("/admin/manufacturing/downtime");
  await expect(page.locator("tbody tr").filter({ has: page.getByTestId(`dte-${stop.number}`) })).toContainText(reason, { timeout: 30_000 });

  // Complete with what it gave (380 of 400, not its last): printing is started, and the guillotine unlocks on what it gave
  await page.goto(`/admin/manufacturing/operation-cards/edit/${printing._id}`);
  await page.getByTestId("opc-console").getByRole("button", { name: "Complete" }).click();
  await page.getByLabel("Good").fill("380");
  await page.getByRole("button", { name: "Save entry" }).click();
  await expect(page.getByTestId("opc-console-state")).not.toHaveText("Running", { timeout: 30_000 });
  await page.goto("/admin/manufacturing/shop-floor");
  await page.getByPlaceholder("Search").first().fill(job.jobCardNo);
  await expect(floorRow(page, job).getByTestId("job-now-at")).toHaveText("Printing (front): started", { timeout: 30_000 });
  // Its job, from the card's Job link: its downtime on the right; the guillotine now open
  await page.goto(`/admin/manufacturing/operation-cards/${printing._id}`);
  await page.getByTestId("opc-console").waitFor();
  await page.getByRole("tab", { name: "Details" }).click();
  await page.getByRole("link", { name: job.jobCardNo }).first().click();
  await expect(page).toHaveURL(new RegExp(`/manufacturing/shop-floor/${job.id}$`), { timeout: 30_000 });
  await expect(page.getByTestId("floor-job-connections")).toContainText(stop.number);
  const next = page.getByTestId("job-operations").locator("tbody tr").nth(1);
  await expect(next.locator("[data-state]")).toHaveAttribute("data-state", "ready", { timeout: 30_000 });
  await expect(next.getByTestId("lane-open")).toBeVisible();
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

  // The guillotine step at the job worker: its Edit, Create ▾ Job Work Challan
  await page.goto(`/admin/manufacturing/operation-cards/edit/${guillotine._id}`);
  await expect(page.getByTestId("opc-status")).toBeVisible({ timeout: 30_000 });
  // Owner 2026-11-26: an outside step's next step is Send to job worker: a DRAFT challan of what the step before gave
  await expect(page.getByRole("button", { name: "Send to job worker" })).toBeVisible({ timeout: 30_000 });
  await page.getByRole("button", { name: "Send to job worker" }).click();
  const dialog = page.getByTestId("challan-dialog");
  await expect(dialog.getByLabel("Pieces that go")).toHaveValue("380", { timeout: 30_000 });
  await expect(dialog.getByTestId("challan-lines")).toContainText("Art Card");
  await dialog.getByLabel("Vehicle").fill("gj01ab1234");
  // No job worker's charge asked (owner 2026-11-17: no cost for now)
  await expect(dialog.getByLabel("Charge a unit")).toHaveCount(0);
  await dialog.getByRole("button", { name: "Make draft challan" }).click();
  // A draft: nothing has left; its Submit sends it
  await expect(page).toHaveURL(/\/manufacturing\/job-work\/edit\/[0-9a-f]{24}$/, { timeout: 30_000 });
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
  await expect(page.getByTestId("opc-sidebar-quality")).toContainText("Rejected", { timeout: 30_000 });
  // Its own page: the readings, cancelled with a reason
  await page.getByTestId("opc-sidebar-quality").getByRole("link").first().click();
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
});

test("The in-process check between steps (owner 2026-11-21; ERPNext: Quality Inspection Required, Stop): printing ticked on the Process Master; after Complete its check opens and the next step waits; rejected it still waits; accepted the next step opens", async ({ page, seed, api }) => {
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
  await expect(page.getByTestId("opc-headline")).toContainText("passes to the next step once the check is accepted");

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

  // Rejected (1.7 is out of range): it still waits; a corrective card is offered
  await ops.getByTestId(`lane-${printing.number}`).getByTestId("lane-open").click();
  await panel.getByRole("button", { name: "Quality check" }).click();
  for (const box of await check.getByLabel(/^Result: /).all()) await box.selectOption("pass");
  await check.getByLabel("Density cyan reading 1").fill("1.7");
  await check.getByLabel("Note", { exact: true }).fill("cyan heavy: ink key 4 cut");
  await check.getByRole("button", { name: "Save as rejected" }).click();
  await expect(page.getByTestId("opc-console-state")).toHaveText("QC rejected", { timeout: 30_000 });
  await expect(panel.getByRole("button", { name: "Corrective card" })).toBeVisible();

  // A new check accepted: what it gave goes on; the next step opens; off the Waiting for QC tab
  await panel.getByRole("button", { name: "Quality check" }).click();
  for (const box of await check.getByLabel(/^Result: /).all()) await box.selectOption("pass");
  await check.getByLabel("Density cyan reading 1").fill("1.45");
  await check.getByRole("button", { name: "Save as accepted" }).click();
  await expect(page.getByTestId("opc-console-qc")).toContainText("accepted", { timeout: 30_000 });
  await page.goto(`/admin/manufacturing/shop-floor/${job.id}`);
  await expect(page.getByTestId("job-operations").locator("tbody tr").nth(1).getByTestId("lane-open")).toBeVisible({ timeout: 30_000 });
  await page.goto("/admin/manufacturing/shop-floor");
  await page.getByRole("button", { name: "Waiting for QC" }).click();
  await expect(page.getByTestId(`floor-job-${job.jobCardNo}`)).toHaveCount(0, { timeout: 30_000 });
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
  await expect(page.getByTestId("report-poorQuality")).toHaveCount(0);
  for (const [key, words] of [["qc", "Rejection rate"], ["loss", "Pieces lost"]]) {
    await page.getByTestId(`report-${key}`).click();
    await expect(page.getByTestId("report-figures")).toContainText(words, { timeout: 30_000 });
  }
  await page.getByTestId("report-operations").click();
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
