/**
 * PO on hold (e.g. the client's payment is pending), from the PO page: Hold… with a reason, the pill and notice
 * say so, only Resume / Cancel are offered, nothing can be received; Resume continues. The approver gets
 * Approve / Hold / Reject on a PO waiting for approval.
 */
import { test, expect, pillOf, noticeOf, rowMenu } from "./fixtures";

const day = (n) => new Date(Date.now() + n * 864e5).toLocaleDateString("en-CA", { timeZone: "Asia/Kolkata" });
const idOf = (d) => d.data?._id || d._id;

test("Hold → On hold pill, notice, only Resume; nothing received; Resume → back to receiving", async ({ page, api, seed }) => {
  const po = await api.post("/inventory/purchase-order", { supplier: seed.supplier.id, expectedDeliveryDate: day(5), items: [{ itemType: "other", itemName: "Hold board", quantity: 20, unit: "Kg", rate: 10 }] });
  const poId = idOf(po);
  await api.post(`/inventory/purchase-order/${poId}/submit`);
  await api.post(`/inventory/purchase-order/${poId}/send-to-vendor`, { sendVia: "manual" });
  const poNumber = (await api.get(`/inventory/purchase-order/${poId}`)).poNumber; // given on submit (a draft has none)
  const pill = pillOf(page); const notice = noticeOf(page);

  await page.goto(`/admin/inventory/purchase-order/${poId}`);
  await expect(pill).toHaveText("To Receive");
  // Hold is a button in edit mode (user decision 2026-10-23: no menus)
  await page.getByRole("button", { name: "Edit", exact: true }).click();
  await page.getByRole("button", { name: "Hold…" }).click();
  const dialog = page.getByRole("alertdialog", { name: new RegExp(`Put ${poNumber} on hold`) });
  await expect(dialog).toContainText("the reason below is not sent");
  await dialog.getByRole("textbox").fill("Client payment pending");
  await dialog.getByRole("button", { name: "Put on hold" }).click();

  await expect(pill).toHaveText("On Hold");
  await expect(notice).toContainText("Client payment pending");
  await expect(notice).toContainText("was told not to dispatch");
  // On hold: Resume, Edit greyed out (it never vanishes), and no New GRN in Connections
  await expect(page.getByRole("button", { name: "Resume" })).toBeVisible();
  await expect(page.getByRole("button", { name: "Edit", exact: true })).toBeDisabled();
  await expect(notice).toBeVisible();
  await expect(page.getByRole("button", { name: "New GRN" })).toHaveCount(0);
  expect((await api.get(`/inventory/purchase-order/${poId}`)).hold).toMatchObject({ active: true, reason: "Client payment pending" });

  // The list shows it on hold, without the Create GRN shortcut
  await page.goto("/admin/inventory/purchase-order?view=all"); // every status (a bare URL opens the first filter)
  const row = page.getByRole("row").filter({ hasText: poNumber });
  await expect(row).toContainText("On Hold");
  const actions = await rowMenu(page, row);
  await expect(actions.getByRole("button", { name: "View", exact: true })).toBeVisible();
  await expect(actions.getByRole("button", { name: "Create GRN" })).toHaveCount(0);
  await page.keyboard.press("Escape");

  // Resume: receiving again
  await page.goto(`/admin/inventory/purchase-order/${poId}`);
  await page.getByRole("button", { name: "Resume" }).click();
  await expect(pill).toHaveText("To Receive");
  await expect(page.getByRole("button", { name: "Edit", exact: true })).toBeVisible();
  // Receiving again: New GRN makes the draft GRN on this PO and opens it (owner 2026-11-16)
  await page.getByRole("button", { name: "New GRN" }).click();
  await expect(page).toHaveURL(/\/inventory\/grn\/[0-9a-f]{24}$/, { timeout: 15_000 });
  expect(String((await api.get(`/inventory/grn/${page.url().split("/").pop()}`)).purchaseOrder?._id)).toBe(String(poId));
});

test("Draft PO: Hold in edit mode; while held only Resume (nothing can be sent); resumed, Edit is back", async ({ page, api, seed }) => {
  const po = await api.post("/inventory/purchase-order", { supplier: seed.supplier.id, expectedDeliveryDate: day(5), items: [{ itemType: "other", itemName: "Held draft board", quantity: 20, unit: "Kg", rate: 10 }] });
  const poId = idOf(po);
  await page.goto(`/admin/inventory/purchase-order/${poId}`);
  await page.getByRole("button", { name: "Edit", exact: true }).click();
  await page.getByRole("button", { name: "Hold…" }).click();
  await page.getByRole("alertdialog").getByRole("textbox").fill("Client advance not received");
  await page.getByRole("alertdialog").getByRole("button", { name: "Put on hold" }).click();
  await expect(pillOf(page)).toHaveText("On Hold");
  await expect(page.getByRole("button", { name: "Resume" })).toBeVisible();
  await expect(page.getByRole("button", { name: "Edit", exact: true })).toBeDisabled();
  await expect(page.getByRole("button", { name: "Send to supplier…" })).toHaveCount(0);
  expect((await api.get(`/inventory/purchase-order/${poId}`))).toMatchObject({ poStatus: "draft", hold: { active: true } });
  await page.getByRole("button", { name: "Resume" }).click();
  await expect(pillOf(page)).toHaveText("Draft");
  await expect(page.getByRole("button", { name: "Edit", exact: true })).toBeEnabled();
});
