import { sql } from 'drizzle-orm';
import { date, boolean, check, foreignKey, index, integer, jsonb, numeric, pgTable, primaryKey, text, time, timestamp, unique, uniqueIndex, uuid } from 'drizzle-orm/pg-core';
import { departments, tenants, users } from './core';
import { documents } from './documents';
import { items, suppliers } from './masters';
import { categories, clients, processOptions, products } from './order-masters';
import { plants } from './org';

/**
 * The production masters the process steps use: machines (a printing machine's plate size and gripper go to the
 * plate maker) and reusable tools (offset dies, emboss blocks, foils blocks; SAP: production resources / tools).
 * Tools are tenant-wide, like items and suppliers; a machine stands in one plant (a work centre). Status 1 active, 0
 * inactive.
 */

/** The operation kinds' codes (modules/masters/domain/operations OPERATION_KINDS; a test keeps the two the same) */
export const OPERATION_CODES = ['sheeting', 'printing', 'coating', 'gang_separation', 'lamination', 'foil', 'spot_uv', 'emboss', 'die_cut', 'die_cut_emboss', 'guillotine', 'stripping',
  'pasting', 'folding', 'binding', 'packing'] as const;
const codes = sql.raw(`array[${OPERATION_CODES.map((c) => `'${c}'`).join(', ')}]::text[]`);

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
  // Printing / Cutting / Lamination … as the factory names them
  machineType: text('machine_type'),
  plateType: text('plate_type'),
  // The plate it takes, length × width in mm (both or neither), and its gripper in mm
  plateLengthMm: numeric('plate_length_mm', { precision: 10, scale: 2 }),
  plateWidthMm: numeric('plate_width_mm', { precision: 10, scale: 2 }),
  gripperMm: numeric('gripper_mm', { precision: 10, scale: 2 }),
  department: text('department'),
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
  // The current app's machine fields with no column here (operators, user list) and a figure that was not a number
  // (kept as typed, listed by the data move), shown read-only
  extraDetails: jsonb('extra_details'),
  status: integer('status').notNull().default(1),
  createdBy: uuid('created_by'),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
}, (t) => [
  unique('machines_tenant_id').on(t.tenantId, t.id),
  uniqueIndex('machines_tenant_code').on(t.tenantId, t.code),
  uniqueIndex('machines_tenant_name').on(t.tenantId, sql`lower(${t.name})`),
  check('machines_plate_size', sql`(${t.plateLengthMm} is null) = (${t.plateWidthMm} is null) and coalesce(${t.plateLengthMm}, 1) > 0 and coalesce(${t.plateWidthMm}, 1) > 0`),
  check('machines_gripper', sql`${t.gripperMm} is null or ${t.gripperMm} >= 0`),
  check('machines_speed', sql`(${t.speedPerHour} is null or ${t.speedPerHour} > 0) and ${t.speedUnit} in ('sheets', 'pieces')`),
  check('machines_minutes', sql`coalesce(${t.makeReadyMinutes}, 0) >= 0 and coalesce(${t.changeOverMinutes}, 0) >= 0`),
  check('machines_cost', sql`coalesce(${t.costPerHour}, 0) >= 0`),
  check('machines_sheet_size', sql`coalesce(${t.minSheetLengthIn}, 1) > 0 and coalesce(${t.minSheetWidthIn}, 1) > 0 and coalesce(${t.maxSheetLengthIn}, 1) > 0 and coalesce(${t.maxSheetWidthIn}, 1) > 0
    and coalesce(${t.minSheetLengthIn} <= ${t.maxSheetLengthIn}, true) and coalesce(${t.minSheetWidthIn} <= ${t.maxSheetWidthIn}, true)`),
  check('machines_operations', sql`${t.operationKinds} <@ ${codes}`),
  check('machines_calibration', sql`${t.calibrationDueOn} is null or ${t.lastCalibratedOn} is null or ${t.calibrationDueOn} >= ${t.lastCalibratedOn}`),
  check('machines_outside', sql`${t.outside} = (${t.supplierId} is not null)`),
  check('machines_resources', sql`coalesce(${t.maxColours}, 1) between 1 and 12 and coalesce(${t.makeReadyWasteSheets}, 0) >= 0 and coalesce(${t.runningWastePct}, 0) between 0 and 100
    and coalesce(${t.crewSize}, 0) >= 0 and coalesce(${t.labourRatePerHour}, 0) >= 0 and coalesce(${t.capacityHoursPerDay}, 1) > 0 and coalesce(${t.capacityHoursPerDay}, 1) <= 24`),
  index('machines_plant').on(t.tenantId, t.plantId),
  foreignKey({ name: 'machines_plant_fk', columns: [t.tenantId, t.plantId], foreignColumns: [plants.tenantId, plants.id] }),
  foreignKey({ name: 'machines_supplier_fk', columns: [t.tenantId, t.supplierId], foreignColumns: [suppliers.tenantId, suppliers.id] }),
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
  check('routing_steps_operation_known', sql`${t.operation} = any(${codes})`),
  foreignKey({ name: 'routing_steps_routing_fk', columns: [t.tenantId, t.routingId], foreignColumns: [routings.tenantId, routings.id] }).onDelete('cascade'),
  foreignKey({ name: 'routing_steps_work_centre_fk', columns: [t.tenantId, t.workCentreId], foreignColumns: [machines.tenantId, machines.id] }),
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
  dieType: text('die_type'),
  reference: text('reference'),
  remark: text('remark'),
  // The process step it was made in (null: entered by hand)
  sourceStepId: uuid('source_step_id'),
  status: integer('status').notNull().default(1),
  createdBy: uuid('created_by'),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
}, (t) => [
  unique('tools_tenant_id').on(t.tenantId, t.id),
  uniqueIndex('tools_tenant_kind_code').on(t.tenantId, t.kind, sql`lower(${t.code})`),
  uniqueIndex('tools_source_step').on(t.tenantId, t.sourceStepId),
  index('tools_tenant_product').on(t.tenantId, t.kind, t.productId),
  index('tools_tenant_artwork').on(t.tenantId, t.kind, sql`lower(${t.artworkNumber})`),
  check('tools_kind', sql`${t.kind} in ('offset_die', 'emboss_block', 'foils_block')`),
  check('tools_for', sql`${t.productId} is not null or ${t.artworkNumber} is not null`),
  check('tools_ups', sql`${t.ups} is null or ${t.ups} > 0`),
  check('tools_die_type', sql`${t.dieType} is null or ${t.kind} = 'offset_die'`),
  foreignKey({ name: 'tools_client_fk', columns: [t.tenantId, t.clientId], foreignColumns: [clients.tenantId, clients.id] }),
  foreignKey({ name: 'tools_product_fk', columns: [t.tenantId, t.productId], foreignColumns: [products.tenantId, products.id] }),
  foreignKey({ name: 'tools_supplier_fk', columns: [t.tenantId, t.supplierId], foreignColumns: [suppliers.tenantId, suppliers.id] }),
  foreignKey({ name: 'tools_source_step_fk', columns: [t.tenantId, t.sourceStepId], foreignColumns: [documents.tenantId, documents.id] }),
]);

/** The reason kinds' codes (modules/masters/domain/floor REASON_KINDS; a test keeps the two the same) */
export const REASON_CODES = ['waste', 'downtime', 'qc_reject', 'close_short', 'reprint', 'grn_reject'] as const;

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
  status: integer('status').notNull().default(1),
  createdBy: uuid('created_by'),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
}, (t) => [
  unique('reasons_tenant_id').on(t.tenantId, t.id),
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
  status: integer('status').notNull().default(1),
  createdBy: uuid('created_by'),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
}, (t) => [
  unique('floor_people_tenant_id').on(t.tenantId, t.id),
  uniqueIndex('floor_people_code').on(t.tenantId, t.code),
  uniqueIndex('floor_people_user').on(t.tenantId, t.userId).where(sql`${t.userId} is not null`),
  index('floor_people_plant').on(t.tenantId, t.plantId),
  foreignKey({ name: 'floor_people_plant_fk', columns: [t.tenantId, t.plantId], foreignColumns: [plants.tenantId, plants.id] }),
  foreignKey({ name: 'floor_people_department_fk', columns: [t.tenantId, t.departmentId], foreignColumns: [departments.tenantId, departments.id] }),
  foreignKey({ name: 'floor_people_user_fk', columns: [t.tenantId, t.userId], foreignColumns: [users.tenantId, users.id] }),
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
 * Material rules (decision 18; review M14): the material an operation (or one of its options) uses and its quantity
 * per printing sheet, m² of printing sheet, piece or plate, in one of the item's units; a Job Card's MR asks them with
 * its paper and inks. One active rule per operation, option and item. Kept by the production head; tenant-wide
 */
export const materialRules = pgTable('material_rules', {
  id: uuid('id').primaryKey().defaultRandom(),
  tenantId: uuid('tenant_id').notNull().references(() => tenants.id),
  operation: text('operation').notNull(),
  // One option of the operation (a lamination, a coating, a pasting, a binding); none: the operation whatever its option
  processOptionId: uuid('process_option_id'),
  itemId: uuid('item_id').notNull(),
  // per_sheet / per_sqm / per_piece / per_plate / per_impression / fixed_setup / per_kg
  basis: text('basis').notNull(),
  quantity: numeric('quantity', { precision: 18, scale: 6 }).notNull(),
  uom: text('uom').notNull(),
  // The quantity is for this many of the basis: 1, or 1000 (2.5 Kg per 1,000 pieces)
  ratePer: integer('rate_per').notNull().default(1),
  // An allowance on top of the quantity (none: 0)
  wastePct: numeric('waste_pct', { precision: 6, scale: 3 }),
  notes: text('notes'),
  // Only an approved rule is read for a job; a change of an approved one is a new draft, the old one closed when it is approved
  approvalStatus: text('approval_status').notNull().default('draft'),
  approvedBy: uuid('approved_by'),
  approvedAt: timestamp('approved_at', { withTimezone: true }),
  effectiveFrom: date('effective_from').notNull().default(sql`current_date`),
  effectiveTo: date('effective_to'),
  status: integer('status').notNull().default(1),
  createdBy: uuid('created_by'),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
}, (t) => [
  unique('material_rules_tenant_id').on(t.tenantId, t.id),
  uniqueIndex('material_rules_one_active').on(t.tenantId, t.operation, sql`coalesce(${t.processOptionId}, '00000000-0000-0000-0000-000000000000'::uuid)`, t.itemId, t.effectiveFrom, t.approvalStatus).where(sql`${t.status} = 1`),
  check('material_rules_operation', sql`${t.operation} = any(${codes})`),
  check('material_rules_basis', sql`${t.basis} in ('per_sheet', 'per_sqm', 'per_piece', 'per_plate', 'per_impression', 'fixed_setup', 'per_kg')`),
  check('material_rules_quantity', sql`${t.quantity} > 0`),
  check('material_rules_rate_per', sql`${t.ratePer} in (1, 1000)`),
  check('material_rules_waste', sql`coalesce(${t.wastePct}, 0) between 0 and 100`),
  check('material_rules_approval', sql`${t.approvalStatus} in ('draft', 'approved')`),
  check('material_rules_dates', sql`${t.effectiveTo} is null or ${t.effectiveTo} >= ${t.effectiveFrom}`),
  foreignKey({ name: 'material_rules_option_fk', columns: [t.tenantId, t.processOptionId], foreignColumns: [processOptions.tenantId, processOptions.id] }),
  foreignKey({ name: 'material_rules_item_fk', columns: [t.tenantId, t.itemId], foreignColumns: [items.tenantId, items.id] }),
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
  uniqueIndex('operation_standards_one_active').on(t.tenantId, sql`coalesce(${t.plantId}, '00000000-0000-0000-0000-000000000000'::uuid)`, t.operation).where(sql`${t.status} = 1`),
  check('operation_standards_operation', sql`${t.operation} = any(${codes})`),
  check('operation_standards_source', sql`${t.source} in ('estimate', 'factory')`),
  check('operation_standards_figures', sql`coalesce(${t.speedPerHour}, 1) > 0 and coalesce(${t.makeReadyMinutes}, 0) >= 0 and coalesce(${t.makeReadyWaste}, 0) >= 0
    and coalesce(${t.runningWastePct}, 0) between 0 and 100`),
  foreignKey({ name: 'operation_standards_plant_fk', columns: [t.tenantId, t.plantId], foreignColumns: [plants.tenantId, plants.id] }),
]);
