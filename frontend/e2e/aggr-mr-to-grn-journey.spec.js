/**
 * Aggressive QA journey through the screens, the way the store / purchase staff walk it:
 *   Purchase Requisition (draft: a job's own material is its demand, and buying goes on a requisition) → MR page Submit (double click) → Review: approve / approve less / hold / reject →
 *   Send for RFQ → buyer Sends back → approver decides again, sends again → RFQ list Create RFQ (two suppliers) →
 *   Save Draft (then browser Back + save again) → Send → two quotes typed in → Compare → Send for Quotation Review →
 *   the reviewer: Select → Undo → Select the other → Send for PO → draft PO: Send with a required field empty, fill, Send → Hold → Resume →
 *   Gate entry → Make GRN → Send to QC.
 * At every page: the pill / current step, the head buttons, the numbers against the API, no console errors, no
 * 5xx, and double clicks on the submit buttons must not make two documents.
 */
import { test, expect, pillOf, noticeOf, API, rowMenu } from "./fixtures";

const day = (n) => new Date(Date.now() + n * 864e5).toLocaleDateString("en-CA", { timeZone: "Asia/Kolkata" });
const ddmmyyyy = (n) => { const [y, m, d] = day(n).split("-"); return `${d}/${m}/${y}`; };
const idOf = (d) => d?.data?._id || d?._id;
const rowsOf = (x) => (Array.isArray(x) ? x : x?.data || x?.rows || []);
const SHOTS = process.env.QA_SHOTS || "test-results/aggr-shots";
const money = (n) => `₹${Number(n).toLocaleString("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

/** Watches a page: console errors, uncaught errors, 5xx and refused (4xx) API calls with the server's message */
const watch = (page, label, log) => {
  // React's development warnings (e.g. findDOMNode from react-input-mask) are kept apart from real errors
  page.on("console", (m) => { if (m.type() === "error") (/^Warning: /.test(m.text()) ? log.devWarnings : log.console).push(`[${label}] ${m.text().slice(0, 160)}`); });
  page.on("pageerror", (e) => log.pageerror.push(`[${label}] ${e.message.slice(0, 300)}`));
  page.on("response", async (r) => {
    const url = r.url();
    if (!url.startsWith(API)) return;
    const s = r.status();
    if (s < 400) return;
    let msg = "";
    try { msg = (await r.json())?.message || ""; } catch { /* not json */ }
    const entry = `[${label}] ${r.request().method()} ${url.replace(API, "")} → ${s} ${msg}`.slice(0, 400);
    if (s >= 500) log.server5xx.push(entry); else log.refused.push(entry);
  });
};

/** The document head (DocHeader: the sticky bar with the h1) */
const headOf = (page) => page.locator("[data-print-hide='true']").filter({ has: page.locator("h1") }).first();
const headBtn = (page, name) => headOf(page).getByRole("button", { name, exact: true });
/** The head's visible buttons */
const headButtons = async (page) => {
  const head = headOf(page);
  const names = await head.getByRole("button").evaluateAll((els) => els.filter((e) => e.offsetParent !== null).map((e) => (e.getAttribute("aria-label") || e.textContent || "").trim() + (e.disabled ? " (disabled)" : "")));
  return names.filter(Boolean);
};

/** Toast texts currently shown (Chakra toasts) */
const toasts = async (page) => page.locator(".chakra-alert").evaluateAll((els) => els.map((e) => e.textContent.trim()).filter(Boolean)).catch(() => []);

test.use({ actionTimeout: 15_000 });
let currentLog = null;
test.afterEach(async ({}, testInfo) => {
  if (!currentLog) return;
  await testInfo.attach("journey-log.json", { body: JSON.stringify(currentLog, null, 2), contentType: "application/json" });
  console.log("JOURNEY LOG", JSON.stringify(currentLog, null, 2));
  currentLog = null;
});

test("journey: Purchase Requisition → Review → RFQ → PO → Gate entry → GRN → QC, screens checked against the API", async ({ page, pageAs, api, apiAs, seed }, testInfo) => {
  test.setTimeout(300_000);
  const log = { console: [], devWarnings: [], pageerror: [], server5xx: [], refused: [], heads: [], notes: [] };
  currentLog = log;
  const note = (s) => { log.notes.push(s); console.log(`NOTE: ${s}`); };
  watch(page, "buyer", log);
  const approverApi = await apiAs(seed.approver.token);
  const approver = await pageAs(seed.approver.token);
  watch(approver, "approver", log);
  const head = async (p, where) => {
    await p.waitForLoadState("networkidle").catch(() => {});
    await p.waitForTimeout(400);
    const b = await headButtons(p); log.heads.push(`${where}: ${b.join(" | ")}`); return b;
  };
  const shot = async (p, name) => p.screenshot({ path: `${SHOTS}/${name}.png` }).catch(() => {});

  // Two suppliers that sell "other" items (the Create RFQ form lists suppliers by item type)
  const s1 = idOf(await api.post("/supplier", { supplierName: "Alpha Packaging Supplies", gstRegistrationType: "unregistered", itemTypes: ["other"], status: 1 }));
  const s2 = idOf(await api.post("/supplier", { supplierName: "Beta Board Traders", gstRegistrationType: "unregistered", itemTypes: ["other"], status: 1 }));

  // ------------------------------------------------------------------ 1. Purchase Requisition, submitted from its page
  const created = await api.post("/inventory/material-requisition", {
    origin: "advance_purchase", purpose: { category: "safety_stock", text: "for the journey run" }, requestingDepartment: "production", requiredDate: day(10),
    items: [
      { itemType: "other", itemName: "Journey glue", quantity: 100, unit: "Kg" },
      { itemType: "other", itemName: "Journey tape", quantity: 50, unit: "Nos" },
      { itemType: "other", itemName: "Journey thread", quantity: 10, unit: "Kg" },
      { itemType: "other", itemName: "Journey foil", quantity: 5, unit: "Kg" },
    ],
  });
  const mrId = idOf(created);
  const mrNumber = created.data?.requisitionNo || created.requisitionNo;

  await test.step("MR page: Draft → Submit for approval (double click)", async () => {
    await page.goto(`/admin/inventory/material-requisition/${mrId}`);
    await expect(pillOf(page)).toHaveText("Draft");
    await head(page, "MR draft view");
    for (const [name, qty] of [["Journey glue", "100"], ["Journey tape", "50"], ["Journey thread", "10"], ["Journey foil", "5"]]) {
      await expect(page.getByRole("row", { name: new RegExp(name) }).first()).toContainText(qty);
    }
    await headBtn(page, "Edit").click();
    await head(page, "MR draft edit");
    await page.getByRole("button", { name: "Submit for approval" }).dblclick();
    await expect(pillOf(page)).toHaveText("Submitted for approval");
    const mr = await api.get(`/inventory/material-requisition/${mrId}`);
    expect(mr.mrStatus).toBe("pending_approval");
    const t = await toasts(page);
    if (t.some((x) => /could not|error|fail/i.test(x))) note(`MR double submit showed an error toast: ${t.join(" / ")}`);
    await head(page, "MR submitted");
  });

  // ------------------------------------------------------------------ 2. Review: four decisions
  await test.step("Review: approve, approve less, hold, reject → Submit decision (double click)", async () => {
    await approver.goto(`/admin/inventory/review/${mrId}`);
    await expect(approver.getByRole("button", { name: "View Review" })).toHaveAttribute("aria-current", "step");
    await head(approver, "Review view");
    await approver.getByRole("button", { name: "Edit", exact: true }).click();
    await approver.getByRole("button", { name: "Approve Journey glue" }).click();
    await approver.getByRole("button", { name: "Approve Journey tape" }).click();
    await approver.getByRole("spinbutton", { name: "Approved quantity Journey tape" }).fill("30");
    await approver.getByRole("textbox", { name: "Reason Journey tape" }).fill("thirty is enough for this job");
    await approver.getByRole("button", { name: "Hold Journey thread" }).click();
    await approver.getByRole("button", { name: "Reject Journey foil" }).click();
    await approver.getByRole("textbox", { name: "Reason Journey foil" }).fill("foil not on this job card");
    await head(approver, "Review edit, decided");
    await approver.getByRole("button", { name: "Submit decision" }).click();
    const dialog = approver.getByRole("alertdialog");
    await expect(dialog.getByTestId("decision-summary")).toHaveText("2 approved (1 for less), 1 on hold, 1 rejected");
    await dialog.getByRole("button", { name: "Submit" }).dblclick();
    await expect(dialog).toBeHidden();
    const mr = await api.get(`/inventory/material-requisition/${mrId}`);
    const rev = (n) => mr.items.find((l) => l.itemName === n).review;
    expect(rev("Journey glue")).toMatchObject({ decision: "approved" });
    expect(rev("Journey tape")).toMatchObject({ decision: "approved", approvedQty: 30 });
    expect(rev("Journey thread")).toMatchObject({ decision: "hold" });
    expect(rev("Journey foil")).toMatchObject({ decision: "rejected" });
    // Step 3 Approved (current)
    await expect(approver.getByRole("button", { name: "View Approved" })).toHaveAttribute("aria-current", "step");
    await expect(approver.getByText("Approved items (2)")).toBeVisible();
    await expect(approver.locator("#mr-items").getByRole("row", { name: /Journey tape/ })).toContainText("30");
    // The plan the RFQ side reads
    const plan = await api.get(`/inventory/material-requisition/${mrId}/rfq-plan`);
    expect(plan.items.map((p) => [p.itemName, p.toBuy])).toEqual([["Journey glue", 100], ["Journey tape", 30], ["Journey thread", 0], ["Journey foil", 0]]);
    // The MR's own page (requester side): Partly rejected
    await page.reload();
    await expect(pillOf(page)).toHaveText("Partly rejected");
  });

  await test.step("Review: Send both approved items for RFQ; refresh keeps the state", async () => {
    await approver.getByRole("button", { name: "Edit", exact: true }).click();
    await head(approver, "Review approved edit");
    await approver.getByRole("button", { name: "Send Journey glue for RFQ" }).dblclick();
    await expect(approver.getByRole("button", { name: "Send Journey glue for RFQ" })).toHaveCount(0);
    await approver.getByRole("button", { name: "Send Journey tape for RFQ" }).click();
    await expect(approver.getByRole("button", { name: "Send Journey tape for RFQ" })).toHaveCount(0);
    await approver.reload();
    await expect(approver.getByRole("button", { name: "View Approved" })).toHaveAttribute("aria-current", "step");
    await expect(approver.locator("#mr-items").getByRole("row", { name: /Journey glue/ })).toContainText("Sent");
    await expect(approver.locator("[data-notice]")).toContainText("1 item is on hold");
    const mr = await api.get(`/inventory/material-requisition/${mrId}`);
    expect(mr.items.filter((l) => l.rfqSendPending)).toHaveLength(0);
  });

  // ------------------------------------------------------------------ 3. Buyer sends back; approver re-decides, re-sends
  await test.step("RFQ list: Waiting to buy → Send back (reason) → Review decides again → sends again", async () => {
    await page.goto("/admin/inventory/vendor-rfq?view=waiting");
    const row = page.getByRole("row").filter({ hasText: mrNumber });
    await expect(row).toHaveCount(1);
    // The waiting row offers Create RFQ / Create PO / Send back
    const actions = await rowMenu(page, row);
    await expect(actions.getByRole("button", { name: "Create RFQ" })).toBeVisible();
    await actions.getByRole("button", { name: "Send back" }).click();
    const dialog = page.getByRole("alertdialog");
    // An empty reason must not go through
    const confirm = dialog.getByRole("button", { name: "Send back" });
    if (await confirm.isEnabled()) {
      await confirm.click();
      if (await dialog.isHidden()) note("Send back went through with an EMPTY reason");
    }
    if (await dialog.isVisible()) {
      await dialog.getByRole("textbox").fill("supplier rates changed, confirm the quantities");
      await dialog.getByRole("button", { name: "Send back" }).dblclick();
    }
    await expect(page.getByRole("row").filter({ hasText: mrNumber })).toHaveCount(0);

    await approver.goto(`/admin/inventory/review/${mrId}`);
    await expect(approver.getByText("Waiting for your decision (3)").or(approver.getByText("Waiting for your decision (2)"))).toBeVisible();
    await expect(approver.locator("#mr-held")).toContainText("Sent back by buyer");
    await approver.getByRole("button", { name: "Edit", exact: true }).click();
    await approver.getByRole("button", { name: "Approve Journey glue" }).click();
    await approver.getByRole("button", { name: "Approve Journey tape" }).click();
    await approver.getByRole("spinbutton", { name: "Approved quantity Journey tape" }).fill("40");
    await approver.getByRole("textbox", { name: "Reason Journey tape" }).fill("forty at the new rate");
    await approver.getByRole("button", { name: "Save", exact: true }).click();
    await expect(approver.getByRole("button", { name: "Save", exact: true })).toHaveCount(0);
    await approver.getByRole("button", { name: "Edit", exact: true }).click();
    await approver.getByRole("button", { name: "Send Journey glue for RFQ" }).click();
    await expect(approver.getByRole("button", { name: "Send Journey glue for RFQ" })).toHaveCount(0);
    await approver.getByRole("button", { name: "Send Journey tape for RFQ" }).click();
    await expect(approver.getByRole("button", { name: "Send Journey tape for RFQ" })).toHaveCount(0);
    const plan = await api.get(`/inventory/material-requisition/${mrId}/rfq-plan`);
    expect(plan.items.filter((p) => p.toBuy > 0).map((p) => [p.itemName, p.toBuy])).toEqual([["Journey glue", 100], ["Journey tape", 40]]);
    // The figures on screen after the second decision (approved 40 of 50)
    await approver.reload();
    const tapeRow = approver.locator("#mr-items").getByRole("row", { name: /Journey tape/ });
    await expect(tapeRow).toContainText("40");
    await expect(tapeRow).toContainText("Sent");
    await shot(approver, "review-after-resend");
  });

  // ------------------------------------------------------------------ 4. Create RFQ from the waiting row
  let rfqId; let rfqNumber;
  await test.step("RFQ list → Create RFQ: two suppliers, deadline → Save Draft; Back + Save again must not make a second RFQ", async () => {
    await page.goto("/admin/inventory/vendor-rfq?view=waiting");
    await (await rowMenu(page, page.getByRole("row").filter({ hasText: mrNumber }))).getByRole("button", { name: "Create RFQ" }).click();
    await expect(page).toHaveURL(/\/vendor-rfq\/new\?mrId=/);
    await expect(page.getByText("Journey glue").first()).toBeVisible({ timeout: 15_000 });
    // Rejected / held lines must not be offered
    await expect(page.getByText("Journey foil")).toHaveCount(0);
    await expect(page.getByText("Journey thread")).toHaveCount(0);
    // Save with nothing chosen: the form says what is missing
    await page.getByRole("button", { name: /Save Draft/ }).click();
    await expect(page.getByText("At least one supplier is required").first()).toBeVisible();
    await page.getByRole("row", { name: /Alpha Packaging Supplies/ }).click();
    await page.getByRole("row", { name: /Beta Board Traders/ }).click();
    await page.getByPlaceholder("DD/MM/YYYY").first().pressSequentially(ddmmyyyy(5));
    await page.getByRole("button", { name: /Save Draft/ }).dblclick();
    await expect(page).toHaveURL(/\/inventory\/vendor-rfq\/[0-9a-f]{24}$/, { timeout: 15_000 });
    rfqId = page.url().split("/").pop();
    const rfq = await api.get(`/inventory/rfq/${rfqId}`);
    rfqNumber = rfq.rfqNumber;
    expect(rfq.items.map((i) => [i.itemName, i.quantity])).toEqual([["Journey glue", 100], ["Journey tape", 40]]);
    expect(rfq.suppliers).toHaveLength(2);
    const all = rowsOf(await api.get("/inventory/rfq", { limit: 200 })).filter((r) => r.rfqNumber && String(r.materialRequisition?._id || r.materialRequisition) === mrId);
    if (all.length !== 1) note(`Double click on Save Draft made ${all.length} RFQs for the MR`);
    expect(all.length, "one RFQ after a double click on Save Draft").toBe(1);
    await expect(pillOf(page)).toHaveText("Draft");
    await expect(page.getByRole("button", { name: "View Send" })).toHaveAttribute("aria-current", "step");
    await head(page, "RFQ draft view");

    // Browser Back to the form, Save Draft again: the quantities are already in an RFQ
    await page.goBack();
    await expect(page).toHaveURL(/\/vendor-rfq\/new\?mrId=/);
    await page.waitForTimeout(1500);
    const formShowsItems = await page.getByText("Journey glue").count();
    await shot(page, "rfq-form-after-back");
    note(`Create RFQ form after Back: toasts ${(await toasts(page)).join(" / ")}`);
    note(`Back to the Create RFQ form after saving: the form ${formShowsItems ? "still lists the MR items" : "no longer lists the items"}`);
    if (formShowsItems) {
      const saveBtn = page.getByRole("button", { name: /Save Draft/ });
      const supplierRow = page.getByRole("row", { name: /Alpha Packaging Supplies/ });
      if (await supplierRow.count()) await supplierRow.click();
      await page.getByPlaceholder("DD/MM/YYYY").first().pressSequentially(ddmmyyyy(5));
      await saveBtn.click();
      await page.waitForTimeout(1500);
      const after = rowsOf(await api.get("/inventory/rfq", { limit: 200 })).filter((r) => r.rfqNumber && String(r.materialRequisition?._id || r.materialRequisition) === mrId && r.rfqStatus !== "cancelled");
      note(`After Back + Save Draft again: ${after.length} open RFQ(s) for the MR; toasts: ${(await toasts(page)).join(" / ")}`);
      expect.soft(after.length, "Back + Save Draft again must not make a second RFQ for the same quantities").toBe(1);
    }
  });

  // ------------------------------------------------------------------ 5. RFQ page: send, two quotes, compare
  await test.step("RFQ page: Send (double click) → two quotes typed in (double click on Save Quote)", async () => {
    await page.goto(`/admin/inventory/vendor-rfq/${rfqId}`);
    await headBtn(page, "Edit").click();
    await head(page, "RFQ draft edit");
    await page.getByRole("button", { name: "Send to suppliers…" }).click();
    const send = page.getByRole("dialog", { name: /Send RFQ/ });
    await send.getByRole("radio", { name: /I will send it myself/ }).check({ force: true });
    await send.getByRole("button", { name: "Mark as sent" }).dblclick();
    await expect(pillOf(page)).toHaveText("Sent");
    await expect(page.getByRole("button", { name: "View Responses" })).toHaveAttribute("aria-current", "step");
    await head(page, "RFQ sent view");

    const quote = async (supplierName, rates, ref) => {
      // After the first quote the page moves on to step 4 Compare: the next quote is typed in on step 3 Responses
      if (!(await page.getByRole("button", { name: "Record quote…" }).count())) {
        await page.waitForTimeout(800);
        await head(page, "RFQ after 1 quote (before 2nd quote)");
        await page.getByRole("button", { name: "View Responses" }).click();
        if (!(await page.getByRole("button", { name: "Record quote…" }).count())) await headBtn(page, "Edit").click();
      }
      await page.getByRole("button", { name: "Record quote…" }).click();
      // More than one supplier still waiting: the page first asks whose quote it is (wait for either dialog)
      const pick = page.getByRole("alertdialog", { name: "Whose quote?" });
      const modal = page.getByRole("dialog", { name: new RegExp(`Record Quote from ${supplierName}`) });
      await expect(pick.or(modal)).toBeVisible();
      if (await pick.isVisible()) await pick.getByRole("button", { name: supplierName }).click();
      await expect(modal).toBeVisible();
      await modal.getByRole("textbox", { name: "Supplier Ref. No." }).fill(ref);
      await modal.getByRole("textbox", { name: "Valid Until" }).fill(ddmmyyyy(30));
      for (const [item, rate] of Object.entries(rates)) {
        await modal.getByRole("row", { name: new RegExp(item) }).getByRole("spinbutton").nth(1).fill(String(rate));
      }
      await modal.getByRole("button", { name: "Save Quote" }).dblclick();
      await expect(modal).toBeHidden();
    };
    await quote("Alpha Packaging Supplies", { "Journey glue": 12, "Journey tape": 5 }, "A-101");
    await expect(pillOf(page)).toHaveText("Quotes coming in");
    await quote("Beta Board Traders", { "Journey glue": 11, "Journey tape": 6 }, "B-202");
    await expect(pillOf(page)).toHaveText("All quotes in");
    await expect(page.getByRole("button", { name: "View Compare" })).toHaveAttribute("aria-current", "step");
    const rfq = await api.get(`/inventory/rfq/${rfqId}`);
    expect(rfq.suppliers.map((s) => s.responseStatus).sort()).toEqual(["quoted", "quoted"]);
    await page.reload();
    await expect(page.getByText(/recorded a quote from Alpha Packaging Supplies/)).toHaveCount(1);
    await expect(page.getByText(/recorded a quote from Beta Board Traders/)).toHaveCount(1);
  });

  let quotesById = {};
  let csId;
  await test.step("Compare (view-only): totals on screen = API → Send for Quotation Review; the reviewer: Select Alpha → Undo → Select Beta → Send for PO (double click)", async () => {
    const rfq = await api.get(`/inventory/rfq/${rfqId}`);
    const qs = (rfq.suppliers || []).filter((x) => x.quoteId && typeof x.quoteId === "object").map((x) => ({ ...x.quoteId, supplier: x.supplier }));
    note(`quotes from API: ${qs.length}`);
    quotesById = Object.fromEntries(qs.map((q) => [String(q.supplier?._id || q.supplier), q]));
    // Each supplier quoted 100 glue + 40 tape: Alpha 1,200 + 200 = 1,400 before tax; Beta 1,100 + 240 = 1,340
    // After the second quote the page stays on step 3 (viewing) in edit mode: go to Compare
    await head(page, "RFQ after 2nd quote");
    if (await headBtn(page, "Cancel").count()) await headBtn(page, "Cancel").click();
    await page.getByRole("button", { name: "View Compare" }).click();
    await head(page, "RFQ compare (view-only)");
    const grand = page.getByRole("row", { name: /Grand total/ });
    for (const q of qs) await expect(grand).toContainText(money(q.grandTotal));
    expect(qs.map((q) => q.grandTotal).sort()).toEqual([1340, 1400]); // unregistered suppliers: no GST
    if (!qs.length) note("Could not read the quotes back through the API (no quotes list on the RFQ)");
    // Quotation Review on: the buyer compares only; the reviewer selects
    await expect(page.locator("#rfq-compare").getByRole("button", { name: "Select", exact: true })).toHaveCount(0);
    await headBtn(page, "Send for Quotation Review").click();
    await page.getByRole("alertdialog", { name: /for Quotation Review\?/ }).getByRole("button", { name: "Send for Quotation Review" }).click();
    await expect(noticeOf(page)).toContainText("Sent for Quotation Review: CS-");
    csId = String((await api.get(`/inventory/rfq/${rfqId}`)).quotationReview._id);

    const reviewer = approver;
    await reviewer.goto(`/admin/inventory/quotation-review/${csId}`);
    await expect(pillOf(reviewer)).toHaveText("Pending review");
    await head(reviewer, "CS pending review");
    const alphaHead = reviewer.getByRole("columnheader").filter({ hasText: "Alpha Packaging Supplies" });
    await alphaHead.getByRole("button", { name: "Select", exact: true }).click();
    const choose = reviewer.getByRole("dialog", { name: "Select supplier" });
    await choose.getByRole("textbox", { name: "Reason" }).fill("Alpha delivers in two days");
    await choose.getByRole("button", { name: "Select supplier" }).dblclick();
    await expect(choose).toBeHidden();
    await expect(pillOf(reviewer)).toHaveText("Supplier selected");
    expect((await api.get(`/inventory/rfq/${rfqId}`)).selectedSupplier?._id || (await api.get(`/inventory/rfq/${rfqId}`)).selectedSupplier).toBeTruthy();
    await head(reviewer, "CS selected");

    // Undo from the selected supplier's ⋮ menu
    await reviewer.getByRole("button", { name: "Actions for Alpha Packaging Supplies's quotation" }).click();
    await reviewer.getByRole("menuitem", { name: "Undo selection…" }).click();
    const undo = reviewer.getByRole("alertdialog", { name: "Undo the supplier selection?" });
    await undo.getByRole("textbox").fill("Beta matched the delivery time at a lower rate");
    await undo.getByRole("button", { name: "Undo selection" }).dblclick();
    await expect(undo).toBeHidden();
    await expect(pillOf(reviewer)).toHaveText("Pending review");
    expect((await api.get(`/inventory/rfq/${rfqId}`)).awards).toEqual([]);

    const betaHead = reviewer.getByRole("columnheader").filter({ hasText: "Beta Board Traders" });
    await betaHead.getByRole("button", { name: "Select", exact: true }).click();
    await choose.getByRole("textbox", { name: "Reason" }).fill("Lowest total");
    await choose.getByRole("button", { name: "Select supplier" }).click();
    await expect(choose).toBeHidden();
    await expect(pillOf(reviewer)).toHaveText("Supplier selected");
    const sel = await api.get(`/inventory/rfq/${rfqId}`);
    expect(String(sel.selectedSupplier?._id || sel.selectedSupplier)).toBe(String(s2));

    await headBtn(reviewer, "Send for PO").click();
    const confirmPo = reviewer.getByRole("alertdialog", { name: "Send for PO?" });
    await confirmPo.getByRole("button", { name: "Send for PO" }).dblclick();
    // The draft PO opens for the reviewer
    await expect(reviewer).toHaveURL(/\/inventory\/purchase-order\/[0-9a-f]{24}$/, { timeout: 15_000 });
    const after = await api.get(`/inventory/rfq/${rfqId}`);
    expect(after.purchaseOrders, "one draft PO after a double click on Send for PO").toHaveLength(1);
    // The RFQ ends at the send (user decision 2026-10-25); the draft PO is on the review's step 2
    await page.reload();
    await expect(pillOf(page)).toHaveText("Sent for Quotation Review");
    await head(page, "RFQ sent for Quotation Review");
    await page.goto(`/admin/inventory/quotation-review/${csId}`);
  });

  // ------------------------------------------------------------------ 6. PO page
  let poId; let poNumber;
  await test.step("PO: draft → Send with Mode of transport empty → clear message → fill → Send (double click) → Hold → Resume", async () => {
    await page.getByRole("table", { name: "Purchase orders from this review" }).getByRole("link", { name: "Draft PO" }).click();
    await expect(page).toHaveURL(/\/inventory\/purchase-order\/[0-9a-f]{24}$/, { timeout: 15_000 });
    poId = page.url().split("/").pop();
    await expect(pillOf(page)).toHaveText("Draft");
    await head(page, "PO draft view");
    // Browser Back: the RFQ shows Sent for PO (not a stale Compare), then Forward to the PO again
    await page.goBack();
    await expect(pillOf(page)).toHaveText("Sent for PO");
    await page.goForward();
    await expect(pillOf(page)).toHaveText("Draft");
    const po = await api.get(`/inventory/purchase-order/${poId}`);
    expect(po.items.map((i) => [i.itemName, i.quantity, i.rate])).toEqual([["Journey glue", 100, 11], ["Journey tape", 40, 6]]);
    expect(po.totalAmount).toBe(1340);
    // The total on screen = the API's
    await expect(page.getByText(money(po.totalAmount)).first()).toBeVisible();

    // A new PO gets the default mode of transport (a setting): emptied here to see the send check
    await api.put(`/inventory/purchase-order/${poId}`, { modeOfTransport: "" });
    expect((await api.get(`/inventory/purchase-order/${poId}`)).modeOfTransport || "").toBe("");
    await page.reload();
    await headBtn(page, "Edit").click();
    await head(page, "PO draft edit");
    await page.getByRole("button", { name: "Send to supplier…" }).click();
    await expect(noticeOf(page)).toContainText("To send this PO, complete: Mode of transport");
    await expect(page.getByRole("dialog", { name: /Send the PO to/ })).toHaveCount(0);
    await page.getByLabel("Mode of transport").selectOption({ index: 1 });
    await page.getByRole("button", { name: "Send to supplier…" }).click();
    const sendDlg = page.getByRole("dialog", { name: /Send the PO to/ });
    await sendDlg.getByRole("radio", { name: /I will send it myself/ }).check({ force: true });
    await sendDlg.getByRole("button", { name: "Mark as sent" }).dblclick();
    await expect(pillOf(page)).toHaveText("To Receive");
    const sent = await api.get(`/inventory/purchase-order/${poId}`);
    poNumber = sent.poNumber;
    expect(poNumber).toMatch(/^PO-\d{4}-\d{4}$/);
    expect(sent.poStatus).toBe("sent_to_vendor");
    await expect(page.getByRole("heading", { name: poNumber })).toBeVisible();
    await head(page, "PO sent view");

    await headBtn(page, "Edit").click();
    await head(page, "PO sent edit");
    await page.getByRole("button", { name: "Revise…" }).click();
    const revise = page.getByRole("alertdialog");
    note(`PO Revise… dialog: ${(await revise.innerText()).replace(/\s+/g, " ").slice(0, 200)}`);
    await revise.getByRole("button", { name: /Back|Cancel|Close/ }).first().click();
    await expect(revise).toBeHidden();
    expect((await api.get(`/inventory/purchase-order/${poId}`)).poStatus).toBe("sent_to_vendor");
    await page.getByRole("button", { name: "Hold…" }).click();
    const hold = page.getByRole("alertdialog", { name: new RegExp(`Put ${poNumber} on hold`) });
    await hold.getByRole("textbox").fill("Client payment pending");
    await hold.getByRole("button", { name: "Put on hold" }).dblclick();
    await expect(pillOf(page)).toHaveText("On Hold");
    await head(page, "PO on hold");
    await page.reload();
    await expect(pillOf(page)).toHaveText("On Hold");
    await page.getByRole("button", { name: "Resume" }).dblclick();
    await expect(pillOf(page)).toHaveText("To Receive");
    const resumed = await api.get(`/inventory/purchase-order/${poId}`);
    expect(resumed.hold?.active || false).toBe(false);
    expect(resumed.poStatus).toBe("sent_to_vendor");
    await head(page, "PO resumed");
  });

  // ------------------------------------------------------------------ 7. Gate entry → GRN → QC
  await test.step("Gate entry (double click Record) → Make GRN → Send to QC (double click) → Pending QC", async () => {
    await page.goto("/admin/inventory/gate-entry/create");
    await page.getByRole("combobox", { name: "Purchase Order" }).selectOption({ label: `${poNumber} · Beta Board Traders` });
    await page.getByRole("textbox", { name: "Vehicle no." }).fill("GJ01XY9999");
    await page.getByRole("textbox", { name: "Challan no." }).fill("BB-77");
    await page.getByRole("spinbutton", { name: "Packages" }).fill("4");
    await page.getByRole("row", { name: /Journey glue/ }).getByRole("spinbutton").fill("100");
    await page.getByRole("row", { name: /Journey tape/ }).getByRole("spinbutton").fill("40");
    await page.getByRole("button", { name: "Record at gate" }).dblclick();
    await expect(page).toHaveURL(/\/inventory\/gate-entry$/);
    const gates = rowsOf(await api.get("/inventory/gate-entries", { limit: 50 })).filter((g) => String(g.purchaseOrder?._id || g.purchaseOrder) === poId);
    expect(gates.length, "one gate entry after a double click on Record at gate").toBe(1);
    const gate = gates[0];

    await page.goto(`/admin/inventory/gate-entry/edit/${gate._id}`);
    await page.getByRole("button", { name: "Make GRN" }).click();
    await expect(page).toHaveURL(/\/inventory\/grn\/new\?/);
    await expect(page.getByRole("textbox", { name: "Challan Number" })).toHaveValue("BB-77");
    for (const [name, qty, batch] of [["Journey glue", "100", "G1"], ["Journey tape", "40", "T1"]]) {
      const row = page.getByRole("row", { name: new RegExp(name) });
      await expect(row.getByRole("spinbutton").first()).toHaveValue(qty);
      await row.getByRole("spinbutton").nth(1).fill(qty);
      await row.getByRole("textbox", { name: /^Batch/ }).fill(batch);
      await row.getByRole("button", { name: "Select location" }).click();
      await page.getByRole("menuitem", { name: seed.bin.name }).click();
    }
    // The form saves the draft; it is sent to Quality Check from its page (owner 2026-11-16: no Send to QC on the form)
    await page.getByRole("button", { name: "Save Draft" }).dblclick();
    await expect(page).toHaveURL(/\/inventory\/grn\/[0-9a-f]{24}$/, { timeout: 15_000 });
    await page.getByRole("button", { name: "Send to QC" }).dblclick();
    await expect(page.getByRole("button", { name: "Open Quality Check" })).toBeVisible({ timeout: 15_000 });
    const grnId = page.url().split("/").pop();
    await expect(pillOf(page)).toHaveText("Pending QC");
    await head(page, "GRN pending QC");
    await headBtn(page, "Actions").click();
    await page.waitForTimeout(500);
    const grnMenu = await page.getByRole("menuitem").evaluateAll((els) => els.filter((e) => e.offsetParent !== null).map((e) => e.textContent.trim()));
    note(`GRN pending QC › Actions: ${grnMenu.join(" | ")}`);
    await shot(page, "grn-actions-menu");
    await page.keyboard.press("Escape");
    const grns = rowsOf(await api.get("/inventory/grn", { limit: 50 })).filter((g) => String(g.purchaseOrder?._id || g.purchaseOrder) === poId && g.grnStatus !== "cancelled");
    expect(grns.length, "one GRN after a double click on Send to QC").toBe(1);
    const grn = await api.get(`/inventory/grn/${grnId}`);
    expect(grn.items.map((i) => [i.itemName, i.receivedQty])).toEqual([["Journey glue", 100], ["Journey tape", 40]]);
    // The QC page lists it
    await page.getByRole("button", { name: "Open Quality Check" }).click();
    await expect(page).toHaveURL(new RegExp(`/inventory/quality-check/${grnId}$`));
    await expect(page.getByRole("row", { name: /Journey glue/ })).toBeVisible();
    await expect(page.getByRole("row", { name: /Journey tape/ })).toBeVisible();
    expect((await api.get(`/inventory/gate-entries/${gate._id}`)).entryStatus).not.toBe("open");
    // The requester's MR page at the end: still a readable page, the quantities as asked
    await page.goto(`/admin/inventory/material-requisition/${mrId}`);
    note(`MR page at the end: pill "${await pillOf(page).innerText()}", notice "${(await noticeOf(page).allInnerTexts()).join(" ")}"`);
    await shot(page, "mr-page-at-end");
    await page.getByRole("button", { name: "View Submitted for approval" }).click();
    await expect(page.getByRole("row", { name: /Journey glue/ }).first()).toContainText("100");
  });

  // ------------------------------------------------------------------ the page watchers
  expect.soft(log.server5xx, "no 5xx from the API during the journey").toEqual([]);
  expect.soft(log.pageerror, "no uncaught page errors").toEqual([]);
  expect.soft(log.console, "no console errors").toEqual([]);
});

// ====================================================================== stale pages and second tabs
// Two people (or two tabs) on the same document: the page that did not act is stale. Its buttons must either
// still work or be refused with a message a store clerk understands, and the page must show the new state after.

/** An approved MR sent for RFQ with an RFQ sent to two suppliers and both quotes in (all through the API) */
const quotesIn = async (api, apiAs, seed, itemName = "Stale board") => {
  const approverApi = await apiAs(seed.approver.token);
  const a = idOf(await api.post("/supplier", { supplierName: "Stale Alpha Co", gstRegistrationType: "unregistered", itemTypes: ["other"], status: 1 }));
  const b = idOf(await api.post("/supplier", { supplierName: "Stale Beta Co", gstRegistrationType: "unregistered", itemTypes: ["other"], status: 1 }));
  const mr = await api.post("/inventory/material-requisition", { origin: "advance_purchase", purpose: { category: "safety_stock", text: "buffer" }, requestingDepartment: "production", requiredDate: day(10), items: [{ itemType: "other", itemName, quantity: 50, unit: "Kg" }] });
  const mrId = idOf(mr);
  await api.post(`/inventory/material-requisition/${mrId}/submit`);
  await approverApi.post(`/inventory/material-requisition/${mrId}/approve`, { comment: "approved for the e2e run" });
  await approverApi.post(`/inventory/material-requisition/${mrId}/send-for-rfq`).catch(() => {});
  const rfq = await api.post("/inventory/rfq", { materialRequisition: mrId, validUntil: day(5), suppliers: [{ supplier: a }, { supplier: b }], items: [{ itemType: "other", itemName, quantity: 50, unit: "Kg", mrItemIndex: 0 }] });
  const rfqId = idOf(rfq);
  await api.post(`/inventory/rfq/${rfqId}/send`, { sendVia: "manual" });
  const qa = await api.post(`/inventory/rfq/${rfqId}/quote`, { supplier: a, validUntil: day(30), items: [{ rfqItemIndex: 0, itemName, quotedQty: 50, unit: "Kg", rate: 10 }] });
  const qb = await api.post(`/inventory/rfq/${rfqId}/quote`, { supplier: b, validUntil: day(30), items: [{ rfqItemIndex: 0, itemName, quotedQty: 50, unit: "Kg", rate: 9 }] });
  return { mrId, rfqId, a, b, qa: idOf(qa.quote || qa), qb: idOf(qb.quote || qb) };
};

const watchAll = (pages) => {
  const log = { console: [], devWarnings: [], pageerror: [], server5xx: [], refused: [] };
  pages.forEach(([p, label]) => watch(p, label, log));
  return log;
};

// Cause (all three): useDocMutation refetches the document only onSuccess (frontend/src/api/query/hooks.js:261-275);
// a refused action leaves the page showing the old state and the refused button
test("fixed: stale Quotation Review tab — Select after another tab selected: refused clearly and the page shows the selection", async ({ api, apiAs, pageAs, seed, browser }) => {
  const { rfqId, a } = await quotesIn(api, apiAs, seed);
  // The buyer sends it for review; the reviewer (the approver) has it open in two tabs
  const csId = String((await api.post(`/inventory/rfq/${rfqId}/send-for-review`, {}))._id);
  const page = await pageAs(seed.approver.token);
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  await ctx.addInitScript((t) => window.localStorage.setItem("admin_accessToken", t), seed.approver.token);
  const other = await ctx.newPage();
  const log = watchAll([[page, "tab1"], [other, "tab2"]]);
  for (const p of [page, other]) {
    await p.goto(`/admin/inventory/quotation-review/${csId}`);
    await expect(pillOf(p)).toHaveText("Pending review");
  }
  // Tab 2 selects Alpha
  await other.getByRole("columnheader").filter({ hasText: "Stale Alpha Co" }).getByRole("button", { name: "Select", exact: true }).click();
  await other.getByRole("dialog", { name: "Select supplier" }).getByRole("textbox", { name: "Reason" }).fill("Alpha first");
  await other.getByRole("dialog", { name: "Select supplier" }).getByRole("button", { name: "Select supplier" }).click();
  await expect(pillOf(other)).toHaveText("Supplier selected");
  // Tab 1 (stale) still offers Select on Beta: click it
  const staleSelect = page.getByRole("columnheader").filter({ hasText: "Stale Beta Co" }).getByRole("button", { name: "Select", exact: true });
  await expect(staleSelect).toBeVisible();
  await staleSelect.click();
  await page.getByRole("dialog", { name: "Select supplier" }).getByRole("textbox", { name: "Reason" }).fill("Beta cheaper");
  await page.getByRole("dialog", { name: "Select supplier" }).getByRole("button", { name: "Select supplier" }).click();
  await page.waitForTimeout(1500);
  const shown = await toasts(page);
  console.log("STALE CS select toasts:", shown, "refused:", log.refused, "5xx:", log.server5xx);
  const rfq = await api.get(`/inventory/rfq/${rfqId}`);
  // The first selection must stand (no silent overwrite)
  expect(String(rfq.selectedSupplier?._id || rfq.selectedSupplier), "the stale tab must not overwrite the selection made in the other tab").toBe(String(a));
  expect(log.server5xx).toEqual([]);
  // The message names the real reason: a supplier is selected already
  expect.soft(shown.join(" "), "the refusal should say a supplier is already selected").toMatch(/already selected|already chosen|supplier selected|Stale Alpha Co/i);
  await expect(pillOf(page), "the stale tab should show the selection made in the other tab").toHaveText("Supplier selected", { timeout: 5000 });
  await ctx.close();
});

test("fixed: stale PO tab — Send refused clearly ('it is Sent to Supplier') but the page stays 'Draft' with Send to supplier still offered", async ({ page, api, seed, browser }) => {
  const po = await api.post("/inventory/purchase-order", { supplier: seed.supplier.id, expectedDeliveryDate: day(5), modeOfTransport: "road", items: [{ itemType: "other", itemName: "Stale PO board", quantity: 10, unit: "Kg", rate: 10 }] });
  const poId = idOf(po);
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  await ctx.addInitScript((t) => window.localStorage.setItem("admin_accessToken", t), seed.token);
  const other = await ctx.newPage();
  const log = watchAll([[page, "tab1"], [other, "tab2"]]);
  for (const p of [page, other]) {
    await p.goto(`/admin/inventory/purchase-order/${poId}`);
    await expect(pillOf(p)).toHaveText("Draft");
    await headBtn(p, "Edit").click();
  }
  await other.getByRole("button", { name: "Send to supplier…" }).click();
  await other.getByRole("dialog", { name: /Send the PO to/ }).getByRole("button", { name: "Mark as sent" }).click();
  await expect(pillOf(other)).toHaveText("To Receive");
  const number = (await api.get(`/inventory/purchase-order/${poId}`)).poNumber;

  // Stale tab: still a draft on screen, Send to supplier…
  await page.getByRole("button", { name: "Send to supplier…" }).click();
  const dlg = page.getByRole("dialog", { name: /Send the PO to/ });
  if (await dlg.isVisible().catch(() => false)) await dlg.getByRole("button", { name: "Mark as sent" }).click();
  await page.waitForTimeout(1500);
  const shown = await toasts(page);
  console.log("STALE PO send toasts:", shown, "refused:", log.refused, "5xx:", log.server5xx);
  const after = await api.get(`/inventory/purchase-order/${poId}`);
  expect(after.poNumber, "the PO keeps the number it got first").toBe(number);
  expect(log.server5xx).toEqual([]);
  // The stale tab must catch up to the real state
  await expect(pillOf(page), "the stale tab should catch up after the refusal").toHaveText("To Receive", { timeout: 5000 });
  await ctx.close();
});

test("fixed: stale Review tab — item already sent (and in an RFQ): Send for RFQ refused clearly but the button stays on the page", async ({ api, apiAs, pageAs, seed }) => {
  const approverApi = await apiAs(seed.approver.token);
  const mr = await api.post("/inventory/material-requisition", { origin: "advance_purchase", purpose: { category: "safety_stock", text: "buffer" }, requestingDepartment: "production", requiredDate: day(10), items: [{ itemType: "other", itemName: "Stale review glue", quantity: 8, unit: "Kg" }] });
  const mrId = idOf(mr);
  await api.post(`/inventory/material-requisition/${mrId}/submit`);
  await approverApi.post(`/inventory/material-requisition/${mrId}/approve`, { comment: "approved for the e2e run" });
  const tab = await pageAs(seed.approver.token);
  const log = watchAll([[tab, "approver"]]);
  await tab.goto(`/admin/inventory/review/${mrId}`);
  await headBtn(tab, "Edit").click();
  const send = tab.getByRole("button", { name: "Send Stale review glue for RFQ" });
  await expect(send).toBeVisible();
  // Meanwhile: sent (another tab) and an RFQ made by the buyer
  await approverApi.post(`/inventory/material-requisition/${mrId}/send-for-rfq`);
  await api.post("/inventory/rfq", { materialRequisition: mrId, validUntil: day(5), suppliers: [{ supplier: seed.supplier.id }], items: [{ itemType: "other", itemName: "Stale review glue", quantity: 8, unit: "Kg", mrItemIndex: 0 }] });
  await send.click();
  await tab.waitForTimeout(1500);
  const shown = await toasts(tab);
  console.log("STALE review send toasts:", shown, "refused:", log.refused, "5xx:", log.server5xx);
  expect(log.server5xx).toEqual([]);
  const rfqs = rowsOf(await api.get("/inventory/rfq", { limit: 50 })).filter((r) => r.rfqNumber && String(r.materialRequisition?._id || r.materialRequisition) === mrId);
  expect(rfqs).toHaveLength(1);
  await expect(tab.getByRole("button", { name: "Send Stale review glue for RFQ" }), "the refused button should go once the page knows it was sent").toHaveCount(0, { timeout: 5000 });
});

// ====================================================================== wrong figures typed by staff
test("Quote modal: more than the RFQ asks, and a zero rate, are refused with a message before anything is saved", async ({ page, api, apiAs, seed }) => {
  const approverApi = await apiAs(seed.approver.token);
  const mr = await api.post("/inventory/material-requisition", { origin: "advance_purchase", purpose: { category: "safety_stock", text: "buffer" }, requestingDepartment: "production", requiredDate: day(10), items: [{ itemType: "other", itemName: "Typo board", quantity: 50, unit: "Kg" }] });
  const mrId = idOf(mr);
  await api.post(`/inventory/material-requisition/${mrId}/submit`);
  await approverApi.post(`/inventory/material-requisition/${mrId}/approve`, { comment: "approved for the e2e run" });
  await approverApi.post(`/inventory/material-requisition/${mrId}/send-for-rfq`).catch(() => {});
  const rfq = await api.post("/inventory/rfq", { materialRequisition: mrId, validUntil: day(5), suppliers: [{ supplier: seed.supplier.id }], items: [{ itemType: "other", itemName: "Typo board", quantity: 50, unit: "Kg", mrItemIndex: 0 }] });
  const rfqId = idOf(rfq);
  await api.post(`/inventory/rfq/${rfqId}/send`, { sendVia: "manual" });
  const log = watchAll([[page, "buyer"]]);
  await page.goto(`/admin/inventory/vendor-rfq/${rfqId}`);
  await headBtn(page, "Edit").click();
  await page.getByRole("button", { name: "Record quote…" }).click();
  const modal = page.getByRole("dialog", { name: /Record Quote from/ });
  await modal.getByRole("textbox", { name: "Valid Until" }).fill(ddmmyyyy(30));
  const line = modal.getByRole("row", { name: /Typo board/ });
  await line.getByRole("spinbutton").nth(0).fill("500");   // quoted quantity: ten times the RFQ
  await line.getByRole("spinbutton").nth(1).fill("12");
  await modal.getByRole("button", { name: "Save Quote" }).click();
  await page.waitForTimeout(1500);
  const overMsgs = [...(await toasts(page)), ...(await modal.innerText().catch(() => "")).split("\n").filter((t) => /more than|max|exceed|only/i.test(t))];
  console.log("QUOTE over-qty:", overMsgs, "refused:", log.refused);
  const after1 = await api.get(`/inventory/rfq/${rfqId}`);
  expect(after1.suppliers[0].responseStatus, "a quote for 500 against an RFQ for 50 must not be saved").toBe("pending");
  expect(overMsgs.join(" ")).toMatch(/50/);
  // Zero rate
  if (await modal.isVisible()) {
    await line.getByRole("spinbutton").nth(0).fill("50");
    await line.getByRole("spinbutton").nth(1).fill("0");
    await modal.getByRole("button", { name: "Save Quote" }).click();
    await page.waitForTimeout(1500);
    const zero = await api.get(`/inventory/rfq/${rfqId}`);
    console.log("QUOTE zero rate:", zero.suppliers[0].responseStatus, await toasts(page), "refused:", log.refused);
    expect.soft(zero.suppliers[0].responseStatus, "a quote at ₹0 should not be saved as a normal quote").toBe("pending");
  }
  expect(log.server5xx).toEqual([]);
});

test("GRN form: receiving more than the PO (and more than the gate entry) is stopped with a message", async ({ page, api, seed }) => {
  const po = await api.post("/inventory/purchase-order", { supplier: seed.supplier.id, expectedDeliveryDate: day(5), modeOfTransport: "road", items: [{ itemType: "other", itemName: "Over board", quantity: 100, unit: "Kg", rate: 10 }] });
  const poId = idOf(po);
  await api.post(`/inventory/purchase-order/${poId}/send-to-vendor`, { sendVia: "manual" });
  const log = watchAll([[page, "store"]]);
  await page.goto(`/admin/inventory/grn/create?poId=${poId}`);
  const row = page.getByRole("row", { name: /Over board/ });
  await row.getByRole("spinbutton").nth(1).fill("250");
  await row.getByRole("textbox", { name: /^Batch/ }).fill("O1");
  await row.getByRole("button", { name: "Select location" }).click();
  await page.getByRole("menuitem", { name: seed.bin.name }).click();
  await page.getByRole("button", { name: "Save Draft" }).click();
  await page.waitForTimeout(2000);
  const shown = await toasts(page);
  console.log("GRN over-receipt:", shown, "refused:", log.refused, "url:", page.url());
  const grns = rowsOf(await api.get("/inventory/grn", { limit: 50 })).filter((g) => String(g.purchaseOrder?._id || g.purchaseOrder) === poId);
  const received = grns.reduce((n, g) => n + (g.items || []).reduce((m, i) => m + (Number(i.receivedQty) || 0), 0), 0);
  expect(received, "250 received against a PO for 100 must not be saved silently").toBeLessThanOrEqual(100 * 1.1);
  expect(log.server5xx).toEqual([]);
});
