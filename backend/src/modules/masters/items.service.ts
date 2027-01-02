import { Injectable } from '@nestjs/common';
import { likeText } from '../../common/like';
import { and, asc, eq, ilike, inArray, ne, or, sql, isNull } from 'drizzle-orm';
import { paged, parsePaging } from '../../common/paging';
import { AuditService } from '../../core/audit/audit.service';
import { diff } from '../../core/audit/diff';
import { DomainError } from '../../core/domain-error';
import { SettingsService } from '../../core/settings/settings.service';
import { assertGstRate } from '../../core/tax/gst-rates';
import { Ctx } from '../../db/db.service';
import { clients, items, itemTaxes, itemTaxTemplates, itemUoms, paperTypes, products } from '../../db/schema';
import { idOf } from '../../common/fields';
import { shelfLifeOf } from './domain/fields';
import { attributeValueKey, sizeValue, VARIANT_FIELD_CHOICES, VARIANT_FIELDS, VARIANT_UPDATE, VariantField } from './domain/item-attributes';
import { defaultPurchaseUoms, defaultStockSection, ITEM_TYPES, ItemType, itemTypeOf, PaperAttributes, paperName, parseAttributes, stockSectionOf } from './domain/item-types';
import type { UnitBook } from './domain/units';
import { unitsOf } from './unit-views';
import { ItemUsageHooks } from './item-usage-hooks';
import { MasterCodesService } from './master-codes.service';
import { ItemAttributesService } from './item-attributes.service';
import { HsnCodesService } from './hsn-codes.service';
import { ItemGroupsService } from './item-groups.service';
import { ItemTaxService, ItemTaxTemplatesService, TaxRow, TaxRowShown } from './item-tax.service';

export interface ItemInput {
  code?: string;
  itemType?: string;
  name?: string;
  description?: string | null;
  stockUom?: string;
  hsnCode?: string | null;
  /** Its taxes rows (ERPNext Item.taxes: an Item Tax Template from a date), whole; not given: as they are */
  taxes?: unknown;
  /** A GST rate only (an older form, a script): its taxes become the one row of that rate's template. Ignored when taxes is given */
  gstRate?: number | null;
  rate?: number | null;
  rateUom?: string | null;
  /** Days a delivery keeps from its receipt when the supplier gives no expiry date (null: it does not expire) */
  shelfLifeDays?: number | null;
  /** Store Inventory or Floor Inventory; not given: the type's usual one (ink: floor) */
  stockSection?: string;
  attributes?: Record<string, unknown>;
  /** A paper's Paper Type (Master › Paper Type, the order's; owner 2026-11-22): its id; null takes it off */
  paperTypeId?: string | null;
  /**
   * A paper's quality and mill as values of Master › Item Attribute (Paper Quality, Paper Mill): their ids; not given,
   * the words in attributes (quality, mill) find them (or add them: setting masters.add_typed_values). A mill null: none
   */
  qualityValueId?: string | null;
  millValueId?: string | null;
  /** The template it is a variant of (ERPNext variant_of): a paper takes its quality, GSM and mill; none: the template of the family its words say, made when there is none */
  variantOf?: string | null;
  /** A template (ERPNext has_variants): never bought, stocked or put on a line. Only when it is made */
  hasVariants?: boolean;
  /** Its group in Master › Item Group (of its type); none: the one it has, else its type's group */
  itemGroupId?: string | null;
  /** The unit it is bought in (ERPNext: purchase_uom): one of its units; null: none (lines start as before) */
  purchaseUom?: string | null;
  purchaseUoms?: { uom: string; factor: number }[];
  /**
   * How far above its PO line a GRN may receive it, and a dispatch send it above its order (%; report 2026-12-01 item
   * 20); null: the plant's setting. Not given: as it is
   */
  overDeliveryReceiptAllowance?: number | null;
  /** Why it was made, kept on its first change document (an item typed on a document line: where it was typed) */
  reason?: string | null;
}

const CODE = /^[A-Z0-9][A-Z0-9/_-]{0,29}$/;
const HSN = /^\d{4}(\d{2}(\d{2})?)?$/;
/** The setting: an HSN code's least digits (4, 6 or 8) */
export const HSN_MIN_DIGITS = 'masters.hsn_min_digits';
/** Whether a paper (not a template) is saved only with its sheet width and length (owner 2026-12-12: the ink, coating and sheet checks need them) */
export const PAPER_NEEDS_SIZE = 'masters.paper_needs_size';
/** Whether a paper saved on its form needs its Paper Type (owner 2026-12-12: it says whether the paper is coated, for the ink and coating) */
export const PAPER_NEEDS_TYPE = 'masters.paper_needs_type';
/** The setting: the HSN a product's finished goods item is made with (481920: folding cartons of non-corrugated board) */
export const FINISHED_GOODS_HSN = 'masters.finished_goods_hsn';
const n = (v: string | null) => (v === null ? null : Number(v));
const s = (v: number | null | undefined) => (v === null || v === undefined ? null : String(v));
/**
 * An item's Over Delivery/Receipt Allowance % (ERPNext's field): 0 to 1000, 3 decimals; null or '' the plant's
 * settings; not given: `keep`
 */
const allowanceOf = (v: unknown, keep: number | null): number | null => {
  if (v === undefined) return keep;
  if (v === null || v === '') return null;
  const n = Number(v);
  if (!Number.isFinite(n) || n < 0 || n > 1000) throw new DomainError('The Over Delivery/Receipt Allowance is a % from 0 to 1000 (empty: the plant\'s setting)', 422);
  return Math.round(n * 1000) / 1000;
};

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
    private readonly attributes: ItemAttributesService,
    private readonly hsn: HsnCodesService,
    private readonly groups: ItemGroupsService,
    private readonly taxTemplates: ItemTaxTemplatesService,
    private readonly tax: ItemTaxService,
  ) {}

  /**
   * A paper's details as given, resolved to Master › Item Attribute (ERPNext: a variant's values are its attributes'):
   * a template given (variantOf) gives its quality, GSM and mill; else the quality and mill given (value ids, else the
   * typed words: their value, added as the setting masters.add_typed_values allows); its size a Size value (added the
   * same way). The details then carry the values' spelling, so its name follows it. Any other type: as given
   */
  private async paperDetailsOf(ctx: Ctx, type: ItemType, input: ItemInput, before?: { attributes: Record<string, unknown>; variantOf: string | null; hasVariants: boolean }): Promise<ItemInput & { template: { id: string; name: string } | null }> {
    if (type !== 'paper') {
      if (input.qualityValueId || input.millValueId || input.variantOf || input.hasVariants) throw new DomainError('Only a paper is made from a template and its attributes here', 422);
      return { ...input, template: null };
    }
    const attributes = { ...(input.attributes ?? before?.attributes ?? {}) } as Record<string, unknown>;
    const variantOf = input.variantOf === undefined ? undefined : input.variantOf || null;
    let template: { id: string; name: string } | null = null;
    if (variantOf && !(before?.hasVariants ?? input.hasVariants)) {
      const [t] = await ctx.tx.select({ id: items.id, name: items.name, hasVariants: items.hasVariants, itemType: items.itemType, status: items.status, attributes: items.attributes }).from(items).where(eq(items.id, idOf(variantOf, 'template'))).limit(1);
      if (!t || t.itemType !== 'paper' || !t.hasVariants) throw new DomainError(`${t?.name ?? 'That item'} is not a paper template: choose a template`, 422);
      if (t.status !== 1 && t.id !== before?.variantOf) throw new DomainError(`Template ${t.name} is inactive: choose an active one`, 422);
      const words = t.attributes as Record<string, unknown>;
      attributes.quality = words.quality;
      attributes.gsm = words.gsm;
      if (words.mill) attributes.mill = words.mill;
      else delete attributes.mill;
      template = { id: t.id, name: t.name };
    } else {
      const quality = await this.attributes.valueFor(ctx, 'quality', { id: input.qualityValueId, text: input.qualityValueId ? undefined : attributes.quality ?? '' });
      if (!quality) throw new DomainError('Paper details: quality is required (Master › Item Attribute › Paper Quality)', 422);
      const mill = await this.attributes.valueFor(ctx, 'mill', { id: input.millValueId, text: input.millValueId !== undefined ? undefined : attributes.mill ?? null });
      attributes.quality = quality.name;
      if (mill) attributes.mill = mill.name;
      else delete attributes.mill;
    }
    if (input.hasVariants || before?.hasVariants) {
      // A template is the family: its variants carry the sizes
      delete attributes.widthIn;
      delete attributes.lengthIn;
    } else {
      const size = sizeValue(attributes.widthIn, attributes.lengthIn);
      if (size) await this.attributes.valueFor(ctx, 'size', { text: size });
    }
    return { ...input, attributes, template };
  }

  /**
   * The template of a paper family (its quality, GSM and mill): the active one, else made now (ERPNext: a variant is
   * made from its template), like the paper it is for. Null: not a family (no GSM)
   */
  private async templateFor(ctx: Ctx, attributes: Record<string, unknown>, like: { stockUom: string; hsnCode: string | null; paperTypeId: string | null; itemGroupId: string | null }): Promise<{ id: string; name: string } | null> {
    if (!attributes.gsm) return null;
    const [found] = await ctx.tx.select({ id: items.id, name: items.name }).from(items).where(and(eq(items.itemType, 'paper'), eq(items.hasVariants, true), eq(items.status, 1),
      sql`attribute_value_key(${items.attributes}->>'quality') = ${attributeValueKey(attributes.quality)}`, sql`${items.attributes}->>'gsm' = ${String(attributes.gsm)}`,
      sql`coalesce(attribute_value_key(${items.attributes}->>'mill'), '') = ${attributeValueKey(attributes.mill) ?? ''}`)).limit(1);
    if (found) return found;
    const made: { id: string; name: string } = await this.insert(ctx, 'paper', {
      hasVariants: true, attributes: { quality: attributes.quality, gsm: attributes.gsm, ...(attributes.mill ? { mill: attributes.mill } : {}) },
      stockUom: like.stockUom, hsnCode: like.hsnCode, paperTypeId: like.paperTypeId, itemGroupId: like.itemGroupId, reason: 'The template of its family, made for a paper of it',
    });
    return { id: made.id, name: made.name };
  }

  /** The fields a variant copies from its template (ERPNext's Item Variant Settings: the setting masters.item_variant_fields) */
  private async variantFields(ctx: Ctx): Promise<VariantField[]> {
    const listed = (await this.settings.get<string[]>(ctx, VARIANT_FIELDS)).value ?? [];
    return VARIANT_FIELD_CHOICES.filter((f) => listed.includes(f));
  }

  /** What a variant takes from its template (the listed fields the input does not give itself) */
  private async fromTemplate(ctx: Ctx, templateId: string, input: ItemInput): Promise<ItemInput> {
    const t = await this.get(ctx, templateId);
    const out: ItemInput = {};
    for (const f of await this.variantFields(ctx)) {
      if (input[f as keyof ItemInput] !== undefined) continue;
      if (f === 'taxes') out.taxes = t.taxes.map((r) => ({ itemTaxTemplateId: r.itemTaxTemplateId, validFrom: r.validFrom }));
      else (out as Record<string, unknown>)[f] = (t as Record<string, unknown>)[f];
    }
    if (out.taxes !== undefined && input.gstRate !== undefined) delete out.taxes;
    return out;
  }

  /** The item's taxes rows as given (taxes, else a GST rate only: that rate's template), checked; undefined: as they are */
  private async taxesOf(ctx: Ctx, input: ItemInput, kept: TaxRow[]): Promise<TaxRow[] | undefined> {
    if (input.taxes !== undefined) return this.taxTemplates.checkRows(ctx, input.taxes, kept);
    if (input.gstRate === undefined) return undefined;
    if (input.gstRate === null || (input.gstRate as unknown) === '') return [];
    const rate = Number(input.gstRate);
    if (!Number.isFinite(rate) || rate < 0) throw new DomainError('GST rate must be a number of 0 or more', 422);
    assertGstRate(rate, 'The item');
    return [{ itemTaxTemplateId: await this.taxTemplates.ofRate(ctx, rate), validFrom: null }];
  }

  private async writeTaxes(ctx: Ctx, itemId: string, rows: TaxRow[]) {
    await ctx.tx.delete(itemTaxes).where(eq(itemTaxes.itemId, itemId));
    if (rows.length) await ctx.tx.insert(itemTaxes).values(rows.map((r) => ({ tenantId: ctx.tenantId, itemId, itemTaxTemplateId: r.itemTaxTemplateId, validFrom: r.validFrom })));
  }

  /** Items' taxes rows as the forms show them */
  private async taxesShown(ctx: Ctx, itemIds: string[]): Promise<Map<string, TaxRowShown[]>> {
    if (!itemIds.length) return new Map();
    const rows = await ctx.tx.select({ itemId: itemTaxes.itemId, lineNo: itemTaxes.lineNo, itemTaxTemplateId: itemTaxes.itemTaxTemplateId, validFrom: itemTaxes.validFrom })
      .from(itemTaxes).where(inArray(itemTaxes.itemId, itemIds)).orderBy(asc(itemTaxes.lineNo));
    const tpl = rows.length ? await ctx.tx.select().from(itemTaxTemplates).where(inArray(itemTaxTemplates.id, [...new Set(rows.map((r) => r.itemTaxTemplateId))])) : [];
    return new Map(itemIds.map((id) => [id, this.taxTemplates.shown(rows.filter((r) => r.itemId === id), tpl)]));
  }

  /** The unit it is bought in: one of its units (its stock unit, a purchase unit, or one Master › Unit Conversions converts) */
  private purchaseUomOf(book: UnitBook, value: string | null | undefined, keep: string | null, stockUom: string, uoms: { uom: string }[]): string | null {
    if (value === null || value === '' || (value === undefined && !keep)) return null;
    // Kept too: a purchase unit taken off the item's units can't stay its purchase unit
    const unit = value === undefined ? (keep as string) : book.offered(value, keep ?? undefined);
    if (unit !== stockUom && !uoms.some((u) => u.uom === unit) && book.factor(unit, stockUom) === null) {
      throw new DomainError(`It can't be bought in ${unit}: ${unit} is not one of its units (give it a conversion from ${unit} to ${stockUom} first)`, 422);
    }
    return unit;
  }

  /**
   * The HSN code as long as the tenant asks (setting masters.hsn_min_digits: 4, 6 or 8; GST: 6 digits from ₹5 crore
   * turnover on B2B invoices, 4 below; ERPNext's GST Settings default 6)
   */
  /**
   * A paper's sheet size, asked where the tenant asks it (setting masters.paper_needs_size, on unless set): the job's
   * ink, coating, lamination and its sheet checks are worked out from it. A template has none (its variants do)
   */
  private async assertPaperSize(ctx: Ctx, type: ItemType, template: boolean, name: string, attributes: Record<string, unknown>) {
    if (type !== 'paper' || template) return;
    if (Number(attributes.widthIn) > 0 && Number(attributes.lengthIn) > 0) return;
    if ((await this.settings.get<boolean>(ctx, PAPER_NEEDS_SIZE)).value === false) return;
    throw new DomainError(`${name}: give the sheet width and length (the job's ink, coating and sheet checks are worked out from it)`, 422);
  }

  private async assertHsnDigits(ctx: Ctx, hsnCode: string | null) {
    if (!hsnCode) return;
    const min = Number((await this.settings.get<number>(ctx, HSN_MIN_DIGITS)).value ?? 4);
    if (hsnCode.length < min) throw new DomainError(`HSN code "${hsnCode}" has ${hsnCode.length} digits: this company gives ${min} or more (System Settings › HSN digits)`, 422);
  }

  /**
   * The checked, complete values of an item of this type (input over what it had). Its units are Master › Units' active
   * ones, or the ones it already has (a unit made inactive since stays on it)
   */
  private values(type: ItemType, input: ItemInput, book: UnitBook, before?: { name: string; attributes: Record<string, unknown>; stockSection?: string; stockUom?: string; rateUom?: string | null; purchaseUoms?: { uom: string }[] }) {
    const attributes = parseAttributes(type, input.attributes ?? before?.attributes ?? {});
    const stockUom = book.offered(input.stockUom ?? ITEM_TYPES[type].stockUom, before?.stockUom);
    // Paper names itself from its details, and follows them, unless someone gave it a name of its own
    const derivedBefore = before && type === 'paper' ? paperName(before.attributes as PaperAttributes) : null;
    const keepsDerived = type === 'paper' && input.name === undefined && (!before || before.name === derivedBefore);
    const name = (keepsDerived ? paperName(attributes as PaperAttributes) : (input.name ?? before?.name ?? '')).trim();
    if (!name) throw new DomainError('An item needs a name', 422);
    const hsnCode = input.hsnCode?.trim() || null;
    if (hsnCode && !HSN.test(hsnCode)) throw new DomainError(`HSN code is 4, 6 or 8 digits ("${hsnCode}")`, 422);
    const had = (uom: string) => before?.purchaseUoms?.find((p) => p.uom === book.find(uom)?.code)?.uom;
    const uoms = (input.purchaseUoms ?? defaultPurchaseUoms(type, stockUom, attributes)).map((u) => ({ uom: book.offered(u.uom, had(u.uom)), factor: Number(u.factor) }));
    uoms.forEach((u) => {
      if (u.uom === stockUom) throw new DomainError(`${u.uom} is the stock unit: it needs no conversion`, 422);
      if (!Number.isFinite(u.factor) || u.factor <= 0) throw new DomainError(`1 ${u.uom} must be more than 0 ${stockUom}`, 422);
    });
    if (new Set(uoms.map((u) => u.uom)).size !== uoms.length) throw new DomainError('A purchase unit is listed twice', 422);
    const rate = nonNegative(input.rate, 'Rate');
    const rateUom = input.rateUom ? book.of(input.rateUom) : (rate !== null ? stockUom : null);
    if (rateUom && rateUom !== stockUom && !uoms.some((u) => u.uom === rateUom)) throw new DomainError(`The rate's unit ${rateUom} is not one of this item's units`, 422);
    const paperTypeId = input.paperTypeId === undefined || input.paperTypeId === null || input.paperTypeId === '' ? null : idOf(input.paperTypeId, 'paper type');
    if (paperTypeId && type !== 'paper') throw new DomainError('Only a paper has a Paper Type', 422);
    return {
      name, description: input.description?.trim() || null, stockUom, hsnCode, rate, rateUom,
      shelfLifeDays: shelfLifeOf(input.shelfLifeDays), stockSection: stockSectionOf(input.stockSection ?? before?.stockSection ?? defaultStockSection(type)), attributes, paperTypeId, uoms,
    };
  }

  private async taken(ctx: Ctx, code: string): Promise<boolean> {
    return (await ctx.tx.select({ id: items.id }).from(items).where(eq(items.code, code)).limit(1)).length > 0;
  }

  /**
   * One active item per name and type (a paper's name is its quality, GSM, size and mill): a twin would split the
   * stock, the reorder levels and the holds. A finished goods item is its product's, named by it
   */
  private async assertNameFree(ctx: Ctx, type: ItemType, name: string, exceptId?: string, template = false) {
    if (type === 'finished') return;
    // A template is named by its family as its first variant may be: templates are named apart from the items
    const [other] = await ctx.tx.select({ code: items.code }).from(items)
      .where(and(eq(items.itemType, type), eq(items.status, 1), eq(items.hasVariants, template), sql`lower(trim(${items.name})) = ${name.trim().toLowerCase()}`, exceptId ? ne(items.id, exceptId) : undefined)).limit(1);
    if (other) throw new DomainError(`${template ? 'Template' : ITEM_TYPES[type].label} ${name.trim()} already exists (${other.code}): use that one`, 409);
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

  /**
   * A paper saved on its form (`form`: the Paper screen) needs its Paper Type where the tenant asks it (setting
   * masters.paper_needs_type, on unless set): it says whether the paper is coated, which its ink and coating use. A
   * template is left out
   */
  private async assertPaperTypeChosen(ctx: Ctx, paper: { type: string; template: boolean; paperTypeId: unknown; name: string }) {
    if (paper.type !== 'paper' || paper.template || (typeof paper.paperTypeId === 'string' && paper.paperTypeId.trim())) return;
    if ((await this.settings.get<boolean>(ctx, PAPER_NEEDS_TYPE)).value === false) return;
    throw new DomainError(`${paper.name || 'The paper'}: choose its Paper Type (it says whether the paper is coated: its ink and coating are worked out from it)`, 422);
  }

  async create(ctx: Ctx, input: ItemInput, opts: { form?: boolean } = {}) {
    const type = itemTypeOf(String(input.itemType || ''));
    if (type === 'finished') throw new DomainError('A finished goods item is made by the platform from its product (one per product), not added by hand', 422);
    return this.insert(ctx, type, input, opts);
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

  /**
   * The platform's own item for stock no one picks (0375: reusable waste, our blanks at tooling vendors), by its key:
   * found, or made the first time. Inactive, so it is on no list and no document; only the ledger names it
   */
  async systemItem(ctx: Ctx, key: string, name: string, stockUom: string): Promise<string> {
    const find = async () => (await ctx.tx.select({ id: items.id }).from(items).where(eq(items.systemKey, key)).limit(1))[0]?.id;
    const found = await find();
    if (found) return found;
    const group = await this.groups.resolve(ctx, 'other', null, null);
    const code = `SYS-${key.toUpperCase().replace(/_/g, '-')}`.slice(0, 30);
    const [row] = await ctx.tx.insert(items).values({ tenantId: ctx.tenantId, code, itemType: 'other', name, stockUom, itemGroupId: group.id, systemKey: key, status: 0, createdBy: ctx.userId })
      .onConflictDoNothing().returning({ id: items.id });
    if (!row) {
      const other = await find();
      if (!other) throw new DomainError(`Item code ${code} is the platform's own: give that item another code`, 409);
      return other;
    }
    await this.audit.record(ctx, { docType: 'ITEM', docId: row.id, action: 'create', changes: [{ field: 'code', from: null, to: code }, { field: 'name', from: null, to: name }], reason: 'Kept by the platform for the stock ledger' });
    return row.id;
  }

  private async assertNotSystem(ctx: Ctx, id: string) {
    const [row] = await ctx.tx.select({ key: items.systemKey, name: items.name }).from(items).where(eq(items.id, id)).limit(1);
    if (row?.key) throw new DomainError(`${row.name} is kept by the platform for the stock ledger: it can't be changed`, 422);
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

  private async insert(ctx: Ctx, type: ItemType, given: ItemInput, opts: { form?: boolean } = {}): Promise<ItemRecord> {
    const book = await unitsOf(ctx);
    const template = type === 'paper' && given.hasVariants === true;
    // A variant made from a template takes the template's listed fields (ERPNext's Item Variant Settings)
    const copied = given.variantOf && !template ? await this.fromTemplate(ctx, idOf(given.variantOf, 'template'), given) : {};
    const asked = { ...copied, ...given };
    const group = await this.groups.resolve(ctx, type, asked.itemGroupId, null);
    // A new item with no HSN takes its group's (the nearest up the tree)
    const detailed = await this.paperDetailsOf(ctx, type, { ...asked, hsnCode: asked.hsnCode?.trim() ? asked.hsnCode : group.hsnCode ?? asked.hsnCode });
    // A variant made from its template is named as ERPNext names one: the template's name and its own attribute ("… - 23 x 36 in")
    const size = detailed.template && detailed.name === undefined ? sizeValue(detailed.attributes?.widthIn, detailed.attributes?.lengthIn) : null;
    const input = size && detailed.template ? { ...detailed, name: `${detailed.template.name} - ${size}` } : detailed;
    const v = this.values(type, input, book);
    await this.assertPaperSize(ctx, type, template, v.name, v.attributes as Record<string, unknown>);
    await this.assertNameFree(ctx, type, v.name, undefined, template);
    await this.assertHsnDigits(ctx, v.hsnCode);
    v.hsnCode = await this.hsn.resolve(ctx, v.hsnCode, null);
    await this.assertPaperType(ctx, v.paperTypeId);
    if (opts.form) await this.assertPaperTypeChosen(ctx, { type, template, paperTypeId: v.paperTypeId, name: v.name });
    const taxes = (await this.taxesOf(ctx, input, [])) ?? [];
    const purchaseUom = this.purchaseUomOf(book, input.purchaseUom, null, v.stockUom, v.uoms);
    // A paper is a variant of its family's template (the one given, else found or made now)
    const variantOf: string | null = type !== 'paper' || template ? null
      : input.template?.id ?? (await this.templateFor(ctx, v.attributes, { stockUom: v.stockUom, hsnCode: v.hsnCode, paperTypeId: v.paperTypeId, itemGroupId: group.id }))?.id ?? null;
    let code: string;
    if (input.code) {
      code = input.code.trim().toUpperCase();
      if (!CODE.test(code)) throw new DomainError(`Item code: capital letters, digits, / _ or -, up to 30 characters ("${code}")`, 422);
      if (await this.taken(ctx, code)) throw new DomainError(`Item code ${code} is already used`, 409);
    } else {
      code = await this.codes.next(ctx, template ? 'item.template' : `item.${type}`, (c) => this.taken(ctx, c));
    }
    const [row] = await ctx.tx.insert(items).values({
      tenantId: ctx.tenantId, code, itemType: type, name: v.name, description: v.description, stockUom: v.stockUom, hsnCode: v.hsnCode,
      rate: s(v.rate), rateUom: v.rateUom, shelfLifeDays: v.shelfLifeDays, stockSection: v.stockSection, attributes: v.attributes, paperTypeId: v.paperTypeId,
      hasVariants: template, variantOf, itemGroupId: group.id, purchaseUom, createdBy: ctx.userId,
      overDeliveryReceiptAllowance: s(allowanceOf(input.overDeliveryReceiptAllowance, null)),
    }).returning({ id: items.id });
    if (v.uoms.length) await ctx.tx.insert(itemUoms).values(v.uoms.map((u) => ({ tenantId: ctx.tenantId, itemId: row.id, uom: u.uom, factor: String(u.factor) })));
    if (taxes.length) await this.writeTaxes(ctx, row.id, taxes);
    await this.audit.record(ctx, {
      docType: 'ITEM', docId: row.id, action: 'create', reason: input.reason?.trim() || null,
      changes: [{ field: 'code', from: null, to: code }, { field: 'name', from: null, to: v.name }, { field: 'itemType', from: null, to: type },
        ...(template ? [{ field: 'hasVariants', from: null, to: true }] : []), ...(variantOf ? [{ field: 'variantOf', from: null, to: variantOf }] : [])],
    });
    return this.get(ctx, row.id);
  }

  /** A paper's Paper Type (owner 2026-11-22): an active one of Master › Paper Type, when it has one */
  private async assertPaperType(ctx: Ctx, id: string | null) {
    if (!id) return;
    const [pt] = await ctx.tx.select({ status: paperTypes.status, name: paperTypes.name }).from(paperTypes).where(eq(paperTypes.id, id)).limit(1);
    if (!pt) throw new DomainError('Paper type not found', 404);
    if (pt.status !== 1) throw new DomainError(`Paper type ${pt.name} is inactive: choose an active one`, 422);
  }

  async update(ctx: Ctx, id: string, input: ItemInput, opts: { form?: boolean } = {}) {
    const before = await this.get(ctx, id);
    await this.assertNotSystem(ctx, id);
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
    const book = await unitsOf(ctx);
    const given = await this.paperDetailsOf(ctx, type, { ...input, attributes: type === 'finished' && input.attributes ? { ...before.attributes, ...input.attributes } : input.attributes ?? before.attributes }, before);
    const attributes = given.attributes as Record<string, unknown>;
    const v = this.values(type, {
      ...stored, ...given,
      purchaseUoms: input.purchaseUoms ?? this.followDerived(type, before, attributes),
      attributes,
    }, book, before);
    const itemGroupId = input.itemGroupId === undefined ? before.itemGroupId : (await this.groups.resolve(ctx, type, input.itemGroupId, before.itemGroupId)).id;
    const purchaseUom = this.purchaseUomOf(book, input.purchaseUom, before.purchaseUom, v.stockUom, v.uoms);
    // A paper's family (quality × GSM × mill): a template's stays while it has variants; a variant's change moves it to
    // the template of its new family (the one given, else found or made)
    const family = (a: Record<string, unknown>) => [attributeValueKey(a.quality), String(a.gsm ?? ''), attributeValueKey(a.mill) ?? ''].join('|');
    const familyChanged = type === 'paper' && family(v.attributes) !== family(before.attributes);
    if (before.hasVariants && familyChanged && before.variants > 0) {
      throw new DomainError(`Template ${before.name} has ${before.variants} variant${before.variants === 1 ? '' : 's'}: its quality, GSM and mill are theirs too. Merge the attribute value instead, or make a new template`, 422);
    }
    const variantOf = type !== 'paper' || before.hasVariants ? before.variantOf
      : given.template?.id ?? (familyChanged || !before.variantOf ? (await this.templateFor(ctx, v.attributes, { stockUom: v.stockUom, hsnCode: v.hsnCode, paperTypeId: v.paperTypeId, itemGroupId }))?.id ?? null : before.variantOf);
    const keptTaxes = before.taxes.map((t) => ({ itemTaxTemplateId: t.itemTaxTemplateId, validFrom: t.validFrom }));
    const taxes = (await this.taxesOf(ctx, input, keptTaxes)) ?? keptTaxes;
    const links = { variantOf, itemGroupId, purchaseUom };
    // Its own over-receipt / over-delivery allowance (report 2026-12-01 item 20)
    const allow = { overDeliveryReceiptAllowance: allowanceOf(input.overDeliveryReceiptAllowance, before.overDeliveryReceiptAllowance) };
    // Its details saved again (the paper form): its size is asked as on a new one
    if (input.attributes !== undefined) await this.assertPaperSize(ctx, type, before.hasVariants, v.name, v.attributes as Record<string, unknown>);
    if (before.status === 1 && v.name.trim().toLowerCase() !== before.name.trim().toLowerCase()) await this.assertNameFree(ctx, type, v.name, id, before.hasVariants);
    if (input.hsnCode !== undefined && v.hsnCode !== stored.hsnCode) {
      await this.assertHsnDigits(ctx, v.hsnCode);
      v.hsnCode = await this.hsn.resolve(ctx, v.hsnCode, stored.hsnCode);
    }
    if (v.paperTypeId !== before.paperTypeId) await this.assertPaperType(ctx, v.paperTypeId);
    if (opts.form) await this.assertPaperTypeChosen(ctx, { type, template: before.hasVariants, paperTypeId: v.paperTypeId, name: v.name });
    const after = { ...before, ...v, ...links, ...allow, purchaseUoms: v.uoms, taxes };
    // Every document keeps the item's quantities in its stock unit (SAP: the base unit can't change once used)
    if (v.stockUom !== before.stockUom) {
      const used = await this.usage.usedOn(ctx, id);
      if (used.length) throw new DomainError(`${before.name}'s stock unit stays ${before.stockUom}: its ${used.join(', ')} keep quantities in it. Make a new item for ${v.stockUom}`, 422);
    }
    const changes = diff({ ...before, taxes: keptTaxes } as unknown as Record<string, unknown>, after as unknown as Record<string, unknown>,
      ['name', 'description', 'stockUom', 'hsnCode', 'taxes', 'rate', 'rateUom', 'shelfLifeDays', 'stockSection', 'attributes', 'paperTypeId', 'variantOf', 'itemGroupId', 'purchaseUom', 'purchaseUoms', 'overDeliveryReceiptAllowance']);
    if (!changes.length) return before;
    await ctx.tx.update(items).set({
      name: v.name, description: v.description, stockUom: v.stockUom, hsnCode: v.hsnCode, rate: s(v.rate), rateUom: v.rateUom,
      shelfLifeDays: v.shelfLifeDays, stockSection: v.stockSection, attributes: v.attributes, paperTypeId: v.paperTypeId, ...links,
      overDeliveryReceiptAllowance: s(allow.overDeliveryReceiptAllowance), updatedAt: new Date(),
    }).where(eq(items.id, id));
    if (changes.some((c) => c.field === 'purchaseUoms')) {
      await ctx.tx.delete(itemUoms).where(eq(itemUoms.itemId, id));
      if (v.uoms.length) await ctx.tx.insert(itemUoms).values(v.uoms.map((u) => ({ tenantId: ctx.tenantId, itemId: id, uom: u.uom, factor: String(u.factor) })));
    }
    if (changes.some((c) => c.field === 'taxes')) await this.writeTaxes(ctx, id, taxes);
    await this.audit.record(ctx, { docType: 'ITEM', docId: id, action: 'update', changes });
    if (before.hasVariants) await this.updateVariants(ctx, id, changes.map((c) => c.field));
    return this.get(ctx, id);
  }

  /**
   * A template changed: its variants take the fields Item Variant Settings lists that changed (ERPNext's
   * update_variants), unless the setting masters.item_variant_update is off
   */
  private async updateVariants(ctx: Ctx, templateId: string, changed: string[]) {
    if (!(await this.settings.get<boolean>(ctx, VARIANT_UPDATE)).value) return;
    const fields = (await this.variantFields(ctx)).filter((f) => changed.includes(f === 'stockUom' ? 'stockUom' : f));
    if (!fields.length) return;
    const t = await this.get(ctx, templateId);
    const variants = await ctx.tx.select({ id: items.id }).from(items).where(eq(items.variantOf, templateId));
    for (const variant of variants) {
      const input: ItemInput = {};
      for (const f of fields) {
        if (f === 'taxes') input.taxes = t.taxes.map((r) => ({ itemTaxTemplateId: r.itemTaxTemplateId, validFrom: r.validFrom }));
        else (input as Record<string, unknown>)[f] = (t as Record<string, unknown>)[f];
      }
      await this.update(ctx, variant.id, input);
    }
  }

  /** Active (1) or inactive (0): an inactive item stays on old documents but can't be chosen on new ones */
  async setStatus(ctx: Ctx, id: string, status: number, reason?: string) {
    if (status !== 0 && status !== 1) throw new DomainError('Status is 1 (active) or 0 (inactive)', 422);
    const before = await this.get(ctx, id);
    if (before.status === status) return before;
    await this.assertNotSystem(ctx, id);
    if (before.itemType === 'finished') throw new DomainError('A finished goods item is active while its product is: change the product', 422);
    if (status === 1) await this.assertNameFree(ctx, before.itemType as ItemType, before.name, id);
    await ctx.tx.update(items).set({ status, updatedAt: new Date() }).where(eq(items.id, id));
    await this.audit.record(ctx, { docType: 'ITEM', docId: id, action: 'update', changes: [{ field: 'status', from: before.status, to: status }], reason: reason ?? null });
    return this.get(ctx, id);
  }

  async get(ctx: Ctx, id: string) {
    const [row] = await ctx.tx.select().from(items).where(eq(items.id, id)).limit(1);
    if (!row) throw new DomainError('Item not found', 404);
    const uoms = await ctx.tx.select({ uom: itemUoms.uom, factor: itemUoms.factor }).from(itemUoms).where(eq(itemUoms.itemId, id)).orderBy(asc(itemUoms.uom));
    const taxes = (await this.taxesShown(ctx, [id])).get(id) ?? [];
    const [{ variants }] = row.hasVariants ? await ctx.tx.select({ variants: sql<number>`count(*)::int` }).from(items).where(eq(items.variantOf, id)) : [{ variants: 0 }];
    return {
      id: row.id, code: row.code, itemType: row.itemType, name: row.name, description: row.description, stockUom: row.stockUom,
      hsnCode: row.hsnCode, taxes, gstRate: (await this.tax.ownRates(ctx, [id])).get(id) ?? null, rate: n(row.rate), rateUom: row.rateUom, shelfLifeDays: row.shelfLifeDays, stockSection: row.stockSection,
      attributes: row.attributes as Record<string, unknown>, paperTypeId: row.paperTypeId, purchaseUoms: uoms.map((u) => ({ uom: u.uom, factor: Number(u.factor) })),
      hasVariants: row.hasVariants, variantOf: row.variantOf, variants, itemGroupId: row.itemGroupId, purchaseUom: row.purchaseUom,
      overDeliveryReceiptAllowance: n(row.overDeliveryReceiptAllowance),
      status: row.status, createdAt: row.createdAt, updatedAt: row.updatedAt,
      ...(row.itemType === 'finished' ? { finished: await this.productOf(ctx, (row.attributes as { productId: string }).productId) } : {}),
    };
  }

  /** Several items as `get` gives each, in two reads (a list's rows; a finished goods item is not read here) */
  async getMany(ctx: Ctx, ids: string[]) {
    if (!ids.length) return [];
    const [rows, uoms] = await Promise.all([
      ctx.tx.select().from(items).where(and(inArray(items.id, ids), ne(items.itemType, 'finished'))),
      ctx.tx.select({ itemId: itemUoms.itemId, uom: itemUoms.uom, factor: itemUoms.factor }).from(itemUoms).where(inArray(itemUoms.itemId, ids)).orderBy(asc(itemUoms.uom)),
    ]);
    const byId = new Map(rows.map((r) => [r.id, r]));
    const [taxes, rates] = await Promise.all([this.taxesShown(ctx, ids), this.tax.ownRates(ctx, ids)]);
    return ids.filter((id) => byId.has(id)).map((id) => {
      const row = byId.get(id) as typeof items.$inferSelect;
      return {
        id: row.id, code: row.code, itemType: row.itemType, name: row.name, description: row.description, stockUom: row.stockUom,
        hsnCode: row.hsnCode, taxes: taxes.get(id) ?? [], gstRate: rates.get(id) ?? null, rate: n(row.rate), rateUom: row.rateUom, shelfLifeDays: row.shelfLifeDays, stockSection: row.stockSection,
        attributes: row.attributes as Record<string, unknown>, paperTypeId: row.paperTypeId, purchaseUoms: uoms.filter((u) => u.itemId === id).map((u) => ({ uom: u.uom, factor: Number(u.factor) })),
        hasVariants: row.hasVariants, variantOf: row.variantOf, itemGroupId: row.itemGroupId, purchaseUom: row.purchaseUom,
        status: row.status, createdAt: row.createdAt, updatedAt: row.updatedAt,
      };
    });
  }

  /** A finished goods item's product and client, read from the product (never copied) */
  private async productOf(ctx: Ctx, productId: string) {
    const [p] = await ctx.tx.select({ productId: products.id, productCode: products.code, productName: products.name, clientId: products.clientId, clientName: clients.name })
      .from(products).innerJoin(clients, eq(clients.id, products.clientId)).where(eq(products.id, productId)).limit(1);
    return p ?? null;
  }

  /**
   * A page of items by name. `groupId` an item group (its whole branch: the items of the groups under it too),
   * `variantOf` a template (its variants). Templates are left out (they are never picked for a line), unless
   * `templates`: 'only' (the templates list), 'include' (a master list that shows both)
   */
  async list(ctx: Ctx, query: { type?: string; q?: string; status?: string; page?: string; limit?: string; groupId?: string | null; variantOf?: string | null; templates?: 'only' | 'include' }) {
    const paging = parsePaging(query);
    const branch = query.groupId ? await this.groups.branch(ctx, query.groupId) : null;
    const where = and(
      isNull(items.systemKey),
      query.type ? eq(items.itemType, itemTypeOf(query.type)) : undefined,
      branch ? inArray(items.itemGroupId, branch.length ? branch : [query.groupId as string]) : undefined,
      query.variantOf ? eq(items.variantOf, query.variantOf) : undefined,
      query.templates === 'only' ? eq(items.hasVariants, true) : query.templates === 'include' ? undefined : eq(items.hasVariants, false),
      query.status === 'all' ? undefined : eq(items.status, query.status === '0' ? 0 : 1),
      query.q?.trim() ? or(ilike(items.code, likeText(query.q.trim())), ilike(items.name, likeText(query.q.trim()))) : undefined,
    );
    const [rows, [{ total }]] = await Promise.all([
      ctx.tx.select({ id: items.id, code: items.code, itemType: items.itemType, name: items.name, stockUom: items.stockUom, hsnCode: items.hsnCode, hasVariants: items.hasVariants, variantOf: items.variantOf, status: items.status })
        .from(items).where(where).orderBy(asc(items.name), asc(items.code)).limit(paging.limit).offset(paging.offset),
      ctx.tx.select({ total: sql<number>`count(*)::int` }).from(items).where(where),
    ]);
    return paged(rows, total, paging);
  }

  /** The ids a picker offers: the same rows in the same order as the list above (no templates), read at once and not page by page */
  async pickerIds(ctx: Ctx, query: { type: string; status?: string; limit: number }): Promise<string[]> {
    const rows = await ctx.tx.select({ id: items.id }).from(items).where(and(
      eq(items.itemType, itemTypeOf(query.type)), eq(items.hasVariants, false), isNull(items.systemKey),
      query.status === 'all' ? undefined : eq(items.status, query.status === '0' ? 0 : 1),
    )).orderBy(asc(items.name), asc(items.code)).limit(query.limit);
    return rows.map((r) => r.id);
  }

  /**
   * A quantity in one of the item's units, in its stock unit (5 Ream → 2500 Sheets): by the item's own conversion, else
   * by the company's (Master › Unit Conversions: 500 g of an ink kept in Kg → 0.5 Kg; ERPNext: UOM Conversion Factor)
   */
  async toStockUnits(ctx: Ctx, itemId: string, quantity: number, uom: string): Promise<number> {
    const item = await this.get(ctx, itemId);
    const book = await unitsOf(ctx);
    const unit = book.of(uom);
    if (unit === item.stockUom) return quantity;
    const factor = item.purchaseUoms.find((u) => u.uom === unit)?.factor ?? book.factor(unit, item.stockUom);
    if (factor === null) throw new DomainError(`${item.name} has no conversion from ${unit} to ${item.stockUom} (give it one on the item, or in Master › Unit Conversions)`, 422);
    return quantity * factor;
  }

  /** Whose goods an item is (0373): a customer's own paper, or its scrap, and who gets the scrap of it */
  async ownedBy(ctx: Ctx, itemId: string, clientId: string, scrapOwner: 'customer' | 'us') {
    await ctx.tx.update(items).set({ ownerClientId: clientId, scrapOwner, status: 1 }).where(eq(items.id, itemId));
  }
}

/** An item as ItemsService.get gives it */
export type ItemRecord = Awaited<ReturnType<ItemsService['get']>>;
