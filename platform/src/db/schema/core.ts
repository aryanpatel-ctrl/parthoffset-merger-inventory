import { sql } from 'drizzle-orm';
import { foreignKey, integer, pgTable, primaryKey, text, timestamp, unique, uniqueIndex, uuid } from 'drizzle-orm/pg-core';

/**
 * The core tables. Every table that holds a company's data has `tenant_id`, and row-level security (the policies in
 * drizzle/, "tenant_isolation") lets a query see and write only the rows of the company set for its transaction
 * (app.tenant_id). A query without that setting sees nothing: safe by default.
 *
 * References between tenant tables include tenant_id (a composite foreign key on (tenant_id, id)): PostgreSQL checks
 * foreign keys without row-level security, so a plain id reference could point at another company's row.
 *
 * Status follows the current app: 1 active, 0 inactive, 2 deleted, 3 cancelled.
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
  status: integer('status').notNull().default(1),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
}, (t) => [
  uniqueIndex('roles_tenant_name').on(t.tenantId, t.name),
  unique('roles_tenant_id').on(t.tenantId, t.id),
]);

export const users = pgTable('users', {
  id: uuid('id').primaryKey().defaultRandom(),
  tenantId: uuid('tenant_id').notNull().references(() => tenants.id),
  userName: text('user_name').notNull(),
  name: text('name').notNull(),
  email: text('email'),
  passwordHash: text('password_hash').notNull(),
  status: integer('status').notNull().default(1),
  // Raised on logout / password change: older tokens stop working
  tokenVersion: integer('token_version').notNull().default(1),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
}, (t) => [
  uniqueIndex('users_tenant_user_name').on(t.tenantId, t.userName),
  unique('users_tenant_id').on(t.tenantId, t.id),
]);

export const userRoles = pgTable('user_roles', {
  tenantId: uuid('tenant_id').notNull().references(() => tenants.id),
  userId: uuid('user_id').notNull(),
  roleId: uuid('role_id').notNull(),
}, (t) => [
  primaryKey({ columns: [t.userId, t.roleId] }),
  foreignKey({ name: 'user_roles_user_fk', columns: [t.tenantId, t.userId], foreignColumns: [users.tenantId, users.id] }),
  foreignKey({ name: 'user_roles_role_fk', columns: [t.tenantId, t.roleId], foreignColumns: [roles.tenantId, roles.id] }),
]);
