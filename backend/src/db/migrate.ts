import path from 'node:path';
import { drizzle } from 'drizzle-orm/node-postgres';
import { migrate } from 'drizzle-orm/node-postgres/migrator';
import { Pool } from 'pg';

/** History the app may add to but never change or delete (change documents) */
const APPEND_ONLY = ['change_log', 'approval_decisions', 'material_documents', 'stock_movements', 'grn_inspections', 'grn_inspection_lines', 'debit_note_lines',
  'artwork_versions', 'artwork_decisions', 'artwork_reminders', 'quotation_review_versions', 'process_step_rounds', 'process_step_responses', 'process_step_reviews',
  'batch_inspections', 'job_sheet_pending_closures', 'stock_value_reposts', 'tool_moves'];
/**
 * Kept by the database alone, never written by the app (only read): each lot's stock_balances row follows its
 * stock_movements through a trigger running as the owner (0199)
 */
const DATABASE_KEPT = ['stock_balances'];
/**
 * Applies the migrations in drizzle/ as the database owner, then gives the app's own role (which row-level security
 * applies to) the rights it needs on the tables.
 *   MIGRATION_DATABASE_URL  the owner's connection
 *   APP_DB_ROLE             the app's role (the user in DATABASE_URL)
 */
export const runMigrations = async ({ ownerUrl, appRole, extraGrants = [] }: { ownerUrl: string; appRole: string; extraGrants?: string[] }): Promise<void> => {
  if (!/^[a-z_][a-z0-9_]*$/.test(appRole)) throw new Error(`Not a valid role name: ${appRole}`);
  const pool = new Pool({ connectionString: ownerUrl, max: 1 });
  try {
    await migrate(drizzle(pool), { migrationsFolder: path.join(__dirname, '..', '..', 'drizzle') });
    await pool.query(`grant usage on schema public to ${appRole}`);
    await pool.query(`grant select, insert, update, delete on all tables in schema public to ${appRole}`);
    for (const grant of extraGrants) await pool.query(`grant ${grant} on all tables in schema public to ${appRole}`);
    for (const table of APPEND_ONLY) await pool.query(`revoke update, delete on ${table} from ${appRole}`);
    for (const table of DATABASE_KEPT) await pool.query(`revoke insert, update, delete on ${table} from ${appRole}`);
    // A posted value changes only through this function (a repost after a back-dated posting: 0315)
    await pool.query(`grant execute on function stock_repost_value(uuid, numeric, uuid) to ${appRole}`);
  } finally {
    await pool.end();
  }
};

// Run directly (node dist/…): not when loaded by the tests
if (typeof require !== 'undefined' && require.main === module) {
  const ownerUrl = process.env.MIGRATION_DATABASE_URL;
  const appRole = process.env.APP_DB_ROLE;
  if (!ownerUrl || !appRole) {
    console.error('MIGRATION_DATABASE_URL and APP_DB_ROLE are required');
    process.exit(2);
  }
  runMigrations({ ownerUrl, appRole })
    .then(() => console.log('Migrations applied'))
    .catch((e) => { console.error(e); process.exit(1); });
}
