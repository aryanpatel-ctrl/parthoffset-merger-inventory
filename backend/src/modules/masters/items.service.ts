import { Injectable } from '@nestjs/common';
import { likeText } from '../../common/like';
import { and, asc, eq, ilike, or, sql } from 'drizzle-orm';
import { paged, parsePaging } from '../../common/paging';
import { AuditService } from '../../core/audit/audit.service';
import { diff } from '../../core/audit/diff';
import { DomainError } from '../../core/domain-error';
import { SettingsService } from '../../core/settings/settings.service';
import { assertGstRate } from '../../core/tax/gst-rates';
import { Ctx } from '../../db/db.service';
import { clients, items, itemUoms, paperTypes, products } from '../../db/schema';
import { shelfLifeOf } from './domain/fields';
import { defaultPurchaseUoms, defaultStockSection, ITEM_TYPES, ItemType, itemTypeOf, PaperAttributes, paperName, parseAttributes, stockSectionOf } from './domain/item-types';
import { unitOf } from './domain/units';
import { ItemUsageHooks } from './item-usage-hooks';
import { MasterCodesService } from './master-codes.service';

export interface ItemInput {
  code?: string;
  itemType?: string;
  name?: string;
  description?: string | null;
  stockUom?: string;
  hsnCode?: string | null;
  gstRate?: number | null;
  rate?: number | null;
  rateUom?: string | null;
  /** Days a delivery keeps from its receipt when the supplier gives no expiry date (null: it does not expire) */
  shelfLifeDays?: number | null;
  /** Store Inventory or Floor Inventory; not given: the type's usual one (ink: floor) */
  stockSection?: string;
  attributes?: Record<string, unknown>;
  purchaseUoms?: { uom: string; factor: number }[];
  /** Why it was made, kept on its first change document (an item typed on a document line: where it was typed) */
  reason?: string | null;
}

const CODE = /^[A-Z0-9][A-Z0-9/_-]{0,29}$/;
const HSN = /^\d{4}(\d{2}(\d{2})?)?$/;
/** The setting: an HSN code's least digits (4, 6 or 8) */
export const HSN_MIN_DIGITS = 'masters.hsn_min_digits';
/** The setting: the HSN a product's finished goods item is made with (481920: folding cartons of non-corrugated board) */
export const FINISHED_GOODS_HSN = 'masters.finished_goods_hsn';
const n = (v: string | null) => (v === null ? null : Number(v));
const s = (v: number | null | undefined) => (v === null || v === undefined ? null : String(v));

const nonNegative = (value: number | null | undefined, what: string): number | null => {
  if (value === null || value === undefined) return null;
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) throw new DomainError(`${what} must be a number of 0 or more`, 422);
  return value;
};

/** The item master: one table for every type, its purchase units, and its change documents */
@Injectable()
export class ItemsService {
  constructor(
    private readonly codes: MasterCodesService,
    private readonly audit: AuditService,
    private readonly usage: ItemUsageHooks,
    private readonly settings: SettingsService,
  ) {}

  /**
   * The HSN code as long as the tenant asks (setting masters.hsn_min_digits: 4, 6 or 8; GST: 6 digits from ₹5 crore
   * turnover on B2B invoices, 4 below; ERPNext's GST Settings default 6)
   */
  private async assertHsnDigits(ctx: Ctx, hsnCode: string | null) {
    if (!hsnCode) return;
    const min = Number((await this.settings.get<number>(ctx, HSN_MIN_DIGITS)).value ?? 4);
    if (hsnCode.length < min) throw new DomainError(`HSN code "${hsnCode}" has ${hsnCode.length} digits: this company gives ${min} or more (System Settings › HSN digits)`, 422);
  }

  /** The checked, complete values of an item of this type (input over what it had) */
  private values(type: ItemType, input: ItemInput, before?: { name: string; attributes: Record<string, unknown>; stockSection?: string }) {
    const attributes = parseAttributes(type, input.attributes ?? before?.attributes ?? {});
    const stockUom = unitOf(input.stockUom ?? ITEM_TYPES[type].stockUom);
    // Paper names itself from its details, and follows them, unless someone gave it a name of its own
    const derivedBefore = before && type === 'paper' ? paperName(before.attributes as PaperAttributes) : null;
    const keepsDerived = type === 'paper' && input.name === undefined && (!before || before.name === derivedBefore);
    const name = (keepsDerived ? paperName(attributes as PaperAttributes) : (input.name ?? before?.name ?? '')).trim();
    if (!name) throw new DomainError('An item needs a name', 422);
    const hsnCode = input.hsnCode?.trim() || null;
    if (hsnCode && !HSN.test(hsnCode)) throw new DomainError(`HSN code is 4, 6 or 8 digits ("${hsnCode}")`, 422);
    const gstRate = nonNegative(input.gstRate, 'GST rate');
    if (gstRate !== null && gstRate > 100) throw new DomainError('GST rate is a percentage up to 100', 422);
    if (gstRate !== null) assertGstRate(gstRate, 'The item');
    const uoms = (input.purchaseUoms ?? defaultPurchaseUoms(type, stockUom, attributes)).map((u) => ({ uom: unitOf(u.uom), factor: Number(u.factor) }));
    uoms.forEach((u) => {
      if (u.uom === stockUom) throw new DomainError(`${u.uom} is the stock unit: it needs no conversion`, 422);
      if (!Number.isFinite(u.factor) || u.factor <= 0) throw new DomainError(`1 ${u.uom} must be more than 0 ${stockUom}`, 422);
    });
    if (new Set(uoms.map((u) => u.uom)).size !== uoms.length) throw new DomainError('A purchase unit is listed twice', 422);
    const rate = nonNegative(input.rate, 'Rate');
    const rateUom = input.rateUom ? unitOf(input.rateUom) : (rate !== null ? stockUom : null);
    if (rateUom && rateUom !== stockUom && !uoms.some((u) => u.uom === rateUom)) throw new DomainError(`The rate's unit ${rateUom} is not one of this item's units`, 422);
    return {
      name, description: input.description?.trim() || null, stockUom, hsnCode, gstRate, rate, rateUom,
      shelfLifeDays: shelfLifeOf(input.shelfLifeDays), stockSection: stockSectionOf(input.stockSection ?? before?.stockSection ?? defaultStockSection(type)), attributes, uoms,
    };
  }

  private async taken(ctx: Ctx, code: string): Promise<boolean> {
    return (await ctx.tx.select({ id: items.id }).from(items).where(eq(items.code, code)).limit(1)).length > 0;
  }

  /**
   * The purchase units after the details change: a conversion that was the calculated one (paper by the Kg from its
   * GSM and size) follows the new details; one set by hand is kept
   */
  private followDerived(type: ItemType, before: { stockUom: string; attributes: Record<string, unknown>; purchaseUoms: { uom: string; factor: number }[] }, attributes: Record<string, unknown>) {
    const parsed = parseAttributes(type, attributes);
    const was = defaultPurchaseUoms(type, before.stockUom, before.attributes);
    const now = defaultPurchaseUoms(type, before.stockUom, parsed);
    return before.purchaseUoms.map((u) => {
      const derived = was.find((d) => d.uom === u.uom && Math.abs(d.factor - u.factor) < 1e-6);
      const updated = now.find((d) => d.uom === u.uom);
      return derived && updated ? updated : u;
    });
  }

  async create(ctx: Ctx, input: ItemInput) {
    const type = itemTypeOf(String(input.itemType || ''));
    if (type === 'finished') throw new DomainError('A finished goods item is made by the platform from its product (one per product), not added by hand', 422);
    return this.insert(ctx, type, input);
  }

  /**
   * A product's finished goods item (decision 6: one per product, made by the platform): found, or made now, named as
   * the product and active while it is. Made with the product, or the first time a product made before needs it
   */
  async finishedFor(ctx: Ctx, product: { id: string; name: string; status: number }) {
    const [found] = await ctx.tx.select({ id: items.id }).from(items)
      .where(and(eq(items.itemType, 'finished'), sql`${items.attributes}->>'productId' = ${product.id}`)).limit(1);
    if (found) return this.get(ctx, found.id);
    // Its HSN: the company's for finished goods (setting masters.finished_goods_hsn; a delivery challan and an e-way
    // bill need it); changed on the item where a product differs
    const hsnCode = (await this.settings.get<string | null>(ctx, FINISHED_GOODS_HSN)).value ?? undefined;
    const made = await this.insert(ctx, 'finished', { name: product.name, attributes: { productId: product.id }, hsnCode, reason: 'Made for its product (one finished goods item per product)' });
    if (product.status !== 1) await ctx.tx.update(items).set({ status: 0 }).where(eq(items.id, made.id));
    return this.get(ctx, made.id);
  }

  /** Its product renamed, or made active or inactive: the finished goods item follows (when it has one) */
  async followProduct(ctx: Ctx, product: { id: string; name: string; status: number }) {
    const [row] = await ctx.tx.select({ id: items.id, name: items.name, status: items.status }).from(items)
      .where(and(eq(items.itemType, 'finished'), sql`${items.attributes}->>'productId' = ${product.id}`)).limit(1);
    if (!row) return;
    const changes = diff(row, { ...row, name: product.name, status: product.status }, ['name', 'status']);
    if (!changes.length) return;
    await ctx.tx.update(items).set({ name: product.name, status: product.status, updatedAt: new Date() }).where(eq(items.id, row.id));
    await this.audit.record(ctx, { docType: 'ITEM', docId: row.id, action: 'update', changes, reason: 'Its product changed' });
  }

  private async insert(ctx: Ctx, type: ItemType, input: ItemInput) {
    const v = this.values(type, input);
    await this.assertHsnDigits(ctx, v.hsnCode);
    await this.assertPaperType(ctx, v.attributes);
    let code: string;
    if (input.code) {
      code = input.code.trim().toUpperCase();
      if (!CODE.test(code)) throw new DomainError(`Item code: capital letters, digits, / _ or -, up to 30 characters ("${code}")`, 422);
      if (await this.taken(ctx, code)) throw new DomainError(`Item code ${code} is already used`, 409);
    } else {
      code = await this.codes.next(ctx, `item.${type}`, (c) => this.taken(ctx, c));
    }
    const [row] = await ctx.tx.insert(items).values({
      tenantId: ctx.tenantId, code, itemType: type, name: v.name, description: v.description, stockUom: v.stockUom, hsnCode: v.hsnCode,
      gstRate: s(v.gstRate), rate: s(v.rate), rateUom: v.rateUom, shelfLifeDays: v.shelfLifeDays, stockSection: v.stockSection, attributes: v.attributes, createdBy: ctx.userId,
    }).returning({ id: items.id });
    if (v.uoms.length) await ctx.tx.insert(itemUoms).values(v.uoms.map((u) => ({ tenantId: ctx.tenantId, itemId: row.id, uom: u.uom, factor: String(u.factor) })));
    await this.audit.record(ctx, { docType: 'ITEM', docId: row.id, action: 'create', changes: [{ field: 'code', from: null, to: code }, { field: 'name', from: null, to: v.name }, { field: 'itemType', from: null, to: type }], reason: input.reason?.trim() || null });
    return this.get(ctx, row.id);
  }

  /** A paper's Paper Type (owner 2026-11-22): an active one of Master › Paper Type, when it has one */
  private async assertPaperType(ctx: Ctx, attributes: Record<string, unknown>) {
    const id = attributes.paperTypeId;
    if (typeof id !== 'string') return;
    const [pt] = await ctx.tx.select({ status: paperTypes.status, name: paperTypes.name }).from(paperTypes).where(eq(paperTypes.id, id)).limit(1);
    if (!pt) throw new DomainError('Paper type not found', 404);
    if (pt.status !== 1) throw new DomainError(`Paper type ${pt.name} is inactive: choose an active one`, 422);
  }

  async update(ctx: Ctx, id: string, input: ItemInput) {
    const before = await this.get(ctx, id);
    if (input.itemType && input.itemType !== before.itemType) throw new DomainError('An item\'s type can\'t change: make a new item', 422);
    if (input.code && input.code.trim().toUpperCase() !== before.code) throw new DomainError('An item\'s code can\'t change', 422);
    // The stored name is not passed as input: only a name sent now counts as one given by hand (paper names follow
    // their details otherwise)
    const { name: _storedName, ...stored } = before;
    const type = before.itemType as ItemType;
    if (type === 'finished') {
      // Named as its product and for it; its packing (pieces per box and bundle), HSN, GST and stock levels are its own
      if (input.name !== undefined && input.name.trim() !== before.name) throw new DomainError('A finished goods item is named as its product: rename the product', 422);
      if (input.attributes?.productId !== undefined && input.attributes.productId !== before.attributes.productId) throw new DomainError('A finished goods item stays its product\'s', 422);
    }
    const attributes = type === 'finished' && input.attributes ? { ...before.attributes, ...input.attributes } : input.attributes ?? before.attributes;
    const v = this.values(type, {
      ...stored, ...input,
      purchaseUoms: input.purchaseUoms ?? this.followDerived(type, before, attributes),
      attributes,
    }, before);
    if (input.hsnCode !== undefined && v.hsnCode !== stored.hsnCode) await this.assertHsnDigits(ctx, v.hsnCode);
    if (type === 'paper' && v.attributes.paperTypeId !== before.attributes.paperTypeId) await this.assertPaperType(ctx, v.attributes);
    const after = { ...before, ...v, purchaseUoms: v.uoms };
    // Every document keeps the item's quantities in its stock unit (SAP: the base unit can't change once used)
    if (v.stockUom !== before.stockUom) {
      const used = await this.usage.usedOn(ctx, id);
      if (used.length) throw new DomainError(`${before.name}'s stock unit stays ${before.stockUom}: its ${used.join(', ')} keep quantities in it. Make a new item for ${v.stockUom}`, 422);
    }
    const changes = diff(before as unknown as Record<string, unknown>, after as unknown as Record<string, unknown>,
      ['name', 'description', 'stockUom', 'hsnCode', 'gstRate', 'rate', 'rateUom', 'shelfLifeDays', 'stockSection', 'attributes', 'purchaseUoms']);
    if (!changes.length) return before;
    await ctx.tx.update(items).set({
      name: v.name, description: v.description, stockUom: v.stockUom, hsnCode: v.hsnCode, gstRate: s(v.gstRate), rate: s(v.rate), rateUom: v.rateUom,
      shelfLifeDays: v.shelfLifeDays, stockSection: v.stockSection, attributes: v.attributes, updatedAt: new Date(),
    }).where(eq(items.id, id));
    if (changes.some((c) => c.field === 'purchaseUoms')) {
      await ctx.tx.delete(itemUoms).where(eq(itemUoms.itemId, id));
      if (v.uoms.length) await ctx.tx.insert(itemUoms).values(v.uoms.map((u) => ({ tenantId: ctx.tenantId, itemId: id, uom: u.uom, factor: String(u.factor) })));
    }
    await this.audit.record(ctx, { docType: 'ITEM', docId: id, action: 'update', changes });
    return this.get(ctx, id);
  }

  /** Active (1) or inactive (0): an inactive item stays on old documents but can't be chosen on new ones */
  async setStatus(ctx: Ctx, id: string, status: number, reason?: string) {
    if (status !== 0 && status !== 1) throw new DomainError('Status is 1 (active) or 0 (inactive)', 422);
    const before = await this.get(ctx, id);
    if (before.status === status) return before;
    if (before.itemType === 'finished') throw new DomainError('A finished goods item is active while its product is: change the product', 422);
    await ctx.tx.update(items).set({ status, updatedAt: new Date() }).where(eq(items.id, id));
    await this.audit.record(ctx, { docType: 'ITEM', docId: id, action: 'update', changes: [{ field: 'status', from: before.status, to: status }], reason: reason ?? null });
    return this.get(ctx, id);
  }

  async get(ctx: Ctx, id: string) {
    const [row] = await ctx.tx.select().from(items).where(eq(items.id, id)).limit(1);
    if (!row) throw new DomainError('Item not found', 404);
    const uoms = await ctx.tx.select({ uom: itemUoms.uom, factor: itemUoms.factor }).from(itemUoms).where(eq(itemUoms.itemId, id)).orderBy(asc(itemUoms.uom));
    return {
      id: row.id, code: row.code, itemType: row.itemType, name: row.name, description: row.description, stockUom: row.stockUom,
      hsnCode: row.hsnCode, gstRate: n(row.gstRate), rate: n(row.rate), rateUom: row.rateUom, shelfLifeDays: row.shelfLifeDays, stockSection: row.stockSection,
      attributes: row.attributes as Record<string, unknown>, purchaseUoms: uoms.map((u) => ({ uom: u.uom, factor: Number(u.factor) })),
      status: row.status, createdAt: row.createdAt, updatedAt: row.updatedAt,
      ...(row.itemType === 'finished' ? { finished: await this.productOf(ctx, (row.attributes as { productId: string }).productId) } : {}),
    };
  }

  /** A finished goods item's product and client, read from the product (never copied) */
  private async productOf(ctx: Ctx, productId: string) {
    const [p] = await ctx.tx.select({ productId: products.id, productCode: products.code, productName: products.name, clientId: products.clientId, clientName: clients.name })
      .from(products).innerJoin(clients, eq(clients.id, products.clientId)).where(eq(products.id, productId)).limit(1);
    return p ?? null;
  }

  async list(ctx: Ctx, query: { type?: string; q?: string; status?: string; page?: string; limit?: string }) {
    const paging = parsePaging(query);
    const where = and(
      query.type ? eq(items.itemType, itemTypeOf(query.type)) : undefined,
      query.status === 'all' ? undefined : eq(items.status, query.status === '0' ? 0 : 1),
      query.q?.trim() ? or(ilike(items.code, likeText(query.q.trim())), ilike(items.name, likeText(query.q.trim()))) : undefined,
    );
    const [rows, [{ total }]] = await Promise.all([
      ctx.tx.select({ id: items.id, code: items.code, itemType: items.itemType, name: items.name, stockUom: items.stockUom, hsnCode: items.hsnCode, status: items.status })
        .from(items).where(where).orderBy(asc(items.name), asc(items.code)).limit(paging.limit).offset(paging.offset),
      ctx.tx.select({ total: sql<number>`count(*)::int` }).from(items).where(where),
    ]);
    return paged(rows, total, paging);
  }

  /** A quantity in one of the item's units, in its stock unit (5 Ream → 2500 Sheets) */
  async toStockUnits(ctx: Ctx, itemId: string, quantity: number, uom: string): Promise<number> {
    const item = await this.get(ctx, itemId);
    const unit = unitOf(uom);
    if (unit === item.stockUom) return quantity;
    const conversion = item.purchaseUoms.find((u) => u.uom === unit);
    if (!conversion) throw new DomainError(`${item.name} has no conversion from ${unit} to ${item.stockUom}`, 422);
    return quantity * conversion.factor;
  }
}
