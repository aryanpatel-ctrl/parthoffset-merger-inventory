import { randomUUID } from 'node:crypto';
import { likeText } from '../../common/like';
import { searchTokensOf } from './domain/list-search';
import { contains, dateMatches, numberMatches } from './list-search.sql';
import { Injectable } from '@nestjs/common';
import { and, asc, desc, eq, ilike, inArray, ne, notInArray, or, sql } from 'drizzle-orm';
import { qualified } from '../../db/sql-helpers';
import { dateRangeOf, documentNumbersOf, idsOf, ListFilterQuery, onDates, oneOf, statusesOf } from '../../common/list-filters';
import { statusCountsOf, TabCounts } from '../../common/list-counts';
import { paged, Paging, parsePaging } from '../../common/paging';
import { sortOf } from '../../common/list-sort';
import { AuditService } from '../../core/audit/audit.service';
import { diff } from '../../core/audit/diff';
import { DocumentService } from '../../core/documents/documents.service';
import { DomainError } from '../../core/domain-error';
import { SettingsService } from '../../core/settings/settings.service';
import { normaliseGstin } from '../../core/tax/gstin';
import { placeOfSupplyView } from '../../core/tax/place-of-supply';
import { Ctx } from '../../db/db.service';
import { clientAddressOf } from '../masters/address-views';
import { categoryPaperTypes, clients, companies, customerPoLines, customerPos, documents, orderBatches, orderModes, ordersReceived, paperTypes, plants, products } from '../../db/schema';
import { localToday } from '../../common/local-dates';
import { optionalText } from '../../common/fields';
import { ProductsService } from '../masters/products.service';
import { inScope, DataScope } from '../../core/authz/data-scope';
import { ARTWORK_KINDS, assertExpiryAfterMfg, BATCH_MODES, Batch, BatchInput, checkBatches, checkOrderDates, isRate, MAX_ETC_DAYS, MAX_ORDER_COMMENT, monthStartBack, quantityOf } from './domain/order-rules';
import { dateOf } from '../../common/fields';
import { CPO, JOB_SHEET, WORK_ORDER, OR, QuantityChange, OrderFlowHooks } from './order-flow-hooks';
import { checkGsmReason, checkRateReason, isRealChange, MAX_GSM } from '../masters/domain/products';
import { activeReasonsOf } from '../masters/reason-views';
import { holdReasonOf, holdRefusal, orderStatusWord } from './domain/holds';

export const ORDER_MAX_DAYS_BACK = 'orders.max_days_back';
/** The plant's standard lead time in days (owner 2026-11-09, a first delivery promise): empty, no check */
export const ORDER_LEAD_DAYS = 'orders.standard_lead_days';
/** Owner 2026-11-22 (were typed in code): a new order's days to deliver when none is given, and how far back its PO may be dated */
export const ORDER_DEFAULT_DAYS = 'orders.default_days_to_deliver';
/** The batch forms' choices (owner 2026-11-22: were typed): the validity months offered, how many months back a batch may be made */
export const BATCH_VALIDITY_MONTHS = 'orders.batch_validity_months';
export const BATCH_MFG_MONTHS_BACK = 'orders.batch_mfg_months_back';
export const ORDER_PO_MONTHS_BACK = 'orders.po_max_months_back';

export interface OrderInput {
  plantId?: string;
  orderDate?: string;
  orderModeId?: string;
  poNo?: string | null;
  poDate?: string | null;
  /** The Customer PO whose line this Order comes from (it is linked by itself otherwise, from the PO number) */
  customerPoId?: string;
  clientId?: string;
  productId?: string;
  /** Several products: one order each, saved together (rate and GSM from each product) */
  productIds?: string[];
  paperTypeId?: string | null;
  gsm?: number;
  gsmChangeReason?: string;
  rate?: number | null;
  rateChangeReason?: string;
  /**
   * The rate comes from a document the platform made the order from (a Customer PO's agreed rate, owner 2026-11-22):
   * that is its reason, kept in its history, never a reason of the master's (one named "Other" may not be there)
   */
  rateFrom?: string;
  /** The same client, PO and product as an open order, taken again on purpose (the duplicate PO warning confirmed) */
  confirmDuplicate?: boolean;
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
  /** The order's own Comment (TEAM's, up to 1000 characters): kept on it and shown when it is opened again */
  comment?: string | null;
  reason?: string;
}

const FIELDS = ['orderDate', 'orderModeId', 'poNo', 'poDate', 'clientId', 'productId', 'categoryId', 'paperTypeId', 'gsm', 'rate', 'quantity', 'batchRequired', 'batchMode',
  'deliveryClientId', 'deliveryAddressId', 'deliveryAddress', 'consigneeName', 'consigneeAddress', 'consigneeGstin', 'artworkKind', 'artworkNumber', 'etcDays', 'extraNotes', 'comment'] as const;
/** The order list's tabs for its counts: its statuses (the Order Received report's pending / completed / deleted are pending, complete, cancelled) */
export const ORDER_TABS = ['pending', 'complete', 'closed', 'cancelled'] as const;

/** Fixed once the order is complete (its SOB is made for this client and product at this plant) */
const FIXED_AFTER_COMPLETE = ['plantId', 'clientId', 'productId'] as const;

const n = (v: string | null) => (v === null ? null : Number(v));
const addressText = (a: { name: string | null; address: string; city: string | null; district: string | null; state: string | null; pincode: string | null; country: string }) =>
  [a.name, a.address, a.city, a.district, [a.state, a.pincode].filter(Boolean).join(' '), a.country === 'India' ? null : a.country].filter(Boolean).join(', ');

/** The order list's filters (the current app's Order Received report's, and the Pending Qty report's category / paper type) */
/** number: one order number or several (comma-separated), as the current screens look an order up by its OR number */
/** dispatched: none / part / full (its stored per_delivered); held: true (on hold only) or false */
export type OrderListQuery = ListFilterQuery & { clientId?: string; productId?: string; categoryId?: string; paperTypeId?: string; plantId?: string; number?: string; dispatched?: string; held?: string };

/**
 * Orders received (doc type OR, OR-{#} as the current app): taken in pending, completed (its SOB is made then), back
 * to pending only while it has no open SOB, cancelled only while nothing made from it is open. The order owns the
 * commercial figures: client, product, quantity and batches, rate and GSM, delivery. A rate or GSM other than the
 * product's is recorded on the product from here (source order_received, from the order's date) and applies to new
 * orders only (user decision 2026-10-30: no rewriting of open orders). Not edited once a Work Order is open on it.
 * Closed once fully dispatched (asked by the dispatch module), back to complete when that no longer holds.
 */
@Injectable()
export class OrdersService {
  constructor(
    private readonly docs: DocumentService,
    private readonly audit: AuditService,
    private readonly settings: SettingsService,
    private readonly products: ProductsService,
    private readonly hooks: OrderFlowHooks,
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

  /**
   * The order's values, checked against its masters (`before`: the order being edited). `at`: the order's company and
   * plant, whose own settings apply (as the order form reads them)
   */
  private async values(ctx: Ctx, input: OrderInput, today: string, at: { companyId: string; plantId: string }, before?: Awaited<ReturnType<OrdersService['get']>>) {
    const pick = <K extends keyof OrderInput>(k: K, fallback: unknown) => (input[k] === undefined ? fallback : input[k]);
    const orderDate = dateOf(pick('orderDate', before?.orderDate ?? today), 'The order date') as string;
    const poDate = dateOf(pick('poDate', before?.poDate ?? null), 'The PO date');
    const maxDaysBack = (await this.settings.get<number>(ctx, ORDER_MAX_DAYS_BACK, at)).value;
    const poMonthsBack = (await this.settings.get<number>(ctx, ORDER_PO_MONTHS_BACK, at)).value;
    // An edit checks the dates again only when they change
    const datesChanged = !before || orderDate !== before.orderDate || poDate !== before.poDate;
    if (datesChanged) checkOrderDates(orderDate, poDate, today, { creating: !before, maxDaysBack, poMonthsBack });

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
      // An inactive category can't be chosen on new orders: neither can its products
      if (product.category.status !== 1) throw new DomainError(`Category ${product.category.name} is inactive: product ${product.name} can't be ordered`, 422);
    }
    const paperTypeId = pick('paperTypeId', before?.paperTypeId ?? null) as string | null;
    if (paperTypeId && paperTypeId !== before?.paperTypeId) {
      const [allowed] = await ctx.tx.select({ id: categoryPaperTypes.paperTypeId, name: paperTypes.name, status: paperTypes.status }).from(categoryPaperTypes)
        .innerJoin(paperTypes, eq(paperTypes.id, categoryPaperTypes.paperTypeId))
        .where(and(eq(categoryPaperTypes.categoryId, product.categoryId), eq(categoryPaperTypes.paperTypeId, paperTypeId))).limit(1);
      if (!allowed) throw new DomainError(`That paper type is not one of the ${product.category.name} category's`, 422);
      if (allowed.status !== 1) throw new DomainError(`Paper type ${allowed.name} is inactive`, 422);
    }
    const gsm = pick('gsm', before?.gsm ?? product.gsm) as number;
    if (!(Number.isInteger(gsm) && gsm > 0 && gsm <= MAX_GSM)) throw new DomainError(`The GSM is a whole number from 1 to ${MAX_GSM}`, 422);
    const rate = pick('rate', before?.rate ?? product.rate) as number | null;
    // Up to 4 decimals: per-piece rates such as ₹0.185 (owner decision 2026-11-03)
    if (rate !== null && !isRate(rate)) throw new DomainError('The rate is 0 or more, at most 4 decimals', 422);

    const batchRequired = pick('batchRequired', before?.batchRequired ?? false) === true;
    const batchMode = String(pick('batchMode', before?.batchMode ?? 'auto'));
    if (!(BATCH_MODES as readonly string[]).includes(batchMode)) throw new DomainError(`The batch mode is ${BATCH_MODES.join(' or ')}`, 422);
    const batches: Batch[] = input.batches === undefined ? (before?.batches ?? []) : checkBatches(input.batches);
    if (input.batches !== undefined) assertExpiryAfterMfg(batches, before?.batches);
    // A batch's manufacturing month no older than the setting allows (as the forms); a kept batch's own month stays
    if (input.batches !== undefined) {
      const mfgMonthsBack = (await this.settings.get<number>(ctx, BATCH_MFG_MONTHS_BACK, at)).value;
      const oldest = mfgMonthsBack === null || mfgMonthsBack === undefined ? null : monthStartBack(today, mfgMonthsBack);
      const tooOld = oldest && batches.find((b) => b.mfgDate && b.mfgDate < oldest && b.mfgDate !== before?.batches.find((x) => x.id === b.id)?.mfgDate);
      if (tooOld) throw new DomainError(`Batch ${tooOld.name}: its manufacturing month ${tooOld.mfgDate?.slice(0, 7)} is more than ${mfgMonthsBack} months back`, 422);
    }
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
        // One of the delivery client's addresses (Address with its Links, 0217)
        const a = await clientAddressOf(ctx, deliveryAddressId, deliveryClientId as string);
        if (!a) throw new DomainError('That address is not one of the delivery client\'s', 422);
        // The address as it is today: the order keeps where it was to go
        deliveryAddress = addressText(a);
      }
    }
    const gstinText = optionalText(pick('consigneeGstin', before?.consigneeGstin ?? null), 'Consignee GSTIN', 20);

    const artworkKind = String(pick('artworkKind', before?.artworkKind ?? 'new'));
    if (!(ARTWORK_KINDS as readonly string[]).includes(artworkKind)) throw new DomainError(`The artwork is ${ARTWORK_KINDS.join(' or ')}`, 422);
    const artworkNumber = optionalText(pick('artworkNumber', before?.artworkNumber ?? null), 'Artwork number', 20);
    if (artworkKind === 'repeat' && !artworkNumber) throw new DomainError('A repeat order names the artwork number it repeats', 422);
    const etcDays = pick('etcDays', before?.etcDays ?? (await this.settings.get<number>(ctx, ORDER_DEFAULT_DAYS, at)).value) as number;
    if (!(Number.isInteger(etcDays) && etcDays >= 1 && etcDays <= MAX_ETC_DAYS)) throw new DomainError(`The ETC (estimated days to complete) is a whole number from 1 to ${MAX_ETC_DAYS}`, 422);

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
        comment: optionalText(pick('comment', before?.comment ?? null), 'Comment', MAX_ORDER_COMMENT),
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

  /**
   * An order's own rate and GSM against the product's (owner 2026-11-09, as SAP and Dynamics 365: an order never changes
   * the master; a price typed on the order is that order's, with its reason). One that differs says why (the master's
   * reasons: Price Hike, GSM Change…), kept in the order's history; the product's rate and GSM change on the product only
   */
  private async checkAgainstMaster(ctx: Ctx, orderId: string, input: OrderInput, v: Awaited<ReturnType<OrdersService['values']>>, before?: { rate: number | null; gsm: number | null }) {
    const changes: { field: string; from: unknown; to: unknown }[] = [];
    const reasons: string[] = [];
    const rateMoved = !before || v.row.rate !== before.rate;
    const gsmMoved = !before || v.row.gsm !== before.gsm;
    if (rateMoved && isRealChange(v.product.rate, v.row.rate)) {
      reasons.push(`Rate: ${input.rateFrom?.trim() ? input.rateFrom.trim() : checkRateReason(input.rateChangeReason, await activeReasonsOf(ctx, 'rate_change'))}`);
      changes.push({ field: 'rateAgainstProduct', from: v.product.rate, to: v.row.rate });
    }
    if (gsmMoved && isRealChange(v.product.gsm, v.row.gsm)) {
      reasons.push(`GSM: ${checkGsmReason(input.gsmChangeReason, await activeReasonsOf(ctx, 'gsm_change'))}`);
      changes.push({ field: 'gsmAgainstProduct', from: v.product.gsm, to: v.row.gsm });
    }
    if (changes.length) await this.audit.record(ctx, { docType: OR, docId: orderId, action: 'update', changes, reason: reasons.join('; ') });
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
      const v = await this.values(ctx, { ...input, productId }, today, { companyId: plant.companyId, plantId: plant.id });
      await this.assertArtworkNumberFree(ctx, v.row.artworkNumber, productId);
      if (!input.customerPoId && input.confirmDuplicate !== true) await this.assertNotTwice(ctx, v.row);
      const id = randomUUID();
      await this.docs.register(ctx, { id, docType: OR, companyId: plant.companyId, plantId: plant.id });
      await ctx.tx.insert(ordersReceived).values({ id, tenantId: ctx.tenantId, companyId: plant.companyId, plantId: plant.id, ...v.row, rate: v.row.rate === null ? null : String(v.row.rate), createdBy: ctx.userId });
      await this.saveBatches(ctx, id, v.batches.map((b) => ({ ...b, id: null })));
      await this.checkAgainstMaster(ctx, id, input, v);
      if (!input.customerPoId) await this.joinCustomerPo(ctx, { id, companyId: plant.companyId, plantId: plant.id, ...v.row });
      made.push(await this.get(ctx, id));
    }
    return made;
  }

  /**
   * The duplicate PO warning (owner 2026-11-09, as SAP's V4115, a warning by default): the same client, PO number and
   * product as an open order is likely that order entered again. Refused naming it (code DUPLICATE_PO), and taken when
   * sent again confirmed (confirmDuplicate). Orders made from a Customer PO's lines are the PO's, checked there
   */
  private async assertNotTwice(ctx: Ctx, row: { clientId: string; poNo: string | null; productId: string }) {
    const poNo = row.poNo?.trim();
    if (!poNo) return;
    await ctx.tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${`order-po:${ctx.tenantId}:${row.clientId}:${poNo.toLowerCase()}:${row.productId}`}, 0))`);
    const [same] = await ctx.tx.select({ number: documents.number }).from(ordersReceived).innerJoin(documents, eq(documents.id, ordersReceived.id))
      .where(and(eq(ordersReceived.clientId, row.clientId), eq(ordersReceived.productId, row.productId), sql`lower(trim(${ordersReceived.poNo})) = ${poNo.toLowerCase()}`, ne(documents.status, 'cancelled'))).limit(1);
    if (same) throw new DomainError(`${same.number} already has this product on PO ${poNo}. Take it again as a new order? (To order more of the same, use its Update Quantity.)`, 409, 'DUPLICATE_PO');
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
    // The quantity alone may still change (Update Quantity on its SOB): its open documents follow it
    if (quantityOnly) return;
    // As TEAM's (orderReceived.service _hasConvertedJobCard, 2026-12-21 compare): once a Work Order is made for it, open or
    // completed, the order is not edited again; only a cancelled Work Order leaves it editable
    const cards = (await this.workOrdersOf(ctx, [order.id])).get(order.id) ?? [];
    if (cards.length) throw new DomainError(`The order can't be edited once its Work Order is made (${order.number}: ${cards.join(', ')})`, 409);
  }

  /**
   * The Work Orders made for these orders, each order's labels, open or completed (cancelled ones left out): one made locks
   * the order's edit. Found as the order's flow finds them (made from it at any depth: its SOB, ArtWork, Job Sheet; the
   * sheet's rows name the order), for a whole list page in one query; nothing below a Work Order is walked
   */
  async workOrdersOf(ctx: Ctx, orderIds: string[]): Promise<Map<string, string[]>> {
    const ids = [...new Set(orderIds)];
    const out = new Map<string, string[]>();
    if (!ids.length) return out;
    const res = await ctx.tx.execute<{ root: string; doc_type: string; number: string | null }>(sql`
      with recursive down(root, id, depth) as (
        select from_id, to_id, 1 from document_links where from_id in (${sql.join(ids.map((i) => sql`${i}::uuid`), sql`, `)})
        union
        select d.root, l.to_id, d.depth + 1 from document_links l join down d on l.from_id = d.id
          join documents f on f.id = d.id where d.depth < 20 and f.doc_type <> ${WORK_ORDER}
      )
      select distinct d.root, x.doc_type, x.number, x.created_at from down d join documents x on x.id = d.id
      where x.doc_type = ${WORK_ORDER} and x.status <> 'cancelled'
      order by x.created_at`);
    for (const r of res.rows) {
      const label = this.docs.labelOf(r.doc_type, r.number);
      const have = out.get(r.root) ?? [];
      if (!have.includes(label)) out.set(r.root, [...have, label]);
    }
    return out;
  }

  /**
   * An edit (not once a Work Order is made for it; client, product and plant only while pending). quantityOnly: Update
   * Quantity, which changes only the quantity and batches and may do so with a Work Order open. Returns the quantity
   * change, if any, for the documents made from the order to follow
   */
  async update(ctx: Ctx, id: string, input: OrderInput, { quantityOnly = false }: { quantityOnly?: boolean } = {}): Promise<{ order: Awaited<ReturnType<OrdersService['get']>>; quantityChange: QuantityChange | null }> {
    const before = await this.lock(ctx, id);
    if (quantityOnly && Object.keys(input).some((k) => !['quantity', 'batches', 'reason'].includes(k) && !(k === 'batchRequired' && input.batchRequired === true))) throw new DomainError('Update Quantity changes only the quantity and batches', 422);
    await this.assertEditable(ctx, before, quantityOnly);
    if (before.status !== 'pending') {
      for (const field of FIXED_AFTER_COMPLETE) {
        if (input[field] !== undefined && input[field] !== before[field]) throw new DomainError(`${before.number} is complete: its ${field.replace(/Id$/, '')} can't change (cancel it and take a new order)`, 409);
      }
    }
    if (input.plantId !== undefined && input.plantId !== before.plantId) throw new DomainError('An order\'s plant can\'t change: cancel it and take a new order', 422);
    const plant = await this.plant(ctx, before.plantId);
    const v = await this.values(ctx, input, localToday(plant.timeZone), { companyId: plant.companyId, plantId: plant.id }, before);
    if (v.row.artworkNumber !== before.artworkNumber || v.row.productId !== before.productId) await this.assertArtworkNumberFree(ctx, v.row.artworkNumber, v.row.productId, id);
    const batchesBefore = before.batches.map(({ id: bid, name, quantity, mfgDate, expDate }) => ({ id: bid, name, quantity, mfgDate, expDate }));
    const batchesAfter = v.batches.map(({ id: bid, name, quantity, mfgDate, expDate }) => ({ id: bid, name, quantity, mfgDate, expDate }));
    const unknown = v.batches.filter((b) => b.id && !before.batches.some((x) => x.id === b.id));
    if (unknown.length) throw new DomainError(`Batch ${unknown[0].id} is not one of this order's: send a new batch without an id`, 422);
    const changes = [...diff(before, { ...before, ...v.row }, [...FIELDS]), ...(JSON.stringify(batchesBefore) !== JSON.stringify(batchesAfter) ? [{ field: 'batches', from: batchesBefore, to: batchesAfter }] : [])];
    if (!changes.length) return { order: before, quantityChange: null };
    // Its Job Sheet's paper was chosen for its paper type and GSM: they change only once no Job Sheet is open on it
    const paperMoved = changes.filter((c) => c.field === 'gsm' || c.field === 'paperTypeId');
    if (before.status !== 'pending' && paperMoved.length) {
      const sheets = (await this.docs.openSuccessors(ctx, id)).filter((f) => f.docType === JOB_SHEET);
      if (sheets.length) throw new DomainError(`${before.number}'s ${paperMoved.map((c) => (c.field === 'gsm' ? 'GSM' : 'paper type')).join(' and ')} can't change: Job Sheet ${sheets.map((s) => s.label).join(', ')} is open on it. Cancel the sheet first`, 409);
    }
    await ctx.tx.update(ordersReceived).set({ ...v.row, rate: v.row.rate === null ? null : String(v.row.rate), updatedAt: new Date() }).where(eq(ordersReceived.id, id));
    if (changes.some((c) => c.field === 'batches')) await this.saveBatches(ctx, id, v.batches);
    await this.audit.record(ctx, { docType: OR, docId: id, action: 'update', changes, reason: optionalText(input.reason, 'Reason') });
    if (v.row.rate !== before.rate || v.row.gsm !== before.gsm) await this.checkAgainstMaster(ctx, id, input, v, before);
    // Its ArtWork made, the product keeps the new design number (ProductsService.followDesignNumber; 'AW': the artwork
    // module's document type, above this one)
    if (v.row.artworkNumber && v.row.artworkNumber !== before.artworkNumber) {
      const artwork = (await this.docs.openSuccessors(ctx, id)).find((f) => f.docType === 'AW');
      if (artwork) await this.products.followDesignNumber(ctx, v.row.productId, v.row.artworkNumber, `ArtWork ${artwork.label} (${before.number})`);
    }
    if (v.row.poNo !== before.poNo || v.row.clientId !== before.clientId) await this.joinCustomerPo(ctx, { id, companyId: before.companyId, plantId: before.plantId, ...v.row });
    else await ctx.tx.update(customerPoLines).set({ quantity: v.row.quantity, rate: v.row.rate === null ? null : String(v.row.rate), productId: v.row.productId }).where(eq(customerPoLines.orderId, id));
    const order = await this.get(ctx, id);
    return { order, quantityChange: this.quantityChangeOf(before, order, optionalText(input.reason, 'Reason')) };
  }

  /**
   * An Order with a PO number joins its client's Customer PO, made if there is none yet (already accepted: the Order is
   * the acceptance), its line kept beside the others. So a PO reads whole however it was entered. Moved to another PO
   * number, its old line goes; a cancelled PO takes no more Orders
   */
  async joinCustomerPo(ctx: Ctx, o: { id: string; companyId: string; plantId: string; clientId: string; orderModeId: string; poNo: string | null; poDate: string | null; productId: string; quantity: number; rate: number | null }) {
    await ctx.tx.delete(customerPoLines).where(eq(customerPoLines.orderId, o.id));
    const poNo = o.poNo?.trim();
    if (!poNo) {
      await ctx.tx.update(ordersReceived).set({ customerPoId: null }).where(eq(ordersReceived.id, o.id));
      return;
    }
    await ctx.tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${`cpo:${ctx.tenantId}:${o.clientId}:${poNo.toLowerCase()}`}, 0))`);
    const [have] = await ctx.tx.select({ id: customerPos.id, status: documents.status, number: documents.number, companyId: customerPos.companyId }).from(customerPos).innerJoin(documents, eq(documents.id, customerPos.id))
      .where(and(eq(customerPos.clientId, o.clientId), sql`lower(btrim(${customerPos.poNo})) = ${poNo.toLowerCase()}`)).limit(1);
    if (have?.status === 'cancelled') throw new DomainError(`Customer PO ${have.number} is cancelled: use another PO number`, 409);
    // A client's PO number is one Customer PO in the group (customer_pos_client_po): an Order of another company never
    // joins it (its documents would join two companies' books)
    if (have && have.companyId !== o.companyId) throw new DomainError(`This client's PO ${poNo} is Customer PO ${have.number} of another company: use another PO number`, 409);
    let poId = have?.id;
    if (!poId) {
      poId = randomUUID();
      await this.docs.register(ctx, { id: poId, docType: CPO, companyId: o.companyId, plantId: o.plantId });
      await ctx.tx.insert(customerPos).values({ id: poId, tenantId: ctx.tenantId, companyId: o.companyId, plantId: o.plantId, clientId: o.clientId, orderModeId: o.orderModeId, poNo, poDate: o.poDate, createdBy: ctx.userId });
      await this.docs.transition(ctx, { id: poId, action: 'accept' });
    }
    const [{ next }] = await ctx.tx.select({ next: sql<number>`coalesce(max(${customerPoLines.lineNo}), 0) + 1` }).from(customerPoLines).where(eq(customerPoLines.poId, poId));
    await ctx.tx.insert(customerPoLines).values({ tenantId: ctx.tenantId, poId, lineNo: next, productId: o.productId, quantity: o.quantity, rate: o.rate === null ? null : String(o.rate), orderId: o.id });
    await ctx.tx.update(ordersReceived).set({ customerPoId: poId }).where(eq(ordersReceived.id, o.id));
    await this.docs.link(ctx, { fromId: poId, toId: o.id, relation: 'ordered_as' });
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
    // Batches typed in auto mode carry their months (the current app's check on complete; manual mode adds them later)
    if (order.batchRequired && order.batchMode !== 'manual') {
      const missing = order.batches.find((b) => !b.mfgDate || !b.expDate);
      if (missing) throw new DomainError(`Batch ${missing.name}: give its ${!missing.mfgDate ? 'Mfg' : 'Exp'} date before completing ${order.number}`, 422);
    }
    await this.docs.transition(ctx, { id, action: 'complete' });
    return this.get(ctx, id);
  }

  /** Back to pending: only while nothing made from it is open (its SOB cancelled first) */
  async reopen(ctx: Ctx, id: string, reason?: string) {
    await this.lock(ctx, id);
    await this.docs.transition(ctx, { id, action: 'reopen', reason });
    return this.get(ctx, id);
  }

  /**
   * Fully dispatched (the dispatch module asks, in its own step): closed, nothing more goes against it. Its Job Card may
   * still be in production (owner 2026-11-22, the ERPNext check: a Sales Order is completed once delivered, its Work
   * Order runs on): a gang job's other products, or overs beyond the order's quantity. The job goes on; only a new
   * submit for the closed order is refused (production-job orderBlocks)
   */
  async close(ctx: Ctx, id: string, reason: string) {
    await this.lock(ctx, id);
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

  /**
   * Closed short by hand (owner 2026-11-22, the ERPNext check: a Sales Order's Close): a complete order the customer
   * needs no more of, with a reason (at least 5 characters); refused while a job for it is still in production (closed or
   * stopped there first). What it has left in finished goods stays its own (Rejected Goods decides what is in quarantine);
   * "Reopen for dispatch" undoes it
   */
  async closeShort(ctx: Ctx, id: string, reason: string) {
    await this.lock(ctx, id);
    const why = String(reason ?? '').trim();
    if (why.length < 5) throw new DomainError('Say why the order is closed short (at least 5 characters)', 422);
    const order = await this.get(ctx, id);
    if (order.status !== 'complete') throw new DomainError(`${order.number} is ${order.status}: an order is closed short while it is complete`, 409);
    // Still in production: an old Job Card's statuses, or a Work Order not completed yet (run 2026-12-25: a running
    // Work Order let its order be closed short)
    const running = (await this.docs.openSuccessors(ctx, id)).filter((o) => ['not_started', 'in_process', 'stopped'].includes(o.status)
      || (o.docType === 'WO' && ['created', 'material_pending', 'ready_to_schedule', 'released', 'running'].includes(o.status)));
    if (running.length) throw new DomainError(`Can't close ${order.number}: ${running.map((o) => `${o.label} (${o.status.replace(/_/g, ' ')})`).join(', ')} is still in production for it. Close that job first`, 409);
    await this.docs.transition(ctx, { id, action: 'close', reason: `Closed short: ${why}` });
    return this.get(ctx, id);
  }

  /**
   * On hold (report 2026-12-01 item 17; ERPNext: Sales Order Hold), with a reason: no Job Sheet, MR or dispatch is made
   * for it until it is resumed (no operation starts, resumes or goes on to Production; what runs is told to stop: owner 2027-01-02). A pending or complete order only. `withCpo`: held by its
   * Customer PO's hold (that PO's Resume resumes it). Recorded in its change log
   */
  async hold(ctx: Ctx, id: string, reason: unknown, { withCpo = false }: { withCpo?: boolean } = {}) {
    const order = await this.lock(ctx, id);
    const why = holdReasonOf(reason, `${order.number}`);
    if (!['pending', 'complete'].includes(order.status)) throw new DomainError(`${order.number} is ${order.status === 'closed' ? 'closed (dispatched)' : order.status}: only an open order is put on hold`, 409);
    if (order.heldAt) throw new DomainError(`${order.number} is already on hold since ${new Date(order.heldAt).toISOString().slice(0, 10)}: ${order.holdReason}`, 409);
    if (!ctx.userId) throw new DomainError('An order is put on hold by a person', 422);
    await ctx.tx.update(ordersReceived).set({ heldAt: new Date(), heldBy: ctx.userId, holdReason: why, heldWithCpo: withCpo, updatedAt: new Date() }).where(eq(ordersReceived.id, id));
    await this.audit.record(ctx, { docType: OR, docId: id, action: 'update', changes: [{ field: 'onHold', from: false, to: true }], reason: why });
    await this.hooks.runHeld(ctx, { orderId: id, orderNumber: order.number as string, on: true, reason: why });
    return this.get(ctx, id);
  }

  /** Resumed (its hold taken off). One held with its Customer PO is resumed with that PO (`withCpo`) */
  async resume(ctx: Ctx, id: string, note?: unknown, { withCpo = false, change = false }: { withCpo?: boolean; change?: boolean } = {}) {
    const order = await this.lock(ctx, id);
    if (!order.heldAt) throw new DomainError(`${order.number} is not on hold`, 409);
    // Held by an ArtWork change request (0323): it comes off only with the request, once rejected or verified
    if (!change) {
      const held = await ctx.tx.execute<{ number: string | null; n: number; status: string }>(sql`select d.number, c.number as n, c.status from artwork_changes c join documents d on d.id = c.artwork_id
        where c.order_id = ${id} and c.held_order and c.status in ('raised', 'approved') limit 1`);
      const c = held.rows[0];
      if (c) throw new DomainError(`${order.number} is held by ArtWork change ${c.number} / CR${c.n} (${c.status}): it comes off when the change is ${c.status === 'raised' ? 'rejected, or approved and verified' : 'verified'}`, 409);
    }
    if (order.heldWithCpo && !withCpo) {
      const [cpo] = order.customerPoId ? await ctx.tx.select({ number: documents.number }).from(documents).where(eq(documents.id, order.customerPoId)).limit(1) : [];
      throw new DomainError(`${order.number} is held with its Customer PO ${cpo?.number ?? ''}: resume that PO`, 409);
    }
    const text = typeof note === 'string' && note.trim() ? note.trim().slice(0, 500) : null;
    await ctx.tx.update(ordersReceived).set({ heldAt: null, heldBy: null, holdReason: null, heldWithCpo: false, updatedAt: new Date() }).where(eq(ordersReceived.id, id));
    await this.audit.record(ctx, { docType: OR, docId: id, action: 'update', changes: [{ field: 'onHold', from: true, to: false }], reason: text ?? `Resumed (was held: ${order.holdReason})` });
    await this.hooks.runHeld(ctx, { orderId: id, orderNumber: order.number as string, on: false, reason: text ?? '' });
    return this.get(ctx, id);
  }

  /**
   * Refused while one of these orders is on hold (making a Job Sheet, an MR or a dispatch for it): the refusal names the
   * order, since when and why. `what`: what is refused ("make a Job Sheet for it")
   */
  async assertNotHeld(ctx: Ctx, orderIds: string[], what: string) {
    if (!orderIds.length) return;
    const [held] = await ctx.tx.select({ number: documents.number, heldAt: ordersReceived.heldAt, holdReason: ordersReceived.holdReason, heldWithCpo: ordersReceived.heldWithCpo,
      cpoNumber: sql<string | null>`(select number from documents cd where cd.id = ${qualified(ordersReceived.customerPoId)})` })
      .from(ordersReceived).innerJoin(documents, eq(documents.id, ordersReceived.id))
      .where(and(inArray(ordersReceived.id, [...new Set(orderIds)]), sql`${ordersReceived.heldAt} is not null`)).orderBy(asc(documents.number)).limit(1);
    if (held) throw holdRefusal(held, what, held.cpoNumber);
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
    // One shape for one order and for a list page (getMany)
    const [order] = await this.getMany(ctx, [id]);
    if (!order) throw new DomainError('Order not found', 404);
    return order;
  }

  /**
   * Several orders as get() gives each (the same shape, in the order of `ids`; ids of no order are left out), in a few
   * queries for a whole list page (the compatibility layer's list rows are whole orders, as the current app's)
   */
  async getMany(ctx: Ctx, ids: string[]) {
    const wanted = [...new Set(ids)];
    const docRows = wanted.length ? await ctx.tx.select().from(documents).where(inArray(documents.id, wanted)) : [];
    const rows = wanted.length ? await ctx.tx.select({
      h: ordersReceived, client: clients.name, clientCode: clients.code, product: products.name, productCode: products.code, orderMode: orderModes.name,
      gstRegistrationType: clients.gstRegistrationType, clientStateCode: clients.stateCode, companyStateCode: companies.stateCode,
    }).from(ordersReceived).innerJoin(clients, eq(clients.id, ordersReceived.clientId)).innerJoin(products, eq(products.id, ordersReceived.productId))
      .innerJoin(orderModes, eq(orderModes.id, ordersReceived.orderModeId)).innerJoin(companies, eq(companies.id, ordersReceived.companyId)).where(inArray(ordersReceived.id, wanted)) : [];
    const batchRows = wanted.length ? await ctx.tx.select().from(orderBatches).where(inArray(orderBatches.orderId, wanted)).orderBy(asc(orderBatches.orderId), asc(orderBatches.lineNo)) : [];
    return ids.flatMap((id) => {
      const doc = docRows.find((d) => d.id === id);
      const r = rows.find((x) => x.h.id === id);
      if (!doc || !r) return [];
      const { tenantId: _t, createdBy: _c, rate, perDelivered, ...rest } = r.h;
      return [{
        ...rest, number: this.docs.labelOf(doc.docType, doc.number), status: doc.status, rate: n(rate), perDelivered: Number(perDelivered),
        // ERPNext's word for it (Draft, To Deliver, Completed, On Hold, Closed, Cancelled; owner 2026-12-01)
        statusWord: orderStatusWord(doc.status, Number(perDelivered), r.h.heldAt), clientName: r.client, clientCode: r.clientCode, productName: r.product, productCode: r.productCode,
        orderModeName: r.orderMode, createdBy: r.h.createdBy,
        batches: batchRows.filter((b) => b.orderId === id).map((b) => ({ id: b.id, lineNo: b.lineNo, name: b.name, quantity: b.quantity, mfgDate: b.mfgDate, expDate: b.expDate, duration: b.duration })),
        placeOfSupply: placeOfSupplyView({ stateCode: r.companyStateCode }, { gstRegistrationType: r.gstRegistrationType, stateCode: r.clientStateCode }),
      }];
    });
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
      productName: products.name, productCode: products.code, quantity: ordersReceived.quantity, artworkKind: ordersReceived.artworkKind, artworkNumber: ordersReceived.artworkNumber, etcDays: ordersReceived.etcDays,
      categoryName: sql<string>`(select c.name from categories c where c.id = ${qualified(ordersReceived.categoryId)})`, plantId: ordersReceived.plantId,
      deliveredQty: ordersReceived.deliveredQty, perDelivered: sql<number>`${ordersReceived.perDelivered}::float`, heldAt: ordersReceived.heldAt, holdReason: ordersReceived.holdReason,
    }).from(ordersReceived).innerJoin(documents, eq(documents.id, ordersReceived.id)).innerJoin(clients, eq(clients.id, ordersReceived.clientId))
      .innerJoin(products, eq(products.id, ordersReceived.productId)).where(where);
    // Its column headers sort it (owner 2026-11-09); else the newest order first
    const order = sortOf(query.sort, { number: documents.number, orderDate: ordersReceived.orderDate, client: clients.name, product: products.name, quantity: ordersReceived.quantity, status: documents.status,
      poNo: ordersReceived.poNo, category: sql`(select c.name from categories c where c.id = ${qualified(ordersReceived.categoryId)})`,
      dueDate: sql`${ordersReceived.orderDate} + coalesce(${ordersReceived.etcDays}, 0)` }, [desc(ordersReceived.orderDate), desc(documents.createdAt)]);
    const rows = await base().orderBy(...order).limit(paging.limit).offset(paging.offset);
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
      // Its stored dispatch progress (report 2026-12-01 item 19) and its hold
      query.dispatched === 'none' ? eq(ordersReceived.deliveredQty, 0) : query.dispatched === 'part' ? sql`${ordersReceived.perDelivered} > 0 and ${ordersReceived.perDelivered} < 100`
        : query.dispatched === 'full' ? sql`${ordersReceived.perDelivered} >= 100` : undefined,
      query.held === 'true' ? sql`${ordersReceived.heldAt} is not null` : query.held === 'false' ? sql`${ordersReceived.heldAt} is null` : undefined,
      q ? this.searched(q) : undefined,
    );
  }

  /**
   * The search box, as TEAM's Order Received list searched (its searchFields: number, PO, date, status, client name and
   * code, product, category) and the artwork number; several numbers at once ("12, 13", "OR-12": OrderReceived list)
   */
  private searched(q: string) {
    const tokens = searchTokensOf(q);
    if (tokens) {
      if (!tokens.length) return undefined;
      return or(...tokens.flatMap((t) => t.kind === 'sob' ? [sql`false`] : [numberMatches(documents.number, t), ...(t.kind === 'any' ? [contains(ordersReceived.poNo, t.text)] : [])]));
    }
    const category = sql`(select c.name from categories c where c.id = ${qualified(ordersReceived.categoryId)})`;
    return or(contains(documents.number, q), contains(ordersReceived.poNo, q), ilike(ordersReceived.artworkNumber, likeText(q)), contains(clients.name, q), contains(clients.code, q),
      contains(products.name, q), contains(category, q), contains(documents.status, q), dateMatches(ordersReceived.orderDate, q));
  }
}
