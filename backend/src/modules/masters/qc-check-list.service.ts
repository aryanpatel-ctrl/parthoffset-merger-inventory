import { Injectable } from '@nestjs/common';
import { and, asc, eq, inArray, sql } from 'drizzle-orm';
import { DomainError } from '../../core/domain-error';
import type { Ctx } from '../../db/db.service';
import { categories, qcCheckListParameters, qcCheckLists } from '../../db/schema';
import { OperationCatalogue } from './domain/operations';
import { OperationTypesService } from './operation-types.service';
import type { QcParameter } from '../../db/schema';
import { specOf } from './domain/qc-spec';

export interface CheckListInput {
  name?: string | null;
  stage?: string | null;
  operation?: string | null;
  categoryIds?: string[] | null;
  parameters?: { parameter?: string | null; numeric?: boolean | null; min?: number | string | null; max?: number | string | null; expected?: string | null; unit?: string | null; whenOperations?: string[] | null }[] | null;
}

const num = (v: unknown) => (v === null || v === undefined || v === '' ? null : Number(v));

/**
 * QC check lists (backend/docs/erpnext-gap-review.md Q1, J5; ERPNext: Quality Inspection Template). A final list is for
 * its categories' finished goods (no category: the plant's default for every category without one of its own); an
 * in-process list is for an operation's check on its Operation Card (its categories, or none: any). Its parameters are
 * numeric (min and max) or a text (its expected value). Taken off, it is kept for the checks that used it
 */
@Injectable()
export class QcCheckListService {
  constructor(private readonly opTypes: OperationTypesService) {}

  /** What the form chooses from: the categories and the operations (the factory's own process types too) */
  async form(ctx: Ctx) {
    const cats = await ctx.tx.select({ id: categories.id, name: categories.name }).from(categories).where(eq(categories.status, 1)).orderBy(asc(categories.name));
    return { categories: cats, operations: (await this.opTypes.catalogue(ctx)).list({ activeOnly: true }).map((k) => ({ key: k.code, label: k.label })) };
  }

  private async paramsOf(ctx: Ctx, listIds: string[]) {
    if (!listIds.length) return new Map<string, QcParameter[]>();
    const rows = await ctx.tx.select().from(qcCheckListParameters).where(inArray(qcCheckListParameters.listId, listIds)).orderBy(asc(qcCheckListParameters.seq));
    const out = new Map<string, QcParameter[]>();
    for (const r of rows) {
      const p: QcParameter = { parameter: r.parameter, numeric: r.numeric, min: num(r.minValue), max: num(r.maxValue), expected: r.expected, unit: r.unit, ...(r.whenOperations.length ? { whenOperations: r.whenOperations } : {}) };
      out.set(r.listId, [...(out.get(r.listId) ?? []), p]);
    }
    return out;
  }

  async list(ctx: Ctx, input: { stage?: string | null; all?: boolean } = {}) {
    const rows = await ctx.tx.select().from(qcCheckLists)
      .where(and(input.stage ? eq(qcCheckLists.stage, input.stage as 'final') : undefined, input.all ? undefined : eq(qcCheckLists.status, 1))).orderBy(asc(qcCheckLists.stage), asc(qcCheckLists.name));
    const params = await this.paramsOf(ctx, rows.map((r) => r.id));
    const names = new Map((await ctx.tx.select({ id: categories.id, name: categories.name }).from(categories)).map((c) => [c.id, c.name]));
    const kinds = await this.opTypes.catalogue(ctx);
    return rows.map((r) => this.shape(r, params.get(r.id) ?? [], names, kinds));
  }

  private shape(r: typeof qcCheckLists.$inferSelect, params: QcParameter[], names: Map<string, string>, kinds: OperationCatalogue) {
    return {
      id: r.id, name: r.name, stage: r.stage, operation: r.operation, operationLabel: r.operation ? kinds.label(r.operation) : null,
      categoryIds: r.categoryIds, categoryNames: r.categoryIds.map((c) => names.get(c) ?? 'A removed category'), active: r.status === 1, version: r.version,
      // Its tab on the QC Check Lists page (owner 2026-11-17): in use, or taken off
      listStatus: r.status === 1 ? 'in_use' : 'taken_off',
      parameters: params.map((p) => ({ ...p, spec: specOf(p) })), updatedAt: r.updatedAt,
    };
  }

  /**
   * The QC Check Lists page (owner 2026-11-17: the Job Sheet Preparation list): its tab's lists (in_use, taken_off; none:
   * both), a search on the name, the step, a category or a parameter, in the order asked (name, stage, listStatus,
   * updatedAt; none: the last changed first), one page. A plant keeps a handful of lists: they are paged here, not in SQL
   */
  async page(ctx: Ctx, input: { statuses?: string[] | null; q?: string | null; sort?: string | null; page?: number; limit?: number }) {
    const tabs: string[] = (input.statuses ?? []).filter((s) => s === 'in_use' || s === 'taken_off');
    const q = input.q?.trim().toLowerCase();
    const found = (await this.list(ctx, { all: true }))
      .filter((l) => !tabs.length || tabs.includes(l.listStatus))
      .filter((l) => !q || [l.name, l.operationLabel ?? '', ...l.categoryNames, ...l.parameters.map((p) => p.parameter)].some((t) => t.toLowerCase().includes(q)));
    const field = (input.sort ?? '').replace(/^[-+]/, '');
    const keyOf: Record<string, (l: (typeof found)[number]) => string | number> = {
      name: (l) => l.name.toLowerCase(), stage: (l) => l.stage, listStatus: (l) => l.listStatus, updatedAt: (l) => new Date(l.updatedAt).getTime(),
    };
    const key = keyOf[field] ?? keyOf.updatedAt;
    const desc = field in keyOf ? (input.sort ?? '').startsWith('-') : true;
    found.sort((a, b) => {
      const [x, y] = [key(a), key(b)];
      const by = x < y ? -1 : x > y ? 1 : a.name.localeCompare(b.name);
      return desc ? -by : by;
    });
    const page = Math.max(1, Math.floor(input.page ?? 1));
    const limit = Math.min(200, Math.max(1, Math.floor(input.limit ?? 25)));
    const total = found.length;
    return {
      data: found.slice((page - 1) * limit, page * limit),
      pagination: { total, page, limit, totalPages: Math.ceil(total / limit), hasNextPage: page * limit < total, hasPrevPage: page > 1 },
    };
  }

  async get(ctx: Ctx, id: string) {
    const [r] = await ctx.tx.select().from(qcCheckLists).where(eq(qcCheckLists.id, id)).limit(1);
    if (!r) throw new DomainError('QC check list not found', 404);
    const names = new Map((await ctx.tx.select({ id: categories.id, name: categories.name }).from(categories).where(inArray(categories.id, r.categoryIds.length ? r.categoryIds : ['00000000-0000-0000-0000-000000000000']))).map((c) => [c.id, c.name]));
    return this.shape(r, (await this.paramsOf(ctx, [id])).get(id) ?? [], names, await this.opTypes.catalogue(ctx));
  }

  private async valid(ctx: Ctx, input: CheckListInput, id: string | null) {
    const name = String(input.name ?? '').trim().slice(0, 120);
    if (!name) throw new DomainError('Give the check list a name', 422);
    const [taken] = await ctx.tx.select({ id: qcCheckLists.id }).from(qcCheckLists).where(sql`lower(${qcCheckLists.name}) = lower(${name})`).limit(1);
    if (taken && taken.id !== id) throw new DomainError(`A check list is already called ${name}`, 409);
    const stage = input.stage === 'in_process' ? 'in_process' : input.stage === 'final' || !input.stage ? 'final' : null;
    if (!stage) throw new DomainError('A check list is for the final check or an in-process one', 422);
    const kinds = await this.opTypes.catalogue(ctx);
    const operation = stage === 'in_process' ? String(input.operation ?? '') : null;
    if (stage === 'in_process' && !(operation && kinds.has(operation))) throw new DomainError('An in-process check list names its operation', 422);
    const categoryIds = [...new Set((input.categoryIds ?? []).map(String))];
    if (categoryIds.length) {
      const found = await ctx.tx.select({ id: categories.id }).from(categories).where(inArray(categories.id, categoryIds));
      if (found.length !== categoryIds.length) throw new DomainError('A category chosen is not one of the masters', 422);
    }
    const parameters = (input.parameters ?? []).map((p, i) => {
      const parameter = String(p?.parameter ?? '').trim().slice(0, 200);
      if (!parameter) throw new DomainError(`Row ${i + 1}: what is checked?`, 422);
      const numeric = !!p?.numeric;
      const min = numeric ? num(p?.min) : null;
      const max = numeric ? num(p?.max) : null;
      if ([min, max].some((x) => x !== null && !Number.isFinite(x))) throw new DomainError(`Row ${i + 1}: min and max are numbers`, 422);
      if (min !== null && max !== null && min > max) throw new DomainError(`Row ${i + 1}: the min (${min}) is above the max (${max})`, 422);
      // Asked only of a job with one of these steps (none: every job)
      const whenOperations = [...new Set(Array.isArray(p?.whenOperations) ? p.whenOperations.map((x) => String(x)) : [])];
      const unknown = whenOperations.find((x) => !kinds.has(x));
      if (unknown) throw new DomainError(`Row ${i + 1}: "${unknown}" is not an operation`, 422);
      return { parameter, numeric, min, max, expected: numeric ? null : String(p?.expected ?? '').trim().slice(0, 200) || null, unit: numeric ? String(p?.unit ?? '').trim().slice(0, 20) || null : null, whenOperations };
    });
    if (!parameters.length) throw new DomainError('Add at least one thing to check', 422);
    const seen = new Set<string>();
    for (const p of parameters) {
      const k = p.parameter.toLowerCase();
      if (seen.has(k)) throw new DomainError(`"${p.parameter}" is on the list twice`, 422);
      seen.add(k);
    }
    await this.assertNoClash(ctx, id, stage, operation, categoryIds);
    return { name, stage: stage as 'final' | 'in_process', operation, categoryIds, parameters };
  }

  /** One final list a category (and one default); one in-process list an operation and category: among the lists in use */
  private async assertNoClash(ctx: Ctx, id: string | null, stage: string, operation: string | null, categoryIds: string[]) {
    const others = (await this.list(ctx, { stage })).filter((l) => l.id !== id && (stage === 'final' || l.operation === operation));
    const clash = others.find((l) => (categoryIds.length ? l.categoryIds.some((c) => categoryIds.includes(c)) : l.categoryIds.length === 0));
    if (clash) throw new DomainError(`${clash.name} already covers ${categoryIds.length ? 'one of those categories' : 'every category without a list of its own'}${stage === 'in_process' ? ` for ${clash.operationLabel}` : ''}`, 409);
  }

  private async writeParams(ctx: Ctx, listId: string, parameters: Awaited<ReturnType<QcCheckListService['valid']>>['parameters']) {
    await ctx.tx.delete(qcCheckListParameters).where(eq(qcCheckListParameters.listId, listId));
    await ctx.tx.insert(qcCheckListParameters).values(parameters.map((p, i) => ({
      tenantId: ctx.tenantId, listId, seq: i + 1, parameter: p.parameter, numeric: p.numeric,
      minValue: p.min === null ? null : String(p.min), maxValue: p.max === null ? null : String(p.max), expected: p.expected, unit: p.unit, whenOperations: p.whenOperations,
    })));
  }

  async create(ctx: Ctx, input: CheckListInput) {
    const v = await this.valid(ctx, input, null);
    const [r] = await ctx.tx.insert(qcCheckLists).values({ tenantId: ctx.tenantId, name: v.name, stage: v.stage, operation: v.operation, categoryIds: v.categoryIds, createdBy: ctx.userId }).returning();
    await this.writeParams(ctx, r.id, v.parameters);
    return this.get(ctx, r.id);
  }

  /** Changed: the checks made on it keep the readings they had */
  async update(ctx: Ctx, id: string, input: CheckListInput) {
    await this.get(ctx, id);
    const v = await this.valid(ctx, input, id);
    // A new version (PDF page 12): the QC records made on it keep the version and the points they were marked against
    await ctx.tx.update(qcCheckLists).set({ name: v.name, stage: v.stage, operation: v.operation, categoryIds: v.categoryIds, version: sql`${qcCheckLists.version} + 1`, updatedAt: new Date() }).where(eq(qcCheckLists.id, id));
    await this.writeParams(ctx, id, v.parameters);
    return this.get(ctx, id);
  }

  async setActive(ctx: Ctx, id: string, active: boolean) {
    const l = await this.get(ctx, id);
    // Put back in use only while no other list in use covers the same categories (else a check would pick either)
    if (active && !l.active) await this.assertNoClash(ctx, id, l.stage, l.operation, l.categoryIds);
    await ctx.tx.update(qcCheckLists).set({ status: active ? 1 : 0, updatedAt: new Date() }).where(eq(qcCheckLists.id, id));
    return this.get(ctx, id);
  }

  /**
   * The list a check uses: the final one of the category (none: the default one), or the operation's in-process one of
   * the category (none: its one for any category). Null: none set up
   */
  async listFor(ctx: Ctx, input: { stage: 'final' | 'in_process'; categoryIds: (string | null)[]; operation?: string | null }) {
    const lists = (await this.list(ctx, { stage: input.stage })).filter((l) => input.stage === 'final' || l.operation === input.operation);
    const cats = input.categoryIds.filter(Boolean) as string[];
    return lists.find((l) => l.categoryIds.some((c) => cats.includes(c))) ?? lists.find((l) => l.categoryIds.length === 0) ?? null;
  }
}
