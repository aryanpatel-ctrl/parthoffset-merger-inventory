/**
 * A Quality Hold through the screens (owner 2026-12-21, plan.txt step 25), on the owner's dev app: a batch's trace →
 * Put on Quality Hold → Place hold → the investigation written → Decide: Release. It ends released (the lot usable
 * again, as before). Screenshots to QH_SHOTS (a folder).
 *
 *   LIVE_TOKEN=… QH_BATCH=PLAN-E9EY3-1 QH_SHOTS=/tmp/qh npx playwright test -c playwright.live.config.js quality-hold
 */
/* global process */
import { expect, test } from "@playwright/test";
import { apiClient, say } from "./live-support";

const token = process.env.LIVE_TOKEN;
const batch = process.env.QH_BATCH || "PLAN-E9EY3-1";
const shots = process.env.QH_SHOTS || "test-results-live/qh";

test("Quality Hold: put on hold from the batch trace, placed, investigated, released", async ({ page }) => {
  test.skip(!token, "LIVE_TOKEN is needed");
  await page.addInitScript((t) => window.localStorage.setItem("admin_accessToken", t), token);
  const api = await apiClient(token);
  const found = (await api.get("/inventory/stock/batch-trace/search", { q: batch })).batches.find((b) => b.batch === batch);
  expect(found, `batch ${batch} on dev`).toBeTruthy();

  await page.goto(`/admin/inventory/batch-trace?${new URLSearchParams({ itemType: found.itemType, ref: found.item, batch })}`);
  await expect(page.getByTestId("trace-batch-status")).toHaveText("Usable");
  await page.getByRole("button", { name: "Put on Quality Hold" }).click();
  await expect(page.getByTestId("qh-new-batch")).toContainText(batch);
  await page.getByTestId("qh-new-found-at").fill("Printing, live check");
  await page.getByTestId("qh-new-reason").fill("Foreign object (plastic strip) found inside a ream");
  await page.screenshot({ path: `${shots}/1-new.png` });
  await page.getByRole("button", { name: "Create" }).click();
  await page.waitForURL(/\/admin\/inventory\/quality-hold\/[0-9a-f]{24}$/);
  await expect(page.getByTestId("qh-status")).toContainText("Draft");
  say(null, `made ${await page.locator("h1").innerText()}`);
  await page.screenshot({ path: `${shots}/2-draft.png`, fullPage: true });

  await page.getByTestId("qh-primary").click();
  await expect(page.getByTestId("qh-status")).toContainText("On Hold");
  await expect(page.getByTestId("qh-headline")).toContainText("is on hold");
  await page.screenshot({ path: `${shots}/3-on-hold.png`, fullPage: true });
  say(null, (await page.getByTestId("qh-headline").innerText()).trim());

  // While held, its trace says so and offers no second hold
  const url = page.url();
  await page.goto(`/admin/inventory/batch-trace?${new URLSearchParams({ itemType: found.itemType, ref: found.item, batch })}`);
  await expect(page.getByTestId("trace-batch-status")).toHaveText("On Quality Hold");
  await expect(page.getByRole("button", { name: "Put on Quality Hold" })).toHaveCount(0);
  await page.goto(url);

  await page.getByTestId("qh-investigation").fill("Strip came from the supplier's wrapping; reams checked one by one");
  await page.getByTestId("qh-supplierComplaint").fill("Complaint mailed to the supplier, ref LIVE-1");
  await page.getByTestId("qh-primary").click();
  await expect(page.getByTestId("qh-primary")).toHaveText("Decide");

  await page.getByTestId("qh-primary").click();
  await page.getByTestId("qh-decide-note").fill("Paper itself clean: wrapping only; released");
  await page.screenshot({ path: `${shots}/4-decide.png` });
  await page.getByRole("button", { name: "Release", exact: true }).click();
  await expect(page.getByTestId("qh-status")).toContainText("Released");
  await page.screenshot({ path: `${shots}/5-released.png`, fullPage: true });
  // Decided: no headline, the Decision section says it (ERP deep dive 2026-12-22)
  await expect(page.getByTestId("qh-headline")).toHaveCount(0);

  await page.goto("/admin/inventory/quality-hold");
  await expect(page.getByText("Quality Holds").first()).toBeVisible();
  await page.screenshot({ path: `${shots}/6-list.png`, fullPage: true });
  await api.dispose();
});
