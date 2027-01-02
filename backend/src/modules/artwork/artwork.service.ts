import { randomUUID } from 'node:crypto';
import { clearFingerprint, fingerprintApproved, fingerprintProblems } from './artwork-fingerprint.service';
import { likeText } from '../../common/like';
import { DATE_FORMATS, looksLikeDate } from '../sales/domain/list-search';
import { Injectable } from '@nestjs/common';
import { and, asc, desc, eq, ilike, inArray, isNull, or, SQL, sql, type AnyColumn } from 'drizzle-orm';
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
import { artworkChanges, artworkDecisions, artworkReminders, artworks, artworkTokens, artworkVersions, clients, documents, items, ordersReceived, outboxEvents, paperTypes, products, tenants, users } from '../../db/schema';
import { idOf, optionalText } from '../../common/fields';
import { ClientsService } from '../masters/clients.service';
import { ProductsService } from '../masters/products.service';
import { inScope, DataScope } from '../../core/authz/data-scope';
import { SobService } from '../sales/sob.service';
import { OrdersService } from '../sales/orders.service';
import { isOpen } from '../../core/documents/lifecycle';
import { TOOL_KINDS, type ToolKind } from '../masters/domain/production-masters';
import { optionNamesById, optionsOffered, prepressChecksOf } from '../masters/process-option-views';
import { ARTWORK_MAX_REMINDERS, checkDesign, checkNvz, checkReminder, checkRevisions, hasDesign, linkExpiry, MAX_REMINDERS, missingChecks, nextVersion, NVZ_OTHER, nvzSaid, nvzWords, recipientsOf, repeatChanges, RepeatSpec, revisionOf, TokenKind, CHANGE_CAUSES, changeCauseOf, changeLabel, changeTextOf } from './domain/artwork-rules';
import type { ArtworkChangeImpact } from '../../db/schema/artwork';
import type { PrepressChecks } from '../../db/schema/artwork';
import { emailOf } from '../../common/fields';
import { hashOf, linkPathOf, newSecret } from './domain/tokens';

/** What a design change is about: the job made from it, its tooling on the way, what is at a job worker or sent (not its stock papers) */
const AFFECTED = new Set(['JS', 'JP', 'WO', 'JWO', 'MR', 'PS', 'DSP']);

/** Text contains the search (as the sales lists do); a date typed as DD/MM/YYYY, YYYY-MM-DD or DD-MM-YYYY (or a part) */
const contains = (col: AnyColumn | SQL, q: string): SQL => sql`${col} ilike ${likeText(q)}`;
const dateMatches = (col: AnyColumn | SQL, q: string): SQL | undefined =>
  looksLikeDate(q) ? or(...DATE_FORMATS.map((f) => sql`to_char(${col}, ${f}) ilike ${likeText(q.trim())}`)) : undefined;

export const AW = 'AW';
export const ARTWORK_LINK_DAYS = 'artwork.link_valid_days';
export const ARTWORK_PREPRESS_REQUIRED = 'artwork.prepress_required';
/** Rev3 §01 step 05: a Job Sheet completes, and a job goes to production, only on a locked ArtWork (on) */
export const ARTWORK_LOCK_REQUIRED = 'artwork.lock_required';
/** A link to the evidence: a web address, or a file kept here (files/<id>) */
const EVIDENCE = /^(https?:\/\/\S+|files\/[0-9a-f-]{36})$/i;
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
/** approvedAt: the Date & Time typed on the form for the approval (default: now) */
export interface InternalApprovalInput extends DesignInput { note?: string | null; approvedAt?: unknown }
/** A reminder (the current app's): its number, and who it goes to as the form has them (viewers are added) */
export interface ReminderInput { reminderNo?: unknown; artworkEmail?: string | null; viewerEmails?: string[]; designerId?: string | null }

/** The approval's Date & Time typed on the form (none: now): a real moment, not ahead of now */
const approvedAtOf = (value: unknown): Date => {
  if (value === undefined || value === null || value === '') return new Date();
  const at = value instanceof Date ? value : typeof value === 'string' || typeof value === 'number' ? new Date(value) : new Date(NaN);
  if (Number.isNaN(at.getTime())) throw new DomainError('The approval Date & Time is not a valid date and time', 422);
  // A few minutes ahead: the screen's clock may run fast
  if (at.getTime() > Date.now() + 5 * 60e3) throw new DomainError('The approval Date & Time can\'t be in the future', 422);
  return at;
};

const FIELDS = ['clientArtworkNumber', 'nvzNone', 'nvzIds', 'otherNvz', 'extraNotes', 'comment', 'correctionRevisions', 'artworkEmail', 'viewerEmails', 'designerId'] as const;
const label = (s: string) => s.replace(/_/g, ' ');

/** What a link sent now is: who, which kind, where (raw token inside), until when (null: it never expires) */
export interface SentLink { email: string; kind: TokenKind; linkPath: string; expiresAt: string | null }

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
    private readonly orders: OrdersService,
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
    const expiresAt = await this.linkExpiry(ctx, row);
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
    const links: SentLink[] = issued.map((r) => ({ email: r.email, kind: r.kind, linkPath: linkPathOf(code, r.secret.raw, id), expiresAt: expiresAt?.toISOString() ?? null }));
    await this.outbox.publish(ctx, {
      type: AW_SEND_LINK, docType: AW, docId: id,
      payload: {
        number: doc.label, version: versionNumber, entryNo, versionId: entry.id, artworkNumber: sob.order.artworkNumber, clientName: sob.order.clientName, productName: sob.order.productName,
        ...design, attachmentRequired: input.attachmentRequired ?? false, recipients: links, notifyInternal: true,
      },
    });
    return { artwork: await this.get(ctx, id), links };
  }

  /** How many reminders a version may get (setting artwork.max_reminders) */
  private async maxReminders(ctx: Ctx, row: { companyId: string; plantId: string }) {
    return (await this.settings.get<number>(ctx, ARTWORK_MAX_REMINDERS, { companyId: row.companyId, plantId: row.plantId })).value ?? MAX_REMINDERS;
  }

  /** Until when a link sent now works (setting artwork.link_valid_days; 0, the default: never expires) */
  private async linkExpiry(ctx: Ctx, row: { companyId: string; plantId: string }) {
    const { value: days } = await this.settings.get<number>(ctx, ARTWORK_LINK_DAYS, { companyId: row.companyId, plantId: row.plantId });
    return linkExpiry(days);
  }

  /**
   * The links an entry went out with, by their token's hash: only the hash is kept on the link, so the link itself is
   * read back from the event that announced it (AW.send_link, or the reminder that made it), as the RFQ's reminders do
   */
  private async sentLinks(ctx: Ctx, artworkId: string, versionId: string): Promise<Map<string, string>> {
    const events = await ctx.tx.select({ payload: outboxEvents.payload }).from(outboxEvents)
      .where(and(eq(outboxEvents.tenantId, ctx.tenantId), eq(outboxEvents.docId, artworkId), inArray(outboxEvents.type, [AW_SEND_LINK, AW_REMINDER]), sql`${outboxEvents.payload}->>'versionId' = ${versionId}`));
    const out = new Map<string, string>();
    for (const e of events) {
      const recipients = (e.payload as { recipients?: { linkPath?: unknown }[] }).recipients ?? [];
      for (const r of recipients) {
        if (typeof r?.linkPath !== 'string') continue;
        const token = new URL(r.linkPath, 'http://link.invalid').searchParams.get('token');
        if (token) out.set(hashOf(token), r.linkPath);
      }
    }
    return out;
  }

  /**
   * Reminders 1 to the most (the setting), in order, while the client has not decided on the version sent (the current
   * app's reminders; a new entry starts again at 1). As the current app's: the reminder goes with the form's artwork
   * email, viewers (added to the ArtWork's) and designer; each recipient who has a link gets the same link again (it
   * keeps working, on the devices it is held by; valid again for the company's days when links expire), one who has
   * none (a viewer or an artwork email added now) a link of their own. A link sent before links were kept for
   * reminders is replaced by a new one bound to the same devices.
   */
  async sendReminder(ctx: Ctx, id: string, input: ReminderInput) {
    const { row, doc, latest } = await this.locked(ctx, id);
    if (doc.status !== 'approval_pending' || !latest || latest.kind !== 'sent' || latest.decided) {
      throw new DomainError(`Reminders go only while ${doc.label} waits for the client's decision on the version sent (it is ${label(doc.status)})`, 409);
    }
    const sent = (await ctx.tx.select({ n: artworkReminders.reminderNo }).from(artworkReminders).where(eq(artworkReminders.versionId, latest.id))).map((r) => r.n);
    const most = await this.maxReminders(ctx, row);
    if (sent.length >= most) throw new DomainError(`All ${most} reminders have been sent for version ${latest.versionNumber}`, 409);
    const n = checkReminder(input.reminderNo ?? sent.length + 1, sent, most);
    // Who it goes to now: the form's artwork email and designer, its viewers added to those the ArtWork has
    const artworkEmail = input.artworkEmail === undefined ? row.artworkEmail : emailOf(input.artworkEmail, 'artwork email');
    const viewerEmails = input.viewerEmails === undefined ? row.viewerEmails : [...new Set([...row.viewerEmails, ...this.emailsOf(input.viewerEmails, 'Viewer emails')])];
    const designerId = input.designerId === undefined ? row.designerId : this.designerOf(input.designerId);
    await this.checkUsers(ctx, [designerId], 'The designer');
    const sob = await this.sobs.get(ctx, row.sobId);
    const client = await this.clients.get(ctx, sob.order.clientId);
    const wanted = recipientsOf({ clientEmail: client.email, artworkEmail, viewerEmails });

    const live = await ctx.tx.select().from(artworkTokens).where(and(eq(artworkTokens.versionId, latest.id), isNull(artworkTokens.revokedAt))).orderBy(asc(artworkTokens.createdAt));
    const expiresAt = await this.linkExpiry(ctx, row);
    const code = await this.tenantCode(ctx);
    const known = await this.sentLinks(ctx, id, latest.id);
    const links: SentLink[] = [];
    const reached = new Set<string>();
    const issue = async (email: string, kind: TokenKind, devices: Partial<Pick<typeof artworkTokens.$inferInsert, 'deviceHash' | 'deviceBoundAt' | 'mobileDeviceHash' | 'mobileBoundAt'>> = {}) => {
      const secret = newSecret();
      const [made] = await ctx.tx.insert(artworkTokens).values({ tenantId: ctx.tenantId, artworkId: id, versionId: latest.id, kind, email, tokenHash: secret.hash, expiresAt, ...devices })
        .returning({ id: artworkTokens.id });
      links.push({ email, kind, linkPath: linkPathOf(code, secret.raw, id), expiresAt: expiresAt?.toISOString() ?? null });
      return made.id;
    };
    const again = async (old: (typeof live)[number]) => {
      const linkPath = known.get(old.tokenHash);
      if (linkPath) {
        // The same link again
        await ctx.tx.update(artworkTokens).set({ expiresAt }).where(eq(artworkTokens.id, old.id));
        links.push({ email: old.email, kind: old.kind as TokenKind, linkPath, expiresAt: expiresAt?.toISOString() ?? null });
      } else {
        const madeId = await issue(old.email, old.kind as TokenKind, { deviceHash: old.deviceHash, deviceBoundAt: old.deviceBoundAt, mobileDeviceHash: old.mobileDeviceHash, mobileBoundAt: old.mobileBoundAt });
        await ctx.tx.update(artworkTokens).set({ revokedAt: new Date(), revokedReason: 'replaced', replacedById: madeId }).where(eq(artworkTokens.id, old.id));
      }
    };
    // Each recipient once: those it goes to now (client, artwork email, viewers, in that order), then anyone else the
    // version went out to (as the current app reminded every link of the version)
    for (const r of wanted) {
      reached.add(r.email);
      const old = live.find((l) => l.email === r.email);
      if (old) await again(old);
      else await issue(r.email, r.kind);
    }
    for (const old of live) {
      if (reached.has(old.email)) continue;
      reached.add(old.email);
      await again(old);
    }
    await ctx.tx.insert(artworkReminders).values({ tenantId: ctx.tenantId, artworkId: id, versionId: latest.id, reminderNo: n, recipients: links.map((l) => l.email), sentBy: ctx.userId });
    const after = { ...row, artworkEmail, viewerEmails, designerId };
    await ctx.tx.update(artworks).set({ artworkEmail, viewerEmails, designerId, updatedAt: new Date() }).where(eq(artworks.id, id));
    await this.audit.record(ctx, {
      docType: AW, docId: id, action: 'update',
      changes: [...diff(row, after, ['artworkEmail', 'viewerEmails', 'designerId']), { field: 'reminder', from: sent.length ? Math.max(...sent) : null, to: n }],
    });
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
    const approvedAt = approvedAtOf(input.approvedAt);
    const versionNumber = nextVersion(latest);
    const entryNo = entries.length + 1;
    const [entry] = await ctx.tx.insert(artworkVersions).values({
      tenantId: ctx.tenantId, artworkId: id, entryNo, versionNumber, kind: 'internal', ...design, prepressChecks: row.prepressChecks, designerId: row.designerId, note, createdBy: ctx.userId,
    }).returning({ id: artworkVersions.id });
    await ctx.tx.insert(artworkDecisions).values({ tenantId: ctx.tenantId, artworkId: id, versionId: entry.id, decision: 'approved', notes: note, decidedBy: ctx.userId, decidedAt: approvedAt });
    await ctx.tx.update(artworks).set({ currentVersion: versionNumber, approvedAt, prepressChecks: {}, updatedAt: new Date() }).where(eq(artworks.id, id));
    await this.audit.record(ctx, {
      docType: AW, docId: id, action: 'update',
      changes: [...diff(row, { ...row, currentVersion: versionNumber }, ['currentVersion']), { field: 'approvedInternally', from: null, to: { version: versionNumber, entryNo, approvedAt: approvedAt.toISOString() } }],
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

  /**
   * Locked for production (Rev3 §01 step 05, owner 2026-12-24): the prepress lead checks the approval and its evidence
   * and locks the approved version. Approved through the client's link: that decision (who, when, from which link) is
   * the evidence, a link to more may be added. Approved by us: a link to the client's approval (their email, a signed
   * copy) is required. The approved file must still be the one approved. A new approval, a revert or an SOB change
   * takes the lock off
   */
  async lock(ctx: Ctx, id: string, input: { evidence?: unknown; note?: unknown } = {}) {
    const { row, doc } = await this.locked(ctx, id);
    if (doc.status !== 'approved') throw new DomainError(`${doc.label} is ${doc.status.replace(/_/g, ' ')}: only an approved ArtWork is locked`, 409);
    if (row.lockedAt) throw new DomainError(`${doc.label} is already locked`, 409);
    const evidence = optionalText(input.evidence, 'Evidence', 1000);
    if (evidence && !EVIDENCE.test(evidence)) throw new DomainError('Give the evidence as a link (https://…)', 422);
    const note = optionalText(input.note, 'Note', 500);
    const [decision] = row.approvedVersionId
      ? await ctx.tx.select({ tokenId: artworkDecisions.tokenId, attachmentUrl: artworkDecisions.attachmentUrl }).from(artworkDecisions)
        .where(and(eq(artworkDecisions.versionId, row.approvedVersionId), eq(artworkDecisions.decision, 'approved'))).limit(1)
      : [];
    if (!decision) throw new DomainError(`${doc.label} has no approval on record: approve it again`, 409);
    if (!decision.tokenId && !evidence) throw new DomainError(`${doc.label} was approved by us, not through the client's link: give a link to the client's approval (their email or signed copy)`, 422);
    const problems = await fingerprintProblems(ctx, id);
    if (problems.length) throw new DomainError(`${doc.label} can't be locked: ${problems.join('; ')}. Approve the design again`, 409);
    const lockedAt = new Date();
    await ctx.tx.update(artworks).set({ lockedAt, lockedBy: ctx.userId, lockEvidence: evidence, lockNote: note, updatedAt: lockedAt }).where(eq(artworks.id, id));
    await this.audit.record(ctx, {
      docType: AW, docId: id, action: 'update', reason: note ?? undefined,
      changes: [{ field: 'locked', from: null, to: { version: row.currentVersion, evidence: evidence ?? (decision.tokenId ? 'the client\'s approval through the link' : null), at: lockedAt.toISOString() } }],
      meta: { action: 'lock', actionLabel: 'Locked' },
    });
    return this.get(ctx, id);
  }

  /**
   * A repeat order (Rev3 §01: "confirm the current approved version and whether the specification changed"): the
   * product's ArtWork approved and locked before under the order's design number, what changed since in words (what
   * the design depends on, and the rest), and why it can't be confirmed as that design now (null: it can)
   */
  async repeatOf(ctx: Ctx, id: string) {
    return this.repeatPicture(ctx, await this.state(ctx, id));
  }

  private async repeatPicture(ctx: Ctx, st: Awaited<ReturnType<ArtworkService['state']>>) {
    const { row, doc, entries } = st;
    const sob = await this.sobs.get(ctx, row.sobId);
    const order = sob.order;
    const designNumber = (order.artworkNumber ?? '').trim();
    const base = { repeat: order.artworkKind === 'repeat', designNumber: designNumber || null, confirmedOf: null as null | { id: string; number: string } };
    if (row.repeatOfId) {
      const [of] = await ctx.tx.select({ number: documents.number }).from(documents).where(eq(documents.id, row.repeatOfId)).limit(1);
      base.confirmedOf = { id: row.repeatOfId, number: of?.number ?? '' };
    }
    if (!base.repeat) return { ...base, previous: null, design: [] as string[], other: [] as string[], why: `${order.number} is a new design, not a repeat` };
    // The product's approved and locked ArtWorks of other orders, latest locked first; the one under the design number
    const found = await ctx.tx.select({ id: artworks.id, sobId: artworks.sobId, number: documents.number, designNumber: ordersReceived.artworkNumber, orderId: artworks.orderId, lockedAt: artworks.lockedAt, approvedAt: artworks.approvedAt, approvedVersionId: artworks.approvedVersionId, lockEvidence: artworks.lockEvidence })
      .from(artworks).innerJoin(documents, eq(documents.id, artworks.id)).innerJoin(ordersReceived, eq(ordersReceived.id, artworks.orderId))
      .where(and(eq(ordersReceived.productId, order.productId), sql`${artworks.orderId} <> ${row.orderId}`, eq(documents.status, 'approved'), sql`${artworks.lockedAt} is not null`))
      .orderBy(desc(artworks.lockedAt)).limit(50);
    const same = (x: string | null) => !!x && x.trim().toLowerCase() === designNumber.toLowerCase();
    const prev = found.find((a) => same(a.designNumber) || same(a.number)) ?? null;
    if (!prev) return { ...base, previous: null, design: [], other: [], why: `No approved, locked ArtWork of ${order.productName ?? 'this product'} goes by design number ${designNumber || '(none given)'}: the design is approved as a new one` };
    const prevSob = await this.sobs.get(ctx, prev.sobId);
    const [version] = prev.approvedVersionId ? await ctx.tx.select({ versionNumber: artworkVersions.versionNumber }).from(artworkVersions).where(eq(artworkVersions.id, prev.approvedVersionId)).limit(1) : [];
    const spec = (x: typeof sob): RepeatSpec => ({
      sizeInMm: x.sizeInMm, boxStyleId: x.boxStyleId, boardDirection: x.boardDirection, processSide: x.processSide, front: x.front, back: x.back,
      dieCut: x.dieCut, emboss: x.emboss, embossTypeIds: x.embossTypeIds, dieCutEmboss: x.dieCutEmboss, windowPesting: x.windowPesting,
      cutting: x.cutting, folding: x.folding, bindingIds: x.bindingIds, pestingId: x.pestingId, backToBackPesting: x.backToBackPesting, otherOperations: x.otherOperations,
      paperTypeId: x.order.paperTypeId ?? null, gsm: x.order.gsm ?? null,
    });
    const was = spec(prevSob);
    const now = spec(sob);
    // The masters' names of the ids compared (process options, Pantone inks, paper types)
    const ids = [was, now].flatMap((x) => [x.boxStyleId, x.pestingId, x.paperTypeId, ...x.embossTypeIds, ...x.bindingIds, ...[x.front, x.back].flatMap((f) => [...f.coatingIds, ...f.laminationIds, ...f.pantoneInkIds])]).filter((v): v is string => !!v);
    const names = await optionNamesById(ctx, ids);
    const more = [...new Set(ids.filter((i) => !names.has(i)))];
    if (more.length) {
      for (const r of await ctx.tx.select({ id: items.id, name: items.name }).from(items).where(inArray(items.id, more))) names.set(r.id, r.name);
      for (const r of await ctx.tx.select({ id: paperTypes.id, name: paperTypes.name }).from(paperTypes).where(inArray(paperTypes.id, more))) names.set(r.id, r.name);
    }
    const changes = repeatChanges(was, now, (v) => (v ? names.get(v) ?? v : 'none'));
    const problems = await fingerprintProblems(ctx, prev.id);
    const previous = {
      id: prev.id, number: prev.number ?? '', designNumber: prev.designNumber, sobNumber: prevSob.number, orderNumber: prevSob.order.number,
      revision: revisionOf(version?.versionNumber ?? 0), approvedAt: prev.approvedAt, lockedAt: prev.lockedAt, evidence: prev.lockEvidence,
    };
    const why = row.repeatOfId ? `${doc.label} is already confirmed as the repeat of ${base.confirmedOf?.number}`
      : !['pending', 'correction_required'].includes(doc.status) || entries.length ? `${doc.label} is ${label(doc.status)}${entries.length ? ' and has a design sent or approved' : ''}: a repeat is confirmed before any design goes out`
        : changes.design.length ? `What the design depends on changed since ${previous.number} ${previous.revision ?? ''}: ${changes.design.join('; ')}. Send the design to the client as a new one`
          : problems.length ? `${previous.number}'s approved design no longer matches: ${problems.join('; ')}`
            : null;
    return { ...base, previous, ...changes, why };
  }

  /**
   * Confirmed as the repeat (artWork_lock, the prepress lead): the earlier ArtWork's approved version copied as this
   * one's (its design, NVZ and prepress checks), approved and locked with the same evidence, and what else changed
   * kept with it. Only before any design of its own goes out, and only while nothing the design depends on changed
   */
  async confirmRepeat(ctx: Ctx, id: string, input: { note?: unknown } = {}) {
    const st = await this.locked(ctx, id);
    this.allowed(st, 'approve_internal');
    const picture = await this.repeatPicture(ctx, st);
    if (picture.why || !picture.previous) throw new DomainError(`${st.doc.label} can't be confirmed as a repeat: ${picture.why}`, 409);
    const previous = picture.previous;
    const note = optionalText(input.note, 'Note', 300);
    const before = await this.state(ctx, previous.id);
    const approved = before.entries.find((e) => e.id === before.row.approvedVersionId);
    if (!approved) throw new DomainError(`${previous.number} has no approved version on record`, 409);
    const { row } = st;
    const at = new Date();
    const words = `Repeat of ${previous.number} ${previous.revision ?? ''}`.trim();
    const versionNumber = nextVersion(st.latest);
    const [entry] = await ctx.tx.insert(artworkVersions).values({
      tenantId: ctx.tenantId, artworkId: id, entryNo: st.entries.length + 1, versionNumber, kind: 'internal',
      driveLinks: approved.driveLinks, pages: approved.pages, imageUrl: approved.imageUrl, prepressChecks: approved.prepressChecks, designerId: approved.designerId,
      note: `${words}${note ? `; ${note}` : ''}`.slice(0, 500), createdBy: ctx.userId,
    }).returning({ id: artworkVersions.id });
    await ctx.tx.insert(artworkDecisions).values({ tenantId: ctx.tenantId, artworkId: id, versionId: entry.id, decision: 'approved', notes: words, decidedBy: ctx.userId, decidedAt: at });
    // Its NVZ and the client's design code as the earlier one had them, where this one has none yet
    const nvz = nvzSaid(row) ? {} : { nvzNone: before.row.nvzNone, nvzIds: before.row.nvzIds, otherNvz: before.row.otherNvz };
    await ctx.tx.update(artworks).set({ ...nvz, clientArtworkNumber: row.clientArtworkNumber ?? before.row.clientArtworkNumber, currentVersion: versionNumber, approvedAt: at, prepressChecks: {}, updatedAt: at }).where(eq(artworks.id, id));
    await this.docs.transition(ctx, { id, action: 'approve_internal', reason: words });
    await fingerprintApproved(ctx, id, entry.id);
    const lockNote = [words, picture.other.length ? `also changed: ${picture.other.join('; ')}` : 'nothing else changed', note].filter(Boolean).join('; ').slice(0, 500);
    await ctx.tx.update(artworks).set({ repeatOfId: previous.id, lockedAt: at, lockedBy: ctx.userId, lockEvidence: previous.evidence, lockNote }).where(eq(artworks.id, id));
    await this.audit.record(ctx, {
      docType: AW, docId: id, action: 'update', reason: note ?? undefined,
      changes: [{ field: 'repeatConfirmed', from: null, to: { of: previous.number, revision: previous.revision, version: versionNumber, otherChanges: picture.other, at: at.toISOString() } }],
      meta: { action: 'confirm_repeat', actionLabel: 'Confirmed as repeat' },
    });
    return this.get(ctx, id);
  }

  /**
   * What is made from the ArtWork (Job Sheets, Job Cards, MRs, Work Orders …), nearest first, each open or not; then what
   * is on the floor of it (every operation started, with what it printed or made) and its plates, dies and blocks
   */
  private async impactOf(ctx: Ctx, id: string): Promise<ArtworkChangeImpact[]> {
    const seen = new Set<string>();
    const made = (await this.docs.flow(ctx, id)).filter((f) => f.depth > 0 && AFFECTED.has(f.docType) && !seen.has(f.id) && seen.add(f.id)).map((f) => {
      const type = this.types.get(f.docType);
      return { docType: type.label, label: f.label, status: f.status, open: isOpen(type.lifecycle, f.status) };
    }).filter((m) => m.open || m.docType !== this.types.get('PS').label);
    const runs = (await ctx.tx.execute<{ wo: string; label: string; status: string; good: number; unit: string }>(sql`
      select d.number as wo, r.seq || ' ' || t.label as label, r.status, coalesce((select sum(o.good_qty) from work_order_outputs o where o.run_id = r.id and o.cancelled_at is null), 0)::int as good, op.out_unit as unit
      from work_order_runs r join documents d on d.id = r.wo_id join work_order_operations op on op.wo_id = r.wo_id and op.seq = r.seq join operation_types t on t.code = op.operation
      where d.status not in ('closed', 'cancelled') and exists (select 1 from work_orders w join job_sheet_rows jr on jr.sheet_id = w.job_sheet_id where w.id = r.wo_id and jr.artwork_id = ${id})
      order by d.number, r.seq`)).rows;
    const toolRows = (await ctx.tx.execute<{ kind: string; code: string; condition: string }>(sql`
      select distinct tl.kind, tl.code, tl.condition from process_steps s join documents sd on sd.id = s.id join tools tl on tl.id = s.tool_id
      where sd.status <> 'cancelled' and (s.artwork_id is null or s.artwork_id = ${id}) and tl.condition <> 'retired' and s.sheet_id in (select jr.sheet_id from job_sheet_rows jr where jr.artwork_id = ${id}) order by tl.kind, tl.code`)).rows;
    return [
      ...made,
      ...runs.map((r) => ({ docType: 'On the floor', label: `${r.wo} ${r.label}`, status: `${r.status}, ${r.good} good ${r.unit}`, open: r.status !== 'done' })),
      ...toolRows.map((t) => ({ docType: TOOL_KINDS[t.kind as ToolKind]?.label ?? 'Tool', label: t.code, status: t.condition, open: true })),
    ];
  }

  /**
   * Its change requests, latest first, each with who and when (Rev3 §10 Change request); the open one with what it
   * affects now, read again from the flow (the one kept is as it stood when it was raised)
   */
  async changesOf(ctx: Ctx, id: string) {
    const rows = await ctx.tx.select().from(artworkChanges).where(eq(artworkChanges.artworkId, id)).orderBy(desc(artworkChanges.number));
    const [doc] = await ctx.tx.select({ number: documents.number }).from(documents).where(eq(documents.id, id)).limit(1);
    const people = new Map((await ctx.tx.select({ id: users.id, name: users.name }).from(users)).map((u) => [u.id, u.name]));
    const who = (u: string | null) => (u ? people.get(u) ?? null : null);
    const open = rows.find((r) => r.status === 'raised' || r.status === 'approved');
    const now = open ? await this.impactOf(ctx, id) : null;
    return rows.map((r) => ({
      id: r.id, number: r.number, label: changeLabel(doc?.number ?? '', r.number), status: r.status, cause: r.cause, causeWords: CHANGE_CAUSES[r.cause], reason: r.reason, newFile: r.newFile,
      fromRevision: revisionOf(r.fromVersion), toRevision: r.toVersion ? revisionOf(r.toVersion) : null, heldOrder: r.heldOrder,
      raisedBy: who(r.raisedBy), raisedAt: r.raisedAt, decidedBy: who(r.decidedBy), decidedAt: r.decidedAt, decisionNote: r.decisionNote,
      verifiedBy: who(r.verifiedBy), verifiedAt: r.verifiedAt, disposition: r.disposition,
      impact: r.id === open?.id && now ? now : r.impact,
    }));
  }

  /** The ArtWork's row and its order, both locked, order first (as every step on an order takes them) */
  private async lockedWithOrder(ctx: Ctx, id: string) {
    const [head] = await ctx.tx.select({ orderId: artworks.orderId }).from(artworks).where(eq(artworks.id, id)).limit(1);
    if (!head) throw new DomainError('ArtWork not found', 404);
    const order = await this.orders.lock(ctx, head.orderId);
    return { order, st: await this.locked(ctx, id) };
  }

  /** Whether the factory locks its ArtWorks before a job is made from them (artwork.lock_required) */
  private async lockAsked(ctx: Ctx, row: { companyId: string; plantId: string | null }) {
    return (await this.settings.get<boolean>(ctx, ARTWORK_LOCK_REQUIRED, { companyId: row.companyId, plantId: row.plantId ?? undefined })).value !== false;
  }

  private async openChange(ctx: Ctx, id: string) {
    const [c] = await ctx.tx.select().from(artworkChanges).where(and(eq(artworkChanges.artworkId, id), inArray(artworkChanges.status, ['raised', 'approved']))).limit(1);
    return c ?? null;
  }

  /**
   * A change asked after the ArtWork is locked (Rev3 §01 step 05; exception 02: "record a change request with new file,
   * reason, time and affected order lines"): raised with its cause and reason, what is made from it kept as it stands,
   * and its order put on hold (no new Job Sheet, MR, Submit to Production or dispatch; its Job Sheet, Job Card and
   * Submit wait on the request too). An order already on hold keeps its own hold
   */
  async raiseChange(ctx: Ctx, id: string, input: { cause?: unknown; reason?: unknown; newFile?: unknown }) {
    const { order, st } = await this.lockedWithOrder(ctx, id);
    const { row, doc } = st;
    // Where the factory locks its ArtWorks, one not locked yet is changed the usual way; else an approved one is enough (owner 2027-01-01)
    if (doc.status !== 'approved') throw new DomainError(`${doc.label} is not approved yet: change it the usual way (send a new version)`, 409);
    if (!row.lockedAt && await this.lockAsked(ctx, row)) throw new DomainError(`${doc.label} is not locked: change it the usual way (send a new version)`, 409);
    const open = await this.openChange(ctx, id);
    if (open) throw new DomainError(`${changeLabel(doc.label, open.number)} is already open on ${doc.label}`, 409);
    const cause = changeCauseOf(input.cause);
    const reason = changeTextOf(input.reason, 'why the design changes');
    const newFile = optionalText(input.newFile, 'New file', 1000);
    if (newFile && !EVIDENCE.test(newFile)) throw new DomainError('Give the new file as a link (https://…)', 422);
    const [{ n }] = (await ctx.tx.execute<{ n: number }>(sql`select coalesce(max(number), 0) + 1 as n from artwork_changes where artwork_id = ${id}`)).rows;
    const label = changeLabel(doc.label, Number(n));
    const holdIt = !order.heldAt && ['pending', 'complete'].includes(order.status);
    if (holdIt) await this.orders.hold(ctx, order.id, `ArtWork change ${label}: ${reason}`.slice(0, 500));
    await ctx.tx.insert(artworkChanges).values({
      tenantId: ctx.tenantId, artworkId: id, orderId: order.id, number: Number(n), cause, reason, newFile, fromVersion: row.currentVersion,
      impact: await this.impactOf(ctx, id), heldOrder: holdIt, raisedBy: ctx.userId,
    });
    await this.audit.record(ctx, { docType: AW, docId: id, action: 'update', reason, changes: [{ field: 'changeRequest', from: null, to: { number: label, cause, heldOrder: holdIt } }], meta: { action: 'raise_change', actionLabel: 'Change requested' } });
    return this.changesOf(ctx, id);
  }

  /**
   * Decided (artWork_changeApprove). Approved: the ArtWork goes back for its new version (the old one stays in its
   * history; its lock and approval come off), the order stays held until the change is verified. Rejected: the locked
   * version stays, and the request's own hold comes off
   */
  async decideChange(ctx: Ctx, id: string, input: { decision?: unknown; note?: unknown }) {
    const { st } = await this.lockedWithOrder(ctx, id);
    const c = await this.openChange(ctx, id);
    if (!c || c.status !== 'raised') throw new DomainError(`${st.doc.label} has no change request waiting for a decision`, 409);
    const label = changeLabel(st.doc.label, c.number);
    const at = new Date();
    if (input.decision === 'approved') {
      const note = optionalText(input.note, 'Note', 500);
      await ctx.tx.update(artworkChanges).set({ status: 'approved', decidedBy: ctx.userId, decidedAt: at, decisionNote: note }).where(eq(artworkChanges.id, c.id));
      await this.docs.transition(ctx, { id, action: 'change_approved', reason: `${label} approved: ${c.reason}`.slice(0, 500) });
      await ctx.tx.update(artworks).set({ approvedAt: null, updatedAt: at }).where(eq(artworks.id, id));
      await clearFingerprint(ctx, id);
    } else if (input.decision === 'rejected') {
      const note = changeTextOf(input.note, 'why the change is rejected');
      await ctx.tx.update(artworkChanges).set({ status: 'rejected', decidedBy: ctx.userId, decidedAt: at, decisionNote: note }).where(eq(artworkChanges.id, c.id));
      if (c.heldOrder) await this.orders.resume(ctx, c.orderId, `${label} rejected: ${note}`.slice(0, 500), { change: true });
    } else throw new DomainError('The decision is approved or rejected', 422);
    await this.audit.record(ctx, { docType: AW, docId: id, action: 'update', reason: c.reason, changes: [{ field: 'changeRequest', from: 'raised', to: { number: label, status: input.decision } }], meta: { action: 'decide_change', actionLabel: input.decision === 'approved' ? 'Change approved' : 'Change rejected' } });
    return this.changesOf(ctx, id);
  }

  /**
   * Verified (artWork_changeApprove) once the new version is approved and locked: what happens to the old output
   * (printed sheets, plates, vendor WIP) is said and kept; then the request's own hold comes off
   */
  async verifyChange(ctx: Ctx, id: string, input: { disposition?: unknown }) {
    const { st } = await this.lockedWithOrder(ctx, id);
    const c = await this.openChange(ctx, id);
    if (!c || c.status !== 'approved') throw new DomainError(`${st.doc.label} has no approved change request to verify`, 409);
    const label = changeLabel(st.doc.label, c.number);
    const lock = await this.lockAsked(ctx, st.row);
    if (!lock && (st.doc.status !== 'approved' || st.row.currentVersion <= c.fromVersion)) {
      throw new DomainError(`${label}: approve ${st.doc.label}'s new version first (it is ${revisionOf(st.row.currentVersion) ?? 'not sent'}; the change was from ${revisionOf(c.fromVersion)})`, 409);
    }
    if (lock && (st.doc.status !== 'approved' || !st.row.lockedAt || st.row.currentVersion <= c.fromVersion)) {
      throw new DomainError(`${label}: approve and lock ${st.doc.label}'s new version first (it is ${revisionOf(st.row.currentVersion) ?? 'not sent'}, ${st.row.lockedAt ? 'locked' : 'not locked'}; the change was from ${revisionOf(c.fromVersion)})`, 409);
    }
    const disposition = changeTextOf(input.disposition, 'what happens to the old output (sheets, plates, job work)');
    await ctx.tx.update(artworkChanges).set({ status: 'verified', verifiedBy: ctx.userId, verifiedAt: new Date(), toVersion: st.row.currentVersion, disposition }).where(eq(artworkChanges.id, c.id));
    if (c.heldOrder) await this.orders.resume(ctx, c.orderId, `${label} verified on ${revisionOf(st.row.currentVersion)}: ${disposition}`.slice(0, 500), { change: true });
    await this.audit.record(ctx, { docType: AW, docId: id, action: 'update', reason: disposition, changes: [{ field: 'changeRequest', from: 'approved', to: { number: label, status: 'verified', revision: revisionOf(st.row.currentVersion) } }], meta: { action: 'verify_change', actionLabel: 'Change verified' } });
    return this.changesOf(ctx, id);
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
   * Cancelled because its order is cancelled (Cancel Approval with Master › Reasons' Order Cancel): cancelled as
   * cancel() does, and kept with the approval cancellations (the form's Approval Cancellation Logs), as the current app
   */
  async cancelForOrder(ctx: Ctx, id: string, reason: string) {
    const { doc } = await this.locked(ctx, id);
    await this.cancel(ctx, id, reason);
    await this.audit.record(ctx, {
      docType: AW, docId: id, action: 'update', changes: [{ field: 'approvalCancelled', from: doc.status, to: 'cancelled' }], reason: reason.trim(),
      meta: { action: 'order_cancel', actionLabel: 'Order Cancel' },
    });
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
            id: tk.id, kind: tk.kind, email: tk.email, expiresAt: tk.expiresAt, opened: !!(tk.deviceBoundAt || tk.mobileBoundAt),
            openedAt: [tk.deviceBoundAt, tk.mobileBoundAt].filter((d): d is Date => !!d).sort((x, y) => x.getTime() - y.getTime())[0] ?? null,
            revokedAt: tk.revokedAt, revokedReason: tk.revokedReason, createdAt: tk.createdAt,
          })),
          decision: d ? { decision: d.decision, viaLink: !!d.tokenId, email: d.email, clientName: d.clientName, notes: d.notes, annotations: d.annotations, attachmentUrl: d.attachmentUrl, markedFileIds: d.markedFileIds, decidedBy: d.decidedBy, decidedAt: d.decidedAt } : null,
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
      // When it was approved: its own date, else (one moved from the current app without it) its latest approval, else
      // its latest entry's (as the current app's list fell back)
      currentVersion: artworks.currentVersion, approvedAt: sql<string | null>`coalesce(${artworks.approvedAt}, case when ${documents.status} = 'approved' then coalesce(
        (select max(d.decided_at) from artwork_decisions d where d.artwork_id = ${qualified(artworks.id)} and d.decision = 'approved'),
        (select max(v.created_at) from artwork_versions v where v.artwork_id = ${qualified(artworks.id)})) end)`,
      // Its latest approval cancellation (a link withdrawn, an approval reverted, Order Cancel): one after its last send
      // means it is no longer out with the client (the list's Sent for Approval mark)
      approvalCancelledAt: sql<string | null>`(select max(cl.at) from change_log cl where cl.doc_id = ${qualified(artworks.id)} and cl.meta->>'action' in ('withdraw', 'revert', 'order_cancel'))`,
      createdAt: artworks.createdAt, createdOn: localDayOf(artworks.createdAt, artworks.companyId),
      categoryName: sql<string>`(select c.name from categories c where c.id = ${qualified(ordersReceived.categoryId)})`, plantId: artworks.plantId,
      // The ArtWork list's date (its order's) and its approval marks: its last entry's kind (an internal one on an
      // approved ArtWork is its final revision, marked by us) and how many correction revisions it has
      orderDate: ordersReceived.orderDate,
      latestKind: sql<string | null>`(select v.kind from artwork_versions v where v.artwork_id = ${qualified(artworks.id)} order by v.entry_no desc limit 1)`,
      corrections: sql<number>`jsonb_array_length(${artworks.correctionRevisions})::int`,
    }).from(artworks).innerJoin(documents, eq(documents.id, artworks.id)).innerJoin(ordersReceived, eq(ordersReceived.id, artworks.orderId))
      .innerJoin(clients, eq(clients.id, ordersReceived.clientId)).innerJoin(products, eq(products.id, ordersReceived.productId))
      .where(where).orderBy(...sortOf(query.sort, { number: documents.number, client: clients.name, product: products.name, version: artworks.currentVersion, sob: sobNo, status: documents.status, sentAt: sql`(select max(v.created_at) from artwork_versions v where v.artwork_id = ${qualified(artworks.id)} and v.kind = 'sent')`,
        // The list screen's column names (its headers sort by them)
        artWorkNumber: ordersReceived.artworkNumber, sobNo: sobNo, date: ordersReceived.orderDate, approvedAt: artworks.approvedAt, clientName: clients.name, productName: products.name,
        categoryName: sql`(select c.name from categories c where c.id = ${qualified(ordersReceived.categoryId)})`, totalQuantity: ordersReceived.quantity, artWorkStatus: documents.status },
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
      // TEAM's ArtWork list searched the PO, the date, the status and the category too
      q ? or(ilike(documents.number, likeText(q)), sql`${sobNo} ilike ${likeText(q)}`, sql`${orderNo} ilike ${likeText(q)}`, ilike(ordersReceived.artworkNumber, likeText(q)),
        ilike(artworks.clientArtworkNumber, likeText(q)), ilike(clients.name, likeText(q)), ilike(products.name, likeText(q)), contains(ordersReceived.poNo, q),
        contains(sql`(select c.name from categories c where c.id = ${qualified(ordersReceived.categoryId)})`, q), contains(sql`replace(${documents.status}, '_', ' ')`, q),
        dateMatches(ordersReceived.orderDate, q)) : undefined,
    );
    return { common, sobNo, orderNo };
  }
}
