import { Body, Get, HttpCode, Param, Post, Query } from '@nestjs/common';
import { eq } from 'drizzle-orm';
import { Principal, assertCan } from '../../../core/authz/authz';
import { Ctx, DbService } from '../../../db/db.service';
import { materialRequisitions, mrLines } from '../../../db/schema';
import { Auth, RequirePermission } from '../../../modules/auth/auth.guard';
import { MrService } from '../../../modules/stock/mr.service';
import { HOLD_TABS, HoldTab, ReservationService } from '../../../modules/stock/reservation.service';
import { platformId } from '../../compat-ids';
import { CompatController, CompatError, oldOk } from '../../compat-http';
import { mongoIds } from '../../compat-shapes';
import { oldPaging, plantFor, plantsFor, readAs, runAs, textOf } from '../../orders/orders-shared';
import { listAsk } from '../../orders/production/list-ask';
import { withSpecs } from '../../../modules/inventory-desk/item-views';

const READ = 'stock_read';
/** The MR approver changes a hold, as Move hold */
const CHANGE = 'materialRequisition_approve';
type Body = Record<string, unknown> | undefined;

/**
 * Stock Reservations (the architecture flow's stock_reservations; 0369): the stock held for jobs, line by line, read
 * from the holds (ReservationService), and what the MR approver does to one:
 *   GET  /stock-reservations                         the list (holdTab tabs: reserved / ending / expired / released / done)
 *   POST /stock-reservations/:lineId/extend  { until, reason }   keeps it until that day
 *   POST /stock-reservations/:lineId/release { reason }          gives the stock up (it keeps only its own goods)
 *   POST /stock-reservations/:lineId/reserve                     holds again, behind the lines holding now
 */
@CompatController('stock-reservations')
export class CompatStockReservationsController {
  constructor(private readonly db: DbService, private readonly holds: ReservationService, private readonly mrs: MrService) {}

  @Get()
  @RequirePermission(READ)
  async list(@Auth() who: Principal, @Query() query: Record<string, unknown>) {
    const out = await readAs(this.db, who, async (ctx) => {
      const plantIds = query.plantId ? [await plantFor(ctx, who, READ, query.plantId)] : (await plantsFor(ctx, who, READ)).map((p) => p.id);
      const ask = listAsk(query, 'holdTab');
      const tab = [...ask.statuses, textOf(query.tab)].find((t): t is HoldTab => (HOLD_TABS as readonly string[]).includes(t)) ?? null;
      const { page, limit, offset } = oldPaging(query, 25);
      const list = await this.holds.holdsList(ctx, { plantIds, tab, q: ask.q, limit, offset });
      return { data: (await withSpecs(ctx, list.rows, (r) => r.itemId)).map((r) => ({ ...r, id: r.lineId })), total: list.total, page, limit, totalPages: Math.max(1, Math.ceil(list.total / limit)), counts: list.counts };
    });
    return oldOk('Stock Reservations', mongoIds(out));
  }

  /** The line's MR, the right to change its hold checked at its plant */
  private async lineOf(ctx: Ctx, who: Principal, id: string) {
    const lineId = await platformId(ctx.tx, mrLines, id, 'That reservation is not found. Reload the list.');
    const [row] = await ctx.tx.select({ mrId: mrLines.mrId, companyId: materialRequisitions.companyId, plantId: materialRequisitions.plantId }).from(mrLines)
      .innerJoin(materialRequisitions, eq(materialRequisitions.id, mrLines.mrId)).where(eq(mrLines.id, lineId));
    // A real id of something else (another table's, another company's line): not found, never a fault
    if (!row) throw new CompatError(404, 'That reservation is not found. Reload the list.');
    assertCan(who, CHANGE, { companyId: row.companyId, plantId: row.plantId }, 'change a reservation here');
    return { lineId, mrId: row.mrId };
  }

  @Post(':lineId/extend')
  @RequirePermission(CHANGE)
  @HttpCode(200)
  async extend(@Auth() who: Principal, @Param('lineId') id: string, @Body() body: Body) {
    await runAs(this.db, who, async (ctx) => {
      const { lineId, mrId } = await this.lineOf(ctx, who, id);
      return this.mrs.extendHold(ctx, mrId, [lineId], body?.until, body?.reason);
    });
    return oldOk(`Reserved until ${textOf(body?.until)}`, {});
  }

  @Post(':lineId/release')
  @RequirePermission(CHANGE)
  @HttpCode(200)
  async release(@Auth() who: Principal, @Param('lineId') id: string, @Body() body: Body) {
    await runAs(this.db, who, async (ctx) => {
      const { lineId, mrId } = await this.lineOf(ctx, who, id);
      return this.mrs.unreserveLines(ctx, mrId, [lineId], textOf(body?.reason));
    });
    return oldOk('Reservation released: the stock is free for other jobs', {});
  }

  @Post(':lineId/reserve')
  @RequirePermission(CHANGE)
  @HttpCode(200)
  async reserve(@Auth() who: Principal, @Param('lineId') id: string) {
    await runAs(this.db, who, async (ctx) => {
      const { lineId, mrId } = await this.lineOf(ctx, who, id);
      return this.mrs.reserveLines(ctx, mrId, [lineId]);
    });
    return oldOk('Reserved again, behind the jobs holding now', {});
  }
}
