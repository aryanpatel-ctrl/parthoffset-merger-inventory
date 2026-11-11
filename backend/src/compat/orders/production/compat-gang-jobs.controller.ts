import { Body, Get, HttpCode, Param, Post, Query } from '@nestjs/common';
import { parsePaging } from '../../../common/paging';
import { Principal } from '../../../core/authz/authz';
import { DocumentService } from '../../../core/documents/documents.service';
import { DbService } from '../../../db/db.service';
import { jobSheets } from '../../../db/schema';
import { Auth, RequirePermission } from '../../../modules/auth/auth.guard';
import { GANG_APPROVE, GJ } from '../../../modules/production/domain/gang-rules';
import { GangJobService } from '../../../modules/production/gang-job.service';
import { WorkflowService } from '../../../core/workflow/workflow.service';
import { CompatController, oldOk } from '../../compat-http';
import { mongoIds } from '../../compat-shapes';
import { idIn, read, run } from '../../inventory/shared';
import { ownedDoc } from '../orders-shared';

const READ = 'jobSheetPreparation_read';
const UPDATE = 'jobSheetPreparation_update';
const NOT_FOUND = 'Gang Job not found (removed in the meantime?). Reload the page.';
type Row = Record<string, unknown>;

/** The Gang Jobs screen: made from a complete Job Sheet of several products, checked, sent for approval */
@CompatController('gang-jobs')
export class CompatGangJobsController {
  constructor(private readonly db: DbService, private readonly docs: DocumentService, private readonly gangs: GangJobService, private readonly workflow: WorkflowService) {}

  @Get()
  @RequirePermission(READ)
  async list(@Auth() who: Principal, @Query() query: Row) {
    // The old screens' list (ListingLayout) asks ?search= and ?status=all, the new ?q= and a status or none
    const status = typeof query.status === 'string' && query.status !== 'all' && query.status !== '' ? query.status : undefined;
    const q = (query.q ?? query.search) as string | undefined;
    return oldOk('Gang Jobs', await read(this.db, who, async (ctx) => mongoIds(await this.gangs.list(ctx, { q, status, card: query.card as string, sort: query.sort as string }, parsePaging(query)))));
  }

  /** The list's tab counts (declared before :id) */
  @Get('counts')
  @RequirePermission(READ)
  async counts(@Auth() who: Principal, @Query() query: Row) {
    return oldOk('Gang Job counts', await read(this.db, who, async (ctx) => this.gangs.counts(ctx, { q: query.q as string })));
  }

  /** The complete sheets of several products with no live Gang Job */
  @Get('sheets')
  @RequirePermission(READ)
  async sheets(@Auth() who: Principal) {
    return oldOk('Job Sheets to gang', await read(this.db, who, async (ctx) => mongoIds(await this.gangs.candidates(ctx))));
  }

  @Get(':id')
  @RequirePermission(READ)
  async get(@Auth() who: Principal, @Param('id') id: string) {
    return oldOk('Gang Job', await read(this.db, who, async (ctx) => {
      const uuid = await ownedDoc(this.docs, ctx, who, id, GJ, READ, NOT_FOUND);
      return mongoIds({ ...await this.gangs.get(ctx, uuid), waiting: await this.workflow.waitingOn(ctx, who, uuid) });
    }));
  }

  @Post()
  @RequirePermission(UPDATE)
  async create(@Auth() who: Principal, @Body() body: Row) {
    return oldOk('Gang Job made', await run(this.db, who, async (ctx) => {
      const sheet = await idIn(ctx.tx, jobSheets, body?.jobSheetId, 'Choose the Job Sheet');
      const doc = await this.docs.get(ctx, sheet);
      await ownedDoc(this.docs, ctx, who, doc.id, 'JS', UPDATE, 'Job Sheet not found');
      return mongoIds(await this.gangs.create(ctx, { jobSheetId: sheet, notes: body?.notes }));
    }));
  }

  @Post(':id/submit')
  @HttpCode(200)
  @RequirePermission(UPDATE)
  async submit(@Auth() who: Principal, @Param('id') id: string) {
    return oldOk('Gang Job sent for approval', await run(this.db, who, async (ctx) => mongoIds(await this.gangs.submit(ctx, await ownedDoc(this.docs, ctx, who, id, GJ, UPDATE, NOT_FOUND)))));
  }

  /** The approver's decision: { decision: approve | reject, comment }. The rule's step right is the workflow's further check */
  @Post(':id/decide')
  @HttpCode(200)
  @RequirePermission(GANG_APPROVE)
  async decide(@Auth() who: Principal, @Param('id') id: string, @Body() body: Row) {
    return oldOk('Gang Job decided', await run(this.db, who, async (ctx) => {
      const uuid = await ownedDoc(this.docs, ctx, who, id, GJ, READ, NOT_FOUND);
      return mongoIds(await this.gangs.decide(ctx, who, uuid, body?.decision === 'reject' ? 'reject' : 'approve', typeof body?.comment === 'string' ? body.comment : undefined));
    }));
  }

  @Post(':id/recall')
  @HttpCode(200)
  @RequirePermission(UPDATE)
  async recall(@Auth() who: Principal, @Param('id') id: string) {
    return oldOk('Gang Job taken back', await run(this.db, who, async (ctx) => mongoIds(await this.gangs.recall(ctx, await ownedDoc(this.docs, ctx, who, id, GJ, UPDATE, NOT_FOUND)))));
  }

  @Post(':id/cancel')
  @HttpCode(200)
  @RequirePermission(UPDATE)
  async cancel(@Auth() who: Principal, @Param('id') id: string, @Body() body: Row) {
    return oldOk('Gang Job cancelled', await run(this.db, who, async (ctx) => mongoIds(await this.gangs.cancel(ctx, await ownedDoc(this.docs, ctx, who, id, GJ, UPDATE, NOT_FOUND), typeof body?.reason === 'string' ? body.reason : ''))));
  }
}
