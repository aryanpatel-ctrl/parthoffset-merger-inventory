import { sql } from 'drizzle-orm';
import { check, foreignKey, index, integer, jsonb, numeric, pgTable, text, timestamp, unique, uniqueIndex, uuid } from 'drizzle-orm/pg-core';
import { roles, tenants, users } from './core';
import { documents } from './documents';
import { companies, plants } from './org';

const NO_ID = sql`'00000000-0000-0000-0000-000000000000'::uuid`;

/**
 * A role given to a user, for the whole tenant or limited to one company or one plant (SAP: authorisation objects
 * with organisation-level fields; Dynamics 365: security roles with data security). The same role may be given for
 * several plants: one row each.
 */
export const userRoles = pgTable('user_roles', {
  id: uuid('id').primaryKey().defaultRandom(),
  tenantId: uuid('tenant_id').notNull().references(() => tenants.id),
  userId: uuid('user_id').notNull(),
  roleId: uuid('role_id').notNull(),
  // null: every company / every plant. A plant scope always carries its company too
  companyId: uuid('company_id'),
  plantId: uuid('plant_id'),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
}, (t) => [
  uniqueIndex('user_roles_scope').on(t.tenantId, t.userId, t.roleId, sql`coalesce(${t.companyId}, ${NO_ID})`, sql`coalesce(${t.plantId}, ${NO_ID})`),
  foreignKey({ name: 'user_roles_user_fk', columns: [t.tenantId, t.userId], foreignColumns: [users.tenantId, users.id] }),
  foreignKey({ name: 'user_roles_role_fk', columns: [t.tenantId, t.roleId], foreignColumns: [roles.tenantId, roles.id] }),
  foreignKey({ name: 'user_roles_company_fk', columns: [t.tenantId, t.companyId], foreignColumns: [companies.tenantId, companies.id] }),
  foreignKey({ name: 'user_roles_plant_fk', columns: [t.tenantId, t.plantId], foreignColumns: [plants.tenantId, plants.id] }),
]);

/**
 * Approval rules (SAP: flexible workflow; Dynamics 365: workflows): for one document type, the whole tenant or one
 * company / plant, an amount band, and the ordered steps (who approves: the holders of a permission for the
 * document's company and plant). The most specific rule that matches wins.
 */
export const approvalRules = pgTable('approval_rules', {
  id: uuid('id').primaryKey().defaultRandom(),
  tenantId: uuid('tenant_id').notNull().references(() => tenants.id),
  docType: text('doc_type').notNull(),
  name: text('name').notNull(),
  companyId: uuid('company_id'),
  plantId: uuid('plant_id'),
  // The band of the document's amount it applies to (null: no limit)
  minAmount: numeric('min_amount', { precision: 18, scale: 2 }),
  maxAmount: numeric('max_amount', { precision: 18, scale: 2 }),
  // [{ label, permission }] in order
  steps: jsonb('steps').notNull(),
  status: integer('status').notNull().default(1),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
}, (t) => [
  index('approval_rules_doc_type').on(t.tenantId, t.docType),
  foreignKey({ name: 'approval_rules_company_fk', columns: [t.tenantId, t.companyId], foreignColumns: [companies.tenantId, companies.id] }),
  foreignKey({ name: 'approval_rules_plant_fk', columns: [t.tenantId, t.plantId], foreignColumns: [plants.tenantId, plants.id] }),
]);

/**
 * One document's approval: the steps as they were when it was submitted (a later rule change never moves a document
 * that is already waiting), and where it stands.
 */
export const approvalRequests = pgTable('approval_requests', {
  id: uuid('id').primaryKey().defaultRandom(),
  tenantId: uuid('tenant_id').notNull().references(() => tenants.id),
  docId: uuid('doc_id').notNull(),
  ruleId: uuid('rule_id'),
  amount: numeric('amount', { precision: 18, scale: 2 }),
  steps: jsonb('steps').notNull(),
  // 0-based index of the step waiting for a decision
  currentStep: integer('current_step').notNull().default(0),
  // pending → approved / rejected / withdrawn
  status: text('status').notNull().default('pending'),
  submittedBy: uuid('submitted_by'),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  decidedAt: timestamp('decided_at', { withTimezone: true }),
}, (t) => [
  unique('approval_requests_tenant_id').on(t.tenantId, t.id),
  index('approval_requests_pending').on(t.tenantId, t.status),
  check('approval_requests_status', sql`${t.status} in ('pending', 'approved', 'rejected', 'withdrawn')`),
  // One approval running per document at a time
  uniqueIndex('approval_requests_one_pending').on(t.docId).where(sql`${t.status} = 'pending'`),
  foreignKey({ name: 'approval_requests_doc_fk', columns: [t.tenantId, t.docId], foreignColumns: [documents.tenantId, documents.id] }),
]);

/** Each decision on an approval, append-only */
export const approvalDecisions = pgTable('approval_decisions', {
  id: uuid('id').primaryKey().defaultRandom(),
  tenantId: uuid('tenant_id').notNull().references(() => tenants.id),
  requestId: uuid('request_id').notNull(),
  step: integer('step').notNull(),
  // approve / reject
  decision: text('decision').notNull(),
  comment: text('comment'),
  userId: uuid('user_id').notNull(),
  at: timestamp('at', { withTimezone: true }).notNull().defaultNow(),
}, (t) => [
  index('approval_decisions_request').on(t.tenantId, t.requestId),
  // Tenant-safe (a foreign key check skips row-level security): the request is the same company's
  foreignKey({ name: 'approval_decisions_request_fk', columns: [t.tenantId, t.requestId], foreignColumns: [approvalRequests.tenantId, approvalRequests.id] }),
]);
