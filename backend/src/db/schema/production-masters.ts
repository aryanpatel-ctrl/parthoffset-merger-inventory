import { sql } from 'drizzle-orm';
import { AnyPgColumn, date, boolean, check, foreignKey, index, integer, jsonb, numeric, pgTable, primaryKey, text, time, timestamp, unique, uniqueIndex, uuid } from 'drizzle-orm/pg-core';
import { departments, tenants, users } from './core';
import { documents } from './documents';
import { items, suppliers } from './masters';
import { categories, clients, products } from './order-masters';
import { plants } from './org';
import { holidayLists } from './holiday-lists';

/**
 * The production masters the process steps use: machines (a printing machine's plate size and gripper go to the
 * plate maker) and reusable tools (offset dies, emboss blocks, foils blocks; SAP: production resources / tools).
 * Tools are tenant-wide, like items and suppliers; a machine stands in one plant (a work centre). Status 1 active, 0
 * inactive.
 */

/**
 * The built-in operation kinds' codes (modules/masters/domain/operations OPERATION_KINDS; a test keeps the two the
 * same). Each is a row of every company's operation_types (is_builtin, migration 0214), which every column keeping an
 * operation's code links
 */
export const OPERATION_CODES = ['sheeting', 'printing', 'coating', 'gang_separation', 'lamination', 'foil', 'spot_uv', 'emboss', 'die_cut', 'die_cut_emboss', 'guillotine', 'blanking', 'stripping',
  'pasting', 'folding', 'binding', 'packing'] as const;
/** The built-in ones the job flow can't do without: always active (domain/operations ALWAYS_ON; a test keeps them the same) */
export const ALWAYS_ON_CODES = ['sheeting', 'printing', 'die_cut', 'blanking', 'packing'] as const;
const codeList = (codes: readonly string[]) => sql.raw(`array[${codes.map((c) => `'${c}'`).join(', ')}]::text[]`);

/** A thing that goes with a process's job work (a sample, a proof): how many, its unit, whether it comes back */
export interface JobWorkSend { description: string; quantity: number; unit: string; mustReturn: boolean }

export const REUSABLE_SCOPES = ['job', 'product', 'any'] as const;
export type ReusableScope = (typeof REUSABLE_SCOPES)[number];

/**
 * The Operation master (report 2026-12-01 item 10; ERPNext: Operation; the Process Master's list): every company's
 * built-in operations (is_builtin: what they do is in code by their code; the factory names them and takes them off
 * the list) and the factory's own (Setup › Process Types, owner 2026-11-17: window patching, braille … without a
 * developer: a sheet's operation, per printed side or not, or the pieces', asked by the SOB's Other processes or made
 * required by a routing). A code never changes, and a custom one is never a built-in one's. Status 1 active, 0 inactive
 * (not offered for new work; old jobs keep reading it). Routing steps, Operation Cards, plan steps, QC check lists,
 * standards and material lines link it by (tenant_id, code)
 */
export const operationTypes = pgTable('operation_types', {
  id: uuid('id').primaryKey().defaultRandom(),
  tenantId: uuid('tenant_id').notNull().references(() => tenants.id),
  code: text('code').notNull(),
  label: text('label').notNull(),
  stage: text('stage').notNull(),
  perSide: boolean('per_side').notNull().default(false),
  usesMaterial: boolean('uses_material').notNull().default(false),
  isBuiltin: boolean('is_builtin').notNull().default(false),
  /** ERPNext Operation's description: how it is done, in the factory's words */
  description: text('description'),
  /** ERPNext Operation's Is Corrective Operation (0240): may rework another step on a corrective Operation Card */
  isCorrectiveOperation: boolean('is_corrective_operation').notNull().default(false),
  /** What goes with its job work (owner 2026-12-26, 0348): a new job work draft of it starts with these on its challan */
  jobWorkSends: jsonb('job_work_sends').notNull().default(sql`'[]'::jsonb`).$type<JobWorkSend[]>(),
  /** Its Make Ready may use reusable waste (owner 2027-01-01, 0371): the scrap of a process before it that is still good for a setting */
  makeReadyReusable: boolean('make_ready_reusable').notNull().default(false),
  /** Whose (0372): its own job's only, another job of the same product, any job on the same sheet and board */
  reusableScope: text('reusable_scope').notNull().$type<ReusableScope>().default('any'),
  /** Minutes what it made waits (ink or glue drying) before the next process starts (0377); 0: none */
  waitMinutes: integer('wait_minutes').notNull().default(0),
  status: integer('status').notNull().default(1),
  createdBy: uuid('created_by'),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
}, (t) => [
  unique('operation_types_tenant_id').on(t.tenantId, t.id),
  check('operation_types_status', sql`${t.status} in (0, 1)`),
  check('operation_types_reusable_scope', sql`${t.reusableScope} in ('job', 'product', 'any')`),
  check('operation_types_job_work_sends', sql`jsonb_typeof(${t.jobWorkSends}) = 'array' and jsonb_array_length(${t.jobWorkSends}) <= 20`),
  uniqueIndex('operation_types_code').on(t.tenantId, t.code),
  uniqueIndex('operation_types_label').on(t.tenantId, sql`lower(${t.label})`),
  check('operation_types_stage', sql`${t.stage} in ('cut', 'sheet', 'convert', 'piece', 'pack') and (${t.isBuiltin} or ${t.stage} in ('sheet', 'piece')) and (${t.stage} = 'sheet' or not ${t.perSide})`),
  check('operation_types_code_form', sql`${t.code} ~ '^[a-z][a-z0-9_]{1,40}$' and ${t.isBuiltin} = (${t.code} = any(${codeList(OPERATION_CODES)}))`),
  check('operation_types_description', sql`${t.description} is null or length(${t.description}) <= 1000`),
  check('operation_types_always_on', sql`${t.status} = 1 or not (${t.code} = any(${codeList(ALWAYS_ON_CODES)}))`),
]);
/**
 * A process's Sub Operations (0239; ERPNext: Operation › Sub Operations): each another process of the master, once,
 * never the process itself (a trigger), with its Operation Time in minutes and a description, in order. The process's
 * Total Operation Time is their sum
 */
export const operationSubOperations = pgTable('operation_sub_operations', {
  id: uuid('id').primaryKey().defaultRandom(),
  tenantId: uuid('tenant_id').notNull().references(() => tenants.id),
  operationTypeId: uuid('operation_type_id').notNull(),
  lineNo: integer('line_no').notNull(),
  subOperation: text('sub_operation').notNull(),
  timeInMins: numeric('time_in_mins', { precision: 10, scale: 2 }).notNull().default('0'),
  description: text('description'),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
}, (t) => [
  unique('operation_sub_operations_tenant_id').on(t.tenantId, t.id),
  check('operation_sub_operations_line_no_positive', sql`${t.lineNo} > 0`),
  check('operation_sub_operations_time', sql`${t.timeInMins} >= 0`),
  check('operation_sub_operations_description', sql`${t.description} is null or length(${t.description}) <= 1000`),
  uniqueIndex('operation_sub_operations_once').on(t.operationTypeId, t.subOperation),
  uniqueIndex('operation_sub_operations_line_no').on(t.operationTypeId, t.lineNo),
  index('operation_sub_operations_operation_type_id_fk_idx').on(t.tenantId, t.operationTypeId),
  index('operation_sub_operations_sub_operation_fk_idx').on(t.tenantId, t.subOperation),
  foreignKey({ name: 'operation_sub_operations_parent_fk', columns: [t.tenantId, t.operationTypeId], foreignColumns: [operationTypes.tenantId, operationTypes.id] }).onDelete('cascade'),
  foreignKey({ name: 'operation_sub_operations_sub_operation_fk', columns: [t.tenantId, t.subOperation], foreignColumns: [operationTypes.tenantId, operationTypes.code] }),
]);

/** A column keeping an operation's code links the master (0214) */
export const operationFk = (name: string, t: { tenantId: AnyPgColumn; operation: AnyPgColumn }) =>
  foreignKey({ name, columns: [t.tenantId, t.operation], foreignColumns: [operationTypes.tenantId, operationTypes.code] });

/**
 * What a process needs before it can start, as the factory set it on the Process Master (owner 2026-11-19): the
 * material types it takes (item types) and the tools it needs (the process steps that make them). One row per process
 * the factory changed, a built-in one or its own; a process with no row keeps the platform's defaults
 * (modules/masters/domain/operations OPERATION_KINDS materials / tools)
 */
export const operationRequirements = pgTable('operation_requirements', {
  id: uuid('id').primaryKey().defaultRandom(),
  tenantId: uuid('tenant_id').notNull().references(() => tenants.id),
  code: text('code').notNull(),
  materialTypes: text('material_types').array().notNull().default(sql`'{}'::text[]`),
  tools: text('tools').array().notNull().default(sql`'{}'::text[]`),
  /** Its output waits for an accepted in-process quality check (owner 2026-11-21; ERPNext: Quality Inspection Required) */
  inProcessCheck: boolean('in_process_check').notNull().default(false),
  /** It takes nothing until the step before it has its final entry (owner 2026-12-13, 0290); off: steps overlap */
  waitsForPrevious: boolean('waits_for_previous').notNull().default(false),
  /** The press (tools for later steps made while it runs) and the default rework step; null: the platform's (Printing, Packing) */
  isPress: boolean('is_press'),
  defaultRework: boolean('default_rework'),
  /**
   * Its QC (owner 2026-12-14, the final flow, 0296): the QC template (an in-process check list of this process) its QC
   * reads (null: the check list that fits the product); whether QC may send pieces to rework; where it runs (ask on each
   * job, always in house, always at a job worker); whether accepted output goes on in part batches (off: once completed).
   * The template's foreign key is in the migration (qc_check_lists is in manufacturing.ts, which imports this file)
   */
  qcTemplateId: uuid('qc_template_id'),
  reworkAllowed: boolean('rework_allowed').notNull().default(true),
  execution: text('execution').notNull().default('ask').$type<'ask' | 'internal' | 'external'>(),
  partialTransfer: boolean('partial_transfer').notNull().default(true),
  /** First-piece QC (owner 2026-12-20, 0301): good output waits until QC passed a first piece of the step */
  firstPieceCheck: boolean('first_piece_check').notNull().default(false),
  /** Its first sheet, checked by the operator on the phone, waits for QC to pass it (owner 2026-12-26); else the operator's own check is enough */
  firstPieceByQc: boolean('first_piece_by_qc').notNull().default(false),
  /** Minimum transfer quantity (owner 2026-12-21, 0307): a part batch sends at least this (its unit out); null: any */
  minTransfer: numeric('min_transfer', { precision: 14, scale: 3 }),
  updatedBy: uuid('updated_by'),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
}, (t) => [
  uniqueIndex('operation_requirements_code').on(t.tenantId, t.code),
  check('operation_requirements_materials', sql`${t.materialTypes} <@ array['paper', 'ink', 'films', 'packing', 'other']::text[]`),
  check('operation_requirements_tools', sql`${t.tools} <@ array['printing_plate', 'coating_plate', 'die_drawing', 'foils', 'emboss', 'spot_uv_film']::text[]`),
  foreignKey({ name: 'operation_requirements_operation_fk', columns: [t.tenantId, t.code], foreignColumns: [operationTypes.tenantId, operationTypes.code] }),
  check('operation_requirements_execution', sql`${t.execution} in ('ask', 'internal', 'external')`),
  index('operation_requirements_qc_template_fk_idx').on(t.tenantId, t.qcTemplateId),
]);

/**
 * Master › Machine Types (report 2026-12-01 item 10; ERPNext: Workstation Type): Printing machine, Die cutting machine,
 * Work area, Job worker … as the factory names them; a code and a name once per company, the hours such a machine
 * usually works a day (a new machine of the type starts with them), words. No cost (owner rule). Made inactive, never
 * deleted. Status 1 active, 0 inactive
 */
export const machineTypes = pgTable('machine_types', {
  id: uuid('id').primaryKey().defaultRandom(),
  tenantId: uuid('tenant_id').notNull().references(() => tenants.id),
  code: text('code').notNull(),
  name: text('name').notNull(),
  workingHoursPerDay: numeric('working_hours_per_day', { precision: 4, scale: 2 }),
  description: text('description'),
  status: integer('status').notNull().default(1),
  createdBy: uuid('created_by'),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
}, (t) => [
  unique('machine_types_tenant_id').on(t.tenantId, t.id),
  check('machine_types_status', sql`${t.status} in (0, 1)`),
  check('machine_types_code_form', sql`${t.code} ~ '^[A-Z0-9][A-Z0-9_-]{0,19}$'`),
  check('machine_types_name', sql`${t.name} = btrim(${t.name}) and length(${t.name}) between 1 and 60`),
  check('machine_types_hours', sql`${t.workingHoursPerDay} is null or (${t.workingHoursPerDay} > 0 and ${t.workingHoursPerDay} <= 24)`),
  uniqueIndex('machine_types_code').on(t.tenantId, t.code),
  uniqueIndex('machine_types_name_key').on(t.tenantId, sql`lower(${t.name})`),
]);

/**
 * Machines, the work centres (SAP: work centre of a plant; the current app's Machine master: code, name, type, plate
 * type and size, gripper, department, speed, times, cost and the sheet it takes). One code and one name per tenant
 */
export const machines = pgTable('machines', {
  id: uuid('id').primaryKey().defaultRandom(),
  tenantId: uuid('tenant_id').notNull().references(() => tenants.id),
  // The plant it stands in; the machines of the current app are all in the main plant (owner 2026-11-02)
  plantId: uuid('plant_id').notNull(),
  code: text('code').notNull(),
  name: text('name').notNull(),
  // Its type from Master › Machine Types (0215: was typed text), its plate type from Master › Reasons › Plate type
  machineTypeId: uuid('machine_type_id'),
  plateTypeId: uuid('plate_type_id'),
  // The plate it takes, length × width in mm (both or neither), and its gripper in mm
  plateLengthMm: numeric('plate_length_mm', { precision: 10, scale: 2 }),
  plateWidthMm: numeric('plate_width_mm', { precision: 10, scale: 2 }),
  gripperMm: numeric('gripper_mm', { precision: 10, scale: 2 }),
  /** Its department from the Department master (owner 2026-11-21); its name read from there (0194: no copied name) */
  departmentId: uuid('department_id'),
  /** A real machine, a factory work area, or a job worker's place (owner 2026-11-21: never told by its typed type) */
  placeKind: text('place_kind').notNull().default('machine'),
  serialNumber: text('serial_number'),
  // When it was last calibrated and when that falls due. A machine's breakdowns are its downtime entries, with their reason
  lastCalibratedOn: date('last_calibrated_on'),
  calibrationDueOn: date('calibration_due_on'),
  // What it runs in an hour, in sheets (a press, a cutter) or pieces (a pasting machine's boxes); the current app's
  // speed, make-ready and change-over times and cost per hour, as numbers (owner 2026-11-02: per hour, minutes)
  speedPerHour: integer('speed_per_hour'),
  speedUnit: text('speed_unit').notNull().default('sheets'),
  makeReadyMinutes: numeric('make_ready_minutes', { precision: 8, scale: 2 }),
  changeOverMinutes: numeric('change_over_minutes', { precision: 8, scale: 2 }),
  costPerHour: numeric('cost_per_hour', { precision: 12, scale: 2 }),
  // The sheet it takes, smallest and largest, in inches as the paper master keeps sheet sizes (owner 2026-11-02); a
  // plate maker's plate, a pasting machine's box
  minSheetLengthIn: numeric('min_sheet_length_in', { precision: 8, scale: 2 }),
  minSheetWidthIn: numeric('min_sheet_width_in', { precision: 8, scale: 2 }),
  maxSheetLengthIn: numeric('max_sheet_length_in', { precision: 8, scale: 2 }),
  maxSheetWidthIn: numeric('max_sheet_width_in', { precision: 8, scale: 2 }),
  // The paper weight it takes, lightest and heaviest (0360; the architecture flow's machine capability): a job outside it is not placed on it
  minGsm: integer('min_gsm'),
  maxGsm: integer('max_gsm'),
  // The operations it runs (operation kinds); a job worker's (outside) work centre is that supplier's, its work going out
  // on a challan (owner 2026-11-02: lamination, foil stamping and die-cut go out)
  operationKinds: text('operation_kinds').array().notNull().default(sql`'{}'::text[]`),
  outside: boolean('outside').notNull().default(false),
  supplierId: uuid('supplier_id'),
  // Its allowances and resources (spec, work centre): most colours in one pass, sheets spoiled at each plate change,
  // running waste %, crew, labour rate per hour, hours it runs a day
  maxColours: integer('max_colours'),
  makeReadyWasteSheets: integer('make_ready_waste_sheets'),
  runningWastePct: numeric('running_waste_pct', { precision: 5, scale: 2 }),
  crewSize: integer('crew_size'),
  labourRatePerHour: numeric('labour_rate_per_hour', { precision: 12, scale: 2 }),
  capacityHoursPerDay: numeric('capacity_hours_per_day', { precision: 4, scale: 2 }),
  // ERPNext: Workstation › Holiday List (0234): its own days off; none, its plant's, else its company's
  holidayListId: uuid('holiday_list_id'),
  // ERPNext: Workstation › Job Capacity (0235): how many cards it runs side by side (1: one at a time)
  productionCapacity: integer('production_capacity').notNull().default(1),
  /** ERPNext: Workstation › Description */
  description: text('description'),
  /** ERPNext: Workstation › Status set by hand: Problem, Maintenance, Setup (none: from its cards) */
  floorStatus: text('floor_status'),
  // The current app's machine fields with no column here (operators, user list) and a figure that was not a number
  // (kept as typed, listed by the data move), shown read-only
  extraDetails: jsonb('extra_details'),
  status: integer('status').notNull().default(1),
  createdBy: uuid('created_by'),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
}, (t) => [
  unique('machines_tenant_id').on(t.tenantId, t.id),
  check('machines_status', sql`${t.status} in (0, 1)`),
  check('machines_production_capacity', sql`${t.productionCapacity} >= 1`),
  check('machines_gsm', sql`coalesce(${t.minGsm}, 1) between 1 and 2000 and coalesce(${t.maxGsm}, 1) between 1 and 2000 and coalesce(${t.minGsm} <= ${t.maxGsm}, true)`),
  check('machines_floor_status', sql`${t.floorStatus} is null or ${t.floorStatus} in ('Problem', 'Maintenance', 'Setup')`),
  uniqueIndex('machines_tenant_code').on(t.tenantId, t.code),
  uniqueIndex('machines_tenant_name').on(t.tenantId, sql`lower(${t.name})`),
  check('machines_plate_size', sql`(${t.plateLengthMm} is null) = (${t.plateWidthMm} is null) and coalesce(${t.plateLengthMm}, 1) > 0 and coalesce(${t.plateWidthMm}, 1) > 0`),
  check('machines_gripper', sql`${t.gripperMm} is null or ${t.gripperMm} >= 0`),
  check('machines_speed', sql`(${t.speedPerHour} is null or ${t.speedPerHour} > 0) and ${t.speedUnit} in ('sheets', 'pieces')`),
  check('machines_minutes', sql`coalesce(${t.makeReadyMinutes}, 0) >= 0 and coalesce(${t.changeOverMinutes}, 0) >= 0`),
  check('machines_cost', sql`coalesce(${t.costPerHour}, 0) >= 0`),
  check('machines_sheet_size', sql`coalesce(${t.minSheetLengthIn}, 1) > 0 and coalesce(${t.minSheetWidthIn}, 1) > 0 and coalesce(${t.maxSheetLengthIn}, 1) > 0 and coalesce(${t.maxSheetWidthIn}, 1) > 0
    and coalesce(${t.minSheetLengthIn} <= ${t.maxSheetLengthIn}, true) and coalesce(${t.minSheetWidthIn} <= ${t.maxSheetWidthIn}, true)`),
  check('machines_calibration', sql`${t.calibrationDueOn} is null or ${t.lastCalibratedOn} is null or ${t.calibrationDueOn} >= ${t.lastCalibratedOn}`),
  check('machines_outside', sql`${t.outside} = (${t.supplierId} is not null)`),
  check('machines_resources', sql`coalesce(${t.maxColours}, 1) between 1 and 12 and coalesce(${t.makeReadyWasteSheets}, 0) >= 0 and coalesce(${t.runningWastePct}, 0) between 0 and 100
    and coalesce(${t.crewSize}, 0) >= 0 and coalesce(${t.labourRatePerHour}, 0) >= 0 and coalesce(${t.capacityHoursPerDay}, 1) > 0 and coalesce(${t.capacityHoursPerDay}, 1) <= 24`),
  index('machines_plant').on(t.tenantId, t.plantId),
  foreignKey({ name: 'machines_plant_fk', columns: [t.tenantId, t.plantId], foreignColumns: [plants.tenantId, plants.id] }),
  foreignKey({ name: 'machines_supplier_fk', columns: [t.tenantId, t.supplierId], foreignColumns: [suppliers.tenantId, suppliers.id] }),
  foreignKey({ name: 'machines_department_fk', columns: [t.tenantId, t.departmentId], foreignColumns: [departments.tenantId, departments.id] }),
  check('machines_place_kind', sql`${t.placeKind} in ('machine', 'work_area', 'job_worker')`),
  foreignKey({ name: 'machines_machine_type_fk', columns: [t.tenantId, t.machineTypeId], foreignColumns: [machineTypes.tenantId, machineTypes.id] }),
  index('machines_machine_type_id_fk_idx').on(t.tenantId, t.machineTypeId),
  foreignKey({ name: 'machines_holiday_list_fk', columns: [t.tenantId, t.holidayListId], foreignColumns: [holidayLists.tenantId, holidayLists.id] }),
  index('machines_holiday_list_id_fk_idx').on(t.tenantId, t.holidayListId),
  // A plate type of Master › Reasons (the kind checked by the trigger machines_plate_type_kind)
  foreignKey({ name: 'machines_plate_type_fk', columns: [t.tenantId, t.plateTypeId], foreignColumns: [reasons.tenantId, reasons.id] }),
  index('machines_plate_type_id_fk_idx').on(t.tenantId, t.plateTypeId),
]);

/**
 * Routings (SAP: a plant's routing; spec: the routing rule per category, an optional override per product): the
 * operations a category's jobs run through at a plant, in order, each required or only when the job asks it, its
 * default work centre, and whether it may run at a job worker. One active routing per plant and category, and per
 * product for its override. Status 1 active, 0 inactive
 */
export const routings = pgTable('routings', {
  id: uuid('id').primaryKey().defaultRandom(),
  tenantId: uuid('tenant_id').notNull().references(() => tenants.id),
  plantId: uuid('plant_id').notNull(),
  // None: the plant's standard routing, for a category with none of its own (SAP: a reference routing; D365: a route
  // for all items)
  categoryId: uuid('category_id'),
  // A product's own routing (its category's otherwise)
  productId: uuid('product_id'),
  notes: text('notes'),
  status: integer('status').notNull().default(1),
  createdBy: uuid('created_by'),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
}, (t) => [
  unique('routings_tenant_id').on(t.tenantId, t.id),
  check('routings_status', sql`${t.status} in (0, 1)`),
  uniqueIndex('routings_one_active').on(t.tenantId, t.plantId, sql`coalesce(${t.categoryId}, '00000000-0000-0000-0000-000000000000'::uuid)`, sql`coalesce(${t.productId}, '00000000-0000-0000-0000-000000000000'::uuid)`).where(sql`${t.status} = 1`),
  check('routings_product_category', sql`${t.productId} is null or ${t.categoryId} is not null`),
  foreignKey({ name: 'routings_plant_fk', columns: [t.tenantId, t.plantId], foreignColumns: [plants.tenantId, plants.id] }),
  foreignKey({ name: 'routings_category_fk', columns: [t.tenantId, t.categoryId], foreignColumns: [categories.tenantId, categories.id] }),
  foreignKey({ name: 'routings_product_fk', columns: [t.tenantId, t.productId], foreignColumns: [products.tenantId, products.id] }),
]);

/** A routing's steps, in order (1, 2, …): the operation, required or only when asked, its default work centre */
export const routingSteps = pgTable('routing_steps', {
  id: uuid('id').primaryKey().defaultRandom(),
  tenantId: uuid('tenant_id').notNull().references(() => tenants.id),
  routingId: uuid('routing_id').notNull(),
  seq: integer('seq').notNull(),
  operation: text('operation').notNull(),
  required: boolean('required').notNull().default(false),
  workCentreId: uuid('work_centre_id'),
  mayRunOutside: boolean('may_run_outside').notNull().default(false),
}, (t) => [
  unique('routing_steps_tenant_id').on(t.tenantId, t.id),
  uniqueIndex('routing_steps_seq').on(t.routingId, t.seq),
  // An operation may come more than once (a second coat): the routing's rules say which (masters/domain/operations)
  index('routing_steps_operation').on(t.routingId, t.operation),
  check('routing_steps_seq_positive', sql`${t.seq} > 0`),
  foreignKey({ name: 'routing_steps_routing_fk', columns: [t.tenantId, t.routingId], foreignColumns: [routings.tenantId, routings.id] }).onDelete('cascade'),
  foreignKey({ name: 'routing_steps_work_centre_fk', columns: [t.tenantId, t.workCentreId], foreignColumns: [machines.tenantId, machines.id] }),
  index('routing_steps_operation_fk_idx').on(t.tenantId, t.operation),
  operationFk('routing_steps_operation_fk', t),
]);

/**
 * Reusable tools: offset dies, emboss blocks and foils blocks (the current app's Offset Die, Emboss Block and Foils
 * Block masters, which no process used). Each is for a product and / or a design number, so a repeat order finds the
 * tool made for it; a tool made in a process step remembers that step (one tool per step).
 */
export const tools = pgTable('tools', {
  id: uuid('id').primaryKey().defaultRandom(),
  tenantId: uuid('tenant_id').notNull().references(() => tenants.id),
  // offset_die / emboss_block / foils_block
  kind: text('kind').notNull(),
  code: text('code').notNull(),
  name: text('name').notNull(),
  clientId: uuid('client_id'),
  productId: uuid('product_id'),
  // The order's design number (artwork number) it was made for
  artworkNumber: text('artwork_number'),
  // Who made it (a supplier with the tooling role)
  supplierId: uuid('supplier_id'),
  // The UPS it cuts / embosses / foils at a time
  ups: integer('ups'),
  // An offset die's type from Master › Reasons › Die type (0215: was typed text)
  dieTypeId: uuid('die_type_id'),
  reference: text('reference'),
  remark: text('remark'),
  // The process step it was made in (null: entered by hand)
  sourceStepId: uuid('source_step_id'),
  // At a job worker now (0283): who has it, on which Subcontracting Order, since when
  outSupplierId: uuid('out_supplier_id'),
  outOrderId: uuid('out_order_id'),
  outSince: timestamp('out_since', { withTimezone: true }),
  // The tool cycle (0330, the PDF's Inspect > Ready > Issued > Returned > Inspect): inspect / ready / issued / damaged /
  // retired (inactive); a damaged tool is blocked until repaired and inspected again
  condition: text('condition').notNull().default('ready'),
  // A die's drawing revision, a plate set's version (the PDF: dies by drawing revision)
  revision: text('revision'),
  // Where it is kept in the tooling store (rack, drawer)
  location: text('location'),
  // Times used (each return adds its uses)
  usageCount: integer('usage_count').notNull().default(0),
  // Its life (0361; the architecture flow's tool lifecycle): the uses it gives before it is refurbished (none: no limit),
  // the count its present life started at (set when it is refurbished), and the uses allowed past it by authorisation
  maxUses: integer('max_uses'),
  lifeFrom: integer('life_from').notNull().default(0),
  lifeExtra: integer('life_extra').notNull().default(0),
  // Issued: to which operation (words), on which document, since when
  issuedTo: text('issued_to'),
  issuedDocId: uuid('issued_doc_id'),
  issuedAt: timestamp('issued_at', { withTimezone: true }),
  status: integer('status').notNull().default(1),
  createdBy: uuid('created_by'),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
}, (t) => [
  unique('tools_tenant_id').on(t.tenantId, t.id),
  check('tools_status', sql`${t.status} in (0, 1)`),
  uniqueIndex('tools_tenant_kind_code').on(t.tenantId, t.kind, sql`lower(${t.code})`),
  uniqueIndex('tools_source_step').on(t.tenantId, t.sourceStepId),
  index('tools_tenant_product').on(t.tenantId, t.kind, t.productId),
  index('tools_tenant_artwork').on(t.tenantId, t.kind, sql`lower(${t.artworkNumber})`),
  check('tools_kind', sql`${t.kind} in ('printing_plate', 'coating_plate', 'offset_die', 'emboss_block', 'foils_block', 'spot_uv_film')`),
  check('tools_for', sql`${t.productId} is not null or ${t.artworkNumber} is not null`),
  check('tools_ups', sql`${t.ups} is null or ${t.ups} > 0`),
  check('tools_die_type', sql`${t.dieTypeId} is null or ${t.kind} = 'offset_die'`),
  // A die type of Master › Reasons (the kind checked by the trigger tools_die_type_kind)
  foreignKey({ name: 'tools_die_type_fk', columns: [t.tenantId, t.dieTypeId], foreignColumns: [reasons.tenantId, reasons.id] }),
  index('tools_die_type_id_fk_idx').on(t.tenantId, t.dieTypeId),
  foreignKey({ name: 'tools_client_fk', columns: [t.tenantId, t.clientId], foreignColumns: [clients.tenantId, clients.id] }),
  foreignKey({ name: 'tools_product_fk', columns: [t.tenantId, t.productId], foreignColumns: [products.tenantId, products.id] }),
  foreignKey({ name: 'tools_supplier_fk', columns: [t.tenantId, t.supplierId], foreignColumns: [suppliers.tenantId, suppliers.id] }),
  foreignKey({ name: 'tools_source_step_fk', columns: [t.tenantId, t.sourceStepId], foreignColumns: [documents.tenantId, documents.id] }),
  check('tools_condition', sql`${t.condition} in ('inspect', 'ready', 'issued', 'damaged', 'refurbish', 'retired')`),
  check('tools_life', sql`(${t.maxUses} is null or ${t.maxUses} > 0) and ${t.lifeFrom} >= 0 and ${t.lifeFrom} <= ${t.usageCount} and ${t.lifeExtra} >= 0`),
  check('tools_usage_count', sql`${t.usageCount} >= 0`),
  check('tools_issued', sql`(${t.condition} = 'issued') = (${t.issuedAt} is not null)`),
  check('tools_retired_inactive', sql`(${t.condition} = 'retired') = (${t.status} = 0)`),
  foreignKey({ name: 'tools_issued_doc_fk', columns: [t.tenantId, t.issuedDocId], foreignColumns: [documents.tenantId, documents.id] }),
  index('tools_issued_doc_id_fk_idx').on(t.tenantId, t.issuedDocId),
  index('tools_tenant_condition').on(t.tenantId, t.condition),
]);

/** Every move of a tool through its cycle (0330): issued, returned with its uses, inspected, repaired, retired. Added, never changed */
export const toolMoves = pgTable('tool_moves', {
  id: uuid('id').primaryKey().defaultRandom(),
  tenantId: uuid('tenant_id').notNull().references(() => tenants.id),
  toolId: uuid('tool_id').notNull(),
  // registered / issue / return / inspect_ok / inspect_damaged / repaired / retire / reinstate
  action: text('action').notNull(),
  fromCondition: text('from_condition'),
  toCondition: text('to_condition').notNull(),
  issuedTo: text('issued_to'),
  docId: uuid('doc_id'),
  // Issued to a vendor (it travels on the challan and stays visible until returned)
  supplierId: uuid('supplier_id'),
  uses: integer('uses'),
  note: text('note'),
  by: uuid('by'),
  at: timestamp('at', { withTimezone: true }).notNull().defaultNow(),
}, (t) => [
  unique('tool_moves_tenant_id').on(t.tenantId, t.id),
  check('tool_moves_action', sql`${t.action} in ('registered', 'issue', 'return', 'inspect_ok', 'inspect_damaged', 'repaired', 'retire', 'reinstate', 'life_over', 'refurbished', 'allow_use')`),
  check('tool_moves_uses', sql`${t.uses} is null or ${t.uses} > 0`),
  foreignKey({ name: 'tool_moves_tool_fk', columns: [t.tenantId, t.toolId], foreignColumns: [tools.tenantId, tools.id] }),
  foreignKey({ name: 'tool_moves_doc_fk', columns: [t.tenantId, t.docId], foreignColumns: [documents.tenantId, documents.id] }),
  foreignKey({ name: 'tool_moves_supplier_fk', columns: [t.tenantId, t.supplierId], foreignColumns: [suppliers.tenantId, suppliers.id] }),
  foreignKey({ name: 'tool_moves_by_fk', columns: [t.tenantId, t.by], foreignColumns: [users.tenantId, users.id] }),
  index('tool_moves_tool').on(t.tenantId, t.toolId, t.at),
  index('tool_moves_doc_fk_idx').on(t.tenantId, t.docId),
  index('tool_moves_supplier_fk_idx').on(t.tenantId, t.supplierId),
  index('tool_moves_by_fk_idx').on(t.tenantId, t.by),
]);

/** The reason kinds' codes (modules/masters/domain/floor REASON_KINDS; a test keeps the two the same) */
export const REASON_CODES = ['waste', 'downtime', 'qc_reject', 'qc_cause', 'extra_material', 'close_short', 'job_stop', 'reprint', 'grn_reject', 'rate_change', 'gsm_change', 'stock_adjustment', 'grn_variance',
  'mr_purpose', 'mr_supplementary', 'order_close', 'quantity_change', 'process_change', 'artwork_change', 'approval_cancel', 'step_edit', 'die_drawing_change', 'extra_plate', 'record_cancel', 'fg_write_off', 'customer_return', 'mr_cut', 'paper_alternative', 'supply_reassign',
  'floor_role', 'plate_type', 'die_type', 'transport_mode',
  'return_decision', 'return_disposition', 'issue_return_target', 'qc_status', 'issue_type', 'return_type', 'debit_note_type'] as const;

/**
 * Reasons an entry gives (spec, masters: waste, downtime, QC reject, close short, reprint): a code and its words per
 * kind, and whether the entry must add a note. Kept by the production head; tenant-wide. Status 1 active, 0 inactive
 */
export const reasons = pgTable('reasons', {
  id: uuid('id').primaryKey().defaultRandom(),
  tenantId: uuid('tenant_id').notNull().references(() => tenants.id),
  kind: text('kind').notNull(),
  code: text('code').notNull(),
  label: text('label').notNull(),
  needsNote: boolean('needs_note').notNull().default(false),
  /** The documents it is offered on (a cancel reason: an order's, a PO's …; "default": those with none of their own); none: every one */
  appliesTo: text('applies_to').array().notNull().default(sql`'{}'::text[]`),
  /** The entry names who ("Over Quantity Printed Mistake" by a user): a person chosen with it */
  needsPerson: boolean('needs_person').notNull().default(false),
  status: integer('status').notNull().default(1),
  createdBy: uuid('created_by'),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
}, (t) => [
  unique('reasons_tenant_id').on(t.tenantId, t.id),
  check('reasons_status', sql`${t.status} in (0, 1)`),
  uniqueIndex('reasons_kind_code').on(t.tenantId, t.kind, t.code),
  check('reasons_kind', sql`${t.kind} = any(${sql.raw(`array[${REASON_CODES.map((c) => `'${c}'`).join(', ')}]::text[]`)})`),
]);

/**
 * A plant's shifts (spec, masters: plant, name, start and end; one ending at or before its start runs past midnight,
 * its entries taking the day it started). One active shift of a name per plant. Status 1 active, 0 inactive
 */
export const shifts = pgTable('shifts', {
  id: uuid('id').primaryKey().defaultRandom(),
  tenantId: uuid('tenant_id').notNull().references(() => tenants.id),
  plantId: uuid('plant_id').notNull(),
  name: text('name').notNull(),
  startsAt: time('starts_at').notNull(),
  endsAt: time('ends_at').notNull(),
  status: integer('status').notNull().default(1),
  createdBy: uuid('created_by'),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
}, (t) => [
  unique('shifts_tenant_id').on(t.tenantId, t.id),
  check('shifts_status', sql`${t.status} in (0, 1)`),
  uniqueIndex('shifts_plant_name').on(t.tenantId, t.plantId, sql`lower(${t.name})`).where(sql`${t.status} = 1`),
  check('shifts_times', sql`${t.startsAt} <> ${t.endsAt}`),
  foreignKey({ name: 'shifts_plant_fk', columns: [t.tenantId, t.plantId], foreignColumns: [plants.tenantId, plants.id] }),
]);

/**
 * The plant's shop-floor people (spec, masters; decision 11: a people list, no login): code, name, plant, department,
 * the work centres they may run; a person who also signs in (a supervisor) may be linked to that user. Status 1
 * active, 0 inactive
 */
export const floorPeople = pgTable('floor_people', {
  id: uuid('id').primaryKey().defaultRandom(),
  tenantId: uuid('tenant_id').notNull().references(() => tenants.id),
  plantId: uuid('plant_id').notNull(),
  code: text('code').notNull(),
  name: text('name').notNull(),
  departmentId: uuid('department_id'),
  userId: uuid('user_id'),
  // Employees (owner 2026-11-19): their mobile (10 digits) and their role on the floor
  mobile: text('mobile'),
  // Its role: Master › Reasons › Employee role (0215: was the code as text; the kind checked by floor_people_role_kind)
  roleId: uuid('role_id').notNull(),
  status: integer('status').notNull().default(1),
  createdBy: uuid('created_by'),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
}, (t) => [
  unique('floor_people_tenant_id').on(t.tenantId, t.id),
  check('floor_people_status', sql`${t.status} in (0, 1)`),
  uniqueIndex('floor_people_code').on(t.tenantId, t.code),
  uniqueIndex('floor_people_user').on(t.tenantId, t.userId).where(sql`${t.userId} is not null`),
  index('floor_people_plant').on(t.tenantId, t.plantId),
  check('floor_people_mobile', sql`${t.mobile} is null or ${t.mobile} ~ '^[0-9]{10}$'`),
  foreignKey({ name: 'floor_people_plant_fk', columns: [t.tenantId, t.plantId], foreignColumns: [plants.tenantId, plants.id] }),
  foreignKey({ name: 'floor_people_department_fk', columns: [t.tenantId, t.departmentId], foreignColumns: [departments.tenantId, departments.id] }),
  foreignKey({ name: 'floor_people_user_fk', columns: [t.tenantId, t.userId], foreignColumns: [users.tenantId, users.id] }),
  foreignKey({ name: 'floor_people_role_fk', columns: [t.tenantId, t.roleId], foreignColumns: [reasons.tenantId, reasons.id] }),
  index('floor_people_role_id_fk_idx').on(t.tenantId, t.roleId),
]);

/** The work centres a shop-floor person may run */
export const floorPersonWorkCentres = pgTable('floor_person_work_centres', {
  tenantId: uuid('tenant_id').notNull().references(() => tenants.id),
  personId: uuid('person_id').notNull(),
  machineId: uuid('machine_id').notNull(),
}, (t) => [
  primaryKey({ columns: [t.personId, t.machineId] }),
  index('floor_person_work_centres_machine').on(t.tenantId, t.machineId),
  foreignKey({ name: 'floor_person_work_centres_person_fk', columns: [t.tenantId, t.personId], foreignColumns: [floorPeople.tenantId, floorPeople.id] }).onDelete('cascade'),
  foreignKey({ name: 'floor_person_work_centres_machine_fk', columns: [t.tenantId, t.machineId], foreignColumns: [machines.tenantId, machines.id] }),
]);

/**
 * Operator skills (owner 2026-12-21, plan.txt: the Operator Master's skills; step 15 "Authorised operator"): the
 * processes (Process Master codes) a person is qualified for, each until a date (none: no end)
 */
export const floorPersonSkills = pgTable('floor_person_skills', {
  tenantId: uuid('tenant_id').notNull().references(() => tenants.id),
  personId: uuid('person_id').notNull(),
  operation: text('operation').notNull(),
  validUntil: date('valid_until'),
}, (t) => [
  primaryKey({ columns: [t.personId, t.operation] }),
  index('floor_person_skills_person_id_fk_idx').on(t.tenantId, t.personId),
  check('floor_person_skills_operation', sql`length(${t.operation}) between 1 and 60`),
  foreignKey({ name: 'floor_person_skills_person_fk', columns: [t.tenantId, t.personId], foreignColumns: [floorPeople.tenantId, floorPeople.id] }).onDelete('cascade'),
]);

/**
 * Standard values per operation (SAP: a routing operation's standard values; D365: operation relations for all items):
 * an operation's speed an hour (in its input unit: sheets, or pieces for the pieces' operations), make-ready minutes,
 * make-ready waste (per plate change on printing) and running waste %, for every plant (no plant) or one plant. A
 * machine's own figure comes first, then its plant's standard, then the tenant's. 'estimate' marks the starting values
 * the ERP loads (manufacturing baseline), 'factory' the ones the factory gave; the plan says which it used. One active
 * row per operation and plant. Status 1 active, 0 inactive
 */
export const operationStandards = pgTable('operation_standards', {
  id: uuid('id').primaryKey().defaultRandom(),
  tenantId: uuid('tenant_id').notNull().references(() => tenants.id),
  plantId: uuid('plant_id'),
  operation: text('operation').notNull(),
  speedPerHour: integer('speed_per_hour'),
  makeReadyMinutes: numeric('make_ready_minutes', { precision: 8, scale: 2 }),
  makeReadyWaste: integer('make_ready_waste'),
  runningWastePct: numeric('running_waste_pct', { precision: 5, scale: 2 }),
  source: text('source').notNull().default('factory'),
  notes: text('notes'),
  status: integer('status').notNull().default(1),
  createdBy: uuid('created_by'),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
}, (t) => [
  unique('operation_standards_tenant_id').on(t.tenantId, t.id),
  check('operation_standards_status', sql`${t.status} in (0, 1)`),
  uniqueIndex('operation_standards_one_active').on(t.tenantId, sql`coalesce(${t.plantId}, '00000000-0000-0000-0000-000000000000'::uuid)`, t.operation).where(sql`${t.status} = 1`),
  check('operation_standards_source', sql`${t.source} in ('estimate', 'factory')`),
  check('operation_standards_figures', sql`coalesce(${t.speedPerHour}, 1) > 0 and coalesce(${t.makeReadyMinutes}, 0) >= 0 and coalesce(${t.makeReadyWaste}, 0) >= 0
    and coalesce(${t.runningWastePct}, 0) between 0 and 100`),
  foreignKey({ name: 'operation_standards_plant_fk', columns: [t.tenantId, t.plantId], foreignColumns: [plants.tenantId, plants.id] }),
  index('operation_standards_operation_fk_idx').on(t.tenantId, t.operation),
  operationFk('operation_standards_operation_fk', t),
]);

/**
 * The coating master of the owner's coating and lamination document (owner 2026-12-12, "everything from the PDF"):
 * a row a coat a coating puts on the sheet. Its Process Options (Coating) say which jobs take it; a drip-off is two
 * rows (its primer, over the sheet outside the gloss, and its topcoat). Worked out for a job as its ink is
 * (production/domain/finish-rules):  Kg = sheets × sheet m² × covered × g/m² ÷ 1000 × (1 + wastage %) + dead-load Kg
 */
export const coatingStandards = pgTable('coating_standards', {
  id: uuid('id').primaryKey().defaultRandom(),
  tenantId: uuid('tenant_id').notNull().references(() => tenants.id),
  name: text('name').notNull(),
  /** full: the whole sheet; outside_gloss: the sheet less its gloss (a drip-off's primer) */
  covers: text('covers').notNull().default('full'),
  coatedGsm: numeric('coated_gsm', { precision: 6, scale: 2 }).notNull(),
  uncoatedGsm: numeric('uncoated_gsm', { precision: 6, scale: 2 }).notNull(),
  wastagePct: numeric('wastage_pct', { precision: 5, scale: 2 }).notNull().default('0'),
  /** Kg once a job: what stays in the coater's pan or the duct */
  deadLoadKg: numeric('dead_load_kg', { precision: 8, scale: 3 }).notNull().default('0'),
  // The part of the dead-load expected back to the store at the job's end (the PDF's drain recovery %; 0320)
  drainRecoveryPct: numeric('drain_recovery_pct', { precision: 5, scale: 2 }).notNull().default('0'),
  /** The stock item the MR asks (none yet: the job says so) */
  itemId: uuid('item_id'),
  /** The Coating options it is for */
  optionIds: uuid('option_ids').array().notNull().default(sql`'{}'::uuid[]`),
  status: integer('status').notNull().default(1),
  createdBy: uuid('created_by'),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
}, (t) => [
  unique('coating_standards_tenant_id').on(t.tenantId, t.id),
  uniqueIndex('coating_standards_tenant_name').on(t.tenantId, sql`lower(${t.name})`),
  foreignKey({ name: 'coating_standards_item_fk', columns: [t.tenantId, t.itemId], foreignColumns: [items.tenantId, items.id] }),
  index('coating_standards_item_id_fk_idx').on(t.tenantId, t.itemId),
  check('coating_standards_status', sql`${t.status} in (0, 1)`),
  check('coating_standards_drain_recovery', sql`${t.drainRecoveryPct} >= 0 and ${t.drainRecoveryPct} <= 100`),
  check('coating_standards_covers', sql`${t.covers} in ('full', 'outside_gloss')`),
  check('coating_standards_figures', sql`${t.coatedGsm} > 0 and ${t.coatedGsm} <= 200 and ${t.uncoatedGsm} > 0 and ${t.uncoatedGsm} <= 200 and ${t.wastagePct} >= 0 and ${t.wastagePct} <= 100 and ${t.deadLoadKg} >= 0 and ${t.deadLoadKg} <= 1000`),
]);

/**
 * The lamination film master of the same document: a film, its microns and density, the running spoilage, the Kg
 * that threads the laminator, and a wet film's glue. Its Process Options (Lamination) say which jobs take it.
 *   Film Kg = sheets × sheet m² × µm × g/cm³ ÷ 1000 × (1 + spoilage %) + setup Kg;  glue Kg = sheets × sheet m² × g/m² ÷ 1000
 */
export const laminationFilmStandards = pgTable('lamination_film_standards', {
  id: uuid('id').primaryKey().defaultRandom(),
  tenantId: uuid('tenant_id').notNull().references(() => tenants.id),
  name: text('name').notNull(),
  microns: numeric('microns', { precision: 6, scale: 2 }).notNull(),
  density: numeric('density', { precision: 5, scale: 3 }).notNull(),
  spoilagePct: numeric('spoilage_pct', { precision: 5, scale: 2 }).notNull().default('0'),
  /** Kg once a job: what threads the nip rollers while the drum warms */
  setupKg: numeric('setup_kg', { precision: 8, scale: 3 }).notNull().default('0'),
  /** A wet film's laminating glue over the whole sheet, g/m² (0: thermal, no glue) */
  wetGlueGsm: numeric('wet_glue_gsm', { precision: 6, scale: 2 }).notNull().default('0'),
  // The roll widths stocked (mm; 0320): a job takes the narrowest at least the setting's margin wider than its sheet
  rollWidthsMm: integer('roll_widths_mm').array().notNull().default(sql`'{}'::integer[]`),
  filmItemId: uuid('film_item_id'),
  glueItemId: uuid('glue_item_id'),
  /** The Lamination options it is for */
  optionIds: uuid('option_ids').array().notNull().default(sql`'{}'::uuid[]`),
  status: integer('status').notNull().default(1),
  createdBy: uuid('created_by'),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
}, (t) => [
  unique('lamination_film_standards_tenant_id').on(t.tenantId, t.id),
  uniqueIndex('lamination_film_standards_tenant_name').on(t.tenantId, sql`lower(${t.name})`),
  foreignKey({ name: 'lamination_film_standards_film_item_fk', columns: [t.tenantId, t.filmItemId], foreignColumns: [items.tenantId, items.id] }),
  foreignKey({ name: 'lamination_film_standards_glue_item_fk', columns: [t.tenantId, t.glueItemId], foreignColumns: [items.tenantId, items.id] }),
  index('lamination_film_standards_film_item_id_fk_idx').on(t.tenantId, t.filmItemId),
  index('lamination_film_standards_glue_item_id_fk_idx').on(t.tenantId, t.glueItemId),
  check('lamination_film_standards_status', sql`${t.status} in (0, 1)`),
  check('lamination_film_standards_roll_widths', sql`cardinality(${t.rollWidthsMm}) <= 20 and 50 <= all(${t.rollWidthsMm}) and 3000 >= all(${t.rollWidthsMm})`),
  check('lamination_film_standards_figures', sql`${t.microns} > 0 and ${t.microns} <= 500 and ${t.density} > 0 and ${t.density} <= 5 and ${t.spoilagePct} >= 0 and ${t.spoilagePct} <= 100 and ${t.setupKg} >= 0 and ${t.setupKg} <= 1000 and ${t.wetGlueGsm} >= 0 and ${t.wetGlueGsm} <= 200`),
]);
