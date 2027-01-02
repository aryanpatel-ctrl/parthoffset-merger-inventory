import { sql } from 'drizzle-orm';
import { boolean, check, date, foreignKey, index, integer, jsonb, numeric, pgTable, text, timestamp, unique, uniqueIndex, uuid } from 'drizzle-orm/pg-core';
import { tenants } from './core';
import { documents } from './documents';
import { items, suppliers } from './masters';
import { plants, storageLocations } from './org';
import { jobSheets } from './production';
import { floorPeople, machines, operationFk, reasons, shifts, tools } from './production-masters';
import { qcCheckLists } from './qc-check-lists';
import { purchaseReturns } from './receiving';
import { ordersReceived } from './sales';
import { materialDocuments } from './stock';
import { materialIssues } from './stock-documents';
import { mrLines } from './stock-requisitions';

/**
 * Manufacturing, built again from scratch (owner 2026-12-24; backend/docs/manufacturing-plan-2026-12-24.md). Step 1:
 * the Job Plan — what a completed Job Sheet needs to be made (the owner's PDF "Job sheet to shop floor", page 2): its
 * route, each step's quantity in and out, and its material lines, each Complete or Incomplete. A document (JP-YYYY-####):
 * draft → approved (frozen: nothing on it changes) → cancelled with a reason. One live plan a Job Sheet; it keeps the
 * Job Sheet revision it was made from
 */
export const jobPlans = pgTable('job_plans', {
  id: uuid('id').primaryKey(),
  tenantId: uuid('tenant_id').notNull().references(() => tenants.id),
  companyId: uuid('company_id').notNull(),
  plantId: uuid('plant_id').notNull(),
  jobSheetId: uuid('job_sheet_id').notNull(),
  /** The Job Sheet's revision it was made from: a changed Job Sheet is planned again */
  sheetRevision: integer('sheet_revision').notNull(),
  /** Finished pieces to make, UPS, printing sheets a paper sheet and the Job Sheet's sheets with their wastage, as made */
  targetQty: integer('target_qty').notNull(),
  ups: integer('ups').notNull(),
  paperCut: integer('paper_cut').notNull(),
  grossSheets: integer('gross_sheets').notNull(),
  /** The part of the gross sheets that is extra: the Job Sheet's wastage as made, the planner's on a draft (owner 2026-12-26) */
  extraSheets: integer('extra_sheets').notNull().default(0),
  /** Trim waste, as the planner writes it for the cutter */
  trimWaste: text('trim_waste'),
  /** The cut picture chosen (job-plan-rules PAPER_CUTS); null: none */
  paperCutPattern: text('paper_cut_pattern'),
  /** How losses are counted: the Job Sheet's wastage as one combined allowance, or each step's yield and setup loss */
  allowance: text('allowance').notNull().default('job_sheet').$type<'job_sheet' | 'steps'>(),
  /** Complete only when every material line is (worked out on each save while a draft; frozen when approved) */
  calcStatus: text('calc_status').notNull().default('incomplete').$type<'complete' | 'incomplete'>(),
  notes: text('notes'),
  approvedBy: uuid('approved_by'),
  approvedAt: timestamp('approved_at', { withTimezone: true }),
  cancelledAt: timestamp('cancelled_at', { withTimezone: true }),
  createdBy: uuid('created_by'),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
}, (t) => [
  unique('job_plans_tenant_id').on(t.tenantId, t.id),
  uniqueIndex('job_plans_one_live').on(t.tenantId, t.jobSheetId).where(sql`${t.cancelledAt} is null`),
  index('job_plans_job_sheet_fk_idx').on(t.tenantId, t.jobSheetId),
  index('job_plans_plant_fk_idx').on(t.tenantId, t.plantId),
  check('job_plans_figures', sql`${t.sheetRevision} > 0 and ${t.targetQty} > 0 and ${t.ups} > 0 and ${t.paperCut} > 0 and ${t.grossSheets} >= 0`),
  check('job_plans_extra_sheets', sql`${t.extraSheets} >= 0 and ${t.extraSheets} <= ${t.grossSheets}`),
  check('job_plans_cut_pattern', sql`${t.paperCutPattern} is null or ${t.paperCutPattern} in ('1x1', '1/2', '1x3', '2x2', 'lshape', '3rows', '2x3', '2x4')`),
  check('job_plans_trim_waste', sql`${t.trimWaste} is null or length(${t.trimWaste}) between 1 and 20`),
  check('job_plans_allowance', sql`${t.allowance} in ('job_sheet', 'steps')`),
  check('job_plans_calc_status', sql`${t.calcStatus} in ('complete', 'incomplete')`),
  check('job_plans_approved', sql`(${t.approvedBy} is null) = (${t.approvedAt} is null) and (${t.approvedAt} is null or ${t.calcStatus} = 'complete')`),
  check('job_plans_notes', sql`${t.notes} is null or length(${t.notes}) <= 2000`),
  foreignKey({ name: 'job_plans_doc_fk', columns: [t.tenantId, t.id], foreignColumns: [documents.tenantId, documents.id] }),
  foreignKey({ name: 'job_plans_plant_fk', columns: [t.tenantId, t.plantId], foreignColumns: [plants.tenantId, plants.id] }),
  foreignKey({ name: 'job_plans_job_sheet_fk', columns: [t.tenantId, t.jobSheetId], foreignColumns: [jobSheets.tenantId, jobSheets.id] }),
]);

/**
 * A Job Plan's route (PDF page 18 Route editor): its steps by seq, each a process of the Process Master, the steps it
 * comes after, its yield and setup loss, and the quantity it takes and gives (worked out on each save). In house or
 * outside and the machine or job worker are chosen when the step starts on the floor (owner 2026-12-24, 0328)
 */
export const jobPlanSteps = pgTable('job_plan_steps', {
  id: uuid('id').primaryKey().defaultRandom(),
  tenantId: uuid('tenant_id').notNull().references(() => tenants.id),
  planId: uuid('plan_id').notNull(),
  seq: integer('seq').notNull(),
  operation: text('operation').notNull(),
  after: integer('after').array().notNull().default(sql`'{}'::integer[]`),
  yieldPct: numeric('yield_pct', { precision: 5, scale: 2 }).notNull().default('100'),
  setupLoss: integer('setup_loss').notNull().default(0),
  inQty: integer('in_qty'),
  inUnit: text('in_unit'),
  outQty: integer('out_qty'),
  outUnit: text('out_unit'),
  how: text('how'),
}, (t) => [
  unique('job_plan_steps_tenant_id').on(t.tenantId, t.id),
  uniqueIndex('job_plan_steps_seq').on(t.planId, t.seq),
  check('job_plan_steps_seq_positive', sql`${t.seq} > 0`),
  check('job_plan_steps_yield', sql`${t.yieldPct} > 0 and ${t.yieldPct} <= 100`),
  check('job_plan_steps_setup_loss', sql`${t.setupLoss} >= 0`),
  check('job_plan_steps_quantities', sql`coalesce(${t.inQty}, 0) >= 0 and coalesce(${t.outQty}, 0) >= 0`),
  check('job_plan_steps_how', sql`${t.how} is null or length(${t.how}) <= 500`),
  foreignKey({ name: 'job_plan_steps_plan_fk', columns: [t.tenantId, t.planId], foreignColumns: [jobPlans.tenantId, jobPlans.id] }).onDelete('cascade'),
  index('job_plan_steps_plan_fk_idx').on(t.tenantId, t.planId),
  index('job_plan_steps_operation_fk_idx').on(t.tenantId, t.operation),
  operationFk('job_plan_steps_operation_fk', t),
]);

/**
 * A Job Plan's material lines (PDF page 2 BOM): board, ink, coating, film and glue (no packing: owner 2026-12-24), each for the step that
 * takes it, Complete (its item and a quantity above 0) or Incomplete (no quantity, what is missing named: never 0)
 */
export const jobPlanLines = pgTable('job_plan_lines', {
  id: uuid('id').primaryKey().defaultRandom(),
  tenantId: uuid('tenant_id').notNull().references(() => tenants.id),
  planId: uuid('plan_id').notNull(),
  lineNo: integer('line_no').notNull(),
  kind: text('kind').notNull().$type<'board' | 'ink' | 'coating' | 'film' | 'glue'>(),
  stepSeq: integer('step_seq'),
  itemId: uuid('item_id'),
  itemName: text('item_name'),
  quantity: numeric('quantity', { precision: 14, scale: 3 }),
  unit: text('unit').notNull(),
  how: text('how').notNull().default(''),
  status: text('status').notNull().$type<'complete' | 'incomplete'>(),
  missing: text('missing').array().notNull().default(sql`'{}'::text[]`),
  /** The one sales order that uses it (its glue); null: the whole sheet's */
  orderId: uuid('order_id'),
}, (t) => [
  foreignKey({ name: 'job_plan_lines_order_fk', columns: [t.tenantId, t.orderId], foreignColumns: [ordersReceived.tenantId, ordersReceived.id] }),
  index('job_plan_lines_order_fk_idx').on(t.tenantId, t.orderId),
  unique('job_plan_lines_tenant_id').on(t.tenantId, t.id),
  uniqueIndex('job_plan_lines_line_no').on(t.planId, t.lineNo),
  check('job_plan_lines_kind', sql`${t.kind} in ('board', 'ink', 'coating', 'film', 'glue')`),
  check('job_plan_lines_complete', sql`(${t.status} = 'complete' and ${t.itemId} is not null and ${t.quantity} > 0 and cardinality(${t.missing}) = 0)
    or (${t.status} = 'incomplete' and ${t.quantity} is null and cardinality(${t.missing}) > 0)`),
  check('job_plan_lines_texts', sql`length(${t.unit}) between 1 and 30 and length(${t.how}) <= 1000 and (${t.itemName} is null or length(${t.itemName}) <= 300)`),
  foreignKey({ name: 'job_plan_lines_plan_fk', columns: [t.tenantId, t.planId], foreignColumns: [jobPlans.tenantId, jobPlans.id] }).onDelete('cascade'),
  foreignKey({ name: 'job_plan_lines_item_fk', columns: [t.tenantId, t.itemId], foreignColumns: [items.tenantId, items.id] }),
  index('job_plan_lines_plan_fk_idx').on(t.tenantId, t.planId),
  index('job_plan_lines_item_fk_idx').on(t.tenantId, t.itemId),
]);

/**
 * Step 2 of the rebuild (owner 2026-12-24, the 40-page PDF "Job sheet to shop floor" pages 4, 16, 19, 21, 24): the Work
 * Order, made once from an approved (frozen) Job Plan by its one button. It copies the job (its order, target, due date)
 * and the plan's route as its process orders, and its one MR (mr_type job, job_doc_id = the work order) asks every
 * material line of the plan; manufacturing shows no stock and runs no MRP. Its material need-by date is proposed as the
 * due date less the standard production days (a setting); a planner's other date keeps its reason. A document
 * WO-YYYY-####: created → material pending (its MR sent to procurement) → … → closed, or cancelled with a reason
 */
export const workOrders = pgTable('work_orders', {
  id: uuid('id').primaryKey(),
  tenantId: uuid('tenant_id').notNull().references(() => tenants.id),
  companyId: uuid('company_id').notNull(),
  plantId: uuid('plant_id').notNull(),
  jobPlanId: uuid('job_plan_id').notNull(),
  jobSheetId: uuid('job_sheet_id').notNull(),
  /** The Job Sheet revision of its plan (the PDF's job revision) */
  sheetRevision: integer('sheet_revision').notNull(),
  /** The sales line it makes (the Job Sheet's first order) */
  orderId: uuid('order_id').notNull(),
  targetQty: integer('target_qty').notNull(),
  /** The order's due date (its date + days to deliver), as made */
  dueDate: date('due_date').notNull(),
  priority: text('priority').notNull().default('normal').$type<'normal' | 'high' | 'urgent'>(),
  /** The material need-by date (required), the one proposed (due − standard days; not before the day it was made), the standard days taken, and why another */
  needBy: date('need_by').notNull(),
  needByProposed: date('need_by_proposed').notNull(),
  standardDays: integer('standard_days').notNull(),
  needByReason: text('need_by_reason'),
  notes: text('notes'),
  cancelledAt: timestamp('cancelled_at', { withTimezone: true }),
  /** Completed (step 13, migration 0341): every operation done, its pieces received; why when fewer than the target */
  completedAt: timestamp('completed_at', { withTimezone: true }),
  completedBy: uuid('completed_by'),
  completeNote: text('complete_note'),
  /** Closed: every finished goods receipt decided by Final QC; nothing changes after */
  closedAt: timestamp('closed_at', { withTimezone: true }),
  closedBy: uuid('closed_by'),
  /** Stopped for good before every operation was done (owner 2026-12-26, migration 0356): why, and what was scrapped with it */
  stoppedAt: timestamp('stopped_at', { withTimezone: true }),
  stoppedBy: uuid('stopped_by'),
  stopReasonId: uuid('stop_reason_id'),
  stopNote: text('stop_note'),
  stopScrap: jsonb('stop_scrap').notNull().default([]).$type<{ seq: number; label: string; quantity: number; unit: string }[]>(),
  /** A make-up work order (0347): the one whose QC scrap it makes up (same plan and job, its own target and MR) */
  makeUpOf: uuid('make_up_of'),
  /** A sample job (0377): a few made first of the one in make_up_of, and the customer's word on them (approved, or changes asked) */
  sample: boolean('sample').notNull().default(false),
  sampleResult: text('sample_result').$type<'approved' | 'changes'>(),
  sampleBy: text('sample_by'),
  sampleOn: date('sample_on', { mode: 'string' }),
  sampleNote: text('sample_note'),
  createdBy: uuid('created_by'),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
}, (t) => [
  unique('work_orders_tenant_id').on(t.tenantId, t.id),
  check('work_orders_complete_note', sql`${t.completeNote} is null or length(${t.completeNote}) between 5 and 500`),
  // Once a plan (the PDF: job_revision_id is unique on work_order); a cancelled one makes room for the next
  // Once a plan; a make-up work order (0347) is besides it
  uniqueIndex('work_orders_one_live').on(t.tenantId, t.jobPlanId).where(sql`${t.cancelledAt} is null and ${t.makeUpOf} is null`),
  check('work_orders_sample', sql`(not ${t.sample} or ${t.makeUpOf} is not null) and (${t.sample} or ${t.sampleResult} is null)
		and (${t.sampleResult} is null or ${t.sampleResult} in ('approved', 'changes')) and (${t.sampleResult} is null) = (${t.sampleBy} is null) and (${t.sampleResult} is null) = (${t.sampleOn} is null)
		and (${t.sampleBy} is null or length(${t.sampleBy}) between 2 and 120) and (${t.sampleNote} is null or length(${t.sampleNote}) <= 500)`),
  index('work_orders_make_up_fk_idx').on(t.tenantId, t.makeUpOf),
  index('work_orders_stop_reason_fk_idx').on(t.tenantId, t.stopReasonId),
  check('work_orders_stopped', sql`(${t.stoppedAt} is null) = (${t.stopReasonId} is null) and (${t.stoppedAt} is not null or ${t.stopNote} is null) and (${t.stopNote} is null or length(${t.stopNote}) <= 400)`),
  foreignKey({ name: 'work_orders_stop_reason_fk', columns: [t.tenantId, t.stopReasonId], foreignColumns: [reasons.tenantId, reasons.id] }),
  index('work_orders_job_plan_fk_idx').on(t.tenantId, t.jobPlanId),
  index('work_orders_job_sheet_fk_idx').on(t.tenantId, t.jobSheetId),
  index('work_orders_order_fk_idx').on(t.tenantId, t.orderId),
  index('work_orders_plant_fk_idx').on(t.tenantId, t.plantId),
  check('work_orders_figures', sql`${t.sheetRevision} > 0 and ${t.targetQty} > 0 and ${t.standardDays} >= 0`),
  check('work_orders_priority', sql`${t.priority} in ('normal', 'high', 'urgent')`),
  check('work_orders_texts', sql`(${t.needByReason} is null or length(${t.needByReason}) between 5 and 500) and (${t.notes} is null or length(${t.notes}) <= 2000)`),
  foreignKey({ name: 'work_orders_doc_fk', columns: [t.tenantId, t.id], foreignColumns: [documents.tenantId, documents.id] }),
  foreignKey({ name: 'work_orders_plant_fk', columns: [t.tenantId, t.plantId], foreignColumns: [plants.tenantId, plants.id] }),
  foreignKey({ name: 'work_orders_job_plan_fk', columns: [t.tenantId, t.jobPlanId], foreignColumns: [jobPlans.tenantId, jobPlans.id] }),
  foreignKey({ name: 'work_orders_job_sheet_fk', columns: [t.tenantId, t.jobSheetId], foreignColumns: [jobSheets.tenantId, jobSheets.id] }),
  foreignKey({ name: 'work_orders_order_fk', columns: [t.tenantId, t.orderId], foreignColumns: [ordersReceived.tenantId, ordersReceived.id] }),
  foreignKey({ name: 'work_orders_make_up_fk', columns: [t.tenantId, t.makeUpOf], foreignColumns: [t.tenantId, t.id] }),
]);

/**
 * A work order's process orders (PDF page 4 step 03, page 21): one a step of its plan's route, made once with the work
 * order, with the step's input and output. Machine, shift and operator stay empty until scheduling; in house or outside
 * is asked when it starts on the floor (owner 2026-12-24)
 */
export const workOrderOperations = pgTable('work_order_operations', {
  id: uuid('id').primaryKey().defaultRandom(),
  tenantId: uuid('tenant_id').notNull().references(() => tenants.id),
  woId: uuid('wo_id').notNull(),
  seq: integer('seq').notNull(),
  operation: text('operation').notNull(),
  after: integer('after').array().notNull().default(sql`'{}'::integer[]`),
  inQty: integer('in_qty').notNull(),
  inUnit: text('in_unit').notNull(),
  outQty: integer('out_qty').notNull(),
  outUnit: text('out_unit').notNull(),
  /** Released on its card on the Shop Floor (migration 0337): who and when; null while not released */
  releasedAt: timestamp('released_at', { withTimezone: true }),
  releasedBy: uuid('released_by'),
  /** The plan's step it does (null: its own number): after Blanking a step is an operation for each sales order (0358) */
  planSeq: integer('plan_seq'),
  /** The sales order it is for, after Blanking (owner 2026-12-28); null: the whole sheet's */
  orderId: uuid('order_id'),
}, (t) => [
  foreignKey({ name: 'work_order_operations_order_fk', columns: [t.tenantId, t.orderId], foreignColumns: [ordersReceived.tenantId, ordersReceived.id] }),
  index('work_order_operations_order_fk_idx').on(t.tenantId, t.orderId),
  unique('work_order_operations_tenant_id').on(t.tenantId, t.id),
  uniqueIndex('work_order_operations_seq').on(t.woId, t.seq),
  check('work_order_operations_figures', sql`${t.seq} > 0 and ${t.inQty} >= 0 and ${t.outQty} >= 0 and length(${t.inUnit}) between 1 and 30 and length(${t.outUnit}) between 1 and 30`),
  foreignKey({ name: 'work_order_operations_wo_fk', columns: [t.tenantId, t.woId], foreignColumns: [workOrders.tenantId, workOrders.id] }).onDelete('cascade'),
  index('work_order_operations_wo_fk_idx').on(t.tenantId, t.woId),
  index('work_order_operations_operation_fk_idx').on(t.tenantId, t.operation),
  operationFk('work_order_operations_operation_fk', t),
]);

/**
 * A process order placed on the schedule (migration 0333; the 40-page PDF pages 6, 20, 22): on a machine, a day and a
 * shift (its minutes: setup + input / speed, inside the shift); by hand, a day and a shift; or at a job worker, sent and
 * back on given days. One live slot an operation; assigned, or cancelled (taken off, or its work order sent back)
 */
export const scheduleSlots = pgTable('schedule_slots', {
  id: uuid('id').primaryKey().defaultRandom(),
  tenantId: uuid('tenant_id').notNull().references(() => tenants.id),
  woId: uuid('wo_id').notNull(),
  seq: integer('seq').notNull(),
  mode: text('mode').notNull(),
  machineId: uuid('machine_id'),
  shiftId: uuid('shift_id'),
  slotDate: date('slot_date', { mode: 'string' }),
  startsAt: timestamp('starts_at', { withTimezone: true }),
  endsAt: timestamp('ends_at', { withTimezone: true }),
  minutes: integer('minutes'),
  /** Of its minutes, the machine's make-ready (setup); the rest is the run (the architecture flow: setup and run kept apart) */
  setupMinutes: integer('setup_minutes'),
  sendDate: date('send_date', { mode: 'string' }),
  returnDate: date('return_date', { mode: 'string' }),
  status: text('status').notNull().default('assigned'),
  cancelReason: text('cancel_reason'),
  createdBy: uuid('created_by'),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
}, (t) => [
  unique('schedule_slots_tenant_id').on(t.tenantId, t.id),
  check('schedule_slots_setup', sql`${t.setupMinutes} is null or (${t.setupMinutes} >= 0 and ${t.setupMinutes} <= ${t.minutes})`),
  check('schedule_slots_mode', sql`${t.mode} in ('machine', 'manual', 'outside') and ${t.status} in ('assigned', 'cancelled')`),
  check('schedule_slots_fields', sql`(${t.mode} = 'machine' and ${t.machineId} is not null and ${t.shiftId} is not null and ${t.slotDate} is not null and ${t.startsAt} is not null and ${t.endsAt} > ${t.startsAt} and ${t.minutes} > 0)
		or (${t.mode} = 'manual' and ${t.shiftId} is not null and ${t.slotDate} is not null and ${t.startsAt} is not null and ${t.endsAt} > ${t.startsAt})
		or (${t.mode} = 'outside' and ${t.machineId} is not null and ${t.sendDate} is not null and ${t.returnDate} >= ${t.sendDate})`),
  check('schedule_slots_reason', sql`${t.cancelReason} is null or length(${t.cancelReason}) <= 500`),
  foreignKey({ name: 'schedule_slots_wo_fk', columns: [t.tenantId, t.woId], foreignColumns: [workOrders.tenantId, workOrders.id] }).onDelete('cascade'),
  foreignKey({ name: 'schedule_slots_machine_fk', columns: [t.tenantId, t.machineId], foreignColumns: [machines.tenantId, machines.id] }),
  foreignKey({ name: 'schedule_slots_shift_fk', columns: [t.tenantId, t.shiftId], foreignColumns: [shifts.tenantId, shifts.id] }),
  uniqueIndex('schedule_slots_one_live').on(t.woId, t.seq).where(sql`${t.status} = 'assigned'`),
  index('schedule_slots_wo_fk_idx').on(t.tenantId, t.woId),
  index('schedule_slots_machine_fk_idx').on(t.tenantId, t.machineId),
  index('schedule_slots_shift_fk_idx').on(t.tenantId, t.shiftId),
  index('schedule_slots_machine_time').on(t.machineId, t.startsAt).where(sql`${t.status} = 'assigned'`),
]);

/** A registered tool held for a slot's time (PDF page 16: Tool Ready > Reserved > Issued); never two at once */
export const toolReservations = pgTable('tool_reservations', {
  id: uuid('id').primaryKey().defaultRandom(),
  tenantId: uuid('tenant_id').notNull().references(() => tenants.id),
  toolId: uuid('tool_id').notNull(),
  slotId: uuid('slot_id').notNull(),
  woId: uuid('wo_id').notNull(),
  startsAt: timestamp('starts_at', { withTimezone: true }).notNull(),
  endsAt: timestamp('ends_at', { withTimezone: true }).notNull(),
  status: text('status').notNull().default('active'),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
}, (t) => [
  unique('tool_reservations_tenant_id').on(t.tenantId, t.id),
  check('tool_reservations_window', sql`${t.endsAt} > ${t.startsAt} and ${t.status} in ('active', 'released')`),
  foreignKey({ name: 'tool_reservations_tool_fk', columns: [t.tenantId, t.toolId], foreignColumns: [tools.tenantId, tools.id] }),
  foreignKey({ name: 'tool_reservations_slot_fk', columns: [t.tenantId, t.slotId], foreignColumns: [scheduleSlots.tenantId, scheduleSlots.id] }).onDelete('cascade'),
  foreignKey({ name: 'tool_reservations_wo_fk', columns: [t.tenantId, t.woId], foreignColumns: [workOrders.tenantId, workOrders.id] }).onDelete('cascade'),
  index('tool_reservations_tool_fk_idx').on(t.tenantId, t.toolId),
  index('tool_reservations_slot_fk_idx').on(t.tenantId, t.slotId),
  index('tool_reservations_wo_fk_idx').on(t.tenantId, t.woId),
]);

/**
 * The issue requests of a work order's operations (migration 0335; the 40-page PDF page 9): each a draft issue slip of
 * the stores (material_issues) made by the supervisor's button for one operation, with that operation's store-kept lines
 */
export const workOrderIssues = pgTable('work_order_issues', {
  id: uuid('id').primaryKey().defaultRandom(),
  tenantId: uuid('tenant_id').notNull().references(() => tenants.id),
  woId: uuid('wo_id').notNull(),
  seq: integer('seq').notNull(),
  issueId: uuid('issue_id').notNull(),
  createdBy: uuid('created_by'),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
}, (t) => [
  unique('work_order_issues_tenant_id').on(t.tenantId, t.id),
  check('work_order_issues_seq', sql`${t.seq} > 0`),
  foreignKey({ name: 'work_order_issues_wo_fk', columns: [t.tenantId, t.woId], foreignColumns: [workOrders.tenantId, workOrders.id] }).onDelete('cascade'),
  foreignKey({ name: 'work_order_issues_issue_fk', columns: [t.tenantId, t.issueId], foreignColumns: [materialIssues.tenantId, materialIssues.id] }).onDelete('cascade'),
  uniqueIndex('work_order_issues_issue').on(t.issueId),
  index('work_order_issues_wo_fk_idx').on(t.tenantId, t.woId),
  index('work_order_issues_issue_fk_idx').on(t.tenantId, t.issueId),
]);

export type RunPhase = 'make_ready' | 'ready' | 'production' | 'count' | 'counted';
/** The sheets as they go from step to step (owner 2026-12-28): Good; Sorting (to check); Scrap (bad, but good for a setup) */
export type SheetCategory = 'good' | 'sorting' | 'scrap';

/**
 * An operation run on the shop floor (migration 0336; the 40-page PDF pages 10-11): started in house on its machine (none:
 * by hand) by its operator in a shift, a way other than planned with why; running, paused (a downtime) or done (its
 * input accounted for: what was left unused with a close-short reason). One run an operation
 */
export const workOrderRuns = pgTable('work_order_runs', {
  id: uuid('id').primaryKey().defaultRandom(),
  tenantId: uuid('tenant_id').notNull().references(() => tenants.id),
  woId: uuid('wo_id').notNull(),
  seq: integer('seq').notNull(),
  way: text('way').notNull().default('in_house'),
  wayReason: text('way_reason'),
  machineId: uuid('machine_id'),
  /** Its operator; none for a run at a job worker (way job_work, its machine the job worker's) */
  operatorId: uuid('operator_id'),
  /** The helpers working with the operator (the architecture flow, production entry: operator and helper labour) */
  helperIds: uuid('helper_ids').array().notNull().default(sql`'{}'::uuid[]`),
  shiftId: uuid('shift_id'),
  status: text('status').notNull().default('running'),
  startedAt: timestamp('started_at', { withTimezone: true }).notNull().defaultNow(),
  startedBy: uuid('started_by'),
  finishedAt: timestamp('finished_at', { withTimezone: true }),
  finishedBy: uuid('finished_by'),
  shortReasonId: uuid('short_reason_id'),
  shortNote: text('short_note'),
  /** The in-process QC its process asked when it started (step 9): kept, so a later change of the Process Master leaves it */
  qcFirstSheet: boolean('qc_first_sheet').notNull().default(false),
  qcLots: boolean('qc_lots').notNull().default(false),
  qcRework: boolean('qc_rework').notNull().default(true),
  /** A machine released after a breakdown (step 11, migration 0339): its first sheet is asked again, a sheet from then on */
  firstSheetSince: timestamp('first_sheet_since', { withTimezone: true }),
  /** Stopped at once (machine broken, plate problem) from the operator's phone: what was made since is still to be counted */
  countDue: boolean('count_due').notNull().default(false),
  /** The operator's own Finish, while QC still checks its output (owner 2026-12-26): it finishes once QC has accounted for it, with this close-short reason */
  operatorDoneAt: timestamp('operator_done_at', { withTimezone: true }),
  operatorDoneReason: text('operator_done_reason'),
  operatorDoneNote: text('operator_done_note'),
  /**
   * Where it stands (owner 2026-12-28): make_ready, ready (Make Ready done), production, count (stopped, its sheets to
   * count), counted; null: a run from before this flow, or at a job worker
   */
  phase: text('phase').$type<RunPhase>(),
  /** Its plate, die or block checked OK in this Make Ready */
  toolsOkAt: timestamp('tools_ok_at', { withTimezone: true }),
  /** Scrap stays with the process that made it (0359); false: a run from before, which took it with its input */
  scrapApart: boolean('scrap_apart').notNull().default(true),
}, (t) => [
  check('work_order_runs_phase', sql`${t.phase} is null or (${t.phase} in ('make_ready', 'ready', 'production', 'count', 'counted') and ${t.way} = 'in_house')`),
  check('work_order_runs_operator_done', sql`(${t.operatorDoneAt} is not null or (${t.operatorDoneReason} is null and ${t.operatorDoneNote} is null)) and (${t.operatorDoneNote} is null or length(${t.operatorDoneNote}) <= 500)`),
  unique('work_order_runs_tenant_id').on(t.tenantId, t.id),
  check('work_order_runs_state', sql`${t.seq} > 0 and ${t.way} in ('in_house', 'job_work') and ${t.status} in ('running', 'paused', 'done')
		and (${t.status} = 'done') = (${t.finishedAt} is not null) and (${t.way} = 'job_work' or ${t.operatorId} is not null)`),
  check('work_order_runs_texts', sql`(${t.wayReason} is null or length(${t.wayReason}) <= 500) and (${t.shortNote} is null or length(${t.shortNote}) <= 500)`),
  foreignKey({ name: 'work_order_runs_wo_fk', columns: [t.tenantId, t.woId], foreignColumns: [workOrders.tenantId, workOrders.id] }).onDelete('cascade'),
  foreignKey({ name: 'work_order_runs_machine_fk', columns: [t.tenantId, t.machineId], foreignColumns: [machines.tenantId, machines.id] }),
  foreignKey({ name: 'work_order_runs_operator_fk', columns: [t.tenantId, t.operatorId], foreignColumns: [floorPeople.tenantId, floorPeople.id] }),
  foreignKey({ name: 'work_order_runs_shift_fk', columns: [t.tenantId, t.shiftId], foreignColumns: [shifts.tenantId, shifts.id] }),
  foreignKey({ name: 'work_order_runs_short_reason_fk', columns: [t.tenantId, t.shortReasonId], foreignColumns: [reasons.tenantId, reasons.id] }),
  uniqueIndex('work_order_runs_one').on(t.woId, t.seq),
  index('work_order_runs_wo_fk_idx').on(t.tenantId, t.woId),
  index('work_order_runs_machine_fk_idx').on(t.tenantId, t.machineId),
  index('work_order_runs_operator_fk_idx').on(t.tenantId, t.operatorId),
  index('work_order_runs_shift_fk_idx').on(t.tenantId, t.shiftId),
  index('work_order_runs_short_reason_fk_idx').on(t.tenantId, t.shortReasonId),
  index('work_order_runs_live_machine').on(t.machineId).where(sql`${t.status} <> 'done'`),
]);

/** A run's pause (a downtime): its reason from Master › Reasons › Downtime, when it began and when the run resumed */
export const workOrderRunPauses = pgTable('work_order_run_pauses', {
  id: uuid('id').primaryKey().defaultRandom(),
  tenantId: uuid('tenant_id').notNull().references(() => tenants.id),
  runId: uuid('run_id').notNull(),
  reasonId: uuid('reason_id').notNull(),
  note: text('note'),
  pausedAt: timestamp('paused_at', { withTimezone: true }).notNull().defaultNow(),
  pausedBy: uuid('paused_by'),
  resumedAt: timestamp('resumed_at', { withTimezone: true }),
  resumedBy: uuid('resumed_by'),
}, (t) => [
  unique('work_order_run_pauses_tenant_id').on(t.tenantId, t.id),
  check('work_order_run_pauses_times', sql`(${t.resumedAt} is null or ${t.resumedAt} >= ${t.pausedAt})
		and (${t.note} is null or length(${t.note}) <= 500)`),
  foreignKey({ name: 'work_order_run_pauses_run_fk', columns: [t.tenantId, t.runId], foreignColumns: [workOrderRuns.tenantId, workOrderRuns.id] }).onDelete('cascade'),
  foreignKey({ name: 'work_order_run_pauses_reason_fk', columns: [t.tenantId, t.reasonId], foreignColumns: [reasons.tenantId, reasons.id] }),
  uniqueIndex('work_order_run_pauses_one_open').on(t.runId).where(sql`${t.resumedAt} is null`),
  index('work_order_run_pauses_run_fk_idx').on(t.tenantId, t.runId),
  index('work_order_run_pauses_reason_fk_idx').on(t.tenantId, t.reasonId),
]);

/** A run's Make Ready or Production from its start to its stop (0358): a second Make Ready after a breakdown is its own row */
export const workOrderRunPhases = pgTable('work_order_run_phases', {
  id: uuid('id').primaryKey().defaultRandom(),
  tenantId: uuid('tenant_id').notNull().references(() => tenants.id),
  runId: uuid('run_id').notNull(),
  kind: text('kind').notNull().$type<'make_ready' | 'production'>(),
  operatorId: uuid('operator_id'),
  startedAt: timestamp('started_at', { withTimezone: true }).notNull().defaultNow(),
  startedBy: uuid('started_by'),
  endedAt: timestamp('ended_at', { withTimezone: true }),
  endedBy: uuid('ended_by'),
}, (t) => [
  unique('work_order_run_phases_tenant_id').on(t.tenantId, t.id),
  check('work_order_run_phases_kind', sql`${t.kind} in ('make_ready', 'production') and (${t.endedAt} is null or ${t.endedAt} >= ${t.startedAt})`),
  foreignKey({ name: 'work_order_run_phases_run_fk', columns: [t.tenantId, t.runId], foreignColumns: [workOrderRuns.tenantId, workOrderRuns.id] }).onDelete('cascade'),
  foreignKey({ name: 'work_order_run_phases_operator_fk', columns: [t.tenantId, t.operatorId], foreignColumns: [floorPeople.tenantId, floorPeople.id] }),
  index('work_order_run_phases_run_fk_idx').on(t.tenantId, t.runId),
  index('work_order_run_phases_operator_fk_idx').on(t.tenantId, t.operatorId),
  uniqueIndex('work_order_run_phases_one_open').on(t.runId).where(sql`${t.endedAt} is null`),
]);

/** Sheets a Make Ready used (0358): of which category, and thrown away or kept to use again (then they are Scrap) */
export const workOrderMakeReadyUses = pgTable('work_order_make_ready_uses', {
  id: uuid('id').primaryKey().defaultRandom(),
  tenantId: uuid('tenant_id').notNull().references(() => tenants.id),
  runId: uuid('run_id').notNull(),
  category: text('category').notNull().$type<SheetCategory>(),
  quantity: integer('quantity').notNull(),
  again: boolean('again').notNull().default(false),
  /** Scrap: the operation whose scrap it is (0359); empty: sheets of its own input */
  fromSeq: integer('from_seq'),
  /** Reusable waste of another job (0371): the work order it is of; empty: its own */
  fromWoId: uuid('from_wo_id'),
  createdBy: uuid('created_by'),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
}, (t) => [
  unique('work_order_make_ready_uses_tenant_id').on(t.tenantId, t.id),
  check('work_order_make_ready_uses_figures', sql`${t.category} in ('good', 'sorting', 'scrap') and ${t.quantity} > 0`),
  check('work_order_make_ready_uses_from', sql`${t.fromSeq} is null or (${t.fromSeq} > 0 and ${t.category} = 'scrap' and not ${t.again})`),
  check('work_order_make_ready_uses_from_wo', sql`${t.fromWoId} is null or ${t.fromSeq} is not null`),
  foreignKey({ name: 'work_order_make_ready_uses_from_wo_fk', columns: [t.tenantId, t.fromWoId], foreignColumns: [workOrders.tenantId, workOrders.id] }),
  index('work_order_make_ready_uses_from_wo_fk_idx').on(t.tenantId, t.fromWoId),
  foreignKey({ name: 'work_order_make_ready_uses_run_fk', columns: [t.tenantId, t.runId], foreignColumns: [workOrderRuns.tenantId, workOrderRuns.id] }).onDelete('cascade'),
  index('work_order_make_ready_uses_run_fk_idx').on(t.tenantId, t.runId),
]);

/**
 * An output entry of a run: good and waste in the operation's out unit (waste with its reason), the input it used in
 * the in unit, who and which shift; cancelled with why (its stock postings reversed)
 */
export const workOrderOutputs = pgTable('work_order_outputs', {
  id: uuid('id').primaryKey().defaultRandom(),
  tenantId: uuid('tenant_id').notNull().references(() => tenants.id),
  runId: uuid('run_id').notNull(),
  woId: uuid('wo_id').notNull(),
  seq: integer('seq').notNull(),
  entryNo: integer('entry_no').notNull(),
  goodQty: integer('good_qty').notNull(),
  wasteQty: integer('waste_qty').notNull(),
  wasteReasonId: uuid('waste_reason_id'),
  inputQty: numeric('input_qty', { precision: 18, scale: 3 }).notNull(),
  /** Who ran it; none for a receipt from a job worker (its job work order) */
  operatorId: uuid('operator_id'),
  shiftId: uuid('shift_id'),
  /** A receipt from a job worker (step 10, migration 0339): its job work order; its QC is always asked */
  jobWorkId: uuid('job_work_id'),
  /** The scan or entry ID it was posted with (PDF page 26: the same spoilage posted again with its scan ID is one entry) */
  scanId: text('scan_id'),
  note: text('note'),
  createdBy: uuid('created_by'),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  cancelledAt: timestamp('cancelled_at', { withTimezone: true }),
  cancelledBy: uuid('cancelled_by'),
  cancelReason: text('cancel_reason'),
  /** Beside the good (0358): sheets to check (at Blanking: pieces), and bad ones good for the next step's setup */
  sortingQty: integer('sorting_qty').notNull().default(0),
  scrapQty: integer('scrap_qty').notNull().default(0),
  /** Of its scrap, what is final scrap (0371): the rest is reusable waste, good for a Make Ready; each with its why */
  scrapFinalQty: integer('scrap_final_qty').notNull().default(0),
  scrapReasonId: uuid('scrap_reason_id'),
  reusableReasonId: uuid('reusable_reason_id'),
  /** Its Sorting waits for QC with its good (0359) */
  sortingQc: boolean('sorting_qc').notNull().default(false),
  /** At Blanking: the sales order these pieces are of */
  orderId: uuid('order_id'),
  /** Its Sorting pieces checked, before the sales order goes on: found good, found bad (with why) */
  sortingGood: integer('sorting_good'),
  sortingBad: integer('sorting_bad'),
  sortingReasonId: uuid('sorting_reason_id'),
  sortingNote: text('sorting_note'),
  sortingBy: uuid('sorting_by'),
  sortingAt: timestamp('sorting_at', { withTimezone: true }),
}, (t) => [
  check('work_order_outputs_sorting', sql`(${t.sortingGood} is null) = (${t.sortingBad} is null) and (${t.sortingGood} is null) = (${t.sortingAt} is null)
		and (${t.sortingGood} is null or (${t.orderId} is not null and ${t.sortingGood} >= 0 and ${t.sortingBad} >= 0 and ${t.sortingGood} + ${t.sortingBad} = ${t.sortingQty}))
		and (coalesce(${t.sortingBad}, 0) = 0 or ${t.sortingReasonId} is not null) and (${t.sortingNote} is null or length(${t.sortingNote}) <= 500)`),
  check('work_order_outputs_scrap_final', sql`${t.scrapFinalQty} >= 0 and ${t.scrapFinalQty} <= ${t.scrapQty}`),
  foreignKey({ name: 'work_order_outputs_scrap_reason_fk', columns: [t.tenantId, t.scrapReasonId], foreignColumns: [reasons.tenantId, reasons.id] }),
  foreignKey({ name: 'work_order_outputs_reusable_reason_fk', columns: [t.tenantId, t.reusableReasonId], foreignColumns: [reasons.tenantId, reasons.id] }),
  index('work_order_outputs_scrap_reason_fk_idx').on(t.tenantId, t.scrapReasonId),
  index('work_order_outputs_reusable_reason_fk_idx').on(t.tenantId, t.reusableReasonId),
  foreignKey({ name: 'work_order_outputs_order_fk', columns: [t.tenantId, t.orderId], foreignColumns: [ordersReceived.tenantId, ordersReceived.id] }),
  foreignKey({ name: 'work_order_outputs_sorting_reason_fk', columns: [t.tenantId, t.sortingReasonId], foreignColumns: [reasons.tenantId, reasons.id] }),
  index('work_order_outputs_order_fk_idx').on(t.tenantId, t.orderId),
  index('work_order_outputs_sorting_reason_fk_idx').on(t.tenantId, t.sortingReasonId),
  unique('work_order_outputs_tenant_id').on(t.tenantId, t.id),
  check('work_order_outputs_who', sql`${t.operatorId} is not null or ${t.jobWorkId} is not null`),
  foreignKey({ name: 'work_order_outputs_job_work_fk', columns: [t.tenantId, t.jobWorkId], foreignColumns: [jobWorkOrders.tenantId, jobWorkOrders.id] }),
  index('work_order_outputs_job_work_fk_idx').on(t.tenantId, t.jobWorkId),
  check('work_order_outputs_figures', sql`${t.seq} > 0 and ${t.entryNo} > 0 and ${t.goodQty} >= 0 and ${t.wasteQty} >= 0 and ${t.sortingQty} >= 0 and ${t.scrapQty} >= 0
		and ${t.goodQty} + ${t.wasteQty} + ${t.sortingQty} + ${t.scrapQty} > 0 and ${t.inputQty} > 0 and (${t.wasteQty} = 0 or ${t.wasteReasonId} is not null)`),
  check('work_order_outputs_texts', sql`(${t.note} is null or length(${t.note}) <= 500) and (${t.cancelReason} is null or length(${t.cancelReason}) <= 500)
		and (${t.cancelledAt} is null) = (${t.cancelReason} is null)`),
  foreignKey({ name: 'work_order_outputs_run_fk', columns: [t.tenantId, t.runId], foreignColumns: [workOrderRuns.tenantId, workOrderRuns.id] }).onDelete('cascade'),
  foreignKey({ name: 'work_order_outputs_wo_fk', columns: [t.tenantId, t.woId], foreignColumns: [workOrders.tenantId, workOrders.id] }).onDelete('cascade'),
  foreignKey({ name: 'work_order_outputs_waste_reason_fk', columns: [t.tenantId, t.wasteReasonId], foreignColumns: [reasons.tenantId, reasons.id] }),
  foreignKey({ name: 'work_order_outputs_operator_fk', columns: [t.tenantId, t.operatorId], foreignColumns: [floorPeople.tenantId, floorPeople.id] }),
  foreignKey({ name: 'work_order_outputs_shift_fk', columns: [t.tenantId, t.shiftId], foreignColumns: [shifts.tenantId, shifts.id] }),
  uniqueIndex('work_order_outputs_entry').on(t.runId, t.entryNo),
  check('work_order_outputs_scan_text', sql`${t.scanId} is null or length(${t.scanId}) between 1 and 80`),
  uniqueIndex('work_order_outputs_scan').on(t.runId, t.scanId).where(sql`${t.scanId} is not null`),
  index('work_order_outputs_run_fk_idx').on(t.tenantId, t.runId),
  index('work_order_outputs_wo_fk_idx').on(t.tenantId, t.woId),
  index('work_order_outputs_waste_reason_fk_idx').on(t.tenantId, t.wasteReasonId),
  index('work_order_outputs_operator_fk_idx').on(t.tenantId, t.operatorId),
  index('work_order_outputs_shift_fk_idx').on(t.tenantId, t.shiftId),
]);

/** The material an output entry used, line by line of the MR: board from the job's work in process, floor items from the floor */
export const workOrderOutputMaterials = pgTable('work_order_output_materials', {
  id: uuid('id').primaryKey().defaultRandom(),
  tenantId: uuid('tenant_id').notNull().references(() => tenants.id),
  outputId: uuid('output_id').notNull(),
  mrLineId: uuid('mr_line_id').notNull(),
  itemId: uuid('item_id').notNull(),
  source: text('source').notNull(),
  quantity: numeric('quantity', { precision: 18, scale: 3 }).notNull(),
  uom: text('uom').notNull(),
  materialDocId: uuid('material_doc_id').notNull(),
}, (t) => [
  unique('work_order_output_materials_tenant_id').on(t.tenantId, t.id),
  check('work_order_output_materials_figures', sql`${t.source} in ('wip', 'floor', 'vendor') and ${t.quantity} > 0`),
  foreignKey({ name: 'work_order_output_materials_output_fk', columns: [t.tenantId, t.outputId], foreignColumns: [workOrderOutputs.tenantId, workOrderOutputs.id] }).onDelete('cascade'),
  foreignKey({ name: 'work_order_output_materials_mr_line_fk', columns: [t.tenantId, t.mrLineId], foreignColumns: [mrLines.tenantId, mrLines.id] }),
  foreignKey({ name: 'work_order_output_materials_item_fk', columns: [t.tenantId, t.itemId], foreignColumns: [items.tenantId, items.id] }),
  foreignKey({ name: 'work_order_output_materials_doc_fk', columns: [t.tenantId, t.materialDocId], foreignColumns: [materialDocuments.tenantId, materialDocuments.id] }),
  index('work_order_output_materials_output_fk_idx').on(t.tenantId, t.outputId),
  index('work_order_output_materials_mr_line_fk_idx').on(t.tenantId, t.mrLineId),
  index('work_order_output_materials_item_fk_idx').on(t.tenantId, t.itemId),
  index('work_order_output_materials_doc_fk_idx').on(t.tenantId, t.materialDocId),
]);

/** One check point of an in-process QC record as it was marked: the template's point, the value given and whether it passed */
export interface QcPointMark { parameter: string; numeric: boolean; min: number | null; max: number | null; expected: string | null; unit: string | null; value: string; pass: boolean;
  /** 0368: the target aimed at, the instrument read with, each sample's reading and their average (a measured point) */
  target?: number | null; instrument?: string | null; readings?: number[]; average?: number | null }

/**
 * An in-process QC record (the 40-page PDF pages 11-12, 32; manufacturing step 9): QC fills the operation's template for
 * the run's first sheet (no output is recorded until one passes), for each lot (an output entry: its good count split
 * into accepted, held, rework and rejected; only accepted goes on to the next operation), and again for what was held
 * or reworked (recheck). The template's version and its points as marked are kept: a later change of the template
 * leaves this record as it was. The inspector is a floor person, never the operator who ran it. Cancelled with its
 * output entry
 */
export const workOrderInspections = pgTable('work_order_inspections', {
  id: uuid('id').primaryKey().defaultRandom(),
  tenantId: uuid('tenant_id').notNull().references(() => tenants.id),
  runId: uuid('run_id').notNull(),
  woId: uuid('wo_id').notNull(),
  seq: integer('seq').notNull(),
  /** first_sheet, lot (an entry's good count) or recheck (of what a lot held or sent to rework) */
  kind: text('kind').notNull(),
  outputId: uuid('output_id'),
  /** A recheck's: what it takes up (held or rework) */
  fromBucket: text('from_bucket'),
  templateId: uuid('template_id').notNull(),
  templateName: text('template_name').notNull(),
  templateVersion: integer('template_version').notNull(),
  points: jsonb('points').notNull().$type<QcPointMark[]>(),
  /** approved (every point passed) or rejected (any failed) */
  result: text('result').notNull(),
  quantity: integer('quantity').notNull().default(0),
  acceptedQty: integer('accepted_qty').notNull().default(0),
  heldQty: integer('held_qty').notNull().default(0),
  reworkQty: integer('rework_qty').notNull().default(0),
  rejectedQty: integer('rejected_qty').notNull().default(0),
  /** A lot's Sorting checked with its good, and what of it is rejected (0359) */
  sortingQty: integer('sorting_qty').notNull().default(0),
  sortingRejectedQty: integer('sorting_rejected_qty').notNull().default(0),
  /** Of the Sorting it rejected, what is final scrap (0371): the rest is reusable waste */
  sortingFinalQty: integer('sorting_final_qty').notNull().default(0),
  /** Its evidence (0368): the photos taken at the check, files of the work order; at most 4 */
  photoFileIds: uuid('photo_file_ids').array().notNull().default(sql`'{}'::uuid[]`),
  holdReason: text('hold_reason'),
  inspectorId: uuid('inspector_id').notNull(),
  note: text('note'),
  createdBy: uuid('created_by'),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  cancelledAt: timestamp('cancelled_at', { withTimezone: true }),
}, (t) => [
  unique('work_order_inspections_tenant_id').on(t.tenantId, t.id),
  check('work_order_inspections_kind', sql`${t.seq} > 0 and ${t.kind} in ('first_sheet', 'lot', 'recheck') and ${t.result} in ('approved', 'rejected')
		and (${t.kind} = 'first_sheet') = (${t.outputId} is null) and (${t.kind} = 'recheck') = (${t.fromBucket} is not null)
		and (${t.fromBucket} is null or ${t.fromBucket} in ('held', 'rework'))`),
  check('work_order_inspections_figures', sql`${t.quantity} >= 0 and ${t.acceptedQty} >= 0 and ${t.heldQty} >= 0 and ${t.reworkQty} >= 0 and ${t.rejectedQty} >= 0
		and ${t.acceptedQty} + ${t.heldQty} + ${t.reworkQty} + ${t.rejectedQty} = ${t.quantity}
		and ${t.sortingRejectedQty} >= 0 and ${t.sortingQty} >= ${t.sortingRejectedQty} and (${t.kind} = 'lot' or ${t.sortingQty} = 0)
		and (${t.kind} <> 'first_sheet' or ${t.quantity} = 0) and (${t.kind} = 'first_sheet' or ${t.quantity} + ${t.sortingQty} > 0)
		and (${t.result} = 'approved' or ${t.acceptedQty} = 0) and (${t.heldQty} = 0 or ${t.holdReason} is not null)`),
  check('work_order_inspections_sorting_final', sql`${t.sortingFinalQty} >= 0 and ${t.sortingFinalQty} <= ${t.sortingRejectedQty}`),
  check('work_order_inspections_photos', sql`cardinality(${t.photoFileIds}) <= 4`),
  check('work_order_inspections_texts', sql`(${t.note} is null or length(${t.note}) <= 500) and (${t.holdReason} is null or length(${t.holdReason}) <= 500)`),
  foreignKey({ name: 'work_order_inspections_run_fk', columns: [t.tenantId, t.runId], foreignColumns: [workOrderRuns.tenantId, workOrderRuns.id] }).onDelete('cascade'),
  foreignKey({ name: 'work_order_inspections_wo_fk', columns: [t.tenantId, t.woId], foreignColumns: [workOrders.tenantId, workOrders.id] }).onDelete('cascade'),
  foreignKey({ name: 'work_order_inspections_output_fk', columns: [t.tenantId, t.outputId], foreignColumns: [workOrderOutputs.tenantId, workOrderOutputs.id] }).onDelete('cascade'),
  foreignKey({ name: 'work_order_inspections_template_fk', columns: [t.tenantId, t.templateId], foreignColumns: [qcCheckLists.tenantId, qcCheckLists.id] }),
  foreignKey({ name: 'work_order_inspections_inspector_fk', columns: [t.tenantId, t.inspectorId], foreignColumns: [floorPeople.tenantId, floorPeople.id] }),
  index('work_order_inspections_run_fk_idx').on(t.tenantId, t.runId),
  index('work_order_inspections_wo_fk_idx').on(t.tenantId, t.woId),
  index('work_order_inspections_output_fk_idx').on(t.tenantId, t.outputId),
  index('work_order_inspections_template_fk_idx').on(t.tenantId, t.templateId),
  index('work_order_inspections_inspector_fk_idx').on(t.tenantId, t.inspectorId),
]);

/**
 * A decision on rejected sheets (owner 2026-12-26; 0347): every sheet QC rejected on a lot is decided, at the first check
 * or a recheck. Its quantity (taken from the lot's rejected not decided yet) is split into sorted good (found good on
 * sorting: accepted), use as is (accepted under a concession, with why), rework (back to rework: checked again) and scrap,
 * with the cause (Master › Reasons › QC rejection cause). Its scrap leaves the job short: settled by a make-up work order
 * (shortage make_up) or closed short with a reason (Master › Reasons › Close short). Cancelled with why while nothing
 * rests on it; cancelled with its output entry
 */
export const workOrderQcDecisions = pgTable('work_order_qc_decisions', {
  id: uuid('id').primaryKey().defaultRandom(),
  tenantId: uuid('tenant_id').notNull().references(() => tenants.id),
  runId: uuid('run_id').notNull(),
  woId: uuid('wo_id').notNull(),
  seq: integer('seq').notNull(),
  outputId: uuid('output_id').notNull(),
  quantity: integer('quantity').notNull(),
  sortedQty: integer('sorted_qty').notNull().default(0),
  useAsIsQty: integer('use_as_is_qty').notNull().default(0),
  reworkQty: integer('rework_qty').notNull().default(0),
  scrapQty: integer('scrap_qty').notNull().default(0),
  /** Of its scrap, what is final scrap (0371): the rest is reusable waste */
  scrapFinalQty: integer('scrap_final_qty').notNull().default(0),
  causeId: uuid('cause_id').notNull(),
  /** Why it is used as is (the concession) */
  concession: text('concession'),
  /** Who at the customer agreed to it, and when (0376) */
  customerBy: text('customer_by'),
  customerOn: date('customer_on'),
  note: text('note'),
  /** How its scrap is settled: make_up (a make-up work order) or close_short (with a reason); null: not yet */
  shortage: text('shortage').$type<'make_up' | 'close_short'>(),
  shortReasonId: uuid('short_reason_id'),
  shortNote: text('short_note'),
  makeUpWoId: uuid('make_up_wo_id'),
  settledBy: uuid('settled_by'),
  settledAt: timestamp('settled_at', { withTimezone: true }),
  createdBy: uuid('created_by'),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  cancelledAt: timestamp('cancelled_at', { withTimezone: true }),
  cancelledBy: uuid('cancelled_by'),
  cancelReason: text('cancel_reason'),
}, (t) => [
  unique('work_order_qc_decisions_tenant_id').on(t.tenantId, t.id),
  check('work_order_qc_decisions_customer', sql`(${t.customerBy} is null) = (${t.customerOn} is null) and (${t.customerBy} is null or (${t.useAsIsQty} > 0 and length(${t.customerBy}) between 2 and 120))`),
  check('work_order_qc_decisions_figures', sql`${t.seq} > 0 and ${t.quantity} > 0 and ${t.sortedQty} >= 0 and ${t.useAsIsQty} >= 0 and ${t.reworkQty} >= 0 and ${t.scrapQty} >= 0
		and ${t.sortedQty} + ${t.useAsIsQty} + ${t.reworkQty} + ${t.scrapQty} = ${t.quantity}
		and (${t.useAsIsQty} = 0 or ${t.concession} is not null)`),
  check('work_order_qc_decisions_scrap_final', sql`${t.scrapFinalQty} >= 0 and ${t.scrapFinalQty} <= ${t.scrapQty}`),
  check('work_order_qc_decisions_shortage', sql`(${t.shortage} is null or (${t.scrapQty} > 0 and ${t.settledAt} is not null))
		and (${t.shortage} is null or ${t.shortage} in ('make_up', 'close_short'))
		and ((${t.shortage} = 'make_up') = (${t.makeUpWoId} is not null))
		and ((${t.shortage} = 'close_short') = (${t.shortReasonId} is not null))`),
  check('work_order_qc_decisions_texts', sql`(${t.concession} is null or length(${t.concession}) between 3 and 500)
		and (${t.note} is null or length(${t.note}) <= 500) and (${t.shortNote} is null or length(${t.shortNote}) <= 500)
		and (${t.cancelReason} is null or length(${t.cancelReason}) <= 500)`),
  foreignKey({ name: 'work_order_qc_decisions_run_fk', columns: [t.tenantId, t.runId], foreignColumns: [workOrderRuns.tenantId, workOrderRuns.id] }).onDelete('cascade'),
  foreignKey({ name: 'work_order_qc_decisions_wo_fk', columns: [t.tenantId, t.woId], foreignColumns: [workOrders.tenantId, workOrders.id] }).onDelete('cascade'),
  foreignKey({ name: 'work_order_qc_decisions_output_fk', columns: [t.tenantId, t.outputId], foreignColumns: [workOrderOutputs.tenantId, workOrderOutputs.id] }).onDelete('cascade'),
  foreignKey({ name: 'work_order_qc_decisions_cause_fk', columns: [t.tenantId, t.causeId], foreignColumns: [reasons.tenantId, reasons.id] }),
  foreignKey({ name: 'work_order_qc_decisions_short_reason_fk', columns: [t.tenantId, t.shortReasonId], foreignColumns: [reasons.tenantId, reasons.id] }),
  foreignKey({ name: 'work_order_qc_decisions_make_up_fk', columns: [t.tenantId, t.makeUpWoId], foreignColumns: [workOrders.tenantId, workOrders.id] }),
  index('work_order_qc_decisions_run_fk_idx').on(t.tenantId, t.runId),
  index('work_order_qc_decisions_wo_fk_idx').on(t.tenantId, t.woId),
  index('work_order_qc_decisions_output_fk_idx').on(t.tenantId, t.outputId),
  index('work_order_qc_decisions_cause_fk_idx').on(t.tenantId, t.causeId),
  index('work_order_qc_decisions_short_reason_fk_idx').on(t.tenantId, t.shortReasonId),
  index('work_order_qc_decisions_make_up_fk_idx').on(t.tenantId, t.makeUpWoId),
]);

/**
 * Planned maintenance of a machine (migration 0362; the architecture flow, APS: "cannot schedule during planned
 * maintenance", maintenance_logs block slot): a time kept for it, what is to be done, then done (what was done) or
 * cancelled (why). While planned its time is taken on the Shop Floor: no card is placed over it. A machine with a card
 * placed then is not planned over it: the card is taken off first
 */
export const machineMaintenance = pgTable('machine_maintenance', {
  id: uuid('id').primaryKey().defaultRandom(),
  tenantId: uuid('tenant_id').notNull().references(() => tenants.id),
  machineId: uuid('machine_id').notNull(),
  startsAt: timestamp('starts_at', { withTimezone: true }).notNull(),
  endsAt: timestamp('ends_at', { withTimezone: true }).notNull(),
  work: text('work').notNull(),
  /** planned / done / cancelled */
  status: text('status').notNull().default('planned'),
  /** Done: what was done; cancelled: why */
  note: text('note'),
  closedAt: timestamp('closed_at', { withTimezone: true }),
  closedBy: uuid('closed_by'),
  createdBy: uuid('created_by'),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
}, (t) => [
  unique('machine_maintenance_tenant_id').on(t.tenantId, t.id),
  check('machine_maintenance_time', sql`${t.endsAt} > ${t.startsAt}`),
  check('machine_maintenance_status', sql`${t.status} in ('planned', 'done', 'cancelled') and (${t.status} = 'planned') = (${t.closedAt} is null)`),
  check('machine_maintenance_texts', sql`length(btrim(${t.work})) between 1 and 500 and (${t.note} is null or length(${t.note}) <= 500)`),
  foreignKey({ name: 'machine_maintenance_machine_fk', columns: [t.tenantId, t.machineId], foreignColumns: [machines.tenantId, machines.id] }),
  index('machine_maintenance_machine_fk_idx').on(t.tenantId, t.machineId, t.startsAt),
]);

/**
 * A machine breakdown (manufacturing step 11, migration 0339; the 40-page PDF pages 14, 35): a document MDT-YYYY-####
 * on a machine, open → under repair → tested → released → closed (cancelled from open with why). While it is not
 * released the machine takes no new card on the Shop Floor and no start or resume; the operation running on it is
 * paused with the entry's reason. While open or under repair the operation's remaining input may go to job work (its job
 * work orders name it). Released: the run's first sheet is asked again. Its figures as at the stop: the operation's good
 * output and what waited for QC
 */
export const machineDowntimes = pgTable('machine_downtimes', {
  id: uuid('id').primaryKey(),
  tenantId: uuid('tenant_id').notNull().references(() => tenants.id),
  plantId: uuid('plant_id').notNull(),
  machineId: uuid('machine_id').notNull(),
  /** The operation it stopped (none: the machine was idle) */
  woId: uuid('wo_id'),
  seq: integer('seq'),
  runId: uuid('run_id'),
  reasonId: uuid('reason_id').notNull(),
  fault: text('fault'),
  lastGood: integer('last_good').notNull().default(0),
  awaitingQc: integer('awaiting_qc').notNull().default(0),
  startedAt: timestamp('started_at', { withTimezone: true }).notNull().defaultNow(),
  repairNote: text('repair_note'),
  repairAt: timestamp('repair_at', { withTimezone: true }),
  testNote: text('test_note'),
  testedAt: timestamp('tested_at', { withTimezone: true }),
  releasedAt: timestamp('released_at', { withTimezone: true }),
  closedAt: timestamp('closed_at', { withTimezone: true }),
  createdBy: uuid('created_by'),
}, (t) => [
  unique('machine_downtimes_tenant_id').on(t.tenantId, t.id),
  check('machine_downtimes_figures', sql`${t.lastGood} >= 0 and ${t.awaitingQc} >= 0 and (${t.woId} is null) = (${t.seq} is null)`),
  check('machine_downtimes_texts', sql`(${t.fault} is null or length(${t.fault}) <= 500) and (${t.repairNote} is null or length(${t.repairNote}) <= 500) and (${t.testNote} is null or length(${t.testNote}) <= 500)`),
  foreignKey({ name: 'machine_downtimes_doc_fk', columns: [t.tenantId, t.id], foreignColumns: [documents.tenantId, documents.id] }),
  foreignKey({ name: 'machine_downtimes_plant_fk', columns: [t.tenantId, t.plantId], foreignColumns: [plants.tenantId, plants.id] }),
  foreignKey({ name: 'machine_downtimes_machine_fk', columns: [t.tenantId, t.machineId], foreignColumns: [machines.tenantId, machines.id] }),
  foreignKey({ name: 'machine_downtimes_wo_fk', columns: [t.tenantId, t.woId], foreignColumns: [workOrders.tenantId, workOrders.id] }),
  foreignKey({ name: 'machine_downtimes_run_fk', columns: [t.tenantId, t.runId], foreignColumns: [workOrderRuns.tenantId, workOrderRuns.id] }),
  foreignKey({ name: 'machine_downtimes_reason_fk', columns: [t.tenantId, t.reasonId], foreignColumns: [reasons.tenantId, reasons.id] }),
  index('machine_downtimes_plant_fk_idx').on(t.tenantId, t.plantId),
  index('machine_downtimes_machine_fk_idx').on(t.tenantId, t.machineId),
  index('machine_downtimes_wo_fk_idx').on(t.tenantId, t.woId),
  index('machine_downtimes_run_fk_idx').on(t.tenantId, t.runId),
  index('machine_downtimes_reason_fk_idx').on(t.tenantId, t.reasonId),
  index('machine_downtimes_machine_open').on(t.machineId).where(sql`${t.releasedAt} is null`),
]);

/**
 * A job work order (manufacturing step 10, migration 0339; the 40-page PDF pages 13-14, tests 30, 34, 35): a document
 * JWO-YYYY-#### for one operation of a work order at a job worker (an outside machine of the Machines master, with its
 * supplier), for a quantity of the operation's input up to what is still to run. From the plan (the card placed
 * outside on the Shop Floor) or from a machine breakdown (its downtime entry). draft → sent (the challan: what of
 * the operation's store material goes with it moves from work in process to the job worker's place; its tools are
 * issued to it; the operation's run starts at the job worker when it is placed there) → closed (nothing outside, its
 * receipts through QC, unused material back). A draft is cancelled with why. Receipts are the operation's output
 * entries naming it: good and the job worker's waste; each passes QC before it goes on. No rate (no cost for now)
 */
export const jobWorkOrders = pgTable('job_work_orders', {
  id: uuid('id').primaryKey(),
  tenantId: uuid('tenant_id').notNull().references(() => tenants.id),
  plantId: uuid('plant_id').notNull(),
  woId: uuid('wo_id').notNull(),
  seq: integer('seq').notNull(),
  source: text('source').notNull(),
  downtimeId: uuid('downtime_id'),
  machineId: uuid('machine_id').notNull(),
  supplierId: uuid('supplier_id').notNull(),
  /** Another job worker than the card's, with why */
  changeReason: text('change_reason'),
  quantity: numeric('quantity', { precision: 18, scale: 3 }).notNull(),
  expectedReturn: date('expected_return', { mode: 'string' }).notNull(),
  /** Who accounts for the waste at the job worker (PDF page 13 step 01) */
  wasteBy: text('waste_by').notNull().default('job_worker'),
  vehicle: text('vehicle'),
  transporter: text('transporter'),
  ewayBill: text('eway_bill'),
  note: text('note'),
  /** Set when it is sent: the job worker's place, the run */
  locationId: uuid('location_id'),
  runId: uuid('run_id'),
  sentAt: timestamp('sent_at', { withTimezone: true }),
  sentBy: uuid('sent_by'),
  closedAt: timestamp('closed_at', { withTimezone: true }),
  closedBy: uuid('closed_by'),
  closeNote: text('close_note'),
  /** Its goods go from the job worker of this order, not from us (0377); and of what stayed there on this one, what was brought here instead */
  fromJwoId: uuid('from_jwo_id'),
  cameHereQty: integer('came_here_qty').notNull().default(0),
  createdBy: uuid('created_by'),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
}, (t) => [
  check('job_work_orders_handover', sql`${t.cameHereQty} >= 0 and (${t.fromJwoId} is null or ${t.fromJwoId} <> ${t.id})`),
  foreignKey({ name: 'job_work_orders_from_fk', columns: [t.tenantId, t.fromJwoId], foreignColumns: [t.tenantId, t.id] }),
  index('job_work_orders_from_fk_idx').on(t.tenantId, t.fromJwoId),
  unique('job_work_orders_tenant_id').on(t.tenantId, t.id),
  check('job_work_orders_figures', sql`${t.seq} > 0 and ${t.quantity} > 0 and ${t.source} in ('plan', 'downtime') and (${t.source} = 'downtime') = (${t.downtimeId} is not null)
		and ${t.wasteBy} in ('job_worker', 'us') and (${t.sentAt} is null) = (${t.locationId} is null)`),
  check('job_work_orders_texts', sql`(${t.vehicle} is null or length(${t.vehicle}) <= 60) and (${t.transporter} is null or length(${t.transporter}) <= 120) and (${t.ewayBill} is null or length(${t.ewayBill}) <= 30)
		and (${t.note} is null or length(${t.note}) <= 500) and (${t.closeNote} is null or length(${t.closeNote}) <= 500) and (${t.changeReason} is null or length(${t.changeReason}) <= 500)`),
  foreignKey({ name: 'job_work_orders_doc_fk', columns: [t.tenantId, t.id], foreignColumns: [documents.tenantId, documents.id] }),
  foreignKey({ name: 'job_work_orders_plant_fk', columns: [t.tenantId, t.plantId], foreignColumns: [plants.tenantId, plants.id] }),
  foreignKey({ name: 'job_work_orders_wo_fk', columns: [t.tenantId, t.woId], foreignColumns: [workOrders.tenantId, workOrders.id] }),
  foreignKey({ name: 'job_work_orders_downtime_fk', columns: [t.tenantId, t.downtimeId], foreignColumns: [machineDowntimes.tenantId, machineDowntimes.id] }),
  foreignKey({ name: 'job_work_orders_machine_fk', columns: [t.tenantId, t.machineId], foreignColumns: [machines.tenantId, machines.id] }),
  foreignKey({ name: 'job_work_orders_supplier_fk', columns: [t.tenantId, t.supplierId], foreignColumns: [suppliers.tenantId, suppliers.id] }),
  foreignKey({ name: 'job_work_orders_location_fk', columns: [t.tenantId, t.locationId], foreignColumns: [storageLocations.tenantId, storageLocations.id] }),
  foreignKey({ name: 'job_work_orders_run_fk', columns: [t.tenantId, t.runId], foreignColumns: [workOrderRuns.tenantId, workOrderRuns.id] }),
  index('job_work_orders_plant_fk_idx').on(t.tenantId, t.plantId),
  index('job_work_orders_wo_fk_idx').on(t.tenantId, t.woId),
  index('job_work_orders_downtime_fk_idx').on(t.tenantId, t.downtimeId),
  index('job_work_orders_machine_fk_idx').on(t.tenantId, t.machineId),
  index('job_work_orders_supplier_fk_idx').on(t.tenantId, t.supplierId),
  index('job_work_orders_location_fk_idx').on(t.tenantId, t.locationId),
  index('job_work_orders_run_fk_idx').on(t.tenantId, t.runId),
]);

/** What of an operation's store material went with a job work order (its challan lines), and what came back unused at its close */
export const jobWorkOrderMaterials = pgTable('job_work_order_materials', {
  id: uuid('id').primaryKey().defaultRandom(),
  tenantId: uuid('tenant_id').notNull().references(() => tenants.id),
  jwoId: uuid('jwo_id').notNull(),
  mrLineId: uuid('mr_line_id').notNull(),
  itemId: uuid('item_id').notNull(),
  quantity: numeric('quantity', { precision: 18, scale: 3 }).notNull(),
  uom: text('uom').notNull(),
  sendDocId: uuid('send_doc_id').notNull(),
  backQty: numeric('back_qty', { precision: 18, scale: 3 }).notNull().default('0'),
  backDocId: uuid('back_doc_id'),
  /** Where it went from: the job's work in process (issued to the job before), the store (straight to the job worker on the challan: owner 2026-12-25), or the production floor (a floor item: adhesive) */
  source: text('source').notNull().default('wip'),
}, (t) => [
  unique('job_work_order_materials_tenant_id').on(t.tenantId, t.id),
  check('job_work_order_materials_figures', sql`${t.quantity} > 0 and ${t.backQty} >= 0 and ${t.backQty} <= ${t.quantity}`),
  check('job_work_order_materials_source', sql`${t.source} in ('wip', 'floor', 'store')`),
  foreignKey({ name: 'job_work_order_materials_jwo_fk', columns: [t.tenantId, t.jwoId], foreignColumns: [jobWorkOrders.tenantId, jobWorkOrders.id] }).onDelete('cascade'),
  foreignKey({ name: 'job_work_order_materials_mr_line_fk', columns: [t.tenantId, t.mrLineId], foreignColumns: [mrLines.tenantId, mrLines.id] }),
  foreignKey({ name: 'job_work_order_materials_item_fk', columns: [t.tenantId, t.itemId], foreignColumns: [items.tenantId, items.id] }),
  foreignKey({ name: 'job_work_order_materials_send_doc_fk', columns: [t.tenantId, t.sendDocId], foreignColumns: [materialDocuments.tenantId, materialDocuments.id] }),
  foreignKey({ name: 'job_work_order_materials_back_doc_fk', columns: [t.tenantId, t.backDocId], foreignColumns: [materialDocuments.tenantId, materialDocuments.id] }),
  index('job_work_order_materials_jwo_fk_idx').on(t.tenantId, t.jwoId),
  index('job_work_order_materials_mr_line_fk_idx').on(t.tenantId, t.mrLineId),
  index('job_work_order_materials_item_fk_idx').on(t.tenantId, t.itemId),
  index('job_work_order_materials_send_doc_fk_idx').on(t.tenantId, t.sendDocId),
  index('job_work_order_materials_back_doc_fk_idx').on(t.tenantId, t.backDocId),
]);

/**
 * More material than planned for an operation (manufacturing step 12, migration 0340; the 40-page PDF pages 23 and 26):
 * the supervisor asks it with why (the press spoiled 1,000 sheets), one with the extra-issue right approves it (its MR
 * line then asks and holds that much more) or rejects it with why. Approved for a store-issued line, its draft issue slip
 * for the store is made with it (issue_id); a floor item is used from the floor at the step as before
 */
export const workOrderExtras = pgTable('work_order_extras', {
  id: uuid('id').primaryKey().defaultRandom(),
  tenantId: uuid('tenant_id').notNull().references(() => tenants.id),
  woId: uuid('wo_id').notNull(),
  seq: integer('seq').notNull(),
  mrLineId: uuid('mr_line_id').notNull(),
  itemId: uuid('item_id').notNull(),
  /** Asked, in the item's stock unit */
  quantity: numeric('quantity', { precision: 18, scale: 3 }).notNull(),
  uom: text('uom').notNull(),
  reason: text('reason').notNull(),
  /** The output entry that spoiled it, when it was one */
  entryNo: integer('entry_no'),
  status: text('status').notNull().default('asked'),
  askedBy: uuid('asked_by'),
  askedAt: timestamp('asked_at', { withTimezone: true }).notNull().defaultNow(),
  approvedQty: numeric('approved_qty', { precision: 18, scale: 3 }),
  decidedBy: uuid('decided_by'),
  decidedAt: timestamp('decided_at', { withTimezone: true }),
  decisionNote: text('decision_note'),
  issueId: uuid('issue_id'),
}, (t) => [
  unique('work_order_extras_tenant_id').on(t.tenantId, t.id),
  check('work_order_extras_state', sql`${t.seq} > 0 and ${t.quantity} > 0 and ${t.status} in ('asked', 'approved', 'rejected')
		and (${t.status} = 'approved') = (${t.approvedQty} is not null) and (${t.approvedQty} is null or ${t.approvedQty} > 0)
		and (${t.status} = 'asked') = (${t.decidedAt} is null) and (${t.entryNo} is null or ${t.entryNo} > 0)`),
  check('work_order_extras_texts', sql`length(${t.reason}) between 5 and 500 and (${t.decisionNote} is null or length(${t.decisionNote}) <= 500)`),
  foreignKey({ name: 'work_order_extras_wo_fk', columns: [t.tenantId, t.woId], foreignColumns: [workOrders.tenantId, workOrders.id] }).onDelete('cascade'),
  foreignKey({ name: 'work_order_extras_mr_line_fk', columns: [t.tenantId, t.mrLineId], foreignColumns: [mrLines.tenantId, mrLines.id] }),
  foreignKey({ name: 'work_order_extras_item_fk', columns: [t.tenantId, t.itemId], foreignColumns: [items.tenantId, items.id] }),
  foreignKey({ name: 'work_order_extras_issue_fk', columns: [t.tenantId, t.issueId], foreignColumns: [materialIssues.tenantId, materialIssues.id] }),
  index('work_order_extras_wo_fk_idx').on(t.tenantId, t.woId),
  index('work_order_extras_mr_line_fk_idx').on(t.tenantId, t.mrLineId),
  index('work_order_extras_item_fk_idx').on(t.tenantId, t.itemId),
  index('work_order_extras_issue_fk_idx').on(t.tenantId, t.issueId),
  uniqueIndex('work_order_extras_one_asked').on(t.mrLineId).where(sql`${t.status} = 'asked'`),
]);

/**
 * A shift handover on a running operation (manufacturing step 12, migration 0340; the 40-page PDF page 29): the outgoing
 * operator's meter reading and note, the incoming operator and shift, and the unused material counted against what the
 * system says is in the job's work in process (counts: [{ mrLineId, itemId, itemName, uom, system, counted }]). Counts
 * that match hand the run over; a difference opens a discrepancy (status open) that blocks the disputed quantity until
 * one with the extra-issue right resolves it: found (nothing posted) or lost (posted as the job's consumption, apart from
 * the output entries, material_doc_id). The run's history stays; the run goes on under the incoming operator and shift
 */
export const workOrderHandovers = pgTable('work_order_handovers', {
  id: uuid('id').primaryKey().defaultRandom(),
  tenantId: uuid('tenant_id').notNull().references(() => tenants.id),
  runId: uuid('run_id').notNull(),
  woId: uuid('wo_id').notNull(),
  seq: integer('seq').notNull(),
  fromOperatorId: uuid('from_operator_id'),
  toOperatorId: uuid('to_operator_id').notNull(),
  fromShiftId: uuid('from_shift_id'),
  toShiftId: uuid('to_shift_id'),
  meterReading: text('meter_reading'),
  note: text('note'),
  counts: jsonb('counts').notNull(),
  status: text('status').notNull(),
  resolution: text('resolution'),
  resolveNote: text('resolve_note'),
  resolvedBy: uuid('resolved_by'),
  resolvedAt: timestamp('resolved_at', { withTimezone: true }),
  materialDocId: uuid('material_doc_id'),
  createdBy: uuid('created_by'),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
}, (t) => [
  unique('work_order_handovers_tenant_id').on(t.tenantId, t.id),
  check('work_order_handovers_state', sql`${t.seq} > 0 and ${t.status} in ('matched', 'open', 'resolved')
		and (${t.status} = 'resolved') = (${t.resolvedAt} is not null) and (${t.resolution} is null or ${t.resolution} in ('found', 'lost'))
		and (${t.status} = 'resolved') = (${t.resolution} is not null)`),
  check('work_order_handovers_texts', sql`(${t.meterReading} is null or length(${t.meterReading}) <= 60) and (${t.note} is null or length(${t.note}) <= 500)
		and (${t.resolveNote} is null or length(${t.resolveNote}) <= 500)`),
  foreignKey({ name: 'work_order_handovers_run_fk', columns: [t.tenantId, t.runId], foreignColumns: [workOrderRuns.tenantId, workOrderRuns.id] }).onDelete('cascade'),
  foreignKey({ name: 'work_order_handovers_wo_fk', columns: [t.tenantId, t.woId], foreignColumns: [workOrders.tenantId, workOrders.id] }).onDelete('cascade'),
  foreignKey({ name: 'work_order_handovers_from_operator_fk', columns: [t.tenantId, t.fromOperatorId], foreignColumns: [floorPeople.tenantId, floorPeople.id] }),
  foreignKey({ name: 'work_order_handovers_to_operator_fk', columns: [t.tenantId, t.toOperatorId], foreignColumns: [floorPeople.tenantId, floorPeople.id] }),
  foreignKey({ name: 'work_order_handovers_from_shift_fk', columns: [t.tenantId, t.fromShiftId], foreignColumns: [shifts.tenantId, shifts.id] }),
  foreignKey({ name: 'work_order_handovers_to_shift_fk', columns: [t.tenantId, t.toShiftId], foreignColumns: [shifts.tenantId, shifts.id] }),
  foreignKey({ name: 'work_order_handovers_material_doc_fk', columns: [t.tenantId, t.materialDocId], foreignColumns: [materialDocuments.tenantId, materialDocuments.id] }),
  index('work_order_handovers_run_fk_idx').on(t.tenantId, t.runId),
  index('work_order_handovers_wo_fk_idx').on(t.tenantId, t.woId),
  index('work_order_handovers_from_operator_fk_idx').on(t.tenantId, t.fromOperatorId),
  index('work_order_handovers_to_operator_fk_idx').on(t.tenantId, t.toOperatorId),
  index('work_order_handovers_from_shift_fk_idx').on(t.tenantId, t.fromShiftId),
  index('work_order_handovers_to_shift_fk_idx').on(t.tenantId, t.toShiftId),
  index('work_order_handovers_material_doc_fk_idx').on(t.tenantId, t.materialDocId),
]);

/**
 * A finished goods receipt (manufacturing step 13, migration 0341; doc type FGR, FGR-YYYY-####): pieces of a work order's
 * last operation (what QC accepted under lot QC, else its good output) into the plant's finished goods store as its
 * orders' stock (sales order stock), split over the Job Sheet's rows by their UPS, batch = the work order's number;
 * quality stock waiting for Final QC (setting manufacturing.final_qc), else usable. posted → checked (Final QC: accepted
 * usable, rejected to quarantine as blocked, with why) or cancelled while untouched (its posting reversed)
 */
export const workOrderReceipts = pgTable('work_order_receipts', {
  id: uuid('id').primaryKey(),
  tenantId: uuid('tenant_id').notNull().references(() => tenants.id),
  plantId: uuid('plant_id').notNull(),
  woId: uuid('wo_id').notNull(),
  seq: integer('seq').notNull(),
  quantity: integer('quantity').notNull(),
  postingDate: date('posting_date').notNull(),
  /** Its value a piece: the job's material used so far, less what earlier receipts took, over these pieces */
  rate: numeric('rate', { precision: 18, scale: 6 }).notNull(),
  waitsQc: boolean('waits_qc').notNull(),
  materialDocId: uuid('material_doc_id').notNull(),
  qcDocId: uuid('qc_doc_id'),
  qcAt: timestamp('qc_at', { withTimezone: true }),
  qcBy: uuid('qc_by'),
  qcNote: text('qc_note'),
  reversalDocId: uuid('reversal_doc_id'),
  createdBy: uuid('created_by'),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
}, (t) => [
  unique('work_order_receipts_tenant_id').on(t.tenantId, t.id),
  check('work_order_receipts_figures', sql`${t.seq} > 0 and ${t.quantity} > 0 and ${t.rate} >= 0 and (${t.qcNote} is null or length(${t.qcNote}) <= 500)`),
  foreignKey({ name: 'work_order_receipts_doc_fk', columns: [t.tenantId, t.id], foreignColumns: [documents.tenantId, documents.id] }),
  foreignKey({ name: 'work_order_receipts_plant_fk', columns: [t.tenantId, t.plantId], foreignColumns: [plants.tenantId, plants.id] }),
  foreignKey({ name: 'work_order_receipts_wo_fk', columns: [t.tenantId, t.woId], foreignColumns: [workOrders.tenantId, workOrders.id] }),
  foreignKey({ name: 'work_order_receipts_material_doc_fk', columns: [t.tenantId, t.materialDocId], foreignColumns: [materialDocuments.tenantId, materialDocuments.id] }),
  foreignKey({ name: 'work_order_receipts_qc_doc_fk', columns: [t.tenantId, t.qcDocId], foreignColumns: [materialDocuments.tenantId, materialDocuments.id] }),
  foreignKey({ name: 'work_order_receipts_reversal_doc_fk', columns: [t.tenantId, t.reversalDocId], foreignColumns: [materialDocuments.tenantId, materialDocuments.id] }),
  index('work_order_receipts_plant_fk_idx').on(t.tenantId, t.plantId),
  index('work_order_receipts_wo_fk_idx').on(t.tenantId, t.woId),
  index('work_order_receipts_material_doc_fk_idx').on(t.tenantId, t.materialDocId),
  index('work_order_receipts_qc_doc_fk_idx').on(t.tenantId, t.qcDocId),
  index('work_order_receipts_reversal_doc_fk_idx').on(t.tenantId, t.reversalDocId),
]);

/** A receipt's pieces for one order (a Job Sheet row's): its finished goods item, batch, and what Final QC decided */
export const workOrderReceiptLines = pgTable('work_order_receipt_lines', {
  id: uuid('id').primaryKey().defaultRandom(),
  tenantId: uuid('tenant_id').notNull().references(() => tenants.id),
  receiptId: uuid('receipt_id').notNull(),
  lineNo: integer('line_no').notNull(),
  orderId: uuid('order_id').notNull(),
  itemId: uuid('item_id').notNull(),
  batch: text('batch').notNull(),
  quantity: integer('quantity').notNull(),
  accepted: integer('accepted'),
  rejected: integer('rejected'),
  rejectReason: text('reject_reason'),
  /** Its Final QC check list as marked (0376): the list's name and version, each point with its value and pass */
  qcTemplateName: text('qc_template_name'),
  qcTemplateVersion: integer('qc_template_version'),
  qcPoints: jsonb('qc_points').$type<QcPointMark[]>(),
}, (t) => [
  unique('work_order_receipt_lines_tenant_id').on(t.tenantId, t.id),
  uniqueIndex('work_order_receipt_lines_no').on(t.receiptId, t.lineNo),
  check('work_order_receipt_lines_figures', sql`${t.lineNo} > 0 and ${t.quantity} > 0 and (${t.accepted} is null) = (${t.rejected} is null)
		and (${t.accepted} is null or (${t.accepted} >= 0 and ${t.rejected} >= 0 and ${t.accepted} + ${t.rejected} = ${t.quantity}))
		and (${t.rejectReason} is null or length(${t.rejectReason}) between 5 and 500)`),
  check('work_order_receipt_lines_points', sql`(${t.qcPoints} is null) = (${t.qcTemplateName} is null) and (${t.qcPoints} is null or ${t.accepted} is not null)`),
  foreignKey({ name: 'work_order_receipt_lines_receipt_fk', columns: [t.tenantId, t.receiptId], foreignColumns: [workOrderReceipts.tenantId, workOrderReceipts.id] }).onDelete('cascade'),
  foreignKey({ name: 'work_order_receipt_lines_order_fk', columns: [t.tenantId, t.orderId], foreignColumns: [ordersReceived.tenantId, ordersReceived.id] }),
  foreignKey({ name: 'work_order_receipt_lines_item_fk', columns: [t.tenantId, t.itemId], foreignColumns: [items.tenantId, items.id] }),
  index('work_order_receipt_lines_receipt_fk_idx').on(t.tenantId, t.receiptId),
  index('work_order_receipt_lines_order_fk_idx').on(t.tenantId, t.orderId),
  index('work_order_receipt_lines_item_fk_idx').on(t.tenantId, t.itemId),
]);

/**
 * What goes with a draft job work order, as chosen on it (owner 2026-12-25: "give them the option to send that
 * material, tools and other things"): a material line of its operation's MR or one of the operation's tools, sent or
 * not (not: why, the job worker uses its own) and, for material, how much (none given: its share). No row: the default
 * (store material and tools go, floor items stay)
 */
export const jobWorkOrderChoices = pgTable('job_work_order_choices', {
  id: uuid('id').primaryKey().defaultRandom(),
  tenantId: uuid('tenant_id').notNull().references(() => tenants.id),
  jwoId: uuid('jwo_id').notNull(),
  kind: text('kind').notNull(),
  mrLineId: uuid('mr_line_id'),
  toolId: uuid('tool_id'),
  send: boolean('send').notNull(),
  quantity: numeric('quantity', { precision: 18, scale: 3 }),
  reason: text('reason'),
}, (t) => [
  unique('job_work_order_choices_tenant_id').on(t.tenantId, t.id),
  check('job_work_order_choices_kind', sql`(${t.kind} = 'material' and ${t.mrLineId} is not null and ${t.toolId} is null) or (${t.kind} = 'tool' and ${t.toolId} is not null and ${t.mrLineId} is null and ${t.quantity} is null)`),
  check('job_work_order_choices_quantity', sql`${t.quantity} is null or ${t.quantity} >= 0`),
  uniqueIndex('job_work_order_choices_line').on(t.tenantId, t.jwoId, t.mrLineId),
  uniqueIndex('job_work_order_choices_tool').on(t.tenantId, t.jwoId, t.toolId),
  foreignKey({ name: 'job_work_order_choices_jwo_fk', columns: [t.tenantId, t.jwoId], foreignColumns: [jobWorkOrders.tenantId, jobWorkOrders.id] }).onDelete('cascade'),
  foreignKey({ name: 'job_work_order_choices_mr_line_fk', columns: [t.tenantId, t.mrLineId], foreignColumns: [mrLines.tenantId, mrLines.id] }),
  foreignKey({ name: 'job_work_order_choices_tool_fk', columns: [t.tenantId, t.toolId], foreignColumns: [tools.tenantId, tools.id] }),
  index('job_work_order_choices_jwo_fk_idx').on(t.tenantId, t.jwoId),
  index('job_work_order_choices_mr_line_fk_idx').on(t.tenantId, t.mrLineId),
  index('job_work_order_choices_tool_fk_idx').on(t.tenantId, t.toolId),
]);

/**
 * The tools that went with a sent job work order: each back (OK or damaged, to inspection), or handed over to the next
 * job work order of the same operation at the same job worker (it stays there). It closes once each is back or handed over
 */
export const jobWorkOrderTools = pgTable('job_work_order_tools', {
  id: uuid('id').primaryKey().defaultRandom(),
  tenantId: uuid('tenant_id').notNull().references(() => tenants.id),
  jwoId: uuid('jwo_id').notNull(),
  toolId: uuid('tool_id').notNull(),
  sentAt: timestamp('sent_at', { withTimezone: true }).notNull().defaultNow(),
  /** Already at the job worker on that job work order when this one went (taken over from it) */
  fromJwoId: uuid('from_jwo_id'),
  handedToJwoId: uuid('handed_to_jwo_id'),
  backAt: timestamp('back_at', { withTimezone: true }),
  backBy: uuid('back_by'),
  damaged: boolean('damaged').notNull().default(false),
  backNote: text('back_note'),
  /** It was issued to the operation's run on the floor already (a breakdown): back, it is with the run again */
  fromRun: boolean('from_run').notNull().default(false),
}, (t) => [
  unique('job_work_order_tools_tenant_id').on(t.tenantId, t.id),
  uniqueIndex('job_work_order_tools_one').on(t.tenantId, t.jwoId, t.toolId),
  check('job_work_order_tools_end', sql`${t.backAt} is null or ${t.handedToJwoId} is null`),
  foreignKey({ name: 'job_work_order_tools_jwo_fk', columns: [t.tenantId, t.jwoId], foreignColumns: [jobWorkOrders.tenantId, jobWorkOrders.id] }).onDelete('cascade'),
  foreignKey({ name: 'job_work_order_tools_tool_fk', columns: [t.tenantId, t.toolId], foreignColumns: [tools.tenantId, tools.id] }),
  foreignKey({ name: 'job_work_order_tools_from_fk', columns: [t.tenantId, t.fromJwoId], foreignColumns: [jobWorkOrders.tenantId, jobWorkOrders.id] }),
  foreignKey({ name: 'job_work_order_tools_handed_fk', columns: [t.tenantId, t.handedToJwoId], foreignColumns: [jobWorkOrders.tenantId, jobWorkOrders.id] }),
  index('job_work_order_tools_jwo_fk_idx').on(t.tenantId, t.jwoId),
  index('job_work_order_tools_tool_fk_idx').on(t.tenantId, t.toolId),
  index('job_work_order_tools_from_fk_idx').on(t.tenantId, t.fromJwoId),
  index('job_work_order_tools_handed_fk_idx').on(t.tenantId, t.handedToJwoId),
]);

/**
 * Other things on a job work order's challan (owner 2026-12-25): an approved sample, a printed proof, a reference
 * carton, an instruction sheet. One that must come back is back in full, or kept by the job worker with why, before it closes
 */
export const jobWorkOrderItems = pgTable('job_work_order_items', {
  id: uuid('id').primaryKey().defaultRandom(),
  tenantId: uuid('tenant_id').notNull().references(() => tenants.id),
  jwoId: uuid('jwo_id').notNull(),
  lineNo: integer('line_no').notNull(),
  description: text('description').notNull(),
  quantity: numeric('quantity', { precision: 18, scale: 3 }).notNull(),
  unit: text('unit').notNull(),
  mustReturn: boolean('must_return').notNull(),
  backQty: numeric('back_qty', { precision: 18, scale: 3 }).notNull().default('0'),
  backAt: timestamp('back_at', { withTimezone: true }),
  keptReason: text('kept_reason'),
  keptAt: timestamp('kept_at', { withTimezone: true }),
  note: text('note'),
}, (t) => [
  unique('job_work_order_items_tenant_id').on(t.tenantId, t.id),
  uniqueIndex('job_work_order_items_line').on(t.tenantId, t.jwoId, t.lineNo),
  check('job_work_order_items_figures', sql`${t.quantity} > 0 and ${t.backQty} >= 0 and ${t.backQty} <= ${t.quantity}`),
  foreignKey({ name: 'job_work_order_items_jwo_fk', columns: [t.tenantId, t.jwoId], foreignColumns: [jobWorkOrders.tenantId, jobWorkOrders.id] }).onDelete('cascade'),
  index('job_work_order_items_jwo_fk_idx').on(t.tenantId, t.jwoId),
]);

/**
 * An operator's personal phone link (owner 2026-12-26): one live link an employee, always showing the job given to them.
 * Only its SHA-256 is kept (the link itself is made again from its id and the server's secret); stopped for a lost phone
 */
export const operatorLinks = pgTable('operator_links', {
  id: uuid('id').primaryKey().defaultRandom(),
  tenantId: uuid('tenant_id').notNull().references(() => tenants.id),
  personId: uuid('person_id').notNull(),
  tokenHash: text('token_hash').notNull(),
  createdBy: uuid('created_by'),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  /** When it was sent on WhatsApp (asked to be): the next job needs no new message */
  sentAt: timestamp('sent_at', { withTimezone: true }),
  openedAt: timestamp('opened_at', { withTimezone: true }),
  /** It opens nothing after this (0376; a setting's days from its last send or copy); none: until stopped */
  expiresAt: timestamp('expires_at', { withTimezone: true }),
  revokedAt: timestamp('revoked_at', { withTimezone: true }),
  revokedBy: uuid('revoked_by'),
}, (t) => [
  unique('operator_links_tenant_id').on(t.tenantId, t.id),
  foreignKey({ name: 'operator_links_person_fk', columns: [t.tenantId, t.personId], foreignColumns: [floorPeople.tenantId, floorPeople.id] }),
  uniqueIndex('operator_links_token').on(t.tokenHash),
  uniqueIndex('operator_links_one_live').on(t.tenantId, t.personId).where(sql`${t.revokedAt} is null`),
  index('operator_links_person_fk_idx').on(t.tenantId, t.personId),
]);

/** An operation given to an operator before it starts (Send to operator); once it runs, its run names who runs it */
export const operatorJobs = pgTable('operator_jobs', {
  id: uuid('id').primaryKey().defaultRandom(),
  tenantId: uuid('tenant_id').notNull().references(() => tenants.id),
  woId: uuid('wo_id').notNull(),
  seq: integer('seq').notNull(),
  personId: uuid('person_id').notNull(),
  assignedBy: uuid('assigned_by'),
  assignedAt: timestamp('assigned_at', { withTimezone: true }).notNull().defaultNow(),
  endedAt: timestamp('ended_at', { withTimezone: true }),
}, (t) => [
  unique('operator_jobs_tenant_id').on(t.tenantId, t.id),
  check('operator_jobs_seq', sql`${t.seq} > 0`),
  foreignKey({ name: 'operator_jobs_wo_fk', columns: [t.tenantId, t.woId], foreignColumns: [workOrders.tenantId, workOrders.id] }).onDelete('cascade'),
  foreignKey({ name: 'operator_jobs_person_fk', columns: [t.tenantId, t.personId], foreignColumns: [floorPeople.tenantId, floorPeople.id] }),
  uniqueIndex('operator_jobs_one_live').on(t.woId, t.seq).where(sql`${t.endedAt} is null`),
  index('operator_jobs_wo_fk_idx').on(t.tenantId, t.woId),
  index('operator_jobs_person_fk_idx').on(t.tenantId, t.personId),
]);

/**
 * What an operator told from the phone that the supervisor (or QC) sees and answers: the first sheet as they checked it,
 * the machine broken, a plate / die / block problem, material left over at the finish; each with its photo when taken
 */
export const operatorReports = pgTable('operator_reports', {
  id: uuid('id').primaryKey().defaultRandom(),
  tenantId: uuid('tenant_id').notNull().references(() => tenants.id),
  woId: uuid('wo_id').notNull(),
  seq: integer('seq').notNull(),
  personId: uuid('person_id').notNull(),
  kind: text('kind').notNull(),
  /** open; new_needed: the tool is damaged, a new one is being made; done: answered */
  status: text('status').notNull().default('open'),
  result: text('result'),
  points: jsonb('points').notNull().default(sql`'[]'::jsonb`),
  photoFileId: uuid('photo_file_id'),
  toolId: uuid('tool_id'),
  mrLineId: uuid('mr_line_id'),
  quantity: numeric('quantity', { precision: 18, scale: 3 }),
  note: text('note'),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  answeredBy: uuid('answered_by'),
  answeredAt: timestamp('answered_at', { withTimezone: true }),
}, (t) => [
  unique('operator_reports_tenant_id').on(t.tenantId, t.id),
  check('operator_reports_kind', sql`${t.kind} in ('first_sheet', 'machine', 'tool', 'left_over') and ${t.seq} > 0`),
  check('operator_reports_status', sql`${t.status} in ('open', 'new_needed', 'done')`),
  check('operator_reports_result', sql`(${t.kind} = 'first_sheet') = (${t.result} is not null) and (${t.result} is null or ${t.result} in ('approved', 'rejected'))`),
  check('operator_reports_left', sql`(${t.kind} = 'left_over') = (${t.mrLineId} is not null and ${t.quantity} is not null) and (${t.quantity} is null or ${t.quantity} > 0)`),
  check('operator_reports_note', sql`${t.note} is null or length(${t.note}) <= 500`),
  foreignKey({ name: 'operator_reports_wo_fk', columns: [t.tenantId, t.woId], foreignColumns: [workOrders.tenantId, workOrders.id] }).onDelete('cascade'),
  foreignKey({ name: 'operator_reports_person_fk', columns: [t.tenantId, t.personId], foreignColumns: [floorPeople.tenantId, floorPeople.id] }),
  foreignKey({ name: 'operator_reports_tool_fk', columns: [t.tenantId, t.toolId], foreignColumns: [tools.tenantId, tools.id] }),
  foreignKey({ name: 'operator_reports_mr_line_fk', columns: [t.tenantId, t.mrLineId], foreignColumns: [mrLines.tenantId, mrLines.id] }),
  index('operator_reports_wo_fk_idx').on(t.tenantId, t.woId),
  index('operator_reports_person_fk_idx').on(t.tenantId, t.personId),
  index('operator_reports_tool_fk_idx').on(t.tenantId, t.toolId),
  index('operator_reports_mr_line_fk_idx').on(t.tenantId, t.mrLineId),
]);

/**
 * What was decided on finished goods in quarantine (owner 2026-12-26: a customer's return, Final QC's rejects): one lot
 * (its order, item, batch and place) split into good again (released to the finished goods store), rework (kept aside
 * until its result: good and scrap) and scrap (written off, with a reason). Cancelled with why: its postings reversed
 */
export const fgDecisions = pgTable('fg_decisions', {
  id: uuid('id').primaryKey(),
  tenantId: uuid('tenant_id').notNull().references(() => tenants.id),
  plantId: uuid('plant_id').notNull(),
  orderId: uuid('order_id').notNull(),
  itemId: uuid('item_id').notNull(),
  storageLocationId: uuid('storage_location_id').notNull(),
  /** The work order's number the pieces were made on */
  batch: text('batch').notNull(),
  goodQty: integer('good_qty').notNull().default(0),
  /** Faulty, and used as is (0376): why, who at the customer agreed and when */
  useAsIsQty: integer('use_as_is_qty').notNull().default(0),
  concession: text('concession'),
  customerBy: text('customer_by'),
  customerOn: date('customer_on'),
  reworkQty: integer('rework_qty').notNull().default(0),
  scrapQty: integer('scrap_qty').notNull().default(0),
  /** Why scrapped (Master › Reasons › Finished goods write-off) */
  reasonId: uuid('reason_id'),
  note: text('note'),
  /** The rework's result: good and scrap, together what went to rework */
  reworkGood: integer('rework_good'),
  reworkScrap: integer('rework_scrap'),
  reworkReasonId: uuid('rework_reason_id'),
  reworkNote: text('rework_note'),
  reworkAt: timestamp('rework_at', { withTimezone: true }),
  materialDocId: uuid('material_doc_id'),
  reworkDocId: uuid('rework_doc_id'),
  createdBy: uuid('created_by'),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
}, (t) => [
  unique('fg_decisions_tenant_id').on(t.tenantId, t.id),
  check('fg_decisions_figures', sql`${t.goodQty} >= 0 and ${t.useAsIsQty} >= 0 and ${t.reworkQty} >= 0 and ${t.scrapQty} >= 0 and ${t.goodQty} + ${t.useAsIsQty} + ${t.reworkQty} + ${t.scrapQty} > 0 and (${t.scrapQty} = 0 or ${t.reasonId} is not null)`),
  check('fg_decisions_customer', sql`(${t.useAsIsQty} > 0) = (${t.concession} is not null) and (${t.customerBy} is null) = (${t.customerOn} is null) and (${t.customerBy} is null or (${t.useAsIsQty} > 0 and length(${t.customerBy}) between 2 and 120))`),
  check('fg_decisions_rework', sql`(${t.reworkGood} is null) = (${t.reworkScrap} is null) and (${t.reworkGood} is null) = (${t.reworkAt} is null)
		and (${t.reworkGood} is null or (${t.reworkGood} >= 0 and ${t.reworkScrap} >= 0 and ${t.reworkQty} > 0 and ${t.reworkGood} + ${t.reworkScrap} = ${t.reworkQty}))
		and (coalesce(${t.reworkScrap}, 0) = 0 or ${t.reworkReasonId} is not null)`),
  check('fg_decisions_texts', sql`(${t.note} is null or length(${t.note}) <= 500) and (${t.reworkNote} is null or length(${t.reworkNote}) <= 500)`),
  index('fg_decisions_plant_fk_idx').on(t.tenantId, t.plantId),
  index('fg_decisions_order_fk_idx').on(t.tenantId, t.orderId),
  index('fg_decisions_item_fk_idx').on(t.tenantId, t.itemId),
  index('fg_decisions_place_fk_idx').on(t.tenantId, t.storageLocationId),
  index('fg_decisions_reason_fk_idx').on(t.tenantId, t.reasonId),
  index('fg_decisions_rework_reason_fk_idx').on(t.tenantId, t.reworkReasonId),
  index('fg_decisions_material_doc_fk_idx').on(t.tenantId, t.materialDocId),
  index('fg_decisions_rework_doc_fk_idx').on(t.tenantId, t.reworkDocId),
  foreignKey({ name: 'fg_decisions_doc_fk', columns: [t.tenantId, t.id], foreignColumns: [documents.tenantId, documents.id] }),
  foreignKey({ name: 'fg_decisions_plant_fk', columns: [t.tenantId, t.plantId], foreignColumns: [plants.tenantId, plants.id] }),
  foreignKey({ name: 'fg_decisions_order_fk', columns: [t.tenantId, t.orderId], foreignColumns: [ordersReceived.tenantId, ordersReceived.id] }),
  foreignKey({ name: 'fg_decisions_item_fk', columns: [t.tenantId, t.itemId], foreignColumns: [items.tenantId, items.id] }),
  foreignKey({ name: 'fg_decisions_place_fk', columns: [t.tenantId, t.storageLocationId], foreignColumns: [storageLocations.tenantId, storageLocations.id] }),
  foreignKey({ name: 'fg_decisions_reason_fk', columns: [t.tenantId, t.reasonId], foreignColumns: [reasons.tenantId, reasons.id] }),
  foreignKey({ name: 'fg_decisions_rework_reason_fk', columns: [t.tenantId, t.reworkReasonId], foreignColumns: [reasons.tenantId, reasons.id] }),
  foreignKey({ name: 'fg_decisions_material_doc_fk', columns: [t.tenantId, t.materialDocId], foreignColumns: [materialDocuments.tenantId, materialDocuments.id] }),
  foreignKey({ name: 'fg_decisions_rework_doc_fk', columns: [t.tenantId, t.reworkDocId], foreignColumns: [materialDocuments.tenantId, materialDocuments.id] }),
]);

/**
 * CAPA (the architecture flow, in-process QC: "QC failure creates a CAPA record"; migration 0365): the corrective and
 * preventive action on a problem found, most often a QC rejection (its decision and operation kept with it). Raised by
 * a button, never by itself. Open until both actions are written and someone says how it was checked (Done), or
 * cancelled with why
 */
export const capaRecords = pgTable('capa_records', {
  id: uuid('id').primaryKey().defaultRandom(),
  tenantId: uuid('tenant_id').notNull().references(() => tenants.id),
  /** Its number, counted from 1 (shown as CAPA-0001) */
  capaNo: integer('capa_no').notNull(),
  /** The work order and operation it came from; none: a problem found elsewhere (a complaint, an audit) */
  woId: uuid('wo_id'),
  seq: integer('seq'),
  /** The QC decision on rejected sheets it was raised from */
  decisionId: uuid('decision_id'),
  /** A complaint to a supplier (0374): the purchase return it is about, and whose goods they were */
  supplierId: uuid('supplier_id'),
  returnId: uuid('return_id'),
  problem: text('problem').notNull(),
  rootCause: text('root_cause'),
  corrective: text('corrective'),
  preventive: text('preventive'),
  /** Who sees it through (Master › Employees) and by when */
  ownerId: uuid('owner_id'),
  dueDate: date('due_date'),
  /** open / done / cancelled */
  status: text('status').notNull().default('open'),
  /** Done: how it was checked that it worked; cancelled: why */
  closeNote: text('close_note'),
  closedAt: timestamp('closed_at', { withTimezone: true }),
  closedBy: uuid('closed_by'),
  createdBy: uuid('created_by'),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
}, (t) => [
  unique('capa_records_tenant_id').on(t.tenantId, t.id),
  unique('capa_records_no').on(t.tenantId, t.capaNo),
  check('capa_records_status', sql`${t.status} in ('open', 'done', 'cancelled') and (${t.status} = 'open') = (${t.closedAt} is null)`),
  check('capa_records_done', sql`${t.status} <> 'done' or (${t.corrective} is not null and ${t.preventive} is not null and ${t.closeNote} is not null)`),
  check('capa_records_texts', sql`length(btrim(${t.problem})) between 1 and 1000 and coalesce(length(${t.rootCause}), 0) <= 1000 and coalesce(length(${t.corrective}), 0) <= 1000 and coalesce(length(${t.preventive}), 0) <= 1000 and coalesce(length(${t.closeNote}), 0) <= 1000`),
  foreignKey({ name: 'capa_records_wo_fk', columns: [t.tenantId, t.woId], foreignColumns: [workOrders.tenantId, workOrders.id] }),
  foreignKey({ name: 'capa_records_decision_fk', columns: [t.tenantId, t.decisionId], foreignColumns: [workOrderQcDecisions.tenantId, workOrderQcDecisions.id] }),
  foreignKey({ name: 'capa_records_owner_fk', columns: [t.tenantId, t.ownerId], foreignColumns: [floorPeople.tenantId, floorPeople.id] }),
  foreignKey({ name: 'capa_records_supplier_fk', columns: [t.tenantId, t.supplierId], foreignColumns: [suppliers.tenantId, suppliers.id] }),
  foreignKey({ name: 'capa_records_return_fk', columns: [t.tenantId, t.returnId], foreignColumns: [purchaseReturns.tenantId, purchaseReturns.id] }),
  index('capa_records_supplier_fk_idx').on(t.tenantId, t.supplierId),
  index('capa_records_return_fk_idx').on(t.tenantId, t.returnId),
  index('capa_records_wo_fk_idx').on(t.tenantId, t.woId),
  index('capa_records_decision_fk_idx').on(t.tenantId, t.decisionId),
  index('capa_records_owner_fk_idx').on(t.tenantId, t.ownerId),
]);

/**
 * Scrap as stock (the architecture flow: scrap declaration, scrap location stock, scrap ledger, scrap sale; migration
 * 0366). A Scrap Note declares scrap by weight into the plant's scrap yard: a work order's waste and scrap sheets
 * (its estimate kept beside what the bin weighed), or scrap from elsewhere (old plates, damaged board). Posted at once
 * as one stock posting (scrap_receipt); cancelled with why (the posting reversed)
 */
export const scrapNotes = pgTable('scrap_notes', {
  id: uuid('id').primaryKey(),
  tenantId: uuid('tenant_id').notNull().references(() => tenants.id),
  plantId: uuid('plant_id').notNull(),
  /** The work order whose waste it is; none: scrap from elsewhere */
  woId: uuid('wo_id'),
  itemId: uuid('item_id').notNull(),
  noteDate: date('note_date').notNull(),
  /** What the bin weighed, in the scrap item's unit (Kg) */
  quantity: numeric('quantity', { precision: 14, scale: 3 }).notNull(),
  /** What the work order's waste was worked out to weigh then (null: not from a work order, or its paper has no size) */
  estimatedQty: numeric('estimated_qty', { precision: 14, scale: 3 }),
  note: text('note'),
  materialDocId: uuid('material_doc_id'),
  createdBy: uuid('created_by'),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
}, (t) => [
  unique('scrap_notes_tenant_id').on(t.tenantId, t.id),
  check('scrap_notes_quantity', sql`${t.quantity} > 0 and (${t.estimatedQty} is null or ${t.estimatedQty} >= 0) and (${t.note} is null or length(${t.note}) <= 500)`),
  foreignKey({ name: 'scrap_notes_doc_fk', columns: [t.tenantId, t.id], foreignColumns: [documents.tenantId, documents.id] }),
  foreignKey({ name: 'scrap_notes_plant_fk', columns: [t.tenantId, t.plantId], foreignColumns: [plants.tenantId, plants.id] }),
  foreignKey({ name: 'scrap_notes_wo_fk', columns: [t.tenantId, t.woId], foreignColumns: [workOrders.tenantId, workOrders.id] }),
  foreignKey({ name: 'scrap_notes_item_fk', columns: [t.tenantId, t.itemId], foreignColumns: [items.tenantId, items.id] }),
  index('scrap_notes_plant_fk_idx').on(t.tenantId, t.plantId),
  index('scrap_notes_wo_fk_idx').on(t.tenantId, t.woId),
  index('scrap_notes_item_fk_idx').on(t.tenantId, t.itemId),
]);

/** A Scrap Sale: scrap out of the plant's scrap yard to a buyer, by weight (its price a unit kept, 0 when not said) */
export const scrapSales = pgTable('scrap_sales', {
  id: uuid('id').primaryKey(),
  tenantId: uuid('tenant_id').notNull().references(() => tenants.id),
  plantId: uuid('plant_id').notNull(),
  itemId: uuid('item_id').notNull(),
  buyer: text('buyer').notNull(),
  saleDate: date('sale_date').notNull(),
  quantity: numeric('quantity', { precision: 14, scale: 3 }).notNull(),
  rate: numeric('rate', { precision: 18, scale: 4 }).notNull().default('0'),
  vehicleNo: text('vehicle_no'),
  note: text('note'),
  materialDocId: uuid('material_doc_id'),
  createdBy: uuid('created_by'),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
}, (t) => [
  unique('scrap_sales_tenant_id').on(t.tenantId, t.id),
  check('scrap_sales_quantity', sql`${t.quantity} > 0 and ${t.rate} >= 0 and length(btrim(${t.buyer})) between 1 and 200 and (${t.note} is null or length(${t.note}) <= 500)`),
  foreignKey({ name: 'scrap_sales_doc_fk', columns: [t.tenantId, t.id], foreignColumns: [documents.tenantId, documents.id] }),
  foreignKey({ name: 'scrap_sales_plant_fk', columns: [t.tenantId, t.plantId], foreignColumns: [plants.tenantId, plants.id] }),
  foreignKey({ name: 'scrap_sales_item_fk', columns: [t.tenantId, t.itemId], foreignColumns: [items.tenantId, items.id] }),
  index('scrap_sales_plant_fk_idx').on(t.tenantId, t.plantId),
  index('scrap_sales_item_fk_idx').on(t.tenantId, t.itemId),
]);

/**
 * A Job Work Order's challan (migration 0367; the architecture flow's jobwork_challans): the delivery challan that
 * travels with what it sends, a numbered document of its own (JWC), made when the order is sent. One an order: what
 * goes on another trip is another order
 */
export const jobWorkChallans = pgTable('job_work_challans', {
  id: uuid('id').primaryKey(),
  tenantId: uuid('tenant_id').notNull().references(() => tenants.id),
  jwoId: uuid('jwo_id').notNull(),
  challanDate: date('challan_date', { mode: 'string' }).notNull(),
  quantity: numeric('quantity', { precision: 18, scale: 3 }).notNull(),
  unit: text('unit').notNull(),
  vehicle: text('vehicle'),
  transporter: text('transporter'),
  ewayBill: text('eway_bill'),
  createdBy: uuid('created_by'),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
}, (t) => [
  unique('job_work_challans_tenant_id').on(t.tenantId, t.id),
  check('job_work_challans_quantity', sql`${t.quantity} > 0`),
  uniqueIndex('job_work_challans_jwo').on(t.tenantId, t.jwoId),
  foreignKey({ name: 'job_work_challans_doc_fk', columns: [t.tenantId, t.id], foreignColumns: [documents.tenantId, documents.id] }),
  foreignKey({ name: 'job_work_challans_jwo_fk', columns: [t.tenantId, t.jwoId], foreignColumns: [jobWorkOrders.tenantId, jobWorkOrders.id] }),
]);

/**
 * What came back on a Job Work Order, each time (migration 0367; the architecture flow's jobwork_receipts): a numbered
 * document of its own (JWR) on the operation's output entry it recorded, with the job worker's own challan number and
 * date and the vehicle it came by. Cancelled with its entry
 */
export const jobWorkReceipts = pgTable('job_work_receipts', {
  id: uuid('id').primaryKey(),
  tenantId: uuid('tenant_id').notNull().references(() => tenants.id),
  jwoId: uuid('jwo_id').notNull(),
  outputId: uuid('output_id').notNull(),
  receiptDate: date('receipt_date', { mode: 'string' }).notNull(),
  vendorChallanNo: text('vendor_challan_no'),
  vendorChallanDate: date('vendor_challan_date', { mode: 'string' }),
  vehicle: text('vehicle'),
  /** What came back stays at the job worker (0377): it goes straight to the next one from there */
  stays: boolean('stays').notNull().default(false),
  createdBy: uuid('created_by'),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
}, (t) => [
  unique('job_work_receipts_tenant_id').on(t.tenantId, t.id),
  check('job_work_receipts_texts', sql`(${t.vendorChallanNo} is null or length(${t.vendorChallanNo}) <= 60) and (${t.vehicle} is null or length(${t.vehicle}) <= 60)`),
  index('job_work_receipts_jwo_fk_idx').on(t.tenantId, t.jwoId),
  uniqueIndex('job_work_receipts_output').on(t.tenantId, t.outputId),
  foreignKey({ name: 'job_work_receipts_doc_fk', columns: [t.tenantId, t.id], foreignColumns: [documents.tenantId, documents.id] }),
  foreignKey({ name: 'job_work_receipts_jwo_fk', columns: [t.tenantId, t.jwoId], foreignColumns: [jobWorkOrders.tenantId, jobWorkOrders.id] }),
  foreignKey({ name: 'job_work_receipts_output_fk', columns: [t.tenantId, t.outputId], foreignColumns: [workOrderOutputs.tenantId, workOrderOutputs.id] }),
]);

/**
 * Reusable waste (owner 2027-01-01, migration 0371): a process's scrap that is still good for a machine's setting. Its
 * quantity is never kept here: it is what the process counted and QC rejected as reusable, less what a Make Ready used,
 * what was moved to final scrap and what is at a job worker. This row says what it is, its sheet and board, written
 * when it is first counted, so another job on the same sheet and board can be offered it
 */
export const reusableWasteLots = pgTable('reusable_waste_lots', {
  id: uuid('id').primaryKey().defaultRandom(),
  tenantId: uuid('tenant_id').notNull().references(() => tenants.id),
  plantId: uuid('plant_id').notNull(),
  woId: uuid('wo_id').notNull(),
  seq: integer('seq').notNull(),
  unit: text('unit').notNull(),
  paperItemId: uuid('paper_item_id'),
  paperName: text('paper_name'),
  /** The sheet's two sides, the smaller first (15x23); empty: not known, it is offered to its own job only */
  sizeKey: text('size_key'),
  sizeWords: text('size_words'),
  gsm: numeric('gsm', { precision: 8, scale: 2 }),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
}, (t) => [
  unique('reusable_waste_lots_tenant_id').on(t.tenantId, t.id),
  unique('reusable_waste_lots_of').on(t.tenantId, t.woId, t.seq),
  check('reusable_waste_lots_figures', sql`${t.seq} > 0 and length(${t.unit}) between 1 and 40`),
  foreignKey({ name: 'reusable_waste_lots_plant_fk', columns: [t.tenantId, t.plantId], foreignColumns: [plants.tenantId, plants.id] }),
  foreignKey({ name: 'reusable_waste_lots_wo_fk', columns: [t.tenantId, t.woId], foreignColumns: [workOrders.tenantId, workOrders.id] }),
  foreignKey({ name: 'reusable_waste_lots_item_fk', columns: [t.tenantId, t.paperItemId], foreignColumns: [items.tenantId, items.id] }),
  index('reusable_waste_lots_plant_fk_idx').on(t.tenantId, t.plantId),
  index('reusable_waste_lots_item_fk_idx').on(t.tenantId, t.paperItemId),
]);

export const REUSABLE_MOVE_KINDS = ['scrap', 'job_work_out', 'job_work_back'] as const;
export type ReusableMoveKind = (typeof REUSABLE_MOVE_KINDS)[number];
/** What left a process's reusable waste other than into a Make Ready (0371): to final scrap, out with a job work order, back from it */
export const reusableWasteMoves = pgTable('reusable_waste_moves', {
  id: uuid('id').primaryKey().defaultRandom(),
  tenantId: uuid('tenant_id').notNull().references(() => tenants.id),
  woId: uuid('wo_id').notNull(),
  seq: integer('seq').notNull(),
  kind: text('kind').notNull().$type<ReusableMoveKind>(),
  quantity: integer('quantity').notNull(),
  reasonId: uuid('reason_id'),
  note: text('note'),
  jobWorkId: uuid('job_work_id'),
  // The receipt's entry the sheets came back with (cancelled with it)
  outputId: uuid('output_id'),
  createdBy: uuid('created_by'),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  cancelledAt: timestamp('cancelled_at', { withTimezone: true }),
  cancelledBy: uuid('cancelled_by'),
  cancelReason: text('cancel_reason'),
}, (t) => [
  unique('reusable_waste_moves_tenant_id').on(t.tenantId, t.id),
  check('reusable_waste_moves_figures', sql`${t.seq} > 0 and ${t.quantity} > 0 and ${t.kind} in ('scrap', 'job_work_out', 'job_work_back')
		and ((${t.kind} = 'scrap') = (${t.jobWorkId} is null))
		and (${t.outputId} is null or ${t.kind} = 'job_work_back')
		and (${t.note} is null or length(${t.note}) <= 500)
		and ((${t.cancelledAt} is null) = (${t.cancelReason} is null))`),
  foreignKey({ name: 'reusable_waste_moves_output_fk', columns: [t.tenantId, t.outputId], foreignColumns: [workOrderOutputs.tenantId, workOrderOutputs.id] }),
  index('reusable_waste_moves_output_fk_idx').on(t.tenantId, t.outputId),
  foreignKey({ name: 'reusable_waste_moves_wo_fk', columns: [t.tenantId, t.woId], foreignColumns: [workOrders.tenantId, workOrders.id] }),
  foreignKey({ name: 'reusable_waste_moves_reason_fk', columns: [t.tenantId, t.reasonId], foreignColumns: [reasons.tenantId, reasons.id] }),
  foreignKey({ name: 'reusable_waste_moves_job_work_fk', columns: [t.tenantId, t.jobWorkId], foreignColumns: [jobWorkOrders.tenantId, jobWorkOrders.id] }),
  index('reusable_waste_moves_wo_fk_idx').on(t.tenantId, t.woId, t.seq),
  index('reusable_waste_moves_reason_fk_idx').on(t.tenantId, t.reasonId),
  index('reusable_waste_moves_job_work_fk_idx').on(t.tenantId, t.jobWorkId),
]);

/**
 * A stop confirmed after an order was put on hold (owner 2027-01-02): of an operation on the floor (by its operator, or
 * the supervisor for them) or at a job worker (who there was told). One after the latest hold answers it; kept as written
 */
export const holdStops = pgTable('hold_stops', {
  id: uuid('id').primaryKey().defaultRandom(),
  tenantId: uuid('tenant_id').notNull().references(() => tenants.id),
  woId: uuid('wo_id').notNull(),
  seq: integer('seq').notNull(),
  jobWorkId: uuid('job_work_id'),
  personId: uuid('person_id'),
  toldTo: text('told_to'),
  note: text('note'),
  stoppedAt: timestamp('stopped_at', { withTimezone: true }).notNull().defaultNow(),
  createdBy: uuid('created_by'),
}, (t) => [
  unique('hold_stops_tenant_id').on(t.tenantId, t.id),
  check('hold_stops_fields', sql`${t.seq} > 0 and (${t.jobWorkId} is null) = (${t.toldTo} is null)`),
  check('hold_stops_texts', sql`(${t.toldTo} is null or length(${t.toldTo}) between 2 and 120) and (${t.note} is null or length(${t.note}) <= 500)`),
  foreignKey({ name: 'hold_stops_wo_fk', columns: [t.tenantId, t.woId], foreignColumns: [workOrders.tenantId, workOrders.id] }).onDelete('cascade'),
  foreignKey({ name: 'hold_stops_job_work_fk', columns: [t.tenantId, t.jobWorkId], foreignColumns: [jobWorkOrders.tenantId, jobWorkOrders.id] }).onDelete('cascade'),
  foreignKey({ name: 'hold_stops_person_fk', columns: [t.tenantId, t.personId], foreignColumns: [floorPeople.tenantId, floorPeople.id] }),
  index('hold_stops_wo_fk_idx').on(t.tenantId, t.woId, t.seq),
  index('hold_stops_job_work_fk_idx').on(t.tenantId, t.jobWorkId),
  index('hold_stops_person_fk_idx').on(t.tenantId, t.personId),
]);
