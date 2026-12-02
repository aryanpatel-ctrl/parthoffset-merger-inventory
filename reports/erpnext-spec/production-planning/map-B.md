# Map B: ERPNext Work Order and Manufacturing Settings mapped to our app (2026-12-01)

Spec: `reports/erpnext-spec/production-planning/B-work-order-planning.md` (SPEC-B, ERPNext v16.37). Brief: `mapping-common.md`.
Our side was read in the working tree (branch `manufacturing-erp-rebuild`, uncommitted work included) and in `parthoffset_dev` (read only). Nothing was changed.

**Paths used below** (shortened):
- `pjs` = backend/src/modules/manufacturing/production-job.service.ts (our Work Order = Job Card after "Send for material issue")
- `mps` = backend/src/modules/manufacturing/machine-planning.service.ts (capacity planning)
- `cal` = backend/src/modules/manufacturing/domain/machine-calendar.ts (slot finding)
- `mfm` = backend/src/modules/manufacturing/manufacturing.module.ts (settings, OPC lifecycle)
- `prm` = backend/src/modules/production/production.module.ts (JC = Work Order lifecycle, lines 135-162)
- `ops` = backend/src/modules/production/domain/operations-plan.ts (operations and minutes)
- `rep` = backend/src/modules/manufacturing/manufacturing-reports.service.ts
- `sch-mfg` = backend/src/db/schema/manufacturing.ts (operation_cards 60-130); `sch-prod` = backend/src/db/schema/production.ts (job_cards 236-277); `sch-pm` = backend/src/db/schema/production-masters.ts (operation_types 37, machine_types 98, machines 123, routing_steps 241)
- `sset` = backend/src/compat/inventory/stock/compat-system-settings.controller.ts (System Settings › Production, SHOWN 83-123)
- `ctl` = backend/src/compat/orders/production/compat-production-jobs.controller.ts
- `WO page` = frontend/src/modules/manufacturing/pages/ProductionJobDoc.jsx; `WO list` = ProductionJobs.jsx; `Board` = MachinePlanning.jsx; `Reports` = ManufacturingReports.jsx; `statusReg` = frontend/src/shared/doc/statusRegistry.js:266-277

Verdict words: SAME, PARTLY, MISSING, DELIBERATE, ERPNEXT-BUG, N/A. Every SAME was checked in the code.

---

## 1. Work Order doctype: meta, naming, permissions, list, dashboard, views

| Spec ref | ERPNext item | Our equivalent | Verdict | What to build |
|---|---|---|---|---|
| §1 | Naming series `MFG-WO-.YYYY.-` | Job Card number `JC-{YYYY}-{####}` (prm:139); the WO keeps the Job Card's number | DELIBERATE | Owner decision: the Job Card after "Send for material issue" is the Work Order, so it keeps its JC number. Screen word "Work Order" is already used (WO list title) |
| §1 | Submittable, docstatus 0/1/2, amend | Lifecycle open → submit → not_started … closed/cancelled (prm:140-160); no amend: "Back to open" re-uses the same card (pjs:298-314) | PARTLY | Differs: no amend copy; withdraw/resubmit on the same document, history in job_card_submissions. Keep (documents registry design) |
| §1 | Title field = production_item, image field, sort creation ASC, track_changes, track_seen | Page title = number, subtitle customers · products (WO page:262-264); list sorted newest first (pjs:726); change_log audit | PARTLY | Differs: several products per job (gang). No image; no "seen" tracking. Nothing to build |
| §1 | Permissions: Manufacturing User full, Stock User read | Rights `jobcardgenerate_read` / `_update`, `productionJob_close` (ctl:40, WO page:136-139) | PARTLY | Rights, not roles (owner: rights, not role names). Nothing to build |
| §1 | on_discard → status Cancelled | Job Card cancel only from open (prm:159) | N/A | No draft discard: an open Job Card is cancelled with a reason |
| §1.1 | List add_fields (bom_no, status, sales_order, qty, produced_qty, expected_delivery_date, planned_start_date, planned_end_date) | WO list columns: Job Card No, Customer, Product, Pieces, Produced, Press, Operation Cards, Job Status, Made (WO list:41-50) | PARTLY | Add columns **Planned Start Date**, **Planned End Date**, **Expected Delivery Date** once WP1 stores them |
| §1.1 | Default list filter status != Stopped | Status tabs, default "all" (WO list:13, 25) | PARTLY | Optional: tab set opening on all-but-Stopped. Low value; skip unless owner asks |
| §1.1 | Indicator colours (Not Started red, In Process orange, Stopped red, Completed green, Draft red, Cancelled gray, Stock Reserved blue, Partially orange) | statusReg:269-276: Open gray, Not started red, In process orange, Stopped red, Completed green, Closed gray, Cancelled red | PARTLY | Differs: Open (= Draft) gray not red; Cancelled red not gray; no Stock Reserved states. Align Cancelled → gray if owner wants exact colours |
| §1.1 BUG-15 | Closed has no colour | Closed gray (statusReg:275) | ERPNEXT-BUG | Ours already correct |
| §1.1 | in_list_view production_item, bom_no, qty; standard filter production_item | Product, Pieces columns; search on number, client, product, SOB (pjs:707) | PARTLY | No BOM (deliberate). Search covers product. Nothing to build |
| §1.2 | Connections: Transactions (Stock Entry, Job Card, Pick List), Reference (Serial No, Batch, Material Request), Stock Reservation | Right panel: MRs, Material Issues, Shop Floor (Operation Cards), Receipts, Job Work, Downtime (WO page:330-338; pjs:596-607) | PARTLY | Add a **Pick List** link (route exists: /manufacturing/jobs/:id/pick-list) and a **Batch** link (FG batch = job number) to the right panel |
| §1.3 | Preview card (image, status, qty, produced) | None | N/A | No hover previews in our UI pattern |
| §1.4 | Calendar view (planned_start_date → planned_end_date, colour by status, filters SO / item / WIP wh, drag to move) | None per Work Order. Machine Planning board shows Operation Card bookings per machine (Board; mps:276-341) | MISSING | WP6: a **Work Order calendar** (month/week) of jobs by Planned Start/End, colour as the list, filters Order and Product; drag only if it re-plans (see BUG-12) |
| §1.4 | Calendar get_events overlap rule (blank end shows forever) | — | MISSING | Build with the overlap rule but treat blank end as start + its minutes (avoid "forever" bars) |
| §1.5 | Gantt view of Work Orders (bars, progress, drag writes dates) | Machine board is per machine, not per job; read-only, no drag | MISSING | WP6: **Gantt** of jobs (bar = planned start → end, progress = produced/qty). Drag = re-plan from the new start, never a bare date write (BUG-12) |

## 2.A Work Order fields

| Spec ref | ERPNext item | Our equivalent | Verdict | What to build |
|---|---|---|---|---|
| 2.A layout | Tabs Production Item / Configuration / More Info / Connections, sections Warehouse, Operations, Required Items, Time, Operation Cost, Reference | WO page: dashboard (stage bar, headline), sections Work Order details, Progress, What it makes, Reprints, Frozen at close; right panel connections (WO page:270-338) | PARTLY | WP2: add sections **Time** (Planned Start Date, Planned End Date, Expected Delivery Date, Actual Start Date, Actual End Date, Lead Time) and **Operations** (grid) and **Required Items** (grid) |
| 2.A #2 | company (Link, reqd) | job_cards.company_id (sch-prod:239) | SAME | — |
| 2.A #3 | naming_series | see §1 naming | DELIBERATE | — |
| 2.A #4 | production_item (one item) | job_card_rows.product_name per row; several products per job (gang) (sch-prod:284-296) | DELIBERATE | Gang Job / Job Sheet groups orders (owner) |
| 2.A #5 | bom_no | none; materials from Job Sheet paper, PDF ink, typed on Job Card | DELIBERATE | No BOM (owner) |
| 2.A #7 | qty (Qty To Manufacture, >0) | Pieces = Σ job_card_rows.production_qty (pjs:581); sheets = job_cards.sheet_quantity | PARTLY | Differs: qty per product row plus sheets. Label "Pieces to make" could read **Qty To Manufacture** |
| 2.A #8 | sales_order | job_card_rows.order_id / order_number per row (many orders) | PARTLY | Many orders per job by design. Nothing to build |
| 2.A #9 | reserve_stock | MR holds (firm holds once the MR is approved; stock-holds decisions) | PARTLY | Differs: holding is on the MR, always on; no per-WO tick. Nothing to build |
| 2.A #11 | max_producible_qty (SCIO) | — | N/A | Subcontracting inward order not in our flow |
| 2.A #12 | material_transferred_for_manufacturing | Material Issues into the job's WIP (stock_movements issue_to_job); not shown as a figure on the WO page | PARTLY | WP2: show **Material Transferred for Manufacturing** as issued qty (paper sheets issued vs asked) on the Progress section |
| 2.A #13 | additional_transferred_qty | Supplementary MRs (reprint, order increase) and `stock.over_issue_percent` | PARTLY | Show supplementary MR issues as "Additional Transferred" on Progress (WP2) |
| 2.A #15 | produced_qty (Manufactured Qty) | received = Σ live Production Receipt lines (pjs:360-370, 742-745) | SAME | — |
| 2.A #16 | process_loss_qty | processLoss from receipts (pjs:369) | SAME | — |
| 2.A #17 | disassembled_qty | — | N/A | Cartons are not disassembled; FG write-off / move is FGM |
| 2.A #19 | source_warehouse | Store location by kind (storage_locations.kind 'store') per MR line | PARTLY | Plant locations by kind, not chosen per job. Nothing to build |
| 2.A #20 | wip_warehouse | WIP location kind 'wip', special stock 'job' (pjs:541-547) | SAME | — |
| 2.A #22 | fg_warehouse (Target Warehouse) | FG location kind 'fg' at Production Receipt | SAME | — |
| 2.A #23 | scrap_warehouse | Scrap yard location kind 'scrap'; setting manufacturing.scrap_item | SAME | — |
| 2.A #25 | transfer_material_against (Work Order / Job Card) | Main materials issued to the job (WO level); floor items used at the step (Operation Card level) | PARTLY | Both modes exist side by side by item. Nothing to build |
| 2.A #26 | operations (Work Order Operation table) | operation_cards rows of the open submission (pjs:507-525); not shown on the WO page (only Shop Floor job page: ShopFloorJob.jsx:74-82) | PARTLY | WP2: **Operations** grid on the WO page with Operation, Workstation, Status, Completed Qty, Process Loss Qty, Planned Start Time, Planned End Time, Time (mins) |
| 2.A #28 | required_items (Work Order Item table) | MR lines of the job's MRs (MR page, Pick List) | PARTLY | WP2: **Required Items** grid on the WO page: Item Code, Required Qty, Transferred Qty, Consumed Qty, Returned Qty, Available Qty at Source Warehouse |
| 2.A #31 | allow_alternative_item | MR line alternativeOf (mr-rules.ts:187-203) chosen at Review | PARTLY | Alternatives decided at Review, not on the WO. Nothing to build |
| 2.A #32 | use_multi_level_bom | — | DELIBERATE | No BOM |
| 2.A #34 | skip_transfer | Floor items (glue, CMYK, varnish) used at the step without issue (pjs:262-265) | PARTLY | By item, not per WO. Nothing to build |
| 2.A #35 | from_wip_warehouse | — | N/A | Depends on skip_transfer per WO; not our model |
| 2.A #36 | update_consumed_material_cost_in_project | — | N/A | Projects and cost not used |
| 2.A #38 | **planned_start_date** (reqd, default now, allow_on_submit) | None on job_cards; booking starts "now" or the API's `from` (mps:180; ctl:352) | MISSING | WP1: column `job_cards.planned_start_date timestamptz`, field **Planned Start Date** on Production Planning (ProductionPlanDoc) and WO page, default now; planJob starts from it |
| 2.A #39 | **planned_end_date** (set on submit from operations) | None | MISSING | WP1: `job_cards.planned_end_date` = **max** plannedEnd of its booked Operation Cards (not the last row: BUG-22); read-only when it has operations |
| 2.A #40 | expected_delivery_date | Worked out, never stored: min(order_date + etc_days) of its orders (delivery-dates.ts; job-card.service.ts:972); used for MR need-by only | PARTLY | WP1: show **Expected Delivery Date** on WO page and list (from deliveryDates, or stored editable copy); warn when Planned End Date > Expected Delivery Date |
| 2.A #42 | actual_start_date | min(first entry, first machine run) (pjs:360-370), shown (WO page:90) | SAME | — |
| 2.A #43 | actual_end_date | last receipt once completed/closed (pjs:368) | SAME | — |
| 2.A #44 | lead_time (mins) | leadMinutes, shown "Lead Time" (pjs:369; WO page:91) | SAME | — |
| 2.A #46-51 | planned/actual/additional/corrective/total operating cost | job-cost.service freezes planned cost; not on screen | DELIBERATE | No cost on manufacturing screens (owner) |
| 2.A #54 | image | — | N/A | Products have no image field on the WO |
| 2.A #55 | item_name | product_name per row ("What it makes" grid) | SAME | — |
| 2.A #56 | stock_uom | Pcs (pieces), sheets for sheet steps | PARTLY | Fixed units Pcs/Sheets (operation_cards_units check). Nothing to build |
| 2.A #58 | description | — | N/A | Product description lives on the product/SOB |
| 2.A #60-61 | has_serial_no / has_batch_no | FG batch = job number at receipt (production-receipt.service.ts:308) | PARTLY | Always batched by job; no serials. Nothing to build |
| 2.A #63 | batch_size (FG batch size) | — | N/A | One FG batch per job by design |
| 2.A #65 | non_stock_items (Additional Costs as per BOM) | — | DELIBERATE | No BOM, no cost |
| 2.A #67 | secondary_items (as per BOM) | Scrap goes to scrap yard as one scrap item | DELIBERATE | No BOM |
| 2.A #69 | project | — | N/A | No projects |
| 2.A #70 | subcontracting_inward_order | — | N/A | Customer-provided material is a separate open gap (ERPNext comparison) |
| 2.A #71 | production_plan | job_cards.sheet_id → Job Sheet / Gang Job (sch-prod:241) | DELIBERATE | Job Sheet / Gang Job is our Production Plan (owner). Show it as **Production Plan** link in the WO connections (WP2) |
| 2.A #72 | mps | — | MISSING | Part D (MPS). Not built |
| 2.A #73 | material_request | MRs made from the Job Card (pjs:568, connections) | PARTLY | Direction differs: MR comes from the WO, not WO from an MR. Nothing to build |
| 2.A #75-80 | material_request_item, SCIO item, sales_order_item, PP sub-assembly item, PP item, product bundle item (hidden links) | job_card_rows.order_id / sob_id per row | PARTLY | Row-level links exist (order, SOB). Sub-assembly/bundle N/A |
| 2.A #82 | status (Draft…Cancelled) | documents.status via JC lifecycle (prm:140-160) | PARTLY | See §3 |
| 2.A #83 | track_semi_finished_goods | — | N/A | No semi-finished BOMs |
| 2.A #85 | amended_from | job_card_submissions (one open, others withdrawn) | PARTLY | See §1 amend |

## 2.B Work Order Operation fields (ours: operation_cards, one per step)

| Spec ref | ERPNext item | Our equivalent | Verdict | What to build |
|---|---|---|---|---|
| 2.B #2 | operation (Link Operation) | operation_cards.operation, FK to operation_types (sch-mfg:68, 129) | SAME | — |
| 2.B #3 | status Pending / Work in Progress / Completed | OPC lifecycle open / work_in_progress / on_hold / completed / cancelled (mfm:48-67) | PARTLY | Our Job Card (OPC) states fold into the operation; show **Pending** for open in the WO Operations grid (WP2) |
| 2.B #4 | completed_qty | Σ good of live entries (operation-card.service figures; ShopFloorJob "Gave / planned") | SAME | — |
| 2.B #5 | process_loss_qty | waste + not accounted of entries | SAME | — |
| 2.B #6 | pending_qty | available to take (step-flow availableTo) | PARTLY | Show **Pending Qty** = planned in − taken in the WO Operations grid |
| 2.B #8 | bom | — | DELIBERATE | No BOM |
| 2.B #9 | workstation_type | Machine has machine_type_id (sch-pm:131); operation_cards has no type column | MISSING | WP4: `operation_cards.machine_type_id`; a step may name a **Workstation Type** and booking picks a free machine of it |
| 2.B #10 | workstation | operation_cards.machine_id (sch-mfg:77) | SAME | — |
| 2.B #11 | sequence_id (same number = parallel) | seq unique per submission (sch-mfg:112); parallel only for gang branches via sourceOf (step-flow.ts) | PARTLY | Differs: no user sequence id; a gang job's products run side by side. Generic parallel steps: optional later (WP3) |
| 2.B #12 | quality_inspection_required | Process Master in-process check tick (operation types), gate settings CHECK_MISSING / CHECK_REJECTED (mfm:168-169) | SAME | — |
| 2.B #14-15 | bom_no / finished_good (semi-finished) | — | N/A | No semi-finished goods |
| 2.B #16 | is_subcontracted | operation_cards.outside + supplier_id (sch-mfg:78-79) | SAME | — |
| 2.B #17-18 | skip_material_transfer / backflush_from_wip_warehouse | Floor items used at the step (materialStepOf) | PARTLY | By item, not per operation. Nothing to build |
| 2.B #20-22 | source / wip / fg warehouse per operation | — | N/A | Plant locations by kind |
| 2.B #24 | description (Operation Description) | operation_types.description (sch-pm:47), not per card | PARTLY | Show it on the OPC page (C part). Nothing for B |
| 2.B #26 | planned_start_time | operation_cards.planned_start = true start of the booking (sch-mfg:99; mps:225) | SAME | Show it in the WO Operations grid (WP2) |
| 2.B #30 | planned_end_time | operation_cards.planned_end (sch-mfg:100) | SAME | Same |
| 2.B #27 | hour_rate | machines.cost_per_hour (not on screen) | DELIBERATE | No cost |
| 2.B #28 | time_in_mins (reqd, > 0) | setup_minutes + run_minutes (sch-mfg:85-86; ops:26-29 make-ready + qty ÷ speed) | PARTLY | Differs: from machine speed and make-ready (richer), not BOM time × qty. A step with 0 minutes is skipped, not refused (see 5.3 #11) |
| 2.B #31 | batch_size | — | MISSING | WP7 (low): Operation master **Create Job Card based on Batch Size** + **Batch Size**; split a step into cards per batch. Only if the owner needs it |
| 2.B #32 | planned_operating_cost | — | DELIBERATE | No cost |
| 2.B #34 | actual_start_time | first entry / run of the card (OPC page) | PARTLY | Show **Actual Start Time** per operation in the WO Operations grid |
| 2.B #35 | actual_operation_time | Σ entry minutes (make_ready_minutes + running_minutes) | PARTLY | Show in grid |
| 2.B #37 | actual_end_time | final entry time | PARTLY | Show in grid |
| 2.B #38 | actual_operating_cost | — | DELIBERATE | No cost |

## 2.C Work Order Item fields (ours: MR lines of the job's MRs)

| Spec ref | ERPNext item | Our equivalent | Verdict | What to build |
|---|---|---|---|---|
| 2.C #1 | operation (which step takes it) | materialStepOf (plan-steps.ts) by Process Master material types | PARTLY | Worked out, not stored per line. Show the step in Required Items grid (WP2) |
| 2.C #2 | item_code | MR line item | SAME | — |
| 2.C #3 | source_warehouse | store location of the issued lot | PARTLY | Plant store by kind |
| 2.C #4 | operation_row_id | — | N/A | Worked out by step |
| 2.C #6-7 | item_name / description | MR line item name | SAME | — |
| 2.C #8 | allow_alternative_item | MR line alternativeOf | PARTLY | Decided at Review |
| 2.C #9 | include_item_in_manufacturing | — | N/A | All job items are manufacturing items |
| 2.C #11 | required_qty | MR line quantity | SAME | — |
| 2.C #12 | stock_uom | MR line uom | SAME | — |
| 2.C #13-14 | rate / amount | — | DELIBERATE | No cost |
| 2.C #16 | transferred_qty | issued (Material Issue lines) | SAME | Show in WO Required Items grid (WP2) |
| 2.C #17 | consumed_qty | used_by_job movements at receipt + materials used at step entries | PARTLY | Show **Consumed Qty** in grid |
| 2.C #18 | returned_qty | return_from_job movements (leftovers) | SAME | Show in grid |
| 2.C #20 | available_qty_at_source_warehouse | Review Stock ▸ popup per MR line; check() short/free (pjs:144-148) | PARTLY | Show in grid |
| 2.C #21 | available_qty_at_wip_warehouse | wipOf (pjs:541-547) | SAME | — |
| 2.C #23 | stock_reserved_qty | MR line holds | PARTLY | Show "Held" in grid |
| 2.C #24 | is_additional_item | supplementary MR lines | PARTLY | — |
| 2.C #25 | is_customer_provided_item | — | MISSING | Customer-supplied board is an open gap from the ERPNext comparison; outside Part B |
| 2.C #26 | voucher_detail_reference | — | N/A | — |

## 2.D Work Order Additional Item

| Spec ref | ERPNext item | Our equivalent | Verdict | What to build |
|---|---|---|---|---|
| 2.D #1-7 | item_code, type, qty, uom, rate, amount (virtual, from BOM) | — | DELIBERATE | No BOM, no cost |

## 2.E / 7 / 7.1 Manufacturing Settings (ours: settings rows, System Settings › Production)

| Spec ref | ERPNext item | Our equivalent | Verdict | What to build |
|---|---|---|---|---|
| 2.E layout, §7 | Single doctype "Manufacturing Settings", tabs BOM and Production / Job Card and Capacity Planning, permission Manufacturing Manager | settings.define in mfm:141-171, shown in System Settings › Production group (sset:83-123), right inventorySettings_read; per tenant/company/plant | PARTLY | WP5: split a **Manufacturing Settings** group (or page) with ERPNext's section names: Raw Materials Consumption, Overproduction for Sales and Work Order, Extra Material Transfer, Job Card and Capacity Planning, Capacity Planning |
| 2.E #3 | material_consumption (Allow Continuous Material Consumption) | Always on: materials used at step entries (operation_card_row_materials) and backflushed at receipt | PARTLY | Behaviour always on; no switch. Nothing to build |
| 2.E #4 | get_rm_cost_from_consumption_entry | — | DELIBERATE | Cost |
| 2.E #6 | backflush_raw_materials_based_on (BOM / Material Transferred) | Fixed "Material Transferred for Manufacture": receipt uses what is in the job's WIP (production-receipt.service.ts:202-261) | PARTLY | No BOM, so only the transferred basis exists. Nothing to build |
| 2.E #7 | validate_components_quantities_per_bom | — | DELIBERATE | No BOM |
| 2.E #9 | update_bom_costs_automatically | — | DELIBERATE | No BOM, no cost |
| 2.E #11 | allow_editing_of_items_and_quantities_in_work_order | Job Card's "Material for this job" box and MR editable until approved; approved MR stays approved, new items wait on Review | PARTLY | Different control point (MR). Nothing to build |
| 2.E #13 | overproduction_percentage_for_sales_order | production.max_over_order: pieces above pending on a Job Sheet row (production-rules.ts:68-72), default 5000 pieces | PARTLY | Differs: absolute pieces, not %. WP5: optional % form **Overproduction Percentage For Sales Order** (keep pieces as the default) |
| 2.E #15 | overproduction_percentage_for_work_order | manufacturing.over_production_pct, label "Overproduction Percentage For Work Order", default 5 (mfm:160; production-receipt.service.ts:75-93) | SAME | Default 5 is the owner's (ERPNext 0) |
| 2.E #17 | transfer_extra_materials_percentage | stock.over_issue_percent (stock.module.ts:130) | PARTLY | Same idea, on the MR issue. WP5: show it in Manufacturing Settings with label **Transfer Extra Raw Materials to WIP (%)** |
| 2.E #20 | add_corrective_operation_cost_in_finished_good_valuation | manufacturing.rework_cost_in_fg (mfm:146) | SAME | — |
| 2.E #21 | enforce_time_logs | manufacturing.enforce_time_logs (mfm:162; operation-card.service.ts:641) | SAME | — |
| 2.E #23 | job_card_excess_transfer | stock.over_issue_percent on the MR issue | PARTLY | Nothing to build |
| 2.E #25 / 7.1 | disable_capacity_planning | manufacturing.plan_on_submit (inverted, default on) (mfm:150; pjs:258) | SAME | — |
| 2.E #26 / 7.1 | allow_overtime ("Plan time logs outside Workstation working hours") | manufacturing.allow_overtime (mfm:153; mps:55, 83) | PARTLY | Differs: ours ignores hours only; holidays and working days still apply (ERPNext also drops the holiday check). Keep ours (deliberately better) |
| 2.E #27 / 7.1 | allow_production_on_holidays | manufacturing.production_on_holidays (mfm:154; mps:56, 84) | SAME | Ours also opens the weekly days off |
| 2.E #29 / 7.1 | capacity_planning_for_days (30) | manufacturing.capacity_planning_days, 1-366, default 30 (mfm:155; mps:57) | PARTLY | Differs: window counted from booking start (now), not from planned_start_date; 0 not allowed (min 1). Fix with WP1 (count from Planned Start Date) |
| 2.E #30 / 7.1 | mins_between_operations (blank/0 → 10) | manufacturing.mins_between_operations, 0-1440, default 10, 0 means 0 (mfm:152; mps:54) | DELIBERATE | Owner 2026-12-01 kept "0 = 0" (explicit, no hidden default) |
| 7.1 BUG-17 | Negative mins_between_operations accepted | schema min 0 (mfm:152) and Math.max(0, …) (mps:54) | ERPNEXT-BUG | Ours already refuses |
| 2.E #32 | set_op_cost_and_secondary_items_from_sub_assemblies | — | DELIBERATE | No BOM, no cost |
| 2.E #34 | make_serial_no_batch_from_work_order | FG batch = job number made at receipt | PARTLY | Always on, batch only. Nothing to build |
| §7 | before_save reset_values, tour | — | N/A | UI tour not used |
| §7 | Default WIP / FG / scrap warehouses on Company | Plant's locations by kind (wip, fg, scrap); one each per plant (dev: 1 each) | PARTLY | Fixed by kind, not a company field. Nothing to build |
| ours only | Working days (manufacturing.working_days) | defined (mfm:148) but not editable on System Settings (sset:236) | PARTLY | WP5: make **Working days** editable next to the capacity planning settings |

## 2.1 / 2.2 How planning values are set

| Spec ref | ERPNext item | Our equivalent | Verdict | What to build |
|---|---|---|---|---|
| 2.1 | planned_start_date: user default now; from Production Plan item; never changed by server | — | MISSING | WP1 (above) |
| 2.1 | planned_end_date overwritten on submit = last row's planned_end_time | — | MISSING | WP1: set to max plannedEnd on every (re)plan |
| 2.1 BUG-22 | last row ≠ latest end | — | ERPNEXT-BUG | Ours must use max(plannedEnd); write it so |
| 2.1 | expected_delivery_date from SO item when blank | deliveryDates (order date + ETC days) | PARTLY | WP1 show it |
| 2.1 | actual_start/end: min/max of operation actual times; stock entry dates without operations | first entry/run; last receipt (pjs:360-370) | SAME | — |
| 2.1 | lead_time = actual end − start (mins) | leadMinutes (pjs:369) | SAME | — |
| 2.1 BUG-11 | lead_time never saved without operations | computed on read, every job | ERPNEXT-BUG | Ours already correct |
| 2.1 | qty > 0, whole-number UOM | Job Sheet production checked whole > 0 (production-rules.ts:23-25, 68-72) | SAME | — |
| 2.1 | produced_qty from Manufacture entries | receipts | SAME | — |
| 2.1 | process_loss_qty from entries | receipts' process_loss | SAME | — |
| 2.1 | material_transferred_for_manufacturing | issue_to_job movements | PARTLY | Not stored/shown (WP2) |
| 2.1 | additional_transferred_qty ≤ qty × (1 + %) | over_issue_percent per MR line | PARTLY | — |
| 2.1 | status via get_status | lifecycle transitions (prm:140-160) | PARTLY | See §3 |
| 2.2 | Operation columns copied from BOM Operation | Plan from routing/card steps, machine, Process Master (ops:117-154; pjs:240-253) | DELIBERATE | No BOM; routing + Production Planning |
| 2.2 | time_in_mins > 0 at validate | 0-minute steps skipped at booking ("no planned minutes", mps:210) | PARTLY | WP3: say it on the submit check as a warning ("Operation Time must be greater than 0 for Operation {0}") |
| 2.2 | sequence_id rule | seq generated 1..n | N/A | Not typed by users |
| 2.2 | batch_size overwritten with WO qty | — | N/A | No batch cards |
| 2.2 | planned_start/end_time = last slot of last card (F1) | true booking span | ERPNEXT-BUG | Ours already correct (see §6.7) |
| 2.2 | Operation status from completed + loss vs qty, over-production cap | OPC completed by final entry; "Completed Qty cannot be greater" analogue: taken ≤ available (step-flow) | PARTLY | Differs: final entry closes, not qty reached |
| 2.2 | completed/process loss/pending from job cards | from entries | SAME | — |
| 2.2 | actual times per operation | entries/timers | PARTLY | Show on grid |
| 2.3 | Required items from BOM, reset each save unless editing allowed | MR from Job Sheet paper, PDF ink, typed box | DELIBERATE | No BOM |

## 3. Statuses and transitions

| Spec ref | ERPNext item | Our equivalent | Verdict | What to build |
|---|---|---|---|---|
| §3 | Draft | open (Job Card before Send for material issue) | PARTLY | Word differs ("Open"); kept because the Job Card exists before submission |
| §3 | Submitted (never set, shown Not Started) | — | N/A | — |
| §3 | Not Started | not_started (prm:144) | SAME | — |
| §3 | In Process (material transferred, or any operation not Pending, or partial manufacture) | in_process on the first Material Issue (job-card.service.ts:883-890) | PARTLY | Differs: an operation can't start before material (operation-card.service.ts:565), so "operation started" can't happen first. Nothing to build |
| §3 | Stock Reserved / Stock Partially Reserved | MR "Stock Complete" in the submit check (pjs:143) | PARTLY | Not a WO status. Nothing to build |
| §3 | Completed (produced + loss ≥ qty) | completed by final receipt or all products received (prm:150; production-receipt.service.ts:329, 531) | SAME | — |
| §3 | Stopped | stopped with a reason (prm:148; pjs:317-324) | SAME | — |
| §3 | Closed | closed with a reason (prm:155; pjs:442-470) | SAME | — |
| §3 | Cancelled | Job Card cancelled only from open (prm:159); a submitted job goes "Back to open" instead | PARTLY | Differs: cancel-and-amend becomes withdraw. Keep |
| 3.1 | get_status pseudocode | lifecycle actions fired by issue / receipt / stop / close | PARTLY | Event driven, not recomputed. Nothing to build |
| 3.2 | update_status; Closed never changes again | Closed changes only by Re-open when manufacturing.reopen_closed is on (default off) (pjs:478-497) | SAME | — |
| 3.3 | (new) save → Draft | Job Card made open | SAME | — |
| 3.3 | Draft → Submit → Not Started | submit (pjs:225-267) | SAME | — |
| 3.3 | Draft discard → Cancelled | cancel from open | SAME | — |
| 3.3 | Not Started → In Process on Material Transfer | first Material Issue (job-card.service.ts:888) | SAME | — |
| 3.3 | Not Started → In Process on first job card time log | not possible: entries need in_process (operation-card.service.ts:565-567) | PARTLY | Our rule: material first |
| 3.3 | In Process → Completed | finish (production-receipt.service.ts:329) | SAME | — |
| 3.3 | skip_transfer partial manufacture → In Process | — | N/A | — |
| 3.3 | Stop → Stopped "Work Order has been Stopped" | stop with reason; toast "{number} stopped" (WO page:151) | SAME | Words differ slightly. Optional: toast **Work Order has been Stopped** |
| 3.3 | Stopped → Re-open → recomputed | reopen → not_started, then start if anything issued (pjs:327-333) | SAME | — |
| 3.3 | Close (confirm "can't be resumed") | Close with reason and close check (pjs:402-470; CloseJobDialog) | SAME | — |
| 3.3 | Closed → Stop / Re-open refused | lifecycle; reopen_closed setting off by default (pjs:481-483) | SAME | — |
| 3.3 | Stopped → Cancel refused | withdraw only from not_started/in_process (prm:147) | SAME | — |
| 3.3 | Cancel allowed without stock entry / submitted job card | withdraw refused when anything issued or any OPC entry (pjs:302-304) | SAME | — |
| 3.3 | Cancel with submitted stock entry → error | assertNothingIssued (pjs:302) | SAME | — |
| 3.3 | Cancel with submitted job card → LinkExistsError | "has entries on its Operation Cards: reverse them first" (pjs:304) | SAME | — |
| 3.3 note / BUG-10 | Closed WO can be cancelled server side | withdraw not allowed from closed | ERPNEXT-BUG | Ours already correct |
| 3.3 note | Close accepted for a Completed WO via API | closeCheck blocks completed (pjs:405) | ERPNEXT-BUG | Ours already correct |

## 4. Client behaviour (form)

| Spec ref | ERPNext item | Our equivalent | Verdict | What to build |
|---|---|---|---|---|
| 4.1 | custom_make_buttons (Start, Create Pick List, Create Job Card) | Status menu and primary button (WO page:180-193) | PARTLY | See 4.4 |
| 4.1 | set_query filters (warehouses by company, SO with the item, BOM by item, item stock items, project) | — | N/A | No such typed links on our WO |
| 4.1 | Operation grid row indicator green when done | ShopFloorJob lane states coloured | PARTLY | Use in WO Operations grid (WP2) |
| 4.2 | onload defaults (status Draft, default warehouses, scrap wh mandatory) | — | N/A | Locations fixed by kind |
| 4.3 | intro "Submit this Work Order for further processing." | headline "Ready: send it for material issue." (WO page:247) | PARTLY | Words differ (owner's "Send for material issue"). Keep |
| 4.3 | toggle_items_editable, fg mandatory, hide empty operations | — | N/A | — |
| 4.4 | Create Job Card (manual, pending qty per operation) | None; cards are made at submit; extra cards only corrective / rework (rework.service.ts) | MISSING | WP7: **Create Job Card** dialog for a step whose cards cover less than the qty (e.g. a step added after submit or a split); table Operation, Workstation, Pending Qty, Quantity to Manufacture |
| 4.4 | Create ▸ BOM (from consumption) | — | DELIBERATE | No BOM |
| 4.4 | Create ▸ Disassemble Order | — | N/A | Cartons are not disassembled |
| 4.4 | Return Components (Closed/Completed) | "Return material to the store…" (in process) and Close-out › Leftovers (completed/closed) (pjs:341-354; WO page:189) | PARTLY | Differs: also while in process; refused while stopped. Keep |
| 4.4 | Alternate Item (draft) | MR alternatives at Review | PARTLY | — |
| 4.4 | Status ▸ Close | Status ▸ Close… (WO page:188) | SAME | — |
| 4.4 | Status ▸ Stop | Status ▸ Stop… (WO page:185) | SAME | — |
| 4.4 | Status ▸ Re-open (Stopped) | primary "Re-open" when stopped (WO page:181) | SAME | — |
| 4.4 | Create Pick List (qty prompt) | Pick List page from the job (pjs:376-382; PickList.jsx) | PARTLY | Differs: whole remaining, no for-qty prompt. Nothing to build |
| 4.4 | Material Request (Material Transfer type) | MR made from the Job Card before submit; supplementary MRs | PARTLY | Nothing to build |
| 4.4 | Start (Material Transfer for Manufacture, qty prompt) | Draft Material Issue made at submit; store issues on Issue Material (pjs:260, 274-283) | PARTLY | Owner flow (one step, one button). Nothing to build |
| 4.4 | Additional Material Transfer | supplementary MR / over_issue_percent | PARTLY | — |
| 4.4 | Material Consumption | step entries use floor materials | PARTLY | — |
| 4.4 | Finish (Manufacture, qty prompt) | Finish & Quality → Production Receipt (ctl:183-207) | SAME | — |
| 4.4 | Reserve / Unreserve / Reserved Stock | MR holds; Move hold (stock holds decisions) | PARTLY | — |
| ours only | Plan on machines (re-books the open cards) | Status ▸ Plan on machines (WO page:187; ctl:346-358) | PARTLY | ERPNext has no re-plan. WP1: let it take **From** (planned start) in a small dialog; the API already accepts `from` |
| 4.5.1 | Create Job Card dialog + "Please select atleast one operation to create Job Card" | — | MISSING | WP7 |
| 4.5.2 | Select Quantity prompt (Max, overproduction, process loss) | Finish form max per product (production-receipt.service.ts:93, 224-226) | SAME | — |
| 4.5.3 | Disassemble dialog | — | N/A | — |
| 4.6 | Progress: items produced / in progress / lost / disassembled | WorkOrderProgress: Produced, Process Loss, Pending (WO page:59-95) | PARTLY | WP2: add "{0} items in progress" (issued sheets not yet received) |
| 4.6 | Operations progress bars per status | laneSummary on Shop Floor (pjs:591) | PARTLY | WP2: "{status} Operations: {names}" bars on the WO page |
| 4.7 | Field events (company, source_warehouse, production_item, project, bom_no, qty re-fetch, skip_transfer, costs, before_submit, item/workstation/time events) | — | N/A | Our WO fields are computed, not typed; qty changes on the Job Sheet re-plan the card (job-card.service.ts:187-193) |

## 5. Server behaviour

| Spec ref | ERPNext item | Our equivalent | Verdict | What to build |
|---|---|---|---|---|
| 5.1 | onload flags | job() returns reopenClosedAllowed etc. (pjs:615) | SAME | — |
| 5.2 | before_insert auto reserve for serial SO | — | N/A | — |
| 5.3 #1 | Item template → refused | — | N/A | Products are not templates |
| 5.3 #2 | validate_bom_no | routing must exist: "{sob}: {product} has no active routing at this plant" (ops:123) | DELIBERATE | No BOM; routing check is ours |
| 5.3 #3 | validate_sales_order (on hold / closed SO) | orderBlocks: "Order {n} is closed/cancelled: nothing more is made for it" blocks submit (pjs:208-213) | SAME | — |
| 5.3 #4-7 | default warehouses, operation warehouses, company check, skip wip | plant locations by kind | N/A | — |
| 5.3 #8 | calculate_operating_cost | job-cost.service freeze | DELIBERATE | No cost on screen |
| 5.3 #9 | validate_qty > 0, fraction | checkProduction (production-rules.ts:68-72) | SAME | — |
| 5.3 #10 | validate_transfer_against | — | N/A | — |
| 5.3 #11 | Operation Time must be > 0 | skipped at booking, said only in the plan response (mps:210-215) | PARTLY | WP3: submit check warning per 0-minute step |
| 5.3 #12 | status = get_status | lifecycle | PARTLY | — |
| 5.3 #13 | Workstation or Workstation Type mandatory at submit | plan block "{step}: no machine or job worker (set it on the Process Master)" blocks submit (ops:152; pjs:197, 232) | PARTLY | Differs: no Workstation Type alternative (WP4) |
| 5.3 #14 | reset_use_multi_level_bom | — | DELIBERATE | No BOM |
| 5.3 #15 | reserve fg warehouse for SO | — | N/A | — |
| 5.3 #16 | Planned End Date cannot be before Planned Start Date | DB check on operation_cards (planned_end ≥ planned_start) (sch-mfg:110); nothing on the job | PARTLY | WP1: same check on job_cards when the dates exist |
| 5.3 #16 | Actual End Date cannot be before Actual Start Date | computed | N/A | — |
| 5.3 #17-19 | fill source wh, UOM integer, re-fetch required items | MR lines, units with decimals (units.ts) | PARTLY | — |
| 5.3 #20 | auto reserve stock | MR holds on approval | PARTLY | — |
| 5.3 #21 | validate_operations_sequence | — | N/A | seq generated |
| 5.3 #22 | SCIO | — | N/A | — |
| 5.3.1 | validate_sales_order full algorithm (SO item match, delivery date, project) | Job Sheet rows come from SOBs of orders; order closed/cancelled blocks | PARTLY | — |
| 5.3.1 | Cannot produce more Item than SO qty (+ %; closed WOs excluded) | Job Sheet row ≤ pending + max_over_order pieces (production-rules.ts:68-72) | PARTLY | Pieces not %; see 2.E #13 |
| 5.3.2 | Sequence ID messages | — | N/A | — |
| 5.4 | before_submit: plan quantities, serial/batch | — | N/A | — |
| 5.5 #1 | WIP / Target warehouse required | fixed plant locations | N/A | — |
| 5.5 #2 | SO work_order_qty | worked out per order on read (job-card.service.ts ~950-965) | PARTLY | Not stored (progress figures computed). Part D |
| 5.5 #3 | update_ordered_qty (Production Plan) | — | DELIBERATE | No Production Plan doc |
| 5.5 #4 | reserved_qty_for_production (Bin) | MR holds worked out | PARTLY | Part D |
| 5.5 #5 | MR completed qty | — | N/A | WO not made from an MR |
| 5.5 #6 | planned_qty of FG (Bin) | — | MISSING | Part D (projected qty) |
| 5.5 #7 | create_job_card (capacity planning) | one Operation Card per planned step at submit, then planJob when plan_on_submit (pjs:240-258) | SAME | See §6 for scheduling differences |
| 5.5 #8-9 | stock reservation, SCIO | — | N/A | — |
| 5.6 | on_cancel (validate_cancel, undo SO/MR/bins) | withdraw cancels draft issues and OPCs (pjs:298-314) | SAME | — |
| 5.6 | Nothing done to job cards on cancel | withdraw cancels the Operation Cards (frees their bookings) | ERPNEXT-BUG | Ours already correct (BUG-8 for cancel) |
| 5.7 | get_items_and_operations_from_bom | JobPlanService.of (job-plan.service.ts:96-131) | DELIBERATE | Routing, not BOM |
| 5.7 | make_bom | — | DELIBERATE | — |
| 5.7 | make_work_order | Job Card made from Job Sheet | DELIBERATE | — |
| 5.7 | get_item_details / default BOM | — | DELIBERATE | — |
| 5.7 | check_if_scrap_warehouse_mandatory | — | N/A | — |
| 5.7 | set_work_order_ops (reload ops) | Production Planning saves card steps (job-plan.service.ts:61-68) | PARTLY | Before submit only |
| 5.7 | make_stock_entry (transfer / manufacture / disassemble) | Material Issue, Production Receipt | PARTLY | — |
| 5.7 | get_disassembly_available_qty | — | N/A | — |
| 5.7 | get_default_warehouse | — | N/A | — |
| 5.7 | stop_unstop | stop / reopen (pjs:317-333) | SAME | — |
| 5.7 | close_work_order (+ WIP job card guard) | close + closeCheck (pjs:402-470) | SAME | Ours also blocks job work out, QC waiting, pieces not received |
| 5.7 | query_sales_order / get_bom_operations | — | N/A | — |
| 5.7 | make_job_card (dialog) | — | MISSING | WP7 |
| 5.7 | create_pick_list | pickList (pjs:376-382) | SAME | — |
| 5.7 | make_material_request | MR from Job Card | PARTLY | — |
| 5.7 | make_stock_return_entry | returnLeftovers (pjs:341-354) | SAME | — |
| 5.7 | stock reservation entries | MR holds | PARTLY | — |
| 5.8 | serial/batch at submit | batch = job number at receipt | PARTLY | — |
| 5.9 | Hooks into SO, PP, MR, Bin, SRE; from Job Card and Stock Entry back into WO | Worked out on read (operations, receipts, issues); not stored | PARTLY | Progress roll-ups are computed (ERPNext comparison item 3). Part D |

## 6. Planning path (algorithms)

| Spec ref | ERPNext item | Our equivalent | Verdict | What to build |
|---|---|---|---|---|
| Alg A | Operations copied from BOM, time = BOM time ÷ BOM qty × WO qty; fixed_time kept | planOperations: routing / card steps; minutes = make-ready + planned in ÷ speed per hour (ops:26-29, 117-) | PARTLY | Richer (per machine speed, passes, sides, gang). Keep |
| Alg A | Batch-size op: time per batch | — | N/A | No batch ops |
| Alg A BUG-6 | Later ops divided by batch size | — | ERPNEXT-BUG | N/A to us now; when WP7 batches are built, compute each step's time from its own figures only |
| Alg A | Multi-level BOM sub-assembly ops first | — | DELIBERATE | No BOM |
| Alg B | On submit: for each operation, cards per batch, prepare_data_for_job_card | pjs:240-258: one OPC per step, then mps.planJob (168-232) | SAME | — |
| Alg B | planned_end_date = operations[-1].planned_end_time | — | MISSING | WP1: = max plannedEnd (BUG-22) |
| Alg B | plan_days default 30 (`or 30`) | default 30, min 1 (mfm:155) | SAME | — |
| prepare_data | operation planned times = last slot of card | booking span (mps:225) | ERPNEXT-BUG | Ours correct |
| prepare_data | **CapacityError** when end > plan_days after planned start: submit refused, "Unable to find the time slot in the next {0} days for the operation {1}. Please increase the 'Capacity Planning For (Days)' in the Manufacturing Settings." | Step left unbooked with "no free time on {machine} within {n} days (the capacity planning days)"; on submit the skipped list is thrown away (pjs:258 ignores planJob's result) | MISSING | WP3: owner decided **warn and show** by default; setting `manufacturing.no_slot` = warn / refuse (refuse = ERPNext's message, exact words). Return skipped steps from submit, show them on the WO page headline and in a toast; keep a "Not booked" state per OPC |
| prepare_data | Disabled capacity planning: arithmetic times in memory, op times NULL, planned_end_date arithmetic (BUG-7) | plan_on_submit off: nothing booked; "Plan on machines" books later | PARTLY | WP1: with planning off, still compute Planned End Date from the calendar without booking (no NULL dates) |
| prepare_data BUG-7 | Planned times never saved with planning off; end ignores hours/holidays | — | ERPNEXT-BUG | Ours: compute with working time (WP1) |
| Alg C | split_qty_based_on_batch_size (one card per batch) | one card per step | MISSING | WP7 (low priority) |
| Alg D | Job Card fields (for_quantity, time_required, warehouses, sequence, hour_rate, status Open) | operation_cards insert (pjs:243-252): planned_in/out, minutes, machine, outside, operator, tools, status open | SAME | — |
| Alg D | "Job card {link} created" alert per card | submit toast says the Material Issue only | PARTLY | WP3: submit result lists the Operation Cards made and their bookings |
| Alg D | time_required replaced by Σ slot minutes | — | N/A | One span per card |
| Alg D | make_job_card path: no scheduling, messages 36/37 | — | MISSING | WP7 |
| Alg E | First op starts at WO planned_start_date | starts at now (or API `from`) (mps:180) | MISSING | WP1: from job_cards.planned_start_date (default now; never in the past: max(now, planned start)) |
| Alg E | Next op = previous end + gap | readyAfter: source step's end + gap (mps:194-199) | SAME | — |
| Alg E | Same sequence_id → parallel, next group after the latest end | gang products after separation run side by side (sourceOf); next step after its own source | PARTLY | Generic parallel groups missing; gang parallel exists. WP3 optional: honour a "parallel with previous" flag on a plan step |
| Alg E | gap 0/blank = 10 min | 0 = 0, default 10 | DELIBERATE | Owner |
| Alg E | "Capacity Planning Error, planned start time can not be same as end time" | 0-minute steps skipped; bookCard uses ≥ 1 minute (mps:245) | SAME | — |
| Alg E BUG-2 | Parallel op copies previous row's last slot | readyAfter uses the source's end only | ERPNEXT-BUG | Ours correct |
| Alg F | schedule_time_logs loop | firstFree over working windows (cal:88-99) | SAME | — |
| Alg F | **Job Card Scheduled Time** rows, one per working slot | one plannedStart/plannedEnd span crossing breaks and days (sch-mfg:99-100) | MISSING | WP4: child table `operation_card_slots (opc_id, from_at, to_at, minutes)` written by planJob/bookCard; board and OPC page show slots; machine load per day exact |
| Alg F | No workstation → first workstation of the type | — | MISSING | WP4: pick the first **free** active machine of the Workstation Type (earliest finishing slot), not just the first by creation |
| Alg F | Clash → move to clash end **+ mins_between_operations** | clash → snap to clash end, no gap (cal:96) | PARTLY | WP4: add the gap after another job's booking on the same machine (owner list item 7); keep 0 = 0 |
| Alg F | get_overlap_for: Time Log rows of any non-cancelled card + Scheduled rows of draft unworked cards | bookingsOf: every non-cancelled card's booking incl. started/completed + downtime (mps:134-146) | PARTLY | Ours stricter. WP4: release the unused tail of a booking when a card completes early (planned_end → completion time), so finished cards stop holding future time |
| Alg F | Employee on another workstation → error | operator can't run two cards (timers; DESK_TIME_CHECK) | PARTLY | — |
| Alg F | production_capacity lanes (capacity 2 = two cards side by side) | machine runs one card at a time (cal header) | MISSING | WP4: `machines.production_capacity int default 1` (label **Production Capacity**); firstFree counts overlapping bookings < capacity |
| Alg F | check_workstation_time: hours table in order, split across slots | windowsOf: merged shift windows per day (cal:37-60), endAfter spans windows (cal:71-82) | SAME | — |
| Alg F | No working hours → round the clock, no holiday check | machine's own hours, else plant shifts, else round the clock; holidays always checked (mps:73-87) | PARTLY | Better than ERPNext (plant shifts). Keep |
| Alg F | Overtime → ignore hours and holidays | ignore hours only (mps:83-84) | PARTLY | Keep ours (holidays respected) |
| Alg F | Holiday → next non-holiday day, same clock time (S2g) | snap to the first working moment of the next working day (shift start) | PARTLY | Ours does not lose the start of the shift; keep |
| Alg F | Holiday List: Workstation's else Company's | machine's → plant's → company's (mps:80; holiday-lists.service listFor) | SAME | Ours one level more |
| Alg F BUG-3 | Start before shift / in a break skips the whole day | snap returns the next window start same day (cal:63-68) | ERPNEXT-BUG | Ours correct |
| Alg F BUG-4 | Start at slot end saves a 0-minute slot | snap skips a window when at == its end (cal:65) | ERPNEXT-BUG | Ours correct; keep when slots (WP4) are written |
| Alg F BUG-5 | Batch cards each scheduled for the whole op time | — | ERPNEXT-BUG | When WP7 is built: each batch card books its own minutes |
| §6.7 / BUG-1 / F1 | Operation planned start = last slot only | true first start and last end (mps:225) | ERPNEXT-BUG | Ours correct |
| §6.8 | Stop: job cards and slots kept, still block | stop leaves OPCs open with bookings (pjs:317-324): still block | PARTLY | Same as ERPNext. WP3: setting `manufacturing.stop_releases_bookings` (default on): Stop takes the bookings off; Re-open re-plans from now |
| §6.8 | Close: slots kept, still block (BUG-8) | close cancels open OPCs → bookings stop counting (pjs:451-454; mps:144 excludes cancelled) | ERPNEXT-BUG | Ours correct |
| §6.8 | Cancel: slots kept (BUG-8) | withdraw cancels OPCs (pjs:309-311) | ERPNEXT-BUG | Ours correct |
| §6.8 | Job card of Stopped/Closed WO can't be changed | "is stopped: open it again first" (operation-card.service.ts:566) | SAME | — |
| §6.8 BUG-9 | Close not blocked by a draft card with running time | closeCheck blocks any work_in_progress / on_hold card (pjs:408-409) | ERPNEXT-BUG | Ours correct |
| §6.8 BUG-12 | Edit planned dates after submit: no reschedule, no end ≥ start | — (no dates yet); "Plan on machines" re-plans; Book by hand refuses clashes (mps:238-265) | ERPNEXT-BUG | WP1: changing Planned Start Date after submit re-plans the open cards (planJob from it); refuse end < start |
| ours only | Book by hand ignores step order | bookCard checks working time, clash, downtime, not the previous step | PARTLY | WP3: refuse a start before the source step's planned end + gap; offer to re-plan later steps |

## 8. Reports

| Spec ref | ERPNext item | Our equivalent | Verdict | What to build |
|---|---|---|---|---|
| 8.1 | Work Order Summary report | "Production Jobs summary" (rep:52-98; Reports:30-46) | PARTLY | WP6: rename to **Work Order Summary** and add the items below |
| 8.1 filter | Company (reqd) | plant scope of the user | PARTLY | — |
| 8.1 filter | Based On (Creation Date / Planned Date / Actual Date) | dates are submit date only | MISSING | WP6 (needs WP1 dates) |
| 8.1 filter | From / To Posting Date (default 3 months) | From / To (default last 30 days) (rep:29-37) | PARTLY | Default differs |
| 8.1 filter | Status (Not Started, In Process, Completed, Stopped, Closed) | status filter over submitted statuses (rep:54) | SAME | — |
| 8.1 filter | Sales Orders (multi) | — | MISSING | WP6: **Orders** multi-select |
| 8.1 filter | Production Item (multi) | — | MISSING | WP6: **Product** multi-select |
| 8.1 filter | Age (≥) | — | MISSING | WP6 |
| 8.1 filter | Charts Based On (Status / Age / Quantity) | no chart on this report | MISSING | WP6: three charts |
| 8.1 rows | docstatus < 2 incl. drafts; order by planned_start_date | submitted jobs only, by submit date desc | PARTLY | WP6: order by Planned Start Date when Based On = Planned |
| 8.1 col | Id, Status, Production Item, Produce Qty, Produced Qty | Job, Status, products, To make, Received (Reports:36-40) | SAME | — |
| 8.1 col | Sales Order | — | MISSING | WP6 column **Sales Order** (Orders) |
| 8.1 col | Created On | Submitted (date) | PARTLY | — |
| 8.1 col | Planned Start Date, Planned End Date | — | MISSING | WP6 (WP1) |
| 8.1 col | Actual Start Date, Actual End Date | — (job page only) | MISSING | WP6 |
| 8.1 col | Age (today − actual or planned start) | ageDays from submit date (rep:89) | PARTLY | WP6: from actual start, else planned start |
| 8.1 col | Lead Time (mins) when Completed | leadDays from first entry to last receipt (rep:90) | PARTLY | WP6: minutes like the job page |
| 8.1 BUG-13 | Age chart puts 0 in "90 Above" | — | ERPNEXT-BUG | WP6: buckets 0-30 include 0 |
| 8.2 | Work Order Stock Report (per required item: in stock?, buildable qty, Build All?) | none as a report; submit check "short" and Review Stock popup | MISSING | WP6: **Work Order Stock Report** per job, one row per job (fix BUG-19): # Req'd Items, # In Stock, Build All?; per-item drill-down; plant filter |
| 8.2 BUG-19 | # Req'd Items always 1; warehouse filter partial; no company filter | — | ERPNEXT-BUG | Build per job and per plant correctly |
| 8.3 | Production Analytics (rows Not Started, Overdue, Pending, Completed, Closed, Stopped per period) | "Production analytics": submitted, completed, received, lost, rejected per week/month (rep:316-350) | PARTLY | WP6: add the status rows; Overdue = not done and Planned End Date < today (needs WP1) |
| 8.3 filter | Company, From/To (fiscal year), Range Weekly/Monthly/Quarterly/Yearly | plants, from/to (6 months), weekly/monthly | PARTLY | Add Quarterly / Yearly |
| 8.4 | Downtime Analysis (ID, Machine, Operator, From, To, Downtime hours, Stop Reason, Remarks; chart per machine) | DowntimeAnalysis.jsx:99-114; downtime.service.ts:265-306 | SAME | Ours shows h:m and per-reason share too |
| 8.5 | Work Order Consumed Materials (Required, Transferred, Consumed, Extra Consumed, Returned per item) | "Material planned vs used" (rep:160-198) | PARTLY | WP6: add Transferred, Returned, Extra Consumed columns and the "Excess Materials Consumed" check |
| 8.6 | Open Work Orders / Work Orders in Progress / Completed Work Orders | WO list status tabs (WO list:13) | SAME | — |
| 8.6 | Issued Items Against Work Order | Material Issue list per job (connections) | PARTLY | Optional report; low value |

## 9. Messages (exact ERPNext text vs ours)

| Spec ref | ERPNext item | Our equivalent | Verdict | What to build |
|---|---|---|---|---|
| 9 #1 | Work Order cannot be raised against a Item Template | — | N/A | No templates |
| 9 #2 | Quantity to Manufacture must be greater than 0. | "{what} is a whole number, more than 0" (production-rules.ts:25) | SAME | — |
| 9 #3 | Qty To Manufacture cannot be a fraction for the UOM | same rule (whole number) | SAME | — |
| 9 #4 | SCIO max producible warning | — | N/A | — |
| 9 #5 | Planned End Date cannot be before Planned Start Date | DB check only on OPC | MISSING | WP1 |
| 9 #6 | Actual End Date cannot be before Actual Start Date | computed | N/A | — |
| 9 #7 | Target Warehouse Reservation Error | — | N/A | — |
| 9 #8-9 | Sequence ID messages | — | N/A | seq generated |
| 9 #10 | Row {0}: Workstation or Workstation Type is mandatory for an operation {1} | "{step}: no machine or job worker (set it on the Process Master)" | PARTLY | Wording; type option with WP4 |
| 9 #11 | Sales Order {0} is not valid | — | N/A | — |
| 9 #12 | Cannot produce more Item {0} than Sales Order quantity {1} {2} | "{what}: at most {n} ({pending} pending + {over})" | SAME | — |
| 9 #13 | Setting {0} is required | — | N/A | — |
| 9 #14 | Operation Time must be greater than 0 for Operation {0} | skip reason "no planned minutes" | PARTLY | WP3 warning |
| 9 #15 | Row: Quantity cannot be a fraction (UOM) | units decimals | PARTLY | — |
| 9 #16-17 | WIP / Target Warehouse is required before Submit | — | N/A | Fixed locations |
| 9 #18 | Job card {link} created | — | PARTLY | WP3: submit result lists cards |
| 9 #19 | Unable to find the time slot in the next {0} days for the operation {1}. Please increase the 'Capacity Planning For (Days)' in the Manufacturing Settings. | skip reason "no free time on {machine} within {n} days (the capacity planning days)", lost on submit | MISSING | WP3 (warn by default, refuse by setting, ERPNext's exact words for refuse) |
| 9 #20 | Capacity Planning Error, planned start time can not be same as end time | 0-minute steps skipped | SAME | — |
| 9 #21 | Stopped Work Order cannot be cancelled, Unstop it first to cancel | lifecycle refusal (withdraw not from stopped) | SAME | — |
| 9 #22 | Cannot cancel because submitted Stock Entry {0} exists | assertNothingIssued | SAME | — |
| 9 #23 | Cannot delete or cancel because Work Order is linked with Job Card | "{n} has entries on its Operation Cards: reverse them first" (pjs:304) | SAME | — |
| 9 #24 | Closed Work Order can not be stopped or Re-opened | lifecycle + "a closed job is not re-opened. The setting Re-open closed jobs … allows it" (pjs:482) | SAME | — |
| 9 #25 | Work Order has been {0} | toasts "{n} stopped / opened again / closed" (WO page:149-152, 181) | SAME | — |
| 9 #26 | Can not close Work Order. Since {0} Job Cards are in Work In Progress state. | "{cards} are in progress, not completed: finish … or reverse …" (pjs:409) | SAME | — |
| 9 #27 | {0} cannot be greater than planned quantity in Work Order | "at most {n} pieces now: its last step gave …" (production-receipt.service.ts:226) | SAME | — |
| 9 #28 | Additional Transferred Qty cannot be greater than … | over_issue_percent refusal on issue | PARTLY | — |
| 9 #29 | Cannot disassemble more than produced | — | N/A | — |
| 9 #30 | Completed Qty cannot be greater than 'Qty to Manufacture' | step takes ≤ what its source gave (step-flow availableTo) | SAME | — |
| 9 #31 BUG-16 | Consumed Qty > Reserved Qty (wrong placeholder) | — | N/A | — |
| 9 #32 | Batch not created (no batch series) | — | N/A | — |
| 9 #33 | Stock Reservation Entries Created | MR approval holds | PARTLY | — |
| 9 #34 | Not permitted | permission system | SAME | — |
| 9 #35 | Default BOM for {0} not found | "… has no active routing at this plant" | DELIBERATE | — |
| 9 #36 | Quantity to Manufacture can not be zero for the operation {0} | — | MISSING | WP7 |
| 9 #37 | For operation {0}: Quantity ({1}) can not be greater than pending quantity({2}) | — | MISSING | WP7 |
| 9 #38 | You can't make any changes to Job Card since Work Order is closed. | "{job} is stopped: open it again first"; closed jobs' open OPCs are cancelled | SAME | — |
| 9 #39 | Employee {0} is currently working on another workstation. | operator timers / desk time check | PARTLY | — |
| 9 #40 | Operation {1} is not completed for {2} qty … update via Job Card | receipt max from the last step | SAME | — |
| 9 #41 | For quantity {0} should not be greater than allowed quantity {1} | receipt cap with over_production_pct | SAME | — |
| 9 #42 | Process loss: reduce the quantity by {0} units | receipt process loss handling | PARTLY | — |
| 9 #43 | Submit this Work Order for further processing. | "Ready: send it for material issue." | PARTLY | Owner's words; keep |
| 9 #44 | Once the Work Order is Closed. It can't be resumed. | CloseJobDialog with reason; re-open only by setting | SAME | — |
| 9 #45 | Updating Work Order status (freeze) | busy state on buttons | SAME | — |
| 9 #46 | Please select atleast one operation to create Job Card | — | MISSING | WP7 |
| 9 #47 | Quantity must not be more than {0} | receipt max per product | SAME | — |
| 9 #48 | Qty for Manufacture must be greater than the process loss | — | PARTLY | — |
| 9 #49 | Disassemble Qty cannot be less than or equal to 0 | — | N/A | — |
| 9 #50 | Please enter Production Item first | — | N/A | — |
| 9 #51 | Please set the Item Code first | — | N/A | — |
| 9 #52 | Progress bar titles | WorkOrderProgress aria label "Produced … process loss … pending" | PARTLY | WP2 |

## 10-12. Scenarios, bug list and rebuild summary

| Spec ref | ERPNext item | Our equivalent | Verdict | What to build |
|---|---|---|---|---|
| §10 S1 | 3 sequential ops with gaps | planJob chain with gap (mps:194-229) | SAME | — |
| §10 S2a | Multi-day op over a holiday, split into slots | one span crossing days (endAfter) | PARTLY | WP4 slot rows |
| §10 S3a | Parallel sequence groups | gang branches only | PARTLY | — |
| §10 S4b/S4c | Second WO pushed after first + gap; capacity 2 | pushed to first's end, no gap; capacity always 1 | PARTLY | WP4 |
| §10 S6 | CapacityError | silent skip | MISSING | WP3 |
| §10 S7/S8 | Stop/Close/Cancel and slots | close/withdraw free, stop keeps | PARTLY | WP3 setting |
| §10 S9 | expected_delivery_date from SO | computed, not shown | PARTLY | WP1 |
| §10 S16-S20 | calendar / gantt drag | — | MISSING | WP6 |
| §12 #1 | Operations copied, time from BOM | routing + machine speed | DELIBERATE | — |
| §12 #2 | Sequence rule incl. parallel | generated seq + gang parallel | PARTLY | — |
| §12 #3 | Gap = Time Between Operations, 0 = 10 | 0 = 0 | DELIBERATE | — |
| §12 #4 | On submit: cards, working hours, holidays, overtime, capacity lanes, clash + gap, slots per card, error beyond N days | cards + booking on hours/holidays/overtime; no lanes, no gap after clash, no slots, no error | PARTLY | WP3 + WP4 |
| §12 #5 | planned_end_date on submit; expected delivery from SO | — | MISSING | WP1 |
| §12 #6 | Statuses / buttons / stop-close-cancel rules; decide how they release machine time | statuses SAME; close/withdraw release; stop keeps | PARTLY | WP3 setting for Stop |

---

## Summary count per verdict

(counted from the table rows above)

| Verdict | Rows |
|---|---|
| SAME | 101 |
| PARTLY | 140 |
| MISSING | 40 |
| DELIBERATE | 36 |
| ERPNEXT-BUG | 22 (ours already correct on 15; 7 are rules to follow when the missing parts are built: BUG-22, BUG-7, BUG-12 in WP1; BUG-13, BUG-19 in WP6; BUG-5, BUG-6 in WP7) |
| N/A | 61 |
| **Total** | **400** |

Most PARTLY rows need nothing built (a different but sound model: rights not roles, MR holds not reservations, plant locations by kind). The PARTLY rows that do need work are in the build list below.

## Build list (MISSING / PARTLY worth building), ranked, in work packages

ERPNext field names and screen words are given in **bold**. Keep our deliberate differences (no BOM, Job Sheet / Gang Job as plan, no cost, 0 = 0 gap, plant shifts, holiday hierarchy).

### WP1 — Planned dates on the Work Order (rank 1)
Items: 2.A #38 planned_start_date, #39 planned_end_date, #40 expected_delivery_date; Alg E first op from planned start; Alg B planned_end_date (max, BUG-22); 5.3 #16 / msg #5; BUG-7 and BUG-12 done right; capacity days counted from planned start.
- **DB**: migration `job_cards.planned_start_date timestamptz`, `job_cards.planned_end_date timestamptz`, check `planned_end_date is null or planned_end_date >= planned_start_date`. Expected Delivery Date stays computed from deliveryDates (or add `expected_delivery_date date` if the owner wants it editable).
- **Backend**: Production Planning save takes `plannedStartDate` (default now, local plant time). `MachinePlanningService.planJob(ctx, cardId, { from })` defaults `from` to max(now, planned_start_date); after booking, set `planned_end_date = max(plannedEnd)` of the job's live step cards; with plan_on_submit off, compute the end with `endAfter` over each step's windows without writing bookings. A change of Planned Start Date after submit re-plans the open cards; refuse "Planned End Date cannot be before Planned Start Date". Capacity days window starts at the planned start day. `job()` and `list()` return plannedStartDate, plannedEndDate, expectedDeliveryDate.
- **Frontend**: ProductionPlanDoc: field **Planned Start Date** (datetime, default now). WO page: section **Time**: **Planned Start Date**, **Planned End Date** (read-only once it has operations), **Expected Delivery Date**, **Actual Start Date**, **Actual End Date**, **Lead Time**; orange note when Planned End Date is after Expected Delivery Date. "Plan on machines" opens a small dialog with **From** (default Planned Start Date). WO list: columns **Planned Start Date**, **Planned End Date**, **Expected Delivery Date**.

### WP2 — Operations and Required Items on the Work Order page (rank 2)
Items: 2.A #26/#28 grids, 2.B status/pending/planned/actual times, 2.C transferred/consumed/returned/available, 2.A #12/#13 transferred figures, 4.6 progress bars, connections Pick List / Batch / Production Plan.
- **DB**: none.
- **Backend**: `job()` already returns operations with plannedStart/plannedEnd (pjs:507-525); add per card good, waste, pending, first/last entry time and entry minutes (reuse OperationCardService.figuresOf / lane). Add required items per MR line: required, issued (**Transferred Qty**), used (**Consumed Qty**), returned (**Returned Qty**), held, free at store (**Available Qty at Source Warehouse**), its step.
- **Frontend**: WO page sections **Operations** (Operation, Workstation, Status Pending / Work in Progress / Completed, Completed Qty, Process Loss Qty, Pending Qty, Planned Start Time, Planned End Time, Time (mins), Actual Start Time, Actual End Time) and **Required Items** (Item Code, Item Name, Required Qty, Transferred Qty, Consumed Qty, Returned Qty, Available Qty at Source Warehouse). Progress: add "{0} items in progress" and per-status operation bars "{status} Operations: {names}". Right panel: **Pick List**, **Batch**, **Production Plan** (its Job Sheet / Gang Job).

### WP3 — Capacity planning feedback and rules (rank 3)
Items: CapacityError (Alg B, msg #19), op time > 0 (5.3 #11, msg #14), "Job card created" (msg #18), Stop releases bookings (§6.8), book-by-hand keeps step order.
- **DB**: optional `operation_cards.not_booked_reason text` (why a step was not booked), or keep it computed per plan run.
- **Backend**: setting `manufacturing.no_slot` (warn | refuse, default warn; owner 2026-12-01). submit() returns planJob's `booked` and `skipped`; refuse mode throws ERPNext's words: "Unable to find the time slot in the next {0} days for the operation {1}. Please increase the 'Capacity Planning For (Days)' in the Manufacturing Settings." Submit check warns per step with 0 minutes: "Operation Time must be greater than 0 for Operation {0}". Setting `manufacturing.stop_releases_bookings` (default on): Stop unbooks the open cards; Re-open re-plans from now. bookCard refuses a start before the source step's planned end + gap.
- **Frontend**: after Send for material issue, a toast listing the cards booked and those not booked with why; WO headline orange "{n} steps not booked: …"; Operations grid shows "Not booked" with the reason.

### WP4 — Scheduling engine to ERPNext level (rank 4)
Items: Job Card Scheduled Time slots, Workstation Type booking, production_capacity, gap after another job's booking, release of unused booking on early completion.
- **DB**: `operation_card_slots (id, tenant_id, opc_id, from_at, to_at, minutes)`; `operation_cards.machine_type_id uuid` (FK machine_types); `machines.production_capacity int not null default 1 check > 0`.
- **Backend**: machine-calendar: `firstFree` with capacity (count overlapping bookings < capacity) and gap after a clash; a `slotsOf(windows, from, minutes)` that returns one slot per working window. planJob/bookCard write slots; bookingsOf reads slots. A step with only a type: try each active machine of the type, take the earliest end (ERPNext takes the first free). On final entry, cut planned_end to the completion time and drop later slots.
- **Frontend**: Machine form: **Production Capacity**; Production Planning: choose **Workstation Type** or **Workstation**; Machine Planning board draws slots, and lanes for capacity > 1; OPC page lists its **Scheduled Time Logs** (From Time, To Time, Time In Mins).

### WP5 — Manufacturing Settings page (rank 5)
Items: 2.E layout, #13 SO overproduction %, #17 transfer extra %, Working days editable.
- **DB**: none (settings rows).
- **Backend**: sset: a group **Manufacturing Settings** with sections in ERPNext's order; show `stock.over_issue_percent` as **Transfer Extra Raw Materials to WIP (%)**; make `manufacturing.working_days` editable (multi-pick of weekdays); optional `manufacturing.overproduction_pct_sales_order` (**Overproduction Percentage For Sales Order**) used with max_over_order (whichever the owner picks).
- **Frontend**: System Settings group/page **Manufacturing Settings** with tabs **BOM and Production** (only the rows that apply to us) and **Job Card and Capacity Planning** (Disable Capacity Planning shown as its inverse "Capacity Planning", Allow Overtime, Allow Production on Holidays, Capacity Planning For (Days), Time Between Operations (Mins), Enforce Time Logs, Working days, No free slot: warn / refuse).

### WP6 — Work Order reports and views (rank 6)
Items: Work Order Summary filters/columns/charts, Work Order Stock Report, Production Analytics status rows and ranges, Consumed Materials columns, Calendar and Gantt.
- **DB**: none.
- **Backend**: rep.jobs: filters **Based On** (Creation Date / Planned Date / Actual Date), **Sales Orders**, **Production Item**, **Age**; columns Sales Order, Planned Start/End, Actual Start/End, Age from actual/planned start, Lead Time (mins); charts **Status**, **Age** (0-30 includes 0), **Quantity** (pending vs completed per month). New rep.stock (**Work Order Stock Report**): one row per job (# Req'd Items, # In Stock, Buildable Qty, Build All?) with per-item rows, by plant. rep.production: rows **Not Started, Overdue, Pending, Completed, Closed, Stopped**, ranges Weekly / Monthly / Quarterly / Yearly. rep.material: Transferred, Returned, Extra Consumed, "Excess Materials Consumed" filter. An events endpoint for jobs between two dates (overlap rule, blank end = start + minutes).
- **Frontend**: Reports page entries renamed to ERPNext names (**Work Order Summary**, **Work Order Stock Report**, **Production Analytics**, **Work Order Consumed Materials**); a **Calendar** and **Gantt** view on the Work Orders list (colour as the list; drag = re-plan from the new start via WP1).

### WP7 — Manual Job Cards and batch split (rank 7, only if the owner needs it)
Items: Create Job Card dialog (4.4, 4.5.1, msgs #36 #37 #46), batch size (2.B #31, Alg C, BUG-5/6 done right).
- **DB**: `operation_types.create_job_card_based_on_batch_size bool`, `operation_types.batch_size int`; `operation_cards.for_quantity` already = planned_in.
- **Backend**: `makeJobCard(job, rows)` for steps whose live cards cover less than the planned in: validations "Quantity to Manufacture can not be zero for the operation {0}" and "For operation {0}: Quantity ({1}) can not be greater than pending quantity({2})"; batch split at submit, each batch booked for its own minutes.
- **Frontend**: WO page Create ▸ **Job Card** dialog (Operation, Workstation, Pending Qty, Quantity to Manufacture); "Please select atleast one operation to create Job Card".

### Not to build (reasons)
- BOM, multi-level BOM, Additional/Secondary items, costs on screen: owner decisions.
- Disassemble, SCIO, project, serial numbers, item templates: not in a carton factory's flow.
- ERPNext's "0 minutes = 10" gap, overtime dropping holidays, holiday start keeping clock time: ours is deliberate or more correct.
