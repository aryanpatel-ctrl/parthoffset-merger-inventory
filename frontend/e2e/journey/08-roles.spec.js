/**
 * Roles: every step of the purchase chain tried by someone whose job it is not. The server refuses each with 403
 * and "You do not have permission for this action", nothing changes, and the screens agree (a page the role cannot
 * open shows the 403 page; a read-only role sees Edit greyed out and no action buttons).
 */
import { test, expect, pillOf, day, idOf, headBtn, headButtons } from "./support";

test.use({ actionTimeout: 15_000 });

const DENIED = "You do not have permission for this action";
const other = (itemName, quantity, unit = "Kg") => ({ itemType: "other", itemName, quantity, unit });

/** Documents at every step, each made by the person whose job it is */
const buildChain = async (team, admin, seed) => {
  const ravi = await team.api("requester");
  const asha = await team.api("approver");
  const bharat = await team.api("buyer");
  const sanjay = await team.api("storekeeper");
  const isha = await team.api("inspector");
  const supplier = idOf(await admin.post("/supplier", { supplierName: "Roles Supplier", itemTypes: ["other"], gstRegistrationType: "unregistered", status: 1 }));
  const advance = (items) => ({ origin: "advance_purchase", purpose: { category: "safety_stock", text: "roles test" }, requestingDepartment: "production", requiredDate: day(10), items });
  // A draft MR, a pending MR, an approved MR sent for RFQ
  const draftMr = idOf(await ravi.post("/inventory/material-requisition", advance([other("Roles draft glue", 5)])));
  const pendingMr = idOf(await ravi.post("/inventory/material-requisition", advance([other("Roles pending glue", 5)])));
  await ravi.post(`/inventory/material-requisition/${pendingMr}/submit`);
  const approvedMrId = idOf(await ravi.post("/inventory/material-requisition", advance([other("Roles glue", 40)])));
  await ravi.post(`/inventory/material-requisition/${approvedMrId}/submit`);
  await asha.post(`/inventory/material-requisition/${approvedMrId}/approve`, { comment: "approved for the roles test" });
  const unsentMr = idOf(await ravi.post("/inventory/material-requisition", advance([other("Roles unsent glue", 5)])));
  await ravi.post(`/inventory/material-requisition/${unsentMr}/submit`);
  await asha.post(`/inventory/material-requisition/${unsentMr}/approve`, { comment: "approved, not sent" });
  await asha.post(`/inventory/material-requisition/${approvedMrId}/send-for-rfq`);
  // RFQ sent, one quote, selected; a second RFQ still a draft
  const rfqLine = { itemType: "other", itemName: "Roles glue", unit: "Kg", mrItemIndex: 0 };
  const rfq = idOf(await bharat.post("/inventory/rfq", { materialRequisition: approvedMrId, validUntil: day(5), suppliers: [{ supplier }], items: [{ ...rfqLine, quantity: 30 }] }));
  const draftRfq = idOf(await bharat.post("/inventory/rfq", { materialRequisition: approvedMrId, validUntil: day(5), suppliers: [{ supplier }], items: [{ ...rfqLine, quantity: 10 }] }));
  await bharat.post(`/inventory/rfq/${rfq}/send`, { sendVia: "manual" });
  const quote = await bharat.post(`/inventory/rfq/${rfq}/quote`, { supplier, validUntil: day(30), items: [{ rfqItemIndex: 0, itemName: "Roles glue", quotedQty: 30, unit: "Kg", rate: 10 }] });
  const quoteId = idOf(quote.quote || quote);
  // A separate selected RFQ (not yet sent for PO)
  // The selected one is `rfq` (Bharat sent it for Quotation Review, Rekha selected); the PO comes from a direct PO so
  // the RFQ stays selected for the refusal checks
  const cs = idOf(await bharat.post(`/inventory/rfq/${rfq}/send-for-review`, {}));
  await (await team.api("reviewer")).post(`/inventory/quotation-review/${cs}/select`, { quoteId, selectionReason: "only quote" });
  // A draft PO and a sent PO (direct), a GRN waiting for QC and a GRN with QC passed (not posted), a posted GRN
  const poBody = { supplier, expectedDeliveryDate: day(5), modeOfTransport: "road", items: [{ itemType: "other", itemName: "Roles board", quantity: 100, unit: "Kg", rate: 10 }] };
  const draftPo = idOf(await bharat.post("/inventory/purchase-order", poBody));
  const sentPoId = idOf(await bharat.post("/inventory/purchase-order", poBody));
  await bharat.post(`/inventory/purchase-order/${sentPoId}/send-to-vendor`, { sendVia: "manual" });
  const sentPo = await bharat.get(`/inventory/purchase-order/${sentPoId}`);
  const grnBody = (qty, batch) => ({ purchaseOrder: sentPoId, receiptDate: day(0), items: [{ poItemIndex: 0, receivedQty: qty, storageLocation: seed.bin.id, batchNumber: batch }] });
  const draftGrn = idOf(await sanjay.post("/inventory/grn", grnBody(10, "R0")));
  const pendingGrn = idOf(await sanjay.post("/inventory/grn", grnBody(10, "R1")));
  await sanjay.post(`/inventory/grn/${pendingGrn}/submit-qc`);
  const passedGrn = idOf(await sanjay.post("/inventory/grn", grnBody(10, "R2")));
  await sanjay.post(`/inventory/grn/${passedGrn}/submit-qc`);
  await isha.post(`/inventory/grn/${passedGrn}/complete-qc`, { items: [{ itemIndex: 0, acceptedQty: 10, rejectedQty: 0 }] });
  const postedGrn = idOf(await sanjay.post("/inventory/grn", grnBody(10, "R3")));
  await sanjay.post(`/inventory/grn/${postedGrn}/submit-qc`);
  await isha.post(`/inventory/grn/${postedGrn}/complete-qc`, { items: [{ itemIndex: 0, acceptedQty: 10, rejectedQty: 0 }] });
  await (await team.api("storeManager")).post(`/inventory/grn/${postedGrn}/post`);
  return { supplier, draftMr, pendingMr, approvedMrId, unsentMr, rfq, cs, draftRfq, quoteId, draftPo, sentPoId, sentPo, draftGrn, pendingGrn, passedGrn, postedGrn };
};

test("Every step tried by the wrong role is refused (403, 'You do not have permission for this action') and changes nothing", async ({ team, admin, seed }) => {
  test.setTimeout(180_000);
  test.info().annotations.push({ type: "proves", description: "Rights are enforced by the server for each step of MR → Review → RFQ → PO → gate → GRN → QC → post, whatever the screen shows." });
  const c = await buildChain(team, admin, seed);
  const mrLine = async (mrId) => String((await admin.get(`/inventory/material-requisition/${mrId}`)).items[0]._id);
  const cases = [
    // [step, wrong job, method, path, body, check that nothing changed]
    ["Edit a draft MR", "approver", "put", `/inventory/material-requisition/${c.draftMr}`, { remarks: "not mine" }, async () => expect((await admin.get(`/inventory/material-requisition/${c.draftMr}`)).remarks || "").toBe("")],
    ["Submit an MR", "storekeeper", "post", `/inventory/material-requisition/${c.draftMr}/submit`, {}, async () => expect((await admin.get(`/inventory/material-requisition/${c.draftMr}`)).mrStatus).toBe("draft")],
    ["Decide an MR line (Review)", "buyer", "post", `/inventory/material-requisition/${c.pendingMr}/review-lines`, async () => ({ lines: [{ lineId: await mrLine(c.pendingMr), decision: "approved" }] }), async () => expect((await admin.get(`/inventory/material-requisition/${c.pendingMr}`)).mrStatus).toBe("pending_approval")],
    ["Approve an MR", "requester", "post", `/inventory/material-requisition/${c.pendingMr}/approve`, { comment: "approving it myself" }, async () => expect((await admin.get(`/inventory/material-requisition/${c.pendingMr}`)).mrStatus).toBe("pending_approval")],
    ["Send for RFQ", "requester", "post", `/inventory/material-requisition/${c.unsentMr}/send-for-rfq`, {}, async () => expect((await admin.get(`/inventory/material-requisition/${c.unsentMr}`)).items[0].rfqSendPending).toBe(true)],
    ["Send an item back to Review", "approver", "post", `/inventory/material-requisition/${c.approvedMrId}/send-back`, async () => ({ lineIds: [await mrLine(c.approvedMrId)], reason: "not my job to send back" }), null],
    ["Create an RFQ", "approver", "post", "/inventory/rfq", { materialRequisition: c.approvedMrId, validUntil: day(5), suppliers: [{ supplier: c.supplier }], items: [{ itemType: "other", itemName: "Roles glue", quantity: 1, unit: "Kg", mrItemIndex: 0 }] }, null],
    ["Send an RFQ", "storekeeper", "post", `/inventory/rfq/${c.draftRfq}/send`, { sendVia: "manual" }, async () => expect((await admin.get(`/inventory/rfq/${c.draftRfq}`)).rfqStatus).toBe("draft")],
    ["Record a quote", "inspector", "post", `/inventory/rfq/${c.draftRfq}/quote`, { supplier: c.supplier, validUntil: day(30), items: [{ rfqItemIndex: 0, itemName: "Roles glue", quotedQty: 10, unit: "Kg", rate: 9 }] }, null],
    ["Send for Quotation Review", "storekeeper", "post", `/inventory/rfq/${c.draftRfq}/send-for-review`, {}, async () => expect((await admin.get(`/inventory/rfq/${c.draftRfq}`)).quotationReview || null).toBeNull()],
    ["Select a supplier on a Quotation Review", "buyer", "post", `/inventory/quotation-review/${c.cs}/select`, { quoteId: c.quoteId, selectionReason: "the buyer picks" }, async () => expect((await admin.get(`/inventory/quotation-review/${c.cs}`)).cs.status).toBe("selected")],
    ["Undo a supplier selection", "requester", "post", `/inventory/quotation-review/${c.cs}/undo-selection`, { reason: "not my job to undo" }, async () => expect((await admin.get(`/inventory/rfq/${c.rfq}`)).awards.length).toBe(1)],
    ["Send for PO", "storekeeper", "post", `/inventory/quotation-review/${c.cs}/send-for-po`, {}, async () => expect((await admin.get(`/inventory/rfq/${c.rfq}`)).purchaseOrders || []).toHaveLength(0)],
    ["Send for PO", "buyer", "post", `/inventory/quotation-review/${c.cs}/send-for-po`, {}, async () => expect((await admin.get(`/inventory/rfq/${c.rfq}`)).purchaseOrders || []).toHaveLength(0)],
    ["Change a draft PO", "approver", "put", `/inventory/purchase-order/${c.draftPo}`, { contactPerson: "Not me" }, async () => expect((await admin.get(`/inventory/purchase-order/${c.draftPo}`)).contactPerson || "").not.toBe("Not me")],
    ["Send a PO to the supplier", "storekeeper", "post", `/inventory/purchase-order/${c.draftPo}/send-to-vendor`, { sendVia: "manual" }, async () => expect((await admin.get(`/inventory/purchase-order/${c.draftPo}`)).poStatus).toBe("draft")],
    ["Hold a PO", "inspector", "post", `/inventory/purchase-order/${c.sentPoId}/hold`, { reason: "not my job to hold" }, async () => expect((await admin.get(`/inventory/purchase-order/${c.sentPoId}`)).hold?.active || false).toBe(false)],
    ["Cancel a PO", "storekeeper", "post", `/inventory/purchase-order/${c.sentPoId}/cancel`, { reason: "not my job to cancel" }, async () => expect((await admin.get(`/inventory/purchase-order/${c.sentPoId}`)).poStatus).not.toBe("cancelled")],
    ["Record a lorry at the gate", "buyer", "post", "/inventory/gate-entries", { purchaseOrder: c.sentPoId, vehicleNumber: "GJ01RL0001", items: [{ poItemId: String(c.sentPo.items[0]._id), challanQty: 5 }] }, null],
    ["Make a GRN", "buyer", "post", "/inventory/grn", { purchaseOrder: c.sentPoId, receiptDate: day(0), items: [{ poItemIndex: 0, receivedQty: 5, storageLocation: seed.bin.id, batchNumber: "X1" }] }, null],
    ["Send a GRN to QC", "inspector", "post", `/inventory/grn/${c.draftGrn}/submit-qc`, {}, async () => expect((await admin.get(`/inventory/grn/${c.draftGrn}`)).grnStatus).toBe("draft")],
    ["Complete QC", "storeManager", "post", `/inventory/grn/${c.pendingGrn}/complete-qc`, { items: [{ itemIndex: 0, acceptedQty: 10, rejectedQty: 0 }] }, async () => expect((await admin.get(`/inventory/grn/${c.pendingGrn}`)).grnStatus).toBe("pending_qc")],
    ["Complete QC", "buyer", "post", `/inventory/grn/${c.pendingGrn}/complete-qc`, { items: [{ itemIndex: 0, acceptedQty: 10, rejectedQty: 0 }] }, async () => expect((await admin.get(`/inventory/grn/${c.pendingGrn}`)).grnStatus).toBe("pending_qc")],
    ["Post to stock", "inspector", "post", `/inventory/grn/${c.passedGrn}/post`, {}, async () => expect((await admin.get(`/inventory/grn/${c.passedGrn}`)).postedToInventory).toBe(false)],
    ["Post to stock", "storekeeper", "post", `/inventory/grn/${c.passedGrn}/post`, {}, async () => expect((await admin.get(`/inventory/grn/${c.passedGrn}`)).postedToInventory).toBe(false)],
    ["Cancel a posted GRN (takes stock out)", "storekeeper", "post", `/inventory/grn/${c.postedGrn}/cancel`, { reason: "not my job to cancel" }, async () => expect((await admin.get(`/inventory/grn/${c.postedGrn}`)).grnStatus).toBe("posted")],
  ];
  for (const [step, job, method, path, body, unchanged] of cases) {
    await test.step(`${step}: ${team.JOBS[job].name} (${job}) is refused`, async () => {
      const client = await team.api(job);
      const payload = typeof body === "function" ? await body() : body;
      const res = await client.try[method](path, payload);
      expect(res.status, `${step} by ${job}`).toBe(403);
      expect(res.message).toBe(DENIED);
      if (unchanged) await unchanged();
    });
  }
});

test("Screens follow the rights: a page outside the role shows the 403 page; a read-only role sees Edit greyed out and no actions", async ({ team, admin, seed }) => {
  test.setTimeout(180_000);
  test.info().annotations.push({ type: "proves", description: "Nobody is offered a button the server would refuse: pages outside a role are closed, read-only roles see the documents without actions." });
  const c = await buildChain(team, admin, seed);
  const forbidden = async (job, url) => {
    const page = await team.page(job);
    await page.goto(url);
    await expect(page.getByRole("heading", { name: "You don't have access to this page" })).toBeVisible();
    await expect(page.getByText("Your role does not include permission for this page. Ask an administrator if you need it.")).toBeVisible();
  };
  await test.step("The inspector cannot open a PO; the buyer cannot open Review; the requester cannot open Quality Check", async () => {
    await forbidden("inspector", `/admin/inventory/purchase-order/${c.sentPoId}`);
    await forbidden("buyer", `/admin/inventory/review/${c.pendingMr}`);
    await forbidden("requester", `/admin/inventory/quality-check/${c.pendingGrn}`);
  });
  const viewer = await team.page("viewer");
  await test.step("Vivek (read-only) on the sent PO: Edit greyed out ('You cannot change purchase orders')", async () => {
    await viewer.goto(`/admin/inventory/purchase-order/${c.sentPoId}`);
    await expect(pillOf(viewer)).toHaveText("Partly received");
    expect(await headButtons(viewer)).toEqual(["Edit (disabled)"]);
    await headBtn(viewer, "Edit").hover({ force: true });
    await expect(viewer.getByRole("tooltip", { name: "You cannot change purchase orders" })).toBeVisible();
  });
  await test.step("Vivek on the selected RFQ: Edit greyed out ('You cannot change RFQs'), no Select / Send for PO", async () => {
    await viewer.goto(`/admin/inventory/vendor-rfq/${c.rfq}`);
    await expect(pillOf(viewer)).toHaveText("Sent for Quotation Review");
    expect(await headButtons(viewer)).toEqual(["Edit (disabled)"]);
    await expect(viewer.getByRole("button", { name: "Send for PO" })).toHaveCount(0);
    await expect(viewer.getByRole("button", { name: "Select", exact: true })).toHaveCount(0);
  });
  await test.step("Vivek on Quality Check (pending) and its GRN: no Complete QC, no Post to stock", async () => {
    await viewer.goto(`/admin/inventory/quality-check/${c.pendingGrn}`);
    await expect(pillOf(viewer)).toHaveText("Pending QC");
    await expect(viewer.getByRole("button", { name: /Complete QC|Post to stock|Skip QC/ })).toHaveCount(0);
    await viewer.goto(`/admin/inventory/quality-check/${c.passedGrn}`);
    await expect(viewer.getByRole("button", { name: /Post to stock|Reset QC/ })).toHaveCount(0);
  });
  await test.step("The inspector on a QC-passed GRN: Reset QC yes, Post to stock no; the store manager: Post to stock", async () => {
    const isha = await team.page("inspector");
    await isha.goto(`/admin/inventory/quality-check/${c.passedGrn}`);
    await expect(headBtn(isha, "Post to stock")).toHaveCount(0);
    await headBtn(isha, "Actions").click();
    await expect(isha.getByRole("menuitem", { name: "Reset QC" })).toBeVisible();
    await isha.keyboard.press("Escape");
    const mohan = await team.page("storeManager");
    await mohan.goto(`/admin/inventory/quality-check/${c.passedGrn}`);
    await expect(headBtn(mohan, "Post to stock")).toBeVisible();
  });
});
