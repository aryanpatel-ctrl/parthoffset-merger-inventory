import { Body, Get, HttpCode, Param, Post, Query } from '@nestjs/common';
import { Principal } from '../../../core/authz/authz';
import { DomainError } from '../../../core/domain-error';
import { DbService } from '../../../db/db.service';
import { departments, documents, items, materialRequisitions, mrpProposals, plants } from '../../../db/schema';
import { Auth, RequirePermission } from '../../../modules/auth/auth.guard';
import { PlanningService } from '../../../modules/planning/planning.service';
import { MaterialPlanService } from '../../../modules/planning/material-plan.service';
import { PRQ } from '../../../modules/stock/mr.service';
import { and, eq } from 'drizzle-orm';
import { CompatController, oldOk, decisionOf } from '../../compat-http';
import { platformId } from '../../compat-ids';
import { mongoIds } from '../../compat-shapes';
import { defaultOrg, idIn, read, run } from '../shared';

const READ = 'materialRequisition_read';
const RAISE = 'materialRequisition_create';
const APPROVE = 'materialRequisition_approve';
type Row = Record<string, unknown>;

/** The Material Planning screen: run MRP, read what it recommends, and turn a Buy into a Purchase Requisition */
@CompatController('inventory/material-planning')
export class CompatPlanningController {
  constructor(private readonly db: DbService, private readonly planning: PlanningService, private readonly materialPlan: MaterialPlanService) {}

  /** ERPNext's Material Requirements Planning report: ?fromDate=&toDate=&item=&plant=&itemType= */
  @Get()
  @RequirePermission(READ)
  async latest(@Auth() who: Principal, @Query() q: Row) {
    return oldOk('Material planning', await read(this.db, who, async (ctx) => mongoIds(await this.planning.latest(ctx, (await defaultOrg(ctx)).companyId, await this.filtersOf(ctx, q)))));
  }

  /** ERPNext's bucket view: ?size=daily|weekly|monthly&basis=delivery_date|release_date and the report's filters */
  @Get('buckets')
  @RequirePermission(READ)
  async buckets(@Auth() who: Principal, @Query() q: Row) {
    const size = ['daily', 'weekly', 'monthly'].includes(String(q?.size)) ? (String(q.size) as 'daily' | 'weekly' | 'monthly') : 'monthly';
    const basis = String(q?.basis) === 'release_date' ? 'release_date' as const : 'delivery_date' as const;
    return oldOk('Material planning buckets', await read(this.db, who, async (ctx) => mongoIds(await this.planning.buckets(ctx, (await defaultOrg(ctx)).companyId, { ...(await this.filtersOf(ctx, q)), size, basis }))));
  }

  /** ERPNext's Production Planning Report: per job, each material needed against stock and what is coming (?basedOn=&orderBy=) */
  @Get('production-planning-report')
  @RequirePermission(READ)
  async productionPlanningReport(@Auth() who: Principal, @Query() q: Row) {
    const basedOn = ['work_order', 'sales_order', 'material_request'].includes(String(q?.basedOn)) ? (String(q.basedOn) as 'work_order') : 'work_order';
    const orderBy = String(q?.orderBy) === 'required_date' ? 'required_date' as const : 'delivery_date' as const;
    return oldOk('Production Planning Report', await read(this.db, who, async (ctx) => {
      const org = await defaultOrg(ctx);
      return mongoIds(await this.materialPlan.report(ctx, org.companyId, { basedOn, orderBy, plantId: typeof q?.plant === 'string' && q.plant ? await idIn(ctx.tx, plants, q.plant, 'Plant not found') : null }));
    }));
  }

  private async filtersOf(ctx: Parameters<Parameters<typeof read>[2]>[0], q: Row) {
    const date = (v: unknown) => (typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v) ? v : null);
    return {
      fromDate: date(q?.fromDate), toDate: date(q?.toDate),
      itemId: typeof q?.item === 'string' && q.item ? await idIn(ctx.tx, items, q.item, 'Item not found') : null,
      plantId: typeof q?.plant === 'string' && q.plant ? await idIn(ctx.tx, plants, q.plant, 'Plant not found') : null,
      itemType: typeof q?.itemType === 'string' && q.itemType ? q.itemType : null,
    };
  }

  /** The menu badge: how many proposals wait for someone, read with the screen's own right */
  @Get('count')
  @RequirePermission(READ)
  async count(@Auth() who: Principal) {
    return oldOk('Waiting proposals', await read(this.db, who, async (ctx) => this.planning.waiting(ctx, (await defaultOrg(ctx)).companyId)));
  }

  @Post('run')
  @HttpCode(200)
  @RequirePermission(RAISE)
  async run(@Auth() who: Principal) {
    return oldOk('Planning run', await run(this.db, who, async (ctx) => mongoIds(await this.planning.run(ctx, { companyId: (await defaultOrg(ctx)).companyId }))));
  }

  @Post('proposals/:id/dismiss')
  @HttpCode(200)
  @RequirePermission(RAISE)
  async dismiss(@Auth() who: Principal, @Param('id') id: string) {
    return oldOk('Proposal dismissed', await run(this.db, who, async (ctx) => mongoIds(await this.planning.dismiss(ctx, await platformId(ctx.tx, mrpProposals, id, 'That proposal was not found: run planning again')))));
  }

  @Get('requisitions')
  @RequirePermission(READ)
  async requisitions(@Auth() who: Principal) {
    return oldOk('Purchase Requisitions', await read(this.db, who, async (ctx) => mongoIds(await this.planning.requisitions(ctx, (await defaultOrg(ctx)).companyId))));
  }

  /** The Buy proposals ticked become one requisition, sent for its approval ({ submit: false }: kept as a draft) */
  @Post('requisitions')
  @RequirePermission(RAISE)
  async requisition(@Auth() who: Principal, @Body() body: Row) {
    return oldOk('Purchase Requisition sent for approval', await run(this.db, who, async (ctx) => {
      // The requesting department, when chosen; else the person's own (PlanningService)
      const departmentId = body?.department ? await idIn(ctx.tx, departments, body.department, 'Department not found') : null;
      // Buying for stock: no proposal behind it, its lines and its reason
      if (Array.isArray(body?.lines)) {
        const lines = [];
        for (const l of body.lines as Row[]) lines.push({ itemId: await idIn(ctx.tx, items, l?.itemId, 'Choose the item'), quantity: Number(l?.quantity), uom: typeof l?.uom === 'string' ? l.uom : undefined });
        return mongoIds(await this.planning.stockRequisition(ctx, who, { plantId: (await defaultOrg(ctx)).plantId, reason: body.reason, requiredBy: typeof body.requiredBy === 'string' && body.requiredBy ? body.requiredBy : null, departmentId, lines }));
      }
      const ids = [];
      for (const ref of Array.isArray(body?.proposalIds) ? body.proposalIds : []) ids.push(await idIn(ctx.tx, mrpProposals, ref, 'That proposal was not found: run planning again'));
      return mongoIds(await this.planning.requisition(ctx, who, ids, { submit: body?.submit !== false, departmentId }));
    }));
  }

  /** The approver's decision: { decision: approve | reject, comment } */
  @Post('requisitions/:id/decide')
  @HttpCode(200)
  @RequirePermission(APPROVE)
  async decide(@Auth() who: Principal, @Param('id') id: string, @Body() body: Row) {
    return oldOk('Purchase Requisition decided', await run(this.db, who, async (ctx) => {
      const uuid = await platformId(ctx.tx, materialRequisitions, id, 'Purchase Requisition not found');
      const [doc] = await ctx.tx.select({ id: documents.id }).from(documents).where(and(eq(documents.id, uuid), eq(documents.docType, PRQ))).limit(1);
      if (!doc) throw new DomainError('Purchase Requisition not found', 404);
      return mongoIds(await this.planning.decide(ctx, who, uuid, decisionOf(body?.decision), typeof body?.comment === 'string' ? body.comment : undefined));
    }));
  }
}
