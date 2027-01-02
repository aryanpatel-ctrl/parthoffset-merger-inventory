/**
 * Paper bought by the Kg, its sheets counted at receipt (owner 2026-11-03; SAP / D365: catch weight): the GRN form's
 * Sheets counted box is all the store fills (owner 2027-01-01: no Kg after the PO); the GRN page shows the sheets; stock
 * takes the count at the weight's value once QC is done.
 */
import { test, expect, approvedMr, day, ddmmyyyy, idOf, sentPo } from "./support";

test.use({ actionTimeout: 15_000 });

test("Sheets counted: a paper bought by the Kg is received by its sheets only, on the form and on the GRN page", async ({ team, admin, seed }) => {
  const paper = await admin.post("/paper", { paperType: ((t) => t?._id ?? t?.id)(await admin.post("/paper-type", { name: "PT Count", status: 1 })), quality: "Count Board", gsm: 300, mill: "ITC", sizeWidth: "23", sizeLength: "36", hsnCode: "4810", status: "1" });
  const supplier = idOf(await admin.post("/supplier", { supplierName: "Weight Paper Mart", itemTypes: ["paper"], gstRegistrationType: "unregistered", status: 1 }));
  // 100 kg of 23 × 36 in, 300 GSM = 624 sheets by the PO's conversion (6.24 a kg)
  const po = await sentPo(admin, { supplier, items: [{ itemType: "paper", item: idOf(paper), itemModel: "Paper", itemName: paper.name, quantity: 100, unit: "Kg", rate: 80 }] });
  const store = await team.page("storekeeper");
  const storeApi = await team.api("storekeeper");

  await test.step("Form: the paper bought in Kg asks only its sheets; nothing is worked out from the weight (owner 2027-01-01)", async () => {
    await store.goto(`/admin/inventory/grn/create?poId=${po.poId}`);
    const box = store.getByRole("spinbutton", { name: /^Sheets counted/ });
    await expect(box).toBeVisible();
    await box.fill("620");
    await expect(store.getByText(/expected 624/i)).toHaveCount(0);
    await expect(store.getByRole("row").filter({ has: box })).not.toContainText(/\bKg\b/);
  });

  await test.step("Saved with the count: the GRN page says 620 Sheets, no Kg and no difference", async () => {
    const grn = await storeApi.post("/inventory/grn", { purchaseOrder: po.poId, receiptDate: day(0), items: [{ poItemIndex: 0, receivedQty: 100, countedStockQty: 620, storageLocation: seed.bin.id }] });
    expect(grn.items[0]).toMatchObject({ countedStockQty: 620 });
    await store.goto(`/admin/inventory/grn/${idOf(grn)}`);
    const line = store.getByRole("row").filter({ hasText: paper.name }).first();
    await expect(line).toContainText("620");
    await expect(line).not.toContainText(/\bKg\b/);
    await expect(store.getByText(/Expected 624/)).toHaveCount(0);
  });
});

test("RFQ: a paper opens in Kg with its sheets beside it, the buyer may ask it in Sheets or Ream; the RFQ page shows both", async ({ team, admin }) => {
  const paper = await admin.post("/paper", { paperType: ((t) => t?._id ?? t?.id)(await admin.post("/paper-type", { name: "PT Kg", status: 1 })), quality: "Kg Board", gsm: 300, mill: "ITC", sizeWidth: "23", sizeLength: "36", hsnCode: "4810", status: "1" });
  await admin.post("/supplier", { supplierName: "Kg Paper Mart", itemTypes: ["paper"], gstRegistrationType: "unregistered", status: 1 });
  const p = { requester: await team.api("requester"), approver: await team.api("approver") };
  // 23 × 36 in, 300 GSM is 6.24 sheets a Kg: 3,000 sheets are about 480.8 Kg
  const { mr } = await approvedMr(p, [{ itemType: "paper", item: idOf(paper), itemModel: "Paper", itemName: paper.name, quantity: 3000, unit: "Sheets" }]);
  const buyer = await team.page("buyer");
  await buyer.goto("/admin/inventory/vendor-rfq?view=waiting");
  const row = buyer.getByRole("row").filter({ hasText: mr.requisitionNo });
  await row.getByRole("button", { name: "Actions" }).click(); // the row's ⋮ menu
  await buyer.locator(".chakra-popover__content:visible").getByRole("button", { name: "Create RFQ" }).click();

  const qty = buyer.getByTestId("rfq-line-quantity");
  const stock = buyer.getByTestId("rfq-line-stock");
  await test.step("Opens in Kg, the sheets beside it", async () => {
    await expect(buyer.getByRole("combobox", { name: "Unit" })).toHaveValue("Kg");
    await expect(stock).toHaveText("= 3,000 Sheets");
    expect(Number(await qty.innerText())).toBeCloseTo(480.8, 0);
  });
  await test.step("Sheets and Ream, and back: the sheets never change", async () => {
    await buyer.getByRole("combobox", { name: "Unit" }).selectOption("Sheets");
    await expect(qty).toHaveText("3000");
    await expect(stock).toHaveCount(0);
    await buyer.getByRole("combobox", { name: "Unit" }).selectOption("Ream");
    await expect(qty).toHaveText("6");
    await expect(stock).toHaveText("= 3,000 Sheets");
    await buyer.getByRole("combobox", { name: "Unit" }).selectOption("Kg");
    await expect(stock).toHaveText("= 3,000 Sheets");
  });
  await test.step("Saved: the RFQ page shows the Kg and the sheets", async () => {
    await buyer.getByRole("row", { name: /Kg Paper Mart/ }).click();
    await buyer.getByPlaceholder("DD/MM/YYYY").first().pressSequentially(ddmmyyyy(5));
    await buyer.getByRole("button", { name: /Save Draft/ }).dblclick();
    await expect(buyer).toHaveURL(/\/inventory\/vendor-rfq\/[0-9a-f]{24}$/, { timeout: 15_000 });
    // It opens on the Send step; the lines are on the Draft step
    await buyer.getByRole("button", { name: /Draft/ }).first().click();
    await expect(buyer.getByTestId("rfq-line-stock")).toHaveText("= 3,000 Sheets", { timeout: 15000 });
  });
});
