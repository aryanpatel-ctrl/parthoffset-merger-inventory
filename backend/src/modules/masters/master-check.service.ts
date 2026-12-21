import { Injectable } from '@nestjs/common';
import { and, asc, eq, isNull, sql, SQL } from 'drizzle-orm';
import { DomainError } from '../../core/domain-error';
import { Ctx } from '../../db/db.service';
import { qualified } from '../../db/sql-helpers';
import { categories, coatingStandards, items, laminationFilmStandards, machines, products } from '../../db/schema';
import { parseSize } from './domain/products';
import { pantoneNameOf, PANTONE_NAME_SQL } from '../production/domain/ink-rules';
import { FinishStandardsService } from './finish-standards.service';
import { ItemsService } from './items.service';
import { ProductsService } from './products.service';

/** A number kept in an item's details (a word or nothing: 0) */
const detail = (key: string) => sql`(case when (${items.attributes}->>${key}) ~ '^[0-9]+(\\.[0-9]+)?$' then (${items.attributes}->>${key})::numeric else 0 end)`;

/** A record of a gap: in use (on a stock movement, a document or a job), or never used (it may be made inactive) */
export interface GapRow { id: string; name: string; inUse: boolean }

/**
 * One gap: what is missing, what it spoils, the records that have it (in use first, the first 200), how many were never
 * used, and whether those may be made inactive from the page (`retire`: the right it needs; null: fixed on the form only)
 */
export interface MasterGap { key: string; title: string; why: string; fix: string; count: number; unused: number; retire: string | null; rows: GapRow[] }

const SHOWN = 200;
const RETIRED = 'Never used: made inactive from Master Data Check';

/** A paper used anywhere: stock, an MR, RFQ, PO, GRN or issue line, or a Job Sheet */
const paperUsed = sql<boolean>`(exists (select 1 from stock_movements x where x.item_id = ${qualified(items.id)})
  or exists (select 1 from mr_lines x where x.item_id = ${qualified(items.id)}) or exists (select 1 from rfq_lines x where x.item_id = ${qualified(items.id)})
  or exists (select 1 from po_lines x where x.item_id = ${qualified(items.id)}) or exists (select 1 from grn_lines x where x.item_id = ${qualified(items.id)})
  or exists (select 1 from material_issue_lines x where x.item_id = ${qualified(items.id)}) or exists (select 1 from job_sheets x where x.paper_item_id = ${qualified(items.id)}))`;

/** The gaps whose never-used records may be made inactive here, and the right each needs */
export const RETIRE_RIGHT: Record<string, string> = { paper_size: 'item_update', paper_type: 'item_update', product_size: 'product_update', coating_item: 'coating_update', film_item: 'lamination_update' };

/**
 * Master Data Check (owner 2026-12-12: "master data is the main role, check it is very strong"): the gaps in the masters
 * the job calculations read, each with what it spoils and where it is set; each row opens its own form. Owner
 * 2026-12-13 ("solve that"): what was never used is told apart, and may be made inactive with a click (never by itself)
 */
@Injectable()
export class MasterCheckService {
  constructor(private readonly items: ItemsService, private readonly products: ProductsService, private readonly standards: FinishStandardsService) {}

  async check(ctx: Ctx): Promise<MasterGap[]> {
    const gap = async (g: Omit<MasterGap, 'count' | 'rows' | 'unused' | 'retire'>, rows: Promise<GapRow[]>): Promise<MasterGap> => {
      const all = [...await rows].sort((a, b) => Number(b.inUse) - Number(a.inUse));
      return { ...g, count: all.length, unused: all.filter((r) => !r.inUse).length, retire: RETIRE_RIGHT[g.key] ?? null, rows: all.slice(0, SHOWN) };
    };
    const paper = and(eq(items.itemType, 'paper'), eq(items.status, 1), eq(items.hasVariants, false));
    const papers = (where: SQL | undefined) => ctx.tx.select({ id: items.id, name: items.name, inUse: paperUsed }).from(items).where(where).orderBy(asc(items.name));
    return Promise.all([
      gap({ key: 'paper_size', title: 'Paper with no sheet size', why: 'Jobs on it get no ink estimate, no coating or lamination Kg and no sheet check', fix: 'paper' },
        papers(and(paper, sql`not (${detail('widthIn')} > 0 and ${detail('lengthIn')} > 0)`))),
      gap({ key: 'paper_type', title: 'Paper with no Paper Type', why: 'Whether it is coated is guessed from its quality name, for its ink and coating', fix: 'paper' },
        papers(and(paper, isNull(items.paperTypeId)))),
      // A press is the factory's: given its colours, never made inactive from here
      gap({ key: 'press_colours', title: 'Presses with no colours in one pass', why: 'A job\'s printing is planned as one pass, however many colours it has', fix: 'machine' },
        ctx.tx.select({ id: machines.id, name: machines.name, inUse: sql<boolean>`true` }).from(machines)
          .where(and(eq(machines.status, 1), isNull(machines.supplierId), isNull(machines.maxColours), sql`'printing' = any(${machines.operationKinds})`)).orderBy(asc(machines.name))),
      // A coating or film row no SOB option points to is chosen by no job
      gap({ key: 'coating_item', title: 'Coatings with no stock item', why: 'Their Kg is worked out but not asked on the job\'s MR', fix: 'coating-lamination' },
        ctx.tx.select({ id: coatingStandards.id, name: coatingStandards.name, inUse: sql<boolean>`cardinality(${coatingStandards.optionIds}) > 0` }).from(coatingStandards)
          .where(and(eq(coatingStandards.status, 1), isNull(coatingStandards.itemId))).orderBy(asc(coatingStandards.name))),
      gap({ key: 'film_item', title: 'Lamination films with no film item', why: 'Their Kg is worked out but not asked on the job\'s MR', fix: 'coating-lamination' },
        ctx.tx.select({ id: laminationFilmStandards.id, name: laminationFilmStandards.name, inUse: sql<boolean>`cardinality(${laminationFilmStandards.optionIds}) > 0` }).from(laminationFilmStandards)
          .where(and(eq(laminationFilmStandards.status, 1), isNull(laminationFilmStandards.filmItemId))).orderBy(asc(laminationFilmStandards.name))),
      gap({ key: 'product_size', title: 'Products with no size, or one that does not fit their category', why: 'Their SOB starts with no size, or a size its category\'s L x B (x H) does not read', fix: 'product' }, this.productSizes(ctx)),
      gap({ key: 'pantone_twins', title: 'Pantone inks kept twice', why: 'A PDF plate of that Pantone is not asked on the MR: which one is meant is not guessed', fix: 'ink' }, this.pantoneTwins(ctx)),
    ]);
  }

  /**
   * Makes inactive the records of a gap that were never used (owner 2026-12-13: a click on the page, never by itself):
   * only those still in the gap and still unused when asked (checked again here), each with its reason on its history.
   * Returns how many; one in use, or not in the gap any more, is left as it is
   */
  async retireUnused(ctx: Ctx, key: string, ids: string[]): Promise<{ retired: number; left: number }> {
    if (!RETIRE_RIGHT[key]) throw new DomainError('These records are fixed on their own form, not made inactive from here', 422);
    if (!Array.isArray(ids) || !ids.length) throw new DomainError('Which records? (none was sent)', 422);
    const gap = (await this.check(ctx)).find((g) => g.key === key);
    const unused = new Set((gap?.rows ?? []).filter((r) => !r.inUse).map((r) => r.id));
    const chosen = [...new Set(ids)].filter((id) => unused.has(id));
    for (const id of chosen) {
      if (key === 'paper_size' || key === 'paper_type') await this.items.setStatus(ctx, id, 0, RETIRED);
      else if (key === 'product_size') await this.products.setStatus(ctx, id, 0, RETIRED);
      else await this.standards.setStatus(ctx, key === 'coating_item' ? 'coating' : 'film', id, 0, RETIRED);
    }
    return { retired: chosen.length, left: ids.length - chosen.length };
  }

  /** Active products with no size, or a size their category's measures don't read (moved from the old app, or the category changed); in use: ordered */
  private async productSizes(ctx: Ctx): Promise<GapRow[]> {
    const rows = await ctx.tx.select({
      id: products.id, name: products.name, size: products.size, dims: categories.sizeDimensions,
      inUse: sql<boolean>`exists (select 1 from orders_received o where o.product_id = ${qualified(products.id)})`,
    }).from(products)
      .innerJoin(categories, and(eq(categories.tenantId, products.tenantId), eq(categories.id, products.categoryId)))
      .where(eq(products.status, 1)).orderBy(asc(products.name));
    const fits = (size: string | null, dims: number) => {
      try { return parseSize(size, dims === 3 ? 3 : 2) !== null; } catch { return false; }
    };
    return rows.filter((r) => !fits(r.size, r.dims)).map((r) => ({ id: r.id, name: r.size ? `${r.name} (${r.size})` : r.name, inUse: r.inUse }));
  }

  /** Active inks whose names are the same Pantone however written ("Pantone 485C", "P 485 C"), by code then name */
  private async pantoneTwins(ctx: Ctx): Promise<GapRow[]> {
    const inks = await ctx.tx.select({ id: items.id, name: items.name }).from(items)
      .where(and(eq(items.itemType, 'ink'), eq(items.status, 1), sql`${items.name} ~* ${PANTONE_NAME_SQL}`));
    const byCode = new Map<string, { id: string; name: string }[]>();
    for (const i of inks) {
      const code = pantoneNameOf(i.name);
      if (code) byCode.set(code, [...(byCode.get(code) ?? []), i]);
    }
    return [...byCode.entries()].filter(([, same]) => same.length > 1).sort(([a], [b]) => a.localeCompare(b))
      .flatMap(([, same]) => same.sort((a, b) => a.name.localeCompare(b.name)).map((i) => ({ ...i, inUse: true })));
  }
}
