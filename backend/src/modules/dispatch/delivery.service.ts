import { Injectable } from '@nestjs/common';
import { and, asc, eq, inArray, sql } from 'drizzle-orm';
import { AuditService } from '../../core/audit/audit.service';
import { MIN_REASON } from '../../core/documents/lifecycle';
import { DomainError } from '../../core/domain-error';
import { SettingsService } from '../../core/settings/settings.service';
import { dateOf, optionalText, textOf } from '../../common/fields';
import { fromLocalDateTime, localToday, toLocalDateTime } from '../../common/local-dates';
import type { Ctx } from '../../db/db.service';
import { companies, customerReturnLines, dispatches, dispatchLines, documents, plants, users } from '../../db/schema';
import { DispatchService, DSP } from './dispatch.service';

/** Short pieces (missing on delivery) count as still to dispatch on their order (true) or the order is settled as it is (false) */
export const SHORT_DELIVERY_OWED = 'dispatch.short_delivery_owed';

export interface DeliveryInput {
  /** When the customer had it: a local date-time (YYYY-MM-DDTHH:mm) or a date; none: now */
  deliveredAt?: unknown;
  receivedBy?: unknown;
  note?: unknown;
  /** Per line: pieces that came damaged, pieces short (missing); lines not given: all arrived well */
  lines?: { lineId?: string; damaged?: unknown; short?: unknown }[];
}

const count = (value: unknown, what: string): number => {
  if (value === undefined || value === null || value === '') return 0;
  const n = Number(value);
  if (!Number.isInteger(n) || n < 0) throw new DomainError(`${what}: a whole number of pieces, 0 or more`, 422);
  return n;
};

/**
 * Proof of delivery and the invoice reference (owner 2026-12-21, plan.txt steps 37-38). A dispatch went once (its stock
 * left the finished goods store on Dispatch); here it is said to have arrived: when, who received it, the pieces that
 * came damaged or short. Short pieces are still owed on their order (setting dispatch.short_delivery_owed: the order
 * opens for dispatch again); damaged ones stay the customer's until a Customer Return brings them back. The invoice is
 * the accounts software's: its number and date are kept here. Nothing is made by itself; a delivery confirmed by
 * mistake is undone with a reason
 */
@Injectable()
export class DeliveryService {
  constructor(private readonly dispatches: DispatchService, private readonly audit: AuditService, private readonly settings: SettingsService) {}

  private async head(ctx: Ctx, id: string) {
    await ctx.tx.execute(sql`select id from dispatches where id = ${id} for update`);
    const d = await this.dispatches.get(ctx, id);
    const [org] = await ctx.tx.select({ companyId: plants.companyId, timeZone: companies.timeZone }).from(plants).innerJoin(companies, eq(companies.id, plants.companyId)).where(eq(plants.id, d.plantId)).limit(1);
    return { d, companyId: org.companyId, timeZone: org.timeZone };
  }

  /** What came back of each line (posted Customer Returns) */
  private async backOf(ctx: Ctx, lineIds: string[]) {
    if (!lineIds.length) return new Map<string, number>();
    const rows = await ctx.tx.select({ lineId: customerReturnLines.dispatchLineId, q: sql<number>`sum(${customerReturnLines.quantity})::int` })
      .from(customerReturnLines).innerJoin(documents, eq(documents.id, customerReturnLines.returnId))
      .where(and(inArray(customerReturnLines.dispatchLineId, lineIds), eq(documents.status, 'posted'))).groupBy(customerReturnLines.dispatchLineId);
    return new Map(rows.map((r) => [r.lineId as string, Number(r.q)]));
  }

  /** The dispatch's invoice and delivery, each line with what went, came damaged or short, and came back */
  async get(ctx: Ctx, id: string) {
    const d = await this.dispatches.get(ctx, id);
    const [org] = await ctx.tx.select({ companyId: plants.companyId, timeZone: companies.timeZone }).from(plants).innerJoin(companies, eq(companies.id, plants.companyId)).where(eq(plants.id, d.plantId)).limit(1);
    const lines = await ctx.tx.select({ id: dispatchLines.id, damaged: dispatchLines.damagedQty, short: dispatchLines.shortQty, owed: dispatchLines.shortOwed }).from(dispatchLines).where(eq(dispatchLines.dispatchId, id)).orderBy(asc(dispatchLines.lineNo));
    const back = await this.backOf(ctx, lines.map((l) => l.id));
    const [by] = d.deliveryConfirmedBy ? await ctx.tx.select({ name: users.name }).from(users).where(eq(users.id, d.deliveryConfirmedBy)).limit(1) : [];
    const owedNow = (await this.settings.get<boolean>(ctx, SHORT_DELIVERY_OWED, { companyId: org.companyId, plantId: d.plantId })).value !== false;
    return {
      id: d.id, number: d.number, status: d.status, challanNo: d.challanNo, challanDate: d.challanDate, clientName: d.clientName, dispatchedAt: d.dispatchedAt,
      invoiceNo: d.invoiceNo, invoiceDate: d.invoiceDate,
      delivered: d.deliveredAt ? {
        at: d.deliveredAt, atLocal: toLocalDateTime(d.deliveredAt, org.timeZone), receivedBy: d.receivedBy, note: d.deliveryNote,
        confirmedBy: by?.name ?? null, confirmedAt: d.deliveryConfirmedAt,
      } : null,
      shortOwed: owedNow,
      today: localToday(org.timeZone),
      lines: d.lines.map((l) => {
        const own = lines.find((x) => x.id === l.id);
        const damaged = own?.damaged ?? 0;
        const short = own?.short ?? 0;
        return {
          id: l.id, lineNo: l.lineNo, orderNo: l.orderNo, sobNo: l.sobNo, productName: l.productName, batchNo: l.batchNo, sent: l.dispatchQty,
          damaged, short, delivered: l.dispatchQty - damaged - short, shortOwed: own?.owed ?? false, returned: back.get(l.id) ?? 0,
        };
      }),
    };
  }

  /** The invoice number and date (typed from the accounts software); empty clears them. A draft or a dispatched one */
  async setInvoice(ctx: Ctx, id: string, input: { invoiceNo?: unknown; invoiceDate?: unknown }) {
    const { d } = await this.head(ctx, id);
    if (d.status === 'cancelled') throw new DomainError(`${d.number} is cancelled: its invoice is not kept`, 409);
    const invoiceNo = optionalText(input.invoiceNo, 'Invoice number', 60);
    const invoiceDate = invoiceNo ? dateOf(input.invoiceDate, 'Invoice date') : null;
    if (invoiceDate && invoiceDate < d.challanDate) throw new DomainError(`The invoice date is on or after the challan's (${d.challanDate})`, 422);
    const changes = [
      ...(invoiceNo !== (d.invoiceNo ?? null) ? [{ field: 'invoiceNo', from: d.invoiceNo ?? null, to: invoiceNo }] : []),
      ...(invoiceDate !== (d.invoiceDate ?? null) ? [{ field: 'invoiceDate', from: d.invoiceDate ?? null, to: invoiceDate }] : []),
    ];
    if (!changes.length) return this.get(ctx, id);
    await ctx.tx.update(dispatches).set({ invoiceNo, invoiceDate, updatedAt: new Date() }).where(eq(dispatches.id, id));
    await this.audit.record(ctx, { docType: DSP, docId: id, action: 'update', changes });
    return this.get(ctx, id);
  }

  /**
   * Delivered: a dispatched one, once. When (not before it was dispatched, not in the future), who received it, and per
   * line the pieces damaged and short (with a note saying what happened). Its orders follow the short pieces when they
   * are owed
   */
  async confirm(ctx: Ctx, id: string, input: DeliveryInput) {
    const { d, companyId, timeZone } = await this.head(ctx, id);
    if (d.status !== 'dispatched') throw new DomainError(`${d.number} is ${d.status}: only a dispatched one is delivered`, 409);
    if (d.deliveredAt) throw new DomainError(`${d.number} was delivered already (${toLocalDateTime(d.deliveredAt, timeZone).replace('T', ' ')}): undo its delivery to change it`, 409);
    const raw = textOf(input.deliveredAt);
    const at = !raw ? new Date() : /^\d{4}-\d{2}-\d{2}$/.test(raw) ? fromLocalDateTime(`${raw}T12:00`, timeZone) : fromLocalDateTime(raw.slice(0, 16), timeZone);
    if (!at || Number.isNaN(at.getTime())) throw new DomainError('Delivered on: a date and time', 422);
    if (at.getTime() > Date.now() + 5 * 60_000) throw new DomainError('Delivered on: not in the future', 422);
    if (d.dispatchedAt && at.getTime() < new Date(d.dispatchedAt).getTime() - 60_000) throw new DomainError(`Delivered on: not before it was dispatched (${toLocalDateTime(new Date(d.dispatchedAt), timeZone).replace('T', ' ')})`, 422);
    const receivedBy = optionalText(input.receivedBy, 'Received by', 120);
    if (!receivedBy) throw new DomainError('Who received it? (Received by)', 422);
    const note = optionalText(input.note, 'Note', 2000);
    const back = await this.backOf(ctx, d.lines.map((l) => l.id));
    const given = Array.isArray(input.lines) ? input.lines : [];
    for (const g of given) if (!d.lines.some((l) => l.id === g.lineId)) throw new DomainError('A line is not one of this dispatch\'s', 422);
    const figures = d.lines.map((l) => {
      const g = given.find((x) => x.lineId === l.id);
      const what = `${l.productName}${l.batchNo ? ` (${l.batchNo})` : ''}`;
      const damaged = count(g?.damaged, `${what}: damaged`);
      const short = count(g?.short, `${what}: short`);
      if (damaged + short > l.dispatchQty) throw new DomainError(`${what}: ${damaged} damaged and ${short} short are more than the ${l.dispatchQty} sent`, 422);
      const returned = back.get(l.id) ?? 0;
      if (short + returned > l.dispatchQty) throw new DomainError(`${what}: ${returned} came back on a Customer Return already, so at most ${l.dispatchQty - returned} can be short`, 422);
      return { line: l, damaged, short };
    });
    if (figures.some((f) => f.damaged || f.short) && !note) throw new DomainError('Pieces came damaged or short: say what happened (Note)', 422);
    const owed = (await this.settings.get<boolean>(ctx, SHORT_DELIVERY_OWED, { companyId, plantId: d.plantId })).value !== false;
    for (const f of figures) await ctx.tx.update(dispatchLines).set({ damagedQty: f.damaged, shortQty: f.short, shortOwed: owed && f.short > 0 }).where(eq(dispatchLines.id, f.line.id));
    await ctx.tx.update(dispatches).set({ deliveredAt: at, receivedBy, deliveryNote: note, deliveryConfirmedBy: ctx.userId, deliveryConfirmedAt: new Date(), updatedAt: new Date() }).where(eq(dispatches.id, id));
    const words = figures.filter((f) => f.damaged || f.short).map((f) => `${f.line.productName}: ${[f.damaged ? `${f.damaged} damaged` : '', f.short ? `${f.short} short` : ''].filter(Boolean).join(', ')}`);
    await this.audit.record(ctx, {
      docType: DSP, docId: id, action: 'event', kind: 'delivered',
      changes: [{ field: 'delivered', from: null, to: `${toLocalDateTime(at, timeZone).replace('T', ' ')}, received by ${receivedBy}${words.length ? `; ${words.join('; ')}` : ''}` }],
      reason: note,
    });
    const shortOrders = [...new Set(figures.filter((f) => f.short && owed).map((f) => f.line.orderId))];
    if (shortOrders.length) await this.dispatches.settleOrders(ctx, shortOrders, `${d.number}: pieces short on delivery`);
    return this.get(ctx, id);
  }

  /** A delivery confirmed by mistake (or with wrong figures) undone with a reason: its short pieces no longer owed */
  async undo(ctx: Ctx, id: string, reason: unknown) {
    const why = textOf(reason);
    if (why.length < MIN_REASON) throw new DomainError(`Say why its delivery is undone (at least ${MIN_REASON} characters)`, 422);
    const { d } = await this.head(ctx, id);
    if (!d.deliveredAt) throw new DomainError(`${d.number} is not delivered yet`, 409);
    const owedOrders = (await ctx.tx.select({ orderId: dispatchLines.orderId }).from(dispatchLines).where(and(eq(dispatchLines.dispatchId, id), eq(dispatchLines.shortOwed, true)))).map((r) => r.orderId);
    await ctx.tx.update(dispatchLines).set({ damagedQty: 0, shortQty: 0, shortOwed: false }).where(eq(dispatchLines.dispatchId, id));
    await ctx.tx.update(dispatches).set({ deliveredAt: null, receivedBy: null, deliveryNote: null, deliveryConfirmedBy: null, deliveryConfirmedAt: null, updatedAt: new Date() }).where(eq(dispatches.id, id));
    await this.audit.record(ctx, { docType: DSP, docId: id, action: 'event', kind: 'delivery_undone', changes: [{ field: 'delivered', from: 'delivered', to: null }], reason: why });
    if (owedOrders.length) await this.dispatches.settleOrders(ctx, [...new Set(owedOrders)], `${d.number}: its delivery undone`);
    return this.get(ctx, id);
  }
}
