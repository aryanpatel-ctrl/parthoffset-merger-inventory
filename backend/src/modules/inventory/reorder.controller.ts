import { Body, Controller, Delete, Get, Param, ParseUUIDPipe, Patch, Post, Query } from '@nestjs/common';
import { ok } from '../../common/http';
import { Principal } from '../../core/authz/authz';
import { DomainError } from '../../core/domain-error';
import { Ctx, DbService } from '../../db/db.service';
import { Auth, RequirePermission } from '../auth/auth.guard';
import { companiesWith, ReorderMrInput, ReorderRuleInput, ReorderService, STOCK_READ, STOCK_UPDATE } from './reorder.service';

/**
 * Who may see one item's projected stock: the stock readers and whoever raises, reads or reviews MRs (the MR form's
 * hint), as the current app's GET /inventory/reorder/projected (inventoryStock_read is our stock_read). Any one of
 * them on the route; for the company asked about in the controller
 */
export const PROJECTED_READERS = [STOCK_READ, 'materialRequisition_read', 'materialRequisition_create', 'materialRequisition_approve'];

/**
 * Reorder levels and low stock: the levels (one per item and company), the items at or below theirs with what to buy,
 * the count for the dashboard badge, one item's projected stock, and the draft MR made from the items ticked
 */
@Controller('admin/stock/reorder')
export class ReorderController {
  constructor(
    private readonly db: DbService,
    private readonly reorder: ReorderService,
  ) {}

  private run<T>(who: Principal, work: (ctx: Ctx) => Promise<T>) {
    return this.db.inContext({ tenantId: who.tenantId, userId: who.userId }, work);
  }

  @Get('rules')
  @RequirePermission(STOCK_READ)
  async rules(@Auth() who: Principal, @Query() q: { companyId?: string; search?: string }) {
    return ok('Reorder levels', await this.run(who, (ctx) => this.reorder.listRules(ctx, companiesWith(who, [STOCK_READ]), q)));
  }

  @Post('rules')
  @RequirePermission(STOCK_UPDATE)
  async create(@Auth() who: Principal, @Body() body: ReorderRuleInput) {
    const rule = await this.run(who, (ctx) => this.reorder.createRule(ctx, who, body || {}));
    return ok(`Reorder level set for ${rule.itemName}`, rule);
  }

  @Patch('rules/:id')
  @RequirePermission(STOCK_UPDATE)
  async update(@Auth() who: Principal, @Param('id', ParseUUIDPipe) id: string, @Body() body: ReorderRuleInput) {
    const rule = await this.run(who, (ctx) => this.reorder.updateRule(ctx, who, id, body || {}));
    return ok(`Reorder level of ${rule.itemName} saved`, rule);
  }

  @Delete('rules/:id')
  @RequirePermission(STOCK_UPDATE)
  async remove(@Auth() who: Principal, @Param('id', ParseUUIDPipe) id: string) {
    const rule = await this.run(who, (ctx) => this.reorder.removeRule(ctx, who, id));
    return ok(`Reorder level of ${rule.itemName} removed`, rule);
  }

  @Get('low')
  @RequirePermission(STOCK_READ)
  async low(@Auth() who: Principal, @Query() q: { companyId?: string; search?: string }) {
    return ok('Items at or below their reorder level', await this.run(who, (ctx) => this.reorder.low(ctx, companiesWith(who, [STOCK_READ]), q)));
  }

  @Get('low/count')
  @RequirePermission(STOCK_READ)
  async count(@Auth() who: Principal, @Query() q: { companyId?: string }) {
    return ok('Low stock count', await this.run(who, (ctx) => this.reorder.count(ctx, companiesWith(who, [STOCK_READ]), q)));
  }

  @Get('projected')
  @RequirePermission(PROJECTED_READERS)
  async projected(@Auth() who: Principal, @Query() q: { itemId?: string; companyId?: string; excludeMrId?: string }) {
    const scope = companiesWith(who, PROJECTED_READERS);
    if (scope !== 'all' && !scope.includes(String(q.companyId))) throw new DomainError(`You do not have the right to see projected stock for this company (${PROJECTED_READERS.join(' / ')})`, 403);
    return ok('Projected stock', await this.run(who, (ctx) => this.reorder.projectedForItem(ctx, q)));
  }

  @Post('create-mr')
  @RequirePermission('materialRequisition_create')
  async createMr(@Auth() who: Principal, @Body() body: ReorderMrInput) {
    const mr = await this.run(who, (ctx) => this.reorder.createMr(ctx, who, body || {}));
    return ok(`${mr.number} made as a draft`, mr);
  }
}
