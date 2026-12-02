# MAP-C: ERPNext Job Card / Workstation / capacity vs ours (2026-12-01)

Maps every item of `C-job-card-workstation-capacity.md` (ERPNext v16.37) to our app, on the working tree of branch `manufacturing-erp-rebuild` and dev DB `parthoffset_dev` at migration 0234. Read-only. Every SAME was checked in the code at the line given.

**Concept mapping:** Job Card = Operation Card (OPC, `operation_cards`); Work Order = our Job Card after submit (Production Job, `job_cards`); Workstation = Machine (`machines`); Workstation Type = Machine Type (`machine_types`, screen word "Workstation Type"); Operation = `operation_types` + `operation_requirements` (Process Master); Holiday List = `holiday_lists`; Employee = Floor Person (`floor_people`); Plant Floor = Plant (`plants`) and its Production Floor location.

**Path short names** (all under `/Users/aryanpatel/Desktop/parthoffset-platform/`):

| short | file |
|---|---|
| MP | backend/src/modules/manufacturing/machine-planning.service.ts |
| CAL | backend/src/modules/manufacturing/domain/machine-calendar.ts |
| OCS | backend/src/modules/manufacturing/operation-card.service.ts |
| MSS | backend/src/modules/manufacturing/machine-screen.service.ts |
| PJS | backend/src/modules/manufacturing/production-job.service.ts |
| MOD | backend/src/modules/manufacturing/manufacturing.module.ts |
| RWS | backend/src/modules/manufacturing/rework.service.ts |
| DTS | backend/src/modules/manufacturing/downtime.service.ts |
| RPT | backend/src/modules/manufacturing/manufacturing-reports.service.ts |
| SF | backend/src/modules/manufacturing/domain/step-flow.ts |
| HLS | backend/src/modules/masters/holiday-lists.service.ts |
| PMS | backend/src/modules/masters/process-master.service.ts |
| S-MF | backend/src/db/schema/manufacturing.ts |
| S-PM | backend/src/db/schema/production-masters.ts |
| S-HL | backend/src/db/schema/holiday-lists.ts |
| PJC | backend/src/compat/orders/production/compat-production-jobs.controller.ts |
| OC-L | frontend/src/modules/manufacturing/pages/OperationCards.jsx |
| OC-D | frontend/src/modules/manufacturing/pages/OperationCardDoc.jsx |
| MPL | frontend/src/modules/manufacturing/pages/MachinePlanning.jsx |
| MSC | frontend/src/modules/manufacturing/pages/MachineScreen.jsx |
| MSCS | frontend/src/modules/manufacturing/pages/MachineScreens.jsx |
| MUF | frontend/src/modules/master/pages/Machine/MachineUpdateForm.jsx |
| MWH | frontend/src/modules/master/pages/Machine/MachineWorkingHours.jsx |
| MTY | frontend/src/modules/master/pages/MachineTypes/MachineTypes.jsx |
| HLF | frontend/src/modules/master/pages/HolidayLists/HolidayLists.jsx |
| PMF | frontend/src/modules/master/pages/ProcessMaster/ProcessMaster.jsx |
| DTA | frontend/src/modules/manufacturing/pages/DowntimeAnalysis.jsx |
| DTD | frontend/src/modules/manufacturing/pages/DowntimeEntryDoc.jsx |
| MRP | frontend/src/modules/manufacturing/pages/ManufacturingReports.jsx |
| PJD | frontend/src/modules/manufacturing/pages/ProductionJobDoc.jsx |

Dev DB facts used: 24 machines, all with a Workstation Type, none with its own Holiday List; 0 rows in `machine_working_hours` (every machine works its plant's shifts); 133 Operation Cards, 131 booked; 23 machine runs (timers); 1 Holiday List; 4 Workstation Types; downtime reasons are a master (8 rows).

---

## 1. Manufacturing Settings read by Part C

| Spec ref | ERPNext item | Our equivalent | Verdict | What to build |
|---|---|---|---|---|
| §1 | `disable_capacity_planning` Disable Capacity Planning (0) | setting `manufacturing.plan_on_submit` (inverse, default on) MOD:150; used PJS:258 | SAME | Screen label already says "Capacity Planning (ERPNext: Disable Capacity Planning off)" |
| §1 | `allow_overtime` Allow Overtime | `manufacturing.allow_overtime` MOD:153; MP:55, MP:83 (shifts emptied: round the clock) | PARTLY | Ours keeps holidays and days off under overtime; ERPNext ignores holidays too (§3.9). Recommend keep ours; owner to confirm |
| §1 | `allow_production_on_holidays` | `manufacturing.production_on_holidays` MOD:154; MP:84 | SAME | Ours also works the weekly days off (working-days setting) |
| §1 | `capacity_planning_for_days` (30) | `manufacturing.capacity_planning_days` 1–366, default 30, MOD:155; MP:57 | SAME | — |
| §1 | `mins_between_operations` (0 becomes 10) | `manufacturing.mins_between_operations` default 10, 0 really 0, MOD:152; MP:54 | ERPNEXT-BUG | Keep 0 = 0. (Gap between two jobs: see §3.4 row) |
| §1 | `enforce_time_logs` | `manufacturing.enforce_time_logs` MOD:162; OCS:641-648 (needs minutes or a run, not From/To) | PARTLY | With the setting on, every time log needs From Time and To Time (WP4) |
| §1 | `job_card_excess_transfer` Allow Excess Material Transfer | none per card: material is one MR per Job Card, more via supplementary MR (OCS:750) | DELIBERATE | One MR per Job Card through Review |
| §1 | `add_corrective_operation_cost_in_finished_good_valuation` | `manufacturing.rework_cost_in_fg` MOD:146 (default on, ERPNext 0) | SAME | Default differs on purpose (owner set) |
| §1 | `overproduction_percentage_for_work_order` | `manufacturing.over_production_pct` default 5, MOD:160 (receipts) | SAME | Job Card qty cap not needed: cards are system-made (see §2.7 on_update) |
| §1 | Stock Settings QI Not Submitted / Rejected Stop/Warn | `manufacturing.in_process_check_missing` / `_rejected` stop/warn MOD:168-169 | SAME | — |

## 2. Job Card (= Operation Card)

### 2.1 Fields

| Spec ref | ERPNext item | Our equivalent | Verdict | What to build |
|---|---|---|---|---|
| §2.1 #1-3,5,8,10,12,15,17,19,21,23,26,28,30,36,41,43,45,48,51,53,56,59,61,70,79,82,86,90,93 | Section and column breaks, `job_card_dashboard` HTML | OC-D page layout: console card (OC-D:247-300), "Operation", "Its source", "Made from it" sections (OC-D:307-335) | SAME | Layout only |
| §2.1 #47,55,63,65,67,73,96 | Tabs: Scheduled Time, Actual Time, Sub Operations, Secondary Items, Corrective Operation, More Info, Connections | OC-D has no tabs; booked/actual in "Operation" section (OC-D:314-316), entries table, corrective headline | PARTLY | Add tabs "Scheduled Time" (WP2) and "Actual Time" (WP4); others follow their items |
| §2.1 #4 | `work_order` Work Order (reqd, list, filter) | `operation_cards.card_id` S-MF:65; list column "Job Card No" OC-L:44 | SAME | Column could be titled "Work Order" |
| §2.1 #6 | `production_item` Final Product | `operation_cards.sob_id` (product of a pieces' step) S-MF:74; shown "Product (SOB)" OC-D:312; a sheet step of a gang job has none | PARTLY | Show the job's product(s) on every card (gang: list) as "Final Product" |
| §2.1 #7 | `bom_no` Final BOM | — | DELIBERATE | No BOM |
| §2.1 #9 | `for_quantity` Qty To Manufacture | `planned_in` S-MF:82; "For quantity" OC-L:51, OC-D:319 | SAME | — |
| §2.1 #11 | `stock_uom` | `unit_in` / `unit_out` (Sheets/Pcs) S-MF:80-81 | SAME | — |
| §2.1 #13 | `company` | `company_id` S-MF:63 | SAME | — |
| §2.1 #14 | `naming_series` PO-JOB.##### | number pattern `OPC-{YYYY}-{####}` MOD:52 | SAME | — |
| §2.1 #16 | `posting_date` | `documents.created_at` (list date filter OCS:840) | SAME | Not shown on the card as "Posting Date"; add the label (WP11) |
| §2.1 #18,20 | `finished_good`, `semi_fg_bom` | — | DELIBERATE | No BOM, no semi-finished goods per step |
| §2.1 #22 | `pending_qty` Pending Qty | implicit: a non-final entry leaves the rest to come; "May take now" (OCS:422) | PARTLY | Show "Pending Qty" = planned_in − good − waste − not accounted while not final |
| §2.1 #24 | `process_loss_qty` | `waste` + `not_accounted` on entries S-MF:150-153; totals OCS:422 | SAME | Our word is Waste (by reason) |
| §2.1 #25 | `total_completed_qty` | Σ `good` (totals.good OCS:422) | SAME | — |
| §2.1 #27 | `transferred_qty` Transferred Raw Materials | material issued to the job, not per card | DELIBERATE | One MR / one issue per Job Card |
| §2.1 #29 | `manufactured_qty` | — | DELIBERATE | No semi-finished goods stock per step |
| §2.1 #31 | `operation` (reqd, title field) | `operation` FK to `operation_types` S-MF:68, S-MF:129 | SAME | — |
| §2.1 #32,33,34,35,39 | `source_warehouse`, `wip_warehouse`, `skip_material_transfer`, `backflush_from_wip_warehouse`, `target_warehouse` | job's WIP per job; floor stock from the plant's Production Floor (S-MF:199-225) | DELIBERATE | Floor stock model (owner 2026-11-23) |
| §2.1 #37 | `workstation_type` Workstation Type | none on the card (only `machine_id`) | MISSING | Add `operation_cards.machine_type_id` (WP1) |
| §2.1 #38 | `workstation` Workstation (reqd) | `machine_id` S-MF:77 (nullable: outside steps) | SAME | — |
| §2.1 #40 | `employee` Table MultiSelect | `planned_operator_id` S-MF:104; run operator `operation_card_timers.operator_id`; entry `operator_id` + `crew_ids` S-MF:146-147 | PARTLY | Several employees per run (WP4) |
| §2.1 #42 | `items` Raw Materials (Job Card Item) | floor stock lines per entry S-MF:199-225; job MR lines | DELIBERATE | No BOM: materials from Job Sheet, PDF ink and the Job Card |
| §2.1 #44 | `quality_inspection_template` (from Operation) | `qc_check_lists` stage in_process by operation S-MF:770-789 | SAME | — |
| §2.1 #46 | `quality_inspection` | `process_quality_checks.opc_id` S-MF:816 (several per card) | SAME | — |
| §2.1 #49 | `expected_start_date` | `planned_start` S-MF:99; "Expected Start" OC-L:49 | SAME | OC-D calls it "Booked": use "Expected Start Date" (WP2) |
| §2.1 #50 | `time_required` Expected Time Required (In Mins) | `setup_minutes` + `run_minutes` S-MF:85-86; "Planned minutes" OC-D:322 | SAME | Rename to ERPNext words |
| §2.1 #52 | `expected_end_date` | `planned_end` S-MF:100; "Expected End" OC-L:50 | SAME | — |
| §2.1 #54 | `scheduled_time_logs` (read-only) | one span per card only | MISSING | WP2 |
| §2.1 #57 | `actual_start_date` | `time.startedAt` = first run or entry OCS:691-710; "Actual start" OC-D:315 | SAME | — |
| §2.1 #58 | `total_time_in_mins` | `time.minutes` = Σ entry minutes OCS:691; "Total time (minutes)" OC-D:323 | PARTLY | Ours counts machine minutes once; ERPNext labour minutes (one row per employee). Show both when crew > 1 (WP4) |
| §2.1 #60 | `actual_end_date` | `time.completedAt` = final entry's time OCS:706 | PARTLY | Should be max(To Time) of logs; needs log times (WP4) |
| §2.1 #62 | `time_logs` | `operation_card_rows` (date, shift, minutes, qty; no from/to) S-MF:138-176 + `operation_card_timers` (from/to, no qty) S-MF:491-518 | PARTLY | WP4 |
| §2.1 #64 | `sub_operations` | — | MISSING | WP9 (optional) |
| §2.1 #66 | `secondary_items` (Co-Product/By-Product/Scrap/Additional FG) | waste goes to the scrap yard as the scrap item (`manufacturing.scrap_item`) | PARTLY | Only scrap; co/by-products not needed in printing unless owner asks |
| §2.1 #68 | `for_job_card` | `corrects_id` S-MF:95 | SAME | — |
| §2.1 #69 | `is_corrective_job_card` | `kind = 'corrective'` S-MF:94, check S-MF:109 | SAME | — |
| §2.1 #71 | `hour_rate` | — | N/A | Cost (no cost on manufacturing screens) |
| §2.1 #72 | `for_operation` | operation of the corrected card (via `corrects_id`) | SAME | — |
| §2.1 #74 | `item_name` | SOB product name only for pieces' steps | PARTLY | With #6 |
| §2.1 #75 | `requested_qty` | — | DELIBERATE | MR per Job Card |
| §2.1 #76 | `is_paused` | status `on_hold` from paused runs OCS:716-731 | SAME | — |
| §2.1 #77 | `is_subcontracted` | `outside` + `supplier_id` S-MF:78-79 | SAME | — |
| §2.1 #78 | `track_semi_finished_goods` | — | DELIBERATE | No BOM / SFG |
| §2.1 #80 | `project` | — | N/A | No Project module; orders link through SOB |
| §2.1 #81 | `remarks` | `note` S-MF:97, set only on corrective/rework cards (RWS:73); entries have notes | PARTLY | "Remarks" on every card, editable (WP11) |
| §2.1 #83 | `status` (8 values) | doc status open / work_in_progress / on_hold / completed / cancelled MOD:50-67 | PARTLY | Partially Transferred / Material Transferred / Submitted not used (see §3.14) |
| §2.1 #84,88,89 | `operation_row_id`, `operation_id`, `sequence_id` | `seq`, `routing_step_seq`, card id; flow by `sourceOf` SF:38 | SAME | — |
| §2.1 #85 | `amended_from` | — | N/A | Cards are not amended: entries are reversed (OCS:774) |
| §2.1 #87 | `operation_row_number` Select | — | N/A | Cards are made by the system, never typed (OC-L:20) |
| §2.1 #91,92,95 | `serial_no`, `serial_and_batch_bundle`, `batch_no` | batch given at Production Receipt | N/A | No serial-tracked products |
| §2.1 #94 | `barcode` | — | MISSING | QR of the card number on its print, for the machine-screen scan (WP5) |
| §2.1 Notes | employee rows share the time-log table | — | ERPNEXT-BUG | Don't copy: keep planned operator, runs and entries apart |

### 2.2 Child tables

| Spec ref | ERPNext item | Our equivalent | Verdict | What to build |
|---|---|---|---|---|
| §2.2 JCST | Job Card Scheduled Time: `from_time`, `to_time`, `time_in_mins` | — | MISSING | New table `operation_card_scheduled_times` (WP2) |
| §2.2 JCTL | Time Log `employee` (active only) | timer `operator_id` (plant's floor people) S-MF:496; entry `operator_id` | SAME | — |
| §2.2 JCTL | Time Log `from_time` | timer `started_at` S-MF:497; entries have none | PARTLY | WP4 |
| §2.2 JCTL | Time Log `to_time` | timer `ended_at` S-MF:498 | PARTLY | WP4 |
| §2.2 JCTL | Time Log `time_in_mins` | entry `make_ready_minutes` + `running_minutes` S-MF:148-149 | SAME | Ours richer (make-ready vs running) |
| §2.2 JCTL | Time Log `completed_qty` | entry `good` S-MF:150 | SAME | — |
| §2.2 JCTL | Time Log `operation` (Sub Operation) | — | MISSING | WP9 |
| §2.2 JCI | Job Card Item: item_code, source_warehouse, uom, item_group, stock_uom, item_name, description, required_qty, transferred_qty, consumed_qty, allow_alternative_item | job MR lines; floor stock used per entry (mr_line_id, item_id, batch, quantity) S-MF:199-225 | DELIBERATE | One MR per Job Card |
| §2.2 JCO | Job Card Operation: sub_operation, completed_qty, completed_time, status | — | MISSING | WP9 |
| §2.2 JCSI | Job Card Secondary Item: type, description, item_code, item_name, bom ref, stock_qty, stock_uom | waste to scrap item | PARTLY | See #66 |

### 2.3 Naming, docstatus, permissions

| Spec ref | ERPNext item | Our equivalent | Verdict | What to build |
|---|---|---|---|---|
| §2.3 | Naming `PO-JOB.#####`, title operation, sort creation desc | `OPC-{YYYY}-{####}` MOD:52; title number + subtitle operation OC-D:369-371; list default sort created desc OCS:845 | SAME | — |
| §2.3 | track_changes, show_preview_popup | audit timeline (`audit.event` OCS:681) | SAME | No preview popup (not needed) |
| §2.3 | Submittable 0/1/2, Submit | lifecycle open → WIP → on hold → completed by the final entry MOD:50-67 | DELIBERATE | One step, one button: the final entry completes the card |
| §2.3 | `on_discard` → Cancelled | cancel from open with reason MOD:63 | SAME | — |
| §2.3 | Permissions SM / Mfg User / Mfg Manager | rights `jobcardgenerate_read` / `_update` (routes) | SAME | — |

### 2.4 List view

| Spec ref | ERPNext item | Our equivalent | Verdict | What to build |
|---|---|---|---|---|
| §2.4 | Indicator colours per status, click filters | status tabs + badges OC-L:11, OC-L:60 | SAME | Our colours from statusRegistry |
| §2.4 | Columns Work Order, Qty To Manufacture, Operation, Workstation; filter Work Order | OC-L:43-60 (plus Expected Start/End, Good, Waste, Can Start) | SAME | — |
| §2.4 | add_fields expected_start/end | OC-L:49-50 | SAME | — |

### 2.5 Connections

| Spec ref | ERPNext item | Our equivalent | Verdict | What to build |
|---|---|---|---|---|
| §2.5 | Transactions: Material Request, Stock Entry | on the Work Order page (per job), not per card | DELIBERATE | One MR per Job Card |
| §2.5 | Subcontracting: Purchase Order, Subcontracting Order | job work challans of an outside step OCS:183-205, OC-D:154-163 | SAME | GST Job Work Challan is our subcontracting |
| §2.5 | Reference: Quality Inspection | in-process checks in "Made from it" OC-D:333 | SAME | Connections live in the right panel per owner rule |

### 2.6 Client behaviour (job_card.js)

| Spec ref | ERPNext item | Our equivalent | Verdict | What to build |
|---|---|---|---|---|
| §2.6 setup | operation query from WO; work_order filter; warehouse company filters; serial bundle filter | — | N/A | Cards are system-made; no warehouses per card |
| §2.6 setup | employee query: company, Active | StartDialog lists active floor people of the plant; MSS:66-67 checks plant | SAME | — |
| §2.6 setup | sub-operation grid indicators | — | MISSING | WP9 |
| §2.6 r1-2 | clear timer; read-only time logs when submitted | completed card takes no entry OCS:564 | SAME | — |
| §2.6 r3 | WO Closed/Stopped → disable save | OCS:566-567, MSS:49 | SAME | — |
| §2.6 r4 | Subcontracted → Make Subcontracting PO | "Send to job worker" (draft challan) OC-D:154-163, OC-D:178 | SAME | — |
| §2.6 r5 | `for_quantity` editable until a Stock Entry | planned_in frozen at submit (S-MF comment line 56-59) | DELIBERATE | Plan frozen at submit |
| §2.6 r7 | Create ▸ Material Request / Material Transfer | per job; per card only "Ask the store" (floor items) OCS:526 | DELIBERATE | One MR per Job Card |
| §2.6 r8 | Make ▸ Corrective Job Card, dialog "Select Corrective Operation" (Corrective Operation filtered `is_corrective_operation`, For Operation) | Create ▸ "Corrective Operation Card" OC-D:179; dialog asks quantity + note only OC-D:403; backend takes `operation`, `machineId` RWS:82 | PARTLY | Dialog fields "Corrective Operation" (Process Master rows ticked Is Corrective Operation) and "For Operation" (WP9) |
| §2.6 r9,13 | QI link query; new QI pre-filled In Process | "In-process quality check" OC-D:176; ProcessQcDialog | SAME | — |
| §2.6 r11 | ELAPSED TIME stopwatch | console clock OC-D:29, OC-D:247-270 | SAME | — |
| §2.6 r11 | Button rules (remaining qty, materials ready, start/resume/pause/complete) | OC-D:283-286; readiness `assertCanStart` OCS:105-125 | SAME | Ours checks material and tools per step |
| §2.6 r11 | Start Job: "Assign Job to Employee" multi-select | StartDialog: one operator; MSS:46-81 | PARTLY | "Select Employees" (several) WP4 |
| §2.6 r11 | Pause Job / Resume Job | MSS:89-102, MSS:46 (resume) | SAME | Ours asks why; a machine reason opens a Downtime Entry |
| §2.6 r11 | Complete Job dialog: Qty to Manufacture in this Cycle, Completed Quantity, Pending Quantity, Process Loss Quantity, Sub Operation, End Time | EntryDialog fromTimer: good, waste lines by reason, Final, floor stock; end = now (MSS:108-121) | PARTLY | ERPNext words and an "End Time" field (default now) (WP11) |
| §2.6 r12 | Make Stock Entry (SFG) | — | DELIBERATE | No SFG |
| §2.6 r14 | hide items when transfer against WO | — | N/A | No items per card |
| §2.6 events | `pending_qty` / `for_quantity` / `source_warehouse` / time-log qty events | entry rules OCS:591-626 | PARTLY | Covered by entry rules; Pending shown with #22 |
| §2.6 events | `operation` / `operation_row_number` toggles | — | N/A | System-made cards |

### 2.7 Server behaviour (job_card.py)

| Spec ref | ERPNext item | Our equivalent | Verdict | What to build |
|---|---|---|---|---|
| §2.7 onload | `max_completable_qty` from previous operations | "May take now" `availableTo` SF:54, OCS:422 | SAME | — |
| §2.7 onload | `work_order_closed`, `has_stock_entry`, excess flag | job status checks OCS:563-567 | SAME | — |
| §2.7 before_validate | set WIP warehouse, stock UOM | job WIP; units frozen | DELIBERATE | — |
| §2.7 v1 | `validate_time_logs` | see §3.12 | PARTLY | WP4 |
| §2.7 v2 | `validate_on_hold` (paused w/o logs → 0) | status derived from runs OCS:716-731 | SAME | — |
| §2.7 v3 | `set_status` | OCS:716-731 | SAME | see §3.14 |
| §2.7 v4 | `validate_operation_id` | — | N/A | System-made cards |
| §2.7 v5 | `validate_sequence_id` (previous op completed ≥ current) | `availableTo` SF:54 (can't take more than the source gave), `finalTooEarly` SF:45 (OCS:616) | SAME | Ours quantity-exact, gang branches |
| §2.7 v6-7 | `set_sub_operations`, `update_sub_operation_status`, total = min(sub-op) | — | MISSING | WP9 |
| §2.7 v8 | `validate_work_order` closed | OCS:566-567 | SAME | — |
| §2.7 v9 | `set_employees` from logs | — | PARTLY | WP4 |
| §2.7 v10 | `validate_semi_finished_goods` | — | DELIBERATE | No SFG |
| §2.7 before_save | `set_expected_and_actual_time`, `set_process_loss` | computed on read OCS:691-710 | SAME | — |
| §2.7 on_update | `validate_job_card_qty` vs WO qty × overproduction, "Extra Job Card Quantity" | — | N/A | Cards are made from the plan only; corrective cards are extra by design |
| §2.7 on_submit | `validate_inspection` Stop/Warn, "Quality Inspection is required…", "…not submitted…", "…is rejected…" | in-process check gate: output held until accepted, Stop/Warn MOD:168-169; `checkHolds` OCS:624 | SAME | Ours holds the step's output (owner 2026-11-21) |
| §2.7 on_submit | `validate_transfer_qty` "Materials needs to be transferred…" | "can't start yet: no paper is issued to the job yet" OCS:120; Start refused before job is in process MSS:49 | SAME | — |
| §2.7 on_submit | `validate_job_card`: stopped WO | OCS:566 | SAME | — |
| §2.7 on_submit | paused → "Cannot submit Job Card {0} while it is On Hold…" | desk entry refused while a run is running/paused OCS:560 | SAME | — |
| §2.7 on_submit | "Time logs are required for {0} {1}" (always) | only with `enforce_time_logs` OCS:641-648 (default off) | PARTLY | Owner choice: keep the setting; ERPNext always requires a log |
| §2.7 on_submit | `enforce_time_logs` → "Row #{0}: From Time and To Time fields are required" | needs minutes only | PARTLY | WP4 |
| §2.7 on_submit | completed + loss + pending must equal for_quantity | final entry: what it did not account for is said with a reason (not_accounted) OCS:607-626 | SAME | Ours asks a reason |
| §2.7 on_submit | `update_work_order`, `set_transferred_qty` | job progress computed from cards (PJD) | SAME | — |
| §2.7 on_cancel | `validate_produced_quantity` JobCardCancelError | reversal refused once the next step took it SF:71, OCS:795; receipts block | SAME | — |
| §2.7 m | `get_required_items()` | — | DELIBERATE | No BOM |
| §2.7 m | `pause_job`, `resume_job`, `start_timer` | MSS:89, MSS:46 | SAME | — |
| §2.7 m | `complete_job_card(...)`, auto_submit, "Job Card {0} has been completed" | MSS:108-121 (+ Final completes) | SAME | — |
| §2.7 m | `make_stock_entry_for_semi_fg_item` | — | DELIBERATE | No SFG |
| §2.7 m | `make_subcontracting_po` | draft Job Work Challan | SAME | — |
| §2.7 m | `make_time_log(kwargs)` (no validate: overlaps not checked) | timers API checks machine/operator MSS:52-72 | ERPNEXT-BUG | Ours validates; keep |
| §2.7 m | `get_operation_details`, `get_operations` | — | N/A | System-made cards |
| §2.7 m | `make_material_request`, `make_stock_entry` (Material Transfer for Manufacture; "This Job Card has no raw materials to transfer.", "Please set the Target/WIP Warehouse…") | Ask the store (draft Store→Floor transfer) OCS:526-538 "uses no floor stock still to use" | DELIBERATE | — |
| §2.7 m | `get_job_details` (calendar) | see §9.4 | PARTLY | — |
| §2.7 m | `make_corrective_job_card` | RWS:82-104 | SAME | see §3.17 |
| §2.7 hooks | WO operation completed/actual times/workstation/status, corrective cost, transferred qty, Workstation status, Job Card Item qty, SFG locks | job page computes per step live; corrective cost `rework_cost_in_fg`; workstation state live MSS:156-200 | PARTLY | Workstation status (§3.14 WS row) |

## 3. Algorithms

| Spec ref | ERPNext item | Our equivalent | Verdict | What to build |
|---|---|---|---|---|
| §3.1 | Scheduling starts at WO submit when capacity planning is on | PJS:258 calls `planJob` when `plan_on_submit` | SAME | — |
| §3.1 | Operations in table order, one card per operation | cards from plan operations PJS:240-252; booked in seq order MP:202 | SAME | — |
| §3.1 | First op starts at WO `planned_start_date` | now, or `from` given to Plan on machines MP:180, PJC:352 | PARTLY | Start from the Work Order's Planned Start Date (Part B item; owner item 1) |
| §3.1 | Same `sequence_id` → parallel; next after previous end + gap | `readyAfter` via `sourceOf` + gap MP:194-199 (gang products in parallel) | SAME | Ours richer |
| §3.1 | start == end → "Capacity Planning Error, planned start time can not be same as end time" | skipped "no planned minutes" MP:210 | SAME | — |
| §3.1 | WO op planned start/end = LAST slot (B10) | card planned_start/end written correctly MP:225 | ERPNEXT-BUG | Show first-slot start on the WO operations grid (Part B) |
| §3.1 | CapacityError "Unable to find the time slot in the next {0} days for the operation {1}. Please increase the 'Capacity Planning For (Days)' in the {2}." refuses submit | card left unbooked, reason in `skipped` MP:220-223; **discarded at submit** PJS:258; Plan on machines returns it in the message PJC:354, but PJD:187 toasts a fixed text | PARTLY | Owner 2026-12-01: setting `manufacturing.no_slot` warn (default) / refuse; show skipped steps and why on submit, on the WO page and on each card (WP1) |
| §3.1 | Alert "Job card {0} created" | — | MISSING | Submit toast lists the Operation Cards made and the ones not booked (WP1) |
| §3.1 | Manual "Create Job Card" gets no schedule | no manual cards; Book by hand MP:238 | DELIBERATE | — |
| §3.1 | Disable capacity planning → no slots, WO planned_end still set | `plan_on_submit` off → nothing booked | SAME | — |
| §3.2 | Batch-size Job Cards (`create_job_card_based_on_batch_size`, `batch_size`) | — | MISSING | WP9; each batch card gets its own share of time (avoid B9) |
| §3.3 | `schedule_time_logs` loop | `firstFree` CAL:88-99 | SAME | — |
| §3.4 | Clash → after first-ending clashing slot **+ mins_between_operations** | after the clash end, no gap CAL:96 | PARTLY | Owner item 7: gap after another job's booking too (WP1) |
| §3.4 | Only Workstation Type given → pick a workstation | — | MISSING | WP1 |
| §3.5 | Blocking: other cards' actual logs + scheduled slots of drafts without actual time | all non-cancelled cards' bookings + downtime MP:134-146; actual runs/entries never block; a completed card's booking keeps blocking its whole span | PARTLY | Running/actual time blocks; a completed card frees the rest of its booking (WP1) |
| §3.5 | Employee open on another card → OverlapError in scheduling | planned operator never checked when booking | MISSING | Warn when the planned operator is booked twice at once (WP1, low) |
| §3.6 | Touching ends don't clash | `b.from < end && b.to > at` CAL:94 | SAME | — |
| §3.6 | Submitted card's scheduled slot stops blocking | completed card's booking still blocks | PARTLY | With §3.5 row |
| §3.7 | `has_overlap` lanes vs `production_capacity` (0 → 1) | one card at a time per machine (CAL header) | MISSING | Owner item 6 (WP1) |
| §3.8 | Workstation Type: first free workstation at the clashing slot, else first | — | MISSING | WP1; do it right: search all active machines of the type from the card's own earliest start (avoid B5-B8) |
| §3.9 | Working hours slotting, split across slots and days | windows from machine hours or plant shifts CAL:37-60, `endAfter` CAL:71-82 | SAME | Ours avoids B2, B3, B4 |
| §3.9 | One Scheduled Time row per working slot | one span (gaps inside) | MISSING | Owner item 3 (WP2) |
| §3.9 | No working hours → continuous | plant shifts, else round the clock MP:77-83 | SAME | Ours better |
| §3.10 | Holidays: skip the date (machine list) | windows skip holidays; list machine → plant → company HLS:238-244, MP:80 | SAME | Clash re-checked after the skip: B1 avoided |
| §3.10 | Half day counts as a full day | no half days | PARTLY | WP10 |
| §3.10 | Nothing after the list's To Date | same (dates of the list only) HLS:246 | SAME | Weekly days off also by setting `working_days` |
| §3.11 | expected_start/end = min/max of slots, time_required = Σ slot minutes | planned_start/end span; minutes setup+run | SAME | — |
| §3.12 | `validate_time_logs`: from > to → "Row {0}: From time must be less than to time" | timers DB check S-MF:506; entries have no times | PARTLY | WP4 |
| §3.12 | Actual log overlapping another card's slot or log on same workstation → OverlapError "Row {0}: From Time and To Time of {1} is overlapping with {2}" | a machine runs one card at a time (unique running timer S-MF:504), refused "X runs Y: pause or complete it first" MSS:59-62; desk entries: minutes per shift ≤ shift length (`desk_time_check`) OCS:651-669 | PARTLY | Start doesn't look at bookings; typed times not checked for overlap (owner item 8, WP4) |
| §3.12 | Same employee on another card → "Employee {0} is currently working on another workstation…" | MSS:68-72 "{name} is running {card} on {machine}" | SAME | — |
| §3.12 | B11/B12/B13 (two operators on cap-1, one person on two machines, open log never blocks) | unique running timer per machine and per card, operator check across machines MSS:52-72 | ERPNEXT-BUG | Ours correct; keep |
| §3.12 | `total_time_in_mins` = labour minutes | machine minutes once | PARTLY | See §2.1 #58 |
| §3.13 | add_time_logs / start / pause / resume / complete internals | MSS:46-121, OCS:551 | SAME | — |
| §3.13 | "Cancelled Job Card cannot be processed." / "Submitted Job Card cannot be processed." | MSS:48 "{number} is completed / cancelled" | SAME | — |
| §3.14 | Status values Open, Work In Progress, On Hold, Completed, Cancelled | MOD:50-67, OCS:716-731 | SAME | — |
| §3.14 | Partially Transferred / Material Transferred | "Can Start: Ready / Waiting" readiness OC-L:55 | DELIBERATE | Material per job; readiness instead |
| §3.14 | Submitted | — | DELIBERATE | No docstatus |
| §3.14 WS | Workstation status from cards (Open→Off, WIP→Production, On Hold→Idle) | live state down / running / paused / idle MSS:189 (not stored) | PARTLY | WP5: show ERPNext words Production / Idle / Off, add Problem / Maintenance / Setup |
| §3.14 | B15/B16 (status None, lags a save) | computed live, never stale | ERPNEXT-BUG | Keep live |
| §3.14 | Sub-operation status (B17) | — | MISSING | WP9; qty not divided by employees |
| §3.15 | Submit/cancel update WO operation and cost | job page live; rework cost setting | SAME | — |
| §3.15 | B14 cancelled card keeps old status | `documents.status` = cancelled via lifecycle MOD:63 | ERPNEXT-BUG | Ours correct |
| §3.17 | Corrective Job Card mapping (for_job_card, is_corrective, operation, for_operation; no logs, items) | `corrective` RWS:82-104, `newCard` RWS:54-80 | SAME | — |
| §3.17 | B18 corrective copies scheduled slots | new card unbooked RWS:69-72 | ERPNEXT-BUG | Ours correct; offer "Book on its machine" |
| §3.17 | Corrective cost to WO only with setting | `rework_cost_in_fg` MOD:146 | SAME | — |
| §3.18 | Material Request / Transfer per card, transferred_qty, "Row #{0}: Cannot transfer more than Required Qty…" | job MR + Material Issue; supplementary MR for more OCS:750 | DELIBERATE | — |

## 4. Workstation (= Machine)

| Spec ref | ERPNext item | Our equivalent | Verdict | What to build |
|---|---|---|---|---|
| §4.1 #1-3 | Job Cards tab + Workstation Dashboard | Machine Screen `/manufacturing/machines/:id` MSC, MSS:127-153 (not a tab on the machine form) | PARTLY | Link "Job Cards" on the machine form to its screen (WP5) |
| §4.1 #4 | Details tab | MUF | SAME | — |
| §4.1 #5 | `workstation_name` (unique) | `machines.name` unique lower S-PM:129, S-PM:184 | SAME | — |
| §4.1 #6 | `workstation_type` | `machine_type_id` FK S-PM:131; "Workstation Type" MUF:424 | SAME | — |
| §4.1 #7 | `plant_floor` | `plant_id` S-PM:127 | SAME | Plant = Plant Floor |
| §4.1 #8 | `disabled` | `status` 0/1 S-PM:176 | SAME | — |
| §4.1 #10 | `production_capacity` Job Capacity (1, "Run parallel job cards in a workstation") | — | MISSING | WP1/WP5 |
| §4.1 #11 | `warehouse` | plant's Production Floor | DELIBERATE | Floor stock model |
| §4.1 #13 | `status` Production / Off / Idle / Problem / Maintenance / Setup | live state MSS:189; machine status is only active/inactive | PARTLY | WP5 |
| §4.1 #16,18 | `on_status_image`, `off_status_image` | — | MISSING | WP5 (low) |
| §4.1 #21 | `workstation_costs` table | `cost_per_hour`, `labour_rate_per_hour` S-PM:151, S-PM:169 | N/A | Cost |
| §4.1 #23 | `hour_rate` Net Hour Rate | — | N/A | Cost |
| §4.1 #25 | `description` | none (old type text was a description) | MISSING | `machines.description` (WP5, low) |
| §4.1 #27 | `holiday_list` | `holiday_list_id` S-PM:172; MUF:666 | SAME | — |
| §4.1 #28 | `working_hours` table | `machine_working_hours` S-MF:472-489; MWH; MPL:21-46 | SAME | Night rows and touching rows allowed (B23 avoided) |
| §4.1 #29 | `total_working_hours` | "Hours A Day" typed `capacity_hours_per_day` MUF:647 | PARTLY | Compute from Working Hours rows; keep typed only when no rows (WP5) |
| §4.1 WWH | Working Hour `start_time`, `end_time` | `starts_at`, `ends_at` | SAME | — |
| §4.1 WWH | Working Hour `hours` | — | MISSING | Show per row (WP5) |
| §4.1 WWH | Working Hour `enabled` (ignored by ERPNext, B4) | — | MISSING | Add and honour it (WP5) |
| §4.1 WC | Workstation Cost: operating_component, operating_cost | — | N/A | Cost |
| §4.2 | Name = workstation_name, rename, import | code + name; machine import via masters | SAME | — |
| §4.2 | Permissions Manufacturing User | machine rights | SAME | — |
| §4.2 | List indicator by status | list Active/Inactive; status colours on MSCS:1-4 | PARTLY | WP5 |
| §4.2 | Connections: BOM, Routing, Operation, Work Order, Job Card | — | MISSING | Right-panel connections: Process Route, Process Master, Work Orders, Operation Cards (WP5) |
| §4.3 | Sidebar image by status | — | MISSING | WP5 (low) |
| §4.3 | New: default Holiday List from Company | runtime fallback machine → plant → company HLS:238-244 | SAME | Ours better (no copy) |
| §4.3 | `workstation_type` change copies type costs | — | N/A | Cost |
| §4.3 | Tour texts | hints on forms | N/A | — |
| §4.3 JC tab | Scan fields "Scan Job Card Qrcode" Start / Complete | — | MISSING | WP5 |
| §4.3 JC tab | Up to 10 cards, ordered by expected start; "Not Started" for Open | queue of 50 ordered planned start nulls last MSS:133-138 | SAME | Use "Not Started" word for open (WP11) |
| §4.3 JC tab | Row: card, item, qty, operation, timer, Start/Resume/Pause/Complete | MSC:108-132 | SAME | — |
| §4.3 JC tab | ⋮ Transfer Materials → "Raw Materials" dialog → Make Transfer Entry | Ask the store on the card | DELIBERATE | No three-dot menus; one MR per Job Card |
| §4.3 JC tab | Start dialog: Start Time, Employee(s) | StartDialog: operator; start = now | PARTLY | Several employees (WP4) |
| §4.3 JC tab | Complete prompt "Completed Quantity" → complete and submit | Complete → entry dialog MSS:108 | SAME | — |
| §4.3 JC tab | `validate_job_card` "The job card {0} is in {1} state and you cannot start it again." / "…cannot complete." | MSS:48, MSS:61 "is running already" | SAME | — |
| §4.3 JC tab | `update_job_card` "Method {0} is not allowed…" | fixed endpoints | N/A | — |
| §4.4 | "Duplicate Operating Component {0}…" | — | N/A | Cost |
| §4.4 | "Row #{0}: Start Time must be before End Time" (blocks night shifts) | rows ending before start run past midnight MP:93-110 | ERPNEXT-BUG | Ours correct |
| §4.4 | "Row #{0}: Timings conflicts with row {1}" (touching rows refused, B23) | "Rows {i} and {k} overlap" MP:111-119, touching allowed | ERPNEXT-BUG | Ours correct |
| §4.4 | `set_hour_rate`, `update_bom_operation` | — | N/A | Cost / no BOM |
| §4.4 | disabled → status Off | inactive machine off the board and floor MP:287, MSS:159 | SAME | — |
| §4.4 | Realtime status push to Plant Floor | MSCS re-reads every 30 s | PARTLY | Fine as is |
| §4.4 | `start_job`, `complete_job`, `get_job_cards`, `get_raw_materials`, `get_workstations` | MSS:46, MSS:108, MSS:127, MSS:156 | SAME | — |

## 5. Workstation Type (= Machine Type)

| Spec ref | ERPNext item | Our equivalent | Verdict | What to build |
|---|---|---|---|---|
| §5 | `workstation_type` (unique) | `machine_types.name` unique + `code` S-PM:98-121; MTY:127 | SAME | — |
| §5 | `workstation_costs`, `hour_rate` | — | N/A | Cost |
| §5 | `description` | `description` MTY:185 | SAME | Ours adds Working Hours per Day |
| §5 | Permissions | `machineType_read` | SAME | — |
| §5 | `get_workstations(type)` used by scheduling | — | MISSING | WP1 (active machines only, avoid B7) |

## 6. Operation (= Process Master) and Sub Operation

| Spec ref | ERPNext item | Our equivalent | Verdict | What to build |
|---|---|---|---|---|
| §6 #1 | `workstation` Default Workstation | "Default Workstation" PMF:216; `normallyAt` PMS:100-128 | SAME | — |
| §6 #3 | `is_corrective_operation` | `operation_requirements.default_rework` (the default rework step) S-PM:82 | PARTLY | Add "Is Corrective Operation" tick; corrective dialog offers those (WP9) |
| §6 #5,8 | `create_job_card_based_on_batch_size`, `batch_size` | — | MISSING | WP9 |
| §6 #6 | `quality_inspection_template` | in-process check list per operation + "In-process check required" PMF:185 | SAME | — |
| §6 #10 | `sub_operations` | — | MISSING | WP9 |
| §6 #11 | `total_operation_time` | — | MISSING | WP9 |
| §6 #13 | `description` | `operation_types.description` S-PM:47 | SAME | — |
| §6 | Name by prompt, rename | label renamable, code fixed S-PM:40-41 | SAME | — |
| §6 | Permissions | process master rights | SAME | — |
| §6 | "The operation {0} can not add multiple times", "…can not be the sub operation" | — | MISSING | WP9 |
| §6 | Connections: BOM, Work Order, Job Card | PMF row shows machines; no connections | MISSING | Right panel: Process Route, Work Orders, Operation Cards (WP9, low) |
| §6 SubOp | Sub Operation: operation, time_in_mins, description | — | MISSING | WP9 |

## 7. Plant Floor, Visual Plant Floor, Downtime Entry

| Spec ref | ERPNext item | Our equivalent | Verdict | What to build |
|---|---|---|---|---|
| §7.1 | `floor_name`, `company`, `warehouse` | `plants` (name, company) + its Production Floor location | SAME | — |
| §7.1 | Permissions SM full, Mfg User select | org rights | SAME | — |
| §7.1 | Workstations tab: status cards, colours, images, click opens | Machine Screens MSCS (state, running card, next, queue) MSS:156-200; **off the menu** | PARTLY | WP6: back on the menu as "Plant Floor" |
| §7.1 | Realtime repaint | 30 s re-read | PARTLY | — |
| §7.1 | Create Workstation button | — | MISSING | WP6 (low) |
| §7.1 | Stock Summary tab (20 Bin rows, Actual, Reserved, pending; filters Item, Item Group) | stock pages by location; no floor page | PARTLY | WP6 |
| §7.1 | Add (Material Receipt) / Move (Material Transfer) "Quantity is required" | Store→Floor transfers elsewhere | PARTLY | WP6 |
| §7.1 | Visual Plant Floor filters: Plant Floor, Machine Type, Machine, Status; Refresh | MSCS filters state and machine type | PARTLY | Add Plant and Machine filters (WP6) |
| §7.1 | No schedule/load on Plant Floor | Machine Planning board MPL, MP:276-341 | SAME | Ours better |
| §7.2 #1 | `naming_series` DT- | `DTE-{YYYY}-{####}` MOD:84 | SAME | — |
| §7.2 #2 | `workstation` | `machine_id` S-MF:405 | SAME | — |
| §7.2 #3 | `operator` (reqd) | `operator_id` optional S-MF:409 | PARTLY | Make it required when the plant has floor people (WP12) |
| §7.2 #5,6 | `from_time`, `to_time` (both reqd) | `from_at`, `to_at` (empty = still down) S-MF:407-408 | SAME | Ours richer |
| §7.2 #7 | `downtime` (mins) | computed on read DTD:180 | SAME | — |
| §7.2 #9 | `stop_reason` fixed Select | reason master kind downtime DTS:88 (8 rows) | SAME | Masters, not hardcoded |
| §7.2 #11 | `remarks` | `note` S-MF:412 | SAME | — |
| §7.2 | Permissions | `jobcardgenerate_*` | SAME | — |
| §7.2 | B19 reversed To/From saves negative | DB check + "To is not after From" DTS:96 | ERPNEXT-BUG | Ours correct |
| §7.2 | Downtime doesn't affect scheduling | downtime blocks booking MP:134-139, MP:218, MP:261 | ERPNEXT-BUG | Ours better |

## 8. Holiday List

| Spec ref | ERPNext item | Our equivalent | Verdict | What to build |
|---|---|---|---|---|
| §8 #1 | `holiday_list_name` | S-HL:16 | SAME | — |
| §8 #2,3 | `from_date`, `to_date` | S-HL:17-18 | SAME | — |
| §8 #5 | `total_holidays` (half day 0.5) | integer S-HL:21 | PARTLY | With half days (WP10) |
| §8 #7,8 | `weekly_off` + Add to Holidays | S-HL:20; HLF:223-232; HLS:206-223 | SAME | — |
| §8 #10 | `is_half_day` (header) | — | MISSING | WP10 |
| §8 #12-14 | Country, Subdivision, Add to Holidays (local) | — | MISSING | WP10 (low) |
| §8 #16 | `holidays` table | `holidays` S-HL:41-58 | SAME | — |
| §8 #17 | Clear Table | remove rows one by one HLF:239-246 | MISSING | WP10 |
| §8 #19 | `color` | — | MISSING | WP10 (low) |
| §8 H | Holiday: holiday_date, weekly_off, description | S-HL:44-47 | SAME | — |
| §8 H | Holiday: is_half_day | — | MISSING | WP10 |
| §8 | Permissions HR Manager; others select | `holidayList_read` | SAME | — |
| §8 | Connections Company, Employee, Workstation | "used by" companies, plants, workstations HLF:81-83 | SAME | — |
| §8 | "To Date cannot be before From Date" | HLS:148 | SAME | — |
| §8 | "The holiday on {0} is not between From Date and To Date" | HLS:113 | SAME | — |
| §8 | "Holiday Date {0} added multiple times" | HLS:114, unique index S-HL:52 | SAME | — |
| §8 | Sort by date and renumber | HLS:141-142 | SAME | — |
| §8 | "Please select weekly off day" | "Choose the Weekly Off day first" HLS:209 | SAME | — |
| §8 | "Please select a country" | — | MISSING | WP10 |
| §8 | JS: To Date = From + 12 months − 1 day | — | MISSING | WP10 |
| §8 | Holiday List calendar | holidays on Machine Planning board MP:317-327 | PARTLY | WP10 (low) |
| §8 | Use in scheduling | §3.10 rows | SAME | — |

## 9. Reports and views

| Spec ref | ERPNext item | Our equivalent | Verdict | What to build |
|---|---|---|---|---|
| §9.1 | Job Card Summary exists | "Operation Card summary" RPT:101-123, MRP:47-68 | PARTLY | WP7 |
| §9.1 F | Filter Company (reqd) | plants of the user | SAME | — |
| §9.1 F | Fiscal Year (sets From/To) | — | MISSING | WP7 |
| §9.1 F | From / To Posting Date | dates on submitted_at RPT:115 | PARTLY | Filter on the card's posting date (created) (WP7) |
| §9.1 F | Status | MRP:49 | SAME | Ours includes On Hold, WIP truly |
| §9.1 F | Work Orders (MultiSelect) | — | MISSING | WP7 |
| §9.1 F | Production Item (MultiSelect) | — | MISSING | WP7 |
| §9.1 F | Workstation | machine filter RPT:116 | SAME | — |
| §9.1 F | Operation | — | MISSING | WP7 |
| §9.1 C | Id | number MRP:60 | SAME | — |
| §9.1 C | Posting Date | — | MISSING | WP7 |
| §9.1 C | Status (Open/Completed only) | true status MRP:61 | ERPNEXT-BUG | Ours shows the real status (WIP shown as Open is wrong) |
| §9.1 C | Work Order | jobNumber MRP:60 | SAME | — |
| §9.1 C | Production Item, Item Name | — | MISSING | WP7 |
| §9.1 C | Workstation, Operation | MRP:62-63 | SAME | — |
| §9.1 C | Total Completed Qty | Good MRP:65 | SAME | — |
| §9.1 C | From Time, To Time (actual) | — | MISSING | WP7 |
| §9.1 C | Time Required (In Mins) = actual | "Minutes (planned)" MRP:67 | SAME | — |
| §9.1 Ch | Monthly bar Open vs Completed by posting date | bar per workstation of minutes MRP:52-57 | PARTLY | Add the monthly Open/Completed chart, counting the 1st of the month (B20) (WP7) |
| §9.2 | Downtime Analysis exists | DTS:269-313, DTA | SAME | — |
| §9.2 F | From Date / To Date (Datetime, default now − 1 month) | dates, default 7 days DTS:274-275 | PARTLY | Default one month (WP7, small) |
| §9.2 F | Machine | Workstation filter DTA:66 | SAME | — |
| §9.2 R | Only entries fully inside the range | clipped to the range, still-down counted to now DTS:290-294 | ERPNEXT-BUG | Ours counts the part inside the days; keep |
| §9.2 C | ID, Machine, Operator, From, To, Downtime (In Hours), Stop Reason, Remarks | DTA:107-114 (Downtime as h/min) | SAME | — |
| §9.2 Ch | "Machine Downtime" hours per workstation | bars per workstation by reason DTA:79-94 | SAME | — |
| §9.3 | Production Analytics exists | RPT:316-350, MRP production | PARTLY | WP7 |
| §9.3 F | Company, From/To Date (fiscal year) | plants, dates (default 6 months) | SAME | — |
| §9.3 F | Range Weekly / Monthly / Quarterly / Yearly | Monthly / Weekly MRP:152 | PARTLY | Add Quarterly, Yearly (WP7) |
| §9.3 R | Rows Not Started, Overdue, Pending, Completed, Closed, Stopped per period; line chart | submitted, completed, received, lost, rejected per period; bar chart | PARTLY | Add ERPNext's status rows as a second table (needs WO Planned End for Overdue, Part B) (WP7) |
| §9.4 | Job Card calendar (actual time only, ignores start/end, Employee filter errors: B21, B22) | Machine Planning board shows bookings per machine, downtime, holidays MPL, MP:276-341 | PARTLY | Show actual runs on the board under the booking, and an operator filter (WP8) |
| §9.4 | Event colours per status; subject name + WO + remarks | board tooltip number · job · operation MPL:190 | SAME | — |
| §9.5 | Gantt (expected start/end bars; drag changes dates only) | board bars; Book by hand moves the real booking MP:238-265 (no drag) | PARTLY | Drag a bar = Book by hand; refuse before the previous step's end and move later steps (owner item 10) (WP8) |
| §9.6 | Exponential Smoothing Forecasting | — | N/A | Demand forecasting: Part D, not capacity |

## 10. ERPNext bugs (§11): how ours behaves

| Spec ref | ERPNext item | Our equivalent | Verdict | What to build |
|---|---|---|---|---|
| B1 | Holiday move not re-checked → double booking | holidays not in the windows; clash checked on real windows CAL:37-60, CAL:88-99 | ERPNEXT-BUG | Ours correct |
| B2 | Second slot of a day not clash-checked | whole span checked CAL:94 | ERPNEXT-BUG | Ours correct |
| B3 | Start in a gap skips the rest of the day | `snap` to next window same day CAL:63-68 | ERPNEXT-BUG | Ours correct |
| B4 | Rows in table order; `enabled` ignored | rows sorted MP:64, windows sorted CAL:52 | ERPNEXT-BUG | Ours correct (add `enabled`, WP5) |
| B5 | Type booking starts before its own start | no type booking | ERPNEXT-BUG | Don't copy in WP1 |
| B6 | Cards without type invisible to type booking | — | ERPNEXT-BUG | WP1: clash by machine, never by type |
| B7 | Disabled workstation chosen | — | ERPNEXT-BUG | WP1: active only |
| B8 | Type booking first check uses capacity 1 | — | ERPNEXT-BUG | WP1: read each machine's capacity |
| B9 | Each batch card books the whole op time | no batches | ERPNEXT-BUG | WP9: share of time |
| B10 | WO op planned = last slot | card span correct | ERPNEXT-BUG | — |
| B11 | Two operators run a cap-1 machine | unique running timer per machine S-MF:511 | ERPNEXT-BUG | Ours correct |
| B12 | One person on two machines | operator check MSS:68-72 | ERPNEXT-BUG | Ours correct |
| B13 | Running log never blocks | running timers block MSS:59-62 | ERPNEXT-BUG | Ours correct |
| B14 | Cancelled card keeps old status | MOD:63 | ERPNEXT-BUG | Ours correct |
| B15 | Workstation status None | live state | ERPNEXT-BUG | Ours correct |
| B16 | Workstation status lags | live state | ERPNEXT-BUG | Ours correct |
| B17 | Sub-op qty divided by employees | no sub-ops | ERPNEXT-BUG | WP9: don't copy |
| B18 | Corrective copies slots | unbooked RWS:69-72 | ERPNEXT-BUG | Ours correct |
| B19 | Negative downtime | DTS:96 | ERPNEXT-BUG | Ours correct |
| B20 | Summary chart skips the 1st | no such chart yet | ERPNEXT-BUG | WP7: count the 1st |
| B21 | Calendar subject never has remarks | — | ERPNEXT-BUG | WP8: don't copy |
| B22 | Calendar Employee filter errors; ignores start/end; scheduled cards never shown | board filtered by days, shows bookings MP:293 | ERPNEXT-BUG | Ours correct |
| B23 | Touching working-hour rows refused | allowed MP:115 | ERPNEXT-BUG | Ours correct |
| §11 — | Half days full; no holidays after To Date; overtime ignores holidays | no half days; same To Date rule; overtime keeps holidays | PARTLY | Decide in WP10 (half-day setting) |
| §11 — | Downtime and Problem/Maintenance don't affect booking | downtime blocks booking | ERPNEXT-BUG | Ours better; Maintenance status should block too (WP5) |
| §11 — | mins_between_operations 0 → 10, also between jobs | 0 = 0, not between jobs | PARTLY | WP1 (gap between jobs) |
| §11 — | Dead code `WS:418-469` | — | N/A | Nothing to copy |

## 11. Rule index (§12) cross-check

Every rule of §12 is a row above: booking on submit (§3.1), clash/gap (§3.4, §3.6), blocking slots (§3.5), capacity (§3.7), type booking (§3.8), working hours (§3.9), holidays (§3.10), overtime (§1), CapacityError (§3.1), disable planning (§3.1), expected dates (§3.11), batch size (§3.2), actual-log checks (§3.12), runtime and statuses (§3.13-3.14), submit rules (§2.7), inspection/transfer/sequence (§2.7), WO updates (§3.15), MR/transfer (§3.18), corrective (§3.17), calendar/Gantt (§9.4-9.5), workstation validations (§4.4), Holiday List (§8), Plant Floor (§7.1), Downtime (§7.2), reports (§9). No extra rows.

---

## Summary count per verdict

| Verdict | Rows |
|---|---|
| SAME | 148 |
| PARTLY | 62 |
| MISSING | 47 |
| DELIBERATE | 26 |
| ERPNEXT-BUG | 38 |
| N/A | 22 |
| **Total** | **343** |

(Counted from the tables above by script.)

## Ranked build list (MISSING / PARTLY), in work packages

Owner's 2026-12-01 list (items 1-10 of `reports/Production Planning vs ERPNext 2026-12-01.md`) sets the order; Part-B items (Planned Start Date on the Work Order, planned dates on its page) are prerequisites and are only referenced here.

### WP1: Capacity booking core (owner items 4, 5, 6, 7, 8 booking side)
- **DB:** `machines.production_capacity int not null default 1 check >= 1` (label **Job Capacity**, description "Run parallel job cards in a workstation"); `operation_cards.machine_type_id uuid null` FK `machine_types` (label **Workstation Type**); `operation_cards.booking_note text` (why not booked). New setting `manufacturing.no_slot` enum `warn|refuse` default `warn`.
- **Backend (MP, CAL):**
  - `firstFree` takes a capacity: count overlapping bookings as lanes (§3.7 `has_overlap`), accept when lanes < capacity; 0 never allowed.
  - Gap between jobs: after a clash, next try = clash end + `mins_between_operations` (keep 0 = 0).
  - Type booking: a card with `machine_type_id` and no `machine_id` tries every **active** machine of the type (by name), each from the card's own earliest start, and takes the one that ends first (do not copy B5-B8). Booking clashes are by machine only.
  - Blocking: running timers block from their start to now + remaining minutes; a completed card frees its booking from its completion time; a card's actual runs and entries count over its booking.
  - No slot: record `booking_note` = "Unable to find the time slot in the next {0} days for the operation {1}. Please increase the 'Capacity Planning For (Days)' in the Manufacturing Settings." With `refuse`, submit throws that text (CapacityError). PJS:258 must return `{ booked, skipped }` to the caller.
  - Optional: warn when the planned operator is on two booked cards at once.
- **Frontend:** submit and Plan on machines toasts list booked and "Not booked: …" (PJD:187 uses the server message); OPC "Booked" shows the note when unbooked; Machine form field **Job Capacity**; Manufacturing Settings rows "Time Between Operations (Mins)" help text "also between two jobs on one workstation", new "If no time slot is found: Warn / Refuse".

### WP2: Scheduled Time per working slot (owner item 3)
- **DB:** `operation_card_scheduled_times (id, tenant_id, opc_id FK, line_no, from_time timestamptz, to_time timestamptz, time_in_mins numeric)`; written by `planJob` / `bookCard`, deleted by `unbook`; `planned_start/planned_end` stay min/max.
- **Backend:** `windowsOf` + `endAfter` return the slots cut by the windows; board returns slots so breaks show empty; `bookedMinutes` = Σ slot minutes.
- **Frontend:** OPC tab **Scheduled Time**: Expected Start Date, Expected Time Required (In Mins), Expected End Date, table **Scheduled Time Logs** (From Time, To Time, Time (In Mins)); rename "Booked" / "Planned minutes" to these words. Board draws one bar piece per slot.

### WP3 (Part B prerequisite): Planned Start Date
- Work Order `planned_start_date` feeds `planJob({ from })` (owner items 1-2). Listed for order only.

### WP4: Actual Time exact (owner item 8, time side)
- **DB:** `operation_card_rows.from_time`, `to_time` (nullable timestamptz); runs already have them. `operation_card_timers.employees uuid[]` or one timer row per employee (ERPNext: one log per employee).
- **Backend:** entries with times are checked against other cards' runs and entries on the same machine (capacity-aware) and the same operator: "Row {0}: From Time and To Time of {1} is overlapping with {2}"; "Row {0}: From time must be less than to time". `enforce_time_logs` on → "Row #{0}: From Time and To Time fields are required". Start warns when another card is booked on the machine now. `actual_end_date` = max To Time; Total Time in Mins = machine minutes, plus labour minutes when crew > 1.
- **Frontend:** OPC tab **Actual Time**: Actual Start Date, Total Time in Mins, Actual End Date, table **Time Logs** (Employee, From Time, To Time, Time In Mins, Completed Qty). Start dialog **Assign Job to Employee** with **Select Employees** (several).

### WP5: Workstation master completion
- **DB:** `machines.description text`; `machines.floor_status text` (Problem / Maintenance / Setup, set by hand; null = derived); `machine_working_hours.enabled bool default true`.
- **Backend:** status shown = Problem/Maintenance/Setup if set, else Production (running), Idle (paused), Off (nothing); Maintenance/Problem block Start and booking (like downtime). Total Working Hours = Σ enabled rows; rows with `enabled = false` skipped in `hoursOf`.
- **Frontend:** Machine form: **Job Capacity**, **Description**, **Status**, Working Hours columns **Start Time**, **End Time**, **Hours**, **Enabled**, **Total Working Hours** (computed); right-panel connections **Process Route, Process Master, Work Orders, Operation Cards**; link **Job Cards** → machine screen; machine screen scan box **Scan Job Card Qrcode** (Start / Complete) and a QR on the card print; optional Active/Inactive Status images.

### WP6: Plant Floor page
- Put Machine Screens back on the menu as **Plant Floor** with filters **Plant Floor** (plant), **Workstation Type**, **Workstation**, **Status**; a **Stock Summary** tab of the plant's Production Floor (Actual Qty, Reserved Stock, filters Item, Item Group) with **Add** / **Move** opening the existing receipt / Store→Floor transfer forms; optional **Create Workstation**.

### WP7: Reports exact
- **Job Card Summary** (rename "Operation Card summary"): filters Company, **Fiscal Year**, From Posting Date, To Posting Date, Status, **Work Orders**, **Production Item**, Workstation, **Operation**; columns Id, **Posting Date**, Status, Work Order, **Production Item**, **Item Name**, Workstation, Operation, Total Completed Qty, **From Time**, **To Time**, Time Required (In Mins); monthly bar chart Open vs Completed counting the first day (avoid B20). Keep our planned-minutes columns as extras.
- **Production Analytics:** Range **Weekly / Monthly / Quarterly / Yearly**; second table with rows **Not Started, Overdue, Pending, Completed, Closed, Stopped** per period (Overdue needs Part-B planned end).
- **Downtime Analysis:** default From = one month back.

### WP8: Calendar / Gantt (owner item 10)
- Board: draw actual runs under bookings; filter by operator ("Employee").
- Drag a booking on the board = Book by hand; Book by hand refuses a start before the previous step's end + gap ("As per the sequence of the operations in the work order {1}, complete the operation {2} before the operation {3}" wording adapted) and re-plans the later steps.

### WP9: Operation extras (lower priority; owner to confirm for printing)
- Process Master: **Is Corrective Operation**; corrective dialog **Select Corrective Operation** with **Corrective Operation** and **For Operation**.
- **Create Job Card based on Batch Size** + **Batch Size**: one Operation Card per batch, each with its share of minutes (avoid B9).
- **Sub Operations** (Operation, Operation Time, Description) and **Total Operation Time**; OPC tab Sub Operations (Operation, Completed Qty, Completed Time, Status); messages "The operation {0} can not add multiple times", "The operation {0} can not be the sub operation".
- Process Master connections: Process Route, Work Orders, Operation Cards.

### WP10: Holiday List extras
- **Is Half Day** (header and row; Total Holidays counts 0.5); a setting for scheduling: half day = whole day off (ERPNext) or the morning shifts only. **Clear Table**. To Date defaults to From Date + 12 months − 1 day. Low: **Add Local Holidays** (Country, Subdivision; "Please select a country"), **Color**, calendar view.

### WP11: Operation Card form words
- **Workstation Type** (WP1), **Posting Date**, **Final Product** / **Item Name** on every card (gang: all products), **Pending Qty**, **Remarks** editable on every card; Complete dialog fields **Qty to Manufacture in this Cycle**, **Completed Quantity**, **Pending Quantity**, **Process Loss Quantity** (our waste lines stay under it), **End Time** (default now); open status shown as **Not Started** on the machine screen.

### WP12: Downtime Entry
- **Operator** required when the plant has active floor people.

## Top 10 build items
1. Job Capacity per machine with lane counting (WP1).
2. Workstation Type booking: first free active machine of the type (WP1).
3. Gap between two jobs on one machine (WP1).
4. No-slot warn/refuse with the CapacityError text, skipped steps shown at submit (WP1).
5. Running/actual time blocks booking; a completed card frees its booking (WP1).
6. Scheduled Time per working slot, OPC "Scheduled Time" tab (WP2).
7. Time Logs with From/To, several employees per Start, overlap checks (WP4).
8. Job Card Summary report with ERPNext filters, columns and monthly chart (WP7).
9. Book by hand / drag keeps the step order and re-plans later steps (WP8).
10. Workstation status Production/Idle/Off + Problem/Maintenance/Setup, Working Hours Enabled and Total Working Hours, Plant Floor page back on the menu (WP5, WP6).
