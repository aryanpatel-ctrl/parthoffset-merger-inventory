import { Body, Controller, Get, Param, ParseUUIDPipe, Patch, Post, Query, Res } from '@nestjs/common';
import type { Response } from 'express';
import { ok } from '../../common/http';
import { EXPORT_PAGING, pagingOf } from '../../common/paging';
import { readFor } from '../../common/read-only';
import { assertCan, Principal } from '../../core/authz/authz';
import { WorkflowService } from '../../core/workflow/workflow.service';
import { Ctx, DbService } from '../../db/db.service';
import { sendListExport } from '../../integration/excel/list-export';
import { Auth, RequirePermission } from '../auth/auth.guard';
import { scopeOfAny } from '../../core/authz/data-scope';
import { AdjustmentListQuery, InventoryListsService } from './inventory-lists.service';
import { AdjustmentInput, StockAdjustmentService } from './stock-adjustment.service';

const run = <T>(db: DbService, who: Principal, work: (ctx: Ctx) => Promise<T>) => db.inContext({ tenantId: who.tenantId, userId: who.userId }, work);

/** Stock adjustments: create (draft), edit, submit for approval, approve / reject, post, cancel */
@Controller('admin/stock-adjustments')
export class StockAdjustmentController {
  constructor(
    private readonly db: DbService,
    private readonly adjustments: StockAdjustmentService,
    private readonly workflow: WorkflowService,
    private readonly lists: InventoryListsService,
  ) {}

  /** The adjustment with its approvals (each decision) */
  private async view(ctx: Ctx, id: string) {
    return { ...(await this.adjustments.get(ctx, id)), approvals: await this.workflow.history(ctx, id) };
  }

  @Post()
  @RequirePermission('stockAdjustment_create')
  async create(@Auth() who: Principal, @Body() body: AdjustmentInput) {
    return ok('Stock adjustment saved as draft', await run(this.db, who, async (ctx) => this.view(ctx, (await this.adjustments.create(ctx, body || {}, who)).id)));
  }

  /**
   * The Stock Adjustment list: ?q (number, reason, remarks, stock count, item), status (draft, pending_approval,
   * approved, rejected, posted, cancelled), fromDate / toDate (posting date: the list's Adjustment Date),
   * adjustmentType, reasonCode, itemId, storageLocationId, countId, plantId, companyId, page, limit
   */
  @Get()
  @RequirePermission('stockAdjustment_read')
  async list(@Auth() who: Principal, @Query() query: AdjustmentListQuery) {
    return ok('Stock adjustments', await readFor(this.db, who, (ctx) => this.lists.adjustments(ctx, query, scopeOfAny(who, ['stockAdjustment_read']), pagingOf(query))));
  }

  /** The list as an Excel file (the same query, every row) */
  @Get('export')
  @RequirePermission('stockAdjustment_read')
  async export(@Auth() who: Principal, @Query() query: AdjustmentListQuery, @Res() res: Response) {
    const page = await readFor(this.db, who, (ctx) => this.lists.adjustments(ctx, query, scopeOfAny(who, ['stockAdjustment_read']), EXPORT_PAGING));
    await sendListExport(res, 'stockAdjustment', page.data);
  }

  /** The list's tab counts (the current app's /counts): the same query, plant scope and right; each tab as the list gives it */
  @Get('counts')
  @RequirePermission('stockAdjustment_read')
  async counts(@Auth() who: Principal, @Query() query: AdjustmentListQuery) {
    return ok('Stock adjustment counts', await readFor(this.db, who, (ctx) => this.lists.adjustmentCounts(ctx, query || {}, scopeOfAny(who, ['stockAdjustment_read']))));
  }

  @Get(':id')
  @RequirePermission('stockAdjustment_read')
  async get(@Auth() who: Principal, @Param('id', ParseUUIDPipe) id: string) {
    return ok('Stock adjustment', await run(this.db, who, async (ctx) => {
      const adj = await this.view(ctx, id);
      assertCan(who, 'stockAdjustment_read', { companyId: adj.companyId, plantId: adj.plantId }, 'see this stock adjustment');
      return adj;
    }));
  }

  @Patch(':id')
  @RequirePermission('stockAdjustment_update')
  async update(@Auth() who: Principal, @Param('id', ParseUUIDPipe) id: string, @Body() body: AdjustmentInput) {
    return ok('Stock adjustment saved', await run(this.db, who, async (ctx) => { await this.adjustments.update(ctx, id, body || {}, who); return this.view(ctx, id); }));
  }

  @Post(':id/submit')
  @RequirePermission('stockAdjustment_update')
  async submit(@Auth() who: Principal, @Param('id', ParseUUIDPipe) id: string) {
    return ok('Stock adjustment submitted for approval', await run(this.db, who, async (ctx) => { await this.adjustments.submit(ctx, id, who); return this.view(ctx, id); }));
  }

  @Post(':id/approve')
  @RequirePermission('stockAdjustment_approve')
  async approve(@Auth() who: Principal, @Param('id', ParseUUIDPipe) id: string, @Body() body: { comment?: string }) {
    return ok('Decision saved', await run(this.db, who, async (ctx) => { await this.adjustments.decide(ctx, who, id, 'approve', body?.comment); return this.view(ctx, id); }));
  }

  @Post(':id/reject')
  @RequirePermission('stockAdjustment_approve')
  async reject(@Auth() who: Principal, @Param('id', ParseUUIDPipe) id: string, @Body() body: { reason?: string }) {
    return ok('Stock adjustment rejected', await run(this.db, who, async (ctx) => { await this.adjustments.decide(ctx, who, id, 'reject', body?.reason); return this.view(ctx, id); }));
  }

  @Post(':id/post')
  @RequirePermission('stockAdjustment_post')
  async post(@Auth() who: Principal, @Param('id', ParseUUIDPipe) id: string) {
    return ok('Stock adjustment posted', await run(this.db, who, async (ctx) => {
      const { materialDocument } = await this.adjustments.post(ctx, id, who);
      return { ...(await this.view(ctx, id)), materialDocument };
    }));
  }

  /** A posted one also needs stockAdjustment_post (its stock movements are reversed), checked on the status read in the transaction */
  @Post(':id/cancel')
  @RequirePermission('stockAdjustment_update')
  async cancel(@Auth() who: Principal, @Param('id', ParseUUIDPipe) id: string, @Body() body: { reason?: string }) {
    return ok('Stock adjustment cancelled', await run(this.db, who, async (ctx) => { await this.adjustments.cancel(ctx, id, body?.reason || '', who); return this.view(ctx, id); }));
  }

  /** A cancelled adjustment amended into a new draft */
  @Post(':id/amend')
  @RequirePermission('stockAdjustment_create')
  async amend(@Auth() who: Principal, @Param('id', ParseUUIDPipe) id: string) {
    return ok('Stock adjustment amended', await run(this.db, who, async (ctx) => this.view(ctx, (await this.adjustments.amend(ctx, id, who)).id)));
  }
}
