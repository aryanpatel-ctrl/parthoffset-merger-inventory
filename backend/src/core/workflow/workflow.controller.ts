import { Body, Controller, Get, Param, ParseUUIDPipe, Post, Query } from '@nestjs/common';
import { ok } from '../../common/http';
import { Ctx, DbService } from '../../db/db.service';
import { Auth, RequirePermission, RightInService, SignedIn } from '../../modules/auth/auth.guard';
import { AccessService } from '../authz/access.service';
import { Principal } from '../authz/authz';
import { DocumentService } from '../documents/documents.service';
import { WorkflowService } from './workflow.service';

/**
 * Approvals (inbox, decisions, a document's approval history, rules) and role assignments. The inbox is the caller's
 * own (only the steps they may decide are in it); a decision needs the step's right for the document's company and
 * plant (and its "_own" right on one's own document), checked by the workflow; a document's approval history is read
 * like its change history: by its readers, or with audit_read for the whole tenant, and by whoever may decide an
 * approval of it that is waiting for them (owner decision 2026-10-31), without its read right; whoever decided a step
 * of one keeps sight of that approval afterwards (owner decision 2026-10-31, SAP: the workflow log is visible to its
 * participants), that approval only.
 */
@Controller('admin')
export class WorkflowController {
  constructor(
    private readonly db: DbService,
    private readonly workflow: WorkflowService,
    private readonly access: AccessService,
    private readonly docs: DocumentService,
  ) {}

  private run<T>(who: Principal, work: (ctx: Ctx) => Promise<T>) {
    return this.db.inContext({ tenantId: who.tenantId, userId: who.userId }, work);
  }

  @Get('approvals/inbox')
  @SignedIn()
  async inbox(@Auth() who: Principal) {
    return ok('Approvals waiting for you', await this.run(who, (ctx) => this.workflow.inbox(ctx, who)));
  }

  @Post('approvals/:requestId/decide')
  @RightInService("the approval step's right for the document's company and plant, and its _own right on your own document")
  async decide(@Auth() who: Principal, @Param('requestId', ParseUUIDPipe) requestId: string, @Body() body: { decision: 'approve' | 'reject'; comment?: string }) {
    return ok('Decision saved', await this.run(who, (ctx) => this.workflow.decide(ctx, who, { requestId, decision: body?.decision, comment: body?.comment })));
  }

  @Get('approvals/document/:docId')
  @RightInService("the document type's read right for its company and plant (DocumentType.readRights), audit_read for the whole tenant, the right to decide an approval of it waiting for you (its current step's right there, its _own on your own document), or a step of it you decided (that approval only)")
  async history(@Auth() who: Principal, @Param('docId', ParseUUIDPipe) docId: string) {
    return ok('Approval history', await this.run(who, async (ctx) => {
      if (await this.workflow.waitsFor(ctx, who, docId) || await this.docs.mayReadHistory(ctx, who, docId)) return this.workflow.history(ctx, docId);
      // Not a reader: the approvals in which they decided a step, else refused as a reader would be
      const mine = await this.workflow.decidedBy(ctx, who, docId);
      if (!mine.length) await this.docs.assertHistoryRead(ctx, who, docId, 'see the approvals of');
      return this.workflow.history(ctx, docId, mine);
    }));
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
