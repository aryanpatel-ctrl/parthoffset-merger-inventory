# Stock module

The lowest of the three inventory modules (stock, purchasing, receiving). It holds the stock ledger (material
documents, movements, balances, valuation), the holds of stock for jobs (derived, never stored), batches and their QC,
lot Quality Holds, stock transfers, Stock Entries, Stock Reconciliations, stock counts, the MRs and Purchase
Requisitions with their issue slips, projected stock and reorder levels, and the floor top-up. It imports only
`MastersModule` (`stock.module.ts`). Purchasing, receiving, production, manufacturing, dispatch and the compatibility
layer (`src/compat/inventory`) use its exported services; it asks purchasing and receiving only through its hooks.

## Document types (registered in `stock.module.ts`)

| Code | Label | Number | Lifecycle (initial → …; actions) |
|---|---|---|---|
| MATDOC | Material document | MD-YYYY-###### | posted → reversed (`reverse`, reason) |
| QH | Quality Hold | QH-YYYY-#### | draft → on_hold (`place`) → released / rejected; draft `cancel` |
| ADJ | Stock Reconciliation | ADJ-YYYY-#### | draft → pending_approval (`submit`) → approved / rejected → posted (`post`); `cancel` from draft, rejected, approved, posted. Approval step: `stockAdjustment_approve` |
| STE | Stock Entry | MAT-STE-YYYY-##### | as ADJ, but `post` ends in submitted. Approval step: `stockEntry_approve` |
| AUD | Stock count | AUD-YYYY-#### | draft → in_progress (`start`) → pending_review (`submit`) → completed; `cancel` from draft, in_progress |
| MR | MR | MR-YYYY-#### | `MR_LIFECYCLE`: draft → pending_approval → (under_review) → approved / rejected; then fulfilled, closed, cancelled; `withdraw_approval`, `reopen`, `unfulfil`, `withdraw`. Approval step: `materialRequisition_approve` |
| PRQ | Purchase Requisition | PRQ-YYYY-#### | same `MR_LIFECYCLE`, kept on the same MR tables |
| TRF | Stock transfer | TRF-YYYY-#### | draft → submitted (`submit`, posts); `cancel` from draft or submitted (reverses) |
| MI | Material issue | MI-YYYY-#### | draft → issued → partially_returned / returned (and back with `unreturn_*`); `cancel` from draft or issued |

Records with their own read rule (`registerRecord`): `BATCH` (Batch) and `ITEM_REORDER` (Reorder level), both read
with `stock_read`. `cancel`, `close` and `withdraw` on an MR need no open successor document (`requiresNoOpenSuccessors`).

## Tables and who writes them

| Schema file | Table | Written by |
|---|---|---|
| `db/schema/stock.ts` | material_documents, stock_movements | `StockLedgerService` only |
| | stock_value_reposts | only the database function `stock_repost_value` (0315), called by `StockLedgerService.repost` |
| | stock_balances | the database alone: trigger on stock_movements (0199) |
| | material_planning_policies | `PlanningPolicyService`, `ReorderService` |
| | material_storage_policies | `StoragePolicyService` |
| | supplier_material_terms | `masters/supplier-terms.service.ts` (masters module) |
| `db/schema/stock-control.ts` | stock_batches | `BatchService`, `HoldHistoryService` |
| | batch_inspections | `BatchQualityService` |
| | lot_quality_holds | `LotHoldService` |
| | stock_counts, stock_count_lines | `StockCountService` |
| | stock_adjustments, stock_adjustment_lines | `StockAdjustmentService` |
| | stock_entry_types | `StockEntryTypesService` |
| | stock_entries, stock_entry_details | `StockEntryService` |
| `db/schema/stock-documents.ts` | stock_transfers, stock_transfer_lines | `StockTransferService` |
| | material_issues, material_issue_lines, material_issue_lots, material_issue_returns | `MaterialIssueService` |
| `db/schema/stock-requisitions.ts` | material_requisitions | `MrService`, `MrProgressService` (stored progress) |
| | mr_lines, mr_line_pegs, mr_line_lots | `MrService` |

The data move (`src/data-move/steps/inventory.ts`) also inserts stock_counts, stock_entries and stock_entry_details.

Write rules from `src/db/migrate.ts`: the app's role may never update or delete `material_documents`,
`stock_movements`, `batch_inspections` or `stock_value_reposts` (APPEND_ONLY), and may not write `stock_balances` at
all (DATABASE_KEPT). Its only way to change a posted value is `execute` on `stock_repost_value`.

**Stock changes only through `StockLedgerService.post` and `StockLedgerService.reverse`.** One posting is one material
document in one transaction; its lots are locked in a fixed order; no lot may go below zero (for a back-dated posting,
at its date and at every later movement). A mistake is reversed, never edited. A posting dated before the item's last movement in a
storage location needs the `stock_backdate` right at that plant; a date inside the frozen period needs
`stock_frozen_edit` (`checkPostingDate`).

## Value rules and repost

A lot is (storage location, item, batch, stock type, special stock, special ref); its value follows its moving
average. Each movement keeps how it got its value in `stock_movements.value_rule` (added by
`drizzle/0315_stock_repost.sql`):

- `given`: the value it brought (a receipt's rate, opening stock, a typed rate), kept.
- `average`: an out movement, or an in movement with no value, at the lot's moving average; the last of a lot takes all
  its value.
- `pair`: a transfer's in leg takes what its out leg took out.
- `reverses`: a reversal's in leg is the opposite of the movement it reverses.
- `target`: a Stock Reconciliation's new rate (`target_rate`): the lot's stock × that rate, less its value.
- `repack`: a Repack's finished rows share what the consumed rows took out.
- `zero`: a quantity-only count at receipt.

When a posting is not dated today, `StockLedgerService.post` (via `write`) calls `repost(ctx, docId, companyId)` in the
same transaction. It takes every later movement of the company in ledger order (moment, created_at, material document,
line) and works its value out again by its rule. Given values, quantities, lots and moments never change. Each changed
value goes through `stock_repost_value` (SECURITY DEFINER), which updates the movement and its lot's balance and keeps
the old and new value in `stock_value_reposts`. Reversals are dated today, so they do not repost.

## Hooks

Registries this module owns (others plug in):
- `ProcurementHooks` (`procurement-hooks.ts`): what is in RFQ, on order and received for MR lines. Provided by
  purchasing (`ProcurementQuantitiesService`). Read by `MrService`, `MrFiguresService`, `MrProgressService`,
  `ReservationService`, `ProjectedStockService`, and outside stock by planning, production and the compat layer.
- `ReturnHoldHooks` (`return-hold-hooks.ts`): how much of a blocked lot open purchase returns hold, and a batch's
  supplier. Provided by receiving. Read by `StockTransferService`, `StockAdjustmentService`, `BatchQualityService`,
  `LotHoldService`.
- `VendorStockHooks` (`vendor-stock-hooks.ts`): our blanks put in the count kept at a tooling vendor, and taken back.
  Provided by process-steps (`VendorStockService`). Called from `StockTransferService` (purpose send_to_vendor), and
  outside stock by purchasing (a PO's deliver to) and receiving (its GRN).
- `MrJobHooks` (`mr-job-hooks.ts`): the module owning an MR's job document takes part in the MR's steps. Production
  registers `onCheck`, `onCancelled`, `onChanging`, `onIssuing`, `onDescribe` for JC; manufacturing registers
  `onReturnable` for JC. Called from `MrService` and `MaterialIssueService.returnable`.
- `StockLedgerService.onPosted`: runs after every posting in its transaction. The module registers
  `FloorTopUpService.afterPosting`.

Hooks this module registers elsewhere:
- `DocumentService.onBeforeTransition` (core): `HoldHistoryService.statusChanging`, before any document changes status.
- `ProgressQueue.provide('mr', MrProgressService)` (core progress queue).
- Stock counted outside the store is in the ledger too (0375), under the platform's own inactive items (`items.system_key`):
  `ProgressQueue` `vendor_stock` (process-steps `VendorStockService`, `blank_in` / `blank_out`) and `reusable_waste`
  (manufacturing `ReusableWasteService`, `reuse_*`). Database triggers queue each change; it posts before the commit.
  Counted before 0375: `node scripts/reconcile-progress.cjs` once (or the scheduler's daily check).
- `ItemUsageHooks.provide` (masters): stock postings, MRs, batches, stock counts, stock adjustments, material issues,
  stock transfers, reorder levels.

## Settings (`settings.define` in `stock.module.ts`)

| Key | What it does | Default |
|---|---|---|
| stock.floor_top_up | A floor item below its floor Min asks the store by a draft stock transfer (`off` / `request`) | request |
| stock.short_issue | A Material Issue short of stock posts what is there or refuses the slip (`post` / `refuse`) | post |
| stock.issue_receiver_confirms | The floor confirms each Material Issue | false |
| stock.default_lead_days | Supplier days when nothing else says | 7 |
| stock.stock_frozen_upto | No stock transaction on or before this date (tenant, company) | null |
| stock.stock_frozen_upto_days | No stock transaction this many days old or older (tenant, company) | 62 |
| stock.hold_order | Which job gets stock first (`first_held` / `need_date`) | first_held |
| stock.over_issue_percent | An issue may give this % more than an MR line asks | 0 |
| mr.advance_purchase_purpose_required | An MR without a job must say why | true |

## Main entry points

- `StockLedgerService`: `post`, `reverse`, `repost`, `onPosted`, `checkPostingDate`, `balances`, `ledger`, `reconcile`.
- `MrService`: MR and PRQ create, submit, review, send for RFQ, issue, take a return, close, reopen, cancel, `syncDemand`.
- `MaterialIssueService`: issue slips: create, `issue`, `receive`, returns, cancel.
- `ReservationService`: derived holds (`allocation`, `usableOnHand`, `assertOutflow`); `HoldHistoryService`: hold history in change_log.
- `HeldInService`: where each job's hold sits. `MrFiguresService`: what an MR line still needs. `MrProgressService`: stored MR progress.
- `StockTransferService`, `StockEntryService`, `StockAdjustmentService`, `StockCountService`: their documents' steps.
- `StockEntryTypesService`: Master › Stock Entry Types.
- `BatchService`: batch master for postings; `BatchQualityService`: retests and expiry extensions; `LotHoldService`: Quality Holds.
- `ProjectedStockService`, `ReorderService`: projected stock, reorder levels, the low-stock list.
- `PlanningPolicyService`, `StoragePolicyService`: planning and storage policies; `FloorTopUpService`: floor Min/Max top-up.
- `IssueCheckService`: MR issued figures against the ledger. `StockListsService`: read-only lists.

## Tests

`test/stock.test.ts` (ledger, repost), `stock-ledger-integrity`, `stock-edge-cases`, `stock-erpnext`,
`stock-erpnext-migration`, `stock-adjustments`, `stock-counts`, `stock-floor-fixes`, `stock-reports`,
`s5b-stock-documents`, `batches`, `batch-trace`, `mr`, `mr-back-steps`, `own-lots`, `reorder`, `planning-policy`,
`storage-policy`, `net-requirement`, `inventory-lists`, `scheduler-stock`, `compat-stock`, `compat-mr` (all
`*.test.ts`). `LotHoldService` is tested in `test/production.suite.ts`. Rules: `test/unit/stock-rules`, `mr-rules`,
`planning-policy-rules`.
