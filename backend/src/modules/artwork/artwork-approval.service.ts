import { Injectable } from '@nestjs/common';
import { and, asc, eq, isNull, sql } from 'drizzle-orm';
import { DocumentService } from '../../core/documents/documents.service';
import { DomainError } from '../../core/domain-error';
import { OutboxService } from '../../core/events/outbox.service';
import { Ctx, DbService } from '../../db/db.service';
import { artworkDecisions, artworks, artworkTokens, artworkVersions, processOptions, tenants } from '../../db/schema';
import { SobService } from '../sales/sob.service';
import { AW, AW_DECISION } from './artwork.service';
import { checkFeedback, checkOpen, Decision, decisionOf, nvzWords, TokenKind, whyNotDecide } from './domain/artwork-rules';
import { optionNamesById } from '../masters/process-option-views';
import { hashOf, isSecret, newSecret, sameDevice } from './domain/tokens';
import { fingerprintApproved } from './artwork-fingerprint.service';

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
}

type Token = typeof artworkTokens.$inferSelect;

/**
 * The client's approval page (public: no sign-in; the link is the key). The link names the company and carries a
 * token whose SHA-256 is looked up; a wrong company, token or format all get the same answer. The first device that
 * opens a link is bound to it: its id (one this browser already has, else a new random one) is returned as a cookie
 * and a header, and every later call must present it; nothing else (no header, no sign-in) passes the check.
 * Viewers see the design and never decide; a decision is taken once, only on the latest entry, while waiting.
 */
@Injectable()
export class ArtworkApprovalService {
  constructor(
    private readonly db: DbService,
    private readonly docs: DocumentService,
    private readonly outbox: OutboxService,
    private readonly sobs: SobService,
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

  /**
   * The design for the link's recipient. The first open binds the device (the only write); `deviceId` is then the
   * id to keep (cookie / header), else null
   */
  async view(company: string, rawToken: string, presented: string | null) {
    return this.forLink(company, rawToken, async (ctx, token) => {
      let deviceId: string | null = null;
      if (!token.deviceHash) {
        const device = isSecret(presented) ? presented : newSecret().raw;
        const bound = await ctx.tx.update(artworkTokens).set({ deviceHash: hashOf(device), deviceBoundAt: new Date() })
          .where(and(eq(artworkTokens.id, token.id), isNull(artworkTokens.deviceHash))).returning({ id: artworkTokens.id });
        if (bound.length) {
          deviceId = device;
        } else {
          // Opened at the same moment elsewhere: that device won
          const [now] = await ctx.tx.select({ deviceHash: artworkTokens.deviceHash }).from(artworkTokens).where(eq(artworkTokens.id, token.id));
          if (!sameDevice(now.deviceHash as string, presented)) throw new DomainError(OTHER_DEVICE, 403);
        }
      } else if (!sameDevice(token.deviceHash, presented)) {
        throw new DomainError(OTHER_DEVICE, 403);
      }
      return { data: await this.page(ctx, token), deviceId };
    });
  }

  /** The client's decision through the link (Approve / Need Correction / Reject) with their notes, marks and attachment */
  async decide(company: string, rawToken: string, presented: string | null, input: FeedbackInput) {
    return this.forLink(company, rawToken, async (ctx, token) => {
      if (!token.deviceHash) throw new DomainError('Open the approval link first', 403);
      if (!sameDevice(token.deviceHash, presented)) throw new DomainError(OTHER_DEVICE, 403);
      // One decision at a time on an ArtWork
      await ctx.tx.execute(sql`select id from artworks where id = ${token.artworkId} for update`);
      const state = await this.state(ctx, token);
      const why = whyNotDecide(state.link);
      if (why) throw new DomainError(why, token.kind === 'viewer' ? 403 : 409);
      const decision = decisionOf(input.decision);
      const feedback = checkFeedback(input);
      if (decision === 'approved' && state.entry.attachmentRequired && !feedback.attachmentUrl) throw new DomainError('Attach the signed copy of the design before approving it', 422);
      await ctx.tx.insert(artworkDecisions).values({ tenantId: ctx.tenantId, artworkId: token.artworkId, versionId: token.versionId, tokenId: token.id, decision, email: token.email, ...feedback });
      const by = `${token.email}${feedback.clientName ? ` (${feedback.clientName})` : ''}`;
      await this.docs.transition(ctx, { id: token.artworkId, action: ACTION[decision], reason: `By ${by}${feedback.notes ? `: ${feedback.notes}` : ''}` });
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
    const doc = await this.docs.get(ctx, token.artworkId);
    const [aw] = await ctx.tx.select().from(artworks).where(eq(artworks.id, token.artworkId)).limit(1);
    const decisions = await ctx.tx.select().from(artworkDecisions).where(eq(artworkDecisions.artworkId, token.artworkId));
    const { order, sizeInMm } = await this.sobs.get(ctx, aw.sobId);
    const why = whyNotDecide(link) ?? (doc.status === 'approval_pending' ? null : `This ArtWork is ${doc.status.replace(/_/g, ' ')}`);
    const mine = decisions.find((d) => d.versionId === entry.id);
    // The Foil type master's names (the page words the SOB's foils by them): the page has no sign-in to read the master
    const foils = await ctx.tx.select({ name: processOptions.name }).from(processOptions).where(and(eq(processOptions.kind, 'foil_type'), eq(processOptions.status, 1)));
    const nvzNames = await optionNamesById(ctx, aw.nvzIds);
    return {
      foilTypes: foils.map((f) => f.name),
      artworkId: token.artworkId, number: doc.label, status: doc.status, artworkNumber: order.artworkNumber, clientArtworkNumber: aw.clientArtworkNumber, clientName: order.clientName, productName: order.productName,
      quantity: order.quantity, gsm: order.gsm, sizeInMm, batches: order.batches.map((b) => ({ name: b.name, quantity: b.quantity, mfgDate: b.mfgDate, expDate: b.expDate })),
      nvz: nvzWords(aw, (a) => nvzNames.get(a) ?? a), otherNvz: aw.otherNvz,
      link: { kind: token.kind, email: token.email, version: entry.versionNumber, entryNo: entry.entryNo, viewer: token.kind === 'viewer', latest: link.latest, canDecide: why === null, whyNot: why, expiresAt: token.expiresAt },
      design: { version: entry.versionNumber, driveLinks: entry.driveLinks, pages: entry.pages, imageUrl: entry.imageUrl, attachmentRequired: entry.attachmentRequired, sentAt: entry.createdAt },
      decision: mine ? { decision: mine.decision, clientName: mine.clientName, notes: mine.notes, annotations: mine.annotations, attachmentUrl: mine.attachmentUrl, decidedAt: mine.decidedAt } : null,
      versions: entries.map((e) => {
        const d = decisions.find((x) => x.versionId === e.id);
        return { version: e.versionNumber, entryNo: e.entryNo, kind: e.kind, sentAt: e.createdAt, decision: d?.decision ?? null, decidedAt: d?.decidedAt ?? null, clientName: d?.clientName ?? null, notes: d?.notes ?? null };
      }),
    };
  }
}
