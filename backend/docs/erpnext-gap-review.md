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
