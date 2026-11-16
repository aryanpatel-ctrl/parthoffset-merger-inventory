/**
 * Production Jobs (backend/docs/manufacturing-erp-flow.md F2; ERPNext: the Work Order list and form): a ready job is
 * submitted to production from its page, its Operation Cards made; it is stopped with a reason, opened again, and taken
 * back to open with a reason, its Operation Cards cancelled. Every control is used through the screen.
 */
import { test, expect } from "./fixtures";

const status = (page) => page.getByTestId("job-status");

test("a ready job is submitted to production, stopped, opened again and taken back to open, all from its page", async ({ page, seed }) => {
  const job = await seed.seedFloorJob();

  // The list: under To submit, with its count; the row opens its page
  await page.goto("/admin/manufacturing/jobs");
  const row = page.getByTestId(`job-${job.jobCardNo}`);
  await expect(row).toBeVisible({ timeout: 30_000 });
  await expect(row).toContainText("Open");
  await row.click();
  await expect(page).toHaveURL(new RegExp(`/admin/manufacturing/jobs/${job.id}`));
  await expect(status(page)).toHaveText("Open");
  await expect(page.getByTestId("submit-check")).toContainText("Artworks approved");
  await expect(page.getByTestId("check-plan")).toHaveAttribute("data-state", "ok");
  await expect(page.getByRole("tab", { name: "Operation Cards" })).toBeVisible();

  // Submit: a warning asks its reason first; then the Operation Cards are made
  await page.getByRole("button", { name: "Submit to production" }).click();
  const dialog = page.getByRole("alertdialog");
  if (await dialog.isVisible().catch(() => false)) {
    await dialog.getByRole("textbox").fill("the client takes what comes");
    await dialog.getByRole("button", { name: "Submit to production" }).click();
  }
  await expect(status(page)).toHaveText("Not started", { timeout: 30_000 });
  await expect(page.getByTestId("submitted-check")).toBeVisible();
  await page.getByRole("tab", { name: /Operation Cards \(\d+\)/ }).click();
  await expect(page.getByTestId("opc-1")).toContainText(/OPC-\d{4}-\d{4}/);
  await expect(page.getByTestId("opc-1")).toContainText("Open");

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
  await page.getByRole("tab", { name: "Operation Cards" }).click();
  await expect(page.getByTestId("operation-cards")).toContainText("made when it is submitted to production");

  // The list again: it waits under To submit; the Not started tab is empty of it
  await page.goto("/admin/manufacturing/jobs?tab=not_started");
  await expect(page.getByTestId(`job-${job.jobCardNo}`)).toHaveCount(0);
});

test("Start sends the job's material from the store into its work in process: the job is in process and its page shows what is there", async ({ page, seed }) => {
  const job = await seed.seedFloorJob();
  await page.goto(`/admin/manufacturing/jobs/${job.id}`);
  await expect(status(page)).toHaveText("Open", { timeout: 30_000 });
  await page.getByRole("button", { name: "Submit to production" }).click();
  const dialog = page.getByRole("alertdialog");
  if (await dialog.isVisible().catch(() => false)) {
    await dialog.getByRole("textbox").fill("the client takes what comes");
    await dialog.getByRole("button", { name: "Submit to production" }).click();
  }
  await expect(status(page)).toHaveText("Not started", { timeout: 30_000 });

  // Start: the Material Issue form, its MR already chosen
  await page.getByRole("button", { name: "Start" }).click();
  await expect(page).toHaveURL(/\/admin\/inventory\/material-issue\/new\?mrId=/);
  await page.getByRole("button", { name: "Select Person" }).click();
  await page.getByRole("menuitem", { name: /E2E Admin/ }).click();
  const row = page.getByRole("row", { name: /Art Card - 300 GSM/ });
  await row.getByRole("spinbutton").fill("400");
  await row.getByRole("spinbutton").press("Tab");
  await page.getByRole("button", { name: "Confirm Issue" }).click();
  await expect(page).toHaveURL(/\/inventory\/material-issue\/[0-9a-f]{24}$/, { timeout: 30_000 });

  // The job: in process, its paper in its work in process
  await page.goto(`/admin/manufacturing/jobs/${job.id}`);
  await expect(status(page)).toHaveText("In process", { timeout: 30_000 });
  await expect(page.getByTestId("job-wip")).toContainText("Art Card - 300 GSM");
  await expect(page.getByTestId("job-wip")).toContainText("400");
  await expect(page.getByRole("button", { name: "Send more material" })).toBeVisible();
});

test("an Operation Card takes an entry from its page: the step's good, its status and the job's progress follow", async ({ page, seed }) => {
  const job = await seed.seedFloorJob();
  await page.goto(`/admin/manufacturing/jobs/${job.id}`);
  await expect(status(page)).toHaveText("Open", { timeout: 30_000 });
  await page.getByRole("button", { name: "Submit to production" }).click();
  const dialog = page.getByRole("alertdialog");
  if (await dialog.isVisible().catch(() => false)) {
    await dialog.getByRole("textbox").fill("the client takes what comes");
    await dialog.getByRole("button", { name: "Submit to production" }).click();
  }
  await expect(status(page)).toHaveText("Not started", { timeout: 30_000 });
  await page.getByRole("button", { name: "Start" }).click();
  await page.getByRole("button", { name: "Select Person" }).click();
  await page.getByRole("menuitem", { name: /E2E Admin/ }).click();
  const row = page.getByRole("row", { name: /Art Card - 300 GSM/ });
  await row.getByRole("spinbutton").fill("400");
  await row.getByRole("spinbutton").press("Tab");
  await page.getByRole("button", { name: "Confirm Issue" }).click();
  await expect(page).toHaveURL(/\/inventory\/material-issue\/[0-9a-f]{24}$/, { timeout: 30_000 });

  // The job's first Operation Card, from its Operation Cards tab
  await page.goto(`/admin/manufacturing/jobs/${job.id}?tab=operations`);
  await page.getByTestId("opc-1").click();
  await expect(page).toHaveURL(/\/admin\/manufacturing\/operation-cards\/[0-9a-f]{24}/);
  await expect(page.getByTestId("opc-status")).toHaveText("Open", { timeout: 30_000 });
  await expect(page.getByTestId("opc-headline")).toContainText("Ready for 400 more");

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
  await page.getByRole("tab", { name: /Entries/ }).click();
  await expect(page.getByTestId("entry-1")).toContainText("380");
  // Its Activity: the entry in the card's timeline (Phase 1: one timeline on every document)
  await page.getByRole("tab", { name: /Activity/ }).click();
  await expect(page.getByTestId("opc-activity")).toContainText(/entered 380 \w+ good \(entry 1\)/);
  await expect(page.getByTestId("opc-activity")).toContainText("created this from");

  // The job's page: its Operation Cards running
  await page.goto(`/admin/manufacturing/jobs/${job.id}`);
  await expect(page.getByTestId("steps-progress-words")).toContainText("1 in progress");
});

test("Finish receives the job's pieces from its last step: a Production Receipt, its page, the job completed", async ({ page, seed, api }) => {
  const job = await seed.seedFloorJob();
  // Submitted and its paper sent, through the screens
  await page.goto(`/admin/manufacturing/jobs/${job.id}`);
  await expect(status(page)).toHaveText("Open", { timeout: 30_000 });
  await page.getByRole("button", { name: "Submit to production" }).click();
  const ask = page.getByRole("alertdialog");
  if (await ask.isVisible().catch(() => false)) {
    await ask.getByRole("textbox").fill("the client takes what comes");
    await ask.getByRole("button", { name: "Submit to production" }).click();
  }
  await expect(status(page)).toHaveText("Not started", { timeout: 30_000 });
  await page.getByRole("button", { name: "Start" }).click();
  await page.getByRole("button", { name: "Select Person" }).click();
  await page.getByRole("menuitem", { name: /E2E Admin/ }).click();
  const paper = page.getByRole("row", { name: /Art Card - 300 GSM/ });
  await paper.getByRole("spinbutton").fill("400");
  await paper.getByRole("spinbutton").press("Tab");
  await page.getByRole("button", { name: "Confirm Issue" }).click();
  await expect(page).toHaveURL(/\/inventory\/material-issue\/[0-9a-f]{24}$/, { timeout: 30_000 });
  // Each step entered, as the floor's supervisor types them
  const ops = (await api.get(`/production-jobs/${job.id}`)).operations;
  for (const op of ops) await api.post(`/operation-cards/${op._id}/entries`, { good: 380 });  

  await page.goto(`/admin/manufacturing/jobs/${job.id}`);
  await expect(page.getByTestId("job-status")).toHaveText("In process", { timeout: 30_000 });
  await page.getByRole("button", { name: "Finish" }).click();
  const dialog = page.getByTestId("finish-dialog");
  await expect(dialog.getByTestId("finish-rows")).toContainText("380");
  await dialog.getByTestId("finish-final").click();
  // The bin weighed: 2.5 Kg of scrap to the scrap yard
  await dialog.getByTestId("finish-scrap").fill("2.5");
  await dialog.getByRole("button", { name: "Receive" }).click();
  await expect(page.getByTestId("job-status")).toHaveText("Completed", { timeout: 30_000 });
  await expect(page.getByTestId("job-progress-words")).toContainText("380 received");

  // Its receipt, from the sidebar
  await page.getByTestId("job-sidebar").getByRole("link", { name: /PRD-\d{4}-\d{4}/ }).click();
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
  await qc.getByRole("button", { name: "Save decision" }).click();
  await expect(page.getByTestId("prd-sidebar").getByRole("link", { name: /FQC-\d{4}-\d{4}/ })).toBeVisible({ timeout: 30_000 });
  await page.getByTestId("prd-sidebar").getByRole("link", { name: /FQC-\d{4}-\d{4}/ }).click();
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
  await page.goto(`/admin/manufacturing/jobs/${job.id}`);
  await expect(status(page)).toHaveText("Open", { timeout: 30_000 });
  await page.getByRole("button", { name: "Submit to production" }).click();
  const ask = page.getByRole("alertdialog");
  if (await ask.isVisible().catch(() => false)) {
    await ask.getByRole("textbox").fill("the client takes what comes");
    await ask.getByRole("button", { name: "Submit to production" }).click();
  }
  await expect(status(page)).toHaveText("Not started", { timeout: 30_000 });
  await page.getByRole("button", { name: "Start" }).click();
  await page.getByRole("button", { name: "Select Person" }).click();
  await page.getByRole("menuitem", { name: /E2E Admin/ }).click();
  const paper = page.getByRole("row", { name: /Art Card - 300 GSM/ });
  await paper.getByRole("spinbutton").fill("400");
  await paper.getByRole("spinbutton").press("Tab");
  await page.getByRole("button", { name: "Confirm Issue" }).click();
  await expect(page).toHaveURL(/\/inventory\/material-issue\/[0-9a-f]{24}$/, { timeout: 30_000 });

  // The client cut the order: Status ▾ Close… ends it short with its paper still in its work in process
  await page.goto(`/admin/manufacturing/jobs/${job.id}`);
  await expect(status(page)).toHaveText("In process", { timeout: 30_000 });
  await page.getByRole("button", { name: "Status" }).click();
  await page.getByRole("menuitem", { name: "Close…" }).click();
  const close = page.getByTestId("close-dialog");
  await expect(close.getByTestId("close-does")).toContainText("Operation Cards are cancelled");
  await expect(close.getByTestId("close-does")).toContainText("Return leftovers sends it back");
  await expect(close.getByTestId("close-figures")).toContainText("Material issued");
  await close.getByRole("textbox").fill("order cut by the client");
  await close.getByRole("button", { name: "Close job" }).click();
  await expect(status(page)).toHaveText("Closed", { timeout: 30_000 });
  await expect(page.getByTestId("job-headline")).toContainText("Closed: order cut by the client");
  await expect(page.getByTestId("job-headline")).toContainText("Return leftovers sends them back");

  // Its paper goes back after the close (ERPNext: Return Components); a closed job is final: no Re-open
  await page.getByRole("button", { name: "Return leftovers" }).click();
  const back = page.getByRole("alertdialog");
  await expect(back.getByTestId("leftovers-form")).toContainText("Art Card");
  await back.getByRole("textbox").fill("order cut by the client");
  await back.getByRole("button", { name: "Return" }).click();
  await expect(page.getByTestId("job-wip")).toHaveCount(0, { timeout: 30_000 });
  await expect(page.getByTestId("job-closure")).toContainText("Material returned");
  await expect(page.getByRole("button", { name: "Re-open" })).toHaveCount(0);
});

test("A machine stopped: a Downtime Entry from its Operation Card, ended, in the list and the Downtime Analysis", async ({ page, seed, api }) => {
  const job = await seed.seedFloorJob();
  const reason = `Paper jam E2E ${Date.now() % 100000}`;
  await api.post("/inventory/reasons", { kind: "downtime", code: `JAM${Date.now() % 100000}`, label: reason });
  await api.post(`/production-jobs/${job.id}/submit`, { reason: "the client takes what comes" });
  const printing = (await api.get(`/production-jobs/${job.id}`)).operations.find((o) => o.operation === "printing");

  // From its Operation Card: Create ▾ Downtime Entry, its workstation and card filled in
  await page.goto(`/admin/manufacturing/operation-cards/${printing._id}`);
  await expect(page.getByTestId("opc-status")).toBeVisible({ timeout: 30_000 });
  await page.getByRole("button", { name: "Create" }).click();
  await page.getByRole("menuitem", { name: "Downtime Entry" }).click();
  await expect(page).toHaveURL(/\/manufacturing\/downtime\/new\?opcId=/);
  await expect(page.getByLabel("Workstation")).toHaveValue(job.press, { timeout: 30_000 });
  await expect(page.getByLabel("Operation Card")).toHaveValue(printing._id);
  await page.getByLabel("Stop reason").selectOption({ label: reason });
  await page.getByLabel("From").fill("2026-11-14T09:00");
  await page.getByRole("button", { name: "Save" }).click();

  // Saved with no end: the machine is down now; End now ends it
  await expect(page).toHaveURL(/\/manufacturing\/downtime\/[0-9a-f]{24}$/, { timeout: 30_000 });
  await expect(page.getByTestId("dte-status")).toHaveText("Down now");
  await expect(page.getByTestId("dte-headline")).toContainText("is down since 2026-11-14 09:00");
  await page.getByRole("button", { name: "End now" }).click();
  await expect(page.getByTestId("dte-status")).toHaveText("Ended", { timeout: 30_000 });
  const number = (await page.getByRole("heading", { level: 1 }).textContent()).trim();

  // In the list, and in the analysis by workstation and reason
  await page.goto("/admin/manufacturing/downtime");
  await expect(page.getByTestId(`dte-row-${number}`)).toContainText(reason, { timeout: 30_000 });
  await page.goto("/admin/manufacturing/downtime-analysis");
  await page.getByLabel("From").fill("2026-11-14");
  await expect(page.getByTestId("dta-machine-Heidelberg E2E")).toContainText(reason, { timeout: 30_000 });
  await expect(page.getByTestId("dta-reasons")).toContainText(reason);
  // Each entry, as ERPNext's Downtime Analysis lists them
  await expect(page.getByTestId("dta-list")).toContainText(reason);
});

test("A job's cost sheet, planned at its submit, and the manufacturing reports it shows in", async ({ page, seed, api }) => {
  const job = await seed.seedFloorJob();
  await api.post(`/production-jobs/${job.id}/submit`, { reason: "the client takes what comes" });
  await page.goto(`/admin/manufacturing/jobs/${job.id}`);
  await expect(page.getByTestId("job-status")).toHaveText("Not started", { timeout: 30_000 });
  await page.getByRole("tab", { name: "Cost" }).click();
  await expect(page.getByTestId("job-cost")).toContainText("Planned at its submit", { timeout: 30_000 });
  await expect(page.getByTestId("cost-materials")).toContainText("Art Card");
  await expect(page.getByTestId("cost-operations")).toContainText("Printing");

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
  await page.goto(`/admin/manufacturing/jobs/${job.id}`);
  await expect(status(page)).toHaveText("Open", { timeout: 30_000 });
  await page.getByRole("button", { name: "Submit to production" }).click();
  const ask = page.getByRole("alertdialog");
  if (await ask.isVisible().catch(() => false)) {
    await ask.getByRole("textbox").fill("the client takes what comes");
    await ask.getByRole("button", { name: "Submit to production" }).click();
  }
  await expect(status(page)).toHaveText("Not started", { timeout: 30_000 });
  await page.getByRole("button", { name: "Start" }).click();
  await page.getByRole("button", { name: "Select Person" }).click();
  await page.getByRole("menuitem", { name: /E2E Admin/ }).click();
  const paper = page.getByRole("row", { name: /Art Card - 300 GSM/ });
  await paper.getByRole("spinbutton").fill("400");
  await paper.getByRole("spinbutton").press("Tab");
  await page.getByRole("button", { name: "Confirm Issue" }).click();
  await expect(page).toHaveURL(/\/inventory\/material-issue\/[0-9a-f]{24}$/, { timeout: 30_000 });
  const printing = (await api.get(`/production-jobs/${job.id}`)).operations.find((o) => o.operation === "printing");
  await api.post(`/operation-cards/${printing._id}/entries`, { good: 380 });

  // Its printing step: Create ▾ Corrective Operation Card, 20 sheets printed again
  await page.goto(`/admin/manufacturing/operation-cards/${printing._id}`);
  await expect(page.getByTestId("opc-status")).toHaveText("Work in progress", { timeout: 30_000 });
  await page.getByRole("button", { name: "Create" }).click();
  await page.getByRole("menuitem", { name: "Corrective Operation Card" }).click();
  const dialog = page.getByTestId("corrective-dialog");
  await dialog.getByLabel(/Sheets to rework/).fill("20");
  await dialog.getByLabel("Why").fill("ink set-off on 20 sheets");
  await dialog.getByRole("button", { name: "Make card" }).click();
  await expect(page.getByTestId("opc-headline")).toContainText("Corrective card: reworks 20 Sheets", { timeout: 30_000 });

  // The job's page: Status ▾ Reprint…, 40 sheets with its reason
  await page.goto(`/admin/manufacturing/jobs/${job.id}`);
  await expect(status(page)).toHaveText("In process", { timeout: 30_000 });
  await page.getByRole("button", { name: "Status" }).click();
  await page.getByRole("menuitem", { name: "Reprint…" }).click();
  const reprint = page.getByTestId("reprint-dialog");
  await reprint.getByLabel("Printing sheets to reprint").fill("40");
  await reprint.getByLabel("Why").selectOption({ label: reason });
  await reprint.getByRole("button", { name: "Ask the reprint" }).click();
  await expect(page.getByTestId("job-reprints")).toContainText(reason, { timeout: 30_000 });
  await page.getByRole("tab", { name: /Operation Cards/ }).click();
  await expect(page.getByTestId("operation-cards")).toContainText("corrective");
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

test("The machine screen: Start, Pause, Resume and Complete a card on the press, its timer becoming its entry; the Plant Floor shows the press", async ({ page, seed, api }) => {
  const job = await seed.seedFloorJob();
  await page.goto(`/admin/manufacturing/jobs/${job.id}`);
  await expect(status(page)).toHaveText("Open", { timeout: 30_000 });
  await page.getByRole("button", { name: "Submit to production" }).click();
  const ask = page.getByRole("alertdialog");
  if (await ask.isVisible().catch(() => false)) {
    await ask.getByRole("textbox").fill("the client takes what comes");
    await ask.getByRole("button", { name: "Submit to production" }).click();
  }
  await expect(status(page)).toHaveText("Not started", { timeout: 30_000 });
  await page.getByRole("button", { name: "Start" }).click();
  await page.getByRole("button", { name: "Select Person" }).click();
  await page.getByRole("menuitem", { name: /E2E Admin/ }).click();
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
  // Paused: on hold, back in the queue to Resume
  await page.getByRole("button", { name: "Pause" }).click();
  await expect(page.getByTestId(`queue-${printing.number}`).getByRole("button", { name: "Resume" })).toBeVisible({ timeout: 30_000 });
  // Its own page (ERPNext: the Job Card's Resume Job, Pause Job): on hold; resumed there, its timer running
  await page.goto(`/admin/manufacturing/operation-cards/${printing._id}`);
  await expect(page.getByTestId("opc-status")).toHaveText("On hold", { timeout: 30_000 });
  await pressStart(page, page.getByRole("button", { name: "Resume" }));
  await expect(page.getByTestId("opc-status")).toHaveText("Work in progress", { timeout: 30_000 });
  await expect(page.getByTestId("opc-timer")).toHaveText(/^\d{2}:\d{2}:\d{2}$/);
  await expect(page.getByRole("button", { name: "Pause" })).toBeVisible();
  await page.goto("/admin/manufacturing/floor");
  await expect(page.getByTestId(`floor-${job.press}`)).toContainText("Running", { timeout: 30_000 });
  await page.getByTestId(`floor-${job.press}`).click();
  await page.getByTestId("machine-running").getByRole("button", { name: "Complete" }).click();
  await page.getByLabel("Good").fill("380");
  await page.getByRole("button", { name: "Save entry" }).click();
  await expect(page.getByTestId("machine-running")).toContainText("Nothing running", { timeout: 30_000 });
  const card = await api.get(`/operation-cards/${printing._id}`);
  expect(card.totals.good).toBe(380);
});

test("Job work: an outside step's challan sends the job's work to the job worker; its inward brings it back as the step's entry", async ({ page, seed, api }) => {
  const job = await seed.seedFloorJob();
  await page.goto(`/admin/manufacturing/jobs/${job.id}`);
  await expect(status(page)).toHaveText("Open", { timeout: 30_000 });
  await page.getByRole("button", { name: "Submit to production" }).click();
  const ask = page.getByRole("alertdialog");
  if (await ask.isVisible().catch(() => false)) {
    await ask.getByRole("textbox").fill("the client takes what comes");
    await ask.getByRole("button", { name: "Submit to production" }).click();
  }
  await expect(status(page)).toHaveText("Not started", { timeout: 30_000 });
  await page.getByRole("button", { name: "Start" }).click();
  await page.getByRole("button", { name: "Select Person" }).click();
  await page.getByRole("menuitem", { name: /E2E Admin/ }).click();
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

  // The guillotine step at the job worker: Create ▾ Job Work Challan
  await page.goto(`/admin/manufacturing/operation-cards/${guillotine._id}`);
  await expect(page.getByTestId("opc-status")).toBeVisible({ timeout: 30_000 });
  await page.getByRole("button", { name: "Create" }).click();
  await page.getByRole("menuitem", { name: "Job Work Challan" }).click();
  const dialog = page.getByTestId("challan-dialog");
  await expect(dialog.getByTestId("challan-lots")).toContainText("Art Card", { timeout: 30_000 });
  await dialog.getByLabel("Vehicle").fill("gj01ab1234");
  // The job worker's charge (ERPNext: the service item's rate): 0.5 a good unit
  await dialog.getByLabel("Charge a unit").fill("0.5");
  await dialog.getByRole("button", { name: "Send to job worker" }).click();
  await expect(page).toHaveURL(/\/manufacturing\/job-work\/[0-9a-f]{24}$/, { timeout: 30_000 });
  await expect(page.getByTestId("jwc-status")).toHaveText("At job worker");
  await expect(page.getByTestId("jwc-headline")).toContainText(supplierName);

  // The inward: everything back, the step's 380 good
  await page.getByRole("button", { name: "Record inward" }).click();
  const inward = page.getByTestId("inward-dialog");
  await inward.getByLabel("Good").fill("380");
  await inward.getByLabel("Their document").fill("JW/77");
  await inward.getByRole("button", { name: "Record inward" }).click();
  await expect(page.getByTestId("jwc-status")).toHaveText("Received", { timeout: 30_000 });
  await expect(page.getByTestId("jwc-inwards")).toContainText("JW/77");
  expect((await api.get(`/operation-cards/${guillotine._id}`)).totals.good).toBe(380);
  // Its 380 good charged at 0.5; the job worker's bill recorded against the challan (Create ▾ Job worker's bill)
  await expect(page.getByTestId("jwc-charged")).toContainText("190");
  await page.getByRole("button", { name: "Create" }).click();
  await page.getByRole("menuitem", { name: "Job worker's bill" }).click();
  const bill = page.getByTestId("bill-dialog");
  await bill.getByLabel("Bill number").fill("JW/B-12");
  await bill.getByLabel("Bill date").fill(new Date().toLocaleDateString("en-CA", { timeZone: "Asia/Kolkata" }));
  await bill.getByLabel("Taxable amount (₹)").fill("200");
  await bill.getByRole("button", { name: "Record bill" }).click();
  await expect(bill).toBeHidden({ timeout: 30_000 });
  await expect(page.getByTestId("jwc-billed")).toContainText("200", { timeout: 30_000 });
  await expect(page.getByTestId("jwc-sidebar-bills")).toContainText("Bill JW/B-12");

  // Its timeline: the bill and the inward as entries, newest first; a comment added and removed by its writer
  const activity = page.getByTestId("jwc-activity");
  await expect(activity).toContainText("recorded bill JW/B-12 of ₹200");
  await expect(activity).toContainText("recorded inward 1 (JW/77)");
  await activity.getByLabel("Add a comment").fill("Driver said two bundles were wet");
  await activity.getByTestId("jwc-activity-comment-send").click();
  await expect(activity.getByTestId("jwc-activity-entry").first()).toContainText("Driver said two bundles were wet");
  await activity.getByTestId("jwc-activity-comment-remove").click();
  await expect(activity).not.toContainText("Driver said two bundles were wet");

  // Print challan: its PDF opens in a tab (the page's own print came out blank), and the print is in the timeline
  // (headless Chromium can't show a PDF in a tab, so the PDF the tab is given is checked)
  const tab = page.waitForEvent("popup");
  const pdf = page.waitForResponse((r) => /\/job-work\/[0-9a-f]{24}\/pdf$/.test(r.url()));
  await page.getByRole("button", { name: "More" }).click();
  await page.getByRole("menuitem", { name: "Print challan" }).click();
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
  await page.getByRole("button", { name: "New check list" }).click();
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

  // The printing card's in-process check: 1.7 is out of range, saved as rejected with a note
  await page.goto(`/admin/manufacturing/operation-cards/${printing._id}`);
  await expect(page.getByTestId("opc-status")).toBeVisible({ timeout: 30_000 });
  await page.getByRole("button", { name: "Create" }).click();
  await page.getByRole("menuitem", { name: "In-process quality check" }).click();
  const check = page.getByTestId("process-qc-dialog");
  await check.getByLabel("Density cyan reading 1").fill("1.7");
  await expect(check.getByTestId("reading-1")).toContainText("Fail");
  await check.getByLabel("Note", { exact: true }).fill("cyan heavy: ink key 4 cut");
  await check.getByRole("button", { name: "Save as rejected" }).click();
  await expect(page.getByTestId("opc-sidebar-quality")).toContainText("Rejected", { timeout: 30_000 });
  // Its own page: the readings, cancelled with a reason
  await page.getByTestId("opc-sidebar-quality").getByRole("link").first().click();
  await expect(page.getByTestId("pqc-status")).toHaveText("Rejected", { timeout: 30_000 });
  await expect(page.getByTestId("pqc-readings")).toContainText("1.7");
  await page.getByRole("button", { name: "Status" }).click();
  await page.getByRole("menuitem", { name: "Cancel…" }).click();
  const why = page.getByRole("alertdialog");
  await why.getByRole("textbox").fill("read on the wrong sheet");
  await why.getByRole("button", { name: "Cancel check" }).click();
  await expect(page.getByTestId("pqc-status")).toHaveText("Cancelled", { timeout: 30_000 });
});

test("A job's Pick List (ERPNext: Pick List): its materials bin by bin from Create ▾; the Plant Floor filtered by state; the jobs list's Produced", async ({ page, seed, api }) => {
  const job = await seed.seedFloorJob();
  await api.post(`/production-jobs/${job.id}/submit`, { reason: "the client takes what comes" });
  await page.goto(`/admin/manufacturing/jobs/${job.id}`);
  await expect(status(page)).toHaveText("Not started", { timeout: 30_000 });
  // Its connections on the right (owner 2026-11-16)
  const sideBox = await page.getByTestId("job-sidebar").boundingBox();
  expect(sideBox.x).toBeGreaterThan((page.viewportSize()?.width ?? 1280) / 2);
  await page.getByRole("button", { name: "Create" }).click();
  await page.getByRole("menuitem", { name: "Pick List" }).click();
  await expect(page).toHaveURL(new RegExp(`/manufacturing/jobs/${job.id}/pick-list$`));
  await expect(page.getByTestId("pick-walk")).toContainText("Art Card", { timeout: 30_000 });
  await expect(page.getByTestId("pick-headline")).toContainText(/pick/);
  await expect(page.getByRole("button", { name: "Make the Material Issue" })).toBeVisible();

  // The Plant Floor: Idle machines only, then all
  await page.goto("/admin/manufacturing/floor");
  await page.getByTestId("floor-filters").getByRole("button", { name: /^Idle/ }).click();
  await expect(page.getByTestId("floor-filters").getByRole("button", { name: /^Idle/ })).toHaveAttribute("aria-pressed", "true");
  await page.getByTestId("floor-filters").getByRole("button", { name: /^All/ }).click();

  // The jobs list says what each job produced
  await page.goto("/admin/manufacturing/jobs");
  await page.getByTestId("status-not_started").click();
  await expect(page.getByTestId(`job-produced-${job.jobCardNo}`)).toHaveText("—", { timeout: 30_000 });
});

test("The one list (ERPNext's list view): sort by a column on the server, From / To, rows a page, Download as Excel, all kept in the address", async ({ page, seed }) => {
  const job = await seed.seedFloorJob();
  await page.goto("/admin/manufacturing/jobs?tab=all");
  await expect(page.getByTestId(`job-${job.jobCardNo}`)).toBeVisible({ timeout: 30_000 });
  // Sort by the job's number, then the other way: the address keeps it
  await page.getByTestId("sort-number").click();
  await expect(page).toHaveURL(/sort=-number/);
  await page.getByTestId("sort-number").click();
  await expect(page).toHaveURL(/sort=number(&|$)/);
  // Made today: it is there; from tomorrow: it is not
  const today = new Date().toLocaleDateString("en-CA", { timeZone: "Asia/Kolkata" });
  const tomorrow = new Date(Date.now() + 864e5).toLocaleDateString("en-CA", { timeZone: "Asia/Kolkata" });
  await page.getByLabel("From date").fill(today);
  await expect(page.getByTestId(`job-${job.jobCardNo}`)).toBeVisible({ timeout: 30_000 });
  await page.getByLabel("From date").fill(tomorrow);
  await expect(page.getByTestId(`job-${job.jobCardNo}`)).toHaveCount(0, { timeout: 30_000 });
  await page.getByRole("button", { name: "Clear filters" }).click();
  await expect(page.getByTestId(`job-${job.jobCardNo}`)).toBeVisible({ timeout: 30_000 });
  // 50 rows a page, kept in the address
  await page.getByLabel("Rows a page").selectOption("50");
  await expect(page).toHaveURL(/limit=50/);
  // Download: the same list as an Excel file
  const file = page.waitForEvent("download");
  await page.getByTestId("jobs-list-download").click();
  expect((await file).suggestedFilename()).toBe("ProductionJobs.xlsx");
});

test("The reports ERPNext has: production analytics week by week, the QC summary, process loss, cost of poor quality; a chart; the workstation filter", async ({ page }) => {
  await page.goto("/admin/manufacturing/reports/production");
  await expect(page.getByTestId("report-figures")).toContainText("Pieces received", { timeout: 30_000 });
  await page.getByLabel("Status").selectOption("weekly");
  await expect(page.getByTestId("report-production-rows")).toContainText("Week of", { timeout: 30_000 });
  for (const [key, words] of [["qc", "Rejection rate"], ["loss", "Pieces lost"], ["poorQuality", "Sheets reprinted"]]) {
    await page.getByTestId(`report-${key}`).click();
    await expect(page.getByTestId("report-figures")).toContainText(words, { timeout: 30_000 });
  }
  await page.getByTestId("report-operations").click();
  await expect(page.getByLabel("Workstation")).toBeVisible({ timeout: 30_000 });
});
