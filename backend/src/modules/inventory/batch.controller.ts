import { Body, Controller, Get, Param, ParseUUIDPipe, Post, Query } from '@nestjs/common';
import { ok } from '../../common/http';
import { assertCan, Principal, scopesFor } from '../../core/authz/authz';
import { Ctx, DbService } from '../../db/db.service';
import { Auth, RequirePermission } from '../auth/auth.guard';
import { BatchQualityService, BatchRef } from './batch-quality.service';
import { ExtensionInput, RetestInput } from './domain/batch-rules';

const run = <T>(db: DbService, who: Principal, work: (ctx: Ctx) => Promise<T>) => db.inContext({ tenantId: who.tenantId, userId: who.userId }, work);

/** Batches: their expiry dates and stock (by the caller's plants), a batch's history, retests and expiry extensions by QC */
@Controller('admin/stock/batches')
export class StockBatchController {
  constructor(
    private readonly db: DbService,
    private readonly quality: BatchQualityService,
  ) {}

  @Get()
  @RequirePermission('stock_read')
  async list(@Auth() who: Principal, @Query() q: { itemId?: string; plantId?: string; batch?: string; expired?: string }) {
    const expired = q.expired === undefined ? undefined : q.expired === 'true';
    return ok('Batches', await run(this.db, who, (ctx) => this.quality.list(ctx, { itemId: q.itemId, plantId: q.plantId, batch: q.batch, expired, scopes: scopesFor(who, 'stock_read') })));
  }

  @Get(':id')
  @RequirePermission('stock_read')
  async get(@Auth() who: Principal, @Param('id', ParseUUIDPipe) id: string) {
    return ok('Batch', await run(this.db, who, async (ctx) => {
      const batch = await this.quality.get(ctx, id);
      const scope = scopesFor(who, 'stock_read');
      if (scope !== 'all' && !scope.companyIds.includes(batch.companyId) && !batch.lots.some((l) => scope.plantIds.includes(l.plantId))) assertCan(who, 'stock_read', { companyId: batch.companyId }, 'see this batch');
      return batch;
    }));
  }

  @Post('retest')
  @RequirePermission('grn_qc')
  async retest(@Auth() who: Principal, @Body() body: BatchRef & RetestInput) {
    return ok('Retest recorded', await run(this.db, who, (ctx) => this.quality.retest(ctx, who, body || {})));
  }

  @Post('extend-expiry')
  @RequirePermission('grn_qc')
  async extendExpiry(@Auth() who: Principal, @Body() body: BatchRef & ExtensionInput) {
    return ok('Expiry extended', await run(this.db, who, (ctx) => this.quality.extendExpiry(ctx, who, body || {})));
  }
}
