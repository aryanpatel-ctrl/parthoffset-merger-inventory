/**
 * Break tests: the same document open in two windows (same person or two people). One window acts, the other acts
 * later without a reload. The stale window must be refused clearly (no silent overwrite, no crash, no 5xx), and must
 * then show the real state.
 */
import { test, expect, pillOf, day, idOf, rowsOf, headBtn, toastTexts, sentPo } from "../journey/support";
import { draftMr, pendingQcGrn, supplierOf, approvedMr, quotedRfq } from "./helpers";

test.use({ actionTimeout: 15_000 });
const field = (page, name) => page.locator(`[data-field="${name}"]`);
const firstLine = (page) => page.locator("#po-items tbody tr").first();
const errorToasts = async (p) => (await toastTexts(p)).filter((t) => /could not|not saved|not posted|changed|reload|already|cannot|not allowed|refused|error|is fulfilled/i.test(t));

test("MR draft edited in two windows: the stale Save must not silently overwrite the other window's change", async ({ team }) => {
  const ravi = await team.api("requester");
  const mrId = await draftMr(ravi, "Two tab glue", 10);
  const a = await team.page("requester");
  const b = await team.page("requester", { fresh: true });
  for (const p of [a, b]) {
    await p.goto(`/admin/inventory/material-requisition/${mrId}`);
    await headBtn(p, "Edit").click();
  }
  await a.getByPlaceholder("Notes or special instructions").fill("A: deliver to press 2");
  await headBtn(a, "Save").click();
  await expect(headBtn(a, "Submit for approval")).toBeVisible();
  await b.getByPlaceholder("Notes or special instructions").fill("B: deliver to the godown");
  await headBtn(b, "Save").click();
  await b.waitForTimeout(1500);
  const mr = await ravi.get(`/inventory/material-requisition/${mrId}`);
  const shown = await errorToasts(b);
  // Either B was refused with a message (A's text kept), or B knowingly won after a warning; silent overwrite = weakness
  expect(mr.remarks === "A: deliver to press 2" ? "refused" : `overwritten silently (toasts: ${JSON.stringify(shown)})`).toBe("refused");
  expect(shown.join(" ")).toMatch(/changed|reload|meantime/i);
});

test("Draft PO edited in two windows: the stale Save must not put back the old quantity", async ({ page, admin, seed, browser }) => {
  const poId = idOf(await admin.post("/inventory/purchase-order", { supplier: seed.supplier.id, expectedDeliveryDate: day(5), items: [{ itemType: "other", itemName: "Two tab board", quantity: 100, unit: "Kg", rate: 10 }] }));
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  await ctx.addInitScript((t) => window.localStorage.setItem("admin_accessToken", t), seed.token);
  const b = await ctx.newPage();
  for (const p of [page, b]) {
    await p.goto(`/admin/inventory/purchase-order/${poId}`);
    await p.getByRole("button", { name: "Edit", exact: true }).click();
  }
  await firstLine(page).getByLabel("Qty").fill("150");
  await page.getByRole("button", { name: "Save", exact: true }).click();
  await expect(page.getByText("The draft PO is saved").first()).toBeVisible();
  await b.getByLabel("Freight (₹)").fill("77");
  await b.getByRole("button", { name: "Save", exact: true }).click();
  await b.waitForTimeout(1500);
  const po = await admin.get(`/inventory/purchase-order/${poId}`);
  const shown = await errorToasts(b);
  expect(po.items[0].quantity, `stale save put the quantity back (toasts ${JSON.stringify(shown)})`).toBe(150);
  await ctx.close();
});

test("Two inspectors on one QC: the stale window's Complete QC is refused and shows the first result", async ({ team, admin, seed }) => {
  const store = await team.api("storekeeper");
  const { grnId } = await pendingQcGrn({ admin, store, binId: seed.bin.id }, "Two QC glue", { ordered: 100, received: 60 });
  const isha = await team.page("inspector");
  const imran = await team.page("inspector2");
  for (const p of [isha, imran]) await p.goto(`/admin/inventory/quality-check/${grnId}`);
  await isha.getByRole("button", { name: "Accept all Two QC glue" }).click();
  await headBtn(isha, "Complete QC").click();
  await expect(pillOf(isha)).not.toHaveText("Pending QC");
  const row = imran.getByRole("row", { name: /Two QC glue/ });
  await row.getByRole("spinbutton", { name: "Rejected Two QC glue" }).fill("10");
  await row.getByRole("combobox", { name: "Rejection reason Two QC glue" }).selectOption("poor_surface");
  await headBtn(imran, "Complete QC").click();
  await imran.waitForTimeout(1500);
  const grn = await admin.get(`/inventory/grn/${grnId}`);
  expect(grn.items[0]).toMatchObject({ acceptedQty: 60, rejectedQty: 0 });
  expect.soft((await errorToasts(imran)).join(" "), "the refusal says what happened in words (not a raw status)").toMatch(/already|changed|reload|meantime|completed/i);
  await expect(pillOf(imran), "the stale window catches up").not.toHaveText("Pending QC", { timeout: 5000 });
});

test("Post to stock in a stale window after the inspector reset QC: refused, nothing posted, page shows Pending QC", async ({ team, admin, seed }) => {
  const store = await team.api("storekeeper");
  const isha = await team.api("inspector");
  const { grnId } = await pendingQcGrn({ admin, store, binId: seed.bin.id }, "Stale post glue", { ordered: 100, received: 60 });
  await isha.post(`/inventory/grn/${grnId}/complete-qc`, { items: [{ itemIndex: 0, acceptedQty: 60, rejectedQty: 0 }] });
  const m = await team.page("storeManager");
  await m.goto(`/admin/inventory/quality-check/${grnId}`);
  await expect(headBtn(m, "Post to stock")).toBeVisible();
  await isha.post(`/inventory/grn/${grnId}/reset-qc`, { reason: "counted wrong" }).catch(async () => isha.post(`/inventory/grn/${grnId}/reset-qc`));
  expect((await admin.get(`/inventory/grn/${grnId}`)).grnStatus).toBe("pending_qc");
  await headBtn(m, "Post to stock").click();
  await m.waitForTimeout(1500);
  expect(await admin.stockRows("Stale post glue")).toEqual([]);
  expect((await errorToasts(m)).length, "a refusal is shown").toBeGreaterThan(0);
  await expect(pillOf(m), "the stale window catches up").toHaveText("Pending QC", { timeout: 5000 });
});

test("PO cancelled in one window, Send to supplier in the other: refused, page shows Cancelled", async ({ page, admin, seed, browser }) => {
  const poId = idOf(await admin.post("/inventory/purchase-order", { supplier: seed.supplier.id, expectedDeliveryDate: day(5), modeOfTransport: "road", items: [{ itemType: "other", itemName: "Cancel send board", quantity: 10, unit: "Kg", rate: 10 }] }));
  await page.goto(`/admin/inventory/purchase-order/${poId}`);
  await page.getByRole("button", { name: "Edit", exact: true }).click();
  await admin.post(`/inventory/purchase-order/${poId}/cancel`, { reason: "made by mistake" });
  await page.getByRole("button", { name: "Send to supplier…" }).click();
  const dlg = page.getByRole("dialog", { name: /Send the PO to/ });
  if (await dlg.isVisible().catch(() => false)) await dlg.getByRole("button", { name: "Mark as sent" }).click();
  await page.waitForTimeout(1500);
  const po = await admin.get(`/inventory/purchase-order/${poId}`);
  expect(po.poStatus).toBe("cancelled");
  expect((await errorToasts(page)).length).toBeGreaterThan(0);
  await expect(pillOf(page)).toHaveText("Cancelled", { timeout: 5000 });
  void browser;
});

test("MR draft cancelled in one window, Submit for approval in the other: refused, page shows Cancelled", async ({ team }) => {
  const ravi = await team.api("requester");
  const mrId = await draftMr(ravi, "Cancel submit glue", 4);
  const p = await team.page("requester");
  await p.goto(`/admin/inventory/material-requisition/${mrId}`);
  await headBtn(p, "Edit").click();
  await ravi.post(`/inventory/material-requisition/${mrId}/cancel`, { reason: "raised twice by mistake" });
  await headBtn(p, "Submit for approval").click();
  await p.waitForTimeout(1500);
  expect((await ravi.get(`/inventory/material-requisition/${mrId}`)).mrStatus).toBe("cancelled");
  expect((await errorToasts(p)).length).toBeGreaterThan(0);
  await expect(pillOf(p)).toHaveText("Cancelled", { timeout: 5000 });
});

test("RFQ sent for Quotation Review in one window; the other records a quote: refused (quotes are locked in review)", async ({ team, admin }) => {
  const ravi = await team.api("requester");
  const asha = await team.api("approver");
  const bharat = await team.api("buyer");
  const A = await supplierOf(admin, "Lock Alpha Co");
  const B = await supplierOf(admin, "Lock Beta Co");
  const mrId = await approvedMr(ravi, asha, "Lock glue", 10, { send: true });
  const { rfqId } = await quotedRfq(bharat, mrId, "Lock glue", 10, [A, B], [10, null]);
  const p = await team.page("buyer");
  await p.goto(`/admin/inventory/vendor-rfq/${rfqId}`);
  await expect(headBtn(p, "Record quote…")).toBeVisible();
  await bharat.post(`/inventory/rfq/${rfqId}/send-for-review`, {});
  await headBtn(p, "Record quote…").click();
  const modal = p.getByRole("dialog", { name: /Record Quote from Lock Beta Co/ });
  if (await modal.isVisible().catch(() => false)) {
    await modal.getByRole("textbox", { name: "Valid Until" }).fill(new Date(Date.now() + 30 * 864e5).toLocaleDateString("en-GB", { timeZone: "Asia/Kolkata" }));
    await modal.getByRole("row", { name: /Lock glue/ }).getByRole("spinbutton").nth(1).fill("9");
    await modal.getByRole("button", { name: "Save Quote" }).click();
  }
  await p.waitForTimeout(1500);
  const rfq = await bharat.get(`/inventory/rfq/${rfqId}`);
  const beta = rfq.suppliers.find((s) => String(s.supplier?._id || s.supplier) === B);
  expect(beta.responseStatus).toBe("pending");
  await expect(pillOf(p)).toHaveText("Sent for Quotation Review", { timeout: 5000 });
});

test("Material Issue form open in two windows for the whole MR: the second Confirm is refused (never issued twice)", async ({ page, admin, apiAs, seed, browser }) => {
  await seed.seedStock({ itemName: "Two issue kraft", quantity: 100, rate: 10, unit: "Kg", batchNumber: "TI1" });
  const jc = await seed.seedJobCard();
  const mrId = idOf(await admin.post("/inventory/material-requisition", { origin: "job_card", jobCard: jc.id, mrType: "supplementary", supplementaryReason: { category: "wastage", text: "extra for the e2e run" }, requestingDepartment: "production", requiredDate: day(10), items: [{ itemType: "other", itemName: "Two issue kraft", quantity: 30, unit: "Kg" }] }));
  await admin.post(`/inventory/material-requisition/${mrId}/submit`);
  await (await apiAs(seed.approver.token)).post(`/inventory/material-requisition/${mrId}/approve`, { comment: "approved for two windows" });
  await seed.jobCardStage(jc.id, "submitted"); // Material goes to a job submitted to production (F3)
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  await ctx.addInitScript((t) => window.localStorage.setItem("admin_accessToken", t), seed.token);
  const b = await ctx.newPage();
  for (const p of [page, b]) {
    await p.goto("/admin/inventory/material-issue/new");
    await p.getByRole("button", { name: "Select Job Card", exact: true }).click();
    await p.getByRole("menuitem", { name: jc.jobCardNo }).click();
    // The job has its Job Material Demand too: the extra request is picked
    await p.getByRole("button", { name: "Select MR" }).click();
    await p.getByRole("menuitem", { name: /^MR-/ }).click();
    await p.getByRole("button", { name: "Select Person" }).click();
    await p.getByRole("menuitem", { name: /E2E Admin/ }).click();
    await p.getByRole("row", { name: /Two issue kraft/ }).getByRole("spinbutton").fill("30");
  }
  await page.getByRole("button", { name: "Confirm Issue" }).click();
  await expect(page).toHaveURL(/\/inventory\/material-issue\/[0-9a-f]{24}$/);
  await b.getByRole("button", { name: "Confirm Issue" }).click();
  await b.waitForTimeout(2000);
  const issued = rowsOf(await admin.get("/inventory/material-issue", { limit: 50 })).filter((i) => String(i.materialRequisition?._id || i.materialRequisition) === mrId && i.issueStatus !== "cancelled");
  const total = issued.reduce((n, i) => n + i.items.reduce((m, l) => m + (l.issuedQty || 0), 0), 0);
  expect(total, "issued against an MR for 30").toBe(30);
  expect((await errorToasts(b)).length).toBeGreaterThan(0);
  await ctx.close();
});

test("Stock adjustment form opened before stock was used: a decrease of more than is left is refused (no negative stock)", async ({ page, admin, seed, browser }) => {
  const { id: stockId } = await seed.seedStock({ itemName: "Stale gum", quantity: 20, rate: 5, unit: "Kg", batchNumber: "SG1" });
  await page.goto("/admin/inventory/stock-adjustment/new");
  // Stock Reconciliation (the form's default purpose): each line adds or removes
  await page.getByRole("button", { name: "Select reason" }).click();
  await page.getByRole("menuitem", { name: /Damaged/ }).click();
  await page.getByRole("textbox", { name: "Reason Description" }).fill("dried out in the tin");
  await page.getByRole("button", { name: "Add Item" }).click();
  await page.getByRole("button", { name: "Select stock" }).click();
  await page.getByRole("menuitem", { name: /Stale gum/ }).click();
  // Meanwhile 15 of the 20 are used by another adjustment (posted)
  const other = await admin.post("/inventory/adjustments", { adjustmentType: "correction", reasonCode: "damaged", reasonDescription: "used meanwhile", items: [{ itemType: "other", itemName: "Stale gum", inventoryStock: stockId, location: seed.bin.id, batchNumber: "SG1", unit: "Kg", adjustmentQty: -15 }] });
  await admin.post(`/inventory/adjustments/${idOf(other)}/submit`);
  const o = await admin.get(`/inventory/adjustments/${idOf(other)}`);
  if (o.adjustmentStatus === "approved") await admin.post(`/inventory/adjustments/${idOf(other)}/post`);
  expect((await admin.stockRows("Stale gum")).reduce((n, r) => n + r.quantity, 0)).toBe(5);
  await page.getByRole("row", { name: /Stale gum/ }).getByRole("button", { name: /^(Add or remove|Add \+)$/ }).click();
  await page.getByRole("menuitem", { name: /^Remove/ }).click();
  await page.getByRole("row", { name: /Stale gum/ }).getByRole("spinbutton", { name: "Qty" }).fill("10");
  await page.getByRole("button", { name: "Submit for Approval" }).click();
  await page.waitForTimeout(1500);
  if (/stock-adjustment\/[0-9a-f]{24}$/.test(page.url())) {
    const post = page.getByRole("button", { name: "Post to stock" });
    if (await post.count()) { await post.click(); await page.waitForTimeout(1500); }
  }
  const left = (await admin.stockRows("Stale gum")).reduce((n, r) => n + r.quantity, 0);
  expect(left, "stock may not go below zero").toBeGreaterThanOrEqual(0);
  expect(left).toBe(5);
  expect((await admin.get("/inventory/stock/reconcile")).mismatches || []).toEqual([]);
  void browser; void sentPo; void field;
});
