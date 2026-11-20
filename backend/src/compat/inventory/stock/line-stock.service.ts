import { Injectable } from '@nestjs/common';
import { inArray, sql } from 'drizzle-orm';
import type { Ctx } from '../../../db/db.service';
import { documents, items, materialRequisitions } from '../../../db/schema';
import { DomainError } from '../../../core/domain-error';
import { HeldInService } from '../../../modules/stock/held-in.service';
import { MrService } from '../../../modules/stock/mr.service';
import { PlanningPolicyService } from '../../../modules/stock/planning-policy.service';
import { ProcurementHooks } from '../../../modules/stock/procurement-hooks';
import { ProjectedStockService } from '../../../modules/stock/projected-stock.service';
import { ReservationService } from '../../../modules/stock/reservation.service';
import { StockViewService } from './stock-view.service';

const q3 = (n: number) => Math.round(n * 1000) / 1000;
type Scope = Parameters<StockViewService['lots']>[1];

/**
 * The Stock ▸ popup of a Review line (owner 2026-11-19: the reviewer sees where the stock is before deciding; nothing is
 * held by looking). For one MR line, at its MR's plant:
 *   - the line: the item, the MR and its job, what it needs and by when, what it holds now;
 *   - in stock: each lot (store › location, batch, received, expiry, its state), what jobs hold of it, what is free;
 *   - coming in: open POs (due date), RFQs, receipts still in quality inspection;
 *   - other jobs needing it: the lines that hold it or wait for review, each with its need date (earlier ones marked);
 *   - usage: what left the stores in the last 30 and 90 days, the reorder level, what taking it would leave free.
 * Read only, from the figures the platform keeps (holds are worked out live: StockViewService, HeldInService)
 */
@Injectable()
export class LineStockService {
  constructor(
    private readonly view: StockViewService,
    private readonly heldIn: HeldInService,
    private readonly mrs: MrService,
    private readonly projected: ProjectedStockService,
    private readonly procurement: ProcurementHooks,
    private readonly policies: PlanningPolicyService,
    private readonly reservations: ReservationService,
  ) {}

  async of(ctx: Ctx, scope: Scope, mrId: string, lineId: string) {
    const mr = await this.mrs.get(ctx, mrId);
    const line = mr.lines.find((l) => l.id === lineId);
    if (!line) throw new DomainError('That line is not on this MR', 404);
    const itemId = line.itemId;
    const [item] = await ctx.tx.select({ id: items.id, itemType: items.itemType, stockSection: items.stockSection }).from(items).where(inArray(items.id, [itemId]));
    const chosenLots = (await this.reservations.chosenLotsOf(ctx, [lineId])).get(lineId) ?? [];
    const job = mr.jobDocId ? (await ctx.tx.select({ number: documents.number }).from(documents).where(inArray(documents.id, [mr.jobDocId])))[0]?.number ?? null : null;

    // In stock: the MR's plant's lots (quality inspection ones under coming in)
    const { lots, allocations } = await this.view.lots(ctx, scope, { itemIds: [itemId], includeQc: true });
    const here = lots.filter((l) => l.plantId === mr.plantId);
    const alloc: { reserved: number; free: number; holders: { mrId: string; requisitionNo: string; lineId: string; reserved: number }[] } = allocations.get(`${itemId}|${mr.plantId}`) ?? { reserved: 0, free: 0, holders: [] };
    const sits = await this.heldIn.of(ctx, [itemId], [mr.plantId]);
    // Who holds what of each lot (their own received lots, then the free lots they would most likely take)
    const heldOn = new Map<string, { mrId: string; number: string; quantity: number; own: boolean }[]>();
    for (const h of sits.values()) {
      for (const [list, own] of [[h.own, true], [h.fromFree.lots, false]] as const) {
        for (const p of list) {
          const key = `${p.storageLocationId}|${p.batch}`;
          heldOn.set(key, [...(heldOn.get(key) ?? []), { mrId: h.mrId, number: h.number, quantity: q3(p.quantity), own }]);
        }
      }
    }
    const stockLots = here.filter((l) => l.state !== 'in_qc').map((l) => {
      const holders = heldOn.get(`${l.storageLocationId}|${l.batch}`) ?? [];
      const held = q3(holders.reduce((t, h) => t + h.quantity, 0));
      const usable = l.state === 'usable' && ['store', 'production'].includes(l.locationKind);
      return {
        lotId: l.lotId, storageLocationId: l.storageLocationId, location: l.locationName, locationKind: l.locationKind, batch: l.batch, receivedOn: l.firstIn, expiryDate: l.expiryDate,
        state: usable ? 'usable' : l.state, quantity: q3(l.quantity), heldBy: holders, free: usable ? q3(Math.max(0, l.quantity - held)) : 0,
      };
    }).sort((a, b) => Number(b.free > 0) - Number(a.free > 0) || String(a.expiryDate ?? '9999').localeCompare(String(b.expiryDate ?? '9999')) || String(a.receivedOn ?? '').localeCompare(String(b.receivedOn ?? '')));

    // Coming in: open POs with their due date, RFQs, receipts in quality inspection
    const pos = (await this.procurement.onOrderOfItems(ctx, mr.companyId, [itemId])).filter((p) => p.q > 0);
    const projection = (await this.projected.projectedFor(ctx, mr.companyId, [itemId])).get(itemId);
    const inQc = here.filter((l) => l.state === 'in_qc');
    const coming = {
      purchaseOrders: pos.map((p) => ({ id: p.docId, number: p.number, quantity: q3(p.q), dueOn: p.expectedOn })),
      rfqs: (projection?.docs.inRfq ?? []).map((d) => ({ id: d.docId, number: d.number, quantity: q3(d.qty) })),
      inQc: inQc.map((l) => ({ batch: l.batch, location: l.locationName, quantity: q3(l.quantity), receivedOn: l.firstIn })),
    };

    // Other jobs needing it: the lines holding it (in their order) and those waiting for review; each MR's need date
    const others = [
      ...alloc.holders.filter((h) => h.lineId !== lineId).map((h) => ({ mrId: h.mrId, number: h.requisitionNo, quantity: h.reserved, state: 'holds' as const })),
      ...(projection?.docs.waiting ?? []).filter((d) => d.docId !== mrId).map((d) => ({ mrId: d.docId, number: d.number, quantity: q3(d.qty), state: 'waiting' as const })),
    ];
    const heads = others.length ? await ctx.tx.select({ id: materialRequisitions.id, requiredBy: materialRequisitions.requiredBy, jobDocId: materialRequisitions.jobDocId })
      .from(materialRequisitions).where(inArray(materialRequisitions.id, [...new Set(others.map((o) => o.mrId))])) : [];
    const jobIds = heads.map((h) => h.jobDocId).filter((x): x is string => !!x);
    const jobs = jobIds.length ? await ctx.tx.select({ id: documents.id, number: documents.number }).from(documents).where(inArray(documents.id, jobIds)) : [];
    const otherJobs = others.map((o) => {
      const h = heads.find((x) => x.id === o.mrId);
      const needBy = h?.requiredBy ?? null;
      return { ...o, job: jobs.find((j) => j.id === h?.jobDocId)?.number ?? null, needBy, earlier: !!(needBy && mr.requiredBy && needBy < mr.requiredBy) };
    });

    // Usage: what left the plant's stores (issued to a job or out), net of returns, in the last 30 and 90 days
    const used = (await ctx.tx.execute<{ d30: string | null; d90: string | null }>(sql`
      select -sum(m.quantity) filter (where m.moment >= now() - interval '30 days') as d30, -sum(m.quantity) filter (where m.moment >= now() - interval '90 days') as d90
      from stock_movements m join storage_locations sl on sl.id = m.storage_location_id
      where m.item_id = ${itemId} and m.plant_id = ${mr.plantId} and sl.kind in ('store', 'production') and m.special_stock = ''
        and m.movement_type in ('issue', 'issue_to_job', 'issue_return', 'return_from_job') and m.moment >= now() - interval '90 days'`)).rows[0];
    const policy = item ? await this.policies.of(ctx, { companyId: mr.companyId, plantId: mr.plantId, item: { id: item.id, itemType: item.itemType } }) : null;
    const reorderLevel = policy?.reorderPoint ?? null;
    const freeNow = q3(alloc.free);
    const holdsNow = q3(sits.get(lineId)?.reserved ?? 0);
    const wouldTake = q3(Math.min(Math.max(0, line.stillToIssue - holdsNow), freeNow));
    const freeAfter = q3(freeNow - wouldTake);

    return {
      line: {
        mrId: mr.id, mrNumber: mr.number, mrStatus: mr.status, job, lineId: line.id, itemId, itemCode: line.itemCode, itemName: line.itemName, uom: line.uom, stockSection: item?.stockSection ?? 'store',
        quantity: line.quantity, stillToIssue: line.stillToIssue, decision: line.decision, needBy: mr.requiredBy, holdsNow,
        // The reviewer's choice (none: all of it from stock, as far as there is)
        choice: line.buyQty === null && !chosenLots.length ? null : {
          fromStock: line.buyQty === null ? line.stillToIssue : q3(Math.max(0, line.stillToIssue - Math.max(0, line.buyQty - ((await this.procurement.received(ctx, [line.id])).get(line.id) ?? 0)))),
          lots: chosenLots,
        },
        mayMoveHold: mr.status === 'approved' && line.decision === 'approved',
      },
      stock: { lots: stockLots, onHand: q3(stockLots.reduce((t, l) => t + (l.state === 'usable' ? l.quantity : 0), 0)), held: q3(alloc.reserved), free: freeNow },
      coming,
      otherJobs,
      usage: {
        last30: q3(Math.max(0, Number(used?.d30 ?? 0))), last90: q3(Math.max(0, Number(used?.d90 ?? 0))), reorderLevel, wouldTake, freeAfter,
        belowReorder: reorderLevel !== null && reorderLevel !== undefined && freeAfter < Number(reorderLevel),
      },
    };
  }
}
