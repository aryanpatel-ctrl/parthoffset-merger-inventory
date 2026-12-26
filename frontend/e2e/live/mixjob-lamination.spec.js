/**
 * The owner's real sheet (261030-F mix job on Ultima 300, 3000 copies; owner 2026-12-14: "test with this"): one product
 * of it booked again with Matte Thermal lamination, its Job Sheet given the real PDF, on the screens; what the Job
 * Sheet's ink says is written to MIX_REPORT. (Its Job Card and MR went with production after the Job Sheet, 2026-12-24.)
 *
 * The sheet itself is a mix job of 5 products; since 2026-12-02 a Job Sheet is one product, so the one product here
 * stands for the sheet (ink and film per sheet do not change with how many products are on it).
 *
 *   cd frontend
 *   LIVE_TOKEN=… MIX_PDF=/path/to/261030-F.pdf MIX_REPORT=/tmp/mix.md npx playwright test -c playwright.live.config.js mixjob-lamination
 */
/* global process */
import { readFileSync, writeFileSync } from "node:fs";
import { test, expect } from "@playwright/test";
import { signIn, apiClient, say, rowsOf, idOf, pickMenu, escapeRe } from "./live-support.js";
import * as S from "./job-stages.js";

const PDF = process.env.MIX_PDF;
const SHOTS = process.env.MIX_SHOTS || "test-results-live";
const TAG = Date.now().toString(36).slice(-5).toUpperCase();
const FILM = "24 Mic Thermal Matte BOPP";
// Another sheet of the owner's (MIX_* env): its product, quantity, ups, paper and cut; a coating (by its option name) instead of the film
const E = process.env;
const FILM_ITEM = "BOPP Thermal Matte Film 18 Micron";
const LAMINATION = E.MIX_LAMINATION === "none" ? null : (E.MIX_LAMINATION || "Matte Thermal");
const COATING = E.MIX_COATING || null;
const lines = [];
const out = (s) => { lines.push(s); console.log(s); };

test.describe.serial("The owner's mix-job sheet with lamination", () => {
  let token;
  let api;
  const job = {
    n: 1, quantity: Number(E.MIX_QTY || 3000), ups: Number(E.MIX_UPS || 1), extraSheets: 0,
    product: { code: E.MIX_PRODUCT_CODE || "P02108BO", name: E.MIX_PRODUCT_NAME || "Ovatonin-F 1x10 Tab Box" }, client: { name: "" },
    paperType: "Ultima", paper: { code: E.MIX_PAPER_CODE || "PAPM00376", name: "" }, cut: Number(E.MIX_CUT || 2),
    press: "KOMORI LITHRONE 640", boxStyle: "Crash Lock Bottom", pasting: "Side+Bottom", lamination: LAMINATION,
    poNo: `MIX/${TAG}`, artworkNo: `MIX-${TAG}`, sheetRef: `MX${TAG}`,
    // The owner's sheet as the ArtWork's approved image (MIX_PNG: the PDF's page as a PNG under 2 MB)
    artworkPng: E.MIX_PNG ? readFileSync(E.MIX_PNG) : undefined,
  };
  test.beforeAll(async () => {
    token = await signIn();
    api = await apiClient(token);
  });
  test.afterAll(async () => {
    await api?.dispose();
    if (process.env.MIX_REPORT) writeFileSync(process.env.MIX_REPORT, `${lines.join("\n")}\n`);
  });
  test.beforeEach(async ({ page }) => { await page.addInitScript((t) => window.localStorage.setItem("admin_accessToken", t), token); });

  test("film linked, then order to Job Sheet on the screens", async ({ page }) => {
    test.setTimeout(30 * 60_000);
    expect(PDF, "MIX_PDF: the owner's PDF").toBeTruthy();

    // The film: active, for Matte Thermal, its stock item (the save Master › Coating & Lamination makes)
    if (LAMINATION) {
    const films = [...rowsOf(await api.get("/lamination-film", { status: 1, limit: 500 })), ...rowsOf(await api.get("/lamination-film", { status: "deleted", limit: 500 }).catch(() => []))];
    const film = films.find((f) => f.name === FILM);
    const option = rowsOf(await api.get("/lamination", { status: 1, limit: 500 })).find((o) => o.name === LAMINATION);
    const item = rowsOf(await api.get("/master-items/material-options", { search: FILM_ITEM })).find((i) => (i.itemName ?? i.name) === FILM_ITEM);
    if (film.status !== 1) await api.put(`/lamination-film/${idOf(film)}`, { status: 1 });
    await api.put(`/lamination-film/${idOf(film)}`, {
      name: film.name, microns: film.microns, density: film.density, spoilagePct: film.spoilagePct, setupKg: film.setupKg, wetGlueGsm: film.wetGlueGsm,
      filmItemId: idOf(item), glueItemId: film.glueItemId ? idOf(film.glueItemId) : null, optionIds: [idOf(option)],
    });
    await page.goto("/admin/coating-lamination");
    await page.getByTestId("finish-tabs").getByText("Lamination film", { exact: true }).click();
    const row = page.getByTestId(`finish-${FILM}`);
    await expect(row).toContainText(LAMINATION);
    out(`## Film\n${(await row.innerText()).replace(/\s*\n\s*/g, " | ")}`);
    await page.screenshot({ path: `${SHOTS}/mix-1-film.png` });
    }

    // MIX_RESUME_SOB: the order, SOB and approved ArtWork made by an earlier run: from its Lock on
    const resume = E.MIX_RESUME_SOB ? rowsOf(await api.get("/sales-order-booking", { search: E.MIX_RESUME_SOB, limit: 5 })).find((s) => s.sobNo === E.MIX_RESUME_SOB) : null;
    if (E.MIX_RESUME_SOB) {
      expect(resume, `SOB ${E.MIX_RESUME_SOB}`).toBeTruthy();
      Object.assign(job, { sobId: idOf(resume), sobNo: resume.sobNo });
      const aw = await api.get(`/art-work/by-sob/${job.sobId}`);
      Object.assign(job, { artworkId: idOf(rowsOf(aw)[0] || aw), artworkNoDoc: (rowsOf(aw)[0] || aw).artWorkNo });
      out(`## Resumed from ${job.sobNo}, ${job.artworkNoDoc}`);
      say(page, "3 ArtWork Lock");
    } else {
    say(page, `1 Order Received: ${job.product.name}, ${job.quantity}`);
    out(`\n## Order\n${await S.createOrder(page, api, job)}`);
    say(page, `2 Sales Order Booking, ${[LAMINATION, COATING].filter(Boolean).join(" and ") || "no finish"} on the front`);
    out(await S.completeSob(page, api, job));
    let sob = await api.get(`/sales-order-booking/${job.sobId}`);
    if (COATING) {
      // Its coating on the front, through the SOB's own save (as the stress run sets its processes)
      const coating = rowsOf(await api.get("/coating/dropdown")).find((c) => c.name === COATING);
      await api.put(`/sales-order-booking/${job.sobId}`, { ...sob, frontCoating: [idOf(coating)], changeReason: `${COATING} on the front`, reason: `${COATING} on the front` });
      sob = await api.get(`/sales-order-booking/${job.sobId}`);
    }
    out(`SOB front lamination: ${JSON.stringify(sob.frontLamination)}; front coating: ${JSON.stringify(sob.frontCoating)}`);
    say(page, "3 ArtWork");
    out(await S.approveArtwork(page, api, job));
    }

    // 4 Job Sheet: as the live run, with the real PDF and the cut typed
    say(page, "4 Job Sheet with the real PDF");
    await page.goto("/admin/job-sheet-preparation/create");
    await page.getByRole("textbox", { name: "Job Sheet No." }).fill(job.sheetRef);
    await pickMenu(page, page, "Select Category", /^Box$/);
    await page.getByText("Select Paper Type").locator("..").click();
    await page.locator("[role=menu]:visible").last().getByRole("menuitem", { name: new RegExp(`^${escapeRe(job.paperType)}$`) }).click();
    await page.keyboard.press("Escape");
    await page.getByPlaceholder("Select Artwork").click();
    const pickAw = page.getByRole("dialog", { name: /Select Artwork Products/ });
    await pickAw.getByRole("textbox").first().fill(job.sobNo);
    await pickAw.getByRole("row").filter({ has: page.getByRole("cell", { name: job.sobNo, exact: true }) }).first().locator("label.chakra-checkbox").first().click();
    await pickAw.getByRole("button", { name: /Confirm selection \(1 product/ }).click();
    await expect(pickAw).toBeHidden();
    await page.getByRole("button", { name: "Select Paper", exact: true }).first().click();
    const paperPick = page.getByRole("dialog").filter({ hasText: "Select Paper" });
    await paperPick.getByPlaceholder(/Search by code/).fill(job.paper.code);
    await paperPick.getByRole("row").filter({ hasText: job.paper.code }).first().getByRole("button", { name: "Select" }).click();
    await expect(paperPick).toBeHidden();
    await page.getByText("Paper Cut", { exact: true }).locator("xpath=ancestor::div[contains(@class,'chakra-form-control')][1]").locator("input").fill(String(job.cut));
    await pickMenu(page, page, "Select Machine", job.press);
    await page.locator("#front").setInputFiles({ name: PDF.split("/").pop(), mimeType: "application/pdf", buffer: readFileSync(PDF) });
    await expect(page.getByTestId("ink-total")).toBeVisible({ timeout: 180_000 });
    const sheetRow = page.getByRole("row").filter({ hasText: job.sobNo }).first();
    await sheetRow.getByRole("spinbutton").nth(0).fill(String(job.ups));
    await sheetRow.getByRole("spinbutton").nth(1).fill(String(job.quantity));
    await expect(page.getByPlaceholder("From UPS and production")).toHaveValue(String(Math.ceil(job.quantity / job.ups)));
    await page.waitForTimeout(1500);
    out(`\n## Job Sheet ink (the PDF read)\n${(await page.getByTestId("ink-total").locator("xpath=ancestor::*[self::div][3]").innerText()).replace(/\s*\n\s*/g, " | ").slice(0, 1500)}`);
    await page.screenshot({ path: `${SHOTS}/mix-2-jobsheet.png`, fullPage: true });
    await page.getByRole("button", { name: "Create Job Sheet Preparation +" }).click();
    await expect(page).not.toHaveURL(/\/create$/);
    let sheet;
    await expect.poll(async () => { sheet = rowsOf(await api.get("/job-sheet-preparation", { search: job.sheetRef, limit: 20 })).find((s) => s.jobCardNo === job.sheetRef); return !!sheet; }, { timeout: 30_000 }).toBe(true);
    job.sheetId = idOf(sheet);
    await page.goto(`/admin/job-sheet-preparation/update/${job.sheetId}`);
    await expect(page.getByRole("textbox", { name: "Job Sheet No." })).toHaveValue(job.sheetRef);
    await pickMenu(page, page, "Pending", /^Complete/);
    await page.getByRole("button", { name: /^Update Job Sheet/ }).click();
    await expect.poll(async () => (await api.get(`/job-sheet-preparation/${job.sheetId}`)).jobSheetStatus, { timeout: 60_000 }).toBe("complete");
    const done = await api.get(`/job-sheet-preparation/${job.sheetId}`);
    out(`Job Sheet ${job.sheetRef}: ${done.jobSheetQuantity} sheets, cut ${done.paperCut}, size ${done.jobSize}`);
    await page.reload();
    await page.waitForLoadState("networkidle");
    await page.screenshot({ path: `${SHOTS}/mix-3-jobsheet-complete.png`, fullPage: true });
  });
});
