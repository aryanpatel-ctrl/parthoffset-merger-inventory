import { Body, Controller, Get, Param, ParseUUIDPipe, Patch, Post, Query, Res } from '@nestjs/common';
import type { Response } from 'express';
import { ok } from '../../common/http';
import { EXPORT_PAGING, pagingOf } from '../../common/paging';
import { readFor } from '../../common/read-only';
import { assertCan, Principal } from '../../core/authz/authz';
import { Ctx, DbService } from '../../db/db.service';
import { sendListExport } from '../../integration/excel/list-export';
import { Auth, RequirePermission } from '../auth/auth.guard';
import { scopeOfAny } from '../reports/report-scope';
import { ReviewDecision } from './domain/mr-rules';
import { InventoryListsService, MrListQuery } from './inventory-lists.service';
import { MrInput, MrService } from './mr.service';
import { ProjectedStockService } from './projected-stock.service';

/**
 * Who reads MRs, and so their list: the MR type's readers (DocumentType.readRights, inventory.module.ts: its readers,
 * its approvers and the buyers, as the current app's MR page), any one of them, each for its companies and plants
 */
export const MR_READERS = ['materialRequisition_read', 'materialRequisition_approve', 'rfq_read'];
/** Who sends an MR's lines back to Review: the buyers (they make or send RFQs) */
export const BUYERS = ['rfq_create', 'rfq_send'];

/**
 * Material requisitions: raise, edit, submit, review line by line, send for RFQ, accept a rejection, cancel, issue
 * stock to them
 */
@Controller('admin/material-requisitions')
export class MrController {
  constructor(
    private readonly db: DbService,
    private readonly mrs: MrService,
    private readonly projected: ProjectedStockService,
    private readonly lists: InventoryListsService,
  ) {}

  private run<T>(who: Principal, work: (ctx: Ctx) => Promise<T>) {
    return this.db.inContext({ tenantId: who.tenantId, userId: who.userId }, work);
  }

  /**
   * The MR with each line's live figures and its item's projected stock without this MR (the ones decisions were made
   * on are in each line's atReview)
   */
  private async view(ctx: Ctx, id: string) {
    const mr = await this.mrs.get(ctx, id);
    const figures = await this.mrs.figures(ctx, id);
    const projected = await this.projected.projectedFor(ctx, mr.companyId, mr.lines.map((l) => l.itemId), { excludeMrId: id });
    return { ...mr, lines: mr.lines.map((l) => ({ ...l, figures: figures.find((f) => f.lineId === l.id)?.figures, projected: projected.get(l.itemId) })) };
  }

  @Post()
  @RequirePermission('materialRequisition_create')
  async create(@Auth() who: Principal, @Body() body: MrInput) {
    return ok('MR saved as draft', await this.run(who, async (ctx) => this.view(ctx, (await this.mrs.create(ctx, body || {}, who)).id)));
  }

  /**
   * The MR list (the current app's MR list and Review queue): ?q (number, remarks, purpose, job, item), status (one or
   * several; its buttons' words: draft, submitted, approved, fulfilled, rejected, closed, cancelled), reviewStatus (the
   * Review queue's tabs: pending, in_process, approved, rejected, ended, all), fromDate / toDate (made on), mrType,
   * itemId, jobDocId (jobCardId), plantId, companyId, page, limit
   */
  @Get()
  @RequirePermission(MR_READERS)
  async list(@Auth() who: Principal, @Query() query: MrListQuery) {
    return ok('Material requisitions', await readFor(this.db, who, (ctx) => this.lists.mrs(ctx, query, scopeOfAny(who, MR_READERS), pagingOf(query))));
  }

  /** The list as an Excel file (the same query, every row) */
  @Get('export')
  @RequirePermission(MR_READERS)
  async export(@Auth() who: Principal, @Query() query: MrListQuery, @Res() res: Response) {
    const page = await readFor(this.db, who, (ctx) => this.lists.mrs(ctx, query, scopeOfAny(who, MR_READERS), EXPORT_PAGING));
    await sendListExport(res, 'materialRequisition', page.data);
  }

  /** The list's tab counts (the current app's /counts): the same query, plant scope and right; each tab as the list gives it */
  @Get('counts')
  @RequirePermission(MR_READERS)
  async counts(@Auth() who: Principal, @Query() query: MrListQuery) {
    return ok('Material requisition counts', await readFor(this.db, who, (ctx) => this.lists.mrCounts(ctx, query || {}, scopeOfAny(who, MR_READERS))));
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

  /** The decisions, line by line, and the reviewer's own comment if any (kept with the current app's note after it) */
  @Post(':id/review')
  @RequirePermission('materialRequisition_approve')
  async review(@Auth() who: Principal, @Param('id', ParseUUIDPipe) id: string, @Body() body: { decisions: ReviewDecision[]; comment?: string }) {
    return ok('Decision saved', await this.run(who, async (ctx) => { await this.mrs.review(ctx, who, id, body?.decisions || [], body?.comment); return this.view(ctx, id); }));
  }

  @Post(':id/send-for-rfq')
  @RequirePermission('materialRequisition_approve')
  async sendForRfq(@Auth() who: Principal, @Param('id', ParseUUIDPipe) id: string, @Body() body: { lineIds?: string[] }) {
    return ok('Sent for RFQ', await this.run(who, async (ctx) => { await this.mrs.sendForRfq(ctx, who, id, body?.lineIds); return this.view(ctx, id); }));
  }

  /** The requester accepts rejected lines of an approved MR: they stop waiting for them (nothing is bought for them) */
  @Post(':id/accept-rejection')
  @RequirePermission('materialRequisition_update')
  async acceptRejection(@Auth() who: Principal, @Param('id', ParseUUIDPipe) id: string, @Body() body: { lineIds?: string[] }) {
    return ok('Rejection accepted', await this.run(who, async (ctx) => {
      const mr = await this.mrs.get(ctx, id);
      assertCan(who, 'materialRequisition_update', { companyId: mr.companyId, plantId: mr.plantId }, 'accept a rejection on this MR');
      await this.mrs.acceptRejection(ctx, id, body?.lineIds);
      return this.view(ctx, id);
    }));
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

  /** The approver takes back Send for RFQ for lines no RFQ or PO buys yet: { lineIds } */
  @Post(':id/undo-send')
  @RequirePermission('materialRequisition_approve')
  async undoSend(@Auth() who: Principal, @Param('id', ParseUUIDPipe) id: string, @Body() body: { lineIds?: string[] }) {
    return ok('Send for RFQ taken back', await this.run(who, async (ctx) => { await this.mrs.undoSend(ctx, who, id, body?.lineIds); return this.view(ctx, id); }));
  }

  /** The buyer sends approved lines back to Review, with a reason: { lineIds, reason } */
  @Post(':id/send-back')
  @RequirePermission(BUYERS)
  async sendBack(@Auth() who: Principal, @Param('id', ParseUUIDPipe) id: string, @Body() body: { lineIds?: string[]; reason?: string }) {
    return ok('Sent back to Review', await this.run(who, async (ctx) => { await this.mrs.sendBack(ctx, who, id, body || {}); return this.view(ctx, id); }));
  }

  /** A closed MR opened again: approved, what it still needs is bought again */
  @Post(':id/reopen')
  @RequirePermission('materialRequisition_update')
  async reopen(@Auth() who: Principal, @Param('id', ParseUUIDPipe) id: string, @Body() body: { reason?: string }) {
    return ok('MR re-opened', await this.run(who, async (ctx) => {
      const mr = await this.mrs.get(ctx, id);
      assertCan(who, 'materialRequisition_update', { companyId: mr.companyId, plantId: mr.plantId }, 're-open this MR');
      await this.mrs.reopen(ctx, id, body?.reason);
      return this.view(ctx, id);
    }));
  }

  /** A cancelled MR amended: a new draft MR from it */
  @Post(':id/amend')
  @RequirePermission('materialRequisition_create')
  async amend(@Auth() who: Principal, @Param('id', ParseUUIDPipe) id: string) {
    return ok('MR amended: a new draft', await this.run(who, async (ctx) => {
      const mr = await this.mrs.get(ctx, id);
      assertCan(who, 'materialRequisition_create', { companyId: mr.companyId, plantId: mr.plantId }, 'amend this MR');
      return this.view(ctx, (await this.mrs.amend(ctx, who, id)).id);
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
