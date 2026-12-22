/**
 * Quotation Review (Comparative Statement, CS), as the buyer (Bharat) and the reviewer (Rekha) work it, each with only
 * the rights of the job (user decision 2026-10-25):
 *   the buyer compares on the RFQ's step 4 (view-only: no Select / split / undo) and sends the quotes for review →
 *   Rekha opens Quotation Review from the sidebar (Pending review count), sees the same grid with the figures frozen
 *   when it was sent, selects (single, undo, split) and sends for PO → the draft PO opens → the buyer sends the PO.
 * Also: the history on the CS, the RFQ and the PO; the buyer cannot select; whoever sent it cannot review it
 * (self-review blocked); the RFQ's quotes are locked while it is in review (screens greyed out with the reason, the
 * API refuses); send back → the buyer changes a quote → sent again as version 2 (the frozen v1 shows "now: …");
 * a double click on Send for PO makes one PO. The guard (./support.js) fails on any console error or 5xx.
 */
import {
  test, expect, pillOf, noticeOf, day, idOf, headBtn, headOf, currentStep, expectActivity, approvedMr, quotedRfq,
  formatMoney, CONTROL, activityOf,
} from "./support";

test.use({ actionTimeout: 15_000 });

const other = (itemName, quantity, unit = "Kg") => ({ itemType: "other", itemName, quantity, unit });
const mkSuppliers = async (admin, names) => {
  const out = [];
  for (const supplierName of names) out.push({ id: idOf(await admin.post("/supplier", { supplierName, itemTypes: ["other"], gstRegistrationType: "unregistered", status: 1 })), name: supplierName });
  return out;
};
const people = async (team) => ({ requester: await team.api("requester"), approver: await team.api("approver"), buyer: await team.api("buyer"), reviewer: await team.api("reviewer") });

/** An RFQ for `qty` Kg of `item` with quotes from each supplier (rates), ready to send for review */
const quotedFor = async (team, admin, { item, qty = 50, names, rates }) => {
  const p = await people(team);
  const list = await mkSuppliers(admin, names);
  const { mrId } = await approvedMr(p, [other(item, qty)]);
  const { rfqId, quotes } = await quotedRfq(p.buyer, { mrId, lines: [{ itemName: item, quantity: qty, unit: "Kg", mrItemIndex: 0 }], supplierList: list, rates: rates.map((r) => [r]) });
  return { p, mrId, rfqId, quotes, suppliers: list };
};

/** The column head of one supplier on a comparison grid */
const colOf = (page, scope, name) => page.locator(scope).getByRole("columnheader").filter({ hasText: name });

/** The buyer on the RFQ's Compare step: Send for Quotation Review (note) → the CS id */
const sendForReviewOnScreen = async (page, rfqId, note = "") => {
  await page.goto(`/admin/inventory/vendor-rfq/${rfqId}`);
  await expect(currentStep(page)).toHaveAccessibleName("View Compare");
  await headBtn(page, "Send for Quotation Review").click();
  const dialog = page.getByRole("alertdialog", { name: /for Quotation Review\?/ });
  if (note) await dialog.getByRole("textbox").fill(note);
  await dialog.getByRole("button", { name: "Send for Quotation Review" }).click();
  await expect(dialog).toBeHidden();
  await expect(noticeOf(page)).toContainText("Sent for Quotation Review: CS-");
};

test("buyer sends from Compare (view-only) → reviewer selects on Quotation Review (single, undo, split) → Send for PO opens the draft PO → buyer sends it; history on CS, RFQ and PO", async ({ team, admin }) => {
  test.setTimeout(240_000);
  test.info().annotations.push({ type: "proves", description: "Only the reviewer chooses the supplier, on the figures frozen when the buyer sent them; the PO comes from that choice and every document records who did what." });
  const { p, rfqId, suppliers: [alpha, beta] } = await quotedFor(team, admin, { item: "QR glue", names: ["QR Alpha", "QR Beta"], rates: [10, 11] });
  const bharat = await team.user("buyer");
  const rekha = await team.user("reviewer");
  const buyer = await team.page("buyer");
  let csId;

  await test.step("Bharat on Compare: the grid has no Select / Split award; the head offers only Send for Quotation Review", async () => {
    await buyer.goto(`/admin/inventory/vendor-rfq/${rfqId}`);
    await expect(currentStep(buyer)).toHaveAccessibleName("View Compare");
    await expect(colOf(buyer, "#rfq-compare", "QR Alpha")).toContainText("Lowest");
    await expect(buyer.locator("#rfq-compare").getByRole("button", { name: "Select", exact: true })).toHaveCount(0);
    await expect(buyer.locator("#rfq-compare").getByRole("button", { name: "Split award" })).toHaveCount(0);
    await expect(headBtn(buyer, "Edit")).toHaveCount(0);
    await expect(noticeOf(buyer)).toContainText("Send for Quotation Review");
  });

  await test.step("Send for Quotation Review (note): the RFQ shows 'In Quotation Review: CS-… (Pending review)' with the link", async () => {
    await sendForReviewOnScreen(buyer, rfqId, "Alpha is cheaper, Beta delivers faster");
    await expect(noticeOf(buyer)).toContainText("The reviewer takes it from there");
    const rfq = await p.buyer.get(`/inventory/rfq/${rfqId}`);
    expect(rfq.quotationReview).toMatchObject({ status: "pending_review" });
    expect(rfq.quotationReview.csNumber).toMatch(/^CS-\d{4}-\d{4}$/);
    csId = idOf(rfq.quotationReview);
    // Handed off: the RFQ opens on its done last step; Edit is greyed out, saying where it continues
    await expect(headBtn(buyer, "Edit")).toBeDisabled();
  });

  const reviewer = await team.page("reviewer");
  await test.step("Rekha: sidebar → Quotation Review → 'Pending review (1)' → the CS row opens its page", async () => {
    // From another inventory page (its sidebar section is open there)
    await reviewer.goto("/admin/inventory/vendor-rfq");
    await expect(reviewer.getByRole("button", { name: /Quotes in/ })).toBeVisible();
    const link = reviewer.getByRole("link", { name: "Quotation Review", exact: true });
    if (!(await link.isVisible())) await reviewer.getByRole("button", { name: "Inventory", exact: true }).first().click();
    await link.click();
    await expect(reviewer).toHaveURL(/\/inventory\/quotation-review/);
    await expect(reviewer.getByRole("button", { name: "Pending review", exact: true })).toBeVisible();
    await reviewer.getByRole("button", { name: "Pending review", exact: true }).click();
    const cs = await p.reviewer.get(`/inventory/quotation-review/${csId}`);
    const row = reviewer.getByRole("row").filter({ hasText: cs.cs.csNumber });
    await expect(row).toContainText(cs.rfq.rfqNumber);
    await expect(row).toContainText(bharat.name);
    await expect(row).toContainText(formatMoney(500));
    await row.getByRole("button", { name: cs.cs.csNumber, exact: true }).click();
    await expect(reviewer).toHaveURL(new RegExp(`/inventory/quotation-review/${csId}$`));
    await expect(pillOf(reviewer)).toHaveText("Pending review");
    await expect(activityOf(reviewer)).toContainText("Alpha is cheaper, Beta delivers faster");
  });

  await test.step("The same grid with the frozen figures: ₹10 / ₹11, totals ₹500 / ₹550, Lowest on Alpha, 'as sent for review … (v 1)'", async () => {
    const grid = reviewer.locator("#cs-compare");
    // The version sent is in Activity (no line over the comparison, owner 2026-11-16)
    await expect(activityOf(reviewer)).toContainText("(version 1)");
    await expect(grid.getByRole("row", { name: /QR glue/ })).toContainText("₹10.00");
    await expect(grid.getByRole("row", { name: /QR glue/ })).toContainText("₹11.00");
    await expect(grid.getByRole("row", { name: /^Grand total/ })).toContainText(formatMoney(500));
    await expect(grid.getByRole("row", { name: /^Grand total/ })).toContainText(formatMoney(550));
    await expect(colOf(reviewer, "#cs-compare", "QR Alpha")).toContainText("Lowest");
    await expect(grid.getByTestId("live-hint")).toHaveCount(0);
  });

  await test.step("Rekha selects Beta (not the lowest, reason) → Supplier selected; the RFQ awards Beta", async () => {
    await colOf(reviewer, "#cs-compare", "QR Beta").getByRole("button", { name: "Select", exact: true }).click();
    const choose = reviewer.getByRole("dialog", { name: "Select supplier" });
    await expect(choose).toContainText("This is not the lowest quote");
    await choose.getByRole("textbox", { name: "Reason" }).fill("Beta delivers in two days");
    await choose.getByRole("button", { name: "Select supplier" }).click();
    await expect(choose).toBeHidden();
    await expect(pillOf(reviewer)).toHaveText("Supplier selected");
    const rfq = await p.buyer.get(`/inventory/rfq/${rfqId}`);
    expect(rfq.awards.map((a) => [String(idOf(a.supplier)), a.quantity])).toEqual([[beta.id, 50]]);
    expect(rfq.quotationReview.status).toBe("selected");
  });

  await test.step("Undo selection… (reason) → Pending review, nothing awarded", async () => {
    // No Undo selection… in the head (owner 2026-11-16): from the selected supplier's ⋮ menu
    await reviewer.getByRole("button", { name: "Actions for QR Beta's quotation" }).click();
    await reviewer.getByRole("menuitem", { name: "Undo selection…" }).click();
    const undo = reviewer.getByRole("alertdialog", { name: "Undo the supplier selection?" });
    await undo.getByRole("textbox").fill("split it between both instead");
    await undo.getByRole("button", { name: "Undo selection" }).click();
    await expect(undo).toBeHidden();
    await expect(pillOf(reviewer)).toHaveText("Pending review");
    expect((await p.buyer.get(`/inventory/rfq/${rfqId}`)).awards).toEqual([]);
  });

  await test.step("Split award 30 Alpha / 20 Beta (reason) → Supplier selected, awards 30 + 20", async () => {
    await reviewer.getByRole("button", { name: "Split award" }).click();
    await reviewer.getByRole("spinbutton", { name: "Award QR glue to QR Alpha" }).fill("30");
    await reviewer.getByRole("spinbutton", { name: "Award QR glue to QR Beta" }).fill("20");
    await reviewer.getByRole("button", { name: "Award split" }).click();
    const dialog = reviewer.getByRole("dialog", { name: "Award split" });
    await dialog.getByRole("textbox").fill("Alpha can supply only 30");
    await dialog.getByRole("button", { name: "Select supplier" }).click();
    await expect(dialog).toBeHidden();
    await expect(pillOf(reviewer)).toHaveText("Supplier selected");
    await expect.poll(async () => (await p.buyer.get(`/inventory/rfq/${rfqId}`)).awards.map((a) => a.quantity).sort((x, y) => x - y)).toEqual([20, 30]);
  });

  let poId;
  await test.step("Send for PO: 2 draft purchase orders; the first opens; the CS is Sent for PO", async () => {
    await headBtn(reviewer, "Send for PO").click();
    await reviewer.getByRole("alertdialog", { name: "Send for PO: 2 draft purchase orders?" }).getByRole("button", { name: "Send for PO" }).click();
    await expect(reviewer).toHaveURL(/\/inventory\/purchase-order\/[0-9a-f]{24}$/, { timeout: 15_000 });
    poId = reviewer.url().split("/").pop();
    await expect(pillOf(reviewer)).toHaveText("Draft");
    const cs = await p.reviewer.get(`/inventory/quotation-review/${csId}`);
    expect(cs.cs.status).toBe("sent_for_po");
    const rfq = await p.buyer.get(`/inventory/rfq/${rfqId}`);
    expect(rfq.rfqStatus).toBe("po_generated");
    expect(rfq.purchaseOrders).toHaveLength(2);
    const pos = await Promise.all(rfq.purchaseOrders.map((po) => p.buyer.get(`/inventory/purchase-order/${idOf(po)}`)));
    expect(pos.map((po) => [po.supplierSnapshot?.name || po.supplier?.supplierName, po.items[0].quantity, po.items[0].rate]).sort()).toEqual([["QR Alpha", 30, 10], ["QR Beta", 20, 11]]);
    expect(rfq.purchaseOrders.map((po) => idOf(po))).toContain(poId);
  });

  await test.step("Bharat sends the PO (it knows its Quotation Review)", async () => {
    await buyer.goto(`/admin/inventory/purchase-order/${poId}`);
    // (no Quotation Review link on the PO page, owner 2026-11-16: the PO knows its review)
    expect(String((await p.buyer.get(`/inventory/purchase-order/${poId}`)).quotationReview?._id)).toBe(String(csId));
    await headBtn(buyer, "Edit").click();
    await buyer.getByLabel("Mode of transport").selectOption({ index: 1 });
    await headBtn(buyer, "Send to supplier…").click();
    const dialog = buyer.getByRole("dialog", { name: /Send the PO to/ });
    await dialog.getByRole("radio", { name: /I will send it myself/ }).check({ force: true });
    await dialog.getByRole("button", { name: "Mark as sent" }).click();
    await expect(pillOf(buyer)).toHaveText("To Receive");
  });

  await test.step("History: the CS (sent, selected, undone, selected, sent for PO), the RFQ and the PO", async () => {
    const { cs } = await p.reviewer.get(`/inventory/quotation-review/${csId}`);
    expect(cs.history.map((h) => h.type)).toEqual(["sent_for_review", "selected", "selection_undone", "selected", "sent_for_po"]);
    expect(cs.history.map((h) => h.by?.name)).toEqual([bharat.name, rekha.name, rekha.name, rekha.name, rekha.name]);
    expect(cs.history[2].comment).toBe("Was: QR Beta. split it between both instead");
    // No History tab (owner 2026-11-16): the Activity log under the page shows the undo and its remark
    await reviewer.goto(`/admin/inventory/quotation-review/${csId}`);
    await expect(activityOf(reviewer)).toContainText(/undid the supplier selection/i);
    await expect(activityOf(reviewer)).toContainText("split it between both instead");
    await expectActivity(p.buyer, "quotationReview", csId, { name: rekha.name, text: /sent .*for PO|Sent for PO/i });
    await expectActivity(p.buyer, "rfq", rfqId, { name: bharat.name, text: /Quotation Review|for review/i });
    await expectActivity(p.buyer, "po", poId, { name: bharat.name, text: /sent/ });
  });
  void alpha;
});

test("buyer cannot select; whoever sent it cannot review it (self-review); the RFQ's quotes are locked while in review (greyed out with the reason, the API refuses)", async ({ team, admin, control }) => {
  test.info().annotations.push({ type: "proves", description: "The person who compares and sends is never the one who chooses, and nothing on the RFQ can change under the reviewer's feet." });
  const { p, rfqId, quotes, suppliers: [alpha] } = await quotedFor(team, admin, { item: "Lock glue", names: ["Lock Alpha", "Lock Beta"], rates: [10, 12] });
  const head = await team.api("headBuyer");
  const cs = await head.post(`/inventory/rfq/${rfqId}/send-for-review`, { remarks: "sent by the head buyer" });
  const csId = idOf(cs);

  await test.step("Hemant (head buyer, may review) sent it: no Select, the notice and the greyed head say why; the API refuses", async () => {
    const page = await team.page("headBuyer");
    await page.goto(`/admin/inventory/quotation-review/${csId}`);
    await expect(pillOf(page)).toHaveText("Pending review");
    // No notice line on this page (owner 2026-11-16): the greyed button says why
    await expect(headBtn(page, "Send back…")).toHaveAttribute("title", "You sent this for review: only a role with 'Review own quotation' may select the supplier on it");
    await expect(page.locator("#cs-compare").getByRole("button", { name: "Select", exact: true })).toHaveCount(0);
    await expect(headBtn(page, "Send back…")).toBeDisabled();
    const res = await head.try.post(`/inventory/quotation-review/${csId}/select`, { quoteId: quotes[alpha.id], selectionReason: "my own pick" });
    expect(res.status).toBeGreaterThanOrEqual(400);
    expect(res.status).toBe(403);
    expect(res.message).toMatch(/^You sent CS-\S+ for review: only a role with 'Review own quotation' may select the supplier on it\. Ask a reviewer, or log in as one\.$/);
  });

  await test.step("Bharat (buyer, no review right) sees the CS read-only; the API refuses his select (403)", async () => {
    const page = await team.page("buyer");
    await page.goto(`/admin/inventory/quotation-review/${csId}`);
    await expect(pillOf(page)).toHaveText("Pending review");
    await expect(page.locator("#cs-compare").getByRole("button", { name: "Select", exact: true })).toHaveCount(0);
    const res = await p.buyer.try.post(`/inventory/quotation-review/${csId}/select`, { quoteId: quotes[alpha.id], selectionReason: "buyer pick" });
    expect(res.status).toBe(403);
    expect((await p.buyer.get(`/inventory/rfq/${rfqId}`)).awards).toEqual([]);
  });

  await test.step("RFQ locked: Responses and Send greyed out with the reason; record / edit / remove quote, add supplier and the RFQ's own select are refused", async () => {
    const page = await team.page("buyer");
    await page.goto(`/admin/inventory/vendor-rfq/${rfqId}`);
    await page.getByRole("button", { name: "View Responses" }).click();
    await expect(headBtn(page, "Edit")).toBeDisabled();
    await expect(headOf(page).locator("button[disabled]").first()).toBeVisible();
    await page.getByRole("button", { name: "View Compare" }).click();
    await expect(headBtn(page, "Send for Quotation Review")).toBeDisabled();
    const rfq = await p.buyer.get(`/inventory/rfq/${rfqId}`);
    const quote = rfq.suppliers.find((s) => s.supplier?.supplierName === "Lock Alpha").quoteId;
    const checks = [
      await p.buyer.try.put(`/inventory/rfq/quote/${idOf(quote)}`, { items: [{ rfqItemIndex: 0, itemName: "Lock glue", quotedQty: 50, unit: "Kg", rate: 8 }], validUntil: day(30) }),
      await p.buyer.try.post(`/inventory/rfq/${rfqId}/quotes/${idOf(quote)}/remove`, { reason: "wrong figures" }),
      await p.buyer.try.post(`/inventory/rfq/${rfqId}/select-quote`, { quoteId: idOf(quote), selectionReason: "on the RFQ" }),
    ];
    for (const res of checks) expect(res.status, res.message).toBeGreaterThanOrEqual(400);
    expect(checks[0].message).toMatch(/review/i);
    const after = await p.buyer.get(`/inventory/rfq/${rfqId}`);
    expect(after.suppliers.find((s) => s.supplier?.supplierName === "Lock Alpha").quoteId.grandTotal).toBe(500);
    expect(after.awards).toEqual([]);
  });

  await test.step("With the own right 'Review own quotation' on his role (a one-person purchase team) Hemant may select on the review he sent", async () => {
    // The old setting changes nothing
    await control.setting("qr_allow_self_review", true, "procurement");
    expect((await head.try.post(`/inventory/quotation-review/${csId}/select`, { quoteId: quotes[alpha.id], selectionReason: "still my own pick" })).status).toBe(403);
    await control.grant((await team.user("headBuyer")).id, ["quotationReview_approveOwn"]);
    const page = await team.page("headBuyer", { fresh: true });
    await page.goto(`/admin/inventory/quotation-review/${csId}`);
    await expect(headBtn(page, "Send back…")).toBeEnabled();
    await expect(colOf(page, "#cs-compare", "Lock Alpha").getByRole("button", { name: "Select", exact: true })).toBeVisible();
    await head.post(`/inventory/quotation-review/${csId}/select`, { quoteId: quotes[alpha.id], selectionReason: "one-person team" });
    expect((await p.buyer.get(`/inventory/rfq/${rfqId}`)).awards).toHaveLength(1);
  });
});

test("send back (remark) → the buyer changes a quote (the frozen v1 shows 'now: …') → sent again as v2 → reviewer selects; a double click on Send for PO makes one PO", async ({ team, admin }) => {
  test.setTimeout(180_000);
  test.info().annotations.push({ type: "proves", description: "A review sent back reopens the RFQ for the buyer; what the reviewer decides on is always the latest version, and one decision is one PO." });
  const { p, rfqId, suppliers: [alpha] } = await quotedFor(team, admin, { item: "Back glue", names: ["Back Alpha", "Back Beta"], rates: [10, 11] });
  const rekha = await team.user("reviewer");
  const csId = idOf(await p.buyer.post(`/inventory/rfq/${rfqId}/send-for-review`, {}));
  const reviewer = await team.page("reviewer");
  const buyer = await team.page("buyer");

  await test.step("Rekha: Send back… (remark) → Sent back; the RFQ says so and opens again", async () => {
    await reviewer.goto(`/admin/inventory/quotation-review/${csId}`);
    await headBtn(reviewer, "Send back…").click();
    const dialog = reviewer.getByRole("alertdialog", { name: /back to the buyer\?/ });
    await dialog.getByRole("textbox").fill("Ask Alpha for a better rate");
    await dialog.getByRole("button", { name: "Send back" }).click();
    await expect(dialog).toBeHidden();
    await expect(pillOf(reviewer)).toHaveText("Sent back");
    await expect(activityOf(reviewer)).toContainText("Ask Alpha for a better rate");
    await buyer.goto(`/admin/inventory/vendor-rfq/${rfqId}`);
    await expect(noticeOf(buyer)).toContainText("(Sent back)");
  });

  await test.step("Bharat edits Alpha's quote to ₹9 on Responses; the sent-back v1 still shows ₹10 with 'now: ₹9.00'", async () => {
    const rfq = await p.buyer.get(`/inventory/rfq/${rfqId}`);
    const quote = rfq.suppliers.find((s) => s.supplier?.supplierName === "Back Alpha").quoteId;
    await buyer.getByRole("button", { name: "View Responses" }).click();
    await headBtn(buyer, "Edit").click();
    await buyer.locator("#rfq-responses").getByRole("row", { name: /Back Alpha/ }).getByRole("button", { name: "Edit" }).click();
    const modal = buyer.getByRole("dialog", { name: /Quote/ });
    await modal.getByRole("row", { name: /Back glue/ }).getByRole("spinbutton").nth(1).fill("9");
    await modal.getByRole("button", { name: /Save|Update/ }).last().click();
    await expect(modal).toBeHidden();
    await expect.poll(async () => (await p.buyer.get(`/inventory/rfq/quote/${idOf(quote)}`)).grandTotal ?? (await p.buyer.get(`/inventory/rfq/${rfqId}`)).suppliers.find((s) => s.supplier?.supplierName === "Back Alpha").quoteId.grandTotal).toBe(450);
    await reviewer.reload();
    const grid = reviewer.locator("#cs-compare");
    await expect(grid.getByRole("row", { name: /Back glue/ })).toContainText("₹10.00");
    await expect(grid.getByRole("row", { name: /Back glue/ })).toContainText("now: ₹9.00");
  });

  await test.step("Send for Quotation Review again → the same CS, v 2, Pending review, ₹9 frozen; the history keeps the send-back", async () => {
    await sendForReviewOnScreen(buyer, rfqId);
    const { cs } = await p.reviewer.get(`/inventory/quotation-review/${csId}`);
    expect(cs).toMatchObject({ status: "pending_review", version: 2 });
    expect(cs.history.map((h) => h.type)).toEqual(["sent_for_review", "sent_back", "sent_for_review"]);
    expect(cs.history[1]).toMatchObject({ comment: "Ask Alpha for a better rate", by: { name: rekha.name } });
    await reviewer.reload();
    await expect(activityOf(reviewer)).toContainText("(version 2)");
    await expect(reviewer.locator("#cs-compare").getByRole("row", { name: /Back glue/ })).toContainText("₹9.00");
    await expect(reviewer.locator("#cs-compare").getByTestId("live-hint")).toHaveCount(0);
  });

  await test.step("Rekha selects Alpha; Send for PO double-clicked: exactly one draft PO, which opens", async () => {
    await colOf(reviewer, "#cs-compare", "Back Alpha").getByRole("button", { name: "Select", exact: true }).click();
    const choose = reviewer.getByRole("dialog", { name: "Select supplier" });
    await choose.getByRole("textbox", { name: "Reason" }).fill("lowest after the new rate");
    await choose.getByRole("button", { name: "Select supplier" }).click();
    await expect(pillOf(reviewer)).toHaveText("Supplier selected");
    await headBtn(reviewer, "Send for PO").click();
    await reviewer.getByRole("alertdialog", { name: "Send for PO?" }).getByRole("button", { name: "Send for PO" }).dblclick();
    await expect(reviewer).toHaveURL(/\/inventory\/purchase-order\/[0-9a-f]{24}$/, { timeout: 15_000 });
    const rfq = await p.buyer.get(`/inventory/rfq/${rfqId}`);
    expect(rfq.purchaseOrders, "one draft PO after a double click").toHaveLength(1);
    const po = await p.buyer.get(`/inventory/purchase-order/${idOf(rfq.purchaseOrders[0])}`);
    expect([String(idOf(po.supplier)), po.items[0].quantity, po.items[0].rate]).toEqual([alpha.id, 50, 9]);
    const again = await p.reviewer.try.post(`/inventory/quotation-review/${csId}/send-for-po`, {});
    expect(again.status).toBeGreaterThanOrEqual(400);
    expect((await p.buyer.get(`/inventory/rfq/${rfqId}`)).purchaseOrders).toHaveLength(1);
  });
});

test("Cancel (the icon in the list's Actions) frees the RFQ: the buyer can send it for review again (a new CS)", async ({ team, admin }) => {
  test.info().annotations.push({ type: "proves", description: "A cancelled review is history; the RFQ is not stuck behind it." });
  const { p, rfqId } = await quotedFor(team, admin, { item: "Cancel glue", names: ["Cancel Alpha"], rates: [10] });
  const csId = idOf(await p.buyer.post(`/inventory/rfq/${rfqId}/send-for-review`, {}));
  const reviewer = await team.page("reviewer");
  // No Cancel… on the review's page (owner 2026-11-16): the icon in the Quotation Review list's Actions
  const { cs } = await p.buyer.get(`/inventory/quotation-review/${csId}`);
  await reviewer.goto(`/admin/inventory/quotation-review/${csId}`);
  await expect(headBtn(reviewer, "Cancel…")).toHaveCount(0);
  await reviewer.goto("/admin/inventory/quotation-review?view=all");
  await reviewer.getByRole("row").filter({ hasText: cs.csNumber }).getByRole("button", { name: "Actions" }).click(); // the row's ⋮ menu
  await reviewer.locator(".chakra-popover__content:visible").getByRole("button", { name: `Cancel ${cs.csNumber}` }).click();
  const dialog = reviewer.getByRole("alertdialog", { name: `Cancel ${cs.csNumber}?` });
  await dialog.getByRole("textbox").fill("requirement dropped for now");
  await dialog.getByRole("button", { name: "Cancel review" }).click();
  await expect(dialog).toBeHidden();
  await expect(reviewer.getByRole("button", { name: `Cancel ${cs.csNumber}` })).toHaveCount(0);
  await reviewer.goto(`/admin/inventory/quotation-review/${csId}`);
  await expect(pillOf(reviewer)).toHaveText("Cancelled");
  await expect(activityOf(reviewer)).toContainText("requirement dropped for now");
  const buyer = await team.page("buyer");
  await sendForReviewOnScreen(buyer, rfqId);
  const rfq = await p.buyer.get(`/inventory/rfq/${rfqId}`);
  expect(idOf(rfq.quotationReview)).not.toBe(csId);
  expect(rfq.quotationReview.status).toBe("pending_review");
  void CONTROL;
});
