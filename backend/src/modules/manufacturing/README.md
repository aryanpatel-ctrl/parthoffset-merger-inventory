# Manufacturing module

The shop floor, rebuilt on ERPNext's flow (`backend/docs/manufacturing-erp-flow.md`): a Job Card is the Work Order
once submitted to production, and each of its steps is an Operation Card. It covers machine planning and priorities,
desk entries and the machine screen, in-process and final QC (IPQC Requests, WIP Transfers, first-piece checks),
job work and subcontracting, Production Receipts into finished goods, rework, scrap, downtime, job cost, closing and
reports. It sits above production, process steps and stock: it imports `MastersModule`, `ProductionModule`,
`ProcessStepsModule` and `StockModule`, and none of them knows of it (`manufacturing.module.ts`). It has no
controllers of its own: its routes are in `src/compat/orders/production/*.controller.ts`.

## Document types (registered in `manufacturing.module.ts`; read right `jobcardgenerate_read`, FGM also `stock_read`)

| Code | Label | Number | Lifecycle (initial → …; actions) |
|---|---|---|---|
| OPC | Operation Card | OPC-YYYY-#### | open → work_in_progress (`start`) ⇄ on_hold (`hold` / `resume`) → completed (`complete`); `unstart`, `reopen` (reason); `cancel` from open; `restore` from cancelled |
| PRD | Production Receipt | PRD-YYYY-#### | draft → posted (`submit`); `cancel` from draft or posted |
| DTE | Downtime Entry | DTE-YYYY-#### | running → ended (`end`); `cancel` |
| JWC | Job Work Challan | JWC-YYYY-#### | draft → sent (`submit`) → partly_received / received (`part_back`, `all_back`); `none_back` back to sent; `cancel` from draft, sent |
| SCO | Subcontracting Order | SCO-YYYY-#### | draft → open (`submit`); `to_<status>` among open, partial_material_transferred, material_transferred, partially_received, completed; `close` (reason) / `reopen`; `cancel` from draft, open |
| SCR | Subcontracting Receipt | SCR-YYYY-#### | draft → completed (`submit`); `cancel` |
| RJN | Rejection Note | RJN-YYYY-#### | draft → submitted; `cancel` |
| LCL | Loss Claim | LCL-YYYY-#### | draft → submitted → settled; `cancel` from draft, submitted |
| SCS | Scrap Sale | SCS-YYYY-#### | posted; `cancel` |
| FGM | Finished Goods Move | FGM-YYYY-#### | posted; `cancel` |
| FQC | FG Quality Check | FQC-YYYY-#### | decided; `cancel` |
| PQC | In-process Quality Check | PQC-YYYY-#### | decided; `cancel` |
| IPQC | IPQC Request | IPQC-YYYY-#### | pending → inspected (`inspect`); `reopen`; `cancel` from pending |
| WTR | WIP Transfer | WTR-YYYY-#### | in_transit → received (`receive`); `cancel` from in_transit |

Every `cancel` above needs a reason. The Job Card (JC) itself is registered by production; here
`ProductionJobService` runs its `submit`, `withdraw`, `stop`, `reopen`, `start`, `close` / `close_done` and
`unclose` / `unclose_completed`, and `ProductionReceiptService` its `finish` and `resume`.

## Tables (`src/db/schema/manufacturing.ts`) and who writes them

| Table | Written by |
|---|---|
| job_card_submissions | `ProductionJobService`, `JobCostService` |
| job_card_closures | `ProductionJobService` |
| operation_cards | `OperationCardService`, `ProductionJobService`, `MachinePlanningService`, `ProductionPriorityService`, `ReworkService` |
| operation_card_rows | `OperationCardService`, `JobWorkService`, `ReworkService` |
| operation_card_row_waste, operation_card_row_materials | `OperationCardService` |
| operation_card_timers | `OperationCardService`, `MachineScreenService`, `DowntimeService` |
| operation_card_scheduled_times, machine_working_hours | `MachinePlanningService` |
| operation_card_sub_operations | no service: copied by a database trigger when a card is made (schema comment) |
| production_receipts, production_receipt_lines, production_receipt_drafts, production_receipt_operations | `ProductionReceiptService` |
| fg_quality_checks, fg_quality_check_lines | `FgQualityService` |
| fg_packs | `FgPackService`, `ProductionReceiptService` |
| fg_moves | `FgStockService` |
| downtime_entries | `DowntimeService` |
| job_reprints, job_product_stops | `ReworkService` |
| job_hold_releases | `JobHoldsService` |
| job_work_challans, job_work_challan_lines | `JobWorkService` |
| job_work_inwards | `JobWorkService`, `RejectionNoteService` |
| job_work_bills | no writer in `src` today (read by `JobWorkService`) |
| subcontracting_orders, subcontracting_receipts, subcontracting_receipt_items | `SubcontractingService` |
| rejection_notes | `RejectionNoteService`, `JobWorkService` |
| loss_claims | `LossClaimService` |
| scrap_sales, scrap_sale_lines | `ScrapService` |
| qc_check_lists, qc_check_list_parameters | `QcCheckListService` |
| first_piece_checks | `FirstPieceService` |
| process_qc_requests | `QcRequestService` |
| process_quality_checks | `ProcessQualityService` |
| wip_transfers | `WipTransferService` |

None of these tables is in APPEND_ONLY or DATABASE_KEPT (`src/db/migrate.ts`). Stock moves only through stock's
`StockLedgerService.post` / `reverse`, used by `OperationCardService`, `ProductionReceiptService`, `FgQualityService`,
`FgPackService`, `FgStockService`, `FinishedGoodsOpeningService`, `JobWorkService`, `ReworkService`, `ScrapService`.
MRs change only through stock's `MrService` (`create`, `issue`, `takeReturn`, `reserveLines`).

## Hooks

- `MrJobHooks.onReturnable(JC)` (stock): a job's paper goes back to the store only while blank
  (`OperationCardService.paperUse`); called by `MaterialIssueService` when a return is offered.
- `JobWorkService.onChallanChanged` (this module): `SubcontractingService.onModuleInit` registers it, so an order's
  status follows its challans (`follow`).
- Status changes of the JC and its MRs also pass stock's `DocumentService.onBeforeTransition` handler
  (`HoldHistoryService`), which records the job's hold history.

## Settings (`settings.define` in `manufacturing.module.ts`; tenant, company, plant unless noted)

| Key (`manufacturing.` …) | What it does | Default |
|---|---|---|
| process_qc_transfer | Complete raises an IPQC Request; accepted output moves on a WIP Transfer | true |
| process_qc_transfer_from | The final flow applies to entries from this moment (null: every entry) | null |
| floor_supply_on_submit | Submit asks the store for missing floor items (draft Store → Floor transfer) | true |
| fg_qc_not_by_receiver | The receiver of finished pieces may not decide their QC | false |
| fg_qc_skip_categories | Categories whose finished pieces skip QC | [] |
| rework_cost_in_fg | Rework time is in the finished goods' value | true |
| working_days | Plant working days (0 Sunday … 6 Saturday) | [1, 2, 3, 4, 5, 6] |
| plan_on_submit | Capacity planning: steps booked on submit | true |
| reopen_closed | A closed job may be re-opened with a reason | false |
| close_needs_leftovers_back | Close only after unused WIP went back | true |
| mins_between_operations | Minutes between booked steps | 10 |
| allow_overtime | Booking ignores working hours and holidays | false |
| production_on_holidays | Holidays booked as working days | false |
| no_slot | No slot within the planning days: `warn` / `refuse` | warn |
| stop_releases_bookings | A stopped job's steps leave their workstations | true |
| job_work_days | Days a job worker keeps a step's work | 3 |
| capacity_planning_days | How far ahead a step is booked | 30 |
| scrap_item | Item a job's waste goes into the scrap yard as (tenant only) | null |
| extra_pieces | Pieces beyond order and overs: `stock` / `off` | stock |
| over_production_pct | A job may receive this % more than its quantity | 5 |
| enforce_time_logs | An Operation Card completes only with its time | false |
| start_needs_floor_share | Start needs the step's share of floor materials | true |
| final_entry_asks_floor_use | A final entry states floor materials used | true |
| desk_time_check | Operator / machine never booked over a shift: `stop` / `off` | stop |
| waste_over_allowance | Waste above allowance: `warn` / `block` | warn |
| in_process_check_missing | Output of a step not checked yet: `stop` / `warn` | stop |
| in_process_check_rejected | Output of a step whose check is rejected: `stop` / `warn` | stop |
| qc_counts_only | QC asks only pass / fail counts | true |
| in_process_check_by | A check counts quantities or judges the whole card: `quantity` / `whole` | quantity |
| start_each_operation | An operation starts when its own materials and tools are ready | true |
| submit_needs_stock_complete | Submit only when the job's MR is Stock Complete | true |

## Main entry points

- `ProductionJobService`: `check`, `submit`, `withdraw`, `stop`, `reopen`, `returnLeftovers`, `closeCheck`, `close`, `reopenClosed`, `board`, `list`.
- `OperationCardService`: desk entries (`addEntry`, `correctLast`, `reverseLast`), `settle`, in house / outward (`chooseInHouse`, `makeOutward`), `askMaterial`, `askStore`.
- `OperationReadinessService`: when an operation may start. `ProductionPlanService`: Production Planning (`view`, `save`).
- `MachinePlanningService`: booking (`planJob`, `bookCard`, `unbook`, `release`), working hours, holidays, `board`. `ProductionPriorityService`: priority and machine queues.
- `MachineScreenService`: start, pause, hand over, complete on a machine. `DowntimeService`: Downtime Entries and their analysis.
- `QcRequestService`, `ProcessQualityService`, `FirstPieceService`, `QcCheckListService`, `WipTransferService`: in-process QC and handing on.
- `ProductionReceiptService`: draft, `submitDraft`, `finish`, `cancel`, `receiveRework`. `FgQualityService`: final QC (`decide`, `decideHold`). `FgPackService`: packs and pack holds.
- `FgStockService`: finished goods lots, write-off or move (`move`, `cancel`). `FinishedGoodsOpeningService`: opening FG for moved jobs.
- `JobWorkService`, `SubcontractingService`, `RejectionNoteService`, `LossClaimService`: job work, its orders, receipts, rejections and losses.
- `ReworkService`: corrective cards, FG rework, stopped products, reprints. `ScrapService`: scrap into the yard and its sale.
- `JobHoldsService`: free and re-hold a job's stock. `JobReconciliationService`: the job's balance. `JobCostService`: planned and actual cost.
- `PlanSideService`: the Job Sheet as ERPNext's Production Plan. `ManufacturingReportsService`: reports (cards, jobs, waste, WIP, ITC-04, QC …).

## Tests

`test/production.suite.ts` (run by `production-1/2/3.test.ts`; from "Submit to Production" on), `test/reports.test.ts`,
`test/document-contract.test.ts`. Rules in `test/unit/step-flow`, `step-chain`, `run-batches`, `run-segments`,
`operation-lane`, `machine-calendar`, `queue-order`, `handover-split`, `qc-readings`, `plan-side-rules`.
