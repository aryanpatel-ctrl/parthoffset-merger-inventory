# E1: Work Order and Job Card rules, ERPNext vs ours (2026-12-02)

Source: ERPNext v16 `manufacturing/doctype/work_order/work_order.py` and `job_card/job_card.py`. These are all their refusals, not a sample. Ours: production-job, operation-card, production-receipt and material-issue services.

Legend: **Same** = same rule, ERPNext's words. **Ours** = same rule, our words kept. **Not ours** = needs a BOM or a warehouse setup we don't have (no BOM, owner rule). **Diff** = deliberate difference (see DECISIONS-LOG).

## Work Order

| ERPNext refusal | Ours | Where |
|---|---|---|
| Quantity to Manufacture must be greater than 0 | Ours: a job's rows each need a production quantity | job-card.service |
| Operation Time must be greater than 0 for Operation {0} | Same (booking note, Phase 1) | machine-planning |
| Planned End Date cannot be before Planned Start Date | Same rule: dates come from the booking, never typed | machine-planning |
| Capacity Planning Error, planned start time can not be same as end time | Same rule: a booking is at least 1 minute | machine-planning |
| Row {0}: Workstation or Workstation Type is mandatory for an operation {1} | Same rule: "no workstation to book it on" | machine-planning |
| Row #{0}: Sequence ID must be … | Not needed: our steps come in routing order | routing |
| {0} ({1}) cannot be greater than planned quantity ({2}) in Work Order {3} | **Same** (12-02), with Over Production % | production-receipt |
| Cannot produce more Item {0} than Sales Order quantity {1} {2} | Same rule: the job's quantity is its orders' (receipt cap) | production-receipt |
| Completed Qty cannot be greater than 'Qty to Manufacture' | Same rule: a step takes no more than its source gave | operation-card |
| Can not close Work Order. Since {0} Job Cards are in Work In Progress state | Ours: Close lists the cards still in progress | production-job close |
| Closed Work Order can not be stopped or Re-opened | Ours: re-open only when the setting allows it | production-job |
| Stopped Work Order cannot be cancelled, Unstop it first to cancel | Ours: a stopped job is opened again first | production-job |
| Cannot cancel because submitted Stock Entry {0} exists | Ours: "has material issued / has entries" on Back to open | production-job withdraw |
| Actual End Date cannot be before Actual Start Date | Same rule: both come from entries and receipts | reports |
| Work-in-Progress / Target Warehouse is required before Submit | Not ours: the plant's WIP and FG places are fixed | org |
| BOM, Item Template, Customer Provided Item, disassemble, reserved-qty consume | Not ours (no BOM) | n/a |
| Transaction not allowed against stopped Work Order {0} | **Same** (12-02): entries, receipts, material issue | operation-card, production-receipt, material-issue, job-card |

## Job Card

| ERPNext refusal | Ours | Where |
|---|---|---|
| Cancelled Job Card cannot be processed | **Same** (12-02) | operation-card addEntry |
| You can't make any changes to Job Card since Work Order is closed | **Same** (12-02) | operation-card addEntry |
| Row {0}: From time must be less than to time / From Time and To Time fields are required / … is overlapping with … | Same (Phase 2) | operation-card timeLogOf |
| {0}, complete the operation {1} before the operation {2} | Same (E2) | operation-card assertCanStart |
| Quality Inspection {0} is not submitted / is rejected for the item | Same (E3) | in-process-check |
| Time logs are required for {0} {1} | Same rule: Enforce Time Logs setting | operation-card |
| Completed quantity / Process loss / Pending quantity cannot be negative | Same rule: good and waste are 0 or more | operation-card |
| Extra Job Card Quantity (for quantity above the Work Order's) | Same rule: a step takes no more than it may | operation-card |
| Job Card On Hold (no submit while on hold) | Same rule: a card on its machine is completed there | operation-card |
| Operation {0} does not belong to the work order {1} | Same rule: cards are made from the job's steps only | production-job |
| Please set the WIP / Target Warehouse in the Job Card | Not ours (fixed places) | n/a |
| Row {0}: Operation is required against the raw material item {1} | Not ours (no BOM items per operation) | n/a |
| This Job Card has no raw materials to transfer | Not ours: material goes by the job's MR | n/a |

## Built in Phase 6 (12-02), against these doctypes

- Sub Operations (Operation, Job Card), Corrective Operation, half-day holidays: decisions 24-27.
- Batch split and manual Create Job Card: not built, owner question (decision 28).

## Result

Every ERPNext Work Order and Job Card refusal that applies without a BOM is in our flow. The ones about stopped, closed and cancelled documents and over-receipt now use ERPNext's words first. Tests: production (215), mr, operation-lane: green.
