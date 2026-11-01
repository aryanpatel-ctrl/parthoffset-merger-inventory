# ParthOffset ERP: the platform

| Folder | What it is |
|---|---|
| `backend/` | The platform: NestJS + Drizzle + PostgreSQL, TypeScript. Its rules, modules and status: [backend/README.md](backend/README.md) |
| `frontend/` | The React screens (Vite + Chakra UI). They talk to the backend through its compatibility layer, `/compat/admin` |

The current app (Express + MongoDB) is not in this folder: it is the `main` branch of this repository. Comments that
name `main:backend/…` mean a file of that app (`git show main:backend/…`).

## Run it on this computer

PostgreSQL 14 or later running locally. Then:

```bash
cd backend && npm install && npm run demo        # the platform in test mode on a throwaway database, :4204
cd frontend && npm install && npm run demo       # the screens on :3204, signed in from the demo's control server
```

`npm run demo` never uses a real database: the backend's test mode refuses a database whose name does not end in
`_test`, and drops its own when it stops.

## Checks

| Command | Where | What it proves |
|---|---|---|
| `npm test` | `backend/` | every rule of the platform, on a throwaway database per run |
| `npm run test:data-move` | `backend/` | the current app's data moved into PostgreSQL and reconciled record by record |
| `npm run parity` | `backend/` | the same business steps on the current app and on the platform give the same answers |
| `npm run test:perf` | `backend/` | factory-sized data: the main pages timed ([backend/docs/performance.md](backend/docs/performance.md)) |
| `npx playwright test` | `frontend/` | the screens in a real browser against the platform (it starts both servers itself) |

The data move test, parity and one GST test run the current app beside the platform: they need its code (the `main`
branch's `backend/` with its `node_modules`), found at `OLD_APP_DIR` or else `../parthoffset-erp-merge/backend`.

## Never

- a real database in a test, a demo or a script: tests make their own throwaway databases on the local PostgreSQL;
- a `.env` file in git;
- an email from a test to anyone but the owner's two test addresses.
