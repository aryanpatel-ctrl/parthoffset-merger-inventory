import { sql } from 'drizzle-orm';
import { boolean, check, date, foreignKey, index, integer, jsonb, numeric, pgTable, text, timestamp, unique, uniqueIndex, uuid } from 'drizzle-orm/pg-core';
import { tenants } from './core';
import { operationFk } from './production-masters';

/** One parameter of a QC check list, as a check asks it */
/** A check point: measured (min, max, the target aimed at, the instrument it is read with, how many samples are read: 0368) or judged */
export interface QcParameter { parameter: string; numeric: boolean; min?: number | null; max?: number | null; target?: number | null; instrument?: string | null; /** Its instrument of the master (0377), its calibration date checked */ instrumentId?: string | null; samples?: number; expected?: string | null; unit?: string | null; whenOperations?: string[] }

/**
 * A QC check list (backend/docs/erpnext-gap-review.md Q1, J5; ERPNext: Quality Inspection Template): its parameters,
 * for the final check of its categories' finished goods (none: any category without a list of its own), or for an
 * operation's in-process check
 */
export const qcCheckLists = pgTable('qc_check_lists', {
  id: uuid('id').primaryKey().defaultRandom(),
  tenantId: uuid('tenant_id').notNull().references(() => tenants.id),
  name: text('name').notNull(),
  stage: text('stage').notNull().$type<'final' | 'in_process'>(),
  operation: text('operation'),
  categoryIds: jsonb('category_ids').notNull().$type<string[]>().default([]),
  /** For these products or these customers alone (0368): asked before the category's list; none: by category */
  productIds: jsonb('product_ids').notNull().$type<string[]>().default([]),
  clientIds: jsonb('client_ids').notNull().$type<string[]>().default([]),
  status: integer('status').notNull().default(1),
  /** Raised by each change of its name, step or check points (PDF page 12: old records keep the version they used) */
  version: integer('version').notNull().default(1),
  createdBy: uuid('created_by'),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
}, (t) => [
  unique('qc_check_lists_tenant_id').on(t.tenantId, t.id),
  check('qc_check_lists_status', sql`${t.status} in (0, 1)`),
  uniqueIndex('qc_check_lists_name').on(t.tenantId, sql`lower(${t.name})`),
  check('qc_check_lists_stage', sql`${t.stage} in ('final', 'in_process')`),
  check('qc_check_lists_operation', sql`(${t.stage} = 'in_process') = (${t.operation} is not null)`),
  index('qc_check_lists_operation_fk_idx').on(t.tenantId, t.operation),
  operationFk('qc_check_lists_operation_fk', t),
]);

/** The instruments QC reads with (0377): when each was calibrated last and is due next. One past its due day reads nothing */
export const qcInstruments = pgTable('qc_instruments', {
  id: uuid('id').primaryKey().defaultRandom(),
  tenantId: uuid('tenant_id').notNull().references(() => tenants.id),
  code: text('code').notNull(),
  name: text('name').notNull(),
  calibratedOn: date('calibrated_on', { mode: 'string' }),
  dueOn: date('due_on', { mode: 'string' }),
  certificateNo: text('certificate_no'),
  status: integer('status').notNull().default(1),
  createdBy: uuid('created_by'),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
}, (t) => [
  unique('qc_instruments_tenant_id').on(t.tenantId, t.id),
  uniqueIndex('qc_instruments_code').on(t.tenantId, sql`lower(${t.code})`),
  check('qc_instruments_status', sql`${t.status} in (0, 1)`),
  check('qc_instruments_dates', sql`${t.dueOn} is null or ${t.calibratedOn} is null or ${t.dueOn} >= ${t.calibratedOn}`),
  check('qc_instruments_texts', sql`length(${t.code}) between 1 and 40 and length(${t.name}) between 2 and 80 and (${t.certificateNo} is null or length(${t.certificateNo}) <= 80)`),
]);

/** One parameter of a check list (ERPNext: Item Quality Inspection Parameter): numeric within min and max, or a text */
export const qcCheckListParameters = pgTable('qc_check_list_parameters', {
  id: uuid('id').primaryKey().defaultRandom(),
  tenantId: uuid('tenant_id').notNull().references(() => tenants.id),
  listId: uuid('list_id').notNull(),
  seq: integer('seq').notNull(),
  parameter: text('parameter').notNull(),
  numeric: boolean('numeric').notNull().default(false),
  minValue: numeric('min_value', { precision: 14, scale: 4 }),
  maxValue: numeric('max_value', { precision: 14, scale: 4 }),
  targetValue: numeric('target_value', { precision: 14, scale: 4 }),
  instrument: text('instrument'),
  instrumentId: uuid('instrument_id'),
  samples: integer('samples').notNull().default(1),
  expected: text('expected'),
  unit: text('unit'),
  // Asked only of a job with one of these steps (Glue bond: pasting); none: of every job
  whenOperations: text('when_operations').array().notNull().default(sql`'{}'::text[]`),
}, (t) => [
  unique('qc_check_list_parameters_tenant_id').on(t.tenantId, t.id),
  uniqueIndex('qc_check_list_parameters_seq').on(t.tenantId, t.listId, t.seq),
  check('qc_check_list_parameters_samples', sql`${t.samples} between 1 and 10 and (${t.instrument} is null or length(${t.instrument}) <= 80)`),
  foreignKey({ name: 'qc_check_list_parameters_instrument_fk', columns: [t.tenantId, t.instrumentId], foreignColumns: [qcInstruments.tenantId, qcInstruments.id] }),
  index('qc_check_list_parameters_instrument_fk_idx').on(t.tenantId, t.instrumentId),
  check('qc_check_list_parameters_range', sql`${t.minValue} is null or ${t.maxValue} is null or ${t.minValue} <= ${t.maxValue}`),
  foreignKey({ name: 'qc_check_list_parameters_list_fk', columns: [t.tenantId, t.listId], foreignColumns: [qcCheckLists.tenantId, qcCheckLists.id] }).onDelete('cascade'),
]);
