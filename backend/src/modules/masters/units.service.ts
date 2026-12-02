import { Injectable } from '@nestjs/common';
import { eq, inArray, sql } from 'drizzle-orm';
import { AuditService } from '../../core/audit/audit.service';
import { diff } from '../../core/audit/diff';
import { DocumentTypeRegistry } from '../../core/documents/document-types';
import { DomainError } from '../../core/domain-error';
import { Ctx } from '../../db/db.service';
import { units } from '../../db/schema';
import { optionalText, statusOf, textOf } from '../../common/fields';
import { PURCHASED_ITEM_TYPES } from './domain/item-types';
import { checkUnit, STANDING_UNITS, UnitInput } from './domain/units';
import { forgetUnits, unitsOf } from './unit-views';

export type UnitRow = { id: string; code: string; label: string; decimals: number; aliases: string[]; itemTypes: string[]; status: number; standing: boolean; createdAt: Date; updatedAt: Date };

const FIELDS = ['label', 'decimals', 'aliases', 'itemTypes'] as const;

/**
 * Master › Units (ERPNext: UOM): the company's units of measure, for the whole company. A code once, any case, and no
 * code that is another unit's other spelling; the code never changes (documents and items keep it); made inactive,
 * never deleted (what keeps it stays: an inactive unit is refused only as a new item's unit). The units the platform's
 * own figures are in (STANDING_UNITS: Sheets, Pcs …) stay active with their decimals. Its decimals are lowered only
 * when no stock and no open document holds a fraction finer than that (SAP: the unit's decimal places). Rights at the
 * routes: unit_create, unit_update
 */
@Injectable()
export class UnitsService {
  constructor(private readonly audit: AuditService, private readonly types: DocumentTypeRegistry) {}

  /**
   * A quantity in the unit finer than `decimals`, in stock or on an open document's line (the lines' own unit, and the
   * item's stock unit for the stock figures they carry): in words, or null when there is none
   */
  private async finerThan(ctx: Ctx, code: string, decimals: number): Promise<string | null> {
    const finer = (q: string) => `${Number(q)} ${code}`;
    const stock = await ctx.tx.execute<{ item: string; qty: string }>(sql`
      select i.name as item, b.quantity::text as qty from stock_balances b join items i on i.id = b.item_id
      where i.stock_uom = ${code} and b.quantity <> round(b.quantity, ${decimals})
      order by i.name limit 1`);
    if (stock.rows[0]) return `${stock.rows[0].item} has ${finer(stock.rows[0].qty)} in stock`;
    // A document is open while its status is not one its lifecycle calls closed
    const closed = this.types.list().map((t) => sql`(${t.type}, ${`{${t.lifecycle.closed.join(',')}}`}::text[])`);
    const line = await ctx.tx.execute<{ doc_type: string; number: string | null; item: string; qty: string }>(sql`
      select d.doc_type, d.number, i.name as item, l.qty::text as qty from (
        select mr_id as doc_id, item_id, entry_uom as unit, entry_quantity as qty from mr_lines
        union all select mr_id, item_id, null, quantity from mr_lines
        union all select rfq_id, item_id, null, quantity from rfq_lines
        union all select q.quote_id, r.item_id, q.uom, q.quantity from quote_lines q join rfq_lines r on r.id = q.rfq_line_id
        union all select po_id, item_id, uom, quantity from po_lines
        union all select po_id, item_id, null, quantity_stock from po_lines
        union all select grn_id, item_id, uom, quantity from grn_lines
        union all select grn_id, item_id, null, received_stock from grn_lines
        union all select adjustment_id, item_id, entry_uom, entry_quantity from stock_adjustment_lines
        union all select adjustment_id, item_id, null, quantity from stock_adjustment_lines
        union all select card_id, item_id, uom, quantity from job_card_materials
      ) l
      join items i on i.id = l.item_id
      join documents d on d.id = l.doc_id
      join (values ${sql.join(closed, sql`, `)}) as c(doc_type, closed) on c.doc_type = d.doc_type
      where coalesce(l.unit, i.stock_uom) = ${code} and l.qty <> round(l.qty, ${decimals}) and not (d.status = any(c.closed))
      order by d.created_at limit 1`);
    const l = line.rows[0];
    if (!l) return null;
    const doc = this.types.has(l.doc_type) ? this.types.get(l.doc_type).label : l.doc_type;
    return `${l.number ?? `a draft ${doc}`} (open) has ${finer(l.qty)} of ${l.item}`;
  }

  private async rows(ctx: Ctx, ids?: string[]): Promise<UnitRow[]> {
    const found = await ctx.tx.select({
      id: units.id, code: units.code, label: units.label, decimals: units.decimals, aliases: units.aliases, itemTypes: units.itemTypes, status: units.status,
      createdAt: units.createdAt, updatedAt: units.updatedAt,
    }).from(units).where(ids ? inArray(units.id, ids) : undefined);
    return found.map((r) => ({ ...r, standing: STANDING_UNITS.includes(r.code) }));
  }

  async get(ctx: Ctx, id: string): Promise<UnitRow> {
    const [row] = await this.rows(ctx, [id]);
    if (!row) throw new DomainError('Unit not found', 404);
    return row;
  }

  /**
   * The company's units in the forms' order (the starting list's, then its own as added). `statuses` the list's tab
   * (1, 0), `q` a code, words or other spelling. Read only
   */
  async list(ctx: Ctx, query: { statuses?: number[]; q?: string | null } = {}): Promise<UnitRow[]> {
    const book = await unitsOf(ctx);
    const order = book.all.map((u) => u.code);
    const q = textOf(query.q).toLowerCase();
    return (await this.rows(ctx))
      .filter((r) => !query.statuses?.length || query.statuses.includes(r.status))
      .filter((r) => !q || r.code.toLowerCase().includes(q) || r.label.toLowerCase().includes(q) || r.aliases.some((a) => a.includes(q)))
      .sort((a, b) => order.indexOf(a.code) - order.indexOf(b.code));
  }

  async create(ctx: Ctx, input: UnitInput) {
    const book = await unitsOf(ctx);
    const v = checkUnit(input, book.all, PURCHASED_ITEM_TYPES);
    const [row] = await ctx.tx.insert(units).values({ tenantId: ctx.tenantId, ...v, createdBy: ctx.userId }).returning({ id: units.id });
    forgetUnits();
    await this.audit.record(ctx, {
      docType: 'UNIT', docId: row.id, action: 'create',
      changes: [{ field: 'code', from: null, to: v.code }, { field: 'label', from: null, to: v.label }, { field: 'decimals', from: null, to: v.decimals }],
    });
    return this.get(ctx, row.id);
  }

  /** Its words, decimals, other spellings and item types; its code stays */
  async update(ctx: Ctx, id: string, input: UnitInput & { reason?: unknown }) {
    const before = await this.get(ctx, id);
    const book = await unitsOf(ctx);
    const v = checkUnit(input, book.all, PURCHASED_ITEM_TYPES, { ...before, active: before.status === 1 });
    const changes = diff(before, { ...before, ...v }, [...FIELDS]);
    if (!changes.length) return before;
    // Fewer decimals: only when nothing held in the unit is finer (more is always fine)
    if (v.decimals < before.decimals) {
      const held = await this.finerThan(ctx, before.code, v.decimals);
      if (held) throw new DomainError(`${before.code} keeps ${before.decimals} decimals for now: ${held}. Lower them once no stock or open document holds a finer quantity of ${before.code}`, 409);
    }
    await ctx.tx.update(units).set({ label: v.label, decimals: v.decimals, aliases: v.aliases, itemTypes: v.itemTypes, updatedAt: new Date() }).where(eq(units.id, id));
    forgetUnits();
    await this.audit.record(ctx, { docType: 'UNIT', docId: id, action: 'update', changes, reason: optionalText(input.reason, 'Reason') });
    return this.get(ctx, id);
  }

  async setStatus(ctx: Ctx, id: string, status: unknown, reason?: string | null) {
    const to = statusOf(status);
    const before = await this.get(ctx, id);
    if (before.status === to) return before;
    if (to === 0 && before.standing) throw new DomainError(`${before.code} stays active: the platform's own figures are in it`, 422);
    await ctx.tx.update(units).set({ status: to, updatedAt: new Date() }).where(eq(units.id, id));
    forgetUnits();
    await this.audit.record(ctx, { docType: 'UNIT', docId: id, action: 'update', changes: [{ field: 'status', from: before.status, to }], reason: optionalText(reason, 'Reason') });
    return this.get(ctx, id);
  }
}
