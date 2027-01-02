import { Injectable } from '@nestjs/common';
import { inArray } from 'drizzle-orm';
import { Ctx } from '../../db/db.service';
import { mrLines } from '../../db/schema';
import { coverFromSupply, LineDecision, lineFigures, LineFigures, LineState, MrType, reservesStock, stillToIssue, stockCapOf } from './domain/mr-rules';
import { PlanningPolicyService } from './planning-policy.service';
import { ProcurementHooks } from './procurement-hooks';
import { ReservationService } from './reservation.service';

/** An MR line as the figures read it: its own quantities, and its MR's type, status and plant */
export interface LineToFigure { lineId: string; itemId: string; plantId: string; mrType: MrType; mrStatus: string; state: LineState }
export type Allocations = Awaited<ReturnType<ReservationService['allocations']>>;

/** A cancelled, closed, fulfilled or rejected MR needs nothing more */
const NEEDS_NOTHING = ['cancelled', 'closed', 'fulfilled', 'rejected'];

/**
 * The one calculation of what an MR line still needs and what is bought for it (lineFigures), for one MR or many: the
 * MR's page, its review, the RFQ and PO routes and the "Waiting to buy" list all read it, so they can never differ. A
 * fixed number of queries per plant, whatever the number of lines.
 */
@Injectable()
export class MrFiguresService {
  constructor(private readonly reservations: ReservationService, private readonly procurement: ProcurementHooks, private readonly policies: PlanningPolicyService) {}

  /**
   * Each item's cover from what is coming, at each plant (key `item|plant`; coverFromSupply), worked out from the
   * documents: what is short after stock, in the holds' order. `known` when the caller has the allocations already.
   */
  async coverAt(ctx: Ctx, itemIds: string[], plantIds: string[], known?: Allocations) {
    const out = new Map<string, { coming: Map<string, number>; left: number; on: string[] }>();
    if (!itemIds.length || !plantIds.length) return out;
    const allocations = known ?? await this.reservations.allocations(ctx, itemIds, plantIds);
    const lineIds = [...allocations.values()].flatMap((a) => a.demands.map((d) => d.lineId));
    const [inRfq, onOrder] = [await this.procurement.inRfq(ctx, lineIds), await this.procurement.onOrder(ctx, lineIds)];
    for (const plantId of plantIds) {
      const spare = await this.procurement.spareSupply(ctx, plantId, itemIds);
      for (const itemId of itemIds) {
        const a = allocations.get(`${itemId}|${plantId}`);
        const docs = spare.filter((s) => s.itemId === itemId);
        const lines = (a?.demands ?? []).map((d) => ({ lineId: d.lineId, short: Math.max(0, d.quantity - (a?.reserved.get(d.lineId) ?? 0)), own: (inRfq.get(d.lineId) ?? 0) + (onOrder.get(d.lineId) ?? 0) }));
        out.set(`${itemId}|${plantId}`, { ...coverFromSupply(lines, docs.reduce((t, s) => t + s.q, 0)), on: [...new Set(docs.map((s) => s.number))] });
      }
    }
    return out;
  }

  /** Each line's figures now, by line id (a job's lines count what is already coming for the item; an advance MR buys what it asks) */
  async ofLines(ctx: Ctx, lines: LineToFigure[], options: { exceptRfqId?: string } = {}) {
    const out = new Map<string, LineFigures>();
    if (!lines.length) return out;
    const ids = lines.map((l) => l.lineId);
    const unique = (of: (l: LineToFigure) => string, from = lines) => [...new Set(from.map(of))];
    const itemIds = unique((l) => l.itemId);
    const plantIds = unique((l) => l.plantId);
    const jobLines = lines.filter((l) => reservesStock(l.mrType));
    const inRfq = await this.procurement.inRfq(ctx, ids, options.exceptRfqId);
    const onOrder = await this.procurement.onOrder(ctx, ids);
    const received = await this.procurement.received(ctx, ids);
    const allocations = await this.reservations.allocations(ctx, itemIds, plantIds);
    const cover = await this.coverAt(ctx, unique((l) => l.itemId, jobLines), unique((l) => l.plantId, jobLines), allocations);
    // Bought for stock (common stock, replenishment, or the Floor tick): a job's short line goes on the Low stock list
    const onFloor = await this.policies.boughtForStock(ctx, itemIds, plantIds);
    // The reviewer's buy quantity of each line (owner 2026-11-19): the free stock it counts stops at its cap
    const chosen = await ctx.tx.select({ id: mrLines.id, buyQty: mrLines.buyQty, reviewQty: mrLines.reviewQty }).from(mrLines).where(inArray(mrLines.id, ids));
    const buys = new Map(chosen.map((r) => [r.id, r.buyQty === null ? null : Number(r.buyQty)]));
    // Not approved yet, its own part chosen in Stock ▸ (another paper covers the rest): short of that part only
    const parts = new Map(chosen.filter((r) => r.reviewQty !== null).map((r) => [r.id, Number(r.reviewQty)]));
    // A Job Card's MR holds and is issued, and what it lacks is sent for RFQ from its review as any MR's (owner 2026-11-11:
    // Material Planning gone); a floor item is on the buying list instead (lineFigures)
    for (const given of lines) {
      const part = given.state.decision === 'approved' ? undefined : parts.get(given.lineId);
      const l = part === undefined ? given : { ...given, state: { ...given.state, quantity: part } };
      const key = `${l.itemId}|${l.plantId}`;
      const a = allocations.get(key);
      const c = reservesStock(l.mrType) ? cover.get(key) : undefined;
      // A line not approved yet is not in the queue: it can count what the queue leaves
      const coming = c ? c.coming.get(l.lineId) ?? (l.state.decision === 'approved' ? 0 : c.left) : 0;
      const state = NEEDS_NOTHING.includes(l.mrStatus) ? { ...l.state, decision: 'rejected' as LineDecision } : l.state;
      const reserved = a?.reserved.get(l.lineId) ?? 0;
      const cap = stockCapOf(stillToIssue(l.state), buys.get(l.lineId), received.get(l.lineId) ?? 0);
      out.set(l.lineId, lineFigures(state, l.mrType, {
        reserved, free: cap === null ? a?.free ?? 0 : Math.min(a?.free ?? 0, Math.max(0, cap - reserved)), coming, comingOn: coming > 0 ? c?.on ?? [] : [], floor: onFloor.has(l.itemId),
        inRfq: inRfq.get(l.lineId) ?? 0, onOrder: onOrder.get(l.lineId) ?? 0, received: received.get(l.lineId) ?? 0,
      }));
    }
    return out;
  }
}
