/**
 * Performance measurement of the inventory pages (opt-in: skipped unless PERF=1). Seeds realistic volumes through
 * the API of the in-memory e2e backend, then opens each key page in a cold browser context and records: time from
 * navigation to the main content, API requests (count, duplicates, bytes, start/end for waterfalls), the JS/CSS
 * bytes, requests on tab switch / window focus / idle (polling), and a warm in-app navigation back to the page.
 *
 *   PERF=1 PW_API_PORT=4704 PW_OUT=<scratch> npx playwright test e2e/perf
 *   (PERF_OUT=<file.json> writes the raw results; PERF_IDLE_MS sets the idle/stale wait, default 31000)
 * Measures only: it changes nothing in the app.
 */
/* global process */
import fs from "node:fs";
import { request } from "@playwright/test";
import { test, expect, API } from "../fixtures";

test.skip(!process.env.PERF, "performance run: set PERF=1");

const day = (n = 0) => new Date(Date.now() + n * 864e5).toLocaleDateString("en-CA", { timeZone: "Asia/Kolkata" });
const idOf = (d) => String(d?.data?._id || d?._id || d);
const IDLE_MS = Number(process.env.PERF_IDLE_MS || 31_000);

const client = async (token) => {
  const ctx = await request.newContext({ baseURL: API, extraHTTPHeaders: { Authorization: `Bearer ${token}`, Accept: "application/json" } });
  const call = async (method, path, data) => {
    for (let attempt = 0; ; attempt += 1) {
      const r = await ctx.fetch(`/admin${path}`, { method, ...(data !== undefined ? { data } : {}) });
      let body = null;
      try { body = await r.json(); } catch { body = null; }
      if (r.status() < 400 && body?.status !== false) return body?.data;
      // A write conflict under parallel seeding: try again
      if (attempt < 5 && (r.status() >= 500 || r.status() === 409 || /conflict|retry|WriteConflict|duplicate key|changed in the meantime/i.test(body?.message || ""))) {
        await new Promise((ok) => setTimeout(ok, 150 * (attempt + 1))); // eslint-disable-line no-await-in-loop
        continue;
      }
      throw new Error(`${method} ${path} → ${r.status()}: ${body?.message} ${JSON.stringify(body?.errors || "")}`);
    }
  };
  return { get: (p) => call("GET", p), post: (p, d = {}) => call("POST", p, d), put: (p, d = {}) => call("PUT", p, d), dispose: () => ctx.dispose() };
};

// Runs fn over items, n at a time
const pool = async (items, n, fn) => {
  const out = new Array(items.length);
  let next = 0;
  await Promise.all(Array.from({ length: n }, async () => {
    while (next < items.length) { const i = next++; out[i] = await fn(items[i], i); } // eslint-disable-line no-await-in-loop
  }));
  return out;
};

const ITEMS = 300;
const itemName = (i) => `Perf item ${String(i).padStart(3, "0")}`;
const line = (i, qty = 100) => ({ itemType: "other", itemName: itemName(i % ITEMS), quantity: qty, unit: "Kg" });

const seedAll = async (seed, log) => {
  const admin = await client(seed.token);
  const approver = await client(seed.approver.token);
  const t = Date.now();
  const s = {};
  // 5 suppliers selling "other"
  s.suppliers = [{ id: seed.supplier.id }];
  for (let k = 1; k < 5; k += 1) {
    const sup = await admin.post("/supplier", { supplierName: `Perf Supplier ${k}`, itemTypes: ["other"], state: { name: "Gujarat" }, status: 1, gstRegistrationType: "unregistered" }); // eslint-disable-line no-await-in-loop
    s.suppliers.push({ id: idOf(sup) });
  }
  // Stock for 300 items (opening rows through the ledger), two lots for every third item
  await pool(Array.from({ length: ITEMS }, (_, i) => i), 8, async (i) => {
    await seed.control.post(`http://localhost:${Number(process.env.PW_API_PORT || 4104) + 1}/seed-stock`, { data: { itemName: itemName(i), quantity: 500 + i, rate: 10 + (i % 7), unit: "Kg", batchNumber: `P${i}A` } });
    if (i % 3 === 0) await seed.control.post(`http://localhost:${Number(process.env.PW_API_PORT || 4104) + 1}/seed-stock`, { data: { itemName: itemName(i), quantity: 50, rate: 12, unit: "Kg", batchNumber: `P${i}B` } });
  });
  log(`stock ${Date.now() - t} ms`);
  // 200 MRs (3 lines): all submitted, 150 approved, 130 sent for RFQ
  const mrs = await pool(Array.from({ length: 200 }, (_, i) => i), 6, async (i) => {
    const mr = await admin.post("/inventory/material-requisition", { origin: "advance_purchase", purpose: { category: "safety_stock", text: "perf run" }, requestingDepartment: "production", requiredDate: day(10), items: [line(i * 3), line(i * 3 + 1), line(i * 3 + 2)] });
    const id = idOf(mr);
    await admin.post(`/inventory/material-requisition/${id}/submit`);
    if (i < 150) await approver.post(`/inventory/material-requisition/${id}/approve`, { comment: "perf" });
    if (i < 130) await approver.post(`/inventory/material-requisition/${id}/send-for-rfq`);
    return id;
  });
  s.mrId = mrs[0];
  s.reviewMrId = mrs[160]; // submitted, waiting for review
  log(`MRs ${Date.now() - t} ms`);
  // The big comparison: one MR with 10 lines → RFQ with 5 suppliers × 10 lines, all quoted, sent for review
  const big = await admin.post("/inventory/material-requisition", { origin: "advance_purchase", purpose: { category: "safety_stock", text: "perf big" }, requestingDepartment: "production", requiredDate: day(10), items: Array.from({ length: 10 }, (_, k) => line(200 + k, 50)) });
  const bigId = idOf(big);
  await admin.post(`/inventory/material-requisition/${bigId}/submit`);
  await approver.post(`/inventory/material-requisition/${bigId}/approve`, { comment: "perf" });
  await approver.post(`/inventory/material-requisition/${bigId}/send-for-rfq`);
  const quoted = async (mrId, lines, suppliers) => {
    const rfq = await admin.post("/inventory/rfq", { materialRequisition: mrId, validUntil: day(5), suppliers: suppliers.map((x) => ({ supplier: x.id })), items: lines.map((l, k) => ({ ...l, mrItemIndex: k })) });
    const rfqId = idOf(rfq);
    await admin.post(`/inventory/rfq/${rfqId}/send`, { sendVia: "manual" });
    const quotes = [];
    for (const [k, sup] of suppliers.entries()) {
      const q = await admin.post(`/inventory/rfq/${rfqId}/quote`, { supplier: sup.id, validUntil: day(30), items: lines.map((l, j) => ({ rfqItemIndex: j, itemName: l.itemName, quotedQty: l.quantity, unit: l.unit, rate: 10 + k + j * 0.5 })) }); // eslint-disable-line no-await-in-loop
      quotes.push(idOf(q.quote || q));
    }
    return { rfqId, quotes };
  };
  const bigRfq = await quoted(bigId, Array.from({ length: 10 }, (_, k) => line(200 + k, 50)), s.suppliers);
  s.bigRfqId = bigRfq.rfqId;
  s.bigCsId = idOf(await admin.post(`/inventory/rfq/${bigRfq.rfqId}/send-for-review`, {}));
  // 100 RFQs (3 lines, 3 suppliers, 3 quotes) from the sent MRs; 60 sent for review, 40 selected + sent for PO
  const rfqs = await pool(Array.from({ length: 100 }, (_, i) => i), 6, async (i) => {
    const r = await quoted(mrs[i], [line(i * 3), line(i * 3 + 1), line(i * 3 + 2)], s.suppliers.slice(i % 3, (i % 3) + 3));
    if (i < 60) {
      const csId = idOf(await admin.post(`/inventory/rfq/${r.rfqId}/send-for-review`, {}));
      if (i < 40) {
        await approver.post(`/inventory/quotation-review/${csId}/select`, { quoteId: r.quotes[0], selectionReason: "perf" });
        await approver.post(`/inventory/quotation-review/${csId}/send-for-po`, {});
      }
      r.csId = csId;
    }
    return r;
  });
  s.rfqId = rfqs[70].rfqId;
  s.csId = rfqs[50].csId;
  log(`RFQs ${Date.now() - t} ms`);
  // 110 direct POs (3 lines) sent to the supplier; with the 40 draft POs from reviews = 150 POs
  const pos = await pool(Array.from({ length: 110 }, (_, i) => i), 6, async (i) => {
    const po = await admin.post("/inventory/purchase-order", { supplier: s.suppliers[i % 5].id, expectedDeliveryDate: day(5), modeOfTransport: "road", items: [0, 1, 2].map((k) => ({ ...line(i * 3 + k), rate: 10 })) });
    const id = idOf(po);
    await admin.post(`/inventory/purchase-order/${id}/send-to-vendor`, { sendVia: "manual" });
    return id;
  });
  s.poId = pos[100];
  log(`POs ${Date.now() - t} ms`);
  // 150 GRNs: one per direct PO, a second partial one on 40 of them; QC done on 100
  const grnJobs = [...pos.map((po) => ({ po, qty: 40 })), ...pos.slice(0, 40).map((po) => ({ po, qty: 30 }))];
  const grns = await pool(grnJobs, 4, async ({ po, qty }, i) => {
    const grn = await admin.post("/inventory/grn", { purchaseOrder: po, receiptDate: day(0), items: [0, 1, 2].map((k) => ({ poItemIndex: k, receivedQty: qty, storageLocation: seed.bin.id, batchNumber: `G${i}-${k}` })) });
    const id = idOf(grn);
    await admin.post(`/inventory/grn/${id}/submit-qc`);
    if (i < 100) await admin.post(`/inventory/grn/${id}/complete-qc`, { items: [0, 1, 2].map((k) => ({ itemIndex: k, acceptedQty: qty, rejectedQty: 0 })) });
    return id;
  });
  s.grnId = grns[10];
  s.qcGrnId = grns[120]; // waiting for QC
  log(`GRNs ${Date.now() - t} ms (seed total)`);
  await admin.dispose();
  await approver.dispose();
  return s;
};

const isApi = (u) => u.startsWith(API);
const short = (u) => u.replace(API, "").replace(/[0-9a-f]{24}/g, ":id");

// Records every request of a page from now on: [{ url, method, type, start, end, bytes, encoding }]
const recorder = (page, t0) => {
  const rows = [];
  const byReq = new Map();
  page.on("request", (r) => { const row = { url: r.url(), method: r.method(), type: r.resourceType(), start: Date.now() - t0.v, end: null, bytes: 0 }; rows.push(row); byReq.set(r, row); });
  page.on("requestfinished", async (r) => {
    const row = byReq.get(r);
    if (!row) return;
    row.end = Date.now() - t0.v;
    try { const s = await r.sizes(); row.bytes = s.responseBodySize + s.responseHeadersSize; } catch { /* gone */ }
    try { row.encoding = (await r.response())?.headers()["content-encoding"] || ""; } catch { /* gone */ }
  });
  return rows;
};

const summarise = (rows) => {
  const api = rows.filter((r) => isApi(r.url) && r.method !== "OPTIONS");
  const keys = api.map((r) => `${r.method} ${short(r.url)}`);
  const exact = api.map((r) => `${r.method} ${r.url}`);
  const dup = {};
  exact.forEach((k) => { dup[k] = (dup[k] || 0) + 1; });
  const duplicates = Object.entries(dup).filter(([, n]) => n > 1).map(([k, n]) => `${n}× ${short(k)}`);
  // Waterfall depth: a request's round = 1 + the highest round of API requests that had finished before it started
  const sorted = [...api].sort((a, b) => a.start - b.start);
  sorted.forEach((r) => { r.round = 1 + Math.max(0, ...sorted.filter((q) => q !== r && q.end !== null && q.end <= r.start).map((q) => q.round || 0)); });
  const assets = rows.filter((r) => !isApi(r.url));
  return {
    apiCount: api.length,
    apiBytes: api.reduce((n, r) => n + r.bytes, 0),
    apiEncodings: [...new Set(api.map((r) => r.encoding || "none"))],
    rounds: Math.max(0, ...sorted.map((r) => r.round || 0)),
    duplicates,
    assetCount: assets.length,
    jsBytes: assets.filter((r) => r.type === "script").reduce((n, r) => n + r.bytes, 0),
    cssBytes: assets.filter((r) => r.type === "stylesheet").reduce((n, r) => n + r.bytes, 0),
    otherAssetBytes: assets.filter((r) => !["script", "stylesheet"].includes(r.type)).reduce((n, r) => n + r.bytes, 0),
    api: sorted.map((r) => `${String(r.start).padStart(5)}→${String(r.end ?? "-").padStart(5)} r${r.round} ${r.bytes}B ${keys[api.indexOf(r)]}`),
  };
};

const focusEvent = (page) => page.evaluate(() => {
  const set = (v) => Object.defineProperty(document, "visibilityState", { value: v, configurable: true });
  set("hidden"); document.dispatchEvent(new Event("visibilitychange", { bubbles: true }));
  set("visible"); document.dispatchEvent(new Event("visibilitychange", { bubbles: true }));
  window.dispatchEvent(new Event("focus"));
});

const spaNav = (page, path) => page.evaluate((p) => { window.history.pushState({}, "", p); window.dispatchEvent(new PopStateEvent("popstate")); }, path);

test("perf: inventory pages under realistic volumes", async ({ browser, seed }, testInfo) => {
  test.setTimeout(60 * 60 * 1000);
  const log = (m) => console.log(`[perf] ${m}`);
  const s = await seedAll(seed, log);

  const listRow = (page) => page.locator("table tbody tr").filter({ hasText: /\d/ }).first();
  const itemRow = (page, re = /Perf item/) => page.locator("tbody tr").filter({ hasText: re }).first();
  const pages = [
    { name: "MR list", url: "/admin/inventory/material-requisition", ready: listRow, idle: true },
    { name: "MR doc", url: `/admin/inventory/material-requisition/${s.mrId}`, ready: (p) => itemRow(p), tabs: true },
    { name: "Review queue", url: "/admin/inventory/review", ready: listRow },
    { name: "Review doc", url: `/admin/inventory/review/${s.reviewMrId}`, ready: (p) => itemRow(p), tabs: true },
    { name: "RFQ list", url: "/admin/inventory/vendor-rfq", ready: listRow },
    { name: "RFQ doc (3×3)", url: `/admin/inventory/vendor-rfq/${s.rfqId}`, ready: (p) => itemRow(p), tabs: true },
    { name: "RFQ doc (5 sup × 10 lines)", url: `/admin/inventory/vendor-rfq/${s.bigRfqId}`, ready: (p) => itemRow(p), tabs: true },
    { name: "Quotation Review list", url: "/admin/inventory/quotation-review", ready: listRow },
    { name: "Quotation Review doc (5×10)", url: `/admin/inventory/quotation-review/${s.bigCsId}`, ready: (p) => itemRow(p), tabs: true },
    { name: "PO list", url: "/admin/inventory/purchase-order", ready: listRow, idle: true },
    { name: "PO doc", url: `/admin/inventory/purchase-order/${s.poId}`, ready: (p) => itemRow(p), tabs: true, idle: true },
    { name: "GRN list", url: "/admin/inventory/grn", ready: listRow },
    { name: "GRN doc", url: `/admin/inventory/grn/${s.grnId}`, ready: (p) => itemRow(p), tabs: true },
    { name: "QC doc", url: `/admin/inventory/quality-check/${s.qcGrnId}`, ready: (p) => itemRow(p), tabs: true },
    { name: "Stock Balance", url: "/admin/manufacturing/tracking", ready: (p) => itemRow(p), idle: true },
    { name: "Item page", url: `/admin/inventory/stock/item/other/${encodeURIComponent(`~${itemName(0)}`)}`, ready: (p) => p.getByRole("heading", { name: itemName(0) }), tabs: true },
    { name: "Stock Aging", url: "/admin/inventory/stock-aging", ready: (p) => itemRow(p) },
  ];

  const results = [];
  for (const def of pages) {
    const context = await browser.newContext({ viewport: { width: 1440, height: 900 } }); // eslint-disable-line no-await-in-loop
    await context.addInitScript((tok) => window.localStorage.setItem("admin_accessToken", tok), seed.token); // eslint-disable-line no-await-in-loop
    const page = await context.newPage(); // eslint-disable-line no-await-in-loop
    const t0 = { v: Date.now() };
    const rows = recorder(page, t0);
    const res = { name: def.name, url: def.url };
    try {
      await page.goto(def.url); // eslint-disable-line no-await-in-loop
      await expect(def.ready(page)).toBeVisible({ timeout: 30_000 }); // eslint-disable-line no-await-in-loop
      res.readyMs = Date.now() - t0.v;
      res.nav = await page.evaluate(() => { const n = performance.getEntriesByType("navigation")[0]; return { dcl: Math.round(n.domContentLoadedEventEnd), load: Math.round(n.loadEventEnd) }; }); // eslint-disable-line no-await-in-loop
      await page.waitForTimeout(2500); // eslint-disable-line no-await-in-loop
      res.load = summarise(rows.splice(0));
      res.domRows = await page.locator("tr").count(); // eslint-disable-line no-await-in-loop
      res.domNodes = await page.evaluate(() => document.getElementsByTagName("*").length); // eslint-disable-line no-await-in-loop

      // Window focus right away (data still fresh)
      await focusEvent(page); // eslint-disable-line no-await-in-loop
      await page.waitForTimeout(1500); // eslint-disable-line no-await-in-loop
      res.focusFresh = summarise(rows.splice(0)).api;

      // Tab switch: every tab once, the requests each one makes
      if (def.tabs) {
        res.tabs = [];
        const names = await page.getByRole("tab").evaluateAll((els) => els.filter((e) => e.offsetParent !== null).map((e) => e.textContent.trim())); // eslint-disable-line no-await-in-loop
        for (const [k, tabName] of names.entries()) {
          if (k === 0) continue;
          const tt = Date.now();
          await page.getByRole("tab").filter({ hasText: tabName }).first().click(); // eslint-disable-line no-await-in-loop
          await page.waitForTimeout(1200); // eslint-disable-line no-await-in-loop
          res.tabs.push({ tab: tabName, clickToSettledMs: Date.now() - tt, api: summarise(rows.splice(0)).api });
        }
      }

      // Idle (polling?) then focus after the 30 s stale time
      if (def.idle) {
        await page.waitForTimeout(IDLE_MS); // eslint-disable-line no-await-in-loop
        res.idleApi = summarise(rows.splice(0)).api;
        await focusEvent(page); // eslint-disable-line no-await-in-loop
        await page.waitForTimeout(2000); // eslint-disable-line no-await-in-loop
        res.focusStale = summarise(rows.splice(0)).api;
      }

      // Warm in-app navigation: away to the dashboard, then back (JS cached, query cache kept)
      await spaNav(page, "/admin/inventory/supplier-terms"); // eslint-disable-line no-await-in-loop
      await page.waitForTimeout(1500); // eslint-disable-line no-await-in-loop
      rows.splice(0);
      t0.v = Date.now();
      await spaNav(page, def.url); // eslint-disable-line no-await-in-loop
      await expect(def.ready(page)).toBeVisible({ timeout: 30_000 }); // eslint-disable-line no-await-in-loop
      res.warmReadyMs = Date.now() - t0.v;
      await page.waitForTimeout(1500); // eslint-disable-line no-await-in-loop
      res.warm = summarise(rows.splice(0)).api;
    } catch (e) {
      res.error = String(e.message).slice(0, 300);
    }
    results.push(res);
    log(`${def.name}: ready ${res.readyMs} ms, api ${res.load?.apiCount} (${res.load?.apiBytes} B, ${res.load?.rounds} rounds, dup ${res.load?.duplicates?.length}), js ${res.load?.jsBytes} B, warm ${res.warmReadyMs} ms / ${res.warm?.length} req${res.error ? ` ERROR ${res.error}` : ""}`);
    await context.close(); // eslint-disable-line no-await-in-loop
  }
  const out = process.env.PERF_OUT || testInfo.outputPath("perf.json");
  fs.writeFileSync(out, JSON.stringify({ seeded: s, results }, null, 2));
  log(`results in ${out}`);
});
