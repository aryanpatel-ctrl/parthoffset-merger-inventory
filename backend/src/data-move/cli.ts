import { MoveStopped } from './core';
import { MoveConfig } from './context';
import { runMove } from './run';
import { printReport } from './report';
import { reconcile, printReconciliation } from './reconcile';

/**
 * The data move: the current app's MongoDB → this platform, as one tenant.
 *
 *   npm run data-move -- --mongo-uri <uri> --mongo-db <name> --confirm-source <name> \
 *     --company-code PARTH --company-name "Parth Offset" [--company-gstin …] --plant-code MAIN --plant-name "Main Plant" \
 *     [--tenant-code parth] [--tenant-name "Parth Offset"] [--go-live 2026-11-01T00:00:00+05:30] [--add-department Production] [--keep-job-open 261008-B] [--apply] [--reconcile]
 *
 * The source is read only (MongoDB, from the command line: never from a .env file), and only when --mongo-db is the
 * same as --confirm-source. The platform database is DATABASE_URL (the app's role: row-level security applies).
 * Dry run unless --apply: everything is read, mapped, checked and written in one transaction rolled back.
 * --reconcile (or reconcile alone with --reconcile-only): the report comparing the two; exits 1 on any difference.
 */
const args = process.argv.slice(2);
const arg = (name: string): string | undefined => {
  const i = args.indexOf(`--${name}`);
  return i >= 0 ? args[i + 1] : undefined;
};
const flag = (name: string) => args.includes(`--${name}`);
const need = (name: string): string => {
  const v = arg(name);
  if (!v || v.startsWith('--')) { console.error(`Missing --${name}`); process.exit(2); }
  return v;
};

const main = async () => {
  const databaseUrl = process.env.DATABASE_URL || process.env.MIGRATION_DATABASE_URL;
  if (!databaseUrl) { console.error('Set DATABASE_URL (the platform database, the app\'s role)'); process.exit(2); }
  const goLive = arg('go-live') ? new Date(String(arg('go-live'))) : new Date();
  if (Number.isNaN(goLive.getTime())) { console.error('--go-live is not a date'); process.exit(2); }
  const config: MoveConfig = {
    tenantCode: arg('tenant-code') || 'parth',
    tenantName: arg('tenant-name') || 'Parth Offset',
    company: { code: need('company-code'), name: need('company-name'), legalName: arg('company-legal-name') ?? null, gstin: arg('company-gstin') ?? null, stateCode: arg('company-state-code') ?? null },
    plant: { code: need('plant-code'), name: need('plant-name'), address: arg('plant-address') ?? null },
    goLive,
    timeZone: arg('time-zone') || 'Asia/Kolkata',
    // --add-department <name> (repeated, or comma-separated): the owner's say for rule mr.department
    addDepartments: args.flatMap((a, i) => (a === '--add-department' ? String(args[i + 1] ?? '').split(',') : [])).map((n) => n.trim()).filter(Boolean),
    // --keep-job-open <number> (repeated, or comma-separated): a job still running that rule jobcards.finished_at_move would close
    keepJobsOpen: args.flatMap((a, i) => (a === '--keep-job-open' ? String(args[i + 1] ?? '').split(',') : [])).map((n) => n.trim()).filter(Boolean),
  };
  const mongo = { uri: need('mongo-uri'), db: need('mongo-db'), confirm: arg('confirm-source') ?? '' };
  if (!flag('reconcile-only')) {
    const report = await runMove({ mongoUri: mongo.uri, mongoDb: mongo.db, confirmSource: mongo.confirm, apply: flag('apply'), databaseUrl, config });
    printReport(report);
  }
  if (flag('reconcile') || flag('reconcile-only')) {
    const result = await reconcile({ mongoUri: mongo.uri, mongoDb: mongo.db, confirmSource: mongo.confirm, databaseUrl, config });
    printReconciliation(result);
    if (result.differences.length) process.exit(1);
  }
};

main().catch((e) => {
  if (e instanceof MoveStopped) { console.error(e.message); process.exit(3); }
  console.error(e instanceof Error ? e.message : e);
  process.exit(1);
});
