/**
 * Helpers of the break tests (frontend/e2e/break): documents at a given status made through the API by the people
 * whose job it is, and small screen checks (no white screen, horizontal scroll).
 */
import { day, idOf, sentPo, reviewSelect, expect } from "../journey/support";

export const other = (itemName, quantity, unit = "Kg") => ({ itemType: "other", itemName, quantity, unit });
export const advance = (items, extra = {}) => ({
  origin: "advance_purchase", purpose: { category: "safety_stock", text: "break test buffer" }, requestingDepartment: "production",
  requiredDate: day(10), items, ...extra,
});
export const supplierOf = async (admin, supplierName, itemTypes = ["other"]) => idOf(await admin.post("/supplier", { supplierName, itemTypes, gstRegistrationType: "unregistered", status: 1 }));

/** Draft MR by a client */
export const draftMr = async (client, itemName, qty = 10) => idOf(await client.post("/inventory/material-requisition", advance([other(itemName, qty)])));
/** Pending MR */
export const pendingMr = async (client, itemName, qty = 10) => {
  const id = await draftMr(client, itemName, qty);
  await client.post(`/inventory/material-requisition/${id}/submit`);
  return id;
};
/** Approved MR (not yet sent unless send) */
export const approvedMr = async (requester, approver, itemName, qty = 10, { send = false } = {}) => {
  const id = await pendingMr(requester, itemName, qty);
  await approver.post(`/inventory/material-requisition/${id}/approve`, { comment: "approved for the break run" });
  if (send) await approver.post(`/inventory/material-requisition/${id}/send-for-rfq`);
  return id;
};
/** RFQ draft for an approved+sent MR */
export const draftRfq = async (buyer, mrId, itemName, qty, supplierIds) => idOf(await buyer.post("/inventory/rfq", {
  materialRequisition: mrId, validUntil: day(5), suppliers: supplierIds.map((s) => ({ supplier: s })),
  items: [{ itemType: "other", itemName, quantity: qty, unit: "Kg", mrItemIndex: 0 }],
}));
/** RFQ sent with quotes from each supplier (rates in the same order) */
export const quotedRfq = async (buyer, mrId, itemName, qty, supplierIds, rates) => {
  const rfqId = await draftRfq(buyer, mrId, itemName, qty, supplierIds);
  await buyer.post(`/inventory/rfq/${rfqId}/send`, { sendVia: "manual" });
  const quotes = [];
  for (const [i, s] of supplierIds.entries()) {
    if (rates[i] == null) continue;
    const q = await buyer.post(`/inventory/rfq/${rfqId}/quote`, { supplier: s, validUntil: day(30), items: [{ rfqItemIndex: 0, itemName, quotedQty: qty, unit: "Kg", rate: rates[i] }] });
    quotes.push(idOf(q.quote || q));
  }
  return { rfqId, quotes };
};

/** A full chain up to a CS pending review: { mrId, rfqId, quotes, csId, suppliers } */
export const pendingCs = async ({ admin, requester, approver, buyer }, tag, qty = 20) => {
  const A = await supplierOf(admin, `${tag} Alpha Co`);
  const B = await supplierOf(admin, `${tag} Beta Co`);
  const item = `${tag} glue`;
  const mrId = await approvedMr(requester, approver, item, qty, { send: true });
  const { rfqId, quotes } = await quotedRfq(buyer, mrId, item, qty, [A, B], [10, 11]);
  const cs = await buyer.post(`/inventory/rfq/${rfqId}/send-for-review`, {});
  return { mrId, rfqId, quotes, csId: idOf(cs), suppliers: [A, B], item };
};

/** A sent PO received and sent to QC: { poId, poNo, grnId, grnNo } */
export const pendingQcGrn = async ({ admin, store, binId }, itemName, { ordered = 100, received = 60, rate = 10 } = {}) => {
  const supplier = await supplierOf(admin, `${itemName} Supplier`);
  const po = await sentPo(admin, { supplier, items: [{ itemType: "other", itemName, quantity: ordered, unit: "Kg", rate }] });
  const grn = await store.post("/inventory/grn", { purchaseOrder: po.poId, receiptDate: day(0), items: [{ poItemIndex: 0, receivedQty: received, storageLocation: binId, batchNumber: "BRK1" }] });
  await store.post(`/inventory/grn/${idOf(grn)}/submit-qc`);
  return { poId: po.poId, poNo: po.poNumber, grnId: idOf(grn), grnNo: grn.grnNumber, supplier };
};

/** The page is not blank: a heading or a message is visible in the main area and React did not unmount the app */
export const notWhite = async (page) => {
  const len = await page.evaluate(() => (document.querySelector("#root")?.innerText || "").trim().length);
  expect(len, "the app root has content (no white screen)").toBeGreaterThan(50);
};

/** No horizontal page scroll */
export const scrollOverflow = (page) => page.evaluate(() => ({ scrollWidth: document.documentElement.scrollWidth, innerWidth: window.innerWidth }));

export { reviewSelect };
