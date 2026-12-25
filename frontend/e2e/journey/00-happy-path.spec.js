/**
 * The whole purchase of a Job Card's paper, clicked through by the people who do it, each with only the rights of
 * the job (no Super Admin anywhere in the chain):
 *   Ravi (requester) raises the MR from the Job Card → Asha (approver) reviews it in Inventory › Review and sends
 *   it for RFQ → Bharat (buyer) makes the RFQ for two mills, records both quotes, compares and sends them for Quotation
 *   Review → Rekha (reviewer) selects on the review and sends for PO → Bharat fills the transport and sends the PO → Sanjay (storekeeper) records the lorry at the gate and makes the GRN →
 *   Isha (QC inspector) passes it → Mohan (store manager) posts it → the stock, the PO, the MR and the links agree.
 * At every step: the pill and the current step, the head buttons, every figure against the API, the activity entry
 * (who, what, when), no console error and no 5xx (the guard in ./support.js), and figures frozen at a step stay
 * as they were after later steps (point-in-time rule).
 */
import {
  test, expect, pillOf, noticeOf, ddmmyyyy, idOf, rowsOf, headOf, headBtn, headButtons, currentStep, activityOf,
  expectActivity, toast, amountRow, formatMoney, formatDateTime, formatDate,
} from "./support";

const PAPER = "Art Card - 300 GSM - ITC";
const SHEETS = 800;      // the Job Card's total sheets
const OPENING = 200;     // already in the store at ₹8
const TO_BUY = SHEETS - OPENING;

test.use({ actionTimeout: 15_000 });

// needs the rebuilt production step (2026-12-24): a Job Card's paper through Material Planning
test.skip("happy path: Job Card demand → Material Planning → requisition → Review → RFQ → 2 quotes → Compare → Quotation Review → PO → gate entry → GRN → QC → post → stock", async ({ seed, team, admin, control }) => {
  test.setTimeout(420_000);
  test.info().annotations.push(
    { type: "proves", description: "A Job Card's paper is bought end to end by six different people, each with only their own rights, and every screen's figures equal the database at every step." },
    { type: "proves", description: "Figures frozen at a step (Review 'at review', the PO's supplier, the award) do not move after later steps or a master change." },
  );

  // ------------------------------------------------------------------ the factory before the day starts
  const jc = await seed.seedJobCard({ sheets: SHEETS });
  const A = idOf(await admin.post("/supplier", { supplierName: "Alpha Paper House", itemTypes: ["paper"], state: { name: "Gujarat" }, gstRegistrationType: "registered", gstNo: "24AAACA1234A1ZQ", status: 1 }));
  const B = idOf(await admin.post("/supplier", { supplierName: "Beta Mills Mumbai", itemTypes: ["paper"], state: { name: "Maharashtra" }, gstRegistrationType: "registered", gstNo: "27AAACB1234B1ZH", status: 1 }));
  const paperLine = rowsOf(await admin.get(`/inventory/material-requisition/job-card-lines/${jc.id}`))[0]
    || (await admin.get(`/inventory/material-requisition/job-card-lines/${jc.id}`)).items[0];
  await control.itemStock({ item: paperLine.item, itemName: PAPER, quantity: OPENING, rate: 8, unit: "Sheets", batchNumber: "OPEN-1" });

  const ravi = await team.user("requester");
  const asha = await team.user("approver");
  const bharat = await team.user("buyer");
  const rekha = await team.user("reviewer");
  const rekhaApi = await team.api("reviewer");
  const sanjay = await team.user("storekeeper");
  const isha = await team.user("inspector");
  const mohan = await team.user("storeManager");
  const raviApi = await team.api("requester");
  const ashaApi = await team.api("approver");
  const bharatApi = await team.api("buyer");
  const sanjayApi = await team.api("storekeeper");
  const ishaApi = await team.api("inspector");
  const mohanApi = await team.api("storeManager");

  // ------------------------------------------------------------------ 1. The job's demand, and a requisition for what is short
  let mrId; let mrNo;
  const requester = await team.page("requester");
  await test.step("The job's demand holds the 200 in stock; Material Planning proposes the 600 short; Ravi keeps the requisition as a draft", async () => {
    const demand = rowsOf(await raviApi.get(`/inventory/material-requisition/by-job-card/${jc.id}`)).find((m) => /^JMD-/.test(m.requisitionNo));
    expect(demand).toMatchObject({ mrStatus: "approved" });
    expect(demand.items.map((l) => [l.itemName, l.quantity, l.unit])).toEqual([[PAPER, SHEETS, "Sheets"]]);
    const planned = await raviApi.post("/inventory/material-planning/run", {});
    const buy = planned.proposals.filter((x) => x.action === "buy" && x.status === "open");
    expect(buy.map((x) => [x.itemName, x.quantity, x.shortage])).toEqual([[PAPER, TO_BUY, TO_BUY]]);
    // The requesting department is chosen on Material Planning as the requisition is made
    const production = rowsOf(await raviApi.get("/department")).find((d) => d.name === "Production");
    const prq = await raviApi.post("/inventory/material-planning/requisitions", { proposalIds: buy.map((x) => x._id), submit: false, department: production._id });
    mrId = prq._id;
    mrNo = prq.number;
    expect(mrNo).toMatch(/^PRQ-/);
    await requester.goto(`/admin/inventory/material-requisition/${mrId}`);
    const mr = await raviApi.get(`/inventory/material-requisition/${mrId}`);
    expect(mr).toMatchObject({ mrStatus: "draft", department: { name: "Production" } });
    expect(mr.items.map((l) => [l.itemName, l.quantity, l.unit])).toEqual([[PAPER, TO_BUY, "Sheets"]]);
    expect(String(mr.requestedBy?._id || mr.requestedBy)).toBe(ravi.id);
    await expect(requester.getByRole("heading", { name: mrNo })).toBeVisible();
    await expect(pillOf(requester)).toHaveText("Draft");
    // View mode: only Edit
    expect(await headButtons(requester)).toEqual(["Edit"]);
    await expect(requester.getByRole("row", { name: /Art Card/ }).first()).toContainText(String(TO_BUY));
  });

  await test.step("Ravi submits it for approval (double click = one submit); the MR locks", async () => {
    await headBtn(requester, "Edit").click();
    expect(await headButtons(requester)).toEqual(["Cancel", "Submit for approval"]);
    await headBtn(requester, "Submit for approval").dblclick();
    await expect(pillOf(requester)).toHaveText("Submitted for approval");
    await expect(currentStep(requester)).toHaveAccessibleName("View Submitted for approval");
    await expect(headBtn(requester, "Edit")).toHaveCount(0);
    await expect(noticeOf(requester)).toContainText("Approval is done in Inventory › Review.");
    const mr = await raviApi.get(`/inventory/material-requisition/${mrId}`);
    expect(mr.mrStatus).toBe("pending_approval");
    await expectActivity(raviApi, "mr", mrId, { name: ravi.name, text: "submitted this for review" });
    // The requester has no approve right: the API refuses a decision from him
    const self = await raviApi.try.post(`/inventory/material-requisition/${mrId}/review-lines`, { lines: [{ lineId: idOf(mr.items[0]._id), decision: "approved" }] });
    expect(self.status).toBe(403);
    expect(self.message).toBe("You do not have permission for this action");
  });

  // ------------------------------------------------------------------ 2. Review
  const approver = await team.page("approver");
  let reviewedAt;
  await test.step("Asha (approver) opens it in Inventory › Review: To RFQ 600 'now' (the 200 in stock are the job's, held by its demand); approves the line", async () => {
    await approver.goto(`/admin/inventory/review/${mrId}`);
    await expect(currentStep(approver)).toHaveAccessibleName("View Review");
    expect(await headButtons(approver)).toEqual(["Edit"]);
    const row = approver.locator("#mr-items").getByRole("row", { name: /Art Card/ });
    // Not decided yet: the figures are the stock now, said so
    await expect(row).toContainText("600 Sheets");
    await expect(row).toContainText(/600\s*now/);
    const plan = await ashaApi.get(`/inventory/material-requisition/${mrId}/rfq-plan`);
    expect(plan.items[0]).toMatchObject({ toRfq: TO_BUY });
    await headBtn(approver, "Edit").click();
    await expect(headBtn(approver, "Submit decision")).toBeDisabled();
    await approver.getByRole("button", { name: `Approve ${PAPER}` }).click();
    await expect(approver.getByRole("spinbutton", { name: `Approved quantity ${PAPER}` })).toHaveValue(String(TO_BUY));
    await headBtn(approver, "Submit decision").click();
    const dialog = approver.getByRole("alertdialog");
    await expect(dialog.getByTestId("decision-summary")).toHaveText("1 approved");
    await dialog.getByRole("button", { name: "Submit" }).dblclick();
    await expect(dialog).toBeHidden();
    await expect(currentStep(approver)).toHaveAccessibleName("View Approved");
    const mr = await ashaApi.get(`/inventory/material-requisition/${mrId}`);
    expect(mr.mrStatus).toBe("approved");
    expect(mr.items[0].review).toMatchObject({ decision: "approved" });
    expect(mr.items[0].stockAtReview).toMatchObject({ toRfq: TO_BUY });
    reviewedAt = mr.items[0].stockAtReview.at;
    // The decided figures say when they are from
    const approved = approver.locator("#mr-items").getByRole("row", { name: /Art Card/ });
    await expect(approved).toContainText(`at review · ${formatDateTime(reviewedAt)}`);
    await expect(approved).toContainText("Not sent");
    await expectActivity(ashaApi, "mr", mrId, { name: asha.name, text: /Approved|approved/ });
  });

  await test.step("Asha sends the paper for RFQ (Edit → Send … for RFQ); it waits on the RFQ page", async () => {
    await headBtn(approver, "Edit").click();
    await approver.getByRole("button", { name: `Send ${PAPER} for RFQ` }).dblclick();
    await expect(approver.getByRole("button", { name: `Send ${PAPER} for RFQ` })).toHaveCount(0);
    await expect(approver.locator("#mr-items").getByRole("row", { name: /Art Card/ })).toContainText(`Sent · ${formatDate(new Date())}`);
    const mr = await ashaApi.get(`/inventory/material-requisition/${mrId}`);
    expect(mr.items[0].rfqSendPending).toBe(false);
    const waiting = rowsOf(await bharatApi.get("/inventory/rfq", { rfqStatus: "waiting_for_rfq", limit: 200 })).filter((r) => String(r.materialRequisition?._id) === mrId);
    expect(waiting).toHaveLength(1);
  });

  // ------------------------------------------------------------------ 3. RFQ
  const buyer = await team.page("buyer");
  let rfqId;
  await test.step("Bharat (buyer) creates the RFQ from 'Waiting to buy' for both mills, 600 sheets", async () => {
    await buyer.goto("/admin/inventory/vendor-rfq?view=waiting");
    const row = buyer.getByRole("row").filter({ hasText: mrNo });
    await expect(row).toHaveCount(1);
    await row.getByRole("button", { name: "Actions" }).click(); // the row's ⋮ menu (every list as Sales Order Booking)
    await buyer.locator(".chakra-popover__content:visible").getByRole("button", { name: "Create RFQ" }).click();
    await expect(buyer).toHaveURL(/\/vendor-rfq\/new\?mrId=/);
    await expect(buyer.getByText(PAPER).first()).toBeVisible({ timeout: 15_000 });
    // A paper opens in Kg (12-sheets-counted); these mills quote by the sheet
    await buyer.getByRole("combobox", { name: "Unit" }).selectOption("Sheets");
    await buyer.getByRole("row", { name: /Alpha Paper House/ }).click();
    await buyer.getByRole("row", { name: /Beta Mills Mumbai/ }).click();
    await buyer.getByPlaceholder("DD/MM/YYYY").first().pressSequentially(ddmmyyyy(5));
    await buyer.getByRole("button", { name: /Save Draft/ }).dblclick();
    await expect(buyer).toHaveURL(/\/inventory\/vendor-rfq\/[0-9a-f]{24}$/, { timeout: 15_000 });
    rfqId = buyer.url().split("/").pop();
    const rfq = await bharatApi.get(`/inventory/rfq/${rfqId}`);
    expect(rfq.items.map((i) => [i.itemName, i.quantity, i.unit])).toEqual([[PAPER, TO_BUY, "Sheets"]]);
    expect(rfq.suppliers.map((s) => String(s.supplier?._id || s.supplier)).sort()).toEqual([A, B].sort());
    const all = rowsOf(await bharatApi.get("/inventory/rfq", { limit: 200 })).filter((r) => r.rfqNumber && String(r.materialRequisition?._id || r.materialRequisition) === mrId);
    expect(all, "one RFQ after a double click on Save Draft").toHaveLength(1);
    await expect(pillOf(buyer)).toHaveText("Draft");
    await expect(currentStep(buyer)).toHaveAccessibleName("View Send");
    await expect(buyer.getByRole("link", { name: mrNo }).first()).toBeVisible();
  });

  await test.step("Bharat sends it to both suppliers (I will send it myself)", async () => {
    await headBtn(buyer, "Edit").click();
    await headBtn(buyer, "Send to suppliers…").click();
    const send = buyer.getByRole("dialog", { name: /Send RFQ/ });
    await send.getByRole("radio", { name: /I will send it myself/ }).check({ force: true });
    await send.getByRole("button", { name: "Mark as sent" }).dblclick();
    await expect(pillOf(buyer)).toHaveText("Sent");
    await expect(currentStep(buyer)).toHaveAccessibleName("View Responses");
    await expect(noticeOf(buyer)).toContainText("Sent to 2 suppliers");
    const rfq = await bharatApi.get(`/inventory/rfq/${rfqId}`);
    expect(rfq.rfqStatus).toBe("sent");
    await expectActivity(bharatApi, "rfq", rfqId, { name: bharat.name, text: "sent this to 2 suppliers" });
  });

  const recordQuote = async (supplierName, rate, ref) => {
    if (!(await headBtn(buyer, "Record quote…").count())) await headBtn(buyer, "Edit").click();
    await headBtn(buyer, "Record quote…").click();
    const pick = buyer.getByRole("alertdialog", { name: "Whose quote?" });
    const modal = buyer.getByRole("dialog", { name: new RegExp(`Record Quote from ${supplierName}`) });
    await expect(pick.or(modal)).toBeVisible();
    if (await pick.isVisible()) await pick.getByRole("button", { name: supplierName }).click();
    await expect(modal).toBeVisible();
    await modal.getByRole("textbox", { name: "Supplier Ref. No." }).fill(ref);
    await modal.getByRole("textbox", { name: "Valid Until" }).fill(ddmmyyyy(30));
    const line = modal.getByRole("row", { name: /Art Card/ });
    await expect(line.getByRole("spinbutton").nth(0)).toHaveValue(String(TO_BUY));
    await line.getByRole("spinbutton").nth(1).fill(String(rate));
    await modal.getByRole("button", { name: "Save Quote" }).dblclick();
    await expect(modal).toBeHidden();
  };

  await test.step("Bharat records Alpha's quote (₹9.50) and Beta's (₹9.20) as they come by phone", async () => {
    await recordQuote("Alpha Paper House", 9.5, "AP-771");
    await expect(pillOf(buyer)).toHaveText("Quotes coming in");
    await recordQuote("Beta Mills Mumbai", 9.2, "BM-2044");
    await expect(pillOf(buyer)).toHaveText("All quotes in");
    await expect(currentStep(buyer)).toHaveAccessibleName("View Compare");
    const rfq = await bharatApi.get(`/inventory/rfq/${rfqId}`);
    expect(rfq.suppliers.map((s) => s.responseStatus).sort()).toEqual(["quoted", "quoted"]);
    await expectActivity(bharatApi, "rfq", rfqId, { name: bharat.name, text: /recorded a quote from Alpha Paper House · ₹6,726/ });
    await expectActivity(bharatApi, "rfq", rfqId, { name: bharat.name, text: /recorded a quote from Beta Mills Mumbai · ₹6,513\.6/ });
  });

  await test.step("Compare: rates, subtotal, GST (CGST+SGST for Gujarat, IGST for Maharashtra), grand total = API; 'Lowest' on Beta", async () => {
    if (await headBtn(buyer, "Cancel").count()) await headBtn(buyer, "Cancel").click();
    const rfq = await bharatApi.get(`/inventory/rfq/${rfqId}`);
    const quotes = Object.fromEntries(rfq.suppliers.map((s) => [String(s.supplier?._id || s.supplier), s.quoteId]));
    // 600 × ₹9.50 = ₹5,700 + 18% GST ₹1,026 (same state: CGST ₹513 + SGST ₹513) = ₹6,726
    expect(quotes[A]).toMatchObject({ subtotal: 5700, totalGst: 1026, grandTotal: 6726 });
    // 600 × ₹9.20 = ₹5,520 + 18% IGST ₹993.60 = ₹6,513.60
    expect(quotes[B]).toMatchObject({ subtotal: 5520, totalGst: 993.6, grandTotal: 6513.6 });
    const grid = buyer.locator("#rfq-compare");
    await expect(grid.getByRole("row", { name: /Art Card/ })).toContainText("₹9.50");
    await expect(grid.getByRole("row", { name: /Art Card/ })).toContainText("₹9.20");
    await expect(grid.getByRole("row", { name: /^Subtotal/ })).toContainText(`${formatMoney(5700)}`);
    await expect(grid.getByRole("row", { name: /^Subtotal/ })).toContainText(`${formatMoney(5520)}`);
    await expect(grid.getByRole("row", { name: /^GST/ })).toContainText(formatMoney(1026));
    await expect(grid.getByRole("row", { name: /^GST/ })).toContainText(formatMoney(993.6));
    await expect(grid.getByRole("row", { name: /^Grand total/ })).toContainText(formatMoney(6726));
    await expect(grid.getByRole("row", { name: /^Grand total/ })).toContainText(formatMoney(6513.6));
    const head = (name) => grid.getByRole("columnheader").filter({ hasText: name });
    await expect(head("Beta Mills Mumbai")).toContainText("Lowest");
    await expect(head("Alpha Paper House")).not.toContainText("Lowest");
    await expect(head("Alpha Paper House")).toContainText("CGST");
    await expect(head("Beta Mills Mumbai")).toContainText("IGST");
  });

  let csId;
  await test.step("Compare is view-only (no Select): Bharat sends the quotes for Quotation Review", async () => {
    const grid = buyer.locator("#rfq-compare");
    await expect(grid.getByRole("button", { name: "Select", exact: true })).toHaveCount(0);
    await headBtn(buyer, "Send for Quotation Review").click();
    const dialog = buyer.getByRole("alertdialog", { name: /for Quotation Review\?/ });
    await dialog.getByRole("textbox").fill("Beta is lowest; Alpha is in Gujarat");
    await dialog.getByRole("button", { name: "Send for Quotation Review" }).click();
    await expect(dialog).toBeHidden();
    await expect(noticeOf(buyer)).toContainText("Sent for Quotation Review: CS-");
    const rfq = await bharatApi.get(`/inventory/rfq/${rfqId}`);
    csId = idOf(rfq.quotationReview);
    await expectActivity(bharatApi, "rfq", rfqId, { name: bharat.name, text: /sent this for Quotation Review CS-/ });
  });

  const reviewer = await team.page("reviewer");
  await test.step("Rekha selects Alpha (not the lowest) on the review: the dialog says so and a reason is required", async () => {
    await reviewer.goto(`/admin/inventory/quotation-review/${csId}`);
    await expect(pillOf(reviewer)).toHaveText("Pending review");
    const grid = reviewer.locator("#cs-compare");
    await expect(grid.getByRole("row", { name: /^Grand total/ })).toContainText(formatMoney(6726));
    await expect(grid.getByRole("row", { name: /^Grand total/ })).toContainText(formatMoney(6513.6));
    await grid.getByRole("columnheader").filter({ hasText: "Alpha Paper House" }).getByRole("button", { name: "Select", exact: true }).click();
    const choose = reviewer.getByRole("dialog", { name: "Select supplier" });
    await expect(choose).toContainText(formatMoney(6726));
    await expect(choose).toContainText("This is not the lowest quote. Say why it is the better choice.");
    await choose.getByRole("button", { name: "Select supplier" }).click();
    await expect(choose).toBeVisible();
    expect((await bharatApi.get(`/inventory/rfq/${rfqId}`)).awards || []).toEqual([]);
    await choose.getByRole("textbox", { name: "Reason" }).fill("Same-state mill: full GST credit and delivery in two days");
    await choose.getByRole("button", { name: "Select supplier" }).click();
    await expect(choose).toBeHidden();
    await expect(pillOf(reviewer)).toHaveText("Supplier selected");
    const rfq = await bharatApi.get(`/inventory/rfq/${rfqId}`);
    expect(String(rfq.selectedSupplier?._id || rfq.selectedSupplier)).toBe(A);
    expect(rfq.selectionReason).toBe("Same-state mill: full GST credit and delivery in two days");
    await expectActivity(rekhaApi, "quotationReview", csId, { name: rekha.name, text: /Alpha Paper House/ });
  });

  await test.step("Rekha: Send for PO (double click): exactly one draft PO, no number yet; it opens", async () => {
    await headBtn(reviewer, "Send for PO").click();
    const confirm = reviewer.getByRole("alertdialog", { name: "Send for PO?" });
    await expect(confirm).toContainText("without a PO number");
    await confirm.getByRole("button", { name: "Send for PO" }).dblclick();
    await expect(reviewer).toHaveURL(/\/inventory\/purchase-order\/[0-9a-f]{24}$/, { timeout: 15_000 });
    const rfq = await bharatApi.get(`/inventory/rfq/${rfqId}`);
    expect(rfq.purchaseOrders, "one draft PO after a double click").toHaveLength(1);
    expect(rfq.purchaseOrders[0].poNumber).toBeFalsy();
    // The RFQ ends at the send (user decision 2026-10-25); the draft PO is on the review's step 2
    await buyer.reload();
    await expect(pillOf(buyer)).toHaveText("Sent for Quotation Review");
    await buyer.goto(`/admin/inventory/quotation-review/${csId}`);
    const sent = buyer.getByRole("table", { name: "Purchase orders from this review" });
    await expect(sent.getByRole("row", { name: /Draft PO/ })).toContainText(`${PAPER}: Awarded 600 Sheets (ordered 600)`);
    await expect(sent).toContainText(formatMoney(6726));
  });

  // ------------------------------------------------------------------ 4. PO
  let poId; let poNo;
  await test.step("Bharat opens the draft PO: 600 Sheets at ₹9.50, CGST ₹513 + SGST ₹513, total ₹6,726 = API", async () => {
    await buyer.getByRole("table", { name: "Purchase orders from this review" }).getByRole("link", { name: "Draft PO" }).click();
    await expect(buyer).toHaveURL(/\/inventory\/purchase-order\/[0-9a-f]{24}$/, { timeout: 15_000 });
    poId = buyer.url().split("/").pop();
    await expect(pillOf(buyer)).toHaveText("Draft");
    await expect(buyer.getByRole("heading", { name: "Draft PO" })).toBeVisible();
    const po = await bharatApi.get(`/inventory/purchase-order/${poId}`);
    expect(po).toMatchObject({ poStatus: "draft", subtotal: 5700, cgstAmount: 513, sgstAmount: 513, igstAmount: 0, totalGstAmount: 1026, totalAmount: 6726 });
    expect(po.items[0]).toMatchObject({ itemName: PAPER, quantity: TO_BUY, unit: "Sheets", rate: 9.5, gstPercent: 18 });
    const line = buyer.locator("#po-items tbody tr").first();
    await expect(line).toContainText(PAPER);
    await expect(line).toContainText("600");
    await expect(line).toContainText("₹9.50");
    for (const [label, value] of [["CGST", 513], ["SGST", 513], ["Total GST", 1026], ["Grand Total", 6726]]) {
      await expect(amountRow(buyer, label)).toContainText(formatMoney(value));
    }
    await expect(buyer.getByText("IGST", { exact: true })).toHaveCount(0);
    expect(await headButtons(buyer)).toContain("Edit");
  });

  await test.step("Send to supplier with Mode of transport empty: named in the notice; filled → sent, PO number given", async () => {
    await headBtn(buyer, "Edit").click();
    // Send for PO gave the draft the plant's default (road); taken off, Send names it
    await expect(buyer.getByLabel("Mode of transport")).toHaveValue("road");
    await buyer.getByLabel("Mode of transport").selectOption({ index: 0 });
    await headBtn(buyer, "Send to supplier…").click();
    await expect(noticeOf(buyer)).toContainText("To send this PO, complete: Mode of transport");
    await expect(buyer.getByRole("dialog", { name: /Send the PO to/ })).toHaveCount(0);
    await buyer.getByLabel("Mode of transport").selectOption({ index: 1 });
    await headBtn(buyer, "Send to supplier…").click();
    const dialog = buyer.getByRole("dialog", { name: /Send the PO to/ });
    await expect(dialog).toContainText("The draft gets its PO number now");
    await dialog.getByRole("radio", { name: /I will send it myself/ }).check({ force: true });
    await dialog.getByRole("button", { name: "Mark as sent" }).dblclick();
    await expect(pillOf(buyer)).toHaveText("To Receive");
    const po = await bharatApi.get(`/inventory/purchase-order/${poId}`);
    poNo = po.poNumber;
    expect(poNo).toMatch(/^PO-\d{4}-\d{4}$/);
    expect(po.poStatus).toBe("sent_to_vendor");
    expect(po.modeOfTransport).toBeTruthy();
    expect(po.supplierSnapshot).toMatchObject({ name: "Alpha Paper House", gstNo: "24AAACA1234A1ZQ", state: "Gujarat" });
    await expect(buyer.getByRole("heading", { name: poNo })).toBeVisible();
    await expect(currentStep(buyer)).toHaveAccessibleName("View Sent to supplier");
    await expect(noticeOf(buyer)).toContainText("Goods can be received against it");
    await expectActivity(bharatApi, "po", poId, { name: bharat.name, text: /created this|generated|sent/ });
  });

  // ------------------------------------------------------------------ 5. Gate entry and GRN
  const store = await team.page("storekeeper");
  let gateId; let gateNo; let grnId; let grnNo;
  await test.step("Sanjay (storekeeper) records the lorry at the gate (double click = one entry)", async () => {
    await store.goto("/admin/inventory/gate-entry/create");
    await store.getByRole("combobox", { name: "Purchase Order" }).selectOption({ label: `${poNo} · Alpha Paper House` });
    await store.getByRole("textbox", { name: "Vehicle no." }).fill("GJ01AB4321");
    await store.getByRole("textbox", { name: "Challan no." }).fill("AP-DC-118");
    await store.getByRole("spinbutton", { name: "Packages" }).fill("3");
    await store.getByRole("row", { name: /Art Card/ }).getByRole("spinbutton").fill(String(TO_BUY));
    await store.getByRole("button", { name: "Record at gate" }).dblclick();
    await expect(store).toHaveURL(/\/inventory\/gate-entry$/);
    const gates = rowsOf(await sanjayApi.get("/inventory/gate-entries", { limit: 50 })).filter((g) => String(g.purchaseOrder?._id || g.purchaseOrder) === poId);
    expect(gates, "one gate entry after a double click").toHaveLength(1);
    expect(gates[0]).toMatchObject({ entryStatus: "open", vehicleNumber: "GJ01AB4321", challanNumber: "AP-DC-118" });
    gateId = gates[0]._id; gateNo = gates[0].gateEntryNumber;
    await expect(store.getByRole("row").filter({ hasText: gateNo })).toHaveCount(1);
    await expectActivity(sanjayApi, "gateEntry", gateId, { name: sanjay.name, text: "created this" });
  });

  await test.step("Sanjay makes the GRN from the gate entry: challan prefilled, 600 received into the bin, batch AP-B1 → Send to QC (double click)", async () => {
    await store.goto(`/admin/inventory/gate-entry/edit/${gateId}`);
    await store.getByRole("button", { name: "Make GRN" }).click();
    await expect(store).toHaveURL(/\/inventory\/grn\/new\?/);
    await expect(store.getByRole("textbox", { name: "Challan Number" })).toHaveValue("AP-DC-118");
    const row = store.getByRole("row", { name: /Art Card/ });
    await expect(row.getByRole("spinbutton").first()).toHaveValue(String(TO_BUY));
    await row.getByRole("spinbutton").nth(1).fill(String(TO_BUY));
    await row.getByRole("textbox", { name: /^Batch/ }).fill("AP-B1");
    await row.getByRole("button", { name: "Select location" }).click();
    await store.getByRole("menuitem", { name: seed.bin.name }).click();
    // The form saves the draft; it is sent to Quality Check from its page (owner 2026-11-16: no Send to QC on the form)
    await store.getByRole("button", { name: "Save Draft" }).dblclick();
    await expect(store).toHaveURL(/\/inventory\/grn\/[0-9a-f]{24}$/, { timeout: 15_000 });
    await store.getByRole("button", { name: "Send to QC" }).dblclick();
    await expect(store.getByRole("button", { name: "Open Quality Check" })).toBeVisible({ timeout: 15_000 });
    grnId = store.url().split("/").pop();
    await expect(pillOf(store)).toHaveText("Pending QC");
    const grns = rowsOf(await sanjayApi.get("/inventory/grn", { limit: 50 })).filter((g) => String(g.purchaseOrder?._id || g.purchaseOrder) === poId && g.grnStatus !== "cancelled");
    expect(grns, "one GRN after a double click on Send to QC").toHaveLength(1);
    const grn = await sanjayApi.get(`/inventory/grn/${grnId}`);
    grnNo = grn.grnNumber;
    expect(grn.items[0]).toMatchObject({ itemName: PAPER, receivedQty: TO_BUY, batchNumber: "AP-B1", rate: 9.5 });
    expect(String(grn.gateEntry?._id || grn.gateEntry)).toBe(String(gateId));
    expect(grn.supplierSnapshot?.name).toBe("Alpha Paper House");
    await expect(store.getByRole("button", { name: /Post to stock|Complete QC/ })).toHaveCount(0);
    await expect(store.getByRole("button", { name: "Open Quality Check" })).toBeVisible();
    await expectActivity(sanjayApi, "grn", grnId, { name: sanjay.name, text: "submitted this for quality check" });
  });

  await test.step("Sanjay may not pass his own receipt: Complete QC greyed out with the reason, the API refuses with 403", async () => {
    await store.getByRole("button", { name: "Open Quality Check" }).click();
    await expect(store).toHaveURL(new RegExp(`/inventory/quality-check/${grnId}$`));
    await expect(noticeOf(store)).toContainText(`You received ${grnNo}: only a role with 'QC own receipt' may record its quality check`);
    await expect(headBtn(store, "Complete QC")).toBeDisabled();
    const own = await sanjayApi.try.post(`/inventory/grn/${grnId}/complete-qc`, { items: [{ itemIndex: 0, acceptedQty: TO_BUY, rejectedQty: 0 }] });
    expect(own.status).toBe(403);
    expect(own.message).toContain(`You received ${grnNo}: only a role with 'QC own receipt' may record its quality check`);
  });

  // ------------------------------------------------------------------ 6. QC and posting
  const inspector = await team.page("inspector");
  await test.step("Isha (QC inspector) accepts all 600: QC saved, not posted (she has no post right)", async () => {
    await inspector.goto("/admin/inventory/quality-check");
    await inspector.getByRole("row").filter({ hasText: grnNo }).getByRole("button", { name: grnNo }).click();
    await expect(inspector).toHaveURL(new RegExp(`/inventory/quality-check/${grnId}$`));
    await expect(pillOf(inspector)).toHaveText("Pending QC");
    const line = inspector.getByRole("row", { name: /Art Card/ });
    await line.getByRole("button", { name: `Accept all ${PAPER}` }).click();
    await expect(line).toContainText("600 Sheets");
    await expect(line).toContainText("Accepted");
    await headBtn(inspector, "Complete QC").dblclick();
    await expect(toast(inspector, "not posted to stock")).toBeVisible();
    await expect(pillOf(inspector)).not.toHaveText("Pending QC");
    const grn = await ishaApi.get(`/inventory/grn/${grnId}`);
    expect(grn).toMatchObject({ grnStatus: "qc_passed", postedToInventory: false });
    expect(grn.items[0]).toMatchObject({ acceptedQty: TO_BUY, rejectedQty: 0, qcStatus: "passed" });
    expect(String(grn.qualityCheckedBy?._id || grn.qualityCheckedBy)).toBe(isha.id);
    await expect(noticeOf(inspector)).toContainText(`by ${isha.name}, not posted to stock yet`);
    await expect(headBtn(inspector, "Post to stock")).toHaveCount(0);
    const tryPost = await ishaApi.try.post(`/inventory/grn/${grnId}/post`);
    expect(tryPost.status).toBe(403);
    await expectActivity(ishaApi, "grn", grnId, { name: isha.name, text: "passed the quality check" });
    // Nothing in stock yet beyond the opening 200
    const rows = await mohanApi.stockRows(PAPER);
    expect(rows.reduce((n, r) => n + r.quantity, 0)).toBe(OPENING);
  });

  const manager = await team.page("storeManager");
  await test.step("Mohan (store manager) posts it to stock (double click = posted once)", async () => {
    await manager.goto(`/admin/inventory/quality-check/${grnId}`);
    await expect(headBtn(manager, "Post to stock")).toBeVisible();
    await headBtn(manager, "Post to stock").dblclick();
    await expect(pillOf(manager)).toHaveText("Posted");
    // Nothing waits once posted: no notice (ERP deep dive 2026-12-22), the pill and the right panel say it
    await expect(manager.getByText(`Posted to stock by ${mohan.name}`)).toBeVisible();
    const grn = await mohanApi.get(`/inventory/grn/${grnId}`);
    expect(grn).toMatchObject({ grnStatus: "posted", postedToInventory: true });
    await expectActivity(mohanApi, "grn", grnId, { name: mohan.name, text: "posted this to stock" });
    // Posted once: 200 opening + 600 received, at their own rates (GST is claimed back, not in the value)
    const rows = await mohanApi.stockRows(PAPER);
    expect(rows.reduce((n, r) => n + r.quantity, 0)).toBe(SHEETS);
    const received = rows.find((r) => r.batchNumber === "AP-B1");
    expect(received).toMatchObject({ quantity: TO_BUY, rate: 9.5, value: 5700 });
    const rec = await admin.get("/inventory/stock/reconcile");
    expect(rec.mismatches || []).toEqual([]);
  });

  await test.step("Stock Balance: 800 Sheets worth ₹7,300 (200 × ₹8 + 600 × ₹9.50); the item page lists both lots and the GRN", async () => {
    await manager.goto("/admin/manufacturing/tracking");
    const itemRow = manager.getByRole("row", { name: /Art Card/ });
    await expect(itemRow).toHaveCount(1);
    await expect(itemRow).toContainText("800 Sheets");
    await expect(itemRow).toContainText(formatMoney(7300).replace(".00", ""));
    await itemRow.getByRole("button", { name: "Actions" }).click(); // the row's ⋮ menu
    await manager.locator(".chakra-popover__content:visible").getByRole("button", { name: "View" }).click();
    await expect(manager).toHaveURL(/\/inventory\/stock\/item\//);
    await expect(manager.getByRole("row", { name: /600 Sheets.*Usable/ })).toBeVisible();
    await expect(manager.getByRole("row", { name: /200 Sheets.*Usable/ })).toBeVisible();
    await manager.getByRole("tab", { name: /^Movements/ }).click();
    await expect(manager.getByRole("link", { name: grnNo }).first()).toBeVisible();
  });

  // ------------------------------------------------------------------ 7. The chain afterwards
  await test.step("PO received, gate entry received, MR plan received 600; the links lead GRN → PO → RFQ → MR", async () => {
    const po = await bharatApi.get(`/inventory/purchase-order/${poId}`);
    expect(po.poStatus).toBe("received");
    expect(po.items[0]).toMatchObject({ receivedQty: TO_BUY, pendingQty: 0 });
    expect((await sanjayApi.get(`/inventory/gate-entries/${gateId}`)).entryStatus).toBe("received");
    const plan = await ashaApi.get(`/inventory/material-requisition/${mrId}/rfq-plan`);
    expect(plan.items[0]).toMatchObject({ toRfq: 0 });
    expect(plan.items[0].received ?? plan.items[0].receivedQty).toBe(TO_BUY);

    // Vivek (accounts, read-only rights everywhere) walks the chain back from the PO
    const auditor = await team.page("viewer");
    await auditor.goto(`/admin/inventory/purchase-order/${poId}`);
    await expect(pillOf(auditor)).toHaveText("Completed");
    expect(await headButtons(auditor)).toEqual(["Edit (disabled)"]);
    // The GRN link (the "Goods receipts of this PO" table: no connections box on the PO page, owner 2026-11-16) opens the GRN
    await auditor.getByRole("table", { name: "Goods receipts of this PO" }).getByRole("link", { name: grnNo }).click();
    await expect(auditor).toHaveURL(new RegExp(`/inventory/grn/${grnId}`));
    await expect(auditor.getByRole("heading", { name: grnNo })).toBeVisible();
    await expect(pillOf(auditor)).toHaveText("Posted");
    // The page is complete (its activity loaded) before its side panel is used
    await expect(activityOf(auditor)).toContainText(`${mohan.name} posted this to stock`);
    await expect(activityOf(auditor)).toContainText(`${isha.name} passed the quality check`);
    await expect(activityOf(auditor)).toContainText(`${sanjay.name} submitted this for quality check`);
    // The GRN's Connections sit in the side panel (no Connections tab)
    await expect(auditor.getByRole("tab", { name: "Connections" })).toHaveCount(0);
    const grnLinks = auditor.getByRole("region", { name: "Connections" });
    await expect(grnLinks.getByRole("link", { name: gateNo })).toBeVisible();
    await expect(grnLinks.getByRole("link", { name: poNo })).toBeVisible();
    await grnLinks.getByRole("link", { name: poNo }).click();
    await expect(auditor).toHaveURL(new RegExp(`/inventory/purchase-order/${poId}`));
    // (no MR / RFQ links on the PO page, owner 2026-11-16: the RFQ opened by its address)
    await auditor.goto(`/admin/inventory/vendor-rfq/${rfqId}`);
    await expect(auditor).toHaveURL(new RegExp(`/inventory/vendor-rfq/${rfqId}`));
    await expect(pillOf(auditor)).toHaveText("Sent for Quotation Review");
    await expect(auditor.getByRole("table", { name: "Purchase orders from this RFQ" })).toHaveCount(0);
    await auditor.getByRole("link", { name: mrNo }).first().click();
    await expect(auditor).toHaveURL(new RegExp(`/inventory/material-requisition/${mrId}`));
    await expect(auditor.getByRole("heading", { name: mrNo })).toBeVisible();
  });

  await test.step("Point in time: Review still shows 'Available 0 / To RFQ 600 at review' (the 200 in stock are the job's demand's) although 800 are in stock now", async () => {
    await approver.goto(`/admin/inventory/review/${mrId}`);
    const row = approver.locator("#mr-items").getByRole("row", { name: /Art Card/ });
    await expect(row).toContainText(`at review · ${formatDateTime(reviewedAt)}`);
    await expect(row).toContainText(/Sheets0at review/);
    await expect(row).toContainText(/600/);
    await expect(row).not.toContainText(/now/);
  });

  await test.step("Point in time: Alpha renamed in the supplier master; the PO, its PDF and the GRN keep the name they were made with", async () => {
    await admin.put(`/supplier/${A}`, { supplierName: "Alpha Paper House Pvt Ltd" });
    await buyer.goto(`/admin/inventory/purchase-order/${poId}`);
    // The head's subtitle, and the supplier field of the Draft PO step viewed back
    await expect(headOf(buyer)).toContainText("Alpha Paper House");
    await expect(headOf(buyer)).not.toContainText("Pvt Ltd");
    await buyer.getByRole("button", { name: "View Draft PO" }).click();
    await expect(buyer.locator("[data-field='supplier']")).toContainText("Alpha Paper House");
    await expect(buyer.locator("[data-field='supplier']")).not.toContainText("Pvt Ltd");
    const po = await bharatApi.get(`/inventory/purchase-order/${poId}`);
    expect(po.supplierSnapshot.name).toBe("Alpha Paper House");
    const pdf = await bharatApi.raw(`/inventory/purchase-order/${poId}/pdf`);
    expect(pdf.status).toBe(200);
    expect(pdf.headers["content-type"]).toContain("pdf");
    await store.goto(`/admin/inventory/quality-check/${grnId}`);
    await expect(store.locator("[data-field='supplier']")).toContainText("Alpha Paper House");
    await expect(store.locator("[data-field='supplier']")).not.toContainText("Pvt Ltd");
  });
});
