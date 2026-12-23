/**
 * Quality Check is its own sidebar entry: the GRN page records the receipt and sends it there; Quality Check lists
 * every GRN waiting for inspection, takes accepted / rejected per line, resets a wrong result and posts to stock. Every
 * receipt is inspected (the platform's owner rule): no Skip QC. The same GRN actions as before, now in one place.
 */
import { test, expect, pillOf, noticeOf } from "./fixtures";

const day = (n) => new Date(Date.now() + n * 864e5).toLocaleDateString("en-CA", { timeZone: "Asia/Kolkata" });
const idOf = (d) => d.data?._id || d._id;
const numberOf = (d) => d.data?.grnNumber || d.grnNumber;

const sentPo = async (api, seed, itemName) => {
  const po = await api.post("/inventory/purchase-order", { supplier: seed.supplier.id, expectedDeliveryDate: day(5), items: [{ itemType: "other", itemName, quantity: 100, unit: "Kg", rate: 10 }] });
  await api.post(`/inventory/purchase-order/${idOf(po)}/submit`);
  await api.post(`/inventory/purchase-order/${idOf(po)}/send-to-vendor`, { sendVia: "manual" });
  return idOf(po);
};

test("Quality Check: listed when sent; a reason is needed for rejects; Complete QC posts to stock at once; the GRN page only links to it", async ({ page, api, seed }) => {
  const poId = await sentPo(api, seed, "QC board");
  const grn = await api.post("/inventory/grn", { purchaseOrder: poId, receiptDate: day(0), items: [{ poItemIndex: 0, receivedQty: 40, storageLocation: seed.bin.id, batchNumber: "Q1" }] });
  const grnId = idOf(grn); const grnNumber = numberOf(grn);
  await api.post(`/inventory/grn/${grnId}/submit-qc`);
  const pill = pillOf(page); const notice = noticeOf(page);

  // The GRN page: no QC / post / skip / reset actions, one way on to Quality Check
  await page.goto(`/admin/inventory/grn/${grnId}`);
  await expect(pill).toHaveText("Pending QC");
  await expect(page.getByRole("button", { name: /Post to stock|Complete QC|Enter QC result/ })).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Open Quality Check" })).toBeVisible();

  // The sidebar list: pending view holds it; a row opens its QC page
  await page.goto("/admin/inventory/quality-check");
  const listRow = page.getByRole("row").filter({ hasText: grnNumber });
  await expect(listRow).toHaveCount(1, { timeout: 15_000 });
  await listRow.getByRole("button", { name: grnNumber }).click();
  await expect(page).toHaveURL(new RegExp(`/inventory/quality-check/${grnId}$`));

  // A rejected quantity needs its reason first
  const line = page.getByRole("row", { name: /QC board/ });
  await line.getByRole("button", { name: "Reject all QC board" }).click();
  await expect(line.getByRole("spinbutton", { name: "Rejected QC board" })).toHaveValue("40");
  await page.getByRole("button", { name: "Complete QC" }).click();
  await expect(page.getByText("Choose the rejection reason for QC board.")).toBeVisible();
  // 5 rejected, 35 accepted: Complete QC posts it in the same click (stock, quarantine, purchase return)
  await line.getByRole("spinbutton", { name: "Rejected QC board" }).fill("5");
  await line.getByRole("combobox", { name: "Rejection reason QC board" }).selectOption("physical_damage");
  await expect(line).toContainText("35");
  await page.getByRole("button", { name: "Complete QC" }).click();
  await expect(pill).toHaveText("Posted");
  // The 5 rejected still wait to go back: the notice says only that (ERP deep dive 2026-12-22)
  await expect(notice).toContainText("After QC");
  await expect(page.getByRole("button", { name: /Post to stock|Reset QC/ })).toHaveCount(0);
  const after = await api.get(`/inventory/grn/${grnId}`);
  expect(after).toMatchObject({ grnStatus: "posted", postedToInventory: true });
  expect(after.items[0]).toMatchObject({ acceptedQty: 35, rejectedQty: 5, rejectionReasonCode: "physical_damage" });
  expect(await api.stock("QC board")).toMatchObject({ quantity: 35 });
  await expect(page.getByRole("region", { name: "Connections" }).getByRole("link", { name: /^PR-/ })).toBeVisible();

  // Gone from Pending QC, found under Posted; back to Pending QC with its button (not the remembered view)
  await page.goto("/admin/inventory/quality-check");
  await expect(page.getByRole("row").filter({ hasText: grnNumber })).toHaveCount(0);
  await page.getByRole("button", { name: /^Posted/ }).click();
  await expect(page.getByRole("row").filter({ hasText: grnNumber })).toHaveCount(1, { timeout: 15_000 });
  await page.getByRole("button", { name: /^Pending QC/ }).last().click();
  await expect(page).toHaveURL(/view=pending/);
  await expect(page.getByRole("row").filter({ hasText: grnNumber })).toHaveCount(0);

  // An old edit link of a sent GRN no longer opens the receipt form: it lands on the GRN page
  await page.goto(`/admin/inventory/grn/edit/${grnId}`);
  await expect(page).toHaveURL(new RegExp(`/inventory/grn/${grnId}$`));
});

test("Quality Check: every receipt is inspected (owner rule on the platform): a receipt marked as needing none waits for its QC, no Skip QC", async ({ page, api, seed }) => {
  const poId = await sentPo(api, seed, "QC tape");
  const grn = await api.post("/inventory/grn", { purchaseOrder: poId, receiptDate: day(0), qualityCheckRequired: false, items: [{ poItemIndex: 0, receivedQty: 25, storageLocation: seed.bin.id, batchNumber: "T1" }] });
  const grnId = idOf(grn);
  await api.post(`/inventory/grn/${grnId}/submit-qc`);
  const pill = pillOf(page);

  await page.goto(`/admin/inventory/quality-check/${grnId}`);
  await expect(pill).toHaveText("Pending QC");
  await expect(page.getByRole("button", { name: "Complete QC" })).toBeVisible();
  await expect(page.getByRole("menuitem", { name: "Skip QC" })).toHaveCount(0);
  // The current app's skip, asked directly, is refused in its words (docs/compat-routes.md: skip QC not needed)
  await expect(api.post(`/inventory/grn/${grnId}/skip-qc`)).rejects.toThrow(/needs a quality check; it cannot be skipped\. Complete the quality check instead\./);
  // Its QC as any receipt's: everything accepted, posted to stock
  await page.getByRole("button", { name: "Complete QC" }).click();
  await expect(pill).toHaveText("Posted");
  expect((await api.get(`/inventory/grn/${grnId}`)).items[0]).toMatchObject({ acceptedQty: 25, rejectedQty: 0 });
});
