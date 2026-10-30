# Inventory parity: current app vs platform

The six inventory scenarios, run against the current app (`scenarios/inventory`, in-memory MongoDB) and against the
platform (`scenarios-platform/inventory`, NestJS + PostgreSQL in test mode on a throwaway local database), compared
fact by fact with `compare.js --answers refused` (an answer counts only as refused or not: owner decision, the platform
answers 409 / 422 / 403 with its own messages where the current app says 400).

Reproduce: `cd parity && npm run parity:platform` (writes `results/old.json`, `results/platform.json`,
`results/compare-inventory.json`). Stability: `npm run stability:platform` runs both sets a second time and compares
each run with the first, exactly (messages included): **0 differences on either target** (run 2026-10-30, twice).

How the platform's answers are put in the current app's shapes is written at the top of
`scenarios-platform/inventory/_setup.js` (names and units only; a step the platform does not have is recorded as
`{ notOnPlatform: … }`). Three things are derived because the platform has no endpoint for them yet: free / reserved
stock per MR (test mode `GET /__test/allocation`, the platform's own reservation service), the RFQ "Waiting for RFQ"
rows (from the MR lines sent for RFQ) and the Job Card (test mode `POST /__test/job-card`, a stand-in document: the
platform has no ArtWork / Job Sheet / Job Card, so the job MR's lines are entered as the current app's "MR from Job
Card" makes them: 2,000 sheets + 1 Kg of each process ink).


## Status after the fixes (2026-10-30, after merging ArtWork, Job Sheet / Job Card)

**Later the same day, after the owner's decisions:** every check passes on both targets; 21 unexplained differences,
5 agreed. The review's number is kept on a re-send (version 2), deciding one held line, a second quote as a revision
and "waiting for send" worked out live are intended changes; an advance MR shows its free stock. What is left: features
not built (supplier quote link, quote numbers and landed totals, review flags and remarks, accepting a rejected line,
stock adjustment with approval, MR purpose category and HSN, the MR remark from a real Job Card) and status names.

Suspected platform bugs 1–6 are fixed on the platform, each with a test: a supplier that may not charge GST quotes at
0% (1); an approved MR is cancelled while nothing is issued to it and no RFQ / PO for it is open, its stock then going
to the next MR (2); a held line needs what it asks but has nothing to buy (3); a reason needs at least 5 characters
(4); the figures kept with a decision are those with the decision made, a held line's the need it was held on (5); a
draft PO refuses changes to what its quote fixed, payment terms, discount and rates (6). Also found here and fixed: a
cancelled, closed or rejected MR showed something still to buy.

After them: 23 unexplained differences, 4 agreed changes. The platform's failing checks are now only the two owner
decisions (04: a review sent back and sent again keeps its number as version 2; 05: a PO numbered at submit, the
platform numbering at send). What is left is owner decisions (D1 deciding one held line, the review's number on a
re-send, a second quote from the same supplier as a revision, RFQ / review statuses, "waiting for send" kept from the
approval or derived), features the platform has not built (supplier quote link, quote numbers and landed totals,
review flags and remarks, stock adjustment with approval, MR purpose category and HSN, an advance MR's free stock), and
naming.

## Per scenario

| Scenario | Checks: current app | Checks: platform | Facts equal | Intended | Unexplained |
|---|---|---|---|---|---|
| 01 Job Card MR review | 11 / 11 | 10 / 11 | 6 | 0 | 7 |
| 02 Advance-purchase MR | 6 / 6 | 6 / 6 | 2 | 0 | 4 |
| 03 RFQ and quotes | 8 / 8 | 7 / 8 | 5 | 0 | 6 |
| 04 Quotation review | 10 / 10 | 9 / 10 | 3 | 0 | 6 |
| 05 Purchase order | 8 / 8 | 7 / 8 | 2 | 3 | 4 |
| 06 Reservations | 9 / 9 | 8 / 9 | 4 | 0 | 2 |
| **Total** | **52 / 52** | **47 / 52** | **22** | **3** | **29** |

A fact is one recorded step (an object); "unexplained" counts facts with at least one part that is neither equal nor
an agreed change (150 differing parts in all; `results/compare-inventory.json` lists every one with both values).

Equal on both: stock before / after review, submit and its refusals, the four wrong review decisions, edit after
approval, the held line decided later (01); refusals at create, the Job Card MR taking the free stock after an advance
MR (02); RFQ refusals, the draft RFQ (4 Ream = 2,000 Sheets in RFQ, locked net 45 terms), quote on a draft, sending,
quotes in another unit or above the RFQ quantity refused (03); ink sent for PO, **every draft PO's money** (rates,
CGST / SGST / IGST, the local supplier's freight 500 shared as 125 by ordered value), the MR on order after Send for PO
(04); the draft PO on order on the MR, hold / resume on the draft blocking its sending (05); opening stock, the
approved MR's reservations and figures, refusal to scrap more than the free stock, the free 500 sheets scrapped, the
second MR finding nothing free (06).

Platform checks that fail: 01 "a held or rejected line has nothing to buy" (bug 3), 03 "an unregistered supplier
charges no GST" (bug 1), 04 "a CS sent again keeps its number and counts its version" (decision D2), 05 "a PO is
numbered when submitted" (intended: no PO approval, numbered when sent), 06 "a cancelled MR keeps nothing; the next MR
takes it" (bug 2; this check now names the MR that holds the stock, in both sets: before, it passed on the platform
with the stock still held by the cancelled MR).

## Intended (owner decisions, `intended-changes.json`)

- 05 `refusedIncomplete.submit`, `submitted.submit`, `submitted.po.status` (draft): no PO approval, so no submit step.
- 05 `submitted.po.po` (null): a draft PO has no number until it is sent ("Draft PO").
- 05 `cancelled.mrPaper` (in RFQ 0, to buy 2,000, to RFQ 2,000), `cancelled.review.actions`, `released.*`: a cancelled
  PO's need goes straight back to the MR; buying again offers the line's earlier quotes that still hold (2: both
  suppliers' quotes, the cancelled PO's supplier included; the current app's fallback after its award release listed 1
  option). No award to drop on the review.
- All refusals by refused-or-not (`--answers refused`).

The other owner-agreed changes are not reached by these six scenarios (no GRN / QC / return here): landed cost, open
posting periods, receipt date after the PO was sent, return closing, split supplier decisions, reservation order by
required-by date (both MRs here have none: approval order, equal). Charges shared by ordered value, PO hold as a flag
at any step and a held PO blocking only its sending are reached and **equal**.

## Suspected platform bugs (for the lead; platform code not changed)

1. **Unregistered supplier charged GST** — 03 `quotes.small`: current app gstPercent 0, GST 0, total 7,600; platform
   12 %, GST 912, total 8,512. `RfqService.recordQuote` prices the GST % given; the current app's `supplierTax.js`
   charges no GST for unregistered (and overseas) suppliers. Reaches the PO money when such a quote is awarded.
2. **An approved MR can't be cancelled** — 06 `cancelledA`: current app cancels MR-2026-0001 and its 2,000 sheets go
   to MR-2026-0002 (B reserved 2,000, need 0); platform answers 409 "Can't cancel MR-2026-0001: it is approved" (MR
   lifecycle: cancel from draft / rejected only; `close` from approved exists but has no endpoint), so the stock stays
   reserved for the dropped job (B reserved 0, need 2,000).
3. **A held MR line shows something to buy** — 01 `planAfterReview.2.toBuy`, `sentForRfq.plan.2.toBuy` (Magenta on
   hold): current app 0, platform 1. `stillToIssue` counts a held line's asked quantity, so its "to RFQ" figure is 1
   while Send for RFQ (rightly) never sends it.
4. **Reasons of 1–4 characters accepted** — 03 `removed.short` (quote removed with reason "no"), 04
   `inkSentBack.refused.sendBackWithoutRemark` (review sent back with remark "no"), 05 `cancelled.short` (PO cancelled
   with reason "no"): current app refuses (at least 5 characters), platform accepts (lifecycle `requiresReason` and
   `removeQuote` check only non-empty; the PO hold does check 5). The next, proper call is then refused (already done).
5. **Figures frozen at review are not the decision's** — 01 `reviewed.decisions` / `afterMoreStock.decisions`: paper
   approved for 1,800 of 2,000 with 500 available, frozen "to RFQ" current app 1,300 (for the approved 1,800), platform
   1,500 (for the 2,000 asked: figures taken before the decision); rejected Black current app 0, platform 1; held
   Magenta current app frozen {0, 1}, platform null (nothing frozen until decided; also 02 `allHeld`).
6. **PO edit silently ignores terms and rate** — 04 `refusedPoEdits`: current app refuses a change of payment terms
   or rate on a draft PO from a review; platform answers 200 and changes nothing (the PO stays right: check passes,
   but the buyer is told it was saved).

## Rule differences needing an owner decision

- D1 — 02 `allHeld.decideOnlyOne`: on an MR still in review with every line held, deciding one line is refused by the
  current app ("Decide every item"), accepted by the platform (a held line may stay held); the MR becomes approved
  with Cyan still held (02 `decidedLater.history` gains `hold_released`).
- D2 — 04 `inkSentBack.again`, `inkSelected.cs`: a review sent back and sent again keeps its number with version 2 in
  the current app (CS-2026-0002 v2); the platform closes it and opens a new review (CS-2026-0003; counted here as
  version 2).
- D3 — 03 `rfqAfterQuotes.duplicate`, `correction`, `supplierLink.quote`: a second quote from the same supplier is
  refused by the current app (corrections are edits, revision stays 0; the supplier revises through its link,
  revision 1); the platform keeps every quote as a revision (revisions 1, 2, 3 here, counted from 0).
- D4 — 03 / 04 RFQ and review steps: current app RFQ `partially_received` / `all_received`, review `selected` and RFQ
  `closed` at selection; platform RFQ `sent` until sent for review, review `pending` and RFQ `sent_for_review` until
  Send for PO (selection is not a step of its own).

## Not built on the platform yet (gaps, not wrong behaviour)

- MR from Job Card (01 `draft.remarks`); Job Card itself (stand-in in test mode).
- Accepting a rejected MR line (01 `rejectionAccepted`: no step, so `rejectedOpen` stays 1, no rejection log).
- Supplier quotation link (03 `supplierLink.page`, `via`).
- Quote numbers (QT-…), landed totals on quotes and the review, the review's per-supplier complete / lowest flags and
  its actions summary (03 / 04 `*.quote`, `*.landed`, `cs.suppliers.*`, `inReview.reviewer`).
- Remarks on Send for Quotation Review and the selection reason (`cs.history.*.remark`).
- Stock adjustment document with approval (06 `adjustmentStatus`: current app `approved` on a refused posting; the
  platform posts a material document directly: scrap / count difference).
- MR purpose category and HSN on the MR line (02 `created.purpose`, `lines.*.hsn`); an advance MR shows 0 available
  where the current app shows the free 800 (02 `plan.0.available`, `atReview.available`; need and to RFQ are equal).
- Endpoints the scenarios had to derive: free stock per item with its MRs, the RFQ worklist.

## Naming only (a compatibility layer maps these)

MR origin `advance` vs `advance_purchase`; PO status `sent` vs `sent_to_vendor` (05 `sent`, `held`, `resumed`); review
`pending` vs `pending_review`, `sent_back` vs `returned`; the review comment (01 `reviewComment`: the platform keeps the
decisions' reasons, "one run less this month; black ink is at the press", not a summary sentence).
