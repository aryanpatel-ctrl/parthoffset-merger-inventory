/**
 * Purchase Orders, as the buyer (Bharat) handles them after Send for PO: required fields on send, a delivery date in
 * the past, hold / resume (nothing moves while held), a revision with the old version still viewable, short close,
 * cancel and amend, a supplier renamed after the PO was sent (the PO and its PDF keep the old name), a paper PO line
 * in Ream received into stock in Sheets, and the PO's links to its GRNs.
 */
import {
  test, expect, pillOf, noticeOf, day, idOf, headOf, headBtn, headButtons, currentStep, toast, amountRow, evidence,
  expectActivity, approvedJobCardMr, pdfText, formatMoney,
  reviewToPo,
} from "./support";

test.use({ actionTimeout: 15_000 });

const line = (itemName, quantity = 100, rate = 10) => ({ itemType: "other", itemName, quantity, unit: "Kg", rate });
const supplierOf = async (admin, supplierName, extra = {}) => idOf(await admin.post("/supplier", { supplierName, itemTypes: ["other", "paper"], gstRegistrationType: "unregistered", status: 1, ...extra }));
const draftPo = async (buyer, supplier, items, extra = {}) => idOf(await buyer.post("/inventory/purchase-order", { supplier, expectedDeliveryDate: day(5), items, ...extra }));
/** A PO received and posted (Super Admin receives and passes QC: the receiver rule does not hold for it) */
const receive = async (admin, binId, poId, qty, batch = "B1") => {
  const grn = await admin.post("/inventory/grn", { purchaseOrder: poId, receiptDate: day(0), items: [{ poItemIndex: 0, receivedQty: qty, storageLocation: binId, batchNumber: batch }] });
  await admin.post(`/inventory/grn/${idOf(grn)}/submit-qc`);
  await admin.post(`/inventory/grn/${idOf(grn)}/complete-qc`, { items: [{ itemIndex: 0, acceptedQty: qty, rejectedQty: 0 }] });
  return { grnId: idOf(grn), grnNo: grn.grnNumber };
};

test("Send needs every required field (named in the notice); a delivery date in the past is refused on Save", async ({ team, admin }) => {
  test.info().annotations.push({ type: "proves", description: "A PO never leaves without its transport, and never with a delivery date that has already gone." });
  const buyerApi = await team.api("buyer");
  const supplier = await supplierOf(admin, "Field Check Co");
  const poId = await draftPo(buyerApi, supplier, [line("Field board")]);
  // A new PO gets the default mode of transport (a setting): emptied here to see the check
  await buyerApi.put(`/inventory/purchase-order/${poId}`, { modeOfTransport: "" });
  expect((await buyerApi.get(`/inventory/purchase-order/${poId}`)).modeOfTransport || "").toBe("");
  const page = await team.page("buyer");
  await page.goto(`/admin/inventory/purchase-order/${poId}`);
  await expect(pillOf(page)).toHaveText("Draft");
  await expect(noticeOf(page)).toContainText("Draft PO (no number yet)");
  expect(await headButtons(page)).toEqual(["Edit"]);
  await test.step("Send with Mode of transport empty: listed in the notice, the send dialog does not open; the API says the same", async () => {
    await headBtn(page, "Edit").click();
    await headBtn(page, "Send to supplier…").click();
    await expect(noticeOf(page)).toContainText("To send this PO, complete: Mode of transport");
    await expect(page.getByRole("dialog", { name: /Send the PO to/ })).toHaveCount(0);
    const res = await buyerApi.try.post(`/inventory/purchase-order/${poId}/send-to-vendor`, { sendVia: "manual" });
    expect(res.status).toBe(400);
    expect(res.message).toBe("Fill in first: Mode of transport.");
  });
  await test.step("Expected delivery set to yesterday → Save: refused with 'cannot be in the past'; the saved date is unchanged", async () => {
    const before = (await buyerApi.get(`/inventory/purchase-order/${poId}`)).expectedDeliveryDate;
    await page.getByLabel("Mode of transport").selectOption({ index: 1 });
    const dateInput = page.locator("[data-field='expectedDeliveryDate'] input");
    await dateInput.fill(day(-1));
    await headBtn(page, "Save").click();
    await expect(page.getByText(/Expected delivery date cannot be in the past|cannot be in the past|today or later/).first()).toBeVisible();
    expect((await buyerApi.get(`/inventory/purchase-order/${poId}`)).expectedDeliveryDate).toBe(before);
    const res = await buyerApi.try.put(`/inventory/purchase-order/${poId}`, { expectedDeliveryDate: day(-1) });
    expect(res.status).toBe(400);
    expect(res.message).toBe("Expected delivery date cannot be in the past");
  });
});

test("Hold a sent PO: reason required, only Resume on the page, sending a revision and receiving are refused; Resume brings it back", async ({ team, admin, seed }) => {
  test.info().annotations.push({ type: "proves", description: "A held PO is frozen on screen and on the server (no receipt, no revision) until it is resumed, and the activity says who held it." });
  const buyerApi = await team.api("buyer");
  const bharat = await team.user("buyer");
  const storeApi = await team.api("storekeeper");
  const supplier = await supplierOf(admin, "Hold Paper Co");
  const poId = await draftPo(buyerApi, supplier, [line("Hold board")], { modeOfTransport: "road" });
  await buyerApi.post(`/inventory/purchase-order/${poId}/send-to-vendor`, { sendVia: "manual" });
  const poNo = (await buyerApi.get(`/inventory/purchase-order/${poId}`)).poNumber;
  const page = await team.page("buyer");
  await page.goto(`/admin/inventory/purchase-order/${poId}`);
  await test.step("Edit → Hold… with no reason is refused; with a reason: On hold, only Resume (Edit greyed)", async () => {
    await headBtn(page, "Edit").click();
    await headBtn(page, "Hold…").click();
    const dialog = page.getByRole("alertdialog", { name: `Put ${poNo} on hold?` });
    await dialog.getByRole("button", { name: "Put on hold" }).click();
    await expect(dialog).toContainText("A reason is required");
    await dialog.getByRole("textbox").fill("Client payment pending");
    await dialog.getByRole("button", { name: "Put on hold" }).click();
    await expect(pillOf(page)).toHaveText("On Hold");
    await expect(toast(page, `${poNo} is on hold; the supplier is told not to dispatch it`)).toBeVisible();
    expect(await headButtons(page)).toEqual(["Edit (disabled)", "Resume"]);
    await expectActivity(buyerApi, "po", poId, { name: bharat.name, text: "put this on hold" });
  });
  await test.step("While held: a GRN is refused with the hold reason; a revision may be prepared but not sent", async () => {
    const grn = await storeApi.try.post("/inventory/grn", { purchaseOrder: poId, receiptDate: day(0), items: [{ poItemIndex: 0, receivedQty: 5, storageLocation: seed.bin.id, batchNumber: "H1" }] });
    expect(grn.status).toBe(400);
    expect(grn.message).toBe(`${poNo} is on hold (Client payment pending); goods cannot be received against it until it is resumed.`);
    const rev = await buyerApi.try.post(`/inventory/purchase-order/${poId}/revise`, { reason: "rate agreed lower by phone" });
    expect(rev.status).toBe(200);
    const send = await buyerApi.try.post(`/inventory/purchase-order/${poId}/send-to-vendor`, { sendVia: "manual" });
    expect(send.status).toBe(400);
    expect(send.message).toBe(`${poNo} is on hold (Client payment pending). Resume it before you send it.`);
    await buyerApi.post(`/inventory/purchase-order/${poId}/discard-revision`);
    expect((await buyerApi.get(`/inventory/purchase-order/${poId}`)).poStatus).toBe("sent_to_vendor");
    await page.reload();
    await expect(pillOf(page)).toHaveText("On Hold");
  });
  await test.step("Resume: Sent to supplier again, receipts allowed", async () => {
    await headBtn(page, "Resume").click();
    await expect(pillOf(page)).toHaveText("To Receive");
    await expect(toast(page, `${poNo} is resumed; the supplier is told to go ahead`)).toBeVisible();
    const po = await buyerApi.get(`/inventory/purchase-order/${poId}`);
    expect(po.hold?.active || false).toBe(false);
    const grn = await storeApi.try.post("/inventory/grn", { purchaseOrder: poId, receiptDate: day(0), items: [{ poItemIndex: 0, receivedQty: 5, storageLocation: seed.bin.id, batchNumber: "H1" }] });
    expect(grn.status).toBe(201);
  });
});

test("fixed: holding a draft PO (no number yet) says 'undefined is on hold'", async ({ team, admin }) => {
  test.info().annotations.push({ type: "bug", description: "main:backend/modules/inventory/controllers/purchaseOrder.controller.js:189 and :198 build the message from po.poNumber, which a draft PO does not have; the PO page shows that message in its toast." });
  const buyerApi = await team.api("buyer");
  const supplier = await supplierOf(admin, "Draft Hold Co");
  const poId = await draftPo(buyerApi, supplier, [line("Draft hold board")]);
  const page = await team.page("buyer");
  await page.goto(`/admin/inventory/purchase-order/${poId}`);
  await headBtn(page, "Edit").click();
  await headBtn(page, "Hold…").click();
  const dialog = page.getByRole("alertdialog", { name: "Put Draft PO on hold?" });
  await dialog.getByRole("textbox").fill("Client payment pending");
  await dialog.getByRole("button", { name: "Put on hold" }).click();
  await expect(pillOf(page)).toHaveText("On Hold");
  const shown = toast(page, "on hold");
  await expect(shown).toBeVisible();
  await evidence(page, "bug-draft-hold-toast");
  await expect(shown, "the toast names the PO, never 'undefined'").not.toContainText("undefined");
  const res = await buyerApi.try.post(`/inventory/purchase-order/${poId}/resume`, {});
  expect(res.message, "the API message names the PO").not.toContain("undefined");
});

test("Revise a sent PO: a new version on the Draft PO step; once sent, 'View' on the Original shows the old rate and total (as sent)", async ({ team, admin }) => {
  test.info().annotations.push({ type: "proves", description: "A revision never rewrites history: the version the supplier had stays viewable with its own figures (point in time)." });
  const buyerApi = await team.api("buyer");
  const supplier = await supplierOf(admin, "Revision Board Co");
  const poId = await draftPo(buyerApi, supplier, [line("Revised board", 10, 100)], { modeOfTransport: "road" });
  await buyerApi.post(`/inventory/purchase-order/${poId}/send-to-vendor`, { sendVia: "manual" });
  const poNo = (await buyerApi.get(`/inventory/purchase-order/${poId}`)).poNumber;
  const page = await team.page("buyer");
  await page.goto(`/admin/inventory/purchase-order/${poId}`);
  await test.step("Edit → Revise… (reason of 10+ characters) → revision 1 opens on Draft PO in edit mode", async () => {
    await headBtn(page, "Edit").click();
    await headBtn(page, "Revise…").click();
    const dialog = page.getByRole("alertdialog", { name: `Revise ${poNo}` });
    await dialog.getByRole("textbox").fill("rate");
    await dialog.getByRole("button", { name: "Open revision" }).click();
    await expect(dialog).toContainText("Reason must be at least 10 characters");
    await dialog.getByRole("textbox").fill("Rate agreed lower by phone");
    await dialog.getByRole("button", { name: "Open revision" }).click();
    await expect(dialog).toBeHidden();
    await expect(currentStep(page)).toHaveAccessibleName("View Draft PO");
    expect(await buyerApi.get(`/inventory/purchase-order/${poId}`)).toMatchObject({ poStatus: "draft", revision: 1 });
  });
  await test.step("Rate ₹100 → ₹90, Save, Send: the PO is ₹900 now", async () => {
    await page.locator("#po-items tbody tr").first().getByLabel("Rate").fill("90");
    await headBtn(page, "Save").click();
    await expect(page.getByText("The draft PO is saved").first()).toBeVisible();
    await headBtn(page, "Send to supplier…").click();
    // A revision keeps its number: the dialog is titled with it
    await page.getByRole("dialog", { name: `Send ${poNo} to Revision Board Co` }).getByRole("button", { name: "Mark as sent" }).click();
    await expect(pillOf(page)).toHaveText("To Receive");
    const po = await buyerApi.get(`/inventory/purchase-order/${poId}`);
    expect(po).toMatchObject({ poNumber: poNo, revision: 1, totalAmount: 900 });
    expect(po.items[0].rate).toBe(90);
  });
  await test.step("Versions: Original ₹1,000 (replaced: the reason) and Revision 1 ₹900 (current); View shows the original as sent", async () => {
    const versions = page.getByText("VERSIONS").locator("xpath=following-sibling::div[1]");
    await expect(versions.getByRole("row", { name: /^Original/ })).toContainText("₹1,000.00");
    await expect(versions.getByRole("row", { name: /^Original/ })).toContainText("Rate agreed lower by phone");
    await expect(versions.getByRole("row", { name: /Revision 1 \(current\)/ })).toContainText("₹900.00");
    await page.getByTestId("po-view-version-0").click();
    const view = page.getByRole("dialog", { name: `${poNo} · Original order (as sent)` });
    await expect(view.getByRole("row", { name: /Revised board/ })).toContainText("₹100.00");
    await expect(view.getByRole("row", { name: /Revised board/ })).toContainText("₹1,000.00");
    await expect(view).toContainText("Revision Board Co");
    await view.getByText("Close", { exact: true }).click();
    await expect(view).toBeHidden();
  });
});

test("Short close: partly received 60 of 100, the other 40 closed with a reason → Received, nothing pending", async ({ team, admin, seed }) => {
  test.info().annotations.push({ type: "proves", description: "When the supplier cannot send the rest, the buyer closes it short with a reason; the PO completes and the open quantity is no longer expected." });
  const buyerApi = await team.api("buyer");
  const supplier = await supplierOf(admin, "Short Close Co");
  const poId = await draftPo(buyerApi, supplier, [line("Short board", 100, 10)], { modeOfTransport: "road" });
  await buyerApi.post(`/inventory/purchase-order/${poId}/send-to-vendor`, { sendVia: "manual" });
  const poNo = (await buyerApi.get(`/inventory/purchase-order/${poId}`)).poNumber;
  await receive(admin, seed.bin.id, poId, 60);
  const page = await team.page("buyer");
  await page.goto(`/admin/inventory/purchase-order/${poId}`);
  await expect(pillOf(page)).toHaveText("To Receive");
  await expect(noticeOf(page)).toContainText("40 still to come");
  await headBtn(page, "Edit").click();
  await headBtn(page, "Close short…").click();
  const dialog = page.getByRole("dialog", { name: `Short close ${poNo}` });
  await expect(dialog.getByRole("row", { name: /Short board/ })).toContainText("100 Kg");
  await expect(dialog.getByRole("row", { name: /Short board/ })).toContainText("60");
  await dialog.getByRole("row", { name: /Short board/ }).getByRole("spinbutton").fill("40");
  await dialog.getByRole("button", { name: "Short close" }).click();
  await expect(dialog).toBeVisible();
  await dialog.getByPlaceholder("Reason (e.g. supplier discontinued the item)").fill("Supplier discontinued the board");
  await dialog.getByRole("button", { name: "Short close" }).click();
  await expect(dialog).toBeHidden();
  const po = await buyerApi.get(`/inventory/purchase-order/${poId}`);
  expect(po.items[0]).toMatchObject({ receivedQty: 60, shortClosedQty: 40, pendingQty: 0 });
  expect(["received", "closed"]).toContain(po.poStatus);
  await expect(pillOf(page)).toHaveText(/^(Completed|Closed)$/);
});

test("Cancel a sent PO from the PO list (reason needed) → Cancelled on its page; Amend makes PO-…-1 as a draft linked back", async ({ team, admin }) => {
  test.info().annotations.push({ type: "proves", description: "A sent PO is cancelled only with a reason and corrected by an amendment that keeps the link to the original." });
  const buyerApi = await team.api("buyer");
  const bharat = await team.user("buyer");
  const supplier = await supplierOf(admin, "Cancel Amend Co");
  const poId = await draftPo(buyerApi, supplier, [line("Amend board")], { modeOfTransport: "road" });
  await buyerApi.post(`/inventory/purchase-order/${poId}/send-to-vendor`, { sendVia: "manual" });
  const poNo = (await buyerApi.get(`/inventory/purchase-order/${poId}`)).poNumber;
  const page = await team.page("buyer");
  await page.goto("/admin/inventory/purchase-order?view=all"); // every status (a bare URL opens the first filter)
  await page.getByRole("row").filter({ hasText: poNo }).getByRole("button", { name: "Actions" }).click(); // the row's ⋮ menu
  await page.locator(".chakra-popover__content:visible").getByRole("button", { name: "Cancel PO" }).click();
  const cancel = page.getByRole("alertdialog", { name: new RegExp(`Cancel ${poNo}`) });
  await cancel.getByRole("button", { name: "Cancel PO" }).click();
  await expect(cancel).toBeVisible();
  await cancel.getByRole("textbox").fill("Client cancelled the job");
  await cancel.getByRole("button", { name: "Cancel PO" }).click();
  await expect(cancel).toBeHidden();
  expect((await buyerApi.get(`/inventory/purchase-order/${poId}`)).poStatus).toBe("cancelled");
  await expectActivity(buyerApi, "po", poId, { name: bharat.name, text: /Cancelled|cancelled/ });
  await page.goto(`/admin/inventory/purchase-order/${poId}`);
  await expect(pillOf(page)).toHaveText("Cancelled");
  await expect(noticeOf(page)).toContainText("Client cancelled the job");
  await expect(headBtn(page, "Edit")).toBeDisabled();
  await page.goto("/admin/inventory/purchase-order?view=all");
  await page.getByRole("row").filter({ hasText: poNo }).getByRole("button", { name: "Actions" }).click(); // the row's ⋮ menu
  await page.locator(".chakra-popover__content:visible").getByRole("button", { name: "Amend" }).click();
  await expect(page).toHaveURL(/\/inventory\/purchase-order\/[0-9a-f]{24}\?edit=1$/);
  const amended = await buyerApi.get(`/inventory/purchase-order/${new URL(page.url()).pathname.split("/").pop()}`);
  expect(amended).toMatchObject({ poNumber: `${poNo}-1`, poStatus: "draft" });
  expect(String(amended.amendedFrom?._id || amended.amendedFrom)).toBe(poId);
  await expect(page.locator('[data-field="amendedFrom"]')).toContainText(poNo);
});

test("Supplier renamed after the PO was sent: the PO page, the PO list and the PDF keep the name it was sent with", async ({ team, admin }) => {
  test.info().annotations.push({ type: "proves", description: "Point in time: a document keeps the party details it was made with; a later master change never rewrites it (screen and PDF)." });
  const buyerApi = await team.api("buyer");
  const supplier = await supplierOf(admin, "Old Name Papers", { gstRegistrationType: "registered", gstNo: "24AAACO1234O1ZJ", state: { name: "Gujarat" } });
  const poId = await draftPo(buyerApi, supplier, [line("Rename board", 10, 50)], { modeOfTransport: "road" });
  await buyerApi.post(`/inventory/purchase-order/${poId}/send-to-vendor`, { sendVia: "manual" });
  const poNo = (await buyerApi.get(`/inventory/purchase-order/${poId}`)).poNumber;
  await admin.put(`/supplier/${supplier}`, { supplierName: "New Name Papers Pvt Ltd" });
  const page = await team.page("buyer");
  await test.step("PO page: the head and the Draft PO step show 'Old Name Papers'", async () => {
    await page.goto(`/admin/inventory/purchase-order/${poId}`);
    await expect(headOf(page)).toContainText("Old Name Papers");
    await expect(headOf(page)).not.toContainText("New Name");
    await page.getByRole("button", { name: "View Draft PO" }).click();
    await expect(page.locator("[data-field='supplier']")).toContainText("Old Name Papers");
  });
  await test.step("The PDF says 'Old Name Papers' and never the new name", async () => {
    const pdf = await buyerApi.raw(`/inventory/purchase-order/${poId}/pdf`);
    expect(pdf.status).toBe(200);
    const text = await pdfText(pdf.body);
    expect(text).toContain(poNo);
    expect(text).toContain("Old Name Papers");
    expect(text).not.toContain("New Name Papers");
  });
  await test.step("A new PO for the same supplier takes the new name", async () => {
    const fresh = await draftPo(buyerApi, supplier, [line("Rename board 2")], { modeOfTransport: "road" });
    expect((await buyerApi.get(`/inventory/purchase-order/${fresh}`)).supplierSnapshot?.name).toBe("New Name Papers Pvt Ltd");
  });
});

// needs the rebuilt production step (2026-12-24): the Sheets MR is a Job Card's paper
test.skip("Paper PO line in Ream: 2 Ream at ₹4,750 = ₹9,500 on the PO; received 2 Ream → 1,000 Sheets in stock at ₹9.50 a sheet", async ({ team, admin, seed }) => {
  test.info().annotations.push({ type: "proves", description: "Buying in Ream and stocking in Sheets: the PO shows Ream and its money, the receipt converts through the paper master (500 sheets a ream) and the value is unchanged." });
  const p = { requester: await team.api("requester"), approver: await team.api("approver"), buyer: await team.api("buyer") };
  const jc = await seed.seedJobCard({ sheets: 1000 });
  const { mrId, line: paper } = await approvedJobCardMr(p, jc.id);
  const mill = await supplierOf(admin, "Ream Paper Mills");
  const rfq = await p.buyer.post("/inventory/rfq", { materialRequisition: mrId, validUntil: day(5), suppliers: [{ supplier: mill }], items: [{ itemType: "paper", item: paper.item, itemModel: "Paper", itemName: paper.itemName, quantity: 2, unit: "Ream", mrItemIndex: 0 }] });
  const rfqId = idOf(rfq);
  await p.buyer.post(`/inventory/rfq/${rfqId}/send`, { sendVia: "manual" });
  const q = await p.buyer.post(`/inventory/rfq/${rfqId}/quote`, { supplier: mill, validUntil: day(30), items: [{ rfqItemIndex: 0, itemName: paper.itemName, quotedQty: 2, unit: "Ream", rate: 4750 }] });
  // Quotation Review: the buyer sends it, Rekha (reviewer) selects and sends it for PO
  const { poId } = await reviewToPo(p.buyer, await team.api("reviewer"), rfqId, { quoteId: idOf(q.quote || q), selectionReason: "only mill" });
  const page = await team.page("buyer");
  await test.step("Draft PO page: 2 Ream at ₹4,750.00, amount ₹9,500.00; the API line converts to Sheets (factor 500)", async () => {
    await page.goto(`/admin/inventory/purchase-order/${poId}`);
    const row = page.locator("#po-items tbody tr").first();
    await expect(row).toContainText(paper.itemName);
    await expect(row).toContainText("Ream");
    await expect(row).toContainText("₹4,750.00");
    await expect(row).toContainText("₹9,500.00");
    await expect(amountRow(page, "Grand Total")).toContainText(formatMoney(9500));
    const po = await p.buyer.get(`/inventory/purchase-order/${poId}`);
    expect(po.items[0]).toMatchObject({ quantity: 2, unit: "Ream", conversionFactor: 500, stockUom: "Sheets", rate: 4750 });
  });
  await test.step("Sent, received 2 Ream and posted: 1,000 Sheets at ₹9.50 = ₹9,500 in stock", async () => {
    await p.buyer.put(`/inventory/purchase-order/${poId}`, { modeOfTransport: "road" });
    await p.buyer.post(`/inventory/purchase-order/${poId}/send-to-vendor`, { sendVia: "manual" });
    await receive(admin, seed.bin.id, poId, 2, "R1");
    const rows = (await admin.stockRows(paper.itemName)).filter((r) => r.batchNumber === "R1");
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ quantity: 1000, unit: "Sheets", rate: 9.5, value: 9500 });
    await page.reload();
    await expect(pillOf(page)).toHaveText("Completed");
  });
});

test("fixed: the PO page's Connections list its GRN as 'GRN' instead of its number", async ({ team, admin, seed }) => {
  test.info().annotations.push({ type: "bug", description: "main:backend/modules/inventory/services/purchaseOrder.service.js:249-269 (defaultPopulate) does not populate `grns`, so frontend/src/modules/inventory/pages/PurchaseOrderDoc.jsx (Connections: label g.grnNumber || \"GRN\") has only ids and shows \"GRN\"." });
  const buyerApi = await team.api("buyer");
  const supplier = await supplierOf(admin, "Link Name Co");
  const poId = await draftPo(buyerApi, supplier, [line("Link board", 20, 10)], { modeOfTransport: "road" });
  await buyerApi.post(`/inventory/purchase-order/${poId}/send-to-vendor`, { sendVia: "manual" });
  const { grnId } = await receive(admin, seed.bin.id, poId, 20);
  const grnNo = (await admin.get(`/inventory/grn/${grnId}`)).grnNumber;
  const page = await team.page("viewer");
  await page.goto(`/admin/inventory/purchase-order/${poId}`);
  // (the "Goods receipts of this PO" table: no connections box on the PO page, owner 2026-11-16)
  const conn = page.getByRole("table", { name: "Goods receipts of this PO" });
  await expect(conn.getByRole("link", { name: /^GRN/ })).toBeVisible();
  await evidence(page, "bug-po-connections-grn-label");
  await expect(conn.getByRole("link", { name: grnNo }), `the GRN link should read ${grnNo}`).toBeVisible({ timeout: 5000 });
});

test("fixed: sending a revision of a numbered PO says 'The draft gets its PO number now' although it keeps its number", async ({ team, admin }) => {
  test.info().annotations.push({ type: "bug", description: "frontend/src/modules/inventory/components/SendPoDialog.jsx:92-93 shows the sentence for every PO in draft status, also for a revision (po.revision > 0) that already has its PO number." });
  const buyerApi = await team.api("buyer");
  const supplier = await supplierOf(admin, "Revision Wording Co");
  const poId = await draftPo(buyerApi, supplier, [line("Wording board", 10, 100)], { modeOfTransport: "road" });
  await buyerApi.post(`/inventory/purchase-order/${poId}/send-to-vendor`, { sendVia: "manual" });
  const poNo = (await buyerApi.get(`/inventory/purchase-order/${poId}`)).poNumber;
  await buyerApi.post(`/inventory/purchase-order/${poId}/revise`, { reason: "delivery date moved by the supplier" });
  const page = await team.page("buyer");
  await page.goto(`/admin/inventory/purchase-order/${poId}?edit=1`);
  await headBtn(page, "Send to supplier…").click();
  const dialog = page.getByRole("dialog", { name: `Send ${poNo} to Revision Wording Co` });
  await expect(dialog).toBeVisible();
  await evidence(page, "bug-revision-send-dialog");
  await expect(dialog, `${poNo} keeps its number: the dialog must not promise a new one`).not.toContainText("The draft gets its PO number now");
});
