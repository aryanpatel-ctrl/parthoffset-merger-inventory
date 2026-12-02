import { Injectable } from '@nestjs/common';
import { and, asc, eq, inArray, ne, sql } from 'drizzle-orm';
import { AuditService } from '../../core/audit/audit.service';
import { diff } from '../../core/audit/diff';
import { DomainError } from '../../core/domain-error';
import { SettingsService } from '../../core/settings/settings.service';
import { Ctx } from '../../db/db.service';
import { itemAttributes, itemAttributeValues, itemVariantAttributes, items } from '../../db/schema';
import { masterName, optionalText, textOf } from '../../common/fields';
import { ADD_TYPED_VALUES, attributeValueKey, attributeValueName, PAPER_FIELDS, PaperField, sizeAbbr, sizeOf } from './domain/item-attributes';

export interface AttributeValueInput { id?: unknown; attributeValue?: unknown; abbr?: unknown }
export interface ItemAttributeInput {
  attributeName?: unknown; numericValues?: unknown; fromRange?: unknown; toRange?: unknown; increment?: unknown;
  /** The values grid, whole (ERPNext's child table): a row with its id is that value (renamed: its items follow), one without is new, one left out is removed */
  values?: AttributeValueInput[];
  reason?: unknown;
}
export type AttributeValueRow = { id: string; lineNo: number; attributeValue: string; abbr: string; items: number };
export type ItemAttributeRow = {
  id: string; attributeName: string; numericValues: boolean; fromRange: number | null; toRange: number | null; increment: number | null;
  paperField: PaperField | null; disabled: boolean; values: number; items: number; createdAt: Date; updatedAt: Date;
};

const DOC = 'ITEM_ATTRIBUTE';
const n = (v: string | null) => (v === null ? null : Number(v));
const numberOf = (v: unknown, what: string): number => {
  const x = Number(v);
  if (v === null || v === undefined || v === '' || !Number.isFinite(x)) throw new DomainError(`${what} is a number`, 422);
  return Math.round(x * 1000) / 1000;
};

/**
 * Master › Item Attribute (ERPNext: Item Attribute with its Item Attribute Values; report 2026-12-01 item 8): the
 * attributes item variants differ by. A paper's quality, mill, GSM and size are the built-in four (Paper Quality, Paper
 * Mill, GSM numeric, Size); a company may add its own. A value is once per attribute however it is cased, spaced or
 * punctuated (the database's key, 0207); its abbreviation once per attribute. A value in use is never removed: it is
 * merged into another (ERPNext's rename-merge: every item that has it takes the other, their words and made names
 * follow, and a paper family that becomes another's moves its papers to that template). Renamed, its items' words follow
 * (the database) and their made names (here). Disabled, never deleted; a built-in one stays enabled. A typed word on a
 * paper finds its value, or adds one (setting masters.add_typed_values), or is refused. Rights: itemAttribute_*
 */
@Injectable()
export class ItemAttributesService {
  constructor(private readonly audit: AuditService, private readonly settings: SettingsService) {}

  private async rows(ctx: Ctx, ids?: string[]): Promise<ItemAttributeRow[]> {
    const t = itemAttributes;
    const found = await ctx.tx.select({
      id: t.id, attributeName: t.attributeName, numericValues: t.numericValues, fromRange: t.fromRange, toRange: t.toRange, increment: t.increment,
      paperField: t.paperField, disabled: t.disabled, createdAt: t.createdAt, updatedAt: t.updatedAt,
      values: sql<number>`(select count(*)::int from item_attribute_values v where v.attribute_id = ${t}.id)`,
      items: sql<number>`(select count(distinct x.item_id)::int from item_variant_attributes x where x.attribute_id = ${t}.id)`,
    }).from(t).where(ids ? inArray(t.id, ids) : undefined).orderBy(asc(sql`${t.paperField} is null`), asc(sql`lower(${t.attributeName})`));
    return found.map((r) => ({ ...r, fromRange: n(r.fromRange), toRange: n(r.toRange), increment: n(r.increment), paperField: r.paperField as PaperField | null }));
  }

  async valuesOf(ctx: Ctx, attributeId: string): Promise<AttributeValueRow[]> {
    const v = itemAttributeValues;
    return ctx.tx.select({
      id: v.id, lineNo: v.lineNo, attributeValue: v.attributeValue, abbr: v.abbr,
      items: sql<number>`(select count(*)::int from item_variant_attributes x where x.attribute_value_id = ${v}.id)`,
    }).from(v).where(eq(v.attributeId, attributeId)).orderBy(asc(v.lineNo));
  }

  async get(ctx: Ctx, id: string) {
    const [row] = await this.rows(ctx, [id]);
    if (!row) throw new DomainError('Item attribute not found', 404);
    return { ...row, attributeValues: await this.valuesOf(ctx, id) };
  }

  /** The list: `disabled` its tab (false, true), `q` a part of the name */
  async list(ctx: Ctx, query: { disabled?: boolean[]; q?: unknown } = {}) {
    const q = textOf(query.q).toLowerCase();
    return (await this.rows(ctx))
      .filter((r) => !query.disabled?.length || query.disabled.includes(r.disabled))
      .filter((r) => !q || r.attributeName.toLowerCase().includes(q));
  }

  /** The attribute holding a paper detail (built in, every company has it) */
  async ofPaper(ctx: Ctx, field: PaperField) {
    const [row] = await ctx.tx.select().from(itemAttributes).where(eq(itemAttributes.paperField, field)).limit(1);
    if (!row) throw new DomainError(`Master › Item Attribute has no ${PAPER_FIELDS[field].attribute}`, 404);
    return row;
  }

  /** The values a paper form offers for a detail: id, value, abbr */
  async options(ctx: Ctx, field: PaperField) {
    const a = await this.ofPaper(ctx, field);
    return ctx.tx.select({ id: itemAttributeValues.id, attributeValue: itemAttributeValues.attributeValue, abbr: itemAttributeValues.abbr })
      .from(itemAttributeValues).where(eq(itemAttributeValues.attributeId, a.id)).orderBy(asc(sql`lower(${itemAttributeValues.attributeValue})`));
  }

  private async assertNameFree(ctx: Ctx, name: string, exceptId?: string) {
    const [other] = await ctx.tx.select({ id: itemAttributes.id, name: itemAttributes.attributeName }).from(itemAttributes)
      .where(and(sql`lower(${itemAttributes.attributeName}) = ${name.toLowerCase()}`, exceptId ? ne(itemAttributes.id, exceptId) : undefined)).limit(1);
    if (other) throw new DomainError(`Item attribute ${other.name} already exists`, 409);
  }

  /** Numeric: its range and step (ERPNext: from, to, increment above 0) */
  private rangeOf(input: ItemAttributeInput, before?: ItemAttributeRow) {
    const numericValues = input.numericValues === undefined ? before?.numericValues ?? false : input.numericValues === true;
    if (!numericValues) return { numericValues, fromRange: null, toRange: null, increment: null };
    const fromRange = input.fromRange === undefined && before?.fromRange !== null && before?.fromRange !== undefined ? before.fromRange : numberOf(input.fromRange, 'From');
    const toRange = input.toRange === undefined && before?.toRange !== null && before?.toRange !== undefined ? before.toRange : numberOf(input.toRange, 'To');
    const increment = input.increment === undefined && before?.increment !== null && before?.increment !== undefined ? before.increment : numberOf(input.increment, 'Increment');
    if (!(increment > 0)) throw new DomainError('Increment for a numeric attribute is more than 0', 422);
    if (toRange < fromRange) throw new DomainError('To can\'t be less than From', 422);
    return { numericValues, fromRange, toRange, increment };
  }

  /** The values grid checked: each value once (its key) with an abbreviation once; a Size a sheet size ("23 x 36 in") */
  private valuesOf2(paperField: PaperField | null, given: AttributeValueInput[]) {
    const out = given.map((g, i) => {
      const at = `Value ${i + 1}`;
      const attributeValue = attributeValueName(g.attributeValue);
      if (!attributeValue || !attributeValueKey(attributeValue)) throw new DomainError(`${at}: a value needs letters or digits`, 422);
      if (paperField === 'size' && !sizeOf(attributeValue)) throw new DomainError(`${at}: a size is width x length in inches, as "23 x 36 in" ("${attributeValue}")`, 422);
      const abbr = textOf(g.abbr) || (paperField === 'size' ? sizeAbbr(attributeValue) : attributeValue.toUpperCase().replace(/[^\p{L}\p{N}]+/gu, '').slice(0, 30));
      if (abbr.length > 140) throw new DomainError(`${at}: the abbreviation is at most 140 characters`, 422);
      return { id: typeof g.id === 'string' && g.id ? g.id : null, attributeValue, abbr, key: attributeValueKey(attributeValue) as string };
    });
    const twice = (k: (x: (typeof out)[number]) => string) => out.find((x, i) => out.findIndex((y) => k(y) === k(x)) !== i);
    const sameValue = twice((x) => x.key);
    if (sameValue) throw new DomainError(`Value ${sameValue.attributeValue} is in the list twice (however it is spelt): merge them instead`, 422);
    const sameAbbr = twice((x) => x.abbr.toLowerCase());
    if (sameAbbr) throw new DomainError(`Abbreviation ${sameAbbr.abbr} is on two values: each value has its own`, 422);
    return out;
  }

  async create(ctx: Ctx, input: ItemAttributeInput) {
    const attributeName = masterName(input.attributeName, 'An item attribute');
    await this.assertNameFree(ctx, attributeName);
    const range = this.rangeOf(input);
    const values = range.numericValues ? [] : this.valuesOf2(null, input.values ?? []);
    if (range.numericValues && input.values?.length) throw new DomainError('A numeric attribute has a range, not a list of values', 422);
    const [row] = await ctx.tx.insert(itemAttributes).values({
      tenantId: ctx.tenantId, attributeName, numericValues: range.numericValues, fromRange: range.fromRange === null ? null : String(range.fromRange),
      toRange: range.toRange === null ? null : String(range.toRange), increment: range.increment === null ? null : String(range.increment), createdBy: ctx.userId,
    }).returning({ id: itemAttributes.id });
    if (values.length) await ctx.tx.insert(itemAttributeValues).values(values.map((v) => ({ tenantId: ctx.tenantId, attributeId: row.id, attributeValue: v.attributeValue, abbr: v.abbr })));
    await this.audit.record(ctx, { docType: DOC, docId: row.id, action: 'create', changes: [{ field: 'attributeName', from: null, to: attributeName }, { field: 'values', from: null, to: values.map((v) => v.attributeValue) }], reason: optionalText(input.reason, 'Reason') });
    return this.get(ctx, row.id);
  }

  /**
   * The paper items whose name was made from their words ("FBB - 300 GSM - ITC …") and that have this value: their name
   * in the words they will have when the value reads `to`. Returns the items renamed, old and new name
   */
  private async renameMadeNames(ctx: Ctx, field: PaperField | null, valueId: string, to: string) {
    if (field !== 'quality' && field !== 'mill') return [];
    const was = sql`paper_display_name(x.attributes->>'quality', x.attributes->>'gsm', x.attributes->>'mill')`;
    const made = field === 'quality' ? sql`paper_display_name(${to}, x.attributes->>'gsm', x.attributes->>'mill')` : sql`paper_display_name(x.attributes->>'quality', x.attributes->>'gsm', ${to})`;
    const res = await ctx.tx.execute<{ id: string; old_name: string; new_name: string }>(sql`
      update items i set name = ${made} || substr(x.name, length(${was}) + 1), updated_at = now()
      from items x where x.id = i.id and x.item_type = 'paper' and left(x.name, length(${was})) = ${was}
        and exists (select 1 from item_variant_attributes r where r.item_id = x.id and r.attribute_value_id = ${valueId})
      returning i.id, x.name as old_name, i.name as new_name`);
    for (const r of res.rows) {
      if (r.old_name !== r.new_name) await this.audit.record(ctx, { docType: 'ITEM', docId: r.id, action: 'update', changes: [{ field: 'name', from: r.old_name, to: r.new_name }], reason: `${PAPER_FIELDS[field].attribute} renamed ${to}` });
    }
    return res.rows;
  }

  /** Its name, its range (a numeric one: every number in use stays in it) and its values grid */
  async update(ctx: Ctx, id: string, input: ItemAttributeInput) {
    const before = await this.get(ctx, id);
    const attributeName = input.attributeName === undefined ? before.attributeName : masterName(input.attributeName, 'An item attribute');
    if (attributeName.toLowerCase() !== before.attributeName.toLowerCase()) await this.assertNameFree(ctx, attributeName, id);
    const range = this.rangeOf(input, before);
    if (range.numericValues !== before.numericValues && before.items) throw new DomainError(`${before.attributeName} is on ${before.items} items: it stays ${before.numericValues ? 'numeric' : 'a list of values'}`, 422);
    if (before.paperField && range.numericValues !== before.numericValues) throw new DomainError(`${before.attributeName} is built in: it stays ${before.numericValues ? 'numeric' : 'a list of values'}`, 422);
    if (range.numericValues) {
      const [out] = (await ctx.tx.execute<{ v: string }>(sql`select numeric_value::text as v from item_variant_attributes where attribute_id = ${id} and numeric_value is not null
        and (numeric_value < ${range.fromRange} or numeric_value > ${range.toRange} or mod(numeric_value - ${range.fromRange}, ${range.increment}) <> 0) limit 1`)).rows;
      if (out) throw new DomainError(`An item has ${before.attributeName} ${Number(out.v)}, which the new range leaves out: keep it in the range`, 422);
    }
    const reason = optionalText(input.reason, 'Reason');
    const changes = diff(before, { ...before, attributeName, ...range }, ['attributeName', 'numericValues', 'fromRange', 'toRange', 'increment']);
    await ctx.tx.update(itemAttributes).set({
      attributeName, numericValues: range.numericValues, fromRange: range.fromRange === null ? null : String(range.fromRange),
      toRange: range.toRange === null ? null : String(range.toRange), increment: range.increment === null ? null : String(range.increment), updatedAt: new Date(),
    }).where(eq(itemAttributes.id, id));
    if (input.values !== undefined && !range.numericValues) {
      const given = this.valuesOf2(before.paperField, input.values);
      const had = new Map(before.attributeValues.map((v) => [v.id, v]));
      const unknown = given.find((g) => g.id && !had.has(g.id));
      if (unknown) throw new DomainError(`Value ${unknown.attributeValue} is not one of ${before.attributeName}'s (reload the page)`, 422);
      const removed = before.attributeValues.filter((v) => !given.some((g) => g.id === v.id));
      const used = removed.find((v) => v.items > 0);
      if (used) throw new DomainError(`${used.attributeValue} is on ${used.items} item${used.items === 1 ? '' : 's'}: it can't be removed. Merge it into another value instead`, 422);
      if (removed.length) await ctx.tx.delete(itemAttributeValues).where(inArray(itemAttributeValues.id, removed.map((v) => v.id)));
      // Renamed and changed rows first (a new value may take a key or abbreviation another one gives up)
      for (const g of given.filter((x) => x.id)) {
        const was = had.get(g.id as string) as AttributeValueRow;
        if (was.attributeValue === g.attributeValue && was.abbr === g.abbr) continue;
        if (was.attributeValue !== g.attributeValue) await this.renameMadeNames(ctx, before.paperField, was.id, g.attributeValue);
        await ctx.tx.update(itemAttributeValues).set({ attributeValue: g.attributeValue, abbr: g.abbr, updatedAt: new Date() }).where(eq(itemAttributeValues.id, was.id));
        changes.push({ field: 'value', from: `${was.attributeValue} (${was.abbr})`, to: `${g.attributeValue} (${g.abbr})` });
      }
      const added = given.filter((x) => !x.id);
      if (added.length) await ctx.tx.insert(itemAttributeValues).values(added.map((v) => ({ tenantId: ctx.tenantId, attributeId: id, attributeValue: v.attributeValue, abbr: v.abbr })));
      added.forEach((v) => changes.push({ field: 'value', from: null, to: v.attributeValue }));
      removed.forEach((v) => changes.push({ field: 'value', from: v.attributeValue, to: null }));
    } else if (input.values?.length && range.numericValues) {
      throw new DomainError('A numeric attribute has a range, not a list of values', 422);
    }
    if (changes.length) await this.audit.record(ctx, { docType: DOC, docId: id, action: 'update', changes, reason });
    return this.get(ctx, id);
  }

  /** Disabled: no new item takes it; the items that have it keep it. A built-in one stays enabled */
  async setDisabled(ctx: Ctx, id: string, disabled: unknown, reason?: unknown) {
    if (typeof disabled !== 'boolean') throw new DomainError('Disabled is yes or no', 422);
    const before = await this.get(ctx, id);
    if (before.disabled === disabled) return before;
    if (disabled && before.paperField) throw new DomainError(`${before.attributeName} is built in (a paper's ${PAPER_FIELDS[before.paperField].label.toLowerCase().replace('paper ', '')}): it stays enabled`, 422);
    await ctx.tx.update(itemAttributes).set({ disabled, updatedAt: new Date() }).where(eq(itemAttributes.id, id));
    await this.audit.record(ctx, { docType: DOC, docId: id, action: 'update', changes: [{ field: 'disabled', from: before.disabled, to: disabled }], reason: optionalText(reason, 'Reason') });
    return this.get(ctx, id);
  }

  /**
   * ERPNext's rename-merge of a value: every item that has `valueId` takes `intoId` (their words and made names follow),
   * a paper template whose family then is another active template's hands its papers to that one and goes inactive, and
   * `valueId` goes. The change history records the attribute and each item moved or renamed
   */
  async mergeValue(ctx: Ctx, attributeId: string, valueId: string, intoId: unknown, reason?: unknown) {
    if (typeof intoId !== 'string' || !intoId) throw new DomainError('Choose the value to merge into', 422);
    if (intoId === valueId) throw new DomainError('A value can\'t be merged into itself', 422);
    const attribute = await this.get(ctx, attributeId);
    for (const lock of [valueId, intoId].sort()) await ctx.tx.select({ id: itemAttributeValues.id }).from(itemAttributeValues).where(eq(itemAttributeValues.id, lock)).for('update');
    const from = attribute.attributeValues.find((v) => v.id === valueId);
    const into = attribute.attributeValues.find((v) => v.id === intoId);
    if (!from || !into) throw new DomainError(`Both values are ${attribute.attributeName}'s: choose one of its values`, 422);
    const why = optionalText(reason, 'Reason');
    const field = attribute.paperField;
    // Made names first, while the words still say the old value
    const renamed = await this.renameMadeNames(ctx, field, valueId, into.attributeValue);
    // A paper family that becomes another's: its papers move to that template, it goes inactive
    let movedTemplates = 0;
    if (field === 'quality' || field === 'mill') {
      const res = await ctx.tx.execute<{ dup: string; keep: string; dup_name: string; keep_name: string }>(sql`
        select d.id as dup, k.id as keep, d.name as dup_name, k.name as keep_name from items d
        join item_variant_attributes dr on dr.item_id = d.id and dr.attribute_value_id = ${valueId}
        join items k on k.tenant_id = d.tenant_id and k.item_type = 'paper' and k.has_variants and k.status = 1 and k.id <> d.id
          and attribute_value_key(k.attributes->>'quality') = attribute_value_key(${field === 'quality' ? into.attributeValue : sql`d.attributes->>'quality'`})
          and k.attributes->>'gsm' = d.attributes->>'gsm'
          and coalesce(attribute_value_key(k.attributes->>'mill'), '') = coalesce(attribute_value_key(${field === 'mill' ? into.attributeValue : sql`d.attributes->>'mill'`}), '')
        where d.has_variants and d.item_type = 'paper'`);
      for (const r of res.rows) {
        const moved = await ctx.tx.update(items).set({ variantOf: r.keep, updatedAt: new Date() }).where(eq(items.variantOf, r.dup)).returning({ id: items.id });
        for (const m of moved) await this.audit.record(ctx, { docType: 'ITEM', docId: m.id, action: 'update', changes: [{ field: 'variantOf', from: r.dup_name, to: r.keep_name }], reason: `${from.attributeValue} merged into ${into.attributeValue}` });
        await ctx.tx.update(items).set({ status: 0, updatedAt: new Date() }).where(eq(items.id, r.dup));
        await this.audit.record(ctx, { docType: 'ITEM', docId: r.dup, action: 'update', changes: [{ field: 'status', from: 1, to: 0 }], reason: `Its family is ${r.keep_name}'s now (${from.attributeValue} merged into ${into.attributeValue}): its papers moved there` });
        movedTemplates += 1;
      }
    }
    // The rows: templates first, so each variant still finds its template by the words they then share
    const taking = sql`update item_variant_attributes x set attribute_value_id = ${intoId}, updated_at = now() from items i where i.id = x.item_id and x.attribute_value_id = ${valueId}`;
    const templates = await ctx.tx.execute<{ item_id: string }>(sql`${taking} and i.has_variants returning x.item_id`);
    const others = await ctx.tx.execute<{ item_id: string }>(sql`${taking} and not i.has_variants returning x.item_id`);
    const moved = [...templates.rows, ...others.rows];
    for (const r of moved) await this.audit.record(ctx, { docType: 'ITEM', docId: r.item_id, action: 'update', changes: [{ field: attribute.attributeName, from: from.attributeValue, to: into.attributeValue }], reason: why ?? `Merged into ${into.attributeValue}` });
    await ctx.tx.delete(itemAttributeValues).where(eq(itemAttributeValues.id, valueId));
    await this.audit.record(ctx, { docType: DOC, docId: attributeId, action: 'update', changes: [{ field: 'merged', from: from.attributeValue, to: into.attributeValue }], reason: why, meta: { text: `${from.attributeValue} merged into ${into.attributeValue}: ${moved.length} item${moved.length === 1 ? '' : 's'} moved` } });
    // Papers that now carry the same name as another active paper: said, not refused (the owner makes the extra one inactive)
    const names = renamed.map((r) => r.new_name.trim().toLowerCase());
    const twins = names.length ? await ctx.tx.select({ code: items.code, name: items.name }).from(items)
      .where(and(eq(items.itemType, 'paper'), eq(items.status, 1), eq(items.hasVariants, false), inArray(sql`lower(trim(${items.name}))`, names),
        sql`exists (select 1 from items o where o.item_type = 'paper' and o.status = 1 and not o.has_variants and o.id <> ${items}.id and lower(trim(o.name)) = lower(trim(${items}.name)))`)) : [];
    return { attribute: await this.get(ctx, attributeId), itemsMoved: moved.length, templatesMerged: movedTemplates, sameName: twins.map((x) => `${x.code} ${x.name}`) };
  }

  /**
   * The value a paper detail takes (the paper form, the item master): by id (one of that attribute's), or by the typed
   * words (their key's value; none yet: added, as the setting masters.add_typed_values allows). Undefined: neither given;
   * null: none (a paper with no mill)
   */
  async valueFor(ctx: Ctx, field: PaperField, given: { id?: unknown; text?: unknown }, at = ''): Promise<{ id: string; name: string } | null | undefined> {
    const attribute = await this.ofPaper(ctx, field);
    const label = PAPER_FIELDS[field].attribute;
    if (given.id !== undefined && given.id !== null && given.id !== '') {
      const [row] = typeof given.id === 'string' ? await ctx.tx.select({ id: itemAttributeValues.id, name: itemAttributeValues.attributeValue }).from(itemAttributeValues)
        .where(and(eq(itemAttributeValues.id, given.id), eq(itemAttributeValues.attributeId, attribute.id))).limit(1) : [];
      if (!row) throw new DomainError(`${at}${label}: that value is not one of Master › Item Attribute › ${attribute.attributeName}'s`, 404);
      return row;
    }
    if (given.text === undefined) return given.id === null || given.id === '' ? null : undefined;
    const text = attributeValueName(given.text);
    if (!text) return null;
    const key = attributeValueKey(text);
    if (!key) throw new DomainError(`${at}${label} "${text}" needs letters or digits`, 422);
    const [row] = await ctx.tx.select({ id: itemAttributeValues.id, name: itemAttributeValues.attributeValue }).from(itemAttributeValues)
      .where(and(eq(itemAttributeValues.attributeId, attribute.id), eq(itemAttributeValues.valueKey, key))).limit(1);
    if (row) return row;
    if (!(await this.settings.get<boolean>(ctx, ADD_TYPED_VALUES)).value) throw new DomainError(`${at}${label} ${text} is not one of Master › Item Attribute › ${attribute.attributeName}'s values: add it there first`, 422);
    const abbr = await ctx.tx.execute<{ abbr: string }>(sql`select attribute_value_abbr(${ctx.tenantId}::uuid, ${attribute.id}::uuid, ${field === 'size' ? sizeAbbr(text) : text}) as abbr`);
    const [made] = await ctx.tx.insert(itemAttributeValues).values({ tenantId: ctx.tenantId, attributeId: attribute.id, attributeValue: text, abbr: abbr.rows[0].abbr })
      .returning({ id: itemAttributeValues.id, name: itemAttributeValues.attributeValue });
    await this.audit.record(ctx, { docType: DOC, docId: attribute.id, action: 'update', changes: [{ field: 'value', from: null, to: text }], reason: 'Typed on an item' });
    return made;
  }

  /** An item's attribute rows, in order: attribute, its value (or number), as the item form and the variants list show them */
  async rowsOf(ctx: Ctx, itemIds: string[]) {
    if (!itemIds.length) return new Map<string, { attributeId: string; attribute: string; paperField: PaperField | null; valueId: string | null; value: string | null; numericValue: number | null }[]>();
    const rows = await ctx.tx.select({
      itemId: itemVariantAttributes.itemId, attributeId: itemVariantAttributes.attributeId, attribute: itemAttributes.attributeName, paperField: itemAttributes.paperField,
      valueId: itemVariantAttributes.attributeValueId, value: itemAttributeValues.attributeValue, numericValue: itemVariantAttributes.numericValue,
    }).from(itemVariantAttributes).innerJoin(itemAttributes, eq(itemAttributes.id, itemVariantAttributes.attributeId))
      .leftJoin(itemAttributeValues, eq(itemAttributeValues.id, itemVariantAttributes.attributeValueId))
      .where(inArray(itemVariantAttributes.itemId, itemIds)).orderBy(asc(itemVariantAttributes.lineNo));
    const out = new Map<string, { attributeId: string; attribute: string; paperField: PaperField | null; valueId: string | null; value: string | null; numericValue: number | null }[]>();
    for (const r of rows) out.set(r.itemId, [...(out.get(r.itemId) ?? []), { attributeId: r.attributeId, attribute: r.attribute, paperField: r.paperField as PaperField | null, valueId: r.valueId, value: r.value, numericValue: n(r.numericValue) }]);
    return out;
  }
}
