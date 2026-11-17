/**
 * Quality Check, as the inspector (Isha) and the store manager (Mohan) work it: the receiver may not pass his own
 * receipt (unless his role holds the own right 'QC own receipt'), accepted + rejected = received, the rejection reason, a
 * part rejection (quarantine + purchase return at the receipt rate, unchanged by a later PO revision), Reset QC
 * before posting, posting twice at once, a Ream receipt rejected in part (quarantine in Sheets), and the QC time.
 */
import {
  test, expect, pillOf, noticeOf, day, idOf, headBtn, headButtons, toast, expectActivity,
  sentPo, approvedJobCardMr, formatMoney, evidence,
  reviewToPo,
} from "./support";

test.use({ actionTimeout: 15_000 });

const supplierOf = async (admin, supplierName, itemTypes = ["other"]) => idOf(await admin.post("/supplier", { supplierName, itemTypes, gstRegistrationType: "unregistered", status: 1 }));
const line = (itemName, quantity = 100, rate = 10) => ({ itemType: "other", itemName, quantity, unit: "Kg", rate });
/** A PO sent, received by the storekeeper (Sanjay) and sent to QC: { poId, poNo, grnId, grnNo } */
const pendingQc = async ({ admin, store, binId }, itemName, { ordered = 100, received = 60, rate = 10 } = {}) => {
  const supplier = await supplierOf(admin, `${itemName} Supplier`);
  const po = await sentPo(admin, { supplier, items: [line(itemName, ordered, rate)] });
  const grn = await store.post("/inventory/grn", { purchaseOrder: po.poId, receiptDate: day(0), items: [{ poItemIndex: 0, receivedQty: received, storageLocation: binId, batchNumber: "QC1" }] });
  await store.post(`/inventory/grn/${idOf(grn)}/submit-qc`);
  return { poId: po.poId, poNo: po.poNumber, grnId: idOf(grn), grnNo: grn.grnNumber };
};
const qcRow = (page, itemName) => page.getByRole("row", { name: new RegExp(itemName) });

test("The receiver may not pass his own receipt; with the own right 'QC own receipt' on his role (one-person store) he may", async ({ team, admin, seed, control }) => {
  test.info().annotations.push({ type: "proves", description: "Receiver ≠ inspector is enforced on screen and on the server, and only a role with the own right lifts it (no global setting)." });
  const store = await team.api("storekeeper");
  const { grnId, grnNo } = await pendingQc({ admin, store, binId: seed.bin.id }, "Own QC glue");
  const page = await team.page("storekeeper");
  await test.step("Sanjay opens the QC page of his GRN: told someone else inspects it; Complete QC greyed out; the API refuses 403", async () => {
    await page.goto(`/admin/inventory/quality-check/${grnId}`);
    await expect(noticeOf(page)).toHaveText(`You received ${grnNo}: only a role with 'QC own receipt' may record its quality check (the receiver is not the inspector). Ask a QC inspector, or log in as one.`);
    await expect(headBtn(page, "Complete QC")).toBeDisabled();
    const res = await store.try.post(`/inventory/grn/${grnId}/complete-qc`, { items: [{ itemIndex: 0, acceptedQty: 60, rejectedQty: 0 }] });
    expect(res.status).toBe(403);
    expect(res.message).toBe(`You received ${grnNo}: only a role with 'QC own receipt' may record its quality check (the receiver is not the inspector). Ask a QC inspector, or log in as one.`);
  });
  await test.step("The old setting changes nothing: still refused", async () => {
    await control.setting("qc_allow_receiver", true, "stock");
    expect((await store.try.post(`/inventory/grn/${grnId}/complete-qc`, { items: [{ itemIndex: 0, acceptedQty: 60, rejectedQty: 0 }] })).status).toBe(403);
  });
  await test.step("Own right on his role: the same person completes QC from the page (saved; posting waits for someone with the post right)", async () => {
    await control.grant((await team.user("storekeeper")).id, ["grn_qc", "grn_qcOwn"]);
    const fresh = await team.page("storekeeper", { fresh: true });
    await fresh.goto(`/admin/inventory/quality-check/${grnId}`);
    await expect(headBtn(fresh, "Complete QC")).toBeEnabled();
    await qcRow(fresh, "Own QC glue").getByRole("button", { name: "Accept all Own QC glue" }).click();
    await headBtn(fresh, "Complete QC").click();
    await expect(toast(fresh, "not posted to stock")).toBeVisible();
    const grn = await store.get(`/inventory/grn/${grnId}`);
    expect(grn).toMatchObject({ grnStatus: "qc_passed", postedToInventory: false });
  });
});

test("Accepted + rejected = received: the form keeps 'Rejected' within what came; the API refuses a sum that does not add up", async ({ team, admin, seed }) => {
  test.info().annotations.push({ type: "proves", description: "No quantity can appear or vanish at inspection." });
  const store = await team.api("storekeeper");
  const inspector = await team.api("inspector");
  const { grnId } = await pendingQc({ admin, store, binId: seed.bin.id }, "Sum glue");
  const page = await team.page("inspector");
  await page.goto(`/admin/inventory/quality-check/${grnId}`);
  const row = qcRow(page, "Sum glue");
  await test.step("Rejected 70 of 60 typed: the box keeps 60, accepted shows 0 Kg, result 'Rejected'", async () => {
    await row.getByRole("spinbutton", { name: "Rejected Sum glue" }).fill("70");
    await expect(row.getByRole("spinbutton", { name: "Rejected Sum glue" })).toHaveValue("60");
    await expect(row).toContainText("0 Kg");
    await expect(row).toContainText("Rejected");
    await row.getByRole("spinbutton", { name: "Rejected Sum glue" }).fill("15");
    await expect(row).toContainText("45 Kg");
    await expect(row).toContainText("Partly rejected");
  });
  await test.step("API: 50 accepted + 5 rejected of 60 is refused naming the figures", async () => {
    const res = await inspector.try.post(`/inventory/grn/${grnId}/complete-qc`, { items: [{ itemIndex: 0, acceptedQty: 50, rejectedQty: 5, rejectionReasonCode: "physical_damage" }] });
    expect(res.status).toBe(400);
    expect(res.message).toBe('"Sum glue": accepted (50) + rejected (5) must equal received (60)');
    expect((await inspector.get(`/inventory/grn/${grnId}`)).grnStatus).toBe("pending_qc");
  });
});

test("A rejected quantity needs its reason ('Other' needs the words): asked on the page and by the API", async ({ team, admin, seed }) => {
  test.info().annotations.push({ type: "proves", description: "Every rejected kilo has a reason the supplier can be told." });
  const store = await team.api("storekeeper");
  const inspector = await team.api("inspector");
  const { grnId } = await pendingQc({ admin, store, binId: seed.bin.id }, "Reason glue");
  const page = await team.page("inspector");
  await page.goto(`/admin/inventory/quality-check/${grnId}`);
  const row = qcRow(page, "Reason glue");
  await row.getByRole("spinbutton", { name: "Rejected Reason glue" }).fill("10");
  await headBtn(page, "Complete QC").click();
  await expect(page.getByText("Choose the rejection reason for Reason glue.")).toBeVisible();
  await row.getByRole("combobox", { name: "Rejection reason Reason glue" }).selectOption("other");
  await headBtn(page, "Complete QC").click();
  await expect(page.getByText("Choose the rejection reason for Reason glue.")).toBeVisible();
  expect((await inspector.get(`/inventory/grn/${grnId}`)).grnStatus).toBe("pending_qc");
  for (const [body, message] of [
    [{ acceptedQty: 50, rejectedQty: 10 }, '"Reason glue": choose the rejection reason'],
    [{ acceptedQty: 50, rejectedQty: 10, rejectionReasonCode: "other" }, '"Reason glue": describe the rejection reason'],
  ]) {
    const res = await inspector.try.post(`/inventory/grn/${grnId}/complete-qc`, { items: [{ itemIndex: 0, ...body }] });
    expect(res.status).toBe(400);
    expect(res.message).toBe(message);
  }
});

test("Part rejected: 10 of 60 (poor surface) → posted: 50 in stock, 10 in quarantine, a purchase return at the receipt rate that a later PO revision does not change", async ({ team, admin, seed }) => {
  test.info().annotations.push(
    { type: "proves", description: "Rejected goods leave the usable stock, wait in quarantine and are owed back at the rate they were received at." },
    { type: "proves", description: "Point in time: revising the PO's rate afterwards does not reprice the return." },
  );
  const store = await team.api("storekeeper");
  const mohan = await team.user("storeManager");
  const isha = await team.user("inspector");
  const manager = await team.api("storeManager");
  const { poId, grnId, grnNo } = await pendingQc({ admin, store, binId: seed.bin.id }, "Surface board", { ordered: 100, received: 60, rate: 10 });
  const page = await team.page("inspector");
  await test.step("Isha: 10 rejected for poor surface → Complete QC: QC saved, waiting to be posted", async () => {
    await page.goto(`/admin/inventory/quality-check/${grnId}`);
    const row = qcRow(page, "Surface board");
    await row.getByRole("spinbutton", { name: "Rejected Surface board" }).fill("10");
    await row.getByRole("combobox", { name: "Rejection reason Surface board" }).selectOption("poor_surface");
    await expect(row).toContainText("50 Kg");
    await headBtn(page, "Complete QC").click();
    await expect(toast(page, "QC saved, not posted to stock")).toBeVisible();
    await expect(noticeOf(page)).toContainText(`by ${isha.name}, not posted to stock yet`);
    await expectActivity(await team.api("inspector"), "grn", grnId, { name: isha.name, text: /quality check/ });
  });
  let prId;
  await test.step("Mohan posts it: 50 Kg usable, 10 Kg in quarantine, purchase return for 10 Kg × ₹10 = ₹100", async () => {
    const mp = await team.page("storeManager");
    await mp.goto(`/admin/inventory/quality-check/${grnId}`);
    await headBtn(mp, "Post to stock").click();
    await expect(pillOf(mp)).toHaveText("Posted");
    const grn = await manager.get(`/inventory/grn/${grnId}`);
    expect(grn.items[0]).toMatchObject({ receivedQty: 60, acceptedQty: 50, rejectedQty: 10, rejectionReasonCode: "poor_surface" });
    prId = idOf(grn.purchaseReturn);
    const rows = await admin.stockRows("Surface board");
    const usable = rows.filter((r) => r.locationName !== "Quarantine");
    const quarantined = rows.filter((r) => r.locationName === "Quarantine");
    expect(usable.reduce((n, r) => n + r.quantity, 0)).toBe(50);
    expect(quarantined.reduce((n, r) => n + r.quantity, 0)).toBe(10);
    const pr = await admin.get(`/inventory/purchase-return/${prId}`);
    expect(pr.items[0]).toMatchObject({ returnQty: 10, rate: 10, amount: 100 });
    expect(pr.totalAmount).toBe(100);
    await expectActivity(manager, "grn", grnId, { name: mohan.name, text: "posted this: accepted goods to stock, rejected goods to quarantine" });
    await expect(mp.getByRole("tab", { name: "Connections" })).toHaveCount(0);
    await expect(mp.getByRole("region", { name: "Connections" }).getByRole("link", { name: pr.returnNumber })).toBeVisible();
    await mp.goto("/admin/inventory/quarantine");
    const qrow = mp.getByRole("row", { name: /Surface board/ });
    await expect(qrow).toContainText("10");
    await expect(qrow).toContainText(grnNo);
    await expect(qrow).toContainText(/₹100(\.00)?/);
  });
  await test.step("The PO is revised to ₹12 and sent: the return still says 10 Kg at ₹10 = ₹100", async () => {
    const buyer = await team.api("buyer");
    await admin.post(`/inventory/purchase-order/${poId}/revise`, { reason: "rate raised for the rest of the order" });
    const po = await admin.get(`/inventory/purchase-order/${poId}`);
    await admin.put(`/inventory/purchase-order/${poId}`, { items: [{ ...po.items[0], rate: 12 }] });
    await admin.post(`/inventory/purchase-order/${poId}/send-to-vendor`, { sendVia: "manual" });
    expect((await buyer.get(`/inventory/purchase-order/${poId}`)).items[0].rate).toBe(12);
    const pr = await admin.get(`/inventory/purchase-return/${prId}`);
    expect(pr.items[0]).toMatchObject({ returnQty: 10, rate: 10, amount: 100 });
    const view = await team.page("viewer");
    await view.goto(`/admin/inventory/purchase-return/${prId}`);
    await expect(view.getByRole("heading", { name: pr.returnNumber })).toBeVisible();
    await expect(view.locator("[data-field='totalAmount']")).toContainText(formatMoney(100));
    await expect(noticeOf(view)).toContainText("10 Kg (₹100.00) were rejected");
  });
});

test("Reset QC before posting: the inspector's result is undone (Pending QC again) and entered again", async ({ team, admin, seed }) => {
  test.info().annotations.push({ type: "proves", description: "A wrong inspection can be corrected until it reaches stock; nothing is posted meanwhile." });
  const store = await team.api("storekeeper");
  const inspector = await team.api("inspector");
  const { grnId } = await pendingQc({ admin, store, binId: seed.bin.id }, "Reset glue");
  await inspector.post(`/inventory/grn/${grnId}/complete-qc`, { items: [{ itemIndex: 0, acceptedQty: 60, rejectedQty: 0 }] });
  const page = await team.page("inspector");
  await page.goto(`/admin/inventory/quality-check/${grnId}`);
  await expect(pillOf(page)).not.toHaveText("Pending QC");
  expect(await headButtons(page)).toContain("Actions");
  await headBtn(page, "Actions").click();
  await page.getByRole("menuitem", { name: "Reset QC" }).click();
  await expect(pillOf(page)).toHaveText("Pending QC");
  await expect(toast(page, "QC reset")).toBeVisible();
  const grn = await inspector.get(`/inventory/grn/${grnId}`);
  expect(grn.grnStatus).toBe("pending_qc");
  expect(await admin.stockRows("Reset glue")).toEqual([]);
  // Entered again: 5 rejected this time
  const row = qcRow(page, "Reset glue");
  await row.getByRole("spinbutton", { name: "Rejected Reset glue" }).fill("5");
  await row.getByRole("combobox", { name: "Rejection reason Reset glue" }).selectOption("physical_damage");
  await headBtn(page, "Complete QC").click();
  await expect(toast(page, "not posted to stock")).toBeVisible();
  expect((await inspector.get(`/inventory/grn/${grnId}`)).items[0]).toMatchObject({ acceptedQty: 55, rejectedQty: 5 });
});

test("Post pressed twice at the same moment (two store managers): posted once, the second refused 'already completed'", async ({ team, admin, seed }) => {
  test.info().annotations.push({ type: "proves", description: "Stock is never booked twice for one receipt, and the ledger still reconciles." });
  const store = await team.api("storekeeper");
  const inspector = await team.api("inspector");
  const manager = await team.api("storeManager");
  const { grnId, grnNo } = await pendingQc({ admin, store, binId: seed.bin.id }, "Twice post glue");
  await inspector.post(`/inventory/grn/${grnId}/complete-qc`, { items: [{ itemIndex: 0, acceptedQty: 60, rejectedQty: 0 }] });
  const [a, b] = await Promise.all([manager.try.post(`/inventory/grn/${grnId}/post`), manager.try.post(`/inventory/grn/${grnId}/post`)]);
  expect([a.status, b.status].sort()).toEqual([200, 400]);
  expect([a, b].find((r) => r.status === 400).message).toBe(`${grnNo} is already completed and its goods are in stock`);
  const rows = await admin.stockRows("Twice post glue");
  expect(rows.reduce((n, r) => n + r.quantity, 0)).toBe(60);
  const rec = await admin.get("/inventory/stock/reconcile");
  expect(rec.mismatches || []).toEqual([]);
});

test("Ream receipt rejected in part: 2 Ream received, ½ Ream rejected → 750 Sheets usable, 250 Sheets in quarantine, return ½ Ream at ₹4,750", async ({ team, admin, seed }) => {
  test.info().annotations.push({ type: "proves", description: "Quantities bought in Ream are inspected in Ream and land in stock and quarantine in Sheets through the paper master." });
  const p = { requester: await team.api("requester"), approver: await team.api("approver"), buyer: await team.api("buyer") };
  const jc = await seed.seedJobCard({ sheets: 1000 });
  const { mrId, line: paper } = await approvedJobCardMr(p, jc.id);
  const mill = await supplierOf(admin, "Ream QC Mills", ["paper"]);
  const rfq = await p.buyer.post("/inventory/rfq", { materialRequisition: mrId, validUntil: day(5), suppliers: [{ supplier: mill }], items: [{ itemType: "paper", item: paper.item, itemModel: "Paper", itemName: paper.itemName, quantity: 2, unit: "Ream", mrItemIndex: 0 }] });
  await p.buyer.post(`/inventory/rfq/${idOf(rfq)}/send`, { sendVia: "manual" });
  const q = await p.buyer.post(`/inventory/rfq/${idOf(rfq)}/quote`, { supplier: mill, validUntil: day(30), items: [{ rfqItemIndex: 0, itemName: paper.itemName, quotedQty: 2, unit: "Ream", rate: 4750 }] });
  // Quotation Review: the buyer sends it, Rekha (reviewer) selects and sends it for PO
  const { poId } = await reviewToPo(p.buyer, await team.api("reviewer"), idOf(rfq), { quoteId: idOf(q.quote || q), selectionReason: "only mill" });
  await p.buyer.put(`/inventory/purchase-order/${poId}`, { modeOfTransport: "road" });
  await p.buyer.post(`/inventory/purchase-order/${poId}/send-to-vendor`, { sendVia: "manual" });
  const store = await team.api("storekeeper");
  const grn = await store.post("/inventory/grn", { purchaseOrder: poId, receiptDate: day(0), items: [{ poItemIndex: 0, receivedQty: 2, storageLocation: seed.bin.id, batchNumber: "RM1" }] });
  await store.post(`/inventory/grn/${idOf(grn)}/submit-qc`);
  const page = await team.page("inspector");
  await test.step("Isha: received 2 Ream; ½ Ream rejected (physical damage) → 1.5 Ream accepted", async () => {
    await page.goto(`/admin/inventory/quality-check/${idOf(grn)}`);
    const row = qcRow(page, "Art Card");
    await expect(row).toContainText("2 Ream");
    await row.getByRole("spinbutton", { name: `Rejected ${paper.itemName}` }).fill("0.5");
    await row.getByRole("combobox", { name: `Rejection reason ${paper.itemName}` }).selectOption("physical_damage");
    await expect(row).toContainText("1.5 Ream");
    await headBtn(page, "Complete QC").click();
    await expect(toast(page, "not posted to stock")).toBeVisible();
  });
  await test.step("Mohan posts: stock 750 Sheets at ₹9.50, quarantine 250 Sheets; the return is ½ Ream at ₹4,750 = ₹2,375", async () => {
    await (await team.api("storeManager")).post(`/inventory/grn/${idOf(grn)}/post`);
    const rows = await admin.stockRows(paper.itemName);
    const usable = rows.find((r) => r.locationName !== "Quarantine" && r.batchNumber === "RM1");
    // Rejected goods wait in their own batch, named after the GRN (QC-<GRN>, 2026-10-26)
    const quarantined = rows.find((r) => r.locationName === "Quarantine" && r.batchNumber === `QC-${grn.grnNumber}`);
    expect(usable).toMatchObject({ quantity: 750, unit: "Sheets", rate: 9.5, value: 7125 });
    expect(quarantined).toMatchObject({ quantity: 250, unit: "Sheets", rate: 9.5, value: 2375 });
    const saved = await admin.get(`/inventory/grn/${idOf(grn)}`);
    const pr = await admin.get(`/inventory/purchase-return/${idOf(saved.purchaseReturn)}`);
    expect(pr.items[0]).toMatchObject({ returnQty: 0.5, unit: "Ream", rate: 4750, amount: 2375 });
    const mp = await team.page("storeManager");
    await mp.goto("/admin/inventory/quarantine");
    const qrow = mp.getByRole("row", { name: /Art Card/ });
    await expect(qrow).toContainText("250 Sheets");
    // The quarantine list prints whole rupees
    await expect(qrow).toContainText("₹2,375");
    await expect(qrow).toContainText("250 Sheets held for");
  });
});

test("fixed: the QC page's side panel says the QC was done hours ago for a QC done a minute ago (the QC date is used as a time)", async ({ team, admin, seed }) => {
  test.info().annotations.push({ type: "bug", description: "frontend/src/modules/inventory/pages/QualityCheckDoc.jsx completeQC sends qualityCheckDate = new Date(entry.date) (a calendar date = midnight UTC) and the meta line 'QC done by … · N hours ago' reads it as a time." });
  const store = await team.api("storekeeper");
  const isha = await team.user("inspector");
  const { grnId } = await pendingQc({ admin, store, binId: seed.bin.id }, "QC time glue");
  const page = await team.page("inspector");
  await page.goto(`/admin/inventory/quality-check/${grnId}`);
  await qcRow(page, "QC time glue").getByRole("button", { name: "Accept all QC time glue" }).click();
  await headBtn(page, "Complete QC").click();
  await expect(toast(page, "not posted to stock")).toBeVisible();
  // ERPNext's sidebar (owner 2026-11-16): who on one line, how long ago under it
  const done = page.getByRole("complementary").getByText(`QC done by ${isha.name}`, { exact: true });
  await expect(done).toBeVisible();
  await evidence(page, "bug-qc-done-hours-ago");
  await expect(done.locator("xpath=following-sibling::*[1]"), "QC done a moment ago").toHaveText(/^(just now|\d+ minutes? ago)$/);
});
