/**
 * Break tests: impatient people triple-click every action button. Exactly one effect must reach the database (one
 * activity entry, one document, stock posted once), and the screen must not answer the extra clicks with an error.
 * `triple` is a real triple click (three mouse clicks at once); `burst` fires three clicks from the page in the
 * same instant (a jittery mouse / a touch screen double tap), before the page can re-render.
 */
import { test, expect, pillOf, day, idOf, rowsOf, headBtn, toastTexts, sentPo, reviewSelect, ddmmyyyy } from "../journey/support";
import { pickBin } from "../fixtures";
import { approvedMr, pendingMr, draftMr, quotedRfq, draftRfq, pendingCs, pendingQcGrn, supplierOf } from "./helpers";

test.use({ actionTimeout: 15_000 });

const triple = (loc) => loc.click({ clickCount: 3 });
const clicksOf = (mode) => (loc) => (mode === "mouse" ? loc.click({ clickCount: 3 }) : loc.evaluate((el) => { el.click(); el.click(); el.click(); }));
const countActivity = async (client, docType, id, re) => (await client.activity(docType, id)).filter((e) => re.test(e.text || "")).length;
/** The 4xx answers seen in the windows (a second click that reached the server) and error toasts */
const extraClickSignals = async (guard, page) => ({ refused: guard.refusals(), toasts: (await toastTexts(page)).filter((t) => /could not|fail|error|already|not allowed|cannot/i.test(t)) });

// Each test runs twice: "mouse" (a real triple click) and "burst" (three clicks in the same instant)
for (const MODE of ["mouse", "burst"]) test.describe(MODE, () => {
const burst = clicksOf(MODE);

test("MR page: triple click on Submit for approval → submitted once, no error", async ({ team, guard }) => {
  const ravi = await team.api("requester");
  const mrId = await draftMr(ravi, "Triple submit glue");
  const p = await team.page("requester");
  await p.goto(`/admin/inventory/material-requisition/${mrId}`);
  await headBtn(p, "Edit").click();
  await burst(headBtn(p, "Submit for approval"));
  await expect(pillOf(p)).toHaveText("Submitted for approval");
  await p.waitForTimeout(1000);
  expect(await countActivity(ravi, "mr", mrId, /submitted this for review/)).toBe(1);
  expect.soft(await extraClickSignals(guard, p)).toEqual({ refused: [], toasts: [] });
});

test("Review: burst on the dialog's Submit → one decision recorded", async ({ team, guard }) => {
  const ravi = await team.api("requester");
  const asha = await team.api("approver");
  const mrId = await pendingMr(ravi, "Burst decide glue", 12);
  const p = await team.page("approver");
  await p.goto(`/admin/inventory/review/${mrId}`);
  await headBtn(p, "Edit").click();
  await p.getByRole("button", { name: "Approve Burst decide glue" }).click();
  await headBtn(p, "Submit decision").click();
  const dialog = p.getByRole("alertdialog");
  await burst(dialog.getByRole("button", { name: "Submit" }));
  await expect(dialog).toBeHidden();
  await p.waitForTimeout(1500);
  const mr = await asha.get(`/inventory/material-requisition/${mrId}`);
  expect(mr.mrStatus).toBe("approved");
  expect(await countActivity(asha, "mr", mrId, /approved/i)).toBe(1);
  expect.soft(await extraClickSignals(guard, p)).toEqual({ refused: [], toasts: [] });
});

test("Review: burst on Send … for RFQ → sent once (one waiting row)", async ({ team, guard }) => {
  const ravi = await team.api("requester");
  const asha = await team.api("approver");
  const bharat = await team.api("buyer");
  const mrId = await approvedMr(ravi, asha, "Burst send glue", 9);
  const p = await team.page("approver");
  await p.goto(`/admin/inventory/review/${mrId}`);
  await headBtn(p, "Edit").click();
  await burst(p.getByRole("button", { name: "Send Burst send glue for RFQ" }));
  await expect(p.getByRole("button", { name: "Send Burst send glue for RFQ" })).toHaveCount(0);
  await p.waitForTimeout(1500);
  const waiting = rowsOf(await bharat.get("/inventory/rfq", { rfqStatus: "waiting_for_rfq", limit: 200 })).filter((r) => String(r.materialRequisition?._id) === mrId);
  expect(waiting).toHaveLength(1);
  expect(await countActivity(asha, "mr", mrId, /sent .*for RFQ|for RFQ/i)).toBe(1);
  expect.soft(await extraClickSignals(guard, p)).toEqual({ refused: [], toasts: [] });
});

test("RFQ: burst on Mark as sent → one send recorded", async ({ team, admin, guard }) => {
  const ravi = await team.api("requester");
  const asha = await team.api("approver");
  const bharat = await team.api("buyer");
  const A = await supplierOf(admin, "Burst RFQ Co");
  const mrId = await approvedMr(ravi, asha, "Burst rfq glue", 10, { send: true });
  const rfqId = await draftRfq(bharat, mrId, "Burst rfq glue", 10, [A]);
  const p = await team.page("buyer");
  await p.goto(`/admin/inventory/vendor-rfq/${rfqId}`);
  await headBtn(p, "Edit").click();
  await headBtn(p, "Send to suppliers…").click();
  const send = p.getByRole("dialog", { name: /Send RFQ/ });
  await send.getByRole("radio", { name: /I will send it myself/ }).check({ force: true });
  await burst(send.getByRole("button", { name: "Mark as sent" }));
  await expect(pillOf(p)).toHaveText("Sent");
  await p.waitForTimeout(1500);
  expect(await countActivity(bharat, "rfq", rfqId, /sent this to/)).toBe(1);
  expect.soft(await extraClickSignals(guard, p)).toEqual({ refused: [], toasts: [] });
});

test("RFQ: burst on Send for Quotation Review → one review (one CS)", async ({ team, admin, guard }) => {
  const ravi = await team.api("requester");
  const asha = await team.api("approver");
  const bharat = await team.api("buyer");
  const A = await supplierOf(admin, "Burst CS Alpha");
  const mrId = await approvedMr(ravi, asha, "Burst cs glue", 10, { send: true });
  const { rfqId } = await quotedRfq(bharat, mrId, "Burst cs glue", 10, [A], [10]);
  const p = await team.page("buyer");
  await p.goto(`/admin/inventory/vendor-rfq/${rfqId}`);
  await headBtn(p, "Send for Quotation Review").click();
  const dialog = p.getByRole("alertdialog", { name: /for Quotation Review\?/ });
  await dialog.getByRole("textbox").fill("only one quote came in");
  await burst(dialog.getByRole("button", { name: "Send for Quotation Review" }));
  await expect(dialog).toBeHidden();
  await p.waitForTimeout(1500);
  expect(await countActivity(bharat, "rfq", rfqId, /sent this for Quotation Review/)).toBe(1);
  expect.soft(await extraClickSignals(guard, p)).toEqual({ refused: [], toasts: [] });
});

test("Quotation Review: burst on Select supplier → one award", async ({ team, admin, guard }) => {
  const ctx = { admin, requester: await team.api("requester"), approver: await team.api("approver"), buyer: await team.api("buyer") };
  const { csId, rfqId } = await pendingCs(ctx, "Burst select");
  const rekha = await team.api("reviewer");
  const p = await team.page("reviewer");
  await p.goto(`/admin/inventory/quotation-review/${csId}`);
  await p.locator("#cs-compare").getByRole("columnheader").filter({ hasText: "Burst select Alpha Co" }).getByRole("button", { name: "Select", exact: true }).click();
  const choose = p.getByRole("dialog", { name: "Select supplier" });
  const reason = choose.getByRole("textbox", { name: "Reason" });
  if (await reason.count()) await reason.fill("lowest quote");
  await burst(choose.getByRole("button", { name: "Select supplier" }));
  await expect(pillOf(p)).toHaveText("Supplier selected");
  await p.waitForTimeout(1500);
  const rfq = await rekha.get(`/inventory/rfq/${rfqId}`);
  expect(rfq.awards || []).toHaveLength(1);
  expect(await countActivity(rekha, "quotationReview", csId, /selected/)).toBe(1);
  expect.soft(await extraClickSignals(guard, p)).toEqual({ refused: [], toasts: [] });
});

test("Quotation Review: burst on Send for PO (confirm) → one draft PO", async ({ team, admin, guard }) => {
  const ctx = { admin, requester: await team.api("requester"), approver: await team.api("approver"), buyer: await team.api("buyer") };
  const { csId, rfqId, quotes } = await pendingCs(ctx, "Burst topo");
  const rekha = await team.api("reviewer");
  await rekha.post(`/inventory/quotation-review/${csId}/select`, { quoteId: quotes[0], selectionReason: "lowest" });
  const p = await team.page("reviewer");
  await p.goto(`/admin/inventory/quotation-review/${csId}`);
  await headBtn(p, "Send for PO").click();
  const confirm = p.getByRole("alertdialog", { name: "Send for PO?" });
  await burst(confirm.getByRole("button", { name: "Send for PO" }));
  await expect(p).toHaveURL(/\/inventory\/purchase-order\/[0-9a-f]{24}$/, { timeout: 15_000 });
  await p.waitForTimeout(1500);
  const rfq = await rekha.get(`/inventory/rfq/${rfqId}`);
  expect(rfq.purchaseOrders).toHaveLength(1);
  expect.soft(await extraClickSignals(guard, p)).toEqual({ refused: [], toasts: [] });
});

test("Create PO (preview from the RFQ list): burst on Confirm → one draft PO", async ({ page, admin, apiAs, seed, guard }) => {
  const mrId = idOf(await admin.post("/inventory/material-requisition", { origin: "advance_purchase", purpose: { category: "safety_stock", text: "burst preview" }, requestingDepartment: "production", requiredDate: day(10), items: [{ itemType: "other", itemName: "Burst preview board", quantity: 40, unit: "Kg" }] }));
  await admin.post(`/inventory/material-requisition/${mrId}/submit`);
  const approver = await apiAs(seed.approver.token);
  await approver.post(`/inventory/material-requisition/${mrId}/approve`, { comment: "approved for the burst" });
  await approver.post(`/inventory/material-requisition/${mrId}/send-for-rfq`);
  // Bought before from the seeded supplier: the preview proposes them
  const earlier = await admin.post("/inventory/purchase-order", { supplier: seed.supplier.id, expectedDeliveryDate: day(5), modeOfTransport: "road", items: [{ itemType: "other", itemName: "Burst preview board", quantity: 5, unit: "Kg", rate: 20 }] });
  await admin.post(`/inventory/purchase-order/${idOf(earlier)}/submit`);
  await page.goto(`/admin/inventory/purchase-order/new-from-mr?mr=${mrId}&itemType=other`);
  await expect(page.getByText(/Not saved yet: nothing is created until you click Confirm/)).toBeVisible({ timeout: 15_000 });
  await burst(page.getByRole("button", { name: "Confirm", exact: true }));
  await expect(page).toHaveURL(/\/purchase-order\/[0-9a-f]{24}/, { timeout: 15_000 });
  await page.waitForTimeout(2000);
  const list = rowsOf(await admin.get("/inventory/purchase-order", { limit: 500 })).filter((p) => String(p.materialRequisition?._id || p.materialRequisition) === mrId);
  expect(list, "draft POs made from the MR after a burst on Confirm").toHaveLength(1);
  expect.soft(await extraClickSignals(guard, page)).toEqual({ refused: [], toasts: [] });
});

test("PO: burst on Mark as sent → one number, the next PO gets the next number (none burnt)", async ({ team, admin, guard }) => {
  const bharat = await team.api("buyer");
  const supplier = await supplierOf(admin, "Burst PO Co");
  const body = { supplier, expectedDeliveryDate: day(5), modeOfTransport: "road", items: [{ itemType: "other", itemName: "Burst PO board", quantity: 5, unit: "Kg", rate: 10 }] };
  const poId = idOf(await bharat.post("/inventory/purchase-order", body));
  const p = await team.page("buyer");
  await p.goto(`/admin/inventory/purchase-order/${poId}`);
  await headBtn(p, "Edit").click();
  await headBtn(p, "Send to supplier…").click();
  const dialog = p.getByRole("dialog", { name: /Send the PO to/ });
  await dialog.getByRole("radio", { name: /I will send it myself/ }).check({ force: true });
  await burst(dialog.getByRole("button", { name: "Mark as sent" }));
  await expect(pillOf(p)).toHaveText("To Receive");
  await p.waitForTimeout(1500);
  const po = await bharat.get(`/inventory/purchase-order/${poId}`);
  expect(await countActivity(bharat, "po", poId, /sent/)).toBe(1);
  const next = idOf(await bharat.post("/inventory/purchase-order", body));
  await bharat.post(`/inventory/purchase-order/${next}/send-to-vendor`, { sendVia: "manual" });
  const n2 = (await bharat.get(`/inventory/purchase-order/${next}`)).poNumber;
  const seq = (n) => Number(String(n).split("-").pop());
  expect(seq(n2) - seq(po.poNumber), `${po.poNumber} then ${n2}`).toBe(1);
  expect.soft(await extraClickSignals(guard, p)).toEqual({ refused: [], toasts: [] });
});

test("Gate entry: burst on Record at gate → one entry", async ({ team, admin, guard }) => {
  const supplier = await supplierOf(admin, "Burst Gate Co");
  const { poId, poNumber } = await sentPo(admin, { supplier, items: [{ itemType: "other", itemName: "Burst gate board", quantity: 20, unit: "Kg", rate: 10 }] });
  const store = await team.page("storekeeper");
  const sanjay = await team.api("storekeeper");
  await store.goto("/admin/inventory/gate-entry/create");
  await store.getByRole("combobox", { name: "Purchase Order" }).selectOption({ label: `${poNumber} · Burst Gate Co` });
  await store.getByRole("textbox", { name: "Vehicle no." }).fill("GJ01BB0001");
  await store.getByRole("row", { name: /Burst gate board/ }).getByRole("spinbutton").fill("20");
  await burst(store.getByRole("button", { name: "Record at gate" }));
  await expect(store).toHaveURL(/\/inventory\/gate-entry$/);
  await store.waitForTimeout(1500);
  const gates = rowsOf(await sanjay.get("/inventory/gate-entries", { limit: 50 })).filter((g) => String(g.purchaseOrder?._id || g.purchaseOrder) === poId);
  expect(gates).toHaveLength(1);
  expect.soft(await extraClickSignals(guard, store)).toEqual({ refused: [], toasts: [] });
});

test("GRN form: burst on Send to QC → one GRN", async ({ team, admin, seed, guard }) => {
  const supplier = await supplierOf(admin, "Burst GRN Co");
  const { poId } = await sentPo(admin, { supplier, items: [{ itemType: "other", itemName: "Burst grn board", quantity: 20, unit: "Kg", rate: 10 }] });
  const store = await team.page("storekeeper");
  const sanjay = await team.api("storekeeper");
  await store.goto(`/admin/inventory/grn/new?poId=${poId}`);
  const row = store.getByRole("row", { name: /Burst grn board/ });
  await row.getByRole("spinbutton").nth(1).fill("20");
  await row.getByRole("textbox", { name: /^Batch/ }).fill("BG1");
  await row.getByRole("button", { name: "Select location" }).click();
  await store.getByRole("menuitem", { name: seed.bin.name }).click();
  await burst(store.getByRole("button", { name: "Save Draft" }));
  await expect(store).toHaveURL(/\/inventory\/grn\/[0-9a-f]{24}$/, { timeout: 15_000 });
  await store.waitForTimeout(1500);
  const grns = rowsOf(await sanjay.get("/inventory/grn", { limit: 50 })).filter((g) => String(g.purchaseOrder?._id || g.purchaseOrder) === poId && g.grnStatus !== "cancelled");
  expect(grns).toHaveLength(1);
  expect.soft(await extraClickSignals(guard, store)).toEqual({ refused: [], toasts: [] });
});

test("QC: burst on Complete QC → one QC entry; then burst on Post to stock → stock once", async ({ team, admin, seed, guard }) => {
  const store = await team.api("storekeeper");
  const { grnId } = await pendingQcGrn({ admin, store, binId: seed.bin.id }, "Burst qc glue", { ordered: 100, received: 60 });
  const isha = await team.api("inspector");
  const p = await team.page("inspector");
  await p.goto(`/admin/inventory/quality-check/${grnId}`);
  await p.getByRole("row", { name: /Burst qc glue/ }).getByRole("button", { name: "Accept all Burst qc glue" }).click();
  await burst(headBtn(p, "Complete QC"));
  await expect(pillOf(p)).not.toHaveText("Pending QC");
  await p.waitForTimeout(1500);
  expect(await countActivity(isha, "grn", grnId, /passed the quality check/)).toBe(1);
  expect.soft(await extraClickSignals(guard, p), "inspector window").toEqual({ refused: [], toasts: [] });

  const m = await team.page("storeManager");
  await m.goto(`/admin/inventory/quality-check/${grnId}`);
  await burst(headBtn(m, "Post to stock"));
  await expect(pillOf(m)).toHaveText("Posted");
  await m.waitForTimeout(1500);
  const rows = await admin.stockRows("Burst qc glue");
  expect(rows.reduce((n, r) => n + r.quantity, 0)).toBe(60);
  expect((await admin.get("/inventory/stock/reconcile")).mismatches || []).toEqual([]);
  expect.soft(await extraClickSignals(guard, m), "store manager window").toEqual({ refused: [], toasts: [] });
});

test("Material Issue: burst on Confirm Issue → one issue, stock out once", async ({ page, admin, apiAs, seed, guard }) => {
  await seed.seedStock({ itemName: "Burst issue kraft", quantity: 100, rate: 10, unit: "Kg", batchNumber: "BU1" });
  const jc = await seed.seedJobCard();
  const mrId = idOf(await admin.post("/inventory/material-requisition", { origin: "job_card", jobCard: jc.id, mrType: "supplementary", supplementaryReason: { category: "wastage", text: "extra for the e2e run" }, requestingDepartment: "production", requiredDate: day(10), items: [{ itemType: "other", itemName: "Burst issue kraft", quantity: 30, unit: "Kg" }] }));
  await admin.post(`/inventory/material-requisition/${mrId}/submit`);
  await (await apiAs(seed.approver.token)).post(`/inventory/material-requisition/${mrId}/approve`, { comment: "approved for the burst" });
  await seed.jobCardStage(jc.id, "submitted"); // Material goes to a job submitted to production (F3)
  await page.goto("/admin/inventory/material-issue/new");
  await page.getByRole("button", { name: "Select Job Card", exact: true }).click();
  await page.getByRole("menuitem", { name: jc.jobCardNo }).click();
  // The job has its Job Material Demand too: the extra request is picked
  await page.getByRole("button", { name: "Select MR" }).click();
  await page.getByRole("menuitem", { name: /^MR-/ }).click();
  await page.getByRole("button", { name: "Select Person" }).click();
  await page.getByRole("menuitem", { name: /E2E Admin/ }).click();
  await page.getByRole("row", { name: /Burst issue kraft/ }).getByRole("spinbutton").fill("10");
  await burst(page.getByRole("button", { name: "Confirm Issue" }));
  await expect(page).toHaveURL(/\/inventory\/material-issue\/[0-9a-f]{24}$/);
  await page.waitForTimeout(2000);
  const all = rowsOf(await admin.get("/inventory/material-issue", { limit: 50 })).filter((i) => String(i.materialRequisition?._id || i.materialRequisition) === mrId && i.issueStatus !== "cancelled");
  expect(all, "issues after a burst on Confirm Issue").toHaveLength(1);
  const rows = await admin.stockRows("Burst issue kraft");
  expect(rows.reduce((n, r) => n + r.quantity, 0)).toBe(90);
  expect.soft(await extraClickSignals(guard, page)).toEqual({ refused: [], toasts: [] });
});

test("Stock Transfer: burst on Post → one transfer", async ({ page, admin, seed, guard }) => {
  await seed.seedStock({ itemName: "Burst move kraft", quantity: 60, rate: 10, unit: "Kg", batchNumber: "BM1" });
  const binB = await seed.seedBin();
  await page.goto("/admin/inventory/stock-transfer/create");
  await page.getByRole("combobox", { name: "Purpose" }).selectOption({ label: "Transfer between bins" });
  await pickBin(page.getByRole("combobox", { name: "From bin" }), seed.bin.name);
  await pickBin(page.getByRole("combobox", { name: "To bin" }), binB.name);
  await page.getByRole("button", { name: "Add a lot" }).click();
  const lot = page.getByRole("row", { name: /Choose a lot/ });
  const label = (await lot.getByRole("option").allTextContents()).find((t) => t.startsWith(`Burst move kraft · ${seed.bin.name} · BM1`));
  await lot.getByRole("combobox").selectOption({ label });
  await page.getByRole("row", { name: /Burst move kraft/ }).getByRole("spinbutton").fill("20");
  await page.getByRole("textbox", { name: "Reason / remarks" }).fill("burst");
  await burst(page.getByRole("button", { name: "Post" }));
  await expect(page).toHaveURL(/\/inventory\/stock-transfer$/);
  await page.waitForTimeout(1500);
  const list = rowsOf(await admin.get("/inventory/stock-transfers", { limit: 20 })).filter((t) => t.transferStatus !== "cancelled");
  expect(list).toHaveLength(1);
  const rows = await admin.stockRows("Burst move kraft");
  expect(rows.filter((r) => (r.locationName || r.location?.fullName) === binB.name).reduce((n, r) => n + r.quantity, 0)).toBe(20);
  expect.soft(await extraClickSignals(guard, page)).toEqual({ refused: [], toasts: [] });
});

test("Stock Adjustment: burst on Submit for Approval, then on Post to stock → one adjustment, posted once", async ({ page, admin, seed, guard }) => {
  await seed.seedStock({ itemName: "Burst gum", quantity: 20, rate: 5, unit: "Kg", batchNumber: "BG1" });
  await page.goto("/admin/inventory/stock-adjustment/new");
  // Stock Reconciliation (the form's default purpose): each line adds or removes
  await page.getByRole("button", { name: "Select reason" }).click();
  await page.getByRole("menuitem", { name: /Damaged/ }).click();
  await page.getByRole("textbox", { name: "Reason Description" }).fill("3 Kg dried out");
  await page.getByRole("button", { name: "Add Item" }).click();
  await page.getByRole("button", { name: "Select stock" }).click();
  await page.getByRole("menuitem", { name: /Burst gum/ }).click();
  await page.getByRole("row", { name: /Burst gum/ }).getByRole("button", { name: /^(Add or remove|Add \+)$/ }).click();
  await page.getByRole("menuitem", { name: /^Remove/ }).click();
  await page.getByRole("row", { name: /Burst gum/ }).getByRole("spinbutton", { name: "Qty" }).fill("3");
  await burst(page.getByRole("button", { name: "Submit for Approval" }));
  await expect(page).toHaveURL(/\/inventory\/stock-adjustment\/[0-9a-f]{24}$/);
  await page.waitForTimeout(1500);
  const adjs = rowsOf(await admin.get("/inventory/adjustments", { limit: 20 })).filter((a) => a.adjustmentStatus !== "cancelled");
  expect(adjs, "adjustments after a burst on Submit").toHaveLength(1);
  await burst(page.getByRole("button", { name: "Post to stock" }));
  await expect(pillOf(page)).toHaveText("Posted");
  await page.waitForTimeout(1500);
  expect((await admin.stockRows("Burst gum")).reduce((n, r) => n + r.quantity, 0)).toBe(17);
  expect.soft(await extraClickSignals(guard, page)).toEqual({ refused: [], toasts: [] });
  void ddmmyyyy;
});
});
