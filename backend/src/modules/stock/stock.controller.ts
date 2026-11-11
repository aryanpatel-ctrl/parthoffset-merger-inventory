import { Body, Controller, Get, Param, ParseUUIDPipe, Post, Query } from '@nestjs/common';
import { ok } from '../../common/http';
import { Principal, scopesFor } from '../../core/authz/authz';
import { DomainError } from '../../core/domain-error';
import { Ctx, DbService } from '../../db/db.service';
import { Auth, RequirePermission } from '../auth/auth.guard';
import { PostingInput, StockLedgerService } from './stock-ledger.service';
import { PERIOD_CLOSE, PERIOD_REOPEN, StockPeriodService } from './stock-period.service';

/** Stock: post and reverse movements, see what is in stock and an item's ledger (each by the caller's plants) */
@Controller('admin/stock')
export class StockController {
  constructor(
    private readonly db: DbService,
    private readonly ledger: StockLedgerService,
    private readonly periods: StockPeriodService,
  ) {}

  private run<T>(who: Principal, work: (ctx: Ctx) => Promise<T>) {
    return this.db.inContext({ tenantId: who.tenantId, userId: who.userId }, work);
  }

  @Post('postings')
  @RequirePermission('stock_post')
  async post(@Auth() who: Principal, @Body() body: PostingInput) {
    return ok('Stock posted', await this.run(who, (ctx) => this.ledger.post(ctx, body || { lines: [] }, { actor: who, direct: true })));
  }

  @Post('material-documents/:id/reverse')
  @RequirePermission('stock_post')
  async reverse(@Auth() who: Principal, @Param('id', ParseUUIDPipe) id: string, @Body() body: { reason?: string }) {
    return ok('Stock posting reversed', await this.run(who, (ctx) => this.ledger.reverse(ctx, id, body?.reason || '', { actor: who })));
  }

  @Get('material-documents/:id')
  @RequirePermission('stock_read')
  async get(@Auth() who: Principal, @Param('id', ParseUUIDPipe) id: string) {
    const doc = await this.run(who, (ctx) => this.ledger.get(ctx, id));
    const scope = scopesFor(who, 'stock_read');
    if (scope !== 'all' && !doc.movements.some((m) => scope.plantIds.includes(m.plantId) || scope.companyIds.includes(doc.companyId))) throw new DomainError('Material document not found', 404);
    return ok('Material document', doc);
  }

  @Get('balances')
  @RequirePermission('stock_read')
  async balances(@Auth() who: Principal, @Query() q: { itemId?: string; plantId?: string; storageLocationId?: string; stockType?: string }) {
    return ok('Stock', await this.run(who, (ctx) => this.ledger.balances(ctx, { itemId: q.itemId, plantId: q.plantId, storageLocationId: q.storageLocationId, stockType: q.stockType, scopes: scopesFor(who, 'stock_read') })));
  }

  @Get('ledger')
  @RequirePermission('stock_read')
  async itemLedger(@Auth() who: Principal, @Query() q: { itemId?: string; storageLocationId?: string }) {
    if (!q.itemId) throw new DomainError('Which item? (itemId)', 422);
    const scope = scopesFor(who, 'stock_read');
    const rows = await this.run(who, (ctx) => this.ledger.ledger(ctx, { itemId: q.itemId as string, storageLocationId: q.storageLocationId }));
    return ok('Stock ledger', scope === 'all' ? rows : rows.filter((r) => scope.plantIds.includes(r.plantId) || scope.companyIds.includes(r.companyId)));
  }

  /** Where a company's stock periods stand: closed through which month, the open window, the first day open */
  @Get('periods')
  @RequirePermission('stock_read')
  async periodStatus(@Auth() who: Principal, @Query('companyId', ParseUUIDPipe) companyId: string) {
    return ok('Stock periods', await this.run(who, (ctx) => this.periods.status(ctx, companyId)));
  }

  @Post('periods/close')
  @RequirePermission(PERIOD_CLOSE)
  async closePeriod(@Auth() who: Principal, @Body() body: { companyId?: string; month?: string }) {
    return ok('Stock period closed', await this.run(who, (ctx) => this.periods.close(ctx, who, body ?? {})));
  }

  @Post('periods/reopen')
  @RequirePermission(PERIOD_REOPEN)
  async reopenPeriod(@Auth() who: Principal, @Body() body: { companyId?: string; month?: string; reason?: string }) {
    return ok('Stock period reopened', await this.run(who, (ctx) => this.periods.reopen(ctx, who, body ?? {})));
  }
}
