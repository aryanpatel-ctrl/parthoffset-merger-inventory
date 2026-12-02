import { IncomingSupplyService } from '../../../modules/purchasing/incoming-supply.service';
import { activeReasonsOf } from '../../../modules/masters/reason-views';
import { Injectable } from '@nestjs/common';
import { inArray } from 'drizzle-orm';
import type { Ctx } from '../../../db/db.service';
import { documents, items } from '../../../db/schema';
import { DomainError } from '../../../core/domain-error';
import { HeldInService } from '../../../modules/stock/held-in.service';
import { MrService } from '../../../modules/stock/mr.service';
import { ProcurementHooks } from '../../../modules/stock/procurement-hooks';
import { ReservationService, USABLE_KINDS } from '../../../modules/stock/reservation.service';
import { StockViewService } from './stock-view.service';

const q3 = (n: number) => Math.round(n * 1000) / 1000;
type Scope = Parameters<StockViewService['lots']>[1];

/**
 * The Stock ▸ popup of a Review line (owner 2026-11-19; simplified 2026-11-23: only this item's stock and the decision,
 * never other jobs). For one MR line, at its MR's plant:
 *   - the line: the item, the MR and its job, what was asked and by when, what it holds now, what is issued or being
 *     bought for it already, the reviewer's choice (approve so much, so much from stock, the rest bought);
 *   - the store: how much is in stock, how much of it is free to take for this line (free stock and what it holds), and
 *     its lots (store › location, batch, received, expiry, free) for an optional choice of lots;
 *   - the reasons a reviewer gives to approve less than asked (Master › Reasons › Approved less than asked).
 * Read only; nothing is held by looking (holds are worked out live: StockViewService, HeldInService)
 */
@Injectable()
export class LineStockService {
  constructor(
    private readonly view: StockViewService,
    private readonly heldIn: HeldInService,
    private readonly mrs: MrService,
    private readonly procurement: ProcurementHooks,
    private readonly reservations: ReservationService,
    private readonly incoming: IncomingSupplyService,
  ) {}

  async of(ctx: Ctx, scope: Scope, mrId: string, lineId: string) {
    const mr = await this.mrs.get(ctx, mrId);
    const line = mr.lines.find((l) => l.id === lineId);
    if (!line) throw new DomainError('That line is not on this MR', 404);
    const itemId = line.itemId;
    const [item] = await ctx.tx.select({ id: items.id, itemType: items.itemType, stockSection: items.stockSection }).from(items).where(inArray(items.id, [itemId]));
    const chosenLots = (await this.reservations.chosenLotsOf(ctx, [lineId])).get(lineId) ?? [];
    const job = mr.jobDocId ? (await ctx.tx.select({ number: documents.number }).from(documents).where(inArray(documents.id, [mr.jobDocId])))[0]?.number ?? null : null;

    // The store: the MR's plant's usable lots (store and production floor), what is held of each (a number only) and free
    const { lots, allocations } = await this.view.lots(ctx, scope, { itemIds: [itemId], includeQc: false });
    const here = lots.filter((l) => l.plantId === mr.plantId);
    const alloc: { reserved: number; free: number } = allocations.get(`${itemId}|${mr.plantId}`) ?? { reserved: 0, free: 0 };
    const sits = await this.heldIn.of(ctx, [itemId], [mr.plantId]);
    // What the other lines hold of each lot: this line's own holds are free for it to take (freeToTake counts them too)
    const heldOn = new Map<string, number>();
    for (const [holder, h] of sits) {
      if (holder === lineId) continue;
      for (const p of [...h.own, ...h.fromFree.lots]) {
        const key = `${p.storageLocationId}|${p.batch}`;
        heldOn.set(key, q3((heldOn.get(key) ?? 0) + p.quantity));
      }
    }
    const stockLots = here.filter((l) => l.state === 'usable' && USABLE_KINDS.includes(l.locationKind)).map((l) => ({
      lotId: l.lotId, storageLocationId: l.storageLocationId, location: l.locationName, locationKind: l.locationKind, batch: l.batch, receivedOn: l.firstIn, expiryDate: l.expiryDate,
      quantity: q3(l.quantity), free: q3(Math.max(0, l.quantity - (heldOn.get(`${l.storageLocationId}|${l.batch}`) ?? 0))),
    })).sort((a, b) => Number(b.free > 0) - Number(a.free > 0) || String(a.expiryDate ?? '9999').localeCompare(String(b.expiryDate ?? '9999')) || String(a.receivedOn ?? '').localeCompare(String(b.receivedOn ?? '')));
    const inStore = q3(stockLots.reduce((t, l) => t + l.quantity, 0));
    const holdsNow = q3(sits.get(lineId)?.reserved ?? 0);
    const freeToTake = q3(alloc.free + holdsNow);

    // What is issued or being bought for it already: the least it can be approved for, the least it buys
    const figures = (await this.mrs.figures(ctx, mrId)).find((x) => x.lineId === lineId)?.figures;
    const received = (await this.procurement.received(ctx, [lineId])).get(lineId) ?? 0;
    const issued = q3(line.issuedQty + line.reorderedQty);
    const buying = q3((figures?.inRfq ?? 0) + (figures?.onOrder ?? 0));
    // Other papers of its Paper Type (owner 2026-11-23): the list, and what this line takes of each
    const others = await this.mrs.otherPapers(ctx, mr, lineId);
    const altTotal = q3(others.papers.reduce((t, p) => t + p.taken, 0));
    const own = line.decision === 'approved' ? (line.approvedQty ?? line.quantity) : (line.reviewQty ?? line.quantity);
    const approvedQty = q3(own + altTotal);
    const toIssue = q3(Math.max(0, own - issued));
    const chosenStock = line.buyQty === null ? null : q3(Math.max(0, toIssue - Math.max(0, line.buyQty - received)));

    return {
      line: {
        mrId: mr.id, mrNumber: mr.number, mrStatus: mr.status, job, lineId: line.id, itemId, itemCode: line.itemCode, itemName: line.itemName, uom: line.uom, stockSection: item?.stockSection ?? 'store',
        asked: line.quantity, quantity: line.quantity, approvedQty, issued, buying, received: q3(received), stillToIssue: line.stillToIssue, decision: line.decision, decisionReason: line.decisionReason ?? null,
        needBy: mr.requiredBy, holdsNow,
        // The reviewer's choice (none: all it still needs from stock, as far as there is)
        choice: line.buyQty === null && !chosenLots.length && line.reviewQty === null && !altTotal ? null : {
          approvedQty, fromStock: chosenStock ?? toIssue, buy: q3(toIssue - (chosenStock ?? toIssue)), lots: chosenLots,
          alternatives: others.papers.filter((p) => p.taken > 0).map((p) => ({ itemId: p.itemId, quantity: p.taken })),
        },
        // A line that stands in for another line's paper: it is chosen there
        alternativeOf: line.alternativeOf ?? null,
        // Decided already: its quantity changes with Edit decisions, only its stock and lots here
        approvedFixed: line.decision === 'approved',
        mayMoveHold: mr.status === 'approved' && line.decision === 'approved',
      },
      stock: { inStore, heldForOthers: q3(Math.max(0, inStore - freeToTake)), freeToTake, free: q3(alloc.free), lots: stockLots },
      cutReasons: (await activeReasonsOf(ctx, 'mr_cut')).map((r) => ({ code: r.code, label: r.label, needsNote: r.needsNote })),
      // Other papers of the same Paper Type with stock (paper lines only); why one is used
      otherPapers: { paperTypeName: others.paperTypeName, papers: others.papers.map(({ lineId: _l, ...p }) => p) },
      altReasons: (await activeReasonsOf(ctx, 'paper_alternative')).map((r) => ({ code: r.code, label: r.label, needsNote: r.needsNote })),
      // Coming in (owner 2026-11-23): open POs of the item due within the days set, by who each part is promised to
      comingIn: await this.incoming.forLine(ctx, mrId, lineId),
      takeReasons: (await activeReasonsOf(ctx, 'supply_reassign')).map((r) => ({ code: r.code, label: r.label, needsNote: r.needsNote })),
    };
  }
}
