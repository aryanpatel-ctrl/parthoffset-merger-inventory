import { Injectable } from '@nestjs/common';
import { and, desc, eq, ilike, inArray, or, sql } from 'drizzle-orm';
import { likeText } from '../../common/like';
import { localToday } from '../../common/local-dates';
import { versionChange } from '../../common/versions';
import { AuditService } from '../../core/audit/audit.service';
import { assertCan, Principal } from '../../core/authz/authz';
import { DomainError } from '../../core/domain-error';
import { Ctx } from '../../db/db.service';
import { companies, items, supplierMaterialTerms as t, suppliers } from '../../db/schema';
import { checkTerms, TermsInput } from './domain/supplier-terms-rules';
import { ItemsService } from './items.service';

export const SUPPLIER_TERMS = 'SUPPLIER_TERMS';
const SAVE_RIGHT = 'supplier_update';
const num = (v: string | null) => (v === null ? null : Number(v));
const text = (v: number | null) => (v === null ? null : String(v));
const dated = (r: typeof t.$inferSelect) => ({ id: r.id, effectiveFrom: r.effectiveFrom, effectiveTo: r.effectiveTo });
const stateOf = (r: typeof t.$inferSelect, today: string) => {
  if (r.status !== 'active') return 'removed';
  if (r.effectiveFrom > today) return 'waiting';
  return r.effectiveTo && r.effectiveTo < today ? 'ended' : 'in_force';
};
const valuesOf = (r: typeof t.$inferSelect) => ({ packSize: num(r.packSize), moq: num(r.moq), purchaseMultiple: num(r.purchaseMultiple), purchaseUom: r.purchaseUom, leadTimeDays: r.leadTimeDays });

/**
 * What one supplier sells one item as, with dates (SAP: the purchasing info record). Requisitions read it from phase 10:
 * supplier terms, then the planning policy, then the item. A change is a new version, never an overwrite
 */
@Injectable()
export class SupplierTermsService {
  constructor(private readonly items: ItemsService, private readonly audit: AuditService) {}

  private async today(ctx: Ctx, companyId: string) {
    const [company] = await ctx.tx.select({ timeZone: companies.timeZone }).from(companies).where(eq(companies.id, companyId));
    if (!company) throw new DomainError('Company not found', 404);
    return localToday(company.timeZone);
  }

  /** The terms in force on a day, null when the supplier has none for the item */
  async of(ctx: Ctx, at: { companyId: string; supplierId: string; itemId: string; on?: string }) {
    const on = at.on ?? await this.today(ctx, at.companyId);
    const [r] = await ctx.tx.select().from(t).where(and(eq(t.companyId, at.companyId), eq(t.supplierId, at.supplierId), eq(t.itemId, at.itemId), eq(t.status, 'active'),
      sql`${t.effectiveFrom} <= ${on} and (${t.effectiveTo} is null or ${t.effectiveTo} >= ${on})`)).limit(1);
    return r ? { id: r.id, ...valuesOf(r) } : null;
  }

  /** By supplier, item, then start date (the latest first); the rows in force or waiting unless the history is asked */
  async list(ctx: Ctx, companyId: string, q: { supplierId?: string; itemId?: string; search?: string; history?: boolean } = {}) {
    const today = await this.today(ctx, companyId);
    const words = q.search?.trim();
    const rows = await ctx.tx.select({ row: t, itemName: items.name, itemCode: items.code, itemType: items.itemType, uom: items.stockUom, supplierName: suppliers.name, supplierCode: suppliers.code })
      .from(t).innerJoin(items, eq(items.id, t.itemId)).innerJoin(suppliers, eq(suppliers.id, t.supplierId))
      .where(and(
        eq(t.companyId, companyId), q.history ? undefined : and(eq(t.status, 'active'), sql`(${t.effectiveTo} is null or ${t.effectiveTo} >= ${today})`),
        q.supplierId ? eq(t.supplierId, q.supplierId) : undefined, q.itemId ? eq(t.itemId, q.itemId) : undefined,
        words ? or(ilike(items.name, likeText(words)), ilike(items.code, likeText(words)), ilike(suppliers.name, likeText(words))) : undefined,
      ))
      .orderBy(suppliers.name, items.name, desc(t.effectiveFrom));
    return rows.map((r) => ({ ...dated(r.row), ...valuesOf(r.row), companyId, supplierId: r.row.supplierId, itemId: r.row.itemId, status: r.row.status, state: stateOf(r.row, today), itemName: r.itemName, itemCode: r.itemCode, itemType: r.itemType, uom: r.uom, supplierName: r.supplierName, supplierCode: r.supplierCode }));
  }

  /** From its start date: the first for this supplier and item, a correction on that row's start day, or a new version */
  async save(ctx: Ctx, actor: Principal | undefined, input: TermsInput & { companyId: string; supplierId: string; itemId: string }) {
    if (actor) assertCan(actor, SAVE_RIGHT, { companyId: input.companyId }, 'change supplier terms');
    const item = await this.items.get(ctx, input.itemId);
    const [supplier] = await ctx.tx.select({ id: suppliers.id }).from(suppliers).where(eq(suppliers.id, input.supplierId)).limit(1);
    if (!supplier) throw new DomainError('Supplier not found', 404);
    const v = checkTerms(input, [item.stockUom, ...item.purchaseUoms.map((u: { uom: string }) => u.uom)], await this.today(ctx, input.companyId));
    await ctx.tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${`terms:${ctx.tenantId}:${input.companyId}:${input.supplierId}:${input.itemId}`}, 0))`);
    const live = await ctx.tx.select().from(t).where(and(eq(t.companyId, input.companyId), eq(t.supplierId, input.supplierId), eq(t.itemId, input.itemId), eq(t.status, 'active')));
    const change = versionChange(live.map(dated), v.effectiveFrom);
    const values = { packSize: text(v.packSize), moq: text(v.moq), purchaseMultiple: text(v.purchaseMultiple), purchaseUom: v.purchaseUom, leadTimeDays: v.leadTimeDays, effectiveFrom: v.effectiveFrom, effectiveTo: v.effectiveTo };
    if (change.kind === 'correct') {
      const before = valuesOf(live.find((r) => r.id === change.id) as typeof t.$inferSelect);
      await ctx.tx.update(t).set({ ...values, updatedBy: ctx.userId, updatedAt: new Date() }).where(eq(t.id, change.id));
      const fields = ['packSize', 'moq', 'purchaseMultiple', 'purchaseUom', 'leadTimeDays'] as const;
      await this.audit.record(ctx, { docType: SUPPLIER_TERMS, docId: change.id, action: 'update', changes: fields.filter((f) => before[f] !== v[f]).map((f) => ({ field: f, from: before[f], to: v[f] })) });
      return { id: change.id, ...v };
    }
    if (change.kind === 'close') {
      await ctx.tx.update(t).set({ effectiveTo: change.closeOn, updatedBy: ctx.userId, updatedAt: new Date() }).where(eq(t.id, change.id));
      await this.audit.record(ctx, { docType: SUPPLIER_TERMS, docId: change.id, action: 'update', changes: [{ field: 'effectiveTo', from: null, to: change.closeOn }] });
    }
    const [{ id }] = await ctx.tx.insert(t).values({ tenantId: ctx.tenantId, companyId: input.companyId, supplierId: input.supplierId, itemId: input.itemId, ...values, createdBy: ctx.userId, updatedBy: ctx.userId }).returning({ id: t.id });
    await this.audit.record(ctx, { docType: SUPPLIER_TERMS, docId: id, action: 'create' });
    return { id, ...v };
  }

  /** Removed: its row stays, deleted, for the history */
  async remove(ctx: Ctx, actor: Principal | undefined, id: string) {
    const [r] = await ctx.tx.select().from(t).where(and(eq(t.id, id), inArray(t.status, ['active']))).limit(1);
    if (!r) throw new DomainError('Terms not found (removed in the meantime?): reload the list', 404);
    if (actor) assertCan(actor, SAVE_RIGHT, { companyId: r.companyId }, 'change supplier terms');
    await ctx.tx.update(t).set({ status: 'deleted', updatedBy: ctx.userId, updatedAt: new Date() }).where(eq(t.id, id));
    await this.audit.record(ctx, { docType: SUPPLIER_TERMS, docId: id, action: 'delete', changes: [{ field: 'status', from: 'active', to: 'deleted' }] });
    return { id };
  }
}
