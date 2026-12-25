/**
 * Forward and back through the purchase of a Job Card's paper, clicked by the people who do it (each with only the
 * rights of the job), proving the screens work in both directions:
 *   1. forward to the end (MR → Review → RFQ → 2 quotes → Quotation Review: select → PO → gate entry → GRN → QC part rejected →
 *      posted), then all the way back with the screens' own undo / cancel buttons, then forward again to the same
 *      end figures;
 *   2. zig-zag: every step that has an undo is done, undone at once and done again;
 *   3. back buttons in a state where they must not work are hidden, or refused with a clear message and nothing
 *      changes;
 * plus the bugs found on the way back, each a failing "BUG: …" test with a screenshot until it is fixed.
 * After every step the figures on the screens are compared with the API, and after every back step the API and
 * the screens are compared with the forward step they return to (MR to buy / in RFQ / on order, PO received and
 * pending, stock, quarantine, statuses). The guard (./support.js) fails the test on a console error, an uncaught
 * error or a 5xx in any window. FB_LOG=1 prints the figures of every step.
 */
/* global process */
import {
  test, expect, pillOf, noticeOf, ddmmyyyy, day, idOf, rowsOf, approvedJobCardMr, headBtn, headButtons, currentStep,
  toast, formatMoney, formatDate, evidence, num, activityOf,
} from "./support";

const PAPER = "Art Card - 300 GSM - ITC";
const SHEETS = 800;      // the Job Card's total sheets
const OPENING = 200;     // already in the store at ₹8
const TO_BUY = SHEETS - OPENING; // 600
const REJECTED = 50;     // QC rejects 50 sheets (poor surface)
const ACCEPTED = TO_BUY - REJECTED; // 550
const RATE_A = 9.5;
const RATE_B = 9.2;

test.use({ actionTimeout: 15_000 });

// ------------------------------------------------------------------ the factory and its people
/** Job Card, two paper mills, opening stock, and every person's window and API client */
const setUp = async ({ seed, team, admin, control }) => {
  const jc = await seed.seedJobCard({ sheets: SHEETS });
  const A = idOf(await admin.post("/supplier", { supplierName: "Alpha Paper House", itemTypes: ["paper"], state: { name: "Gujarat" }, gstRegistrationType: "registered", gstNo: "24AAACA1234A1ZQ", status: 1 }));
  const B = idOf(await admin.post("/supplier", { supplierName: "Beta Mills Mumbai", itemTypes: ["paper"], state: { name: "Maharashtra" }, gstRegistrationType: "registered", gstNo: "27AAACB1234B1ZH", status: 1 }));
  const lines = await admin.get(`/inventory/material-requisition/job-card-lines/${jc.id}`);
  const paperLine = rowsOf(lines)[0] || lines.items[0];
  await control.itemStock({ item: paperLine.item, itemName: PAPER, quantity: OPENING, rate: 8, unit: "Sheets", batchNumber: "OPEN-1" });
  const jobs = ["requester", "approver", "buyer", "reviewer", "storekeeper", "inspector", "storeManager", "storeHead"];
  const users = {}; const api = {};
  for (const j of jobs) { users[j] = await team.user(j); api[j] = await team.api(j); }
  const page = async (j) => team.page(j);
  return { jc, A, B, seed, admin, team, users, api, page, binName: seed.bin.name };
};

// ------------------------------------------------------------------ what the API says (the figures compared)
/** The figures of the whole chain, as the API gives them */
const facts = async (w) => {
  const mr = await w.api.approver.get(`/inventory/material-requisition/${w.mrId}`);
  const plan = (await w.api.approver.get(`/inventory/material-requisition/${w.mrId}/rfq-plan`)).items[0];
  const out = {
    mr: { status: mr.mrStatus, decision: mr.items[0].review?.decision || null, sendPending: mr.items[0].rfqSendPending ?? null },
    plan: { toBuy: plan.toBuy, toRfq: plan.toRfq, inRfq: plan.rfqQty, onOrder: plan.onOrder, received: plan.receivedQty },
    rfq: null, po: null, gate: null, grn: null, ret: null,
  };
  const got = async (client, path) => { const r = await client.try.get(path); if (r.status === 404) return null; if (!r.ok) throw new Error(`${path} → ${r.status} ${r.message}`); return r.data; };
  const rfq = w.rfqId ? await got(w.api.buyer, `/inventory/rfq/${w.rfqId}`) : null;
  if (w.rfqId && !rfq) out.rfq = "deleted";
  if (rfq) {
    out.rfq = {
      status: rfq.rfqStatus,
      quotes: (rfq.suppliers || []).filter((s) => s.responseStatus === "quoted").length,
      awarded: (rfq.awards || []).reduce((t, a) => t + (a.quantity || 0), 0),
      ordered: (rfq.awards || []).filter((a) => a.purchaseOrder).reduce((t, a) => t + (a.quantity || 0), 0),
      pos: (rfq.purchaseOrders || []).length,
    };
  }
  const po = w.poId ? await got(w.api.buyer, `/inventory/purchase-order/${w.poId}`) : null;
  if (w.poId && !po) out.po = "deleted";
  if (po) {
    out.po = { status: po.poStatus, received: po.items[0].receivedQty || 0, pending: po.items[0].pendingQty, shortClosed: po.items[0].shortClosedQty || 0 };
  }
  if (w.gateId) out.gate = (await w.api.storekeeper.get(`/inventory/gate-entries/${w.gateId}`)).entryStatus;
  if (w.grnId) {
    const grn = await w.api.storekeeper.get(`/inventory/grn/${w.grnId}`);
    out.grn = grn.grnStatus;
    const l = grn.items[0];
    out.grnLine = { received: l.receivedQty, accepted: l.acceptedQty, rejected: l.rejectedQty, qc: l.qcStatus || null };
    if (grn.purchaseReturn) out.ret = (await w.api.storeManager.get(`/inventory/purchase-return/${idOf(grn.purchaseReturn)}`)).returnStatus;
  }
  const rows = await w.api.storeManager.stockRows(PAPER);
  const usable = rows.filter((r) => r.locationName !== "Quarantine");
  const quarantine = rows.filter((r) => r.locationName === "Quarantine");
  out.stock = {
    usable: usable.reduce((n, r) => n + r.quantity, 0),
    value: Math.round(usable.reduce((n, r) => n + (r.value || 0), 0) * 100) / 100,
    quarantine: quarantine.reduce((n, r) => n + r.quantity, 0),
    total: Math.round(rows.reduce((n, r) => n + (r.value || 0), 0) * 100) / 100,
  };
  return out;
};
/** Only the parts of the figures named: { plan, stock, "po.received", ... } */
const pick = (f, keys) => Object.fromEntries(keys.map((k) => [k, k.split(".").reduce((o, p) => (o == null ? o : o[p]), f)]));

/** The document's history has an entry by this person, with these words and this reason (who / what / why) */
const expectHistory = async (client, type, id, { name, text, why }) => {
  await expect.poll(async () => {
    const list = await client.activity(type, id);
    const hit = (list || []).find((e) => (e.actor?.name || e.actorName) === name
      && (typeof text === "string" ? (e.text || "").includes(text) : text.test(e.text || ""))
      && (!why || `${e.text || ""} ${e.comment || ""}`.includes(why)));
    return hit ? "found" : `none of ${JSON.stringify((list || []).slice(0, 6).map((e) => `${e.actor?.name || e.actorName}: ${e.text}${e.comment ? ` [${e.comment}]` : ""}`))}`;
  }, { message: `history of ${type}: ${name} "${text}" (${why || "no reason"})` }).toBe("found");
};

// ------------------------------------------------------------------ what the screens say
/**
 * Stock Balance (store manager): the paper's row shows the usable quantity, the item total with the quarantine and
 * the value of all of it; the Quarantine page lists the rejected sheets (or nothing)
 */
const expectStockScreen = async (w, { usable, quarantine, total }) => {
  const p = await w.page("storeManager");
  await p.goto("/admin/manufacturing/tracking");
  const row = p.getByRole("row", { name: /Art Card/ }).first();
  await expect(row).toContainText(`${num(usable)} Sheets`);
  await expect(row).toContainText(`${num(usable + quarantine)} Sheets`);
  await expect(row).toContainText(formatMoney(total));
  if (quarantine > 0) await expect(row).toContainText(`${num(quarantine)} quarantine`);
  else await expect(row).not.toContainText("quarantine");
  await p.goto("/admin/inventory/quarantine");
  await expect(p.getByRole("table").first()).toBeVisible();
  const q = p.getByRole("row", { name: /Art Card/ });
  if (quarantine > 0) await expect(q.first()).toContainText(num(quarantine));
  else await expect(q).toHaveCount(0);
};
/**
 * The end of the purchase on the screens: the PO partly received (550 of 600, 50 awaited from the return), the RFQ's
 * award "Awarded 600 Sheets (ordered 600)", the purchase return 50 Sheets × ₹9.50 + GST = ₹560.50
 */
const expectEndScreens = async (w) => {
  const b = await w.page("buyer");
  await b.goto(`/admin/inventory/purchase-order/${w.poId}`);
  await expect(pillOf(b)).toHaveText("To Receive");
  await expect(b.locator("#po-items tbody tr").first()).toContainText(`${num(ACCEPTED)} Sheets`);
  // The RFQ stays "Sent for Quotation Review"; its PO is on the review's step 2 (user decision 2026-10-25)
  await b.goto(`/admin/inventory/vendor-rfq/${w.rfqId}`);
  await expect(pillOf(b)).toHaveText("Sent for Quotation Review");
  await b.goto(`/admin/inventory/quotation-review/${w.csId}`);
  await expect(b.getByRole("table", { name: "Purchase orders from this review" }).getByRole("row", { name: new RegExp(w.poNo) })).toContainText(`${PAPER}: Awarded 600 Sheets (ordered 600)`);
  const grn = await w.api.storeManager.get(`/inventory/grn/${w.grnId}`);
  const m = await w.page("storeManager");
  await m.goto(`/admin/inventory/purchase-return/${idOf(grn.purchaseReturn)}`);
  await expect(pillOf(m)).toHaveText("Not sent");
  // 50 × ₹9.50 = ₹475 + 18% GST (same-state mill) = ₹560.50, at the receipt rate
  const pr = await w.api.storeManager.get(`/inventory/purchase-return/${idOf(grn.purchaseReturn)}`);
  expect(pr.items[0]).toMatchObject({ returnQty: REJECTED, rate: RATE_A });
  expect(pr.totalAmount).toBe(560.5);
  await expect(m.locator("[data-field='totalAmount']")).toContainText(formatMoney(560.5));
  await expect(noticeOf(m)).toContainText(`${REJECTED} Sheets`);
};

/** The RFQ list's "Waiting to buy" view: the MR is (or is not) waiting for an RFQ */
const expectWaiting = async (w, waiting) => {
  const p = await w.page("buyer");
  await p.goto("/admin/inventory/vendor-rfq?view=waiting");
  // Only this MR exists in the test: the view's own count says 1 or 0, and the row is there or not
  await expect(p.getByRole("group", { name: "RFQ status" }).getByRole("button", { name: /^Waiting to buy/ })).toHaveAttribute("data-count", waiting ? "1" : "0");
  await expect(p.getByRole("row").filter({ hasText: w.mrNo })).toHaveCount(waiting ? 1 : 0);
};
/** Inventory › Review row of the paper: "Not sent" / "Sent · <date>" (the RFQ column) */
const reviewRow = (p) => p.locator("#mr-items").getByRole("row", { name: /Art Card/ });

// ------------------------------------------------------------------ forward steps (the buttons people press)
const fwd = {
  /**
   * Ravi: the job's demand holds what stock there is; Material Planning proposes the rest, and he keeps the requisition as a
   * draft (the new flow: a job's material is its demand, a purchase is a requisition)
   */
  async mrDraft(w) {
    const planned = await w.api.requester.post("/inventory/material-planning/run", {});
    const buy = planned.proposals.filter((x) => x.action === "buy" && x.status === "open").map((x) => x._id);
    const departments = await w.api.requester.get("/department");
    const production = (Array.isArray(departments) ? departments : departments.data || departments.rows || []).find((d) => d.name === "Production");
    const prq = await w.api.requester.post("/inventory/material-planning/requisitions", { proposalIds: buy, submit: false, department: production._id });
    w.mrId = prq._id;
    w.mrNo = prq.number;
    const p = await w.page("requester");
    await p.goto(`/admin/inventory/material-requisition/${w.mrId}`);
    await expect(pillOf(p)).toHaveText("Draft");
  },
  /** Ravi: Edit → Submit for approval */
  async mrSubmit(w) {
    const p = await w.page("requester");
    await p.goto(`/admin/inventory/material-requisition/${w.mrId}`);
    await headBtn(p, "Edit").click();
    await headBtn(p, "Submit for approval").click();
    await expect(pillOf(p)).toHaveText("Submitted for approval");
  },
  /** Asha: Inventory › Review → Edit → Approve → Submit decision → Submit (an approved MR: Save) */
  async approve(w) {
    const p = await w.page("approver");
    await p.goto(`/admin/inventory/review/${w.mrId}`);
    await headBtn(p, "Edit").click();
    await p.getByRole("button", { name: `Approve ${PAPER}` }).click();
    // The first review: Submit decision → dialog; an approved MR (item sent back, Edit decisions): Save
    if (await headBtn(p, "Save").isVisible()) {
      await headBtn(p, "Save").click();
      await expect(headBtn(p, "Edit")).toBeVisible();
    } else {
      await headBtn(p, "Submit decision").click();
      const dialog = p.getByRole("alertdialog");
      await dialog.getByRole("button", { name: /^(Submit|Save)$/ }).click();
      await expect(dialog).toBeHidden();
    }
    await expect(currentStep(p)).toHaveAccessibleName("View Approved");
    await expect(reviewRow(p)).toContainText("Not sent");
  },
  /** Asha: Edit → Send … for RFQ */
  async sendForRfq(w) {
    const p = await w.page("approver");
    await p.goto(`/admin/inventory/review/${w.mrId}`);
    await headBtn(p, "Edit").click();
    await p.getByRole("button", { name: `Send ${PAPER} for RFQ` }).click();
    await expect(p.getByRole("button", { name: `Send ${PAPER} for RFQ` })).toHaveCount(0);
    await headBtn(p, "Cancel").click();
    await expect(reviewRow(p)).toContainText(`Sent · ${formatDate(new Date())}`);
  },
  /** Bharat: Waiting to buy → Create RFQ → both mills → Save Draft */
  async rfqDraft(w) {
    const p = await w.page("buyer");
    await p.goto("/admin/inventory/vendor-rfq?view=waiting");
    await p.getByRole("row").filter({ hasText: w.mrNo }).getByRole("button", { name: "Actions" }).click(); // the row's ⋮ menu
    await p.locator(".chakra-popover__content:visible").getByRole("button", { name: "Create RFQ" }).click();
    await expect(p).toHaveURL(/\/vendor-rfq\/new\?mrId=/);
    await expect(p.getByText(PAPER).first()).toBeVisible({ timeout: 15_000 });
    // A paper opens in Kg (12-sheets-counted); these mills quote by the sheet
    await p.getByRole("combobox", { name: "Unit" }).selectOption("Sheets");
    await p.getByRole("row", { name: /Alpha Paper House/ }).click();
    await p.getByRole("row", { name: /Beta Mills Mumbai/ }).click();
    await p.getByPlaceholder("DD/MM/YYYY").first().pressSequentially(ddmmyyyy(5));
    await p.getByRole("button", { name: /Save Draft/ }).click();
    await expect(p).toHaveURL(/\/inventory\/vendor-rfq\/[0-9a-f]{24}$/, { timeout: 15_000 });
    w.rfqId = p.url().split("/").pop();
    w.rfqNo = (await w.api.buyer.get(`/inventory/rfq/${w.rfqId}`)).rfqNumber;
    await expect(pillOf(p)).toHaveText("Draft");
  },
  /** Bharat: Edit → Send to suppliers… → I will send it myself → Mark as sent */
  async rfqSend(w) {
    const p = await w.page("buyer");
    await p.goto(`/admin/inventory/vendor-rfq/${w.rfqId}`);
    await headBtn(p, "Edit").click();
    await headBtn(p, "Send to suppliers…").click();
    const send = p.getByRole("dialog", { name: /Send RFQ/ });
    await send.getByRole("radio", { name: /I will send it myself/ }).check({ force: true });
    await send.getByRole("button", { name: "Mark as sent" }).click();
    await expect(pillOf(p)).toHaveText("Sent");
  },
  /** Bharat: Record quote… → (whose quote) → ref, validity, rate → Save Quote */
  async quote(w, supplierName, rate, ref) {
    const p = await w.page("buyer");
    if (!p.url().includes(`/vendor-rfq/${w.rfqId}`)) await p.goto(`/admin/inventory/vendor-rfq/${w.rfqId}`);
    if (!(await headBtn(p, "Record quote…").count())) await headBtn(p, "Edit").click();
    await headBtn(p, "Record quote…").click();
    const pickOne = p.getByRole("alertdialog", { name: "Whose quote?" });
    const modal = p.getByRole("dialog", { name: new RegExp(`Record Quote from ${supplierName}`) });
    await expect(pickOne.or(modal)).toBeVisible();
    if (await pickOne.isVisible()) await pickOne.getByRole("button", { name: supplierName }).click();
    await expect(modal).toBeVisible();
    await modal.getByRole("textbox", { name: "Supplier Ref. No." }).fill(ref);
    await modal.getByRole("textbox", { name: "Valid Until" }).fill(ddmmyyyy(30));
    const line = modal.getByRole("row", { name: /Art Card/ });
    await expect(line.getByRole("spinbutton").nth(0)).toHaveValue(String(TO_BUY));
    await line.getByRole("spinbutton").nth(1).fill(String(rate));
    await modal.getByRole("button", { name: "Save Quote" }).click();
    await expect(modal).toBeHidden();
  },
  /** Bharat: Compare (view-only) → Send for Quotation Review → Send (the RFQ is in review: its CS is kept as w.csId) */
  async sendForReview(w) {
    const p = await w.page("buyer");
    await p.goto(`/admin/inventory/vendor-rfq/${w.rfqId}`);
    await expect(currentStep(p)).toHaveAccessibleName("View Compare");
    await headBtn(p, "Send for Quotation Review").click();
    const dialog = p.getByRole("alertdialog", { name: /for Quotation Review\?/ });
    await dialog.getByRole("button", { name: "Send for Quotation Review" }).click();
    await expect(dialog).toBeHidden();
    await expect(noticeOf(p)).toContainText("Sent for Quotation Review: CS-");
    const rfq = await w.api.buyer.get(`/inventory/rfq/${w.rfqId}`);
    w.csId = idOf(rfq.quotationReview);
    w.csNo = rfq.quotationReview.csNumber;
  },
  /** Rekha (reviewer): the Quotation Review → Select on Alpha's column → reason → Select supplier */
  async select(w) {
    if (!w.csId || w.csFor !== w.rfqId) { await fwd.sendForReview(w); w.csFor = w.rfqId; }
    const p = await w.page("reviewer");
    await p.goto(`/admin/inventory/quotation-review/${w.csId}`);
    await expect(pillOf(p)).toHaveText("Pending review");
    await p.locator("#cs-compare").getByRole("columnheader").filter({ hasText: "Alpha Paper House" }).getByRole("button", { name: "Select", exact: true }).click();
    const choose = p.getByRole("dialog", { name: "Select supplier" });
    await choose.getByRole("textbox", { name: "Reason" }).fill("Same-state mill: full GST credit and delivery in two days");
    await choose.getByRole("button", { name: "Select supplier" }).click();
    await expect(choose).toBeHidden();
    await expect(pillOf(p)).toHaveText("Supplier selected");
  },
  /** Rekha: the Quotation Review → Send for PO → Send for PO (a draft PO without a number, which opens) */
  async sendForPo(w) {
    const p = await w.page("reviewer");
    await p.goto(`/admin/inventory/quotation-review/${w.csId}`);
    await headBtn(p, "Send for PO").click();
    const confirm = p.getByRole("alertdialog", { name: "Send for PO?" });
    await confirm.getByRole("button", { name: "Send for PO" }).click();
    await expect(p).toHaveURL(/\/inventory\/purchase-order\/[0-9a-f]{24}$/, { timeout: 15_000 });
    const rfq = await w.api.buyer.get(`/inventory/rfq/${w.rfqId}`);
    w.poId = idOf(rfq.purchaseOrders[0]);
    expect(p.url().split("/").pop()).toBe(w.poId);
    // The buyer's RFQ page: its work ended at the send (user decision 2026-10-25); the PO is the review's
    const b = await w.page("buyer");
    await b.goto(`/admin/inventory/vendor-rfq/${w.rfqId}`);
    await expect(pillOf(b)).toHaveText("Sent for Quotation Review");
  },
  /** Bharat: open the draft PO → Edit → Mode of transport → Send to supplier… → Mark as sent */
  async poSend(w) {
    const p = await w.page("buyer");
    await p.goto(`/admin/inventory/purchase-order/${w.poId}`);
    await expect(pillOf(p)).toHaveText("Draft");
    await headBtn(p, "Edit").click();
    await p.getByLabel("Mode of transport").selectOption({ index: 1 });
    await headBtn(p, "Send to supplier…").click();
    const dialog = p.getByRole("dialog", { name: /Send the PO to/ });
    await dialog.getByRole("radio", { name: /I will send it myself/ }).check({ force: true });
    await dialog.getByRole("button", { name: "Mark as sent" }).click();
    await expect(pillOf(p)).toHaveText("To Receive");
    w.poNo = (await w.api.buyer.get(`/inventory/purchase-order/${w.poId}`)).poNumber;
  },
  /** Sanjay: New gate entry for the PO → vehicle, challan, 600 → Record at gate */
  async gate(w, challan = "AP-DC-118") {
    const p = await w.page("storekeeper");
    await p.goto("/admin/inventory/gate-entry/create");
    await p.getByRole("combobox", { name: "Purchase Order" }).selectOption({ label: `${w.poNo} · Alpha Paper House` });
    await p.getByRole("textbox", { name: "Vehicle no." }).fill("GJ01AB4321");
    await p.getByRole("textbox", { name: "Challan no." }).fill(challan);
    await p.getByRole("spinbutton", { name: "Packages" }).fill("3");
    await p.getByRole("row", { name: /Art Card/ }).getByRole("spinbutton").fill(String(TO_BUY));
    await p.getByRole("button", { name: "Record at gate" }).click();
    await expect(p).toHaveURL(/\/inventory\/gate-entry$/);
    const gates = rowsOf(await w.api.storekeeper.get("/inventory/gate-entries", { limit: 50 }))
      .filter((g) => String(g.purchaseOrder?._id || g.purchaseOrder) === w.poId && g.entryStatus === "open");
    expect(gates).toHaveLength(1);
    w.gateId = gates[0]._id; w.gateNo = gates[0].gateEntryNumber;
  },
  /** Sanjay: the gate entry → Make GRN → 600 received, batch, bin → Send to QC */
  async grn(w, batch = "AP-B1") {
    const p = await w.page("storekeeper");
    await p.goto(`/admin/inventory/gate-entry/edit/${w.gateId}`);
    await p.getByRole("button", { name: "Make GRN" }).click();
    await expect(p).toHaveURL(/\/inventory\/grn\/new\?/);
    const row = p.getByRole("row", { name: /Art Card/ });
    await expect(row.getByRole("spinbutton").first()).toHaveValue(String(TO_BUY));
    await row.getByRole("spinbutton").nth(1).fill(String(TO_BUY));
    await row.getByRole("textbox", { name: /^Batch/ }).fill(batch);
    await row.getByRole("button", { name: "Select location" }).click();
    await p.getByRole("menuitem", { name: w.binName }).click();
    // The form saves the draft; it is sent to Quality Check from its page (owner 2026-11-16: no Send to QC on the form)
    await p.getByRole("button", { name: "Save Draft" }).click();
    await expect(p).toHaveURL(/\/inventory\/grn\/[0-9a-f]{24}$/, { timeout: 15_000 });
    await p.getByRole("button", { name: "Send to QC" }).click();
    await expect(p.getByRole("button", { name: "Open Quality Check" })).toBeVisible({ timeout: 15_000 });
    w.grnId = p.url().split("/").pop();
    w.grnNo = (await w.api.storekeeper.get(`/inventory/grn/${w.grnId}`)).grnNumber;
    await expect(pillOf(p)).toHaveText("Pending QC");
  },
  /** Isha: Quality Check → 50 rejected (poor surface), 550 accepted → Complete QC */
  async qc(w) {
    const p = await w.page("inspector");
    await p.goto(`/admin/inventory/quality-check/${w.grnId}`);
    await expect(pillOf(p)).toHaveText("Pending QC");
    if (!(await headBtn(p, "Complete QC").count())) await headBtn(p, "Edit").click();
    const row = p.getByRole("row", { name: /Art Card/ });
    await row.getByRole("spinbutton", { name: `Rejected ${PAPER}` }).fill(String(REJECTED));
    await row.getByRole("combobox", { name: `Rejection reason ${PAPER}` }).selectOption("poor_surface");
    await expect(row).toContainText(`${ACCEPTED} Sheets`);
    await headBtn(p, "Complete QC").click();
    await expect(toast(p, "not posted to stock")).toBeVisible();
    await expect(pillOf(p)).not.toHaveText("Pending QC");
  },
  /** Mohan: Quality Check → Post to stock */
  async post(w) {
    const p = await w.page("storeManager");
    await p.goto(`/admin/inventory/quality-check/${w.grnId}`);
    await headBtn(p, "Post to stock").click();
    await expect(pillOf(p)).toHaveText("Posted");
  },
};

// ------------------------------------------------------------------ back steps (the screens' undo / cancel buttons)
const back = {
  /** Kiran (store in-charge): GRN page → Actions → Cancel… → reason → Cancel GRN */
  async cancelGrn(w, job, reason) {
    const p = await w.page(job);
    await p.goto(`/admin/inventory/grn/${w.grnId}`);
    await headBtn(p, "Actions").click();
    await p.getByRole("menuitem", { name: "Cancel…" }).click();
    const dialog = p.getByRole("alertdialog", { name: new RegExp(`Cancel ${w.grnNo}`) });
    await dialog.getByRole("textbox").fill(reason);
    await dialog.getByRole("button", { name: /Cancel (GRN|document)/ }).click();
    await expect(dialog).toBeHidden();
    await expect(pillOf(p)).toHaveText("Cancelled");
    await expect(noticeOf(p)).toContainText(reason);
    return p;
  },
  /** Isha: Quality Check → Actions → Reset QC */
  async resetQc(w) {
    const p = await w.page("inspector");
    await p.goto(`/admin/inventory/quality-check/${w.grnId}`);
    await headBtn(p, "Actions").click();
    await p.getByRole("menuitem", { name: "Reset QC" }).click();
    await expect(toast(p, "QC reset")).toBeVisible();
    await expect(pillOf(p)).toHaveText("Pending QC");
  },
  /** Sanjay: gate entry → Cancel → reason → Cancel entry */
  async cancelGate(w, reason) {
    const p = await w.page("storekeeper");
    await p.goto(`/admin/inventory/gate-entry/edit/${w.gateId}`);
    await p.getByRole("button", { name: "Cancel", exact: true }).click();
    const dialog = p.getByRole("alertdialog", { name: `Cancel ${w.gateNo}?` });
    await dialog.getByRole("textbox").fill(reason);
    await dialog.getByRole("button", { name: "Cancel entry" }).click();
    await expect(dialog).toBeHidden();
    await expect(p.getByText(`Cancelled: ${reason}`)).toBeVisible();
    await expect(p.getByRole("button", { name: "Make GRN" })).toHaveCount(0);
  },
  /** Bharat: Purchase Orders list → the PO's Cancel PO → reason → Cancel PO */
  async cancelPo(w, reason) {
    const p = await w.page("buyer");
    await p.goto("/admin/inventory/purchase-order?view=all");
    await p.getByRole("row").filter({ hasText: w.poNo }).getByRole("button", { name: "Actions" }).click(); // the row's ⋮ menu
    await p.locator(".chakra-popover__content:visible").getByRole("button", { name: "Cancel PO" }).click();
    const dialog = p.getByRole("alertdialog", { name: new RegExp(`Cancel ${w.poNo}`) });
    await dialog.getByRole("textbox").fill(reason);
    await dialog.getByRole("button", { name: "Cancel PO" }).click();
    await expect(dialog).toBeHidden();
    await p.goto(`/admin/inventory/purchase-order/${w.poId}`);
    await expect(pillOf(p)).toHaveText("Cancelled");
    await expect(noticeOf(p)).toContainText(reason);
  },
  /** Rekha: the Quotation Review → the selected supplier's ⋮ → Undo selection… → reason → Undo selection */
  async undoSelection(w, supplierName, reason) {
    const p = await w.page("reviewer");
    await p.goto(`/admin/inventory/quotation-review/${w.csId}`);
    await p.getByRole("button", { name: `Actions for ${supplierName}'s quotation` }).click();
    await p.getByRole("menuitem", { name: "Undo selection…" }).click();
    const dialog = p.getByRole("alertdialog", { name: "Undo the supplier selection?" });
    await dialog.getByRole("textbox").fill(reason);
    await dialog.getByRole("button", { name: "Undo selection" }).click();
    await expect(dialog).toBeHidden();
    await expect(pillOf(p)).toHaveText("Pending review");
    // Still with the reviewer: from the RFQ's side it stays "Sent for Quotation Review"
    const b = await w.page("buyer");
    await b.goto(`/admin/inventory/vendor-rfq/${w.rfqId}`);
    await expect(pillOf(b)).toHaveText("Sent for Quotation Review");
  },
  /** Rekha: the Quotation Review → Send back… → remark → Send back (the RFQ opens again for the buyer) */
  async sendBackReview(w, remark) {
    const p = await w.page("reviewer");
    await p.goto(`/admin/inventory/quotation-review/${w.csId}`);
    await headBtn(p, "Send back…").click();
    const dialog = p.getByRole("alertdialog", { name: /back to the buyer\?/ });
    await dialog.getByRole("textbox").fill(remark);
    await dialog.getByRole("button", { name: "Send back" }).click();
    await expect(dialog).toBeHidden();
    await expect(pillOf(p)).toHaveText("Sent back");
    const b = await w.page("buyer");
    await b.goto(`/admin/inventory/vendor-rfq/${w.rfqId}`);
    await expect(noticeOf(b)).toContainText("(Sent back)");
  },
  /** Rekha: the Quotation Review → Cancel… → reason → Cancel review (the RFQ is free again) */
  async cancelReview(w, reason) {
    const p = await w.page("reviewer");
    await p.goto(`/admin/inventory/quotation-review/${w.csId}`);
    await headBtn(p, "Cancel…").click();
    const dialog = p.getByRole("alertdialog", { name: /^Cancel CS-/ });
    await dialog.getByRole("textbox").fill(reason);
    await dialog.getByRole("button", { name: "Cancel review" }).click();
    await expect(dialog).toBeHidden();
    await expect(pillOf(p)).toHaveText("Cancelled");
  },
  /** Bharat: RFQ page (Compare: its ⋮ menu is on the grid, no Edit there) → the supplier's ⋮ → Remove quotation… → reason */
  async removeQuote(w, supplierName, reason) {
    const p = await w.page("buyer");
    await p.goto(`/admin/inventory/vendor-rfq/${w.rfqId}`);
    if (await headBtn(p, "Edit").count()) await headBtn(p, "Edit").click();
    await p.getByRole("button", { name: `Actions for ${supplierName}'s quotation` }).click();
    await p.getByRole("menuitem", { name: /^Remove/ }).click();
    const dialog = p.getByRole("alertdialog", { name: /^Remove / });
    await dialog.getByRole("textbox").fill(reason);
    await dialog.getByRole("button", { name: "Remove quotation" }).click();
    await expect(dialog).toBeHidden();
    await expect(toast(p, "Quotation removed")).toBeVisible();
  },
  /** Bharat: RFQ list → the RFQ's Cancel RFQ → reason → Cancel document */
  async cancelRfq(w, reason) {
    const p = await w.page("buyer");
    await p.goto("/admin/inventory/vendor-rfq?view=all");
    await p.getByRole("row").filter({ hasText: w.rfqNo }).getByRole("button", { name: "Actions" }).click(); // the row's ⋮ menu
    await p.locator(".chakra-popover__content:visible").getByRole("button", { name: "Cancel RFQ" }).click();
    const dialog = p.getByRole("alertdialog", { name: `Cancel ${w.rfqNo}?` });
    await dialog.getByRole("textbox").fill(reason);
    await dialog.getByRole("button", { name: "Cancel document" }).click();
    await expect(dialog).toBeHidden();
    await p.goto(`/admin/inventory/vendor-rfq/${w.rfqId}`);
    await expect(pillOf(p)).toHaveText("Cancelled");
  },
  /** Ravi: the MR list's Purchase requisitions view → the draft's delete button → reason → Delete */
  async deleteMrDraft(w) {
    const p = await w.page("requester");
    await p.goto("/admin/inventory/material-requisition?kind=prq");
    const row = p.getByRole("row").filter({ hasText: w.mrNo });
    await expect(row).toHaveCount(1);
    // Row actions behind ⋮: View, Edit, Delete
    await row.getByRole("button", { name: "Actions" }).click();
    await p.locator(".chakra-popover__content:visible").getByRole("button", { name: "Delete", exact: true }).click();
    const confirm = p.getByRole("alertdialog").or(p.getByRole("dialog")).filter({ hasText: "Are you sure you want to delete this Material Requisition?" });
    await confirm.getByRole("button", { name: "Select Reason" }).click();
    await p.getByRole("menuitem").first().click();
    await p.keyboard.press("Escape");
    await confirm.getByRole("button", { name: "Delete" }).click();
    await expect(p.getByRole("row").filter({ hasText: w.mrNo })).toHaveCount(0);
  },
  /** Bharat: the draft RFQ → Edit → Delete this draft → Delete */
  async deleteRfqDraft(w) {
    const p = await w.page("buyer");
    await p.goto(`/admin/inventory/vendor-rfq/${w.rfqId}`);
    await headBtn(p, "Edit").click();
    await p.getByRole("button", { name: "Delete this draft" }).click();
    const dialog = p.getByRole("alertdialog", { name: `Delete ${w.rfqNo}?` });
    await dialog.getByRole("button", { name: "Delete" }).click();
    await expect(dialog).toBeHidden();
    await expect(p).toHaveURL(/\/inventory\/vendor-rfq(\?.*)?$/);
  },
  /** Bharat: the draft PO → Edit → Delete this draft → Delete */
  async deletePoDraft(w) {
    const p = await w.page("buyer");
    await p.goto(`/admin/inventory/purchase-order/${w.poId}`);
    await headBtn(p, "Edit").click();
    await p.getByRole("button", { name: "Delete this draft" }).click();
    const dialog = p.getByRole("alertdialog", { name: "Delete this draft PO?" });
    await dialog.getByRole("button", { name: "Delete" }).click();
    await expect(dialog).toBeHidden();
    await expect(p).toHaveURL(/\/inventory\/purchase-order(\?.*)?$/);
  },
  /** Asha: Review → Edit → Undo send */
  async undoSend(w) {
    const p = await w.page("approver");
    await p.goto(`/admin/inventory/review/${w.mrId}`);
    await headBtn(p, "Edit").click();
    await p.getByRole("button", { name: `Undo send ${PAPER}` }).click();
    await expect(p.getByRole("button", { name: `Send ${PAPER} for RFQ` })).toBeVisible();
    await headBtn(p, "Cancel").click();
    await expect(reviewRow(p)).toContainText("Not sent");
  },
  /** Bharat: Waiting to buy → Send back → reason → Send back */
  async sendBack(w, reason) {
    const p = await w.page("buyer");
    await p.goto("/admin/inventory/vendor-rfq?view=waiting");
    await p.getByRole("row").filter({ hasText: w.mrNo }).getByRole("button", { name: "Actions" }).click(); // the row's ⋮ menu
    await p.locator(".chakra-popover__content:visible").getByRole("button", { name: "Send back" }).click();
    const dialog = p.getByRole("alertdialog");
    await dialog.getByRole("textbox").fill(reason);
    await dialog.getByRole("button", { name: "Send back" }).click();
    await expect(dialog).toBeHidden();
    await expect(p.getByRole("row").filter({ hasText: w.mrNo })).toHaveCount(0);
  },
  /** Asha: Review → Edit → Reject → reason → Submit decision → Save */
  async reject(w, reason) {
    const p = await w.page("approver");
    await p.goto(`/admin/inventory/review/${w.mrId}`);
    await headBtn(p, "Edit").click();
    await p.getByRole("button", { name: `Reject ${PAPER}` }).click();
    await p.getByRole("textbox", { name: `Reason ${PAPER}` }).fill(reason);
    // The first review: Submit decision → dialog; an approved MR (item sent back, Edit decisions): Save
    if (await headBtn(p, "Save").isVisible()) {
      await headBtn(p, "Save").click();
      await expect(headBtn(p, "Save")).toHaveCount(0);
      return;
    }
    await headBtn(p, "Submit decision").click();
    const dialog = p.getByRole("alertdialog");
    await expect(dialog.getByTestId("decision-summary")).toHaveText("1 rejected");
    await dialog.getByRole("button", { name: /^(Submit|Save)$/ }).click();
    await expect(dialog).toBeHidden();
  },
  /** Ravi: MR page → Edit → Resubmit … → Resubmit for review */
  async resubmit(w) {
    const p = await w.page("requester");
    await p.goto(`/admin/inventory/material-requisition/${w.mrId}`);
    await headBtn(p, "Edit").click();
    await p.getByRole("button", { name: `Resubmit ${PAPER}` }).click();
    await headBtn(p, "Resubmit for review").click();
    await expect(pillOf(p)).toHaveText("Submitted for approval");
  },
};

// ================================================================== TEST 1
// needs the rebuilt production step (2026-12-24): every test starts from a Job Card's paper
test.skip("forward → all the way back → forward again: every undo restores the figures of the step before it", async ({ seed, team, admin, control }) => {
  test.setTimeout(900_000);
  test.info().annotations.push(
    { type: "proves", description: "Every forward step of the purchase can be taken back from the screens, in reverse, by the person whose job it is; after each back step the screens and the API show the figures of the forward step it returns to." },
    { type: "proves", description: "After going all the way back, the same purchase made again ends with the same stock, quarantine, PO and MR figures as the first time." },
  );
  const w = await setUp({ seed, team, admin, control });
  const F = {}; // the figures after each forward step
  const log = (name, f) => process.env.FB_LOG && console.log(`${name}: ${JSON.stringify(f)}`);

  // ---------------------------------------------------------------- forward
  await test.step("F1 Ravi raises the MR from the Job Card and submits it for approval", async () => {
    await fwd.mrDraft(w);
    F.draft = await facts(w);
    await fwd.mrSubmit(w);
    F.submitted = await facts(w);
    log("submitted", F.submitted);
    expect(F.submitted.mr).toMatchObject({ status: "pending_approval" });
  });
  await test.step("F2 Asha approves it in Review (To RFQ 600, not sent yet)", async () => {
    await fwd.approve(w);
    F.approved = await facts(w);
    log("approved", F.approved);
    expect(F.approved.mr).toMatchObject({ status: "approved", decision: "approved", sendPending: true });
    expect(F.approved.plan).toMatchObject({ toBuy: TO_BUY, toRfq: 0, inRfq: 0, onOrder: 0 });
    await expectWaiting(w, false);
  });
  await test.step("F3 Asha sends it for RFQ: waiting to buy 600", async () => {
    await fwd.sendForRfq(w);
    F.sent = await facts(w);
    log("sent", F.sent);
    expect(F.sent.plan).toMatchObject({ toBuy: TO_BUY, toRfq: TO_BUY, inRfq: 0, onOrder: 0 });
    await expectWaiting(w, true);
  });
  await test.step("F4 Bharat makes the RFQ for both mills and sends it", async () => {
    await fwd.rfqDraft(w);
    F.rfqDraft = await facts(w);
    log("rfqDraft", F.rfqDraft);
    await fwd.rfqSend(w);
    F.rfqSent = await facts(w);
    log("rfqSent", F.rfqSent);
    expect(F.rfqSent.plan).toMatchObject({ toBuy: 0, toRfq: 0, inRfq: TO_BUY, onOrder: 0 });
    expect(F.rfqSent.rfq).toMatchObject({ status: "sent", quotes: 0 });
    await expectWaiting(w, false);
  });
  await test.step("F5 Bharat records Alpha's quote (₹9.50) and Beta's (₹9.20)", async () => {
    await fwd.quote(w, "Alpha Paper House", RATE_A, "AP-771");
    F.quoteA = await facts(w);
    await fwd.quote(w, "Beta Mills Mumbai", RATE_B, "BM-2044");
    F.quotes = await facts(w);
    log("quotes", F.quotes);
    expect(F.quotes.rfq).toMatchObject({ status: "all_received", quotes: 2 });
  });
  await test.step("F6 Bharat sends the quotes for Quotation Review; Rekha selects Alpha (reason): awarded 600, nothing ordered", async () => {
    await fwd.select(w);
    F.selected = await facts(w);
    log("selected", F.selected);
    expect(F.selected.rfq).toMatchObject({ status: "closed", awarded: TO_BUY, ordered: 0 });
    expect(F.selected.plan).toMatchObject({ toBuy: 0, inRfq: TO_BUY, onOrder: 0 });
  });
  await test.step("F7 Rekha: Send for PO on the review: a draft PO (it opens); 'Awarded 600 (ordered 600)' on the RFQ", async () => {
    await fwd.sendForPo(w);
    F.draftPo = await facts(w);
    log("draftPo", F.draftPo);
    // The draft PO is on the review's step 2 (the RFQ shows no PO, user decision 2026-10-25)
    const p = await w.page("reviewer");
    await p.goto(`/admin/inventory/quotation-review/${w.csId}`);
    await expect(p.getByRole("table", { name: "Purchase orders from this review" }).getByRole("row", { name: /Draft PO/ })).toContainText(`${PAPER}: Awarded 600 Sheets (ordered 600)`);
  });
  await test.step("F8 Bharat sends the PO: on order 600, pending 600", async () => {
    await fwd.poSend(w);
    F.poSent = await facts(w);
    log("poSent", F.poSent);
    expect(F.poSent.po).toMatchObject({ status: "sent_to_vendor", received: 0, pending: TO_BUY });
    expect(F.poSent.plan).toMatchObject({ toBuy: 0, inRfq: 0, onOrder: TO_BUY });
  });
  await test.step("F9 Sanjay records the lorry at the gate", async () => {
    await fwd.gate(w);
    F.gate = await facts(w);
    log("gate", F.gate);
    expect(F.gate.gate).toBe("open");
  });
  await test.step("F10 Sanjay makes the GRN from the gate entry and sends it to QC", async () => {
    await fwd.grn(w);
    F.grn = await facts(w);
    log("grn", F.grn);
    expect(F.grn).toMatchObject({ gate: "received", grn: "pending_qc" });
  });
  await test.step("F11 Isha accepts 550 and rejects 50 (poor surface)", async () => {
    await fwd.qc(w);
    F.qc = await facts(w);
    log("qc", F.qc);
  });
  await test.step("F12 Mohan posts it: 750 usable (200 + 550), 50 in quarantine, a purchase return", async () => {
    await fwd.post(w);
    F.posted = await facts(w);
    log("posted", F.posted);
    expect(F.posted.stock).toMatchObject({ usable: OPENING + ACCEPTED, quarantine: REJECTED });
    await expectStockScreen(w, F.posted.stock);
    await expectEndScreens(w);
  });

  // ---------------------------------------------------------------- back, in reverse, with the screens' buttons
  // The route the screens allow: a cancelled PO's quantity is back on its MR at once (owner rule 2026-10-30: nothing to
  // release on the review); Undo selection and Remove quotation are for an RFQ that never had a PO (the zig-zag test
  // uses them); Review's "Undo send" cannot be
  // reached once the page is reopened (BUG test below), so the buyer sends the MR back to Review instead; a rejection
  // of the item sent back strands the MR (BUG test below), so Asha decides it again (approves).
  /** The figures now equal those of the forward step the undo returns to (only the parts named) */
  const same = async (label, forward, keys) => {
    const now = await facts(w);
    log(label, now);
    expect(pick(now, keys), `${label}: the figures of the forward step it returns to`).toEqual(pick(forward, keys));
    return now;
  };
  const gatePage = async (badge, { makeGrn }) => {
    const p = await w.page("storekeeper");
    await p.goto(`/admin/inventory/gate-entry/edit/${w.gateId}`);
    await expect(p.getByText(w.gateNo, { exact: true }).last()).toBeVisible();
    await expect(p.locator(".chakra-badge").filter({ hasText: new RegExp(`^${badge.replace(/[()]/g, "\\$&")}$`) })).toBeVisible();
    await expect(p.getByRole("button", { name: "Make GRN" })).toHaveCount(makeGrn ? 1 : 0);
  };
  const poPage = async (pill, notice) => {
    const p = await w.page("buyer");
    await p.goto(`/admin/inventory/purchase-order/${w.poId}`);
    await expect(pillOf(p)).toHaveText(pill);
    if (notice) await expect(noticeOf(p)).toContainText(notice);
    return p;
  };

  await test.step("B1 Kiran (store in-charge) cancels the posted GRN (GRN page → Actions → Cancel…, reason): stock 200 again, the return cancelled, the PO expects 600, the gate entry open", async () => {
    const p = await back.cancelGrn(w, "storeHead", "Wrong consignment booked against this PO");
    const now = await same("B1", F.gate, ["plan", "stock", "po", "gate", "rfq"]);
    expect(now).toMatchObject({ grn: "cancelled", ret: "cancelled" });
    await expectHistory(w.api.storeHead, "grn", w.grnId, { name: w.users.storeHead.name, text: "Cancelled", why: "Wrong consignment booked against this PO" });
    await expect(activityOf(p)).toContainText(`${w.users.storeHead.name}`);
    await expectStockScreen(w, now.stock);
    await poPage("To Receive", "Goods can be received against it");
    await gatePage("At the gate", { makeGrn: true });
  });
  await test.step("B2 A fresh GRN from the open gate entry goes to QC and is passed; Isha resets QC (Actions → Reset QC); Sanjay cancels the GRN (Actions → Cancel…, reason)", async () => {
    w.firstGrn = { id: w.grnId, no: w.grnNo };
    await fwd.grn(w, "AP-B2");
    expect(w.grnId).not.toBe(w.firstGrn.id);
    await same("B2 fresh GRN", F.grn, ["plan", "stock", "po", "gate", "grn", "grnLine"]);
    await fwd.qc(w);
    await same("B2 QC", F.qc, ["plan", "stock", "po", "gate", "grn", "grnLine"]);
    await back.resetQc(w);
    // The line is as it was sent to QC (the 550 / 50 result is gone), nothing in quarantine
    const reset = await same("B2 reset QC", F.grn, ["plan", "stock", "po", "gate", "grn", "grnLine"]);
    expect(reset.stock.quarantine).toBe(0);
    // Pending QC again: the inspector can enter it again, nothing to post
    const qcPage = await w.page("inspector");
    await expect(headBtn(qcPage, "Post to stock")).toHaveCount(0);
    await back.cancelGrn(w, "storekeeper", "Lorry to be re-checked, receipt booked too early");
    const now = await same("B2 GRN cancelled", F.gate, ["plan", "stock", "po", "gate"]);
    expect(now.grn).toBe("cancelled");
    await expectHistory(w.api.storekeeper, "grn", w.grnId, { name: w.users.storekeeper.name, text: "Cancelled", why: "Lorry to be re-checked, receipt booked too early" });
    await gatePage("At the gate", { makeGrn: true });
  });
  await test.step("B3 Sanjay cancels the gate entry (Cancel, reason): the PO is just 'sent' again, 600 pending, no gate entry open", async () => {
    await back.cancelGate(w, "Entry made by mistake, lorry left");
    const now = await same("B3", F.poSent, ["plan", "stock", "po", "rfq"]);
    expect(now.gate).toBe("cancelled");
    await expectHistory(w.api.storekeeper, "gateEntry", w.gateId, { name: w.users.storekeeper.name, text: "Cancelled", why: "Entry made by mistake, lorry left" });
    await gatePage("Cancelled", { makeGrn: false });
    await poPage("To Receive", "Goods can be received against it");
  });
  await test.step("B4 Bharat cancels the PO from the PO list (Cancel PO, reason): its 600 are back on the MR to buy again (owner rule 2026-10-30), as when it was sent for RFQ", async () => {
    await back.cancelPo(w, "Client put the job on hold");
    // The MR's figures and the stock are those of "sent for RFQ"; the RFQ keeps its award used up by the cancelled PO
    const now = await same("B4", F.sent, ["plan", "stock"]);
    expect(now.po.status).toBe("cancelled");
    expect(now.rfq).toMatchObject({ status: "closed", awarded: 600, ordered: 0, quotes: 2 });
    await expectHistory(w.api.buyer, "po", w.poId, { name: w.users.buyer.name, text: "Cancelled", why: "Client put the job on hold" });
    await expectWaiting(w, true);
    // The PO list: the cancelled PO is no longer cancellable
    const p = await w.page("buyer");
    await p.goto("/admin/inventory/purchase-order?view=all");
    await p.getByRole("row").filter({ hasText: w.poNo }).getByRole("button", { name: "Actions" }).click(); // the row's ⋮ menu
    await expect(p.locator(".chakra-popover__content:visible").getByRole("button", { name: "View", exact: true })).toBeVisible();
    await expect(p.locator(".chakra-popover__content:visible").getByRole("button", { name: "Cancel PO" })).toHaveCount(0);
    await p.keyboard.press("Escape");
  });
  await test.step("B5 Rekha's Quotation Review keeps nothing to release (owner rule): no Release to new RFQ; asked anyway, refused saying where the 600 went", async () => {
    const p = await w.page("reviewer");
    await p.goto(`/admin/inventory/quotation-review/${w.csId}`);
    await expect(p.getByRole("button", { name: "Release to new RFQ" })).toHaveCount(0);
    const res = await w.api.reviewer.try.post(`/inventory/quotation-review/${w.csId}/drop-award`, { purchaseOrderId: w.poId, reason: "Job on hold, buy again later on a new RFQ" });
    expect([res.status, res.message]).toEqual([400, expect.stringMatching(/^A cancelled purchase order leaves nothing on the review: its quantity is back on its MR/)]);
    await same("B5", F.sent, ["plan", "stock"]);
  });
  await test.step("B6 Bharat cancels the RFQ from the RFQ list (Cancel RFQ, reason): the MR still waits to buy 600", async () => {
    await back.cancelRfq(w, "Job on hold, no quotes needed now");
    const now = await same("B6", F.sent, ["plan", "stock", "mr"]);
    expect(now.rfq.status).toBe("cancelled");
    await expectHistory(w.api.buyer, "rfq", w.rfqId, { name: w.users.buyer.name, text: "Cancelled", why: "Job on hold, no quotes needed now" });
    // The cancelled RFQ offers nothing to do (Edit greyed out)
    const p = await w.page("buyer");
    await expect(headBtn(p, "Edit")).toBeDisabled();
    await expectWaiting(w, true);
  });
  await test.step("B7 Bharat sends the MR back to Review from 'Waiting to buy' (Send back, reason): nothing to buy until Asha decides again", async () => {
    await back.sendBack(w, "Please confirm the sheets, the job may change");
    const now = await facts(w);
    log("B7 sent back", now);
    expect(now.mr).toMatchObject({ decision: "pending" });
    expect(now.plan).toMatchObject({ toBuy: 0, toRfq: 0, inRfq: 0, onOrder: 0, received: 0 });
    expect(now.stock).toEqual(F.sent.stock);
    await expectWaiting(w, false);
    await expectHistory(w.api.buyer, "mr", w.mrId, { name: w.users.buyer.name, text: "sent items back to Review", why: "Please confirm the sheets, the job may change" });
    const p = await w.page("approver");
    await p.goto(`/admin/inventory/review/${w.mrId}`);
    await expect(noticeOf(p)).toContainText("1 item was sent back by the buyer");
    await expect(p.locator("#mr-held")).toContainText("Please confirm the sheets, the job may change");
  });
  await test.step("B8 Asha decides it again in Review (Edit → Approve → Submit decision): approved, not sent (as after the first approval)", async () => {
    await fwd.approve(w);
    await same("B8", F.approved, ["plan", "stock", "mr"]);
    await expectWaiting(w, false);
  });

  // ---------------------------------------------------------------- forward again, to the same end
  const again = async (label, forward, keys) => same(`again ${label}`, forward, keys);
  const K = ["plan", "stock", "mr"];
  await test.step("A1 Asha sends it for RFQ again", async () => {
    await fwd.sendForRfq(w);
    await again("sent", F.sent, K);
    await expectWaiting(w, true);
  });
  await test.step("A2 Bharat makes a new RFQ for both mills, sends it, records both quotes and sends them for review; Rekha selects Alpha", async () => {
    w.firstRfq = { id: w.rfqId, no: w.rfqNo }; w.firstPo = { id: w.poId, no: w.poNo };
    w.poId = null; w.gateId = null; w.grnId = null;
    await fwd.rfqDraft(w);
    expect(w.rfqId).not.toBe(w.firstRfq.id);
    await again("rfq draft", F.rfqDraft, [...K, "rfq"]);
    await fwd.rfqSend(w);
    await again("rfq sent", F.rfqSent, [...K, "rfq"]);
    await fwd.quote(w, "Alpha Paper House", RATE_A, "AP-772");
    await fwd.quote(w, "Beta Mills Mumbai", RATE_B, "BM-2045");
    await again("quotes", F.quotes, [...K, "rfq"]);
    await fwd.select(w);
    await again("selected", F.selected, [...K, "rfq"]);
  });
  await test.step("A3 Send for PO and send the PO: 600 on order", async () => {
    await fwd.sendForPo(w);
    await again("draft PO", F.draftPo, [...K, "rfq", "po"]);
    await fwd.poSend(w);
    expect(w.poNo).not.toBe(w.firstPo.no);
    await again("PO sent", F.poSent, [...K, "rfq", "po"]);
  });
  await test.step("A4 Gate entry, GRN to QC, QC 550 / 50, posted: the same stock, quarantine, PO and MR figures as the first time", async () => {
    await fwd.gate(w, "AP-DC-119");
    await again("gate", F.gate, [...K, "rfq", "po", "gate"]);
    await fwd.grn(w, "AP-B3");
    await again("grn", F.grn, [...K, "rfq", "po", "gate", "grn"]);
    await fwd.qc(w);
    await again("qc", F.qc, [...K, "rfq", "po", "gate", "grn"]);
    await fwd.post(w);
    await again("posted", F.posted, [...K, "rfq", "po", "gate", "grn", "grnLine", "ret"]);
    await expectStockScreen(w, F.posted.stock);
    await expectEndScreens(w);
  });
});

// ================================================================== TEST 2
// needs the rebuilt production step (2026-12-24): every test starts from a Job Card's paper
test.skip("zig-zag: every step with an undo is done, undone at once with the screen's button, and done again; the figures agree each time", async ({ seed, team, admin, control }) => {
  test.setTimeout(900_000);
  test.info().annotations.push({ type: "proves", description: "Doing a step, undoing it at once and doing it again leaves no trace in the figures: after the undo they equal the figures before the step, after the redo the figures of the first time." });
  const w = await setUp({ seed, team, admin, control });
  const log = (name, f) => process.env.FB_LOG && console.log(`Z ${name}: ${JSON.stringify(f)}`);
  /** do → undo → (figures as before) → do again → (figures as after the first do) */
  const zig = async (name, { doIt, undo, redo = doIt, keys, afterUndo, afterRedo }) => {
    const before = await facts(w);
    await doIt();
    const done = await facts(w);
    log(`${name} done`, done);
    await undo();
    const undone = await facts(w);
    log(`${name} undone`, undone);
    expect(pick(undone, keys), `${name}: undone = as before`).toEqual(pick(before, keys));
    if (afterUndo) await afterUndo(undone);
    await redo();
    const redone = await facts(w);
    expect(pick(redone, keys), `${name}: done again = as the first time`).toEqual(pick(done, keys));
    if (afterRedo) await afterRedo(redone);
    return redone;
  };

  await test.step("Z1 Ravi saves the requisition as a draft, deletes it from the requisitions list, makes it again (planning proposes it again)", async () => {
    await fwd.mrDraft(w);
    const first = { id: w.mrId, no: w.mrNo };
    await back.deleteMrDraft(w);
    expect((await w.api.requester.try.get(`/inventory/material-requisition/${first.id}`)).status).toBe(404);
    await fwd.mrDraft(w);
    expect(w.mrId).not.toBe(first.id);
    const mr = await w.api.requester.get(`/inventory/material-requisition/${w.mrId}`);
    expect(mr.items.map((l) => [l.itemName, l.quantity, l.unit])).toEqual([[PAPER, TO_BUY, "Sheets"]]);
  });
  await test.step("Z2 Ravi submits it; Asha rejects it at the first review (reason); Ravi resubmits it", async () => {
    await fwd.mrSubmit(w);
    const submitted = await facts(w);
    log("submitted", submitted);
    await back.reject(w, "Wrong department chosen, check and send again");
    const rejected = await facts(w);
    log("rejected", rejected);
    const p = await w.page("requester");
    await p.goto(`/admin/inventory/material-requisition/${w.mrId}`);
    await expect(pillOf(p)).toHaveText("Rejected");
    await expect(noticeOf(p)).toContainText(`Rejected by ${w.users.approver.name}`);
    await expect(noticeOf(p)).toContainText("Wrong department chosen, check and send again");
    // The whole MR was rejected: Edit → Submit for approval again
    await headBtn(p, "Edit").click();
    expect(await headButtons(p)).toEqual(["Cancel", "Submit for approval"]);
    await headBtn(p, "Submit for approval").click();
    await expect(pillOf(p)).toHaveText("Submitted for approval");
    const again = await facts(w);
    log("resubmitted", again);
    expect(again.mr.status).toBe(submitted.mr.status);
    expect(again.stock).toEqual(submitted.stock);
    await expectHistory(w.api.approver, "mr", w.mrId, { name: w.users.approver.name, text: /reject/i, why: "Wrong department chosen, check and send again" });
  });
  await test.step("Z3 Asha approves it", async () => {
    await fwd.approve(w);
    expect((await facts(w)).plan).toMatchObject({ toBuy: TO_BUY, toRfq: 0 });
  });
  await test.step("Z4 Asha: Send for RFQ → Undo send → Send for RFQ (one Edit)", async () => {
    const p = await w.page("approver");
    await p.goto(`/admin/inventory/review/${w.mrId}`);
    await headBtn(p, "Edit").click();
    await zig("send for RFQ", {
      keys: ["plan", "mr", "stock"],
      doIt: async () => {
        await p.getByRole("button", { name: `Send ${PAPER} for RFQ` }).click();
        await expect(p.getByRole("button", { name: `Undo send ${PAPER}` })).toBeVisible();
      },
      undo: async () => {
        await p.getByRole("button", { name: `Undo send ${PAPER}` }).click();
        await expect(p.getByRole("button", { name: `Send ${PAPER} for RFQ` })).toBeVisible();
      },
      afterUndo: async () => expectWaiting(w, false),
      afterRedo: async () => expectWaiting(w, true),
    });
    await headBtn(p, "Cancel").click();
    await expect(reviewRow(p)).toContainText(`Sent · ${formatDate(new Date())}`);
  });
  await test.step("Z5 Bharat: Create RFQ → Delete this draft → Create RFQ", async () => {
    let firstRfq;
    await zig("RFQ draft", {
      keys: ["plan", "mr", "stock"],
      doIt: async () => { await fwd.rfqDraft(w); firstRfq = w.rfqId; },
      undo: async () => { await back.deleteRfqDraft(w); },
      redo: async () => { await fwd.rfqDraft(w); expect(w.rfqId).not.toBe(firstRfq); },
      afterUndo: async (f) => { expect(f.rfq).toBe("deleted"); await expectWaiting(w, true); },
    });
    await fwd.rfqSend(w);
  });
  await test.step("Z6 Bharat: record Alpha's quote → Remove quotation (reason) → record it again; then Beta's", async () => {
    await zig("quote", {
      keys: ["plan", "rfq", "stock"],
      doIt: async () => fwd.quote(w, "Alpha Paper House", RATE_A, "AP-771"),
      undo: async () => back.removeQuote(w, "Alpha Paper House", "Rate typed wrong, enter it again"),
      redo: async () => fwd.quote(w, "Alpha Paper House", RATE_A, "AP-771R"),
      afterUndo: async () => {
        const rfq = await w.api.buyer.get(`/inventory/rfq/${w.rfqId}`);
        const alpha = rfq.suppliers.find((x) => String(x.supplier?._id || x.supplier) === w.A);
        expect(alpha.responseStatus).toBe("pending");
        const p = await w.page("buyer");
        await expect(pillOf(p)).toHaveText("Sent");
        await expectHistory(w.api.buyer, "rfq", w.rfqId, { name: w.users.buyer.name, text: /remov/i, why: "Rate typed wrong, enter it again" });
      },
    });
    await fwd.quote(w, "Beta Mills Mumbai", RATE_B, "BM-2044");
    expect((await facts(w)).rfq).toMatchObject({ status: "all_received", quotes: 2 });
  });
  await test.step("Z6b Bharat: Send for Quotation Review → Rekha: Send back (remark) → Bharat: Send for Quotation Review again (version 2)", async () => {
    await zig("send for review", {
      keys: ["plan", "rfq", "stock"],
      doIt: async () => { await fwd.sendForReview(w); w.csFor = w.rfqId; },
      undo: async () => back.sendBackReview(w, "Ask Beta to confirm its rate in writing"),
      redo: async () => fwd.sendForReview(w),
      afterUndo: async () => {
        const { cs } = await w.api.reviewer.get(`/inventory/quotation-review/${w.csId}`);
        expect(cs).toMatchObject({ status: "returned", returnRemark: "Ask Beta to confirm its rate in writing" });
        // The RFQ is open again for the buyer: Send for Quotation Review is offered on Compare
        const p = await w.page("buyer");
        await p.getByRole("button", { name: "View Compare" }).click();
        await expect(headBtn(p, "Send for Quotation Review")).toBeEnabled();
      },
      afterRedo: async () => {
        const { cs } = await w.api.reviewer.get(`/inventory/quotation-review/${w.csId}`);
        expect(cs).toMatchObject({ status: "pending_review", version: 2 });
        expect(cs.history.map((h) => h.type)).toEqual(["sent_for_review", "sent_back", "sent_for_review"]);
      },
    });
  });
  await test.step("Z7 Rekha: Select Alpha → Undo selection (reason) → Select Alpha", async () => {
    await zig("select", {
      keys: ["plan", "rfq", "stock"],
      doIt: async () => fwd.select(w),
      undo: async () => back.undoSelection(w, "Alpha Paper House", "Wait for Beta's revised rate first"),
      afterUndo: async () => expectHistory(w.api.buyer, "rfq", w.rfqId, { name: w.users.reviewer.name, text: "undid the supplier selection", why: "Wait for Beta's revised rate first" }),
    });
  });
  await test.step("Z8 Rekha: Send for PO → Bharat: Delete this draft (the PO) → Rekha: Send for PO", async () => {
    let firstPo;
    const selected = await facts(w);
    await zig("send for PO", {
      keys: ["plan", "rfq", "stock"],
      doIt: async () => { await fwd.sendForPo(w); firstPo = w.poId; },
      undo: async () => {
        await back.deletePoDraft(w);
        const p = await w.page("buyer");
        await p.goto(`/admin/inventory/vendor-rfq/${w.rfqId}`);
        await expect(pillOf(p)).toHaveText("Sent for Quotation Review");
      },
      redo: async () => { await fwd.sendForPo(w); expect(w.poId).not.toBe(firstPo); },
      afterUndo: async (f) => { expect(f.po).toBe("deleted"); expect(pick(f, ["plan", "rfq"])).toEqual(pick(selected, ["plan", "rfq"])); },
    });
    await fwd.poSend(w);
  });
  await test.step("Z9 Sanjay: Record at gate → Cancel (reason) → Record at gate", async () => {
    let firstGate;
    await zig("gate entry", {
      keys: ["plan", "po", "stock"],
      doIt: async () => { await fwd.gate(w); firstGate = w.gateId; },
      undo: async () => back.cancelGate(w, "Wrong vehicle number typed"),
      redo: async () => { await fwd.gate(w, "AP-DC-118B"); expect(w.gateId).not.toBe(firstGate); },
    });
  });
  await test.step("Z10 Sanjay: Make GRN → Send to QC → Cancel (reason) → Make GRN → Send to QC (the same gate entry)", async () => {
    let firstGrn;
    await zig("GRN", {
      keys: ["plan", "po", "gate", "stock"],
      doIt: async () => { await fwd.grn(w); firstGrn = w.grnId; },
      undo: async () => back.cancelGrn(w, "storekeeper", "Batch number typed wrong"),
      redo: async () => { await fwd.grn(w, "AP-B1R"); expect(w.grnId).not.toBe(firstGrn); },
      afterUndo: async (f) => expect(f.gate).toBe("open"),
    });
  });
  await test.step("Z11 Isha: Complete QC (550 / 50) → Reset QC → Complete QC", async () => {
    await zig("QC", {
      keys: ["plan", "po", "gate", "grn", "grnLine", "stock"],
      doIt: async () => fwd.qc(w),
      undo: async () => back.resetQc(w),
    });
  });
  await test.step("Z12 Mohan posts; Kiran cancels the posted GRN (reason); Sanjay makes the GRN again, Isha passes it, Mohan posts: the same stock as the first post", async () => {
    const before = await facts(w);
    await fwd.post(w);
    const posted = await facts(w);
    log("posted", posted);
    expect(posted.stock).toMatchObject({ usable: OPENING + ACCEPTED, quarantine: REJECTED });
    await back.cancelGrn(w, "storeHead", "Posted to the wrong bin");
    const undone = await facts(w);
    expect(pick(undone, ["plan", "po", "stock"])).toEqual(pick(before, ["plan", "po", "stock"]));
    expect(undone).toMatchObject({ gate: "open", grn: "cancelled", ret: "cancelled" });
    await expectStockScreen(w, undone.stock);
    await fwd.grn(w, "AP-B1S");
    await fwd.qc(w);
    await fwd.post(w);
    const again = await facts(w);
    expect(pick(again, ["plan", "po", "rfq", "gate", "grn", "grnLine", "ret", "stock"])).toEqual(pick(posted, ["plan", "po", "rfq", "gate", "grn", "grnLine", "ret", "stock"]));
    await expectStockScreen(w, again.stock);
    await expectEndScreens(w);
  });
});

// ================================================================== TEST 3
// needs the rebuilt production step (2026-12-24): every test starts from a Job Card's paper
test.skip("Back buttons that must not work in a state are not offered, or are refused with a clear message, and nothing changes", async ({ seed, team, admin, control }) => {
  test.setTimeout(600_000);
  test.info().annotations.push({ type: "proves", description: "Once a later step holds a document (a PO on an RFQ, a GRN on a PO, goods in stock), its undo is hidden on the page; the API refuses it with a message naming what is in the way, and no figure moves." });
  const w = await setUp({ seed, team, admin, control });
  /** The API refuses (400 with these words) and the figures stay exactly as they were */
  const refused = async (call, words) => {
    const before = await facts(w);
    const res = await call();
    expect(res.status, `refused: ${res.message}`).toBe(400);
    for (const word of [].concat(words)) expect(res.message).toContain(word);
    expect(await facts(w)).toEqual(before);
    return res.message;
  };
  const rfqMenu = async (p, supplierName) => {
    // The quotation's ⋮ menu (edit mode); hidden entirely when Edit is greyed out
    const menu = p.getByRole("button", { name: `Actions for ${supplierName}'s quotation` });
    if (!(await menu.count())) return [];
    await menu.click();
    const items = await p.getByRole("menuitem").allTextContents();
    await p.keyboard.press("Escape");
    return items.map((t) => t.trim());
  };

  await fwd.mrDraft(w); await fwd.mrSubmit(w); await fwd.approve(w); await fwd.sendForRfq(w);
  await fwd.rfqDraft(w); await fwd.rfqSend(w);
  await fwd.quote(w, "Alpha Paper House", RATE_A, "AP-771"); await fwd.quote(w, "Beta Mills Mumbai", RATE_B, "BM-2044");
  await fwd.select(w); await fwd.sendForPo(w);

  await test.step("Draft PO made from the RFQ: no Undo selection / Remove quotation / Cancel RFQ on the screens; the API refuses each, naming the draft PO", async () => {
    const p = await w.page("buyer");
    await p.goto(`/admin/inventory/vendor-rfq/${w.rfqId}`);
    await expect(pillOf(p)).toHaveText("Sent for Quotation Review");
    await expect(headBtn(p, "Edit")).toBeDisabled();
    expect(await headButtons(p)).toEqual(["Edit (disabled)"]);
    expect(await rfqMenu(p, "Alpha Paper House")).not.toContain("Undo selection…");
    await p.goto("/admin/inventory/vendor-rfq?view=all");
    await expect(p.getByRole("row").filter({ hasText: w.rfqNo })).toHaveCount(1);
    await p.getByRole("row").filter({ hasText: w.rfqNo }).getByRole("button", { name: "Actions" }).click(); // the row's ⋮ menu
    await expect(p.locator(".chakra-popover__content:visible").getByRole("button", { name: "View", exact: true })).toBeVisible();
    await expect(p.locator(".chakra-popover__content:visible").getByRole("button", { name: "Cancel RFQ" })).toHaveCount(0);
    await p.keyboard.press("Escape");
    const rfq = await w.api.buyer.get(`/inventory/rfq/${w.rfqId}`);
    // The selection is undone on the Quotation Review: no Undo there either, and the API refuses it
    const r = await w.page("reviewer");
    await r.goto(`/admin/inventory/quotation-review/${w.csId}`);
    await expect(pillOf(r)).toHaveText("Sent for PO");
    await expect(headBtn(r, "Undo selection…")).toHaveCount(0);
    expect(await rfqMenu(r, "Alpha Paper House")).not.toContain("Undo selection…");
    await refused(() => w.api.reviewer.try.post(`/inventory/quotation-review/${w.csId}/undo-selection`, { reason: "try to undo after Send for PO" }),
      `${w.csNo} is sent for PO: only a selected supplier can be undone.`);
    const quoteId = idOf(rfq.suppliers.find((x) => String(x.supplier?._id || x.supplier) === w.B).quoteId);
    await refused(() => w.api.buyer.try.post(`/inventory/rfq/${w.rfqId}/quotes/${quoteId}/remove`, { reason: "try to remove after Send for PO" }),
      `A supplier is already selected on ${w.rfqNo}: undo the selection first, then remove the quotation.`);
    await refused(() => w.api.buyer.try.post(`/inventory/rfq/${w.rfqId}/cancel`, { reason: "try to cancel with a PO" }),
      `${w.rfqNo} already has a purchase order. Cancel the purchase order instead.`);
  });

  await fwd.poSend(w);
  await test.step("PO sent: Review offers no Undo send (the line is on the PO), the buyer has nothing to send back; the API refuses both naming the RFQ / PO", async () => {
    const a = await w.page("approver");
    await a.goto(`/admin/inventory/review/${w.mrId}`);
    await expect(reviewRow(a)).toContainText("Sent");
    await expect(a.getByRole("button", { name: `Undo send ${PAPER}` })).toHaveCount(0);
    await expectWaiting(w, false);
    const mr = await w.api.approver.get(`/inventory/material-requisition/${w.mrId}`);
    const lineId = String(mr.items[0]._id);
    await refused(() => w.api.approver.try.post(`/inventory/material-requisition/${w.mrId}/undo-send`, { lineIds: [lineId] }), [`"${PAPER}" is in`, "Cancel that first."]);
    await refused(() => w.api.buyer.try.post(`/inventory/material-requisition/${w.mrId}/send-back`, { lineIds: [lineId], reason: "try to send back with a PO" }), [`"${PAPER}" is in`, "Cancel that first, then send it back."]);
    await refused(() => w.api.reviewer.try.post(`/inventory/quotation-review/${w.csId}/undo-selection`, { reason: "try to undo after the PO was sent" }),
      `${w.csNo} is sent for PO: only a selected supplier can be undone.`);
  });

  await fwd.gate(w); await fwd.grn(w);
  await test.step("GRN waiting for QC: Cancel PO is on the PO list but refused in its dialog ('Cancel GRN-… first'), the PO stays sent; the gate entry offers no Cancel", async () => {
    const before = await facts(w);
    const p = await w.page("buyer");
    await p.goto("/admin/inventory/purchase-order?view=all");
    await p.getByRole("row").filter({ hasText: w.poNo }).getByRole("button", { name: "Actions" }).click(); // the row's ⋮ menu
    await p.locator(".chakra-popover__content:visible").getByRole("button", { name: "Cancel PO" }).click();
    const dialog = p.getByRole("alertdialog", { name: new RegExp(`Cancel ${w.poNo}`) });
    await dialog.getByRole("textbox").fill("Try to cancel with goods at QC");
    await dialog.getByRole("button", { name: "Cancel PO" }).click();
    await expect(dialog).toContainText(`Cancel ${w.grnNo} first: it is a goods receipt for this PO.`);
    await dialog.getByRole("button", { name: /Keep|Close|Back/ }).first().click();
    expect(await facts(w)).toEqual(before);
    const s = await w.page("storekeeper");
    await s.goto(`/admin/inventory/gate-entry/edit/${w.gateId}`);
    await expect(s.locator(".chakra-badge").filter({ hasText: /^Received \(GRN\)$/ })).toBeVisible();
    await expect(s.getByRole("button", { name: "Cancel", exact: true })).toHaveCount(0);
    await refused(() => w.api.storekeeper.try.post(`/inventory/gate-entries/${w.gateId}/cancel`, { reason: "try to cancel a received entry" }),
      "Only an open gate entry can be cancelled (a received one is cancelled through its GRN)");
  });

  await fwd.qc(w); await fwd.post(w);
  await test.step("Posted: no Cancel PO on the list, no Reset QC on the QC page, no Cancel for the storekeeper on the GRN; the API refuses each and nothing moves", async () => {
    const p = await w.page("buyer");
    await p.goto("/admin/inventory/purchase-order?view=all");
    await expect(p.getByRole("row").filter({ hasText: w.poNo })).toHaveCount(1);
    await p.getByRole("row").filter({ hasText: w.poNo }).getByRole("button", { name: "Actions" }).click(); // the row's ⋮ menu
    await expect(p.locator(".chakra-popover__content:visible").getByRole("button", { name: "View", exact: true })).toBeVisible();
    await expect(p.locator(".chakra-popover__content:visible").getByRole("button", { name: "Cancel PO" })).toHaveCount(0);
    await p.keyboard.press("Escape");
    await refused(() => w.api.buyer.try.post(`/inventory/purchase-order/${w.poId}/cancel`, { reason: "try to cancel after posting" }), [w.poNo, "cannot be cancelled"]);
    const i = await w.page("inspector");
    await i.goto(`/admin/inventory/quality-check/${w.grnId}`);
    await expect(pillOf(i)).toHaveText("Posted");
    await expect(headBtn(i, "Open GRN")).toBeVisible();
    await expect(activityOf(i)).toContainText(`${w.users.storeManager.name} posted this`);
    expect(await headButtons(i)).not.toContain("Actions");
    await refused(() => w.api.inspector.try.post(`/inventory/grn/${w.grnId}/reset-qc`), "Cannot reset QC for GRN that is already posted to inventory");
    const s = await w.page("storekeeper");
    await s.goto(`/admin/inventory/grn/${w.grnId}`);
    await expect(pillOf(s)).toHaveText("Posted");
    await expect(activityOf(s)).toContainText(`${w.users.storeManager.name} posted this`);
    expect(await headButtons(s)).not.toContain("Actions");
    const before = await facts(w);
    const own = await w.api.storekeeper.try.post(`/inventory/grn/${w.grnId}/cancel`, { reason: "storekeeper tries to undo the posting" });
    expect(own.status).toBe(403);
    expect(await facts(w)).toEqual(before);
    const b = await w.page("buyer");
    await b.goto(`/admin/inventory/vendor-rfq/${w.rfqId}`);
    await expect(pillOf(b)).toHaveText("Sent for Quotation Review");
    await expect(headBtn(b, "Edit")).toBeDisabled();
    expect(await headButtons(b)).toEqual(["Edit (disabled)"]);
    await refused(() => w.api.reviewer.try.post(`/inventory/quotation-review/${w.csId}/undo-selection`, { reason: "try to undo after posting" }), "only a selected supplier can be undone");
  });
});

// ================================================================== bugs found walking back (kept failing until fixed)
/**
 * The purchase made through the API up to a step (for the bug tests, which only need the state):
 * "sent" (MR sent for RFQ) → "poSent" → "qc" (550 / 50, not posted) → "posted"
 */
const apiTo = async (w, until) => {
  const { mrId, line } = await approvedJobCardMr({ requester: w.api.requester, approver: w.api.approver }, w.jc.id);
  w.mrId = mrId; w.mrNo = (await w.api.requester.get(`/inventory/material-requisition/${mrId}`)).requisitionNo;
  if (until === "sent") return;
  const b = w.api.buyer;
  const rfq = await b.post("/inventory/rfq", { materialRequisition: mrId, validUntil: day(5), suppliers: [{ supplier: w.A }, { supplier: w.B }],
    items: [{ itemType: "paper", item: line.item, itemModel: "Paper", itemName: PAPER, unit: "Sheets", quantity: TO_BUY, mrItemIndex: 0 }] });
  w.rfqId = idOf(rfq); w.rfqNo = (await b.get(`/inventory/rfq/${w.rfqId}`)).rfqNumber;
  await b.post(`/inventory/rfq/${w.rfqId}/send`, { sendVia: "manual" });
  const quotes = {};
  for (const [sup, rate] of [[w.A, RATE_A], [w.B, RATE_B]]) {
    const q = await b.post(`/inventory/rfq/${w.rfqId}/quote`, { supplier: sup, validUntil: day(30), items: [{ rfqItemIndex: 0, itemName: PAPER, quotedQty: TO_BUY, unit: "Sheets", rate }] });
    quotes[sup] = idOf(q.quote || q);
  }
  // Quotation Review: Bharat sends it, Rekha selects Alpha and sends it for PO
  w.csId = idOf(await b.post(`/inventory/rfq/${w.rfqId}/send-for-review`, {}));
  await w.api.reviewer.post(`/inventory/quotation-review/${w.csId}/select`, { quoteId: quotes[w.A], selectionReason: "Same-state mill" });
  const made = await w.api.reviewer.post(`/inventory/quotation-review/${w.csId}/send-for-po`, {});
  w.poId = idOf((made.purchaseOrders || [])[0]);
  await b.put(`/inventory/purchase-order/${w.poId}`, { modeOfTransport: "road" });
  await b.post(`/inventory/purchase-order/${w.poId}/send-to-vendor`, { sendVia: "manual" });
  const po = await b.get(`/inventory/purchase-order/${w.poId}`);
  w.poNo = po.poNumber;
  if (until === "poSent") return;
  const s = w.api.storekeeper;
  const gate = await s.post("/inventory/gate-entries", { purchaseOrder: w.poId, vehicleNumber: "GJ01AB4321", challanNumber: "AP-DC-118", items: [{ poItemId: String(po.items[0]._id), challanQty: TO_BUY }] });
  w.gateId = idOf(gate);
  const grn = await s.post("/inventory/grn", { purchaseOrder: w.poId, gateEntry: w.gateId, receiptDate: day(0), items: [{ poItemIndex: 0, receivedQty: TO_BUY, storageLocation: w.seed.bin.id, batchNumber: "AP-B1" }] });
  w.grnId = idOf(grn); w.grnNo = (await s.get(`/inventory/grn/${w.grnId}`)).grnNumber;
  await s.post(`/inventory/grn/${w.grnId}/submit-qc`);
  await w.api.inspector.post(`/inventory/grn/${w.grnId}/complete-qc`, { items: [{ itemIndex: 0, acceptedQty: ACCEPTED, rejectedQty: REJECTED, rejectionReasonCode: "poor_surface" }] });
  if (until === "qc") return;
  await w.api.storeManager.post(`/inventory/grn/${w.grnId}/post`);
};
const historyOf = async (client, type, id) => (await client.activity(type, id)).map((e) => ({ who: e.actor?.name || e.actorName, text: e.text || "", comment: e.comment || "" }));

// needs the rebuilt production step (2026-12-24): every test starts from a Job Card's paper
test.skip("fixed: Review offers no way to take back Send for RFQ once the page is opened again: Edit is greyed out ('Nothing to decide or send on this MR') although the sent item is in no RFQ", async ({ seed, team, admin, control }) => {
  test.info().annotations.push({ type: "bug", description: "frontend/src/modules/inventory/pages/MaterialRequisitionDoc.jsx:607 — Edit is enabled only for mayDecide || mayRelease || maySend || mayRereview; a sent line that can still be undone does not count, and the 'Undo send' button (MrItemsGrid.jsx RfqCell) shows only in edit mode. So Undo send works only in the same Edit session as the send; reopened, the page offers nothing although POST /undo-send is accepted (200)." });
  const w = await setUp({ seed, team, admin, control });
  await apiTo(w, "sent");
  const p = await w.page("approver");
  await p.goto(`/admin/inventory/review/${w.mrId}`);
  await expect(reviewRow(p)).toContainText(`Sent · ${formatDate(new Date())}`);
  await expect(headBtn(p, "Edit")).toBeVisible();
  await p.waitForLoadState("networkidle");
  await evidence(p, "bug-undo-send-unreachable");
  await expect.soft(headBtn(p, "Edit"), "Edit leads to Undo send while no RFQ uses the item").toBeEnabled();
  await headBtn(p, "Edit").click();
  await expect(p.getByRole("button", { name: `Undo send ${PAPER}` })).toBeVisible();
  await headBtn(p, "Cancel").click();
  // The server allows the undo in this state: only the page has no way to it
  const mr = await w.api.approver.get(`/inventory/material-requisition/${w.mrId}`);
  const res = await w.api.approver.try.post(`/inventory/material-requisition/${w.mrId}/undo-send`, { lineIds: [String(mr.items[0]._id)] });
  expect(res.status, res.message).toBe(200);
  await p.reload();
  await expect(reviewRow(p)).toContainText("Not sent");
});

// needs the rebuilt production step (2026-12-24): every test starts from a Job Card's paper
test.skip("fixed: an item the buyer sent back and the approver then rejects leaves the MR 'Fulfilled' (page: 'Partly rejected', no Edit): the requester cannot correct and resubmit it", async ({ seed, team, admin, control }) => {
  test.info().annotations.push({ type: "bug", description: "main:backend/modules/inventory/models/materialRequisition.model.js:530-532 refreshFulfillmentStatus — on an MR approved before (approvedAt set) every line's need is 0 once its only line is rejected, so allIssued is true and mrStatus becomes 'fulfilled'. The first-review rejection of the same MR gives 'rejected' (pill 'Rejected', Edit → Submit for approval); here the MR page shows 'Partly rejected' with no button at all, and the API says fulfilled." });
  const w = await setUp({ seed, team, admin, control });
  await apiTo(w, "sent");
  await back.sendBack(w, "Please confirm the sheets, the job may change");
  await back.reject(w, "Job card is being revised, raise it again");
  const mr = await w.api.requester.get(`/inventory/material-requisition/${w.mrId}`);
  const p = await w.page("requester");
  await p.goto(`/admin/inventory/material-requisition/${w.mrId}`);
  await expect(p.getByRole("heading", { name: w.mrNo })).toBeVisible();
  await expect(pillOf(p)).not.toHaveText("");
  await p.waitForLoadState("networkidle");
  await evidence(p, "bug-rejected-after-send-back-fulfilled");
  expect(mr.mrStatus, "a rejected MR is not fulfilled: nothing was bought or issued").not.toBe("fulfilled");
  await expect(pillOf(p)).toHaveText("Rejected");
  await expect(headBtn(p, "Edit"), "the requester can correct and resubmit it").toBeVisible();
});

// needs the rebuilt production step (2026-12-24): every test starts from a Job Card's paper
test.skip("fixed: Reset QC is written in the GRN's history as '<inspector> submitted this for quality check' instead of 'reset the quality check'", async ({ seed, team, admin, control }) => {
  test.info().annotations.push({ type: "bug", description: "main:backend/modules/inventory/services/activity.service.js:798 maps every change to pending_qc to 'submitted this for quality check'; Reset QC (grn.service resetQC) moves qc_passed → pending_qc, and the 'reset the quality check' wording at :803 only matches a change to 'draft', which Reset QC never makes." });
  const w = await setUp({ seed, team, admin, control });
  await apiTo(w, "qc");
  await back.resetQc(w);
  const p = await w.page("inspector");
  await p.reload();
  await expect(activityOf(p)).toContainText(`${w.users.inspector.name}`);
  await evidence(p, "bug-reset-qc-history");
  const list = await historyOf(w.api.inspector, "grn", w.grnId);
  expect(list.filter((e) => e.who === w.users.inspector.name).map((e) => e.text), "the inspector's undo is named as such").toContainEqual(expect.stringMatching(/reset the quality check/));
  expect(list.filter((e) => e.who === w.users.inspector.name && /submitted this for quality check/.test(e.text)), "the inspector never sent anything to QC").toEqual([]);
});

// needs the rebuilt production step (2026-12-24): every test starts from a Job Card's paper
test.skip("fixed: cancelling a posted GRN writes '<store in-charge> sent this to <supplier>' in the PO's history", async ({ seed, team, admin, control }) => {
  test.info().annotations.push({ type: "bug", description: "main:backend/modules/inventory/services/activity.service.js:631 turns every PO status change to sent_to_vendor (except from supplier_rejected) into 'sent <rev> to <supplier>'. Cancelling a posted GRN moves the PO partially_received → sent_to_vendor (grn.service cancelPosted → updateReceivedQty), so the person who cancelled the receipt is shown as having sent the PO to the supplier." });
  const w = await setUp({ seed, team, admin, control });
  await apiTo(w, "posted");
  await back.cancelGrn(w, "storeHead", "Wrong consignment booked against this PO");
  const p = await w.page("buyer");
  await p.goto(`/admin/inventory/purchase-order/${w.poId}`);
  await expect(pillOf(p)).toHaveText("To Receive");
  await expect(activityOf(p)).toContainText(w.users.storeHead.name);
  await evidence(p, "bug-po-history-sent-by-grn-cancel");
  const list = await historyOf(w.api.buyer, "po", w.poId);
  const kiran = list.filter((e) => e.who === w.users.storeHead.name);
  expect(kiran.filter((e) => /^sent /.test(e.text)), `${w.users.storeHead.name} never sent the PO: ${JSON.stringify(kiran)}`).toEqual([]);
  await expect(activityOf(p)).not.toContainText(`${w.users.storeHead.name} sent`);
});

// needs the rebuilt production step (2026-12-24): every test starts from a Job Card's paper
test.skip("fixed: cancelling the PO writes '<buyer> selected <supplier>' a second time in the RFQ's history (nobody selected anything)", async ({ seed, team, admin, control }) => {
  test.info().annotations.push({ type: "bug", description: "main:backend/modules/inventory/services/activity.service.js:448 turns every RFQ status change to 'closed' into 'selected <supplier>'. Cancelling the PO moves its RFQ po_generated → closed (vendorRFQ.service releaseAwardsOfPo), so the RFQ timeline shows a second 'Bharat selected Alpha Paper House' and nothing about the cancelled PO or the award being open again; after Release to new RFQ that entry even carries the release text as its reason (it reads rfq.selectionReason now)." });
  const w = await setUp({ seed, team, admin, control });
  await apiTo(w, "poSent");
  // The selection is the review's (user decision 2026-10-25): it is in the CS's history once, never in the RFQ's
  const csId = async () => { const r = await w.api.buyer.get(`/inventory/rfq/${w.rfqId}`); const cs = (r.data || r).quotationReview; return cs?._id || cs; };
  const selectedEntries = async () => (await historyOf(w.api.reviewer, "quotationReview", await csId())).filter((e) => /^selected /.test(e.text));
  const rfqSelected = async () => (await historyOf(w.api.buyer, "rfq", w.rfqId)).filter((e) => /selected /.test(e.text));
  expect(await selectedEntries(), "one selection before the cancel").toHaveLength(1);
  expect(await rfqSelected(), "the RFQ's history has no selection").toEqual([]);
  await back.cancelPo(w, "Client put the job on hold");
  const p = await w.page("buyer");
  await p.goto(`/admin/inventory/vendor-rfq/${w.rfqId}`);
  // What the cancelled PO leaves is the review's to decide (its page says so); the RFQ stays sent for review
  // Its step 5 says where it went (no notice once its review sent for PO, ERP deep dive 2026-12-22)
  await expect(p.locator("#rfq-sent-for-review")).toContainText("Sent to CS-");
  await expect(activityOf(p)).not.toContainText("selected Alpha Paper House");
  await evidence(p, "bug-rfq-history-selected-again");
  expect(await selectedEntries(), "Alpha was selected once; cancelling the PO is not a selection").toHaveLength(1);
  expect(await rfqSelected()).toEqual([]);
});
