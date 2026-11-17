import { sql } from 'drizzle-orm';
import { bigint, check, date, foreignKey, index, integer, numeric, pgTable, text, timestamp, unique, uniqueIndex, uuid } from 'drizzle-orm/pg-core';
import { tenants } from './core';
import { documents } from './documents';
import { items } from './masters';
import { companies, plants, storageLocations } from './org';

/**
 * Batches (SAP: batch master with its shelf-life expiration date and status; Dynamics 365: batch numbers with their
 * expiration date and disposition), per company and item. Made by the stock ledger when stock first comes into a
 * batch with an expiry date (a receipt, opening stock), or when stock moves out of a known batch into a new one: that
 * new batch follows the one it came from (`parentId`: its expiry date and status are the parent's; SAP: batch
 * derivation). A retest or an extension changes the expiry date or the status; each is kept in batch_inspections.
 */
export const stockBatches = pgTable('stock_batches', {
  id: uuid('id').primaryKey().defaultRandom(),
  tenantId: uuid('tenant_id').notNull().references(() => tenants.id),
  companyId: uuid('company_id').notNull(),
  itemId: uuid('item_id').notNull(),
  batch: text('batch').notNull(),
  // The batch this one was made from: it follows that batch's expiry date and status
  parentId: uuid('parent_id'),
  // The last day it may be used (null: it does not expire)
  expiryDate: date('expiry_date'),
  // usable / blocked (a retest failed)
  status: text('status').notNull().default('usable'),
  // The expiry date the hold history has said was passed (owner 2026-11-17): what the batch's stock held for jobs, lost
  holdExpiryNoted: date('hold_expiry_noted'),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
}, (t) => [
  unique('stock_batches_tenant_id').on(t.tenantId, t.id),
  uniqueIndex('stock_batches_batch').on(t.tenantId, t.companyId, t.itemId, t.batch),
  index('stock_batches_parent').on(t.tenantId, t.parentId),
  check('stock_batches_status', sql`${t.status} in ('usable', 'blocked')`),
  check('stock_batches_named', sql`${t.batch} <> ''`),
  foreignKey({ name: 'stock_batches_company_fk', columns: [t.tenantId, t.companyId], foreignColumns: [companies.tenantId, companies.id] }),
  foreignKey({ name: 'stock_batches_item_fk', columns: [t.tenantId, t.itemId], foreignColumns: [items.tenantId, items.id] }),
  foreignKey({ name: 'stock_batches_parent_fk', columns: [t.tenantId, t.parentId], foreignColumns: [t.tenantId, t.id] }),
]);

/**
 * A batch's retests and expiry extensions by QC (SAP: recurring inspection and its usage decision; the batch's change
 * documents), as recorded: what was found, the expiry date and status before and after, and the posting that blocked
 * the stock of a batch that failed. Append-only.
 */
export const batchInspections = pgTable('batch_inspections', {
  id: uuid('id').primaryKey().defaultRandom(),
  seq: bigint('seq', { mode: 'number' }).generatedAlwaysAsIdentity(),
  tenantId: uuid('tenant_id').notNull().references(() => tenants.id),
  batchId: uuid('batch_id').notNull(),
  // retest / extension
  kind: text('kind').notNull(),
  // pass / fail (an extension rests on a QC result that passed)
  result: text('result').notNull(),
  inspectedOn: date('inspected_on').notNull(),
  // What the test found (the QC result an extension rests on)
  notes: text('notes'),
  // Why the expiry was extended
  reason: text('reason'),
  expiryBefore: date('expiry_before'),
  expiryAfter: date('expiry_after'),
  statusBefore: text('status_before').notNull(),
  statusAfter: text('status_after').notNull(),
  // The posting that moved the batch's usable stock to blocked stock (a failed retest)
  materialDocId: uuid('material_doc_id'),
  inspectedBy: uuid('inspected_by'),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
}, (t) => [
  index('batch_inspections_batch').on(t.tenantId, t.batchId),
  check('batch_inspections_kind', sql`${t.kind} in ('retest', 'extension')`),
  check('batch_inspections_result', sql`${t.result} in ('pass', 'fail')`),
  foreignKey({ name: 'batch_inspections_batch_fk', columns: [t.tenantId, t.batchId], foreignColumns: [stockBatches.tenantId, stockBatches.id] }),
  foreignKey({ name: 'batch_inspections_doc_fk', columns: [t.tenantId, t.materialDocId], foreignColumns: [documents.tenantId, documents.id] }),
]);

/**
 * Stock counts (SAP: physical inventory documents; Dynamics 365: counting journals; the current app: inventory
 * audits): a plant's lots in scope listed when the count starts, counted (and recounted), reviewed, then one stock
 * adjustment made from the differences. The number, status and flow are in the document registry.
 */
export const stockCounts = pgTable('stock_counts', {
  id: uuid('id').primaryKey(),
  tenantId: uuid('tenant_id').notNull().references(() => tenants.id),
  companyId: uuid('company_id').notNull(),
  plantId: uuid('plant_id').notNull(),
  title: text('title').notNull(),
  // full / partial / cycle / spot
  countType: text('count_type').notNull(),
  countDate: date('count_date').notNull(),
  // The scope: these storage locations (none: every location of the plant) and item types (none: every type)
  locationIds: uuid('location_ids').array().notNull().default(sql`'{}'::uuid[]`),
  itemTypes: text('item_types').array().notNull().default(sql`'{}'::text[]`),
  remarks: text('remarks'),
  createdBy: uuid('created_by'),
  startedAt: timestamp('started_at', { withTimezone: true }),
  startedBy: uuid('started_by'),
  submittedAt: timestamp('submitted_at', { withTimezone: true }),
  submittedBy: uuid('submitted_by'),
  completedAt: timestamp('completed_at', { withTimezone: true }),
  completedBy: uuid('completed_by'),
  reviewRemarks: text('review_remarks'),
  // The adjustment made from its differences (once)
  adjustmentId: uuid('adjustment_id'),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
}, (t) => [
  unique('stock_counts_tenant_id').on(t.tenantId, t.id),
  // The stock count list: the latest count date first
  index('stock_counts_list').on(t.tenantId, t.countDate, t.createdAt),
  foreignKey({ name: 'stock_counts_doc_fk', columns: [t.tenantId, t.id], foreignColumns: [documents.tenantId, documents.id] }),
  foreignKey({ name: 'stock_counts_plant_fk', columns: [t.tenantId, t.plantId], foreignColumns: [plants.tenantId, plants.id] }),
  foreignKey({ name: 'stock_counts_adjustment_fk', columns: [t.tenantId, t.adjustmentId], foreignColumns: [documents.tenantId, documents.id] }),
]);

/**
 * One lot of a count: the book quantity when the count started, the count and the recount, each with the book
 * quantity at the moment it was entered (the adjustment is counted − that, so later movements stay)
 */
export const stockCountLines = pgTable('stock_count_lines', {
  id: uuid('id').primaryKey().defaultRandom(),
  tenantId: uuid('tenant_id').notNull().references(() => tenants.id),
  countId: uuid('count_id').notNull(),
  lineNo: integer('line_no').notNull(),
  itemId: uuid('item_id').notNull(),
  storageLocationId: uuid('storage_location_id').notNull(),
  batch: text('batch').notNull().default(''),
  stockType: text('stock_type').notNull(),
  bookAtStart: numeric('book_at_start', { precision: 18, scale: 3 }).notNull(),
  counted: numeric('counted', { precision: 18, scale: 3 }),
  bookAtCount: numeric('book_at_count', { precision: 18, scale: 3 }),
  countedBy: uuid('counted_by'),
  countedAt: timestamp('counted_at', { withTimezone: true }),
  recounted: numeric('recounted', { precision: 18, scale: 3 }),
  bookAtRecount: numeric('book_at_recount', { precision: 18, scale: 3 }),
  recountedBy: uuid('recounted_by'),
  recountedAt: timestamp('recounted_at', { withTimezone: true }),
  remarks: text('remarks'),
}, (t) => [
  unique('stock_count_lines_tenant_id').on(t.tenantId, t.id),
  uniqueIndex('stock_count_lines_no').on(t.countId, t.lineNo),
  uniqueIndex('stock_count_lines_lot').on(t.countId, t.storageLocationId, t.itemId, t.batch, t.stockType),
  index('stock_count_lines_lot_all').on(t.tenantId, t.storageLocationId, t.itemId, t.batch, t.stockType),
  check('stock_count_lines_not_negative', sql`coalesce(${t.counted}, 0) >= 0 and coalesce(${t.recounted}, 0) >= 0`),
  foreignKey({ name: 'stock_count_lines_count_fk', columns: [t.tenantId, t.countId], foreignColumns: [stockCounts.tenantId, stockCounts.id] }).onDelete('cascade'),
  foreignKey({ name: 'stock_count_lines_item_fk', columns: [t.tenantId, t.itemId], foreignColumns: [items.tenantId, items.id] }),
  foreignKey({ name: 'stock_count_lines_location_fk', columns: [t.tenantId, t.storageLocationId], foreignColumns: [storageLocations.tenantId, storageLocations.id] }),
]);

/**
 * Stock adjustments (SAP: posting of inventory differences, 701 / 702; Dynamics 365: inventory adjustment journal;
 * the current app: stock adjustments): made as a draft, submitted to the approval workflow at its value, posted to the
 * ledger once approved, on its posting date; cancelling a posted one reverses its posting. The number, status and flow
 * are in the document registry.
 */
export const stockAdjustments = pgTable('stock_adjustments', {
  id: uuid('id').primaryKey(),
  tenantId: uuid('tenant_id').notNull().references(() => tenants.id),
  companyId: uuid('company_id').notNull(),
  plantId: uuid('plant_id').notNull(),
  // increase / decrease / write_off / correction / opening / audit (from a count)
  adjustmentType: text('adjustment_type').notNull(),
  reasonCode: text('reason_code').notNull(),
  reasonText: text('reason_text'),
  remarks: text('remarks'),
  // The day the stock changes on (the ledger's posting date)
  postingDate: date('posting_date').notNull(),
  // The stock count it was made from
  countId: uuid('count_id'),
  // Its value when submitted (the approval decided on it) and as the ledger posted it
  submittedValue: numeric('submitted_value', { precision: 18, scale: 2 }),
  postedValue: numeric('posted_value', { precision: 18, scale: 2 }),
  createdBy: uuid('created_by'),
  submittedBy: uuid('submitted_by'),
  submittedAt: timestamp('submitted_at', { withTimezone: true }),
  postedBy: uuid('posted_by'),
  postedAt: timestamp('posted_at', { withTimezone: true }),
  postingDocId: uuid('posting_doc_id'),
  reversalDocId: uuid('reversal_doc_id'),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
}, (t) => [
  unique('stock_adjustments_tenant_id').on(t.tenantId, t.id),
  index('stock_adjustments_count').on(t.tenantId, t.countId),
  // The stock adjustment list: the latest posting date first
  index('stock_adjustments_list').on(t.tenantId, t.postingDate, t.createdAt),
  foreignKey({ name: 'stock_adjustments_doc_fk', columns: [t.tenantId, t.id], foreignColumns: [documents.tenantId, documents.id] }),
  foreignKey({ name: 'stock_adjustments_plant_fk', columns: [t.tenantId, t.plantId], foreignColumns: [plants.tenantId, plants.id] }),
  foreignKey({ name: 'stock_adjustments_count_fk', columns: [t.tenantId, t.countId], foreignColumns: [stockCounts.tenantId, stockCounts.id] }),
  foreignKey({ name: 'stock_adjustments_posting_doc_fk', columns: [t.tenantId, t.postingDocId], foreignColumns: [documents.tenantId, documents.id] }),
  foreignKey({ name: 'stock_adjustments_reversal_doc_fk', columns: [t.tenantId, t.reversalDocId], foreignColumns: [documents.tenantId, documents.id] }),
]);

/**
 * One lot adjusted: a signed quantity in the item's stock unit (+ more, − less), as entered too. Valued when
 * submitted (the lot's stock and rate then, its value, the batch's expiry: frozen with the approval) and as posted
 */
export const stockAdjustmentLines = pgTable('stock_adjustment_lines', {
  id: uuid('id').primaryKey().defaultRandom(),
  tenantId: uuid('tenant_id').notNull().references(() => tenants.id),
  adjustmentId: uuid('adjustment_id').notNull(),
  lineNo: integer('line_no').notNull(),
  itemId: uuid('item_id').notNull(),
  storageLocationId: uuid('storage_location_id').notNull(),
  batch: text('batch').notNull().default(''),
  stockType: text('stock_type').notNull(),
  quantity: numeric('quantity', { precision: 18, scale: 3 }).notNull(),
  entryQuantity: numeric('entry_quantity', { precision: 18, scale: 3 }).notNull(),
  entryUom: text('entry_uom').notNull(),
  // Per stock unit: what stock found in an empty lot is worth (a lot with stock values it at its own rate)
  givenRate: numeric('given_rate', { precision: 18, scale: 6 }),
  remarks: text('remarks'),
  // The count line it corrects
  countLineId: uuid('count_line_id'),
  systemQty: numeric('system_qty', { precision: 18, scale: 3 }).notNull(),
  rate: numeric('rate', { precision: 18, scale: 6 }).notNull(),
  value: numeric('value', { precision: 18, scale: 2 }).notNull(),
  expiryDate: date('expiry_date'),
  postedValue: numeric('posted_value', { precision: 18, scale: 4 }),
  lotBefore: numeric('lot_before', { precision: 18, scale: 3 }),
  lotAfter: numeric('lot_after', { precision: 18, scale: 3 }),
}, (t) => [
  uniqueIndex('stock_adjustment_lines_no').on(t.adjustmentId, t.lineNo),
  uniqueIndex('stock_adjustment_lines_lot').on(t.adjustmentId, t.storageLocationId, t.itemId, t.batch, t.stockType),
  index('stock_adjustment_lines_lot_all').on(t.tenantId, t.storageLocationId, t.itemId, t.batch, t.stockType),
  check('stock_adjustment_lines_not_zero', sql`${t.quantity} <> 0`),
  foreignKey({ name: 'stock_adjustment_lines_adjustment_fk', columns: [t.tenantId, t.adjustmentId], foreignColumns: [stockAdjustments.tenantId, stockAdjustments.id] }).onDelete('cascade'),
  foreignKey({ name: 'stock_adjustment_lines_item_fk', columns: [t.tenantId, t.itemId], foreignColumns: [items.tenantId, items.id] }),
  foreignKey({ name: 'stock_adjustment_lines_location_fk', columns: [t.tenantId, t.storageLocationId], foreignColumns: [storageLocations.tenantId, storageLocations.id] }),
  foreignKey({ name: 'stock_adjustment_lines_count_line_fk', columns: [t.tenantId, t.countLineId], foreignColumns: [stockCountLines.tenantId, stockCountLines.id] }),
]);
