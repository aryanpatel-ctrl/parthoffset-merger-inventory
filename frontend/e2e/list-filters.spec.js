/**
 * Status buttons on the inventory lists that had none (user request 2026-10-25: "GRN and QC lists don't have the
 * filters like all the other pages"): GRN, Quality Check, gate entry, purchase return, debit note, material issue,
 * stock transfer, stock adjustment. On each: the button group after the search bar, every count equal to
 * GET /<doctype>/counts (and to what was stored), a click shows only that status's rows, the choice survives a
 * reload, and the chosen button clicked again shows every row (no "All" button, as on MR / RFQ / PO).
 */
import { test, expect, API } from "./fixtures";

const CONTROL = API.replace(/:(\d+)$/, (_, p) => `:${Number(p) + 1}`);
// The platform (playwright.config.js PW_TARGET): a debit note is raised, disputed, settled or cancelled; it has no
// partly settled step (the current app's partially_settled)
const PLATFORM = process.env.PW_TARGET === "platform";

// path: list route; api: list endpoint; group: the buttons' aria-label; docs: stored per status ({ status, n, extra });
// views: the buttons in order, { key, label, statuses, count? (a per-status extra of the counts answer), rows? (when
// the rows differ from the summed statuses) }; all: the rows with no button chosen
const LISTS = [
  {
    name: "GRN", path: "/admin/inventory/grn", api: "/inventory/grn", group: "GRN status", model: "GRN", field: "grnStatus", number: "grnNumber", prefix: "LFGRN",
    docs: [{ status: "draft", n: 2 }, { status: "pending_qc", n: 1 }, { status: "qc_passed", n: 1 }, { status: "qc_failed", n: 1 }, { status: "posted", n: 3 }, { status: "cancelled", n: 1 }],
    views: [
      { key: "draft", label: "Draft", statuses: ["draft"] },
      { key: "sent_to_qc", label: "Sent to QC", statuses: ["pending_qc"] },
      { key: "qc_done", label: "QC done", statuses: ["qc_passed", "qc_failed"] },
      { key: "posted", label: "Posted", statuses: ["posted"] },
      { key: "cancelled", label: "Cancelled", statuses: ["cancelled"] },
    ],
  },
  {
    name: "Quality Check", path: "/admin/inventory/quality-check", api: "/inventory/grn", group: "Quality Check status", model: "GRN", field: "grnStatus", number: "grnNumber", prefix: "LFQC",
    // A draft never reached QC; one GRN cancelled after QC (qcSubmittedAt), one as a draft; one posted GRN in retest
    docs: [
      { status: "draft", n: 1 }, { status: "pending_qc", n: 2, extra: { qcSubmittedAt: new Date().toISOString() } }, { status: "qc_passed", n: 1 }, { status: "qc_failed", n: 1 },
      { status: "posted", n: 2 }, { status: "cancelled", n: 1 }, { status: "cancelled", n: 1, extra: { qcSubmittedAt: new Date().toISOString(), grnNumber: "LFQC-cancelled-in-qc" } },
      { status: "posted", n: 1, extra: { retestPending: true, grnNumber: "LFQC-posted-retest" } },
    ],
    defaultView: "pending",
    views: [
      { key: "pending", label: "Pending QC", statuses: ["pending_qc"] },
      { key: "ready", label: "Not posted", statuses: ["qc_passed", "qc_failed"] },
      { key: "posted", label: "Posted", statuses: ["posted"] },
      { key: "retest", label: "Retest", statuses: ["posted"], count: "retestPending" },
      { key: "cancelled", label: "Cancelled", statuses: ["cancelled"], count: "sentToQc" },
    ],
    // Every GRN that reached QC: not the draft, not the one cancelled as a draft
    all: 2 + 1 + 1 + 3 + 1,
  },
  {
    name: "gate entry", path: "/admin/inventory/gate-entry", api: "/inventory/gate-entries", group: "Gate entry status", model: "GateEntry", field: "entryStatus", number: "gateEntryNumber", prefix: "LFGE",
    docs: [{ status: "open", n: 2 }, { status: "received", n: 1 }, { status: "returned", n: 3 }, { status: "cancelled", n: 1 }],
    views: [
      { key: "open", label: "At the gate", statuses: ["open"] },
      { key: "received", label: "Received", statuses: ["received"] },
      { key: "returned", label: "Sent back", statuses: ["returned"] },
      { key: "cancelled", label: "Cancelled", statuses: ["cancelled"] },
    ],
  },
  {
    name: "purchase return", path: "/admin/inventory/purchase-return", api: "/inventory/purchase-return", group: "Purchase return status", model: "PurchaseReturn", field: "returnStatus", number: "returnNumber", prefix: "LFPR",
    docs: [{ status: "draft", n: 1 }, { status: "sent_to_vendor", n: 2 }, { status: "disputed", n: 1 }, { status: "replacement_pending", n: 1 }, { status: "debit_note_raised", n: 2 }, { status: "closed", n: 1 }, { status: "replacement_received", n: 1 }, { status: "cancelled", n: 1 }],
    views: [
      { key: "not_sent", label: "Not sent", statuses: ["draft", "submitted"] },
      { key: "sent", label: "Sent to supplier", statuses: ["sent_to_vendor", "acknowledged", "disputed"] },
      { key: "replacement", label: "Replacement expected", statuses: ["replacement_pending"] },
      { key: "debit_note", label: "Debit note raised", statuses: ["debit_note_raised"] },
      { key: "closed", label: "Closed", statuses: ["closed", "replacement_received", "credit_received"] },
      { key: "cancelled", label: "Cancelled", statuses: ["cancelled"] },
    ],
  },
  {
    name: "debit note", path: "/admin/inventory/debit-note", api: "/inventory/debit-note", group: "Debit note status", model: "DebitNote", field: "debitNoteStatus", number: "debitNoteNumber", prefix: "LFDN",
    docs: PLATFORM
      ? [{ status: "draft", n: 1 }, { status: "accepted", n: 2 }, { status: "settled", n: 3 }, { status: "cancelled", n: 1 }]
      : [{ status: "draft", n: 1 }, { status: "accepted", n: 2 }, { status: "partially_settled", n: 1 }, { status: "settled", n: 3 }, { status: "cancelled", n: 1 }],
    views: [
      { key: "unsettled", label: "Unsettled", statuses: ["draft", "sent", "accepted", "disputed"] },
      { key: "partly_settled", label: "Partly settled", statuses: ["partially_settled"] },
      { key: "settled", label: "Settled", statuses: ["settled"] },
      { key: "cancelled", label: "Cancelled", statuses: ["cancelled"] },
    ],
  },
  {
    name: "material issue", path: "/admin/inventory/material-issue", api: "/inventory/material-issue", group: "Material issue status", model: "MaterialIssue", field: "issueStatus", number: "issueNumber", prefix: "LFMI",
    docs: [{ status: "draft", n: 2 }, { status: "issued", n: 1 }, { status: "partially_returned", n: 1 }, { status: "returned", n: 2 }, { status: "cancelled", n: 1 }],
    views: [
      { key: "draft", label: "Draft", statuses: ["draft"] },
      { key: "issued", label: "Issued", statuses: ["issued"] },
      { key: "partly_returned", label: "Partly returned", statuses: ["partially_returned"] },
      { key: "returned", label: "Returned", statuses: ["returned"] },
      { key: "cancelled", label: "Cancelled", statuses: ["cancelled"] },
    ],
  },
  {
    name: "stock transfer", path: "/admin/inventory/stock-transfer", api: "/inventory/stock-transfers", group: "Stock transfer status", model: "StockTransfer", field: "transferStatus", number: "transferNumber", prefix: "LFST",
    docs: [{ status: "draft", n: 2 }, { status: "submitted", n: 3 }, { status: "cancelled", n: 1 }],
    views: [
      { key: "draft", label: "Draft", statuses: ["draft"] },
      { key: "posted", label: "Posted", statuses: ["submitted"] },
      { key: "cancelled", label: "Cancelled", statuses: ["cancelled"] },
    ],
  },
  {
    name: "stock adjustment", path: "/admin/inventory/stock-adjustment", api: "/inventory/adjustments", group: "Stock adjustment status", model: "StockAdjustment", field: "adjustmentStatus", number: "adjustmentNumber", prefix: "LFSA",
    docs: [{ status: "draft", n: 1 }, { status: "pending_approval", n: 2 }, { status: "approved", n: 1 }, { status: "rejected", n: 1 }, { status: "posted", n: 3 }, { status: "cancelled", n: 1 }],
    views: [
      { key: "draft", label: "Draft", statuses: ["draft"] },
      { key: "pending_approval", label: "Pending approval", statuses: ["pending_approval"] },
      { key: "approved", label: "Approved", statuses: ["approved"] },
      { key: "rejected", label: "Rejected", statuses: ["rejected"] },
      { key: "posted", label: "Posted", statuses: ["posted"] },
      { key: "cancelled", label: "Cancelled", statuses: ["cancelled"] },
    ],
  },
];

// What was stored for a view (the extra-flagged docs only for a count that names that extra)
const storedFor = (list, view) => list.docs
  .filter((d) => view.statuses.includes(d.status))
  .filter((d) => (view.count === "retestPending" ? d.extra?.retestPending : view.count === "sentToQc" ? d.extra?.qcSubmittedAt : true))
  .reduce((sum, d) => sum + d.n, 0);
const countFrom = (counts, view) => view.statuses.reduce((sum, s) => sum + (Number((view.count ? counts[view.count] : counts.byStatus)?.[s]) || 0), 0);

for (const list of LISTS) {
  test(`${list.name} list: status buttons with counts, filter, kept on reload`, async ({ page, api, seed }) => {
    // Every document on the list, numbered <prefix>-<status>-<i> (a renamed one keeps the prefix), one more deleted
    const res = await seed.control.post(`${CONTROL}/seed-list-docs`, { data: { model: list.model, field: list.field, number: list.number, prefix: list.prefix, docs: list.docs } });
    expect(res.ok()).toBe(true);

    const counts = await api.get(`${list.api}/counts`);
    const group = page.getByRole("group", { name: list.group });
    const button = (view) => group.getByRole("button", { name: new RegExp(`^${view.label} \\(\\d+\\)$`) });
    const rows = page.getByRole("row").filter({ hasText: new RegExp(`${list.prefix}-`) });

    await page.goto(list.path);
    // One button per status with its count: the counts answer and what was stored
    await expect(group.getByRole("button")).toHaveText(list.views.map((v) => `${v.label} (${countFrom(counts, v)})`));
    list.views.forEach((v) => expect(countFrom(counts, v), `${list.name} ${v.label}`).toBe(storedFor(list, v)));
    // A bare URL (sidebar): its default view, else its first one (user request 2026-10-26); ?view=all: every row; the
    // deleted document is never listed
    const opening = list.views.find((v) => v.key === list.defaultView) || list.views[0];
    await expect(group.getByRole("button", { pressed: true })).toHaveText(new RegExp(`^${opening.label}`));
    if (!list.defaultView) {
      await page.goto(`${list.path}?view=all`);
      await expect(group.getByRole("button", { pressed: true })).toHaveCount(0);
      await expect(rows).toHaveCount(list.docs.reduce((s, d) => s + d.n, 0), { timeout: 15_000 });
    }
    await expect(page.getByRole("row").filter({ hasText: `${list.prefix}-deleted` })).toHaveCount(0);

    // Each button: only its rows, its own count
    for (const view of list.views) {
      // A view already chosen (the opening one) is not clicked again (that would show every row)
      if ((await button(view).getAttribute("aria-pressed")) !== "true") {
        await button(view).click();
        await expect(page).toHaveURL(new RegExp(`view=${view.key}(&|$)`));
      }
      await expect(button(view)).toHaveAttribute("aria-pressed", "true");
      await expect(rows).toHaveCount(countFrom(counts, view), { timeout: 15_000 });
      const outside = list.docs.find((d) => !view.statuses.includes(d.status));
      if (outside) await expect(page.getByRole("row").filter({ hasText: new RegExp(`${list.prefix}-${outside.status}-`) })).toHaveCount(0);
    }

    // The choice survives a reload
    const last = list.views[list.views.length - 2] || list.views[0];
    await button(last).click();
    await expect(page).toHaveURL(new RegExp(`view=${last.key}(&|$)`));
    await page.reload();
    await expect(button(last)).toHaveAttribute("aria-pressed", "true");
    await expect(rows).toHaveCount(countFrom(counts, last), { timeout: 15_000 });

    // The chosen button again: every row of the list, none chosen
    await button(last).click();
    await expect(page).toHaveURL(/view=all/);
    await expect(group.getByRole("button", { pressed: true })).toHaveCount(0);
    await expect(rows).toHaveCount(list.all ?? list.docs.reduce((s, d) => s + d.n, 0), { timeout: 15_000 });
  });
}
