import { Body, Controller, Get, Param, ParseUUIDPipe, Patch, Post, Query } from '@nestjs/common';
import { ok } from '../../common/http';
import { parsePaging } from '../../common/paging';
import { assertCan, Principal } from '../../core/authz/authz';
import { DocumentService } from '../../core/documents/documents.service';
import { Ctx, DbService } from '../../db/db.service';
import { Auth, RequirePermission } from '../auth/auth.guard';
import { JobFloorService } from './job-floor.service';
import { JobReleaseService } from './job-release.service';
import { JobScheduleService, StepChange } from './job-schedule.service';

/** The current app's rights on a Job Card: reading it shows its check and steps; changing it releases it */
const READ = 'jobcardgenerate_read';
const UPDATE = 'jobcardgenerate_update';

@Controller('admin/job-cards')
export class JobReleaseController {
  constructor(private readonly db: DbService, private readonly docs: DocumentService, private readonly release: JobReleaseService, private readonly schedule: JobScheduleService) {}

  private run<T>(who: Principal, permission: string, id: string, work: (ctx: Ctx) => Promise<T>) {
    return this.db.inContext({ tenantId: who.tenantId, userId: who.userId }, async (ctx) => {
      const doc = await this.docs.get(ctx, id);
      assertCan(who, permission, { companyId: doc.companyId, plantId: doc.plantId }, `work on ${doc.label}`);
      return work(ctx);
    });
  }

  @Get(':id/ready-check')
  @RequirePermission(READ)
  async readyCheck(@Auth() who: Principal, @Param('id', ParseUUIDPipe) id: string) {
    return ok('Ready check', await this.run(who, READ, id, (ctx) => this.release.readyCheck(ctx, id)));
  }

  @Get(':id/operations')
  @RequirePermission(READ)
  async operations(@Auth() who: Principal, @Param('id', ParseUUIDPipe) id: string) {
    return ok('Job steps', await this.run(who, READ, id, (ctx) => this.release.operationsOf(ctx, id)));
  }

  @Post(':id/release')
  @RequirePermission(UPDATE)
  async doRelease(@Auth() who: Principal, @Param('id', ParseUUIDPipe) id: string, @Body() body: { reason?: unknown }) {
    return ok('Job Card released', await this.run(who, UPDATE, id, (ctx) => this.release.release(ctx, id, body ?? {})));
  }

  @Patch(':id/operations/:stepId')
  @RequirePermission(UPDATE)
  async changeStep(@Auth() who: Principal, @Param('id', ParseUUIDPipe) id: string, @Param('stepId', ParseUUIDPipe) stepId: string, @Body() body: StepChange) {
    return ok('Step changed', await this.run(who, UPDATE, id, (ctx) => this.schedule.changeStep(ctx, id, stepId, body ?? {})));
  }

  @Post(':id/operations/order')
  @RequirePermission(UPDATE)
  async reorder(@Auth() who: Principal, @Param('id', ParseUUIDPipe) id: string, @Body() body: { order?: string[] }) {
    return ok('Step order changed', await this.run(who, UPDATE, id, (ctx) => this.schedule.reorder(ctx, id, body?.order ?? [])));
  }

  @Post(':id/unrelease')
  @RequirePermission(UPDATE)
  async unrelease(@Auth() who: Principal, @Param('id', ParseUUIDPipe) id: string, @Body() body: { reason?: unknown }) {
    return ok('Job Card unreleased', await this.run(who, UPDATE, id, (ctx) => this.release.unrelease(ctx, id, body ?? {})));
  }
}

/** The schedule board: each machine's load by day, for who may read Job Cards */
@Controller('admin/job-schedule')
export class JobScheduleController {
  constructor(private readonly db: DbService, private readonly schedule: JobScheduleService) {}

  @Get()
  @RequirePermission(READ)
  async board(@Auth() who: Principal, @Query() query: { plantId: string; from: string; to: string }) {
    return ok('Schedule', await this.db.inContext({ tenantId: who.tenantId, userId: who.userId }, async (ctx) => {
      const plant = await this.schedule.plantOf(ctx, query.plantId);
      assertCan(who, READ, { companyId: plant.companyId, plantId: plant.id }, 'see this plant\'s schedule');
      return this.schedule.board(ctx, query);
    }));
  }
}

/** Jobs on Floor: every job on the manufacturing flow at a plant, for who may read Job Cards */
@Controller('admin/job-floor')
export class JobFloorController {
  constructor(private readonly db: DbService, private readonly docs: DocumentService, private readonly schedule: JobScheduleService, private readonly floor: JobFloorService) {}

  private atPlant<T>(who: Principal, plantId: unknown, work: (ctx: Ctx, plantId: string) => Promise<T>) {
    return this.db.inContext({ tenantId: who.tenantId, userId: who.userId }, async (ctx) => {
      const plant = await this.schedule.plantOf(ctx, plantId);
      assertCan(who, READ, { companyId: plant.companyId, plantId: plant.id }, 'see this plant\'s jobs');
      return work(ctx, plant.id);
    });
  }

  @Get()
  @RequirePermission(READ)
  async list(@Auth() who: Principal, @Query() query: { plantId: string; finished?: string; q?: string; page?: string; limit?: string }) {
    return ok('Jobs on floor', await this.atPlant(who, query.plantId, (ctx, plantId) => this.floor.list(ctx, { plantId, finished: query.finished === 'true', q: query.q }, parsePaging(query))));
  }

  @Get('signals')
  @RequirePermission(READ)
  async signals(@Auth() who: Principal, @Query() query: { plantId: string }) {
    const plantId = await this.atPlant(who, query.plantId, async (_ctx, id) => id);
    return ok('Job signals', await this.floor.signals(plantId, (work) => this.db.inContext({ tenantId: who.tenantId, userId: who.userId }, work)));
  }

  @Get(':id')
  @RequirePermission(READ)
  async job(@Auth() who: Principal, @Param('id', ParseUUIDPipe) id: string) {
    return ok('Job', await this.db.inContext({ tenantId: who.tenantId, userId: who.userId }, async (ctx) => {
      const doc = await this.docs.get(ctx, id);
      assertCan(who, READ, { companyId: doc.companyId, plantId: doc.plantId }, `see ${doc.label}`);
      return this.floor.job(ctx, id);
    }));
  }
}
