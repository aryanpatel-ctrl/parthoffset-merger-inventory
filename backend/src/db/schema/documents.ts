import { bigint, check, foreignKey, index, jsonb, pgSchema, pgTable, primaryKey, text, timestamp, unique, uniqueIndex, uuid } from 'drizzle-orm/pg-core';
import { sql } from 'drizzle-orm';
import { tenants, users } from './core';
import { companies, plants } from './org';

/** Data the code defines (no company): never emptied with business data (migration 0201) */
export const metaSchema = pgSchema('meta');

/**
 * Every status of every document lifecycle (src/core/documents/lifecycle.ts, each module's defineLifecycle; ERPNext
 * comparison 2026-12-01): documents.status is a foreign key to it. Written by migrations only; a test checks it equals
 * the lifecycles in code (test/doc-type-statuses.test.ts)
 */
export const docTypeStatuses = metaSchema.table('doc_type_statuses', {
  docType: text('doc_type').notNull(),
  status: text('status').notNull(),
}, (t) => [
  primaryKey({ name: 'doc_type_statuses_pkey', columns: [t.docType, t.status] }),
]);

/**
 * Every business document (order, SOB, Job Card, MR, PO, GRN …) is registered here with its number and status, in
 * the same transaction as the document itself. It gives one place to find a document by number, and the document
 * flow (SAP: document flow; Dynamics 365: related documents) links between them.
 */
export const documents = pgTable('documents', {
  // The business document's own id (the row in its module's table)
  id: uuid('id').primaryKey(),
  tenantId: uuid('tenant_id').notNull().references(() => tenants.id),
  docType: text('doc_type').notNull(),
  // Null until the action that numbers it, for a type numbered late (a draft PO gets its number when sent)
  number: text('number'),
  status: text('status').notNull(),
  companyId: uuid('company_id').notNull(),
  plantId: uuid('plant_id'),
  createdBy: uuid('created_by'),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
}, (t) => [
  uniqueIndex('documents_tenant_type_number').on(t.tenantId, t.docType, t.number),
  unique('documents_tenant_id').on(t.tenantId, t.id),
  index('documents_tenant_type_status').on(t.tenantId, t.docType, t.status),
  foreignKey({ name: 'documents_company_fk', columns: [t.tenantId, t.companyId], foreignColumns: [companies.tenantId, companies.id] }),
  foreignKey({ name: 'documents_plant_fk', columns: [t.tenantId, t.plantId], foreignColumns: [plants.tenantId, plants.id] }),
  foreignKey({ name: 'documents_created_by_fk', columns: [t.tenantId, t.createdBy], foreignColumns: [users.tenantId, users.id] }),
  // Only a status its type's lifecycle has (0201)
  foreignKey({ name: 'documents_status_fk', columns: [t.docType, t.status], foreignColumns: [docTypeStatuses.docType, docTypeStatuses.status] }),
]);

/** "to" was made from "from" (relation: created_from, amends, returns, …) */
export const documentLinks = pgTable('document_links', {
  tenantId: uuid('tenant_id').notNull().references(() => tenants.id),
  fromId: uuid('from_id').notNull(),
  toId: uuid('to_id').notNull(),
  relation: text('relation').notNull(),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
}, (t) => [
  primaryKey({ columns: [t.fromId, t.toId, t.relation] }),
  index('document_links_to').on(t.tenantId, t.toId),
  foreignKey({ name: 'document_links_from_fk', columns: [t.tenantId, t.fromId], foreignColumns: [documents.tenantId, documents.id] }),
  foreignKey({ name: 'document_links_to_fk', columns: [t.tenantId, t.toId], foreignColumns: [documents.tenantId, documents.id] }),
]);

/**
 * Change documents (SAP: change documents; Dynamics 365: database log): who changed what, from what to what, when
 * and why. Append-only: the app's role may insert and read, never change or delete (see migrate.ts).
 */
export const changeLog = pgTable('change_log', {
  id: uuid('id').primaryKey().defaultRandom(),
  // The order changes were made in: several changes in one transaction share its timestamp
  seq: bigint('seq', { mode: 'number' }).generatedAlwaysAsIdentity(),
  tenantId: uuid('tenant_id').notNull().references(() => tenants.id),
  docType: text('doc_type').notNull(),
  docId: uuid('doc_id').notNull(),
  // create / update / transition / cancel / delete
  action: text('action').notNull(),
  changes: jsonb('changes').notNull().default(sql`'[]'::jsonb`),
  reason: text('reason'),
  userId: uuid('user_id'),
  // The administrator who made the change while acting as user_id (impersonation): set by the transaction
  // (DbService.forTenant from the signed-in session), never by the code that records the change
  impersonatedBy: uuid('impersonated_by').default(sql`nullif(current_setting('app.impersonator_id', true), '')::uuid`),
  at: timestamp('at', { withTimezone: true }).notNull().defaultNow(),
  // What kind of entry (core/audit: save, step, event, print…; null on rows written before 0146) and its facts: the
  // lifecycle action and its label, the document it was made from, an event's words
  kind: text('kind'),
  meta: jsonb('meta').notNull().default(sql`'{}'::jsonb`),
}, (t) => [
  index('change_log_doc').on(t.tenantId, t.docId, t.at),
  // Who changed what: by user, by document type (the audit views)
  index('change_log_user').on(t.tenantId, t.userId, t.seq),
  index('change_log_type').on(t.tenantId, t.docType, t.seq),
  // A job's MRs' hold history, read on the job's timeline (owner 2026-11-17)
  index('change_log_hold_job').on(t.tenantId, sql`(${t.meta} -> 'hold' ->> 'jobDocId')`).where(sql`${t.kind} = 'hold'`),
]);

/**
 * Number ranges (SAP: number range objects; Dynamics 365: number sequences). A pattern per document type, for one
 * company or for all of them; the counters per company and period (year / financial year) are taken in the
 * document's own transaction, so a number is never given twice and a rolled-back document leaves no gap.
 */
export const numberRanges = pgTable('number_ranges', {
  id: uuid('id').primaryKey().defaultRandom(),
  tenantId: uuid('tenant_id').notNull().references(() => tenants.id),
  docType: text('doc_type').notNull(),
  // null: every company of the tenant
  companyId: uuid('company_id'),
  pattern: text('pattern').notNull(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
}, (t) => [
  uniqueIndex('number_ranges_scope').on(t.tenantId, t.docType, sql`coalesce(${t.companyId}, '00000000-0000-0000-0000-000000000000'::uuid)`),
  foreignKey({ name: 'number_ranges_company_fk', columns: [t.tenantId, t.companyId], foreignColumns: [companies.tenantId, companies.id] }),
]);

export const numberRangeCounters = pgTable('number_range_counters', {
  tenantId: uuid('tenant_id').notNull().references(() => tenants.id),
  docType: text('doc_type').notNull(),
  companyId: uuid('company_id').notNull(),
  // '' (never resets), 'Y2026' (calendar year), 'FY2026' (financial year starting in 2026)
  periodKey: text('period_key').notNull().default(''),
  nextValue: bigint('next_value', { mode: 'number' }).notNull(),
}, (t) => [
  primaryKey({ columns: [t.tenantId, t.docType, t.companyId, t.periodKey] }),
  foreignKey({ name: 'number_range_counters_company_fk', columns: [t.tenantId, t.companyId], foreignColumns: [companies.tenantId, companies.id] }),
]);

/** A comment left on a document or record (Frappe: Comment in the form timeline); removed by its writer, never edited */
export const docComments = pgTable('doc_comments', {
  id: uuid('id').primaryKey().defaultRandom(),
  tenantId: uuid('tenant_id').notNull().references(() => tenants.id),
  docType: text('doc_type').notNull(),
  docId: uuid('doc_id').notNull(),
  body: text('body').notNull(),
  userId: uuid('user_id'),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  deletedAt: timestamp('deleted_at', { withTimezone: true }),
  deletedBy: uuid('deleted_by'),
}, (t) => [
  index('doc_comments_doc').on(t.tenantId, t.docId, t.createdAt),
  check('doc_comments_body', sql`length(btrim(${t.body})) between 1 and 4000`),
]);
