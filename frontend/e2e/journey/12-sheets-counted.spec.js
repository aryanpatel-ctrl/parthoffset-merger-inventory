/**
 * Paper bought by the Kg, its sheets counted at receipt (owner 2026-11-03; SAP / D365: catch weight): the GRN form's
 * Sheets counted box (paper lines bought in another unit only) shows what the weight gives; the GRN page shows expected
 * and counted; stock takes the count at the weight's value once QC is done.
 */
import { test, expect, day, idOf, sentPo } from "./support";

test.use({ actionTimeout: 15_000 });

test("Sheets counted: the form shows the sheets the weight gives and the difference; the GRN page shows expected and counted", async ({ team, admin, seed }) => {
  const paper = await admin.post("/paper", { quality: "Count Board", gsm: 300, mill: "ITC", sizeWidth: "23", sizeLength: "36", hsnCode: "4810", status: "1" });
  const supplier = idOf(await admin.post("/supplier", { supplierName: "Weight Paper Mart", itemTypes: ["paper"], gstRegistrationType: "unregistered", status: 1 }));
  // 100 kg of 23 × 36 in, 300 GSM = 624 sheets by the PO's conversion (6.24 a kg)
  const po = await sentPo(admin, { supplier, items: [{ itemType: "paper", item: idOf(paper), itemModel: "Paper", itemName: paper.name, quantity: 100, unit: "Kg", rate: 80 }] });
  const store = await team.page("storekeeper");
  const storeApi = await team.api("storekeeper");

  await test.step("Form: the paper line in Kg has a Sheets counted box; 620 typed → expected 624 (-4, -0.6%)", async () => {
    await store.goto(`/admin/inventory/grn/create?poId=${po.poId}`);
    const box = store.getByRole("spinbutton", { name: /^Sheets counted/ });
    await expect(box).toBeVisible();
    await expect(store.getByText("expected 624", { exact: true })).toBeVisible();
    await box.fill("620");
    await expect(store.getByText("expected 624 (-4, -0.6%)")).toBeVisible();
  });

  await test.step("Saved with the count: the GRN page says expected 624 Sheets, counted 620", async () => {
    const grn = await storeApi.post("/inventory/grn", { purchaseOrder: po.poId, receiptDate: day(0), items: [{ poItemIndex: 0, receivedQty: 100, countedStockQty: 620, storageLocation: seed.bin.id }] });
    expect(grn.items[0]).toMatchObject({ expectedStockQty: 624, countedStockQty: 620, countDifference: -4 });
    await store.goto(`/admin/inventory/grn/${idOf(grn)}`);
    await expect(store.getByText(/Expected 624 Sheets · counted 620 Sheets \(-4\)/)).toBeVisible();
  });
});
