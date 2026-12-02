import { Injectable } from '@nestjs/common';
import { and, asc, desc, eq, gte, inArray, isNull, lte, ne, or, sql } from 'drizzle-orm';
import type { AnyPgColumn } from 'drizzle-orm/pg-core';
import { AuditService } from '../../core/audit/audit.service';
import { diff } from '../../core/audit/diff';
import { DomainError } from '../../core/domain-error';
import { SettingsService } from '../../core/settings/settings.service';
import { Ctx } from '../../db/db.service';
import { clients, itemGroupDefaults, itemPrices, items, itemUoms, priceLists, products, suppliers } from '../../db/schema';
import { dateOf, masterName, optionalText, textOf } from '../../common/fields';
import { localToday } from '../../common/local-dates';
import { checkRate } from './domain/products';
import { unitsOf } from './unit-views';

/** ERPNext Selling Settings selling_price_list / Buying Settings buying_price_list: the list a line's rate starts from when its party names none */
export const SELLING_PRICE_LIST = 'selling.price_list';
export const BUYING_PRICE_LIST = 'buying.price_list';
/**
 * The price lists of a kind as a setting's choices (the System Settings box of SELLING_PRICE_LIST / BUYING_PRICE_LIST):
 * by name, as the setting keeps it; the enabled ones, or every one (`all`) to name a disabled list a setting still holds
 */
export const priceListChoices = (kind: 'selling' | 'buying') => async (ctx: Ctx, opts: { all?: boolean } = {}): Promise<{ value: string; label: string }[]> => {
  const rows = await ctx.tx.select({ name: priceLists.priceListName, currency: priceLists.currency }).from(priceLists)
    .where(and(eq(priceLists[kind], true), opts.all ? undefined : eq(priceLists.enabled, true))).orderBy(asc(sql`lower(${priceLists.priceListName})`));
  return rows.map((r) => ({ value: r.name, label: `${r.name} (${r.currency})` }));
};
/** A product is sold by the piece (the Customer PO's quantities): its prices are in this unit */
export const PRODUCT_UOM = 'Nos';

export interface PriceListInput { priceListName?: unknown; currency?: unknown; selling?: unknown; buying?: unknown; reason?: unknown }
export type PriceListRow = { id: string; priceListName: string; currency: string; selling: boolean; buying: boolean; enabled: boolean; prices: number; createdAt: Date; updatedAt: Date };
export interface ItemPriceInput {
  priceListId?: unknown; productId?: unknown; itemId?: unknown; customerId?: unknown; supplierId?: unknown; uom?: unknown; priceListRate?: unknown;
  validFrom?: unknown; validUpto?: unknown; note?: unknown; reason?: unknown;
}

/**
 * Master › Price List (ERPNext: Price List): selling and / or buying, its currency, enabled. Every company starts with
 * Standard Selling and Standard Buying (0210). Disabled, never deleted: its prices stay, no line takes them. A list that
 * is a party's default keeps its kind (the database). Rights: priceList_*
 */
@Injectable()
export class PriceListsService {
  constructor(private readonly audit: AuditService) {}

  private async rows(ctx: Ctx, ids?: string[]): Promise<PriceListRow[]> {
    const p = priceLists;
    return ctx.tx.select({
      id: p.id, priceListName: p.priceListName, currency: p.currency, selling: p.selling, buying: p.buying, enabled: p.enabled, createdAt: p.createdAt, updatedAt: p.updatedAt,
      prices: sql<number>`(select count(*)::int from item_prices x where x.price_list_id = ${p}.id)`,
    }).from(p).where(ids ? inArray(p.id, ids) : undefined).orderBy(asc(sql`lower(${p.priceListName})`));
  }

  async get(ctx: Ctx, id: string) {
    const [row] = await this.rows(ctx, [id]);
    if (!row) throw new DomainError('Price list not found', 404);
    return row;
  }

  async list(ctx: Ctx, query: { enabled?: boolean[]; q?: unknown; kind?: unknown } = {}) {
    const q = textOf(query.q).toLowerCase();
    const kind = textOf(query.kind);
    return (await this.rows(ctx))
      .filter((r) => !query.enabled?.length || query.enabled.includes(r.enabled))
      .filter((r) => (kind === 'selling' ? r.selling : kind === 'buying' ? r.buying : true))
      .filter((r) => !q || r.priceListName.toLowerCase().includes(q));
  }

  private values(input: PriceListInput, before?: PriceListRow) {
    const priceListName = input.priceListName === undefined && before ? before.priceListName : masterName(input.priceListName, 'A price list', 140);
    const currency = (input.currency === undefined ? before?.currency ?? 'INR' : textOf(input.currency).toUpperCase()) || 'INR';
    if (!/^[A-Z]{3}$/.test(currency)) throw new DomainError(`Currency is a 3-letter code, as INR ("${currency}")`, 422);
    const selling = input.selling === undefined ? before?.selling ?? false : input.selling === true;
    const buying = input.buying === undefined ? before?.buying ?? false : input.buying === true;
    if (!selling && !buying) throw new DomainError('A price list is for selling, buying or both: tick one', 422);
    return { priceListName, currency, selling, buying };
  }

  private async assertNameFree(ctx: Ctx, name: string, exceptId?: string) {
    const [other] = await ctx.tx.select({ name: priceLists.priceListName }).from(priceLists)
      .where(and(sql`lower(${priceLists.priceListName}) = ${name.toLowerCase()}`, exceptId ? ne(priceLists.id, exceptId) : undefined)).limit(1);
    if (other) throw new DomainError(`Price list ${other.name} already exists`, 409);
  }

  async create(ctx: Ctx, input: PriceListInput) {
    const v = this.values(input);
    await this.assertNameFree(ctx, v.priceListName);
    const [row] = await ctx.tx.insert(priceLists).values({ tenantId: ctx.tenantId, ...v, createdBy: ctx.userId }).returning({ id: priceLists.id });
    await this.audit.record(ctx, { docType: 'PRICE_LIST', docId: row.id, action: 'create', changes: diff({}, v), reason: optionalText(input.reason, 'Reason') });
    return this.get(ctx, row.id);
  }

  async update(ctx: Ctx, id: string, input: PriceListInput) {
    const before = await this.get(ctx, id);
    const v = this.values(input, before);
    if (v.priceListName.toLowerCase() !== before.priceListName.toLowerCase()) await this.assertNameFree(ctx, v.priceListName, id);
    if (before.prices && ((before.selling && !v.selling) || (before.buying && !v.buying))) {
      const [held] = (await ctx.tx.execute<{ n: number }>(sql`select count(*)::int as n from item_prices where price_list_id = ${id} and ${before.selling && !v.selling ? sql`product_id is not null` : sql`item_id is not null`}`)).rows;
      if (held.n) throw new DomainError(`${before.priceListName} has ${held.n} ${before.selling && !v.selling ? 'selling' : 'buying'} price${held.n === 1 ? '' : 's'}: it keeps ${before.selling && !v.selling ? 'selling' : 'buying'}`, 422);
    }
    const changes = diff(before, { ...before, ...v }, ['priceListName', 'currency', 'selling', 'buying']);
    if (!changes.length) return before;
    await ctx.tx.update(priceLists).set({ ...v, updatedAt: new Date() }).where(eq(priceLists.id, id));
    await this.audit.record(ctx, { docType: 'PRICE_LIST', docId: id, action: 'update', changes, reason: optionalText(input.reason, 'Reason') });
    return this.get(ctx, id);
  }

  async setEnabled(ctx: Ctx, id: string, enabled: unknown, reason?: unknown) {
    if (typeof enabled !== 'boolean') throw new DomainError('Enabled is yes or no', 422);
    const before = await this.get(ctx, id);
    if (before.enabled === enabled) return before;
    await ctx.tx.update(priceLists).set({ enabled, updatedAt: new Date() }).where(eq(priceLists.id, id));
    await this.audit.record(ctx, { docType: 'PRICE_LIST', docId: id, action: 'update', changes: [{ field: 'enabled', from: before.enabled, to: enabled }], reason: optionalText(reason, 'Reason') });
    return this.get(ctx, id);
  }

  /** A party's default list as given (a customer's: an enabled selling list; a supplier's: a buying one); none: null */
  async assertDefault(ctx: Ctx, value: unknown, kind: 'selling' | 'buying', keep: string | null = null): Promise<string | null> {
    if (value === null || value === '' || value === undefined) return null;
    const row = await this.get(ctx, String(value)).catch(() => { throw new DomainError('Default price list not found', 404); });
    if (!row[kind]) throw new DomainError(`Price list ${row.priceListName} is not a ${kind} list`, 422);
    if (!row.enabled && row.id !== keep) throw new DomainError(`Price list ${row.priceListName} is disabled: choose an enabled one`, 422);
    return row.id;
  }
}

type PriceRow = typeof itemPrices.$inferSelect;
export type ItemPriceShown = {
  id: string; priceListId: string; priceListName: string; selling: boolean; buying: boolean; productId: string | null; productName: string | null; productCode: string | null;
  itemId: string | null; itemName: string | null; itemCode: string | null; customerId: string | null; customerName: string | null; supplierId: string | null; supplierName: string | null;
  uom: string; priceListRate: number; validFrom: string; validUpto: string | null; note: string | null; state: 'current' | 'future' | 'ended'; createdAt: Date; updatedAt: Date;
};
export type RateFound = { rate: number; itemPriceId: string; priceListId: string; priceListName: string; party: boolean; uom: string; validFrom: string; validUpto: string | null; fromTemplate?: boolean };

/**
 * Master › Item Price (ERPNext: Item Price): a rate on a price list for a product (selling) or an item (buying), for one
 * customer / supplier or anyone, in a unit, valid from a date to a date or open; two of one list, product or item, party
 * and unit never valid on one day (here in words, and the database). A price in force or past is ended (its valid upto
 * set), not removed; one not yet in force may be removed. The rate a line starts with is found as ERPNext's
 * get_price_list_rate_for finds it (rateOn): the party's own price on the list, else the list's price for anyone, valid
 * on the date and in the line's unit; else the one in the stock unit times the unit's factor; an item variant with none,
 * its template's. Rights: itemPrice_*
 */
@Injectable()
export class ItemPricesService {
  constructor(private readonly audit: AuditService, private readonly settings: SettingsService) {}

  private async today(ctx: Ctx) {
    return localToday((await this.settings.get<string>(ctx, 'masters.time_zone')).value);
  }

  private async shown(ctx: Ctx, rows: PriceRow[]): Promise<ItemPriceShown[]> {
    if (!rows.length) return [];
    const today = await this.today(ctx);
    const ids = (k: keyof PriceRow) => [...new Set(rows.flatMap((r) => (r[k] ? [r[k] as string] : [])))];
    const [lists, prods, its, custs, sups] = await Promise.all([
      ctx.tx.select({ id: priceLists.id, name: priceLists.priceListName }).from(priceLists).where(inArray(priceLists.id, ids('priceListId'))),
      ids('productId').length ? ctx.tx.select({ id: products.id, name: products.name, code: products.code }).from(products).where(inArray(products.id, ids('productId'))) : [],
      ids('itemId').length ? ctx.tx.select({ id: items.id, name: items.name, code: items.code }).from(items).where(inArray(items.id, ids('itemId'))) : [],
      ids('customerId').length ? ctx.tx.select({ id: clients.id, name: clients.name }).from(clients).where(inArray(clients.id, ids('customerId'))) : [],
      ids('supplierId').length ? ctx.tx.select({ id: suppliers.id, name: suppliers.name }).from(suppliers).where(inArray(suppliers.id, ids('supplierId'))) : [],
    ]);
    const by = <T extends { id: string }>(list: T[]) => new Map(list.map((x) => [x.id, x]));
    const [l, p, i, c, s] = [by(lists), by(prods), by(its), by(custs), by(sups)];
    return rows.map((r) => ({
      id: r.id, priceListId: r.priceListId, priceListName: l.get(r.priceListId)?.name ?? '', selling: r.selling, buying: r.buying,
      productId: r.productId, productName: r.productId ? p.get(r.productId)?.name ?? null : null, productCode: r.productId ? p.get(r.productId)?.code ?? null : null,
      itemId: r.itemId, itemName: r.itemId ? i.get(r.itemId)?.name ?? null : null, itemCode: r.itemId ? i.get(r.itemId)?.code ?? null : null,
      customerId: r.customerId, customerName: r.customerId ? c.get(r.customerId)?.name ?? null : null, supplierId: r.supplierId, supplierName: r.supplierId ? s.get(r.supplierId)?.name ?? null : null,
      uom: r.uom, priceListRate: Number(r.priceListRate), validFrom: r.validFrom, validUpto: r.validUpto, note: r.note,
      state: r.validFrom > today ? 'future' : r.validUpto !== null && r.validUpto < today ? 'ended' : 'current', createdAt: r.createdAt, updatedAt: r.updatedAt,
    }));
  }

  /** The list: by price list, product, item, customer or supplier; `q` a part of the product's or item's name; newest first */
  async list(ctx: Ctx, query: { priceListId?: string | null; productId?: string | null; itemId?: string | null; customerId?: string | null; supplierId?: string | null; q?: unknown; states?: string[] } = {}) {
    const q = textOf(query.q).toLowerCase();
    const rows = await ctx.tx.select().from(itemPrices).where(and(
      query.priceListId ? eq(itemPrices.priceListId, query.priceListId) : undefined,
      query.productId ? eq(itemPrices.productId, query.productId) : undefined,
      query.itemId ? eq(itemPrices.itemId, query.itemId) : undefined,
      query.customerId ? eq(itemPrices.customerId, query.customerId) : undefined,
      query.supplierId ? eq(itemPrices.supplierId, query.supplierId) : undefined,
    )).orderBy(desc(itemPrices.validFrom), desc(itemPrices.createdAt));
    return (await this.shown(ctx, rows))
      .filter((r) => !query.states?.length || query.states.includes(r.state))
      .filter((r) => !q || `${r.productName ?? ''} ${r.productCode ?? ''} ${r.itemName ?? ''} ${r.itemCode ?? ''} ${r.priceListName}`.toLowerCase().includes(q));
  }

  async get(ctx: Ctx, id: string) {
    const [row] = await ctx.tx.select().from(itemPrices).where(eq(itemPrices.id, id)).limit(1);
    if (!row) throw new DomainError('Item price not found', 404);
    return (await this.shown(ctx, [row]))[0];
  }

  /** The checked values of a price (input over what it had) */
  private async values(ctx: Ctx, input: ItemPriceInput, before?: ItemPriceShown) {
    const given = (k: keyof ItemPriceInput, had: unknown) => (input[k] === undefined ? had : input[k] === '' ? null : input[k]);
    const listId = given('priceListId', before?.priceListId);
    if (!listId) throw new DomainError('Choose the price list', 422);
    const [list] = await ctx.tx.select().from(priceLists).where(eq(priceLists.id, String(listId))).limit(1);
    if (!list) throw new DomainError('Price list not found', 404);
    if (!list.enabled && list.id !== before?.priceListId) throw new DomainError(`Price list ${list.priceListName} is disabled: choose an enabled one`, 422);
    const productId = (given('productId', before?.productId) as string | null) || null;
    const itemId = (given('itemId', before?.itemId) as string | null) || null;
    if (!productId === !itemId) throw new DomainError('An item price is for a product (selling) or an item (buying): choose one', 422);
    if (before && (productId !== before.productId || itemId !== before.itemId)) throw new DomainError('A price stays on its product or item: add a new price for another', 422);
    let uom: string;
    const book = await unitsOf(ctx);
    const customerId = (given('customerId', before?.customerId) as string | null) || null;
    const supplierId = (given('supplierId', before?.supplierId) as string | null) || null;
    if (productId) {
      if (!list.selling) throw new DomainError(`Price list ${list.priceListName} does not sell: a product's price is on a selling list`, 422);
      if (supplierId) throw new DomainError('A product\'s price is for a customer, not a supplier', 422);
      const [p] = await ctx.tx.select({ name: products.name, clientId: products.clientId, status: products.status }).from(products).where(eq(products.id, productId)).limit(1);
      if (!p) throw new DomainError('Product not found', 404);
      if (!before && p.status !== 1) throw new DomainError(`${p.name} is inactive`, 422);
      if (customerId && customerId !== p.clientId) throw new DomainError(`${p.name} is another client's product: a customer's own price is for its own products`, 422);
      uom = book.of(textOf(given('uom', before?.uom)) || PRODUCT_UOM);
      if (uom !== PRODUCT_UOM) throw new DomainError(`A product is sold by the piece: its price is per ${PRODUCT_UOM}`, 422);
    } else {
      if (!list.buying) throw new DomainError(`Price list ${list.priceListName} does not buy: an item's price is on a buying list`, 422);
      if (customerId) throw new DomainError('An item\'s price is for a supplier, not a customer', 422);
      const [it] = await ctx.tx.select({ name: items.name, stockUom: items.stockUom, purchaseUom: items.purchaseUom, itemType: items.itemType, status: items.status }).from(items).where(eq(items.id, itemId as string)).limit(1);
      if (!it) throw new DomainError('Item not found', 404);
      if (it.itemType === 'finished') throw new DomainError(`${it.name} is a finished goods item: it is sold as its product, never bought`, 422);
      if (!before && it.status !== 1) throw new DomainError(`${it.name} is inactive`, 422);
      uom = book.of(textOf(given('uom', before?.uom)) || it.purchaseUom || it.stockUom);
      const own = await ctx.tx.select({ uom: itemUoms.uom }).from(itemUoms).where(eq(itemUoms.itemId, itemId as string));
      if (uom !== it.stockUom && !own.some((u) => u.uom === uom) && book.factor(uom, it.stockUom) === null) throw new DomainError(`${uom} is not one of ${it.name}'s units`, 422);
    }
    if (customerId) {
      const [c] = await ctx.tx.select({ id: clients.id }).from(clients).where(eq(clients.id, customerId)).limit(1);
      if (!c) throw new DomainError('Customer not found', 404);
    }
    if (supplierId) {
      const [s] = await ctx.tx.select({ name: suppliers.name, status: suppliers.status }).from(suppliers).where(eq(suppliers.id, supplierId)).limit(1);
      if (!s) throw new DomainError('Supplier not found', 404);
      if (s.status !== 1 && supplierId !== before?.supplierId) throw new DomainError(`${s.name} is inactive`, 422);
    }
    const rate = checkRate(given('priceListRate', before?.priceListRate));
    if (rate === null) throw new DomainError('A price needs its rate', 422);
    const validFrom = dateOf(given('validFrom', before?.validFrom), 'Valid from') ?? (await this.today(ctx));
    const validUpto = dateOf(given('validUpto', before?.validUpto), 'Valid upto');
    if (validUpto && validUpto < validFrom) throw new DomainError('Valid upto can\'t be before valid from', 422);
    const note = optionalText(given('note', before?.note), 'Note', 500);
    return { priceListId: list.id, selling: list.selling, buying: list.buying, listName: list.priceListName, productId, itemId, customerId, supplierId, uom, priceListRate: rate, validFrom, validUpto, note };
  }

  /** No other price of the list, product or item, party and unit valid on any of these days */
  private async assertFree(ctx: Ctx, v: Awaited<ReturnType<ItemPricesService['values']>>, exceptId?: string) {
    const same = (col: AnyPgColumn, value: string | null) => (value ? eq(col, value) : isNull(col));
    const [other] = await ctx.tx.select({ validFrom: itemPrices.validFrom, validUpto: itemPrices.validUpto }).from(itemPrices).where(and(
      eq(itemPrices.priceListId, v.priceListId), same(itemPrices.productId, v.productId), same(itemPrices.itemId, v.itemId), same(itemPrices.customerId, v.customerId),
      same(itemPrices.supplierId, v.supplierId), eq(itemPrices.uom, v.uom), exceptId ? ne(itemPrices.id, exceptId) : undefined,
      or(isNull(itemPrices.validUpto), gte(itemPrices.validUpto, v.validFrom)), v.validUpto ? lte(itemPrices.validFrom, v.validUpto) : undefined,
    )).limit(1);
    const party = v.customerId ? 'customer' : v.supplierId ? 'supplier' : 'anyone';
    if (other) throw new DomainError(`A price on ${v.listName} for the same ${party === 'anyone' ? 'party (anyone)' : party} and unit is already valid from ${other.validFrom} ${other.validUpto ? `to ${other.validUpto}` : 'with no end'}: end that one first, or change the dates`, 409);
  }

  private docOf(v: { productId: string | null; itemId: string | null }) { return v.productId ? { docType: 'PRODUCT', docId: v.productId } : { docType: 'ITEM', docId: v.itemId as string }; }
  private summary(v: { priceListRate: number; uom: string; validFrom: string; validUpto: string | null; customerId: string | null; supplierId: string | null }) {
    return { rate: v.priceListRate, uom: v.uom, validFrom: v.validFrom, validUpto: v.validUpto, customerId: v.customerId, supplierId: v.supplierId };
  }

  async create(ctx: Ctx, input: ItemPriceInput) {
    const v = await this.values(ctx, input);
    await this.assertFree(ctx, v);
    const [row] = await ctx.tx.insert(itemPrices).values({
      tenantId: ctx.tenantId, priceListId: v.priceListId, selling: v.selling, buying: v.buying, productId: v.productId, itemId: v.itemId, customerId: v.customerId, supplierId: v.supplierId,
      uom: v.uom, priceListRate: String(v.priceListRate), validFrom: v.validFrom, validUpto: v.validUpto, note: v.note, createdBy: ctx.userId,
    }).returning({ id: itemPrices.id });
    const reason = optionalText(input.reason, 'Reason');
    await this.audit.record(ctx, { docType: 'ITEM_PRICE', docId: row.id, action: 'create', changes: [{ field: 'price', from: null, to: this.summary(v) }], reason });
    await this.audit.record(ctx, { ...this.docOf(v), action: 'update', changes: [{ field: 'itemPrice', from: null, to: { priceList: v.listName, ...this.summary(v) } }], reason });
    return this.get(ctx, row.id);
  }

  /** Its rate, dates, unit, party or note (ending one is setting its valid upto) */
  async update(ctx: Ctx, id: string, input: ItemPriceInput) {
    const before = await this.get(ctx, id);
    const v = await this.values(ctx, input, before);
    await this.assertFree(ctx, v, id);
    const was = this.summary(before);
    const now = this.summary(v);
    const changes = diff({ ...was, priceListId: before.priceListId, note: before.note }, { ...now, priceListId: v.priceListId, note: v.note });
    if (!changes.length) return before;
    await ctx.tx.update(itemPrices).set({
      priceListId: v.priceListId, selling: v.selling, buying: v.buying, customerId: v.customerId, supplierId: v.supplierId, uom: v.uom, priceListRate: String(v.priceListRate),
      validFrom: v.validFrom, validUpto: v.validUpto, note: v.note, updatedAt: new Date(),
    }).where(eq(itemPrices.id, id));
    const reason = optionalText(input.reason, 'Reason');
    await this.audit.record(ctx, { docType: 'ITEM_PRICE', docId: id, action: 'update', changes, reason });
    await this.audit.record(ctx, { ...this.docOf(v), action: 'update', changes: [{ field: 'itemPrice', from: { priceList: before.priceListName, ...was }, to: { priceList: v.listName, ...now } }], reason });
    return this.get(ctx, id);
  }

  /** Only a price not yet in force goes; one in force or past is ended (valid upto) instead, so what lines took stays */
  async remove(ctx: Ctx, id: string, reason?: unknown) {
    const before = await this.get(ctx, id);
    if (before.state !== 'future') throw new DomainError(`This price has been valid since ${before.validFrom}: end it (set its valid upto) instead of removing it`, 409);
    await ctx.tx.delete(itemPrices).where(eq(itemPrices.id, id));
    const why = optionalText(reason, 'Reason');
    await this.audit.record(ctx, { docType: 'ITEM_PRICE', docId: id, action: 'update', changes: [{ field: 'price', from: this.summary(before), to: null }], reason: why });
    await this.audit.record(ctx, { ...this.docOf(before), action: 'update', changes: [{ field: 'itemPrice', from: { priceList: before.priceListName, ...this.summary(before) }, to: null }], reason: why });
    return { removed: id };
  }

  /** The enabled list of this kind the setting names ("Standard Selling" / "Standard Buying") */
  private async settingList(ctx: Ctx, kind: 'selling' | 'buying'): Promise<string | null> {
    const name = (await this.settings.get<string>(ctx, kind === 'selling' ? SELLING_PRICE_LIST : BUYING_PRICE_LIST)).value;
    const [row] = await ctx.tx.select({ id: priceLists.id }).from(priceLists)
      .where(and(sql`lower(${priceLists.priceListName}) = ${String(name ?? '').trim().toLowerCase()}`, eq(priceLists.enabled, true), eq(priceLists[kind], true))).limit(1);
    return row?.id ?? null;
  }

  private async enabledList(ctx: Ctx, id: string | null | undefined, kind: 'selling' | 'buying') {
    if (!id) return null;
    const [row] = await ctx.tx.select({ id: priceLists.id }).from(priceLists).where(and(eq(priceLists.id, id), eq(priceLists.enabled, true), eq(priceLists[kind], true))).limit(1);
    return row?.id ?? null;
  }

  /**
   * ERPNext get_item_price + get_price_list_rate_for: on one list, for a product or an item, the party's own price else
   * the one for anyone, valid on the date, in the unit asked (then the newest valid_from); none in that unit: the price in
   * the stock unit times the unit's factor (`factor`: stock units in one unit asked)
   */
  async rateOn(ctx: Ctx, at: { priceListId: string; productId?: string | null; itemId?: string | null; customerId?: string | null; supplierId?: string | null; uom: string; stockUom?: string; factor?: number; date: string }): Promise<RateFound | null> {
    const find = async (uom: string) => {
      const [row] = await ctx.tx.select({ id: itemPrices.id, rate: itemPrices.priceListRate, customerId: itemPrices.customerId, supplierId: itemPrices.supplierId, uom: itemPrices.uom, validFrom: itemPrices.validFrom, validUpto: itemPrices.validUpto, listName: priceLists.priceListName })
        .from(itemPrices).innerJoin(priceLists, eq(priceLists.id, itemPrices.priceListId)).where(and(
          eq(itemPrices.priceListId, at.priceListId), eq(priceLists.enabled, true),
          at.productId ? eq(itemPrices.productId, at.productId) : eq(itemPrices.itemId, at.itemId as string),
          at.customerId ? or(eq(itemPrices.customerId, at.customerId), isNull(itemPrices.customerId)) : isNull(itemPrices.customerId),
          at.supplierId ? or(eq(itemPrices.supplierId, at.supplierId), isNull(itemPrices.supplierId)) : isNull(itemPrices.supplierId),
          eq(itemPrices.uom, uom), lte(itemPrices.validFrom, at.date), or(isNull(itemPrices.validUpto), gte(itemPrices.validUpto, at.date)),
        )).orderBy(desc(sql`(${itemPrices.customerId} is not null or ${itemPrices.supplierId} is not null)`), desc(itemPrices.validFrom), desc(itemPrices.createdAt)).limit(1);
      return row ?? null;
    };
    let row = await find(at.uom);
    let rate = row ? Number(row.rate) : null;
    if (!row && at.stockUom && at.stockUom !== at.uom && at.factor) {
      row = await find(at.stockUom);
      rate = row ? Math.round(Number(row.rate) * at.factor * 10000) / 10000 : null;
    }
    if (!row || rate === null) return null;
    return { rate, itemPriceId: row.id, priceListId: at.priceListId, priceListName: row.listName, party: !!(row.customerId || row.supplierId), uom: at.uom, validFrom: row.validFrom, validUpto: row.validUpto };
  }

  /**
   * A Customer PO line's rate (ERPNext: the customer's default price list, else Selling Settings' list): the customer's
   * own price on it, else the list's general price, valid on the PO date, per piece; null: none (the Order then takes the
   * product's own rate, as before)
   */
  async sellingRate(ctx: Ctx, at: { clientId: string; productId: string; date: string | null }): Promise<RateFound | null> {
    const [c] = await ctx.tx.select({ list: clients.defaultPriceListId }).from(clients).where(eq(clients.id, at.clientId)).limit(1);
    const listId = (await this.enabledList(ctx, c?.list, 'selling')) ?? (await this.settingList(ctx, 'selling'));
    if (!listId) return null;
    return this.rateOn(ctx, { priceListId: listId, productId: at.productId, customerId: at.clientId, uom: PRODUCT_UOM, date: at.date ?? (await this.today(ctx)) });
  }

  /** The form's rate for a Customer PO line: the price list's, else the product's own rate, with where it came from */
  async sellingRateOrProduct(ctx: Ctx, at: { clientId: string | null; productId: string; date: string | null }) {
    const date = at.date ?? (await this.today(ctx));
    const [p] = await ctx.tx.select({ rate: products.rate, clientId: products.clientId }).from(products).where(eq(products.id, at.productId)).limit(1);
    if (!p) throw new DomainError('Product not found', 404);
    const found = await this.sellingRate(ctx, { clientId: at.clientId ?? p.clientId, productId: at.productId, date });
    if (found) return { ...found, source: found.party ? 'customer_price' as const : 'price_list' as const, date };
    return { rate: p.rate === null ? null : Number(p.rate), source: 'product' as const, priceListName: null, validFrom: null, validUpto: null, date };
  }

  /**
   * A PO line's rate when none is given (ERPNext: the supplier's default price list, else the item group's default for
   * the company, else Buying Settings' list): the supplier's own price, else the list's general one, valid on the date, in
   * the line's unit (or the stock unit's price times the factor); an item variant with none: its template's. Null: none
   * (the line keeps today's way: last purchase, the item's rate, or the rate typed)
   */
  async buyingRate(ctx: Ctx, at: { supplierId: string; itemId: string; uom: string; date: string; companyId?: string | null }): Promise<RateFound | null> {
    const [s] = await ctx.tx.select({ list: suppliers.defaultPriceListId }).from(suppliers).where(eq(suppliers.id, at.supplierId)).limit(1);
    const [it] = await ctx.tx.select({ stockUom: items.stockUom, variantOf: items.variantOf, groupId: items.itemGroupId }).from(items).where(eq(items.id, at.itemId)).limit(1);
    if (!it) return null;
    const [groupDefault] = at.companyId && it.groupId ? await ctx.tx.select({ list: itemGroupDefaults.defaultPriceListId }).from(itemGroupDefaults)
      .where(and(eq(itemGroupDefaults.itemGroupId, it.groupId), eq(itemGroupDefaults.companyId, at.companyId))).limit(1) : [];
    const listId = (await this.enabledList(ctx, s?.list, 'buying')) ?? (await this.enabledList(ctx, groupDefault?.list, 'buying')) ?? (await this.settingList(ctx, 'buying'));
    if (!listId) return null;
    const book = await unitsOf(ctx);
    const own = await ctx.tx.select({ uom: itemUoms.uom, factor: itemUoms.factor }).from(itemUoms).where(eq(itemUoms.itemId, at.itemId));
    const factor = at.uom === it.stockUom ? 1 : Number(own.find((u) => u.uom === at.uom)?.factor ?? book.factor(at.uom, it.stockUom) ?? 0) || undefined;
    const base = { priceListId: listId, supplierId: at.supplierId, uom: at.uom, stockUom: it.stockUom, factor, date: at.date };
    const found = await this.rateOn(ctx, { ...base, itemId: at.itemId });
    if (found || !it.variantOf) return found;
    const fromTemplate = await this.rateOn(ctx, { ...base, itemId: it.variantOf });
    return fromTemplate ? { ...fromTemplate, fromTemplate: true } : null;
  }
}
