import { Body, Get, HttpCode, Param, Post, Put, Query } from '@nestjs/common';
import { Principal } from '../../../core/authz/authz';
import { DbService } from '../../../db/db.service';
import { DocumentService } from '../../../core/documents/documents.service';
import { Auth, RequirePermission } from '../../../modules/auth/auth.guard';
import { JobPlanService, StepInput } from '../../../modules/manufacturing/job-plan.service';
import { JOB_PLAN } from '../../../modules/manufacturing/manufacturing-types';
import { JS } from '../../../modules/production/production-types';
import { CompatController, oldOk } from '../../compat-http';
import { mongoIds } from '../../compat-shapes';
import { docOfType, oldPaging, ownedDoc, readAs, runAs, textOf } from '../orders-shared';
import { listAsk } from '../production/list-ask';

const READ = 'jobcardgenerate_read';
const MAKE = 'jobcardgenerate_create';
const CHANGE = 'jobcardgenerate_update';
const APPROVE = 'jobPlan_approve';
const CANCEL = 'jobcardgenerate_delete';
const NOT_FOUND = 'Job Plan not found';
type Body = Record<string, unknown> | undefined;

/**
 * The Job Plan (manufacturing step 1): its list and tabs, one plan, made from a completed Job Sheet (its one button),
 * its draft's route changed, worked out again, approved (jobPlan_approve) and cancelled. Read with jobcardgenerate_read
 */
@CompatController('job-plan')
export class CompatJobPlanController {
  constructor(private readonly db: DbService, private readonly docs: DocumentService, private readonly plans: JobPlanService) {}

  /** ?search= (its number, its Job Sheet's, its product's), its tab as ?filter= on status, ?page= / ?limit= */
  @Get()
  @RequirePermission(READ)
  async list(@Auth() who: Principal, @Query() query: Record<string, unknown>) {
    const { page, limit } = oldPaging(query, 25);
    const { statuses, q, status } = listAsk(query, 'status');
    return oldOk('Job Plans', mongoIds(await readAs(this.db, who, (ctx) => this.plans.list(ctx, { q, statuses: statuses.length ? statuses : status ? [status] : [], page, limit }))));
  }

  @Get('counts')
  @RequirePermission(READ)
  async counts(@Auth() who: Principal) {
    return oldOk('Job Plan counts', await readAs(this.db, who, (ctx) => this.plans.counts(ctx)));
  }

  /** The live plan of a Job Sheet (its button: open it, or make one), null when none */
  @Get('by-job-sheet/:sheetId')
  @RequirePermission(READ)
  async ofJobSheet(@Auth() who: Principal, @Param('sheetId') sheetId: string) {
    return oldOk('Job Plan of the Job Sheet', mongoIds(await readAs(this.db, who, async (ctx) => this.plans.liveOf(ctx, await docOfType(ctx, sheetId, JS, 'Job Sheet not found')))));
  }

  @Get(':id')
  @RequirePermission(READ)
  async get(@Auth() who: Principal, @Param('id') id: string) {
    return oldOk('Job Plan', mongoIds(await readAs(this.db, who, async (ctx) => this.plans.get(ctx, await docOfType(ctx, id, JOB_PLAN, NOT_FOUND)))));
  }

  /** Made from a completed Job Sheet as a draft ({ jobSheetId }) */
  @Post()
  @RequirePermission(MAKE)
  async create(@Auth() who: Principal, @Body() body: Body) {
    const plan = await runAs(this.db, who, async (ctx) => {
      const sheetId = await ownedDoc(this.docs, ctx, who, body?.jobSheetId, JS, MAKE, 'Job Sheet not found');
      return this.plans.fromJobSheet(ctx, sheetId);
    });
    return oldOk(`${plan.number} made from ${plan.jobSheetNumber}`, mongoIds(plan));
  }

  /** A draft's route ({ steps: [{ seq, operation, after, yieldPct, setupLoss }]: each after the one before when after is not sent }) and notes */
  @Put(':id')
  @RequirePermission(CHANGE)
  async update(@Auth() who: Principal, @Param('id') id: string, @Body() body: Body) {
    const plan = await runAs(this.db, who, async (ctx) => {
      const uuid = await ownedDoc(this.docs, ctx, who, id, JOB_PLAN, CHANGE, NOT_FOUND);
      const steps = body?.steps === undefined ? undefined : body.steps as StepInput[];
      return this.plans.update(ctx, uuid, { steps, notes: body?.notes });
    });
    return oldOk(`${plan.number} saved`, mongoIds(plan));
  }

  @Post(':id/recalculate')
  @HttpCode(200)
  @RequirePermission(CHANGE)
  async recalculate(@Auth() who: Principal, @Param('id') id: string) {
    const plan = await runAs(this.db, who, async (ctx) => this.plans.recalculate(ctx, await ownedDoc(this.docs, ctx, who, id, JOB_PLAN, CHANGE, NOT_FOUND)));
    return oldOk(`${plan.number} worked out again`, mongoIds(plan));
  }

  @Post(':id/approve')
  @HttpCode(200)
  @RequirePermission(APPROVE)
  async approve(@Auth() who: Principal, @Param('id') id: string) {
    const plan = await runAs(this.db, who, async (ctx) => this.plans.approve(ctx, await ownedDoc(this.docs, ctx, who, id, JOB_PLAN, APPROVE, NOT_FOUND)));
    return oldOk(`${plan.number} approved`, mongoIds(plan));
  }

  @Post(':id/cancel')
  @HttpCode(200)
  @RequirePermission(CANCEL)
  async cancel(@Auth() who: Principal, @Param('id') id: string, @Body() body: Body) {
    const plan = await runAs(this.db, who, async (ctx) => {
      const uuid = await ownedDoc(this.docs, ctx, who, id, JOB_PLAN, CANCEL, NOT_FOUND);
      return this.plans.cancel(ctx, uuid, textOf(body?.reason) || body?.cancelReason);
    });
    return oldOk(`${plan.number} cancelled`, mongoIds(plan));
  }
}
