import { date, foreignKey, index, integer, jsonb, numeric, pgTable, text, timestamp, unique, uniqueIndex, uuid } from 'drizzle-orm/pg-core';
import { tenants } from './core';
import { documents } from './documents';
import { items } from './masters';
import { companies, plants } from './org';

/**
 * Material requisitions (SAP: purchase requisitions / reservations; Dynamics 365: purchase requisitions). The MR's
 * number, status and flow are in the document registry; this is its own content.
 *   type job          for a job (Job Card): reserves usable stock oldest-first, buys only what is short
 *   type advance      bought ahead (bulk, low stock): buys its full quantity, reserves nothing
 *   type supplementary extra for a job (wastage, order increase): outside the job's own limit
 *   type reorder      replaces goods a supplier settled by debit note
 */
export const materialRequisitions = pgTable('material_requisitions', {
  id: uuid('id').primaryKey(),
  tenantId: uuid('tenant_id').notNull().references(() => tenants.id),
  companyId: uuid('company_id').notNull(),
  plantId: uuid('plant_id').notNull(),
  mrType: text('mr_type').notNull(),
  // The job it is for (any registered document: a Job Card once that module exists)
  jobDocId: uuid('job_doc_id'),
  purpose: text('purpose'),
  requiredBy: date('required_by'),
  remarks: text('remarks'),
  requestedBy: uuid('requested_by'),
  // When it last went for review: its reservation queue position (oldest first)
  submittedAt: timestamp('submitted_at', { withTimezone: true }),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
}, (t) => [
  unique('material_requisitions_tenant_id').on(t.tenantId, t.id),
  index('material_requisitions_job').on(t.tenantId, t.jobDocId),
  foreignKey({ name: 'material_requisitions_doc_fk', columns: [t.tenantId, t.id], foreignColumns: [documents.tenantId, documents.id] }),
  foreignKey({ name: 'material_requisitions_company_fk', columns: [t.tenantId, t.companyId], foreignColumns: [companies.tenantId, companies.id] }),
  foreignKey({ name: 'material_requisitions_plant_fk', columns: [t.tenantId, t.plantId], foreignColumns: [plants.tenantId, plants.id] }),
  foreignKey({ name: 'material_requisitions_job_fk', columns: [t.tenantId, t.jobDocId], foreignColumns: [documents.tenantId, documents.id] }),
]);

/**
 * One item asked on an MR. Quantities in the item's stock unit. The line's review decision (SAP: item-level release)
 * and the figures frozen at that decision; issued / re-ordered are kept by the documents that move them.
 */
export const mrLines = pgTable('mr_lines', {
  id: uuid('id').primaryKey().defaultRandom(),
  tenantId: uuid('tenant_id').notNull().references(() => tenants.id),
  mrId: uuid('mr_id').notNull(),
  lineNo: integer('line_no').notNull(),
  itemId: uuid('item_id').notNull(),
  // What makes two lines of the same item different (a size, a shade): the same item + specification twice is refused
  specification: text('specification').notNull().default(''),
  quantity: numeric('quantity', { precision: 18, scale: 3 }).notNull(),
  entryQuantity: numeric('entry_quantity', { precision: 18, scale: 3 }).notNull(),
  entryUom: text('entry_uom').notNull(),
  // pending / approved / held / rejected
  decision: text('decision').notNull().default('pending'),
  approvedQty: numeric('approved_qty', { precision: 18, scale: 3 }),
  decisionReason: text('decision_reason'),
  decidedBy: uuid('decided_by'),
  decidedAt: timestamp('decided_at', { withTimezone: true }),
  // { available, toRfq, at }: the figures the decision was made on (they never change afterwards)
  atReview: jsonb('at_review'),
  issuedQty: numeric('issued_qty', { precision: 18, scale: 3 }).notNull().default('0'),
  reorderedQty: numeric('reordered_qty', { precision: 18, scale: 3 }).notNull().default('0'),
  // Sent to buying (Send for RFQ) by the approver
  sentForRfqAt: timestamp('sent_for_rfq_at', { withTimezone: true }),
}, (t) => [
  unique('mr_lines_tenant_id').on(t.tenantId, t.id),
  uniqueIndex('mr_lines_no').on(t.mrId, t.lineNo),
  uniqueIndex('mr_lines_item_spec').on(t.mrId, t.itemId, t.specification),
  index('mr_lines_item').on(t.tenantId, t.itemId),
  foreignKey({ name: 'mr_lines_mr_fk', columns: [t.tenantId, t.mrId], foreignColumns: [materialRequisitions.tenantId, materialRequisitions.id] }).onDelete('cascade'),
  foreignKey({ name: 'mr_lines_item_fk', columns: [t.tenantId, t.itemId], foreignColumns: [items.tenantId, items.id] }),
]);

