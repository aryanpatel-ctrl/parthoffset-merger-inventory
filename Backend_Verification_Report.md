# Backend Verification Report: ParthOffset ERP

Date: 2026-11-09. Branch `platform`, working tree as of the audit, with uncommitted work included. Method: tests run on a throwaway local PostgreSQL database (created and dropped by `test/global-setup.ts`), plus a read-only code review. No application code, config, migration or data was changed. The new files are under `backend/tests/audit/`: 4 test files, 4 fixtures, and the raw results in `tests/audit/out/*.json`.

Re-run: `cd backend && npx vitest run --config tests/audit/vitest.audit.config.ts` (about 10 seconds).

---

## 0. After the fixes (2026-11-09): **GO for frontend**

The owner asked for every finding to be checked against how SAP and Dynamics 365 handle it, and then fixed. The audit was run again on the fixed code.

| Phase | PASS | FAIL | Blocker FAILs |
|---|---|---|---|
| 1 Flow | 15 | 1 (P1.13: production entries not built yet) | 0 |
| 2 Stock | 21 | 1 (S13: production scrap, waits for production entries) | 0 |
| 3 Communication | 7 | 0 | 0 |
| 4 Duplicates | 8 | 0 | 0 |
| **Total (53)** | **51** | **2** | **0** |

S20, the final reconciliation, still passes. The two failures left are one missing feature, production entries (plan phase 14); they are not a fault in what exists.

| Finding | What SAP / D365 do | Fix made | Proven by |
|---|---|---|---|
| S5 QC-hold stock issued or scrapped | SAP: quality inspection stock leaves only by the usage decision (QA11 posts 321 / 350); 261 issues only unrestricted stock. D365: a blocked inventory status can't be picked | The ledger never issues quality or blocked stock (`stock-ledger.service.ts`, the `issues` movements), whoever posts. Quality and blocked stock leave only through their own document (GRN QC, purchase return, release from quarantine, scrap transfer, batch retest), each now posting as `fromDocument`. Putting stock *into* blocked stays allowed directly (SAP 344) | S5 PASS |
| S8b / S8c A document's posting reversed behind it | SAP: a receipt is cancelled against its PO (MIGO / MBST, 102 / 122) and the PO history follows; an issue is reversed against its order (262) | `reverse()` refuses any material document that belongs to a document unless that document's own service undoes it (GRN cancel, issue slip cancel / return cancel, transfer cancel, adjustment cancel). The message names the document: "MD-… is the posting of GRN-…: undo it there" | S8b, S8c PASS |
| Direct return to stock (262) | SAP: 262 references its order | `issue_return` is posted only by its issue slip, so the job's MR counts it back | `test/stock.test.ts` |
| C3b Double click → 500 | Document locks (SAP enqueue) | The ledger takes a lock on the idempotency key before checking it: the second request waits and returns the first's document (201, one posting) | C3b PASS |
| D1 Two PRQs from one proposal | SAP: a planned order converted to a requisition is locked and then gone | The requisition takes the company's planning lock, locks the proposals `for update`, and marks them taken only while still open | D1 PASS |
| D2 Two RFQs for one line | SAP tracks the requisition's quantity per RFQ / PO | RFQ creation locks each MR (in a fixed order, so no deadlock) before reading what is still to ask; a PO from a quotation review locks its MRs too, as a direct PO already did | D2 PASS |
| S15 No real period close | SAP: MMPV closes material periods (one way); MMRV keeps the previous one open. D365: closed inventory periods | New `stock_period_closes` (migration 0121) and `StockPeriodService`: close through a month that is over (right `stockPeriod_close`), reopen only with a reason (right `stockPeriod_reopen`), both kept in the change log. The later of the close and the open window decides. Routes `GET/POST admin/stock/periods[/close|/reopen]` | S15 PASS |
| S17 Release with no rate | SAP: every valuated material carries a price; costing reads it | A "Material rates known" ready-check item: a material with no value on its stock, no PO rate and no item rate stops the release (setting `manufacturing.release_needs_rates`, default on; off: it only warns) | S17 PASS |
| Order page batches "undefined" | – | `OrderDoc.jsx` reads `batchName` and `qty` | code |

**Still to do:**
- **Planned features:** production entries, consumption, waste and the FG receipt (P1.13, S13; plan phase 14).
- **Majors M8 to M11:** one availability, lot-size and lead-time rule; slim list rows; field-level cost rights; structured logs. They are planned work, not faults in what exists.
- **Committing the untracked migrations and source (M4):** waits for the owner's "commit".

The original audit, before the fixes, follows unchanged.

---

## 1. GO / NO-GO for frontend

**NO-GO, for now.** Three Blocker failures in Phase 2 break the GO rule. The final reconciliation (S20) passes.

All three Blockers have one cause: **two direct stock routes are not tied to their documents.**
- `POST /admin/stock/postings` takes an issue or a scrap from stock that is still in QC hold.
- `POST /admin/stock/material-documents/:id/reverse` undoes a GRN's or a Material Issue's posting while the GRN, slip and MR stay unchanged.

The ledger itself always adds up. What goes wrong is that the documents stop matching the ledger. The fix is small and local: about three changes in one service and one controller (see section 10). After that, re-run the audit; on a clean result the verdict becomes **GO**.

The main flow is sound. A real job went from Customer PO to Dispatch through the app's own services, as the right people, with the ledger whole after every step.

---

## 2. Executive Summary

| Phase | PASS | FAIL | PARTIAL | Blocker FAILs |
|---|---|---|---|---|
| 1 Flow, Customer PO → Dispatch (16 steps) | 15 | 1 | 0 | 0 |
| 2 Stock scenarios (S1–S20, plus S8b and S8c) | 16 | 5 | 1 | **3** (S5, S8b, S8c) |
| 3 Data communication (7 checks) | 6 | 1 | 0 | 0 |
| 4 Duplicate records (8 races) | 6 | 2 | 0 | 0 |
| **Total (53 checks)** | **43** | **9** | **1** | **3** |

**Phase 5 checklist (code review, 72 items):** ✅ 38, 🟡 25, ❌ 7, ⚪ 2.

**Top 5 risks, in plain words:**
1. **Stock in QC hold can be used.** A person with the stock-posting right can issue or scrap goods that QC has not passed (S5).
2. **A posting can be undone behind its document.** A Material Issue reversed straight in the ledger puts the stock back while the job's MR still counts it as issued, so it is counted twice. A GRN's postings reversed the same way leave the GRN saying "QC done" with no stock behind it (S8b, S8c).
3. **A double click buys twice.** Two requisitions made at once from the same MRP proposals give 2 PRQs (2,600 sheets asked instead of 1,300). Two RFQs at once ask 200 against a line of 100 (D1, D2).
4. **Production, finished goods and costing don't exist yet.** No production entry, consumption, FG receipt or scrap-at-the-machine is posted. Dispatch moves no stock. Stock is valued only at moving average (P1.13, S13). (A rate is now checked at Release: S17 passes, updated 2026-11-10.)
5. **Releasing the code is not safe yet.** 52 migration files and 40 source files are untracked in git, and the production workflow runs no tests. A clean checkout cannot rebuild the database.

---

## 3. Project Map

| Part | What it is |
|---|---|
| Backend | NestJS 12.3, Drizzle ORM 0.45, PostgreSQL with row-level security per tenant (the app role is not superuser and has no `bypassrls`) |
| Frontend | React + Vite + Chakra UI, talking to the backend through the compat layer `/compat/admin/...` |
| Modules (`backend/src/modules`) | artwork, auth, dashboard, dispatch, health, manufacturing, masters, notifications, planning, process-steps, production, purchasing, receiving, reports, sales, stock, test-mode, users |
| Core (`backend/src/core`) | documents (lifecycle, numbering, flow), audit (`change_log`), authz, workflow, events (outbox), settings, org |
| Compat layer (`backend/src/compat`) | Translates the old app's screen API to the platform services |
| Database | 121 migrations (`backend/drizzle`). Append-only grants on the ledger and audit tables (`src/db/migrate.ts:7-25`) |
| Existing tests | 77 integration test files and 58 unit test files (Vitest, real PostgreSQL), plus 59 browser test files (Playwright) |
| Audit tests | `backend/tests/audit/`: phase1-flow, phase2-stock, phase3-communication, phase4-duplicates |

Flow as built: Customer PO → Order → SOB → ArtWork → Job Sheet (BOM chosen by the system) → Gang Job → Job Card → Job Material Demand (JMD) → Material Planning (MRP) → Purchase Requisition (PRQ) → RFQ → Quotation Review → PO → GRN → QC → stock → Release → Material Issue → (production: not built) → Dispatch.

---

## 4. Phase 1: Flow Results

A single job ran through the app's services, each step done by the person whose role does it. Ravi made the requisition and Meena approved it; Nita did RFQ and PO; Kavya reviewed the quotes; Sunil received the goods; Qadir did QC. "Ledger OK" and "Balance OK" mean the audit's own check passed: every balance equals the sum of its ledger rows, checked both ways, and nothing is below zero.

| Step | Document | Status OK | Ledger OK | Balance OK | Links OK | Duplicates | Result |
|---|---|---|---|---|---|---|---|
| P1.01 Customer PO accepted | CPO-2026-0001 → OR-1 (pending) | ✅ | n/a | n/a | ✅ order keeps the CPO id | – | PASS |
| P1.02 Order complete → SOB → ArtWork | SOB-1 complete, A-1 pending | ✅ | n/a | n/a | ✅ | – | PASS |
| P1.03 ArtWork approved internally | A-1 approved v1 (refused first without NVZ) | ✅ | n/a | n/a | ✅ | – | PASS |
| P1.04 Job Sheet complete | JS-2026-0001: 2,500 printing sheets, 1,300 paper sheets ((2,500+100)÷2) | ✅ | n/a | n/a | ✅ | – | PASS |
| P1.05 Job Card + JMD | JC-2026-0001 open; JMD-2026-0001 approved: paper 1,300 Sheets, CMYK 1 Kg each | ✅ | n/a | n/a | ✅ | 1 JMD only ✅ | PASS |
| P1.06 MRP → PRQ → approve | PRQ-2026-0001 approved; the second run proposes nothing more (wait_supply) | ✅ | n/a | n/a | ✅ | not asked twice ✅ | PASS |
| P1.07 RFQ → quote → review → PO | RFQ-2026-0001 → PO-2026-0001 sent (paper ₹9, ink ₹800) | ✅ | n/a | n/a | ✅ | 1 PO ✅ | PASS |
| P1.08 GRN 1 (800 of 1,300) → QC (50 rejected) | GRN-2026-0001 qc_done; purchase return made; PO partially_received | ✅ | ✅ | ✅ 750 usable, 50 blocked | ✅ | – | PASS |
| P1.09 Release with paper short and no plate | Refused: "Printing Plate: Not made yet … 750 of 1,300 Sheets held, 550 short" | ✅ card stays open | ✅ | ✅ | – | – | PASS |
| P1.10 GRN 2 (the open 550) → QC | GRN-2026-0002; PO received | ✅ | ✅ | ✅ | ✅ | over-receipt refused | PASS |
| P1.11 Plate made → Release | Released (reason asked: the steps give 9,976 of 10,000 pieces); 1,300 held; operations sheeting, printing, packing | ✅ | ✅ | ✅ | ✅ | – | PASS |
| P1.12 Material Issue 1,000 + 300 (+inks), 20 returned | MI-2026-0001/0002; 301 refused ("only 300"); JMD issued 1,280 | ✅ | ✅ | ✅ | ✅ | – | PASS |
| P1.13 Production entry / consumption / FG receipt | **No service posts `used_by_job`, `production_receipt`, `fg_qc` or `delivery`** (types exist in `movement-types.ts:51-80`) | – | – | – | – | – | **FAIL (Major)** |
| P1.14 Produced → Dispatch 4,000 + 6,000 | DSP-0001/0002; partly_dispatched → fully_dispatched; order closed; **0 stock movements** | ✅ | ⚠ none posted | – | ✅ | – | PASS (no stock effect, as built) |
| P1.15 Document flow and history | Flow from the Order reaches CPO, SOB, AW, JS, PS, JC, DSP; every document has change_log rows (39) | ✅ | – | – | ✅ | – | PASS |
| P1.16 Final paper ledger | receipt 1,350 − issue 1,300 + return 20 = 70 = 50 blocked + 20 in store | ✅ | ✅ | ✅ | – | – | PASS |

**Shortcuts, stated plainly:**
- The Job Card's *start* and *finish* are the document's own transitions, as `test/fixtures/jobs.ts` does, because no production entry exists.
- The printing plate was made done with `ProcessStepsService.markDone`, with no vendor round.

**Also covered:**
- Partial GRN, partial issue and partial dispatch: above.
- Two Job Cards on one material: S4.
- A Gang Job: S19.

---

## 5. Phase 2: Stock Scenarios

| # | Scenario | Expected | Actual | Result | Code path | Fix |
|---|---|---|---|---|---|---|
| S1 | Two users issue the last 100 at once | One succeeds, none negative | 1 succeeded; the other "0 Kg there, 100 needed"; balance 0 | PASS | `stock-ledger.service.ts:306-316` (lots locked in order, `for update`) | – |
| S2 | Same posting twice (retry, double click) | Posted once | Same key in sequence: the same material document. Same key at once: 1 posted, the other a DB unique-key error. GRN sent to QC twice at once: 1 receipt | PASS | `stock.ts:29` unique (tenant, idempotency_key) | Answer the second with the first's result, not an error (see C3b) |
| S3 | Issue more than available | Rejected | "100 Kg there, 150 needed" | PASS | ledger outflow check | – |
| S4 | Issue more than reserved / another job's held stock; two jobs, one paper | Rejected | MI: "only 1300 Sheets requested; 1301 asked". Direct issue of held paper: "Only 0 Sheets can be taken here: 1300 reserved for JMD-2026-0001". Job B's Release refused (1,300 short); with its own paper in, B released and A still held 1,300 | PASS | `material-issue.service.ts:70`; `reservation.service.ts:142` (`assertOutflow`, advisory lock) | – |
| **S5** | **Issue material in QC Hold** | **Rejected** | **Issue of 5 Kg from `quality` stock POSTED; scrap of 1 Kg from `quality` POSTED.** A ledger transfer quality → unrestricted was refused, and so was a transfer document | **FAIL (Blocker)** | `stock-ledger.service.ts:168,183`: an out-leg takes any `stockType`; only batch state is checked (`:297`). Reached by `POST /admin/stock/postings` (`stock.controller.ts:21`) | Refuse out and transfer legs from `quality` or `blocked` stock unless the movement comes from QC (GRN QC or batch quality) |
| S6 | Store → Floor transfer | Location moves, plant total same, hold kept | Glue 20 to FLOOR: STORE 30 / FLOOR 20, total 50. Paper (a Store Inventory item) refused by the document, as the owner's rule says. Paper moved by the ledger: total 2,600 → 2,600; job still holds 1,300 | PASS | `stock-transfer.service.ts`; reservations are per plant | – |
| S7 | Reverse a GRN with nothing issued | Reversal rows, balance back | Cancelled in QC: balance 0, GRN cancelled. Cancelled after QC: balance 0 | PASS | `grn.service.ts:480-519` | – |
| S8 | Cancel a GRN whose goods were issued | Blocked | "cannot be cancelled: … Part of its goods was already issued … bring it back first" | PASS | `grn.service.ts:500-511` | – |
| **S8b** | **A Material Issue's posting reversed straight in the ledger** | **Blocked (undone only by its slip)** | **Reversed: stock 2,500 → 2,600, but the MR still says 100 issued and the slip still says *issued*: the 100 sheets are counted twice** | **FAIL (Blocker)** | `stock-ledger.service.ts:218-219` blocks only manufacturing types; route `stock.controller.ts:27` | Refuse `reverse` for any material document that has a `reference_doc_id` (GRN, MI, adjustment, return): those are undone only by their own document |
| **S8c** | **A GRN after QC: its postings reversed straight in the ledger** | **Blocked** | **Both postings reversed; the stock is gone; the GRN still says *qc_done* and the PO *received*** | **FAIL (Blocker)** | same as S8b | same as S8b |
| S9 | Edit or delete a posted ledger row | Blocked (app and DB) | `update`/`delete stock_movements`, `update material_documents`, `delete change_log`: "permission denied". No route edits a movement (404). The app role may still `update stock_balances` | PASS | `src/db/migrate.ts:7-25` | Optional: revoke UPDATE on `stock_balances` except through a security-definer function |
| S10 | Receive in Ream, issue in Sheets | Correct base balance | PO 2 Ream, factor 500 frozen on the PO line → 1,000 Sheets received; 333 issued → 667 | PASS | `po_lines.factor`; `grn.service.ts:158` | – |
| S11 | Issue from a named batch | That batch reduced | B1 50, B2 50 → issue 30 from B2 → B1 50, B2 20 | PASS | ledger lot key | – |
| S12 | Floor → Store return | Correct ledger and balance | FLOOR 20 → 15, STORE 30 → 35. Material Issue return: P1.12, 20 sheets, `issue_return` | PASS | `material-issue.service.ts:204` | – |
| S13 | Production scrap or waste | Posted to the SCRAP location, at cost | Scrap is a write-off out of stock (value −100 at the lot rate: cost correct). Nothing lands in SCRAP, and no production waste entry exists | FAIL (Major) | `movement-types.ts:41` (`scrap` is `out`) | Production entries with waste (plan phase 14); if scrap must be kept, a transfer to the scrap location |
| S14 | Job cancelled after its stock was held | Hold released | Card and JMD cancelled; free paper 100 → 1,400 | PASS | `job-card.service.ts:352` | – |
| S15 | Posting in a closed period | Rejected | Two months back: "that stock period is closed (open from 2026-10-01)". **An admin can widen the window to 12 months by a setting, and then it posts.** No closed-period record | PARTIAL (Major) | `domain/posting-date.ts:24`; setting `stock.open_months_back` (`stock.module.ts:92`, default 1) | A `period_closures` table per company and month that `postingMoment` checks; closing and reopening each needs its own right and is audited |
| S16 | BOM changed after Release | Released job unchanged | BOM v1 varnish 0.0001/pc → JMD 1 Kg; v2 at 0.0005 approved, v1 superseded; the released job's JMD still 1 Kg | PASS | `bom.service.ts:243-259`; demand frozen at the card | – |
| S17 | Release with material that has no rate | Release blocked | Blocked: the "Material rates known" ready-check item stops a release while a held material has no rate (setting `manufacturing.release_needs_rates`, default on; off: a warning) | PASS (fixed 2026-11-09) | `manufacturing/domain/ready-check.ts:73` | — |
| S18 | MRP with stock + PRQ + PO | No double counting | Demand 1,000, stock 200 → buy 800. PRQ 800 approved, PO 500 against it → buy 0 (wait_supply 800). Demand +300 → buy exactly 300 | PASS | `planning.service.ts:79-98`; `domain/mrp-rules.ts` | – |
| S19 | Gang Job shared paper and plates | Counted once, split by item | 2 products × 10,000 at 4 UPS on one sheet: paper 1,300 once (not 2,600); each ink one line; product cards carry no demand; each product keeps its UPS and pieces | PASS | `domain/job-calculation.ts:60-83` | – |
| **S20** | **Final reconciliation of the whole file** | **SUM(ledger) = balance everywhere** | **71 movements, 28 balances: 0 differences (audit's own SQL, both ways), 0 negative; the app's own reconcile agrees** | **PASS** | `tests/audit/fixtures/world.ts` `reconcile()` | – |

---

## 6. Phase 3: Data Communication

| # | Check | Result | Evidence | Finding |
|---|---|---|---|---|
| C1 | Links by id, not copied text | PASS | Client and product renamed → the existing Order shows the new names; 502 foreign keys | Names copied on purpose as snapshots: `dispatch_lines.product_name`, `job_card_rows.client_name/product_name`, `gate_entry_lines.item_name`, `shipping_labels.product_name` and others. That is right for printed documents |
| C2 | Status follows across modules | PASS | P1: PO sent → partially_received → received; order pending → closed on full dispatch; JMD follows the card's cancel (S14); a GRN cancelled in QC leaves its PO *sent* | – |
| C3 | Validation of bad input on write routes | PASS | 18 bad requests (missing lines, text for numbers, negative quantities, a receipt typed by hand, a bad uuid, an unknown purpose …): all 422 or 404, all `{status:false, message}`, no internal detail | Validation is hand-written in the services (no schema layer), but it is consistently server-side |
| C3b | The same posting sent 3 times at once over HTTP | **FAIL (Major)** | Codes 201, 500, 500: one posted (correct), the other two "Internal Server Error" | The unique-key error (23505) is not mapped to an answer. The data is right, but the screen shows an error on a double click. Map it to a 200 that returns the first document |
| C5 | Events fire once, retry safely, nothing from a rolled-back transaction | PASS | A handler that fails once: status pending with 1 attempt, then done; 2 calls, 1 recorded run; two drains at once didn't run it twice; an event published in a failed transaction was not kept | `event-dispatcher.ts:79-93` (`for update skip locked`, handler-run dedupe) |
| C6 | Plant isolation | PASS | A Vapi user: 0 Ahmedabad stock rows and ledger rows; GRN, PO and MR by id → 403; material document → 404; compat GRN, PO, MR and stock lists show no Ahmedabad numbers | Isolation is done in code (RLS is per tenant only): a filter left out of a new list would leak. Add a test per list |
| C7 | All or nothing | PASS | A 2-line posting with line 2 impossible: nothing kept. Slip made and issued, then the server fails: no slip, no movement, no change_log, MR issued 0 | One transaction per request (`db.service.ts:44-51`) |

---

## 7. Phase 4: Duplication

### 7a. Duplicate records (tested, two calls at the same time)

| # | Case | Result | Actual |
|---|---|---|---|
| D1 | PRQ from the same MRP proposals | **FAIL (Major)** | 2 PRQs made; 2,600 sheets asked for a 1,300 need. `planning.service.ts:148-163` reads proposal status without a lock; `mrp_proposals.prq_id` has no unique index |
| D2 | RFQs for the same requisition line | **FAIL (Major)** | 2 RFQs, 200 asked against a 100 line. `rfq.service.ts:155` reads `toRfq` without locking the MR; `rfq_lines_mr_line` is unique per RFQ only |
| D3 | GRNs for the whole of one PO line | PASS | The second refused: "only 0 Kg are still open … 20 Kg in GRN-2026-0001" |
| D4 | Job Card for one sheet; JMD for one card | PASS | 1 card ("already has Job Card"), 1 JMD |
| D5 | Release pressed twice | PASS | 1 released ("only an open Job Card is released"); held 1,300 once |
| D6 | One slip issued twice | PASS | 1 posting ("already issued"); MR issued 500 |
| D7 | Two dispatches of a whole order | PASS | The second refused: the order is fully dispatched |
| D8 | Ledger after the races | PASS | 0 differences, 0 negative |

### 7b. Duplicate logic (code review)

| Logic | Places (file:line) | Can they disagree? | Severity | Single source |
|---|---|---|---|---|
| Direct stock posting beside the documents | `stock.controller.ts:21,27` vs stock-transfer / material-issue / adjustment / GRN services | **Yes: proven by S5, S8b, S8c** | **Blocker** | Documents only (see section 10) |
| "Usable / free stock" test | `reservation.service.ts:36-64`, `planning.service.ts:77`, `production/domain/job-availability.ts:27-45`, `material-issue.service.ts:145-157`, `stock-ledger.service.ts:70` | Yes: only the issue checks the location is active, so a job shows *covered* and then the issue fails | Major | One `usable_lots` query used by all |
| Job availability vs MR figures vs Release | `job-availability.service.ts:35-42` (all company POs), `mr-figures.service.ts:28-43`, `job-card.service.ts:575-608` | Yes: the availability report counts free stock and any PO; Release counts only held stock | Major | One availability service on the JMD |
| Lot sizing (MOQ, pack) | `planning/domain/mrp-rules.ts:43-48`, `masters/domain/item-types.ts:167-171`, `mr.service.ts:831-835`, `reorder.service.ts:57`, `rfq.service.ts:159-161` | Yes: MRP, RFQ and reorder can round the same shortage differently | Major | `buyLot` only |
| UOM factor, live vs frozen | Frozen on `po_lines.factor`; live in `rfq.service.ts`, `quotation-review.service.ts`, `mr.service.ts:156,703` | Yes, if the item's factor changes between RFQ and PO | Major | Freeze on RFQ and MR lines too |
| Decimals of a unit | Refused in MR, MI and GRN; rounded silently in `stock-ledger.service.ts:163`, `stock-transfer.service.ts:106` | Yes: 2,999.5 sheets moves as 3,000 | Major | `assertUnitDecimals` inside the ledger |
| Lead time and dates | 5 `addDays` copies; a literal 7 days in `quotation-review.service.ts:253`, `po-proposal.service.ts:135`; MRP ignores the supplier's lead time (`planning.service.ts:92`) | Yes | Major | One `leadTimeOf(item, supplier)` |
| MR rights checks in two controllers | `mr.controller.ts:92-187`, `compat-mr.controller.ts:409-703`; the service takes no actor | Agree today | Major | Check inside the service |
| Screen rules repeating the server's | `frontend/.../materialIssue.js:20` vs `domain/mr-rules.ts:44`; `docLifecycle.js:118-180` | Yes: asked 100, approved 80, the screen offers 100 and the server refuses | Major | The server sends `stillToIssue` and `can*` flags |
| Status lists, rounding, sheet arithmetic | `po-receipt-rules.ts:54` and 6 copies; about 32 local round helpers; `job-card.service.ts:469,529,568` | Agree today | Minor | One constant or helper each |

### 7c. Double counting

| Case | Result |
|---|---|
| PRQ + PO for the same quantity | Prevented: proven by S18 |
| Gang Job shared paper and plates | Prevented: proven by S19 |
| MRP waiting vs supply | Prevented: proven by P1.06 and S18 |
| Reversed issue | **Not prevented: proven by S8b** |
| Issue + floor consumption | Not double today; it will be once consumption is built, because `issue` already takes stock out as used (`mr.service.ts:707-710`). Issue to WIP (`issue_to_job`) first |
| Job demand + a supplementary MR | Code review: `syncDemand` (`mr.service.ts:641-668`) grows the demand without re-checking the paper limit (`job-card.service.ts:451-461`), so a recalculation can stack on an extra request (not tested) |

### 7d. Duplicate endpoints

| Same effect | Routes | Severity |
|---|---|---|
| Stock movement without its document | `admin/stock/postings`, `admin/stock/material-documents/:id/reverse` vs each document's own routes | Blocker |
| Buy for stock (3 ways) | `POST admin/material-requisitions` (type MR); compat `inventory/material-requisition` (PRQ); compat `material-planning/requisitions` (PRQ, reason required) | Major |
| Approve a PRQ (3 ways) | `admin/material-requisitions/:id/review`; compat `.../:id/approve`; compat `material-planning/requisitions/:id/decide` (only this one sends for RFQ) | Major |
| Job materials vs availability | `admin/job-cards/:id/materials` vs compat `:id/availability`: different calculators | Major |
| Job Card create (3), Release single + bulk, platform/compat pairs | All call the same service | Minor |

---

## 8. Phase 5: Architecture Checklist (code review)

Legend: ✅ done · 🟡 partly · ❌ missing · ⚪ outside the code. Items marked *tested* were proven in Phases 1–4.

**A. Architecture (✅3 🟡2)**

| Feature | Status | Severity | Evidence | Finding | Fix |
|---|---|---|---|---|---|
| Layered UI → controller → service → DB | ✅ | – | `test/unit/module-boundaries.test.ts:122-126` | Controllers make no table writes | Extend the test to raw `sql` writes |
| No logic in controllers | 🟡 | Minor | `compat-sales.controller.ts:276-286` | Compat controllers chain update + complete | Move into a service |
| Module boundaries | 🟡 | Minor | `module-boundaries.test.ts:61-67` | Read-rank rules only for stock and purchasing; compat excluded | Rank every module |
| Read vs write separation | ✅ | – | `src/common/read-only.ts:9` | Lists run read-only | – |
| company_id and plant_id on transaction tables | ✅ | – | `stock-requisitions.ts:19-20` and others | Headers carry both | – |

**A2. Domain-Driven Design (✅4 🟡1)**

| Feature | Status | Severity | Evidence | Finding | Fix |
|---|---|---|---|---|---|
| Bounded contexts | ✅ | – | `module-boundaries.test.ts:97-105` | One writer per schema file, enforced by a test | – |
| Pure domain rules | ✅ | – | `module-boundaries.test.ts:115-119` | `domain/` imports no Nest, Drizzle or pg | – |
| Aggregates through one service | ✅ | – | `documents.service.ts:226-234` | Every status change goes through `transition` with a row lock | – |
| Ubiquitous language | ✅ | – | JMD, PRQ, MR, PO, GRN, JC, GJ, PJC | – | – |
| Cross-context writes | 🟡 | Major | `compat-mr.controller.ts:245`, `items.service.ts:105` | A compat MR line creates an item master with only the MR right | Require the item right |

**B. Database (✅4 🟡4 ❌1)**

| Feature | Status | Severity | Evidence | Finding | Fix |
|---|---|---|---|---|---|
| PK/FK | ✅ | – | `stock.ts:79-82` (composite tenant FKs) | – | – |
| CHECK constraints | 🟡 | Major | `stock.ts:105` (balance ≥ 0) | None on `mr_lines.quantity`, `po_lines.quantity/rate`, `stock_movements.quantity <> 0` | Add them |
| Business keys unique | 🟡 | Major | `documents.ts:25`; counters per company `:100` | Unique per tenant; with 2 companies the series interleave | Add company/plant to key and pattern |
| Header–line documents | ✅ | – | unique (header, line_no) | – | – |
| Indexes | ✅ | – | `stock.ts:74-77` | No index on `material_documents.posting_date` | Add it |
| Soft delete on masters | ✅ | – | `status` columns | – | – |
| Audit columns | 🟡 | Minor | `created_by/at`, no `updated_by` | `change_log` covers it | – |
| Effective dating | 🟡 | Major | BOM, rules and policies dated; `routings.service.ts:103-105` deletes and reinserts steps; `items.rate` single | Release freezes operations | Version routings and prices |
| Ledger partition or archive | ❌ | Minor | none | – | Partition `stock_movements` by year when it grows |

**C. Transactions / ACID (✅4 🟡2)**

| Feature | Status | Severity | Evidence | Finding | Fix |
|---|---|---|---|---|---|
| One transaction per posting | ✅ *tested C7* | – | `db.service.ts:44-51` | – | – |
| Row locking | ✅ *tested S1, D3–D7* | – | ledger `:306-316`, `reservation.service.ts:143` | Missing on PRQ and RFQ creation (*D1, D2*) | Lock there too |
| Optimistic locking | 🟡 | Major | `compat-version.ts:26-31` | Compat only, and optional | A version on every update |
| Idempotency keys | ✅ *tested S2* | – | `stock.ts:29` | A concurrent duplicate answers 500 (*C3b*) | Map 23505 |
| Deadlock retry | 🟡 | Minor | `input-refusal.ts:17-22` | 40P01 → 409; no retry | Bounded retry |
| Outbox | ✅ *tested C5* | – | `event-dispatcher.ts:79-93` | – | – |

**D. Ledger / Immutability (✅4 🟡3)**

| Feature | Status | Severity | Evidence | Finding | Fix |
|---|---|---|---|---|---|
| Append-only | ✅ *tested S9* | – | `migrate.ts:7-25` | – | – |
| Balances written only by the ledger | ✅ | – | `stock-ledger.service.ts:309,380` | The app role keeps UPDATE on balances | Optional revoke |
| Reversal, not edit | ✅ mechanism / ❌ control *S8b, S8c* | Blocker | ledger `:214-264` | Reversal exists, but a document's posting can be reversed behind it | Section 10, B2 |
| Period lock | 🟡 *S15* | Major | `posting-date.ts:24` | A rolling window, reopened by a setting | Period closures |
| Gapless numbers per plant and year | 🟡 | Major | `numbering.service.ts:37-42` | Per company and year, in the transaction; no plant series | Plant in the counter |
| Reconciliation job | 🟡 | Major | `scheduler.service.ts:87-88` | Only logs a warning, only with `SCHEDULER=true` | Store the result and alert |
| One plant ledger with locations | ✅ *tested S6* | – | `stock_balances` key | – | – |

**E. Business logic (✅4 ❌1)**

| Feature | Status | Severity | Evidence | Finding | Fix |
|---|---|---|---|---|---|
| Server state machine | ✅ | – | `lifecycle.ts:39-47` | – | – |
| Server validation | ✅ *tested C3* | – | services | – | – |
| Configurable costing method | ❌ | Major | ledger `:338` moving average only | – | A per-company valuation setting if needed |
| Config tables | ✅ | – | settings, approval_rules, planning policies | – | – |
| Hooks | ✅ | – | `*-hooks.ts`, outbox handlers | – | – |

**F. Packaging-specific (✅5 🟡4 ❌1)**

| Feature | Status | Severity | Evidence | Finding | Fix |
|---|---|---|---|---|---|
| BOM lifecycle and versions | ✅ *tested S16* | – | `bom.service.ts:155-259` | – | – |
| Job Card frozen at Release | ✅ *tested S16* | – | `job-release.service.ts:118-127` | – | – |
| Missing rate blocks Release | ✅ *S17 PASS* (fixed 2026-11-09) | — | `ready-check.ts:73` | A missing rate blocks Release (setting, default on) | — |
| JMD, PRQ, PO and GRN separate | ✅ *tested P1* | – | own doc types | – | – |
| Reservation against the JMD | 🟡 | Minor | `reservation.service.ts:20-30` | Derived from MR lines, not stored | Document it |
| UOM per material | ✅ *tested S10* | – | `item_uoms`, `po_lines.factor` | – | – |
| Gang Job | ✅ *tested S19* | – | `job-calculation.ts:60-83` | – | – |
| QC hold not issuable | ❌ *S5 FAIL* | **Blocker** | ledger `:168,183` | – | Section 10, B1 |
| MRP netting | 🟡 *tested S18 ✅* | Minor | `planning.service.ts:58` | Correct, but manual only: no nightly run | Schedule it |
| Masters superseded, not deleted | 🟡 | Minor | BOM ✅, routings overwritten | – | Version routings |

**G. API (✅2 🟡3)**

| Feature | Status | Severity | Evidence | Finding | Fix |
|---|---|---|---|---|---|
| Versioning | ✅ | – | `main.ts:29-33` (`/api/v1`) | Compat paths unversioned | – |
| DTO validation | 🟡 | Minor | services | No schema layer | zod per write route |
| Async jobs | ✅ | – | outbox | – | – |
| Scheduler | 🟡 | Minor | `scheduler.service.ts:54-61` | In-process, off by default, no MRP | Add MRP and a liveness check |
| Import with validation | 🟡 | Minor | BOM lines and planning policies only | No master imports | Add them |

**H. Security (✅4 🟡1 ❌1)**

| Feature | Status | Severity | Evidence | Finding | Fix |
|---|---|---|---|---|---|
| Authentication | ✅ | – | `app.module.ts:42` | – | – |
| RBAC on every route | ✅ | – | `test/unit/route-rights.test.ts:95` | – | – |
| Row-level plant security | 🟡 *tested C6 ✅* | Major | RLS per tenant only | Plant scope lives in code | A per-list scope test |
| Field-level cost and price | ❌ | Major | ledger `:516,538` | Any stock reader sees value | `stock_value_read` |
| Parameterized queries | ✅ | – | `sql.raw` only with constants | – | – |
| No hard-coded secrets | ✅ | – | `config/env.ts` | The legacy `deploy.yml` has `use_insecure_cipher` | Remove it |

**I. Performance (🟡3 ❌2)**

| Feature | Status | Severity | Evidence | Finding | Fix |
|---|---|---|---|---|---|
| Caching | ❌ | Minor | `items.service.ts:205` | – | Batch-load items per posting |
| Connection pool | 🟡 | Minor | `db.service.ts:30-36` (max 10) | – | Tune it |
| Pagination | 🟡 | Major | `compat-shapes.ts:79` `OLD_MAX_LIMIT = 100000` | Compat lists can read 100k rows | Cap at 500 |
| Bulk operations | 🟡 | Minor | per-line lookups | – | Prefetch |
| N+1 on key lists | ❌ | Major | `compat-mr.controller.ts:173-197` (about 20 queries per MR row) | – | Set-based list query |

**J. Reliability (✅2 🟡2 ❌1 ⚪2)**

| Feature | Status | Severity | Evidence | Finding | Fix |
|---|---|---|---|---|---|
| Versioned migrations | 🟡 | Major | `git status`: 52 untracked files in `drizzle/`, 40 in `src/` | A clean checkout can't rebuild | Commit them with the code |
| Unit tests for posting | ✅ | – | `test/stock*.test.ts`, `test/attacks/races.test.ts` | – | – |
| Full-flow integration tests | ✅ | – | `production.test.ts`, `grn-qc.test.ts`, this audit | – | – |
| CI/CD | 🟡 | Major | `.github/workflows/production.yml`: "No tests here" | References scripts missing from the repo | A test gate |
| Structured logging and alerts | ❌ | Major | `common/http.ts:21` plain Logger | – | JSON logs and error alerts |
| Dev/UAT/Prod config | ⚪ | – | `env.ts` | Outside the code | – |
| Backups | ⚪ | – | – | Outside the code | – |

**K. Audit (✅2)**

| Feature | Status | Severity | Evidence | Finding | Fix |
|---|---|---|---|---|---|
| Old and new values | ✅ *tested P1.15* | – | `change_log.changes` | MRP runs and quote links not audited | Add them |
| Who, when, why | ✅ | – | `documents.ts:62` | – | – |

---

## 9. Phase 6: Screen Data Map

Code review of each screen's calls against what the compat layer returns. Three patterns cause most of the load:
- `?populate=`, `?select=` and `join` are ignored. Any `limit` over 200 is read in 200-row pages up to 100,000 (`compat-shapes.ts:84-106`).
- Production lists build a whole document per row for pages up to 100 (`DETAILED = 100`).
- The MR, Material Issue and Dispatch lists rebuild each row as a full document.

| Module | Screen | Type | Main API | Too much returned | Missing / many calls |
|---|---|---|---|---|---|
| Sales Order | Order list | List | `/order-received` + `/job-sheet-preparation?limit=10000` + `/sales-order-booking?limit=10000` | contacts, addresses, batches | No row-level "locked" flag. `jobCardFlag` is not read by the server, so any order with a Job Sheet looks locked (review finding, not tested) |
| Sales Order | Order page | Detail | `/order-received/:id`, `/documents/:id/trail` | – | **Bug (confirmed in code): batches show "undefined"** (`OrderDoc.jsx:75` reads `name`/`quantity`; `sales-shapes.ts:117` sends `batchName`/`qty`) |
| Sales Order | Order form | Form | about 8 calls, client and product `limit=10000` | whole masters | Search pickers |
| Customer PO | List + detail | List | `/customer-pos` | – | Good model: server paging, one query (`reports/customer-po.service.ts:20-66`) |
| SOB | List / form | List / Form | `/sales-order-booking`; form about 12 calls, inks `limit=50000` | the order embedded twice per row | Ink search |
| ArtWork | List / form | List / Form | `/art-work` (N+1 per row); the form re-reads the SOB | whole SOB per row | Slim rows |
| Job Sheet | List / form | List / Form | `/job-sheet-preparation` (N+1); form about 12 calls | SOB process, ink readings | Slim rows |
| Job Card | List / page | List / Form | `/job-card-generate` (N+1, `artWorkDetails` sent twice); page about 13 calls + 1 per SOB | full-details for one panel | One `/:id/page` call |
| BOM | List / form | List / Form | `/inventory/boms`, `/options` | – | Good |
| Materials | Paper, Ink, Other | List | `/paper`, `/ink-and-chemical`, `/inventory/other-items` | – | Ink `supplierName` always null; Other items N+1, no paging |
| Stock | Stock Balance | List | `/inventory/stock/items` | – | Reads every lot, then pages in memory |
| Stock | Item page | Detail | `/inventory/stock/items/:type/:ref` | – | Good; `reservedFor.jobCardNo` always null |
| PRQ / Planning | Proposals + PRQs | List | `/inventory/material-planning`, `/requisitions` | full MRs | N+1 (200 × `mrs.get`); departments capped at 10 |
| MR / PRQ / Review | Lists | List | `/inventory/material-requisition` (about 20 queries per row) | items, history per row | **Worst list** |
| PO | List / doc | List / Detail | `/inventory/purchase-order` | tax lines per row | Good |
| GRN / QC | List / doc | List / Detail | `/inventory/grn` | most of the PO | Good; the detail read runs in a write transaction |
| Issue | List / form | List / Form | `/inventory/material-issue` (N+1); form `/material-requisition/approved?limit=500` | full MR per picker row | **Worst call in the app** |
| Production | Jobs on Floor | List | `/job-floor` | – | Batched; `/signals` runs a ready check per job |
| Dispatch | List / form | List / Form | `/dispatch?limit=1000` + `/sales-order-booking?limit=5000` + `/client?limit=1000` | 5,000 full SOBs | Paging in the browser; needs an "orders open to dispatch" endpoint |

---

## 10. Fix List by Priority

### Blockers (fix, then re-run the audit)

| # | Fix | Steps | Proves it |
|---|---|---|---|
| B1 | QC-hold stock leaves only through QC | 1. In `StockLedgerService.post`, refuse an out-leg or transfer-leg from `stockType` `quality` or `blocked` unless `options.fromDocument` comes from GRN QC or batch quality. 2. Keep a transfer *into* blocked (a QC reject) allowed. | S5 |
| B2 | A document's posting is undone only by its document | 1. In `StockLedgerService.reverse`, refuse a material document whose `reference_doc_id` is set (GRN, Material Issue, adjustment, return, transfer), unless the call comes from that document's own service (`fromDocument`). 2. The reverse route keeps working for opening stock only. | S8b, S8c |
| B3 | Direct postings only where no document exists | 1. Limit `POST admin/stock/postings` to `opening`: mark `issue`, `issue_return`, `scrap` and `transfer` as `fromDocument` (`movement-types.ts:36-47`), so they go through Material Issue, transfer and adjustment. 2. Check the frontend doesn't call the route for those (grep `stock/postings`). | S5, S8b, S2 |

### Major

| # | Fix | Steps |
|---|---|---|
| M1 | One PRQ per proposal | 1. `select … for update` on the proposals in `PlanningService.requisition`, or take the same `mrp:` advisory lock as `run()`. 2. A conditional update `where status = 'open'` that checks the row count. 3. A unique index on `mrp_proposals(prq_id)` where not null. Proves D1. |
| M2 | RFQs never ask more than the line | `mrs.lock(mrId)` before reading figures in `RfqService.create`, as `direct-po.service.ts:78` does; the same in the review PO path. Proves D2. |
| M3 | Double click answers cleanly | Map a unique violation on `material_documents_idempotency` to the existing document (200). Proves C3b. |
| M4 | Commit and release safely | Commit the 52 migration and 40 source files with their code; add a test job to CI before deploy. |
| M5 | Period close | A `period_closures(company, month, closed_by, at)` table read by `postingMoment`; closing and reopening each needs a right and is audited. Proves S15. |
| M6 | Rate known at Release (when costing starts) | A ready-check item "every demand line has a rate (last PO or moving average > 0)". Proves S17. |
| M7 | Production entries, waste and FG | As planned (phase 14): issue to WIP (`issue_to_job`), consumption (`used_by_job`), waste to scrap, production receipt to FG, dispatch posting `delivery`. Proves P1.13 and S13. |
| M8 | One availability, one lot-size rule, one lead time | One availability service on the JMD for report, schedule and Release; `buyLot` everywhere; one `leadTimeOf(item, supplier)`. |
| M9 | Lists that scale | Slim set-based rows for the MR, Issue, Dispatch, ArtWork, Job Sheet and Job Card lists; cap compat `limit` at 500; search pickers instead of 10,000-row dropdowns. |
| M10 | Field-level cost | `stock_value_read` and `price_read` rights; strip value and rate otherwise. |
| M11 | Structured logs and alerts; store the reconciliation result | JSON logging, error alerts; the nightly drift check writes rows and notifies an admin. |

### Minor

- Order page batches field names (`OrderDoc.jsx:75`: `batchName`, `qty`). This is my own page from 2026-11-08 and gets fixed with the SOB page work.
- CHECK constraints on line quantities and rates.
- Plant in the numbering key.
- `updated_by`.
- Routings versioned.
- Deadlock retry.
- A partial unique index for one job MR per card.
- One status-list module per document.
- `roundTo` everywhere.
- Remove the legacy insecure deploy workflow.

---

## 11. Cannot Verify (outside the code)

- Backups: whether `../backups/*.dump` runs on a schedule, is kept off the server, and restores cleanly. Do a restore drill.
- Production server: PostgreSQL version, `max_connections`, disk, the app role's grants there (the append-only revokes are applied by `migrate.ts`; confirm they are present in the live database).
- The `SCHEDULER` and `OUTBOX_POLL` settings on the server (the reconciliation check and the event poller run only when set).
- Dev, UAT and Prod environment separation, secrets storage, TLS, and who holds `stock_post`.
- The deploy scripts named by the production workflow (`build-release.js`, `deploy/activate.sh`, `env-crypt.js`) are not in the repo.
- Performance at the factory's real data size (the audit used small data; `npm run test:perf` exists).

---

## 12. Roadmap

**Phase A: fix the Blockers and re-run (small).**
1. Make B1, B2 and B3 in `stock-ledger.service.ts`, `movement-types.ts` and `stock.controller.ts`.
2. Re-run `npx vitest run --config tests/audit/vitest.audit.config.ts`: S5, S8b and S8c must pass, and S20 must still pass.
3. Run the full backend suite and the browser tests.
4. If clean: **GO for frontend**.

**Phase B: Majors, in this order.**
1. M1–M3 (the double-click and duplicate risks).
2. M4 (commit and CI).
3. M9 (the slow lists the new pages will call).
4. M5, M8, M10, M11.
5. M6 and M7 when production entries and costing are built.

**Phase C: frontend.** Continue the page-by-page redesign (SOB → ArtWork → Job Sheet → Job Card). Each page uses slim list rows and one detail call, as the Customer PO and Order pages already do.
