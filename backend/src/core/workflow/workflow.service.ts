import { Injectable } from '@nestjs/common';
import { and, asc, eq, inArray, SQL, sql } from 'drizzle-orm';
import { idOf, masterName, optionalText, statusOf } from '../../common/fields';
import { Ctx } from '../../db/db.service';
import { approvalDecisions, approvalRequests, approvalRules, companies, documents, plants } from '../../db/schema';
import { AuditService } from '../audit/audit.service';
import { diff } from '../audit/diff';
import { assertCan, can, Principal } from '../authz/authz';
import { DocumentTypeRegistry } from '../documents/document-types';
import { DocumentService } from '../documents/documents.service';
import { DomainError } from '../domain-error';
import { OutboxService } from '../events/outbox.service';
import { assertHoldsAt } from '../authz/grants';
import { ApprovalStep, assertDecidable, bandAmount, pickRule, validateBand, validateRights, validateSteps } from './rules';

const num = (v: string | null): number | null => (v === null ? null : Number(v));

export interface RuleInput { docType: string; name: unknown; companyId?: string | null; plantId?: string | null; minAmount?: unknown; maxAmount?: unknown; steps: unknown }
/**
 * How a rule from a route is checked: `who` must hold workflow_manage where it applies, and each step's right must be
 * known (`knownRight`, else the rights catalogue the users module hands over with useStepRights)
 */
export interface RuleCheck { knownRight?: (right: string) => boolean; who?: Pick<Principal, 'grants'> }
const MANAGE = 'workflow_manage';
/** A rule's fields a change document follows */
const RULE_FIELDS = ['name', 'companyId', 'plantId', 'minAmount', 'maxAmount', 'steps'];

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

  /** The rights catalogue's check of a step's right (core knows no rights list of its own) */
  private stepRight?: (right: string) => boolean;
  useStepRights(check: (right: string) => boolean) { this.stepRight = check; }

  /**
   * A rule's values checked: each step's right on the catalogue when the rule comes from a route (`who` given) or
   * `knownRight` is; `who` must hold workflow_manage where the rule applies (all companies: for the whole tenant)
   */
  private async ruleValues(ctx: Ctx, input: RuleInput, { knownRight: given, who }: RuleCheck = {}) {
    const knownRight = given ?? (who ? this.stepRight : undefined);
    if (!input.docType) throw new DomainError('Choose the document type', 422);
    const def = this.types.get(input.docType);
    if (!def.approval) throw new DomainError(`${def.label} documents do not go through approval`, 422);
    const name = masterName(input.name, 'An approval rule');
    const minAmount = bandAmount(input.minAmount, 'The lower amount');
    const maxAmount = bandAmount(input.maxAmount, 'The upper amount');
    const steps = validateSteps(input.steps, { bounded: maxAmount !== null });
    if (knownRight) validateRights(steps, knownRight);
    assertDecidable(input.docType, steps);
    validateBand(minAmount, maxAmount);
    let companyId = input.companyId ? idOf(input.companyId, 'company') : null;
    const plantId = input.plantId ? idOf(input.plantId, 'plant') : null;
    if (plantId) {
      const [plant] = await ctx.tx.select({ companyId: plants.companyId }).from(plants).where(eq(plants.id, plantId)).limit(1);
      if (!plant) throw new DomainError('Plant not found', 404);
      if (companyId && companyId !== plant.companyId) throw new DomainError('That plant belongs to another company', 422);
      companyId = plant.companyId;
    } else if (companyId) {
      const [company] = await ctx.tx.select({ id: companies.id }).from(companies).where(eq(companies.id, companyId)).limit(1);
      if (!company) throw new DomainError('Company not found', 404);
    }
    if (who) assertHoldsAt(who, MANAGE, { companyId, plantId }, 'set approval rules');
    return { name, companyId, plantId, minAmount, maxAmount, steps };
  }

  async createRule(ctx: Ctx, input: RuleInput, check: RuleCheck = {}) {
    const { name, companyId, plantId, minAmount: min, maxAmount: max, steps } = await this.ruleValues(ctx, input, check);
    const [rule] = await ctx.tx.insert(approvalRules).values({
      tenantId: ctx.tenantId, docType: input.docType, name, companyId, plantId,
      minAmount: min === null ? null : String(min), maxAmount: max === null ? null : String(max), steps,
    }).returning();
    await this.audit.record(ctx, { docType: 'APPROVAL_RULE', docId: rule.id, action: 'create', changes: [{ field: 'rule', from: null, to: { docType: input.docType, companyId, plantId, min, max, steps } }] });
    return rule;
  }

  /** The document types that go through approval, each with the steps it takes when no rule applies */
  approvalTypes() {
    return this.types.list().flatMap((d) => (d.approval ? [{ type: d.type, label: d.label, defaultSteps: d.approval.defaultSteps }] : []));
  }

  private async rulesWhere(ctx: Ctx, where: SQL | undefined) {
    const rows = await ctx.tx.select({
      id: approvalRules.id, docType: approvalRules.docType, name: approvalRules.name, companyId: approvalRules.companyId, companyName: companies.name, plantId: approvalRules.plantId,
      plantName: plants.name, minAmount: approvalRules.minAmount, maxAmount: approvalRules.maxAmount, steps: approvalRules.steps, status: approvalRules.status, createdAt: approvalRules.createdAt,
    }).from(approvalRules).leftJoin(companies, eq(companies.id, approvalRules.companyId)).leftJoin(plants, eq(plants.id, approvalRules.plantId))
      .where(where).orderBy(asc(approvalRules.docType), asc(approvalRules.createdAt));
    return rows.map((r) => ({ ...r, docTypeLabel: this.types.has(r.docType) ? this.types.get(r.docType).label : r.docType, minAmount: num(r.minAmount), maxAmount: num(r.maxAmount), steps: r.steps as ApprovalStep[] }));
  }

  /** The rules, active ones unless status says 'all' or '0' */
  listRules(ctx: Ctx, query: { status?: string } = {}) {
    return this.rulesWhere(ctx, query.status === 'all' ? undefined : eq(approvalRules.status, query.status === '0' ? 0 : 1));
  }

  private async ruleOf(ctx: Ctx, id: string) {
    const [rule] = await this.rulesWhere(ctx, eq(approvalRules.id, id));
    if (!rule) throw new DomainError('Approval rule not found', 404);
    return rule;
  }

  /**
   * Its name, scope, band and steps (what is not sent stays), checked as a new rule. The document type stays. An approval
   * keeps the steps it started with, so this reaches only documents submitted afterwards
   */
  async updateRule(ctx: Ctx, id: string, input: Partial<RuleInput> & { reason?: unknown }, check: RuleCheck = {}) {
    const before = await this.ruleOf(ctx, id);
    // Where it applies now and where it will: the right for both
    if (check.who) assertHoldsAt(check.who, MANAGE, before, 'change this approval rule');
    if (input.docType !== undefined && input.docType !== before.docType) throw new DomainError('A rule\'s document type stays: make a new rule for another', 422);
    const next = await this.ruleValues(ctx, {
      docType: before.docType, name: input.name === undefined ? before.name : input.name, companyId: input.companyId === undefined ? before.companyId : input.companyId,
      plantId: input.plantId === undefined ? before.plantId : input.plantId, minAmount: input.minAmount === undefined ? before.minAmount : input.minAmount,
      maxAmount: input.maxAmount === undefined ? before.maxAmount : input.maxAmount, steps: input.steps === undefined ? before.steps : input.steps,
    }, check);
    const changes = diff(before, next, RULE_FIELDS);
    if (!changes.length) return before;
    await ctx.tx.update(approvalRules).set({
      ...next, minAmount: next.minAmount === null ? null : String(next.minAmount), maxAmount: next.maxAmount === null ? null : String(next.maxAmount),
    }).where(eq(approvalRules.id, id));
    await this.audit.record(ctx, { docType: 'APPROVAL_RULE', docId: id, action: 'update', changes, reason: optionalText(input.reason, 'Reason') });
    return this.ruleOf(ctx, id);
  }

  /** Active (1) or inactive (0). An inactive rule is passed over by later submissions; approvals already started go on */
  async setRuleStatus(ctx: Ctx, id: string, status: unknown, reason?: unknown, who?: Pick<Principal, 'grants'>) {
    const to = statusOf(status);
    const before = await this.ruleOf(ctx, id);
    if (who) assertHoldsAt(who, MANAGE, before, 'change this approval rule');
    if (before.status === to) return before;
    await ctx.tx.update(approvalRules).set({ status: to }).where(eq(approvalRules.id, id));
    await this.audit.record(ctx, { docType: 'APPROVAL_RULE', docId: id, action: 'update', changes: [{ field: 'status', from: before.status, to }], reason: optionalText(reason, 'Reason') });
    return this.ruleOf(ctx, id);
  }

  /** The steps a document would go through now (its rule, else its type's default), without submitting it */
  async stepsFor(ctx: Ctx, docId: string, amount: number | null = null): Promise<ApprovalStep[]> {
    const doc = await this.docs.get(ctx, docId);
    const def = this.types.get(doc.docType);
    if (!def.approval) return [];
    const rules = await ctx.tx.select().from(approvalRules).where(and(eq(approvalRules.docType, doc.docType), eq(approvalRules.status, 1)));
    const rule = pickRule(rules.map((r) => ({ ...r, minAmount: num(r.minAmount), maxAmount: num(r.maxAmount), steps: r.steps as ApprovalStep[] })),
      { companyId: doc.companyId, plantId: doc.plantId, amount });
    return rule ? rule.steps : def.approval.defaultSteps;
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

  /** The approval waiting on one document: its step, and whether this user may decide it (none: not waiting) */
  async waitingOn(ctx: Ctx, actor: Principal, docId: string) {
    const { pending, decidedByMe } = await this.pendingFor(ctx, actor, docId);
    const p = pending[0];
    if (!p) return null;
    const steps = p.steps as ApprovalStep[];
    return { step: steps[p.currentStep].label, stepNumber: p.currentStep + 1, steps: steps.length, mayDecide: this.mayDecide(actor, p, decidedByMe) };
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
