# Parity tests

The proof that the new platform does what the current app does. The same business scenarios run against both
backends through their APIs (as the screens call them), and the results are compared.

## Run

```bash
cd parity
node run.js --target old            # the current app, started on an in-memory database (backend/scripts/e2e-server.js)
node run.js --name new --base http://localhost:4300/admin --control http://localhost:4301   # the new platform, test mode
node compare.js results/old.json results/new.json
```

`--only <text>` runs the scenarios whose id (`folder/file`) contains the text. Nothing here touches a real database:
each scenario starts from an empty, freshly seeded one (`POST <control>/reset`), and its facts do not depend on which
scenarios ran before it.

Scenarios call the API as two signed-in users (`t.api`, `t.approver`: approvals the requester may not give) and, for a
supplier's quotation link, the public site without sign-in (`t.site`: the base URL without `/admin`).

## What a scenario records

- **checks**: business rules that must hold on every backend (a failed check fails the run). Problems already fixed
  in the current app are checks (order flow 1–4, the order-increase panel).
- **facts**: what happened, as plain values (numbers, statuses, messages; no ids or dates). `compare.js` requires the
  same facts on both backends. Problems still open (order flow 5–8) are recorded as facts of today's behaviour.

When the new platform fixes an open problem on purpose, add it to `intended-changes.json`:

```json
[{ "scenario": "orderFlow/09-revoke-two-cards", "fact": "afterRevoke", "problem": "8",
   "note": "revoke refused while a newer Job Card exists", "expected": { "revoke": 400, "activeCardsOnSheet": 1 } }]
```

A difference passes only when it is listed there and the new value is the agreed one; anything else is a bug.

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

Files starting with `_` are shared steps, not scenarios.
