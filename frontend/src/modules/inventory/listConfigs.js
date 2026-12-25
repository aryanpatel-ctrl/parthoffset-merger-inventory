/**
 * Inventory list pages: one definition per list, used by the page itself (ListingLayout props +
 * KPI stats) and by the sidebar prefetch, so a hovered link warms exactly the queries the page asks.
 *
 *   const LIST = INVENTORY_LISTS.po;
 *   <ListingLayout url={LIST.url()} searchFields={LIST.searchFields} queryKey={LIST.queryKey} moduleName={LIST.moduleName} urlState />
 *   useStatsQuery(qk.inventory.po, LIST.stats.fetch, { key: LIST.stats.key })
 */

import { qk } from "../../api/query/keys";
import { STALE } from "../../api/query/queryClient";
import { apiClient } from "../../api/client";
import {
  materialRequisitionService,
  vendorRFQService,
  purchaseOrderService,
  grnService,
  materialIssueService,
  quotationReviewService,
  gateEntryService,
  stockTransferService,
  stockAdjustmentService,
  purchaseReturnService,
  debitNoteService,
} from "../../api/services/inventoryModule.service";
import { CS_VIEWS } from "./utils/quotationReview.js";
import {
  defaultStatusFor,
  fetchListPage,
  filtersToQuery,
  limitStorageKey,
  makeListParams,
  readListUrlState,
  readStoredLimit,
  recallListSearch,
} from "../../Admin/layouts/listQuery";

const I = qk.inventory;

/**
 * The supplier's name as a document holds it (point-in-time rule 2026-10-24): its own copy (supplierSnapshot, or the
 * supplierName the server sends with it), the supplier master only for a document made before the copy existed. Used
 * by every inventory list's Supplier column (PO, GRN / QC, gate entry, purchase return, debit note) and the PO page.
 */
export const supplierNameOf = (row) =>
  row?.supplierSnapshot?.name || row?.supplierName || row?.supplier?.supplierName || row?.vendor?.vendorName || "";

// ---- Tabs / views kept in the URL (?tab= / ?view=) ----

export const REVIEW_TABS = ["pending", "in_process", "approved", "rejected", "all"];
// A list opened without a choice (sidebar) starts on its FIRST filter (user request 2026-10-26); "all" is chosen by
// clicking the chosen filter again
export const DEFAULT_REVIEW_TAB = "pending";

// Open work by default; completed (PO created) and cancelled RFQs kept for history.
// Approved MRs that still need an RFQ show as the first rows ("waiting_for_rfq") in Open and All
// Vendor RFQ list views, one per step (the cards above the list open the same views). Open = everything still being
// worked on; waiting_for_rfq = approved MRs (per item type) that have no RFQ yet
// Buttons after the search bar, one per RFQ status, each with its count (user request 2026-10-23, as on the MR list).
// No "All" button: "all" is the list with no button chosen (clicking the chosen button again, or the All card)
export const RFQ_VIEWS = [
  { key: "all", label: "All", statuses: "", noButton: true },
  // Approved items sent for RFQ by the approver: bought with an RFQ or a direct PO ("Waiting to buy", user decision 2026-10-23)
  // (no RFQ yet, so no RFQ status: its button's colour said here; the others are their first status's, registry "rfq")
  { key: "waiting", label: "Waiting to buy", statuses: "waiting_for_rfq", count: "waiting", tone: "orange" },
  { key: "draft", label: "Draft", statuses: "draft", count: "draft" },
  // The buyer's own views leave out the RFQs handed to Quotation Review (extra: inReview=exclude)
  { key: "awaiting", label: "Awaiting quotes", statuses: "sent,partially_received", extra: "inReview=exclude", count: "awaitingQuotes", reviewCount: "awaitingQuotesOwn" },
  { key: "quotes_in", label: "Quotes in", statuses: "all_received", extra: "inReview=exclude", count: "quotesReceived", reviewCount: "quotesReceivedOwn" },
  // Quotation Review on (user decision 2026-10-25): the RFQ's work ends when it is sent for review; selecting the
  // supplier and the PO are the review's (never shown as RFQ views)
  { key: "sent_for_review", label: "Sent for Quotation Review", statuses: "sent_for_review", count: "sentForReview", mode: "review" },
  // Quotation Review off (small teams): the RFQ page selects and sends for PO itself
  { key: "selected", label: "Selected", statuses: "closed", count: "vendorSelected", mode: "direct" },
  { key: "sent_for_po", label: "Sent for PO", statuses: "po_generated", count: "poCreated", mode: "direct" },
  { key: "cancelled", label: "Cancelled", statuses: "cancelled", count: "cancelled" },
];
/** The RFQ views for the Quotation Review setting: review on leaves out Selected / Sent for PO, off leaves out Sent for Quotation Review */
export const rfqViewsFor = (reviewOn) => RFQ_VIEWS.filter((v) => !v.mode || v.mode === (reviewOn ? "review" : "direct"));
export const DEFAULT_RFQ_VIEW = "waiting";

// MR list views (user decision 2026-10-22): the MR's own statuses, as buttons after the search bar. "Submitted for
// approval" is everything after the submit (approval, buying and issue are seen in Review / RFQ / PO). No "All"
// button: with none chosen the list shows every MR; clicking the chosen button again goes back to that
// filter: the same rule as the server's count (getStats), so a button's list always matches its number. An MR with
// rejected items waiting for the requester ("Partly rejected", rejectedOpen > 0) is under Rejected, not Submitted
// Closed has its own button (user request 2026-10-26: the list offers Close MR, so closed MRs must be findable). The
// buttons follow the MR's pill (user decision 2026-10-26): Submitted for approval = not approved yet; Approved = approved
// and still open (also partly approved / being issued); Fulfilled = everything issued (advance purchase: received)
// status: the registry state (shared/doc/statusRegistry "mr") whose colour the button has
export const MR_VIEWS = [
  { key: "draft", label: "Draft", status: "draft", count: "draft", filter: { mrStatus: { $in: ["draft"] } } },
  { key: "submitted", label: "Submitted for approval", status: "pending_approval", count: "submitted", filter: { mrStatus: { $in: ["pending_approval", "under_review"] }, rejectedOpen: { $in: [0, null] } } },
  { key: "approved", label: "Approved", status: "approved", count: "approvedOpen", filter: { mrStatus: { $in: ["approved", "partially_fulfilled"] }, rejectedOpen: { $in: [0, null] } } },
  { key: "fulfilled", label: "Fulfilled", status: "fulfilled", count: "fulfilled", filter: { mrStatus: { $in: ["fulfilled"] }, rejectedOpen: { $in: [0, null] } } },
  { key: "rejected", label: "Rejected", status: "rejected", count: "rejected", filter: { $or: [{ mrStatus: { $in: ["rejected"] } }, { rejectedOpen: { $gt: 0 }, mrStatus: { $nin: ["closed", "cancelled"] } }] } },
  { key: "closed", label: "Closed", status: "closed", count: "closed", filter: { mrStatus: { $in: ["closed"] } } },
  { key: "cancelled", label: "Cancelled", status: "cancelled", count: "cancelled", filter: { mrStatus: { $in: ["cancelled"] } } },
];
// PO list buttons after the search bar (user request 2026-10-23), like the MR list: no "All" (none chosen = every PO;
// the chosen one clicked again shows all). Exclusive: a PO on hold is only under "On hold" until it is done. Each
// count is the server's (getStats().views), with the same rule, so a button's number matches its list.
// Draft includes an old PO waiting for approval and a numbered PO not sent yet (its email failed). No "Supplier
// rejected" button (user decision 2026-10-23: a sent PO counts as accepted); a rare decline on the supplier's link
// stays under "Sent to supplier", with the red notice on its page
const NOT_HELD = { "hold.active": { $ne: true } };
// status: the registry state ("po") whose colour the button has; tone: Overdue is no status of its own
export const PO_VIEWS = [
  { key: "draft", label: "Draft", status: "draft", count: "draft", filter: { poStatus: { $in: ["draft", "pending_approval", "approved"] }, ...NOT_HELD } },
  { key: "sent", label: "Sent to supplier", status: "sent_to_vendor", count: "sent", filter: { poStatus: { $in: ["sent_to_vendor", "acknowledged", "supplier_rejected"] }, ...NOT_HELD } },
  { key: "partly_received", label: "Partly received", status: "partially_received", count: "partlyReceived", filter: { poStatus: { $in: ["partially_received"] }, ...NOT_HELD } },
  { key: "on_hold", label: "On hold", status: "on_hold", count: "onHold", filter: { "hold.active": true, poStatus: { $nin: ["cancelled", "received", "closed"] } } },
  // Delivery date passed, goods still due (user decision 2026-10-24): worked out by the server (?overdue=true), also
  // under Sent / Partly received
  { key: "overdue", label: "Overdue", tone: "red", count: "overdue", filter: {}, serverParam: "overdue=true" },
  { key: "received", label: "Received", status: "received", count: "received", filter: { poStatus: { $in: ["received", "closed"] } } },
  { key: "cancelled", label: "Cancelled", status: "cancelled", count: "cancelled", filter: { poStatus: { $in: ["cancelled"] } } },
];
// ?view=all: every document; no (or an unknown) ?view=: the first filter (user request 2026-10-26)
export const poViewOf = (params) => {
  const view = params?.get?.("view");
  if (view === "all") return null;
  return PO_VIEWS.some((v) => v.key === view) ? view : PO_VIEWS[0].key;
};

export const mrViewOf = (params) => {
  const view = params?.get?.("view");
  if (view === "all") return null;
  return MR_VIEWS.some((v) => v.key === view) ? view : MR_VIEWS[0].key;
};

// Status buttons of the other inventory lists (user request 2026-10-25: GRN, QC and the rest like MR / RFQ / PO).
// The same rule as there: one button per status after the search bar with its count, no "All" button (none chosen
// = every document; the chosen one clicked again shows all), kept in the URL (?view=). Each list:
//   field:   the status field; param: the list endpoint's own status query param (lists that do not take ?filter=)
//   base:    what the list shows with no button chosen (Quality Check: only GRNs that reached QC)
//   default: the view a bare URL opens (Quality Check opens on Pending QC; the others on all)
//   views:   { key, label, statuses, filter?, count?, tone? }; the count is GET /<doctype>/counts summed over the statuses
//            (count names a per-status extra of that answer, e.g. retestPending), so a button's number equals its list
//   docType: its status registry entry: a button is in its first status's colour (tone: a list with no registry entry)
const QC_STATUSES = ["pending_qc", "qc_passed", "qc_failed", "posted"];
// A GRN cancelled after it reached QC (qcSubmittedAt kept); one cancelled as a draft never was in QC
const SENT_TO_QC = { qcSubmittedAt: { $ne: null } };
export const STATUS_VIEWS = {
  grn: {
    field: "grnStatus",
    label: "GRN status",
    docType: "grn",
    views: [
      { key: "draft", label: "Draft", statuses: ["draft"] },
      { key: "sent_to_qc", label: "Sent to QC", statuses: ["pending_qc"] },
      // Set whenever anything was accepted, also with a rejection ("QC done", as the status pill)
      { key: "qc_done", label: "QC done", statuses: ["qc_passed", "qc_failed"] },
      { key: "posted", label: "Posted", statuses: ["posted"] },
      { key: "cancelled", label: "Cancelled", statuses: ["cancelled"] },
    ],
  },
  // Quality Check (its own sidebar entry): the GRNs sent to QC, by where they stand. The store keeper's GRN page only
  // records the receipt and sends it here; completing (or skipping) QC here posts it to stock in the same action
  qualityCheck: {
    field: "grnStatus",
    label: "Quality Check status",
    docType: "grn",
    base: { $or: [{ grnStatus: { $in: QC_STATUSES } }, { grnStatus: "cancelled", ...SENT_TO_QC }] },
    default: "pending",
    views: [
      { key: "pending", label: "Pending QC", statuses: ["pending_qc"] },
      // QC done but not in stock: the inspector may not post, or posting failed (QC normally posts at once)
      { key: "ready", label: "Not posted", statuses: ["qc_passed", "qc_failed"] },
      { key: "posted", label: "Posted", statuses: ["posted"] },
      // Rejected goods the manager sent back for a retest (Material Review on the purchase return)
      { key: "retest", label: "Retest", statuses: ["posted"], filter: { retestPending: true }, count: "retestPending" },
      { key: "cancelled", label: "Cancelled", statuses: ["cancelled"], filter: SENT_TO_QC, count: "sentToQc" },
    ],
  },
  gateEntry: {
    field: "entryStatus",
    param: "entryStatus",
    label: "Gate entry status",
    // No registry entry: each button's colour said here
    views: [
      { key: "open", label: "At the gate", statuses: ["open"], tone: "orange" },
      { key: "received", label: "Received", statuses: ["received"], tone: "green" },
      { key: "returned", label: "Sent back", statuses: ["returned"], tone: "red" },
      { key: "cancelled", label: "Cancelled", statuses: ["cancelled"], tone: "red" },
    ],
  },
  purchaseReturn: {
    field: "returnStatus",
    label: "Purchase return status",
    docType: "purchaseReturn",
    views: [
      { key: "not_sent", label: "Not sent", statuses: ["draft", "submitted"] },
      // Disputed by the supplier: still with the supplier (the red pill says it)
      { key: "sent", label: "Sent to supplier", statuses: ["sent_to_vendor", "acknowledged", "disputed"] },
      { key: "replacement", label: "Replacement expected", statuses: ["replacement_pending"] },
      { key: "debit_note", label: "Debit note raised", statuses: ["debit_note_raised"] },
      { key: "closed", label: "Closed", statuses: ["closed", "replacement_received", "credit_received"] },
      { key: "cancelled", label: "Cancelled", statuses: ["cancelled"] },
    ],
  },
  debitNote: {
    field: "debitNoteStatus",
    label: "Debit note status",
    docType: "debitNote",
    views: [
      // A debit note is raised accepted; it is never partly settled (settled in full only)
      { key: "unsettled", label: "Unsettled", statuses: ["accepted", "disputed"] },
      { key: "settled", label: "Settled", statuses: ["settled"] },
      { key: "cancelled", label: "Cancelled", statuses: ["cancelled"] },
    ],
  },
  issue: {
    field: "issueStatus",
    label: "Material issue status",
    docType: "issue",
    views: [
      { key: "draft", label: "Draft", statuses: ["draft"] },
      { key: "issued", label: "Issued", statuses: ["issued"] },
      { key: "partly_returned", label: "Partly returned", statuses: ["partially_returned"] },
      { key: "returned", label: "Returned", statuses: ["returned"] },
      { key: "cancelled", label: "Cancelled", statuses: ["cancelled"] },
    ],
  },
  stockTransfer: {
    field: "transferStatus",
    param: "transferStatus",
    label: "Stock transfer status",
    docType: "stockTransfer",
    views: [
      { key: "draft", label: "Draft", statuses: ["draft"] },
      // Submitted = the stock moved between the bins ("Posted", as the status pill)
      { key: "posted", label: "Posted", statuses: ["submitted"] },
      { key: "cancelled", label: "Cancelled", statuses: ["cancelled"] },
    ],
  },
  adjustment: {
    field: "adjustmentStatus",
    param: "adjustmentStatus",
    label: "Stock adjustment status",
    docType: "adjustment",
    views: [
      { key: "draft", label: "Draft", statuses: ["draft"] },
      { key: "pending_approval", label: "Pending approval", statuses: ["pending_approval"] },
      { key: "approved", label: "Approved", statuses: ["approved"] },
      { key: "rejected", label: "Rejected", statuses: ["rejected"] },
      { key: "posted", label: "Posted", statuses: ["posted"] },
      { key: "cancelled", label: "Cancelled", statuses: ["cancelled"] },
    ],
  },
};

/** The chosen view of a list (?view=), its default for a bare URL, or null (= all) */
export const statusViewOf = (listKey, params) => {
  const config = STATUS_VIEWS[listKey];
  const view = params?.get?.("view");
  if (view === "all") return null;
  if (config?.views.some((v) => v.key === view)) return view;
  // No choice yet (sidebar): its default, else its first filter (user request 2026-10-26)
  return config?.default || config?.views?.[0]?.key || null;
};

/** ListingLayout preFilters of a view (lists that take ?filter=): its statuses and extra filter, else the base */
export const statusViewFilter = (listKey, viewKey) => {
  const config = STATUS_VIEWS[listKey];
  const view = config?.views.find((v) => v.key === viewKey);
  if (!config || config.param) return {};
  if (!view) return config.base || {};
  return { [config.field]: { $in: view.statuses }, ...(view.filter || {}) };
};

/** Endpoint + "?<param>=a,b" for a list that takes its own status param */
const withStatusParam = (listKey, base, params) => {
  const config = STATUS_VIEWS[listKey];
  const view = config.views.find((v) => v.key === statusViewOf(listKey, params));
  return view ? `${base}?${config.param}=${view.statuses.join(",")}` : base;
};

/** A button's number: GET /<doctype>/counts summed over the view's statuses (undefined until it loads) */
export const statusViewCount = (view, counts) => {
  if (!counts) return undefined;
  const per = (view.count ? counts[view.count] : counts.byStatus) || {};
  return view.statuses.reduce((sum, s) => sum + (Number(per[s]) || 0), 0);
};

export const reviewTabOf = (params) => {
  const tab = params?.get?.("tab");
  return REVIEW_TABS.includes(tab) ? tab : DEFAULT_REVIEW_TAB;
};
// Quotation Review list: one button per CS status (?view=); none chosen ("all") = every review
export const csViewOf = (params) => {
  const view = params?.get?.("view");
  if (view === "all") return "all";
  return CS_VIEWS.some((v) => v.key === view) ? view : CS_VIEWS[0].key;
};

export const rfqViewOf = (params) => {
  const view = params?.get?.("view");
  return RFQ_VIEWS.some((v) => v.key === view) ? view : DEFAULT_RFQ_VIEW;
};

// RFQ KPI cards + the number of approved MRs still waiting for an RFQ
const fetchRfqStats = async (options) => {
  const [statsResponse, readyResponse] = await Promise.all([
    vendorRFQService.getStats(options),
    // Waiting rows of the list (one per item type of an MR still to request), so the card and the list agree
    apiClient.get("/inventory/rfq?rfqStatus=waiting_for_rfq&limit=1", options).catch(() => null),
  ]);
  return {
    status: true,
    data: {
      stats: statsResponse?.status && statsResponse.data ? statsResponse.data : null,
      waiting: readyResponse?.data?.pagination?.total || 0,
    },
  };
};

/**
 * path: the list route (under /admin)
 * url(params): list endpoint for the page's URL params (tabs / views change it)
 * stats: { key, fetch } KPI cards (fetch gets { signal })
 * counts: { key, fetch } the status buttons' counts (STATUS_VIEWS)
 */
export const INVENTORY_LISTS = {
  mr: {
    path: "/inventory/material-requisition",
    // Two views of one list: extra material requests (the default) and purchase requisitions (?kind=prq)
    url: (kind) => `/inventory/material-requisition${kind === "prq" ? "?kinds=prq" : ""}`,
    // The MR number field is requisitionNo (was "mrNumber", which does not exist)
    searchFields: ["requisitionNo", "remarks"],
    queryKey: I.mr.lists(),
    moduleName: "materialRequisition",
    stats: { key: I.mr.stats(), fetch: materialRequisitionService.getStats },
  },
  review: {
    path: "/inventory/review",
    url: (params) => `/inventory/material-requisition/review-queue?reviewStatus=${reviewTabOf(params)}`,
    searchFields: ["requisitionNo", "remarks"],
    queryKey: I.mr.lists(),
    moduleName: "materialRequisition",
    stats: { key: I.mr.extra("reviewStats"), fetch: materialRequisitionService.getReviewStats },
  },
  rfq: {
    path: "/inventory/vendor-rfq",
    url: (params) => {
      const view = RFQ_VIEWS.find((v) => v.key === rfqViewOf(params));
      const query = [view?.statuses ? `rfqStatus=${view.statuses}` : "", view?.extra || ""].filter(Boolean).join("&");
      return `/inventory/rfq${query ? `?${query}` : ""}`;
    },
    searchFields: ["rfqNumber", "remarks"],
    queryKey: I.rfq.lists(),
    moduleName: "vendorRFQ",
    stats: { key: I.rfq.stats(), fetch: fetchRfqStats },
  },
  quotationReview: {
    path: "/inventory/quotation-review",
    url: (params) => {
      const view = csViewOf(params);
      return `/inventory/quotation-review${view !== "all" ? `?status=${view}` : ""}`;
    },
    searchFields: ["csNumber"],
    queryKey: I.quotationReview.lists(),
    moduleName: "quotationReview",
    stats: { key: I.quotationReview.extra("counts"), fetch: quotationReviewService.getCounts },
  },
  po: {
    path: "/inventory/purchase-order",
    url: (view) => `/inventory/purchase-order${PO_VIEWS.find((v) => v.key === view)?.serverParam ? `?${PO_VIEWS.find((v) => v.key === view).serverParam}` : ""}`,
    searchFields: ["poNumber", "remarks"],
    queryKey: I.po.lists(),
    moduleName: "purchaseOrder",
    stats: { key: I.po.stats(), fetch: purchaseOrderService.getStats },
  },
  purchaseReturn: {
    path: "/inventory/purchase-return",
    url: () => `/inventory/purchase-return`,
    searchFields: ["returnNumber", "remarks"],
    queryKey: I.purchaseReturn.lists(),
    moduleName: "purchaseReturn",
    counts: { key: I.purchaseReturn.extra("counts"), fetch: purchaseReturnService.getCounts },
  },
  grn: {
    path: "/inventory/grn",
    url: () => `/inventory/grn`,
    searchFields: ["grnNumber", "remarks"],
    queryKey: I.grn.lists(),
    moduleName: "grn",
    counts: { key: I.grn.extra("counts"), fetch: grnService.getCounts },
  },
  // The same GRN list, narrowed to the QC statuses of the chosen view (ListingLayout preFilters)
  qualityCheck: {
    path: "/inventory/quality-check",
    url: () => `/inventory/grn`,
    searchFields: ["grnNumber", "remarks"],
    queryKey: I.grn.lists(),
    moduleName: "grn",
    counts: { key: I.grn.extra("counts"), fetch: grnService.getCounts },
  },
  issue: {
    path: "/manufacturing/material-issue",
    url: () => `/inventory/material-issue`,
    searchFields: ["issueNumber", "remarks"],
    queryKey: I.issue.lists(),
    moduleName: "materialIssue",
    stats: { key: I.issue.stats(), fetch: materialIssueService.getStats },
    counts: { key: I.issue.extra("counts"), fetch: materialIssueService.getCounts },
  },
  gateEntry: {
    path: "/inventory/gate-entry",
    url: (params) => withStatusParam("gateEntry", `/inventory/gate-entries`, params),
    searchFields: ["gateEntryNumber", "vehicleNumber", "challanNumber"],
    queryKey: I.gateEntry.lists(),
    moduleName: "gateEntry",
    counts: { key: I.gateEntry.extra("counts"), fetch: gateEntryService.getCounts },
  },
  stockTransfer: {
    path: "/inventory/stock-transfer",
    url: (params) => withStatusParam("stockTransfer", `/inventory/stock-transfers`, params),
    searchFields: ["transferNumber"],
    queryKey: I.stockTransfer.lists(),
    moduleName: "stockTransfer",
    counts: { key: I.stockTransfer.extra("counts"), fetch: stockTransferService.getCounts },
  },
  adjustment: {
    path: "/inventory/stock-adjustment",
    url: (params) => withStatusParam("adjustment", `/inventory/adjustments`, params),
    searchFields: ["adjustmentNumber", "reason"],
    queryKey: I.adjustment.lists(),
    moduleName: "stockAdjustment",
    counts: { key: I.adjustment.extra("counts"), fetch: stockAdjustmentService.getCounts },
  },
  debitNote: {
    path: "/inventory/debit-note",
    url: () => `/inventory/debit-note`,
    searchFields: ["debitNoteNumber", "remarks", "settledAgainst"],
    queryKey: I.debitNote.lists(),
    moduleName: "debitNote",
    counts: { key: I.debitNote.extra("counts"), fetch: debitNoteService.getCounts },
  },
};

/**
 * Warm the cache for a list page as it will open: the first page (or the page / search remembered
 * from the last visit) and its KPI stats. Already-fresh data is not asked again. Failures are silent
 * (the page itself reports errors when it opens).
 * @param {QueryClient} queryClient
 * @param {string} key - INVENTORY_LISTS key
 */
export const prefetchInventoryList = (queryClient, key) => {
  const list = INVENTORY_LISTS[key];
  if (!list) return;
  const remembered = recallListSearch(`/admin${list.path}`) || "";
  const urlParams = new URLSearchParams(remembered);
  const state = readListUrlState(urlParams);
  const params = makeListParams({
    url: list.url(urlParams),
    search: state.search,
    searchFields: list.searchFields,
    status: state.status ?? defaultStatusFor(),
    page: state.page ?? 1,
    limit: readStoredLimit(limitStorageKey(`/admin${list.path}`, list.moduleName, list.url(urlParams))),
    sort: state.sort,
    preFilters: {},
    postFilters: filtersToQuery(state.filters),
  });
  queryClient.prefetchQuery({
    queryKey: [...list.queryKey, params],
    queryFn: ({ signal }) => fetchListPage(params, signal),
    staleTime: STALE.list,
    meta: { silent: true },
  });
  [list.stats, list.counts].filter(Boolean).forEach((extra) => {
    queryClient.prefetchQuery({
      queryKey: extra.key,
      queryFn: ({ signal }) => extra.fetch({ signal }),
      staleTime: STALE.list,
      meta: { silent: true },
    });
  });
};
