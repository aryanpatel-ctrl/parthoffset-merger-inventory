import { Injectable } from '@nestjs/common';
import { and, asc, eq, inArray, sql } from 'drizzle-orm';
import { DomainError } from '../../core/domain-error';
import { Ctx } from '../../db/db.service';
import { itemAttributeValues, items, stockBalances } from '../../db/schema';
import { idOf } from '../../common/fields';
import { sizeOf, sizeValue } from './domain/item-attributes';
import { ItemAttributesService } from './item-attributes.service';
import { ItemsService } from './items.service';

export interface CreateVariantsInput {
  /** Size values of Master › Item Attribute › Size (ERPNext's Create Variants dialog: the values ticked) */
  sizeValueIds?: unknown;
  /** Sizes not on the list yet, as width × length in inches (added to Size, as masters.add_typed_values allows) */
  newSizes?: { widthIn?: unknown; lengthIn?: unknown }[];
  reason?: unknown;
}

/**
 * Item templates and their variants (ERPNext: an Item with has_variants, its variants and the Create Variants dialog;
 * report 2026-12-01 item 8). A paper template is a family (quality × GSM × mill); its variants are its sizes. The
 * template page lists its variants with their stock (ERPNext's item dashboard, Variants); Create Variants makes one
 * variant per size ticked that the template has none of yet (ERPNext refuses a second variant of the same attributes),
 * each made through the item master (its code, its name "<template> - 23 x 36 in", the fields Item Variant Settings
 * copies). A template itself is never bought, stocked or put on a line (the database). Rights: the item master's
 */
@Injectable()
export class ItemVariantsService {
  constructor(private readonly items: ItemsService, private readonly attributes: ItemAttributesService) {}

  /** A paper template (an active or inactive one) */
  private async template(ctx: Ctx, id: string) {
    const t = await this.items.get(ctx, id);
    if (!t.hasVariants) throw new DomainError(`${t.name} is not a template`, 422);
    return t;
  }

  /** The templates (ERPNext's Item list filtered by has_variants): each with its variants and their stock */
  async templates(ctx: Ctx, query: { itemType?: string; q?: string; status?: string; page?: string; limit?: string }) {
    return this.items.list(ctx, { type: query.itemType ?? 'paper', q: query.q, status: query.status, page: query.page, limit: query.limit, templates: 'only' });
  }

  /** A template with its attribute rows and its variants (each its size and stock in the stock unit), smallest size first */
  async get(ctx: Ctx, id: string) {
    const template = await this.template(ctx, id);
    const variants = await ctx.tx.select({ id: items.id, code: items.code, name: items.name, status: items.status, stockUom: items.stockUom, attributes: items.attributes })
      .from(items).where(eq(items.variantOf, id))
      .orderBy(asc(sql`(${items.attributes}->>'widthIn')::numeric`), asc(sql`(${items.attributes}->>'lengthIn')::numeric`), asc(items.code));
    const stock = variants.length ? await ctx.tx.select({ itemId: stockBalances.itemId, quantity: sql<string>`sum(${stockBalances.quantity})` }).from(stockBalances)
      .where(inArray(stockBalances.itemId, variants.map((v) => v.id))).groupBy(stockBalances.itemId) : [];
    const rows = await this.attributes.rowsOf(ctx, [id, ...variants.map((v) => v.id)]);
    return {
      ...template, attributeRows: rows.get(id) ?? [],
      variantItems: variants.map((v) => {
        const a = v.attributes as Record<string, unknown>;
        return {
          id: v.id, code: v.code, name: v.name, status: v.status, stockUom: v.stockUom, size: sizeValue(a.widthIn, a.lengthIn), widthIn: a.widthIn ?? null, lengthIn: a.lengthIn ?? null,
          stock: Number(stock.find((s) => s.itemId === v.id)?.quantity ?? 0), attributeRows: rows.get(v.id) ?? [],
        };
      }),
    };
  }

  /**
   * ERPNext's Create Variants: one variant per size ticked (and per new size given) that the template has none of yet;
   * the sizes it already has are said, not made twice
   */
  async createVariants(ctx: Ctx, templateId: string, input: CreateVariantsInput) {
    const template = await this.template(ctx, templateId);
    if (template.itemType !== 'paper') throw new DomainError('Variants are made here for paper templates (by size)', 422);
    if (template.status !== 1) throw new DomainError(`Template ${template.name} is inactive: make it active first`, 422);
    const ids = Array.isArray(input.sizeValueIds) ? input.sizeValueIds.map((v) => idOf(v, 'size')) : [];
    const size = await this.attributes.ofPaper(ctx, 'size');
    const ticked = ids.length ? await ctx.tx.select({ id: itemAttributeValues.id, value: itemAttributeValues.attributeValue }).from(itemAttributeValues)
      .where(and(inArray(itemAttributeValues.id, ids), eq(itemAttributeValues.attributeId, size.id))) : [];
    if (ticked.length !== new Set(ids).size) throw new DomainError('A size ticked is not one of Master › Item Attribute › Size\'s values', 422);
    const sizes = ticked.map((t) => t.value);
    for (const [i, s] of (input.newSizes ?? []).entries()) {
      const value = sizeValue(s?.widthIn, s?.lengthIn);
      if (!value || Number(s.widthIn) > 200 || Number(s.lengthIn) > 200) throw new DomainError(`New size ${i + 1}: width and length in inches, each above 0 and up to 200`, 422);
      sizes.push(((await this.attributes.valueFor(ctx, 'size', { text: value })) as { name: string }).name);
    }
    if (!sizes.length) throw new DomainError('Tick the sizes to make variants of', 422);
    const existing = await ctx.tx.select({ code: items.code, name: items.name, attributes: items.attributes }).from(items).where(eq(items.variantOf, templateId));
    const has = new Map(existing.flatMap((e) => {
      const a = e.attributes as Record<string, unknown>;
      const v = sizeValue(a.widthIn, a.lengthIn);
      return v ? [[v, e]] : [];
    }));
    const made = [];
    const skipped = [];
    for (const value of [...new Set(sizes)]) {
      const other = has.get(value);
      if (other) { skipped.push({ size: value, code: other.code, name: other.name }); continue; }
      const dims = sizeOf(value) as { widthIn: number; lengthIn: number };
      const words = template.attributes as Record<string, unknown>;
      const v = await this.items.create(ctx, {
        itemType: 'paper', variantOf: templateId,
        attributes: { quality: words.quality, gsm: words.gsm, ...(words.mill ? { mill: words.mill } : {}), widthIn: dims.widthIn, lengthIn: dims.lengthIn },
        reason: typeof input.reason === 'string' && input.reason.trim() ? input.reason.trim() : `Made from template ${template.name} (Create Variants)`,
      });
      made.push({ id: v.id, code: v.code, name: v.name, size: value });
    }
    return { made, skipped, template: await this.get(ctx, templateId) };
  }
}
