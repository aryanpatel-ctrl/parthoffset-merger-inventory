import { Body, Get, Param, Put } from '@nestjs/common';
import { eq } from 'drizzle-orm';
import { Principal } from '../../../core/authz/authz';
import { DocumentService } from '../../../core/documents/documents.service';
import type { Ctx } from '../../../db/db.service';
import { DbService } from '../../../db/db.service';
import { documents, floorPeople, items, jobCardPlanSteps, jobMaterialDemands, machines, salesOrderBookings, tools } from '../../../db/schema';
import { MrService } from '../../../modules/stock/mr.service';
import { Auth, RequirePermission } from '../../../modules/auth/auth.guard';
import { PlanJobInput, PlanStepInput, ProductionPlanService } from '../../../modules/manufacturing/production-plan.service';
import { JOB_CARD } from '../../../modules/sales/order-flow-hooks';
import { platformId, platformIds } from '../../compat-ids';
import { CompatController, oldOk } from '../../compat-http';
import { mongoIds } from '../../compat-shapes';
import { ownedDoc, readAs, runAs } from '../orders-shared';

const CARD = 'jobcardgenerate';
const NOT_FOUND = 'Job Card not found';
type Row = Record<string, unknown>;
const blank = (v: unknown) => v === null || v === undefined || v === '';

/**
 * Production Planning (owner 2026-11-19: Job Card Scheduling's place, a stage of Manufacturing): a job's operations as
 * the planner arranges them. Read with jobcardgenerate_read, saved with jobcardgenerate_update, at the job's plant
 */
@CompatController('production-planning')
export class CompatProductionPlanningController {
  constructor(private readonly db: DbService, private readonly docs: DocumentService, private readonly plans: ProductionPlanService, private readonly mrs: MrService) {}

  @Get(':id')
  @RequirePermission(`${CARD}_read`)
  async view(@Auth() who: Principal, @Param('id') id: string) {
    const out = await readAs(this.db, who, async (ctx) => {
      const cardId = await ownedDoc(this.docs, ctx, who, id, JOB_CARD, `${CARD}_read`, NOT_FOUND);
      return { ...(await this.plans.view(ctx, cardId)), ...(await this.material(ctx, cardId)) };
    });
    return oldOk('Production plan', mongoIds(out));
  }

  /** Its MR (the job's main one, not a cancelled earlier one: its demand's first) and its demand's step: draft until Create MR makes the MR */
  private async material(ctx: Ctx, cardId: string) {
    const live = (await this.mrs.ofJob(ctx, cardId)).filter((m) => m.mrType === 'job' && m.status !== 'cancelled');
    const main = live.find((m) => m.systemDemand) ?? live[0] ?? null;
    const [demand] = await ctx.tx.select({ status: documents.status }).from(jobMaterialDemands).innerJoin(documents, eq(documents.id, jobMaterialDemands.id)).where(eq(jobMaterialDemands.cardId, cardId)).limit(1);
    return { mr: main ? { id: main.id, number: main.number, status: main.status } : null, demandStatus: demand?.status ?? null };
  }

  /** The Job Card's own figures the page changed (owner 2026-11-23: the Job Card page merged into Production Planning); only those sent */
  private async jobOf(ctx: Ctx, j: Row): Promise<PlanJobInput> {
    const out: PlanJobInput = {};
    if (j.paperItemId !== undefined) out.paperItemId = await platformId(ctx.tx, items, j.paperItemId, 'Paper not found');
    if (j.paperCut !== undefined) out.paperCut = j.paperCut as number;
    if (j.wastage !== undefined) out.wastage = j.wastage as number;
    if (j.jobSize !== undefined) out.jobSize = j.jobSize as string | null;
    if (j.notes !== undefined) out.notes = j.notes as string | null;
    if (!blank(j.pressId)) out.pressId = await platformId(ctx.tx, machines, j.pressId, 'Machine not found');
    return out;
  }

  /** The step's ids from the screens' (a copied step's new:1 and a new process as they are) */
  private async stepOf(ctx: Ctx, s: Row): Promise<PlanStepInput> {
    const id = typeof s.id === 'string' && /^new:\d+$/.test(s.id) ? s.id : blank(s.id) ? null : await platformId(ctx.tx, jobCardPlanSteps, s.id, 'That step is not on this job (reload the page)');
    return {
      id,
      operation: s.operation,
      sobId: blank(s.sobId) ? null : await platformId(ctx.tx, salesOrderBookings, s.sobId, 'SOB not found'),
      machineId: s.machineId === undefined ? undefined : blank(s.machineId) ? null : await platformId(ctx.tx, machines, s.machineId, 'Machine not found'),
      operatorId: s.operatorId === undefined ? undefined : blank(s.operatorId) ? null : await platformId(ctx.tx, floorPeople, s.operatorId, 'Employee not found'),
      toolIds: Array.isArray(s.toolIds) ? await platformIds(ctx.tx, tools, s.toolIds, 'Tool not found') : undefined,
    };
  }

  @Put(':id')
  @RequirePermission(`${CARD}_update`)
  async save(@Auth() who: Principal, @Param('id') id: string, @Body() body: Row) {
    const out = await runAs(this.db, who, async (ctx) => {
      const cardId = await ownedDoc(this.docs, ctx, who, id, JOB_CARD, `${CARD}_update`, NOT_FOUND);
      let steps: PlanStepInput[] | undefined;
      if (Array.isArray(body?.steps)) {
        steps = [];
        // One at a time: the transaction's queries are not run side by side
        for (const s of body.steps as Row[]) steps.push(await this.stepOf(ctx, s ?? {}));
      }
      const job = body?.job && typeof body.job === 'object' ? await this.jobOf(ctx, body.job as Row) : undefined;
      const saved = await this.plans.save(ctx, cardId, { steps, job, reason: typeof body?.reason === 'string' ? body.reason : undefined });
      return { ...saved, ...(await this.material(ctx, cardId)) };
    });
    return oldOk(`${out.number}: production plan saved`, mongoIds(out));
  }
}
