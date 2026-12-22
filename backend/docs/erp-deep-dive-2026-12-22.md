# ERP deep dive: our platform's schema, flow and document connections, set against ERPNext / Frappe (2026-12-22)

**What this is.** A read-through of the whole platform as an ERP architect would do it: every table, how the
documents hang together (parent → child), how quantities and statuses flow back up, and where it is weak. Then
ERPNext and Frappe, read from their source on this machine, to pick the patterns worth bringing into our code.
Nothing was changed: no file, no database row. The database figures come from read-only queries on `parthoffset_dev`.

**Sources.**
- Our platform: `backend/src` (NestJS + Drizzle + Postgres), `frontend/src`, the 283 migrations in `backend/drizzle/`.
- ERPNext develop (17.0.0-dev, commit 4b112a5f8d, 16-11-2026): `~/Desktop/erpnext/erpnext`. Called `E/` below.
- ERPNext v16.62.0: `~/modify-version/frappe-bench/apps/erpnext/erpnext`. Called `E16/`.
- Frappe 16.63.1: `~/modify-version/frappe-bench/apps/frappe/frappe`. Called `F/`.

---

## 1. The platform in numbers

| | Count |
|---|---|
| Tables | 217, declared in 30 files under `backend/src/db/schema/`, plus `meta.doc_type_statuses` |
| Foreign keys | 885: 52 cascade, 833 no action |
| Row-security policies | 216, one `tenant_isolation` per table, all forced |
| Postgres enums | 0: statuses are checked by FK or CHECK instead |
| JSONB | 66 columns in 45 tables |
| Triggers | about 230 |
| Document types | 46, with 203 statuses between them |
| Settings | about 102 `settings.define` calls |
| Backend module code | 306 files, about 65,000 lines, plus `compat/` at about 27,000 lines |

The layers are the ones in `backend/ARCHITECTURE.md`: API → service (one use case per method, one transaction) →
domain rules (plain TypeScript) → data. Modules talk downward through services and upward through typed hook
registries, and `test/unit/module-boundaries.test.ts` checks the imports.

---

## 2. Database schema

### 2.1 The generic core: one registry for every document

This is the part that most resembles Frappe, and in places it is stronger.

| Table | Role | ERPNext / Frappe equivalent |
|---|---|---|
| `documents` | One row per business document: `id`, `doc_type`, `number`, `status`, `company_id`, `plant_id`, `created_by` | The standard columns every `tab<DocType>` carries (`name`, `docstatus`, `owner`, `creation`) |
| `meta.doc_type_statuses` | The allowed statuses per type; `documents(doc_type, status)` is an FK to it | `status_map` in `E/controllers/status_updater.py`, but enforced in the database |
| `document_links` | `(from_id, to_id, relation)`: parent → child, both ends FKs to `documents`; 36 relations in use | Frappe has no such table. It keeps the parent's id in a field on the child (`material_request`, `purchase_order_item`) |
| `change_log` | Who changed what, from and to, why; insert and select only for the app role | `Version` (JSON diff) plus `Comment` |
| `number_ranges` + `number_range_counters` | Pattern per type and company; counter per type, company and period, taken in the document's transaction | `naming_series` + `tabSeries` |
| `outbox_events` + `event_handler_runs` | Events saved with the change; each handler runs once per event | `frappe.enqueue(..., enqueue_after_commit=True)`; Frappe has no outbox table |
| `settings` | `(tenant, company?, plant?, key, value)`: plant beats company beats tenant beats the default in code | Single DocTypes (`tabSingles`) |
| `approval_rules` → `approval_requests` → `approval_decisions` | Rule per type, scope and amount band; a frozen copy of the steps per request; decisions append-only | `Workflow` + `Workflow Action` |
| `progress_queue` | Triggers queue documents whose stored `per_*` figures must be worked out again before commit | `status_updater.update_prevdoc_status` |

**How a business table joins the registry.** A header table does not get its own id. It shares the primary key of
its `documents` row: `purchase_orders.(tenant_id, id)` → `documents.(tenant_id, id)`. 44 header tables work like
this. **None of them has its own `status` or `number` column**: those live only in `documents`, so there is exactly one
place a status can be. `DocumentService.register()` (`backend/src/core/documents/documents.service.ts`) inserts the
row with its number and first status, writes the `document_links` row when `from` is given, writes `change_log`,
and saves the `<TYPE>.create` event. `transition()` (:249) locks the row, checks the type's lifecycle
(`core/documents/lifecycle.ts`), refuses while successors are open when the step requires it, gives a late number
(a PO is numbered when sent), runs the `onBeforeTransition` hooks, and writes the log and the event.

Two known exceptions: the JMD and the MR share one id (111 each in dev), and so do the draft and final Production
Receipt. `quotes` has its own id and points to its `documents` row through `doc_id`.

### 2.2 Header and line tables per module

Every foreign key between tenant tables is composite, `(tenant_id, x) → (tenant_id, id)`, so a row can never point
at another tenant's row, even though Postgres checks FKs without RLS. **C** = the lines are deleted with their header.

| Module (schema file) | Header documents | Lines → header |
|---|---|---|
| Sales (`sales.ts`) | `customer_pos` CPO, `orders_received` OR, `sales_order_bookings` SOB | `customer_po_lines.po_id` C, `order_batches.order_id` C; `sob_revisions` snapshots |
| Artwork (`artwork.ts`) | `artworks` AW (order_id, sob_id) | `artwork_versions`, `artwork_decisions`, `artwork_tokens`, `artwork_reminders` |
| Process steps (`process-steps.ts`) | `process_steps` PS (plates, dies, foils) | `process_step_rounds`, `_tokens`, `_responses`, `_reviews` |
| Production (`production.ts`) | `job_sheets` JS, `job_cards` JC (the Work Order), `job_material_demands` JMD | `job_sheet_rows` C → `job_sheet_batches` C; `job_card_rows` → `job_card_row_batches`; `job_card_materials`; `job_card_plan_steps` C; `job_material_demand_lines` |
| Stock requisitions (`stock-requisitions.ts`) | `material_requisitions` MR / PRQ (and JMD's MR) | `mr_lines` C → `mr_line_lots` C; `mr_line_pegs` (PRQ line → job line) |
| Purchasing (`purchasing.ts`) | `rfqs`, `quotation_reviews`, `purchase_orders`; `quotes` | `rfq_lines` C, `rfq_suppliers` C, `quotes` C → `quote_lines` C; `review_awards` C; `po_lines` C; `po_versions`; `supply_moves` (MR line ↔ PO line) |
| Receiving (`receiving.ts`) | `gate_entries`, `grns`, `purchase_returns`, `debit_notes` | `gate_entry_lines` C, `grn_lines` C, `grn_inspections` → `grn_inspection_lines`, `purchase_return_lines` C, `debit_note_lines` |
| Stock (`stock.ts`, `stock-control.ts`, `stock-documents.ts`) | `material_documents` MATDOC, `stock_counts`, `stock_adjustments`, `stock_entries`, `lot_quality_holds`, `stock_transfers`, `material_issues` | `stock_movements` (the ledger); `*_lines` C; `material_issue_lines` C → `material_issue_lots` C |
| Manufacturing (`manufacturing.ts`, 39 tables) | `operation_cards`, `production_receipts`, `fg_quality_checks`, `job_work_challans`, `subcontracting_orders`, `subcontracting_receipts`, `process_qc_requests`, `process_quality_checks`, `wip_transfers`, `rejection_notes`, `loss_claims`, `scrap_sales`, `fg_moves`, `downtime_entries` | `operation_card_rows` → `row_waste`, `row_materials`; `production_receipt_lines`, `production_receipt_operations` C; `fg_quality_check_lines`; `job_work_challan_lines` C; `subcontracting_receipt_items` C |
| Dispatch (`dispatch.ts`) | `dispatches` DSP (the delivery note and challan), `customer_returns`, `packing_slips`, `delivery_trips`, `shipments`, `certificates_of_analysis` | `dispatch_lines` C, `customer_return_lines` C, `packing_slip_items` C, `delivery_stops` C, `shipment_parcels` C |
| Masters (`masters.ts`, `item-masters.ts`, `order-masters.ts`, `production-masters.ts`, `parties.ts`) | Records, not documents: integer `status` 1 active / 0 inactive / 2 deleted / 3 cancelled | `item_uoms` C, `routing_steps` C, `machine_working_hours` C, `holidays` C, `payment_terms_template_details` C … |

### 2.3 The stock model

- **The ledger:** `material_documents` (header: posting date, idempotency key, `reversal_of`) → `stock_movements`.
  - One movement changes one lot: item × location × batch × stock type (unrestricted / quality / blocked) × special stock (free / job / vendor / order) × reference.
  - Each movement carries quantity ±, value ±, the unit it was entered in, and `source_doc_type` + `source_line_id`.
  - There are 21 movement types. The app role can only insert and read.
- **The balance:** `stock_balances`, keyed on the lot, with `CHECK quantity >= 0`.
  - The app role can only read it. The trigger `stock_movements_balance` keeps it in step inside the posting transaction, so an over-issue is refused at the database.
  - Recomputed from the movements: **0 drift** over 546 balances and 1,354 movements.
- **Holds are not stored.** `modules/stock/reservation.service.ts` works them out each time from approved, open job MR lines against usable stock, under an advisory lock per item and plant. `mr_line_lots` and `mr_line_pegs` only guide it.
- **Batches:** `stock_batches` only for batches that need a master row (expiry). A movement's `batch` is text with no FK, by design.

This is SAP's model (movement types, special stock), and on integrity it is ahead of ERPNext:
- a database-enforced non-negative balance;
- real foreign keys;
- an append-only ledger whose rights are fixed in the grants, not in code.

### 2.4 Data kept in JSON instead of lines

| Column | Holds | Effect |
|---|---|---|
| `sales_order_bookings.front` / `.back` | Print sides: colours, coating, lamination and pantone ink ids, foils, spot UV | The ids inside have no FK; other modules may read them only through `modules/sales/sob-views.ts` |
| `job_cards.process` | A copy of each SOB's sides | A second copy of the SOB that can go stale |
| `job_cards.planned_operations`, `plan_blocks` | The planned operations | `job_card_plan_steps` holds the same plan as rows: two sources of truth |
| `production_receipt_drafts.lines` | `[{sobId, orderId, quantity}]` | No FK, no SQL join for reports |
| `job_work_inwards.lines`, `subcontracting_receipt_items.lines` | Per challan line, keyed by line number | Points by number, not id |
| `subcontracting_orders.goes_with` | Tools, materials and samples sent along | `toolId` unchecked |
| QC readings (`fg_quality_checks.checks`, `process_quality_checks.checks`, `first_piece_checks.checks`, `certificates_of_analysis.coa_data`) | Readings per parameter | Readings across checks need JSON unnesting to report |
| Id lists (`job_card_closures.freed_mr_ids` …) and 14 `uuid[]` columns | Lists of ids | Checked by the `ids_exist()` trigger on write; deleting the target is not blocked. `sales_order_bookings.binding_ids` and `artwork_decisions.marked_file_ids` are not checked at all |

The snapshots (`po_versions`, `sob_revisions`, `quotation_review_versions`, the party snapshots) are right as JSON:
they are frozen history.

---

## 3. The flow, step by step (as built)

| # | Document | Made by | Takes from its parent | Posts / changes | Blocked when |
|---|---|---|---|---|---|
| 1 | Customer PO | form (`customer-pos.service.ts:142`) | — | — | — |
| 2 | Orders, one per PO line | **automatic** on Accept (:187) | client, mode, PO no and date, product, paper, qty, rate, delivery | link `ordered_as` | delivery date past, no paper type |
| 3 | SOB | **automatic** when the Order is completed (`sob.service.ts:105`) | size, style, grain; a repeat copies the last approved SOB | link `booked_as` | lead time, credit limit |
| 4 | ArtWork | **automatic** when the SOB is approved (`artwork.service.ts:116`, through `OrderFlowHooks`) | SOB, Order | freezes `sob_revisions` | sides and colours not set |
| 5 | Job Sheet | button (`job-sheet.service.ts:430`) | ArtWork, SOB, Order, batches | link ArtWork → sheet `planned_in` | one product only; Order held or closed; qty over pending + allowance |
| 6 | Job Sheet complete | `:592` | ArtWork revision | completed qty, UPS learned | paper/GSM mismatch (setting), unread PDF needs a reason |
| 7 | Job Card (= Work Order) | button (`job-card.service.ts:120`) | rows, process, colours, paper, wastage, machine | links sheet → JC, SOB → JC; plan + material calculation | sheet not complete, ArtWork not approved, a live card exists |
| 8 | JMD (the job's MR) | **automatic** with the card, or the card's Create MR when `production.demand_on_button` is on (`job-demand.service.ts:51`) | the material calculation | `mr_lines` (never below what was issued) | card not open, Orders held |
| 9 | Review | `mr.service.ts:569`; Stock popup `:386` | live stock figures | per line: decision, approved qty, firm hold, buy qty, chosen lots | stock not chosen |
| 10 | Send for RFQ | `:656` | to-buy qty | stamps the lines | nothing to buy |
| 11 | RFQ → Quotes | `rfq.service.ts:232`, `:459` | MR line, item, spec, qty | link `quoted_in` | MR not approved and sent |
| 12 | Quotation Review → PO | `quotation-review.service.ts:142`, `:215` → `po.service.ts:151` (one PO a supplier); also direct and from an earlier quote | rate, UOM, discount, GST | RFQ closed; link `ordered_as`; PO numbered on Send | PO approval (workflow, default none) |
| 13 | Gate Entry | `gate-entry.service.ts:166` | PO | link `arrived_as` | — |
| 14 | GRN → QC | `grn.service.ts:291`, `:391`, `:527` | gate challan | receipt into **quality** at landed cost; QC moves it to unrestricted or blocked; PO received qty | over-receipt % |
| 15 | Purchase Return → Debit Note | `purchase-return.service.ts:193`, `:525` → `debit-note.service.ts:46` | QC rejects | return or scrap; PO close-short; re-order MR | — |
| 16 | Job Card submit | `production-job.service.ts:271` | the plan | one Operation Card per step; frozen cost; machine booking; **draft** Material Issue; draft Store→Floor transfer (setting) | `domain/submit-check.ts:38` |
| 17 | Material Issue | `material-issue.service.ts:152`, `:290` | MR lines | `issue_to_job` into WIP (job's own stock); `issued_qty`; first issue starts the card | — |
| 18 | Shop Floor | `machine-screen.service.ts` start / pause / hand over / complete → `operation-card.service.ts:1313` | Operation Card | floor material used; an IPQC request per entry with good output | operator busy, first piece, waste allowance, step order, downtime |
| 19 | IPQC → PQC → Rejection Note | `process-quality.service.ts:101`, `rejection-note.service.ts` | the request | rework card, scrap, waste or rework challan | Process Master QC template, Stop/Warn |
| 20 | WIP Transfer | `wip-transfer.service.ts:83` | step output | step figures only, **no stock posting** | minimum transfer qty |
| 21 | Subcontracting | SCO from an Operation Card (`subcontracting.service.ts:135`) → draft challan → inward → QC → SCR | card, tools that go with it | supply / back / used movements; tools marked out | inward waits for QC |
| 22 | Production Receipt | draft (`production-receipt.service.ts:602`), finish (`:266`) | Job Card | material used, FG received (job batch, order's own stock), scrap; card completed, holds freed | draft: every step completed and checked |
| 23 | FG QC / packs | `fg-quality.service.ts:136`, `fg-pack.service.ts:42` | FG lots | quality → unrestricted or blocked | — |
| 24 | Job Card close | `production-job.service.ts:484` | — | — | running cards, open challans, QC backlog, held packs, open loss claims, WIP left |
| 25 | Dispatch + Packing Slip | `dispatch.service.ts:493`, `packing-slip.service.ts:127` | Orders, usable FG | `delivery` (oldest batch first); Order closed when fully sent | packed ≠ dispatched, no usable FG, over-delivery |
| 26 | Trip, Shipment, proof of delivery, Customer Return, CoA | `delivery-trip`, `shipment`, `delivery.service.ts:111`, `customer-return.service.ts:54` | Dispatch | short or damaged pieces settle the Orders; returns into blocked | — |

Corrections to how the flow is usually described:
- The Job Card *is* the Work Order; "Work Orders" in the menu opens `/manufacturing/jobs`.
- The Dispatch *is* the Delivery Note.
- Purchase Requisitions and MRP runs are built but unused in dev: 0 PRQ, 1 MRP run.

---

## 4. Parent → child connections

### 4.1 How the next document is made

- **There is no generic mapper.** Each service copies its parent by hand: `customer-pos.service.ts:207`, `sob.service.ts:105`, `job-sheet.service.ts:298`, `job-card.service.ts:131-149`, `rfq.service.ts:135`, `po.service.ts:151`, `grn.service.ts:291`.
- `register({ from: { id, relation } })` records the link. `flow()` (`documents.service.ts:320`) walks the links 50 levels up and down for the "came from / made next" panel and for `openSuccessors`.

### 4.2 How quantities come back to the parent

| Way | Where | Examples |
|---|---|---|
| Stored and recomputed (ERPNext's `per_*`) | triggers in `drizzle/0223_stored_progress.sql` → `core/progress/progress-queue.service.ts`, before commit | MR `per_ordered / per_received / per_issued`; Order `delivered_qty / per_delivered`; CPO `per_delivered`; PO `per_received` (trigger) |
| Counters kept by hand | the service that posts | `po_lines.received_qty` (`po.service.ts:733, 800`); `mr_lines.issued_qty` in four places in `mr.service.ts`; `job_sheets.completed_qty` |
| Worked out live | read services | in RFQ / on order / received per MR line (`procurement-quantities.service.ts`); holds (`reservation.service.ts`); dispatched per Order (`dispatch.service.ts:123`) |
| Status pushed by the child | hooks and service calls | CPO follows its Orders; Dispatch closes the Order; issue fulfils the MR; first issue starts the Job Card; the receipt finishes it |

### 4.3 Cancel and amend guards

- **The general guard:** a lifecycle step with `requiresNoOpenSuccessors` is refused while any document after it (through `document_links`) is not in its type's closed list.
  - It is set on Order reopen/cancel, SOB reopen/cancel, ArtWork revert/cancel, Job Sheet reopen/cancel, Job Card cancel, MR cancel/close/withdraw, RFQ cancel and PO cancel.
- **Checks written in the services:**
  - PO cancel only with nothing received; PO close not while GRNs, returns or gate entries are open.
  - A posted GRN not while its stock is issued or held.
  - MR not once issued.
  - Job Card not once issued or dispatched.
  - Order edits locked once a Job Card exists, except Update Quantity.
- **Amend:** only a cancelled document can be amended. The number follows the `amended_as` chain: X-1, X-2.

### 4.4 The hook registries

| Registry | Defined in | What it carries |
|---|---|---|
| `OrderFlowHooks` | `modules/sales/order-flow-hooks.ts:43` | SOB completed → make ArtWork; SOB changed → ArtWork sent back, open cards re-copy the process; SOB cancelling → cancel ArtWork; quantity changed → pending Job Sheets and Dispatch follow |
| `JobSheetHooks` | `modules/production/job-sheet-hooks.ts:21` | ArtWorks removed → cancel open process steps. Reopened and Cancelled are fired but nobody listens |
| `MrJobHooks` | `modules/stock/mr-job-hooks.ts:51` | Job Card: check, cancelled, changing, issuing (first issue starts the card), describe, returnable |
| `ProcurementHooks` | `modules/stock/procurement-hooks.ts:41` | From purchasing: in RFQ, on order, received, pegs |
| `ReturnHoldHooks` | `modules/stock/return-hold-hooks.ts:15` | From receiving: blocked qty held by open returns |
| `ReceiptHooks` | `modules/purchasing/receipt-hooks.ts:28` | From receiving: open GRN qty, owed returns, open gate entries |

The outbox has one subscriber: `notifications.service.ts:33`. So events never move another module's documents, as
the architecture intends.

---

## 5. How ERPNext and Frappe are built

### 5.1 One metadata source drives everything

- **Each DocType is a JSON file:** `<module>/doctype/<name>/<name>.json`, holding fields, types, `istable`, `issingle`, `is_submittable`, `track_changes` and naming.
- **The JSON becomes a table on migrate:**
  - `F/model/sync.py:75` loops over the JSON files;
  - `F/modules/import_file.py:75` skips a file whose hash has not changed;
  - `F/core/doctype/doctype/doctype.py:560` calls `updatedb`;
  - `F/database/schema.py` and `F/database/postgres/schema.py` write the DDL.
- **Standard columns every table gets** (`F/model/__init__.py:86, 98`): `name, owner, creation, modified, modified_by, docstatus, idx`; child tables also get `parent, parentfield, parenttype`.
- **The same meta drives the form, list, REST API, permissions, print and import.** `F/model/meta.py:68` caches it, and `Meta.process()` (:162) merges in Custom Fields (:408) and Property Setters (:426).
- **Types:** Link fields are plain varchars. **Frappe has no database foreign keys**; links are checked in Python (`F/model/document.py:3101 get_invalid_links`).

### 5.2 Parent and child

- A `Table` field stores nothing on the parent. Each row is its own record keyed `(parent, parenttype, parentfield)`, with `idx` for the order.
- Save (`F/model/document.py:798 _save`) runs in this order:
  1. optimistic lock on `modified` (:1361);
  2. docstatus transition check (:1394);
  3. link check;
  4. `validate`;
  5. update the parent;
  6. sync the children (:896): delete the rows that are gone, upsert the rest;
  7. `on_update`.
- **"Cannot delete or cancel because linked"** (`F/model/delete_doc.py:331 get_linked_docs`, `:414`):
  - It finds every Link field pointing at the doctype, from the meta (`F/model/rename_doc.py:457`), and queries each.
  - On delete any link blocks; on cancel only submitted ones do.
  - It runs *after* `on_cancel`, so a controller cancels its own ledger rows first, and lists the ledgers that may stay (`ignore_linked_doctypes`, `E/stock/doctype/purchase_receipt/purchase_receipt.py:465`).

### 5.3 Lifecycle

- **docstatus:** 0 draft, 1 submitted, 2 cancelled. The only allowed moves are 0→0, 0→1, 1→1 (only `allow_on_submit` fields) and 1→2.
- **Hooks** run in a fixed order:
  - save: `validate`, `before_save`, `on_update`;
  - submit: `before_submit`, `on_submit`;
  - cancel: `before_cancel`, `on_cancel`.
- Then `hooks.py doc_events`, Notifications, Server Scripts, Version and a realtime update.
- **Amend** copies a cancelled document with `amended_from`; the name gets -1, -2.
- **The Connections panel** comes from `<doctype>_dashboard.py` (e.g. `E/stock/doctype/material_request/material_request_dashboard.py`).

### 5.4 The transaction engine

- **`E/controllers/status_updater.py`** turns roll-ups into configuration. Each child doctype declares, as data:
  - its source (field and table);
  - its target and the join field;
  - the parent's percent field;
  - the allowance type.

  Purchase Receipt's declaration is at `purchase_receipt.py:156`. On submit and cancel, `update_prevdoc_status` (:219) **re-sums the target from every submitted source row** (`_update_children`, :676), recomputes the parent percent (:827), and sets the status from `status_map` (:21). Because it recomputes rather than adds, it can be run again safely.
- **`F/model/mapper.py:55 get_mapped_doc`** makes the next document:
  - it copies same-named fields except `no_copy`;
  - it keeps the source row id in the target row (`material_request_item`), and that id is the join field the status updater uses later;
  - a condition skips rows already fully mapped.

  Example: `E/stock/doctype/material_request/mapper.py:87`.
- **`E/stock/doctype/bin/bin.py`** keeps one row per item and warehouse with actual, ordered, indented (open MR), planned (Work Orders), reserved, reserved for production and reserved for subcontract qty. Projected = additions − deductions (:12-19). Each figure is recomputed from its source documents (`E/stock/stock_balance.py:90-290`).
- **The Stock Ledger Entry** is append-only; a cancel writes reversing rows.
  - A back-dated entry queues a Repost Item Valuation, which replays the item's ledger from that point (`E/stock/stock_ledger.py:436, 794, 1318`).
  - FIFO and moving average live in `E/stock/valuation.py`.
- **Manufacturing:**
  - The Job Card updates its Work Order's operations (`job_card.py:1269`).
  - Stock Entries re-sum the Work Order's produced and transferred qty (develop `work_order/services/status.py:215`).

### 5.5 Code quality

- **Good:**
  - one metadata source;
  - recomputed roll-ups;
  - immutable submitted records with reverse-and-amend;
  - a replayable ledger;
  - a test file next to every doctype (583);
  - `patches.txt` with pre- and post-schema-sync data patches.
- **Weak:**
  - very large controllers in v16: `stock_entry.py` 7,582 lines, `accounts_controller.py` 5,536;
  - side effects buried in `on_submit` through `db_set` and raw SQL that skip validation;
  - string-keyed config dicts and `eval:` strings;
  - control by `flags.ignore_*`;
  - no foreign keys;
  - an N+1 SUM per row in the status updater;
  - reposting that was a long source of bugs.
- **Develop is fixing the controller size.** It moves logic into `services/` folders and per-doctype `mapper.py` and README files: `stock_entry.py` 7,582 → 2,390 lines, `work_order.py` 4,573 → 1,470.

---

## 6. Side by side

| Concept | ERPNext / Frappe | Ours | Verdict |
|---|---|---|---|
| Schema | JSON meta → generated tables, no FKs | Hand-written Drizzle, 885 composite FKs, RLS | Ours is stricter. Keep it |
| Status | `docstatus` + `status` per table, free text | One `documents.status`, FK to the allowed list | Ours is stricter |
| Lifecycle | Fixed 0/1/2 + `status_map` | One state machine per type in code | Equal; ours is more expressive, but hard-coded |
| Document flow | Parent id fields on children; Connections from `_dashboard.py` | `document_links` + recursive `flow()` | Ours is more general, **but only as good as the links recorded** (see 7.1) |
| Make next document | Generic `get_mapped_doc` with row ids and a pending-qty condition | Hand copy in each service | **Gap** |
| Roll-ups (`per_*`) | Generic `status_updater` config, recomputed | Progress queue for MR, Order and CPO; hand counters elsewhere | **Partial**: worth making general |
| Cancel guard | Reverse link index from the meta | `requiresNoOpenSuccessors` + hand checks | Equal where links exist |
| Projected stock | `Bin` | Holds worked out live; no ordered/indented/planned table | **Gap**, for planning screens and MRP |
| Ledger | SLE append-only, valuation replay | Movements append-only, DB-enforced balance | Ours is stricter on qty. Back-dated revaluation was not checked |
| Audit | Version JSON diff | `change_log` with field from/to, insert-only | Equal |
| Numbering | naming series + Document Naming Rule | Number ranges per company and period | Equal; **index bug** (7.3) |
| Customising | Custom Field, Property Setter, Customize Form, Workflow | `settings` + whitelisted `FORM_SETTINGS`; approval rules | **Gap**: no custom fields; form properties limited |
| Permissions | DocPerm + User Permission + query conditions | Rights per role with company/plant scope, RLS per tenant | Equal for our size |

---

## 7. Findings, most serious first

### 7.1 The Job Material Demand has no parent link (confirmed in code and data)

- `job-demand.service.ts:68` registers the JMD without `from`. In dev, 0 of 125 JMDs have a parent in `document_links`.
- Consequences:
  - The Job Card's flow panel does not show its MR, or the RFQ / PO / GRN that hang off it.
  - `requiresNoOpenSuccessors` on Job Card, Job Sheet, SOB and Order cannot see open buying for the job; only the hand-written checks in `job-card.service.ts:317` cover it.
  - The Job Sheet has no `from` link of its own either (only ArtWork → sheet).
- Fix: pass `from: { id: card.id, relation: 'material_for' }`, plus a backfill migration for the existing rows.

### 7.2 Manufacturing writes the masters' `tools` table with raw SQL (confirmed)

- The writes: `manufacturing/job-work.service.ts:399`, `:707`, and `subcontracting.service.ts:329`. This breaks "one owner per record".
- The boundary test (`test/unit/module-boundaries.test.ts`) only catches Drizzle `tx.insert/update/delete`, so it misses these.
- Fix: a `ToolsService.markOut / markBack` in masters, and make the test also match `update <table>` in `sql` templates.

### 7.3 Document numbers are unique per tenant, while counters run per company (confirmed)

- The index is `documents_tenant_type_number (tenant_id, doc_type, number)`. Two companies on the same pattern collide, and `nextFree` then skips numbers without telling anyone.
- This is harmless with one company today, and wrong the day a second company is added.
- Fix: make the unique index `(tenant_id, company_id, doc_type, lower(number))`.

### 7.4 Missing unique constraints (confirmed for gate entries)

- A supplier's bill can be entered twice: there is no unique index on `gate_entries.supplier_invoice_no` per supplier.
- The same is true of:
  - `dispatches.invoice_no`, `dispatches.e_way_bill_no`;
  - `subcontracting_receipts.supplier_doc_no`;
  - `shipments.awb_number`;
  - `job_cards.typed_number`;
  - the names of items, suppliers, clients and tools.
- ERPNext refuses a duplicate supplier bill number per supplier and fiscal year (`bill_no` check in Purchase Invoice).

### 7.5 "Delivered" is worked out two ways

- `sales/order-progress.service.ts:20-24` does not subtract the short pieces from proof of delivery; `dispatch.service.ts:126` does.
- So the stored `per_delivered` can disagree with the figure that closes the Order.
- This is also sales reading a module above it (dispatch).

### 7.6 Statuses and figures that can drift (from reading the code, not reproduced)

- The receipt forces running Operation Cards to complete with no final entry (`production-receipt.service.ts:440`).
- Delivery Trip completed and Shipment submitted never update their Dispatch.
- An MR whose last pending line is rejected at Review is not re-checked for fulfilled.
- PRQ receipts are not followed on close-short / reopen-short.
- An MRP proposal stays "requisitioned" after its PRQ is cancelled.
- `mr_lines.issued_qty` is kept by hand in four places and never reconciled with the ledger, although every movement carries `source_line_id`. ERPNext would recompute it.

### 7.7 Missing gates

- `ProcessQualityService.decide` (:101) and `WipTransferService.receive` (:115) do not check the job's status, so QC or a transfer can be recorded on a stopped or completed job.
- The draft receipt requires every step complete; the direct `finish` path does not.

### 7.8 Line data in JSON and duplicate copies

- SOB sides are copied into `job_cards.process`.
- The plan is in both `job_cards.planned_operations` and `job_card_plan_steps`.
- QC readings are in JSON (see 2.4).
- Each is a second source of truth, or a report that cannot be joined.

### 7.9 Four automatic documents

These contradict the "nothing automatic" rule (memory, 02-12-2026):
- CPO Accept makes the Orders.
- Order complete makes the SOB.
- SOB approval makes the ArtWork.
- The Job Card makes its JMD (only this one has a setting).

**This is a question for the owner, not a fix:** these may be accepted on purpose.

### 7.10 Smaller

- `JobSheetHooks` Reopened / Cancelled are fired with no listener.
- The MR lifecycle is copied for the JMD with different cancel guards.
- One console Complete across shifts raises several IPQC requests.
- The "rejected with no Rejection Note" query is repeated in five places.
- Delete rules are mixed: some line tables cascade, others do not (`job_card_rows`, `operation_card_rows`, `production_receipt_lines`).
- `supply_moves` and `mr_line_pegs` cascade, so deleting a draft line removes its trail.
- `compat/` (27k lines) is outside the boundary test.

---

## 8. What to bring over from ERPNext, ranked

Port the patterns, not the plumbing. Keep our foreign keys and RLS, use typed config instead of string dicts,
write roll-ups as one set-based SQL statement, and keep services small, as ERPNext develop's `services/` refactor does.

### 1. A generic roll-up config (ERPNext's status updater)

- **Copy from:** `E/controllers/status_updater.py:219, 653-860`; the declaration in `purchase_receipt.py:156`.
- **Why:** it is one answer to every `per_*`, `received_qty`, `ordered_qty` and `issued_qty`. It recomputes, so it repairs itself, and it fixes 7.5 and 7.6.
- **Sketch:** extend `progress_queue` from three hand-written kinds to a declared list:

  ```ts
  rollups.register({
    source: { table: grnLines, qty: sql`accepted_qty`, join: grnLines.poLineId, live: docIsPosted },
    target: { table: poLines, column: 'received_qty' },
    parent: { table: purchaseOrders, percent: 'per_received', ref: 'qty' },
    allowance: 'receipt',
  });
  // one UPDATE ... SET received_qty = (SELECT sum(...) FROM source WHERE join = t.id AND live) WHERE t.id = ANY($ids)
  ```

  Then let `mr_lines.issued_qty` come from `stock_movements.source_line_id` the same way.

### 2. A generic mapper ("Make X from Y")

- **Copy from:** `F/model/mapper.py:55, 189, 265`; `E/stock/doctype/material_request/mapper.py:87`.
- **Why:** it gives one place for what is copied, what is not (`noCopy`), the source row id, and the pending-qty condition. It also always calls `register({from})`, so links like 7.1 cannot be forgotten.
- **Sketch:** `mapDoc(ctx, src, { to, fieldMap, noCopy, lines: { to, fieldMap: { id: 'mr_line_id' }, when: (r) => pending(r) > 0 } })` returns a draft; the caller saves it.

### 3. Every document registered with its parent, checked by a test

- **Copy from:** Frappe gets this for free from Link fields (`F/model/rename_doc.py:457`).
- **Why:** our cancel guards and flow panel depend on it.
- **Sketch:**
  - A unit test lists every `register(` call without `from` and fails unless the type is on an allowed list of roots (CPO, direct PO, stock count…).
  - A one-off backfill for JMD and Job Sheet.

### 4. A Bin-like projected stock table

- **Copy from:** `E/stock/doctype/bin/bin.py:12-19, 100`; `E/stock/stock_balance.py:90-290`.
- **Why:** Review, MRP and the planning screens need "on hand + on order + requested − held − needed by jobs" per item and plant, without working it out per request.
- **Sketch:** `stock_projection(item_id, plant_id, actual, ordered, requested, planned, held, held_for_jobs, projected GENERATED ALWAYS AS (...) STORED)`, with each column recomputed for the touched items in `onCommit`. Holds stay worked out live (our firm-hold rule); this only caches the totals.

### 5. Custom fields and per-company form properties

- **Copy from:** `F/custom/doctype/custom_field/custom_field.py`, `F/model/meta.py:408, 426`, `F/custom/doctype/customize_form/customize_form.py:750, 791` (the list of what may be overridden).
- **Why:** the "settings, not typed" and "masters, not hard-coded" rules keep coming back. This makes "add a field" and "make it mandatory or hidden for this company" data, not a migration.
- **Sketch:**
  - `custom_fields(doc_type, fieldname, fieldtype, options, after, required, company_id)` plus a `custom jsonb` column on the main headers, validated with zod built from the rows.
  - Extend `FORM_SETTINGS` into `form_properties(company_id, doc_type, field, property ∈ {hidden, required, default, label, options}, value)`.
  - Do not copy Frappe's live `ALTER TABLE`.

### 6. Status rules as data next to the lifecycle

- **Copy from:** `status_map` in `status_updater.py:21`, `set_status` (:274).
- **Why:** derived statuses (Partly received, To deliver and bill) are worked out in several services.
- **Sketch:** `statusRules: Record<DocType, [Status, (d) => boolean][]>`, last match wins, typed predicates, with each change logged. It joins `lifecycle.ts`.

### 7. Linked-document guard as one registry

- **Copy from:** `F/model/delete_doc.py:331, 414`; `ignore_linked_doctypes` in `purchase_receipt.py:465`.
- **Why:** it replaces the hand checks in 4.3 with one rule: "refuse while a submitted child exists, except these ledgers".
- **Sketch:** build it on `document_links` plus a per-type ignore list, and say which child blocks.

### 8. Make the closed lists configurable

- **Why:** a complete Job Sheet, SOB or Order counts as open for ever, so cancels up the chain never free up.
- **Copy from:** ERPNext treats submitted children as blocking only on cancel, and lets *Closed* release them.
- **Sketch:** add `closedForGuard` per type next to `closed`.

### 9. Unique keys ERPNext enforces

- **What:** supplier bill no per supplier and fiscal year; invoice and e-way bill numbers; AWB.
- **Copy from:** the Purchase Invoice `bill_no` check.
- **Sketch:** partial unique indexes with `lower()`.

### 10. Valuation replay for back-dated postings (check first)

- **Copy from:** `E/stock/stock_ledger.py:436, 794, 1318`, `E/stock/valuation.py`.
- **Why:** a back-dated GRN changes the rate of later issues. This pass did not check whether our movements' values are revalued. Look at that before building anything.

### 11. A README per document module

- **Copy from:** develop's 110 per-doctype `README.md` files.
- **Why:** the hook registries and the "who may write what" rules are spread over comments.

### 12. Patches split from schema

- **Copy from:** `E/patches.txt` (`[pre_model_sync]` / `[post_model_sync]`).
- **Why:** data backfills (such as 7.1's) run after the schema and once, recorded. Our migrations mix both today, which works, but a named backfill list would be clearer.

**What not to copy:**
- meta-generated tables without FKs;
- `flags.ignore_*`;
- `db_set` side effects that skip validation;
- `eval:` strings;
- 5,000-line controllers.

---

## 9. Not checked in this pass

- The frontend beyond the menus and routes; each `compat/` controller.
- Database triggers other than migrations 0199 and 0223.
- Whether a ledger reversal is refused after the stock has moved on.
- Back-dated valuation.
- The inside of `machine-planning`, `job-cost` and `MrFiguresService`.
- The drift items in 7.6 and the gates in 7.7 come from reading the code and were not reproduced.
- Only dev data was queried, not live.
- The new ERPNext-first version (`~/Desktop/modify-version/parthoffset`) was not compared: it uses ERPNext itself, so section 8 is for this platform.
