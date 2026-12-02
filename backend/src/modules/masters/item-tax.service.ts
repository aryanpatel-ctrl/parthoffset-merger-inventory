import { Injectable } from '@nestjs/common';
import { and, asc, eq, inArray, ne, sql } from 'drizzle-orm';
import { AuditService } from '../../core/audit/audit.service';
import { diff } from '../../core/audit/diff';
import { DomainError } from '../../core/domain-error';
import { SettingsService } from '../../core/settings/settings.service';
import { assertGstRate } from '../../core/tax/gst-rates';
import { Ctx } from '../../db/db.service';
import { hsnCodes, hsnCodeTaxes, itemGroups, itemGroupTaxes, items, itemTaxes, itemTaxTemplates } from '../../db/schema';
import { dateOf, masterName, optionalText, textOf } from '../../common/fields';
import { localToday } from '../../common/local-dates';

/** ERPNext / india_compliance: a template's GST treatment (one not Taxable is 0%) */
export const GST_TREATMENTS = ['Taxable', 'Nil-Rated', 'Exempted', 'Non-GST'] as const;
/** The purchasing setting a line's GST falls back to (modules/purchasing/domain/direct-po-rules DEFAULT_GST) */
const DEFAULT_GST = 'purchasing.default_gst_percent';
const DOC = 'ITEM_TAX_TEMPLATE';

export interface ItemTaxTemplateInput { title?: unknown; gstRate?: unknown; gstTreatment?: unknown; reason?: unknown }
export type ItemTaxTemplateRow = { id: string; title: string; gstRate: number; gstTreatment: string; disabled: boolean; used: number; createdAt: Date; updatedAt: Date };
/** A taxes row (ERPNext Item Tax): a template from a date (none: always) */
export interface TaxRowInput { itemTaxTemplateId?: unknown; validFrom?: unknown }
export type TaxRow = { itemTaxTemplateId: string; validFrom: string | null };
export type TaxRowShown = TaxRow & { lineNo: number; title: string; gstRate: number; gstTreatment: string; disabled: boolean };
/** Where a line's GST came from (get_item_tax_template's order, then the setting) */
export type TaxSource = 'item' | 'item_group' | 'hsn' | 'setting';

/**
 * Master › Item Tax Template (ERPNext: Item Tax Template, india_compliance's GST rate and treatment; report 2026-12-01
 * item 11): a title once per company, a GST rate slab and its treatment (Nil-Rated, Exempted and Non-GST are 0%).
 * Disabled, never deleted (the taxes rows that have it keep it; a disabled one is not taken for a line). The taxes rows of
 * an item, an item group and an HSN code are checked here (checkRows); a line's GST is found by ItemTaxService.
 * Rights: itemTaxTemplate_*
 */
@Injectable()
export class ItemTaxTemplatesService {
  constructor(private readonly audit: AuditService) {}

  private async rows(ctx: Ctx, ids?: string[]): Promise<ItemTaxTemplateRow[]> {
    const t = itemTaxTemplates;
    const found = await ctx.tx.select({
      id: t.id, title: t.title, gstRate: t.gstRate, gstTreatment: t.gstTreatment, disabled: t.disabled, createdAt: t.createdAt, updatedAt: t.updatedAt,
      used: sql<number>`((select count(*) from item_taxes x where x.item_tax_template_id = ${t}.id) + (select count(*) from item_group_taxes x where x.item_tax_template_id = ${t}.id)
        + (select count(*) from hsn_code_taxes x where x.item_tax_template_id = ${t}.id))::int`,
    }).from(t).where(ids ? inArray(t.id, ids) : undefined).orderBy(asc(t.gstRate), asc(sql`lower(${t.title})`));
    return found.map((r) => ({ ...r, gstRate: Number(r.gstRate) }));
  }

  async get(ctx: Ctx, id: string) {
    const [row] = await this.rows(ctx, [id]);
    if (!row) throw new DomainError('Item tax template not found', 404);
    return row;
  }

  async list(ctx: Ctx, query: { disabled?: boolean[]; q?: unknown } = {}) {
    const q = textOf(query.q).toLowerCase();
    return (await this.rows(ctx)).filter((r) => !query.disabled?.length || query.disabled.includes(r.disabled)).filter((r) => !q || r.title.toLowerCase().includes(q));
  }

  /** The enabled ones, for the taxes grids' box */
  async options(ctx: Ctx) {
    return (await this.rows(ctx)).filter((r) => !r.disabled).map(({ id, title, gstRate, gstTreatment }) => ({ id, title, gstRate, gstTreatment }));
  }

  private values(input: ItemTaxTemplateInput, before?: ItemTaxTemplateRow) {
    const title = input.title === undefined && before ? before.title : masterName(input.title, 'An item tax template', 140);
    const gstTreatment = input.gstTreatment === undefined ? before?.gstTreatment ?? 'Taxable' : textOf(input.gstTreatment);
    if (!(GST_TREATMENTS as readonly string[]).includes(gstTreatment)) throw new DomainError(`GST treatment is one of ${GST_TREATMENTS.join(', ')}`, 422);
    const given = input.gstRate === undefined ? before?.gstRate ?? (gstTreatment === 'Taxable' ? undefined : 0) : Number(input.gstRate);
    if (given === undefined || input.gstRate === '' || input.gstRate === null || !Number.isFinite(given)) throw new DomainError('A tax template needs its GST rate', 422);
    assertGstRate(given, 'The tax template');
    if (gstTreatment !== 'Taxable' && given !== 0) throw new DomainError(`A ${gstTreatment} template is 0%: only a Taxable one has a rate`, 422);
    return { title, gstRate: given, gstTreatment };
  }

  private async assertTitleFree(ctx: Ctx, title: string, exceptId?: string) {
    const [other] = await ctx.tx.select({ title: itemTaxTemplates.title }).from(itemTaxTemplates)
      .where(and(sql`lower(${itemTaxTemplates.title}) = ${title.toLowerCase()}`, exceptId ? ne(itemTaxTemplates.id, exceptId) : undefined)).limit(1);
    if (other) throw new DomainError(`Item tax template ${other.title} already exists`, 409);
  }

  async create(ctx: Ctx, input: ItemTaxTemplateInput) {
    const v = this.values(input);
    await this.assertTitleFree(ctx, v.title);
    const [row] = await ctx.tx.insert(itemTaxTemplates).values({ tenantId: ctx.tenantId, ...v, gstRate: String(v.gstRate), createdBy: ctx.userId }).returning({ id: itemTaxTemplates.id });
    await this.audit.record(ctx, { docType: DOC, docId: row.id, action: 'create', changes: diff({}, v), reason: optionalText(input.reason, 'Reason') });
    return this.get(ctx, row.id);
  }

  /** Its title, rate and treatment (a rate in use changes the GST every line takes from it from now on) */
  async update(ctx: Ctx, id: string, input: ItemTaxTemplateInput) {
    const before = await this.get(ctx, id);
    const v = this.values(input, before);
    if (v.title.toLowerCase() !== before.title.toLowerCase()) await this.assertTitleFree(ctx, v.title, id);
    const changes = diff(before, { ...before, ...v }, ['title', 'gstRate', 'gstTreatment']);
    if (!changes.length) return before;
    await ctx.tx.update(itemTaxTemplates).set({ ...v, gstRate: String(v.gstRate), updatedAt: new Date() }).where(eq(itemTaxTemplates.id, id));
    await this.audit.record(ctx, { docType: DOC, docId: id, action: 'update', changes, reason: optionalText(input.reason, 'Reason') });
    return this.get(ctx, id);
  }

  async setDisabled(ctx: Ctx, id: string, disabled: unknown, reason?: unknown) {
    if (typeof disabled !== 'boolean') throw new DomainError('Disabled is yes or no', 422);
    const before = await this.get(ctx, id);
    if (before.disabled === disabled) return before;
    await ctx.tx.update(itemTaxTemplates).set({ disabled, updatedAt: new Date() }).where(eq(itemTaxTemplates.id, id));
    await this.audit.record(ctx, { docType: DOC, docId: id, action: 'update', changes: [{ field: 'disabled', from: before.disabled, to: disabled }], reason: optionalText(reason, 'Reason') });
    return this.get(ctx, id);
  }

  /**
   * A taxes grid as given (an item's, an item group's or an HSN code's): each row an enabled template (or one the record
   * already has), its valid-from a date or none, one row per date
   */
  async checkRows(ctx: Ctx, given: unknown, kept: TaxRow[] = []): Promise<TaxRow[]> {
    if (!Array.isArray(given)) throw new DomainError('Taxes is a list of rows (template, valid from)', 422);
    const rows = given.map((g: TaxRowInput, i) => {
      const at = `Taxes row ${i + 1}`;
      const id = textOf(g?.itemTaxTemplateId);
      if (!id) throw new DomainError(`${at}: choose the item tax template`, 422);
      return { itemTaxTemplateId: id, validFrom: g?.validFrom === undefined || g?.validFrom === null || g?.validFrom === '' ? null : dateOf(g.validFrom, `${at}: valid from`) };
    });
    const ids = [...new Set(rows.map((r) => r.itemTaxTemplateId))];
    const found = ids.length ? await ctx.tx.select({ id: itemTaxTemplates.id, title: itemTaxTemplates.title, disabled: itemTaxTemplates.disabled }).from(itemTaxTemplates).where(inArray(itemTaxTemplates.id, ids)) : [];
    rows.forEach((r, i) => {
      const t = found.find((f) => f.id === r.itemTaxTemplateId);
      if (!t) throw new DomainError(`Taxes row ${i + 1}: item tax template not found`, 404);
      if (t.disabled && !kept.some((k) => k.itemTaxTemplateId === t.id)) throw new DomainError(`Taxes row ${i + 1}: ${t.title} is disabled: choose an enabled template`, 422);
    });
    const dates = rows.map((r) => r.validFrom ?? '');
    const twice = dates.find((d, i) => dates.indexOf(d) !== i);
    if (twice !== undefined) throw new DomainError(`Two taxes rows are valid from ${twice || 'the start'}: one template per date`, 422);
    return rows;
  }

  /** A record's taxes rows as the forms show them */
  shown(rows: { lineNo: number; itemTaxTemplateId: string; validFrom: string | null }[], templates: { id: string; title: string; gstRate: string; gstTreatment: string; disabled: boolean }[]): TaxRowShown[] {
    return rows.map((r) => {
      const t = templates.find((x) => x.id === r.itemTaxTemplateId);
      return { lineNo: r.lineNo, itemTaxTemplateId: r.itemTaxTemplateId, validFrom: r.validFrom, title: t?.title ?? '', gstRate: Number(t?.gstRate ?? 0), gstTreatment: t?.gstTreatment ?? 'Taxable', disabled: t?.disabled ?? false };
    });
  }

  /** The enabled Taxable (or, for 0, Nil-Rated) template of a GST rate: an item given only a rate takes it (made when missing) */
  async ofRate(ctx: Ctx, rate: number): Promise<string> {
    assertGstRate(rate, 'The item');
    const [found] = await ctx.tx.select({ id: itemTaxTemplates.id }).from(itemTaxTemplates)
      .where(and(eq(itemTaxTemplates.gstRate, String(rate)), eq(itemTaxTemplates.disabled, false)))
      .orderBy(asc(sql`${itemTaxTemplates.gstTreatment} <> ${rate === 0 ? 'Nil-Rated' : 'Taxable'}`), asc(itemTaxTemplates.title)).limit(1);
    if (found) return found.id;
    return (await this.create(ctx, { title: `GST ${rate}%`, gstRate: rate, gstTreatment: rate === 0 ? 'Nil-Rated' : 'Taxable', reason: 'An item was given this GST rate' })).id;
  }
}

/** The rows that apply on a date (ERPNext get_applicable_item_taxes + get_latest_item_taxes): enabled, from that date or before; the latest */
const latest = <T extends { validFrom: string | null; disabled: boolean }>(rows: T[], on: string): T | null =>
  rows.filter((r) => !r.disabled && (r.validFrom === null || r.validFrom <= on)).sort((a, b) => (b.validFrom ?? '').localeCompare(a.validFrom ?? ''))[0] ?? null;

/**
 * A line's GST (ERPNext: get_item_tax_template; report 2026-12-01 item 11): the item's own taxes valid on the date, else
 * its item group's (walking up the tree to All Item Groups), else its GST HSN Code's, else the setting
 * purchasing.default_gst_percent for the company or plant (default 18). Used wherever a purchase line takes a GST it was
 * not given: a direct PO, a PO drafted from an MR, a quote and the supplier's quote page
 */
@Injectable()
export class ItemTaxService {
  constructor(private readonly settings: SettingsService) {}

  async taxOf(ctx: Ctx, itemIds: string[], scope: { companyId?: string | null; plantId?: string | null } = {}, date?: string | null) {
    const ids = [...new Set(itemIds)];
    const out = new Map<string, { gstPercent: number; source: TaxSource; itemTaxTemplateId: string | null; title: string | null }>();
    if (!ids.length) return out;
    const on = date ?? localToday((await this.settings.get<string>(ctx, 'masters.time_zone')).value);
    const its = await ctx.tx.select({ id: items.id, groupId: items.itemGroupId, hsnCode: items.hsnCode }).from(items).where(inArray(items.id, ids));
    const tpl = { id: itemTaxTemplates.id, title: itemTaxTemplates.title, gstRate: itemTaxTemplates.gstRate, disabled: itemTaxTemplates.disabled };
    const own = await ctx.tx.select({ ownerId: itemTaxes.itemId, validFrom: itemTaxes.validFrom, ...tpl }).from(itemTaxes).innerJoin(itemTaxTemplates, eq(itemTaxTemplates.id, itemTaxes.itemTaxTemplateId)).where(inArray(itemTaxes.itemId, ids));
    // Every group up the tree from the items' groups
    const groupIds = [...new Set(its.flatMap((i) => (i.groupId ? [i.groupId] : [])))];
    const chain = groupIds.length ? (await ctx.tx.execute<{ id: string; parent: string | null }>(sql`
      with recursive up(id, parent, depth) as (
        select g.id, g.parent_item_group_id, 0 from ${itemGroups} g where g.id in (${sql.join(groupIds.map((g) => sql`${g}::uuid`), sql`, `)})
        union select g.id, g.parent_item_group_id, up.depth + 1 from ${itemGroups} g join up on g.id = up.parent where up.depth < 50
      ) select distinct id, parent from up`)).rows : [];
    const parentOf = new Map(chain.map((c) => [c.id, c.parent]));
    const groupTaxes = chain.length ? await ctx.tx.select({ ownerId: itemGroupTaxes.itemGroupId, validFrom: itemGroupTaxes.validFrom, ...tpl }).from(itemGroupTaxes)
      .innerJoin(itemTaxTemplates, eq(itemTaxTemplates.id, itemGroupTaxes.itemTaxTemplateId)).where(inArray(itemGroupTaxes.itemGroupId, chain.map((c) => c.id))) : [];
    const codes = [...new Set(its.flatMap((i) => (i.hsnCode ? [i.hsnCode] : [])))];
    const hsnTaxes = codes.length ? await ctx.tx.select({ ownerId: hsnCodes.hsnCode, validFrom: hsnCodeTaxes.validFrom, ...tpl }).from(hsnCodeTaxes)
      .innerJoin(hsnCodes, eq(hsnCodes.id, hsnCodeTaxes.hsnCodeId)).innerJoin(itemTaxTemplates, eq(itemTaxTemplates.id, hsnCodeTaxes.itemTaxTemplateId)).where(inArray(hsnCodes.hsnCode, codes)) : [];
    let fallback: number | null = null;
    for (const it of its) {
      let found = latest(own.filter((r) => r.ownerId === it.id), on);
      let source: TaxSource = 'item';
      for (let g = it.groupId, hops = 0; !found && g && hops < 50; g = parentOf.get(g) ?? null, hops += 1) {
        found = latest(groupTaxes.filter((r) => r.ownerId === g), on);
        source = 'item_group';
      }
      if (!found && it.hsnCode) { found = latest(hsnTaxes.filter((r) => r.ownerId === it.hsnCode), on); source = 'hsn'; }
      if (found) out.set(it.id, { gstPercent: Number(found.gstRate), source, itemTaxTemplateId: found.id, title: found.title });
      else {
        fallback ??= Number((await this.settings.get<number>(ctx, DEFAULT_GST, scope)).value);
        out.set(it.id, { gstPercent: fallback, source: 'setting', itemTaxTemplateId: null, title: null });
      }
    }
    return out;
  }

  /** The GST % a purchase line of each item takes when the line gives none */
  async gstOf(ctx: Ctx, itemIds: string[], scope: { companyId?: string | null; plantId?: string | null } = {}, date?: string | null): Promise<Map<string, number>> {
    return new Map([...(await this.taxOf(ctx, itemIds, scope, date))].map(([id, t]) => [id, t.gstPercent]));
  }

  /** An item's own taxes rate valid today (the item forms' GST column): none when it has no taxes row of its own */
  async ownRates(ctx: Ctx, itemIds: string[]): Promise<Map<string, number>> {
    if (!itemIds.length) return new Map();
    const on = localToday((await this.settings.get<string>(ctx, 'masters.time_zone')).value);
    const rows = await ctx.tx.select({ itemId: itemTaxes.itemId, validFrom: itemTaxes.validFrom, gstRate: itemTaxTemplates.gstRate, disabled: itemTaxTemplates.disabled })
      .from(itemTaxes).innerJoin(itemTaxTemplates, eq(itemTaxTemplates.id, itemTaxes.itemTaxTemplateId)).where(inArray(itemTaxes.itemId, itemIds));
    const out = new Map<string, number>();
    for (const id of itemIds) {
      const r = latest(rows.filter((x) => x.itemId === id), on);
      if (r) out.set(id, Number(r.gstRate));
    }
    return out;
  }
}
