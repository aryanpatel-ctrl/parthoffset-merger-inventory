/**
 * Minimum transfer quantity through the screens (owner 2026-12-21, plan.txt step 3), on the owner's dev app: Process
 * Master › Printing › Minimum transfer quantity set → a completed printing card's Transfer to next step shows it and
 * asks for all that is left → the minimum cleared again (dev left as it was; nothing transferred). Screenshots to
 * MT_SHOTS (a folder).
 *
 *   LIVE_TOKEN=… MT_CARD=<legacy id of a printing card with output to send> npx playwright test -c playwright.live.config.js min-transfer
 */
/* global process */
import { expect, request, test } from "@playwright/test";
import { apiClient, LIVE, say } from "./live-support";

const token = process.env.LIVE_TOKEN;
const cardId = process.env.MT_CARD;
const shots = process.env.MT_SHOTS || "test-results-live/mt";

test("Minimum transfer quantity: set on the Process Master, asked on the Transfer dialog", async ({ page }) => {
  test.skip(!token || !cardId, "LIVE_TOKEN and MT_CARD are needed");
  await page.addInitScript((t) => window.localStorage.setItem("admin_accessToken", t), token);
  const api = await apiClient(token);
  const before = await api.get(`/wip-transfers/opc/${cardId}/form`);
  expect(before.available, "the card has output to send").toBeGreaterThan(0);
  const raw = await request.newContext({ extraHTTPHeaders: { Authorization: `Bearer ${token}` } });
  try {
    await page.goto("/admin/process-master");
    await page.getByPlaceholder("Search", { exact: true }).fill("Printing");
    const row = page.getByTestId("process-printing");
    await row.getByRole("button", { name: /^Edit / }).click();
    const form = page.getByTestId("process-form-printing");
    await form.getByLabel("Minimum transfer quantity").fill("500");
    await page.screenshot({ path: `${shots}/1-process-master.png` });
    await form.getByRole("button", { name: "Save" }).click();
    await expect(form).toBeHidden({ timeout: 30_000 });
    const pm = await api.get("/process-master/printing");
    say(null, `Printing minimum transfer: ${pm.minTransfer}`);
    expect(pm.minTransfer).toBe(500);

    await page.goto(`/admin/manufacturing/operation-cards/${cardId}`);
    await page.getByTestId("opc-transfer").click();
    const dialog = page.getByTestId("transfer-dialog");
    await expect(dialog.getByTestId("transfer-figures")).toContainText("at least 500 at a time");
    await dialog.getByTestId("transfer-quantity").fill("100");
    await dialog.getByRole("button", { name: "Transfer" }).click();
    await expect(dialog).toContainText(`send all that is left (${before.available})`);
    say(null, (await dialog.getByTestId("transfer-figures").innerText()).trim());
    await page.screenshot({ path: `${shots}/2-transfer.png` });
    await dialog.getByRole("button", { name: "Close" }).last().click();
  } finally {
    const r = await raw.put(`${LIVE.api}/process-master/printing`, { data: { minTransfer: null } });
    expect(r.ok()).toBe(true);
    say(null, `restored: Printing minimum ${(await api.get("/process-master/printing")).minTransfer}`);
  }
});
