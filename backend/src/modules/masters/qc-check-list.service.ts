import { Injectable } from '@nestjs/common';
import { and, asc, eq, inArray, sql } from 'drizzle-orm';
import { DomainError } from '../../core/domain-error';
import type { Ctx } from '../../db/db.service';
import { categories, clients, products, qcCheckListParameters, qcInstruments, qcCheckLists } from '../../db/schema';
import { OperationCatalogue } from './domain/operations';
import { OperationTypesService } from './operation-types.service';
import type { QcParameter } from '../../db/schema';
import { specOf } from './domain/qc-spec';

export interface CheckListInput {
  name?: string | null;
  stage?: string | null;
  operation?: string | null;
  categoryIds?: string[] | null;
  /** For these products or customers alone (0368; an in-process list) */
  productIds?: string[] | null;
  clientIds?: string[] | null;
  parameters?: { parameter?: string | null; numeric?: boolean | null; min?: number | string | null; max?: number | string | null; target?: number | string | null; instrument?: string | null; instrumentId?: string | null; samples?: number | string | null; expected?: string | null; unit?: string | null; whenOperations?: string[] | null }[] | null;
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

  /** The products or the customers a list may be for, by a word of the name or code: the first 20 (0368) */
  async pick(ctx: Ctx, kind: 'product' | 'client', q: string | null) {
    const word = `%${(q ?? '').trim().replace(/[%_\\]/g, '\\$&')}%`;
    if (kind === 'client') return ctx.tx.select({ id: clients.id, name: clients.name, code: clients.code }).from(clients).where(sql`${clients.name} ilike ${word} or ${clients.code} ilike ${word}`).orderBy(asc(clients.name)).limit(20);
    return ctx.tx.select({ id: products.id, name: products.name, code: products.code, clientName: clients.name }).from(products).leftJoin(clients, eq(clients.id, products.clientId))
      .where(sql`${products.name} ilike ${word} or ${products.code} ilike ${word}`).orderBy(asc(products.name)).limit(20);
  }

  private async paramsOf(ctx: Ctx, listIds: string[]) {
    if (!listIds.length) return new Map<string, QcParameter[]>();
    const rows = await ctx.tx.select().from(qcCheckListParameters).where(inArray(qcCheckListParameters.listId, listIds)).orderBy(asc(qcCheckListParameters.seq));
    const out = new Map<string, QcParameter[]>();
    for (const r of rows) {
      const p: QcParameter = { parameter: r.parameter, numeric: r.numeric, min: num(r.minValue), max: num(r.maxValue), ...(r.targetValue !== null ? { target: num(r.targetValue) } : {}), ...(r.instrument ? { instrument: r.instrument } : {}), ...(r.instrumentId ? { instrumentId: r.instrumentId } : {}), ...(r.samples > 1 ? { samples: r.samples } : {}), expected: r.expected, unit: r.unit, ...(r.whenOperations.length ? { whenOperations: r.whenOperations } : {}) };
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
    const forNames = await this.forNames(ctx, rows);
    return rows.map((r) => this.shape(r, params.get(r.id) ?? [], names, kinds, forNames));
  }

  /** The names of the products and customers the lists are for */
  private async forNames(ctx: Ctx, rows: (typeof qcCheckLists.$inferSelect)[]) {
    const productIds = [...new Set(rows.flatMap((r) => r.productIds))];
    const clientIds = [...new Set(rows.flatMap((r) => r.clientIds))];
    const out = new Map<string, string>();
    if (productIds.length) for (const p of await ctx.tx.select({ id: products.id, name: products.name }).from(products).where(inArray(products.id, productIds))) out.set(p.id, p.name);
    if (clientIds.length) for (const c of await ctx.tx.select({ id: clients.id, name: clients.name }).from(clients).where(inArray(clients.id, clientIds))) out.set(c.id, c.name);
    return out;
  }

  private shape(r: typeof qcCheckLists.$inferSelect, params: QcParameter[], names: Map<string, string>, kinds: OperationCatalogue, forNames = new Map<string, string>()) {
    return {
      id: r.id, name: r.name, stage: r.stage, operation: r.operation, operationLabel: r.operation ? kinds.label(r.operation) : null,
      categoryIds: r.categoryIds, categoryNames: r.categoryIds.map((c) => names.get(c) ?? 'A removed category'), active: r.status === 1, version: r.version,
      productIds: r.productIds, products: r.productIds.map((id) => ({ id, name: forNames.get(id) ?? 'A removed product' })),
      clientIds: r.clientIds, clients: r.clientIds.map((id) => ({ id, name: forNames.get(id) ?? 'A removed customer' })),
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
      .filter((l) => !q || [l.name, l.operationLabel ?? '', ...l.categoryNames, ...l.products.map((p) => p.name), ...l.clients.map((c) => c.name), ...l.parameters.map((p) => p.parameter)].some((t) => t.toLowerCase().includes(q)));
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
    return this.shape(r, (await this.paramsOf(ctx, [id])).get(id) ?? [], names, await this.opTypes.catalogue(ctx), await this.forNames(ctx, [r]));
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
    const productIds = [...new Set((input.productIds ?? []).map(String))];
    const clientIds = [...new Set((input.clientIds ?? []).map(String))];
    if ((productIds.length || clientIds.length) && stage !== 'in_process') throw new DomainError('Only an in-process check list is for named products or customers', 422);
    if ((productIds.length || clientIds.length) && categoryIds.length) throw new DomainError('A check list is for categories, or for named products and customers: not both', 422);
    if (productIds.length > 200 || clientIds.length > 200) throw new DomainError('At most 200 products and 200 customers on one check list', 422);
    if (productIds.length && (await ctx.tx.select({ id: products.id }).from(products).where(inArray(products.id, productIds))).length !== productIds.length) throw new DomainError('A product chosen is not one of the masters', 422);
    if (clientIds.length && (await ctx.tx.select({ id: clients.id }).from(clients).where(inArray(clients.id, clientIds))).length !== clientIds.length) throw new DomainError('A customer chosen is not one of the masters', 422);
    const instruments = await ctx.tx.select({ id: qcInstruments.id, name: qcInstruments.name }).from(qcInstruments);
    const parameters = (input.parameters ?? []).map((p, i) => {
      const parameter = String(p?.parameter ?? '').trim().slice(0, 200);
      if (!parameter) throw new DomainError(`Row ${i + 1}: what is checked?`, 422);
      const numeric = !!p?.numeric;
      const min = numeric ? num(p?.min) : null;
      const max = numeric ? num(p?.max) : null;
      if ([min, max].some((x) => x !== null && !Number.isFinite(x))) throw new DomainError(`Row ${i + 1}: min and max are numbers`, 422);
      if (min !== null && max !== null && min > max) throw new DomainError(`Row ${i + 1}: the min (${min}) is above the max (${max})`, 422);
      const target = numeric ? num(p?.target) : null;
      if (target !== null && !Number.isFinite(target)) throw new DomainError(`Row ${i + 1}: the target is a number`, 422);
      if (target !== null && ((min !== null && target < min) || (max !== null && target > max))) throw new DomainError(`Row ${i + 1}: the target (${target}) is outside its min and max`, 422);
      const samples = numeric && p?.samples !== undefined && p?.samples !== null && p?.samples !== '' ? Number(p.samples) : 1;
      if (!Number.isInteger(samples) || samples < 1 || samples > 10) throw new DomainError(`Row ${i + 1}: 1 to 10 samples are read`, 422);
      // One of the master (its calibration date is checked), or a name as typed before
      const chosen = numeric && p?.instrumentId ? instruments.find((x) => x.id === p.instrumentId) : null;
      if (numeric && p?.instrumentId && !chosen) throw new DomainError(`Row ${i + 1}: the instrument is not one of the master (Master › QC Instruments)`, 422);
      const instrument = chosen ? chosen.name : numeric ? String(p?.instrument ?? '').trim().slice(0, 80) || null : null;
      // Asked only of a job with one of these steps (none: every job)
      const whenOperations = [...new Set(Array.isArray(p?.whenOperations) ? p.whenOperations.map((x) => String(x)) : [])];
      const unknown = whenOperations.find((x) => !kinds.has(x));
      if (unknown) throw new DomainError(`Row ${i + 1}: "${unknown}" is not an operation`, 422);
      return { parameter, numeric, min, max, target, samples, instrument, instrumentId: chosen?.id ?? null, expected: numeric ? null : String(p?.expected ?? '').trim().slice(0, 200) || null, unit: numeric ? String(p?.unit ?? '').trim().slice(0, 20) || null : null, whenOperations };
    });
    if (!parameters.length) throw new DomainError('Add at least one thing to check', 422);
    const seen = new Set<string>();
    for (const p of parameters) {
      const k = p.parameter.toLowerCase();
      if (seen.has(k)) throw new DomainError(`"${p.parameter}" is on the list twice`, 422);
      seen.add(k);
    }
    await this.assertNoClash(ctx, id, stage, operation, categoryIds, productIds, clientIds);
    return { name, stage: stage as 'final' | 'in_process', operation, categoryIds, productIds, clientIds, parameters };
  }

  /** One final list a category (and one default); one in-process list an operation and category: among the lists in use */
  private async assertNoClash(ctx: Ctx, id: string | null, stage: string, operation: string | null, categoryIds: string[], productIds: string[] = [], clientIds: string[] = []) {
    const others = (await this.list(ctx, { stage })).filter((l) => l.id !== id && (stage === 'final' || l.operation === operation));
    // A list for named products or customers (0368): one a product, one a customer, for the operation
    if (productIds.length || clientIds.length) {
      const twice = others.find((l) => l.productIds.some((p) => productIds.includes(p)) || l.clientIds.some((c) => clientIds.includes(c)));
      if (twice) throw new DomainError(`${twice.name} already covers one of those ${twice.productIds.some((p) => productIds.includes(p)) ? 'products' : 'customers'} for ${twice.operationLabel}`, 409);
      return;
    }
    const byCategory = others.filter((l) => !l.productIds.length && !l.clientIds.length);
    const clash = byCategory.find((l) => (categoryIds.length ? l.categoryIds.some((c) => categoryIds.includes(c)) : l.categoryIds.length === 0));
    if (clash) throw new DomainError(`${clash.name} already covers ${categoryIds.length ? 'one of those categories' : 'every category without a list of its own'}${stage === 'in_process' ? ` for ${clash.operationLabel}` : ''}`, 409);
  }

  private async writeParams(ctx: Ctx, listId: string, parameters: Awaited<ReturnType<QcCheckListService['valid']>>['parameters']) {
    await ctx.tx.delete(qcCheckListParameters).where(eq(qcCheckListParameters.listId, listId));
    await ctx.tx.insert(qcCheckListParameters).values(parameters.map((p, i) => ({
      tenantId: ctx.tenantId, listId, seq: i + 1, parameter: p.parameter, numeric: p.numeric,
      minValue: p.min === null ? null : String(p.min), maxValue: p.max === null ? null : String(p.max), targetValue: p.target === null ? null : String(p.target), instrument: p.instrument, instrumentId: p.instrumentId, samples: p.samples, expected: p.expected, unit: p.unit, whenOperations: p.whenOperations,
    })));
  }

  async create(ctx: Ctx, input: CheckListInput) {
    const v = await this.valid(ctx, input, null);
    const [r] = await ctx.tx.insert(qcCheckLists).values({ tenantId: ctx.tenantId, name: v.name, stage: v.stage, operation: v.operation, categoryIds: v.categoryIds, productIds: v.productIds, clientIds: v.clientIds, createdBy: ctx.userId }).returning();
    await this.writeParams(ctx, r.id, v.parameters);
    return this.get(ctx, r.id);
  }

  /** Changed: the checks made on it keep the readings they had */
  async update(ctx: Ctx, id: string, input: CheckListInput) {
    await this.get(ctx, id);
    const v = await this.valid(ctx, input, id);
    // A new version (PDF page 12): the QC records made on it keep the version and the points they were marked against
    await ctx.tx.update(qcCheckLists).set({ name: v.name, stage: v.stage, operation: v.operation, categoryIds: v.categoryIds, productIds: v.productIds, clientIds: v.clientIds, version: sql`${qcCheckLists.version} + 1`, updatedAt: new Date() }).where(eq(qcCheckLists.id, id));
    await this.writeParams(ctx, id, v.parameters);
    return this.get(ctx, id);
  }

  async setActive(ctx: Ctx, id: string, active: boolean) {
    const l = await this.get(ctx, id);
    // Put back in use only while no other list in use covers the same categories (else a check would pick either)
    if (active && !l.active) await this.assertNoClash(ctx, id, l.stage, l.operation, l.categoryIds, l.productIds, l.clientIds);
    await ctx.tx.update(qcCheckLists).set({ status: active ? 1 : 0, updatedAt: new Date() }).where(eq(qcCheckLists.id, id));
    return this.get(ctx, id);
  }

  /**
   * The list a check uses: the final one of the category (none: the default one), or the operation's in-process one of
   * the category (none: its one for any category). Null: none set up
   */
  async listFor(ctx: Ctx, input: { stage: 'final' | 'in_process'; categoryIds: (string | null)[]; operation?: string | null }) {
    const lists = (await this.list(ctx, { stage: input.stage })).filter((l) => (input.stage === 'final' || l.operation === input.operation) && !l.productIds.length && !l.clientIds.length);
    const cats = input.categoryIds.filter(Boolean) as string[];
    return lists.find((l) => l.categoryIds.some((c) => cats.includes(c))) ?? lists.find((l) => l.categoryIds.length === 0) ?? null;
  }

  /**
   * The operation's in-process list made for one of these products, else for this customer (0368: the product QC
   * mapping, asked before the Process Master's template and the category's list). Null: none names them
   */
  async listForProduct(ctx: Ctx, input: { operation: string; productIds: string[]; clientId: string | null }) {
    const lists = (await this.list(ctx, { stage: 'in_process' })).filter((l) => l.operation === input.operation);
    return lists.find((l) => l.productIds.some((p) => input.productIds.includes(p))) ?? (input.clientId ? lists.find((l) => l.clientIds.includes(input.clientId as string)) : undefined) ?? null;
  }
}
