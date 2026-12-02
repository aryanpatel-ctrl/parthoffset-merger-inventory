import { Injectable } from '@nestjs/common';
import { eq, inArray } from 'drizzle-orm';
import { AuditService } from '../../core/audit/audit.service';
import { DomainError } from '../../core/domain-error';
import { Ctx } from '../../db/db.service';
import { unitConversions } from '../../db/schema';
import { optionalText, textOf } from '../../common/fields';
import { checkConversion, UnitConversionInput } from './domain/units';
import { forgetUnits, unitsOf } from './unit-views';

export type UnitConversionRow = { id: string; from: string; to: string; factor: number; createdAt: Date; updatedAt: Date };

/**
 * Master › Unit Conversions (ERPNext: UOM Conversion Factor): the company's conversions between two units, 1 from =
 * factor × to (1 g = 0.001 Kg), used for an item that has no conversion of its own (ItemsService.toStockUnits). One a
 * pair, either way round; its units stay once made (another pair is another conversion), its factor may change, and
 * it may be removed (a document keeps the quantities it was given). Rights at the routes: unit_read, unit_create,
 * unit_update (the units' own)
 */
@Injectable()
export class UnitConversionsService {
  constructor(private readonly audit: AuditService) {}

  private async rows(ctx: Ctx, ids?: string[]): Promise<UnitConversionRow[]> {
    const found = await ctx.tx.select({
      id: unitConversions.id, from: unitConversions.fromCode, to: unitConversions.toCode, factor: unitConversions.factor,
      createdAt: unitConversions.createdAt, updatedAt: unitConversions.updatedAt,
    }).from(unitConversions).where(ids ? inArray(unitConversions.id, ids) : undefined);
    return found.map((r) => ({ ...r, factor: Number(r.factor) }));
  }

  async get(ctx: Ctx, id: string): Promise<UnitConversionRow> {
    const [row] = await this.rows(ctx, [id]);
    if (!row) throw new DomainError('Unit conversion not found', 404);
    return row;
  }

  /** In the units' order on the forms; `q` a unit's code. Read only */
  async list(ctx: Ctx, query: { q?: string | null } = {}): Promise<UnitConversionRow[]> {
    const order = (await unitsOf(ctx)).all.map((u) => u.code);
    const q = textOf(query.q).toLowerCase();
    return (await this.rows(ctx))
      .filter((r) => !q || r.from.toLowerCase().includes(q) || r.to.toLowerCase().includes(q))
      .sort((a, b) => order.indexOf(a.from) - order.indexOf(b.from) || order.indexOf(a.to) - order.indexOf(b.to));
  }

  async create(ctx: Ctx, input: UnitConversionInput) {
    const v = checkConversion(input, await unitsOf(ctx));
    const [row] = await ctx.tx.insert(unitConversions).values({ tenantId: ctx.tenantId, fromCode: v.from, toCode: v.to, factor: String(v.factor), createdBy: ctx.userId })
      .returning({ id: unitConversions.id });
    forgetUnits();
    await this.audit.record(ctx, {
      docType: 'UNIT_CONVERSION', docId: row.id, action: 'create',
      changes: [{ field: 'from', from: null, to: v.from }, { field: 'to', from: null, to: v.to }, { field: 'factor', from: null, to: v.factor }],
    });
    return this.get(ctx, row.id);
  }

  /** Its factor; its units stay */
  async update(ctx: Ctx, id: string, input: UnitConversionInput & { reason?: unknown }) {
    const before = await this.get(ctx, id);
    const v = checkConversion(input, await unitsOf(ctx), before);
    if (v.factor === before.factor) return before;
    await ctx.tx.update(unitConversions).set({ factor: String(v.factor), updatedAt: new Date() }).where(eq(unitConversions.id, id));
    forgetUnits();
    await this.audit.record(ctx, { docType: 'UNIT_CONVERSION', docId: id, action: 'update', changes: [{ field: 'factor', from: before.factor, to: v.factor }], reason: optionalText(input.reason, 'Reason') });
    return this.get(ctx, id);
  }

  /** Removed: an item without its own conversion is no longer converted between the two (what documents hold stays) */
  async remove(ctx: Ctx, id: string, reason?: unknown) {
    const before = await this.get(ctx, id);
    await ctx.tx.delete(unitConversions).where(eq(unitConversions.id, id));
    forgetUnits();
    await this.audit.record(ctx, {
      docType: 'UNIT_CONVERSION', docId: id, action: 'delete',
      changes: [{ field: 'factor', from: before.factor, to: null }], reason: optionalText(reason, 'Reason'),
    });
    return { id, removed: true };
  }
}
