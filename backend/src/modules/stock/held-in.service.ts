import { Injectable } from '@nestjs/common';
import { inArray } from 'drizzle-orm';
import { Ctx } from '../../db/db.service';
import { items } from '../../db/schema';
import { HeldIn, placeHolds } from './domain/lot-claims';
import { issueOrderOf } from './domain/storage-policy-rules';
import { ReservationService } from './reservation.service';
import { StoragePolicyService } from './storage-policy.service';

/** One job MR line's hold and the lots it sits in */
export interface LineHeldIn extends HeldIn { itemId: string; plantId: string; mrId: string; number: string }

/**
 * Where each job's hold sits ("held in", owner 2026-11-17; ERPNext shows a reservation's batches), derived as stock
 * stands, never stored: per MR line holding stock, its own received lots first (the lots its GRNs and its pegged PRQs'
 * GRNs received: place, batch, quantity), then what it holds from free stock with the lots it would most likely take
 * (the issue rule: the item's issue location first, the earliest expiry, the oldest; a lot another job bought last)
 */
@Injectable()
export class HeldInService {
  constructor(private readonly reservations: ReservationService, private readonly storage: StoragePolicyService) {}

  /**
   * The holds of the items at the plants, by MR line (only lines holding something). `known`: the allocations already
   * read for the same items and plants
   */
  async of(ctx: Ctx, itemIds: string[], plantIds: string[], known?: Awaited<ReturnType<ReservationService['allocations']>>): Promise<Map<string, LineHeldIn>> {
    const out = new Map<string, LineHeldIn>();
    if (!itemIds.length || !plantIds.length) return out;
    const allocations = known ?? await this.reservations.allocations(ctx, itemIds, plantIds);
    const holding = [...allocations].filter(([, a]) => [...a.reserved.values()].some((q) => q > 0));
    if (!holding.length) return out;
    const lots = await this.reservations.usableLots(ctx, itemIds, plantIds);
    const owning = holding.flatMap(([, a]) => a.demands.filter((d) => d.own > 0).map((d) => d.lineId));
    const ownLots = await this.reservations.ownLotsOf(ctx, owning);
    const types = new Map((await ctx.tx.select({ id: items.id, itemType: items.itemType }).from(items).where(inArray(items.id, [...new Set(itemIds)]))).map((r) => [r.id, r.itemType]));
    for (const [key, a] of holding) {
      const [itemId, plantId] = key.split('|');
      const { issueLocationId } = await this.storage.of(ctx, { plantId, item: { id: itemId, itemType: types.get(itemId) ?? '' } });
      const ordered = issueOrderOf(lots.get(key) ?? [], { askedLocationId: null, askedBatch: null, issueLocationId });
      const chosen = await this.reservations.chosenLotsOf(ctx, a.demands.map((d) => d.lineId));
      const placed = placeHolds(ordered, a.demands.map((d) => ({
        lineId: d.lineId, number: d.number, reserved: a.reserved.get(d.lineId) ?? 0, quantity: d.quantity, own: d.own, ownBatches: (ownLots.get(d.lineId) ?? []).map((l) => l.batch),
        chosen: (chosen.get(d.lineId) ?? []).map((l) => l.batch),
      })));
      for (const p of placed) {
        if (p.reserved <= 0) continue;
        const d = a.demands.find((x) => x.lineId === p.lineId) as (typeof a.demands)[number];
        out.set(p.lineId, { ...p, itemId, plantId, mrId: d.mrId, number: d.number });
      }
    }
    return out;
  }
}
