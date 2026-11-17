import { Injectable } from '@nestjs/common';
import { eq } from 'drizzle-orm';
import { Ctx } from '../../db/db.service';
import { jobCards } from '../../db/schema';
import { ProcurementHooks } from '../stock/procurement-hooks';
import { ReservationService, USABLE_KINDS } from '../stock/reservation.service';
import { availabilityOf, pictureOf } from './domain/job-availability';
import { JobDemandService } from './job-demand.service';

const round3 = (n: number) => Math.round(n * 1000) / 1000;

/**
 * The Material Availability Report (final flow stage 11): for each material of a job's demand, what it still needs against
 * what is really free at its plant, where that stock is, what isn't usable and why, and the open POs beside it. Read live.
 */
@Injectable()
export class JobAvailabilityService {
  constructor(private readonly demand: JobDemandService, private readonly reservations: ReservationService, private readonly procurement: ProcurementHooks) {}

  async ofCard(ctx: Ctx, cardId: string) {
    const d = await this.demand.ofCard(ctx, cardId);
    if (!d) return null;
    const [card] = await ctx.tx.select({ companyId: jobCards.companyId, plantId: jobCards.plantId }).from(jobCards).where(eq(jobCards.id, cardId)).limit(1);
    const itemIds = [...new Set(d.lines.map((l) => l.itemId))];
    const lots = await this.reservations.lotsOf(ctx, card.companyId, itemIds);
    const orders = await this.procurement.onOrderOfItems(ctx, card.companyId, itemIds);
    const lines = [];
    // Every item's holds in one read (gap 8: not one per item)
    const all = await this.reservations.allocations(ctx, itemIds, [card.plantId]);
    for (const itemId of itemIds) {
      const mine = d.lines.filter((l) => l.itemId === itemId);
      const held = all.get(`${itemId}|${card.plantId}`) as NonNullable<ReturnType<typeof all.get>>;
      const allHeld = [...held.reserved.values()].reduce((t, q) => t + q, 0);
      const heldForThisJob = round3(mine.reduce((t, l) => t + l.reserved, 0));
      const picture = pictureOf(lots.filter((l) => l.itemId === itemId), card.plantId, USABLE_KINDS);
      const incoming = orders.filter((o) => o.itemId === itemId && o.q > 0).map((o) => ({ number: o.number, quantity: o.q, expectedOn: o.expectedOn ?? null }));
      const required = round3(mine.reduce((t, l) => t + l.requiredStock, 0));
      const stillNeeded = round3(mine.reduce((t, l) => t + l.remaining, 0));
      const eligible = round3(picture.eligible.reduce((t, p) => t + p.quantity, 0));
      const heldForOthers = round3(Math.max(0, allHeld - heldForThisJob));
      lines.push({
        itemId, itemCode: mine[0].itemCode, itemName: mine[0].itemName, uom: mine[0].stockUom, scope: mine.some((l) => l.scope === 'shared') ? 'shared' : 'product', orders: [...new Set(mine.flatMap((l) => (l.orderNumber ? [l.orderNumber] : [])))],
        required, stillNeeded, eligibleStock: eligible, heldForThisJob, heldForOthers, places: picture.eligible, notEligible: picture.notEligible, otherPlants: picture.otherPlants, incomingLines: incoming, ...availabilityOf({ required, stillNeeded, eligible, heldForThisJob, heldForOthers, incoming }),
      });
    }
    return { demandNumber: d.number, completeness: d.completeness, lines, short: lines.filter((l) => l.shortage > 0).length };
  }
}
