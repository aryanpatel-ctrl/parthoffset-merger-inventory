# Rev3 PDF check: the platform against Printing_ERP_Implementation_Rev3

2026-12-24. This is a read-only check of code version f0bc02e3, with manufacturing fully restored. Nothing was changed.

The detailed tables are in [rev3-check/](rev3-check/). They have one row per PDF requirement, each with file:line evidence:

| File | PDF pages covered |
|---|---|
| A-order-to-release.md | 1–7, plus their states, screens, database, exceptions and tests |
| B-operations-and-exceptions.md | 8–13, exceptions 1–18, tests 11–14 and 21–25 |
| C-finished-goods-to-close.md | 14–17, approvals, period, tests 15–20 and 30, open decisions |
| D-what-exists-today.md | a map of today's manufacturing: documents, statuses, size, links |

## 1. Short answer

The whole chain from order to dispatch already exists and works. The PDF asks for a stricter factory than the one we built. Most rows are "built, but differently"; few are fully missing. Across about 520 requirements:

| | Order → release (p1–7) | Run → exceptions (p8–13) | FG → close (p14–17) | Total |
|---|---|---|---|---|
| Built as the PDF says | ~72 | 33 | 33 | **~138** |
| Built, but different | ~95 | 95 | 79 | **~269** |
| Missing | ~19 | 23 | 12 | **~54** |
| Clashes with an earlier owner decision | ~14 | 7 | 1–4 | **~23** |

So a "drastic change from the start to the end" is fair. This is not because things are missing. It is because the PDF changes **how documents are controlled**:
- release as its own step
- reservations as stored records
- a mode choice at every start
- lots through production
- exact status names
- second-person approvals
- hard blocks where we now allow a warning plus a reason

## 2. What already matches and should be kept

- **Artwork:** versions, client decision and file hash.
- **Job Sheet:** one product per sheet (gang jobs are already removed, as the PDF says).
- **Sheet quantities** (test 02: 2,500 net, 2,805 gross) and the **ink formula** (test 03).
- **MRP:** netting, pack rounding (test 08: 43 kg → three 20 kg tins) and no duplicate requests (exception 14).
- **Receiving:** QC hold, rejection and supplier return. Expired lots never count as supply (test 28, exception 19).
- **Issued stock** stays tied to its job on the floor (test 26).
- **Readiness check before start:** material, tools, machine, operator and first piece.
- **In-process QC by quantity:** accepted, rejected, rework and on hold must add up. Only accepted quantity can be transferred, so "transfer 900, then 1 more" fails (exception 15).
- **Job work:** challans matched line by line. The 2,700 / 2,650 / 30 / 20 example works, and closing is refused while goods are outside (exception 7).
- **Machines:** a machine that is down can't be started (start only). Overlapping machine bookings are refused (exception 3).
- **FG receipt into QC** and final QC splits. Dispatch takes only released goods and posts once. Proof of delivery is recorded. Customer returns go to quarantine, capped at what was sent.
- **Ledgers:** the stock ledger and audit log can only be added to, and a reversal is linked to the posting it reverses. Lot trace works both ways for material.
- **Engine parts:** the document engine, stock ledger with job/vendor/order stock, masters, capacity calendar, and dispatch reading FG by order.

## 3. The biggest gaps

1. **There is no Release step.** "Submit to production" does everything at once: Operation Cards, machine bookings, the draft issue and the floor transfer. The work order goes open → not_started → in_process → completed → closed, with no Approved, Released or Technical close. The production plan is not a record with its own statuses (Draft > Capacity checked > Approved > Released).
2. **An Incomplete calculation never blocks.** A missing ink reading is skipped with a note, a side with no PDF counts as 25% coverage, and a finish with no item is only noted. At submit these are warnings that a reason can pass. The PDF says Incomplete is never zero and blocks release (exception 20, test 27).
3. **Glue and packing are typed by hand, not calculated** (test 05). Coating and film are worked out on press sheets, not on the input of the step that uses them (test 04).
4. **Reservations are worked out, not stored.** Stock is held when the MR is approved, per item and plant, and calculated each time. The PDF wants a reservation record per lot, made at release, that moves with the lot to the floor (Requested > Active > Part used > Consumed). Tests 09 and 10 now hold part of the stock instead of refusing.
5. **Start doesn't ask In-house or Subcontracting.** The first entry quietly records In-house. There is no record of planned vs actual mode, who decided, or why. A card goes all-inside or all-outside, so the PDF's split (1,000 inside + 1,670 outside) is not possible (tests 21–23, exception 17).
6. **Downtime has only running / ended.** There is no Under repair > Tested > Released, no maintenance sign-off, and no **Create job work** on the downtime entry; the button is on the Operation Card. A downtime can be entered only after Complete. The PDF raises it during the run (tests 24–25, exception 18).
7. **Printed and cut work has no lots.** Material lots are traced, but printed sheets, blanks and cartons are not linked through production events. A late defect can't be followed to the shipments it reached (exception 11, test 20).
8. **Tools and plates have no lifecycle.** Tools are only active or inactive. There is no issue/return, usage count, condition, drawing revision or booking. A damaged die doesn't block die cutting (exception 13, test 11). There are no blank plates: plates are bought processed (test 29).
9. **Second-person control is mostly missing.**
   - A user can approve their own record ("approve own" rights).
   - Masters and rates have no maker ≠ checker and no versions; an item with stock can be made inactive.
   - These have no approval: mode change, job work from downtime, concessions, reversals and job close.
   - Rates have no effective dates and are not frozen at release.
10. **Missing documents:**
    - shift handover with a count check (exception 6)
    - change request (exception 2)
    - correction with an independent approver (exception 16)
    - scrap record with its states
    - cancellation with "pending" (exception 10)
    - customer complaint / corrective action (exception 12)
    - a Stock Count **screen**: the server part exists but shows the system quantity, so counts are not blind
11. **Period control** is one "frozen up to" date, and a special right can still post inside it. The PDF wants Open > Closing > Closed periods that check for unposted entries first (test 30).
12. **Duplicate protection** uses a 20-second guess, not an event ID. Reversing twice reverses an older entry instead of failing. A retried request can make a second document (exception 1, test 16).
13. **Job close misses three checks:** WIP transfers in transit, tools still at a job worker, and Subcontracting Orders (test 19).
14. **Tolerance** is over-only, per item or plant, default 0. The PDF wants it per customer or order, with over and under limits, and a special right can ship above it (exception 8).
15. **Status names differ almost everywhere.** We use our own codes plus ERPNext words. The PDF says to use its exact names in the database, screens and reports.

The code also has some duplication worth cleaning up in a rebuild:
- Two layers for job work: the Job Work Challan inside the Subcontracting Order.
- Four kinds of QC on the floor.
- Every step calculation carries two flows split by a cut-over date.
- Confusing names: our "Job Card" is the PDF's work order, and our "Operation Card" is its process order.

## 4. Where the PDF clashes with earlier decisions (you need to choose)

| # | PDF says | You decided earlier | Choose |
|---|---|---|---|
| 1 | Use its exact status names | ERPNext words (2026-12-01) | PDF names / keep ERPNext / PDF names on screens only |
| 2 | Bill of materials per step; glue and packing calculated | No BOM; other material typed on the Job Card (2026-11-11, 11-17) | Calculated BOM lines / keep typed |
| 3 | Incomplete is never zero and blocks release | Skip missing ink with a note; 25% coverage when there is no PDF (2026-11-04) | Hard block / keep warning |
| 4 | Reserve at work order release; the reservation moves with the lot | Hold at MR approval (2026-11-17) | Release / keep MR approval |
| 5 | Every start asks In-house or Subcontracting; Start is disabled until one is chosen | Ask once, then automatically In-house; "internal" never asks (2026-12-03) | Ask every start / keep once |
| 6 | A maintenance ticket opens automatically | Nothing automatic (2026-12-02) | Automatic / button on the downtime |
| 7 | Downtime can be raised during the run | Breakdown only after Complete (2026-12-03) | PDF / keep |
| 8 | Production cost, variance, rate versions | No cost for now (2026-11-17) | Bring cost back / later |
| 9 | Service PO and billing match for job work | No purchase invoice (2026-11-16) | — |
| 10 | Challan and dispatch need vehicle, e-way bill, HSN | E-way bill later (2026-12-02) | Required / optional |
| 11 | A failed lot stays blocked; release only with an approved concession | Inspector may accept a failed reading with a note | Concession with approval / keep |
| 12 | Planning policy with min/max/reorder/floor levels | Kept (12-23 removal was undone) | ✓ already matches |

## 5. Where the PDF contradicts itself (you need to choose)

1. **Who can start job work:** page 29 says the Operation start buttons are the **only** way into a run or a job work order. Page 12 / exception 18 create job work from the downtime entry, and rework creates child orders. Are those exceptions to the rule?
2. **Who approves a mode change:** the supervisor (pages 8 and 25) or the production manager (exception 17)?
3. **"Operation quantity"** while lots arrive over time: planned, released or accepted input? Does "already processed" include waste and output still awaiting QC?
4. **Status per lot or per operation:** page 21 says "run this cycle per lot" but gives one status chain per process order.
5. **Restart after breakdown:** maintenance alone (page 25) or the supervisor (page 24, exception 5)? Page 36 asks for both. Which comes first?
6. **Plates:** made in-house from blank plates (pages 4, 59) or bought processed (step 11 says "decide")?
7. **Three different tool / plate status lists** (pages 4, 21, 23).
8. **Yield:** plan each step backwards (page 3) or one combined allowance (page 3 rule, test 02)?
9. **Sales order vs sales line:** the same status list is given for both.
10. **"Transport document at goods issue"** (page 36): at dispatch, or at issue to the floor?
11. **Page 63 open decisions:** plate making, release policy, mode roles, downtime job work approver, tolerance, floor items, replenishment values, QC sampling, valuation, accounting link, approval limits. File C has what the platform assumes today for each.

## 6. Proposed rebuild plan (start to end)

Keep the engine (section 2). Rebuild the manufacturing documents on top of it, in this order. Each phase ends with the PDF's own tests for that part, run as automated tests:

| Phase | What | PDF tests that must pass |
|---|---|---|
| 0 | Your answers to sections 4 and 5 | — |
| 1 | **Foundations:** exact status lists; event ID on every posting (retry = same result, different data = refused); maker ≠ checker and versions for masters and rates; Location "counts as free stock" flag; unit conversions with supplier and effective dates; Period document | 06, 17, 30 |
| 2 | **Prepare the job:** Job Sheet revision with calculation lines Complete / Incomplete (never zero); BOM line per consuming step (ink, film/coating on the step input, glue per piece, packing by pack size, blank plates); tools and plate sets with a lifecycle; tooling request | 01–05, 07, 29; exc. 20 |
| 3 | **Plan and release:** Work Order Draft > Approved > Released; production plan with capacity check; release checklist (Complete calculation, plates Ready, no order hold, QC plans, vendor slots) listing blockers with owners; stored reservations per lot made at release; MRP and planning policy | 08–10, 26–28; exc. 3, 14, 19 |
| 4 | **Run:** process orders made once at release; Operation start with In-house / Subcontracting and split; readiness check; production events with event IDs; output lots and lot links; inspection per transfer lot; WIP transfer by released quantity; shift handover | 11–13, 21–23; exc. 1, 6, 15, 16 |
| 5 | **Job work and downtime:** one subcontracting layer (job work order + challan + inward match + vendor balance); downtime lifecycle with maintenance release; Create job work for the remaining quantity | 14, 24, 25; exc. 5, 7, 17, 18 |
| 6 | **Exceptions:** change request, correction with independent approver, scrap record, cancellation (pending until settled), hold propagation through lots to shipments | exc. 2, 4, 9, 10, 11, 13 |
| 7 | **Finished goods and dispatch:** FG receipt > QC hold > released; delivery statuses; tolerance per customer/order; complaint and corrective action; customer return | 15, 16; exc. 8, 12 |
| 8 | **Close and control:** reconciliation and technical close with every open record listed; job cost and variance (if you bring cost back); blind stock count screen; period close | 18, 19, 20, 30 |

When each phase is done:
- The PDF's tests for that part run automatically.
- The screens get one browser walk.
- I report to you before the next phase starts.

Old data stays readable. Old jobs finish on the old flow, and new jobs use the new one from a cut-over date. Nothing goes live until you say so.
