import { Body, Get, Param, Put } from '@nestjs/common';
import { Principal, scopesFor } from '../../../core/authz/authz';
import { DbService } from '../../../db/db.service';
import { materialRequisitions, mrLines, storageLocations } from '../../../db/schema';
import { Auth, RequirePermission } from '../../../modules/auth/auth.guard';
import { CompatController, oldOk } from '../../compat-http';
import { platformId } from '../../compat-ids';
import { mongoIds } from '../../compat-shapes';
import { read } from '../shared';
import { LineStockService } from './line-stock.service';
import { MrService } from '../../../modules/stock/mr.service';
import { run } from '../shared';

const RIGHT = 'materialRequisition_read';

/**
 * The Stock ▸ popup of an MR line (owner 2026-11-19, the Review page): where its item stands at the MR's plant, what is
 * coming, what other jobs need, its usage. Read only, with the MR's own right
 */
@CompatController('inventory/material-requisition')
export class CompatLineStockController {
  constructor(private readonly db: DbService, private readonly lineStock: LineStockService, private readonly mrs: MrService) {}

  @Get(':id/lines/:lineId/stock')
  @RequirePermission(RIGHT)
  async stock(@Auth() who: Principal, @Param('id') id: string, @Param('lineId') lineId: string) {
    return oldOk('Stock for the line', await read(this.db, who, async (ctx) => mongoIds(await this.lineStock.of(ctx, scopesFor(who, RIGHT),
      await platformId(ctx.tx, materialRequisitions, id, 'MR not found'), await platformId(ctx.tx, mrLines, lineId, 'That line is not on this MR')))));
  }

  /**
   * The reviewer's choice for the line (owner 2026-11-19): how much comes from stock (`fromStock`), the rest bought;
   * nothing is held until the line is approved. Answers the popup again
   */
  @Put(':id/lines/:lineId/stock-choice')
  @RequirePermission('materialRequisition_approve')
  async choose(@Auth() who: Principal, @Param('id') id: string, @Param('lineId') lineId: string, @Body() body: { fromStock?: unknown; lots?: { storageLocationId?: string; batch?: string | null; quantity?: unknown }[]; reason?: string }) {
    return oldOk('Your choice is saved: approving the item holds that much stock', await run(this.db, who, async (ctx) => {
      const mrId = await platformId(ctx.tx, materialRequisitions, id, 'MR not found');
      const line = await platformId(ctx.tx, mrLines, lineId, 'That line is not on this MR');
      const lots = [];
      // One at a time: the transaction's queries are not run side by side
      for (const l of Array.isArray(body?.lots) ? body.lots : []) lots.push({ storageLocationId: await platformId(ctx.tx, storageLocations, l?.storageLocationId, 'Store not found'), batch: l?.batch ?? '', quantity: l?.quantity });
      await this.mrs.setStockChoice(ctx, who, mrId, line, { fromStock: body?.fromStock, lots, reason: body?.reason });
      return mongoIds(await this.lineStock.of(ctx, scopesFor(who, RIGHT), mrId, line));
    }));
  }
}
