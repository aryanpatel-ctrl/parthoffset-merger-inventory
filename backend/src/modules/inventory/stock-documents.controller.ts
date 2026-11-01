import { Body, Controller, Delete, Get, Param, ParseIntPipe, ParseUUIDPipe, Patch, Post, Query } from '@nestjs/common';
import { ok } from '../../common/http';
import { pagingOf } from '../../common/paging';
import { readFor } from '../../common/read-only';
import { assertCan, Principal } from '../../core/authz/authz';
import { Ctx, DbService } from '../../db/db.service';
import { Auth, RequirePermission } from '../auth/auth.guard';
import { scopeOfAny } from '../../core/authz/data-scope';
import { IssueInput, IssueListQuery, IssueReturnInput, MaterialIssueService } from './material-issue.service';
import { StockTransferService, TransferInput, TransferListQuery } from './stock-transfer.service';

const run = <T>(db: DbService, who: Principal, work: (ctx: Ctx) => Promise<T>) => db.inContext({ tenantId: who.tenantId, userId: who.userId }, work);
type Paged = { page?: string; limit?: string };

/** Stock transfers: a draft made and edited, submitted (posted), cancelled (reversed), a draft deleted */
@Controller('admin/stock-transfers')
export class StockTransferController {
  constructor(private readonly db: DbService, private readonly transfers: StockTransferService) {}

  @Post()
  @RequirePermission('stock_post')
  async create(@Auth() who: Principal, @Body() body: TransferInput) {
    return ok('Stock transfer saved as draft', await run(this.db, who, (ctx) => this.transfers.create(ctx, body || {}, who)));
  }

  /** ?q (number, item), status (draft, submitted, cancelled; a list), purpose */
  @Get()
  @RequirePermission('stock_read')
  async list(@Auth() who: Principal, @Query() query: TransferListQuery & Paged) {
    return ok('Stock transfers', await readFor(this.db, who, (ctx) => this.transfers.list(ctx, query || {}, scopeOfAny(who, ['stock_read']), pagingOf(query || {}))));
  }

  @Get('counts')
  @RequirePermission('stock_read')
  async counts(@Auth() who: Principal) {
    return ok('Stock transfer counts', await readFor(this.db, who, (ctx) => this.transfers.counts(ctx, scopeOfAny(who, ['stock_read']))));
  }

  @Get(':id')
  @RequirePermission('stock_read')
  async get(@Auth() who: Principal, @Param('id', ParseUUIDPipe) id: string) {
    return ok('Stock transfer', await run(this.db, who, async (ctx) => {
      const t = await this.transfers.get(ctx, id);
      assertCan(who, 'stock_read', { companyId: t.companyId, plantId: t.plantId }, 'see this stock transfer');
      return t;
    }));
  }

  @Patch(':id')
  @RequirePermission('stock_post')
  async update(@Auth() who: Principal, @Param('id', ParseUUIDPipe) id: string, @Body() body: TransferInput) {
    return ok('Stock transfer saved', await run(this.db, who, (ctx) => this.transfers.update(ctx, id, body || {}, who)));
  }

  @Post(':id/submit')
  @RequirePermission('stock_post')
  async submit(@Auth() who: Principal, @Param('id', ParseUUIDPipe) id: string) {
    return ok('Stock transfer posted', await run(this.db, who, (ctx) => this.transfers.submit(ctx, id, who)));
  }

  @Post(':id/cancel')
  @RequirePermission('stock_post')
  async cancel(@Auth() who: Principal, @Param('id', ParseUUIDPipe) id: string, @Body() body: { reason?: string }) {
    return ok('Stock transfer cancelled', await run(this.db, who, (ctx) => this.transfers.cancel(ctx, id, body?.reason || '', who)));
  }

  @Delete(':id')
  @RequirePermission('stock_post')
  async remove(@Auth() who: Principal, @Param('id', ParseUUIDPipe) id: string, @Query('reason') reason?: string) {
    return ok('Stock transfer deleted', await run(this.db, who, (ctx) => this.transfers.remove(ctx, id, reason, who)));
  }
}

/** Material issue slips: a draft made and edited, issued, stock back (returns), cancelled, a draft deleted, amended */
@Controller('admin/material-issues')
export class MaterialIssueController {
  constructor(private readonly db: DbService, private readonly issues: MaterialIssueService) {}

  @Post()
  @RequirePermission('stock_post')
  async create(@Auth() who: Principal, @Body() body: IssueInput) {
    return ok('Material issue saved as draft', await run(this.db, who, (ctx) => this.issues.create(ctx, body || {}, who)));
  }

  /** ?q (number, item, MR), status (draft, issued, partially_returned, returned, cancelled; a list), mrId */
  @Get()
  @RequirePermission('stock_read')
  async list(@Auth() who: Principal, @Query() query: IssueListQuery & Paged) {
    return ok('Material issues', await readFor(this.db, who, (ctx) => this.issues.list(ctx, query || {}, scopeOfAny(who, ['stock_read']), pagingOf(query || {}))));
  }

  @Get('counts')
  @RequirePermission('stock_read')
  async counts(@Auth() who: Principal) {
    return ok('Material issue counts', await readFor(this.db, who, (ctx) => this.issues.counts(ctx, scopeOfAny(who, ['stock_read']))));
  }

  @Get(':id')
  @RequirePermission('stock_read')
  async get(@Auth() who: Principal, @Param('id', ParseUUIDPipe) id: string) {
    return ok('Material issue', await run(this.db, who, async (ctx) => {
      const mi = await this.issues.get(ctx, id);
      assertCan(who, 'stock_read', { companyId: mi.companyId, plantId: mi.plantId }, 'see this material issue');
      return mi;
    }));
  }

  @Patch(':id')
  @RequirePermission('stock_post')
  async update(@Auth() who: Principal, @Param('id', ParseUUIDPipe) id: string, @Body() body: IssueInput) {
    return ok('Material issue saved', await run(this.db, who, (ctx) => this.issues.update(ctx, id, body || {}, who)));
  }

  @Post(':id/issue')
  @RequirePermission('stock_post')
  async issue(@Auth() who: Principal, @Param('id', ParseUUIDPipe) id: string) {
    return ok('Material issued', await run(this.db, who, (ctx) => this.issues.issue(ctx, id, who)));
  }

  @Post(':id/returns')
  @RequirePermission('stock_post')
  async recordReturn(@Auth() who: Principal, @Param('id', ParseUUIDPipe) id: string, @Body() body: IssueReturnInput) {
    return ok('Return recorded', await run(this.db, who, (ctx) => this.issues.recordReturn(ctx, id, body || {}, who)));
  }

  @Post(':id/returns/:returnNo/cancel')
  @RequirePermission('stock_post')
  async cancelReturn(@Auth() who: Principal, @Param('id', ParseUUIDPipe) id: string, @Param('returnNo', ParseIntPipe) returnNo: number, @Body() body: { reason?: string }) {
    return ok('Return cancelled', await run(this.db, who, (ctx) => this.issues.cancelReturn(ctx, id, returnNo, body?.reason || '', who)));
  }

  @Post(':id/cancel')
  @RequirePermission('stock_post')
  async cancel(@Auth() who: Principal, @Param('id', ParseUUIDPipe) id: string, @Body() body: { reason?: string }) {
    return ok('Material issue cancelled', await run(this.db, who, (ctx) => this.issues.cancel(ctx, id, body?.reason || '', who)));
  }

  @Post(':id/amend')
  @RequirePermission('stock_post')
  async amend(@Auth() who: Principal, @Param('id', ParseUUIDPipe) id: string) {
    return ok('Material issue amended', await run(this.db, who, (ctx) => this.issues.amend(ctx, id, who)));
  }

  @Delete(':id')
  @RequirePermission('stock_post')
  async remove(@Auth() who: Principal, @Param('id', ParseUUIDPipe) id: string, @Query('reason') reason?: string) {
    return ok('Material issue deleted', await run(this.db, who, (ctx) => this.issues.remove(ctx, id, reason, who)));
  }
}
