/**
 * The supplier's own pages (no login): the RFQ quote link and the purchase-return link. What the supplier enters
 * there must land on the buyer's documents, and the money that follows (the debit note) must settle to the rupee.
 */
import { test, expect, pillOf, noticeOf } from "./fixtures";

const day = (n) => new Date(Date.now() + n * 864e5).toLocaleDateString("en-CA", { timeZone: "Asia/Kolkata" });
const idOf = (d) => d.data?._id || d._id;
const PORTAL = `http://localhost:${Number(process.env.PW_API_PORT || 4104)}`;

test("quote link: an over-quantity quote is refused, a correct one reaches the buyer's RFQ", async ({ page, browser, api, apiAs, seed }) => {
  const mr = await api.post("/inventory/material-requisition", { origin: "advance_purchase", purpose: { category: "safety_stock", text: "buffer" }, requestingDepartment: "production", requiredDate: day(10), items: [{ itemType: "other", itemName: "Kraft paper", quantity: 100, unit: "Kg" }] });
  const mrId = idOf(mr);
  await api.post(`/inventory/material-requisition/${mrId}/submit`);
  await (await apiAs(seed.approver.token)).post(`/inventory/material-requisition/${mrId}/approve`, { comment: "approved for the e2e run" });
  // Approved MRs reach the RFQ page once sent from Inventory › Review (nothing to buy: refused, harmless)
  await (await apiAs(seed.approver.token)).post(`/inventory/material-requisition/${mrId}/send-for-rfq`).catch(() => {});
  const rfq = await api.post("/inventory/rfq", { materialRequisition: mrId, validUntil: `${day(5)}T18:29:59.000Z`, suppliers: [{ supplier: seed.supplier.id }], items: [{ itemType: "other", itemName: "Kraft paper", quantity: 100, unit: "Kg", mrItemIndex: 0 }] });
  const rfqId = idOf(rfq);
  await api.post(`/inventory/rfq/${rfqId}/send`, { sendVia: "manual" });
  const entry = (await api.get(`/inventory/rfq/${rfqId}`)).suppliers[0];
  const link = await api.get(`/inventory/rfq/${rfqId}/suppliers/${entry._id}/link`);

  const supplierContext = await browser.newContext();
  const supplier = await supplierContext.newPage();
  await supplier.goto(`${PORTAL}${link.url.replace(/^https?:\/\/[^/]+/, "")}`);
  await expect(supplier.locator("main")).toContainText("Submit Quote from Shree Paper Mart");
  await supplier.getByRole("textbox", { name: "Supplier Ref. No." }).fill("SPM-Q-91");
  await supplier.getByRole("textbox", { name: /Valid Until/ }).fill(day(30));
  const row = supplier.getByRole("row", { name: /Kraft paper/ });
  await row.getByRole("spinbutton", { name: "Rate" }).fill("11");
  // More than asked for: refused, nothing reaches the buyer
  await row.getByRole("spinbutton", { name: "Quote quantity" }).fill("120");
  await supplier.getByRole("button", { name: "Submit Quote" }).click();
  await expect(supplier.locator("main")).toContainText(/more than|cannot quote|only 100|exceed/i);
  expect((await api.get(`/inventory/rfq/${rfqId}`)).suppliers[0].quoteId || null).toBeNull();
  await row.getByRole("spinbutton", { name: "Quote quantity" }).fill("100");
  await supplier.getByRole("button", { name: "Submit Quote" }).first().click();
  // The page asks once more, with the totals
  await expect(supplier.locator("body")).toContainText("Submit this quote?");
  await supplier.getByRole("button", { name: "Submit Quote" }).last().click();
  await expect(supplier.getByRole("button", { name: "Change Quote" })).toBeVisible();     // the page now shows the sent quote

  // The buyer's RFQ page: the quote is in, at the supplier's rate, with its reference
  await page.goto(`/admin/inventory/vendor-rfq/${rfqId}`);
  await expect(pillOf(page)).toHaveText("All quotes in");
  // Step 4 Compare is the current step once a quote is in (no tabs)
  await expect(page.getByRole("row", { name: /Kraft paper.*₹11\.00/ })).toBeVisible();
  const after = await api.get(`/inventory/rfq/${rfqId}`);
  expect(after.rfqStatus).toBe("all_received");
  await supplierContext.close();
});

test("return link: the supplier accepts a debit note; the note is settled in two parts and the return closes", async ({ page, browser, api, seed }) => {
  const notice = noticeOf(page); const pill = pillOf(page);
  const po = await api.post("/inventory/purchase-order", { supplier: seed.supplier.id, expectedDeliveryDate: day(5), items: [{ itemType: "other", itemName: "Kraft paper", quantity: 100, unit: "Kg", rate: 10 }] });
  const poId = idOf(po);
  await api.post(`/inventory/purchase-order/${poId}/submit`);
  await api.post(`/inventory/purchase-order/${poId}/send-to-vendor`, { sendVia: "manual" });
  const grn = await api.post("/inventory/grn", { purchaseOrder: poId, receiptDate: day(0), items: [{ poItemIndex: 0, receivedQty: 60, storageLocation: seed.bin.id, batchNumber: "K1" }] });
  const grnId = idOf(grn);
  await api.post(`/inventory/grn/${grnId}/submit-qc`);
  await api.post(`/inventory/grn/${grnId}/complete-qc`, { items: [{ itemIndex: 0, acceptedQty: 50, rejectedQty: 10, rejectionReasonCode: "poor_surface" }] });
  const returns = await api.get(`/inventory/purchase-return/by-grn/${grnId}`);
  const pr = (Array.isArray(returns) ? returns : returns.data || [])[0];

  // The buyer sends it from the return page (manual: email is not set up here)
  await page.goto(`/admin/inventory/purchase-return/${pr._id}`);
  await page.getByRole("button", { name: "Send to supplier…" }).click();
  const send = page.getByRole("dialog");
  const manual = send.getByText(/myself|manual|outside/i).first();
  if (await manual.count()) await manual.click();
  await send.getByRole("button", { name: /Mark as sent|Send/ }).last().click();
  await expect(pill).toHaveText("Waiting for supplier");
  const link = await api.get(`/inventory/purchase-return/${pr._id}/supplier-link`);

  // The supplier answers on its link
  const supplierContext = await browser.newContext();
  const supplier = await supplierContext.newPage();
  await supplier.goto(`${PORTAL}${link.url.replace(/^https?:\/\/[^/]+/, "")}`);
  await expect(supplier.locator("main")).toContainText(/Rejected quantity\s*10\s*Kg/);
  await supplier.getByRole("combobox", { name: /Your choice/ }).selectOption({ label: "Accept a debit note" });
  await supplier.getByRole("textbox", { name: "Your name" }).fill("Ramesh");
  // Without ticking the amount it is refused; ticked, the button says what will happen ("Accept debit note")
  await supplier.getByRole("button", { name: /Accept debit note/ }).click();
  await expect(supplier.locator("main")).toContainText("Please tick that you accept the debit note amount");
  await supplier.getByRole("checkbox", { name: /I accept the debit note of/ }).check();
  await supplier.getByRole("button", { name: /Accept debit note/ }).click();
  await expect(supplier.locator("main")).toContainText(/Debit note .*for ₹100/);

  // The buyer's return page: debit note raised; the PO stops waiting for the 10
  await page.reload();
  await expect(pill).toHaveText("Debit note raised");
  const poMid = await api.get(`/inventory/purchase-order/${poId}`);
  expect(poMid.items[0]).toMatchObject({ receivedQty: 50, shortClosedQty: 10, pendingQty: 40 });
  await page.getByRole("button", { name: "Open debit note" }).click();
  await expect(page).toHaveURL(/\/inventory\/debit-note\/[0-9a-f]{24}$/);
  const dnId = page.url().split("/").pop();
  const dn = await api.get(`/inventory/debit-note/${dnId}`);
  expect(dn.totalAmount).toBe(100);
  await expect(pill).toHaveText("Accepted");
  await expect(notice).toContainText("₹100");

  // Settled in two parts: more than pending refused in the dialog, then 40, then 60
  const settle = async (amount, against) => {
    await page.getByRole("button", { name: "Record settlement…" }).click();
    const dialog = page.getByRole("alertdialog", { name: /Record a settlement/ });
    await dialog.getByRole("spinbutton").fill(String(amount));
    await dialog.getByRole("textbox", { name: /Settled against/ }).fill(against);
    await dialog.getByRole("button", { name: "Record settlement" }).click();
    return dialog;
  };
  const tooMuch = await settle(150, "Bill 771");
  await expect(tooMuch).toBeVisible();                                   // refused, still open
  await tooMuch.getByRole("button", { name: /Back|Close|Keep/ }).first().click();
  await settle(40, "Bill 771");
  await expect(pill).toHaveText("Partly settled");
  await expect(notice).toContainText(/₹40.*settled.*₹60.*pending/);
  await settle(60, "Bill 802");
  await expect(pill).toHaveText("Settled");
  const done = await api.get(`/inventory/debit-note/${dnId}`);
  expect(done).toMatchObject({ debitNoteStatus: "settled", settledAmount: 100, pendingAmount: 0 });
  expect(done.settlementHistory).toHaveLength(2);

  // Money settled, but the rejected goods are still here: the return stays open until they are sent back
  expect((await api.get(`/inventory/purchase-return/${pr._id}`)).returnStatus).toBe("debit_note_raised");
  await page.goto(`/admin/inventory/purchase-return/${pr._id}`);
  await page.getByRole("button", { name: "Goods dispatched…" }).click();
  const goods = page.getByRole("dialog");
  await goods.getByRole("textbox", { name: "Delivery challan no." }).fill("RET-DC-9");
  await goods.getByRole("button", { name: "Save" }).click();
  await expect(pill).toHaveText("Closed");
  const prAfter = await api.get(`/inventory/purchase-return/${pr._id}`);
  expect(prAfter.returnStatus).toBe("closed");
  // The 10 left quarantine with the goods; the 50 accepted are untouched
  expect(await api.stock("Kraft paper")).toMatchObject({ quantity: 50 });
  const rec = await api.reconcile();
  expect(rec.mismatches || rec.data?.mismatches || []).toEqual([]);
  await supplierContext.close();
});
