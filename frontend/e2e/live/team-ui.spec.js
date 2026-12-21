/**
 * The old team's screens (their production branch, 2026-12-21 decisions): the first tab is Dashboard with their
 * dashboard on top; an ArtWork version's View opens the signed-in preview with the job's details; the Coating Plate
 * list has their Plate Type. On the owner's dev app; reads only.
 *
 *   LIVE_TOKEN=… npx playwright test -c playwright.live.config.js team-ui
 */
/* global process */
import { expect, test } from "@playwright/test";
import { apiClient } from "./live-support";

const token = process.env.LIVE_TOKEN;
const shots = process.env.TEAM_SHOTS || "test-results-live/team-ui";

test.beforeEach(async ({ page }) => {
  test.skip(!token, "LIVE_TOKEN is needed");
  await page.addInitScript((t) => window.localStorage.setItem("admin_accessToken", t), token);
});

test("Dashboard is the first tab, their dashboard on top", async ({ page }) => {
  await page.goto("/admin/dashboard");
  await expect(page).toHaveTitle(/^Dashboard \| Parthoffset/);
  await expect(page.getByTestId("home-dashboard")).toBeVisible();
  await expect(page.getByText("Dashboard", { exact: true }).first()).toBeVisible();
  // Their counts load (a number, not the placeholder)
  await expect(page.getByText("PENDING ORDER RECEIVE").locator("..")).toContainText(/\d/, { timeout: 20000 });
  await page.screenshot({ path: `${shots}/1-dashboard.png`, fullPage: false });
});

test("ArtWork View opens the preview with the job's details", async ({ page }) => {
  const api = await apiClient(token);
  const rows = await api.get("/art-work/rows", { status: "approved", limit: 20, sort: "-approvedAt" });
  let aw = null;
  for (const r of rows.data ?? rows) {
    const whole = await api.get(`/art-work/${r._id}`);
    const doc = whole?.data ?? whole;
    if (doc?.versions?.length) { aw = doc; break; }
  }
  expect(aw, "an approved ArtWork with a version on dev").toBeTruthy();
  const entry = aw.versions.at(-1);
  await page.goto(`/admin/production/art-work/preview/${aw._id}?version=${entry.versionNumber}&entryId=${entry._id}`);
  await expect(page.getByText(/expired|not valid/i)).toHaveCount(0);
  await expect(page.getByText("APPROVED").first()).toBeVisible({ timeout: 20000 });
  // The job's details (folded) carry the SOB, its quantity and processes
  await page.getByText("Job details").first().click();
  await expect(page.getByText("FRONT PROCESS")).toBeVisible();
  await expect(page.getByText("Paper & GSM")).toBeVisible();
  await expect(page.getByText(aw.product?.productName || aw.productName).first()).toBeVisible();
  await page.screenshot({ path: `${shots}/2-artwork-preview.png`, fullPage: false });
});

test("Coating Plate list has the Plate Type", async ({ page }) => {
  await page.goto("/admin/coating-plate");
  await expect(page.locator("thead")).toContainText("Plate Type");
  // Dev has no coating plate steps yet: the column only (the plates per coating are checked by the API tests)
  await page.screenshot({ path: `${shots}/3-coating-plate-list.png`, fullPage: false });
});

test("Order Received form: their ETC label; the Product list shows on open without typing (the Comment is on edit, as theirs)", async ({ page }) => {
  await page.goto("/admin/order-received/create?jobType=new");
  await expect(page.getByText("ETC (Estimated Time of Completion)")).toBeVisible({ timeout: 20000 });
  await expect(page.getByText("Comment", { exact: true })).toHaveCount(0);
  await page.getByRole("button", { name: /Select Product/ }).first().click();
  await expect(page.getByText("Type 2 or more letters to search")).toHaveCount(0);
  await expect(page.getByRole("menuitem").first()).toBeVisible({ timeout: 20000 });
  await page.screenshot({ path: `${shots}/4-order-form-product-open.png`, fullPage: false });
});

test("Job Sheet report finds and shows the design's Art Work number; its Download sends the search", async ({ page }) => {
  const api = await apiClient(token);
  const rows = await api.get("/job-sheet-preparation/rows", { limit: 5, status: "pending" });
  const design = (rows.data ?? rows).map((r) => r.artworkNumbers?.[0]).find(Boolean);
  expect(design, "a Job Sheet on dev").toBeTruthy();
  await page.goto("/admin/jobSheetpreparationreport");
  await page.getByPlaceholder("Search").first().fill(design);
  await expect(page.locator("tbody")).toContainText(design, { timeout: 20000 });
  await page.screenshot({ path: `${shots}/5-job-sheet-report.png`, fullPage: false });
  const asked = page.waitForRequest((r) => r.url().includes("/report-jobsheet/job-sheet"));
  await page.getByRole("button", { name: "Download" }).click();
  const url = new URL((await asked).url());
  expect(url.searchParams.get("search")).toBe(design);
});

test("Coating Plate form has the Plate Type box", async ({ page }) => {
  const api = await apiClient(token);
  const list = await api.get("/coating-plate", { limit: 1 });
  const step = (list.data ?? list)[0];
  test.skip(!step, "no coating plate step on dev");
  await page.goto(`/admin/coating-plate/update/${step._id}`);
  await expect(page.getByText("Plate Type", { exact: true })).toBeVisible({ timeout: 20000 });
  await expect(page.getByPlaceholder("Plate Type")).toHaveValue(/Coating Plate/);
  await page.screenshot({ path: `${shots}/6-coating-plate-form.png`, fullPage: false });
});
