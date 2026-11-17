/**
 * A delivery recorded at the gate, received against it, then the receipt cancelled: the gate entry is the
 * delivery's record, so it goes from "at the gate" to "received" with the GRN and back to "at the gate" when the
 * GRN is cancelled (the goods are still there, not received).
 */
import { test, expect, pillOf } from "./fixtures";

const day = (n) => new Date(Date.now() + n * 864e5).toLocaleDateString("en-CA", { timeZone: "Asia/Kolkata" });
const idOf = (d) => d.data?._id || d._id;

test("gate entry form → Make GRN → post → gate entry received → GRN cancelled → gate entry open again", async ({ page, api, seed }) => {
  const po = await api.post("/inventory/purchase-order", { supplier: seed.supplier.id, expectedDeliveryDate: day(5), items: [{ itemType: "other", itemName: "Kraft paper", quantity: 100, unit: "Kg", rate: 10 }] });
  const poId = idOf(po);
  await api.post(`/inventory/purchase-order/${poId}/submit`);
  await api.post(`/inventory/purchase-order/${poId}/send-to-vendor`, { sendVia: "manual" });
  const poNumber = (await api.get(`/inventory/purchase-order/${poId}`)).poNumber; // given on submit (a draft has none)

  // At the gate: the PO's lines are listed; the challan says 60
  await page.goto("/admin/inventory/gate-entry/create");
  await page.getByRole("combobox", { name: "Purchase Order" }).selectOption({ label: `${poNumber} · ${seed.supplier.name}` });
  await page.getByRole("textbox", { name: "Vehicle no." }).fill("GJ01AB1234");
  await page.getByRole("textbox", { name: "Challan no." }).fill("DC-55");
  await page.getByRole("spinbutton", { name: "Packages" }).fill("3");
  await page.getByRole("row", { name: /Kraft paper/ }).getByRole("spinbutton").fill("60");
  await page.getByRole("button", { name: "Record at gate" }).click();
  await expect(page).toHaveURL(/\/inventory\/gate-entry$/);
  const entries = await api.get("/inventory/gate-entries", { limit: 10 });
  const gate = (entries.data || entries).find((g) => String(g.purchaseOrder?._id || g.purchaseOrder) === poId);
  expect(gate).toMatchObject({ entryStatus: "open", vehicleNumber: "GJ01AB1234", challanNumber: "DC-55" });

  // Make GRN from the gate entry: the GRN form opens on the PO with this entry and its challan applied
  await page.goto(`/admin/inventory/gate-entry/edit/${gate._id}`);
  await page.getByRole("button", { name: "Make GRN" }).click();
  await expect(page).toHaveURL(/\/inventory\/grn\/new\?/);
  await expect(page.getByRole("alert").first()).toContainText(poNumber);
  await expect(page.getByRole("textbox", { name: "Challan Number" })).toHaveValue("DC-55");
  const row = page.getByRole("row", { name: /Kraft paper/ });
  await expect(row.getByRole("spinbutton").first()).toHaveValue("60");           // challan quantity from the gate
  await row.getByRole("spinbutton").nth(1).fill("60");
  await row.getByRole("textbox", { name: /^Batch/ }).fill("K1");
  await row.getByRole("button", { name: "Select location" }).click();
  await page.getByRole("menuitem", { name: seed.bin.name }).click();
  // The form saves the draft; it is sent to Quality Check from its page (owner 2026-11-16: no Send to QC on the form)
  await page.getByRole("button", { name: "Save Draft" }).click();
  await expect(page).toHaveURL(/\/inventory\/grn\/[0-9a-f]{24}$/);
  await page.getByRole("button", { name: "Send to QC" }).click();
  await expect(page.getByRole("button", { name: "Open Quality Check" })).toBeVisible({ timeout: 15_000 });
  const grnId = page.url().split("/").pop();
  expect(String((await api.get(`/inventory/grn/${grnId}`)).gateEntry?._id || (await api.get(`/inventory/grn/${grnId}`)).gateEntry)).toBe(String(gate._id));

  // QC passes everything, which posts it to stock; the gate entry is now received
  await api.post(`/inventory/grn/${grnId}/complete-qc`, { items: [{ itemIndex: 0, acceptedQty: 60 }] });
  await page.goto(`/admin/inventory/grn/${grnId}`);
  await expect(pillOf(page)).toHaveText("Posted");
  expect((await api.get(`/inventory/gate-entries/${gate._id}`)).entryStatus).toBe("received");
  // Connections sit in the side panel (no Connections tab)
  await expect(page.getByRole("region", { name: "Connections" }).getByRole("link", { name: gate.gateEntryNumber })).toBeVisible();

  // The GRN is cancelled: the delivery is at the gate again, stock back to nothing
  await page.getByRole("button", { name: "Actions" }).click();
  await page.getByRole("menuitem", { name: "Cancel…" }).click();
  const dialog = page.getByRole("alertdialog");
  await dialog.getByRole("textbox").fill("Booked against the wrong PO line");
  await dialog.getByRole("button", { name: /Cancel (GRN|document)/ }).click();
  await expect(pillOf(page)).toHaveText("Cancelled");
  expect((await api.get(`/inventory/gate-entries/${gate._id}`)).entryStatus).toBe("open");
  const stock = await api.stock("Kraft paper");
  expect(stock ? stock.quantity : 0).toBe(0);
  expect((await api.reconcile()).mismatches || []).toEqual([]);
});
