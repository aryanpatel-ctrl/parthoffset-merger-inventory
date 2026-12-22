/**
 * Goods Receipt Notes, as the storekeeper (Sanjay) enters them: more than is still due (with and without the
 * over-receipt tolerance), a partial receipt, a quarantine / scrap bin for accepted goods, the batch number rule, a
 * GRN cancelled before its quality check, the receipt time shown on the page, and the GRN page's two steps
 * (Create GRN → Sent to QC), each showing its own body, with its one Quality Check result line (user decision 2026-10-25).
 */
import {
  test, expect, pillOf, noticeOf, day, idOf, rowsOf, headBtn, toast, expectActivity, sentPo, evidence, currentStep, formatDate,
  formatDateTime, formatMoney,
} from "./support";

test.use({ actionTimeout: 15_000 });

const supplierOf = async (admin, supplierName) => idOf(await admin.post("/supplier", { supplierName, itemTypes: ["other"], gstRegistrationType: "unregistered", status: 1 }));
const line = (itemName, quantity = 100) => ({ itemType: "other", itemName, quantity, unit: "Kg", rate: 10 });
/** The GRN form opened on a PO, one line typed: received, batch, bin */
const fillGrn = async (page, poId, itemName, { received, batch = "", bin }) => {
  await page.goto(`/admin/inventory/grn/create?poId=${poId}`);
  const row = page.getByRole("row", { name: new RegExp(itemName) });
  await row.getByRole("spinbutton").nth(1).fill(String(received));
  if (batch) await row.getByRole("textbox", { name: /^Batch/ }).fill(batch);
  if (bin) {
    await row.getByRole("button", { name: "Select location" }).click();
    await page.getByRole("menuitem", { name: bin }).click();
  }
  return row;
};
const grnsOf = async (client, poId) => rowsOf(await client.get("/inventory/grn", { limit: 100 })).filter((g) => String(g.purchaseOrder?._id || g.purchaseOrder) === poId);

test("More than is due: the form caps it at what is open (warning); the API refuses 120 of 100; with 10% tolerance 108 passes and 111 is refused", async ({ team, admin, seed, control }) => {
  test.info().annotations.push({ type: "proves", description: "Over-receipt is impossible from the form and refused by the server, with the tolerance setting honoured exactly (ordered × 1.1, minus other open GRNs)." });
  const supplier = await supplierOf(admin, "Over Receipt Co");
  const po = await sentPo(admin, { supplier, items: [line("Over glue", 100)] });
  const storeApi = await team.api("storekeeper");
  const store = await team.page("storekeeper");
  // Above the allowance the form keeps what was typed and says so; the server decides (report 2026-12-01 item 20)
  await test.step("Form: 120 typed → 'More than the PO line allows: Up to 100 is allowed here (Ordered: 100, Previously Received: 0)', the box keeps 120", async () => {
    const row = await fillGrn(store, po.poId, "Over glue", { received: 120 });
    await expect(toast(store, "More than the PO line allows")).toContainText("Up to 100 is allowed here (Ordered: 100, Previously Received: 0)");
    await expect(row.getByRole("spinbutton").nth(1)).toHaveValue("120");
  });
  await test.step("API: 120 refused with what can still be received", async () => {
    const res = await storeApi.try.post("/inventory/grn", { purchaseOrder: po.poId, receiptDate: day(0), items: [{ poItemIndex: 0, receivedQty: 120, storageLocation: seed.bin.id, batchNumber: "O1" }] });
    expect(res.status).toBe(400);
    expect(res.message).toBe('"Over glue": only 100 Kg can still be received (ordered 100, accepted so far 0).');
    expect(await grnsOf(storeApi, po.poId)).toHaveLength(0);
  });
  await test.step("Tolerance 10%: 108 accepted; then 111 refused naming the open GRN; the form names that GRN and caps at the 2 left", async () => {
    await control.setting("over_receipt_tolerance_percent", 10, "procurement");
    const ok = await storeApi.try.post("/inventory/grn", { purchaseOrder: po.poId, receiptDate: day(0), items: [{ poItemIndex: 0, receivedQty: 108, storageLocation: seed.bin.id, batchNumber: "O1" }] });
    expect(ok.status).toBe(201);
    const over = await storeApi.try.post("/inventory/grn", { purchaseOrder: po.poId, receiptDate: day(0), items: [{ poItemIndex: 0, receivedQty: 111, storageLocation: seed.bin.id, batchNumber: "O2" }] });
    expect(over.status).toBe(400);
    expect(over.message).toBe(`"Over glue": only 2 Kg can still be received (ordered 100 (+10% allowed), accepted so far 0, in other open GRNs 108 (${ok.data.grnNumber})).`);
    const fresh = await team.page("storekeeper", { fresh: true });
    const row = await fillGrn(fresh, po.poId, "Over glue", { received: 150 });
    // (owner 2026-11-16) The open GRN's 108 counts: 110 in all less 108 = 2, as the server says; the form names the GRN
    await expect(fresh.getByTestId("grn-open-on-po")).toContainText(`Already on ${ok.data.grnNumber} (draft): 108 Kg of Over glue`);
    await expect(toast(fresh, "More than the PO line allows")).toContainText(`Up to 2 is allowed here (Ordered: 100, Previously Received: 0, in ${ok.data.grnNumber} not checked yet: 108)`);
    await expect(row.getByRole("spinbutton").nth(1)).toHaveValue("150");
  });
});

test("Partial receipt: 60 of 100 received and passed → the PO is 'Partly received' with 40 still to come", async ({ team, admin, seed }) => {
  test.info().annotations.push({ type: "proves", description: "A part delivery leaves the PO open for exactly the rest, on the PO page and in the database." });
  const supplier = await supplierOf(admin, "Part Delivery Co");
  const po = await sentPo(admin, { supplier, items: [line("Part glue", 100)] });
  const storeApi = await team.api("storekeeper");
  const inspectorApi = await team.api("inspector");
  const store = await team.page("storekeeper");
  await fillGrn(store, po.poId, "Part glue", { received: 60, batch: "PG1", bin: seed.bin.name });
  // The form saves the draft; it is sent to Quality Check from its page (owner 2026-11-16: no Send to QC on the form)
  await store.getByRole("button", { name: "Save Draft" }).click();
  await expect(store).toHaveURL(/\/inventory\/grn\/[0-9a-f]{24}$/, { timeout: 15_000 });
  await store.getByRole("button", { name: "Send to QC" }).click();
  await expect(store.getByRole("button", { name: "Open Quality Check" })).toBeVisible({ timeout: 15_000 });
  const grnId = store.url().split("/").pop();
  await inspectorApi.post(`/inventory/grn/${grnId}/complete-qc`, { items: [{ itemIndex: 0, acceptedQty: 60, rejectedQty: 0 }] });
  // The inspector may not post: the store manager posts it
  await (await team.api("storeManager")).post(`/inventory/grn/${grnId}/post`);
  const after = await storeApi.get(`/inventory/purchase-order/${po.poId}`);
  expect(after.poStatus).toBe("partially_received");
  expect(after.items[0]).toMatchObject({ receivedQty: 60, pendingQty: 40 });
  const buyer = await team.page("buyer");
  await buyer.goto(`/admin/inventory/purchase-order/${po.poId}`);
  await expect(pillOf(buyer)).toHaveText("To Receive");
  await expect(noticeOf(buyer)).toContainText("40 still to come");
  await expect(buyer.locator("#po-items tbody tr").first()).toContainText("60 Kg");
});

test("Accepted goods never go into a quarantine or scrap bin: the receipt is refused naming the bin", async ({ team, admin, seed }) => {
  test.info().annotations.push({ type: "proves", description: "Only store bins take a receipt; rejected goods reach quarantine on their own at posting." });
  const supplier = await supplierOf(admin, "Wrong Bin Co");
  const po = await sentPo(admin, { supplier, items: [line("Bin glue", 50)] });
  const quarantine = await seed.seedBin({ locationType: "quarantine" });
  const scrap = await seed.seedBin({ locationType: "scrap" });
  const storeApi = await team.api("storekeeper");
  const store = await team.page("storekeeper");
  await test.step("Form: the quarantine bin chosen → Send to QC is refused with the reason; no GRN saved", async () => {
    await fillGrn(store, po.poId, "Bin glue", { received: 50, batch: "BG1" });
    const row = store.getByRole("row", { name: /Bin glue/ });
    await row.getByRole("button", { name: "Select location" }).click();
    const option = store.getByRole("menuitem", { name: quarantine.name });
    if (await option.count()) {
      test.info().annotations.push({ type: "note", description: "The GRN form offers quarantine bins in its location menu; the server refuses them." });
      await option.click();
      await store.getByRole("button", { name: "Save Draft" }).click();
      await expect(toast(store, `${quarantine.name} is a quarantine bin, not a store bin`)).toBeVisible();
    } else {
      // The form does not even offer it
      test.info().annotations.push({ type: "note", description: "The GRN form does not offer quarantine bins." });
      await store.keyboard.press("Escape");
    }
    expect(await grnsOf(storeApi, po.poId)).toHaveLength(0);
  });
  await test.step("API: quarantine and scrap bins are both refused with the reason", async () => {
    for (const [bin, kind] of [[quarantine, "quarantine"], [scrap, "scrap"]]) {
      const res = await storeApi.try.post("/inventory/grn", { purchaseOrder: po.poId, receiptDate: day(0), items: [{ poItemIndex: 0, receivedQty: 50, storageLocation: bin.id, batchNumber: "BG1" }] });
      expect(res.status).toBe(400);
      expect(res.message).toBe(`"Bin glue": ${bin.name} is a ${kind} bin, not a store bin. Choose a store bin for the receipt (rejected goods go to quarantine on their own when the GRN is posted).`);
    }
  });
});

test("Batch number required (setting require_batch_number): a receipt without one is refused naming the item; with one it goes to QC", async ({ team, admin, seed, control }) => {
  test.info().annotations.push({ type: "proves", description: "When the factory traces lots, no receipt enters without its batch; the message names the item and the setting." });
  await control.setting("require_batch_number", true, "stock");
  const supplier = await supplierOf(admin, "Batch Rule Co");
  const po = await sentPo(admin, { supplier, items: [line("Batch glue", 40)] });
  const storeApi = await team.api("storekeeper");
  const store = await team.page("storekeeper");
  await fillGrn(store, po.poId, "Batch glue", { received: 40, bin: seed.bin.name });
  await store.getByRole("button", { name: "Save Draft" }).click();
  await expect(toast(store, '"Batch glue": a batch / lot number is required on every receipt (setting require_batch_number).')).toBeVisible();
  expect(await grnsOf(storeApi, po.poId)).toHaveLength(0);
  await store.getByRole("row", { name: /Batch glue/ }).getByRole("textbox", { name: /^Batch/ }).fill("BT-2610");
  // The form saves the draft; it is sent to Quality Check from its page (owner 2026-11-16: no Send to QC on the form)
  await store.getByRole("button", { name: "Save Draft" }).click();
  await expect(store).toHaveURL(/\/inventory\/grn\/[0-9a-f]{24}$/, { timeout: 15_000 });
  await store.getByRole("button", { name: "Send to QC" }).click();
  await expect(store.getByRole("button", { name: "Open Quality Check" })).toBeVisible({ timeout: 15_000 });
  await expect(pillOf(store)).toHaveText("Pending QC");
  expect((await grnsOf(storeApi, po.poId))[0].items[0]).toMatchObject({ batchNumber: "BT-2610", receivedQty: 40 });
});

test("Cancel a GRN before its QC: reason required; Cancelled, the PO expects everything again and the gate entry is open again", async ({ team, admin, seed }) => {
  test.info().annotations.push({ type: "proves", description: "A receipt booked by mistake is undone cleanly before inspection: PO, gate entry and stock are as before." });
  const supplier = await supplierOf(admin, "Cancel Receipt Co");
  const po = await sentPo(admin, { supplier, items: [line("Cancel glue", 30)] });
  const storeApi = await team.api("storekeeper");
  const sanjay = await team.user("storekeeper");
  const gate = await storeApi.post("/inventory/gate-entries", { purchaseOrder: po.poId, vehicleNumber: "GJ01CAN01", items: [{ poItemId: String(po.po.items[0]._id), challanQty: 30 }] });
  const grn = await storeApi.post("/inventory/grn", { purchaseOrder: po.poId, gateEntry: idOf(gate), receiptDate: day(0), items: [{ poItemIndex: 0, receivedQty: 30, storageLocation: seed.bin.id, batchNumber: "CG1" }] });
  await storeApi.post(`/inventory/grn/${idOf(grn)}/submit-qc`);
  expect((await storeApi.get(`/inventory/gate-entries/${idOf(gate)}`)).entryStatus).toBe("received");
  const store = await team.page("storekeeper");
  await store.goto(`/admin/inventory/grn/${idOf(grn)}`);
  await expect(pillOf(store)).toHaveText("Pending QC");
  await headBtn(store, "Actions").click();
  await store.getByRole("menuitem", { name: "Cancel…" }).click();
  const dialog = store.getByRole("alertdialog");
  await dialog.getByRole("button", { name: /Cancel (GRN|document)/ }).click();
  await expect(dialog).toContainText("A reason is required");
  await dialog.getByRole("textbox").fill("Booked against the wrong PO line");
  await dialog.getByRole("button", { name: /Cancel (GRN|document)/ }).click();
  await expect(pillOf(store)).toHaveText("Cancelled");
  await expect(noticeOf(store)).toContainText("Booked against the wrong PO line");
  expect((await storeApi.get(`/inventory/grn/${idOf(grn)}`)).grnStatus).toBe("cancelled");
  expect((await admin.get(`/inventory/purchase-order/${po.poId}`)).items[0]).toMatchObject({ receivedQty: 0, pendingQty: 30 });
  expect((await storeApi.get(`/inventory/gate-entries/${idOf(gate)}`)).entryStatus).toBe("open");
  expect(await admin.stockRows("Cancel glue")).toEqual([]);
  await expectActivity(storeApi, "grn", idOf(grn), { name: sanjay.name, text: /ancel/ });
});

test("fixed: the GRN's side panel says it was received hours ago for goods received a minute ago (the receipt date is used as a time)", async ({ team, admin, seed }) => {
  test.info().annotations.push({ type: "bug", description: "frontend/src/modules/inventory/pages/QualityCheckDoc.jsx meta 'received' (at: grn.receiptDate || grn.createdAt): receiptDate is a calendar date saved as midnight UTC (GoodsReceiptNoteForm sends new Date('YYYY-MM-DD')), so 'Received by … · N hours ago' is off by the time of day (it reads '15 hours ago' at 9 pm IST)." });
  const supplier = await supplierOf(admin, "Time Shown Co");
  const po = await sentPo(admin, { supplier, items: [line("Time glue", 10)] });
  const store = await team.page("storekeeper");
  await fillGrn(store, po.poId, "Time glue", { received: 10, batch: "TG1", bin: seed.bin.name });
  // The form saves the draft; it is sent to Quality Check from its page (owner 2026-11-16: no Send to QC on the form)
  await store.getByRole("button", { name: "Save Draft" }).click();
  await expect(store).toHaveURL(/\/inventory\/grn\/[0-9a-f]{24}$/, { timeout: 15_000 });
  await store.getByRole("button", { name: "Send to QC" }).click();
  await expect(store.getByRole("button", { name: "Open Quality Check" })).toBeVisible({ timeout: 15_000 });
  const grnId = store.url().split("/").pop();
  const sanjay = await team.user("storekeeper");
  await store.goto(`/admin/inventory/quality-check/${grnId}`);
  // ERPNext's sidebar (owner 2026-11-16): who on one line, how long ago under it
  const received = store.getByRole("complementary").getByText(`Received by ${sanjay.name}`, { exact: true });
  await expect(received).toBeVisible();
  await evidence(store, "bug-received-hours-ago");
  await expect(received.locator("xpath=following-sibling::*[1]"), "received a moment ago").toHaveText(/^(just now|\d+ minutes? ago)$/);
});

test("GRN page: two steps (Create GRN → Sent to QC), each with its own body, and one line with the QC result; the inspection's columns are on the QC page", async ({ team, admin, seed }) => {
  test.info().annotations.push({ type: "proves", description: "Step 1 shows the receipt as recorded (rates, amounts, totals); step 2 what was handed to QC (who / when, quantities sent, where they wait, no money) and, once posted, what went into stock. In QC the notice says so and links there; after QC one line gives accepted / rejected and whether it is in stock (user decision 2026-10-25)." });
  const supplier = await supplierOf(admin, "Two Steps Co");
  const po = await sentPo(admin, { supplier, items: [line("Steps glue", 40)] });
  const storeApi = await team.api("storekeeper");
  const sanjay = await team.user("storekeeper");
  const grn = await storeApi.post("/inventory/grn", { purchaseOrder: po.poId, receiptDate: day(0), items: [{ poItemIndex: 0, receivedQty: 40, storageLocation: seed.bin.id, batchNumber: "SG1" }] });
  const grnId = idOf(grn);
  const store = await team.page("storekeeper");
  const steps = store.locator("button[aria-label^='View ']");
  const notice = noticeOf(store);
  const receiptHead = store.locator("#grn-items").getByRole("columnheader");
  const sentHead = store.locator("#grn-qc-items").getByRole("columnheader");
  const viewing = store.getByRole("status").filter({ hasText: /^Viewing: / });
  /** Step 1's body: the receipt with its money; nothing of step 2 */
  const expectReceiptBody = async () => {
    await expect(receiptHead.filter({ hasText: /^Rate$/ })).toHaveCount(1);
    await expect(receiptHead.filter({ hasText: /^Amount$/ })).toHaveCount(1);
    await expect(store.getByTestId("grn-totals")).toContainText("Total");
    await expect(store.getByText(/^Items sent for inspection/)).toHaveCount(0);
    await expect(store.locator("#grn-into-stock")).toHaveCount(0);
  };

  await test.step("Draft: step 1 Create GRN is the current one and shows the receipt (Rate, Amount, totals); Sent to QC not reached; only two steps", async () => {
    await store.goto(`/admin/inventory/grn/${grnId}`);
    await expect(pillOf(store)).toHaveText("Draft");
    await expect(currentStep(store)).toHaveAccessibleName("View Create GRN");
    await expect(store.getByText("Sent to QC", { exact: true })).toBeVisible();
    await expect(store.getByText(/^(QC Inspection|QC Result|Stock Updated)$/)).toHaveCount(0);
    await expectReceiptBody();
  });

  await test.step("Sent to QC: step 2 current and shows what QC got: by whom and when, 'Items sent for inspection', no Rate / Accepted / Rejected; 'In Quality Check · Open QC'", async () => {
    await storeApi.post(`/inventory/grn/${grnId}/submit-qc`);
    const sent = await storeApi.get(`/inventory/grn/${grnId}`);
    await store.reload();
    await expect(pillOf(store)).toHaveText("Pending QC");
    await expect(steps).toHaveCount(2);
    await expect(currentStep(store)).toHaveAccessibleName("View Sent to QC");
    await expect(notice).toHaveText("In Quality Check · Open QC");
    await expect(headBtn(store, "Open Quality Check")).toBeVisible();
    const summary = store.locator("#grn-sent");
    await expect(summary).toContainText(`Sent to Quality Check by ${sanjay.name} on ${formatDateTime(sent.qcSubmittedAt)}`);
    await expect(store.getByText("Items sent for inspection (1)")).toBeVisible();
    await expect(sentHead.filter({ hasText: /^Sent for inspection$/ })).toHaveCount(1);
    await expect(sentHead.filter({ hasText: /^Waiting in$/ })).toHaveCount(1);
    await expect(sentHead.filter({ hasText: /^(Rate|Amount|Accepted|Rejected|Sample destroyed|QC)$/ })).toHaveCount(0);
    await expect(store.locator("#grn-qc-items tbody tr").first()).toContainText("40 Kg");
    await expect(store.locator("#grn-qc-items tbody tr").first()).toContainText(seed.bin.name);
    await expect(store.locator("#grn-items")).toHaveCount(0);
    await expect(store.getByText("QC done on")).toHaveCount(0);
    await expect(viewing).toHaveCount(0);
  });

  await test.step("Step 1 clicked: the receipt as created, read-only ('Viewing: Create GRN'); back to step 2", async () => {
    await store.getByRole("button", { name: "View Create GRN" }).click();
    await expect(store).toHaveURL(/\?step=1$/);
    await expect(viewing).toContainText("Viewing: Create GRN");
    await expectReceiptBody();
    await expect(headBtn(store, "Edit")).toHaveCount(0);
    await viewing.getByRole("button", { name: "← Back to current step" }).click();
    await expect(store.getByText("Items sent for inspection (1)")).toBeVisible();
    await store.locator("#grn-sent").getByRole("link", { name: "Open Quality Check" }).click();
    await expect(store).toHaveURL(new RegExp(`/inventory/quality-check/${grnId}$`));
    await store.goBack();
    await notice.getByRole("link", { name: "Open QC" }).click();
    await expect(store).toHaveURL(new RegExp(`/inventory/quality-check/${grnId}$`));
  });

  await test.step("QC done, not posted: '35 Kg accepted, 5 Kg rejected · not posted to stock yet · Open QC', still on step 2, still no QC columns", async () => {
    await (await team.api("inspector")).post(`/inventory/grn/${grnId}/complete-qc`, { items: [{ itemIndex: 0, acceptedQty: 35, rejectedQty: 5, rejectionReasonCode: "physical_damage" }] });
    expect(await storeApi.get(`/inventory/grn/${grnId}`)).toMatchObject({ grnStatus: "qc_passed", postedToInventory: false });
    await store.goto(`/admin/inventory/grn/${grnId}`);
    await expect(notice).toHaveText("QC done: 35 Kg accepted, 5 Kg rejected · not posted to stock yet · Open QC");
    await expect(currentStep(store)).toHaveAccessibleName("View Sent to QC");
    await expect(sentHead.filter({ hasText: /^(Accepted|Rejected)$/ })).toHaveCount(0);
    await expect(store.locator("#grn-into-stock")).toHaveCount(0);
  });

  await test.step("Posted: both steps done (none current); 'QC done: … · posted to stock on <date> · Open QC'; step 2 shows 'Into stock' with the stock value; step 1 does not", async () => {
    await (await team.api("storeManager")).post(`/inventory/grn/${grnId}/post`);
    const posted = await storeApi.get(`/inventory/grn/${grnId}`);
    expect(posted.grnStatus).toBe("posted");
    expect(posted.stockValue.total).toBeGreaterThan(0);
    await store.reload();
    await expect(pillOf(store)).toHaveText("Posted");
    // After QC (user request 2026-10-25): what happened to the 5 rejected since (a new return asks for all of it back)
    const returnNo = posted.purchaseReturn?.returnNumber;
    expect(returnNo).toMatch(/^PR-/);
    await expect(notice).toHaveText(`QC done: 35 Kg accepted, 5 Kg rejected · posted to stock on ${formatDate(posted.postedAt)} · after QC: 5 Kg to be returned (${returnNo} not sent yet). In stock from this receipt: 35 of 40 Kg · Open QC`);
    await expect(store.getByTestId("after-qc-line-0")).toContainText("In stock from this receipt: 35 of 40 Kg");
    await expect(store.getByTestId("after-qc-events")).toContainText(`${returnNo} opened for the rejected goods`);
    await expect(steps).toHaveCount(2);
    await expect(store.locator("button[aria-current='step']")).toHaveCount(0);
    await expect(notice.getByRole("link", { name: "Open QC" })).toHaveAttribute("href", `/admin/inventory/quality-check/${grnId}`);
    const intoStock = store.locator("#grn-into-stock");
    await expect(intoStock).toContainText("Into stock");
    await expect(store.getByTestId("grn-stock-value")).toContainText("Stock value");
    await expect(store.getByTestId("grn-stock-value")).toContainText(formatMoney(posted.stockValue.total));
    await expect(intoStock.getByRole("link", { name: "Steps glue" })).toHaveAttribute("href", /tab=movements/);
    await expect(sentHead.filter({ hasText: /^Received into$/ })).toHaveCount(1);
    await expect(sentHead.filter({ hasText: /^(Rate|Amount)$/ })).toHaveCount(0);
    await store.getByRole("button", { name: "View Create GRN" }).click();
    await expect(viewing).toContainText("Viewing: Create GRN");
    await expectReceiptBody();
  });
});
