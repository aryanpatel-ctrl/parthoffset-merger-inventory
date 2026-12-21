/**
 * Route registry: one entry per admin page (paths are relative to /admin).
 *
 *   path        route pattern (React Router)
 *   component   lazy page (has .preload(), see utils/lazyLoad.jsx)
 *   permission  one permission, or a list (any of them); none = every signed-in user
 *   permissionAll  the listed permissions are ALL needed (create / edit forms: read AND create / update), so a
 *               read-only person gets the 403 page instead of a form with Save enabled
 *   title       readable page name for the breadcrumb / tab title (inventory + manufacturing)
 *   module      { name, path } breadcrumb parent module
 *   parent      the list page a form belongs to (breadcrumb link)
 *   list        INVENTORY_LISTS key: hovering the sidebar link prefetches the list + KPI stats, and
 *               the list remembers its page / search / filters (restored when reopened)
 *   doc         { key: (id) => queryKey, label: (doc) => "PO-0012" } — the breadcrumb shows the
 *               document number once the page has loaded the document into the query cache
 *   docPage     the route is a document page of the UI standard: the breadcrumb ends at the list (the
 *               number is the page's own title) and the browser-tab title still carries the number
 *
 * Used by Admin.Routes (the <Route>s), the sidebar (prefetch on hover) and the breadcrumb (titles).
 */

import { matchPath } from "react-router-dom";
import { qk } from "../api/query/keys";
import * as P from "./utils/lazyLoad.jsx";
import { redirectTo, redirectToDoc, redirectToDocEdit, redirectToNew } from "./navigation/DocRedirects";

const I = qk.inventory;

/** list / create / update routes of a master-style page */
const crud = (base, List, Form, perm) => [
  { path: `/${base}`, component: List, permission: `${perm}_read` },
  { path: `/${base}/create`, component: Form, permission: [`${perm}_read`, `${perm}_create`] },
  { path: `/${base}/update/:id`, component: Form, permission: [`${perm}_read`, `${perm}_update`] },
];

const INVENTORY = { name: "Inventory", path: "/inventory/dashboard" };
// The Stores and Stock sections of the sidebar (inventoryMenu.js): the breadcrumb names the section a page is in
const STORES = { name: "Stores", path: "/inventory/stock-transfer" };
const STOCK = { name: "Stock", path: "/manufacturing/tracking" };
const MANUFACTURING = { name: "Manufacturing", path: "/manufacturing/home" };
const DISPATCH = { name: "Dispatch", path: "/dispatch" };

/**
 * list + create + edit(/view) routes of an inventory document.
 * docPage: the doctype has moved to the document page standard (one URL per document):
 *   <base>/new (create), <base>/:id (view + edit), and the old <base>/create, <base>/edit/:id redirect there.
 *   readPerms: who may open a document (any of them).
 *   editInPlace: the page opens read-only and has its own Edit; <base>/edit/:id (the list's pencil) opens it in edit mode (?edit=1)
 * The static paths come first: matchRoute takes the first match, React Router ranks static above :id anyway.
 */
const inventoryDoc = ({ base, list, title, singular, List, Form, CreateForm, perm, doc, docPage = false, readPerms, editInPlace = false, extra = [], module = INVENTORY }) => docPage ? [
  { path: base, component: List, permission: `${perm}_read`, title, module, list },
  // CreateForm: a doctype may keep its classic create form on <base>/new while existing documents use the document page
  { path: `${base}/new`, component: CreateForm || Form, permission: [`${perm}_read`, `${perm}_create`], permissionAll: true, title: `New ${singular}`, module, parent: base, docPage: !CreateForm },
  { path: `${base}/create`, component: redirectToNew(base), title: `New ${singular}`, module, parent: base },
  { path: `${base}/edit/:id`, component: editInPlace ? redirectToDocEdit(base) : redirectToDoc(base), title: singular, module, parent: base },
  ...extra.map((route) => ({ module, parent: base, doc, ...route })),
  { path: `${base}/:id`, component: Form, permission: readPerms || `${perm}_read`, title: singular, module, parent: base, doc, docPage: true },
] : [
  { path: base, component: List, permission: `${perm}_read`, title, module, list },
  { path: `${base}/create`, component: Form, permission: [`${perm}_read`, `${perm}_create`], permissionAll: true, title: `New ${singular}`, module, parent: base },
  { path: `${base}/edit/:id`, component: Form, permission: [`${perm}_read`, `${perm}_update`], permissionAll: true, title: singular, module, parent: base, doc },
  ...extra.map((route) => ({ module, parent: base, doc, ...route })),
];

/**
 * A doctype on the document page standard whose classic form still creates (<base>/new) and edits drafts
 * (<base>/edit/:id): the list, the form, the old <base>/create redirect, extra routes, then the page at <base>/:id.
 */
const inventoryDocWithForm = ({ base, list, title, singular, List, Form, Doc, perm, doc, extra = [], module = INVENTORY }) => [
  { path: base, component: List, permission: `${perm}_read`, title, module, list },
  { path: `${base}/new`, component: Form, permission: [`${perm}_read`, `${perm}_create`], permissionAll: true, title: `New ${singular}`, module, parent: base },
  { path: `${base}/create`, component: redirectToNew(base), title: `New ${singular}`, module, parent: base },
  { path: `${base}/edit/:id`, component: Form, permission: [`${perm}_read`, `${perm}_update`], permissionAll: true, title: `Edit ${singular}`, module, parent: base, doc },
  ...extra.map((route) => ({ module, parent: base, doc, ...route })),
  { path: `${base}/:id`, component: Doc, permission: `${perm}_read`, title: singular, module, parent: base, doc, docPage: true },
];

const docOf = (entity, field) => ({ key: (id) => entity.detail(id), label: (d) => d?.[field] });
const MR_DOC = { key: (id) => I.mr.detail(id), label: (d) => d?.requisitionNo || d?.mrNumber };

export const ROUTES = [
  { path: "/dashboard", component: P.Dashboard, permission: "dashboard_read", title: "Dashboard" },
  { path: "/profile", component: P.Profile },

  ...crud("permission", P.Permission, P.PermissionUpdateForm, "permission"),
  ...crud("role", P.Role, P.RoleUpdateForm, "role"),
  ...crud("user", P.User, P.UserUpdateForm, "user"),
  ...crud("department", P.Department, P.DepartmentUpdateForm, "department"),
  ...crud("designation", P.Designation, P.DesignationUpdateForm, "designation"),
  // A vendor is a supplier of tooling (one master): the server gives its rights as vendor_*, so either spelling opens the page
  { path: "/supplier", component: P.Supplier, permission: ["supplier_read", "vendor_read"] },
  // Owner 2026-12-03: the job workers a step goes Outward to
  // One Supplier screen (owner 2026-12-13): the old Job Workers and Vendor addresses open its tab
  { path: "/job-workers", component: redirectTo("/supplier?role=job_work"), permission: ["supplier_read", "vendor_read"] },
  { path: "/supplier/create", component: P.SupplierUpdateForm, permission: ["supplier_read", "vendor_read", "supplier_create", "vendor_create"] },
  { path: "/supplier/update/:id", component: P.SupplierUpdateForm, permission: ["supplier_read", "vendor_read", "supplier_update", "vendor_update"] },
  { path: "/vendor", component: redirectTo("/supplier?role=tooling"), permission: ["vendor_read", "supplier_read"] },
  { path: "/vendor/create", component: redirectTo("/supplier/create?role=tooling"), permission: ["vendor_read", "supplier_read", "vendor_create", "supplier_create"] },
  { path: "/vendor/update/:id", component: redirectToDoc("/supplier/update"), permission: ["vendor_read", "supplier_read", "vendor_update", "supplier_update"] },
  ...crud("client", P.Client, P.ClientUpdateForm, "client"),
  ...crud("machine", P.Machine, P.MachineUpdateForm, "machine"),
  { path: "/process-master", component: P.ProcessMaster, permission: "machine_read", title: "Process Master" },
  { path: "/machine-types", component: P.MachineTypes, permission: "machineType_read", title: "Workstation Types" },
  { path: "/holiday-lists", component: P.HolidayLists, permission: "holidayList_read", title: "Holiday List" },
  // ERPNext's Stock Entry Type (package P4)
  { path: "/stock-entry-types", component: P.StockEntryTypes, permission: "stockEntryType_read", title: "Stock Entry Types" },
  // Owner 2026-11-21: what the order's Process Selection offers, kind by kind
  { path: "/process-options", component: P.ProcessOptions, permission: ["lamination_read", "coating_read", "binding_read", "pesting_read", "emboss_type_read", "foil_type_read", "box_style_read", "nvz_read", "label_type_read", "prepress_check_read"], title: "Process Options" },
  // Owner 2026-12-12: the coating and lamination film masters of the owner's document (a job's coating and film Kg)
  { path: "/coating-lamination", component: P.CoatingLamination, permission: ["coating_read", "lamination_read"], title: "Coating & Lamination" },
  { path: "/master-data-check", component: P.MasterDataCheck, permission: ["paper_read", "machine_read"], title: "Master Data Check" },

  { path: "/customer-pos", component: P.CustomerPos, permission: ["orderreceivedreport_read", "orderReceived_read"], title: "Customer POs" },
  { path: "/order-received", component: P.OrderReceived, permission: ["orderreceivedreport_read", "orderReceived_read"] },
  { path: "/order-received/create", component: P.OrderReceivedForm, permission: ["orderreceivedreport_read", "orderReceived_read", "orderreceivedreport_create", "orderReceived_create"] },
  // The order to read (its display page); Edit opens its form
  { path: "/order-received/view/:id", component: P.OrderDoc, permission: ["orderreceivedreport_read", "orderReceived_read"], title: "Order" },
  { path: "/order-received/update/:id", component: P.OrderReceivedForm, permission: ["orderreceivedreport_read", "orderReceived_read", "orderreceivedreport_update", "orderReceived_update"] },

  ...crud("product", P.Product, P.ProductUpdateForm, "product"),
  ...crud("paper", P.Paper, P.PaperUpdateForm, "paper"),
  ...crud("ink-and-chemical", P.InkAndChemical, P.InkAndChemicalUpdateForm, "inkAndChemical"),
  ...crud("offset-die", P.OffsetDie, P.OffsetDieUpdateForm, "offsetDie"),
  ...crud("emboss-block", P.EmbossBlock, P.EmbossBlockUpdateForm, "embossBlock"),
  ...crud("foils-block", P.FoilsBlock, P.FoilsBlockUpdateForm, "foilsBlock"),
  ...crud("sales-order-booking", P.SalesOrderBooking, P.SalesOrderBookingUpdateForm, "salesOrderBooking"),
  ...crud("art-work", P.ArtWork, P.ArtWorkUpdateForm, "artWork"),
  ...crud("job-sheet-preparation", P.JobSheetPreparation, P.JobSheetPreparationUpdateForm, "jobSheetPreparation"),
  ...crud("emboss", P.Emboss, P.EmbossUpdateForm, "emboss"),
  ...crud("foils", P.Foils, P.FoilsForm, "foils"),
  ...crud("die-drawing", P.DieDrawing, P.DieDrawingForm, "dieDrawing"),
  ...crud("printing-plate", P.PrintingPlate, P.PrintingPlateForm, "printingPlate"),
  ...crud("coating-plate", P.CoatingPlate, P.CoatingPlateForm, "coatingPlate"),
  // Job Card Scheduling became Production Planning (owner 2026-11-19): its list opens there; the Job Card form stays
  { path: "/job-card-generate", component: redirectTo("/manufacturing/production-planning"), permission: "jobcardgenerate_read" },
  { path: "/job-card-generate/create", component: P.JobCardGenerateForm, permission: ["jobcardgenerate_read", "jobcardgenerate_create"] },
  // The Job Card page merged into Production Planning (owner 2026-11-23): its old address opens the plan; its print stays
  { path: "/job-card-generate/update/:id", component: redirectToDoc("/manufacturing/production-planning/edit"), permission: ["jobcardgenerate_read", "jobcardgenerate_update"] },
  { path: "/job-card-generate/print/:id", component: P.JobCardPrint, permission: "jobcardgenerate_read" },

  { path: "/audit-logs", component: P.AuditLogs, permission: "deletelogs_read" },
  { path: "/process-inks", component: P.ProcessInks, permission: "inventorySettings_read", title: "Process Inks" },
  { path: "/system-settings", component: P.SystemSettings, permission: "inventorySettings_read", title: "System Settings" },
  // Each document's number pattern (owner 2026-11-17: SAP number ranges, ERPNext Naming Series)
  { path: "/number-series", component: P.NumberSeries, permission: "inventorySettings_read", title: "Number Series" },
  { path: "/planning-policy", component: P.PlanningPolicy, permission: "inventoryStock_read", title: "Planning Policy" },
  { path: "/storage-policy", component: P.StoragePolicy, permission: "inventoryStock_read", title: "Storage Policy" },
  { path: "/other-materials", component: P.OtherMaterials, permission: ["paper_read", "inkAndChemical_read"], title: "Other Materials" },
  // Master › Units (ERPNext: UOM): the units every unit box offers
  { path: "/units", component: P.Units, permission: "unit_read", title: "Units" },
  // Master › Unit Conversions (ERPNext: UOM Conversion Factor): for an item with no conversion of its own
  { path: "/unit-conversions", component: P.UnitConversions, permission: "unit_read", title: "Unit Conversions" },
  // The item master's own masters (report 2026-12-01): a paper's quality and mill, HSN codes, the item group tree
  // Item Attribute (ERPNext): a paper's quality, mill, GSM and size are its built-in four; Item Templates and their variants
  { path: "/item-attributes", component: P.ItemAttributes, permission: "itemAttribute_read", title: "Item Attribute" },
  { path: "/item-templates", component: P.ItemTemplates, permission: "paper_read", title: "Item Templates" },
  { path: "/item-templates/:id", component: P.ItemTemplateDoc, permission: "paper_read", title: "Item Template", parent: "/item-templates", docPage: true },
  { path: "/hsn-codes", component: P.HsnCodes, permission: "hsn_read", title: "GST HSN Code" },
  { path: "/item-tax-templates", component: P.ItemTaxTemplates, permission: "itemTaxTemplate_read", title: "Item Tax Template" },
  { path: "/price-lists", component: P.PriceLists, permission: "priceList_read", title: "Price List" },
  { path: "/item-prices", component: P.ItemPrices, permission: "itemPrice_read", title: "Item Price" },
  { path: "/payment-terms", component: P.PaymentTerms, permission: "paymentTerm_read", title: "Payment Term" },
  { path: "/payment-terms-templates", component: P.PaymentTermsTemplates, permission: "paymentTermsTemplate_read", title: "Payment Terms Template" },
  { path: "/item-groups", component: P.ItemGroups, permission: "itemGroup_read", title: "Item Group" },
  { path: "/organisation", component: P.Organisation, permission: "inventoryLocation_read", title: "Organisation" },
  { path: "/shifts", component: P.Shifts, permission: "shift_read", title: "Shifts" },
  { path: "/reasons", component: P.Reasons, permission: "reason_read", title: "Reasons" },
  // Process types of the factory's own (owner 2026-11-17): with the routings, their rights
  // One Process Master (owner 2026-11-19): Process Types and Operation Standards are its sections now
  { path: "/process-types", component: redirectTo("/process-master"), permission: "machine_read", title: "Process Master" },
  { path: "/floor-people", component: P.FloorPeople, permission: "floorPerson_read", title: "Employees" },
  // The Tool master (owner 2026-11-19): plates, dies and blocks in one list, with the machines' rights
  { path: "/tools", component: P.Tools, permission: "machine_read", title: "Tools" },
  { path: "/operation-standards", component: redirectTo("/process-master"), permission: "machine_read", title: "Process Master" },
  { path: "/approval-rules", component: P.ApprovalRules, permission: "workflow_manage", title: "Approval Rules" },
  { path: "/routings", component: P.Routings, permission: "routing_read", title: "Process Route" },
  // Pending lists of the order and process documents: whoever reads one of them (each list's server still checks its own)
  {
    path: "/pending/:type",
    component: P.PendingListing,
    permission: [
      "orderReceived_read", "orderreceivedreport_read", "salesOrderBooking_read", "artWork_read", "jobSheetPreparation_read",
      "jobcardgenerate_read", "foils_read", "emboss_read", "dieDrawing_read", "printingPlate_read", "coatingPlate_read",
    ],
  },

  // Reports
  { path: "/orderReceivedreport", component: P.OrderReceivedreport, permission: "orderreceivedreport_read" },
  { path: "/salesorderbookingreport", component: P.SalesOrderBookingreport, permission: "salesOrderBookingReport_read" },
  { path: "/artworkreport", component: P.ArtWorkreport, permission: "artWorkReport_read" },
  { path: "/jobSheetpreparationreport", component: P.JobSheetPreparationreport, permission: "jobSheetPreparationReport_read" },
  { path: "/foilsreport", component: P.Foilsreport, permission: "foilsReport_read" },
  { path: "/embossreport", component: P.Embossreport, permission: "embossReport_read" },
  { path: "/diedrawingreport", component: P.DieDrawingreport, permission: "dieDrawingReport_read" },
  { path: "/printingplatereport", component: P.PrintingPlatereport, permission: "printingPlateReport_read" },
  { path: "/coatingplatereport", component: P.CoatingPlatereport, permission: "coatingPlateReport_read" },
  { path: "/pendingqtyreport", component: P.PendingQtyreport, permission: "pendingQtyReportUpdated_read" },

  // ---------------- Inventory ----------------
  { path: "/inventory/dashboard", component: P.InventoryDashboard, permission: "inventoryDashboard_read", title: "Inventory Dashboard", module: INVENTORY },

  ...inventoryDoc({
    base: "/inventory/material-requisition", list: "mr", title: "Material Requisition (MR)", singular: "Material Requisition",
    List: P.MaterialRequisition, Form: P.MaterialRequisitionDoc, perm: "materialRequisition", doc: MR_DOC,
    // New MR keeps the classic create form (user decision 2026-10-16); after saving it opens the document page
    CreateForm: P.MaterialRequisitionForm,
    // Document page; approvers open MRs too (the API allows read or approve)
    docPage: true, readPerms: ["materialRequisition_read", "materialRequisition_approve"],
    // Read-only first with its own Edit: the list's pencil opens the MR in edit mode
    editInPlace: true,
  }),

  // Approver queue for Material Requisitions; a row opens the MR in review mode (/inventory/review/:id), the only
  // place where an MR waiting for approval is approved or rejected
  { path: "/inventory/review", component: P.MaterialReview, permission: "materialRequisition_approve", title: "Review", module: INVENTORY, list: "review" },
  // The Review list's pencil: the MR in review mode, straight in edit mode (?edit=1)
  { path: "/inventory/review/edit/:id", component: redirectToDocEdit("/inventory/review"), permission: "materialRequisition_approve", title: "Review", module: INVENTORY, parent: "/inventory/review" },
  { path: "/inventory/review/:id", component: P.MaterialReviewDetail, permission: "materialRequisition_approve", title: "Review", module: INVENTORY, parent: "/inventory/review", doc: MR_DOC },

  ...inventoryDocWithForm({
    base: "/inventory/vendor-rfq", list: "rfq", title: "Vendor RFQs", singular: "Vendor RFQ",
    List: P.VendorRFQPage, Form: P.VendorRFQForm, Doc: P.VendorRFQDoc, perm: "vendorRFQ", doc: docOf(I.rfq, "rfqNumber"),
    // Quotes, comparison, selection and Create PO live on the RFQ page: the old Compare / Quotes URLs open it
    extra: [
      { path: "/inventory/vendor-rfq/compare/:id", component: redirectToDoc("/inventory/vendor-rfq"), title: "Vendor RFQ" },
      { path: "/inventory/vendor-rfq/quotes/:id", component: redirectToDoc("/inventory/vendor-rfq"), title: "Vendor RFQ" },
    ],
  }),

  // Quotation Review (Comparative Statement): the buyer sends an RFQ's quotes from its Compare step; the reviewer
  // selects the supplier (single / split) and sends for PO here. Seeing needs quotationReview_read, acting _approve
  { path: "/inventory/quotation-review", component: P.QuotationReview, permission: ["quotationReview_read", "quotationReview_approve"], title: "Quotation Review", module: INVENTORY, list: "quotationReview" },
  { path: "/inventory/quotation-review/:id", component: P.QuotationReviewDoc, permission: ["quotationReview_read", "quotationReview_approve"], title: "Quotation Review", module: INVENTORY, parent: "/inventory/quotation-review", doc: { key: (id) => I.quotationReview.detail(id), label: (d) => d?.cs?.csNumber }, docPage: true },

  // Purchase Order: document page for every PO (/:id); the classic form still creates (/new) and edits lines (/edit/:id)
  { path: "/inventory/purchase-order", component: P.PurchaseOrderPage, permission: "purchaseOrder_read", title: "Purchase Orders", module: INVENTORY, list: "po" },
  { path: "/inventory/purchase-order/new", component: P.PurchaseOrderForm, permission: ["purchaseOrder_read", "purchaseOrder_create"], permissionAll: true, title: "New Purchase Order", module: INVENTORY, parent: "/inventory/purchase-order" },
  { path: "/inventory/purchase-order/create", component: redirectToNew("/inventory/purchase-order"), title: "New Purchase Order", module: INVENTORY, parent: "/inventory/purchase-order" },
  // A PO is viewed and edited on its document page: the old edit link (list pencil, Amend) opens it in edit mode
  { path: "/inventory/purchase-order/edit/:id", component: redirectToDocEdit("/inventory/purchase-order"), title: "Purchase Order", module: INVENTORY, parent: "/inventory/purchase-order" },
  // Create PO on the RFQ list (user decision 2026-10-25): the draft shown unsaved (?mr=&itemType=), created on Confirm
  { path: "/inventory/purchase-order/new-from-mr", component: P.PurchaseOrderPreview, permission: "purchaseOrder_create", title: "New draft PO", module: INVENTORY, parent: "/inventory/purchase-order" },
  { path: "/inventory/purchase-order/:id", component: P.PurchaseOrderDoc, permission: "purchaseOrder_read", title: "Purchase Order", module: INVENTORY, parent: "/inventory/purchase-order", doc: { key: (id) => I.po.detail(id), label: (d) => (d ? d.poNumber || "Draft PO" : undefined) }, docPage: true },

  // Quality Check: the GRNs sent for inspection (the GRN page records the receipt and sends it here); a row opens
  // the GRN's QC page, where it is inspected, skipped / reset and posted to stock. Same GRN permissions as before
  { path: "/inventory/quality-check", component: P.QualityCheck, permission: "grn_read", title: "Quality Check", module: INVENTORY, list: "qualityCheck" },
  { path: "/inventory/quality-check/:id", component: P.QualityCheckDoc, permission: "grn_read", title: "Quality Check", module: INVENTORY, parent: "/inventory/quality-check", doc: docOf(I.grn, "grnNumber"), docPage: true },

  ...inventoryDocWithForm({
    base: "/inventory/grn", list: "grn", title: "Goods Receipt Notes", singular: "Goods Receipt Note",
    List: P.GoodsReceiptNote, Form: P.GoodsReceiptNoteForm, Doc: P.GoodsReceiptNoteDoc, perm: "grn", doc: docOf(I.grn, "grnNumber"),
  }),

  ...inventoryDocWithForm({
    // Owner 2026-11-17: Material Issue left Stores; it is Manufacturing's 2 Issue Material (every issue, a job's or not)
    base: "/inventory/material-issue", list: "issue", title: "Issue Material", singular: "Material Issue",
    List: P.IssueMaterial, Form: P.MaterialIssueForm, Doc: P.MaterialIssueDoc, perm: "materialIssue", doc: docOf(I.issue, "issueNumber"), module: MANUFACTURING,
    extra: [
      { path: "/inventory/material-issue/return/:id", component: P.MaterialIssueForm, permission: ["materialIssue_read", "materialIssue_update"], permissionAll: true, title: "Return Material" },
    ],
  }),

  // One item's page (Stock Balance row): lots, reservations, coming in, movements, activity. The old per-lot
  // address opens it with that lot highlighted
  { path: "/inventory/stock/item/:itemType/:ref", component: P.StockItemPage, permission: "inventoryStock_read", title: "Stock Item", module: STOCK, parent: "/manufacturing/tracking", docPage: true },
  // Batch trace: a batch both ways (came from / went to / now), the search, backward from a job (read only)
  { path: "/inventory/batch-trace", component: P.BatchTracePage, permission: "inventoryStock_read", title: "Batch Trace", module: STOCK },
  { path: "/inventory/quality-hold", component: P.QualityHolds, permission: "inventoryStock_read", title: "Quality Holds", module: STOCK },
  { path: "/inventory/quality-hold/:id", component: P.QualityHoldDoc, permission: "inventoryStock_read", title: "Quality Hold", module: STOCK, parent: "/inventory/quality-hold", docPage: true },
  { path: "/inventory/stock/view/:id", component: P.StockLotRedirect, permission: "inventoryStock_read", title: "Stock Item", module: STOCK, parent: "/manufacturing/tracking" },

  // One ledger entry's page (read-only): balances before / after, lot, document, the reversal pair
  // Stock rows against the stock ledger (Rebuild needs inventoryStock_adjust, checked on the page)
  { path: "/inventory/stock-reconcile", component: P.StockReconcile, permission: "inventoryStock_read", title: "Ledger Check", module: STOCK },

  ...inventoryDocWithForm({
    // ERPNext's Stock Reconciliation (package P4: it was the stock adjustment; the screen keeps its look)
    base: "/inventory/stock-adjustment", list: "adjustment", title: "Stock Reconciliations", singular: "Stock Reconciliation",
    List: P.StockAdjustment, Form: P.StockAdjustmentForm, Doc: P.StockAdjustmentDoc, perm: "stockAdjustment", doc: docOf(I.adjustment, "adjustmentNumber"), module: STORES,
  }),
  // ERPNext's Stock Entry (package P4): Material Receipt, Material Issue, Repack; its page in the ERPNext look
  { path: "/inventory/stock-entry", component: P.StockEntry, permission: "stockEntry_read", title: "Stock Entry", module: STORES },
  { path: "/inventory/stock-entry/new", component: P.StockEntryDoc, permission: ["stockEntry_read", "stockEntry_create"], permissionAll: true, title: "New Stock Entry", module: STORES, parent: "/inventory/stock-entry", docPage: true },
  { path: "/inventory/stock-entry/:id", component: P.StockEntryDoc, permission: "stockEntry_read", title: "Stock Entry", module: STORES, parent: "/inventory/stock-entry", docPage: true },

  // Stock transfers (#58): putaway, bin transfer, release from quarantine, scrap; and the quarantine view (#48)
  ...inventoryDoc({
    base: "/inventory/stock-transfer", list: "stockTransfer", title: "Stock Transfers", singular: "Stock Transfer",
    List: P.StockTransfer, Form: P.StockTransferForm, perm: "stockTransfer", doc: docOf(I.stockTransfer, "transferNumber"), module: STORES,
  }),
  { path: "/inventory/quarantine", component: P.Quarantine, permission: "inventoryStock_read", title: "Quarantine", module: STOCK },
  // What jobs need against stock and supply, and what to do about it: MRP, its proposals and the Purchase Requisitions
  // Stock aging report (lot age buckets, locked value, expiry / re-test flags): the reports permission, like the API
  { path: "/inventory/stock-aging", component: P.StockAging, permission: "inventoryReport_read", title: "Stock Aging", module: STOCK },

  { path: "/inventory/supplier-terms", component: P.SupplierTerms, permission: "purchaseOrder_read", title: "Supplier Terms", module: INVENTORY },

  // Deliveries at the gate (#29), unordered deliveries (#34)
  ...inventoryDoc({
    base: "/inventory/gate-entry", list: "gateEntry", title: "Gate Entries", singular: "Gate Entry",
    List: P.GateEntry, Form: P.GateEntryForm, perm: "grn", doc: docOf(I.gateEntry, "gateEntryNumber"),
  }),

  // Purchase returns are created by the GRN quality check: one document page (read + the actions)
  { path: "/inventory/purchase-return", component: P.PurchaseReturn, permission: "purchaseReturn_read", title: "Purchase Returns", module: INVENTORY, list: "purchaseReturn" },
  { path: "/inventory/purchase-return/edit/:id", component: redirectToDoc("/inventory/purchase-return"), title: "Purchase Return", module: INVENTORY, parent: "/inventory/purchase-return" },
  { path: "/inventory/purchase-return/view/:id", component: redirectToDoc("/inventory/purchase-return"), title: "Purchase Return", module: INVENTORY, parent: "/inventory/purchase-return" },
  {
    path: "/inventory/purchase-return/:id", component: P.PurchaseReturnDoc, permission: "purchaseReturn_read",
    title: "Purchase Return", module: INVENTORY, parent: "/inventory/purchase-return", docPage: true,
    doc: { key: (id) => I.purchaseReturn.extra("full", id), label: (d) => d?.returnNumber || d?.purchaseReturn?.returnNumber },
  },

  // Debit notes are raised from a purchase return; a draft is edited on the classic form, everything else on the page
  { path: "/inventory/debit-note", component: P.DebitNote, permission: "debitNote_read", title: "Debit Notes", module: INVENTORY, list: "debitNote" },
  // Old edit links: the debit note page holds every action (remarks: "Edit remarks…")
  { path: "/inventory/debit-note/edit/:id", component: redirectToDoc("/inventory/debit-note"), title: "Debit Note", module: INVENTORY, parent: "/inventory/debit-note" },
  { path: "/inventory/debit-note/view/:id", component: redirectToDoc("/inventory/debit-note"), title: "Debit Note", module: INVENTORY, parent: "/inventory/debit-note" },
  { path: "/inventory/debit-note/:id", component: P.DebitNoteDoc, permission: "debitNote_read", title: "Debit Note", module: INVENTORY, parent: "/inventory/debit-note", doc: docOf(I.debitNote, "debitNoteNumber"), docPage: true },

  // ---------------- Manufacturing: rebuilt on the ERPNext flow (backend/docs/manufacturing-erp-flow.md) ----------------
  { path: "/manufacturing/home", component: P.ManufacturingHome, permission: "jobcardgenerate_read", title: "Manufacturing Home", module: MANUFACTURING },
  // Production Planning (owner 2026-11-19: Job Card Scheduling's place): the list, each job's plan (View reads, Edit plans)
  { path: "/manufacturing/production-planning", component: P.ProductionPlanning, permission: "jobcardgenerate_read", title: "Production Planning", module: MANUFACTURING },
  { path: "/manufacturing/production-planning/edit/:id", component: P.ProductionPlanDoc, permission: ["jobcardgenerate_read", "jobcardgenerate_update"], permissionAll: true, title: "Production Plan", module: MANUFACTURING, parent: "/manufacturing/production-planning", docPage: true },
  { path: "/manufacturing/production-planning/:id", component: P.ProductionPlanDoc, permission: "jobcardgenerate_read", title: "Production Plan", module: MANUFACTURING, parent: "/manufacturing/production-planning", docPage: true },
  { path: "/manufacturing/issue-material", component: redirectTo("/inventory/material-issue"), permission: "materialIssue_read", title: "Issue Material", module: MANUFACTURING },
  { path: "/manufacturing/leftovers", component: P.Leftovers, permission: "jobcardgenerate_read", title: "Components to Return", module: MANUFACTURING },
  { path: "/manufacturing/receipts", component: P.ProductionReceipts, permission: "jobcardgenerate_read", title: "Production Receipts", module: MANUFACTURING },
  // 4 Shop Floor (owner 2026-11-21): the jobs on the floor after Issue Material; a job's page has its operations, each opening its machine console
  { path: "/manufacturing/shop-floor", component: P.ShopFloor, permission: "jobcardgenerate_read", title: "Shop Floor", module: MANUFACTURING },
  { path: "/manufacturing/shop-floor/:id", component: P.ShopFloorJob, permission: "jobcardgenerate_read", title: "Shop Floor", module: MANUFACTURING, parent: "/manufacturing/shop-floor", docPage: true },
  // The machines' screens: off the menu for now (owner 2026-11-21), their addresses kept
  { path: "/manufacturing/machines", component: P.MachineScreens, permission: "jobcardgenerate_read", title: "Plant Floor", module: MANUFACTURING },
  { path: "/manufacturing/jobs", component: P.ProductionJobs, permission: "jobcardgenerate_read", title: "Work Orders", module: MANUFACTURING },
  { path: "/manufacturing/jobs/edit/:id", component: P.ProductionJobDoc, permission: ["jobcardgenerate_read", "jobcardgenerate_update"], permissionAll: true, title: "Work Order", module: MANUFACTURING, parent: "/manufacturing/jobs", docPage: true },
  { path: "/manufacturing/jobs/:id/pick-list", component: P.PickList, permission: "jobcardgenerate_read", title: "Pick List", module: MANUFACTURING, parent: "/manufacturing/jobs" },
  { path: "/manufacturing/jobs/:id", component: P.ProductionJobDoc, permission: "jobcardgenerate_read", title: "Work Order", module: MANUFACTURING, parent: "/manufacturing/jobs", docPage: true },
  { path: "/manufacturing/quality", component: P.FgQualityChecks, permission: "jobcardgenerate_read", title: "FG Quality Checks", module: MANUFACTURING },
  { path: "/manufacturing/quality/edit/:id", component: P.FgQualityCheckDoc, permission: ["jobcardgenerate_read", "jobcardgenerate_update"], permissionAll: true, title: "FG Quality Check", module: MANUFACTURING, parent: "/manufacturing/quality", docPage: true },
  { path: "/manufacturing/quality/:id", component: P.FgQualityCheckDoc, permission: "jobcardgenerate_read", title: "FG Quality Check", module: MANUFACTURING, parent: "/manufacturing/quality", docPage: true },
  { path: "/manufacturing/downtime", component: P.DowntimeEntries, permission: "jobcardgenerate_read", title: "Downtime Entries", module: MANUFACTURING },
  { path: "/manufacturing/downtime/edit/:id", component: P.DowntimeEntryDoc, permission: ["jobcardgenerate_read", "jobcardgenerate_update"], permissionAll: true, title: "Downtime Entry", module: MANUFACTURING, parent: "/manufacturing/downtime", docPage: true },
  { path: "/manufacturing/downtime/:id", component: P.DowntimeEntryDoc, permission: "jobcardgenerate_read", title: "Downtime Entry", module: MANUFACTURING, parent: "/manufacturing/downtime", docPage: true },
  { path: "/manufacturing/downtime-analysis", component: P.DowntimeAnalysis, permission: "jobcardgenerate_read", title: "Downtime Analysis", module: MANUFACTURING },
  // Packing Slips (ERPNext: Packing Slip, owner 2026-12-02): made from a dispatch, read with dispatch_read, changed with dispatch_create
  { path: "/dispatch/packing-slip", component: P.PackingSlips, permission: "dispatch_read", title: "Packing Slips", module: DISPATCH },
  { path: "/dispatch/packing-slip/edit/:id", component: P.PackingSlipDoc, permission: ["dispatch_read", "dispatch_create"], permissionAll: true, title: "Packing Slip", module: DISPATCH, parent: "/dispatch/packing-slip", docPage: true },
  // Delivery Trips (ERPNext: Delivery Trip, owner 2026-12-02) and their Vehicles and Drivers (Master)
  { path: "/dispatch/delivery-trip", component: P.DeliveryTrips, permission: "dispatch_read", title: "Delivery Trips", module: DISPATCH },
  { path: "/dispatch/delivery-trip/new", component: P.DeliveryTripDoc, permission: ["dispatch_read", "dispatch_create"], permissionAll: true, title: "New Delivery Trip", module: DISPATCH, parent: "/dispatch/delivery-trip", docPage: true },
  { path: "/dispatch/delivery-trip/edit/:id", component: P.DeliveryTripDoc, permission: ["dispatch_read", "dispatch_create"], permissionAll: true, title: "Delivery Trip", module: DISPATCH, parent: "/dispatch/delivery-trip", docPage: true },
  { path: "/dispatch/delivery-trip/:id", component: P.DeliveryTripDoc, permission: "dispatch_read", title: "Delivery Trip", module: DISPATCH, parent: "/dispatch/delivery-trip", docPage: true },
  // Shipments (ERPNext: Shipment, owner 2026-12-02)
  { path: "/dispatch/shipment", component: P.Shipments, permission: "dispatch_read", title: "Shipments", module: DISPATCH },
  { path: "/dispatch/shipment/new", component: P.ShipmentDoc, permission: ["dispatch_read", "dispatch_create"], permissionAll: true, title: "New Shipment", module: DISPATCH, parent: "/dispatch/shipment", docPage: true },
  { path: "/dispatch/shipment/edit/:id", component: P.ShipmentDoc, permission: ["dispatch_read", "dispatch_create"], permissionAll: true, title: "Shipment", module: DISPATCH, parent: "/dispatch/shipment", docPage: true },
  { path: "/dispatch/shipment/:id", component: P.ShipmentDoc, permission: "dispatch_read", title: "Shipment", module: DISPATCH, parent: "/dispatch/shipment", docPage: true },
  // Certificate of Analysis (the old team's screen, 2026-12-21): its own rights (coa_*), checked by the server too
  { path: "/certificate-of-analysis", component: P.CertificateOfAnalysis, permission: "coa_read", title: "Certificate of Analysis", module: DISPATCH },
  { path: "/vehicles", component: P.Vehicles, permission: "dispatch_read", title: "Vehicle" },
  { path: "/drivers", component: P.Drivers, permission: "dispatch_read", title: "Driver" },
  { path: "/dispatch/packing-slip/:id", component: P.PackingSlipDoc, permission: "dispatch_read", title: "Packing Slip", module: DISPATCH, parent: "/dispatch/packing-slip", docPage: true },
  // Subcontracting as ERPNext (owner 2026-12-02, no BOM): its orders and receipts; Send to Subcontractor is the Job Work Challan
  { path: "/manufacturing/subcontracting-order", component: P.SubcontractingOrders, permission: "jobcardgenerate_read", title: "Subcontracting Orders", module: MANUFACTURING },
  { path: "/manufacturing/subcontracting-order/edit/:id", component: P.SubcontractingOrderDoc, permission: ["jobcardgenerate_read", "jobcardgenerate_update"], permissionAll: true, title: "Subcontracting Order", module: MANUFACTURING, parent: "/manufacturing/subcontracting-order", docPage: true },
  { path: "/manufacturing/subcontracting-order/:id", component: P.SubcontractingOrderDoc, permission: "jobcardgenerate_read", title: "Subcontracting Order", module: MANUFACTURING, parent: "/manufacturing/subcontracting-order", docPage: true },
  { path: "/manufacturing/job-work-qc", component: P.JobWorkQcList, permission: "jobcardgenerate_read", title: "Job Work QC", module: MANUFACTURING },
  { path: "/manufacturing/rejection-note", component: P.RejectionNotes, permission: "jobcardgenerate_read", title: "Rejection Notes", module: MANUFACTURING },
  { path: "/manufacturing/rejection-note/edit/:id", component: P.RejectionNoteDoc, permission: ["jobcardgenerate_read", "jobcardgenerate_update"], permissionAll: true, title: "Rejection Note", module: MANUFACTURING, parent: "/manufacturing/rejection-note", docPage: true },
  { path: "/manufacturing/rejection-note/:id", component: P.RejectionNoteDoc, permission: "jobcardgenerate_read", title: "Rejection Note", module: MANUFACTURING, parent: "/manufacturing/rejection-note", docPage: true },
  // Owner 2026-12-14 (the final flow): Production → QC (IPQC Requests) → Transfer (WIP Transfers)
  { path: "/manufacturing/ipqc-requests", component: P.IpqcRequests, permission: "jobcardgenerate_read", title: "IPQC Requests", module: MANUFACTURING },
  { path: "/manufacturing/wip-transfers", component: P.WipTransfers, permission: "jobcardgenerate_read", title: "WIP Transfers", module: MANUFACTURING },
  { path: "/manufacturing/wip-transfers/edit/:id", component: P.WipTransferDoc, permission: ["jobcardgenerate_read", "jobcardgenerate_update"], permissionAll: true, title: "WIP Transfer", module: MANUFACTURING, parent: "/manufacturing/wip-transfers", docPage: true },
  { path: "/manufacturing/wip-transfers/:id", component: P.WipTransferDoc, permission: "jobcardgenerate_read", title: "WIP Transfer", module: MANUFACTURING, parent: "/manufacturing/wip-transfers", docPage: true },
  { path: "/manufacturing/loss-claim", component: P.LossClaims, permission: "jobcardgenerate_read", title: "Loss Claims", module: MANUFACTURING },
  { path: "/manufacturing/loss-claim/edit/:id", component: P.LossClaimDoc, permission: ["jobcardgenerate_read", "jobcardgenerate_update"], permissionAll: true, title: "Loss Claim", module: MANUFACTURING, parent: "/manufacturing/loss-claim", docPage: true },
  { path: "/manufacturing/loss-claim/:id", component: P.LossClaimDoc, permission: "jobcardgenerate_read", title: "Loss Claim", module: MANUFACTURING, parent: "/manufacturing/loss-claim", docPage: true },
  { path: "/manufacturing/subcontracting-receipt", component: P.SubcontractingReceipts, permission: "jobcardgenerate_read", title: "Subcontracting Receipts", module: MANUFACTURING },
  { path: "/manufacturing/subcontracting-receipt/edit/:id", component: P.SubcontractingReceiptDoc, permission: ["jobcardgenerate_read", "jobcardgenerate_update"], permissionAll: true, title: "Subcontracting Receipt", module: MANUFACTURING, parent: "/manufacturing/subcontracting-receipt", docPage: true },
  { path: "/manufacturing/subcontracting-receipt/:id", component: P.SubcontractingReceiptDoc, permission: "jobcardgenerate_read", title: "Subcontracting Receipt", module: MANUFACTURING, parent: "/manufacturing/subcontracting-receipt", docPage: true },
  { path: "/manufacturing/job-work", component: P.JobWorkChallans, permission: "jobcardgenerate_read", title: "Send to Subcontractor", module: MANUFACTURING },
  { path: "/manufacturing/job-work/edit/:id", component: P.JobWorkChallanDoc, permission: ["jobcardgenerate_read", "jobcardgenerate_update"], permissionAll: true, title: "Job Work Challan", module: MANUFACTURING, parent: "/manufacturing/job-work", docPage: true },
  { path: "/manufacturing/job-work/:id", component: P.JobWorkChallanDoc, permission: "jobcardgenerate_read", title: "Job Work Challan", module: MANUFACTURING, parent: "/manufacturing/job-work", docPage: true },
  { path: "/manufacturing/scrap", component: P.ScrapYard, permission: "jobcardgenerate_read", title: "Scrap Yard", module: MANUFACTURING },
  // Owner 2026-11-22: each order's finished goods, written off or moved to another order (its own right to change)
  { path: "/manufacturing/fg-stock", component: P.FinishedGoodsStock, permission: ["inventoryStock_read", "jobcardgenerate_read"], title: "Finished Goods Stock", module: MANUFACTURING },
  { path: "/manufacturing/in-process-checks/edit/:id", component: P.ProcessQcDoc, permission: ["jobcardgenerate_read", "jobcardgenerate_update"], permissionAll: true, title: "In-process Quality Check", module: MANUFACTURING, parent: "/manufacturing/operation-cards", docPage: true },
  { path: "/manufacturing/in-process-checks/:id", component: P.ProcessQcDoc, permission: "jobcardgenerate_read", title: "In-process Quality Check", module: MANUFACTURING, parent: "/manufacturing/operation-cards", docPage: true },
  { path: "/manufacturing/qc-check-lists", component: P.QcCheckLists, permission: "jobcardgenerate_read", title: "QC Templates", module: MANUFACTURING },
  // Owner 2026-11-17: one floor screen, Shop Floor (each machine, what it runs now and its queue); Plant Floor went
  { path: "/manufacturing/floor", component: redirectTo("/manufacturing/shop-floor"), permission: "jobcardgenerate_read", title: "Shop Floor", module: MANUFACTURING },
  // A machine's own screen is gone (owner 2026-12-02): its old address opens the Plant Floor; a card is worked on its console
  { path: "/manufacturing/machines/:id", component: redirectTo("/manufacturing/machines"), permission: "jobcardgenerate_read", title: "Plant Floor", module: MANUFACTURING },
  { path: "/manufacturing/planning", component: P.MachinePlanning, permission: "jobcardgenerate_read", title: "Machine Planning", module: MANUFACTURING },
  { path: "/manufacturing/material-planning", component: P.MaterialRequirementsPlanning, permission: "materialRequisition_read", title: "Material Requirements Planning", module: MANUFACTURING },
  { path: "/manufacturing/reports", component: P.ManufacturingReports, permission: "jobcardgenerate_read", title: "Manufacturing Reports", module: MANUFACTURING },
  { path: "/manufacturing/reports/:report", component: P.ManufacturingReports, permission: "jobcardgenerate_read", title: "Manufacturing Reports", module: MANUFACTURING },
  { path: "/manufacturing/receipts/edit/:id", component: P.ProductionReceiptDoc, permission: ["jobcardgenerate_read", "jobcardgenerate_update"], permissionAll: true, title: "Production Receipt", module: MANUFACTURING, parent: "/manufacturing/receipts", docPage: true },
  { path: "/manufacturing/receipts/:id", component: P.ProductionReceiptDoc, permission: "jobcardgenerate_read", title: "Production Receipt", module: MANUFACTURING, parent: "/manufacturing/receipts", docPage: true },
  { path: "/manufacturing/operation-cards", component: P.OperationCards, permission: "jobcardgenerate_read", title: "Operation Cards", module: MANUFACTURING },
  { path: "/manufacturing/operation-cards/edit/:id", component: P.OperationCardDoc, permission: ["jobcardgenerate_read", "jobcardgenerate_update"], permissionAll: true, title: "Operation Card", module: MANUFACTURING, parent: "/manufacturing/shop-floor", docPage: true },
  { path: "/manufacturing/operation-cards/:id", component: P.OperationCardDoc, permission: "jobcardgenerate_read", title: "Operation Card", module: MANUFACTURING, parent: "/manufacturing/shop-floor", docPage: true },
  // The stock list lives in the Inventory menu ("Stock"); the path stays for old links and bookmarks
  { path: "/manufacturing/tracking", component: P.InventoryTracking, permission: "inventoryStock_read", title: "Stock Balance", module: STOCK },
  { path: "/inventory/stock-projected-qty", component: P.StockProjectedQty, permission: "inventoryStock_read", title: "Stock Projected Qty", module: STOCK },
];

const ADMIN = "/admin";
const byPath = new Map(ROUTES.map((route) => [route.path, route]));

/** The registry entry of a page's own path ("/admin/inventory/grn" -> GRN list entry) */
export const routeForLink = (fullPath) => {
  const path = (fullPath || "").split(/[?#]/)[0].replace(/\/+$/, "");
  return byPath.get(path.startsWith(`${ADMIN}/`) ? path.slice(ADMIN.length) : path) || null;
};

/** The registry entry matching a location ("/admin/inventory/grn/edit/123") + its params */
export const matchRoute = (pathname) => {
  const path = (pathname || "").startsWith(`${ADMIN}/`) ? pathname.slice(ADMIN.length) : pathname;
  for (const route of ROUTES) {
    const match = matchPath({ path: route.path, end: true }, path || "");
    if (match) return { route, params: match.params };
  }
  return null;
};

/**
 * Warm a sidebar target: download the page's code and, for an inventory list, its first page and
 * KPI stats (the inventory prefetch module is loaded on demand, so the app shell stays small).
 */
export const prefetchRoute = (fullPath, queryClient) => {
  const route = routeForLink(fullPath);
  if (!route) return;
  route.component?.preload?.();
  if (route.list && queryClient) {
    import("../modules/inventory/listConfigs.js")
      .then((m) => m.prefetchInventoryList(queryClient, route.list))
      .catch(() => undefined);
  }
};
