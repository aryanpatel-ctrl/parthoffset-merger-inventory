import { randomUUID } from 'node:crypto';
import { Injectable } from '@nestjs/common';
import { and, asc, eq, inArray, isNull, ne, notExists, sql } from 'drizzle-orm';
import { dateOf, optionalText } from '../../common/fields';
import { daysBetween as daysTo, localToday } from '../../common/local-dates';
import { AuditService } from '../../core/audit/audit.service';
import { DocumentService } from '../../core/documents/documents.service';
import { DomainError } from '../../core/domain-error';
import { SettingsService } from '../../core/settings/settings.service';
import { Ctx } from '../../db/db.service';
import { categoryPaperTypes, clients, companies, customerPoLines, customerPos, documents, orderModes, ordersReceived, plants, products } from '../../db/schema';
import { checkOrderDates, isRate, MAX_ETC_DAYS } from './domain/order-rules';
import { CPO } from './order-flow-hooks';
import { ORDER_PO_MONTHS_BACK, OrdersService } from './orders.service';
import { ItemPricesService } from '../masters/item-prices.service';
import { cpoStatusWord, holdReasonOf, orderStatusWord } from './domain/holds';
import { OrderProgressService } from './order-progress.service';

/** orderId: the screen's own mark of a line already ordered, used only to match it to the PO's line */
export interface CustomerPoLineInput { productId?: string; paperTypeId?: string | null; quantity?: unknown; rate?: unknown; deliveryDate?: unknown; artworkNumber?: unknown; orderId?: string | null }
type OrderedLine = { orderId: string; productId: string; productName: string; paperTypeId: string | null; quantity: number; rate: number | null; deliveryDate: string | null; artworkNumber: string | null };
export interface CustomerPoInput {
  plantId?: string; clientId?: string; orderModeId?: string; poNo?: unknown; poDate?: unknown; requestedDelivery?: unknown; notes?: unknown; lines?: CustomerPoLineInput[];
}

const blank = (v: unknown) => v === undefined || v === null || v === '';

/**
 * The customer's PO: received with its original file and product lines, a commercial request. Accepted, each line not yet
 * ordered becomes an Order, and the Order goes on from there. Changed only while received; after that each Order is its
 * own. Cancelled only with no live Order on it. A client has one PO of a number.
 */
@Injectable()
export class CustomerPosService {
  constructor(
    private readonly docs: DocumentService, private readonly orders: OrdersService, private readonly audit: AuditService, private readonly settings: SettingsService, private readonly prices: ItemPricesService,
    private readonly progress: OrderProgressService,
  ) {}

  /**
   * The lines checked: each product the client's and active, a whole quantity above 0, its rate and date if given. A
   * line with no rate takes its Item Price as ERPNext's get_price_list_rate finds it (report 2026-12-01): on the client's
   * default price list (else the selling setting's), the client's own price, else the list's, valid on the PO's date
   * (else today), per piece; none: no rate, and its Order the product's own.
   * `ordered`: the PO's lines that are already an Order (one taken directly joins a received PO too). Each stays as it
   * is, its Order kept on it: it is changed on its Order, and taken off only once that Order is cancelled
   */
  private async linesOf(ctx: Ctx, clientId: string, given: CustomerPoLineInput[] | undefined, { poDate, today, ordered = [] }: { poDate: string | null; today: string; ordered?: OrderedLine[] }) {
    if (!Array.isArray(given) || !given.length) throw new DomainError('A Customer PO has at least one product', 422);
    const orderOf = new Map<string, { number: string; status: string }>();
    if (ordered.length) {
      const rows = await ctx.tx.select({ id: documents.id, number: documents.number, status: documents.status }).from(documents).where(inArray(documents.id, ordered.map((o) => o.orderId)));
      for (const r of rows) orderOf.set(r.id, { number: r.number as string, status: r.status });
    }
    const used = new Set<string>();
    const out = [];
    for (const [i, l] of given.entries()) {
      const at = `Line ${i + 1}`;
      const kept = ordered.find((o) => !used.has(o.orderId) && (l?.orderId ? o.orderId === l.orderId : o.productId === l?.productId));
      if (kept) used.add(kept.orderId);
      const same = kept && l.productId === kept.productId && Number(l.quantity) === kept.quantity && (blank(l.rate) ? null : Number(l.rate)) === kept.rate
        && (l.paperTypeId || null) === kept.paperTypeId && (blank(l.deliveryDate) ? null : String(l.deliveryDate).slice(0, 10)) === kept.deliveryDate
        && (typeof l.artworkNumber === 'string' && l.artworkNumber.trim() ? l.artworkNumber.trim() : null) === (kept.artworkNumber ?? null);
      // Its Order cancelled, a changed line is a new one, ordered again on Accept
      if (kept && !same && orderOf.get(kept.orderId)?.status !== 'cancelled') throw new DomainError(`${at}: ${kept.productName} is already Order ${orderOf.get(kept.orderId)?.number ?? ''}: change it on that Order`, 409);
      if (kept && same) {
        const { productId, paperTypeId, quantity, rate, deliveryDate, artworkNumber, orderId } = kept;
        out.push({ lineNo: i + 1, productId, paperTypeId, quantity, rate, deliveryDate, artworkNumber: artworkNumber ?? null, orderId: orderId as string | null });
        continue;
      }
      if (!l?.productId) throw new DomainError(`${at}: choose the product. A product not in the master is added there first`, 422);
      const [p] = await ctx.tx.select({ name: products.name, status: products.status, clientId: products.clientId, categoryId: products.categoryId }).from(products).where(eq(products.id, l.productId)).limit(1);
      if (!p) throw new DomainError(`${at}: product not found`, 404);
      if (p.clientId !== clientId) throw new DomainError(`${at}: ${p.name} is another client's product`, 422);
      if (p.status !== 1) throw new DomainError(`${at}: ${p.name} is inactive`, 422);
      const quantity = Number(l.quantity);
      if (!Number.isInteger(quantity) || quantity <= 0) throw new DomainError(`${at}: the quantity is a whole number above 0`, 422);
      const rate = blank(l.rate) ? (await this.prices.sellingRate(ctx, { clientId, productId: l.productId, date: poDate ?? today }))?.rate ?? null : Number(l.rate);
      if (rate !== null && !(Number.isFinite(rate) && rate >= 0)) throw new DomainError(`${at}: the rate is a number of 0 or more`, 422);
      // As its Order takes it (Accept refused it before)
      if (rate !== null && !isRate(rate)) throw new DomainError(`${at}: the rate has at most 4 decimals`, 422);
      const paperTypeId = l.paperTypeId || null;
      if (paperTypeId) {
        const [allowed] = await ctx.tx.select({ id: categoryPaperTypes.paperTypeId }).from(categoryPaperTypes).where(and(eq(categoryPaperTypes.categoryId, p.categoryId), eq(categoryPaperTypes.paperTypeId, paperTypeId))).limit(1);
        if (!allowed) throw new DomainError(`${at}: that paper type is not one of the ones ${p.name}'s category uses`, 422);
      }
      const deliveryDate = blank(l.deliveryDate) ? null : dateOf(l.deliveryDate, `${at}: the delivery date`);
      // As the PO's own delivery date (2026-11-26: a line's was taken before the PO date)
      if (deliveryDate && poDate && deliveryDate < poDate) throw new DomainError(`${at}: the delivery date can't be before the PO date`, 422);
      if (deliveryDate && daysTo(today, deliveryDate) > MAX_ETC_DAYS) throw new DomainError(`${at}: the delivery date is more than ${MAX_ETC_DAYS} days away: an Order is made within that`, 422);
      // The client's artwork number (owner 2026-11-26), as the Order keeps it
      const artworkNumber = optionalText(l.artworkNumber, `${at}: the artwork number`, 20);
      out.push({ lineNo: i + 1, productId: l.productId, paperTypeId, quantity, rate, deliveryDate, artworkNumber, orderId: null as string | null });
    }
    const dropped = ordered.find((o) => !used.has(o.orderId) && orderOf.get(o.orderId)?.status !== 'cancelled');
    if (dropped) throw new DomainError(`${dropped.productName} is already Order ${orderOf.get(dropped.orderId)?.number ?? ''}: it stays on this PO. Cancel that Order first to take it off`, 409);
    return out;
  }

  private async header(ctx: Ctx, input: CustomerPoInput) {
    if (!input.clientId) throw new DomainError('Which client sent it?', 422);
    const [client] = await ctx.tx.select({ status: clients.status, name: clients.name }).from(clients).where(eq(clients.id, input.clientId)).limit(1);
    if (!client) throw new DomainError('Client not found', 404);
    if (client.status !== 1) throw new DomainError(`${client.name} is inactive`, 422);
    if (!input.orderModeId) throw new DomainError('How did the PO come?', 422);
    const [mode] = await ctx.tx.select({ id: orderModes.id, name: orderModes.name, status: orderModes.status }).from(orderModes).where(eq(orderModes.id, input.orderModeId)).limit(1);
    if (!mode) throw new DomainError('Order mode not found', 404);
    if (mode.status !== 1) throw new DomainError(`Order mode ${mode.name} is inactive`, 422);
    if (!input.plantId) throw new DomainError('Which plant makes it?', 422);
    const [plant] = await ctx.tx.select({ id: plants.id, companyId: plants.companyId, timeZone: companies.timeZone }).from(plants).innerJoin(companies, eq(companies.id, plants.companyId)).where(eq(plants.id, input.plantId)).limit(1);
    if (!plant) throw new DomainError('Plant not found', 404);
    const poNo = typeof input.poNo === 'string' ? input.poNo.trim() : '';
    if (!poNo) throw new DomainError('The customer\'s PO number is needed', 422);
    if (poNo.length > 50) throw new DomainError('The PO number is at most 50 characters', 422);
    const poDate = blank(input.poDate) ? null : dateOf(input.poDate, 'The PO date');
    const requestedDelivery = blank(input.requestedDelivery) ? null : dateOf(input.requestedDelivery, 'The delivery date');
    if (poDate && requestedDelivery && requestedDelivery < poDate) throw new DomainError('The delivery date can\'t be before the PO date', 422);
    // A PO is dated when the client sent it (owner 2026-11-26: one dated 1 Mar 2027 was taken)
    const today = localToday(plant.timeZone);
    if (poDate && poDate > today) throw new DomainError('The PO date can\'t be in the future: the date the client sent it', 422);
    // The limits its Orders are taken with on Accept (dated today), checked now, not only then
    if (poDate) {
      const poMonthsBack = (await this.settings.get<number>(ctx, ORDER_PO_MONTHS_BACK, { companyId: plant.companyId, plantId: plant.id })).value;
      checkOrderDates(today, poDate, today, { creating: true, maxDaysBack: 0, poMonthsBack });
    }
    if (requestedDelivery && daysTo(today, requestedDelivery) > MAX_ETC_DAYS) throw new DomainError(`The delivery date is more than ${MAX_ETC_DAYS} days away: an Order is made within that`, 422);
    return { plant, today, row: { plantId: plant.id, companyId: plant.companyId, clientId: input.clientId, orderModeId: input.orderModeId, poNo, poDate, requestedDelivery, notes: optionalText(input.notes, 'Notes', 2000) } };
  }

  private async assertFree(ctx: Ctx, clientId: string, poNo: string, exceptId?: string) {
    await ctx.tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${`cpo:${ctx.tenantId}:${clientId}:${poNo.toLowerCase()}`}, 0))`);
    const [other] = await ctx.tx.select({ id: customerPos.id, number: documents.number }).from(customerPos).innerJoin(documents, eq(documents.id, customerPos.id))
      .where(and(eq(customerPos.clientId, clientId), sql`lower(btrim(${customerPos.poNo})) = ${poNo.toLowerCase()}`, exceptId ? ne(customerPos.id, exceptId) : undefined)).limit(1);
    if (other) throw new DomainError(`This client's PO ${poNo} is already entered (${other.number})`, 409);
  }

  private async putLines(ctx: Ctx, poId: string, lines: Awaited<ReturnType<CustomerPosService['linesOf']>>) {
    await ctx.tx.delete(customerPoLines).where(eq(customerPoLines.poId, poId));
    if (lines.length) await ctx.tx.insert(customerPoLines).values(lines.map((l) => ({ tenantId: ctx.tenantId, poId, ...l, rate: l.rate === null ? null : String(l.rate) })));
  }

  async create(ctx: Ctx, input: CustomerPoInput) {
    const { row, today } = await this.header(ctx, input);
    const lines = await this.linesOf(ctx, row.clientId, input.lines, { poDate: row.poDate, today });
    await this.assertFree(ctx, row.clientId, row.poNo);
    const id = randomUUID();
    await this.docs.register(ctx, { id, docType: CPO, companyId: row.companyId, plantId: row.plantId });
    await ctx.tx.insert(customerPos).values({ id, tenantId: ctx.tenantId, ...row, createdBy: ctx.userId });
    await this.putLines(ctx, id, lines);
    await this.audit.record(ctx, { docType: CPO, docId: id, action: 'create', changes: [{ field: 'poNo', from: null, to: row.poNo }] });
    return this.get(ctx, id);
  }

  /** The PO row locked: a change, an accept and a cancel are taken one at a time (two Accepts never both make the Orders) */
  private async locked(ctx: Ctx, id: string) {
    const res = await ctx.tx.execute(sql`select id from customer_pos where id = ${id} for update`);
    if (!res.rows.length) throw new DomainError('Customer PO not found', 404);
    return this.get(ctx, id);
  }

  /**
   * Only while received: once accepted each Order is changed on its own. Every change is kept in its history (owner
   * 2026-11-09): the header's fields and the lines as they were and became
   */
  async update(ctx: Ctx, id: string, input: CustomerPoInput) {
    const before = await this.locked(ctx, id);
    if (before.status !== 'received') throw new DomainError(`${before.number} is ${before.status}: change its Orders instead`, 409);
    const { row, today } = await this.header(ctx, { ...before, ...input, lines: undefined });
    // An Order taken directly may already be on a received PO: its line keeps it (a Change dropped it, and Accept made the Order again)
    const ordered = before.lines.flatMap((l) => (l.orderId ? [{ ...l, orderId: l.orderId }] : []));
    const lines = await this.linesOf(ctx, row.clientId, input.lines ?? before.lines, { poDate: row.poDate, today, ordered });
    await this.assertFree(ctx, row.clientId, row.poNo, id);
    await ctx.tx.update(customerPos).set({ ...row, updatedAt: new Date() }).where(eq(customerPos.id, id));
    await this.putLines(ctx, id, lines);
    const lineOf = (l: { productId: string; paperTypeId: string | null; quantity: number; rate: number | null; deliveryDate: string | null; artworkNumber?: string | null }) => ({ productId: l.productId, paperTypeId: l.paperTypeId, quantity: l.quantity, rate: l.rate, artworkNumber: l.artworkNumber ?? null, deliveryDate: l.deliveryDate });
    const changes = [
      ...(['poNo', 'poDate', 'requestedDelivery', 'notes', 'clientId', 'orderModeId', 'plantId'] as const)
        .filter((k) => String((before as Record<string, unknown>)[k] ?? '') !== String((row as Record<string, unknown>)[k] ?? ''))
        .map((k) => ({ field: k, from: (before as Record<string, unknown>)[k] ?? null, to: (row as Record<string, unknown>)[k] ?? null })),
      ...(JSON.stringify(before.lines.map(lineOf)) !== JSON.stringify(lines.map(lineOf)) ? [{ field: 'lines', from: before.lines.map(lineOf), to: lines.map(lineOf) }] : []),
    ];
    if (changes.length) await this.audit.record(ctx, { docType: CPO, docId: id, action: 'update', changes });
    return this.get(ctx, id);
  }

  /** Accepted: one Order for each line not yet ordered, all or none, the PO's own figures carried to it */
  async accept(ctx: Ctx, id: string) {
    const po = await this.locked(ctx, id);
    if (po.status !== 'received') throw new DomainError(`${po.number} is ${po.status}: only a received PO is accepted`, 409);
    const open = await ctx.tx.select().from(customerPoLines).where(and(eq(customerPoLines.poId, id), isNull(customerPoLines.orderId))).orderBy(asc(customerPoLines.lineNo));
    const [{ timeZone }] = await ctx.tx.select({ timeZone: companies.timeZone }).from(companies).where(eq(companies.id, po.companyId));
    const today = localToday(timeZone);
    for (const l of open) {
      // An Order of this PO and product whose line lost it (a Change before this was fixed): the line takes it back, no second Order
      const [lost] = await ctx.tx.select({ id: ordersReceived.id }).from(ordersReceived).innerJoin(documents, eq(documents.id, ordersReceived.id))
        .where(and(eq(ordersReceived.customerPoId, id), eq(ordersReceived.productId, l.productId), ne(documents.status, 'cancelled'),
          notExists(ctx.tx.select({ one: sql`1` }).from(customerPoLines).where(eq(customerPoLines.orderId, ordersReceived.id))))).limit(1);
      if (lost) {
        await ctx.tx.update(customerPoLines).set({ orderId: lost.id }).where(eq(customerPoLines.id, l.id));
        continue;
      }
      const due = l.deliveryDate ?? po.requestedDelivery;
      if (due && due < today) throw new DomainError(`Line ${l.lineNo}: the delivery date ${due} has passed. Change it before accepting`, 422);
      if (due && due === today) throw new DomainError(`Line ${l.lineNo}: the delivery date is today: an Order needs at least a day. Change it before accepting`, 422);
      // The Job Sheet finds an Order by its paper type
      if (!l.paperTypeId) throw new DomainError(`Line ${l.lineNo}: choose its paper type before accepting`, 422);
      const [order] = await this.orders.create(ctx, {
        ...(due ? { etcDays: daysTo(today, due) } : {}), customerPoId: id, plantId: po.plantId, orderDate: today, orderModeId: po.orderModeId, poNo: po.poNo, poDate: po.poDate, clientId: po.clientId, productId: l.productId, paperTypeId: l.paperTypeId, ...(l.artworkNumber ? { artworkNumber: l.artworkNumber } : {}), quantity: l.quantity,
        ...(l.rate === null ? {} : { rate: Number(l.rate), rateFrom: `the agreed rate of Customer PO ${po.number}` }),
      });
      await ctx.tx.update(ordersReceived).set({ customerPoId: id }).where(eq(ordersReceived.id, order.id));
      await ctx.tx.update(customerPoLines).set({ orderId: order.id, deliveryDate: due }).where(eq(customerPoLines.id, l.id));
      await this.docs.link(ctx, { fromId: id, toId: order.id, relation: 'ordered_as' });
    }
    await this.docs.transition(ctx, { id, action: 'accept' });
    return this.get(ctx, id);
  }

  /**
   * On hold, with a reason (report 2026-12-01 item 17; ERPNext: Sales Order Hold): its open Orders are held with it (one
   * already held on its own stays so); nothing is made or dispatched for them until it is resumed. Recorded on the PO
   * and on each Order
   */
  async hold(ctx: Ctx, id: string, reason: unknown) {
    const po = await this.locked(ctx, id);
    const why = holdReasonOf(reason, po.number);
    if (!['received', 'accepted'].includes(po.status)) throw new DomainError(`${po.number} is ${po.statusWord}: only an open Customer PO is put on hold`, 409);
    if (po.heldAt) throw new DomainError(`${po.number} is already on hold since ${new Date(po.heldAt).toISOString().slice(0, 10)}: ${po.holdReason}`, 409);
    if (!ctx.userId) throw new DomainError('A Customer PO is put on hold by a person', 422);
    await ctx.tx.update(customerPos).set({ heldAt: new Date(), heldBy: ctx.userId, holdReason: why, updatedAt: new Date() }).where(eq(customerPos.id, id));
    const held: string[] = [];
    for (const o of po.orders.filter((x) => ['pending', 'complete'].includes(x.status) && !x.held)) {
      await this.orders.hold(ctx, o.id, `Customer PO ${po.number} on hold: ${why}`.slice(0, 500), { withCpo: true });
      held.push(o.number as string);
    }
    await this.audit.record(ctx, { docType: CPO, docId: id, action: 'update', changes: [{ field: 'onHold', from: false, to: true }, ...(held.length ? [{ field: 'orders held', from: null, to: held }] : [])], reason: why });
    return this.get(ctx, id);
  }

  /** Resumed: the hold taken off it and off the Orders it held (an Order held on its own stays held) */
  async resume(ctx: Ctx, id: string, note?: unknown) {
    const po = await this.locked(ctx, id);
    if (!po.heldAt) throw new DomainError(`${po.number} is not on hold`, 409);
    const text = typeof note === 'string' && note.trim() ? note.trim().slice(0, 500) : null;
    await ctx.tx.update(customerPos).set({ heldAt: null, heldBy: null, holdReason: null, updatedAt: new Date() }).where(eq(customerPos.id, id));
    const withIt = await ctx.tx.select({ id: ordersReceived.id }).from(ordersReceived).where(and(eq(ordersReceived.customerPoId, id), eq(ordersReceived.heldWithCpo, true)));
    for (const o of withIt) await this.orders.resume(ctx, o.id, `Customer PO ${po.number} resumed${text ? `: ${text}` : ''}`, { withCpo: true });
    await this.audit.record(ctx, { docType: CPO, docId: id, action: 'update', changes: [{ field: 'onHold', from: true, to: false }], reason: text ?? `Resumed (was held: ${po.holdReason})` });
    return this.get(ctx, id);
  }

  /**
   * Closed short with a reason (ERPNext: Sales Order Close): the customer needs no more on it. Its complete Orders not
   * closed yet are closed short (refused while a job for one is still in production); a pending Order (no SOB yet) is
   * cancelled first. What went stays; Re-open opens them for dispatch again
   */
  async close(ctx: Ctx, id: string, reason: unknown) {
    const po = await this.locked(ctx, id);
    const why = typeof reason === 'string' ? reason.trim() : '';
    if (why.length < 5) throw new DomainError('Say why the Customer PO is closed (at least 5 characters)', 422);
    if (po.status !== 'accepted') throw new DomainError(`${po.number} is ${po.statusWord}: only a Customer PO To Deliver is closed`, 409);
    const pending = po.orders.filter((o) => o.status === 'pending');
    if (pending.length) throw new DomainError(`${po.number} can't be closed: ${pending.map((o) => o.number).join(', ')} ${pending.length === 1 ? 'is' : 'are'} still pending (no SOB yet). Cancel ${pending.length === 1 ? 'it' : 'them'} first`, 409);
    for (const o of po.orders.filter((x) => x.status === 'complete')) await this.orders.closeShort(ctx, o.id, `Customer PO ${po.number} closed: ${why}`);
    await this.docs.transition(ctx, { id, action: 'close', reason: why });
    await this.progress.refreshCpos(ctx, [id]);
    return this.get(ctx, id);
  }

  /** Re-opened with a reason: its Orders closed and not fully dispatched open for dispatch again; its status follows them */
  async reopen(ctx: Ctx, id: string, reason: unknown) {
    const po = await this.locked(ctx, id);
    const why = typeof reason === 'string' ? reason.trim() : '';
    if (why.length < 5) throw new DomainError('Say why the Customer PO is re-opened (at least 5 characters)', 422);
    if (po.status !== 'closed') throw new DomainError(`${po.number} is ${po.statusWord}: only a closed Customer PO is re-opened`, 409);
    await this.docs.transition(ctx, { id, action: 'reopen', reason: why });
    for (const o of po.orders.filter((x) => x.status === 'closed' && x.deliveredQty < x.quantity)) await this.orders.reopenForDispatch(ctx, o.id, `Customer PO ${po.number} re-opened: ${why}`);
    await this.progress.refreshCpos(ctx, [id]);
    return this.get(ctx, id);
  }

  /** Cancelled with the reason, once no live Order is on it */
  async cancel(ctx: Ctx, id: string, reason: unknown) {
    const po = await this.locked(ctx, id);
    const live = await ctx.tx.select({ number: documents.number }).from(ordersReceived).innerJoin(documents, eq(documents.id, ordersReceived.id))
      .where(and(eq(ordersReceived.customerPoId, id), ne(documents.status, 'cancelled')));
    if (live.length) throw new DomainError(`Cancel its Orders first: ${live.map((o) => o.number).join(', ')}`, 409);
    await this.docs.transition(ctx, { id, action: 'cancel', reason: typeof reason === 'string' ? reason : undefined });
    await ctx.tx.update(customerPos).set({ cancelReason: typeof reason === 'string' ? reason.trim() : null, updatedAt: new Date() }).where(eq(customerPos.id, id));
    return this.get(ctx, id);
  }

  /** Orders taken before Customer POs existed, each joined to its PO. Safe to run again */
  async adoptOrders(ctx: Ctx) {
    const rows = await ctx.tx.select().from(ordersReceived).innerJoin(documents, eq(documents.id, ordersReceived.id))
      .where(and(isNull(ordersReceived.customerPoId), ne(documents.status, 'cancelled'), sql`nullif(btrim(${ordersReceived.poNo}), '') is not null`)).orderBy(asc(documents.number));
    for (const { orders_received: o } of rows) await this.orders.joinCustomerPo(ctx, { ...o, rate: o.rate === null ? null : Number(o.rate) });
    return { joined: rows.length };
  }

  async get(ctx: Ctx, id: string) {
    const [h] = await ctx.tx.select({ po: customerPos, status: documents.status, number: documents.number, clientName: clients.name }).from(customerPos).innerJoin(documents, eq(documents.id, customerPos.id))
      .innerJoin(clients, eq(clients.id, customerPos.clientId)).where(eq(customerPos.id, id)).limit(1);
    if (!h) throw new DomainError('Customer PO not found', 404);
    const lines = await ctx.tx.select({ lineNo: customerPoLines.lineNo, paperTypeId: customerPoLines.paperTypeId, productId: customerPoLines.productId, productName: products.name, productCode: products.code, quantity: customerPoLines.quantity, rate: customerPoLines.rate, deliveryDate: customerPoLines.deliveryDate, artworkNumber: customerPoLines.artworkNumber, orderId: customerPoLines.orderId })
      .from(customerPoLines).innerJoin(products, eq(products.id, customerPoLines.productId)).where(eq(customerPoLines.poId, id)).orderBy(asc(customerPoLines.lineNo));
    const orders = await ctx.tx.select({ id: ordersReceived.id, number: documents.number, status: documents.status, quantity: ordersReceived.quantity, deliveredQty: ordersReceived.deliveredQty, perDelivered: ordersReceived.perDelivered, heldAt: ordersReceived.heldAt })
      .from(ordersReceived).innerJoin(documents, eq(documents.id, ordersReceived.id)).where(eq(ordersReceived.customerPoId, id)).orderBy(asc(documents.number));
    return {
      ...h.po, perDelivered: Number(h.po.perDelivered), status: h.status, statusWord: cpoStatusWord(h.status, h.po.heldAt), number: h.number as string, clientName: h.clientName, lines: lines.map((l) => ({ ...l, rate: l.rate === null ? null : Number(l.rate) })),
      orders: orders.map((o) => ({ ...o, perDelivered: Number(o.perDelivered), held: !!o.heldAt, statusWord: orderStatusWord(o.status, Number(o.perDelivered), o.heldAt) })),
    };
  }
}
