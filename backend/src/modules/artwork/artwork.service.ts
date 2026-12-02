import { randomUUID } from 'node:crypto';
import { clearFingerprint, fingerprintApproved } from './artwork-fingerprint.service';
import { likeText } from '../../common/like';
import { Injectable } from '@nestjs/common';
import { and, asc, desc, eq, ilike, inArray, isNull, or, SQL, sql } from 'drizzle-orm';
import { qualified } from '../../db/sql-helpers';
import { dateRangeOf, idsOf, ListFilterQuery, localDayOf, oneOf, onLocalDays, STATUS_ALIASES, statusesOf } from '../../common/list-filters';
import { statusCountsOf, TabCounts } from '../../common/list-counts';
import { paged, Paging, parsePaging } from '../../common/paging';
import { sortOf } from '../../common/list-sort';
import { AuditService } from '../../core/audit/audit.service';
import { diff } from '../../core/audit/diff';
import { DocumentTypeRegistry } from '../../core/documents/document-types';
import { DocumentService } from '../../core/documents/documents.service';
import { nextStatus } from '../../core/documents/lifecycle';
import { DomainError } from '../../core/domain-error';
import { OutboxService } from '../../core/events/outbox.service';
import { SettingsService } from '../../core/settings/settings.service';
import { Ctx } from '../../db/db.service';
import { artworkDecisions, artworkReminders, artworks, artworkTokens, artworkVersions, clients, documents, ordersReceived, products, tenants, users } from '../../db/schema';
import { idOf, optionalText } from '../../common/fields';
import { ClientsService } from '../masters/clients.service';
import { ProductsService } from '../masters/products.service';
import { inScope, DataScope } from '../../core/authz/data-scope';
import { SobService } from '../sales/sob.service';
import { optionNamesById, optionsOffered, prepressChecksOf } from '../masters/process-option-views';
import { ARTWORK_MAX_REMINDERS, checkDesign, checkNvz, checkReminder, checkRevisions, hasDesign, MAX_REMINDERS, missingChecks, nextVersion, NVZ_OTHER, nvzSaid, nvzWords, recipientsOf, revisionOf, TokenKind } from './domain/artwork-rules';
import type { PrepressChecks } from '../../db/schema/artwork';
import { emailOf } from '../../common/fields';
import { linkPathOf, newSecret } from './domain/tokens';

export const AW = 'AW';
export const ARTWORK_LINK_DAYS = 'artwork.link_valid_days';
export const ARTWORK_PREPRESS_REQUIRED = 'artwork.prepress_required';
/** Business events a mailer sends from (the raw links are only in these and in the sender's answer) */
export const AW_SEND_LINK = 'AW.send_link';
export const AW_REMINDER = 'AW.reminder';
export const AW_DECISION = 'AW.decision';

export interface ArtworkInput {
  clientArtworkNumber?: string | null;
  /** The NVZ chosen: "No", areas (Master › Process Options › NVZ area: by id, or by name) and "Other" */
  nvz?: string[];
  otherNvz?: string | null;
  extraNotes?: string | null;
  comment?: string | null;
  correctionRevisions?: unknown[];
  artworkEmail?: string | null;
  viewerEmails?: string[];
  designerId?: string | null;
  reason?: string;
}

export interface DesignInput { driveLinks?: unknown; pages?: unknown; imageUrl?: unknown }
export interface SendInput extends DesignInput { attachmentRequired?: boolean; artworkEmail?: string | null; viewerEmails?: string[]; designerId?: string | null }
export interface InternalApprovalInput extends DesignInput { note?: string | null }

const FIELDS = ['clientArtworkNumber', 'nvzNone', 'nvzIds', 'otherNvz', 'extraNotes', 'comment', 'correctionRevisions', 'artworkEmail', 'viewerEmails', 'designerId'] as const;
const label = (s: string) => s.replace(/_/g, ' ');

/** What a link sent now is: who, which kind, where (raw token inside), until when */
export interface SentLink { email: string; kind: TokenKind; linkPath: string; expiresAt: string }

/** The ArtWork list's filters (the current app's ArtWork report's) */
export type ArtworkListQuery = ListFilterQuery & { clientId?: string; productId?: string; sobId?: string; orderId?: string; plantId?: string; categoryId?: string; paperTypeId?: string };
/** The ArtWork report's words for the statuses */
const ARTWORK_STATUS_ALIASES = { ...STATUS_ALIASES, need_correction: 'correction_required' };
/** The ArtWork list's tabs for its counts: its statuses (the ArtWork report's pending / approval_pending / approved / correction_required / rejected / deleted) */
export const ARTWORK_TABS = ['pending', 'approval_pending', 'approved', 'correction_required', 'rejected', 'cancelled'] as const;

/**
 * ArtWorks (doc type AW, A-{#} as the current app): the design approval of one SOB, made when the SOB is completed
 * (the order flow's hook), one open per SOB. The design goes out to the client as a version (Google Drive links, page
 * images), one link per recipient; the client decides on the latest one through the public approval page (see
 * ArtworkApprovalService), or we approve the final revision ourselves; a link withdrawn, an approval reverted or the
 * ArtWork cancelled are steps of their own. The design number and the order's figures are the order's (read here,
 * never copied). No email is sent here: business events carry what a mailer needs.
 */
/** The SOB's fields the approved design depends on: its size, the sides printed and their colours */
const PRINTING_FIELDS = ['sizeInMm', 'processSide', 'front', 'back'] as const;
const PRINTING_WORDS: Record<string, string> = { sizeInMm: 'size', processSide: 'sides printed', front: 'front printing', back: 'back printing' };

@Injectable()
export class ArtworkService {
  constructor(
    private readonly docs: DocumentService,
    private readonly types: DocumentTypeRegistry,
    private readonly audit: AuditService,
    private readonly outbox: OutboxService,
    private readonly settings: SettingsService,
    private readonly sobs: SobService,
    private readonly clients: ClientsService,
    private readonly products: ProductsService,
  ) {}

  /** The SOB's ArtWork, pending (called by the order flow when the SOB is completed; the order and SOB are locked) */
  async createForSob(ctx: Ctx, sobId: string) {
    const sob = await this.sobs.get(ctx, sobId);
    const open = (await this.docs.openSuccessors(ctx, sobId)).filter((f) => f.docType === AW);
    if (open.length) throw new DomainError(`${sob.number} already has ${open[0].label}`, 409);
    const id = randomUUID();
    const { number } = await this.docs.register(ctx, { id, docType: AW, companyId: sob.companyId, plantId: sob.plantId, from: { id: sobId, relation: 'designed_as' } });
    await ctx.tx.insert(artworks).values({ id, tenantId: ctx.tenantId, companyId: sob.companyId, plantId: sob.plantId, sobId, orderId: sob.orderId, createdBy: ctx.userId });
    // The product master keeps the design number this ArtWork goes by: the order's, else the ArtWork's own
    await this.products.followDesignNumber(ctx, sob.order.productId, sob.order.artworkNumber || number, `ArtWork ${number}`);
    return this.get(ctx, id);
  }

  /** A new ArtWork for a completed SOB that has none open (its earlier one was cancelled) */
  async create(ctx: Ctx, sobId: string) {
    const { sob } = await this.sobs.locked(ctx, sobId);
    if (sob.status !== 'complete') throw new DomainError(`${sob.number} is ${label(sob.status)}: its ArtWork is made when it is complete`, 409);
    return this.createForSob(ctx, sobId);
  }

  /** The ArtWork's row, its document, its entries (oldest first, each with whether it is decided) */
  private async state(ctx: Ctx, id: string) {
    const [row] = await ctx.tx.select().from(artworks).where(eq(artworks.id, id)).limit(1);
    if (!row) throw new DomainError('ArtWork not found', 404);
    const doc = await this.docs.get(ctx, id);
    const decided = new Set((await ctx.tx.select({ versionId: artworkDecisions.versionId }).from(artworkDecisions).where(eq(artworkDecisions.artworkId, id))).map((d) => d.versionId));
    const entries = (await ctx.tx.select().from(artworkVersions).where(eq(artworkVersions.artworkId, id)).orderBy(asc(artworkVersions.entryNo)))
      .map((e) => ({ ...e, decided: decided.has(e.id) }));
    return { row, doc, entries, latest: entries.at(-1) ?? null };
  }

  /** Steps on an ArtWork are taken one at a time: its row locked */
  private async locked(ctx: Ctx, id: string) {
    const res = await ctx.tx.execute(sql`select id from artworks where id = ${id} for update`);
    if (!res.rows.length) throw new DomainError('ArtWork not found', 404);
    return this.state(ctx, id);
  }

  /** Refused now, before anything is written, when the lifecycle does not allow the step from its status */
  private allowed(st: Awaited<ReturnType<ArtworkService['state']>>, action: string) {
    nextStatus(this.types.get(AW).lifecycle, st.doc.status, action, st.doc.label);
  }

  private async tenantCode(ctx: Ctx) {
    const [t] = await ctx.tx.select({ code: tenants.code }).from(tenants).where(eq(tenants.id, ctx.tenantId)).limit(1);
    return t.code;
  }

  private async checkUsers(ctx: Ctx, ids: (string | null)[], what: string) {
    const wanted = [...new Set(ids.filter((x): x is string => !!x))];
    if (!wanted.length) return;
    const found = new Set((await ctx.tx.select({ id: users.id }).from(users).where(inArray(users.id, wanted))).map((u) => u.id));
    const missing = wanted.find((u) => !found.has(u));
    if (missing) throw new DomainError(`${what}: there is no user ${missing}`, 422);
  }

  private emailsOf(value: unknown, what: string): string[] {
    if (!Array.isArray(value)) throw new DomainError(`${what} are a list of emails`, 422);
    return [...new Set(value.map((v, i) => emailOf(v, `${what} ${i + 1}`)).filter((v): v is string => !!v))];
  }

  private designerOf(value: unknown): string | null {
    return value === null || value === '' ? null : idOf(value, 'designer');
  }

  /** The details: the client's design code, NVZ, notes, the designers' revisions, who the next link goes to */
  async update(ctx: Ctx, id: string, input: ArtworkInput) {
    const { row, doc } = await this.locked(ctx, id);
    if (doc.status === 'cancelled') throw new DomainError(`${doc.label} is cancelled`, 409);
    const after: Record<(typeof FIELDS)[number], unknown> = { ...row };
    if (input.clientArtworkNumber !== undefined) after.clientArtworkNumber = optionalText(input.clientArtworkNumber, 'The client\'s artwork number', 50);
    if (input.nvz !== undefined || input.otherNvz !== undefined) {
      // The areas: Master › Process Options › NVZ area's active ones, and those it already has
      const areas = await optionsOffered(ctx, 'nvz', row.nvzIds);
      const raw = input.nvz === undefined ? nvzWords(row, (a) => a) : input.nvz;
      // Other NVZ goes with "Other": cleared when Other is taken off and no text is given
      const other = input.otherNvz !== undefined ? input.otherNvz : Array.isArray(raw) && raw.some((v) => String(v).trim().toLowerCase() === NVZ_OTHER.toLowerCase()) ? row.otherNvz : null;
      const checked = checkNvz(raw, other, areas);
      Object.assign(after, checked);
      if (doc.status === 'approved' && diff(row, after, ['nvzNone', 'nvzIds', 'otherNvz']).length) throw new DomainError(`${doc.label} is approved: its NVZ can't change (revert the approval first)`, 409);
    }
    if (input.extraNotes !== undefined) after.extraNotes = optionalText(input.extraNotes, 'Extra notes', 500);
    if (input.comment !== undefined) after.comment = optionalText(input.comment, 'Comment', 1000);
    if (input.correctionRevisions !== undefined) {
      const revisions = checkRevisions(input.correctionRevisions);
      await this.checkUsers(ctx, revisions.map((r) => r.designerId), 'The revisions\' designer');
      after.correctionRevisions = revisions;
    }
    if (input.artworkEmail !== undefined) after.artworkEmail = emailOf(input.artworkEmail, 'artwork email');
    if (input.viewerEmails !== undefined) after.viewerEmails = this.emailsOf(input.viewerEmails, 'Viewer emails');
    if (input.designerId !== undefined) {
      after.designerId = this.designerOf(input.designerId);
      await this.checkUsers(ctx, [after.designerId as string | null], 'The designer');
    }
    const changes = diff(row, after, [...FIELDS]);
    if (!changes.length) return this.get(ctx, id);
    await ctx.tx.update(artworks).set({ ...Object.fromEntries(FIELDS.map((f) => [f, after[f]])), updatedAt: new Date() }).where(eq(artworks.id, id));
    await this.audit.record(ctx, { docType: AW, docId: id, action: 'update', changes, reason: optionalText(input.reason, 'Reason') });
    return this.get(ctx, id);
  }

  /**
   * Send the design to the client (the current app's Send Link): a new entry (version + 1 once the latest has a
   * decision, else another entry of the same version), one link per recipient (client, artwork email, viewers) valid
   * for the company's days, then waiting for the client (approval pending). Sent again while waiting: the earlier
   * link is withdrawn first. The links come back to the sender and in the event; only their hashes are kept.
   */
  async sendLink(ctx: Ctx, id: string, input: SendInput) {
    let st = await this.locked(ctx, id);
    if (st.doc.status === 'approval_pending') {
      await this.withdrawLocked(ctx, st, 'Sent again: the earlier link is withdrawn');
      st = await this.state(ctx, id);
    }
    this.allowed(st, 'send');
    const { row, doc, entries, latest } = st;
    if (!nvzSaid(row)) throw new DomainError(`${doc.label} needs its NVZ before the design goes out`, 422);
    await this.assertChecked(ctx, row, doc.label);
    const design = checkDesign(input);
    if (!design.driveLinks.length && !design.pages.length) throw new DomainError('Give the design: its Google Drive links or page images', 422);
    if (input.attachmentRequired !== undefined && typeof input.attachmentRequired !== 'boolean') throw new DomainError('attachmentRequired is true or false', 422);
    const artworkEmail = input.artworkEmail === undefined ? row.artworkEmail : emailOf(input.artworkEmail, 'artwork email');
    const viewerEmails = input.viewerEmails === undefined ? row.viewerEmails : this.emailsOf(input.viewerEmails, 'Viewer emails');
    const designerId = input.designerId === undefined ? row.designerId ?? ctx.userId : this.designerOf(input.designerId);
    await this.checkUsers(ctx, [designerId], 'The designer');
    const sob = await this.sobs.get(ctx, row.sobId);
    const client = await this.clients.get(ctx, sob.order.clientId);
    const recipients = recipientsOf({ clientEmail: client.email, artworkEmail, viewerEmails });

    const versionNumber = nextVersion(latest);
    const entryNo = entries.length + 1;
    const [entry] = await ctx.tx.insert(artworkVersions).values({
      tenantId: ctx.tenantId, artworkId: id, entryNo, versionNumber, kind: 'sent', ...design, prepressChecks: row.prepressChecks, attachmentRequired: input.attachmentRequired ?? false, designerId, createdBy: ctx.userId,
    }).returning({ id: artworkVersions.id });
    const { value: days } = await this.settings.get<number>(ctx, ARTWORK_LINK_DAYS, { companyId: row.companyId, plantId: row.plantId });
    const expiresAt = new Date(Date.now() + days * 864e5);
    const issued = recipients.map((r) => ({ ...r, secret: newSecret() }));
    await ctx.tx.insert(artworkTokens).values(issued.map((r) => ({ tenantId: ctx.tenantId, artworkId: id, versionId: entry.id, kind: r.kind, email: r.email, tokenHash: r.secret.hash, expiresAt })));
    const after = { ...row, currentVersion: versionNumber, artworkEmail, viewerEmails, designerId };
    await ctx.tx.update(artworks).set({ currentVersion: versionNumber, artworkEmail, viewerEmails, designerId, prepressChecks: {}, updatedAt: new Date() }).where(eq(artworks.id, id));
    await this.audit.record(ctx, {
      docType: AW, docId: id, action: 'update',
      changes: [...diff(row, after, ['currentVersion', 'artworkEmail', 'viewerEmails', 'designerId']), { field: 'sent', from: null, to: { version: versionNumber, entryNo, recipients: recipients.map((r) => `${r.email} (${r.kind})`) } }],
    });
    await this.docs.transition(ctx, { id, action: 'send' });

    const code = await this.tenantCode(ctx);
    const links: SentLink[] = issued.map((r) => ({ email: r.email, kind: r.kind, linkPath: linkPathOf(code, r.secret.raw, id), expiresAt: expiresAt.toISOString() }));
    await this.outbox.publish(ctx, {
      type: AW_SEND_LINK, docType: AW, docId: id,
      payload: {
        number: doc.label, version: versionNumber, entryNo, versionId: entry.id, artworkNumber: sob.order.artworkNumber, clientName: sob.order.clientName, productName: sob.order.productName,
        ...design, attachmentRequired: input.attachmentRequired ?? false, recipients: links, notifyInternal: true,
      },
    });
    return { artwork: await this.get(ctx, id), links };
  }

  /**
   * Reminders 1 to 5, in order, while the client has not decided on the version sent (the current app's reminders;
   * a new entry starts again at 1). Each recipient's link is replaced by a new one, bound to the device the old one
   * was, valid again for the company's days; the old one stops working.
   */
  /** How many reminders a version may get (setting artwork.max_reminders) */
  private async maxReminders(ctx: Ctx, row: { companyId: string; plantId: string }) {
    return (await this.settings.get<number>(ctx, ARTWORK_MAX_REMINDERS, { companyId: row.companyId, plantId: row.plantId })).value ?? MAX_REMINDERS;
  }

  async sendReminder(ctx: Ctx, id: string, input: { reminderNo?: unknown }) {
    const { row, doc, latest } = await this.locked(ctx, id);
    if (doc.status !== 'approval_pending' || !latest || latest.kind !== 'sent' || latest.decided) {
      throw new DomainError(`Reminders go only while ${doc.label} waits for the client's decision on the version sent (it is ${label(doc.status)})`, 409);
    }
    const sent = (await ctx.tx.select({ n: artworkReminders.reminderNo }).from(artworkReminders).where(eq(artworkReminders.versionId, latest.id))).map((r) => r.n);
    const most = await this.maxReminders(ctx, row);
    if (sent.length >= most) throw new DomainError(`All ${most} reminders have been sent for version ${latest.versionNumber}`, 409);
    const n = checkReminder(input.reminderNo ?? sent.length + 1, sent, most);
    const live = await ctx.tx.select().from(artworkTokens).where(and(eq(artworkTokens.versionId, latest.id), isNull(artworkTokens.revokedAt))).orderBy(asc(artworkTokens.createdAt));
    const { value: days } = await this.settings.get<number>(ctx, ARTWORK_LINK_DAYS, { companyId: row.companyId, plantId: row.plantId });
    const expiresAt = new Date(Date.now() + days * 864e5);
    const code = await this.tenantCode(ctx);
    const links: SentLink[] = [];
    for (const old of live) {
      const secret = newSecret();
      const [made] = await ctx.tx.insert(artworkTokens).values({
        tenantId: ctx.tenantId, artworkId: id, versionId: latest.id, kind: old.kind, email: old.email, tokenHash: secret.hash, expiresAt, deviceHash: old.deviceHash, deviceBoundAt: old.deviceBoundAt,
      }).returning({ id: artworkTokens.id });
      await ctx.tx.update(artworkTokens).set({ revokedAt: new Date(), revokedReason: 'replaced', replacedById: made.id }).where(eq(artworkTokens.id, old.id));
      links.push({ email: old.email, kind: old.kind as TokenKind, linkPath: linkPathOf(code, secret.raw, id), expiresAt: expiresAt.toISOString() });
    }
    await ctx.tx.insert(artworkReminders).values({ tenantId: ctx.tenantId, artworkId: id, versionId: latest.id, reminderNo: n, recipients: links.map((l) => l.email), sentBy: ctx.userId });
    await ctx.tx.update(artworks).set({ updatedAt: new Date() }).where(eq(artworks.id, id));
    await this.audit.record(ctx, { docType: AW, docId: id, action: 'update', changes: [{ field: 'reminder', from: sent.length ? Math.max(...sent) : null, to: n }] });
    const sob = await this.sobs.get(ctx, row.sobId);
    await this.outbox.publish(ctx, {
      type: AW_REMINDER, docType: AW, docId: id,
      payload: {
        number: doc.label, version: latest.versionNumber, entryNo: latest.entryNo, versionId: latest.id, reminderNo: n, artworkNumber: sob.order.artworkNumber,
        clientName: sob.order.clientName, productName: sob.order.productName, sentAt: latest.createdAt.toISOString(), recipients: links, notifyInternal: true,
      },
    });
    return { artwork: await this.get(ctx, id), reminderNo: n, links };
  }

  /**
   * Approved by us as the final revision, without the client (the current app's Mark as Final Revision while not
   * sent): from pending or after a correction; the NVZ said and the final design given; kept as its own entry
   */
  async approveInternal(ctx: Ctx, id: string, input: InternalApprovalInput) {
    const st = await this.locked(ctx, id);
    this.allowed(st, 'approve_internal');
    const { row, doc, entries, latest } = st;
    if (!nvzSaid(row)) throw new DomainError(`${doc.label} needs its NVZ before it is approved`, 422);
    await this.assertChecked(ctx, row, doc.label);
    const design = checkDesign(input);
    if (!hasDesign(design)) throw new DomainError('Give the final design: its image, Google Drive links or page images', 422);
    const note = optionalText(input.note, 'Note', 500);
    const versionNumber = nextVersion(latest);
    const entryNo = entries.length + 1;
    const [entry] = await ctx.tx.insert(artworkVersions).values({
      tenantId: ctx.tenantId, artworkId: id, entryNo, versionNumber, kind: 'internal', ...design, prepressChecks: row.prepressChecks, designerId: row.designerId, note, createdBy: ctx.userId,
    }).returning({ id: artworkVersions.id });
    await ctx.tx.insert(artworkDecisions).values({ tenantId: ctx.tenantId, artworkId: id, versionId: entry.id, decision: 'approved', notes: note, decidedBy: ctx.userId });
    await ctx.tx.update(artworks).set({ currentVersion: versionNumber, approvedAt: new Date(), prepressChecks: {}, updatedAt: new Date() }).where(eq(artworks.id, id));
    await this.audit.record(ctx, {
      docType: AW, docId: id, action: 'update',
      changes: [...diff(row, { ...row, currentVersion: versionNumber }, ['currentVersion']), { field: 'approvedInternally', from: null, to: { version: versionNumber, entryNo } }],
    });
    await this.docs.transition(ctx, { id, action: 'approve_internal', reason: note ?? undefined });
    await fingerprintApproved(ctx, id, entry.id);
    return this.get(ctx, id);
  }

  /** With the setting on, a design goes out only with every prepress check done */
  private async assertChecked(ctx: Ctx, row: { companyId: string; plantId: string; prepressChecks: PrepressChecks }, label: string) {
    const { value } = await this.settings.get<boolean>(ctx, ARTWORK_PREPRESS_REQUIRED, { companyId: row.companyId, plantId: row.plantId });
    const missing = missingChecks(row.prepressChecks, await prepressChecksOf(ctx));
    if (value && missing.length) throw new DomainError(`${label} needs its prepress checks first: ${missing.join(', ')}`, 422);
  }

  /** The design being prepared: which checks are done, who and when. They start fresh with each new version */
  async setChecks(ctx: Ctx, id: string, input: { checks?: Record<string, unknown> }) {
    const { row, doc } = await this.locked(ctx, id);
    if (!['pending', 'correction_required', 'rejected'].includes(doc.status)) throw new DomainError(`${doc.label} is ${label(doc.status)}: checks are for a design being prepared`, 409);
    const given = input.checks ?? {};
    // A check of the list, or one done before it was taken off (it may be cleared)
    const checks = await prepressChecksOf(ctx);
    const unknown = Object.keys(given).filter((k) => !checks.some((c) => c.key === k) && !(given[k] === false && row.prepressChecks[k]));
    if (unknown.length) throw new DomainError(`Not a prepress check: ${unknown.join(', ')}`, 422);
    const after: PrepressChecks = { ...row.prepressChecks };
    for (const [k, on] of Object.entries(given)) {
      if (on === true && !after[k]) after[k] = { by: ctx.userId ?? null, at: new Date().toISOString() };
      if (on === false) delete after[k];
    }
    await ctx.tx.update(artworks).set({ prepressChecks: after, updatedAt: new Date() }).where(eq(artworks.id, id));
    await this.audit.record(ctx, { docType: AW, docId: id, action: 'update', changes: [{ field: 'prepressChecks', from: Object.keys(row.prepressChecks), to: Object.keys(after) }] });
    return this.prepress(ctx, id);
  }

  /** The checks as a list, whether they are required, and the revision in use: the approved one, kept for the production plan */
  async prepress(ctx: Ctx, id: string) {
    const { row, doc, entries } = await this.state(ctx, id);
    const { value: required } = await this.settings.get<boolean>(ctx, ARTWORK_PREPRESS_REQUIRED, { companyId: row.companyId, plantId: row.plantId });
    const people = new Map((await ctx.tx.select({ id: users.id, name: users.name }).from(users)).map((u) => [u.id, u.name]));
    const checks = await prepressChecksOf(ctx);
    const list = (done: PrepressChecks) => checks.map(({ key, label: words }) => ({ key, label: words, done: !!done[key], by: done[key]?.by ? people.get(done[key].by as string) ?? null : null, at: done[key]?.at ?? null }));
    return {
      status: doc.status, required, revision: revisionOf(row.currentVersion), approvedRevision: doc.status === 'approved' ? revisionOf(row.currentVersion) : null, checks: list(row.prepressChecks),
      revisions: entries.map((e) => ({ revision: revisionOf(e.versionNumber), entryNo: e.entryNo, kind: e.kind, at: e.createdAt, checks: list(e.prepressChecks).filter((c) => c.done).map((c) => c.label) })),
    };
  }

  private async revoke(ctx: Ctx, where: SQL, reason: string) {
    await ctx.tx.update(artworkTokens).set({ revokedAt: new Date(), revokedReason: reason }).where(and(where, isNull(artworkTokens.revokedAt)));
  }

  private async withdrawLocked(ctx: Ctx, st: Awaited<ReturnType<ArtworkService['state']>>, reason: string) {
    await this.docs.transition(ctx, { id: st.row.id, action: 'withdraw', reason });
    if (st.latest) await this.revoke(ctx, eq(artworkTokens.versionId, st.latest.id), 'withdrawn');
    await ctx.tx.update(artworks).set({ updatedAt: new Date() }).where(eq(artworks.id, st.row.id));
  }

  /** The link sent is withdrawn (the current app's cancel approval while waiting): back to pending, its links stop */
  async withdraw(ctx: Ctx, id: string, reason: string) {
    await this.withdrawLocked(ctx, await this.locked(ctx, id), reason);
    return this.get(ctx, id);
  }

  /**
   * The SOB's printing changed after its design was approved (owner 2026-11-09, the ERP check: the client approved the
   * design for that size and those colours): its approved ArtWork goes back for approval, saying why. One on an open Job
   * Sheet stays approved: that sheet's Job Card follows the SOB change, and the sheet is reopened to take the design back
   */
  async afterSobChanged(ctx: Ctx, e: { sobId: string; sobNumber: string; fields: string[] }) {
    const printing = e.fields.filter((f) => (PRINTING_FIELDS as readonly string[]).includes(f));
    if (!printing.length) return;
    const approved = (await this.docs.flow(ctx, e.sobId)).filter((f) => f.depth === 1 && f.docType === AW && f.status === 'approved');
    for (const aw of approved) {
      if ((await this.docs.openSuccessors(ctx, aw.id)).length) continue;
      await this.locked(ctx, aw.id);
      await this.docs.transition(ctx, { id: aw.id, action: 'spec_changed', reason: `${e.sobNumber} changed its ${printing.map((f) => PRINTING_WORDS[f]).join(', ')}: approve the design again` });
      await ctx.tx.update(artworks).set({ approvedAt: null, updatedAt: new Date() }).where(eq(artworks.id, aw.id));
      await clearFingerprint(ctx, aw.id);
    }
  }

  /** An approval taken back (the current app's revert / cancel approval of an approved one): waiting again, decisions kept */
  async revert(ctx: Ctx, id: string, reason: string) {
    await this.locked(ctx, id);
    await this.docs.transition(ctx, { id, action: 'revert', reason });
    await ctx.tx.update(artworks).set({ approvedAt: null, updatedAt: new Date() }).where(eq(artworks.id, id));
    await clearFingerprint(ctx, id);
    return this.get(ctx, id);
  }

  /** Cancelled with a reason while nothing made from it is open (its Job Sheets cancelled first); every link stops */
  async cancel(ctx: Ctx, id: string, reason: string) {
    await this.locked(ctx, id);
    await this.docs.transition(ctx, { id, action: 'cancel', reason });
    await this.revoke(ctx, eq(artworkTokens.artworkId, id), 'cancelled');
    await ctx.tx.update(artworks).set({ cancelReason: reason.trim(), updatedAt: new Date() }).where(eq(artworks.id, id));
    return this.get(ctx, id);
  }

  /**
   * A cancelled ArtWork restored (the Cancelled Records' Restore): only while its SOB is not cancelled and has no other
   * open ArtWork; back to the status it had, but one that was waiting for the client comes back pending (its links
   * stay withdrawn: send it again); its cancel reason taken off
   */
  async restore(ctx: Ctx, id: string, reason?: string) {
    const { row, doc } = await this.locked(ctx, id);
    const sob = await this.docs.get(ctx, row.sobId);
    if (sob.status === 'cancelled') throw new DomainError(`Restore ${sob.label} first: ${doc.label} is made from it`, 409);
    const open = (await this.docs.openSuccessors(ctx, row.sobId)).filter((f) => f.docType === AW && f.id !== id);
    if (open.length) throw new DomainError(`${sob.label} already has ${open[0].label} open: an SOB has one open ArtWork`, 409);
    await this.docs.restore(ctx, { id, reason: optionalText(reason, 'Reason') ?? 'Restored from Cancelled Records', to: (before) => (before === 'approval_pending' ? 'pending' : before) });
    await ctx.tx.update(artworks).set({ cancelReason: null, updatedAt: new Date() }).where(eq(artworks.id, id));
    return this.get(ctx, id);
  }

  /** The open ArtWork of an SOB (null: none, or only cancelled ones); the Job Sheet reads its status (approved) */
  async openOfSob(ctx: Ctx, sobId: string) {
    const rows = await ctx.tx.select({ id: artworks.id }).from(artworks).innerJoin(documents, eq(documents.id, artworks.id))
      .where(and(eq(artworks.sobId, sobId), sql`${documents.status} <> 'cancelled'`)).limit(1);
    return rows.length ? this.get(ctx, rows[0].id) : null;
  }

  /** The ArtWork with its SOB and order (their figures are theirs), every entry with its links, decision and reminders, and its flow. Reads only */
  async get(ctx: Ctx, id: string) {
    const [a] = await this.getMany(ctx, [id]);
    if (!a) throw new DomainError('ArtWork not found', 404);
    return { ...a, flow: await this.docs.flow(ctx, id) };
  }

  /**
   * Several ArtWorks as get() gives each but their flow (in the order of `ids`; ids of no ArtWork are left out): heads,
   * entries, links, decisions, reminders, SOBs and NVZ names read once for a whole list page
   */
  async getMany(ctx: Ctx, ids: string[]) {
    const wanted = [...new Set(ids)];
    if (!wanted.length) return [];
    const heads = await ctx.tx.select().from(artworks).where(inArray(artworks.id, wanted));
    const docRows = await ctx.tx.select({ id: documents.id, docType: documents.docType, number: documents.number, status: documents.status }).from(documents).where(inArray(documents.id, wanted));
    const allDecisions = await ctx.tx.select().from(artworkDecisions).where(inArray(artworkDecisions.artworkId, wanted));
    const allEntries = await ctx.tx.select().from(artworkVersions).where(inArray(artworkVersions.artworkId, wanted)).orderBy(asc(artworkVersions.entryNo));
    const allTokens = await ctx.tx.select().from(artworkTokens).where(inArray(artworkTokens.artworkId, wanted)).orderBy(asc(artworkTokens.createdAt));
    const allReminders = await ctx.tx.select().from(artworkReminders).where(inArray(artworkReminders.artworkId, wanted)).orderBy(asc(artworkReminders.reminderNo));
    const sobs = await this.sobs.getMany(ctx, heads.map((h) => h.sobId));
    // Their NVZ in words, the areas named as the master has them now
    const areaNames = await optionNamesById(ctx, heads.flatMap((h) => h.nvzIds));
    // The reminders a version may get: the setting read once per company and plant
    const mostOf = new Map<string, number>();
    for (const h of heads) {
      const key = `${h.companyId}:${h.plantId}`;
      if (!mostOf.has(key)) mostOf.set(key, await this.maxReminders(ctx, h));
    }
    return ids.flatMap((id) => {
      const row = heads.find((h) => h.id === id);
      const d = docRows.find((x) => x.id === id);
      const sob = row && sobs.find((s) => s.id === row.sobId);
      if (!row || !d || !sob) return [];
      const doc = { label: this.docs.labelOf(d.docType, d.number), status: d.status };
      const decisions = allDecisions.filter((x) => x.artworkId === id);
      const decided = new Set(decisions.map((x) => x.versionId));
      const entries = allEntries.filter((e) => e.artworkId === id).map((e) => ({ ...e, decided: decided.has(e.id) }));
      const latest = entries.at(-1) ?? null;
      const tokens = allTokens.filter((tk) => tk.artworkId === id);
      const reminders = allReminders.filter((r) => r.artworkId === id);
      return [this.shapeOf(row, doc, entries, latest, sob, tokens, decisions, reminders, mostOf.get(`${row.companyId}:${row.plantId}`) ?? MAX_REMINDERS, areaNames)];
    });
  }

  /** One ArtWork as get() gives it (but its flow), from what getMany read */
  private shapeOf(
    row: typeof artworks.$inferSelect, doc: { label: string; status: string }, entries: (typeof artworkVersions.$inferSelect & { decided: boolean })[],
    latest: (typeof artworkVersions.$inferSelect & { decided: boolean }) | null, sob: Awaited<ReturnType<SobService['getMany']>>[number],
    tokens: (typeof artworkTokens.$inferSelect)[], decisions: (typeof artworkDecisions.$inferSelect)[], reminders: (typeof artworkReminders.$inferSelect)[],
    most: number, areaNames: Map<string, string>,
  ) {
    const { tenantId: _t, ...rest } = row;
    const { order } = sob;
    const latestReminders = latest ? reminders.filter((r) => r.versionId === latest.id).length : 0;
    const waiting = doc.status === 'approval_pending' && !!latest && latest.kind === 'sent' && !latest.decided;
    return {
      ...rest, nvz: nvzWords(row, (a) => areaNames.get(a) ?? a), number: doc.label, status: doc.status,
      sob: { id: sob.id, number: sob.number, status: sob.status, sizeInMm: sob.sizeInMm, boxStyle: sob.boxStyle, processSide: sob.processSide },
      order: {
        id: order.id, number: order.number, status: order.status, clientId: order.clientId, clientName: order.clientName, productId: order.productId, productName: order.productName,
        artworkKind: order.artworkKind, artworkNumber: order.artworkNumber, quantity: order.quantity, gsm: order.gsm, poNo: order.poNo, batches: order.batches,
      },
      versions: entries.map((e) => {
        const d = decisions.find((x) => x.versionId === e.id);
        const { tenantId: _et, artworkId: _ea, decided: _ed, ...entry } = e;
        return {
          ...entry, latest: e.id === latest?.id,
          links: tokens.filter((tk) => tk.versionId === e.id).map((tk) => ({
            id: tk.id, kind: tk.kind, email: tk.email, expiresAt: tk.expiresAt, opened: !!tk.deviceBoundAt, openedAt: tk.deviceBoundAt, revokedAt: tk.revokedAt, revokedReason: tk.revokedReason,
          })),
          decision: d ? { decision: d.decision, email: d.email, clientName: d.clientName, notes: d.notes, annotations: d.annotations, attachmentUrl: d.attachmentUrl, decidedBy: d.decidedBy, decidedAt: d.decidedAt } : null,
          reminders: reminders.filter((r) => r.versionId === e.id).map((r) => ({ reminderNo: r.reminderNo, recipients: r.recipients, sentBy: r.sentBy, sentAt: r.sentAt })),
        };
      }),
      nextReminder: waiting && latestReminders < most ? latestReminders + 1 : null,
      maxReminders: most,
    };
  }

  /**
   * The ArtWorks: searched, and filtered as the current app's ArtWork report (the days they were made on, status:
   * pending / approval_pending / approved / correction_required / rejected / cancelled, the report's need_correction
   * and deleted too), by client, product, SOB, order or plant
   */
  async list(ctx: Ctx, query: ArtworkListQuery, scope: DataScope = 'all', paging: Paging = parsePaging(query)) {
    const { common, sobNo, orderNo } = this.listConditions(query, scope);
    const where = and(common, oneOf(documents.status, statusesOf(query.status, ARTWORK_STATUS_ALIASES)));
    const rows = await ctx.tx.select({
      id: artworks.id, number: documents.number, status: documents.status, sobId: artworks.sobId, sobNumber: sql<string>`${sobNo}`, orderId: artworks.orderId, orderNumber: sql<string>`${orderNo}`,
      artworkNumber: ordersReceived.artworkNumber, clientArtworkNumber: artworks.clientArtworkNumber, clientName: clients.name, productName: products.name, quantity: ordersReceived.quantity,
      artworkKind: ordersReceived.artworkKind, sentAt: sql<string | null>`(select max(v.created_at) from artwork_versions v where v.artwork_id = ${qualified(artworks.id)} and v.kind = 'sent')`,
      currentVersion: artworks.currentVersion, approvedAt: artworks.approvedAt, createdAt: artworks.createdAt, createdOn: localDayOf(artworks.createdAt, artworks.companyId),
      categoryName: sql<string>`(select c.name from categories c where c.id = ${qualified(ordersReceived.categoryId)})`, plantId: artworks.plantId,
      // The ArtWork list's date (its order's) and its approval marks: its last entry's kind (an internal one on an
      // approved ArtWork is its final revision, marked by us) and how many correction revisions it has
      orderDate: ordersReceived.orderDate,
      latestKind: sql<string | null>`(select v.kind from artwork_versions v where v.artwork_id = ${qualified(artworks.id)} order by v.entry_no desc limit 1)`,
      corrections: sql<number>`jsonb_array_length(${artworks.correctionRevisions})::int`,
    }).from(artworks).innerJoin(documents, eq(documents.id, artworks.id)).innerJoin(ordersReceived, eq(ordersReceived.id, artworks.orderId))
      .innerJoin(clients, eq(clients.id, ordersReceived.clientId)).innerJoin(products, eq(products.id, ordersReceived.productId))
      .where(where).orderBy(...sortOf(query.sort, { number: documents.number, client: clients.name, product: products.name, version: artworks.currentVersion, sob: sobNo, status: documents.status, sentAt: sql`(select max(v.created_at) from artwork_versions v where v.artwork_id = ${qualified(artworks.id)} and v.kind = 'sent')` },
        [desc(documents.createdAt)])).limit(paging.limit).offset(paging.offset);
    const [{ total }] = await ctx.tx.select({ total: sql<number>`count(*)::int` }).from(artworks).innerJoin(documents, eq(documents.id, artworks.id))
      .innerJoin(ordersReceived, eq(ordersReceived.id, artworks.orderId)).innerJoin(clients, eq(clients.id, ordersReceived.clientId))
      .innerJoin(products, eq(products.id, ordersReceived.productId)).where(where);
    return paged(rows, total, paging);
  }

  /** The list's counts per status (GET /admin/art-work/counts): the same query but its status */
  async counts(ctx: Ctx, query: ArtworkListQuery, scope: DataScope = 'all'): Promise<TabCounts> {
    const rows = await ctx.tx.select({ status: documents.status, n: sql<number>`count(*)::int` }).from(artworks).innerJoin(documents, eq(documents.id, artworks.id))
      .innerJoin(ordersReceived, eq(ordersReceived.id, artworks.orderId)).innerJoin(clients, eq(clients.id, ordersReceived.clientId))
      .innerJoin(products, eq(products.id, ordersReceived.productId)).where(this.listConditions(query, scope).common).groupBy(documents.status);
    return statusCountsOf(rows, ARTWORK_TABS);
  }

  /** The list's conditions but its status */
  private listConditions(query: ArtworkListQuery, scope: DataScope) {
    const q = typeof query.q === 'string' ? query.q.trim() : '';
    const sobNo = sql`(select number from documents sd where sd.id = ${qualified(artworks.sobId)})`;
    const orderNo = sql`(select number from documents od where od.id = ${qualified(artworks.orderId)})`;
    const common = and(
      inScope(scope, artworks.companyId, artworks.plantId),
      oneOf(ordersReceived.clientId, idsOf(query.clientId, 'client')),
      oneOf(ordersReceived.productId, idsOf(query.productId, 'product')),
      oneOf(artworks.sobId, idsOf(query.sobId, 'SOB')),
      oneOf(artworks.orderId, idsOf(query.orderId, 'order')),
      oneOf(artworks.plantId, idsOf(query.plantId, 'plant')),
      oneOf(ordersReceived.categoryId, idsOf(query.categoryId, 'category')),
      oneOf(ordersReceived.paperTypeId, idsOf(query.paperTypeId, 'paper type')),
      onLocalDays(artworks.createdAt, artworks.companyId, dateRangeOf(query)),
      q ? or(ilike(documents.number, likeText(q)), sql`${sobNo} ilike ${likeText(q)}`, sql`${orderNo} ilike ${likeText(q)}`, ilike(ordersReceived.artworkNumber, likeText(q)),
        ilike(artworks.clientArtworkNumber, likeText(q)), ilike(clients.name, likeText(q)), ilike(products.name, likeText(q))) : undefined,
    );
    return { common, sobNo, orderNo };
  }
}
