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

`--only <text>` runs the scenarios whose id contains the text. Nothing here touches a real database: each scenario
starts from an empty, freshly seeded one (`POST <control>/reset`).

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

Files starting with `_` are shared steps, not scenarios.
