# E3 Quality Inspection and E4 Dispatch, ERPNext vs ours (2026-12-02)

Source: ERPNext v16 `stock/doctype/quality_inspection/quality_inspection.py`, `stock/doctype/delivery_note/delivery_note.py`, `controllers/selling_controller.py`. Legend as in E1.

## E3: Quality Inspection (in-process: our Process QC; finished goods: our FG Quality Check)

| ERPNext rule | Ours |
|---|---|
| A reading: up to 10 numeric readings, each between Min and Max, else Rejected | Same: `readings` per parameter, each within min to max (J5) |
| Non-numeric reading: Reading Value equal to Value, else Rejected | Same: `value` against the expected text |
| Manual Inspection: the reading's status is set by hand | Same: `manual` with its own result |
| One rejected reading rejects the inspection (unless Manual Inspection on the inspection) | Same rule |
| Sample Size must be greater than zero | Same: sample size 1 or more |
| Quality Inspection {0} is not submitted / is rejected (the next step or the stock waits) | Same words (E3, 11-21 gate, Stop or Warn settings) |
| Acceptance Criteria Formula (formula_based_criteria) | **Diff**: not built. It runs code typed into a master, and our check lists use min, max and expected values instead |
| Parameter Group | Not built: our check lists group parameters by the steps they apply to (`whenOperations`) |
| FG inspection: numeric readings on finished goods | **Diff**: our FG Quality Check records pass, fail or n/a per check plus accepted and rejected quantity per product (owner flow, F6). The numeric readings stay on the in-process check |

## E4: Delivery (our Dispatch)

| ERPNext refusal | Ours |
|---|---|
| {0} {1} is cancelled or closed | **Same** (12-02): "Sales Order X is cancelled or closed: …" on a dispatch line |
| Sales Order required for Item {0} | Same rule: a dispatch line is always an order's |
| Warehouse required for stock Item {0} | Same rule: dispatched from the plant's FG store |
| This document is over limit by {0} for {item} (over-delivery allowance) | Same words (E4, 12-02) |
| Not enough stock (NegativeStockError) | Same rule: only accepted, unrestricted FG stock of the order is dispatched |
| Row {0}: Packed Qty must be equal to {1} Qty (Packing Slip) | **Same** (12-02, decision 36): Packing Slip built with ERPNext's checks; a dispatch going out part-packed is refused |
| Customer {0} does not belong to project, Installation Note, Sales Invoice already submitted | Not ours (no projects, installation or invoices here) |
| Delivery Trip, Shipment | **Built** (12-02, decisions 37, 38) with ERPNext's checks and words |
| e-way bill | Skipped for now (owner 12-02) |

## Result

The quality and dispatch rules that apply to a printing factory are the same as ERPNext's, and ERPNext's words come first where a refusal is the same. Not built: formulas in QC check lists, and the e-way bill (owner: later). Packing Slip, Delivery Trip and Shipment are built (decisions 36-38). Tests: dispatch, orders, reports, dispatch-rules green.
