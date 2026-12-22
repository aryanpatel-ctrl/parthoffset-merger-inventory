/**
 * Connections sit in the right side panel (under the history lines) on every inventory document page, as on the
 * PO / RFQ / MR / Quotation Review pages: no Connections tab. Checked on the GRN, Quality Check, Purchase Return,
 * Debit Note, Material Issue and Stock Adjustment pages, each with the links it had in its old tab.
 */
import { test, expect } from "./fixtures";

const day = (n) => new Date(Date.now() + n * 864e5).toLocaleDateString("en-CA", { timeZone: "Asia/Kolkata" });
const idOf = (d) => d.data?._id || d._id;
const listOf = (r) => (Array.isArray(r) ? r : r.data || []);

const sideOf = (page) => page.getByRole("region", { name: "Connections" });

/** No tab bar (Details is the only tab left), the side panel lists these doctypes and links these documents */
const expectSide = async (page, { headings = [], links = [] }) => {
  await expect(page.getByRole("tab", { name: "Connections" })).toHaveCount(0);
  await expect(page.getByRole("tab")).toHaveCount(0);
  const side = sideOf(page);
  await expect(side).toBeVisible();
  // On the right from the lg width (owner 2026-11-16); narrower, it comes under the content
  const width = page.viewportSize()?.width ?? 1440;
  if (width >= 992) expect((await side.boundingBox()).x).toBeGreaterThan(width / 2);
  for (const h of headings) await expect(side.getByText(h, { exact: true })).toBeVisible();
  for (const l of links) await expect(side.getByRole("link", { name: l })).toBeVisible();
  return side;
};

test("GRN, Quality Check, Purchase Return, Debit Note: Connections in the side panel, no Connections tab", async ({ page, api, seed }) => {
  const item = "Side panel board";
  const po = await api.post("/inventory/purchase-order", { supplier: seed.supplier.id, expectedDeliveryDate: day(5), items: [{ itemType: "other", itemName: item, quantity: 100, unit: "Kg", rate: 10 }] });
  const poId = idOf(po);
  await api.post(`/inventory/purchase-order/${poId}/submit`);
  await api.post(`/inventory/purchase-order/${poId}/send-to-vendor`, { sendVia: "manual" });
  const sentPo = await api.get(`/inventory/purchase-order/${poId}`);
  const gate = await api.post("/inventory/gate-entries", { purchaseOrder: poId, vehicleNumber: "GJ01SP0001", challanNumber: "SP-1", items: [{ poItemId: idOf(sentPo.items[0]), challanQty: 60 }] });
  const gateNumber = gate.gateEntryNumber || gate.data?.gateEntryNumber;
  const grn = await api.post("/inventory/grn", { purchaseOrder: poId, gateEntry: idOf(gate), receiptDate: day(0), items: [{ poItemIndex: 0, receivedQty: 60, storageLocation: seed.bin.id, batchNumber: "SP1" }] });
  const grnId = idOf(grn); const grnNumber = grn.grnNumber || grn.data?.grnNumber;
  await api.post(`/inventory/grn/${grnId}/submit-qc`);

  // Before QC: the GRN's side panel has its sources, nothing followed yet
  await page.goto(`/admin/inventory/grn/${grnId}`);
  let side = await expectSide(page, { headings: ["Purchase Order", "Gate Entry", "Purchase Return", "Stock movements"], links: [sentPo.poNumber, gateNumber] });
  await expect(side).toContainText("None yet");

  // QC: 10 rejected → posted, a purchase return made
  await api.post(`/inventory/grn/${grnId}/complete-qc`, { items: [{ itemIndex: 0, acceptedQty: 50, rejectedQty: 10, rejectionReasonCode: "poor_surface" }] });
  const pr = listOf(await api.get(`/inventory/purchase-return/by-grn/${grnId}`))[0];

  // GRN: Source PO + Gate Entry, Follow-up Purchase Return + Stock movements (the item's stock page)
  await page.reload();
  side = await expectSide(page, { links: [sentPo.poNumber, gateNumber, pr.returnNumber, item] });

  // Quality Check page: the receipt, its PO, the purchase return of the rejected goods (QC content unchanged)
  await page.goto(`/admin/inventory/quality-check/${grnId}`);
  await expectSide(page, { headings: ["Goods Receipt Note", "Purchase Order", "Purchase Return"], links: [grnNumber, sentPo.poNumber, pr.returnNumber] });

  // Purchase Return: source GRN + PO; settlement doctypes listed (none yet)
  await api.post(`/inventory/purchase-return/${pr._id}/send-to-vendor`, { sendVia: "manual" });
  await api.post(`/inventory/purchase-return/${pr._id}/decision`, { type: "debit_note", remarks: "side panel e2e" });
  const decided = await api.get(`/inventory/purchase-return/${pr._id}`);
  const dnId = idOf(decided.debitNote) || decided.debitNote;
  expect(dnId).toBeTruthy();
  const dn = await api.get(`/inventory/debit-note/${dnId}`);
  await page.goto(`/admin/inventory/purchase-return/${pr._id}`);
  await expectSide(page, {
    headings: ["Goods Receipt Note", "Purchase Order", "Debit Note", "Replacement GRNs", "Urgent Requisition", "Stock Adjustment"],
    links: [grnNumber, sentPo.poNumber, dn.debitNoteNumber],
  });

  // Debit Note: its purchase return, GRN and PO, then the re-order that covers the shortage (each doctype once:
  // the side panel has no group names); a link opens that document
  await page.goto(`/admin/inventory/debit-note/${dnId}`);
  side = await expectSide(page, {
    headings: ["Purchase Return", "Goods Receipt Note", "Purchase Order", "Re-order MR", "Re-order RFQ", "Re-order PO", "Re-order GRN"],
    links: [pr.returnNumber, grnNumber, sentPo.poNumber],
  });
  await side.getByRole("link", { name: grnNumber }).click();
  await expect(page).toHaveURL(new RegExp(`/inventory/grn/${grnId}`));

  // Below lg the side panel is hidden: its Connections show under the page, above Activity
  await page.setViewportSize({ width: 900, height: 900 });
  await expectSide(page, { links: [sentPo.poNumber, gateNumber, pr.returnNumber] });
});

test("Material Issue and Stock Adjustment: Connections in the side panel, no Connections tab", async ({ page, api, apiAs, seed }) => {
  const item = "Side panel kraft";
  const stock = await seed.seedStock({ itemName: item, quantity: 60, rate: 10, unit: "Kg", batchNumber: "SK1" });
  const jc = await seed.seedJobCard();
  const mr = await api.post("/inventory/material-requisition", { origin: "job_card", jobCard: jc.id, mrType: "supplementary", supplementaryReason: { category: "wastage", text: "extra for the e2e run" }, requestingDepartment: "production", requiredDate: day(10), items: [{ itemType: "other", itemName: item, quantity: 40, unit: "Kg" }] });
  const mrId = idOf(mr); const mrNumber = mr.requisitionNo || mr.data?.requisitionNo;
  await api.post(`/inventory/material-requisition/${mrId}/submit`);
  await (await apiAs(seed.approver.token)).post(`/inventory/material-requisition/${mrId}/approve`, { comment: "approved for the e2e run" });
  await seed.jobCardStage(jc.id, "submitted"); // Material goes to a job submitted to production (F3)
  const issue = await api.post("/inventory/material-issue", { issueDate: day(0), issuedTo: seed.user.id, materialRequisition: mrId, items: [{ itemType: "other", itemName: item, issuedQty: 30, unit: "Kg", mrItemIndex: 0 }] });
  const issueId = idOf(issue);
  await api.post(`/inventory/material-issue/${issueId}/issue`);

  // Material Issue: Source MR + Job Card, Stock movements (the item's stock page)
  await page.goto(`/admin/inventory/material-issue/${issueId}`);
  await expectSide(page, { headings: ["Material Requisition", "Job Card", "Stock movements"], links: [mrNumber, jc.jobCardNo, item] });

  // Stock Adjustment, not posted: nothing linked yet, the side panel says so
  const adj = await api.post("/inventory/adjustments", { adjustmentType: "correction", reasonCode: "damaged", reasonDescription: "side panel e2e", items: [{ itemType: "other", itemName: item, inventoryStock: stock.id, location: seed.bin.id, batchNumber: "SK1", unit: "Kg", adjustmentQty: -2 }] });
  const adjId = idOf(adj);
  await page.goto(`/admin/inventory/stock-adjustment/${adjId}`);
  const side = await expectSide(page, {});
  await expect(side).toContainText("Nothing is linked to this adjustment yet");

  // Posted: Stock movements links the item's stock page
  await api.post(`/inventory/adjustments/${adjId}/submit`);
  await api.post(`/inventory/adjustments/${adjId}/post`);
  await page.reload();
  await expectSide(page, { headings: ["Stock movements"], links: [item] });
  await sideOf(page).getByRole("link", { name: item }).click();
  await expect(page).toHaveURL(/\/inventory\/stock\/item\/.*tab=movements/);
});
