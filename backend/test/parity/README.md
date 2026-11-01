# Parity tests

The proof that the new platform does what the current app does. The same business scenarios run against both
backends through their APIs (as the screens call them), and the results are compared.

## Run

```bash
cd parity
node run.js --target old            # the current app, started on an in-memory database (main:backend/scripts/e2e-server.js)
node run.js --name new --base http://localhost:4300/admin --control http://localhost:4301   # the new platform, test mode
node compare.js results/old.json results/new.json
```

### The platform (inventory and order flow)

```bash
cd parity
npm run parity:all           # everything: the two below, one after the other
npm run parity:platform      # current app (all) → results/old.json; platform → results/platform.json; both comparisons
npm run stability:platform   # both again (old-2, platform-2), each compared exactly with its first run
npm run compare:platform     # inventory only → results/compare-inventory.json (findings: results/compare-inventory.md)
npm run compare:orderflow    # order flow only → results/compare-orderflow.json (findings: results/compare-orderflow.md)
```

`PARITY_OLD_PORT` / `PARITY_PLATFORM_PORT` (or `--port`) start the two servers off 4204 / 4300, for a second copy of
the kit running at the same time.

`node run.js --target platform --set platform` builds the platform (`tsc`, into the git-ignored `backend/dist`; add
`--no-build` to start the last build), creates the app's role if missing and a throwaway database
`parity_<pid>_<time>_test` on the **local** PostgreSQL (`TEST_ADMIN_DATABASE_URL`, default
`postgres://localhost:5432/postgres`), applies the migrations, starts it in test mode (`TEST_MODE=true`,
`OUTBOX_POLL=false`: no business events run, nothing is sent; a fresh JWT secret; no `.env` is read), runs the set,
stops it and drops the database (`lib/platform.js`). `--set platform` picks `scenarios-platform/`: the same business
steps, check names and fact keys through the platform's own API; how its answers are put in the current app's shapes
is at the top of `scenarios-platform/inventory/_setup.js`. `--name <name>` names the result file.

The comparisons use `--answers refused` (an answer `{ status, message }` counts only as refused or not: the platform
answers with its own messages and 201 / 409 / 422 / 403 codes, owner decision; a fact holding an answer and other values
keeps the other values). Objects are compared whatever the order of their keys. Intended changes may name a part of a
fact (`"path"`, `*` for any key or position; read on the fact as compared, so a path may end in an answer's
`refused`); every other differing part is printed as `path: old → new`.

Test mode extra the platform scenarios use (test mode only): `GET /__test/allocation?itemId=&plantId=` (the reservation
service's figures: the platform has no free-stock endpoint yet). Both sets make their Job Cards through the order flow
(the test mode's Job Card stand-in, `POST /__test/job-card`, is no longer used by them).

`--only <text>` runs the scenarios whose id (`folder/file`) contains the text. Nothing here touches a real database:
each scenario starts from an empty, freshly seeded one (`POST <control>/reset`), and its facts do not depend on which
scenarios ran before it.

Scenarios call the API as two signed-in users (`t.api`, `t.approver`: approvals the requester may not give) and, for a
supplier's quotation link, the public site without sign-in (`t.site`: the base URL without `/admin`).

## What a scenario records

- **checks**: business rules that must hold on every backend (a failed check fails the run). Problems already fixed
  in the current app are checks (order flow 1–4, the order-increase panel).
- **facts**: what happened, as plain values (numbers, statuses, messages; no ids or dates). `compare.js` requires the
  same facts on both backends. Problems still open (order flow 5–8) are recorded as facts of today's behaviour. An
  answer is recorded as `{ status, message }` (never a bare HTTP code), so it can be compared by refused-or-not.

When the new platform fixes an open problem on purpose, add it to `intended-changes.json`:

```json
[{ "scenario": "orderFlow/09-revoke-two-cards", "fact": "afterRevoke", "problem": "8",
   "note": "revoke refused while a newer Job Card exists", "expected": { "revoke": { "refused": true }, "activeCardsOnSheet": 1 } }]
```

A difference passes only when it is listed there and the new value is the agreed one; anything else is a bug. A text
holding a number the platform gives itself (its own Job Sheet / Job Card numbering, owner decision) is agreed by
`"pattern"` (a regular expression, anchored) instead of `"expected"`:

```json
[{ "scenario": "orderFlow/04-foils-emboss", "fact": "foilsRemovedArtwork", "path": "cancelReason",
   "note": "the current app's words, the platform's own Job Sheet number", "pattern": "^Artwork removed from Job Sheet JS-\\d{4}-\\d{4}$" }]
```

## The control endpoints a backend must offer in test mode

- `GET /session` → `{ token, approver: { token } }` (a signed-in Super Admin and a second one)
- `POST /reset` → empties the database, seeds again, answers like `/session`

## Scenarios

| Folder | Covers |
|---|---|
| `scenarios/orderFlow` | Order → SOB → ArtWork → Job Sheet → Job Card → MR; Update Quantity; repeat orders; Foils / Emboss; Job Sheet delete; open problems 5–8 |
| `scenarios/inventory` | Buying, on masters made through the API (suppliers in our state, another state, unregistered; paper in Sheets bought by the Ream; stock by adjustment): |
| `inventory/01` | Job Card MR: submit (read-only), review per line (approve / approve less / hold / reject, refusals), figures frozen at review vs live, Send for RFQ per line, held line decided later, rejection accepted |
| `inventory/02` | Advance-purchase MR: purpose required, buys its full quantity with stock on hand, reserves nothing; all held → decided later |
| `inventory/03` | RFQ: Ream counted as Sheets on the MR, locked payment terms, quotations (CGST + SGST / IGST / no GST), correction, supplier's revision through its link, removal, send for review |
| `inventory/04` | Quotation review: send back → version 2 → one supplier; split by quantity; draft POs (no number, quotation rates, locked terms, freight share); PO money = quotation money |
| `inventory/05` | PO: required fields, number on submit, sent (manual), hold / resume (draft and sent), cancel, award released back to the MR; MR on order / to RFQ after each |
| `inventory/06` | Reservations: Job Card MR keeps its stock, adjusting away more than free refused, cancel hands the stock to the next MR |
| `inventory/07` | GRN against the sent PO: receipt dated before the PO was sent, challan variance and its reason, never more than open (GRNs not yet checked count), QC accept / reject, the manager's review (keep / retest / scrap), the retest, two deliveries of one supplier batch in QC together, a held PO (no new receipt; goods in hand checked); stock (Sheets) and PO line (Ream) after each step |
| `inventory/08` | Returns: replacement counted last, debit note (PO closed short, debit note at receipt values, re-order MR for the job), goods back, debit note settled, when each return closes |
| `inventory/09` | One return settled part by replacement, part by debit note (split by quantity) |

`scenarios-platform/inventory/01–09` and `scenarios-platform/orderFlow/01–09` are the same scenarios on the platform's
API (both sets through real orders, SOBs, ArtWorks, Job Sheets and Job Cards, the order-flow set its process steps too;
no stand-in).
Receiving steps: `scenarios/inventory/_receiving.js` and `scenarios-platform/inventory/_receiving.js`; how the platform's
answers are put in the current app's shapes is at the top of each platform `_setup.js` / `_receiving.js` / `_chain.js`.

Files starting with `_` are shared steps, not scenarios.
