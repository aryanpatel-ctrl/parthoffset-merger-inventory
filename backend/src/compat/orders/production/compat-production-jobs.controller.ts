import { Body, Get, HttpCode, Param, Post, Query } from '@nestjs/common';
import { Principal } from '../../../core/authz/authz';
import { DocumentService } from '../../../core/documents/documents.service';
import { DbService } from '../../../db/db.service';
import { Auth, RequirePermission } from '../../../modules/auth/auth.guard';
import { ProductionJobService } from '../../../modules/manufacturing/production-job.service';
import { JOB_CARD } from '../../../modules/sales/order-flow-hooks';
import { CompatController, oldOk } from '../../compat-http';
import { mongoIds } from '../../compat-shapes';
import { oldPaging, ownedDoc, plantFor, plantsFor, readAs, runAs, textOf } from '../orders-shared';

const CARD = 'jobcardgenerate';
const NOT_FOUND = 'Job Card not found';
type Body = Record<string, unknown> | undefined;
const reasonOf = (b: Body) => (typeof b?.reason === 'string' ? b.reason : null);

/**
 * Production Jobs (backend/docs/manufacturing-erp-flow.md F2; ERPNext: the Work Order list and form): a Job Card's
 * life in production. Read with jobcardgenerate_read, moved with jobcardgenerate_update, both at the job's plant
 */
@CompatController('production-jobs')
export class CompatProductionJobsController {
  constructor(private readonly db: DbService, private readonly docs: DocumentService, private readonly jobs: ProductionJobService) {}

  /** The list: ?status= one of open, not_started, in_process, stopped (none: all of them), ?q=, ?plantId= (none: every plant the user may see) */
  @Get()
  @RequirePermission(`${CARD}_read`)
  async list(@Auth() who: Principal, @Query() query: Record<string, unknown>) {
    const out = await readAs(this.db, who, async (ctx) => {
      const plantIds = query.plantId ? [await plantFor(ctx, who, `${CARD}_read`, query.plantId)] : (await plantsFor(ctx, who, `${CARD}_read`)).map((p) => p.id);
      const { page, limit } = oldPaging(query, 25);
      return this.jobs.list(ctx, { plantIds, status: textOf(query.status), q: textOf(query.q), page, limit });
    });
    return oldOk('Production jobs', mongoIds(out));
  }

  /** How many jobs of each status (the list's tabs), with the same search and plant */
  @Get('counts')
  @RequirePermission(`${CARD}_read`)
  async counts(@Auth() who: Principal, @Query() query: Record<string, unknown>) {
    const out = await readAs(this.db, who, async (ctx) => {
      const plantIds = query.plantId ? [await plantFor(ctx, who, `${CARD}_read`, query.plantId)] : (await plantsFor(ctx, who, `${CARD}_read`)).map((p) => p.id);
      return (await this.jobs.list(ctx, { plantIds, q: textOf(query.q), limit: 1 })).counts;
    });
    const all = Object.values(out).reduce((t, n) => t + n, 0);
    return oldOk('Production job counts', { ...out, all });
  }

  @Get(':id')
  @RequirePermission(`${CARD}_read`)
  async job(@Auth() who: Principal, @Param('id') id: string) {
    return oldOk('Production job', mongoIds(await readAs(this.db, who, async (ctx) => this.jobs.job(ctx, await ownedDoc(this.docs, ctx, who, id, JOB_CARD, `${CARD}_read`, NOT_FOUND)))));
  }

  /** Submit to Production: { reason } when the check warns */
  @Post(':id/submit')
  @HttpCode(200)
  @RequirePermission(`${CARD}_update`)
  async submit(@Auth() who: Principal, @Param('id') id: string, @Body() body: Body) {
    const done = await runAs(this.db, who, async (ctx) => this.jobs.submit(ctx, await ownedDoc(this.docs, ctx, who, id, JOB_CARD, `${CARD}_update`, NOT_FOUND), { reason: reasonOf(body) }));
    return oldOk(`${done.number} submitted to production: ${done.operations.length} Operation Cards made`, mongoIds(done));
  }

  /** Back to open: { reason } */
  @Post(':id/withdraw')
  @HttpCode(200)
  @RequirePermission(`${CARD}_update`)
  async withdraw(@Auth() who: Principal, @Param('id') id: string, @Body() body: Body) {
    const done = await runAs(this.db, who, async (ctx) => this.jobs.withdraw(ctx, await ownedDoc(this.docs, ctx, who, id, JOB_CARD, `${CARD}_update`, NOT_FOUND), { reason: reasonOf(body) }));
    return oldOk(`${done.number} is open again`, mongoIds(done));
  }

  /** Stop: { reason } */
  @Post(':id/stop')
  @HttpCode(200)
  @RequirePermission(`${CARD}_update`)
  async stop(@Auth() who: Principal, @Param('id') id: string, @Body() body: Body) {
    const done = await runAs(this.db, who, async (ctx) => this.jobs.stop(ctx, await ownedDoc(this.docs, ctx, who, id, JOB_CARD, `${CARD}_update`, NOT_FOUND), { reason: reasonOf(body) }));
    return oldOk(`${done.number} stopped`, mongoIds(done));
  }

  @Post(':id/reopen')
  @HttpCode(200)
  @RequirePermission(`${CARD}_update`)
  async reopen(@Auth() who: Principal, @Param('id') id: string) {
    const done = await runAs(this.db, who, async (ctx) => this.jobs.reopen(ctx, await ownedDoc(this.docs, ctx, who, id, JOB_CARD, `${CARD}_update`, NOT_FOUND)));
    return oldOk(`${done.number} opened again`, mongoIds(done));
  }
}
