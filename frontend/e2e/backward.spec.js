/**
 * Backward paths through the screens: a sent PO is cancelled and amended from the PO list (the PO page has no
 * Cancel; user decision 2026-10-23); a return opened by QC is cancelled as scrapped from its page; then the posted
 * GRN is cancelled from its page and the stock goes back to nothing. Every figure is checked against the backend
 * and the ledger.
 */
import { test, expect, pillOf, noticeOf, rowMenu } from "./fixtures";

const day = (n) => new Date(Date.now() + n * 864e5).toLocaleDateString("en-CA", { timeZone: "Asia/Kolkata" });
const idOf = (d) => d.data?._id || d._id;
const numberOf = (d, f) => d.data?.[f] || d[f];

test("sent PO: cancelled from the PO list (reason needed), the page shows it with Edit greyed out; amended from the list", async ({ page, api, seed }) => {
  const notice = noticeOf(page); const pill = pillOf(page);
  const po = await api.post("/inventory/purchase-order", { supplier: seed.supplier.id, expectedDeliveryDate: day(5), items: [{ itemType: "other", itemName: "Board", quantity: 200000, unit: "Kg", rate: 10 }] });
  const poId = idOf(po);
  expect(numberOf(po, "poNumber")).toBeFalsy(); // a draft has no number
  // No approval, whatever the value (user decision 2026-10-23): sent at once, numbered as it is sent
  await api.post(`/inventory/purchase-order/${poId}/send-to-vendor`, { sendVia: "manual" });
  const poNumber = (await api.get(`/inventory/purchase-order/${poId}`)).poNumber;
  expect(poNumber).toMatch(/^PO-\d{4}-\d{4}$/);

  // Cancel on the PO list: refused without a reason, done with one
  await page.goto("/admin/inventory/purchase-order?view=all"); // every status (a bare URL opens the first filter)
  const row = page.getByRole("row").filter({ hasText: poNumber });
  await (await rowMenu(page, row)).getByRole("button", { name: "Cancel PO" }).click();
  const cancel = page.getByRole("alertdialog", { name: new RegExp(`Cancel ${poNumber}`) });
  await cancel.getByRole("button", { name: "Cancel PO" }).click();
  await expect(cancel).toBeVisible();                       // refused without a reason
  await cancel.getByRole("textbox").fill("Plan changed, not needed");
  await cancel.getByRole("button", { name: "Cancel PO" }).click();
  await expect(cancel).toBeHidden();
  expect((await api.get(`/inventory/purchase-order/${poId}`)).poStatus).toBe("cancelled");

  // The page: Cancelled with the reason; Edit greyed out (no Cancel / Amend on the page)
  await page.goto(`/admin/inventory/purchase-order/${poId}`);
  await expect(pill).toHaveText("Cancelled");
  await expect(notice).toContainText("Plan changed, not needed");
  await expect(page.getByRole("button", { name: "Edit", exact: true })).toBeDisabled();
  await expect(page.getByRole("button", { name: /^(Amend|Cancel)/ })).toHaveCount(0);

  // Amend on the list: a corrected draft copy with the next number, linked back
  await page.goto("/admin/inventory/purchase-order?view=all");
  await (await rowMenu(page, page.getByRole("row").filter({ hasText: poNumber }))).getByRole("button", { name: "Amend" }).click();
  await expect(page).toHaveURL(/\/inventory\/purchase-order\/[0-9a-f]{24}\?edit=1$/);
  expect(page.url()).not.toContain(poId);
  const amended = await api.get(`/inventory/purchase-order/${new URL(page.url()).pathname.split("/").pop()}`);
  expect(amended).toMatchObject({ poNumber: `${poNumber}-1`, poStatus: "draft" });
  expect(String(amended.amendedFrom?._id || amended.amendedFrom)).toBe(poId);
  await expect(page.locator('[data-field="amendedFrom"]')).toContainText(poNumber);
});

test("rejected goods: return cancelled as scrapped from its page; the GRN then cannot be cancelled (its scrapped goods stay written off)", async ({ page, api, seed }) => {
  const notice = noticeOf(page); const pill = pillOf(page);
  const po = await api.post("/inventory/purchase-order", { supplier: seed.supplier.id, expectedDeliveryDate: day(5), items: [{ itemType: "other", itemName: "Kraft paper", quantity: 100, unit: "Kg", rate: 10 }] });
  const poId = idOf(po);
  await api.post(`/inventory/purchase-order/${poId}/submit`);
  await api.post(`/inventory/purchase-order/${poId}/send-to-vendor`, { sendVia: "manual" });
  const grn = await api.post("/inventory/grn", { purchaseOrder: poId, receiptDate: day(0), items: [{ poItemIndex: 0, receivedQty: 60, storageLocation: seed.bin.id, batchNumber: "K1" }] });
  const grnId = idOf(grn); const grnNumber = numberOf(grn, "grnNumber");
  await api.post(`/inventory/grn/${grnId}/submit-qc`);
  await api.post(`/inventory/grn/${grnId}/complete-qc`, { items: [{ itemIndex: 0, acceptedQty: 50, rejectedQty: 10, rejectionReasonCode: "poor_surface" }] });
  const returns = await api.get(`/inventory/purchase-return/by-grn/${grnId}`);
  const pr = (Array.isArray(returns) ? returns : returns.data || returns.rows || [])[0];

  // The return page says what was rejected and what to do; the GRN page cannot be cancelled while it is open
  await page.goto(`/admin/inventory/purchase-return/${pr._id}`);
  await expect(page.getByRole("heading", { name: pr.returnNumber })).toBeVisible();
  await expect(pill).toHaveText("Not sent");
  await expect(notice).toContainText("10 Kg (₹100.00) were rejected");
  // (linked in the details and in the side panel's Connections)
  await expect(page.getByRole("link", { name: grnNumber }).first()).toBeVisible();
  await expect(page.getByRole("region", { name: "Connections" }).getByRole("link", { name: grnNumber })).toBeVisible();

  // Cancel as scrapped: the 10 leave quarantine, the PO line is closed short by 10
  await page.getByRole("button", { name: "Actions" }).click();
  await page.getByRole("menuitem", { name: "Cancel…" }).click();
  const dialog = page.getByRole("alertdialog", { name: new RegExp(`Cancel ${pr.returnNumber}`) });
  await dialog.getByText("Scrapped: written off").click();
  await dialog.getByRole("textbox").fill("Torn beyond use, thrown away");
  await dialog.getByRole("button", { name: "Cancel return" }).click();
  await expect(pill).toHaveText("Cancelled");
  const poAfterScrap = await api.get(`/inventory/purchase-order/${poId}`);
  expect(poAfterScrap.items[0]).toMatchObject({ receivedQty: 50, shortClosedQty: 10 });
  expect(await api.stock("Kraft paper")).toMatchObject({ quantity: 50 });
  // The stock list: the store row keeps its 50, the quarantine row is down to nothing
  await page.goto("/admin/manufacturing/tracking");
  await expect(page.getByRole("row", { name: /Kraft paper.*50 Kg/ })).toBeVisible();
  await expect(page.getByRole("row", { name: /Kraft paper.*10 Kg/ })).toHaveCount(0);

  // The GRN cannot be cancelled now: rejected goods already kept, scrapped or sent to retest are not undone with the
  // receipt, also when its return was cancelled as scrapped (grn.service cancel, both apps). Its dialog says why and
  // nothing changes: the 50 stay in stock, the PO line stays closed short by the 10 scrapped
  await page.goto(`/admin/inventory/grn/${grnId}`);
  await expect(pill).toHaveText("Posted");
  await page.getByRole("button", { name: "Actions" }).click();
  await page.getByRole("menuitem", { name: "Cancel…" }).click();
  const cancelGrn = page.getByRole("alertdialog", { name: new RegExp(`Cancel ${grnNumber}`) });
  await cancelGrn.getByRole("textbox").fill("Wrong consignment booked");
  await cancelGrn.getByRole("button", { name: /Cancel (GRN|document)/ }).click();
  await expect(cancelGrn).toContainText(`${grnNumber} cannot be cancelled: its rejected goods were already reviewed on ${pr.returnNumber} (kept, scrapped or sent to retest).`);
  await page.reload();
  await expect(pill).toHaveText("Posted");

  const poAfter = await api.get(`/inventory/purchase-order/${poId}`);
  expect(poAfter.items[0]).toMatchObject({ receivedQty: 50, shortClosedQty: 10 });
  expect(await api.stock("Kraft paper")).toMatchObject({ quantity: 50 });
  const rec = await api.reconcile();
  expect(rec.mismatches || rec.data?.mismatches || []).toEqual([]);
});
