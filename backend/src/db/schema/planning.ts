import { sql } from 'drizzle-orm';
import { boolean, check, date, foreignKey, index, integer, jsonb, numeric, pgTable, text, timestamp, unique, uuid } from 'drizzle-orm/pg-core';
import { tenants } from './core';
import { items } from './masters';
import { companies, plants } from './org';

/** One MRP run: what it looked at and what it found. Every run is kept, so a proposal can be explained */
export const mrpRuns = pgTable('mrp_runs', {
  id: uuid('id').primaryKey().defaultRandom(),
  tenantId: uuid('tenant_id').notNull().references(() => tenants.id),
  companyId: uuid('company_id').notNull(),
  // manual: a planner pressed Run; nightly: the timed run
  kind: text('kind').notNull(),
  materials: integer('materials').notNull(),
  // ERPNext's "Add Safety Stock" (0247): the safety stock kept back (once per material) or not
  addSafetyStock: boolean('add_safety_stock').notNull().default(true),
  ranBy: uuid('ran_by'),
  ranAt: timestamp('ran_at', { withTimezone: true }).notNull().defaultNow(),
}, (t) => [
  unique('mrp_runs_tenant_id').on(t.tenantId, t.id),
  index('mrp_runs_company').on(t.tenantId, t.companyId, t.ranAt),
  check('mrp_runs_kind', sql`${t.kind} in ('manual', 'nightly')`),
  foreignKey({ name: 'mrp_runs_company_fk', columns: [t.tenantId, t.companyId], foreignColumns: [companies.tenantId, companies.id] }),
]);

/**
 * What MRP recommends for a material: advice, never a commitment. The next run replaces what nobody acted on. Its demand and
 * supply are kept as they stood, so it says why. A requisition made from it asks permission to buy.
 */
export const mrpProposals = pgTable('mrp_proposals', {
  id: uuid('id').primaryKey().defaultRandom(),
  tenantId: uuid('tenant_id').notNull().references(() => tenants.id),
  companyId: uuid('company_id').notNull(),
  plantId: uuid('plant_id').notNull(),
  runId: uuid('run_id').notNull(),
  itemId: uuid('item_id').notNull(),
  action: text('action').notNull(),
  quantity: numeric('quantity', { precision: 18, scale: 3 }).notNull(),
  shortage: numeric('shortage', { precision: 18, scale: 3 }).notNull(),
  uom: text('uom').notNull(),
  fromPlace: text('from_place'),
  requiredBy: date('required_by'),
  orderBy: date('order_by'),
  why: text('why').notNull(),
  // The documents that ask it and that bring it: [{ number, quantity }], [{ number, quantity, expectedOn }]
  demand: jsonb('demand').$type<Record<string, unknown>[]>().notNull(),
  supply: jsonb('supply').$type<Record<string, unknown>[]>().notNull(),
  // The job lines short at its plant that a Buy is for, in the holds' order: [{ lineId, quantity }] (owner 2026-11-17:
  // a PRQ made from it is pegged to them, mr_line_pegs)
  covers: jsonb('covers').$type<{ lineId: string; quantity: number }[]>().notNull().default([]),
  // Its figures in ERPNext's columns (0247; stock unit): Demand Qty, Ad-hoc Qty (job MRs still in their Review), Planned Qty,
  // On Hand (stock taken for its date), Planned Purchase Order (POs, RFQs, approved requisitions taken, summed), Safety Stock
  // (on a material's first row only), Required Qty (what a Buy is for, before MOQ and pack), Min Order Qty, Lead Time
  // (Purchase Time + Buffer Time)
  demandQty: numeric('demand_qty', { precision: 18, scale: 3 }).notNull().default('0'),
  adhocQty: numeric('adhoc_qty', { precision: 18, scale: 3 }).notNull().default('0'),
  plannedQty: numeric('planned_qty', { precision: 18, scale: 3 }).notNull().default('0'),
  inHandQty: numeric('in_hand_qty', { precision: 18, scale: 3 }).notNull().default('0'),
  poOrderedQty: numeric('po_ordered_qty', { precision: 18, scale: 3 }).notNull().default('0'),
  safetyStock: numeric('safety_stock', { precision: 18, scale: 3 }).notNull().default('0'),
  requiredQty: numeric('required_qty', { precision: 18, scale: 3 }).notNull().default('0'),
  minOrderQty: numeric('min_order_qty', { precision: 18, scale: 3 }).notNull().default('0'),
  leadTimeDays: integer('lead_time_days').notNull().default(0),
  // open; requisitioned: a PRQ asks it; dismissed: a planner said no; superseded: a later run replaced it
  status: text('status').notNull().default('open'),
  prqId: uuid('prq_id'),
  decidedBy: uuid('decided_by'),
  decidedAt: timestamp('decided_at', { withTimezone: true }),
}, (t) => [
  unique('mrp_proposals_tenant_id').on(t.tenantId, t.id),
  index('mrp_proposals_run').on(t.tenantId, t.runId),
  index('mrp_proposals_open').on(t.tenantId, t.companyId, t.status),
  check('mrp_proposals_action', sql`${t.action} in ('covered', 'transfer', 'wait_supply', 'wait_approval', 'expedite', 'buy')`),
  check('mrp_proposals_status', sql`${t.status} in ('open', 'requisitioned', 'dismissed', 'superseded')`),
  check('mrp_proposals_figures', sql`${t.demandQty} >= 0 and ${t.adhocQty} >= 0 and ${t.plannedQty} >= 0 and ${t.inHandQty} >= 0 and ${t.poOrderedQty} >= 0 and ${t.safetyStock} >= 0 and ${t.requiredQty} >= 0 and ${t.minOrderQty} >= 0 and ${t.leadTimeDays} >= 0`),
  foreignKey({ name: 'mrp_proposals_run_fk', columns: [t.tenantId, t.runId], foreignColumns: [mrpRuns.tenantId, mrpRuns.id] }),
  foreignKey({ name: 'mrp_proposals_item_fk', columns: [t.tenantId, t.itemId], foreignColumns: [items.tenantId, items.id] }),
  foreignKey({ name: 'mrp_proposals_plant_fk', columns: [t.tenantId, t.plantId], foreignColumns: [plants.tenantId, plants.id] }),
]);
