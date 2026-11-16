# Ten orders, store stock to dispatch: our platform against ERPNext (2026-11-16)

The second half of `scenario-10-orders.md`. The ten orders' material is in the store and held per job; this run takes
the nine live jobs (order 10 was cancelled) through manufacturing to dispatch, on our platform (`parthoffset_dev`,
`scripts/scenario-10-orders-mfg.mjs`, run as claude.test through the services) and on ERPNext. Each step's answer is
logged; a refusal is a finding, not a stop.

## The run on our platform

| Phase | What was done | What happened |
|---|---|---|
| prep | Each sheet's printing plates made (CTP step, PS-2026-0001 … 0009). PR-2026-0002 (20 replacement sheets rejected again) settled by the vendor's replacement, delivered and accepted | Plates done; PR-2026-0002 "replacement received", PO-2026-0008 complete |
| check | The pre-production check of each job | Blocked until its plate is made; JC-6 and JC-8 blocked 10 sheets short (right: their replacement had been rejected); every job warned it falls 1–3% short (the machines' standard waste is more than the planner's wastage) |
| submit | Each job submitted; the warning needs a reason | Operation Cards made from the routing, the press booked job after job |
| reroute | JC-1 and JC-2 given the carton's real process (the scenario's SOBs had colours only): back to open, SOB changed with a reason (die-cut, Side+Bottom pasting; JC-2 also thermal gloss lamination), submitted again | The demand recalculated by itself: glue on both, film on JC-2, the MRs back to review; a die drawing asked; the ArtWork not sent back (the print did not change). Steps now printing → (lamination, outside) → die-cut → stripping → pasting → packing |
| materials | The two MRs approved; JC-2's film bought (PO-2026-0009); 10 Kg glue bought for stock (MR-2026-0003, PO-2026-0010) with a floor Min/Max; Ask the store; transfers submitted; dies made | The floor topped up (inks to 10 Kg, glue 6 Kg) |
| issue | Each job's store material (paper, plates, boxes, film) issued to its work in process; JC-6 and JC-8 also their re-order MRs' paper | Each job "in process"; its WIP at its real cost (JC-4: 300 old sheets at ₹14 + 780 bought at ₹14.50) |
| run | Every step entered: make-ready and running minutes, waste by reason, ink at printing and glue at pasting from the floor, final. A 45-minute press breakdown (DTE-2026-0001). JC-3's printing waste over its allowance (needs a reason). JC-2's lamination at Nilkanth Lamination: challan JWC-2026-0001 with the printed sheets and the film, inward with the step's entry, the job worker's bill | Die-cut turned 1,230 sheets into 9,840 pieces (8 up); the gang job split into 3,964 of each product; the floor went below its Min and asked the store again |
| finish | Each job received into finished goods (JC-4 500 short as final: its loss booked) | All nine jobs completed |
| qc | Each receipt checked on its check list; JC-5 300 rejected (print defects) and reworked: 240 saved, received again, accepted; JC-7 50 rejected (colour) | Accepted pieces usable; rejected in quarantine |
| dispatch | One challan per client (Bueno Salud's four orders on one); order 1 in two parts; the rejected pieces tried | Refused: "OR-7: at most 8,869 more can go"; everything else dispatched |
| close | Each order sent short closed ("customer accepts the short quantity"); cost sheets and reports read | Orders closed; per job planned against actual cost |

## Gaps found, and what was done

1. **Finished goods could not be received at all (high, fixed).** Every receipt failed with "productId Invalid UUID": the products brought over from the current app have ids Postgres takes but zod's `uuid()` does not. The same strict check was on four settings (QC-skip categories, scrap item, process inks, the logo). Replaced by one shared check (`zId`, any well-formed id).
2. **A step closed on nothing (high, fixed).** With JC-2's lamination not back, its die-cut, stripping, pasting and packing could each be closed "completed" with 0 pieces, and pasting even took glue from the floor. Now a step can't take its final entry while the step before it is open, and floor stock goes only with an entry that made something.
3. **Rework counted twice (medium, fixed).** JC-5's cost sheet counted 12,132 pieces (11,892 received + the 240 reworked, which were among them); the per-piece cost was low. A rework's receipt no longer counts as made pieces (cost sheet and jobs report).
4. **The jobs report left out job work (medium, fixed).** JC-2's operating cost in the report was ₹881 below its cost sheet: the job worker's charge. Now in both.
5. **A rework had no machine, so it cost nothing (low, fixed).** A rework card given an operation got no machine; its 90 minutes cost ₹0 and the cost-of-poor-quality report showed ₹0. It now takes its operation's machine.
6. **The floor top-up made a request per ink (low, fixed).** Four drafts (TRF-2026-0004 … 0007) for one floor; an open top-up draft from the same store now takes the new lines.
7. **Every job falls short, found late (medium, fixed).** The planner's wastage (e.g. 80 sheets) is less than the machines' standard waste (printing alone 111), and it was said only at the Job Card's check, after the paper was bought and held. The Job Sheet now works out the same plan when it is checked and completed: "SOB-1: the steps give 9,406 of 10,000 pieces with 100 sheets wastage. About 177 sheets wastage would give them all".
8. **A check list asked what the job did not do (low, fixed).** Every box's final check asked "Glue bond", also of the boxes not pasted. A check list's parameter may now be "only when the job has" some steps (Glue bond: pasting; size and creasing: die-cut; coating, lamination and foil: those steps). The QC form asks the rest and names those as not applicable.

## Not tested here

Machine screen Start/Pause (tested in production.test.ts), a job stopped and resumed, a reprint, scrap sale, job work's ITC-04 file.

## The same on ERPNext (16.37, run by script on its own site)

Masters it needed first:
- Workstations with hour rates, Operations and Routings.
- A BOM per product, with operations, the paper, plates, boxes and inks.
- For the outside lamination: a semi-finished item and its own BOM for every step, a subcontracting BOM, a service item.
- A Quality Inspection template.
- The company's default WIP, FG and scrap warehouses.

| Case | ERPNext | Ours |
|---|---|---|
| SO-1, full route in house | Work Order from the SO, a Job Card per operation (time logs required), transfer, Manufacture, two Delivery Notes, SO Closed at 97%. Steps out of order refused; a step can't finish more than the step before; a Job Card can't complete with 0. Process loss taken from the Job Cards | The same checks. A step's final entry is now refused while the step before it is open (gap 2) |
| Units | A Job Card counts finished pieces only: no printing sheets, no UPS. A part Manufacture is refused when the sheets come to a fraction ("Quantity (1309.5) cannot be a fraction") | Each step in its own unit (sheets at printing, pieces after die-cut, 8 up) |
| SO-2, lamination outside | v16 "Track Semi Finished Goods": an item and a BOM for each step, then Subcontracting PO → Order → send (printed + film) → receipt (5,900 good, 50 rejected) → bill. The next step still asks for the full quantity after a short receipt (edited by hand). The Work Order's loss adds every step's (800, real 220). The planned cost counts each stage again (₹25.71 a piece against ₹5.97 actual) | A challan of the job's sheets and film, an inward that is the step's entry, the job worker's bill; its charge on the job's cost |
| SO-9, gang job | One main item with the second as a Co-Product (50% of the cost). Job Cards and the Work Order know only the main item; the co-product's quantity is not cut by the loss; the SO's second line shows nothing produced | A Gang Job, then one print run split into each product's own stream, packed and received per product |
| SO-5, rejection and rework | A Quality Inspection passes or fails a sample: no "300 rejected" split. A rejected inspection blocks the Manufacture. Rejected pieces are moved by hand; rework needs a BOM of the item from itself ("Do Not Explode") and a Work Order not linked to the SO | The check splits the lot (accepted usable, rejected to quarantine with a reason); a rework card; the saved pieces received and checked again |
| SO-4, 500 short | Work Order Completed with loss 500; the loss raises the good pieces' cost (no account of its own) | The same: the loss booked on the final receipt |
| Floor stock | A source warehouse per BOM item: inks and glue from the Production Floor. Setting the Work Order's own source warehouse sends every item to the store, floor items included | Floor items are never issued: used at the step from the floor; the floor topped up from the store at its Min |
| Downtime | Downtime Entry needs an Employee; tied to the workstation only, no cost | Tied to the machine and the Operation Card |
| Material over-issue | A transfer of 1,450 sheets against 1,350 needed is allowed | An issue never passes what the MR line still needs |
| Delivering rejected stock | Allowed from the Rejected warehouse | Refused ("at most 8,869 more can go") |

**Where ERPNext is stronger:**
- Its actual operating cost from time logs goes into the stock value, with planned against actual on the Work Order. We have this too, on the cost sheet.
- Scrap is valued as an item.
- The subcontracting chain carries India Compliance on the challan. Our job work has the ITC-04 data.

**Where ours fits a carton factory better:**
- Sheets and pieces per step.
- Gang jobs with a stream per product.
- The QC split of a lot into accepted and rejected.
- Floor stock kept topped up from the store.
- No over-issue and no delivery of rejected pieces.
