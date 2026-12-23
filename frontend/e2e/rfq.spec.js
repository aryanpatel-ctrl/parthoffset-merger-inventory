/**
 * Sourcing through the screens: an approved advance-purchase MR gets an RFQ (draft from the API), the RFQ page
 * sends it, the quote is typed in on the quote modal, Compare sends the quotes for Quotation Review, the reviewer
 * selects the supplier there and Send for PO lands on the PO page with the quoted rate. The MR's figures follow.
 */
import { test, expect, pillOf, noticeOf, reviewAward } from "./fixtures";

const day = (n) => new Date(Date.now() + n * 864e5).toLocaleDateString("en-CA", { timeZone: "Asia/Kolkata" });
const idOf = (d) => d.data?._id || d._id;

test("RFQ page: Draft → Send → Responses → Compare (view mode first, Edit for each step) → Quotation Review → create the PO", async ({ page, api, apiAs, pageAs, seed }) => {
  const notice = noticeOf(page); const pill = pillOf(page);
  const mr = await api.post("/inventory/material-requisition", { origin: "advance_purchase", purpose: { category: "safety_stock", text: "paper buffer" }, requestingDepartment: "production", requiredDate: day(10), items: [{ itemType: "other", itemName: "Kraft paper", quantity: 100, unit: "Kg" }] });
  const mrId = idOf(mr); const mrNumber = mr.data?.requisitionNo || mr.requisitionNo;
  await api.post(`/inventory/material-requisition/${mrId}/submit`);
  await (await apiAs(seed.approver.token)).post(`/inventory/material-requisition/${mrId}/approve`, { comment: "approved for the e2e run" });
  // Approved MRs reach the RFQ page once sent from Inventory › Review (nothing to buy: refused, harmless)
  await (await apiAs(seed.approver.token)).post(`/inventory/material-requisition/${mrId}/send-for-rfq`).catch(() => {});
  const rfq = await api.post("/inventory/rfq", { materialRequisition: mrId, validUntil: day(5), suppliers: [{ supplier: seed.supplier.id }], items: [{ itemType: "other", itemName: "Kraft paper", quantity: 100, unit: "Kg", mrItemIndex: 0 }] });
  const rfqId = idOf(rfq); const rfqNumber = rfq.data?.rfqNumber || rfq.rfqNumber;

  // The Create RFQ form only saves a draft: no Send button there (user decision 2026-10-23)
  await page.goto(`/admin/inventory/vendor-rfq/edit/${rfqId}`);
  await expect(page.getByRole("button", { name: /Save Draft/ })).toBeVisible();
  await expect(page.getByRole("button", { name: /Send to Suppliers/i })).toHaveCount(0);

  // Draft opens on step 2 "Send", view mode: only Edit; no tabs; the MR under Connections in the side panel
  await page.goto(`/admin/inventory/vendor-rfq/${rfqId}`);
  await expect(page.getByRole("heading", { name: rfqNumber })).toBeVisible();
  await expect(pill).toHaveText("Draft");
  await expect(page.getByRole("button", { name: "View Send" })).toHaveAttribute("aria-current", "step");
  await expect(page.getByRole("tab")).toHaveCount(0);
  await expect(page.getByRole("link", { name: mrNumber }).first()).toBeVisible();
  await expect(page.getByRole("button", { name: "Send to suppliers…" })).toHaveCount(0);
  // Step 1 shows what the form saved
  await page.getByRole("button", { name: "View Draft" }).click();
  await expect(page.locator("#rfq-items")).toContainText("Kraft paper");
  await page.getByRole("button", { name: "View Send" }).click();
  await page.getByRole("button", { name: "Edit", exact: true }).click();
  await page.getByRole("button", { name: "Send to suppliers…" }).click();
  const send = page.getByRole("dialog", { name: /Send RFQ/ });
  await expect(send.getByRole("radio", { name: /I will send it myself/ })).toBeChecked();
  await send.getByRole("button", { name: "Mark as sent" }).click();
  await expect(pill).toHaveText("Sent");
  await expect(notice).toContainText(/1 supplier|awaited|Sent/);
  // Step 3 Responses; step 2 keeps who it went to and how
  await expect(page.getByRole("button", { name: "View Responses" })).toHaveAttribute("aria-current", "step");
  await page.getByRole("button", { name: "View Send" }).click();
  await expect(page.getByRole("table", { name: "Sent to" })).toContainText("Sent by the buyer");
  // Edit never vanishes: on a step with nothing left to do it is there, greyed out
  await page.getByRole("button", { name: "View Draft" }).click();
  await expect(page.getByRole("button", { name: "Edit", exact: true })).toBeDisabled();
  await page.getByRole("button", { name: "View Responses" }).click();
  await expect(page.getByRole("button", { name: "Edit", exact: true })).toBeEnabled();

  // The RFQ list: Edit in the sent RFQ's ⋮ menu, which opens its page in edit mode
  await page.goto("/admin/inventory/vendor-rfq?view=all");
  const listRow = page.getByRole("row").filter({ hasText: rfqNumber });
  await listRow.getByRole("button", { name: "Actions" }).click();
  await page.locator(".chakra-popover__content:visible").getByRole("button", { name: "Edit", exact: true }).click();
  await expect(page).toHaveURL(new RegExp(`/inventory/vendor-rfq/${rfqId}`));
  await expect(page.getByRole("button", { name: "Cancel", exact: true })).toBeVisible();
  // Cancel RFQ is only on the RFQ list's row actions, not on the RFQ page (user decision 2026-10-23)
  await expect(page.getByRole("button", { name: "Cancel this RFQ" })).toHaveCount(0);
  await page.getByRole("button", { name: "Cancel", exact: true }).click();

  // The quote comes by phone: typed in on the modal (Edit first)
  await page.getByRole("button", { name: "Edit", exact: true }).click();
  await page.getByRole("button", { name: "Record quote…" }).click();
  const modal = page.getByRole("dialog", { name: /Record Quote from Shree Paper Mart/ });
  await modal.getByRole("textbox", { name: "Supplier Ref. No." }).fill("Q-778");
  await modal.getByRole("textbox", { name: "Valid Until" }).fill(day(30).split("-").reverse().join("/"));   // 30 days on (not before today)
  const line = modal.getByRole("row", { name: /Kraft paper/ });
  await line.getByRole("spinbutton").nth(1).fill("11");          // rate (the first spinbutton is the quoted quantity)
  await expect(line).toContainText(/₹1,100|₹1,298/);   // ₹1,100, or with the modal's default 18% GST
  await modal.getByRole("button", { name: "Save Quote" }).click();
  await expect(modal).toBeHidden();
  await expect(pill).toHaveText("All quotes in");

  // Step 4 Compare (from the first quote): the comparison grid, view-only (Quotation Review on: no Select, no Edit);
  // its one action is Send for Quotation Review
  await expect(page.getByRole("button", { name: "View Compare" })).toHaveAttribute("aria-current", "step");
  await expect(page.getByRole("row", { name: /Kraft paper.*₹11\.00/ })).toBeVisible();
  await expect(page.getByRole("row", { name: /Grand total ₹1,100/ })).toBeVisible();
  await expect(page.getByRole("button", { name: "Select", exact: true })).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Edit", exact: true })).toHaveCount(0);
  await page.getByRole("button", { name: "Send for Quotation Review" }).click();
  await page.getByRole("alertdialog", { name: /for Quotation Review\?/ }).getByRole("button", { name: "Send for Quotation Review" }).click();
  await expect(notice).toContainText("Sent for Quotation Review: CS-");
  const csId = String((await api.get(`/inventory/rfq/${rfqId}`)).quotationReview._id);

  // The reviewer (the approver: not who sent it) selects on the review; not sent for PO yet: Undo selection (reason)
  const reviewer = await pageAs(seed.approver.token);
  const rPill = pillOf(reviewer);
  await reviewer.goto(`/admin/inventory/quotation-review/${csId}`);
  // Two steps like every document page (user decision 2026-10-25): Review is current, Sent for PO not reached
  await expect(reviewer.locator("button[aria-current='step']")).toHaveAccessibleName("View Review");
  await expect(reviewer.getByText("Sent for PO", { exact: true })).toBeVisible();
  await expect(reviewer.getByRole("row", { name: /Grand total ₹1,100/ })).toBeVisible();
  await reviewer.getByRole("button", { name: "Select", exact: true }).click();
  const choose = reviewer.getByRole("dialog", { name: "Select supplier" });
  await expect(choose).toContainText("₹1,100.00");
  await choose.getByRole("textbox", { name: "Reason" }).fill("Only quote, rate within budget");
  await choose.getByRole("button", { name: "Select supplier" }).click();
  await expect(choose).toBeHidden();
  await expect(rPill).toHaveText("Supplier selected");
  // The RFQ's side does not change with the reviewer's choice (user decision 2026-10-25)
  await page.reload();
  await expect(pill).toHaveText("Sent for Quotation Review");
  await expect(notice).toContainText("The reviewer takes it from there");
  await reviewer.getByRole("button", { name: /^Actions for .*'s quotation$/ }).first().click();
  await reviewer.getByRole("menuitem", { name: "Undo selection…" }).click();
  const undo = reviewer.getByRole("alertdialog", { name: "Undo the supplier selection?" });
  await undo.getByRole("textbox").fill("Supplier asked to confirm the rate again");
  await undo.getByRole("button", { name: "Undo selection" }).click();
  await expect(undo).toBeHidden();
  await expect(rPill).toHaveText("Pending review");
  expect((await api.get(`/inventory/rfq/${rfqId}`)).awards).toEqual([]);
  await reviewer.getByRole("button", { name: "Select", exact: true }).click();
  await choose.getByRole("textbox", { name: "Reason" }).fill("Rate confirmed again by phone");
  await choose.getByRole("button", { name: "Select supplier" }).click();
  await expect(choose).toBeHidden();
  await expect(rPill).toHaveText("Supplier selected");
  // A supplier is selected (and the RFQ is in review): no more suppliers can be added (step 2 Edit greyed out)
  await page.getByRole("button", { name: "View Send" }).click();
  await expect(page.getByRole("button", { name: "Edit", exact: true })).toBeDisabled();

  // Send for PO on the review (user decision 2026-10-25): a draft PO without a number, which opens
  await expect(reviewer.getByRole("button", { name: /Create purchase order/ })).toHaveCount(0);
  await reviewer.getByRole("button", { name: "Send for PO" }).click();
  const confirmPo = reviewer.getByRole("alertdialog", { name: "Send for PO?" });
  await expect(confirmPo).toContainText("without a PO number");
  await confirmPo.getByRole("button", { name: "Send for PO" }).click();
  await expect(reviewer).toHaveURL(/\/inventory\/purchase-order\/[0-9a-f]{24}$/, { timeout: 15_000 });
  // The RFQ ends at "Sent for Quotation Review" (user decision 2026-10-25): no PO on it
  await page.goto(`/admin/inventory/vendor-rfq/${rfqId}`);
  await expect(pill).toHaveText("Sent for Quotation Review");
  // Nothing waits on it: no notice; step 5 says where it went (ERP deep dive 2026-12-22)
  await expect(notice).toHaveCount(0);
  await expect(page.locator("#rfq-sent-for-review")).toContainText("Sent to CS-");
  await expect(page.getByRole("button", { name: "View Sent for Quotation Review" })).toBeVisible();
  await expect(page.getByRole("table", { name: "Purchase orders from this RFQ" })).toHaveCount(0);
  // Its right-hand Connections reach the PO made from the review (owner 2026-12-22): a link, not a table
  await expect(page.getByRole("region", { name: "Connections" }).getByRole("link", { name: "Draft PO" })).toBeVisible();
  // The review's step 2 "Sent for PO" (both steps done, shown): the PO it made, its supplier, items, amount and status
  await page.goto(`/admin/inventory/quotation-review/${csId}`);
  await expect(page.getByRole("button", { name: "View Sent for PO" })).toBeVisible();
  const sentTable = page.getByRole("table", { name: "Purchase orders from this review" });
  await expect(sentTable.getByRole("row", { name: /Draft PO/ })).toContainText("Kraft paper: Awarded 100 Kg (ordered 100)"); // awarded (frozen) and ordered (now), 2026-10-24
  await expect(sentTable).toContainText("Draft");
  // (No connections box on the page, owner 2026-11-16: the PO is in this table)
  // The draft opens from the table, named "Draft PO" (no number yet)
  await sentTable.getByRole("link", { name: "Draft PO" }).click();
  await expect(page).toHaveURL(/\/inventory\/purchase-order\/[0-9a-f]{24}$/, { timeout: 15_000 });
  const poId = page.url().split("/").pop();
  expect(reviewer.url().split("/").pop()).toBe(poId);
  await expect(page.getByRole("heading", { name: "Draft PO" })).toBeVisible();
  await expect(pillOf(page)).toHaveText("Draft");
  await expect(page.getByRole("row", { name: /Kraft paper/ })).toContainText("₹11");
  const po = await api.get(`/inventory/purchase-order/${poId}`);
  // (no connections box and no MR / RFQ links on the PO page, owner 2026-11-16: the PO knows its RFQ)
  expect(String(po.linkedRfq?._id || po.linkedRfq)).toBe(rfqId);
  expect(po.poNumber).toBeUndefined();
  // The PO list shows it as "Draft PO"
  await page.goto("/admin/inventory/purchase-order");
  await expect(page.getByRole("row").filter({ hasText: "Draft PO" }).first()).toBeVisible();
  // Sent to the supplier (Edit → Send to supplier…), it gets its number. A required field is empty (Mode of
  // transport): Send stays greyed out and the notice says what to fill (user rule 2026-10-23)
  await page.goto(`/admin/inventory/purchase-order/${poId}`);
  await page.getByRole("button", { name: "Edit", exact: true }).click();
  // Nothing is marked before Send is clicked; then the missing field is listed and the dialog does not open
  await expect(noticeOf(page)).not.toContainText("To send this PO");
  // The draft came with the plant's default mode of transport (road); taken off, Send names it
  await expect(page.getByLabel("Mode of transport")).toHaveValue("road");
  await page.getByLabel("Mode of transport").selectOption({ index: 0 });
  await page.getByRole("button", { name: "Send to supplier…" }).click();
  await expect(noticeOf(page)).toContainText("To send this PO, complete: Mode of transport");
  await expect(page.getByRole("dialog", { name: /Send the PO to/ })).toHaveCount(0);
  // Filled in: Send saves it and opens the send dialog
  await page.getByLabel("Mode of transport").selectOption({ index: 1 });
  await page.getByRole("button", { name: "Send to supplier…" }).click();
  await page.getByRole("dialog", { name: /Send the PO to/ }).getByRole("button", { name: "Mark as sent" }).click();
  await expect(pillOf(page)).toHaveText("To Receive");
  const submitted = await api.get(`/inventory/purchase-order/${poId}`);
  expect(submitted.poNumber).toMatch(/^PO-\d{4}-\d{4}$/);
  await expect(page.getByRole("heading", { name: submitted.poNumber })).toBeVisible();
  // Back on the review, step 2 shows the PO with its number and that it is with the supplier
  await page.goto(`/admin/inventory/quotation-review/${csId}`);
  await expect(page.getByRole("table", { name: "Purchase orders from this review" }).getByRole("row", { name: new RegExp(submitted.poNumber) })).toContainText("Sent to supplier");
  expect(po.items[0]).toMatchObject({ quantity: 100, rate: 11 });
  expect(String(po.linkedRfq?._id || po.linkedRfq)).toBe(rfqId);
  expect((await api.get(`/inventory/rfq/${rfqId}`)).rfqStatus).toBe("po_generated");
  // The MR knows: 100 on order, nothing left to source
  const plan = await api.get(`/inventory/material-requisition/${mrId}/rfq-plan`);
  expect(plan.items[0]).toMatchObject({ onOrder: 100, toRfq: 0 });
  await page.goto(`/admin/inventory/material-requisition/${mrId}`);
  await expect(page.getByRole("heading", { name: mrNumber })).toBeVisible();
  // Its RFQ in its right-hand Connections (owner 2026-12-22)
  await expect(page.getByRole("region", { name: "Connections" }).getByRole("link", { name: rfqNumber })).toBeVisible();
});

test("RFQ page: until a supplier is selected, a missed supplier can be added on step 2 and is sent the RFQ", async ({ page, api, apiAs, seed }) => {
  const mr = await api.post("/inventory/material-requisition", { origin: "advance_purchase", purpose: { category: "safety_stock", text: "paper buffer" }, requestingDepartment: "production", requiredDate: day(10), items: [{ itemType: "other", itemName: "Brown tape", quantity: 20, unit: "Nos" }] });
  const mrId = idOf(mr);
  await api.post(`/inventory/material-requisition/${mrId}/submit`);
  await (await apiAs(seed.approver.token)).post(`/inventory/material-requisition/${mrId}/approve`, { comment: "approved for the e2e run" });
  await (await apiAs(seed.approver.token)).post(`/inventory/material-requisition/${mrId}/send-for-rfq`).catch(() => {});
  const rfq = await api.post("/inventory/rfq", { materialRequisition: mrId, validUntil: day(5), suppliers: [{ supplier: seed.supplier.id }], items: [{ itemType: "other", itemName: "Brown tape", quantity: 20, unit: "Nos", mrItemIndex: 0 }] });
  const rfqId = idOf(rfq);
  await api.post(`/inventory/rfq/${rfqId}/send`, { sendVia: "manual" });
  // The supplier that was missed (the test server seeds only one)
  await api.post("/supplier", { supplierName: "Late Tape Traders", gstRegistrationType: "unregistered", itemTypes: ["other"], status: 1 });

  await page.goto(`/admin/inventory/vendor-rfq/${rfqId}`);
  await page.getByRole("button", { name: "View Send" }).click();
  // View mode: only Edit; in edit mode "Add supplier" sits next to the Sent to list
  await expect(page.getByRole("button", { name: "Add supplier" })).toHaveCount(0);
  await page.getByRole("button", { name: "Edit", exact: true }).click();
  await page.locator("#rfq-send").getByRole("button", { name: "Add supplier" }).click();
  const add = page.getByRole("dialog", { name: /Add supplier to/ });
  await add.getByText("Late Tape Traders").click();
  await add.getByRole("button", { name: "Add supplier", exact: true }).click();
  await expect(add).toBeHidden();
  // Back in view mode; the new supplier is in "Sent to" (marked added later) and waits for its quote
  await expect(page.getByRole("button", { name: "Edit", exact: true })).toBeEnabled();
  const sentTo = page.getByRole("table", { name: "Sent to" });
  await expect(sentTo).toContainText("Late Tape Traders");
  await expect(sentTo.getByRole("row", { name: /Late Tape/ })).toContainText("added later");
  const saved = await api.get(`/inventory/rfq/${rfqId}`);
  expect(saved.suppliers.filter((s) => s.responseStatus === "pending")).toHaveLength(2);
});

test("Quotation Review: the draft PO deleted → the selection is back as it was: Send for PO again, or Undo selection", async ({ page, api, apiAs, pageAs, seed }) => {
  const pill = pillOf(page);
  const approver = await apiAs(seed.approver.token);
  const mr = await api.post("/inventory/material-requisition", { origin: "advance_purchase", purpose: { category: "safety_stock", text: "draft po deleted" }, requestingDepartment: "production", requiredDate: day(10), items: [{ itemType: "other", itemName: "Kraft liner", quantity: 40, unit: "Kg" }] });
  const mrId = idOf(mr);
  await api.post(`/inventory/material-requisition/${mrId}/submit`);
  await approver.post(`/inventory/material-requisition/${mrId}/approve`, { comment: "approved for the e2e run" });
  await approver.post(`/inventory/material-requisition/${mrId}/send-for-rfq`).catch(() => {});
  const rfq = await api.post("/inventory/rfq", { materialRequisition: mrId, validUntil: day(5), suppliers: [{ supplier: seed.supplier.id }], items: [{ itemType: "other", itemName: "Kraft liner", quantity: 40, unit: "Kg", mrItemIndex: 0 }] });
  const rfqId = idOf(rfq);
  await api.post(`/inventory/rfq/${rfqId}/send`, { sendVia: "manual" });
  const q = await api.post(`/inventory/rfq/${rfqId}/quote`, { supplier: seed.supplier.id, validUntil: day(30), items: [{ rfqItemIndex: 0, itemName: "Kraft liner", quotedQty: 40, unit: "Kg", rate: 12 }] });
  const { csId, purchaseOrder: draft } = await reviewAward(api, approver, rfqId, { quoteId: idOf(q.quote || q), selectionReason: "only quote" }, { toPo: true });
  await api.delete(`/inventory/purchase-order/${idOf(draft)}`);

  // The RFQ stays "Sent for Quotation Review" (user decision 2026-10-25); the selection is the review's
  await page.goto(`/admin/inventory/vendor-rfq/${rfqId}`);
  await expect(pill).toHaveText("Sent for Quotation Review");
  // On its Quotation Review (the reviewer): Undo selection is offered again (the draft never reached the supplier)
  const reviewer = await pageAs(seed.approver.token);
  await reviewer.goto(`/admin/inventory/quotation-review/${csId}`);
  await expect(pillOf(reviewer)).toHaveText("Supplier selected");
  // (from the selected supplier's ⋮ menu: no Undo selection… in the head, owner 2026-11-16)
  await reviewer.getByRole("button", { name: /^Actions for .*'s quotation$/ }).first().click();
  await expect(reviewer.getByRole("menuitem", { name: "Undo selection…" })).toBeEnabled();
  await reviewer.keyboard.press("Escape");
  // Send for PO again: a new draft for the same supplier, which opens
  await reviewer.getByRole("button", { name: "Send for PO" }).click();
  await reviewer.getByRole("alertdialog", { name: "Send for PO?" }).getByRole("button", { name: "Send for PO" }).click();
  await expect(reviewer).toHaveURL(/\/inventory\/purchase-order\/[0-9a-f]{24}$/, { timeout: 15_000 });
  await page.reload();
  await expect(pill).toHaveText("Sent for Quotation Review");
  // The review: two steps, both done, its new draft PO on Sent for PO
  await reviewer.goto(`/admin/inventory/quotation-review/${csId}`);
  await expect(reviewer.getByText("Sent for PO (1)")).toBeVisible();
  const after = await api.get(`/inventory/rfq/${rfqId}`);
  expect(after.purchaseOrders.map((p) => p.poStatus)).toEqual(["draft"]);
});
