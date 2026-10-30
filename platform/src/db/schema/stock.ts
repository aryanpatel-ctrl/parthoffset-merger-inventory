import { sql } from 'drizzle-orm';
import { check, date, foreignKey, index, integer, numeric, pgTable, primaryKey, text, timestamp, uniqueIndex, uuid } from 'drizzle-orm/pg-core';
import { tenants } from './core';
import { documents } from './documents';
import { items } from './masters';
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
  foreignKey({ name: 'material_documents_doc_fk', columns: [t.tenantId, t.id], foreignColumns: [documents.tenantId, documents.id] }),
  foreignKey({ name: 'material_documents_company_fk', columns: [t.tenantId, t.companyId], foreignColumns: [companies.tenantId, companies.id] }),
]);

/**
 * One stock change of one lot: item × storage location × batch × stock type. Quantity in the item's stock unit,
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
  quantity: numeric('quantity', { precision: 18, scale: 3 }).notNull(),
  value: numeric('value', { precision: 18, scale: 4 }).notNull(),
  // As entered: 5 Ream (the quantity above is 2500 Sheets)
  entryQuantity: numeric('entry_quantity', { precision: 18, scale: 3 }).notNull(),
  entryUom: text('entry_uom').notNull(),
  moment: timestamp('moment', { withTimezone: true }).notNull(),
  reversalOf: uuid('reversal_of'),
  // The batch's expiry date when this was posted (kept as it was; the batch's own may change by a retest)
  expiryDate: date('expiry_date'),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
}, (t) => [
  index('stock_movements_lot').on(t.tenantId, t.storageLocationId, t.itemId, t.batch, t.stockType, t.moment),
  index('stock_movements_item').on(t.tenantId, t.itemId, t.moment),
  index('stock_movements_doc').on(t.tenantId, t.materialDocId),
  uniqueIndex('stock_movements_one_reversal').on(t.reversalOf).where(sql`${t.reversalOf} is not null`),
  foreignKey({ name: 'stock_movements_doc_fk', columns: [t.tenantId, t.materialDocId], foreignColumns: [documents.tenantId, documents.id] }),
  foreignKey({ name: 'stock_movements_item_fk', columns: [t.tenantId, t.itemId], foreignColumns: [items.tenantId, items.id] }),
  foreignKey({ name: 'stock_movements_location_fk', columns: [t.tenantId, t.storageLocationId], foreignColumns: [storageLocations.tenantId, storageLocations.id] }),
  foreignKey({ name: 'stock_movements_plant_fk', columns: [t.tenantId, t.plantId], foreignColumns: [plants.tenantId, plants.id] }),
]);

/** What each lot holds now: the sum of its movement lines, kept in the posting's transaction. Never below zero */
export const stockBalances = pgTable('stock_balances', {
  tenantId: uuid('tenant_id').notNull().references(() => tenants.id),
  storageLocationId: uuid('storage_location_id').notNull(),
  itemId: uuid('item_id').notNull(),
  batch: text('batch').notNull().default(''),
  stockType: text('stock_type').notNull(),
  plantId: uuid('plant_id').notNull(),
  companyId: uuid('company_id').notNull(),
  quantity: numeric('quantity', { precision: 18, scale: 3 }).notNull().default('0'),
  value: numeric('value', { precision: 18, scale: 4 }).notNull().default('0'),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
}, (t) => [
  primaryKey({ columns: [t.tenantId, t.storageLocationId, t.itemId, t.batch, t.stockType] }),
  index('stock_balances_item').on(t.tenantId, t.itemId),
  index('stock_balances_plant').on(t.tenantId, t.plantId),
  check('stock_balances_not_negative', sql`${t.quantity} >= 0`),
  foreignKey({ name: 'stock_balances_item_fk', columns: [t.tenantId, t.itemId], foreignColumns: [items.tenantId, items.id] }),
  foreignKey({ name: 'stock_balances_location_fk', columns: [t.tenantId, t.storageLocationId], foreignColumns: [storageLocations.tenantId, storageLocations.id] }),
]);
