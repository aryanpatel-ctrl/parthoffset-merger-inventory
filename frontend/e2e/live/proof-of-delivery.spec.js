/**
 * Proof of delivery and the invoice reference through the screens (owner 2026-12-21, plan.txt steps 37-38), on the
 * owner's dev app: Dispatch list → a challan's Delivery… → the invoice typed, delivered with who received it, pieces
 * damaged and short, a photo as proof → the list shows it delivered → Undo delivery, the invoice and photo taken off
 * again (dev left as it was). Screenshots to POD_SHOTS (a folder).
 *
 *   LIVE_TOKEN=… POD_CHALLAN=26-27/D/00291 npx playwright test -c playwright.live.config.js proof-of-delivery
 */
/* global process, Buffer */
import { expect, request, test } from "@playwright/test";
import { apiClient, LIVE, say } from "./live-support";

const token = process.env.LIVE_TOKEN;
const challan = process.env.POD_CHALLAN || "26-27/D/00291";
const shots = process.env.POD_SHOTS || "test-results-live/pod";
// A 1x1 PNG: the "photo of the signed challan"
const PNG = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=", "base64");

test("Proof of delivery: invoice, delivered with loss, the list shows it, undone", async ({ page }) => {
  test.skip(!token, "LIVE_TOKEN is needed");
  await page.addInitScript((t) => window.localStorage.setItem("admin_accessToken", t), token);
  const api = await apiClient(token);
  const all = await api.get("/dispatch", { search: challan, limit: 20 });
  const d = (all.data ?? all).find((x) => x.challanNo === challan);
  expect(d, `${challan} on dev`).toBeTruthy();
  expect(d.deliveredAt, "not delivered before the walk").toBeFalsy();

  const openDelivery = async () => {
    await page.goto("/admin/dispatch");
    await page.getByPlaceholder(/search/i).first().fill(challan);
    const link = page.getByTestId(`dispatch-deliver-${challan}`);
    if (!(await link.isVisible().catch(() => false))) await page.getByRole("button", { name: "Expand row" }).first().click();
    await link.click();
    await expect(page.getByTestId("delivery-dialog")).toBeVisible();
  };

  try {
    await openDelivery();
    const dialog = page.getByTestId("delivery-dialog");
    await dialog.getByTestId("delivery-invoice-no").fill("INV/26-27/TEST-1");
    // Nothing typed yet: Confirm says what is missing
    await dialog.getByRole("button", { name: "Confirm delivery" }).click();
    await expect(dialog).toContainText("Who received it?");
    await dialog.getByTestId("delivery-received-by").fill("Store keeper (walk)");
    const lines = dialog.getByTestId("delivery-lines");
    await lines.getByRole("spinbutton").nth(0).fill("3");
    await lines.getByRole("spinbutton").nth(1).fill("5");
    await dialog.getByRole("button", { name: "Confirm delivery" }).click();
    await expect(dialog).toContainText("say what happened");
    await dialog.getByTestId("delivery-note").fill("3 crushed in the truck, one bundle of 5 missing (walk)");
    await dialog.locator('input[type="file"]').setInputFiles({ name: "signed-challan.png", mimeType: "image/png", buffer: PNG });
    await expect(dialog).toContainText("signed-challan.png");
    await page.screenshot({ path: `${shots}/1-confirm.png` });
    await dialog.getByRole("button", { name: "Confirm delivery" }).click();
    await expect(dialog).toBeHidden();

    const cell = page.getByTestId(`dispatch-delivery-${challan}`);
    await expect(cell).toContainText("Delivered");
    await expect(cell).toContainText("(with loss)");
    await expect(page.getByTestId(`dispatch-invoice-${challan}`)).toHaveText("INV/26-27/TEST-1");
    await page.screenshot({ path: `${shots}/2-list.png` });
    const after = await api.get(`/dispatch/${d._id}/delivery`);
    say(null, `delivered: ${after.delivered.receivedBy}; line ${JSON.stringify(after.lines.map((l) => [l.sent, l.damaged, l.short, l.delivered, l.shortOwed]))}`);

    await page.getByTestId(`dispatch-deliver-${challan}`).click();
    await expect(page.getByTestId("delivery-dialog")).toContainText("received by Store keeper (walk)");
    await page.screenshot({ path: `${shots}/3-delivered.png` });
  } finally {
    // Dev left as it was: the delivery undone, the invoice cleared, the photo removed
    const now = await api.get(`/dispatch/${d._id}/delivery`);
    if (now.delivered) await api.post(`/dispatch/${d._id}/undo-delivery`, { reason: "browser walk of proof of delivery" });
    await api.put(`/dispatch/${d._id}/invoice`, { invoiceNo: "", invoiceDate: null });
    const files = await api.get(`/inventory/attachments/dsp/${d._id}`);
    const raw = await request.newContext({ extraHTTPHeaders: { Authorization: `Bearer ${token}` } });
    for (const f of files ?? []) expect((await raw.delete(`${LIVE.api}/inventory/attachments/dsp/${d._id}/${f._id}`)).ok()).toBe(true);
    const back = await api.get(`/dispatch/${d._id}/delivery`);
    say(null, `restored: delivered ${!!back.delivered}, invoice ${back.invoiceNo ?? "none"}, files ${(await api.get(`/inventory/attachments/dsp/${d._id}`)).length}`);
    expect([!!back.delivered, back.invoiceNo ?? null]).toEqual([false, null]);
  }
});
