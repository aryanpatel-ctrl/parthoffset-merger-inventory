# Review: the Stock ▸ popup (owner 2026-11-19)

The Review page held a job line's stock automatically and the reviewer could not see where it came from. Now each
line has **Stock ▸** (Available column, Review and MR pages) opening one popup; built 2026-11-19/20, not committed.

## What it shows (`GET /inventory/material-requisition/:id/lines/:lineId/stock`, `LineStockService`)
- Head: the item, MR / job, what it still needs and by when, what it holds now; totals (in stock, held, free, coming).
- 1 In stock now: each lot (store › location, batch, received, expiry, state), who holds it (this job in bold), free.
- 2 Coming in: open POs with due date, receipts in QC, RFQs.
- 3 Other jobs needing it: lines holding it and lines waiting for review, with need dates (earlier ones marked).
- 4 Usage: issued in the last 30 / 90 days (net of returns), reorder level, what taking it leaves free.

## The reviewer's decision (section 5, `PUT …/lines/:lineId/stock-choice`, `MrService.setStockChoice`)
- **Take from stock** (suggested: what it holds plus what is free, up to what it needs) and **Buy** (the rest).
  Stored as `mr_lines.buy_qty`; the line holds free stock only up to *needs − (buy − received for it)*
  (`stockCapOf`, `allocate`'s `cap`), and its figures (To RFQ) follow.
- **Lots** (optional): ticked lots with quantities, adding up to what comes from stock (`mr_line_lots`). The hold sits on
  them (HeldInService), the issue takes them first and another job's issue last (`claimsFor`, `claimOrderOf`).
- **Move hold**: takes the line ahead of other jobs, with a reason (the existing `move-hold`).
- Nothing is held by looking or choosing; a line holds when approved. **Approve is refused** when less than the chosen
  quantity is free now (`assertChosenStock`, both the MR review and the Job Card MR review), saying so.
- "Suggest, reviewer confirms" is the existing setting `production.demand_review` (a Job Card's MR waits for review).

Holds stay quantities per item and plant, worked out live; a chosen lot guides where, never more than the line holds.
Migrations 0156 (`mr_lines.buy_qty`) and 0157 (`mr_line_lots`).
