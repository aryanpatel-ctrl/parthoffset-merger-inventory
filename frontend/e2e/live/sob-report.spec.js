/**
 * The SOB Report (TEAM's production 2026-12-14..17) through the screens, on the owner's dev app: Sales Order Booking →
 * Completed → a row's Actions → Report → the popup lists the SOB (PO, client, product, quantity, rate, size, paper,
 * front / other process) → Download PDF saves SOB_Report_<number>.pdf. Reads only: nothing on dev changes.
 *
 *   LIVE_TOKEN=… SOB_NO=SOB-2026-27-0175 npx playwright test -c playwright.live.config.js sob-report
 */
/* global process */
import { expect, test } from "@playwright/test";
import fs from "node:fs";
import { apiClient } from "./live-support";

const token = process.env.LIVE_TOKEN;
const sobNo = process.env.SOB_NO || "SOB-2026-27-0175";
const shots = process.env.SOB_SHOTS || "test-results-live/sob-report";

test("SOB Report: the Completed tab's Report opens the SOB's report and downloads its PDF", async ({ page }) => {
  test.skip(!token, "LIVE_TOKEN is needed");
  await page.addInitScript((t) => window.localStorage.setItem("admin_accessToken", t), token);
  const api = await apiClient(token);
  const list = await api.get("/sales-order-booking", { search: sobNo, limit: 20 });
  const sob = (list.data ?? list).find((x) => x.sobNo === sobNo);
  expect(sob, `${sobNo} on dev`).toBeTruthy();
  const got = await api.get(`/sales-order-booking/${sob._id}`);
  const full = got?.sobNo ? got : got?.data ?? {};

  await page.goto("/admin/sales-order-booking");
  // Pending tab: no Report
  await page.getByPlaceholder(/search/i).first().fill(sobNo);
  await page.getByRole("button", { name: "Completed", exact: true }).click();
  const row = page.locator("tr", { hasText: sobNo }).first();
  await expect(row).toBeVisible();
  await row.getByRole("button", { name: "Actions" }).click();
  const menu = page.locator(".chakra-popover__content:visible");
  await menu.getByTestId("sob-report").click();

  const dialog = page.getByRole("dialog");
  await expect(dialog).toContainText(`Sales Order Booking Report - ${sobNo}`);
  await expect(dialog).not.toContainText("Loading SOB details");
  await expect(dialog).toContainText("PO Number");
  await expect(dialog).toContainText(full.poNo);
  await expect(dialog).toContainText(full.client?.clientName ?? "");
  await expect(dialog).toContainText(full.product?.productName ?? "");
  await expect(dialog).toContainText(`${full.totalQuantity} qty`);
  await expect(dialog).toContainText("Front Process");
  await expect(dialog).toContainText("Colour");
  await page.screenshot({ path: `${shots}/1-report.png` });

  const [download] = await Promise.all([page.waitForEvent("download"), dialog.getByRole("button", { name: "Download PDF" }).click()]);
  expect(download.suggestedFilename()).toBe(`SOB_Report_${sobNo.replace(/[^a-zA-Z0-9_-]/g, "_")}.pdf`);
  const file = `${shots}/${download.suggestedFilename()}`;
  await download.saveAs(file);
  expect(fs.readFileSync(file).subarray(0, 5).toString()).toBe("%PDF-");

  await dialog.getByRole("button", { name: "Close", exact: true }).last().click();
  await expect(dialog).toBeHidden();

  // The Pending tab has no Report
  await page.getByRole("button", { name: "Pending", exact: true }).click();
  await page.getByPlaceholder(/search/i).first().fill("");
  const pendingRow = page.locator("tbody tr").first();
  if (await pendingRow.getByRole("button", { name: "Actions" }).isVisible().catch(() => false)) {
    await pendingRow.getByRole("button", { name: "Actions" }).click();
    await expect(page.locator(".chakra-popover__content:visible").getByTestId("sob-report")).toHaveCount(0);
  }
});
