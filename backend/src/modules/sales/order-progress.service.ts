import { Injectable } from '@nestjs/common';
import { and, asc, eq, inArray, isNotNull, sql } from 'drizzle-orm';
import { DocumentService } from '../../core/documents/documents.service';
import { ProgressDifference, ProgressProvider } from '../../core/progress/progress-queue.service';
import { Ctx } from '../../db/db.service';
import { customerPos, documents, ordersReceived } from '../../db/schema';
import { cpoStatusOf, percentOf, ROLLED_UP } from './domain/holds';

/** The lifecycle action that moves a Customer PO to each rolled-up status (To Deliver ⇄ Completed) */
export const CPO_ROLL_UP_ACTION: Record<string, string> = { accepted: 'follow_none', completed: 'follow_all' };

const BATCH = 500;

/**
 * Orders' and Customer POs' stored delivery progress (report 2026-12-01 items 17 and 19; ERPNext: Sales Order Item
 * delivered_qty, Sales Order per_delivered and its To Deliver / Completed status). An Order: what was delivered of it
 * (dispatched challans less posted customer returns) and that as a % of its quantity. A Customer PO: over its live
 * Orders, each up to what it orders; its status follows them (To Deliver → Completed, back when an Order opens again),
 * never once it is a draft (received), closed or cancelled. Kept by the progress queue
 */
@Injectable()
export class OrderProgressService {
  constructor(private readonly docs: DocumentService) {}

  /** What each order's dispatches and returns give now */
  async computeOrders(ctx: Ctx, orderIds: string[]) {
    if (!orderIds.length) return new Map<string, { deliveredQty: number; perDelivered: number }>();
    const rows = (await ctx.tx.execute<{ id: string; quantity: number; q: string }>(sql`
      select o.id, o.quantity,
        coalesce((select sum(dl.quantity) from dispatch_lines dl join documents d on d.id = dl.dispatch_id where dl.order_id = o.id and d.status = 'dispatched'), 0)
        - coalesce((select sum(rl.quantity) from customer_return_lines rl join documents d on d.id = rl.return_id where rl.order_id = o.id and d.status = 'posted'), 0) as q
      from orders_received o where o.id in ${orderIds}`)).rows;
    return new Map(rows.map((r) => {
      const q = Math.max(0, Number(r.q));
      return [r.id, { deliveredQty: q, perDelivered: percentOf(q, Number(r.quantity)) }];
    }));
  }

  /** What each Customer PO's live Orders give now: its % and the status it rolls up to (null: as it is) */
  async computeCpos(ctx: Ctx, cpoIds: string[]) {
    const out = new Map<string, { perDelivered: number; status: string | null }>();
    if (!cpoIds.length) return out;
    const orders = await ctx.tx.select({ cpoId: ordersReceived.customerPoId, quantity: ordersReceived.quantity, deliveredQty: ordersReceived.deliveredQty, status: documents.status })
      .from(ordersReceived).innerJoin(documents, eq(documents.id, ordersReceived.id)).where(inArray(ordersReceived.customerPoId, cpoIds));
    for (const id of cpoIds) {
      const mine = orders.filter((o) => o.cpoId === id);
      const live = mine.filter((o) => o.status !== 'cancelled');
      const whole = live.reduce((t, o) => t + o.quantity, 0);
      out.set(id, { perDelivered: percentOf(live.reduce((t, o) => t + Math.min(o.deliveredQty, o.quantity), 0), whole), status: cpoStatusOf(mine) });
    }
    return out;
  }

  /** The Orders' figures stored; their Customer POs rolled up after */
  async refreshOrders(ctx: Ctx, orderIds: string[]) {
    const cpos = new Set<string>();
    for (let i = 0; i < orderIds.length; i += BATCH) {
      const part = orderIds.slice(i, i + BATCH);
      const worked = await this.computeOrders(ctx, part);
      const stored = await ctx.tx.select({ id: ordersReceived.id, deliveredQty: ordersReceived.deliveredQty, perDelivered: ordersReceived.perDelivered, cpoId: ordersReceived.customerPoId })
        .from(ordersReceived).where(inArray(ordersReceived.id, part));
      for (const s of stored) {
        if (s.cpoId) cpos.add(s.cpoId);
        const w = worked.get(s.id);
        if (!w || (w.deliveredQty === s.deliveredQty && w.perDelivered === Number(s.perDelivered))) continue;
        await ctx.tx.update(ordersReceived).set({ deliveredQty: w.deliveredQty, perDelivered: String(w.perDelivered) }).where(eq(ordersReceived.id, s.id));
      }
    }
    await this.refreshCpos(ctx, [...cpos]);
  }

  /** The Customer POs' figures stored and their status moved as their Orders stand (recorded in their history) */
  async refreshCpos(ctx: Ctx, cpoIds: string[]) {
    for (let i = 0; i < cpoIds.length; i += BATCH) {
      const part = cpoIds.slice(i, i + BATCH);
      const worked = await this.computeCpos(ctx, part);
      const stored = await ctx.tx.select({ id: customerPos.id, perDelivered: customerPos.perDelivered, status: documents.status }).from(customerPos)
        .innerJoin(documents, eq(documents.id, customerPos.id)).where(inArray(customerPos.id, part));
      for (const s of stored) {
        const w = worked.get(s.id);
        if (!w) continue;
        if (w.perDelivered !== Number(s.perDelivered)) await ctx.tx.update(customerPos).set({ perDelivered: String(w.perDelivered) }).where(eq(customerPos.id, s.id));
        if (w.status && ROLLED_UP.includes(s.status) && w.status !== s.status) {
          const why = w.status === 'completed' ? 'Every Order on it is closed (delivered or closed short)' : 'An Order on it is open again';
          await this.docs.transition(ctx, { id: s.id, action: CPO_ROLL_UP_ACTION[w.status], reason: why });
        }
      }
    }
  }

  readonly orders: ProgressProvider = {
    refresh: (ctx, ids) => this.refreshOrders(ctx, ids),
    differences: async (ctx) => {
      const out: ProgressDifference[] = [];
      const all = await ctx.tx.select({ id: ordersReceived.id, number: documents.number, deliveredQty: ordersReceived.deliveredQty, perDelivered: ordersReceived.perDelivered })
        .from(ordersReceived).innerJoin(documents, eq(documents.id, ordersReceived.id)).orderBy(asc(ordersReceived.createdAt));
      for (let i = 0; i < all.length; i += BATCH) {
        const part = all.slice(i, i + BATCH);
        const worked = await this.computeOrders(ctx, part.map((o) => o.id));
        for (const s of part) {
          const w = worked.get(s.id);
          if (!w) continue;
          if (w.deliveredQty !== s.deliveredQty) out.push({ kind: 'order', id: s.id, label: s.number ?? 'Order', field: 'deliveredQty', stored: s.deliveredQty, worked: w.deliveredQty });
          if (w.perDelivered !== Number(s.perDelivered)) out.push({ kind: 'order', id: s.id, label: s.number ?? 'Order', field: 'perDelivered', stored: Number(s.perDelivered), worked: w.perDelivered });
        }
      }
      return out;
    },
  };

  readonly cpos: ProgressProvider = {
    refresh: (ctx, ids) => this.refreshCpos(ctx, ids),
    differences: async (ctx) => {
      const out: ProgressDifference[] = [];
      const all = await ctx.tx.select({ id: customerPos.id, number: documents.number, perDelivered: customerPos.perDelivered, status: documents.status })
        .from(customerPos).innerJoin(documents, eq(documents.id, customerPos.id)).where(and(isNotNull(documents.id))).orderBy(asc(customerPos.createdAt));
      for (let i = 0; i < all.length; i += BATCH) {
        const part = all.slice(i, i + BATCH);
        const worked = await this.computeCpos(ctx, part.map((c) => c.id));
        for (const s of part) {
          const w = worked.get(s.id);
          if (!w) continue;
          if (w.perDelivered !== Number(s.perDelivered)) out.push({ kind: 'cpo', id: s.id, label: s.number ?? 'Customer PO', field: 'perDelivered', stored: Number(s.perDelivered), worked: w.perDelivered });
          if (w.status && ROLLED_UP.includes(s.status) && w.status !== s.status) out.push({ kind: 'cpo', id: s.id, label: s.number ?? 'Customer PO', field: 'status', stored: s.status, worked: w.status });
        }
      }
      return out;
    },
  };
}
