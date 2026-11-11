import { Injectable } from '@nestjs/common';
import { and, asc, desc, eq, gte, ilike, isNull, lte, ne, or } from 'drizzle-orm';
import { AuditService } from '../../core/audit/audit.service';
import { diff } from '../../core/audit/diff';
import { DomainError } from '../../core/domain-error';
import { Ctx } from '../../db/db.service';
import { companies, items, materialRules, processOptions } from '../../db/schema';
import { idOf, optionalText, statusOf, textOf } from '../../common/fields';
import { likeText } from '../../common/like';
import { localToday } from '../../common/local-dates';
import { checkDates, versionChange } from '../../common/versions';
import { assertBought } from './domain/item-types';
import { checkBasis, MaterialRule, NORM_BASES, NormBasis, normBasisOf, normQuantityOf, OPTION_KIND_OF, ratePerOf, wastePctOf } from './domain/material-norms';
import { OPERATION_KINDS, OperationKind, operationKindOf } from './domain/operations';
import { unitOf } from './domain/units';
import { ItemsService } from './items.service';
import { MaterialRuleHooks } from './material-rule-hooks';

export interface MaterialRuleInput {
  operation?: string;
  processOptionId?: string | null;
  itemId?: string;
  basis?: string;
  quantity?: number | string;
  uom?: string;
  wastePct?: unknown;
  ratePer?: unknown;
  effectiveFrom?: unknown;
  notes?: string | null;
  reason?: string;
}

/**
 * Material rules (decision 18; phase 2): the material an operation, or one of its options, uses and how much (per printing
 * sheet, m², piece, plate, impression, job or Kg, in one of the item's units). The option is one of that operation's kind
 * (a lamination for lamination); the material an active item that is bought. A rule starts as a draft and only an approved
 * one is read for a job. A draft is changed where it stands; a change of an approved rule's figures is a new draft, and the
 * rule in force stays until that draft is approved and closes it the day before its start date. Kept by the production
 * head, tenant-wide.
 */
@Injectable()
export class MaterialRulesService {
  constructor(
    private readonly audit: AuditService,
    private readonly items: ItemsService,
    private readonly hooks: MaterialRuleHooks,
  ) {}

  private async today(ctx: Ctx) {
    const [c] = await ctx.tx.select({ timeZone: companies.timeZone }).from(companies).orderBy(asc(companies.code)).limit(1);
    return localToday(c?.timeZone ?? 'Asia/Kolkata');
  }

  private async optionOf(ctx: Ctx, operation: OperationKind, given: unknown): Promise<string | null> {
    if (given === undefined || given === null || given === '') return null;
    const kind = OPTION_KIND_OF[operation];
    if (!kind) throw new DomainError(`${OPERATION_KINDS[operation].label} has no options: the rule is for the operation`, 422);
    const [o] = await ctx.tx.select({ id: processOptions.id, kind: processOptions.kind, name: processOptions.name, status: processOptions.status }).from(processOptions)
      .where(eq(processOptions.id, idOf(given, 'option'))).limit(1);
    if (!o) throw new DomainError('Option not found', 404);
    if (o.kind !== kind) throw new DomainError(`${o.name} is not a ${kind} option`, 422);
    if (o.status !== 1) throw new DomainError(`${o.name} is inactive`, 422);
    return o.id;
  }

  /** The material: active, bought; the unit one of its own (its stock unit or a purchase unit) */
  private async itemOf(ctx: Ctx, given: unknown, uomGiven: unknown) {
    const item = await this.items.get(ctx, idOf(given, 'item'));
    if (item.status !== 1) throw new DomainError(`${item.name} is inactive`, 422);
    assertBought(item);
    const uom = textOf(uomGiven) ? unitOf(textOf(uomGiven)) : item.stockUom;
    if (uom !== item.stockUom && !item.purchaseUoms.some((u) => u.uom === uom)) throw new DomainError(`${uom} is not one of ${item.name}'s units (${[item.stockUom, ...item.purchaseUoms.map((u) => u.uom)].join(', ')})`, 422);
    return { itemId: item.id, uom };
  }

  private same = (key: { operation: string; processOptionId: string | null; itemId: string }) => and(
    eq(materialRules.operation, key.operation), key.processOptionId ? eq(materialRules.processOptionId, key.processOptionId) : isNull(materialRules.processOptionId),
    eq(materialRules.itemId, key.itemId), eq(materialRules.status, 1),
  );

  /** Refused when the subject already has a rule to change: in force, waiting, or a draft */
  private async assertFree(ctx: Ctx, key: { operation: string; processOptionId: string | null; itemId: string }, exceptId?: string) {
    const today = await this.today(ctx);
    const [other] = await ctx.tx.select({ id: materialRules.id }).from(materialRules).where(and(
      this.same(key), exceptId ? ne(materialRules.id, exceptId) : undefined, or(isNull(materialRules.effectiveTo), gte(materialRules.effectiveTo, today)),
    )).limit(1);
    if (other) throw new DomainError('That operation already has an active rule for that material: edit it', 409);
  }

  private startOf(given: unknown, today: string) {
    return checkDates({ effectiveFrom: given === undefined || given === null || given === '' ? today : given }, today).effectiveFrom;
  }

  async create(ctx: Ctx, input: MaterialRuleInput) {
    const operation = operationKindOf(input.operation);
    const processOptionId = await this.optionOf(ctx, operation, input.processOptionId);
    const { itemId, uom } = await this.itemOf(ctx, input.itemId, input.uom);
    const basis = normBasisOf(input.basis);
    checkBasis(operation, basis);
    const quantity = normQuantityOf(input.quantity);
    const wastePct = wastePctOf(input.wastePct);
    const ratePer = ratePerOf(input.ratePer, basis);
    await this.assertFree(ctx, { operation, processOptionId, itemId });
    const [row] = await ctx.tx.insert(materialRules).values({
      tenantId: ctx.tenantId, operation, processOptionId, itemId, basis, quantity: String(quantity), uom, ratePer, wastePct: wastePct === null ? null : String(wastePct), effectiveFrom: this.startOf(input.effectiveFrom, await this.today(ctx)),
      notes: optionalText(input.notes, 'Notes', 500), createdBy: ctx.userId,
    }).returning({ id: materialRules.id });
    await this.audit.record(ctx, { docType: 'MATERIAL_RULE', docId: row.id, action: 'create', changes: [{ field: 'rule', from: null, to: `${operation}: ${quantity} ${uom} ${NORM_BASES[basis]}` }] });
    return this.get(ctx, row.id);
  }

  /** Its figures; the operation, option and material stay (another is another rule). An approved rule's figures change in a new draft, a note where it stands */
  async update(ctx: Ctx, id: string, input: MaterialRuleInput) {
    const before = await this.get(ctx, id);
    if ((input.operation !== undefined && operationKindOf(input.operation) !== before.operation) || (input.itemId !== undefined && input.itemId !== before.itemId)
      || (input.processOptionId !== undefined && (input.processOptionId || null) !== before.processOptionId)) {
      throw new DomainError('A rule\'s operation, option and material stay: make another rule, and make this one inactive', 422);
    }
    const basis = input.basis === undefined ? before.basis : normBasisOf(input.basis);
    checkBasis(before.operation, basis);
    const { uom } = input.uom === undefined ? { uom: before.uom } : await this.itemOf(ctx, before.itemId, input.uom);
    const today = await this.today(ctx);
    const effectiveFrom = input.effectiveFrom === undefined ? (before.effectiveFrom < today ? today : before.effectiveFrom) : this.startOf(input.effectiveFrom, today);
    const after = {
      basis, uom, ratePer: ratePerOf(input.ratePer === undefined ? before.ratePer : input.ratePer, basis), quantity: input.quantity === undefined ? before.quantity : normQuantityOf(input.quantity), wastePct: input.wastePct === undefined ? before.wastePct : wastePctOf(input.wastePct),
      notes: input.notes === undefined ? before.notes : optionalText(input.notes, 'Notes', 500), effectiveFrom,
    };
    const figures = diff(before, { ...before, ...after }, ['basis', 'uom', 'quantity', 'ratePer', 'wastePct']);
    const dated = before.approvalStatus === 'draft' && after.effectiveFrom !== before.effectiveFrom;
    const notes = diff(before, { ...before, ...after }, ['notes']);
    if (!figures.length && !notes.length && !dated) return before;
    const values = { basis, uom, ratePer: after.ratePer, quantity: String(after.quantity), wastePct: after.wastePct === null ? null : String(after.wastePct), notes: after.notes, effectiveFrom: after.effectiveFrom };
    if (before.approvalStatus === 'approved' && figures.length) {
      const [draft] = await ctx.tx.select({ id: materialRules.id }).from(materialRules).where(and(this.same(before), eq(materialRules.approvalStatus, 'draft'))).limit(1);
      if (draft) {
        await ctx.tx.update(materialRules).set({ ...values, updatedAt: new Date() }).where(eq(materialRules.id, draft.id));
        await this.audit.record(ctx, { docType: 'MATERIAL_RULE', docId: draft.id, action: 'update', changes: figures, reason: optionalText(input.reason, 'Reason') });
        return this.get(ctx, draft.id);
      }
      const [row] = await ctx.tx.insert(materialRules).values({ tenantId: ctx.tenantId, operation: before.operation, processOptionId: before.processOptionId, itemId: before.itemId, ...values, createdBy: ctx.userId }).returning({ id: materialRules.id });
      await this.audit.record(ctx, { docType: 'MATERIAL_RULE', docId: row.id, action: 'create', changes: figures, reason: optionalText(input.reason, 'Reason') });
      return this.get(ctx, row.id);
    }
    const changes = [...figures, ...notes];
    await ctx.tx.update(materialRules).set(before.approvalStatus === 'approved' ? { notes: after.notes, updatedAt: new Date() } : { ...values, updatedAt: new Date() }).where(eq(materialRules.id, id));
    await this.audit.record(ctx, { docType: 'MATERIAL_RULE', docId: id, action: 'update', changes, reason: optionalText(input.reason, 'Reason') });
    return this.get(ctx, id);
  }

  /** A draft approved: read for jobs from its start date, the version before it closed the day before. Its material must still be usable */
  async approve(ctx: Ctx, id: string) {
    const rule = await this.get(ctx, id);
    if (rule.status !== 1) throw new DomainError('This rule is inactive: activate it first', 409);
    if (rule.approvalStatus === 'approved') throw new DomainError('This rule is already approved', 409);
    await this.itemOf(ctx, rule.itemId, rule.uom);
    const today = await this.today(ctx);
    const from = rule.effectiveFrom < today ? today : rule.effectiveFrom;
    const live = await ctx.tx.select({ id: materialRules.id, effectiveFrom: materialRules.effectiveFrom, effectiveTo: materialRules.effectiveTo }).from(materialRules)
      .where(and(this.same(rule), eq(materialRules.approvalStatus, 'approved')));
    const change = versionChange(live, from);
    if (change.kind === 'correct') await ctx.tx.update(materialRules).set({ status: 0, updatedAt: new Date() }).where(eq(materialRules.id, change.id));
    if (change.kind === 'close') {
      await ctx.tx.update(materialRules).set({ effectiveTo: change.closeOn, updatedAt: new Date() }).where(eq(materialRules.id, change.id));
      await this.audit.record(ctx, { docType: 'MATERIAL_RULE', docId: change.id, action: 'update', changes: [{ field: 'effectiveTo', from: null, to: change.closeOn }] });
    }
    await ctx.tx.update(materialRules).set({ approvalStatus: 'approved', approvedBy: ctx.userId, approvedAt: new Date(), effectiveFrom: from, updatedAt: new Date() }).where(eq(materialRules.id, id));
    await this.audit.record(ctx, { docType: 'MATERIAL_RULE', docId: id, action: 'update', changes: [{ field: 'approvalStatus', from: 'draft', to: 'approved' }] });
    await this.hooks.runChanged(ctx, { ruleId: id, operation: rule.operation });
    return this.get(ctx, id);
  }

  async setStatus(ctx: Ctx, id: string, status: unknown, reason?: string) {
    const to = statusOf(status);
    const before = await this.get(ctx, id);
    if (before.status === to) return before;
    if (to === 1) await this.assertFree(ctx, before, id);
    await ctx.tx.update(materialRules).set({ status: to, updatedAt: new Date() }).where(eq(materialRules.id, id));
    await this.audit.record(ctx, { docType: 'MATERIAL_RULE', docId: id, action: 'update', changes: [{ field: 'status', from: before.status, to }], reason: optionalText(reason, 'Reason') });
    // Only an approved rule is read by a job: a draft going inactive changes nothing
    if (before.approvalStatus === 'approved') await this.hooks.runChanged(ctx, { ruleId: id, operation: before.operation });
    return this.get(ctx, id);
  }

  private async rows(ctx: Ctx, where: ReturnType<typeof and>) {
    const rows = await ctx.tx.select({
      id: materialRules.id, operation: materialRules.operation, processOptionId: materialRules.processOptionId, optionName: processOptions.name, itemId: materialRules.itemId,
      itemCode: items.code, itemName: items.name, basis: materialRules.basis, quantity: materialRules.quantity, uom: materialRules.uom, ratePer: materialRules.ratePer, wastePct: materialRules.wastePct, notes: materialRules.notes,
      approvalStatus: materialRules.approvalStatus, approvedBy: materialRules.approvedBy, approvedAt: materialRules.approvedAt, effectiveFrom: materialRules.effectiveFrom, effectiveTo: materialRules.effectiveTo,
      status: materialRules.status, createdAt: materialRules.createdAt, updatedAt: materialRules.updatedAt,
    }).from(materialRules).innerJoin(items, eq(items.id, materialRules.itemId)).leftJoin(processOptions, eq(processOptions.id, materialRules.processOptionId))
      .where(where).orderBy(asc(materialRules.operation), asc(processOptions.name), asc(items.name), desc(materialRules.effectiveFrom));
    return rows.map((r) => ({
      ...r, operation: r.operation as OperationKind, operationLabel: OPERATION_KINDS[r.operation as OperationKind].label, basis: r.basis as NormBasis,
      basisLabel: NORM_BASES[r.basis as NormBasis], quantity: Number(r.quantity), wastePct: r.wastePct === null ? null : Number(r.wastePct),
    }));
  }

  async get(ctx: Ctx, id: string) {
    const [r] = await this.rows(ctx, and(eq(materialRules.id, id)));
    if (!r) throw new DomainError('Material rule not found', 404);
    return r;
  }

  /** ?operation=lamination: one operation's; ?search; active and not ended unless ?status=all (every version) */
  async list(ctx: Ctx, query: { operation?: string; status?: string; search?: string }) {
    const words = textOf(query.search);
    return this.rows(ctx, and(
      query.status === 'all' ? undefined : eq(materialRules.status, query.status === '0' ? 0 : 1),
      query.status === 'all' ? undefined : or(isNull(materialRules.effectiveTo), gte(materialRules.effectiveTo, await this.today(ctx))),
      textOf(query.operation) ? eq(materialRules.operation, operationKindOf(query.operation)) : undefined,
      words ? or(ilike(items.name, likeText(words)), ilike(items.code, likeText(words))) : undefined,
    ));
  }

  /** The rules a job reads today: approved, active and in force, as the norms take them (a Job Card's MR) */
  async active(ctx: Ctx): Promise<MaterialRule[]> {
    const today = await this.today(ctx);
    return (await this.rows(ctx, and(eq(materialRules.status, 1), eq(materialRules.approvalStatus, 'approved'), lte(materialRules.effectiveFrom, today), or(isNull(materialRules.effectiveTo), gte(materialRules.effectiveTo, today)))))
      .map((r) => ({ id: r.id, operation: r.operation, processOptionId: r.processOptionId, optionName: r.optionName, itemId: r.itemId, itemName: r.itemName, basis: r.basis, quantity: r.quantity, uom: r.uom, ratePer: r.ratePer, wastePct: r.wastePct }));
  }
}
