# Inventory parity: current app vs platform

The nine inventory scenarios (buying 01–06, receiving 07–09), run against the current app (`scenarios/inventory`,
in-memory MongoDB) and against the platform (`scenarios-platform/inventory`, NestJS + PostgreSQL in test mode on a
throwaway local database), compared fact by fact with `compare.js --answers refused` (an answer counts only as refused
or not: owner decision, the platform answers 409 / 422 / 403 with its own messages where the current app says 400).

Reproduce: `cd parity && npm run parity:all` — the current app (inventory and order flow) → `results/old.json`, the
platform → `results/platform.json`, both comparisons (`results/compare-inventory.json`, `results/compare-orderflow.json`),
then both targets a second time (`old-2`, `platform-2`), each compared exactly with its first run (messages included).
Run 2026-10-30, twice: **0 differences between the runs on either target**. `npm run parity:platform` is the first half,
`npm run compare:platform` the inventory comparison alone. `PARITY_OLD_PORT` / `PARITY_PLATFORM_PORT` move the two
servers off 4204 / 4300 when another copy of the kit runs.

How the platform's answers are put in the current app's shapes is written at the top of
`scenarios-platform/inventory/_setup.js` (buying) and `scenarios-platform/inventory/_receiving.js` (receiving): names and
units only; a step the platform does not have is recorded as `{ notOnPlatform: … }`. Derived because the platform has no
endpoint for them yet: free / reserved stock per MR (test mode `GET /__test/allocation`, the platform's own reservation
service) and the RFQ "Waiting for RFQ" rows. Since 2026-10-31 the buying scenarios make their job MR from a real Job
Card, as the current set does (order → SOB → ArtWork → Job Sheet → Job Card → `POST /admin/job-cards/:id/material-requisition`);
test mode's Job Card stand-in (`POST /__test/job-card`) is no longer used.

## Status (2026-10-31, parity close)

Every check passes on both targets. Inventory: **0 unexpected differences, 29 agreed changes** (`npm run
parity:platform`; the platform's second run equal to its first).
Closed on the platform: 01 `draft.remarks` (the MR from the Job Card has the current app's "Auto-generated from Job Card
(Paper: Art Card, Colors: 4)"), `reviewComment` (the current app's note: "Approved for less: … On hold: … Rejected: …",
the reason of the review's change document), `rejectionAccepted` (the platform's accept-rejection step, its history
entry and the line's rejection trail); 03 / 04 the review history's remarks (the buyer's on Send for Quotation Review,
sent back, sent again, the reviewer's with the choice) and the reviewer's actions / canSelect. Agreed by the owner on
2026-10-31 (`intended-changes.json`): the status names (MR origin advance, RFQ sent / sent_for_review, review pending /
sent_back, PO sent: the compatibility layer, to be built, shows the current app's words) and when an RFQ closes (at
Send for PO; the review stays pending until then, "selected" a derived flag).

## Status (2026-10-30, after the receiving scenarios)

Every check passes on both targets (67 / 67 on the platform, 66 / 66 on the current app). 42 facts equal, 16 agreed
changes, 18 unexplained (50 differing parts). The receiving flow (07–09) differs only where the owner decided it should,
and in one place where the **current app** is wrong (08, re-order cover). Unexplained in 01–06: features the platform has
not built (quote and review remarks, the review's actions summary, accepting a rejected line, stock adjustment documents,
MR purpose category and HSN, the MR remark from a real Job Card) and status names; no new platform bug.

Two fixes in `compare.js` changed the counts of 01–06 against the earlier report (21 unexplained, 5 agreed): an object
whose keys came in another order counted as an "agreed change" with no note (now equal), and an intended change naming
a path into an answer (`decideOnlyOne.refused`, `duplicate.refused`) never matched, because the path was read on the
fact before it was put as refused-or-not (now read on the compared fact: 02 `allHeld` and 03's duplicate quote are
agreed, as recorded). The platform has also gained quote numbers and landed totals since that report.

## Per scenario

| Scenario | Checks: current app | Checks: platform | Facts equal | Intended | Unexplained |
|---|---|---|---|---|---|
| 01 Job Card MR review | 11 / 11 | 11 / 11 | 10 | 0 | 3 |
| 02 Advance-purchase MR | 6 / 6 | 6 / 6 | 3 | 2 | 1 |
| 03 RFQ and quotes | 8 / 8 | 8 / 8 | 6 | 2 | 3 |
| 04 Quotation review | 10 / 10 | 10 / 10 | 5 | 0 | 4 |
| 05 Purchase order | 8 / 8 | 9 / 9 | 2 | 4 | 3 |
| 06 Reservations | 9 / 9 | 9 / 9 | 4 | 0 | 2 |
| 07 GRN → QC → review | 9 / 9 | 9 / 9 | 6 | 4 | 0 |
| 08 Returns: replacement, debit note | 5 / 5 | 5 / 5 | 5 | 1 | 2 |
| 09 Return settled half and half | 0 / 0 | 0 / 0 | 1 | 3 | 0 |
| **Total** | **66 / 66** | **67 / 67** | **42** | **16** | **18** |

A fact is one recorded step (an object); "unexplained" counts facts with at least one part that is neither equal nor
an agreed change; `results/compare-inventory.json` lists every differing part with both values.

## The receiving scenarios (07–09)

Both sets buy the job MR's paper (2,000 Sheets) through the review from the local supplier: 4 Ream at 2,000 a Ream,
12% GST, 400 freight on the quotation, PO completed and sent. Quantities are given in the PO's unit (Ream) as the
current app's GRN / QC / return screens take them; the platform takes stock units (Sheets) and the platform set
converts (`_receiving.js`). After each step each records the paper's stock (usable, quarantine, in QC, value), the PO
line (received, closed short, pending, status) and, where it moves, the job MR's paper (available, reserved, need, on
order, to buy).

- **07 GRN → QC → review**: a receipt dated before the PO was sent; 3 Ream counted against a challan of 3.5 (refused
  without a variance reason, saved with transit shortage); a second GRN of 1.5 Ream refused (only 1 Ream open while the
  first is not checked); sent to QC; QC 2 Ream accepted, 1 rejected (a purchase return, draft: 2,000 + 240 GST); the
  manager's review (more than rejected refused; keep 0.2, retest 0.4, scrap 0.2 Ream); the retest (0.2 passed, 0.2
  failed); the last Ream in two deliveries of one supplier batch, both in QC together; the PO put on hold (a new receipt
  refused, the goods in hand checked), resumed. Equal on both: every refusal, the variance on the GRN, the stock after the
  QC (1,000 usable + 500 in quarantine, **6,300 = 1,500 × 4.2, landed cost** with the freight share), the return's money
  and parts after review and retest, kept goods usable and received, scrapped goods written off and closed short on the
  PO (the MR needs them again: to buy 100), the PO at the end (3.4 Ream received, 0.2 closed short, 0.4 waiting for the
  return).
- **08 Returns**: delivery 1 (2 Ream, 0.4 rejected → return 1, sent, the supplier will replace); delivery 2 (1.6 Ream,
  0.4 rejected → return 2) fills the order first, so nothing of it replaces return 1 (**replacement counts last**, equal);
  return 2 settled by debit note (800 + 96 GST, the PO line closed short 0.4 Ream, a re-order MR for the same job,
  submitted, the original MR untouched; equal); delivery 3 (0.8 Ream): 0.4 completes the order, 0.4 replaces return 1
  (equal); the goods of both returns go back; the debit note is settled; return 2 closes (equal).
- **09 Split decision**: 4 Ream received, 1 rejected, sent; the supplier settles 0.6 Ream by replacement and 0.4 Ream
  by debit note; the goods go back, the 0.6 Ream replacement comes, the debit note is settled.

## Intended (owner decisions, `intended-changes.json`)

Buying (01–06):
- 02 `allHeld.decideOnlyOne`, `decidedLater.history`: an MR's held lines are decided one by one (per-line review).
- 03 `rfqAfterQuotes.duplicate`, `correction` / `supplierLink` `quote.revision`: a second quote from the same supplier
  is its revision, the first being revision 1.
- 05 `refusedIncomplete.submit`, `submitted.submit` / `po.po` / `po.status`: no PO approval (no submit step; a draft PO
  has no number until it is sent).
- 05 `cancelled.*`, `released.*`: a cancelled PO's need goes straight back to the MR; buying again offers the line's
  earlier quotes that still hold (both suppliers'). No award to drop on the review.
- 06 `cancelledA.paperB.waitingForSend`: what waits for Send for RFQ is worked out live from the MR's figures.
- All refusals by refused-or-not (`--answers refused`).

Receiving (07–09):
- 07 `receiptBeforePoSent`: a receipt is not dated before the PO was sent (the current app accepts it: up to 7 days
  before the PO was raised). The open stock period is not reached (every date here is in the open period).
- 07 `sentToQc.stock.inQc / value`, `sameBatchInQc.stock.inQc / value`: deliveries of one supplier batch may share QC:
  a delivery sent to QC is quality-inspection stock at once (one lot per supplier batch: MILL-B2's two deliveries
  together), valued at landed cost; the current app puts nothing in stock before the QC. (Recorded under this decision
  because quality-inspection stock is how the platform lets deliveries share QC; the lead may want it confirmed as its
  own decision.)
- 07 `heldPo.po.received / pending`: a held PO blocks only new receipts: the goods already in QC are checked and
  received at once (3 Ream received); the current app records the QC but posts it only once the PO is resumed. The new
  receipt is refused on both.
- 08 `replacementDelivered.return1.status`: a return closes only when its goods are back with the supplier, its debit
  note settled and its replacements in: replaced but not yet sent back, return 1 stays `replacement_pending` (the
  current app closes it, `replacement_received`, when the replacement arrives). Once its goods go back both show it
  closed.
- 09 `split`, `replaced`, `settled`: the supplier's decision may be split per line, by quantity: replacement 0.6 Ream
  and debit note 0.4 Ream on one return (decision `mixed`; a debit note of 800 + 96; the PO line closed short 0.4 Ream;
  a re-order MR of 0.4 Ream = 200 Sheets for the job); the replacement in and the goods back, it waits for its debit
  note, then closes. The current app refuses a split ("type is required": one decision for the whole return).

Stock at landed cost (the PO charges' share, GST that can't be claimed back) is reached in 07 and **equal**: the current
app values at landed cost too (its #57); the non-creditable GST part is not reached (the supplier is registered).

## Unexplained differences

Receiving:
- **08 `debitNote.mrPaper.need / toBuy`, `settled.mrPaper.need / toBuy` — a bug in the current app, not the platform.**
  After the debit note, current app need 599.6 and to buy 199.6 Sheets (199.6 / 199.6 at the end), platform 400 / 0
  (0 / 0). The re-order MR buys the 0.4 Ream (200 Sheets) again; the original MR should stop asking for them. The current
  app's re-order MR line is in Ream without its conversion factor (`purchaseReturnFlow.service.js` `createUrgentRequisition`:
  `unit: item.unit, quantity: qty`), and `reorderCover.js` takes `quantity × conversionFactor (1)` = 0.4 Sheets as covered,
  so the original MR asks for 199.6 Sheets the re-order MR already buys (bought twice). The platform's re-order line is in
  Sheets and covers 200.

Buying (01–06), all known from the earlier report (features not built, status names):
- 01 `draft.remarks` (the MR's remark from the Job Card: the stand-in card has none), `reviewComment` (the platform keeps
  the decisions' reasons, not a summary sentence), `rejectionAccepted` (no "accept the rejection" step).
- 02 `created`: MR origin `advance` vs `advance_purchase`; no purpose category; no HSN on the MR line.
- 03 `rfqAfterQuotes`, `removed`, `sentForReview`: RFQ statuses (`partially_received` / `all_received` vs `sent`, then
  `sent_for_review`), review `pending` vs `pending_review`, no remark on Send for Quotation Review.
- 04 `inReview`, `inkSentBack`, `inkSelected`, `paperSplit`: review statuses (`pending` vs `pending_review` / `selected`,
  `sent_back` vs `returned`, the RFQ `sent_for_review` vs `closed` at selection), no review remarks, no actions summary.
- 05 `sent`, `held`, `resumed`: PO status `sent` vs `sent_to_vendor` (the receiving set maps this name; the buying set
  leaves it as it was).
- 06 `refusedBeyondFree`, `cancelledA.oneMoreSheet`: no stock adjustment document (`adjustmentStatus` null: the platform
  posts a scrap / count difference directly); the refusals themselves are equal.

## Suspected platform bugs

None new. Bugs 1–6 of the earlier report (GST from an unregistered supplier, an approved MR that couldn't be cancelled,
a held line with something to buy, reasons of 1–4 characters, frozen figures not the decision's, PO edits silently
ignored) are fixed on the platform and stay fixed here (their facts are equal or agreed).

Rule differences the receiving scenarios stepped around (no fact differs because of them): the current app accepts the
supplier's decision on a return that was never sent (it marks it sent), the platform refuses it ("send it first"); the
current app checks the QC of a held PO without posting it, so it needs a separate post after the PO is resumed.

**2026-10-30, after the stock features and the current app's re-order fix (d9bcc4d0):** every check passes on both
targets; inventory 14 unexplained, 17 agreed (stock adjustments go through their document on both: create, submit,
approve, post; the re-order MR after a debit note now covers its Sheets on both); order flow 5 unexplained (wording,
foils "draft" and the typed new/repeat mode), 8 agreed.
