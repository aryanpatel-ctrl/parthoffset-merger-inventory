import { Injectable } from '@nestjs/common';
import { cpoStatusWord } from '../sales/domain/holds';
import { sortSql } from '../../common/list-sort';
import { sql } from 'drizzle-orm';
import { likeText } from '../../common/like';
import { DataScope, inScope } from '../../core/authz/data-scope';
import { Ctx } from '../../db/db.service';
import { ProductProgressService } from './product-progress.service';

/**
 * status (ERPNext's Sales Order words on screen, owner 2026-12-01): received (Draft: to accept), accepted (To Deliver),
 * completed, closed, on_hold (On Hold), cancelled; none: every PO with something live (as before)
 */
export interface CustomerPoQuery { q?: string; page?: number; limit?: number; status?: string; sort?: string }
export const CPO_TABS = ['received', 'accepted', 'completed', 'on_hold', 'closed', 'cancelled'] as const;
const STATUS_TABS = ['received', 'accepted', 'completed', 'closed'];

/**
 * The Customer POs list: each PO with its lines and their Orders, for reading. One PO can hold many products and artworks,
 * each its own Order, SOB and Job Sheet row, and it is not one job or Job Card. A cancelled Order stays out of the
 * totals; an Order with no PO number is only on the Orders list. Stages come from Product-Wise Progress, so there is one
 * calculation of them.
 */
@Injectable()
export class CustomerPoService {
  constructor(private readonly progress: ProductProgressService) {}

  /**
   * The POs of a tab. None (all): a PO with something live, a line not yet ordered or an Order not cancelled. Cancelled:
   * the PO cancelled. Received / accepted: that status and something live
   */
  private statusWhere(status?: string) {
    const live = sql`d.status <> 'cancelled' and exists (select 1 from customer_po_lines l left join documents od on od.id = l.order_id where l.po_id = cp.id and (l.order_id is null or od.status <> 'cancelled'))`;
    if (status === 'cancelled') return sql`d.status = 'cancelled'`;
    // A held one is On Hold, not Draft or To Deliver (ERPNext: one status)
    if (status === 'received' || status === 'accepted') return sql`d.status = ${status} and cp.held_at is null and ${live}`;
    if (status && STATUS_TABS.includes(status)) return sql`d.status = ${status} and ${live}`;
    if (status === 'on_hold') return sql`cp.held_at is not null and d.status in ('received', 'accepted') and ${live}`;
    return live;
  }

  /** The tabs' counts (the same search and scope): to accept, accepted, cancelled; total: every live PO */
  async counts(ctx: Ctx, query: { q?: string }, scope: DataScope) {
    const words = query.q?.trim();
    const allowed = inScope(scope, sql`cp.company_id`, sql`cp.plant_id`) ?? sql`true`;
    const found = this.searchWhere(words);
    const from = sql`customer_pos cp join documents d on d.id = cp.id join clients c on c.id = cp.client_id`;
    const n = async (status?: string) => (await ctx.tx.execute<{ n: number }>(sql`select count(*)::int as n from ${from} where ${this.statusWhere(status)} and ${allowed} ${found}`)).rows[0].n;
    const byStatus = Object.fromEntries(await Promise.all(CPO_TABS.map(async (t) => [t, await n(t)] as const)));
    return { total: await n(), byStatus };
  }

  private searchWhere(words: string | undefined) {
    return words ? sql`and (cp.po_no ilike ${likeText(words)} or d.number ilike ${likeText(words)} or c.name ilike ${likeText(words)} or exists (
      select 1 from customer_po_lines l join products p on p.id = l.product_id left join documents od on od.id = l.order_id where l.po_id = cp.id and (p.name ilike ${likeText(words)} or od.number ilike ${likeText(words)})))` : sql``;
  }

  async list(ctx: Ctx, query: CustomerPoQuery, scope: DataScope) {
    const limit = Math.min(Math.max(query.limit ?? 20, 1), 100);
    const page = Math.max(query.page ?? 1, 1);
    const words = query.q?.trim();
    const allowed = inScope(scope, sql`cp.company_id`, sql`cp.plant_id`) ?? sql`true`;
    const live = this.statusWhere(query.status);
    const found = this.searchWhere(words);
    const from = sql`customer_pos cp join documents d on d.id = cp.id join clients c on c.id = cp.client_id`;
    const totalRes = await ctx.tx.execute<{ n: number }>(sql`select count(*)::int as n from ${from} where ${live} and ${allowed} ${found}`);
    const total = totalRes.rows[0].n;
    const pagination = { total, page, limit, totalPages: Math.ceil(total / limit) };
    const heads = await ctx.tx.execute<{ id: string; number: string; status: string; client_id: string; client_name: string; po_no: string; po_date: string | null; requested_delivery: string | null; per_delivered: string; held_at: Date | null; hold_reason: string | null }>(sql`
      select cp.id, d.number, d.status, cp.client_id, c.name as client_name, cp.po_no, cp.po_date::text as po_date, cp.requested_delivery::text as requested_delivery,
        cp.per_delivered, cp.held_at, cp.hold_reason
      from ${from} where ${live} and ${allowed} ${found} order by ${sortSql(query.sort, { number: sql`d.number`, client: sql`c.name`, poNo: sql`cp.po_no`, poDate: sql`cp.po_date`, status: sql`d.status`, delivery: sql`cp.requested_delivery` }, [sql`cp.created_at desc`, sql`d.number desc`])}
      limit ${limit} offset ${(page - 1) * limit}`);
    if (!heads.rows.length) return { data: [], pagination };
    const ids = heads.rows.map((h) => h.id);
    const rows = await ctx.tx.execute<{
      po_id: string; line_no: number; product_name: string; product_code: string; line_quantity: number; line_rate: string | null; delivery_date: string | null; id: string | null; number: string | null; status: string | null; quantity: number | null; rate: string | null; artwork_number: string | null; order_po_date: string | null;
    }>(sql`
      select l.po_id, l.line_no, p.name as product_name, p.code as product_code, l.quantity as line_quantity, l.rate::text as line_rate, l.delivery_date::text as delivery_date,
             o.id, od.number, od.status, o.quantity, o.rate::text as rate, o.artwork_number, o.po_date::text as order_po_date
      from customer_po_lines l join products p on p.id = l.product_id left join orders_received o on o.id = l.order_id left join documents od on od.id = o.id
      where l.po_id in ${ids} order by l.po_id, l.line_no`);
    const liveIds = rows.rows.filter((r) => r.id && r.status !== 'cancelled').map((r) => r.id as string);
    const stages = await this.progress.stagesOf(ctx, liveIds);
    const data = heads.rows.map((h) => {
      const lines = rows.rows.filter((r) => r.po_id === h.id).map((r) => {
        const quantity = r.quantity ?? r.line_quantity;
        const rateText = r.id ? r.rate : r.line_rate;
        const rate = rateText === null ? null : Number(rateText);
        return {
          id: r.id, number: r.number, status: r.status ?? 'not_ordered', productName: r.product_name, productCode: r.product_code, quantity, rate, value: rate === null ? null : Math.round(rate * quantity * 100) / 100, artworkNumber: r.artwork_number, deliveryDate: r.delivery_date,
          poDate: r.order_po_date, ...((r.id && stages.get(r.id)) || { stage: null, step: null, done: false, timing: null, dueOn: r.delivery_date ?? h.requested_delivery }),
        };
      });
      const counted = lines.filter((l) => l.status !== 'cancelled');
      const dates = [...new Set([h.po_date, ...counted.map((l) => l.poDate)].filter((d): d is string => !!d))].sort();
      return {
        id: h.id, number: h.number, status: h.status, statusWord: cpoStatusWord(h.status, h.held_at), perDelivered: Number(h.per_delivered), onHold: !!h.held_at, heldAt: h.held_at, holdReason: h.hold_reason, clientId: h.client_id, clientName: h.client_name, poNo: h.po_no, poDate: h.po_date ?? dates[0] ?? null, datesDiffer: dates.length > 1, requestedDelivery: h.requested_delivery,
        products: counted.length, totalQuantity: counted.reduce((t, l) => t + l.quantity, 0), totalValue: Math.round(counted.reduce((t, l) => t + (l.value ?? 0), 0) * 100) / 100, unpriced: counted.filter((l) => l.value === null).length,
        firstDueOn: counted.map((l) => l.dueOn ?? l.deliveryDate ?? h.requested_delivery).filter((d): d is string => !!d).sort()[0] ?? h.requested_delivery ?? null, orders: lines,
      };
    });
    return { data, pagination };
  }
}
