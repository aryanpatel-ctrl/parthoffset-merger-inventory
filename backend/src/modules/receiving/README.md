# Receiving module

Receiving and incoming quality on purchasing's POs: gate entries (the lorry at the gate, before any stock moves),
GRNs and their QC, purchase returns of what QC rejected, and debit notes raised from a return's decision. It imports
`MastersModule`, `StockModule` and `PurchasingModule` (`receiving.module.ts`). Stock moves only through stock's
`StockLedgerService` (`grn.service.ts`, `purchase-return.service.ts`); PO quantities move through purchasing's
`PoService` (`receive`, `unreceive`, `closeShort`, `reopenShort`). HTTP routes: `receiving.controller.ts`
(`admin/grns`, `admin/gate-entries`, `admin/purchase-returns`, `admin/debit-notes`).

## Document types (registered in `receiving.module.ts`)

| Code | Label | Number | Lifecycle (initial → …; actions) |
|---|---|---|---|
| GRN | GRN | GRN-YYYY-#### | draft → sent_to_qc (`send_to_qc`) → qc_done (`record_qc`), or qc_passed / qc_failed (`record_qc_passed` / `record_qc_failed`) → qc_done (`post`); `reset_qc` back to sent_to_qc; `cancel` before qc_done; `cancel_posted` from qc_done |
| GATE | Gate entry | GE-YYYY-#### | open → received (`receive`; `release` opens it again) / returned (`return`, reason) / cancelled |
| PR (const `PRET`) | Purchase return | PR-YYYY-#### | draft → sent (`send`) → replacement_pending / debit_note_raised (`choose_*`); `reopen_decision` back to sent; `close` from any open status; `cancel` from draft |
| DN | Debit note | DN-YYYY-#### | raised → settled (`settle`) or disputed (`dispute`, reason) → raised (`agree`) / cancelled |

A debit note is raised only by a purchase return's debit-note decision, never by hand (`debit-note.service.ts`). A GRN's
QC is posted with the QC when the inspector holds `grn_post`; otherwise it waits as qc_passed / qc_failed for someone
who does. Receiving beyond the over-receipt allowance needs the right `overDeliveryReceipt_allow`
(`OVER_RECEIVE_RIGHT`, `grn.service.ts`).

Route rights (`receiving.controller.ts`): `grn_read`, `grn_create`, `grn_qc`, `grn_post`, `purchaseReturn_read`,
`purchaseReturn_update`, `purchaseReturn_resolve`, `debitNote_read`, `debitNote_update`, `debitNote_settle`.

## Tables (`src/db/schema/receiving.ts`) and who writes them

| Table | Written by |
|---|---|
| grns, grn_lines | `GrnService` |
| grn_inspections, grn_inspection_lines | `GrnService` (append-only) |
| purchase_returns, purchase_return_lines | `PurchaseReturnService` |
| debit_notes | `DebitNoteService` |
| debit_note_lines | `DebitNoteService` (append-only) |
| gate_entries, gate_entry_lines | `GateEntryService` |

The data move also inserts purchase_returns (`src/data-move/steps/inventory.ts`) and gate_entries
(`src/data-move/steps/receiving-stock.ts`).

`src/db/migrate.ts` APPEND_ONLY: the app's role may not update or delete `grn_inspections`, `grn_inspection_lines` or
`debit_note_lines`. Stock tables are never written here: the GRN and purchase-return postings go through
`StockLedgerService.post` / `reverse` (see `src/modules/stock/README.md`).

## Hooks

This module provides, in `ReceivingModule.onModuleInit`:
- `ReturnHoldHooks.provide` (stock): how much of a blocked lot open purchase returns hold
  (`PurchaseReturnService.heldInLots`). Stock reads it before a transfer, adjustment, retest or Quality Hold takes that
  stock.
- `ReturnHoldHooks.provideSupplier` (stock): a Lot Quality Hold's supplier, from the batch's last GRN not cancelled.
- `ReceiptHooks.provide` (purchasing): `inOpenGrns` (`GrnService.openGrnQuantities`), `owedOnReturns`
  (`PurchaseReturnService.owedOn`), `debitedSuppliers` (`DebitNoteService.debitedSuppliers`), `receivedLots`
  (`receivedLotsOf` in `received-lots.ts`), `openGateEntries` (`GateEntryService.openNumbersForPo`). Purchasing reads
  them when a PO is closed short, and so that an earlier quote is never offered from a supplier whose goods went back on
  a debit note.
- `ItemUsageHooks.provide` (masters): GRNs, purchase returns, debit notes.

It calls into other modules directly: `PoService` (purchasing), `StockLedgerService` and `MrService.create` (stock; a
purchase return settled by a debit note makes a re-order MR for the debited goods, `reorder` in
`purchase-return.service.ts`).

## Settings (`settings.define` in `receiving.module.ts`)

| Key | What it does | Default |
|---|---|---|
| receiving.over_receipt_percent | A PO line may receive this % more than ordered | 0 |
| receiving.count_tolerance_percent | A delivery's count may be this % off what its weight gives | 10 |
| receiving.supplier_invoice_unique | A supplier's invoice number is on one gate entry a financial year (tenant, company) | true |
| receiving.batch_required | Every receipt names the supplier's batch / lot number | false |
| debit_note.charges_gst_percent | GST % on freight and charges of rejected goods on a debit note (tenant, company) | 0 |

The others may be set per tenant, company and plant.

## Main entry points

- `GateEntryService`: `create`, `update`, `linkPo`, `returnAtGate`, `cancel`; `claimForGrn` / `linkGrn` / `releaseFromGrn` for the GRN.
- `GrnService`: `create`, `update`, `sendToQc` (posts into quality inspection stock), `recordQc`, `post`, `resetQc`, `cancel`, `amend`.
- `PurchaseReturnService`: `createFromQc`, `review`, `retestResult`, `send`, `decide`, replacements, `switchToDebitNote`, `cancelDebitNote`, `cancelWithGrn`.
- `DebitNoteService`: `raise` (from a return), `settle`, `dispute`, `agree`, `cancel`.
- `ReceivingListsService`: read-only GRN, return and debit-note lists with counts.
- `received-lots.ts`: `receivedLotsOf`, the batches PO lines' goods came in.

## Tests

`test/s5b-receiving.test.ts`, `grn-qc`, `purchase-returns`, `s5b-debit-notes`, `return-lists`, `buying-fixes`,
`erpnext-buying-flow`, `compat-receiving`, `inventory-lists` (all `*.test.ts`); rules in
`test/unit/receiving-rules.test.ts`.
