import { sql } from 'drizzle-orm';
import { boolean, check, date, foreignKey, index, integer, jsonb, numeric, pgTable, primaryKey, text, timestamp, unique, uniqueIndex, uuid } from 'drizzle-orm/pg-core';
import { departments, tenants } from './core';
import { documents } from './documents';
import { items, suppliers } from './masters';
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
  // An advance purchase's reason (the current app's purpose.category): price_increase / bulk_discount / safety_stock /
  // long_lead_time / reorder_level (made from the low-stock list) / other (said in purpose)
  purposeCategory: text('purpose_category'),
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
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
}, (t) => [
  unique('material_requisitions_tenant_id').on(t.tenantId, t.id),
  index('material_requisitions_job').on(t.tenantId, t.jobDocId),
  // The MR list: newest first
  index('material_requisitions_list').on(t.tenantId, t.createdAt),
  foreignKey({ name: 'material_requisitions_doc_fk', columns: [t.tenantId, t.id], foreignColumns: [documents.tenantId, documents.id] }),
  foreignKey({ name: 'material_requisitions_company_fk', columns: [t.tenantId, t.companyId], foreignColumns: [companies.tenantId, companies.id] }),
  foreignKey({ name: 'material_requisitions_plant_fk', columns: [t.tenantId, t.plantId], foreignColumns: [plants.tenantId, plants.id] }),
  foreignKey({ name: 'material_requisitions_job_fk', columns: [t.tenantId, t.jobDocId], foreignColumns: [documents.tenantId, documents.id] }),
  foreignKey({ name: 'material_requisitions_department_fk', columns: [t.tenantId, t.departmentId], foreignColumns: [departments.tenantId, departments.id] }),
  check('material_requisitions_urgency', sql`${t.urgency} in ('normal', 'high', 'critical')`),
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
  // No longer read or written: what a re-order covers is derived from the re-order MR lines (parentLineId)
  reorderedQty: numeric('reordered_qty', { precision: 18, scale: 3 }).notNull().default('0'),
  // A re-order MR's line: the original MR line it replaces goods for (that line is never edited; its cover is
  // derived from these lines)
  parentLineId: uuid('parent_line_id'),
  // Sent to buying (Send for RFQ) by the approver
  sentForRfqAt: timestamp('sent_for_rfq_at', { withTimezone: true }),
}, (t) => [
  unique('mr_lines_tenant_id').on(t.tenantId, t.id),
  uniqueIndex('mr_lines_no').on(t.mrId, t.lineNo),
  uniqueIndex('mr_lines_item_spec').on(t.mrId, t.itemId, t.specification),
  index('mr_lines_item').on(t.tenantId, t.itemId),
  index('mr_lines_parent').on(t.tenantId, t.parentLineId),
  foreignKey({ name: 'mr_lines_mr_fk', columns: [t.tenantId, t.mrId], foreignColumns: [materialRequisitions.tenantId, materialRequisitions.id] }).onDelete('cascade'),
  foreignKey({ name: 'mr_lines_item_fk', columns: [t.tenantId, t.itemId], foreignColumns: [items.tenantId, items.id] }),
  foreignKey({ name: 'mr_lines_parent_fk', columns: [t.tenantId, t.parentLineId], foreignColumns: [t.tenantId, t.id] }),
]);


/**
 * Requests for quotation (SAP: RFQ; Dynamics 365: request for quotation). Lines come from MR lines the approver sent
 * for RFQ, never more than they still need; one set of payment terms for every supplier (a fair comparison).
 */
export const rfqs = pgTable('rfqs', {
  id: uuid('id').primaryKey(),
  tenantId: uuid('tenant_id').notNull().references(() => tenants.id),
  companyId: uuid('company_id').notNull(),
  plantId: uuid('plant_id').notNull(),
  // One of the payment-term codes (net_30 …); required before sending, shown to suppliers read-only
  paymentTerms: text('payment_terms'),
  deliveryTerms: text('delivery_terms'),
  quoteDeadline: date('quote_deadline'),
  // Days a quote must stay valid
  validityDays: integer('validity_days'),
  remarks: text('remarks'),
  sentAt: timestamp('sent_at', { withTimezone: true }),
  sentBy: uuid('sent_by'),
  // A draft deleted (SAP deletion flag, S5c as the MR's and the PO's): kept, cancelled "Deleted while a draft"
  deletedAt: timestamp('deleted_at', { withTimezone: true }),
  deletedBy: uuid('deleted_by'),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
}, (t) => [
  unique('rfqs_tenant_id').on(t.tenantId, t.id),
  // The RFQ list: newest first
  index('rfqs_list').on(t.tenantId, t.createdAt),
  foreignKey({ name: 'rfqs_doc_fk', columns: [t.tenantId, t.id], foreignColumns: [documents.tenantId, documents.id] }),
  foreignKey({ name: 'rfqs_plant_fk', columns: [t.tenantId, t.plantId], foreignColumns: [plants.tenantId, plants.id] }),
]);

export const rfqLines = pgTable('rfq_lines', {
  id: uuid('id').primaryKey().defaultRandom(),
  tenantId: uuid('tenant_id').notNull().references(() => tenants.id),
  rfqId: uuid('rfq_id').notNull(),
  lineNo: integer('line_no').notNull(),
  mrLineId: uuid('mr_line_id').notNull(),
  itemId: uuid('item_id').notNull(),
  specification: text('specification').notNull().default(''),
  // In the item's stock unit
  quantity: numeric('quantity', { precision: 18, scale: 3 }).notNull(),
  // The unit the suppliers quote in (the stock unit, or one the item converts: Ream, Kg); every quote uses it
  // (SAP: the RFQ item's order unit), so quotes compare like for like
  askedUom: text('asked_uom').notNull(),
}, (t) => [
  unique('rfq_lines_tenant_id').on(t.tenantId, t.id),
  uniqueIndex('rfq_lines_no').on(t.rfqId, t.lineNo),
  uniqueIndex('rfq_lines_mr_line').on(t.rfqId, t.mrLineId),
  index('rfq_lines_mr').on(t.tenantId, t.mrLineId),
  foreignKey({ name: 'rfq_lines_rfq_fk', columns: [t.tenantId, t.rfqId], foreignColumns: [rfqs.tenantId, rfqs.id] }).onDelete('cascade'),
  foreignKey({ name: 'rfq_lines_mr_line_fk', columns: [t.tenantId, t.mrLineId], foreignColumns: [mrLines.tenantId, mrLines.id] }),
  foreignKey({ name: 'rfq_lines_item_fk', columns: [t.tenantId, t.itemId], foreignColumns: [items.tenantId, items.id] }),
]);

/** Suppliers asked: invited, or withdrawn (with the reason; may be added back); their answer */
export const rfqSuppliers = pgTable('rfq_suppliers', {
  tenantId: uuid('tenant_id').notNull().references(() => tenants.id),
  rfqId: uuid('rfq_id').notNull(),
  supplierId: uuid('supplier_id').notNull(),
  // invited / withdrawn
  status: text('status').notNull().default('invited'),
  // pending / quoted / declined
  response: text('response').notNull().default('pending'),
  declineReason: text('decline_reason'),
  withdrawnReason: text('withdrawn_reason'),
  invitedAt: timestamp('invited_at', { withTimezone: true }).notNull().defaultNow(),
}, (t) => [
  primaryKey({ columns: [t.rfqId, t.supplierId] }),
  foreignKey({ name: 'rfq_suppliers_rfq_fk', columns: [t.tenantId, t.rfqId], foreignColumns: [rfqs.tenantId, rfqs.id] }).onDelete('cascade'),
  foreignKey({ name: 'rfq_suppliers_supplier_fk', columns: [t.tenantId, t.supplierId], foreignColumns: [suppliers.tenantId, suppliers.id] }),
]);

/**
 * The quote link each invited supplier gets when the RFQ is sent (or when it is added later): its own page to see the
 * RFQ and quote or decline online. Only the SHA-256 of the token is kept: the token exists only in the link that went
 * out. One live link per supplier and RFQ; withdrawn with the supplier, replaced when the buyer sends it again, and
 * withdrawn for good when the RFQ is cancelled or closed. It works until the RFQ's quote deadline plus the company's
 * grace days (read-only after the deadline), and only while the RFQ waits for quotes. No device lock: a supplier's
 * staff may share it.
 */
export const rfqSupplierLinks = pgTable('rfq_supplier_links', {
  id: uuid('id').primaryKey().defaultRandom(),
  tenantId: uuid('tenant_id').notNull().references(() => tenants.id),
  rfqId: uuid('rfq_id').notNull(),
  supplierId: uuid('supplier_id').notNull(),
  // Where it was sent (the supplier's email then; null: the buyer shares the link)
  email: text('email'),
  tokenHash: text('token_hash').notNull(),
  expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
  // The first time the page was opened through it
  openedAt: timestamp('opened_at', { withTimezone: true }),
  // withdrawn (the supplier) / replaced (sent again) / cancelled / closed (the RFQ)
  revokedAt: timestamp('revoked_at', { withTimezone: true }),
  revokedReason: text('revoked_reason'),
  replacedById: uuid('replaced_by_id'),
  sentBy: uuid('sent_by'),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
}, (t) => [
  unique('rfq_supplier_links_tenant_id').on(t.tenantId, t.id),
  uniqueIndex('rfq_supplier_links_hash').on(t.tenantId, t.tokenHash),
  uniqueIndex('rfq_supplier_links_one_live').on(t.rfqId, t.supplierId).where(sql`${t.revokedAt} is null`),
  check('rfq_supplier_links_revoked_reason', sql`${t.revokedReason} is null or ${t.revokedReason} in ('withdrawn', 'replaced', 'cancelled', 'closed')`),
  foreignKey({ name: 'rfq_supplier_links_rfq_fk', columns: [t.tenantId, t.rfqId], foreignColumns: [rfqs.tenantId, rfqs.id] }).onDelete('cascade'),
  foreignKey({ name: 'rfq_supplier_links_supplier_fk', columns: [t.tenantId, t.supplierId], foreignColumns: [suppliers.tenantId, suppliers.id] }),
  foreignKey({ name: 'rfq_supplier_links_replaced_by_fk', columns: [t.tenantId, t.replacedById], foreignColumns: [t.tenantId, t.id] }),
]);

/**
 * A supplier's quote for an RFQ, as received: its lines, the RFQ's terms copied in, and the money worked out by the
 * GST engine when it was recorded (point-in-time), with its landed value then (charges shared in, GST that can't be
 * claimed back in). A revision supersedes the earlier quote, which is kept. The supplier's quote on the RFQ is one
 * document (QT-{YYYY}-{####}, its number and status in the registry), and every revision keeps that number: a quote
 * removed is done, and the supplier's next quote is a new document with a new number.
 */
export const quotes = pgTable('quotes', {
  id: uuid('id').primaryKey().defaultRandom(),
  tenantId: uuid('tenant_id').notNull().references(() => tenants.id),
  // The quote document (QT) this revision belongs to
  docId: uuid('doc_id').notNull(),
  rfqId: uuid('rfq_id').notNull(),
  supplierId: uuid('supplier_id').notNull(),
  revision: integer('revision').notNull().default(1),
  // current / superseded / removed
  status: text('status').notNull().default('current'),
  validUntil: date('valid_until').notNull(),
  paymentTerms: text('payment_terms').notNull(),
  isInterState: boolean('is_inter_state').notNull(),
  discountPercent: numeric('discount_percent', { precision: 5, scale: 2 }).notNull().default('0'),
  freightCharges: numeric('freight_charges', { precision: 18, scale: 2 }).notNull().default('0'),
  packingCharges: numeric('packing_charges', { precision: 18, scale: 2 }).notNull().default('0'),
  otherCharges: numeric('other_charges', { precision: 18, scale: 2 }).notNull().default('0'),
  taxableAmount: numeric('taxable_amount', { precision: 18, scale: 2 }).notNull(),
  cgstAmount: numeric('cgst_amount', { precision: 18, scale: 2 }).notNull(),
  sgstAmount: numeric('sgst_amount', { precision: 18, scale: 2 }).notNull(),
  igstAmount: numeric('igst_amount', { precision: 18, scale: 2 }).notNull(),
  totalAmount: numeric('total_amount', { precision: 18, scale: 2 }).notNull(),
  // Whether its GST was claimed back when it was recorded (setting stock.gst_input_credit and the supplier's
  // registration), and so kept out of its landed value
  gstCreditable: boolean('gst_creditable').notNull(),
  // Taxable value + charges + GST that can't be claimed back: what the goods cost delivered
  landedAmount: numeric('landed_amount', { precision: 18, scale: 2 }).notNull(),
  // buyer (recorded by the purchase team) / supplier_link (sent by the supplier on its quote page)
  source: text('source').notNull().default('buyer'),
  // The link it came through, and who at the supplier sent it (as they typed it)
  linkId: uuid('link_id'),
  contactName: text('contact_name'),
  removedReason: text('removed_reason'),
  createdBy: uuid('created_by'),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
}, (t) => [
  unique('quotes_tenant_id').on(t.tenantId, t.id),
  uniqueIndex('quotes_one_current').on(t.rfqId, t.supplierId).where(sql`${t.status} = 'current'`),
  uniqueIndex('quotes_revision').on(t.docId, t.revision),
  check('quotes_source', sql`${t.source} in ('buyer', 'supplier_link')`),
  foreignKey({ name: 'quotes_doc_fk', columns: [t.tenantId, t.docId], foreignColumns: [documents.tenantId, documents.id] }),
  foreignKey({ name: 'quotes_rfq_fk', columns: [t.tenantId, t.rfqId], foreignColumns: [rfqs.tenantId, rfqs.id] }).onDelete('cascade'),
  foreignKey({ name: 'quotes_supplier_fk', columns: [t.tenantId, t.supplierId], foreignColumns: [suppliers.tenantId, suppliers.id] }),
  foreignKey({ name: 'quotes_link_fk', columns: [t.tenantId, t.linkId], foreignColumns: [rfqSupplierLinks.tenantId, rfqSupplierLinks.id] }),
]);

export const quoteLines = pgTable('quote_lines', {
  id: uuid('id').primaryKey().defaultRandom(),
  tenantId: uuid('tenant_id').notNull().references(() => tenants.id),
  quoteId: uuid('quote_id').notNull(),
  rfqLineId: uuid('rfq_line_id').notNull(),
  // Quoted in `uom`; never more than the RFQ line asks (less is fine)
  quantity: numeric('quantity', { precision: 18, scale: 3 }).notNull(),
  uom: text('uom').notNull(),
  rate: numeric('rate', { precision: 18, scale: 4 }).notNull(),
  discountPercent: numeric('discount_percent', { precision: 5, scale: 2 }).notNull().default('0'),
  gstPercent: numeric('gst_percent', { precision: 5, scale: 2 }).notNull(),
  deliveryDays: integer('delivery_days'),
  taxableAmount: numeric('taxable_amount', { precision: 18, scale: 2 }).notNull(),
  gstAmount: numeric('gst_amount', { precision: 18, scale: 2 }).notNull(),
  amount: numeric('amount', { precision: 18, scale: 2 }).notNull(),
  // Its taxable value + its share of the quote's charges (by taxable value) + its GST when that can't be claimed back
  landedAmount: numeric('landed_amount', { precision: 18, scale: 2 }).notNull(),
}, (t) => [
  uniqueIndex('quote_lines_line').on(t.quoteId, t.rfqLineId),
  foreignKey({ name: 'quote_lines_quote_fk', columns: [t.tenantId, t.quoteId], foreignColumns: [quotes.tenantId, quotes.id] }).onDelete('cascade'),
  foreignKey({ name: 'quote_lines_rfq_line_fk', columns: [t.tenantId, t.rfqLineId], foreignColumns: [rfqLines.tenantId, rfqLines.id] }),
]);

/**
 * A supplier's request to keep its quote valid for longer (owner decision 2026-10-31; SAP: the quotation's binding
 * period changed only by the buyer): asked on the supplier's quote page with the new date and why, decided by the
 * buyer (accepted with a date, or refused with the reason). Only an accepted request changes the quote's validity
 * (quotes.valid_until of its current revision, in the quote's change documents). One open request per quote
 */
export const quoteExtensionRequests = pgTable('quote_extension_requests', {
  id: uuid('id').primaryKey().defaultRandom(),
  tenantId: uuid('tenant_id').notNull().references(() => tenants.id),
  rfqId: uuid('rfq_id').notNull(),
  // The quote document (QT): its revisions keep it
  quoteDocId: uuid('quote_doc_id').notNull(),
  supplierId: uuid('supplier_id').notNull(),
  // The link it came through, and who at the supplier asked (as they typed it)
  linkId: uuid('link_id'),
  contactName: text('contact_name'),
  // The quote's validity when it was asked, the date asked for, and why
  validUntil: date('valid_until').notNull(),
  requestedUntil: date('requested_until').notNull(),
  reason: text('reason').notNull(),
  // pending / accepted / refused
  status: text('status').notNull().default('pending'),
  // The buyer's decision: the date accepted (the one asked, or another), or the reason for refusing; a note
  decidedUntil: date('decided_until'),
  decisionNote: text('decision_note'),
  decidedBy: uuid('decided_by'),
  decidedAt: timestamp('decided_at', { withTimezone: true }),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
}, (t) => [
  unique('quote_extension_requests_tenant_id').on(t.tenantId, t.id),
  uniqueIndex('quote_extension_requests_one_open').on(t.quoteDocId).where(sql`${t.status} = 'pending'`),
  index('quote_extension_requests_rfq').on(t.tenantId, t.rfqId),
  check('quote_extension_requests_status', sql`${t.status} in ('pending', 'accepted', 'refused')`),
  check('quote_extension_requests_decision', sql`(${t.status} = 'pending' and ${t.decidedAt} is null) or (${t.status} = 'accepted' and ${t.decidedUntil} is not null and ${t.decidedAt} is not null)
    or (${t.status} = 'refused' and ${t.decisionNote} is not null and ${t.decidedAt} is not null)`),
  foreignKey({ name: 'quote_extension_requests_rfq_fk', columns: [t.tenantId, t.rfqId], foreignColumns: [rfqs.tenantId, rfqs.id] }).onDelete('cascade'),
  foreignKey({ name: 'quote_extension_requests_doc_fk', columns: [t.tenantId, t.quoteDocId], foreignColumns: [documents.tenantId, documents.id] }),
  foreignKey({ name: 'quote_extension_requests_supplier_fk', columns: [t.tenantId, t.supplierId], foreignColumns: [suppliers.tenantId, suppliers.id] }),
  foreignKey({ name: 'quote_extension_requests_link_fk', columns: [t.tenantId, t.linkId], foreignColumns: [rfqSupplierLinks.tenantId, rfqSupplierLinks.id] }),
]);

/**
 * Quotation review (comparative statement, CS): the RFQ's comparison as the buyer sent it (frozen), and the
 * reviewer's choice of supplier per line, one or split by quantity (SAP: price comparison + release; Indian CS
 * practice). Send for PO makes one draft PO per chosen supplier at the quoted rates.
 */
export const quotationReviews = pgTable('quotation_reviews', {
  id: uuid('id').primaryKey(),
  tenantId: uuid('tenant_id').notNull().references(() => tenants.id),
  rfqId: uuid('rfq_id').notNull(),
  companyId: uuid('company_id').notNull(),
  plantId: uuid('plant_id').notNull(),
  // The comparison the reviewer decides on, as it was sent (point-in-time); sent back and sent again, the same
  // review takes the next version (as the current app: CS-2026-0002 version 2), the earlier ones kept as they were
  comparison: jsonb('comparison').notNull(),
  version: integer('version').notNull().default(1),
  sentBy: uuid('sent_by'),
  sentForPoAt: timestamp('sent_for_po_at', { withTimezone: true }),
  sentForPoBy: uuid('sent_for_po_by'),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
}, (t) => [
  unique('quotation_reviews_tenant_id').on(t.tenantId, t.id),
  // The review list (newest first; by RFQ) and an RFQ's review on the RFQ list
  index('quotation_reviews_list').on(t.tenantId, t.createdAt),
  index('quotation_reviews_rfq').on(t.tenantId, t.rfqId),
  foreignKey({ name: 'quotation_reviews_doc_fk', columns: [t.tenantId, t.id], foreignColumns: [documents.tenantId, documents.id] }),
  foreignKey({ name: 'quotation_reviews_rfq_fk', columns: [t.tenantId, t.rfqId], foreignColumns: [rfqs.tenantId, rfqs.id] }),
]);

/** A review's earlier versions, as each was sent back: its comparison, what had been chosen, the remark (append-only) */
export const quotationReviewVersions = pgTable('quotation_review_versions', {
  id: uuid('id').primaryKey().defaultRandom(),
  tenantId: uuid('tenant_id').notNull().references(() => tenants.id),
  reviewId: uuid('review_id').notNull(),
  version: integer('version').notNull(),
  comparison: jsonb('comparison').notNull(),
  awards: jsonb('awards').notNull(),
  sentBy: uuid('sent_by'),
  sentAt: timestamp('sent_at', { withTimezone: true }).notNull(),
  sentBackBy: uuid('sent_back_by'),
  sentBackAt: timestamp('sent_back_at', { withTimezone: true }).notNull().defaultNow(),
  remark: text('remark').notNull(),
}, (t) => [
  uniqueIndex('quotation_review_versions_no').on(t.reviewId, t.version),
  foreignKey({ name: 'quotation_review_versions_review_fk', columns: [t.tenantId, t.reviewId], foreignColumns: [quotationReviews.tenantId, quotationReviews.id] }),
]);

/** The reviewer's choice: this much of the RFQ line from this supplier's quote (stock units) */
export const reviewAwards = pgTable('review_awards', {
  id: uuid('id').primaryKey().defaultRandom(),
  tenantId: uuid('tenant_id').notNull().references(() => tenants.id),
  reviewId: uuid('review_id').notNull(),
  rfqLineId: uuid('rfq_line_id').notNull(),
  quoteId: uuid('quote_id').notNull(),
  supplierId: uuid('supplier_id').notNull(),
  quantity: numeric('quantity', { precision: 18, scale: 3 }).notNull(),
  awardedBy: uuid('awarded_by'),
  awardedAt: timestamp('awarded_at', { withTimezone: true }).notNull().defaultNow(),
}, (t) => [
  uniqueIndex('review_awards_line_supplier').on(t.reviewId, t.rfqLineId, t.supplierId),
  foreignKey({ name: 'review_awards_review_fk', columns: [t.tenantId, t.reviewId], foreignColumns: [quotationReviews.tenantId, quotationReviews.id] }).onDelete('cascade'),
  foreignKey({ name: 'review_awards_quote_fk', columns: [t.tenantId, t.quoteId], foreignColumns: [quotes.tenantId, quotes.id] }),
]);

/**
 * Purchase orders. How each was made (source), the supplier's and our company's details frozen when it is sent
 * (a PO printed later never changes when a master changes), money from the GST engine. No approval and no supplier
 * confirmation (user decisions 2026-10-23 / 2026-10-28).
 */
export const purchaseOrders = pgTable('purchase_orders', {
  id: uuid('id').primaryKey(),
  tenantId: uuid('tenant_id').notNull().references(() => tenants.id),
  companyId: uuid('company_id').notNull(),
  plantId: uuid('plant_id').notNull(),
  supplierId: uuid('supplier_id').notNull(),
  // rfq / old_quote / rate_contract / last_purchase / supplier_master / manual
  source: text('source').notNull(),
  reviewId: uuid('review_id'),
  // rfq: the RFQ reviewed; old_quote: the earlier RFQ whose quote was used again
  rfqId: uuid('rfq_id'),
  // old_quote: the quote (that revision) it was made from, its number as it was then, and why it was bought again
  // (debit_note: a re-order after a debit note; order_increase; null: the MR line's own earlier quote)
  sourceQuoteId: uuid('source_quote_id'),
  sourceRef: text('source_ref'),
  sourceReason: text('source_reason'),
  paymentTerms: text('payment_terms').notNull(),
  // Terms (and line rates) come from the quote: they can't be edited on the PO
  termsLocked: boolean('terms_locked').notNull().default(false),
  deliveryDate: date('delivery_date'),
  modeOfTransport: text('mode_of_transport'),
  remarks: text('remarks'),
  // The supplier's contact for this order (S5c, the current app's PO contact person and phone); null: the master's
  contactPerson: text('contact_person'),
  contactPhone: text('contact_phone'),
  isInterState: boolean('is_inter_state').notNull(),
  discountPercent: numeric('discount_percent', { precision: 5, scale: 2 }).notNull().default('0'),
  freightCharges: numeric('freight_charges', { precision: 18, scale: 2 }).notNull().default('0'),
  packingCharges: numeric('packing_charges', { precision: 18, scale: 2 }).notNull().default('0'),
  otherCharges: numeric('other_charges', { precision: 18, scale: 2 }).notNull().default('0'),
  taxableAmount: numeric('taxable_amount', { precision: 18, scale: 2 }).notNull(),
  cgstAmount: numeric('cgst_amount', { precision: 18, scale: 2 }).notNull(),
  sgstAmount: numeric('sgst_amount', { precision: 18, scale: 2 }).notNull(),
  igstAmount: numeric('igst_amount', { precision: 18, scale: 2 }).notNull(),
  totalAmount: numeric('total_amount', { precision: 18, scale: 2 }).notNull(),
  // Frozen at send: { name, code, gstin, stateCode, address, email, phone } / { name, legalName, gstin }
  supplierSnapshot: jsonb('supplier_snapshot'),
  companySnapshot: jsonb('company_snapshot'),
  sentAt: timestamp('sent_at', { withTimezone: true }),
  sentVia: text('sent_via'),
  // On hold (e.g. the client's payment is pending): not sent or received against until resumed; the reason stays
  // internal. Each hold and resume is in the change log
  // A draft deleted (SAP deletion flag, S5a): kept, cancelled "Deleted while a draft", gone from the current screens
  deletedAt: timestamp('deleted_at', { withTimezone: true }),
  deletedBy: uuid('deleted_by'),
  // Revisions of a sent PO (S5a, SAP: a changed PO output again): the revision number (0: as first sent), whether one
  // is being prepared (the PO is edited; receiving goes on) and why; each version sent is kept in po_versions
  revision: integer('revision').notNull().default(0),
  revisionOpen: boolean('revision_open').notNull().default(false),
  revisionReason: text('revision_reason'),
  onHold: boolean('on_hold').notNull().default(false),
  holdReason: text('hold_reason'),
  heldAt: timestamp('held_at', { withTimezone: true }),
  heldBy: uuid('held_by'),
  createdBy: uuid('created_by'),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
}, (t) => [
  unique('purchase_orders_tenant_id').on(t.tenantId, t.id),
  index('purchase_orders_supplier').on(t.tenantId, t.supplierId),
  // The PO list (newest first; by RFQ) and a review's POs on the review list
  index('purchase_orders_list').on(t.tenantId, t.createdAt),
  index('purchase_orders_review').on(t.tenantId, t.reviewId),
  index('purchase_orders_rfq').on(t.tenantId, t.rfqId),
  foreignKey({ name: 'purchase_orders_doc_fk', columns: [t.tenantId, t.id], foreignColumns: [documents.tenantId, documents.id] }),
  foreignKey({ name: 'purchase_orders_supplier_fk', columns: [t.tenantId, t.supplierId], foreignColumns: [suppliers.tenantId, suppliers.id] }),
  foreignKey({ name: 'purchase_orders_plant_fk', columns: [t.tenantId, t.plantId], foreignColumns: [plants.tenantId, plants.id] }),
  foreignKey({ name: 'purchase_orders_source_quote_fk', columns: [t.tenantId, t.sourceQuoteId], foreignColumns: [quotes.tenantId, quotes.id] }),
  check('purchase_orders_source_reason', sql`${t.sourceReason} is null or ${t.sourceReason} in ('debit_note', 'order_increase')`),
  check('purchase_orders_old_quote', sql`${t.source} <> 'old_quote' or (${t.sourceQuoteId} is not null and ${t.sourceRef} is not null)`),
]);

export const poLines = pgTable('po_lines', {
  id: uuid('id').primaryKey().defaultRandom(),
  tenantId: uuid('tenant_id').notNull().references(() => tenants.id),
  poId: uuid('po_id').notNull(),
  lineNo: integer('line_no').notNull(),
  itemId: uuid('item_id').notNull(),
  mrLineId: uuid('mr_line_id'),
  rfqLineId: uuid('rfq_line_id'),
  // As ordered (the quote's unit and rate), and in the item's stock unit
  quantity: numeric('quantity', { precision: 18, scale: 3 }).notNull(),
  uom: text('uom').notNull(),
  quantityStock: numeric('quantity_stock', { precision: 18, scale: 3 }).notNull(),
  rate: numeric('rate', { precision: 18, scale: 4 }).notNull(),
  rateLocked: boolean('rate_locked').notNull().default(false),
  discountPercent: numeric('discount_percent', { precision: 5, scale: 2 }).notNull().default('0'),
  gstPercent: numeric('gst_percent', { precision: 5, scale: 2 }).notNull(),
  taxableAmount: numeric('taxable_amount', { precision: 18, scale: 2 }).notNull(),
  gstAmount: numeric('gst_amount', { precision: 18, scale: 2 }).notNull(),
  amount: numeric('amount', { precision: 18, scale: 2 }).notNull(),
  // Received (stock units: accepted at QC, kept or passed at a retest), kept by the GRNs and purchase returns
  receivedStock: numeric('received_stock', { precision: 18, scale: 3 }).notNull().default('0'),
  // Closed short (stock units: a return's debit note or scrap); the ordered quantity itself is never edited
  closedShortStock: numeric('closed_short_stock', { precision: 18, scale: 3 }).notNull().default('0'),
  // open / partially_received / received / closed_short / cancelled
  status: text('status').notNull().default('open'),
}, (t) => [
  unique('po_lines_tenant_id').on(t.tenantId, t.id),
  uniqueIndex('po_lines_no').on(t.poId, t.lineNo),
  index('po_lines_mr_line').on(t.tenantId, t.mrLineId),
  foreignKey({ name: 'po_lines_po_fk', columns: [t.tenantId, t.poId], foreignColumns: [purchaseOrders.tenantId, purchaseOrders.id] }).onDelete('cascade'),
  foreignKey({ name: 'po_lines_item_fk', columns: [t.tenantId, t.itemId], foreignColumns: [items.tenantId, items.id] }),
  foreignKey({ name: 'po_lines_mr_line_fk', columns: [t.tenantId, t.mrLineId], foreignColumns: [mrLines.tenantId, mrLines.id] }),
]);

/**
 * Each version of a PO as it was sent to the supplier (S5a, point in time): the first send is revision 0, every
 * revision sent adds one. Its head (terms, delivery, charges, money) and lines (item, quantity, unit, rate, GST,
 * amounts) as they were then; a revision discarded goes back to the last one
 */
export const poVersions = pgTable('po_versions', {
  id: uuid('id').primaryKey().defaultRandom(),
  tenantId: uuid('tenant_id').notNull().references(() => tenants.id),
  poId: uuid('po_id').notNull(),
  revision: integer('revision').notNull(),
  reason: text('reason'),
  head: jsonb('head').notNull(),
  lines: jsonb('lines').notNull(),
  sentVia: text('sent_via'),
  sentBy: uuid('sent_by'),
  sentAt: timestamp('sent_at', { withTimezone: true }).notNull().defaultNow(),
}, (t) => [
  uniqueIndex('po_versions_po_revision').on(t.tenantId, t.poId, t.revision),
  foreignKey({ name: 'po_versions_po_fk', columns: [t.tenantId, t.poId], foreignColumns: [purchaseOrders.tenantId, purchaseOrders.id] }),
]);
