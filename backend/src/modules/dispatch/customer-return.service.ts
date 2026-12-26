import { randomUUID } from 'node:crypto';
import { Injectable } from '@nestjs/common';
import { and, asc, eq, inArray, sql } from 'drizzle-orm';
import { qualified } from '../../db/sql-helpers';
import { DocumentService } from '../../core/documents/documents.service';
import { MIN_REASON } from '../../core/documents/lifecycle';
import { DomainError } from '../../core/domain-error';
import { OrgService } from '../../core/org/org.service';
import { localToday } from '../../common/local-dates';
import type { Ctx } from '../../db/db.service';
import { companies, customerReturnLines, customerReturns, dispatchLines, documents, plants } from '../../db/schema';
import { activeReasonsOf, reasonCodeSql, reasonIdOf, reasonLabelSql } from '../masters/reason-views';
import { LineSource, StockLedgerService } from '../stock/stock-ledger.service';
import { DispatchService } from './dispatch.service';

/** The Customer Return's document type */
export const CRT = 'CRT';

export interface CustomerReturnInput { returnDate?: string | null; reasonCode?: string | null; note?: string | null; lines?: { lineId?: string; quantity?: number }[] }

/**
 * Customer Returns (owner 2026-11-22, the ERPNext check of dispatch: a Delivery Note's sales return; SAP 651): pieces
 * a customer sent back against a dispatch, line by line (never more than the line sent, less what came back before),
 * with a reason (Reasons master, kind customer_return). They come into the plant's quarantine as their order's blocked
 * stock, in the batches they left in (the latest first), at the value they left with; from there they are released to
 * usable, reworked or written off (Manufacturing › Rejected Goods: FgDecisionService). The order's dispatched figure counts them back: a closed order
 * opens for dispatch again. Cancelled with a reason while the pieces are still there (the order follows again)
 */
@Injectable()
export class CustomerReturnService {
  constructor(private readonly docs: DocumentService, private readonly ledger: StockLedgerService, private readonly dispatches: DispatchService, private readonly org: OrgService) {}

  /** What each line of a dispatched dispatch sent, and what came back of it so far */
  async returnable(ctx: Ctx, dispatchId: string) {
    const d = await this.dispatches.get(ctx, dispatchId);
    const back = await this.backOf(ctx, d.lines.map((l) => l.id));
    return {
      dispatch: { id: d.id, number: d.number, status: d.status, challanNo: d.challanNo, clientName: d.clientName, plantId: d.plantId },
      lines: d.lines.map((l) => ({ lineId: l.id, lineNo: l.lineNo, orderId: l.orderId, orderNo: l.orderNo, productName: l.productName, batchNo: l.batchNo, sent: l.dispatchQty, short: l.shortQty, returned: back.get(l.id) ?? 0, returnable: Math.max(0, l.dispatchQty - l.shortQty - (back.get(l.id) ?? 0)) })),
      returns: await this.ofDispatch(ctx, dispatchId),
    };
  }

  /** What came back of each dispatch line (posted returns) */
  private async backOf(ctx: Ctx, lineIds: string[]) {
    if (!lineIds.length) return new Map<string, number>();
    const rows = await ctx.tx.select({ lineId: customerReturnLines.dispatchLineId, q: sql<number>`sum(${customerReturnLines.quantity})::int` })
      .from(customerReturnLines).innerJoin(documents, eq(documents.id, customerReturnLines.returnId))
      .where(and(inArray(customerReturnLines.dispatchLineId, lineIds), eq(documents.status, 'posted'))).groupBy(customerReturnLines.dispatchLineId);
    return new Map(rows.map((r) => [r.lineId, Number(r.q)]));
  }

  /** A return against the dispatch: { returnDate?, reasonCode, note?, lines: [{ lineId, quantity }] } */
  async create(ctx: Ctx, dispatchId: string, input: CustomerReturnInput) {
    await ctx.tx.execute(sql`select id from dispatches where id = ${dispatchId} for update`);
    const d = await this.dispatches.get(ctx, dispatchId);
    if (d.status !== 'dispatched') throw new DomainError(`${d.number} is ${d.status}: pieces come back only against a dispatch that went out`, 409);
    const [plant] = await ctx.tx.select({ companyId: plants.companyId, timeZone: companies.timeZone }).from(plants).innerJoin(companies, eq(companies.id, plants.companyId)).where(eq(plants.id, d.plantId)).limit(1);
    const today = localToday(plant.timeZone);
    const returnDate = String(input.returnDate || today).slice(0, 10);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(returnDate) || returnDate > today || returnDate < d.challanDate) throw new DomainError(`The return date is between the challan (${d.challanDate}) and today`, 422);
    const allowed = await activeReasonsOf(ctx, 'customer_return');
    const asked = String(input.reasonCode ?? '').trim().toLowerCase();
    const reason = allowed.find((r) => r.code === asked || r.label.toLowerCase() === asked);
    if (!reason) throw new DomainError(`Why did the pieces come back? (one of: ${allowed.map((r) => r.label).join(', ')}; Master › Reasons › Customer return)`, 422);
    const note = String(input.note ?? '').trim() || null;
    if (reason.needsNote && !note) throw new DomainError(`Say what the ${reason.label.toLowerCase()} is (a note)`, 422);

    const back = await this.backOf(ctx, d.lines.map((l) => l.id));
    const wanted = (input.lines ?? []).filter((l) => Number(l?.quantity) > 0);
    if (!wanted.length) throw new DomainError('Enter how many pieces of a line came back', 422);
    const lines = wanted.map((w) => {
      const line = d.lines.find((l) => l.id === w.lineId);
      if (!line) throw new DomainError('That line is not on this dispatch', 422);
      const quantity = Number(w.quantity);
      if (!Number.isInteger(quantity)) throw new DomainError(`Line ${line.lineNo}: pieces are whole`, 422);
      // Pieces short on delivery never reached the customer: they don't come back (proof of delivery, owner 2026-12-21)
      const room = line.dispatchQty - line.shortQty - (back.get(line.id) ?? 0);
      if (quantity > room) throw new DomainError(`Line ${line.lineNo} (${line.orderNo}): at most ${room} can come back (${line.dispatchQty} sent${line.shortQty ? `, ${line.shortQty} short on delivery` : ''}, ${back.get(line.id) ?? 0} back already)`, 422);
      return { line, quantity };
    });
    if (new Set(lines.map((l) => l.line.id)).size !== lines.length) throw new DomainError('A line is given twice', 422);

    // In the batches they left in, at the value they left with (the dispatch's delivery), the latest batch first
    if (!d.materialDocId) throw new DomainError(`${d.number} took nothing out of the finished goods store (it came with the move): its pieces can't come back here`, 409);
    const delivered = (await this.ledger.get(ctx, d.materialDocId)).movements.filter((m) => m.movementType === 'delivery');
    const quarantine = await this.org.quarantineOf(ctx, d.plantId);
    if (!quarantine) throw new DomainError('The plant has no quarantine location for returned goods: set one up first (Organisation)', 409);
    // What earlier returns of this dispatch (still posted) brought back of each batch: never more back of a batch than left in it
    const earlier = (await ctx.tx.execute<{ item_id: string; batch: string; special_ref: string; q: string }>(sql`
      select m.item_id, m.batch, m.special_ref, sum(m.quantity) as q from stock_movements m
      join customer_returns cr on cr.material_doc_id = m.material_doc_id join documents rd on rd.id = cr.id
      where cr.dispatch_id = ${dispatchId} and rd.status = 'posted' and m.movement_type = 'customer_return' and m.quantity > 0
      group by m.item_id, m.batch, m.special_ref`)).rows;
    const already = new Map<string, number>(earlier.map((e) => [`${e.item_id}|${e.batch}|${e.special_ref}`, Number(e.q)]));
    const postings: { movementType: string; itemId: string; storageLocationId: string; batch: string; stockType: 'blocked'; specialStock: 'order'; specialRef: string; quantity: number; rate: number; source: LineSource }[] = [];
    // Each return line's id, known before its posting: the source line of what it brings back
    const returnLineIds = new Map(lines.map(({ line }) => [line.id, randomUUID()]));
    for (const { line, quantity } of lines) {
      let left = quantity;
      const lots = delivered.filter((m) => m.specialRef === line.orderId).sort((a, b) => String(b.batch).localeCompare(String(a.batch)));
      for (const m of lots) {
        if (left <= 0) break;
        const k = `${m.itemId}|${m.batch}|${m.specialRef}`;
        const room = Math.abs(m.quantity) - (already.get(k) ?? 0);
        const take = Math.min(left, room);
        if (take <= 0) continue;
        postings.push({ movementType: 'customer_return', itemId: m.itemId, storageLocationId: quarantine.id, batch: m.batch, stockType: 'blocked', specialStock: 'order', specialRef: line.orderId, quantity: take, rate: Math.abs(m.value) / Math.abs(m.quantity), source: { docType: CRT, lineId: returnLineIds.get(line.id) as string } });
        already.set(k, (already.get(k) ?? 0) + take);
        left -= take;
      }
      if (left > 0) throw new DomainError(`Line ${line.lineNo} (${line.orderNo}): only ${quantity - left} of its delivered pieces can come back`, 422);
    }

    const id = randomUUID();
    const reg = await this.docs.register(ctx, { id, docType: CRT, companyId: plant.companyId, plantId: d.plantId, from: { id: dispatchId, relation: 'returned_as' } });
    const doc = await this.ledger.post(ctx, {
      postingDate: returnDate, reference: { docId: id }, idempotencyKey: `CRT:${id}:in`, reason: `${reg.label}: back from ${d.clientName} on ${d.number} (${reason.label}${note ? `: ${note}` : ''})`, lines: postings,
    } as never, { fromDocument: true });
    await ctx.tx.insert(customerReturns).values({ id, tenantId: ctx.tenantId, companyId: plant.companyId, plantId: d.plantId, dispatchId, returnDate, reasonId: await reasonIdOf(ctx, 'customer_return', reason.code), note, materialDocId: doc.id, createdBy: ctx.userId });
    await ctx.tx.insert(customerReturnLines).values(lines.map(({ line, quantity }) => ({ id: returnLineIds.get(line.id) as string, tenantId: ctx.tenantId, returnId: id, dispatchLineId: line.id, orderId: line.orderId, batchId: line.batchId ?? null, quantity })));
    await this.dispatches.settleOrders(ctx, [...new Set(lines.map((l) => l.line.orderId))], `${reg.label}: pieces back from ${d.clientName}`);
    return this.get(ctx, id);
  }

  /** Cancelled with a reason: its pieces out of quarantine again (refused once they moved on), the orders follow */
  async cancel(ctx: Ctx, id: string, reason: string) {
    const why = String(reason ?? '').trim();
    if (why.length < MIN_REASON) throw new DomainError(`Say why the return is cancelled (at least ${MIN_REASON} characters)`, 422);
    const r = await this.get(ctx, id);
    if (r.status === 'cancelled') throw new DomainError(`${r.number} is already cancelled`, 409);
    if (r.materialDocId) {
      try {
        await this.ledger.reverse(ctx, r.materialDocId, `${r.number} cancelled: ${why}`, { fromDocument: true });
      } catch (e) {
        if (e instanceof DomainError) throw new DomainError(`${r.number} can't be cancelled: its pieces have moved on from quarantine since (${e.message})`, 409);
        throw e;
      }
    }
    await this.docs.transition(ctx, { id, action: 'cancel', reason: why });
    await this.dispatches.settleOrders(ctx, [...new Set(r.lines.map((l) => l.orderId))], `${r.number} cancelled: ${why}`);
    return this.get(ctx, id);
  }

  async get(ctx: Ctx, id: string) {
    const doc = await this.docs.get(ctx, id);
    const [head] = await ctx.tx.select({ r: customerReturns, reasonCode: reasonCodeSql(customerReturns.reasonId), reason: reasonLabelSql(customerReturns.reasonId) })
      .from(customerReturns).where(eq(customerReturns.id, id)).limit(1);
    if (!head) throw new DomainError('Customer Return not found', 404);
    const { r } = head;
    const lines = await ctx.tx.select({ l: customerReturnLines, lineNo: dispatchLines.lineNo, productName: dispatchLines.productName, orderNo: sql<string>`(select number from documents od where od.id = ${qualified(customerReturnLines.orderId)})` })
      .from(customerReturnLines).innerJoin(dispatchLines, eq(dispatchLines.id, customerReturnLines.dispatchLineId)).where(eq(customerReturnLines.returnId, id)).orderBy(asc(customerReturnLines.lineNo));
    const dsp = await this.docs.get(ctx, r.dispatchId);
    return {
      id, number: doc.label, status: doc.status, plantId: r.plantId, dispatch: { id: r.dispatchId, number: dsp.label }, returnDate: r.returnDate, reasonCode: head.reasonCode, reason: head.reason, note: r.note,
      materialDocId: r.materialDocId, at: r.createdAt,
      lines: lines.map(({ l, lineNo, productName, orderNo }) => ({ lineId: l.dispatchLineId, lineNo, orderId: l.orderId, orderNo, productName, quantity: l.quantity })),
      quantity: lines.reduce((t, x) => t + x.l.quantity, 0),
    };
  }

  /** A dispatch's returns, oldest first */
  async ofDispatch(ctx: Ctx, dispatchId: string) {
    const rows = await ctx.tx.select({ id: customerReturns.id }).from(customerReturns).where(eq(customerReturns.dispatchId, dispatchId)).orderBy(asc(customerReturns.createdAt));
    return Promise.all(rows.map((r) => this.get(ctx, r.id)));
  }
}
