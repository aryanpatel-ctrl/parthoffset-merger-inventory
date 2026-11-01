import { sql } from 'drizzle-orm';
import { foreignKey, index, pgTable, text, timestamp, unique, uniqueIndex, uuid } from 'drizzle-orm/pg-core';
import { tenants, users } from './core';
import { documents } from './documents';

/**
 * In-app notifications (the current app's Notifications page): a per-user inbox fed from business events by the
 * notifications module's handlers (a client's ArtWork decision to its designer, a vendor's answer on a process step
 * to its designer …). One per event and user (the handler runs once per event). Only "mark read" changes a row.
 */
export const notifications = pgTable('notifications', {
  id: uuid('id').primaryKey().defaultRandom(),
  tenantId: uuid('tenant_id').notNull().references(() => tenants.id),
  // Who it is for; null when nobody could be named (Super Admins see it, as the current app)
  userId: uuid('user_id'),
  // The business event it came from (outbox_events), and its type
  eventId: uuid('event_id').notNull(),
  eventType: text('event_type').notNull(),
  // Approved / Correction Required / Rejected / System Notification (the current app's types)
  kind: text('kind').notNull(),
  message: text('message').notNull(),
  // Who caused it: the client's or vendor's email and name, a supplier
  actor: text('actor'),
  // The document it is about (its page opens from the notification)
  docType: text('doc_type'),
  docId: uuid('doc_id'),
  docNumber: text('doc_number'),
  readAt: timestamp('read_at', { withTimezone: true }),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
}, (t) => [
  unique('notifications_tenant_id').on(t.tenantId, t.id),
  uniqueIndex('notifications_event_user').on(t.tenantId, t.eventId, sql`coalesce(${t.userId}, '00000000-0000-0000-0000-000000000000'::uuid)`),
  // The inbox, newest first, and the unread count
  index('notifications_inbox').on(t.tenantId, t.userId, t.createdAt),
  index('notifications_unread').on(t.tenantId, t.userId).where(sql`${t.readAt} is null`),
  foreignKey({ name: 'notifications_user_fk', columns: [t.tenantId, t.userId], foreignColumns: [users.tenantId, users.id] }),
  foreignKey({ name: 'notifications_doc_fk', columns: [t.tenantId, t.docId], foreignColumns: [documents.tenantId, documents.id] }),
]);
