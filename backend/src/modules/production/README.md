# Production module

The job before the shop floor: Job Sheets (the plan of a sheet's paper and print; one sheet may carry many sales orders since 2026-12-28, parted at Blanking).
It also works out a job's ink (from its PDFs) and its coating and lamination. It imports `MastersModule`,
`SalesModule` and `StockModule` (`production.module.ts`). HTTP routes: `production.controller.ts` (`admin/job-sheets`).

Everything after the Job Sheet (the old Job Card, Job Material Demand, process approval steps and the manufacturing
documents) was removed on 2026-12-24 (migration 0325). Manufacturing is built again one step at a time, per
`backend/docs/manufacturing-plan-2026-12-24.md`.

## Document types (registered in `production.module.ts`)

| Code | Label | Number | Lifecycle (initial → …; actions) |
|---|---|---|---|
| JS | Job Sheet | JS-YYYY-#### | pending → complete (`complete`); `reopen` (reason) back to pending; `cancel` (reason) from pending or complete. `reopen` and `cancel` need no open successor |

Route rights (`production.controller.ts`): `jobSheetPreparation_{read,create,update,delete}`. The rights after the
Job Sheet keep the old team's names, `jobcardgenerate_{read,create,update,delete}` (roles hold them); the new
manufacturing steps check them.

## Tables (`src/db/schema/production.ts`) and who writes them

| Table | Written by |
|---|---|
| job_sheets, job_sheet_rows, job_sheet_batches | `JobSheetService` |
| job_sheet_pending_closures | `JobSheetService` (append-only) |
| ink_readings | `InkCalculatorService` |

`src/db/migrate.ts` APPEND_ONLY: the app's role may not update or delete `job_sheet_pending_closures`.

## Hooks

Registered in `ProductionModule.onModuleInit`:
- `OrderFlowHooks.onQuantityChanged` (sales) → `JobSheetService.followQuantity`; run by sales' `OrderFlowService`.
- `ItemUsageHooks.provide` (masters): Job Sheets (their paper item).

Registry this module owns: `JobSheetHooks` (`job-sheet-hooks.ts`), run by `JobSheetService`: `runArtworksRemoved`
(an artwork taken off a sheet), `runReopened` (`reopen`), `runCancelled` (`cancel`). Nothing in `src` registers them
today; the new manufacturing steps will.

## Settings (`settings.define` in `production.module.ts`; tenant, company, plant)

| Key | What it does | Default |
|---|---|---|
| production.max_over_order | A Job Sheet row may plan this many pieces above what is pending | 5000 |
| production.process_inks | The ink item of each process colour (C, M, Y, K), as the ink calculator names it | {} |
| production.ink_rates | Ink calculator: g/m² coated and uncoated, uncoated qualities, Pantone minimum Kg | coated 1.2, uncoated 2.2, ['Maplitho'], 0 |
| production.paper_type_match | A Job Sheet's paper of another paper type than its orders': `warn` / `stop` | warn |
| production.paper_gsm_match | A Job Sheet's paper of another GSM than its orders': `warn` / `stop` | warn |
| production.film_roll | Lamination film by roll width and the feeding side | see `DEFAULT_FILM_ROLL` |
| production.ink_coverage_unread | Coverage % assumed for a printed side with no PDF read | 25 |
| production.ink_coverage_from_pdfs | Use coverage measured on earlier PDFs before the fixed % | true |

## Main entry points

- `JobSheetService`: `draftFromOrders`, `create`, `update`, `complete`, `reopen`, `cancel`, `restore`, `followQuantity`, `checks`, `list`.
- `InkReaderService`: reads a PDF's plates with Ghostscript. `InkCalculatorService`: ink Kg (`estimate`, `plan`). `FinishCalculatorService`: coating and lamination (`plan`).

## Tests

`test/production.suite.ts` (run in parts by `production-*.test.ts`; Job Sheets, ink, coating and lamination),
`artwork-jobsheet-fixes`, `order-flow-lists` (all `*.test.ts`). Rules in `test/unit/production-rules`, `ink-rules`,
`finish-rules`, `sheet-checks`, `tool-needs`.
