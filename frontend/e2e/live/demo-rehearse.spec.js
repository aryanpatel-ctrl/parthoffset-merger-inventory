/**
 * Rehearsal of the demo's last step on another job (JC-2026-0001, NOT the demo job), owner 2026-11-18: its Work Order's
 * Send for material issue on the screen, the reason asked for its warning, then the draft Material Issue it makes, opened.
 *   LIVE_PASSWORD=… LIVE_HEADED=1 npx playwright test -c playwright.live.config.js e2e/live/demo-rehearse.spec.js
 */
/* global process */
import { test, expect } from "@playwright/test";
import { signIn } from "./live-support.js";

const SHOTS = process.env.DEMO_SHOTS;
const JC = "ca2b4c868ab24cfb98e3fc4a";

test("Send for material issue, then its draft Material Issue (rehearsal on JC-2026-0001)", async ({ page }) => {
  const token = await signIn();
  await page.addInitScript((t) => window.localStorage.setItem("admin_accessToken", t), token);
  const problems = [];
  page.on("pageerror", (e) => problems.push(`page crash: ${e.message}`));
  page.on("response", (r) => { if (r.status() >= 400 && /compat\/admin/.test(r.url())) problems.push(`call ${r.status()}: ${r.url()}`); });
  await page.goto(`/admin/manufacturing/jobs/edit/${JC}`);
  const send = page.getByRole("button", { name: "Send for material issue" });
  await expect(send).toBeVisible();
  await page.screenshot({ path: `${SHOTS}/r1-work-order-before.png`, fullPage: true });
  await send.click();
  // Its warning asks a reason (the glue reminder): given, confirmed
  const dialog = page.getByRole("alertdialog").or(page.getByRole("dialog")).first();
  if (await dialog.isVisible({ timeout: 5000 }).catch(() => false)) {
    await page.screenshot({ path: `${SHOTS}/r2-reason-asked.png` });
    await dialog.getByRole("textbox").first().fill("Glue comes from the floor stock");
    await dialog.getByRole("button").filter({ hasText: /send|confirm|yes/i }).last().click();
  }
  await expect(page.locator("[data-testid=job-steps]")).toHaveAttribute("data-step", "3", { timeout: 30_000 });
  await page.screenshot({ path: `${SHOTS}/r3-work-order-sent.png`, fullPage: true });
  // The draft Material Issue it made: in 2 Issue Material, opened
  await page.goto("/admin/inventory/material-issue");
  const row = page.getByRole("row", { name: /JC-2026-0001/ }).first();
  await expect(row).toBeVisible({ timeout: 30_000 });
  await expect(row).toContainText("Draft");
  await page.screenshot({ path: `${SHOTS}/r4-issue-material-list.png`, fullPage: true });
  await row.getByRole("button", { name: "Actions" }).click();
  await page.locator(".chakra-popover__content:visible").getByRole("button", { name: "Edit", exact: true }).click();
  await expect(page).toHaveURL(/material-issue\/edit\//, { timeout: 30_000 });
  await page.waitForTimeout(3000);
  await page.screenshot({ path: `${SHOTS}/r5-draft-issue-opened.png`, fullPage: true });
  console.log(problems.length ? `PROBLEMS:\n  ${problems.join("\n  ")}` : "no page error, no failed call");
});
