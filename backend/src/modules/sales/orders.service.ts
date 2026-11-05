import { randomUUID } from 'node:crypto';
import { likeText } from '../../common/like';
import { Injectable } from '@nestjs/common';
import { and, asc, desc, eq, ilike, inArray, ne, notInArray, or, sql } from 'drizzle-orm';
import { dateRangeOf, documentNumbersOf, idsOf, ListFilterQuery, onDates, oneOf, statusesOf } from '../../common/list-filters';
import { statusCountsOf, TabCounts } from '../../common/list-counts';
import { paged, Paging, parsePaging } from '../../common/paging';
import { AuditService } from '../../core/audit/audit.service';
import { diff } from '../../core/audit/diff';
import { DocumentService } from '../../core/documents/documents.service';
import { DomainError } from '../../core/domain-error';
import { SettingsService } from '../../core/settings/settings.service';
import { normaliseGstin } from '../../core/tax/gstin';
import { placeOfSupplyView } from '../../core/tax/place-of-supply';
import { Ctx } from '../../db/db.service';
import { categoryPaperTypes, clientAddresses, clients, companies, documents, orderBatches, orderModes, ordersReceived, plants, products } from '../../db/schema';
import { localToday } from '../../common/local-dates';
import { optionalText } from '../../common/fields';
import { ProductsService } from '../masters/products.service';
import { inScope, DataScope } from '../../core/authz/data-scope';
import { ARTWORK_KINDS, BATCH_MODES, Batch, BatchInput, checkBatches, checkOrderDates, quantityOf } from './domain/order-rules';
import { dateOf } from '../../common/fields';
import { JOB_CARD, OR, QuantityChange } from './order-flow-hooks';

export const ORDER_MAX_DAYS_BACK = 'orders.max_days_back';

export interface OrderInput {
  plantId?: string;
  orderDate?: string;
  orderModeId?: string;
  poNo?: string | null;
  poDate?: string | null;
  clientId?: string;
  productId?: string;
  /** Several products: one order each, saved together (rate and GSM from each product) */
  productIds?: string[];
  paperTypeId?: string | null;
  gsm?: number;
  gsmChangeReason?: string;
  rate?: number | null;
  rateChangeReason?: string;
  quantity?: number;
  batchRequired?: boolean;
  batchMode?: string;
  batches?: BatchInput[];
  deliveryClientId?: string | null;
  deliveryAddressId?: string | null;
  consigneeName?: string | null;
  consigneeAddress?: string | null;
  consigneeGstin?: string | null;
  artworkKind?: string;
  artworkNumber?: string | null;
  etcDays?: number;
  extraNotes?: string | null;
  reason?: string;
}

const FIELDS = ['orderDate', 'orderModeId', 'poNo', 'poDate', 'clientId', 'productId', 'categoryId', 'paperTypeId', 'gsm', 'rate', 'quantity', 'batchRequired', 'batchMode',
  'deliveryClientId', 'deliveryAddressId', 'deliveryAddress', 'consigneeName', 'consigneeAddress', 'consigneeGstin', 'artworkKind', 'artworkNumber', 'etcDays', 'extraNotes'] as const;
/** The order list's tabs for its counts: its statuses (the Order Received report's pending / completed / deleted are pending, complete, cancelled) */
export const ORDER_TABS = ['pending', 'complete', 'closed', 'cancelled'] as const;

/** Fixed once the order is complete (its SOB is made for this client and product at this plant) */
const FIXED_AFTER_COMPLETE = ['plantId', 'clientId', 'productId'] as const;

const n = (v: string | null) => (v === null ? null : Number(v));
const addressText = (a: { name: string | null; address: string; city: string | null; district: string | null; state: string | null; pincode: string | null; country: string }) =>
  [a.name, a.address, a.city, a.district, [a.state, a.pincode].filter(Boolean).join(' '), a.country === 'India' ? null : a.country].filter(Boolean).join(', ');

/** The order list's filters (the current app's Order Received report's, and the Pending Qty report's category / paper type) */
/** number: one order number or several (comma-separated), as the current screens look an order up by its OR number */
export type OrderListQuery = ListFilterQuery & { clientId?: string; productId?: string; categoryId?: string; paperTypeId?: string; plantId?: string; number?: string };

/**
 * Orders received (doc type OR, OR-{#} as the current app): taken in pending, completed (its SOB is made then), back
 * to pending only while it has no open SOB, cancelled only while nothing made from it is open. The order owns the
 * commercial figures: client, product, quantity and batches, rate and GSM, delivery. A rate or GSM other than the
 * product's is recorded on the product from here (source order_received, from the order's date) and applies to new
 * orders only (user decision 2026-10-30: no rewriting of open orders). Not edited once a Job Card is open on it.
 * Closed once fully dispatched (asked by the dispatch module), back to complete when that no longer holds.
 */
@Injectable()
export class OrdersService {
  constructor(
    private readonly docs: DocumentService,
    private readonly audit: AuditService,
    private readonly settings: SettingsService,
    private readonly products: ProductsService,
  ) {}

  private async plant(ctx: Ctx, plantId: string | undefined) {
    if (!plantId) throw new DomainError('Which plant makes it? (plantId)', 422);
    const [p] = await ctx.tx.select({ id: plants.id, companyId: plants.companyId, timeZone: companies.timeZone }).from(plants)
      .innerJoin(companies, eq(companies.id, plants.companyId)).where(eq(plants.id, plantId)).limit(1);
    if (!p) throw new DomainError('Plant not found', 404);
    return p;
  }

  private async active<T extends { status: number; name: string }>(rows: T[], what: string): Promise<T> {
    const [row] = rows;
    if (!row) throw new DomainError(`${what} not found`, 404);
    if (row.status !== 1) throw new DomainError(`${what} ${row.name} is inactive`, 422);
    return row;
  }

  /** The order's values, checked against its masters (`before`: the order being edited) */
  private async values(ctx: Ctx, input: OrderInput, today: string, before?: Awaited<ReturnType<OrdersService['get']>>) {
    const pick = <K extends keyof OrderInput>(k: K, fallback: unknown) => (input[k] === undefined ? fallback : input[k]);
    const orderDate = dateOf(pick('orderDate', before?.orderDate ?? today), 'The order date') as string;
    const poDate = dateOf(pick('poDate', before?.poDate ?? null), 'The PO date');
    const maxDaysBack = (await this.settings.get<number>(ctx, ORDER_MAX_DAYS_BACK)).value;
    // An edit checks the dates again only when they change
    const datesChanged = !before || orderDate !== before.orderDate || poDate !== before.poDate;
    if (datesChanged) checkOrderDates(orderDate, poDate, today, { creating: !before, maxDaysBack });

    const orderModeId = pick('orderModeId', before?.orderModeId) as string | undefined;
    if (!orderModeId) throw new DomainError('How did the order come? (orderModeId)', 422);
    if (orderModeId !== before?.orderModeId) await this.active(await ctx.tx.select({ status: orderModes.status, name: orderModes.name }).from(orderModes).where(eq(orderModes.id, orderModeId)).limit(1), 'Order mode');

    const clientId = pick('clientId', before?.clientId) as string | undefined;
    if (!clientId) throw new DomainError('Which client ordered? (clientId)', 422);
    const client = clientId === before?.clientId ? null : await this.active(await ctx.tx.select({ status: clients.status, name: clients.name }).from(clients).where(eq(clients.id, clientId)).limit(1), 'Client');

    const productId = pick('productId', before?.productId) as string | undefined;
    if (!productId) throw new DomainError('Which product? (productId)', 422);
    const product = await this.products.get(ctx, productId);
    if (productId !== before?.productId) {
      if (product.status !== 1) throw new DomainError(`Product ${product.name} is inactive`, 422);
      if (product.client.id !== clientId) throw new DomainError(`Product ${product.code} (${product.name}) is ${product.client.name}'s, not ${client?.name ?? 'this client'}'s`, 422);
    }
    const paperTypeId = pick('paperTypeId', before?.paperTypeId ?? null) as string | null;
    if (paperTypeId && paperTypeId !== before?.paperTypeId) {
      const [allowed] = await ctx.tx.select({ id: categoryPaperTypes.paperTypeId }).from(categoryPaperTypes)
        .where(and(eq(categoryPaperTypes.categoryId, product.categoryId), eq(categoryPaperTypes.paperTypeId, paperTypeId))).limit(1);
      if (!allowed) throw new DomainError(`That paper type is not one of the ${product.category.name} category's`, 422);
    }
    const gsm = pick('gsm', before?.gsm ?? product.gsm) as number;
    if (!(Number.isInteger(gsm) && gsm > 0 && gsm < 1000)) throw new DomainError('The GSM is a whole number from 1 to 999', 422);
    const rate = pick('rate', before?.rate ?? product.rate) as number | null;
    // Up to 4 decimals: per-piece rates such as ₹0.185 (owner decision 2026-11-03)
    if (rate !== null && !(typeof rate === 'number' && Number.isFinite(rate) && rate >= 0 && Math.abs(rate * 10000 - Math.round(rate * 10000)) < 1e-6)) throw new DomainError('The rate is 0 or more, at most 4 decimals', 422);

    const batchRequired = pick('batchRequired', before?.batchRequired ?? false) === true;
    const batchMode = String(pick('batchMode', before?.batchMode ?? 'auto'));
    if (!(BATCH_MODES as readonly string[]).includes(batchMode)) throw new DomainError(`The batch mode is ${BATCH_MODES.join(' or ')}`, 422);
    const batches: Batch[] = input.batches === undefined ? (before?.batches ?? []) : checkBatches(input.batches);
    if (batchRequired && !batches.length) throw new DomainError('This order is in batches: give at least one batch', 422);
    if (!batchRequired && batches.length) throw new DomainError('Batches are given but the order is not in batches (batchRequired)', 422);
    const quantity = quantityOf(input.quantity === undefined && before && !batches.length ? before.quantity : input.quantity, batches);

    const deliveryClientId = pick('deliveryClientId', before?.deliveryClientId ?? null) as string | null;
    const deliveryAddressId = pick('deliveryAddressId', before?.deliveryAddressId ?? null) as string | null;
    let deliveryAddress = before?.deliveryAddress ?? null;
    if (deliveryAddressId && !deliveryClientId) throw new DomainError('A delivery address needs the client it belongs to (deliveryClientId)', 422);
    if (deliveryClientId !== (before?.deliveryClientId ?? null) || deliveryAddressId !== (before?.deliveryAddressId ?? null)) {
      deliveryAddress = null;
      if (deliveryClientId) await this.active(await ctx.tx.select({ status: clients.status, name: clients.name }).from(clients).where(eq(clients.id, deliveryClientId)).limit(1), 'Delivery client');
      if (deliveryAddressId) {
        const [a] = await ctx.tx.select().from(clientAddresses).where(eq(clientAddresses.id, deliveryAddressId)).limit(1);
        if (!a || a.clientId !== deliveryClientId) throw new DomainError('That address is not one of the delivery client\'s', 422);
        // The address as it is today: the order keeps where it was to go
        deliveryAddress = addressText(a);
      }
    }
    const gstinText = optionalText(pick('consigneeGstin', before?.consigneeGstin ?? null), 'Consignee GSTIN', 20);

    const artworkKind = String(pick('artworkKind', before?.artworkKind ?? 'new'));
    if (!(ARTWORK_KINDS as readonly string[]).includes(artworkKind)) throw new DomainError(`The artwork is ${ARTWORK_KINDS.join(' or ')}`, 422);
    const artworkNumber = optionalText(pick('artworkNumber', before?.artworkNumber ?? null), 'Artwork number', 20);
    if (artworkKind === 'repeat' && !artworkNumber) throw new DomainError('A repeat order names the artwork number it repeats', 422);
    const etcDays = pick('etcDays', before?.etcDays ?? 15) as number;
    if (!(Number.isInteger(etcDays) && etcDays >= 1 && etcDays <= 99)) throw new DomainError('The ETC (estimated days to complete) is a whole number from 1 to 99', 422);

    return {
      product,
      batches,
      row: {
        orderDate, orderModeId, poNo: optionalText(pick('poNo', before?.poNo ?? null), 'PO number', 50), poDate, clientId, productId, categoryId: product.categoryId, paperTypeId,
        gsm, rate, quantity, batchRequired, batchMode, deliveryClientId, deliveryAddressId, deliveryAddress,
        consigneeName: optionalText(pick('consigneeName', before?.consigneeName ?? null), 'Consignee name', 200),
        consigneeAddress: optionalText(pick('consigneeAddress', before?.consigneeAddress ?? null), 'Consignee address', 500),
        consigneeGstin: gstinText ? normaliseGstin(gstinText) : null,
        artworkKind, artworkNumber, etcDays, extraNotes: optionalText(pick('extraNotes', before?.extraNotes ?? null), 'Extra notes', 2000),
      },
    };
  }

  /**
   * A design number is one product's: an order of another product may not use it (a repeat order reuses its own
   * product's, as the current ArtWork check)
   */
  private async assertArtworkNumberFree(ctx: Ctx, artworkNumber: string | null, productId: string, exceptId?: string) {
    if (!artworkNumber) return;
    const [other] = await ctx.tx.select({ number: documents.number, productId: ordersReceived.productId }).from(ordersReceived)
      .innerJoin(documents, eq(documents.id, ordersReceived.id))
      .where(and(sql`lower(${ordersReceived.artworkNumber}) = lower(${artworkNumber})`, ne(ordersReceived.productId, productId), ne(documents.status, 'cancelled'),
        exceptId ? ne(ordersReceived.id, exceptId) : undefined)).limit(1);
    if (other) throw new DomainError(`Artwork number ${artworkNumber} is already another product's (${other.number})`, 409);
  }

  /** The product's rate and GSM follow the order when it agrees others (recorded on the product, from the order's date) */
  private async followOnProduct(ctx: Ctx, input: OrderInput, v: Awaited<ReturnType<OrdersService['values']>>, number: string) {
    const changes: Parameters<ProductsService['update']>[2] = {};
    if (v.row.rate !== v.product.rate && v.row.rate !== null) Object.assign(changes, { rate: v.row.rate, rateChangeReason: input.rateChangeReason, rateEffectiveDate: v.row.orderDate });
    if (v.row.gsm !== v.product.gsm) Object.assign(changes, { gsm: v.row.gsm, gsmChangeReason: input.gsmChangeReason, gsmEffectiveDate: v.row.orderDate });
    if (Object.keys(changes).length) await this.products.update(ctx, v.product.id, changes, { source: 'order_received', ref: number });
  }

  private async saveBatches(ctx: Ctx, orderId: string, batches: Batch[]) {
    const kept = batches.filter((b) => b.id).map((b) => b.id as string);
    await ctx.tx.delete(orderBatches).where(and(eq(orderBatches.orderId, orderId), kept.length ? notInArray(orderBatches.id, kept) : undefined));
    // Names may swap between kept batches: clear them first, then write
    if (kept.length) await ctx.tx.update(orderBatches).set({ name: sql`'~' || ${orderBatches.id}::text` }).where(inArray(orderBatches.id, kept));
    for (const [i, b] of batches.entries()) {
      const fields = { lineNo: i + 1, name: b.name, quantity: b.quantity, mfgDate: b.mfgDate, expDate: b.expDate, duration: b.duration };
      if (b.id) await ctx.tx.update(orderBatches).set(fields).where(and(eq(orderBatches.id, b.id), eq(orderBatches.orderId, orderId)));
      else await ctx.tx.insert(orderBatches).values({ tenantId: ctx.tenantId, orderId, ...fields });
    }
  }

  /** A new order, pending; several products give one order each, saved together */
  async create(ctx: Ctx, input: OrderInput): Promise<Awaited<ReturnType<OrdersService['get']>>[]> {
    const plant = await this.plant(ctx, input.plantId);
    const today = localToday(plant.timeZone);
    const productIds = input.productIds ?? (input.productId ? [input.productId] : []);
    if (!productIds.length) throw new DomainError('Which product? (productId)', 422);
    if (new Set(productIds).size !== productIds.length) throw new DomainError('A product is listed twice', 422);
    if (input.productIds && input.productIds.length > 1 && (input.rate !== undefined || input.gsm !== undefined)) {
      throw new DomainError('Several products take each product\'s own rate and GSM: change them on each order afterwards', 422);
    }
    const made = [];
    for (const productId of productIds) {
      const v = await this.values(ctx, { ...input, productId }, today);
      await this.assertArtworkNumberFree(ctx, v.row.artworkNumber, productId);
      const id = randomUUID();
      const { number } = await this.docs.register(ctx, { id, docType: OR, companyId: plant.companyId, plantId: plant.id });
      await ctx.tx.insert(ordersReceived).values({ id, tenantId: ctx.tenantId, companyId: plant.companyId, plantId: plant.id, ...v.row, rate: v.row.rate === null ? null : String(v.row.rate), createdBy: ctx.userId });
      await this.saveBatches(ctx, id, v.batches.map((b) => ({ ...b, id: null })));
      await this.followOnProduct(ctx, input, v, number as string);
      made.push(await this.get(ctx, id));
    }
    return made;
  }

  /** Lock the order row: steps that change it or the documents made from it are taken one at a time */
  async lock(ctx: Ctx, id: string) {
    const res = await ctx.tx.execute(sql`select id from orders_received where id = ${id} for update`);
    if (!res.rows.length) throw new DomainError('Order not found', 404);
    return this.get(ctx, id);
  }

  private async assertEditable(ctx: Ctx, order: Awaited<ReturnType<OrdersService['get']>>, quantityOnly: boolean) {
    if (order.status === 'cancelled') throw new DomainError(`${order.number} is cancelled`, 409);
    // Fully dispatched: only Update Quantity (dispatch follows it: a larger quantity opens it for dispatch again)
    if (order.status === 'closed' && !quantityOnly) throw new DomainError(`${order.number} is closed (fully dispatched): it can't be edited`, 409);
    // The quantity alone may still change (Update Quantity): an open Job Card follows it through the order increase
    if (quantityOnly) return;
    const cards = (await this.docs.openSuccessors(ctx, order.id)).filter((f) => f.docType === JOB_CARD);
    if (cards.length) throw new DomainError(`${order.number} can't be edited: Job Card ${cards.map((c) => c.label).join(', ')} is open on it`, 409);
  }

  /**
   * An edit (not once a Job Card is open on it; client, product and plant only while pending). quantityOnly: Update
   * Quantity, which changes only the quantity and batches and may do so with a Job Card open. Returns the quantity
   * change, if any, for the documents made from the order to follow
   */
  async update(ctx: Ctx, id: string, input: OrderInput, { quantityOnly = false }: { quantityOnly?: boolean } = {}): Promise<{ order: Awaited<ReturnType<OrdersService['get']>>; quantityChange: QuantityChange | null }> {
    const before = await this.lock(ctx, id);
    if (quantityOnly && Object.keys(input).some((k) => !['quantity', 'batches', 'reason'].includes(k))) throw new Error('Update Quantity changes only the quantity and batches');
    await this.assertEditable(ctx, before, quantityOnly);
    if (before.status !== 'pending') {
      for (const field of FIXED_AFTER_COMPLETE) {
        if (input[field] !== undefined && input[field] !== before[field]) throw new DomainError(`${before.number} is complete: its ${field.replace(/Id$/, '')} can't change (cancel it and take a new order)`, 409);
      }
    }
    if (input.plantId !== undefined && input.plantId !== before.plantId) throw new DomainError('An order\'s plant can\'t change: cancel it and take a new order', 422);
    const plant = await this.plant(ctx, before.plantId);
    const v = await this.values(ctx, input, localToday(plant.timeZone), before);
    if (v.row.artworkNumber !== before.artworkNumber || v.row.productId !== before.productId) await this.assertArtworkNumberFree(ctx, v.row.artworkNumber, v.row.productId, id);
    const batchesBefore = before.batches.map(({ id: bid, name, quantity, mfgDate, expDate }) => ({ id: bid, name, quantity, mfgDate, expDate }));
    const batchesAfter = v.batches.map(({ id: bid, name, quantity, mfgDate, expDate }) => ({ id: bid, name, quantity, mfgDate, expDate }));
    const unknown = v.batches.filter((b) => b.id && !before.batches.some((x) => x.id === b.id));
    if (unknown.length) throw new DomainError(`Batch ${unknown[0].id} is not one of this order's: send a new batch without an id`, 422);
    const changes = [...diff(before, { ...before, ...v.row }, [...FIELDS]), ...(JSON.stringify(batchesBefore) !== JSON.stringify(batchesAfter) ? [{ field: 'batches', from: batchesBefore, to: batchesAfter }] : [])];
    if (!changes.length) return { order: before, quantityChange: null };
    await ctx.tx.update(ordersReceived).set({ ...v.row, rate: v.row.rate === null ? null : String(v.row.rate), updatedAt: new Date() }).where(eq(ordersReceived.id, id));
    if (changes.some((c) => c.field === 'batches')) await this.saveBatches(ctx, id, v.batches);
    await this.audit.record(ctx, { docType: OR, docId: id, action: 'update', changes, reason: optionalText(input.reason, 'Reason') });
    if (v.row.rate !== before.rate || v.row.gsm !== before.gsm) await this.followOnProduct(ctx, input, v, before.number as string);
    // Its ArtWork made, the product keeps the new design number (ProductsService.followDesignNumber; 'AW': the artwork
    // module's document type, above this one)
    if (v.row.artworkNumber && v.row.artworkNumber !== before.artworkNumber) {
      const artwork = (await this.docs.openSuccessors(ctx, id)).find((f) => f.docType === 'AW');
      if (artwork) await this.products.followDesignNumber(ctx, v.row.productId, v.row.artworkNumber, `ArtWork ${artwork.label} (${before.number})`);
    }
    const order = await this.get(ctx, id);
    return { order, quantityChange: this.quantityChangeOf(before, order, optionalText(input.reason, 'Reason')) };
  }

  /** What changed in the quantity and batches between two states of an order (null: nothing) */
  quantityChangeOf(before: Awaited<ReturnType<OrdersService['get']>>, after: Awaited<ReturnType<OrdersService['get']>>, reason: string | null): QuantityChange | null {
    const batches = after.batches.map((b) => ({ id: b.id, name: b.name, from: before.batches.find((x) => x.id === b.id)?.quantity ?? null, to: b.quantity }));
    const removedBatches = before.batches.filter((b) => !after.batches.some((x) => x.id === b.id)).map((b) => ({ id: b.id, name: b.name, from: b.quantity }));
    if (before.quantity === after.quantity && batches.every((b) => b.from === b.to) && !removedBatches.length) return null;
    return { orderId: after.id, orderNumber: after.number as string, sobId: null, from: before.quantity, to: after.quantity, batches, removedBatches, reason };
  }

  /** Completed: its SOB is made by the order flow in the same transaction */
  async markComplete(ctx: Ctx, id: string) {
    const order = await this.lock(ctx, id);
    if (order.batchRequired && !order.batches.length) throw new DomainError(`${order.number} is in batches but has none: add them first`, 422);
    await this.docs.transition(ctx, { id, action: 'complete' });
    return this.get(ctx, id);
  }

  /** Back to pending: only while nothing made from it is open (its SOB cancelled first) */
  async reopen(ctx: Ctx, id: string, reason?: string) {
    await this.lock(ctx, id);
    await this.docs.transition(ctx, { id, action: 'reopen', reason });
    return this.get(ctx, id);
  }

  /** Fully dispatched (the dispatch module asks, in its own step): closed, nothing more goes against it */
  async close(ctx: Ctx, id: string, reason: string) {
    await this.lock(ctx, id);
    // Back one stage at a time: its job comes off the floor first
    const floor = (await this.docs.openSuccessors(ctx, id)).filter((o) => ['released', 'in_production'].includes(o.status));
    if (floor.length) throw new DomainError(`Can't close this order: ${floor.map((o) => `${o.label} (${o.status.replace(/_/g, ' ')})`).join(', ')} is on the floor. Unrelease it first`, 409);
    await this.docs.transition(ctx, { id, action: 'close', reason });
    return this.get(ctx, id);
  }

  /**
   * Back to complete from closed, with a reason (at least 5 characters): a dispatch of it was cancelled, or its quantity
   * grew (the dispatch module asks), or by hand ("Reopen for dispatch", owner decision 2026-10-31: so it may go on a
   * new Job Sheet or a new dispatch). Recorded in its change log and announced (OR.reopen_dispatch)
   */
  async reopenForDispatch(ctx: Ctx, id: string, reason: string) {
    await this.lock(ctx, id);
    await this.docs.transition(ctx, { id, action: 'reopen_dispatch', reason: reason.trim() });
    return this.get(ctx, id);
  }

  /** Cancelled with a reason: only while nothing made from it is open (its SOB, ArtWork … cancelled first) */
  async cancel(ctx: Ctx, id: string, reason: string) {
    await this.lock(ctx, id);
    await this.docs.transition(ctx, { id, action: 'cancel', reason });
    await ctx.tx.update(ordersReceived).set({ cancelReason: reason.trim(), updatedAt: new Date() }).where(eq(ordersReceived.id, id));
    return this.get(ctx, id);
  }

  /**
   * A cancelled order restored (the Cancelled Records' Restore): back to the status it had, its cancel reason taken off
   * (kept in its change document); what was made from it stays as it is (a cancelled SOB is not reopened)
   */
  async restore(ctx: Ctx, id: string, reason?: string) {
    await this.lock(ctx, id);
    await this.docs.restore(ctx, { id, reason: optionalText(reason, 'Reason') ?? 'Restored from Cancelled Records' });
    await ctx.tx.update(ordersReceived).set({ cancelReason: null, updatedAt: new Date() }).where(eq(ordersReceived.id, id));
    return this.get(ctx, id);
  }

  /**
   * The order, its names and batches, and its place of supply (owner decision 2026-10-31: shown, nothing taxed yet):
   * the client's GST state against its company's, as they stand now (core/tax/place-of-supply.ts)
   */
  async get(ctx: Ctx, id: string) {
    const doc = await this.docs.get(ctx, id);
    const [h] = await ctx.tx.select().from(ordersReceived).where(eq(ordersReceived.id, id)).limit(1);
    if (!h) throw new DomainError('Order not found', 404);
    const [names] = await ctx.tx.select({
      client: clients.name, clientCode: clients.code, product: products.name, productCode: products.code, orderMode: orderModes.name,
      gstRegistrationType: clients.gstRegistrationType, clientStateCode: clients.stateCode, companyStateCode: companies.stateCode,
    }).from(ordersReceived).innerJoin(clients, eq(clients.id, ordersReceived.clientId)).innerJoin(products, eq(products.id, ordersReceived.productId))
      .innerJoin(orderModes, eq(orderModes.id, ordersReceived.orderModeId)).innerJoin(companies, eq(companies.id, ordersReceived.companyId)).where(eq(ordersReceived.id, id));
    const batches = await ctx.tx.select().from(orderBatches).where(eq(orderBatches.orderId, id)).orderBy(asc(orderBatches.lineNo));
    const { tenantId: _t, createdBy: _c, rate, ...rest } = h;
    return {
      ...rest, number: doc.label, status: doc.status, rate: n(rate), clientName: names.client, clientCode: names.clientCode, productName: names.product, productCode: names.productCode,
      orderModeName: names.orderMode, createdBy: h.createdBy,
      batches: batches.map((b) => ({ id: b.id, lineNo: b.lineNo, name: b.name, quantity: b.quantity, mfgDate: b.mfgDate, expDate: b.expDate, duration: b.duration })),
      placeOfSupply: placeOfSupplyView({ stateCode: names.companyStateCode }, { gstRegistrationType: names.gstRegistrationType, stateCode: names.clientStateCode }),
    };
  }

  /**
   * Several orders as get() gives each (the same shape, in the order of `ids`; ids of no order are left out), in a few
   * queries for a whole list page (the compatibility layer's list rows are whole orders, as the current app's)
   */
  async getMany(ctx: Ctx, ids: string[]): Promise<Awaited<ReturnType<OrdersService['get']>>[]> {
    const wanted = [...new Set(ids)];
    if (!wanted.length) return [];
    const docRows = await ctx.tx.select().from(documents).where(inArray(documents.id, wanted));
    const rows = await ctx.tx.select({
      h: ordersReceived, client: clients.name, clientCode: clients.code, product: products.name, productCode: products.code, orderMode: orderModes.name,
      gstRegistrationType: clients.gstRegistrationType, clientStateCode: clients.stateCode, companyStateCode: companies.stateCode,
    }).from(ordersReceived).innerJoin(clients, eq(clients.id, ordersReceived.clientId)).innerJoin(products, eq(products.id, ordersReceived.productId))
      .innerJoin(orderModes, eq(orderModes.id, ordersReceived.orderModeId)).innerJoin(companies, eq(companies.id, ordersReceived.companyId)).where(inArray(ordersReceived.id, wanted));
    const batchRows = await ctx.tx.select().from(orderBatches).where(inArray(orderBatches.orderId, wanted)).orderBy(asc(orderBatches.orderId), asc(orderBatches.lineNo));
    const out: Awaited<ReturnType<OrdersService['get']>>[] = [];
    for (const id of ids) {
      const doc = docRows.find((d) => d.id === id);
      const r = rows.find((x) => x.h.id === id);
      if (!doc || !r) continue;
      const { tenantId: _t, createdBy: _c, rate, ...rest } = r.h;
      out.push({
        ...rest, number: this.docs.labelOf(doc.docType, doc.number), status: doc.status, rate: n(rate), clientName: r.client, clientCode: r.clientCode, productName: r.product, productCode: r.productCode,
        orderModeName: r.orderMode, createdBy: r.h.createdBy,
        batches: batchRows.filter((b) => b.orderId === id).map((b) => ({ id: b.id, lineNo: b.lineNo, name: b.name, quantity: b.quantity, mfgDate: b.mfgDate, expDate: b.expDate, duration: b.duration })),
        placeOfSupply: placeOfSupplyView({ stateCode: r.companyStateCode }, { gstRegistrationType: r.gstRegistrationType, stateCode: r.clientStateCode }),
      });
    }
    return out;
  }

  /**
   * The orders received: searched, and filtered as the current app's Order Received report (order dates, status:
   * pending / complete / cancelled, the report's completed and deleted too) and its Pending Qty report (category, paper
   * type), by client, product or plant; within the companies and plants of `scope` (the caller's read right). The same
   * query with every row (`paging`) is its Excel export
   */
  async list(ctx: Ctx, query: OrderListQuery, scope: DataScope = 'all', paging: Paging = parsePaging(query)) {
    const where = and(this.listWhere(query, scope), oneOf(documents.status, statusesOf(query.status)));
    const base = () => ctx.tx.select({
      id: ordersReceived.id, number: documents.number, status: documents.status, orderDate: ordersReceived.orderDate, poNo: ordersReceived.poNo, clientName: clients.name,
      productName: products.name, quantity: ordersReceived.quantity, artworkKind: ordersReceived.artworkKind, artworkNumber: ordersReceived.artworkNumber,
      categoryName: sql<string>`(select c.name from categories c where c.id = ${ordersReceived.categoryId})`, plantId: ordersReceived.plantId,
    }).from(ordersReceived).innerJoin(documents, eq(documents.id, ordersReceived.id)).innerJoin(clients, eq(clients.id, ordersReceived.clientId))
      .innerJoin(products, eq(products.id, ordersReceived.productId)).where(where);
    const rows = await base().orderBy(desc(ordersReceived.orderDate), desc(documents.createdAt)).limit(paging.limit).offset(paging.offset);
    const [{ total }] = await ctx.tx.select({ total: sql<number>`count(*)::int` }).from(ordersReceived).innerJoin(documents, eq(documents.id, ordersReceived.id))
      .innerJoin(clients, eq(clients.id, ordersReceived.clientId)).innerJoin(products, eq(products.id, ordersReceived.productId)).where(where);
    return paged(rows, total, paging);
  }

  /** The list's counts per status (GET /admin/orders-received/counts): the same query but its status, each tab as the list gives it */
  async counts(ctx: Ctx, query: OrderListQuery, scope: DataScope = 'all'): Promise<TabCounts> {
    const rows = await ctx.tx.select({ status: documents.status, n: sql<number>`count(*)::int` }).from(ordersReceived).innerJoin(documents, eq(documents.id, ordersReceived.id))
      .innerJoin(clients, eq(clients.id, ordersReceived.clientId)).innerJoin(products, eq(products.id, ordersReceived.productId))
      .where(this.listWhere(query, scope)).groupBy(documents.status);
    return statusCountsOf(rows, ORDER_TABS);
  }

  /** The list's conditions but its status */
  private listWhere(query: OrderListQuery, scope: DataScope) {
    const q = typeof query.q === 'string' ? query.q.trim() : '';
    return and(
      inScope(scope, ordersReceived.companyId, ordersReceived.plantId),
      oneOf(ordersReceived.clientId, idsOf(query.clientId, 'client')),
      oneOf(ordersReceived.productId, idsOf(query.productId, 'product')),
      oneOf(ordersReceived.categoryId, idsOf(query.categoryId, 'category')),
      oneOf(ordersReceived.paperTypeId, idsOf(query.paperTypeId, 'paper type')),
      oneOf(ordersReceived.plantId, idsOf(query.plantId, 'plant')),
      oneOf(documents.number, documentNumbersOf(query.number)),
      onDates(ordersReceived.orderDate, dateRangeOf(query)),
      q ? or(ilike(documents.number, likeText(q)), ilike(ordersReceived.poNo, likeText(q)), ilike(ordersReceived.artworkNumber, likeText(q)), ilike(clients.name, likeText(q)), ilike(products.name, likeText(q))) : undefined,
    );
  }
}
