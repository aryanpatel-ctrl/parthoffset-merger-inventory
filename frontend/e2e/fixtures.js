/**
 * Shared fixtures of the browser tests: a signed-in page (the backend's Super Admin token stored where the app
 * keeps it), the seeded ids, a reset between files, and a backend API client for checking live stock values
 * (what the screens show must match what the ledger holds).
 */
import { test as base, expect, request } from "@playwright/test";

// Same ports as playwright.config.js (PW_API_PORT, default 4104; control on the next port)
const API_PORT = Number(process.env.PW_API_PORT || 4104);
export const API = `http://localhost:${API_PORT}`;
const CONTROL = `http://localhost:${API_PORT + 1}`;

export const test = base.extend({
  // Seeded session: fresh database for every test file
  seed: [async ({}, use) => {
    const ctl = await request.newContext();
    const res = await ctl.post(`${CONTROL}/reset`);
    const session = await res.json();
    session.control = ctl;
    session.seedStock = async (body) => (await ctl.post(`${CONTROL}/seed-stock`, { data: body })).json();
    session.seedJobCard = async (body = {}) => (await ctl.post(`${CONTROL}/seed-job-card`, { data: body })).json();
    session.seedBin = async (body = {}) => (await ctl.post(`${CONTROL}/seed-bin`, { data: body })).json();
    session.seedOrderMasters = async () => (await ctl.post(`${CONTROL}/seed-order-masters`)).json();
    session.seedIncoming = async (body) => (await ctl.post(`${CONTROL}/seed-incoming`, { data: body })).json();
    session.seedOtherPaper = async (body) => (await ctl.post(`${CONTROL}/seed-other-paper`, { data: body })).json();
    session.seedFloorJob = async (body = {}) => {
      const job = await (await ctl.post(`${CONTROL}/seed-floor-job`, { data: body })).json();
      if (!job.id) throw new Error(`seed-floor-job: ${job.message}`);
      return job;
    };
    // A floor job submitted and its paper issued (`paper` sheets), as Send for material issue and Confirm Issue do: for the
    // specs about what comes after; the screens of those two steps are tested in production-jobs.spec.js
    session.jobInProcess = async (id, { paper } = {}) => {
      const res = await (await ctl.post(`${CONTROL}/job-in-process`, { data: { id, paper } })).json();
      if (!res.issueId) throw new Error(`job-in-process: ${res.message}`);
      return res;
    };
    session.jobCardStage = async (id, stage) => (await ctl.post(`${CONTROL}/job-card-stage`, { data: { id, stage } })).json();
    session.makeOutside = async (opcId) => (await ctl.post(`${CONTROL}/make-outside`, { data: { opcId } })).json();
    session.setMachineStatus = async (name, status) => (await ctl.post(`${CONTROL}/set-machine-status`, { data: { name, status } })).json();
    session.createUser = async (body) => (await ctl.post(`${CONTROL}/create-user`, { data: body })).json();
    session.agePo = async (poId, days = 3) => (await ctl.post(`${CONTROL}/age-po`, { data: { poId, days } })).json();
    await use(session);
    await ctl.dispose();
  }, { scope: "test" }],

  // A page that is already signed in
  page: async ({ page, seed }, use) => {
    await page.addInitScript((token) => {
      window.localStorage.setItem("admin_accessToken", token);
    }, seed.token);
    // Owner 2026-12-03: a Ready Operation Card asks once where it runs; a test not about it answers In house (the one
    // that tests it removes this handler)
    await page.addLocatorHandler(page.getByTestId("run-at-dialog"), async (d) => {
      await d.getByTestId("run-at-in_house").click();
      await d.getByRole("button", { name: "Continue" }).click();
    });
    await use(page);
  },

  // A second browser signed in as another user (the approver)
  pageAs: async ({ browser }, use) => {
    const pages = [];
    await use(async (token) => {
      const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
      await context.addInitScript((t) => window.localStorage.setItem("admin_accessToken", t), token);
      const page = await context.newPage();
      pages.push(context);
      return page;
    });
    await Promise.all(pages.map((c) => c.close()));
  },

  // The backend as the same user, for reading documents and stock the way the invariants do
  api: async ({ seed }, use) => {
    const client = await apiClient(seed.token);
    await use(client);
    await client.dispose();
  },

  // The backend as another user (the approver)
  apiAs: async ({}, use) => {
    const clients = [];
    await use(async (token) => { const c = await apiClient(token); clients.push(c); return c; });
    await Promise.all(clients.map((c) => c.dispose()));
  },
});

const apiClient = async (token) => {
  const ctx = await request.newContext({ baseURL: API, extraHTTPHeaders: { Authorization: `Bearer ${token}`, Accept: "application/json" } });
  const unwrap = async (r) => { const body = await r.json(); if (!body.status && r.status() >= 400) throw new Error(`${r.url()} → ${r.status()}: ${body.message}`); return body.data; };
  return {
    get: async (path, params) => unwrap(await ctx.get(`/admin${path}`, { params })),
    patch: async (path, data) => unwrap(await ctx.patch(`/admin${path}`, { data })),
    put: async (path, data) => unwrap(await ctx.put(`/admin${path}`, { data })),
    delete: async (path, data) => unwrap(await ctx.delete(`/admin${path}`, { data })),
    post: async (path, data) => {
      // Mode of transport is a required field of a PO (a PO is never sent with one empty, user rule 2026-10-23):
      // like the buyer, the test fills it on a draft before submitting / sending it through the API
      const send = /^\/inventory\/purchase-order\/([0-9a-f]{24})\/(submit|send-to-vendor)$/.exec(path);
      if (send) {
        const po = await unwrap(await ctx.get(`/admin/inventory/purchase-order/${send[1]}`));
        if (po?.poStatus === "draft" && !po.modeOfTransport) await unwrap(await ctx.put(`/admin/inventory/purchase-order/${send[1]}`, { data: { modeOfTransport: "road" } }));
      }
      return unwrap(await ctx.post(`/admin${path}`, { data }));
    },
    /** Stock row of an item (first live row) */
    stock: async (itemName) => {
      const rows = await unwrap(await ctx.get("/admin/inventory/stock", { params: { limit: 100, search: itemName } }));
      const list = Array.isArray(rows) ? rows : rows?.data || rows?.rows || [];
      return list.find((r) => r.itemName === itemName) || null;
    },
    /** The daily integrity check: no stock row may differ from its ledger */
    reconcile: async () => unwrap(await ctx.get("/admin/inventory/stock/reconcile")),
    dispose: () => ctx.dispose(),
  };
};

/**
 * Quotation Review (on by default): an RFQ's supplier is selected on its review, not on the RFQ. `sender` (the
 * buyer, usually `api`) sends the RFQ for review; `reviewer` (another user: the seeded approver, since whoever sent
 * it does not select) selects with the RFQ's select-quote body and, with toPo, sends it for PO.
 * Returns { csId, purchaseOrders, purchaseOrder, poId }.
 */
export const reviewAward = async (sender, reviewer, rfqId, body, { toPo = false } = {}) => {
  const cs = await sender.post(`/inventory/rfq/${rfqId}/send-for-review`, {});
  const csId = String(cs?._id || cs?.data?._id);
  await reviewer.post(`/inventory/quotation-review/${csId}/select`, { selectionReason: "chosen on review", ...body });
  if (!toPo) return { csId, purchaseOrders: [], purchaseOrder: null, poId: null };
  const made = await reviewer.post(`/inventory/quotation-review/${csId}/send-for-po`, {});
  const purchaseOrders = made?.purchaseOrders || [];
  return { csId, purchaseOrders, purchaseOrder: purchaseOrders[0] || null, poId: purchaseOrders[0] ? String(purchaseOrders[0]._id || purchaseOrders[0]) : null };
};

/** The one status pill in a document head (StatusIndicator marks it with data-indicator) */
export const pillOf = (page) => page.locator("[data-indicator]").first();
/** The notice line under the head (toasts are role=status too) */
export const noticeOf = (page) => page.locator("[data-notice]");

/**
 * A list row's ⋮ Actions menu, opened (owner 2026-12-21: every list as Sales Order Booking: View, Edit, Delete and the
 * list's own shortcuts sit in it). Returns the open menu to click in
 */
export const rowMenu = async (page, row) => {
  await row.getByRole("button", { name: "Actions" }).click();
  return page.locator(".chakra-popover__content:visible");
};

export { expect };

/**
 * Deactivate a master row: its Deactivate button, then (where the master asks it) a reason from Master › Reasons and
 * the dialog's Deactivate. A master that asks no reason is done with the click
 */
export const deactivate = async (page, button) => {
  await button.click();
  const asking = page.getByRole("alertdialog").filter({ has: page.getByRole("button", { name: "Select Reason" }) });
  if (!(await asking.waitFor({ timeout: 3000 }).then(() => true, () => false))) return;
  // Held by its place, not its button: once a reason is picked the button says the reason
  const ask = page.getByRole("alertdialog").last();
  await ask.getByRole("button", { name: "Select Reason" }).click();
  await page.getByRole("menuitem").first().click();
  await page.keyboard.press("Escape");
  await ask.getByRole("button", { name: "Deactivate" }).click();
  await expect(ask).toHaveCount(0);
};

/** A bin chosen by its name in a bin dropdown, whose options read "<name> - <plant>[ (kind)]" */
export const pickBin = async (select, name) => {
  const esc = String(name).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const value = await select.locator("option").filter({ hasText: new RegExp(`^${esc}( - |$)`) }).first().getAttribute("value");
  await select.selectOption(value);
};
