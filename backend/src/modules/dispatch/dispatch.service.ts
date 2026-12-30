import { randomUUID } from 'node:crypto';
import { SettingsService } from '../../core/settings/settings.service';
import { groupBy } from '../../common/group-by';
import { likeText } from '../../common/like';
import { Injectable } from '@nestjs/common';
import { and, asc, desc, eq, ilike, inArray, isNull, ne, or, sql } from 'drizzle-orm';
import { qualified } from '../../db/sql-helpers';
import { oneOf, statusesOf } from '../../common/list-filters';
import { paged, parsePaging } from '../../common/paging';
import { AuditService } from '../../core/audit/audit.service';
import { diff } from '../../core/audit/diff';
import { DocumentService } from '../../core/documents/documents.service';
import { DomainError } from '../../core/domain-error';
import { OutboxService } from '../../core/events/outbox.service';
import { Ctx } from '../../db/db.service';
import { clients, companies, customerReturnLines, dispatches, dispatchLines, documents, items, ordersReceived, plants, products, stockBalances, storageLocations } from '../../db/schema';
import { localToday } from '../../common/local-dates';
import { idOf, optionalText } from '../../common/fields';
import { LineSource, StockLedgerService } from '../stock/stock-ledger.service';
import { DISPATCH, DISPATCHED_AS } from '../production/production-types';
import { dateOf } from '../../common/fields';
import type { QuantityChange } from '../sales/order-flow-hooks';
import { OrdersService } from '../sales/orders.service';
import { SobService } from '../sales/sob.service';
import { holdRefusal } from '../sales/domain/holds';
import { beyondAllowance, boxesOf, canGoOf, optionalChallanNoOf, shareOf, checkChallanDate, checkLine, dispatchQtyOf, dispatchStatusOf, eWayBillOf, grossWeightOf, MAX_LINES, pendingOf, TRANSPORT_FIELDS, transportText } from './domain/dispatch-rules';
import { NumberingService } from '../../core/numbering/numbering.service';

/** The dispatch's document type (named with production, which finds an order's dispatches through the flow) */
export const DSP = DISPATCH;
/** The setting (owner 2026-11-22: was typed in the dispatch form): the dispatch form offers orders booked from this day (none: every one) */
export const DISPATCH_ORDERS_FROM = 'dispatch.orders_from_date';
/** A dispatch has gone out (for the mailer and the notifications: the client's dispatch advice) */
export const DSP_DISPATCHED = 'DSP.dispatched';
export type Scope = 'all' | { companyIds: string[]; plantIds: string[] };

/** fgBatch: the finished goods batch to send (owner 2026-11-22: the job's batch; none: the oldest first) */
export interface DispatchLineInput { orderId?: string; batchId?: string | null; dispatchQty?: number; fgBatch?: string | null }
export interface DispatchInput {
  plantId?: string;
  clientId?: string;
  challanNo?: string;
  challanDate?: string;
  dispatchType?: string | null;
  poNo?: string | null;
  shipToAddress?: string | null;
  transporter?: string | null;
  lrDocketNo?: string | null;
  vehicleNo?: string | null;
  eWayBillNo?: string | null;
  boxesCount?: number;
  grossWeight?: number;
  lines?: DispatchLineInput[];
  reason?: string;
  /** Why a line goes beyond its over-delivery allowance (only with the right overDeliveryReceipt_allow) */
  overDeliveryReason?: string | null;
}

/** What the caller may do beyond the rules: send more than the over-delivery allowance (right overDeliveryReceipt_allow) */
export interface DispatchRights { mayOverDeliver?: (org: { companyId: string; plantId: string }) => boolean }

type Order = Awaited<ReturnType<OrdersService['get']>>;
const HEADER_FIELDS = ['challanNo', 'challanDate', 'dispatchType', 'clientId', 'poNo', 'shipToAddress', 'transporter', 'lrDocketNo', 'vehicleNo', 'eWayBillNo', 'boxesCount', 'grossWeight'] as const;
const key = (orderId: string, batchId: string | null) => `${orderId}:${batchId ?? ''}`;
const scopeSql = (scope: Scope) => (scope === 'all' ? sql`true`
  : sql`(${scope.companyIds.length ? sql`${documents.companyId} in ${scope.companyIds}` : sql`false`} or ${scope.plantIds.length ? sql`${documents.plantId} in ${scope.plantIds}` : sql`false`})`);

/**
 * Dispatches (doc type DSP, DSP-{YYYY}-{####}): the current app's delivery challans recorded against orders. A draft
 * is saved and edited; dispatched, its lines count against their orders (the figures it was checked on kept with each
 * line) and an order fully dispatched is closed by sales; cancelled with a reason (a dispatched one gives its pieces
 * back and opens its closed orders again). Only the transport details change once dispatched. Each order (batch): up to
 * what is in the finished goods store for it, usable (accepted by its QC), beyond what was ordered too ("Completed
 * (Extra)", the over-delivery limit; owner decision 2026-10-31); a closed order nothing until it is reopened for
 * dispatch. Dispatched, its pieces leave the store as one `delivery` (manufacturing F7; ERPNext: Delivery Note), the
 * order's oldest lots first; cancelled, that is reversed. A job moved from the current app came with its pieces still
 * to go as opening finished goods stock (FinishedGoodsOpeningService), so every piece goes from the store.
 */
/**
 * The setting (ERPNext: Over Delivery/Receipt Allowance %): a dispatch line may go at most this % above what was ordered.
 * 0 by default (plan.txt 2026-12-20: dispatch stops at the order; more with the right and a reason); empty: up to what was produced
 */
export const OVER_DELIVERY_PCT = 'dispatch.over_delivery_pct';
/**
 * The right to send more than the over-delivery allowance (item or plant), with a reason (report 2026-12-01 item 20;
 * ERPNext: Role Allowed to Over Deliver/Receive: one right for both, as the GRN's)
 */
export const OVER_DELIVER_RIGHT = 'overDeliveryReceipt_allow';
/** The delivery challan's number series (GST: per financial year; report 2026-12-01 item 16), 26-27/D/00205 */
export const CHALLAN_SERIES = 'DCH';
export const CHALLAN_PATTERN = '{YY-YY}/D/{#####}';
/** The setting: the challan number may still be typed (go-live); off: it always comes from the series */
export const CHALLAN_TYPED = 'dispatch.challan_number_typed';

@Injectable()
export class DispatchService {
  constructor(
    private readonly docs: DocumentService,
    private readonly audit: AuditService,
    private readonly outbox: OutboxService,
    private readonly orders: OrdersService,
    private readonly sobs: SobService,
    private readonly ledger: StockLedgerService,
    private readonly settings: SettingsService,
    private readonly numbering: NumberingService,
  ) {}

  private async plant(ctx: Ctx, plantId: string) {
    const [p] = await ctx.tx.select({ id: plants.id, companyId: plants.companyId, name: plants.name, address: plants.address, timeZone: companies.timeZone })
      .from(plants).innerJoin(companies, eq(companies.id, plants.companyId)).where(eq(plants.id, plantId)).limit(1);
    if (!p) throw new DomainError('Plant not found', 404);
    return p;
  }

  /**
   * What these orders stand at (drafts don't count; `except`: a dispatch left out, the one being checked): fg, the
   * order's usable pieces in the finished goods store now (accepted by its QC, or of a category that skips it), shared
   * by its batches; waiting, those still waiting for their QC; produced = dispatched + fg
   */
  async figures(ctx: Ctx, orderIds: string[], except?: string) {
    // Pieces short on delivery and still owed (proof of delivery, owner 2026-12-21) did not reach the customer: not counted as gone
    const rows = orderIds.length ? await ctx.tx.select({ orderId: dispatchLines.orderId, batchId: dispatchLines.batchId, qty: sql<number>`sum(${dispatchLines.quantity} - case when ${dispatchLines.shortOwed} then ${dispatchLines.shortQty} else 0 end)::int` })
      .from(dispatchLines).innerJoin(documents, eq(documents.id, dispatchLines.dispatchId))
      .where(and(inArray(dispatchLines.orderId, orderIds), eq(documents.status, 'dispatched'), except ? ne(dispatchLines.dispatchId, except) : undefined))
      .groupBy(dispatchLines.orderId, dispatchLines.batchId) : [];
    // What customers sent back counts against what went (owner 2026-11-22: a Customer Return; a cancelled one not)
    const back = orderIds.length ? await ctx.tx.select({ orderId: customerReturnLines.orderId, batchId: customerReturnLines.batchId, qty: sql<number>`sum(${customerReturnLines.quantity})::int` })
      .from(customerReturnLines).innerJoin(documents, eq(documents.id, customerReturnLines.returnId))
      .where(and(inArray(customerReturnLines.orderId, orderIds), eq(documents.status, 'posted')))
      .groupBy(customerReturnLines.orderId, customerReturnLines.batchId) : [];
    const went = new Map(rows.map((r) => [key(r.orderId, r.batchId), r.qty]));
    for (const r of back) went.set(key(r.orderId, r.batchId), (went.get(key(r.orderId, r.batchId)) ?? 0) - r.qty);
    const stock = orderIds.length ? await ctx.tx.select({ orderId: stockBalances.specialRef, stockType: stockBalances.stockType, qty: sql<string>`sum(${stockBalances.quantity})` })
      .from(stockBalances).innerJoin(storageLocations, eq(storageLocations.id, stockBalances.storageLocationId))
      .where(and(eq(storageLocations.kind, 'fg'), eq(stockBalances.specialStock, 'order'), inArray(stockBalances.specialRef, orderIds), inArray(stockBalances.stockType, ['unrestricted', 'quality'])))
      .groupBy(stockBalances.specialRef, stockBalances.stockType) : [];
    const inFg = (orderId: string, type: string) => Math.floor(Number(stock.find((x) => x.orderId === orderId && x.stockType === type)?.qty ?? 0));
    const dispatched = (orderId: string, batchId: string | null) => went.get(key(orderId, batchId)) ?? 0;
    const fg = (orderId: string) => inFg(orderId, 'unrestricted');
    return {
      dispatched, fg,
      waiting: (orderId: string) => inFg(orderId, 'quality'),
      /** The whole order's (its batches share its stock: counted once) */
      producedOf: (orderId: string, batchIds: (string | null)[]) => batchIds.reduce((t, b) => t + dispatched(orderId, b), 0) + fg(orderId),
    };
  }

  /**
   * The order's positions (itself, or each batch) with what was ordered, dispatched and produced: what went and what
   * it may take of the order's usable stock (`usable`, less what this dispatch's earlier lines took; `taken`: their
   * pieces per batch)
   */
  private positions(order: Order, f: Awaited<ReturnType<DispatchService['figures']>>, usable = f.fg(order.id), taken: Map<string, number> = new Map()) {
    const base = order.batchRequired ? order.batches.map((b) => ({ batchId: b.id as string | null, name: b.name as string | null, ordered: b.quantity }))
      : [{ batchId: null as string | null, name: null as string | null, ordered: order.quantity }];
    const pending = base.map((p) => Math.max(0, p.ordered - f.dispatched(order.id, p.batchId) - (taken.get(key(order.id, p.batchId)) ?? 0)));
    const all = pending.reduce((t, x) => t + x, 0);
    return base.map((p, i) => {
      const dispatched = f.dispatched(order.id, p.batchId);
      return { ...p, dispatched, produced: dispatched + shareOf(usable, pending[i], all - pending[i]) };
    });
  }

  /**
   * The orders follow what went (owner 2026-11-22: after a customer's return or its cancel): a closed one no longer fully
   * dispatched opens for dispatch again; a complete one fully dispatched closes
   */
  async settleOrders(ctx: Ctx, orderIds: string[], reason: string) {
    await this.lockOrders(ctx, orderIds);
    const f = await this.figures(ctx, orderIds);
    for (const id of orderIds) {
      const order = await this.orders.get(ctx, id);
      const full = this.fully(order, f);
      if (order.status === 'closed' && !full) await this.orders.reopenForDispatch(ctx, id, reason);
      else if (order.status === 'complete' && full) await this.orders.close(ctx, id, reason);
    }
  }

  private fully(order: Order, f: Awaited<ReturnType<DispatchService['figures']>>) {
    return dispatchStatusOf(this.positions(order, f)) === 'fully_dispatched';
  }

  /**
   * The lines checked against their orders, as they stand now: each an order of this client and plant, complete (its
   * SOB made; a closed one reopened for dispatch first), in batches per batch; up to what is usable for it in the
   * finished goods store (shared by the order's lines), beyond what was ordered too (Completed (Extra))
   */
  private async checkLines(ctx: Ctx, head: { plantId: string; clientId: string }, input: DispatchLineInput[] | undefined, dispatchId?: string, over: { allowed: boolean; reason: string | null } = { allowed: false, reason: null }) {
    if (!Array.isArray(input) || !input.length) throw new DomainError('Give at least one line: the order and how many pieces go', 422);
    if (input.length > MAX_LINES) throw new DomainError(`At most ${MAX_LINES} lines on one dispatch`, 422);
    const parsed = input.map((l, i) => ({
      orderId: idOf(l?.orderId, `order of line ${i + 1}`),
      batchId: l?.batchId ? idOf(l.batchId, `batch of line ${i + 1}`) : null,
      quantity: dispatchQtyOf(l?.dispatchQty, i + 1),
      fgBatch: typeof l?.fgBatch === 'string' && l.fgBatch.trim() ? l.fgBatch.trim() : null,
    }));
    parsed.forEach((p, i) => {
      const j = parsed.findIndex((x) => x.orderId === p.orderId && x.batchId === p.batchId);
      if (j < i) throw new DomainError(`Line ${i + 1} repeats line ${j + 1} (the same order${p.batchId ? ' and batch' : ''})`, 422);
    });
    const orders = new Map<string, Order>();
    const sobs = new Map<string, Awaited<ReturnType<SobService['openOfOrder']>>>();
    for (const id of new Set(parsed.map((p) => p.orderId))) {
      orders.set(id, await this.orders.get(ctx, id));
      sobs.set(id, await this.sobs.openOfOrder(ctx, id));
    }
    const f = await this.figures(ctx, [...orders.keys()], dispatchId);
    // ERPNext's over delivery allowance (0 by default: the order is the cap; empty: what was produced is the only cap)
    const [plant] = await ctx.tx.select({ companyId: plants.companyId }).from(plants).where(eq(plants.id, head.plantId)).limit(1);
    const plantPct = (await this.settings.get<number | null>(ctx, OVER_DELIVERY_PCT, { companyId: plant?.companyId, plantId: head.plantId })).value ?? null;
    // An item's own allowance (its finished goods item's, report 2026-12-01 item 20) before the plant's
    const own = orders.size ? (await ctx.tx.execute<{ product_id: string; pct: string | null }>(sql`
      select i.attributes->>'productId' as product_id, i.over_delivery_receipt_allowance as pct from items i
      where i.item_type = 'finished' and i.attributes->>'productId' in ${[...new Set([...orders.values()].map((o) => o.productId))]}`)).rows : [];
    const overPctOf = (o: Order) => {
      const mine = own.find((r) => r.product_id === o.productId)?.pct;
      return mine === null || mine === undefined ? plantPct : Number(mine);
    };
    const beyond: string[] = [];
    const fromStore = new Map<string, number>();
    const taken = new Map<string, number>();
    const checked = parsed.map((p, i) => {
      const o = orders.get(p.orderId) as Order;
      const at = `Line ${i + 1}`;
      // ERPNext's Delivery Note words ("{0} {1} is cancelled or closed") first, ours after
      if (o.status === 'cancelled') throw new DomainError(`${at}: Sales Order ${o.number} is cancelled or closed: it is cancelled`, 409);
      if (o.status === 'pending') throw new DomainError(`${at}: ${o.number} is ${o.status}: an order is dispatched once it is complete (its SOB made)`, 409);
      // Closed (fully dispatched): nothing more until it is reopened, as for a new Job Sheet
      if (o.status === 'closed') throw new DomainError(`${at}: Sales Order ${o.number} is cancelled or closed: it is closed (fully dispatched): reopen it for dispatch first ("Reopen for dispatch" on the order)`, 409);
      if (o.plantId !== head.plantId) throw new DomainError(`${at}: ${o.number} is made at another plant: it is dispatched from there`, 422);
      if (o.clientId !== head.clientId) throw new DomainError(`${at}: ${o.number} is ${o.clientName}'s, not this dispatch's client's`, 422);
      // On hold (it or its Customer PO; report 2026-12-01 item 17): nothing goes until it is resumed
      if (o.heldAt) throw holdRefusal(o, 'dispatch it');
      let batch: Order['batches'][number] | null = null;
      if (o.batchRequired) {
        if (!p.batchId) throw new DomainError(`${at}: ${o.number} is in batches: say which batch goes (batchId)`, 422);
        batch = o.batches.find((b) => b.id === p.batchId) ?? null;
        if (!batch) throw new DomainError(`${at}: that batch is not one of ${o.number}'s`, 422);
      } else if (p.batchId) {
        throw new DomainError(`${at}: ${o.number} is not in batches`, 422);
      }
      const fgLeft = Math.max(0, f.fg(o.id) - (fromStore.get(o.id) ?? 0));
      const position = this.positions(o, f, fgLeft, taken).find((x) => x.batchId === p.batchId) as { produced: number };
      let figures: ReturnType<typeof checkLine>;
      const overPct = overPctOf(o);
      const stands = { ordered: batch ? batch.quantity : o.quantity, produced: position.produced, dispatched: f.dispatched(o.id, p.batchId) };
      try {
        figures = checkLine(`${at}: ${o.number}${batch ? ` batch ${batch.name}` : ''}`, p.quantity, stands, overPct, over.allowed);
        if (beyondAllowance(p.quantity, stands, overPct)) {
          if (!over.reason) throw new DomainError(`${at}: ${o.number} goes beyond the ${overPct}% more than ordered that is allowed: say why (the over-delivery reason)`, 422);
          beyond.push(`${o.number}${batch ? ` batch ${batch.name}` : ''}: ${stands.dispatched + p.quantity} of ${stands.ordered} ordered (${overPct}% allowed)`);
        }
      } catch (e) {
        const waiting = f.waiting(o.id);
        if (e instanceof DomainError && waiting > 0) throw new DomainError(`${e.message}. ${waiting} more ${waiting === 1 ? 'is' : 'are'} in finished goods waiting for their QC`, e.httpStatus);
        throw e;
      }
      fromStore.set(o.id, (fromStore.get(o.id) ?? 0) + p.quantity);
      taken.set(key(o.id, p.batchId), p.quantity);
      const sob = sobs.get(o.id);
      return { order: o, sobId: sob?.id ?? null, sobNumber: sob?.number ?? null, batchId: p.batchId, batchName: batch?.name ?? null, quantity: p.quantity, fgBatch: p.fgBatch, figures };
    });
    // A batch chosen: its usable pieces of the order at the plant must be there (said now, not only at dispatch)
    const chosen = new Map<string, { at: string; orderNumber: string; orderId: string; fgBatch: string; quantity: number }>();
    checked.forEach((l, i) => {
      if (!l.fgBatch) return;
      const k = `${l.order.id}|${l.fgBatch}`;
      chosen.set(k, { at: chosen.get(k)?.at ?? `Line ${i + 1}`, orderNumber: l.order.number as string, orderId: l.order.id, fgBatch: l.fgBatch, quantity: (chosen.get(k)?.quantity ?? 0) + l.quantity });
    });
    for (const c of chosen.values()) {
      const [{ q }] = (await ctx.tx.execute<{ q: string }>(sql`
        select coalesce(sum(b.quantity), 0) as q from stock_balances b join storage_locations l on l.id = b.storage_location_id
        where l.kind = 'fg' and l.plant_id = ${head.plantId} and b.special_stock = 'order' and b.special_ref = ${c.orderId} and b.stock_type = 'unrestricted' and b.batch = ${c.fgBatch}`)).rows;
      if (Math.floor(Number(q)) < c.quantity) throw new DomainError(`${c.at}: ${c.orderNumber} has ${Math.floor(Number(q))} usable pieces of batch ${c.fgBatch}, not ${c.quantity}`, 422);
    }
    return Object.assign(checked, { beyond });
  }

  /** The challan number may be saved once per company (letter case aside) while not cancelled; checked with it locked */
  private async assertChallanFree(ctx: Ctx, companyId: string, challanNo: string, exceptId?: string) {
    await ctx.tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${`challan:${ctx.tenantId}:${companyId}:${challanNo.toLowerCase()}`}, 0))`);
    const [other] = await ctx.tx.select({ number: documents.number }).from(dispatches).innerJoin(documents, eq(documents.id, dispatches.id))
      .where(and(eq(dispatches.companyId, companyId), sql`lower(${dispatches.challanNo}) = lower(${challanNo})`, isNull(dispatches.cancelledAt), exceptId ? ne(dispatches.id, exceptId) : undefined)).limit(1);
    if (other) throw new DomainError(`Delivery Challan "${challanNo}" is already saved in the system (${other.number}).`, 409);
  }

  /** The header's values, checked (`before`: the dispatch being edited) */
  private async header(ctx: Ctx, input: DispatchInput, plant: { id: string; companyId: string; timeZone: string }, before?: Awaited<ReturnType<DispatchService['get']>>) {
    const pick = <K extends keyof DispatchInput>(k: K, fallback: unknown) => (input[k] === undefined ? fallback : input[k]);
    const clientId = idOf(pick('clientId', before?.clientId), 'client');
    if (clientId !== before?.clientId) {
      const [c] = await ctx.tx.select({ id: clients.id }).from(clients).where(eq(clients.id, clientId)).limit(1);
      if (!c) throw new DomainError('Client not found', 404);
    }
    // Typed, or none: the DCH series gives it when it is dispatched. Typing switched off, only the series numbers it
    const challanNo = optionalChallanNoOf(pick('challanNo', before?.challanNo ?? null));
    if (challanNo && challanNo !== (before?.challanNo ?? null) && !(await this.challanTyped(ctx, plant))) {
      throw new DomainError('The challan number comes from the number series (Number Series › Delivery challan): leave it empty, it is given when the dispatch goes', 422);
    }
    const challanDate = dateOf(pick('challanDate', before?.challanDate ?? localToday(plant.timeZone)), 'The challan date') as string;
    if (challanDate !== before?.challanDate) checkChallanDate(challanDate, localToday(plant.timeZone));
    const vehicle = transportText(pick('vehicleNo', before?.vehicleNo ?? null), 'Vehicle number', 20);
    return {
      challanNo, challanDate, clientId,
      dispatchType: optionalText(pick('dispatchType', before?.dispatchType ?? null), 'Dispatch type', 30) ?? 'standard',
      poNo: optionalText(pick('poNo', before?.poNo ?? null), 'PO number', 200),
      shipToAddress: optionalText(pick('shipToAddress', before?.shipToAddress ?? null), 'Ship-to address', 1000),
      transporter: transportText(pick('transporter', before?.transporter ?? null), 'Transporter', 100),
      lrDocketNo: transportText(pick('lrDocketNo', before?.lrDocketNo ?? null), 'LR / docket number', 50),
      vehicleNo: vehicle ? vehicle.toUpperCase() : null,
      eWayBillNo: eWayBillOf(pick('eWayBillNo', before?.eWayBillNo ?? null)),
      boxesCount: boxesOf(pick('boxesCount', before?.boxesCount ?? 0)),
      grossWeight: grossWeightOf(pick('grossWeight', before?.grossWeight ?? 0)),
    };
  }

  /** May the challan number be typed at this plant (setting dispatch.challan_number_typed, default yes)? */
  async challanTyped(ctx: Ctx, plant: { id: string; companyId: string }) {
    return (await this.settings.get<boolean>(ctx, CHALLAN_TYPED, { companyId: plant.companyId, plantId: plant.id })).value !== false;
  }

  /**
   * The challan number a dispatch from this plant would take now from the series (not taken: the form's placeholder),
   * and whether a number may be typed instead
   */
  async nextChallan(ctx: Ctx, plantId: string, challanDate?: string | null) {
    const plant = await this.plant(ctx, idOf(plantId, 'plant'));
    const at = challanDate ? new Date(`${dateOf(challanDate, 'The challan date')}T12:00:00Z`) : new Date();
    return { next: await this.numbering.preview(ctx, { docType: CHALLAN_SERIES, companyId: plant.companyId, at }), typed: await this.challanTyped(ctx, plant), pattern: await this.numbering.patternFor(ctx, CHALLAN_SERIES, plant.companyId) };
  }

  /**
   * The lines as checked: a line of the same order and batch keeps its row (a Packing Slip or label made from it still
   * points at it), one taken off is deleted, a new one added. A line on a Packing Slip not cancelled is never taken off,
   * nor lowered below what submitted slips packed of it
   */
  private async saveLines(ctx: Ctx, dispatchId: string, lines: Awaited<ReturnType<DispatchService['checkLines']>>) {
    const was = await ctx.tx.select({ id: dispatchLines.id, orderId: dispatchLines.orderId, batchId: dispatchLines.batchId, lineNo: dispatchLines.lineNo, productName: dispatchLines.productName })
      .from(dispatchLines).where(eq(dispatchLines.dispatchId, dispatchId));
    const byKey = new Map(was.map((w) => [key(w.orderId, w.batchId), w]));
    const kept = new Set(lines.map((l) => key(l.order.id, l.batchId)));
    const packing = was.length ? (await ctx.tx.execute<{ line_id: string; status: string; number: string; qty: number }>(sql`
      select i.dispatch_line_id as line_id, d.status, d.number, i.qty from packing_slip_items i join documents d on d.id = i.slip_id
      where i.dispatch_line_id in ${was.map((w) => w.id)} and d.status <> 'cancelled' order by d.created_at, d.number`)).rows : [];
    for (const w of was.filter((x) => !kept.has(key(x.orderId, x.batchId)))) {
      const on = packing.find((p) => p.line_id === w.id);
      if (on) throw new DomainError(`Line ${w.lineNo} (${w.productName}) is on Packing Slip ${on.number}: cancel that first, then take the line off`, 409);
    }
    for (const l of lines) {
      const w = byKey.get(key(l.order.id, l.batchId));
      const packed = w ? packing.filter((p) => p.line_id === w.id && p.status === 'submitted').reduce((t, p) => t + Number(p.qty), 0) : 0;
      if (packed > l.quantity) throw new DomainError(`Line ${w?.lineNo} (${l.order.productName}): ${packed} are packed on Packing Slips already: the dispatch quantity can't go below that (cancel a slip first)`, 409);
    }
    const gone = was.filter((x) => !kept.has(key(x.orderId, x.batchId))).map((x) => x.id);
    if (gone.length) await ctx.tx.delete(dispatchLines).where(inArray(dispatchLines.id, gone));
    for (const [i, l] of lines.entries()) {
      const row = {
        lineNo: i + 1, orderId: l.order.id, sobId: l.sobId, batchId: l.batchId, batchName: l.batchName, productName: l.order.productName, quantity: l.quantity, fgBatch: l.fgBatch, ...l.figures,
      };
      const w = byKey.get(key(l.order.id, l.batchId));
      if (w) await ctx.tx.update(dispatchLines).set(row).where(eq(dispatchLines.id, w.id));
      else await ctx.tx.insert(dispatchLines).values({ tenantId: ctx.tenantId, dispatchId, ...row });
    }
  }

  /** What submitted Packing Slips packed of each line of these dispatches (ERPNext: Delivery Note Item › Packed Qty) */
  async packedQty(ctx: Ctx, dispatchIds: string[]) {
    const rows = (await ctx.tx.execute<{ line_id: string; q: number }>(sql`
      select i.dispatch_line_id as line_id, sum(i.qty)::int as q from packing_slip_items i join packing_slips p on p.id = i.slip_id join documents d on d.id = p.id
      where p.dispatch_id in ${dispatchIds} and d.status = 'submitted' group by i.dispatch_line_id`)).rows;
    return new Map(rows.map((r) => [r.line_id, Number(r.q)]));
  }

  /** The flow follows the lines: order → dispatch for each order on it, and no longer for an order taken off */
  private async followFlow(ctx: Ctx, dispatchId: string, before: string[], after: string[]) {
    for (const o of after.filter((x) => !before.includes(x))) await this.docs.link(ctx, { fromId: o, toId: dispatchId, relation: DISPATCHED_AS });
    for (const o of before.filter((x) => !after.includes(x))) await this.docs.unlink(ctx, { fromId: o, toId: dispatchId, relation: DISPATCHED_AS });
  }

  /**
   * A new dispatch, draft (dispatchNow: dispatched at once, the current app's single save). The plant is its orders'
   * (the first line's when not given); the PO number and ship-to address come from its orders when not typed.
   * `authorize`: the caller's right for that company / plant, checked before anything of its orders is said
   */
  async create(ctx: Ctx, input: DispatchInput & { dispatchNow?: boolean }, authorize?: (org: { companyId: string; plantId: string }) => void, rights: DispatchRights = {}) {
    const firstOrder = Array.isArray(input.lines) && input.lines[0]?.orderId ? await this.orders.get(ctx, idOf(input.lines[0].orderId, 'order of line 1')) : null;
    const plantId = input.plantId ? idOf(input.plantId, 'plant') : firstOrder?.plantId;
    if (!plantId) throw new DomainError('Give at least one line: the order and how many pieces go', 422);
    const plant = await this.plant(ctx, plantId);
    authorize?.({ companyId: plant.companyId, plantId: plant.id });
    const head = await this.header(ctx, input, plant);
    if (head.challanNo) await this.assertChallanFree(ctx, plant.companyId, head.challanNo);
    const over = { allowed: !!rights.mayOverDeliver?.({ companyId: plant.companyId, plantId: plant.id }), reason: optionalText(input.overDeliveryReason, 'Over-delivery reason', 500) };
    const lines = await this.checkLines(ctx, { plantId: plant.id, clientId: head.clientId }, input.lines, undefined, over);
    const orderIds = [...new Set(lines.map((l) => l.order.id))];
    const ordersOf = [...new Map(lines.map((l) => [l.order.id, l.order])).values()];
    const poNo = head.poNo ?? (ordersOf.map((o) => o.poNo).filter((x): x is string => !!x).filter((x, i, a) => a.indexOf(x) === i).join(', ').slice(0, 200) || null);
    const shipToAddress = head.shipToAddress ?? ordersOf.map((o) => o.deliveryAddress ?? o.consigneeAddress).find((x) => !!x) ?? null;
    const id = randomUUID();
    await this.docs.register(ctx, { id, docType: DSP, companyId: plant.companyId, plantId: plant.id, from: { id: orderIds[0], relation: DISPATCHED_AS } });
    await this.followFlow(ctx, id, [orderIds[0]], orderIds);
    await ctx.tx.insert(dispatches).values({
      id, tenantId: ctx.tenantId, companyId: plant.companyId, plantId: plant.id, ...head, poNo, shipToAddress, grossWeight: String(head.grossWeight), createdBy: ctx.userId,
    });
    await this.saveLines(ctx, id, lines);
    if (lines.beyond.length && !input.dispatchNow) await this.audit.record(ctx, { docType: DSP, docId: id, action: 'update', changes: [{ field: 'over-delivery', from: null, to: lines.beyond }], reason: over.reason });
    return input.dispatchNow ? this.dispatch(ctx, id, { ...rights, overDeliveryReason: over.reason }) : this.get(ctx, id);
  }

  /** Lock the dispatch row: its edits and steps are taken one at a time (then its orders, in a fixed order) */
  async locked(ctx: Ctx, id: string) {
    const res = await ctx.tx.execute(sql`select id from dispatches where id = ${id} for update`);
    if (!res.rows.length) throw new DomainError('Dispatch not found', 404);
    return this.get(ctx, id);
  }

  private async lockOrders(ctx: Ctx, orderIds: string[]) {
    for (const o of [...new Set(orderIds)].sort()) await this.orders.lock(ctx, o);
  }

  /**
   * The fields of a dispatched dispatch this edit would change beyond its transport details (a field sent with the
   * value it has already, as a whole-document save sends it, changes nothing)
   */
  private fixedChanges(input: DispatchInput, before: Awaited<ReturnType<DispatchService['get']>>): string[] {
    const same = (parse: (v: unknown) => unknown, value: unknown, was: unknown) => {
      try {
        return parse(value) === parse(was);
      } catch {
        return false;
      }
    };
    const fixed: [keyof DispatchInput, (v: unknown) => unknown, unknown][] = [
      ['plantId', (v) => idOf(v, 'plant'), before.plantId],
      ['clientId', (v) => idOf(v, 'client'), before.clientId],
      ['challanNo', (v) => optionalChallanNoOf(v), before.challanNo],
      ['challanDate', (v) => dateOf(v, 'The challan date'), before.challanDate],
      ['dispatchType', (v) => optionalText(v, 'Dispatch type', 30) ?? 'standard', before.dispatchType],
      ['poNo', (v) => optionalText(v, 'PO number', 200), before.poNo],
      ['shipToAddress', (v) => optionalText(v, 'Ship-to address', 1000), before.shipToAddress],
    ];
    const changed = fixed.filter(([k, parse, was]) => input[k] !== undefined && !same(parse, input[k], was)).map(([k]) => k as string);
    if (input.lines !== undefined) {
      const triples = (lines: unknown) => JSON.stringify((Array.isArray(lines) ? lines : [null]).map((l: DispatchLineInput | null) => [l?.orderId ?? null, l?.batchId ?? null, l?.dispatchQty ?? null]));
      if (triples(input.lines) !== triples(before.lines)) changed.push('lines');
    }
    return changed;
  }

  /**
   * An edit. A draft: everything but its plant (its lines checked again, with the figures of now); dispatched: only
   * the transport details (transporter, LR / docket, vehicle, e-way bill, boxes, gross weight), recorded; cancelled:
   * nothing
   */
  async update(ctx: Ctx, id: string, input: DispatchInput, rights: DispatchRights = {}) {
    const before = await this.locked(ctx, id);
    if (before.status === 'cancelled') throw new DomainError(`${before.number} is cancelled: it can't be edited`, 409);
    if (before.status === 'dispatched') {
      const fixed = this.fixedChanges(input, before);
      if (fixed.length) throw new DomainError(`${before.number} is dispatched: only its transport details change (${TRANSPORT_FIELDS.join(', ')}); to change ${fixed.join(', ')}, cancel it and save the challan again`, 409);
    } else if (input.plantId !== undefined && input.plantId !== before.plantId) {
      throw new DomainError(`${before.number} goes from ${before.plantName}, its orders' plant: that can't change`, 422);
    }
    const plant = await this.plant(ctx, before.plantId);
    const head = await this.header(ctx, input, plant, before);
    if (head.challanNo && head.challanNo.toLowerCase() !== (before.challanNo ?? '').toLowerCase()) await this.assertChallanFree(ctx, before.companyId, head.challanNo, id);
    const changes = diff(before as unknown as Record<string, unknown>, { ...before, ...head }, [...HEADER_FIELDS]);
    if (before.status === 'draft') {
      const lineInput = input.lines ?? before.lines.map((l) => ({ orderId: l.orderId, batchId: l.batchId, dispatchQty: l.dispatchQty, fgBatch: l.fgBatch }));
      const over = { allowed: !!rights.mayOverDeliver?.({ companyId: before.companyId, plantId: before.plantId }), reason: optionalText(input.overDeliveryReason, 'Over-delivery reason', 500) };
      const lines = await this.checkLines(ctx, { plantId: before.plantId, clientId: head.clientId }, lineInput, id, over);
      if (lines.beyond.length) changes.push({ field: 'over-delivery', from: null, to: lines.beyond });
      const was = before.lines.map((l) => ({ orderId: l.orderId, batchId: l.batchId, dispatchQty: l.dispatchQty }));
      const now = lines.map((l) => ({ orderId: l.order.id, batchId: l.batchId, dispatchQty: l.quantity }));
      if (JSON.stringify(was) !== JSON.stringify(now)) changes.push({ field: 'lines', from: was, to: now });
      await this.saveLines(ctx, id, lines);
      await this.followFlow(ctx, id, [...new Set(before.lines.map((l) => l.orderId))], [...new Set(now.map((l) => l.orderId))]);
    }
    await ctx.tx.update(dispatches).set({ ...head, grossWeight: String(head.grossWeight), ...(before.status === 'draft' ? { figuresAt: new Date() } : {}), updatedAt: new Date() }).where(eq(dispatches.id, id));
    if (changes.length) await this.audit.record(ctx, { docType: DSP, docId: id, action: 'update', changes, reason: optionalText(input.reason, 'Reason') });
    return this.get(ctx, id);
  }

  /**
   * Dispatched: its lines checked again with its orders locked (another dispatch of them waits), each keeping the
   * figures of this moment; its orders now fully dispatched are closed (sales closes them); announced (event)
   */
  async dispatch(ctx: Ctx, id: string, rights: DispatchRights & { overDeliveryReason?: string | null } = {}) {
    let d = await this.locked(ctx, id);
    if (d.status !== 'draft') throw new DomainError(`Can't dispatch ${d.number}: it is ${d.status}`, 409);
    // ERPNext (Delivery Note validate_packed_qty): once a Packing Slip is submitted, a line packed is packed in full
    const packed = await this.packedQty(ctx, [id]);
    for (const l of d.lines) {
      const p = packed.get(l.id) ?? 0;
      if (p && p !== l.dispatchQty) throw new DomainError(`Row ${l.lineNo}: Packed Qty must be equal to Dispatch Qty (${l.productName}: ${p} packed of ${l.dispatchQty})`, 409);
    }
    await this.lockOrders(ctx, d.lines.map((l) => l.orderId));
    const over = { allowed: !!rights.mayOverDeliver?.({ companyId: d.companyId, plantId: d.plantId }), reason: optionalText(rights.overDeliveryReason, 'Over-delivery reason', 500) };
    const lines = await this.checkLines(ctx, { plantId: d.plantId, clientId: d.clientId }, d.lines.map((l) => ({ orderId: l.orderId, batchId: l.batchId, dispatchQty: l.dispatchQty, fgBatch: l.fgBatch })), id, over);
    if (lines.beyond.length) await this.audit.record(ctx, { docType: DSP, docId: id, action: 'update', changes: [{ field: 'over-delivery', from: null, to: lines.beyond }], reason: over.reason });
    // No challan typed: the next of the DCH series, in the challan date's financial year (GST delivery challan)
    if (!d.challanNo) {
      const challanNo = await this.numbering.nextFree(ctx, { docType: CHALLAN_SERIES, companyId: d.companyId, at: new Date(`${d.challanDate}T12:00:00Z`) });
      await this.assertChallanFree(ctx, d.companyId, challanNo, id);
      await ctx.tx.update(dispatches).set({ challanNo, challanFromSeries: true }).where(eq(dispatches.id, id));
      d = await this.get(ctx, id);
    }
    for (const [i, l] of lines.entries()) await ctx.tx.update(dispatchLines).set(l.figures).where(eq(dispatchLines.id, d.lines[i].id));
    await this.docs.transition(ctx, { id, action: 'dispatch' });
    const materialDocId = await this.deliver(ctx, d, lines);
    const now = new Date();
    await ctx.tx.update(dispatches).set({ dispatchedAt: now, figuresAt: now, updatedAt: now, materialDocId }).where(eq(dispatches.id, id));
    const orderIds = [...new Set(lines.map((l) => l.order.id))];
    const f = await this.figures(ctx, orderIds);
    const closed: string[] = [];
    for (const o of orderIds) {
      const order = await this.orders.get(ctx, o);
      if (order.status === 'complete' && this.fully(order, f)) {
        await this.orders.close(ctx, o, `Fully dispatched (${d.number}, challan ${d.challanNo})`);
        closed.push(order.number as string);
      }
    }
    await this.outbox.publish(ctx, {
      type: DSP_DISPATCHED, docType: DSP, docId: id,
      payload: {
        number: d.number, challanNo: d.challanNo, challanDate: d.challanDate, clientId: d.clientId, clientName: d.clientName, poNo: d.poNo, vehicleNo: d.vehicleNo, transporter: d.transporter,
        lrDocketNo: d.lrDocketNo, eWayBillNo: d.eWayBillNo, lines: lines.map((l) => ({ orderNumber: l.order.number, batchName: l.batchName, productName: l.order.productName, quantity: l.quantity, lineStatus: l.figures.lineStatus })),
        closedOrders: closed,
      },
    });
    return this.get(ctx, id);
  }

  /**
   * Its pieces out of the finished goods store (ERPNext: Delivery Note; SAP: 601): per order, its usable lots at the
   * dispatch's plant, the oldest batch first, as one delivery posted on the challan date
   */
  private async deliver(ctx: Ctx, d: Awaited<ReturnType<DispatchService['get']>>, lines: Awaited<ReturnType<DispatchService['checkLines']>>) {
    // Per order and the batch chosen (none: any, the oldest first); the chosen ones first, so "any" takes what is left
    // Each dispatch line's pieces are its own legs (their source line), taken in the lines' order within their group
    const wanted = new Map<string, { orderId: string; fgBatch: string | null; quantity: number; lines: { id: string; quantity: number }[] }>();
    for (const [i, l] of lines.entries()) {
      const k = `${l.order.id}|${l.fgBatch ?? ''}`;
      const w = wanted.get(k) ?? { orderId: l.order.id, fgBatch: l.fgBatch ?? null, quantity: 0, lines: [] };
      w.quantity += l.quantity;
      w.lines.push({ id: d.lines[i].id, quantity: l.quantity });
      wanted.set(k, w);
    }
    const out: { movementType: string; itemId: string; storageLocationId: string; batch: string; specialStock: 'order'; specialRef: string; quantity: number; uom: string; source: LineSource }[] = [];
    const used = new Map<string, number>();
    for (const w of [...wanted.values()].sort((x, y) => Number(!x.fgBatch) - Number(!y.fgBatch))) {
      const lots = await ctx.tx.select({ itemId: stockBalances.itemId, storageLocationId: stockBalances.storageLocationId, batch: stockBalances.batch, quantity: stockBalances.quantity, uom: items.stockUom })
        .from(stockBalances).innerJoin(storageLocations, eq(storageLocations.id, stockBalances.storageLocationId)).innerJoin(items, eq(items.id, stockBalances.itemId))
        .where(and(eq(storageLocations.kind, 'fg'), eq(storageLocations.plantId, d.plantId), eq(stockBalances.specialStock, 'order'), eq(stockBalances.specialRef, w.orderId),
          eq(stockBalances.stockType, 'unrestricted'), sql`${stockBalances.quantity} > 0`, w.fgBatch ? eq(stockBalances.batch, w.fgBatch) : undefined))
        .orderBy(asc(stockBalances.batch), asc(storageLocations.code));
      let left = w.quantity;
      for (const wl of w.lines) {
        let lineLeft = wl.quantity;
        for (const lot of lots) {
          if (lineLeft <= 0) break;
          const lotKey = `${lot.itemId}|${lot.storageLocationId}|${lot.batch}|${w.orderId}`;
          const take = Math.min(lineLeft, Math.floor(Number(lot.quantity)) - (used.get(lotKey) ?? 0));
          if (take <= 0) continue;
          out.push({ movementType: 'delivery', itemId: lot.itemId, storageLocationId: lot.storageLocationId, batch: lot.batch, specialStock: 'order', specialRef: w.orderId, quantity: take, uom: lot.uom, source: { docType: DSP, lineId: wl.id } });
          used.set(lotKey, (used.get(lotKey) ?? 0) + take);
          lineLeft -= take;
          left -= take;
        }
      }
      const order = lines.find((l) => l.order.id === w.orderId)?.order;
      if (left > 0) {
        throw new DomainError(w.fgBatch
          ? `${order?.number}: only ${w.quantity - left} usable pieces of batch ${w.fgBatch} are in the finished goods store at ${d.plantName}, not ${w.quantity}`
          : `${order?.number}: only ${w.quantity - left} usable pieces are in the finished goods store at ${d.plantName}, not ${w.quantity}`, 409);
      }
    }
    const doc = await this.ledger.post(ctx, {
      postingDate: d.challanDate, reference: { docId: d.id }, idempotencyKey: `DSP:${d.id}:delivery`, reason: `${d.number}: challan ${d.challanNo} to ${d.clientName}`, lines: out,
    }, { fromDocument: true });
    return doc.id;
  }

  /**
   * Cancelled with a reason: a draft at any time; a dispatched one gives its pieces back to its orders (its delivery
   * reversed: they are in the finished goods store again), and an order it had closed is opened for dispatch again
   * (sales opens it)
   */
  async cancel(ctx: Ctx, id: string, reason: string) {
    const d = await this.locked(ctx, id);
    // Pieces came back on it (a Customer Return): that is cancelled first, or the delivery would be undone twice
    const [returned] = (await ctx.tx.execute<{ number: string }>(sql`
      select d.number from customer_returns r join documents d on d.id = r.id where r.dispatch_id = ${id} and d.status = 'posted' order by d.number limit 1`)).rows;
    if (returned) throw new DomainError(`${d.number} has pieces back on ${returned.number}: cancel that return first`, 409);
    // Delivered (proof of delivery): the customer has it, so it is not undone by a cancel; its delivery is undone first
    if (d.deliveredAt) throw new DomainError(`${d.number} is delivered: undo its delivery first (Delivery…), then cancel it`, 409);
    // On its way with a courier or a vehicle: that is cancelled first (ERPNext: a linked document stops the cancel)
    const [carried] = (await ctx.tx.execute<{ what: string; number: string }>(sql`
      select 'Shipment' as what, x.number from shipment_dispatches s join documents x on x.id = s.shipment_id where s.dispatch_id = ${id} and x.status <> 'cancelled'
      union all
      select 'Delivery Trip', x.number from delivery_stops s join documents x on x.id = s.trip_id where s.dispatch_id = ${id} and x.status not in ('cancelled', 'completed')
      order by 1 desc, 2 limit 1`)).rows;
    if (carried) throw new DomainError(`${d.number} is on ${carried.what} ${carried.number}: cancel that first`, 409);
    const orderIds = [...new Set(d.lines.map((l) => l.orderId))];
    await this.lockOrders(ctx, orderIds);
    await this.docs.transition(ctx, { id, action: 'cancel', reason });
    await ctx.tx.update(dispatches).set({ cancelledAt: new Date(), cancelReason: reason.trim(), updatedAt: new Date() }).where(eq(dispatches.id, id));
    // Its Packing Slips with it (ERPNext: cancel_packing_slips), drafts too
    const slips = (await ctx.tx.execute<{ id: string }>(sql`select p.id from packing_slips p join documents s on s.id = p.id where p.dispatch_id = ${id} and s.status <> 'cancelled'`)).rows;
    for (const slip of slips) {
      const why = `${d.number} cancelled: ${reason.trim()}`;
      await this.docs.transition(ctx, { id: slip.id, action: 'cancel', reason: why });
      await ctx.tx.execute(sql`update packing_slips set cancelled_at = now(), cancel_reason = ${why} where id = ${slip.id}`);
    }
    // Its certificates and labels too: the goods they speak of never left
    const why = `${d.number} cancelled: ${reason.trim()}`;
    const certificates = (await ctx.tx.execute<{ id: string }>(sql`select c.id from certificates_of_analysis c join documents x on x.id = c.id where c.dispatch_id = ${id} and x.status <> 'cancelled' for update of c`)).rows;
    for (const c of certificates) {
      await this.docs.transition(ctx, { id: c.id, action: 'cancel', reason: why });
      await ctx.tx.execute(sql`update certificates_of_analysis set cancelled_at = now(), cancel_reason = ${why}, updated_at = now() where id = ${c.id}`);
    }
    const labels = (await ctx.tx.execute<{ id: string }>(sql`update shipping_labels set status = 2, updated_at = now() where dispatch_id = ${id} and status = 1 returning id`)).rows;
    for (const l of labels) await this.audit.record(ctx, { docType: 'SHIPPING_LABEL', docId: l.id, action: 'delete', changes: [{ field: 'status', from: 1, to: 2 }], reason: why });
    // A dispatch the move brought kept no delivery (its pieces left in the current app)
    if (d.status === 'dispatched' && d.materialDocId) await this.ledger.reverse(ctx, d.materialDocId, `${d.number} cancelled: ${reason.trim()}`, { fromDocument: true });
    if (d.status === 'dispatched') {
      const f = await this.figures(ctx, orderIds);
      for (const o of orderIds) {
        const order = await this.orders.get(ctx, o);
        if (order.status === 'closed' && !this.fully(order, f)) await this.orders.reopenForDispatch(ctx, o, `${d.number} cancelled: ${reason.trim()}`);
      }
    }
    return this.get(ctx, id);
  }

  /**
   * An order's quantity changed (the sales hook, with the order locked): never below what has been dispatched (a
   * batch never below its own, a batch with dispatched pieces or on a draft never taken off); a closed order whose
   * quantity grew is opened for dispatch again, one lowered to what has gone is closed
   */
  async followQuantity(ctx: Ctx, change: QuantityChange) {
    const order = await this.orders.get(ctx, change.orderId);
    const f = await this.figures(ctx, [order.id]);
    const went = (batchId: string | null) => f.dispatched(order.id, batchId);
    const numbers = async (batchId: string | null, status?: string) => (await ctx.tx.select({ number: documents.number }).from(dispatchLines).innerJoin(documents, eq(documents.id, dispatchLines.dispatchId))
      .where(and(eq(dispatchLines.orderId, order.id), batchId ? eq(dispatchLines.batchId, batchId) : isNull(dispatchLines.batchId), status ? eq(documents.status, status) : ne(documents.status, 'cancelled'))))
      .map((r) => r.number).join(', ');
    if (!order.batchRequired && went(null) > change.to) throw new DomainError(`${order.number} can't go below ${went(null)} pieces: that much is dispatched (${await numbers(null, 'dispatched')})`, 409);
    for (const b of change.batches) {
      if (went(b.id) > b.to) throw new DomainError(`${order.number} batch ${b.name} can't go below ${went(b.id)} pieces: that much is dispatched (${await numbers(b.id, 'dispatched')})`, 409);
    }
    for (const b of change.removedBatches) {
      const on = await numbers(b.id);
      if (on) throw new DomainError(`${order.number} batch ${b.name} can't be taken off: it is on ${on}`, 409);
      // Only cancelled dispatches still name it: their lines keep the batch's name, not its id
      await ctx.tx.update(dispatchLines).set({ batchId: null }).where(and(eq(dispatchLines.orderId, order.id), eq(dispatchLines.batchId, b.id)));
    }
    const full = this.fully(order, f);
    if (order.status === 'closed' && !full) await this.orders.reopenForDispatch(ctx, order.id, `Quantity ${change.from} → ${change.to}: more to dispatch`);
    if (order.status === 'complete' && full) await this.orders.close(ctx, order.id, `Fully dispatched after the quantity change ${change.from} → ${change.to}`);
  }

  /**
   * An order's dispatch status, live: ordered, produced (dispatched and usable for it), in the finished goods store
   * (usable, and waiting for its QC), dispatched, still to go and what went beyond,
   * per batch for an order in batches, and its dispatches (drafts and cancelled ones shown, not counted)
   */
  async orderStatus(ctx: Ctx, orderId: string) {
    const order = await this.orders.get(ctx, orderId);
    const f = await this.figures(ctx, [order.id]);
    const positions = this.positions(order, f);
    const sum = (k: 'ordered' | 'dispatched') => positions.reduce((t, p) => t + p[k], 0);
    const all = { ordered: sum('ordered'), dispatched: sum('dispatched') };
    const list = await ctx.tx.select({
      id: dispatches.id, number: documents.number, status: documents.status, challanNo: dispatches.challanNo, challanDate: dispatches.challanDate,
      batchName: dispatchLines.batchName, dispatchQty: dispatchLines.quantity, lineStatus: dispatchLines.lineStatus,
    }).from(dispatchLines).innerJoin(dispatches, eq(dispatches.id, dispatchLines.dispatchId)).innerJoin(documents, eq(documents.id, dispatches.id))
      .where(eq(dispatchLines.orderId, order.id)).orderBy(asc(dispatches.challanDate), asc(documents.createdAt));
    return {
      orderId: order.id, orderNumber: order.number, status: order.status, clientId: order.clientId, clientName: order.clientName, productName: order.productName, poNo: order.poNo,
      plantId: order.plantId, companyId: order.companyId, ordered: all.ordered, produced: f.producedOf(order.id, positions.map((p) => p.batchId)), dispatched: all.dispatched,
      inStock: f.fg(order.id), waitingQc: f.waiting(order.id),
      ...pendingOf(all), dispatchStatus: dispatchStatusOf(positions),
      batches: order.batchRequired ? positions.map((p) => ({ batchId: p.batchId, name: p.name, ordered: p.ordered, produced: p.produced, dispatched: p.dispatched, ...pendingOf(p) })) : [],
      dispatches: list,
    };
  }

  /**
   * Orders that can be dispatched now (the form's order list): complete, of the caller's plants, with something produced
   * for it that has not gone (beyond what was ordered too: a reopened order whose new Job Card made more); per order
   * (and batch) what is ordered, produced, dispatched, still to go and what may go (canGo)
   */
  async openOrders(ctx: Ctx, query: { clientId?: string; plantId?: string; q?: string }, scope: Scope) {
    if (scope !== 'all' && !scope.companyIds.length && !scope.plantIds.length) return [];
    const q = typeof query.q === 'string' ? query.q.trim() : '';
    const rows = await ctx.tx.select({ id: ordersReceived.id }).from(ordersReceived).innerJoin(documents, eq(documents.id, ordersReceived.id))
      .innerJoin(clients, eq(clients.id, ordersReceived.clientId)).innerJoin(products, eq(products.id, ordersReceived.productId))
      .where(and(
        eq(documents.status, 'complete'), scopeSql(scope),
        query.clientId ? eq(ordersReceived.clientId, idOf(query.clientId, 'client')) : undefined,
        query.plantId ? eq(ordersReceived.plantId, idOf(query.plantId, 'plant')) : undefined,
        q ? or(ilike(documents.number, likeText(q)), ilike(ordersReceived.poNo, likeText(q)), ilike(clients.name, likeText(q)), ilike(products.name, likeText(q))) : undefined,
      )).orderBy(asc(ordersReceived.orderDate), asc(documents.createdAt)).limit(200);
    const f = await this.figures(ctx, rows.map((r) => r.id));
    const out = [];
    for (const { id } of rows) {
      const order = await this.orders.get(ctx, id);
      const positions = this.positions(order, f).map((p) => ({ ...p, ...pendingOf(p), canGo: canGoOf(p) }));
      if (!positions.some((p) => p.canGo > 0)) continue;
      out.push({
        orderId: order.id, orderNumber: order.number, orderDate: order.orderDate, poNo: order.poNo, clientId: order.clientId, clientName: order.clientName, productName: order.productName,
        deliveryAddress: order.deliveryAddress, batchRequired: order.batchRequired, positions,
      });
    }
    return out;
  }

  async get(ctx: Ctx, id: string) {
    const [d] = await this.getMany(ctx, [id]);
    if (!d) throw new DomainError('Dispatch not found', 404);
    return d;
  }

  /** Several dispatches as get() gives each, in the order of `ids`, in a few queries for a whole list */
  async getMany(ctx: Ctx, ids: string[]) {
    if (!ids.length) return [];
    const heads = await ctx.tx.select({ h: dispatches, docType: documents.docType, number: documents.number, status: documents.status, client: clients.name, plant: plants.name }).from(dispatches)
      .innerJoin(documents, eq(documents.id, dispatches.id)).innerJoin(clients, eq(clients.id, dispatches.clientId)).innerJoin(plants, eq(plants.id, dispatches.plantId)).where(inArray(dispatches.id, ids));
    const headOf = new Map(heads.map((x) => [x.h.id, x]));
    const all = await ctx.tx.select({
      line: dispatchLines, orderNo: sql<string>`(select number from documents od where od.id = ${qualified(dispatchLines.orderId)})`,
      sobNo: sql<string | null>`(select number from documents sd where sd.id = ${qualified(dispatchLines.sobId)})`,
    }).from(dispatchLines).where(inArray(dispatchLines.dispatchId, ids)).orderBy(asc(dispatchLines.lineNo));
    const linesOf = groupBy(all, (l) => l.line.dispatchId);
    const packed = await this.packedQty(ctx, ids);
    return ids.flatMap((id) => {
      const head = headOf.get(id);
      if (!head) return [];
      const lines = linesOf.get(id) ?? [];
      const { tenantId: _t, grossWeight, ...rest } = head.h;
      return [{
        ...rest, number: this.docs.labelOf(head.docType, head.number), status: head.status, grossWeight: Number(grossWeight), client: head.client, clientName: head.client, plantName: head.plant,
        totalQty: lines.reduce((t, l) => t + l.line.quantity, 0),
        lines: lines.map(({ line: l, orderNo, sobNo }) => ({
          id: l.id, lineNo: l.lineNo, orderId: l.orderId, orderNo, sobId: l.sobId, sobNo, batchId: l.batchId, batchNo: l.batchName, productName: l.productName,
          ordered: l.ordered, produced: l.produced, alreadyDisp: l.alreadyDispatched, balance: l.balance, dispatchQty: l.quantity, uom: 'PCS', status: l.lineStatus, fgBatch: l.fgBatch,
          packedQty: packed.get(l.id) ?? 0,
          // Its delivery (0306): damaged and short on arrival
          damagedQty: l.damagedQty, shortQty: l.shortQty, shortOwed: l.shortOwed,
        })),
      }];
    });
  }

  /**
   * Dispatches of the caller's plants, newest first; searched by number, challan, client, PO, vehicle, transporter, LR;
   * status: one or several (comma-separated: draft,dispatched is every one not cancelled), all or none: every status
   */
  async list(ctx: Ctx, query: { q?: string; status?: string; clientId?: string; page?: string; limit?: string }, scope: Scope) {
    const paging = parsePaging(query);
    if (scope !== 'all' && !scope.companyIds.length && !scope.plantIds.length) return paged([], 0, paging);
    const q = typeof query.q === 'string' ? query.q.trim() : '';
    const where = and(
      scopeSql(scope),
      oneOf(documents.status, statusesOf(query.status)),
      query.clientId ? eq(dispatches.clientId, idOf(query.clientId, 'client')) : undefined,
      q ? or(ilike(documents.number, likeText(q)), ilike(dispatches.challanNo, likeText(q)), ilike(clients.name, likeText(q)), ilike(dispatches.poNo, likeText(q)),
        ilike(dispatches.vehicleNo, likeText(q)), ilike(dispatches.transporter, likeText(q)), ilike(dispatches.lrDocketNo, likeText(q))) : undefined,
    );
    const rows = await ctx.tx.select({
      id: dispatches.id, number: documents.number, status: documents.status, challanNo: dispatches.challanNo, challanDate: dispatches.challanDate, clientId: dispatches.clientId,
      client: clients.name, poNo: dispatches.poNo, vehicleNo: dispatches.vehicleNo, transporter: dispatches.transporter, lrDocketNo: dispatches.lrDocketNo, plantId: dispatches.plantId,
      dispatchedAt: dispatches.dispatchedAt, createdAt: dispatches.createdAt,
      totalQty: sql<number>`(select coalesce(sum(quantity), 0)::int from dispatch_lines dl where dl.dispatch_id = ${qualified(dispatches.id)})`,
      orders: sql<string[]>`(select coalesce(array_agg(distinct od.number), '{}') from dispatch_lines dl join documents od on od.id = dl.order_id where dl.dispatch_id = ${qualified(dispatches.id)})`,
    }).from(dispatches).innerJoin(documents, eq(documents.id, dispatches.id)).innerJoin(clients, eq(clients.id, dispatches.clientId))
      .where(where).orderBy(desc(documents.createdAt)).limit(paging.limit).offset(paging.offset);
    const [{ total }] = await ctx.tx.select({ total: sql<number>`count(*)::int` }).from(dispatches).innerJoin(documents, eq(documents.id, dispatches.id))
      .innerJoin(clients, eq(clients.id, dispatches.clientId)).where(where);
    return paged(rows, total, paging);
  }
}
