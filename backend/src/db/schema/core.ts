import { sql } from 'drizzle-orm';
import { boolean, check, foreignKey, index, integer, pgTable, text, timestamp, unique, uniqueIndex, uuid } from 'drizzle-orm/pg-core';

/**
 * The core tables. Every table that holds a company's data has `tenant_id`, and row-level security (the policies in
 * drizzle/, "tenant_isolation") lets a query see and write only the rows of the company set for its transaction
 * (app.tenant_id). A query without that setting sees nothing: safe by default.
 *
 * References between tenant tables include tenant_id (a composite foreign key on (tenant_id, id)): PostgreSQL checks
 * foreign keys without row-level security, so a plain id reference could point at another company's row.
 *
 * Status follows the current app: 1 active, 0 inactive, 2 deleted, 3 cancelled.
 * (Role assignments, with their organisation scope, are in access.ts; sessions, password links and login attempts in
 * identity.ts.)
 */

/** The customers (tenants). The directory itself is not tenant-scoped: login looks the customer up by its code */
export const tenants = pgTable('tenants', {
  id: uuid('id').primaryKey().defaultRandom(),
  code: text('code').notNull().unique(),
  name: text('name').notNull(),
  status: integer('status').notNull().default(1),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
});

export const roles = pgTable('roles', {
  id: uuid('id').primaryKey().defaultRandom(),
  tenantId: uuid('tenant_id').notNull().references(() => tenants.id),
  name: text('name').notNull(),
  permissions: text('permissions').array().notNull().default(sql`'{}'::text[]`),
  // The company's all-rights role (the Super Admin; SAP_ALL, ERPNext's Administrator): every right, its list unused.
  // Told by this flag, never by its name (0193)
  allRights: boolean('all_rights').notNull().default(false),
  status: integer('status').notNull().default(1),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
}, (t) => [
  uniqueIndex('roles_tenant_name').on(t.tenantId, t.name),
  // One all-rights role per company
  uniqueIndex('roles_tenant_all_rights').on(t.tenantId).where(sql`${t.allRights}`),
  // One role per name, case aside ("store" is Store): so no role passes for the Super Admin by its spelling
  uniqueIndex('roles_tenant_lower_name').on(t.tenantId, sql`lower(${t.name})`),
  unique('roles_tenant_id').on(t.tenantId, t.id),
]);

/** The departments people work in (Production, Stores, Accounts …): tenant-wide, one per name (case aside) */
export const departments = pgTable('departments', {
  id: uuid('id').primaryKey().defaultRandom(),
  tenantId: uuid('tenant_id').notNull().references(() => tenants.id),
  name: text('name').notNull(),
  status: integer('status').notNull().default(1),
  createdBy: uuid('created_by'),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
}, (t) => [
  unique('departments_tenant_id').on(t.tenantId, t.id),
  check('departments_status', sql`${t.status} in (0, 1)`),
  uniqueIndex('departments_tenant_name').on(t.tenantId, sql`lower(${t.name})`),
]);

/** People's designations (Operator, Supervisor, Manager …): tenant-wide, one per name (case aside) */
export const designations = pgTable('designations', {
  id: uuid('id').primaryKey().defaultRandom(),
  tenantId: uuid('tenant_id').notNull().references(() => tenants.id),
  name: text('name').notNull(),
  status: integer('status').notNull().default(1),
  createdBy: uuid('created_by'),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
}, (t) => [
  unique('designations_tenant_id').on(t.tenantId, t.id),
  check('designations_status', sql`${t.status} in (0, 1)`),
  uniqueIndex('designations_tenant_name').on(t.tenantId, sql`lower(${t.name})`),
]);

/** The people who sign in. Never deleted: an inactive user (0) can't sign in, and their history stays theirs */
export const users = pgTable('users', {
  id: uuid('id').primaryKey().defaultRandom(),
  tenantId: uuid('tenant_id').notNull().references(() => tenants.id),
  userName: text('user_name').notNull(),
  name: text('name').notNull(),
  email: text('email'),
  phone: text('phone'),
  departmentId: uuid('department_id'),
  designationId: uuid('designation_id'),
  passwordHash: text('password_hash').notNull(),
  // A temporary password (set by an administrator): changed at the next login before anything else, as the current app
  mustChangePassword: boolean('must_change_password').notNull().default(false),
  passwordChangedAt: timestamp('password_changed_at', { withTimezone: true }),
  // The current app's rights of the person on top of their roles: extra ones (for the whole tenant), and revoked ones
  // taken from every role they hold (never from the Super Admin role's every right)
  extraPermissions: text('extra_permissions').array().notNull().default(sql`'{}'::text[]`),
  revokedPermissions: text('revoked_permissions').array().notNull().default(sql`'{}'::text[]`),
  status: integer('status').notNull().default(1),
  // Raised on logout everywhere / password change / deactivation: older tokens stop working
  tokenVersion: integer('token_version').notNull().default(1),
  createdBy: uuid('created_by'),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
}, (t) => [
  uniqueIndex('users_tenant_user_name').on(t.tenantId, t.userName),
  // User names are one per person, case aside (Ravi and ravi are the same name)
  uniqueIndex('users_tenant_lower_user_name').on(t.tenantId, sql`lower(${t.userName})`),
  unique('users_tenant_id').on(t.tenantId, t.id),
  index('users_tenant_email').on(t.tenantId, sql`lower(${t.email})`),
  foreignKey({ name: 'users_department_fk', columns: [t.tenantId, t.departmentId], foreignColumns: [departments.tenantId, departments.id] }),
  foreignKey({ name: 'users_designation_fk', columns: [t.tenantId, t.designationId], foreignColumns: [designations.tenantId, designations.id] }),
]);
