import { sql } from 'drizzle-orm';
import { bigint, foreignKey, index, integer, jsonb, pgTable, primaryKey, text, timestamp, unique, uniqueIndex, uuid } from 'drizzle-orm/pg-core';
import { tenants } from './core';
import { companies, plants } from './org';

/**
 * Business events (SAP: business events / Event Mesh; Dynamics 365: business events). A module saves an event in the
 * same transaction as the change it announces; the dispatcher runs the handlers of other modules afterwards, with
 * retries. Saving and announcing never drift apart, and no module writes another module's tables.
 */
export const outboxEvents = pgTable('outbox_events', {
  id: uuid('id').primaryKey().defaultRandom(),
  // The order events happened in (several events of one transaction share its timestamp): handled in this order
  seq: bigint('seq', { mode: 'number' }).generatedAlwaysAsIdentity(),
  tenantId: uuid('tenant_id').notNull().references(() => tenants.id),
  type: text('type').notNull(),
  docType: text('doc_type'),
  docId: uuid('doc_id'),
  payload: jsonb('payload').notNull().default(sql`'{}'::jsonb`),
  // pending → done, or failed after the last attempt
  status: text('status').notNull().default('pending'),
  attempts: integer('attempts').notNull().default(0),
  runAfter: timestamp('run_after', { withTimezone: true }).notNull().defaultNow(),
  lastError: text('last_error'),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  processedAt: timestamp('processed_at', { withTimezone: true }),
}, (t) => [
  index('outbox_events_due').on(t.tenantId, t.status, t.runAfter),
  unique('outbox_events_tenant_id').on(t.tenantId, t.id),
]);

/** A handler that has run for an event (it never runs twice for the same event) */
export const eventHandlerRuns = pgTable('event_handler_runs', {
  tenantId: uuid('tenant_id').notNull().references(() => tenants.id),
  eventId: uuid('event_id').notNull(),
  handler: text('handler').notNull(),
  at: timestamp('at', { withTimezone: true }).notNull().defaultNow(),
}, (t) => [
  primaryKey({ columns: [t.eventId, t.handler] }),
  foreignKey({ name: 'event_handler_runs_event_fk', columns: [t.tenantId, t.eventId], foreignColumns: [outboxEvents.tenantId, outboxEvents.id] }),
]);

/**
 * Settings (SAP: customizing; Dynamics 365: parameters) for the whole tenant, one company or one plant. The most
 * specific one wins: plant → company → tenant → the setting's built-in default.
 */
export const settings = pgTable('settings', {
  id: uuid('id').primaryKey().defaultRandom(),
  tenantId: uuid('tenant_id').notNull().references(() => tenants.id),
  companyId: uuid('company_id'),
  plantId: uuid('plant_id'),
  key: text('key').notNull(),
  value: jsonb('value').notNull(),
  updatedBy: uuid('updated_by'),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
}, (t) => [
  uniqueIndex('settings_scope_key').on(
    t.tenantId,
    sql`coalesce(${t.companyId}, '00000000-0000-0000-0000-000000000000'::uuid)`,
    sql`coalesce(${t.plantId}, '00000000-0000-0000-0000-000000000000'::uuid)`,
    t.key,
  ),
  foreignKey({ name: 'settings_company_fk', columns: [t.tenantId, t.companyId], foreignColumns: [companies.tenantId, companies.id] }),
  foreignKey({ name: 'settings_plant_fk', columns: [t.tenantId, t.plantId], foreignColumns: [plants.tenantId, plants.id] }),
]);
