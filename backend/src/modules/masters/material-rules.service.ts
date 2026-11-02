import { Injectable } from '@nestjs/common';
import { and, asc, eq, isNull, ne } from 'drizzle-orm';
import { AuditService } from '../../core/audit/audit.service';
import { diff } from '../../core/audit/diff';
import { DomainError } from '../../core/domain-error';
import { Ctx } from '../../db/db.service';
import { items, materialRules, processOptions } from '../../db/schema';
import { idOf, optionalText, statusOf, textOf } from '../../common/fields';
import { assertBought } from './domain/item-types';
import { checkBasis, MaterialRule, NORM_BASES, NormBasis, normBasisOf, normQuantityOf, OPTION_KIND_OF } from './domain/material-norms';
import { OPERATION_KINDS, OperationKind, operationKindOf } from './domain/operations';
import { unitOf } from './domain/units';
import { ItemsService } from './items.service';

export interface MaterialRuleInput {
  operation?: string;
  processOptionId?: string | null;
  itemId?: string;
  basis?: string;
  quantity?: number | string;
  uom?: string;
  notes?: string | null;
  reason?: string;
}

/**
 * Material rules (decision 18): the material an operation, or one of its options, uses and how much (per printing
 * sheet, m², piece or plate, in one of the item's units). The Job Card's MR asks what its job's rules give, besides its
 * paper and inks. The option is one of that operation's kind (a lamination for lamination); the material an active
 * item that is bought. One active rule per operation, option and item; kept by the production head, tenant-wide.
 */
@Injectable()
export class MaterialRulesService {
  constructor(
    private readonly audit: AuditService,
    private readonly items: ItemsService,
  ) {}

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

  private async assertFree(ctx: Ctx, key: { operation: string; processOptionId: string | null; itemId: string }, exceptId?: string) {
    const [other] = await ctx.tx.select({ id: materialRules.id }).from(materialRules).where(and(
      eq(materialRules.operation, key.operation), key.processOptionId ? eq(materialRules.processOptionId, key.processOptionId) : isNull(materialRules.processOptionId),
      eq(materialRules.itemId, key.itemId), eq(materialRules.status, 1), exceptId ? ne(materialRules.id, exceptId) : undefined,
    )).limit(1);
    if (other) throw new DomainError('That operation already has an active rule for that material: edit it', 409);
  }

  async create(ctx: Ctx, input: MaterialRuleInput) {
    const operation = operationKindOf(input.operation);
    const processOptionId = await this.optionOf(ctx, operation, input.processOptionId);
    const { itemId, uom } = await this.itemOf(ctx, input.itemId, input.uom);
    const basis = normBasisOf(input.basis);
    checkBasis(operation, basis);
    const quantity = normQuantityOf(input.quantity);
    await this.assertFree(ctx, { operation, processOptionId, itemId });
    const [row] = await ctx.tx.insert(materialRules).values({
      tenantId: ctx.tenantId, operation, processOptionId, itemId, basis, quantity: String(quantity), uom, notes: optionalText(input.notes, 'Notes', 500), createdBy: ctx.userId,
    }).returning({ id: materialRules.id });
    await this.audit.record(ctx, { docType: 'MATERIAL_RULE', docId: row.id, action: 'create', changes: [{ field: 'rule', from: null, to: `${operation}: ${quantity} ${uom} ${NORM_BASES[basis]}` }] });
    return this.get(ctx, row.id);
  }

  /** Its quantity, basis, unit and notes; the operation, option and material stay (another is another rule) */
  async update(ctx: Ctx, id: string, input: MaterialRuleInput) {
    const before = await this.get(ctx, id);
    if ((input.operation !== undefined && operationKindOf(input.operation) !== before.operation) || (input.itemId !== undefined && input.itemId !== before.itemId)
      || (input.processOptionId !== undefined && (input.processOptionId || null) !== before.processOptionId)) {
      throw new DomainError('A rule\'s operation, option and material stay: make another rule, and make this one inactive', 422);
    }
    const basis = input.basis === undefined ? before.basis : normBasisOf(input.basis);
    checkBasis(before.operation, basis);
    const { uom } = input.uom === undefined ? { uom: before.uom } : await this.itemOf(ctx, before.itemId, input.uom);
    const after = { basis, uom, quantity: input.quantity === undefined ? before.quantity : normQuantityOf(input.quantity), notes: input.notes === undefined ? before.notes : optionalText(input.notes, 'Notes', 500) };
    const changes = diff(before, { ...before, ...after }, ['basis', 'uom', 'quantity', 'notes']);
    if (!changes.length) return before;
    await ctx.tx.update(materialRules).set({ ...after, quantity: String(after.quantity), updatedAt: new Date() }).where(eq(materialRules.id, id));
    await this.audit.record(ctx, { docType: 'MATERIAL_RULE', docId: id, action: 'update', changes, reason: optionalText(input.reason, 'Reason') });
    return this.get(ctx, id);
  }

  async setStatus(ctx: Ctx, id: string, status: unknown, reason?: string) {
    const to = statusOf(status);
    const before = await this.get(ctx, id);
    if (before.status === to) return before;
    if (to === 1) await this.assertFree(ctx, before, id);
    await ctx.tx.update(materialRules).set({ status: to, updatedAt: new Date() }).where(eq(materialRules.id, id));
    await this.audit.record(ctx, { docType: 'MATERIAL_RULE', docId: id, action: 'update', changes: [{ field: 'status', from: before.status, to }], reason: optionalText(reason, 'Reason') });
    return this.get(ctx, id);
  }

  private async rows(ctx: Ctx, where: ReturnType<typeof and>) {
    const rows = await ctx.tx.select({
      id: materialRules.id, operation: materialRules.operation, processOptionId: materialRules.processOptionId, optionName: processOptions.name, itemId: materialRules.itemId,
      itemCode: items.code, itemName: items.name, basis: materialRules.basis, quantity: materialRules.quantity, uom: materialRules.uom, notes: materialRules.notes,
      status: materialRules.status, createdAt: materialRules.createdAt, updatedAt: materialRules.updatedAt,
    }).from(materialRules).innerJoin(items, eq(items.id, materialRules.itemId)).leftJoin(processOptions, eq(processOptions.id, materialRules.processOptionId))
      .where(where).orderBy(asc(materialRules.operation), asc(processOptions.name), asc(items.name));
    return rows.map((r) => ({
      ...r, operation: r.operation as OperationKind, operationLabel: OPERATION_KINDS[r.operation as OperationKind].label, basis: r.basis as NormBasis,
      basisLabel: NORM_BASES[r.basis as NormBasis], quantity: Number(r.quantity),
    }));
  }

  async get(ctx: Ctx, id: string) {
    const [r] = await this.rows(ctx, and(eq(materialRules.id, id)));
    if (!r) throw new DomainError('Material rule not found', 404);
    return r;
  }

  /** ?operation=lamination: one operation's; active unless ?status=all */
  async list(ctx: Ctx, query: { operation?: string; status?: string }) {
    return this.rows(ctx, and(
      query.status === 'all' ? undefined : eq(materialRules.status, query.status === '0' ? 0 : 1),
      textOf(query.operation) ? eq(materialRules.operation, operationKindOf(query.operation)) : undefined,
    ));
  }

  /** The active rules, as the norms take them (a Job Card's MR) */
  async active(ctx: Ctx): Promise<MaterialRule[]> {
    return (await this.list(ctx, {})).map((r) => ({ id: r.id, operation: r.operation, processOptionId: r.processOptionId, optionName: r.optionName, itemId: r.itemId, itemName: r.itemName, basis: r.basis, quantity: r.quantity, uom: r.uom }));
  }
}
