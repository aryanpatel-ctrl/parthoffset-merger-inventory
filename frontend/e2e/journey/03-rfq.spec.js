/**
 * Vendor RFQ and quotes, as the buyer (Bharat) works them: what an RFQ may ask for, an RFQ per item type, a
 * supplier added after sending and one withdrawn, quotes that are too big or free, an expired quote, a split award,
 * undoing a selection, a released RFQ, two "Send for PO" at once, and an RFQ in Ream for an MR in Sheets. With
 * Quotation Review on (the default) the buyer sends the compared quotes for review and Rekha (reviewer) selects,
 * splits, undoes and sends for PO on the review.
 */
import {
  test, expect, pillOf, noticeOf, day, ddmmyyyy, idOf, headBtn, currentStep, toast, expectActivity,
  approvedMr, approvedJobCardMr, quotedRfq, formatMoney, formatNumber, reviewToPo,
} from "./support";

test.use({ actionTimeout: 15_000 });

const other = (itemName, quantity, unit = "Kg") => ({ itemType: "other", itemName, quantity, unit });
const mkSuppliers = async (admin, names, itemTypes = ["other"]) => {
  const out = [];
  for (const supplierName of names) out.push({ id: idOf(await admin.post("/supplier", { supplierName, itemTypes, gstRegistrationType: "unregistered", status: 1 })), name: supplierName });
  return out;
};
const people = async (team) => ({ requester: await team.api("requester"), approver: await team.api("approver"), buyer: await team.api("buyer"), reviewer: await team.api("reviewer") });
/** The buyer sends the RFQ for Quotation Review: the CS id */
const sendForReview = async (p, rfqId) => idOf(await p.buyer.post(`/inventory/rfq/${rfqId}/send-for-review`, {}));

test("An RFQ asks only what is left to RFQ, and only the MR's own lines: the form shows what is left, the API refuses the rest", async ({ team, admin }) => {
  test.info().annotations.push({ type: "proves", description: "Nothing can be put to suppliers twice or beyond the approved quantity; an item that is not on the MR cannot ride along." });
  const p = await people(team);
  const [s1] = await mkSuppliers(admin, ["Limit Traders"]);
  const { mrId, mr } = await approvedMr(p, [other("Limit glue", 50)]);
  await test.step("API: 80 Kg (50 approved) refused; an item not on the MR refused; a wrong MR line refused", async () => {
    const base = { materialRequisition: mrId, validUntil: day(5), suppliers: [{ supplier: s1.id }] };
    const over = await p.buyer.try.post("/inventory/rfq", { ...base, items: [{ itemType: "other", itemName: "Limit glue", quantity: 80, unit: "Kg", mrItemIndex: 0 }] });
    expect(over.status).toBe(400);
    expect(over.message).toBe("Limit glue: only 50 Kg still needs an RFQ (requested 80).");
    const stranger = await p.buyer.try.post("/inventory/rfq", { ...base, items: [{ itemType: "other", itemName: "Screws", quantity: 5, unit: "Kg" }] });
    expect(stranger.status).toBe(400);
    expect(stranger.message).toBe(`"Screws" is not on Material Requisition ${mr.requisitionNo}. An RFQ for an MR asks only for that MR's approved lines sent for RFQ; for another item, raise an advance purchase MR and send it for RFQ first.`);
    const wrongLine = await p.buyer.try.post("/inventory/rfq", { ...base, items: [{ itemType: "other", itemName: "Limit glue", quantity: 5, unit: "Kg", mrItemIndex: 7 }] });
    expect(wrongLine.status).toBe(400);
    expect(wrongLine.message).toBe(`"Limit glue" is not the item on line 8 of Material Requisition ${mr.requisitionNo} (or that line does not exist). Load the items from the MR again.`);
  });
  await test.step("An RFQ for 30: the waiting row and the Create RFQ form now offer only the 20 left", async () => {
    await p.buyer.post("/inventory/rfq", { materialRequisition: mrId, validUntil: day(5), suppliers: [{ supplier: s1.id }], items: [{ itemType: "other", itemName: "Limit glue", quantity: 30, unit: "Kg", mrItemIndex: 0 }] });
    const plan = await p.buyer.get(`/inventory/material-requisition/${mrId}/rfq-plan`);
    expect(plan.items[0]).toMatchObject({ toRfq: 20 });
    const page = await team.page("buyer");
    await page.goto("/admin/inventory/vendor-rfq?view=waiting");
    await page.getByRole("row").filter({ hasText: mr.requisitionNo }).getByRole("button", { name: "Actions" }).click(); // the row's ⋮ menu
    await page.locator(".chakra-popover__content:visible").getByRole("button", { name: "Create RFQ" }).click();
    const line = page.getByRole("row", { name: /Limit glue/ });
    await expect(line).toBeVisible({ timeout: 15_000 });
    await expect(line.getByRole("cell").nth(1)).toHaveText("20");
    const again = await p.buyer.try.post("/inventory/rfq", { materialRequisition: mrId, validUntil: day(5), suppliers: [{ supplier: s1.id }], items: [{ itemType: "other", itemName: "Limit glue", quantity: 25, unit: "Kg", mrItemIndex: 0 }] });
    expect(again.status).toBe(400);
    expect(again.message).toBe("Limit glue: only 20 Kg still needs an RFQ (requested 25).");
  });
});

test("Mixed item types: the waiting list has one row per type and each Create RFQ takes only its own type", async ({ team }) => {
  test.info().annotations.push({ type: "proves", description: "Paper and ink of one MR go to their own suppliers: the RFQ form never mixes them." });
  const p = await people(team);
  const { mrId, mr } = await approvedMr(p, [
    { itemType: "paper", itemName: "Mixed kraft 120", paperType: "Kraft", gsm: 120, length: 36, width: 23, quantity: 400, unit: "Kg" },
    { itemType: "ink", itemName: "Mixed varnish", quantity: 15, unit: "Kg" },
  ]);
  const page = await team.page("buyer");
  await page.goto("/admin/inventory/vendor-rfq?view=waiting");
  const rows = page.getByRole("row").filter({ hasText: mr.requisitionNo });
  await expect(rows).toHaveCount(2, { timeout: 15_000 });
  await rows.filter({ hasText: "Ink & chemicals" }).getByRole("button", { name: "Actions" }).click(); // the row's ⋮ menu
  await page.locator(".chakra-popover__content:visible").getByRole("button", { name: "Create RFQ" }).click();
  await expect(page).toHaveURL(new RegExp(`/vendor-rfq/new\\?mrId=${mrId}&itemType=ink`));
  await expect(page.getByText("Mixed varnish")).toBeVisible({ timeout: 15_000 });
  await expect(page.getByText("Mixed kraft 120")).toHaveCount(0);
});

test("Supplier added after sending ('added later'), another withdrawn (struck through, out of the count)", async ({ team, admin }) => {
  test.info().annotations.push({ type: "proves", description: "Until a supplier is chosen the buyer can add a missed supplier and withdraw one; the RFQ, its notice and its activity follow." });
  const p = await people(team);
  const bharat = await team.user("buyer");
  const [s1] = await mkSuppliers(admin, ["First Glue Co", "Second Glue Co"]);
  const { mrId } = await approvedMr(p, [other("Added glue", 20)]);
  const rfq = await p.buyer.post("/inventory/rfq", { materialRequisition: mrId, validUntil: day(5), suppliers: [{ supplier: s1.id }], items: [{ itemType: "other", itemName: "Added glue", quantity: 20, unit: "Kg", mrItemIndex: 0 }] });
  const rfqId = idOf(rfq);
  await p.buyer.post(`/inventory/rfq/${rfqId}/send`, { sendVia: "manual" });
  const page = await team.page("buyer");
  await test.step("Step 2 Send → Edit → Add supplier: Second Glue Co is sent the RFQ, marked 'added later'", async () => {
    await page.goto(`/admin/inventory/vendor-rfq/${rfqId}`);
    await page.getByRole("button", { name: "View Send" }).click();
    await headBtn(page, "Edit").click();
    await page.locator("#rfq-send").getByRole("button", { name: "Add supplier" }).click();
    const add = page.getByRole("dialog", { name: /Add supplier to/ });
    await add.getByText("Second Glue Co").click();
    await add.getByRole("button", { name: "Add supplier", exact: true }).click();
    await expect(add).toBeHidden();
    const sentTo = page.getByRole("table", { name: "Sent to" });
    await expect(sentTo.getByRole("row", { name: /Second Glue Co/ })).toContainText("added later");
    const saved = await p.buyer.get(`/inventory/rfq/${rfqId}`);
    expect(saved.suppliers.map((s) => [s.supplier?.supplierName, s.responseStatus, !!s.addedAfterSend])).toEqual([["First Glue Co", "pending", false], ["Second Glue Co", "pending", true]]);
    await expectActivity(p.buyer, "rfq", rfqId, { name: bharat.name, text: "added Second Glue Co to the RFQ" });
  });
  await test.step("Step 3 Responses → Edit → First Glue Co ⋯ → Withdraw: struck through, 1 supplier left in the count", async () => {
    await page.getByRole("button", { name: "View Responses" }).click();
    await headBtn(page, "Edit").click();
    const row = page.locator("#rfq-responses").getByRole("row", { name: /First Glue Co/ });
    await row.getByRole("button", { name: "More actions" }).click();
    await page.getByRole("menuitem", { name: "Withdraw from RFQ" }).click();
    const dialog = page.getByRole("dialog", { name: "Withdraw First Glue Co?" });
    await dialog.getByRole("textbox").fill("sent to the wrong supplier");
    await dialog.getByRole("button", { name: "Withdraw" }).click();
    await expect(dialog).toBeHidden();
    await expect(page.locator("#rfq-responses").getByRole("row", { name: /First Glue Co/ })).toContainText("Withdrawn");
    await expect(page.locator("#rfq-responses").getByRole("row", { name: /First Glue Co/ })).toContainText("sent to the wrong supplier");
    await expect(noticeOf(page)).toContainText("Sent to 1 supplier");
    const saved = await p.buyer.get(`/inventory/rfq/${rfqId}`);
    expect(saved.suppliers.find((s) => s.supplier?.supplierName === "First Glue Co")).toMatchObject({ responseStatus: "withdrawn", withdrawReason: "sent to the wrong supplier" });
    await expectActivity(p.buyer, "rfq", rfqId, { name: bharat.name, text: "withdrew the RFQ from First Glue Co" });
  });
});

test("Quote modal: more than the RFQ asks and a ₹0 rate are refused before saving; the API refuses the over-quantity too", async ({ team, admin }) => {
  test.info().annotations.push({ type: "proves", description: "A typing slip (500 instead of 50, or no rate) never becomes a quotation." });
  const p = await people(team);
  const [s1] = await mkSuppliers(admin, ["Typo Board Co"]);
  const { mrId } = await approvedMr(p, [other("Typo board", 50)]);
  const rfq = await p.buyer.post("/inventory/rfq", { materialRequisition: mrId, validUntil: day(5), suppliers: [{ supplier: s1.id }], items: [{ itemType: "other", itemName: "Typo board", quantity: 50, unit: "Kg", mrItemIndex: 0 }] });
  const rfqId = idOf(rfq);
  await p.buyer.post(`/inventory/rfq/${rfqId}/send`, { sendVia: "manual" });
  const page = await team.page("buyer");
  await page.goto(`/admin/inventory/vendor-rfq/${rfqId}`);
  await headBtn(page, "Edit").click();
  await headBtn(page, "Record quote…").click();
  const modal = page.getByRole("dialog", { name: /Record Quote from Typo Board Co/ });
  await modal.getByRole("textbox", { name: "Valid Until" }).fill(ddmmyyyy(30));
  const line = modal.getByRole("row", { name: /Typo board/ });
  await test.step("500 Kg quoted against 50: 'Max 50 Kg' on the line, nothing saved", async () => {
    await line.getByRole("spinbutton").nth(0).fill("500");
    await line.getByRole("spinbutton").nth(1).fill("12");
    await expect(line).toContainText("Max 50 Kg");
    await modal.getByRole("button", { name: "Save Quote" }).click();
    await expect(modal).toBeVisible();
    await expect(modal).toContainText("Check the lines marked in red");
    expect((await p.buyer.get(`/inventory/rfq/${rfqId}`)).suppliers[0].responseStatus).toBe("pending");
  });
  await test.step("50 Kg at ₹0: refused on the form, nothing saved", async () => {
    await line.getByRole("spinbutton").nth(0).fill("50");
    await line.getByRole("spinbutton").nth(1).fill("0");
    await modal.getByRole("button", { name: "Save Quote" }).click();
    await expect(modal).toBeVisible();
    await expect(modal).toContainText("Check the lines marked in red");
    expect((await p.buyer.get(`/inventory/rfq/${rfqId}`)).suppliers[0].responseStatus).toBe("pending");
  });
  await test.step("API: 60 Kg against the RFQ's 50 is refused with the figures", async () => {
    const res = await p.buyer.try.post(`/inventory/rfq/${rfqId}/quote`, { supplier: s1.id, validUntil: day(30), items: [{ rfqItemIndex: 0, itemName: "Typo board", quotedQty: 60, unit: "Kg", rate: 10 }] });
    expect(res.status).toBe(400);
    expect(res.message).toBe(`Typo board: ${rfq.rfqNumber} asks for 50 Kg; the quoted quantity cannot be more.`);
  });
  await test.step("50 Kg at ₹12: saved, ₹600 on the compare grid", async () => {
    await line.getByRole("spinbutton").nth(1).fill("12");
    await modal.getByRole("button", { name: "Save Quote" }).click();
    await expect(modal).toBeHidden();
    await expect(pillOf(page)).toHaveText("All quotes in");
    await expect(page.locator("#rfq-compare").getByRole("row", { name: /^Grand total/ })).toContainText(formatMoney(600));
  });
});

test("Expired quotation: recorded with a warning, shown 'Expired' on Compare without Select; selecting it is refused", async ({ team, admin }) => {
  test.info().annotations.push({ type: "proves", description: "A quotation past its validity is kept for the record but can never be awarded until the supplier extends it." });
  const p = await people(team);
  const [late, fresh] = await mkSuppliers(admin, ["Late Quote Co", "Fresh Quote Co"]);
  const { mrId } = await approvedMr(p, [other("Expiry glue", 50)]);
  const rfq = await p.buyer.post("/inventory/rfq", { materialRequisition: mrId, validUntil: day(5), suppliers: [{ supplier: late.id }, { supplier: fresh.id }], items: [{ itemType: "other", itemName: "Expiry glue", quantity: 50, unit: "Kg", mrItemIndex: 0 }] });
  const rfqId = idOf(rfq);
  await p.buyer.post(`/inventory/rfq/${rfqId}/send`, { sendVia: "manual" });
  const page = await team.page("buyer");
  await page.goto(`/admin/inventory/vendor-rfq/${rfqId}`);
  await test.step("Record Late Quote Co's quote valid until two days ago: saved with the warning", async () => {
    await headBtn(page, "Edit").click();
    await headBtn(page, "Record quote…").click();
    await page.getByRole("alertdialog", { name: "Whose quote?" }).getByRole("button", { name: "Late Quote Co" }).click();
    const modal = page.getByRole("dialog", { name: /Record Quote from Late Quote Co/ });
    // A quote of ten days ago, valid until two days ago: a valid-until before its own quote date is refused as typed
    // (2026-11-28), so its quote date is typed as on the supplier's paper
    await modal.getByRole("textbox", { name: "Quote Date" }).fill(ddmmyyyy(-10));
    await modal.getByRole("textbox", { name: "Valid Until" }).fill(ddmmyyyy(-2));
    await modal.getByRole("row", { name: /Expiry glue/ }).getByRole("spinbutton").nth(1).fill("9");
    await modal.getByRole("button", { name: "Save Quote" }).click();
    await expect(modal).toBeHidden();
    await expect(toast(page, "is already past its validity")).toBeVisible();
    await expect(toast(page, "it cannot be awarded until the supplier extends it")).toBeVisible();
  });
  await p.buyer.post(`/inventory/rfq/${rfqId}/quote`, { supplier: fresh.id, validUntil: day(30), items: [{ rfqItemIndex: 0, itemName: "Expiry glue", quotedQty: 50, unit: "Kg", rate: 10 }] });
  let csId;
  await test.step("Compare: the late column says Expired; on the Quotation Review it has no Select, the fresh one can be selected", async () => {
    await page.reload();
    if (!(await currentStep(page).count()) || (await currentStep(page).getAttribute("aria-label")) !== "View Compare") await page.getByRole("button", { name: "View Compare" }).click();
    const head = (n) => page.locator("#rfq-compare").getByRole("columnheader").filter({ hasText: n });
    await expect(head("Late Quote Co")).toContainText("Expired");
    await expect(page.locator("#rfq-compare").getByRole("row", { name: /^Valid until/ })).toContainText("expired");
    csId = await sendForReview(p, rfqId);
    const reviewer = await team.page("reviewer");
    await reviewer.goto(`/admin/inventory/quotation-review/${csId}`);
    const csHead = (n) => reviewer.locator("#cs-compare").getByRole("columnheader").filter({ hasText: n });
    await expect(csHead("Late Quote Co")).toContainText("Expired");
    await expect(csHead("Late Quote Co").getByRole("button", { name: "Select", exact: true })).toHaveCount(0);
    await expect(csHead("Fresh Quote Co").getByRole("button", { name: "Select", exact: true })).toBeVisible();
    await expect(reviewer.locator("#cs-compare").getByRole("row", { name: /^Valid until/ })).toContainText("expired");
  });
  await test.step("API: selecting the expired quotation on the review is refused with the reason", async () => {
    const saved = await p.buyer.get(`/inventory/rfq/${rfqId}`);
    const lateQuote = saved.suppliers.find((s) => s.supplier?.supplierName === "Late Quote Co").quoteId;
    const res = await p.reviewer.try.post(`/inventory/quotation-review/${csId}/select`, { quoteId: idOf(lateQuote), selectionReason: "cheapest" });
    expect(res.status).toBe(400);
    expect(res.message).toBe(`${lateQuote.quoteNumber} has expired. Ask the supplier to revise it, or award another quotation.`);
  });
});

test("Split award 30 / 20 between two suppliers → Send for PO → two draft POs with those quantities; undo a selection first", async ({ team, admin }) => {
  test.info().annotations.push({ type: "proves", description: "One line can be bought from two suppliers; each draft PO carries exactly its awarded quantity and the MR counts 50 on order." });
  const p = await people(team);
  const rekha = await team.user("reviewer");
  const [a, b] = await mkSuppliers(admin, ["Split Alpha", "Split Beta"]);
  const { mrId } = await approvedMr(p, [other("Split glue", 50)]);
  const { rfqId } = await quotedRfq(p.buyer, { mrId, lines: [{ itemName: "Split glue", quantity: 50, unit: "Kg", mrItemIndex: 0 }], supplierList: [a, b], rates: [[10], [11]] });
  const csId = await sendForReview(p, rfqId);
  const page = await team.page("reviewer");
  await page.goto(`/admin/inventory/quotation-review/${csId}`);
  await test.step("Rekha selects Split Alpha, then Undo selection (reason) → back to Pending review", async () => {
    await page.locator("#cs-compare").getByRole("columnheader").filter({ hasText: "Split Alpha" }).getByRole("button", { name: "Select", exact: true }).click();
    const choose = page.getByRole("dialog", { name: "Select supplier" });
    await choose.getByRole("textbox", { name: "Reason" }).fill("lowest rate");
    await choose.getByRole("button", { name: "Select supplier" }).click();
    await expect(pillOf(page)).toHaveText("Supplier selected");
    await page.getByRole("button", { name: "Actions for Split Alpha's quotation" }).click();
    await page.getByRole("menuitem", { name: "Undo selection…" }).click();
    const undo = page.getByRole("alertdialog", { name: "Undo the supplier selection?" });
    await undo.getByRole("textbox").fill("Alpha can supply only 30 this month");
    await undo.getByRole("button", { name: "Undo selection" }).click();
    await expect(undo).toBeHidden();
    await expect(pillOf(page)).toHaveText("Pending review");
    expect((await p.buyer.get(`/inventory/rfq/${rfqId}`)).awards).toEqual([]);
    await expectActivity(p.buyer, "rfq", rfqId, { name: rekha.name, text: /undid the supplier selection|selection undone/i });
  });
  await test.step("Split award: 30 to Alpha, 20 to Beta → Award split (reason)", async () => {
    await page.getByRole("button", { name: "Split award" }).click();
    await page.getByRole("spinbutton", { name: "Award Split glue to Split Alpha" }).fill("30");
    await page.getByRole("spinbutton", { name: "Award Split glue to Split Beta" }).fill("20");
    await page.getByRole("button", { name: "Award split" }).click();
    const dialog = page.getByRole("dialog", { name: "Award split" });
    await dialog.getByRole("textbox").fill("Alpha can supply only 30");
    await dialog.getByRole("button", { name: /Award|Select/ }).last().click();
    await expect(dialog).toBeHidden();
    await expect.poll(async () => (await p.buyer.get(`/inventory/rfq/${rfqId}`)).awards?.map((x) => x.quantity).sort((x, y) => x - y)).toEqual([20, 30]);
  });
  await test.step("Send for PO: two draft POs (Alpha 30 × ₹10, Beta 20 × ₹11); the MR has 50 on order", async () => {
    await headBtn(page, "Send for PO").click();
    // Two suppliers: the confirmation says two draft POs are made
    await page.getByRole("alertdialog", { name: "Send for PO: 2 draft purchase orders?" }).getByRole("button", { name: "Send for PO" }).click();
    await expect(page).toHaveURL(/\/inventory\/purchase-order\/[0-9a-f]{24}$/, { timeout: 15_000 });
    const rfq = await p.buyer.get(`/inventory/rfq/${rfqId}`);
    expect(rfq.purchaseOrders).toHaveLength(2);
    const pos = await Promise.all(rfq.purchaseOrders.map((po) => p.buyer.get(`/inventory/purchase-order/${idOf(po)}`)));
    expect(pos.map((po) => [po.supplierSnapshot?.name || po.supplier?.supplierName, po.items[0].quantity, po.items[0].rate, po.totalAmount]).sort()).toEqual([["Split Alpha", 30, 10, 300], ["Split Beta", 20, 11, 220]]);
    const buyer = await team.page("buyer");
    await buyer.goto(`/admin/inventory/vendor-rfq/${rfqId}`);
    await expect(pillOf(buyer)).toHaveText("Sent for Quotation Review");
    // The RFQ's work ends at the send (user decision 2026-10-25): its POs are on the Quotation Review, step 2
    await expect(noticeOf(buyer)).toContainText("The RFQ's work is done: the rest is on Quotation Review.");
    await expect(buyer.getByRole("table", { name: "Purchase orders from this RFQ" })).toHaveCount(0);
    await buyer.goto(`/admin/inventory/quotation-review/${idOf(rfq.quotationReview)}`);
    // Two steps (Review → Sent for PO), both done: it opens on Sent for PO
    await expect(buyer.locator("button[aria-current='step']")).toHaveCount(0);
    await expect(buyer.getByText("Sent for PO (2)")).toBeVisible();
    const table = buyer.getByRole("table", { name: "Purchase orders from this review" });
    await expect(table.getByRole("row")).toHaveCount(3);
    await expect(table).toContainText(formatMoney(300));
    await expect(table).toContainText(formatMoney(220));
    const plan = await p.buyer.get(`/inventory/material-requisition/${mrId}/rfq-plan`);
    expect(plan.items[0]).toMatchObject({ toRfq: 0 });
  });
});

test("Send for PO pressed by two reviewers at the same moment: one draft PO, the other refused", async ({ team, admin }) => {
  test.info().annotations.push({ type: "proves", description: "A selection becomes exactly one draft PO even under a race." });
  const p = await people(team);
  const [a] = await mkSuppliers(admin, ["Race PO Co"]);
  const { mrId } = await approvedMr(p, [other("Race board", 40)]);
  const { rfqId, quotes } = await quotedRfq(p.buyer, { mrId, lines: [{ itemName: "Race board", quantity: 40, unit: "Kg", mrItemIndex: 0 }], supplierList: [a], rates: [[12]] });
  const csId = await sendForReview(p, rfqId);
  await p.reviewer.post(`/inventory/quotation-review/${csId}/select`, { quoteId: quotes[a.id], selectionReason: "only quote" });
  const second = await team.api("headBuyer");
  const [x, y] = await Promise.all([p.reviewer.try.post(`/inventory/quotation-review/${csId}/send-for-po`, {}), second.try.post(`/inventory/quotation-review/${csId}/send-for-po`, {})]);
  expect([x.status, y.status].filter((st) => st === 200)).toHaveLength(1);
  const refused = [x, y].find((r) => r.status !== 200);
  expect(refused.status).toBeGreaterThanOrEqual(400);
  // The loser is told the review moved on, or (when its retry sees the first PO) that nothing is left to order
  expect(refused.message).toMatch(/changed in the meantime|sent for PO|already on order/i);
  expect((await p.buyer.get(`/inventory/rfq/${rfqId}`)).purchaseOrders).toHaveLength(1);
});

test("PO cancelled after its review (owner rule 2026-10-30): its quantity is back on the MR to buy again, nothing is released on the review", async ({ team, admin }) => {
  test.info().annotations.push({ type: "proves", description: "A cancelled PO's need goes back to its MR at once: the review has nothing to release, the MR waits to be bought again." });
  const p = await people(team);
  const [failed, otherCo] = await mkSuppliers(admin, ["Failed Glue Co", "Backup Glue Co"]);
  const { mrId, mr } = await approvedMr(p, [other("Released glue", 40)]);
  const { rfqId, quotes } = await quotedRfq(p.buyer, { mrId, lines: [{ itemName: "Released glue", quantity: 40, unit: "Kg", mrItemIndex: 0 }], supplierList: [failed, otherCo], rates: [[10], [11]] });
  const { csId, poId } = await reviewToPo(p.buyer, p.reviewer, rfqId, { quoteId: quotes[failed.id], selectionReason: "cheapest" });
  await p.buyer.put(`/inventory/purchase-order/${poId}`, { modeOfTransport: "road" });
  await p.buyer.post(`/inventory/purchase-order/${poId}/send-to-vendor`, { sendVia: "manual" });
  await p.buyer.post(`/inventory/purchase-order/${poId}/cancel`, { reason: "supplier could not deliver" });
  // Nothing to release on the review: refused, saying where the quantity went
  const res = await p.reviewer.try.post(`/inventory/quotation-review/${csId}/drop-award`, { purchaseOrderId: poId, reason: "buy it from someone else" });
  expect(res.status).toBe(400);
  expect(res.body.message).toMatch(/^A cancelled purchase order leaves nothing on the review: its quantity is back on its MR, to buy again there/);
  // The MR is back under Waiting to buy; the RFQ is not "Released"
  const page = await team.page("buyer");
  await page.goto("/admin/inventory/vendor-rfq?view=waiting");
  await expect(page.getByRole("row").filter({ hasText: mr.requisitionNo })).toHaveCount(1, { timeout: 15_000 });
  await page.goto(`/admin/inventory/vendor-rfq/${rfqId}`);
  await expect(pillOf(page)).not.toHaveText("Released");
});

test("RFQ in Ream for an MR in Sheets (the RFQ form has no unit choice: made through the API as the form sends lines): 2 Ream = 1,000 Sheets on the MR; 3 Ream refused with the figures", async ({ team, admin, seed }) => {
  test.info().annotations.push({ type: "proves", description: "A paper line bought in Ream is counted against the MR in Sheets through the paper master (500 sheets a ream); asking more than is left is refused in both units." });
  const p = await people(team);
  const jc = await seed.seedJobCard({ sheets: 1000 });
  const { mrId, line } = await approvedJobCardMr(p, jc.id);
  const [mill] = await mkSuppliers(admin, ["Ream Mills"], ["paper"]);
  const rfqLine = { itemType: "paper", item: line.item, itemModel: "Paper", itemName: line.itemName, unit: "Ream", mrItemIndex: 0 };
  const rfq = await p.buyer.post("/inventory/rfq", { materialRequisition: mrId, validUntil: day(5), suppliers: [{ supplier: mill.id }], items: [{ ...rfqLine, quantity: 2 }] });
  await test.step("The RFQ line: 2 Ream, factor 500 to Sheets; the MR has 0 Sheets left to RFQ", async () => {
    expect(rfq.items[0]).toMatchObject({ quantity: 2, unit: "Ream", conversionFactor: 500, stockUom: "Sheets" });
    const plan = await p.buyer.get(`/inventory/material-requisition/${mrId}/rfq-plan`);
    expect(plan.items[0]).toMatchObject({ toRfq: 0, unit: "Sheets" });
  });
  await test.step("3 Ream more is refused, in both units", async () => {
    const res = await p.buyer.try.post("/inventory/rfq", { materialRequisition: mrId, validUntil: day(5), suppliers: [{ supplier: mill.id }], items: [{ ...rfqLine, quantity: 3 }] });
    expect(res.status).toBe(400);
    expect(res.message).toBe(`${line.itemName}: only 0 Sheets still needs an RFQ (requested 1500 Sheets = 3 Ream).`);
  });
  await test.step("The RFQ page shows 2 Ream", async () => {
    const page = await team.page("buyer");
    await page.goto(`/admin/inventory/vendor-rfq/${idOf(rfq)}`);
    await page.getByRole("button", { name: "View Draft" }).click();
    await expect(page.locator("#rfq-items")).toContainText(line.itemName);
    await expect(page.locator("#rfq-items")).toContainText(`${formatNumber(2)} Ream`);
  });
});

test("fixed: an RFQ line in Ream for the MR's paper is not converted to Sheets when itemModel is left out (2 Ream counted as 2 Sheets; 3 Ream accepted against 1,000 Sheets)", async ({ team, admin, seed }) => {
  test.info().annotations.push({ type: "bug", description: "main:backend/modules/inventory/services/uom.js resolveLineFactors (lines 85, 101-103): a line without itemModel is treated as having no master, so its own unit (Ream) becomes the stock unit with factor 1, although `item` and `mrItemIndex` point at the MR's Paper line." });
  const p = await people(team);
  const jc = await seed.seedJobCard({ sheets: 1000 });
  const { mrId, line } = await approvedJobCardMr(p, jc.id);
  const [mill] = await mkSuppliers(admin, ["Unit Bug Mills"], ["paper"]);
  const first = await p.buyer.try.post("/inventory/rfq", { materialRequisition: mrId, validUntil: day(5), suppliers: [{ supplier: mill.id }], items: [{ itemType: "paper", item: line.item, itemName: line.itemName, quantity: 2, unit: "Ream", mrItemIndex: 0 }] });
  expect(first.status).toBe(201);
  expect(first.data.items[0], "2 Ream of the MR's paper must be 1,000 Sheets").toMatchObject({ conversionFactor: 500, stockUom: "Sheets" });
  const plan = await p.buyer.get(`/inventory/material-requisition/${mrId}/rfq-plan`);
  expect(plan.items[0].toRfq, "after 2 Ream, nothing is left to RFQ on a 1,000-sheet MR").toBe(0);
});
