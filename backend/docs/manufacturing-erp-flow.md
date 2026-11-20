# Manufacturing, rebuilt on the ERPNext flow

Decided 2026-11-13: the current manufacturing is removed completely and rebuilt one feature at a time, following ERPNext's manufacturing flow (studied in `erpnext-reference/ERPNEXT-MANUFACTURING-STUDY.md`). Older parts (Job Card, MR, Material Issue, Dispatch) change wherever that makes the new flow right.

This replaces `manufacturing-plan.md` (M0–M8, now marked superseded and kept only as background) and `production-entry-spec.md` (P1, removed).

**How we work:** one feature at a time. Each one is built, tested on `parthoffset_dev`, checked in the browser, reported, and approved before the next. Nothing is committed until the owner says so.

**What stays from before.** These are platform rules, not part of the old manufacturing code:
- stock moves only through the ledger;
- a mistake is fixed by a reversal, never by an edit;
- every posting runs in one transaction, inside an open period, with an idempotency key;
- figures are frozen when the decision is made;
- rights are per plant.

---

## 1. The flow, end to end

```
GRN → QC → stock in Main Store           (built, stays)
   │
F2  Job Card  ── Submit to Production ──►  Not Started      ERPNext: Work Order submit
   │            makes one Operation Card per step
F3  Material Issue (Start)  Store ──► WIP of the job          ERPNext: Material Transfer for Manufacture
   │            job → In Process
F4  Operation Cards: Printing → Lamination → Die-cut → Pasting → Packing
   │            time rows, good, waste; step n ≤ step n-1      ERPNext: Job Card
F5  Production Receipt (Finish)  WIP ──► used;  FG Store (quality) +
   │            refused until every step reported enough       ERPNext: Manufacture entry
F6  FG Quality Check  quality ──► usable / blocked             ERPNext: Quality Inspection
   │
F7  Dispatch  FG ──► out (delivery)                            ERPNext: Delivery Note
F8  Return leftovers (WIP ──► store) and Close                 ERPNext: Return Components, Close
F9  Downtime · F10 cost and reports · F11 rework · F12 machine planning · F13 machine screen
```

## 2. Names

These are defaults; the owner can rename them before F2.

| ERPNext | Here | Number |
|---|---|---|
| Work Order | **Job Card** (stays the job) | existing |
| Job Card (one per operation) | **Operation Card** | OPC-{YYYY}-{####} |
| Material Transfer for Manufacture | **Material Issue** (changed: it goes to WIP) | MI- (existing) |
| Manufacture entry | **Production Receipt** | PRD-{YYYY}-{####} |
| Quality Inspection (finished goods) | **FG Quality Check** | FQC-{YYYY}-{####} |
| Delivery Note | **Dispatch** (changed: posts stock) | DSP (existing) |
| Downtime Entry | **Downtime Entry** | DT-{YYYY}-{####} |

## 3. Decisions, with the default used until the owner says otherwise

| # | Question | Default |
|---|---|---|
| D1 | Names above | as listed |
| D2 | Submit to Production needs MR Stock Complete? (ERPNext: no) | **yes**, the owner's rule of 2026-11-05 |
| D3 | Material sent per job or per Operation Card? | **per job**; ERPNext's default is "transfer against Work Order" |
| D4 | Ink and glue (floor stock) | **used at the Operation Card from the Production Floor**, not sent to WIP. This is ERPNext's "material consumption" |
| D5 | Who types the time rows | **supervisor at a desk**; operator Start/Pause comes with F13 |
| D6 | Waste over the allowance | **warn and ask a reason**, never block |
| D7 | FG QC for every category? | **yes**, with a setting listing the categories that skip it |
| D8 | Jobs already complete in moved data | dispatch keeps counting them until F7. F7 gives them opening FG stock |
| D9 | Ganged sheet with several products | Operation Cards are sheet-level up to die-cut, then **one card per product** from stripping on |

---

## 4. Features, in build order

Each feature lists: what it is in ERPNext, what we build, rules, stock, screens, tests, and done-when.

### F0. Remove the current manufacturing
**Status: done 2026-11-13, not committed.** Migration `0125_remove_manufacturing`. Until F2 a Job Card is open, complete (moved data only) or cancelled; Material Issue takes an open job; dispatch counts complete cards; the Job Card form shows its product cards and calculation (they were on the job page) and Gang Jobs open the Job Card.

**Backend, removed:**
- `src/modules/manufacturing/` in full: release, ready check, job floor, holds, controller, module, and the uncommitted production entry files;
- the matching parts of `src/compat/orders/production/compat-production.controller.ts` and their entries in `docs/compat-routes.md`;
- the tables `job_card_releases`, `job_card_holds`, `job_card_operations` and `production_entries*`, dropped by a migration;
- the Job Card lifecycle actions `release`, `unrelease`, `start`, `finish`, `resume` and `complete`;
- the settings `manufacturing.*` and `stock.floor_use_at_entry`, and env `FLOOR_USE_AT_ENTRY`.

**Backend, changed** (everything that reads `released` / `in_production`):
- `reservation.service.ts` `ON_THE_FLOOR`;
- `orders.service.ts:395`;
- `process-steps.service.ts:474`;
- `job-card.service.ts`: the issue check, unrelease, `cardResized` and `productionOf`;
- `material-issue.service.ts`: the floor-stock refusal.

Until F2, a job is simply `open`. Material Issue needs only an approved MR.

**Frontend, removed:**
- `modules/manufacturing/pages/JobsOnFloor.jsx`, `JobFloorDoc.jsx` and their components;
- the Manufacturing menu, its routes and its endpoints;
- the Job Card's "Open in Manufacturing" line.

**Moved, not removed:** the Stock Balance page (`modules/manufacturing/pages/InventoryTracking.jsx`) goes to inventory.

**Tests:**
- removed: the M1a/M1c/Jobs on Floor/hold/ladder parts of `production.test.ts`, the release parts of `flow-20-jobs.test.ts`, `unit/ready-check.test.ts`, the production entry tests, and the e2e specs `jobs-on-floor` and `issue-floor-stock`;
- updated: `module-boundaries`.

**Docs:** `manufacturing-plan.md` and `production-entry-spec.md` are replaced by this file.

**Data (`parthoffset_dev`):** the two released cards go back to `open`. MI-2026-0001 and MI-2026-0002 are reversed, so their stock is back in the store for F3.

**Kept**, because these map to ERPNext and the new flow needs them:
- the masters: machines, routings, operation standards, reasons, shifts, floor people, tools, process master;
- the `planOperations` calculation, which plays the part of ERPNext copying operations from the routing;
- the Job Card, MR, buying, stock ledger, the movement types and FG items.

**Done when:** the backend and frontend tests pass, the screen sweep is clean, no route or menu points to removed code, and grep finds no `released`/`in_production` left.

### F1. Masters and settings (ERPNext: Workstation, Operation, Routing, Manufacturing Settings, warehouses)
**Status: built 2026-11-13, not committed.**
- **A plant's manufacturing places:** `OrgService.manufacturingPlaces(plantId)` gives its WIP (one per plant), its finished goods store and its scrap yard. Each is the first active one by code, and is made the first time something needs it. It also gives the production floor when the plant has one; that one is never made here. The baseline loader (`POST /manufacturing-baseline`) makes them too, and reports what it added and what it kept.
- **Settings arrive with the feature that reads them**, never before, so the settings screen never shows one that does nothing:
  - `manufacturing.submit_needs_stock_complete`: D2, default true, in F2;
  - `manufacturing.waste_over_allowance`: D6, default warn, in F4;
  - `manufacturing.over_production_pct`: default 0, in F5;
  - `manufacturing.fg_qc_skip_categories`: D7, default empty, in F6.
- **Masters checked: enough for Operation Cards.** Every operation kind has a unit in, a unit out and a stage (`masters/domain/operations.ts`). Every machine has a rate per hour, a crew size and a labour rate. Nothing was added.
- **UI kit:** add a ProgressBar component and write `docs/ui-standard.md`, which the kit already cites. Status words and colours for the new documents go in `statusRegistry.js` only.
- **Done when:** a plant shows Store, Production Floor, WIP, FG and Scrap; the settings screen shows only the settings that act; the kit has ProgressBar; and `frontend/docs/ui-standard.md` exists.

### F2. Submit to Production (ERPNext: Work Order submit and status)
**Status: built 2026-11-13, not committed.** Migration `0126_submit_to_production` adds `job_card_submissions` (the check frozen at submit, and back to open) and `operation_cards` (doc type OPC). `modules/manufacturing/production-job.service.ts`, compat `/production-jobs`, screens Manufacturing → Production Jobs (list and job page). Built differently from the plan below:
- **Statuses:** `in_process` is defined but nothing reaches it until F3. The rename of `complete` waits for F5/F8, when completed and closed become reachable.
- **Back to open** (withdraw, with a reason): added. ERPNext would cancel and amend instead. It is refused once material went to the job, and it cancels the job's Operation Cards.
- **Cancel:** stays open-only; a submitted job goes back to open first.
- **Required materials:** the existing `JobMaterials` view (live from the MR lines), not a stored table.
- **Material Issue:** takes an open, not started or in process job, never a stopped one, until F3.
- **Firm holds:** a submitted job's holds come first, and a wrong receipt can't take them.
- **The setting:** `manufacturing.submit_needs_stock_complete` (D2, default on).

- **Job Card statuses**, ERPNext's set:
  ```
  open → not_started → in_process → completed → closed
  stopped / re-open           cancelled
  ```
  After submit, the status is **worked out from counters on every posting**, never typed:
  - first material in WIP → in_process;
  - received + loss ≥ qty → completed.
  The status words `produced` and `complete` go away; dispatch and reports change with them.
- **Submit checks:** artwork approved; printing plate done or reused; every step has a routing step and a machine; the order is not stopped; MR Stock Complete (D2).
  - A tool needed only after printing gives a warning with a reason.
  - The checks are frozen as they stood at submit.
- **On submit:**
  - Operation Cards are made from `planOperations`, one per step. Each freezes qty in, waste allowed, qty out, minutes and machine.
  - The **Required Materials** table is filled from the MR lines, with required / sent / used / returned for each.
- **Stop / Re-open** (ERPNext) replaces hold, and needs a reason. A stopped job takes no posting.
- **Cancel:** only while nothing has been sent to WIP. This is ERPNext's rule.
- **Screens:**
  - Manufacturing → **Production Jobs**: a list in ERPNext style, with status pills and view buttons Not Started / In Process / Completed / Stopped / Closed.
  - The **job page** (DocPage), with buttons by status: Submit, Start (F3), Finish (F5), Stop/Re-open, Close (F8).
  - Two progress bars: received / in process / lost, and steps by status.
  - Tabs: Required Materials, Operation Cards, Connections, Activity.
  - The Job Card form stays old style and only links to this page.
- **Done when:** a test job submits, its Operation Cards exist, and the page shows Not Started.

### F3. Start: Material Issue to the job's WIP (ERPNext: Start / Pick List / Material Transfer for Manufacture)
**Status: built 2026-11-13, not committed.** Migration `0127_issue_into_wip` adds `material_issue_lots.wip_location_id`.
- **The issue:** an issue on a job's MR posts `issue_to_job` (store → the plant's WIP, special stock job). It is refused while the job is open or stopped, and the first issue moves the job to In process. Its value is the value that left the store.
- **Returns and cancels:** a return posts `return_from_job` out of WIP, to stock or quarantine. A cancel reverses the issue.
- **Back to open:** allowed from In process once nothing is left out with the job.
- **Re-open** puts a job back to In process when material went to it.
- **Floor stock (D4):** ink and glue, the items bought for stock, are refused on a job's issue. The form marks them "Used at its Operation Card", which comes with F4.
- **Job page:** Start (later "Send more material") opens the Material Issue form with the job's main MR, and the page shows what is in its WIP.
- **Not built:** the WIP list under Inventory. What a job holds shows on its own page; F10 added it as the report WIP by job.

- **Material Issue changes.** It posts `issue_to_job`: Store → the plant's WIP, as special stock `job` with the Job Card as ref. One material document per issue.
  - The issue is partial, up to what each line still needs to issue.
  - The lot plan, earliest expiry then oldest, is the pick list.
- The **Start** button on the job page opens it, pre-filled with what is still to send.
- Sending moves the MR line's hold into WIP. The MR line counts it as issued.
- **Return** posts `return_from_job` (WIP → store or quarantine) with a reason.
- **Floor stock** (D4): ink and glue are not sent. They are used at the Operation Card (F4).
- **Rules:**
  - The job must be submitted and not stopped.
  - Cancel is allowed only while the stock is still in WIP.
  - The first send makes the job In Process.
- **Screens:**
  - Material Issue doc page: from Main Store to the WIP of the job, with Print.
  - New **WIP list** (Inventory → Stock): what each job holds.
- **Done when:** T-1's paper is in WIP under T-1, Stock Balance shows it in WIP, and a return brings it back.

### F4. Operation Cards (ERPNext: Job Card)
**Added 2026-11-15** (docs/erpnext-gap-review.md J1–J3): the On hold status, Start / Pause / Resume / Complete on the card's page, and one card per operator.

**Status: built 2026-11-13, not committed.** Migration `0128_operation_card_entries` adds `operation_card_rows` (entries), `operation_card_row_waste` and `operation_card_row_materials`. `operation-card.service.ts`, `domain/step-flow.ts`, compat `/operation-cards`, screens Manufacturing → Operation Cards (list and page) with the entry dialog, all in the ERPNext layout.
- **What a step converts:** read from its frozen plan (planned out ÷ (planned in − allowance)).
- **What a step may take:** what its source step gave, scaled by planned in ÷ the source's planned out. The first step takes the paper issued to the job.
- **Entries:** an entry needs the job in process. Its waste is entered by reason; over the allowance it asks a reason, or is refused when the setting `manufacturing.waste_over_allowance` is `block`. A final entry closes the step, and what it didn't account for needs a reason.
- **Reversal:** the latest entry only. It is refused once the next step took what this one gave, and floor stock it used goes back.
- **Back to open:** refused while a step has an entry.
- **Floor stock (D4):** used at an entry from the plant's Production Floor against the job's MR line, its oldest lots first.
- **Not built:** operator overlap and timer Start / Pause (F13, with the machine screen), rework (F11), and downtime lines (F9).

- **Card fields:** job, seq, operation kind, machine, level (sheet or piece) and product (D9), unit in and out, qty in, waste allowed, qty out, planned minutes.
  - Counters: good, waste, rework, time.
  - Status: open → work_in_progress ⇄ on_hold → completed, plus cancelled. It is worked out from its rows.
- **Time rows:** from–to, shift, machine, operator and crew (floor people), good, and waste lines (phase make-ready or running, reason, qty).
  - D5: the supervisor types them at a desk.
  - The buttons Start / Pause / Complete come with F13.
- **Rules:**
  - **Material first:** a card can't take rows until the job has material in WIP, and a sheet step can't take more than the sheets sent × paper cut.
  - **Sequence:** a step's good + waste can't exceed what the step before gave good, converted. At die-cut, sheets × UPS = pieces.
  - **People and time:** one operator can't be on two cards at the same time, and rows on a card don't overlap.
  - **Completing a card:** good + waste + not-accounted = qty taken, and not-accounted needs a reason.
  - **Waste over the allowance** warns and asks for a reason (D6).
  - **Mistakes:** only a card's latest row is reversed, and not if the next step has already used it.
- **Ink and glue used** (D4): lines on the card's rows, pre-filled from the job's MR lines for this step. They post from the Production Floor against the MR line, which counts them as issued and frees the hold. The floor must have the stock; if not, move it there first with a Stock Transfer.
- **Screens:**
  - Manufacturing → **Operation Cards**: list, filtered by machine, operation and status.
  - Card page: rows table, an "Add row" dialog, a waste-vs-allowance bar, and Connections (job, Material Issue).
  - The job page shows its cards in order, each with a progress bar.
- **Done when:** T-1 goes through printing → die-cut → packing on paper, the sequence rule refuses too much, and the job page shows each step's progress.

### F5. Finish: Production Receipt (ERPNext: Manufacture entry)
**Status: built 2026-11-13, not committed.** Migration `0129_production_receipts` adds `production_receipts` (doc type PRD) and `production_receipt_lines`. `production-receipt.service.ts`, compat `/production-jobs/:id/finish-form`, `/finish`, `/production-jobs/receipts/:id` (page, cancel), the Finish dialog and the Production Receipt page in the ERPNext layout.
- **How much a product may receive:** up to what its last step gave in pieces, less what was received. A sheet-level last step is shared out by UPS. It is also capped at the job's quantity plus `manufacturing.over_production_pct` (default 0).
- **The FG lots:** `production_receipt` into the plant's FG store as **quality** stock, special stock `order`, batch = the job number, valued at material + machine and labour time.
- **Material used:** `used_by_job` out of the job's WIP, in the share of what is still to make. A final receipt takes it all.
- **Operating cost:** each live entry's minutes × (machine cost/hour + labour rate × crew), less what earlier receipts charged, in the same share.
- **Job status:** Completed when every product is received or on a final receipt.
- **Cancel:** the latest receipt only, with a reason. It reverses both postings and the job is In process again.
- **Built differently from the plan:** the cost is split over the products by pieces, not UPS share; pieces from the same sheets give the same split. Dispatch still counts Job Card rows until F7.

- **The Finish button** opens a qty prompt for each product of the job. The most each product can take is the last step's good, less what has already been received.
- **Refused** until every required step reports at least received + this receipt (ERPNext's "operations not completed" check).
- **One material document posts:**
  - `used_by_job`: WIP is used up in proportion to what was sent (ERPNext's "backflush as transferred").
  - `production_receipt`: into the FG Store, as stock type **quality** (or usable if the category skips QC, D7), special stock `order` with ref the order, one lot per product and batch.
- **FG value** = material used + machine time (Operation Card time × machine rate) + labour (crew × rate). For a ganged sheet it is split by each product's UPS share.
- **Cancel:** only while the FG has not been QC'd or dispatched. It reverses everything.
- **Status:** received + loss ≥ qty makes the job Completed.
- **Done when:** T-1's boxes are in the FG Store under the order, and the job reads Completed.

### F6. FG Quality Check (ERPNext: Quality Inspection, plus our gate)
**Status: built 2026-11-13, not committed.** Migration `0130_fg_quality_checks` adds `fg_quality_checks` (doc type FQC) and `fg_quality_check_lines`. `fg-quality.service.ts`, compat `/fg-quality-checks`, screens Manufacturing → FG Quality Checks (to inspect / checked), the check page and the inspection dialog (also from the receipt page), all in the ERPNext layout.
- **One check per receipt:** default carton checks, each pass, fail or not applicable. A failed check with nothing rejected needs a note.
- **The decision splits each product's lot** (`fg_qc`): accepted → usable FG, rejected → the plant's quarantine as blocked stock, with a QC reject reason. Both stay the order's.
- **Cancel:** reverses the posting while that stock is untouched. A receipt is not cancelled once it is inspected.
- **Skipping QC (D7):** the setting `manufacturing.fg_qc_skip_categories` (category multi-pick on the Settings screen) lets a category's pieces come in usable and skip QC.
- **Rework:** rejected → rework waits for F11.

- **Made** from a Production Receipt.
- **Fields:** sample qty, check list (by category), photos, inspector, accepted / rejected / rework qty.
- **Posts** `fg_qc`: quality → usable, and rejected → quarantine as blocked. Rework is held for F11.
- **Screens:** Inventory → Quality → FG Quality Check, the same look as the GRN Quality Check.
- **Done when:** only accepted pieces are usable.

### F7. Dispatch from FG (ERPNext: Delivery Note)
**Status: built 2026-11-13, not committed.** Migration `0131_dispatch_from_fg` adds `dispatches.material_doc_id`, and turns the current app's "complete" Job Cards into `completed`. The Job Card's `complete` action is gone (owner 2026-11-13: none of the old app's manufacturing is carried).
- **What can go:** an order's dispatch takes only what is usable for it in the finished goods store: unrestricted FG lots, accepted by QC or of a skip-QC category. Pieces waiting for QC or rejected never go, and the refusal says how many are waiting.
- **Dispatched:** the pieces leave the plant's FG store as one `delivery` material document on the challan date, oldest batch first.
- **Cancelled:** the delivery is reversed.
- **Batches:** an order's stock is shared by its batches. A batch takes what it still needs; beyond that it takes only what the other batches don't still need (`shareOf`).
- **"Produced"** for an order = dispatched + usable now. The order status also shows `inStock` and `waitingQc`.
- **Moved data (D8):** a job the move brought finished is `completed`. `FinishedGoodsOpeningService.openMoved` posts each open order's pieces still to go (its moved jobs' production less what was dispatched) as opening FG stock: usable, at no value, once per order. It runs as the data move's step `finished-goods-opening`, after the orders dispatched in full are closed.

- **Dispatch changes.** Its lines pick FG lots of the order (usable only) and post `delivery`. Cancel reverses it.
- **"Produced"** for an order = its accepted FG received, no longer Job Card rows.
- **Moved data** (D8): completed jobs from the data move get opening FG stock, so they keep dispatching.
- **Done when:** T-1's order dispatches only accepted pieces, and FG stock goes down.

### F8. Return leftovers and Close (ERPNext: Return Components, Close)
**Changed 2026-11-15** by the second ERPNext review (docs/erpnext-gap-review.md W2–W5): Close is only to end a job short (not after Completed), it is allowed with material in WIP, leftovers return after it, and a closed job is re-opened only with the setting `manufacturing.reopen_closed`. A job's MR holds are freed on Stop and at completion.

**Status: built 2026-11-15, not committed.** Migration `0132_job_close` adds `job_card_closures`: the close, its reason, the status it closed from, its frozen figures, the MRs it freed and the Operation Cards it cancelled, then the re-open. Job Card actions: `close` (from not started, in process, stopped or completed), `unclose_completed` and `unclose`; Operation Card action `restore`. Compat endpoints: `/production-jobs/:id/return-leftovers`, `close-check`, `close`, `reopen-closed`. On the job page: Create ▾ Return of leftovers, Status ▾ Close… (the primary button once completed), Re-open once closed, a Close dialog and "Frozen at close".
- **Return leftovers:** each lot still in the job's WIP goes back on the issue slip it came on (newest slip first), to the place it left or to quarantine as blocked stock, with a reason. The slip records it as a return, and its MR line asks for it again (`MaterialIssueService.returnFromWip`).
- **Close is refused while:**
  - an Operation Card has entries and is not completed;
  - WIP holds anything;
  - a receipt waits for its QC;
  - the last step gave pieces that were not received (unless the job is completed).
- **On close:** untouched Operation Cards are cancelled, and the job's approved MRs and demand are closed, which frees their holds. An MR still buying (open RFQ or PO) keeps its hold, and the close says so. The figures are frozen: to make, received, accepted, rejected, material issued, returned and used, machine and labour, total, per piece.
- **Closed means frozen:** a receipt or QC check of a closed job is not cancelled until it is re-opened.
- **Re-open (with a reason):** a job that closed completed comes back completed; one closed short comes back stopped, then Re-open as usual. Its freed MRs hold again and its cancelled Operation Cards are open again. Once cost settlement exists (F12) it will stay closed.
- **Not built:** writing WIP off with an approval rule (the plan's alternative to returning it) waits for the approval rules.

- **Return leftovers** (from the job page): everything still in WIP goes back to the store with a reason.
- **Close is refused** while:
  - an Operation Card is open;
  - WIP is not 0 (return it, or write it off with an approval rule);
  - FG QC is still open.
- **On close:** what the MR still holds is freed with a reason, and the job's figures are frozen.
- **Re-open** after close needs a reason, and only before cost is settled.

### F9. Downtime Entry (ERPNext: Downtime Entry)
**Status: built 2026-11-15, not committed.** Migration `0133_downtime_entries` adds `downtime_entries` (doc type DTE, DTE-{YYYY}-{####}). `downtime.service.ts`, compat `/downtime-entries` (list, counts, form, analysis, create, edit, end, cancel). Screens: Manufacturing → Downtime Entries (Down now / Ended / Cancelled, by workstation), the entry page (new or entered, in ERPNext's form layout), Downtime Analysis. On an Operation Card: Create ▾ Downtime Entry, and its Downtime tab.
- **Fields:** workstation, operator (floor person), from–to as the plant's local time, shift, stop reason (kind downtime; one that needs a note asks for it), the Operation Card it stopped (it must run on that workstation), remarks.
- **Running** while it has no end (the machine is down now; End now ends it), **ended** once it has one, **cancelled** with a reason. Edited, field by field in its history; an ended one's end changes but never comes off.
- **Checks:** a machine is never down twice at once (refused, naming the other entry). Nothing begins or ends in the future (5 minutes of slack for the clock).
- **Downtime Analysis** (ERPNext's report): the live entries' minutes between two dates at the plant (the last 7 days by default), by workstation (most down first, split by reason) and by reason. An entry across the edge counts only its part inside; a running one counts up to now.
- **Rights:** read with jobcardgenerate_read, entered with jobcardgenerate_update.

- Fields: machine, operator, from–to, reason (reasons of kind downtime), optional Operation Card, note.
- Report: downtime by machine and reason.

### F10. Job cost and reports (ERPNext: costing and manufacturing reports)
**Status: built 2026-11-15, not committed.** Migration `0134_planned_cost` adds `job_card_submissions.planned_cost`. `job-cost.service.ts` (planned cost frozen at Submit; the cost sheet), `manufacturing-reports.service.ts`, compat `/production-jobs/:id/cost` and `/manufacturing-reports/:report` (jobs, operations, waste, material, wip). Screens: the job page's Cost tab, Manufacturing → Manufacturing Reports (one page, the reports in its sidebar, Downtime Analysis among them).
- **Planned (frozen at Submit):**
  - material: the job's materials (Job Sheet paper, inks, what is typed on its Job Card, what its MRs ask more), each at the plant's usable stock rate then (else the item's standard rate per stock unit, else no rate, said);
  - time: each Operation Card's planned minutes at its machine's rate (machine cost + labour × crew).
  - A job submitted before F10 shows its plan as it stands now, marked so.
- **Actual:**
  - material: used out of the job's work in process (its receipts' consumption) plus floor stock used at its steps, at the value they left with; issued, returned and still in WIP are shown beside it;
  - time: each live entry's minutes at its machine's rate.
  - The variance is per material, per step and in total, and per piece against the pieces received.
- **Reports:**
  - Production Jobs summary (to make, received, yield, QC, planned and actual cost, per piece);
  - Operation Card summary (planned against done, minutes);
  - Waste vs allowance by workstation and operation (entries in the days; cards over their allowance);
  - Material planned vs used per job and item;
  - WIP by job (now: this is the WIP list F3 left for later);
  - Downtime (F9's analysis).
- **Dates:** reports with dates take two local dates (the last 30 days by default), for jobs submitted or steps entered in them.
- **Owner 2026-11-15:** a Production Receipt's finished goods value carries the floor stock (ink, glue) its steps used too, in the same share as the WIP material and the time. `production_receipts.floor_value` keeps what each receipt charged of it.

- **Job cost sheet:** planned (frozen at submit) against actual (ledger plus Operation Card time), and the variance.
- **Reports:**
  - Production Jobs summary;
  - Operation Card summary;
  - **Waste vs allowance** by machine and operation (ERPNext: Process Loss);
  - material planned vs used (ERPNext: BOM Variance);
  - Downtime;
  - WIP by job.

### F11. Rework, reprint, cancelled products (ERPNext: Corrective Job Card)
**Status: built 2026-11-15, not committed.** Migration `0135_rework_reprint`: `operation_cards.kind` (step, corrective, rework), `corrects_id`, `rework_of`, `note`; `production_receipts.rework_card_id` and `leftover_doc_id`; tables `job_reprints` and `job_product_stops`. Movement types `to_rework` (quarantine → the job's WIP) and `from_rework` (back). `rework.service.ts`, `ProductionReceiptService.receiveRework`, setting `manufacturing.rework_cost_in_fg` (default on; ERPNext: Add Corrective Operation Cost in Finished Good Valuation).
- **Corrective and rework cards** are outside the chain. Each takes only its own planned quantity and feeds no step. The step flow, Finish and the reports' chain read the plan's steps only.
- **Corrective Operation Card** (an Operation Card's Create ▾): rework of a step's output at its operation and machine, with a reason. Its time is in the job's cost and, by the setting, in its receipts' finished goods value.
- **FG rework** (an FG Quality Check's Rework rejected):
  - a rejected lot's pieces go out of quarantine into the job's WIP, on a rework card (at the job's last step, or another);
  - a completed job is in process again;
  - Receive reworked pieces (the rework card) takes them back into FG as quality stock, one for one at their value plus the card's time, for a new QC check;
  - its last receipt sends what was not reworked back to quarantine, and the job is completed again;
  - a rework receipt is not new production: what the job made stays as it was.
- **Stop a product** (its row on the job page, a ganged job only):
  - its own untouched steps are cancelled (one with entries is finished or reversed first);
  - its pieces are asked no more: not received, not in the close check, not in the job's completion;
  - Resume opens its steps again;
  - a job of one product is stopped or closed instead.
- **Reprint** (the job's Status ▾, a reason of kind reprint):
  - its printing sheets' paper (sheets ÷ the paper cut) and inks go on a supplementary MR (wastage, a draft for the store's review);
  - the job's finished steps open again for their second pass, keeping what they counted;
  - once that paper is issued, the first step may take it.

- **Corrective Operation Card** for rework, with its cost added to the job if a setting says so.
- **Reprint:** extra sheets on a supplementary MR, and a second pass on the sheet steps.
- **Stop a product row** on a ganged job: its piece steps are skipped and its pieces count as waste "order cancelled".
- **FG rework:** blocked FG → WIP → rework card → received again into quality.

### F12. Machine planning (ERPNext: capacity planning, calendar and Gantt)
**Added 2026-11-15** (docs/erpnext-gap-review.md J4): machine working hours, minutes between operations, overtime, production on holidays and capacity planning days; a gang job's products are booked side by side.

**Status: built 2026-11-15, not committed.** Migration `0136_machine_planning`: `operation_cards.planned_start` / `planned_end` / `booked_by` / `booked_at`, and the table `plant_holidays`. `domain/machine-calendar.ts` (rules), `machine-planning.service.ts`, compat `/machine-planning` (the board, holidays), `/production-jobs/:id/plan`, `/operation-cards/:id/book` and `/unbook`. Screens: Manufacturing → Machine Planning (the Gantt of each machine), the job page's Status ▾ Plan on machines and its cards' booked times, an Operation Card's Status ▾ Book on its machine… / Take the booking off.
- **Working time:** the plant's active shifts on its working days (setting `manufacturing.working_days`, Monday to Saturday by default), less its holidays. A plant with no shift works round the clock.
- **A booking** takes the card's planned minutes (setup + run) of working time from its start, across shifts and days.
- **A job booked:**
  - its steps not started, in order, each no earlier than the step before it ends, at its machine's first free working time;
  - a machine runs one card at a time;
  - a started step keeps its booking;
  - a step with no workstation, done outside, or with no planned minutes is said, not booked;
  - booked again, those bookings are made anew;
  - at Submit by the setting `manufacturing.plan_on_submit` (on by default, as ERPNext's capacity planning).
- **By hand:** a card booked from a start in its machine's working time, refused over another card's booking (naming it).
- **The board:** 1–14 days from a day; each active machine's bookings (a bar opens its card), its downtime, its working time shaded against the rest, now; the plant's holidays (added and taken off there).
- **Not built:** dragging a bar on the board (book by hand instead), and planning across job work at a supplier.

Working hours and holidays per machine; Operation Cards booked on machines, with machine capacity respected; a calendar and Gantt of each machine. The owner said go ahead on 2026-11-15 (the old board was removed on 2026-11-11).

### F13. Machine screen (ERPNext: Workstation dashboard, Plant Floor)
**Status: built 2026-11-15, not committed.** Migration `0137_machine_timers` adds `operation_card_timers` (each run of a card on a machine from–to; one running per machine and per card; the entry it became). `machine-screen.service.ts`, compat `/machine-screen/floor`, `/machine-screen/:machineId`, `/operation-cards/:id/start`, `/pause`, `/complete`. Screens: Manufacturing → Plant Floor (a tile per machine), a machine's screen (`/manufacturing/machines/:id`; also from an Operation Card's ⋯ Its machine screen).
- **The machine screen** (for an operator terminal):
  - the card running with its timer (Pause, Complete);
  - its queue: its cards not completed of jobs in production, the booked first, with Start (Resume for one paused, Complete for one paused with time);
  - a banner while the machine is down.
- **Start** is refused while the machine runs another card or is down (a running downtime), or the job is not in process. A downtime entered as still down pauses what runs on the machine.
- **Complete** ends the run and makes the card's entry (the entry dialog, its good, waste and final as at the desk). Its running minutes are what its runs measured unless typed; its machine and operator are the run's. Reversing that entry makes its runs count again.
- **The Plant Floor:** each active machine running (its card, job, operator, minutes), paused, down (its reason) or idle, and its next booked card; read again every 30 seconds.
- **D5 still holds:** a supervisor may type entries at the desk; the machine screen is the operator's way to the same entry.

A page per machine showing its cards with Start / Pause / Complete and a timer, for an operator terminal. Plant Floor shows each machine's status.

---

## 5. Job work (lamination, foil, die-cut outside)
**Status: built 2026-11-15, not committed.** Migration `0138_job_work`: `job_work_challans` (doc type JWC), `job_work_challan_lines`, `job_work_inwards`. `job-work.service.ts`, compat `/job-work` (list, form, challan from an outside step, its page, inwards and their cancel, cancel), the report ITC-04. Screens: an outside step's Operation Card Create ▾ Job Work Challan (and its challans on the left), Manufacturing → Job Work Challans, the challan's page (Record inward, cancel, Print challan), Manufacturing Reports → ITC-04.
- **The challan (Rule 55):**
  - from an Operation Card of an outside step (its job worker: the supplier of its outside work centre), while the job is in process;
  - lines from the job's lots in its WIP (item, batch, quantity, a description), posted `to_job_worker`: the job's still, at the job worker's place, at the value it left with;
  - the challan date, a vehicle, and due back by within a year (section 143; refused beyond a year);
  - statuses: at job worker → partly received → received; cancelled while nothing came back.
- **The inward:**
  - per line, what came back (`back_from_job_worker`, into the job's WIP) and what was used up there (`used_at_job_worker`), never more than is still there;
  - it is also the outside step's entry (its good, final, what it did not account for);
  - cancelled with a reason while that entry is the step's latest: its postings reversed, its entry reversed;
  - the step's entry is not reversed on its own.
- **Guards:** a job's last receipt (Finish) and its Close are refused while its work is at a job worker.
- **Lists:** the challans at job workers, overdue first (past due back with something still there), received, cancelled.
- **ITC-04:** the challans of the days (the job worker's GSTIN and state, the challan, the description, HSN, quantity, taxable value), and what was received back against which challan (and what was used up there).
- **Not built:** material we supply to the job worker from the store (film, foil) beyond the job's WIP, the job worker's own charges (a purchase bill for the service), and the ITC-04 file in the portal's format.

This is not in ERPNext's core flow. It comes after F5 and before any outside step runs:
- the Operation Card of an outside step has a challan (Rule 55): `to_job_worker` (WIP → vendor);
- the inward is that card's row: `back_from_job_worker`, and `used_at_job_worker` for material used up there;
- ITC-04 data and the 1-year alert come later.

## 5b. After the plan: what ERPNext has that was still missing (owner 2026-11-15: all of them but the Production Plan)

### Scrap as stock (ERPNext: the Manufacture entry's scrap items, the finished good's cost less the scrap)
**Status: built 2026-11-15, not committed.** Migration `0139_scrap`: `production_receipts.scrap_kg` / `scrap_counted_kg` / `scrap_value` / `scrap_credit` / `scrap_doc_id`; `scrap_sales` (doc type SCS) and `scrap_sale_lines`. Movement types `scrap_receipt` (into the scrap yard at the scrap's rate) and `scrap_sale` (out). `scrap.service.ts`, compat `/scrap`; screens: the Finish dialog's scrap Kg, the receipt's scrap figure, the Cost tab's scrap, Manufacturing → Scrap Yard (in the yard, sales, the receipts that brought it; New Scrap Sale, a sale cancelled).
- **Waste by weight:** a job's waste (its steps' waste, and what a final entry did not account for) weighs what its paper weighs. A unit at a step weighs the job's paper weight (its paper sheets × a sheet's weight, from the paper's size and GSM) over that step's planned quantity. Paper with no size or GSM: the scrap is weighed.
- **At Finish:** the waste since the receipt before goes into the plant's scrap yard (estimated, or what the bin weighed, typed) as the scrap item (the setting `manufacturing.scrap_item`, made once as "Paper scrap" in Kg), at that item's rate a Kg.
  - Its value comes off the goods' value in the share received, as the time does (all of what is left on the last receipt).
  - A receipt cancelled takes its scrap out again.
- **The cost sheet, the jobs report and the close's figures** take off the scrap value the receipts credited; the cost sheet shows what went to the yard too.
- **A Scrap Sale:** scrap out of the yard to a buyer by weight at a price, never more than is there; the price against its book value; cancelled with a reason, the scrap is back.

## 6. Order and what each step unlocks
F0 → F1 → F2 → F3 → F4 → F5 → F6 → F7 gives the first full job, from stock to dispatch. Then F8, then job work, then F9 → F10 → F11 → F12 → F13.
