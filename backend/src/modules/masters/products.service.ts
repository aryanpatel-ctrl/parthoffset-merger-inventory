import { Injectable } from '@nestjs/common';
import { activeReasonsOf } from './reason-views';
import { likeText } from '../../common/like';
import { and, asc, eq, ilike, inArray, ne, or, sql } from 'drizzle-orm';
import { qualified } from '../../db/sql-helpers';
import { paged, parsePaging } from '../../common/paging';
import { AuditService } from '../../core/audit/audit.service';
import { diff, FieldChange } from '../../core/audit/diff';
import { DomainError } from '../../core/domain-error';
import { OutboxService } from '../../core/events/outbox.service';
import { SettingsService } from '../../core/settings/settings.service';
import { Ctx } from '../../db/db.service';
import { categories, changeLog, clients, items, products, tools, users } from '../../db/schema';
import { CategoriesService } from './categories.service';
import { ClientsService } from './clients.service';
import { ItemsService } from './items.service';
import { handCode } from './domain/fields';
import { idOf, masterName, optionalText, statusOf, textOf } from '../../common/fields';
import { CHANGE_SOURCES, ChangeSource, checkGsm, checkGsmReason, checkRate, checkRateReason, effectiveDate, isRealChange, localToday, parseSize } from './domain/products';
import { MasterCodesService } from './master-codes.service';
import { BOARD_DIRECTIONS } from '../sales/domain/order-rules';
import { optionNamesById } from './process-option-views';
import { ProcessOptionsService } from './process-options.service';

/** A product's usual specs as given (a field not sent keeps what it had); the box style is checked by the caller */
const specsOf = (input: ProductInput, before?: { boxStyleId: string | null; boardDirection: string | null; ups: number | null; packingItemId?: string | null; piecesPerPack?: number | null }) => {
  const boxStyleId = input.boxStyleId === undefined ? before?.boxStyleId ?? null : input.boxStyleId || null;
  const boardDirection = input.boardDirection === undefined ? before?.boardDirection ?? null : optionalText(input.boardDirection, 'Grain', 20);
  if (boardDirection && !(BOARD_DIRECTIONS as readonly string[]).includes(boardDirection)) throw new DomainError('The grain is along the length or along the width', 422);
  const ups = input.ups === undefined ? before?.ups ?? null : input.ups === null || (input.ups as unknown) === '' ? null : Number(input.ups);
  if (ups !== null && !(Number.isInteger(ups) && ups >= 1 && ups <= 500)) throw new DomainError('The usual UPS is a whole number from 1 to 500', 422);
  // Its packing (Rev3 packing by pack size): the item is checked by the caller
  const packingItemId = input.packingItemId === undefined ? before?.packingItemId ?? null : input.packingItemId ? idOf(input.packingItemId, 'packing item') : null;
  const piecesPerPack = input.piecesPerPack === undefined ? before?.piecesPerPack ?? null : input.piecesPerPack === null || (input.piecesPerPack as unknown) === '' ? null : Number(input.piecesPerPack);
  if (piecesPerPack !== null && !(Number.isInteger(piecesPerPack) && piecesPerPack >= 1 && piecesPerPack <= 100000)) throw new DomainError('The pieces in one pack is a whole number from 1 to 100,000', 422);
  return { boxStyleId, boardDirection, ups, packingItemId, piecesPerPack };
};

export interface ProductInput {
  code?: string;
  name?: string;
  categoryId?: string;
  clientId?: string;
  gsm?: number;
  size?: string | null;
  artwork?: string | null;
  rate?: number | null;
  /** Its usual specs (owner 2026-11-17): box style (Master › Process Options, by id), the board's grain, the UPS its Job Sheet usually prints */
  boxStyleId?: string | null;
  boardDirection?: string | null;
  ups?: number | null;
  /** Its packing: the packing item (its shipper carton) and the pieces usually in one pack (Rev3 packing by pack size) */
  packingItemId?: string | null;
  piecesPerPack?: number | null;
}

/** An edit; a change of rate or GSM says why (and, from an order document, from when) */
export interface ProductUpdate extends ProductInput {
  rateChangeReason?: string;
  rateEffectiveDate?: string;
  gsmChangeReason?: string;
  gsmEffectiveDate?: string;
  /** Why the product was edited (kept on the change document) */
  reason?: string;
}

/** Where an edit comes from: the product master (HTTP), or an order document the order flow saves */
export interface ChangeOrigin {
  source?: ChangeSource;
  /** The order document's number (ORD-2026-0012) */
  ref?: string | null;
}

export const PRODUCT_RATE_CHANGE = 'PRODUCT.rate_change';
export const PRODUCT_GSM_CHANGE = 'PRODUCT.gsm_change';

const n = (v: string | null) => (v === null ? null : Number(v));

/**
 * Products: a client's printed product (category, GSM, size, artwork, agreed rate). One active product per name,
 * category and client, as the current app. The code carries the category (the tenant's pattern; Parth Offset:
 * P{#####}{CAT} → P00001BO), so a product's category never changes. A rate or GSM changed from one value to another
 * needs a reason and an effective date, is kept on the product and its change documents, and is announced to the
 * order flow (business event), which updates its own open documents (the current app wrote them from here).
 */
@Injectable()
export class ProductsService {
  constructor(
    private readonly codes: MasterCodesService,
    private readonly audit: AuditService,
    private readonly outbox: OutboxService,
    private readonly settings: SettingsService,
    private readonly categories: CategoriesService,
    private readonly clients: ClientsService,
    private readonly items: ItemsService,
    private readonly options: ProcessOptionsService,
  ) {}

  /** A box style newly chosen: an active one of Master › Process Options › Box style (owner 2026-11-21); the one it has stays */
  private async checkBoxStyle(ctx: Ctx, id: string | null, kept: string | null = null) {
    if (id && id !== kept) await this.options.activeOfKind(ctx, 'box_style', [id], 'The box style');
  }

  /** A packing item chosen for a product: in the Item master, active, not paper (one kept from before stays) */
  private async checkPackingItem(ctx: Ctx, id: string | null, kept: string | null = null) {
    if (!id || id === kept) return;
    const [item] = await ctx.tx.select({ name: items.name, itemType: items.itemType, status: items.status }).from(items).where(eq(items.id, id)).limit(1);
    if (!item) throw new DomainError('The packing item is not in the Item master', 404);
    if (item.status !== 1) throw new DomainError(`${item.name} is inactive: choose an active packing item`, 422);
    if (item.itemType === 'paper' || item.itemType === 'finished') throw new DomainError(`${item.name} is ${item.itemType === 'paper' ? 'paper' : 'a finished good'}: choose the packing item (its shipper carton)`, 422);
  }

  private async today(ctx: Ctx): Promise<string> {
    return localToday((await this.settings.get<string>(ctx, 'masters.time_zone')).value);
  }

  /** A category or client chosen for a product: this tenant's, and active */
  private async activeCategory(ctx: Ctx, id: unknown) {
    const category = await this.categories.get(ctx, idOf(id, 'category'));
    if (category.status !== 1) throw new DomainError(`Category ${category.name} is inactive`, 422);
    return category;
  }

  private async activeClient(ctx: Ctx, id: unknown) {
    const client = await this.clients.get(ctx, idOf(id, 'client'));
    if (client.status !== 1) throw new DomainError(`Client ${client.name} is inactive`, 422);
    return client;
  }

  private async assertUnique(ctx: Ctx, v: { name: string; categoryId: string; clientId: string }, names: { category: string; client: string }, exceptId?: string) {
    const [other] = await ctx.tx.select({ code: products.code, name: products.name }).from(products).where(and(
      sql`lower(${products.name}) = lower(${v.name})`, eq(products.categoryId, v.categoryId), eq(products.clientId, v.clientId), eq(products.status, 1),
      exceptId ? ne(products.id, exceptId) : undefined,
    )).limit(1);
    if (other) throw new DomainError(`${names.client} already has ${other.name} in ${names.category} (${other.code}): use that product, or another name`, 409);
  }

  private async taken(ctx: Ctx, code: string, sameNumber: string): Promise<boolean> {
    return (await ctx.tx.select({ id: products.id }).from(products).where(or(eq(products.code, code), sql`${products.code} ~ ${sameNumber}`)).limit(1)).length > 0;
  }

  /** The code a new product of this category would get now (for the form; saving may give another if someone saves first) */
  async nextCode(ctx: Ctx, categoryId?: string) {
    const category = categoryId ? await this.categories.get(ctx, idOf(categoryId, 'category')) : null;
    return this.codes.peek(ctx, 'product', (c, same) => this.taken(ctx, c, same), category ? { CAT: category.code } : {});
  }

  async create(ctx: Ctx, input: ProductInput) {
    const name = masterName(input.name, 'A product');
    const category = await this.activeCategory(ctx, input.categoryId);
    const client = await this.activeClient(ctx, input.clientId);
    const v = {
      name, categoryId: category.id, clientId: client.id, gsm: checkGsm(input.gsm), size: parseSize(input.size, category.sizeDimensions),
      artwork: optionalText(input.artwork, 'Artwork', 200), rate: checkRate(input.rate), ...specsOf(input),
    };
    await this.checkBoxStyle(ctx, v.boxStyleId);
    await this.checkPackingItem(ctx, v.packingItemId);
    await this.assertUnique(ctx, v, { category: category.name, client: client.name });
    let code: string;
    if (textOf(input.code)) {
      code = handCode(textOf(input.code), 'Product');
      if (await this.taken(ctx, code, '^$')) throw new DomainError(`Product code ${code} is already used`, 409);
    } else {
      code = await this.codes.next(ctx, 'product', (c, same) => this.taken(ctx, c, same), { CAT: category.code });
    }
    const [row] = await ctx.tx.insert(products).values({ tenantId: ctx.tenantId, code, ...v, rate: v.rate === null ? null : String(v.rate), createdBy: ctx.userId })
      .returning({ id: products.id });
    await this.audit.record(ctx, {
      docType: 'PRODUCT', docId: row.id, action: 'create',
      changes: [{ field: 'code', from: null, to: code }, { field: 'name', from: null, to: name }, { field: 'categoryId', from: null, to: category.id }, { field: 'clientId', from: null, to: client.id }],
    });
    // Its finished goods item (decision 6: one per product, made by the platform)
    await this.items.finishedFor(ctx, { id: row.id, name, status: 1 });
    return this.get(ctx, row.id);
  }

  /**
   * An edit. A rate or GSM changed from one value above 0 to another needs its reason; made here it takes effect
   * today, agreed on an order document (origin) from that document's date. The first rate or GSM needs no reason.
   */
  /**
   * The design number the product's ArtWork goes by, kept on the product (the current app's ArtWork wrote it on its
   * product on every save, its number or else the ArtWork's own): a placeholder (new, repeat, -, n/a, text) is not one.
   * Recorded in the product's change documents with where it came from
   */
  async followDesignNumber(ctx: Ctx, productId: string, number: string | null | undefined, from: string) {
    const design = (number ?? '').trim();
    if (!design || ['-', 'new', 'repeat', 'n/a', 'text'].includes(design.toLowerCase())) return;
    const before = await this.get(ctx, productId);
    if ((before.artwork ?? '') === design) return;
    await this.update(ctx, productId, { artwork: design, reason: `Design number of ${from}` });
  }

  /**
   * Its usual specs learnt from an order's document (owner 2026-11-17): only those still empty are filled (what the
   * product master says is kept), recorded with where they came from. A size that does not fit the category is left
   */
  async learnSpecs(ctx: Ctx, productId: string, seen: { size?: string | null; boxStyleId?: string | null; boardDirection?: string | null; ups?: number | null; piecesPerPack?: number | null }, from: string) {
    const before = await this.get(ctx, productId);
    const fill: ProductUpdate = {};
    if (!before.size && seen.size) {
      try { parseSize(seen.size, before.category.sizeDimensions); fill.size = seen.size; } catch { /* not the category's measures: left to the master */ }
    }
    // An active box style only (one made inactive since is left to the master)
    if (!before.boxStyleId && seen.boxStyleId && (await this.options.getMany(ctx, [seen.boxStyleId])).some((o) => o.kind === 'box_style' && o.status === 1)) fill.boxStyleId = seen.boxStyleId;
    if (!before.boardDirection && seen.boardDirection && (BOARD_DIRECTIONS as readonly string[]).includes(seen.boardDirection)) fill.boardDirection = seen.boardDirection;
    if (!before.ups && seen.ups && Number.isInteger(seen.ups) && seen.ups > 0) fill.ups = seen.ups;
    if (!before.piecesPerPack && seen.piecesPerPack && Number.isInteger(seen.piecesPerPack) && seen.piecesPerPack > 0) fill.piecesPerPack = seen.piecesPerPack;
    if (!Object.keys(fill).length) return;
    await this.update(ctx, productId, { ...fill, reason: `Its usual specs, from ${from}` });
  }

  async update(ctx: Ctx, id: string, input: ProductUpdate, origin: ChangeOrigin = {}) {
    const source: ChangeSource = origin.source ?? 'product_master';
    if (!CHANGE_SOURCES.includes(source)) throw new DomainError(`Unknown source of a product change: ${source}`, 422);
    const before = await this.get(ctx, id);
    if (textOf(input.code) && textOf(input.code).toUpperCase() !== before.code) throw new DomainError('A product\'s code can\'t change', 422);
    if (input.categoryId !== undefined && idOf(input.categoryId, 'category') !== before.categoryId) {
      throw new DomainError(`A product's category can't change: its code ${before.code} carries it. Make a new product in the other category`, 422);
    }
    const name = input.name === undefined ? before.name : masterName(input.name, 'A product');
    const client = input.clientId !== undefined && idOf(input.clientId, 'client') !== before.clientId ? await this.activeClient(ctx, input.clientId) : null;
    const v = {
      name, clientId: client?.id ?? before.clientId,
      gsm: input.gsm === undefined ? before.gsm : checkGsm(input.gsm),
      // The size is checked against the category when it is given (a category may have changed its measures since)
      size: input.size === undefined ? before.size : parseSize(input.size, before.category.sizeDimensions),
      artwork: input.artwork === undefined ? before.artwork : optionalText(input.artwork, 'Artwork', 200),
      rate: input.rate === undefined ? before.rate : checkRate(input.rate),
      ...specsOf(input, before),
    };
    await this.checkBoxStyle(ctx, v.boxStyleId, before.boxStyleId);
    await this.checkPackingItem(ctx, v.packingItemId, before.packingItemId);
    if (name.toLowerCase() !== before.name.toLowerCase() || v.clientId !== before.clientId) {
      await this.assertUnique(ctx, { ...v, categoryId: before.categoryId }, { category: before.category.name, client: client?.name ?? before.client.name }, id);
    }

    // A real change of rate or GSM: why, from when, made where (kept with the change even when the words are the same)
    const forced: FieldChange[] = [];
    const tracked = { ...before };
    const today = isRealChange(before.rate, v.rate) || isRealChange(before.gsm, v.gsm) ? await this.today(ctx) : '';
    const rateChange = isRealChange(before.rate, v.rate) ? {
      rateChangeReason: checkRateReason(input.rateChangeReason, await activeReasonsOf(ctx, 'rate_change')), rateEffectiveDate: effectiveDate(input.rateEffectiveDate, source, today, 'rate'),
      rateChangeSource: source, rateChangeRef: optionalText(origin.ref, 'Reference', 50),
    } : null;
    const gsmChange = isRealChange(before.gsm, v.gsm) ? {
      gsmChangeReason: checkGsmReason(input.gsmChangeReason, await activeReasonsOf(ctx, 'gsm_change')), gsmEffectiveDate: effectiveDate(input.gsmEffectiveDate, source, today, 'GSM'),
      gsmChangeSource: source, gsmChangeRef: optionalText(origin.ref, 'Reference', 50),
    } : null;
    for (const change of [rateChange, gsmChange]) {
      if (!change) continue;
      for (const [field, to] of Object.entries(change)) forced.push({ field, from: tracked[field as keyof typeof tracked] ?? null, to });
    }
    const changes = [...diff(before, { ...before, ...v }, ['name', 'clientId', 'gsm', 'size', 'artwork', 'rate', 'boxStyleId', 'boardDirection', 'ups', 'packingItemId', 'piecesPerPack']), ...forced];
    if (!changes.length) return before;
    await ctx.tx.update(products).set({ ...v, rate: v.rate === null ? null : String(v.rate), ...(rateChange ?? {}), ...(gsmChange ?? {}), updatedAt: new Date() })
      .where(eq(products.id, id));
    await this.audit.record(ctx, { docType: 'PRODUCT', docId: id, action: 'update', changes, reason: optionalText(input.reason, 'Reason') });
    if (name !== before.name) await this.items.followProduct(ctx, { id, name, status: before.status });
    if (v.clientId !== before.clientId) await this.toolsFollow(ctx, id, before.clientId, v.clientId);
    if (rateChange) {
      await this.outbox.publish(ctx, { type: PRODUCT_RATE_CHANGE, docType: 'PRODUCT', docId: id, payload: { code: before.code, from: before.rate, to: v.rate, reason: rateChange.rateChangeReason, effectiveDate: rateChange.rateEffectiveDate, source, ref: rateChange.rateChangeRef } });
    }
    if (gsmChange) {
      await this.outbox.publish(ctx, { type: PRODUCT_GSM_CHANGE, docType: 'PRODUCT', docId: id, payload: { code: before.code, from: before.gsm, to: v.gsm, reason: gsmChange.gsmChangeReason, effectiveDate: gsmChange.gsmEffectiveDate, source, ref: gsmChange.gsmChangeRef } });
    }
    return this.get(ctx, id);
  }

  /** A product's dies and blocks take its new client (a tool's client is always its product's), each with its change document */
  private async toolsFollow(ctx: Ctx, productId: string, from: string, to: string) {
    const moved = await ctx.tx.update(tools).set({ clientId: to, updatedAt: new Date() }).where(eq(tools.productId, productId)).returning({ id: tools.id, clientId: tools.clientId });
    for (const t of moved) {
      await this.audit.record(ctx, { docType: 'TOOL', docId: t.id, action: 'update', changes: [{ field: 'clientId', from, to }], reason: 'Its product moved to another client' });
    }
  }

  /** Its finished goods item: found, or made now (a product made before finished goods items, or moved from the current app) */
  async finishedItem(ctx: Ctx, id: string) {
    const p = await this.get(ctx, id);
    return this.items.finishedFor(ctx, { id: p.id, name: p.name, status: p.status });
  }

  /** Active (1) or inactive (0): an inactive product stays on old documents but can't be chosen on new ones */
  async setStatus(ctx: Ctx, id: string, status: unknown, reason?: string) {
    const to = statusOf(status);
    const before = await this.get(ctx, id);
    if (before.status === to) return before;
    if (to === 1) {
      await this.activeCategory(ctx, before.categoryId);
      await this.activeClient(ctx, before.clientId);
      await this.assertUnique(ctx, before, { category: before.category.name, client: before.client.name }, id);
    }
    await ctx.tx.update(products).set({ status: to, updatedAt: new Date() }).where(eq(products.id, id));
    await this.audit.record(ctx, { docType: 'PRODUCT', docId: id, action: 'update', changes: [{ field: 'status', from: before.status, to }], reason: optionalText(reason, 'Reason') });
    await this.items.followProduct(ctx, { id, name: before.name, status: to });
    return this.get(ctx, id);
  }

  async get(ctx: Ctx, id: string) {
    const [row] = await ctx.tx.select({
      p: products,
      category: { id: categories.id, code: categories.code, name: categories.name, sizeDimensions: categories.sizeDimensions, status: categories.status },
      client: { id: clients.id, code: clients.code, name: clients.name, status: clients.status },
    }).from(products)
      .innerJoin(categories, eq(categories.id, products.categoryId))
      .innerJoin(clients, eq(clients.id, products.clientId))
      .where(eq(products.id, id)).limit(1);
    if (!row) throw new DomainError('Product not found', 404);
    const { tenantId: _t, createdBy, rate, ...rest } = row.p;
    // Who made it, by name (none on record: made before makers were kept)
    const [maker] = createdBy ? await ctx.tx.select({ name: users.name }).from(users).where(eq(users.id, createdBy)).limit(1) : [];
    // Its box style's name, as the master has it now
    const boxStyle = rest.boxStyleId ? (await optionNamesById(ctx, [rest.boxStyleId])).get(rest.boxStyleId) ?? null : null;
    const [packing] = rest.packingItemId ? await ctx.tx.select({ name: items.name }).from(items).where(eq(items.id, rest.packingItemId)).limit(1) : [];
    return { ...rest, createdByName: maker?.name ?? null, boxStyle, packingItemName: packing?.name ?? null, rate: n(rate), category: { ...row.category, sizeDimensions: row.category.sizeDimensions as 2 | 3 }, client: row.client };
  }

  /** Several products by id, their own fields only (no category or client read), in one read; one that is gone is left out */
  async getMany(ctx: Ctx, ids: string[]) {
    const unique = [...new Set(ids)];
    if (!unique.length) return [];
    const rows = await ctx.tx.select().from(products).where(inArray(products.id, unique));
    return rows.map(({ tenantId: _t, createdBy: _c, rate, ...rest }) => ({ ...rest, rate: n(rate) }));
  }

  async list(ctx: Ctx, query: { q?: string; status?: string; clientId?: string; categoryId?: string; page?: string; limit?: string }) {
    const paging = parsePaging(query);
    const q = textOf(query.q);
    const where = and(
      query.status === 'all' ? undefined : eq(products.status, query.status === '0' ? 0 : 1),
      query.clientId ? eq(products.clientId, idOf(query.clientId, 'client')) : undefined,
      query.categoryId ? eq(products.categoryId, idOf(query.categoryId, 'category')) : undefined,
      q ? or(ilike(products.code, likeText(q)), ilike(products.name, likeText(q)), ilike(products.artwork, likeText(q))) : undefined,
    );
    const rows = await ctx.tx.select({
      id: products.id, code: products.code, name: products.name, categoryId: products.categoryId, categoryName: categories.name,
      clientId: products.clientId, clientName: clients.name, gsm: products.gsm, size: products.size, artwork: products.artwork, rate: products.rate, status: products.status,
      boxStyleId: products.boxStyleId, boxStyle: sql<string | null>`(select o.name from process_options o where o.id = ${qualified(products.boxStyleId)})`,
      boardDirection: products.boardDirection, ups: products.ups, packingItemId: products.packingItemId, piecesPerPack: products.piecesPerPack,
      packingItemName: sql<string | null>`(select i.name from items i where i.id = ${qualified(products.packingItemId)})`,
    }).from(products)
      .innerJoin(categories, eq(categories.id, products.categoryId))
      .innerJoin(clients, eq(clients.id, products.clientId))
      .where(where).orderBy(asc(products.name), asc(products.code)).limit(paging.limit).offset(paging.offset);
    const [{ total }] = await ctx.tx.select({ total: sql<number>`count(*)::int` }).from(products).where(where);
    return paged(rows.map((r) => ({ ...r, rate: n(r.rate) })), total, paging);
  }

  /**
   * Rate and GSM changes (from one value to another) of every product or one, newest first, from the change documents:
   * what it was, what it became, why, from when, made where, by whom
   */
  async rateHistory(ctx: Ctx, query: { productId?: string; page?: string; limit?: string }) {
    const paging = parsePaging(query);
    const productId = query.productId ? idOf(query.productId, 'product') : null;
    const where = sql`${changeLog.docType} = 'PRODUCT' and ${changeLog.action} = 'update'
      ${productId ? sql`and ${changeLog.docId} = ${productId}` : sql``}
      and exists (select 1 from jsonb_array_elements(${qualified(changeLog.changes)}) e
                  where e->>'field' in ('rate', 'gsm') and jsonb_typeof(e->'from') = 'number' and jsonb_typeof(e->'to') = 'number')`;
    const rows = await ctx.tx.select({
      productId: changeLog.docId, code: products.code, name: products.name, changes: changeLog.changes, userId: changeLog.userId, at: changeLog.at,
    }).from(changeLog).innerJoin(products, eq(products.id, changeLog.docId)).where(where)
      .orderBy(sql`${changeLog.seq} desc`).limit(paging.limit).offset(paging.offset);
    const [{ total }] = await ctx.tx.select({ total: sql<number>`count(*)::int` }).from(changeLog).where(where);
    const pick = (changes: FieldChange[], field: string) => changes.find((c) => c.field === field);
    const figure = (changes: FieldChange[], what: 'rate' | 'gsm') => {
      const c = pick(changes, what);
      if (!c || typeof c.from !== 'number' || typeof c.to !== 'number') return null;
      return {
        from: c.from, to: c.to, reason: pick(changes, `${what}ChangeReason`)?.to ?? null, effectiveDate: pick(changes, `${what}EffectiveDate`)?.to ?? null,
        source: pick(changes, `${what}ChangeSource`)?.to ?? null, ref: pick(changes, `${what}ChangeRef`)?.to ?? null,
      };
    };
    return paged(rows.map((r) => {
      const changes = r.changes as FieldChange[];
      return { productId: r.productId, code: r.code, name: r.name, at: r.at, userId: r.userId, rate: figure(changes, 'rate'), gsm: figure(changes, 'gsm') };
    }), total, paging);
  }
}
