import { sql } from 'drizzle-orm';
import { bigint, boolean, check, date, foreignKey, index, integer, numeric, pgTable, text, timestamp, unique, uniqueIndex, uuid } from 'drizzle-orm/pg-core';
import { tenants } from './core';
import { documents } from './documents';
import { items, suppliers, units } from './masters';
import { companies, plants, storageLocations } from './org';
import { reasons } from './production-masters';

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
  // usable / blocked (a retest failed) / held (on a Quality Hold) / rejected (its Quality Hold rejected it: returned or scrapped)
  status: text('status').notNull().default('usable'),
  // The expiry date the hold history has said was passed (owner 2026-11-17): what the batch's stock held for jobs, lost
  holdExpiryNoted: date('hold_expiry_noted'),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
}, (t) => [
  unique('stock_batches_tenant_id').on(t.tenantId, t.id),
  uniqueIndex('stock_batches_batch').on(t.tenantId, t.companyId, t.itemId, t.batch),
  index('stock_batches_parent').on(t.tenantId, t.parentId),
  check('stock_batches_status', sql`${t.status} in ('usable', 'blocked', 'held', 'rejected')`),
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
 * Quality Holds of a material lot (plan.txt step 25, owner 2026-12-21: "paper containing an unexpected foreign object is
 * discovered"; SAP: a batch's restricted status and its usage decision; ERPNext: a batch disabled after a Quality
 * Inspection). Document QH-YYYY-####: Draft → On hold (the batch held wherever it is: its free stock moved to blocked,
 * its stock at jobs and job workers kept where it is but never used again) → Released (usable again, what the hold
 * blocked put back) or Rejected (blocked for good: returned to the supplier or scrapped). Cancelled: a draft only.
 */
export const lotQualityHolds = pgTable('lot_quality_holds', {
  id: uuid('id').primaryKey(),
  tenantId: uuid('tenant_id').notNull().references(() => tenants.id),
  companyId: uuid('company_id').notNull(),
  // Where it was found (whose QC holds it)
  plantId: uuid('plant_id').notNull(),
  itemId: uuid('item_id').notNull(),
  // The batch held (its own batch: the batches made from it follow it)
  batchId: uuid('batch_id').notNull(),
  batch: text('batch').notNull(),
  // What was found, and where (a step, a job, the store)
  reason: text('reason').notNull(),
  foundAt: text('found_at'),
  // The quality investigation's notes, and the complaint made to the supplier (its reference and what was said)
  investigation: text('investigation'),
  supplierId: uuid('supplier_id'),
  supplierComplaint: text('supplier_complaint'),
  // The batch's status when the hold was placed
  statusBefore: text('status_before'),
  placedAt: timestamp('placed_at', { withTimezone: true }),
  placedBy: uuid('placed_by'),
  // The posting that moved its free stock to blocked stock, and the one that put it back
  blockDocId: uuid('block_doc_id'),
  releaseDocId: uuid('release_doc_id'),
  // The authorised disposition: release / reject (reject: how it goes, return_supplier / scrap)
  decision: text('decision'),
  disposition: text('disposition'),
  decisionNote: text('decision_note'),
  decidedBy: uuid('decided_by'),
  decidedAt: timestamp('decided_at', { withTimezone: true }),
  cancelledAt: timestamp('cancelled_at', { withTimezone: true }),
  cancelReason: text('cancel_reason'),
  createdBy: uuid('created_by'),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
}, (t) => [
  unique('lot_quality_holds_tenant_id').on(t.tenantId, t.id),
  index('lot_quality_holds_company_id_fk_idx').on(t.tenantId, t.companyId),
  index('lot_quality_holds_plant_id_fk_idx').on(t.tenantId, t.plantId),
  index('lot_quality_holds_item_id_fk_idx').on(t.tenantId, t.itemId),
  index('lot_quality_holds_batch_id_fk_idx').on(t.tenantId, t.batchId),
  index('lot_quality_holds_supplier_id_fk_idx').on(t.tenantId, t.supplierId),
  index('lot_quality_holds_block_doc_id_fk_idx').on(t.tenantId, t.blockDocId),
  index('lot_quality_holds_release_doc_id_fk_idx').on(t.tenantId, t.releaseDocId),
  check('lot_quality_holds_decision', sql`(${t.decision} is null or ${t.decision} in ('release', 'reject')) and (${t.disposition} is null or ${t.disposition} in ('return_supplier', 'scrap'))`),
  check('lot_quality_holds_text', sql`length(${t.reason}) <= 1000 and (${t.foundAt} is null or length(${t.foundAt}) <= 200) and (${t.investigation} is null or length(${t.investigation}) <= 4000) and (${t.supplierComplaint} is null or length(${t.supplierComplaint}) <= 2000) and (${t.decisionNote} is null or length(${t.decisionNote}) <= 1000)`),
  foreignKey({ name: 'lot_quality_holds_doc_fk', columns: [t.tenantId, t.id], foreignColumns: [documents.tenantId, documents.id] }),
  foreignKey({ name: 'lot_quality_holds_company_fk', columns: [t.tenantId, t.companyId], foreignColumns: [companies.tenantId, companies.id] }),
  foreignKey({ name: 'lot_quality_holds_plant_fk', columns: [t.tenantId, t.plantId], foreignColumns: [plants.tenantId, plants.id] }),
  foreignKey({ name: 'lot_quality_holds_item_fk', columns: [t.tenantId, t.itemId], foreignColumns: [items.tenantId, items.id] }),
  foreignKey({ name: 'lot_quality_holds_batch_fk', columns: [t.tenantId, t.batchId], foreignColumns: [stockBatches.tenantId, stockBatches.id] }),
  foreignKey({ name: 'lot_quality_holds_supplier_fk', columns: [t.tenantId, t.supplierId], foreignColumns: [suppliers.tenantId, suppliers.id] }),
  foreignKey({ name: 'lot_quality_holds_block_doc_fk', columns: [t.tenantId, t.blockDocId], foreignColumns: [documents.tenantId, documents.id] }),
  foreignKey({ name: 'lot_quality_holds_release_doc_fk', columns: [t.tenantId, t.releaseDocId], foreignColumns: [documents.tenantId, documents.id] }),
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
  check('stock_count_lines_stock_type', sql`${t.stockType} in ('unrestricted', 'quality', 'blocked')`),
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
  // ERPNext's purpose (0232): opening_stock / stock_reconciliation (a count's, or one by hand). Manual increases and
  // decreases became Stock Entries (Material Receipt / Material Issue)
  purpose: text('purpose').notNull().default('stock_reconciliation'),
  // The Reasons master's (kind stock_adjustment)
  reasonId: uuid('reason_id').notNull(),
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
  check('stock_adjustments_purpose', sql`${t.purpose} in ('opening_stock', 'stock_reconciliation')`),
  foreignKey({ name: 'stock_adjustments_doc_fk', columns: [t.tenantId, t.id], foreignColumns: [documents.tenantId, documents.id] }),
  foreignKey({ name: 'stock_adjustments_plant_fk', columns: [t.tenantId, t.plantId], foreignColumns: [plants.tenantId, plants.id] }),
  foreignKey({ name: 'stock_adjustments_count_fk', columns: [t.tenantId, t.countId], foreignColumns: [stockCounts.tenantId, stockCounts.id] }),
  foreignKey({ name: 'stock_adjustments_posting_doc_fk', columns: [t.tenantId, t.postingDocId], foreignColumns: [documents.tenantId, documents.id] }),
  foreignKey({ name: 'stock_adjustments_reversal_doc_fk', columns: [t.tenantId, t.reversalDocId], foreignColumns: [documents.tenantId, documents.id] }),
  foreignKey({ name: 'stock_adjustments_reason_fk', columns: [t.tenantId, t.reasonId], foreignColumns: [reasons.tenantId, reasons.id] }),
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
  // The quantity difference (ERPNext: quantity_difference), signed, in the stock unit: fixed for a count's line and a line
  // given as a difference; for a line with its qty (the target) worked out again at submit and at posting
  quantity: numeric('quantity', { precision: 18, scale: 3 }).notNull(),
  entryQuantity: numeric('entry_quantity', { precision: 18, scale: 3 }).notNull(),
  entryUom: text('entry_uom').notNull(),
  // ERPNext's qty: what the lot holds after, in the stock unit (null: the line is a fixed difference)
  qty: numeric('qty', { precision: 18, scale: 3 }),
  // ERPNext's valuation_rate: the lot's rate per stock unit after (null: it keeps its own); same qty with a new rate
  // changes the value only
  valuationRate: numeric('valuation_rate', { precision: 18, scale: 6 }),
  // ERPNext's amount_difference: the value it changes by, worked out at submit
  amountDifference: numeric('amount_difference', { precision: 18, scale: 2 }),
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
  check('stock_adjustment_lines_not_zero', sql`${t.quantity} <> 0 or ${t.valuationRate} is not null or ${t.qty} is not null`),
  check('stock_adjustment_lines_targets', sql`coalesce(${t.qty}, 0) >= 0 and coalesce(${t.valuationRate}, 0) >= 0`),
  check('stock_adjustment_lines_stock_type', sql`${t.stockType} in ('unrestricted', 'quality', 'blocked')`),
  foreignKey({ name: 'stock_adjustment_lines_adjustment_fk', columns: [t.tenantId, t.adjustmentId], foreignColumns: [stockAdjustments.tenantId, stockAdjustments.id] }).onDelete('cascade'),
  foreignKey({ name: 'stock_adjustment_lines_item_fk', columns: [t.tenantId, t.itemId], foreignColumns: [items.tenantId, items.id] }),
  foreignKey({ name: 'stock_adjustment_lines_location_fk', columns: [t.tenantId, t.storageLocationId], foreignColumns: [storageLocations.tenantId, storageLocations.id] }),
  foreignKey({ name: 'stock_adjustment_lines_count_line_fk', columns: [t.tenantId, t.countLineId], foreignColumns: [stockCountLines.tenantId, stockCountLines.id] }),
]);

/** ERPNext's Stock Entry purposes (Stock Entry Type › Purpose) */
export const STOCK_ENTRY_PURPOSES = ['material_issue', 'material_receipt', 'material_transfer', 'material_transfer_for_manufacture', 'material_consumption_for_manufacture', 'manufacture', 'repack', 'send_to_subcontractor'] as const;

/**
 * Stock Entry Types (ERPNext: Stock Entry Type; 0230): a name and a purpose from ERPNext's list. One standard type per
 * purpose (ERPNext's name), which keeps its name and purpose; more may be added for a purpose (e.g. "Reel to Sheets" for
 * Repack). Only go inactive
 */
export const stockEntryTypes = pgTable('stock_entry_types', {
  id: uuid('id').primaryKey().defaultRandom(),
  tenantId: uuid('tenant_id').notNull().references(() => tenants.id),
  name: text('name').notNull(),
  purpose: text('purpose').notNull(),
  isStandard: boolean('is_standard').notNull().default(false),
  status: integer('status').notNull().default(1),
  createdBy: uuid('created_by'),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedBy: uuid('updated_by'),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
}, (t) => [
  unique('stock_entry_types_tenant_id').on(t.tenantId, t.id),
  uniqueIndex('stock_entry_types_name_key').on(t.tenantId, sql`lower(${t.name})`),
  uniqueIndex('stock_entry_types_standard').on(t.tenantId, t.purpose).where(sql`${t.isStandard}`),
  check('stock_entry_types_name', sql`${t.name} = btrim(${t.name}) and length(${t.name}) between 1 and 140`),
  check('stock_entry_types_purpose', sql`${t.purpose} in ('material_issue', 'material_receipt', 'material_transfer', 'material_transfer_for_manufacture', 'material_consumption_for_manufacture', 'manufacture', 'repack', 'send_to_subcontractor')`),
  check('stock_entry_types_status', sql`${t.status} in (0, 1)`),
]);

/**
 * Stock Entries (ERPNext: Stock Entry; 0231) made on their own: Material Receipt, Material Issue and Repack (the other
 * purposes are posted by their own documents: a stock transfer, a job work challan, a production receipt). Made as a
 * draft, submitted to the approval workflow at its value, posted to the ledger once approved (each row with its source
 * line), cancelled by reversing its posting. The number, status and flow are in the document registry.
 */
export const stockEntries = pgTable('stock_entries', {
  id: uuid('id').primaryKey(),
  tenantId: uuid('tenant_id').notNull().references(() => tenants.id),
  companyId: uuid('company_id').notNull(),
  plantId: uuid('plant_id').notNull(),
  stockEntryTypeId: uuid('stock_entry_type_id').notNull(),
  // The type's purpose when made (a type's purpose never changes)
  purpose: text('purpose').notNull(),
  postingDate: date('posting_date').notNull(),
  // ERPNext: Default Source Warehouse, Default Target Warehouse (a row's own wins)
  fromStorageLocationId: uuid('from_storage_location_id'),
  toStorageLocationId: uuid('to_storage_location_id'),
  // Why (the Reasons master, kind stock_adjustment): asked for a Material Receipt or Issue, as the stock adjustment did
  reasonId: uuid('reason_id'),
  reasonText: text('reason_text'),
  remarks: text('remarks'),
  // ERPNext: Total Outgoing Value, Total Incoming Value, Total Value Difference (when submitted; as posted once posted)
  totalOutgoingValue: numeric('total_outgoing_value', { precision: 18, scale: 2 }),
  totalIncomingValue: numeric('total_incoming_value', { precision: 18, scale: 2 }),
  valueDifference: numeric('value_difference', { precision: 18, scale: 2 }),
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
  unique('stock_entries_tenant_id').on(t.tenantId, t.id),
  index('stock_entries_list').on(t.tenantId, t.postingDate, t.createdAt),
  check('stock_entries_purpose', sql`${t.purpose} in ('material_issue', 'material_receipt', 'repack')`),
  foreignKey({ name: 'stock_entries_doc_fk', columns: [t.tenantId, t.id], foreignColumns: [documents.tenantId, documents.id] }),
  foreignKey({ name: 'stock_entries_company_fk', columns: [t.tenantId, t.companyId], foreignColumns: [companies.tenantId, companies.id] }),
  index('stock_entries_company_id_fk_idx').on(t.tenantId, t.companyId),
  foreignKey({ name: 'stock_entries_plant_fk', columns: [t.tenantId, t.plantId], foreignColumns: [plants.tenantId, plants.id] }),
  index('stock_entries_plant_id_fk_idx').on(t.tenantId, t.plantId),
  foreignKey({ name: 'stock_entries_type_fk', columns: [t.tenantId, t.stockEntryTypeId], foreignColumns: [stockEntryTypes.tenantId, stockEntryTypes.id] }),
  index('stock_entries_stock_entry_type_id_fk_idx').on(t.tenantId, t.stockEntryTypeId),
  foreignKey({ name: 'stock_entries_from_location_fk', columns: [t.tenantId, t.fromStorageLocationId], foreignColumns: [storageLocations.tenantId, storageLocations.id] }),
  index('stock_entries_from_storage_location_id_fk_idx').on(t.tenantId, t.fromStorageLocationId),
  foreignKey({ name: 'stock_entries_to_location_fk', columns: [t.tenantId, t.toStorageLocationId], foreignColumns: [storageLocations.tenantId, storageLocations.id] }),
  index('stock_entries_to_storage_location_id_fk_idx').on(t.tenantId, t.toStorageLocationId),
  foreignKey({ name: 'stock_entries_reason_fk', columns: [t.tenantId, t.reasonId], foreignColumns: [reasons.tenantId, reasons.id] }),
  index('stock_entries_reason_id_fk_idx').on(t.tenantId, t.reasonId),
  foreignKey({ name: 'stock_entries_posting_doc_fk', columns: [t.tenantId, t.postingDocId], foreignColumns: [documents.tenantId, documents.id] }),
  index('stock_entries_posting_doc_id_fk_idx').on(t.tenantId, t.postingDocId),
  foreignKey({ name: 'stock_entries_reversal_doc_fk', columns: [t.tenantId, t.reversalDocId], foreignColumns: [documents.tenantId, documents.id] }),
  index('stock_entries_reversal_doc_id_fk_idx').on(t.tenantId, t.reversalDocId),
]);

/**
 * A Stock Entry's row (ERPNext: Stock Entry Detail): an item out of a source place (s_warehouse) or into a target place
 * (t_warehouse). A Repack's source rows are consumed; its target rows are made: a finished item (is_finished_item)
 * takes the value the source rows took out (ERPNext: set_basic_rate), less the other target rows' (valued at their
 * rate) and the finished rows rated by hand (set_basic_rate_manually)
 */
export const stockEntryDetails = pgTable('stock_entry_details', {
  id: uuid('id').primaryKey().defaultRandom(),
  tenantId: uuid('tenant_id').notNull().references(() => tenants.id),
  entryId: uuid('entry_id').notNull(),
  lineNo: integer('line_no').notNull(),
  itemId: uuid('item_id').notNull(),
  sourceStorageLocationId: uuid('source_storage_location_id'),
  targetStorageLocationId: uuid('target_storage_location_id'),
  batch: text('batch').notNull().default(''),
  stockType: text('stock_type').notNull().default('unrestricted'),
  // As entered (ERPNext: qty in uom) and in the stock unit (transfer_qty)
  qty: numeric('qty', { precision: 18, scale: 3 }).notNull(),
  uom: text('uom').notNull(),
  transferQty: numeric('transfer_qty', { precision: 18, scale: 3 }).notNull(),
  // ERPNext: basic_rate per uom as given (a Material Receipt's, a target row's); none: the lot's own rate
  basicRate: numeric('basic_rate', { precision: 18, scale: 6 }),
  setBasicRateManually: boolean('set_basic_rate_manually').notNull().default(false),
  isFinishedItem: boolean('is_finished_item').notNull().default(false),
  // A receipt's batch expiry date
  expiryDate: date('expiry_date'),
  remarks: text('remarks'),
  // As the ledger valued it (estimated when submitted, as posted once posted): amount and its rate per stock unit
  amount: numeric('amount', { precision: 18, scale: 4 }),
  valuationRate: numeric('valuation_rate', { precision: 18, scale: 6 }),
}, (t) => [
  unique('stock_entry_details_tenant_id').on(t.tenantId, t.id),
  uniqueIndex('stock_entry_details_line_no').on(t.entryId, t.lineNo),
  check('stock_entry_details_line_no_positive', sql`${t.lineNo} > 0`),
  check('stock_entry_details_place', sql`${t.sourceStorageLocationId} is not null or ${t.targetStorageLocationId} is not null`),
  check('stock_entry_details_qty', sql`${t.qty} > 0 and ${t.transferQty} > 0`),
  check('stock_entry_details_rate', sql`coalesce(${t.basicRate}, 0) >= 0`),
  check('stock_entry_details_stock_type', sql`${t.stockType} in ('unrestricted', 'quality', 'blocked')`),
  foreignKey({ name: 'stock_entry_details_entry_fk', columns: [t.tenantId, t.entryId], foreignColumns: [stockEntries.tenantId, stockEntries.id] }).onDelete('cascade'),
  index('stock_entry_details_entry_id_fk_idx').on(t.tenantId, t.entryId),
  foreignKey({ name: 'stock_entry_details_item_fk', columns: [t.tenantId, t.itemId], foreignColumns: [items.tenantId, items.id] }),
  index('stock_entry_details_item_id_fk_idx').on(t.tenantId, t.itemId),
  foreignKey({ name: 'stock_entry_details_source_fk', columns: [t.tenantId, t.sourceStorageLocationId], foreignColumns: [storageLocations.tenantId, storageLocations.id] }),
  index('stock_entry_details_source_storage_location_id_fk_idx').on(t.tenantId, t.sourceStorageLocationId),
  foreignKey({ name: 'stock_entry_details_target_fk', columns: [t.tenantId, t.targetStorageLocationId], foreignColumns: [storageLocations.tenantId, storageLocations.id] }),
  index('stock_entry_details_target_storage_location_id_fk_idx').on(t.tenantId, t.targetStorageLocationId),
  foreignKey({ name: 'stock_entry_details_uom_fk', columns: [t.tenantId, t.uom], foreignColumns: [units.tenantId, units.code] }),
  index('stock_entry_details_uom_fk_idx').on(t.tenantId, t.uom),
]);
