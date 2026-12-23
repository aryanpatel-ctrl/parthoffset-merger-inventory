/**
 * Support for the purchase-journey browser tests (frontend/e2e/journey): the company's people as limited users
 * (each one a role with only the rights of the job, made by the e2e server's /create-user), a signed-in browser
 * window per person, an API client per person that also returns refusals (status + message), a guard on every
 * window (console errors, uncaught errors, 5xx), and small helpers for the document head, money and dates.
 *
 * The journey specs import { test, expect } from here instead of ../fixtures: the same fixtures (page, seed, api,
 * pageAs, apiAs) plus `team` and `guard`.
 */
/* eslint-disable react-hooks/rules-of-hooks, no-empty-pattern -- Playwright fixtures call use(), not React hooks */
/* global process, Buffer */
import { request } from "@playwright/test";
import { test as base, expect, pillOf, noticeOf, API } from "../fixtures";

export { expect, pillOf, noticeOf, API };
// The app's own display formatters (pure functions): what a screen prints is checked in the same words
export { formatDate, formatDateTime, formatMoney, formatQty, formatNumber } from "../../src/shared/doc/format.js";
export const CONTROL = `http://localhost:${Number(process.env.PW_API_PORT || 4104) + 1}`;

// ------------------------------------------------------------------ dates, ids, money
export const day = (n = 0) => new Date(Date.now() + n * 864e5).toLocaleDateString("en-CA", { timeZone: "Asia/Kolkata" });
export const ddmmyyyy = (n = 0) => { const [y, m, d] = day(n).split("-"); return `${d}/${m}/${y}`; };
export const idOf = (d) => String(d?.data?._id || d?._id || d);
export const rowsOf = (x) => (Array.isArray(x) ? x : x?.data || x?.rows || []);
/** ₹1,340.00 (the app's money format, en-IN) */
export const money = (n) => `₹${Number(n).toLocaleString("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
/** 1,340 (a number as the grids print it) */
export const num = (n) => Number(n).toLocaleString("en-IN", { maximumFractionDigits: 3 });
export const round2 = (n) => Math.round(Number(n) * 100) / 100;

// ------------------------------------------------------------------ the factory's people
/**
 * The rights of each job (permission names of main:backend/modules/inventory/routes/*.routes.js). Nobody here is a
 * Super Admin, so every rule (requester ≠ approver, receiver ≠ inspector, the right per action) applies.
 */
export const JOBS = {
  requester: { name: "Ravi Requester", permissions: ["materialRequisition_read", "materialRequisition_create", "materialRequisition_update", "materialRequisition_delete", "materialRequisition_cancel"] },
  approver: { name: "Asha Approver", permissions: ["materialRequisition_read", "materialRequisition_approve"] },
  buyer: {
    name: "Bharat Buyer",
    permissions: ["materialRequisition_read", "vendorRFQ_read", "vendorRFQ_create", "vendorRFQ_update", "vendorRFQ_approve", "vendorRFQ_cancel", "vendorRFQ_delete",
      "purchaseOrder_read", "purchaseOrder_create", "purchaseOrder_update", "purchaseOrder_send", "purchaseOrder_cancel", "purchaseOrder_approve", "purchaseOrder_delete", "supplier_read",
      // sees the Quotation Review of an RFQ (the reviewer acts on it)
      "quotationReview_read"],
  },
  // The purchase head who reviews the quotations (Quotation Review): selects the supplier and sends for PO
  reviewer: { name: "Rekha Reviewer", permissions: ["quotationReview_read", "quotationReview_approve", "vendorRFQ_read", "materialRequisition_read", "purchaseOrder_read", "supplier_read"] },
  // A buyer who may also review (a small purchase team): still not on the reviews they sent themselves
  headBuyer: {
    name: "Hemant Head Buyer",
    permissions: ["materialRequisition_read", "vendorRFQ_read", "vendorRFQ_create", "vendorRFQ_update", "vendorRFQ_approve", "purchaseOrder_read", "purchaseOrder_create", "purchaseOrder_update", "supplier_read",
      "quotationReview_read", "quotationReview_approve"],
  },
  storekeeper: { name: "Sanjay Storekeeper", permissions: ["grn_read", "grn_create", "grn_update", "purchaseOrder_read", "inventoryStock_read"] },
  inspector: { name: "Isha Inspector", permissions: ["grn_read", "grn_qc"] },
  storeManager: { name: "Mohan Store Manager", permissions: ["grn_read", "grn_post", "inventoryStock_read", "purchaseReturn_read", "purchaseOrder_read"] },
  // A production supervisor who raises MRs and may approve other people's
  supervisor: { name: "Suresh Supervisor", permissions: ["materialRequisition_read", "materialRequisition_create", "materialRequisition_update", "materialRequisition_delete", "materialRequisition_cancel", "materialRequisition_approve"] },
  approver2: { name: "Arun Approver", permissions: ["materialRequisition_read", "materialRequisition_approve"] },
  inspector2: { name: "Imran Inspector", permissions: ["grn_read", "grn_qc"] },
  viewer: { name: "Vivek Viewer", permissions: ["materialRequisition_read", "vendorRFQ_read", "purchaseOrder_read", "grn_read", "inventoryStock_read", "purchaseReturn_read"] },
  // The store in-charge who may take a posted receipt back out of stock (cancel a posted GRN: grn_update + grn_post)
  storeHead: { name: "Kiran Store In-charge", permissions: ["grn_read", "grn_update", "grn_post", "inventoryStock_read", "purchaseReturn_read", "purchaseOrder_read"] },
  // A stock keeper who corrects stock and may approve other people's adjustments (not his own: no own right)
  keeper: { name: "Kavita Keeper", permissions: ["stockAdjustment_read", "stockAdjustment_create", "stockAdjustment_update", "stockAdjustment_approve", "inventoryStock_read"] },
};

/** The backend as one person: data back, or a refusal as { status, message } when asked with try* */
export const apiClientFor = async (token) => {
  const ctx = await request.newContext({ baseURL: API, extraHTTPHeaders: { Authorization: `Bearer ${token}`, Accept: "application/json" } });
  const call = async (method, path, data, params) => {
    const r = await ctx.fetch(`/admin${path}`, { method, ...(data !== undefined ? { data } : {}), ...(params ? { params } : {}) });
    let body = null;
    try { body = await r.json(); } catch { body = null; }
    return { status: r.status(), ok: r.status() < 400 && body?.status !== false, message: body?.message || "", errors: body?.errors, data: body?.data, body };
  };
  const must = async (method, path, data, params) => {
    const res = await call(method, path, data, params);
    if (!res.ok) throw new Error(`${method} ${path} → ${res.status}: ${res.message}${res.errors ? ` ${JSON.stringify(res.errors)}` : ""}`);
    return res.data;
  };
  return {
    get: (path, params) => must("GET", path, undefined, params),
    post: (path, data = {}) => must("POST", path, data),
    put: (path, data = {}) => must("PUT", path, data),
    patch: (path, data = {}) => must("PATCH", path, data),
    delete: (path, data) => must("DELETE", path, data),
    /** Same calls, never throwing: { status, ok, message, data } */
    try: {
      get: (path, params) => call("GET", path, undefined, params),
      post: (path, data = {}) => call("POST", path, data),
      put: (path, data = {}) => call("PUT", path, data),
      patch: (path, data = {}) => call("PATCH", path, data),
      delete: (path, data) => call("DELETE", path, data),
    },
    /** GET /admin/... as raw bytes (the PO PDF) */
    raw: async (path) => { const r = await ctx.get(`/admin${path}`); return { status: r.status(), headers: r.headers(), body: await r.body() }; },
    /** The document's activity timeline (newest first): [{ actor: { name }, text, at, comment }] */
    activity: async (docType, id) => { const d = await must("GET", `/inventory/activity/${docType}/${id}`); return d?.entries || d || []; },
    stockRows: async (itemName) => rowsOf(await must("GET", "/inventory/stock", undefined, { limit: 100, search: itemName })).filter((r) => r.itemName === itemName),
    dispose: () => ctx.dispose(),
  };
};

/**
 * Waits until a watched window has had no API request in flight for `quietMs`: every extra click has been answered,
 * so counting what reached the database is safe. A window the guard does not watch falls back to a plain wait.
 */
export const settle = async (page, quietMs = 400, maxMs = 10_000) => {
  if (!page.__apiNet) { await page.waitForTimeout(1500); return; }
  const end = Date.now() + maxMs;
  for (;;) {
    const net = page.__apiNet;
    if (net.open === 0 && Date.now() - net.last >= quietMs) return;
    if (Date.now() > end) throw new Error(`the window still had ${net.open} API request(s) in flight after ${maxMs} ms`);
    await page.waitForTimeout(50);
  }
};

// ------------------------------------------------------------------ the guard on every window
/**
 * Watches a window: console errors (React's dev "Warning:" lines kept apart), uncaught page errors, 5xx answers,
 * and the 4xx refusals with the server's message (kept for the report, not a failure by themselves).
 */
const watchPage = (page, label, log) => {
  // API requests still in flight in this window, and when the last one ended (for guard.settled)
  const net = (page.__apiNet ||= { open: 0, last: Date.now() });
  page.on("request", (r) => { if (r.url().startsWith(API)) { net.open += 1; net.last = Date.now(); } });
  const done = (r) => { if (r.url().startsWith(API)) { net.open = Math.max(0, net.open - 1); net.last = Date.now(); } };
  page.on("requestfinished", done);
  page.on("requestfailed", done);
  page.on("console", (m) => {
    if (m.type() !== "error") return;
    const text = m.text();
    // React development warnings and the browser's own line for a refused request (the response is checked below)
    if (/^Warning: /.test(text) || /Failed to load resource: the server responded with a status of 4\d\d/.test(text)) { log.devWarnings.push(`[${label}] ${text.slice(0, 200)}`); return; }
    log.console.push(`[${label}] ${text.slice(0, 300)}`);
  });
  page.on("pageerror", (e) => log.pageerror.push(`[${label}] ${e.message.slice(0, 300)}`));
  page.on("response", async (r) => {
    const url = r.url();
    if (!url.startsWith(API)) return;
    const s = r.status();
    if (s < 400) return;
    let msg = "";
    try { msg = (await r.json())?.message || ""; } catch { /* not json */ }
    const entry = `[${label}] ${r.request().method()} ${url.replace(API, "")} → ${s} ${msg}`.slice(0, 400);
    if (s >= 500) log.server5xx.push(entry); else log.refused.push(entry);
  });
};

export const test = base.extend({
  // One log per test; every window opened through the fixtures is watched, and the test fails on a console error,
  // an uncaught page error or a 5xx answer
  guard: [async ({}, use, testInfo) => {
    const log = { console: [], devWarnings: [], pageerror: [], server5xx: [], refused: [], allowConsole: [] };
    const guard = {
      log,
      watch: (page, label) => watchPage(page, label, log),
      /** A console error the test causes on purpose (e.g. a refused request the app logs) */
      allowConsole: (re) => log.allowConsole.push(re),
      /** The refusals seen so far (the 4xx with their messages) */
      refusals: () => [...log.refused],
    };
    await use(guard);
    await testInfo.attach("page-guard.json", { body: JSON.stringify(log, null, 2), contentType: "application/json" });
    if (process.env.GUARD_LOG) console.log(`GUARD ${testInfo.title}\n${JSON.stringify({ refused: log.refused, devWarnings: log.devWarnings.length, console: log.console }, null, 1)}`);
    const consoleErrors = log.console.filter((t) => !log.allowConsole.some((re) => re.test(t)));
    expect.soft(log.server5xx, "no 5xx answer from the API in any window").toEqual([]);
    expect.soft(log.pageerror, "no uncaught error in any window").toEqual([]);
    expect.soft(consoleErrors, "no console error in any window").toEqual([]);
  }, { auto: true }],

  // The signed-in Super Admin window of ../fixtures, watched
  page: async ({ page, guard }, use) => {
    guard.watch(page, "admin");
    await use(page);
  },

  /**
   * The company's people: team.user("buyer") → { id, name, token }, team.page("buyer") → a signed-in, watched
   * window (its own browser context, recorded in watch mode), team.api("buyer") → the API as that person.
   * Each job's user is made once per test (seed resets the database per test).
   */
  team: async ({ browser, guard, seed }, use, testInfo) => {
    const users = {};
    const contexts = [];
    const clients = [];
    const pages = {};
    const user = async (job) => {
      if (users[job]) return users[job];
      const def = JOBS[job];
      if (!def) throw new Error(`Unknown job ${job}`);
      const res = await seed.control.post(`${CONTROL}/create-user`, { data: def });
      if (!res.ok()) throw new Error(`create-user ${job}: ${res.status()} ${await res.text()}`);
      users[job] = { ...(await res.json()), job };
      return users[job];
    };
    const open = async (job, { fresh = false } = {}) => {
      if (pages[job] && !fresh) return pages[job];
      const u = await user(job);
      const context = await browser.newContext({
        viewport: { width: 1440, height: 900 },
        ...(process.env.PW_VIDEO ? { recordVideo: { dir: testInfo.outputPath(`video-${job}`) } } : {}),
      });
      await context.addInitScript((t) => window.localStorage.setItem("admin_accessToken", t), u.token);
      const p = await context.newPage();
      guard.watch(p, job);
      contexts.push(context);
      if (!fresh) pages[job] = p;
      return p;
    };
    const api = async (job) => {
      const u = await user(job);
      if (u.client) return u.client;
      u.client = await apiClientFor(u.token);
      clients.push(u.client);
      return u.client;
    };
    await use({ user, page: open, api, JOBS });
    await Promise.all(contexts.map((c) => c.close()));
    await Promise.all(clients.map((c) => c.dispose()));
  },

  // The Super Admin's API client with try* (the ../fixtures `api` throws on a refusal)
  admin: async ({ seed }, use) => {
    const c = await apiClientFor(seed.token);
    await use(c);
    await c.dispose();
  },

  // Control server extras
  control: async ({ seed }, use) => {
    const post = async (path, data) => {
      const r = await seed.control.post(`${CONTROL}${path}`, { data });
      if (!r.ok()) throw new Error(`${path}: ${r.status()} ${await r.text()}`);
      return r.json();
    };
    await use({
      setting: (key, value, category = "stock") => post("/set-setting", { key, value, category }),
      /** More rights on a person's role (e.g. an own right: "grn_qcOwn"); remove: true takes them off */
      grant: (userId, permissions, { remove = false } = {}) => post("/grant", { userId, permissions, remove }),
      /** Opening stock of a master item (Paper / InkAndChemical), so MR lines linked to it see it */
      itemStock: (body) => post("/seed-item-stock", body),
      ageing: (poId, days) => post("/age-po", { poId, days }),
    });
  },
});

// ------------------------------------------------------------------ the document head
/** The sticky document head (DocHeader: the bar with the h1) */
export const headOf = (page) => page.locator("[data-print-hide='true']").filter({ has: page.locator("h1") }).first();
export const headBtn = (page, name) => headOf(page).getByRole("button", { name, exact: true });
/** The head's visible buttons, as their names ("(disabled)" added to a greyed-out one) */
export const headButtons = async (page) => {
  const names = await headOf(page).getByRole("button").evaluateAll((els) => els
    .filter((e) => e.offsetParent !== null)
    .map((e) => (e.getAttribute("aria-label") || e.textContent || "").trim() + (e.disabled ? " (disabled)" : "")));
  return names.filter(Boolean);
};
/** The step the step bar marks as current ("View <Step>" with aria-current=step) */
export const currentStep = (page) => page.locator("button[aria-current='step']").first();
/** The Activity section of a document page */
export const activityOf = (page) => page.getByRole("heading", { name: "Activity" }).locator("xpath=ancestor::div[2]");
/** The row of a totals box (PO summary: "CGST ₹513.00"): the nearest block holding the label and an amount */
export const amountRow = (scope, label) => scope.getByText(label, { exact: true }).first().locator("xpath=ancestor::div[contains(., '₹')][1]");
/** A screenshot of the moment a bug shows (BUG tests): test-results/<test>/<name>.png, also attached to the report */
export const evidence = async (page, name = "bug-evidence") => {
  const path = test.info().outputPath(`${name}.png`);
  await page.screenshot({ path });
  await test.info().attach(name, { path, contentType: "image/png" });
  return path;
};
/** Toast texts on screen (Chakra toasts) */
export const toastTexts = async (page) => page.locator(".chakra-alert").evaluateAll((els) => els.map((e) => e.textContent.trim()).filter(Boolean)).catch(() => []);
/** A toast with this text (web-first) */
export const toast = (page, text) => page.locator(".chakra-alert").filter({ hasText: text }).first();

/**
 * An activity entry made by `name` saying `text`, within the last `minutes` (the API's timeline: who, what, when)
 */
export const expectActivity = async (client, docType, id, { name, text, minutes = 10 }) => {
  await expect.poll(async () => {
    const list = await client.activity(docType, id);
    const hit = (list || []).find((e) => (!name || (e.actor?.name || e.actorName) === name) && (typeof text === "string" ? (e.text || "").includes(text) : text.test(e.text || "")));
    if (!hit) return `none of ${JSON.stringify((list || []).map((e) => `${e.actor?.name || e.actorName}: ${e.text}`))}`;
    const age = (Date.now() - new Date(hit.at).getTime()) / 60000;
    return age >= -1 && age <= minutes ? "found" : `found but at ${hit.at}`;
  }, { message: `activity of ${docType}: "${name}" ${text}` }).toBe("found");
};

// ------------------------------------------------------------------ documents made through the API (setups)
/**
 * What a buying journey starts from, in the new flow. Buying for stock: a Purchase Requisition (its own number, one
 * approval), sent for RFQ. For a Job Card: its Job Material Demand holds what the job needs; its shortage is run through
 * Material Planning and bought on a requisition. `mr` and `mrId` are what is bought from; `demandId` what the job issues from.
 */
export const approvedMr = async ({ requester, approver }, items, { jobCard = null, send = true, purpose = "safety stock for the e2e run" } = {}) => {
  if (jobCard) return approvedJobCardMr({ requester, approver }, jobCard, { send });
  const mr = await requester.post("/inventory/material-requisition", { origin: "advance_purchase", purpose: { category: "safety_stock", text: purpose }, requestingDepartment: "production", requiredDate: day(10), items });
  const mrId = idOf(mr);
  await requester.post(`/inventory/material-requisition/${mrId}/submit`);
  await approver.post(`/inventory/material-requisition/${mrId}/approve`, { comment: "approved for the e2e run" });
  if (send) await approver.post(`/inventory/material-requisition/${mrId}/send-for-rfq`);
  return { mrId, mr: await requester.get(`/inventory/material-requisition/${mrId}`) };
};

/** The Job Card's paper line as its demand holds it (Paper master linked, Sheets) */
export const jobCardPaperLine = async (client, jobCardId) => {
  const res = await client.get(`/inventory/material-requisition/job-card-lines/${jobCardId}`);
  return (res?.items || res)[0];
};

/** The job's demand and, for what is short, a requisition from Material Planning, approved (its lines sent for RFQ) */
export const approvedJobCardMr = async ({ requester, approver }, jobCardId, { send = true } = {}) => {
  const line = await jobCardPaperLine(requester, jobCardId);
  const demand = (await requester.get(`/inventory/material-requisition/by-job-card/${jobCardId}`)).find((m) => /^JMD-/.test(m.requisitionNo));
  const planned = await requester.post("/inventory/material-planning/run", {});
  const buy = planned.proposals.filter((p) => p.action === "buy" && p.status === "open").map((p) => p._id);
  const prq = await requester.post("/inventory/material-planning/requisitions", { proposalIds: buy });
  const mrId = idOf(prq);
  if (send) await approver.post(`/inventory/material-planning/requisitions/${mrId}/decide`, { decision: "approve" });
  return { mrId, demandId: idOf(demand), line, mr: await requester.get(`/inventory/material-requisition/${mrId}`) };
};

/** Text of a PDF (its compressed page streams inflated, the hex strings decoded): for "is this name printed" checks */
export const pdfText = async (buffer) => {
  const zlib = await import("node:zlib");
  const parts = [];
  let i = 0;
  while ((i = buffer.indexOf("stream", i)) !== -1) {
    let start = i + 6;
    if (buffer[start] === 0x0d) start += 1;
    if (buffer[start] === 0x0a) start += 1;
    const end = buffer.indexOf("endstream", start);
    if (end === -1) break;
    try { parts.push(zlib.inflateSync(buffer.subarray(start, end)).toString("latin1")); } catch { /* not a deflated stream */ }
    i = end + 9;
  }
  return parts.join("\n")
    .replace(/<([0-9A-Fa-f]+)>\s*Tj/g, (_, h) => `${Buffer.from(h, "hex").toString("latin1")}\n`)
    .replace(/\(([^)]*)\)\s*Tj/g, "$1\n");
};

/** Suppliers that sell this item type (the Create RFQ form lists suppliers by item type) */
export const suppliers = async (client, names, { itemTypes = ["other"], state = "Gujarat", gst = null } = {}) => {
  const out = [];
  for (const supplierName of names) {
    const body = { supplierName, itemTypes, state: { name: state }, status: 1, ...(gst ? { gstRegistrationType: "registered", gstNo: gst } : { gstRegistrationType: "unregistered" }) };
    const s = await client.post("/supplier", body);
    out.push({ id: idOf(s), name: supplierName });
  }
  return out;
};

/** A sent RFQ for MR lines with quotes from each supplier: { rfqId, quotes: { [supplierId]: quoteId } } */
export const quotedRfq = async (buyer, { mrId, lines, supplierList, rates, validDays = 30 }) => {
  const rfq = await buyer.post("/inventory/rfq", {
    materialRequisition: mrId, validUntil: day(5), suppliers: supplierList.map((s) => ({ supplier: s.id })),
    items: lines.map((l) => ({ itemType: l.itemType || "other", itemName: l.itemName, quantity: l.quantity, unit: l.unit, mrItemIndex: l.mrItemIndex })),
  });
  const rfqId = idOf(rfq);
  await buyer.post(`/inventory/rfq/${rfqId}/send`, { sendVia: "manual" });
  const quotes = {};
  for (const [i, s] of supplierList.entries()) {
    if (!rates[i]) continue;
    const q = await buyer.post(`/inventory/rfq/${rfqId}/quote`, {
      supplier: s.id, validUntil: day(validDays),
      items: lines.map((l, k) => ({ rfqItemIndex: k, itemName: l.itemName, quotedQty: l.quantity, unit: l.unit, rate: rates[i][k] })),
    });
    quotes[s.id] = idOf(q.quote || q);
  }
  return { rfqId, quotes };
};

/**
 * Quotation Review through the API: the buyer sends the RFQ for review, the reviewer selects on it (body as the RFQ's
 * select-quote: { quoteId, selectionReason } or { awards, selectionReason }). Returns the CS id.
 */
export const reviewSelect = async (buyer, reviewer, rfqId, body) => {
  const cs = await buyer.post(`/inventory/rfq/${rfqId}/send-for-review`, {});
  const csId = idOf(cs);
  await reviewer.post(`/inventory/quotation-review/${csId}/select`, { selectionReason: "chosen on review", ...body });
  return csId;
};
/** reviewSelect, then the reviewer's Send for PO: { csId, purchaseOrders, poId } (poId: the first draft PO) */
export const reviewToPo = async (buyer, reviewer, rfqId, body) => {
  const csId = await reviewSelect(buyer, reviewer, rfqId, body);
  const made = await reviewer.post(`/inventory/quotation-review/${csId}/send-for-po`, {});
  const purchaseOrders = made?.purchaseOrders || [];
  return { csId, purchaseOrders, poId: purchaseOrders[0] ? idOf(purchaseOrders[0]) : null };
};

/** A PO sent to the supplier (direct, not from an RFQ): its id and number */
export const sentPo = async (client, { supplier, items, days = 5 }) => {
  const po = await client.post("/inventory/purchase-order", { supplier, expectedDeliveryDate: day(days), modeOfTransport: "road", items });
  const poId = idOf(po);
  await client.post(`/inventory/purchase-order/${poId}/send-to-vendor`, { sendVia: "manual" });
  const full = await client.get(`/inventory/purchase-order/${poId}`);
  return { poId, poNumber: full.poNumber, po: full };
};
