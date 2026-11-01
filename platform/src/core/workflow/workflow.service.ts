import { Injectable } from '@nestjs/common';
import { and, asc, eq, inArray, sql } from 'drizzle-orm';
import { Ctx } from '../../db/db.service';
import { approvalDecisions, approvalRequests, approvalRules, documents, plants } from '../../db/schema';
import { AuditService } from '../audit/audit.service';
import { assertCan, can, Principal } from '../authz/authz';
import { DocumentTypeRegistry } from '../documents/document-types';
import { DocumentService } from '../documents/documents.service';
import { DomainError } from '../domain-error';
import { OutboxService } from '../events/outbox.service';
import { ApprovalStep, pickRule, validateBand, validateSteps } from './rules';

const num = (v: string | null): number | null => (v === null ? null : Number(v));

/**
 * Approvals (SAP: flexible workflow; Dynamics 365: workflows). Submitting a document picks the approval rule that
 * applies to it and keeps its steps on the request; each step is decided by a holder of its permission for the
 * document's company and plant. Approving your own document needs the step permission's "_own" right (as in the
 * current app), and nobody decides two steps of the same approval (four eyes). The document's lifecycle follows:
 * all steps approved → its approve action; a rejection → its reject action, with the reason.
 */
@Injectable()
export class WorkflowService {
  constructor(
    private readonly types: DocumentTypeRegistry,
    private readonly docs: DocumentService,
    private readonly audit: AuditService,
    private readonly outbox: OutboxService,
  ) {}

  async createRule(ctx: Ctx, input: { docType: string; name: string; companyId?: string | null; plantId?: string | null; minAmount?: number | null; maxAmount?: number | null; steps: unknown }) {
    const def = this.types.get(input.docType);
    if (!def.approval) throw new DomainError(`${def.label} documents do not go through approval`, 422);
    const min = input.minAmount ?? null;
    const max = input.maxAmount ?? null;
    const steps = validateSteps(input.steps, { bounded: max !== null });
    validateBand(min, max);
    let companyId = input.companyId ?? null;
    if (input.plantId) {
      const [plant] = await ctx.tx.select({ companyId: plants.companyId }).from(plants).where(eq(plants.id, input.plantId)).limit(1);
      if (!plant) throw new DomainError('Plant not found', 404);
      if (companyId && companyId !== plant.companyId) throw new DomainError('That plant belongs to another company', 422);
      companyId = plant.companyId;
    }
    const [rule] = await ctx.tx.insert(approvalRules).values({
      tenantId: ctx.tenantId, docType: input.docType, name: input.name.trim(), companyId, plantId: input.plantId ?? null,
      minAmount: min === null ? null : String(min), maxAmount: max === null ? null : String(max), steps,
    }).returning();
    await this.audit.record(ctx, { docType: 'APPROVAL_RULE', docId: rule.id, action: 'create', changes: [{ field: 'rule', from: null, to: { docType: input.docType, companyId, plantId: input.plantId ?? null, min, max, steps } }] });
    return rule;
  }

  /** Submit a document for approval (its amount picks the rule). No steps: approved at once */
  async submit(ctx: Ctx, { docId, amount = null }: { docId: string; amount?: number | null }) {
    const doc = await this.docs.get(ctx, docId);
    const def = this.types.get(doc.docType);
    if (!def.approval) throw new DomainError(`${def.label} documents do not go through approval`, 422);
    await this.docs.transition(ctx, { id: docId, action: def.approval.submit });
    const rules = await ctx.tx.select().from(approvalRules).where(and(eq(approvalRules.docType, doc.docType), eq(approvalRules.status, 1)));
    const rule = pickRule(rules.map((r) => ({ ...r, minAmount: num(r.minAmount), maxAmount: num(r.maxAmount), steps: r.steps as ApprovalStep[] })),
      { companyId: doc.companyId, plantId: doc.plantId, amount });
    const steps = rule ? rule.steps : def.approval.defaultSteps;
    const [request] = await ctx.tx.insert(approvalRequests).values({
      tenantId: ctx.tenantId, docId, ruleId: rule?.id ?? null, amount: amount === null ? null : String(amount), steps,
      status: steps.length ? 'pending' : 'approved', submittedBy: ctx.userId, decidedAt: steps.length ? null : new Date(),
    }).returning();
    if (!steps.length) await this.docs.transition(ctx, { id: docId, action: def.approval.approve });
    return { requestId: request.id, status: request.status, steps, rule: rule ? { id: rule.id } : null };
  }

  /**
   * Lock a pending approval and check this user may decide its current step: the step's right for the document's
   * company / plant, the "_own" right for their own document, and not a second step of the same approval
   */
  async assertMayDecide(ctx: Ctx, actor: Principal, requestId: string) {
    const res = await ctx.tx.execute<{ doc_id: string; steps: ApprovalStep[]; current_step: number; status: string; submitted_by: string | null }>(sql`
      select doc_id, steps, current_step, status, submitted_by from approval_requests where id = ${requestId} for update`);
    const request = res.rows[0];
    if (!request) throw new DomainError('Approval not found', 404);
    const doc = await this.docs.get(ctx, request.doc_id);
    if (request.status !== 'pending') throw new DomainError(`${doc.label} is already ${request.status}`, 409);
    const { approval, label } = this.types.get(doc.docType);
    if (!approval) throw new DomainError(`${label} documents do not go through approval`, 422);
    const step = request.steps[request.current_step];
    const org = { companyId: doc.companyId, plantId: doc.plantId };
    assertCan(actor, step.permission, org, `decide "${step.label}" on ${doc.label}`);
    if ((request.submitted_by === actor.userId || doc.createdBy === actor.userId) && !can(actor, `${step.permission}_own`, org)) {
      throw new DomainError(`${doc.label} is your own: deciding it needs the right ${step.permission}_own`, 403);
    }
    const earlier = await ctx.tx.select({ step: approvalDecisions.step }).from(approvalDecisions)
      .where(and(eq(approvalDecisions.requestId, requestId), eq(approvalDecisions.userId, actor.userId))).limit(1);
    if (earlier.length) throw new DomainError(`You decided step ${earlier[0].step + 1} of ${doc.label}: "${step.label}" needs someone else`, 403);
    return { request, doc, step, approval };
  }

  /**
   * A document withdrawn while it waited for approval (an MR cancelled before its review): its pending requests end
   * as withdrawn, so no approver's inbox keeps them and no decision can be made on them any more
   */
  async withdraw(ctx: Ctx, docId: string) {
    await ctx.tx.update(approvalRequests).set({ status: 'withdrawn', decidedAt: new Date() }).where(and(eq(approvalRequests.docId, docId), eq(approvalRequests.status, 'pending')));
  }

  async decide(ctx: Ctx, actor: Principal, { requestId, decision, comment }: { requestId: string; decision: 'approve' | 'reject'; comment?: string }) {
    if (decision !== 'approve' && decision !== 'reject') throw new DomainError('The decision is approve or reject', 422);
    const { request, doc, step, approval } = await this.assertMayDecide(ctx, actor, requestId);
    if (decision === 'reject' && !comment?.trim()) throw new DomainError('A reason is required to reject', 422);

    await ctx.tx.insert(approvalDecisions).values({ tenantId: ctx.tenantId, requestId, step: request.current_step, decision, comment: comment?.trim() || null, userId: actor.userId });
    const last = request.current_step + 1 >= request.steps.length;
    if (decision === 'reject') {
      await ctx.tx.update(approvalRequests).set({ status: 'rejected', decidedAt: new Date() }).where(eq(approvalRequests.id, requestId));
      await this.docs.transition(ctx, { id: doc.id, action: approval.reject, reason: comment });
      return { status: 'rejected', document: doc.label };
    }
    if (!last) {
      await ctx.tx.update(approvalRequests).set({ currentStep: request.current_step + 1 }).where(eq(approvalRequests.id, requestId));
      await this.outbox.publish(ctx, { type: `${doc.docType}.approval_step`, docType: doc.docType, docId: doc.id, payload: { number: doc.number, approvedStep: step.label, nextStep: request.steps[request.current_step + 1].label } });
      return { status: 'pending', document: doc.label, nextStep: request.steps[request.current_step + 1].label };
    }
    await ctx.tx.update(approvalRequests).set({ status: 'approved', decidedAt: new Date() }).where(eq(approvalRequests.id, requestId));
    await this.docs.transition(ctx, { id: doc.id, action: approval.approve });
    return { status: 'approved', document: doc.label };
  }

  /**
   * Pending approvals (all, or one document's) with what deciding them needs: the document's company / plant and who
   * made it, the steps and the current one; and which of them this user decided a step of already (four eyes)
   */
  private async pendingFor(ctx: Ctx, actor: Principal, docId?: string) {
    const pending = await ctx.tx.select({
      requestId: approvalRequests.id, docId: documents.id, docType: documents.docType, number: documents.number, companyId: documents.companyId,
      plantId: documents.plantId, createdBy: documents.createdBy, steps: approvalRequests.steps, currentStep: approvalRequests.currentStep,
      amount: approvalRequests.amount, submittedBy: approvalRequests.submittedBy, submittedAt: approvalRequests.createdAt,
    }).from(approvalRequests).innerJoin(documents, eq(documents.id, approvalRequests.docId))
      .where(and(eq(approvalRequests.status, 'pending'), docId ? eq(approvalRequests.docId, docId) : undefined)).orderBy(asc(approvalRequests.createdAt), asc(documents.number));
    const decidedByMe = new Set((pending.length ? await ctx.tx.select({ requestId: approvalDecisions.requestId }).from(approvalDecisions)
      .where(and(eq(approvalDecisions.userId, actor.userId), inArray(approvalDecisions.requestId, pending.map((p) => p.requestId)))) : []).map((d) => d.requestId));
    return { pending, decidedByMe };
  }

  /**
   * May this user decide the current step of this pending approval: the step's right for the document's company /
   * plant, its "_own" right on their own document, and not a second step of it (as decide checks)
   */
  private mayDecide(actor: Principal, p: Awaited<ReturnType<WorkflowService['pendingFor']>>['pending'][number], decidedByMe: Set<string>): boolean {
    const step = (p.steps as ApprovalStep[])[p.currentStep];
    const org = { companyId: p.companyId, plantId: p.plantId };
    const own = p.submittedBy === actor.userId || p.createdBy === actor.userId;
    return can(actor, step.permission, org) && (!own || can(actor, `${step.permission}_own`, org)) && !decidedByMe.has(p.requestId);
  }

  /** The approvals waiting for this user: their current step is one they may decide (not their own without the right) */
  async inbox(ctx: Ctx, actor: Principal) {
    const { pending, decidedByMe } = await this.pendingFor(ctx, actor);
    return pending.filter((p) => this.mayDecide(actor, p, decidedByMe)).map((p) => ({
      requestId: p.requestId, docId: p.docId, docType: p.docType, number: p.number, amount: num(p.amount),
      step: (p.steps as ApprovalStep[])[p.currentStep].label, stepNo: p.currentStep + 1, steps: (p.steps as ApprovalStep[]).length, submittedAt: p.submittedAt,
    }));
  }

  /**
   * Is an approval of this document waiting for this user (one they may decide now, as in their inbox)? Whoever may
   * decide it sees the document's approvals without its read right (owner decision 2026-10-31)
   */
  async waitsFor(ctx: Ctx, actor: Principal, docId: string): Promise<boolean> {
    const { pending, decidedByMe } = await this.pendingFor(ctx, actor, docId);
    return pending.some((p) => this.mayDecide(actor, p, decidedByMe));
  }

  /**
   * The approvals of this document in which this user decided a step (owner decision 2026-10-31, SAP: a workflow's log
   * stays visible to those who took part in it): their ids, newest first; none when they decided nothing on it
   */
  async decidedBy(ctx: Ctx, actor: Pick<Principal, 'userId'>, docId: string): Promise<string[]> {
    const rows = await ctx.tx.selectDistinct({ requestId: approvalRequests.id, at: approvalRequests.createdAt }).from(approvalRequests)
      .innerJoin(approvalDecisions, eq(approvalDecisions.requestId, approvalRequests.id))
      .where(and(eq(approvalRequests.docId, docId), eq(approvalDecisions.userId, actor.userId))).orderBy(sql`${approvalRequests.createdAt} desc`);
    return rows.map((r) => r.requestId);
  }

  /** A document's approvals (newest first) with every decision; `only`: just these approvals of it */
  async history(ctx: Ctx, docId: string, only?: string[]) {
    const requests = await ctx.tx.select().from(approvalRequests)
      .where(and(eq(approvalRequests.docId, docId), only ? (only.length ? inArray(approvalRequests.id, only) : sql`false`) : undefined)).orderBy(sql`${approvalRequests.createdAt} desc`);
    const decisions = requests.length ? await ctx.tx.select().from(approvalDecisions).where(inArray(approvalDecisions.requestId, requests.map((r) => r.id))).orderBy(asc(approvalDecisions.at)) : [];
    return requests.map((r) => ({
      requestId: r.id, status: r.status, amount: num(r.amount), steps: r.steps, currentStep: r.currentStep, submittedBy: r.submittedBy, submittedAt: r.createdAt, decidedAt: r.decidedAt,
      decisions: decisions.filter((d) => d.requestId === r.id).map((d) => ({ step: d.step + 1, decision: d.decision, comment: d.comment, userId: d.userId, at: d.at })),
    }));
  }
}
