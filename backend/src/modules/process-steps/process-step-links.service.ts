import { Injectable } from '@nestjs/common';
import { and, asc, count, desc, eq, isNull, sql } from 'drizzle-orm';
import { DocumentService } from '../../core/documents/documents.service';
import { DomainError } from '../../core/domain-error';
import { OutboxService } from '../../core/events/outbox.service';
import { Ctx, DbService } from '../../db/db.service';
import { processStepResponses, processStepReviews, processStepRounds, processSteps, processStepTokens, tenants } from '../../db/schema';
import { checkResponse, MAX_RESPONSES, plateStatusOf, STEP_KINDS, StepKind, vendorDetails, whyNotRespond } from './domain/process-step-rules';
import { hashOf, isSecret } from './domain/tokens';
import { PS, PS_RESPONSE } from './process-steps.service';

/** One answer for a wrong company, a wrong / expired / withdrawn token, or a wrong format: nothing tells them apart */
const NOT_VALID = 'This link is not valid';

export interface ResponseInput { answer?: string; message?: string; attachmentUrl?: string | null }

type Token = typeof processStepTokens.$inferSelect;

/**
 * The vendor's tracking page (public: no sign-in; the link is the key). The link names the company and carries a
 * token whose SHA-256 is looked up; it works until it expires, is withdrawn (sent again) or its step is cancelled.
 * No device lock: a vendor forwards it inside the shop (owner decision 2026-10-30). Opening it marks the step viewed
 * the first time (the only write a view makes); the vendor answers on the page (ready / needs a change, a message,
 * one attachment link), never by email (no inbox is read).
 */
@Injectable()
export class ProcessStepLinksService {
  constructor(
    private readonly db: DbService,
    private readonly docs: DocumentService,
    private readonly outbox: OutboxService,
  ) {}

  /** Runs `work` for the link's company and token (one transaction), or refuses the link (always the same 404) */
  private async forLink<T>(company: string, rawToken: string, work: (ctx: Ctx, token: Token) => Promise<T>): Promise<T> {
    if (!isSecret(rawToken) || typeof company !== 'string' || company.length > 50) throw new DomainError(NOT_VALID, 404);
    const [tenant] = await this.db.db.select({ id: tenants.id }).from(tenants).where(and(eq(tenants.code, company), eq(tenants.status, 1))).limit(1);
    if (!tenant) throw new DomainError(NOT_VALID, 404);
    return this.db.inContext({ tenantId: tenant.id }, async (ctx) => {
      const [token] = await ctx.tx.select().from(processStepTokens).where(eq(processStepTokens.tokenHash, hashOf(rawToken))).limit(1);
      if (!token || token.revokedAt || token.expiresAt.getTime() <= Date.now()) throw new DomainError(NOT_VALID, 404);
      return work(ctx, token);
    });
  }

  /** The step locked, its document, and whether the token's round is still its latest */
  private async lockedState(ctx: Ctx, token: Token) {
    await ctx.tx.execute(sql`select id from process_steps where id = ${token.stepId} for update`);
    const [step] = await ctx.tx.select({ currentRound: processSteps.currentRound }).from(processSteps).where(eq(processSteps.id, token.stepId));
    const [round] = await ctx.tx.select({ roundNo: processStepRounds.roundNo }).from(processStepRounds).where(eq(processStepRounds.id, token.roundId));
    return { doc: await this.docs.get(ctx, token.stepId), latest: round.roundNo === step.currentRound };
  }

  /** The page for the link's recipient. The first open of a link is recorded, and the step sent becomes viewed; nothing else writes */
  async view(company: string, rawToken: string) {
    return this.forLink(company, rawToken, async (ctx, token) => {
      if (!token.openedAt) {
        const { doc, latest } = await this.lockedState(ctx, token);
        const opened = await ctx.tx.update(processStepTokens).set({ openedAt: new Date() })
          .where(and(eq(processStepTokens.id, token.id), isNull(processStepTokens.openedAt))).returning({ id: processStepTokens.id });
        if (opened.length && latest && doc.status === 'sent') await this.docs.transition(ctx, { id: token.stepId, action: 'view', reason: `Opened by ${token.email}` });
      }
      return this.page(ctx, token);
    });
  }

  /** The vendor's answer (append-only): while the step waits for them, on the latest round's link */
  async respond(company: string, rawToken: string, input: ResponseInput) {
    return this.forLink(company, rawToken, async (ctx, token) => {
      const { doc, latest } = await this.lockedState(ctx, token);
      if (!latest) throw new DomainError('This link is no longer active: a newer one has been sent', 409);
      const why = whyNotRespond(doc.status, doc.label);
      if (why) throw new DomainError(why, 409);
      const response = checkResponse(input);
      const [{ n }] = await ctx.tx.select({ n: count() }).from(processStepResponses).where(eq(processStepResponses.roundId, token.roundId));
      if (n >= MAX_RESPONSES) throw new DomainError(`At most ${MAX_RESPONSES} responses to one request`, 409);
      await ctx.tx.insert(processStepResponses).values({ tenantId: ctx.tenantId, stepId: token.stepId, roundId: token.roundId, tokenId: token.id, email: token.email, ...response });
      if (!token.openedAt) await ctx.tx.update(processStepTokens).set({ openedAt: new Date() }).where(eq(processStepTokens.id, token.id));
      const said = `${response.answer === 'ready' ? 'Ready' : 'Needs a change'}, from ${token.email}: ${response.message}`.slice(0, 500);
      if (doc.status !== 'responded') await this.docs.transition(ctx, { id: token.stepId, action: 'respond', reason: said });
      await ctx.tx.update(processSteps).set({ updatedAt: new Date() }).where(eq(processSteps.id, token.stepId));
      const [step] = await ctx.tx.select({ kind: processSteps.kind, currentRound: processSteps.currentRound }).from(processSteps).where(eq(processSteps.id, token.stepId));
      await this.outbox.publish(ctx, {
        type: PS_RESPONSE, docType: PS, docId: token.stepId,
        payload: { number: doc.label, kind: step.kind, round: step.currentRound, email: token.email, ...response, notifyInternal: true },
      });
      return this.page(ctx, token);
    });
  }

  /** What the recipient sees: what was sent to them (the round's snapshot), the answers so far and the designer's decision */
  private async page(ctx: Ctx, token: Token) {
    const doc = await this.docs.get(ctx, token.stepId);
    const [step] = await ctx.tx.select({ kind: processSteps.kind, currentRound: processSteps.currentRound }).from(processSteps).where(eq(processSteps.id, token.stepId));
    const [round] = await ctx.tx.select().from(processStepRounds).where(eq(processStepRounds.id, token.roundId));
    const responses = await ctx.tx.select().from(processStepResponses).where(eq(processStepResponses.roundId, round.id)).orderBy(asc(processStepResponses.receivedAt));
    // The designer's latest decision on the round (a decision changed later is a new one)
    const [review] = await ctx.tx.select().from(processStepReviews).where(eq(processStepReviews.roundId, round.id)).orderBy(desc(processStepReviews.decidedAt)).limit(1);
    const latest = round.roundNo === step.currentRound;
    const why = latest ? whyNotRespond(doc.status, doc.label) : 'This link is no longer active: a newer one has been sent';
    const { snapshot } = round;
    return {
      number: doc.label, kind: step.kind, kindLabel: STEP_KINDS[step.kind as StepKind].label, status: doc.status, plateStatus: plateStatusOf(doc.status),
      request: {
        round: round.roundNo, sentAt: round.sentAt, vendorName: round.supplierName, fileUrl: round.fileUrl, fileName: round.fileName, requirements: round.requirements,
        sheetNumber: snapshot.sheetNumber, jobSize: snapshot.jobSize, paperName: snapshot.paperName, sheetQuantity: snapshot.sheetQuantity, machine: snapshot.machine,
        products: snapshot.rows, sides: snapshot.sides, details: vendorDetails(snapshot.details),
      },
      link: { email: token.email, kind: token.kind, expiresAt: token.expiresAt, canRespond: why === null, whyNot: why },
      responses: responses.map((r) => ({ email: r.email, answer: r.answer, message: r.message, attachmentUrl: r.attachmentUrl, receivedAt: r.receivedAt })),
      review: review ? { decision: review.decision, comments: review.comments, fileUrl: review.fileUrl, decidedAt: review.decidedAt } : null,
    };
  }
}
