import { Injectable } from '@nestjs/common';
import { and, asc, eq, inArray, sql } from 'drizzle-orm';
import { AuditService } from '../../core/audit/audit.service';
import { diff } from '../../core/audit/diff';
import { DomainError } from '../../core/domain-error';
import { Ctx } from '../../db/db.service';
import { companies, hsnCodes, itemGroupDefaults, itemGroups, itemGroupTaxes, items, itemTaxTemplates, plants, priceLists, storageLocations, suppliers } from '../../db/schema';
import { masterName, textOf } from '../../common/fields';
import { ITEM_TYPES, itemTypeOf } from './domain/item-types';
import { ItemTaxTemplatesService, TaxRow, TaxRowShown } from './item-tax.service';

export interface GroupDefaultInput { companyId?: unknown; defaultWarehouseId?: unknown; defaultSupplierId?: unknown; defaultPriceListId?: unknown }
export interface ItemGroupInput {
  itemGroupName?: unknown; parentItemGroupId?: unknown; isGroup?: unknown; itemType?: unknown; hsnCode?: unknown;
  /** ERPNext's Item Group Defaults grid, whole: one row per company */
  defaults?: GroupDefaultInput[];
  /** ERPNext's Item Group taxes grid, whole */
  taxes?: unknown;
  reason?: unknown;
}
export type GroupDefault = { companyId: string; defaultWarehouseId: string | null; defaultSupplierId: string | null; defaultPriceListId: string | null };
export type ItemGroupRow = {
  id: string; itemGroupName: string; parentItemGroupId: string | null; isGroup: boolean; itemType: string | null; itemTypeLabel: string | null; hsnCode: string | null; disabled: boolean;
  root: boolean; depth: number; path: string[]; children: number; items: number; createdAt: Date; updatedAt: Date;
};

const DOC = 'ITEM_GROUP';
const typeLabel = (t: string | null) => (t ? ITEM_TYPES[t as keyof typeof ITEM_TYPES]?.label ?? t : null);
const idText = (v: unknown) => (typeof v === 'string' && v ? v : null);

/**
 * Master › Item Group (ERPNext: Item Group, a tree, with its Item Group Defaults and taxes; report 2026-12-01 item 9):
 * the company's own classification of its items (Paper → Board → FBB → WFBB) beside the item type the code reads. One
 * tree under All Item Groups (no item type, never moved); every other group of one item type (a group right under the
 * root chooses it, the rest take their parent's); a group goes only under a group (is_group), never under itself or its
 * own branch (here and the database, 0212). A group's HSN is a new item's default; its taxes rows the GST of its items
 * that have none of their own (ItemTaxService, up the tree); its defaults per company (store, supplier, buying price
 * list) are read for its own items (defaultsFor: ERPNext get_item_group_defaults). Disabled, never deleted: no new item
 * or group goes in it. Rights: itemGroup_*
 */
@Injectable()
export class ItemGroupsService {
  constructor(private readonly audit: AuditService, private readonly templates: ItemTaxTemplatesService) {}

  /** Every group with its place in the tree (depth, the names above it), in tree order: each branch by name, the type groups in type order */
  async tree(ctx: Ctx, query: { itemType?: unknown; disabled?: boolean[]; q?: unknown } = {}): Promise<ItemGroupRow[]> {
    const type = textOf(query.itemType) ? itemTypeOf(textOf(query.itemType)) : null;
    const g = itemGroups;
    const rows = await ctx.tx.select({
      id: g.id, itemGroupName: g.itemGroupName, parentItemGroupId: g.parentItemGroupId, isGroup: g.isGroup, itemType: g.itemType, hsnCode: g.hsnCode, disabled: g.disabled,
      createdAt: g.createdAt, updatedAt: g.updatedAt,
      children: sql<number>`(select count(*)::int from item_groups c where c.parent_item_group_id = ${g}.id)`,
      items: sql<number>`(select count(*)::int from items i where i.item_group_id = ${g}.id)`,
    }).from(g).orderBy(asc(sql`lower(${g.itemGroupName})`));
    const byParent = new Map<string | null, typeof rows>();
    rows.forEach((r) => byParent.set(r.parentItemGroupId, [...(byParent.get(r.parentItemGroupId) ?? []), r]));
    const typeOrder = Object.keys(ITEM_TYPES);
    const out: ItemGroupRow[] = [];
    const walk = (parentId: string | null, path: string[]) => {
      const list = [...(byParent.get(parentId) ?? [])];
      if (path.length === 1) list.sort((a, b) => typeOrder.indexOf(a.itemType ?? '') - typeOrder.indexOf(b.itemType ?? '') || a.createdAt.getTime() - b.createdAt.getTime());
      for (const r of list) {
        out.push({ ...r, itemTypeLabel: typeLabel(r.itemType), root: r.parentItemGroupId === null, depth: path.length, path });
        walk(r.id, [...path, r.itemGroupName]);
      }
    };
    walk(null, []);
    const q = textOf(query.q).toLowerCase();
    return out
      .filter((r) => !type || r.root || r.itemType === type)
      .filter((r) => !query.disabled?.length || query.disabled.includes(r.disabled))
      .filter((r) => !q || r.itemGroupName.toLowerCase().includes(q) || r.path.some((p) => p.toLowerCase().includes(q)));
  }

  async get(ctx: Ctx, id: string): Promise<ItemGroupRow & { defaults: GroupDefault[]; taxes: TaxRowShown[] }> {
    const row = (await this.tree(ctx)).find((r) => r.id === id);
    if (!row) throw new DomainError('Item group not found', 404);
    const defaults = await ctx.tx.select({ companyId: itemGroupDefaults.companyId, defaultWarehouseId: itemGroupDefaults.defaultWarehouseId, defaultSupplierId: itemGroupDefaults.defaultSupplierId, defaultPriceListId: itemGroupDefaults.defaultPriceListId })
      .from(itemGroupDefaults).where(eq(itemGroupDefaults.itemGroupId, id)).orderBy(asc(itemGroupDefaults.lineNo));
    const taxes = await ctx.tx.select({ lineNo: itemGroupTaxes.lineNo, itemTaxTemplateId: itemGroupTaxes.itemTaxTemplateId, validFrom: itemGroupTaxes.validFrom }).from(itemGroupTaxes)
      .where(eq(itemGroupTaxes.itemGroupId, id)).orderBy(asc(itemGroupTaxes.lineNo));
    const tpl = taxes.length ? await ctx.tx.select().from(itemTaxTemplates).where(inArray(itemTaxTemplates.id, taxes.map((t) => t.itemTaxTemplateId))) : [];
    return { ...row, defaults, taxes: this.templates.shown(taxes, tpl) };
  }

  /** The enabled groups an item of this type may go in (the item forms' box), with their path for the words */
  async options(ctx: Ctx, itemType?: unknown) {
    const type = textOf(itemType) ? itemTypeOf(textOf(itemType)) : null;
    return (await this.tree(ctx, { disabled: [false] })).filter((r) => !r.root && (!type || r.itemType === type))
      .map((r) => ({ id: r.id, itemGroupName: r.itemGroupName, itemType: r.itemType, label: [...r.path.slice(1), r.itemGroupName].join(' › '), isGroup: r.isGroup, hsnCode: r.hsnCode }));
  }

  /** The group and every group under it (a list filtered by a group shows its whole branch) */
  async branch(ctx: Ctx, id: string): Promise<string[]> {
    const res = await ctx.tx.execute<{ id: string }>(sql`
      with recursive down(id, depth) as (
        select id, 0 from ${itemGroups} where id = ${id}
        union all select g.id, down.depth + 1 from ${itemGroups} g join down on g.parent_item_group_id = down.id where down.depth < 50
      ) select id from down`);
    return res.rows.map((r) => r.id);
  }

  private async hsnOf(ctx: Ctx, value: unknown, keep: string | null): Promise<string | null> {
    const code = textOf(value);
    if (!code) return null;
    if (code === keep) return code;
    const [row] = await ctx.tx.select({ disabled: hsnCodes.disabled }).from(hsnCodes).where(eq(hsnCodes.hsnCode, code)).limit(1);
    if (!row) throw new DomainError(`HSN code ${code} is not in Master › GST HSN Code: add it there first`, 422);
    if (row.disabled) throw new DomainError(`HSN code ${code} is disabled: choose an enabled one`, 422);
    return code;
  }

  private async assertNameFree(ctx: Ctx, name: string, exceptId?: string) {
    const [other] = await ctx.tx.select({ id: itemGroups.id, name: itemGroups.itemGroupName, disabled: itemGroups.disabled }).from(itemGroups)
      .where(sql`lower(${itemGroups.itemGroupName}) = ${name.toLowerCase()}`).limit(1);
    if (other && other.id !== exceptId) throw new DomainError(`Item group ${other.name} already exists${other.disabled ? ' (disabled: enable it instead)' : ''}`, 409);
  }

  /** The group it may go under: an enabled group (is_group), never the group itself or one under it (ERPNext's NestedSet check) */
  private async parentOf(ctx: Ctx, value: unknown, self?: { id: string }) {
    const id = idText(value);
    if (!id) throw new DomainError('Choose the group it goes under', 422);
    const [parent] = await ctx.tx.select().from(itemGroups).where(eq(itemGroups.id, id)).limit(1);
    if (!parent) throw new DomainError('The group it goes under was not found', 404);
    if (!parent.isGroup) throw new DomainError(`${parent.itemGroupName} is not a group: tick its Is Group first, or choose another`, 422);
    if (parent.disabled) throw new DomainError(`${parent.itemGroupName} is disabled: choose an enabled group`, 422);
    if (self && (await this.branch(ctx, self.id)).includes(parent.id)) throw new DomainError(`It can't go under itself or a group under it (${parent.itemGroupName})`, 422);
    return parent;
  }

  /** Its item type: its parent's; right under the root, the one chosen */
  private typeUnder(parent: { parentItemGroupId: string | null; itemType: string | null }, given: unknown, had?: string | null) {
    if (parent.parentItemGroupId !== null) {
      if (textOf(given) && itemTypeOf(textOf(given)) !== parent.itemType) throw new DomainError(`A group under a ${typeLabel(parent.itemType)} group is of ${typeLabel(parent.itemType)}`, 422);
      return parent.itemType as string;
    }
    const type = textOf(given) || had;
    if (!type) throw new DomainError('A group right under All Item Groups says its item type', 422);
    return itemTypeOf(type);
  }

  /** The defaults grid checked: a company once, its store (of the company, not a group), an active supplier, an enabled buying list */
  private async defaultsOf(ctx: Ctx, given: GroupDefaultInput[], kept: GroupDefault[] = []): Promise<GroupDefault[]> {
    if (!Array.isArray(given)) throw new DomainError('Defaults is a list of rows, one per company', 422);
    const out: GroupDefault[] = [];
    for (const [i, g] of given.entries()) {
      const at = `Defaults row ${i + 1}`;
      const companyId = idText(g?.companyId);
      if (!companyId) throw new DomainError(`${at}: choose the company`, 422);
      if (out.some((o) => o.companyId === companyId)) throw new DomainError(`${at}: that company has a row already (one per company)`, 422);
      const [company] = await ctx.tx.select({ name: companies.name }).from(companies).where(eq(companies.id, companyId)).limit(1);
      if (!company) throw new DomainError(`${at}: company not found`, 404);
      const had = kept.find((k) => k.companyId === companyId);
      const row: GroupDefault = { companyId, defaultWarehouseId: idText(g.defaultWarehouseId), defaultSupplierId: idText(g.defaultSupplierId), defaultPriceListId: idText(g.defaultPriceListId) };
      if (row.defaultWarehouseId) {
        const [l] = await ctx.tx.select({ name: storageLocations.name, isGroup: storageLocations.isGroup, status: storageLocations.status, kind: storageLocations.kind, companyId: plants.companyId })
          .from(storageLocations).innerJoin(plants, eq(plants.id, storageLocations.plantId)).where(eq(storageLocations.id, row.defaultWarehouseId)).limit(1);
        if (!l) throw new DomainError(`${at}: store not found`, 404);
        if (l.companyId !== companyId) throw new DomainError(`${at}: ${l.name} is another company's store`, 422);
        if (l.isGroup) throw new DomainError(`${at}: ${l.name} is a group of places: choose a place stock is kept in`, 422);
        if (l.kind !== 'store') throw new DomainError(`${at}: ${l.name} is not a store: items are received into a store`, 422);
        if (l.status !== 1 && row.defaultWarehouseId !== had?.defaultWarehouseId) throw new DomainError(`${at}: ${l.name} is inactive`, 422);
      }
      if (row.defaultSupplierId) {
        const [s] = await ctx.tx.select({ name: suppliers.name, status: suppliers.status }).from(suppliers).where(eq(suppliers.id, row.defaultSupplierId)).limit(1);
        if (!s) throw new DomainError(`${at}: supplier not found`, 404);
        if (s.status !== 1 && row.defaultSupplierId !== had?.defaultSupplierId) throw new DomainError(`${at}: ${s.name} is inactive`, 422);
      }
      if (row.defaultPriceListId) {
        const [p] = await ctx.tx.select({ name: priceLists.priceListName, buying: priceLists.buying, enabled: priceLists.enabled }).from(priceLists).where(eq(priceLists.id, row.defaultPriceListId)).limit(1);
        if (!p) throw new DomainError(`${at}: price list not found`, 404);
        if (!p.buying) throw new DomainError(`${at}: ${p.name} is not a buying list (an item group's default price list buys its items)`, 422);
        if (!p.enabled && row.defaultPriceListId !== had?.defaultPriceListId) throw new DomainError(`${at}: ${p.name} is disabled`, 422);
      }
      out.push(row);
    }
    return out;
  }

  private async writeChildren(ctx: Ctx, id: string, defaults: GroupDefault[] | null, taxes: TaxRow[] | null) {
    if (defaults) {
      await ctx.tx.delete(itemGroupDefaults).where(eq(itemGroupDefaults.itemGroupId, id));
      if (defaults.length) await ctx.tx.insert(itemGroupDefaults).values(defaults.map((d) => ({ tenantId: ctx.tenantId, itemGroupId: id, ...d })));
    }
    if (taxes) {
      await ctx.tx.delete(itemGroupTaxes).where(eq(itemGroupTaxes.itemGroupId, id));
      if (taxes.length) await ctx.tx.insert(itemGroupTaxes).values(taxes.map((t) => ({ tenantId: ctx.tenantId, itemGroupId: id, ...t })));
    }
  }

  async create(ctx: Ctx, input: ItemGroupInput) {
    const itemGroupName = masterName(input.itemGroupName, 'An item group', 140);
    const parent = await this.parentOf(ctx, input.parentItemGroupId);
    const itemType = this.typeUnder(parent, input.itemType);
    await this.assertNameFree(ctx, itemGroupName);
    const hsnCode = await this.hsnOf(ctx, input.hsnCode, null);
    const defaults = await this.defaultsOf(ctx, input.defaults ?? []);
    const taxes = input.taxes === undefined ? [] : await this.templates.checkRows(ctx, input.taxes);
    const [row] = await ctx.tx.insert(itemGroups).values({
      tenantId: ctx.tenantId, itemGroupName, parentItemGroupId: parent.id, isGroup: input.isGroup === true, itemType, hsnCode, createdBy: ctx.userId,
    }).returning({ id: itemGroups.id });
    await this.writeChildren(ctx, row.id, defaults, taxes);
    await this.audit.record(ctx, { docType: DOC, docId: row.id, action: 'create', changes: [{ field: 'itemGroupName', from: null, to: itemGroupName }, { field: 'parentItemGroup', from: null, to: parent.itemGroupName }], reason: textOf(input.reason) || null });
    return this.get(ctx, row.id);
  }

  /** Its name, HSN, Is Group, where it is (moved under another group: of its item type, or right under the root), its defaults and taxes */
  async update(ctx: Ctx, id: string, input: ItemGroupInput) {
    const before = await this.get(ctx, id);
    const itemGroupName = input.itemGroupName === undefined ? before.itemGroupName : masterName(input.itemGroupName, 'An item group', 140);
    if (itemGroupName.toLowerCase() !== before.itemGroupName.toLowerCase()) await this.assertNameFree(ctx, itemGroupName, id);
    const moving = input.parentItemGroupId !== undefined && input.parentItemGroupId !== before.parentItemGroupId;
    if (moving && before.root) throw new DomainError(`${before.itemGroupName} is the root of the tree: it stays where it is`, 422);
    const parent = moving ? await this.parentOf(ctx, input.parentItemGroupId, before) : null;
    const itemType = before.root ? null : parent ? this.typeUnder(parent, input.itemType, before.itemType) : before.itemType;
    if (itemType !== before.itemType && (before.items || before.children)) throw new DomainError(`${before.itemGroupName} has ${before.items ? 'items' : 'groups'} in it: its item type stays ${before.itemTypeLabel}`, 422);
    const isGroup = before.root ? true : input.isGroup === undefined ? before.isGroup : input.isGroup === true;
    if (before.isGroup && !isGroup && before.children) throw new DomainError(`${before.itemGroupName} has groups under it: it stays a group`, 422);
    const hsnCode = input.hsnCode === undefined ? before.hsnCode : await this.hsnOf(ctx, input.hsnCode, before.hsnCode);
    const keptTaxes = before.taxes.map((t) => ({ itemTaxTemplateId: t.itemTaxTemplateId, validFrom: t.validFrom }));
    const defaults = input.defaults === undefined ? before.defaults : await this.defaultsOf(ctx, input.defaults, before.defaults);
    const taxes = input.taxes === undefined ? keptTaxes : await this.templates.checkRows(ctx, input.taxes, keptTaxes);
    const changes = diff({ ...before, taxes: keptTaxes }, { ...before, itemGroupName, isGroup, hsnCode, itemType, defaults, taxes }, ['itemGroupName', 'isGroup', 'hsnCode', 'itemType', 'defaults', 'taxes']);
    if (parent) changes.push({ field: 'parentItemGroup', from: before.path[before.path.length - 1] ?? null, to: parent.itemGroupName });
    if (!changes.length) return before;
    await ctx.tx.update(itemGroups).set({ itemGroupName, isGroup, hsnCode, itemType, parentItemGroupId: parent ? parent.id : before.parentItemGroupId, updatedAt: new Date() }).where(eq(itemGroups.id, id));
    await this.writeChildren(ctx, id, changes.some((c) => c.field === 'defaults') ? defaults : null, changes.some((c) => c.field === 'taxes') ? taxes : null);
    await this.audit.record(ctx, { docType: DOC, docId: id, action: 'update', changes, reason: textOf(input.reason) || null });
    return this.get(ctx, id);
  }

  async setDisabled(ctx: Ctx, id: string, disabled: unknown, reason?: unknown) {
    if (typeof disabled !== 'boolean') throw new DomainError('Disabled is yes or no', 422);
    const before = await this.get(ctx, id);
    if (before.disabled === disabled) return before;
    if (disabled && before.root) throw new DomainError(`${before.itemGroupName} is the root of the tree: it stays enabled`, 422);
    if (disabled) {
      const [on] = await ctx.tx.select({ name: itemGroups.itemGroupName }).from(itemGroups).where(and(eq(itemGroups.parentItemGroupId, id), eq(itemGroups.disabled, false))).limit(1);
      if (on) throw new DomainError(`${on.name} under it is enabled: disable the groups under it first`, 422);
    } else if (before.parentItemGroupId) {
      const [parent] = await ctx.tx.select({ name: itemGroups.itemGroupName, disabled: itemGroups.disabled }).from(itemGroups).where(eq(itemGroups.id, before.parentItemGroupId));
      if (parent?.disabled) throw new DomainError(`${parent.name} is disabled: enable it first`, 422);
    }
    await ctx.tx.update(itemGroups).set({ disabled, updatedAt: new Date() }).where(eq(itemGroups.id, id));
    await this.audit.record(ctx, { docType: DOC, docId: id, action: 'update', changes: [{ field: 'disabled', from: before.disabled, to: disabled }], reason: textOf(reason) || null });
    return this.get(ctx, id);
  }

  /**
   * An item's group as given: an enabled group of the item's type, or the one it already has; none given: the one it has,
   * else its type's group right under the root. Returns the group's id and the nearest HSN up the tree (a new item's default)
   */
  async resolve(ctx: Ctx, itemType: string, value: unknown, keep: string | null): Promise<{ id: string; hsnCode: string | null }> {
    const id = idText(value) ?? keep ?? (await ctx.tx.execute<{ id: string | null }>(sql`select item_type_group(${ctx.tenantId}::uuid, ${itemType}) as id`)).rows[0]?.id ?? null;
    const [row] = id ? await ctx.tx.select().from(itemGroups).where(eq(itemGroups.id, id)).limit(1) : [];
    if (!row) throw new DomainError('Item group not found', 404);
    if (row.parentItemGroupId === null) throw new DomainError(`${row.itemGroupName} holds groups only: choose a group under it`, 422);
    if (row.itemType !== itemType) throw new DomainError(`Item group ${row.itemGroupName} is for ${typeLabel(row.itemType)}, not ${typeLabel(itemType)}`, 422);
    if (row.disabled && row.id !== keep) throw new DomainError(`Item group ${row.itemGroupName} is disabled: choose an enabled one`, 422);
    const up = await ctx.tx.execute<{ hsn_code: string | null }>(sql`
      with recursive up(id, parent, hsn_code, depth) as (
        select id, parent_item_group_id, hsn_code, 0 from ${itemGroups} where id = ${row.id}
        union all select g.id, g.parent_item_group_id, g.hsn_code, up.depth + 1 from ${itemGroups} g join up on g.id = up.parent where up.depth < 50
      ) select hsn_code from up where hsn_code is not null order by depth limit 1`);
    return { id: row.id, hsnCode: up.rows[0]?.hsn_code ?? null };
  }

  /** What the defaults grid offers: every company, its stores where stock is kept (not a group), the active suppliers, the enabled buying price lists */
  async defaultChoices(ctx: Ctx) {
    const [companyRows, stores, supplierRows, lists] = await Promise.all([
      ctx.tx.select({ id: companies.id, name: companies.name }).from(companies).orderBy(asc(companies.name)),
      ctx.tx.select({ id: storageLocations.id, name: storageLocations.name, code: storageLocations.code, plantId: storageLocations.plantId, companyId: plants.companyId, plantName: plants.name })
        .from(storageLocations).innerJoin(plants, eq(plants.id, storageLocations.plantId))
        .where(and(eq(storageLocations.kind, 'store'), eq(storageLocations.isGroup, false), eq(storageLocations.status, 1))).orderBy(asc(plants.name), asc(storageLocations.name)),
      ctx.tx.select({ id: suppliers.id, name: suppliers.name, code: suppliers.code }).from(suppliers).where(eq(suppliers.status, 1)).orderBy(asc(suppliers.name)),
      ctx.tx.select({ id: priceLists.id, priceListName: priceLists.priceListName }).from(priceLists).where(and(eq(priceLists.buying, true), eq(priceLists.enabled, true))).orderBy(asc(priceLists.priceListName)),
    ]);
    return { companies: companyRows, stores, suppliers: supplierRows, priceLists: lists };
  }

  /** ERPNext get_item_group_defaults: the defaults row of the item's own group for the company (none: all null) */
  async defaultsFor(ctx: Ctx, itemId: string, companyId: string): Promise<GroupDefault | null> {
    const [row] = await ctx.tx.select({ companyId: itemGroupDefaults.companyId, defaultWarehouseId: itemGroupDefaults.defaultWarehouseId, defaultSupplierId: itemGroupDefaults.defaultSupplierId, defaultPriceListId: itemGroupDefaults.defaultPriceListId })
      .from(itemGroupDefaults).innerJoin(items, eq(items.itemGroupId, itemGroupDefaults.itemGroupId)).where(and(eq(items.id, itemId), eq(itemGroupDefaults.companyId, companyId))).limit(1);
    return row ?? null;
  }
}

/**
 * The items of a group's whole branch (the group and every group under it), or of a template (its variants): a list's
 * filter (Stock, Stock Balance; report 2026-12-01). Any module reads it here (no service to inject)
 */
export const itemIdsIn = async (ctx: Ctx, f: { groupId?: string | null; templateId?: string | null }): Promise<Set<string> | null> => {
  if (!f.groupId && !f.templateId) return null;
  const res = await ctx.tx.execute<{ id: string }>(sql`
    with recursive down(id, depth) as (
      select id, 0 from ${itemGroups} where id = ${f.groupId ?? null}::uuid
      union all select g.id, down.depth + 1 from ${itemGroups} g join down on g.parent_item_group_id = down.id where down.depth < 50
    )
    select i.id from ${items} i where not i.has_variants and (${f.groupId ?? null}::uuid is null or i.item_group_id in (select id from down))
      and (${f.templateId ?? null}::uuid is null or i.variant_of = ${f.templateId ?? null}::uuid)`);
  return new Set(res.rows.map((r) => r.id));
};
