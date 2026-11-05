# Manufacturing plan

The agreed plan for the manufacturing module (owner 2026-11-02: "yes all"; job work for lamination, foil and die-cut). Built so far: M0 masters, M1a Job Card statuses, M1b the planner, M1c the release (ready check, frozen job steps), M1d the schedule (a step's machine, day, shift and order after release; the board of each machine's load; what changes under a released job stays on it as a warning). Screens: everything after the Job Card lives in Manufacturing (Jobs on Floor, the job's own page, Job Schedule), never on the Job Card; later phases add tabs to the job's page. Next: M2 onward.

Business: an offset print / packaging factory (cartons, labels). Flow already built on the platform:
Order Received → SOB (process) → ArtWork → Job Sheet (one ganged sheet, several artwork rows, UPS per row, batches) → Job Card (from a complete sheet; frozen sheet qty, wastage, paper cut, paper sheets = ceil((sheets + wastage) / cut), rows, SOB process) → MR from Job Card → RFQ → PO → GRN → QC → stock. Material issue today = MR line issue, movement 'issue' straight out of the store. Dispatch exists (DSP) but "produced" = Job Cards' planned production qty and it posts no stock. No FG item type, no operations, no production entry, no job work, no costing.

## Rules
1. One owner per record: production owns Job Card + release; new `manufacturing` module owns operations, production entries, close, cost; inventory owns every stock posting and FG QC; dispatch owns deliveries.
2. Every floor quantity is a numbered document; mistakes fixed by reversal, latest first, never after the next step used it.
3. Stock only through the ledger with movement types; WIP is real stock of the job (lots in a `wip` location carry jobCardId = special stock; never reservable).
4. In-between operation quantities are operation figures, not stock. Stock posts only: issue to WIP, consumption, FG receipt, QC, delivery.
5. Statuses derived from documents.
6. Figures frozen at decision time (allowances, rates).
7. Postings in the document's own transaction; open-period check; idempotency key.
8. Rights per plant; _own rights.
9. One flow for every Job Card (owner 2026-11-05): no switch, no second flow. Moved open cards stay open and go through Release; complete ones stay complete.

## Job Card statuses
open → released (release + ready check) → in_production (first entry) → produced (last op final) → complete (= technical close; word kept so dispatch/reports don't break); cancelled only while nothing is issued or entered (return it first). Unrelease only while nothing issued/entered. Reopen after close with reason, before cost settled.

## Masters
- Work centre (extend `machines`): plant, operation kinds, min/max sheet size, max colours, speed, makeready minutes, makeready waste per plate change, running waste %, machine rate/hour, crew size + labour rate, capacity hours/day, shifts, outside flag, rates valid-from.
- Operation kinds (code list): cutting, printing, coating, lamination, foil, emboss, spot_uv, die_cut, stripping, pasting, folding, binding, packing; unit in/out; sheet-level or piece-level; SOB field that switches it on; tool needed.
- Routing rule per category (product override): ordered ops, required, default work centre.
- Reasons: waste, downtime, QC reject, close short.
- Inventory mark on every item (owner 2026-11-05): Store Inventory or Floor Inventory, set on the master (ink starts as floor). See Floor material below.
- Shifts; shop-floor people (no login); FG item type (one per product, auto-made); location kinds wip / fg / vendor; settings (enabled + date, waste over allowance warn/approve/block, tolerance between steps, FG QC per category, FG over-receipt %, ink/glue rule); number ranges MI-, MRT-, PE-, JWO-, JWI-, FQC-.

## Documents
- Release gate (owner 2026-11-05): the MR reads Stock Complete once every line is decided and all it still needs is held for the job (worked out, never typed; SAP keeps an order's material status the same way). Part posted stays Approved. Release goes only then; free stock another job can take does not count, and an item on the MR beyond the plan counts too. Paper never passes; other material passes only by the release-short right with a reason, or the plant's warn rule. Fulfilled comes later, when all is issued.
- D1 Release (Job Card action): ready check = artworks approved; printing plates done or reused, a tool only a step after printing needs (coating plate, die, foil, emboss) warns with a reason (owner 2026-11-05: printing can start before it is ready); MR approved and paper reserved for full paper sheets, short paper always refuses; inks and other materials short stop it too (owner 2026-11-05: SAP's no release), and the right jobcardgenerate_release_short goes on with a reason (SAP's user decides); a plant setting, changed on Jobs on Floor, can make it only a warning; every op has a work centre; order not on hold. Freezes the check; makes operations.
- D2 Operations (job_card_operations): seq, kind, level, row (piece-level), planned work centre, outside + supplier, units, UPS, planned qty in/out, frozen allowance, planned setup/run minutes, planned date/shift, tool ref, status, good/waste (derived). Available to op n = good out of op n-1 (converted) − already taken. Cutting available = paper sheets in WIP × paper cut.
- D3 Schedule: planned machine/day/shift/sequence; board with load vs capacity. Built: run order per machine and day, a long step spread over its machine's hours (worked out, not stored), forward planning of the steps with no day, a machine changed from the board with a reason, collective release, hold, Excel, the steps on paper from the job's page. An order's delivery date is its date + its ETC days (worked out, not stored). Not built: holidays (owner decides later).
- D4 Material Issue MI-: Job Card, MR, store → plant WIP (job lot), lines from MR lines, batch FIFO + expiry; ≤ MR line still-to-issue; job released; takes its reservation; cancel only while still in WIP.
- D5 Return MRT-: job WIP → store with reason; MR line shows returned qty; job A → job B = return + issue.
- D6 Production entry PE-: operation, actual work centre (+reason), date, shift, crew, entered by, start/end, setup/run min, downtime lines, counters, OK-sheet approval, good, makeready waste, running waste, waste by reason, per-row pieces after die-cut, final flag. Checks: good+waste ≤ available + tolerance; waste vs frozen allowance; times; open period. Posts: first op consumes paper from WIP; packing posts FG receipt per row/batch into FG quality stock. Undo: latest entry of an op only; reversal; refused if FG already QC'd/dispatched.
- D7 Job work JWO-/JWI- (if used): Rule 55 challan, vehicle, e-way bill, expected return, HSN/value; supplied material WIP → vendor; inward = that op's entry; 1-year alert; ITC-04 data.
- D8 Final QC FQC- (from FG receipt): sample, checks, photos, inspector, accepted/rejected/rework; quality → usable / blocked.
- D9 Dispatch (plants on): only QC-passed FG; lines pick FG lots; dispatched posts delivery; cancel reverses.
- D10 Close: all ops final/skipped, no job work out, FG QC decided, job WIP 0 (return or write off with approval), no usage waiting for floor stock; frozen reconciliation; dispatch continues after close.
- D11 Job cost: planned frozen at release; actual from ledger + entries; sheet cost split by UPS share; variance; FG on hand revalued.

## Floor material (owner 2026-11-05)
Floor material is bought in big packs for many jobs (ink, about 200 Kg a tin; a small job takes 1 Kg). Paper and sheets are bought to the job's need and are not floor material. One item, two places (Main Store, Production Floor), never two stock books.
- What it is: ink and glue (owner 2026-11-05). Pantone shades are bought ready, so there is no mixing path.
- Buying (owner 2026-11-05; SAP net requirements): one rule for every job MR line. Stock covers it: held. A PO or RFQ already coming covers it, an advance purchase's too: no new RFQ, the line says what covers it. Nothing covers it: a store item (paper) goes to RFQ from the MR for what is short, and what that PO brings goes to that job's line first (SAP individual requirements, D365 marking); a floor item (ink, glue) never goes to RFQ from a job: its shortage shows as one row per item on the Buying List (Inventory, sum of every job, net of stock and what is coming, SAP collective requirements), and the row makes one Advance MR at the Reorder Quantity or the shortage, then RFQ and PO as usual. So one tin serves many jobs, a cancelled job touches no purchase, and the job line says what covers it. Worked out fresh, in the holds' queue, so a cancelled PO sends the need back by itself. An advance purchase (300 Kg, however packed) only fills stock earlier: a job never depends on it. Goods on order are not held, so Release still waits for QC.
- Holding: every job's ink is on its MR and held by quantity, on no particular tin, floor first, then store (built: approved MR lines hold; the split is worked out from them).
- Moving: Stock Transfer sends any quantity to the floor at any time, and the hold does not change. Only Floor Inventory items go to the floor. To build: a Send To Floor list (what jobs hold minus what the floor has).
- Release: ink held in the store counts. Ink not held in full stops the release; the right to go on, with a reason, passes it, and the plant's rule can make it a warning (owner 2026-11-05). Short paper always refuses, and no right passes it. Material Ready and Partly Ready are words worked out from the job's MR lines, never an MR status (rule 5).
- Using (M3): usage is typed at the process step, pre-filled from the ink calculator and material rules, and the supervisor names the ink batch at entry (owner 2026-11-05: pharma audits ask which batch went into a job). It comes off the floor and counts as issued on the MR line so the hold falls. New movement Used From Floor (261 from the production location) with its own posting path, not MrService.issue: usage is a fact, so it skips the reservation, line and job status checks and keeps only the never-negative lot check. `used_by_job` stays WIP only. The store's issue screen skips floor material. The `at_close` consumables option goes, because floor stock is never issued to a job.
- Freeing a hold (M3): a final-issue mark on the MR line, set by the final entry of the last step that uses the item and undone by that entry's reversal. One ink front and back is one MR line, so the front finishing must never free the back's ink. What waits on Usage Waiting stays held.
- Over the hold (M3): usage posts when the floor physically has the ink, with a waste reason and a variance; other jobs' holds re-derive and show short.
- Short on the floor: the entry always saves; the line waits on a Usage Waiting list until stock arrives (SAP COGI). Stock never goes negative. The batch the supervisor names must be on the floor; otherwise that line waits too.
- With M2 and M3 live together: ink on a job MR has no way out with M2 alone. Release freezes planned cost and each step's planned material (the steps add up exactly to the MR line). Close ends whatever the MR still holds with a reason, or a job with an unused hold can never complete. Film, foil and other WIP materials are typed at their step and post `used_by_job`. One active Production Floor location per plant. The backward batch trace covers WIP and floor usage. A Work In Process list shows job stock.

## Movements to add
issue to job (store → WIP, 311), return from job (312/262), used in production (WIP → out, 261), to vendor / used at vendor (541/543), production receipt (→ FG quality, 101), QC result (321/350), delivery (601/602). Old direct 'issue' kept for plants off.

## Phases
M0 masters/locations/special stock/settings → M1 release + ops + schedule (lead only; Job Card lifecycle) → M2 issue/return/WIP → M3 production entries + FG receipt → M4 FG QC + dispatch from FG → M5 job work → M6 close → M7 cost + reports → M8 screens + browser journeys (alongside). Go-live: every Job Card on the one flow from the cutover.

## Exception flows (added in v2)
- E1 Order qty up after release: card grows (existing ceil(extra/UPS) + supplementary MR) only while its first sheet step has no final entry; ops planned qty grow; else extra goes back to order pending for a new Job Sheet.
- E2 Order qty down: running job never cut automatically; planner may lower planned qty of steps with no entry; extra paper returned (D5); pieces above become free FG.
- E3 One order on a ganged card cancelled: "Stop row" (reason, right): row's piece steps skipped, its die-cut pieces entered as waste "order cancelled"; order cancel allowed once each of its rows is stopped or card closed (sales cancel rule changes).
- E4 Reprint RP-: rows short + extra pieces; extra sheets = max ceil(extra/UPS) + makeready allowance; supplementary MR for paper; round 2 on sheet ops; approval by amount; close waits for rounds.
- E5 Rework after FG QC: blocked FG -> job WIP -> rework op -> receipt again into quality -> new inspection.
- E6 FG value: planned cost per piece frozen at release (standard-cost logic); settlement revalues FG on hand.
- E7 Night shift: entries take the day the shift started; real timestamps stored; refused in closed period / future / before release.
- E8 CTP plates: items (Nos); count from printing plate process step; issued by MI, used up at printing; remakes with reason + extra issue.
- E9 (replaced 2026-11-05): no classic flow. A card counts for dispatch once it is produced; a moved complete card counts as made.
- E10 machine breakdown: actual work centre on entry with reason; allowance stays planned unless changed (change log).
- E11 concurrency: lock job then operation; idempotency key.
- E12 back-dated entries allowed while period open and quantities fit at that moment.
