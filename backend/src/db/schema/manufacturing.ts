import { sql } from 'drizzle-orm';
import { boolean, check, foreignKey, index, integer, jsonb, numeric, pgTable, text, timestamp, unique, uniqueIndex, uuid } from 'drizzle-orm/pg-core';
import { tenants, users } from './core';
import { documents } from './documents';
import { suppliers } from './masters';
import { plants } from './org';
import { jobCards } from './production';
import { machines } from './production-masters';
import { salesOrderBookings } from './sales';

/** One line of a Submit to Production's check, frozen as it stood */
export interface SubmitCheckItem { key: string; label: string; state: 'ok' | 'warn' | 'block'; detail: string }

/**
 * A Job Card submitted to production (backend/docs/manufacturing-erp-flow.md F2; ERPNext: the Work Order's submit): the
 * check as it stood, the reason a warning was accepted with, and its taking back to open (nothing sent to the job yet).
 * Submitted again: a new row, the history stays
 */
export const jobCardSubmissions = pgTable('job_card_submissions', {
  id: uuid('id').primaryKey().defaultRandom(),
  tenantId: uuid('tenant_id').notNull().references(() => tenants.id),
  cardId: uuid('card_id').notNull(),
  checks: jsonb('checks').$type<SubmitCheckItem[]>().notNull(),
  warningReason: text('warning_reason'),
  submittedBy: uuid('submitted_by'),
  submittedAt: timestamp('submitted_at', { withTimezone: true }).notNull().defaultNow(),
  withdrawnBy: uuid('withdrawn_by'),
  withdrawnAt: timestamp('withdrawn_at', { withTimezone: true }),
  withdrawReason: text('withdraw_reason'),
}, (t) => [
  unique('job_card_submissions_tenant_id').on(t.tenantId, t.id),
  index('job_card_submissions_card').on(t.tenantId, t.cardId),
  uniqueIndex('job_card_submissions_one_open').on(t.cardId).where(sql`${t.withdrawnAt} is null`),
  foreignKey({ name: 'job_card_submissions_card_fk', columns: [t.tenantId, t.cardId], foreignColumns: [jobCards.tenantId, jobCards.id] }),
  foreignKey({ name: 'job_card_submissions_by_fk', columns: [t.tenantId, t.submittedBy], foreignColumns: [users.tenantId, users.id] }),
  foreignKey({ name: 'job_card_submissions_withdrawn_by_fk', columns: [t.tenantId, t.withdrawnBy], foreignColumns: [users.tenantId, users.id] }),
]);

/**
 * An Operation Card (doc type OPC, OPC-{YYYY}-{####}; ERPNext: the Job Card, one per operation of a Work Order): one step
 * of a submitted job, made at its submit from its planned steps and frozen then: the step, its machine, what it takes in,
 * the waste it is allowed, what it gives and its planned minutes. What the step really did comes with F4 (its rows).
 */
export const operationCards = pgTable('operation_cards', {
  id: uuid('id').primaryKey(),
  tenantId: uuid('tenant_id').notNull().references(() => tenants.id),
  companyId: uuid('company_id').notNull(),
  plantId: uuid('plant_id').notNull(),
  cardId: uuid('card_id').notNull(),
  submissionId: uuid('submission_id').notNull(),
  seq: integer('seq').notNull(),
  operation: text('operation').notNull(),
  // front / back, for an operation run on a side
  side: text('side'),
  passNo: integer('pass_no').notNull().default(1),
  colours: integer('colours'),
  // The SOB a pieces' step is for (none: the whole sheet)
  sobId: uuid('sob_id'),
  required: boolean('required').notNull().default(false),
  routingStepSeq: integer('routing_step_seq').notNull(),
  machineId: uuid('machine_id'),
  outside: boolean('outside').notNull().default(false),
  supplierId: uuid('supplier_id'),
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
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
}, (t) => [
  unique('operation_cards_tenant_id').on(t.tenantId, t.id),
  uniqueIndex('operation_cards_seq').on(t.submissionId, t.seq),
  index('operation_cards_card').on(t.tenantId, t.cardId),
  index('operation_cards_machine').on(t.tenantId, t.machineId),
  check('operation_cards_quantities', sql`${t.plannedIn} >= 0 and ${t.plannedOut} >= 0 and ${t.allowance} >= 0 and ${t.seq} > 0`),
  check('operation_cards_outside', sql`${t.outside} = (${t.supplierId} is not null)`),
  check('operation_cards_side', sql`${t.side} is null or ${t.side} in ('front', 'back')`),
  check('operation_cards_units', sql`${t.unitIn} in ('Sheets', 'Pcs') and ${t.unitOut} in ('Sheets', 'Pcs')`),
  foreignKey({ name: 'operation_cards_doc_fk', columns: [t.tenantId, t.id], foreignColumns: [documents.tenantId, documents.id] }),
  foreignKey({ name: 'operation_cards_card_fk', columns: [t.tenantId, t.cardId], foreignColumns: [jobCards.tenantId, jobCards.id] }),
  foreignKey({ name: 'operation_cards_submission_fk', columns: [t.tenantId, t.submissionId], foreignColumns: [jobCardSubmissions.tenantId, jobCardSubmissions.id] }),
  foreignKey({ name: 'operation_cards_plant_fk', columns: [t.tenantId, t.plantId], foreignColumns: [plants.tenantId, plants.id] }),
  foreignKey({ name: 'operation_cards_sob_fk', columns: [t.tenantId, t.sobId], foreignColumns: [salesOrderBookings.tenantId, salesOrderBookings.id] }),
  foreignKey({ name: 'operation_cards_machine_fk', columns: [t.tenantId, t.machineId], foreignColumns: [machines.tenantId, machines.id] }),
  foreignKey({ name: 'operation_cards_supplier_fk', columns: [t.tenantId, t.supplierId], foreignColumns: [suppliers.tenantId, suppliers.id] }),
]);
