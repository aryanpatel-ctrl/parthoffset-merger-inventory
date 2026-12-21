/**
 * The Coating Plate on the screens, as the old team's (2026-12-21): a job whose SOB has UV Matte (its master ticks
 * "needs a plate") → the Job Sheet's Move to Process asks the plates per coating → the Coating Plate list and form show
 * the Plate Type and the plates for UV Matte. On the owner's dev app: makes one order, SOB, ArtWork, Job Sheet and its
 * coating plate step (tagged CP-<tag>).
 *
 *   cd frontend
 *   LIVE_TOKEN=… npx playwright test -c playwright.live.config.js coating-plate
 */
/* global process */
import { expect, test } from "@playwright/test";
import { apiClient, idOf, listRow, rowAction, rowsOf, say, stage } from "./live-support.js";
import * as S from "./job-stages.js";

const token = process.env.LIVE_TOKEN;
const shots = process.env.COATING_SHOTS || "test-results-live/coating-plate";
const TAG = process.env.COATING_TAG || Date.now().toString(36).slice(-5).toUpperCase();
const PAPER = { code: "PAPM00005", name: "FBB - 350 GSM - 28 x 20 in", rate: 14 };
const COATING = "Uv-Matte";

test("Coating Plate: UV Matte asks its plates on Move to Process; the form shows the Plate Type and the plates", async ({ page }, testInfo) => {
  test.skip(!token, "LIVE_TOKEN is needed");
  test.setTimeout(15 * 60_000);
  await page.addInitScript((t) => window.localStorage.setItem("admin_accessToken", t), token);
  const api = await apiClient(token);
  const box = rowsOf(await api.get("/category", { limit: 100 })).find((c) => c.name === "Box");
  const products = rowsOf(await api.get("/product/dropdown")).filter((p) => String(p.category?._id ?? p.category) === idOf(box) && Number(p.gsm) === 350 && p.client && p.productCode && p.size && p.rate && Number(p.status ?? 1) === 1);
  const clients = new Map(rowsOf(await api.get("/client", { limit: 10000, status: 1 })).map((c) => [idOf(c), c]));
  const p = products.find((x) => clients.has(String(x.client?._id ?? x.client)));
  const client = clients.get(String(p.client?._id ?? p.client));
  const job = {
    n: 1, quantity: 5000, ups: 4, sheets: 1250, extraSheets: 150,
    product: { code: p.productCode, name: p.productName }, client: { name: client.clientName },
    paperType: "FBB", paper: PAPER, press: "KOMORI LITHRONE 640", boxStyle: "Crash Lock Bottom", pasting: "Side+Bottom", lamination: null,
    poNo: `CP/${TAG}`, artworkNo: `CP-${TAG}`, sheetRef: `CP${TAG}`, done: 0,
  };
  say(null, `Coating plate walk ${TAG}: ${p.productName} for ${client.clientName}, ${COATING} on the front`);

  await stage(page, job, "Order Received", () => S.createOrder(page, api, job), testInfo);
  await stage(page, job, "Sales Order Booking", () => S.completeSob(page, api, job), testInfo);
  await stage(page, job, `${COATING} on the front`, async () => {
    const sob = await api.get(`/sales-order-booking/${job.sobId}`);
    await api.put(`/sales-order-booking/${job.sobId}`, {
      ...sob, processSide: "front", frontCoating: [COATING], changeReason: `Coating plate walk: ${COATING} on the front`, reason: `Coating plate walk: ${COATING} on the front`,
    });
    const after = await api.get(`/sales-order-booking/${job.sobId}`);
    job.sobNo = after.sobNo ?? job.sobNo;
    return `front coating ${JSON.stringify(after.frontCoating)}`;
  }, testInfo);
  await stage(page, job, "ArtWork approved", () => S.approveArtwork(page, api, job), testInfo);
  await stage(page, job, "Job Sheet", () => S.prepareJobSheet(page, api, job), testInfo);

  // The Job Sheet's Coating Plate cell: the coatings that need a plate under its button; Move to Process asks the plates
  await page.goto(`/admin/job-sheet-preparation/view/${job.sheetId}`);
  const move = page.getByTestId("coating-plate-move");
  await expect(move).toBeVisible({ timeout: 30_000 });
  await expect(move.locator("xpath=..")).toContainText(COATING);
  await move.click();
  const modal = page.getByTestId("coating-plates-modal");
  await expect(modal).toBeVisible();
  await modal.getByTestId(`coating-plates-${COATING}`).locator("input").fill("2");
  await page.screenshot({ path: `${shots}/1-plates-per-coating.png` });
  await modal.getByTestId("coating-plates-send").click();
  await expect(modal).toBeHidden();

  // The list: its row with the Plate Type; the form: the Plate Type box and 2 plates for UV Matte
  await page.goto("/admin/coating-plate");
  await expect(page.locator("thead")).toContainText("Plate Type");
  const row = await listRow(page, job.sheetRef);
  await expect(row).toContainText(/uv/i);
  await page.screenshot({ path: `${shots}/2-list.png` });
  await rowAction(page, row, "Edit");
  await expect(page).toHaveURL(/\/coating-plate\/update\/[0-9a-f]{24}/);
  const plateType = page.getByPlaceholder("Plate Type");
  await expect(plateType).toHaveValue(/uv/i);
  await expect(page.getByTestId(`coating-plate-count-${COATING}`)).toHaveValue("2");
  await page.screenshot({ path: `${shots}/3-form.png`, fullPage: true });
  say(null, `${job.sheetRef}: coating plate made, Plate Type "${await plateType.inputValue()}", 2 plates for ${COATING}`);
  await api.dispose();
});
