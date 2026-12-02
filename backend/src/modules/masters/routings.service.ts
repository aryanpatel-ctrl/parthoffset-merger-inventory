import { Injectable } from '@nestjs/common';
import { and, asc, eq, ilike, inArray, isNull, ne, or, sql } from 'drizzle-orm';
import { qualified } from '../../db/sql-helpers';
import { likeText } from '../../common/like';
import { paged, parsePaging } from '../../common/paging';
import { AuditService } from '../../core/audit/audit.service';
import { assertCan, Principal } from '../../core/authz/authz';
import { DomainError } from '../../core/domain-error';
import { mainPlant } from '../../core/org/main-plant';
import { Ctx } from '../../db/db.service';
import { categories, machines, plants, products, routings, routingSteps } from '../../db/schema';
import { idOf, optionalText, statusOf, textOf } from '../../common/fields';
import { OperationKind, routingStepsOf, RoutingStepInput } from './domain/operations';
import { OperationTypesService } from './operation-types.service';

export interface RoutingInput {
  plantId?: string;
  categoryId?: string;
  /** A product's own routing (its category's otherwise) */
  productId?: string | null;
  /** The plant's standard routing, for a category with none of its own (no category, no product) */
  standard?: boolean;
  steps?: RoutingStepInput[];
  notes?: string | null;
  reason?: string;
}

/**
 * Routings (spec: the routing rule per category, with an optional override per product; SAP: a plant's routing): the
 * operations a category's jobs run through at a plant, in the floor's order, each required or only when the job asks
 * it, its default work centre (a machine of that plant that runs the operation; a job worker's only where the step may
 * run outside), and whether it may run at a job worker. One active routing per plant and category, and per product.
 * A plant's standard routing (SAP: a reference routing; D365: a route for all items) has no category: a job whose
 * category has none of its own takes it. The rights are the plant's (routing_create / routing_update there). The release
 * (M1) takes a job's product routing, else its category's, else the plant's standard (forJob).
 */
@Injectable()
export class RoutingsService {
  constructor(private readonly audit: AuditService, private readonly opTypes: OperationTypesService) {}

  private async plantOf(ctx: Ctx, given: unknown) {
    if (given !== undefined && given !== null && given !== '') {
      const [p] = await ctx.tx.select({ id: plants.id, companyId: plants.companyId, name: plants.name }).from(plants)
        .where(and(eq(plants.id, idOf(given, 'plant')), eq(plants.status, 1))).limit(1);
      if (!p) throw new DomainError('Plant not found (or not active)', 404);
      return p;
    }
    const main = await mainPlant(ctx);
    if (!main) throw new DomainError('No plant is set up yet: a routing is a plant\'s', 422);
    const [p] = await ctx.tx.select({ id: plants.id, companyId: plants.companyId, name: plants.name }).from(plants).where(eq(plants.id, main.plantId));
    return p;
  }

  /** The category (active), and the product (active, of that category) when the routing is the product's own */
  private async scopeOf(ctx: Ctx, input: RoutingInput): Promise<{ categoryId: string | null; productId: string | null }> {
    if (input.standard !== undefined && typeof input.standard !== 'boolean') throw new DomainError('standard is true or false', 422);
    if (input.standard) {
      if (input.categoryId || input.productId) throw new DomainError('A standard routing is for every category: give no category or product', 422);
      return { categoryId: null, productId: null };
    }
    let productId: string | null = null;
    let categoryId = input.categoryId ? idOf(input.categoryId, 'category') : null;
    if (input.productId) {
      const [p] = await ctx.tx.select({ id: products.id, name: products.name, categoryId: products.categoryId, status: products.status }).from(products)
        .where(eq(products.id, idOf(input.productId, 'product'))).limit(1);
      if (!p) throw new DomainError('Product not found', 404);
      if (p.status !== 1) throw new DomainError(`${p.name} is inactive`, 422);
      if (categoryId && categoryId !== p.categoryId) throw new DomainError(`${p.name} is not of that category: a product's routing is under its own category`, 422);
      categoryId = p.categoryId;
      productId = p.id;
    }
    if (!categoryId) throw new DomainError('Which category is the routing for? (categoryId; or standard: true for the plant\'s standard routing)', 422);
    const [c] = await ctx.tx.select({ id: categories.id, name: categories.name, status: categories.status }).from(categories).where(eq(categories.id, categoryId)).limit(1);
    if (!c) throw new DomainError('Category not found', 404);
    if (c.status !== 1) throw new DomainError(`${c.name} is inactive`, 422);
    return { categoryId: c.id, productId };
  }

  /** The steps checked (order, once each) and each default work centre: active, of the plant, running that operation */
  private async stepsOf(ctx: Ctx, plantId: string, value: unknown) {
    const kinds = await this.opTypes.catalogue(ctx);
    const steps = routingStepsOf(value, kinds);
    const ids = [...new Set(steps.map((s) => s.workCentreId).filter((v) => v !== null && v !== undefined && v !== '').map((v) => idOf(v, 'work centre')))];
    const found = ids.length ? await ctx.tx.select({ id: machines.id, name: machines.name, plantId: machines.plantId, status: machines.status, operationKinds: machines.operationKinds, outside: machines.outside })
      .from(machines).where(inArray(machines.id, ids)) : [];
    return steps.map((s) => {
      if (s.workCentreId === null || s.workCentreId === undefined || s.workCentreId === '') return { ...s, workCentreId: null };
      const label = kinds.label(s.operation);
      const m = found.find((x) => x.id === idOf(s.workCentreId, 'work centre'));
      if (!m) throw new DomainError(`${label}: work centre not found`, 404);
      if (m.plantId !== plantId) throw new DomainError(`${label}: ${m.name} stands in another plant`, 422);
      if (m.status !== 1) throw new DomainError(`${label}: ${m.name} is inactive`, 422);
      if (!m.operationKinds.includes(s.operation)) throw new DomainError(`${label}: ${m.name} does not run ${label.toLowerCase()} (add it to the machine's operations first)`, 422);
      if (m.outside && !s.mayRunOutside) throw new DomainError(`${label}: ${m.name} is a job worker's: let the step run outside (mayRunOutside) to make it the default`, 422);
      return { ...s, workCentreId: m.id };
    });
  }

  private async assertFree(ctx: Ctx, key: { plantId: string; categoryId: string | null; productId: string | null }, exceptId?: string) {
    const [other] = await ctx.tx.select({ id: routings.id }).from(routings).where(and(
      eq(routings.plantId, key.plantId), key.categoryId ? eq(routings.categoryId, key.categoryId) : isNull(routings.categoryId), key.productId ? eq(routings.productId, key.productId) : isNull(routings.productId),
      eq(routings.status, 1), exceptId ? ne(routings.id, exceptId) : undefined,
    )).limit(1);
    if (other) throw new DomainError(key.categoryId ? `${key.productId ? 'That product' : 'That category'} already has an active routing at this plant: edit that one` : 'The plant already has an active standard routing: edit that one', 409);
  }

  private async saveSteps(ctx: Ctx, routingId: string, steps: { seq: number; operation: OperationKind; required: boolean; workCentreId: string | null; mayRunOutside: boolean }[]) {
    await ctx.tx.delete(routingSteps).where(eq(routingSteps.routingId, routingId));
    await ctx.tx.insert(routingSteps).values(steps.map((s) => ({ tenantId: ctx.tenantId, routingId, ...s })));
  }

  async create(ctx: Ctx, actor: Principal, input: RoutingInput) {
    const plant = await this.plantOf(ctx, input.plantId);
    assertCan(actor, 'routing_create', { companyId: plant.companyId, plantId: plant.id }, 'make routings here');
    const scope = await this.scopeOf(ctx, input);
    const steps = await this.stepsOf(ctx, plant.id, input.steps);
    await this.assertFree(ctx, { plantId: plant.id, ...scope });
    const [row] = await ctx.tx.insert(routings).values({ tenantId: ctx.tenantId, plantId: plant.id, ...scope, notes: optionalText(input.notes, 'Notes', 1000), createdBy: ctx.userId })
      .returning({ id: routings.id });
    await this.saveSteps(ctx, row.id, steps);
    await this.audit.record(ctx, { docType: 'ROUTING', docId: row.id, action: 'create', changes: [{ field: 'steps', from: null, to: steps.map((s) => s.operation) }] });
    return this.get(ctx, row.id);
  }

  /** Its steps (sent: they replace the routing's) and notes; the plant, category and product stay */
  async update(ctx: Ctx, actor: Principal, id: string, input: RoutingInput) {
    const before = await this.get(ctx, id);
    assertCan(actor, 'routing_update', { companyId: before.companyId, plantId: before.plantId }, 'edit routings here');
    if ((input.plantId !== undefined && input.plantId !== before.plantId) || (input.categoryId !== undefined && (input.categoryId ?? null) !== before.categoryId)
      || (input.productId !== undefined && (input.productId ?? null) !== before.productId) || (input.standard !== undefined && input.standard !== before.standard)) {
      throw new DomainError('A routing\'s plant, category and product stay: make a new routing for another', 422);
    }
    const changes: { field: string; from: unknown; to: unknown }[] = [];
    if (input.steps !== undefined) {
      const steps = await this.stepsOf(ctx, before.plantId, input.steps);
      const was = before.steps.map(({ seq, operation, required, workCentreId, mayRunOutside }) => ({ seq, operation, required, workCentreId, mayRunOutside }));
      if (JSON.stringify(was) !== JSON.stringify(steps)) {
        await this.saveSteps(ctx, id, steps);
        changes.push({ field: 'steps', from: was, to: steps });
      }
    }
    if (input.notes !== undefined) {
      const notes = optionalText(input.notes, 'Notes', 1000);
      if (notes !== before.notes) changes.push({ field: 'notes', from: before.notes, to: notes });
      await ctx.tx.update(routings).set({ notes }).where(eq(routings.id, id));
    }
    if (!changes.length) return before;
    await ctx.tx.update(routings).set({ updatedAt: new Date() }).where(eq(routings.id, id));
    await this.audit.record(ctx, { docType: 'ROUTING', docId: id, action: 'update', changes, reason: optionalText(input.reason, 'Reason') });
    return this.get(ctx, id);
  }

  /** Active (1) or inactive (0); one active routing per plant, category and product */
  async setStatus(ctx: Ctx, actor: Principal, id: string, status: unknown, reason?: string) {
    const to = statusOf(status);
    const before = await this.get(ctx, id);
    assertCan(actor, 'routing_update', { companyId: before.companyId, plantId: before.plantId }, 'edit routings here');
    if (before.status === to) return before;
    if (to === 1) await this.assertFree(ctx, { plantId: before.plantId, categoryId: before.categoryId, productId: before.productId }, id);
    await ctx.tx.update(routings).set({ status: to, updatedAt: new Date() }).where(eq(routings.id, id));
    await this.audit.record(ctx, { docType: 'ROUTING', docId: id, action: 'update', changes: [{ field: 'status', from: before.status, to }], reason: optionalText(reason, 'Reason') });
    return this.get(ctx, id);
  }

  async get(ctx: Ctx, id: string) {
    const [r] = await this.getMany(ctx, [id]);
    if (!r) throw new DomainError('Routing not found', 404);
    return r;
  }

  /** Several routings with their steps, in the order of `ids`, in three reads (a list's rows) */
  async getMany(ctx: Ctx, ids: string[]) {
    if (!ids.length) return [];
    const kinds = await this.opTypes.catalogue(ctx);
    const heads = await ctx.tx.select({
      id: routings.id, plantId: routings.plantId, companyId: plants.companyId, plantName: plants.name, categoryId: routings.categoryId, categoryName: categories.name,
      productId: routings.productId, productName: products.name, notes: routings.notes, status: routings.status, createdAt: routings.createdAt, updatedAt: routings.updatedAt,
    }).from(routings).innerJoin(plants, eq(plants.id, routings.plantId)).leftJoin(categories, eq(categories.id, routings.categoryId))
      .leftJoin(products, eq(products.id, routings.productId)).where(inArray(routings.id, ids));
    const steps = await ctx.tx.select({
      routingId: routingSteps.routingId, seq: routingSteps.seq, operation: routingSteps.operation, required: routingSteps.required, workCentreId: routingSteps.workCentreId, workCentreName: machines.name,
      mayRunOutside: routingSteps.mayRunOutside,
    }).from(routingSteps).leftJoin(machines, eq(machines.id, routingSteps.workCentreId)).where(inArray(routingSteps.routingId, ids)).orderBy(asc(routingSteps.seq));
    const byId = new Map(heads.map((r) => [r.id, r]));
    return ids.filter((id) => byId.has(id)).map((id) => {
      const r = byId.get(id) as (typeof heads)[number];
      return {
        ...r,
        standard: r.categoryId === null,
        steps: steps.filter((s) => s.routingId === id).map(({ routingId: _r, ...s }) => {
          const kind = kinds.def(s.operation);
          return { ...s, operation: s.operation as OperationKind, label: kind.label, stage: kind.stage, unitIn: kind.unitIn, unitOut: kind.unitOut, perSide: kind.perSide };
        }),
      };
    });
  }

  /** The plant's standard routing's steps: where each process normally runs (the Process Master keeps them) */
  async standardSteps(ctx: Ctx, plantId: string) {
    const [routing] = await ctx.tx.select({ id: routings.id }).from(routings).where(and(eq(routings.plantId, plantId), isNull(routings.categoryId), isNull(routings.productId), eq(routings.status, 1))).limit(1);
    if (!routing) return [];
    return ctx.tx.select({ seq: routingSteps.seq, operation: routingSteps.operation, required: routingSteps.required, workCentreId: routingSteps.workCentreId, mayRunOutside: routingSteps.mayRunOutside }).from(routingSteps)
      .where(eq(routingSteps.routingId, routing.id)).orderBy(asc(routingSteps.seq));
  }

  /**
   * The routing a job takes at its plant: its product's own, else its category's, else the plant's standard (active;
   * the most specific wins, as D365's operation relations); null when none. takenFrom says which
   */
  async forJob(ctx: Ctx, given: { plantId?: string; categoryId?: string; productId?: string | null }) {
    const job = {
      plantId: idOf(given.plantId, 'plant'), categoryId: idOf(given.categoryId, 'category'),
      productId: textOf(given.productId) ? idOf(given.productId, 'product') : null,
    };
    const rows = await ctx.tx.select({ id: routings.id, categoryId: routings.categoryId, productId: routings.productId }).from(routings).where(and(
      eq(routings.plantId, job.plantId), eq(routings.status, 1),
      sql`(${routings.categoryId} = ${job.categoryId} or ${routings.categoryId} is null)`,
      job.productId ? sql`(${routings.productId} = ${job.productId} or ${routings.productId} is null)` : isNull(routings.productId),
    ));
    const product = rows.find((r) => r.productId !== null);
    const category = rows.find((r) => r.productId === null && r.categoryId !== null);
    const standard = rows.find((r) => r.categoryId === null);
    const pick = product ?? category ?? standard;
    if (!pick) return null;
    return { ...(await this.get(ctx, pick.id)), takenFrom: pick === product ? 'product' : pick === category ? 'category' : 'standard' };
  }

  /**
   * ?status=all: inactive ones too (0: those alone); `statuses` (the code's, a list's tab) in its place. ?q=: a word of
   * its plant's, category's or product's name, or "standard" for the plants' standard routings
   */
  async list(ctx: Ctx, query: { plantId?: string; categoryId?: string; productId?: string; status?: string; statuses?: number[]; q?: string; page?: string; limit?: string }) {
    const paging = parsePaging(query);
    const word = textOf(query.q).trim();
    const like = likeText(word);
    const where = and(
      Array.isArray(query.statuses) ? inArray(routings.status, query.statuses.length ? query.statuses.map(Number) : [-1])
        : query.status === 'all' ? undefined : eq(routings.status, query.status === '0' ? 0 : 1),
      textOf(query.plantId) ? eq(routings.plantId, idOf(query.plantId, 'plant')) : undefined,
      textOf(query.categoryId) ? eq(routings.categoryId, idOf(query.categoryId, 'category')) : undefined,
      textOf(query.productId) ? eq(routings.productId, idOf(query.productId, 'product')) : undefined,
      word ? or(ilike(plants.name, like), ilike(categories.name, like), ilike(products.name, like), word.length >= 3 && 'standard'.startsWith(word.toLowerCase()) ? isNull(routings.categoryId) : undefined) : undefined,
    );
    const rows = await ctx.tx.select({
      id: routings.id, plantId: routings.plantId, plantName: plants.name, categoryId: routings.categoryId, categoryName: categories.name, productId: routings.productId,
      productName: products.name, status: routings.status, standard: sql<boolean>`${routings.categoryId} is null`,
      steps: sql<string[]>`(select coalesce(array_agg(s.operation order by s.seq), '{}') from routing_steps s where s.routing_id = ${qualified(routings.id)})`,
    }).from(routings).innerJoin(plants, eq(plants.id, routings.plantId)).leftJoin(categories, eq(categories.id, routings.categoryId))
      .leftJoin(products, eq(products.id, routings.productId)).where(where)
      .orderBy(asc(plants.code), sql`${categories.name} nulls first`, sql`${products.name} nulls first`).limit(paging.limit).offset(paging.offset);
    // Counted over the same joins: the search reads the names
    const [{ total }] = await ctx.tx.select({ total: sql<number>`count(*)::int` }).from(routings).innerJoin(plants, eq(plants.id, routings.plantId))
      .leftJoin(categories, eq(categories.id, routings.categoryId)).leftJoin(products, eq(products.id, routings.productId)).where(where);
    return paged(rows, total, paging);
  }
}
