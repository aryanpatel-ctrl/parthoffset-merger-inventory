import { Body, Controller, Get, Param, ParseUUIDPipe, Post, Query } from '@nestjs/common';
import { ok } from '../../common/http';
import { Ctx, DbService } from '../../db/db.service';
import { Auth, RequirePermission } from '../../modules/auth/auth.guard';
import { AccessService } from '../authz/access.service';
import { Principal } from '../authz/authz';
import { WorkflowService } from './workflow.service';

/** Approvals (inbox, decisions, a document's approval history, rules) and role assignments */
@Controller('admin')
export class WorkflowController {
  constructor(
    private readonly db: DbService,
    private readonly workflow: WorkflowService,
    private readonly access: AccessService,
  ) {}

  private run<T>(who: Principal, work: (ctx: Ctx) => Promise<T>) {
    return this.db.inContext({ tenantId: who.tenantId, userId: who.userId }, work);
  }

  @Get('approvals/inbox')
  async inbox(@Auth() who: Principal) {
    return ok('Approvals waiting for you', await this.run(who, (ctx) => this.workflow.inbox(ctx, who)));
  }

  @Post('approvals/:requestId/decide')
  async decide(@Auth() who: Principal, @Param('requestId', ParseUUIDPipe) requestId: string, @Body() body: { decision: 'approve' | 'reject'; comment?: string }) {
    return ok('Decision saved', await this.run(who, (ctx) => this.workflow.decide(ctx, who, { requestId, decision: body?.decision, comment: body?.comment })));
  }

  @Get('approvals/document/:docId')
  async history(@Auth() who: Principal, @Param('docId', ParseUUIDPipe) docId: string) {
    return ok('Approval history', await this.run(who, (ctx) => this.workflow.history(ctx, docId)));
  }

  @Post('approval-rules')
  @RequirePermission('workflow_manage')
  async createRule(@Auth() who: Principal, @Body() body: { docType: string; name: string; companyId?: string; plantId?: string; minAmount?: number; maxAmount?: number; steps: unknown }) {
    return ok('Approval rule created', await this.run(who, (ctx) => this.workflow.createRule(ctx, body)));
  }

  @Post('access/assignments')
  @RequirePermission('access_manage')
  async assign(@Auth() who: Principal, @Body() body: { userId: string; roleId: string; companyId?: string; plantId?: string }) {
    // Only someone who holds the role's rights there may give it
    return ok('Role given', await this.run(who, (ctx) => this.access.assignRole(ctx, body, who)));
  }
}
