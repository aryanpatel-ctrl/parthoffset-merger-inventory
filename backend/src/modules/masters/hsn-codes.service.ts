import { Injectable } from '@nestjs/common';
import { asc, eq, inArray, sql } from 'drizzle-orm';
import { AuditService } from '../../core/audit/audit.service';
import { diff } from '../../core/audit/diff';
import { DomainError } from '../../core/domain-error';
import { SettingsService } from '../../core/settings/settings.service';
import { Ctx } from '../../db/db.service';
import { hsnCodes, hsnCodeTaxes, itemTaxTemplates } from '../../db/schema';
import { optionalText, textOf } from '../../common/fields';
import { ADD_TYPED_VALUES } from './domain/item-attributes';
import { ItemTaxTemplatesService, TaxRow, TaxRowShown } from './item-tax.service';

export interface HsnInput { hsnCode?: unknown; description?: unknown; taxes?: unknown; reason?: unknown }
export type HsnRow = { id: string; hsnCode: string; description: string | null; disabled: boolean; items: number; taxes: TaxRowShown[]; createdAt: Date; updatedAt: Date };

const HSN = /^\d{4}(\d{2}(\d{2})?)?$/;
const DOC = 'HSN_CODE';

/**
 * Master › GST HSN Code (india_compliance: GST HSN Code with its taxes rows; report 2026-12-01 item 11): a code once per
 * company (4, 6 or 8 digits), its words, and its taxes rows (an Item Tax Template from a date), which an item with no
 * taxes of its own nor in its item group takes. Items link it by the code (documents keep the code), so the code never
 * changes. Disabled, never deleted: no new item takes it; the items that have it keep it. Rights: hsn_*
 */
@Injectable()
export class HsnCodesService {
  constructor(private readonly audit: AuditService, private readonly settings: SettingsService, private readonly templates: ItemTaxTemplatesService) {}

  private async rows(ctx: Ctx, ids?: string[]): Promise<HsnRow[]> {
    const found = await ctx.tx.select({
      id: hsnCodes.id, hsnCode: hsnCodes.hsnCode, description: hsnCodes.description, disabled: hsnCodes.disabled, createdAt: hsnCodes.createdAt, updatedAt: hsnCodes.updatedAt,
      items: sql<number>`(select count(*)::int from items i where i.hsn_code = ${hsnCodes}.hsn_code)`,
    }).from(hsnCodes).where(ids ? inArray(hsnCodes.id, ids) : undefined).orderBy(asc(hsnCodes.hsnCode));
    if (!found.length) return [];
    const taxes = await ctx.tx.select({ hsnCodeId: hsnCodeTaxes.hsnCodeId, lineNo: hsnCodeTaxes.lineNo, itemTaxTemplateId: hsnCodeTaxes.itemTaxTemplateId, validFrom: hsnCodeTaxes.validFrom })
      .from(hsnCodeTaxes).where(inArray(hsnCodeTaxes.hsnCodeId, found.map((r) => r.id))).orderBy(asc(hsnCodeTaxes.lineNo));
    const tpl = taxes.length ? await ctx.tx.select().from(itemTaxTemplates).where(inArray(itemTaxTemplates.id, [...new Set(taxes.map((t) => t.itemTaxTemplateId))])) : [];
    return found.map((r) => ({ ...r, taxes: this.templates.shown(taxes.filter((t) => t.hsnCodeId === r.id), tpl) }));
  }

  async get(ctx: Ctx, id: string): Promise<HsnRow> {
    const [row] = await this.rows(ctx, [id]);
    if (!row) throw new DomainError('GST HSN code not found', 404);
    return row;
  }

  async list(ctx: Ctx, query: { disabled?: boolean[]; q?: unknown } = {}) {
    const q = textOf(query.q).toLowerCase();
    return (await this.rows(ctx))
      .filter((r) => !query.disabled?.length || query.disabled.includes(r.disabled))
      .filter((r) => !q || r.hsnCode.includes(q) || (r.description ?? '').toLowerCase().includes(q));
  }

  /** The enabled codes for the item forms' box: code, words and the GST of its latest taxes row */
  async options(ctx: Ctx) {
    return (await this.rows(ctx)).filter((r) => !r.disabled).map((r) => ({ hsnCode: r.hsnCode, description: r.description, gstRate: r.taxes.length ? r.taxes[r.taxes.length - 1].gstRate : null }));
  }

  private async writeTaxes(ctx: Ctx, id: string, rows: TaxRow[]) {
    await ctx.tx.delete(hsnCodeTaxes).where(eq(hsnCodeTaxes.hsnCodeId, id));
    if (rows.length) await ctx.tx.insert(hsnCodeTaxes).values(rows.map((r) => ({ tenantId: ctx.tenantId, hsnCodeId: id, itemTaxTemplateId: r.itemTaxTemplateId, validFrom: r.validFrom })));
  }

  async create(ctx: Ctx, input: HsnInput) {
    const hsnCode = textOf(input.hsnCode).replace(/\s+/g, '');
    if (!HSN.test(hsnCode)) throw new DomainError(`An HSN code is 4, 6 or 8 digits ("${hsnCode}")`, 422);
    const [other] = await ctx.tx.select({ disabled: hsnCodes.disabled }).from(hsnCodes).where(eq(hsnCodes.hsnCode, hsnCode)).limit(1);
    if (other) throw new DomainError(`HSN code ${hsnCode} already exists${other.disabled ? ' (disabled: enable it instead)' : ''}`, 409);
    const taxes = input.taxes === undefined ? [] : await this.templates.checkRows(ctx, input.taxes);
    const description = optionalText(input.description, 'Description', 500);
    const [row] = await ctx.tx.insert(hsnCodes).values({ tenantId: ctx.tenantId, hsnCode, description, createdBy: ctx.userId }).returning({ id: hsnCodes.id });
    await this.writeTaxes(ctx, row.id, taxes);
    await this.audit.record(ctx, { docType: DOC, docId: row.id, action: 'create', changes: [{ field: 'hsnCode', from: null, to: hsnCode }, { field: 'taxes', from: null, to: taxes }], reason: optionalText(input.reason, 'Reason') });
    return this.get(ctx, row.id);
  }

  /** Its words and taxes rows; its code stays */
  async update(ctx: Ctx, id: string, input: HsnInput) {
    const before = await this.get(ctx, id);
    if (input.hsnCode !== undefined && textOf(input.hsnCode) !== before.hsnCode) throw new DomainError(`An HSN code stays ${before.hsnCode}: items and documents keep it. For another code, add a new one`, 422);
    const kept = before.taxes.map((t) => ({ itemTaxTemplateId: t.itemTaxTemplateId, validFrom: t.validFrom }));
    const taxes = input.taxes === undefined ? kept : await this.templates.checkRows(ctx, input.taxes, kept);
    const description = input.description === undefined ? before.description : optionalText(input.description, 'Description', 500);
    const changes = diff({ description: before.description, taxes: kept }, { description, taxes });
    if (!changes.length) return before;
    await ctx.tx.update(hsnCodes).set({ description, updatedAt: new Date() }).where(eq(hsnCodes.id, id));
    if (changes.some((c) => c.field === 'taxes')) await this.writeTaxes(ctx, id, taxes);
    await this.audit.record(ctx, { docType: DOC, docId: id, action: 'update', changes, reason: optionalText(input.reason, 'Reason') });
    return this.get(ctx, id);
  }

  async setDisabled(ctx: Ctx, id: string, disabled: unknown, reason?: unknown) {
    if (typeof disabled !== 'boolean') throw new DomainError('Disabled is yes or no', 422);
    const before = await this.get(ctx, id);
    if (before.disabled === disabled) return before;
    await ctx.tx.update(hsnCodes).set({ disabled, updatedAt: new Date() }).where(eq(hsnCodes.id, id));
    await this.audit.record(ctx, { docType: DOC, docId: id, action: 'update', changes: [{ field: 'disabled', from: before.disabled, to: disabled }], reason: optionalText(reason, 'Reason') });
    return this.get(ctx, id);
  }

  /**
   * An item's HSN as given (the item forms): an enabled code of the master, or the one the item already has. A code the
   * master lacks is added (setting masters.add_typed_values, on by default) or refused
   */
  async resolve(ctx: Ctx, code: string | null, keep: string | null): Promise<string | null> {
    if (!code || code === keep) return code;
    const [row] = await ctx.tx.select({ disabled: hsnCodes.disabled }).from(hsnCodes).where(eq(hsnCodes.hsnCode, code)).limit(1);
    if (row) {
      if (row.disabled) throw new DomainError(`HSN code ${code} is disabled in Master › GST HSN Code: choose an enabled one`, 422);
      return code;
    }
    if (!(await this.settings.get<boolean>(ctx, ADD_TYPED_VALUES)).value) throw new DomainError(`HSN code ${code} is not in Master › GST HSN Code: add it there first`, 422);
    await this.create(ctx, { hsnCode: code, reason: 'Typed on an item' });
    return code;
  }
}
