# Rev3 survey D — what manufacturing is today (code at f0bc02e3, dev DB restored)

Read-only survey, 2026-12-24. Repo `/Users/aryanpatel/Desktop/parthoffset-platform`, branch `manufacturing-erp-rebuild`,
working tree = f0bc02e3 (only untracked deploy/backups, frontend/public/demo, plan.txt). Dev DB `parthoffset_dev`
(5433) has 285 migrations applied (0001…0315); no 0316 removal on disk or in the DB, so manufacturing is fully back.

Conventions that shape everything:
- Every business document is a row in `documents` (number, status) + its own table(s). Status is a FK to
  `meta.doc_type_statuses`, written by migrations from each module's `defineLifecycle` (test: doc-type-statuses.test.ts).
  Transitions only via `DocumentsService.transition`. Links in `document_links (from,to,relation)`.
- Frontend never calls `modules/*` directly: every screen calls `/compat/admin/<path>` controllers
  (`@CompatController`, old-app shapes: `oldOk`, `mongoIds`). So each document has a service + a compat controller.
- Stock moves only through `StockLedgerService.post` (material_documents / stock_movements / stock_balances);
  special stock '' | job | vendor | order. Reservations are DERIVED (never stored) from approved job MR lines.

---------------------------------------------------------------------------------------------------------------------

## 1. The real document chain (dev link counts in brackets, from document_links)

```
CPO ──accept (button)──► OR (one per line, auto on accept) [CPO→OR ordered_as 269]
OR ──Complete (button; credit/lead-time checks)──► SOB auto-made pending [OR→SOB booked_as 202]
SOB ──submit→approve (button; approval rule optional)──► AW auto-made in the SOB's tx [SOB→AW designed_as 180]
AW (approved, client link/internal) ──► JS built by hand from orders (draftFromOrders) [AW→JS planned_in 137]
JS ──Send to process approval (button per kind)──► PS (plate/coating plate/die/foil/emboss steps) [JS→PS processed_as 345]
JS ──Complete (button; all AW approved; PDF ink read or reason)──► complete
JS ──Create Job Card (button)──► JC open  [JS→JC produced_as 111; SOB→JC produced_as 115 too]
      └─ JMD auto-made as draft with the JC (passive link) [JC→JMD material_demand 111]
JC ──Create MR (button, setting production.demand_on_button=true)──► JMD pending_approval
JMD ──Review page approve/send back, item by item──► approved (stock "held" = derived reservation)
      └─ buying from JMD: JMD→RFQ 5, →PO 2, →MR reordered_as 1
JC ──Submit to production (button "2 Work Orders")──► not_started, AND AUTOMATICALLY:
      • job_card_submissions row (checks frozen), cost sheet frozen
      • one OPC per planned step [JC→OPC operation_card 441]
      • capacity booking of each OPC on its machine (setting plan_on_submit) → operation_card_scheduled_times
      • a DRAFT Material Issue for the approved JMD lines still to issue [JMD→MI issued_as 91]
      • a DRAFT Store→Floor transfer (TRF) for floor items (ink/glue/varnish) (setting floor_supply_on_submit)
MI ──Issue (button, "3 Issue Material")──► posts issue_to_job (store→WIP, special 'job'); JC auto not_started→in_process
OPC ──Start / Pause / entries / Complete (Shop Floor console, Operation Card page)──►
      • start/pause timers (operation_card_timers), downtime (DTE) [OPC→DTE 8]
      • entry = operation_card_rows (+ _waste, + _materials); floor items consumed at the step (used_by_job…)
      • final entry → OPC completed (auto), booking freed
      • if Process Master QC required & check_by=quantity: IPQC raised AUTOMATICALLY [OPC→IPQC 15]
      • first-piece check (first_piece_checks) when the process asks one
      • In-house / Outward choice once per card (keepInHouse / makeOutward)
IPQC ──QC decides on an in-process check (button)──► PQC decided (accepted/rejected/rework/hold) [OPC→PQC 28]
      └─ rejected → Rejection Note (button) [PQC→RJN 5] → corrective OPC / scrap / waste
OPC ──Transfer (button)──► WTR in_transit ──Receive (button at next step)──► received [OPC→WTR 7]
OPC (outside) ──Subcontract (button)──► SCO draft→open [OPC→SCO 32]
      SCO ──Transfer material (button)──► JWC (challan, posts to_job_worker / supply_to_job_worker) [OPC→JWC 19]
      SCO ──Receipt (button)──► SCR draft→completed (records JWC inwards, back_from_job_worker) [SCO→SCR 7]
      inward QC (Job Work QC list) → RJN [JWC→RJN 2] → rework JWC [JWC→JWC rework 3]; Short → Loss Claim (LCL)
JC ──Send to Production Receipt / Finish (button)──► PRD draft (production_receipt_drafts) ──Submit──► PRD posted
      posts used_by_job (WIP consumed) + production_receipt (FG store, special 'order', stock_type quality) + scrap_receipt
      final/all received → JC completed AUTOMATICALLY, open OPCs cancelled / wip ones completed, MR holds released
PRD ──FG Quality Check (button)──► FQC decided: fg_qc moves quality→unrestricted/blocked [PRD→FQC 38]
      FG packs (button "Record packs", fg_packs, hold/release), FG moves (FGM write-off / to another order)
JC ──Return leftovers (button: return_from_job)──► ──Close (button, closeCheck "Steps to close")──► closed
OR ──Dispatch (DSP)──► takes FG lots kind='fg', special 'order' = the order (movement 'delivery') [OR→DSP 105]
      DSP → PAC / SHP / DT / COA / CRT (customer return)
```

Automatic (no button) creations/transitions today: OR on CPO accept; SOB on Order complete; AW on SOB approve; JMD
draft with JC; at JC submit: OPCs + bookings + draft MI + draft floor TRF; JC start on first issue; OPC start/complete
on entries; IPQC on a final/complete entry; JC finish on final receipt (+OPCs closed); JC resume on receipt cancel or
rework; JMD close when job complete; MR fulfil when all issued. Memory "nothing automatic" = no auto *submitted*
documents; the drafts above are the "4 auto docs stay" decision of 2026-12-22.

### 1a. Per document: tables / service / compat controller / screens / statuses

| Doc | Tables (backend/src/db/schema) | Service (backend/src/modules) | Compat controller (backend/src/compat) | Screens (frontend/src/modules) + route | Statuses (exact) |
|---|---|---|---|---|---|
| CPO Customer PO | customer_pos, customer_po_lines (sales.ts) | sales/customer-pos.service.ts | admin/compat-customer-pos.controller.ts | order/… /customer-pos | received, accepted, completed, closed, cancelled |
| OR Order | orders_received, order_batches | sales/orders.service.ts, order-flow.service.ts | orders/sales/compat-sales.controller.ts (`order-received`) | /order-received, /order-received/view/:id | pending, complete, closed, cancelled |
| SOB | sales_order_bookings, sob_revisions | sales/sob.service.ts | orders/sales (`sales-order-booking`) | old-style SOB screens; /sales-order-booking | pending, pending_approval, complete, cancelled |
| AW ArtWork | artworks, artwork_versions, _tokens, _decisions, _reminders (artwork.ts) | artwork/artwork.service.ts | orders/artwork/compat-artwork.controller.ts (`art-work`) | production/pages/ArtWork (ArtWorkApprovalPage 6356 lines!, ArtWorkUpdateForm 3790) /art-work | pending, approval_pending, approved, correction_required, rejected, cancelled |
| JS Job Sheet | job_sheets, job_sheet_rows, job_sheet_batches, ink_readings, job_sheet_pending_closures (production.ts) | production/job-sheet.service.ts (1053), ink-reader/ink-calculator/finish-calculator | orders/production/compat-production.controller.ts (`job-sheet-preparation`) | production/pages/JobSheetPreparation (UpdateForm 4254) /job-sheet-preparation | pending, complete, cancelled |
| PS Process step (plate, coating plate, die drawing, foil, emboss) | process_steps, _rounds, _tokens, _responses, _reviews (process-steps.ts); tools | process-steps/process-steps.service.ts (891) | orders/process-steps/compat-process-steps.controller.ts | process_approval/pages/{PrintingPlate,CoatingPlate,DieDrawing,Foils,Emboss}* (~13k lines) | pending, draft, sent, viewed, responded, approved, correction_required, rejected, done, reused, cancelled |
| JC Job Card (= ERPNext Work Order; menu "Work Orders") | job_cards, job_card_rows, job_card_row_batches, job_card_materials, job_card_plan_steps, job_card_increases, material_calculation_snapshots, job_card_submissions, job_card_closures, job_hold_releases, job_reprints, job_product_stops | production/job-card.service.ts (1179) + manufacturing/production-job.service.ts (1045), production-plan.service.ts (Production Planning), job-holds, job-reconciliation, job-cost | compat-production.controller.ts (`job-card-generate`), compat-production-jobs.controller.ts (`production-jobs`), compat-production-planning.controller.ts | process_approval/pages/JobCardGenerateForm.jsx (4763, create), manufacturing/pages/ProductionPlanning + ProductionPlanDoc (/manufacturing/production-planning[/:id]), ProductionJobs + ProductionJobDoc (/manufacturing/jobs[/:id]), PickList, Leftovers, ManufacturingHome | open, not_started, in_process, stopped, completed, closed, cancelled |
| JMD Job Material Demand (an MR type on mr_lines) | job_material_demands, job_material_demand_lines + material_requisitions/mr_lines (stock-requisitions.ts) | production/job-demand.service.ts; stock/mr.service.ts (1377) | inventory/mr/compat-mr.controller.ts; `job-card-generate/:id/mr` | inventory Review /inventory/review/:id, MR page /inventory/material-requisition | draft, in_planning, pending_approval, sent_back, approved, fulfilled, closed, cancelled |
| MR (supplementary / ask-more / reorder) | material_requisitions, mr_lines, mr_line_pegs, mr_line_lots | stock/mr.service.ts (MR_LIFECYCLE) | inventory/mr/* | /inventory/material-requisition | draft, pending_approval, under_review, approved, rejected, fulfilled, closed, cancelled |
| MI Material Issue | material_issues, _lines, _lots, _returns (stock-documents.ts) | stock/material-issue.service.ts (743) | inventory/stock/compat-stock-documents.controller.ts (`inventory/material-issue`) | inventory MaterialIssueForm/Doc; menu "3 Issue Material" /inventory/material-issue | draft, issued, partially_returned, returned, cancelled |
| TRF Store→Floor transfer | stock_transfers, _lines | stock/stock-transfer.service.ts, floor-top-up.service.ts | inventory/stock (`inventory/stock-transfers`) | inventory | draft, submitted, cancelled |
| OPC Operation Card (= ERPNext Job Card) | operation_cards, _sub_operations, _scheduled_times, _rows, _row_waste, _row_materials, _timers (manufacturing.ts) | manufacturing/operation-card.service.ts (1931), machine-screen, machine-planning (802), operation-readiness, production-priority, plan-side | orders/production/compat-operation-cards.controller.ts, compat-machine-screen, compat-machine-planning | OperationCards, OperationCardDoc (714), ShopFloor/ShopFloorJob/ShopFloorBoard (/manufacturing/shop-floor), MachineScreens+PlantFloorBoard (/manufacturing/machines), MachinePlanning, EntryDialog, StartDialog, PauseDialog | open, work_in_progress, on_hold, completed, cancelled |
| DTE Downtime | downtime_entries, machine_working_hours | manufacturing/downtime.service.ts | compat-downtime.controller.ts | DowntimeEntries/Doc, DowntimeAnalysis | running, ended, cancelled |
| first-piece check (no doc type) | first_piece_checks | first-piece.service.ts | compat-process-quality (`opc/:id/first-piece/*`) | FirstPieceDialog | requested, passed, failed (table CHECK) |
| IPQC request | process_qc_requests | qc-request.service.ts | compat-process-quality.controller.ts | IpqcRequests /manufacturing/ipqc-requests | pending, inspected, cancelled |
| PQC in-process check | process_quality_checks, qc_check_lists, qc_check_list_parameters | process-quality.service.ts, qc-check-list.service.ts | compat-process-quality, compat-qc-check-lists | ProcessQcDoc, ProcessQcDialog, QcCheckLists (/manufacturing/qc-check-lists) | decided, cancelled |
| RJN Rejection Note | rejection_notes | rejection-note.service.ts, rework.service.ts | compat-rejection-notes.controller.ts | RejectionNotes/Doc | draft, submitted, cancelled |
| WTR WIP Transfer | wip_transfers | wip-transfer.service.ts | compat-wip-transfers.controller.ts | WipTransfers/Doc, TransferDialog | in_transit, received, cancelled |
| SCO Subcontracting Order | subcontracting_orders | subcontracting.service.ts (699) | compat-subcontracting.controller.ts | SubcontractingOrders/Doc | draft, open, partial_material_transferred, material_transferred, partially_received, completed, closed, cancelled |
| JWC Job Work Challan (ERPNext "Send to Subcontractor") | job_work_challans, _lines, job_work_inwards (qc_status pending/accepted/rejected/partly), job_work_bills | job-work.service.ts (840) | compat-job-work.controller.ts | JobWorkChallans/Doc, JobWorkQcList, JobWorkDialogs, OutwardParts | draft, sent, partly_received, received, cancelled |
| SCR Subcontracting Receipt | subcontracting_receipts, _items | subcontracting.service.ts | compat-subcontracting (`subcontracting-receipt`) | SubcontractingReceipts/Doc | draft, completed, cancelled |
| LCL Loss Claim | loss_claims | loss-claim.service.ts | compat-loss-claims.controller.ts | LossClaims/Doc | draft, submitted, settled, cancelled |
| PRD Production Receipt | production_receipts, _lines, _operations, production_receipt_drafts | production-receipt.service.ts (807), fg-opening | compat-production-jobs (`:id/receipt-draft`, `receipts/:id/submit`) | ProductionReceipts/Doc, ReceiptDraft | draft, posted, cancelled |
| FQC FG Quality Check | fg_quality_checks, _lines | fg-quality.service.ts | compat-fg-quality.controller.ts | FgQualityChecks/Doc, QualityCheckDialog | decided, cancelled |
| FG packs / FGM / SCS | fg_packs; fg_moves; scrap_sales, scrap_sale_lines | fg-pack, fg-stock, scrap services | compat-fg-packs, compat-fg-stock, compat-scrap | ReceiptPacks, FinishedGoodsStock, ScrapYard | FGM/SCS: posted, cancelled |
| DSP Dispatch (+PAC, SHP, DT, COA, CRT) | dispatch.ts (621 lines schema) | dispatch/dispatch.service.ts | orders/dispatch/* | dispatch module | DSP: draft, dispatched, cancelled |

Lifecycle actions (code): JC — submit, start, withdraw, stop, finish, resume, reopen, close, close_done, unclose_completed,
unclose, cancel, revoke (backend/src/modules/production/production.module.ts:117). OPC — start, hold, resume, unstart,
complete, reopen, cancel, restore (manufacturing.module.ts:71). JMD/MR in production.module.ts:157 and stock.module.ts:48.

### 1b. Menu (frontend/src/Admin/navigation/manufacturingMenu.js)
Home · 1 Production Planning · 2 Work Orders · 3 Issue Material · 4 Shop Floor · IPQC Requests · WIP Transfers ·
Plant Floor · Subcontracting{Order, Transfer Material, Receipt, Loss Claims} · 5 Finish & Quality{Production Receipts,
FG Quality Checks, Job Work QC, Rejection Notes} · Reports. Hidden but routed: Operation Cards list, Downtime, Machine
Planning, Material Requirements Planning, QC Templates, Scrap, FG Stock, Leftovers. Routes in
frontend/src/Admin/routesRegistry.js:324-408 (~50 manufacturing routes). Old screens kept as-is: SOB, ArtWork, Job
Sheet, Job Card create form (process_approval). /job-card-generate list and update redirect to Production Planning.

---------------------------------------------------------------------------------------------------------------------

## 2. Size

Backend (lines of .ts):
| module | files | lines | biggest |
|---|---|---|---|
| modules/manufacturing | 43 | 12,803 | operation-card 1931, production-job 1045, job-work 840, production-receipt 807, machine-planning 802, subcontracting 699; domain/ 1,120 |
| modules/production | 27 | 5,370 | job-card 1179, job-sheet 1053, job-demand 344; domain/ 1,523 |
| modules/process-steps | 6 | 1,830 | process-steps.service 891, domain/process-step-rules 499 |
| modules/planning (MRP) | 5 | 819 | planning.service 343 |
| compat/orders/production | 23 | 4,042 | compat-production 864, production-jobs 476, operation-cards 355 |
| compat/orders/process-steps | — | 833 | |
| masters (mfg part) | ~10 | ~2,400 | process-master, machines, operation-types, routings, tools, reasons, floor-people, shifts, operation/finish standards |
| schema | manufacturing.ts 1,420; production.ts 553; production-masters.ts 593; process-steps.ts 208; planning.ts 79 | | |

Frontend (.js/.jsx): modules/manufacturing 68 files 9,800; modules/production 25 files 17,480 (ArtWork + Job Sheet,
not shop floor); modules/process_approval 23 files 22,524 (JobCardGenerateForm 4,763 + 5 process-step forms ~12k).

Tables: 80 in the six manufacturing schema files — manufacturing.ts 39, production.ts 14, production-masters.ts 16,
process-steps.ts 5, planning.ts 2, stock-requisitions.ts 4. Of the 285 migrations, 124 touch manufacturing/production/
master tables; 61 touch the shop-floor tables proper (0126_submit_to_production … 0307 min transfer).

Tests: backend 206 *.test.ts. Manufacturing-heavy: test/production.suite.ts (7,054 lines, 251 tests; 174 of them in the
"Submit to Production" block from line 1955 = shop floor, run via production-1/2/3.test.ts), flow-20-jobs.test.ts (15),
process-steps.test.ts (21), workflow.test.ts (7), dispatch.test.ts (34, uses FG), reports.test.ts, document-contract,
plus 28 unit files (~185 tests: operation-lane, run-segments, step-chain, machine-calendar, plan-side, qc-readings,
step-flow, queue-order, run-batches, handover-split, erpnext-flow-rules, floor-rules, jobcard-planning, operations-plan,
job-demand, ink/finish rules…). Frontend e2e: 113 spec files; 31 hit manufacturing routes (production-jobs,
production-planning, manufacturing-home, job-card-*, jmd-review, issue, batch-trace, live/stress-job, live/min-transfer,
live/operator-skills, live/plan-walk, live/mixjob-lamination, journey/00-happy-path, zz-screen-sweep …).

---------------------------------------------------------------------------------------------------------------------

## 3. Coupling — the seams

Module imports: manufacturing → {masters, production, process-steps, stock}; production → {masters, sales, stock};
process-steps → {masters, sales, production}; dispatch → {sales, production, stock}; reports → {production,
process-steps, stock}; planning → {masters, stock}. Nobody imports ManufacturingModule (it is a leaf) except reports'
batch-trace importing manufacturing/domain/run-batches + step-flow (pure functions).

Hooks (lower module asks upward without importing):
- `stock/mr-job-hooks.ts` MrJobHooks — production registers JC: onCheck (MR allowed on this card / limits),
  onCancelled, onChanging, onIssuing (returns {intoWip:true} → MI posts issue_to_job into WIP special 'job'),
  onDescribe (MR list shows SOB/customer); manufacturing registers onReturnable (what WIP paper may go back).
- `production/job-sheet-hooks.ts` JobSheetHooks — onReopened / onCancelled / onArtworksRemoved (process-steps listens).
- `sales/order-flow-hooks.ts` OrderFlowHooks — onQuantityChanged (job sheets, dispatch follow), onSobChanged (job cards).
- `masters/item-usage-hooks.ts` ItemUsageHooks — production provides 'Job Sheets', 'Job Cards' (paper), masters
  'Job Card materials'.
- `stock/procurement-hooks.ts`, `return-hold-hooks.ts`, `held-in.service.ts` — buying/holds per job MR line.

Ledger movement types for manufacturing (stock/domain/movement-types.ts:76-142): issue_to_job (store/production→wip,
special job), return_from_job, used_by_job, to_job_worker, back_from_job_worker, supply_to_job_worker (+return),
used_at_job_worker, production_receipt (→fg, special order), fg_qc, fg_release, fg_write_off, scrap_receipt,
scrap_sale, rework in/out (quarantine⇄wip). Dev counts: issue_to_job 186, used_by_job 62, production_receipt 55,
fg_qc 96, scrap_receipt 51, to_job_worker 48, back_from_job_worker 58, return_from_job 20, delivery 93.
special_stock: '' 796, job 275, order 283 rows. Storage location kinds used: store, production (floor), wip,
vendor (9), fg, quarantine, scrap, dispatch, tooling.

Direct table reads across modules (not via services):
- dispatch/dispatch.service.ts: JobCardService.productionOf + FG balances (kind 'fg', special 'order').
- sales/orders.service.ts: jobCardsOf (order edits locked while a JC is open; SOB→JC link).
- process-steps/process-steps.service.ts:528 reads job_cards + job_card_submissions directly.
- reports: pending-qty, product-progress (JobSheetService), batch-trace (manufacturing domain).
- dashboard/dashboard.service.ts, stock/stock-entry-types.service.ts, planning/material-plan.service.ts,
  masters/finish-standards + master-check (production/domain ink/finish rules).
- stock reservation.service.ts derives job holds from approved job MR lines (JMD) — not stored; the 'job' hold is an
  MR concept, not a manufacturing table.
- Frontend: inventory/pages/MaterialIssueDoc.jsx, BatchTracePage.jsx, utils/stockMovement.js link into manufacturing;
  shared/doc/docPages.js maps doc types to manufacturing pages.

Rights: almost every manufacturing endpoint uses jobcardgenerate_read / jobcardgenerate_update (OPC entries, WIP
transfer, receipts, subcontracting…); only productionJob_close, processQc_decide, fgQc_decide, fgStock_adjust are
separate. No separation of duties between operator / supervisor / QC / store at the right level (rev3 p.24 asks).

---------------------------------------------------------------------------------------------------------------------

## 4. Settings and masters that drive manufacturing

Settings (SettingsService.define; scopes tenant/company/plant). Only 5 overridden in dev (process_qc_transfer_from,
scrap_item, demand_on_button=true, demand_review=true, process_inks); all others run on defaults.
- manufacturing.* (31): submit_needs_stock_complete(true), plan_on_submit(true), capacity_planning_days(30), no_slot,
  mins_between_operations, allow_overtime, production_on_holidays, working_days, stop_releases_bookings, job_work_days,
  floor_supply_on_submit(true), start_each_operation(true), start_needs_floor_share(true), final_entry_asks_floor_use,
  enforce_time_logs(false), desk_time_check(stop), waste_over_allowance(warn), over_production_pct(5), extra_pieces,
  in_process_check_missing(stop), in_process_check_rejected(stop), in_process_check_by(quantity|whole),
  qc_counts_only(true), process_qc_transfer(on), process_qc_transfer_from (cutover timestamp), fg_qc_skip_categories,
  fg_qc_not_by_receiver, rework_cost_in_fg, reopen_closed(false), close_needs_leftovers_back(true), scrap_item.
- production.* (14): demand_review, demand_on_button, ink_rates, ink_coverage_unread, ink_coverage_from_pdfs,
  process_inks, max_over_order, mr_consider_moq, mr_consider_projected_qty, mr_include_safety_stock, mr_required_by,
  operator_check, paper_gsm_match, paper_type_match.
- stock.* that touch jobs: floor_top_up, issue_receiver_confirms, over_issue_percent, short_issue, hold_order;
  planning.nightly_mrp.

Masters (dev rows): Process Master = operation_types (18: printing, coating, lamination, foil, emboss, spot_uv,
back_to_back, gang_separation, sheeting, guillotine, die_cut, die_cut_emboss, stripping, pasting, folding, binding,
sorting, packing; stage sheet/convert/piece/cut/pack) + operation_requirements (17: material types, tools,
in_process_check, waits_for_previous, is_press, default_rework, qc_template_id, rework_allowed, execution
ask|internal|external, partial_transfer, first_piece_check, min_transfer) + operation_standards (16) + platform
defaults in code (masters/domain OPERATION_KINDS) + operation_sub_operations (0). Machines/workstations: machines (24;
speed, make-ready, waste %, crew, capacity, holiday list, outside+supplier, floor_status), machine_types = "Workstation
Types" (4). Routings (2) + routing_steps (34) "Process Route". Tools (167: plates, dies, blocks; from PS). Reasons (210,
kinds incl. downtime 8, waste 8, qc_reject 5, step_edit 7, reprint 3, fg_write_off 5, record_cancel 68…). Shifts (2),
floor_people (10) + work centres (14) + skills (13). QC templates: qc_check_lists (16) + parameters (55). Coating (6)
and lamination film (4) standards. Holiday lists (1). Planning policy: material_planning_policies (3); storage policy:
material_storage_policies (11); approval_rules (2; SOB/MR approvals). Suppliers with role job_work = Job Workers.

---------------------------------------------------------------------------------------------------------------------

## 5. Dev data volume (parthoffset_dev, 2026-12-24)

Documents: CPO 287, OR 269, SOB 202, AW 180, JS 131, PS 345, JC 111 (open 16, not_started 7, in_process 31, stopped 6,
completed 36, closed 9, cancelled 6), JMD 111, MR 228, MI 91, OPC 441 (open 109, wip 14, on_hold 7, completed 289,
cancelled 22), DTE 26, IPQC 15, PQC 29, RJN 7, WTR 7, SCO 32, JWC 22, SCR 7, LCL 0, PRD 49, FQC 38, DSP 105.
Rows: operation_card_rows 412, _row_waste 247, _row_materials 131, _scheduled_times 245, _timers 162,
job_card_submissions 90, production_receipt_operations 232, fg_packs 126, material_calculation_snapshots 231,
job_material_demand_lines 570, mr_lines 800, ink_readings 175, process_step_rounds 166, material_documents 843.
Empty tables: operation_card_sub_operations, job_reprints, job_product_stops, machine_working_hours, job_work_bills,
loss_claims, job_sheet_batches, job_card_row_batches, job_card_increases, job_sheet_pending_closures,
operation_sub_operations, mr_line_pegs, mr_line_lots. Much of this is seeded demo data ("6+ per status", memory
demo-data-2026-12-04), not real factory history.

---------------------------------------------------------------------------------------------------------------------

## 6. Fragile / duplicated (for the rebuild plan)

1. Naming is inverted vs rev3 and ERPNext: our "Job Card" = Work Order (menu says Work Orders, doc says JC, route
   /manufacturing/jobs, compat `production-jobs` AND `job-card-generate`); our "Operation Card" = rev3 "process order"
   / ERPNext Job Card. One concept, three names, two controllers, two services (production/job-card.service +
   manufacturing/production-job.service) and three screens (JobCardGenerateForm, ProductionPlanDoc, ProductionJobDoc).
2. Two subcontracting layers: JWC (challan + inwards + bills, its own lifecycle) wrapped by SCO/SCR (0273). SCO status
   is moved by `to_<status>` system actions; inwards' QC lives in job_work_inwards.qc_status, not a QC doc.
3. Four QC mechanisms on the floor: first_piece_checks (no doc type), IPQC requests, PQC checks (mode quantity vs
   whole), plus Job Work QC on inwards and FQC at the end; then Rejection Notes from two sources (PQC, JWC inward).
4. Two flows coexist by date: `manufacturing.process_qc_transfer_from` cutover — entries before it "count as checked
   and handed on", after it need IPQC + WTR. Every step-flow calculation carries both branches.
5. Many automatic side effects in one Submit transaction (OPCs, bookings, draft MI, draft TRF, cost freeze) — rev3
   wants Approved > Released with release checks as separate states; we have open → not_started only, no Release,
   no "technical close" (completed vs closed is the nearest).
6. JMD is a separate doc type on the same mr_lines as MR with a different lifecycle (draft/in_planning/sent_back);
   plus supplementary MRs (JC→MR material_for) and Ask-more-material MRs (OPC→MR asked_material). Reservations are
   derived, not stored (rev3 p.21 wants a Reservation record Requested > Active > Part used > Consumed that moves with
   the lot to the floor).
7. Job Sheet "complete" sets completedQty = productionQty on its rows (old-app meaning: planned = produced) — used by
   pending-qty reports; a confusing semantic to carry forward.
8. production_receipt_drafts.auto is never set (dead column; all 25 rows false). Several empty tables (§5) are
   features built but unused.
9. Rights are coarse (jobcardgenerate_* for nearly all floor actions).
10. Downtime has only running/ended/cancelled; rev3 wants Open > Under repair > Tested > Released > Closed with a
    production block until sign-off. Shift handover exists only as an OPC action (`hand-over`), not a document.
    Tools have status 0/1 only; rev3 wants Ready > Reserved > Issued > Returned > Inspected, Damaged > Repair.
11. Frontend talks only through compat shapes (oldOk/mongoIds) — a rebuild either keeps compat or adds real
    endpoints; 4k lines of compat production + 0.8k process-steps would be rewritten either way.
12. The plan doc backend/docs/manufacturing-erp-flow.md (F0–F13, 2026-11-13) is outdated relative to code (no IPQC/
    WTR/SCO/first piece/packs); backend/docs/erp-deep-dive-2026-12-22.md is the latest written view.

Keep-worthy foundations regardless of rebuild: documents registry + lifecycle + links; stock ledger with special
stock job/vendor/order and the manufacturing movement types; MrJobHooks seam; masters (machines, process master,
routings, tools, reasons, shifts, floor people, QC templates); dispatch reading FG by order special stock (clean
seam); capacity calendar domain (machine-calendar, run-segments) which is pure and unit-tested.
