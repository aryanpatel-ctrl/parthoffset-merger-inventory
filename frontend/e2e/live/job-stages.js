/**
 * The stages of one job on the screens, Order Received to the Job Sheet (used by twenty-jobs.spec.js; what came after
 * the Job Sheet was removed with production, 2026-12-24, and waits for the rebuilt production step). Each stage acts
 * the way a person does on that screen and waits for the state the screen shows (a status, an address, a toast),
 * never a fixed time. `job` keeps what a stage made (ids, numbers) so later stages find their rows. `api` is used
 * only to read ids and numbers (and where a stage says so in its comment).
 */
import { expect } from "@playwright/test";
import { pickMenu, ddmmyyyy, escapeRe, rowsOf, idOf, PNG, cmykPdf } from "./live-support.js";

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
  // NVZ: No
  await page.getByText("Select NVZ").locator("..").click();
  await page.locator("[role=menu]:visible").last().getByRole("menuitem", { name: /^No$/ }).click();
  await page.keyboard.press("Escape");
  // Approved without the client: the final revision, when it was approved, its image
  await page.getByText("Mark As Final Revision").click();
  await page.getByRole("textbox", { name: "Date & Time", exact: true }).fill(nowDdMmYyyyHhMm());
  // The designer: filled by itself when the signed-in user is one, else a person picks one (the first designer)
  if (await page.getByRole("button", { name: "Select Designer Name", exact: true }).count()) {
    await pickMenu(page, page, "Select Designer Name", /^(?!Select Designer Name$)\S.*/);
  }
  const uploaded = page.waitForResponse((r) => r.url().includes("/upload") && r.request().method() === "POST");
  await page.locator("#artworkImageInput").setInputFiles({ name: `artwork-${job.n}.png`, mimeType: "image/png", buffer: job.artworkPng || PNG });
  expect((await uploaded).ok(), "the artwork image upload").toBe(true);
  await page.getByRole("button", { name: "Update Art Work" }).click();
  await expect.poll(async () => (await api.get(`/art-work/${job.artworkId}`)).artWorkStatus, { timeout: 30_000 }).toMatch(/approved|complete/);
  return `${job.artworkNoDoc} approved`;
};

// ------------------------------------------------------------------ 4. Job Sheet Preparation
export const prepareJobSheet = async (page, api, job) => {
  await page.goto("/admin/job-sheet-preparation/create");
  await page.getByRole("textbox", { name: "Job Sheet No." }).fill(job.sheetRef);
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
  await expect(page.getByRole("textbox", { name: "Job Sheet No." })).toHaveValue(job.sheetRef);
  await pickMenu(page, page, "Pending", /^Complete/);
  await page.getByRole("button", { name: /^Update Job Sheet/ }).click();
  await page.waitForURL((u) => !/\/update\//.test(u.pathname), { timeout: 30_000 });
  await expect.poll(async () => (await api.get(`/job-sheet-preparation/${job.sheetId}`)).jobSheetStatus, { timeout: 30_000 }).toBe("complete");
  const done = await api.get(`/job-sheet-preparation/${job.sheetId}`);
  job.sheetNo = done.jobSheetNo || done.sheetNumber || done.jobCardNo;
  return `${job.sheetRef} complete, ${done.jobSheetQuantity} sheets`;
};
