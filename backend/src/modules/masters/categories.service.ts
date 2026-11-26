import { Injectable } from '@nestjs/common';
import { likeText } from '../../common/like';
import { and, asc, eq, ilike, inArray, ne, or, sql } from 'drizzle-orm';
import { paged, parsePaging } from '../../common/paging';
import { AuditService } from '../../core/audit/audit.service';
import { diff } from '../../core/audit/diff';
import { DomainError } from '../../core/domain-error';
import { Ctx } from '../../db/db.service';
import { categories, categoryPaperTypes, paperTypes } from '../../db/schema';
import { categoryCode, categoryCodeFromName, defaultSizeDimensions, paperTypeIdsOf, sizeDimensionsOf } from './domain/categories';
import { idOf, masterName, optionalText, statusOf, textOf } from '../../common/fields';
import { PaperTypesService } from './paper-types.service';
import { seedStartingOptions, STARTING_OPTIONS } from './process-option-views';

export interface CategoryInput {
  code?: string | null;
  name?: string;
  sizeDimensions?: number;
  paperTypeIds?: string[];
  processForm?: string;
}

/**
 * Which process selection a category's order shows (owner 2026-11-21: set on the category, never read from its name):
 * a box's (pesting, window and back-to-back pesting, die-cut with emboss), a label's, a brochure's (binding), a
 * leaflet's (folding, no coating or lamination), a catch cover's, a calendar's (binding on a paper that allows it), or
 * the general one
 */
export const PROCESS_FORMS = {
  general: 'General', box: 'Box', catch_cover: 'Catch cover', label: 'Label', brochure: 'Brochure', leaflet: 'Leaflet', calendar: 'Calendar (binding)',
} as const;
export type ProcessForm = keyof typeof PROCESS_FORMS;
const processFormOf = (value: unknown): ProcessForm => {
  if (typeof value !== 'string' || !(value in PROCESS_FORMS)) throw new DomainError(`The process form is one of: ${Object.values(PROCESS_FORMS).join(', ')}`, 422);
  return value as ProcessForm;
};

/**
 * Product categories (Box, Label, Leaflet …) and the paper types an order of each may be printed on (at least one).
 * The code is part of the products' codes, so it is unique and never changes; the name is unique too.
 */
@Injectable()
export class CategoriesService {
  constructor(
    private readonly audit: AuditService,
    private readonly paperTypes: PaperTypesService,
  ) {}

  private async assertNameFree(ctx: Ctx, name: string, exceptId?: string) {
    const [other] = await ctx.tx.select({ name: categories.name, status: categories.status }).from(categories)
      .where(and(sql`lower(${categories.name}) = lower(${name})`, exceptId ? ne(categories.id, exceptId) : undefined)).limit(1);
    if (other) throw new DomainError(`Category ${other.name} already exists${other.status === 1 ? '' : ' (inactive: make it active again instead)'}`, 409);
  }

  /** The paper types, checked: this tenant's, and active when newly added */
  private async checkPaperTypes(ctx: Ctx, value: unknown, keep: string[] = []): Promise<string[]> {
    const ids = paperTypeIdsOf(value).map((id) => idOf(id, 'paper type'));
    const found = await this.paperTypes.getMany(ctx, ids);
    const missing = ids.filter((id) => !found.some((p) => p.id === id));
    if (missing.length) throw new DomainError(`Paper type not found: ${missing.join(', ')}`, 404);
    const inactive = found.filter((p) => p.status !== 1 && !keep.includes(p.id));
    if (inactive.length) throw new DomainError(`${inactive.map((p) => p.name).join(', ')} ${inactive.length > 1 ? 'are' : 'is'} inactive`, 422);
    return [...ids].sort();
  }

  async create(ctx: Ctx, input: CategoryInput) {
    const name = masterName(input.name, 'A category');
    let code: string;
    if (textOf(input.code)) {
      code = categoryCode(textOf(input.code));
    } else {
      const derived = categoryCodeFromName(name);
      if (!derived) throw new DomainError(`Give category ${name} a code (1 to 6 capital letters or digits, starting with a letter)`, 422);
      code = derived;
    }
    const sizeDimensions = input.sizeDimensions === undefined ? defaultSizeDimensions(name) : sizeDimensionsOf(input.sizeDimensions);
    await this.assertNameFree(ctx, name);
    const [sameCode] = await ctx.tx.select({ name: categories.name }).from(categories).where(eq(categories.code, code)).limit(1);
    if (sameCode) throw new DomainError(`Category code ${code} is already used by ${sameCode.name}: give this category a code of its own`, 409);
    const paperTypeIds = await this.checkPaperTypes(ctx, input.paperTypeIds);
    const processForm = input.processForm === undefined ? 'general' : processFormOf(input.processForm);
    const [row] = await ctx.tx.insert(categories).values({ tenantId: ctx.tenantId, code, name, sizeDimensions, processForm, createdBy: ctx.userId }).returning({ id: categories.id });
    await ctx.tx.insert(categoryPaperTypes).values(paperTypeIds.map((paperTypeId) => ({ tenantId: ctx.tenantId, categoryId: row.id, paperTypeId })));
    // A company's first order master: its starting box styles and NVZ areas (Master › Process Options; owner 2026-11-21)
    for (const kind of Object.keys(STARTING_OPTIONS) as (keyof typeof STARTING_OPTIONS)[]) await seedStartingOptions(ctx, kind);
    await this.audit.record(ctx, {
      docType: 'CATEGORY', docId: row.id, action: 'create',
      changes: [{ field: 'code', from: null, to: code }, { field: 'name', from: null, to: name }, { field: 'paperTypeIds', from: null, to: paperTypeIds }],
    });
    return this.get(ctx, row.id);
  }

  async update(ctx: Ctx, id: string, input: CategoryInput & { reason?: string }) {
    const before = await this.get(ctx, id);
    if (textOf(input.code) && textOf(input.code).toUpperCase() !== before.code) throw new DomainError(`A category's code can't change: its products' codes carry it (${before.code})`, 422);
    const name = input.name === undefined ? before.name : masterName(input.name, 'A category');
    if (name.toLowerCase() !== before.name.toLowerCase()) await this.assertNameFree(ctx, name, id);
    const sizeDimensions = input.sizeDimensions === undefined ? before.sizeDimensions : sizeDimensionsOf(input.sizeDimensions);
    // Paper types it had may stay even when inactive now; a newly added one must be active
    const paperTypeIds = input.paperTypeIds === undefined ? before.paperTypeIds : await this.checkPaperTypes(ctx, input.paperTypeIds, before.paperTypeIds);
    const processForm = input.processForm === undefined ? before.processForm : processFormOf(input.processForm);
    const changes = diff(before, { ...before, name, sizeDimensions, paperTypeIds, processForm }, ['name', 'sizeDimensions', 'paperTypeIds', 'processForm']);
    if (!changes.length) return before;
    await ctx.tx.update(categories).set({ name, sizeDimensions, processForm, updatedAt: new Date() }).where(eq(categories.id, id));
    if (changes.some((c) => c.field === 'paperTypeIds')) {
      await ctx.tx.delete(categoryPaperTypes).where(eq(categoryPaperTypes.categoryId, id));
      await ctx.tx.insert(categoryPaperTypes).values(paperTypeIds.map((paperTypeId) => ({ tenantId: ctx.tenantId, categoryId: id, paperTypeId })));
    }
    await this.audit.record(ctx, { docType: 'CATEGORY', docId: id, action: 'update', changes, reason: optionalText(input.reason, 'Reason') });
    return this.get(ctx, id);
  }

  /** Active (1) or inactive (0): an inactive category stays on its products and old orders but can't be chosen on new ones */
  async setStatus(ctx: Ctx, id: string, status: unknown, reason?: string) {
    const to = statusOf(status);
    const before = await this.get(ctx, id);
    if (before.status === to) return before;
    await ctx.tx.update(categories).set({ status: to, updatedAt: new Date() }).where(eq(categories.id, id));
    await this.audit.record(ctx, { docType: 'CATEGORY', docId: id, action: 'update', changes: [{ field: 'status', from: before.status, to }], reason: optionalText(reason, 'Reason') });
    return this.get(ctx, id);
  }

  private async paperTypesOf(ctx: Ctx, categoryIds: string[]) {
    if (!categoryIds.length) return [];
    return ctx.tx.select({ categoryId: categoryPaperTypes.categoryId, id: paperTypes.id, code: paperTypes.code, name: paperTypes.name, status: paperTypes.status })
      .from(categoryPaperTypes).innerJoin(paperTypes, eq(paperTypes.id, categoryPaperTypes.paperTypeId))
      .where(inArray(categoryPaperTypes.categoryId, categoryIds)).orderBy(asc(paperTypes.name));
  }

  async get(ctx: Ctx, id: string) {
    const [row] = await ctx.tx.select().from(categories).where(eq(categories.id, id)).limit(1);
    if (!row) throw new DomainError('Category not found', 404);
    const types = (await this.paperTypesOf(ctx, [id])).map(({ categoryId: _c, ...p }) => p);
    return {
      id: row.id, code: row.code, name: row.name, sizeDimensions: row.sizeDimensions as 2 | 3, processForm: row.processForm as ProcessForm,
      paperTypeIds: types.map((p) => p.id).sort(), paperTypes: types,
      status: row.status, createdAt: row.createdAt, updatedAt: row.updatedAt,
    };
  }

  /**
   * For an order of this category on this paper type: both active and the paper type allowed for the category (the
   * order flow asks this before it saves an order)
   */
  async assertPaperTypeAllowed(ctx: Ctx, categoryId: string, paperTypeId: string) {
    const category = await this.get(ctx, idOf(categoryId, 'category'));
    if (category.status !== 1) throw new DomainError(`Category ${category.name} is inactive`, 422);
    const allowed = category.paperTypes.find((p) => p.id === idOf(paperTypeId, 'paper type'));
    if (!allowed) {
      const names = category.paperTypes.filter((p) => p.status === 1).map((p) => p.name);
      const paper = await this.paperTypes.getMany(ctx, [paperTypeId]);
      throw new DomainError(`${paper[0]?.name ?? 'That paper type'} is not a paper type of ${category.name} (it has: ${names.join(', ') || 'none active'})`, 422);
    }
    if (allowed.status !== 1) throw new DomainError(`Paper type ${allowed.name} is inactive`, 422);
    return { category, paperType: allowed };
  }

  async list(ctx: Ctx, query: { q?: string; status?: string; paperTypeId?: string; page?: string; limit?: string }) {
    const paging = parsePaging(query);
    const q = textOf(query.q);
    const where = and(
      query.status === 'all' ? undefined : eq(categories.status, query.status === '0' ? 0 : 1),
      q ? or(ilike(categories.name, likeText(q)), ilike(categories.code, likeText(q))) : undefined,
      query.paperTypeId ? sql`exists (select 1 from ${categoryPaperTypes} where ${categoryPaperTypes.categoryId} = ${categories.id} and ${categoryPaperTypes.paperTypeId} = ${idOf(query.paperTypeId, 'paper type')})` : undefined,
    );
    const rows = await ctx.tx.select({ id: categories.id, code: categories.code, name: categories.name, sizeDimensions: categories.sizeDimensions, processForm: categories.processForm, status: categories.status })
      .from(categories).where(where).orderBy(asc(categories.name)).limit(paging.limit).offset(paging.offset);
    const [{ total }] = await ctx.tx.select({ total: sql<number>`count(*)::int` }).from(categories).where(where);
    const types = await this.paperTypesOf(ctx, rows.map((r) => r.id));
    return paged(rows.map((r) => ({ ...r, paperTypes: types.filter((t) => t.categoryId === r.id).map(({ categoryId: _c, ...p }) => p) })), total, paging);
  }
}
