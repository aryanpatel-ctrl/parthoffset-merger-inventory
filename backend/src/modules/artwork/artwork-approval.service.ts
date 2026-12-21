import { Injectable } from '@nestjs/common';
import { and, asc, eq, isNull, sql } from 'drizzle-orm';
import { DocumentService } from '../../core/documents/documents.service';
import { DomainError } from '../../core/domain-error';
import { OutboxService } from '../../core/events/outbox.service';
import { Ctx, DbService } from '../../db/db.service';
import { artworkDecisions, artworks, artworkTokens, artworkVersions, processOptions, tenants } from '../../db/schema';
import { SobService } from '../sales/sob.service';
import { AW, AW_DECISION } from './artwork.service';
import { checkFeedback, checkMarkedPages, checkOpen, Decision, decisionOf, DeviceKind, deviceKindOf, nvzWords, TokenKind, whyNotDecide } from './domain/artwork-rules';
import { optionNamesById } from '../masters/process-option-views';
import { hashOf, isSecret, newSecret, sameDevice } from './domain/tokens';
import { fingerprintApproved } from './artwork-fingerprint.service';
import { ArtworkFileHooks } from './artwork-file-hooks';

const NOT_VALID = 'This approval link is not valid';
const OTHER_DEVICE = 'This approval link can only be used on the device that first opened it';
const ACTION: Record<Decision, string> = { approved: 'approve', correction_required: 'request_correction', rejected: 'reject' };

export interface FeedbackInput {
  decision?: string;
  notes?: string | null;
  clientName?: string | null;
  annotations?: unknown[];
  attachmentUrl?: string | null;
  clientAttachments?: string[];
  /** The pages with the marks stamped on them (JPEG / PNG data URLs), kept as the ArtWork's files */
  markedPages?: unknown[];
}

type Token = typeof artworkTokens.$inferSelect;

/**
 * The client's approval page (public: no sign-in; the link is the key). The link names the company and carries a
 * token whose SHA-256 is looked up; a wrong company, token or format all get the same answer. As the current app's:
 * while a link may still decide, the first phone or tablet and the first computer that open it are bound to it (by
 * the browser's User-Agent): the device's id (one this browser already has, else a new random one) is returned as a
 * cookie and a header, and every later call from that kind of device must present it. A link that can no longer
 * decide (a viewer's, an older entry's, one decided) opens read only on any device and binds nothing.
 * Viewers see the design and never decide; a decision is taken once, only on the latest entry, while waiting.
 */
@Injectable()
export class ArtworkApprovalService {
  constructor(
    private readonly db: DbService,
    private readonly docs: DocumentService,
    private readonly outbox: OutboxService,
    private readonly sobs: SobService,
    private readonly files: ArtworkFileHooks,
  ) {}

  /** Runs `work` for the link's company and token (one transaction), or refuses the link */
  private async forLink<T>(company: string, rawToken: string, work: (ctx: Ctx, token: Token) => Promise<T>): Promise<T> {
    if (!isSecret(rawToken) || typeof company !== 'string' || company.length > 50) throw new DomainError(NOT_VALID, 404);
    const [tenant] = await this.db.db.select({ id: tenants.id }).from(tenants).where(and(eq(tenants.code, company), eq(tenants.status, 1))).limit(1);
    if (!tenant) throw new DomainError(NOT_VALID, 404);
    return this.db.inContext({ tenantId: tenant.id }, async (ctx) => {
      const [token] = await ctx.tx.select().from(artworkTokens).where(eq(artworkTokens.tokenHash, hashOf(rawToken))).limit(1);
      if (!token) throw new DomainError(NOT_VALID, 404);
      checkOpen(token, new Date());
      return work(ctx, token);
    });
  }

  /** The device of this kind bound to the link (null: none yet) */
  private boundOf(token: Token, kind: DeviceKind): string | null {
    return kind === 'mobile' ? token.mobileDeviceHash : token.deviceHash;
  }

  /**
   * The link held by this device: its kind's first open binds it (the returned id is then the one to keep), else the
   * device presented must be the one bound
   */
  private async holdDevice(ctx: Ctx, token: Token, kind: DeviceKind, presented: string | null): Promise<string | null> {
    const bound = this.boundOf(token, kind);
    if (bound) {
      if (!sameDevice(bound, presented)) throw new DomainError(OTHER_DEVICE, 403);
      return null;
    }
    const device = isSecret(presented) ? presented : newSecret().raw;
    const at = new Date();
    const made = kind === 'mobile'
      ? await ctx.tx.update(artworkTokens).set({ mobileDeviceHash: hashOf(device), mobileBoundAt: at })
        .where(and(eq(artworkTokens.id, token.id), isNull(artworkTokens.mobileDeviceHash))).returning({ id: artworkTokens.id })
      : await ctx.tx.update(artworkTokens).set({ deviceHash: hashOf(device), deviceBoundAt: at })
        .where(and(eq(artworkTokens.id, token.id), isNull(artworkTokens.deviceHash))).returning({ id: artworkTokens.id });
    if (made.length) return device;
    // Opened at the same moment elsewhere: that device won
    const [now] = await ctx.tx.select().from(artworkTokens).where(eq(artworkTokens.id, token.id));
    if (!sameDevice(this.boundOf(now, kind) as string, presented)) throw new DomainError(OTHER_DEVICE, 403);
    return null;
  }

  /**
   * The design for the link's recipient. A link that may still decide binds the device of its kind on its first open
   * (the only write; `deviceId` is then the id to keep: cookie / header, else null); a read-only one binds nothing
   */
  async view(company: string, rawToken: string, presented: string | null, userAgent?: string | null) {
    return this.forLink(company, rawToken, async (ctx, token) => {
      const data = await this.page(ctx, token);
      const deviceId = data.link.canDecide ? await this.holdDevice(ctx, token, deviceKindOf(userAgent), presented) : null;
      return { data, deviceId };
    });
  }

  /** The client's decision through the link (Approve / Need Correction / Reject) with their notes, marks and attachment */
  async decide(company: string, rawToken: string, presented: string | null, input: FeedbackInput, userAgent?: string | null) {
    return this.forLink(company, rawToken, async (ctx, token) => {
      // One decision at a time on an ArtWork
      await ctx.tx.execute(sql`select id from artworks where id = ${token.artworkId} for update`);
      const state = await this.state(ctx, token);
      const why = whyNotDecide(state.link);
      if (why) throw new DomainError(why, token.kind === 'viewer' ? 403 : 409);
      // Decided only from the device of its kind that opened it
      const bound = this.boundOf(token, deviceKindOf(userAgent));
      if (!bound) throw new DomainError('Open the approval link first', 403);
      if (!sameDevice(bound, presented)) throw new DomainError(OTHER_DEVICE, 403);
      const decision = decisionOf(input.decision);
      const feedback = checkFeedback(input);
      // The sender asked for the signed copy: the client may still approve without it once they confirm (as the
      // current app's Proceed Without File); the decision says so
      const unsigned = decision === 'approved' && state.entry.attachmentRequired && !feedback.attachmentUrl;
      // The marked pages, named as the old team's (ArtworkNO-<number>_V<version>[-n]_changed.jpg)
      const pages = checkMarkedPages(input.markedPages, feedback.annotations.length);
      const [{ artworkNumber }] = await ctx.tx.execute<{ artworkNumber: string | null }>(sql`
        select coalesce(nullif(o.artwork_number, ''), d.number) as "artworkNumber" from artworks a join documents d on d.id = a.id
        left join orders_received o on o.id = a.order_id where a.id = ${token.artworkId}`).then((r) => r.rows);
      const name = String(artworkNumber ?? 'ArtWork').replace(/[^A-Za-z0-9._-]+/g, '-');
      const markedFileIds = await this.files.keep(ctx, token.artworkId, pages.map((p, i) => ({
        ...p, fileName: `ArtworkNO-${name}_V${state.entry.versionNumber}${pages.length > 1 ? `-${i + 1}` : ''}_changed${p.ext}`,
      })));
      await ctx.tx.insert(artworkDecisions).values({ tenantId: ctx.tenantId, artworkId: token.artworkId, versionId: token.versionId, tokenId: token.id, decision, email: token.email, ...feedback, markedFileIds });
      const by = `${token.email}${feedback.clientName ? ` (${feedback.clientName})` : ''}`;
      await this.docs.transition(ctx, { id: token.artworkId, action: ACTION[decision], reason: `By ${by}${unsigned ? ' without the signed copy asked for' : ''}${feedback.notes ? `: ${feedback.notes}` : ''}` });
      await ctx.tx.update(artworks).set({ ...(decision === 'approved' ? { approvedAt: new Date() } : {}), updatedAt: new Date() }).where(eq(artworks.id, token.artworkId));
      if (decision === 'approved') await fingerprintApproved(ctx, token.artworkId, token.versionId);
      const doc = await this.docs.get(ctx, token.artworkId);
      await this.outbox.publish(ctx, {
        type: AW_DECISION, docType: AW, docId: token.artworkId,
        payload: {
          number: doc.label, version: state.entry.versionNumber, entryNo: state.entry.entryNo, versionId: token.versionId, decision, kind: token.kind, email: token.email,
          clientName: feedback.clientName, notes: feedback.notes, attachmentUrl: feedback.attachmentUrl, marks: feedback.annotations.length, notifyInternal: true, confirmTo: token.email,
        },
      });
      return this.page(ctx, token);
    });
  }

  /** The link's entry, and whether it may decide (latest entry, not decided, not a viewer) */
  private async state(ctx: Ctx, token: Token) {
    const entries = await ctx.tx.select().from(artworkVersions).where(eq(artworkVersions.artworkId, token.artworkId)).orderBy(asc(artworkVersions.entryNo));
    const decided = new Set((await ctx.tx.select({ versionId: artworkDecisions.versionId }).from(artworkDecisions).where(eq(artworkDecisions.artworkId, token.artworkId))).map((d) => d.versionId));
    const entry = entries.find((e) => e.id === token.versionId) as (typeof entries)[number];
    const latest = entries.at(-1)?.id === entry.id;
    return { entries, decided, entry, link: { kind: token.kind as TokenKind, revokedReason: token.revokedReason, expiresAt: token.expiresAt, latest, decided: decided.has(entry.id) } };
  }

  /** What the recipient sees: the design of their link, the order's figures they print by, and the versions so far */
  private async page(ctx: Ctx, token: Token) {
    const { entries, entry, link } = await this.state(ctx, token);
    const why = whyNotDecide(link);
    return this.pageOf(ctx, token.artworkId, entries, entry, { kind: token.kind, email: token.email, viewer: token.kind === 'viewer', latest: link.latest, why, expiresAt: token.expiresAt });
  }

  /**
   * The page as the designer sees it from the ArtWork form (the current app's /art-work/preview: a signed-in preview,
   * no link): the entry asked (else the latest), read only, for whoever may read the ArtWork
   */
  async preview(ctx: Ctx, artworkId: string, entryId: string | null) {
    const entries = await ctx.tx.select().from(artworkVersions).where(eq(artworkVersions.artworkId, artworkId)).orderBy(asc(artworkVersions.entryNo));
    const entry = (entryId ? entries.find((e) => e.id === entryId) : null) ?? entries.at(-1);
    if (!entry) throw new DomainError('Nothing has been sent or approved for this ArtWork yet', 404);
    return this.pageOf(ctx, artworkId, entries, entry, { kind: 'preview', email: '', viewer: true, latest: entries.at(-1)?.id === entry.id, why: 'A preview: only the client decides', expiresAt: null });
  }

  private async pageOf(ctx: Ctx, artworkId: string, entries: (typeof artworkVersions.$inferSelect)[], entry: typeof artworkVersions.$inferSelect,
    l: { kind: string; email: string; viewer: boolean; latest: boolean; why: string | null; expiresAt: Date | null }) {
    const doc = await this.docs.get(ctx, artworkId);
    const [aw] = await ctx.tx.select().from(artworks).where(eq(artworks.id, artworkId)).limit(1);
    const decisions = await ctx.tx.select().from(artworkDecisions).where(eq(artworkDecisions.artworkId, artworkId));
    const { order, sizeInMm } = await this.sobs.get(ctx, aw.sobId);
    const why = l.why ?? (doc.status === 'approval_pending' ? null : `This ArtWork is ${doc.status.replace(/_/g, ' ')}`);
    const mine = decisions.find((d) => d.versionId === entry.id);
    // The Foil type master's names (the page words the SOB's foils by them): the page has no sign-in to read the master
    const foils = await ctx.tx.select({ name: processOptions.name }).from(processOptions).where(and(eq(processOptions.kind, 'foil_type'), eq(processOptions.status, 1)));
    const nvzNames = await optionNamesById(ctx, aw.nvzIds);
    return {
      foilTypes: foils.map((f) => f.name),
      // The job's details the page prints (its SOB's processes, the designer): read by the screens' layer, not shown as they are
      tenantId: ctx.tenantId, sobId: aw.sobId, designerId: aw.designerId,
      artworkId, number: doc.label, status: doc.status, artworkNumber: order.artworkNumber, clientArtworkNumber: aw.clientArtworkNumber, clientName: order.clientName, productName: order.productName,
      quantity: order.quantity, gsm: order.gsm, sizeInMm, batches: order.batches.map((b) => ({ name: b.name, quantity: b.quantity, mfgDate: b.mfgDate, expDate: b.expDate })),
      nvz: nvzWords(aw, (a) => nvzNames.get(a) ?? a), otherNvz: aw.otherNvz,
      link: { kind: l.kind, email: l.email, version: entry.versionNumber, entryNo: entry.entryNo, viewer: l.viewer, latest: l.latest, canDecide: why === null, whyNot: why, expiresAt: l.expiresAt },
      design: { version: entry.versionNumber, driveLinks: entry.driveLinks, pages: entry.pages, imageUrl: entry.imageUrl, attachmentRequired: entry.attachmentRequired, sentAt: entry.createdAt },
      decision: mine ? { decision: mine.decision, clientName: mine.clientName, notes: mine.notes, annotations: mine.annotations, attachmentUrl: mine.attachmentUrl, decidedAt: mine.decidedAt } : null,
      // Every entry with its design and the marks on it (as the current app's page: the client sees the earlier
      // versions too); the entry's own id names it, as the ArtWork form's View does
      versions: entries.map((e) => {
        const d = decisions.find((x) => x.versionId === e.id);
        return {
          id: e.id, version: e.versionNumber, entryNo: e.entryNo, kind: e.kind, sentAt: e.createdAt, decision: d?.decision ?? null, decidedAt: d?.decidedAt ?? null, clientName: d?.clientName ?? null, notes: d?.notes ?? null,
          driveLinks: e.driveLinks, pages: e.pages, imageUrl: e.imageUrl, attachmentRequired: e.attachmentRequired, annotations: d?.annotations ?? [], attachmentUrl: d?.attachmentUrl ?? null,
        };
      }),
    };
  }
}
