# Production Planning (owner 2026-11-19)

The owner's change: **Job Card Scheduling becomes Production Planning**, a stage of Manufacturing. The flow becomes:
Job Sheet Preparation → **Production Planning** → MR → Work Order → Operation Cards.

In Planning, the planner sees each operation of the job and arranges them. Each operation shows its materials, its
tools, its machine (from the machines that do that process) and its operator (from that machine's people). When the
job is submitted, the Operation Cards keep that order, and it is locked.

**Status (2026-11-19): P1–P4 built and tested, not committed.** Migrations 0152–0155, applied to `parthoffset_dev`
(backups in `backups/parthoffset_dev-before-0152-…` and `…-before-0155-…`). What was built differently from the plan below:
- P1a: the needs sit on the **Process Master** page (its rows, saved with the machines), which is in Manufacturing ›
  Setup now; Process Types lost its "Takes a material" tick (the reminder follows from the needs).
- P1b: the Machine form's old User List and Assistant Operator fields went; it shows the Operators (from Employees).
- P1d: plates are tool kinds. A plate, die or block step marked **Received** puts its tool into the Tool master by
  itself (code = the step's number; a block's UPS left open), when the step is for one product (a ganged sheet's shared
  tool is entered on the Tools page). Undo Received takes it out of use (refused once another step reused it); received
  again, the same tool is back. A repeat order's plate step reuses the plate, as dies and blocks are; the Job Sheet says
  a repeat order's missing plate too. The old Offset Die / Emboss Block / Foils Block links left the Master menu (their pages still open).
- P3: the list is the Job Card list in planning mode (View / Edit open the plan; the row no longer makes the MR, it only
  opens it once made). The menu is renumbered: 1 Production Planning, 2 Work Orders, 3 Issue Material, 4 Shop Floor,
  5 Finish & Quality, 6 Close-out; "Planning" is now "Machine Planning".
- A material typed on the Job Card has a **For process**; with none, it goes to the first process that takes its type
  and doesn't have it calculated (glue to pasting, not to printing's inks).
- Tests: backend `test/unit/plan-steps.test.ts`, the Production Planning test in `test/production.test.ts`, the Process
  Master, Machine, Employees and Tools tests; browser `e2e/production-planning.spec.js`, plus the updated smoke,
  job-card-mr, process-types and floor-masters specs.

**Build order:** first everything up to and including Production Planning, made perfect; then P5 (an operation
starts when its own needs are ready). Nothing is committed until the owner says so.

## Defaults taken (the owner said yes, 2026-11-19)

| Question | Default |
|---|---|
| What a process needs | **material types** (the item types: paper, ink, films, packing, other) and **tool types**. The exact item comes from the job |
| Plate | a **tool** (printing plate, coating plate), made by its process step as dies and blocks are |
| Removing a step | only a step the planner added. A step the routing requires, or the SOB asks for, can be moved but not removed (to drop it, change the SOB) |
| Step 6 rule (later) | a step may start when the step before it gave its output **and** its own materials and tools are ready |
| Job Card Scheduling | **replaced** by Production Planning (its old address opens Planning) |
| Create MR | moves to Production Planning (no longer a row icon on the list) |

## What exists and is kept

- **Machines:** `machines.operation_kinds` is the one place saying what a machine does. The Process Master's
  "Machines" edits the same list, and the plan's `placedSteps` reads it.
- **People:** `floor_people` (department) and `floor_person_work_centres` (the machines a person runs).
- **Process types:** `operation_types`. The 16 built-in types are in code; the factory adds its own.
- **Planner:** `JobPlanService.of` → `planOperations`: steps from the routing and the SOB, sides, passes, quantity
  flow. It is recomputed live; `job_cards.planned_operations` is only a cache. At submit, `operation_cards` freeze it.
- **Tools:** `tools` (offset die, emboss block, foils block), made from `process_steps`; plates are only process
  steps. The submit check reads the steps (`toolSteps`).

## P1. Masters

**P1a. Processes: what a process needs before it can start** (new table `operation_requirements`)
- Each process type has two lists:
  - **Materials it needs:** item types.
  - **Tools it needs:** tool types.
- Defaults from code, used while no row is saved (so today's behaviour stays):

  | Process | Materials | Tools |
  |---|---|---|
  | sheeting | paper | — |
  | printing | paper, ink | printing plate |
  | coating | — | coating plate |
  | lamination | films | — |
  | foil | — | foils block |
  | emboss | — | emboss block |
  | die-cut | — | offset die |
  | die-cut emboss | — | offset die, emboss block |
  | all others | — | — |

- The planned operation's `toolSteps` come from its tool types. So the submit check, the plan and the screens read
  the same rule.
- Screen: the Process Types page (Setup › Process Types) gets **Needs materials** and **Needs tools** on every row,
  built-in ones included, plus the machines that do the process (shown there, edited on the Process Master).

**P1b. Machine: the processes it does**
- The Machine form gets a **Processes it does** multi-select. Today it is worked out from Machine Type only.
- Machine Type still gives the first guess for a new machine.
- The form shows the machine's **operators** (the people who run it), read from the Employees master.

**P1c. Employees (factory workers)**
- Floor People becomes **Employees** in Setup: Code, Name, Plant, Department, Machines they run (exists), plus Mobile
  and Role (operator / assistant / helper).
- In planning, a machine's operator list is the employees who run it.

**P1d. Tool master**
- `tools.kind` adds `printing_plate` and `coating_plate`.
- When a Printing Plate or Coating Plate step is marked received, it makes a tool for that job's artwork, as a die
  or block step does today.
- One **Tools** page in Setup with a tab for each tool type: Code, Name, For (client, product, artwork number), Ups,
  Vendor, Made by (its process step), Status.

## P2. The job's own operations (ERPNext: the Work Order's Operations table, copied from the routing, editable in draft)

- New table `job_card_plan_steps`: the card's own copy of its routing steps.
  - Columns: seq, operation, the SOB a pieces' step is for (null: the sheet), required, added by the planner,
    machine, operator, chosen tools.
  - Made from the routing the first time the plan is changed. With no row, the routing is used as today.
- `JobPlanService.of` uses the card's steps in place of its routing. So the check, the submit, the material
  calculation and the machine booking all see the planner's plan.
- **Rules:**
  - Steps move only within their stage: sheet steps among sheet steps before the cut, pieces steps among pieces
    steps.
  - A step that is required or that the SOB asks for can't be removed.
  - The machine must do that process; the operator must run that machine.
  - Changes are allowed only while the job is open.
- On submit, `operation_cards` gains `planned_operator_id` and `tool_ids`. A card's entry starts with its planned
  operator. After submit nothing changes: the order is locked.

## P3. Production Planning list and page

- **Menu:** Manufacturing gets **Production Planning** before Work Orders. "Job Card Scheduling" leaves the Job Card
  folder, and `/job-card-generate` opens Planning. The machine board "Planning" is renamed **Machine Planning**, so
  the two names differ.
- **List:** today's Job Card Scheduling list (Job Sheet style), with the same columns and tabs.
- **Page:** in the manufacturing look (DocPage, ERPNext layout), with three sections:
  - **Job:** the card's key figures. "Edit job card" opens the Job Card form staff know (paper, cut, press).
  - **Operations:** a grid with No., Process, Side, Machine (dropdown of machines that do it), Operator (dropdown of
    that machine's employees), Needs (material chips and tool chips with their state), and Move up / Move down /
    Remove / Add operation.
  - **Material for this job:** the existing box.
- **One button:** **Create MR**. Once the MR exists, the page links to it and to the Work Order.

## P4. Tests and browser check

- Backend tests for each P: the rules and the plan with the planner's steps.
- One browser spec through the Planning page.
- The full run at the end.

## Masters menu and one Process Master (owner 2026-11-19, later)

- Machines, Process Master, Tools and Employees are in the **Master** menu; Manufacturing › Setup keeps Process Route
  (was Routings), Shifts, Reasons and QC Check Lists.
- **One Process Master** (`compat/orders/masters/compat-process-master.controller.ts`): Process Types and Operation
  Standards are its sections. The list (Active / Inactive tabs, search, Add process); a process opened shows Basics,
  Needs before it can start, Machines, Standard figures, saved at once (`PUT /process-master/:code`: a section not
  sent stays; a plant's figures left out are taken off). `/process-types` and `/operation-standards` open it.

## P5. An operation starts when its own needs are ready (built 2026-11-19, the owner's "complete that")

Built: `OperationReadinessService` and the setting `manufacturing.start_each_operation` (default on; off = the job waits
for all its material, as before).
- Each material line goes to its process (`materialStepOf`, shared with Planning). A store material is ready once some
  is issued to the job; a floor material (ink, glue bought for stock) once the job holds or used some. A tool once its
  Process Approval step is done, approved or reused.
- A card not started yet is refused its first entry (and Start on the machine screen) while it waits, saying for what.
- A type the Process Master asks with none on the job is a warning (Planning, and "To check" at submit), not a block.
- Submit: a shortage only a later step has warns ("Printing waits for Cyan …: it starts when it comes"); the first step's
  material still follows `manufacturing.submit_needs_stock_complete`.
- Operation Cards list: a Can Start column (Ready / Waiting: …); its page's headline says what it waits for. The
  machine screen's Start takes the operator Production Planning chose when none is given.

Original intent:

- An Operation Card takes entries when the step before gave output **and** its own material types are in WIP or on
  the floor, and its tools are ready.
- The job no longer waits for all its material.
- Example: cutting runs on paper while the ink is still on order.
