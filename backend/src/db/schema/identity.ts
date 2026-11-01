import { sql } from 'drizzle-orm';
import { check, foreignKey, index, pgTable, text, timestamp, uniqueIndex, uuid } from 'drizzle-orm/pg-core';
import { tenants, users } from './core';

/**
 * Signing in: sessions (one per login on a device, or per impersonation), one-time password links (forgotten password,
 * welcome) and failed attempts (the lock-out). Secrets are never kept: only their SHA-256.
 */

/**
 * A login on one device. Its access tokens name it (sid), so logging out ends them at once; its refresh token carries
 * a secret that changes at every refresh (the hash of the current one is kept), so a refresh token used twice ends the
 * session. An impersonation is a session of the user acted as, with who acts (no refresh token, a short life).
 */
export const userSessions = pgTable('user_sessions', {
  id: uuid('id').primaryKey().defaultRandom(),
  tenantId: uuid('tenant_id').notNull().references(() => tenants.id),
  userId: uuid('user_id').notNull(),
  // The administrator acting as the user (null: the user's own login)
  impersonatorId: uuid('impersonator_id'),
  // SHA-256 of the refresh token's current secret; null: no refresh (an impersonation)
  refreshHash: text('refresh_hash'),
  ip: text('ip'),
  userAgent: text('user_agent'),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  lastUsedAt: timestamp('last_used_at', { withTimezone: true }).notNull().defaultNow(),
  expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
  // logout / logout everywhere / password changed / deactivated / refresh token used twice / ended by an administrator
  revokedAt: timestamp('revoked_at', { withTimezone: true }),
  revokedReason: text('revoked_reason'),
}, (t) => [
  index('user_sessions_user').on(t.tenantId, t.userId),
  index('user_sessions_impersonator').on(t.tenantId, t.impersonatorId),
  foreignKey({ name: 'user_sessions_user_fk', columns: [t.tenantId, t.userId], foreignColumns: [users.tenantId, users.id] }),
  foreignKey({ name: 'user_sessions_impersonator_fk', columns: [t.tenantId, t.impersonatorId], foreignColumns: [users.tenantId, users.id] }),
]);

/**
 * A one-time link to set a password: asked for on the login page (reset, the current app's 1 hour) or sent to a new
 * user (welcome). Used once; a newer link of the user, a password change or a deactivation withdraws it.
 */
export const passwordTokens = pgTable('password_tokens', {
  id: uuid('id').primaryKey().defaultRandom(),
  tenantId: uuid('tenant_id').notNull().references(() => tenants.id),
  userId: uuid('user_id').notNull(),
  purpose: text('purpose').notNull(),
  tokenHash: text('token_hash').notNull(),
  expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
  usedAt: timestamp('used_at', { withTimezone: true }),
  withdrawnAt: timestamp('withdrawn_at', { withTimezone: true }),
  createdBy: uuid('created_by'),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
}, (t) => [
  uniqueIndex('password_tokens_hash').on(t.tenantId, t.tokenHash),
  index('password_tokens_user').on(t.tenantId, t.userId),
  check('password_tokens_purpose', sql`${t.purpose} in ('reset', 'welcome')`),
  foreignKey({ name: 'password_tokens_user_fk', columns: [t.tenantId, t.userId], foreignColumns: [users.tenantId, users.id] }),
]);

/**
 * Attempts counted by the lock-out (as the current app's rate limiters): failed logins and password checks by IP and
 * user name (or by user), password-link requests by IP. Rows older than the window are removed as new ones come.
 */
export const authAttempts = pgTable('auth_attempts', {
  id: uuid('id').primaryKey().defaultRandom(),
  tenantId: uuid('tenant_id').notNull().references(() => tenants.id),
  // login / password / reset
  kind: text('kind').notNull(),
  key: text('key').notNull(),
  at: timestamp('at', { withTimezone: true }).notNull().defaultNow(),
}, (t) => [index('auth_attempts_key').on(t.tenantId, t.kind, t.key, t.at)]);
