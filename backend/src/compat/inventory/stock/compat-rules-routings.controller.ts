import { Body, Get, HttpCode, Param, Post, Put, Query } from '@nestjs/common';
import { and, asc, eq } from 'drizzle-orm';
import { Principal } from '../../../core/authz/authz';
import { mainPlant } from '../../../core/org/main-plant';
import { WorkflowService } from '../../../core/workflow/workflow.service';
import { Ctx, DbService } from '../../../db/db.service';
import { approvalRules, categories, companies, machines, plants, products, routings } from '../../../db/schema';
import { Auth, RequirePermission } from '../../../modules/auth/auth.guard';
import { OperationTypesService } from '../../../modules/masters/operation-types.service';
import { RoutingsService } from '../../../modules/masters/routings.service';
import { catalogueByModule, rightOf } from '../../../modules/users/domain/permission-catalogue';
import { CompatController, CompatError, oldOk } from '../../compat-http';
import { platformId } from '../../compat-ids';
import { mongoIds, OldPage } from '../../compat-shapes';
import { idIn, optionalIdIn, pageOf, read, run } from '../shared';
import { masterListAsk } from './master-list-ask';

const NOT_FOUND = 'Not found (removed in the meantime?). Reload the page.';
const text = (v: unknown) => (typeof v === 'string' ? v : undefined);
type Row = Record<string, unknown>;

/** A step's right: on the catalogue, and not an "_own" right (that one goes with its step's right, it decides nothing alone) */
const stepRight = (right: string) => { const r = rightOf(right); return !!r && !r.base; };

/**
 * The MR screens decide only an approval's last step (MrService.review refuses the earlier ones, and no screen decides
 * them), so a longer MR rule would leave MRs waiting for good. Requisitions take their steps with phase 10; held here,
 * at the screens, because the platform's own routes can decide every step
 */
const ONE_STEP_ON_SCREEN = ['MR', 'PRQ'];
const assertDecidable = (docType: string | undefined, steps: unknown) => {
  if (docType && ONE_STEP_ON_SCREEN.includes(docType) && Array.isArray(steps) && steps.length > 1) throw new CompatError(400, 'An MR takes one approval step: the MR screens can\'t decide a second one, so MRs would stay waiting');
};

/** The Approval Rules screen, on WorkflowService: no rule here is decided, the screen only shows and keeps them */
@CompatController('inventory/approval-rules')
export class CompatApprovalRulesController {
  constructor(private readonly db: DbService, private readonly workflow: WorkflowService) {}

  /** What the form chooses from: the types that go through approval, the rights, the companies and plants */
  @Get('options')
  @RequirePermission('workflow_manage')
  async options(@Auth() who: Principal) {
    const rights = catalogueByModule().flatMap((m) => m.rights.filter((r) => !r.base).map((r) => ({ key: r.key, label: r.label, module: m.module })));
    return oldOk('Approval rule options', await read(this.db, who, async (ctx) => mongoIds({
      documentTypes: this.workflow.approvalTypes(),
      rights,
      companies: await ctx.tx.select({ id: companies.id, name: companies.name }).from(companies).where(eq(companies.status, 1)).orderBy(asc(companies.code)),
      plants: await ctx.tx.select({ id: plants.id, name: plants.name, companyId: plants.companyId }).from(plants).where(eq(plants.status, 1)).orderBy(asc(plants.code)),
    })));
  }

  /** ?status=all: inactive ones too */
  @Get()
  @RequirePermission('workflow_manage')
  async list(@Auth() who: Principal, @Query('status') status?: string) {
    return oldOk('Approval rules', await read(this.db, who, async (ctx) => mongoIds(await this.workflow.listRules(ctx, { status }))));
  }

  private scope = async (ctx: Ctx, body: Row) => ({
    companyId: body?.companyId === undefined ? undefined : await optionalIdIn(ctx.tx, companies, body.companyId, 'Company not found'),
    plantId: body?.plantId === undefined ? undefined : await optionalIdIn(ctx.tx, plants, body.plantId, 'Plant not found'),
  });

  @Post()
  @RequirePermission('workflow_manage')
  async create(@Auth() who: Principal, @Body() body: Row) {
    assertDecidable(text(body?.docType), body?.steps);
    return oldOk('Approval rule added', await run(this.db, who, async (ctx) => mongoIds(await this.workflow.createRule(ctx, {
      ...await this.scope(ctx, body), docType: text(body?.docType) ?? '', name: body?.name, minAmount: body?.minAmount, maxAmount: body?.maxAmount, steps: body?.steps,
    }, stepRight))));
  }

  @Put(':id')
  @RequirePermission('workflow_manage')
  async update(@Auth() who: Principal, @Param('id') id: string, @Body() body: Row) {
    return oldOk('Approval rule saved', await run(this.db, who, async (ctx) => {
      const ruleId = await platformId(ctx.tx, approvalRules, id, NOT_FOUND);
      const [rule] = await ctx.tx.select({ docType: approvalRules.docType }).from(approvalRules).where(eq(approvalRules.id, ruleId)).limit(1);
      assertDecidable(rule?.docType, body?.steps);
      return mongoIds(await this.workflow.updateRule(ctx, ruleId, {
        ...await this.scope(ctx, body), docType: text(body?.docType), name: body?.name, minAmount: body?.minAmount, maxAmount: body?.maxAmount, steps: body?.steps, reason: text(body?.reason),
      }, stepRight));
    }));
  }

  @Post(':id/status')
  @HttpCode(200)
  @RequirePermission('workflow_manage')
  async status(@Auth() who: Principal, @Param('id') id: string, @Body() body: Row) {
    return oldOk('Approval rule status changed', await run(this.db, who, async (ctx) => mongoIds(await this.workflow.setRuleStatus(ctx, await platformId(ctx.tx, approvalRules, id, NOT_FOUND), Number(body?.status), text(body?.reason)))));
  }
}

/** The Routings screen, on RoutingsService: its rights per plant and its step rules (domain/operations) are the service's. It shows the plant's standard routing and leaves it to the Process Master */
@CompatController('inventory/routings')
export class CompatRoutingsController {
  constructor(private readonly db: DbService, private readonly routings: RoutingsService, private readonly opTypes: OperationTypesService) {}

  /** Steps as the screen sends them: an operation's work centre, if it has one, as the platform's id */
  private steps = async (ctx: Ctx, value: unknown) => {
    if (!Array.isArray(value)) return value as undefined;
    const out: Row[] = [];
    for (const s of value as Row[]) out.push(s && typeof s === 'object' ? { ...s, workCentreId: await optionalIdIn(ctx.tx, machines, s.workCentreId, 'Work centre not found') } : s);
    return out;
  };

  /** What the form chooses from: the plants, the process types in the floor's order (the factory's own too), the categories */
  @Get('options')
  @RequirePermission('routing_read')
  async options(@Auth() who: Principal) {
    return oldOk('Routing options', await read(this.db, who, async (ctx) => mongoIds({
      plants: await ctx.tx.select({ id: plants.id, name: plants.name }).from(plants).where(eq(plants.status, 1)).orderBy(asc(plants.code)),
      mainPlantId: (await mainPlant(ctx))?.plantId ?? null,
      operations: (await this.opTypes.catalogue(ctx)).list({ activeOnly: true }).map((k) => ({ code: k.code, label: k.label, stage: k.stage, askedWhen: k.askedWhen, builtIn: k.builtIn })),
      categories: await ctx.tx.select({ id: categories.id, name: categories.name }).from(categories).where(eq(categories.status, 1)).orderBy(asc(categories.name)),
    })));
  }

  /** A category's active products (a routing's override per product) */
  @Get('products')
  @RequirePermission('routing_read')
  async products(@Auth() who: Principal, @Query('categoryId') categoryId?: string) {
    return oldOk('Products', await read(this.db, who, async (ctx) => mongoIds(await ctx.tx.select({ id: products.id, name: products.name, code: products.code }).from(products)
      .where(and(eq(products.categoryId, await idIn(ctx.tx, categories, categoryId, 'Category not found')), eq(products.status, 1))).orderBy(asc(products.name)))));
  }

  /**
   * Every routing with its steps; ?status=all: inactive ones too. The Job Sheet style list's words (owner 2026-11-17):
   * its tab as ?filter= on routingStatus (active, inactive), ?search= (its plant's, category's or product's name), a page of them
   */
  @Get()
  @RequirePermission('routing_read')
  async list(@Auth() who: Principal, @Query() query: Record<string, unknown>) {
    const ask = masterListAsk(query, 'routingStatus');
    return oldOk('Routings', await read(this.db, who, async (ctx) => {
      const status = ask.status === 'all' ? 'all' : undefined;
      const page = await pageOf<{ id: string }>(ask.layout ? query : { page: 1, limit: 5000 }, (p, limit) => this.routings.list(ctx, ask.layout
        ? { statuses: ask.statuses.length ? ask.statuses : [0, 1], q: ask.q ?? undefined, page: String(p), limit: String(limit) }
        : { status, page: String(p), limit: String(limit) }) as Promise<OldPage<{ id: string }>>);
      // One after the other: the reads share the request's transaction
      const rows = [];
      for (const r of page.data) rows.push(await this.routings.get(ctx, r.id));
      return ask.layout ? { data: mongoIds(rows), pagination: page.pagination } : mongoIds(rows);
    }));
  }

  /** One routing with its steps (the list's View) */
  @Get(':id')
  @RequirePermission('routing_read')
  async one(@Auth() who: Principal, @Param('id') id: string) {
    return oldOk('Routing', await read(this.db, who, async (ctx) => mongoIds(await this.routings.get(ctx, await platformId(ctx.tx, routings, id, NOT_FOUND)))));
  }

  @Post()
  @RequirePermission('routing_create')
  async create(@Auth() who: Principal, @Body() body: Row) {
    return oldOk('Routing added', await run(this.db, who, async (ctx) => mongoIds(await this.routings.create(ctx, who, {
      plantId: (await optionalIdIn(ctx.tx, plants, body?.plantId, 'Plant not found')) ?? undefined,
      categoryId: (await optionalIdIn(ctx.tx, categories, body?.categoryId, 'Category not found')) ?? undefined,
      productId: await optionalIdIn(ctx.tx, products, body?.productId, 'Product not found'),
      steps: await this.steps(ctx, body?.steps),
    }))));
  }

  /** An override: the standard routing, which every job without one takes, is the Process Master's */
  private override = async (ctx: Ctx, id: string) => {
    const routingId = await platformId(ctx.tx, routings, id, NOT_FOUND);
    const [row] = await ctx.tx.select({ categoryId: routings.categoryId }).from(routings).where(eq(routings.id, routingId)).limit(1);
    if (row && row.categoryId === null) throw new CompatError(400, 'The standard routing is kept by the Process Master: add a routing for a category or a product instead');
    return routingId;
  };

  /** Its steps; the plant, category and product stay */
  @Put(':id')
  @RequirePermission('routing_update')
  async update(@Auth() who: Principal, @Param('id') id: string, @Body() body: Row) {
    return oldOk('Routing saved', await run(this.db, who, async (ctx) => mongoIds(await this.routings.update(ctx, who, await this.override(ctx, id), { steps: await this.steps(ctx, body?.steps), reason: text(body?.reason) }))));
  }

  @Post(':id/status')
  @HttpCode(200)
  @RequirePermission('routing_update')
  async status(@Auth() who: Principal, @Param('id') id: string, @Body() body: Row) {
    return oldOk('Routing status changed', await run(this.db, who, async (ctx) => mongoIds(await this.routings.setStatus(ctx, who, await this.override(ctx, id), Number(body?.status), text(body?.reason)))));
  }
}
