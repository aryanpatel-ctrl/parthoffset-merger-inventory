/**
 * Vendor RFQ list, the top of the page: three views (All, Waiting to buy, Awaiting quotes), each card opens its
 * view, the buttons count their rows; the list is newest first (an MR approved just now is on top); the search finds
 * an RFQ by its MR number.
 */
import { test, expect } from "./fixtures";

const day = (n) => new Date(Date.now() + n * 864e5).toLocaleDateString("en-CA", { timeZone: "Asia/Kolkata" });
const idOf = (d) => d.data?._id || d._id;

const approvedMr = async (api, apiAs, seed, itemName) => {
  const mr = await api.post("/inventory/material-requisition", {
    origin: "advance_purchase", purpose: { category: "safety_stock", text: "buffer" }, requestingDepartment: "production",
    requiredDate: day(10), items: [{ itemType: "other", itemName, quantity: 10, unit: "Kg" }],
  });
  await api.post(`/inventory/material-requisition/${idOf(mr)}/submit`);
  await (await apiAs(seed.approver.token)).post(`/inventory/material-requisition/${idOf(mr)}/approve`, { comment: "approved for the e2e run" });
  // Approved MRs reach the RFQ page once sent from Inventory › Review (nothing to buy: refused, harmless)
  await (await apiAs(seed.approver.token)).post(`/inventory/material-requisition/${idOf(mr)}/send-for-rfq`).catch(() => {});
  return api.get(`/inventory/material-requisition/${idOf(mr)}`);
};

test("RFQ list: three views, cards open them, newest first, search by MR number", async ({ page, api, apiAs, seed }) => {
  const sentMr = await approvedMr(api, apiAs, seed, "Sent tape");
  const rfq = await api.post("/inventory/rfq", {
    materialRequisition: sentMr._id, validUntil: day(5), suppliers: [{ supplier: seed.supplier.id }],
    items: [{ itemType: "other", itemName: "Sent tape", quantity: 10, unit: "Kg", mrItemIndex: 0 }],
  });
  const rfqNumber = rfq.data?.rfqNumber || rfq.rfqNumber;
  await api.post(`/inventory/rfq/${idOf(rfq)}/send`, { sendVia: "manual" });
  // Approved after the RFQ was made: newest, so first in the list
  const newest = await approvedMr(api, apiAs, seed, "Newest glue");

  await page.goto("/admin/inventory/vendor-rfq");
  const button = (name) => page.getByRole("group", { name: "RFQ status" }).getByRole("button", { name: new RegExp(`^${name}$`) });
  // One button per status after the search bar, each with its count; no "All" button: none chosen = every row
  // (user request 2026-10-23)
  // Quotation Review on (user decision 2026-10-25): the RFQ's views end at "Sent for Quotation Review". The counts are
  // not shown (owner 2026-12-21: tabs as Art Work) but carried on each button
  const views = [["Waiting to buy", 1], ["Draft", 0], ["Awaiting quotes", 1], ["Quotes in", 0], ["Sent for Quotation Review", 0], ["Cancelled", 0]];
  await expect(page.getByRole("group", { name: "RFQ status" }).getByRole("button")).toHaveText(views.map(([name]) => name));
  for (const [name, n] of views) await expect(button(name)).toHaveAttribute("data-count", String(n));
  // From the sidebar the first filter is chosen (user request 2026-10-26); ?view=all shows every row
  await expect(page.getByRole("group", { name: "RFQ status" }).getByRole("button", { pressed: true })).toHaveText(/^Waiting to buy/);
  await page.goto("/admin/inventory/vendor-rfq?view=all");
  await expect(page.getByRole("group", { name: "RFQ status" }).getByRole("button", { pressed: true })).toHaveCount(0);
  // Newest first: the MR approved last is the first row, then the RFQ
  const rows = page.getByRole("row");
  await expect(rows.nth(1)).toContainText(newest.requisitionNo);
  await expect(rows.nth(2)).toContainText(rfqNumber);

  // No analytics cards on top (user decision 2026-10-23): the filters are the buttons
  await expect(page.getByText("Sent, quotes still coming")).toHaveCount(0);
  // Awaiting quotes: only the sent RFQ
  await button("Awaiting quotes").click();
  await expect(page).toHaveURL(/view=awaiting/);
  await expect(page.getByRole("row").filter({ hasText: rfqNumber })).toHaveCount(1);
  await expect(page.getByRole("row").filter({ hasText: "Not created yet" })).toHaveCount(0);
  // Waiting to buy: only the MR still waiting
  await button("Waiting to buy").click();
  await expect(page).toHaveURL(/view=waiting/);
  await expect(page.getByRole("row").filter({ hasText: "Not created yet" })).toHaveCount(1);
  await expect(button("Waiting to buy")).toHaveAttribute("aria-pressed", "true");
  // The chosen button clicked again: back to every row (not the remembered view), also after a reload
  await button("Waiting to buy").click();
  await expect(page).toHaveURL(/view=all/);
  await expect(page.getByRole("row").filter({ hasText: rfqNumber })).toHaveCount(1);
  await page.reload();
  await expect(page.getByRole("group", { name: "RFQ status" }).getByRole("button", { pressed: true })).toHaveCount(0);
  // A status button: only the RFQs in it
  await button("Awaiting quotes").click();
  await expect(page).toHaveURL(/view=awaiting/);
  await expect(page.getByRole("row").filter({ hasText: rfqNumber })).toHaveCount(1);
  await button("Draft").click();
  await expect(page).toHaveURL(/view=draft/);
  await expect(page.getByRole("row").filter({ hasText: rfqNumber })).toHaveCount(0);
  await button("Draft").click();

  // Search by the MR number: the RFQ made for it
  await page.getByPlaceholder("Search").fill(sentMr.requisitionNo);
  await expect(page.getByRole("row").filter({ hasText: rfqNumber })).toHaveCount(1);
});
