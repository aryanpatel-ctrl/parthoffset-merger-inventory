/**
 * Query key factory: every cached request has one key, built here, so screens and
 * invalidations always agree on it.
 *
 *   qk.inventory.po.all            ["inventory", "po"]                 everything about POs
 *   qk.inventory.po.lists()        ["inventory", "po", "list"]         every PO list page / filter
 *   qk.inventory.po.list(params)   ["inventory", "po", "list", params]
 *   qk.inventory.po.detail(id)     ["inventory", "po", "detail", id]
 *   qk.inventory.po.stats()        ["inventory", "po", "stats"]        KPI cards
 *   qk.inventory.po.extra("x", a)  ["inventory", "po", "x", a]         anything else about POs
 *
 * Invalidating a shorter key also hits every longer key that starts with it.
 */

const entity = (scope, name) => {
  const all = [scope, name];
  return {
    all,
    lists: () => [...all, "list"],
    list: (params) => [...all, "list", params ?? {}],
    details: () => [...all, "detail"],
    detail: (id) => [...all, "detail", id ? String(id) : null],
    stats: () => [...all, "stats"],
    extra: (kind, ...args) => [...all, kind, ...args],
  };
};

export const qk = {
  inventory: {
    all: ["inventory"],
    mr: entity("inventory", "mr"), // material requisitions (+ the review queue)
    rfq: entity("inventory", "rfq"),
    quotationReview: entity("inventory", "quotationReview"), // Quotation Review (CS) of an RFQ's quotes
    po: entity("inventory", "po"),
    grn: entity("inventory", "grn"),
    purchaseReturn: entity("inventory", "purchaseReturn"),
    debitNote: entity("inventory", "debitNote"),
    issue: entity("inventory", "issue"), // material issues
    adjustment: entity("inventory", "adjustment"), // stock adjustments
    stockTransfer: entity("inventory", "stockTransfer"), // putaway / bin transfer / quarantine release / scrap
    supplierTerms: entity("inventory", "supplierTerms"), // item terms, rate contracts, vendor rating
    gateEntry: entity("inventory", "gateEntry"), // deliveries at the gate
    transaction: entity("inventory", "transaction"),
    stock: entity("inventory", "stock"),
    reorder: entity("inventory", "reorder"), // reorder levels, Low stock, projected stock per item
  },
  /** useDropdownData cache: ["dropdown", requestEndpoint, sortedQueryString] */
  dropdown: {
    all: ["dropdown"],
    endpoint: (endpoint) => ["dropdown", endpoint],
    request: (endpoint, queryString = "") => ["dropdown", endpoint, queryString],
  },
};

export default qk;
