/**
 * The Certificate of Analysis (the old team's, 2026-12-21) on the screens: Dispatch › Certificate of Analysis lists the
 * dispatched products → a row ticked → View Selected COA opens the certificate with our letterhead and the job's
 * specification → Save keeps it (the row then leaves the list of products still without one) → Download PDF.
 * On the owner's dev app: saves one certificate.
 *
 *   cd frontend
 *   LIVE_TOKEN=… npx playwright test -c playwright.live.config.js coa
 */
/* global process */
import { expect, test } from "@playwright/test";
import fs from "node:fs";

const token = process.env.LIVE_TOKEN;
const shots = process.env.COA_SHOTS || "test-results-live/coa";

test("Certificate of Analysis: a dispatched product's certificate is viewed, saved and downloaded", async ({ page }) => {
  test.skip(!token, "LIVE_TOKEN is needed");
  test.setTimeout(5 * 60_000);
  await page.addInitScript((t) => window.localStorage.setItem("admin_accessToken", t), token);
  const toasts = [];
  page.on("console", (m) => { if (m.type() === "error") toasts.push(`console: ${m.text().slice(0, 200)}`); });

  // The menu: Dispatch › Certificate of Analysis
  await page.goto("/admin/dashboard");
  await page.getByText("Dispatch", { exact: true }).first().click();
  await page.getByText("Certificate of Analysis", { exact: true }).first().click();
  await expect(page).toHaveURL(/\/admin\/certificate-of-analysis/);
  await expect(page.getByText("Certificate of Analysis — Dispatched Products")).toBeVisible();
  const rows = page.locator("tbody tr");
  await expect(rows.first()).toBeVisible({ timeout: 30_000 });
  const count = await rows.count();
  await page.screenshot({ path: `${shots}/1-list.png` });

  // A row ticked → its certificate
  const first = rows.first();
  const rowText = (await first.innerText()).replace(/\s+/g, " ").trim();
  await first.locator("input[type=checkbox]").first().check({ force: true });
  await page.getByRole("button", { name: "View Selected COA (1)" }).click();
  const modal = page.getByRole("dialog");
  await expect(modal).toBeVisible();
  await expect(modal).toContainText(/Certificate of Analysis/i);
  await expect(modal).not.toContainText(/Loading/i, { timeout: 20_000 });
  await page.screenshot({ path: `${shots}/2-certificate.png`, fullPage: true });

  // Download PDF (as theirs: it saves too, then closes): a real PDF
  const [download] = await Promise.all([page.waitForEvent("download", { timeout: 60_000 }), modal.getByRole("button", { name: "Download PDF" }).click()]);
  const file = `${shots}/${download.suggestedFilename()}`;
  await download.saveAs(file);
  expect(fs.readFileSync(file).subarray(0, 5).toString()).toBe("%PDF-");
  await expect(modal).toBeHidden();

  // Saved: on the list of certificates (Save alone closes the same way, so it is checked by its list)
  const saved = await (await page.request.get(`${process.env.LIVE_API || "http://127.0.0.1:4604"}/compat/admin/certificate-of-analysis?limit=50`, { headers: { Authorization: `Bearer ${token}` } })).json();
  const list = saved.data?.docs ?? saved.data?.data ?? saved.data ?? [];
  expect(Array.isArray(list) ? list.length : 0).toBeGreaterThan(0);
  await page.screenshot({ path: `${shots}/3-after.png` });
  console.log(`  certificate for: ${rowText.slice(0, 160)}; list had ${count} rows; PDF ${download.suggestedFilename()}`);
  if (toasts.length) console.log(toasts.join("\n"));
});
