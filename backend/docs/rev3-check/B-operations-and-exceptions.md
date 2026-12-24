# Rev3 PDF gap analysis, part B: operation start, shop floor, job work, downtime, reconciliation

Repo state: branch `manufacturing-erp-rebuild` at f0bc02e3 (manufacturing restored, working tree clean apart from untracked backups, demo, plan.txt).
Paths below are relative to `/Users/aryanpatel/Desktop/parthoffset-platform`. Abbreviations: OCS = `backend/src/modules/manufacturing/operation-card.service.ts`, MSS = `.../machine-screen.service.ts`, SCS = `.../subcontracting.service.ts`, JWS = `.../job-work.service.ts`, DTS = `.../downtime.service.ts`, PQS = `.../process-quality.service.ts`, WTS = `.../wip-transfer.service.ts`, SCH = `backend/src/db/schema/manufacturing.ts`, SFJ = `frontend/src/modules/manufacturing/pages/ShopFloorJob.jsx`, OCD = `frontend/src/modules/manufacturing/pages/OperationCardDoc.jsx`, OWP = `frontend/src/modules/manufacturing/components/OutwardParts.jsx`.

Status key: BUILT, PARTIAL (how it differs is noted), MISSING, CONFLICTS (the platform does the opposite on purpose; the owner decision is cited).

How the platform models it now (needed to read the rows): an Operation Card (OPC) is one operation of a Work Order (the Job Card). `operation_cards.outside`, `supplier_id` and `run_at` ('in_house' | 'outward' | null, migration 0279) hold the mode, one per card (SCH:76-82). Entries are `operation_card_rows` (good, waste, final, reversed_*). Machine runs are `operation_card_timers`. A completed entry raises an IPQC Request (`process_qc_requests`), which an In-process QC (`process_quality_checks`: accepted, rejected, rework, on_hold) decides. Accepted output moves on a WIP Transfer (`wip_transfers`). Outside work runs Subcontracting Order (SCO), then Job Work Challan (JWC, the outward challan), then inward with its QC, then Subcontracting Receipt (SCR), Rejection Note and Loss Claim. Paper is used up at the Production Receipt (`used_by_job`), not at each entry. WIP has no lot of its own: lots are material batches (and FG batches) only.

---

## Page 8: Operation start, in-house or subcontracting

| PDF ref | Requirement | Status | Evidence | Note |
|---|---|---|---|---|
| p8-01 | Open the operation: console shows qty ready, planned mode, two options | PARTIAL | SFJ:69-81 (`open`); OWP:22-48 `RunAtDialog` ("ready for N"); OCS:838-843 `askRunAt` | The dialog appears only when a card is opened from the Shop Floor job page. The planned mode is not highlighted. Process Master `execution` ('ask'/'internal'/'external', `db/schema/production-masters.ts:123`) skips the question: 'internal' is posted In house with no dialog, 'external' goes straight to Outward. Opening the card from anywhere else (Operation Cards list, Plant Floor) never asks. |
| p8-01 exc | Subcontracting disabled, with the reason, when the step has no approved vendor or is not allowed outside | PARTIAL | SFJ:76-80 (UI only); SCS:122-139 `outward` → OCS:1557-1584 `makeOutward` checks only that the job worker is active and has the job_work role | The server never checks Process Master `execution`, so an 'internal' step can still be sent out through the API. OCD:440 "Send for subcontracting" appears whenever the machine is down, whatever `execution` says. When the dialog is shown, Outward is never disabled and no reason is given. There is no approved-vendor-per-process list and no rate master. |
| p8-02 | Choose the mode; Start disabled until one is chosen | CONFLICTS | OCS:1534-1537 `keepInHouse` (called at OCS:1518 on any entry and at MSS:105 on Start); MSS:62-108 `start` has no `run_at` check | Owner 2026-12-03 ("asked once… Worked on in the plant: In house from now, never asked again"): Start or a desk entry silently records In house. The Start button (OCD:432) is shown whatever `runAt` is. |
| p8-02 exc | A choice different from the plan needs a reason and supervisor approval | MISSING | OCS:1540-1550 `chooseInHouse` / OCS:1557 `makeOutward`: no reason, no approval; route right is `jobcardgenerate_update` only (`compat-operation-cards.controller.ts:297-302`, `compat-subcontracting.controller.ts:88-92`) | An audit event is written (OCS:1547, 1582), with no reason and no approver. |
| p8-03 | If In-house, run the readiness check: accepted input, materials, tools, machine, operator, first-off | BUILT | OCS:165-208 `assertCanStart` (input held by QC, nothing to take, paper waiting or blocked, floor share, `readiness.forCards`); MSS:66-69 (workstation Maintenance/Problem), MSS:76-77 (open downtime), MSS:86-101 (operator required, authorised, busy); first piece gates good output at OCS:1386-1388 (`firstPieceOf`) | Tool readiness is "its Process Approval step is done" (`operation-readiness.service.ts:43, 165-172`), not the tool's physical state (see p49). |
| p8-04 | If Subcontracting: pick approved vendor and rate; create job work order, service PO and outward challan | PARTIAL | SCS:122-158 (`outward`, `create`: draft SCO), SCS:253-283 `transfer` (draft JWC); OWP:59-160 | The SCO is the job work order and service PO in one; there is no purchasing PO. The rate is optional (0 by default, SCS:169) and not checked against a rate master. The vendor is any active supplier with the `job_work` role. |
| p8-04 exc | Free the machine slot and any material the vendor will supply | PARTIAL | OCS:1577 (`planning.unbook` "Outward: at …"); OCS:1581 clears queue rank | The slot is freed. Reserved material the vendor supplies (glue, film) is not released: no reservation is touched. |
| p8-05 | Lock the decision: save mode, qty, user, time, reason on the operation; update schedule, due date, planned cost | PARTIAL | SCH:82 `run_at` only; audit event OCS:1547/1582 | There are no `mode_decided_by/at/reason` or `exec_mode` vs `planned_mode` columns. The planned mode is not stored per card (only `outside` at submit, plus the Process Master `execution`). No due date or cost is re-planned ("no cost for now", owner 2026-11-17). |
| p8-05 exc | After a run starts or a challan is issued, mode changes only through change process | PARTIAL | OCS:1566-1567 (refused while running), OCS:1572-1575 (refused while a live SCO/JWC exists) | Changing the job worker is blocked until the SCO is cancelled. In house → Outward stays possible after a run, by design ("what it did in the plant stays", owner 2026-12-03), with no change request. |
| p8 ctrl | Options shown: planned highlighted but user must confirm | CONFLICTS | SFJ:76-79 | Owner 2026-12-03 "Process Master › In house or outward: In house never asks". |
| p8 ctrl | Split quantity: part in-house, part outside; sum = operation qty | PARTIAL | SCS:94-103 `room` (planned − done in plant − live orders); OCS:1581 sets `outside=true` for the whole card | The split is sequential only: work done in the plant first, the rest outside. After Outward the card is all outside, so the plant cannot run a remainder in parallel. There is no equality check: `room` is an upper bound only. |
| p8 ctrl | Vendor readiness: approved vendor, valid rate, accepted WIP and complete challan data before dispatch | PARTIAL | JWS:346-357 (qty ≤ available WIP), JWS:375-379 (WIP lots exist) | Accepted WIP is enforced through `available`. There is no valid-rate check, and no transporter or e-way bill is required (see p10). |
| p8 rule | Same quantity never open in-house and outside at once | PARTIAL | OCS:1566-1567; SCS:94-103 | The mode is per card, so it holds when used through the UI. The server does not refuse Start on an outside card: MSS:62-108 has no `outside` check, and `addEntry` refuses only a *final* entry on an outside step (OCS:1348-1351). A non-final desk entry on an outside card is not refused. |

## Page 9: Shop floor and in-process QC

| PDF ref | Requirement | Status | Evidence | Note |
|---|---|---|---|---|
| p9-01 | Set up and inspect: scan order and tool IDs; first-off vs approved standard | PARTIAL | `first-piece.service.ts:16-89` (request, decide, Pass/Defect); OCS:878 `chooseTool` | First-piece QC exists (owner 2026-12-20). There is no scanning, and tool IDs are chosen on Production Planning, not scanned. |
| p9-01 exc | On failure adjust setup and repeat before full run | BUILT | `first-piece.service.ts:20` ("Failed: set it right and ask again; setup waste may be entered") | |
| p9-02 | Run and record operator, shift, time, downtime, lot inputs, actual use, output by batch | PARTIAL | `operation_card_rows` SCH:210-244 (shift, machine, operator, crew, from/to, good, waste); floor materials by batch `operation_card_row_materials` SCH:287-298 | Input lots of the main board are not recorded per entry: paper is used at receipt. Output has no lot or batch ID. |
| p9-02 exc | Downtime entry offers job work for remaining qty | PARTIAL | OCD:440 "Send for subcontracting" on the *Operation Card* while `machineDown`; DTS has no job work action | Covered in detail under p12. |
| p9-03 | Inspect each transfer lot with sampling plan; record measurements, defects, inspector, time | PARTIAL | PQS:107-176 `decide` (inspectorId = user, `sample_size`, readings via QC template, per IPQC Request batch) | It is per entry batch (an IPQC Request per Complete), not per lot. The sample size is a number, not a sampling plan. With `qc_counts_only` = true (default, README settings) only Pass/Defect counts are kept, no measurements. |
| p9-03 exc | Split result into accepted, held, rework, rejected | BUILT | PQS:145-160 (four buckets; request decided whole, sum must equal); SCH:1176-1186 | |
| p9-04 | Release accepted WIP to next op; track pending balance separately | BUILT | WTS:83-112 `transfer` (≤ accepted − sent), WTS:115 `receive`; transfer statuses `domain/process-statuses.ts:39-45` | |
| p9-04 ex | Pass 900 of 1,000: only 900 move, 100 held | BUILT | WTS:95 | |
| p9-05 | Reinspect rework, post approved scrap, reconcile input/output/open WIP | PARTIAL | Rework → corrective card whose output raises a new IPQC on the step (OCS:1504-1514; `rejection-note.service.ts:37-41`); scrap by weight at receipt `scrap.service.ts:70-104`; reconciliation `job-reconciliation.service.ts` | Scrap is an estimate or weight per receipt. There is no approved scrap record (see p22 Scrap). |
| p9-05 exc | Complete only after every quantity is accounted for | PARTIAL | `finalWaits` OCS:899-921; outside OCS:214-238 `outsideBlockers`; job close `production-job.service.ts:487` `closeCheck` | A step's final entry asks a reason for what is not accounted (`not_accounted`, SCH:234-235). That lets a step close with an explained gap instead of blocking it. |
| p9 plan | Inspection plan by operation (printing, lamination, die-cut, pasting) | BUILT | Process Master QC template `qcTemplateId` (`operation-types.service.ts:64-71`), `qc-check-list.service.ts` | Configurable; the content depends on master data. |
| p9 handover | At shift change record open qty, machine state, holds, next checks | MISSING | MSS:120-140 `handOver` only swaps the operator on a running timer | No handover record (see p21 Shift handover). |
| p9 rule | Failed lot stays blocked; authorized concession, scope, customer approval before release | CONFLICTS | PQS:152-154: a failed reading may be *accepted* by the inspector with a note; settings `in_process_check_missing` / `in_process_check_rejected` may be `warn` (README settings table) | There is no concession document, no second approver and no customer approval. The `warn` modes (owner 2026-11-21 in-process check gate, "Stop/Warn settings") let unchecked or rejected output move on. |

## Page 10: Outside job work

| PDF ref | Requirement | Status | Evidence | Note |
|---|---|---|---|---|
| p10-01 | Job work order + service PO with rate, expected yield, due date | PARTIAL | `subcontracting_orders` SCH:809-833 (qty, rate, schedule_date) | No expected yield. No separate service PO: the SCO is ERPNext's equivalent. |
| p10-01 exc | Who supplies film, who accounts for waste; record source (plan, start choice, downtime) | PARTIAL / MISSING | `goes_with` SCH:826 (tool, inventory, reference) | What goes with the work is recorded. *Who accounts for waste* and the *source* (plan / start / downtime) are MISSING: there is no field, and the SCO has no `downtime_event_id`. |
| p10-02 | Outward challan listing lots, sheets, supplied materials, tools; custody to vendor location; link to parent | BUILT | JWS:346-408 `submit` (WIP lots by batch, store material, posts `to_job_worker` into vendor place; tools `markOut` JWS:395-401); `job_work_challans.subcontracting_order_id`, `opc_id`, `card_id` | Tools are listed on the SCO, not as challan lines. |
| p10-03 | Track vendor balance: dispatch, vendor acknowledgement, due date, qty outside | PARTIAL | `job_work_challans.due_back`; outstanding per line JWS:733-737; `atJobWorkers` JWS:834 | There is no vendor-acknowledgement field. Overdue follow-up: no due-back alert or report was found. |
| p10-03 exc | Preserve outstanding after partial returns | BUILT | JWS:422-431 `follow` (partly_received); SCS:336-345 close refused while `out > 0` | |
| p10-04 | Match inward receipts to challan lines; inspect before moving | BUILT | JWS:436-530 `inward` (per lineNo, ≤ outstanding), JWS:538-600 `qc`; OCS:214-238 blockers | |
| p10-04 exc | Hold failed qty for vendor rework or rejection; reinspect returned rework | BUILT | JWS:556-559 (rejected → `hold` for a Rejection Note), JWS:582-587 rework challan; `rejection-note.service.ts:27-35` | |
| p10-05 | Settle: match accepted service, charges, scrap, unused materials, returned tools | PARTIAL | `service_amount` per inward (JWS:521, 591); supplied material back/used JWS:479-489; `loss_claims`; tools `markBack` (`masters/tools.service.ts:152`) | SCO close does not check that tools came back (SCS:336-346). Bills live in the accounts software (owner 2026-11-16, no purchase invoice). |
| p10-05 exc | Keep order open until discrepancies and balances resolved | PARTIAL | SCS:341-343 (out > 0, drafts) | Close does not check pending QC, held rejections or unreturned tools. |
| p10 ex | Partial receipt 2,700 = 2,650 + 30 waste + 20 out; final 2,670 | BUILT | SCR `short_qty` (SCH:905), Loss Claim (`loss-claim.service.ts:21-30`); reconciliation D (`job-reconciliation.service.ts:93-111`) | |
| p10 challan | Vehicle, transporter, e-way bill, HSN, declared value | PARTIAL | `vehicle_no` SCH:648; HSN from item JWS:726; line `value` from stock JWS:388-391; challan PDF `compat-job-work.controller.ts:158-178` | No transporter and no e-way bill ("e-way bill later", owner 2026-12-02, memory autonomous-run). |
| p10 svc | Match service qty and billing basis vs PO and accepted receipts | PARTIAL | `service_amount` = accepted × rate | No billing basis (per sheet / per piece / per kg). There is no PO to match against. |
| p10 custody | Received stock awaiting QC tracked at factory on hold; removed from vendor balance once | PARTIAL | JWS:479-481 `back_from_job_worker` into **WIP** location; `qc_status='pending'` | It leaves the vendor once (BUILT). It lands in ordinary job WIP with a pending flag, not in a QC-hold bucket or location. It is blocked only through `outsideBlockers` and the step's `available`. |

## Page 11: Changes and interruptions

| PDF ref | Requirement | Status | Evidence | Note |
|---|---|---|---|---|
| p11-01 | Pause: capture event, time, operator, machine, lot, last accepted qty | PARTIAL | MSS:145-154 `pause` (timer end only; downtime reason refused) | No lot, and no "last accepted qty" on the pause. |
| p11-01 exc | Contamination / late QC failure: block related WIP and finished lots | PARTIAL | `stock/lot-hold.service.ts:35-47` (material batch and its split batches held wherever they are) | It does not follow into printed WIP or FG made from the batch: FG is a different batch, and the trace is a report only. |
| p11-02 | Trace input lots → printed lots → splits → vendor → shipments | PARTIAL | `reports/batch-trace.service.ts` | It is batch-level. WIP has no lots, so "printed lots / split lots" do not exist. |
| p11-02 exc | Escalate shipped defects | MISSING | none found | |
| p11-03 | Response: repair, job work, replace material, rework, revised proof; record decision, person, remaining target | PARTIAL | Each exists separately: downtime, `makeOutward`, `askMaterial` (OCS:1196), corrective card, artwork reopen | There is no single decision record with responsible person and remaining target. |
| p11-04 | Revise plan: shortages, delivery, cost, work centre, vendor commitments | PARTIAL | priority replan `production-priority.service.ts:73-134`, `moveToMachine` :192 | No cost re-plan (no cost for now). |
| p11-04 exc | Artwork change: fresh approval, fate of old WIP | MISSING | `job-card.service.ts:384` only refuses revoke when sheet revision changed | No change request (p22). |
| p11-05 | Recheck machine, tool, material, first-off before resuming | PARTIAL | Resume goes through `assertCanStart` only while the card is `open` (OCS:166). A resume of a paused card skips readiness; first piece is not re-asked after downtime | |
| p11-05 exc | Cancellation: stop open work, settle stock/WIP/purchases/costs | PARTIAL | job stop / close / returnLeftovers (`production-job.service.ts`), `job-holds.service.ts` | Outside this part's scope. |
| p11 urgent | Approve priority, reschedule, notify; reallocate stock only via approved transfer | PARTIAL | `setPriority` with reason and preview (`production-priority.service.ts:73`), urgent Start pauses the running card (MSS:80-83) | No approver other than the actor (same right). |
| p11 breakdown | Downtime entry → repair / compatible press / job work from entry | PARTIAL | DTS:156-188; `moveToMachine`; OCD:440 | Job work is not created *from the entry* (see p12). |
| p11 over/under | Tolerance, approve excess, short-close approval | PARTIAL | `over_production_pct` 5% (README settings) | Outside this part's scope. |
| p11 incorrect | Reverse dependent postings in order, correct, repost with reference & reason | PARTIAL | OCS:1758-1771 `correctLast` (reverse latest + repost, `corrects_row_id`), OCS:1774-1847 `reverseLast` | Only the latest entry can be reversed, and dependants block it instead of being reversed in order. No independent approval (see p52). |
| p11 trace rule | Keep original revision and posted qtys; link amendment to predecessor | PARTIAL | Rows are reversed, not deleted (`reversed_at`, `corrects_row_id` SCH:240-244) | Entries: BUILT. Order revisions: outside scope. |

## Page 12: Downtime entry and job work

| PDF ref | Requirement | Status | Evidence | Note |
|---|---|---|---|---|
| p12-01 | Record machine, operation, stop time, fault code, last good output, qty awaiting QC | PARTIAL | `downtime_entries` SCH:506-521 (machine, reason, from/to, operator, shift, opc) | `reason_id` is the fault code. Last good output and qty awaiting QC are not stored; they come from the card. |
| p12-01 exc | Machine blocked for scheduling; maintenance ticket opens | PARTIAL / CONFLICTS | Start blocked MSS:74-77 | Scheduling does not skip a machine with a running downtime (no downtime check found in `machine-planning.service.ts`). A desk entry (OCS:1313) is not refused while the machine is down. There is no maintenance ticket: an auto ticket conflicts with "Nothing automatic" (owner 2026-12-02). |
| p12-01 (order) | Created during an active run while output awaits QC | CONFLICTS | DTS:169-173 refuses while a card runs ("complete it first"); MSS:152-153 Pause refuses a downtime reason | Owner 2026-12-03 "a breakdown is a Downtime Entry, after Complete". The effect is the same: last good output gets entered first. The order of steps differs from the PDF. |
| p12-02 | Entry lists running op with remaining qty and a Create job work action | MISSING | `DowntimeEntryDoc.jsx` has no job work action; OCD:440 shows "Send for subcontracting" on the Operation Card | |
| p12-02 exc | Action disabled with reason when not allowed outside or no approved vendor | MISSING | OCD:440 shows it regardless of Process Master `execution` | |
| p12-03 | Supervisor compares repair time, due date, vendor lead time, cost | MISSING | none | |
| p12-04 | Vendor + qty ≤ remaining; order links to downtime entry and operation | PARTIAL | SCS:94-103 `room`, SCS:166-168 qty ≤ room; SCO links to OPC (`opc_id`) | No link to the downtime entry (no `downtime_event_id`). |
| p12-04 exc | Production manager approves; output awaiting QC must pass before it leaves | PARTIAL | `room` subtracts entered output (it stays with the plant); JWS:353-356 sends only available WIP | No approval step. |
| p12-05 | Issue challan, move WIP to vendor, reduce in-house qty by same amount | PARTIAL | JWS:346-408; OCS:1581 the card turns outside | It is not a reduction: the whole card becomes outside, so the in-house remainder is 0 whatever qty was ordered. |
| p12-05 exc | After repair only the in-house qty can resume | BUILT (by side effect) | Outside card has no console Start in UI (OCD:432 `liveCard`/consoled) | The server-side hole noted under p8 rule applies. |
| p12 states | Open > Under repair > Tested > Released > Closed | MISSING | DTE lifecycle running → ended (`manufacturing/README.md` table) | Status names do not match. |
| p12 remaining | Remaining = input − processed − sent outside | BUILT | SCS:94-103 | `room` uses planned (or given) less done in plant less live orders. |
| p12 ex | 2,670 input, 1,200 processed → ≤1,470 | BUILT | SCS:94-103 | |
| p12 cost | Charge vendor service to the job; downtime as cost-variance cause | PARTIAL | `JWS.chargesOf` :775 | No variance cause link. Cost is hidden for now. |
| p12 rule | Job work never closes the downtime; machine blocked until maintenance releases | PARTIAL | No coupling (downtime stays `running`); MSS:76-77 | "Stop downtime" is done by anyone with `jobcardgenerate_update` (`compat-downtime.controller.ts:25`); there is no maintenance role or test result. |

## Page 13: Material and yield reconciliation

| PDF ref | Requirement | Status | Evidence | Note |
|---|---|---|---|---|
| p13-01 | Issue board; press fault spoils 1,000; pause and log cause | PARTIAL | waste lines with reason `operation_card_row_waste` SCH:266-274; pause MSS:145 | The pause has no cause (only downtime has one). |
| p13-01 exc | Inspect repaired press; recalculate demand; approve extra sheets | PARTIAL | `askMaterial` OCS:1196-1224 (draft MR, over-allowance why), approved on MR | No recalculation of remaining need. |
| p13-02 | Balance floor: issued 3,805, return 50 after store inspection | BUILT | `returnLeftovers` / Return Components; reconciliation A `job-reconciliation.service.ts:24-41` | |
| p13-02 exc | consumed = accepted + waste incl. normal loss | PARTIAL | Step B (taken = good + waste) :43-69 | "Normal loss" vs abnormal is not separated: allowance only, via the `waste_over_allowance` reason. |
| p13-03 | Laminated receipt: 2,670 pass, 30 lost; service charge and loss against job | BUILT | SCR short + Loss Claim; `service_amount` | |
| p13-04 | Sheets × positions = blanks; reject 380; keep sheet/piece units separate | BUILT | `unit_in`/`unit_out` Sheets/Pcs SCH:83-84, 136; ups conversion OCS:1823 | |
| p13-05 | Final QC short → reopen remaining demand | PARTIAL | Outside this part's scope (final QC) | |
| p13 ledger | Board balance = issued − returned − used = 0 | BUILT | `job-reconciliation.service.ts:28-41` | |
| p13 pieces | Piece balance by step | BUILT | `job-reconciliation.service.ts:43-69` | |
| p13 other | Ink, film, glue in own units; leftovers reuse/quarantine/dispose | PARTIAL | floor materials per entry OCS:1718-1756; returns | No disposition of leftovers (reuse/quarantine/dispose). |
| p13 scrap | Weigh recoverable scrap, transfer to scrap store, record recovery once | BUILT | `scrap.service.ts:70-104` (estimate or weighed Kg into scrap yard, once per receipt) | |
| p13 loss rule | Spoilage in consumed board; never deduct twice | BUILT | Paper used once at receipt (`production-receipt.service.ts:254, 343` `used_by_job` = what the job holds); waste rows post no stock | |

## Pages 21-23: State lists (exact names)

| PDF ref | Record / PDF states | Status | Platform states (evidence) | Note |
|---|---|---|---|---|
| p21 Process order | Planned > Ready > Mode chosen > Running or Sent > QC pending > Complete | PARTIAL | OPC doc: open / work_in_progress / on_hold / completed / cancelled (README); derived Production status Released, Waiting for Input, Ready, In Progress, Paused, Execution Completed, Closed, Cancelled + QC status + Transfer status (`domain/process-statuses.ts:16-18`) | Three parallel status sets. There is no "Mode chosen", "Sent" or "QC pending" as process states, and none of the names match. |
| p21 PO exc | Per lot; can run while earlier lot awaits QC | PARTIAL | Per-batch IPQC + partial transfer (`partialTransfer` Process Master) | It CONFLICTS for outside steps: an SCO only once the step before is fully complete (SCS:146-148, owner 2026-12-02). |
| p21 Schedule slot | Proposed > Assigned > Started > Finished | PARTIAL | `planned_start/end`, `booked_by/at`, `operation_card_scheduled_times` (SCH:107-117, 185) | No slot status. Outward unbooks (OCS:1577), complete frees the rest (`freeAfter` machine-planning:650). An overlap check exists only within working-hour rows (machine-planning:179-187). |
| p21 Production entry | Draft > Posted > Reconciled; reverse only via linked compensating txn | PARTIAL | Entries are posted at once (no draft); `reversed_at` + `corrects_row_id` | Reversal marks the row instead of writing a compensating row. Floor stock is reversed through `ledger.reverse` (OCS:1827-1830). No Reconciled state. |
| p21 Downtime entry | Open > Under repair > Tested > Released > Closed | MISSING | running / ended / cancelled | |
| p21 Shift handover | Open > Submitted > Acknowledged; Disputed > Recount | MISSING | `handOver` timer swap MSS:120-140 | No document. |
| p21 footer | Pause stops execution; quality hold blocks movement; resume needs fresh readiness | PARTIAL | Pause ends the timer; holds block WTR (WTS:89); Resume does not re-run readiness (OCS:166 only for `open`) | |
| p22 Inspection | Pending > Sampling > Decided > Closed | PARTIAL | IPQC Request pending → inspected; PQC "decided"; cancel | Names differ. No Sampling or Closed. |
| p22 Rework order | Requested > Approved > Running > Reinspection > Closed; keep original lot link | PARTIAL | Rejection Note (draft → submitted) makes a corrective OPC (open → wip → completed), reinspected through a new IPQC on the original step; `corrects_id` keeps the link (SCH:93-96) | No approval state and no names match. |
| p22 Scrap | Reported > Verified > Approved > Segregated > Disposed | MISSING | Waste lines + scrap yard posting + Scrap Sale (posted) | There is no scrap document with these states. |
| p22 Outside work | Planned > Sent > Part returned > Returned > Reconciled > Closed | PARTIAL | SCO: Draft, Open, Partial Material Transferred, Material Transferred, Partially Received, Completed, Closed, Cancelled (SCS:23-26) | ERPNext names were kept on purpose (owner 2026-12-02 "their documents"). There is no Reconciled state. |
| p22 Outward challan | Draft > Issued > Part matched > Matched > Closed | PARTIAL | JWC: draft → sent → partly_received / received (README) | Names differ. No Closed. |
| p22 Change request | Draft > Assessed > Approved > Applied > Verified | MISSING | none | |
| p22 Correction | Requested > Reviewed > Approved > Reversed > Reposted > Verified; deny if downstream use | PARTIAL | `reverseLast` denies downstream use (OCS:1795-1824) | A one-step action with no workflow document or approval. |
| p22 footer | Track terminal states by quantity so a partial pass never releases a whole lot | BUILT | QC by quantity (PQS:107-176), WTR ≤ accepted (WTS:95) | |
| p23 Operation mode | Not selected > In-house or Subcontracting > Locked; change after lock only by approved change request; split by qty allowed | PARTIAL | `run_at` null / in_house / outward (SCH:82,136) | There is no Locked state and no change request. Split is sequential only. The values are named `in_house` / `outward`, not Subcontracting. |

## Page 25: Approvals for new controls

| PDF ref | Requirement | Status | Evidence | Note |
|---|---|---|---|---|
| p25 Mode at start | No approval when it matches the plan; supervisor approves a different choice | MISSING | OCS:1540-1584 | There is no notion of "different from plan" either. |
| p25 Unplanned job work | Supervisor selects vendor, qty, reason; production manager approves cost diff, due date, tools sent | MISSING | SCO draft → submit with the same right `jobcardgenerate_update` (`compat-subcontracting.controller.ts:16`) | No reason on the SCO; a note only. |
| p25 Job work from downtime | Supervisor uses Create job work on downtime; PM approves vendor & qty; maintenance alone releases machine | MISSING | see p12 | |
| p25 footer | Maker ≠ approver; overrides store role, reason, time, before/after | PARTIAL | `audit.record` keeps before/after and reason (e.g. DTS:212) | No maker-checker on these actions. |

## Pages 27-29: Screens

| PDF ref | Screen | Status | Evidence | Note |
|---|---|---|---|---|
| p27 Process console | Order, step, mode choice, machine, operator, shift, tool IDs, input lots; ask mode first; start/pause/resume; show missing resources | PARTIAL | OCD:339-440 console (Start/Pause/Resume/Complete, readiness "Waiting for"), `StartDialog.jsx`; mode asked only on SFJ | The mode is not asked first on the console itself. No input-lot pick. Tool shown and chosen (OCD:394). |
| p27 Output entry | Run ID, time, input, output, waste, hold, units, lot, loss reason; yield & outstanding WIP; prevent duplicates | PARTIAL | `EntryDialog.jsx`, OCS:1313-1530 | No run ID or lot (timers map runs to `row_id`). Duplicates: a 20 s same-user same-values heuristic (OCS:1320-1327) and MSS:174-178 "completed a moment ago", not an event ID. |
| p27 Inspection | Lot, plan revision, sample, measured values, defect, decision qtys; inspector and time; block outside limits | PARTIAL | `ProcessQcDialog.jsx`, `ProcessQcDoc.jsx`; PQS | No lot and no plan revision. Counts-only default (no measured values). A failure can be accepted with a note (PQS:152-154). |
| p27 Job work | Vendor, service, source, challan, input lot, tools, qtys, vehicle, e-way bill, expected date; match inward by line; show outside / received / rejected / held | PARTIAL | `JobWorkChallanDoc.jsx`, `SubcontractingOrderDoc.jsx`, `SubcontractingReceiptDoc.jsx`; JWS:718-767 `get` (outstanding per line) | No source and no e-way bill. |
| p27 Rework | Source inspection, defect, qty, route, responsible operator; child order; reinspect before transfer | PARTIAL | `RejectionNoteDoc.jsx`; `rejection-note.service.ts:90-165` (createForCheck, startRework → corrective card); `rework.service.ts:84-116` | No responsible-operator field. The corrective card is reinspected (BUILT). |
| p27 Downtime entry | Machine, op, stop time, fault code, last good output, ticket, repair, test result; calc downtime; Create job work; passed test before reuse | PARTIAL | `DowntimeEntryDoc.jsx`; DTS | Minutes calculated (BUILT). Ticket, repair, test and Create job work are MISSING. |
| p28 Shift handover | Run, users, lot counts, holds, tool & machine state; compare counts; ack or discrepancy | MISSING | MSS:120-140 | |
| p28 Change request | Affected records, old/new revision, cause, impact, approval; preview impact | MISSING | none | |
| p28 Scrap record | Lot, op, defect, qty, unit, recoverable weight, disposal route; no double deduction | PARTIAL | waste lines + `ScrapYard.jsx`, `scrap.service.ts` | No per-lot scrap record and no disposal route. No double deduction (BUILT). |
| p28 Correction | Original event, error reason, proposed change, approver; show related; reverse in dependency order | PARTIAL | OCS:1758-1847; UI on OCD entries | No approver. It refuses rather than reversing dependants in order. |
| p29 Operation start | Order, step, qty ready, planned mode, choice, reason if changed; Start disabled until mode; route to readiness or job work | PARTIAL | OWP:22-48 `RunAtDialog` | No planned mode shown, no reason, and Start is not gated (see p8-02). |
| p29 Subcontract at start | Vendor, service, rate, qty, materials & tools supplied, expected return; approved vendors with valid rate only; qty ≤ unstarted balance | PARTIAL | OWP:59-160 `OutwardDialog` (job workers, qty ≤ room, Required By, rate, what goes) | Rate is optional and there is no approved-rate list. Tools are added later on the SCO (`setGoesWith` SCS:200). |
| p29 Job work from downtime | Downtime ID, op, remaining qty, vendor, qty, approver; prefill remaining; reduce in-house in same txn | PARTIAL | Same `OutwardDialog` from OCD:440, prefilled with `room` | No downtime ID and no approver. The in-house reduction is all-or-nothing (card → outside). |
| p29 footer | The two option buttons are the only way into a run or a job work order | CONFLICTS | Start or a desk entry auto-sets In house (OCS:1518, MSS:105); SCO also from OCD:440 and SCO list | Owner 2026-12-03. |

## Pages 31-32: Database links

| PDF ref | Requirement | Status | Evidence | Note |
|---|---|---|---|---|
| p31 operation | `run.operation_id`; `production_event.run_id`; `client_event_id` unique per site | PARTIAL | `operation_card_timers` (run) → `row_id` (SCH:599-613); rows have no client event ID | Stock postings have `idempotency_key` (`stock/stock-ledger.service.ts:87, 221-226`), but production entries do not. |
| p31 production_event | `lot_edge` input_lot → output_lot via event; splits/merges; no cycles | MISSING | WIP has no lots; batch trace is from stock movements (`reports/batch-trace.service.ts`) | |
| p31 inspection | `decision.inspection_id` splits qty; `rework.source_decision_id` | PARTIAL | Buckets are columns on `process_quality_checks` (SCH:1176-1186); request sum check PQS:146-148; `rejection_notes.check_id` / `corrective_id` (SCH:1263-1265); `hold_of` | It is not a child decision table. The sum must equal the inspected qty only when an IPQC Request is decided (PQS:146); without a request it is ≤ (PQS:149-151). |
| p31 vendor_out_line | `vendor_in_match` links outward and inward lines with matched qty; loss separate with evidence | PARTIAL | `job_work_inwards.lines` jsonb by `lineNo` (SCH:717); loss via SCR `short_qty` + `loss_claims` | Matching is jsonb inside the inward, not a match table. |
| p32 operation | `planned_mode, exec_mode, mode_decided_by, mode_decided_at, mode_reason`; exec_mode required before run or challan | PARTIAL / MISSING | only `run_at` + `outside` | No decided_by, decided_at or reason. Not required before a run (auto-set). |
| p32 operation | `job_work_order.operation_id` + qty; several per op; in-house + outside = op qty | PARTIAL | `subcontracting_orders.opc_id`, qty (several allowed, SCS:82-92 `covered`) | No equality constraint. |
| p32 downtime_event | links machine, operation, run; `job_work_order.downtime_event_id` optional; closing needs maintenance release | PARTIAL | `downtime_entries.machine_id`, `opc_id` (SCH:511, 517) | No `run_id`, no `downtime_event_id` on SCO, no maintenance release. |

## Page 34: Production ledger movements

| PDF ref | Requirement | Status | Evidence | Note |
|---|---|---|---|---|
| p34 Print run 1 | Consume 1,000, record 1,000 spoiled, no good; floor balance 1,805 | PARTIAL | Entry good 0 waste 1,000 allowed (OCS:1402 `good + waste > 0`) | Paper is not consumed at the event (only at receipt). Floor balance comes from the job's WIP stock. |
| p34 Print run 2 | Add 1,000; 2,700 good + 55 waste; return 50 | BUILT | askMaterial + MR issue; Return Components | |
| p34 Printing QC | Release 2,700; transfer entitlement 2,700; second full transfer fails | BUILT | WTS:95 | |
| p34 Vendor run | Send 2,700; 2,650 accepted + 30 loss; 20 outside until last receipt | BUILT | JWS / SCS / reconciliation D | |
| p34 Die cutting | 2,670 × 4 = 10,680; 10,300 + 380; no extra board issue | BUILT | unit conversion `conversionOf` (OCS imports `domain/step-flow.ts`) | |
| p34 Pasting / packing | Glue by lot in weight; package IDs to FG lot | PARTIAL | floor material per entry by batch (OCS:1718-1756); `fg_packs` (SCH:1373) | |
| p34 Rework ex | 100 held → 90 recovered, 10 rejected; count 90 once | BUILT | PQS:182-206 hold decision (once: `holdDecidedOn` check, PQS:184) | |
| p34 Closure | Check input equivalents vs accepted/rejected/held/rework/WIP; common unit | PARTIAL | `job-reconciliation.service.ts` (read only), `closeCheck` | Per-step equivalents are in the step's own units, with no common-unit roll-up. |
| p34 footer | Commit stock and production together; keep original consumption; no double waste | PARTIAL | Each action runs in one DB transaction (`runAs`); paper consumption deferred to receipt | |

## Pages 35-36: Validation rules (scope rows)

| PDF ref | Check | Status | Evidence | Note |
|---|---|---|---|---|
| p35 Duplicate event | Same site + client event ID twice → same result; different payload with same ID rejected | PARTIAL | Stock: `idempotencyKey` (stock-ledger:221-226). Entries: 20 s heuristic (OCS:1320-1327), inwards likewise (JWS:497-501) | No client event ID. A retry after 20 s doubles the entry. |
| p35 Competing users | Lock rows in consistent order, recheck, commit valid | BUILT | `for update` on job then card (OCS:1316-1317, MSS:173-175), advisory locks on machine/operator (MSS:74, 98), SCO/JWC row locks | |
| p35 Partial failure | Roll back all writes; retry with same event ID | PARTIAL | `runAs` wraps each request in one transaction (BUILT rollback) | No event ID for the retry. |
| p35 Quality gate | Missing inspection or transfer > released → block, show allowable | BUILT / CONFLICTS | WTS:89-95; OCS:1435 held | `in_process_check_missing` / `_rejected` can be set to `warn` (README settings; owner 2026-11-21). |
| p35 Readiness | Input, tool, machine, first-off missing → allow setup, block full production | BUILT | OCS:165-208, first piece OCS:1386-1388 (setup waste allowed) | The tool-damage gap is under p49. |
| p35 Hold propagation | Held input with child lots, vendor stock or shipments → freeze, follow-up tasks | PARTIAL | lot-hold: held "wherever it is", never sent or worked again (`lot-hold.service.ts:39-42`) | No follow-up tasks for stock at vendors, no FG descendants, no shipment flag. |
| p36 Operation mode | Start without mode → block, show both | CONFLICTS | MSS:62-108; OCS:1534 | Owner 2026-12-03. |
| p36 Mode eligibility | Subcontracting without approved vendor, rate or permission → disable with reason | PARTIAL | UI-only execution check SFJ:76-80; vendor role check OCS:1563-1565 | No rate check, no reason shown, and the server ignores `execution`. |
| p36 Quantity split | In-house + outside ≠ op qty → block | PARTIAL | `room` upper bound SCS:94-103, 166-168 | No equality, and no concurrent split. |
| p36 Downtime job work | Qty > remaining or awaiting-QC included → block | BUILT | SCS:94-103 (entered output excluded), 166-168 | Reached from the card, not the downtime entry. |
| p36 Machine block | Start/resume on machine with open downtime → require maintenance release + fresh setup check | PARTIAL | MSS:76-77 blocks Start/Resume | There is no fresh setup check (first piece is not re-asked). Desk entries (OCS:1313) are not blocked by downtime. |

## Exceptions (pages 37-54) in scope

| PDF ref | Exception / test | Status | Evidence | Note |
|---|---|---|---|---|
| Ex01 p37 | Press spoils 1,000; request extra; reconcile 3,805 / 3,755 / 50 | PARTIAL | waste rows; `askMaterial` (draft MR, why); reconciliation A | Test "post 1,000 spoiled again with original scan ID → one loss event": no scan ID. The 20 s heuristic catches it only within 20 s and only for the same user. |
| Ex01 dec | Insufficient stock → keep paused, raise shortage, revise slot | PARTIAL | MR shortage via stock; no slot revision tied to it | |
| Ex02 p38 | Artwork V3 → V4 mid-run; change request; V3 lots isolated; start against V3 blocked | MISSING | no change request; `job-card.service.ts:384` (revoke check only) | Out of this part except the "start blocked" gate, which does not exist. |
| Ex04 p40 | Contamination: isolate batch, trace both jobs, issuing to a third job fails | BUILT / PARTIAL | `stock/lot-hold.service.ts` (Quality Hold, 0304), `reports/batch-trace.service.ts` | Issue blocked and trace present. WIP/FG descendants are not held automatically. |
| Ex05 p41 | Breakdown: downtime with outstanding inspection; maintenance ticket; repair/test; restart after release + setup inspection; 10:00–11:30 = 90 min | PARTIAL | DTS minutes (`analysis` DTS:307); MSS:76-77 | 90 min calc: BUILT. Restart does not re-issue stock: BUILT. Ticket, test result, maintenance release and fresh setup inspection: MISSING. |
| Ex06 p42 | Shift handover with counts; 290 vs 300 → discrepancy of 10, no silent adjust | MISSING | MSS:120-140 (operator swap; output split by minutes `domain/handover-split.ts`) | |
| Ex07 p43 | Partial vendor return; close after first receipt fails with 20 outstanding; first accepted available to next step | BUILT | SCS:341 close refused `out > 0`; accepted → step good → transferable | Tools are not reconciled at close (SCS:336-346). |
| Ex11 p47 | Defect after transfer: reopen QC case, traverse split/merge/rework, block descendants, flag shipment without reversing | MISSING / PARTIAL | PQS cancel refuses once the next step took output (PQS:248-277); FG pack hold (`fg-pack.service.ts`) | No reopen of a decided check after transfer, no WIP lot genealogy and no shipment flag. |
| Ex13 p49 | Die damaged: hold pieces since last check, mark die damaged, MRP no demand, die-cutting start stays blocked | MISSING | Tool status only active/inactive (`masters/tools.service.ts:131-139`); readiness = Process Approval step done (`operation-readiness.service.ts:43, 165-172`) | Marking the die inactive does not block the start. |
| Ex15 p51 | Partial transfer 900 of 1,000; 2nd transfer of 1 fails; next process only when mode chosen | BUILT / PARTIAL | WTS:83-112; `minTransfer` (Process Master) | Transfer gate: BUILT. "Only when its mode is chosen": not enforced. |
| Ex16 p52 | Incorrect entry 950 → 900: block use while reviewed, independent approval, reverse dependants in order, repeated reversal fails | PARTIAL | `correctLast` / `reverseLast` OCS:1758-1847 | Downstream use is blocked (BUILT). Missing: independent approver, a review state, and reversing dependants for you (it refuses). Calling reverse twice reverses the *next older* entry rather than failing: there is no target event ID (OCS:1782). |
| Ex17 p53 | Planned in-house → subcontract at start, PM approval, challan for 10,300, free pasting slot & glue reservation; in-house start then blocked; one JWO | PARTIAL / CONFLICTS | SFJ:76-80 (an 'internal' process never offers Outward); OCS:1557-1584; OCS:1577 unbook | No approval and no reason. Glue reservation not released. Server-side Start on an outside card is not refused (MSS:62-108). |
| Ex18 p54 | Breakdown sends balance (1,470) to job work from the downtime entry; resume for 1,470 blocked; downtime keeps full repair time | PARTIAL | OCD:440 → `OutwardDialog` prefilled with `room`; card turns outside | No action on the entry, no downtime ID on the SCO and no PM approval. The in-house balance is 0 (card outside) and downtime time is kept (BUILT). |

## Integration tests (p58-59) in scope

| PDF ref | Test | Status | Evidence | Note |
|---|---|---|---|---|
| T11 | Release job, mark die damaged → cutting blocked; printing kept | FAIL (MISSING) | see Ex13 | |
| T12 | Force stock failure while posting output; retry → exactly one set of rows | PARTIAL | `runAs` transaction rolls back; stock idempotency key | No production event ID, so a retry is a new request. Exactly-once holds only because the first attempt left nothing. |
| T13 | Hold 100, recover 90, reject 10; rescan decision → once | BUILT | PQS hold decision (`holdDecidedOn` refusal) | |
| T14 | Send 2,700, accept 2,650, approve 30 loss, last 20 into hold → vendor balance 0, only 2,650 released | BUILT | JWS inward (pending QC) / qc; SCR short | |
| T21 | Press Start with no mode → blocked, both offered | FAIL (CONFLICTS) | MSS:62-108, OCS:1534 | |
| T22 | Step with no approved vendor → Subcontracting disabled with reason | FAIL (PARTIAL) | SFJ:76-80, OWP:84 "No job workers yet" problem | It is blocked only when no job worker exists at all. There is no per-process approval and no reason on the option. |
| T23 | Split 1,000 in-house + 1,670 outside; then 1,700 outside rejected | FAIL (PARTIAL) | SCS:94-103: room = 2,670 − entered (in-house qty not reserved) | 1,700 would be accepted if the 1,000 in-house is not yet entered. |
| T24 | Downtime job work: 1,470 proposed, order carries downtime ID, machine stays blocked | PARTIAL | 1,470 proposed (room); downtime stays running | No downtime ID on the order. |
| T25 | After T24 release machine, resume in-house for 1,470 → blocked | PARTIAL | UI has no Start on an outside card | Not refused on the server (MSS:62-108). |

## Owner decisions in memory / code that the PDF contradicts

1. Owner 2026-12-03, mode asked once and auto In house on work (OCS:838-843, 1534-1550; MSS:105; SFJ:69-81), vs PDF p8/p29/p36 Start gated on an explicit choice.
2. Owner 2026-12-03, Process Master `execution` 'internal' never asks (SFJ:76-78), vs p8 "planned mode highlighted but user must confirm".
3. Owner 2026-12-02, SCO only once the step before is fully complete (SCS:146-148), vs p21 per-lot cycle and p51 partial transfer feeding the next mode choice.
4. Owner 2026-12-03, a breakdown is entered only after Complete; Pause refuses a downtime reason (DTS:169-173, MSS:152-153), vs p12/Ex05 downtime raised during the run.
5. Owner 2026-12-02 "Nothing automatic" (memory nothing-automatic.md), vs p12 "a maintenance ticket opens" on a downtime entry.
6. Owner 2026-11-21 Stop/Warn settings for the in-process gate, and PQS:152 accept-with-note, vs p9 QC rule (failed lot stays blocked, concession with approval).
7. Owner 2026-12-02 ERPNext status names for SCO/SCR (SCS:23-27), vs p22-23 "use these exact status names".
8. Owner 2026-11-17 no cost on manufacturing screens, vs p8-05 / p25 / Ex17 cost difference approvals.
9. Owner 2026-12-02 e-way bill later, vs p10 challan data and p27 job work screen.
10. Owner 2026-11-16 no purchase invoice, vs p10-05 settle charges (the service PO / billing match).
