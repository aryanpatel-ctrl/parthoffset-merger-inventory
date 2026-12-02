# SPEC-C — Job Card scheduling and execution timing, Workstation masters, capacity (ERPNext v16.37)

Part of the exact ERPNext specification of Production Planning (owner request 2026-12-01).
Scope: how ERPNext books Job Cards onto workstations (capacity planning), how actual time is logged and checked, the Job Card's runtime actions and statuses, the Workstation / Workstation Type / Operation / Plant Floor / Downtime Entry / Holiday List masters, the Job Card calendar and Gantt, and the reports Job Card Summary, Downtime Analysis and Production Analytics.
Out of scope here (other parts): Work Order header logic, Production Plan, BOM/Routing, Stock Entry internals.

## 0. Sources, method, legend

- Code: `frappe-bench/apps/erpnext/erpnext` v16.37 (git `98e5ecc3`, 2026-11-30). All `file:line` below are relative to `erpnext/erpnext/`. `JC` = `manufacturing/doctype/job_card/job_card.py`, `WO` = `manufacturing/doctype/work_order/work_order.py`, `WS` = `manufacturing/doctype/workstation/workstation.py`.
- Runs: site `test.localhost` only, every scenario inside one DB transaction ended with `frappe.db.rollback()` (checked after each run: `select count(*) from tabWorkstation where name like 'SPEC-C%'` = 0). All records were prefixed `SPEC-C`. Scripts: `/private/tmp/claude-501/-Users-aryanpatel-Desktop-parthoffset-platform/86c906b5-4f65-44cb-b9a5-3819a4aa3fbd/scratchpad/specc/` (`lib.py`, `s1_capacity.py` … `s17_floor.py`).
- **Vanilla ERPNext in the test process:** the sandbox has `meddevice_suite`, which adds doc_events and **also `extend_doctype_class` for Job Card** (`meddevice_suite.production_control.operator_station.WorkingMeansAnOpenEntry`, which replaces `JobCard.get_open_job_cards`). Both were switched off inside the test process only (hooks filtered, `frappe.controllers` cache dropped; `common.py`). The first S9 run, made before the class override was noticed, gave a different employee message; it was re-run on vanilla and only vanilla results are reported. Anyone re-running on this sandbox must do the same.
- To schedule many cards quickly, most scheduling scenarios call the exact code path of `WO.create_job_card(..., auto_create=True, enable_capacity_planning=True)` (`WO:3020-3075`) with a Work Order operation row built in memory (`lib.py: mk_jc`). S11 runs the real path (Work Order submit) to prove the two are the same.
- Legend: **VERIFIED** = observed on test.localhost in the scenario named; **CODE-ONLY** = read in code, not run. **BUG** = ERPNext behaviour that contradicts its own intent; do not copy.
- 2027-03-01 is a Monday (all scenario dates).

## 1. Settings read (Manufacturing Settings, Single)

| fieldname | label | type | default | description / depends_on | read by |
|---|---|---|---|---|---|
| `disable_capacity_planning` | Disable Capacity Planning | Check | 0 | — | `WO:1241` (`enable_capacity_planning = not …`) |
| `allow_overtime` | Allow Overtime | Check | 0 | "Plan time logs outside Workstation working hours"; dep `eval:!doc.disable_capacity_planning` | `JC:587-588` (`check_workstation_time`), `WS:423` (dead code) |
| `allow_production_on_holidays` | Allow Production on Holidays | Check | 0 | dep `eval:!doc.disable_capacity_planning` | `WS:207` (`validate_workstation_holiday`), `WS:420` (dead code) |
| `capacity_planning_for_days` | Capacity Planning For (Days) | Int | 30 | "Plan operations X days in advance" | `WO:1242` (`cint(...) or 30`) |
| `mins_between_operations` | Time Between Operations (Mins) | Int | (none) | "Default: 10 mins" | `manufacturing_settings.py:49-52`: `relativedelta(minutes=cint(value) or 10)` — **0 is impossible, 0 becomes 10** (VERIFIED S1: sandbox has 0, gap observed 10) |
| `enforce_time_logs` | Enforce Time Logs | Check | 0 | "Enabling this checkbox will force each Job Card Time Log to have From Time and To Time" | `JC:902` on submit |
| `job_card_excess_transfer` | Allow Excess Material Transfer | Check | 0 | "Allow transferring raw materials even after the Required Quantity is fulfilled" | `JC:152` onload, `JC:1193`, `WS:281` |
| `add_corrective_operation_cost_in_finished_good_valuation` | Add Corrective Operation Cost in Finished Good Valuation | Check | 0 | — | `JC:970-975` |
| `overproduction_percentage_for_work_order` | Overproduction Percentage For Work Order | Percent | — | — | `JC:248-252` |
| Stock Settings `action_if_quality_inspection_is_not_submitted`, `action_if_quality_inspection_is_rejected` | | Select Stop/Warn | | | `JC:797-800` |

## 2. Doctype: Job Card

### 2.1 Fields (form order)

**Job Card** (`manufacturing/doctype/job_card/job_card.json`)

Meta: autoname=`naming_series:`, naming_rule=`By "Naming Series" field`, is_submittable=`1`, track_changes=`1`, title_field=`operation`, sort_field=`creation`, sort_order=`DESC`, editable_grid=`1`

| # | fieldname | label | type | options | default | reqd | ro | hidden | depends_on / mandatory_depends_on / read_only_depends_on | aos | list | other |
|---|---|---|---|---|---|---|---|---|---|---|---|---|
| 1 | `section_break_smqo` |  | Section Break |  |  |  |  |  |  |  |  |  |
| 2 | `job_card_dashboard` |  | HTML |  |  |  |  |  |  |  |  |  |
| 3 | `section_break_fsba` |  | Section Break |  |  |  |  |  |  |  |  |  |
| 4 | `work_order` | Work Order | Link | Work Order |  | 1 |  |  |  |  | 1 | in_standard_filter=1; search_index=1 |
| 5 | `column_break_uqjq` |  | Column Break |  |  |  |  |  |  |  |  |  |
| 6 | `production_item` | Final Product | Link | Item |  |  | 1 |  | dep: `eval:!doc.finished_good` |  |  | fetch_from=work_order.production_item |
| 7 | `bom_no` | Final BOM | Link | BOM |  |  | 1 |  | dep: `eval:!doc.finished_good` |  |  | fetch_from=work_order.bom_no |
| 8 | `column_break_qrpg` |  | Column Break |  |  |  |  |  |  |  |  |  |
| 9 | `for_quantity` | Qty To Manufacture | Float |  |  |  |  |  |  |  | 1 | in_preview=1 |
| 10 | `column_break_yecz` |  | Column Break |  |  |  |  |  |  |  |  |  |
| 11 | `stock_uom` | Stock UOM | Link | UOM |  |  | 1 |  |  |  |  |  |
| 12 | `section_break_oisd` |  | Section Break |  |  |  |  |  |  |  |  |  |
| 13 | `company` | Company | Link | Company |  | 1 |  |  |  |  |  |  |
| 14 | `naming_series` | Naming Series | Select | PO-JOB.##### | PO-JOB.##### | 1 |  |  |  |  |  |  |
| 15 | `column_break_4` |  | Column Break |  |  |  |  |  |  |  |  |  |
| 16 | `posting_date` | Posting Date | Date |  | Today |  |  |  |  |  |  |  |
| 17 | `semi_finished_good__finished_good_section` | Semi Finished Good / Finished Good | Section Break |  |  |  |  |  |  |  |  |  |
| 18 | `finished_good` | Item to Manufacture | Link | Item |  |  | 1 |  |  |  |  | in_preview=1 |
| 19 | `column_break_mcnb` |  | Column Break |  |  |  |  |  |  |  |  |  |
| 20 | `semi_fg_bom` | Manufacturing BOM | Link | BOM |  |  | 1 |  |  |  |  |  |
| 21 | `section_break_folk` |  | Section Break |  |  |  |  |  |  |  |  |  |
| 22 | `pending_qty` | Pending Qty | Float |  |  |  |  |  |  | 1 |  |  |
| 23 | `column_break_cyjw` |  | Column Break |  |  |  |  |  |  |  |  |  |
| 24 | `process_loss_qty` | Process Loss Qty | Float |  |  |  | 1 |  | dep: `process_loss_qty` |  |  |  |
| 25 | `total_completed_qty` | Total Completed Qty | Float |  | 0 |  | 1 |  | dep: `eval:doc.is_subcontracted===0` | 1 |  | non_negative=1; in_preview=1 |
| 26 | `section_break_wpjf` |  | Section Break |  |  |  |  |  |  |  |  |  |
| 27 | `transferred_qty` | Transferred Raw Materials | Float |  | 0 |  | 1 |  | dep: `items` |  |  |  |
| 28 | `column_break_lgte` |  | Column Break |  |  |  |  |  |  |  |  |  |
| 29 | `manufactured_qty` | Manufactured Qty | Float |  |  |  | 1 |  | dep: `finished_good` |  |  |  |
| 30 | `production_section` | Operation & Materials | Section Break |  |  |  |  |  |  |  |  |  |
| 31 | `operation` | Operation | Link | Operation |  | 1 |  |  |  |  | 1 | in_preview=1 |
| 32 | `source_warehouse` | Source Warehouse | Link | Warehouse |  |  |  |  |  |  |  | link_filters=[["Warehouse","disabled","=",0],["Warehouse","is_group","=",0]] |
| 33 | `wip_warehouse` | WIP Warehouse | Link | Warehouse |  |  |  |  | mand: `eval:!doc.finished_good \|\| doc.skip_material_transfer === 0 \|\| (doc.skip_material_transfer && doc.backflush_from_wip_warehouse)` |  |  | link_filters=[["Warehouse","disabled","=",0],["Warehouse","is_group","=",0]] |
| 34 | `skip_material_transfer` | Skip Material Transfer to WIP | Check |  | 0 |  |  |  | dep: `eval:doc.finished_good` |  |  |  |
| 35 | `backflush_from_wip_warehouse` | Backflush Materials From WIP Warehouse | Check |  | 0 |  |  |  | dep: `eval:doc.finished_good && doc.skip_material_transfer === 1` |  |  |  |
| 36 | `column_break_12` |  | Column Break |  |  |  |  |  |  |  |  |  |
| 37 | `workstation_type` | Workstation Type | Link | Workstation Type |  |  |  |  |  |  |  |  |
| 38 | `workstation` | Workstation | Link | Workstation |  | 1 |  |  |  |  | 1 |  |
| 39 | `target_warehouse` | Target Warehouse | Link | Warehouse |  |  |  |  | dep: `eval:doc.track_semi_finished_goods`; mand: `eval:doc.track_semi_finished_goods` |  |  | link_filters=[["Warehouse","disabled","=",0],["Warehouse","is_group","=",0]] |
| 40 | `employee` | Employee | Table MultiSelect | Job Card Time Log |  |  | 1 |  |  | 1 |  |  |
| 41 | `section_break_8` | Raw Materials | Section Break |  |  |  |  |  |  |  |  |  |
| 42 | `items` | Items | Table | Job Card Item |  |  |  |  |  |  |  |  |
| 43 | `quality_inspection_section` | Quality Inspection | Section Break |  |  |  |  |  |  |  |  |  |
| 44 | `quality_inspection_template` | Quality Inspection Template | Link | Quality Inspection Template |  |  |  |  |  |  |  | fetch_from=operation.quality_inspection_template |
| 45 | `column_break_fcmp` |  | Column Break |  |  |  |  |  |  |  |  |  |
| 46 | `quality_inspection` | Quality Inspection | Link | Quality Inspection |  |  |  |  | dep: `eval:!doc.__islocal;` |  |  | no_copy=1 |
| 47 | `scheduled_time_tab` | Scheduled Time | Tab Break |  |  |  |  |  |  |  |  |  |
| 48 | `scheduled_time_section` | Scheduled Time | Section Break |  |  |  |  |  |  |  |  |  |
| 49 | `expected_start_date` | Expected Start Date | Datetime |  |  |  |  |  |  |  |  |  |
| 50 | `time_required` | Expected Time Required (In Mins) | Float |  |  |  |  |  |  |  |  |  |
| 51 | `column_break_jkir` |  | Column Break |  |  |  |  |  |  |  |  |  |
| 52 | `expected_end_date` | Expected End Date | Datetime |  |  |  |  |  |  |  |  |  |
| 53 | `section_break_rzeo` |  | Section Break |  |  |  |  |  |  |  |  |  |
| 54 | `scheduled_time_logs` | Scheduled Time Logs | Table | Job Card Scheduled Time |  |  | 1 |  |  |  |  |  |
| 55 | `timing_detail` | Actual Time | Tab Break |  |  |  |  |  |  |  |  |  |
| 56 | `section_break_13` |  | Section Break |  |  |  |  |  |  |  |  |  |
| 57 | `actual_start_date` | Actual Start Date | Datetime |  |  |  | 1 |  |  |  |  |  |
| 58 | `total_time_in_mins` | Total Time in Mins | Float |  |  |  | 1 |  |  |  |  |  |
| 59 | `column_break_15` |  | Column Break |  |  |  |  |  |  |  |  |  |
| 60 | `actual_end_date` | Actual End Date | Datetime |  |  |  | 1 |  |  |  |  |  |
| 61 | `section_break_jbas` |  | Section Break |  |  |  |  |  |  |  |  |  |
| 62 | `time_logs` | Time Logs | Table | Job Card Time Log |  |  |  |  |  | 1 |  | allow_bulk_edit=1 |
| 63 | `section_break_21` | Sub Operations | Tab Break |  |  |  |  |  |  |  |  |  |
| 64 | `sub_operations` | Sub Operations | Table | Job Card Operation |  |  | 1 |  |  |  |  | allow_bulk_edit=1 |
| 65 | `secondary_items_section` | Secondary Items | Tab Break |  |  |  |  |  |  |  |  | collapsible=1 |
| 66 | `secondary_items` | Secondary Items | Table | Job Card Secondary Item |  |  |  |  |  |  |  | no_copy=1; print_hide=1 |
| 67 | `corrective_operation_section` | Corrective Operation | Tab Break |  |  |  |  |  | dep: `is_corrective_job_card` |  |  | collapsible=1 |
| 68 | `for_job_card` | For Job Card | Link | Job Card |  |  | 1 |  |  |  |  |  |
| 69 | `is_corrective_job_card` | Is Corrective Job Card | Check |  | 0 |  | 1 |  |  |  |  |  |
| 70 | `column_break_33` |  | Column Break |  |  |  |  |  |  |  |  |  |
| 71 | `hour_rate` | Hour Rate | Currency |  |  |  |  |  | dep: `is_corrective_job_card` |  |  |  |
| 72 | `for_operation` | For Operation | Link | Operation |  |  |  |  |  |  |  | fetch_from=for_job_card.operation; fetch_if_empty=1 |
| 73 | `more_information` | More Info | Tab Break |  |  |  |  |  |  |  |  | collapsible=1 |
| 74 | `item_name` | Item Name | Read Only |  |  |  | 1 |  |  |  |  | fetch_from=production_item.item_name; fetch_if_empty=1 |
| 75 | `requested_qty` | Requested Qty | Float |  | 0 |  | 1 |  |  |  |  |  |
| 76 | `is_paused` | Is Paused | Check |  | 0 |  | 1 |  |  |  |  |  |
| 77 | `is_subcontracted` |  Is Subcontracted | Check |  | 0 |  | 1 |  |  |  |  |  |
| 78 | `track_semi_finished_goods` | Track Semi Finished Goods | Check |  | 0 |  |  |  |  |  |  | fetch_from=work_order.track_semi_finished_goods |
| 79 | `column_break_20` |  | Column Break |  |  |  |  |  |  |  |  |  |
| 80 | `project` | Project | Link | Project |  |  |  |  |  |  |  |  |
| 81 | `remarks` | Remarks | Small Text |  |  |  |  |  |  |  |  |  |
| 82 | `section_break_dfoc` | Status and Reference | Section Break |  |  |  |  |  |  |  |  |  |
| 83 | `status` | Status | Select | Open ⏎ Work In Progress ⏎ Partially Transferred ⏎ Material Transferred ⏎ On Hold ⏎ Submitted ⏎ Cancelled ⏎ Completed | Open |  | 1 |  |  | 1 |  | no_copy=1 |
| 84 | `operation_row_id` | Operation Row ID | Int |  |  |  |  |  |  |  |  |  |
| 85 | `amended_from` | Amended From | Link | Job Card |  |  | 1 |  |  |  |  | no_copy=1; print_hide=1 |
| 86 | `column_break_xhzg` |  | Column Break |  |  |  |  |  |  |  |  |  |
| 87 | `operation_row_number` | Operation Row Number | Select |  |  |  |  |  |  |  |  |  |
| 88 | `operation_id` | Operation ID | Data |  |  |  | 1 | 1 |  |  |  |  |
| 89 | `sequence_id` | Sequence Id | Int |  |  |  | 1 |  |  |  |  | print_hide=1 |
| 90 | `section_break_jcmx` | Serial / Batch | Section Break |  |  |  |  |  |  |  |  |  |
| 91 | `serial_no` | Serial No | Small Text |  |  |  | 1 | 1 |  |  |  |  |
| 92 | `serial_and_batch_bundle` | Serial and Batch Bundle | Link | Serial and Batch Bundle |  |  | 1 |  |  |  |  | no_copy=1; print_hide=1 |
| 93 | `column_break_swqr` |  | Column Break |  |  |  |  |  |  |  |  |  |
| 94 | `barcode` | Barcode | Barcode |  |  |  | 1 |  |  |  |  |  |
| 95 | `batch_no` | Batch No | Link | Batch |  |  | 1 | 1 |  |  |  |  |
| 96 | `connections_tab` | Connections | Tab Break |  |  |  |  |  |  |  |  | show_dashboard=1 |

Permissions:

| role | permlevel | select | read | write | create | delete | submit | cancel | amend | report | export | import | print | email | share | if_owner |
|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|
| System Manager | 0 |  | 1 | 1 | 1 | 1 | 1 | 1 | 1 | 1 | 1 |  | 1 | 1 | 1 |  |
| Manufacturing User | 0 |  | 1 | 1 | 1 | 1 | 1 | 1 | 1 | 1 | 1 |  | 1 | 1 | 1 |  |
| Manufacturing Manager | 0 |  | 1 | 1 | 1 | 1 | 1 | 1 | 1 | 1 | 1 |  | 1 | 1 | 1 |  |

Layout summary: top HTML `job_card_dashboard` (the timer widget, §2.6) → Work Order / Final Product / Final BOM / Qty To Manufacture / Stock UOM → Company / Naming Series / Posting Date → "Semi Finished Good / Finished Good" → Pending / Process Loss / Total Completed → Transferred / Manufactured → "Operation & Materials" (Operation, warehouses, Workstation Type, Workstation, Target Warehouse, Employee) → Raw Materials (`items`) → Quality Inspection → **Tab "Scheduled Time"** (Expected Start Date, Expected Time Required, Expected End Date, `scheduled_time_logs` read-only) → **Tab "Actual Time"** (Actual Start/End, Total Time in Mins, `time_logs`) → Tab Sub Operations → Tab Secondary Items → Tab Corrective Operation (only when `is_corrective_job_card`) → Tab More Info → Tab Connections.

Notes on fields:
- `employee` is a **Table MultiSelect of the child doctype "Job Card Time Log"** (parentfield `employee`). Its rows live in the same table `tabJob Card Time Log` as the real time logs (parentfield `time_logs`), with NULL from/to (VERIFIED S9b DB rows). Every query on `tabJob Card Time Log` that does not filter `parentfield` sees both kinds.
- `scheduled_time_logs` is read-only in the form; only the scheduler writes it.
- `operation_row_number` is a Select whose options are set at runtime by JS (§2.6).
- `status` is read-only, allow_on_submit, no_copy, default Open.

### 2.2 Child tables

**Job Card Scheduled Time** (`manufacturing/doctype/job_card_scheduled_time/job_card_scheduled_time.json`)

Meta: istable=`1`, sort_field=`creation`, sort_order=`DESC`, allow_rename=`1`, editable_grid=`1`

| # | fieldname | label | type | options | default | reqd | ro | hidden | depends_on / mandatory_depends_on / read_only_depends_on | aos | list | other |
|---|---|---|---|---|---|---|---|---|---|---|---|---|
| 1 | `from_time` | From Time | Datetime |  |  |  |  |  |  |  | 1 |  |
| 2 | `to_time` | To Time | Datetime |  |  |  |  |  |  |  | 1 |  |
| 3 | `time_in_mins` | Time (In Mins) | Float |  |  |  |  |  |  |  | 1 |  |

**Job Card Time Log** (`manufacturing/doctype/job_card_time_log/job_card_time_log.json`)

Meta: istable=`1`, track_changes=`1`, sort_field=`creation`, sort_order=`ASC`, quick_entry=`1`, editable_grid=`1`

| # | fieldname | label | type | options | default | reqd | ro | hidden | depends_on / mandatory_depends_on / read_only_depends_on | aos | list | other |
|---|---|---|---|---|---|---|---|---|---|---|---|---|
| 1 | `employee` | Employee | Link | Employee |  |  |  |  |  |  | 1 | link_filters=[["Employee","status","=","Active"]] |
| 2 | `from_time` | From Time | Datetime |  |  |  |  |  |  | 1 | 1 | columns=3 |
| 3 | `to_time` | To Time | Datetime |  |  |  |  |  |  | 1 | 1 |  |
| 4 | `column_break_2` |  | Column Break |  |  |  |  |  |  |  |  |  |
| 5 | `time_in_mins` | Time In Mins | Float |  |  |  |  |  |  | 1 | 1 |  |
| 6 | `completed_qty` | Completed Qty | Float |  | 0 |  |  |  |  | 1 | 1 | non_negative=1 |
| 7 | `operation` | Sub Operation | Link | Operation |  |  |  |  |  |  | 1 | no_copy=1 |

**Job Card Item** (`manufacturing/doctype/job_card_item/job_card_item.json`)

Meta: istable=`1`, track_changes=`1`, sort_field=`creation`, sort_order=`DESC`, quick_entry=`1`, editable_grid=`1`

| # | fieldname | label | type | options | default | reqd | ro | hidden | depends_on / mandatory_depends_on / read_only_depends_on | aos | list | other |
|---|---|---|---|---|---|---|---|---|---|---|---|---|
| 1 | `item_code` | Item Code | Link | Item |  | 1 |  |  |  |  | 1 |  |
| 2 | `source_warehouse` | Source Warehouse | Link | Warehouse |  |  |  |  |  |  | 1 | ignore_user_permissions=1; link_filters=[["Warehouse","disabled","=",0],["Warehouse","is_group","=",0]] |
| 3 | `uom` | UOM | Link | UOM |  |  |  |  |  |  |  |  |
| 4 | `item_group` | Item Group | Link | Item Group |  |  | 1 |  |  |  |  | fetch_from=item_code.item_group |
| 5 | `column_break_3` |  | Column Break |  |  |  |  |  |  |  |  |  |
| 6 | `stock_uom` | Stock UOM | Link | UOM |  |  |  |  |  |  |  | fetch_from=item_code.stock_uom |
| 7 | `item_name` | Item Name | Data |  |  |  | 1 |  |  |  |  |  |
| 8 | `description` | Description | Text |  |  |  | 1 |  |  |  |  |  |
| 9 | `qty_section` | Qty | Section Break |  |  |  |  |  |  |  |  |  |
| 10 | `required_qty` | Required Qty | Float |  |  |  |  |  |  |  | 1 |  |
| 11 | `column_break_9` |  | Column Break |  |  |  |  |  |  |  |  |  |
| 12 | `transferred_qty` | Transferred Qty | Float |  |  |  | 1 |  |  |  |  | no_copy=1; print_hide=1 |
| 13 | `consumed_qty` | Consumed Qty | Float |  |  |  | 1 |  |  |  |  | no_copy=1 |
| 14 | `allow_alternative_item` | Allow Alternative Item | Check |  | 0 |  |  |  |  |  |  |  |

**Job Card Operation** (`manufacturing/doctype/job_card_operation/job_card_operation.json`)

Meta: istable=`1`, track_changes=`1`, sort_field=`creation`, sort_order=`DESC`, quick_entry=`1`, editable_grid=`1`

| # | fieldname | label | type | options | default | reqd | ro | hidden | depends_on / mandatory_depends_on / read_only_depends_on | aos | list | other |
|---|---|---|---|---|---|---|---|---|---|---|---|---|
| 1 | `sub_operation` | Operation | Link | Operation |  |  | 1 |  |  |  | 1 |  |
| 2 | `completed_qty` | Completed Qty | Float |  |  |  | 1 |  |  |  | 1 |  |
| 3 | `completed_time` | Completed Time | Data |  |  |  | 1 |  |  |  | 1 | desc: "In mins" |
| 4 | `status` | Status | Select | Complete ⏎ Pause ⏎ Pending ⏎ Work In Progress | Pending |  | 1 |  |  |  | 1 |  |

**Job Card Secondary Item** (`manufacturing/doctype/job_card_secondary_item/job_card_secondary_item.json`)

Meta: istable=`1`, track_changes=`1`, sort_field=`creation`, sort_order=`DESC`, quick_entry=`1`, editable_grid=`1`

| # | fieldname | label | type | options | default | reqd | ro | hidden | depends_on / mandatory_depends_on / read_only_depends_on | aos | list | other |
|---|---|---|---|---|---|---|---|---|---|---|---|---|
| 1 | `secondary_item_type` | Type | Select | Co-Product ⏎ By-Product ⏎ Scrap ⏎ Additional Finished Good |  | 1 |  |  |  |  | 1 |  |
| 2 | `description` | Description | Small Text |  |  |  | 1 |  |  |  |  | fetch_from=item_code.description |
| 3 | `column_break_3` |  | Column Break |  |  |  |  |  |  |  |  |  |
| 4 | `item_code` | Secondary Item Code | Link | Item |  | 1 |  |  |  |  | 1 |  |
| 5 | `item_name` | Secondary Item Name | Data |  |  |  |  |  |  |  | 1 | fetch_from=item_code.item_name |
| 6 | `bom_secondary_item` | BOM Secondary Item Reference | Data |  |  |  | 1 | 1 |  |  |  |  |
| 7 | `quantity_and_rate` | Quantity and Rate | Section Break |  |  |  |  |  |  |  |  |  |
| 8 | `stock_qty` | Qty | Float |  |  | 1 |  |  |  |  | 1 | non_negative=1 |
| 9 | `column_break_6` |  | Column Break |  |  |  |  |  |  |  |  |  |
| 10 | `stock_uom` | Stock UOM | Link | UOM |  |  | 1 |  |  |  |  | fetch_from=item_code.stock_uom |

(In v16 the old "Job Card Scrap Item" child is replaced by **Job Card Secondary Item**, types Co-Product / By-Product / Scrap / Additional Finished Good, filled by `set_secondary_items` (`JC:290-317`) from the BOM's secondary items only when the Work Order tracks semi-finished goods (`WO:3058-3059`); qty reduced by the BOM line's `process_loss_per`.)

### 2.3 Naming, docstatus, permissions

- Naming: `naming_series:`; only option `PO-JOB.#####` (default). Title field `operation`. Sort `creation DESC`. track_changes, show_preview_popup, allow_bulk_edit.
- Submittable (0 Draft, 1 Submitted, 2 Cancelled). `on_discard` (Frappe v16 "Discard" of a draft) sets status `Cancelled` (`JC:159-160`).
- Permissions: System Manager, Manufacturing User, Manufacturing Manager — all of read, write, create, delete, submit, cancel, amend, report, export, print, email, share (no import).

### 2.4 List view (`job_card_list.js`)

- `has_indicator_for_draft: true`; `add_fields: ["expected_start_date","expected_end_date"]`.
- Indicator: status → colour: Work In Progress orange, Completed green, Cancelled red, Material Transferred blue, Partially Transferred yellow, Open red; any other status (Submitted, On Hold) → blue. Empty status shown as Open. Filter on click `status,=,<status>`.
- List columns (in_list_view): Work Order, Qty To Manufacture, Operation, Workstation. Standard filter: Work Order.

### 2.5 Connections (`job_card_dashboard.py`)

fieldname `job_card`; groups: **Transactions**: Material Request, Stock Entry; **Subcontracting**: Purchase Order, Subcontracting Order; **Reference**: Quality Inspection (linked by `reference_name`).

### 2.6 Client behaviour (`job_card.js`)

**setup**
- `operation` query: server `job_card.get_operations` with `{work_order}` — Work Order Operation rows of that WO (distinct operation, by idx, LIKE txt). If no WO: msgprint "Please select a Work Order first." and empty.
- `serial_and_batch_bundle`: item_code = production_item, voucher_type = Job Card, voucher_no in [name, ""], is_cancelled 0.
- `secondary_items.item_code`: disabled = 0.
- `time_logs.operation` (Sub Operation): name in the card's sub_operations.
- `work_order`: status not in Cancelled, Closed, Stopped.
- `target_warehouse`, `source_warehouse`, `wip_warehouse`, `items.source_warehouse`: company = doc.company.
- Indicator for `sub_operation` grid rows: Pending red, Complete green, else orange.
- `employee` query: company = doc.company, status Active.

**refresh**
1. Clear any running timer interval.
2. `make_fields_read_only`: if submitted → `employee` and `time_logs` read-only; if subcontracted → WIP Warehouse label becomes "Supplier Warehouse".
3. If not new and `__onload.work_order_closed` (WO status Closed or Stopped) → `disable_save()` and stop (no buttons).
4. If `is_subcontracted` → only button **Make Subcontracting PO** (primary) when submitted and `for_quantity > manufactured_qty` → maps to Purchase Order (`make_subcontracting_po`); stop.
5. If docstatus > 0 → `pending_qty` read-only. `for_quantity` editable only if no Stock Entry exists against the card (`__onload.has_stock_entry`).
6. If docstatus ≠ 0 → time_logs `completed_qty` and `time_in_mins` read-only.
7. **Material buttons** (not new, not skip_material_transfer, docstatus < 2, card has items): group **Create** → **Material Request** (when some item `transferred_qty < required_qty`, or excess transfer allowed) → `make_material_request` mapping; **Material Transfer** (same condition) → `make_stock_entry` mapping.
8. If submitted, not corrective, no `finished_good` → group **Make** → **Corrective Job Card** → dialog "Select Corrective Operation": `operation` Link Operation "Corrective Operation" (filter `is_corrective_operation = 1`), `for_operation` Link Operation "For Operation" (filter name in [card's sub-operations + card's operation]) → server `make_corrective_job_card` → open the new unsaved card.
9. `quality_inspection` query: server `quality_inspection_query` with item_code = production_item, reference_name = card.
10. `toggle_operation_number`.
11. **Dashboard widget** (`make_dashboard`, HTML in `job_card_dashboard`, only for saved drafts): shows "ELAPSED TIME" stopwatch `HH:MM:SS` (sum of closed logs' time_in_mins×60, plus now − from_time for open logs; ticks every second while running) and the action buttons:
    - `has_remaining_qty = for_quantity + process_loss_qty > total_completed_qty`
    - `materials_ready = skip_material_transfer or is_corrective_job_card or no item with transferred < required`
    - `should_show_start = (no time logs) or (pending_qty > 0 and last log closed) or (has sub-operations and last log closed)`, and not paused.
    - If has_remaining_qty and materials_ready: Start shown if should_show_start; else **Resume Job** if is_paused; else if `for_quantity − (manufactured_qty or total_completed_qty) − process_loss_qty > 0` → **Pause Job** + **Complete Job** (timer running).
    - Buttons: **Start Job** (primary, play icon), **Resume Job** (primary), **Pause Job** (default), **Complete Job** (primary, check icon). When any of Start/Resume/Complete shows, the form's Submit button is demoted to btn-default.
    - **Start Job**: if the card has no employees → dialog "Assign Job to Employee" with one field `employees` (Table MultiSelect of Job Card Time Log, label "Select Employees", reqd, filter status Active); start time = now **when the dialog is submitted**; else start immediately with the card's employees. Calls `start_timer(start_time, employees)`.
    - **Pause Job** → `pause_job(end_time=now)`. **Resume Job** → `resume_job(start_time=now)`.
    - **Complete Job** → dialog "Complete Job", button "Update": `for_quantity` Float "Qty to Manufacture in this Cycle" reqd, default = pending_qty if > 0 else `for_quantity − total_completed_qty`, description "Completed, Pending and Process Loss quantities must add up to this." (on change: completed = it, pending = 0, loss = 0); `completed_qty` Float "Completed Quantity" (default same; on change: remaining = for − completed − loss; if < 0 → reset completed to for − loss and throw "Completed Quantity cannot be greater than {0}"; pending = remaining); `pending_qty` Float "Pending Quantity" default 0, description "Qty left for a later cycle or for another job card." (if for − completed − pending < 0 → pending = 0, throw "Pending Quantity cannot be greater than {0}"; else loss = that); `process_loss_qty` Float "Process Loss Quantity", description "Qty scrapped in this cycle, nobody will produce it." (if remaining < 0 → loss = 0, throw "Process Loss Quantity cannot be greater than {0}"; else pending = remaining); Section Break; if sub-operations: `sub_operation` Link Operation reqd, only Pending sub-operations; `end_time` Datetime "End Time" default now (shown when there is no closed log, or the last log is open). On submit: if completed < 0 → "Completed Quantity cannot be negative"; call `complete_job_card(qty, for_quantity, pending_qty, process_loss_qty, end_time, sub_operation)`.
12. If the timer is not running → `setup_stock_entry`: when tracking semi-finished goods, submitted, not subcontracted, (skip_material_transfer or transferred_qty > 0) and manufactured + loss < for − pending → button **Make Stock Entry** (primary) → confirm "Do you want to submit the stock entry?" Yes → `make_stock_entry_for_semi_fg_item(auto_submit=1)`, No → same with 0 (draft).
13. `setup_quality_inspection`: "new Quality Inspection" from the link pre-fills inspection_type In Process, reference_type Job Card, reference_name, item_code = production_item, item_name, item_serial_no = serial_no, batch_no, quality_inspection_template.
14. If WO `transfer_material_against = "Work Order"` and the card has no operation_row_id → hide `items`.

**Field events**
- `pending_qty`: if total_completed_qty ≤ 0 → reset to 0, throw "Please complete the job first before entering Pending Quantity"; if < 0 → throw "Pending Quantity cannot be less than 0"; remaining = for − total_completed; if pending > remaining → reset 0, throw "Pending Quantity cannot be greater than {0}"; process_loss_qty = max(remaining − pending, 0).
- `operation`: toggle row number; call `get_operation_details(work_order, operation)`: one row → set `operation_id`; several → `operation_row_number` options = [{label: idx, value: name}], description "Operation {0} added multiple times in the work order {1}".
- `operation_row_number` → `operation_id` = its value. `toggle_operation_number`: row number shown and mandatory when operation set and operation_id empty.
- `for_quantity`: clear items, call `get_required_items` (doc method), refresh.
- `source_warehouse`: copy into every item row.
- Job Card Time Log `completed_qty`: if emptied → row time_in_mins 0 and to_time ""; then `set_total_completed_qty` (sum of row qty; if total and for > total → process_loss_qty = for − total).

### 2.7 Server behaviour (`job_card.py`)

**onload** (`JC:151-157`): `__onload.job_card_excess_transfer`, `work_order_closed`, `has_stock_entry` (a Stock Entry with job_card = name and docstatus ≠ 2), and for drafts `max_completable_qty` (`get_max_completable_qty`: min completed (or manufactured, when tracking SFG) of previous-sequence operations minus this operation's completed so far; None for corrective cards or no previous operations).

**before_validate**: `set_wip_warehouse` (Company `default_wip_warehouse` if empty); `set_stock_uom` (stock UOM of finished_good or production_item).

**validate** (`JC:169-184`), in order:
1. `validate_time_logs()` (§3.12).
2. `validate_on_hold`: `is_paused` with no time logs → is_paused = 0 (VERIFIED S15: set paused on a card without logs, saved → 0, Open).
3. `set_status()` (§3.14).
4. `validate_operation_id`: if operation_row_number set and the WO operation row's name ≠ operation_id → "Operation {0} does not belong to the work order {1}" (OperationMismatchError).
5. `validate_sequence_id` (skipped for new, corrective, or no WO/sequence_id): current = Σ completed of submitted non-corrective cards of this operation + this card's total; for each previous operation (sequence_id < own): if tracking SFG → previous manufactured qty must exist ("Job Card {0}: As per the sequence of the operations in the work order {1}, submit the manufacturing entry for the operation {2} before the operation {3}.") and be ≥ current ("The completed quantity {0} of an operation {1} cannot be greater than the manufactured quantity {2} of a previous operation {3}. Submit the manufacturing entry for the operation {3} first."); else previous completed_qty must be > 0 and (status Completed or ≥ current) ("Job Card {0}: As per the sequence of the operations in the work order {1}, complete the operation {2} before the operation {3}." OperationSequenceError), and ≥ current ("The completed quantity {0} of an operation {1} cannot be greater than the completed quantity {2} of a previous operation {3}.").
6. `set_sub_operations`: if no sub_operations, copy the Operation's Sub Operation rows (status Pending) (VERIFIED S15).
7. `update_sub_operation_status` (§3.16); if sub-operations: `total_completed_qty = min(sub-op completed_qty)`.
8. `validate_work_order`: WO Closed/Stopped → "You can't make any changes to Job Card since Work Order is closed."
9. `set_employees`: rebuild `employee` table = distinct employees of time_logs.
10. If submitted: `validate_semi_finished_goods` (track SFG and not subcontracted): items and nothing transferred and not skip → "Materials needs to be transferred to the work in progress warehouse for the job card {0}"; none of completed/loss/pending → "Completed, Process Loss or Pending Qty is required for Job Card {0}, please start and complete the job card before submission".

**before_save** (`JC:781-783`, runs on Save only, **not on Submit**): `set_expected_and_actual_time` (§3.11); `set_process_loss`: if total_completed or process_loss set and for > total_completed → process_loss = for − total_completed − pending, else 0 (VERIFIED s15b: 10/4/pending 3 → loss 3).

**on_update**: `validate_job_card_qty`: Σ over cards of this WO operation (docstatus ≠ 2) of (for_quantity − pending_qty) minus the operation's completed_qty must not exceed WO qty × (1 + overproduction %) → "Qty To Manufacture in the job card cannot be greater than Qty To Manufacture in the work order for the operation {0}. <br><br><b>Solution: </b> Either you can reduce the Qty To Manufacture in the job card or set the 'Overproduction Percentage For Work Order' in the {1}." title "Extra Job Card Quantity". (CODE-ONLY)

**on_submit** (`JC:785-790`): `validate_inspection` → `validate_transfer_qty` → `validate_job_card` → `update_work_order` → `set_transferred_qty`.
- `validate_inspection`: only if BOM.inspection_required AND WO operation.quality_inspection_required: no QI → "Quality Inspection is required for the item {0} before completing the job card {1}"; QI not submitted → Stop: "Quality Inspection {0} is not submitted for the item: {1}" (title "Inspection Submission") / Warn: same text as orange alert; QI Rejected → Stop: "Quality Inspection {0} is rejected for the item: {1}" (title "Inspection Rejected") / Warn alert. (CODE-ONLY)
- `validate_transfer_qty` (skipped if tracking SFG and skip_material_transfer): not finished_good, not corrective, has items, transferred_qty < for_quantity → "Materials needs to be transferred to the work in progress warehouse for the job card {0}".
- `validate_job_card`: WO Stopped → "Transaction not allowed against stopped Work Order {0}"; paused → "Cannot submit Job Card {0} while it is On Hold. Please resume and complete the job before submission." title "Job Card On Hold" (VERIFIED s15b); no time logs (unless SFG + subcontracted) → "Time logs are required for {0} {1}" (VERIFIED S15: "Time logs are required for Job Card SPEC-C-JC-005-Q"); `enforce_time_logs` and a row without from/to → "Row #{0}: From Time and To Time fields are required" (VERIFIED s15b); if for_quantity and completed + loss + pending ≠ for_quantity → "Total Completed Qty ({0}), Process Loss Qty ({1}) and Pending Qty ({2}) must add up to the Qty to Manufacture ({3})." (VERIFIED s15b — note: because before_save does not run on Submit, submitting a card straight after adding a log without saving fails this check).
- `update_work_order` (§3.17), `set_transferred_qty`.

**on_cancel**: `update_work_order()`, `set_transferred_qty()`. `validate_produced_quantity` (only at cancel): WO produced_qty > Σ (completed + loss + pending) → "The {0} {1} is used to calculate the valuation cost for the finished good {2}. Kindly cancel the Manufacturing Entries first against the work order {3}." (JobCardCancelError, title "Error"). (CODE-ONLY)

**Whitelisted methods** (doc methods unless marked module-level):

| method | args | what it does / writes |
|---|---|---|
| `get_required_items()` | — | From WO required_items: needs an operation on each item unless tracking SFG ("Row {0} : Operation is required against the raw material item {1}"); appends rows whose operation or operation_row_id match (all rows for corrective cards); required_qty = WO required × for_quantity / WO qty. Skipped when WO transfers against Work Order or skip_transfer (and no SFG). |
| `pause_job(end_time)` | | write permission; `validate_docstatus`; db_set is_paused 1; `add_time_logs(to_time=end_time, completed_qty=0, employees=self.employee)` → closes open logs of each employee; save. |
| `resume_job(start_time)` | | db_set is_paused 0; `add_time_logs(from_time=start_time, employees=self.employee, completed_qty=0)` → new open log per employee; save. |
| `start_timer(start_time, employees)` | employees list or single string | write permission; `validate_docstatus`; `validate_transfer_qty`; employees string → `[{employee}]`; if start_time: `add_time_logs(from_time, employees)` → one open log per employee, db_set status Work In Progress, validate, save. |
| `complete_job_card(qty, for_quantity, pending_qty, process_loss_qty, end_time, sub_operation, auto_submit)` | | write permission; `validate_docstatus`; `validate_transfer_qty`; `set_for_quantity`: if for_quantity given → **card for_quantity = total_completed_qty + for_quantity** (the dialog's quantity is "this cycle"); `validate_complete_job_card_qty`: qty < 0 "Completed quantity cannot be negative."; pending < 0 "Pending quantity cannot be negative."; loss < 0 "Process loss quantity cannot be negative."; pending > for_quantity "Pending quantity cannot be greater than the for quantity."; if for_quantity given: qty + pending + loss must equal it, else "Completed Quantity ({0}), Pending Quantity ({1}) and Process Loss Quantity ({2}) must add up to the Qty to Manufacture ({3})." (VERIFIED S14); set pending_qty, process_loss_qty; if end_time: close open logs of every employee, the **last employee's row gets completed_qty = qty, others 0** (VERIFIED S14), sub_operation written to rows; else just set qty; save; if auto_submit: submit, and for finished_good cards also `make_stock_entry_for_semi_fg_item(auto_submit)` + msgprint "Job Card {0} has been completed". |
| `make_stock_entry_for_semi_fg_item(auto_submit)` | | Manufacture Stock Entry for the semi-finished good: for_quantity = qty to produce − manufactured − consumed process loss; process_loss = max(loss − consumed loss, 0); adds operating cost (`add_additional_cost`), secondary items to target warehouse; submit or save; msgprint "Stock Entry {0} has created". |
| module `make_subcontracting_po(source_name)` | | Purchase Order (is_subcontracted) with the subcontracting BOM's service item, qty = (for − manufactured) × service qty / FG qty, fg_item_qty, job_card, bom = semi_fg_bom, warehouse = target, supplier_warehouse = WIP. |
| module `make_time_log(kwargs)` | job_card_id, start_time / complete_time, employees, completed_qty, sub_operation | `validate_sequence_id`; `add_time_log`: with complete_time → closes every open row (row.db_set: to_time, time_in_mins, operation = sub_operation, completed_qty only on the last row); with start_time → one new row per employee (row.db_update); then `set_status(update_status=True)`. Does **not** run validate, so overlaps are not checked and sub-operation statuses are not recomputed until the next save (VERIFIED S15). |
| module `get_operation_details(work_order, operation)` | | WO Operation rows (name, idx) of that operation. |
| module `get_operations(...)` | link query | see setup. |
| module `make_material_request(source_name)` | | Material Request type Material Transfer; job_card = card; items from Job Card Item: qty = required_qty, stock_uom = uom, job_card_item = row name, warehouse = card WIP warehouse. |
| module `make_stock_entry(source_name)` | | Stock Entry "Material Transfer for Manufacture", from_bom 1, bom = semi_fg_bom if any, fg_completed_qty = max(for − transferred, 0); items with required_qty > 0: s_warehouse = item source, t_warehouse = WIP, qty = required − transferred (if > 0), job_card_item; errors: no items "This Job Card has no raw materials to transfer."; finished_good without target "Please set the Target Warehouse in the Job Card"; WIP needed and missing "Please set the WIP Warehouse in the Job Card". allow_alternative_item = WO flag AND item flag. |
| module `get_job_details(start, end, filters)` | | Calendar events (§9.4). |
| module `make_corrective_job_card(source_name, operation, for_operation)` | | §3.18. |

Hooks into other doctypes (writes elsewhere): Work Order Operation completed_qty / process_loss_qty / pending_qty / actual_operation_time / actual_start_time / actual_end_time / workstation / hour_rate and WO status, operating cost, actual dates (§3.17); Work Order `corrective_operation_cost`; Work Order `material_transferred_for_manufacturing` (`set_transferred_qty_in_work_order`, when WO transfers against Job Card: min over operations of completed + loss, 0 if any operation has none); Workstation `status` (§3.14); Job Card Item transferred_qty / consumed_qty (called from Stock Entry); WO produced_qty and Production Plan locks for SFG (`update_semi_finished_good_details`).

## 3. Algorithms (pseudocode, file:line)

### 3.1 Where scheduling starts — Work Order submit (`WO:1004-1017`, `WO:1238-1302`, `WO:3020-3075`)

```
WO.on_submit → … → create_job_card():                                   # WO:1238
  settings = get_doc("Manufacturing Settings")
  enable_capacity_planning = not settings.disable_capacity_planning
  plan_days = settings.capacity_planning_for_days or 30
  for idx, row in enumerate(WO.operations):                           # in table order
      qty = WO.qty
      while qty > 0:
          qty = split_qty_based_on_batch_size(WO, row, qty)            # §3.2
          if row.job_card_qty > 0:
              prepare_data_for_job_card(row, idx, plan_days, enable)
  WO.db_set("planned_end_date", operations[-1].planned_end_time)      # WO:1251-1253

prepare_data_for_job_card(row, idx):                                   # WO:1255
  set_operation_start_end_time(row, idx)                               # WO:1281
     idx == 0                          → row.planned_start_time = WO.planned_start_date
     previous row same sequence_id     → same planned_start_time as previous row (parallel)
     previous row has a sequence_id    → latest planned_end_time among rows with the previous row's sequence_id + gap
     else                              → previous row planned_end_time + gap
     row.planned_end_time = start + row.time_in_mins
     start == end → throw "Capacity Planning Error, planned start time can not be same as end time"
  jc = create_job_card(WO, row, auto_create=True, enable_capacity_planning=enable)
  if enable:
     row.planned_start_time = jc.scheduled_time_logs[-1].from_time      # LAST slot  (BUG B10)
     row.planned_end_time   = jc.scheduled_time_logs[-1].to_time
     if date_diff(row.planned_end_time, WO.planned_start_date) > plan_days:   # whole days
         message_log.pop()      # drop the "Job card … created" alert
         throw CapacityError "Unable to find the time slot in the next {0} days for the operation {1}. Please increase the 'Capacity Planning For (Days)' in the {2}."
     row.db_update()

create_job_card(WO, row, enable_capacity_planning, auto_create):       # WO:3020
  doc = new Job Card: work_order, workstation_type, operation, workstation, operation_row_id = row.idx,
        posting_date = today, for_quantity = row.job_card_qty or WO.qty, operation_id = row.name, bom_no,
        project, company, sequence_id, hour_rate, serial_no,
        time_required = row.time_in_mins / WO.qty * qty,                # overwritten later by before_save
        source/target/wip warehouses, skip_material_transfer, backflush_from_wip_warehouse,
        finished_good, semi_fg_bom = row.bom_no, is_subcontracted
  if WO tracks SFG or (transfer against Job Card and not skip_transfer): doc.get_required_items()
  if WO tracks SFG: doc.set_secondary_items()
  if auto_create:
      doc.flags.ignore_mandatory = True
      if enable: doc.schedule_time_logs(row)                            # §3.3 — row is the WO OPERATION row
      doc.insert()                       # validate → before_save sets expected_* and time_required from slots
      msgprint alert "Job card {0} created"
  if enable: doc.db_set("status", "Open")   # "automatically added scheduling rows shouldn't change status to WIP"
```
The manual "Create Job Card" from a Work Order (`WO:2893 make_job_card`) calls `create_job_card(..., auto_create=True)` **without** `enable_capacity_planning` → those cards get no scheduled slots (CODE-ONLY).

With `disable_capacity_planning = 1`: cards are created with no scheduled slots, no expected dates, WO operation planned times are not saved (NULL in DB) but WO `planned_end_date` is still set from the in-memory continuous times (VERIFIED S11d: op 600 min → WO planned_end 2027-03-01 19:00, op planned None/None, card exp None, slots []).

### 3.2 Batch-size job cards (`WO:2954-2967`)

```
split_qty_based_on_batch_size(WO, row, qty):
  if not Operation.create_job_card_based_on_batch_size: row.batch_size = row.qty or WO.qty   # one card
  row.job_card_qty = row.batch_size
  if row.batch_size and qty >= row.batch_size: qty -= row.batch_size
  elif qty > 0: row.job_card_qty = qty; qty = 0            # last, smaller batch
  return qty
```
One card per batch, each for_quantity = batch. **Each batch card is scheduled with the WO operation's full `time_in_mins`** (schedule_time_logs uses `row.time_in_mins`, `JC:547`), so 4 batches of 250 of a 1000-minute operation book 4 × 1000 minutes and each card shows time_required 1000 (VERIFIED S11, **BUG B9**). Each batch card is chained after the previous one only because they overlap on the same workstation (all start from the same planned_start_time).

### 3.3 `schedule_time_logs(row)` (`JC:546-558`)

```
row.remaining_time_in_mins = row.time_in_mins
while row.remaining_time_in_mins > 0:
    args = {from_time: row.planned_start_time, to_time: row.planned_end_time,
            remaining_time_in_mins: row.remaining_time_in_mins}
    validate_overlap_for_workstation(args, row)     # §3.4: moves row.planned_start_time past clashes
    check_workstation_time(row)                     # §3.9: cuts slots into working hours, holidays, next day
```

### 3.4 `validate_overlap_for_workstation(args, row)` (`JC:560-583`)

```
data = get_overlap_for(args)                         # §3.5
if not self.workstation:                             # only Workstation Type given
    ws = get_workstations(self.workstation_type)     # all of that type, by creation (incl. disabled)
    if ws: self.workstation = ws[0]                  # first one, AFTER the first check
if not data: row.planned_start_time = args.from_time; return
args.planned_start_time = data.planned_start_time if data has it          # free workstation case
                          else data.to_time + mins_between_operations       # after the clashing slot
args.from_time = args.planned_start_time
args.to_time   = args.planned_start_time + row.remaining_time_in_mins
recurse validate_overlap_for_workstation(args, row)
```
The clash test always uses one **continuous wall-clock interval** [start, start + remaining minutes]; working hours and holidays are applied only afterwards.

### 3.5 `get_overlap_for(args, open_job_cards=None)` (`JC:366-400`)

```
logs  = get_time_logs(args, "Job Card Time Log")                                    # actual
logs += get_time_logs(args, "Job Card Scheduled Time", open_job_cards)              # planned
if not logs: return {}
logs sorted by to_time
capacity = Workstation.production_capacity (cached) or 1 if self.workstation else 1   # 0 → 1
if get_open_job_cards(args.employee): throw OverlapError
    "Employee {0} is currently working on another workstation. Please assign another employee."
if not has_overlap(capacity, logs): return {}
if not self.workstation and self.workstation_type and logs:
    if free := get_workstation_based_on_available_slot(logs):
        self.workstation = free.workstation; return free
return logs[0]                                       # the clashing slot that ends first
```

### 3.6 `get_time_logs(args, doctype, open_job_cards)` — which slots block (`JC:438-494`)

```
if args.remaining_time_in_mins and args.from_time >= args.to_time:
    args.to_time = args.from_time + remaining                       # fixes the stale planned_end_time
rows of <doctype> joined to Job Card where
   ( existing.from < new.from < existing.to )
or ( existing.from < new.to   < existing.to )
or ( existing.from >= new.from and existing.to <= new.to )        # touching ends do NOT clash
and row.name != args.name and card.name != args.parent and card.docstatus < 2
and (card.workstation_type == self.workstation_type   if self.workstation_type)
and (card.workstation      == self.workstation        if self.workstation)
if args.employee:
    scheduled: if not open_job_cards → return []      else card.name in open_job_cards
    actual   : row.employee == args.employee
actual    rows: card.docstatus < 2              (draft and submitted cards)
scheduled rows: card.docstatus == 0 AND card.total_time_in_mins == 0
ordered by to_time
```
Consequences (all VERIFIED): a submitted card's scheduled slot does **not** block (S10: B got 09:00 over submitted A's 09-11); a submitted card's actual time **does** block (S10: C pushed from 12:00 to 12:40 by A's actual 12:00-12:30); once a draft card has any actual time its scheduled slots stop blocking (S8: C placed 10:10-11:10 inside A's scheduled 09-11 after A logged 60 min); a cancelled card blocks nothing (CODE); an open log (no to_time) never matches (S9).

### 3.7 `has_overlap(capacity, logs)` — lane count (`JC:402-436`)

```
if capacity == 1 and logs: return True
sort logs by from_time
lanes = {1: logs[0].to_time}
for each next log L:
    put L in the first lane whose last to_time <= L.from_time (lane.to = L.to_time)
    else open a new lane = L.to_time
return len(lanes) >= capacity
```
Only logs that overlap the candidate interval are counted; the candidate itself is not. VERIFIED S1: capacity 1 → A 09-11, B 11:10-13:10, C 13:20-15:20; capacity 2 → A 09-11, B 09-11, C 11:10-13:10; capacity 3 → all 09-11; capacity 2 with A 09-10 and B 11-12 (sequential, 1 lane) → C 09-12 accepted; capacity 2 with A 09-11, B 10-12 → C (09:30, 60) moved to 11:10 (after the first-ending clash A); capacity 0 behaves as 1.

### 3.8 Workstation Type only — choosing a free workstation (`JC:519-544`, `workstation_type.py:53-58`)

```
get_workstations(type) = Workstation names with that type, ORDER BY creation   (no disabled filter)
time_slot_wise_busy_workstations(logs): {(from "%Y-%m-%d %H:%M", to): [workstations]} in log order
for each (slot, busy):
    free = sorted(all - busy)
    if free: return {workstation: free[0], planned_start_time: slot.from, to_time: slot.to}
return {}
```
VERIFIED S2 (type with X1, X2, cap 1): A → X1 09-11; B → X2 09-11; C (both busy) → falls back to the first workstation X1 at 11:10; D wanting 10:00 → X1 13:20 (X2 free from 11:10 but never considered).
Defects VERIFIED in S2 (§8): E wanting 10:30 was put on X4 **at 09:00**, before its own start (B5); a card with an explicit workstation but no workstation_type is invisible, so G double-booked X5 (B6); a disabled workstation is chosen (B7); in type mode the first check uses capacity 1, so a capacity-2 workstation took J after I (B8); a type with no workstations fails with "Workstation None not found" (DoesNotExistError, raw).

### 3.9 `check_workstation_time(row)` (`JC:585-643`)

```
ws = get_cached_doc("Workstation", self.workstation)
if not ws.working_hours or allow_overtime:                                    # JC:587
    if row.planned_end_time <= row.planned_start_time:
        row.planned_end_time = start + row.time_in_mins; remaining = 0
    else: remaining -= (planned_end - planned_start)
    update_time_logs(row); return                     # ONE continuous slot, holidays NOT checked
start_date = date(row.planned_start_time); start_time = time(row.planned_start_time)
new_date = ws.validate_workstation_holiday(start_date)                         # §3.10   JC:604
if new_date != start_date: row.planned_start_time = combine(new_date, start_time)   # JC:606-608, NO re-check (BUG B1)
for i, slot in enumerate(ws.working_hours):           # table order, 'enabled' ignored (B3, B4)
    s = combine(start_date, slot.start); e = combine(start_date, slot.end)
    if s <= row.planned_start_time <= e:
        mins = e - row.planned_start_time
        if mins > remaining: end = start + remaining; remaining = 0
        else:                end = start + mins;      remaining -= mins
        update_time_logs(row)                          # append slot (§3.11)
        if not last slot and remaining > 0:
            row.planned_start_time = combine(start_date, working_hours[i+1].start)   # NO overlap check (B2)
if remaining > 0:
    start_date += 1 day
    row.planned_start_time = combine(start_date, working_hours[0].start)      # next while-loop re-checks overlap
```
VERIFIED S3 (hours 09-13, 14-18): 600 min from Mon 09:00 → 09-13, 14-18, Tue 09-11; 2000 min → 8 slots to Fri 10:20; start 17:30 → 17:30-18:00 + next day 09:00-10:30; **start 13:30 (in the lunch gap), 07:00 (before shift) or 19:00 → whole job moved to next day 09:00** (the 14:00 slot of the same day is lost, B3); rows entered 14-18 then 09-13 → slots 03-01 09-13, 03-02 14-18, 03-02 09-11 (time goes backwards, B4); row 14-18 with enabled = 0 still used (B4).
S4 (allow_overtime = 1, hours 09-17): 600 min → one slot 09:00-19:00; a job wanting Sunday 22:00 (a holiday) → 22:00-00:00 on the holiday; S4 (no working hours): 600 min from Sat 20:00 → Sat 20:00 - Sun 06:00 (holiday ignored), next job 06:10-08:10.

### 3.10 Holidays — `Workstation.validate_workstation_holiday(date)` (`WS:204-215`)

```
if (no holiday_list or allow_production_on_holidays) and first call: return date
while date in [h.holiday_date for h in Holiday List rows]:   # get_cached_doc; half days count as full
    date += 1
return date
```
Only the date is moved; the time of day is kept. VERIFIED S4 (list with Sundays via "Add to Holidays", Tue 03-02 full, Wed 03-10 half): 960 min from Sat 03-06 → Sat 09-17 + Mon 09-17; wanting Sun 10:30 → Mon 10:30-12:30; wanting the half day → whole day skipped (Thu 09:00); Mon 16:00 120 min → Mon 16-17 + Wed 09-10 (Tue skipped); Sun 04-04 after the list's To Date → booked on that Sunday (no holidays exist beyond the list); `allow_production_on_holidays = 1` → booked on Sunday 03-07.

Not used: `WS:418-469` `check_if_within_operating_hours` / `is_within_operating_hours` / `check_workstation_for_holiday` (messages "Operation {0} longer than any available working hours in workstation {1}, break down the operation into multiple operations", "Workstation is closed on the following dates as per Holiday List: {0}") are never called anywhere in v16 (grep) — dead code.

### 3.11 Slots and expected dates

- `update_time_logs(row)` (`JC:732-741`): append `scheduled_time_logs` {from_time = row.planned_start_time, to_time = row.planned_end_time, completed_qty 0, time_in_mins = to − from}.
- `set_expected_and_actual_time` (`JC:928-952`, before_save): for scheduled_time_logs → expected_start_date = min(all from/to), expected_end_date = max, **time_required = Σ slot minutes**; for time_logs → actual_start_date = min, actual_end_date = max unless the LAST log is open (then actual_end_date = "" and stop), total_time_in_mins = Σ row minutes.

### 3.12 `validate_time_logs` — actual time (`JC:319-356`, every validate)

```
total_time_in_mins = 0; total_completed_qty = 0
for d in time_logs:
    if d.to_time and d.from_time > d.to_time: throw "Row {0}: From time must be less than to time"
    open_cards = get_open_job_cards(d.employee, workstation=self.workstation) if d.employee else []
    if clash := get_overlap_for(d, open_job_cards=open_cards):
        throw OverlapError "Row {0}: From Time and To Time of {1} is overlapping with {2}"   # {1}=this card, {2}=other card
    if from and to: d.time_in_mins = hours(to − from) × 60; total_time_in_mins += it
    if d.completed_qty and no sub_operations: total_completed_qty += d.completed_qty
round total_completed_qty; if called with save=True on a submitted card: db_set both totals
```
`get_open_job_cards(employee, workstation)` (`JC:496-517`): names of other **draft** cards having any `tabJob Card Time Log` row (time log **or employee-table row**) with that employee, optionally on that workstation. With employee None it returns [] (VERIFIED S8).

What is checked (all VERIFIED S8/S9 on a capacity-1 workstation):

| new actual log | other card has … | result |
|---|---|---|
| no employee | scheduled slot (draft, no actuals) overlapping | OverlapError "Row 1: From Time and To Time of SPEC-C-JC-002-B is overlapping with SPEC-C-JC-001-A" |
| employee E1 | same scheduled slot | **saved** — scheduled slots are ignored when the row has an employee (unless E1 has another open card on this workstation) |
| no employee | actual log (no employee) overlapping | OverlapError ("Row 2 … overlapping with …": row number = idx of the failing row) |
| employee E2 | actual log without employee overlapping | **saved** (B11) |
| E1 | E1's actual log on another card, same workstation | OverlapError "Employee HR-EMP-00003 is currently working on another workstation. Please assign another employee." |
| E2 | E1's overlapping actual log, same workstation, capacity 1 | **saved** — two operators run one capacity-1 machine at once (B11) |
| E1 | E1's overlapping actual log on another workstation | **saved** — one person on two machines at once (B12) |
| E1, 09:30-10:00 | E1's running log (no to_time) from 09:00 on another card | **saved** — open logs never clash (B13) |
| no employee | capacity 2, two actual logs already 09-10 | 3rd → OverlapError; 2nd accepted |
| from 16:00 to 15:00 | — | "Row 3: From time must be less than to time" |

Time Log row rules: from_time and to_time allow_on_submit; completed_qty default 0, non_negative; time_in_mins computed only when both times are set (float noise e.g. 40.00002, VERIFIED S14); `operation` (Sub Operation) is no_copy. Several employees on one log period each get their own row, so `total_time_in_mins` counts labour minutes (2 operators × 30 min = 60, VERIFIED S14).

### 3.13 Runtime actions — internals (`JC:1343-1369`, `1541-1595`, `1619-1705`)

```
add_time_logs(**kw):
  if not kw.employees and kw.to_time:         # close all open rows
      for row in time_logs with from_time and no to_time: to_time, time_in_mins, completed_qty → row.db_update()
  else: add_time_logs_for_employess(kw)
  validate_time_logs(save=True); save()

add_time_logs_for_employess(kw):
  for emp in kw.employees:
     from_time and no to_time  → append open row (completed_qty = kw.qty if given), db_update, db_set status "Work In Progress"
     no from, no to, completed_qty given → set completed_qty on all rows of that employee
     else (closing)            → for this employee's open rows: to_time, time_in_mins, operation = sub_operation,
                                  completed_qty = kw.completed_qty only if emp is the LAST in kw.employees
     set_status(update_status = (not a start))
validate_docstatus(): docstatus 2 → "Cancelled Job Card cannot be processed."; 1 → "Submitted Job Card cannot be processed." (VERIFIED S14)
```
VERIFIED S14 sequence (for_quantity 10): start E1+E2 09:05 → 2 open rows, status Work In Progress, workstation Production; pause 09:35 → rows closed 30 min each, is_paused 1, status On Hold, workstation Idle, total 60; resume 10:00 → 2 new open rows, WIP, Production; complete qty 8 loss 2 @10:40 → rows closed, E2's row qty 8, total_completed 8, loss 2, status still WIP; submit → Completed, workstation Off; start on submitted → "Submitted Job Card cannot be processed."

### 3.14 Status logic

**Job Card `set_status`** (`JC:1257-1303`), evaluated in this order (later wins):
```
status = {0: Open, 1: Submitted, 2: Cancelled}[docstatus]
if finished_good and submitted:
    Completed if manufactured_qty + process_loss_qty >= for_quantity − pending_qty
    elif transferred_qty > 0 or skip_material_transfer: Work In Progress
if draft and time_logs: Work In Progress
if not tracking SFG and docstatus < 2:
    if items (read from DB):  all transferred_qty >= required_qty → Material Transferred
                              any transferred_qty > 0           → Partially Transferred
    elif for_quantity <= transferred_qty: Material Transferred
    if time_logs: Work In Progress
    if submitted and (for − pending <= total_completed + loss or no items): Completed
if is_paused: On Hold
if update_status: db_set(status)
if workstation: update_workstation_status()
```
VERIFIED: S14 items 0/10 → Open, 4/10 → Partially Transferred, 10/10 → Material Transferred, + paused → On Hold; a submitted card without items is always Completed. `create_job_card` forces Open after scheduling.
Status values: Open, Work In Progress, Partially Transferred, Material Transferred, On Hold, Submitted, Cancelled, Completed.

**Workstation status from Job Cards** (`update_workstation_status`, `JC:1597-1617`):
```
map = {Open: Off, Work In Progress: Production, Completed: Off, On Hold: Idle}
cards = draft cards on this workstation with status != Completed ORDER BY status DESC   # read from DB
none → Off; else status = map[first card's status]
```
Alphabetical DESC order means Work In Progress > Partially Transferred > Open > On Hold > Material Transferred. VERIFIED: S14 creating an Open card → Off, start → Production, pause → Idle, submit → Off; S15 a card in Material Transferred → workstation status **None** (B15); Material Transferred + On Hold → Idle. Because the query reads the DB before the save is written, a plain save lags one step (S14: `Workstation.start_job` left status Off although the card became WIP, B16). A Workstation with `disabled = 1` is forced to Off on save (VERIFIED S17).

**Sub-operation status** (`update_sub_operation_status`, `JC:689-730`): per sub-operation over time logs with `operation` = it: status "Work In Progress" if a log has no minutes else "Complete"; "Pause" if card On Hold; completed_time = Σ minutes / number of distinct employees; completed_qty = Σ qty / number of distinct employees; a row already Complete stays Complete; sub-ops without logs → Pending, 0, 0. VERIFIED S15: Sub1 done by E1+E2 with qty 10 → Sub1 Complete, completed_qty **5**, completed_time 20 (B17); after Sub2 qty 9 and a save → total_completed_qty = min(5, 9) = 5.

### 3.15 Submit / cancel effects on the Work Order (`JC:966-1097`)

```
update_work_order():
  if corrective and not add_corrective_operation_cost_in_finished_good_valuation: return
  sums over SUBMITTED non-corrective cards of this WO operation: completed, minutes, loss, pending
  corrective → WO.corrective_operation_cost = Σ (minutes/60 × hour_rate) of submitted corrective cards; recompute cost; save
  else → (on cancel) validate_produced_quantity; set WO operation completed_qty, process_loss_qty, pending_qty,
         actual_operation_time, actual_start_time = min(log from), actual_end_time = max(log to),
         workstation/hour_rate if the card's workstation differs; WO.update_operation_status, cost, actual dates,
         (SFG) process loss; WO.status = "In Process" if any time data; save
```
After `cancel`, the card's own `status` column is **not** rewritten (on_cancel computes "Cancelled" in memory only): VERIFIED S10 — cancelled card still shows Completed in the DB (B14). (The list indicator uses that column.)

### 3.17 Corrective Job Card (`JC:2029-2058`)
`make_corrective_job_card(source_name, operation, for_operation)`: maps the whole source card → new Job Card with for_job_card = source, is_corrective_job_card 1, operation = corrective operation, for_operation; clears time_logs, employee, items, sub_operations; re-adds sub-operations of the new operation and required items (all WO items, because corrective). Returned unsaved. VERIFIED S15: result has workstation, for_quantity (10) and work_order copied, hour_rate 0, **and the source card's scheduled_time_logs copied (1 slot)** (B18). Button shown only on submitted, non-corrective cards without finished_good (JS). Corrective cards are skipped by sequence checks; their cost goes to the WO only with the setting.

### 3.18 Material for the card
Material Request / Material Transfer mapping as in §2.7; transfers update Job Card Item transferred_qty from submitted "Material Transfer for Manufacture" entries (over-transfer blocked unless `job_card_excess_transfer`: "Row #{0}: Cannot transfer more than Required Qty {1} for Item {2} against Job Card {3}" title "Excess Transfer"), card `transferred_qty` = Σ fg_completed_qty of those entries, then status recomputed. (CODE-ONLY; statuses VERIFIED via item rows in S14.)

## 4. Doctype: Workstation

### 4.1 Fields

**Workstation** (`manufacturing/doctype/workstation/workstation.json`)

Meta: autoname=`field:workstation_name`, naming_rule=`By fieldname`, track_changes=`1`, sort_field=`creation`, sort_order=`ASC`, allow_rename=`1`, quick_entry=`1`, allow_import=`1`, document_type=`Setup`, image_field=`on_status_image`, show_name_in_global_search=`1`

| # | fieldname | label | type | options | default | reqd | ro | hidden | depends_on / mandatory_depends_on / read_only_depends_on | aos | list | other |
|---|---|---|---|---|---|---|---|---|---|---|---|---|
| 1 | `dashboard_tab` | Job Cards | Tab Break |  |  |  |  |  | dep: `eval:!doc.__islocal` |  |  |  |
| 2 | `section_break_mqqv` |  | Section Break |  |  |  |  |  |  |  |  |  |
| 3 | `workstation_dashboard` | Workstation Dashboard | HTML |  |  |  |  |  |  |  |  |  |
| 4 | `details_tab` | Details | Tab Break |  |  |  |  |  |  |  |  |  |
| 5 | `workstation_name` | Workstation Name | Data |  |  | 1 |  |  |  |  | 1 | unique=1 |
| 6 | `workstation_type` | Workstation Type | Link | Workstation Type |  |  |  |  |  |  |  | bold=1 |
| 7 | `plant_floor` | Plant Floor | Link | Plant Floor |  |  |  |  |  |  |  |  |
| 8 | `disabled` | Disabled | Check |  | 0 |  |  |  |  |  |  |  |
| 9 | `column_break_3` |  | Column Break |  |  |  |  |  |  |  |  |  |
| 10 | `production_capacity` | Job Capacity | Int |  | 1 | 1 |  |  |  |  |  | desc: "Run parallel job cards in a workstation"; non_negative=1 |
| 11 | `warehouse` | Warehouse | Link | Warehouse |  |  |  |  |  |  |  |  |
| 12 | `workstation_status_tab` | Workstation Status | Tab Break |  |  |  |  |  |  |  |  |  |
| 13 | `status` | Status | Select | Production ⏎ Off ⏎ Idle ⏎ Problem ⏎ Maintenance ⏎ Setup |  |  |  |  |  |  | 1 |  |
| 14 | `column_break_glcv` |  | Column Break |  |  |  |  |  |  |  |  |  |
| 15 | `illustration_section` | Status Illustration | Section Break |  |  |  |  |  |  |  |  |  |
| 16 | `on_status_image` | Active Status | Attach Image |  |  |  |  |  |  |  |  |  |
| 17 | `column_break_etmc` |  | Column Break |  |  |  |  |  |  |  |  |  |
| 18 | `off_status_image` | Inactive Status | Attach Image |  |  |  |  |  |  |  |  |  |
| 19 | `over_heads` | Operating Costs | Tab Break |  |  |  |  |  |  |  |  |  |
| 20 | `section_break_auzm` | Operating Costs (Per Hour) | Section Break |  |  |  |  |  |  |  |  |  |
| 21 | `workstation_costs` | Operating Components Cost | Table | Workstation Cost |  |  |  |  |  |  |  |  |
| 22 | `section_break_11` |  | Section Break |  |  |  |  |  |  |  |  |  |
| 23 | `hour_rate` | Net Hour Rate | Currency |  |  |  | 1 |  |  |  |  | desc: "per hour" |
| 24 | `workstaion_description` | Description | Tab Break |  |  |  |  |  |  |  |  | collapsible=1 |
| 25 | `description` | Description | Text |  |  |  |  |  |  |  | 1 |  |
| 26 | `working_hours_section` | Working Hours | Tab Break |  |  |  |  |  |  |  |  |  |
| 27 | `holiday_list` | Holiday List | Link | Holiday List |  |  |  |  |  |  |  |  |
| 28 | `working_hours` | Working Hours | Table | Workstation Working Hour |  |  |  |  |  |  |  |  |
| 29 | `total_working_hours` | Total Working Hours | Float |  |  |  |  |  |  |  |  |  |
| 30 | `connections_tab` | Connections | Tab Break |  |  |  |  |  |  |  |  | show_dashboard=1 |

Permissions:

| role | permlevel | select | read | write | create | delete | submit | cancel | amend | report | export | import | print | email | share | if_owner |
|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|
| Manufacturing User | 0 |  | 1 | 1 | 1 | 1 |  |  |  | 1 |  |  | 1 | 1 | 1 |  |

**Workstation Working Hour** (`manufacturing/doctype/workstation_working_hour/workstation_working_hour.json`)

Meta: istable=`1`, sort_field=`creation`, sort_order=`DESC`, editable_grid=`1`

| # | fieldname | label | type | options | default | reqd | ro | hidden | depends_on / mandatory_depends_on / read_only_depends_on | aos | list | other |
|---|---|---|---|---|---|---|---|---|---|---|---|---|
| 1 | `start_time` | Start Time | Time |  |  | 1 |  |  |  |  | 1 |  |
| 2 | `hours` | Hours | Float |  |  |  | 1 |  |  |  |  |  |
| 3 | `column_break_2` |  | Column Break |  |  |  |  |  |  |  |  |  |
| 4 | `end_time` | End Time | Time |  |  | 1 |  |  |  |  | 1 |  |
| 5 | `enabled` | Enabled | Check |  | 1 |  |  |  |  |  | 1 |  |

**Workstation Cost** (`manufacturing/doctype/workstation_cost/workstation_cost.json`)

Meta: istable=`1`, sort_field=`creation`, sort_order=`DESC`, allow_rename=`1`, editable_grid=`1`

| # | fieldname | label | type | options | default | reqd | ro | hidden | depends_on / mandatory_depends_on / read_only_depends_on | aos | list | other |
|---|---|---|---|---|---|---|---|---|---|---|---|---|
| 1 | `operating_component` | Operating Component | Link | Workstation Operating Component |  | 1 |  |  |  |  | 1 |  |
| 2 | `operating_cost` | Operating Cost | Currency |  |  | 1 |  |  |  |  | 1 |  |

Meta extra: `hide_toolbar: 1`, icon `icon-wrench`. Status has no default (new ones are NULL until a Job Card or the user sets it; Plant Floor's "Create Workstation" pre-sets Off).

### 4.2 Naming, permissions, list, connections
- Name = `workstation_name` (unique), rename allowed, quick entry, import allowed.
- Permissions: Manufacturing User only (read, write, create, delete, report, print, email, share).
- List (`workstation_list.js`): add_fields status; indicator Production green, Off gray, Idle gray, Problem red, Maintenance yellow, Setup blue; filter `status,=,<status>`. In list: workstation_name, status, description.
- Connections (`workstation_dashboard.py`, fieldname `workstation`): **Master**: BOM, Routing, Operation; **Transaction**: Work Order, Job Card; create buttons disabled for all five.

### 4.3 Client (`workstation.js`)
- refresh: sidebar image = on_status_image when status Production else off_status_image; render the **Job Cards tab** (WorkstationDashboard).
- onload (new): `get_default_holiday_list()` → Company.default_holiday_list of the user's default company → holiday_list.
- `workstation_type` change → server `set_data_based_on_workstation_type` (copies the type's Workstation Cost rows into workstation_costs, only if the type has rows) → refresh.
- Tour texts: Workstation Name "You can set it as a machine name or operation type. For example, stiching machine 12"; Production Capacity "No. of parallel job cards which can be allowed on this workstation. Example: 2 would mean this workstation can process production for two Work Orders at a time."; Holiday List "A Holiday List can be added to exclude counting these days for the Workstation."; Working Hours "Under Working Hours table, you can add start and end times for a Workstation. For example, a Workstation may be active from 9 am to 1 pm, then 2 pm to 5 pm. You can also specify the working hours based on shifts. While scheduling a Work Order, the system will check for the availability of the Workstation based on the working hours specified."
- **Job Cards tab** (`get_job_cards(workstation)` + `workstation_job_card.html`):
  - Two scan fields (Data, Barcode, placeholder "Scan Job Card Qrcode"): **Start Job** → `validate_job_card(card, "Open")` → start dialog; **Complete Job** → `validate_job_card(card, "Work In Progress")` → complete dialog. `validate_job_card` errors: "The job card {0} is in {1} state and you cannot start it again." / "The job card {0} is in {1} state and you cannot complete." (VERIFIED S14); returns for_quantity.
  - Up to 10 cards: workstation = this, not subcontracted, docstatus < 2, status not in (Completed, Stopped), ordered by expected_start_date, expected_end_date. Row: card link with indicator (status "Open" displayed as **"Not Started"**; colour map Pending blue, In Process yellow, Submitted blue, Open gray, Closed green, Work In Progress orange, else blue — so Not Started shows blue), item (finished_good or production_item), qty + UOM, operation link, timer HH:MM:SS, buttons Start / Resume / Pause / Complete, and a ⋮ menu with **Transfer Materials**. VERIFIED S14: open card D listed as ('Not Started','blue'); completed cards not listed.
  - Button visibility: if for + loss > completed and (skip transfer or transferred ≥ for + loss or no finished_good): no logs → Start; paused → Resume; else if for − manufactured > 0 → Pause + Complete (enabled). Otherwise all hidden/disabled.
  - Start → dialog: Start Time (Datetime, default now), Employee (Link; adding one appends to the table), Employees table (cannot add/delete rows; pre-filled with the logged-in user's Employee) → `update_job_card(card, "start_timer", start_time, employees)`.
  - Pause/Resume → `update_job_card(…, "pause_job"/"resume_job", end_time/start_time = now)`.
  - Complete → prompt "Enter Value", button "Submit", field "Completed Quantity" (reqd, default for_quantity); qty ≤ 0 → "Quantity should be greater than 0"; → `update_job_card(…, "complete_job_card", qty, end_time = now, auto_submit = 1)` → the card is completed and **submitted** in one click (VERIFIED S14: status Completed, docstatus 1).
  - Transfer Materials → `get_raw_materials(card)` → dialog "Raw Materials" (Warehouse read-only, Skip Material Transfer read-only, table Item Code / UOM / "Reqired Qty" [sic] / Transferred Qty / Available Qty (Bin actual_qty in source, or WIP when skip+backflush) / Available check) → primary **Make Transfer Entry** → `job_card.make_stock_entry`. No items → "This Job Card has no raw materials to transfer."
  - `update_job_card(job_card, method, **kw)` only allows start_timer, pause_job, resume_job, complete_job_card; else PermissionError "Method {0} is not allowed to be run on a Job Card." title "Not Allowed" (VERIFIED S14).

### 4.4 Server (`workstation.py`)
- validate: `validate_duplicate_operating_component` → "Duplicate Operating Component {0} found in Operating Components".
- before_save: if workstation_type changed → copy type costs; `set_hour_rate` = Σ workstation_costs.operating_cost; `set_total_working_hours`: each row start ≥ end → "Row #{0}: Start Time must be before End Time" (VERIFIED S3, also blocks night shifts 22:00-06:00); row.hours = end − start; total_working_hours = Σ (VERIFIED S3: 4+4 = 8; disabled rows still counted); `disabled_workstation`: disabled → status Off.
- on_update: `validate_overlap_for_operation_timings` (rows read from DB): "Row #{0}: Timings conflicts with row {1}" (OverlapError; VERIFIED S3 with 09-13 and 12-15; because it uses BETWEEN, touching rows 09-13 and 13-17 also conflict — VERIFIED s18, B23); `update_bom_operation`: for Routings using the workstation, `tabBOM Operation` hour_rate and operating_cost = rate × time/60 for parents found by `parenttype = 'routing'` (CODE); if plant_floor and status changed → realtime `update_workstation_status` to the Plant Floor page.
- Whitelisted: `set_data_based_on_workstation_type`, `start_job(job_card, from_time, employee)` (append a log with that employee, save), `complete_job(job_card, qty, to_time)` (close all open logs with that qty, save, **submit**) (VERIFIED S14), module `get_job_cards`, `get_raw_materials`, `get_default_holiday_list(company)`, `get_workstations(**filters)` (Plant Floor), `update_job_card`, `validate_job_card`.
- `validate_workstation_holiday` §3.10.

## 5. Doctype: Workstation Type

**Workstation Type** (`manufacturing/doctype/workstation_type/workstation_type.json`)

Meta: autoname=`field:workstation_type`, naming_rule=`By fieldname`, track_changes=`1`, sort_field=`creation`, sort_order=`ASC`, allow_rename=`1`, quick_entry=`1`, allow_import=`1`, document_type=`Setup`, default_view=`List`, show_name_in_global_search=`1`

| # | fieldname | label | type | options | default | reqd | ro | hidden | depends_on / mandatory_depends_on / read_only_depends_on | aos | list | other |
|---|---|---|---|---|---|---|---|---|---|---|---|---|
| 1 | `workstation_type` | Workstation Type | Data |  |  | 1 |  |  |  |  | 1 | unique=1 |
| 2 | `section_break_auzm` | Operating Costs (Per Hour) | Section Break |  |  |  |  |  |  |  |  |  |
| 3 | `workstation_costs` | Operating Components Cost | Table | Workstation Cost |  |  |  |  |  |  |  |  |
| 4 | `section_break_8` |  | Section Break |  |  |  |  |  |  |  |  |  |
| 5 | `hour_rate` | Net Hour Rate | Currency |  |  |  | 1 |  |  |  |  | desc: "per hour" |
| 6 | `description_tab` | Description | Tab Break |  |  |  |  |  |  |  |  | collapsible=1 |
| 7 | `description` | Description | Small Text |  |  |  |  |  |  |  | 1 |  |

Permissions:

| role | permlevel | select | read | write | create | delete | submit | cancel | amend | report | export | import | print | email | share | if_owner |
|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|
| Manufacturing User | 0 |  | 1 | 1 | 1 | 1 |  |  |  | 1 |  |  | 1 | 1 | 1 |  |

Name = workstation_type (unique). Permissions: Manufacturing User. validate: duplicate operating component (same message as Workstation); before_save: hour_rate = Σ costs. `get_workstations(type)` (`workstation_type.py:53`) — used by scheduling (§3.8), returns workstations of the type ordered by creation, **including disabled ones**. No JS behaviour. In scheduling, cards matched by `workstation_type` only see other cards that also carry that type (B6).

## 6. Doctype: Operation (and Sub Operation)

**Operation** (`manufacturing/doctype/operation/operation.json`)

Meta: autoname=`Prompt`, naming_rule=`Set by user`, track_changes=`1`, sort_field=`creation`, sort_order=`DESC`, allow_rename=`1`, quick_entry=`1`, allow_import=`1`, document_type=`Setup`

| # | fieldname | label | type | options | default | reqd | ro | hidden | depends_on / mandatory_depends_on / read_only_depends_on | aos | list | other |
|---|---|---|---|---|---|---|---|---|---|---|---|---|
| 1 | `workstation` | Default Workstation | Link | Workstation |  |  |  |  |  |  | 1 | in_standard_filter=1 |
| 2 | `data_2` |  | Column Break |  |  |  |  |  |  |  |  |  |
| 3 | `is_corrective_operation` | Is Corrective Operation | Check |  | 0 |  |  |  |  |  |  |  |
| 4 | `job_card_section` | Job Card | Section Break |  |  |  |  |  |  |  |  | collapsible=1 |
| 5 | `create_job_card_based_on_batch_size` | Create Job Card based on Batch Size | Check |  | 0 |  |  |  |  |  |  |  |
| 6 | `quality_inspection_template` | Quality Inspection Template | Link | Quality Inspection Template |  |  |  |  |  |  |  |  |
| 7 | `column_break_6` |  | Column Break |  |  |  |  |  |  |  |  |  |
| 8 | `batch_size` | Batch Size | Int |  | 1 |  |  |  | dep: `create_job_card_based_on_batch_size`; mand: `create_job_card_based_on_batch_size` |  |  | non_negative=1 |
| 9 | `sub_operations_section` | Sub Operations | Section Break |  |  |  |  |  |  |  |  | collapsible=1 |
| 10 | `sub_operations` |  | Table | Sub Operation |  |  |  |  |  |  |  |  |
| 11 | `total_operation_time` | Total Operation Time | Float |  |  |  | 1 |  |  |  |  | desc: "Time in mins." |
| 12 | `section_break_4` | Operation Description | Section Break |  |  |  |  |  |  |  |  | collapsible=1 |
| 13 | `description` | Description | Text |  |  |  |  |  |  |  |  | in_preview=1 |

Permissions:

| role | permlevel | select | read | write | create | delete | submit | cancel | amend | report | export | import | print | email | share | if_owner |
|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|
| Manufacturing User | 0 |  | 1 | 1 | 1 | 1 |  |  |  |  | 1 | 1 |  |  | 1 |  |
| Manufacturing Manager | 0 |  | 1 | 1 | 1 | 1 |  |  |  | 1 | 1 | 1 |  |  | 1 |  |

**Sub Operation** (`manufacturing/doctype/sub_operation/sub_operation.json`)

Meta: istable=`1`, track_changes=`1`, sort_field=`creation`, sort_order=`DESC`, quick_entry=`1`, editable_grid=`1`

| # | fieldname | label | type | options | default | reqd | ro | hidden | depends_on / mandatory_depends_on / read_only_depends_on | aos | list | other |
|---|---|---|---|---|---|---|---|---|---|---|---|---|
| 1 | `operation` | Operation | Link | Operation |  | 1 |  |  |  |  | 1 |  |
| 2 | `time_in_mins` | Operation Time | Float |  | 0 |  |  |  |  |  | 1 | desc: "Time in mins"; non_negative=1 |
| 3 | `column_break_5` |  | Column Break |  |  |  |  |  |  |  |  |  |
| 4 | `description` | Description | Small Text |  |  |  |  |  |  |  |  |  |

- Name: Prompt (set by user), rename, quick entry, import. Permissions: Manufacturing User (read, write, create, delete, export, import, share), Manufacturing Manager (+ report).
- validate: description defaults to name; `duplicate_sub_operation`: "The operation {0} can not add multiple times" (VERIFIED S15), "The operation {0} can not be the sub operation"; `total_operation_time` = Σ sub-operation time_in_mins (VERIFIED: 10 + 20 = 30).
- JS: sub_operations.operation excludes itself; tour texts (Operation Name "Enter a name for the Operation, for example, Cutting."; Default Workstation "Select the Default Workstation where the Operation will be performed. This will be fetched in BOMs and Work Orders."; Sub Operations "If an operation is divided into sub operations, they can be added here.").
- Connections: Manufacture — BOM, Work Order, Job Card.
- `create_job_card_based_on_batch_size` + `batch_size` (§3.2); `quality_inspection_template` fetched into the Job Card; `is_corrective_operation` used by the Corrective Job Card dialog.

## 7. Plant Floor, Visual Plant Floor page, Downtime Entry

### 7.1 Plant Floor

**Plant Floor** (`manufacturing/doctype/plant_floor/plant_floor.json`)

Meta: autoname=`field:floor_name`, naming_rule=`By fieldname`, sort_field=`creation`, sort_order=`DESC`, allow_rename=`1`, editable_grid=`1`, default_view=`List`

| # | fieldname | label | type | options | default | reqd | ro | hidden | depends_on / mandatory_depends_on / read_only_depends_on | aos | list | other |
|---|---|---|---|---|---|---|---|---|---|---|---|---|
| 1 | `workstations_tab` | Workstations | Tab Break |  |  |  |  |  | dep: `eval:!doc.__islocal` |  |  |  |
| 2 | `plant_dashboard` | Plant Dashboard | HTML |  |  |  |  |  |  |  |  |  |
| 3 | `stock_summary_tab` | Stock Summary | Tab Break |  |  |  |  |  | dep: `eval:!doc.__islocal && doc.warehouse` |  |  |  |
| 4 | `stock_summary` | Stock Summary | HTML |  |  |  |  |  |  |  |  |  |
| 5 | `details_tab` | Floor | Tab Break |  |  |  |  |  |  |  |  |  |
| 6 | `column_break_mvbx` |  | Column Break |  |  |  |  |  |  |  |  |  |
| 7 | `floor_name` | Floor Name | Data |  |  |  |  |  |  |  |  | unique=1 |
| 8 | `company` | Company | Link | Company |  |  |  |  |  |  |  |  |
| 9 | `warehouse` | Warehouse | Link | Warehouse |  |  |  |  |  |  |  |  |

Permissions:

| role | permlevel | select | read | write | create | delete | submit | cancel | amend | report | export | import | print | email | share | if_owner |
|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|
| System Manager | 0 |  | 1 | 1 | 1 | 1 |  |  |  | 1 | 1 |  | 1 | 1 | 1 |  |
| Manufacturing User | 0 | 1 |  |  |  |  |  |  |  |  |  |  |  |  |  |  |

- Name = floor_name. Permissions: System Manager full (no submit); Manufacturing User **select only**. `hide_toolbar`.
- JS: warehouse query is_group 0, company = doc.company (no company → "Please select Company first"); refresh: stock dashboard (if warehouse), workstation dashboard, realtime listener; saved docs: button **Create Workstation** (primary) → quick entry Workstation with plant_floor = this, status Off; `disable_save()`.
- **Workstations tab**: `VisualPlantFloor` cards from `workstation.get_workstations(plant_floor=…)`: enabled workstations on the floor, ordered creation, workstation_type, name; card = status pill (colour map Production green, Off gray, Idle gray, Problem red, Maintenance yellow, Setup blue), image (on_status_image when Production, else off_status_image, greyed `workstation-off`), else 2-letter abbreviation; click opens the Workstation. Realtime `update_workstation_status` repaints a card when a workstation's status changes. VERIFIED S17 (Production green, Problem red + workstation-off, disabled excluded, no floor → []).
- **Stock Summary tab** (`get_stock_summary(warehouse, start, item_code, item_group)`): 20 Bin rows of the floor warehouse ordered by actual_qty desc, filters Item and Item Group; per row: image/abbr, item link + name, Actual Qty, Reserved Stock, bar "Reserved Qty" (= reserved + reserved for production + reserved for subcontract), bar actual with "(pending)" where pending = max(projected + all reserved − actual, 0); buttons **Add** (dialog "Add Stock": For Item, Quantity reqd → Material Receipt into the floor warehouse) and **Move** (dialog "Move Stock": + To Warehouse reqd, non-group, same company → Material Transfer); "Quantity is required"; `make_stock_entry` returns an unsaved Stock Entry and opens it (VERIFIED S17).
- **Visual Plant Floor page** (`/app/visual-plant-floor`, roles Manufacturing User, Manufacturing Manager, Operator): filters Plant Floor (reqd), Machine Type (Workstation Type), Machine (filtered by type), Status (Production/Off/Idle/Problem/Maintenance/Setup); menu Refresh.
- Plant Floor shows status only; it has no schedule, load or capacity view.

### 7.2 Downtime Entry

**Downtime Entry** (`manufacturing/doctype/downtime_entry/downtime_entry.json`)

Meta: autoname=`naming_series:`, track_changes=`1`, title_field=`workstation`, sort_field=`creation`, sort_order=`DESC`, quick_entry=`1`, editable_grid=`1`, allow_import=`1`

| # | fieldname | label | type | options | default | reqd | ro | hidden | depends_on / mandatory_depends_on / read_only_depends_on | aos | list | other |
|---|---|---|---|---|---|---|---|---|---|---|---|---|
| 1 | `naming_series` | Naming Series | Select | DT- |  | 1 |  |  |  |  |  |  |
| 2 | `workstation` | Workstation / Machine | Link | Workstation |  | 1 |  |  |  |  |  |  |
| 3 | `operator` | Operator | Link | Employee |  | 1 |  |  |  |  | 1 |  |
| 4 | `column_break_4` |  | Column Break |  |  |  |  |  |  |  |  |  |
| 5 | `from_time` | From Time | Datetime |  |  | 1 |  |  |  |  | 1 |  |
| 6 | `to_time` | To Time | Datetime |  |  | 1 |  |  |  |  | 1 |  |
| 7 | `downtime` | Downtime | Float |  |  |  | 1 |  |  |  |  | desc: "In Mins" |
| 8 | `downtime_reason_section` | Downtime Reason | Section Break |  |  |  |  |  |  |  |  |  |
| 9 | `stop_reason` | Stop Reason | Select |  ⏎ Excessive machine set up time ⏎ Unplanned machine maintenance ⏎ On-machine press checks ⏎ Machine operator errors ⏎ Machine malfunction ⏎ Electricity down ⏎ Other |  | 1 |  |  |  |  |  |  |
| 10 | `column_break_9` |  | Column Break |  |  |  |  |  |  |  |  |  |
| 11 | `remarks` | Remarks | Text |  |  |  |  |  |  |  |  |  |

Permissions:

| role | permlevel | select | read | write | create | delete | submit | cancel | amend | report | export | import | print | email | share | if_owner |
|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|
| System Manager | 0 |  | 1 | 1 | 1 | 1 |  |  |  | 1 | 1 |  | 1 | 1 | 1 |  |
| Manufacturing User | 0 |  | 1 | 1 | 1 | 1 |  |  |  | 1 | 1 |  | 1 | 1 | 1 |  |
| Manufacturing Manager | 0 |  | 1 | 1 | 1 | 1 |  |  |  | 1 | 1 |  | 1 | 1 | 1 |  |

- Naming series `DT-`; title = workstation. Permissions: System Manager, Manufacturing User, Manufacturing Manager (read, write, create, delete, report, export, print, email, share). No list/JS behaviour.
- validate: `downtime = hours(to − from) × 60` (minutes). No check that To > From: a reversed entry saves with −180 (VERIFIED S12, B19).
- **Downtime does not affect scheduling** — nothing in scheduling reads Downtime Entry or Workstation status (VERIFIED S12: 09:00-12:00 downtime + status Maintenance, a job wanting 09:00 was booked 09:00-11:00).

## 8. Holiday List (setup) and Holiday

**Holiday List** (`setup/doctype/holiday_list/holiday_list.json`)

Meta: autoname=`field:holiday_list_name`, naming_rule=`By fieldname`, sort_field=`creation`, sort_order=`DESC`, allow_rename=`1`, allow_import=`1`, document_type=`Setup`

| # | fieldname | label | type | options | default | reqd | ro | hidden | depends_on / mandatory_depends_on / read_only_depends_on | aos | list | other |
|---|---|---|---|---|---|---|---|---|---|---|---|---|
| 1 | `holiday_list_name` | Holiday List Name | Data |  |  | 1 |  |  |  |  |  | unique=1 |
| 2 | `from_date` | From Date | Date |  |  | 1 |  |  |  |  | 1 |  |
| 3 | `to_date` | To Date | Date |  |  | 1 |  |  |  |  | 1 |  |
| 4 | `column_break_4` |  | Column Break |  |  |  |  |  |  |  |  |  |
| 5 | `total_holidays` | Total Holidays | Float |  |  |  | 1 |  |  |  | 1 | precision=1 |
| 6 | `add_weekly_holidays` | Add Weekly Holidays | Section Break |  |  |  |  |  | dep: `eval: doc.from_date && doc.to_date` |  |  | collapsible=1 |
| 7 | `weekly_off` | Weekly Off | Select |  ⏎ Sunday ⏎ Monday ⏎ Tuesday ⏎ Wednesday ⏎ Thursday ⏎ Friday ⏎ Saturday |  |  |  |  |  |  |  | no_copy=1; print_hide=1; in_standard_filter=1; report_hide=1 |
| 8 | `get_weekly_off_dates` | Add to Holidays | Button | get_weekly_off_dates |  |  |  |  |  |  |  |  |
| 9 | `column_break_euok` |  | Column Break |  |  |  |  |  |  |  |  |  |
| 10 | `is_half_day` | Is Half Day | Check |  | 0 |  |  |  |  |  |  |  |
| 11 | `add_local_holidays` | Add Local Holidays | Section Break |  |  |  |  |  | dep: `eval: doc.from_date && doc.to_date` |  |  | collapsible=1 |
| 12 | `country` | Country | Autocomplete |  |  |  |  |  |  |  |  |  |
| 13 | `subdivision` | Subdivision | Autocomplete |  |  |  |  |  | dep: `country` |  |  |  |
| 14 | `get_local_holidays` | Add to Holidays | Button | get_local_holidays |  |  |  |  |  |  |  |  |
| 15 | `holidays_section` | Holidays | Section Break |  |  |  |  |  |  |  |  |  |
| 16 | `holidays` | Holidays | Table | Holiday |  |  |  |  |  |  |  |  |
| 17 | `clear_table` | Clear Table | Button | clear_table |  |  |  |  |  |  |  |  |
| 18 | `section_break_9` |  | Section Break |  |  |  |  |  |  |  |  |  |
| 19 | `color` | Color | Color |  |  |  |  |  |  |  |  | print_hide=1 |

Permissions:

| role | permlevel | select | read | write | create | delete | submit | cancel | amend | report | export | import | print | email | share | if_owner |
|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|
| HR Manager | 0 |  | 1 | 1 | 1 | 1 |  |  |  | 1 |  |  | 1 | 1 | 1 |  |
| HR User | 0 | 1 |  |  |  |  |  |  |  |  |  |  |  |  |  |  |
| Accounts Manager | 0 | 1 |  |  |  |  |  |  |  |  |  |  |  |  |  |  |
| Manufacturing User | 0 | 1 |  |  |  |  |  |  |  |  |  |  |  |  |  |  |
| Projects Manager | 0 | 1 |  |  |  |  |  |  |  |  |  |  |  |  |  |  |
| Projects User | 0 | 1 |  |  |  |  |  |  |  |  |  |  |  |  |  |  |
| Sales Manager | 0 | 1 |  |  |  |  |  |  |  |  |  |  |  |  |  |  |

**Holiday** (`setup/doctype/holiday/holiday.json`)

Meta: istable=`1`, sort_field=`creation`, sort_order=`ASC`, editable_grid=`1`, document_type=`Setup`

| # | fieldname | label | type | options | default | reqd | ro | hidden | depends_on / mandatory_depends_on / read_only_depends_on | aos | list | other |
|---|---|---|---|---|---|---|---|---|---|---|---|---|
| 1 | `holiday_date` | Date | Date |  |  | 1 |  |  |  |  | 1 | columns=2 |
| 2 | `column_break_2` |  | Column Break |  |  |  |  |  |  |  |  |  |
| 3 | `weekly_off` | Weekly Off | Check |  | 0 |  |  |  |  |  |  | columns=2 |
| 4 | `section_break_4` |  | Section Break |  |  |  |  |  |  |  |  |  |
| 5 | `description` | Description | Text Editor |  |  | 1 |  |  |  |  | 1 | columns=3 |
| 6 | `is_half_day` | Is Half Day | Check |  | 0 |  |  |  |  |  | 1 | in_preview=1; columns=2 |

- Name = holiday_list_name. Permissions: HR Manager full; HR User, Accounts Manager, Manufacturing User, Projects Manager, Projects User, Sales Manager **select only**.
- Connections: Company (default_holiday_list), Employee, Workstation; Service Level Agreement.
- validate: `validate_days` — "To Date cannot be before From Date"; each holiday outside the range → "The holiday on {0} is not between From Date and To Date" (VERIFIED S4); `update_total_holidays` (half day = 0.5); `validate_duplicate_date` → "Holiday Date {0} added multiple times" (VERIFIED s18; compares raw values, so a string and a date object of the same day slip through in server-side code); `sort_holidays` by date and renumber idx (VERIFIED S4).
- Buttons (Button fields calling doc methods): **Add to Holidays** (weekly) → `get_weekly_off_dates`: no weekly_off → "Please select weekly off day" (VERIFIED); adds every date of that weekday from From Date to To Date not already present, description = weekday name, weekly_off 1, is_half_day = the header's "Is Half Day" (VERIFIED S4: 4 Saturdays; a second click adds none). **Add to Holidays** (local) → `get_local_holidays` from the `holidays` Python library for Country/Subdivision (no country → "Please select a country"); **Clear Table** → `clear_table` (VERIFIED: 0 rows, total 0).
- JS: from_date set and no to_date → to_date = from + 12 months − 1 day; country list from `get_supported_countries`; subdivision shown only if the country has subdivisions; total recomputed on add/remove/half-day.
- Calendar (`holiday_list_calendar.js`): events from `get_events` — holiday_date as all-day event titled with description, colour = list colour, filter Holiday List.
- Use in scheduling: §3.10 — dates only, half days treated as full days, nothing after To Date.

## 9. Reports and views

### 9.1 Job Card Summary (Script Report, ref Job Card; roles Manufacturing User, Stock User, Manufacturing Manager, Stock Manager)
Filters: Company (Link, reqd, default user company); Fiscal Year (reqd, on change sets From/To to the year); From Posting Date, To Posting Date (reqd, default fiscal year); Status (Select: "", Open, Work In Progress, Completed, On Hold); Work Orders (MultiSelectList); Production Item (MultiSelectList); Workstation; Operation.
Data: Job Cards with docstatus < 2, posting_date between, filters applied (status matched on the stored status). For each card: from_time = MIN(from_time), to_time = MAX(to_time) of **all its `tabJob Card Time Log` rows** (actual time; no scheduled time). **Status shown: "Completed" if Completed else "Open"** (VERIFIED S16: a Work In Progress card shows Open).
Columns: Id (Link Job Card), Posting Date, Status (only when no Status filter, VERIFIED), Work Order, Production Item, Item Name, Workstation, Operation, Total Completed Qty, From Time, To Time, "Time Required (In Mins)" = **total_time_in_mins (actual)**.
Chart (bar, always Monthly): per month count of Open vs Completed cards by posting_date with `from_date < posting_date <= end_date` — **cards posted on the 1st of a month are not counted** (VERIFIED S16: card posted 2026-04-01 missing from April, B20).

### 9.2 Downtime Analysis (ref Downtime Entry; roles System Manager, Manufacturing User, Manufacturing Manager)
Filters: From Date (Datetime, reqd, default now − 1 month), To Date (Datetime, reqd, default now), Machine (Workstation).
Rows: entries with from_time ≥ From AND to_time ≤ To (entries straddling a boundary are excluded, VERIFIED S12); downtime shown in hours (= minutes/60).
Columns: ID, Machine, Operator, From Time, To Time, Downtime (In Hours), Stop Reason, Remarks. Chart bar "Machine Downtime": hours per workstation (Σ rounded to 2 dp).

### 9.3 Production Analytics (ref Work Order; roles Manufacturing User, Stock User)
Filters: Company (reqd), From Date, To Date (reqd, fiscal year), Range (Weekly/Monthly/Quarterly/Yearly, default Monthly).
Rows fixed: Not Started, Overdue, Pending, Completed, Closed, Stopped; one column per period. Submitted WOs created in range or ended in range: Completed counted by actual_end_date period; others by creation period: Not Started/Closed/Stopped by status, else Overdue if today > planned_end_date, else Pending. Line chart. (VERIFIED S16 columns; no WO data in window.) It is Work-Order level; there is no workstation-wise load or utilisation report in ERPNext.

### 9.4 Job Card calendar (`job_card_calendar.js` + `get_job_details`)
- field_map start from_time, end to_time, title subject, colour; sidebar filter Employee; events from `get_job_details`.
- `get_job_details(start, end, filters)` (`JC:1980-2026`): **one event per Job Card that has at least one row in `tabJob Card Time Log`**, from MIN(from_time) to MAX(to_time); **`start` and `end` are not used in the SQL** (all cards ever are returned, VERIFIED S13 with a 2030 window); scheduled time (`Job Card Scheduled Time`) is ignored — a card with only a schedule never appears (VERIFIED S13); colour: Completed #cdf5a6, Material Transferred #ffdd9e, Partially Transferred #ffe5b4, Work In Progress #D3D3D3, else #89bcde; subject = name + work_order + remarks, but **remarks never appears** because the SQL column has no alias (B21, VERIFIED S13); the **Employee sidebar filter fails** with "You do not have permission to access field: Job Card.employee" (B22, VERIFIED S13). Event spans every day between the first and last log (S13: 03-05 10:00 → 03-06 08:15).

### 9.5 Job Card Gantt (Frappe Gantt view with `job_card_calendar.js` gantt map)
List data with the list filters, bars from `expected_start_date` to `expected_end_date` (the scheduled window), label "{operation} ({name})", sorted by expected_start_date. Dragging a bar (users with write) only `set_value`s expected_start_date / expected_end_date in "YYYY-MM-DD" — it does **not** move `scheduled_time_logs`, so capacity checks keep using the old slots (CODE-ONLY, frappe `gantt_view.js:110-116`).

### 9.6 Exponential Smoothing Forecasting
Sales demand forecasting (filters Company, From/To Date, Based On Document SO/SI/DN/Quotation, Based On Qty/Amount, Based On Data 3/6/9 years, Periodicity, Smoothing Constant 0-1, Item, Warehouse). Not capacity planning; not specified further here.

## 10. Scenarios run (all rolled back)

| # | Scenario (script) | Input | Observed |
|---|---|---|---|
| S1 | capacity 1/2/3 (`s1_capacity.py`) | 3 × 120 min wanting Mon 09:00, hours 09-17 | cap1 09-11, 11:10-13:10, 13:20-15:20; cap2 09-11, 09-11, 11:10-13:10; cap3 all 09-11; partial overlaps per §3.7; cap 0 = 1; mins_between_operations 25 → gap 25; 0 → 10 |
| S2 | Workstation Type only (`s2_wstype.py`) | types with 2 workstations | free workstation picked; fall back to first; E placed before its start; F/G double-booking; disabled X7 chosen; cap-2 ignored; empty type → "Workstation None not found" |
| S3 | working hours, lunch break, split across days (`s3_hours.py`) | 09-13 + 14-18 | §3.9 results; gap/before/after-shift start → next day; unsorted rows; enabled = 0 ignored; 22:00-06:00 refused; overlapping rows refused; second-slot double-booking (A 14-15, B 12-13 + 14-15); no back-fill of free morning |
| S4 | holidays, weekly off, allow_production_on_holidays, allow_overtime, no working hours, Holiday List buttons (`s4_holiday.py`) | Sundays + Tue + half-day Wed | §3.10 and §3.9 results; list messages |
| S7 | holiday double-booking (`s7_holbug.py`) | Tue 03-02 holiday, cap 1 | 4 cards all booked Wed 03-03 09:00-11:00; trace in §8 B1 |
| S8 | actual log vs other card's scheduled/actual slot (`s8_actual.py`) | cap 1 | table §3.12 |
| S9 | same employee on two cards (`s8_actual.py`, `s9b.py`) | E1, E2 | table §3.12; employee-table rows live in tabJob Card Time Log |
| S10 | submitted card's slot (`s10_submitted.py`) | A submitted with sched 09-11, actual 12:00-12:30 | B gets 09:00; C pushed to 12:40; A after cancel still "Completed" |
| S11 | batch-size cards, CapacityError, disable_capacity_planning, real WO path (`s11_batch.py`, `s11_cde.py`) | WO 1000, batch 250, op 1000 min | 4 cards × 1000 min each (8 days); WO op planned = last slot; CapacityError text; real WO path also double-books on holiday |
| S12 | downtime (`s10_submitted.py`) | 09-12 downtime + Maintenance | job still booked 09:00; downtime 180 min; reversed −180; report filters |
| S13 | calendar (`s13_calendar.py`) | one card scheduled only, one with logs | §9.4 |
| S14 | runtime actions, workstation methods, statuses (`s14_runtime.py`) | start/pause/resume/complete/submit | §3.13, §3.14, §4.3 |
| S15 | sub-operations, corrective card, workstation status mapping, submit rules (`s15_subops.py`, `s15b.py`) | Main = Sub1 + Sub2 | §3.14, §3.17, §2.7 |
| S16 | reports (`s16_reports.py`) | 3 cards Apr/May 2026 | §9.1, §9.3 |
| S17 | plant floor (`s17_floor.py`) | floor + 3 workstations | §7.1 |
| S18 | touching working hours, duplicate holiday (`s18_misc.py`) | 09-13 + 13-17; same date twice | both refused |

Previously committed demo data (from the earlier researcher, not created by this part) shows the same holiday bug: PO-DEMO Printing Machine (capacity 1, holiday 2027-01-05) has PO-JOB00723 01-06 09:00-09:20, PO-JOB00726 01-06 09:00-12:20 and PO-JOB00729 01-06 09:00-10:40.

## 11. Bugs found (do not copy)

| # | Bug | Evidence | Cause (file:line) |
|---|---|---|---|
| **B1** | **Holiday double-booking.** A job whose start falls on a holiday (directly, or after being pushed past the end of a working day onto a holiday) is moved to the next working day **without re-checking clashes**, so several jobs are booked on the same slot of a capacity-1 workstation. | S7: A (600 min from Mon) ends Wed 09-11; B (wanting Tue holiday) Wed 09-11; C and D (wanting Mon 09:00) Wed 09-11 — 4 cards on one slot. Trace of D: clash check 03-01 09:00 → pushed to 17:10 → outside hours → next day 03-02 09:00 → clash check **on 03-02** (holiday, empty) passes → `check_workstation_time` moves it to 03-03 09:00 and appends the slot. Real WO path S11e: PO-JOB00732 and PO-JOB00733 both 03-03 09-11. | `JC:557` checks clashes for the holiday date; `JC:604-608` then shifts the date (`validate_workstation_holiday`, `WS:204-215`) and `JC:612-632` appends the slot; the next clash check only happens on the next while-iteration (`JC:557`), which never comes because remaining is already 0. |
| B2 | Second working-hour slot of the same day is not clash-checked. | S3: A 14:00-15:00; B (12:00, 120 min) booked 12-13 **and 14-15** on capacity 1. | `JC:634-637` moves to the next slot inside the same `check_workstation_time` call; clash check only at `JC:557` for the continuous interval 12:00-14:00. |
| B3 | Start outside a working slot (lunch gap, before shift, after shift) skips the rest of the day. | S3: 13:30 / 07:00 → next day 09:00, the free 14-18 (or 09-13) of that day lost. | `JC:612-643`: no slot contains the start, so `remaining > 0` → next day. |
| B4 | Working Hours rows are used in table order and their `enabled` flag is ignored. | S3: rows 14-18, 09-13 → slots 03-01 09-13, 03-02 14-18, 03-02 09-11 (time goes back); row with enabled 0 still booked. | `JC:612`, `JC:641` iterate `workstation_doc.working_hours` unsorted, no `enabled` test; `WS:97-104` also counts disabled rows in total hours. |
| B5 | Workstation-type booking can start before the job's own start. | S2: E wanting 10:30 booked X4 09:00-10:00. | `JC:526-531` returns the busy slot's from_time as `planned_start_time`; `JC:575-576` uses it. |
| B6 | Cards without `workstation_type` are invisible to type-based booking → double-booking. | S2: F on X5 (no type) 09-11, G (type) also X5 09-11. | `JC:472-473` filters other cards by `workstation_type`. |
| B7 | Disabled workstations are chosen by type-based booking. | S2: H on disabled X7. | `workstation_type.py:53-58` no `disabled` filter. |
| B8 | Type-based booking checks the first clash with capacity 1. | S2: X9 capacity 2, J pushed to 10:10 after I. | `JC:378-382` capacity read only when `self.workstation` is set. |
| B9 | Batch-size cards each reserve the whole operation's time. | S11: 4 × 250 pcs, each 1000 min, WO end 8 days later instead of 2. | `JC:547` `row.time_in_mins` = WO operation total; `WO:1245-1249`. |
| B10 | Work Order operation planned start = start of the LAST slot of the last card. | S11: op planned 03-09 09:00 → 12:10 although work starts 03-01. | `WO:1263-1264` uses `scheduled_time_logs[-1]`. |
| B11 | With an employee on the log, other cards' scheduled slots and other operators' actual logs are ignored → capacity-1 machine run by two people at once. | S8/S9. | `JC:478-485`. |
| B12 | Same employee on two workstations at the same time is allowed. | S9: E1 on AW2 10-11 and AW1 10:30-11:30. | `JC:475-476` filters by this workstation before the employee check `JC:384`. |
| B13 | A running (open) log never blocks. | S9: E1 open from 09:00 on D, then 09:30-10:00 on F accepted. | `JC:445-449` comparisons with NULL to_time. |
| B14 | Cancelled card keeps its old status (e.g. Completed). | S10. | `JC:792-794` → `set_status(update_status=False)` after the DB row is written. |
| B15 | Workstation status becomes empty (None) when the top card is Material/Partially Transferred. | S15. | `JC:1598-1603` map lacks those statuses. |
| B16 | Workstation status lags one save (reads the card's old status from the DB). | S14: `Workstation.start_job` → card WIP, workstation Off. | `JC:1302-1303` called inside validate before the row is written. |
| B17 | Sub-operation completed qty and time divided by the number of employees although the qty is written only on the last employee's row. | S15: 10 pcs by 2 people → Sub1 completed_qty 5. | `JC:720-726` with `JC:1590-1591`. |
| B18 | Corrective Job Card copies the source card's scheduled slots. | S15: corrective card has 1 scheduled slot. | `JC:2036-2040` does not clear `scheduled_time_logs`. |
| B19 | Downtime Entry accepts To before From (negative downtime). | S12: −180. | `downtime_entry.py:37-39`. |
| B20 | Job Card Summary chart skips cards posted on the first day of a period. | S16. | `job_card_summary.py:114` `posting_date > from_date`. |
| B21 | Calendar subject never contains remarks. | S13. | `JC:1996-1997` `ifnull(remarks,'')` without alias, read as `d.get("remarks")` `JC:2009-2013`. |
| B22 | Calendar Employee filter errors; calendar ignores start/end; scheduled cards never shown. | S13. | `job_card_calendar.js:22-29`; `JC:1995-2005`. |
| — | Half-day holidays block the whole day; days after the Holiday List's To Date are never holidays; allow_overtime / no working hours also ignore holidays. | S4. | `WS:211`, `JC:587-599`. Not strictly bugs but must be decided for our build. |
| — | Downtime and Workstation status (Problem / Maintenance) do not affect booking. | S12. | No reference in `JC:546-643`. |
| — | `mins_between_operations = 0` is impossible (becomes 10) and is also the gap between two different jobs on one workstation. | S1. | `manufacturing_settings.py:49-52`, `JC:578`. |
| B23 | Two working-hour rows that only touch (09-13 and 13-17) are refused as overlapping. | s18: "Row #1: Timings conflicts with row 2". | `WS:172-181` uses inclusive BETWEEN. |
| — | Dead code: operating-hours / holiday validators never called. | grep. | `WS:418-469`. |

## 12. Rule index (status)

| rule | status |
|---|---|
| Slots are booked only on WO submit with capacity planning on; manual "Create Job Card" books nothing | VERIFIED (S11) / CODE (manual) |
| Clash = overlapping interval, touching ends allowed, gap mins_between_operations (0 → 10) | VERIFIED S1 |
| Blocking slots: other cards' actual logs (draft+submitted) and scheduled slots of drafts with no actual time, same workstation (or same type) | VERIFIED S8, S10 |
| Capacity = lanes of overlapping logs ≥ production_capacity (0 → 1) | VERIFIED S1 |
| Clashing job starts after the first-ending clashing slot + gap | VERIFIED S1 |
| Type-only card: first free workstation of the type at the clashing slot, else first workstation | VERIFIED S2 |
| Working hours slotting, split across slots and days, next day starts at first row's start | VERIFIED S3 |
| Holidays skip the date, keep time, half day = full, list range only | VERIFIED S4 |
| allow_production_on_holidays books holidays | VERIFIED S4 |
| allow_overtime or no working hours → one continuous slot, holidays ignored | VERIFIED S4 |
| CapacityError when last slot ends more than N days (date diff) after WO planned start | VERIFIED S11c |
| disable_capacity_planning → no slots, no expected dates | VERIFIED S11d |
| expected_start/end = min/max of slots; time_required = Σ slot minutes | VERIFIED S1-S11 |
| Batch-size cards | VERIFIED S11 |
| Actual-log checks (§3.12 table) | VERIFIED S8/S9 |
| Runtime actions start/pause/resume/complete, statuses, workstation status | VERIFIED S14/S15 |
| Submit rules: time logs required, enforce_time_logs, on hold, qty sum | VERIFIED S15/s15b |
| validate_inspection, validate_transfer_qty, sequence checks, job card qty vs WO | CODE-ONLY |
| WO updates on submit/cancel, corrective cost | CODE-ONLY |
| Material Request / Transfer mapping, over-transfer rule | CODE-ONLY |
| Corrective Job Card mapping | VERIFIED S15 |
| Calendar / Gantt | VERIFIED S13 / CODE (Gantt) |
| Workstation validations (start<end, row overlap, duplicate component) | VERIFIED S3 / CODE (component) |
| Holiday List validations and buttons | VERIFIED S4 |
| Plant Floor workstation cards and stock summary | VERIFIED S17 |
| Downtime Entry and report | VERIFIED S12 |
| Job Card Summary, Production Analytics | VERIFIED S16 |
