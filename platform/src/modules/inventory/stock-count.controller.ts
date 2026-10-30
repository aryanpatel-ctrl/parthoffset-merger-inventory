import { Body, Controller, Get, Param, ParseUUIDPipe, Patch, Post } from '@nestjs/common';
import { ok } from '../../common/http';
import { assertCan, Principal } from '../../core/authz/authz';
import { Ctx, DbService } from '../../db/db.service';
import { Auth, RequirePermission } from '../auth/auth.guard';
import { CountEntry, CountInput, StockCountService } from './stock-count.service';

const run = <T>(db: DbService, who: Principal, work: (ctx: Ctx) => Promise<T>) => db.inContext({ tenantId: who.tenantId, userId: who.userId }, work);

/** Stock counts: create (draft), edit, start, count, recount, submit for review, complete, make the adjustment, cancel */
@Controller('admin/stock-counts')
export class StockCountController {
  constructor(
    private readonly db: DbService,
    private readonly counts: StockCountService,
  ) {}

  @Post()
  @RequirePermission('inventoryAudit_create')
  async create(@Auth() who: Principal, @Body() body: CountInput) {
    return ok('Stock count saved as draft', await run(this.db, who, (ctx) => this.counts.create(ctx, body || {}, who)));
  }

  @Get(':id')
  @RequirePermission('inventoryAudit_read')
  async get(@Auth() who: Principal, @Param('id', ParseUUIDPipe) id: string) {
    return ok('Stock count', await run(this.db, who, async (ctx) => {
      const count = await this.counts.get(ctx, id);
      assertCan(who, 'inventoryAudit_read', { companyId: count.companyId, plantId: count.plantId }, 'see this stock count');
      return count;
    }));
  }

  @Patch(':id')
  @RequirePermission('inventoryAudit_update')
  async update(@Auth() who: Principal, @Param('id', ParseUUIDPipe) id: string, @Body() body: CountInput) {
    return ok('Stock count saved', await run(this.db, who, (ctx) => this.counts.update(ctx, id, body || {}, who)));
  }

  @Post(':id/start')
  @RequirePermission('inventoryAudit_update')
  async start(@Auth() who: Principal, @Param('id', ParseUUIDPipe) id: string) {
    return ok('Stock count started', await run(this.db, who, (ctx) => this.counts.start(ctx, id, who)));
  }

  @Post(':id/count')
  @RequirePermission('inventoryAudit_update')
  async count(@Auth() who: Principal, @Param('id', ParseUUIDPipe) id: string, @Body() body: { counts?: CountEntry[] }) {
    return ok('Counts saved', await run(this.db, who, (ctx) => this.counts.count(ctx, id, body?.counts, who)));
  }

  @Post(':id/recount')
  @RequirePermission('inventoryAudit_update')
  async recount(@Auth() who: Principal, @Param('id', ParseUUIDPipe) id: string, @Body() body: { counts?: CountEntry[] }) {
    return ok('Recounts saved', await run(this.db, who, (ctx) => this.counts.count(ctx, id, body?.counts, who, { recount: true })));
  }

  @Post(':id/submit')
  @RequirePermission('inventoryAudit_update')
  async submit(@Auth() who: Principal, @Param('id', ParseUUIDPipe) id: string) {
    return ok('Stock count submitted for review', await run(this.db, who, (ctx) => this.counts.submit(ctx, id, who)));
  }

  @Post(':id/complete')
  @RequirePermission('inventoryAudit_approve')
  async complete(@Auth() who: Principal, @Param('id', ParseUUIDPipe) id: string, @Body() body: { remarks?: string }) {
    return ok('Stock count completed', await run(this.db, who, (ctx) => this.counts.complete(ctx, id, body?.remarks, who)));
  }

  @Post(':id/generate-adjustment')
  @RequirePermission('inventoryAudit_approve')
  async generateAdjustment(@Auth() who: Principal, @Param('id', ParseUUIDPipe) id: string) {
    return ok('Stock adjustment made from the count', await run(this.db, who, (ctx) => this.counts.generateAdjustment(ctx, id, who)));
  }

  @Post(':id/cancel')
  @RequirePermission('inventoryAudit_update')
  async cancel(@Auth() who: Principal, @Param('id', ParseUUIDPipe) id: string, @Body() body: { reason?: string }) {
    return ok('Stock count cancelled', await run(this.db, who, (ctx) => this.counts.cancel(ctx, id, body?.reason || '', who)));
  }
}
