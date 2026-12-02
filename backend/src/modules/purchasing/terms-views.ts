import { asc } from 'drizzle-orm';
import { DomainError } from '../../core/domain-error';
import { Ctx } from '../../db/db.service';
import { paymentTermsTemplateDetails, paymentTermsTemplates } from '../../db/schema';
import { ReasonKind } from '../masters/domain/floor';
import { activeReasonsOf, reasonsOf } from '../masters/reason-views';
import { PaymentTerm, ScheduleRow, scheduleWords, STARTING_PAYMENT_TERMS, templateWords } from './domain/payment-terms';

/**
 * Modes of transport as the factory keeps them (Master › Reasons, kind transport_mode): the lower-case code is what a
 * PO keeps. A company with none of its own has the current app's list (road, rail …). `all`: the inactive ones too
 */
const listOf = async (ctx: Ctx, kind: ReasonKind, all = false) =>
  (await (all ? reasonsOf : activeReasonsOf)(ctx, kind)).map((r) => ({ value: r.code, label: r.label }));

/**
 * The Payment Terms Templates (ERPNext, 0216) as the forms and documents read them: the code is what an RFQ, a quote, a
 * PO, a supplier and the setting keep; its name, and its schedule in words. In the starting list's order, then the
 * company's own by name. `all`: the inactive ones too (a document keeps its own)
 */
export const paymentTermsList = async (ctx: Ctx, opts: { all?: boolean } = {}): Promise<(Required<PaymentTerm> & { id: string; rows: ScheduleRow[] })[]> => {
  const rows = await ctx.tx.select({ id: paymentTermsTemplates.id, code: paymentTermsTemplates.code, name: paymentTermsTemplates.templateName, status: paymentTermsTemplates.status })
    .from(paymentTermsTemplates).orderBy(asc(paymentTermsTemplates.templateName));
  const details = rows.length ? await ctx.tx.select({
    templateId: paymentTermsTemplateDetails.templateId, invoicePortion: paymentTermsTemplateDetails.invoicePortion, dueDateBasedOn: paymentTermsTemplateDetails.dueDateBasedOn,
    creditDays: paymentTermsTemplateDetails.creditDays, creditMonths: paymentTermsTemplateDetails.creditMonths,
  }).from(paymentTermsTemplateDetails).orderBy(asc(paymentTermsTemplateDetails.lineNo)) : [];
  const place = (code: string) => { const i = STARTING_PAYMENT_TERMS.findIndex((t) => t.code === code); return i < 0 ? STARTING_PAYMENT_TERMS.length : i; };
  return rows.filter((r) => opts.all || r.status === 1).sort((a, b) => place(a.code) - place(b.code)).map((r) => {
    const schedule = details.filter((d) => d.templateId === r.id).map((d) => ({ ...d, invoicePortion: Number(d.invoicePortion) }));
    return { id: r.id, value: r.code, label: r.name, scheduleWords: scheduleWords(schedule), active: r.status === 1, rows: schedule };
  });
};
export const transportModesList = (ctx: Ctx, opts: { all?: boolean } = {}) => listOf(ctx, 'transport_mode', opts.all);

/**
 * The words of kept codes, the list read once (a page or a message naming several): the template's name with its
 * schedule, "Net 30 days (100% 30 days after invoice date)"; a code no template has as it is
 */
export const paymentTermsWords = async (ctx: Ctx): Promise<(value: string | null | undefined) => string | null> => {
  const list = await paymentTermsList(ctx, { all: true });
  return (value) => {
    if (!value) return null;
    const t = list.find((x) => x.value === value);
    return t ? templateWords(t.label, t.rows) : value;
  };
};

/** The words of a kept code (a PO's terms on its page, its PDF) */
export const paymentTermsLabelOf = async (ctx: Ctx, value: string | null | undefined): Promise<string | null> =>
  value ? (await paymentTermsWords(ctx))(value) : null;

/** The words of a kept mode of transport (a PO's PDF, its supplier page); a code the master no longer has as it is */
export const transportModeLabelOf = async (ctx: Ctx, value: string | null | undefined): Promise<string | null> => {
  if (!value) return null;
  return (await transportModesList(ctx, { all: true })).find((t) => t.value === value)?.label ?? value;
};

const chosen = async (list: { value: string; label: string }[], refusal: (codes: string) => string, value: string, kept?: string | null): Promise<string> => {
  const v = value.trim().toLowerCase();
  if (kept && v === kept.toLowerCase()) return kept;
  const hit = list.find((t) => t.value === v);
  if (!hit) throw new DomainError(refusal(list.map((t) => t.value).join(', ')), 422);
  return hit.value;
};

/**
 * A Payment Terms Template chosen: an active one's code; the one the document already has stays. A disabled one is
 * refused by its name
 */
export const paymentTermsChecked = async (ctx: Ctx, value: string, kept?: string | null): Promise<string> => {
  const v = value.trim().toLowerCase();
  if (!(kept && v === kept.toLowerCase())) {
    const off = (await paymentTermsList(ctx, { all: true })).find((t) => t.value === v && !t.active);
    if (off) throw new DomainError(`Payment Terms Template "${off.label}" is disabled: choose an active one`, 422);
  }
  return chosen(await paymentTermsList(ctx), (codes) => `Choose a Payment Terms Template from the list (${codes})`, value, kept);
};
/** A mode of transport chosen: an active one's code; the one the document already has stays */
export const transportModeChecked = async (ctx: Ctx, value: string, kept?: string | null) =>
  chosen(await listOf(ctx, 'transport_mode'), (codes) => `Mode of transport is one of: ${codes}`, value, kept);
