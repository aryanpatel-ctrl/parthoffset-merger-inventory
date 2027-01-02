import { sql } from 'drizzle-orm';
import { boolean, check, date, foreignKey, index, integer, jsonb, numeric, pgTable, text, timestamp, unique, uniqueIndex, uuid } from 'drizzle-orm/pg-core';
import { departments, tenants, users } from './core';
import { documents } from './documents';
import { items } from './masters';
import { companies, plants, storageLocations } from './org';
import { reasons } from './production-masters';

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
  // A Job Material Demand's lines, kept here so stock holds, issues and returns read them as any line. Made by the system
  // from the job's calculation, never raised by a person, and never bought from: MRP buys through a requisition
  systemDemand: boolean('system_demand').notNull().default(false),
  // The job it is for (any registered document: a Job Card once that module exists)
  jobDocId: uuid('job_doc_id'),
  // An advance purchase's purpose (Reasons kind mr_purpose: price increase, safety stock, reorder level …) or a
  // supplementary MR's reason (kind mr_supplementary: wastage, order increase …); the current app's purpose.category
  purposeReasonId: uuid('purpose_reason_id'),
  // Free text: the purpose note of an advance purchase, why a supplementary or re-order MR was raised
  purpose: text('purpose'),
  requiredBy: date('required_by'),
  remarks: text('remarks'),
  requestedBy: uuid('requested_by'),
  // The requesting department (the users module's departments; the current app's department) and how urgent it is
  // (the current app's urgencyLevel: normal / high / critical)
  departmentId: uuid('department_id'),
  urgency: text('urgency').notNull().default('normal'),
  // When it last went for review
  submittedAt: timestamp('submitted_at', { withTimezone: true }),
  // A draft deleted (SAP deletion flag, lead decision 2026-10-31): kept, cancelled with its change document; the current
  // screens no longer see it (the compat layer answers 404 and leaves it out of its lists)
  deletedAt: timestamp('deleted_at', { withTimezone: true }),
  deletedBy: uuid('deleted_by'),
  // Its progress, stored (ERPNext Material Request per_ordered / per_received; report 2026-12-01 item 19), over its
  // approved lines (what each asks, less what re-order MRs ask again): on POs or received, received, issued (%). Kept
  // at the end of every transaction that moves them (progress_queue, filled by triggers; ProgressQueue drains it)
  // Its status word (ERPNext MR set_status: Pending, Partially Ordered, Ordered, Partially Received, Received, Issued)
  // is worked out from its status and these (stock/domain/mr-status-word.ts)
  perOrdered: numeric('per_ordered', { precision: 9, scale: 3 }).notNull().default('0'),
  perReceived: numeric('per_received', { precision: 9, scale: 3 }).notNull().default('0'),
  perIssued: numeric('per_issued', { precision: 9, scale: 3 }).notNull().default('0'),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
}, (t) => [
  unique('material_requisitions_tenant_id').on(t.tenantId, t.id),
  check('material_requisitions_progress', sql`${t.perOrdered} between 0 and 100 and ${t.perReceived} between 0 and 100 and ${t.perIssued} between 0 and 100`),

  index('material_requisitions_job').on(t.tenantId, t.jobDocId),
  // The MR list: newest first
  index('material_requisitions_list').on(t.tenantId, t.createdAt),
  foreignKey({ name: 'material_requisitions_doc_fk', columns: [t.tenantId, t.id], foreignColumns: [documents.tenantId, documents.id] }),
  foreignKey({ name: 'material_requisitions_company_fk', columns: [t.tenantId, t.companyId], foreignColumns: [companies.tenantId, companies.id] }),
  foreignKey({ name: 'material_requisitions_plant_fk', columns: [t.tenantId, t.plantId], foreignColumns: [plants.tenantId, plants.id] }),
  foreignKey({ name: 'material_requisitions_job_fk', columns: [t.tenantId, t.jobDocId], foreignColumns: [documents.tenantId, documents.id] }),
  foreignKey({ name: 'material_requisitions_department_fk', columns: [t.tenantId, t.departmentId], foreignColumns: [departments.tenantId, departments.id] }),
  foreignKey({ name: 'material_requisitions_purpose_fk', columns: [t.tenantId, t.purposeReasonId], foreignColumns: [reasons.tenantId, reasons.id] }),
  check('material_requisitions_urgency', sql`${t.urgency} in ('normal', 'high', 'critical')`),
  // domain/mr-rules MR_TYPES
  check('material_requisitions_type', sql`${t.mrType} in ('job', 'advance', 'supplementary', 'reorder')`),
  index('material_requisitions_department').on(t.tenantId, t.departmentId),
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
  // The item's HSN code when the line was made (point in time: a later change on the item master leaves it)
  hsnCode: text('hsn_code'),
  // pending / approved / held / rejected
  decision: text('decision').notNull().default('pending'),
  approvedQty: numeric('approved_qty', { precision: 18, scale: 3 }),
  decisionReason: text('decision_reason'),
  decidedBy: uuid('decided_by'),
  decidedAt: timestamp('decided_at', { withTimezone: true }),
  // A rejected line the requester accepted (the current app's rejectionAccepted): no longer waiting for them
  rejectionAcceptedBy: uuid('rejection_accepted_by'),
  rejectionAcceptedAt: timestamp('rejection_accepted_at', { withTimezone: true }),
  // { available, toRfq, at, projected, projection }: the figures the decision was made on (they never change
  // afterwards); projection: the item's projected stock without this MR at that moment (stock unit)
  atReview: jsonb('at_review'),
  issuedQty: numeric('issued_qty', { precision: 18, scale: 3 }).notNull().default('0'),
  // What of the issued quantity came from the line's own goods (received for it): an issue takes its own goods first,
  // so its own goods left are received − this, and an issue from free stock never eats them (owner 2026-11-17)
  issuedOwnQty: numeric('issued_own_qty', { precision: 18, scale: 3 }).notNull().default('0'),
  // The reviewer's choice (owner 2026-11-19, the Review line's Stock ▸): how much of it is bought rather than taken from
  // stock. The line holds free stock only up to what it needs less what is still to come of this; none: as much as it needs
  buyQty: numeric('buy_qty', { precision: 18, scale: 3 }),
  // The quantity the reviewer will approve (owner 2026-11-23, the Stock ▸ popup: approve 800 of 1000 asked), chosen before
  // the approval: its from-stock and buy add up to it, and the approval must be for it; none: as asked
  reviewQty: numeric('review_qty', { precision: 18, scale: 3 }),
  // When the line first held stock (first approved): with the hold order "first held keeps it" (owner 2026-11-17) the
  // queue goes by it. Kept through a re-approval and a change of quantity; Move hold sets it earlier, with a reason
  heldSince: timestamp('held_since', { withTimezone: true }),
  // Unreserve (0248; ERPNext: the Work Order's Stock Reservation › Unreserve): the line gave up its hold, with a reason. It
  // then holds only its own goods (bought and received for it), as a stopped job's lines, until Reserve puts it back in the
  // queue behind the lines holding now
  // The day the hold ends when typed on the line (Stock Reservations › Extend, 0369); none: by the setting stock.hold_days
  // from the day it first held (0: never). After it the line holds only its own goods, unless its job is released or running
  holdUntil: date('hold_until'),
  holdReleasedAt: timestamp('hold_released_at', { withTimezone: true }),
  holdReleasedBy: uuid('hold_released_by'),
  holdReleaseReason: text('hold_release_reason'),
  // A re-order MR's line: the original MR line it replaces goods for (that line is never edited; its cover is
  // derived from these lines)
  parentLineId: uuid('parent_line_id'),
  // Another paper of the same Paper Type taken for the line (owner 2026-11-23, Review › Stock ▸ "Other FBB"): this line is
  // that paper, for part of what the original line needs; it follows the original's decision
  alternativeOf: uuid('alternative_of'),
  // Another paper needs its own sign-off before it is issued (0374): who took it, who signed it, when and how it was agreed
  substituteBy: uuid('substitute_by'),
  substituteOkBy: uuid('substitute_ok_by'),
  substituteOkAt: timestamp('substitute_ok_at', { withTimezone: true }),
  substituteNote: text('substitute_note'),
  // Sent to buying (Send for RFQ) by the approver
  sentForRfqAt: timestamp('sent_for_rfq_at', { withTimezone: true }),
}, (t) => [
  check('mr_lines_buy_qty', sql`${t.buyQty} is null or ${t.buyQty} >= 0`),
  check('mr_lines_quantities', sql`${t.quantity} >= 0 and (${t.approvedQty} is null or ${t.approvedQty} >= 0) and (${t.reviewQty} is null or ${t.reviewQty} >= 0)`),
  check('mr_lines_decision', sql`${t.decision} in ('pending', 'approved', 'held', 'rejected')`),
  check('mr_lines_hold_release', sql`(${t.holdReleasedAt} is null) = (${t.holdReleaseReason} is null) and (${t.holdReleaseReason} is null or length(btrim(${t.holdReleaseReason})) >= 3)`),
  unique('mr_lines_tenant_id').on(t.tenantId, t.id),
  uniqueIndex('mr_lines_no').on(t.mrId, t.lineNo),
  uniqueIndex('mr_lines_item_spec').on(t.mrId, t.itemId, t.specification),
  index('mr_lines_item').on(t.tenantId, t.itemId),
  index('mr_lines_parent').on(t.tenantId, t.parentLineId),
  index('mr_lines_alternative').on(t.tenantId, t.alternativeOf),
  index('mr_lines_substitute_by_fk_idx').on(t.tenantId, t.substituteBy),
  index('mr_lines_substitute_ok_by_fk_idx').on(t.tenantId, t.substituteOkBy),
  foreignKey({ name: 'mr_lines_substitute_by_fk', columns: [t.tenantId, t.substituteBy], foreignColumns: [users.tenantId, users.id] }),
  foreignKey({ name: 'mr_lines_substitute_ok_by_fk', columns: [t.tenantId, t.substituteOkBy], foreignColumns: [users.tenantId, users.id] }),
  foreignKey({ name: 'mr_lines_mr_fk', columns: [t.tenantId, t.mrId], foreignColumns: [materialRequisitions.tenantId, materialRequisitions.id] }).onDelete('cascade'),
  foreignKey({ name: 'mr_lines_item_fk', columns: [t.tenantId, t.itemId], foreignColumns: [items.tenantId, items.id] }),
  foreignKey({ name: 'mr_lines_parent_fk', columns: [t.tenantId, t.parentLineId], foreignColumns: [t.tenantId, t.id] }),
  foreignKey({ name: 'mr_lines_alternative_fk', columns: [t.tenantId, t.alternativeOf], foreignColumns: [t.tenantId, t.id] }).onDelete('cascade'),
]);

/**
 * What a purchase made through MRP planning (a PRQ line) was bought for (owner 2026-11-17, decision 3; SAP: pegging):
 * the job lines short when planning proposed it, in planning's order, with how much each was short. Goods received on
 * the PRQ line count as those lines' own, in this order, never more than each still needs
 */
export const mrLinePegs = pgTable('mr_line_pegs', {
  id: uuid('id').primaryKey().defaultRandom(),
  tenantId: uuid('tenant_id').notNull().references(() => tenants.id),
  supplyLineId: uuid('supply_line_id').notNull(),
  demandLineId: uuid('demand_line_id').notNull(),
  seq: integer('seq').notNull(),
  quantity: numeric('quantity', { precision: 18, scale: 3 }).notNull(),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
}, (t) => [
  unique('mr_line_pegs_tenant_id').on(t.tenantId, t.id),
  uniqueIndex('mr_line_pegs_pair').on(t.supplyLineId, t.demandLineId),
  index('mr_line_pegs_demand').on(t.tenantId, t.demandLineId),
  check('mr_line_pegs_quantity', sql`${t.quantity} > 0`),
  foreignKey({ name: 'mr_line_pegs_supply_fk', columns: [t.tenantId, t.supplyLineId], foreignColumns: [mrLines.tenantId, mrLines.id] }).onDelete('cascade'),
  foreignKey({ name: 'mr_line_pegs_demand_fk', columns: [t.tenantId, t.demandLineId], foreignColumns: [mrLines.tenantId, mrLines.id] }).onDelete('cascade'),
]);

/**
 * The lots the reviewer chose for a job line (owner 2026-11-19, the Review line's Stock ▸): where its stock is taken
 * from, in the reviewer's order. Its hold sits on them and its issue takes them first; another job takes them last.
 * Holds stay quantities (ReservationService): a chosen lot guides which lots, never more than the line holds
 */
export const mrLineLots = pgTable('mr_line_lots', {
  id: uuid('id').primaryKey().defaultRandom(),
  tenantId: uuid('tenant_id').notNull().references(() => tenants.id),
  lineId: uuid('line_id').notNull(),
  seq: integer('seq').notNull(),
  storageLocationId: uuid('storage_location_id').notNull(),
  batch: text('batch').notNull().default(''),
  quantity: numeric('quantity', { precision: 18, scale: 3 }).notNull(),
  createdBy: uuid('created_by'),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
}, (t) => [
  unique('mr_line_lots_tenant_id').on(t.tenantId, t.id),
  uniqueIndex('mr_line_lots_lot').on(t.lineId, t.storageLocationId, t.batch),
  index('mr_line_lots_line').on(t.tenantId, t.lineId),
  check('mr_line_lots_quantity', sql`${t.quantity} > 0`),
  foreignKey({ name: 'mr_line_lots_line_fk', columns: [t.tenantId, t.lineId], foreignColumns: [mrLines.tenantId, mrLines.id] }).onDelete('cascade'),
  foreignKey({ name: 'mr_line_lots_location_fk', columns: [t.tenantId, t.storageLocationId], foreignColumns: [storageLocations.tenantId, storageLocations.id] }),
]);
