# Production module

The job before the shop floor: Job Sheets (the plan of one product's paper and print; no gang jobs since 2026-12-02),
the Job Cards made from them, each card's material calculation and Job Material Demand, and the MRs made from a Job
Card. It also works out a job's ink (from its PDFs) and its coating and lamination. It imports `MastersModule`,
`SalesModule` and `StockModule` (`production.module.ts`). The Job Card (JC) is registered here; manufacturing drives
its later steps (see below). HTTP routes: `production.controller.ts` (`admin/job-sheets`, `admin/job-cards`).

## Document types (registered in `production.module.ts`)

| Code | Label | Number | Lifecycle (initial → …; actions) |
|---|---|---|---|
| JS | Job Sheet | JS-YYYY-#### | pending → complete (`complete`); `reopen` (reason) back to pending; `cancel` (reason) from pending or complete. `reopen` and `cancel` need no open successor |
| JC | Job Card | JC-YYYY-#### | open → not_started (`submit`) → in_process (`start`) → completed (`finish`); `withdraw` back to open; `stop` / `reopen` (stopped ⇄ not_started); `resume` completed → in_process; `close` from not_started, in_process, stopped; `close_done` from completed; `unclose` / `unclose_completed`; `cancel` from open (no open successor); `revoke` cancelled → open |
| JMD | Job Material Demand | JMD-YYYY-#### | draft / in_planning → pending_approval (`request`) → approved or sent_back (`resubmit`); `ask_more` approved → pending_approval; `close`, `reopen`, `fulfil`, `unfulfil`; `cancel`; `revoke` and `restore` from cancelled |

`registerPassiveLink(JMD_LINK)` (`'material_demand'`, `domain/job-demand.ts`): the Job Card → demand link shows in
the document flow but the open-successor check does not go down through it, so the job's demand and buying never hold
the card back.

Who runs the JC steps: `JobCardService` makes the card (`generate`) and runs `cancel`, `revoke`, and `start` on the
first issue (in `mrIssuing`); manufacturing's `ProductionJobService` (`submit`, `withdraw`, `stop`, `reopen`, `start`, `close` /
`close_done`, `unclose` / `unclose_completed`) and `ProductionReceiptService` (`finish`, `resume`).

Route rights (`production.controller.ts`): `jobSheetPreparation_{read,create,update,delete}` and
`jobcardgenerate_{read,create,update,delete}`.

## Tables (`src/db/schema/production.ts`) and who writes them

| Table | Written by |
|---|---|
| job_sheets, job_sheet_rows, job_sheet_batches | `JobSheetService` |
| job_sheet_pending_closures | `JobSheetService` (append-only) |
| job_cards, job_card_rows, job_card_row_batches, job_card_materials, job_card_increases | `JobCardService` |
| job_card_plan_steps | `JobPlanService` |
| material_calculation_snapshots | `JobCalculationService` |
| job_material_demands, job_material_demand_lines | `JobDemandService` |
| ink_readings | `InkCalculatorService` |

`src/db/migrate.ts` APPEND_ONLY: the app's role may not update or delete `job_sheet_pending_closures`. A Job Card's
MRs live in stock's tables and are made through `MrService.create` (`JobCardService`); `JobDemandService` keeps them in
step through `MrService.syncDemand` and `MrService.fulfilIfDone`.

## Hooks

Registered in `ProductionModule.onModuleInit`:
- `OrderFlowHooks.onQuantityChanged` (sales) → `JobSheetService.followQuantity`; run by sales' `OrderFlowService`.
- `OrderFlowHooks.onSobChanged` (sales) → `JobCardService.followSob`; run by sales' `SobService`.
- `MrJobHooks` (stock) for JC: `onCheck` → `JobCardService.checkMr`, `onCancelled` → `mrCancelled`, `onChanging` →
  `mrChanging`, `onIssuing` → `mrIssuing`, `onDescribe` → `describeForMrs`. Stock's `MrService` calls them.
- `ItemUsageHooks.provide` (masters): Job Sheets and Job Cards (their paper item).

Registry this module owns: `JobSheetHooks` (`job-sheet-hooks.ts`), run by `JobSheetService`: `runArtworksRemoved`
(an artwork taken off a sheet), `runReopened` (`reopen`), `runCancelled` (`cancel`). The process-steps module
registers `onArtworksRemoved` (`process-steps.module.ts`); nothing in `src` registers `onReopened` or `onCancelled`
today.

## Settings (`settings.define` in `production.module.ts`; tenant, company, plant)

| Key | What it does | Default |
|---|---|---|
| production.max_over_order | A Job Sheet row may plan this many pieces above what is pending | 5000 |
| production.process_inks | The ink item of each process colour (C, M, Y, K) on a Job Card's MRs | {} |
| production.ink_rates | Ink calculator: g/m² coated and uncoated, uncoated qualities, Pantone minimum Kg | coated 1.2, uncoated 2.2, ['Maplitho'], 0 |
| production.paper_type_match | A Job Sheet's paper of another paper type than its orders': `warn` / `stop` | warn |
| production.paper_gsm_match | A Job Sheet's paper of another GSM than its orders': `warn` / `stop` | warn |
| production.ink_coverage_unread | Coverage % assumed for a printed side with no PDF read | 25 |
| production.ink_coverage_from_pdfs | Use coverage measured on earlier PDFs before the fixed % | true |
| production.demand_review | A Job Card's MR waits for its review before stock is held | env `JOB_DEMAND_REVIEW` (default 'true') |
| production.demand_on_button | A Job Card's MR is made by its Create MR button (off: with the card) | env `JOB_DEMAND_BUTTON` (default 'true') |

## Main entry points

- `JobSheetService`: `draftFromOrders`, `create`, `update`, `complete`, `reopen`, `cancel`, `restore`, `followQuantity`, `checks`, `list`.
- `JobCardService`: `generate` (from a complete sheet), `update`, `cancel`, `revoke`, materials typed on the card, `orderIncrease`, `reprintMr`, the `MrJobHooks` handlers.
- `JobPlanService`: a job's steps (`cardSteps`, `saveCardSteps`). `JobCalculationService`: the frozen material calculation (`snapshot`).
- `JobDemandService`: the Job Material Demand (`follow`, `createMr`, `review`, `move`).
- `JobAvailabilityService`: the Material Availability Report (`ofCard`).
- `InkReaderService`: reads a PDF's plates with Ghostscript. `InkCalculatorService`: ink Kg (`estimate`, `plan`). `FinishCalculatorService`: coating and lamination (`plan`).

## Tests

`test/production.suite.ts` (run in three parts by `production-1/2/3.test.ts`; Job Sheets, Job Cards, ink, calculation,
Job Material Demand, MR review), `artwork-jobsheet-fixes`, `flow-20-jobs`, `process-steps`, `order-flow-lists`
(all `*.test.ts`). Rules in `test/unit/production-rules`, `ink-rules`, `finish-rules`, `job-calculation`,
`job-demand`, `job-availability`, `jobcard-planning`, `sheet-checks`, `plan-steps`, `backward-plan`,
`operations-plan`, `tool-needs`.
