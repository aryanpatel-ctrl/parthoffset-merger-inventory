/**
 * Batch Trace (gap 2 of the inventory fit-gap, 2026-11-03): from the item page's lot (Trace) to the batch's trace:
 * where it came from (the GRN, its PO, the supplier), where it went (part rejected at QC into its own batch), what is
 * left, its check; the rejected batch opens as made from it; the search by the GRN number finds both batches.
 */
import { test, expect, noticeOf } from "./fixtures";

const day = (n) => new Date(Date.now() + n * 864e5).toLocaleDateString("en-CA", { timeZone: "Asia/Kolkata" });
const idOf = (d) => d.data?._id || d._id;

test("item page → Trace: came from the GRN and PO, 5 rejected at QC into their own batch, 35 left; the rejected batch; the search", async ({ page, api, seed }) => {
  const item = "Trace test board";
  const po = await api.post("/inventory/purchase-order", { supplier: seed.supplier.id, expectedDeliveryDate: day(4), items: [{ itemType: "other", itemName: item, quantity: 100, unit: "Kg", rate: 10 }] });
  const poId = idOf(po);
  await api.post(`/inventory/purchase-order/${poId}/submit`);
  await api.post(`/inventory/purchase-order/${poId}/send-to-vendor`, { sendVia: "manual" });
  const grn = await api.post("/inventory/grn", { purchaseOrder: poId, receiptDate: day(0), items: [{ poItemIndex: 0, receivedQty: 40, storageLocation: seed.bin.id, batchNumber: "TB1" }] });
  await api.post(`/inventory/grn/${idOf(grn)}/submit-qc`);
  await api.post(`/inventory/grn/${idOf(grn)}/complete-qc`, { items: [{ itemIndex: 0, acceptedQty: 35, rejectedQty: 5, rejectionReasonCode: "physical_damage" }] });
  const grnNo = grn.data?.grnNumber || grn.grnNumber;
  const poNo = (await api.get(`/inventory/purchase-order/${poId}`))?.poNumber;

  // The item page: the lot's Trace
  await page.goto("/admin/manufacturing/tracking");
  await page.getByRole("row").filter({ hasText: item }).getByRole("button", { name: "Actions" }).click(); // the row's ⋮ menu
  await page.locator(".chakra-popover__content:visible").getByRole("button", { name: "View" }).click();
  await expect(page.getByRole("heading", { name: item })).toBeVisible({ timeout: 15_000 });
  await page.getByRole("row", { name: /TB1.*35 Kg.*Usable/ }).getByRole("button", { name: "Trace" }).click();
  await expect(page).toHaveURL(/\/inventory\/batch-trace\?/);
  await expect(page.getByRole("heading", { name: "Batch TB1" })).toBeVisible();
  await expect(noticeOf(page)).toContainText("40 Kg came in");
  await expect(noticeOf(page)).toContainText("5 Kg went out");
  await expect(noticeOf(page)).toContainText("35 Kg is left");

  // Came from: the GRN and its PO
  const received = page.getByRole("row").filter({ hasText: "Received" });
  await expect(received).toContainText(grnNo);
  await expect(received).toContainText(poNo);
  await expect(received).toContainText("40 Kg");
  // Went to: rejected at QC into its own batch
  await page.getByRole("tab", { name: /^Went to/ }).click();
  const rejected = page.getByRole("row").filter({ hasText: "Rejected at QC into batch" });
  await expect(rejected).toContainText(`QC-${grnNo}`);
  await expect(rejected).toContainText("5 Kg");
  // Now: 35 usable in the bin, 5 blocked in the rejected batch
  await page.getByRole("tab", { name: /^Now/ }).click();
  await expect(page.getByRole("row").filter({ hasText: "Usable" })).toContainText("35 Kg");
  await expect(page.getByRole("row").filter({ hasText: `QC-${grnNo}` })).toContainText("5 Kg");
  // Batches: both add up
  await page.getByRole("tab", { name: /^Batches/ }).click();
  await expect(page.getByRole("row").filter({ hasText: "adds up" })).toHaveCount(2);

  // The rejected batch opens as made from TB1
  await page.getByRole("link", { name: `QC-${grnNo}` }).first().click();
  await expect(page.getByRole("heading", { name: `Batch QC-${grnNo}` })).toBeVisible();
  await page.getByRole("tab", { name: /^Batches/ }).click();
  await expect(page.getByRole("row").filter({ hasText: "Made from (1 back)" })).toContainText("TB1");

  // The search: the GRN number finds TB1 and the rejected batch
  await page.getByRole("button", { name: "New search" }).click();
  await page.getByLabel("Batch, supplier's batch, GRN or Work Order number").fill(grnNo);
  await page.getByRole("button", { name: "Search", exact: true }).click();
  await expect(page.getByRole("link", { name: "TB1", exact: true })).toBeVisible();
  await expect(page.getByRole("link", { name: `QC-${grnNo}` })).toBeVisible();
});

// needs the rebuilt production step (2026-12-24)
test.skip("backward from a real Job Card: its page opens under the Job Card's number (nothing issued yet)", async ({ page, seed }) => {
  await seed.seedOrderMasters();
  const card = await seed.seedJobCard({ sheets: 1000 });
  await page.goto(`/admin/inventory/batch-trace?job=${card.id}`);
  await expect(page.getByRole("heading", { name: /^Materials of JC-/ })).toBeVisible({ timeout: 15_000 });
  await expect(page.getByText("Nothing was issued to this job's MRs yet.")).toBeVisible();
});
