/**
 * Split award on the Quotation Review page (the reviewer splits; the buyer sends the RFQ for review first): every wrong quantity is shown where it is typed (more than the supplier quoted, more
 * than the RFQ asks, below 0) plus a list of what to fix; Award split stays off until it is right; a part award says
 * what stays on the MR.
 */
import { test, expect } from "./fixtures";

const day = (n) => new Date(Date.now() + n * 864e5).toLocaleDateString("en-CA", { timeZone: "Asia/Kolkata" });
const idOf = (d) => d.data?._id || d._id;

test("Split award: wrong quantities are shown and refused before saving; a valid split saves", async ({ api, apiAs, pageAs, seed }) => {
  const second = await api.post("/supplier", { supplierName: "Split Board Co", gstRegistrationType: "unregistered", status: 1 });
  const s2 = idOf(second);
  const mr = await api.post("/inventory/material-requisition", { origin: "advance_purchase", purpose: { category: "safety_stock", text: "buffer" }, requestingDepartment: "production", requiredDate: day(10), items: [{ itemType: "other", itemName: "Split board", quantity: 1375, unit: "Kg" }] });
  const mrId = idOf(mr);
  await api.post(`/inventory/material-requisition/${mrId}/submit`);
  await (await apiAs(seed.approver.token)).post(`/inventory/material-requisition/${mrId}/approve`, { comment: "approved for the e2e run" });
  // Approved MRs reach the RFQ page once sent from Inventory › Review (nothing to buy: refused, harmless)
  await (await apiAs(seed.approver.token)).post(`/inventory/material-requisition/${mrId}/send-for-rfq`).catch(() => {});
  const rfq = await api.post("/inventory/rfq", { materialRequisition: mrId, validUntil: day(5), suppliers: [{ supplier: seed.supplier.id }, { supplier: s2 }], items: [{ itemType: "other", itemName: "Split board", quantity: 1375, unit: "Kg", mrItemIndex: 0 }] });
  const rfqId = idOf(rfq);
  await api.post(`/inventory/rfq/${rfqId}/send`, { sendVia: "manual" });
  await api.post(`/inventory/rfq/${rfqId}/quote`, { supplier: seed.supplier.id, validUntil: day(30), items: [{ rfqItemIndex: 0, itemName: "Split board", quotedQty: 1375, unit: "Kg", rate: 16.5 }] });
  await api.post(`/inventory/rfq/${rfqId}/quote`, { supplier: s2, validUntil: day(30), items: [{ rfqItemIndex: 0, itemName: "Split board", quotedQty: 800, unit: "Kg", rate: 15.8 }] });

  // The buyer sends the quotes for review; the reviewer (the approver: not who sent it) splits on the review
  const cs = await api.post(`/inventory/rfq/${rfqId}/send-for-review`, {});
  const page = await pageAs(seed.approver.token);
  await page.goto(`/admin/inventory/quotation-review/${idOf(cs)}`);
  await page.getByRole("button", { name: "Split award" }).click();
  const first = page.getByRole("spinbutton", { name: `Award Split board to ${seed.supplier.name}` });
  const other = page.getByRole("spinbutton", { name: "Award Split board to Split Board Co" });
  const award = page.getByRole("button", { name: "Award split" });

  // More than quoted, and the total more than asked: both shown, Award split off
  await other.fill("900");
  await first.fill("12000");
  await expect(page.getByText("Max 800: quoted only 800")).toBeVisible();
  await expect(page.getByText("Max 1,375: quoted only 1,375")).toBeVisible();
  const problems = page.getByTestId("split-problems");
  await expect(problems).toContainText("Split Board Co quoted only 800");
  await expect(problems).toContainText("awards add up to 12,900, more than the 1,375 asked");
  await expect(page.getByText(/Awarded 12,900 of 1,375: 11,525 too many/)).toBeVisible();
  await expect(award).toBeDisabled();
  // Below 0
  await other.fill("-5");
  await expect(page.getByText("Enter 0 or more", { exact: true })).toBeVisible();
  await expect(award).toBeDisabled();

  // A part award: allowed, says what stays on the MR
  await other.fill("800");
  await first.fill("500");
  await expect(problems).toHaveCount(0);
  await expect(page.getByText(/Awarded 1,300 of 1,375 · 75 stays on the MR/)).toBeVisible();
  // The full split saves
  await first.fill("575");
  await expect(award).toBeEnabled();
  await award.click();
  const dialog = page.getByRole("dialog");
  await dialog.getByRole("textbox").fill("Split Board Co has only 800");
  await dialog.getByRole("button", { name: /Award|Confirm|Select/ }).last().click();
  await expect.poll(async () => (await api.get(`/inventory/rfq/${rfqId}`)).awards?.map((a) => a.quantity).sort((x, y) => x - y)).toEqual([575, 800]);
});
