import { Body, Controller, Get, Param, ParseUUIDPipe, Patch, Post } from '@nestjs/common';
import { ok } from '../../common/http';
import { assertCan, Principal } from '../../core/authz/authz';
import { Ctx, DbService } from '../../db/db.service';
import { Auth, RequirePermission } from '../auth/auth.guard';
import { ReviewDecision } from './domain/mr-rules';
import { MrInput, MrService } from './mr.service';

/** Material requisitions: raise, edit, submit, review line by line, send for RFQ, cancel, issue stock to them */
@Controller('admin/material-requisitions')
export class MrController {
  constructor(
    private readonly db: DbService,
    private readonly mrs: MrService,
  ) {}

  private run<T>(who: Principal, work: (ctx: Ctx) => Promise<T>) {
    return this.db.inContext({ tenantId: who.tenantId, userId: who.userId }, work);
  }

  /** The MR with each line's live figures (the ones decisions were made on are in each line's atReview) */
  private async view(ctx: Ctx, id: string) {
    const mr = await this.mrs.get(ctx, id);
    const figures = await this.mrs.figures(ctx, id);
    return { ...mr, lines: mr.lines.map((l) => ({ ...l, figures: figures.find((f) => f.lineId === l.id)?.figures })) };
  }

  @Post()
  @RequirePermission('materialRequisition_create')
  async create(@Auth() who: Principal, @Body() body: MrInput) {
    return ok('MR saved as draft', await this.run(who, async (ctx) => this.view(ctx, (await this.mrs.create(ctx, body || {}, who)).id)));
  }

  @Get(':id')
  @RequirePermission('materialRequisition_read')
  async get(@Auth() who: Principal, @Param('id', ParseUUIDPipe) id: string) {
    return ok('MR', await this.run(who, async (ctx) => {
      const mr = await this.view(ctx, id);
      assertCan(who, 'materialRequisition_read', { companyId: mr.companyId, plantId: mr.plantId }, 'see this MR');
      return mr;
    }));
  }

  @Patch(':id')
  @RequirePermission('materialRequisition_update')
  async update(@Auth() who: Principal, @Param('id', ParseUUIDPipe) id: string, @Body() body: MrInput) {
    return ok('MR saved', await this.run(who, async (ctx) => {
      const mr = await this.mrs.get(ctx, id);
      assertCan(who, 'materialRequisition_update', { companyId: mr.companyId, plantId: mr.plantId }, 'edit this MR');
      await this.mrs.update(ctx, id, body || {});
      return this.view(ctx, id);
    }));
  }

  @Post(':id/submit')
  @RequirePermission('materialRequisition_update')
  async submit(@Auth() who: Principal, @Param('id', ParseUUIDPipe) id: string) {
    return ok('MR submitted for approval', await this.run(who, async (ctx) => {
      const mr = await this.mrs.get(ctx, id);
      assertCan(who, 'materialRequisition_update', { companyId: mr.companyId, plantId: mr.plantId }, 'submit this MR');
      await this.mrs.submit(ctx, id);
      return this.view(ctx, id);
    }));
  }

  @Post(':id/review')
  @RequirePermission('materialRequisition_approve')
  async review(@Auth() who: Principal, @Param('id', ParseUUIDPipe) id: string, @Body() body: { decisions: ReviewDecision[] }) {
    return ok('Decision saved', await this.run(who, async (ctx) => { await this.mrs.review(ctx, who, id, body?.decisions || []); return this.view(ctx, id); }));
  }

  @Post(':id/send-for-rfq')
  @RequirePermission('materialRequisition_approve')
  async sendForRfq(@Auth() who: Principal, @Param('id', ParseUUIDPipe) id: string, @Body() body: { lineIds?: string[] }) {
    return ok('Sent for RFQ', await this.run(who, async (ctx) => { await this.mrs.sendForRfq(ctx, who, id, body?.lineIds); return this.view(ctx, id); }));
  }

  @Post(':id/cancel')
  @RequirePermission('materialRequisition_update')
  async cancel(@Auth() who: Principal, @Param('id', ParseUUIDPipe) id: string, @Body() body: { reason?: string }) {
    return ok('MR cancelled', await this.run(who, async (ctx) => {
      const mr = await this.mrs.get(ctx, id);
      assertCan(who, 'materialRequisition_update', { companyId: mr.companyId, plantId: mr.plantId }, 'cancel this MR');
      await this.mrs.cancel(ctx, id, body?.reason || '');
      return this.view(ctx, id);
    }));
  }

  @Post(':id/close')
  @RequirePermission('materialRequisition_update')
  async close(@Auth() who: Principal, @Param('id', ParseUUIDPipe) id: string, @Body() body: { reason?: string }) {
    return ok('MR closed', await this.run(who, async (ctx) => {
      const mr = await this.mrs.get(ctx, id);
      assertCan(who, 'materialRequisition_update', { companyId: mr.companyId, plantId: mr.plantId }, 'close this MR');
      await this.mrs.close(ctx, id, body?.reason || '');
      return this.view(ctx, id);
    }));
  }

  @Post(':id/issue')
  @RequirePermission('stock_post')
  async issue(@Auth() who: Principal, @Param('id', ParseUUIDPipe) id: string, @Body() body: { lineId: string; storageLocationId: string; quantity: number; uom?: string; batch?: string; postingDate?: string }) {
    return ok('Stock issued', await this.run(who, (ctx) => this.mrs.issue(ctx, { ...body, mrId: id }, who)));
  }
}
