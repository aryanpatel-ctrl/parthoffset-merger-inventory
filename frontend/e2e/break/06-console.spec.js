/**
 * Break tests: walk every inventory list and every document page in each status, clicking every step of the step
 * bar and every tab, as the Super Admin and as the people of the chain. The guard (journey/support.js) fails the test
 * on any console error, uncaught page error or 5xx; each page must also render something (no white screen).
 */
import { test, expect, day, idOf, sentPo } from "../journey/support";
import { draftMr, pendingMr, approvedMr, quotedRfq, draftRfq, pendingCs, pendingQcGrn, supplierOf, notWhite } from "./helpers";

test.use({ actionTimeout: 15_000 });

const walk = async (page, url, seen) => {
  await page.goto(url);
  await page.waitForLoadState("networkidle");
  await notWhite(page);
  // Every step of the step bar, then every tab
  const steps = await page.locator("button[aria-label^='View ']").all();
  for (const s of steps) {
    if (await s.isVisible() && await s.isEnabled()) { await s.click(); await page.waitForTimeout(200); await notWhite(page); }
  }
  const tabs = await page.getByRole("tab").all();
  for (const t of tabs) {
    if (await t.isVisible()) { await t.click(); await page.waitForTimeout(200); await notWhite(page); }
  }
  seen.push(`${url} (${steps.length} steps, ${tabs.length} tabs)`);
};

const LISTS = [
  "inventory/dashboard", "inventory/material-requisition", "inventory/review", "inventory/vendor-rfq", "inventory/vendor-rfq?view=waiting", "inventory/vendor-rfq?view=all",
  "inventory/quotation-review", "inventory/purchase-order", "inventory/purchase-order?view=all", "inventory/gate-entry", "inventory/grn", "inventory/quality-check",
  "inventory/purchase-return", "inventory/debit-note", "inventory/material-issue", "inventory/stock-transfer", "inventory/stock-adjustment", "inventory/quarantine",
  "inventory/stock-aging", "inventory/stock-reconcile", "inventory/supplier-terms", "manufacturing/tracking",
];

/** One document in each status of the chain */
const buildAll = async ({ team, admin, seed }) => {
  const ravi = await team.api("requester");
  const asha = await team.api("approver");
  const bharat = await team.api("buyer");
  const rekha = await team.api("reviewer");
  const store = await team.api("storekeeper");
  const isha = await team.api("inspector");
  const mohan = await team.api("storeManager");
  const A = await supplierOf(admin, "Walk Alpha Co");
  const d = {};
  d.mrDraft = await draftMr(ravi, "Walk draft glue");
  d.mrPending = await pendingMr(ravi, "Walk pending glue");
  d.mrRejected = await pendingMr(ravi, "Walk rejected glue");
  const rej = await asha.get(`/inventory/material-requisition/${d.mrRejected}`);
  await asha.post(`/inventory/material-requisition/${d.mrRejected}/review-lines`, { lines: [{ lineId: idOf(rej.items[0]._id), decision: "rejected", reason: "not needed this month" }] });
  d.mrApproved = await approvedMr(ravi, asha, "Walk glue", 40, { send: true });
  d.rfqDraft = await draftRfq(bharat, d.mrApproved, "Walk glue", 5, [A]);
  d.rfqQuoted = (await quotedRfq(bharat, d.mrApproved, "Walk glue", 10, [A], [10])).rfqId;
  const cs = await pendingCs({ admin, requester: ravi, approver: asha, buyer: bharat }, "Walk cs");
  d.csPending = cs.csId;
  const cs2 = await pendingCs({ admin, requester: ravi, approver: asha, buyer: bharat }, "Walk cs2");
  await rekha.post(`/inventory/quotation-review/${cs2.csId}/select`, { quoteId: cs2.quotes[0], selectionReason: "lowest" });
  d.csSelected = cs2.csId;
  const made = await rekha.post(`/inventory/quotation-review/${cs2.csId}/send-for-po`, {});
  d.poDraftFromRfq = idOf(made.purchaseOrders[0]);
  d.rfqInReview = cs.rfqId;
  d.poDraft = idOf(await bharat.post("/inventory/purchase-order", { supplier: A, expectedDeliveryDate: day(5), items: [{ itemType: "other", itemName: "Walk board", quantity: 10, unit: "Kg", rate: 10 }] }));
  const held = await sentPo(admin, { supplier: A, items: [{ itemType: "other", itemName: "Walk held board", quantity: 10, unit: "Kg", rate: 10 }] });
  await admin.post(`/inventory/purchase-order/${held.poId}/hold`, { reason: "client payment pending" });
  d.poHeld = held.poId;
  const cancelled = await sentPo(admin, { supplier: A, items: [{ itemType: "other", itemName: "Walk cancelled board", quantity: 10, unit: "Kg", rate: 10 }] });
  await admin.post(`/inventory/purchase-order/${cancelled.poId}/cancel`, { reason: "client cancelled the job" });
  d.poCancelled = cancelled.poId;
  const q = await pendingQcGrn({ admin, store, binId: seed.bin.id }, "Walk qc glue", { ordered: 100, received: 60 });
  d.poSent = q.poId; d.grnPending = q.grnId;
  const gate = await store.post("/inventory/gate-entries", { purchaseOrder: q.poId, vehicleNumber: "GJ01WA0001", items: [{ poItemId: idOf((await admin.get(`/inventory/purchase-order/${q.poId}`)).items[0]._id), challanQty: 40 }] });
  d.gate = idOf(gate);
  const p = await pendingQcGrn({ admin, store, binId: seed.bin.id }, "Walk rej glue", { ordered: 100, received: 50 });
  await isha.post(`/inventory/grn/${p.grnId}/complete-qc`, { items: [{ itemIndex: 0, acceptedQty: 40, rejectedQty: 10, rejectionReasonCode: "poor_surface" }] });
  d.grnPassed = p.grnId;
  const p2 = await pendingQcGrn({ admin, store, binId: seed.bin.id }, "Walk posted glue", { ordered: 100, received: 50 });
  await isha.post(`/inventory/grn/${p2.grnId}/complete-qc`, { items: [{ itemIndex: 0, acceptedQty: 45, rejectedQty: 5, rejectionReasonCode: "poor_surface" }] });
  await mohan.post(`/inventory/grn/${p2.grnId}/post`);
  d.grnPosted = p2.grnId;
  d.purchaseReturn = idOf((await admin.get(`/inventory/grn/${p2.grnId}`)).purchaseReturn);
  const draftGrn = await store.post("/inventory/grn", { purchaseOrder: p.poId, receiptDate: day(0), items: [{ poItemIndex: 0, receivedQty: 5, storageLocation: seed.bin.id, batchNumber: "WD1" }] });
  d.grnDraft = idOf(draftGrn);
  // Stores: an issue (issued + partly returned), a transfer, an adjustment (pending / posted)
  await seed.seedStock({ itemName: "Walk kraft", quantity: 100, rate: 10, unit: "Kg", batchNumber: "WK1" });
  const jc = await seed.seedJobCard();
  const jmr = idOf(await admin.post("/inventory/material-requisition", { origin: "job_card", jobCard: jc.id, mrType: "supplementary", supplementaryReason: { category: "wastage", text: "extra for the e2e run" }, requestingDepartment: "production", requiredDate: day(10), items: [{ itemType: "other", itemName: "Walk kraft", quantity: 40, unit: "Kg" }] }));
  await admin.post(`/inventory/material-requisition/${jmr}/submit`);
  await asha.post(`/inventory/material-requisition/${jmr}/approve`, { comment: "approved for the walk" });
  await seed.jobCardStage(jc.id, "submitted"); // Material goes to a job submitted to production (F3)
  const issue = await admin.post("/inventory/material-issue", { issueDate: day(0), issuedTo: seed.user.id, materialRequisition: jmr, items: [{ itemType: "other", itemName: "Walk kraft", issuedQty: 30, unit: "Kg", mrItemIndex: 0 }] });
  await admin.post(`/inventory/material-issue/${idOf(issue)}/issue`);
  await admin.post(`/inventory/material-issue/${idOf(issue)}/return`, { itemIndex: 0, returnedQty: 5, reason: "left over after the run" });
  d.issue = idOf(issue);
  const { id: stockId } = await seed.seedStock({ itemName: "Walk gum", quantity: 20, rate: 5, unit: "Kg", batchNumber: "WG1" });
  const adj = await admin.post("/inventory/adjustments", { adjustmentType: "correction", reasonCode: "damaged", reasonDescription: "dried out", items: [{ itemType: "other", itemName: "Walk gum", inventoryStock: stockId, location: seed.bin.id, batchNumber: "WG1", unit: "Kg", adjustmentQty: -3 }] });
  await admin.post(`/inventory/adjustments/${idOf(adj)}/submit`);
  d.adjustment = idOf(adj);
  const binB = await seed.seedBin();
  const tr = await admin.post("/inventory/stock-transfers", { purpose: "transfer", fromLocation: seed.bin.id, toLocation: binB.id, reason: "walk", items: [{ inventoryStock: stockId, quantity: 2 }] }).catch(() => null);
  d.transfer = tr ? idOf(tr) : null;
  return d;
};

test("every inventory list page renders without a console error (Super Admin)", async ({ page }) => {
  test.setTimeout(180_000);
  const seen = [];
  for (const l of LISTS) await walk(page, `/admin/${l}`, seen);
  expect(seen).toHaveLength(LISTS.length);
});

test("every document page in every status, each step and tab: no console error, no white screen (Super Admin)", async ({ page, team, admin, seed }) => {
  test.setTimeout(420_000);
  const d = await buildAll({ team, admin, seed });
  const urls = [
    ...["mrDraft", "mrPending", "mrRejected", "mrApproved"].map((k) => `/admin/inventory/material-requisition/${d[k]}`),
    ...["mrPending", "mrRejected", "mrApproved"].map((k) => `/admin/inventory/review/${d[k]}`),
    ...["rfqDraft", "rfqQuoted", "rfqInReview"].map((k) => `/admin/inventory/vendor-rfq/${d[k]}`),
    ...["csPending", "csSelected"].map((k) => `/admin/inventory/quotation-review/${d[k]}`),
    ...["poDraft", "poDraftFromRfq", "poSent", "poHeld", "poCancelled"].map((k) => `/admin/inventory/purchase-order/${d[k]}`),
    `/admin/inventory/gate-entry/edit/${d.gate}`,
    ...["grnDraft", "grnPending", "grnPassed", "grnPosted"].map((k) => `/admin/inventory/grn/${d[k]}`),
    ...["grnPending", "grnPassed", "grnPosted"].map((k) => `/admin/inventory/quality-check/${d[k]}`),
    `/admin/inventory/purchase-return/${d.purchaseReturn}`,
    `/admin/inventory/material-issue/${d.issue}`,
    `/admin/inventory/stock-adjustment/${d.adjustment}`,
    ...(d.transfer ? [`/admin/inventory/stock-transfer/edit/${d.transfer}`] : []),
  ];
  const seen = [];
  for (const u of urls) await walk(page, u, seen);
  console.log("WALKED", seen.join("\n"));
  expect(seen).toHaveLength(urls.length);
});

test("the same documents as the people whose job they are (limited rights): no console error", async ({ team, admin, seed }) => {
  test.setTimeout(420_000);
  const d = await buildAll({ team, admin, seed });
  const plan = [
    ["requester", ["mrDraft", "mrPending", "mrRejected", "mrApproved"].map((k) => `/admin/inventory/material-requisition/${d[k]}`)],
    ["approver", ["mrPending", "mrRejected", "mrApproved"].map((k) => `/admin/inventory/review/${d[k]}`)],
    ["buyer", [`/admin/inventory/vendor-rfq/${d.rfqDraft}`, `/admin/inventory/vendor-rfq/${d.rfqQuoted}`, `/admin/inventory/quotation-review/${d.csPending}`, `/admin/inventory/purchase-order/${d.poDraftFromRfq}`, `/admin/inventory/purchase-order/${d.poHeld}`]],
    ["reviewer", [`/admin/inventory/quotation-review/${d.csPending}`, `/admin/inventory/quotation-review/${d.csSelected}`]],
    ["storekeeper", [`/admin/inventory/gate-entry/edit/${d.gate}`, `/admin/inventory/grn/${d.grnDraft}`, `/admin/inventory/grn/${d.grnPending}`, `/admin/inventory/quality-check/${d.grnPending}`]],
    ["inspector", [`/admin/inventory/quality-check/${d.grnPending}`, `/admin/inventory/quality-check/${d.grnPassed}`]],
    ["storeManager", [`/admin/inventory/quality-check/${d.grnPassed}`, `/admin/inventory/grn/${d.grnPosted}`, `/admin/inventory/purchase-return/${d.purchaseReturn}`]],
    ["viewer", [`/admin/inventory/purchase-order/${d.poSent}`, `/admin/inventory/grn/${d.grnPosted}`, `/admin/inventory/purchase-return/${d.purchaseReturn}`, "/admin/inventory/purchase-order", "/admin/inventory/grn"]],
  ];
  const seen = [];
  for (const [job, urls] of plan) {
    const p = await team.page(job);
    for (const u of urls) await walk(p, u, seen);
  }
  expect(seen.length).toBeGreaterThan(20);
});
