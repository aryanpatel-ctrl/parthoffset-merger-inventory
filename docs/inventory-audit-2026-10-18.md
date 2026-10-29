# Inventory module audit — MR to stock, against the ERPNext standard

Date: 2026-10-18. Branch `inventory-fixes` including uncommitted changes. Read-only audit: nothing was changed.

Method: four parallel code reads (ERPNext/Frappe v16 source in `freelancing/medical/frappe-bench`; our procurement backend MR→RFQ→quote→PO; our stock backend GRN→ledger→return→debit note→issue→adjustment→transfer→audit; our inventory frontend + sidebar). Every Critical and High item below was re-checked by hand in the code after the reads. Line numbers are from the working tree on 2026-10-18.

---

## 0. Honest verdict

**Business logic: yes, the flow is at a standard ERP level and in places above it.** Derived (never incremented) quantities, multi-MR `sources` with oldest-first allocation, docstatus lifecycle with amend, a real append-only stock ledger with reversal rows and idempotency, QC gate with a quarantine bin, return → debit note → replacement/re-order with full unwind, 3-way supplier invoice match, one GST engine in paise. This is the ERPNext model, done properly.

**Engineering: no, not yet.** Five things keep it below "robust, standard, scalable":

1. **There are no automated tests behind any of it.** The repo has one test file (`backend/__tests__/unit/gstEngine.test.js`, 13 GST cases). The edge-case tracker marks 79 rows "✅ Completed = built and automated tests pass", citing suites `e2e-mr-items`, `e2e-f4`, `e2e-po`, `grn-return` and others. Those files are not in the working tree, not in any commit on any branch (`git log --all --diff-filter=A`), and not ignored. They were throw-away scripts run against a live database. Every sophisticated derivation is one refactor away from silent regression.
2. **Two data-corruption paths exist** (S1 Inventory Audit posts a stale delta; S2 "rebuild balance" can wipe a legacy balance).
3. **Authorization is coarse.** Cancelling an approved MR, a sent PO or a live RFQ, sending or revising a PO, confirming a Material Issue, and cancelling a return as "kept" all need only the plain `*_update` permission. Any authenticated reader can inject a raw Mongo filter into list endpoints.
4. **Reservation is split-brained.** Every stock screen shows `availableQty = quantity` because the stored `reservedQty` writers are never called; the real Job Card allocation is derived elsewhere and enforced only at Material Issue.
5. **Structure.** 34,125 backend lines and 289 routes for inventory alone (62 % of all backend module code); three services over 1,000 lines each writing 4–7 collections; PO construction lives inside the RFQ service; dead state machines still exported; helpers copied 3–4×; two constants files; no event/outbox, so e-mail / WhatsApp / Job Card side effects are inline calls that are lost if the process dies after the DB write.

**Frontend: the foundation is right, the rollout stopped after the pilot.** The query layer, status registry, document kit and the MR document page match the written standard. Everything else (PO, RFQ, GRN, Issue, Adjustment, Return, Debit Note) is still the old pattern: giant form + info card + stepper + bottom buttons + "View Details" popup. Six status colour sources, Save throws the user back to the list, created documents open as a popup, no in-app unsaved-changes block, Debit Note has no sidebar entry.

Rough grading per step (logic / engineering):

| Step | Logic | Engineering | Main gap |
|---|---|---|---|
| Material Requisition | A- | C+ | self-approval allowed; cancel with `_update`; Job Card writes outside the transaction; 2,207-line service |
| RFQ / quotes / portal | A- | B- | PO built inside RFQ service; supplier links never expire; cancel leaves quotes `selected` |
| Purchase Order | A- | B+ | no `closed` status; RFQ→PO not re-checked against MR need |
| GRN / QC | A | B | attachments wiped on every PUT; gate entry not released on cancel |
| Stock ledger | A | A | moving-average not reposted on reversal (acceptable) |
| Reservation / free stock | B | D | stored `reservedQty` dead; screens show wrong "available" |
| Purchase Return / Debit Note | A | B | "kept" needs only `_update`; dispatch not one transaction |
| Material Issue | B+ | C+ | confirm with `_update`; UoM factor ignored; expired lots issued first |
| Adjustment / Transfer | B | C+ | UoM ignored; plain transfer out of Quarantine allowed |
| Inventory Audit | C | D | posts delta from snapshot, not absolute qty |
| Supplier Invoice | A- | B+ | fine |
| Frontend (all pages) | — | C | one of 12 doctypes on the standard; see §4 |
| Tests | — | F | one unit test |

---

## 1. Critical and High issues (deduplicated, all re-verified)

| ID | Sev | Where | What breaks | Fix |
|---|---|---|---|---|
| X1 | Critical (process) | repo | No reproducible test for any state transition, quantity rule, ledger posting or concurrency claim. Tracker "Completed" rows cannot be re-verified. | Jest + mongodb-memory-server integration suites committed to the repo: GRN post/cancel, QC split, issue/return/cancel, adjustment, kept/scrapped, DN cancel, MR→RFQ→PO quantities, concurrency. Wire `npm test`. Downgrade tracker rows until green. |
| S1 | Critical | `backend/modules/inventory/services/inventoryAudit.service.js:527` | Adjustment qty = `physical − system(at initialize)`. Any GRN/issue between count and post makes the posted delta wrong. ERPNext Stock Reconciliation posts an absolute quantity. | At generate/post re-read current qty and post `physical − currentQty`, or refuse when the row moved since the count started. |
| S2 | Critical | `stockLedger.service.js:453-481` `rebuildBalance` | Sets quantity = sum of ledger rows and ignores `hasOpening`. On a DB where `ledger-opening-balance.js` was never run (Atlas: still pending), one click wipes the legacy balance with no ledger trace. | Refuse rebuild when the row has no opening row. |
| X2 | High | `core/utils/queryBuilder.js:58-68`, `core/services/base.service.js:206-207`, MR `getAll`, PO list, GRN/stock lists | `?filter={"status":2}` lists soft-deleted documents; any field/operator query from any `*_read` user. `querySchema` exists in validators but `validateQuery` is only applied on reports routes. | Whitelist filter keys per list; reject `$`-prefixed keys; apply `validateQuery` on every list route. |
| X3 | High | `materialRequisition.routes.js:197`, `purchaseOrder.routes.js:101,141,161`, `vendorRFQ.routes.js`, `materialIssue.routes.js:83-99`, `purchaseReturn.routes.js:168-174` | Cancel approved MR / sent PO / live RFQ, send/revise PO, confirm or cancel an issued Material Issue, cancel a return as "kept" (rejected goods become usable stock and count as received) — all with `*_update`. ERPNext separates `submit`, `cancel`, `amend`. | Add `*_cancel`, `purchaseOrder_send`, `materialIssue_issue`; require `purchaseReturn_resolve` for `kept`. Seed + role assignment. |
| S3 | High | `inventoryStock.service.js:118-156, 413-470, 685-749` (writers with zero callers), `inventoryStock.model.js:219-227` | `reservedQty` is always 0; `availableQty` equals `quantity` on every stock list, dashboard and report while `stockReservation.service.js` says the stock belongs to another Job Card. Adjustments, transfers, scrap, job-work ignore the allocation. Job-work path throws "No reservation found". | One source: drop the stored counter (or feed it from the derived allocation); show derived free qty on every stock screen; apply `usableFor` on adjustment/transfer/job-work outflows. |
| S4 | High | `stockAdjustment.service.js:458-470` (no `uom`), `materialIssue.service.js:470-483` | "+2 Ream" on a Sheets row adds 2 sheets; kg issued as sheets. Ledger converts only when `uom` is passed; GRN passes it, these do not. | Pass `uom`/`conversionFactor` or refuse when line unit ≠ row unit. |
| S5 | High | `stockTransfer.service.js:53-69` | Only the destination bin type is checked. `purpose:'transfer'` from Quarantine into a warehouse bin moves rejected goods into usable stock; later dispatch finds nothing and records the return as sent (`purchaseReturnFlow.service.js:784-785` takes `min`). | Refuse transfers from quarantine/scrap bins except `release_from_quarantine` on a cancelled/kept return; make `moveOutOfQuarantine` throw on shortfall. |
| I1–I6 | High (UX) | see §4 | Dead 2,870-line MR form still routed for `/new`; Save → list on GRN/Issue/Adjustment; created PO opens as popup; no in-app unsaved block (`BrowserRouter`); six status sources; hand-maintained sidebar without Debit Note and with wrong-permission links. | §4 and §6 Phase 2. |

---

## 2. Medium issues

Procurement
- **P-04** `vendorRFQ.service.js:904-907` — Create PO from award calls `assertOrderableMr` only, never `assertWithinMr`. Job Card reduced, line substituted or stock arrived after RFQ send → PO over-orders. Call the per-MR check before `po.save`.
- **P-05** `purchaseOrder.model.js:304-318` — no `closed` status; a fully short-closed PO shows `received`. `docLifecycle.js` already references a `closed` that cannot exist.
- **P-06** PO numbers (`purchaseOrder.service.js:494`, generatePO `:1044`) and quote numbers are drawn inside the transaction → every abort/retry burns a number. MR/RFQ draw before the transaction (correct).
- **P-07** MR `approve :968-1006` and `cancel :1117-1147` write Job Card status outside the transaction with errors swallowed; an RFQ created in the cancel window is orphaned.
- **P-08** 225 lines of PO construction inside `vendorRFQ.service.js:889-1113` — two places know how to make a PO.
- **P-09** `materialRequisition.service.js` 2,207 lines: planning engine `getRfqPlans :1365-1485` (used by RFQ and PO services), ~430 lines of Job Card parsing, dead Sales-Order linking `:388-452`, dead `updateFulfillment :1195`, virtuals `isFullyFulfilled` still counting `poQty`.
- **P-10** `listReadyForRfq :1508-1533` runs the full plan on every open MR on every RFQ-list page load; `getReadyForRfq` paginates in memory.
- **P-11** MR has no self-approval rule (PO has `po_allow_self_approval`).
- **P-12** Supplier portal links never expire and are not revoked on RFQ cancel / PO generated.

Stock
- **S8** `grn.validator.js:138` `attachments: …default([])` — every GRN PUT without `attachments` wipes uploaded inspection reports.
- **S9** Period lock checks `postingDate` (`stockLedger.service.js:211`), ledger order and every report use `transactionDate = now` (`:301`); GRN never passes `date`. Lock and reports disagree.
- **S10** `materialIssue.service.js:433-441` — expired lots sort first (FEFO) and are issued without a block.
- **S12** `inventoryStock.model.js:201-210` — legacy full unique index includes soft-deleted rows; name-keyed items (films/packing) cannot be re-created after soft delete.
- **S13** Machine rejection (`materialIssue.service.js:590-615`) lands in Quarantine with no path to a Purchase Return / debit note.
- **S15** `grn.service.js:864-936` cancel of a posted GRN does not release the gate entry; amend copies `gateEntry`.
- **S16** Inventory Audit stores the whole stock snapshot in one document and re-saves it per count; no `__v` check.
- **S17** Return dispatch (`purchaseReturnFlow.service.js:745-770`) is not one transaction.

Cross-cutting
- Two constants files (`backend/config/constants.js` stale vs `core/config/constants.js`).
- `withTransaction` re-implemented in `materialIssue.service.js:40-51` and `purchaseReturnFlow.service.js:63-72`; `round/num/idOf/escapeRegex/EPS` copied in ≥4 files; `STATUS_LABELS` per service.
- Dead state machines exported: `purchaseReturn.service.js:150-430`, parts of `debitNote.service.js:49-119`.
- Unescaped `search` regex in 6 services (500 on `(`).
- Unbounded embedded arrays: PO `revisions[].snapshot`, RFQ/PO/Return `communicationLog`, `MaterialIssue.returns`, `GRN.inventoryTransactions`.
- Missing indexes: `PurchaseOrder.items.rateContract`, `MaterialRequisition.approvedAt`, `InventoryTransaction.location/postingDate/movementType`.
- `auditPlugin` does a `findOne` before every `updateOne` (doubles round-trips on every status write).
- No event/outbox; all side effects inline.
- `docs/inventory-module-reference.md` is partly stale (average-GST, "send sends nothing", "Purchase Return never touches stock" are all fixed in code).

Low items (P-13…P-21, S18…S22) are in the audit transcripts and are mostly dead code, naming and rounding details.

---

## 3. What ERPNext does that we do not (gap table)

Patterns extracted from Frappe v16.36 / ERPNext v16.37 source, ranked, with our status.

| # | ERPNext pattern | Ours |
|---|---|---|
| 1 | One docstatus guard (`document.py:1120-1159`); business status is a derived label | ✅ `docLifecycle.js`, but applied through 4–5 different mechanisms per doctype |
| 2 | Linked qty recomputed as SUM on submit and cancel (`status_updater.py:533-610`) | ✅ `recomputeMrPoQty`, `updateReceivedQty`, MR plan |
| 3 | Row-level FK on every downstream line | ✅ `mrItemId` / `sources` |
| 4 | Header status from percent fields via declarative table | 🟡 derived in code; PO lacks `closed` |
| 5 | Cancel refused while submitted docs link to it; delete refused for linked/submitted | ✅ mostly; gaps in RFQ cancel (quotes stay selected) |
| 6 | Amend = new draft `-1` after cancel, once | ✅ |
| 7 | Optimistic lock on `modified`; "modified after you opened it" | ✅ `__v` + 409 dialog; missing on quote edit, audit |
| 8 | Side effects only in `on_submit`/`on_cancel`, after validate | 🟡 mostly; Job Card writes outside txn |
| 9 | Append-only SLE with `is_cancelled` mirror rows; Bin summary (actual/ordered/reserved/projected) | ✅ ledger; ❌ Bin-style projected qty, reserved shown wrong |
| 10 | Over-receipt tolerance setting with bypass role | ✅ |
| 11 | "Create X from Y" mapper copying only pending rows, returning an unsaved draft | 🟡 server creates and saves drafts; UI then opens list popup |
| 12 | Downstream blocked when parent Closed/On Hold/Stopped | ✅ MR `closed` |
| 13 | Rejected qty to rejected warehouse; returns as negative copies with cap | ✅ quarantine bin; return flow |
| 14 | Quote validity date + daily expiry job | ✅ derived expiry (no job needed) |
| 15 | Field-level Version diffs + typed activity feed | ✅ `auditPlugin` + activity |
| 16 | One primary button by docstatus; Create ▾ / Status ▾ groups | ✅ MR Doc only |
| 17 | Single `get_indicator` for form and list | ✅ registry exists; 6 competing maps |
| 18 | Connections panel from static config | ✅ MR Doc only |
| 19 | UOM + conversion factor on every line; all ledger maths in stock UOM | 🟡 GRN yes; adjustment/issue no |
| 20 | Approval as configuration; no self-approval | 🟡 PO yes, MR no; approvals hard-coded |
| 21 | Posting date server-owned; freeze date; back-date role; repost job | 🟡 lock yes; reports use a different date; no repost |
| 22 | Typed errors naming the setting to change | ✅ good messages; `errorCode` wrong on ~20 RFQ 404s |
| 23 | One transaction per request; `after_commit` hooks for e-mail/jobs | ❌ no outbox; e-mails inline |
| 24 | Lists: URL filters, saved filters, bulk actions, group-by sidebar | 🟡 URL state yes; no saved filters / bulk |
| 25 | Per-doctype folder with schema, controller, client, list, dashboard, tests | ❌ by layer, no tests |

---

## 4. Frontend

Sidebar (`src/Admin/components/topbar/Navbar.jsx:422-530`) is a hand-written array, not generated from `routesRegistry.js`. Order: Dashboard, MR, Review, RFQ, PO, **Purchase Return**, GRN, Issue, Adjustment, Transactions, Reconcile, Gate Entry, Quarantine, Transfer, Supplier Invoice, Supplier Terms. Debit Note is missing. Purchase Return sits before the GRN that creates it; Gate Entry after Adjustment. The last seven items are gated on `inventoryStock_read` while their routes need other permissions, so some users see links that 403. Stock list lives under Manufacturing. Two dead sidebar copies exist (`InventoryNavbar.jsx`, `config/routes.js`).

Pattern coverage: only `MaterialRequisitionDoc.jsx` follows `docs/ui-standard.md`. All §8 rollout items are unticked. `docLifecycle.js:22-31` marks only `mr` as `docPage`; every other doctype's `viewUrlOf` still returns `?viewId=` (list popup). The shared kit (`shared/doc/*`) has one consumer per component.

Clicks from sidebar (ERPNext typical 4–5): approve MR 6; RFQ from MR 5+n; PO from awarded RFQ ≈10; GRN against PO ≈8; issue against MR 6. The excess comes from two habits: Save Draft navigates to the list (`GoodsReceiptNoteForm.jsx:699`, `MaterialIssueForm.jsx:539`, `StockAdjustmentForm.jsx:407`) and created documents open in the list popup (`VendorRFQForm.jsx:737`).

The four giant forms (MR 2,870 — now only routed for `/new`; PO 2,212; GRN 2,041; RFQ 1,897 = 9,020 lines) each re-implement mode detection, bottom buttons, item row editors, supplier fetching, status badges and post-save navigation. Status colours come from six files. `utils/poCalc.js` is a hand copy of the backend adapter (GST engine itself is generated and in sync). 42 bare `toLocaleString()`; `window.confirm` in GRN QC fail; PO Approve gated on `purchaseOrder_update` not `_approve`. `MaterialRequisitionForm.jsx:381-440` computes "available stock" client-side from a 1,000-row dump and sends it; `materialRequisition.validator.js:57` accepts it and `materialRequisition.service.js:1457` reads it.

Hygiene: ESLint on inventory + shared/doc + api: 44 problems (28 errors). `npm run test:mr-ui` fails (registry has 9 MR states, test expects 8). `src/core/*` is 8 empty directories. `install`, `npm`, `node-fetch`, `dotenv` are unused dependencies.

Genuinely good, keep: `api/query/*` (key factory, RELATED invalidation, write-through mutations, `__v` auto-attach, 409 dialog), `shared/doc/*` kit, `statusRegistry.js`, `format.js`, `routesRegistry.js`, lazy loading with chunk-retry, `ReasonDialog` discipline, theme tokens.

Target after rollout (estimate from the MR Doc yardstick of 768 lines for the most complex doctype): PO ≈750, RFQ ≈800, GRN ≈650, MR form 0 → 9,020 → ≈2,300 lines plus ≈1,000 lines of shared code (`LinkField`, `useDocForm`, `ListPage`).

---

## 5. What is genuinely good and must be kept

- `stockLedger.service.js`: single conditional pipeline update, `$expr` free-stock guard, in-pipeline moving average, idempotency with unique partial index, reversal rows, opening-row semantics, `reconcile`/`ledgerTotals`.
- `docLifecycle.js` + `docVersion.js`: `transitionDocstatus`, `docstatusFilter`, `createAmendment`, `__v` plumbing.
- `gstEngine.js` (paise, round-once, error-diffusion, generated copies with `--check`), `supplierTax.js`.
- `mrLinks.js` + `getRfqPlans`: multi-MR shares, `remainingSources`, derived need / in RFQ / on order / to RFQ / received.
- `recomputeMrPoQty`, `updateReceivedQty`, `refreshFulfillmentStatus` as re-summing status updaters.
- GRN: PO `grnLock`, open-GRN claim arithmetic, tolerance setting, quarantine bin, landed-cost valuation, cancel blocked when goods used.
- Purchase Return flow: one conditional decision claim, replacement allocation after-the-return oldest-first, exact `shortClosedQty` memory, full unwind on debit-note cancel (PO, MR, RFQ award).
- Material Issue: claim-then-take, per-lot FEFO, MR issuedQty re-summed.
- Vendor portal: hashed single-active tokens, revision-tied confirm, awarded-qty floor, rate limits.
- Supplier Invoice 3-way match recomputed on every save.
- Daily ledger integrity scheduler.

---

## 6. Proposed order of work (for confirmation, nothing started)

**Phase 0 — make it safe (before any refactor)**
1. Commit integration tests (jest + mongodb-memory-server): ledger post/reverse, GRN post/cancel/QC split, issue/return/cancel, adjustment post/cancel, return kept/scrapped, DN cancel unwind, MR→RFQ→PO quantity rules, two-user races. Wire `npm test`.
2. Fix S1 (audit absolute qty) and S2 (rebuild refuses without opening row).
3. Fix X2 (filter whitelist + `validateQuery` on list routes).
4. Fix X3 permissions: `*_cancel`, `purchaseOrder_send`, `materialIssue_issue`, `kept` → `purchaseReturn_resolve`; update seed and roles.

**Phase 1 — backend correctness and structure**
5. Reservation single source (S3); UoM on adjustment/issue (S4); transfer-from-quarantine guard (S5); attachments default (S8); expired lots (S10); gate entry release (S15); dates (S9).
6. PO `closed` status (P-05); RFQ→PO MR re-check (P-04); MR self-approval (P-11); link expiry (P-12); numbers before the transaction (P-06); Job Card writes inside the transaction (P-07).
7. Structure: move PO construction to `purchaseOrder.service.createFromAward`; extract `mrPlanning.service.js` and `mrFromJobCard.service.js`; delete dead code (legacy `purchaseReturn.service` machine, `updateFulfillment`, `linkSalesOrderMrs`, `backend/config/constants.js`, local `withTransaction` copies); one `shared/` for `round/num/idOf/escapeRegex/STATUS_LABELS`; outbox collection for e-mail / WhatsApp / Job Card status with a worker.
8. Indexes and unbounded arrays (revisions/log to child collections or `$slice`).

**Phase 2 — frontend rollout of the standard**
9. Sidebar generated from `routesRegistry` in flow order, gated by each route's permission; add Debit Note; move stock list under Inventory.
10. `docPage: true` for every doctype; `useDocForm` + `LinkField`; stay-on-document after Save/Submit/Post; `createBrowserRouter` + `useBlocker`.
11. Convert PO → GRN → RFQ → Issue → Adjustment → Return/DN to `DocPage`; delete the four giant forms; one status registry; `format.js` everywhere; `ReasonDialog` everywhere; lint clean and smoke tests green.

**Decisions needed**
- Phase order as above (tests and the two data-corruption fixes first)?
- New permission keys are acceptable (needs seed + role mapping on Atlas)?
- Reservation: drop the stored `reservedQty` counter and show derived free qty everywhere (recommended), or maintain the counter?
- Inventory Audit: switch to absolute-quantity reconciliation (ERPNext model)?
- Frontend rollout order: PO first or GRN first?

---

## 7. Phase 0 progress (2026-10-19)

Done on branch `inventory-fixes`, uncommitted:

| Item | What changed | Verified by |
|---|---|---|
| Tests | `jest.config.js`; `__tests__/helpers/{env,db,fixtures}.js` (in-memory MongoDB replica set, so transactions behave as on Atlas); suites `integration/stockLedger` (22), `integration/stockAdjustment` (9), `integration/inventoryAudit` (3), `integration/grn` (13), `unit/queryBuilder` (9) + existing `unit/gstEngine` (13). `npm test` = 69 tests, all green. | `npm test` |
| S1 | `inventoryAudit.service.generateAdjustments` posts `counted − quantity now` per row (absolute count); a row that moved during the count no longer gets a stale delta. | inventoryAudit suite |
| S2 | `stockLedger.rebuildBalance` refuses a row that has a balance from before the ledger and no opening row (would have wiped it). Rows the ledger itself created still rebuild. | stockLedger suite |
| X2 | `queryBuilder.sanitizeFilter` + `BaseService.getAll`: `?filter=` keeps only schema fields (never `status`), scalar values, lists, and comparison operators; `$where/$expr/$or` and unknown fields are dropped; `$regex` is escaped. A service can narrow further with `options.filterableFields`. | queryBuilder suite |
| X3 | New permissions `materialRequisition_cancel`, `purchaseOrder_send`, `purchaseOrder_cancel`, `vendorRFQ_cancel`, `materialIssue_issue`, `materialIssue_cancel` on the routes (MR cancel; PO send/resend/revise/reopen = send, cancel = cancel; RFQ cancel; issue confirm/return = issue, cancel = cancel); return cancel as "kept" needs `purchaseReturn_resolve`. Seed updated; `scripts/grant-new-inventory-permissions.js` (dry run by default, `--apply`) gives the new keys to roles holding the related right. Frontend buttons gated on the same keys (PO list/form, issue list/form, MR page, RFQ list, return "kept" option); PO short-close now gated on `purchaseOrder_approve` like the server. | route files; frontend lint unchanged |

**To run on Atlas after deploy:** `node seed_inventory_permissions.js`, then `node scripts/grant-new-inventory-permissions.js --apply`. Until then users will see fewer buttons (not 403s) because the UI checks the same keys.

## 8. Phase 0 completed and Phase 1 progress (2026-10-19, later)

Tests now: 12 suites, 111 tests (`npm test` in backend). New suites: `materialIssue` (11), `purchaseReturn` (10: kept / scrapped, debit note + settlement, dispute withdrawal unwind, replacement, switch to debit note), `procurement` (7: MR→PO cap and re-sum, RFQ→quotes→award→PO, split award, expired quote, RFQ cancel), `phase1Rules` (10), `stockReservation` (2), `stockAging` (2). Frontend smoke tests all green.

| Item | What changed | Verified by |
|---|---|---|
| S4 | Adjustment lines pass their unit to the ledger (a different unit without a factor is refused); an issue line in another unit than the lot is refused. | phase1Rules |
| S5 | A transfer out of a quarantine / scrap / at-vendor / in-transit bin is refused unless it is a release from quarantine; a release must start in the quarantine bin. | phase1Rules |
| S8 | GRN `attachments` has no default on update: an edit without the field keeps the uploaded files. | — (validator) |
| S10 | Expired lots are never picked for issue. | phase1Rules |
| S15 | Cancelling a posted GRN reopens its gate entry (inside the same transaction). | phase1Rules |
| P-05 | PO status `closed` (constants, model, labels, activity, vendor portal, frontend maps): nothing open and part of the order closed short. `settledStatus(po)` is the one rule, used by short close, scrapped cancel and debit note; the debit-note unwind reopens a closed PO. | phase1Rules, purchaseReturn |
| P-04 | Create PO from an award re-checks each MR line's share against the MR's need now (`assertWithinMr` with `excludeRfqId`); stock that arrived since the RFQ shrinks what may be ordered. | phase1Rules |
| P-11 | MR approve refuses the requester unless `mr_allow_self_approval` is on (same rule as POs). | phase1Rules |
| S3 (display) | `stockReservation.decorateRows`: stock list, item detail and grouped summary carry reserved / available derived from the open Job Card MRs, spread over lots in issue order; held bins show 0 available; rows carry `reservedFor`. The stored counter is no longer read by these screens. Outflow guards on adjustment / transfer were deliberately not added: damaged or scrapped goods are gone whoever they were reserved for (ERPNext does the same). | stockReservation |
| Stock aging (PDF) | `GET /inventory/reports/stock-aging` (buckets 0-30 / 31-60 / 61-90 / 91-180 / over 180 with lots, quantity, locked value; per-lot age from the last receipt; flags expired, re-test due, held, and re-test suggested above the `stock_aging_retest_days` setting). Page `/inventory/stock-aging` (sidebar "Stock Aging", permission `inventoryReport_read`). | stockAging |
| I8 | `npm run test:mr-ui` expectation updated (9 MR states). | smoke |
| Quarantine page | KPI cards were passed the wrong prop (`items`), so they never rendered; fixed. | lint |

Still open after this step: S13 (machine rejection → supplier return), S16 (audit document growth), the Job Card creation extraction from the MR service (no tests cover it yet, so it stays), and Phase 2 (frontend rollout).

## 9. Structure work (2026-10-19, later still)

Tests: 14 suites, 118 tests green (+ `outbox`, `supplierLinks`).

| Item | What changed |
|---|---|
| Dead code | `purchaseReturn.service.js` legacy state machine removed (598 → 206 lines; the flow service is the only one); `debitNote.service.legacyCreateFromPurchaseReturn` removed; MR service: Sales-Order linking (`linkSalesOrderMrs`, `waitingSalesOrderFilter`, `jobCardOfSob`) and dead `updateFulfillment` / `linkPurchaseOrder` / `linkMaterialIssue` removed with their call sites; MR model virtuals that counted ordered goods as fulfilment removed; `pendingQty` leftover in `AMEND_OMIT` removed. |
| One constants file | `backend/config/constants.js` now re-exports `core/config/constants.js` (its keys were a stale subset with equal values; 20 modules still import the old path). |
| Shared helpers | `modules/inventory/services/shared.js` (`EPS num round round2 paise idOf isSet escapeRegex`); 17 services import it instead of their own copies; the two local `withTransaction` copies use `core/utils/withTransaction`. |
| PO construction | `purchaseOrderService.createFromAward(...)` builds, prices, numbers and saves the PO of one supplier's award and re-sums its MRs; `vendorRFQ.service.generatePurchaseOrder` only decides awards, lines and substitutes. `deliveryDateFromLeadTimes` moved with it. |
| MR planning engine | `mrPlanning.service.js` (`matchMrLine`, `getRfqPlan(s)`, `getReadyForRfq`, `listReadyForRfq`, `APPROVED_OPEN`, `originOf`); the MR service keeps thin delegates (2,207 → 1,838 lines). |
| Outbox (P-07) | `core/models/outboxEvent.model.js` + `core/utils/outbox.js` (enqueue in the business transaction; worker with retry, backoff, stale-claim recovery; `server.js` starts it). Handlers in `modules/inventory/services/outboxHandlers.js`: `jobCard.mrApproved`, `jobCard.mrCancelled`, `po.cancellationEmail`. MR approve and cancel now run in one transaction (cancel also takes the MR's `rfqLock` first, so an RFQ raised at the same moment is seen or refused); PO cancellation e-mail is queued with the cancel. |
| P-06 | PO number (direct create) and quotation number are drawn before the transaction. |
| S9 | Ledger rows are dated like their document (`transactionDate` = posting date), so the period lock, reports and the running-balance order agree. |
| S12 | Stock row uniqueness only among live rows (`item_itemName_itemType_location_batchNumber_live_unique`); `scripts/migrate-stock-indexes.js` drops the old index on Atlas. |
| P-12 | Supplier links carry `expiresAt` (180 days); lookups ignore expired links; RFQ cancel revokes its links, Create PO revokes the awarded suppliers' links, PO cancel / complete revokes the PO link. |

**To run on Atlas after deploy (cumulative):** `node seed_inventory_permissions.js`; `node scripts/grant-new-inventory-permissions.js --apply`; `node scripts/migrate-stock-indexes.js`.

## 10. Phase 2 frontend, first chunk (2026-10-19)

| Item | What changed |
|---|---|
| Sidebar (I6) | `src/Admin/navigation/inventoryMenu.js`: the Inventory submenu is generated from the route registry in flow order (demand → buy → receive → store → use → control), each item gated by its route's permission. Debit Note and Stock Aging added; the stock list ("Stock") moved from Manufacturing into Inventory (its path stays for old links). |
| PO document page (I3) | `pages/PurchaseOrderDoc.jsx` on `/inventory/purchase-order/:id` (`docPage: true`): sticky head with one primary action by status (Submit for approval / Send to supplier / Amend), Edit as secondary while editable, Actions ▾ (Approve, Reject…, Supplier confirmed…, Revise…, Send again unchanged…, Close short…, Discard revision, Cancel…), Create ▾ GRN, ⋯ Download PDF; notice line per status; step bar; Details tab (read-only fields, one items grid with received / closed-short / line status / schedule, totals, terms, supplier communication panel), Connections tab (MR, RFQ, GRNs with "+ New GRN"); side panel meta; activity. Every action keeps the user on the document. The classic form still creates (`/new`) and edits lines (`/edit/:id`) and now returns to the document page after save; the list opens the page (no popup) and old `?viewId=` links redirect to it. |
| Unsaved changes (I4) | `main.jsx` uses a data router (`createBrowserRouter` with the app's routes as descendants); `DocPage` blocks in-app navigation while dirty with a "Discard changes?" dialog (query-string changes such as `?step=` are not blocked). |
| Stay on the record (I2) | GRN save / submit for QC / complete QC, Material Issue save / confirm / return, Stock Adjustment save / submit no longer throw the user back to the list: a new record opens its own edit page, an existing one stays. |
| Lint | New / touched files lint-clean apart from pre-existing unused variables; smoke tests and `vite build` pass. |

Not done yet in Phase 2: document pages for GRN, RFQ, Material Issue, Stock Adjustment, Purchase Return and Debit Note (the PO page is the template); the PO line editor inside the document page (so `/edit/:id` can go); one status registry everywhere (the old `STATUS_CONFIGS` / colour maps still drive the step bar and list badges); `format.js` everywhere; deleting the dead MR create form.

## 11. Aggressive end-to-end testing and the dynamic pass (2026-10-19, later)

Two HTTP batteries drive the real API (supertest, JWT, permissions on) against an in-memory replica set, and after
every step call `__tests__/helpers/invariants.js#expectConsistent(label)`: ledger reconcile has no mismatches,
every stock row's value = quantity × rate, no negative quantity, every PO line's receivedQty = posted GRN accepted +
sample + goods kept from a cancelled return, every MR line's poQty = live PO quantity − closed short.

| Suite | What it walks |
|---|---|
| `__tests__/e2e/procureToStock.http.test.js` (11) | Chain A: advance-purchase MR → submit → self-approval refused → approve → RFQ (duplicate refused, over-quote refused) → select quote → PO → submit → send → confirm → GRN 60 split 50/10 → post (double post refused, over-receipt refused) → debit note (PO closed short 10, urgent MR) → dispute, dispute cancelled → replacement, goods dispatched → GRN 2 → PO received → issue 30, return 5, cancel refused, second issue cancelled. Chain B: direct PO cap, GRN cancel refused while issued, allowed after return, amend `-1`, re-post; adjustment −4 posted and cancelled. Permissions: update-only user cannot cancel, `status:2` filter ignored, `$where` harmless, no token → 401. |
| `__tests__/e2e/edgeCases.http.test.js` (7) | Job Card MR: one main MR per Job Card (second refused 409); goods bought for it are reserved for it (stock row shows 40 reserved / 0 available with the MR named); a second Job Card's MR cannot issue them, the first can and ends fulfilled. Races: two GRNs for the last 10 at once → one 201, one 400; two issues for the last lot → one wins, row at 2. Supplier declines on the portal link → PO supplier_rejected, MR still counts it → reopen → revise (rate 80 → 85, same line id, subtotal 850, one revision) → second revision started, line edited to 8 (MR poQty 8), discarded (back to 10) → 6 received → revise refused → short close 5 refused, 4 accepted → Closed, MR shows 6 ordered / 4 to buy again. Physical count with a 40-unit receipt landing mid-count: adjustment is absolute (100 → 58, −42), row ends at 58. Quarantine: plain transfer out refused, return cancelled as kept moves the 8 to the bin and the PO counts 20 received, scrap 2 and cancel the scrap. Supplier invoice: bill for the 7 received approved, bill for 5 more goes on hold. Permissions: a clerk with create/update rights cannot post a GRN, confirm an issue or keep rejected goods (403 each) but may scrap them. |

**Defect found by the battery and fixed:** editing a direct PO (including a revision after sending) regenerated the
line ids and dropped the lines' received figures, because the validator stripped `_id` and the service replaced the
items array wholesale. GRNs fell back to the line index, but supplier invoices match PO lines by id only, so after a
revision earlier bills no longer counted in the three-way match. Fix: `poItemSchema` accepts `_id`;
`purchaseOrderService.carryLines` keeps the id, receivedQty and shortClosedQty of a line sent with its id (new lines
get new ids); in a revision a line with receipts cannot be removed, cut below what was received, or changed to another
item. The PO form already sends line ids (it spreads the server line).

**Dynamic pass (nothing typed twice):** `GET /admin/inventory/settings/enums` now also serves `varianceReasons`,
`adjustmentTypes`, `returnDecisions`, `issueReturnTargets`, `supplementaryReasons`; the GRN, stock adjustment,
purchase return, material issue and MR validators read those lists from `services/enums.js` instead of repeating them.
Frontend: the GRN form (challan variance, rejection reasons), quote entry and PO / RFQ forms (payment terms), PO form
(item types, transport modes), MR form (supplementary reason, urgency), stock adjustment form (type, reason), return view
(supplier's decision) and issue form (return destination) render `useInventoryEnums().options(...)`; no inventory form
lists a server vocabulary in JSX any more. `unit/enums.test.js` checks every list has unique, labelled values.

Tests: 17 suites, 139 tests green (`npx jest --forceExit`). Frontend: touched files lint-clean except pre-existing
unused variables; `vite build` passes.

Still open: document pages for GRN / RFQ / Issue / Adjustment / Return / Debit Note; status registry + `format.js`
everywhere; S13, S16; Job Card extraction from the MR service; the open-handle warning at the end of a Jest run
(the app keeps timers alive; `--forceExit` hides it).

## 12. Phase 2 frontend, second chunk: every inventory document on its own page (2026-10-19, later)

Every inventory doctype now has one URL per document on the ERPNext-style page (`DocPage` kit): sticky head with
the number, ONE status pill from `shared/doc/statusRegistry.js` (now covers mr, rfq, po, grn, issue, adjustment,
purchaseReturn incl. `disputed`, debitNote), one primary action by status, Actions ▾ / Create ▾ / ⋯, one notice
line, step bar, Details / Connections tabs, side panel, activity. Every action keeps the user on the document.

| Page (route) | Primary action by status | Still on the classic form |
|---|---|---|
| `GoodsReceiptNoteDoc` (`/inventory/grn/:id`) | draft → Submit for QC; pending_qc → Enter QC result (form); qc_passed → Post to stock; qc_failed → Complete GRN; posted → Cancel… (needs grn_update + grn_post); cancelled → Amend. Skip QC / Reset QC in Actions ▾. Connections: PO, gate entry, purchase return, stock transactions. | create (`/new?poId=`), draft lines, the QC grid |
| `MaterialIssueDoc` (`/inventory/material-issue/:id`) | draft → Issue; issued / partly returned → Record return… (`/return/:id`); Cancel… hidden once anything was returned or sent to job work; cancelled → Amend (`materialIssueService.amend` added). | create, draft edit, return entry |
| `StockAdjustmentDoc` (`/inventory/stock-adjustment/:id`) | draft → Submit (auto-approved below the limit); pending_approval → Approve / Reject… (`_approve`); approved → Post to stock (`_post`); posted → Cancel… (reason ≥ 5, ledger reversed); cancelled → Amend. List keeps its approve / reject / post row buttons for the approver's queue, with the registry pill. | create (`?stockId=`), draft edit |
| `VendorRFQDoc` (`/inventory/vendor-rfq/:id`) | draft → Send to suppliers…; open → Record quote… / Compare and select (Quotes tab = `QuoteComparisonTable` + awards + `RfqFallbackPanel`); closed → Create purchase order(s); Actions ▾ Remind, Change deadline…, Add supplier…, Re-award / release…, Cancel…. Connections: MRs, POs. | create, draft edit (`/compare/:id` and `/quotes/:id` still routed to the form, nothing links to them) |
| `PurchaseReturnDoc` (`/inventory/purchase-return/:id`) | ported from `PurchaseReturnView` (now a re-export): Send to supplier…, Record supplier's decision…, Resolve dispute…, Goods dispatched…, Remind, Switch to debit note…, Cancel… (kept needs `_resolve`), ⋯ Copy link / WhatsApp / Email again; Create ▾ RFQ for the urgent MR. Old `/view/:id` and `/edit/:id` redirect. | nothing (returns are opened by the GRN) |
| `DebitNoteDoc` (`/inventory/debit-note/:id`) | draft → Send; sent / accepted / partly settled → Record settlement… (amount ≤ pending); Supplier accepted / Supplier disputes…; disputed → Supplier agreed after all… (`debitNoteService.resolveDispute` added) / Cancel…. Settlement history section. | draft edit (`/edit/:id`) |

Shared: `routesRegistry.inventoryDocWithForm` (list, `/new`, `/create` redirect, `/edit/:id` form, `/:id` page);
`docLifecycle.DOC_TYPES` marks every doctype `docPage` (`formEdit` where the classic form edits drafts), so
`viewUrlOf` / `editUrlOf` and every `?viewId=` link in the module resolve to pages (old `?viewId=` URLs redirect
from each list). `ActivityFeed` / `ActivityTimeline` link entries through `viewUrlOf`. PO list status comes from
the registry (`indicatorForStatus`), the local colour map is gone.

Backend for the pages: `activity.service.js` builds the activity of GRN, Material Issue, Stock Adjustment and
Debit Note from their audit logs (`buildFromStatusLog`: created, one worded entry per status change, field
changes, last edited); `/inventory/activity/:docType/:id` accepts `grn | issue | adjustment | debitNote |
purchaseReturn` with each doctype's read permission (`__tests__/integration/activityFeed.test.js`). The enum
catalogue adds `debitNoteTypes`, `issueTypes`, `returnTypes`.

Gaps the page builders reported, closed the same day: a Material Issue return now stores where the goods went
(`returns[].returnTo`, asserted in the e2e chain) and `returnedBy` is populated; GRN detail populates
`receivedBy`, `receivingWarehouse` and `gateEntry` (number); purchase-return detail populates `decision.by`,
`sentToVendorBy`, `resolvedBy`, `closedBy`, `cancelledBy`, `supplierDispute.resolvedBy`; debit-note detail
populates `sentToVendorBy`, `cancelledBy`, `settlementHistory[].settledBy`. Still open: gate entries and
inventory audits have no document page (the GRN page links a gate entry to its form).

Checks: `vite build` passes; the new pages and touched files lint clean apart from pre-existing unused variables;
`npm run test:mr-ui` (registry counts incl. the new doctypes), `test:steps`, `test:nav`, `test:query`,
`test:quotes` pass. Backend: 18 suites, 141 tests.

## 13. Browser tests (Playwright) and what they found (2026-10-19, later)

`frontend/e2e` runs real Chromium against the real app and a backend on an in-memory replica set
(`backend/scripts/e2e-server.js`: Super Admin + an approver, a supplier, a store bin, opening stock through the
ledger, a Job Card seed, a reset between files; a control server on port 4105). `cd frontend && npm run test:e2e`
starts both servers itself. The signed-in page stores the admin token the way the app does; the supplier's browser
is a second, unsigned context. Every spec reads the figures back through the API and ends with the ledger
reconcile.

| Spec | Through the screens |
|---|---|
| `procure-to-stock` | PO page: Submit → Approved → Send (channel dialog) → To receive → Create ▾ GRN → GRN form (received 60, batch, bin) → Submit for QC → GRN page → Enter QC result → QC grid (10 rejected, reason) → Complete QC → Post → PO page "Partly received, 50 still to come" → Stock list 50 in store + 10 in quarantine → Quarantine page. |
| `backward` | PO above the limit: the requester's own Approve is refused by the server (toast); the approver rejects with a reason (second browser) → buyer re-submits → approver approves → buyer cancels (reason required) → Amend opens `-1` on the edit form with "Amended from". Return page: cancel as scrapped (kept / scrapped radio) → stock 50, PO closed short 10 → GRN page cancel → stock 0, PO open for 100 again. |
| `issue` | Job Card MR approved → MR page → stock reserved 40 of 60 → Material Issue form (job card picks its MR, person, 45 clamped to 40, issue 30) → issue page → Record return (5, reason) → "Partly returned", returns table with destination → stock 35, reserved 15 → no Cancel offered after a return. |
| `rfq` | RFQ page: Send (dialog) → Record quote modal (ref, validity, rate 11) → "All quotes in" → Quotes tab grid → Select supplier (reason) → "Supplier selected" → Create purchase order → PO page from the quote at ₹11, linked RFQ, MR plan 100 on order. |
| `supplier-portal` | The supplier's link opens without a login; declines with a reason → buyer's page "Supplier rejected" + reason → Send again unchanged → supplier confirms with date, name, reference → buyer's page "Confirmed by …", reference stored. |
| `adjustment` | Adjustment form (type, reason, add stock row, −3) → page: approved under the limit → Post → stock 17 → Cancel from the page → stock 20. |

**Found and fixed by these tests**

1. **Supplier pages were blocked by CORS.** The portal pages (`/vendor-po/:token`, quote and return links) are served by the backend and call its API from the public address (`PUBLIC_APP_URL`); that origin was not in the whitelist, so outside development mode every supplier confirm / decline / quote failed with "Not allowed by CORS". `config/cors.config.js` now whitelists `PUBLIC_APP_URL` and the server's own localhost; `edgeCases.http.test.js` checks the portal origin passes and a stranger's does not.
2. **A cancelled GRN kept the short-close of its scrapped return.** Scrapping rejected goods closes the PO line short; cancelling that GRN afterwards left the 10 closed short, so the PO could never receive its full quantity. The scrap now records what it closed per line, and the GRN cancel gives it back (`purchaseReturnFlow.reverseScrapShortClose`); tested on the backend and in the browser.
3. Smaller: the e2e frontend origin and the API path prefix in the harness; the Material Issue form clamps an over-entry to the requested quantity instead of refusing it (kept, asserted).

Backend: 18 suites, 143 tests. Browser: 8 specs pass (`npm run test:e2e`, about a minute).

Not covered in the browser yet: the MR, PO and RFQ create forms (documents are created through the API and the
pages are driven), debit note settlement, stock transfers, gate entry, audits, supplier invoices, the quote link
the supplier fills in, email / WhatsApp sending (not configured in tests).

## 14. Two decisions taken (2026-10-19, later)

| Decision | What changed |
|---|---|
| A partly received PO may be revised (ERPNext "Update Items") | `REVISABLE` includes `partially_received`. A revision is refused only while a goods receipt is in progress (unposted GRN) or a replacement is awaited. A line never goes below what was received or closed short (direct and quoted POs; `carryLines` and the quote branch). Sending the revision keeps the PO "Partly received" (its receipts stand) and asks the supplier again through `supplierResponse`; the supplier page treats "partly received + answer pending" as awaiting, confirm / decline keep the status and record the answer; "Send again unchanged" works for a declined revision of a partly received PO. Discarding a revision re-sums the received figures from the GRNs. The PO page offers Revise… on a partly received PO, its notice says a revision is out, and the edit form shows "6 received · min 6" under a line's quantity. Scenario in `edgeCases.http.test.js`: 6 received at 85 → revision to 90 → the supplier confirms revision 2 on its link → 4 received at 90 (each lot keeps its rate) → received; a cut below 6 is refused. |
| The Material Issue form refuses an over-entry | The typed value stays, "Only 40 Kg requested on this line" appears under the field, and Confirm is held until it is corrected (the server refused it anyway; the form now agrees). Browser spec `issue.spec.js` asserts it. |

## 15. Aggressive testing finished (2026-10-19, later)

**Totals:** backend `npx jest --forceExit` 20 suites, 197 passed, 4 skipped (each skip is a business decision below);
browser `npm run test:e2e` 15 specs pass; frontend smoke tests and `vite build` pass.

New backend batteries (HTTP, invariants after every step; `helpers/invariants.js` now also checks MRs served by
multi-MR PO lines with the service's own share rule):

- `e2e/moneyFlows.http.test.js` (31): split awards across suppliers, re-award / drop award / quote expiry and
  extension, one PO line serving two MRs (ordered, received, short-closed and debited shares), rate contracts / MOQ /
  pack size, debit note life (partial settlements, disputes, recovered charges), supplier bills in depth, 13 races,
  both supplier portals.
- `e2e/stockFlows.http.test.js` (25): gate entry → GRN in depth, transfers (putaway, split into an occupied bin with
  weighted rate, scrap, quarantine release, reservations moving with the goods), physical audit in depth, FEFO issue
  across lots and returns to stock / quarantine, outbox retries and replays, reservations between competing Job Card
  MRs, period lock and back-dating, 8 races.

New browser specs: `create-forms` (MR and PO create forms), `supplier-links` (quote link; return link → debit note
settled in two parts), `transfer`, `gate-entry`, `supplier-invoice`.

**Bugs found and fixed in this round**

| Where | What was wrong | Now |
|---|---|---|
| PO model / form | An unchosen "Authorized signatory" was sent as `""` and the save crashed casting it: a direct PO could not be saved from the form without a signatory. | `""` is "none" (model setter + form payload); regression test in `edgeCases`. |
| Units (MR and PO forms) | The MR form saved "Kgs" / "Pieces", stock rows and the backend use "Kg" / "Pcs", and the PO form's unit list had neither, so an MR line in "Kg" showed a blank unit on the PO form. | The catalogue serves `units`, `unitsByItemType`, `unitAliases` from `services/uom.js`; the MR and PO forms list those and keep the line's own unit (`useInventoryEnums().unitOptions`). The Job Work screens keep their old list (out of scope). |
| GRN form from a gate entry | About 1 run in 10 the challan quantities from the gate entry were lost (the PO lines loaded twice and the second load overwrote them). | A reload of the same PO keeps the challan quantity on its lines; 24 repeated runs pass. |
| `vendorRFQ.service` re-award | Re-awarding a cancelled PO's quantity left the cancelled supplier's quotation "selected". | Quotations left with no award are marked rejected. |
| `vendorRFQ.service` staff quote entry | Two people entering one supplier's quotation at once got a 500. | The second gets 409 "reload"; one quotation exists. |
| `grn.service` amend | The amendment of a GRN made from a gate entry did not take the entry, so a second GRN could use the same delivery. | The amendment takes the entry, refused if it was used, sent back or cancelled meanwhile. |
| `stockTransfer.service` | Rejected goods could be released from quarantine while their purchase return was still open, then counted as "sent back" while in usable stock. | A release is limited to what open, undispatched returns do not hold (checked at create and submit). |
| `stockReservation.service` | Expired lots counted as on hand: an MR covered only by expired ink showed need 0 and the issue then failed. | Expired lots are left out of reservations and planning; the stock list shows them as expired with 0 available. |
| `outboxHandlers` | A replayed approval event pulled a completed Job Card back; an approval processed after the MR was cancelled still marked it ready. | Only a pending / shortfall Job Card of a live MR is updated. |
| `inventoryAudit.service` | Two simultaneous "generate adjustments" gave one a 500. | Shared transaction helper: one adjustment, the other gets "already generated". |

**Needs a decision (tests written and skipped)**

1. A posted GRN can be cancelled while an approved or paid supplier bill covers it (billed > received). Refuse the cancel, or put the bill back on hold?
2. Scrapping stock reserved for a Job Card MR is allowed and silently shrinks the reservation. Refuse beyond free stock, as an issue does?
3. A material issue posts on today's date, so an issue dated before the period lock still posts (GRNs and transfers obey the lock). Post issues on their own date, or keep today on purpose?
4. When a Job Card's MR is cancelled the Job Card stays "stock available". Put it back to "pending"?

**Also observed, not changed:** the PO create form only lists MRs that belong to a Job Card (an advance-purchase MR is bought through an RFQ only); the inventory audit has no screen at all (API only) and cannot count an item the system never had; a draft audit can be initialized again; two audits on the same row generated before either posts would apply both differences.

## 16. Sidebar in three sections (2026-10-19, later)

Agreed with the user: the inventory sidebar is three sections in the order of the work (`src/Admin/navigation/inventoryMenu.js`, `inventorySections()`):

- **Inventory**: Dashboard, Material Requisition, Review, Vendor RFQ, Purchase Order (buying); Gate Entry, Goods Receipt (GRN), Quarantine, Purchase Return, Debit Note, Supplier Invoice, Supplier Terms (receiving and the supplier side).
- **Stores**: Material Issue, Stock Transfer, Stock Adjustment.
- **Stock**: Stock Balance, Stock Ledger, Stock Aging, Ledger Check.

Job Work Outward / Inward stay in Manufacturing. Pages renamed to match: "Stock" → Stock Balance, "Inventory Transactions" → Stock Ledger, "Stock Reconcile" → Ledger Check (it checks stock rows against the ledger; it is not a stock count). The route registry tags Stores and Stock pages with their section, so their breadcrumb says "Stores / …" or "Stock / …". Each link still shows only with its page's permission and an empty section is hidden. Browser smoke spec checks the three sections, their links and the Stores breadcrumb.

**Update (same day, after comparing with ERPNext's Buying and Stock sidebars):** the occasional pages moved into folders, the way ERPNext keeps returns, setup and tools out of its daily list. Inventory: Dashboard, Material Requisition, Review (kept, user's choice), Vendor RFQ, Purchase Order, Gate Entry, Goods Receipt (GRN), Supplier Invoice, then folder **Returns** (Purchase Return, Debit Note) and folder **Setup** (Supplier Terms). Stores unchanged. Stock: Stock Balance, Stock Ledger, Stock Aging, then folder **Tools** (Quarantine, Ledger Check). A folder opens by itself when one of its pages is open; pages inside a folder are indented under it (`Navitem.jsx` SubNavLink `level`). Why ERPNext shows none of these pages: a purchase return there is a Purchase Receipt with "Is Return", a debit note a Purchase Invoice with "Is Return (Debit Note)", rejected goods go to the receipt's "Rejected Warehouse", rate contracts are Blanket Orders and minimum order quantity sits on the Item. Ours are separate documents because the return carries the supplier's decision (replacement / debit note / dispute) and the gate entry is a step the factory has.
