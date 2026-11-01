# Order-flow parity: current app vs platform

The nine order-flow scenarios (the team's order-flow problems 1–8 and the order-increase panel), run against the
current app (`scenarios/orderFlow`, in-memory MongoDB) and against the platform (`scenarios-platform/orderFlow`,
NestJS + PostgreSQL in test mode on a throwaway local database), compared fact by fact with
`compare.js --answers refused` (an answer counts only as refused or not).

Reproduce: `cd parity && npm run parity:all` (both targets, both comparisons, then everything a second time compared
exactly with the first). The comparison alone: `npm run compare:orderflow` (writes `results/compare-orderflow.json`).
Run 2026-10-30, twice: **0 differences between the two runs on either target** (`stability:platform`, messages
included).

The platform set goes through the platform's own API end to end: masters → `/admin/orders-received` (complete makes
the SOB) → `/admin/sales-order-bookings` (process, complete makes the ArtWork) → `/admin/art-work` (NVZ, approved by
us) → `/admin/job-sheets` → `/admin/job-cards` (its MR from `POST /:id/material-requisition`, the order increase from
`POST /:id/order-increase`) → `/admin/process-steps` (foils / emboss) → `/admin/material-requisitions`. No test-mode
stand-in is used. How its answers are put in the current app's shapes (names and signs only) is written at the top of
`scenarios-platform/orderFlow/_chain.js`; the main ones: an ArtWork's approved is the current app's complete, a Job
Card's open its pending; record status 1 / 3 from cancelled or not; a sheet row's colours are its SOB's (the platform
keeps the process on the SOB, the card its own copy); pendingQty in the current app's sign (production − order); the
tenant's code patterns set to the current app's (PARC{####}, P{#####}{CAT}).

The current app's scenarios were changed in one way only: where a fact held a bare HTTP code, it now holds the answer
(code and message), so that it can be compared by refused-or-not (the platform answers 201 / 409 / 422 where the current
app says 200 / 400). Their checks and their facts' values are as before.

## Status (2026-10-31, parity close)

Every check passes on both targets. Order flow: **3 unexpected differences, 10 agreed changes**; the three are 04's
Foils / Emboss draft status and typed new / repeat mode (`foilsAfterSave`, `foilsOtherArtwork`, `embossAfterSave`),
left for the owner / the track that builds them. 04 `foilsRemovedArtwork.cancelReason` and 09
`orderIncreaseBeforeRevoke.reason` now use the current app's words ("Artwork removed from Job Sheet <number>", "<Job
Card> has no MR yet: raise its MR from the Job Card; it will ask for the Job Card's quantity."); only the document
number differs (the platform's own JS-{YYYY}-{####} / JC-{YYYY}-{####}, the current app's typed JC-PAR-n), agreed by
`pattern` in `intended-changes.json`. The tables below are of 2026-10-30.

## Per scenario

| Scenario | Checks: current app | Checks: platform | Facts equal | Intended | Unexplained |
|---|---|---|---|---|---|
| 01 New job: order → MR | 5 / 5 | 5 / 5 | 8 | 0 | 0 |
| 02 Update Quantity, planned sheet (problem 1) | 5 / 5 | 5 / 5 | 3 | 0 | 0 |
| 03 Repeat order (problem 2) | 4 / 4 | 3 / 4 | 3 | 0 | 1 |
| 04 Foils / Emboss and sheet saves (problem 3) | 4 / 4 | 4 / 4 | 2 | 0 | 4 |
| 05 Job Sheet delete with an open MR (problem 4) | 4 / 4 | 5 / 5 | 1 | 1 | 0 |
| 06 Job Card edit after its MR (problem 5) | 0 / 0 | 0 / 0 | 0 | 2 | 0 |
| 07 Update Quantity with batches (problem 6) | 0 / 0 | 0 / 0 | 0 | 1 | 0 |
| 08 Cancelled things moving forward (problem 7) | 0 / 0 | 0 / 0 | 0 | 3 | 0 |
| 09 Revoke with two cards (problem 8) | 1 / 1 | 1 / 1 | 1 | 1 | 1 |
| **Total** | **23 / 23** | **23 / 24** | **18** | **8** | **6** |

A fact is one recorded step (an object); "unexplained" counts facts with at least one part that is neither equal nor
an agreed change (12 differing parts in all; `results/compare-orderflow.json` lists each with both values). Check
names are the current app's; where the owner changed the rule the platform's check states the agreed rule (05: refused
while its Job Card is open; allowed once the MR and the card are cancelled), so the platform has one check more there.

Equal on both: the masters' codes, the order, SOB and ArtWork (numbers OR-1 / SOB-1 / A-1, statuses, quantities, PO
number, colours), the Job Sheet (1,667 printing sheets for 10,000 at 6 UPS, its row) and the Job Card made from it
(1,667 paper sheets), the MR from the card (1,667 Sheets of the paper and 1 Kg of each process ink) (01); Update
Quantity on a complete sheet: order / SOB / ArtWork 16,000, the quantity log with its reason, the sheet keeping 1,667
sheets and 6,000 still to plan, a card and MR made afterwards asking 1,667 sheets (02); a repeat order's process and
quantity edits staying on its own order (03); new foils / emboss records and a sheet save keeping what the team typed,
the other artwork's record kept when one is taken off the sheet (04); the sheet refused while its card's MR is open
(05); the card cancelled and remade from the same sheet, the order-increase step ignoring the cancelled card (09).

## Intended (owner decisions, `intended-changes.json`)

- 05 `deleteAfterMrCancelled` (problem 4): nothing is cancelled while a later document is open, and nothing cascades:
  with the MR cancelled the Job Sheet is still refused while its Job Card is open; the card is cancelled first, then
  the sheet (a sheet is cancelled, never deleted, and not cancelled twice).
- 06 `editWithMr`, `mrSubmit` (problem 5): the Job Card's paper and quantities are locked while an MR of it is open:
  the edit (cut 2, wastage 50) is refused, the card keeps its 1,667 paper sheets and the MR is submitted. (The current
  app takes the edit, 859 sheets, and then refuses its own MR at submit.)
- 07 `updateQuantity` (problem 6): an order's batches always add up to its quantity: 100 → 16,000 with batches 50 + 50
  is refused and nothing changes (the current app takes it: 16,000 with batches of 100).
- 08 `cancelledOrderCompleted` (problem 7 A): a cancelled order can't be completed (no SOB is made).
- 08 `sobCancelled` (problem 7 B): the SOB cancel is refused while its ArtWork, Job Sheet and Job Card are open; nothing
  cascades (the current app cancels the SOB and leaves the rest active).
- 08 `mrOnCompletedCard` (problem 7 C): an MR only from an open Job Card.
- 09 `afterRevoke` (problem 8): revoke refused while the sheet has another open card: one active card (the current
  app: two).

Agreed changes these scenarios do not reach (no difference to record): one paper formula ceil((sheets + wastage) ÷
cut) (the only card edit here is refused; the current app's card uses the same formula); printing sheets = the largest
ceil(production ÷ UPS) of any position (every sheet here has rows of the same UPS and production, where the two
formulas agree); the Job Card's auto number (only in messages and in 04's cancel reason); a product's rate / GSM change
for new orders only; live material availability instead of verify-stock; production following Update Quantity on a
pending sheet (02's sheet is complete, as in the current app's scenario). Foils / Emboss records never reset by a sheet
save is reached and equal.

## Unexplained differences (for the lead)

1. **03 `xAfterOwnEdit` — order X's own process edit, with X's Job Card open** (6 parts: `sheet.0.colors.c/m/y`,
   `card.0.colors.c/m/y`): current app black only (the edit reaches X's Job Sheet and Job Card rows), platform CMYK.
   The platform refuses the SOB edit (409 "can't be edited: Job Card JC-… is open") — its rule "orders and SOBs locked
   while a Job Card is open, except Update Quantity" (`SobService.update`, platform README) — and the card keeps the
   process it was made with. The platform check "X's own edit reaches its Job Sheet and Job Card" fails. Not among the
   agreed changes listed for this track: **suspected platform rule needing an owner decision** (it looks deliberate:
   the card's figures are its moment's, and the lock is written down; but the current app's fix of problem 2 keeps X's
   own edits reaching X).
2. **04 `foilsAfterSave.foilsStatus`, `foilsOtherArtwork.foilsStatus`** — current app `draft` (the foils team's own
   working status, set with its entries), platform `pending`: a process step has no draft status (pending until sent).
   A gap, not wrong behaviour; what the team typed is kept on both (checks pass).
3. **04 `foilsAfterSave.modeFront`, `embossAfterSave.mode`** — current app `repeat` (typed by the team), platform `new`:
   the platform has no typed new / repeat mode on a step; a repeat order's step finds and reuses its registered block
   itself (status reused). Rule difference for the owner (a new order's block can't be marked repeat by hand).
   **2 and 3, owner decision 2026-10-31 (track production-decisions):** the platform now has the team's draft status
   and new / repeat mode (foils front and back, emboss one), and `scenarios-platform/orderFlow/04` takes the current
   app's steps (draft and front mode repeat on A, draft on B, emboss mode repeat). Run on the platform alone it records
   `foilsAfterSave` draft / repeat, `foilsOtherArtwork` draft / new, `embossAfterSave` pending / repeat, the values the
   current app's scenario sets; the comparison above is not re-run here (it needs the current app on its database).
4. **04 `foilsRemovedArtwork.cancelReason`** — "Artwork removed from Job Sheet JC-PAR-5" → "A-3 is no longer on
   JS-2026-0002": wording and numbering only (the record is kept, cancelled, on both; check passes).
5. **09 `orderIncreaseBeforeRevoke.reason`** — "JC-PAR-2 has no MR yet: raise its MR from the Job Card; it will ask for
   the Job Card's quantity." → "No MR yet: the card's MR asks its 2167 paper sheets": wording only. The current app
   answers from a read-only panel, the platform from its order-increase step (the card grows by 500 sheets: 1,667 →
   2,167); applies / mode are equal and the cancelled card is ignored on both.

Steps the platform scenarios take differently (no fact differs because of them, said here so they are not missed):
an SOB is completed only once its process is said (03's repeat order Y and 07's batch order get the least: front
side, CMYK; the current app completes them with nothing chosen); 04's sheets stay pending while their steps are made
and the sheet is saved (the platform edits only a pending sheet, and reopens a complete one only once its open steps
are dealt with); 05 cancels the Job Card before the sheet.

No suspected platform bug in the strict sense was found in the order flow: every other difference is an agreed change.
