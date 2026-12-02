import { Injectable } from '@nestjs/common';
import { asc, eq, inArray, sql } from 'drizzle-orm';
import { qualified } from '../../db/sql-helpers';
import { AuditService } from '../../core/audit/audit.service';
import { diff } from '../../core/audit/diff';
import { DomainError } from '../../core/domain-error';
import { SettingsService } from '../../core/settings/settings.service';
import { Ctx } from '../../db/db.service';
import { paymentTerms, paymentTermsTemplateDetails, paymentTermsTemplates } from '../../db/schema';
import { masterName, optionalText, statusOf, textOf } from '../../common/fields';
import {
  DEFAULT_PAYMENT_TERMS, DEFAULT_PAYMENT_TERMS_VALUE, DUE_DATE_BASED_ON, DueDateBasedOn, PAYMENT_TERM_CODE, paymentTermCodeOf, scheduleRowWords, scheduleWords,
  STARTING_PAYMENT_TERMS, templateWords,
} from '../purchasing/domain/payment-terms';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export interface PaymentTermInput {
  paymentTermName?: unknown; invoicePortion?: unknown; dueDateBasedOn?: unknown; creditDays?: unknown; creditMonths?: unknown; description?: unknown; reason?: unknown;
}
export interface TemplateRowInput { paymentTermId?: unknown; description?: unknown; invoicePortion?: unknown; dueDateBasedOn?: unknown; creditDays?: unknown; creditMonths?: unknown }
export interface TemplateInput { code?: unknown; templateName?: unknown; allocatePaymentBasedOnPaymentTerms?: unknown; description?: unknown; terms?: unknown; reason?: unknown }

export type PaymentTermRow = {
  id: string; paymentTermName: string; invoicePortion: number; dueDateBasedOn: string; creditDays: number; creditMonths: number; description: string | null; status: number;
  dueWords: string; templates: number; createdAt: Date; updatedAt: Date;
};
export type TemplateDetail = { id: string; lineNo: number; paymentTermId: string; paymentTerm: string; description: string | null; invoicePortion: number; dueDateBasedOn: string; creditDays: number; creditMonths: number };
export type TemplateRow = {
  id: string; code: string; templateName: string; allocatePaymentBasedOnPaymentTerms: boolean; description: string | null; status: number;
  terms: TemplateDetail[]; scheduleWords: string; words: string; suppliers: number; clients: number; createdAt: Date; updatedAt: Date;
};

const TERM = 'PAYMENT_TERM';
const TEMPLATE = 'PAYMENT_TERMS_TEMPLATE';

const wholeOf = (value: unknown, what: string, max: number): number => {
  if (value === undefined || value === null || value === '') return 0;
  const n = Number(value);
  if (!Number.isInteger(n) || n < 0 || n > max) throw new DomainError(`${what} is a whole number from 0 to ${max}`, 422);
  return n;
};
const portionOf = (value: unknown, what = 'Invoice Portion'): number => {
  const n = Number(value);
  if (value === undefined || value === null || value === '' || !Number.isFinite(n) || n <= 0 || n > 100 || Math.round(n * 100) !== n * 100) {
    throw new DomainError(`${what} is a % above 0 and up to 100 (up to 2 decimals)`, 422);
  }
  return n;
};
const basedOnOf = (value: unknown): DueDateBasedOn => {
  if (value === undefined || value === null || value === '') return DUE_DATE_BASED_ON[0];
  if ((DUE_DATE_BASED_ON as readonly unknown[]).includes(value)) return value as DueDateBasedOn;
  throw new DomainError(`Due Date Based On is one of: ${DUE_DATE_BASED_ON.join(', ')}`, 422);
};

/**
 * Payment terms as ERPNext keeps them (report 2026-12-01 item 12; owner 2026-12-01; 0216):
 *   Payment Term: one way of paying a part of a bill: its name (once, however cased), its default invoice portion, what
 *   its due date is based on, its credit days and months, a description. Rights paymentTerm_read / _create / _update
 *   Payment Terms Template: a name (once), its schedule (Payment Terms: a term, its description, due date based on,
 *   credit days and months, invoice portion; the portions add up to 100%, the database checks it too), allocate payment
 *   based on payment terms. Its code (net_30 …) is what RFQs, quotes, POs, suppliers and the setting keep: it never
 *   changes. Rights paymentTermsTemplate_read / _create / _update
 * Both are disabled, never deleted (what has them keeps them; nothing new takes them). The template new RFQs and POs
 * start with (setting purchasing.default_payment_terms) can't be disabled
 */
@Injectable()
export class PaymentTermsService {
  constructor(private readonly audit: AuditService, private readonly settings: SettingsService) {}

  // ------------------------------------------------------------------ Payment Term

  private async termRows(ctx: Ctx, ids?: string[]): Promise<PaymentTermRow[]> {
    const found = await ctx.tx.select({
      id: paymentTerms.id, paymentTermName: paymentTerms.paymentTermName, invoicePortion: paymentTerms.invoicePortion, dueDateBasedOn: paymentTerms.dueDateBasedOn,
      creditDays: paymentTerms.creditDays, creditMonths: paymentTerms.creditMonths, description: paymentTerms.description, status: paymentTerms.status,
      createdAt: paymentTerms.createdAt, updatedAt: paymentTerms.updatedAt,
      templates: sql<number>`(select count(distinct d.template_id)::int from payment_terms_template_details d where d.payment_term_id = ${qualified(paymentTerms.id)})`,
    }).from(paymentTerms).where(ids ? inArray(paymentTerms.id, ids) : undefined).orderBy(asc(paymentTerms.paymentTermName));
    const place = (name: string) => { const i = STARTING_PAYMENT_TERMS.findIndex((t) => t.name === name); return i < 0 ? STARTING_PAYMENT_TERMS.length : i; };
    return found.sort((a, b) => place(a.paymentTermName) - place(b.paymentTermName)).map((r) => {
      const invoicePortion = Number(r.invoicePortion);
      return { ...r, invoicePortion, dueWords: scheduleRowWords({ ...r, invoicePortion }) };
    });
  }

  async getTerm(ctx: Ctx, id: string): Promise<PaymentTermRow> {
    const [row] = await this.termRows(ctx, [id]);
    if (!row) throw new DomainError('Payment Term not found', 404);
    return row;
  }

  async listTerms(ctx: Ctx, query: { statuses?: number[]; q?: unknown } = {}) {
    const q = textOf(query.q).toLowerCase();
    return (await this.termRows(ctx))
      .filter((r) => !query.statuses?.length || query.statuses.includes(r.status))
      .filter((r) => !q || r.paymentTermName.toLowerCase().includes(q) || (r.description ?? '').toLowerCase().includes(q));
  }

  /** The active ones for a template's rows */
  async termOptions(ctx: Ctx) {
    return (await this.termRows(ctx)).filter((r) => r.status === 1).map(({ id, paymentTermName, invoicePortion, dueDateBasedOn, creditDays, creditMonths, description, dueWords }) => ({
      id, paymentTermName, invoicePortion, dueDateBasedOn, creditDays, creditMonths, description, dueWords,
    }));
  }

  private async assertTermNameFree(ctx: Ctx, name: string, exceptId?: string) {
    const [other] = await ctx.tx.select({ id: paymentTerms.id, name: paymentTerms.paymentTermName, status: paymentTerms.status }).from(paymentTerms)
      .where(sql`lower(${paymentTerms.paymentTermName}) = lower(${name})`).limit(1);
    if (other && other.id !== exceptId) throw new DomainError(`Payment Term ${other.name} already exists${other.status === 1 ? '' : ' (disabled: enable it instead)'}`, 409);
  }

  private termValues(input: PaymentTermInput, before?: PaymentTermRow) {
    const pick = <K extends keyof PaymentTermInput>(k: K, was: unknown) => (input[k] === undefined ? was : input[k]);
    return {
      paymentTermName: masterName(pick('paymentTermName', before?.paymentTermName), 'A Payment Term', 100),
      invoicePortion: portionOf(pick('invoicePortion', before?.invoicePortion ?? 100)),
      dueDateBasedOn: basedOnOf(pick('dueDateBasedOn', before?.dueDateBasedOn)),
      creditDays: wholeOf(pick('creditDays', before?.creditDays), 'Credit Days', 999),
      creditMonths: wholeOf(pick('creditMonths', before?.creditMonths), 'Credit Months', 36),
      description: input.description === undefined ? before?.description ?? null : optionalText(input.description, 'Description', 500),
    };
  }

  async createTerm(ctx: Ctx, input: PaymentTermInput) {
    const v = this.termValues(input);
    await this.assertTermNameFree(ctx, v.paymentTermName);
    const [row] = await ctx.tx.insert(paymentTerms).values({ tenantId: ctx.tenantId, ...v, invoicePortion: String(v.invoicePortion), createdBy: ctx.userId }).returning({ id: paymentTerms.id });
    await this.audit.record(ctx, { docType: TERM, docId: row.id, action: 'create', reason: optionalText(input.reason, 'Reason'), changes: [{ field: 'paymentTermName', from: null, to: v.paymentTermName }] });
    return this.getTerm(ctx, row.id);
  }

  /** Its name, portion, due date and words (the templates that have it keep their own rows, as ERPNext copies them) */
  async updateTerm(ctx: Ctx, id: string, input: PaymentTermInput) {
    const before = await this.getTerm(ctx, id);
    const v = this.termValues(input, before);
    if (v.paymentTermName.toLowerCase() !== before.paymentTermName.toLowerCase()) await this.assertTermNameFree(ctx, v.paymentTermName, id);
    const changes = diff(before, { ...before, ...v }, ['paymentTermName', 'invoicePortion', 'dueDateBasedOn', 'creditDays', 'creditMonths', 'description']);
    if (!changes.length) return before;
    await ctx.tx.update(paymentTerms).set({ ...v, invoicePortion: String(v.invoicePortion), updatedAt: new Date() }).where(eq(paymentTerms.id, id));
    await this.audit.record(ctx, { docType: TERM, docId: id, action: 'update', changes, reason: optionalText(input.reason, 'Reason') });
    return this.getTerm(ctx, id);
  }

  async setTermStatus(ctx: Ctx, id: string, status: unknown, reason?: unknown) {
    const to = statusOf(status);
    const before = await this.getTerm(ctx, id);
    if (before.status === to) return before;
    await ctx.tx.update(paymentTerms).set({ status: to, updatedAt: new Date() }).where(eq(paymentTerms.id, id));
    await this.audit.record(ctx, { docType: TERM, docId: id, action: 'update', changes: [{ field: 'status', from: before.status, to }], reason: optionalText(reason, 'Reason') });
    return this.getTerm(ctx, id);
  }

  // ------------------------------------------------------------------ Payment Terms Template

  private async templateRows(ctx: Ctx, ids?: string[]): Promise<TemplateRow[]> {
    const found = await ctx.tx.select({
      id: paymentTermsTemplates.id, code: paymentTermsTemplates.code, templateName: paymentTermsTemplates.templateName,
      allocatePaymentBasedOnPaymentTerms: paymentTermsTemplates.allocatePaymentBasedOnPaymentTerms, description: paymentTermsTemplates.description,
      status: paymentTermsTemplates.status, createdAt: paymentTermsTemplates.createdAt, updatedAt: paymentTermsTemplates.updatedAt,
      suppliers: sql<number>`(select count(*)::int from suppliers s where s.payment_terms_template_id = ${qualified(paymentTermsTemplates.id)})`,
      clients: sql<number>`(select count(*)::int from clients c where c.payment_terms_template_id = ${qualified(paymentTermsTemplates.id)})`,
    }).from(paymentTermsTemplates).where(ids ? inArray(paymentTermsTemplates.id, ids) : undefined).orderBy(asc(paymentTermsTemplates.templateName));
    const details = found.length ? await ctx.tx.select({
      id: paymentTermsTemplateDetails.id, templateId: paymentTermsTemplateDetails.templateId, lineNo: paymentTermsTemplateDetails.lineNo, paymentTermId: paymentTermsTemplateDetails.paymentTermId,
      paymentTerm: paymentTerms.paymentTermName, description: paymentTermsTemplateDetails.description, invoicePortion: paymentTermsTemplateDetails.invoicePortion,
      dueDateBasedOn: paymentTermsTemplateDetails.dueDateBasedOn, creditDays: paymentTermsTemplateDetails.creditDays, creditMonths: paymentTermsTemplateDetails.creditMonths,
    }).from(paymentTermsTemplateDetails).innerJoin(paymentTerms, eq(paymentTerms.id, paymentTermsTemplateDetails.paymentTermId))
      .where(inArray(paymentTermsTemplateDetails.templateId, found.map((f) => f.id))).orderBy(asc(paymentTermsTemplateDetails.lineNo)) : [];
    const place = (code: string) => { const i = STARTING_PAYMENT_TERMS.findIndex((t) => t.code === code); return i < 0 ? STARTING_PAYMENT_TERMS.length : i; };
    return found.sort((a, b) => place(a.code) - place(b.code)).map((r) => {
      const terms = details.filter((d) => d.templateId === r.id).map(({ templateId: _t, ...d }) => ({ ...d, invoicePortion: Number(d.invoicePortion) }));
      return { ...r, terms, scheduleWords: scheduleWords(terms), words: templateWords(r.templateName, terms) };
    });
  }

  async getTemplate(ctx: Ctx, id: string): Promise<TemplateRow> {
    const [row] = await this.templateRows(ctx, [id]);
    if (!row) throw new DomainError('Payment Terms Template not found', 404);
    return row;
  }

  async listTemplates(ctx: Ctx, query: { statuses?: number[]; q?: unknown } = {}) {
    const q = textOf(query.q).toLowerCase();
    return (await this.templateRows(ctx))
      .filter((r) => !query.statuses?.length || query.statuses.includes(r.status))
      .filter((r) => !q || r.code.includes(q) || r.templateName.toLowerCase().includes(q));
  }

  /** The active ones for the Supplier, Client, RFQ and PO forms' box: id, code (what they keep), name, schedule */
  async templateOptions(ctx: Ctx) {
    return (await this.templateRows(ctx)).filter((r) => r.status === 1).map((r) => ({ id: r.id, code: r.code, templateName: r.templateName, scheduleWords: r.scheduleWords, words: r.words }));
  }

  /** An active template's id for a client (an id, a code or a name); the one it already has stays, even disabled */
  async chosenTemplateId(ctx: Ctx, value: unknown, kept: string | null): Promise<string | null> {
    if (value === undefined) return kept;
    if (value === null || value === '') return null;
    const v = textOf(value);
    if (v === kept) return kept;
    const [row] = await ctx.tx.select({ id: paymentTermsTemplates.id, name: paymentTermsTemplates.templateName, status: paymentTermsTemplates.status }).from(paymentTermsTemplates)
      .where(UUID.test(v) ? eq(paymentTermsTemplates.id, v) : sql`${paymentTermsTemplates.code} = ${v.toLowerCase()} or lower(${paymentTermsTemplates.templateName}) = lower(${v})`).limit(1);
    if (!row) throw new DomainError('Choose a Payment Terms Template from the list', 422);
    if (row.id === kept) return kept;
    if (row.status !== 1) throw new DomainError(`Payment Terms Template "${row.name}" is disabled: choose an active one`, 422);
    return row.id;
  }

  /**
   * A template's Payment Terms rows, checked (ERPNext's validation): at least one, each an active Payment Term (one it
   * already had may stay disabled), its fields from the term unless given, the portions adding up to 100%
   */
  private async rowsOf(ctx: Ctx, value: unknown, had: TemplateDetail[] = []) {
    if (!Array.isArray(value) || !value.length) throw new DomainError('A Payment Terms Template needs at least one row in its Payment Terms', 422);
    const ids = value.map((r: TemplateRowInput, i) => {
      const id = textOf(r?.paymentTermId);
      if (!UUID.test(id)) throw new DomainError(`Row ${i + 1}: choose its Payment Term`, 422);
      return id;
    });
    const terms = await this.termRows(ctx, [...new Set(ids)]);
    const rows = (value as TemplateRowInput[]).map((r, i) => {
      const term = terms.find((t) => t.id === ids[i]);
      if (!term) throw new DomainError(`Row ${i + 1}: Payment Term not found`, 422);
      if (term.status !== 1 && !had.some((h) => h.paymentTermId === term.id)) throw new DomainError(`Row ${i + 1}: Payment Term ${term.paymentTermName} is disabled`, 422);
      const given = <K extends keyof TemplateRowInput>(k: K) => r[k] !== undefined && r[k] !== null && r[k] !== '';
      return {
        paymentTermId: term.id,
        description: given('description') ? optionalText(r.description, 'Description', 500) : term.description,
        invoicePortion: portionOf(given('invoicePortion') ? r.invoicePortion : term.invoicePortion, `Row ${i + 1}: Invoice Portion`),
        dueDateBasedOn: basedOnOf(given('dueDateBasedOn') ? r.dueDateBasedOn : term.dueDateBasedOn),
        creditDays: wholeOf(given('creditDays') ? r.creditDays : term.creditDays, `Row ${i + 1}: Credit Days`, 999),
        creditMonths: wholeOf(given('creditMonths') ? r.creditMonths : term.creditMonths, `Row ${i + 1}: Credit Months`, 36),
      };
    });
    const total = Math.round(rows.reduce((s, r) => s + r.invoicePortion * 100, 0)) / 100;
    if (total !== 100) throw new DomainError(`The Invoice Portions add up to ${total}%, not 100%`, 422);
    return rows;
  }

  private async assertTemplateFree(ctx: Ctx, code: string | null, name: string, exceptId?: string) {
    const others = await ctx.tx.select({ id: paymentTermsTemplates.id, code: paymentTermsTemplates.code, name: paymentTermsTemplates.templateName, status: paymentTermsTemplates.status })
      .from(paymentTermsTemplates).where(code ? sql`${paymentTermsTemplates.code} = ${code} or lower(${paymentTermsTemplates.templateName}) = lower(${name})` : sql`lower(${paymentTermsTemplates.templateName}) = lower(${name})`);
    const other = others.find((o) => o.id !== exceptId);
    if (other) throw new DomainError(`Payment Terms Template ${other.name} (${other.code}) already exists${other.status === 1 ? '' : ' (disabled: enable it instead)'}`, 409);
  }

  private async writeRows(ctx: Ctx, templateId: string, rows: Awaited<ReturnType<PaymentTermsService['rowsOf']>>) {
    await ctx.tx.delete(paymentTermsTemplateDetails).where(eq(paymentTermsTemplateDetails.templateId, templateId));
    for (const [i, r] of rows.entries()) {
      await ctx.tx.insert(paymentTermsTemplateDetails).values({ tenantId: ctx.tenantId, templateId, lineNo: i + 1, ...r, invoicePortion: String(r.invoicePortion) });
    }
  }

  private flag(value: unknown, before: boolean): boolean {
    if (value === undefined) return before;
    if (typeof value !== 'boolean') throw new DomainError('Allocate Payment Based On Payment Terms is yes or no', 422);
    return value;
  }

  async createTemplate(ctx: Ctx, input: TemplateInput) {
    const templateName = masterName(input.templateName, 'A Payment Terms Template', 100);
    const code = textOf(input.code) ? textOf(input.code).toLowerCase() : paymentTermCodeOf(templateName);
    if (!PAYMENT_TERM_CODE.test(code)) throw new DomainError(`A Payment Terms Template's code is lower-case letters, digits, _ or -, up to 20 ("${code}")`, 422);
    await this.assertTemplateFree(ctx, code, templateName);
    const rows = await this.rowsOf(ctx, input.terms);
    const [row] = await ctx.tx.insert(paymentTermsTemplates).values({
      tenantId: ctx.tenantId, code, templateName, allocatePaymentBasedOnPaymentTerms: this.flag(input.allocatePaymentBasedOnPaymentTerms, false),
      description: optionalText(input.description, 'Description', 500), createdBy: ctx.userId,
    }).returning({ id: paymentTermsTemplates.id });
    await this.writeRows(ctx, row.id, rows);
    const made = await this.getTemplate(ctx, row.id);
    await this.audit.record(ctx, {
      docType: TEMPLATE, docId: row.id, action: 'create', reason: optionalText(input.reason, 'Reason'),
      changes: [{ field: 'templateName', from: null, to: templateName }, { field: 'code', from: null, to: code }, { field: 'terms', from: null, to: made.scheduleWords }],
    });
    return made;
  }

  /** Its name, words, allocation and schedule (the rows sent replace its rows); its code stays */
  async updateTemplate(ctx: Ctx, id: string, input: TemplateInput) {
    const before = await this.getTemplate(ctx, id);
    if (input.code !== undefined && textOf(input.code).toLowerCase() !== before.code) throw new DomainError(`The code stays ${before.code}: documents and suppliers keep it. For another, add a new template`, 422);
    const templateName = input.templateName === undefined ? before.templateName : masterName(input.templateName, 'A Payment Terms Template', 100);
    if (templateName.toLowerCase() !== before.templateName.toLowerCase()) await this.assertTemplateFree(ctx, null, templateName, id);
    const after = {
      templateName, allocatePaymentBasedOnPaymentTerms: this.flag(input.allocatePaymentBasedOnPaymentTerms, before.allocatePaymentBasedOnPaymentTerms),
      description: input.description === undefined ? before.description : optionalText(input.description, 'Description', 500),
    };
    const rows = input.terms === undefined ? null : await this.rowsOf(ctx, input.terms, before.terms);
    const newWords = rows ? scheduleWords(rows) : before.scheduleWords;
    const sameRows = !rows || JSON.stringify(rows) === JSON.stringify(before.terms.map(({ paymentTermId, description, invoicePortion, dueDateBasedOn, creditDays, creditMonths }) => ({ paymentTermId, description, invoicePortion, dueDateBasedOn, creditDays, creditMonths })));
    const changes = [
      ...diff(before, { ...before, ...after }, ['templateName', 'allocatePaymentBasedOnPaymentTerms', 'description']),
      ...(sameRows ? [] : [{ field: 'terms', from: before.scheduleWords, to: newWords }]),
    ];
    if (!changes.length) return before;
    await ctx.tx.update(paymentTermsTemplates).set({ ...after, updatedAt: new Date() }).where(eq(paymentTermsTemplates.id, id));
    if (rows && !sameRows) await this.writeRows(ctx, id, rows);
    await this.audit.record(ctx, { docType: TEMPLATE, docId: id, action: 'update', changes, reason: optionalText(input.reason, 'Reason') });
    return this.getTemplate(ctx, id);
  }

  async setTemplateStatus(ctx: Ctx, id: string, status: unknown, reason?: unknown) {
    const to = statusOf(status);
    const before = await this.getTemplate(ctx, id);
    if (before.status === to) return before;
    if (to === 0) {
      const fallback = (await this.settings.get<string>(ctx, DEFAULT_PAYMENT_TERMS)).value || DEFAULT_PAYMENT_TERMS_VALUE;
      if (fallback === before.code) throw new DomainError(`${before.templateName} is the Payment Terms Template new RFQs and POs start with (System Settings › Purchasing): choose another there first`, 422);
    }
    await ctx.tx.update(paymentTermsTemplates).set({ status: to, updatedAt: new Date() }).where(eq(paymentTermsTemplates.id, id));
    await this.audit.record(ctx, { docType: TEMPLATE, docId: id, action: 'update', changes: [{ field: 'status', from: before.status, to }], reason: optionalText(reason, 'Reason') });
    return this.getTemplate(ctx, id);
  }
}
