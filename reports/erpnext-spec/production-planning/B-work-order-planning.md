# SPEC-B — Work Order (planning and execution flow) and Manufacturing Settings — exact ERPNext v16.37 behaviour

Part code **SPEC-B**. Source: ERPNext 16.37.0 (commit `98e5ecc3`), `apps/erpnext/erpnext`. Line numbers are from that tree.
Paths below are relative to `erpnext/` unless they start with `frappe/`.

Verification: every scenario was run on site `test.localhost` with the meddevice_suite doc_events removed inside the
test process only. Each scenario created its own masters (holiday list, 5 workstations, 6 operations, 2 items, BOMs, all
prefixed `SPEC-B`) inside one transaction and was undone with a savepoint rollback; the whole script then ran
`frappe.db.rollback()`. A final check found 0 SPEC-B rows left in every table and Manufacturing Settings unchanged.
Scripts: `/private/tmp/claude-501/-Users-aryanpatel-Desktop-parthoffset-platform/86c906b5-4f65-44cb-b9a5-3819a4aa3fbd/scratchpad/specb/` (`base.py`, `s01`–`s12`).

Marks: **VERIFIED** = observed by running ERPNext; **CODE-ONLY** = read from the code, not run. **BUG** = ERPNext
behaviour that contradicts its own intent; do not copy it. The owner shows no cost, so cost logic is a note only.

## 0. Test masters used in the scenarios (all rolled back)

| Master | Setup |
|---|---|
| Holiday List `SPEC-B Holidays 2027` | 2027-01-05 (Tue) holiday; Sundays 01-03, 01-10, 01-17, 01-24, 01-31 |
| Workstation `SPEC-B Printer` | hours 09:00–13:00 and 14:00–18:00, production_capacity 1 |
| `SPEC-B Die Cutter`, `SPEC-B Laminator` | 09:00–17:00, capacity 1 |
| `SPEC-B Paster` | 09:00–17:00, capacity **2** |
| `SPEC-B NoHours` | no working hours, capacity 1 |
| Operations | Printing, Die Cutting, Lamination, Pasting, Free (NoHours), **Batch Print** (`create_job_card_based_on_batch_size`=1, batch 250) |
| Items | `SPEC-B Board` (raw material, Stores), `SPEC-B Carton` (finished good) |
| BOM | quantity 1000, 125 Board, operations per scenario; BOM operation time is for the BOM quantity (1000) |
| Default WO | qty 1000, planned_start_date **2027-01-04 09:00 (Monday)**, Source Stores, WIP Work In Progress, Target Finished Goods |

Manufacturing Settings defaults on the site before and after: disable_capacity_planning 0, capacity_planning_for_days 30,
mins_between_operations 0, allow_overtime 0, allow_production_on_holidays 0.

---

## 1. Work Order doctype — meta, naming, permissions, list, dashboard

| Item | Value (`manufacturing/doctype/work_order/work_order.json`) |
|---|---|
| Naming | `autoname: naming_series:`; field `naming_series` options `MFG-WO-.YYYY.-` (only one series), reqd, set_only_once, no_copy. Example name `MFG-WO-2026-00210` |
| Submittable | yes (`is_submittable 1`). docstatus 0 Draft, 1 Submitted, 2 Cancelled. Amend allowed (`amended_from`) |
| Title field | `production_item`; image field `image`; sort `creation ASC`; track_changes 1; track_seen 1; allow_import 1; document_type Setup |
| Permissions | **Manufacturing User**: read, write, create, delete, submit, cancel, amend, report, import, export, print, email, share. **Stock User**: read, report |
| on_discard (draft discarded) | `db_set("status","Cancelled")` (work_order.py:263) |

### 1.1 List view (`work_order_list.js`) — CODE-ONLY
- `add_fields`: bom_no, status, sales_order, qty, produced_qty, expected_delivery_date, planned_start_date, planned_end_date.
- Default list filter: `status != Stopped` (stopped orders are hidden until the user removes the filter).
- Indicator: if status = `Submitted` → label **"Not Started"**, orange, filter `status,=,Submitted`. Otherwise label = status,
  colour map: Draft red, Stopped red, Not Started red, In Process orange, Completed green, Stock Reserved blue,
  Stock Partially Reserved orange, Cancelled gray. **Closed has no colour** (undefined → default grey) — minor BUG.
- In-list-view columns (from JSON `in_list_view`): production_item, bom_no, qty. Standard filter: production_item.

### 1.2 Dashboard / connections (`work_order_dashboard.py`) — CODE-ONLY
fieldname `work_order`; non-standard: Batch → `reference_name`, Stock Reservation Entry → `voucher_no`.
Groups: **Transactions**: Stock Entry, Job Card, Pick List. **Reference**: Serial No, Batch, Material Request.
**Stock Reservation**: Stock Reservation Entry.

### 1.3 Preview (`work_order_preview.html`)
Image, Status, Qty to Produce, Produced Qty, buttons "Open Work Order {name}", "Open Item {item}".

### 1.4 Calendar view (`work_order_calendar.js`) — VERIFIED (S16)
- `fields`: planned_start_date, planned_end_date, status, produced_qty, qty, name.
- `field_map`: start = planned_start_date, end = planned_end_date, id = name, title = name, status = status, allDay = "allDay",
  progress = produced_qty / qty × 100.
- `get_css_class`: Completed → success (green), In Process → warning (orange), anything else → danger (red).
- Sidebar filters: Sales Order (Link), Production Item (Link Item), WIP Warehouse (Link Warehouse).
- `get_events_method`: `frappe.desk.calendar.get_events` (frappe/desk/calendar.py:35). Algorithm: `start=getdate(start)`,
  `end=get_datetime(end)`; condition `IFNULL(planned_start_date,'0001-01-01') <= end AND IFNULL(planned_end_date,'2199-12-31') >= start`
  plus user filters and permission match conditions; returns the requested fields via `frappe.get_list`.
  A WO with no planned_end_date therefore shows on every range after its start.
  Observed: `get_events("Work Order","2027-01-01","2027-01-31", …)` returned
  `{name, status 'Not Started', planned_start_date 2027-01-04 09:00, planned_end_date 2027-01-04 11:50, qty 1000, produced_qty 0}`.
- Dragging an event calls `frappe.desk.calendar.update_event` → `doc.set(start/end)` → `doc.save()`. On a **submitted** WO
  this succeeds because planned_start_date/planned_end_date are `allow_on_submit`. VERIFIED: dragged to 2027-01-11 09:00–12:00;
  **the operations' planned times and the job cards' scheduled slots did NOT move** (still 2027-01-04). See BUG-12.

### 1.5 Gantt view — VERIFIED (S20)
- `gantt: true` in calendar settings; Frappe GanttView (frappe/public/js/frappe/views/gantt/gantt_view.js) sorts by
  planned_start_date asc, bar start/end = planned_start_date/planned_end_date, bar label "{production_item} ({name})"
  (title_field) with progress = produced_qty/qty×100.
- work_order_calendar.js patches GanttView so Work Order bars are coloured by status with the same map as the list
  (`.wo-red/.wo-orange/.wo-green/.wo-blue/.wo-gray` → `--{color}-300`).
- Drag a bar: `frappe.db.set_value(doctype, id, {planned_start_date: 'YYYY-MM-DD', planned_end_date: 'YYYY-MM-DD'})`
  (date only). VERIFIED: values become midnight `2027-01-08 00:00`, `2027-01-09 00:00` — the time is lost; and setting
  end 2027-01-01 before start 2027-01-08 was **accepted** (no validation on set_value of a submitted doc). Job cards not moved.
- Click a bar → open the Work Order form.

## 2. Fields (every field, in form order)

Columns: reqd / ro (read_only) / hidden = 1 when set; "dep" = depends_on, "mand" = mandatory_depends_on, "ro_dep" =
read_only_depends_on; aos = allow_on_submit; inlist = in_list_view; "other" = remaining docfield flags.
Tab Break / Section Break / Column Break rows give the layout. Generated directly from the JSON files.


### 2.A Work Order — fields (erpnext/manufacturing/doctype/work_order/work_order.json)

Doctype meta: {"autoname": "naming_series:", "naming_rule": "By \"Naming Series\" field", "is_submittable": 1, "track_changes": 1, "sort_field": "creation", "sort_order": "ASC", "title_field": "production_item", "image_field": "image", "allow_import": 1, "engine": "InnoDB", "document_type": "Setup", "track_seen": 1}

| # | fieldname | label | type | options | default | reqd | ro | hidden | depends_on / mandatory_depends_on / read_only_depends_on | aos | inlist | other | description |
|---|---|---|---|---|---|---|---|---|---|---|---|---|---|
| 1 | item | Production Item | Tab Break | fa fa-gift |  |  |  |  |  |  |  |  |  |
| 2 | company | Company | Link | Company |  | 1 |  |  |  |  |  | remember_last_selected_value=1, oldfieldname=company |  |
| 3 | naming_series | Series | Select | MFG-WO-.YYYY.- |  | 1 |  |  |  |  |  | no_copy=1, print_hide=1, set_only_once=1 |  |
| 4 | production_item | Item To Manufacture | Link | Item |  | 1 |  |  |  |  | 1 | in_standard_filter=1, in_global_search=1, oldfieldname=production_item |  |
| 5 | bom_no | BOM No | Link | BOM |  | 1 |  |  |  |  | 1 | oldfieldname=bom_no |  |
| 6 | column_break1 |  | Column Break |  |  |  |  |  |  |  |  | width=50% |  |
| 7 | qty | Qty To Manufacture | Float |  | 1.0 | 1 |  |  |  |  | 1 | oldfieldname=qty |  |
| 8 | sales_order | Sales Order | Link | Sales Order |  |  |  |  | dep: eval:!doc.subcontracting_inward_order |  |  | in_global_search=1 |  |
| 9 | reserve_stock | Reserve Stock | Check |  | 0 |  |  |  | ro_dep: subcontracting_inward_order |  |  |  |  |
| 10 | section_break_vrpa |  | Section Break |  |  |  |  |  |  |  |  |  |  |
| 11 | max_producible_qty | Max Producible Qty | Float |  |  |  | 1 | 1 |  |  |  | no_copy=1, non_negative=1 |  |
| 12 | material_transferred_for_manufacturing | Material Transferred for Manufacturing | Float |  | 0 |  | 1 |  | dep: eval:doc.docstatus==1 && doc.skip_transfer==0 && doc.track_semi_finished_goods === 0 |  |  | no_copy=1 |  |
| 13 | additional_transferred_qty | Additional Transferred Qty | Float |  | 0 |  | 1 |  | dep: eval:doc.docstatus==1 && doc.skip_transfer==0 |  |  | no_copy=1 |  |
| 14 | column_break_ezmq |  | Column Break |  |  |  |  |  |  |  |  |  |  |
| 15 | produced_qty | Manufactured Qty | Float |  | 0 |  | 1 |  | dep: eval:doc.docstatus==1 |  |  | no_copy=1, oldfieldname=produced_qty |  |
| 16 | process_loss_qty | Process Loss Qty | Float |  |  |  | 1 |  | dep: eval: doc.process_loss_qty |  |  | no_copy=1, non_negative=1 |  |
| 17 | disassembled_qty | Disassembled Qty | Float |  |  |  | 1 |  | dep: eval:doc.docstatus==1 |  |  | no_copy=1 |  |
| 18 | warehouses | Warehouse | Section Break | fa fa-building |  |  |  |  |  |  |  |  |  |
| 19 | source_warehouse | Source Warehouse | Link | Warehouse |  |  |  |  | ro_dep: eval:doc.subcontracting_inward_order |  |  | link_filters=[["Warehouse","disabled","=",0],["Warehouse","is_group","=",0]] | This is a location where raw materials are available. |
| 20 | wip_warehouse | Work-in-Progress Warehouse | Link | Warehouse |  |  |  |  | dep: eval:!(doc.skip_transfer && doc.subcontracting_inward_order); mand: eval:!doc.skip_transfer \|\| doc.from_wip_warehouse |  |  | link_filters=[["Warehouse","disabled","=",0],["Warehouse","is_group","=",0]] | This is a location where operations are executed. |
| 21 | column_break_12 |  | Column Break |  |  |  |  |  |  |  |  |  |  |
| 22 | fg_warehouse | Target Warehouse | Link | Warehouse |  |  |  |  | ro_dep: subcontracting_inward_order |  |  | link_filters=[["Warehouse","disabled","=",0],["Warehouse","is_group","=",0]] | This is a location where final product stored. |
| 23 | scrap_warehouse | Scrap Warehouse | Link | Warehouse |  |  |  |  |  |  |  | link_filters=[["Warehouse","disabled","=",0],["Warehouse","is_group","=",0]] | This is a location where scraped materials are stored. |
| 24 | operations_section | Operations | Section Break | fa fa-wrench |  |  |  |  |  |  |  | collapsible=1, collapsible_depends_on=eval:!doc.operations |  |
| 25 | transfer_material_against | Transfer Material Against | Select |  Work Order Job Card |  |  |  |  | dep: eval: doc.operations?.length && doc.track_semi_finished_goods === 0 |  |  | fetch_from=bom_no.transfer_material_against, fetch_if_empty=1 |  |
| 26 | operations | Operations | Table | Work Order Operation |  |  |  |  |  |  |  |  |  |
| 27 | section_break_ndpq | Required Items | Section Break |  |  |  |  |  |  |  |  | collapsible=1, collapsible_depends_on=eval:!doc.operations?.length |  |
| 28 | required_items |  | Table | Work Order Item |  |  |  |  |  |  |  | no_copy=1, print_hide=1 |  |
| 29 | work_order_configuration | Configuration | Tab Break |  |  |  |  |  |  |  |  |  |  |
| 30 | settings_section |  | Section Break |  |  |  |  |  |  |  |  |  |  |
| 31 | allow_alternative_item | Allow Alternative Item | Check |  | 0 |  |  |  | dep: eval:!doc.subcontracting_inward_order |  |  |  |  |
| 32 | use_multi_level_bom | Use Multi-Level BOM | Check |  | 1 |  |  |  | ro_dep: eval:doc.subcontracting_inward_order |  |  | print_hide=1 | Plan material for sub-assemblies |
| 33 | column_break_17 |  | Column Break |  |  |  |  |  |  |  |  |  |  |
| 34 | skip_transfer | Skip Material Transfer to WIP Warehouse | Check |  | 0 |  |  |  |  |  |  |  | Check if material transfer entry is not required |
| 35 | from_wip_warehouse | Backflush Raw Materials From Work-in-Progress Warehouse | Check |  | 0 |  |  |  | dep: eval:doc.skip_transfer && !doc.subcontracting_inward_order |  |  |  |  |
| 36 | update_consumed_material_cost_in_project | Update Consumed Material Cost In Project | Check |  | 1 |  |  |  |  |  |  |  |  |
| 37 | time | Time | Section Break | fa fa-time |  |  |  |  |  |  |  |  |  |
| 38 | planned_start_date | Planned Start Date | Datetime |  | now | 1 |  |  |  | 1 |  |  |  |
| 39 | planned_end_date | Planned End Date | Datetime |  |  |  |  |  | ro_dep: eval:doc.operations && doc.operations.length > 0 | 1 |  | no_copy=1 |  |
| 40 | expected_delivery_date | Expected Delivery Date | Date |  |  |  |  |  |  | 1 |  |  |  |
| 41 | column_break_13 |  | Column Break |  |  |  |  |  |  |  |  |  |  |
| 42 | actual_start_date | Actual Start Date | Datetime |  |  |  |  |  | ro_dep: eval:doc.operations && doc.operations.length > 0 | 1 |  |  |  |
| 43 | actual_end_date | Actual End Date | Datetime |  |  |  |  |  | ro_dep: eval:doc.operations && doc.operations.length > 0 | 1 |  |  |  |
| 44 | lead_time | Lead Time | Float |  |  |  | 1 |  |  |  |  |  | In Mins |
| 45 | section_break_22 | Operation Cost | Section Break |  |  |  |  |  | dep: operations |  |  |  |  |
| 46 | planned_operating_cost | Planned Operating Cost | Currency | Company:company:default_currency |  |  | 1 |  |  |  |  |  |  |
| 47 | actual_operating_cost | Actual Operating Cost | Currency | Company:company:default_currency |  |  | 1 |  |  |  |  | no_copy=1 |  |
| 48 | additional_operating_cost | Additional Operating Cost | Currency | Company:company:default_currency |  |  |  |  |  |  |  | no_copy=1 |  |
| 49 | column_break_24 |  | Column Break |  |  |  |  |  |  |  |  |  |  |
| 50 | corrective_operation_cost | Corrective Operation Cost | Currency |  |  |  | 1 |  |  | 1 |  | no_copy=1, print_hide=1 | From Corrective Job Card |
| 51 | total_operating_cost | Total Operating Cost | Currency | Company:company:default_currency |  |  | 1 |  |  |  |  | no_copy=1 |  |
| 52 | more_info | More Info | Tab Break | fa fa-file-text |  |  |  |  |  |  |  | collapsible=1 |  |
| 53 | production_item_info_section | Production Item Info | Section Break |  |  |  |  |  |  |  |  |  |  |
| 54 | image | Image | Attach Image | image |  |  | 1 | 1 |  |  |  | fetch_from=production_item.image, print_hide=1 |  |
| 55 | item_name | Item Name | Data |  |  |  | 1 |  | dep: eval:doc.production_item |  |  | fetch_from=production_item.item_name, fetch_if_empty=1 |  |
| 56 | stock_uom | Stock UOM | Link | UOM |  |  | 1 |  |  |  |  | fetch_from=production_item.stock_uom, fetch_if_empty=1, oldfieldname=stock_uom |  |
| 57 | column_break2 |  | Column Break |  |  |  |  |  |  |  |  | width=50% |  |
| 58 | description | Item Description | Small Text |  |  |  | 1 |  |  |  |  |  |  |
| 59 | serial_no_and_batch_for_finished_good_section | Finished Good Serial / Batch | Section Break |  |  |  |  |  | dep: eval:!doc.__islocal && doc.track_semi_finished_goods === 0 && (doc.has_serial_no === 1 \|\| doc.has_batch_no === 1) |  |  | collapsible=1 |  |
| 60 | has_serial_no | Has Serial No | Check |  | 0 |  | 1 |  |  |  |  | fetch_from=production_item.has_serial_no |  |
| 61 | has_batch_no | Has Batch No | Check |  | 0 |  | 1 |  |  |  |  | fetch_from=production_item.has_batch_no |  |
| 62 | column_break_18 |  | Column Break |  |  |  |  |  |  |  |  |  |  |
| 63 | batch_size | Batch Size | Float |  | 0 |  |  |  | dep: has_batch_no |  |  |  |  |
| 64 | additional_costs_section |  | Section Break |  |  |  |  |  |  |  |  |  |  |
| 65 | non_stock_items | Additional Costs (as per BOM) | Table | Work Order Additional Item |  |  | 1 |  |  |  |  | is_virtual=1 |  |
| 66 | secondary_items_section |  | Section Break |  |  |  |  |  |  |  |  |  |  |
| 67 | secondary_items | Secondary Items (as per BOM) | Table | Work Order Additional Item |  |  | 1 |  |  |  |  | is_virtual=1 |  |
| 68 | reference_section | Reference | Section Break |  |  |  |  |  |  |  |  |  |  |
| 69 | project | Project | Link | Project |  |  |  |  |  |  |  | oldfieldname=project |  |
| 70 | subcontracting_inward_order | Subcontracting Inward Order | Link | Subcontracting Inward Order |  |  | 1 |  | dep: subcontracting_inward_order |  |  |  |  |
| 71 | production_plan | Production Plan | Link | Production Plan |  |  | 1 |  |  |  |  | no_copy=1, print_hide=1, search_index=1 |  |
| 72 | mps | MPS | Link | Master Production Schedule |  |  | 1 |  |  |  |  |  |  |
| 73 | material_request | Material Request | Link | Material Request |  |  | 1 |  | dep: eval:!doc.subcontracting_inward_order |  |  |  | Manufacture against Material Request |
| 74 | column_break_xbhk |  | Column Break |  |  |  |  |  |  |  |  |  |  |
| 75 | material_request_item | Material Request Item | Data |  |  |  | 1 | 1 |  |  |  |  |  |
| 76 | subcontracting_inward_order_item | Subcontracting Inward Order Item | Data |  |  |  | 1 | 1 |  |  |  | no_copy=1, print_hide=1 |  |
| 77 | sales_order_item | Sales Order Item | Data |  |  |  | 1 | 1 |  |  |  |  |  |
| 78 | production_plan_sub_assembly_item | Production Plan Sub Assembly Item | Data |  |  |  | 1 | 1 |  |  |  | no_copy=1, print_hide=1 |  |
| 79 | production_plan_item | Production Plan Item | Data |  |  |  | 1 |  |  |  |  | no_copy=1, print_hide=1 |  |
| 80 | product_bundle_item | Product Bundle Item | Link | Item |  |  | 1 |  |  |  |  | no_copy=1, print_hide=1 |  |
| 81 | section_break_ynih |  | Section Break |  |  |  |  |  |  |  |  |  |  |
| 82 | status | Status | Select |  Draft Submitted Not Started In Process Stock Reserved Stock Partially Reserved Completed Stopped Closed Cancelled | Draft | 1 | 1 |  | dep: eval:!doc.__islocal |  |  | no_copy=1, search_index=1, oldfieldname=status |  |
| 83 | track_semi_finished_goods | Track Semi Finished Goods | Check |  | 0 |  | 1 | 1 |  |  |  | fetch_from=bom_no.track_semi_finished_goods |  |
| 84 | column_break_cvuw |  | Column Break |  |  |  |  |  |  |  |  |  |  |
| 85 | amended_from | Amended From | Link | Work Order |  |  | 1 |  |  |  |  | no_copy=1, ignore_user_permissions=1, oldfieldname=amended_from |  |
| 86 | connections_tab | Connections | Tab Break |  |  |  |  |  |  |  |  |  |  |

### 2.B Work Order Operation — fields (erpnext/manufacturing/doctype/work_order_operation/work_order_operation.json)

Doctype meta: {"istable": 1, "track_changes": 1, "sort_field": "creation", "sort_order": "DESC", "engine": "InnoDB"}

| # | fieldname | label | type | options | default | reqd | ro | hidden | depends_on / mandatory_depends_on / read_only_depends_on | aos | inlist | other | description |
|---|---|---|---|---|---|---|---|---|---|---|---|---|---|
| 1 | details |  | Section Break |  |  |  |  |  |  |  |  |  |  |
| 2 | operation | Operation | Link | Operation |  | 1 |  |  |  |  | 1 | columns=2, oldfieldname=operation_no |  |
| 3 | status | Status | Select | Pending Work in Progress Completed | Pending |  |  |  |  |  |  | no_copy=1, columns=1 |  |
| 4 | completed_qty | Completed Qty | Float |  |  |  |  |  |  |  |  | no_copy=1, columns=1 | Operation completed for how many finished goods? |
| 5 | process_loss_qty | Process Loss Qty | Float |  |  |  | 1 |  |  |  |  | no_copy=1, columns=2 |  |
| 6 | pending_qty | Pending Qty | Float |  |  |  | 1 |  |  |  |  | no_copy=1 |  |
| 7 | column_break_4 |  | Column Break |  |  |  |  |  |  |  |  |  |  |
| 8 | bom | BOM | Link | BOM |  |  |  |  |  |  |  | no_copy=1, print_hide=1, columns=2 |  |
| 9 | workstation_type | Workstation Type | Link | Workstation Type |  |  |  |  |  |  |  |  |  |
| 10 | workstation | Workstation | Link | Workstation |  |  |  |  |  |  | 1 | columns=1, oldfieldname=workstation |  |
| 11 | sequence_id | Sequence ID | Int |  |  |  |  |  |  |  |  | print_hide=1, non_negative=1 |  |
| 12 | quality_inspection_required | Quality Inspection Required | Check |  | 0 |  |  |  |  |  |  |  |  |
| 13 | section_break_insy |  | Section Break |  |  |  |  |  | dep: eval:parent.track_semi_finished_goods === 1 |  |  |  |  |
| 14 | bom_no | BOM No (For Semi-Finished Goods) | Link | BOM |  |  | 1 |  |  |  |  |  |  |
| 15 | finished_good | Semi Finished Goods / Finished Goods | Link | Item |  |  | 1 |  |  |  | 1 |  |  |
| 16 | is_subcontracted | Is Subcontracted | Check |  | 0 |  | 1 |  |  |  |  |  |  |
| 17 | skip_material_transfer | Skip Material Transfer | Check |  | 0 |  | 1 |  |  |  |  |  |  |
| 18 | backflush_from_wip_warehouse | Backflush Materials From WIP Warehouse | Check |  | 0 |  | 1 |  |  |  |  |  |  |
| 19 | column_break_vjih |  | Column Break |  |  |  |  |  |  |  |  |  |  |
| 20 | source_warehouse | Source Warehouse | Link | Warehouse |  |  |  |  |  |  | 1 | columns=2 |  |
| 21 | wip_warehouse | WIP WH | Link | Warehouse |  |  |  |  |  |  |  | columns=1 |  |
| 22 | fg_warehouse | Finished Goods Warehouse | Link | Warehouse |  |  |  |  |  |  | 1 | columns=2 |  |
| 23 | section_break_10 |  | Section Break |  |  |  |  |  |  |  |  |  |  |
| 24 | description | Operation Description | Text Editor |  |  |  |  |  |  |  |  | oldfieldname=opn_description |  |
| 25 | estimated_time_and_cost | Estimated Time and Cost | Section Break |  |  |  |  |  |  |  |  |  |  |
| 26 | planned_start_time | Planned Start Time | Datetime |  |  |  | 1 |  |  |  |  | no_copy=1 |  |
| 27 | hour_rate | Hour Rate | Float |  |  |  | 1 |  |  |  |  | oldfieldname=hour_rate |  |
| 28 | time_in_mins | Time | Float |  |  | 1 |  |  |  |  | 1 | columns=1, oldfieldname=time_in_mins | In Minutes |
| 29 | column_break_10 |  | Column Break |  |  |  |  |  |  |  |  |  |  |
| 30 | planned_end_time | Planned End Time | Datetime |  |  |  | 1 |  |  |  |  | no_copy=1 |  |
| 31 | batch_size | Batch Size | Float |  | 1 |  |  |  |  |  |  | non_negative=1 |  |
| 32 | planned_operating_cost | Planned Operating Cost | Currency | Company:company:default_currency |  |  | 1 |  |  |  |  |  |  |
| 33 | section_break_9 | Actual Time and Cost | Section Break |  |  |  |  |  |  |  |  |  |  |
| 34 | actual_start_time | Actual Start Time | Datetime |  |  |  | 1 |  |  |  |  | no_copy=1 | Updated via 'Time Log' (In Minutes) |
| 35 | actual_operation_time | Actual Operation Time | Float |  |  |  | 1 |  |  |  |  | no_copy=1 | Updated via 'Time Log' (In Minutes) |
| 36 | column_break_11 |  | Column Break |  |  |  |  |  |  |  |  |  |  |
| 37 | actual_end_time | Actual End Time | Datetime |  |  |  | 1 |  |  |  |  | no_copy=1 | Updated via 'Time Log' (In Minutes) |
| 38 | actual_operating_cost | Actual Operating Cost | Currency | Company:company:default_currency |  |  | 1 |  |  |  |  | no_copy=1 | (Hour Rate / 60) * Actual Operation Time |

### 2.C Work Order Item — fields (erpnext/manufacturing/doctype/work_order_item/work_order_item.json)

Doctype meta: {"istable": 1, "track_changes": 1, "sort_field": "creation", "sort_order": "DESC", "quick_entry": 1, "engine": "InnoDB"}

| # | fieldname | label | type | options | default | reqd | ro | hidden | depends_on / mandatory_depends_on / read_only_depends_on | aos | inlist | other | description |
|---|---|---|---|---|---|---|---|---|---|---|---|---|---|
| 1 | operation | Operation | Link | Operation |  |  |  |  |  |  |  |  |  |
| 2 | item_code | Item Code | Link | Item |  |  |  |  |  |  | 1 | search_index=1 |  |
| 3 | source_warehouse | Source Warehouse | Link | Warehouse |  |  |  |  | ro_dep: eval:parent.subcontracting_inward_order && doc.is_customer_provided_item |  | 1 | ignore_user_permissions=1, link_filters=[["Warehouse","disabled","=",0],["Warehouse","is_group","=",0]] |  |
| 4 | operation_row_id | Operation Row Id | Int |  |  |  | 1 |  |  |  |  |  |  |
| 5 | column_break_3 |  | Column Break |  |  |  |  |  |  |  |  |  |  |
| 6 | item_name | Item Name | Data |  |  |  | 1 |  |  |  |  |  |  |
| 7 | description | Description | Text |  |  |  | 1 |  |  |  |  |  |  |
| 8 | allow_alternative_item | Allow Alternative Item | Check |  | 0 |  |  |  | dep: eval:!parent.subcontracting_inward_order |  |  |  |  |
| 9 | include_item_in_manufacturing | Include Item In Manufacturing | Check |  | 0 |  |  |  |  |  |  |  |  |
| 10 | qty_section | Qty | Section Break |  |  |  |  |  |  |  |  |  |  |
| 11 | required_qty | Required Qty | Float |  |  |  |  |  |  |  | 1 |  |  |
| 12 | stock_uom | Stock UOM | Link | UOM |  |  | 1 |  |  |  |  | fetch_from=item_code.stock_uom |  |
| 13 | rate | Rate | Currency |  |  |  | 1 |  |  |  |  |  |  |
| 14 | amount | Amount | Currency |  |  |  | 1 |  |  |  |  |  |  |
| 15 | column_break_11 |  | Column Break |  |  |  |  |  |  |  |  |  |  |
| 16 | transferred_qty | Transferred Qty | Float |  |  |  | 1 |  | dep: eval:!parent.skip_transfer |  | 1 |  |  |
| 17 | consumed_qty | Consumed Qty | Float |  |  |  | 1 |  | dep: eval:!parent.skip_transfer |  | 1 | columns=1 |  |
| 18 | returned_qty | Returned Qty  | Float |  |  |  | 1 |  |  |  | 1 | columns=1 |  |
| 19 | section_break_idhr |  | Section Break |  |  |  |  |  |  |  |  |  |  |
| 20 | available_qty_at_source_warehouse | Available Qty at Source Warehouse | Float |  |  |  | 1 |  |  |  |  |  |  |
| 21 | available_qty_at_wip_warehouse | Available Qty at WIP Warehouse | Float |  |  |  | 1 |  |  |  |  |  |  |
| 22 | column_break_jash |  | Column Break |  |  |  |  |  |  |  |  |  |  |
| 23 | stock_reserved_qty | Stock Reserved Qty | Float |  |  |  | 1 |  |  |  |  | no_copy=1, print_hide=1 |  |
| 24 | is_additional_item | Is Additional Item | Check |  | 0 |  | 1 |  |  |  |  | no_copy=1 |  |
| 25 | is_customer_provided_item | Is Customer Provided Item | Check |  | 0 |  | 1 |  |  |  |  | fetch_from=item_code.is_customer_provided_item |  |
| 26 | voucher_detail_reference | Voucher Detail Reference | Data |  |  |  | 1 |  | dep: is_additional_item |  |  | no_copy=1 |  |

### 2.D Work Order Additional Item — fields (erpnext/manufacturing/doctype/work_order_additional_item/work_order_additional_item.json)

Doctype meta: {"istable": 1, "sort_field": "creation", "sort_order": "DESC", "engine": "InnoDB"}

| # | fieldname | label | type | options | default | reqd | ro | hidden | depends_on / mandatory_depends_on / read_only_depends_on | aos | inlist | other | description |
|---|---|---|---|---|---|---|---|---|---|---|---|---|---|
| 1 | item_code | Item Code | Link | Item |  |  |  |  |  |  | 1 |  |  |
| 2 | type | Type | Data |  |  |  |  |  |  |  | 1 |  |  |
| 3 | qty | Qty | Float |  |  |  |  |  |  |  | 1 |  |  |
| 4 | uom | UOM | Link | UOM |  |  |  |  |  |  | 1 |  |  |
| 5 | column_break_lrsc |  | Column Break |  |  |  |  |  |  |  |  |  |  |
| 6 | rate | Rate | Currency |  |  |  |  |  |  |  | 1 |  |  |
| 7 | amount | Amount | Currency |  |  |  |  |  |  |  | 1 |  |  |

### 2.E Manufacturing Settings — fields (erpnext/manufacturing/doctype/manufacturing_settings/manufacturing_settings.json)

Doctype meta: {"issingle": 1, "track_changes": 1, "sort_field": "creation", "sort_order": "DESC", "engine": "InnoDB", "document_type": "Document"}

| # | fieldname | label | type | options | default | reqd | ro | hidden | depends_on / mandatory_depends_on / read_only_depends_on | aos | inlist | other | description |
|---|---|---|---|---|---|---|---|---|---|---|---|---|---|
| 1 | bom_and_work_order_tab | BOM and Production | Tab Break |  |  |  |  |  |  |  |  |  |  |
| 2 | raw_materials_consumption_section | Raw Materials Consumption | Section Break |  |  |  |  |  |  |  |  |  |  |
| 3 | material_consumption | Allow Continuous Material Consumption | Check |  | 0 |  |  |  |  |  |  |  | Allow material consumptions without immediately manufacturing finished goods against a Work Order |
| 4 | get_rm_cost_from_consumption_entry | Get Raw Materials Cost from Consumption Entry | Check |  | 0 |  |  |  | dep: eval: doc.material_consumption |  |  |  |  |
| 5 | column_break_3 |  | Column Break |  |  |  |  |  |  |  |  |  |  |
| 6 | backflush_raw_materials_based_on | Backflush Raw Materials Based On | Select | BOM Material Transferred for Manufacture | BOM |  |  |  |  |  |  |  |  |
| 7 | validate_components_quantities_per_bom | Validate Components and Quantities Per BOM | Check |  | 0 |  |  |  | dep: eval:doc.backflush_raw_materials_based_on == "BOM" |  |  |  |  |
| 8 | bom_section | BOM | Section Break |  |  |  |  |  |  |  |  |  |  |
| 9 | update_bom_costs_automatically | Update BOM Cost Automatically | Check |  | 0 |  |  |  |  |  |  |  | Update BOM cost automatically via scheduler, based on the latest Valuation Rate/Price List Rate/Last Purchase Rate of raw materials |
| 10 | column_break_lhyt |  | Column Break |  |  |  |  |  |  |  |  |  |  |
| 11 | allow_editing_of_items_and_quantities_in_work_order | Allow Editing of Items and Quantities in Work Order | Check |  | 0 |  |  |  |  |  |  |  | If enabled, the system will allow users to edit the raw materials and their quantities in the Work Order. The system will not reset the quantities as per the BOM, if the user has changed them. |
| 12 | over_production_for_sales_and_work_order_section | Overproduction for Sales and Work Order | Section Break |  |  |  |  |  |  |  |  |  |  |
| 13 | overproduction_percentage_for_sales_order | Overproduction Percentage For Sales Order | Percent |  |  |  |  |  |  |  |  |  |  |
| 14 | column_break_16 |  | Column Break |  |  |  |  |  |  |  |  |  |  |
| 15 | overproduction_percentage_for_work_order | Overproduction Percentage For Work Order | Percent |  |  |  |  |  |  |  |  |  |  |
| 16 | section_break_xhtl | Extra Material Transfer | Section Break |  |  |  |  |  |  |  |  |  |  |
| 17 | transfer_extra_materials_percentage | Transfer Extra Raw Materials to WIP (%) | Percent |  |  |  |  |  |  |  |  |  | The user will be able to transfer additional materials from the store to the Work in Progress (WIP) warehouse. |
| 18 | column_break_kemp |  | Column Break |  |  |  |  |  |  |  |  |  |  |
| 19 | job_card_section | Job Card and Capacity Planning | Tab Break |  |  |  |  |  |  |  |  |  |  |
| 20 | add_corrective_operation_cost_in_finished_good_valuation | Add Corrective Operation Cost in Finished Good Valuation | Check |  | 0 |  |  |  |  |  |  |  |  |
| 21 | enforce_time_logs | Enforce Time Logs | Check |  | 0 |  |  |  |  |  |  |  | Enabling this checkbox will force each Job Card Time Log to have From Time and To Time |
| 22 | column_break_24 |  | Column Break |  |  |  |  |  |  |  |  |  |  |
| 23 | job_card_excess_transfer | Allow Excess Material Transfer | Check |  | 0 |  |  |  |  |  |  |  | Allow transferring raw materials even after the Required Quantity is fulfilled |
| 24 | capacity_planning | Capacity Planning | Section Break |  |  |  |  |  |  |  |  |  |  |
| 25 | disable_capacity_planning | Disable Capacity Planning | Check |  | 0 |  |  |  |  |  |  |  |  |
| 26 | allow_overtime | Allow Overtime | Check |  | 0 |  |  |  | dep: eval:!doc.disable_capacity_planning |  |  |  | Plan time logs outside Workstation working hours |
| 27 | allow_production_on_holidays | Allow Production on Holidays | Check |  | 0 |  |  |  | dep: eval:!doc.disable_capacity_planning |  | 1 |  |  |
| 28 | column_break_5 |  | Column Break |  |  |  |  |  |  |  |  |  |  |
| 29 | capacity_planning_for_days | Capacity Planning For (Days) | Int |  | 30 |  |  |  | dep: eval:!doc.disable_capacity_planning |  |  |  | Plan operations X days in advance |
| 30 | mins_between_operations | Time Between Operations (Mins) | Int |  |  |  |  |  | dep: eval:!doc.disable_capacity_planning |  |  |  | Default: 10 mins |
| 31 | other_settings_section | Other Settings | Section Break |  |  |  |  |  |  |  |  |  |  |
| 32 | set_op_cost_and_secondary_items_from_sub_assemblies | Set Operating Cost / Secondary Items From Sub-assemblies | Check |  | 0 |  |  |  |  |  |  |  | To include sub-assembly costs and secondary items in Finished Goods on a work order without using a job card, when the 'Use Multi-Level BOM' option is enabled. |
| 33 | column_break_23 |  | Column Break |  |  |  |  |  |  |  |  |  |  |
| 34 | make_serial_no_batch_from_work_order | Make Serial No / Batch from Work Order | Check |  | 0 |  |  |  |  |  |  |  | System will automatically create the serial numbers / batch for the Finished Good on submission of work order |

### 2.1 Planning and quantity fields — how each value is set (server code)

| Field | Set by | Rule |
|---|---|---|
| planned_start_date | user (default `now`), Production Plan (`pp item.planned_start_date`), Sales Order make_work_orders (default now) | reqd, allow_on_submit. Never changed by the server. VERIFIED |
| planned_end_date | user while draft; **overwritten on submit** if the WO has operations | `create_job_card()` (work_order.py:1251): `planned_end_date = operations[-1].planned_end_time` (the **last row**, not the latest end) and `db_set`. If no operations it stays as typed (may be blank). VERIFIED S18: typed 2027-03-01 → after submit 2027-01-04 11:50. BUG-22 (last row ≠ latest end). read_only_depends_on: has operations (UI only). no_copy |
| expected_delivery_date | user; else Sales Order Item delivery_date | `validate_sales_order` (work_order.py:597): only when blank. VERIFIED S9 (blank → 2027-01-20; typed 2027-01-10 kept) |
| actual_start_date / actual_end_date | job card submit (WO with operations) or stock entry (WO without operations) | With operations: `set_actual_dates()` = min(op.actual_start_time) / max(op.actual_end_time) (work_order.py:1616). Without operations: posting datetimes of submitted Material Transfer for Manufacture / Manufacture stock entries: start = min; end = max **only when status Completed** (db_set). VERIFIED S8b, S15 |
| lead_time (mins, ro) | `set_lead_time()` | `time_diff_in_hours(actual_end, actual_start) × 60`. Saved only on the operations path (job card does `wo.save()`); observed 100.00002 (float noise). **Without operations it is never saved (stays 0)** — BUG-11, VERIFIED S15/S15e |
| qty | user | > 0 ("Quantity to Manufacture must be greater than 0."); whole-number UOM check |
| produced_qty | `update_work_order_qty()` from stock entries | Σ transfer_qty of finished-item rows in submitted `Manufacture` entries (work_order.py:918) |
| process_loss_qty | `set_process_loss_qty()` | Σ Stock Entry.process_loss_qty of submitted Manufacture entries (or Σ operation process_loss_qty if track_semi_finished_goods). VERIFIED S15e (980 produced + 20 loss = Completed) |
| material_transferred_for_manufacturing | `update_work_order_qty()` / `recompute_material_transferred_for_manufacturing()` | Σ fg_completed_qty of submitted, non-additional `Material Transfer for Manufacture` entries; if that sum is 0 (pick-list flow) = min over items (transferred/required) × qty, capped at 1. Skipped when `transfer_material_against = Job Card` and operations exist. VERIFIED S15 (600) |
| additional_transferred_qty | same | Σ fg_completed_qty of entries with `is_additional_transfer_entry=1`; must be ≤ qty×(1+transfer_extra_materials_percentage/100) |
| status | `get_status()` every validate, `update_status()` after stock entry / job card, stop/close methods | see §3 |

### 2.2 Operation grid columns — how each is set

| Column | Source | Rule |
|---|---|---|
| operation, workstation, workstation_type, description, bom, finished_good, is_subcontracted, wip/source/fg_warehouse, skip_material_transfer, backflush_from_wip_warehouse, quality_inspection_required, hour_rate | BOM Operation via `set_work_order_operations()` | copied (`base_hour_rate as hour_rate`) |
| time_in_mins (reqd, "In Minutes") | BOM Operation time ÷ divisor × WO qty | see Algorithm A. Must be > 0 at validate: "Operation Time must be greater than 0 for Operation {0}" (VERIFIED S13) |
| sequence_id | BOM Operation sequence_id | if **all** blank → set to idx; else must start at 1 and each row = previous or previous+1 (VERIFIED S3b/S3c/S3d) |
| batch_size (default 1) | BOM Operation batch_size | validate: blank/≤0 → 1. On submit (capacity planning on) overwritten in DB with WO qty for non-batch operations (`split_qty_based_on_batch_size`), e.g. 1000. VERIFIED S1. With capacity planning off it stays 1 (no db_update). VERIFIED S4 |
| planned_start_time / planned_end_time (ro, no_copy) | on submit, `prepare_data_for_job_card` | **= from/to of the LAST scheduled slot of the (last) job card** of that row — see §5 and finding F1. NULL when capacity planning is disabled (VERIFIED S4) |
| status (Pending / Work in Progress / Completed) | `update_operation_status()` on job card submit/cancel | qty = completed_qty + process_loss_qty: 0 → Pending; < WO qty → Work in Progress; = qty or ≤ qty×(1+overproduction_percentage_for_work_order%) → Completed; above → throw "Completed Qty cannot be greater than 'Qty to Manufacture'" |
| completed_qty, process_loss_qty, pending_qty | job card `update_work_order_data()` | from submitted job cards for that operation_id |
| actual_start_time / actual_end_time | job card | min(from_time) / max(to_time) of time logs of submitted, non-corrective job cards of that operation |
| actual_operation_time | job card | Σ time_in_mins of those time logs |
| planned_operating_cost / actual_operating_cost | `calculate_operating_cost` | hour_rate × time/60 (note only — owner shows no cost) |

### 2.3 Required items grid (Work Order Item) — summary
Filled by `set_required_items()` from `get_bom_items_as_dict(bom, company, qty=WO qty, fetch_exploded=use_multi_level_bom)`;
source_warehouse = WO source_warehouse or BOM item source_warehouse or item default warehouse or item-group default.
`transferred_qty`, `consumed_qty`, `returned_qty` are recomputed from submitted stock entries; `stock_reserved_qty` from
Stock Reservation Entries. If Manufacturing Settings `allow_editing_of_items_and_quantities_in_work_order` = 0, every save
recomputes `required_qty` from the BOM (`reset_only_qty`) and the grid is read-only/no add/no delete in the form.


---

## 3. Statuses and transitions

Select options: `Draft, Submitted, Not Started, In Process, Stock Reserved, Stock Partially Reserved, Completed, Stopped, Closed, Cancelled`.
(`Submitted` is never set by v16 code; the list shows it as "Not Started".)

### 3.1 `get_status(status=None)` (work_order.py:722) — pseudocode
```
if not status: status = self.status
if docstatus == 0: status = "Draft"
elif docstatus == 1:
    if status not in ("Closed","Stopped"):
        status = "Not Started"
        if material_transferred_for_manufacturing > 0 or _has_transferred_material(): status = "In Process"
        if round(produced_qty + process_loss_qty) >= round(qty): status = "Completed"
else: status = "Cancelled"
if skip_transfer and produced_qty and qty > produced_qty + process_loss_qty: status = "In Process"
if status != "Completed" and any(op.status != "Pending" for op in operations): status = "In Process"
if status == "Not Started" and reserve_stock:
    for row in required_items with stock_reserved_qty:
        if stock_reserved_qty >= required_qty: status = "Stock Reserved"
        else: status = "Stock Partially Reserved"; break
return status
```
`_has_transferred_material()` = net (transfers − returns) of Material Transfer for Manufacture entries that came from a Pick
List or a Material Request (these leave material_transferred_for_manufacturing at 0) is > 0.

### 3.2 `update_status(status=None)` (work_order.py:703)
```
if docstatus == 1: refresh_material_transferred_for_manufacturing()
if self.status != "Closed":
    if status not in ("Stopped","Closed"): status = get_status(status)
    if status != self.status: db_set("status", status)
update_required_items()      # returned/consumed/transferred qty, bin reserved qty, reserved-qty check
return status or self.status
```
`update_status` is **not whitelisted**; the UI reaches it only through `stop_unstop` / `close_work_order` and stock entry /
job card hooks. A Closed WO never changes status again.

### 3.3 Transition table (VERIFIED unless marked)

| From | Event | To | Evidence |
|---|---|---|---|
| (new) | save | Draft | S1 |
| Draft | Submit | Not Started (or Stock Reserved / Stock Partially Reserved when reserve_stock and reservations exist) | S1 |
| Draft | discard | Cancelled (status only) | CODE-ONLY |
| Not Started | submitted Material Transfer for Manufacture (any qty) | In Process | S15 (600 of 1000) |
| Not Started | first job card time log saved / job card submitted (any operation status ≠ Pending) | In Process | S8b |
| In Process | produced_qty + process_loss_qty ≥ qty | Completed | S15b, S15e |
| skip_transfer WO | partial Manufacture | In Process | S15e (200/400) |
| Not Started / In Process / Stock… | Status ▸ Stop → `stop_unstop(wo,"Stopped")` | Stopped; msg "Work Order has been Stopped" | S7 |
| Stopped | Status ▸ Re-open → `stop_unstop(wo,"Resumed")` | recomputed by get_status (Not Started / In Process / …); msg "Work Order has been Resumed" | S7 |
| any submitted except Closed | Status ▸ Close → `close_work_order(wo,"Closed")` (confirm "Once the Work Order is Closed. It can't be resumed.") | Closed; msg "Work Order has been Closed" | S7 (from Stopped too), S15 (from Completed via API) |
| Closed | Stop / Re-open | error "Closed Work Order can not be stopped or Re-opened" | S7 |
| Stopped | Cancel | error "Stopped Work Order cannot be cancelled, Unstop it first to cancel" | S7 |
| Not Started / Closed / In Process (no submitted stock entry, no submitted job card) | Cancel | Cancelled | S8, S7 (**a Closed WO can be cancelled** — server allows it) |
| any | Cancel with a submitted stock entry | error "Cannot cancel because submitted Stock Entry {0} exists" | S15 |
| any | Cancel with a submitted job card | LinkExistsError "Cannot delete or cancel because Work Order {wo} is linked with Job Card {jc}" | S8b |

Note: the Close button is hidden for Completed in the UI but `close_work_order` accepts a Completed WO (S15: returned "Closed").

---

## 4. Client behaviour (`work_order.js`, 1350 lines) — CODE-ONLY unless marked

### 4.1 setup
- `custom_make_buttons`: Stock Entry → "Start", Pick List → "Create Pick List", Job Card → "Create Job Card" (so the
  dashboard "+" for these doctypes clicks those buttons).
- `ignore_doctypes_on_cancel_all = ["Serial and Batch Bundle"]`.
- set_query: wip_warehouse, source_warehouse, fg_warehouse, scrap_warehouse → `company = doc.company` (plus JSON link_filters
  disabled=0, is_group=0); required_items.source_warehouse → company; sales_order → first `status not in (Closed, On Hold)`,
  then overridden (when production_item set) by `work_order.query_sales_order` = submitted SOs having the item in Sales Order
  Item or Packed Item; bom_no → `erpnext.controllers.queries.bom` filtered by item (if no item: msgprint "Please enter
  Production Item first"); production_item → `item_query` with `is_stock_item=1`; project → status not in Completed, Cancelled;
  required_items.operation → `get_bom_operations` (operations of the BOM).
- Operation grid row indicator: green when `doc.qty == row.completed_qty`, else orange.
- Hides column secondary_item_type in non_stock_items grid, rate in secondary_items grid.

### 4.2 onload
- status blank → "Draft"; `add_fetch(sales_order → project)`.
- New doc: clear actual_start_date/actual_end_date; `set_default_warehouse` → if company and neither WIP nor FG set, call
  `get_default_warehouse(company)` → Company.default_wip_warehouse / default_fg_warehouse / default_scrap_warehouse.
- Draft with BOM: `check_if_scrap_warehouse_mandatory(bom)` → if BOM has scrap/secondary items, scrap_warehouse reqd.
- onload_post_render: secondary_items label = "Secondary Items (as per Manufacture Entries)" if any were generated else
  "Secondary Items (as per BOM)".

### 4.3 refresh
- naming series toggle; `set_custom_buttons`; intro cleared; `use_multi_level_bom` disabled when track_semi_finished_goods.
- Draft and saved → intro **"Submit this Work Order for further processing."**; otherwise progress bars (4.6).
- Then triggers: add_custom_button_to_return_components, allow_alternative_item, hide_reserve_stock_button (reserve_stock
  shown only if Stock Settings.enable_stock_reservation), toggle_items_editable, set_fg_warehouse_mandatory (fg_warehouse reqd
  unless skip_transfer or track_semi_finished_goods), toggle_hide_fields (operations table hidden when empty).

### 4.4 Buttons — every button, when shown, what it does

| Button (group) | Shown when | Action |
|---|---|---|
| **Create Job Card** | status ≠ Closed, docstatus 1, status ≠ Completed, has operations, and `__onload.show_create_job_card_button` (some operation has job-card qty < WO qty: `qty − Σ(for_quantity − pending_qty)` of non-cancelled job cards of that operation > 0) | Dialog 4.5.1 → `make_job_card` |
| **BOM** (Create) | status Completed and backflush basis (BOM.backflush_based_on or Manufacturing Settings) = "Material Transferred for Manufacture" | `doc.make_bom()` → new BOM from consumed items + WO operations, opens it |
| **Disassemble Order** (Create) | docstatus 1, status Closed or Completed, produced_qty > 0 and > disassembled_qty | Dialog 4.5.3 → `make_stock_entry(purpose="Disassemble")` |
| **Return Components** ("Make Return") | docstatus 1, status Closed or Completed, some required item has consumed_qty < transferred_qty − returned_qty | `make_stock_return_entry(work_order)` → opens a return Stock Entry (purpose Material Transfer for Manufacture, is_return 1, items = unconsumed WIP stock back to source). VERIFIED S15: 50 Board WIP → Stores |
| **Alternate Item** | docstatus 0, allow_alternative_item checked and some required item allows alternatives | item-substitution dialog (`erpnext.utils.select_alternate_items`) |
| **Close** (Status) | docstatus 1 and status not Closed/Completed | confirm "Once the Work Order is Closed. It can't be resumed." → `close_work_order(work_order, "Closed")` (freeze "Updating Work Order status") |
| **Stop** (Status) | docstatus 1, status not Closed/Completed/Stopped | `stop_unstop(work_order, "Stopped")` |
| **Re-open** (Status) | docstatus 1, status Stopped | `stop_unstop(work_order, "Resumed")` |
| **Create Pick List** | docstatus 1, not Closed/Completed, not track_semi_finished_goods, not skip_transfer, transfer_material_against ≠ Job Card, some item transferred_qty < required_qty, status ≠ Stopped | qty prompt (4.5.2, purpose Material Transfer for Manufacture; if max ≤ 0 no prompt, uses WO qty) → `create_pick_list(source_name, for_qty)` → opens Pick List. VERIFIED S15: for_qty 400 → 50 Board from Stores |
| **Material Request** | same as Create Pick List | `open_mapped_doc(make_material_request)` → Material Request type **Material Transfer**, `work_order` = WO, one row per item with transferred_qty < required_qty: qty = required − transferred, from_warehouse = item source_warehouse, warehouse = WO wip_warehouse, uom = stock_uom, schedule_date = today. VERIFIED S15 |
| **Start** (primary) | same as Create Pick List | qty prompt (max = qty − material_transferred) → `make_stock_entry(purpose="Material Transfer for Manufacture", qty)` → opens Stock Entry (to WIP). VERIFIED S15 |
| **Additional Material Transfer** (Make) | same base conditions, nothing pending to transfer, `transfer_extra_materials_percentage` set and allowed_qty = qty×(1+%/100) > material_transferred, remaining = allowed − (transferred + additional) > 0 | qty prompt (max = remaining) → `make_stock_entry(..., is_additional_transfer_entry=1)` |
| **Material Consumption** (Make) | status ≠ Stopped, not track_semi_finished_goods, Manufacturing Settings.material_consumption = 1, (material_transferred > 0 or skip_transfer), some item (transferred_qty or required_qty) > consumed_qty | `make_stock_entry(purpose="Material Consumption for Manufacture", qty=max)` where max = transferred − produced (if backflush on "Material Transferred for Manufacture") or qty − produced; skip_transfer: qty − produced |
| **Finish** | status ≠ Stopped, not track_semi_finished_goods, and: (a) not skip_transfer, material_transferred > 0 and produced < material_transferred (primary when material_transferred ≥ qty); or (b) not skip_transfer, produced ≥ transferred but overproduction_percentage_for_work_order > 0 and produced < qty×(1+%) ; or (c) skip_transfer and produced < qty (primary) | qty prompt (purpose Manufacture) → `make_stock_entry(purpose="Manufacture", qty)` |
| **Reserve / Unreserve / Reserved Stock** (Stock Reservation) | docstatus 1 and reserve_stock; Reserve: not Closed/Completed, some required_qty > stock_reserved_qty and (skip_transfer or transferred < qty); Unreserve/Reserved Stock: some stock_reserved_qty > 0 | `erpnext.stock_reservation` dialogs (outside planning scope) |

### 4.5 Dialogs
1. **Create Job Card** (`make_job_card`, frappe.prompt, title "Job Card", primary "Create"): Table `operations` with columns
   Operation (Link, ro, in list), Workstation (Link, ro, in list), Operation ID (Data = row name), Pending Qty (Float),
   Quantity to Manufacture (Float, editable, in list), Batch Size (ro), Sequence Id (Int, ro), Skip Material Transfer (ro),
   Backflush Materials From WIP Warehouse (ro). Grid add/remove hidden. One row per operation where completed_qty +
   process_loss_qty ≠ WO qty, pre-checked, qty = pending = qty − completed − process_loss; row also carries time_in_mins.
   On submit: none selected → "Please select atleast one operation to create Job Card"; else
   `make_job_card(work_order, operations=selected_rows, parent_bom=bom_no)` (freeze) then reload.
2. **Select Quantity** (`show_prompt_for_qty_input`, primary "Create"): `Qty for {purpose}` Float, default = max,
   description "Max: {max}". max: skip_transfer → qty − produced; Manufacture → material_transferred − produced − process_loss_qty;
   transfer → qty − material_transferred. If operations booked process loss (pending loss = max(op.process_loss_qty) −
   doc.process_loss_qty > 0) for Manufacture: extra read-only fields "Process Loss Qty" ("Process loss booked against the
   operations of this work order.") and "Finished Good Qty" ("Actual quantity of the finished good that will be manufactured.").
   On OK: max += qty×overproduction%/100; qty > max → "Quantity must not be more than {0}"; qty − pending loss ≤ 0 →
   "Qty for Manufacture must be greater than the process loss of {0} to produce a finished good."
3. **Disassemble** (primary "Create"): Source Manufacture Entry (Link Stock Entry, filter work_order, purpose Manufacture,
   docstatus 1, "Optional. Select a specific manufacture entry to reverse."; on change fetches
   `get_disassembly_available_qty`), `Qty for Disassemble` default produced − disassembled ("Max: {0}"). qty ≤ 0 →
   "Disassemble Qty cannot be less than or equal to <b>0</b>."

### 4.6 Progress bars (submitted docs)
- Items: "{0} items produced" (produced − disassembled, green); "{0} items in progress" = material_transferred − produced −
  process_loss (orange; when Closed: "{0} items returned" if any returned_qty else "{0} items to return" blue); "{0} items lost
  during process." (red); "{0} items disassembled" (grey).
- Operations: one bar per operation status: "{status} Operations: {op names}", width = Σ completed_qty / (qty × #ops).

### 4.7 Field events
| Field | Event |
|---|---|
| company | set_default_warehouse |
| source_warehouse | copy into every required_items.source_warehouse (autofill) |
| allow_alternative_item | add/remove "Alternate Item" button |
| production_item | `get_item_details(item, project)` → sets sales_order = "", description, stock_uom, project, bom_no (default BOM; project BOM if project), allow_alternative_item, transfer_material_against, item_name; scrap wh reqd if needed. Server msg if no BOM: "Default BOM for {0} not found" (or "Default BOM not found for Item {0} and Project {1}") |
| project | if no bom_no → re-trigger production_item |
| bom_no | `get_items_and_operations_from_bom` (server: set_required_items + set_work_order_operations — **resets both tables**) |
| use_multi_level_bom, qty | re-trigger bom_no (so changing qty in draft re-fetches operations and items, losing manual edits) |
| skip_transfer | set_fg_warehouse_mandatory |
| additional_operating_cost | recompute costs (note only) |
| before_submit | required_items.source_warehouse reqd; transfer_material_against reqd if operations |
| on_submit | after-submit route hook reloads the doc |
| Work Order Item.source_warehouse | needs item_code ("Please set the Item Code first"); fetch available qty at source |
| Work Order Item.item_code | `erpnext.stock.doctype.item.item.get_item_details` → required_qty (default 1), item_name, description, source_warehouse, allow_alternative_item, include_item_in_manufacturing |
| Work Order Operation.workstation | fetch Workstation, set hour_rate, recompute cost |
| Work Order Operation.time_in_mins | recompute cost |

---

## 5. Server behaviour (`work_order.py`, 3292 lines)

### 5.1 onload (work_order.py:164)
Sets `__onload`: allow_editing_items, material_consumption, backflush_raw_materials_based_on (BOM.backflush_based_on wins),
overproduction_percentage (= overproduction_percentage_for_work_order), transfer_extra_materials_percentage,
show_create_job_card_button, enable_stock_reservation (Stock Settings).

### 5.2 before_insert
`enable_reserve_stock_for_produced_serial_no`: if not reserve_stock, has sales_order_item, Stock Settings.enable_stock_reservation
and the SO item has `ensure_delivery_based_on_produced_serial_no` → reserve_stock = 1.

### 5.3 validate (work_order.py:269) — in this exact order
1. `validate_production_item`: item is a template → **"Work Order cannot be raised against a Item Template"** (ItemHasVariantError); end-of-life check.
2. bom_no set → `validate_bom_no(item, bom)` (BOM active/submitted/for this item).
3. if not subcontracting_inward_order → `validate_sales_order` (5.3.1).
4. `set_default_warehouse`: wip ← Company.default_wip_warehouse (if not skip_transfer); fg ← Company.default_fg_warehouse or item default warehouse or item-group default.
5. `set_operation_warehouses` (only track_semi_finished_goods): blank op source ← WO source; fg ← WO fg for last op else WO source; wip ← WO wip.
6. `validate_warehouse_belongs_to_company` (fg, wip, every required source warehouse).
7. `check_wip_warehouse_skip`: skip_transfer and not from_wip_warehouse → wip_warehouse = None (VERIFIED S15d: wip None).
8. `calculate_operating_cost` (note only: op planned cost = hour_rate × time/60; total = additional + (actual or planned) + corrective).
9. `validate_qty`: ≤ 0 → **"Quantity to Manufacture must be greater than 0."**; whole-number UOM → "Qty To Manufacture ({0}) cannot be a fraction for the UOM {2}. To allow this, disable '{1}' in the UOM {2}."; SCIO over max → orange alert "Warning: Quantity exceeds maximum producible quantity…".
10. `validate_transfer_against` (submit only): no operations → transfer_material_against = "Work Order"; blank → **"Setting {0} is required"** (title "Missing value").
11. `validate_operations`: batch_size blank/≤0 → 1; time_in_mins ≤ 0 → **"Operation Time must be greater than 0 for Operation {0}"** (VERIFIED S13).
12. `status = get_status()`.
13. `validate_workstation_type` (submitted only): row without workstation and workstation_type → **"Row {0}: Workstation or Workstation Type is mandatory for an operation {1}"** (VERIFIED S12: draft save allowed, submit blocked).
14. `reset_use_multi_level_bom`: if use_multi_level_bom changed on an existing doc → re-fetch items and operations.
15. `set_reserve_stock` (copy to rows); `validate_fg_warehouse_for_reservation`: reserve_stock + SO → fg must be one of the SO item warehouses: "Warehouse {0} is not allowed for Sales Order {1}, it should be {2}" (title "Target Warehouse Reservation Error").
16. `validate_dates`: **"Planned End Date cannot be before Planned Start Date"** (VERIFIED S14); "Actual End Date cannot be before Actual Start Date".
17. source_warehouse set → fill blank required-item source warehouses.
18. `validate_uom_is_integer(stock_uom, required_qty)` → "Row 1: Quantity (62.5) cannot be a fraction. To allow this, disable 'Must be Whole Number' in UOM Nos." (VERIFIED, seen several times).
19. required_items empty or editing not allowed → `set_required_items(reset_only_qty=len(rows))`.
20. `enable_auto_reserve_stock`: new doc and Stock Settings.auto_reserve_stock → reserve_stock = 1.
21. `validate_operations_sequence` (5.3.2).
22. `validate_subcontracting_inward_order` (SCIO only; warehouse/customer-provided-item messages, not in our flow).

**before_save**: `set_skip_transfer_for_operations` (track_semi_finished_goods: op.skip_material_transfer = skip_transfer).

#### 5.3.1 validate_sales_order (work_order.py:522) — VERIFIED S9
```
if production_plan_sub_assembly_item: return
production_item = MR plan item's main_item_code if the WO came from such an MR, else production_item
if sales_order:
    check_on_hold_or_closed_status("Sales Order", so)          # SO on hold / closed → error
    so = SO rows (submitted, skip_delivery_note=0, item = production_item OR a Product Bundle child = item
                  [, SO Item name = sales_order_item]) → (name, project, delivery_date)
    if none: same via Packed Item
    if found:
        if not expected_delivery_date: expected_delivery_date = so[0].delivery_date
        if so[0].project: project = so[0].project
        if not material_request: validate_work_order_against_so()
    else: throw "Sales Order {0} is not valid"
```
`validate_work_order_against_so` (work_order.py:664): already = Σ(qty − process_loss_qty) of other submitted, not-Closed WOs
for this item+SO; total = already + qty; so_qty = Σ SO Item stock_qty + Σ Packed Item qty for the item; allowance =
overproduction_percentage_for_sales_order. `total > so_qty × (1 + allowance/100)` → **"Cannot produce more Item {0} than
Sales Order quantity {1} {2}"** (OverProductionError). VERIFIED: SO 1000: WO 1001 at 0% → error; 1100 at 10% passes;
1101 at 10% → error; with a submitted 600 WO, a 500 WO → error; after the 600 WO is **Closed** the 500 WO passes.

#### 5.3.2 validate_operations_sequence (work_order.py:368) — VERIFIED S3b–S3d
```
if all rows have blank sequence_id: row.sequence_id = row.idx for every row
else:
    seq = 1
    for row in operations:
        if row.idx == 1 and row.sequence_id != 1: throw "Row #1: Sequence ID must be 1 for Operation {op}."
        elif row.sequence_id not in (seq, seq+1): throw "Row #{idx}: Sequence ID must be {seq} or {seq+1} for Operation {op}."
        seq = row.sequence_id
```
Observed: (2,3) → "Row #1: Sequence ID must be 1 for Operation SPEC-B Printing."; (1,3) → "Row #2: Sequence ID must be 1 or 2 for
Operation SPEC-B Die Cutting."; (1, blank) → same "Row #2 … must be 1 or 2" (a single blank among set IDs is an error).

### 5.4 before_submit
Production Plan → `ProductionPlanWorkOrderQuantities.validate_work_order` (plan quantities, SPEC other part);
`create_serial_no_batch_no` (5.8).

### 5.5 on_submit (work_order.py:1004) — in order
1. `validate_warehouse`: no wip and not skip_transfer → **"Work-in-Progress Warehouse is required before Submit"**; no fg and not track_semi_finished_goods → **"Target Warehouse is required before Submit"**.
2. SO quantities: production plan with Production Plan Item Reference rows → `update_work_order_qty_in_combined_so`; else `update_work_order_qty_in_so` (Sales Order Item.work_order_qty = Σ qty of submitted non-Closed WOs for SO+item ÷ bundle qty). Only runs when `sales_order_item` is set — a WO typed by hand with only sales_order leaves work_order_qty 0 (VERIFIED S9).
3. `update_ordered_qty` (Production Plan Item / Sub Assembly ordered_qty, plan status, bins).
4. `update_reserved_qty_for_production` (Bin.reserved_qty_for_production of every required item/source warehouse).
5. `update_completed_qty_in_material_request` (WO made from an MR).
6. `update_planned_qty` (Bin.planned_qty of FG in fg_warehouse; VERIFIED 1000 after submit, 0 after cancel, 800 after another WO).
7. **`create_job_card()`** — capacity planning, Algorithm B. Writes job cards, operation planned times, planned_end_date.
8. reserve_stock → `update_stock_reservation`.
9. `update_subcontracting_inward_order_received_items`.

### 5.6 on_cancel (work_order.py:1024)
`validate_cancel` (Stopped → "Stopped Work Order cannot be cancelled, Unstop it first to cancel"; any submitted Stock
Entry → "Cannot cancel because submitted Stock Entry {0} exists"), `db_set status Cancelled`, then `on_close_or_cancel()`:
SO work_order_qty, MR completed qty, planned qty, ordered qty, reserved qty for production, stock reservations, SCIO.
Frappe's own link check blocks cancel when a **submitted** Job Card exists (LinkExistsError, VERIFIED S8b).
**Nothing is done to job cards** — see §6.8.

### 5.7 Whitelisted methods (all in work_order.py)

| Method | Args | What it does / writes |
|---|---|---|
| `WorkOrder.get_items_and_operations_from_bom` (doc method) | — | `set_required_items()` + `set_work_order_operations()`; returns `{set_scrap_wh_mandatory}` |
| `WorkOrder.make_bom` (doc method) | — | new unsaved BOM: items = consumed rows of Manufacture entries (no target wh), operations = WO operations, with_operations 1 |
| `make_work_order(bom_no, item, qty=0, company=None, project=None, variant_items=None, use_multi_level_bom=None)` | | needs Work Order write ("Not permitted"); builds unsaved WO with item details, default BOM of variant, items+operations if qty > 0 |
| `get_item_details(item, project=None, skip_bom_info=False, throw=True)` | | item uom/description/name/alt/include flags + default BOM (project BOM first), BOM project/allow_alternative_item/transfer_material_against; "Default BOM for {0} not found" |
| `check_if_scrap_warehouse_mandatory(bom_no)` | | `{set_scrap_wh_mandatory: bom.has_scrap_items()}` |
| `set_work_order_ops(name)` | | reload operations from BOM and save |
| `make_stock_entry(work_order_id, purpose, qty=None, target_warehouse=None, is_additional_transfer_entry=False, source_stock_entry=None)` | | unsaved Stock Entry dict: from_bom 1, fg_completed_qty = qty or (qty − produced); transfer: to WIP (non-group); Manufacture: from source (skip_transfer & not from_wip) or WIP, to FG, inspection_required from BOM; Disassemble: from FG to target/source. `get_items()` fills rows. VERIFIED S15 |
| `get_disassembly_available_qty(stock_entry_name, current_se_name=None)` | | fg_completed_qty of that entry − already disassembled |
| `get_default_warehouse(company)` | | Company default WIP/FG/scrap warehouses |
| `stop_unstop(work_order, status)` (POST) | | write permission (doctype + record); Closed → "Closed Work Order can not be stopped or Re-opened"; `update_status(status)`; `update_planned_qty()`; msg "Work Order has been {0}"; notify; returns new status |
| `close_work_order(work_order, status)` (POST) | | write permission; if operations: submitted job cards with status "Work In Progress" → "Can not close Work Order. Since {0} Job Cards are in Work In Progress state." (comma-joined names); `update_status(status)`; `on_close_or_cancel()`; msg "Work Order has been {0}"; returns status |
| `query_sales_order` (search) | | submitted SOs containing production_item in items or packed items |
| `get_bom_operations` (search) | | operations of a BOM (permission checked) |
| `make_job_card(work_order, operations, parent_bom=None)` | | Algorithm D (dialog path, no capacity planning) |
| `create_pick_list(source_name, target_doc=None, for_qty=None)` | | Pick List purpose "Material Transfer for Manufacture", for_qty; per item qty = min(required/WO qty × for_qty, required − transferred); rows fully transferred skipped; `set_item_locations()` unless pick_manually |
| `make_material_request(source_name, target_doc=None)` | | needs MR create; see button table |
| `make_stock_return_entry(work_order)` | | return Stock Entry of unconsumed transferred materials, or None |
| `make_stock_reservation_entries(doc, items, is_transfer, notify)` / `cancel_stock_reservation_entries(doc, sre_list)` | | stock reservation (write permission) |

### 5.8 Serial / batch on submit (`create_serial_no_batch_no`, work_order.py:1115) — CODE-ONLY
Only when not track_semi_finished_goods, item has serial or batch, and Manufacturing Settings
`make_serial_no_batch_from_work_order` = 1. Batch: needs Item.create_new_batch, else orange alert "Batch not created for item
{} since it does not have a batch series."; batches of `batch_size` (WO field, default = qty) until qty is covered. Serial:
next `qty` numbers of Item.serial_no_series, bulk-inserted as Serial No (status Inactive, work_order set, batch per
batch_size).

### 5.9 Hooks into other doctypes (what the WO updates elsewhere)
Sales Order Item.work_order_qty and produced_qty (`update_produced_qty_in_so_item`); Production Plan Item / Sub Assembly
Item ordered_qty, produced (`update_produced_pending_qty`), wo_produced_qty, plan status; Material Request Item completed
qty / requested qty; Bin planned_qty, reserved_qty_for_production, reserved_qty_for_production_plan; Stock Reservation
Entries; SCIO received items. From Job Card → WO: operation completed/process-loss/pending qty, actual times, status,
actual dates, lead_time, WO status "In Process" when time logs exist. From Stock Entry → WO: produced_qty,
material_transferred, additional_transferred, process_loss_qty, required-item transferred/consumed/returned, status,
actual dates (no-operation WOs), planned qty.

---

## 6. Planning path — algorithms (pseudocode, file:line) and what running them showed

### Algorithm A — `set_work_order_operations()` + `calculate_time()` (work_order.py:1475, 1567)
```
_get_operations(bom_no, qty=1, exploded=False):
    rows = BOM Operation of bom_no ordered by idx
           (operation, description, workstation, workstation_type, base_hour_rate→hour_rate, time_in_mins, bom, bom_no,
            batch_size, sequence_id, fixed_time, finished_good, is_subcontracted, wip/source/fg_warehouse,
            skip_material_transfer, backflush_from_wip_warehouse, set_cost_based_on_bom_qty, quality_inspection_required)
    for d in rows:
        if not d.fixed_time:
            if Operation(d.operation).create_job_card_based_on_batch_size: qty = d.batch_size   # (!) qty is NOT reset
            if exploded: d.time_in_mins *= qty
            else:        d.time_in_mins /= qty
        d.status = "Pending"
        if track_semi_finished_goods and not d.sequence_id: d.sequence_id = d.idx
operations = []
if no bom_no or BOM.with_operations = 0: return (operations table emptied)
if use_multi_level_bom:
    for node in reversed(BOM tree level-order) if node is a BOM:
        operations += _get_operations(node, qty = node.exploded_qty / node.bom_qty, exploded=True)
operations += _get_operations(bom_no, qty = BOM.quantity)
renumber idx 1..n; set operations; calculate_time(); set_operation_warehouses()
calculate_time: for each op without fixed_time: time_in_mins = time_in_mins × WO.qty ; calculate_operating_cost()
```
So a normal operation's WO time = BOM time ÷ BOM quantity × WO qty (VERIFIED S4b: BOM 100 min/1000 → WO 800 gets 80 min).
A fixed_time operation keeps the BOM time. A batch-size operation: BOM time is per batch: time ÷ batch_size × WO qty
(VERIFIED S10: 50 min per 250 → 200 min for 1000).
**BUG-6 (VERIFIED S10):** because `qty` is reassigned inside the loop, every operation listed **after** a batch-size operation
is also divided by the batch size instead of the BOM quantity: Die Cutting 60 min/1000 became 60/250×1000 = **240 min**.
Sub-assembly operations (multi-level) are placed before the top BOM's operations.

### Algorithm B — `create_job_card()` on submit (work_order.py:1238)
```
ms = Manufacturing Settings
enable_capacity_planning = not ms.disable_capacity_planning
plan_days = ms.capacity_planning_for_days or 30
for idx, row in enumerate(operations):                 # in idx order
    qty = WO.qty
    while qty > 0:
        qty = split_qty_based_on_batch_size(self, row, qty)       # Algorithm C
        if row.job_card_qty > 0:
            prepare_data_for_job_card(row, idx, plan_days, enable_capacity_planning)
planned_end_date = operations[-1].planned_end_time  (if operations)   → db_set("planned_end_date")
```

#### prepare_data_for_job_card (work_order.py:1255)
```
set_operation_start_end_time(row, idx)                                   # Algorithm E (arithmetic)
jc = create_job_card(self, row, auto_create=True, enable_capacity_planning)   # Algorithm D (+F scheduling)
if enable_capacity_planning and jc:
    row.planned_start_time = jc.scheduled_time_logs[-1].from_time        # LAST slot only
    row.planned_end_time   = jc.scheduled_time_logs[-1].to_time
    if date_diff(row.planned_end_time, WO.planned_start_date) > plan_days:   # whole days, date part only
        frappe.message_log.pop()                                         # drop the "Job card … created" alert
        throw CapacityError "Unable to find the time slot in the next {plan_days} days for the operation {op}.
              Please increase the 'Capacity Planning For (Days)' in the {link Manufacturing Settings}."
    row.db_update()
```
- Disabled capacity planning: the arithmetic times of Algorithm E stay in memory only; `row.db_update()` is not called, so
  **operation planned_start_time/planned_end_time are saved as NULL and batch_size stays 1**, the job cards get no scheduled
  slots and no expected dates, and planned_end_date = arithmetic end of the last row ignoring hours and holidays.
  VERIFIED S4: 600-min print + 60-min die cut from Mon 09:00 → planned_end_date **2027-01-04 20:10** (09:00+600+10+60),
  ops NULL; a second identical WO got the same times (no capacity check at all).
- CapacityError check uses calendar-day difference: VERIFIED S6 (plan_days 1, print ends 01-06 → diff 2 > 1 → error, exact
  text above), S6c (plan_days 2, diff 2 → allowed), S6b (plan_days 0 → treated as 30; 15000-min job → "…in the next 30 days…").
  The job card was already inserted when the error is raised; the request's rollback removes it.

### Algorithm C — `split_qty_based_on_batch_size(wo, row, qty)` (work_order.py:2954)
```
if not Operation(row.operation).create_job_card_based_on_batch_size:
    row.batch_size = row.qty (dialog) or WO.qty
row.job_card_qty = row.batch_size
if row.batch_size and qty >= row.batch_size: qty -= row.batch_size
elif qty > 0: row.job_card_qty = qty; qty = 0
row.serial_no = next unused serial nos of this WO (has_serial_no only), job_card_qty of them
return qty
```
→ one job card per operation normally; for a batch-size operation one job card per batch, the last one for the remainder
(1000 / 250 → 4 × 250, VERIFIED S10; dialog 600 / 250 → 250, 250, 100, VERIFIED S11b).

### Algorithm D — module `create_job_card(work_order, row, enable_capacity_planning=False, auto_create=False)` (work_order.py:3020)
```
qty = row.job_card_qty or WO.qty
jc = new Job Card {work_order, workstation_type, operation, workstation, operation_row_id=row.idx, posting_date=today,
    for_quantity=qty, operation_id=row.name, bom_no=WO.bom_no, project, company, sequence_id, hour_rate, serial_no,
    time_required = row.time_in_mins / WO.qty × qty,
    source_warehouse = row.source_warehouse or WO.source_warehouse,
    target_warehouse = row.fg_warehouse or WO.fg_warehouse,
    wip_warehouse = (WO.wip or row.wip) if (not skip_transfer or from_wip_warehouse) else (WO.source or row.source),
    skip_material_transfer, backflush_from_wip_warehouse, finished_good, semi_fg_bom=row.bom_no, is_subcontracted}
if track_semi_finished_goods or (transfer_material_against == "Job Card" and not skip_transfer): jc.get_required_items()
if track_semi_finished_goods: jc.set_secondary_items()
if auto_create:
    jc.flags.ignore_mandatory = True
    if enable_capacity_planning: jc.schedule_time_logs(row)             # Algorithm F
    jc.insert(); msgprint alert "Job card {link} created"
if enable_capacity_planning: jc.db_set("status", "Open")
return jc
```
Job Card `before_save.set_expected_and_actual_time` then sets expected_start_date = min(slot from), expected_end_date =
max(slot to) and **time_required = Σ slot minutes** (job_card.py:928) — so on the submit path time_required is replaced by the
scheduled minutes.

`make_job_card(work_order, operations, parent_bom)` (the **Create Job Card** button, work_order.py:2893):
```
for row in operations (dialog rows):
    row.update(idx, workstation, workstation_type, source/fg/wip warehouse, finished_good, bom_no or parent_bom, is_subcontracted)
    validate_operation_data(row):  qty ≤ 0 → "Quantity to Manufacture can not be zero for the operation {op}"
                                   qty > pending_qty → "For operation {op}: Quantity ({qty}) can not be greater than pending quantity({pending})"
    qty = row.qty; while qty > 0: qty = split_qty_based_on_batch_size(...); create_job_card(WO, row, auto_create=True)
```
No capacity planning on this path: job cards get **no scheduled slots, no expected dates**, status Open, time_required =
time_in_mins/WO qty × card qty. VERIFIED S11/S11b (messages exact as above; batch op 600 → cards 250/250/100 with 50/50/20 min).

### Algorithm E — `set_operation_start_end_time(row, idx)` (work_order.py:1281) — the sequence / parallel rule
```
if idx == 0: row.planned_start_time = WO.planned_start_date
elif operations[idx-1].sequence_id:
    if operations[idx-1].sequence_id == row.sequence_id:            # parallel with the previous row
        row.planned_start_time = operations[idx-1].planned_start_time
    else:
        prev_group = rows whose sequence_id == operations[idx-1].sequence_id, sorted by planned_end_time
        row.planned_start_time = prev_group[-1].planned_end_time + mins_between_operations
else:
    row.planned_start_time = operations[idx-1].planned_end_time + mins_between_operations
row.planned_end_time = row.planned_start_time + row.time_in_mins minutes
if planned_start_time == planned_end_time: throw "Capacity Planning Error, planned start time can not be same as end time"
```
`mins_between_operations` = `get_mins_between_operations()` (manufacturing_settings.py:49) =
`relativedelta(minutes = cint(setting) or 10)`. Previous rows' times used here are the values already replaced by
Algorithm B (last slot), so the chain follows the **last slot** of the previous operation.
VERIFIED: S1 (setting 0 → 10-min gaps: 09:00–10:40, 10:50–11:50, 12:00–13:20); S5 (30 → 09:00–10:40, 11:10–12:10, 12:40–14:00);
S5b (−5 is accepted and gives a −5-minute gap: no validation, BUG-17).
Parallel ops VERIFIED S3a: sequence 1,2,2,3 → Lamination and Die Cutting both start 10:50 (after printing 10:40 + 10);
Pasting (seq 3) starts at the **latest** end of the sequence-2 group (Lamination 12:50) + 10 = 13:00. Same result when the
shorter op is listed first (S3a2). For each batch job card of one operation, `set_operation_start_end_time` is re-run with
the same idx, so every batch starts from the same arithmetic start and is pushed by the overlap check (S10).

### Algorithm F — Job Card `schedule_time_logs(row)` (job_card.py:546) — real slot finding
```
row.remaining_time_in_mins = row.time_in_mins                      # (!) full operation time, even for a batch card
while row.remaining_time_in_mins > 0:
    args = {from_time: row.planned_start_time, to_time: row.planned_end_time, remaining_time_in_mins}
    validate_overlap_for_workstation(args, row)
    check_workstation_time(row)
```
**validate_overlap_for_workstation(args, row)** (job_card.py:560), recursive:
```
data = get_overlap_for(args)
if no jc.workstation: jc.workstation = first workstation of jc.workstation_type (by creation)
if not data: row.planned_start_time = args.from_time; return
args.planned_start_time = data.planned_start_time if data has it (workstation-type free slot)
                          else data.to_time + mins_between_operations
args.from_time = args.planned_start_time; args.to_time = from + remaining minutes
validate_overlap_for_workstation(args, row)        # repeat until no overlap
```
**get_overlap_for(args)** (job_card.py:366):
```
time_logs = get_time_logs(args,"Job Card Time Log") + get_time_logs(args,"Job Card Scheduled Time")
if none: return {}
sort by to_time
capacity = Workstation.production_capacity or 1
if employee given and employee has open job cards → throw "Employee {0} is currently working on another workstation. Please assign another employee."
if not has_overlap(capacity, time_logs): return {}
if no workstation but workstation_type: return first free workstation of the type for a busy slot
return time_logs[0]       # earliest-ending clashing row
```
**get_time_logs(args, doctype)** (job_card.py:438): rows of other job cards whose interval overlaps (from < A.from < to, or
from < A.to < to, or inside A) on the **same workstation** (and same workstation_type if set); for **Time Log** any job card
with docstatus < 2; for **Scheduled Time** only job cards with `docstatus = 0 AND total_time_in_mins = 0` (draft cards with no
actual time yet). Note: the Work Order's status is not looked at.
**has_overlap(capacity, logs)** (job_card.py:402): capacity 1 → any clash = overlap. Else greedy lanes: sort by from_time,
put each log in the first lane whose last to_time ≤ its from_time, else open a new lane; overlap when lanes ≥ capacity.
VERIFIED S4c (Paster capacity 2): WO A and B both 09:00–10:20, WO C pushed to 10:30–11:50. VERIFIED S4b (capacity 1): WO-B
printing pushed to 10:50 (WO-A 09:00–10:40 + 10), WO-B die cutting 12:20.

**check_workstation_time(row)** (job_card.py:585):
```
ws = Workstation(jc.workstation)
if ws has no working_hours or Manufacturing Settings.allow_overtime:
    if planned_end_time <= planned_start_time: planned_end_time = start + time_in_mins; remaining = 0
    else: remaining -= (planned_end_time − planned_start_time) minutes
    update_time_logs(row); return                                   # no holiday check either
start_date = date(planned_start_time); start_time = time(planned_start_time)
new_date = ws.validate_workstation_holiday(start_date)              # skips holidays unless allow_production_on_holidays
if new_date != start_date: planned_start_time = new_date + start_time (same clock time); start_date = new_date
for i, slot in enumerate(ws.working_hours):                         # in table order
    s = start_date+slot.start_time; e = start_date+slot.end_time
    if s <= planned_start_time <= e:
        mins = e − planned_start_time
        if mins > remaining: planned_end_time = planned_start_time + remaining; remaining = 0
        else: planned_end_time = planned_start_time + mins; remaining -= mins
        update_time_logs(row)                                       # append Job Card Scheduled Time row
        if not last slot and remaining > 0: planned_start_time = start_date + next slot.start_time
if remaining > 0: start_date += 1 day; planned_start_time = start_date + working_hours[0].start_time
```
`validate_workstation_holiday(date)` (workstation.py:204): if no holiday list or allow_production_on_holidays → date
unchanged; else while date is in the holiday list → date + 1.
`update_time_logs(row)` (job_card.py:732): append scheduled row {from_time, to_time, completed_qty 0, time_in_mins = to − from}.

VERIFIED behaviours of F:
- **Multi-day (S2a):** 600-min print from Mon 09:00, hours 09–13/14–18, Tue holiday → slots Mon 09:00–13:00 (240),
  Mon 14:00–18:00 (240), **Wed** 09:00–11:00 (120). Job card expected 01-04 09:00 → 01-06 11:00. Die cutting 01-06 11:10–12:10.
  planned_end_date 2027-01-06 12:10.
- **allow_production_on_holidays = 1 (S2b):** third slot on Tue 01-05 09:00–11:00; planned_end_date 01-05 12:10.
- **allow_overtime = 1 (S2c):** one slot Mon 09:00–19:00 (600) ignoring breaks and end of shift; planned_end_date 01-04 20:10.
  With a start on Sunday (S2i) the slot stays on the holiday (10:00–11:40) — overtime also switches off the holiday check.
- **Start on a holiday (S2g):** Sun 10:00 → Mon **10:00** (clock time kept, not shift start).
- **Workstation without working hours (S2h):** scheduled straight from the previous op's end (10:20–11:20 on Wed) with no
  shift limits; holidays not checked for it.
- **Start before the shift (S2d) — BUG-3:** start Mon 07:00 → no slot contains 07:00 → whole Monday skipped (and Tue holiday)
  → printing Wed 09:00–10:40. Expected Mon 09:00.
- **Start inside a break (S2e) — BUG-3:** start Mon 13:30 → rest of Monday skipped → Wed 09:00. Expected Mon 14:00.
- **Start exactly at a slot end (S2f) — BUG-4:** start Mon 13:00 → a **0-minute slot** 13:00–13:00 is saved, then 14:00–15:40;
  job card expected_start_date shows 13:00.

### 6.7 Finding F1 — "Work Order Operation planned_start_time = the LAST scheduled slot only": **CONFIRMED (VERIFIED)**
Code: work_order.py:1263–1264 copy `scheduled_time_logs[-1].from_time/to_time`.
Evidence: S2a — Printing row planned_start_time **2027-01-06 09:00**, planned_end_time 01-06 11:00, while its job card's slots
start **2027-01-04 09:00** (expected_start_date 01-04 09:00). S10 — batch operation (4 cards from Mon 09:00 to Wed 12:20): row
shows 01-06 09:00–12:20 = only the last slot of the last batch card. S3e/BUG-2 — this wrong start is then copied to a parallel
operation. The job card's expected_start_date/expected_end_date are the correct full span.
Consequence for the rebuild: store the true first start (min of all slots of all cards of the operation) and the last end.

### 6.8 Cancel / Stop / Close and the job cards' scheduled times — VERIFIED S7, S8, S8b, S8c
| Action on WO | Job cards | Scheduled slots | Still block other WOs? |
|---|---|---|---|
| Stop | untouched (draft, Open) | kept | **yes** — WO-B created while WO-A Stopped was pushed after WO-A (printing 10:50) |
| Re-open | untouched | kept | yes |
| Close | untouched (draft, Open) | kept | **yes** — WO-B after WO-A Closed still pushed to 10:50 |
| Cancel | untouched (draft, Open); submitted cards block the cancel | kept | **yes** — WO-B after WO-A Cancelled still pushed to 10:50 |

Other effects: a draft job card of a **Stopped or Closed** WO cannot be saved ("You can't make any changes to Job Card since
Work Order is closed." — job_card.py:1516, status in Closed/Stopped); it **can** be deleted. A draft job card of a **Cancelled**
WO cannot be saved ("Cannot link cancelled document: Work Order: …"). So the orphaned draft cards keep reserving machine time
until someone deletes them — **BUG-8**. The close guard only looks at *submitted* job cards in "Work In Progress"; a draft job
card with running time logs (status Work In Progress) does **not** stop Close — **BUG-9** (S8b: close returned without error).
Editing planned_start_date after submit (allow_on_submit) does not reschedule anything and skips the end ≥ start check
(S17: start 01-12, planned_end_date still 01-04 11:50) — **BUG-12**.

---

## 7. Manufacturing Settings (`manufacturing/doctype/manufacturing_settings`)

Single doctype; permission **Manufacturing Manager** (create, read, write, share). Field table: §2 ("Manufacturing Settings —
fields"). Layout: Tab **BOM and Production** (sections Raw Materials Consumption, BOM, Overproduction for Sales and Work
Order, Extra Material Transfer) and Tab **Job Card and Capacity Planning** (job card fields, section Capacity Planning,
section Other Settings).
Server: `before_save → reset_values`: if backflush_raw_materials_based_on ≠ "BOM", validate_components_quantities_per_bom = 0.
`get_mins_between_operations()` → `relativedelta(minutes=cint(value) or 10)`. Whitelisted `is_material_consumption_enabled()`
(cached on frappe.local). JS: empty form handler + a 3-step tour (material_consumption "Allow Multiple Material Consumption",
backflush_raw_materials_based_on "Backflush Raw Materials", update_bom_costs_automatically "Update BOM Cost Automatically").

**Default warehouses are not in Manufacturing Settings in v16**: they are Company fields `default_wip_warehouse`
("Default Work In Progress Warehouse"), `default_fg_warehouse` ("Default Finished Goods Warehouse"), `default_scrap_warehouse`
("Default Scrap Warehouse") in Company ▸ Stock and Manufacturing ▸ Manufacturing. Read by WorkOrder.set_default_warehouse
(work_order.py:611/614), `get_default_warehouse` (2844), Job Card.set_wip_warehouse (job_card.py:1319), Material Request
(material_request.py:1087). On this site all three are empty (S9: SO-made WO had wip None).

### 7.1 Every setting and every place it is read

| Setting (default) | Read at | Effect |
|---|---|---|
| material_consumption (0) "Allow Continuous Material Consumption" | work_order.py:167 (onload) → JS "Material Consumption" button; stock_entry.py:452 `validate_raw_materials_exists` (skip check); :1650 `is_rm_cost_from_consumption_entries`; :1760 `get_secondary_items_cost_basis`; :1790 `get_basic_rate_for_manufactured_item`; :3129 `get_items` (Manufacture with BOM backflush → unconsumed raw materials only); stock_entry.js:673 via `is_material_consumption_enabled` | allows "Material Consumption for Manufacture" entries before finishing |
| get_rm_cost_from_consumption_entry (0) dep material_consumption | stock_entry.py:1650/1760/1791/1801 | FG rate from consumption entries |
| backflush_raw_materials_based_on ("BOM" / "Material Transferred for Manufacture") | work_order.py:168 (onload; BOM.backflush_based_on overrides via bom.py:2130 `get_backflush_based_on`); work_order.js:211 (Create ▸ BOM button), :1236 consumption max; stock_entry.py:1377 `_validate_no_excess_transfer`, :2007, :3086 `get_items`; stock_entry_type.py:117 `add_raw_materials` | which raw materials a Manufacture entry consumes |
| validate_components_quantities_per_bom (0) dep backflush = BOM | work_order.py:2410 `add_additional_items`; stock_entry.py:1344 `validate_component_and_quantities` | Manufacture entry must match BOM components/qty |
| update_bom_costs_automatically (0) | bom_update_tool.py:51 scheduler `auto_update_latest_price_in_all_boms` | cost only |
| allow_editing_of_items_and_quantities_in_work_order (0) | work_order.py:166 (onload → grid editable), :298 validate (skip re-fetch of required qty) | editable required items |
| overproduction_percentage_for_sales_order (0) | work_order.py:690 `validate_work_order_against_so`; sales_order.py:2106 `get_work_order_items` (pending qty for "Work Order" from SO) | VERIFIED S9 |
| overproduction_percentage_for_work_order (0) | work_order.py:169 (onload → Finish button/prompt max), :827 `update_work_order_qty` (cap for produced and transferred), :1598 `update_operation_status`; job_card.py:249 `validate_job_card_qty`; work_order_quantities.py:29 (production plan); stock_entry.py:1222 `check_if_operations_completed`, :2273 `validate_finished_goods` ("For quantity {0} should not be greater than allowed quantity {1}"), :3970 `get_pending_raw_materials` | VERIFIED S15b: 10% → 880 of 800 transferred and produced, status Completed |
| transfer_extra_materials_percentage (0) "Transfer Extra Raw Materials to WIP (%)" | work_order.py:170 (onload → "Additional Material Transfer" button), :847 (used as allowance for transfers when the WO % is 0), :887 `validate_additional_transferred_qty` ("Additional Transferred Qty {0} cannot be greater than {1}. To fix this, increase the percentage value of the field 'Transfer Extra Raw Materials to WIP' in Manufacturing Settings."); stock_entry.py:3973, :4033 | extra RM transfer |
| add_corrective_operation_cost_in_finished_good_valuation (0) | job_card.py:972 `update_work_order` (corrective job card updates WO only if on); bom.py:1918 `add_operations_cost` | cost only |
| enforce_time_logs (0) | job_card.py:902 `validate_time_logs_present` | job card submit needs from/to times |
| job_card_excess_transfer (0) "Allow Excess Material Transfer" | job_card.py:152 (onload), :1193 `_validate_over_transfer`; job_card.js:214; workstation.py:282 `get_job_cards`; stock_entry.py:688 `validate_job_card_item` | transfer beyond job-card requirement |
| **disable_capacity_planning** (0) | work_order.py:1241 only | 1 → no slot finding, no scheduled slots, op planned times NULL, planned_end_date arithmetic (VERIFIED S4) |
| **allow_overtime** (0) dep !disable | job_card.py:588 `check_workstation_time`; workstation.py:423 `check_if_within_operating_hours` (dead code — only tests call it) | 1 → ignore working hours **and holidays**, one continuous slot (VERIFIED S2c, S2i) |
| **allow_production_on_holidays** (0) dep !disable, in_list_view | workstation.py:207 `validate_workstation_holiday`; workstation.py:420 (dead code) | 1 → holidays not skipped (VERIFIED S2b) |
| **capacity_planning_for_days** (30) dep !disable, "Plan operations X days in advance" | work_order.py:1242 (`or 30`) | CapacityError when an op's last slot ends more than X calendar days after planned_start_date (VERIFIED S6, S6b, S6c) |
| **mins_between_operations** (blank) dep !disable, "Default: 10 mins" | manufacturing_settings.py:51 `get_mins_between_operations` ← work_order.py:1297/1301 (gap between operations), job_card.py:578 (gap after a clashing job card) | 0/blank → **10** (VERIFIED S1), 30 → 30 (S5), negative accepted (S5b) |
| set_op_cost_and_secondary_items_from_sub_assemblies (0) | stock_entry.py:3596 `get_secondary_items`, :4616 `get_remaining_operating_cost` | multi-level BOM costs/secondary items |
| make_serial_no_batch_from_work_order (0) | work_order.py:1123 `create_serial_no_batch_no`; stock_entry.py:364, :3496, :4360 | create FG batches/serials at WO submit |

Unused code worth knowing: `WorkOrder.get_holidays()` (work_order.py:1574) is never called; `check_if_within_operating_hours`
/ `is_within_operating_hours` / `check_workstation_for_holiday` (workstation.py:418–470, messages "Operation {0} longer than any
available working hours in workstation {1}, break down the operation into multiple operations" and "Workstation is closed on
the following dates as per Holiday List: {0}") are only used by tests.

---

## 8. Reports

### 8.1 Work Order Summary (Script Report, ref Work Order; roles Manufacturing User, Stock User, Manufacturing Manager) — VERIFIED S15e
**Filters**
| Filter | Type | Default | Notes |
|---|---|---|---|
| Company | Link Company, reqd | user default | |
| Based On | Select: Creation Date / Planned Date / Actual Date | Creation Date | |
| From Posting Date / To Posting Date | Date, reqd | today − 3 months / today | |
| Status | Select: "", Not Started, In Process, Completed, Stopped, Closed | | |
| Sales Orders | MultiSelectList Sales Order | | `in` |
| Production Item | MultiSelectList Item | | `in` |
| Age | Int | 0 | keep rows with age ≥ this |
| Charts Based On | Select: Status / Age / Quantity | Status | |

**Rows**: Work Orders with docstatus < 2 (drafts included), filters company/status/SO/item; date filter: Creation Date →
`creation between from and to`; Planned Date → `planned_start_date ≥ from AND planned_end_date ≤ to` (a WO with no planned end
is excluded); Actual Date → `actual_start_date ≥ from AND actual_end_date ≤ to`. Order by planned_start_date asc.
Age = 0 if Completed, else `today − (actual_start_date or planned_start_date)` in days (can be negative for future starts).
**Columns**: Id (Link WO, 100); Status (only if no Status filter); Production Item; Produce Qty (qty); Produced Qty;
Sales Order; Created On (creation, Date); Planned Start Date (Date); Planned End Date (Date); then, unless Status = Not Started:
Actual Start Date, Actual End Date, Age; then only if Status = Completed: Lead Time (in mins).
VERIFIED column sets: no status → 12 columns as listed; Completed → no Status column + Lead Time; Not Started → stops after
Planned End Date. Observed age 122 for a Not Started WO planned 2026-08-01.
**Charts**: Status → donut of counts for every status option (Draft … Cancelled); Age → donut buckets 0-30, 30-60, 60-90,
90 Above — **BUG-13: age 0 falls in "90 Above"** (condition `age > 0 and ≤ 30`; observed ages 122, 0, 0 → [0,0,0,3]);
Quantity → stacked bar per month between from/to: Pending = Σ(qty − produced) and Completed = Σ produced of rows whose
planned_start_date falls in the month (observed Nov 2026: pending 20, completed 980).

### 8.2 Work Order Stock Report (Script Report; roles Manufacturing User, Stock User) — VERIFIED S15e
Filter: Warehouse (Link). Rows: every submitted WO with status ≠ Completed (all companies — no company filter), ordered by
name; one row per required item (Work Order Item). For the row: join BOM Item of the WO's BOM for that item with Bin at
`IFNULL(item.source_warehouse, filter warehouse)` (so the Warehouse filter is used **only** for items without a source
warehouse); build_qty = bin.actual_qty × BOM.quantity / bom_item.stock_qty. instock = 1 if build_qty ≥ qty − produced_qty;
buildable_qty = min(WO qty, build_qty); "Build All?" = Y when the item is in stock.
Columns: Work Order, BOM, Description (BOM description), Item Code, Source Warehouse, Qty to Build (WO qty), Status,
"# Req'd Items", "# In Stock", Buildable Qty, Build All?. Because rows are per item, **# Req'd Items is always 1** (observed) —
BUG-19 (the columns were meant per WO).

### 8.3 Production Analytics (Script Report; roles Manufacturing User, Stock User; add_total_row) — VERIFIED S15e
Filters: Company (reqd, default user company), From Date / To Date (reqd, default current fiscal year), Range (Weekly /
Monthly / Quarterly / Yearly, default Monthly, reqd). Columns: Status + one Int column per period (label e.g. "Nov 2026",
fieldname "nov_2026"). Rows (fixed): Not Started, Overdue, Pending, Completed, Closed, Stopped.
Counting: submitted WOs of the company with creation in range **or** actual_end_date in range. Completed → counted in the
period of actual_end_date (skipped if blank). Others by creation period: Not Started / Closed / Stopped → their row; any other
status (In Process, Stock Reserved…) → Overdue if planned_end_date < today else Pending. Line chart of the same data.

### 8.4 Downtime Analysis (Script Report, ref **Downtime Entry**; roles System Manager, Manufacturing User, Manufacturing Manager; add_total_row) — VERIFIED S19
Not linked from the Work Order (no work_order field on Downtime Entry); it is in the Manufacturing workspace.
Filters: From Date (Datetime, reqd, now − 1 month), To Date (Datetime, reqd, now), Machine (Link Workstation).
Rows: Downtime Entry with from_time ≥ From and to_time ≤ To [and workstation]. Columns: ID, Machine, Operator (Employee),
From Time, To Time, Downtime (In Hours) = stored minutes / 60, Stop Reason, Remarks. Bar chart: hours per machine.
Observed: entry 10:00–11:30 stored 90 min → row 1.5 h, chart {SPEC-B Printer: 1.5}. (Downtime Entry.operator is mandatory.)

### 8.5 Work Order Consumed Materials (Script Report; roles Manufacturing User, Stock User) — VERIFIED S15e
Filters: Company (reqd), From Date (reqd, today − 1 month), To Date (reqd, today), Work Order (Link, only In Process /
Completed / Stopped), Production Item (Link, hidden when a Work Order is chosen), Status (In Process / Completed / Stopped),
Excess Materials Consumed (Check).
Rows: Work Order Item rows of submitted WOs with status in (In Process, Completed, Stopped), creation between from/to, plus
filters. extra_consumed_qty = consumed − required when consumed > required; for an additional item = consumed.
With the check on, only rows with extra_consumed_qty > 0. Returned Qty = Σ qty of return stock entries (is_return) of that
WO and item. WO columns shown only on the first row of each WO. Raw material name shown red when extra consumed > 0.
Columns: Id, Status, Production Item, Qty to Produce, Produced Qty, Raw Material Item, Item Name, Required Qty,
Transferred Qty, Consumed Qty, Extra Consumed Qty, Returned Qty.

### 8.6 Other Work Order reports (Query Reports, CODE-ONLY)
- **Open Work Orders**: submitted, produced < qty, and no Stock Entry at all. Columns Work Order, Date (creation), Item,
  To Produce, Produced, Company.
- **Work Orders in Progress**: submitted, status ≠ Stopped, produced < qty, at least one Stock Entry. Same columns.
- **Completed Work Orders**: submitted, produced ≥ qty. Same columns.
- **Issued Items Against Work Order**: stock entry rows against WOs (Work Order, Issue Date, Item Code, Description, Qty,
  UOM, Amount, Serial No, Source/Target Warehouse, Finished Goods, Stock Entry…).

---

## 9. Every message (exact text; {n} = placeholder). V = seen when running

| # | Where | Type | Text |
|---|---|---|---|
| 1 | validate_production_item | error ItemHasVariantError | Work Order cannot be raised against a Item Template |
| 2 | validate_qty | error | Quantity to Manufacture must be greater than 0. |
| 3 | validate_qty | error | Qty To Manufacture ({0}) cannot be a fraction for the UOM {2}. To allow this, disable '{1}' in the UOM {2}. |
| 4 | validate_qty (SCIO) | orange alert | Warning: Quantity exceeds maximum producible quantity based on quantity of raw materials received through the Subcontracting Inward Order {0}. |
| 5 | validate_dates | error V | Planned End Date cannot be before Planned Start Date |
| 6 | validate_dates | error | Actual End Date cannot be before Actual Start Date |
| 7 | validate_fg_warehouse_for_reservation | error, title "Target Warehouse Reservation Error" | Warehouse {0} is not allowed for Sales Order {1}, it should be {2} |
| 8 | validate_operations_sequence | error V | Row #1: Sequence ID must be 1 for Operation {0}. |
| 9 | validate_operations_sequence | error V | Row #{0}: Sequence ID must be {1} or {2} for Operation {3}. |
| 10 | validate_workstation_type | error V | Row {0}: Workstation or Workstation Type is mandatory for an operation {1} |
| 11 | validate_sales_order | error | Sales Order {0} is not valid |
| 12 | validate_work_order_against_so | error OverProductionError V | Cannot produce more Item {0} than Sales Order quantity {1} {2} |
| 13 | validate_transfer_against | error, title "Missing value" | Setting {0} is required |
| 14 | validate_operations | error V | Operation Time must be greater than 0 for Operation {0} |
| 15 | validate_uom_is_integer | error V | Row {0}: Quantity ({1}) cannot be a fraction. To allow this, disable 'Must be Whole Number' in UOM {2}. |
| 16 | validate_warehouse (on_submit) | error | Work-in-Progress Warehouse is required before Submit |
| 17 | validate_warehouse (on_submit) | error | Target Warehouse is required before Submit |
| 18 | create_job_card | green alert V | Job card {link} created |
| 19 | prepare_data_for_job_card | error CapacityError V | Unable to find the time slot in the next {0} days for the operation {1}. Please increase the 'Capacity Planning For (Days)' in the {2}. ({2} = link "Manufacturing Settings") |
| 20 | set_operation_start_end_time | error | Capacity Planning Error, planned start time can not be same as end time |
| 21 | validate_cancel | error V | Stopped Work Order cannot be cancelled, Unstop it first to cancel |
| 22 | validate_cancel | error V | Cannot cancel because submitted Stock Entry {0} exists |
| 23 | (frappe) cancel with submitted job card | error LinkExistsError V | Cannot delete or cancel because Work Order {0} is linked with Job Card {1} |
| 24 | stop_unstop | error V | Closed Work Order can not be stopped or Re-opened |
| 25 | stop_unstop / close_work_order | msgprint V | Work Order has been {0} (Stopped / Resumed / Closed) |
| 26 | close_work_order | error | Can not close Work Order. Since {0} Job Cards are in Work In Progress state. |
| 27 | update_work_order_qty | error StockOverProductionError V | {0} ({1}) cannot be greater than planned quantity ({2}) in Work Order {3} — {0} = "Manufactured Qty (including Process Loss)" or the field label, e.g. "Material Transferred for Manufacturing (1100.0) cannot be greater than planned quantity (1000.0) in Work Order MFG-WO-2026-00210" |
| 28 | validate_additional_transferred_qty | error | Additional Transferred Qty {0} cannot be greater than {1}. To fix this, increase the percentage value of the field 'Transfer Extra Raw Materials to WIP' in Manufacturing Settings. |
| 29 | update_disassembled_qty | error | Cannot disassemble more than produced quantity. |
| 30 | update_operation_status | error | Completed Qty cannot be greater than 'Qty to Manufacture' |
| 31 | validate_reserved_qty | error | Consumed Qty cannot be greater than Reserved Qty for item {0} (BUG-16: {0} receives consumed qty, not the item) |
| 32 | create_batch_for_finished_good | orange alert | Batch not created for item {} since it does not have a batch series. |
| 33 | reserve_stock_for_work_order | alert | Stock Reservation Entries Created |
| 34 | make_work_order | error PermissionError | Not permitted |
| 35 | get_item_details | msg / alert | Default BOM for {0} not found ; Default BOM not found for Item {0} and Project {1} |
| 36 | validate_operation_data (Create Job Card) | error V | Quantity to Manufacture can not be zero for the operation {0} |
| 37 | validate_operation_data | error V | For operation {0}: Quantity ({1}) can not be greater than pending quantity({2}) |
| 38 | Job Card validate_work_order | error V | You can't make any changes to Job Card since Work Order is closed. (also when Stopped) |
| 39 | Job Card get_overlap_for | error | Employee {0} is currently working on another workstation. Please assign another employee. |
| 40 | Stock Entry check_if_operations_completed | error V | Row #{0}: Operation {1} is not completed for {2} qty of finished goods in Work Order {3}. Please update operation status via Job Card {4}. |
| 41 | Stock Entry validate_finished_goods | error | For quantity {0} should not be greater than allowed quantity {1} |
| 42 | Stock Entry (process loss) | error V | Since there is a process loss of {0} units for the finished good {1}, you should reduce the quantity by {0} units for the finished good {1} in the Items Table. |
| 43 | JS intro | intro | Submit this Work Order for further processing. |
| 44 | JS Close confirm | confirm | Once the Work Order is Closed. It can't be resumed. |
| 45 | JS freeze | freeze | Updating Work Order status |
| 46 | JS Create Job Card | msg | Please select atleast one operation to create Job Card |
| 47 | JS qty prompt | msg | Quantity must not be more than {0} |
| 48 | JS qty prompt | msg | Qty for Manufacture must be greater than the process loss of {0} to produce a finished good. |
| 49 | JS disassemble | msg | Disassemble Qty cannot be less than or equal to <b>0</b>. |
| 50 | JS bom_no query | msg | Please enter Production Item first |
| 51 | JS required item warehouse | error | Please set the Item Code first |
| 52 | JS progress | bar titles | {0} items produced / {0} items in progress / {0} items returned / {0} items to return / {0} items lost during process. / {0} items disassembled / {0} Operations: {1} |

---

## 10. Scenarios run (all on test.localhost, each rolled back)

| ID | Scenario | Result |
|---|---|---|
| S1 | 3 sequential ops, mins_between 0 | 09:00–10:40, 10:50–11:50, 12:00–13:20; planned_end 13:20; 3 draft job cards Open; batch_size saved 1000; draft WO has no op times and no planned_end_date |
| S2a | 600-min op over a holiday | slots Mon 09–13, 14–18, Wed 09–11; op row shows only Wed 09–11 (F1 confirmed) |
| S2b | allow_production_on_holidays=1 | third slot on the holiday Tue |
| S2c | allow_overtime=1 | single slot 09:00–19:00 |
| S2d / S2e | start 07:00 / 13:30 | whole day skipped to Wed 09:00 (BUG-3) |
| S2f | start at 13:00 slot end | 0-minute slot row (BUG-4) |
| S2g | start Sunday 10:00 | moved to Monday 10:00 |
| S2h | workstation without hours | no shift limits |
| S2i | overtime + start on holiday | stays on holiday |
| S3a/S3a2 | parallel seq 1,2,2,3 | both seq-2 ops start 10:50; seq 3 after the longest seq-2 (13:00) |
| S3b/c/d | bad sequence IDs | exact errors §5.3.2 |
| S3e | parallel op after a multi-day parallel op | starts at the other op's last slot (Wed) though its machine is free Mon (BUG-2) |
| S3f | last row is the shorter parallel op | planned_end_date 11:50 though Lamination ends 12:50 (BUG-22) |
| S4 | disable_capacity_planning=1 | op times NULL, no slots, planned_end arithmetic 20:10, no clash check between 2 WOs |
| S4b | 2 WOs, capacity 1 | second WO pushed after first + 10 min |
| S4c | 3 WOs, capacity 2 | two parallel, third after + 10 |
| S5 / S5b | mins_between 30 / −5 | 30-min gaps / −5 accepted (BUG-17) |
| S6 / S6b / S6c | capacity days 1 / 0 / 2 | CapacityError / treated as 30 / boundary allowed |
| S7 | stop, re-open, close | job cards and slots untouched; slots still block; JC edits blocked; Closed WO can be cancelled |
| S8 / S8b / S8c | cancel; close guard; cancel w/ submitted JC | slots still block after cancel (BUG-8); draft WIP JC doesn't block close (BUG-9); LinkExistsError |
| S9 | Sales Order | expected_delivery_date filled from SO item; overproduction % for SO rules |
| S10 / S10b | batch-size op 250 × 4 | 4 cards × 250, each scheduled for full 200 min (BUG-5); next op 240 min instead of 60 (BUG-6) |
| S11 / S11b | Create Job Card dialog | validation messages; no scheduling on this path; batch split 250/250/100 with 50/50/20 min |
| S12–S14 | missing workstation, time 0, end < start | exact errors |
| S15–S15e | no-operation WO stock flow | statuses, quantities, process loss, return components, pick list, MR, lead_time not saved (BUG-11) |
| S16 / S17 / S18 / S20 | calendar drag, edit after submit, manual planned end, gantt drag | no rescheduling (BUG-12); planned end overwritten on submit; gantt writes midnight, end<start accepted |
| S19 | Downtime Analysis | minutes ÷ 60 |
| Reports | WO Summary, WO Stock, Production Analytics, Consumed Materials | as §8; BUG-13, BUG-19 |

---

## 11. ERPNext bugs found (do not copy)

| # | Bug | Evidence |
|---|---|---|
| BUG-1 / F1 | Operation planned_start_time/end_time = last scheduled slot of the last job card, not the real start | VERIFIED S2a, S10 |
| BUG-2 | A parallel (same sequence) op copies the previous row's planned_start_time, i.e. its last slot → starts days late | VERIFIED S3e |
| BUG-3 | Planned start before the first shift or inside a break skips the whole rest of the day | VERIFIED S2d, S2e |
| BUG-4 | Start exactly at a slot end saves a 0-minute scheduled slot | VERIFIED S2f |
| BUG-5 | Batch-size job cards are each scheduled for the whole operation time (4 × 200 min instead of 4 × 50) | VERIFIED S10 vs S11b |
| BUG-6 | Operation times after a batch-size operation are divided by the batch size, not the BOM quantity (60 → 240 min) | VERIFIED S10 |
| BUG-7 | With capacity planning disabled the operation planned times are never saved; planned_end_date ignores hours/holidays | VERIFIED S4 |
| BUG-8 | Stop/Close/Cancel leave draft job cards and their scheduled slots, which keep blocking machines; Cancelled WO's draft cards can't even be saved | VERIFIED S7, S8, S8c |
| BUG-9 | Close is blocked only by submitted WIP job cards; a draft job card with running time logs doesn't block | VERIFIED S8b |
| BUG-10 | A Closed WO can be cancelled server-side (UI hides it) — only if no submitted stock entry/job card | VERIFIED S7 |
| BUG-11 | lead_time never saved for WOs without operations | VERIFIED S15, S15e |
| BUG-12 | Changing planned dates after submit (form, calendar, gantt) does not reschedule job cards and skips end ≥ start; gantt drops the time | VERIFIED S16, S17, S20 |
| BUG-13 | WO Summary age chart puts age 0 in "90 Above" | VERIFIED S15e |
| BUG-15 | List indicator has no colour for Closed | CODE-ONLY |
| BUG-16 | "Consumed Qty cannot be greater than Reserved Qty for item {0}" formats the qty instead of the item | CODE-ONLY |
| BUG-17 | Negative mins_between_operations accepted | VERIFIED S5b |
| BUG-19 | WO Stock Report "# Req'd Items" always 1; warehouse filter only for items without source warehouse; no company filter | VERIFIED S15e / CODE |
| BUG-22 | planned_end_date = last row's end, not the latest end across parallel ops | VERIFIED S3f |
| note | Manual WO with sales_order but no sales_order_item does not update SO Item work_order_qty | VERIFIED S9 |
| note | Close is accepted for a Completed WO via the API | VERIFIED S15 |
| note | `WorkOrder.get_holidays`, `check_if_within_operating_hours` are dead code | CODE-ONLY |

## 12. What a rebuild must reproduce (summary)
1. Operations copied from the BOM; time = BOM time ÷ BOM qty × WO qty (fixed time unchanged; batch op time per batch).
2. Sequence rule: all blank → 1..n; otherwise start at 1, each row same or +1; same number = parallel; next number starts
   after the latest end of the previous group + gap.
3. Gap = Time Between Operations, 0/blank means 10 minutes.
4. On submit: one job card per operation (per batch for batch operations), each scheduled into the workstation's working
   hours, skipping holidays (unless allowed), overtime switch = ignore hours and holidays, capacity = parallel lanes,
   clashes push to clash end + gap, slots stored per job card; error when the end is more than "Capacity Planning For (Days)"
   after the planned start.
5. planned_end_date computed on submit; expected_delivery_date from the Sales Order when blank.
6. Statuses and buttons as §3/§4; Stop/Re-open/Close/Cancel rules as §3.3 — and decide deliberately how stop/close/cancel
   should release machine time (ERPNext does not, BUG-8).
