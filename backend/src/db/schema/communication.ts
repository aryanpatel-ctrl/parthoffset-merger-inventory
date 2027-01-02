import { sql } from 'drizzle-orm';
import { check, foreignKey, index, integer, pgTable, primaryKey, text, timestamp, unique, uniqueIndex, uuid } from 'drizzle-orm/pg-core';
import { tenants, users } from './core';
import { companies } from './org';

/**
 * The outside world's own records (src/integration): what was sent to whom, files kept for documents, the links a
 * supplier opens a sent PO with, and the reminders the scheduler has claimed. Only the integration module writes them.
 */

/**
 * Every email and WhatsApp message a business event asked for, one row per recipient and channel (SAP: output
 * requests; Dynamics 365: the print / email management log). Made with the event, sent by its own outbox event,
 * so one recipient never waits for, or fails because of, another; never sent twice after it went out (one row per
 * event, channel, recipient and purpose). The body is not kept here (it carries the recipient's private link).
 */
export const outboundMessages = pgTable('outbound_messages', {
  id: uuid('id').primaryKey().defaultRandom(),
  tenantId: uuid('tenant_id').notNull().references(() => tenants.id),
  companyId: uuid('company_id'),
  // email / whatsapp
  channel: text('channel').notNull(),
  // The business event it was made from (its type, e.g. PO.send, and its document)
  eventId: uuid('event_id').notNull(),
  eventType: text('event_type').notNull(),
  docType: text('doc_type'),
  docId: uuid('doc_id'),
  // What it is: rfq_invitation, po_order, po_hold_notice, artwork_link, internal_alert …
  purpose: text('purpose').notNull(),
  // The address (email, lower case) or number (digits with the country code) it goes to
  recipient: text('recipient').notNull(),
  // supplier / client / vendor / viewer / internal …; partyId: the supplier or client when it is one
  recipientKind: text('recipient_kind').notNull(),
  partyId: uuid('party_id'),
  cc: text('cc').array().notNull().default(sql`'{}'::text[]`),
  // The addresses (to / cc) this server's allowed list (MAIL_ALLOWED_RECIPIENTS) kept the email from; what went out
  // is the rest (a cc becomes the "to" when the "to" was dropped)
  blockedRecipients: text('blocked_recipients').array().notNull().default(sql`'{}'::text[]`),
  // Email: its subject; WhatsApp: the template's name
  subject: text('subject').notNull(),
  // The files attached (names only)
  attachments: text('attachments').array().notNull().default(sql`'{}'::text[]`),
  // queued → sent, or failed (after the last try, or at once when it can never work), or skipped (not sent on
  // purpose: the channel is off, no address, no consent, the monthly limit, the document stopped meanwhile)
  status: text('status').notNull().default('queued'),
  attempts: integer('attempts').notNull().default(0),
  lastError: text('last_error'),
  providerMessageId: text('provider_message_id'),
  // WhatsApp: how far Meta delivered it (its webhook's delivery reports): sent → delivered → read, never back; or
  // failed (then the message's status is failed too, with Meta's reason)
  deliveryStatus: text('delivery_status'),
  deliveredAt: timestamp('delivered_at', { withTimezone: true }),
  readAt: timestamp('read_at', { withTimezone: true }),
  createdBy: uuid('created_by'),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  sentAt: timestamp('sent_at', { withTimezone: true }),
}, (t) => [
  unique('outbound_messages_tenant_id').on(t.tenantId, t.id),
  uniqueIndex('outbound_messages_once').on(t.tenantId, t.eventId, t.channel, t.recipient, t.purpose),
  index('outbound_messages_doc').on(t.tenantId, t.docId, t.createdAt),
  index('outbound_messages_recent').on(t.tenantId, t.createdAt),
  // Meta's delivery reports name the message by its id; a supplier's reply by its number
  index('outbound_messages_provider').on(t.tenantId, t.providerMessageId),
  index('outbound_messages_recipient').on(t.tenantId, t.channel, t.recipient, t.createdAt),
  foreignKey({ name: 'outbound_messages_company_fk', columns: [t.tenantId, t.companyId], foreignColumns: [companies.tenantId, companies.id] }),
  check('outbound_messages_channel', sql`${t.channel} in ('email', 'whatsapp')`),
  check('outbound_messages_status', sql`${t.status} in ('queued', 'sent', 'failed', 'skipped')`),
  check('outbound_messages_delivery', sql`${t.deliveryStatus} is null or ${t.deliveryStatus} in ('sent', 'delivered', 'read', 'failed')`),
]);

/**
 * Files kept for a document (drawings, specifications, the supplier's own papers) or a company (its letterhead logo).
 * The bytes are in the file store (disk or Cloudinary, by the settings); a removed file keeps its row (who removed
 * it, when) and leaves the store.
 */
export const storedFiles = pgTable('stored_files', {
  id: uuid('id').primaryKey().defaultRandom(),
  tenantId: uuid('tenant_id').notNull().references(() => tenants.id),
  companyId: uuid('company_id').notNull(),
  // document (any registered business document) / company / staged (uploaded before its record is saved: kept for its
  // uploader until staged_until, attached when the record is saved with the file's id; S5b)
  ownerType: text('owner_type').notNull(),
  ownerId: uuid('owner_id').notNull(),
  fileName: text('file_name').notNull(),
  // From the file's extension (never the browser's word for it)
  mimeType: text('mime_type').notNull(),
  sizeBytes: integer('size_bytes').notNull(),
  sha256: text('sha256').notNull(),
  // disk / cloudinary, and where it is there
  storage: text('storage').notNull(),
  storageKey: text('storage_key').notNull(),
  uploadedBy: uuid('uploaded_by'),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  deletedAt: timestamp('deleted_at', { withTimezone: true }),
  deletedBy: uuid('deleted_by'),
  // A staged file is removed after this moment when no record took it
  stagedUntil: timestamp('staged_until', { withTimezone: true }),
}, (t) => [
  unique('stored_files_tenant_id').on(t.tenantId, t.id),
  index('stored_files_staged').on(t.stagedUntil).where(sql`${t.ownerType} = 'staged' and ${t.deletedAt} is null`),
  uniqueIndex('stored_files_key').on(t.storage, t.storageKey),
  index('stored_files_owner').on(t.tenantId, t.ownerId),
  foreignKey({ name: 'stored_files_company_fk', columns: [t.tenantId, t.companyId], foreignColumns: [companies.tenantId, companies.id] }),
  foreignKey({ name: 'stored_files_uploaded_by_fk', columns: [t.tenantId, t.uploadedBy], foreignColumns: [users.tenantId, users.id] }),
  check('stored_files_owner_type', sql`${t.ownerType} in ('document', 'company', 'staged')`),
  check('stored_files_staged_until', sql`(${t.ownerType} = 'staged') = (${t.stagedUntil} is not null)`),
  check('stored_files_size', sql`${t.sizeBytes} > 0`),
]);

/**
 * The private link a supplier opens a sent PO with (view it and its PDF), given in the PO's email and WhatsApp
 * message. Only the SHA-256 of the token is kept; it stops when the PO is finished (cancelled, received, closed).
 */
export const sharedDocumentLinks = pgTable('shared_document_links', {
  id: uuid('id').primaryKey().defaultRandom(),
  tenantId: uuid('tenant_id').notNull().references(() => tenants.id),
  docType: text('doc_type').notNull(),
  docId: uuid('doc_id').notNull(),
  partyId: uuid('party_id'),
  tokenHash: text('token_hash').notNull(),
  createdBy: uuid('created_by'),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  openedAt: timestamp('opened_at', { withTimezone: true }),
  revokedAt: timestamp('revoked_at', { withTimezone: true }),
}, (t) => [
  uniqueIndex('shared_document_links_token').on(t.tokenHash),
  index('shared_document_links_doc').on(t.tenantId, t.docId),
]);

/**
 * A reminder the scheduler has taken on (kind, document, cycle, number): claimed before its event is published, so
 * two app instances (or a restart) never send the same reminder twice. cycle: what the reminders count within (the
 * hold's start, the delivery date, the ArtWork version sent)
 */
export const scheduledReminders = pgTable('scheduled_reminders', {
  tenantId: uuid('tenant_id').notNull().references(() => tenants.id),
  // rfq_auto (the RFQ's one automatic reminder before its deadline) / po_hold / po_overdue / artwork / approval (one that waits too long)
  kind: text('kind').notNull(),
  docId: uuid('doc_id').notNull(),
  cycle: text('cycle').notNull(),
  reminderNo: integer('reminder_no').notNull(),
  claimedAt: timestamp('claimed_at', { withTimezone: true }).notNull(),
  eventId: uuid('event_id'),
}, (t) => [
  primaryKey({ columns: [t.tenantId, t.kind, t.docId, t.cycle, t.reminderNo] }),
  check('scheduled_reminders_kind', sql`${t.kind} in ('rfq_auto', 'po_hold', 'po_overdue', 'artwork', 'approval')`),
]);
