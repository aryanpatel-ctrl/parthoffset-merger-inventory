/**
 * Stock Balance (one row per item) → the item page (lots, movements: the item's whole stock ledger, a cancelled
 * receipt as a reversal); a document's Connections open the item page on its movements.
 */
import { test, expect, noticeOf } from "./fixtures";

const day = (n) => new Date(Date.now() + n * 864e5).toLocaleDateString("en-CA", { timeZone: "Asia/Kolkata" });
const idOf = (d) => d.data?._id || d._id;

test("Stock Balance → item page with its movements, a cancelled receipt; a GRN's Connections open the item page", async ({ page, api, seed }) => {
  const item = "Pages test board";
  const po = await api.post("/inventory/purchase-order", { supplier: seed.supplier.id, expectedDeliveryDate: day(4), items: [{ itemType: "other", itemName: item, quantity: 100, unit: "Kg", rate: 10 }] });
  const poId = idOf(po);
  await api.post(`/inventory/purchase-order/${poId}/submit`);
  await api.post(`/inventory/purchase-order/${poId}/send-to-vendor`, { sendVia: "manual" });
  const receive = async (qty, batch, rejected = 0) => {
    const grn = await api.post("/inventory/grn", { purchaseOrder: poId, receiptDate: day(0), items: [{ poItemIndex: 0, receivedQty: qty, storageLocation: seed.bin.id, batchNumber: batch }] });
    await api.post(`/inventory/grn/${idOf(grn)}/submit-qc`);
    await api.post(`/inventory/grn/${idOf(grn)}/complete-qc`, { items: [{ itemIndex: 0, acceptedQty: qty - rejected, rejectedQty: rejected, ...(rejected ? { rejectionReasonCode: "physical_damage" } : {}) }] });
    return grn;
  };
  const first = await receive(40, "PB1", 5);
  const second = await receive(20, "PB2");
  const secondNo = second.data?.grnNumber || second.grnNumber;
  await api.post(`/inventory/grn/${idOf(second)}/cancel`, { reason: "booked on the wrong PO" });

  // Stock Balance: one row for the item: 35 usable, 40 in all with 5 in quarantine
  await page.goto("/admin/manufacturing/tracking");
  const row = page.getByRole("row").filter({ hasText: item });
  await expect(row).toHaveCount(1, { timeout: 15_000 });
  await expect(row).toContainText("35 Kg");
  await expect(row).toContainText("40 Kg");
  await expect(row).toContainText("5 quarantine");

  // The item page: the usable lot and the quarantine lot; the emptied lot of the cancelled receipt is not listed
  await row.getByRole("button", { name: "Actions" }).click(); // the row's ⋮ menu
  await page.locator(".chakra-popover__content:visible").getByRole("button", { name: "View" }).click();
  await expect(page).toHaveURL(/\/inventory\/stock\/item\//);
  await expect(page.getByRole("heading", { name: item })).toBeVisible();
  await expect(noticeOf(page)).toContainText("35 Kg usable");
  await expect(page.getByRole("row", { name: /PB1.*35 Kg.*Usable/ })).toBeVisible();
  await expect(page.getByRole("row", { name: /5 Kg.*Quarantine/ })).toBeVisible();
  await page.getByRole("tab", { name: /^Movements/ }).click();
  // Every movement: the two receipts in, the 5 to quarantine, the cancelled receipt taken back (−20)
  const reversal = page.getByRole("row", { name: /Cancelled: receipt/ });
  await expect(reversal).toBeVisible();
  await expect(reversal).toContainText(secondNo);
  await expect(reversal).toContainText("−20");
  await expect(page.getByRole("row").filter({ hasText: "cancelled later" })).toHaveCount(1);
  // No separate Stock Ledger any more
  await expect(page.getByRole("button", { name: "Open in Stock Ledger" })).toHaveCount(0);

  // The first GRN's Connections (side panel) → Stock movements → this item's page, on its movements
  await page.goto(`/admin/inventory/grn/${idOf(first)}`);
  // (the details' "Into stock" box links the same item page: the side panel's Connections only)
  await page.getByRole("region", { name: "Connections" }).getByRole("link", { name: item }).click();
  await expect(page).toHaveURL(/\/inventory\/stock\/item\/.*tab=movements/);
  await expect(page.getByRole("row", { name: /Cancelled: receipt/ })).toBeVisible();
});
