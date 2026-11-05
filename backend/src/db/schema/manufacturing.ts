import { sql } from 'drizzle-orm';
import { boolean, check, date, foreignKey, index, integer, jsonb, numeric, pgTable, text, timestamp, unique, uniqueIndex, uuid } from 'drizzle-orm/pg-core';
import { tenants, users } from './core';
import { suppliers } from './masters';
import { jobCards } from './production';
import { machines, shifts } from './production-masters';
import { salesOrderBookings } from './sales';

/** One line of a release's ready check, frozen as it stood */
export interface ReadyItem { key: string; label: string; state: 'ok' | 'warn' | 'block'; detail: string }

/**
 * A Job Card released to the floor (SAP: the production order's release): the ready check as it stood, the reason a
 * warning was accepted with, and its unrelease. A card released again is a new row: the history stays.
 */
export const jobCardReleases = pgTable('job_card_releases', {
  id: uuid('id').primaryKey().defaultRandom(),
  tenantId: uuid('tenant_id').notNull().references(() => tenants.id),
  cardId: uuid('card_id').notNull(),
  checks: jsonb('checks').$type<ReadyItem[]>().notNull(),
  warningReason: text('warning_reason'),
  releasedBy: uuid('released_by'),
  releasedAt: timestamp('released_at', { withTimezone: true }).notNull().defaultNow(),
  unreleasedBy: uuid('unreleased_by'),
  unreleasedAt: timestamp('unreleased_at', { withTimezone: true }),
  unreleaseReason: text('unrelease_reason'),
}, (t) => [
  unique('job_card_releases_tenant_id').on(t.tenantId, t.id),
  index('job_card_releases_card').on(t.tenantId, t.cardId),
  foreignKey({ name: 'job_card_releases_card_fk', columns: [t.tenantId, t.cardId], foreignColumns: [jobCards.tenantId, jobCards.id] }),
  foreignKey({ name: 'job_card_releases_by_fk', columns: [t.tenantId, t.releasedBy], foreignColumns: [users.tenantId, users.id] }),
  foreignKey({ name: 'job_card_releases_unreleased_by_fk', columns: [t.tenantId, t.unreleasedBy], foreignColumns: [users.tenantId, users.id] }),
]);

/**
 * A step of a released job (SAP: the production order's operations; manufacturing spec D2), made at release from its
 * routing and its SOBs. The baseline (its order, machine and planned figures) is frozen then; the live order and machine
 * may change after it. Quantities between steps are operation figures, not stock.
 */
/**
 * A job on hold (SAP: order status LKD): paused with a reason, its stock and plan kept, no material issued while it lasts.
 * It stays released: a hold sits beside the status, and the row is its history
 */
export const jobCardHolds = pgTable('job_card_holds', {
  id: uuid('id').primaryKey().defaultRandom(),
  tenantId: uuid('tenant_id').notNull().references(() => tenants.id),
  cardId: uuid('card_id').notNull(),
  reason: text('reason').notNull(),
  heldBy: uuid('held_by'),
  heldAt: timestamp('held_at', { withTimezone: true }).notNull().defaultNow(),
  resumedBy: uuid('resumed_by'),
  resumedAt: timestamp('resumed_at', { withTimezone: true }),
}, (t) => [
  index('job_card_holds_card').on(t.tenantId, t.cardId),
  uniqueIndex('job_card_holds_one_open').on(t.cardId).where(sql`${t.resumedAt} is null`),
  foreignKey({ name: 'job_card_holds_card_fk', columns: [t.tenantId, t.cardId], foreignColumns: [jobCards.tenantId, jobCards.id] }),
]);

export const jobCardOperations = pgTable('job_card_operations', {
  id: uuid('id').primaryKey().defaultRandom(),
  tenantId: uuid('tenant_id').notNull().references(() => tenants.id),
  cardId: uuid('card_id').notNull(),
  releaseId: uuid('release_id').notNull(),
  baselineSeq: integer('baseline_seq').notNull(),
  liveSeq: integer('live_seq').notNull(),
  operation: text('operation').notNull(),
  // front / back, for an operation run on a side
  side: text('side'),
  passNo: integer('pass_no').notNull().default(1),
  colours: integer('colours'),
  // The SOB a pieces' step is for (none: the whole sheet)
  sobId: uuid('sob_id'),
  required: boolean('required').notNull().default(false),
  routingStepSeq: integer('routing_step_seq').notNull(),
  baselineMachineId: uuid('baseline_machine_id'),
  machineId: uuid('machine_id'),
  outside: boolean('outside').notNull().default(false),
  supplierId: uuid('supplier_id'),
  mayRunOutside: boolean('may_run_outside').notNull().default(false),
  unitIn: text('unit_in').notNull(),
  unitOut: text('unit_out').notNull(),
  plannedIn: numeric('planned_in', { precision: 14, scale: 3 }).notNull(),
  allowance: numeric('allowance', { precision: 14, scale: 3 }).notNull().default('0'),
  plannedOut: numeric('planned_out', { precision: 14, scale: 3 }).notNull(),
  setupMinutes: numeric('setup_minutes', { precision: 10, scale: 2 }),
  runMinutes: numeric('run_minutes', { precision: 10, scale: 2 }),
  // The process steps that make its tools (plates, the die, the blocks)
  toolSteps: text('tool_steps').array().notNull().default(sql`'{}'::text[]`),
  // The figures taken from the ERP's estimates, not the factory's
  estimates: text('estimates').array().notNull().default(sql`'{}'::text[]`),
  // The schedule: the day and shift it is planned for (none: not scheduled yet)
  plannedDay: date('planned_day'),
  plannedShiftId: uuid('planned_shift_id'),
  // Its place among the steps that start on its machine that day (none: after the ones that have one)
  runPosition: integer('run_position'),
  status: text('status').notNull().default('planned'),
}, (t) => [
  unique('job_card_operations_tenant_id').on(t.tenantId, t.id),
  uniqueIndex('job_card_operations_seq').on(t.cardId, t.baselineSeq),
  uniqueIndex('job_card_operations_live_seq').on(t.cardId, t.liveSeq),
  index('job_card_operations_card').on(t.tenantId, t.cardId),
  index('job_card_operations_schedule').on(t.tenantId, t.machineId, t.plannedDay),
  check('job_card_operations_status', sql`${t.status} in ('planned', 'in_progress', 'done', 'skipped')`),
  check('job_card_operations_quantities', sql`${t.plannedIn} >= 0 and ${t.plannedOut} >= 0 and ${t.allowance} >= 0 and ${t.liveSeq} > 0`),
  check('job_card_operations_outside', sql`${t.outside} = (${t.supplierId} is not null)`),
  check('job_card_operations_side', sql`${t.side} is null or ${t.side} in ('front', 'back')`),
  foreignKey({ name: 'job_card_operations_card_fk', columns: [t.tenantId, t.cardId], foreignColumns: [jobCards.tenantId, jobCards.id] }),
  foreignKey({ name: 'job_card_operations_release_fk', columns: [t.tenantId, t.releaseId], foreignColumns: [jobCardReleases.tenantId, jobCardReleases.id] }),
  foreignKey({ name: 'job_card_operations_sob_fk', columns: [t.tenantId, t.sobId], foreignColumns: [salesOrderBookings.tenantId, salesOrderBookings.id] }),
  foreignKey({ name: 'job_card_operations_machine_fk', columns: [t.tenantId, t.machineId], foreignColumns: [machines.tenantId, machines.id] }),
  foreignKey({ name: 'job_card_operations_baseline_machine_fk', columns: [t.tenantId, t.baselineMachineId], foreignColumns: [machines.tenantId, machines.id] }),
  foreignKey({ name: 'job_card_operations_shift_fk', columns: [t.tenantId, t.plannedShiftId], foreignColumns: [shifts.tenantId, shifts.id] }),
  foreignKey({ name: 'job_card_operations_supplier_fk', columns: [t.tenantId, t.supplierId], foreignColumns: [suppliers.tenantId, suppliers.id] }),
]);
