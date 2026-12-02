import { foreignKey, index, integer, jsonb, pgTable, primaryKey, text, timestamp, unique, uuid } from 'drizzle-orm/pg-core';
import { sql } from 'drizzle-orm';
import { tenants } from './core';

/**
 * The data move from the current app (MongoDB) into this platform (src/data-move): which record each moved record
 * came from (the current app's collection and _id → the table and id it became here), and each run of the move.
 * Written only by the data move; the app never reads them. A record already in the map is never moved twice.
 */
export const dataMoveRuns = pgTable('data_move_runs', {
  id: uuid('id').primaryKey().defaultRandom(),
  tenantId: uuid('tenant_id').notNull().references(() => tenants.id),
  // The source database's name, as confirmed on the command line
  sourceDb: text('source_db').notNull(),
  // apply / dry_run
  mode: text('mode').notNull(),
  startedAt: timestamp('started_at', { withTimezone: true }).notNull().defaultNow(),
  finishedAt: timestamp('finished_at', { withTimezone: true }),
  // Per object type: read, moved now, moved before
  counts: jsonb('counts').notNull().default(sql`'{}'::jsonb`),
}, (t) => [
  index('data_move_runs_tenant').on(t.tenantId, t.startedAt),
  unique('data_move_runs_tenant_id').on(t.tenantId, t.id),
]);

export const dataMoveIds = pgTable('data_move_ids', {
  tenantId: uuid('tenant_id').notNull().references(() => tenants.id),
  // The current app's collection (materialrequisitions) or sub-document path (materialrequisitions.items)
  source: text('source').notNull(),
  sourceId: text('source_id').notNull(),
  // The platform table and id it became (a record may become rows of more than one table)
  targetTable: text('target_table').notNull(),
  targetId: uuid('target_id').notNull(),
  // The object type of the move (users, items, mr …)
  objectType: text('object_type').notNull(),
  runId: uuid('run_id').notNull(),
  movedAt: timestamp('moved_at', { withTimezone: true }).notNull().defaultNow(),
  seq: integer('seq'),
}, (t) => [
  primaryKey({ columns: [t.tenantId, t.source, t.sourceId, t.targetTable] }),
  index('data_move_ids_target').on(t.tenantId, t.targetId),
  foreignKey({ name: 'data_move_ids_run_fk', columns: [t.tenantId, t.runId], foreignColumns: [dataMoveRuns.tenantId, dataMoveRuns.id] }),
]);
