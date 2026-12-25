import { sql } from 'drizzle-orm';
import { boolean, check, foreignKey, index, integer, jsonb, pgTable, text, timestamp, unique, uniqueIndex, uuid } from 'drizzle-orm/pg-core';
import { tenants, users } from './core';
import { documents } from './documents';
import { plants } from './org';
import { ordersReceived, salesOrderBookings } from './sales';

/** One page of a design as an image (the current app's artworkPages) */
export interface ArtworkPage { pageNumber: number; imageUrl: string }

/** A prepress check done: who and when, by its key */
export type PrepressChecks = Record<string, { by: string | null; at: string }>;

/** One revision the designers made (the current app's correctionInformation.information) */
export interface CorrectionRevision { date: string; designerId: string | null; revisionNo: number; reason: string | null; otherReason: string | null }

/**
 * ArtWorks: the design approval of one SOB (doc type AW, A-{#} as the current app). Made when the SOB is completed,
 * one open per SOB. The design number and every order figure stay on the order (read with it); the ArtWork owns its
 * versions, the client's decisions on them, the NVZ and the designers' revisions. Number, status and flow are in the
 * document registry.
 */
export const artworks = pgTable('artworks', {
  id: uuid('id').primaryKey(),
  tenantId: uuid('tenant_id').notNull().references(() => tenants.id),
  companyId: uuid('company_id').notNull(),
  plantId: uuid('plant_id').notNull(),
  sobId: uuid('sob_id').notNull(),
  orderId: uuid('order_id').notNull(),
  // The client's own code for the design (the current app's clientArtWorkNumber); the design number is the order's
  clientArtworkNumber: text('client_artwork_number'),
  // The NVZ: "No" (nvzNone), or its areas (Master › Process Options › NVZ area, by id: each one checked in code) and an
  // other one in words (otherNvz: "Other"); none of the three: not said yet
  nvzNone: boolean('nvz_none').notNull().default(false),
  nvzIds: uuid('nvz_ids').array().notNull().default(sql`'{}'::uuid[]`),
  otherNvz: text('other_nvz'),
  extraNotes: text('extra_notes'),
  comment: text('comment'),
  correctionRevisions: jsonb('correction_revisions').$type<CorrectionRevision[]>().notNull().default(sql`'[]'::jsonb`),
  // Who the next link goes to beside the client's own email (and who only views), and the designer: the last used
  artworkEmail: text('artwork_email'),
  viewerEmails: text('viewer_emails').array().notNull().default(sql`'{}'::text[]`),
  designerId: uuid('designer_id'),
  // 0 until the first version goes out (or is approved by us)
  currentVersion: integer('current_version').notNull().default(0),
  // The prepress checks done on the design being prepared: moved to its version when that goes out
  prepressChecks: jsonb('prepress_checks').$type<PrepressChecks>().notNull().default(sql`'{}'::jsonb`),
  approvedAt: timestamp('approved_at', { withTimezone: true }),
  // The design approved, fingerprinted (owner 2026-11-09): its version, each stored file's SHA-256, its Drive links as they were
  approvedVersionId: uuid('approved_version_id'),
  approvedFiles: jsonb('approved_files').$type<{ ref: string; sha256: string }[]>().notNull().default(sql`'[]'::jsonb`),
  approvedLinks: text('approved_links').array().notNull().default(sql`'{}'::text[]`),
  // Locked for production (Rev3 §01 step 05, 2026-12-24): the approved version checked with its evidence by the
  // prepress lead; a new approval, a revert or an SOB change takes it off. No locked_by: locked at the cut-over (0316)
  lockedAt: timestamp('locked_at', { withTimezone: true }),
  lockedBy: uuid('locked_by'),
  // A link to the evidence (the client's email or signed copy); required when we approved it, not the client's link
  lockEvidence: text('lock_evidence'),
  lockNote: text('lock_note'),
  // A repeat order's ArtWork confirmed as the earlier one's approved, locked design (Rev3 §01 repeat order, 0321)
  repeatOfId: uuid('repeat_of_id'),
  cancelReason: text('cancel_reason'),
  createdBy: uuid('created_by'),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
}, (t) => [
  unique('artworks_tenant_id').on(t.tenantId, t.id),
  // One open ArtWork per SOB (checked with the SOB locked; a cancelled one stays, and a new one may follow)
  index('artworks_sob').on(t.tenantId, t.sobId),
  index('artworks_order').on(t.tenantId, t.orderId),
  check('artworks_current_version', sql`${t.currentVersion} >= 0`),
  // "No" NVZ goes alone
  check('artworks_nvz_none', sql`not ${t.nvzNone} or (cardinality(${t.nvzIds}) = 0 and ${t.otherNvz} is null)`),
  foreignKey({ name: 'artworks_doc_fk', columns: [t.tenantId, t.id], foreignColumns: [documents.tenantId, documents.id] }),
  foreignKey({ name: 'artworks_plant_fk', columns: [t.tenantId, t.plantId], foreignColumns: [plants.tenantId, plants.id] }),
  foreignKey({ name: 'artworks_sob_fk', columns: [t.tenantId, t.sobId], foreignColumns: [salesOrderBookings.tenantId, salesOrderBookings.id] }),
  foreignKey({ name: 'artworks_order_fk', columns: [t.tenantId, t.orderId], foreignColumns: [ordersReceived.tenantId, ordersReceived.id] }),
  foreignKey({ name: 'artworks_designer_fk', columns: [t.tenantId, t.designerId], foreignColumns: [users.tenantId, users.id] }),
  foreignKey({ name: 'artworks_locked_by_fk', columns: [t.tenantId, t.lockedBy], foreignColumns: [users.tenantId, users.id] }),
  index('artworks_locked_by_fk_idx').on(t.tenantId, t.lockedBy),
  index('artworks_repeat_of_fk_idx').on(t.tenantId, t.repeatOfId),
  foreignKey({ name: 'artworks_repeat_of_fk', columns: [t.tenantId, t.repeatOfId], foreignColumns: [t.tenantId, t.id] }),
  check('artworks_repeat_not_self', sql`${t.repeatOfId} is null or ${t.repeatOfId} <> ${t.id}`),
  check('artworks_lock_only_locked', sql`${t.lockedAt} is not null or (${t.lockedBy} is null and ${t.lockEvidence} is null and ${t.lockNote} is null)`),
]);

/**
 * The design as it went out, entry by entry (append-only): sent to the client for a decision, or approved by us as
 * the final revision (internal). A version gets a new number once the one before has a decision; sent again before
 * a decision, it is another entry under the same version. Only the latest entry may be decided.
 */
export const artworkVersions = pgTable('artwork_versions', {
  id: uuid('id').primaryKey().defaultRandom(),
  tenantId: uuid('tenant_id').notNull().references(() => tenants.id),
  artworkId: uuid('artwork_id').notNull(),
  // 1, 2, 3 … in the order they were made
  entryNo: integer('entry_no').notNull(),
  versionNumber: integer('version_number').notNull(),
  // sent / internal
  kind: text('kind').notNull(),
  // Google Drive links, page images and a preview image, as text (no files are uploaded here)
  driveLinks: text('drive_links').array().notNull().default(sql`'{}'::text[]`),
  pages: jsonb('pages').$type<ArtworkPage[]>().notNull().default(sql`'[]'::jsonb`),
  imageUrl: text('image_url'),
  // The client approves only with a signed copy attached
  attachmentRequired: boolean('attachment_required').notNull().default(false),
  // The prepress checks done on this version, who and when, as they stood when it went out
  prepressChecks: jsonb('prepress_checks').$type<PrepressChecks>().notNull().default(sql`'{}'::jsonb`),
  designerId: uuid('designer_id'),
  note: text('note'),
  createdBy: uuid('created_by'),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
}, (t) => [
  unique('artwork_versions_tenant_id').on(t.tenantId, t.id),
  uniqueIndex('artwork_versions_entry').on(t.artworkId, t.entryNo),
  check('artwork_versions_version', sql`${t.versionNumber} > 0`),
  check('artwork_versions_kind', sql`${t.kind} in ('sent', 'internal')`),
  foreignKey({ name: 'artwork_versions_artwork_fk', columns: [t.tenantId, t.artworkId], foreignColumns: [artworks.tenantId, artworks.id] }),
  foreignKey({ name: 'artwork_versions_designer_fk', columns: [t.tenantId, t.designerId], foreignColumns: [users.tenantId, users.id] }),
]);

/**
 * The links that went out with an entry, one per recipient: client (the client's own email), artwork (the typed
 * artwork email) or viewer (sees, never decides). Only the SHA-256 of the token is kept: the token itself exists only
 * in the link sent. While a link may still decide, the first phone or tablet and the first computer that open it are
 * bound to it (their ids hashed too: device_hash the computer's, mobile_device_hash the phone's; 0310, as the current
 * app's two sessions); a reminder sends the same link again. No end date: it never expires (0310).
 */
export const artworkTokens = pgTable('artwork_tokens', {
  id: uuid('id').primaryKey().defaultRandom(),
  tenantId: uuid('tenant_id').notNull().references(() => tenants.id),
  artworkId: uuid('artwork_id').notNull(),
  versionId: uuid('version_id').notNull(),
  kind: text('kind').notNull(),
  email: text('email').notNull(),
  tokenHash: text('token_hash').notNull(),
  expiresAt: timestamp('expires_at', { withTimezone: true }),
  deviceHash: text('device_hash'),
  deviceBoundAt: timestamp('device_bound_at', { withTimezone: true }),
  mobileDeviceHash: text('mobile_device_hash'),
  mobileBoundAt: timestamp('mobile_bound_at', { withTimezone: true }),
  // withdrawn / replaced (by a reminder's link) / cancelled
  revokedAt: timestamp('revoked_at', { withTimezone: true }),
  revokedReason: text('revoked_reason'),
  replacedById: uuid('replaced_by_id'),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
}, (t) => [
  unique('artwork_tokens_tenant_id').on(t.tenantId, t.id),
  uniqueIndex('artwork_tokens_hash').on(t.tenantId, t.tokenHash),
  index('artwork_tokens_version').on(t.tenantId, t.versionId),
  index('artwork_tokens_artwork').on(t.tenantId, t.artworkId),
  check('artwork_tokens_kind', sql`${t.kind} in ('client', 'artwork', 'viewer')`),
  foreignKey({ name: 'artwork_tokens_artwork_fk', columns: [t.tenantId, t.artworkId], foreignColumns: [artworks.tenantId, artworks.id] }),
  foreignKey({ name: 'artwork_tokens_version_fk', columns: [t.tenantId, t.versionId], foreignColumns: [artworkVersions.tenantId, artworkVersions.id] }),
  foreignKey({ name: 'artwork_tokens_replaced_by_fk', columns: [t.tenantId, t.replacedById], foreignColumns: [t.tenantId, t.id] }),
]);

/**
 * The decision on an entry (append-only), once: the client's through a link (approved, correction required,
 * rejected; their notes, marks on the design and one attachment as a link), or ours (the final revision, internal).
 */
export const artworkDecisions = pgTable('artwork_decisions', {
  id: uuid('id').primaryKey().defaultRandom(),
  tenantId: uuid('tenant_id').notNull().references(() => tenants.id),
  artworkId: uuid('artwork_id').notNull(),
  versionId: uuid('version_id').notNull(),
  // The link it came through (null: approved by us)
  tokenId: uuid('token_id'),
  decision: text('decision').notNull(),
  email: text('email'),
  clientName: text('client_name'),
  notes: text('notes'),
  annotations: jsonb('annotations').$type<unknown[]>().notNull().default(sql`'[]'::jsonb`),
  attachmentUrl: text('attachment_url'),
  // The client's marked pages (the design with their marks stamped on it), kept as files of the ArtWork
  markedFileIds: uuid('marked_file_ids').array().notNull().default(sql`'{}'::uuid[]`),
  decidedBy: uuid('decided_by'),
  decidedAt: timestamp('decided_at', { withTimezone: true }).notNull().defaultNow(),
}, (t) => [
  unique('artwork_decisions_tenant_id').on(t.tenantId, t.id),
  uniqueIndex('artwork_decisions_one_per_entry').on(t.versionId),
  index('artwork_decisions_artwork').on(t.tenantId, t.artworkId),
  check('artwork_decisions_decision', sql`${t.decision} in ('approved', 'correction_required', 'rejected')`),
  foreignKey({ name: 'artwork_decisions_artwork_fk', columns: [t.tenantId, t.artworkId], foreignColumns: [artworks.tenantId, artworks.id] }),
  foreignKey({ name: 'artwork_decisions_version_fk', columns: [t.tenantId, t.versionId], foreignColumns: [artworkVersions.tenantId, artworkVersions.id] }),
  foreignKey({ name: 'artwork_decisions_token_fk', columns: [t.tenantId, t.tokenId], foreignColumns: [artworkTokens.tenantId, artworkTokens.id] }),
  foreignKey({ name: 'artwork_decisions_by_fk', columns: [t.tenantId, t.decidedBy], foreignColumns: [users.tenantId, users.id] }),
]);

/** Reminders 1 to 5 of an entry, in order, while it waits for the client's decision (append-only) */
export const artworkReminders = pgTable('artwork_reminders', {
  id: uuid('id').primaryKey().defaultRandom(),
  tenantId: uuid('tenant_id').notNull().references(() => tenants.id),
  artworkId: uuid('artwork_id').notNull(),
  versionId: uuid('version_id').notNull(),
  reminderNo: integer('reminder_no').notNull(),
  recipients: text('recipients').array().notNull(),
  sentBy: uuid('sent_by'),
  sentAt: timestamp('sent_at', { withTimezone: true }).notNull().defaultNow(),
}, (t) => [
  uniqueIndex('artwork_reminders_no').on(t.versionId, t.reminderNo),
  check('artwork_reminders_no_range', sql`${t.reminderNo} between 1 and 10`),
  foreignKey({ name: 'artwork_reminders_artwork_fk', columns: [t.tenantId, t.artworkId], foreignColumns: [artworks.tenantId, artworks.id] }),
  foreignKey({ name: 'artwork_reminders_version_fk', columns: [t.tenantId, t.versionId], foreignColumns: [artworkVersions.tenantId, artworkVersions.id] }),
]);

/** A change request's cause: the client's change, our own correction, a spec change */
export type ArtworkChangeCause = 'client' | 'ours' | 'spec';
/** One document made from the ArtWork, as it stood when the change was raised */
export interface ArtworkChangeImpact { docType: string; label: string; status: string; open: boolean }

/**
 * A change asked after an ArtWork is locked (Rev3 §01 step 05, §10 and exception 02; 0323): raised, it holds the
 * order (held_order: the hold is this request's, taken off with it); approved, the ArtWork goes back for its new
 * version; rejected, the locked version stays and the hold comes off; verified once the new version is approved and
 * locked, with what happens to the old output (disposition). One open per ArtWork; numbered 1, 2 … on it
 */
export const artworkChanges = pgTable('artwork_changes', {
  id: uuid('id').primaryKey().defaultRandom(),
  tenantId: uuid('tenant_id').notNull().references(() => tenants.id),
  artworkId: uuid('artwork_id').notNull(),
  orderId: uuid('order_id').notNull(),
  number: integer('number').notNull(),
  // raised / approved / rejected / verified
  status: text('status').notNull().default('raised'),
  cause: text('cause').$type<ArtworkChangeCause>().notNull(),
  reason: text('reason').notNull(),
  newFile: text('new_file'),
  fromVersion: integer('from_version').notNull(),
  impact: jsonb('impact').$type<ArtworkChangeImpact[]>().notNull().default(sql`'[]'::jsonb`),
  heldOrder: boolean('held_order').notNull().default(false),
  raisedBy: uuid('raised_by'),
  raisedAt: timestamp('raised_at', { withTimezone: true }).notNull().defaultNow(),
  decidedBy: uuid('decided_by'),
  decidedAt: timestamp('decided_at', { withTimezone: true }),
  decisionNote: text('decision_note'),
  verifiedBy: uuid('verified_by'),
  verifiedAt: timestamp('verified_at', { withTimezone: true }),
  toVersion: integer('to_version'),
  disposition: text('disposition'),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
}, (t) => [
  unique('artwork_changes_tenant_id').on(t.tenantId, t.id),
  unique('artwork_changes_number').on(t.artworkId, t.number),
  check('artwork_changes_status', sql`${t.status} in ('raised', 'approved', 'rejected', 'verified')`),
  check('artwork_changes_cause', sql`${t.cause} in ('client', 'ours', 'spec')`),
  check('artwork_changes_number_positive', sql`${t.number} > 0`),
  check('artwork_changes_decided', sql`(${t.status} = 'raised') = (${t.decidedAt} is null)`),
  check('artwork_changes_verified', sql`(${t.status} = 'verified') = (${t.verifiedAt} is not null and ${t.disposition} is not null)`),
  uniqueIndex('artwork_changes_one_open').on(t.artworkId).where(sql`${t.status} in ('raised', 'approved')`),
  foreignKey({ name: 'artwork_changes_artwork_fk', columns: [t.tenantId, t.artworkId], foreignColumns: [artworks.tenantId, artworks.id] }),
  foreignKey({ name: 'artwork_changes_order_fk', columns: [t.tenantId, t.orderId], foreignColumns: [ordersReceived.tenantId, ordersReceived.id] }),
  foreignKey({ name: 'artwork_changes_raised_by_fk', columns: [t.tenantId, t.raisedBy], foreignColumns: [users.tenantId, users.id] }),
  foreignKey({ name: 'artwork_changes_decided_by_fk', columns: [t.tenantId, t.decidedBy], foreignColumns: [users.tenantId, users.id] }),
  foreignKey({ name: 'artwork_changes_verified_by_fk', columns: [t.tenantId, t.verifiedBy], foreignColumns: [users.tenantId, users.id] }),
  index('artwork_changes_artwork_fk_idx').on(t.tenantId, t.artworkId),
  index('artwork_changes_order_fk_idx').on(t.tenantId, t.orderId),
  index('artwork_changes_raised_by_fk_idx').on(t.tenantId, t.raisedBy),
  index('artwork_changes_decided_by_fk_idx').on(t.tenantId, t.decidedBy),
  index('artwork_changes_verified_by_fk_idx').on(t.tenantId, t.verifiedBy),
]);
