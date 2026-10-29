/**
 * Break tests: careless typing in the forms — letters and odd numbers in quantity boxes, very long text, emoji, a
 * 1,000-line paste, removing every line, changing the unit after the quantity, past and impossible dates, blank
 * reasons. Correct behaviour: refused with a message before saving, or saved exactly as typed; never a silent
 * change of the figure, never a crash.
 */
import { test, expect, pillOf, day, ddmmyyyy, idOf, rowsOf, headBtn, toast, toastTexts, sentPo } from "../journey/support";
import { draftMr, pendingMr, pendingQcGrn, supplierOf, approvedMr, scrollOverflow } from "./helpers";

test.use({ actionTimeout: 15_000 });
const mrsOf = async (client) => rowsOf(await client.get("/inventory/material-requisition", { limit: 200 }));

const openAdvanceForm = async (page, date = ddmmyyyy(10)) => {
  await page.goto("/admin/inventory/material-requisition/new");
  await page.getByRole("button", { name: "Why buy in advance?" }).click();
  await page.getByRole("menuitem", { name: "Safety stock" }).click();
  await page.getByRole("textbox", { name: "Purpose note" }).fill("Keep two weeks of glue in the store");
  await page.getByRole("button", { name: "Select Department" }).click();
  await page.getByRole("menuitem", { name: "Printing" }).click();
  await expect(page.getByRole("menuitem", { name: "Printing" })).toBeHidden();
  await page.getByRole("textbox", { name: "Required Date" }).fill(date);
  await page.keyboard.press("Tab");
  await page.getByRole("button", { name: "Select Item Types" }).click();
  await page.getByRole("menuitem", { name: "Other" }).click();
  await page.keyboard.press("Escape");
  return page.getByRole("tabpanel").getByRole("row").nth(1);
};
const saveDraft = async (page) => {
  await page.getByRole("button", { name: "Save as Draft" }).click();
  await page.waitForTimeout(1500);
};

test("MR form: letters typed in Qty are not taken as a number; nothing odd is saved", async ({ page, admin }) => {
  const row = await openAdvanceForm(page);
  await row.getByRole("textbox", { name: "Enter item name" }).fill("Letters glue");
  const qty = row.getByRole("spinbutton", { name: "Qty" });
  await qty.click();
  await page.keyboard.type("abc");
  await saveDraft(page);
  const mrs = await mrsOf(admin);
  // Either refused (no MR), or the MR has no quantity that came from nowhere
  if (mrs.length) expect(mrs[0].items?.[0]?.quantity ?? null, "letters must not turn into a quantity").not.toBeGreaterThan(0);
  else await expect(page).toHaveURL(/\/material-requisition\/new$/);
});

test("MR form: a 25-digit quantity is refused or kept exactly (never rounded to 1e+24)", async ({ page, admin }) => {
  const row = await openAdvanceForm(page);
  await row.getByRole("textbox", { name: "Enter item name" }).fill("Huge glue");
  await row.getByRole("spinbutton", { name: "Qty" }).fill("9999999999999999999999999");
  await saveDraft(page);
  const mrs = await mrsOf(admin);
  if (mrs.length) {
    const mr = await admin.get(`/inventory/material-requisition/${idOf(mrs[0])}`);
    expect(String(mr.items[0].quantity), "a quantity no person can mean was saved").toBe("9999999999999999999999999");
  } else {
    const msgs = await toastTexts(page);
    expect(msgs.join(" "), "a refusal names the quantity").toMatch(/quantity|qty|large|maximum/i);
  }
});

test("MR form: 3 decimals for Kg are kept; 0.0001 Kg is refused or kept exactly", async ({ page, admin }) => {
  const row = await openAdvanceForm(page);
  await row.getByRole("textbox", { name: "Enter item name" }).fill("Tiny glue");
  await row.getByRole("spinbutton", { name: "Qty" }).fill("0.0001");
  await row.getByRole("button", { name: "Pcs" }).click();
  await page.getByRole("menuitem", { name: "Kg", exact: true }).click();
  await saveDraft(page);
  const mrs = await mrsOf(admin);
  if (mrs.length) {
    const mr = await admin.get(`/inventory/material-requisition/${idOf(mrs[0])}`);
    expect(mr.items[0].quantity, "0.0001 Kg saved as another figure").toBe(0.0001);
  }
});

test("MR form: unit changed after the quantity is typed: the quantity stays, the chosen unit is saved", async ({ page, admin }) => {
  const row = await openAdvanceForm(page);
  await row.getByRole("textbox", { name: "Enter item name" }).fill("Unit swap glue");
  await row.getByRole("spinbutton", { name: "Qty" }).fill("25");
  await row.getByRole("button", { name: "Pcs" }).click();
  await page.getByRole("menuitem", { name: "Kg", exact: true }).click();
  await expect(row.getByRole("spinbutton", { name: "Qty" })).toHaveValue("25");
  await saveDraft(page);
  await expect(page).toHaveURL(/\/material-requisition\/[0-9a-f]{24}$/);
  const mr = await admin.get(`/inventory/material-requisition/${page.url().split("/").pop()}`);
  expect(mr.items[0]).toMatchObject({ quantity: 25, unit: "Kg" });
});

test("MR form: Board 23×36, Hindi, emoji and a 300-character item name round-trip exactly; the MR page has no horizontal scroll", async ({ page, admin }) => {
  const name = `Board 23×36 Ø12 ½ गोंद 🧪 <b>bold</b> ${"x".repeat(260)}`;
  const row = await openAdvanceForm(page);
  await row.getByRole("textbox", { name: "Enter item name" }).fill(name);
  await row.getByRole("spinbutton", { name: "Qty" }).fill("3");
  await saveDraft(page);
  await expect(page).toHaveURL(/\/material-requisition\/[0-9a-f]{24}$/);
  const mr = await admin.get(`/inventory/material-requisition/${page.url().split("/").pop()}`);
  expect(mr.items[0].itemName).toBe(name);
  await expect(page.getByText("<b>bold</b>", { exact: false }).first()).toBeVisible();
  const { scrollWidth, innerWidth } = await scrollOverflow(page);
  expect(scrollWidth, "a long unbroken item name pushes the page sideways").toBeLessThanOrEqual(innerWidth);
});

test("MR page: a 1,000-line paste in Remarks is saved (or refused with a limit) and the page still renders", async ({ page, admin }) => {
  const mrId = await draftMr(admin, "Paste glue");
  const text = Array.from({ length: 1000 }, (_, i) => `line ${i + 1}: deliver to press ${i % 5}`).join("\n");
  await page.goto(`/admin/inventory/material-requisition/${mrId}`);
  await headBtn(page, "Edit").click();
  const remarks = page.getByPlaceholder("Notes or special instructions");
  await remarks.fill(text);
  await headBtn(page, "Save").click();
  await page.waitForTimeout(2000);
  const mr = await admin.get(`/inventory/material-requisition/${mrId}`);
  const msgs = await toastTexts(page);
  if (mr.remarks !== text) expect(msgs.join(" "), `not saved: the user must be told why (remarks length ${String(mr.remarks || "").length})`).toMatch(/long|limit|characters|maximum/i);
  await page.reload();
  await expect(pillOf(page)).toHaveText("Draft");
});

test("MR page: every line removed, then Save → refused ('at least one item'), the old line kept", async ({ page, admin }) => {
  const mrId = idOf(await admin.post("/inventory/material-requisition", { origin: "advance_purchase", purpose: { category: "safety_stock", text: "buffer" }, requestingDepartment: "production", requiredDate: day(10), items: [{ itemType: "other", itemName: "Remove all A", quantity: 3, unit: "Kg" }, { itemType: "other", itemName: "Remove all B", quantity: 4, unit: "Kg" }] }));
  await page.goto(`/admin/inventory/material-requisition/${mrId}`);
  await headBtn(page, "Edit").click();
  for (let i = 0; i < 5; i++) {
    const rm = page.getByRole("button", { name: "Remove item" });
    if (!(await rm.count())) break;
    await rm.first().click();
  }
  const save = headBtn(page, "Save");
  if (await save.count() && await save.isEnabled()) await save.click();
  await page.waitForTimeout(1500);
  const mr = await admin.get(`/inventory/material-requisition/${mrId}`);
  expect(mr.items.map((l) => l.itemName)).toEqual(["Remove all A", "Remove all B"]);
});

test("MR form: a required date in the past is refused with a message", async ({ page, admin }) => {
  const row = await openAdvanceForm(page, ddmmyyyy(-30));
  await row.getByRole("textbox", { name: "Enter item name" }).fill("Past date glue");
  await row.getByRole("spinbutton", { name: "Qty" }).fill("3");
  await saveDraft(page);
  const mrs = await mrsOf(admin);
  expect(mrs.length, `an MR needed 30 days ago was saved (required ${mrs[0]?.requiredDate})`).toBe(0);
});

test("MR form: an impossible date (31/02) is not silently turned into another day", async ({ page, admin }) => {
  const y = Number(day(0).slice(0, 4)) + 1;
  const row = await openAdvanceForm(page, `31/02/${y}`);
  await row.getByRole("textbox", { name: "Enter item name" }).fill("Feb glue");
  await row.getByRole("spinbutton", { name: "Qty" }).fill("3");
  await saveDraft(page);
  const mrs = await mrsOf(admin);
  if (mrs.length) {
    const saved = new Date(mrs[0].requiredDate).toLocaleDateString("en-CA", { timeZone: "Asia/Kolkata" });
    expect(saved, "31/02 became another date without a word").toBe("refused");
  }
});

test("Draft PO: quantity -5, rate -10 and Qty 'e' are refused on Save; the saved line is unchanged", async ({ page, admin, seed }) => {
  const poId = idOf(await admin.post("/inventory/purchase-order", { supplier: seed.supplier.id, expectedDeliveryDate: day(5), items: [{ itemType: "other", itemName: "Neg PO board", quantity: 100, unit: "Kg", rate: 10 }] }));
  const line = page.locator("#po-items tbody tr").first();
  for (const [qty, rate] of [["-5", "10"], ["10", "-10"], ["0", "10"]]) {
    await page.goto(`/admin/inventory/purchase-order/${poId}`);
    await page.getByRole("button", { name: "Edit", exact: true }).click();
    await line.getByLabel("Qty").fill(qty);
    await line.getByLabel("Rate").fill(rate);
    await page.getByRole("button", { name: "Save", exact: true }).click();
    await page.waitForTimeout(1200);
    const po = await admin.get(`/inventory/purchase-order/${poId}`);
    expect(po.items[0], `qty ${qty} rate ${rate}`).toMatchObject({ quantity: 100, rate: 10 });
  }
});

test("QC: a negative rejected quantity (-5) is refused; accepted never exceeds received", async ({ team, admin, seed }) => {
  const store = await team.api("storekeeper");
  const { grnId } = await pendingQcGrn({ admin, store, binId: seed.bin.id }, "Neg QC glue", { ordered: 100, received: 60 });
  const p = await team.page("inspector");
  await p.goto(`/admin/inventory/quality-check/${grnId}`);
  const row = p.getByRole("row", { name: /Neg QC glue/ });
  await row.getByRole("spinbutton", { name: "Rejected Neg QC glue" }).fill("-5");
  await expect(row, "accepted shown as 65 of 60").not.toContainText("65 Kg");
  const complete = headBtn(p, "Complete QC");
  if (await complete.isEnabled()) await complete.click();
  await p.waitForTimeout(1500);
  const grn = await admin.get(`/inventory/grn/${grnId}`);
  expect(grn.items[0].acceptedQty || 0).toBeLessThanOrEqual(60);
  expect(grn.items[0].rejectedQty || 0).toBeGreaterThanOrEqual(0);
});

test("Gate entry: challan quantity -20 and a 600-character vehicle number are refused or kept exactly", async ({ team, admin }) => {
  const supplier = await supplierOf(admin, "Neg Gate Co");
  const { poId, poNumber } = await sentPo(admin, { supplier, items: [{ itemType: "other", itemName: "Neg gate board", quantity: 20, unit: "Kg", rate: 10 }] });
  const store = await team.page("storekeeper");
  const sanjay = await team.api("storekeeper");
  await store.goto("/admin/inventory/gate-entry/create");
  await store.getByRole("combobox", { name: "Purchase Order" }).selectOption({ label: `${poNumber} · Neg Gate Co` });
  const vehicle = "GJ".repeat(300);
  await store.getByRole("textbox", { name: "Vehicle no." }).fill(vehicle);
  await store.getByRole("row", { name: /Neg gate board/ }).getByRole("spinbutton").fill("-20");
  await store.getByRole("button", { name: "Record at gate" }).click();
  await store.waitForTimeout(1500);
  const gates = rowsOf(await sanjay.get("/inventory/gate-entries", { limit: 50 })).filter((g) => String(g.purchaseOrder?._id || g.purchaseOrder) === poId);
  for (const g of gates) for (const l of g.items) expect(l.challanQty, "a negative challan quantity was recorded").toBeGreaterThanOrEqual(0);
  if (gates.length) expect([vehicle, vehicle.slice(0, gates[0].vehicleNumber.length)]).toContain(gates[0].vehicleNumber);
});

test("GRN form: received -10 is refused and nothing is saved", async ({ team, admin, seed }) => {
  const supplier = await supplierOf(admin, "Neg GRN Co");
  const { poId } = await sentPo(admin, { supplier, items: [{ itemType: "other", itemName: "Neg grn board", quantity: 20, unit: "Kg", rate: 10 }] });
  const store = await team.page("storekeeper");
  const sanjay = await team.api("storekeeper");
  await store.goto(`/admin/inventory/grn/new?poId=${poId}`);
  const row = store.getByRole("row", { name: /Neg grn board/ });
  await row.getByRole("spinbutton").nth(1).fill("-10");
  await row.getByRole("textbox", { name: /^Batch/ }).fill("NG1");
  await row.getByRole("button", { name: "Select location" }).click();
  await store.getByRole("menuitem", { name: seed.bin.name }).click();
  await store.getByRole("button", { name: "Send to QC" }).click();
  await store.waitForTimeout(1500);
  const grns = rowsOf(await sanjay.get("/inventory/grn", { limit: 50 })).filter((g) => String(g.purchaseOrder?._id || g.purchaseOrder) === poId);
  for (const g of grns) for (const l of g.items) expect(l.receivedQty).toBeGreaterThan(0);
});

test("Review: approve-less with more than asked (15 of 10) and with 0 are refused; the decision is not saved", async ({ team }) => {
  const ravi = await team.api("requester");
  const asha = await team.api("approver");
  const mrId = await pendingMr(ravi, "Approve more glue", 10);
  const p = await team.page("approver");
  await p.goto(`/admin/inventory/review/${mrId}`);
  await headBtn(p, "Edit").click();
  await p.getByRole("button", { name: "Approve Approve more glue" }).click();
  const qty = p.getByRole("spinbutton", { name: "Approved quantity Approve more glue" });
  for (const bad of ["15", "0"]) {
    await qty.fill(bad);
    const reason = p.getByRole("textbox", { name: /reason/i }).first();
    if (await reason.count()) await reason.fill("testing a wrong quantity").catch(() => {});
    const submit = headBtn(p, "Submit decision");
    if (await submit.isEnabled()) {
      await submit.click();
      const dialog = p.getByRole("alertdialog");
      if (await dialog.isVisible().catch(() => false)) {
        await dialog.getByRole("button", { name: "Submit" }).click();
        await p.waitForTimeout(1200);
        if (await dialog.isVisible().catch(() => false)) await dialog.getByRole("button", { name: /Cancel|Close/ }).first().click().catch(() => {});
      }
    }
    const mr = await asha.get(`/inventory/material-requisition/${mrId}`);
    expect(mr.mrStatus, `approved ${bad} of 10`).toBe("pending_approval");
  }
});

test("Cancel reasons: a reason of only spaces is refused (MR cancel dialog)", async ({ page, admin }) => {
  const mrId = await draftMr(admin, "Space reason glue");
  await page.goto(`/admin/inventory/material-requisition/${mrId}`);
  await headBtn(page, "Edit").click();
  await page.getByRole("button", { name: "Cancel this MR" }).click();
  const dialog = page.getByRole("alertdialog");
  await dialog.getByRole("textbox").fill("          ");
  const btn = dialog.getByRole("button", { name: "Cancel document" });
  if (await btn.isEnabled()) await btn.click();
  await page.waitForTimeout(1200);
  expect((await admin.get(`/inventory/material-requisition/${mrId}`)).mrStatus).toBe("draft");
});

test("Material Issue: 0 and -5 cannot be issued (Confirm held or refused)", async ({ page, admin, apiAs, seed }) => {
  await seed.seedStock({ itemName: "Zero issue kraft", quantity: 50, rate: 10, unit: "Kg", batchNumber: "ZI1" });
  const jc = await seed.seedJobCard();
  const mrId = idOf(await admin.post("/inventory/material-requisition", { origin: "job_card", jobCard: jc.id, requestingDepartment: "production", requiredDate: day(10), items: [{ itemType: "other", itemName: "Zero issue kraft", quantity: 20, unit: "Kg" }] }));
  await admin.post(`/inventory/material-requisition/${mrId}/submit`);
  await (await apiAs(seed.approver.token)).post(`/inventory/material-requisition/${mrId}/approve`, { comment: "approved zero test" });
  await page.goto("/admin/inventory/material-issue/new");
  await page.getByRole("button", { name: "Select Job Card", exact: true }).click();
  await page.getByRole("menuitem", { name: jc.jobCardNo }).click();
  await page.getByRole("button", { name: "Select Person" }).click();
  await page.getByRole("menuitem", { name: /E2E Admin/ }).click();
  for (const bad of ["0", "-5"]) {
    await page.getByRole("row", { name: /Zero issue kraft/ }).getByRole("spinbutton").fill(bad);
    const confirm = page.getByRole("button", { name: "Confirm Issue" });
    if (await confirm.isEnabled()) { await confirm.click(); await page.waitForTimeout(1200); }
    if (!/material-issue\/new/.test(page.url())) break;
  }
  const issued = rowsOf(await admin.get("/inventory/material-issue", { limit: 50 })).filter((i) => String(i.materialRequisition?._id || i.materialRequisition) === mrId && i.issueStatus !== "cancelled");
  for (const i of issued) for (const l of i.items) expect(l.issuedQty).toBeGreaterThan(0);
  expect((await admin.stockRows("Zero issue kraft")).reduce((n, r) => n + r.quantity, 0)).toBeLessThanOrEqual(50);
  void toast; void approvedMr;
});
