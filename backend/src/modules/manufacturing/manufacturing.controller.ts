import { Body, Controller, Get, Param, ParseUUIDPipe, Post } from '@nestjs/common';
import { ok } from '../../common/http';
import { assertCan, Principal } from '../../core/authz/authz';
import { DocumentService } from '../../core/documents/documents.service';
import { Ctx, DbService } from '../../db/db.service';
import { Auth, RequirePermission } from '../auth/auth.guard';
import { JobReleaseService } from './job-release.service';

/** The current app's rights on a Job Card: reading it shows its check and steps; changing it releases it */
const READ = 'jobcardgenerate_read';
const UPDATE = 'jobcardgenerate_update';

@Controller('admin/job-cards')
export class JobReleaseController {
  constructor(private readonly db: DbService, private readonly docs: DocumentService, private readonly release: JobReleaseService) {}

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

  @Post(':id/unrelease')
  @RequirePermission(UPDATE)
  async unrelease(@Auth() who: Principal, @Param('id', ParseUUIDPipe) id: string, @Body() body: { reason?: unknown }) {
    return ok('Job Card unreleased', await this.run(who, UPDATE, id, (ctx) => this.release.unrelease(ctx, id, body ?? {})));
  }
}
