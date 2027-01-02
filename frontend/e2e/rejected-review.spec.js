/**
 * Material review of rejected goods through the screens: the manager keeps 5 (use as is), sends 3 to retest and
 * scraps 2 of 10 rejected on the purchase return; Quality Check's Retest view lists the GRN and records 2 passed /
 * 1 failed; the return keeps 1 to send back; Quarantine shows which return holds what.
 */
import { test, expect, noticeOf } from "./fixtures";

const day = (n) => new Date(Date.now() + n * 864e5).toLocaleDateString("en-CA", { timeZone: "Asia/Kolkata" });
const idOf = (d) => d.data?._id || d._id;

test("Review rejected goods: keep / retest / scrap, retest result in Quality Check, quarantine shows the hold", async ({ page, api, seed }) => {
  const po = await api.post("/inventory/purchase-order", { supplier: seed.supplier.id, expectedDeliveryDate: day(5), items: [{ itemType: "other", itemName: "Review card", quantity: 50, unit: "Kg", rate: 10 }] });
  const poId = idOf(po);
  await api.post(`/inventory/purchase-order/${poId}/submit`);
  await api.post(`/inventory/purchase-order/${poId}/send-to-vendor`, { sendVia: "manual" });
  const grn = await api.post("/inventory/grn", { purchaseOrder: poId, receiptDate: day(0), items: [{ poItemIndex: 0, receivedQty: 50, storageLocation: seed.bin.id, batchNumber: "RC1" }] });
  const grnId = idOf(grn); const grnNumber = grn.data?.grnNumber || grn.grnNumber;
  await api.post(`/inventory/grn/${grnId}/submit-qc`);
  await api.post(`/inventory/grn/${grnId}/complete-qc`, { items: [{ itemIndex: 0, acceptedQty: 40, rejectedQty: 10, rejectionReasonCode: "physical_damage" }] });
  const prId = idOf((await api.get(`/inventory/grn/${grnId}`)).purchaseReturn);
  const notice = noticeOf(page);

  // The manager reviews on the purchase return
  await page.goto(`/admin/inventory/purchase-return/${prId}`);
  await page.getByRole("button", { name: "Actions" }).click();
  await page.getByRole("menuitem", { name: "Review rejected goods…" }).click();
  const dialog = page.getByRole("dialog");
  await dialog.getByRole("spinbutton", { name: "Keep Review card" }).fill("5");
  await dialog.getByRole("spinbutton", { name: "Retest Review card" }).fill("3");
  await dialog.getByRole("spinbutton", { name: "Scrap Review card" }).fill("2");
  await expect(dialog.getByRole("row", { name: /Review card/ })).toContainText("0"); // still to return
  await dialog.getByRole("button", { name: "Save review" }).click();
  await expect(dialog.getByText(/Write the review note/).first()).toBeVisible();
  await dialog.getByRole("textbox", { name: "Review note" }).fill("Edge damage only, usable for inner cartons");
  // The supplier takes ₹20 off the 5 kept: a debit note of its own, the return goes on as before (owner 2027-01-01)
  await dialog.getByRole("spinbutton", { name: /discount.*Review card/i }).fill("20");
  await dialog.getByRole("button", { name: "Save review" }).click();
  await expect(dialog).toBeHidden();
  await expect(page.getByText("supplier discount ₹20").first()).toBeVisible();
  expect((await api.get(`/inventory/purchase-return/${prId}`)).discountNotes).toHaveLength(1);
  await expect(notice).toContainText("sent to retest");
  const row = page.getByRole("row", { name: /Review card/ }).first();
  await expect(row).toContainText("5 Kg");   // kept
  await expect(row).toContainText("3 Kg");   // in retest
  await expect(row).toContainText("2 Kg");   // scrapped
  await expect(page.getByRole("button", { name: "Send to supplier…" })).toHaveCount(0); // not while the retest is open
  expect(await api.stock("Review card")).toMatchObject({ quantity: 45 });

  // Quality Check → Retest view → the GRN → 2 passed, 1 failed
  await page.goto("/admin/inventory/quality-check");
  await page.getByRole("button", { name: /^Retest/ }).last().click();
  await page.getByRole("row").filter({ hasText: grnNumber }).getByRole("button", { name: grnNumber }).click();
  await expect(notice).toContainText("retest");
  await page.getByRole("spinbutton", { name: "Passed Review card" }).fill("2");
  await page.getByRole("button", { name: "Record retest result" }).click();
  await expect(notice).toContainText("After QC");
  expect(await api.stock("Review card")).toMatchObject({ quantity: 47 });
  const pr = await api.get(`/inventory/purchase-return/${prId}`);
  expect(pr.items[0]).toMatchObject({ returnQty: 1, keptQty: 7, retestQty: 0, scrappedQty: 2 });

  // QC page: the QC result as recorded, and under the line what followed; the story below (user request 2026-10-25)
  await page.goto(`/admin/inventory/quality-check/${grnId}`);
  const qcLine = page.getByRole("row", { name: /Review card/ }).first();
  await expect(qcLine).toContainText("10 Kg");
  await expect(qcLine).toContainText("40 Kg");
  await expect(qcLine).toContainText("Partly rejected");
  const afterLine = page.getByTestId("after-qc-line-0");
  await expect(afterLine).toContainText("2 Kg passed retest (in stock) · 5 Kg kept, use as is (in stock) · 2 Kg scrapped · 1 Kg to be returned");
  await expect(afterLine).toContainText("In stock from this receipt: 47 of 50 Kg");
  await expect(notice).toContainText("In stock from this receipt: 47 of 50 Kg");
  const events = page.getByTestId("after-qc-events");
  await expect(events).toContainText("QC: 40 Kg accepted, 10 Kg rejected (physical damage) of Review card");
  await expect(events).toContainText("Retest passed: 2 Kg Review card moved from quarantine into stock");
  await expect(events).toContainText("Retest failed: 1 Kg Review card to be returned to the supplier");
  // GRN page: the same line and story
  await page.goto(`/admin/inventory/grn/${grnId}`);
  await expect(notice).toContainText("In stock from this receipt: 47 of 50 Kg");
  await expect(page.getByTestId("after-qc-line-0")).toContainText("47 of 50 Kg");
  await expect(page.getByTestId("after-qc-events")).toContainText("Retest passed");

  // The return: 1 left to send back; the review history lists every step
  await page.goto(`/admin/inventory/purchase-return/${prId}`);
  await expect(page.getByRole("button", { name: "Send to supplier…" })).toBeVisible();
  await expect(page.getByText("Kept (use as is)").first()).toBeVisible();
  await expect(page.getByText("Passed the retest (kept)")).toBeVisible();
  await expect(page.getByText("Failed the retest (to return)")).toBeVisible();

  // Quarantine: the 1 Kg is held for the return (reviewed there), nothing free to release
  await page.goto("/admin/inventory/quarantine");
  const qRow = page.getByRole("row").filter({ hasText: "Review card" });
  await expect(qRow).toContainText("held for");
  await expect(qRow.getByRole("link", { name: pr.returnNumber })).toBeVisible();
  await expect(qRow.getByRole("button", { name: "Release to stock" })).toHaveCount(0);
});
