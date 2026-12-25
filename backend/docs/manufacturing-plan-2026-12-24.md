# Manufacturing from scratch: Step 0 plan

Date: 24 December 2026. Status: **approved by the owner on 24 December** ("remove that and build from the scratch").

Rule book: the owner's PDF *Job sheet to shop floor* (39 pages, "Printing / Packaging ERP workflow"). Every step below
names the PDF pages it follows and the PDF tests (01–20) and exception cases (01–12) that must pass before the step is
called done.

## 1. How each step is built

One step at a time. A step is done only when all six are true:

1. **Server:** the documents, their statuses (PDF pages 15–16) and their checks (pages 23–24), with their tests.
2. **The PDF's own tests** for that step pass, with the PDF's numbers (for example 10,000 cartons, 4 per sheet,
   2,805 sheets).
3. **Screen:** in the look of our SOB / ArtWork / Job Sheet screens. Each screen has one button for the next step. A
   blocked button says why on hover. There are no warning boxes.
4. **A walk on a copy of the factory data** (as on 24 December for the Job Sheet). The real data is never touched.
5. **The owner sees it and says OK.**
6. Only then does the next step start. Nothing is committed until the owner says so.

**Rules from the PDF that hold for every step:**
- A missing rate, coverage or conversion is **Incomplete, never zero** (page 2).
- **The maker of a record cannot approve it.** Every override keeps its reason, its user and the time (page 17).
- **A blocked action leaves nothing behind:** no stock, production or reservation rows (page 23).
- **Sheets and pieces are whole numbers.** Every quantity keeps its unit (page 19).
- **Nothing is automatic.** Each document has a button that makes the next one (the owner's rule of 2 December).

## 2. The build order

| Step | What is built | PDF pages | PDF tests and exceptions that must pass |
|---|---|---|---|
| 1 | **Job plan from the Job Sheet:** the route (printing, lamination, die cut, pasting, packing, in order), the yields planned backwards, the material lines (board, ink, film / coating, glue, packing), each line Complete or Incomplete, approval and freezing as one revision | 2, 18 (Job sheet, BOM line, Route editor) | Tests 01 board, 02 ink, 03 glue, 04 routing loop refused, 05 Incomplete blocks; exception 12 missing rate |
| 2 | **Plates and tools:** a tool register (plate sets, dies, blocks by ID, revision, condition, usage), tooling requests, the cycle Ready → Issued → Returned → Inspected | 3, 18 (Tool register) | Plate count (4 colours = 4 plates, a remake = 5); a damaged tool is blocked |
| 3 | **Production plan:** made from an approved and frozen job plan. For each operation: the mode, then the machine or the vendor, the start date, and the end worked out from setup + run time. Production manager approves | 4, 18 | Test 07 duration (30 min setup + 2,805 sheets at 5,610 per hour = 60 min); a step can't start before the one before it ends |
| 4 | **Schedule board:** machines and vendors by day or shift; drag to move; clashes refused; due date check; published versions | 5 | Test 06 slot clash; exception 02 urgent order |
| 5 | **Work order:** made once from the approved plan, with one process order per operation, firm material demand, and tooling requests | 6 | Test 08 made once; test 09 firm demand counted once (2,805, not 5,610) |
| 6 | **Material requirement:** demand netted against free stock and on-time receipts, buying proposals with pack rounding, then the **existing** purchase flow (Purchase Request → RFQ → PO → GRN) | 7 | Test 10 ink tins (43 kg needs 3 tins of 20 kg); exception 06 two jobs, one board |
| 7 | **Receipt hold, release checklist and reservation:** a lot counts only once QC accepts it; all materials are reserved together; release names every blocker | 8, 19 (Release checklist) | Tests 11 receiving, 12 two requests at once, 13 floor reservation, 14 expiry; exception 11 expired ink |
| 8 | **Material issue:** an internal request per operation, picked by lot, store → floor transfer; an extra issue needs a reason and approval; returns | 9, 19 | Exception 01 press spoils 1,000 sheets (3,805 issued = 3,755 used + 50 returned) |
| 9 | **Operation start:** In-house or Subcontracting is asked first; a split by quantity; the choice is locked | 10, 19 | Test 15 mode required; test 16 split; exception 09 planned in-house, sent outside |
| 10 | **Shop floor:** setup and first-off check, run and output entry, in-process QC (accepted / held / rework / rejected), WIP passed on, shift handover, corrections | 11, 19 | Tests 19 all-or-nothing posting, 20 partial transfer; exceptions 04 handover, 07 partial transfer, 08 wrong entry |
| 11 | **Outside job work:** job work order, outward challan, the vendor's balance, inward inspection, settlement | 12, 19 | Exception 05 partial return (2,650 + 30 + 20) |
| 12 | **Downtime:** a downtime entry blocks the machine; job work can be made from it for the remaining quantity | 13, 19 | Tests 17, 18; exceptions 03 breakdown, 10 balance sent to job work |

After step 12: **Final QC, finished-goods stock, dispatch and costing.** The PDF says these are "in the full plan", so
they get their own plan when we get there.

## 3. Decisions for the owner before step 1

| # | Question | Proposal |
|---|---|---|
| A | **Old manufacturing code.** Job Card, Job Material Demand, process approval steps, Work Orders, Operation Cards, Production Receipts and the rest. | **Owner, 24 December: removed first** (migration 0325; a backup is in deploy/backups/before-manufacturing-rebuild-2026-12-24). Everything after the Job Sheet is built again, step by step. |
| B | **The Job Sheet.** The PDF puts the route, yields, materials and approval inside job sheet preparation. On 24 December the owner kept our Job Sheet screen the same as the old team's. | The Job Sheet screen stays as it is. Step 1 is a new **Job Plan** page, opened with one button on a completed Job Sheet. Its ink and coating / lamination figures come from the Job Sheet's calculators. |
| C | **The Job Card.** The PDF has no Job Card: Job Sheet → Plan → Work Order. | Follow the PDF: no new Job Card (removed with A). |
| D | **Buying.** The PDF's step 4 needs purchase requests, RFQs, POs and GRNs. | Use the inventory module's existing buying screens. Manufacturing builds only the demand, the netting and the reservation. |
| E | **The PDF's own open decisions (page 39).** | Built as settings with the PDF's proposed defaults. Each one is changed in Settings, not in code: plan before work order (yes), reserve all materials at release (yes), who may choose Subcontracting and approve a change (Supervisor chooses, Production manager approves), floor-managed items with their minimum and maximum, QC sampling plan per operation, approval limits. |

## 4. Master data the factory must fill (checked on the factory data, 24 December)

The PDF (page 39) says: load only values the owner has approved. Found today:

| Needed | Now | Needed from step |
|---|---|---|
| Speed and setup time of every machine | 5 of 14 active machines have them (the other 9 are job workers) | 3 |
| Shifts and holidays | none | 3 |
| Routes (process order of a product) | none (made in step 1) | 1 |
| Items for blank plates, film, coating, glue | coating and glue made 24 December (Ink & Chemical); plates and film still none | 1 |
| Coating & Lamination rows | 8 of 9 lamination choices have no row; no row has a stock item | 1 |
| Tools: plates, dies, blocks | none | 2 |
| Vendors per outside step, with a rate | to check in step 3 | 3 |
| Lots with expiry (ink) | none yet: they start with the first GRN | 7 |
| QC sampling plan per operation | to fill | 10 |

## 5. What is needed from the owner now

Answered on 24 December: the proposals, with A changed to "remove first".

## 6. Step 1, the Job Plan: built 24 December, waiting for the owner's OK

| Check | Where | Result |
|---|---|---|
| Server side | migration 0326 (job_plans, job_plan_steps, job_plan_lines; right `jobPlan_approve`); `src/modules/manufacturing` (pure rules in `domain/job-plan-rules.ts`, `JobPlanService`); `/compat/admin/job-plan` | done |
| PDF tests 01-05, exception 12 | `test/unit/job-plan-rules.test.ts` (the PDF's figures); the last group of `test/production.suite.ts` (on the database) | pass |
| Screens | Job Plans list (Production menu, after Job Sheet Preparation); the plan page (route editor, materials, Save / Work out again / Approve / Cancel plan / Close); one Make / Open Job Plan button on the Job Sheet edit page | built; owner to look |
| Walk on a copy of the factory data | `parthoffset_flowcheck`, Job Sheet 261213-B: JP-2026-0002 approved by a second user | pass (below) |
| Owner OK | | waiting |

What the plan does:
- **Made once a sheet**, from a completed Job Sheet. A second plan is refused, naming the first. While a plan is open, the
  Job Sheet can't be reopened; once the plan is cancelled (with a reason), it can.
- **The route:**
  - It starts from the processes the SOB asks, put in stage order (cut, sheet, convert, pieces).
  - The plan page shows the processes in order: move up / down, add, take off. Each step comes after the one above it.
  - In house or outside, and the machine or job worker, are **not** on the plan (owner 24 December, migration 0328):
    they are chosen when the step starts on the floor.
  - Yield and setup loss come from the Operation Standards. They show on the page only when the plant counts losses by
    step.
  - Save refuses a step taking pieces after one giving sheets (and, through the API, a circle or an unknown step).
- **The quantities:**
  - The default is the Job Sheet's sheets with their wastage. The other choice works backwards from the target with
    each step's yield and setup loss. It is chosen in Settings › Production (`manufacturing.job_plan.allowance`), not
    on the plan page (owner 24 December); a plan takes the plant's choice when it is made.
  - On an older sheet of several products, the UPS are added together. Each product's glue is worked out on its share
    of the pieces.
- **The material lines:**
  - Board is the paper sheets.
  - Ink is our calculator, from the PDF read.
  - Coating and film come from Master › Coating & Lamination.
  - Glue comes from the pasting option's glue seam (setting `manufacturing.glue_rates`).
  - No packing material: owner 24 December, packing material is not managed in the platform (migration 0327). The
    Packing step stays on the route.
  - A line with something missing is **Incomplete, never 0**, and names what is missing.
- **Approval:** every route problem and Incomplete line is listed on the Approve button. The one who made the plan cannot
  approve it (setting `manufacturing.job_plan.maker_may_approve`, off). An approved plan is not changed.

The walk on the factory copy found master gaps. Filled on the dev data on 24 December (the owner asked), through the
masters' own screens' routes:
- Ink & Chemical items: UV Drip-Off Matte Primer, UV Drip-Off Gloss Topcoat, Full Gloss UV Coating, Full Matte UV
  Coating, Aqueous Coating Gloss, Aqueous Coating Matte, PVA Pasting Glue (all Kg);
- each coating row of Coating & Lamination has its stock item; every pasting option has PVA Pasting Glue as its glue.
Four Corner and Pocket Type still have no glue factor (the PDF names none). JP-2026-0001 on the dev data (261213-B) is
now Complete and waits for a second person to approve it.

Left for later steps:
- Product-Wise Progress keeps its fifth stage (production) at Not Generated until the production document of step 5 exists.
- An order's short close checks production again once the Work Order exists.

## 7. Step 2, plates and tools: built 24 December, waiting for the owner's OK

Owner 24 December: step 2 is our Process Approval (printing plate, coating plate, die drawing, foils, emboss), made to
work as the old team's app, and then the PDF's tool cycle on the Tools master.

| Check | Where | Result |
|---|---|---|
| Process Approval fixes | migration 0329 (foils / emboss entries, a coating plate step per coating, designer may change a decision); vendor page `/public/process-step/:company/:token`; repeat die drawing, extra plates (qty, Pantone inks), Complete, Deleted tab, date filters, Undo back to where the vendor flow stood; the data move carries entries, coatings, repeats and references | done; API walk 23 of 23 on the factory copy |
| Tool cycle, server side | migration 0330 (tools: condition, revision, location, usage count, issued to / job / since; `tool_moves` kept as history); `domain/tool-cycle.ts`; `ToolsService.move` / `moves`; `/compat/admin/inventory/tools/:id/move` and `/moves`; setting `tools.received_inspection` (Settings › Production, on) | done |
| PDF tests: plate count, damaged tool blocked | `test/unit/tool-cycle.test.ts`; the last group of `test/process-steps.test.ts` (4 colours = 4 plates, a remake with its reason = 5; a damaged die not reused by a repeat order nor issued) | pass |
| Screen | Master › Tools: Condition and Uses columns; one button a row for the next step (Issue / Return / Inspect / Repaired); Revision and Location; the History table on the tool's form; Deactivate (retire) disabled while issued, with why on hover | built; owner to look |
| Walk on a copy of the factory data | `parthoffset_flowcheck`: a moved emboss block issued to a job, returned with 2 uses, damaged, refused for issue, repaired, inspected Ready; history kept | pass |
| Owner OK | | waiting |

The cycle (the PDF pages 3 and 19): Inspect › Ready › Issued › Returned (to inspect) › Inspect.
- A new tool starts To Inspect, or Ready when the setting is off. Tools already in the master started Ready.
- Only a Ready tool is issued, to an operation (words), its job (number) and / or a vendor. A tool at a vendor stays
  visible as there until it is returned.
- A return adds its uses to the usage count.
- Damaged (on inspection, or found in the store) blocks the tool. It is issued and reused again only after Repaired
  and another inspection. Damaged and Repaired say why.
- Retire is the tool's Deactivate (an obsolete revision, worn out, lost). It is refused while the tool is issued.
  Activate brings the tool back To Inspect.
- A die registered from its approved drawing keeps the drawing's revision.
- Readiness at release (plates Ready, the die Ready before die cutting) is checked by step 7, release.

## 8. The build order from the 40-page PDF (owner 24 December evening)

The owner sent a newer, 40-page *Job_Sheet_to_Shop_Floor_Flow.pdf*: "we are planning to follow like this flow". It puts
the work order and its material before scheduling, so a slot is booked only for material already reserved. It replaces
the order of §2 from here on (steps 1 and 2 above stand). The owner accepted three points with "perfect":
- the planner picks the machine and the shift at scheduling, as the PDF says; the supervisor picks the operator on the
  day; in house or outside is still asked when the operation starts;
- the reservation at QC pass of a tagged receipt is made by the system (an exception to "nothing automatic", as the PDF
  asks);
- tools get a Reserved state at scheduling.

| Step | What is built | PDF pages | PDF tests |
|---|---|---|---|
| 3 | **Work Order:** made once from an approved Job Plan; need-by date; process orders; one MR with every line; tools shown | 4, 16, 19, 21, 24 | 05-08 |
| 4 | **Procurement decides each MR line:** reserve / purchase / both, PO lines tagged to the work order, reservation at QC pass, reallocation with approval; the work order Ready to schedule when every line is reserved | 5, 16, 19, 21, 24 | 09, 10 |
| 5 | **Scheduling and release:** only a Ready to schedule work order; machine + shift; clashes refused; tools Reserved; release checklist, no part release | 6-7, 20, 22, 25 | slot clash, release |
| 6 | **Material issue:** issue request per operation, lots by earliest expiry, extra issue with its reason and approval, returns | 8-9 | exception 01 |
| 7 | **Operation start:** in house / outside asked first, split by quantity, then locked | 10 | 15, 16 |
| 8 | **Shop floor** with the QC templates, **job work**, **downtime** | 11-13 | 17-20 |

The sidebar has a **Manufacturing** menu with every screen of this flow in order (frontend
`src/modules/manufacturing/flowSteps.js`): Job Plans, Work Orders, Tooling Requests, Ready to Schedule, Schedule Board,
Material Issue, Shop Floor, In-process QC, Job Work, Downtime. A page not built yet opens a Coming soon page that says
what it will do, with a "Soon" tag on its link.

## 9. Step 3, the Work Order: built 24 December, waiting for the owner's OK

| Check | Where | Result |
|---|---|---|
| Server side | migration 0331 (`work_orders`, `work_order_operations`; statuses created / material_pending / cancelled); `domain/work-order-rules.ts`; `WorkOrderService` (its MR through `MrJobHooks`); `/compat/admin/work-order`; setting `manufacturing.standard_production_days` (Settings › Production, 7) | done |
| PDF tests 05-08 | `test/unit/work-order-rules.test.ts` (test 07: due day 8 less 7 days = day 1); the last group of `test/production.suite.ts` | pass |
| Screens | Manufacturing › Work Orders (list with tabs); the work order page (status bar, need-by with its reason, priority, process orders, the MR's lines with status only, tools, Save / Send MR to procurement / Make MR / Cancel); Create / Open Work Order on the approved Job Plan | built; owner to look |
| Walk on a copy of the factory data | `parthoffset_flowcheck`, JP-2026-0001 approved → WO-2026-0001 with MR-2026-0009 (9 lines), need-by moved with its reason, sent to procurement | 25 of 25 |
| Ready to schedule | migration 0332; `markReady`; the second test of the Work Order group (refused, Decided → Part reserved → Fully reserved → ready; issue draft refused) | pass |
| Owner OK | | waiting |

What it does:
- **Made once a plan,** from an approved plan only: a draft plan (an Incomplete line keeps it a draft), a Job Sheet
  changed since the approval, or an order on hold is refused in words. A second press names the first; the plan's
  button opens it. While it is open, the plan can't be cancelled.
- **Copied:** the Job Sheet's first order, the target, the due date (the earliest of its orders' date + days to
  deliver), and the priority (Normal; High or Urgent set on the page).
- **Need-by date:** proposed as the due date less the standard production days. A proposal already past is today.
  Another date asks why, and is never after the due date nor in the past. The draft MR follows the date and the priority
  (Urgent → critical).
- **Process orders:** one a route step, with its input and output. Machine, shift and operator stay empty until
  scheduling.
- **One MR** (type job, made with the work order as a draft): every plan line, its quantity, unit and need-by date. The
  work order shows each line's status only (Open, Decided, Held, Rejected), no stock figure. The MR's own Review is
  procurement's, as for any MR. A second MR for it, or a line other than the plan's, is refused. A quantity change is a
  new plan.
- **Send MR to procurement:** the MR is submitted, the work order goes to Material pending and is no longer changed. If
  the MR is cancelled, the work order is Created again and its page makes the MR again.
- **Cancel** asks a reason; a draft MR goes with it; an MR already with procurement is cancelled there first.
- **Tools:** each tool the Job Sheet needs (printing plate, coating plate, die, foil, emboss), from its Process
  Approval step: not sent yet, the step's status, or the registered tool and its condition. Their readiness gates the
  release (step 5).
- **No issue yet:** stock is not issued to a work order's MR until the work order is released (step 5). Refused
  already when the issue slip is drafted, not first at Issue.
- **Each MR line's word** once procurement has it: Open, Decided, Held, Rejected; then On the way (in an RFQ, on a PO
  or received in QC), Part reserved, Fully reserved, Issued. Still no stock figure.
- **Ready to schedule** (PDF page 4; migration 0332): one button on a Material pending work order, once every line is
  Fully reserved, Issued or Rejected. Material only on the way does not count. Blocked, its hover names each line not
  ready. The Schedule Board's To schedule tab lists these work orders (the separate Ready to Schedule page was removed 24 December: it only repeated that tab). A cancelled MR sends it back to Created.

Fixed after the inventory walk (24 December, on the factory copy):
- The MR list named no SOB or customer for a work order's MR.
- The MR list said Partially Ordered for an MR whose stock is all held: it now says Stock Complete.
- A PO line says which work order it buys for ("For WO-2026-0003"): through its MR's job, or a stock MR line pegged
  to jobs. Bought for stock (floor items on a stock MR) stays untagged, as the PDF says.
- Walk `fix-walk.mjs`: WO-2026-0003 all lines Fully reserved → Ready to schedule; WO-2026-0002 refused naming
  MR-2026-0010; PO-2026-0001 tagged; issue draft refused: 10 of 10.
- Data on the factory DB (through the screens): store, QC and floor locations; `purchasing.rfq_by_item_type` off (every
  old supplier is type "other"). Toyo Ink's GSTIN must come from the owner.
- Floor items can't be issued yet: their issue belongs to Material Issue (step 5 of the 9).
- MR line words also say **Sent for RFQ** (sent to the buyer, no RFQ yet) and **On Buying List** (a floor item to buy).
- **A stock MR made from the Buying List is linked to the short job lines** it buys for (`MrService.pegForJobs`,
  items[].forJobs from the Low stock list). Before, a job line the reviewer set to "buy" never took the floor goods
  bought for it (they came as plain stock): Cyan of WO-2026-0001 stayed On Buying List after its goods came. Test in
  `net-requirement.test.ts`.
- **WO-2026-0001's procurement done on the factory DB** (24 December, backup
  `~/parthoffset-dev/backups/parthoffset_dev-before-wo1-procurement-2026-12-24.dump`): PO-2026-0001 board 1,200 (Shri
  Ganpati Papers), PO-2026-0002 Cyan (MR-2026-0010), MR-2026-0011 for the other floor items → PO-2026-0003 (Toyo
  Ink); gate entries GE-0001..3, GRN-0001..3 posted, all accepted. Rates are placeholders (no past rate in the old
  app), marked on each document. The two stock MRs linked to MR-2026-0009 by SQL as the fix links them. All 9 lines
  Fully reserved; Ready to schedule is the owner's press.

Left open:
- **Blank plates on the MR.** The PDF puts blank plates on the MR, but our plates are made by the plate maker, so the
  plan has no plate line. To add: a setting naming the blank plate item, with no line when none is set.
- **Holidays.** The need-by date counts calendar days; the holiday list could be used instead.

## 10. Step 4, Tooling Requests: built 24 December, waiting for the owner's OK

Manufacturing › Tooling Requests (PDF pages 4 and 16): one row for each tool an open work order needs (printing plate,
coating plate, die drawing, emboss block, foil block, from its route). Tabs: To request, In the works, Made but not
ready, Ready. Each row says where it stands, in one word from its Process Approval step and then its tool's condition:
Not requested, Requested (not sent to the vendor yet), With the vendor, Vendor answered (to review), Correction asked,
Approved (tool not registered yet), To inspect, Ready, Ready and reserved for its slot, Issued, Damaged, Retired.
- One button a row: **Raise request** makes the Process Approval step (no MR line: a tool is never bought on the
  MR), **Open step** while it is in the works, **Open tool** / **Inspect tool** once registered. Raise request is
  greyed out, with the reason on hover, for a user without the step's create right.
- The Work Order's tool rows link here.
- Tests: `production.suite.ts` (Work Order group), `work-order-rules.test.ts` (toolState).

## 11. Step 5, the Schedule Board: built 24 December, waiting for the owner's OK

Manufacturing › Schedule Board (PDF pages 6, 20 and 22; migration 0333: `schedule_slots`, `tool_reservations`).

Owner 24 December (after the Shop Floor): the board is a **list of work orders**, the Job Sheet Preparation look, tabs
To schedule / Released / Running / All, urgent first then the earliest due, with "Placed n of 7" and the last day
they run (red after the due day). Each row's View opens the work order's **operations as cards in route order**, left
to right (1 Printing → 2 Coating → …), not by status. A card to place has its machine / by hand / job worker, day
and shift, and "That day:" what else is on that machine that day; a placed card shows where and when and Take off.
Once released, each card shows its shop floor state (Ready, Waiting for 4, Running, Done, with operator and output)
and opens its operation on the floor. The page's one button is Release, once every card is placed. The old
"day by machine" table is gone; that day's load shows on each card while placing.
- Each operation is placed **on a machine** (the machines doing that operation, with the minutes worked out as
  make-ready + input ÷ speed), **by hand** (only when no machine of the plant does it), or **at a job worker**
  (send and return days). Machine and shift are chosen here, as the owner accepted.
- Refused, saying why: placing out of route order; a day in the past; a plant with no shifts; a machine with no speed
  and no make-ready; a shift too short or full (it names the next free shift, looking 14 days ahead); placing twice;
  a return day before the send day; sending out before the step before it is done; taking off an operation while
  the one after it is placed.
- A machine run takes its minutes; the next step starts after it. Work by hand takes the rest of its shift, and the
  next step may share that shift (found in the walk: Stripping, Pasting and Packing by hand on one day).
- **Tools are reserved for the slot** (Ready > Reserved): a tool held by another slot at that time is refused, naming
  the work order and the time. Taking off, cancelling the MR or the work order frees them.
- The header says the day the last operation ends, red when after the due date.
- Walk on the factory copy (WO-2026-0003, shifts Day 09:00–17:00 and Second 17:00–23:00 added there): all 7
  operations placed (KOMORI, Heidelberg, by hand, Boxpool, by hand ×3), every refusal above, take off and place
  again on the page itself.
- **Not yet built**: drag to place, week and month views, views by job and by job worker, the operator (chosen on the
  floor, as the owner said), Release (next step).
- On the factory DB there are **no shifts**: WO-2026-0001 can't be placed until shifts are added in Master › Shifts.

## 12. Step 6, Release: built 24 December, waiting for the owner's OK

**Changed 24 December evening (owner): released operation by operation, on the Schedule Board cards** (migration
0337: `work_order_operations.released_at / released_by`). What follows below describes the first build (one release
for the whole work order) and is kept for its checks; where it differs, this note wins:
- A work order is **Ready to schedule once its MR is approved** (no longer when every line is held): planning starts
  while the material comes in.
- Each card has its own **Release** (the `workOrder_release` right), greyed with its own reasons on hover. Its checks:
  artwork and Job Sheet, calculation, **its own MR lines** fully reserved, **its own tools** Ready (the setting now
  names every kind by default), every operation of the work order placed, **the operations before it released**
  (route order), holds, due date.
- The work order is Released from its first released card. A released card's slot is locked; the cards after it can
  still be placed, moved or taken off.
- A released card shows **Send for material issue** (its store material: a draft issue slip) and its slips, Open on
  the floor, and **Back to scheduling** (a reason) while it is not started, nothing is asked or issued for it, and no
  card after it is released. The last card back puts the work order back to Ready to schedule.
- The store can't issue a line whose operation is not released; the Shop Floor shows such a card as Not released.
- **Later the same evening (owner): no longer every card placed first.** A card needs only **its own slot** placed (with
  its own material, its own tools and the card before it released). The due date check waits (shown, not blocking)
  until every card is placed. The next card may be released once the one before is released (the store and the tools
  get ready ahead), but **on the floor one operation at a time**: the next starts only once the one before is
  **finished** (setting `manufacturing.floor.next_step_starts`: `finished` by default, or `output` to start on the
  first good output). For a job-work step, the Job Work step (to build) sends to the job worker only once the step
  before is finished, with its good quantity.
- The Work Order page has no Release, Back to scheduling or Issue request any more: Open Schedule Board.
- Walk on the factory copy: WO-2026-0002's MR approved, Ready to schedule, all 7 cards placed; card 1 kept back by
  "FBB - 350 GSM: Part reserved" and "Printing Plate (Not requested)", card 2 also by route order. WO-2026-0003
  (running): card 6 refused while 7 released; card 7 back to scheduling and released again on the screen; card 1
  (done) stays released. Work orders released before this change have every card released (WO-2026-0003's die-cut
  card too, though its die is not requested: it is checked again when it starts).

The Work Order's **Release** button (PDF page 8; migration 0334: the Released status and the right
`workOrder_release`, "Release a work order", given to every role that approves Job Plans). It shows once every
operation is placed; until then the button is Open Schedule Board. The Work Order shows a **Release checks** table:

| Check | Passes when |
|---|---|
| Artwork and Job Sheet | the Job Sheet's revision is the planned one and every artwork on it is approved |
| Calculation | every Job Plan line is worked out |
| Material | every MR line is fully reserved (or issued / rejected) |
| Tools | the tools named in the setting are Ready (default: the printing plate); the die and blocks are listed as needed before their own operation |
| Schedule | every operation is placed: no partial release |
| Holds | no order on the Job Sheet is on hold |
| Due date | last operation + final inspection and dispatch days (setting, default 1) is not after the due date; a late finish is shown, and stops the release only with the setting set to stop |

- Release is greyed out, with the failed checks on hover, while any blocking check fails. It reads everything
  again under the work order's lock.
- At release, the **tools made after their operation was placed** (plates usually come after scheduling) are
  reserved for their slots; a clash with another slot refuses the release, naming it.
- Released: the process orders stand **Ready in route order** (the first ones Ready, each later one "Waiting for"
  the ones before it). The board's slots can't be taken off, and its MR can't be cancelled or changed.
- **Back to scheduling** (a reason asked): its slots stay on the board, to change there. Refused once material is
  issued.
- Material issue to a released work order is refused for now: it comes with Material Issue (the next step).
- Settings (Settings page, plant level): `manufacturing.release.tools_at_release`, `manufacturing.release.final_days`,
  `manufacturing.release.late`.

Found and fixed in the walk:
- **A plate received for an old two-product Job Sheet** (from before one product a Job Sheet, 2 December; 261213-B
  carries 100w and 45w) was not put into the Tool master, so its work order could never be released. Now it is
  registered for the sheet's first product (the order the work order makes), with every product's UPS and a remark
  naming the other product. The Tools page can change it.
- A plate registered after its operation was placed had no reservation: Release now reserves it.

Walk on the factory copy (WO-2026-0003): refused while the plate was not requested; the plate requested, sent,
received and inspected; released; the board and MR locked; back to scheduling and released again on the page.

Noted for the owner:
- WO-2026-0001 (and WO-2026-0003 on the copy) make only the first product of Job Sheet 261213-B (100w, 2,400 pcs).
  The sheet also prints the 45w product: the work order does not count it.

## 13. Step 7, Material Issue: built 24 December, waiting for the owner's OK

PDF page 9. Built on the stores' existing Material Issue (Inventory › Issue Material), not a second one (migration
0335: `work_order_issues` links each slip to the operation it is for).

- **Issue request** (the supervisor's button, on each operation of a released work order, in its Material issue
  column): a draft issue slip of the stores with that operation's store-kept MR lines, each its whole balance still
  to issue, with the remark "For WO-… operation 1 Printing, 2026-12-25 Day". Each MR line belongs to the operation
  its Job Plan line names (board and inks: printing; coatings: coating; glue: pasting).
- **Floor-kept items are not issued** (inks, coatings, glue on the floor, as the factory keeps them): the MR line
  says "Kept on the floor: used at its step"; they are used from the floor at the shop floor step. An operation with
  only those, or none, shows no button.
- The store opens the slip, picks by lot (earliest expiry first, never expired or held lots, as the slip already
  does) and presses Issue: the stock **moves into the plant's Work in process place, still held for the job** (store
  down, floor up). The MR line reads Issued.
- A second request while the operation's slip is still a draft is refused, naming it. Issued material keeps the work
  order released: Back to scheduling and Cancel are refused until the slip is cancelled or returned.
- The Manufacturing menu's Material Issue now opens the stores' Issue Material list.
- Changed 25 December (owner): Material Issue is no longer in the Stores menu. It is a Manufacturing page at
  /manufacturing/material-issue (list, new, edit, return, the slip). The slip still takes the stock from the store and
  posts it into Work in process. Every issue is still listed there, a work order's or another MR's (a department MR's
  Issue button opens the same form). The old /inventory/material-issue addresses forward to the new ones, so links in
  mails, notifications and bookmarks still open. The dashboard's Issue slips to confirm tile opens the new list too.
- Later on 25 December (owner): a work order operation's slip shows only that operation. Its page has the Work
  Order, the operation, where it runs (machine, day, shift) and the issue date, then its own lines (item, requested,
  to issue / issued, batch, from); no notice line, no rate or amount, no issue type or remarks. Its Edit page lists
  only the slip's own lines, not the rest of the work order's MR (before, it listed every step's inks, coatings and
  glue). The list's MR column became For (WO-2026-0002 · 1 Printing, or the MR of another issue), and the list has
  no Create: a slip comes from its operation's Send for material issue, or from another MR's own Issue button. The
  server's slip view carries workOrder {number, seq, operation, runsOn, day, shift} (null for other issues).

Walk on the factory copy (WO-2026-0003): Coating refused (its coatings are kept on the floor); Printing's request
MI-2026-0004 made with the 1,200 board sheets; a second request refused; issued from lot FBB-WALK-1, Main store, into
Work in process; the board line Issued; Back to scheduling refused.

Not built yet (they come with the Shop Floor step): using the material at the step (consumption), the extra issue
above plan with a reason and the supervisor's approval, returning unused stock.

## 14. Step 8, the Shop Floor: built 24 December, waiting for the owner's OK

PDF pages 10-11. Manufacturing › Shop Floor (migration 0336: runs, pauses, output entries and the material each
entry used; new right `workOrder_floor`, given to the roles that may update Job Cards). A work order goes
Released → **Running** at its first start.

- **The list** shows every operation of the released and running work orders, urgent first, then by due date, with
  tabs Ready / Waiting / Running / Done and their counts. Each row opens its operation.
- **The operation page** (the SOB look): the work order, takes/gives, machine, shift, operator, good/waste so far,
  input used and still ready, the operations it comes after, its material, its output entries and its pauses.
  The same "Now" state shows on the Work Order page, with an **Open Shop Floor** button.
- **Start** asks: In house or Job worker (job worker is refused here: it comes with the Job Work step), the machine
  (the scheduled one by default), the operator and the shift. Another machine than the scheduled one, or an
  operation planned at a job worker started in house, needs a reason, and it is kept on the run. Start is refused,
  with the reason on hover, while:
  - the work order is not released or running, or this operation is started already;
  - an operation before it has no good output yet;
  - (first operation) a store item on its MR is not issued yet;
  - a tool it needs is not ready (for example "Die Drawing: Not requested");
  - the machine is running another job;
  - the operator is inactive, of another plant, or not allowed on that machine / process (Employees master).
  At start, every registered tool of the operation (plate, coating plate, die, emboss block) is issued to the job.
- **Pause** asks a downtime reason (Reasons master); **Resume** checks the machine is free again.
- **Record output**: good and waste counts (whole numbers), a waste reason when there is waste, and the material
  used, by default the plan's share for this entry. An entry cannot use more input than is ready: what was issued
  for the first operation, or the good output of the operation before. Board and other store-issued material is
  used out of Work in process; floor-kept items (inks, coatings, glue) are used from the floor place by lot. When a
  floor item is not on the floor, **Floor supply** makes and the store posts a Store → Floor transfer, as before.
- **Cancel an entry** needs a reason; it puts its material back and is refused when a later operation has already
  used that output.
- **Finish** needs every operation before it done and at least one entry. If input is left over, a close-short
  reason (for example "Paper finished") is asked. At finish the tools go back to To inspect with the uses counted,
  and the schedule's tool reservations are released.
- While a work order is running: back to scheduling, schedule moves, MR changes and MR cancel are refused.

Walk on the factory copy (WO-2026-0003, two operators added in Employees): Printing 1,160 good / 40 waste with the
board used out of Work in process and the inks from the floor; Coating after Floor supply TRF-2026-0002, finished
short (60 sheets kept as samples); Emboss on the screens: start, waste without a reason refused, 300/5, pause
(power cut), resume, entry cancelled, 490/10, finish; the plates back to To inspect. The MR lines agree with the
stock ledger. Die-cut is ready by input but waits for its die (not requested).

Not built yet: the work order's completion (finished goods receipt and close), in-process QC (first-off and lot
checks), job work from the start, extra issue above plan with approval, returning unused Work in process stock, the
downtime report. The work order stays Running after its last operation until the completion step.

On the dev database there are no employees yet: operators must be added in Master › Employees before any start.

Changed 25 December (owner): no In house / Outside choice at the Start. In house or outside is decided once, when the
card is placed on the Schedule Board. A card placed outside (job work) is not started on the Shop Floor: Start is
greyed ("placed outside (job work) on the Schedule Board: it goes to its job worker, not the shop floor. To run it in
house, take it back to scheduling and place it on a machine") and the list shows it as Job work, in the Waiting tab.
Another machine than planned still asks why. Floor supply is greyed once asked, naming the draft transfer the store
has to post. Walk on the copy, WO-2026-0003 Die-cut to Packing in the browser (start, operator not authorised, waste
with its reason, pause and resume, an entry cancelled, Floor supply → the store posts TRF-2026-0003, finish): all ok.
Found: Die-cut was placed at Boxpool LLP (outside) and released without its die (released before per-card release);
re-placed by hand and its die given, it released only once the die was Ready. Pasting carries the glue twice (plan
lines 8 and 9: the 100w and the 45w box of 261213-D), both used for one product: the open question on the second
product of these sheets. All seven steps Done; the work order stays Running until closing (a later step).

Floor Min / Max, 25 December (owner "yess"). The inks and chemicals kept on the Production floor have a floor Min and
Max in Master › Storage Policy, filled from the Main store: Cyan, Magenta, Yellow, Black 1 / 2 Kg; UV Drip-Off Matte
Primer, UV Drip-Off Gloss Topcoat, PVA Pasting Glue 5 / 10 Kg. Pantones have none: a job asks for its own (Floor
supply). Below the Min, Ask the store (or a posting that uses the floor, setting stock.floor_top_up) makes one draft
transfer up to the Max, as far as the store has it; the store posts it. A step's Start waits for its floor items
(setting manufacturing.floor.start_waits_for_floor, on by default): greyed, naming what is short and the draft that
asks for it. Reservations needed no change: they already count the store and the floor together. Fixed on the way:
the store's stock already asked on a draft transfer was counted again, so a second Ask the store (or a job's Floor
supply after a top-up) asked for the same stock twice; now what drafts take of the store, and of each lot, is not
there to ask again. The Floor below Min table is a plain table (no orange box); "None more in the store: buy it" when
all the store had is already asked. Walk on the copy: Cyan set on the screen, the rest by the API; Ask the store →
TRF-2026-0004 (all 7, as far as the store had) → posted → floor up; the store then empty: "None in the store: buy it",
no Ask button. Dev: the same 7 set (backup parthoffset_dev-before-floor-minmax-2026-12-25.dump); WO-2026-0001
Printing Start is greyed naming TRF-2026-0001, which the store has to post.

## 15. Step 9, In-process QC: built 25 December (autonomous run, owner "take the decision from your side")

PDF pages 11-12, 25 and 32. Migration 0338: work_order_inspections (one record per check), qc_check_lists.version,
the run keeps its QC gate (qc_first_sheet, qc_lots, qc_rework), new right `workOrder_qc` given to the roles that may
update Job Cards.

- **Which steps ask QC**: the Process Master ticks. "First piece check" asks a first sheet before any output;
  "In-process check" asks QC of every output entry (lot). "Rework allowed" lets QC send pieces to rework. A run keeps
  the ticks it started with: changing the Process Master later does not change a running step.
- **The check list**: the QC template set on the Process Master (active, kind in-process), else the in-process check
  list for the operation and the product's category (Master › QC Check Lists). Points with "when operations" show only
  for those operations. Each check list has a version (+1 on every save); a record keeps the name and version it used.
  Release refuses a step that asks QC but has no check list ("In-process QC" check, PDF page 8).
- **First sheet**: the inspector marks every point (Pass/Fail, or a number inside min..max). One failed point fails
  it: "adjust the setup and send a new first sheet". No entry is recorded until a first sheet passes.
- **Each lot** (output entry): accepted + held + rework + rejected = the good count. A failed point lets nothing be
  accepted. Held needs why. The next step's input is only what QC accepted (in place of a separate WIP transfer
  document). Held and rework are checked again (Check again) until all is accepted or rejected.
- **The inspector** is a floor person (Employees), never the one who ran the step or that entry.
- **Finish** is refused while anything waits for QC, is held or in rework ("QC first: 100 held (entry 1)").
  Cancelling an entry cancels its QC records; it is refused when a later step used what QC accepted.
- **Screens**: the operation page has an In-process QC section (check list, first sheet, totals, records), Inspect /
  Check again on each entry and a First sheet QC button; Manufacturing › In-process QC lists what waits, is held, in
  rework or done.
- Decided (logged): rejected pieces are not replaced by an automatic extra issue; a short finish says why, and an extra
  issue comes with the Extra issue step.

## 16. Step 10, Job Work: built 25 December (autonomous run)

PDF pages 13 and 30. Migration 0339: job_work_orders (doc type JWO, JWO-YYYY-####), job_work_order_materials; a run
can be `job_work` (no operator); an output entry can come back on a job work order. New right `workOrder_jobwork`.

- **Job workers** are the outside machines (Master › Machines with a supplier of role Job work). The card placed
  outside on the Schedule Board names the job worker; another job worker on the order asks why (5+ characters).
- **Job Work Order** (Manufacturing › Job Work, or the Job work button on the operation): a draft with the job worker,
  the quantity (whole pieces, by default all that is ready, never more), the return day (by default the card's, never
  in the past), who bears the waste, vehicle, transporter, e-way bill (text) and a note. Draft can be edited or
  cancelled with a reason.
- **Send** is refused, with the reason on hover, until the operations before it have output, the tools it needs are
  ready and the step has a QC template. Send makes the job-work run, moves the step's share of Work in process
  material to the job worker's place (job special stock) and issues the tools to the job.
- **Receive** (any number of times): good and waste (waste needs a reason); never more than is still out. Each
  receipt is a lot that waits for in-process QC; only what QC accepts goes on to the next step.
- **Close** is refused while pieces are still out or a lot waits for QC; leftover material comes back to Work in
  process. A cancelled entry from a closed order is refused. The step finishes when its orders are closed.
- Decided (logged): floor items (inks, glue) are not sent with job work; their MR lines stay for completion. No rate
  (no cost for now). Tools are issued to the job with the job worker written on them (the tooling supplier role is
  not needed). Job work for an in-house step comes only from a machine breakdown (step 11). Release of an outside
  card asks for a QC template, because what comes back is always checked.

## 17. Step 11, Machine Downtime: built 25 December (autonomous run)

PDF pages 14 and 35. Same migration 0339: machine_downtimes (doc type MDT, because DT is the Delivery Trip). New
right `workOrder_downtime`.

- **Machine down** (Manufacturing › Downtime, or the button on a running operation): the machine, the reason (Reasons
  master, kind downtime; a reason that needs a note asks the fault), and the job it stopped. The running step is
  paused with that reason; the last good count and what waits for QC are kept on the record.
- **Steps**: Open → Start repair → Tested (needs a test note) → Release machine → Close. While it is Open, Under
  repair or Tested the machine refuses Start, Resume and Schedule Board placing, naming the downtime.
- **Failed test** (PDF page 17; added in the 50-order run): from Tested, with what failed (at least 5 letters), back to
  Under repair and tested again. The Steps table keeps each failed test with the test before it. Its confirm button says
  "Send to repair" (not "Back to repair", which sat next to the dialog's own Back).
- **Send the rest outward**: while Open or Under repair, the Job work button makes a JWO from the downtime for what is
  still to run (refused while the step's last output waits for QC). Pieces at the job worker are not run in house.
- **Release** asks the first sheet again when the step has a first-sheet check. Cancel only while Open and when no
  job work was made from it.
- The Downtime list shows minutes per machine (the downtime report).

## 18. Step 12, extra material, returns and the shift handover: built 25 December (autonomous run)

PDF pages 23, 26 and 29. Migration 0340: work_order_extras, work_order_handovers, work_order_outputs.scan_id. New right
`workOrder_extra_issue` (approve extras, resolve handover differences), given to the roles that may update Job Cards.

- **Spoilage posted once**: every output entry carries a scan ID (the Record dialog makes one each time it opens).
  The same scan posted again returns the entry it made ("nothing posted again"); the same scan with another count is
  refused; a cancelled entry's scan is not reused. PDF page 26 test: one loss event, no second deduction.
- **Extra material** (button on a started operation): the material (one of the operation's MR lines), how much more,
  the entry that spoiled it (one with waste) and why. Never more than the line's whole plan again ("make another work
  order"), one ask a line at a time. **Approve** (all or less, never more than asked) or **Reject** (why) by the
  extra-issue right. Approved: the MR line asks and holds that much more (short of stock it waits to be bought; the
  run is not stopped by the platform), and a store line gets its draft issue slip for the store (refused while the
  operation's last slip is still a draft). A floor item is then used from the floor as before.
- **What is ready** counts against the plan, not the grown MR line: the extra replaces what was spoiled, so the
  example's 3,805 issued against a plan of 2,805 gives 2,805 ready after 1,000 spoiled. The material's default share
  per entry stays the plan's.
- **Return unused**: the operation's store material still unused in the job's work in process goes back on its issue
  slips (the newest first), into the lots it left or the plant's quarantine as blocked stock (damaged), with why; never
  more than is unused (less a disputed handover quantity). The MR line then holds that much less (PDF: release its
  reservation). Floor items stay on the floor.
- **Handover**: the incoming operator (authorised on the machine and process) and shift, the meter reading, a note,
  and every store material counted. Counts that match hand over. A difference opens it: the disputed quantity is not
  used (an entry is refused beyond the rest), no second handover until it is **Resolved**: Found (the system stands,
  nothing posted) or Lost (the count stands: posted as the job's consumption, apart from the output entries; what is
  ready drops with it). A count above the system is only Found: extra stock comes on a Stock Reconciliation. The run
  goes on under the incoming operator; the old run history stays.
- Decided (logged): approval may be by the one who asked (owner 2026-12-24: approval open to everyone with the right).
  Insufficient stock does not pause the run by itself; it simply cannot use what is not issued.

## 19. Step 13, finished goods, Final QC, completion and close: built 25 December (autonomous run)

PDF pages 26 (step 04), 37 and the ERPNext Manufacture entry. Migration 0341: work_order_receipts (document FGR,
FGR-{YYYY}-{####}), work_order_receipt_lines, the work order's completed/closed fields. New right `workOrder_complete`
(receive, cancel a receipt, complete, close), given to the roles that may update Job Cards; Final QC uses the QC right.
Setting `manufacturing.final_qc` (default on).

- **Receive finished goods** (Work Order page, once it runs and its last operation gave pieces on): at most what the
  last operation forwarded (QC-accepted or good) less what was received. Into the plant's finished goods location, for
  the job's orders (special stock "order"), split by the Job Sheet's UPS per row (the rounding to the larger shares);
  batch = the Work Order number; stock type Quality while Final QC is on, else free at once. Rate = the job's material
  used so far, valued, less what earlier receipts took, over the pieces.
- **Final QC** per receipt: each order's pieces accepted (free for dispatch) or rejected (to the plant's quarantine,
  blocked, with why). No quarantine location: refused with where to set one up.
- **Cancel a receipt**: only while it waits for Final QC and the work order runs; the posting is reversed.
- **Complete**: every operation done, everything ready received, no open job work, no draft issue slip, no extra ask
  waiting, no handover difference open, nothing of the job left in its work in process or at a job worker. Fewer pieces
  than the target needs why. Its approved MR is closed (what was not issued is not needed); its holds are freed.
- **Close**: after Complete, once every receipt has its Final QC.
- **Reconciliation** (Work Order page): per MR line planned, extra, issued, used, used at a job worker, lost at a
  handover, returned, in WIP, at a job worker and the difference (should be 0).
- Dispatch sees the accepted pieces as the order's free finished goods.

## 20. The 50-order run (25 December)

64 real factory orders run Sales Order → Dispatch on the copy; 59 dispatched and closed. Findings, fixes and decisions:
`docs/run-50-orders-2026-12-25.md`. Rules added on the way:

- A machine is not turned off (Master › Machines) while a run is on it (running or paused) or a card of an open Work
  Order is placed on it; an operator is not turned off while a run of theirs is open. The message names the Work Order.
- An order is not closed short while one of its Work Orders is open (created … running).
- Closing an MR (and so completing its Work Order) does not wait for a Purchase Return of rejected goods; an open PO
  still holds it.
- Stock holds treat a released or running Work Order as firm, like an old Job Card in process.
