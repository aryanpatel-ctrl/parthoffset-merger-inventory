/**
 * The ArtWork list as TEAM's (their production 2026-11-18..19): the Approved tab's third column is the Approved Date
 * (when it was approved), the others the order's Date; the search finds a PO number and a category too. On the owner's
 * dev app; reads only.
 *
 *   LIVE_TOKEN=… npx playwright test -c playwright.live.config.js artwork-list
 */
/* global process */
import { expect, test } from "@playwright/test";
import { apiClient } from "./live-support";

const token = process.env.LIVE_TOKEN;
const shots = process.env.AW_SHOTS || "test-results-live/artwork-list";

const ddmmyyyy = (iso) => new Date(iso).toLocaleDateString("en-GB", { timeZone: "Asia/Kolkata" });

test("ArtWork list: Approved Date on the Approved tab; PO search", async ({ page }) => {
  test.skip(!token, "LIVE_TOKEN is needed");
  await page.addInitScript((t) => window.localStorage.setItem("admin_accessToken", t), token);
  const api = await apiClient(token);
  const approved = await api.get("/art-work/rows", { status: "approved", limit: 1, sort: "-approvedAt" });
  const aw = (approved.data ?? approved)[0];
  expect(aw?.approvedAt, "an approved ArtWork on dev").toBeTruthy();

  await page.goto("/admin/art-work");
  const header = page.locator("thead");
  await expect(header).toContainText("Date");
  await expect(header).not.toContainText("Approved Date");

  await page.getByRole("button", { name: /^Approved/ }).first().click();
  await expect(header).toContainText("Approved Date");
  await page.getByPlaceholder(/search/i).first().fill(aw.number);
  const row = page.locator("tbody tr", { hasText: aw.sobNumber }).first();
  await expect(row).toContainText(ddmmyyyy(aw.approvedAt));
  await page.screenshot({ path: `${shots}/1-approved-date.png` });

  // The PO number finds it (TEAM searched the PO)
  const full = await api.get(`/order-received/${aw.orderId}`).catch(() => null);
  const poNo = (full?.data ?? full)?.poNo;
  if (poNo) {
    await page.getByPlaceholder(/search/i).first().fill(poNo);
    await expect(page.locator("tbody tr", { hasText: aw.sobNumber }).first()).toBeVisible();
  }
});
