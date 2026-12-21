import { sql } from 'drizzle-orm';
import { boolean, check, date, foreignKey, index, integer, jsonb, numeric, pgTable, text, time, timestamp, unique, uniqueIndex, uuid } from 'drizzle-orm/pg-core';
import { tenants, users } from './core';
import { documents } from './documents';
import { items, suppliers } from './masters';
import { companies, plants, storageLocations } from './org';
import { jobCards } from './production';
import { floorPeople, machineTypes, machines, operationFk, operationTypes, reasons, shifts } from './production-masters';
import { ordersReceived, salesOrderBookings } from './sales';
import { materialDocuments } from './stock';
import { materialRequisitions, mrLines } from './stock-requisitions';

/** One line of a Submit to Production's check, frozen as it stood */
export interface SubmitCheckItem { key: string; label: string; state: 'ok' | 'warn' | 'block'; detail: string }

/** What a job was planned to cost, frozen at its submit (manufacturing F10; ERPNext: the Work Order's planned cost) */
export interface PlannedCost {
  at: string;
  pieces: number;
  materials: { itemId: string; itemName: string; uom: string; quantity: number; rate: number; rateFrom: 'stock' | 'standard' | 'none'; value: number }[];
  operations: { seq: number; label: string; machineId: string | null; machineName: string | null; minutes: number; ratePerHour: number; value: number }[];
  material: number; operating: number; total: number; perPiece: number;
}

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
  // What it was planned to cost then (F10); none on a job submitted before costs were frozen
  plannedCost: jsonb('planned_cost').$type<PlannedCost>(),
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

/** What a rework card took back to rework: rejected finished goods of a QC check, out of quarantine into the job's work in process */
export interface ReworkOf { checkId: string; checkNumber: string; orderId: string; itemId: string; batch: string; quantity: number; materialDocId: string }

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
  // 0279 (owner 2026-12-03): where it runs, asked once when it is opened Ready: in_house or outward (a job worker's);
  // none: not asked yet
  runAt: text('run_at').$type<'in_house' | 'outward'>(),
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
  // F11 (ERPNext: Corrective Job Card): a step of the plan; a corrective card (rework at a step, `correctsId` the card it
  // corrects); or a rework of rejected finished goods (`reworkOf`: what was taken back for it). Neither of the last two
  // is a step of the chain: each takes only its own planned quantity and feeds no step
  kind: text('kind').notNull().default('step'),
  correctsId: uuid('corrects_id'),
  // ERPNext Job Card › For Operation (0240): a corrective card's, the corrected step's process or one of its sub operations
  forOperation: text('for_operation'),
  // A corrective card that reworks what its step wasted (owner 2026-12-12): its good goes on to the next step, never
  // more than the step wasted
  reworksWaste: boolean('reworks_waste').notNull().default(false),
  reworkOf: jsonb('rework_of').$type<ReworkOf>(),
  note: text('note'),
  // F12 (ERPNext: capacity planning): booked on its machine from-to (none: not booked), by whom and when
  plannedStart: timestamp('planned_start', { withTimezone: true }),
  plannedEnd: timestamp('planned_end', { withTimezone: true }),
  bookedBy: uuid('booked_by'),
  bookedAt: timestamp('booked_at', { withTimezone: true }),
  // 0235 (ERPNext: Job Card › Workstation Type): the free machine of the type that finishes it first is booked; why a
  // step is not booked (no free slot within the planning days, no workstation, no minutes), none once booked
  machineTypeId: uuid('machine_type_id'),
  bookingNote: text('booking_note'),
  // 0277 (owner 2026-12-02): its place in its machine's queue as the planner put it (dragged on the Plant Floor), among
  // the cards of its priority; who moved it, when and why. None: the queue's own order (delivery date, then booking)
  queueRank: integer('queue_rank'),
  queueMovedBy: uuid('queue_moved_by'),
  queueMovedAt: timestamp('queue_moved_at', { withTimezone: true }),
  queueNote: text('queue_note'),
  // Production Planning's choices, frozen (owner 2026-11-19): the operator planned for it and the tools picked
  plannedOperatorId: uuid('planned_operator_id'),
  toolIds: uuid('tool_ids').array().notNull().default(sql`'{}'::uuid[]`),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
}, (t) => [
  unique('operation_cards_tenant_id').on(t.tenantId, t.id),
  check('operation_cards_kind', sql`${t.kind} in ('step', 'corrective', 'rework')`),
  check('operation_cards_queue', sql`(${t.queueRank} is null or ${t.queueRank} >= 0) and (${t.queueNote} is null or length(${t.queueNote}) <= 500)`),
  check('operation_cards_booking', sql`(${t.plannedStart} is null) = (${t.plannedEnd} is null) and (${t.plannedEnd} is null or ${t.plannedEnd} >= ${t.plannedStart})`),
  index('operation_cards_booked').on(t.tenantId, t.machineId, t.plannedStart).where(sql`${t.plannedStart} is not null`),
  uniqueIndex('operation_cards_seq').on(t.submissionId, t.seq),
  index('operation_cards_card').on(t.tenantId, t.cardId),
  index('operation_cards_machine').on(t.tenantId, t.machineId),
  check('operation_cards_quantities', sql`${t.plannedIn} >= 0 and ${t.plannedOut} >= 0 and ${t.allowance} >= 0 and ${t.seq} > 0`),
  check('operation_cards_outside', sql`${t.outside} = (${t.supplierId} is not null)`),
  check('operation_cards_run_at', sql`${t.runAt} is null or ${t.runAt} in ('in_house', 'outward')`),
  check('operation_cards_side', sql`${t.side} is null or ${t.side} in ('front', 'back')`),
  check('operation_cards_units', sql`${t.unitIn} in ('Sheets', 'Pcs') and ${t.unitOut} in ('Sheets', 'Pcs')`),
  foreignKey({ name: 'operation_cards_doc_fk', columns: [t.tenantId, t.id], foreignColumns: [documents.tenantId, documents.id] }),
  foreignKey({ name: 'operation_cards_card_fk', columns: [t.tenantId, t.cardId], foreignColumns: [jobCards.tenantId, jobCards.id] }),
  foreignKey({ name: 'operation_cards_submission_fk', columns: [t.tenantId, t.submissionId], foreignColumns: [jobCardSubmissions.tenantId, jobCardSubmissions.id] }),
  foreignKey({ name: 'operation_cards_plant_fk', columns: [t.tenantId, t.plantId], foreignColumns: [plants.tenantId, plants.id] }),
  foreignKey({ name: 'operation_cards_sob_fk', columns: [t.tenantId, t.sobId], foreignColumns: [salesOrderBookings.tenantId, salesOrderBookings.id] }),
  foreignKey({ name: 'operation_cards_machine_fk', columns: [t.tenantId, t.machineId], foreignColumns: [machines.tenantId, machines.id] }),
  foreignKey({ name: 'operation_cards_supplier_fk', columns: [t.tenantId, t.supplierId], foreignColumns: [suppliers.tenantId, suppliers.id] }),
  foreignKey({ name: 'operation_cards_planned_operator_fk', columns: [t.tenantId, t.plannedOperatorId], foreignColumns: [floorPeople.tenantId, floorPeople.id] }),
  foreignKey({ name: 'operation_cards_corrects_fk', columns: [t.tenantId, t.correctsId], foreignColumns: [t.tenantId, t.id] }),
  foreignKey({ name: 'operation_cards_machine_type_fk', columns: [t.tenantId, t.machineTypeId], foreignColumns: [machineTypes.tenantId, machineTypes.id] }),
  index('operation_cards_machine_type_id_fk_idx').on(t.tenantId, t.machineTypeId),
  index('operation_cards_operation_fk_idx').on(t.tenantId, t.operation),
  operationFk('operation_cards_operation_fk', t),
  foreignKey({ name: 'operation_cards_for_operation_fk', columns: [t.tenantId, t.forOperation], foreignColumns: [operationTypes.tenantId, operationTypes.code] }),
  index('operation_cards_for_operation_fk_idx').on(t.tenantId, t.forOperation),
  check('operation_cards_for_operation_corrective', sql`${t.forOperation} is null or ${t.kind} = 'corrective'`),
]);

/**
 * An Operation Card's Sub Operations (0239; ERPNext: Job Card › Sub Operations): its process's sub operations as they
 * were when the card was made (a trigger copies them), in order. Their status, time and quantity come from its entries
 */
export const operationCardSubOperations = pgTable('operation_card_sub_operations', {
  id: uuid('id').primaryKey().defaultRandom(),
  tenantId: uuid('tenant_id').notNull().references(() => tenants.id),
  cardId: uuid('card_id').notNull(),
  lineNo: integer('line_no').notNull(),
  subOperation: text('sub_operation').notNull(),
  timeInMins: numeric('time_in_mins', { precision: 10, scale: 2 }).notNull().default('0'),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
}, (t) => [
  unique('operation_card_sub_operations_tenant_id').on(t.tenantId, t.id),
  check('operation_card_sub_operations_line_no_positive', sql`${t.lineNo} > 0`),
  uniqueIndex('operation_card_sub_operations_once').on(t.cardId, t.subOperation),
  uniqueIndex('operation_card_sub_operations_line_no').on(t.cardId, t.lineNo),
  index('operation_card_sub_operations_card_id_fk_idx').on(t.tenantId, t.cardId),
  index('operation_card_sub_operations_sub_operation_fk_idx').on(t.tenantId, t.subOperation),
  foreignKey({ name: 'operation_card_sub_operations_card_fk', columns: [t.tenantId, t.cardId], foreignColumns: [operationCards.tenantId, operationCards.id] }).onDelete('cascade'),
  foreignKey({ name: 'operation_card_sub_operations_sub_operation_fk', columns: [t.tenantId, t.subOperation], foreignColumns: [operationTypes.tenantId, operationTypes.code] }),
]);

/**
 * An Operation Card's Scheduled Time (0235; ERPNext: Job Card Scheduled Time): one row per working slot its booking
 * takes (a break or a night between two slots is not in it), written by the booking and gone with it. The card's planned
 * start and end are the first slot's start and the last slot's end
 */
export const operationCardScheduledTimes = pgTable('operation_card_scheduled_times', {
  id: uuid('id').primaryKey().defaultRandom(),
  tenantId: uuid('tenant_id').notNull().references(() => tenants.id),
  opcId: uuid('opc_id').notNull(),
  lineNo: integer('line_no').notNull(),
  fromTime: timestamp('from_time', { withTimezone: true }).notNull(),
  toTime: timestamp('to_time', { withTimezone: true }).notNull(),
  timeInMins: numeric('time_in_mins', { precision: 10, scale: 2 }).notNull(),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
}, (t) => [
  unique('operation_card_scheduled_times_tenant_id').on(t.tenantId, t.id),
  uniqueIndex('operation_card_scheduled_times_line_no').on(t.opcId, t.lineNo),
  index('operation_card_scheduled_times_opc_id_fk_idx').on(t.tenantId, t.opcId),
  index('operation_card_scheduled_times_from').on(t.tenantId, t.fromTime),
  check('operation_card_scheduled_times_line_no_positive', sql`${t.lineNo} > 0`),
  check('operation_card_scheduled_times_times', sql`${t.toTime} > ${t.fromTime} and ${t.timeInMins} > 0`),
  foreignKey({ name: 'operation_card_scheduled_times_opc_fk', columns: [t.tenantId, t.opcId], foreignColumns: [operationCards.tenantId, operationCards.id] }).onDelete('cascade'),
]);

/**
 * An entry on an Operation Card (manufacturing F4; ERPNext: a Job Card's time log, typed at a desk, D5): what the step
 * did in one shift: its machine, people and minutes, the good it gave and the waste it made (in the step's unit in).
 * A final entry closes the step: what it could still take and did not account for is said with a reason. A mistake is
 * reversed, the latest entry of a card only, never once the next step took what it gave
 */
export const operationCardRows = pgTable('operation_card_rows', {
  id: uuid('id').primaryKey().defaultRandom(),
  tenantId: uuid('tenant_id').notNull().references(() => tenants.id),
  cardId: uuid('card_id').notNull(),
  rowNo: integer('row_no').notNull(),
  entryDate: date('entry_date').notNull(),
  shiftId: uuid('shift_id'),
  machineId: uuid('machine_id'),
  operatorId: uuid('operator_id'),
  crewIds: uuid('crew_ids').array().notNull().default(sql`'{}'::uuid[]`),
  makeReadyMinutes: numeric('make_ready_minutes', { precision: 10, scale: 2 }),
  runningMinutes: numeric('running_minutes', { precision: 10, scale: 2 }),
  /** ERPNext: Job Card Time Log › From Time and To Time (0237): when it ran, both or neither */
  fromTime: timestamp('from_time', { withTimezone: true }),
  toTime: timestamp('to_time', { withTimezone: true }),
  /**
   * ERPNext: Job Card Time Log › Operation and Completed Qty (0239): the sub operation an entry is for and what it
   * completed. Only the last sub operation's completed quantity is the card's good (an earlier one's good stays 0)
   */
  subOperation: text('sub_operation'),
  completedQty: numeric('completed_qty', { precision: 14, scale: 3 }),
  good: numeric('good', { precision: 14, scale: 3 }).notNull().default('0'),
  waste: numeric('waste', { precision: 14, scale: 3 }).notNull().default('0'),
  final: boolean('final').notNull().default(false),
  notAccounted: numeric('not_accounted', { precision: 14, scale: 3 }).notNull().default('0'),
  notAccountedReasonId: uuid('not_accounted_reason_id'),
  overWasteReasonId: uuid('over_waste_reason_id'),
  note: text('note'),
  createdBy: uuid('created_by'),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  reversedBy: uuid('reversed_by'),
  reversedAt: timestamp('reversed_at', { withTimezone: true }),
  reverseReason: text('reverse_reason'),
  /** The entry this one corrects (owner 2026-12-13, 0291): reversed with the same reason when this one was saved */
  correctsRowId: uuid('corrects_row_id'),
}, (t) => [
  unique('operation_card_rows_tenant_id').on(t.tenantId, t.id),
  foreignKey({ name: 'operation_card_rows_corrects_fk', columns: [t.tenantId, t.correctsRowId], foreignColumns: [t.tenantId, t.id] }),
  index('operation_card_rows_corrects_row_id_fk_idx').on(t.tenantId, t.correctsRowId),
  uniqueIndex('operation_card_rows_no').on(t.cardId, t.rowNo),
  index('operation_card_rows_card').on(t.tenantId, t.cardId),
  index('operation_card_rows_operator').on(t.tenantId, t.operatorId, t.entryDate),
  check('operation_card_rows_quantities', sql`${t.good} >= 0 and ${t.waste} >= 0 and ${t.notAccounted} >= 0 and ${t.rowNo} > 0`),
  foreignKey({ name: 'operation_card_rows_card_fk', columns: [t.tenantId, t.cardId], foreignColumns: [operationCards.tenantId, operationCards.id] }),
  foreignKey({ name: 'operation_card_rows_machine_fk', columns: [t.tenantId, t.machineId], foreignColumns: [machines.tenantId, machines.id] }),
  foreignKey({ name: 'operation_card_rows_shift_fk', columns: [t.tenantId, t.shiftId], foreignColumns: [shifts.tenantId, shifts.id] }),
  foreignKey({ name: 'operation_card_rows_operator_fk', columns: [t.tenantId, t.operatorId], foreignColumns: [floorPeople.tenantId, floorPeople.id] }),
  foreignKey({ name: 'operation_card_rows_by_fk', columns: [t.tenantId, t.createdBy], foreignColumns: [users.tenantId, users.id] }),
  foreignKey({ name: 'operation_card_rows_not_accounted_reason_fk', columns: [t.tenantId, t.notAccountedReasonId], foreignColumns: [reasons.tenantId, reasons.id] }),
  foreignKey({ name: 'operation_card_rows_over_waste_reason_fk', columns: [t.tenantId, t.overWasteReasonId], foreignColumns: [reasons.tenantId, reasons.id] }),
  foreignKey({ name: 'operation_card_rows_sub_operation_fk', columns: [t.tenantId, t.subOperation], foreignColumns: [operationTypes.tenantId, operationTypes.code] }),
  index('operation_card_rows_sub_operation_fk_idx').on(t.tenantId, t.subOperation),
  check('operation_card_rows_sub_operation_qty', sql`(${t.subOperation} is null) = (${t.completedQty} is null) and (${t.completedQty} is null or ${t.completedQty} >= 0)`),
]);

/** The waste of an entry by reason: make-ready or running, how much */
export const operationCardRowWaste = pgTable('operation_card_row_waste', {
  id: uuid('id').primaryKey().defaultRandom(),
  tenantId: uuid('tenant_id').notNull().references(() => tenants.id),
  rowId: uuid('row_id').notNull(),
  // Its order within the entry (0205): numbered by the database (next_line_no) when not given
  lineNo: integer('line_no').notNull().$defaultFn(() => sql`null`),
  phase: text('phase').notNull(),
  reasonId: uuid('reason_id'), // optional (0278): the waste is worked out, no reason asked
  quantity: numeric('quantity', { precision: 14, scale: 3 }).notNull(),
}, (t) => [
  index('operation_card_row_waste_row').on(t.tenantId, t.rowId),
  check('operation_card_row_waste_phase', sql`${t.phase} in ('make_ready', 'running')`),
  check('operation_card_row_waste_quantity', sql`${t.quantity} > 0`),
  foreignKey({ name: 'operation_card_row_waste_row_fk', columns: [t.tenantId, t.rowId], foreignColumns: [operationCardRows.tenantId, operationCardRows.id] }),
  foreignKey({ name: 'operation_card_row_waste_reason_fk', columns: [t.tenantId, t.reasonId], foreignColumns: [reasons.tenantId, reasons.id] }),
]);

/**
 * Floor stock an entry used (D4: inks, glue, the items bought for stock): from the plant's Production Floor against the
 * job's MR line, which counts it issued and frees its hold; reversed with its entry
 */
export const operationCardRowMaterials = pgTable('operation_card_row_materials', {
  id: uuid('id').primaryKey().defaultRandom(),
  tenantId: uuid('tenant_id').notNull().references(() => tenants.id),
  rowId: uuid('row_id').notNull(),
  // Its order within the entry (0205): numbered by the database (next_line_no) when not given
  lineNo: integer('line_no').notNull().$defaultFn(() => sql`null`),
  mrId: uuid('mr_id').notNull(),
  mrLineId: uuid('mr_line_id').notNull(),
  itemId: uuid('item_id').notNull(),
  batch: text('batch').notNull().default(''),
  quantity: numeric('quantity', { precision: 18, scale: 3 }).notNull(),
  materialDocId: uuid('material_doc_id').notNull(),
}, (t) => [
  index('operation_card_row_materials_row').on(t.tenantId, t.rowId),
  check('operation_card_row_materials_quantity', sql`${t.quantity} > 0`),
  foreignKey({ name: 'operation_card_row_materials_row_fk', columns: [t.tenantId, t.rowId], foreignColumns: [operationCardRows.tenantId, operationCardRows.id] }),
  foreignKey({ name: 'operation_card_row_materials_doc_fk', columns: [t.tenantId, t.materialDocId], foreignColumns: [documents.tenantId, documents.id] }),
  foreignKey({ name: 'operation_card_row_materials_mr_fk', columns: [t.tenantId, t.mrId], foreignColumns: [materialRequisitions.tenantId, materialRequisitions.id] }),
  foreignKey({ name: 'operation_card_row_materials_mr_line_fk', columns: [t.tenantId, t.mrLineId], foreignColumns: [mrLines.tenantId, mrLines.id] }),
  foreignKey({ name: 'operation_card_row_materials_item_fk', columns: [t.tenantId, t.itemId], foreignColumns: [items.tenantId, items.id] }),
]);

/**
 * A Production Receipt (doc type PRD, PRD-{YYYY}-{####}; manufacturing F5; ERPNext: the Work Order's Finish, a Manufacture
 * stock entry): the job's finished pieces received into its finished goods store, waiting for their QC (F6). Its
 * material is used out of the job's work in process in the same share, and its value is that material and the steps'
 * machine and labour time not charged yet. Cancelled (its postings reversed) while its goods are untouched
 */
export const productionReceipts = pgTable('production_receipts', {
  id: uuid('id').primaryKey(),
  tenantId: uuid('tenant_id').notNull().references(() => tenants.id),
  companyId: uuid('company_id').notNull(),
  plantId: uuid('plant_id').notNull(),
  cardId: uuid('card_id').notNull(),
  // ERPNext's Stock Entry Type, of purpose Manufacture (0233: never empty in the database, its trigger gives the standard type)
  stockEntryTypeId: uuid('stock_entry_type_id'),
  receiptDate: date('receipt_date').notNull(),
  // The job's last receipt: nothing more is made (what is left in its work in process goes back with Return)
  final: boolean('final').notNull().default(false),
  // The material it used: out of the work in process, and the floor stock used at the steps (floorValue, part of it)
  materialValue: numeric('material_value', { precision: 18, scale: 4 }).notNull().default('0'),
  // A rework receipt (F11): the rework card whose reworked pieces it takes back into finished goods
  reworkCardId: uuid('rework_card_id'),
  // Its last rework receipt: what was not reworked, back to quarantine
  leftoverDocId: uuid('leftover_doc_id'),
  // Its scrap (the steps' waste since the receipt before, by weight) into the scrap yard, and its value off the goods'
  scrapKg: numeric('scrap_kg', { precision: 14, scale: 3 }).notNull().default('0'),
  scrapCountedKg: numeric('scrap_counted_kg', { precision: 14, scale: 3 }).notNull().default('0'),
  scrapValue: numeric('scrap_value', { precision: 18, scale: 4 }).notNull().default('0'),
  scrapDocId: uuid('scrap_doc_id'),
  // What of the job's scrap value this receipt took off its goods' value (in the share it received, as its time)
  scrapCredit: numeric('scrap_credit', { precision: 18, scale: 4 }).notNull().default('0'),
  // A final receipt's pieces short of what the job makes: its process loss (ERPNext: the Work Order's process loss)
  processLoss: numeric('process_loss', { precision: 14, scale: 3 }).notNull().default('0'),
  // Its last step's pieces beyond the order and its overs (0288): into finished goods with the order's stock
  extraPieces: numeric('extra_pieces', { precision: 14, scale: 3 }).notNull().default('0'),
  extraDocId: uuid('extra_doc_id'),
  floorValue: numeric('floor_value', { precision: 18, scale: 4 }).notNull().default('0'),
  operatingCost: numeric('operating_cost', { precision: 18, scale: 4 }).notNull().default('0'),
  consumptionDocId: uuid('consumption_doc_id'),
  receiptDocId: uuid('receipt_doc_id'),
  note: text('note'),
  // The Operation Cards its completing the job cancelled (nobody started them) and completed (owner 2026-11-22): back when it is cancelled
  cancelledOpcIds: uuid('cancelled_opc_ids').array().notNull().default(sql`'{}'::uuid[]`),
  completedOpcIds: uuid('completed_opc_ids').array().notNull().default(sql`'{}'::uuid[]`),
  createdBy: uuid('created_by'),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
}, (t) => [
  unique('production_receipts_tenant_id').on(t.tenantId, t.id),
  index('production_receipts_card').on(t.tenantId, t.cardId),
  check('production_receipts_values', sql`${t.materialValue} >= 0 and ${t.operatingCost} >= 0`),
  foreignKey({ name: 'production_receipts_doc_fk', columns: [t.tenantId, t.id], foreignColumns: [documents.tenantId, documents.id] }),
  foreignKey({ name: 'production_receipts_card_fk', columns: [t.tenantId, t.cardId], foreignColumns: [jobCards.tenantId, jobCards.id] }),
  foreignKey({ name: 'production_receipts_plant_fk', columns: [t.tenantId, t.plantId], foreignColumns: [plants.tenantId, plants.id] }),
  foreignKey({ name: 'production_receipts_rework_card_fk', columns: [t.tenantId, t.reworkCardId], foreignColumns: [operationCards.tenantId, operationCards.id] }),
]);

/** A product the receipt took in: its order, its finished goods item, how many pieces, at what value */
export const productionReceiptLines = pgTable('production_receipt_lines', {
  id: uuid('id').primaryKey().defaultRandom(),
  tenantId: uuid('tenant_id').notNull().references(() => tenants.id),
  receiptId: uuid('receipt_id').notNull(),
  lineNo: integer('line_no').notNull(),
  sobId: uuid('sob_id').notNull(),
  orderId: uuid('order_id').notNull(),
  itemId: uuid('item_id').notNull(),
  batch: text('batch').notNull(),
  quantity: numeric('quantity', { precision: 14, scale: 3 }).notNull(),
  value: numeric('value', { precision: 18, scale: 4 }).notNull(),
}, (t) => [
  index('production_receipt_lines_receipt').on(t.tenantId, t.receiptId),
  index('production_receipt_lines_order').on(t.tenantId, t.orderId),
  check('production_receipt_lines_quantity', sql`${t.quantity} > 0 and ${t.value} >= 0`),
  foreignKey({ name: 'production_receipt_lines_receipt_fk', columns: [t.tenantId, t.receiptId], foreignColumns: [productionReceipts.tenantId, productionReceipts.id] }),
  foreignKey({ name: 'production_receipt_lines_sob_fk', columns: [t.tenantId, t.sobId], foreignColumns: [salesOrderBookings.tenantId, salesOrderBookings.id] }),
  foreignKey({ name: 'production_receipt_lines_order_fk', columns: [t.tenantId, t.orderId], foreignColumns: [ordersReceived.tenantId, ordersReceived.id] }),
  foreignKey({ name: 'production_receipt_lines_item_fk', columns: [t.tenantId, t.itemId], foreignColumns: [items.tenantId, items.id] }),
]);

/** A QC parameter (backend modules/manufacturing/domain/qc-readings.ts): numeric within min and max, or a text */
export interface QcParameter { parameter: string; numeric: boolean; min?: number | null; max?: number | null; expected?: string | null; unit?: string | null; whenOperations?: string[] }
export type QcResult = 'pass' | 'fail' | 'na';
/** A parameter's readings and its result as judged */
export interface QcReading extends QcParameter { readings?: (number | null)[] | null; value?: string | null; manual?: boolean; result: QcResult; note?: string | null }
/** One check of a finished goods inspection, as it stood */
export interface FgCheckItem { parameter: string; result: 'pass' | 'fail' | 'na'; note?: string | null }

/**
 * An FG Quality Check (doc type FQC, FQC-{YYYY}-{####}; manufacturing F6; ERPNext: a Quality Inspection of the finished
 * goods; SAP: the inspection lot's usage decision): a Production Receipt's pieces inspected, its checks recorded, and
 * each product's lot split: accepted to usable stock, rejected to the plant's quarantine as blocked stock, still its
 * order's. Cancelled (its posting reversed) while that stock is untouched
 */
export const fgQualityChecks = pgTable('fg_quality_checks', {
  id: uuid('id').primaryKey(),
  tenantId: uuid('tenant_id').notNull().references(() => tenants.id),
  companyId: uuid('company_id').notNull(),
  plantId: uuid('plant_id').notNull(),
  receiptId: uuid('receipt_id').notNull(),
  cardId: uuid('card_id').notNull(),
  inspectionDate: date('inspection_date').notNull(),
  inspectorId: uuid('inspector_id'),
  sampleSize: integer('sample_size'),
  checks: jsonb('checks').$type<FgCheckItem[]>().notNull(),
  note: text('note'),
  materialDocId: uuid('material_doc_id'),
  /** Decide hold (owner 2026-12-20, 0303): its posting, who decided and why */
  holdDocId: uuid('hold_doc_id'),
  holdDecidedBy: uuid('hold_decided_by'),
  holdNote: text('hold_note'),
  createdBy: uuid('created_by'),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
}, (t) => [
  unique('fg_quality_checks_tenant_id').on(t.tenantId, t.id),
  check('fg_quality_checks_hold_note', sql`${t.holdNote} is null or length(${t.holdNote}) <= 500`),
  foreignKey({ name: 'fg_quality_checks_hold_decided_by_fk', columns: [t.tenantId, t.holdDecidedBy], foreignColumns: [users.tenantId, users.id] }),
  index('fg_quality_checks_hold_decided_by_fk_idx').on(t.tenantId, t.holdDecidedBy),
  index('fg_quality_checks_receipt').on(t.tenantId, t.receiptId),
  index('fg_quality_checks_card').on(t.tenantId, t.cardId),
  foreignKey({ name: 'fg_quality_checks_doc_fk', columns: [t.tenantId, t.id], foreignColumns: [documents.tenantId, documents.id] }),
  foreignKey({ name: 'fg_quality_checks_receipt_fk', columns: [t.tenantId, t.receiptId], foreignColumns: [productionReceipts.tenantId, productionReceipts.id] }),
  foreignKey({ name: 'fg_quality_checks_card_fk', columns: [t.tenantId, t.cardId], foreignColumns: [jobCards.tenantId, jobCards.id] }),
  foreignKey({ name: 'fg_quality_checks_inspector_fk', columns: [t.tenantId, t.inspectorId], foreignColumns: [users.tenantId, users.id] }),
]);

/** Its decision for one product of the receipt: the lot, how much accepted, how much rejected and why */
export const fgQualityCheckLines = pgTable('fg_quality_check_lines', {
  id: uuid('id').primaryKey().defaultRandom(),
  tenantId: uuid('tenant_id').notNull().references(() => tenants.id),
  checkId: uuid('check_id').notNull(),
  lineNo: integer('line_no').notNull(),
  orderId: uuid('order_id').notNull(),
  itemId: uuid('item_id').notNull(),
  batch: text('batch').notNull(),
  quantity: numeric('quantity', { precision: 14, scale: 3 }).notNull(),
  accepted: numeric('accepted', { precision: 14, scale: 3 }).notNull(),
  rejected: numeric('rejected', { precision: 14, scale: 3 }).notNull(),
  rejectReasonId: uuid('reject_reason_id'),
  /** Four buckets (owner 2026-12-20, 0303): to rework (blocked, Start rework), and put on hold (quality stock until Decide hold) */
  rework: numeric('rework', { precision: 14, scale: 3 }).notNull().default('0'),
  held: numeric('held', { precision: 14, scale: 3 }).notNull().default('0'),
  holdReason: text('hold_reason'),
  holdDecidedAt: timestamp('hold_decided_at', { withTimezone: true }),
  // Its product's own check list and readings (Q1): a gang receipt's products each on their category's list
  checkListId: uuid('check_list_id'),
  checks: jsonb('checks').$type<QcReading[]>(),
}, (t) => [
  index('fg_quality_check_lines_check').on(t.tenantId, t.checkId),
  check('fg_quality_check_lines_split', sql`${t.accepted} >= 0 and ${t.rejected} >= 0 and ${t.rework} >= 0 and ${t.held} >= 0
  and ${t.accepted} + ${t.rejected} + ${t.rework} + case when ${t.holdDecidedAt} is null then ${t.held} else 0 end = ${t.quantity}`),
  check('fg_quality_check_lines_hold', sql`(${t.held} = 0 and ${t.holdReason} is null and ${t.holdDecidedAt} is null)
  or (${t.held} > 0 and ${t.holdReason} is not null and length(${t.holdReason}) between 1 and 300)`),
  foreignKey({ name: 'fg_quality_check_lines_check_fk', columns: [t.tenantId, t.checkId], foreignColumns: [fgQualityChecks.tenantId, fgQualityChecks.id] }),
  foreignKey({ name: 'fg_quality_check_lines_reason_fk', columns: [t.tenantId, t.rejectReasonId], foreignColumns: [reasons.tenantId, reasons.id] }),
  foreignKey({ name: 'fg_quality_check_lines_order_fk', columns: [t.tenantId, t.orderId], foreignColumns: [ordersReceived.tenantId, ordersReceived.id] }),
  foreignKey({ name: 'fg_quality_check_lines_item_fk', columns: [t.tenantId, t.itemId], foreignColumns: [items.tenantId, items.id] }),
  foreignKey({ name: 'fg_quality_check_lines_check_list_fk', columns: [t.tenantId, t.checkListId], foreignColumns: [qcCheckLists.tenantId, qcCheckLists.id] }),
]);

/** A closed job's figures as they stood when it closed (backend/docs/manufacturing-erp-flow.md F8) */
export interface ClosureFigures {
  toMake: number; received: number; accepted: number; rejected: number;
  materialIssued: number; materialReturned: number; materialUsed: number; operating: number; scrap?: number; total: number; perPiece: number;
}

/**
 * A job closed (manufacturing F8; ERPNext: the Work Order's Close): when, by whom and why, the status it closed from, its
 * figures frozen as they stood, and what the close did (the MRs whose holds it freed, the Operation Cards it
 * cancelled), so its Re-open puts those back. Re-opened: when, by whom and why (a new close is a new row)
 */
export const jobCardClosures = pgTable('job_card_closures', {
  id: uuid('id').primaryKey().defaultRandom(),
  tenantId: uuid('tenant_id').notNull().references(() => tenants.id),
  cardId: uuid('card_id').notNull(),
  fromStatus: text('from_status').notNull(),
  reason: text('reason').notNull(),
  figures: jsonb('figures').$type<ClosureFigures>().notNull(),
  freedMrIds: jsonb('freed_mr_ids').$type<string[]>().notNull().default([]),
  cancelledOpcIds: jsonb('cancelled_opc_ids').$type<string[]>().notNull().default([]),
  closedBy: uuid('closed_by'),
  closedAt: timestamp('closed_at', { withTimezone: true }).notNull().defaultNow(),
  reopenedBy: uuid('reopened_by'),
  reopenedAt: timestamp('reopened_at', { withTimezone: true }),
  reopenReason: text('reopen_reason'),
}, (t) => [
  unique('job_card_closures_tenant_id').on(t.tenantId, t.id),
  index('job_card_closures_card').on(t.tenantId, t.cardId),
  // One standing close per job
  uniqueIndex('job_card_closures_open').on(t.tenantId, t.cardId).where(sql`${t.reopenedAt} is null`),
  foreignKey({ name: 'job_card_closures_card_fk', columns: [t.tenantId, t.cardId], foreignColumns: [jobCards.tenantId, jobCards.id] }),
  foreignKey({ name: 'job_card_closures_closed_by_fk', columns: [t.tenantId, t.closedBy], foreignColumns: [users.tenantId, users.id] }),
  foreignKey({ name: 'job_card_closures_reopened_by_fk', columns: [t.tenantId, t.reopenedBy], foreignColumns: [users.tenantId, users.id] }),
]);

/**
 * A Downtime Entry (backend/docs/manufacturing-erp-flow.md F9; ERPNext: Downtime Entry): a machine stopped from–to,
 * why (a reason of kind downtime), who ran it and on which shift, and the Operation Card it stopped, if any. Running while
 * it has no end (the machine is down now), ended once it has one; cancelled with a reason. Never two of a machine at once
 */
export const downtimeEntries = pgTable('downtime_entries', {
  id: uuid('id').primaryKey(),
  tenantId: uuid('tenant_id').notNull().references(() => tenants.id),
  companyId: uuid('company_id').notNull(),
  plantId: uuid('plant_id').notNull(),
  machineId: uuid('machine_id').notNull(),
  reasonId: uuid('reason_id').notNull(),
  fromAt: timestamp('from_at', { withTimezone: true }).notNull(),
  toAt: timestamp('to_at', { withTimezone: true }),
  operatorId: uuid('operator_id'),
  shiftId: uuid('shift_id'),
  opcId: uuid('opc_id'),
  note: text('note'),
  createdBy: uuid('created_by'),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
}, (t) => [
  unique('downtime_entries_tenant_id').on(t.tenantId, t.id),
  index('downtime_entries_machine').on(t.tenantId, t.machineId, t.fromAt),
  index('downtime_entries_plant').on(t.tenantId, t.plantId, t.fromAt),
  index('downtime_entries_opc').on(t.tenantId, t.opcId),
  check('downtime_entries_times', sql`${t.toAt} is null or ${t.toAt} > ${t.fromAt}`),
  foreignKey({ name: 'downtime_entries_doc_fk', columns: [t.tenantId, t.id], foreignColumns: [documents.tenantId, documents.id] }),
  foreignKey({ name: 'downtime_entries_plant_fk', columns: [t.tenantId, t.plantId], foreignColumns: [plants.tenantId, plants.id] }),
  foreignKey({ name: 'downtime_entries_machine_fk', columns: [t.tenantId, t.machineId], foreignColumns: [machines.tenantId, machines.id] }),
  foreignKey({ name: 'downtime_entries_reason_fk', columns: [t.tenantId, t.reasonId], foreignColumns: [reasons.tenantId, reasons.id] }),
  foreignKey({ name: 'downtime_entries_operator_fk', columns: [t.tenantId, t.operatorId], foreignColumns: [floorPeople.tenantId, floorPeople.id] }),
  foreignKey({ name: 'downtime_entries_shift_fk', columns: [t.tenantId, t.shiftId], foreignColumns: [shifts.tenantId, shifts.id] }),
  foreignKey({ name: 'downtime_entries_opc_fk', columns: [t.tenantId, t.opcId], foreignColumns: [operationCards.tenantId, operationCards.id] }),
]);

/** A reprint of a job (F11): extra sheets asked on a supplementary MR, why, and the steps it re-opened for their second pass */
export const jobReprints = pgTable('job_reprints', {
  id: uuid('id').primaryKey().defaultRandom(),
  tenantId: uuid('tenant_id').notNull().references(() => tenants.id),
  cardId: uuid('card_id').notNull(),
  sheets: integer('sheets').notNull(),
  reasonId: uuid('reason_id').notNull(),
  note: text('note'),
  mrId: uuid('mr_id'),
  reopenedOpcIds: jsonb('reopened_opc_ids').$type<string[]>().notNull().default([]),
  createdBy: uuid('created_by'),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
}, (t) => [
  unique('job_reprints_tenant_id').on(t.tenantId, t.id),
  index('job_reprints_card').on(t.tenantId, t.cardId),
  check('job_reprints_sheets', sql`${t.sheets} > 0`),
  foreignKey({ name: 'job_reprints_card_fk', columns: [t.tenantId, t.cardId], foreignColumns: [jobCards.tenantId, jobCards.id] }),
  foreignKey({ name: 'job_reprints_reason_fk', columns: [t.tenantId, t.reasonId], foreignColumns: [reasons.tenantId, reasons.id] }),
]);

/** A product of a ganged job stopped (F11): its order went away; its untouched steps cancelled; resumed, they come back */
export const jobProductStops = pgTable('job_product_stops', {
  id: uuid('id').primaryKey().defaultRandom(),
  tenantId: uuid('tenant_id').notNull().references(() => tenants.id),
  cardId: uuid('card_id').notNull(),
  sobId: uuid('sob_id').notNull(),
  reason: text('reason').notNull(),
  cancelledOpcIds: jsonb('cancelled_opc_ids').$type<string[]>().notNull().default([]),
  stoppedBy: uuid('stopped_by'),
  stoppedAt: timestamp('stopped_at', { withTimezone: true }).notNull().defaultNow(),
  resumedBy: uuid('resumed_by'),
  resumedAt: timestamp('resumed_at', { withTimezone: true }),
}, (t) => [
  unique('job_product_stops_tenant_id').on(t.tenantId, t.id),
  uniqueIndex('job_product_stops_open').on(t.tenantId, t.cardId, t.sobId).where(sql`${t.resumedAt} is null`),
  foreignKey({ name: 'job_product_stops_card_fk', columns: [t.tenantId, t.cardId], foreignColumns: [jobCards.tenantId, jobCards.id] }),
]);

// A plant's holidays (F12) are a Holiday List now (src/db/schema/holiday-lists.ts, migration 0234: plant_holidays moved there)

/** A machine's own working hours (ERPNext: the Workstation's working hours): none, it works its plant's shifts */
export const machineWorkingHours = pgTable('machine_working_hours', {
  id: uuid('id').primaryKey().defaultRandom(),
  tenantId: uuid('tenant_id').notNull().references(() => tenants.id),
  machineId: uuid('machine_id').notNull(),
  startsAt: time('starts_at').notNull(),
  endsAt: time('ends_at').notNull(),
  /** ERPNext: Workstation Working Hour › Enabled (off: kept, not used) */
  enabled: boolean('enabled').notNull().default(true),
  createdBy: uuid('created_by'),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
}, (t) => [
  unique('machine_working_hours_tenant_id').on(t.tenantId, t.id),
  index('machine_working_hours_machine').on(t.tenantId, t.machineId),
  check('machine_working_hours_times', sql`${t.startsAt} <> ${t.endsAt}`),
  foreignKey({ name: 'machine_working_hours_machine_fk', columns: [t.tenantId, t.machineId], foreignColumns: [machines.tenantId, machines.id] }).onDelete('cascade'),
]);

/**
 * A run of an Operation Card on a machine (F13; ERPNext: the Job Card's time log): started on the machine screen, paused
 * or completed; one running per machine and per card. Its entry (rowId) is the card's entry its runs became
 */
export const operationCardTimers = pgTable('operation_card_timers', {
  id: uuid('id').primaryKey().defaultRandom(),
  tenantId: uuid('tenant_id').notNull().references(() => tenants.id),
  opcId: uuid('opc_id').notNull(),
  machineId: uuid('machine_id').notNull(),
  operatorId: uuid('operator_id'),
  startedAt: timestamp('started_at', { withTimezone: true }).notNull(),
  endedAt: timestamp('ended_at', { withTimezone: true }),
  rowId: uuid('row_id'),
  startedBy: uuid('started_by'),
  // Who ended it and how (0281, owner 2026-12-04): its Entries line says them
  endedBy: uuid('ended_by'),
  endedHow: text('ended_how'),
  /** The input it was started for (owner 2026-12-20, 0302: Start checks it against what may be taken), in the step's unit in */
  runSize: numeric('run_size', { precision: 14, scale: 3 }),
}, (t) => [
  unique('operation_card_timers_tenant_id').on(t.tenantId, t.id),
  check('operation_card_timers_run_size', sql`${t.runSize} is null or ${t.runSize} > 0`),
  check('operation_card_timers_ended_how', sql`${t.endedHow} is null or ${t.endedHow} in ('pause', 'complete', 'handover', 'urgent', 'downtime')`),
  index('operation_card_timers_opc').on(t.tenantId, t.opcId),
  uniqueIndex('operation_card_timers_running_machine').on(t.tenantId, t.machineId).where(sql`${t.endedAt} is null`),
  uniqueIndex('operation_card_timers_running_card').on(t.tenantId, t.opcId).where(sql`${t.endedAt} is null`),
  check('operation_card_timers_times', sql`${t.endedAt} is null or ${t.endedAt} >= ${t.startedAt}`),
  foreignKey({ name: 'operation_card_timers_opc_fk', columns: [t.tenantId, t.opcId], foreignColumns: [operationCards.tenantId, operationCards.id] }),
  foreignKey({ name: 'operation_card_timers_machine_fk', columns: [t.tenantId, t.machineId], foreignColumns: [machines.tenantId, machines.id] }),
  foreignKey({ name: 'operation_card_timers_operator_fk', columns: [t.tenantId, t.operatorId], foreignColumns: [floorPeople.tenantId, floorPeople.id] }),
  foreignKey({ name: 'operation_card_timers_row_fk', columns: [t.tenantId, t.rowId], foreignColumns: [operationCardRows.tenantId, operationCardRows.id] }),
]);

/** What an inward brought back of one challan line: back into the work in process, and used up at the job worker */
export interface JobWorkInwardLine { lineNo: number; back: number; used: number }

/**
 * A Job Work Challan (doc type JWC; GST Rule 55 delivery challan): a job's work in process sent to a job worker for an
 * outside step (its Operation Card), posted `to_job_worker` (the job's still, at the job worker's place). Due back within
 * a year (section 143); its inwards bring it back
 */
export const jobWorkChallans = pgTable('job_work_challans', {
  id: uuid('id').primaryKey(),
  tenantId: uuid('tenant_id').notNull().references(() => tenants.id),
  companyId: uuid('company_id').notNull(),
  plantId: uuid('plant_id').notNull(),
  cardId: uuid('card_id').notNull(),
  opcId: uuid('opc_id').notNull(),
  supplierId: uuid('supplier_id').notNull(),
  // ERPNext's Stock Entry Type, of purpose Send to Subcontractor (0233: never empty in the database, its trigger gives the standard type)
  stockEntryTypeId: uuid('stock_entry_type_id'),
  challanDate: date('challan_date').notNull(),
  dueBack: date('due_back').notNull(),
  vehicleNo: text('vehicle_no'),
  note: text('note'),
  materialDocId: uuid('material_doc_id'),
  // The job worker's charge a unit of the step's good (ERPNext: the subcontracted service's rate); none: not charged
  rate: numeric('rate', { precision: 14, scale: 4 }),
  // Owner 2026-11-26: the step's pieces it carries (its input unit); a rework challan takes rejected pieces back
  pieces: numeric('pieces', { precision: 18, scale: 3 }),
  kind: text('kind').notNull().default('send').$type<'send' | 'rework'>(),
  parentId: uuid('parent_id'),
  // A draft moves nothing; its Submit sends the goods
  submittedAt: timestamp('submitted_at', { withTimezone: true }),
  // The Subcontracting Order it was made from (ERPNext: Send to Subcontractor against the order); none: made before 0273
  // (its foreign key is the migration's: the orders are declared below)
  subcontractingOrderId: uuid('subcontracting_order_id'),
  createdBy: uuid('created_by'),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
}, (t) => [
  unique('job_work_challans_tenant_id').on(t.tenantId, t.id),
  index('job_work_challans_subcontracting_order_id_fk_idx').on(t.tenantId, t.subcontractingOrderId),
  check('job_work_challans_kind', sql`${t.kind} in ('send', 'rework')`),
  check('job_work_challans_pieces', sql`${t.pieces} is null or ${t.pieces} > 0`),
  check('job_work_challans_rate', sql`${t.rate} is null or ${t.rate} >= 0`),
  index('job_work_challans_card').on(t.tenantId, t.cardId),
  index('job_work_challans_supplier').on(t.tenantId, t.supplierId, t.challanDate),
  foreignKey({ name: 'job_work_challans_doc_fk', columns: [t.tenantId, t.id], foreignColumns: [documents.tenantId, documents.id] }),
  foreignKey({ name: 'job_work_challans_card_fk', columns: [t.tenantId, t.cardId], foreignColumns: [jobCards.tenantId, jobCards.id] }),
  foreignKey({ name: 'job_work_challans_opc_fk', columns: [t.tenantId, t.opcId], foreignColumns: [operationCards.tenantId, operationCards.id] }),
  foreignKey({ name: 'job_work_challans_supplier_fk', columns: [t.tenantId, t.supplierId], foreignColumns: [suppliers.tenantId, suppliers.id] }),
]);

/** A lot on a challan: its item and batch, how much went, at what value, as the challan describes it */
export const jobWorkChallanLines = pgTable('job_work_challan_lines', {
  id: uuid('id').primaryKey().defaultRandom(),
  tenantId: uuid('tenant_id').notNull().references(() => tenants.id),
  challanId: uuid('challan_id').notNull(),
  lineNo: integer('line_no').notNull(),
  itemId: uuid('item_id').notNull(),
  batch: text('batch').notNull().default(''),
  quantity: numeric('quantity', { precision: 18, scale: 3 }).notNull(),
  value: numeric('value', { precision: 18, scale: 4 }).notNull().default('0'),
  description: text('description'),
  // The job's work in process, or store material the job worker works with (ERPNext: supplied items): its store lot
  source: text('source').notNull().default('wip').$type<'wip' | 'store'>(),
  storeLocationId: uuid('store_location_id'),
  // The job's MR line it went against (issued to the job, taking that line's hold); none: free stock
  mrLineId: uuid('mr_line_id'),
}, (t) => [
  unique('job_work_challan_lines_tenant_id').on(t.tenantId, t.id),
  check('job_work_challan_lines_source', sql`${t.source} in ('wip', 'store') and ((${t.source} = 'store') = (${t.storeLocationId} is not null))`),
  index('job_work_challan_lines_challan').on(t.tenantId, t.challanId),
  check('job_work_challan_lines_quantity', sql`${t.quantity} > 0`),
  foreignKey({ name: 'job_work_challan_lines_challan_fk', columns: [t.tenantId, t.challanId], foreignColumns: [jobWorkChallans.tenantId, jobWorkChallans.id] }).onDelete('cascade'),
  foreignKey({ name: 'job_work_challan_lines_item_fk', columns: [t.tenantId, t.itemId], foreignColumns: [items.tenantId, items.id] }),
  foreignKey({ name: 'job_work_challan_lines_mr_line_fk', columns: [t.tenantId, t.mrLineId], foreignColumns: [mrLines.tenantId, mrLines.id] }),
  foreignKey({ name: 'job_work_challan_lines_location_fk', columns: [t.tenantId, t.storeLocationId], foreignColumns: [storageLocations.tenantId, storageLocations.id] }),
]);

/**
 * An inward from the job worker against a challan: per line what came back (`back_from_job_worker`, into the job's work
 * in process) and what was used up there (`used_at_job_worker`), and the outside step's entry it made (its good and
 * waste). Cancelled with a reason while that entry is the step's latest
 */
export const jobWorkInwards = pgTable('job_work_inwards', {
  id: uuid('id').primaryKey().defaultRandom(),
  tenantId: uuid('tenant_id').notNull().references(() => tenants.id),
  challanId: uuid('challan_id').notNull(),
  inwardNo: integer('inward_no').notNull(),
  inwardDate: date('inward_date').notNull(),
  supplierDocNo: text('supplier_doc_no'),
  lines: jsonb('lines').$type<JobWorkInwardLine[]>().notNull(),
  rowId: uuid('row_id'),
  backDocId: uuid('back_doc_id'),
  usedDocId: uuid('used_doc_id'),
  // The job worker's charge for its good: the challan's rate × the step's good on its entry
  serviceAmount: numeric('service_amount', { precision: 14, scale: 2 }).notNull().default('0'),
  // Owner 2026-11-26: the pieces that came back wait for their QC; accepted are the step's good, rejected go back to
  // the job worker (rework) or are waste
  received: numeric('received', { precision: 18, scale: 3 }),
  qcStatus: text('qc_status').notNull().default('accepted').$type<'pending' | 'accepted' | 'rejected' | 'partly'>(),
  accepted: numeric('accepted', { precision: 18, scale: 3 }),
  rejected: numeric('rejected', { precision: 18, scale: 3 }),
  // hold (owner 2026-12-04): rejected, waiting for a Rejection Note's decision (rework, scrap or waste)
  rejectedAs: text('rejected_as').$type<'rework' | 'waste' | 'hold'>(),
  qcReason: text('qc_reason'),
  // Return QC (owner 2026-12-14): its process's QC template, each parameter marked Pass or Defect
  qcMarks: jsonb('qc_marks').$type<QcReading[]>(),
  qcBy: uuid('qc_by'),
  qcAt: timestamp('qc_at', { withTimezone: true }),
  reworkId: uuid('rework_id'),
  cancelledAt: timestamp('cancelled_at', { withTimezone: true }),
  cancelReason: text('cancel_reason'),
  createdBy: uuid('created_by'),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
}, (t) => [
  unique('job_work_inwards_tenant_id').on(t.tenantId, t.id),
  uniqueIndex('job_work_inwards_no').on(t.tenantId, t.challanId, t.inwardNo),
  check('job_work_inwards_qc', sql`${t.qcStatus} in ('pending', 'accepted', 'rejected', 'partly') and (${t.rejectedAs} is null or ${t.rejectedAs} in ('rework', 'waste', 'hold'))`),
  check('job_work_inwards_qc_marks', sql`${t.qcMarks} is null or jsonb_typeof(${t.qcMarks}) = 'array'`),
  foreignKey({ name: 'job_work_inwards_challan_fk', columns: [t.tenantId, t.challanId], foreignColumns: [jobWorkChallans.tenantId, jobWorkChallans.id] }),
  foreignKey({ name: 'job_work_inwards_row_fk', columns: [t.tenantId, t.rowId], foreignColumns: [operationCardRows.tenantId, operationCardRows.id] }),
]);

/** A job worker's bill against a challan (ERPNext: the Purchase Invoice of the subcontracted service); cancelled with a reason */
export const jobWorkBills = pgTable('job_work_bills', {
  id: uuid('id').primaryKey().defaultRandom(),
  tenantId: uuid('tenant_id').notNull().references(() => tenants.id),
  challanId: uuid('challan_id').notNull(),
  billNo: text('bill_no').notNull(),
  billDate: date('bill_date').notNull(),
  amount: numeric('amount', { precision: 14, scale: 2 }).notNull(),
  taxAmount: numeric('tax_amount', { precision: 14, scale: 2 }).notNull().default('0'),
  note: text('note'),
  createdBy: uuid('created_by'),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  cancelledAt: timestamp('cancelled_at', { withTimezone: true }),
  cancelReason: text('cancel_reason'),
}, (t) => [
  unique('job_work_bills_tenant_id').on(t.tenantId, t.id),
  uniqueIndex('job_work_bills_no').on(t.tenantId, t.challanId, sql`lower(${t.billNo})`).where(sql`${t.cancelledAt} is null`),
  check('job_work_bills_amounts', sql`${t.amount} > 0 and ${t.taxAmount} >= 0`),
  foreignKey({ name: 'job_work_bills_challan_fk', columns: [t.tenantId, t.challanId], foreignColumns: [jobWorkChallans.tenantId, jobWorkChallans.id] }),
]);

/** A draft Production Receipt (owner 2026-12-02; ERPNext: Finish makes a draft Manufacture entry): nothing moves until its Submit */
export interface ReceiptDraftLine { sobId: string; orderId: string; quantity: number }
export const productionReceiptDrafts = pgTable('production_receipt_drafts', {
  id: uuid('id').primaryKey(),
  tenantId: uuid('tenant_id').notNull().references(() => tenants.id),
  companyId: uuid('company_id').notNull(),
  plantId: uuid('plant_id').notNull(),
  cardId: uuid('card_id').notNull(),
  receiptDate: date('receipt_date').notNull(),
  final: boolean('final').notNull().default(false),
  lines: jsonb('lines').$type<ReceiptDraftLine[]>().notNull().default([]),
  // Scrap weighed (none: the estimate at Submit)
  scrapKg: numeric('scrap_kg', { precision: 14, scale: 3 }),
  note: text('note'),
  // Drafted by itself when the job's production finished
  auto: boolean('auto').notNull().default(false),
  // Submitted or cancelled: a job has one open draft at most
  closedAt: timestamp('closed_at', { withTimezone: true }),
  createdBy: uuid('created_by'),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
}, (t) => [
  unique('production_receipt_drafts_tenant_id').on(t.tenantId, t.id),
  index('production_receipt_drafts_company_id_fk_idx').on(t.tenantId, t.companyId),
  index('production_receipt_drafts_plant_id_fk_idx').on(t.tenantId, t.plantId),
  index('production_receipt_drafts_card_id_fk_idx').on(t.tenantId, t.cardId),
  uniqueIndex('production_receipt_drafts_one_open').on(t.cardId).where(sql`${t.closedAt} is null`),
  check('production_receipt_drafts_scrap', sql`${t.scrapKg} is null or ${t.scrapKg} >= 0`),
  check('production_receipt_drafts_note', sql`${t.note} is null or length(${t.note}) <= 1000`),
  foreignKey({ name: 'production_receipt_drafts_doc_fk', columns: [t.tenantId, t.id], foreignColumns: [documents.tenantId, documents.id] }),
  foreignKey({ name: 'production_receipt_drafts_card_fk', columns: [t.tenantId, t.cardId], foreignColumns: [jobCards.tenantId, jobCards.id] }),
]);

/**
 * A Subcontracting Order (doc type SCO; ERPNext: Subcontracting Order, owner 2026-12-02, no BOM): an outside step's order
 * to its job worker for the step's service (its process) on a quantity of the step's pieces at a rate; Required By.
 * Draft → Open → Partial Material Transferred → Material Transferred → Partially Received → Completed; Closed; Cancelled
 */
export const subcontractingOrders = pgTable('subcontracting_orders', {
  id: uuid('id').primaryKey(),
  tenantId: uuid('tenant_id').notNull().references(() => tenants.id),
  companyId: uuid('company_id').notNull(),
  plantId: uuid('plant_id').notNull(),
  opcId: uuid('opc_id').notNull(),
  cardId: uuid('card_id').notNull(),
  supplierId: uuid('supplier_id').notNull(),
  transactionDate: date('transaction_date').notNull(),
  // Required By
  scheduleDate: date('schedule_date').notNull(),
  // The step's pieces (its input unit) the job worker does
  qty: numeric('qty', { precision: 18, scale: 3 }).notNull(),
  // The service's rate a piece (Amount = Qty × Rate); the bill is the accounts software's
  rate: numeric('rate', { precision: 14, scale: 4 }).notNull().default('0'),
  note: text('note'),
  // What goes with the work (0282): tools, store material, reference samples
  goesWith: jsonb('goes_with').$type<{ kind: 'tool' | 'inventory' | 'reference'; toolId?: string | null; itemId?: string | null; name: string; quantity?: number | null; uom?: string | null; note?: string | null }[]>().notNull().default([]),
  submittedAt: timestamp('submitted_at', { withTimezone: true }),
  closedAt: timestamp('closed_at', { withTimezone: true }),
  cancelledAt: timestamp('cancelled_at', { withTimezone: true }),
  cancelReason: text('cancel_reason'),
  createdBy: uuid('created_by'),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
}, (t) => [
  unique('subcontracting_orders_tenant_id').on(t.tenantId, t.id),
  index('subcontracting_orders_company_id_fk_idx').on(t.tenantId, t.companyId),
  index('subcontracting_orders_plant_id_fk_idx').on(t.tenantId, t.plantId),
  index('subcontracting_orders_opc_id_fk_idx').on(t.tenantId, t.opcId),
  index('subcontracting_orders_card_id_fk_idx').on(t.tenantId, t.cardId),
  index('subcontracting_orders_supplier_id_fk_idx').on(t.tenantId, t.supplierId),
  check('subcontracting_orders_qty', sql`${t.qty} > 0`),
  check('subcontracting_orders_rate', sql`${t.rate} >= 0`),
  check('subcontracting_orders_dates', sql`${t.scheduleDate} >= ${t.transactionDate}`),
  check('subcontracting_orders_note', sql`${t.note} is null or length(${t.note}) <= 1000`),
  foreignKey({ name: 'subcontracting_orders_doc_fk', columns: [t.tenantId, t.id], foreignColumns: [documents.tenantId, documents.id] }),
  foreignKey({ name: 'subcontracting_orders_opc_fk', columns: [t.tenantId, t.opcId], foreignColumns: [operationCards.tenantId, operationCards.id] }),
  foreignKey({ name: 'subcontracting_orders_card_fk', columns: [t.tenantId, t.cardId], foreignColumns: [jobCards.tenantId, jobCards.id] }),
  foreignKey({ name: 'subcontracting_orders_supplier_fk', columns: [t.tenantId, t.supplierId], foreignColumns: [suppliers.tenantId, suppliers.id] }),
]);

/**
 * A Subcontracting Receipt (doc type SCR; ERPNext: Subcontracting Receipt): what came back against an order. A draft
 * moves nothing; its Submit records each challan's inward and QC (Accepted / Rejected Qty). Completed; Cancelled
 */
export const subcontractingReceipts = pgTable('subcontracting_receipts', {
  id: uuid('id').primaryKey(),
  tenantId: uuid('tenant_id').notNull().references(() => tenants.id),
  companyId: uuid('company_id').notNull(),
  plantId: uuid('plant_id').notNull(),
  scoId: uuid('sco_id').notNull(),
  supplierId: uuid('supplier_id').notNull(),
  postingDate: date('posting_date').notNull(),
  // The job worker's own challan or delivery note number
  supplierDocNo: text('supplier_doc_no'),
  vehicleNo: text('vehicle_no'),
  remarks: text('remarks'),
  // The step's last: it is complete with it (what is not accounted for is its waste)
  isFinal: boolean('is_final').notNull().default(false),
  submittedAt: timestamp('submitted_at', { withTimezone: true }),
  cancelledAt: timestamp('cancelled_at', { withTimezone: true }),
  cancelReason: text('cancel_reason'),
  createdBy: uuid('created_by'),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
}, (t) => [
  unique('subcontracting_receipts_tenant_id').on(t.tenantId, t.id),
  index('subcontracting_receipts_company_id_fk_idx').on(t.tenantId, t.companyId),
  index('subcontracting_receipts_plant_id_fk_idx').on(t.tenantId, t.plantId),
  index('subcontracting_receipts_sco_id_fk_idx').on(t.tenantId, t.scoId),
  index('subcontracting_receipts_supplier_id_fk_idx').on(t.tenantId, t.supplierId),
  check('subcontracting_receipts_remarks', sql`${t.remarks} is null or length(${t.remarks}) <= 1000`),
  foreignKey({ name: 'subcontracting_receipts_doc_fk', columns: [t.tenantId, t.id], foreignColumns: [documents.tenantId, documents.id] }),
  foreignKey({ name: 'subcontracting_receipts_sco_fk', columns: [t.tenantId, t.scoId], foreignColumns: [subcontractingOrders.tenantId, subcontractingOrders.id] }),
  foreignKey({ name: 'subcontracting_receipts_supplier_fk', columns: [t.tenantId, t.supplierId], foreignColumns: [suppliers.tenantId, suppliers.id] }),
]);

/** A receipt's row: one challan's Received, Accepted and Rejected Qty, what the rejected are and why, the consumed lines */
export const subcontractingReceiptItems = pgTable('subcontracting_receipt_items', {
  id: uuid('id').primaryKey().defaultRandom(),
  tenantId: uuid('tenant_id').notNull().references(() => tenants.id),
  receiptId: uuid('receipt_id').notNull(),
  lineNo: integer('line_no').notNull().$defaultFn(() => sql`null`),
  challanId: uuid('challan_id').notNull(),
  receivedQty: numeric('received_qty', { precision: 18, scale: 3 }).notNull(),
  acceptedQty: numeric('accepted_qty', { precision: 18, scale: 3 }).notNull().default('0'),
  rejectedQty: numeric('rejected_qty', { precision: 18, scale: 3 }).notNull().default('0'),
  rejectedAs: text('rejected_as').$type<'rework' | 'waste'>(),
  rejectionReason: text('rejection_reason'),
  wasteReasonId: uuid('waste_reason_id'),
  // Consumed: per challan line what came back and what was used up there (none: in the share of the pieces back)
  lines: jsonb('lines').$type<JobWorkInwardLine[]>(),
  // The challan's inward its Submit recorded
  inwardNo: integer('inward_no'),
  // What did not come back and will not (0284): the job worker's waste, its own inward
  shortQty: numeric('short_qty', { precision: 18, scale: 3 }).notNull().default('0'),
  shortInwardNo: integer('short_inward_no'),
}, (t) => [
  unique('subcontracting_receipt_items_tenant_id').on(t.tenantId, t.id),
  index('subcontracting_receipt_items_receipt_id_fk_idx').on(t.tenantId, t.receiptId),
  index('subcontracting_receipt_items_challan_id_fk_idx').on(t.tenantId, t.challanId),
  index('subcontracting_receipt_items_waste_reason_id_fk_idx').on(t.tenantId, t.wasteReasonId),
  uniqueIndex('subcontracting_receipt_items_line_no').on(t.receiptId, t.lineNo),
  uniqueIndex('subcontracting_receipt_items_once').on(t.receiptId, t.challanId),
  check('subcontracting_receipt_items_line_no_positive', sql`${t.lineNo} > 0`),
  check('subcontracting_receipt_items_qty', sql`${t.receivedQty} > 0 and ${t.acceptedQty} >= 0 and ${t.rejectedQty} >= 0`),
  check('subcontracting_receipt_items_rejected_as', sql`${t.rejectedAs} is null or ${t.rejectedAs} in ('rework', 'waste')`),
  foreignKey({ name: 'subcontracting_receipt_items_receipt_fk', columns: [t.tenantId, t.receiptId], foreignColumns: [subcontractingReceipts.tenantId, subcontractingReceipts.id] }).onDelete('cascade'),
  foreignKey({ name: 'subcontracting_receipt_items_challan_fk', columns: [t.tenantId, t.challanId], foreignColumns: [jobWorkChallans.tenantId, jobWorkChallans.id] }),
  foreignKey({ name: 'subcontracting_receipt_items_waste_reason_fk', columns: [t.tenantId, t.wasteReasonId], foreignColumns: [reasons.tenantId, reasons.id] }),
]);

/** A Scrap Sale (doc type SCS): scrap sold out of the plant's scrap yard to a buyer, by weight at a price */
export const scrapSales = pgTable('scrap_sales', {
  id: uuid('id').primaryKey(),
  tenantId: uuid('tenant_id').notNull().references(() => tenants.id),
  companyId: uuid('company_id').notNull(),
  plantId: uuid('plant_id').notNull(),
  buyer: text('buyer').notNull(),
  saleDate: date('sale_date').notNull(),
  vehicleNo: text('vehicle_no'),
  note: text('note'),
  materialDocId: uuid('material_doc_id'),
  createdBy: uuid('created_by'),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
}, (t) => [
  unique('scrap_sales_tenant_id').on(t.tenantId, t.id),
  index('scrap_sales_plant').on(t.tenantId, t.plantId, t.saleDate),
  foreignKey({ name: 'scrap_sales_doc_fk', columns: [t.tenantId, t.id], foreignColumns: [documents.tenantId, documents.id] }),
  foreignKey({ name: 'scrap_sales_plant_fk', columns: [t.tenantId, t.plantId], foreignColumns: [plants.tenantId, plants.id] }),
]);

/**
 * Finished goods written off or moved to another order of the same product (owner 2026-11-22; SAP 551 / 413): one lot of
 * an order's finished goods, how much, why. Its stock moves on its posting; cancelled with a reason, the posting reversed
 */
export const fgMoves = pgTable('fg_moves', {
  id: uuid('id').primaryKey(),
  tenantId: uuid('tenant_id').notNull().references(() => tenants.id),
  companyId: uuid('company_id').notNull(),
  plantId: uuid('plant_id').notNull(),
  // write_off | to_order | release (from quarantine to usable)
  kind: text('kind').notNull(),
  itemId: uuid('item_id').notNull(),
  storageLocationId: uuid('storage_location_id').notNull(),
  batch: text('batch').notNull(),
  stockType: text('stock_type').notNull(),
  orderId: uuid('order_id').notNull(),
  toOrderId: uuid('to_order_id'),
  quantity: numeric('quantity', { precision: 14, scale: 3 }).notNull(),
  moveDate: date('move_date').notNull(),
  // A write-off's reason: the Reasons master's (kind fg_write_off)
  reasonId: uuid('reason_id'),
  note: text('note'),
  materialDocId: uuid('material_doc_id'),
  createdBy: uuid('created_by'),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
}, (t) => [
  unique('fg_moves_tenant_id').on(t.tenantId, t.id),
  index('fg_moves_plant').on(t.tenantId, t.plantId, t.moveDate),
  check('fg_moves_kind', sql`${t.kind} in ('write_off', 'to_order', 'release') and ${t.quantity} > 0 and (${t.kind} = 'to_order') = (${t.toOrderId} is not null)`),
  check('fg_moves_stock_type', sql`${t.stockType} in ('unrestricted', 'quality', 'blocked')`),
  foreignKey({ name: 'fg_moves_doc_fk', columns: [t.tenantId, t.id], foreignColumns: [documents.tenantId, documents.id] }),
  foreignKey({ name: 'fg_moves_plant_fk', columns: [t.tenantId, t.plantId], foreignColumns: [plants.tenantId, plants.id] }),
  foreignKey({ name: 'fg_moves_item_fk', columns: [t.tenantId, t.itemId], foreignColumns: [items.tenantId, items.id] }),
  foreignKey({ name: 'fg_moves_location_fk', columns: [t.tenantId, t.storageLocationId], foreignColumns: [storageLocations.tenantId, storageLocations.id] }),
  foreignKey({ name: 'fg_moves_order_fk', columns: [t.tenantId, t.orderId], foreignColumns: [ordersReceived.tenantId, ordersReceived.id] }),
  foreignKey({ name: 'fg_moves_to_order_fk', columns: [t.tenantId, t.toOrderId], foreignColumns: [ordersReceived.tenantId, ordersReceived.id] }),
  foreignKey({ name: 'fg_moves_material_doc_fk', columns: [t.tenantId, t.materialDocId], foreignColumns: [materialDocuments.tenantId, materialDocuments.id] }),
  foreignKey({ name: 'fg_moves_reason_fk', columns: [t.tenantId, t.reasonId], foreignColumns: [reasons.tenantId, reasons.id] }),
]);

/** A scrap item sold: how much, at what price, and the book value it left the yard with */
export const scrapSaleLines = pgTable('scrap_sale_lines', {
  id: uuid('id').primaryKey().defaultRandom(),
  tenantId: uuid('tenant_id').notNull().references(() => tenants.id),
  saleId: uuid('sale_id').notNull(),
  lineNo: integer('line_no').notNull(),
  itemId: uuid('item_id').notNull(),
  quantity: numeric('quantity', { precision: 14, scale: 3 }).notNull(),
  rate: numeric('rate', { precision: 18, scale: 4 }).notNull(),
  bookValue: numeric('book_value', { precision: 18, scale: 4 }).notNull().default('0'),
}, (t) => [
  unique('scrap_sale_lines_tenant_id').on(t.tenantId, t.id),
  index('scrap_sale_lines_sale').on(t.tenantId, t.saleId),
  check('scrap_sale_lines_quantity', sql`${t.quantity} > 0 and ${t.rate} >= 0`),
  foreignKey({ name: 'scrap_sale_lines_sale_fk', columns: [t.tenantId, t.saleId], foreignColumns: [scrapSales.tenantId, scrapSales.id] }).onDelete('cascade'),
  foreignKey({ name: 'scrap_sale_lines_item_fk', columns: [t.tenantId, t.itemId], foreignColumns: [items.tenantId, items.id] }),
]);

/**
 * What a job's stop, completion or close freed of its MRs' holds (ERPNext: the Work Order's reservation released when it
 * is Stopped, Completed or Closed): the MRs closed then, opened again (holding again) when it goes on
 */
export const jobHoldReleases = pgTable('job_hold_releases', {
  id: uuid('id').primaryKey().defaultRandom(),
  tenantId: uuid('tenant_id').notNull().references(() => tenants.id),
  cardId: uuid('card_id').notNull(),
  cause: text('cause').notNull().$type<'stopped' | 'completed' | 'closed'>(),
  mrIds: jsonb('mr_ids').notNull().$type<string[]>().default([]),
  releasedBy: uuid('released_by'),
  releasedAt: timestamp('released_at', { withTimezone: true }).notNull().defaultNow(),
  restoredBy: uuid('restored_by'),
  restoredAt: timestamp('restored_at', { withTimezone: true }),
}, (t) => [
  unique('job_hold_releases_tenant_id').on(t.tenantId, t.id),
  index('job_hold_releases_card').on(t.tenantId, t.cardId),
  check('job_hold_releases_cause', sql`${t.cause} in ('stopped', 'completed', 'closed')`),
  foreignKey({ name: 'job_hold_releases_card_fk', columns: [t.tenantId, t.cardId], foreignColumns: [jobCards.tenantId, jobCards.id] }),
]);

/** What a receipt charged of each step's machine and labour time (ERPNext: the Manufacture entry's operating cost per operation) */
export const productionReceiptOperations = pgTable('production_receipt_operations', {
  id: uuid('id').primaryKey().defaultRandom(),
  tenantId: uuid('tenant_id').notNull().references(() => tenants.id),
  receiptId: uuid('receipt_id').notNull(),
  // Its order within the receipt (0205): numbered by the database (next_line_no) when not given
  lineNo: integer('line_no').notNull().$defaultFn(() => sql`null`),
  opcId: uuid('opc_id').notNull(),
  pieces: numeric('pieces', { precision: 14, scale: 3 }).notNull().default('0'),
  cost: numeric('cost', { precision: 14, scale: 4 }).notNull().default('0'),
}, (t) => [
  unique('production_receipt_operations_tenant_id').on(t.tenantId, t.id),
  index('production_receipt_operations_opc').on(t.tenantId, t.opcId),
  index('production_receipt_operations_receipt').on(t.tenantId, t.receiptId),
  foreignKey({ name: 'production_receipt_operations_receipt_fk', columns: [t.tenantId, t.receiptId], foreignColumns: [productionReceipts.tenantId, productionReceipts.id] }).onDelete('cascade'),
  foreignKey({ name: 'production_receipt_operations_opc_fk', columns: [t.tenantId, t.opcId], foreignColumns: [operationCards.tenantId, operationCards.id] }),
]);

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
  status: integer('status').notNull().default(1),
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
  expected: text('expected'),
  unit: text('unit'),
  // Asked only of a job with one of these steps (Glue bond: pasting); none: of every job
  whenOperations: text('when_operations').array().notNull().default(sql`'{}'::text[]`),
}, (t) => [
  unique('qc_check_list_parameters_tenant_id').on(t.tenantId, t.id),
  uniqueIndex('qc_check_list_parameters_seq').on(t.tenantId, t.listId, t.seq),
  check('qc_check_list_parameters_range', sql`${t.minValue} is null or ${t.maxValue} is null or ${t.minValue} <= ${t.maxValue}`),
  foreignKey({ name: 'qc_check_list_parameters_list_fk', columns: [t.tenantId, t.listId], foreignColumns: [qcCheckLists.tenantId, qcCheckLists.id] }).onDelete('cascade'),
]);

/**
 * An IPQC Request (doc type IPQC, IPQC-{YYYY}-{####}; owner 2026-12-14, the final flow): a step's Complete (an entry
 * with good output, of a process whose QC is required) asks QC to inspect that batch. Pending → Inspected (a check
 * decided all of it; Pending again when that check is cancelled); Cancelled when its entry is reversed. opc_id: the step
 * it counts for; source_opc_id and row_id: the card and entry that raised it (a corrective card's for reworked pieces).
 * Its quantity is in the step's unit in
 */
/**
 * First-piece QC (owner 2026-12-20, plan.txt Step 16; 0301): a step of a process ticked on the Process Master makes no
 * good output until QC passed a first piece of it. One row per ask: requested → passed | failed (a fail asks again)
 */
export const firstPieceChecks = pgTable('first_piece_checks', {
  id: uuid('id').primaryKey().defaultRandom(),
  tenantId: uuid('tenant_id').notNull().references(() => tenants.id),
  companyId: uuid('company_id').notNull(),
  plantId: uuid('plant_id').notNull(),
  opcId: uuid('opc_id').notNull(),
  cardId: uuid('card_id').notNull(),
  status: text('status').notNull().default('requested').$type<'requested' | 'passed' | 'failed'>(),
  /** The process's QC template marked Pass or Defect (none: no template, QC passed or failed it as a whole) */
  checks: jsonb('checks').$type<QcReading[]>(),
  note: text('note'),
  requestedBy: uuid('requested_by'),
  requestedAt: timestamp('requested_at', { withTimezone: true }),
  decidedBy: uuid('decided_by'),
  decidedAt: timestamp('decided_at', { withTimezone: true }),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
}, (t) => [
  unique('first_piece_checks_tenant_id').on(t.tenantId, t.id),
  check('first_piece_checks_status', sql`${t.status} in ('requested', 'passed', 'failed')`),
  check('first_piece_checks_decided', sql`(${t.status} = 'requested') = (${t.decidedAt} is null)`),
  check('first_piece_checks_checks', sql`${t.checks} is null or jsonb_typeof(${t.checks}) = 'array'`),
  check('first_piece_checks_note', sql`${t.note} is null or length(${t.note}) <= 500`),
  foreignKey({ name: 'first_piece_checks_company_fk', columns: [t.tenantId, t.companyId], foreignColumns: [companies.tenantId, companies.id] }),
  foreignKey({ name: 'first_piece_checks_plant_fk', columns: [t.tenantId, t.plantId], foreignColumns: [plants.tenantId, plants.id] }),
  foreignKey({ name: 'first_piece_checks_opc_fk', columns: [t.tenantId, t.opcId], foreignColumns: [operationCards.tenantId, operationCards.id] }),
  foreignKey({ name: 'first_piece_checks_card_fk', columns: [t.tenantId, t.cardId], foreignColumns: [jobCards.tenantId, jobCards.id] }),
  index('first_piece_checks_company_id_fk_idx').on(t.tenantId, t.companyId),
  index('first_piece_checks_plant_id_fk_idx').on(t.tenantId, t.plantId),
  index('first_piece_checks_opc_id_fk_idx').on(t.tenantId, t.opcId),
  index('first_piece_checks_card_id_fk_idx').on(t.tenantId, t.cardId),
]);

export const processQcRequests = pgTable('process_qc_requests', {
  id: uuid('id').primaryKey(),
  tenantId: uuid('tenant_id').notNull().references(() => tenants.id),
  companyId: uuid('company_id').notNull(),
  plantId: uuid('plant_id').notNull(),
  opcId: uuid('opc_id').notNull(),
  cardId: uuid('card_id').notNull(),
  sourceOpcId: uuid('source_opc_id').notNull(),
  rowId: uuid('row_id').notNull(),
  quantity: numeric('quantity', { precision: 14, scale: 3 }).notNull(),
  unit: text('unit').notNull(),
  createdBy: uuid('created_by'),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
}, (t) => [
  unique('process_qc_requests_tenant_id').on(t.tenantId, t.id),
  unique('process_qc_requests_row').on(t.tenantId, t.rowId),
  check('process_qc_requests_qty', sql`${t.quantity} > 0`),
  index('process_qc_requests_company_id_fk_idx').on(t.tenantId, t.companyId),
  index('process_qc_requests_plant_id_fk_idx').on(t.tenantId, t.plantId),
  index('process_qc_requests_opc_id_fk_idx').on(t.tenantId, t.opcId),
  index('process_qc_requests_card_id_fk_idx').on(t.tenantId, t.cardId),
  index('process_qc_requests_source_opc_id_fk_idx').on(t.tenantId, t.sourceOpcId),
  foreignKey({ name: 'process_qc_requests_doc_fk', columns: [t.tenantId, t.id], foreignColumns: [documents.tenantId, documents.id] }),
  foreignKey({ name: 'process_qc_requests_opc_fk', columns: [t.tenantId, t.opcId], foreignColumns: [operationCards.tenantId, operationCards.id] }),
  foreignKey({ name: 'process_qc_requests_card_fk', columns: [t.tenantId, t.cardId], foreignColumns: [jobCards.tenantId, jobCards.id] }),
  foreignKey({ name: 'process_qc_requests_source_opc_fk', columns: [t.tenantId, t.sourceOpcId], foreignColumns: [operationCards.tenantId, operationCards.id] }),
  foreignKey({ name: 'process_qc_requests_row_fk', columns: [t.tenantId, t.rowId], foreignColumns: [operationCardRows.tenantId, operationCardRows.id] }),
]);

/**
 * An in-process quality check of an Operation Card (doc type PQC; J5; ERPNext: Quality Inspection of type In Process
 * against a Job Card): its readings on its operation's check list, accepted or rejected; no stock moves
 */
export const processQualityChecks = pgTable('process_quality_checks', {
  id: uuid('id').primaryKey(),
  tenantId: uuid('tenant_id').notNull().references(() => tenants.id),
  companyId: uuid('company_id').notNull(),
  plantId: uuid('plant_id').notNull(),
  opcId: uuid('opc_id').notNull(),
  cardId: uuid('card_id').notNull(),
  checkListId: uuid('check_list_id'),
  inspectionDate: date('inspection_date').notNull(),
  inspectorId: uuid('inspector_id'),
  sampleSize: integer('sample_size').notNull().default(1),
  checks: jsonb('checks').notNull().$type<QcReading[]>(),
  result: text('result').notNull().$type<'accepted' | 'rejected'>(),
  /** QC by quantity (owner 2026-12-13, 0289): how many of what the step made it accepted and rejected; null: a check of the whole card */
  accepted: numeric('accepted', { precision: 14, scale: 3 }),
  rejected: numeric('rejected', { precision: 14, scale: 3 }),
  /** Quality Hold (owner 2026-12-14, 0295): what it put on hold and why; hold_of: the check whose hold this one decides */
  onHold: numeric('on_hold', { precision: 14, scale: 3 }),
  holdReason: text('hold_reason'),
  holdOf: uuid('hold_of'),
  /** The final flow (owner 2026-12-14, 0297): its fourth bucket, rework; and the IPQC Request it decides (null: one made before) */
  rework: numeric('rework', { precision: 14, scale: 3 }),
  requestId: uuid('request_id'),
  note: text('note'),
  createdBy: uuid('created_by'),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
}, (t) => [
  unique('process_quality_checks_tenant_id').on(t.tenantId, t.id),
  index('process_quality_checks_hold_of_fk_idx').on(t.tenantId, t.holdOf),
  index('process_quality_checks_request_id_fk_idx').on(t.tenantId, t.requestId),
  check('process_quality_checks_rework', sql`${t.rework} is null or (${t.rework} >= 0 and ${t.accepted} is not null)`),
  foreignKey({ name: 'process_quality_checks_request_fk', columns: [t.tenantId, t.requestId], foreignColumns: [processQcRequests.tenantId, processQcRequests.id] }),
  check('process_quality_checks_hold', sql`(${t.onHold} is null or (${t.onHold} > 0 and ${t.accepted} is not null and ${t.holdReason} is not null and ${t.holdOf} is null)) and (${t.holdOf} is null or ${t.accepted} is not null)`),
  foreignKey({ name: 'process_quality_checks_hold_of_fk', columns: [t.tenantId, t.holdOf], foreignColumns: [t.tenantId, t.id] }),
  index('process_quality_checks_opc').on(t.tenantId, t.opcId),
  check('process_quality_checks_result', sql`${t.result} in ('accepted', 'rejected')`),
  check('process_quality_checks_quantities', sql`(${t.accepted} is null) = (${t.rejected} is null) and (${t.accepted} is null or (${t.accepted} >= 0 and ${t.rejected} >= 0))`),
  foreignKey({ name: 'process_quality_checks_doc_fk', columns: [t.tenantId, t.id], foreignColumns: [documents.tenantId, documents.id] }),
  foreignKey({ name: 'process_quality_checks_opc_fk', columns: [t.tenantId, t.opcId], foreignColumns: [operationCards.tenantId, operationCards.id] }),
  foreignKey({ name: 'process_quality_checks_card_fk', columns: [t.tenantId, t.cardId], foreignColumns: [jobCards.tenantId, jobCards.id] }),
  foreignKey({ name: 'process_quality_checks_check_list_fk', columns: [t.tenantId, t.checkListId], foreignColumns: [qcCheckLists.tenantId, qcCheckLists.id] }),
  foreignKey({ name: 'process_quality_checks_inspector_fk', columns: [t.tenantId, t.inspectorId], foreignColumns: [users.tenantId, users.id] }),
]);

/**
 * A WIP Transfer (doc type WTR, WTR-{YYYY}-{####}; owner 2026-12-14, the final flow): accepted output of a step sent to
 * the next step: In Transit → Received by the next step (only received output may be worked there); Cancelled while in
 * transit. Its quantity is in the giving step's unit out; check_id: the QC reference (its latest accepted check)
 */
export const wipTransfers = pgTable('wip_transfers', {
  id: uuid('id').primaryKey(),
  tenantId: uuid('tenant_id').notNull().references(() => tenants.id),
  companyId: uuid('company_id').notNull(),
  plantId: uuid('plant_id').notNull(),
  cardId: uuid('card_id').notNull(),
  fromOpcId: uuid('from_opc_id').notNull(),
  toOpcId: uuid('to_opc_id').notNull(),
  quantity: numeric('quantity', { precision: 14, scale: 3 }).notNull(),
  unit: text('unit').notNull(),
  checkId: uuid('check_id'),
  note: text('note'),
  receivedBy: uuid('received_by'),
  receivedAt: timestamp('received_at', { withTimezone: true }),
  createdBy: uuid('created_by'),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
}, (t) => [
  unique('wip_transfers_tenant_id').on(t.tenantId, t.id),
  check('wip_transfers_qty', sql`${t.quantity} > 0`),
  check('wip_transfers_steps', sql`${t.fromOpcId} <> ${t.toOpcId}`),
  check('wip_transfers_note', sql`${t.note} is null or length(${t.note}) <= 1000`),
  index('wip_transfers_company_id_fk_idx').on(t.tenantId, t.companyId),
  index('wip_transfers_plant_id_fk_idx').on(t.tenantId, t.plantId),
  index('wip_transfers_card_id_fk_idx').on(t.tenantId, t.cardId),
  index('wip_transfers_from_opc_id_fk_idx').on(t.tenantId, t.fromOpcId),
  index('wip_transfers_to_opc_id_fk_idx').on(t.tenantId, t.toOpcId),
  index('wip_transfers_check_id_fk_idx').on(t.tenantId, t.checkId),
  index('wip_transfers_received_by_fk_idx').on(t.tenantId, t.receivedBy),
  foreignKey({ name: 'wip_transfers_doc_fk', columns: [t.tenantId, t.id], foreignColumns: [documents.tenantId, documents.id] }),
  foreignKey({ name: 'wip_transfers_card_fk', columns: [t.tenantId, t.cardId], foreignColumns: [jobCards.tenantId, jobCards.id] }),
  foreignKey({ name: 'wip_transfers_from_opc_fk', columns: [t.tenantId, t.fromOpcId], foreignColumns: [operationCards.tenantId, operationCards.id] }),
  foreignKey({ name: 'wip_transfers_to_opc_fk', columns: [t.tenantId, t.toOpcId], foreignColumns: [operationCards.tenantId, operationCards.id] }),
  foreignKey({ name: 'wip_transfers_check_fk', columns: [t.tenantId, t.checkId], foreignColumns: [processQualityChecks.tenantId, processQualityChecks.id] }),
  foreignKey({ name: 'wip_transfers_received_by_fk', columns: [t.tenantId, t.receivedBy], foreignColumns: [users.tenantId, users.id] }),
]);

/**
 * A Rejection Note (owner 2026-12-04: "QC judges, a note decides"): the pieces QC rejected on a job work inward, held
 * until it decides them: Rework (a draft rework challan to the same job worker), Scrap (the step's waste, to the scrap
 * yard by weight), Waste (the step's waste, thrown away). Draft → Submitted; Cancelled
 */
export const rejectionNotes = pgTable('rejection_notes', {
  id: uuid('id').primaryKey(),
  tenantId: uuid('tenant_id').notNull().references(() => tenants.id),
  companyId: uuid('company_id').notNull(),
  plantId: uuid('plant_id').notNull(),
  /** A job work inward's rejected (challan and inward), or an in-house step's in-process check's (owner 2026-12-13, 0289) */
  challanId: uuid('challan_id'),
  inwardNo: integer('inward_no'),
  checkId: uuid('check_id'),
  /** An in-process check's rework: the corrective card it made */
  correctiveId: uuid('corrective_id'),
  /** Which part of its in-process check it decides (owner 2026-12-15, 0300): 'rework' (Start rework) or 'rejected'; null: all of it */
  part: text('part').$type<'rejected' | 'rework'>(),
  opcId: uuid('opc_id').notNull(),
  cardId: uuid('card_id').notNull(),
  scoId: uuid('sco_id'),
  supplierId: uuid('supplier_id'),
  rejected: numeric('rejected', { precision: 18, scale: 3 }).notNull(),
  qcReason: text('qc_reason'),
  rework: numeric('rework', { precision: 18, scale: 3 }).notNull().default('0'),
  scrap: numeric('scrap', { precision: 18, scale: 3 }).notNull().default('0'),
  waste: numeric('waste', { precision: 18, scale: 3 }).notNull().default('0'),
  reasonId: uuid('reason_id'),
  note: text('note'),
  reworkChallanId: uuid('rework_challan_id'),
  rowId: uuid('row_id'),
  submittedAt: timestamp('submitted_at', { withTimezone: true }),
  cancelledAt: timestamp('cancelled_at', { withTimezone: true }),
  cancelReason: text('cancel_reason'),
  createdBy: uuid('created_by'),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
}, (t) => [
  unique('rejection_notes_tenant_id').on(t.tenantId, t.id),
  foreignKey({ name: 'rejection_notes_doc_fk', columns: [t.tenantId, t.id], foreignColumns: [documents.tenantId, documents.id] }),
  foreignKey({ name: 'rejection_notes_challan_fk', columns: [t.tenantId, t.challanId], foreignColumns: [jobWorkChallans.tenantId, jobWorkChallans.id] }),
  foreignKey({ name: 'rejection_notes_rework_challan_fk', columns: [t.tenantId, t.reworkChallanId], foreignColumns: [jobWorkChallans.tenantId, jobWorkChallans.id] }),
  foreignKey({ name: 'rejection_notes_opc_fk', columns: [t.tenantId, t.opcId], foreignColumns: [operationCards.tenantId, operationCards.id] }),
  foreignKey({ name: 'rejection_notes_card_fk', columns: [t.tenantId, t.cardId], foreignColumns: [jobCards.tenantId, jobCards.id] }),
  foreignKey({ name: 'rejection_notes_sco_fk', columns: [t.tenantId, t.scoId], foreignColumns: [subcontractingOrders.tenantId, subcontractingOrders.id] }),
  foreignKey({ name: 'rejection_notes_supplier_fk', columns: [t.tenantId, t.supplierId], foreignColumns: [suppliers.tenantId, suppliers.id] }),
  foreignKey({ name: 'rejection_notes_reason_fk', columns: [t.tenantId, t.reasonId], foreignColumns: [reasons.tenantId, reasons.id] }),
  foreignKey({ name: 'rejection_notes_check_fk', columns: [t.tenantId, t.checkId], foreignColumns: [processQualityChecks.tenantId, processQualityChecks.id] }),
  foreignKey({ name: 'rejection_notes_corrective_fk', columns: [t.tenantId, t.correctiveId], foreignColumns: [operationCards.tenantId, operationCards.id] }),
  check('rejection_notes_part', sql`${t.part} is null or (${t.part} in ('rejected', 'rework') and ${t.checkId} is not null)`),
  index('rejection_notes_check_id_fk_idx').on(t.tenantId, t.checkId),
  index('rejection_notes_corrective_id_fk_idx').on(t.tenantId, t.correctiveId),
  index('rejection_notes_company_id_fk_idx').on(t.tenantId, t.companyId),
  index('rejection_notes_plant_id_fk_idx').on(t.tenantId, t.plantId),
  index('rejection_notes_challan_id_fk_idx').on(t.tenantId, t.challanId),
  index('rejection_notes_opc_id_fk_idx').on(t.tenantId, t.opcId),
  index('rejection_notes_card_id_fk_idx').on(t.tenantId, t.cardId),
  index('rejection_notes_sco_id_fk_idx').on(t.tenantId, t.scoId),
  index('rejection_notes_supplier_id_fk_idx').on(t.tenantId, t.supplierId),
  index('rejection_notes_reason_id_fk_idx').on(t.tenantId, t.reasonId),
  index('rejection_notes_rework_challan_id_fk_idx').on(t.tenantId, t.reworkChallanId),
  check('rejection_notes_qty', sql`${t.rejected} > 0 and ${t.rework} >= 0 and ${t.scrap} >= 0 and ${t.waste} >= 0`),
  check('rejection_notes_note', sql`${t.note} is null or length(${t.note}) <= 1000`),
  check('rejection_notes_of', sql`(${t.checkId} is null and ${t.challanId} is not null and ${t.inwardNo} is not null and ${t.supplierId} is not null) or (${t.checkId} is not null and ${t.challanId} is null and ${t.inwardNo} is null)`),
]);

/**
 * A job worker Loss Claim (owner 2026-12-13, the workflow PDF's "keep the service charge and any loss claim on separate
 * records"): what a job worker lost of our work (a Subcontracting Receipt's Short), claimed on its own document.
 * Draft → Submitted (sent to the job worker) → Settled (recovered, replaced or waived); Cancelled. Its money is settled
 * in the accounts software
 */
export const lossClaims = pgTable('loss_claims', {
  id: uuid('id').primaryKey(),
  tenantId: uuid('tenant_id').notNull().references(() => tenants.id),
  companyId: uuid('company_id').notNull(),
  plantId: uuid('plant_id').notNull(),
  receiptId: uuid('receipt_id').notNull(),
  challanId: uuid('challan_id').notNull(),
  scoId: uuid('sco_id'),
  supplierId: uuid('supplier_id').notNull(),
  opcId: uuid('opc_id').notNull(),
  cardId: uuid('card_id').notNull(),
  quantity: numeric('quantity', { precision: 18, scale: 3 }).notNull(),
  note: text('note'),
  outcome: text('outcome').$type<'recovered' | 'replaced' | 'waived'>(),
  outcomeNote: text('outcome_note'),
  submittedAt: timestamp('submitted_at', { withTimezone: true }),
  settledAt: timestamp('settled_at', { withTimezone: true }),
  cancelledAt: timestamp('cancelled_at', { withTimezone: true }),
  cancelReason: text('cancel_reason'),
  createdBy: uuid('created_by'),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
}, (t) => [
  unique('loss_claims_tenant_id').on(t.tenantId, t.id),
  foreignKey({ name: 'loss_claims_doc_fk', columns: [t.tenantId, t.id], foreignColumns: [documents.tenantId, documents.id] }),
  foreignKey({ name: 'loss_claims_company_fk', columns: [t.tenantId, t.companyId], foreignColumns: [companies.tenantId, companies.id] }),
  foreignKey({ name: 'loss_claims_plant_fk', columns: [t.tenantId, t.plantId], foreignColumns: [plants.tenantId, plants.id] }),
  foreignKey({ name: 'loss_claims_receipt_fk', columns: [t.tenantId, t.receiptId], foreignColumns: [subcontractingReceipts.tenantId, subcontractingReceipts.id] }),
  foreignKey({ name: 'loss_claims_challan_fk', columns: [t.tenantId, t.challanId], foreignColumns: [jobWorkChallans.tenantId, jobWorkChallans.id] }),
  foreignKey({ name: 'loss_claims_sco_fk', columns: [t.tenantId, t.scoId], foreignColumns: [subcontractingOrders.tenantId, subcontractingOrders.id] }),
  foreignKey({ name: 'loss_claims_supplier_fk', columns: [t.tenantId, t.supplierId], foreignColumns: [suppliers.tenantId, suppliers.id] }),
  foreignKey({ name: 'loss_claims_opc_fk', columns: [t.tenantId, t.opcId], foreignColumns: [operationCards.tenantId, operationCards.id] }),
  foreignKey({ name: 'loss_claims_card_fk', columns: [t.tenantId, t.cardId], foreignColumns: [jobCards.tenantId, jobCards.id] }),
  index('loss_claims_company_id_fk_idx').on(t.tenantId, t.companyId),
  index('loss_claims_plant_id_fk_idx').on(t.tenantId, t.plantId),
  index('loss_claims_receipt_id_fk_idx').on(t.tenantId, t.receiptId),
  index('loss_claims_challan_id_fk_idx').on(t.tenantId, t.challanId),
  index('loss_claims_sco_id_fk_idx').on(t.tenantId, t.scoId),
  index('loss_claims_supplier_id_fk_idx').on(t.tenantId, t.supplierId),
  index('loss_claims_opc_id_fk_idx').on(t.tenantId, t.opcId),
  index('loss_claims_card_id_fk_idx').on(t.tenantId, t.cardId),
  check('loss_claims_qty', sql`${t.quantity} > 0`),
  check('loss_claims_outcome', sql`${t.outcome} is null or ${t.outcome} in ('recovered', 'replaced', 'waived')`),
  check('loss_claims_note', sql`(${t.note} is null or length(${t.note}) <= 1000) and (${t.outcomeNote} is null or length(${t.outcomeNote}) <= 1000)`),
]);

/**
 * Pack IDs and pack holds (owner 2026-12-13, 0294): a Production Receipt's pieces recorded as packs at packing (its number
 * / 001 …), each of one receipt line (order, product, batch). A held pack's pieces are blocked finished goods (dispatch
 * can't take them) until it is released; each hold and release is a posting on the receipt
 */
export const fgPacks = pgTable('fg_packs', {
  id: uuid('id').primaryKey().defaultRandom(),
  tenantId: uuid('tenant_id').notNull().references(() => tenants.id),
  companyId: uuid('company_id').notNull(),
  plantId: uuid('plant_id').notNull(),
  receiptId: uuid('receipt_id').notNull(),
  lineNo: integer('line_no').notNull(),
  cardId: uuid('card_id').notNull(),
  orderId: uuid('order_id').notNull(),
  itemId: uuid('item_id').notNull(),
  batch: text('batch').notNull(),
  packNo: integer('pack_no').notNull(),
  code: text('code').notNull(),
  quantity: numeric('quantity', { precision: 14, scale: 3 }).notNull(),
  held: boolean('held').notNull().default(false),
  holdReason: text('hold_reason'),
  heldAt: timestamp('held_at', { withTimezone: true }),
  heldBy: uuid('held_by'),
  releasedAt: timestamp('released_at', { withTimezone: true }),
  releasedBy: uuid('released_by'),
  // How many times it was held (each hold and release posts with its own key)
  holds: integer('holds').notNull().default(0),
  createdBy: uuid('created_by'),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
}, (t) => [
  unique('fg_packs_tenant_id').on(t.tenantId, t.id),
  unique('fg_packs_code').on(t.tenantId, t.code),
  unique('fg_packs_no').on(t.receiptId, t.lineNo, t.packNo),
  check('fg_packs_qty', sql`${t.quantity} > 0 and ${t.packNo} > 0 and ${t.holds} >= 0`),
  check('fg_packs_hold', sql`(${t.held} and ${t.holdReason} is not null) or not ${t.held}`),
  foreignKey({ name: 'fg_packs_company_fk', columns: [t.tenantId, t.companyId], foreignColumns: [companies.tenantId, companies.id] }),
  foreignKey({ name: 'fg_packs_plant_fk', columns: [t.tenantId, t.plantId], foreignColumns: [plants.tenantId, plants.id] }),
  foreignKey({ name: 'fg_packs_receipt_fk', columns: [t.tenantId, t.receiptId], foreignColumns: [productionReceipts.tenantId, productionReceipts.id] }),
  foreignKey({ name: 'fg_packs_card_fk', columns: [t.tenantId, t.cardId], foreignColumns: [jobCards.tenantId, jobCards.id] }),
  foreignKey({ name: 'fg_packs_order_fk', columns: [t.tenantId, t.orderId], foreignColumns: [ordersReceived.tenantId, ordersReceived.id] }),
  foreignKey({ name: 'fg_packs_item_fk', columns: [t.tenantId, t.itemId], foreignColumns: [items.tenantId, items.id] }),
  foreignKey({ name: 'fg_packs_held_by_fk', columns: [t.tenantId, t.heldBy], foreignColumns: [users.tenantId, users.id] }),
  foreignKey({ name: 'fg_packs_released_by_fk', columns: [t.tenantId, t.releasedBy], foreignColumns: [users.tenantId, users.id] }),
  index('fg_packs_company_id_fk_idx').on(t.tenantId, t.companyId),
  index('fg_packs_plant_id_fk_idx').on(t.tenantId, t.plantId),
  index('fg_packs_receipt_id_fk_idx').on(t.tenantId, t.receiptId),
  index('fg_packs_card_id_fk_idx').on(t.tenantId, t.cardId),
  index('fg_packs_order_id_fk_idx').on(t.tenantId, t.orderId),
  index('fg_packs_item_id_fk_idx').on(t.tenantId, t.itemId),
  index('fg_packs_held_by_fk_idx').on(t.tenantId, t.heldBy),
  index('fg_packs_released_by_fk_idx').on(t.tenantId, t.releasedBy),
]);
