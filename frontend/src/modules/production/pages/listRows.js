/**
 * The ArtWork and Job Sheet lists' slim rows (GET /art-work/rows, /job-sheet-preparation/rows: an ERP list view, the
 * list's columns only, read in one query for the page), in the names the old screens' columns, actions and popups read.
 * The ArtWork and Job Sheet pages, their reports and the Pending views all read them (ListingLayout's listUrl / listRow).
 */

/**
 * A list's address for ListingLayout's listUrl: the page, the search, the column sort and what the page asks
 * (preFilters: status, categoryId, paperTypeId, fromDate, toDate)
 */
export const rowsUrl = (base) => ({ search, sort, page, limit, preFilters: asked = {} }) => {
  const params = new URLSearchParams({ page: String(page), limit: String(limit) });
  if (asked.status) params.set("status", asked.status);
  if (search) params.set("q", search);
  for (const key of ["categoryId", "paperTypeId", "fromDate", "toDate"]) if (asked[key]) params.set(key, asked[key]);
  if (sort) params.set("sort", String(sort).split(",")[0]);
  return `${base}?${params}`;
};

/** A report's date search (its filters: between "from,to", gte, lte) as the rows' fromDate / toDate */
export const datesOfFilters = (filters) => {
  const out = {};
  for (const f of filters || []) {
    const value = String(f?.searchValue || "");
    if (!value) continue;
    if (f.searchType === "between") {
      const [from, to] = value.split(",");
      if (from) out.fromDate = from;
      if (to) out.toDate = to;
    } else if (f.searchType === "gte") out.fromDate = value;
    else if (f.searchType === "lte") out.toDate = value;
  }
  return out;
};

/**
 * An ArtWork row. An internal last entry on an approved ArtWork is its final revision (marked by us, not sent to the
 * client)
 */
export const artworkRow = (r) => {
  const internalFinal = r.latestKind === "internal" && r.status === "approved";
  // Out with the client: sent, and no approval cancellation (link withdrawn, approval reverted) since the last send
  // (TEAM's sendForApproval.status went back to "no" on those)
  const withdrawn = !!r.sentAt && !!r.approvalCancelledAt && new Date(r.approvalCancelledAt) > new Date(r.sentAt);
  return {
    ...r,
    artWorkNo: r.number,
    artWorkNumber: r.artworkNumber || "",
    sobNo: r.sobNumber,
    // Its order's date (midnight UTC: the same day in India, as the documents give it)
    date: r.orderDate ? `${r.orderDate}T00:00:00.000Z` : null,
    totalQuantity: r.quantity,
    artWork: r.artworkKind,
    artWorkStatus: r.status,
    client: { clientName: r.clientName },
    product: { productName: r.productName },
    category: { name: r.categoryName },
    sendForApproval: { status: r.sentAt && !withdrawn ? "yes" : internalFinal || withdrawn ? "no" : "" },
    correctionInformation: { correctionRequire: r.corrections > 0 ? "yes" : "no", markAsFinalRevision: internalFinal },
    // The record status the list's actions read (3: cancelled)
    status: r.status === "cancelled" ? 3 : 1,
  };
};

/** The ArtWork tabs as the rows' status (Deleted: cancelled) */
export const ARTWORK_TAB_STATUS = {
  pending: "pending", approval_pending: "approval_pending", approved: "approved", correction_required: "correction_required", rejected: "rejected", deleted: "cancelled",
};

/** A Job Sheet row */
export const sheetRow = (r) => ({
  ...r,
  jobCardNo: r.number,
  jobSheetStatus: r.status === "complete" ? "complete" : "pending",
  jobCardFlag: r.jobCardFlag === "Done" ? "done" : "pending",
  // The record status the list's actions read (3: cancelled)
  status: r.status === "cancelled" ? 3 : 1,
});

/**
 * A Job Sheet row as the report and the Pending view read it: its ArtWorks and SOBs row by row (artWorkDetails), and
 * its ArtWorks approved of all ("2/3") as the list of ArtWorks the Artwork Status column counts
 */
export const sheetReportRow = (r) => {
  const [ready, total] = String(r.artworkStatus || "0/0").split("/").map((n) => Number(n) || 0);
  return {
    ...sheetRow(r),
    artWorkDetails: (r.artworkNumbers || []).map((n, i) => ({ artWorkNo: n, sobNo: r.sobNumbers?.[i] ?? null })),
    artWork: Array.from({ length: total }, (_, i) => ({ artWorkStatus: i < ready ? "approved" : "pending" })),
  };
};
