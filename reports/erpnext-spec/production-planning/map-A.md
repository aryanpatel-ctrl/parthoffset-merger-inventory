# MAP-A: ERPNext Production Plan (SPEC-A) against our app, item by item

Date 2026-12-01. Spec: `reports/erpnext-spec/production-planning/A-production-plan.md` (ERPNext v16.37). Read-only mapping: nothing in the app was changed.

## How to read this

**Our equivalent of the Production Plan.** We have no Production Plan document. Its jobs are split across documents we already have:
- **Job Sheet** (`JS-{YYYY}-{####}`, `job_sheets` + `job_sheet_rows` + `job_sheet_batches`) groups orders. Each row is one order's ArtWork, with its UPS and **production qty**. This is the plan header and its "Assembly Items" (`po_items`).
- **Gang Job** (`GJ-…`) approves sharing one sheet. Under a ganged Job Card, each product gets its own `PJC` card.
- **Job Card** (`JC-…`): one per Job Sheet. After "Submit to production" it is our **Work Order**.
- **Production Planning page** (`ProductionPlanDoc.jsx`, `production-plan.service.ts`) holds one Job Card's operations, machines, tools and materials, plus its **Create MR** button.
- **Job Material Demand / MR** (`JMD-…`, `job_material_demands` + `mr_lines`): the job's raw materials, one MR per Job Card, decided line by line on Review. This is `mr_items` plus Create Material Request.
- **Holds** (`reservation.service.ts`, `job-holds.service.ts`): approved MR lines hold stock. This is Stock Reservation.
- **MRP** (`planning.service.ts`, `domain/mrp-rules.ts`): netting, safety stock, MOQ and transfer proposals.

**Owner decisions applied:** we have no BOM, so the sub-assembly and BOM explosion features are **DELIBERATE**. Job Sheet / Gang Job stays instead of a Production Plan screen. Each item below still says what its equivalent is or would be. There is no cost on manufacturing screens.

**Path abbreviations** (all under `/Users/aryanpatel/Desktop/parthoffset-platform/`):
| Abbr | Path |
|---|---|
| SCH | backend/src/db/schema/production.ts (jobSheets :56, jobSheetRows :107, gangJobs :149, jobSheetBatches :178, jobCards :236, jobCardRows :284, jobMaterialDemands :353, jobMaterialDemandLines :379, jobCardMaterials :463, jobCardPlanSteps :497) |
| SAL | backend/src/db/schema/sales.ts (customerPos :14, ordersReceived :80) |
| MRS | backend/src/db/schema/stock-requisitions.ts (materialRequisitions :17, mrLines :79) |
| PM | backend/src/modules/production/production.module.ts (settings :63-89 and :165-166, JS lifecycle :91-106, GJ :108-126, JC :135-164, JMD :172-198, PJC :200-214) |
| JSS | backend/src/modules/production/job-sheet.service.ts |
| PR | backend/src/modules/production/domain/production-rules.ts |
| JCS | backend/src/modules/production/job-card.service.ts |
| JDS | backend/src/modules/production/job-demand.service.ts |
| PPS | backend/src/modules/manufacturing/production-plan.service.ts |
| PJS | backend/src/modules/manufacturing/production-job.service.ts |
| MPS | backend/src/modules/manufacturing/machine-planning.service.ts |
| JHS | backend/src/modules/manufacturing/job-holds.service.ts |
| RES | backend/src/modules/stock/reservation.service.ts |
| PSS | backend/src/modules/stock/projected-stock.service.ts |
| MRP | backend/src/modules/planning/planning.service.ts + domain/mrp-rules.ts |
| JAS | backend/src/modules/production/job-availability.service.ts + domain/job-availability.ts |
| MRR | backend/src/modules/manufacturing/manufacturing-reports.service.ts |
| PQS | backend/src/modules/reports/pending-qty.service.ts; PPR = backend/src/modules/reports/product-progress.service.ts |
| PPD | frontend/src/modules/manufacturing/pages/ProductionPlanDoc.jsx |
| PJD | frontend/src/modules/manufacturing/pages/ProductionJobDoc.jsx |
| JSL | frontend/src/modules/production/pages/JobSheetPreparation/JobSheetPreparation.jsx (list) |
| JSF | frontend/src/modules/production/pages/JobSheetPreparation/JobSheetPreparationUpdateForm.jsx |
| ASM | frontend/src/Admin/components/ArtworkSelectionModal.jsx (pick artworks for a Job Sheet) |
| LSP | frontend/src/modules/inventory/components/mr/LineStockPopup.jsx (Review › Stock ▸) |

---

## 1. Doctype overview, list, connections, tour, entry points

| Spec ref | ERPNext item | Our equivalent | Verdict | What to build |
|---|---|---|---|---|
| A1-module | Module Manufacturing | Job Sheet sits in Production (old screen). Job Card / Production Planning sits in Manufacturing › 1 Production Planning (manufacturingMenu.js) | PARTLY | Optional: add the Job Sheet list to the Manufacturing menu as the step before "1 Production Planning" |
| A1-naming | `naming_series` MFG-PP-.YYYY.- | JS-{YYYY}-{####} (PM:95), editable in `number_ranges`; a typed number is allowed (compat create `jobCardNo`) | SAME | — (factory prefix kept) |
| A1-submit | Submittable: Draft → Submitted → Cancelled; Amend | JS pending → complete → cancelled; reopen with reason bumps `job_sheets.revision`; restore from cancelled (PM:91-104, JSS:501/633/649/665) | PARTLY | No Amend copy: Reopen edits the same sheet (revision +1). Keep ours. "Amended From" → show "Revision n" on the sheet |
| A1-perm | Permissions: Manufacturing User (read/write/create/delete/submit/cancel/amend/print/email/share) | Rights `jobSheetPreparation_read/_create/_update`, `jobcardgenerate_read/_create/_update` (compat-production.controller.ts) | PARTLY | No separate print/email/share rights. Not needed unless the owner asks |
| A1-sort | sort_field creation ASC | Job Sheet list sorts by created DESC by default (JSS:893) | PARTLY | Keep newest first (owner's list standard) |
| A1-meta | icon fa-calendar, document_type, grid_page_length 50, index_web_pages_for_search | — | N/A | Frappe UI metadata, nothing to match |
| A1-title | Title none (name column hidden) | Number shown as title | N/A | Frappe display choice |
| A1-track | track_changes not set | AuditService records every change (e.g. PPS:322) | N/A | Ours audits more; keep |
| A1.1-hide | List `hide_name_column`, `add_fields: status` | JSL list shows the number | N/A | Frappe list detail |
| A1.1-filter | Default list filter `status != Closed` | JSL opens on the "pending" tab (JSL:401); tabs complete / card made / none / cancelled | PARTLY | Once statuses roll up (WP2): open on "not Closed" by default |
| A1.1-ind | Indicators: Submitted shown "Not Started" orange; Draft red; In Process orange; Completed green; Material Requested yellow; Cancelled/Closed grey | JS has only pending/complete/cancelled pills; the Job Card has its own statuses | PARTLY | WP2: rolled-up Job Sheet status with ERPNext words and colours |
| A1.1-cols | List columns company, get_items_from, posting_date, item_code, customer | JS list: number, clients, artworks, paper, sheets, status, date, next step (JSS:876-893) | PARTLY | Add Posting Date (WP2). Item = products column |
| A1.2 | Connections: Work Order, Material Request, Purchase Order (Subcontract), Stock Reservation Entry | JS list shows its Job Card and Gang Job only (JSS:886-889). PPD has **no** connections panel. PJD has one (MRs, issues, Operation Cards…) | PARTLY | WP2: right-panel connections on Job Sheet / Production Planning: Job Card (Work Order), MR, job-work challans (Subcontract), holds (Reserved Stock) |
| A1.3 | Form tour, 6 steps (Get Items From, Get Sales Orders, Get Finished Goods, Finished Goods, Include Non Stock, Include Subcontracted) | None | MISSING | WP14 (low): first-use help tour on the Job Sheet form using the same 6 step texts, reworded for artworks |
| A1.4-so | Sales Order → Create → Production Plan (`make_production_plan`) | No "Create Job Sheet" on Order / Customer PO; the sheet is made from the Job Sheet form | MISSING | WP4: "Create ▸ Job Sheet" on the Order page (and Customer PO) prefilled with its approved ArtWork and pending qty; refusal M33 |
| A1.4-links | WO/MR/PO back-links `production_plan`, `production_plan_item`, `production_plan_sub_assembly_item`, `material_request_plan_item` | `job_cards.sheet_id` (SCH:241); `job_card_rows.order_id/sob_id`; MR `job_doc_id` = Job Card (MRS:27); `document_links` planned_in / produced_as (PPR:45) | PARTLY | The MR links to the Job Card, not the sheet; that is enough because there is one card per sheet. Show it in the connections (WP2) |

## 2. Fields

### 2.1 Production Plan (58)

| Spec ref | ERPNext item | Our equivalent | Verdict | What to build |
|---|---|---|---|---|
| F1 | naming_series | documents.number via number range (see A1-naming) | SAME | — |
| F2 | company (reqd, in list) | `job_sheets.company_id` (SCH:58), taken from the plant | SAME | — |
| F3 | get_items_from (Sales Order / Material Request) | Always orders (their ArtWork); no MR source | PARTLY | Material Request source only if WP10 is built |
| F4 | column_break1 | — | N/A | Layout only |
| F5 | posting_date (reqd, default Today) | Only `job_sheets.created_at` (not editable) | PARTLY | WP2: `posting_date date not null default today` on job_sheets; field "Posting Date" on the form and list |
| F6 | reserve_stock | No per-document switch: approved MR lines hold stock (RES; setting `production.demand_review`, PM:165) | PARTLY | WP11: show "Reserve Stock: Yes (on approval)" read-only; a per-job switch is not needed |
| F7 | filters section (collapsible) | ASM search + JSF fetch params (category, paper types: JSF:269) | PARTLY | WP3: a Filters strip in ASM |
| F8 | item_code filter | Product found only by ASM's text search | PARTLY | WP3: "Item Code" filter (product) |
| F9 | customer filter | Client found only by ASM's text search | PARTLY | WP3: "Customer" filter |
| F10 | warehouse filter (MR only) | — | MISSING | Only with WP10 |
| F11 | project filter | No Projects module | N/A | No Projects in our app |
| F12 | sales_order_status filter (To Deliver and Bill / To Bill / To Deliver) | ASM lists only live orders; held, closed and cancelled are refused (JSS:298-301) | PARTLY | WP3: "Sales Order Status" filter (Open / To Deliver) |
| F13 | column_break2 | — | N/A | Layout only |
| F14 | from_date | — | MISSING | WP3: "From Date" (order date) |
| F15 | to_date | — | MISSING | WP3: "To Date" |
| F16 | from_delivery_date | — (due date = order_date + etc_days, SAL:118) | MISSING | WP3: "From Delivery Date" on the order's due date |
| F17 | to_delivery_date | — | MISSING | WP3: "To Delivery Date" |
| F18 | sales_orders_detail section "Sales Orders" | Orders show inside the rows (order, SOB, client) in JSF/PPD "Products and artworks" | PARTLY | WP3: a "Sales Orders" summary (order no., date, customer) on the Job Sheet |
| F19 | combine_items "Consolidate Sales Order Items" | Each order is its own row. Two orders of the same product are two rows on one sheet, printed together | PARTLY | Nothing to merge: the gang sheet already prints them together. Say so in the form tour |
| F20 | get_sales_orders button | ASM "select artworks" (server list with Pending Qty) | PARTLY | WP3: label it "Get Sales Orders" / keep "Select ArtWork" |
| F21 | sales_orders table (no_copy) | Derived from `job_sheet_rows.order_id` (SCH:118) | PARTLY | WP3 summary table |
| F22 | material_request_detail section | — | MISSING | WP10 |
| F23 | get_material_request button | — | MISSING | WP10 |
| F24 | material_requests table | — | MISSING | WP10 |
| F25 | select_items_to_manufacture_section | JSF artwork grid; PPD "Products and artworks" (PPD:371) | PARTLY | Section word "Items to Manufacture" if the owner wants ERPNext words |
| F26 | get_items "Get Finished Goods" (draft only) | ASM onSelect fills the rows with pending qty; disabled once complete | PARTLY | — (one step: picking an artwork is getting the item) |
| F27 | po_items "Assembly Items" (reqd) | `job_sheet_rows` (at least 1, at most 50: JSS:281-282) | PARTLY | — |
| F28 | section_break_25 | — | N/A | Layout only |
| F29 | prod_plan_references (hidden) | Not needed: rows are never merged across orders; each row has its order (`job_sheet_rows.order_id`, batches) | N/A | Only exists for ERPNext consolidation |
| F30 | section_break_24 "Sub Assembly Items" | Operations, in order (PPD "Operations, in order"; `job_card_plan_steps` SCH:497) | DELIBERATE | No BOM: intermediate stages are operations on one Job Card |
| F31 | sub_assembly_warehouse | — | DELIBERATE | No BOM |
| F32 | column_break_igxl | — | N/A | Layout only |
| F33 | skip_available_sub_assembly_item "Consider Projected Qty in Calculation" | — | DELIBERATE | No sub-assembly stock netting |
| F34 | combine_sub_items | — | DELIBERATE | No BOM |
| F35 | get_sub_assembly_items button | Steps come from the card's routing / SOB automatically (PPS:74 `starting`) | DELIBERATE | — |
| F36 | section_break_g4ip | — | N/A | Layout only |
| F37 | sub_assembly_items table | `job_card_plan_steps` (operation, sob, machine, operator, tools) | DELIBERATE | — |
| F38 | download_materials_request_plan_section "Preview Required Materials" | PPD "Material for this job" (JobCardMaterials) | PARTLY | WP9 |
| F39 | download_materials_required button | No export | MISSING | WP9: "Download Required Materials" (CSV) |
| F40 | material_request_planning "For Raw Materials" | PPD "Material for this job" | PARTLY | WP8 |
| F41 | include_non_stock_items (default 1) | Every material is a stock item (items have no Maintain Stock flag; a typed line may be any type except finished: JCS:592) | N/A | No non-stock items |
| F42 | include_subcontracted_items (default 1) | An outside step's job worker brings its own material, so it is not asked (PPS:163) | DELIBERATE | No BOM |
| F43 | consider_minimum_order_qty | MOQ applied only by the MRP Buy (`lotOf`, mrp-rules:43; policy `moq`) | PARTLY | WP8: setting "Consider Minimum Order Qty" for the Review's Buy figure (default off, as ERPNext) |
| F44 | include_safety_stock | MRP always adds safety stock (mrp-rules:53) | PARTLY | WP8: setting "Include Safety Stock in Required Qty Calculation" (default off) used by Review's To RFQ |
| F45 | ignore_existing_ordered_qty "Consider Projected Qty in Calculation (RM)" (default 1) | The job MR asks the full need; Review › Stock ▸ nets stock (from stock / buy), and the projection is in PSS | PARTLY | WP8: show the projected qty per line and a setting "Consider Projected Qty (raw materials)" for the To RFQ figure |
| F46 | column_break_25 | — | N/A | Layout only |
| F47 | for_warehouse | The MR's plant (`material_requisitions.plant_id`) plus its issue place (storage policy) | PARTLY | — (the plant is always known) |
| F48 | get_items_for_mr "Get Items for Purchase Only" | No button: materials are worked out by themselves (paper from the sheet, ink from the PDF, typed lines; JCS:560 `materialList`) | DELIBERATE | No BOM |
| F49 | transfer_materials "Get Items for Purchase / Transfer" | Review decides from stock vs buy (LSP); MRP proposes Transfer (mrp-rules:56-67) | PARTLY | — (see 6.6.6) |
| F50 | section_break_27 | — | N/A | Layout only |
| F51 | mr_items "Raw Materials" | `job_material_demand_lines` (SCH:379) → MR lines; PPD Material for this job | PARTLY | WP8: extra figures per line |
| F52 | other_details section | — | PARTLY | WP2 |
| F53 | total_planned_qty | Not stored. `job_sheets.sheet_quantity` = printing sheets; Σ production qty only on screen | PARTLY | WP2: "Total Planned Qty" = Σ row production qty (pieces) |
| F54 | total_produced_qty | Received pieces live on the Work Order page (PJD:62), not on the sheet | PARTLY | WP2/WP5: "Total Produced Qty" on the sheet |
| F55 | column_break_32 | — | N/A | Layout only |
| F56 | status (8 options, ro) | `documents.status` pending/complete/cancelled | PARTLY | WP2: rolled-up status (section 3) |
| F57 | warehouses (hidden Table MultiSelect) | — | N/A | Only feeds the Transfer dialog |
| F58 | amended_from | `job_sheets.revision` (SCH:79) | PARTLY | Show "Revision" |

### 2.2 Production Plan Sales Order (6)

| Spec ref | ERPNext item | Our equivalent | Verdict | What to build |
|---|---|---|---|---|
| F2.2-1 | sales_order (reqd) | `job_sheet_rows.order_id` (SCH:118) | SAME | — |
| F2.2-2 | sales_order_date | `orders_received.order_date` (SAL:86); not shown in ASM | PARTLY | WP3: "Sales Order Date" column in ASM and the summary |
| F2.2-3 | col_break1 | — | N/A | Layout only |
| F2.2-4 | customer | ASM "Client Name" | SAME | — |
| F2.2-5 | grand_total | — | DELIBERATE | No cost on manufacturing screens |
| F2.2-6 | status (Data, never filled) | ASM lists only live orders | ERPNEXT-BUG | ERPNext leaves it blank. Ours: show the Order's status (open / on hold) in the summary |

### 2.3 Production Plan Material Request (3)

| Spec ref | ERPNext item | Our equivalent | Verdict | What to build |
|---|---|---|---|---|
| F2.3-1 | material_request (reqd) | — | MISSING | WP10 |
| F2.3-2 | col_break1 | — | N/A | Layout only |
| F2.3-3 | material_request_date | — | MISSING | WP10 |

### 2.4 Production Plan Item (23)

| Spec ref | ERPNext item | Our equivalent | Verdict | What to build |
|---|---|---|---|---|
| F2.4-1 | include_exploded_items | — | DELIBERATE | No BOM |
| F2.4-2 | item_code (reqd) | The order's product (`orders_received.product_id`) through the row's ArtWork/SOB | PARTLY | — (the row is keyed by ArtWork) |
| F2.4-3 | bom_no (reqd) | ArtWork + SOB process (`job_sheet_rows.artwork_id`, `job_cards.process`) | DELIBERATE | No BOM |
| F2.4-4 | column_break_6 | — | N/A | Layout only |
| F2.4-5 | planned_qty (reqd) | `job_sheet_rows.production_qty` (SCH:120; > 0 check :131) | SAME | — |
| F2.4-6 | stock_uom (ro) | Pieces (orders are in pieces, SAL:101); not shown | PARTLY | Show "UOM: Nos/Pcs" in the row |
| F2.4-7 | warehouse "Finished Goods Warehouse" | FG location set by the production receipt (FG Stock), not per row | PARTLY | — (plant FG place) |
| F2.4-8 | planned_start_date (reqd, default Today; fetched rows = now) | None. Booking starts at **now** (MPS:180) | MISSING | WP1 |
| F2.4-9 | section "Quantity and Description" | — | N/A | Layout only |
| F2.4-10 | pending_qty (= planned − produced) | Not stored per row; the Work Order shows to make vs received | PARTLY | WP5 |
| F2.4-11 | ordered_qty (WO qty) | `job_card_rows.production_qty`; JCS:943 `productionOf` counts **completed** cards only | PARTLY | WP5: "Ordered Qty" = qty on submitted, not-closed Job Cards |
| F2.4-12 | column_break_17 | — | N/A | Layout only |
| F2.4-13 | description | `job_card_rows.product_name` | PARTLY | — |
| F2.4-14 | produced_qty | `production_receipt_lines` per card/product; not on the sheet row | PARTLY | WP5 |
| F2.4-15 | reference_section | — | N/A | Layout only |
| F2.4-16 | sales_order | `job_sheet_rows.order_id` | SAME | — |
| F2.4-17 | sales_order_item | An Order is one product (= SO line); batches: `job_sheet_batches.batch_id` | SAME | — |
| F2.4-18 | column_break_19 | — | N/A | Layout only |
| F2.4-19 | material_request | — | MISSING | WP10 |
| F2.4-20 | material_request_item | — | MISSING | WP10 |
| F2.4-21 | product_bundle_item | No product bundles (a Gang Job prints separate products, each its own row) | N/A | No bundles |
| F2.4-22 | item_reference (hidden) | — | N/A | Consolidation helper |
| F2.4-23 | temporary_name (hidden) | New steps get `new:n` / `add:i` ids, swapped for real ids on save (PPS:73-76, :307) | SAME | — |

### 2.5 Production Plan Item Reference (4)

| Spec ref | ERPNext item | Our equivalent | Verdict | What to build |
|---|---|---|---|---|
| F2.5-1 | item_reference | Each row carries its own order | N/A | Rows are never merged (F29) |
| F2.5-2 | sales_order | `job_sheet_rows.order_id` | N/A | As above |
| F2.5-3 | sales_order_item | `job_sheet_batches.batch_id` for batches | N/A | As above |
| F2.5-4 | qty | `job_sheet_rows.production_qty` | N/A | As above |

### 2.6 Production Plan Sub Assembly Item (34): no BOM, so all DELIBERATE. The closest equivalent is given for each

| Spec ref | ERPNext item | Our equivalent | Verdict | What to build |
|---|---|---|---|---|
| F2.6-1 | production_item "Sub Assembly Item Code" | Operation of a step (`job_card_plan_steps.operation`) | DELIBERATE | — |
| F2.6-2 | item_name | Operation label (Process Master) | DELIBERATE | — |
| F2.6-3 | fg_warehouse "Target Warehouse" | Output goes to the next step / WIP | DELIBERATE | — |
| F2.6-4 | parent_item_code "Finished Good" | Step's product (`sob_id`) or "The sheet" (PPS:140) | DELIBERATE | — |
| F2.6-5 | column_break_3 | — | N/A | Layout only |
| F2.6-6 | bom_no | — | DELIBERATE | — |
| F2.6-7 | bom_level "Level (BOM)" | Step stage sheet/piece and its seq | DELIBERATE | — |
| F2.6-8 | type_of_manufacturing In House / Subcontract / Material Request | Machine in the plant or outside (`machines.outside`, job worker supplier) | DELIBERATE | — |
| F2.6-9 | section "Quantity" | — | N/A | Layout only |
| F2.6-10 | required_qty | Step's planned in (`plannedIn`, PPS:191) | DELIBERATE | — |
| F2.6-11 | column_break_xfhm | — | N/A | Layout only |
| F2.6-12 | projected_qty | — | DELIBERATE | No sub-assembly stock |
| F2.6-13 | qty "Qty to Order" | Step's planned out | DELIBERATE | — |
| F2.6-14 | subcontracting_section | Job work (job_work_challans) | DELIBERATE | — |
| F2.6-15 | supplier | The outside machine's job worker (`op.supplierId`, job-work.service.ts:121, :216) | DELIBERATE | — |
| F2.6-16 | purchase_order | Job Work Challan | DELIBERATE | — |
| F2.6-17 | column_break_oqry | — | N/A | Layout only |
| F2.6-18 | sales_order | Step's product → its order | DELIBERATE | — |
| F2.6-19 | sales_order_item | — | DELIBERATE | — |
| F2.6-20 | work_order_details_section "Manufacturing" | — | N/A | Layout only |
| F2.6-21 | production_plan_item | Step's Job Card | DELIBERATE | — |
| F2.6-22 | wo_produced_qty | Operation Card good qty | DELIBERATE | — |
| F2.6-23 | stock_reserved_qty | — | DELIBERATE | — |
| F2.6-24 | column_break_7 | — | N/A | Layout only |
| F2.6-25 | ordered_qty | Operation Card planned | DELIBERATE | — |
| F2.6-26 | received_qty (actually PO'd qty) | Job work inward accepted qty | DELIBERATE | — |
| F2.6-27 | indent | — | DELIBERATE | — |
| F2.6-28 | section "Item Details" | — | N/A | Layout only |
| F2.6-29 | schedule_date | Operation Card planned_start (manufacturing.ts:99) | DELIBERATE | Comes with WP1 |
| F2.6-30 | uom | Step unit in/out (`unitIn`/`unitOut`) | DELIBERATE | — |
| F2.6-31 | stock_uom | — | DELIBERATE | — |
| F2.6-32 | actual_qty | — | DELIBERATE | — |
| F2.6-33 | column_break_22 | — | N/A | Layout only |
| F2.6-34 | description | — | DELIBERATE | — |

### 2.7 Material Request Plan Item (32)

| Spec ref | ERPNext item | Our equivalent | Verdict | What to build |
|---|---|---|---|---|
| F2.7-1 | item_code (reqd) | `job_material_demand_lines.item_id` → `mr_lines.item_id` | SAME | — |
| F2.7-2 | from_warehouse (Material Transfer) | Review › Stock ▸ places and lots (LSP:300-330); MRP Transfer `fromPlace` | PARTLY | — |
| F2.7-3 | warehouse "For Warehouse" (reqd) | MR plant (`material_requisitions.plant_id`) | PARTLY | — |
| F2.7-4 | material_request_type (Purchase / Material Transfer / Material Issue / Manufacture / Subcontracting / Customer Provided) | Per line: From stock vs Buy (`mr_lines.buy_qty`, MRS:94); MR type job/advance/supplementary/reorder | PARTLY | Show "Type" per line (From stock = Material Issue, Buy = Purchase, floor top-up = Material Transfer) |
| F2.7-5 | column_break_4 | — | N/A | Layout only |
| F2.7-6 | item_name | items.name on every line | SAME | — |
| F2.7-7 | uom (ro) | Line uom / `entry_uom` | SAME | — |
| F2.7-8 | conversion_factor | `toStockUnits` → `required_stock` (JDS:83) | SAME | — |
| F2.7-9 | section_break_azee | — | N/A | Layout only |
| F2.7-10 | from_bom | Line method / source / how (calculated paper, PDF ink, typed) | DELIBERATE | No BOM |
| F2.7-11 | column_break_scnz | — | N/A | Layout only |
| F2.7-12 | main_item_code | Line scope shared/product, `order_number`, `operation` (SCH:379) | PARTLY | — |
| F2.7-13 | section_break_qnpt | — | N/A | Layout only |
| F2.7-14 | required_bom_qty "Reqd Qty (BOM)" | `job_material_demand_lines.required_qty` (the job's calculated need) | SAME | — |
| F2.7-15 | projected_qty | Only in PSS and the Review figures, not on the job's material list | PARTLY | WP8: "Projected Qty" column |
| F2.7-16 | column_break_wack | — | N/A | Layout only |
| F2.7-17 | quantity "Required Qty" (net to order) | The MR asks the full need; Review "To RFQ" is the net buy | PARTLY | WP8: "Required Qty" (net) next to Reqd Qty |
| F2.7-18 | stock_reserved_qty | "It holds now" per MR line (LSP:245) | SAME | — |
| F2.7-19 | item_details section | — | N/A | Layout only |
| F2.7-20 | schedule_date "Required By" | `material_requisitions.required_by` = the job's delivery date (JDS:117) | PARTLY | WP8: setting for Required By: delivery date (default) or today + lead time (ERPNext) |
| F2.7-21 | description | Item description (MrItemsGrid) | SAME | — |
| F2.7-22 | min_order_qty | Policy `moq` (stock.ts:144), used only by MRP | PARTLY | WP8: "Minimum Order Quantity" column |
| F2.7-23 | Reference section | — | N/A | Layout only |
| F2.7-24 | sales_order | Demand line `order_number` | SAME | — |
| F2.7-25 | sub_assembly_item_reference | Line `operation` (which step uses it) | DELIBERATE | — |
| F2.7-26 | BIN Qty section | — | N/A | Layout only |
| F2.7-27 | actual_qty "Qty In Stock" | LSP "In the store" (popup only) | PARTLY | WP8: column |
| F2.7-28 | requested_qty | The plan line **is** the MR line: asked once the MR is made (JMD pending_approval) | SAME | — |
| F2.7-29 | reserved_qty_for_production | Availability "held for others" (JAS); PSS `wanted` | PARTLY | WP8: column "Reserved Qty for Production" |
| F2.7-30 | column_break_yhelv | — | N/A | Layout only |
| F2.7-31 | ordered_qty | PSS `onOrder`, procurement `onOrder` per line | PARTLY | WP8: column "Ordered Qty" |
| F2.7-32 | safety_stock | Policy `safety_stock` (stock.ts:141) | PARTLY | WP8: column "Safety Stock" |

### 2.8 Production Plan Material Request Warehouse (1)

| Spec ref | ERPNext item | Our equivalent | Verdict | What to build |
|---|---|---|---|---|
| F2.8-1 | warehouse | — | N/A | Only feeds the Transfer dialog; MRP looks at every plant and place itself |

### 2.9 Field notes

| Spec ref | ERPNext item | Our equivalent | Verdict | What to build |
|---|---|---|---|---|
| FN1 | `ignore_existing_ordered_qty` mis-named (1 = consider projected) | — | ERPNEXT-BUG | If WP8 is built, name the setting what it does: `consider_projected_qty_rm` |
| FN2 | pending_qty = planned − produced (not − ordered) | Not stored | PARTLY | WP5 (same meaning) |
| FN3 | sub `received_qty` is really PO'd qty | Job work inward is real received | ERPNEXT-BUG | Keep ours |
| FN4 | from_bom / main_item_code mandatory when reserve_stock | — | DELIBERATE | No BOM |
| FN5 | sub supplier mandatory only in the browser | Job work checks the job worker on the server (job-work.service.ts:216) | ERPNEXT-BUG | Keep ours |
| FN6 | item_name dead fetch_from | — | N/A | ERPNext dead code |
| FN7 | planned_start_date not editable after submit (UpdateAfterSubmitError) | The plan is locked once the job goes to production (PPS:234) | PARTLY | WP1: Planned Start Date locked after submit, message M37 |
| FN8 | planned_start_date default Today / now() on fetch | — | MISSING | WP1 |
| FN9 | Duplicate gives an empty copy; Amend copies the tables | No Duplicate; Reopen keeps the rows | PARTLY | — |

## 3. Status model

| Spec ref | ERPNext item | Our equivalent | Verdict | What to build |
|---|---|---|---|---|
| S-opts | Status options "", Draft, Submitted, Not Started, In Process, Completed, Closed, Cancelled, Material Requested | JS pending/complete/cancelled; Job Card open/not_started/in_process/stopped/completed/closed/cancelled; JMD draft/pending_approval/approved… (PM) | PARTLY | WP2: a derived plan status on the Job Sheet |
| S-draft | Draft (docstatus 0) | JS pending | SAME | — |
| S-sub | Submitted (list "Not Started") | JS complete, Job Card not made or open | PARTLY | WP2 |
| S-mreq | Material Requested (a submitted MR exists) | JMD pending_approval/approved; PPD stepper "MR made" (PPD:242) | PARTLY | WP2 |
| S-inproc | In Process (WO submitted or something produced) | Job Card not_started / in_process | PARTLY | WP2 |
| S-done | Completed (all produced and open WOs Completed) | Job Card completed (finish by final receipt, PM:150) | PARTLY | WP2 |
| S-closed | Closed (Close button) | Job Card closed (with reason, PJS:442) | PARTLY | WP2 |
| S-cancel | Cancelled | JS cancelled (with reason) | SAME | — |
| S-perm | set_status checks write permission | Each transition needs its right | SAME | — |
| S-sticky | A closed plan stays closed on recalculation | A closed Job Card changes only by re-open (PM:157-158) | SAME | — |
| S-closebin | Close → update_bin_qty (frees reservation) | Close frees the job's holds (JHS:23) | SAME | — |
| S-allcomp | `all_items_completed`: every row produced and every open WO Completed | Job Card finish once every product is received / final receipt | PARTLY | WP2 roll-up uses the same rule over the sheet's card(s) |
| S-quirk | "Material Requested" unreachable once a WO is submitted | Each document keeps its own status, so this quirk does not exist | ERPNEXT-BUG | WP2: roll-up order Draft < Submitted < Material Requested < In Process < Completed, with no hiding |
| S-who | Recalculated by validate, WO submit/cancel/close, production entries, MR submit/cancel, Re-open | Each document's lifecycle; nothing rolls up to the Job Sheet | PARTLY | WP2: compute on read (no stored copy) |
| S-reopen | Re-open (close=False) → status recalculated, bins back | Job Card unclose (reason) → completed or stopped (PM:157-158); holds restored (JHS:41) | SAME | — |

## 4. Client behaviour

### 4.1 Form events

| Spec ref | ERPNext item | Our equivalent | Verdict | What to build |
|---|---|---|---|---|
| E-setup | setup: queries; custom_make_buttons; cannot_add_rows on sub and mr tables | Materials: calculated lines plus typed lines (JobCardMaterials add); steps: "+ Add a process" | PARTLY | — |
| E-bsave | before_save: temporary_name = row.name | `new:`/`add:` ids (PPS:307) | SAME | — |
| E-refresh | refresh: progress, buttons, hide reserve, reservation buttons | PPD: stepper and one primary button | PARTLY | WP2 progress |
| E-hideres | hide_reserve_stock_button | No switch | N/A | No per-doc reservation switch |
| E-formula | projected_qty_formula (dead) | — | N/A | ERPNext dead code |
| E-progress | show_progress: bar total_produced/total_planned; "Item {0}: {1} qty produced." | Bar on the Work Order page only (PJD:62) | PARTLY | WP2: bar on Job Sheet / PPD |
| E-getso | get_sales_orders → get_open_sales_orders | ASM fetch | PARTLY | WP3 |
| E-getmr | get_material_request | — | MISSING | WP10 |
| E-getitems | get_items (clears references) | ASM onSelect | PARTLY | — |
| E-combine | combine_items change → combine_so_items | — | PARTLY | — (F19) |
| E-combsub | combine_sub_items change | — | DELIBERATE | No BOM |
| E-getsub | get_sub_assembly_items button | Steps from routing (PPS:74) | DELIBERATE | — |
| E-togglewh | toggle_for_warehouse | Plant always known | N/A | No for_warehouse |
| E-getmrbtn | get_items_for_mr (throws "Select the Warehouse") | Automatic material list (JCS:560) | DELIBERATE | No BOM |
| E-transfer | transfer_materials (dialog if consider projected) | Review / MRP Transfer | PARTLY | — |
| E-replace | get_items_for_material_requests replaces mr_items every click | The demand's lines are replaced from each new calculation (JDS:80) | SAME | — |
| E-download | download_materials_required (prompt, CSV) | — | MISSING | WP9 |
| E-close | close_open_production_plan | Job Card close / re-open on PJD | PARTLY | WP2 shows it on the sheet |
| E-makewo | make_work_order | JS "Create Job Card" (JSL:551; JCS:138), then "Submit to production" (PJS:225) | PARTLY | — |
| E-makemr | make_material_request: confirm "Do you want to submit the material request" | PPD "Create MR" (PPD:249; JDS:103): always sent to Review, no draft choice | PARTLY | — (the Review is the owner's step) |
| E-createmr | create_material_request(frm, submit) | Same Create MR | PARTLY | — |

### 4.2 Buttons

| Spec ref | ERPNext item | Our equivalent | Verdict | What to build |
|---|---|---|---|---|
| B-summary | View › Production Plan Summary | Product-Wise Progress report exists (DetailedProductWiseProgressReport.jsx) but is not linked from the plan | PARTLY | WP6 |
| B-close | Status › Close | Job Card Close (PJS:442) on the Work Order page | PARTLY | — |
| B-reopen | Status › Re-open | Job Card re-open closed (PJS:478) | PARTLY | — |
| B-wo | Create › Work Order / Subcontract PO | JSL "Create Job Card" (JSL:551); job work challan per outside step | PARTLY | — |
| B-mr | Create › Material Request (status not Completed/Material Requested/Closed, mr_items not empty) | PPD "Create MR" while the card is open and its MR not made (PPD:247-249) | SAME | — (one MR per Job Card, owner) |
| B-primary | Create group made primary | One primary button per page (owner rule) | SAME | — |
| B-ressub | Reserve for Sub-assembly | — | DELIBERATE | No BOM |
| B-unressub | Unreserve for Sub-assembly | — | DELIBERATE | No BOM |
| B-seesub | Reserved Stock for Sub-assembly | — | DELIBERATE | No BOM |
| B-resrm | Reserve for Raw Materials | Review approve holds (JDS:126) | PARTLY | — (held when approved) |
| B-unresrm | Unreserve for Raw Materials | Job holds release (JHS:23), Move hold (mr.service.ts:1051) | PARTLY | WP11: "Unreserve" on the job's connections |
| B-seerm | Reserved Stock for Raw Materials | Hold history / held-in (held-in.service.ts, hold-history.service.ts) | PARTLY | WP11: "Reserved Stock" link from the plan |
| B-wovis | get_items_for_work_order visibility (pending WO qty > 0) | Create Job Card only for a complete sheet with no live card (JCS:140,144) | SAME | — |
| B-fieldvis | Field buttons: Get Finished Goods / Get Sub Assembly only in draft | ASM read-only once the sheet is complete | SAME | — |

### 4.3 Dialogs

| Spec ref | ERPNext item | Our equivalent | Verdict | What to build |
|---|---|---|---|---|
| D1 | Transfer dialog "Transfer Materials For Warehouse {0}" (Transfer From Warehouses, Get Items) | Review › Stock ▸ places and lots; MRP Transfer | PARTLY | — |
| D2 | Download dialog "Select Warehouses to get Stock for Materials Planning" | — | MISSING | WP9 |
| D3 | Stock Reservation dialog (Items to Reserve: row, item, warehouse, qty) | LSP: Approve / From stock / Buy / lots | PARTLY | — |
| D4 | Stock Unreservation dialog | No per-entry unreserve; release the whole job (JHS) or reject a line | PARTLY | WP11 |
| D5 | Reserved Stock report link | Hold history | PARTLY | WP11 |
| D6 | MR confirm submit Yes/No | Always sent for review (setting `production.demand_review`) | PARTLY | — |

### 4.4 Queries

| Spec ref | ERPNext item | Our equivalent | Verdict | What to build |
|---|---|---|---|---|
| Q1 | sales_orders.sales_order → sales_order_query {company, item_code} | ASM server list: live orders with pending, by plant | PARTLY | WP3 |
| Q2 | for_warehouse: company, not group | — | N/A | No for_warehouse |
| Q3 | sub_assembly_warehouse: company | — | DELIBERATE | No BOM |
| Q4 | material_requests: type Manufacture, submitted, not Stopped | — | MISSING | WP10 |
| Q5 | po_items.item_code: stock items | Rows are ArtWorks of orders | N/A | Item comes from the order |
| Q6 | po_items.bom_no: submitted BOM of item ("Please enter Item first") | — | DELIBERATE | No BOM |
| Q7 | mr_items.warehouse: company | — | N/A | Plant fixed |
| Q8 | po_items.warehouse: company | — | N/A | Plant fixed |

### 4.5 Child-table events

| Spec ref | ERPNext item | Our equivalent | Verdict | What to build |
|---|---|---|---|---|
| C1 | PP Item.item_code → get_item_data (bom, uom, description) | The product's facts come from its SOB/ArtWork | DELIBERATE | No BOM |
| C2 | MR Plan Item.warehouse → get_bin_details (projected, actual) | LSP figures | PARTLY | WP8 |
| C3 | MR Plan Item.material_request_type → clear from_warehouse | — | N/A | No type per line |
| C4 | PP Sales Order.sales_order → validate_sales_orders + get_so_details | rowValues checks each order (cancelled, closed, held, other plant, pending: JSS:295-304, PR:70) | SAME | — |
| C5 | Sub Assembly fg_warehouse copied to all rows | — | DELIBERATE | No BOM |
| C6 | Empty JS handlers | — | N/A | Nothing |

## 5. Server behaviour

### 5.1 Lifecycle

| Spec ref | ERPNext item | Our equivalent | Verdict | What to build |
|---|---|---|---|---|
| L-onload1 | onload enable_stock_reservation | — | N/A | No switch |
| L-onload2 | onload pending_work_order_qty | JS list "Job Card: Done/Pending" (JSS:885) | PARTLY | — |
| L-discard | on_discard → Cancelled | Cancel a pending sheet with a reason (JSS:649) | SAME | — |
| L-v1 | validate: pending_qty = planned on rows without reference (always true, B15) | Pending worked out live: order qty − closed − other sheets (PR:62) | ERPNEXT-BUG | Keep ours |
| L-v2 | validate: total_planned_qty | `sheet_quantity` (sheets); Σ pieces not stored | PARTLY | WP2 |
| L-v3 | validate: set_status | Lifecycle | PARTLY | WP2 |
| L-v4 | validate: _rename_temporary_references | PPS:307 | SAME | — |
| L-v5 | validate: UOM whole number ("cannot be a fraction") | `positiveWhole` production qty (PR:69) | SAME | — |
| L-v6 | validate: validate_sales_orders | JSS:295-304 + PR:70 | SAME | — |
| L-v7 | validate: material_request_type clears from_warehouse | — | N/A | No type per line |
| L-v8 | validate: auto_reserve_stock → reserve_stock = 1 | Holds always on approval; review off = held at once (PM:165) | PARTLY | — |
| L-notval | NOT validated: qty 0, BOM of another item (B11) | qty > 0 (SCH:131, PR:69); the ArtWork must be the SOB's (JSS:294-296) | ERPNEXT-BUG | Keep ours |
| L-s1 | on_submit update_bin_qty (reserve RM per warehouse) | A complete sheet reserves nothing; approved job MR lines count as `wanted` (PSS) | PARTLY | — (owner: hold on approval) |
| L-s2 | on_submit SO Item.production_plan_qty | Pending computed live from the non-cancelled sheets, drafts included (JSS:233-241) | PARTLY | Keep ours (no double planning). WP5 shows "Planned Qty" on the Order |
| L-s3 | on_submit add_reference_to_raw_materials (M22) | — | DELIBERATE | No BOM |
| L-s4 | on_submit stock reservation | Holds on MR approval | PARTLY | — |
| L-c1 | on_cancel status Cancelled | Same | SAME | — |
| L-c2 | on_cancel deletes draft WOs | Refused while any Job Card of it is live (JSS:652) | PARTLY | Keep ours (stricter) |
| L-c3 | on_cancel update_bin_qty | Cancelling a Job Card cancels its JMD and frees holds (JDS:268-276) | SAME | — |
| L-c4 | on_cancel SO production_plan_qty | Cancelled sheets drop out of pending (`ne(status,'cancelled')`, JSS:234) | SAME | — |
| L-c5 | on_cancel cancels SREs | JMD cancelled with the card | SAME | — |
| L-c6 | Cancel refused while a submitted WO/MR/PO links it (M36) | "Can't cancel JS: Job Card X is made from it. Cancel it first." (JSS:652) | SAME | — |

### 5.2 Whitelisted methods

| Spec ref | ERPNext item | Our equivalent | Verdict | What to build |
|---|---|---|---|---|
| W1 | validate_sales_orders | JSS rowValues | SAME | — |
| W2 | get_open_sales_orders | ASM server list | PARTLY | WP3 |
| W3 | get_pending_material_requests | — | MISSING | WP10 |
| W4 | combine_so_items | — | PARTLY | — (F19) |
| W5 | get_items | ASM onSelect + rowValues | PARTLY | — |
| W6 | set_status | Lifecycle transitions | PARTLY | WP2 |
| W7 | make_work_order | JCS:138 generate + PJS:225 submit | PARTLY | — |
| W8 | make_material_request | JDS:103 createMr | PARTLY | — |
| W9 | get_sub_assembly_items | PPS starting steps | DELIBERATE | No BOM |
| W10 | download_raw_materials | — | MISSING | WP9 |
| W11 | get_bin_details | PSS projectedFor; RES lotsOf | PARTLY | — |
| W12 | get_so_details | ASM row facts | SAME | — |
| W13 | get_items_for_material_requests | JCS:560 materialList (calculated) | DELIBERATE | No BOM |
| W14 | get_item_data | — | DELIBERATE | No BOM |
| W15 | sales_order_query | ASM fetch | PARTLY | WP3 |
| W16 | make_stock_reservation_entries | JDS:126 reviewLines (approve holds) | PARTLY | — |
| W17 | cancel_stock_reservation_entries | JHS release; line reject | PARTLY | WP11 |
| W-guard | Permission guards, "Invalid {0}" | RequirePermission + scope; `idOf` checks every id | SAME | — |

### 5.3 Settings read

| Spec ref | ERPNext item | Our equivalent | Verdict | What to build |
|---|---|---|---|---|
| ST1 | Stock Settings.enable_stock_reservation | Holds always on | PARTLY | — |
| ST2 | Stock Settings.auto_reserve_stock | `production.demand_review` off = held at once (PM:165) | PARTLY | — |
| ST3 | Manufacturing Settings.overproduction_percentage_for_work_order | `production.max_over_order` in **pieces** (PM:64) | PARTLY | Optional: a % form of the same setting |
| ST4 | Company default WIP / FG / scrap warehouses | Location kinds wip/fg; `manufacturing.scrap_item` | PARTLY | — |
| ST5 | Item.lead_time_days → MR schedule_date | Policy `lead_time_days` and `DEFAULT_LEAD_DAYS` (MRP only); MR Required By = delivery date | PARTLY | WP8 setting (F2.7-20) |
| ST6 | Item default MR type, min_order_qty, safety_stock, purchase_uom, is_sub_contracted, default_bom | Policies moq/safety/pack; `items.purchase_uom`; no BOM, no default MR type | PARTLY | — |
| ST7 | Item Default.default_warehouse / default_supplier | `item_group_defaults.default_warehouse_id`; storage policy issue place | PARTLY | — |
| ST8 | UOM.must_be_whole_number → ceil | Unit decimals (`unitsOf().decimals`, `lotOf` ceil, mrp-rules:43-48) | SAME | — |
| ST9 | BOM track_semi_finished_goods / default_source_warehouse | — | DELIBERATE | No BOM |

### 5.4 Messages

| Spec ref | ERPNext item | Our equivalent | Verdict | What to build |
|---|---|---|---|---|
| M1 | "No items are available in the sales order {0} for production" | "{Row}: nothing is pending (all of it is planned on other Job Sheets)" (PR:70) | SAME | — |
| M2 | "…in sales orders {0}…" (several) | Per-row message | SAME | — |
| M3 | "Sales orders are not available for production" | ASM empty list | PARTLY | WP3: say exactly this when nothing is pending |
| M4 | "Please fill the Sales Orders table" | "A Job Sheet needs at least one artwork (rows)" (JSS:281) | SAME | — |
| M5 | "Please fill the Material Requests table" | — | MISSING | WP10 |
| M6 | "{0} created" with list link | "{GJ}: its Job Cards are made" (GangJobDoc.jsx:63); Job Card toast | SAME | — |
| M7 | "No Work Orders were created" | "{JS} already has Job Card {JC} ({status})" (JCS:144) | SAME | — |
| M8 | "No Purchase Orders were created" (almost always) | Nothing said | ERPNEXT-BUG | Keep ours |
| M9 | "Item {0} is not a subcontracted item" | — | DELIBERATE | No BOM |
| M10 | "All items are already requested" | "{JC}'s MR {JMD} is already made" (JDS:109) | SAME | — |
| M11 | "{0} created" (MR links) | Create MR toast with its number (PPD) | SAME | — |
| M12 | "No material request created" (unreachable) | — | N/A | Dead code |
| M13 | "Row #{0}: Please select the Sub Assembly Warehouse" | — | DELIBERATE | No BOM |
| M14 | "Row #{0}: Please select Item Code in Assembly Items" | — | DELIBERATE | No BOM |
| M15 | "Row #{0}: Please select the BOM No in Assembly Items" | — | DELIBERATE | No BOM |
| M16 | "Since 'Track Semi Finished Goods' is enabled…" | — | DELIBERATE | No BOM |
| M17 | "As there are sufficient Sub Assembly Items…" | — | DELIBERATE | No BOM (also B6) |
| M18 | "Items to Manufacture are required to pull the Raw Materials…" | "{JC} has no material worked out yet" (JDS:107) | SAME | — |
| M19 | "For row {0}: Enter Planned Qty" | `positiveWhole` "…the production quantity" (PR:69) | SAME | — |
| M20 | "As there are sufficient raw materials, Material Request is not required…" | Review "Nothing to buy"; MRP "Usable stock covers what jobs need" (mrp-rules:68) | PARTLY | — |
| M21 | "UOM Conversion factor ({0} -> {1}) not found for item: {2}" | "{item} is kept in {uom} (or …), not {uom}" (JCS:596) | SAME | — |
| M22 | "Sub assembly item references are missing…" | — | DELIBERATE | No BOM |
| M23 | "Stock Reservation Entries Created" | Approval toast | PARTLY | — |
| M24 | "Row #{0}: Stock not available to reserve for the Item {1} in Warehouse {2}." | A partial hold; the shortage shows as To RFQ | PARTLY | — |
| M25 | "Stock has been unreserved for work order {0}." (wrong word) | — | ERPNEXT-BUG | If WP11 is built: "Stock has been unreserved for {Job Card}" |
| M26 | "Select the Warehouse" | — | N/A | No for_warehouse |
| M27 | "Please enter Item first" | — | DELIBERATE | No BOM |
| M28 | "Do you want to submit the material request" | — | PARTLY | — (D6) |
| M29 | "Work Order quantity after process loss {3} exceeds the remaining allowed quantity {4}." | "{Row}: at most {n} ({pending} pending + {maxOver})" (PR:72) | SAME | — |
| M30 | "Work Order must reference only one Production Plan row." | A Job Card has exactly one sheet (`job_cards.sheet_id` not null, FK) | SAME | — |
| M31 | "Work Order must reference a row in Production Plan {0}." | Same FK | SAME | — |
| M32 | "Quantity cannot be greater than {0} for Item {1}" | "no more than the {q} the Job Card asks can be approved" (JDS:154) | SAME | — |
| M33 | "Sales Order {0} is not available for production" | Closed order (JSS:300), on-hold refusal (JSS:302), cancelled (JSS:299) | SAME | — |
| M34 | "Invalid {0}" | `idOf` messages | SAME | — |
| M35 | "Default BOM for {0} not found" | — | DELIBERATE | No BOM |
| M36 | "Cannot delete or cancel because Production Plan {0} is linked with {1} {2}" | JSS:652 | SAME | — |
| M37 | "Row #1: Not allowed to change Planned Start Date after submission…" | Plan locked: "its plan is locked once it goes to production" (PPS:234); no date field | PARTLY | WP1 |
| M38 | Reservation JS messages (select items, nothing to unreserve, freeze texts) | LSP messages | PARTLY | — |
| M39 | "Item {0}: {1} qty produced. " | — | MISSING | WP2 progress bar title |

## 6. Algorithms

| Spec ref | ERPNext item | Our equivalent | Verdict | What to build |
|---|---|---|---|---|
| 6.1 | Temp-name re-link of sub rows | PPS:307 | SAME | — |
| 6.2-a | Get SO: submitted, not Stopped/Closed, company | Live orders only (not cancelled, closed, held); plant (JSS:298-303) | SAME | — |
| 6.2-b | Get SO: soi.qty > production_plan_qty | pendingOf > 0 (PR:62) | SAME | — |
| 6.2-c | Get SO: transaction date from/to | — | MISSING | WP3 |
| 6.2-d | Get SO: delivery date from/to | — | MISSING | WP3 |
| 6.2-e | Get SO: customer / project / status / item filters | Search text; no project | PARTLY | WP3 |
| 6.2-f | Get SO: active BOM exists (uncorrelated subquery bug) | The ArtWork must be approved to complete (JSS:477-481) | ERPNEXT-BUG | Keep ours: a row needs its own approved ArtWork |
| 6.2-g | add_so_in_table (date, customer, base_grand_total), M3 when none | ASM rows (SOB, client, product, paper, GSM, batches, total, pending) | PARTLY | WP3 |
| 6.3 | Get Material Request (Manufacture MRs with qty > ordered) | — | MISSING | WP10 |
| 6.4.1-a | get_so_items: qty = stock_qty − stock_reserved_qty; pending = qty − max(wo_qty, delivered) | pending = qty − closed − Σ max(completed, production) of other sheets (PR:58) | PARTLY | Optional: also net FG stock already kept for the order (FG Stock) |
| 6.4.1-b | SO lines not filtered by production_plan_qty (re-fetched) | Pending per order and batch, checked on save | ERPNEXT-BUG | Keep ours |
| 6.4.1-c | Packed (bundle) items | — | N/A | No bundles |
| 6.4.2 | get_mr_items | — | MISSING | WP10 |
| 6.4.3-a | add_items: skip rows with 0 pending | Refused with message (PR:70) | SAME | — |
| 6.4.3-b | Items without BOM silently skipped | An unapproved ArtWork is refused with a message (JSS:481) | ERPNEXT-BUG | Keep ours (tells the user) |
| 6.4.3-c | planned_start_date = now() on fetched rows | — | MISSING | WP1 |
| 6.4.3-d | Consolidation by BOM + references | — | PARTLY | — (F19) |
| 6.4.4 | combine_so_items loses sales_order_item (B2) | — | ERPNEXT-BUG | Nothing to copy |
| 6.5-a | Sub-assembly explosion, netting vs projected, levels, group warehouse | Steps from routing, stage sheet/piece, gang branches (PPS) | DELIBERATE | No BOM |
| 6.5-b | combine_subassembly_items | — | DELIBERATE | No BOM |
| 6.5-c | Default supplier for Subcontract rows | The outside machine's job worker | DELIBERATE | — |
| 6.6.1-a | Warehouse list expansion (group → children; drop for_warehouse) | Plant's places (RES lotsOf); MRP other plants | PARTLY | — |
| 6.6.1-b | Rows from po_items + "Material Request" sub rows; include_exploded forced | — | DELIBERATE | No BOM |
| 6.6.1-c | Grouping per Sales Order (one RM row per SO, item) | Demand lines per order for product-scope lines, shared for sheet lines (SCH:379 scope/order_number) | SAME | — |
| 6.6.1-d | Warehouse sticks after the first item (B8) | — | ERPNEXT-BUG | Nothing to copy |
| 6.6.2-3 | get_exploded_items / get_subitems / get_raw_materials_of_sub_assembly_items | Paper sheets = ceil((sheets + wastage) ÷ cut) (PR:44); ink from PDF; typed lines | DELIBERATE | No BOM |
| 6.6.4-a | Safety stock subtracted when include_safety_stock | MRP required = wanted + safety (mrp-rules:53) | PARTLY | WP8 |
| 6.6.4-b | Projected (max 0) netted when "Consider Projected Qty (RM)" | Review nets free stock; PSS projection | PARTLY | WP8 |
| 6.6.4-c | `consumed` per (item, warehouse) across rows | Holds queue by first held / need date (RES:39-41) | PARTLY | — |
| 6.6.4-d | Purchase UOM conversion / M21 | `toStockUnits` | SAME | — |
| 6.6.4-e | Ceil in the stock unit, so the purchase unit stays fractional (B3) | `lotOf` rounds to unit decimals and whole packs (mrp-rules:43) | ERPNEXT-BUG | Keep ours; if WP8 shows a purchase-unit qty, ceil in that unit |
| 6.6.4-f | `_quantity_in_purchase_uom` (MOQ raise) | `lotOf` max(short, moq) | SAME | — |
| 6.6.5 | MOQ pass per (item, warehouse, type, supplier) by Sales Order surplus | MRP: one Buy per item and plant, MOQ and pack (mrp-rules:84-91) | PARTLY | — |
| 6.6.6 | Transfer split from source warehouses (pick-list locations) | MRP Transfer (another plant / issue place); Review picks lots and places | PARTLY | — |
| 6.7-a | reload: unsaved edits ignored | PPD: "Save the plan first" (PPD:469) | SAME | — |
| 6.7-b | One WO per plan row | One Job Card per sheet; one PJC per product under a ganged card (JCS:176) | PARTLY | — (owner) |
| 6.7-c | WOs created Draft | Job Card created open | SAME | — |
| 6.7-d | qty = pending (planned − submitted WO qty) | Card rows = sheet rows' production qty | SAME | — |
| 6.7-e | WIP/FG/scrap from Company defaults | Plant locations by kind | PARTLY | — |
| 6.7-f | use_multi_level_bom | — | DELIBERATE | No BOM |
| 6.7-g | planned_start_date copied to WO | — | MISSING | WP1 |
| 6.7-h | project copied | — | N/A | No Projects |
| 6.7-i | reserve_stock inherited | The holds are the Job Card's own MR | SAME | — |
| 6.7-j | Sub-assembly WOs (schedule_date = FG date) | — | DELIBERATE | No BOM |
| 6.7-k | Subcontract PO (crashes, B1) | Job work challan per outside Operation Card (job-work.service.ts:216) | ERPNEXT-BUG | Keep ours |
| 6.7-l | Draft WOs not counted → duplicates (B12) | Second card refused (JCS:144) | ERPNEXT-BUG | Keep ours |
| 6.7-m | OverProductionError swallowed, no WO, no message | Over-plan refused with a message (PR:72) | ERPNEXT-BUG | Keep ours |
| 6.7-n | SO/MR links copied to WO | `job_card_rows.order_id`, `sob_id` | SAME | — |
| 6.8-a | One MR per (sales order, type) | One MR per Job Card | DELIBERATE | Owner: one MR per Job Card through Review |
| 6.8-b | q = quantity − requested_qty | The extra asked after approval waits on Review (approved part stays) (JDS:157) | SAME | — |
| 6.8-c | schedule_date = row date or today + lead_time_days | Delivery date (JDS:117) | PARTLY | WP8 setting |
| 6.8-d | Submit or leave Draft | Always to Review | PARTLY | — |
| 6.8-e | validate_pp_qty cap (M32) | JDS:154 | SAME | — |
| 6.8-f | requested_qty ± on MR submit/cancel; plan status | The MR is the plan line; cancel returns it to draft (JMD restore) | SAME | — |
| 6.8-g | Duplicate draft MRs (B12) | Refused (JDS:109) | ERPNEXT-BUG | Keep ours |
| 6.8-h | Button hidden at "Material Requested", so the remaining rows can't be requested | A later item on an approved MR waits on Review | ERPNEXT-BUG | Keep ours |
| 6.9-a | Close → reservation released | JHS release | SAME | — |
| 6.9-b | Server allows MR/WO on a Closed plan (B16) | Checked on the server (JDS:105, PJS:227) | ERPNEXT-BUG | Keep ours |
| 6.9-c | Re-open → status recalculated, reservation back | JHS restore | SAME | — |
| 6.10.1 | Pending WO qty (submitted WOs, process loss) | Card made or not (JSS:885) | PARTLY | — |
| 6.10.2 | ordered_qty on plan rows | Not stored | PARTLY | WP5 |
| 6.10.3 | produced_qty / pending_qty / total_produced_qty from Manufacture entries | Receipts update the job, not the sheet or order | PARTLY | WP5 |
| 6.10.4 | wo_produced_qty / received_qty (sub) | Operation Card good / job work inward | DELIBERATE | — |
| 6.10.5-a | SO Item production_plan_qty (consolidated plans never set it, B2a) | Live pending (PR:62) | PARTLY | WP5 shows "Planned Qty" on the Order |
| 6.10.5-b | SO Item work_order_qty | JCS:943 counts completed cards only | PARTLY | WP5: submitted, not-closed cards |
| 6.10.6-a | Bin.reserved_qty_for_production_plan (RM) | PSS `wanted` (approved job MR lines); waiting ones shown, not subtracted | PARTLY | — |
| 6.10.6-b | Bin reserved for sub-assemblies | — | DELIBERATE | No BOM |
| 6.10.6-c | Non-stock RM reservation never released (B13) | — | ERPNEXT-BUG | Nothing to copy |
| 6.11-a | SRE per row with available check | Holds per approved MR line, firm, queued (RES) | PARTLY | — |
| 6.11-b | Plan SREs moved to the WO on WO submit | Holds already belong to the Job Card's MR | SAME | — |
| 6.11-c | Sub SRE on the FG row (B4) | — | ERPNEXT-BUG | Nothing to copy |
| 6.12-a | Download CSV (13 columns, extra warehouse lines) | — | MISSING | WP9 |
| 6.12-b | CSV double netting, mixed units, blank Planned Qty, shifted lines (B7) | — | ERPNEXT-BUG | WP9 avoids them |
| 6.13-a | validate_sales_orders | JSS rowValues | SAME | — |
| 6.13-b | sales_order_query: no customer/status filter, closed SOs offered | Closed, held and cancelled are excluded | ERPNEXT-BUG | Keep ours |
| 6.13-c | get_bin_details (warehouse + children) | PSS / RES lotsOf | PARTLY | — |
| 6.13-d | get_so_details | ASM facts | SAME | — |
| 6.13-e | get_item_data | — | DELIBERATE | No BOM |
| 6.14 | SO → Production Plan (`make_production_plan`, M33) | — | MISSING | WP4 |

## 7. Hooks into other documents

| Spec ref | ERPNext item | Our equivalent | Verdict | What to build |
|---|---|---|---|---|
| H1 | Plan submit/cancel → SO Item.production_plan_qty | Live pending | PARTLY | WP5 |
| H2 | Plan submit/cancel/close/reopen/complete → Bin reserved_for_plan | PSS wanted; JHS | PARTLY | — |
| H3 | Plan submit → MR Plan Item.sub_assembly_item_reference | — | DELIBERATE | No BOM |
| H4 | Plan submit/cancel → SRE create/cancel | MR approval holds; JMD cancel | PARTLY | — |
| H5 | Plan cancel deletes draft WOs | Cancel refused while a card is live | PARTLY | Keep ours |
| H6 | make_work_order inserts draft WOs/POs | Create Job Card (open) | PARTLY | — |
| H7 | make_material_request inserts MRs | Create MR (JMD → pending_approval) | PARTLY | — |
| H8 | WO before_submit cap vs plan row (M29) | Sheet row cap at save (PR:72); card increase check (JCS:774) | SAME | — |
| H9 | WO submit/cancel/close → plan ordered_qty, status, bins, SO work_order_qty, MR ordered_qty | Job Card lifecycle; MR per_ordered via progress queue (MRS:51) | PARTLY | WP2, WP5 |
| H10 | Manufacture entry → plan produced/pending/total, sub wo_produced | Receipts → job progress only | PARTLY | WP5 |
| H11 | MR validate cap (M32) | JDS:154 | SAME | — |
| H12 | MR submit/cancel → requested_qty, status | The same document | SAME | — |
| H13 | Subcontract PO submit → sub received_qty | Job work inward | DELIBERATE | — |
| H14 | Subcontracting Order from plan PO (reserve, SRE transfer) | — | DELIBERATE | No BOM |

## 8. Reports

### 8.1 Production Plan Summary

| Spec ref | ERPNext item | Our equivalent | Verdict | What to build |
|---|---|---|---|---|
| R8.1-open | Opened from View › Production Plan Summary | Product-Wise Progress per order (PPR), not per plan | PARTLY | WP6 |
| R8.1-filter | Filter production_plan (reqd, submitted) | — | MISSING | WP6: filter "Job Sheet" (complete only) |
| R8.1-c1 | Finished Good | Product (job_card_rows.product_name) | PARTLY | WP6 |
| R8.1-c2 | Item Name | — | PARTLY | WP6 |
| R8.1-c3 | Sales Order | Order number | PARTLY | WP6 |
| R8.1-c4 | Document Type | — | MISSING | WP6: Job Card / Operation Card / Job Work Challan |
| R8.1-c5 | Document Name | — | MISSING | WP6 |
| R8.1-c6 | BOM Level | Step seq / stage | DELIBERATE | WP6 shows "Step" instead |
| R8.1-c7 | Order Qty | Production qty | PARTLY | WP6 |
| R8.1-c8 | Produced / Received Qty | Received pieces (PJD) | PARTLY | WP6 |
| R8.1-c9 | Pending Qty | — | MISSING | WP6 |
| R8.1-fmt | item_code red when pending > 0 else green | — | MISSING | WP6 |
| R8.1-rows | FG lines per WO, total line, sub lines (WO/PO) indented | Jobs report (MRR:52) per Work Order; Operations report (MRR:101) | PARTLY | WP6 |
| R8.1-B9 | Row without a submitted WO shows pending 0 | — | ERPNEXT-BUG | WP6: pending = order qty when nothing is made yet |

### 8.2 Production Planning Report

| Spec ref | ERPNext item | Our equivalent | Verdict | What to build |
|---|---|---|---|---|
| R8.2-where | Script report, ref Work Order, roles Mfg User / Stock User / Mfg Manager | Material Availability Report: **backend only** (`/job-card-generate/:id/availability`, JAS); no screen | PARTLY | WP7: screen under Manufacturing › Reports |
| R8.2-f1 | Company (reqd) | Plant scope | PARTLY | WP7 |
| R8.2-f2 | Based On (Sales Order / Material Request / Work Order) | Per Job Card only | PARTLY | WP7: Based On Order / Work Order |
| R8.2-f3 | Document Name (multi) | One Job Card | PARTLY | WP7 |
| R8.2-f4 | Raw Material Warehouse | Plant places (all) | PARTLY | WP7 |
| R8.2-f5 | Order By (Delivery Date / Total Amount / Required Date / Planned Start Date) | — | MISSING | WP7 (Delivery Date, Planned Start Date; no amount, no cost) |
| R8.2-f6 | Include Sub-assembly Raw Materials | — | DELIBERATE | No BOM |
| R8.2-c1 | ID | Job Card | PARTLY | WP7 |
| R8.2-c2 | Item Code | — | PARTLY | WP7 (product) |
| R8.2-c3 | Item Name | — | PARTLY | WP7 |
| R8.2-c4 | Warehouse (for_warehouse) | — | MISSING | WP7 |
| R8.2-c5 | Order Qty | — | MISSING | WP7 |
| R8.2-c6 | Available (FG qty for the order) | — | MISSING | WP7: FG stock kept for the order |
| R8.2-c7 | {Order By} column | — | MISSING | WP7 |
| R8.2-c8 | Raw Material Code | JAS itemCode | SAME | — |
| R8.2-c9 | Raw Material Name | JAS itemName | SAME | — |
| R8.2-c10 | Warehouse (RM) | JAS places (eligible by location) | SAME | — |
| R8.2-c11 | Required Qty | JAS required / stillNeeded | SAME | — |
| R8.2-c12 | Allotted Qty | JAS heldForThisJob + free | PARTLY | WP7 |
| R8.2-c13 | Expected Arrival Date | JAS incomingLines.expectedOn | SAME | — |
| R8.2-c14 | Arrival Quantity | JAS incomingLines.quantity (per PO line) | SAME | — |
| R8.2-fmt | Red name when short (FG and RM) | JAS state short / waiting_supply | PARTLY | WP7 colours |
| R8.2-k1 | Orders by basis (WO open, SO not delivered, MR per_ordered < 100) | — | PARTLY | WP7 |
| R8.2-k2 | RM per unit from BOM explosion | Demand lines | DELIBERATE | No BOM |
| R8.2-k3 | Allot bins in order across orders | Firm holds queue (RES) | PARTLY | — |
| R8.2-weak | Arrival Quantity from an arbitrary PO line, ignores received | Each PO line's open qty, listed | ERPNEXT-BUG | Keep ours |

### 8.3 Other reports

| Spec ref | ERPNext item | Our equivalent | Verdict | What to build |
|---|---|---|---|---|
| R8.3-mrp | Material Requirements Planning Report (not linked) | MRP page (planning.service.ts run/latest) | PARTLY | Part D |
| R8.3-bom | BOM Stock Analysis | — | DELIBERATE | No BOM |
| R8.3-res | Reserved Stock (from reservation buttons) | Hold history | PARTLY | WP11 |

## 10. ERPNext bugs (how ours behaves)

| Spec ref | ERPNext item | Our equivalent | Verdict | What to build |
|---|---|---|---|---|
| B1 | Subcontract row crashes Create WO/PO | Job work challan per outside step works on its own | ERPNEXT-BUG | — |
| B2 | Consolidate after rows exist drops sales_order_item | No consolidation | ERPNEXT-BUG | — |
| B2a | Consolidated plans never set production_plan_qty (double planning) | Pending live from all non-cancelled sheets | ERPNEXT-BUG | — |
| B3 | Purchase-UOM qty fractional | `lotOf` rounds | ERPNEXT-BUG | — |
| B4 | Sub SRE on the FG row | — | ERPNEXT-BUG | — |
| B5 | Sub netting only on the first row | — | ERPNEXT-BUG | — |
| B6 | Misleading "sufficient Sub Assembly" message | — | ERPNEXT-BUG | — |
| B7 | Download double nets, mixes units | — | ERPNEXT-BUG | WP9 must not |
| B8 | First item's warehouse reused | — | ERPNEXT-BUG | — |
| B9 | Summary pending 0 with no WO | — | ERPNEXT-BUG | WP6 must not |
| B10 | MR-type sub row still exploded | — | ERPNEXT-BUG | — |
| B11 | validate_data never called (0 qty, wrong BOM) | qty > 0; ArtWork must be the SOB's | ERPNEXT-BUG | — |
| B12 | Duplicate drafts of WO/MR/PO | Refused (JCS:144, JDS:109) | ERPNEXT-BUG | — |
| B13 | Non-stock RM reservation held until Completed | No non-stock items | ERPNEXT-BUG | — |
| B14 | Unreserve alert says "work order" | — | ERPNEXT-BUG | WP11 words |
| B15 | Dead code (`material_requirement`, `projected_qty_formula`, "Not Started", M12, always-true condition) | — | ERPNEXT-BUG | — |
| B16 | Create MR/WO allowed on a Closed plan | Server checks status | ERPNEXT-BUG | — |
| B17 | Sub supplier mandatory only in the browser | Server checks the job worker | ERPNEXT-BUG | — |

## 11. Rule index (R1–R36)

| Spec ref | ERPNext item | Our equivalent | Verdict | What to build |
|---|---|---|---|---|
| R1 | Naming MFG-PP-.YYYY.- | JS-{YYYY}-{####} | SAME | — |
| R2 | Only Manufacturing User | Rights | PARTLY | — |
| R3 | List hides Closed; Submitted = "Not Started" | Tabs | PARTLY | WP2 |
| R4 | Status machine | Per-document lifecycles | PARTLY | WP2 |
| R5 | Get Sales Orders filters | ASM search, live orders | PARTLY | WP3 |
| R6 | Get Material Request filters | — | MISSING | WP10 |
| R7 | Get Finished Goods from SO/MR, skip no-BOM | ASM + approved ArtWork | PARTLY | — |
| R8 | Consolidation by BOM + references | — | PARTLY | — |
| R9 | Pending = planned until production; total_planned | — | PARTLY | WP2, WP5 |
| R10 | Fraction check on planned qty | `positiveWhole` | SAME | — |
| R11 | Temp-name re-link | PPS:307 | SAME | — |
| R12 | Sub-assembly explosion etc. | — | DELIBERATE | — |
| R13 | Track Semi Finished Goods BOM skipped | — | DELIBERATE | — |
| R14 | RM calc: projected, safety, MOQ, purchase UOM, non-stock, paths | Calculation + Review + MRP | PARTLY | WP8 |
| R15 | Transfer split | MRP Transfer / Review lots | PARTLY | — |
| R16 | RM table replaced on each click | Demand lines replaced per calculation | SAME | — |
| R17 | on_submit steps | — | PARTLY | — |
| R18 | make_work_order | Create Job Card + Submit | PARTLY | WP1 for the date |
| R19 | Subcontract PO creation | Job work challan | DELIBERATE | — |
| R20 | make_material_request grouping, submit option, requested, cap | Create MR, one per Job Card | PARTLY | — |
| R21 | ordered/produced/pending/total updates | — | PARTLY | WP5 |
| R22 | SO production_plan_qty / work_order_qty | Live pending; productionOf | PARTLY | WP5 |
| R23 | Bin reserved_qty_for_production_plan | PSS wanted | PARTLY | — |
| R24 | WO cap vs plan row (M29) | PR:72 | SAME | — |
| R25 | Close / Re-open / Cancel / Amend | Job Card close/re-open; JS cancel/reopen | PARTLY | — |
| R26 | Planned start date → WO; not editable after submit | — | MISSING | WP1 |
| R27 | Stock reservation create/transfer/cancel | Holds | PARTLY | WP11 |
| R28 | Auto reserve stock setting | `production.demand_review` | PARTLY | — |
| R29 | Download CSV | — | MISSING | WP9 |
| R30 | get_bin_details | PSS/RES | PARTLY | — |
| R31 | All JS buttons/dialogs/queries/events | See section 4 | PARTLY | — |
| R32 | Production Plan Summary | Product-Wise Progress | PARTLY | WP6 |
| R33 | Production Planning Report | JAS backend only | PARTLY | WP7 |
| R34 | SO → Create Production Plan | — | MISSING | WP4 |
| R35 | on_discard → Cancelled | Cancel pending sheet | SAME | — |
| R36 | Product bundle rows | — | N/A | No bundles |

(Section 9 of the spec lists the test scenarios S1–S11. They are evidence for the rules above, not items, so they are not mapped on their own.)

---

## Summary count per verdict

| Verdict | Rows |
|---|---|
| SAME | 96 |
| PARTLY | 197 |
| MISSING | 47 |
| DELIBERATE | 85 |
| ERPNEXT-BUG | 45 |
| N/A | 64 |
| **Total** | **534** |

There are 534 rows. Spec §12 lists 161 fields; the 2.x tables map them all, with layout-only breaks marked N/A. Rows from the rule index (§11) repeat verdicts already given in sections 2 to 8, so the counts weigh some items twice.

Most PARTLY rows have the same **behaviour** on a different document (Job Sheet / Job Card / MR instead of one Production Plan). Their real gaps fall into WP1 to WP11 below.

## Ranked build list (MISSING and PARTLY, grouped into work packages)

Ranked by value to the owner's "same as ERPNext" goal and by what the earlier owner decisions (2026-12-01) already approved.

### WP1: Planned Start Date (rows F2.4-8, FN7, FN8, 6.4.3-c, 6.7-g, M37, R26)
- **DB:** `job_cards.planned_start_date timestamptz null` (migration 0235). Operation Cards already have `planned_start`/`planned_end`.
- **Backend:** PPS `save` accepts `plannedStartDate` while the card is open; default = now when the card is made (ERPNext fills now() on fetched rows). `MPS.planJob(from)` starts from `job_cards.planned_start_date` instead of now (MPS:180), and PJS:258 passes it. Locked after submit, with ERPNext's words: "Not allowed to change Planned Start Date after submission from {old} to {new}".
- **Frontend:** PPD "The job" section gets the field **Planned Start Date** (datetime). PJD shows **Planned Start Date / Planned End Date**: the end is the last Operation Card's planned_end.

### WP2: Plan status, totals, progress and connections on the Job Sheet (rows A1.1-*, A1.2, F5, F52-F56, S-*, E-progress, M39, L-v2)
- **DB:** `job_sheets.posting_date date not null default current_date`. Status is derived on read, not stored.
- **Backend:** a `planStatusOf(sheet)` rule: Draft = pending; Submitted = complete with no Job Card or an open one; Material Requested = its JMD is pending_approval/approved and the card is still open; In Process = card not_started/in_process/stopped; Completed = card completed; Closed = card closed; Cancelled. **Total Planned Qty** = Σ row production qty. **Total Produced Qty** = Σ receipt lines of its card(s). Add both to the list and detail reads (JSS list :876).
- **Frontend:** list indicators with ERPNext words and colours (Submitted shown as **Not Started** orange, Material Requested yellow, In Process orange, Completed green, Closed/Cancelled grey); the default list hides Closed. On the Job Sheet and PPD: a progress bar titled "Item {0}: {1} qty produced." Right-panel **Connections**: Work Order (Job Card), Material Request, Subcontract (job work challans), Reservation (holds).

### WP3: "Get Sales Orders" filters in the artwork picker (rows F7-F9, F12, F14-F18, F20-F21, F2.2-2, Q1, 6.2-c/d/e/g, M3, W2, W15)
- **Backend:** the artwork picker's list endpoint takes `customer`, `item_code` (product), `from_date`/`to_date` (order date), `from_delivery_date`/`to_delivery_date` (order_date + etc_days, or the Customer PO requested delivery) and `sales_order_status`.
- **Frontend:** ASM gets a **Filters** strip with ERPNext's labels: Item Code, Customer, Sales Order Status, From Date, To Date, From Delivery Date, To Delivery Date. Add columns **Sales Order Date** and **Delivery Date**. When nothing is listed, show "Sales orders are not available for production". The Job Sheet gets a read-only **Sales Orders** table: Sales Order, Sales Order Date, Customer, Status.

### WP4: Create ▸ Job Sheet from an Order (rows A1.4-so, 6.14, R34)
- **Backend:** `POST /job-sheet-preparation/from-order/:orderId` returns an unsaved draft: plant, the order's approved ArtWork, pending qty. If nothing is pending, or the order is held or closed, refuse with "Sales Order {0} is not available for production".
- **Frontend:** Order page (OrderDoc.jsx) and Customer PO page get a **Create ▸ Job Sheet** button that opens the Job Sheet form prefilled.

### WP5: Planned / ordered / produced / pending figures per order and per sheet row (rows F2.4-10/11/14, FN2, 6.10.2-3, 6.10.5, H1, H9, H10, R9, R21, R22)
- **Backend:** per sheet row and per Order: **Planned Qty** (Σ production qty of live sheets, as PR:62 already works out); **Ordered Qty** (= Work Order qty: production qty on submitted, not-closed Job Cards; fix `productionOf`, which counts completed cards only, JCS:943); **Produced Qty** (receipt lines); **Pending Qty** = planned − produced. Compute on read.
- **Frontend:** show these on the Job Sheet rows and in PPD "Products and artworks" (Pending Qty / Ordered Qty / Produced Qty), and on the Order page.

### WP6: Production Plan Summary report per Job Sheet (rows B-summary, R8.1-*, B9, R32)
- **Backend:** `GET /manufacturing/reports/plan-summary?jobSheetId=`. Filter **Production Plan** (Job Sheet, complete only). Columns **Finished Good, Item Name, Sales Order, Document Type, Document Name, Step** (instead of BOM Level), **Order Qty, Produced / Received Qty, Pending Qty**. Lines: the Job Card per product, a total line, then each Operation Card / Job Work Challan indented. Pending = order qty when nothing is made yet (fixes B9).
- **Frontend:** report page; the Job Sheet / PPD get a **View ▸ Production Plan Summary** link. Item colour: red while pending > 0, else green.

### WP7: Production Planning Report screen (material availability) (rows R8.2-*, R33)
- **Backend:** JAS already gives per Job Card: required, still needed, places, held for this job and for others, free, shortage, incoming with expected date. Extend it to several jobs. Filters: Company, **Based On** (Sales Order = Order, Work Order = Job Card), **Document Name**, **Raw Material Warehouse**, **Order By** (Delivery Date, Planned Start Date). Order columns: **ID, Item Code, Item Name, Warehouse, Order Qty, Available** (FG kept for the order).
- **Frontend:** Manufacturing › Reports gets **Production Planning Report** with ERPNext's columns: Raw Material Code, Raw Material Name, Warehouse, Required Qty, Allotted Qty, Expected Arrival Date, Arrival Quantity. Names turn red when short. Link it from the Job Card connections.

### WP8: Raw-material figures and options on the job's material list / MR (rows F43-F45, F51, F2.7-15/17/20/22/27/29/31/32, C2, 6.6.4-a/b, 6.8-c, ST5, R14)
- **Settings** (configuration over hardcoding, safe defaults as ERPNext): `production.mr_consider_projected_qty` (default true), `production.mr_include_safety_stock` (default false), `production.mr_consider_moq` (default false), `production.mr_required_by` = `delivery_date` (default) | `lead_time`.
- **Backend:** each demand line's read gains **Qty In Stock, Projected Qty, Reserved Qty for Production, Ordered Qty, Safety Stock, Minimum Order Quantity**, plus a net **Required Qty** = max(0, Reqd Qty − (projected − safety)), raised to the MOQ when the MOQ setting is on. The MR still asks the full need: the net figure only guides the Review's Buy.
- **Frontend:** PPD "Material for this job" gets the columns **Reqd Qty (BOM)** (word: "Reqd Qty"), **Projected Qty, Required Qty, Required By**, with the BIN Qty figures folded into a row detail.

### WP9: Download Required Materials (rows F38-F39, E-download, D2, W10, 6.12, R29)
- **Backend:** `GET /production-planning/:id/required-materials.csv?warehouses=`. Columns: Item Code, Item Name, Description, Stock UOM, Warehouse, Required Qty as per BOM (word: "Required Qty"), Projected Qty, Available Qty In Hand, Ordered Qty, Reserved Qty for Production, Safety Stock, Required Qty. Use stock units only, net once, and give every line its own columns (avoid B7).
- **Frontend:** PPD "Preview Required Materials" button **Download Required Materials** opens the dialog "Select Warehouses to get Stock for Materials Planning" (default: the plant's issue place).

### WP10: Material Request as a demand source (rows F3, F10, F22-F24, F2.3-*, F2.4-19/20, E-getmr, Q4, 6.3, 6.4.2, M5, W3, R6)
- Needs a make-to-stock request first: an MR type **Manufacture** asking a finished product with no customer order. **Owner question** whether making for stock is wanted. If yes: JS rows may point at an MR line instead of an order; "Get Material Request" lists submitted Manufacture MRs with qty > ordered; message "Please fill the Material Requests table".

### WP11: Reservation views on the plan (rows F6, B-unresrm, B-seerm, D4, D5, W17, M25, R27, R8.3-res)
- **Backend:** already present (JHS release/restore, hold history). Add a per-line unreserve: release one MR line's hold with a reason. Message: "Stock has been unreserved for {Job Card}".
- **Frontend:** in the Production Planning connections: **Reserved Stock** (hold history filtered to the job) and **Unreserve** (dialog with SRE-like rows: Item, Warehouse, Qty). Read-only "Reserve Stock: on approval" label.

### WP12: Small items
- Show the Order's status in the Sales Orders summary (F2.2-6).
- Show UOM on rows (F2.4-6).
- Show "Revision n" (A1-submit, F58).
- Show a per-line "Type" word (From stock / Purchase / Material Transfer) on MR lines (F2.7-4).
- Optional % form of the over-plan allowance (ST3).
- Optionally net FG stock already kept for the order out of pending (6.4.1-a).

### WP13 (deliberately not built): consolidation (F19, R8)
- A gang sheet already prints two orders of the same product together, so nothing to build. Kept PARTLY for the record.

### WP14 (low): Form tour (A1.3)
- A 6-step first-use tour on the Job Sheet form, using ERPNext's step texts adapted: Get Items From → orders, Get Sales Orders, Get Finished Goods, Items, materials, outside steps.
