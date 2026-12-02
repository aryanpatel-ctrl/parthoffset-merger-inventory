# SPEC-A — Production Plan (ERPNext v16.37), complete specification

Part code **SPEC-A**. Scope: the **Production Plan** document, all its child tables, every whitelisted method, how quantities are kept up to date by Work Orders / Material Requests / Purchase Orders / Stock Entries, stock reservation, and the two reports that belong to it (Production Plan Summary, Production Planning Report).

## 0. Sources, method, conventions

- Code read: `apps/erpnext/erpnext/manufacturing/doctype/production_plan/` (`production_plan.json` 473 lines, `.py` 2493, `.js` 749, `_list.js`, `_dashboard.py`, `work_order_quantities.py` 143), the 7 child doctypes, `public/js/stock_reservation.js`, and the hooks in `work_order.py`, `material_request.py`, `purchase_order.py`, `bin.py`, `stock_reservation_entry.py`, `sales_order.py`, `subcontracting_order.py`, `controllers/status_updater.py`; reports `production_plan_summary`, `production_planning_report`. Paths below are relative to `apps/erpnext/erpnext/`; `pp.py` = `manufacturing/doctype/production_plan/production_plan.py`, `pp.js` = its `.js`, `woq.py` = `production_plan/work_order_quantities.py`, `wo.py` = `manufacturing/doctype/work_order/work_order.py`.
- Note: the installed erpnext app reports `__version__ = 16.37.0`; its git tree carries extra local commits (it is a fork). `work_order_quantities.py`, `_authorize_mr_request` and the MOQ helpers (`_apply_minimum_order_qty` …) are part of this running code and are specified as found.
- Every scenario ran on `test.localhost` inside one DB transaction with meddevice_suite doc-event hooks stripped in-process, then `frappe.db.rollback()`. After all runs a fresh process confirmed: 0 `SPEC-A%` items, naming series unchanged (`MFG-PP-2026-` = 33, `SAL-ORD-2026-` = 484, `MFG-WO-2026-` = 209, `MAT-MR-2026-` = 639). Scripts: `/private/tmp/claude-501/-Users-aryanpatel-Desktop-parthoffset-platform/86c906b5-4f65-44cb-b9a5-3819a4aa3fbd/scratchpad/specA/` (`fx.py` fixtures, `s1.py` … `s11.py`).
- Test masters (created inside each transaction, rolled back): company `MedDevice Test Company` (abbr MTC); warehouses Stores - MTC (STO), Finished Goods - MTC (FG), Work In Progress - MTC (WIP), Test Store 0232bea88e - MTC (T1), Test Store 21213bc4b1 - MTC (T2), group All Warehouses - MTC.
  - `SPEC-A FG1` BOM: SUB1 ×2, RM2 ×3, NS1 ×1 (qty 1). `SPEC-A SUB1` BOM: SUB2 ×1, RM1 ×2. `SPEC-A SUB2` BOM: RM3 ×4. `SPEC-A FG2` BOM: RM1 ×5. All UOM Nos (Nos must_be_whole_number = 1).
  - RM2: purchase UOM **Box** (1 Box = 10 Nos, Box must_be_whole_number = 1), min_order_qty 50, safety_stock 20. NS1: non-stock item. RM3 default warehouse T1 (in S6).
  - `SPEC-A SUBC` subcontracted sub-assembly (BOM: RM1 ×1, service item `SPEC-A SVC`, Subcontracting BOM), `SPEC-A FG3` BOM: SUBC ×2, RM2 ×1.
- Marks: **VERIFIED (Sn)** = observed in scenario Sn (section 9); **CODE-ONLY** = read from code, not run (mostly browser-only JS).
- Sandbox has 3 non-standard custom fields from meddevice_suite (`Material Request Plan Item-mds_not_counted_qty`, `Production Plan Item-mds_sales_forecast`, `-mds_sales_forecast_item`). They are NOT ERPNext and are excluded from this spec.

---

## 1. Doctype overview

| Property | Value |
|---|---|
| Module | Manufacturing |
| Naming | `autoname: naming_series:`; only series option `MFG-PP-.YYYY.-` (e.g. `MFG-PP-2026-00034`, VERIFIED S1) |
| Submittable | yes (`is_submittable: 1`); docstatus 0 Draft → 1 Submitted → 2 Cancelled; amend allowed (`amended_from`, amended name `MFG-PP-2026-00034-1`, VERIFIED S8) |
| Permissions (JSON) | one rule: role **Manufacturing User** — read, write, create, delete, submit, cancel, amend, print, email, share. No other roles. |
| Sort | `creation ASC` (sort_field creation, sort_order ASC) |
| Icon | `fa fa-calendar`; `document_type: Document`; `grid_page_length: 50`; `index_web_pages_for_search: 1` |
| Title | none set (list hides the name column, see 1.1) |
| Track changes | not set on parent |

### 1.1 List view (`production_plan_list.js`) — CODE-ONLY
- `hide_name_column: true`; `add_fields: ["status"]`.
- Default list filter: `status != Closed` (closed plans hidden unless filter removed).
- Indicator (label, colour, filter):
  - status **Submitted** → label **"Not Started"**, orange, filter `status,=,Submitted`.
  - otherwise label = status, colour: Draft red; In Process orange; Completed green; Material Requested yellow; Cancelled gray; Closed grey; filter `status,=,<status>`.
  - (Status option "Not Started" exists in the Select but no code ever writes it; it is only a display label for Submitted.)
- In-list-view columns (from JSON `in_list_view`): company, get_items_from, posting_date, item_code, customer.

### 1.2 Dashboard / Connections (`production_plan_dashboard.py`)
- Link fieldname `production_plan` on: **Transactions**: Work Order, Material Request; **Subcontract**: Purchase Order; **Reservation**: Stock Reservation Entry (non-standard fieldname `voucher_no`).
- Counts therefore come from `Work Order.production_plan`, `Material Request Item.production_plan`, `Purchase Order Item.production_plan`, `Stock Reservation Entry.voucher_no`.

### 1.3 Form tour (`pp.js:710-749`) — CODE-ONLY
Steps (fieldname → title → text):
1. get_items_from → "Get Items From" → "Select whether to get items from a Sales Order or a Material Request. For now select <b>Sales Order</b>.\n A Production Plan can also be created manually where you can select the Items to manufacture."
2. get_sales_orders → "Get Sales Orders" → "Click on Get Sales Orders to fetch sales orders based on the above filters."
3. get_items → "Get Finished Goods for Manufacture" → "Click on 'Get Finished Goods for Manufacture' to fetch the items from the above Sales Orders. Items only for which a BOM is present will be fetched."
4. po_items → "Finished Goods" → "On expanding a row in the Items to Manufacture table, you'll see an option to 'Include Exploded Items'. Ticking this includes raw materials of the sub-assembly items in the production process."
5. include_non_stock_items → "Include Non Stock Items" → "To include non-stock items in the material request planning. i.e. Items for which 'Maintain Stock' checkbox is unticked."
6. include_subcontracted_items → "Include Subcontracted Items" → "To add subcontracted Item's raw materials if include exploded items is disabled."

### 1.4 Other entry points
- **Sales Order → Create → Production Plan** (`selling/doctype/sales_order/sales_order.js:1067`): shown when `frappe.model.can_create("Production Plan") && !doc.is_subcontracted` (inside the SO's submitted/open button block). Calls `erpnext.selling.doctype.sales_order.sales_order.make_production_plan` via `open_mapped_doc` (algorithm 6.14). VERIFIED S1.
- Work Order, Material Request, Purchase Order rows carry read-only back-links `production_plan` (+ `production_plan_item`, `production_plan_sub_assembly_item`, `material_request_plan_item`).

---

## 2. Fields (every field, in form order)

Column meanings: `reqd`/`ro`/`hidden`/`on_submit` (= allow_on_submit)/`in_list` = 1 when set. "dep" = depends_on, "mandatory" = mandatory_depends_on. "other props" lists every other JSON property (no_copy, print_hide, columns, fetch_from, collapsible, …).

### 2.0 Layout of the Production Plan form (how sections read on screen)

1. **(top, no label)**: Naming Series, Company, Get Items From | Posting Date, Reserve Stock (Reserve Stock is hidden by JS unless Stock Settings › Enable Stock Reservation is on).
2. **Filters** (collapsible, open while new; shown only when Get Items From is set): Item Code, Customer*, Warehouse**, Project*, Sales Order Status* | From Date, To Date, From Delivery Date*, To Delivery Date*. (*only for Sales Order, **only for Material Request).
3. **Sales Orders** (only for Sales Order; collapsible, open while new): Consolidate Sales Order Items, [Get Sales Orders], Sales Orders table.
4. **Material Request Detail** (only for Material Request; collapsible, open while new): [Get Material Request], Material Requests table.
5. **Select Items to Manufacture**: [Get Finished Goods] (only when Get Items From is set and draft), Assembly Items table (`po_items`, mandatory).
6. hidden section: Production Plan Item Reference table (hidden).
7. **Sub Assembly Items**: Sub Assembly Warehouse | Consider Projected Qty in Calculation, Consolidate Sub Assembly Items, [Get Sub Assembly Items] (only when po_items has rows and draft); then the sub-assembly table (no label).
8. **Preview Required Materials** (collapsible): [Download Required Materials] (only after first save).
9. **For Raw Materials**: Include Non Stock Items, Include Subcontracted Items, Consider Minimum Order Qty, Include Safety Stock in Required Qty Calculation, Consider Projected Qty in Calculation (RM) | For Warehouse, [Get Items for Purchase Only], [Get Items for Purchase / Transfer]; then Raw Materials table (`mr_items`).
10. **Other Details** (collapsible): Total Planned Qty, Total Produced Qty | Status, Warehouses (hidden), Amended From.

Child-grid rules set by JS `setup`: `sub_assembly_items` and `mr_items` have **cannot_add_rows = true** (rows only come from the buttons; rows can still be edited/deleted).

### 2.1 `Production Plan` (doctype) — 58 fields

JSON properties: autoname=naming_series:, document_type=Document, icon=fa fa-calendar, is_submittable=1, sort_field=creation, sort_order=ASC

| # | fieldname | label | type | options | default | reqd | ro | hidden | depends_on / mandatory_depends_on / read_only_depends_on | on_submit | in_list | other props | description |
|---|---|---|---|---|---|---|---|---|---|---|---|---|---|
| 1 | naming_series | Naming Series | Select | MFG-PP-.YYYY.- |  | 1 |  |  |  |  |  |  |  |
| 2 | company | Company | Link | Company |  | 1 |  |  |  |  | 1 |  |  |
| 3 | get_items_from | Get Items From | Select | <br>Sales Order<br>Material Request |  |  |  |  |  |  | 1 |  |  |
| 4 | column_break1 |  | Column Break |  |  |  |  |  |  |  |  |  |  |
| 5 | posting_date | Posting Date | Date |  | Today | 1 |  |  |  |  | 1 |  |  |
| 6 | reserve_stock | Reserve Stock | Check |  | 0 |  |  |  |  |  |  |  |  |
| 7 | filters | Filters | Section Break |  |  |  |  |  | dep: `eval: doc.get_items_from` |  |  | collapsible=1, collapsible_depends_on=eval: doc.__islocal |  |
| 8 | item_code | Item Code | Link | Item |  |  |  |  |  |  | 1 |  |  |
| 9 | customer | Customer | Link | Customer |  |  |  |  | dep: `eval: doc.get_items_from == "Sales Order"` |  | 1 |  |  |
| 10 | warehouse | Warehouse | Link | Warehouse |  |  |  |  | dep: `eval: doc.get_items_from == "Material Request"` |  |  |  |  |
| 11 | project | Project | Link | Project |  |  |  |  | dep: `eval: doc.get_items_from == "Sales Order"` |  |  |  |  |
| 12 | sales_order_status | Sales Order Status | Select | <br>To Deliver and Bill<br>To Bill<br>To Deliver |  |  |  |  | dep: `eval: doc.get_items_from == "Sales Order"` |  |  |  |  |
| 13 | column_break2 |  | Column Break |  |  |  |  |  |  |  |  |  |  |
| 14 | from_date | From Date | Date |  |  |  |  |  |  |  |  |  |  |
| 15 | to_date | To Date | Date |  |  |  |  |  |  |  |  |  |  |
| 16 | from_delivery_date | From Delivery Date | Date |  |  |  |  |  | dep: `eval:doc.get_items_from == 'Sales Order'` |  |  |  |  |
| 17 | to_delivery_date | To Delivery Date | Date |  |  |  |  |  | dep: `eval:doc.get_items_from == 'Sales Order'` |  |  |  |  |
| 18 | sales_orders_detail | Sales Orders | Section Break |  |  |  |  |  | dep: `eval: doc.get_items_from == "Sales Order"` |  |  | collapsible=1, collapsible_depends_on=eval: doc.__islocal |  |
| 19 | combine_items | Consolidate Sales Order Items | Check |  | 0 |  |  |  | dep: `eval:doc.get_items_from == 'Sales Order'` |  |  |  |  |
| 20 | get_sales_orders | Get Sales Orders | Button |  |  |  |  |  |  |  |  |  |  |
| 21 | sales_orders | Sales Orders | Table | Production Plan Sales Order |  |  |  |  |  |  |  | no_copy=1 |  |
| 22 | material_request_detail | Material Request Detail | Section Break |  |  |  |  |  | dep: `eval: doc.get_items_from == "Material Request"` |  |  | collapsible=1, collapsible_depends_on=eval: doc.__islocal |  |
| 23 | get_material_request | Get Material Request | Button |  |  |  |  |  |  |  |  |  |  |
| 24 | material_requests | Material Requests | Table | Production Plan Material Request |  |  |  |  |  |  |  | no_copy=1 |  |
| 25 | select_items_to_manufacture_section | Select Items to Manufacture | Section Break |  |  |  |  |  |  |  |  |  |  |
| 26 | get_items | Get Finished Goods | Button |  |  |  |  |  | dep: `eval:doc.get_items_from && doc.docstatus == 0` |  |  |  | Get Finished Goods for Manufacture |
| 27 | po_items | Assembly Items | Table | Production Plan Item |  | 1 |  |  |  |  |  | no_copy=1 |  |
| 28 | section_break_25 |  | Section Break |  |  |  |  |  |  |  |  |  |  |
| 29 | prod_plan_references | Production Plan Item Reference | Table | Production Plan Item Reference |  |  |  | 1 |  |  |  |  |  |
| 30 | section_break_24 | Sub Assembly Items | Section Break |  |  |  |  |  |  |  |  | hide_border=1 |  |
| 31 | sub_assembly_warehouse | Sub Assembly Warehouse | Link | Warehouse |  |  |  |  |  |  |  |  | When a parent warehouse is chosen, the system conducts Project Qty checks against the associated child warehouses |
| 32 | column_break_igxl |  | Column Break |  |  |  |  |  |  |  |  |  |  |
| 33 | skip_available_sub_assembly_item | Consider Projected Qty in Calculation | Check |  | 1 |  |  |  |  |  |  |  | If enabled, formula for <b>Qty to Order</b>: <br><br>Required Qty (BOM) - <a href="https://docs.frappe.io/erpnext/user/manual/en/projected-quantity">Projected Qty</a>. <br> This helps avoid over-ordering. |
| 34 | combine_sub_items | Consolidate Sub Assembly Items | Check |  | 0 |  |  |  |  |  |  |  |  |
| 35 | get_sub_assembly_items | Get Sub Assembly Items | Button |  |  |  |  |  | dep: `eval:doc.po_items && doc.po_items.length && doc.docstatus == 0` |  |  |  |  |
| 36 | section_break_g4ip |  | Section Break |  |  |  |  |  |  |  |  |  |  |
| 37 | sub_assembly_items |  | Table | Production Plan Sub Assembly Item |  |  |  |  |  |  |  | no_copy=1 |  |
| 38 | download_materials_request_plan_section_section | Preview Required Materials | Section Break |  |  |  |  |  |  |  |  | collapsible=1 |  |
| 39 | download_materials_required | Download Required Materials | Button |  |  |  |  |  | dep: `eval:!doc.__islocal` |  |  |  |  |
| 40 | material_request_planning | For Raw Materials | Section Break |  |  |  |  |  |  |  |  | hide_border=1 |  |
| 41 | include_non_stock_items | Include Non Stock Items | Check |  | 1 |  |  |  |  |  |  |  |  |
| 42 | include_subcontracted_items | Include Subcontracted Items | Check |  | 1 |  |  |  |  |  |  |  |  |
| 43 | consider_minimum_order_qty | Consider Minimum Order Qty | Check |  | 0 |  |  |  |  |  |  |  |  |
| 44 | include_safety_stock | Include Safety Stock in Required Qty Calculation | Check |  | 0 |  |  |  |  |  |  |  |  |
| 45 | ignore_existing_ordered_qty | Consider Projected Qty in Calculation (RM) | Check |  | 1 |  |  |  |  |  |  |  | If enabled, formula for <b>Required Qty</b>: <br><br>Required Qty (BOM) - <a href="https://docs.frappe.io/erpnext/user/manual/en/projected-quantity">Projected Qty</a>. <br> This helps avoid over-ordering. |
| 46 | column_break_25 |  | Column Break |  |  |  |  |  |  |  |  |  |  |
| 47 | for_warehouse | For Warehouse | Link | Warehouse |  |  |  |  |  |  |  |  |  |
| 48 | get_items_for_mr | Get Items for Purchase Only | Button |  |  |  |  |  |  |  |  |  |  |
| 49 | transfer_materials | Get Items for Purchase / Transfer | Button |  |  |  |  |  |  |  |  |  | If items in stock, proceed with Material Transfer or Purchase. |
| 50 | section_break_27 |  | Section Break |  |  |  |  |  |  |  |  | hide_border=1 |  |
| 51 | mr_items | Raw Materials | Table | Material Request Plan Item |  |  |  |  |  |  |  | no_copy=1 |  |
| 52 | other_details | Other Details | Section Break |  |  |  |  |  |  |  |  | collapsible=1 |  |
| 53 | total_planned_qty | Total Planned Qty | Float |  | 0 |  | 1 |  |  |  |  | no_copy=1, print_hide=1 |  |
| 54 | total_produced_qty | Total Produced Qty | Float |  | 0 |  | 1 |  |  |  |  | no_copy=1, print_hide=1 |  |
| 55 | column_break_32 |  | Column Break |  |  |  |  |  |  |  |  |  |  |
| 56 | status | Status | Select | <br>Draft<br>Submitted<br>Not Started<br>In Process<br>Completed<br>Closed<br>Cancelled<br>Material Requested | Draft |  | 1 |  |  |  |  | no_copy=1, print_hide=1, search_index=1 |  |
| 57 | warehouses | Warehouses | Table MultiSelect | Production Plan Material Request Warehouse |  |  | 1 | 1 |  |  |  |  |  |
| 58 | amended_from | Amended From | Link | Production Plan |  |  | 1 |  |  |  |  | no_copy=1, print_hide=1 |  |

### 2.2 `Production Plan Sales Order` (child table) — 6 fields

JSON properties: autoname=hash, editable_grid=1, idx=1, istable=1, sort_field=creation, sort_order=ASC

| # | fieldname | label | type | options | default | reqd | ro | hidden | depends_on / mandatory_depends_on / read_only_depends_on | on_submit | in_list | other props | description |
|---|---|---|---|---|---|---|---|---|---|---|---|---|---|
| 1 | sales_order | Sales Order | Link | Sales Order |  | 1 |  |  |  |  | 1 |  |  |
| 2 | sales_order_date | Sales Order Date | Date |  |  |  | 1 |  |  |  | 1 |  |  |
| 3 | col_break1 |  | Column Break |  |  |  |  |  |  |  |  |  |  |
| 4 | customer | Customer | Link | Customer |  |  | 1 |  |  |  | 1 |  |  |
| 5 | grand_total | Grand Total | Currency |  |  |  | 1 |  |  |  | 1 |  |  |
| 6 | status | Status | Data |  |  |  |  |  |  |  | 1 |  |  |

### 2.3 `Production Plan Material Request` (child table) — 3 fields

JSON properties: autoname=hash, editable_grid=1, istable=1, sort_field=creation, sort_order=ASC

| # | fieldname | label | type | options | default | reqd | ro | hidden | depends_on / mandatory_depends_on / read_only_depends_on | on_submit | in_list | other props | description |
|---|---|---|---|---|---|---|---|---|---|---|---|---|---|
| 1 | material_request | Material Request | Link | Material Request |  | 1 |  |  |  |  | 1 |  |  |
| 2 | col_break1 |  | Column Break |  |  |  |  |  |  |  |  |  |  |
| 3 | material_request_date | Material Request Date | Date |  |  |  | 1 |  |  |  | 1 | fetch_from=material_request.transaction_date |  |

### 2.4 `Production Plan Item` (child table) — 23 fields

JSON properties: autoname=hash, editable_grid=1, idx=1, istable=1, sort_field=creation, sort_order=ASC

| # | fieldname | label | type | options | default | reqd | ro | hidden | depends_on / mandatory_depends_on / read_only_depends_on | on_submit | in_list | other props | description |
|---|---|---|---|---|---|---|---|---|---|---|---|---|---|
| 1 | include_exploded_items | Include Exploded Items | Check |  | 1 |  |  |  |  |  |  | columns=1 |  |
| 2 | item_code | Item Code | Link | Item |  | 1 |  |  |  |  | 1 | columns=2 |  |
| 3 | bom_no | BOM No | Link | BOM |  | 1 |  |  |  |  | 1 | columns=2 |  |
| 4 | column_break_6 |  | Column Break |  |  |  |  |  |  |  |  |  |  |
| 5 | planned_qty | Planned Qty | Float |  |  | 1 |  |  |  |  | 1 | columns=1 |  |
| 6 | stock_uom | UOM | Link | UOM |  | 1 | 1 |  |  |  | 1 | columns=1 |  |
| 7 | warehouse | Finished Goods Warehouse | Link | Warehouse |  |  |  |  |  |  | 1 | columns=2 |  |
| 8 | planned_start_date | Planned Start Date | Datetime |  | Today | 1 |  |  |  |  | 1 |  |  |
| 9 | section_break_9 | Quantity and Description | Section Break |  |  |  |  |  |  |  |  |  |  |
| 10 | pending_qty | Pending Qty | Float |  | 0 |  | 1 |  |  |  |  |  |  |
| 11 | ordered_qty | Ordered Qty | Float |  | 0 |  | 1 |  |  |  |  | print_hide=1 |  |
| 12 | column_break_17 |  | Column Break |  |  |  |  |  |  |  |  |  |  |
| 13 | description | Description | Text Editor |  |  |  | 1 |  |  |  |  |  |  |
| 14 | produced_qty | Produced Qty | Float |  | 0 |  | 1 |  |  |  |  | no_copy=1 |  |
| 15 | reference_section | Reference | Section Break |  |  |  |  |  |  |  |  |  |  |
| 16 | sales_order | Sales Order | Link | Sales Order |  |  | 1 |  |  |  |  |  |  |
| 17 | sales_order_item | Sales Order Item | Data |  |  |  |  | 1 |  |  |  | no_copy=1, print_hide=1 |  |
| 18 | column_break_19 |  | Column Break |  |  |  |  |  |  |  |  |  |  |
| 19 | material_request | Material Request | Link | Material Request |  |  | 1 |  |  |  |  |  |  |
| 20 | material_request_item | material_request_item | Data |  |  |  |  | 1 |  |  |  |  |  |
| 21 | product_bundle_item | Product Bundle Item | Link | Item |  |  | 1 |  |  |  |  | no_copy=1, print_hide=1 |  |
| 22 | item_reference | Item Reference | Data |  |  |  |  | 1 |  |  |  |  |  |
| 23 | temporary_name | temporary name | Data |  |  |  |  | 1 |  |  |  |  |  |

### 2.5 `Production Plan Item Reference` (child table) — 4 fields

JSON properties: editable_grid=1, istable=1, sort_field=creation, sort_order=DESC, track_changes=1

| # | fieldname | label | type | options | default | reqd | ro | hidden | depends_on / mandatory_depends_on / read_only_depends_on | on_submit | in_list | other props | description |
|---|---|---|---|---|---|---|---|---|---|---|---|---|---|
| 1 | item_reference | Item Reference | Data |  |  |  |  |  |  |  | 1 |  |  |
| 2 | sales_order | Sales Order Reference | Link | Sales Order |  |  |  |  |  |  | 1 |  |  |
| 3 | sales_order_item | Sales Order Item | Data |  |  |  |  |  |  |  | 1 |  |  |
| 4 | qty | Qty | Float |  |  |  |  |  |  |  | 1 |  |  |

### 2.6 `Production Plan Sub Assembly Item` (child table) — 34 fields

JSON properties: editable_grid=1, istable=1, quick_entry=1, sort_field=creation, sort_order=DESC, track_changes=1

| # | fieldname | label | type | options | default | reqd | ro | hidden | depends_on / mandatory_depends_on / read_only_depends_on | on_submit | in_list | other props | description |
|---|---|---|---|---|---|---|---|---|---|---|---|---|---|
| 1 | production_item | Sub Assembly Item Code | Link | Item |  |  | 1 |  |  |  | 1 |  |  |
| 2 | item_name | Item Name | Data |  |  |  | 1 |  |  |  |  | fetch_from=sub_assembly_item_code.item_name |  |
| 3 | fg_warehouse | Target Warehouse | Link | Warehouse |  |  |  |  |  |  |  | columns=2 |  |
| 4 | parent_item_code | Finished Good | Link | Item |  |  | 1 |  |  |  |  |  |  |
| 5 | column_break_3 |  | Column Break |  |  |  |  |  |  |  |  |  |  |
| 6 | bom_no | BOM No | Link | BOM |  |  |  |  |  |  | 1 |  |  |
| 7 | bom_level | Level (BOM) | Int |  |  |  | 1 |  |  |  |  | columns=1 |  |
| 8 | type_of_manufacturing | Manufacturing Type | Select | In House<br>Subcontract<br>Material Request | In House |  |  |  |  |  | 1 |  |  |
| 9 | section_break_4rxf | Quantity | Section Break |  |  |  |  |  |  |  |  |  |  |
| 10 | required_qty | Required Qty | Float |  |  |  |  |  |  |  | 1 | columns=2 |  |
| 11 | column_break_xfhm |  | Column Break |  |  |  |  |  |  |  |  |  |  |
| 12 | projected_qty | Projected Qty | Float |  |  |  | 1 |  |  |  | 1 | columns=2, no_copy=1 |  |
| 13 | qty | Qty to Order | Float |  |  |  | 1 |  |  |  | 1 | columns=2 |  |
| 14 | subcontracting_section | Subcontracting | Section Break |  |  |  |  |  |  |  |  |  |  |
| 15 | supplier | Supplier | Link | Supplier |  |  |  |  | mandatory: `eval:doc.type_of_manufacturing == 'Subcontract' && doc.qty > 0` |  | 1 |  |  |
| 16 | purchase_order | Purchase Order | Link | Purchase Order |  |  | 1 |  |  |  |  |  |  |
| 17 | column_break_oqry |  | Column Break |  |  |  |  |  |  |  |  |  |  |
| 18 | sales_order | Sales Order | Link | Sales Order |  |  | 1 |  |  |  |  |  |  |
| 19 | sales_order_item | Sales Order Item | Data |  |  |  |  | 1 |  |  |  | no_copy=1, print_hide=1 |  |
| 20 | work_order_details_section | Manufacturing | Section Break |  |  |  |  |  | dep: `eval:doc.type_of_manufacturing == "In House"` |  |  |  |  |
| 21 | production_plan_item | Production Plan Item | Data |  |  |  | 1 | 1 |  |  |  |  |  |
| 22 | wo_produced_qty | Produced Qty | Float |  |  |  | 1 |  |  |  |  |  |  |
| 23 | stock_reserved_qty | Stock Reserved Qty | Float |  |  |  | 1 |  |  |  |  | no_copy=1, print_hide=1 |  |
| 24 | column_break_7 |  | Column Break |  |  |  |  |  |  |  |  |  |  |
| 25 | ordered_qty | Ordered Qty | Float |  |  |  | 1 |  |  |  |  | no_copy=1 |  |
| 26 | received_qty | Received Qty | Float |  |  |  | 1 |  |  | 1 |  | no_copy=1 |  |
| 27 | indent | Indent | Int |  |  |  |  |  |  |  |  |  |  |
| 28 | section_break_19 | Item Details | Section Break |  |  |  |  |  |  |  |  | collapsible=1 |  |
| 29 | schedule_date | Schedule Date | Datetime |  |  |  |  |  |  |  |  | columns=2 |  |
| 30 | uom | UOM | Link | UOM |  |  | 1 |  |  |  |  |  |  |
| 31 | stock_uom | Stock UOM | Link | UOM |  |  | 1 |  |  |  |  |  |  |
| 32 | actual_qty | Actual Qty | Float |  |  |  | 1 |  |  |  |  | columns=2, no_copy=1 |  |
| 33 | column_break_22 |  | Column Break |  |  |  |  |  |  |  |  |  |  |
| 34 | description | description | Small Text |  |  |  | 1 |  |  |  |  |  |  |

### 2.7 `Material Request Plan Item` (child table) — 32 fields

JSON properties: editable_grid=1, istable=1, quick_entry=1, sort_field=creation, sort_order=DESC, track_changes=1

| # | fieldname | label | type | options | default | reqd | ro | hidden | depends_on / mandatory_depends_on / read_only_depends_on | on_submit | in_list | other props | description |
|---|---|---|---|---|---|---|---|---|---|---|---|---|---|
| 1 | item_code | Item Code | Link | Item |  | 1 |  |  |  |  | 1 | columns=2, search_index=1 |  |
| 2 | from_warehouse | From Warehouse | Link | Warehouse |  |  |  |  | dep: `eval:doc.material_request_type == 'Material Transfer'` |  |  | search_index=1 |  |
| 3 | warehouse | For Warehouse | Link | Warehouse |  | 1 |  |  |  |  | 1 | columns=3, in_standard_filter=1, search_index=1 |  |
| 4 | material_request_type | Type | Select | <br>Purchase<br>Material Transfer<br>Material Issue<br>Manufacture<br>Subcontracting<br>Customer Provided |  |  |  |  |  |  | 1 | columns=2 |  |
| 5 | column_break_4 |  | Column Break |  |  |  |  |  |  |  |  |  |  |
| 6 | item_name | Item Name | Data |  |  |  |  |  |  |  |  |  |  |
| 7 | uom | UOM | Link | UOM |  |  | 1 |  |  |  |  |  |  |
| 8 | conversion_factor | Conversion Factor | Float |  |  |  | 1 |  |  |  |  | precision=9 |  |
| 9 | section_break_azee |  | Section Break |  |  |  |  |  |  |  |  |  |  |
| 10 | from_bom | From BOM | Link | BOM |  |  | 1 |  | dep: `from_bom`; mandatory: `eval:parent.reserve_stock` |  |  | no_copy=1 |  |
| 11 | column_break_scnz |  | Column Break |  |  |  |  |  |  |  |  |  |  |
| 12 | main_item_code | Main Item Code | Link | Item |  |  | 1 |  | dep: `main_item_code`; mandatory: `eval:parent.reserve_stock` |  |  | no_copy=1 |  |
| 13 | section_break_qnpt |  | Section Break |  |  |  |  |  |  |  |  |  |  |
| 14 | required_bom_qty | Reqd Qty (BOM) | Float |  |  |  | 1 |  |  |  | 1 | columns=3, no_copy=1 |  |
| 15 | projected_qty | Projected Qty | Float |  |  |  | 1 |  |  |  | 1 | columns=2 |  |
| 16 | column_break_wack |  | Column Break |  |  |  |  |  |  |  |  |  |  |
| 17 | quantity | Required Qty | Float |  |  | 1 |  |  |  |  | 1 | columns=3, no_copy=1 |  |
| 18 | stock_reserved_qty | Stock Reserved Qty | Float |  |  |  | 1 |  |  |  |  | no_copy=1 |  |
| 19 | item_details | Item Description | Section Break |  |  |  |  |  |  |  |  | collapsible=1 |  |
| 20 | schedule_date | Required By | Date |  |  |  |  |  |  |  | 1 | columns=2 |  |
| 21 | description | Description | Text Editor |  |  |  |  |  |  |  |  |  |  |
| 22 | min_order_qty | Minimum Order Quantity | Float |  |  |  | 1 |  |  |  | 1 |  |  |
| 23 | section_break_8 | Reference | Section Break |  |  |  |  |  |  |  |  | collapsible=1 |  |
| 24 | sales_order | Sales Order | Link | Sales Order |  |  | 1 |  |  |  |  |  |  |
| 25 | sub_assembly_item_reference | Sub Assembly Item Reference | Data |  |  |  | 1 | 1 |  |  |  | no_copy=1 |  |
| 26 | bin_qty_section | BIN Qty | Section Break |  |  |  |  |  |  |  |  |  |  |
| 27 | actual_qty | Qty In Stock | Float |  | 0 |  | 1 |  |  |  |  | columns=1, no_copy=1 |  |
| 28 | requested_qty | Requested Qty | Float |  | 0 |  | 1 |  |  | 1 |  | no_copy=1 |  |
| 29 | reserved_qty_for_production | Reserved Qty for Production | Float |  |  |  | 1 |  |  |  |  | no_copy=1 |  |
| 30 | column_break_yhelv |  | Column Break |  |  |  |  |  |  |  |  |  |  |
| 31 | ordered_qty | Ordered Qty | Float |  |  |  | 1 |  |  |  |  | no_copy=1 |  |
| 32 | safety_stock | Safety Stock | Float |  |  |  | 1 |  |  |  |  | fetch_from=item_code.safety_stock, no_copy=1 |  |

### 2.8 `Production Plan Material Request Warehouse` (child table) — 1 fields

JSON properties: editable_grid=1, istable=1, quick_entry=1, sort_field=creation, sort_order=DESC, track_changes=1

| # | fieldname | label | type | options | default | reqd | ro | hidden | depends_on / mandatory_depends_on / read_only_depends_on | on_submit | in_list | other props | description |
|---|---|---|---|---|---|---|---|---|---|---|---|---|---|
| 1 | warehouse | Warehouse | Link | Warehouse |  |  |  |  |  |  | 1 |  |  |

Child-table notes: Production Plan Sales Order / Material Request / Item rows use `autoname: hash`; Production Plan Item Reference, Sub Assembly Item, Material Request Plan Item and Warehouse rows have `track_changes` and `sort_order DESC` in JSON (no effect on child grids). Child-table python classes contain no logic.

### 2.9 Field notes that matter for a rebuild
- `ignore_existing_ordered_qty` is **mis-named**: label "Consider Projected Qty in Calculation (RM)", default 1; when 1 the projected qty IS subtracted (6.6.4). Treat it as "consider projected qty (raw materials)".
- `skip_available_sub_assembly_item` label "Consider Projected Qty in Calculation", default 1; when 1 the sub-assembly qty to make = required − projected (6.5).
- `Production Plan Item.pending_qty` = planned − produced (NOT planned − ordered). It does not move when Work Orders are created/submitted, only when production is booked (VERIFIED S7b, S11).
- `Production Plan Sub Assembly Item.received_qty` = total `fg_item_qty` on **submitted subcontract Purchase Orders** (it is really "PO'd qty", not received; VERIFIED S10). `ordered_qty` on that table = total qty of submitted Work Orders (in-house rows).
- `Material Request Plan Item.from_bom` / `main_item_code` become mandatory when parent `reserve_stock` = 1 (mandatory_depends_on `eval:parent.reserve_stock`).
- `Production Plan Sub Assembly Item.supplier` mandatory_depends_on `eval:doc.type_of_manufacturing == 'Subcontract' && doc.qty > 0` is enforced only in the browser; server save without supplier succeeded (VERIFIED S10).
- `Production Plan Sub Assembly Item.item_name` has `fetch_from: sub_assembly_item_code.item_name` but no field `sub_assembly_item_code` exists → the fetch is dead; `item_name` is set by code (6.5).
- Only `received_qty` (sub-assembly) and `requested_qty` (raw materials) are allow_on_submit among editable-by-code fields; everything else written after submit is written with `db_set`/`set_value` (bypasses allow_on_submit). `po_items.planned_start_date` is NOT allow_on_submit: editing after submit raises `UpdateAfterSubmitError` "Row #1: Not allowed to change **Planned Start Date** after submission from **2027-01-06 10:30:00** to **2027-01-08 08:00:00**" (VERIFIED S8).
- `planned_start_date` default "Today" (manual rows); rows fetched by Get Finished Goods get `now_datetime()` (time of the click) (VERIFIED S1: `2026-12-01 21:51:08.708321`).
- Duplicate vs Amend (CODE-ONLY for UI): all child tables except `prod_plan_references`/`warehouses` are `no_copy`, and `total_*`, `status`, `amended_from` are `no_copy`; so **Duplicate** gives an empty plan header copy. **Amend** copies the tables (server `frappe.copy_doc` kept po_items 1, mr_items 1, sales_orders 1 and planned_start_date — VERIFIED S8).

---

## 3. Status model

Select options: "", Draft, Submitted, Not Started, In Process, Completed, Closed, Cancelled, Material Requested. Default "Draft". Field read-only, no_copy, search_index.

`set_status(close=None, update_bin=False)` (`pp.py:709-735`, whitelisted, checks **write** permission first):

```
check_permission("write")
if close is None and status == "Closed": return            # a closed plan stays closed on every automatic recalculation
status = {0:"Draft", 1:"Submitted", 2:"Cancelled"}[docstatus]
if close:                                                  # Close button
    db_set status "Closed"; update_bin_qty(); return
if total_produced_qty > 0:
    status = "In Process"
    if all_items_completed(): status = "Completed"
if status != "Completed":
    if any mr_items.requested_qty: status = "Material Requested"
    if any po_items.ordered_qty or sub_assembly_items.ordered_qty: status = "In Process"   # wins over Material Requested
if close is not None: db_set status                         # Re-open path (close=False)
if update_bin and docstatus == 1 and status != "Completed": update_bin_qty()
```
`all_items_completed()` (`pp.py:1201`): every po_item has planned − produced < 0.000001 **and** every submitted Work Order of the plan whose status is not Closed/Stopped has status "Completed" (sub-assembly WOs included).

| Status | When |
|---|---|
| Draft | docstatus 0 (validate calls set_status) |
| Submitted | submitted, nothing produced/requested/ordered. List shows "Not Started" (VERIFIED S1) |
| Material Requested | any raw-material row has requested_qty > 0 (a **submitted** Material Request exists); draft MRs do not count (VERIFIED S7) |
| In Process | any Work Order submitted for a plan row (ordered_qty > 0), or total_produced_qty > 0 but not all complete (VERIFIED S2, S7b, S11) |
| Completed | all po_items fully produced and all open submitted WOs Completed (VERIFIED S7b: stayed In Process while SUB1 WO was Not Started; became Completed when that WO was Closed) |
| Closed | Close button (set_status close=True) (VERIFIED S8) |
| Cancelled | on_cancel (and on_discard of a draft) |

Who recalculates the status: validate (draft), Work Order submit/cancel/close (`update_ordered_qty` → `update_status_and_bin_qty`), production stock entries (`update_produced_pending_qty`), Material Request submit/cancel (`update_requested_qty_in_production_plan` → `set_status()` + `db_set`), Re-open button. Note the precedence quirk: "Material Requested" is only reachable while no WO is submitted; after the first WO the plan is "In Process" even if MRs are open.

---

## 4. Client behaviour (`pp.js`, `public/js/stock_reservation.js`) — CODE-ONLY unless noted

### 4.1 Form events (parent)
| Event | What it does |
|---|---|
| `setup` | runs `setup_queries`; `frm.custom_make_buttons = {"Work Order": "Work Order / Subcontract PO", "Material Request": "Material Request"}` (connections "+" opens those buttons); sets `cannot_add_rows` on `sub_assembly_items` and `mr_items`. |
| `before_save` | for every po_items row: `row.temporary_name = row.name` (the browser's temporary `new-production-plan-item-…` name) so the server can re-link sub-assembly rows (6.1 step 4). |
| `refresh` | (a) if docstatus 1: `show_progress`; buttons (4.2); (b) always: triggers `material_requirement` (no handler exists — dead), `hide_reserve_stock_button`, `setup_stock_reservation_for_sub_assembly`, `setup_stock_reservation_for_raw_materials`; (c) builds an HTML "Projected Quantity Formula" table and calls `set_field_options("projected_qty_formula", …)` — there is no such field, so nothing is shown (dead code). Formula text for reference: "(Actual Qty + Planned Qty + Requested Qty + Ordered Qty) - (Reserved Qty + Reserved for Production + Reserved for Subcontract)". |
| `hide_reserve_stock_button` | hides `reserve_stock`; shows it only if `__onload.enable_stock_reservation` (Stock Settings › enable_stock_reservation). |
| `show_progress` | progress bar "Status": width = total_produced_qty / total_planned_qty × 100 % (min 0.5 %), class progress-bar-success; title/message = for each item code (summing rows with the same item) "Item {0}: {1} qty produced. ". |
| `get_sales_orders` (button field) | `frappe.call` doc method `get_open_sales_orders`, then refresh `sales_orders`. |
| `get_material_request` (button) | doc method `get_pending_material_requests`, refresh `material_requests`. |
| `get_items` (button "Get Finished Goods") | `frm.clear_table("prod_plan_references")`, doc method `get_items` (freeze), refresh `po_items`. |
| `combine_items` (checkbox change) | clear `prod_plan_references`, doc method `combine_so_items` (freeze); refresh po_items; if sub_assembly_items has rows → trigger `get_sub_assembly_items`. |
| `combine_sub_items` (checkbox change) | if sub_assembly_items has rows: clear table, trigger `get_sub_assembly_items`. |
| `get_sub_assembly_items` (button) | `frm.dirty()`, doc method `get_sub_assembly_items` (freeze, no args), refresh table. |
| `toggle_for_warehouse` | makes `for_warehouse` mandatory (red). |
| `get_items_for_mr` (button "Get Items for Purchase Only") | if no for_warehouse: make it reqd + `frappe.throw(__("Select the Warehouse"))`. Else call `get_items_for_material_requests(frm, [{warehouse: for_warehouse}])`. |
| `transfer_materials` (button "Get Items for Purchase / Transfer") | same warehouse check; if `ignore_existing_ordered_qty` (= "Consider Projected Qty (RM)") is 0 → call `get_items_for_material_requests(frm)` with no warehouses (identical to purchase-only); else open the **Transfer dialog** (4.3). |
| `get_items_for_material_requests(frm, warehouses)` | server `…production_plan.get_items_for_material_requests` args `{doc, warehouses: warehouses or []}` (freeze); if result: `frm.set_value("mr_items", [])` then add one child per returned dict copying every key except `name`; refresh. (So every click **replaces** the whole Raw Materials table.) |
| `download_materials_required` (button) | `frappe.prompt` (4.3 Download dialog) → `open_url_post(frappe.request.url, {cmd: "…production_plan.download_raw_materials", doc: frm.doc, warehouses})`. |
| `close_open_production_plan(frm, close)` | doc method `set_status` args `{close, update_bin: true}` (freeze), then reload. |
| `make_work_order` | doc method `make_work_order` (freeze) then reload. |
| `make_material_request` | `frappe.confirm(__("Do you want to submit the material request"), yes → create_material_request(frm, 1), no → create_material_request(frm, 0))`. |
| `create_material_request(frm, submit)` | sets `frm.doc.submit_material_request = submit` (a non-field attribute) and calls doc method `make_material_request` (freeze), then reload. |

### 4.2 Buttons (custom buttons, all only when docstatus = 1 unless said)
| Label | Group | Shown when | Action |
|---|---|---|---|
| Production Plan Summary | View | docstatus 1 | route `query-report/Production Plan Summary` with `production_plan = name` |
| Close | Status | status ≠ Completed and ≠ Closed | `set_status(close=true, update_bin=true)` |
| Re-open | Status | status = Closed | `set_status(close=false, update_bin=true)` |
| Work Order / Subcontract PO | Create | status ∉ {Completed, Closed} and `get_items_for_work_order` returns rows (below) | `make_work_order` |
| Material Request | Create | status ∉ {Completed, Material Requested, Closed} and mr_items not empty | `make_material_request` (confirm dialog) |
| (Create group made primary) | — | if any Create button added and status ≠ Closed | `set_inner_btn_group_as_primary("Create")` |
| Reserve for Sub-assembly | Stock Reservation | docstatus 1 and reserve_stock and any sub_assembly row with required_qty > stock_reserved_qty | `erpnext.stock_reservation.make_entries(frm, "sub_assembly_items")` |
| Unreserve for Sub-assembly | Stock Reservation | docstatus 1, reserve_stock, any sub row stock_reserved_qty > 0 | `unreserve_stock(frm)` |
| Reserved Stock for Sub-assembly | Stock Reservation | same as Unreserve | `show_reserved_stock(frm, "sub_assembly_items")` |
| Reserve for Raw Materials | Stock Reservation | docstatus 1, reserve_stock, any mr row required_bom_qty > stock_reserved_qty | `make_entries(frm, "mr_items")` |
| Unreserve for Raw Materials | Stock Reservation | any mr row stock_reserved_qty > 0 | `unreserve_stock(frm)` |
| Reserved Stock for Raw Materials | Stock Reservation | same | `show_reserved_stock(frm, "mr_items")` |

`get_items_for_work_order(frm)`: rows = po_items + sub_assembly_items; a row counts if `__onload.pending_work_order_qty[reference_field][row.name] > 0` (reference_field `production_plan_item` for po_items, `production_plan_sub_assembly_item` for sub rows). Fallback when the onload map has no entry (e.g. Subcontract / Material Request sub rows, which are not in the map): po row `planned_qty > ordered_qty`; sub row `qty > (received_qty || ordered_qty)`. So a plan with an un-PO'd Subcontract row keeps the button.

Field buttons (JSON Button fields; visibility from JSON depends_on): Get Sales Orders, Get Material Request, Get Finished Goods (`eval:doc.get_items_from && doc.docstatus == 0`), Get Sub Assembly Items (`eval:doc.po_items && doc.po_items.length && doc.docstatus == 0`), Download Required Materials (`eval:!doc.__islocal`), Get Items for Purchase Only, Get Items for Purchase / Transfer. Note: Get Sales Orders / Get Material Request / the two Raw-material buttons have no docstatus condition in JSON, but the form is read-only after submit so they do nothing useful there.

### 4.3 Dialogs
1. **Transfer dialog** (from "Get Items for Purchase / Transfer" when Consider Projected Qty (RM) = 1): title `Transfer Materials For Warehouse {for_warehouse}`; fields: `warehouses` Table MultiSelect "Transfer From Warehouses" (options Production Plan Material Request Warehouse, query filter company = doc.company, not mandatory); `target_warehouse` Link "For Warehouse" read-only default for_warehouse. Primary **"Get Items"** → `get_items_for_material_requests(frm, dialog.warehouses)`; hide.
2. **Download dialog** (`frappe.prompt`): title "Select Warehouses to get Stock for Materials Planning", primary "Get Stock"; field `warehouses` Table MultiSelect "Warehouses", reqd, default `[{warehouse: for_warehouse}]` if set, query company = doc.company.
3. **Stock Reservation dialog** (`stock_reservation.js`): title "Stock Reservation", extra-large, primary "Reserve Stock". Table "Items to Reserve" (no add/delete rows) with columns: `production_plan_item` Link to "Production Plan Item" (label "Production Plan Item", reqd, query `erpnext.controllers.queries.get_filtered_child_rows` with `{parenttype, parent, reserve_stock: 1}`) — for Production Plan this column holds the row name of whichever table is being reserved; `item_code` (ro); `warehouse` (reqd, filter is_group ≠ 1); qty column (`required_qty` for sub-assemblies, `required_bom_qty` for raw materials) label "Qty". Rows pre-filled (checked) for each row with unreserved qty: `(qty_field − (stock_reserved_qty or delivered_qty×cf)) / cf`; item_code from `production_item` (sub) or `item_code`; warehouse from `fg_warehouse` (sub) or `warehouse`. Primary calls `…production_plan.make_stock_reservation_entries` with `{doc, items: selected rows, is_transfer: 0, table_name, notify: true}` (freeze "Reserving Stock..."), then reload. No row selected → msgprint "Please select items to reserve."
4. **Stock Unreservation dialog**: lists submitted SREs of the voucher with held qty > 0 (reserved − delivered − transferred − consumed); columns SRE, Item Code, Warehouse, Qty (all ro); primary "Unreserve Stock" → `…production_plan.cancel_stock_reservation_entries(doc, sre_list)` (freeze "Unreserving Stock..."). None held → "No reserved stock to unreserve."; none selected → "Please select items to unreserve."
5. **Reserved Stock** button → route to query report "Reserved Stock" with company, from_date (doc.transaction_date or creation), to_date (latest modified of the table rows), voucher_type "Production Plan", voucher_no.
6. **Material Request confirm**: "Do you want to submit the material request" — Yes → MRs submitted; No → MRs left Draft.

### 4.4 Queries (set_query)
| Field | Filter |
|---|---|
| sales_orders.sales_order | server query `…production_plan.sales_order_query` with filters `{company, item_code}` (6.13) |
| for_warehouse | company = doc.company, is_group = 0 |
| sub_assembly_warehouse | company = doc.company (groups allowed) |
| material_requests.material_request | material_request_type = Manufacture, docstatus = 1, status ≠ Stopped |
| po_items.item_code | `erpnext.controllers.queries.item_query` with is_stock_item = 1 |
| po_items.bom_no | if row has item: `erpnext.controllers.queries.bom` with `{item: row.item_code, docstatus: 1}`; else msgprint "Please enter Item first" |
| mr_items.warehouse | company = doc.company |
| po_items.warehouse | company = doc.company |

### 4.5 Child-table events
- **Production Plan Item.item_code** → server `get_item_data(item_code)` → sets `bom_no` (default BOM, or the template's default BOM), `stock_uom`, `description` (VERIFIED S3: `{'bom_no': 'BOM-SPEC-A FG2-001', 'stock_uom': 'Nos', 'description': None}`). If no default BOM: server msgprint "Default BOM for {0} not found" (raised as error because get_item_details throws by default).
- **Material Request Plan Item.warehouse** → `get_bin_details(row, company, for_warehouse=row.warehouse)` → sets `projected_qty`, `actual_qty` from the first returned bin.
- **Material Request Plan Item.material_request_type** → if from_warehouse set and type ≠ "Material Transfer": clear from_warehouse.
- **Production Plan Sales Order.sales_order** → doc method `validate_sales_orders(sales_order)` (throws if the SO has nothing left to plan) then `get_so_details(sales_order)` → sets sales_order_date (transaction_date), customer, grand_total (note: `grand_total`, whereas Get Sales Orders writes `base_grand_total`).
- **Production Plan Sub Assembly Item.fg_warehouse** → `erpnext.utils.copy_value_in_all_rows(…, "fg_warehouse")` (copies the value to every sub-assembly row), then `get_bin_details({item_code: production_item, warehouse}, company, for_warehouse)` → sets actual_qty, projected_qty.
- Material Request Plan Item JS / Production Plan Material Request Warehouse JS: empty handlers.

---

## 5. Server behaviour (`pp.py`)

### 5.1 Lifecycle, in order
**onload** (`:122`): `__onload.enable_stock_reservation` = Stock Settings.enable_stock_reservation; if docstatus 1: `__onload.pending_work_order_qty` = `ProductionPlanWorkOrderQuantities(name).get_pending_quantities(self)` (6.10.1). VERIFIED S7b: `{'production_plan_item': {'45ptd4jg95': 10.0}, 'production_plan_sub_assembly_item': {'45pltas8ko': 15.0, '45pet5npm9': 15.0}}`, and all 0 after WOs were submitted.

**on_discard** (`:134`, Frappe "Discard" of a draft): `db_set status "Cancelled"`. CODE-ONLY.

**validate** (`:137`), in this order:
1. `set_pending_qty_in_row_without_reference` — only while docstatus 0: for every po row where `not sales_order OR not material_request` (i.e. effectively every row, because a row never has both): `pending_qty = planned_qty`. VERIFIED S3 (manual row pending 0 → 5 after save).
2. `calculate_total_planned_qty` — total_planned_qty = Σ po_items.planned_qty. VERIFIED S1 (20).
3. `set_status()` (section 3).
4. `_rename_temporary_references` — map `{po.temporary_name: po.name}`; for each sub row whose `production_plan_item` is not a real po row name → replace via the map. VERIFIED S7 (`new-production-plan-item-abc` → `3vci5k03ul`).
5. `validate_uom_is_integer(self, "stock_uom", "planned_qty")` — error "Row 1: Quantity (2.5) cannot be a fraction. To allow this, disable '<strong>Must be Whole Number</strong>' in UOM <strong>Nos</strong>." (`UOMMustBeIntegerError`). VERIFIED S3.
6. `validate_sales_orders()` — for every sales_orders row (6.13). Errors titled "Production Plan Already Submitted".
7. `validate_material_request_type` — mr rows: if from_warehouse and type ≠ Material Transfer → clear from_warehouse.
8. `enable_auto_reserve_stock` — if new and Stock Settings.auto_reserve_stock → reserve_stock = 1. VERIFIED S9.

NOT validated (VERIFIED S3): planned_qty = 0 is accepted (doc saved with a 0 row); a BOM that belongs to another item is accepted (`validate_data()` at `:199` would catch both — "Please select BOM for Item in Row {0}", BOM-item check, "Please enter Planned Qty for Item {0} at row {1}" — but **nothing calls it**). Mandatory fields from JSON are still enforced by Frappe (company, posting_date, naming_series, po_items, po item_code/bom_no/planned_qty(None)/stock_uom/planned_start_date, mr item_code/warehouse/quantity, sales_order, material_request).

**before_submit**: none. **on_submit** (`:607`):
1. `update_bin_qty()` — every mr row with warehouse → Bin(item, warehouse).`update_reserved_qty_for_production_plan()`; every sub row with fg_warehouse and type "In House" → Bin(production_item, fg_warehouse).`update_reserved_qty_for_for_sub_assembly()` (6.10.6). VERIFIED S7.
2. `update_sales_order()` — for rows with sales_order: Sales Order Item.production_plan_qty = Σ planned_qty of **submitted** plan rows with that (sales_order, sales_order_item) (6.10.5). VERIFIED S1.
3. `add_reference_to_raw_materials()` — for each mr row: find sub row with `production_item == main_item_code and bom_no == from_bom` → `db_set sub_assembly_item_reference = sub_row.name`; else if reserve_stock and main_item_code and from_bom and main_item_code ≠ BOM(from_bom).item → throw "Sub assembly item references are missing. Please fetch the sub assemblies and raw materials again." VERIFIED S7/S9 (references set for RM1→SUB1 row, RM3→SUB2 row).
4. `update_stock_reservation()` — if reserve_stock: `reserve_stock_for_production_plan(self)` (6.11). VERIFIED S9.

**on_cancel** (`:613`):
1. `db_set status "Cancelled"`.
2. `delete_draft_work_order()` — delete every **draft** Work Order with production_plan = name. VERIFIED S8.
3. `update_bin_qty()` (now excludes this plan → reservations drop). VERIFIED S8 (RM1 reserved_qty_for_production_plan 17 → 0).
4. `update_sales_order()` → production_plan_qty recomputed from submitted plans only → 5 → 0 (VERIFIED S8).
5. `update_stock_reservation()` → if reserve_stock: cancel all SREs of the plan.
Then Frappe link check: cancel is refused while a **submitted** Work Order / Material Request / Purchase Order links the plan: "Cannot delete or cancel because Production Plan MFG-PP-… is linked with Work Order MFG-WO-…" (`LinkExistsError`; same text with Material Request). VERIFIED S8. (The whole cancel rolls back, including the steps above.)

### 5.2 Whitelisted methods
| Method | Kind | Args | Does / writes |
|---|---|---|---|
| `validate_sales_orders` | doc | sales_order=None | 6.13 |
| `get_open_sales_orders` | doc | — | 6.2; replaces `sales_orders`; msg "Sales orders are not available for production" when none |
| `get_pending_material_requests` | doc | — | 6.3; replaces `material_requests` (no message when empty) |
| `combine_so_items` | doc | — | 6.4.4 |
| `get_items` | doc | — | 6.4; replaces `po_items` |
| `set_status` | doc | close, update_bin | section 3 (needs write permission) |
| `make_work_order` | doc | — | 6.7 (reloads doc from DB first) |
| `make_material_request` | doc | (doc attr `submit_material_request`) | 6.8 |
| `get_sub_assembly_items` | doc | manufacturing_type=None | 6.5; replaces `sub_assembly_items` |
| `download_raw_materials` | module | doc, warehouses | 6.12, CSV response |
| `get_bin_details` | module | row, company, for_warehouse=None, all_warehouse=False | 6.13 |
| `get_so_details` | module | sales_order | returns SO transaction_date, customer, grand_total |
| `get_items_for_material_requests` | module | doc, warehouses=None, get_parent_warehouse_data=None | 6.6, returns list of dicts (does not save) |
| `get_item_data` | module | item_code | `{bom_no, stock_uom, description}` via work_order.get_item_details |
| `sales_order_query` | module (link query) | doctype, txt, searchfield, start, page_len, filters | 6.13 |
| `make_stock_reservation_entries` | module | doc, items, table_name, notify | checks Production Plan **write** perm on doc; 6.11 |
| `cancel_stock_reservation_entries` | module | doc, sre_list | checks write perm; cancels given SREs; msg alert "Stock has been unreserved for work order {plan}." (wording bug: says work order) VERIFIED S9 |

Permission guards: `get_items_for_material_requests` requires read permission on Production Plan and (if doc has a saved name) permission on that plan; every row value of item_code/warehouse/bom_no/sales_order/uom/purchase_uom in po_items/items/sub_assembly_items must be a string, else `PermissionError` "Invalid {fieldname}" (`_authorize_mr_request`, `:1756`). `sales_order_query` requires Production Plan permission.

### 5.3 Settings read
| Setting | Where | Effect |
|---|---|---|
| Stock Settings.enable_stock_reservation | onload | shows Reserve Stock field / reservation buttons |
| Stock Settings.auto_reserve_stock | validate (new docs) | forces reserve_stock = 1 (VERIFIED S9) |
| Manufacturing Settings.overproduction_percentage_for_work_order | woq.py validate_work_order | allowance over plan row qty |
| Company.default_wip_warehouse / default_fg_warehouse / default_scrap_warehouse | make_work_order (`get_default_warehouse`) | defaults for created WOs (sandbox company has none → WO wip blank, VERIFIED S2) |
| Item.lead_time_days | make_material_request | schedule_date when row has none |
| Item.default_material_request_type, min_order_qty, safety_stock, purchase_uom, is_sub_contracted_item, default_bom | raw-material and sub-assembly logic | 6.5/6.6 |
| Item Default.default_warehouse (company), default_supplier | 6.6 / 6.5 | |
| UOM.must_be_whole_number | 6.6 | ceil |
| BOM.track_semi_finished_goods, default_source_warehouse | 6.5 / 6.7 | |

### 5.4 Every message (exact text, source, verified?)
| # | Text | Where | Type |
|---|---|---|---|
| M1 | "No items are available in the sales order {0} for production" | validate_sales_orders | throw, title "Production Plan Already Submitted" — VERIFIED S1 |
| M2 | "No items are available in sales orders {0} for production" (comma-joined) | validate_sales_orders, >1 SO | throw — CODE |
| M3 | "Sales orders are not available for production" | get_open_sales_orders | msgprint — VERIFIED S1 |
| M4 | "Please fill the Sales Orders table" title "Sales Orders Required" | get_so_items | throw — VERIFIED S1 |
| M5 | "Please fill the Material Requests table" title "Material Requests Required" | get_mr_items | throw — VERIFIED S3 |
| M6 | "{0} created" with a filtered list link (e.g. "Work Order created" linking `/desk/work-order?name=["in", [...]]`) | make_work_order (WOs, POs) | msgprint — VERIFIED S2/S10 |
| M7 | "No Work Orders were created" | make_work_order | msgprint — VERIFIED S7b |
| M8 | "No Purchase Orders were created" | make_work_order (shown whenever no PO, i.e. almost always) | msgprint — VERIFIED S2 |
| M9 | "Item {0} is not a subcontracted item" title "Invalid Item" | make_material_request, row type Subcontracting | throw — CODE |
| M10 | "All items are already requested" | make_material_request | msgprint — VERIFIED S7 |
| M11 | "{0} created" (comma_and of MR links) | make_material_request | msgprint — VERIFIED S7 |
| M12 | "No material request created" | make_material_request (unreachable) | — |
| M13 | "Row #{0}: Please select the Sub Assembly Warehouse" | get_sub_assembly_items when Consider Projected Qty = 1 and no warehouse | throw — VERIFIED S4 |
| M14 | "Row #{0}: Please select Item Code in Assembly Items" | get_sub_assembly_items | throw — CODE |
| M15 | "Row #{0}: Please select the BOM No in Assembly Items" | get_sub_assembly_items | throw — CODE |
| M16 | "Row #{0}: Since 'Track Semi Finished Goods' is enabled, the BOM {1} cannot be used for Sub Assembly Items" | get_sub_assembly_items | msgprint, row skipped — CODE |
| M17 | "As there are sufficient Sub Assembly Items, Work Order is not required for Warehouse {0}." + `<br><br>` + "If you still want to proceed, please disable '{0}' checkbox." ({0} = label "Consider Projected Qty in Calculation"), title "Note" | get_sub_assembly_items | msgprint — VERIFIED S4b (only appears when the BOMs have **no** sub-assemblies at all; see bug B6) |
| M18 | "Items to Manufacture are required to pull the Raw Materials associated with it." title "Items Required" | get_items_for_material_requests | throw — VERIFIED S6 |
| M19 | "For row {0}: Enter Planned Qty" | get_items_for_material_requests | throw — CODE |
| M20 | "As there are sufficient raw materials, Material Request is not required for Warehouse {0}." + `<br><br>` + "If you still want to proceed, please enable {0}." ({0} bold label "Consider Projected Qty in Calculation (RM)"), title "Note" | get_items_for_material_requests when result empty | msgprint — CODE (rows with 0 qty are still returned, so it rarely appears: VERIFIED S6 l) |
| M21 | "UOM Conversion factor ({0} -> {1}) not found for item: {2}" | _adjust_required_qty_for_uom | throw — CODE |
| M22 | "Sub assembly item references are missing. Please fetch the sub assemblies and raw materials again." | on_submit | throw — CODE |
| M23 | "Stock Reservation Entries Created" | reserve_stock_for_production_plan | alert — VERIFIED S9 |
| M24 | "Row #{0}: Stock not available to reserve for the Item {1} in Warehouse {2}." (bold item/warehouse), title "Stock Reservation", orange | StockReservation | msgprint — VERIFIED S9 |
| M25 | "Stock has been unreserved for work order {0}." | cancel_stock_reservation_entries | alert — VERIFIED S9 |
| M26 | "Select the Warehouse" | JS get_items_for_mr / transfer_materials | throw — CODE |
| M27 | "Please enter Item first" | JS bom_no query | msgprint — CODE |
| M28 | "Do you want to submit the material request" | JS confirm | — CODE |
| M29 | "Row {0} in {1} {2}: Work Order quantity after process loss {3} exceeds the remaining allowed quantity {4}." title "Production Plan Quantity Exceeded" (`OverProductionError`) | woq.validate_work_order (WO before_submit / production) | throw — VERIFIED S11 ("Row 1 in Production Plan Item MFG-PP-2026-00034: Work Order quantity after process loss 12.0 exceeds the remaining allowed quantity 10.0.") |
| M30 | "Work Order must reference only one Production Plan row." | woq.lock_plan_row | throw — CODE |
| M31 | "Work Order must reference a row in Production Plan {0}." | woq.lock_plan_row | throw — CODE |
| M32 | "Quantity cannot be greater than {0} for Item {1}" | Material Request validate_pp_qty | throw — VERIFIED S7 ("…than 0.0 for Item SPEC-A NS1") |
| M33 | "Sales Order {0} is not available for production" | sales_order.make_production_plan | throw — VERIFIED S1 |
| M34 | "Invalid {0}" (PermissionError) | _authorize_mr_request | throw — CODE |
| M35 | "Default BOM for {0} not found" | get_item_data → get_item_details | throw — CODE |
| M36 | Frappe: "Cannot delete or cancel because Production Plan {0} is linked with {1} {2}" | cancel | VERIFIED S8 |
| M37 | Frappe: "Row #1: Not allowed to change Planned Start Date after submission from {old} to {new}" | update after submit | VERIFIED S8 |
| M38 | JS reservation: "Please select items to reserve.", "No reserved stock to unreserve.", "Please select items to unreserve.", freeze "Reserving Stock...", "Unreserving Stock..." | stock_reservation.js | CODE |
| M39 | "Item {0}: {1} qty produced. " | show_progress | CODE |

---

## 6. Algorithms (pseudocode, file:line)

### 6.1 Saving a draft — see 5.1. Temporary-name re-link (`pp.py:209`)
```
before_save (browser): for r in po_items: r.temporary_name = r.name        # "new-production-plan-item-xyz"
validate (server):     map = {r.temporary_name: r.name for r in po_items if r.temporary_name}
                       for s in sub_assembly_items:
                           if s.production_plan_item not in {r.name}: s.production_plan_item = map.get(s.production_plan_item)
```
Why: Get Sub Assembly Items runs on unsaved rows, so sub rows point at browser names. VERIFIED S7.

### 6.2 Get Sales Orders — `get_sales_orders(self)` (`pp.py:1598`)
```
SELECT DISTINCT so.name, so.transaction_date, so.customer, so.base_grand_total
FROM Sales Order so, Sales Order Item soi
WHERE soi.parent = so.name AND so.docstatus = 1 AND so.status NOT IN ('Stopped','Closed')
  AND so.company = plan.company
  AND soi.qty > soi.production_plan_qty                         # something left to plan
  [AND so.transaction_date >= from_date] [AND so.transaction_date <= to_date]
  [AND soi.delivery_date >= from_delivery_date] [AND soi.delivery_date <= to_delivery_date]
  [AND so.customer = customer] [AND so.project = project] [AND so.status = sales_order_status]
  [AND soi.item_code = item_code  (only if the Item exists)]
  AND ( EXISTS active BOM (bom.is_active=1 [AND bom.item = item_code-or-its-template if item filter, else bom.item = soi.item_code ... see note])
        OR EXISTS Packed Item pi of this SO for this soi.item_code whose pi.item_code has an active BOM )
```
Note: without an item filter, subquery 1 is just "any active BOM exists anywhere" (it is not correlated to the SO item) — so every open SO with qty > production_plan_qty is listed, even SOs whose items have no BOM; such SOs then yield no rows in Get Finished Goods. With item filter: `bom.item = item_code` if that item has a submitted BOM, else `bom.item = template (variant_of)`.
`add_so_in_table`: clear `sales_orders`, append {sales_order, sales_order_date = transaction_date, customer, grand_total = base_grand_total}. `status` column stays empty. If none → M3.
VERIFIED S1: item filter FG1 returned both SOs with FG1 (incl. SO1 that also has FG2); `to_delivery_date 2027-01-31` kept only SO1 (delivery 2027-01-10) and dropped SO2 (2027-02-20); draft SO never listed; after the plan was submitted the SOs disappeared (production_plan_qty = qty).

### 6.3 Get Material Request — `get_pending_material_requests` (`pp.py:247`)
```
SELECT DISTINCT mr.name, mr.transaction_date FROM Material Request mr, Material Request Item mri
WHERE mri.parent = mr.name AND mr.material_request_type = 'Manufacture' AND mr.docstatus = 1
  AND mr.status != 'Stopped' AND mr.company = plan.company AND mri.qty > IFNULL(mri.ordered_qty,0)
  AND EXISTS (active BOM with bom.item = mri.item_code)
  [AND mr.transaction_date >= from_date] [<= to_date] [AND mri.warehouse = warehouse] [AND mri.item_code = item_code]
clear material_requests; append {material_request, material_request_date = transaction_date}
```
VERIFIED S3: Manufacture MR listed; Purchase-type MR and MR for an item without BOM not listed; after WOs were submitted for all MR lines the MR was no longer listed (MR ordered_qty = qty, status "Ordered", per_ordered 100).

### 6.4 Get Finished Goods — `get_items` (`pp.py:328`)
`po_items = []`; Sales Order → `get_so_items`; Material Request → `get_mr_items`. (Get Items From blank → nothing.)

**6.4.1 get_so_items** (`:353`)
```
if no sales_orders rows with a value: throw M4
items = SELECT DISTINCT soi.parent, item_code, warehouse, (stock_qty - stock_reserved_qty) AS qty, work_order_qty,
        delivered_qty, conversion_factor, description, soi.name, bom_no
        FROM Sales Order Item soi
        WHERE parent IN so_list AND docstatus=1 AND (stock_qty - stock_reserved_qty) > work_order_qty
          [AND item_code = plan.item_code] AND EXISTS(active BOM for the item (or its template when item filter))
for each: pending_qty = qty - max(work_order_qty, delivered_qty * conversion_factor, 0)
packed = product-bundle components: for SO items whose Packed Items have an active BOM:
        pending_qty = (work_order_qty > delivered_qty) ? (soi.qty - work_order_qty) * pi.qty / soi.qty
                                                       : (soi.qty - delivered_qty) * pi.qty / soi.qty
        (rows only where there is still something to make), carries parent_item (bundle) -> product_bundle_item
add_items(items + packed); calculate_total_planned_qty()
```
Note: SO lines are **not** filtered by production_plan_qty here — a line already covered by another plan is fetched again as long as no Work Order covers it (6.2 filters SOs, not lines).

**6.4.2 get_mr_items** (`:458`): throw M5 if empty; `SELECT DISTINCT parent, name, item_code, warehouse, description, bom_no, (qty - ordered_qty) * conversion_factor AS pending_qty FROM Material Request Item WHERE parent IN mr_list AND docstatus=1 AND qty > ordered_qty AND EXISTS active BOM [AND item_code = plan.item_code]`; `add_items`. VERIFIED S3.

**6.4.3 add_items(items)** (`:504`)
```
refs = {}
for data in items:
    if not data.pending_qty: continue
    item_details = work_order.get_item_details(item_code, throw=False)   # default BOM (or template's), stock_uom, description
    if combine_items:                                   # "Consolidate Sales Order Items"
        bom_no = data.bom_no or item_details.bom_no
        if bom_no in refs:                              # same BOM already has a row -> merge
            refs[bom_no].so_details.append({sales_order: data.parent, sales_order_item: data.name, qty: data.pending_qty})
            refs[bom_no].qty += data.pending_qty
            continue
        refs[bom_no] = {qty: pending, po_item_ref: data.name (first SO line), so_details: [that line]}
    bom_no = data.bom_no or item_details.bom_no or ""
    if not bom_no: continue                             # items without a BOM are silently skipped
    append po_items {warehouse: data.warehouse, item_code, description, stock_uom, bom_no,
                     planned_qty = pending_qty, pending_qty, planned_start_date = now_datetime(),
                     product_bundle_item = data.parent_item}
    (defaults applied: include_exploded_items = 1)
    if Sales Order:    sales_order = data.parent, sales_order_item = data.name, description = data.description
    if Material Request: material_request = data.parent, material_request_item = data.name, description = data.description
if refs:
    for every po row: planned_qty = pending_qty = refs[row.bom_no].qty; sales_order = ""   # sales_order_item is KEPT (= first SO line)
    add_pp_ref(refs): for each bom, each so_detail -> prod_plan_references {item_reference: po_item_ref, sales_order, sales_order_item, qty}
```
Consolidation key is the **BOM**, not the item. Rows keep `sales_order_item` of the first SO line; that value links the WO back to `prod_plan_references.item_reference`.
VERIFIED S1 (no consolidation: 3 rows FG1 10 / FG2 4 / FG1 6, each with its SO) and S2 (consolidation: FG1 16 + FG2 4, sales_order "", sales_order_item = first SO line; references: (25vetou8eo, SO1, 25vetou8eo, 10), (25vetou8eo, SO2, 2612jnnk4e, 6), (25vl1enbdv, SO1, 25vl1enbdv, 4)).

**6.4.4 combine_so_items** (`:303`, the checkbox change)
```
if combine_items and po_items:
    items = [{parent: row.sales_order, item_code, warehouse, qty: row.pending_qty, pending_qty: row.pending_qty,
              conversion_factor: 1, description, bom_no}  for row in po_items]      # NOTE: no "name"
    po_items = []; add_items(items)
else: get_items()
```
VERIFIED S2: unticking re-fetches per-SO rows; ticking on existing rows merges quantities but **loses `sales_order_item`** on po rows and references (`item_reference` None, `sales_order_item` None) — bug B2.

### 6.5 Get Sub Assembly Items (`pp.py:1055`, recursive helper `get_sub_assembly_items` `:2093`)
```
sub_assembly_items = []; store = []; bin_details = {}
track_sfg = True
for row in po_items:
    if skip_available_sub_assembly_item and not sub_assembly_warehouse: throw M13 (row.idx)
    if not row.item_code: throw M14;  if not row.bom_no: throw M15
    if BOM(row.bom_no).track_semi_finished_goods: msgprint M16; continue
    track_sfg = False
    bom_data = []
    explode(already=[i.production_item for i in store], bin_details, row.bom_no, bom_data, row.planned_qty, company,
            warehouse=sub_assembly_warehouse, skip=skip_available_sub_assembly_item)
    set_sub_assembly_items_based_on_level(row, bom_data, manufacturing_type)
    store += bom_data
if not track_sfg and not store and skip: msgprint M17
if combine_sub_items: store = combine_subassembly_items(store)
for idx, r in enumerate(store): r.idx = idx+1; append to sub_assembly_items
set_default_supplier_for_subcontracting_order()

explode(already, bin_details, bom_no, bom_data, to_produce_qty, company, warehouse, indent=0, skip):
  for d in BOM Items of bom_no (ordered by idx; d.value = BOM Item.bom_no; expandable = bom_no set):
    if not expandable: continue                                    # raw materials ignored here
    stock_qty = d.stock_qty / BOM(bom_no).quantity * to_produce_qty;  required_qty = stock_qty
    if skip and d.item_code not in already:
        bins = bin_details.setdefault(d.item_code, get_bin_details(d, company, for_warehouse=warehouse))  # warehouse + its children
        for b in bins:
            b.original_projected_qty = b.projected_qty
            if b.original_projected_qty > 0:
                if b.original_projected_qty >= stock_qty: b.original_projected_qty -= stock_qty; stock_qty = 0; continue
                else: stock_qty -= b.original_projected_qty; already.append(d.item_code)
    elif warehouse: bin_details.setdefault(d.item_code, get_bin_details(d, company, for_warehouse=warehouse))
    if not d.is_phantom_item:
        bom_data.append({actual_qty: first bin actual_qty or 0, projected_qty: first bin projected_qty or 0,
            parent_item_code: BOM(bom_no).item, description, production_item: d.item_code, item_name, stock_uom, uom: stock_uom,
            bom_no: d.value, is_sub_contracted_item, bom_level: indent, indent,
            stock_qty: round(stock_qty), required_qty: round(required_qty), main_bom: bom_no})
    explode(..., d.value, bom_data, stock_qty (already netted), ..., indent+1)    # children sized on the NETTED qty

set_sub_assembly_items_based_on_level(row, bom_data, manufacturing_type):
  is_group = Warehouse(sub_assembly_warehouse).is_group
  for data: qty = stock_qty; production_plan_item = row.name; schedule_date = row.planned_start_date
            type_of_manufacturing = manufacturing_type or ("Subcontract" if is_sub_contracted_item else "In House")
            if not is_group: fg_warehouse = sub_assembly_warehouse          # group warehouse -> fg_warehouse left blank
            if not combine_sub_items: sales_order = row.sales_order; sales_order_item = row.sales_order_item

combine_subassembly_items: key (production_item, fg_warehouse, bom_no, type_of_manufacturing):
  merge -> qty += , required_qty += , stock_qty += , bom_level = max(...); production_plan_item/sales_order of FIRST row kept.

set_default_supplier_for_subcontracting_order: for Subcontract rows, supplier = Item Default.default_supplier (any company row) of production_item.
```
`manufacturing_type` is accepted by the whitelisted method but the form never passes it (all callers use none).
VERIFIED S4/S4b (FG1 ×10, Stores holds 5 SUB1):
- skip=1, warehouse Stores: SUB1 required 20, projected 5, actual 5, **qty 15**, level 0; SUB2 required 15, qty 15, level 1; fg_warehouse Stores; schedule_date = FG row planned_start_date (2027-01-04 09:00); type In House.
- skip=0: SUB1 qty 20, SUB2 qty 20 (projected still displayed).
- group warehouse All Warehouses: projected includes children (5); fg_warehouse blank.
- two FG rows (10 and 4), no consolidation → 4 rows (20/20/8/8); consolidation → SUB1 28, SUB2 28.
- 105 SUB1 in stock → SUB1 qty 0 and SUB2 qty 0 rows are still added; message M17 NOT shown.
- FG2 (BOM without sub-assemblies), skip=1 → no rows and M17 "As there are sufficient Sub Assembly Items…" is shown (misleading).
- 25 SUB1 in stock, two FG rows ×10: row 1 SUB1 qty 0 (5 left), row 2 SUB1 qty **20** (the 5 left are ignored because SUB1 is already in the store list) — bug B5.

### 6.6 Raw materials — `get_items_for_material_requests(doc, warehouses, get_parent_warehouse_data)` (`pp.py:1783`)

**6.6.1 Main flow**
```
permission checks (5.2)
if warehouses: warehouses = unique(expand each to its descendants if a group, else itself)       # get_warehouse_list
    if doc.for_warehouse and not get_parent_warehouse_data and for_warehouse in warehouses: remove it
mr_items = []
rows = doc.po_items or doc.items
for sa in doc.sub_assembly_items where type_of_manufacturing == "Material Request":
    rows.append({item_code: sa.production_item, required_qty: sa.qty, include_exploded_items: 0})
if no row has item_code: throw M18
sa_qty = {}   # only if skip_available_sub_assembly_item and sub_assembly_items exist:
              # sum qty per (production_item, bom_no, type) then key by (production_item, bom_no)
so_item_details = {}            # sales_order -> {key -> details}
for data in rows:
    if sub_assembly_items exist and not data.include_exploded_items: data.include_exploded_items = 1   # forced!
    planned_qty = data.required_qty or data.planned_qty
    ignore = data.ignore_existing_ordered_qty or doc.ignore_existing_ordered_qty
    item_details = {}
    if data.bom or data.bom_no:
        if data.required_qty: bom_no = data.bom; include_non_stock = 1; include_subc = include_exploded ? 1 : 0
        else:                 bom_no = data.bom_no; include_subc = doc.include_subcontracted_items; include_non_stock = doc.include_non_stock_items
        if not planned_qty: throw M19
        if include_exploded and doc.skip_available_sub_assembly_item and doc.sub_assembly_items:
             item_details = get_raw_materials_of_sub_assembly_items(...)            # 6.6.3, keys (item, main_bom)
        elif include_exploded and include_subc:
             item_details = get_exploded_items(...)                                 # 6.6.2a, from BOM Explosion Item
        else:
             item_details = get_subitems(...)                                       # 6.6.2b, recursive BOM Item walk
    elif data.item_code:                                                            # "Material Request" sub-assembly rows
        item_details[item] = {item master: item_name, purchase_uom (or stock), default_warehouse (Item field), min_order_qty,
                              default_material_request_type, qty: planned_qty or 1, is_sub_contracted, description, stock_uom,
                              conversion_factor (purchase uom -> stock, 1 if none), safety_stock}
    for key, d in item_details: d.qty = round(d.qty, precision of Material Request Plan Item.quantity)
        merge into so_item_details[data.sales_order][key] (qty added if key repeats)
consumed = defaultdict(float)
warehouse = doc.for_warehouse
for sales_order, dict in so_item_details:
    for d in dict.values():
        warehouse = warehouse or d.source_warehouse or d.default_warehouse          # BUG B8: sticks after first item
        bin = get_bin_details(d, company, warehouse)[0] or {}
        if d.qty > 0: mr_items.append(get_material_request_items(doc, d, sales_order, company, ignore, include_safety_stock,
                                                               warehouse, bin, consumed))
if (ignore or get_parent_warehouse_data) and warehouses:                            # transfer split, 6.6.6
    locations = _get_transfer_locations(mr_items, warehouses, company)
    new = []; for item in mr_items: get_materials_from_other_locations(item, warehouses, new, company, consider_moq, locations[item])
    mr_items = new
if doc.consider_minimum_order_qty: _apply_minimum_order_qty(mr_items)               # 6.6.5
if not mr_items: msgprint M20
return mr_items
```
Rows grouped by `sales_order` of the source po row: a plan with SO-linked rows gets one raw-material row per (SO, item); consolidated/manual plans get one row per item (or per (item, BOM) on the sub-assembly path).

**6.6.2a get_exploded_items** (`:1298`): `SELECT SUM(bei.stock_qty / IFNULL(bom.quantity,1)) * planned_qty AS qty, item_name, item_code, bei.description, bei.stock_uom, min_order_qty, bei.source_warehouse, default_material_request_type, item_default.default_warehouse (company), purchase_uom, uom_conversion(purchase_uom).conversion_factor, safety_stock, bom.item AS main_bom_item, bom.name AS main_bom FROM BOM Explosion Item bei JOIN BOM JOIN Item … WHERE bei.docstatus<2 AND bei.is_sub_assembly_item=0 AND bom.name = bom_no AND (include_non_stock ? is_stock_item IN (0,1) : is_stock_item = 1) GROUP BY item_code, stock_uom`; missing conversion factor with purchase_uom → `get_uom_conversion_factor` (item, then template, then UOM Conversion Factor table). `main_item_code`/`from_bom` = the **FG** (VERIFIED S6 a: all rows main FG1/BOM-FG1).

**6.6.2b get_subitems** (`:1362`, used when row include_exploded_items = 0 or include_subcontracted_items = 0): one BOM level via BOM Item: qty = parent_qty × Σ(stock_qty / bom.quantity) × planned_qty, ordered by idx, includes phantom items regardless of stock flag.
```
for d in rows:
    if not include_exploded or not d.default_bom: add/accumulate item_details[d.item_code]   # an item WITH a default BOM is kept as a line when not exploding
    if d.is_phantom_item or (include_exploded and d.default_bom):
        if (type in (Manufacture, Purchase) and not subcontracted) or (subcontracted and include_subcontracted) or phantom:
            if d.qty > 0: recurse into d.default_bom with parent_qty = d.qty
return item_details without phantom items
```
VERIFIED S6 f (include_exploded_items 0 on the row): SUB1 appears as a raw-material row of type **Manufacture**, qty 20 → 15 after projected 5; RM1/RM3 not exploded. S6 g (include_subcontracted_items 0, exploded): recursive walk; RM1 main_item SUB1/BOM-SUB1, RM3 main SUB2/BOM-SUB2.

**6.6.3 get_raw_materials_of_sub_assembly_items** (`:2271`; used when sub-assembly rows exist and Consider Projected Qty (sub) = 1):
```
for item in BOM Item rows of bom_no (docstatus=1, not is_sub_assembly_item, stock filter or phantom), grouped by (item_code, stock_uom):
    key = (item_code, item.bom_no); existing_key = (item_code, item.bom_no or main_bom)
    if item.bom_no and not phantom and key not in sa_qty: continue              # sub-assembly not in plan -> its RMs skipped
    if not phantom and existing_key in existing: continue
    if item.bom_no:
        qty = phantom ? item.qty : sa_qty[key]                                    # the NETTED qty to make
        recurse(item.bom_no, planned_qty = qty); if not phantom: existing.add(existing_key)
    else: item_details[(item_code, main_bom)] += item   (qty = Σ stock_qty / bom.quantity × planned_qty)
```
Effect: raw materials are needed only for the sub-assembly qty still to make, and each RM row carries main_item_code = the sub-assembly whose BOM uses it. VERIFIED S6 h: RM1 30 (= 15 SUB1 × 2, main SUB1), RM3 60 (= 15 SUB2 × 4, main SUB2), RM2 30 & NS1 10 (main FG1). With sub-assemblies fetched with skip = 0 (S6 h2) the explosion path is used: RM1 40, RM3 80, main FG1.

**6.6.4 Required qty per row** — `_required_qty_for_mr` (`:1667`) and `get_material_request_items` (`:1453`)
```
safety = include_safety_stock ? item.safety_stock : 0
projected = ignore_existing_ordered_qty ? max(0, bin.projected_qty) : 0         # "Consider Projected Qty (RM)"
available = projected - consumed[(item, warehouse)]
required  = max(0, qty - (available - safety))
consumed[(item, warehouse)] += qty - required
if purchase_uom blank: purchase_uom = stock_uom
if purchase_uom != stock_uom and no conversion factor (and not download): throw M21
if UOM(purchase_uom).must_be_whole_number: required = ceil(required)          # ceil of the STOCK qty (twice: here and in get_material_request_items)
cf = 1; if default_material_request_type == "Purchase" and purchase_uom != stock_uom: cf = conversion factor of purchase_uom
moq = consider_minimum_order_qty ? item.min_order_qty : 0
quantity = _quantity_in_purchase_uom(required, cf, moq)
row = {item_code, item_name, quantity, conversion_factor: cf, required_bom_qty: qty, stock_uom,
       warehouse: warehouse or source_warehouse or default_warehouse or item-group default warehouse,
       safety_stock, actual_qty, projected_qty, ordered_qty, reserved_qty_for_production (from bin),
       min_order_qty, material_request_type: item.default_material_request_type, sales_order, description,
       uom: purchase_uom or stock_uom, main_item_code: main_bom_item, from_bom: main_bom}

_quantity_in_purchase_uom(required, cf, moq):                                   # :1512
    moq = min(moq, required)                                                     # cap at requirement
    quantity = round(required / cf, precision)
    if moq and quantity*cf < moq <= required: quantity = ceil_to_precision(moq / cf)
```
VERIFIED S6 (FG1 ×10, for_warehouse Stores holding RM1 15, RM2 12):
| Case | RM1 | RM2 (Box, cf 10, ss 20, moq 50) | RM3 | NS1 |
|---|---|---|---|---|
| a) defaults (projected on) | 40−15 = **25** | 30−12 = 18 → **1.8 Box** | 80 | 10 |
| b) projected off | 40 | 3.0 Box | 80 | 10 |
| c1) safety on, projected on | 25 | 30−(12−20) = 38 → 3.8 Box | 80 | 10 |
| c2) safety on, projected off | 40 | 30+20 = 50 → 5.0 Box | 80 | 10 |
| d) MOQ on | 25 | 18 → raised to 50 → **5 Box** | 80 | 10 |
| e) non-stock off | 25 | 1.8 Box | 80 | — |
| l) all in stock | **0** | **0** | **0** | (rows still returned with quantity 0) |
Fractional purchase-UOM quantities (1.8 Box) are produced although Box is whole-number → Create Material Request fails (bug B3, VERIFIED S7).

**6.6.5 Minimum order qty pass** — `_apply_minimum_order_qty` (`:1526`), only when Consider Minimum Order Qty:
```
group rows of type Purchase/Subcontracting with quantity > 0 by (item_code, warehouse, type, supplier)
for each group: surplus = 0
   for each sales order (sorted by name, "" first):
      demand = Σ stock_qty(row)                    # quantity × cf
      cover rows from surplus (reduce rows in order)
      moq = max(row.min_order_qty); total = Σ stock_qty
      if 0 < total < moq: raise the first positive row by (moq - total)   # converted back to purchase UOM, ceil if whole-number UOM
      surplus += purchased - demand
```
So each Sales Order either buys at least the MOQ or is covered by an earlier SO's surplus. VERIFIED S6 d (single group: 18 Nos → 50 Nos = 5 Box).

**6.6.6 Transfer split** (`:1963-1976`, `:1999-2079`) — only when warehouses are given (Transfer dialog) and (Consider Projected Qty (RM) = 1 or download):
```
locations[item] = pick_list.get_available_item_locations(item, warehouses, Σ required stock qty, company, ignore_validation=True)
for item row:
    required = quantity (× cf if purchase_uom != stock_uom)       # to stock UOM
    for loc in locations (shared across rows of the same item, consumed as used):
        q = min(required, loc.qty); if q <= 0: continue; loc.qty -= q; required -= q
        add (or add to) a copy of the row: {quantity: q, material_request_type: "Material Transfer", uom: stock_uom,
                                           from_warehouse: loc.warehouse, conversion_factor: 1}
    if round(required) > 0: (ceil if purchase UOM whole) row.quantity = _quantity_in_purchase_uom(required, cf, moq); keep row (type unchanged)
```
VERIFIED S6 i (Transfer From T1, T2; RM1 30 in T2, RM3 50 in T1): RM1 → Material Transfer 25 from T2 (no purchase row); RM3 → Material Transfer 50 from T1 + Purchase 30; RM2/NS1 unchanged. i2 (projected off) → no split. i4 (group All Warehouses) → same split (children expanded, for_warehouse removed). "Get Items for Purchase Only" passes `[{warehouse: for_warehouse}]`, which is removed → never splits.

### 6.7 Create Work Order / Subcontract PO — `make_work_order` (`pp.py:785`)
```
self.reload()                                         # unsaved form edits are ignored
defaults = Company default_wip/fg/scrap warehouses
pending = ProductionPlanWorkOrderQuantities(name).get_pending_quantities(self)      # 6.10.1: planned - SUBMITTED WO qty
# finished goods
for d in po_items:
    item = {production_item: d.item_code, use_multi_level_bom: d.include_exploded_items, sales_order, sales_order_item,
            material_request, material_request_item, bom_no, description, stock_uom, company,
            source_warehouse: BOM(bom_no).default_source_warehouse, fg_warehouse: d.warehouse, production_plan: name,
            production_plan_item: d.name, product_bundle_item, planned_start_date: d.planned_start_date,
            project: plan.project or SO.project, qty: pending[production_plan_item][d.name]}
    if sub_assembly_items exist: use_multi_level_bom = 0          # sub-assemblies get their own WOs
    fill blank wip/fg/scrap from company defaults
    create_work_order(item)
# sub-assemblies
for row in sub_assembly_items:
    Subcontract -> collect per supplier; Material Request -> skip
    In House: data = {source_warehouse: BOM default_source_warehouse, wip/fg/scrap from company, company}
              copy if set: production_item, item_name, fg_warehouse, description, bom_no, stock_uom, bom_level, schedule_date,
                           sales_order, sales_order_item
              qty = pending[production_plan_sub_assembly_item][row.name]; use_multi_level_bom = 0;
              production_plan, production_plan_sub_assembly_item = row.name
              if qty <= 0: skip; create_work_order(data)
make_subcontracted_purchase_order(per supplier)
msg "Work Order created"/"Purchase Order created" (M6) or M7 / M8

create_work_order(item):                                      # :937
    if qty <= 0: return
    wo = new Work Order; wo.update(item); wo.reserve_stock = plan.reserve_stock
    wo.planned_start_date = item.planned_start_date or item.schedule_date
    if item.warehouse: wo.fg_warehouse = item.warehouse
    wo.set_work_order_operations(); wo.set_required_items()
    wo.flags.ignore_mandatory = ignore_validate = True; wo.company = plan.company; wo.insert()   # DRAFT, no validation
    OverProductionError -> swallowed (no WO)

make_subcontracted_purchase_order(per supplier rows):         # :876
    drop rows where qty == received_qty; partially PO'd rows: qty -= received_qty
    PO {company, supplier, schedule_date = first row schedule_date (date) or today, is_subcontracted = 1}
    per row: items {fg_item: production_item, warehouse: fg_warehouse, production_plan_sub_assembly_item, bom: bom_no,
                    production_plan, fg_item_qty: qty, schedule_date, qty, description, production_plan_item, sales_order, sales_order_item}
    po.set_service_items_for_finished_goods(); set_missing_values(); ignore_mandatory/validate; insert (Draft)
```
Facts VERIFIED (S2, S3, S7b, S8, S10, S11):
- WOs are created as **Draft**, wip_warehouse blank when Company has no default (S2), fg_warehouse = plan row warehouse (FG) or sub row fg_warehouse (Stores for sub-assemblies, S7b), `use_multi_level_bom` = 1 without sub-assembly rows, 0 with them.
- **Planned start date**: WO.planned_start_date = plan row planned_start_date (2027-01-04 09:00 / 2027-01-06 10:30); sub-assembly WOs get the FG row's date too (schedule_date = FG planned_start_date; no backward scheduling). Changing the date on the plan after WOs exist does not touch the WOs (no link); after submit the date cannot be changed at all (M37).
- One WO per plan row (never merged), even two rows of the same item.
- Draft WOs are not counted: clicking again creates **duplicate drafts** (S7b: 3 → 6 WOs; S11; S10). Once WOs are submitted, pending = 0 → "No Work Orders were created" (S7b).
- Partial: after a 6-of-10 WO was submitted, the next click made a WO for the remaining 4 (S11).
- SO-linked rows: WO.sales_order/sales_order_item copied; consolidated rows: WO.sales_order "" and sales_order_item = first SO line (S2). MR-linked rows: WO.material_request(+_item) copied (S3).
- WO quantity cap on submit: `woq.validate_work_order` (M29), allowance Manufacturing Settings.overproduction_percentage_for_work_order (S11: 12 > 10 refused).
- Subcontract rows: **crash** — `set_service_items_for_finished_goods` passes a Python `set` to `get_subcontracting_boms_for_finished_goods`, which builds `finished_good = {'SPEC-A SUBC'}` → MariaDB 1064 syntax error; the whole call fails, so not even the FG WOs are created (bug B1, VERIFIED S10). With an in-process workaround (set→list) the PO is created: service item SPEC-A SVC qty 12, fg_item SUBC fg_item_qty 12, schedule 2027-01-05, warehouse Stores, supplier = Item Default default_supplier; a second click creates another draft PO (draft POs are not counted); after the PO was submitted, received_qty = 12 and no further PO is made.

### 6.8 Create Material Request — `make_material_request` (`pp.py:974`)
```
validate_mr_subcontracted (M9)
map = {}
for item in mr_items:
    q = round(item.quantity - item.requested_qty); if q <= 0: continue
    type = item.material_request_type or Item.default_material_request_type
    key = f"{item.sales_order}:{type}:"                    # one MR per (sales order, type)
    schedule_date = item.schedule_date or today + Item.lead_time_days
    MR (new per key) {transaction_date: today, status: Draft, company, material_request_type: type}
    MR.items += {item_code, from_warehouse (only for Material Transfer), qty: q, uom: item.uom, schedule_date,
                 warehouse: item.warehouse, sales_order, production_plan: name, material_request_plan_item: item.name,
                 project: SO.project}
if none: msgprint M10; return
for MR: ignore_permissions; set_missing_values; save; if doc.submit_material_request: submit
msgprint M11
```
Material Request side: `validate_pp_qty` (every save) — for lines with material_request_plan_item, `qty > (plan.quantity − plan.requested_qty)` → M32. On MR submit/cancel `update_requested_qty_in_production_plan`: plan row requested_qty ± MR line qty (`db.set_value`), then plan `set_status()` + `db_set status`.
VERIFIED S7: one Purchase MR with 4 lines (RM2 2 Box = 20 stock qty), title "Purchase Request for SPEC-A NS1, SPEC-A RM2, SPEC-A RM1", schedule_date today; requested_qty unchanged while Draft; second click while draft existed created a **second draft MR** (8 MR lines); submitting the first MR → requested_qty = quantity on all rows, plan status "Material Requested", Bin indented_qty up; submitting the duplicate → M32 "Quantity cannot be greater than 0.0 for Item SPEC-A NS1"; third click → M10. S8: MR cancel → requested_qty back to 0 and status back to "Submitted".
Note: because the Material Request button hides at status "Material Requested", a partly requested plan cannot request the remaining rows from the UI until a WO moves it to "In Process" (CODE + status VERIFIED).

### 6.9 Close / Re-open / Cancel — see section 3 and 5.1. VERIFIED S8:
- Close → status Closed, `update_bin_qty` → RM1 reserved_qty_for_production_plan 17 → 0, projected −9 → 8.
- While Closed, server methods still work (UI hides the buttons): make_material_request created and submitted an MR (status stayed Closed); make_work_order created a draft WO.
- Re-open → status recalculated ("Material Requested" because of that MR), reservation 17 restored.
- Cancel → draft WOs deleted, bins released, SO production_plan_qty 5 → 0; blocked by submitted WO/MR (M36).

### 6.10 How the plan's quantities are kept up to date
**6.10.1 Pending WO qty** (`woq.py`): committed per row = Σ over **submitted** WOs of `max(0, produced_qty, qty − process_loss_qty)`; pending = max(0, planned (po) / qty (sub In-House) − committed), rounded to WO qty precision. Used by onload (button), make_work_order, and the WO submit cap (planned × (1 + allowance%) − committed of other WOs; lock row FOR UPDATE).

**6.10.2 ordered_qty** (po row / sub row): `wo.update_ordered_qty` (`wo.py:1373`) on WO submit, cancel and close = Σ qty of submitted WOs for that row (closed WOs still counted); then plan `update_status_and_bin_qty()` and RM bins for the WO's required items. VERIFIED S7b (10/15/15 after submit), S11 (6).

**6.10.3 produced_qty / pending_qty / total_produced_qty** (po rows): on every Manufacture stock entry (submit/cancel) `wo.update_work_order_qty` → `update_production_plan_status` (`wo.py:972`): produced = Σ produced_qty of submitted WOs of that po row → `plan.update_produced_pending_qty(produced, row)`: produced_qty = produced, pending_qty = planned − produced, `total_produced_qty = Σ produced` (db_set), `update_status_and_bin_qty` (bins refreshed only when entering/leaving Completed). VERIFIED S7b (4 → pending 6, In Process; 10 → pending 0), S11 (2 of 6).

**6.10.4 wo_produced_qty** (sub rows): `set_produced_qty_for_sub_assembly_item` = Σ produced_qty of submitted WOs of that sub row. VERIFIED S7b (SUB2 15). received_qty (Subcontract rows): PO status updater, `target_field received_qty = Σ fg_item_qty` of submitted PO lines (`purchase_order.py:572`). VERIFIED S10 (12).

**6.10.5 Sales Order Item fields**
- `production_plan_qty` = Σ planned_qty of submitted plan rows with that sales_order + sales_order_item; set on plan submit and cancel. VERIFIED S1 (10/4/6), S8 (5 → 0). Consolidated plans never set it (bug B2a, VERIFIED S2: stays 0).
- `work_order_qty`: non-consolidated → `update_work_order_qty_in_so` = Σ qty of submitted, not-Closed WOs of that SO and item (÷ bundle qty). Consolidated plans (plan has Production Plan Item Reference rows) → `update_work_order_qty_in_combined_so`: for each reference with item_reference == WO's po row sales_order_item: SO line work_order_qty = reference qty (0 when the WO is cancelled). VERIFIED S2 (10/4/6 after the two WOs).

**6.10.6 Bin.reserved_qty_for_production_plan** (affects projected_qty: projected = actual + ordered + indented + planned − reserved − reserved_for_production − reserved_for_sub_contract − reserved_qty_for_production_plan)
- Raw materials (`pp.py:2175`): for each submitted plan not Completed/Closed: plan_qty[warehouse] = Σ (quantity, or required_bom_qty when quantity = 0) × conversion_factor of its mr rows; wo_qty[warehouse] = Σ required_qty of the plan's submitted WO items (source_warehouse set). remaining = per warehouse max(plan − wo, 0) then reduced proportionally by WO qty that landed in other warehouses. Recomputed on plan submit/cancel/close/re-open/complete and on WO submit/cancel/close for the WO's items.
  VERIFIED S7: after submit RM1 15 (= quantity to order, not the BOM need 30), RM2 20 (2 Box × 10), RM3 60, NS1 10; after WOs submitted RM1/RM2/RM3 → 0 (moved to reserved_qty_for_production 30/30/60), NS1 stays 10 (non-stock items are not WO required items → plan reservation never released until Completed/Closed).
- Sub-assemblies (`pp.py:2402`): Σ over submitted, not Completed/Closed plans of (qty if > 0 else required_qty) − wo_produced_qty for (production_item, fg_warehouse), In House rows only. VERIFIED S7 (SUB1 15, SUB2 15 in Stores; SUB2 → 0 after its WO produced 15; both 0 when the plan Completed).

### 6.11 Stock reservation (`pp.py:2444`, `stock_reservation_entry.py:1134`)
```
reserve_stock_for_production_plan(doc, items=None, table_name=None, notify):
  for table in ("sub_assembly_items" {qty: required_qty, warehouse: fg_warehouse}, "mr_items" {qty: required_bom_qty, warehouse: warehouse}):
     if table_name and table != table_name: continue
     sre = StockReservation(doc, items, kwargs)
     docstatus 1: if sre.make_stock_reservation_entries(): alert M23
     docstatus 2: sre.cancel_stock_reservation_entries()
  doc.reload()
make_stock_reservation_entries (per row of `items` or of the table):
  item_code = row.item_code or row.production_item
  warehouse = row.from_warehouse (Material Transfer rows) or row[warehouse_field] or row.warehouse
  qty = row[qty_field]; available = stock balance − open SRE qty in that warehouse
  if not available: msgprint M24 (orange) and continue; reserve min(qty, available)
  SRE {voucher_type "Production Plan", voucher_no, voucher_detail_no = row.production_plan_item or row.name, voucher_qty = qty,
       reserved_qty, available_qty, reservation_based_on Qty (Serial and Batch if item has them)}; submit
  SRE submit -> sets stock_reserved_qty on the plan row (Material Request Plan Item if voucher_detail_no is one, else Sub Assembly row)
```
Then Work Orders created from the plan inherit `reserve_stock`; on WO submit `reserve_stock_for_work_order(is_transfer=True)` transfers the plan's SREs to the WO for matching (item, warehouse) required items (plan SRE → status Closed, new SRE voucher Work Order, from_voucher Production Plan). Subcontracting Orders made from plan POs transfer RM reservations the same way.
VERIFIED S9 (enable_stock_reservation = auto_reserve_stock = 1): new plan got reserve_stock 1; on submit SREs: SUB1 5 (Stores), RM2 12, RM1 15, RM3 7 in **T1** (Material Transfer row → from_warehouse); M24 for SUB2, NS1, RM3 purchase row; mr rows stock_reserved_qty 12/15/7. After WO submit: RM2 and RM1 SREs → Closed and new WO SREs (12, 15) from_voucher Production Plan; SUB1 not transferred (FG WO needs SUB1 from Finished Goods). Unreserve one SRE → cancelled, alert M25.
**Bug B4**: the sub-assembly SRE got `voucher_detail_no` = the **FG row** name (`row.production_plan_item`), not the sub-assembly row → sub row stock_reserved_qty stayed 0, the "Reserve for Sub-assembly" button keeps showing, and a manual reserve then failed with "Stock not available".

### 6.12 Download Required Materials — `download_raw_materials(doc, warehouses)` (`pp.py:1221`)
```
doc.warehouse = None; flags.show_qty_in_stock_uom = 1
items = get_items_for_material_requests(doc, warehouses, get_parent_warehouse_data=True)   # transfer split always runs
CSV header: Item Code, Item Name, Description, Stock UOM, Warehouse, Required Qty as per BOM, Projected Qty,
            Available Qty In Hand, Ordered Qty, Planned Qty, Reserved Qty for Production, Safety Stock, Required Qty
one line per (item, warehouse); repeated keys add their quantity into "Required Qty"
if no for_warehouse: after each item, extra lines for every other warehouse with stock of that item:
    ["", "", "", warehouse, "", projected, actual, ordered, reserved_for_production]   (columns shifted: warehouse lands under "Stock UOM")
filename = plan name (.csv)
```
VERIFIED S11: CSV as above; "Planned Qty" always blank (never filled); RM2 "Required Qty" **12.6** = 12 (a "transfer" from Stores to Stores, stock UOM) + 0.6 (Box) — mixed units and double netting because for_warehouse is kept in the warehouse list (bug B7); no-for_warehouse version adds the shifted extra line for T2.

### 6.13 Small helpers
- `validate_sales_orders(sales_order=None)` (`:157`): list = [sales_order] or all rows; `data = sales_order_query(filters={company, sales_orders})`; none and list non-empty → M1/M2; any SO not in data → M1. (sales_order_query returns SOs with any line qty > production_plan_qty, docstatus 1.) VERIFIED S1 (fully planned SO and draft SO both refused).
- `sales_order_query` (`:2363`): SELECT DISTINCT soi.parent FROM SO JOIN SOI WHERE soi.qty > soi.production_plan_qty AND soi.docstatus = 1 [company] [name IN sales_orders] [item_code] [parent LIKE %txt%] LIMIT page_len OFFSET start. (No customer/status filter: closed SOs are offered.)
- `get_bin_details(row, company, for_warehouse=None, all_warehouse=False)` (`:1699`): warehouse = (not all) for_warehouse or row.source_warehouse or row.default_warehouse; per-warehouse SUM of projected, actual, ordered, reserved_for_production, planned from Bin for the item, restricted to the company's warehouses and (if a warehouse) to it and its descendants (lft/rgt). VERIFIED S11 (all warehouses → Stores 15 + T2 30; group → both; default_warehouse T2 → T2 only).
- `get_so_details(sales_order)`: transaction_date, customer, grand_total.
- `get_item_data(item_code)`: 4.5.

### 6.14 Sales Order → Production Plan (`sales_order.py:1886`)
new plan {company, get_items_from "Sales Order", posting_date today}; if SO not in `get_sales_orders(plan)` → M33; append sales_orders row (date, customer, base_grand_total); `get_items()`; no po_items → M33; return unsaved plan. VERIFIED S1 (FG2 3 from new SO; fully planned SO refused).

---

## 7. Hooks into other doctypes (what each side writes)

| Trigger | Writes | Code |
|---|---|---|
| Plan submit / cancel | Sales Order Item.production_plan_qty | `pp.py:649` |
| Plan submit / cancel / Close / Re-open / Completed | Bin.reserved_qty_for_production_plan (+ projected_qty) for every mr row (item, warehouse) and In-House sub row (item, fg_warehouse) | `pp.py:686`, `bin.py:90,115` |
| Plan submit | Material Request Plan Item.sub_assembly_item_reference | `pp.py:626` |
| Plan submit (reserve_stock) / cancel | Stock Reservation Entry create / cancel; row.stock_reserved_qty | `pp.py:2444` |
| Plan cancel | deletes draft Work Orders | `pp.py:702` |
| make_work_order | inserts draft Work Orders (production_plan, production_plan_item or production_plan_sub_assembly_item, sales_order(+_item), material_request(+_item), planned_start_date, reserve_stock) and draft subcontract Purchase Orders | `pp.py:785-962` |
| make_material_request | inserts Material Requests (draft or submitted) with production_plan, material_request_plan_item | `pp.py:974` |
| Work Order before_submit | cap check against plan row (M29) | `wo.py:996`, `woq.py:17` |
| Work Order submit / cancel / close | plan row ordered_qty; plan status; RM bins; SO work_order_qty (normal or combined); MR ordered_qty (`update_completed_qty_in_material_request`); Bin planned_qty and sub-assembly reserved_qty_for_production_plan of the produced item | `wo.py:1000-1046, 1330-1470` |
| Stock Entry Manufacture submit / cancel | WO produced_qty → plan po row produced_qty / pending_qty, total_produced_qty, status; sub row wo_produced_qty | `wo.py:855-881, 972` |
| Material Request validate | quantity cap vs plan row (M32) | `material_request.py:271` |
| Material Request submit / cancel | plan row requested_qty ±; plan status | `material_request.py:476` |
| Purchase Order submit / cancel (lines with production_plan) | sub row received_qty = Σ fg_item_qty | `purchase_order.py:572`, `status_updater.py:300+` |
| Subcontracting Order from a plan PO | production_plan copied; reserve_stock = auto_reserve_stock or plan.reserve_stock; RM SREs transferred from plan | `purchase_order.py:1075`, `subcontracting_order.py:421` |

---

## 8. Reports

### 8.1 Production Plan Summary (Script Report, ref doctype Production Plan, role Manufacturing User, no total row, not prepared)
Opened from the plan: View › Production Plan Summary (route option production_plan).
**Filter**: `production_plan` Link Production Plan, reqd, query docstatus = 1.
**Columns**: Finished Good (`item_code`, Link Item, 240) · Item Name (`item_name`, 150) · Sales Order (Link, 100) · Document Type (Data, 150) · Document Name (Dynamic Link on document_type, 180) · BOM Level (Int, 100) · Order Qty (`qty`, Float, 120) · Produced / Received Qty (`produced_qty`, Float, 200) · Pending Qty (Float, 110).
**Formatter**: item_code shown as a link coloured red if pending_qty > 0 else green.
**Rows** (`production_plan_summary.py`):
```
order_details[(WO name, production_item)] = submitted WOs of the plan {produced_qty}
order_details[(PO name, fg_item or item_code)] = submitted PO lines of the plan; produced_qty = received_qty / (qty / fg_item_qty)
for row in po_items:
   wos = submitted WOs with production_plan_item = row.name, bom_no = row.bom_no, production_item = row.item_code
   order_qty = planned_qty; total = 0; pending = 0
   for each wo: produced = its produced_qty; pending = order_qty - produced; total += produced
                line {indent 0, item_code, sales_order: row.sales_order, item_name, qty: order_qty, document_type "Work Order",
                      document_name, bom_level 0, produced_qty, pending_qty}; order_qty = pending
   total line {item_code, indent 0, qty: planned_qty, produced_qty: total, pending_qty: pending}
   for sub rows of this po row: docs = submitted PO lines (Subcontract) or submitted WOs (others) of that sub row, by creation
       line {indent 1 + sub.indent, item_code: production_item, item_name, qty: sub.qty, document_type WO/PO, document_name,
             bom_level, produced_qty: order_details produced, pending_qty: sub.qty - produced
             (if previous line is the same item: previous pending - produced)}
```
VERIFIED S7b (FG1 WO line 10/10/0, total line, SUB1 WO indent 1 pending 15, SUB2 WO indent 2 produced 15) and S11 (FG1 6-qty WO with 2 produced → line qty 10, pending 8). **Bug B9**: a plan row without submitted WOs shows a total line with pending 0 (VERIFIED S10, S11: FG2 qty 4, produced 0, pending 0). Sub-assembly rows with no WO/PO are not shown at all.

### 8.2 Production Planning Report (Script Report, ref doctype **Work Order**, roles Manufacturing User, Stock User, Manufacturing Manager)
Not opened from the plan form (no button); listed here as requested.
**Filters**: Company (Link, reqd, default user company) · Based On (Select Sales Order / Material Request / Work Order, reqd, default Sales Order; on change resets Order By options: SO → Delivery Date, Total Amount; MR → Required Date; WO → Planned Start Date, then refresh) · Document Name (`docnames` MultiSelectList of the Based-On doctype, docstatus 1 and company) · Raw Material Warehouse (Link Warehouse, company filter, hidden when Based On = Work Order) · Order By (Select, default Delivery Date) · Include Sub-assembly Raw Materials (Check, default 0, hidden for Work Order).
**Columns**: ID (`name`, Link to Based-On doctype) · Item Code (`production_item`) · Item Name (`production_item_name`) · Warehouse (`for_warehouse`) · Order Qty (`qty_to_manufacture`) · Available (`available_qty`) · {Order By label} (`delivery_date` Date | `base_grand_total` Currency when SO + Total Amount | `schedule_date` for MR | `planned_start_date` for WO) · Raw Material Code (`item_code`) · Raw Material Name · Warehouse (`warehouse`) · Required Qty · Allotted Qty · Expected Arrival Date (`arrival_date`) · Arrival Quantity (`arrival_qty`).
**Formatter**: Item Name red when qty_to_manufacture > available_qty; Item Code blank on continuation rows (no `name`); Raw Material Name red when required_qty > allotted_qty.
**Computation**:
```
orders:
  WO: submitted WOs with status not in (Completed, Stopped, Closed) [name in docnames] [order by planned_start_date];
      qty_to_manufacture = WO qty, warehouse = fg_warehouse
  SO: SO lines with stock_qty > produced_qty, per_delivered < 100, status not Completed/Closed [docnames]; order by delivery_date ASC or base_grand_total DESC
  MR: Manufacture MRs with per_ordered < 100, status != Stopped [docnames]; order by schedule_date
  (+ company, docstatus 1)
raw materials:
  WO: Work Order Items (source_warehouse set): required_qty
  SO/MR: bom = line bom_no or item default_bom; per unit = BOM Explosion Item.qty_consumed_per_unit (include sub-assembly RM) or BOM Item.qty / BOM.quantity
bins: Bin rows for (items, warehouses ∪ children of raw_material_warehouse)
purchases: per (item, warehouse) MIN(schedule_date) and qty of submitted PO lines (group by item, warehouse)
for each order with raw materials:
  available_qty = min(order qty, Bin(finished item, order warehouse).actual_qty), consumed from that bin across orders
  for each RM: required = per unit × order qty (SO/MR) or WO required_qty
     warehouses: raw_material_warehouse children, else RM item default warehouse, else (WO) source warehouse, else order warehouse
     allot from bins in order (allotted = min(required, actual), bin actual reduced); output a row per warehouse
     (with RM warehouse filter: only rows with allotment or the last warehouse); first row of the order carries the order columns
     with RM warehouse filter and still remaining: extra row warehouse = filter warehouse, required = remaining, allotted 0
```
VERIFIED S11 (SO FG1 ×3: available 2 (2 FG made earlier in the same run); NS1 req 3 allotted 0; RM2 req 9; SUB1 req 6 allotted 6 from Finished Goods; with sub-assembly RMs + group warehouse: RM3 24, RM1 12, RM2 9 allotted, NS1 remaining row at "All Warehouses - MTC"; WO-based: RM2 18, RM3 48, RM1 24 allotted from Stores). Weak points (CODE): "Arrival Quantity" is the qty of an arbitrary PO line of the group (not a sum) and ignores what was already received.

### 8.3 Other reports
"Material Requirements Planning Report" (`manufacturing/report/material_requirements_planning_report`) and "BOM Stock Analysis" exist but are **not linked** from the Production Plan form (no button, not in dashboard). MRP report reads Production Plan Sales Order / Material Request only to exclude already-planned demand and Bin.reserved_qty_for_production_plan; it belongs to Master Production Schedule planning (outside SPEC-A). The "Reserved Stock" report is opened by the Stock Reservation buttons (4.3).

---

## 9. Scenarios run (test.localhost, each rolled back)

| # | Script | Input | Observed (key values) |
|---|---|---|---|
| S1 | s1.py | SO1 FG1 10 + FG2 4 (delivery 2027-01-10), SO2 FG1 6 (2027-02-20), SO3 draft; filters; no consolidation | Item filter FG1 → SO1, SO2 (grand_total 70, 30); to_delivery 2027-01-31 → SO1 only; get_items w/o SOs → M4; po_items 3 rows (10/4/6, SO links, include_exploded 1, planned_start now); saved total_planned 20, status Draft; submitted status Submitted; SOI production_plan_qty 10/4/6; next Get Sales Orders → M3; validate_sales_orders fully planned / draft SO → M1; make_production_plan new SO → FG2 3; planned SO → M33 |
| S2 | s2.py | same SOs, Consolidate on | po_items FG1 16, FG2 4, sales_order "", sales_order_item = first line; 3 references; untick → 3 rows; tick on existing rows → references lose sales_order_item (B2); submit → SOI production_plan_qty stays 0 and SOs still listed by Get Sales Orders (B2a); WOs FG1 16 / FG2 4 (sales_order "", wip blank); after WO submit SOI work_order_qty 10/4/6; plan In Process, ordered 16/4, pending 16/4 |
| S3 | s3.py | MR1 Manufacture FG1 8 + FG2 3; MR for RM1 (no BOM); Purchase MR | only MR1 listed; item/warehouse filters; po_items with material_request(+_item); empty table → M5; get_item_data; manual FG2 5 row pending 0 → 5 on save; WOs carry material_request; after WO submit MR lines ordered_qty 3/8, MR status Ordered 100%; MR no longer listed; planned_qty 0 row saved; wrong-item BOM saved; 2.5 Nos → UOM error |
| S4 | s4.py | FG1 10, SUB1 5 in Stores | M13 without warehouse; skip=1 → SUB1 15 / SUB2 15; skip=0 → 20/20; group wh → fg_warehouse blank; 2 rows no-combine 20/20/8/8, combine 28/28; 105 SUB1 → qty 0 rows, no M17 |
| S4b | s4b.py | 25 SUB1, two FG1 ×10 rows; FG2 only | row1 SUB1 0, row2 SUB1 20 (B5); FG2 → M17 with 0 rows (B6) |
| S5 | (merged into S7/S7b) | | |
| S6 | s6.py | FG1 10, Stores RM1 15, RM2 12; T1 RM3 50; T2 RM1 30 | table in 6.6.4; f, g, h, h2, i–i4, j, k, l as in 6.6; j: no for_warehouse → all rows "Stores" although RM3 default is T1 (B8); k: Material Request-type sub row gives SUB1 15 (Manufacture) **and** still RM1/RM3 for SUB1 (double demand, B10); M18 |
| S7 | s7.py | FG1 10 + sub-assemblies (skip=1) + RM rows, submit, Create MR | temp-name re-link; status Submitted; Bins (6.10.6); onload pending; MR creation fails on 1.8 Box (B3); with RM2 = 2 Box: one Purchase MR; duplicate draft on 2nd click; submit → Material Requested, requested_qty filled, indented up; duplicate submit → M32; then M10 |
| S7b | s7b.py | same plan, Create WO, submit, produce | WOs FG1 10 (multi-level 0), SUB1 15, SUB2 15 all planned_start 2027-01-04 09:00, sub fg_warehouse Stores; 2nd click duplicates; after submit In Process, ordered 10/15/15, pending onload 0, 3rd click M7; FG 4 made → produced 4 pending 6; SUB2 15 made → wo_produced 15, SUB2 reservation 0; FG 10 made → still In Process (SUB1 WO open); close SUB1 WO → Completed, all sub reservations 0; Summary report rows |
| S8 | s8.py | SO FG2 5, RM1 8 in Stores, plan with planned_start 2027-01-06 10:30 | RM1 17 to order, reserved 17; edit date after submit → M37; Close → reservation 0; set_status() keeps Closed; MR + WO creatable on server while Closed; Re-open → Material Requested, 17 back; cancel blocked by submitted MR (M36); MR cancel → Submitted; cancel → draft WO deleted, reservation 0, SOI production_plan_qty 0; amend copies tables; cancel blocked by submitted WO (M36); SOI work_order_qty 5 after WO submit |
| S9 | s9.py | stock reservation on, auto reserve on | reserve_stock auto 1; SREs (6.11); M23, M24; B4 (sub SRE on FG row); WO submit transfers RM SREs; unreserve → M25 |
| S10 | s10.py | FG3 with subcontracted SUBC, default supplier | Subcontract row with supplier; save without supplier allowed on server; Create WO/PO → SQL error (B1); with workaround: WO + draft subcontract PO; duplicate PO on 2nd click; PO submit → received_qty 12, no further PO; Summary total line pending 0 (B9) |
| S11 | s11.py | FG1 10 + FG2 4 manual | download CSV (B7, blank Planned Qty); get_bin_details variants; WO 12 > 10 → M29; WO 6 → next click WO 4 + duplicate FG2 draft; 2 produced → pending 8; Summary; Production Planning Report 3 variants |

---

## 10. ERPNext bugs found (do not copy)

| # | Bug | Evidence |
|---|---|---|
| B1 | Create Work Order / Subcontract PO crashes when any sub-assembly row is "Subcontract": `PurchaseOrder.set_service_items_for_finished_goods` passes a `set` to `get_subcontracting_boms_for_finished_goods`, giving SQL `finished_good={'SPEC-A SUBC'}` → MariaDB 1064. Whole call rolls back (no WOs either). | S10 |
| B2 | Ticking "Consolidate Sales Order Items" after rows exist (`combine_so_items`) drops `sales_order_item` from rows and references → WOs lose the SO link. | S2 |
| B2a | Consolidated plans never update Sales Order Item.production_plan_qty (rows have sales_order ""), so the same SOs stay available for another plan (double planning). | S2 |
| B3 | Purchase-UOM quantity is not rounded to whole units (ceil is applied to the stock qty), e.g. 1.8 Box with Box "must be whole number"; Create Material Request then fails "Row 2: Quantity (1.8) cannot be a fraction…". | S6, S7 |
| B4 | Stock reservation on submit for sub-assembly rows stores voucher_detail_no = the FG row (`production_plan_item`) instead of the sub row; sub row stock_reserved_qty stays 0; reserve button never clears. | S9 |
| B5 | Sub-assembly netting against projected qty is applied only to the FIRST plan row that contains a given sub-assembly; every later row gets the full requirement, so stock left over after the first row is ignored (25 in stock, two rows needing 20 → 0 and 20 instead of 0 and 15). | S4b |
| B6 | Message "As there are sufficient Sub Assembly Items…" appears only when the BOM has **no** sub-assemblies (misleading) and never when stock really covers them. | S4, S4b |
| B7 | Download Required Materials keeps for_warehouse in the transfer list → nets the same warehouse twice and adds stock-UOM transfer qty to purchase-UOM qty (RM2 12.6). "Planned Qty" column never filled; extra warehouse lines are shifted one column. | S11 |
| B8 | Without For Warehouse (API/download), the first item's default warehouse is reused for every later item. | S6 j |
| B9 | Production Plan Summary: a row with no submitted WO shows pending 0. | S10, S11 |
| B10 | A sub-assembly row set to "Material Request" is requested as an item, but its own raw materials are still exploded and requested. | S6 k |
| B11 | `validate_data` (BOM belongs to item, planned qty > 0) is never called: zero-qty rows and wrong-item BOMs save and submit. | S3 |
| B12 | Duplicate drafts: Create Work Order and Create Material Request ignore existing **draft** WOs/MRs/POs and create duplicates on each click. | S7, S7b, S10, S11 |
| B13 | Non-stock raw materials keep a plan reservation in Bin (projected −10) until the plan is Completed/Closed, because WOs never take them over. | S7b |
| B14 | Unreserve alert says "Stock has been unreserved for work order {plan name}". | S9 |
| B15 | Dead code: `material_requirement` trigger, `projected_qty_formula` field, `item_name` fetch_from, status option "Not Started" never written, message M12 unreachable; `set_pending_qty_in_row_without_reference` condition `not SO or not MR` is always true. | code |
| B16 | Server allows Create MR / Create WO on a Closed plan (only the UI hides the buttons). | S8 |
| B17 | Sub-assembly `supplier` mandatory rule is browser-only. | S10 |

Design facts that look odd but are intended: pending_qty tracks production, not WO creation; the plan's RM reservation is the qty to buy (quantity), not the BOM need; "received_qty" on sub rows is PO'd qty; sub-assembly WOs start on the FG row's planned start date; FG WO's required sub-assembly warehouse comes from item/BOM defaults, not the plan's Sub Assembly Warehouse (S7b: FG WO wanted SUB1 from Finished Goods while SUB WOs deliver to Stores).

---

## 11. Rule index (VERIFIED / CODE-ONLY)

| # | Rule | Mark |
|---|---|---|
| R1 | Naming MFG-PP-.YYYY.- | VERIFIED S1 |
| R2 | Only Manufacturing User has permissions | CODE |
| R3 | List hides Closed by default; Submitted shown "Not Started" orange | CODE |
| R4 | Status machine (section 3) | VERIFIED S1, S2, S7, S7b, S8 |
| R5 | Get Sales Orders filters (6.2) | VERIFIED S1 (item, delivery date, company, draft); customer/project/status CODE |
| R6 | Get Material Request filters (6.3) | VERIFIED S3 |
| R7 | Get Finished Goods from SO / MR, skip items without BOM | VERIFIED S1, S3 |
| R8 | Consolidation by BOM + references | VERIFIED S2 |
| R9 | Pending qty = planned until production; total_planned | VERIFIED S1, S3, S7b |
| R10 | Fraction check on planned qty | VERIFIED S3 |
| R11 | Temp-name re-link of sub rows | VERIFIED S7 |
| R12 | Sub-assembly explosion, netting, levels, group warehouse, consolidation, default supplier | VERIFIED S4, S4b, S10 |
| R13 | Track Semi Finished Goods BOM skipped (M16) | CODE |
| R14 | RM calc: projected, safety stock, MOQ, purchase UOM, non-stock, exploded/sub-items/sub-assembly paths | VERIFIED S6 |
| R15 | Transfer split from source warehouses | VERIFIED S6 i–i4 |
| R16 | Raw-material table replaced on every click | CODE (server returns list; JS replaces) |
| R17 | on_submit steps (bins, SO qty, references, reservation) | VERIFIED S1, S7, S9 |
| R18 | make_work_order (FG + sub-assembly, dates, warehouses, multi-level flag, pending, duplicates) | VERIFIED S2, S3, S7b, S11 |
| R19 | Subcontract PO creation | VERIFIED S10 (crash B1; rest with workaround) |
| R20 | make_material_request grouping, submit option, requested_qty, cap | VERIFIED S7, S8 |
| R21 | ordered/produced/pending/total_produced/wo_produced/received updates | VERIFIED S7b, S10, S11 |
| R22 | SO production_plan_qty / work_order_qty | VERIFIED S1, S2, S8 |
| R23 | Bin reserved_qty_for_production_plan (RM and sub-assembly) | VERIFIED S7, S7b, S8 |
| R24 | WO cap vs plan row (M29) | VERIFIED S11 |
| R25 | Close / Re-open / Cancel / Amend | VERIFIED S8 |
| R26 | Planned start date → WO; not editable after submit | VERIFIED S7b, S8 |
| R27 | Stock reservation create / transfer / cancel | VERIFIED S9 |
| R28 | Auto reserve stock setting | VERIFIED S9 |
| R29 | Download CSV | VERIFIED S11 |
| R30 | get_bin_details | VERIFIED S11 |
| R31 | All JS buttons/dialogs/queries/child events (section 4) | CODE |
| R32 | Production Plan Summary | VERIFIED S7b, S10, S11 |
| R33 | Production Planning Report | VERIFIED S11 |
| R34 | SO → Create Production Plan | VERIFIED S1 |
| R35 | on_discard → Cancelled | CODE |
| R36 | Product bundle (packed item) rows | CODE |

---

## 12. Counts
- Fields: 161 (Production Plan 58, Production Plan Sales Order 6, Production Plan Material Request 3, Production Plan Item 23, Production Plan Item Reference 4, Production Plan Sub Assembly Item 34, Material Request Plan Item 32, Production Plan Material Request Warehouse 1).
- Buttons: 18 (11 custom + 7 field buttons) + 4 dialog primary actions + 1 confirm.
- Whitelisted methods: 17. Rules indexed: 36. Messages: 39 entries (M1–M39). Scenarios: 12 scripts (S1–S4, S4b, S6–S11, S7b). Bugs: 17 (B1–B17).
