# Manufacturing: second review against ERPNext's code (2026-11-15)

The owner asked to check once more that our flow and screens work as ERPNext's do. Three read-throughs of ERPNext's code
(`erpnext-reference/`: work_order.py/js, job_card.py/js, workstation.py/js, stock_entry.py, quality_inspection, the
subcontracting controllers, the manufacturing reports) were compared with ours. This lists what is the same, what
differs, and what we do about each. Deliberate differences stay (no BOM, no Production Plan, gang jobs, always through
WIP, the order's own FG stock, connections in the left panel).

## Same as ERPNext
- Job statuses Not Started, In Process, Completed, Stopped, Closed; Stop / Re-open; a stopped job takes no posting.
- Submit makes one card per operation and books them on their machines (capacity planning, behind a setting).
- A step can't take more than the step before it gave; no material, no work; a stopped or closed job blocks its cards.
- Finish uses up WIP in proportion (backflush on material transferred); over-production % caps it; scrap value comes off
  the finished goods; a corrective card's cost goes into them behind a setting; planned against actual cost.
- Finished goods can't be used until inspected; categories can skip it; dispatch is against the order, capped by stock.
- Job work: sent → partly received → received; inwards can't be future-dated.

## Gaps, and what we do

### Work Order (our Production Job)
| # | ERPNext | Ours now | Do |
|---|---|---|---|
| W1 | Process loss is a quantity on the job; complete when produced + loss ≥ qty | A short last receipt just completes it | **Match**: the last receipt books what is short as process loss, shown on the job |
| W2 | Close is only to close a job short; Completed is the end | Close after Completed too | **Match**: Close from not started / in process / stopped; a completed job's figures freeze at completion |
| W3 | Closed can't be resumed | Re-open closed, with a reason | **Match by default**: setting `manufacturing.reopen_closed` (off) |
| W4 | Close with WIP still there; Return Components on Closed / Completed | Close refused until WIP is empty | **Match**: Close leaves WIP; "Return of leftovers" on completed and closed jobs, with a to-return bar |
| W5 | Reservation released on Stopped | A stopped job keeps its holds | **Match**: holds freed on Stop, back on Re-open |
| W6 | Operating cost per receipt: a step's remaining actual ÷ its remaining output; planned when none yet | All actual − charged, × pieces ÷ left | **Match** |
| W7 | No entry or cancel against a stopped job | A receipt can be cancelled, leftovers returned | **Match** |
| W8 | Submit refused if the Sales Order is closed or on hold | No such check | **Match** |
| W9 | Dashboard: produced / in progress / lost bar; material transferred; actual start, end, lead time | Received bar only | **Match** |
| W10 | List colours Not Started red, In Process orange | Orange, yellow | **Match** |
| — | Draft Manufacture entry reviewed before submit | Finish posts from its dialog | Keep ours (the dialog is the review) |

### Job Card (our Operation Card) and the shop floor
| # | ERPNext | Ours now | Do |
|---|---|---|---|
| J1 | Start → Work In Progress; Pause → On Hold; Resume | Start leaves it Open; no On Hold | **Match**: statuses Open, Work in progress, On hold, Completed, Cancelled |
| J2 | Start asks the employee (and the start time); an employee can't be on two cards at once | Start asks nothing; no operator check | **Match**: Start asks the operator; refused while that operator runs another card |
| J3 | Card form: Start / Pause / Resume / Complete with a live timer; total time, actual start / end | Only New entry on the form | **Match** on the Operation Card page; the timer HH:MM:SS |
| J4 | Workstation working hours, holiday list, overtime, minutes between operations, capacity-planning days, same sequence in parallel, clashes with time logs | Plant shifts and holidays only | **Match** (item 3): a machine's own hours; settings minutes between operations (10), overtime (off), production on holidays (off), planning days (120); a gang job's product branches in parallel; downtime counts as taken |
| J5 | In-process Quality Inspection from the Operation | None | **Match** in item 4: a check list may belong to an operation |
| J6 | List: Open red, WIP orange; expected start / end | No booking column | **Match** |
| J7 | Plant Floor filters by status | None | **Match** |
| — | Sub-operations, scrap items per card, batch split, any free machine of a type, capacity > 1 | — | Not now: a press runs one job; scrap is weighed at the receipt |

### Quality, job work, dispatch, reports
| # | ERPNext | Ours now | Do |
|---|---|---|---|
| Q1 | One inspection per item row; template parameters: numeric min / max, text value, formula; readings 1–10; any row rejected rejects it, unless manual | One pass / fail list per receipt | **Match** (item 4): check lists per category (and operation), numeric and text readings, per product on a gang receipt; sample size 1 by default and ≤ the lot; print |
| Q2 | Supplied items sent, used at the receipt in proportion; service cost per piece into the FG rate; rejected qty at the receipt | Only the job's own goods; no bill; no rejected | **Match** (item 5) |
| Q3 | Pick List | None | **Match** (item 6) |
| Q4 | Delivery capped at order qty + allowance % | Capped by stock only | **Match**: setting `dispatch.over_delivery_pct` (0) |
| Q5 | Reports with charts; Process Loss with value; Job Card Summary by workstation; Downtime per entry; QC Summary; Cost of Poor Quality; Production Analytics | Tables only | **Match** after items 3–6 |
| — | Partial customer return | Cancel the dispatch | Later (sales side) |

## Build order
1. Item 3 with J4: machine hours and the scheduling rules.
2. J1–J3, J6, J7: the Operation Card's statuses, Start / Pause / Complete on its page, the operator check.
3. W1–W10: the job's process loss, Close, returns, holds, cost, dashboard.
4. Item 4 with J5, Q1: check lists.
5. Item 5 (Q2), item 6 (Q3), then Q4 and the reports (Q5).

## Status
**Built 2026-11-15** (migrations `0140_machine_hours`, `0141_job_flow`):
- **Item 3 with J4:**
  - `machine_working_hours`: a machine's own hours, set from its row on Machine Planning (none: the plant's shifts).
  - Settings `manufacturing.mins_between_operations` (10), `allow_overtime` (off: booking ignores the hours when on), `production_on_holidays` (off) and `capacity_planning_days` (30).
  - Each step is booked after the step it takes from plus the gap, so a gang job's products run side by side.
  - Downtime holds the machine: a hand booking over it is refused.
  - The board shows each machine's hours and its own working time, and the planning rules in the left panel.
- **J1–J3, J6:**
  - Operation Card statuses: Open (red), Work in progress (orange), On hold (blue), Completed, Cancelled. `OperationCardService.settle` sets the status from the card's runs and entries: Start → work in progress, Pause or downtime → on hold, Resume → back.
  - Start asks the operator when the plant has floor people, and refuses one already running another card.
  - The card's page has Start / Pause / Resume / Complete with an HH:MM:SS timer, and shows its total time and actual start / end.
  - The list has an On hold tab and a Booked column.
- **W1–W10:**
  - A final receipt short of the job books the shortfall as process loss (`production_receipts.process_loss`), shown on the job and in the Finish dialog.
  - Close is only for not started, in process or stopped jobs, and is allowed while material is still in WIP. Return leftovers works on completed and closed jobs (a closed job's frozen figures take the return).
  - A closed job is re-opened only with the setting `manufacturing.reopen_closed` (off).
  - `JobHoldsService` frees the job's MR holds on Stop, at completion and on returns after it, and holds them again on Re-open or a receipt cancel (`job_hold_releases`).
  - A receipt charges each step's time as ERPNext does (`production_receipt_operations`).
  - Submit is refused when an order is closed or cancelled. A stopped job takes no receipt cancel and no return.
  - The job shows a received / process-loss bar, the Operation Cards bar (in progress, on hold), and actual start, end and lead time.
  - List colours: Not started red, In process orange.

**Item 4 built 2026-11-15** (migration `0142_qc_check_lists`):
- **QC Check Lists** (Manufacturing › QC Check Lists; ERPNext: Quality Inspection Template). A list is for the final check of its categories (none: every category without one of its own) or for one step's in-process check. Its parameters are numbers (min / max, unit) or texts (an expected value, or judged by hand). One final list a category, one default.
- **Readings** (`domain/qc-readings.ts`, as ERPNext's quality_inspection.py):
  - A number passes when every reading (1–10) is within its min and max; a number with no reading fails.
  - A text passes when it reads as expected.
  - A row judged by hand keeps the result given (pass, fail or not applicable).
  - Any failed row fails the check.
- **The FG Quality Check:**
  - Each product of a receipt is judged on its own category's list (gang receipts too); `fg_quality_check_lines` keeps its list and readings. Without a list, the default carton checks, judged by hand.
  - A product that failed with nothing of it rejected needs a note.
  - The sample is 1 to the lot (default 1).
  - The check's page shows each product's readings, and ⋯ prints the QC report.
- **In-process checks** (PQC; J5): on an Operation Card, Create ▾ In-process quality check takes its step's list for its product's category. It is accepted when every reading passes, else rejected; no stock moves. It is listed in the card's Quality group, and cancelled with a reason (API).

**Item 5 built 2026-11-15** (migration `0143_job_work_supplied`; ERPNext: Subcontracting Order and Receipt):
- **Store material sent** (ERPNext: supplied items): a challan also sends store material the job worker works with (`supply_to_job_worker`; the challan form offers the job's MR items in the store). It goes against the job's MR line for the item: issued to the job, taking that line's hold. An item the job's MRs do not ask goes from free stock only.
- **At each inward:** store material used goes into the job's work in process (`back_from_job_worker`), so the finished goods carry its value (ERPNext: the consumed supplied items in the FG rate). The rest comes back to its store (`supplied_back_to_store`) and its MR line asks it again. The inward dialog proposes the used part in the same share as the job's work that came back. Cancelling an inward or the challan puts it all back as it was.
- **The job worker's charge:** a rate a unit of the step's good, set on the challan (ERPNext: the service item's rate). Each inward charges rate × its entry's good. That charge is the outside step's cost: on the cost sheet (`jobWork`) and carried by the receipts as the step's time is (W6).
- **The job worker's bills:** Create ▾ Job worker's bill (number, date, taxable, GST) on the challan; the page shows charged, billed and the difference; a bill is cancelled with a reason (API).
- **Rejected pieces at the inward:** recorded as the step's waste on the inward's entry, by reason (no separate rejected warehouse).

**Built 2026-11-16:**
- **Q3, the Pick List:** Create ▾ Pick List on a job. Its MRs' open lines, where each is picked from (the Material Issue's lots: earliest expiry, then the oldest), bin by bin, and what is short. It prints, and Make the Material Issue issues what was picked.
- **Q4:** `dispatch.over_delivery_pct`: set, a line goes at most that % over the order; empty (default), up to what was produced (the owner's rule).
- **Q5, the reports:**
  - New: Process loss (lost × cost a piece), QC summary (rejection rate, in-process checks), Cost of poor quality (corrective and rework cards' time and cost, reprints) and Production analytics (weekly or monthly).
  - The jobs report shows age, lead time and process loss.
  - A chart on every report.
  - A workstation filter on the operations and waste reports.
  - Downtime Analysis lists each entry (operator, from, to, minutes, remarks) and filters by workstation.
- **J7 and other small screen gaps:** the Plant Floor filtered by state and type, an in-process check's own page, the machine screen's progress bar, and the jobs list's Produced column.

**Left:** the final full runs and the merge.
