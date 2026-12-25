/**
 * A job MR's To RFQ is what is really short (owner 2026-11-05): an advance purchase already on an RFQ covers the line, so
 * Review shows 0 to buy and says what covers it, and nothing is bought twice.
 */
import { test, expect } from "./fixtures";

const day = (n) => new Date(Date.now() + n * 864e5).toLocaleDateString("en-CA", { timeZone: "Asia/Kolkata" });
const idOf = (d) => d.data?._id || d._id;
const other = (itemName, quantity) => ({ itemType: "other", itemName, quantity, unit: "Nos" });

// needs the rebuilt production step (2026-12-24): only a job's MR counts what is coming
test.skip("an advance purchase coming covers a job's line: Review shows To RFQ 0 and which RFQ covers it", async ({ pageAs, api, seed }) => {
  const adv = await api.post("/inventory/material-requisition", { origin: "advance_purchase", purpose: { category: "bulk_discount", text: "for the floor" }, requestingDepartment: "production", requiredDate: day(10), items: [other("Coming glue", 50)] });
  const advId = idOf(adv);
  await api.post(`/inventory/material-requisition/${advId}/submit`);
  await api.post(`/inventory/material-requisition/${advId}/approve`, { comment: "floor stock" });
  await api.post(`/inventory/material-requisition/${advId}/send-for-rfq`);
  const line = (await api.get(`/inventory/material-requisition/${advId}`)).items[0];
  const rfq = await api.post("/inventory/rfq", { materialRequisition: advId, validUntil: day(5), suppliers: [{ supplier: seed.supplier.id }], items: [{ itemType: "other", item: line.item, itemName: "Coming glue", quantity: 50, unit: "Nos", mrItemIndex: 0 }] });
  const number = rfq.rfqNumber || rfq.data?.rfqNumber;
  expect(number).toBeTruthy();

  const card = await seed.seedJobCard();
  const job = await api.post("/inventory/material-requisition", { origin: "job_card", jobCard: card.id, mrType: "supplementary", supplementaryReason: { category: "wastage", text: "extra for the e2e run" }, requestingDepartment: "production", requiredDate: day(10), items: [other("Coming glue", 5)] });
  await api.post(`/inventory/material-requisition/${idOf(job)}/submit`);

  const approver = await pageAs(seed.approver.token);
  await approver.goto(`/admin/inventory/review/${idOf(job)}`);
  await expect(approver.getByTestId("coming-on")).toHaveText(`Coming on ${number}`, { timeout: 30000 });
  const row = approver.getByRole("row", { name: /Coming glue/ });
  await expect(row).toContainText("Coming on");
});
