# Production Planning: ours vs ERPNext (2026-12-01)

The owner asked for a deep dive into one feature at a time, starting with Production Planning: front end, back end and database, on both sides, with a real entry in each.

- **ERPNext side:** ERPNext v16.37 (the bench at `frappe-bench`). Its code was read, and a full real entry was made on the sandbox site `test.localhost`: sales order → Production Plan → Material Request → 3 Work Orders → 9 Job Cards scheduled on 3 workstations, with a holiday, working hours, capacity 2 on one machine, and a job too big to fit. The owner's earlier ERPNext site `parthoffset.localhost` was only read. It turned out to be a CNC demo with no printing setup and no planning customisation.
- **Our side:** the working tree's code was read, plus the real planned jobs in `parthoffset_dev` (25 jobs, 133 Operation Cards, 131 booked).

## 1. The two flows side by side

| Step | ERPNext | Ours | Verdict |
|---|---|---|---|
| Demand | **Production Plan**: Get Sales Orders (or MRs) → Get Finished Goods. One plan can cover many orders | Order → SOB → ArtWork → **Job Sheet / Gang Job**, where several orders are ganged on one sheet → **Job Card** | Different by design. Our Job Sheet / Gang Job does the "many orders into one production" job, and it also has to gang by sheet, which ERPNext can't |
| What to make | Plan line: item, BOM, planned qty, **Planned Start Date** (editable) | Job Card: products, press, paper, cut. **No planned start date** | **Gap**: no planned start date |
| Raw materials | Plan explodes the BOM → Material Request Plan Items → Create Material Request (one per order and type) | Materials from Job Sheet paper + PDF ink + typed on the Job Card → **Create MR** (one per Job Card) → Review | Different by design (no BOM) |
| Operations | Work Order operations copied from the BOM / Routing, time = BOM time × qty | Plan steps from the card's own steps or its routing. Time = make-ready + planned-in ÷ machine speed. The planner can add, remove and reorder steps and pick machine and tools | **Ours is richer** (sides, passes, gang branches, speeds per machine) |
| Release | Submit Work Order → **one Job Card per operation, scheduled at once** | Send for material issue → **one Operation Card per step, booked on its machine at once** (setting `plan_on_submit`, on by default) | Same |
| Statuses | WO: Not Started → In Process → Completed / Stopped / Closed. JC: Open → Work In Progress → On Hold → Completed | Same words (built after the 2026-11-15 review) | Same |

## 2. Scheduling (capacity planning)

| Rule | ERPNext | Ours | Verdict |
|---|---|---|---|
| First step starts | At the Work Order's **planned_start_date** | At **now** (or when "Plan on machines" is clicked) | **Gap**: can't plan a job to start next Monday |
| Next step starts | Previous step's end + `mins_between_operations` (**0 counts as 10 min**). Same `sequence_id` runs in parallel | Previous step's end + `mins_between_operations` (0 really is 0). Gang products branch in parallel after the sheet steps | Same idea; ours handles gang branches |
| Gap between two **different** jobs on one machine | Yes: the clash end + gap | No: the gap is only between one job's own steps | **Gap** |
| Machine choice | The card's workstation; if only a **Workstation Type** is given, **any free workstation of that type** | The machine is fixed before booking (press, plan step, routing, Process Master, first that can). Never a search among same-type machines | **Gap** |
| Parallel jobs on one machine | `production_capacity` (e.g. 2 pasting tables) | Always 1 | **Gap** (a press is 1, but pasting, packing and manual tables can be more) |
| Working time | Workstation working hours, else round the clock | Machine's own hours, else **the plant's shifts**, plus the working-days setting | Ours is better (no empty hours means 24 h) |
| Holidays | Workstation holiday list. **Bug: the holiday move is never re-checked for clashes**, so in the demo 3 jobs were booked on Printing at 09:00 on a capacity-1 machine | Holiday List machine → plant → company (built today, 0234). Clash is checked after skipping holidays | Ours is correct. Don't copy ERPNext's bug |
| Split over shifts and days | One **Job Card Scheduled Time** row per working slot (09–13, 14–18, next day 09–09:20) | One planned start and end per card spanning the breaks | **Gap**: per-slot rows give the machine's real load per day |
| No free slot within N days (default 30) | **CapacityError: the Work Order submit is refused** ("Unable to find the time slot in the next 30 days for the operation Printing") | The card is left unbooked; on submit the skipped list is **thrown away** and nobody is told | **Gap**: must at least tell the user |
| Booked time blocks the machine | Only draft cards with no time yet (a submitted card's slots stop blocking) | Every non-cancelled card's booking plus downtime | Ours is stricter |
| Actual time against the plan | Logging time that clashes with another card's actual or scheduled slot is refused (`OverlapError`); one employee can't be on two cards | Operator can't run two cards (built). Start doesn't check the booked time | Partly the same |
| Re-planning | None automatic; a manual Job Card gets no schedule | None automatic; **Plan on machines** re-books open cards; **Book by hand / Take booking off** per card | Ours has more (manual book), but book-by-hand ignores step order |
| Planned dates on the job | Work Order **planned_start_date / planned_end_date**, plus per-operation planned start and end in its Operations grid (ERPNext shows only the last slot: a bug) | Not on the job page. Only on Operation Cards, the Operation Card page and the Machine Screen | **Gap** |

## 3. Screens

| Screen | ERPNext | Ours |
|---|---|---|
| Plan document | Production Plan form (sales orders, items with Planned Start Date, raw materials, Create ▸ Work Order / MR, Status ▸ Close / Re-open, progress bar) | Production Planning page: the job, products, **operations in order** with machine and needs; Save plan / Create MR. **No dates** |
| Job | Work Order: Planned Start / End, Actual Start / End, Lead Time, Operations grid with planned times | Work Order page (ProductionJobDoc): progress bars and actual start, end and lead time (built today). **No planned start / end** |
| Machine load | Work Order calendar / Gantt (planned dates); Job Card calendar (**shows only actual time logs**, so scheduled cards never appear) | **Machine Planning board**: one row per machine, working time shaded, bookings, downtime, holidays, hours per machine. Read-only, no drag | Ours is better here; ERPNext has no per-machine board |
| Workstation | Working Hours tab, holiday list, capacity, status, Job Cards tab | Machine form: hours modal (on the board), holiday list (built today) |
| Plant Floor | Floor with workstation status cards, stock summary | Shop Floor + machine console. Machine Screens is off the menu |
| Reports | Production Plan Summary, **Production Planning Report** (job vs raw-material availability), **Work Order Summary** (planned vs actual dates, age), **Job Card Summary** | loss, QC, production, downtime. **No planned vs actual report, no material-availability-per-job report** |

## 4. What to change, ranked

**To match ERPNext (same design and working):**
1. **Planned Start Date on the job** (ERPNext plan line and Work Order `planned_start_date`). The Production Planning page gets the field; booking starts from it, not from now; default now.
2. **Planned Start / Planned End on the Work Order page** (`planned_start_date`/`planned_end_date`), and the operations table shows each step's planned start and end. These come from the bookings.
3. **Scheduled time per working slot** (ERPNext Job Card Scheduled Time): a child row per slot on the Operation Card, so a day's machine load is exact. The board and the card show the slots.
4. **No-slot rule:** ERPNext refuses the submit. Proposal: a setting `manufacturing.no_slot` = **refuse** (ERPNext) / **warn**. The planner always sees which steps couldn't be booked and why. Today it is silent.
5. **Workstation Type booking:** a step may name a Workstation Type instead of a machine; booking takes the first free active machine of that type, as ERPNext does.
6. **Production capacity per machine** (`production_capacity`, default 1): pasting tables, packing and manual work can run more than one job at once.
7. **Gap between jobs on one machine:** `mins_between_operations` also applies after another job's booking, as ERPNext does. Keep 0 = 0. ERPNext's "0 means 10" is a hidden default; ours stays explicit.
8. **Clash check on actual time:** a time log or Start that clashes with another card's actual time on the same machine is refused (`OverlapError`); a machine already running another card can't start a second (unless capacity > 1).
9. **Reports:**
   - **Work Order Summary** (planned vs actual start and end, delay, age)
   - **Job Card Summary** (per card: planned, actual, time)
   - **Production Planning Report** (per job: materials needed vs in stock vs coming)
10. **Book by hand keeps the order:** booking a step before its previous step's end is refused, and later steps move after it (re-plan the rest).

**Keep ours (better than ERPNext, or by design):**
- The Machine Planning board (ERPNext has none per machine).
- The plant shifts as default working time.
- The correct holiday clash check.
- Gang branches.
- Per-machine speeds and make-ready.
- Job Sheet / Gang Job instead of a Production Plan.
- One MR per Job Card through Review (no BOM).

**Owner question:**
- ERPNext has a **Production Plan** document that takes many sales orders at once and makes the Work Orders and Material Requests. In our flow the **Job Sheet / Gang Job** already groups orders, and the Job Card is the Work Order.
  - **Option A:** keep that, showing ERPNext's words where they fit.
  - **Option B:** add a real Production Plan screen above the Job Cards (choose several Orders → make their Job Cards and MRs in one go).

## Owner decisions (2026-12-01)
- Keep Job Sheet / Gang Job as the way orders are grouped: no separate Production Plan screen. Build the 10 items above on top of it.
- No free slot within the planning days: **warn and show it**. The job still goes ahead, and the planner sees which steps weren't booked and why. A setting `manufacturing.no_slot` (warn | refuse) can switch to ERPNext's refusal.
