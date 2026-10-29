/**
 * The supplier's side: the PO link the buyer shares opens without a login and only shows the order (owner decision
 * 2026-10-28: we do not take the supplier's approval of a PO): the order, "please supply by", the PDF, and no
 * Confirm order / Can't accept. The buyer's PO page stays "Sent to supplier".
 */
import { test, expect, pillOf } from "./fixtures";

const day = (n) => new Date(Date.now() + n * 864e5).toLocaleDateString("en-CA", { timeZone: "Asia/Kolkata" });
const idOf = (d) => d.data?._id || d._id;

test("the supplier's PO page shows the order only: nothing to confirm or reject", async ({ page, browser, api, seed }) => {
  const pill = pillOf(page);
  const po = await api.post("/inventory/purchase-order", { supplier: seed.supplier.id, expectedDeliveryDate: day(5), items: [{ itemType: "other", itemName: "Kraft paper", quantity: 100, unit: "Kg", rate: 10 }] });
  const poId = idOf(po);
  await api.post(`/inventory/purchase-order/${poId}/submit`);
  await api.post(`/inventory/purchase-order/${poId}/send-to-vendor`, { sendVia: "manual" });
  const poNumber = (await api.get(`/inventory/purchase-order/${poId}`)).poNumber; // given on submit (a draft has none)
  const link = await api.get(`/inventory/purchase-order/${poId}/supplier-link`);
  const portalPath = link.url.replace(/^https?:\/\/[^/]+/, "");

  // The supplier, in a browser of its own, not signed in
  const supplierContext = await browser.newContext();
  const supplier = await supplierContext.newPage();
  await supplier.goto(`http://localhost:${Number(process.env.PW_API_PORT || 4104)}${portalPath}`);
  await expect(supplier.getByText(`Purchase Order ${poNumber}`)).toBeVisible();
  await expect(supplier.getByRole("row", { name: /Kraft paper.*100.*Kg/ })).toBeVisible();
  await expect(supplier.getByText(/Please supply as per this order by/)).toBeVisible();
  await expect(supplier.getByRole("link", { name: /Download PDF/ })).toBeVisible();
  await expect(supplier.getByRole("button", { name: "Confirm order" })).toHaveCount(0);
  await expect(supplier.getByRole("button", { name: "Can't accept" })).toHaveCount(0);

  // The buyer's page: sent, nothing waited for
  await page.goto(`/admin/inventory/purchase-order/${poId}`);
  await expect(pill).toHaveText("Sent to supplier");
  expect((await api.get(`/inventory/purchase-order/${poId}`)).poStatus).toBe("sent_to_vendor");
  await supplierContext.close();
});
