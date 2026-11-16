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
7. **Every job falls short, found late (medium, decision asked).** The planner's wastage (e.g. 80 sheets) is less than the machines' standard waste (printing alone 111), so each job warns "the steps give 9,406 of 10,000 pieces" — at the Job Card's check, after the paper is bought and held. Proposal: the same warning when the Job Sheet is completed, with the wastage the steps need suggested.
8. **A check list asks what the job did not do (low, open).** Every box's final check asks "Glue bond", also for the jobs with no pasting step. Either a "not applicable" reading, or separate check lists for the categories that are not pasted.

## Not tested here

Machine screen Start/Pause (tested in production.test.ts), a job stopped and resumed, a reprint, scrap sale, job work's ITC-04 file.
