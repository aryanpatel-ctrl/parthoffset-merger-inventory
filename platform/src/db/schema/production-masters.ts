import { sql } from 'drizzle-orm';
import { check, foreignKey, index, integer, jsonb, numeric, pgTable, text, timestamp, unique, uniqueIndex, uuid } from 'drizzle-orm/pg-core';
import { tenants } from './core';
import { documents } from './documents';
import { suppliers } from './masters';
import { clients, products } from './order-masters';

/**
 * The production masters the process steps use: machines (a printing machine's plate size and gripper go to the
 * plate maker) and reusable tools (offset dies, emboss blocks, foils blocks; SAP: production resources / tools).
 * Tenant-wide (no company or plant), like items and suppliers. Status 1 active, 0 inactive.
 */

/** Machines (the current app's Machine master: code, name, type, plate type and size, gripper, department) */
export const machines = pgTable('machines', {
  id: uuid('id').primaryKey().defaultRandom(),
  tenantId: uuid('tenant_id').notNull().references(() => tenants.id),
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
  // The current app's machine fields the platform's master has no column for (speed, operators, make-ready and
  // change-over times, cost per hour, sheet sizes), kept as they were and shown read-only (lead decision 2026-11-01)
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
