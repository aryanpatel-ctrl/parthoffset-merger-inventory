/* global process */
/**
 * Paper by sheets and by pallet inside the inventory screens (owner 2027-01-01), by clicking: an MR approved in one click
 * in Review; paper bought by the Kg counted in sheets, pallet by pallet, on the GRN form; checked in Quality Check;
 * put in a rack; moved and confirmed; scanned on a Material Issue; a rack counted; bad sheets for a smaller size; a
 * customer's own paper. Pictures in <PW_OUT>/screens
 */
import path from "node:path";
import { test, expect, pickBin } from "./fixtures";

const day = (n) => new Date(Date.now() + n * 864e5).toLocaleDateString("en-CA", { timeZone: "Asia/Kolkata" });
const idOf = (d) => d.data?._id || d._id;
const shot = async (page, name) => { await page.waitForTimeout(400); await page.screenshot({ path: path.join(process.env.PW_OUT || "test-results", "screens", `pallets-${name}.png`), fullPage: true }); };
const said = (page, words) => expect(page.getByText(words).first()).toBeVisible();
const scan = async (page, id, code) => { await page.getByTestId(id).fill(code); await page.getByTestId(id).press("Enter"); };

test("paper by the Kg: Review, GRN by pallet, QC in sheets, rack, transfer, issue, count, smaller size", async ({ page, pageAs, seed, api }) => {
  test.setTimeout(240_000);
  page.setDefaultTimeout(15_000);
  const errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  const masters = await seed.seedOrderMasters();
  const binB = await seed.seedBin();
  const { id: paperId, name } = masters.paper;

  // Review: one click approves every item, stock first
  const mr = await api.post("/inventory/material-requisition", { origin: "advance_purchase", purpose: { category: "safety_stock", text: "for the e2e run" }, requestingDepartment: "production", requiredDate: day(10), items: [{ itemType: "paper", item: paperId, itemModel: "Paper", itemName: name, quantity: 3000, unit: "Sheets" }] });
  const mrId = idOf(mr);
  await api.post(`/inventory/material-requisition/${mrId}/submit`);
  const boss = await pageAs(seed.approver.token);
  boss.setDefaultTimeout(15_000);
  await boss.goto(`/admin/inventory/review/${mrId}`);
  await expect(boss.getByRole("button", { name: "Approve all" })).toBeVisible({ timeout: 20_000 });
  await shot(boss, "1-review");
  await boss.getByRole("button", { name: "Approve all" }).click();
  await said(boss, /One item is to buy: send for RFQ/);

  // Bought by the Kg
  await api.post(`/inventory/material-requisition/${mrId}/send-for-rfq`).catch(() => {});
  const plan = await api.get(`/inventory/material-requisition/${mrId}/rfq-plan`);
  const kg = Math.round((3000 / plan.items[0].buyUnits.find((u) => u.unit === "Kg").perUnit) * 1000) / 1000;
  const rfqId = idOf(await api.post("/inventory/rfq", { materialRequisition: mrId, validUntil: day(5), suppliers: [{ supplier: masters.millA.id }], items: [{ itemType: "paper", item: paperId, itemName: name, quantity: kg, unit: "Kg", mrItemIndex: 0 }] }));
  await page.goto(`/admin/inventory/vendor-rfq/${rfqId}`);
  await said(page, "Mill One Papers");
  await shot(page, "2-rfq");
  await api.post(`/inventory/rfq/${rfqId}/send`, { sendVia: "manual" });
  const q = await api.post(`/inventory/rfq/${rfqId}/quote`, { supplier: masters.millA.id, validUntil: day(30), items: [{ rfqItemIndex: 0, itemName: name, quotedQty: kg, unit: "Kg", rate: 92, gstPercent: 12 }] });
  const csId = idOf(await api.post(`/inventory/rfq/${rfqId}/send-for-review`, {}));
  await boss.goto(`/admin/inventory/quotation-review/${csId}`);
  await said(boss, name);
  await shot(boss, "3-quotation-review");
  await api.post(`/inventory/quotation-review/${csId}/select`, { awards: [{ rfqItemIndex: 0, quoteId: q.quote?._id ?? idOf(q), quantity: kg }], selectionReason: "only one" });
  await api.post(`/inventory/quotation-review/${csId}/send-for-po`, {});
  const pos = await api.get("/inventory/purchase-order", { limit: 10 });
  const poId = (Array.isArray(pos) ? pos : pos.data)[0]._id;
  await api.put(`/inventory/purchase-order/${poId}`, { expectedDeliveryDate: day(7), modeOfTransport: "road" });
  await api.post(`/inventory/purchase-order/${poId}/send-to-vendor`, { sendVia: "manual" });
  await page.goto(`/admin/inventory/purchase-order/${poId}`);
  await said(page, name);
  await shot(page, "4-po");

  // GRN form: three pallets counted in sheets against one challan
  await page.goto(`/admin/inventory/grn/new?poId=${poId}`);
  const line = page.getByRole("row").filter({ hasText: name });
  await expect(line.first()).toContainText("3,000", { timeout: 20_000 });
  await page.getByRole("textbox", { name: "Challan Number" }).fill("CH-77");
  await page.getByTestId("grn-add-pallet").first().click();
  const counted = page.getByLabel(/^Sheets counted/);
  await expect(counted).toHaveCount(2);
  await counted.nth(0).fill("1500");
  await counted.nth(1).fill("1490");
  await expect(page.getByTestId("grn-pallet-total")).toContainText("2,990");
  for (const pick = page.getByRole("button", { name: "Select location" }); await pick.count();) {
    await pick.first().click();
    await page.getByRole("menuitem", { name: seed.bin.name }).first().click();
  }
  await expect(page.getByText(/\bKg\b/)).toHaveCount(0);
  await shot(page, "5-grn-form");
  await page.getByRole("button", { name: "Save Draft" }).click();
  await expect(page).toHaveURL(/\/inventory\/grn\/[0-9a-f]{24}$/, { timeout: 15_000 });
  const grnId = page.url().split("/").pop();
  await said(page, "1,490 Sheets");
  await shot(page, "6-grn");
  // The draft opens again as it was counted
  await page.getByRole("button", { name: "Edit", exact: true }).click();
  await expect(counted).toHaveCount(2);
  await expect(counted.nth(1)).toHaveValue("1490");
  await page.goBack();
  await page.getByRole("button", { name: "Send to QC" }).click();
  await expect(page.getByTestId("grn-labels")).toBeVisible();
  const number = (await api.get(`/inventory/grn/${grnId}`)).grnNumber;

  // Quality Check: what was ordered is said; ten sheets of the first are damaged, the second does not match
  await page.getByRole("button", { name: "Open Quality Check" }).first().click();
  await expect(page.getByTestId("qc-ordered").first()).toContainText("GSM");
  const rejected = page.getByLabel(`Rejected ${name}`);
  await rejected.nth(0).fill("10");
  await page.getByRole("button", { name: `Reject all ${name}` }).nth(1).click();
  await expect(rejected.nth(1)).toHaveValue("1490");
  await page.getByRole("button", { name: "Complete QC" }).click();
  await said(page, /Choose the rejection reason/);
  await page.getByLabel(`Rejection reason ${name}`).nth(1).selectOption("poor_surface");
  await shot(page, "7-qc");
  await page.getByRole("button", { name: "Complete QC" }).click();
  await expect(page.getByTestId("pallet-racks")).toContainText("1,490 sheets", { timeout: 20_000 });
  await expect(page.getByTestId("after-qc-line-0")).toContainText("10 Sheets to be returned");
  await expect(page.getByTestId("after-qc-line-0")).toContainText("1,490 of 1,500 Sheets");
  const grn = await api.get(`/inventory/grn/${grnId}`);
  expect(grn.items.map((l) => [l.acceptedStockQty, l.rejectedStockQty])).toEqual([[1490, 10], [0, 1490]]);

  // The first rack is made there, and the pallet put in it
  await page.getByTestId("racks-open").click();
  await page.getByTestId("rack-name").fill("Rack A1");
  await page.getByTestId("rack-holds").fill("1");
  await page.getByTestId("rack-add").click();
  await expect(page.getByTestId("racks-dialog").getByRole("cell", { name: "Rack A1" })).toBeVisible();
  await page.getByRole("dialog").getByRole("button", { name: "Close" }).click();
  await expect(page.getByTestId("put-away")).toBeDisabled();
  await page.getByTestId(`rack-of-${number}-P1`).selectOption({ label: "Rack A1 (0 of 1)" });
  await page.getByTestId("put-away").click();
  await said(page, "Put away");
  await expect(page.getByText(/\bKg\b/)).toHaveCount(0);
  await shot(page, "8-racks");
  await page.goto(`/admin/inventory/grn/${grnId}`);
  await expect(page.getByTestId("pallet-racks")).toBeVisible();
  await expect(page.getByText(/\bKg\b/)).toHaveCount(0);
  await shot(page, "9-grn-posted");

  // The rejected pallet is good for a smaller size
  await page.goto(`/admin/inventory/purchase-return/${grn.purchaseReturn._id || grn.purchaseReturn}`);
  await said(page, "1,490 Sheets");
  await expect(page.getByText(/\bKg\b/)).toHaveCount(0);
  await shot(page, "9b-return");
  // A complaint to the supplier from this return: one open at a time; done once cause and correction are written
  await page.getByRole("button", { name: "Actions" }).click();
  await page.getByRole("menuitem", { name: "Supplier complaint…" }).click();
  const complaint = page.getByRole("alertdialog");
  await expect(complaint.getByLabel("Problem")).toHaveValue(new RegExp(name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")));
  await complaint.getByLabel("Problem").fill("The sheets came damp and curled");
  await shot(page, "9c-complaint");
  await complaint.getByRole("button", { name: "Raise" }).click();
  const complaints = page.getByTestId("pr-complaints").last();
  await expect(complaints).toContainText("The sheets came damp and curled");
  await expect(page.getByTestId("complaint-done")).toBeDisabled();
  await page.getByTestId("complaint-edit").click();
  await complaint.getByLabel("Root cause").fill("Carried without a cover");
  await complaint.getByLabel(/^Corrective/).fill("The lot is taken back");
  await complaint.getByLabel(/^Preventive/).fill("A covered truck from now on");
  await complaint.getByRole("button", { name: "Save" }).click();
  await page.getByTestId("complaint-done").click();
  await complaint.getByRole("textbox").fill("The next lot came dry");
  await complaint.getByRole("button", { name: "Done" }).click();
  await expect(complaints).toContainText("Done");
  await expect(page.getByTestId("complaint-edit")).toHaveCount(0);
  await shot(page, "9d-complaint-done");

  await page.getByRole("button", { name: "Actions" }).click();
  await page.getByRole("menuitem", { name: "Use for a smaller size…" }).click();
  await expect(page.getByTestId("smaller-save")).toBeDisabled();
  await page.getByTestId("smaller-line").selectOption({ index: 2 });
  await page.getByTestId("smaller-width").fill("10");
  await page.getByTestId("smaller-length").fill("10");
  await page.getByTestId("smaller-sheets").fill("2");
  await expect(page.getByTestId("smaller-line")).toContainText("1,490 Sheets");
  await shot(page, "10-smaller");
  await page.getByTestId("smaller-save").click();
  await said(page, /2 sheets of 10 × 10 in are in stock/);

  // Stock Transfer: scanned, sent, and ten fewer confirmed there
  await page.goto("/admin/inventory/stock-transfer/create");
  await page.getByRole("combobox", { name: "Purpose" }).selectOption({ label: "Transfer between bins" });
  await pickBin(page.getByRole("combobox", { name: "To bin" }), binB.name);
  await expect(page.getByTestId("transfer-scan")).toBeVisible();
  await page.waitForTimeout(1200);
  await scan(page, "transfer-scan", "NOT-A-PALLET");
  await said(page, "NOT-A-PALLET is not in stock");
  await scan(page, "transfer-scan", `${number}-P1`);
  const qty = page.getByLabel(`Quantity ${number}-P1`);
  await expect(qty).toHaveValue("1490");
  await qty.fill("500");
  await shot(page, "11-transfer");
  await page.getByTestId("transfer-send").click();
  await expect(page).toHaveURL(/\/stock-transfer$/);
  await said(page, "On the way");
  await shot(page, "12-transfers");
  const trfs = await api.get("/inventory/stock-transfers", { limit: 5 });
  const trf = (Array.isArray(trfs) ? trfs : trfs.data).find((t) => t.onWay);
  await page.goto(`/admin/inventory/stock-transfer/edit/${trf._id}`);
  const got = page.getByLabel(new RegExp(`^Arrived ${number}-P1`));
  await expect(got).toHaveValue("500");
  await got.fill("501");
  await expect(page.getByTestId("transfer-received")).toBeDisabled();
  await got.fill("490");
  await shot(page, "13-on-the-way");
  await page.getByTestId("transfer-received").click();
  // Ten fewer came: they stay on the way until someone says where they are; here they never left
  await said(page, /^Part received$/i);
  await expect(got).toHaveValue("10");
  await page.getByTestId("transfer-found").click();
  const why = page.getByRole("alertdialog").or(page.getByRole("dialog"));
  await why.getByRole("textbox").fill("Counted wrong when it was loaded");
  await shot(page, "13b-found-here");
  await why.getByRole("button").last().click();
  await expect(page).toHaveURL(/\/stock-transfer$/);

  // Material Issue: the pallet in the rack is scanned and only that one is taken
  await page.goto(`/admin/manufacturing/material-issue/new?mrId=${mrId}`);
  await page.getByRole("button", { name: "Select Person" }).click();
  await page.getByRole("menuitem", { name: /E2E Admin/ }).click();
  await scan(page, "issue-scan", `${number}-P1`);
  // The part sent has its own number (P1-A), so P1 is in one place only: nothing to choose
  await expect(page.getByTestId("issue-scan-choice")).toHaveCount(0);
  await expect(page.getByTestId(`issue-pallet-${number}-P1`)).toContainText("Rack A1");
  await shot(page, "14-issue");
  expect((await api.reconcile())?.mismatches ?? []).toEqual([]);
  expect(errors).toEqual([]);
});

test("a pallet scanned on a Material Issue; its rack counted", async ({ page, seed, api, apiAs }) => {
  test.setTimeout(150_000);
  for (const [batch, quantity] of [["K1", 60], ["K2", 50]]) await seed.seedStock({ itemName: "Kraft roll", quantity, rate: 10, unit: "Nos", batchNumber: batch });
  const mr = await api.post("/inventory/material-requisition", { origin: "advance_purchase", purpose: { category: "safety_stock", text: "for the e2e run" }, requestingDepartment: "production", requiredDate: day(10), items: [{ itemType: "other", itemName: "Kraft roll", quantity: 40, unit: "Nos" }] });
  await api.post(`/inventory/material-requisition/${idOf(mr)}/submit`);
  await (await apiAs(seed.approver.token)).post(`/inventory/material-requisition/${idOf(mr)}/approve`, { comment: "ok" });
  await page.goto(`/admin/manufacturing/material-issue/new?mrId=${idOf(mr)}`);
  await page.getByRole("button", { name: "Select Person" }).click();
  await page.getByRole("menuitem", { name: /E2E Admin/ }).click();
  await scan(page, "issue-scan", "K2");
  await expect(page.getByTestId("issue-pallet-K2")).toContainText("50");
  const row = page.getByRole("row", { name: /Kraft roll/ });
  await expect(row.getByRole("spinbutton")).toHaveValue("40");
  await expect(page.getByRole("button", { name: "Save Draft" })).toBeDisabled();
  await shot(page, "15-issue-scanned");
  await page.getByRole("button", { name: "Confirm Issue" }).click();
  await expect(page).toHaveURL(/\/manufacturing\/material-issue\/[0-9a-f]{24}$/, { timeout: 15_000 });
  const stock = await api.get("/inventory/stock", { limit: 100, search: "Kraft roll" });
  const left = (Array.isArray(stock) ? stock : stock.data || stock.rows).filter((r) => r.itemName === "Kraft roll" && r.quantity > 0);
  expect(Object.fromEntries(left.map((r) => [r.batchNumber, r.quantity]))).toMatchObject({ K1: 60, K2: 10 });

  // Stock Reconciliation: the rack counted, no system figure shown; five short goes to the approver
  await page.goto("/admin/inventory/stock-adjustment");
  await page.getByTestId("count-a-rack").click();
  await page.getByTestId("count-rack-of").selectOption({ label: `${seed.bin.name}, not in a rack` });
  await expect(page.getByTestId("count-save")).toBeDisabled();
  await page.getByTestId("count-K1").fill("55");
  await page.getByTestId("count-K2").fill("10");
  await shot(page, "16-count");
  await page.getByTestId("count-save").click();
  await said(page, /stock is corrected|the approver sees the difference/);
  await expect(page.getByTestId("count-rack")).toHaveCount(0);
  await expect(page.getByRole("row").nth(1)).toBeVisible();
  await shot(page, "17-reconciliations");
});

test("a customer's own paper: received, checked, its bad sheets and its balance given back", async ({ page, seed }) => {
  test.setTimeout(120_000);
  page.setDefaultTimeout(15_000);
  const errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  const masters = await seed.seedOrderMasters();
  await page.goto("/admin/inventory/grn");
  await page.getByTestId("customer-paper-open").click();
  await page.getByTestId("cp-receive").click();
  await expect(page.getByTestId("cp-save")).toBeDisabled();
  await page.getByTestId("cp-customer").selectOption({ label: masters.client.name });
  const form = page.getByTestId("customer-paper-form");
  await form.getByRole("button", { name: "Choose" }).click();
  // the size stands in the name: papers of one name differ by it
  await page.locator("[role=menuitem]").filter({ hasText: /Art Card - 300 GSM - 23.*36.* - ITC/ }).first().click();
  await page.getByTestId("cp-challan").fill("C-5");
  const store = page.getByTestId("cp-store");
  if (await store.count()) await store.selectOption({ label: seed.bin.name });
  await page.getByTestId("cp-counted-0").fill("300");
  await page.getByTestId("cp-add-pallet").click();
  await page.getByTestId("cp-counted-1").fill("200");
  await shot(page, "18-customer-receive");
  await page.getByTestId("cp-save").click();
  const list = page.getByTestId("customer-paper");
  await expect(list).toContainText("500 sheets");
  await page.getByRole("button", { name: "Check", exact: true }).click();
  const check = page.getByTestId("customer-paper-check");
  await check.getByRole("button", { name: "Matches", exact: true }).first().click();
  await check.getByRole("spinbutton").fill("10");
  await expect(page.getByTestId("cp-check-save")).toBeDisabled();
  await check.getByRole("button", { name: "Does not match" }).nth(1).click();
  await shot(page, "19-customer-check");
  await page.getByTestId("cp-check-save").click();
  await expect(list).toContainText("210");
  await page.getByTestId("customer-paper-tabs").getByText(/To give back/).click();
  await page.getByRole("button", { name: "Bad sheets given back" }).click();
  await expect(page.getByRole("button", { name: "Bad sheets given back" })).toHaveCount(0);
  await page.getByTestId("customer-paper-tabs").getByText("All").click();
  await expect(list).toContainText("210, given back");
  await shot(page, "20-customer-list");
  expect(errors).toEqual([]);
});
