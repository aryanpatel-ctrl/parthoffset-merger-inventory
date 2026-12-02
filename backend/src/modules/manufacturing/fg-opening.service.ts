import { Injectable } from '@nestjs/common';
import { sql } from 'drizzle-orm';
import { OrgService } from '../../core/org/org.service';
import type { Ctx } from '../../db/db.service';
import { ItemsService } from '../masters/items.service';
import { JobCardService } from '../production/job-card.service';
import { StockLedgerService } from '../stock/stock-ledger.service';
import { OR } from '../sales/order-flow-hooks';

/** The reason its postings give (one per order, under the idempotency key FG-OPENING:<order>) */
export const FG_OPENING_REASON = 'Opening finished goods: made by a job moved from the current app, still to dispatch';

/**
 * Opening finished goods stock for the jobs the move brought finished (manufacturing F7; the current app kept no
 * finished goods stock): per order still open for dispatch (complete), what its moved jobs produced less what was
 * dispatched, into its plant's finished goods store as the order's usable stock, batch the moved job's number, at no
 * value (the current app costed nothing). Once per order: run again, it posts nothing more. A job of the rebuilt flow
 * (one with a Production Receipt) brings its own pieces in and is never counted here
 */
@Injectable()
export class FinishedGoodsOpeningService {
  constructor(
    private readonly cards: JobCardService,
    private readonly org: OrgService,
    private readonly items: ItemsService,
    private readonly ledger: StockLedgerService,
  ) {}

  async openMoved(ctx: Ctx) {
    const orders = (await ctx.tx.execute<{ id: string; number: string; plant_id: string; product_id: string; product_name: string; product_status: number }>(sql`
      select o.id, d.number, o.plant_id, p.id as product_id, p.name as product_name, p.status as product_status
      from orders_received o join documents d on d.id = o.id join products p on p.id = o.product_id
      where d.status = 'complete' and exists (
        select 1 from sales_order_bookings s join document_links l on l.from_id = s.id and l.relation = 'produced_as'
        join documents jd on jd.id = l.to_id and jd.doc_type = 'JC' and jd.status = 'completed'
        where s.order_id = o.id and not exists (select 1 from production_receipts r where r.card_id = jd.id))
      order by d.number`)).rows;
    if (!orders.length) return { posted: [] as { orderNumber: string; quantity: number; materialDocId: string }[] };
    // Only finished jobs: what a job still running makes comes in through its own receipts
    const production = await this.cards.productionOf(ctx, orders.map((o) => o.id), ['completed']);
    const went = new Map((await ctx.tx.execute<{ order_id: string; qty: number }>(sql`
      select l.order_id, sum(l.quantity)::int as qty from dispatch_lines l join documents d on d.id = l.dispatch_id
      where d.status = 'dispatched' and l.order_id in ${orders.map((o) => o.id)} group by l.order_id`)).rows.map((r) => [r.order_id, r.qty]));
    const moved = new Set((await ctx.tx.execute<{ number: string }>(sql`
      select d.number from documents d where d.doc_type = 'JC' and d.status = 'completed' and not exists (select 1 from production_receipts r where r.card_id = d.id)`)).rows.map((r) => r.number));
    const posted: { orderNumber: string; quantity: number; materialDocId: string }[] = [];
    for (const o of orders) {
      const made = production.get(o.id);
      // Only the moved jobs' production (a rebuilt job of the same order brings its own pieces in)
      const cards = (made?.cards ?? []).filter((n) => moved.has(n));
      if (!made || !cards.length || cards.length !== made.cards.length) continue;
      const left = made.total - (went.get(o.id) ?? 0);
      if (left <= 0) continue;
      const fg = (await this.org.manufacturingPlaces(ctx, o.plant_id)).fg;
      const item = await this.items.finishedFor(ctx, { id: o.product_id, name: o.product_name, status: o.product_status });
      const doc = await this.ledger.post(ctx, {
        idempotencyKey: `FG-OPENING:${o.id}`, reason: `${FG_OPENING_REASON} (${o.number}: ${cards.join(', ')})`,
        // An order is one line: its pieces' source is the order
        lines: [{ movementType: 'production_receipt', itemId: item.id, storageLocationId: fg.id, stockType: 'unrestricted', specialStock: 'order', specialRef: o.id, batch: cards[cards.length - 1], quantity: left, rate: 0, source: { docType: OR, lineId: o.id } }],
      }, { fromDocument: true });
      posted.push({ orderNumber: o.number, quantity: left, materialDocId: doc.id });
    }
    return { posted };
  }
}
