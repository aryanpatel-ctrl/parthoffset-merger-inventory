/**
 * The stages of one job on the screens, Order Received to Close-out (used by twenty-jobs.spec.js). Each stage acts
 * the way a person does on that screen and waits for the state the screen shows (a status, an address, a toast),
 * never a fixed time. `job` keeps what a stage made (ids, numbers) so later stages find their rows. `api` is used
 * only to read ids and numbers (and where a stage says so in its comment).
 */
import { expect } from "@playwright/test";
import { pickMenu, ddmmyyyy, escapeRe, rowsOf, idOf, PNG, cmykPdf, rowAction, answerReason, listRow } from "./live-support.js";

/** Which of several waits comes first (its name); the others are let go quietly */
const firstOf = (waits) => Promise.any(Object.entries(waits).map(([name, p]) => p.then(() => name))).catch((e) => { throw e.errors?.[0] ?? e; });

/** Reads until it finds something (the server has it a moment after the screen saved it) */
const found = async (read, timeout = 30_000) => {
  let value;
  await expect.poll(async () => { value = await read(); return !!value; }, { timeout }).toBe(true);
  return value;
};

// ------------------------------------------------------------------ 1. Order Received
export const createOrder = async (page, api, job) => {
  await page.goto("/admin/order-received/create");
  await expect(page.getByRole("button", { name: "Create Order" })).toBeVisible();
  // The product fills its client, category and GSM (the old form, 2026-12-03)
  await pickMenu(page, page, "Select Product", new RegExp(escapeRe(job.product.code)), { search: job.product.code });
  await expect(page.getByRole("button", { name: "Select Client Name", exact: true })).toHaveCount(0, { timeout: 20_000 });
  await pickMenu(page, page, "Select Paper Type", new RegExp(`^${escapeRe(job.paperType)}$`));
  await page.getByPlaceholder("Enter P.O. NO").fill(job.poNo);
  await page.getByPlaceholder("DD/MM/YYYY").nth(1).fill(ddmmyyyy(0));
  await pickMenu(page, page, "Select Order Mode", "EMail");
  await page.getByPlaceholder("Enter ArtWork Number").fill(job.artworkNo);
  await page.getByPlaceholder("Enter total quantity").fill(String(job.quantity));
  await pickMenu(page, page, "Select Delivery At", /^Office/);
  const address = page.getByPlaceholder("Enter delivery at address");
  if (await address.isVisible().catch(() => false) && !(await address.inputValue())) await address.fill(`${job.client.name}, office`);
  await page.getByRole("button", { name: "Create Order" }).click();
  // Saved: the order's own page
  await expect(page).toHaveURL(/\/admin\/order-received\/view\/[0-9a-f]{24}$/);
  job.orderId = page.url().split("/").pop();
  const heading = page.getByRole("heading", { level: 1 }).first();
  await expect(heading).toHaveText(/\S/);
  job.orderNo = (await heading.textContent()).trim();
  await expect(page.getByTestId("order-status")).toHaveText(/Draft|Pending/);
  // Complete order: its SOB is made
  await page.getByRole("button", { name: "Complete order" }).click();
  await expect(page.getByTestId("order-status")).toHaveText(/Complete|To Deliver/);
  const sobLink = page.getByTestId("flow-path").getByRole("link", { name: /^SOB-/ });
  await expect(sobLink).toBeVisible();
  job.sobNo = (await sobLink.textContent()).trim();
  job.sobId = (await sobLink.getAttribute("href")).split("/").pop();
  return `${job.orderNo}, ${job.sobNo}`;
};

// ------------------------------------------------------------------ 2. Sales Order Booking
/** A checkbox of the old forms: a Chakra checkbox next to its word (the word after it, or the row's word before it) */
const tick = async (scope, word) => {
  const box = scope.locator(`xpath=.//p[normalize-space(.)='${word}']/preceding-sibling::label[1] | .//p[normalize-space(.)='${word}']/following-sibling::div[1]//label`).first();
  const input = box.locator("input");
  if (!(await input.isChecked())) await box.click();
  await expect(input).toBeChecked();
};

export const completeSob = async (page, api, job) => {
  await page.goto(`/admin/sales-order-booking/update/${job.sobId}`);
  await expect(page.getByRole("heading", { name: /Product Specifications/ })).toBeVisible();
  // What the product master leaves empty is typed, as a person would: its size in mm, its rate
  const size = [page.getByRole("textbox", { name: "Size in mm (LxBxH)" }), page.getByRole("textbox", { name: "B", exact: true }), page.getByRole("textbox", { name: "H", exact: true })];
  for (const [i, box] of size.entries()) if (!Number(await box.inputValue())) await box.fill(String([60, 40, 120][i]));
  const rate = page.getByRole("textbox", { name: "Rate" });
  if (!(await rate.inputValue())) await rate.fill("2.50");
  // The product master may fill its box style already: chosen only when it is empty
  if (await page.getByRole("button", { name: "Select Box Style", exact: true }).count()) await pickMenu(page, page, "Select Box Style", job.boxStyle);
  // The process: front side, CMYK, die cut and pasting (what a carton needs)
  await page.getByRole("button", { name: "Process Selection" }).click();
  const side = page.getByRole("dialog", { name: "Select Process Side" });
  await side.locator("xpath=.//p[normalize-space(.)='Front Process']/preceding-sibling::label[1]").click();
  await side.getByRole("button", { name: "Continue" }).click();
  const proc = page.getByRole("dialog", { name: "Process Selection" });
  await expect(proc.getByRole("heading", { name: "Front Process Selection" })).toBeVisible();
  for (const c of ["C", "M", "Y", "K"]) await tick(proc, c);
  if (job.lamination) await tick(proc, job.lamination);
  await tick(proc, "Die Cut");
  if (job.pasting) await tick(proc, job.pasting);
  await proc.getByRole("button", { name: "Save" }).click();
  await expect(proc).toBeHidden();
  await pickMenu(page, page, "Pending", /^Complete/);
  // An SOB already complete asks why it changes (a first completion does not)
  const why = page.getByTestId("sob-change-reason");
  if (await why.isVisible().catch(() => false)) await why.fill("Process booked for the live run: CMYK front, die cut, pasting");
  await page.getByRole("button", { name: "Update Sales Order Booking" }).click();
  await expect.poll(async () => (await api.get(`/sales-order-booking/${job.sobId}`)).salesOrderBookingStatus, { timeout: 30_000 }).toMatch(/complete/);
  return `${job.sobNo} complete`;
};

// ------------------------------------------------------------------ 3. ArtWork
const nowDdMmYyyyHhMm = () => {
  const d = new Date(Date.now() - 5 * 60_000);
  const p = (n) => String(n).padStart(2, "0");
  return `${p(d.getDate())}/${p(d.getMonth() + 1)}/${d.getFullYear()} ${p(d.getHours())}:${p(d.getMinutes())}`;
};

export const approveArtwork = async (page, api, job) => {
  const aw = await api.get(`/art-work/by-sob/${job.sobId}`);
  job.artworkId = idOf(rowsOf(aw)[0] || aw);
  job.artworkNoDoc = (rowsOf(aw)[0] || aw).artWorkNo;
  await page.goto(`/admin/art-work/update/${job.artworkId}`);
  const prepress = page.getByTestId("prepress");
  await expect(prepress).toBeVisible();
  // The prepress checks, each ticked
  for (const box of await prepress.getByRole("checkbox").all()) if (!(await box.isChecked())) await box.locator("xpath=..").click();
  await expect(page.getByTestId("prepress-left")).toHaveText(/All checks done/);
  // NVZ: No
  await page.getByText("Select NVZ").locator("..").click();
  await page.locator("[role=menu]:visible").last().getByRole("menuitem", { name: /^No$/ }).click();
  await page.keyboard.press("Escape");
  // Approved without the client: the final revision, when it was approved, its image
  await page.getByText("Mark As Final Revision").click();
  await page.getByRole("textbox", { name: "Date & Time", exact: true }).fill(nowDdMmYyyyHhMm());
  const uploaded = page.waitForResponse((r) => r.url().includes("/upload") && r.request().method() === "POST");
  await page.locator("#artworkImageInput").setInputFiles({ name: `artwork-${job.n}.png`, mimeType: "image/png", buffer: PNG });
  expect((await uploaded).ok(), "the artwork image upload").toBe(true);
  await page.getByRole("button", { name: "Update Art Work" }).click();
  await expect.poll(async () => (await api.get(`/art-work/${job.artworkId}`)).artWorkStatus, { timeout: 30_000 }).toMatch(/approved|complete/);
  return `${job.artworkNoDoc} approved`;
};

// ------------------------------------------------------------------ 4. Job Sheet Preparation
export const prepareJobSheet = async (page, api, job) => {
  await page.goto("/admin/job-sheet-preparation/create");
  await page.getByRole("textbox", { name: "Job Card No." }).fill(job.sheetRef);
  await pickMenu(page, page, "Select Category", /^Box$/);
  // Paper type (a multi-select), then the job's artwork from the artwork list
  await page.getByText("Select Paper Type").locator("..").click();
  await page.locator("[role=menu]:visible").last().getByRole("menuitem", { name: new RegExp(`^${escapeRe(job.paperType)}$`) }).click();
  await page.keyboard.press("Escape");
  await page.getByPlaceholder("Select Artwork").click();
  const pickAw = page.getByRole("dialog", { name: /Select Artwork Products/ });
  await pickAw.getByRole("textbox").first().fill(job.sobNo);
  const awRow = pickAw.getByRole("row").filter({ has: page.getByRole("cell", { name: job.sobNo, exact: true }) }).first();
  await awRow.locator("label.chakra-checkbox").first().click();
  await pickAw.getByRole("button", { name: /Confirm selection \(1 product/ }).click();
  await expect(pickAw).toBeHidden();
  // The paper from the paper master (its size), the press
  // The paper popup (owner 2026-12-02): searched, its row's Select
  await page.getByRole("button", { name: "Select Paper", exact: true }).first().click();
  const paperPick = page.getByRole("dialog").filter({ hasText: "Select Paper" });
  await paperPick.getByPlaceholder(/Search by code/).fill(job.paper.code);
  await paperPick.getByRole("row").filter({ hasText: job.paper.code }).first().getByRole("button", { name: "Select" }).click();
  await expect(paperPick).toBeHidden();
  await pickMenu(page, page, "Select Machine", job.press);
  // The imposed front PDF: its four process colours read for the ink
  await page.locator("#front").setInputFiles({ name: `${job.sheetRef}-front.pdf`, mimeType: "application/pdf", buffer: cmykPdf() });
  // Printed on both sides: the back PDF too (the box shows only when the SOB prints on the back: owner 2026-12-04)
  if (await page.locator("#back").count()) await page.locator("#back").setInputFiles({ name: `${job.sheetRef}-back.pdf`, mimeType: "application/pdf", buffer: cmykPdf() });
  await expect(page.getByTestId("ink-total")).toBeVisible({ timeout: 60_000 });
  // The row: its UPS and production quantity
  const row = page.getByRole("row").filter({ hasText: job.sobNo }).first();
  const [ups, production] = [row.getByRole("spinbutton").nth(0), row.getByRole("spinbutton").nth(1)];
  await ups.fill(String(job.ups));
  await production.fill(String(job.quantity));
  await expect(page.getByPlaceholder("From UPS and production")).toHaveValue(String(Math.ceil(job.quantity / job.ups)));
  await page.getByRole("button", { name: "Create Job Sheet Preparation +" }).click();
  await expect(page).not.toHaveURL(/\/create$/);
  const sheet = await found(() => api.get("/job-sheet-preparation", { search: job.sheetRef, limit: 20 }).then((r) => rowsOf(r).find((s) => s.jobCardNo === job.sheetRef)));
  job.sheetId = idOf(sheet);
  // Complete it
  await page.goto(`/admin/job-sheet-preparation/update/${job.sheetId}`);
  await expect(page.getByRole("textbox", { name: "Job Card No." })).toHaveValue(job.sheetRef);
  await pickMenu(page, page, "Pending", /^Complete/);
  await page.getByRole("button", { name: /^Update Job Sheet/ }).click();
  // A side without its PDF read: the form asks why before it completes
  const ask = page.getByRole("alertdialog").or(page.getByRole("dialog")).filter({ hasText: "Complete without the PDF?" });
  if (await firstOf({ saved: page.waitForURL((u) => !/\/update\//.test(u.pathname), { timeout: 30_000 }), ask: ask.waitFor({ timeout: 30_000 }) }) === "ask") {
    await ask.getByRole("textbox").fill("No imposed PDF for this side in the live run");
    await ask.getByRole("button", { name: "Complete with the reason" }).click();
  }
  await expect.poll(async () => (await api.get(`/job-sheet-preparation/${job.sheetId}`)).jobSheetStatus, { timeout: 30_000 }).toBe("complete");
  const done = await api.get(`/job-sheet-preparation/${job.sheetId}`);
  job.sheetNo = done.jobSheetNo || done.sheetNumber || done.jobCardNo;
  return `${job.sheetRef} complete, ${done.jobSheetQuantity} sheets`;
};

// ------------------------------------------------------------------ Setup: opening stock
/**
 * The opening stock the jobs need, as one Opening Stock adjustment (submitted, approved, posted). THROUGH THE API:
 * the Stock Adjustment screen corrects stock that is already there (its lines pick a stock row, and the Opening
 * type is kept for the system), so it can't bring in an item with no stock yet; a GRN needs a PO first. The
 * adjustment's own page is then opened on the screen, so the watcher sees what came in.
 * `lines`: [{ itemType, itemName, unit, quantity, rate, at: "STORE" | "FLOOR" }]
 */
export const loadOpeningStock = async (page, api, lines, tag) => {
  const locations = rowsOf(await api.get("/inventory/locations", { limit: 100 }));
  const at = (code) => {
    const loc = locations.find((l) => l.locationCode === code || l.code === code);
    if (!loc) throw new Error(`No storage location ${code}`);
    return idOf(loc);
  };
  const made = await api.post("/inventory/adjustments", {
    adjustmentType: "opening", reasonCode: "opening", adjustmentDate: new Date().toISOString(),
    reasonDescription: `Opening stock for the live run ${tag}`,
    items: lines.map((l, i) => ({ itemType: l.itemType, itemName: l.itemName, unit: l.unit, location: at(l.at), batchNumber: `${tag}-${i + 1}`, adjustmentQty: l.quantity, rate: l.rate })),
  });
  const id = idOf(made);
  await api.post(`/inventory/adjustments/${id}/submit`);
  const now = await api.get(`/inventory/adjustments/${id}`);
  if (now.adjustmentStatus !== "approved") await api.post(`/inventory/adjustments/${id}/approve`, { comment: "Opening stock for the live run" });
  await api.post(`/inventory/adjustments/${id}/post`);
  const done = await api.get(`/inventory/adjustments/${id}`);
  await page.goto(`/admin/inventory/stock-adjustment/${id}`);
  await expect(page.locator("[data-indicator]").first()).toHaveText("Posted");
  return `${done.adjustmentNumber}: ${lines.map((l) => `${l.quantity} ${l.unit} ${l.itemName} (${l.at})`).join(", ")}`;
};

// ------------------------------------------------------------------ 5. Job Card, its Create MR
export const makeJobCard = async (page, api, job) => {
  // The Job Sheet list, Completed: the sheet's Job Card button (a run picked up again finds the one it made)
  const had = rowsOf(await api.get("/job-card-generate", { search: job.sheetRef, limit: 10 })).find((c) => (c.jobCardNo?.jobCardNo ?? c.jobCardNo) === job.sheetRef);
  if (!had) {
    await page.goto("/admin/job-sheet-preparation");
    await page.getByRole("button", { name: "Completed", exact: true }).click();
    const sheetRow = await listRow(page, job.sheetRef);
    await sheetRow.getByRole("button", { name: "Job Card", exact: true }).click();
    const confirm = page.getByRole("dialog").filter({ hasText: "Create Job Card" });
    await confirm.getByRole("button", { name: "Yes, Create" }).click();
    await expect(page).toHaveURL(/\/(job-card-generate|manufacturing\/production-planning)$/);
  }
  // Its Job Card (the number the server gave it)
  const card = await found(async () => {
    const sheet = await api.get(`/job-sheet-preparation/${job.sheetId}`);
    return sheet.jobCardId || sheet.jobCard?._id || sheet.jobCard
      || rowsOf(await api.get("/job-card-generate", { search: job.sheetRef, limit: 10 })).find((c) => (c.jobCardNo?.jobCardNo ?? c.jobCardNo) === job.sheetRef)?._id;
  });
  job.cardId = String(card?._id || card);
  const full = await api.get(`/job-card-generate/${job.cardId}`);
  job.cardNo = full.jobCardNo?.jobCardNo || full.jobCardNumber || full.jobCardNo;
  // Extra sheets for the steps' waste (the check warns when the steps would give fewer pieces than the order): on the
  // Job Card's form, Extra Sheet on, its sheets, the paper cut chosen again, Update
  if (job.extraSheets && Number(full.wastage || 0) !== job.extraSheets) {
    // On Production Planning (owner 2026-11-23: the Job Card page merged into it): Extra sheets, Save plan
    await page.goto(`/admin/manufacturing/production-planning/edit/${job.cardId}`);
    const header = page.getByTestId("plan-job-header");
    await header.locator("label.chakra-switch").click();
    await header.getByText("Extra Sheet", { exact: false }).first().locator("xpath=ancestor::div[contains(@class,'chakra-form-control')][1]").locator("input[type=number]").fill(String(job.extraSheets));
    await header.getByText("1/1 (No cut)", { exact: true }).locator("xpath=..").click();
    await page.getByRole("button", { name: "Save plan" }).click();
    await expect.poll(async () => Number((await api.get(`/job-card-generate/${job.cardId}`)).wastage || 0), { timeout: 30_000 }).toBe(job.extraSheets);
  }
  // Its Production Plan's Create MR (owner 2026-11-23: the Job Card page merged into Production Planning); a run
  // picked up again finds the MR it made
  const mrOf = async () => rowsOf(await api.get(`/inventory/material-requisition/by-job-card/${job.cardId}`))[0];
  if (!(await mrOf())) {
    await page.goto(`/admin/manufacturing/production-planning/edit/${job.cardId}`);
    await page.getByRole("button", { name: "Create MR" }).click();
    const why = page.getByRole("alertdialog").or(page.getByRole("dialog")).filter({ has: page.getByRole("textbox") });
    if (await why.waitFor({ state: "visible", timeout: 4_000 }).then(() => true).catch(() => false)) {
      await why.getByRole("textbox").first().fill("Demo order: the planned quantities are right");
      await why.getByRole("button").filter({ hasText: /Create|Confirm|Continue|Yes/ }).last().click();
    }
    await found(mrOf, 60_000);
  }
  const mrs = rowsOf(await api.get(`/inventory/material-requisition/by-job-card/${job.cardId}`));
  job.mrId = idOf(mrs[0]);
  job.mrNo = mrs[0].requisitionNo;
  return `${job.cardNo}, ${job.mrNo} (${mrs[0].items.map((l) => `${l.itemName} ${l.quantity ?? l.requestedQty} ${l.unit}`).join(", ")})`;
};

// ------------------------------------------------------------------ 6. Inventory › Review: the MR's items approved
export const reviewMr = async (page, api, job) => {
  // With production.demand_review off an MR is approved as it is made: nothing waits on Review
  const mr = await api.get(`/inventory/material-requisition/${job.mrId}`);
  if (mr.mrStatus === "approved") return `${job.mrNo} was approved without a review (production.demand_review is off)`;
  await page.goto("/admin/inventory/review");
  const row = await listRow(page, job.mrNo);
  // Its pencil: the review in edit mode
  await rowAction(page, row, "Edit");
  await expect(page).toHaveURL(new RegExp(`/inventory/review/.*${job.mrId}`));
  // The pencil opens it in edit mode; opened read-only, its Edit
  const submit = page.getByRole("button", { name: "Submit decision" });
  if (!(await submit.waitFor({ timeout: 10_000 }).then(() => true, () => false))) await page.getByRole("button", { name: "Edit", exact: true }).click();
  await expect(submit).toBeVisible();
  // Each item approved, one by one
  const approve = page.locator("#mr-items").getByRole("button", { name: /^Approve / });
  await expect(approve.first()).toBeVisible();
  const count = await approve.count();
  for (let i = 0; i < count; i += 1) {
    const b = approve.nth(i);
    if ((await b.getAttribute("aria-pressed")) !== "true") await b.click();
    await expect(b).toHaveAttribute("aria-pressed", "true");
  }
  await page.getByRole("button", { name: "Submit decision" }).click();
  const dialog = page.getByRole("alertdialog");
  await expect(dialog.getByTestId("decision-summary")).toContainText(`${count} approved`);
  await dialog.getByRole("button", { name: "Submit", exact: true }).click();
  await expect.poll(async () => (await api.get(`/inventory/material-requisition/${job.mrId}`)).mrStatus, { timeout: 30_000 }).toBe("approved");
  return `${job.mrNo}: ${count} items approved`;
};

// ------------------------------------------------------------------ 7. Process Approval: printing plate (and die drawing)
const TOOLS = [
  { path: "printing-plate", words: "Printing Plate" },
  { path: "die-drawing", words: "Die Drawing" },
  // A job with foil or emboss has their blocks too (only when the sheet made one)
  { path: "foils", words: "Foil block", optional: true },
  { path: "emboss", words: "Emboss block", optional: true },
];

export const toolSteps = async (page, api, job) => {
  // The complete Job Sheet's page sends each tool step (printing plate, die drawing) to Process Approval
  await page.goto(`/admin/job-sheet-preparation/view/${job.sheetId}`);
  const move = page.getByRole("button", { name: "Move to Process" });
  await expect(move.or(page.getByText("✓ Ready to Sent")).first()).toBeVisible();
  while (await move.count()) {
    const before = await move.count();
    await move.first().click();
    await expect(move).toHaveCount(before - 1);
  }
  // Each one's row on its list (Pending), opened with its Edit: Mark Received (the plate made, the die drawn)
  const done = [];
  for (const tool of TOOLS) {
    // Foil and emboss blocks (the old screens: Pending → Create a draft → Sent): marked received as their form's Mark
    // Received does, when the sheet has one
    if (tool.optional) {
      const rows = rowsOf(await api.get(`/${tool.path}`, { search: job.sheetRef, limit: 10 }));
      const step = rows.find((r) => JSON.stringify(r).includes(job.sheetRef));
      if (!step) continue;
      await api.post(`/${tool.path}/${idOf(step)}/mark-received`, {});
      done.push(tool.words);
      continue;
    }
    await page.goto(`/admin/${tool.path}`);
    done.push(tool.words);
    const row = await listRow(page, job.sheetRef);
    await rowAction(page, row, "Edit");
    await expect(page).toHaveURL(new RegExp(`/${tool.path}/update/[0-9a-f]{24}`));
    const received = page.getByTestId("step-received");
    await received.getByRole("button", { name: "Mark Received" }).click();
    await expect(received).toContainText("Received:");
  }
  const check = (await api.get(`/production-jobs/${job.cardId}`)).check;
  return `${done.join(", ")} received; the Work Order's check: ${check?.blocks?.length ? `still blocked (${check.blocks.join("; ")})` : "nothing blocks"}`;
};

// ------------------------------------------------------------------ 8. Manufacturing › 1 Work Orders: sent for material issue
export const sendWorkOrder = async (page, api, job) => {
  await page.goto("/admin/manufacturing/jobs");
  const row = await listRow(page, job.cardNo);
  await rowAction(page, row, "Edit");
  await expect(page).toHaveURL(new RegExp(`/manufacturing/jobs/edit/${job.cardId}`));
  await expect(page.getByTestId("job-status")).toBeVisible();
  await page.getByRole("button", { name: "Send for material issue" }).click();
  // A warning on its check (a tool needed after printing, the sheets a little short): sent with its reason
  const ask = page.getByRole("alertdialog");
  const sent = page.getByTestId("job-headline").filter({ hasText: "Sent for material issue" });
  if (await firstOf({ ask: ask.waitFor(), sent: sent.waitFor() }) === "ask") {
    job.submitWarnings = (await ask.textContent()).slice(0, 300);
    await answerReason(page, "Live run: the customer accepts the quantity the steps give", "Send for material issue");
  }
  await expect(sent).toBeVisible();
  const wo = await api.get(`/production-jobs/${job.cardId}`);
  const issue = (wo.connections?.issues ?? []).find((i) => i.status !== "cancelled");
  job.issueId = String(issue?._id ?? issue?.id ?? "");
  job.issueNo = issue?.number;
  return `${job.cardNo} sent (${wo.status}); its draft ${job.issueNo ?? "(no issue)"}`;
};

// ------------------------------------------------------------------ 9. 2 Issue Material: the draft confirmed
export const issueMaterial = async (page, api, job) => {
  await page.goto("/admin/manufacturing/issue-material");
  await expect(page).toHaveURL(/\/inventory\/material-issue/);
  const row = await listRow(page, job.issueNo);
  await rowAction(page, row, "Edit");
  await expect(page).toHaveURL(new RegExp(`/inventory/material-issue/edit/${job.issueId}`));
  await page.getByRole("button", { name: "Confirm Issue" }).click();
  await expect(page).toHaveURL(new RegExp(`/inventory/material-issue/${job.issueId}$`));
  await expect(page.locator("[data-indicator]").first()).toHaveText(/Issued/);
  await expect.poll(async () => (await api.get(`/production-jobs/${job.cardId}`)).status).toBe("in_process");
  return `${job.issueNo} issued; ${job.cardNo} in process`;
};

// ------------------------------------------------------------------ 10. 3 Shop Floor › Operation Cards: each step entered
/** An entry's waste: about 1% of what the step takes, never over what is still allowed */
const wasteOf = (card) => {
  const room = Math.max(0, Number(card.allowance ?? 0) - Number(card.totals?.waste ?? 0) - Number(card.totals?.notAccounted ?? 0));
  return Math.min(room, Math.floor(Number(card.totals?.available ?? 0) * 0.01));
};

export const runOperationCards = async (page, api, job) => {
  const wo = await api.get(`/production-jobs/${job.cardId}`);
  const cards = (wo.operationCards ?? wo.operations ?? []).filter((c) => c.status !== "cancelled").sort((a, b) => a.seq - b.seq);
  const said = [];
  // The demo's plan (2026-12-03): job.fullSteps steps fully complete (all when not given); then the next step either
  // partly done (job.next = "partial") or sent Outward to a job worker (job.next = "outward", its draft order made)
  const upto = job.fullSteps ?? Infinity;
  let done = 0;
  for (const c of cards) {
    const id = String(c._id ?? c.id);
    let card = await api.get(`/operation-cards/${id}`);
    if (card.status === "completed") { done += 1; continue; }
    const last = done >= upto;
    if (last && !job.next) break;
    // Owner 2026-12-03: opened from the Shop Floor job page, a Ready card asks once where it runs (in house, or the demo's
    // Outward step); the Operation Card page itself never asks
    await page.goto(`/admin/manufacturing/shop-floor/${job.cardId}`);
    await page.getByTestId("floor-view-list").click();
    await page.getByTestId("job-operations").getByTestId(`lane-${c.number}`).getByTestId("lane-open").click();
    const runAt = page.getByTestId("run-at-dialog");
    if (await runAt.waitFor({ state: "visible", timeout: 5_000 }).then(() => true).catch(() => false)) {
      if (last && job.next === "outward") {
        await runAt.getByTestId("run-at-outward").click();
        await runAt.getByRole("button", { name: "Next" }).click();
        const out = page.getByTestId("outward-dialog");
        const worker = out.getByLabel("Job worker");
        await expect(worker.locator("option").nth(1)).toBeAttached({ timeout: 30_000 });
        const firstWorker = await worker.locator("option").evaluateAll((os) => os.map((o) => o.value).filter(Boolean)[0]);
        await worker.selectOption(firstWorker);
        await out.getByLabel("Rate").fill(String(0.35 + (job.n % 4) * 0.05));
        await out.getByRole("button", { name: "Submit" }).click();
        await expect(page).toHaveURL(/\/subcontracting-order\/edit\/[0-9a-f]{24}$/, { timeout: 60_000 });
        said.push(`${c.number} ${c.label ?? c.operation}: Outward, its draft Subcontracting Order made`);
        break;
      }
      await runAt.getByTestId("run-at-in_house").click();
      await runAt.getByRole("button", { name: "Continue" }).click();
      await expect(runAt).toHaveCount(0, { timeout: 30_000 });
    }
    await expect(page).toHaveURL(new RegExp(`/manufacturing/operation-cards/edit/${id}`), { timeout: 30_000 });
    // The final flow (owner 2026-12-14): what the step before sent on a WIP Transfer is received here first
    const receive = page.getByRole("button", { name: /^Receive WTR-/ }).first();
    if (await receive.waitFor({ state: "visible", timeout: 5_000 }).then(() => true).catch(() => false)) {
      const got = page.waitForResponse((r) => /\/wip-transfers\/[0-9a-f]{24}\/receive$/.test(r.url()) && r.request().method() === "POST");
      await receive.click();
      if (!(await got).ok()) throw new Error(`${c.number}: its WIP Transfer was not received`);
      card = await api.get(`/operation-cards/${id}`);
    }
    await page.getByRole("button", { name: "Status" }).click();
    await page.getByRole("menuitem", { name: "New entry at the desk…" }).click();
    const dialog = page.getByTestId("entry-dialog");
    await expect(dialog.getByTestId("entry-available")).toBeVisible();
    const available = Number(card.totals?.available ?? 0);
    const partial = last && job.next === "partial";
    const waste = partial ? 0 : wasteOf(card);
    const good = partial ? Math.max(1, Math.floor(available * 0.6)) : available - waste;
    // Who ran it and how long: the first operator, the planned minutes
    const operator = dialog.locator("select").nth(2);
    const people = await operator.locator("option").evaluateAll((os) => os.map((o) => o.value).filter(Boolean));
    if (people.length) await operator.selectOption(people[(job.n + c.seq) % people.length]);
    // Its minutes (the demo: a day's entries on one press stay within the day)
    // None typed (owner 2026-12-04: many demo jobs on one press fill its shift; a typed entry over it is refused, rightly)
    await dialog.locator("input[type=number]").nth(0).fill("0");
    await dialog.locator("input[type=number]").nth(1).fill("0");
    await dialog.getByLabel("Good", { exact: true }).fill(String(good));
    // Fully complete (owner 2026-12-02): the waste is worked out (all it may take less the good), no reason asked;
    // the demo's partial step stays Partially complete
    if (!partial) await dialog.getByLabel("Completion").selectOption("full");
    // Floor stock (the inks at printing): what its MR line holds for this step
    const used = dialog.getByLabel(/^Used /);
    for (let i = 0; i < await used.count(); i += 1) {
      const holds = await used.nth(i).locator("xpath=preceding-sibling::p[1]").textContent();
      const m = /holds ([\d.,]+)/.exec(holds ?? "");
      if (m) await used.nth(i).fill(m[1].replace(/,/g, ""));
    }
    await expect(dialog.getByTestId("entry-words")).toContainText(partial ? /Takes [\d,]+ of [\d,]+; [\d,]+ left/ : /Takes [\d,]+ of [\d,]+: .*the step is complete/);
    const saved = page.waitForResponse((r) => r.url().includes(`/operation-cards/${id}/entries`) && r.request().method() === "POST");
    await dialog.getByRole("button", { name: "Save entry" }).click();
    const res = await saved;
    if (!res.ok()) throw new Error(`${c.number}: the entry was refused (${res.status()}): ${(await res.json().catch(() => ({}))).message ?? ""}`);
    await expect(dialog).toBeHidden();
    if (partial) { said.push(`${c.number} ${c.label ?? c.operation}: ${good} of ${available} ${c.unitIn}, partially complete`); break; }
    await expect.poll(async () => (await api.get(`/operation-cards/${id}`)).status).toBe("completed");
    // The final flow: its IPQC (the dialog opens itself after the entry when its process asks one): every parameter
    // Pass, all of it accepted; then its accepted output goes on a WIP Transfer to the next step
    const qc = page.getByTestId("process-qc-dialog");
    if (await qc.waitFor({ state: "visible", timeout: 5_000 }).then(() => true).catch(() => false)) {
      const marks = qc.locator('[data-testid^="process-qc-mark-"]');
      for (let i = 0; i < await marks.count(); i += 1) await marks.nth(i).selectOption("pass");
      const checked = page.waitForResponse((r) => r.url().includes(`/process-quality-checks/opc/${id}`) && r.request().method() === "POST");
      await qc.getByRole("button", { name: "Save", exact: true }).click();
      if (!(await checked).ok()) throw new Error(`${c.number}: its in-process check was refused`);
      await expect(qc).toBeHidden();
    }
    const transfer = page.getByRole("button", { name: "Transfer to next step" }).first();
    if (await transfer.waitFor({ state: "visible", timeout: 5_000 }).then(() => true).catch(() => false)) {
      await transfer.click();
      const tf = page.getByTestId("transfer-dialog");
      await expect(tf.getByTestId("transfer-quantity")).toBeVisible();
      const sent = page.waitForResponse((r) => r.url().includes(`/wip-transfers/opc/${id}`) && r.request().method() === "POST");
      await tf.getByRole("button", { name: "Transfer", exact: true }).click();
      if (!(await sent).ok()) throw new Error(`${c.number}: its WIP Transfer was refused`);
      await expect(tf).toBeHidden();
    }
    said.push(`${c.number} ${c.label ?? c.operation}: ${good}${waste ? ` + ${waste} waste` : ""} ${c.unitIn}`);
    done += 1;
  }
  return said.join("; ");
};

// ------------------------------------------------------------------ 11. 4 Finish & Quality › Production Receipts
export const receivePieces = async (page, api, job) => {
  // Owner 2026-12-02 (ERPNext: Finish makes a draft Manufacture entry): the Work Order's Send to Production Receipt makes
  // the receipt as a draft (or its open draft); on its page, the last receipt ticked, then Submit
  await page.goto(`/admin/manufacturing/jobs/edit/${job.cardId}`);
  const send = page.getByRole("button", { name: /^(Send to Production Receipt|Open PRD-)/ }).first();
  await send.click();
  await expect(page).toHaveURL(/\/manufacturing\/receipts\/edit\/[0-9a-f]{24}$/, { timeout: 60_000 });
  job.receiptId = page.url().split("/").pop();
  const final = page.getByTestId("prd-final");
  if (!(await final.locator("input").isChecked())) {
    await final.locator("span").first().click();
    await page.getByRole("button", { name: "Save", exact: true }).click();
    await expect(page.getByRole("button", { name: "Submit", exact: true })).toBeVisible({ timeout: 30_000 });
  }
  const pieces = Number((await page.getByTestId("prd-pieces").textContent()).replace(/[^\d.]/g, ""));
  await page.getByRole("button", { name: "Submit", exact: true }).click();
  await expect(page.getByTestId("prd-status")).not.toHaveText(/Draft/, { timeout: 60_000 });
  job.receiptNo = (await page.getByRole("heading", { level: 1 }).first().textContent()).trim();
  job.received = pieces;
  return `${job.receiptNo}: ${pieces} pieces received (final)`;
};

// ------------------------------------------------------------------ 12. FG Quality Checks: inspected, decision saved
export const inspectPieces = async (page, api, job) => {
  const form = await api.get(`/fg-quality-checks/form/${job.receiptId}`);
  await page.goto("/admin/manufacturing/quality");
  await page.getByRole("button", { name: /^To Inspect/ }).first().click();
  await expect(page.getByTestId(`qc-waiting-${job.receiptNo}`)).toBeVisible();
  await page.getByRole("row").filter({ has: page.getByTestId(`qc-waiting-${job.receiptNo}`) }).getByRole("button", { name: "Actions" }).click(); // the row's ⋮ menu
  await page.getByTestId(`qc-inspect-${job.receiptNo}`).click();
  const dialog = page.getByTestId("qc-dialog");
  await expect(dialog.getByLabel("Sample size")).toHaveValue("1");
  const lot = form.lines.reduce((t, l) => t + Number(l.quantity), 0);
  await dialog.getByLabel("Sample size").fill(String(Math.min(lot, 50)));
  // Each check read as it should be: a measured one inside its limits, a typed one as expected
  for (const line of form.lines) {
    for (const c of line.checks ?? []) {
      if (c.manual) continue;
      if (c.numeric) {
        const lo = c.min ?? c.max ?? 1;
        const hi = c.max ?? c.min ?? 1;
        const mid = Math.round(((Number(lo) + Number(hi)) / 2) * 100) / 100;
        await dialog.getByLabel(`${c.parameter} reading 1`, { exact: true }).first().fill(String(mid));
      } else if (c.expected) {
        await dialog.getByLabel(`${c.parameter} reading`, { exact: true }).first().fill(String(c.expected));
      }
    }
  }
  // Each check by hand marked (owner 2026-11-26: none passes by itself)
  for (const box of await dialog.getByLabel(/^Result: /).all()) await box.selectOption("pass");
  await dialog.getByRole("button", { name: "Save decision" }).click();
  await expect(page).toHaveURL(/\/manufacturing\/quality\/[0-9a-f]{24}$/);
  job.qcId = page.url().split("/").pop();
  const qc = await api.get(`/fg-quality-checks/${job.qcId}`);
  job.qcNo = qc.number;
  return `${qc.number}: ${(qc.lines ?? []).map((l) => `${l.accepted} accepted${l.rejected ? `, ${l.rejected} rejected` : ""}`).join("; ")}`;
};

// ------------------------------------------------------------------ 13. 5 Close-out › Leftovers to Return
export const returnLeftovers = async (page, api, job) => {
  await page.goto("/admin/manufacturing/leftovers");
  await expect(page.getByTestId("leftover-jobs")).toBeVisible();
  const wo = await api.get(`/production-jobs/${job.cardId}`);
  if (!(wo.wip ?? []).length) {
    await expect(page.getByTestId(`leftover-${job.cardNo}`)).toHaveCount(0);
    return `${job.cardNo} is ${wo.status}: nothing left in its work in process`;
  }
  await page.getByTestId(`return-${job.cardNo}`).click();
  await answerReason(page, "Live run: job finished, its leftover material back to the store", "Return");
  await expect(page.getByTestId(`leftover-${job.cardNo}`)).toHaveCount(0);
  return `${job.cardNo}: leftovers returned (${wo.wip.map((w) => `${w.quantity} ${w.uom} ${w.itemName}`).join(", ")})`;
};
