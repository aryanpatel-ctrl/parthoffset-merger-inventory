import { Injectable } from '@nestjs/common';
import { eq, sql } from 'drizzle-orm';
import { Principal } from '../../core/authz/authz';
import { DomainError } from '../../core/domain-error';
import { Ctx } from '../../db/db.service';
import { items as itemsTable } from '../../db/schema';
import { roundTo } from '../../common/numbers';
import { ItemsService } from '../masters/items.service';
import { activeReasonsOf } from '../masters/reason-views';
import { GrnLineInput, GrnService } from '../receiving/grn.service';
import { PurchaseReturnService } from '../receiving/purchase-return.service';
import type { PoService } from '../purchasing/po.service';
import { StockLedgerService } from '../stock/stock-ledger.service';
import { itemFacts, q3 } from './item-views';
import { RacksService } from './racks.service';

/** A pallet as counted, in the item's own unit; the challan's figure beside it */
export interface PalletRow { poLineId: string; challan?: unknown; counted: unknown; batch?: string | null; expiryDate?: string | null }
type PoLineFigures = Pick<Awaited<ReturnType<PoService['get']>>['lines'][number], 'id' | 'uom' | 'stockUom' | 'factor' | 'quantity' | 'receivedQty' | 'closedShortQty' | 'quantityStock' | 'receivedStock' | 'closedShortStock'>;
export const MORE_THAN_ORDERED = 'The vendor sent more than is open on the PO';

/**
 * Receiving (owner 2027-01-01): a delivery counted pallet by pallet in sheets, its QC (it matches the order or it does
 * not, and the damaged sheets), and bad sheets used for a smaller size. For the GRN, Quality Check and Purchase Return
 * pages. A paper bought by the Kg is counted in sheets only: the Kg follows, nobody checks it
 */
@Injectable()
export class DeskReceivingService {
  constructor(
    private readonly grns: GrnService, private readonly returns: PurchaseReturnService, private readonly racks: RacksService,
    private readonly ledger: StockLedgerService, private readonly items: ItemsService,
  ) {}

  /**
   * The GRN lines of what was counted, a row a pallet, in the item's own unit (sheets). The PO's Kg follows the sheets;
   * the last sheets of a line take the Kg left on it, so a rounding never leaves a PO open. A challan that says another
   * quantity gives its difference and why by itself, on the line's last pallet
   */
  async palletLines(ctx: Ctx, poLines: PoLineFigures[], given: PalletRow[], exceptGrnId?: string) {
    const rows = given.map((r) => ({ ...r, counted: Number(r.counted || 0), challan: r.challan === undefined || r.challan === null || r.challan === '' ? null : Number(r.challan) })).filter((r) => r.counted !== 0 || (r.challan ?? 0) !== 0);
    if (!rows.some((r) => r.counted > 0)) throw new DomainError('Enter the count first', 422);
    if (rows.some((r) => !Number.isFinite(r.counted) || r.counted < 0 || (r.challan !== null && !(r.challan >= 0)))) throw new DomainError('The counts are numbers, 0 or more', 422);
    const claimed = await this.openEntry(ctx, poLines.map((l) => l.id), exceptGrnId);
    const reasons = (await activeReasonsOf(ctx, 'grn_variance')).map((r) => r.code);
    const pick = (code: string) => reasons.find((r) => r.toUpperCase() === code) ?? reasons[0];
    const lines: GrnLineInput[] = [];
    let extra = false;
    for (const pl of poLines) {
      const mine = rows.filter((r) => r.poLineId === pl.id);
      const pallets = mine.filter((r) => r.counted > 0);
      if (!pallets.length) continue;
      const same = pl.uom === pl.stockUom;
      const toEntry = (q: number) => (same ? q : roundTo(q / pl.factor, 3));
      const taken = claimed.get(pl.id) ?? { entry: 0, stock: 0 };
      const openEntry = roundTo(pl.quantity - pl.receivedQty - pl.closedShortQty - taken.entry, 3);
      const openStock = q3(pl.quantityStock - pl.receivedStock - pl.closedShortStock - taken.stock);
      const counted = q3(pallets.reduce((t, r) => t + r.counted, 0));
      const entries = pallets.map((r) => toEntry(r.counted));
      const before = entries.slice(0, -1).reduce((t, q) => t + q, 0);
      const last = roundTo(openEntry - before, 3);
      if (!same && last > 0 && (counted === openStock || (counted < openStock && roundTo(before + entries[entries.length - 1] - openEntry, 3) > 0)) && Math.round(last * pl.factor) === pallets[pallets.length - 1].counted) entries[entries.length - 1] = last;
      if (counted > openStock) extra = true;
      // The challan's figure and its difference stand on the last pallet: the others are as the challan has them
      const challan = mine.some((r) => r.challan !== null) ? q3(mine.reduce((t, r) => t + (r.challan ?? 0), 0)) : null;
      const rest = challan === null ? null : q3(challan - pallets.slice(0, -1).reduce((t, r) => t + r.counted, 0));
      pallets.forEach((r, i) => {
        const isLast = i === pallets.length - 1;
        const onChallan = rest === null || rest <= 0 || !isLast || rest === r.counted ? null : toEntry(rest);
        const differs = onChallan !== null && onChallan !== entries[i];
        lines.push({
          poLineId: pl.id, quantity: entries[i], ...(same ? {} : { countedQuantity: r.counted }), challanQuantity: differs ? onChallan : entries[i], batch: r.batch ?? null, expiryDate: r.expiryDate ?? null,
          varianceReason: differs ? pick((onChallan as number) > entries[i] ? 'TRANSIT_SHORTAGE' : 'EXCESS_SUPPLIED') : null, varianceNote: differs ? `Challan ${challan}, counted ${counted} ${pl.stockUom}` : null,
        });
      });
    }
    if (!lines.length) throw new DomainError('Enter the count first', 422);
    return { lines, extra };
  }

  /** What deliveries not in stock yet take of each PO line, in its own unit and in the stock unit */
  private async openEntry(ctx: Ctx, poLineIds: string[], exceptGrnId?: string) {
    const res = await ctx.tx.execute<{ id: string; entry: string; stock: string }>(sql`
      select gl.po_line_id as id, sum(gl.quantity) as entry, sum(gl.received_stock) as stock from grn_lines gl join documents d on d.id = gl.grn_id
      where gl.po_line_id in ${poLineIds} and d.status in ('draft', 'sent_to_qc', 'qc_passed', 'qc_failed') ${exceptGrnId ? sql`and gl.grn_id <> ${exceptGrnId}` : sql``} group by 1`);
    return new Map(res.rows.map((r) => [r.id, { entry: Number(r.entry), stock: Number(r.stock) }]));
  }

  /** Its good pallets wait for their racks */
  async arrived(ctx: Ctx, grnId: string) {
    const g = await this.grns.get(ctx, grnId);
    await this.racks.arrived(ctx, g.lines.filter((l) => (l.qc?.accepted ?? 0) > 0).map((l) => ({ itemId: l.itemId, storageLocationId: g.storageLocationId, batch: l.batch })));
  }

  /**
   * Bad sheets cut to a smaller size (owner 2027-01-01): they leave the rejected goods and the PO stops waiting for them
   * (the job buys what it is short of again), and the good smaller sheets come in as that size's own paper, at the
   * value of what they were cut from
   */
  async smaller(ctx: Ctx, actor: Principal, returnId: string, lineId: string, input: { widthIn?: unknown; lengthIn?: unknown; sheets?: unknown }) {
    const r = await this.returns.get(ctx, returnId);
    const line = r.lines.find((l) => l.id === lineId);
    if (!line) throw new DomainError('That pallet is not on this return', 404);
    const from = (await itemFacts(ctx, [line.itemId])).get(line.itemId)!;
    if (!from.paper || !from.widthIn || !from.lengthIn) throw new DomainError('Only paper of a known size is cut to a smaller one', 422);
    const [w, l, sheets] = [Number(input.widthIn), Number(input.lengthIn), Number(input.sheets)];
    if (!(w > 0 && l > 0)) throw new DomainError('Enter the smaller size', 422);
    if (!(Number.isInteger(sheets) && sheets > 0)) throw new DomainError('Enter the good sheets after cutting', 422);
    const fits = (a: number, b: number, c: number, d: number) => Math.floor(a / c + 1e-9) * Math.floor(b / d + 1e-9);
    const each = Math.max(fits(from.widthIn, from.lengthIn, w, l), fits(from.widthIn, from.lengthIn, l, w));
    if (each < 1) throw new DomainError(`${w} × ${l} in does not fit in ${from.size}`, 422);
    if (w * l >= from.widthIn * from.lengthIn) throw new DomainError(`${w} × ${l} in is not smaller than ${from.size}`, 422);
    if (sheets > each * line.inBlocked) throw new DomainError(`${line.inBlocked} sheets give at most ${each * line.inBlocked} of ${w} × ${l} in`, 422);
    const small = await this.paperOfSize(ctx, line.itemId, w, l);
    await this.returns.review(ctx, actor, returnId, { note: `Cut to ${w} × ${l} in: ${sheets} good sheets`, lines: [{ lineId, scrap: line.inBlocked }] });
    const batch = `${line.keepBatch}-C`;
    await this.ledger.post(ctx, {
      reference: { docId: returnId }, idempotencyKey: `PR:${returnId}:cut:${lineId}`, reason: `${r.number}: ${line.inBlocked} sheets of ${from.name} cut to ${sheets} sheets of ${w} × ${l} in`,
      lines: [{ movementType: 'material_receipt', itemId: small, storageLocationId: line.keepLocationId, batch, quantity: sheets, rate: roundTo((line.unitValue * line.inBlocked) / sheets, 6), source: { docType: 'PR', lineId } }],
    }, { fromDocument: true });
    await this.racks.arrived(ctx, [{ itemId: small, storageLocationId: line.keepLocationId, batch }]);
    return { item: (await itemFacts(ctx, [small])).get(small)!, sheets, batch };
  }

  /** The same paper in another size: found, or made now as Master › Paper makes one */
  async paperOfSize(ctx: Ctx, itemId: string, widthIn: number, lengthIn: number): Promise<string> {
    const [from] = await ctx.tx.select().from(itemsTable).where(eq(itemsTable.id, itemId));
    const a = from.attributes as Record<string, unknown>;
    const found = (await ctx.tx.execute<{ id: string }>(sql`
      select id from items where item_type = 'paper' and status = 1 and not has_variants and owner_client_id is null and paper_type_id is not distinct from ${from.paperTypeId}
        and attributes->>'quality' = ${String(a.quality ?? '')} and (attributes->>'gsm')::numeric = ${String(a.gsm)}::numeric and coalesce(attributes->>'mill', '') = ${String(a.mill ?? '')}
        and ((attributes->>'widthIn')::numeric, (attributes->>'lengthIn')::numeric) in ((${widthIn}::numeric, ${lengthIn}::numeric), (${lengthIn}::numeric, ${widthIn}::numeric)) limit 1`)).rows[0];
    if (found) return found.id;
    const { widthIn: _w, lengthIn: _l, ...rest } = a;
    const made = await this.items.create(ctx, {
      itemType: 'paper', name: `${String(a.quality ?? 'Paper')} ${a.gsm} GSM ${widthIn} x ${lengthIn}${a.mill ? ` ${a.mill}` : ''}`, stockUom: from.stockUom, hsnCode: from.hsnCode, paperTypeId: from.paperTypeId, itemGroupId: from.itemGroupId,
      attributes: { ...rest, widthIn, lengthIn }, reason: 'Cut from a bigger sheet at Receiving',
    });
    return made.id;
  }
}
