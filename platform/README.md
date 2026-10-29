# ParthOffset platform

The new backend: NestJS + Drizzle + PostgreSQL, TypeScript. One database for many companies (tenants), kept apart
by PostgreSQL row-level security. It replaces the current backend (`../backend`, MongoDB) module by module; the
parity tests (`../parity`) prove each module does what the current one does.

## Rules this code keeps

- **A company's data only through `DbService.forTenant(tenantId, tx => …)`**: one transaction (all or nothing), and
  row-level security shows and accepts only that company's rows, even when a query forgets a filter. A query that
  names no company sees nothing.
- **The app never connects as a superuser** (superusers bypass row-level security). Migrations run as the owner;
  the app uses its own role (`DATABASE_URL`).
- **Same answers as the current app**, which the frontend reads: `{ status: true, message, data }`,
  errors `{ status: false, message }`, login `{ accessToken, refreshToken, message, status }`.
- **Every route needs a signed-in user** unless it is marked `@Public()`.
- **Settings are checked at start** (`src/config/env.ts`): a missing or wrong value stops the start with its name.
- **Schema changes are migrations** in `drizzle/` (`npm run db:generate`, reviewed and committed like code).
  Every new company table gets `tenant_id` and its `tenant_isolation` policy in a migration.

## Run

```bash
npm install
npm test                 # throwaway database on the local PostgreSQL per run, dropped at the end
npm run build
MIGRATION_DATABASE_URL=… APP_DB_ROLE=… npm run db:migrate
DATABASE_URL=… JWT_SECRET=… DEFAULT_TENANT_CODE=… npm start
```

Test mode (`TEST_MODE=true`, database name ending in `_test` only) adds `GET /__test/session` and
`POST /__test/reset` for the parity tests:
`node ../parity/run.js --name new --base http://localhost:4300/admin --control http://localhost:4300/__test`.

## Status

Core built (55 tests): companies (tenants) kept apart by row-level security and composite keys; login; organisation
levels (company → plant → storage location); number ranges (per company, calendar or financial year, taken in the
document's transaction: no duplicates, no gaps); the document registry, lifecycle and document flow; append-only
change documents; business events through the outbox with retries; settings by tenant / company / plant; role
assignments limited to a company or plant, checked against each document's own organisation; approval rules by
document type, organisation and amount, steps frozen at submit, own-work and four-eyes rules.
Next: masters, then inventory (ARCHITECTURE.md).
