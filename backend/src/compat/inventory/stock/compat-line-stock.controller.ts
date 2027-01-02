import { IncomingSupplyService } from '../../../modules/purchasing/incoming-supply.service';
import { Body, Get, HttpCode, Param, Post, Put } from '@nestjs/common';
import { Principal, scopesFor } from '../../../core/authz/authz';
import { DbService } from '../../../db/db.service';
import { eq } from 'drizzle-orm';
import { documents, items, materialRequisitions, mrLines, poLines, storageLocations } from '../../../db/schema';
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
  constructor(private readonly db: DbService, private readonly lineStock: LineStockService, private readonly mrs: MrService, private readonly incoming: IncomingSupplyService) {}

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
  async choose(@Auth() who: Principal, @Param('id') id: string, @Param('lineId') lineId: string, @Body() body: { alternatives?: { itemId?: string; quantity?: unknown }[]; altReasonId?: string | null; altNote?: string | null; approvedQty?: unknown; buy?: unknown; reasonId?: string | null; note?: string | null; fromStock?: unknown; lots?: { storageLocationId?: string; batch?: string | null; quantity?: unknown }[]; reason?: string }) {
    return oldOk('Saved: approve the item to hold that stock; what is bought goes to the RFQ', await run(this.db, who, async (ctx) => {
      const mrId = await platformId(ctx.tx, materialRequisitions, id, 'MR not found');
      const line = await platformId(ctx.tx, mrLines, lineId, 'That line is not on this MR');
      const lots = [];
      // One at a time: the transaction's queries are not run side by side
      for (const l of Array.isArray(body?.lots) ? body.lots : []) lots.push({ storageLocationId: await platformId(ctx.tx, storageLocations, l?.storageLocationId, 'Store not found'), batch: l?.batch ?? '', quantity: l?.quantity });
      // The other papers taken: their old ids made the platform's
      const alternatives = Array.isArray(body?.alternatives) ? [] as { itemId: string; quantity: unknown }[] : null;
      for (const a of Array.isArray(body?.alternatives) ? body.alternatives : []) alternatives?.push({ itemId: await platformId(ctx.tx, items, a?.itemId, 'Paper not found'), quantity: a?.quantity });
      const chosen = await this.mrs.setStockChoice(ctx, who, mrId, line, { alternatives, altReasonId: body?.altReasonId ?? null, altNote: body?.altNote ?? null, approvedQty: body?.approvedQty, fromStock: body?.fromStock, buy: body?.buy, lots, reasonId: body?.reasonId ?? null, note: body?.note ?? null, reason: body?.reason });
      return mongoIds({ ...(await this.lineStock.of(ctx, scopesFor(who, RIGHT), mrId, line)), saved: { approvedQty: chosen.approvedQty, ownQty: chosen.ownQty, fromStock: chosen.fromStock, buy: chosen.buy, reason: chosen.reason, alternatives: chosen.alternatives } });
    }));
  }

  /** Another paper used instead, signed { note: how it was agreed } (owner 2027-01-01) */
  @Post(':id/lines/:lineId/sign-substitute')
  @HttpCode(200)
  @RequirePermission('materialRequisition_substitute')
  async sign(@Auth() who: Principal, @Param('id') id: string, @Param('lineId') lineId: string, @Body() body: { note?: unknown }) {
    await run(this.db, who, async (ctx) => this.mrs.signSubstitute(ctx, who, await platformId(ctx.tx, materialRequisitions, id, 'MR not found'), await platformId(ctx.tx, mrLines, lineId, 'That line is not on this MR'), body?.note));
    return oldOk('Signed: it may be issued', null);
  }

  /**
   * Take incoming material for the line (owner 2026-11-23, Stock ▸ "Coming in"): { poLineId, holderLineId (none: free),
   * quantity, reasonId, note }. Answers the popup again
   */
  @Post(':id/lines/:lineId/take-incoming')
  @RequirePermission('materialRequisition_approve')
  async takeIncoming(@Auth() who: Principal, @Param('id') id: string, @Param('lineId') lineId: string, @Body() body: { poLineId?: string; holderLineId?: string | null; quantity?: unknown; reasonId?: string | null; note?: string | null }) {
    const done = await run(this.db, who, async (ctx) => {
      const mrId = await platformId(ctx.tx, materialRequisitions, id, 'MR not found');
      const line = await platformId(ctx.tx, mrLines, lineId, 'That line is not on this MR');
      const poLineId = await platformId(ctx.tx, poLines, body?.poLineId, 'That PO line is not found');
      const holderLineId = body?.holderLineId ? await platformId(ctx.tx, mrLines, body.holderLineId, 'That MR line is not found') : null;
      await this.incoming.take(ctx, who, mrId, line, { poLineId, holderLineId, quantity: body?.quantity, reasonId: body?.reasonId, note: body?.note });
      // Said by case: taken from another job's promise (that job buys it again), or from incoming no job was promised
      const [from] = holderLineId ? (await ctx.tx.select({ number: documents.number }).from(mrLines).innerJoin(documents, eq(documents.id, mrLines.mrId)).where(eq(mrLines.id, holderLineId)).limit(1)) : [];
      const message = holderLineId ? `Taken for this job from ${from?.number ?? 'the other job'}: that job buys it again` : 'Taken for this job from incoming no other job was promised';
      return { message, data: mongoIds(await this.lineStock.of(ctx, scopesFor(who, RIGHT), mrId, line)) };
    });
    return oldOk(done.message, done.data);
  }
}
