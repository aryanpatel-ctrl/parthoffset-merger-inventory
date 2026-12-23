import { sql } from 'drizzle-orm';
import { boolean, check, date, foreignKey, index, integer, numeric, pgTable, primaryKey, text, timestamp, unique, uniqueIndex, uuid } from 'drizzle-orm/pg-core';
import { tenants } from './core';
import { documents } from './documents';
import { items, suppliers, units } from './masters';
import { companies, plants, storageLocations } from './org';

/**
 * The stock ledger (SAP: material documents; Dynamics 365: inventory transactions). Stock changes only by posting a
 * material document; its movement lines are never changed or deleted (a correction is a reversal), and the balances
 * are kept from them in the same transaction.
 */
export const materialDocuments = pgTable('material_documents', {
  // The document's id in the registry (its number, status and flow are there)
  id: uuid('id').primaryKey(),
  tenantId: uuid('tenant_id').notNull().references(() => tenants.id),
  companyId: uuid('company_id').notNull(),
  // The company's local date the stock moved on, and the moment it is ordered at in the ledger
  postingDate: date('posting_date').notNull(),
  moment: timestamp('moment', { withTimezone: true }).notNull(),
  referenceDocId: uuid('reference_doc_id'),
  // A posting sent twice with the same key is posted once
  idempotencyKey: text('idempotency_key'),
  reversalOf: uuid('reversal_of'),
  reason: text('reason'),
  userId: uuid('user_id'),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
}, (t) => [
  uniqueIndex('material_documents_idempotency').on(t.tenantId, t.idempotencyKey).where(sql`${t.idempotencyKey} is not null`),
  // A material document is reversed at most once
  uniqueIndex('material_documents_one_reversal').on(t.reversalOf).where(sql`${t.reversalOf} is not null`),
  unique('material_documents_tenant_id').on(t.tenantId, t.id),
  foreignKey({ name: 'material_documents_doc_fk', columns: [t.tenantId, t.id], foreignColumns: [documents.tenantId, documents.id] }),
  foreignKey({ name: 'material_documents_company_fk', columns: [t.tenantId, t.companyId], foreignColumns: [companies.tenantId, companies.id] }),
]);

/**
 * One stock change of one lot: item × storage location × batch × stock type × special stock (and its owner). Quantity in the item's stock unit,
 * + in / − out; value + / − at the lot's rate (moving average), so the lot's value is always the sum of its lines.
 */
export const stockMovements = pgTable('stock_movements', {
  id: uuid('id').primaryKey().defaultRandom(),
  tenantId: uuid('tenant_id').notNull().references(() => tenants.id),
  materialDocId: uuid('material_doc_id').notNull(),
  lineNo: integer('line_no').notNull(),
  movementType: text('movement_type').notNull(),
  itemId: uuid('item_id').notNull(),
  storageLocationId: uuid('storage_location_id').notNull(),
  plantId: uuid('plant_id').notNull(),
  companyId: uuid('company_id').notNull(),
  // '' when the item is not kept in batches
  batch: text('batch').notNull().default(''),
  // unrestricted / quality / blocked (SAP stock types)
  stockType: text('stock_type').notNull(),
  // Special stock (domain/movement-types SPECIAL_STOCKS): '' free, or job / vendor / order with its owner's id (free: nil)
  specialStock: text('special_stock').notNull().default(''),
  specialRef: uuid('special_ref').notNull().default('00000000-0000-0000-0000-000000000000'),
  quantity: numeric('quantity', { precision: 18, scale: 3 }).notNull(),
  value: numeric('value', { precision: 18, scale: 4 }).notNull(),
  // As entered: 5 Ream (the quantity above is 2500 Sheets)
  entryQuantity: numeric('entry_quantity', { precision: 18, scale: 3 }).notNull(),
  entryUom: text('entry_uom').notNull(),
  moment: timestamp('moment', { withTimezone: true }).notNull(),
  reversalOf: uuid('reversal_of'),
  // The batch's expiry date when this was posted (kept as it was; the batch's own may change by a retest)
  expiryDate: date('expiry_date'),
  // The stock's age, for stock that came in by a transfer (owner decisions 2026-10-30 and 2026-10-31): the age the lot
  // it left had then (out of a batch, the batch's), taken at posting and kept, so moved stock keeps its age; every
  // reversal of an out movement (a transfer, an issue, scrap, a count difference …) puts the stock back with the age
  // it left with. Empty: the stock is as old as this movement, or its own batch's first receipt gives it its age
  agedFrom: timestamp('aged_from', { withTimezone: true }),
  // The document line it posts (ERPNext: voucher_detail_no; 0200): its document type (GRN, MI, JWC …; MR for an issue or
  // a return on an MR line, SAP's reservation item) and the line's id. Both legs of a transfer and a reversal carry it.
  // Empty on rows posted before 2026-12 that could not be traced (the MR issues were filled in)
  sourceDocType: text('source_doc_type'),
  sourceLineId: uuid('source_line_id'),
  // How the value was got, so a repost after a back-dated posting works it out again (0315): given, average, pair,
  // reverses, target (with target_rate, a Stock Reconciliation's new rate), repack or zero
  valueRule: text('value_rule').notNull().default('given'),
  targetRate: numeric('target_rate', { precision: 18, scale: 6 }),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
}, (t) => [
  check('stock_movements_value_rule', sql`${t.valueRule} in ('given', 'average', 'pair', 'reverses', 'target', 'repack', 'zero')`),
  check('stock_movements_target_rate', sql`(${t.valueRule} = 'target') = (${t.targetRate} is not null)`),
  check('stock_movements_aged_from', sql`${t.agedFrom} is null or ${t.agedFrom} <= ${t.moment}`),
  check('stock_movements_source', sql`(${t.sourceDocType} is null) = (${t.sourceLineId} is null)`),
  index('stock_movements_source_line').on(t.tenantId, t.sourceLineId).where(sql`${t.sourceLineId} is not null`),
  index('stock_movements_lot').on(t.tenantId, t.storageLocationId, t.itemId, t.batch, t.stockType, t.specialStock, t.specialRef, t.moment),
  check('stock_movements_special', sql`(${t.specialStock} = '' and ${t.specialRef} = '00000000-0000-0000-0000-000000000000') or (${t.specialStock} in ('job', 'vendor', 'order') and ${t.specialRef} <> '00000000-0000-0000-0000-000000000000')`),
  index('stock_movements_item').on(t.tenantId, t.itemId, t.moment),
  index('stock_movements_doc').on(t.tenantId, t.materialDocId),
  // A job's or an order's own stock read by its owner alone (the job's WIP and cost, FG stock, dispatch)
  index('stock_movements_special').on(t.tenantId, t.specialStock, t.specialRef, t.movementType).where(sql`${t.specialStock} <> ''`),
  check('stock_movements_stock_type', sql`${t.stockType} in ('unrestricted', 'quality', 'blocked')`),
  uniqueIndex('stock_movements_one_reversal').on(t.reversalOf).where(sql`${t.reversalOf} is not null`),
  foreignKey({ name: 'stock_movements_doc_fk', columns: [t.tenantId, t.materialDocId], foreignColumns: [materialDocuments.tenantId, materialDocuments.id] }),
  foreignKey({ name: 'stock_movements_item_fk', columns: [t.tenantId, t.itemId], foreignColumns: [items.tenantId, items.id] }),
  foreignKey({ name: 'stock_movements_location_fk', columns: [t.tenantId, t.storageLocationId], foreignColumns: [storageLocations.tenantId, storageLocations.id] }),
  foreignKey({ name: 'stock_movements_plant_fk', columns: [t.tenantId, t.plantId], foreignColumns: [plants.tenantId, plants.id] }),
]);

/**
 * Every value a repost changed (0315; ERPNext: Repost Item Valuation): the movement, its old and new value, and the
 * back-dated posting that changed it. Written only by the function stock_repost_value
 */
export const stockValueReposts = pgTable('stock_value_reposts', {
  id: uuid('id').primaryKey().defaultRandom(),
  tenantId: uuid('tenant_id').notNull().references(() => tenants.id),
  movementId: uuid('movement_id').notNull().references(() => stockMovements.id),
  causeDocId: uuid('cause_doc_id').notNull().references(() => materialDocuments.id),
  oldValue: numeric('old_value', { precision: 18, scale: 4 }).notNull(),
  newValue: numeric('new_value', { precision: 18, scale: 4 }).notNull(),
  at: timestamp('at', { withTimezone: true }).notNull().defaultNow(),
}, (t) => [
  index('stock_value_reposts_movement').on(t.movementId),
  index('stock_value_reposts_cause').on(t.causeDocId),
  index('stock_value_reposts_tenant').on(t.tenantId),
]);

/** What each lot holds now: the sum of its movement lines, kept in the posting's transaction. Never below zero */
export const stockBalances = pgTable('stock_balances', {
  tenantId: uuid('tenant_id').notNull().references(() => tenants.id),
  storageLocationId: uuid('storage_location_id').notNull(),
  itemId: uuid('item_id').notNull(),
  batch: text('batch').notNull().default(''),
  stockType: text('stock_type').notNull(),
  // Special stock, as on the movements: part of the lot (a Job Card's paper is not the store's)
  specialStock: text('special_stock').notNull().default(''),
  specialRef: uuid('special_ref').notNull().default('00000000-0000-0000-0000-000000000000'),
  plantId: uuid('plant_id').notNull(),
  companyId: uuid('company_id').notNull(),
  quantity: numeric('quantity', { precision: 18, scale: 3 }).notNull().default('0'),
  value: numeric('value', { precision: 18, scale: 4 }).notNull().default('0'),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
}, (t) => [
  primaryKey({ columns: [t.tenantId, t.storageLocationId, t.itemId, t.batch, t.stockType, t.specialStock, t.specialRef] }),
  check('stock_balances_special', sql`(${t.specialStock} = '' and ${t.specialRef} = '00000000-0000-0000-0000-000000000000') or (${t.specialStock} in ('job', 'vendor', 'order') and ${t.specialRef} <> '00000000-0000-0000-0000-000000000000')`),
  index('stock_balances_item').on(t.tenantId, t.itemId),
  index('stock_balances_plant').on(t.tenantId, t.plantId),
  index('stock_balances_special').on(t.tenantId, t.specialStock, t.specialRef).where(sql`${t.specialStock} <> ''`),
  check('stock_balances_stock_type', sql`${t.stockType} in ('unrestricted', 'quality', 'blocked')`),
  check('stock_balances_not_negative', sql`${t.quantity} >= 0`),
  foreignKey({ name: 'stock_balances_item_fk', columns: [t.tenantId, t.itemId], foreignColumns: [items.tenantId, items.id] }),
  foreignKey({ name: 'stock_balances_location_fk', columns: [t.tenantId, t.storageLocationId], foreignColumns: [storageLocations.tenantId, storageLocations.id] }),
]);

/**
 * How an item is planned and bought (owner 2026-11-06, SAP: the material's MRP views): for one item or a whole item type,
 * at one plant or the whole company, between two dates; a change is a new row, never an overwrite. The company-wide item
 * rows with a reorder point are the reorder levels. Rules: stock/domain/planning-policy-rules
 */
export const materialPlanningPolicies = pgTable('material_planning_policies', {
  id: uuid('id').primaryKey().defaultRandom(),
  tenantId: uuid('tenant_id').notNull().references(() => tenants.id),
  companyId: uuid('company_id').notNull(),
  // None: the whole company
  plantId: uuid('plant_id'),
  // One item, or a default for a whole item type
  itemId: uuid('item_id'),
  itemType: text('item_type'),
  // job_specific / common_stock / replenishment (none: as before policies)
  buyingType: text('buying_type'),
  reorderPoint: numeric('reorder_point', { precision: 18, scale: 3 }),
  reorderQty: numeric('reorder_qty', { precision: 18, scale: 3 }),
  safetyStock: numeric('safety_stock', { precision: 18, scale: 3 }),
  // Days a supplier needs: an MR made from the low-stock list is required by today + the longest
  leadTimeDays: integer('lead_time_days'),
  // ERPNext's Buffer Time (0247): MRP's Release Date = the need date − the Purchase Time (lead_time_days) − this; none: 0
  bufferDays: integer('buffer_days'),
  moq: numeric('moq', { precision: 18, scale: 3 }),
  packMultiple: numeric('pack_multiple', { precision: 18, scale: 3 }),
  // The Max of Min/Max: the Min is the reorder point, one figure with one meaning
  maxStock: numeric('max_stock', { precision: 18, scale: 3 }),
  // fixed_quantity / lot_for_lot / min_max (none: as before policies)
  lotSizing: text('lot_sizing'),
  // continuous / periodic, every review_days days
  reviewMethod: text('review_method'),
  reviewDays: integer('review_days'),
  preferredSupplierId: uuid('preferred_supplier_id'),
  autoRequisition: boolean('auto_requisition').notNull().default(false),
  effectiveFrom: date('effective_from').notNull().default(sql`current_date`),
  effectiveTo: date('effective_to'),
  // active / deleted
  status: text('status').notNull().default('active'),
  createdBy: uuid('created_by'),
  updatedBy: uuid('updated_by'),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
}, (t) => [
  unique('material_planning_policies_tenant_id').on(t.tenantId, t.id),
  // One live row per item or type, plant and start date
  uniqueIndex('material_planning_policies_one_version').on(t.tenantId, t.companyId, sql`coalesce(${t.plantId}, '00000000-0000-0000-0000-000000000000'::uuid)`, sql`coalesce(${t.itemId}::text, ${t.itemType})`, t.effectiveFrom).where(sql`${t.status} = 'active'`),
  index('material_planning_policies_item').on(t.tenantId, t.itemId),
  check('material_planning_policies_one_subject', sql`(${t.itemId} is null) <> (${t.itemType} is null)`),
  check('material_planning_policies_no_type_reorder', sql`${t.itemId} is not null or (${t.reorderPoint} is null and ${t.reorderQty} is null)`),
  check('material_planning_policies_figures', sql`coalesce(${t.reorderPoint}, 0) >= 0 and coalesce(${t.reorderQty}, 0) >= 0 and coalesce(${t.safetyStock}, 0) >= 0 and coalesce(${t.moq}, 0) >= 0 and coalesce(${t.packMultiple}, 1) > 0 and coalesce(${t.leadTimeDays}, 0) between 0 and 365 and ${t.status} in ('active', 'deleted')`),
  check('material_planning_policies_buying_type', sql`${t.buyingType} is null or ${t.buyingType} in ('job_specific', 'common_stock', 'replenishment')`),
  check('material_planning_policies_dates', sql`${t.effectiveTo} is null or ${t.effectiveTo} >= ${t.effectiveFrom}`),
  check('material_planning_policies_lot_sizing', sql`${t.lotSizing} is null or ${t.lotSizing} in ('fixed_quantity', 'lot_for_lot', 'min_max')`),
  check('material_planning_policies_review', sql`(${t.reviewMethod} is null or ${t.reviewMethod} in ('continuous', 'periodic')) and coalesce(${t.reviewDays}, 1) between 1 and 365`),
  check('material_planning_policies_max', sql`${t.itemId} is not null or ${t.maxStock} is null`),
  check('material_planning_policies_max_above_min', sql`${t.maxStock} is null or ${t.maxStock} > coalesce(${t.reorderPoint}, 0)`),
  check('material_planning_policies_buffer_days', sql`coalesce(${t.bufferDays}, 0) between 0 and 365`),
  foreignKey({ name: 'material_planning_policies_company_fk', columns: [t.tenantId, t.companyId], foreignColumns: [companies.tenantId, companies.id] }),
  foreignKey({ name: 'material_planning_policies_plant_fk', columns: [t.tenantId, t.plantId], foreignColumns: [plants.tenantId, plants.id] }),
  foreignKey({ name: 'material_planning_policies_item_fk', columns: [t.tenantId, t.itemId], foreignColumns: [items.tenantId, items.id] }),
  foreignKey({ name: 'material_planning_policies_supplier_fk', columns: [t.tenantId, t.preferredSupplierId], foreignColumns: [suppliers.tenantId, suppliers.id] }),
]);

/**
 * Where an item, or a whole item type, is kept at a plant (owner's blueprint 2026-11-07): where it is received and issued,
 * where it may sit, how it must be stored, and how much the floor should hold and what fills it. One live row per item
 * or type and plant; a change is audited, not dated, because it moves no calculation. Whether an item may sit on the
 * floor at all is its Store or Floor mark on the item, kept there
 */
export const materialStoragePolicies = pgTable('material_storage_policies', {
  id: uuid('id').primaryKey().defaultRandom(),
  tenantId: uuid('tenant_id').notNull().references(() => tenants.id),
  plantId: uuid('plant_id').notNull(),
  // One item, or a default for a whole item type
  itemId: uuid('item_id'),
  itemType: text('item_type'),
  receivingLocationId: uuid('receiving_location_id'),
  issueLocationId: uuid('issue_location_id'),
  // The storage locations it may sit in, each checked by the service (none: anywhere)
  allowedLocationIds: uuid('allowed_location_ids').array().notNull().default(sql`'{}'::uuid[]`),
  // In words: cool and dry, away from sunlight
  storageConditions: text('storage_conditions'),
  floorMin: numeric('floor_min', { precision: 18, scale: 3 }),
  floorMax: numeric('floor_max', { precision: 18, scale: 3 }),
  // The store that fills the floor
  replenishFromLocationId: uuid('replenish_from_location_id'),
  // active / deleted
  status: text('status').notNull().default('active'),
  createdBy: uuid('created_by'),
  updatedBy: uuid('updated_by'),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
}, (t) => [
  unique('material_storage_policies_tenant_id').on(t.tenantId, t.id),
  uniqueIndex('material_storage_policies_one_live').on(t.tenantId, t.plantId, sql`coalesce(${t.itemId}::text, ${t.itemType})`).where(sql`${t.status} = 'active'`),
  index('material_storage_policies_item').on(t.tenantId, t.itemId),
  check('material_storage_policies_one_subject', sql`(${t.itemId} is null) <> (${t.itemType} is null)`),
  check('material_storage_policies_floor', sql`coalesce(${t.floorMin}, 0) >= 0 and coalesce(${t.floorMax}, 0) >= coalesce(${t.floorMin}, 0) and (${t.itemId} is not null or (${t.floorMin} is null and ${t.floorMax} is null))`),
  check('material_storage_policies_status', sql`${t.status} in ('active', 'deleted')`),
  foreignKey({ name: 'material_storage_policies_plant_fk', columns: [t.tenantId, t.plantId], foreignColumns: [plants.tenantId, plants.id] }),
  foreignKey({ name: 'material_storage_policies_item_fk', columns: [t.tenantId, t.itemId], foreignColumns: [items.tenantId, items.id] }),
  foreignKey({ name: 'material_storage_policies_receiving_fk', columns: [t.tenantId, t.receivingLocationId], foreignColumns: [storageLocations.tenantId, storageLocations.id] }),
  foreignKey({ name: 'material_storage_policies_issue_fk', columns: [t.tenantId, t.issueLocationId], foreignColumns: [storageLocations.tenantId, storageLocations.id] }),
  foreignKey({ name: 'material_storage_policies_replenish_fk', columns: [t.tenantId, t.replenishFromLocationId], foreignColumns: [storageLocations.tenantId, storageLocations.id] }),
]);

/**
 * What one supplier sells one item as (owner 2026-11-06; SAP: the purchasing info record): its pack, minimum, multiple,
 * unit and lead time, between two dates. A change is a new row, never an overwrite. Read before the item's planning
 * policy, which is read before the item itself
 */
export const supplierMaterialTerms = pgTable('supplier_material_terms', {
  id: uuid('id').primaryKey().defaultRandom(),
  tenantId: uuid('tenant_id').notNull().references(() => tenants.id),
  companyId: uuid('company_id').notNull(),
  supplierId: uuid('supplier_id').notNull(),
  itemId: uuid('item_id').notNull(),
  packSize: numeric('pack_size', { precision: 18, scale: 3 }),
  moq: numeric('moq', { precision: 18, scale: 3 }),
  purchaseMultiple: numeric('purchase_multiple', { precision: 18, scale: 3 }),
  purchaseUom: text('purchase_uom'),
  leadTimeDays: integer('lead_time_days'),
  effectiveFrom: date('effective_from').notNull().default(sql`current_date`),
  effectiveTo: date('effective_to'),
  // active / deleted
  status: text('status').notNull().default('active'),
  createdBy: uuid('created_by'),
  updatedBy: uuid('updated_by'),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
}, (t) => [
  unique('supplier_material_terms_tenant_id').on(t.tenantId, t.id),
  uniqueIndex('supplier_material_terms_one_version').on(t.tenantId, t.companyId, t.supplierId, t.itemId, t.effectiveFrom).where(sql`${t.status} = 'active'`),
  index('supplier_material_terms_item').on(t.tenantId, t.itemId),
  check('supplier_material_terms_figures', sql`coalesce(${t.packSize}, 1) > 0 and coalesce(${t.moq}, 0) >= 0 and coalesce(${t.purchaseMultiple}, 1) > 0 and coalesce(${t.leadTimeDays}, 0) between 0 and 365 and ${t.status} in ('active', 'deleted')`),
  check('supplier_material_terms_dates', sql`${t.effectiveTo} is null or ${t.effectiveTo} >= ${t.effectiveFrom}`),
  foreignKey({ name: 'supplier_material_terms_company_fk', columns: [t.tenantId, t.companyId], foreignColumns: [companies.tenantId, companies.id] }),
  foreignKey({ name: 'supplier_material_terms_supplier_fk', columns: [t.tenantId, t.supplierId], foreignColumns: [suppliers.tenantId, suppliers.id] }),
  foreignKey({ name: 'supplier_material_terms_item_fk', columns: [t.tenantId, t.itemId], foreignColumns: [items.tenantId, items.id] }),
  // Its unit is Master › Units' (0211)
  foreignKey({ name: 'supplier_material_terms_purchase_uom_fk', columns: [t.tenantId, t.purchaseUom], foreignColumns: [units.tenantId, units.code] }),
  index('supplier_material_terms_purchase_uom_fk_idx').on(t.tenantId, t.purchaseUom),
]);
