/**
 * Screen sweep (robustness check 2026-11-03, before manufacturing): every screen of the menus (orders, SOBs, ArtWork,
 * process steps, Job Sheets, Job Cards, dispatch, inventory, stock, store, QC, masters, reports) opened as the Super
 * Admin, and the document pages of an MR, a PO, a GRN and its QC made here. On none may the page crash (an error
 * boundary, an uncaught error), a request fail on the server (5xx) or the console log an error. Writes what it saw to
 * PW_OUT/screen-sweep.json.
 */
/* global process */
import fs from "fs";
import path from "path";
import { test, expect } from "./fixtures";

const SCREENS = [
  // Orders and the order flow
  "/admin/order-received", "/admin/sales-order-booking", "/admin/art-work", "/admin/job-sheet-preparation", "/admin/job-card-generate", "/admin/manufacturing/jobs",
  "/admin/manufacturing/operation-cards", "/admin/manufacturing/quality", "/admin/manufacturing/downtime", "/admin/manufacturing/downtime/new", "/admin/manufacturing/downtime-analysis",
  "/admin/manufacturing/planning", "/admin/manufacturing/floor", "/admin/manufacturing/job-work", "/admin/manufacturing/scrap", "/admin/manufacturing/qc-check-lists", "/admin/manufacturing/reports/itc04", "/admin/manufacturing/reports/jobs", "/admin/manufacturing/reports/operations", "/admin/manufacturing/reports/waste", "/admin/manufacturing/reports/material", "/admin/manufacturing/reports/wip", "/admin/manufacturing/reports/loss", "/admin/manufacturing/reports/qc", "/admin/manufacturing/reports/poorQuality", "/admin/manufacturing/reports/production",
  "/admin/printing-plate", "/admin/coating-plate", "/admin/die-drawing", "/admin/foils", "/admin/emboss", "/admin/dispatch", "/admin/shipping-label",
  // Inventory, stock, store, QC
  "/admin/inventory/dashboard", "/admin/inventory/material-requisition", "/admin/inventory/review", "/admin/inventory/vendor-rfq", "/admin/inventory/quotation-review",
  // Their other views (were break/06-console's own list walk)
  "/admin/inventory/vendor-rfq?view=waiting", "/admin/inventory/vendor-rfq?view=all", "/admin/inventory/purchase-order?view=all",
  "/admin/inventory/purchase-order", "/admin/inventory/gate-entry", "/admin/inventory/grn", "/admin/inventory/quality-check", "/admin/inventory/purchase-return",
  "/admin/inventory/debit-note", "/admin/inventory/supplier-terms", "/admin/inventory/material-issue", "/admin/inventory/stock-transfer", "/admin/inventory/stock-adjustment",
  "/admin/inventory/low-stock", "/admin/inventory/stock-aging", "/admin/inventory/quarantine", "/admin/inventory/stock-reconcile", "/admin/manufacturing/tracking",
  "/admin/inventory/batch-trace", "/admin/inventory/batch-trace?q=SW",
  // Masters
  "/admin/paper", "/admin/ink-and-chemical", "/admin/supplier", "/admin/vendor", "/admin/client", "/admin/product", "/admin/category", "/admin/paper-type",
  "/admin/machine", "/admin/offset-die", "/admin/emboss-block", "/admin/foils-block", "/admin/department", "/admin/designation", "/admin/user", "/admin/role",
  // Reports and the rest
  "/admin/dashboard", "/admin/orderReceivedreport", "/admin/salesorderbookingreport", "/admin/artworkreport", "/admin/jobSheetpreparationreport",
  "/admin/jobcardschedullingreport", "/admin/pendingqtyreport", "/admin/printingplatereport", "/admin/coatingplatereport", "/admin/diedrawingreport",
  "/admin/embossreport", "/admin/foilsreport", "/admin/detailedproductwiseprogressreport", "/admin/reports/cancelled-records", "/admin/audit-logs",
  "/admin/notifications", "/admin/profile",
];

/**
 * Console errors that are not the screen's fault: the browser's own, and a library's deprecation warning in
 * development (findDOMNode, from react-input-mask, which the reports' date inputs use: a development-only warning). A 403 the Super Admin
 * never gets is not here
 */
const NOISE = [/Download the React DevTools/i, /favicon/i, /ResizeObserver loop/i, /findDOMNode is deprecated/, /Failed to load resource: the server responded with a status of 404/];

const watch = (page) => {
  const seen = { pageErrors: [], consoleErrors: [], serverErrors: [] };
  page.on("pageerror", (e) => seen.pageErrors.push(String(e?.message || e).slice(0, 300)));
  page.on("console", async (m) => {
    if (m.type() !== "error") return;
    const text = m.text();
    if (NOISE.some((n) => n.test(text))) return;
    // React's warnings name the component in their other arguments (its stack): kept, to find where it is
    const args = text.startsWith("Warning:") ? (await Promise.all(m.args().map((a) => a.jsonValue().catch(() => "")))).slice(1).join(" ").replace(/\s+/g, " ").slice(0, 400) : "";
    seen.consoleErrors.push(`${text.slice(0, 160)}${args ? ` [at ${args}]` : ""}`);
  });
  // A server error, or a request for something that is not there (404): the screen asked the wrong thing
  // (the test server's placeholder images on Cloudinary's demo account, /demo/image/upload/e2e-*, are test data: skipped)
  page.on("response", (r) => { if (r.status() >= 500 || (r.status() === 404 && !/\/demo\/image\/upload\/e2e-/.test(r.url()))) seen.serverErrors.push(`${r.status()} ${r.request().method()} ${r.url().replace(/^https?:\/\/[^/]+/, "")}`); });
  return seen;
};

const visit = async (page, seen, url) => {
  const before = { p: seen.pageErrors.length, c: seen.consoleErrors.length, s: seen.serverErrors.length };
  await page.goto(url);
  await page.waitForLoadState("networkidle", { timeout: 8000 }).catch(() => {});
  const crashed = await page.getByText(/Something went wrong|Unexpected Application Error/i).first().isVisible().catch(() => false);
  return {
    url, crashed,
    pageErrors: seen.pageErrors.slice(before.p), consoleErrors: seen.consoleErrors.slice(before.c), serverErrors: seen.serverErrors.slice(before.s),
  };
};

const day = (n) => new Date(Date.now() + n * 864e5).toLocaleDateString("en-CA", { timeZone: "Asia/Kolkata" });
const idOf = (d) => d?.data?._id || d?._id || d?.id;

test("every menu screen, an MR / PO / GRN / QC page and the order flow's documents (order, SOB, ArtWork, Job Sheet, Job Card): no crash, no server error, no console error", async ({ page, api, seed }) => {
  test.setTimeout(900_000);
  const seen = watch(page);
  const results = [];
  for (const url of SCREENS) results.push(await visit(page, seen, url));

  // Documents made here, each page opened: an MR (advance, waiting for review), a PO sent, a GRN sent to QC, its QC
  const supplier = idOf(await api.post("/supplier", { supplierName: "Sweep Supplies", itemTypes: ["other"], gstRegistrationType: "unregistered", status: 1 }));
  const mr = await api.post("/inventory/material-requisition", {
    origin: "advance_purchase", purpose: { category: "safety_stock", text: "screen sweep" }, requestingDepartment: "production", requiredDate: day(10),
    items: [{ itemType: "other", itemName: "Sweep tape", quantity: 10, unit: "Nos" }],
  });
  const po = await api.post("/inventory/purchase-order", { supplier, expectedDeliveryDate: day(5), modeOfTransport: "road", items: [{ itemType: "other", itemName: "Sweep glue", quantity: 100, unit: "Kg", rate: 10 }] });
  await api.post(`/inventory/purchase-order/${idOf(po)}/send-to-vendor`, { sendVia: "manual" });
  const grn = await api.post("/inventory/grn", { purchaseOrder: idOf(po), receiptDate: day(0), items: [{ poItemIndex: 0, receivedQty: 100, storageLocation: seed.bin.id, batchNumber: "SW1" }] });
  await api.post(`/inventory/grn/${idOf(grn)}/submit-qc`, {});
  for (const url of [
    `/admin/inventory/material-requisition/${idOf(mr)}`, `/admin/inventory/review/${idOf(mr)}`, `/admin/inventory/purchase-order/${idOf(po)}`,
    `/admin/inventory/grn/${idOf(grn)}`, `/admin/inventory/quality-check/${idOf(grn)}`,
    // The batch trace of the receipt's batch (in QC: its receipt is its only movement), every tab
    `/admin/inventory/batch-trace?itemType=other&ref=${encodeURIComponent("~Sweep glue")}&batch=SW1`,
  ]) {
    const r = await visit(page, seen, url);
    if (url.includes("batch-trace")) {
      for (const tab of await page.getByRole("tab").all()) { await tab.click().catch(() => {}); await page.waitForTimeout(150); }
      r.crashed = r.crashed || await page.getByText(/Something went wrong|Unexpected Application Error/i).first().isVisible().catch(() => false);
    }
    results.push(r);
  }

  // The order flow's documents (inventory's are walked in every status by break/06-console): a real Job Card made by
  // the test server (order → SOB → ArtWork approved → Job Sheet complete → Job Card), each page with every tab clicked
  await seed.seedOrderMasters();
  const card = await seed.seedJobCard({ sheets: 1000 });
  const first = async (listPath) => idOf((await api.get(listPath, { limit: 5, page: 1 }))?.data?.[0] ?? (await api.get(listPath, { limit: 5, page: 1 }))?.[0]);
  const orderId = await first("/order-received");
  const sobId = await first("/sales-order-booking");
  const artworkId = await first("/art-work");
  for (const url of [
    `/admin/order-received/view/${orderId}`, `/admin/sales-order-booking/view/${sobId}`, `/admin/art-work/view/${artworkId}`,
    `/admin/job-sheet-preparation/view/${card.sheetId}`, `/admin/job-card-generate/view/${card.id}`,
    // Backward from the Job Card: the batches its MRs were issued (none yet)
    `/admin/inventory/batch-trace?job=${card.id}`,
  ]) {
    const r = await visit(page, seen, url);
    for (const tab of await page.getByRole("tab").all()) {
      if (await tab.isVisible().catch(() => false)) { await tab.click().catch(() => {}); await page.waitForTimeout(250); }
    }
    r.crashed = r.crashed || await page.getByText(/Something went wrong|Unexpected Application Error/i).first().isVisible().catch(() => false);
    results.push(r);
  }

  const bad = results.filter((r) => r.crashed || r.pageErrors.length || r.serverErrors.length || r.consoleErrors.length);
  const out = process.env.PW_OUT || "test-results";
  fs.mkdirSync(out, { recursive: true });
  fs.writeFileSync(path.join(out, "screen-sweep.json"), JSON.stringify({ screens: results.length, bad }, null, 2));
  console.log(`screens opened: ${results.length}; with a problem: ${bad.length}`);
  for (const b of bad) console.log(`  ${b.url}${b.crashed ? " CRASH" : ""} ${[...b.pageErrors, ...b.serverErrors, ...b.consoleErrors].join(" | ")}`);
  expect(bad).toEqual([]);
});
