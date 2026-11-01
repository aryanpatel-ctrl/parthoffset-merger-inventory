import { Injectable } from '@nestjs/common';
import { sql } from 'drizzle-orm';
import { Ctx } from '../../../db/db.service';
import { RfqService } from '../../../modules/purchasing/rfq.service';
import { JobCardService } from '../../../modules/production/job-card.service';
import { MrService } from '../../../modules/stock/mr.service';
import { isOrderIncrease } from '../mr/old-mr';
import { L } from '../shared';
import { CompatRfqReader } from './rfq-reader';

type Row = Record<string, unknown>;
type Mr = Awaited<ReturnType<MrService['get']>>;

/**
 * An order-increase or re-order MR's earlier RFQ and its quotes, as the current screens read them in three places: the
 * Create RFQ form and Create PO from earlier quotes (compat-earlier-rfq.controller.ts) and the RFQ list's "Waiting to
 * buy" row of an order-increase MR ("Order increase · from RFQ-…", its main MR, the order before and after)
 */
@Injectable()
export class EarlierQuotesView {
  constructor(
    private readonly mrs: MrService,
    private readonly rfqs: RfqService,
    private readonly reader: CompatRfqReader,
    private readonly cards: JobCardService,
  ) {}

  /** The earlier RFQ and the quotes on it for what the MR's lines still need (the current app's carryOverOptions) */
  async sourcing(ctx: Ctx, mr: Mr) {
    const figures = await this.mrs.figures(ctx, mr.id);
    const needy = mr.lines.filter((l) => (figures.find((f) => f.lineId === l.id)?.figures.toRfq ?? 0) > 0);
    const per = new Map<string, Awaited<ReturnType<RfqService['earlierQuoteOptions']>>['options']>();
    for (const l of needy) per.set(l.id, (await this.rfqs.earlierQuoteOptions(ctx, l.id)).options.filter((o) => !o.debited));
    // The earlier RFQ: the one asking the most of these lines (the newest of those)
    const covering = new Map<string, Set<string>>();
    for (const [lineId, list] of per) for (const o of list) covering.set(o.rfqId, (covering.get(o.rfqId) ?? new Set()).add(lineId));
    const rfqId = [...covering.entries()].sort((a, b) => b[1].size - a[1].size || (b[0] > a[0] ? 1 : -1))[0]?.[0] ?? null;
    if (!rfqId) return { rfqId: null, rfq: null, options: [] as Row[] };
    const rfq = await this.rfqs.get(ctx, rfqId);
    const lines = await this.reader.lines(ctx, rfq);
    const quoteIds = [...new Set([...per.values()].flat().filter((o) => o.rfqId === rfqId).map((o) => o.quoteId))];
    const options = quoteIds.map((quoteId) => {
      const any = [...per.values()].flat().find((o) => o.quoteId === quoteId) as NonNullable<ReturnType<typeof per.get>>[number];
      const ls = needy.map((l) => {
        const o = (per.get(l.id) ?? []).find((x) => x.quoteId === quoteId);
        const rl = o ? lines.find((x) => x.id === o.rfqLineId) : undefined;
        return o ? { rfqItemIndex: rl?.index ?? 0, itemName: l.itemName, unit: o.uom, need: o.need, rate: o.rate, gstPercent: o.gstPercent, deliveryDays: o.deliveryDays ?? null, free: o.free, enough: o.enough } : null;
      });
      const complete = ls.every(Boolean);
      const total = complete ? Math.round(ls.reduce((t, l) => t + (l as { rate: number; need: number }).rate * (l as { need: number }).need, 0) * 100) / 100 : null;
      return {
        quoteId: L(quoteId), quoteNumber: any.quoteNumber, supplier: { _id: L(any.supplierId), supplierName: any.supplierName }, validUntil: any.validUntil, expired: any.expired,
        complete, enough: complete && ls.every((l) => (l as { enough: boolean }).enough), lines: ls, total,
      };
    }).sort((a, b) => (a.total ?? Infinity) - (b.total ?? Infinity));
    return { rfqId, rfq: { _id: L(rfq.id), rfqNumber: rfq.number, paymentTerms: rfq.paymentTerms }, options };
  }

  /** The order increase an MR was made for, in the current app's words ({ sobNo, from, to, sheets }), or null */
  async increaseOf(ctx: Ctx, mrId: string) {
    const inc = await this.cards.increaseOfMr(ctx, mrId);
    if (!inc) return null;
    const mr = await this.mrs.get(ctx, mrId);
    return { sobNo: inc.sobNumber, from: inc.from, to: inc.to, sheets: mr.lines.reduce((t, l) => t + l.quantity, 0) };
  }

  /** The main MR an order-increase MR adds to (supplemented_by), or null */
  async mainMrOf(ctx: Ctx, mrId: string) {
    const [main] = (await ctx.tx.execute<{ id: string; number: string | null }>(sql`
      select d.id, d.number from document_links k join documents d on d.id = k.from_id where k.to_id = ${mrId} and k.relation = 'supplemented_by' limit 1`)).rows;
    return main ? { _id: L(main.id), requisitionNo: main.number } : null;
  }

  /**
   * The RFQ list's waiting rows of order-increase MRs, given what the current app gives them (orderIncreaseOf: the main
   * MR's RFQ its PO is made from, the main MR, the order before and after); other rows are left as they are
   */
  async waitingRows(ctx: Ctx, rows: Row[], mrIds: Map<string, string>) {
    for (const row of rows) {
      const mrId = mrIds.get(String(row._id));
      if (!mrId) continue;
      const mr = await this.mrs.get(ctx, mrId);
      if (!isOrderIncrease(mr)) continue;
      const { rfq } = await this.sourcing(ctx, mr);
      row.orderIncreaseOf = { mr: await this.mainMrOf(ctx, mrId), rfq: rfq ? { _id: rfq._id, rfqNumber: rfq.rfqNumber } : null, orderIncrease: await this.increaseOf(ctx, mrId) };
    }
    return rows;
  }
}
