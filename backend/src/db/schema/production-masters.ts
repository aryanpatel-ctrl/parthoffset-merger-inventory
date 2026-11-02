import { sql } from 'drizzle-orm';
import { check, foreignKey, index, integer, jsonb, numeric, pgTable, text, timestamp, unique, uniqueIndex, uuid } from 'drizzle-orm/pg-core';
import { tenants } from './core';
import { documents } from './documents';
import { suppliers } from './masters';
import { clients, products } from './order-masters';
import { plants } from './org';

/**
 * The production masters the process steps use: machines (a printing machine's plate size and gripper go to the
 * plate maker) and reusable tools (offset dies, emboss blocks, foils blocks; SAP: production resources / tools).
 * Tools are tenant-wide, like items and suppliers; a machine stands in one plant (a work centre). Status 1 active, 0
 * inactive.
 */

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
  index('machines_plant').on(t.tenantId, t.plantId),
  foreignKey({ name: 'machines_plant_fk', columns: [t.tenantId, t.plantId], foreignColumns: [plants.tenantId, plants.id] }),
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
