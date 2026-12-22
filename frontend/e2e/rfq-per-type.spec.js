/**
 * One RFQ per item type: an approved MR with paper and ink is one row per type on the Vendor RFQ list ("Item type"
 * column), each with its own Create RFQ (the form with that type's lines) and Create PO (the draft PO shown unsaved,
 * that type's lines only, the supplier chosen by the server; created only on Confirm, user decision 2026-10-25).
 */
import { test, expect, rowMenu } from "./fixtures";

const day = (n) => new Date(Date.now() + n * 864e5).toLocaleDateString("en-CA", { timeZone: "Asia/Kolkata" });
const idOf = (d) => d.data?._id || d._id;

test("an MR with paper and ink: one row per item type, each RFQ / PO for that type only", async ({ page, api, apiAs, seed }) => {
  const mr = await api.post("/inventory/material-requisition", {
    origin: "advance_purchase", purpose: { category: "safety_stock", text: "season buffer" }, requestingDepartment: "production", requiredDate: day(10),
    items: [
      { itemType: "paper", itemName: "Typewise kraft 120", paperType: "Kraft", gsm: 120, length: 36, width: 23, quantity: 400, unit: "Kg" },
      { itemType: "ink", itemName: "Typewise varnish", quantity: 15, unit: "Kg" },
    ],
  });
  const mrId = idOf(mr); const mrNumber = mr.data?.requisitionNo || mr.requisitionNo;
  await api.post(`/inventory/material-requisition/${mrId}/submit`);
  await (await apiAs(seed.approver.token)).post(`/inventory/material-requisition/${mrId}/approve`, { comment: "approved for the e2e run" });
  // Approved MRs reach the RFQ page once sent from Inventory › Review (nothing to buy: refused, harmless)
  await (await apiAs(seed.approver.token)).post(`/inventory/material-requisition/${mrId}/send-for-rfq`).catch(() => {});

  await page.goto("/admin/inventory/vendor-rfq?view=waiting");
  const rowsOfMr = page.getByRole("row").filter({ hasText: mrNumber });
  await expect(rowsOfMr).toHaveCount(2, { timeout: 15_000 });
  const inkRow = rowsOfMr.filter({ hasText: "Ink & chemicals" });
  const paperRow = rowsOfMr.filter({ hasText: "Paper" });
  await expect(inkRow.getByText("1 of 1 to buy")).toBeVisible();
  await expect(paperRow.getByText("1 of 1 to buy")).toBeVisible();

  // The ink row's RFQ: the ink line only
  await (await rowMenu(page, inkRow)).getByRole("button", { name: "Create RFQ" }).click();
  await expect(page).toHaveURL(new RegExp(`/vendor-rfq/new\\?mrId=${mrId}&itemType=ink`));
  await expect(page.getByText("Typewise varnish")).toBeVisible({ timeout: 15_000 });
  await expect(page.getByText("Typewise kraft 120")).toHaveCount(0);

  // The paper row's Create PO: the draft shown NOT saved (the supplier the paper was last bought from), paper line only
  const earlier = await api.post("/inventory/purchase-order", {
    supplier: seed.supplier.id, expectedDeliveryDate: day(5), items: [{ itemType: "paper", itemName: "Typewise kraft 120", quantity: 50, unit: "Kg", rate: 61 }],
  });
  // Bought: sent to the supplier (a draft PO is no purchase yet; it gets its number when sent)
  await api.post(`/inventory/purchase-order/${idOf(earlier)}/send-to-vendor`, { sendVia: "manual" });
  await page.goto("/admin/inventory/vendor-rfq?view=waiting");
  const posOfMr = async () => {
    const list = await api.get("/inventory/purchase-order?limit=500");
    const rows = list.data?.data || list.data || list;
    return (Array.isArray(rows) ? rows : []).filter((p) => String(p.materialRequisition?._id || p.materialRequisition) === String(mrId)).length;
  };
  const openPreview = async () => {
    await (await rowMenu(page, page.getByRole("row").filter({ hasText: mrNumber }).filter({ hasText: "Paper" }))).getByRole("button", { name: "Create PO" }).click();
    await expect(page).toHaveURL(new RegExp(`/purchase-order/new-from-mr\\?mr=${mrId}&itemType=paper`), { timeout: 15_000 });
    await expect(page.getByText(/Not saved yet: nothing is created until you click Confirm/)).toBeVisible({ timeout: 15_000 });
    await expect(page.getByText(/Supplier: Shree Paper Mart, last bought from them \(PO-/)).toBeVisible();
    await expect(page.getByText("Typewise kraft 120").first()).toBeVisible();
    await expect(page.getByText("Typewise varnish")).toHaveCount(0);
  };
  // Opened, then Cancel: nothing was created and the row still waits
  await openPreview();
  expect(await posOfMr()).toBe(0);
  await page.getByRole("button", { name: "Cancel", exact: true }).click();
  await expect(page).toHaveURL(/\/vendor-rfq/);
  await expect(page.getByRole("row").filter({ hasText: mrNumber }).filter({ hasText: "Paper" })).toHaveCount(1, { timeout: 15_000 });
  expect(await posOfMr()).toBe(0);
  // Opened again, Confirm: one draft PO, opened
  await openPreview();
  await page.getByRole("button", { name: "Confirm", exact: true }).click();
  await expect(page).toHaveURL(/\/purchase-order\/[0-9a-f]{24}/, { timeout: 15_000 });
  await expect(page.getByText(/Draft PO created/).first()).toBeVisible();
  await expect(page.getByText("Typewise kraft 120").first()).toBeVisible();
  expect(await posOfMr()).toBe(1);
  const poId = page.url().match(/purchase-order\/([0-9a-f]{24})/)[1];
  const po = await api.get(`/inventory/purchase-order/${poId}`);
  const doc = po.data || po;
  expect(doc.poStatus).toBe("draft");
  expect(doc.items.map((i) => [i.itemName, i.quantity, i.rate])).toEqual([["Typewise kraft 120", 400, 61]]);

  // The paper row has left the waiting list (ordered); the ink row is still there
  await page.goto("/admin/inventory/vendor-rfq?view=waiting");
  await expect(page.getByRole("row").filter({ hasText: mrNumber }).filter({ hasText: "Ink" })).toHaveCount(1, { timeout: 15_000 });
  await expect(page.getByRole("row").filter({ hasText: mrNumber }).filter({ hasText: "Paper" })).toHaveCount(0);
});
