import { Body, Get, HttpCode, Param, Post, Query } from '@nestjs/common';
import { eq } from 'drizzle-orm';
import { assertCan, can, Principal } from '../../../core/authz/authz';
import { DocumentService } from '../../../core/documents/documents.service';
import { DbService } from '../../../db/db.service';
import { documents, items, storageLocations } from '../../../db/schema';
import { Auth, RequirePermission } from '../../../modules/auth/auth.guard';
import { FGM, FgStockService } from '../../../modules/manufacturing/fg-stock.service';
import { activeReasonsOf } from '../../../modules/masters/reason-views';
import { platformId } from '../../compat-ids';
import { CompatController, oldOk } from '../../compat-http';
import { mongoIds } from '../../compat-shapes';
import { ownedDoc, plantsFor, readAs, runAs, textOf } from '../orders-shared';

/** Read by the store's readers (stock_read) or production's (jobcardgenerate_read); written off or moved with its own right (owner 2026-11-22) */
const ADJUST = 'fgStock_adjust';
type Body = Record<string, unknown> | undefined;

/**
 * Finished Goods Stock (owner 2026-11-22, the ERPNext / SAP check): an order's finished goods lot by lot, the moves made
 * (written off, moved to another order) and the reasons a write-off takes; a move made and cancelled
 */
@CompatController('fg-stock')
export class CompatFgStockController {
  constructor(private readonly db: DbService, private readonly docs: DocumentService, private readonly fg: FgStockService) {}

  /** The plants where any of the read rights is held */
  private async plantsOf(ctx: Parameters<FgStockService['lots']>[0], who: Principal) {
    const seen = new Set<string>();
    for (const p of await plantsFor(ctx, who, 'stock_read')) seen.add(p.id);
    for (const p of await plantsFor(ctx, who, 'jobcardgenerate_read')) seen.add(p.id);
    return [...seen];
  }

  /** ?q= (a product, batch, order or customer), ?stockType=: the lots, the moves, the write-off reasons */
  @Get()
  @RequirePermission(['stock_read', 'jobcardgenerate_read'])
  async list(@Auth() who: Principal, @Query() query: Record<string, unknown>) {
    const out = await readAs(this.db, who, async (ctx) => {
      const plantIds = await this.plantsOf(ctx, who);
      return {
        lots: await this.fg.lots(ctx, plantIds, { q: textOf(query.q) || null, stockType: textOf(query.stockType) || null }),
        moves: await this.fg.moves(ctx, plantIds),
        reasons: (await activeReasonsOf(ctx, 'fg_write_off')).map((r) => ({ code: r.code, label: r.label, needsNote: r.needsNote })),
      };
    });
    return oldOk('Finished goods stock', mongoIds(out));
  }

  /** The open orders of the same product a lot's pieces may move to: ?itemId, orderId, storageLocationId */
  @Get('orders')
  @RequirePermission(['stock_read', 'jobcardgenerate_read'])
  async orders(@Auth() who: Principal, @Query() query: Record<string, unknown>) {
    const out = await readAs(this.db, who, async (ctx) => {
      const itemId = await platformId(ctx.tx, items, query.itemId, 'Item not found');
      const orderId = await platformId(ctx.tx, documents, query.orderId, 'Order not found');
      const locationId = await platformId(ctx.tx, storageLocations, query.storageLocationId, 'Bin not found');
      const [loc] = await ctx.tx.select({ plantId: storageLocations.plantId }).from(storageLocations).where(eq(storageLocations.id, locationId)).limit(1);
      return this.fg.ordersFor(ctx, { itemId, orderId, plantId: loc.plantId });
    });
    return oldOk('Orders', mongoIds(out));
  }

  /** A move: { kind: write_off | to_order | release, lot: { itemId, storageLocationId, batch, stockType, orderId }, quantity, toOrderId?, reasonCode?, note?, moveDate? } */
  @Post('moves')
  @HttpCode(201)
  @RequirePermission(ADJUST)
  async move(@Auth() who: Principal, @Body() body: Body) {
    const done = await runAs(this.db, who, async (ctx) => {
      const lot = (body?.lot ?? {}) as Record<string, unknown>;
      const locationId = await platformId(ctx.tx, storageLocations, lot.storageLocationId, 'Bin not found');
      const [loc] = await ctx.tx.select({ plantId: storageLocations.plantId }).from(storageLocations).where(eq(storageLocations.id, locationId)).limit(1);
      const doc = await this.docs.get(ctx, await platformId(ctx.tx, documents, lot.orderId, 'Order not found'));
      // The right where the lot is (its plant)
      assertCan(who, ADJUST, { companyId: doc.companyId, plantId: loc.plantId }, 'write off or move finished goods at this plant');
      return this.fg.move(ctx, {
        kind: textOf(body?.kind),
        lot: { itemId: await platformId(ctx.tx, items, lot.itemId, 'Item not found'), storageLocationId: locationId, batch: textOf(lot.batch), stockType: textOf(lot.stockType), orderId: doc.id },
        quantity: Number(body?.quantity), toOrderId: body?.toOrderId ? await platformId(ctx.tx, documents, body.toOrderId, 'Order not found') : null,
        reasonCode: textOf(body?.reasonCode) || null, note: textOf(body?.note) || null, moveDate: textOf(body?.moveDate) || null,
      });
    });
    const words = done.kind === 'write_off' ? 'written off' : done.kind === 'release' ? 'released to usable' : `moved to ${done.toOrder?.number}`;
    return oldOk(`${done.number}: ${done.quantity} ${words}`, mongoIds(done));
  }

  @Get('moves/:id')
  @RequirePermission(['stock_read', 'jobcardgenerate_read'])
  async get(@Auth() who: Principal, @Param('id') id: string) {
    return oldOk('Finished goods move', mongoIds(await readAs(this.db, who, async (ctx) => {
      const uuid = can(who, 'stock_read')
        ? await ownedDoc(this.docs, ctx, who, id, FGM, 'stock_read', 'Finished goods move not found')
        : await ownedDoc(this.docs, ctx, who, id, FGM, 'jobcardgenerate_read', 'Finished goods move not found');
      return this.fg.get(ctx, uuid);
    })));
  }

  @Post('moves/:id/cancel')
  @HttpCode(200)
  @RequirePermission(ADJUST)
  async cancel(@Auth() who: Principal, @Param('id') id: string, @Body() body: Body) {
    const done = await runAs(this.db, who, async (ctx) => this.fg.cancel(ctx, await ownedDoc(this.docs, ctx, who, id, FGM, ADJUST, 'Finished goods move not found'), textOf(body?.reason)));
    return oldOk(`${done.number} is cancelled`, mongoIds(done));
  }
}
