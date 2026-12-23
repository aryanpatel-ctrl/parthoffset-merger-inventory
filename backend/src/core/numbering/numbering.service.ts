import { Injectable } from '@nestjs/common';
import { and, desc, eq, isNotNull, isNull, or, sql } from 'drizzle-orm';
import { Ctx } from '../../db/db.service';
import { companies, documents, numberRangeCounters, numberRanges } from '../../db/schema';
import { AuditService } from '../audit/audit.service';
import { DocumentTypeRegistry } from '../documents/document-types';
import { DomainError } from '../domain-error';
import { mainPlant } from '../org/main-plant';
import { formatNumber, localDate, periodKey, validatePattern } from './pattern';

/** Series no one sets: the stock ledger's material documents (internal), the test mode's own */
const HIDDEN_SERIES = ['MATDOC', 'TJC'];
/** A series' name where its document type's own would be read twice (a gang job's product Job Cards) */
const SERIES_LABELS: Record<string, string> = {};
/** When a pattern's counter starts again */
export const resetsOf = (pattern: string): 'never' | 'year' | 'financial_year' => (pattern.includes('{FY}') || pattern.includes('{YY-YY}') ? 'financial_year' : pattern.includes('{YYYY}') || pattern.includes('{YY}') ? 'year' : 'never');

/**
 * Document numbers (SAP: number ranges; Dynamics 365: number sequences). The number is taken inside the document's
 * own transaction: the counter row stays locked until it commits, so two documents never get the same number, and a
 * document that is rolled back gives its number back (no gaps, as GST invoice series need).
 */
@Injectable()
export class NumberingService {
  constructor(private readonly types: DocumentTypeRegistry, private readonly audit: AuditService) {}

  /** A document type's, or a number series of its own (the dispatch challan's DCH): its name and default pattern */
  private defOf(docType: string): { label: string; numberPattern: string } {
    return this.types.seriesOf(docType) ?? this.types.get(docType);
  }

  /** Is this number already used: a document's of the type, or (a series of its own) as its series says */
  private async taken(ctx: Ctx, docType: string, companyId: string, number: string): Promise<boolean> {
    const own = this.types.seriesOf(docType);
    if (own) return own.isTaken(ctx, companyId, number);
    const [row] = await ctx.tx.select({ id: documents.id }).from(documents).where(and(eq(documents.docType, docType), eq(documents.number, number))).limit(1);
    return !!row;
  }

  /** The pattern in force: the company's own, else the tenant's, else the document type's default */
  async patternFor(ctx: Ctx, docType: string, companyId: string): Promise<string> {
    const [custom] = await ctx.tx.select({ pattern: numberRanges.pattern }).from(numberRanges)
      .where(and(eq(numberRanges.docType, docType), or(eq(numberRanges.companyId, companyId), isNull(numberRanges.companyId))))
      .orderBy(sql`${numberRanges.companyId} is null`)
      .limit(1);
    return custom?.pattern ?? this.defOf(docType).numberPattern;
  }

  /**
   * The next number of a series that is not used yet (a number typed by hand is skipped, never given twice); taken
   * inside the caller's transaction, as next()
   */
  async nextFree(ctx: Ctx, { docType, companyId, at }: { docType: string; companyId: string; at?: Date }): Promise<string> {
    for (let i = 0; i < 1000; i += 1) {
      const number = await this.next(ctx, { docType, companyId, at });
      if (!(await this.taken(ctx, docType, companyId, number))) return number;
    }
    throw new DomainError(`No free ${this.defOf(docType).label} number in the series: set a new pattern`, 409);
  }

  async next(ctx: Ctx, { docType, companyId, at = new Date() }: { docType: string; companyId: string; at?: Date }): Promise<string> {
    const [company] = await ctx.tx.select({ timeZone: companies.timeZone, fyStartMonth: companies.fyStartMonth, code: companies.code })
      .from(companies).where(eq(companies.id, companyId)).limit(1);
    if (!company) throw new DomainError('Company not found', 404);
    const pattern = await this.patternFor(ctx, docType, companyId);
    const date = localDate(at, company.timeZone);
    const key = periodKey(pattern, date, company.fyStartMonth);
    const res = await ctx.tx.execute<{ value: string }>(sql`
      insert into number_range_counters (tenant_id, doc_type, company_id, period_key, next_value)
      values (${ctx.tenantId}, ${docType}, ${companyId}, ${key}, 2)
      on conflict (tenant_id, doc_type, company_id, period_key)
      do update set next_value = number_range_counters.next_value + 1
      returning next_value - 1 as value`);
    return formatNumber(pattern, Number(res.rows[0].value), date, company.fyStartMonth, company.code);
  }

  /**
   * A company's own pattern for a document type (companyId null: every company of the tenant). Numbers already given
   * stay; a number the new pattern would give that a document already has is skipped when it is taken (nextFree)
   */
  async setPattern(ctx: Ctx, { docType, companyId = null, pattern, reason }: { docType: string; companyId?: string | null; pattern: string; reason?: string | null }): Promise<void> {
    const def = this.defOf(docType);
    const clean = String(pattern ?? '').trim();
    if (!clean) throw new DomainError('Give the pattern (e.g. JC-{FY}-{####})', 422);
    if (clean.length > 40) throw new DomainError('A number pattern is at most 40 characters', 422);
    if (/\s/.test(clean)) throw new DomainError('A number pattern has no spaces', 422);
    validatePattern(clean);
    const before = await this.ownPattern(ctx, docType, companyId);
    if ((before?.pattern ?? def.numberPattern) === clean) return;
    const res = await ctx.tx.execute<{ id: string }>(sql`
      insert into number_ranges (tenant_id, doc_type, company_id, pattern)
      values (${ctx.tenantId}, ${docType}, ${companyId}, ${clean})
      on conflict (tenant_id, doc_type, (coalesce(company_id, '00000000-0000-0000-0000-000000000000'::uuid)))
      do update set pattern = excluded.pattern, updated_at = now()
      returning id`);
    await this.audit.record(ctx, { docType: 'NUMBER_SERIES', docId: res.rows[0].id, action: before ? 'update' : 'create', changes: [{ field: `${def.label} numbers`, from: before?.pattern ?? def.numberPattern, to: clean }], reason: reason?.trim() || null });
  }

  /** Back to the document type's default pattern (its own one removed) */
  async clearPattern(ctx: Ctx, { docType, companyId = null, reason }: { docType: string; companyId?: string | null; reason?: string | null }): Promise<void> {
    const def = this.defOf(docType);
    const before = await this.ownPattern(ctx, docType, companyId);
    if (!before) return;
    await ctx.tx.delete(numberRanges).where(eq(numberRanges.id, before.id));
    await this.audit.record(ctx, { docType: 'NUMBER_SERIES', docId: before.id, action: 'update', changes: [{ field: `${def.label} numbers`, from: before.pattern, to: def.numberPattern }], reason: reason?.trim() || 'Back to the default' });
  }

  private async ownPattern(ctx: Ctx, docType: string, companyId: string | null) {
    const [row] = await ctx.tx.select({ id: numberRanges.id, pattern: numberRanges.pattern }).from(numberRanges)
      .where(and(eq(numberRanges.docType, docType), companyId ? eq(numberRanges.companyId, companyId) : isNull(numberRanges.companyId))).limit(1);
    return row ?? null;
  }

  /**
   * The number the next document of the type would take now under a pattern (the one in force, or one being tried),
   * without taking it: its counter's next value, past any number a document already has
   */
  async preview(ctx: Ctx, { docType, companyId, pattern, at = new Date() }: { docType: string; companyId: string; pattern?: string; at?: Date }): Promise<string> {
    const [company] = await ctx.tx.select({ timeZone: companies.timeZone, fyStartMonth: companies.fyStartMonth, code: companies.code }).from(companies).where(eq(companies.id, companyId)).limit(1);
    if (!company) throw new DomainError('Company not found', 404);
    const p = pattern ?? await this.patternFor(ctx, docType, companyId);
    validatePattern(p);
    const date = localDate(at, company.timeZone);
    const key = periodKey(p, date, company.fyStartMonth);
    const [counter] = await ctx.tx.select({ next: numberRangeCounters.nextValue }).from(numberRangeCounters)
      .where(and(eq(numberRangeCounters.docType, docType), eq(numberRangeCounters.companyId, companyId), eq(numberRangeCounters.periodKey, key))).limit(1);
    let value = counter?.next ?? 1;
    for (let i = 0; i < 1000; i += 1, value += 1) {
      const number = formatNumber(p, value, date, company.fyStartMonth, company.code);
      if (!(await this.taken(ctx, docType, companyId, number))) return number;
    }
    throw new DomainError(`No free number under "${p}"`, 409);
  }

  /**
   * Every document type's series (the Number Series screen, owner 2026-11-17): its default, its own pattern for every
   * company when set, when it resets, the last number given and the next one (for the company given, else the main
   * plant's: the one documents made without a plant take)
   */
  async series(ctx: Ctx, companyId?: string | null) {
    const main = companyId ? null : await mainPlant(ctx);
    const company = companyId ? { id: companyId } : main ? { id: main.companyId } : undefined;
    const own = await ctx.tx.select({ docType: numberRanges.docType, pattern: numberRanges.pattern, updatedAt: numberRanges.updatedAt }).from(numberRanges).where(isNull(numberRanges.companyId));
    const out = [];
    for (const d of this.types.list().filter((t) => t.numberPattern && !HIDDEN_SERIES.includes(t.type)).sort((a, b) => (SERIES_LABELS[a.type] ?? a.label).localeCompare(SERIES_LABELS[b.type] ?? b.label))) {
      const mine = own.find((o) => o.docType === d.type);
      const pattern = mine?.pattern ?? d.numberPattern;
      const [last] = await ctx.tx.select({ number: documents.number }).from(documents)
        .where(and(eq(documents.docType, d.type), isNotNull(documents.number))).orderBy(desc(documents.createdAt)).limit(1);
      out.push({
        docType: d.type, label: SERIES_LABELS[d.type] ?? d.label, pattern, defaultPattern: d.numberPattern, own: !!mine, updatedAt: mine?.updatedAt ?? null,
        resets: resetsOf(pattern), last: last?.number ?? null, next: company ? await this.preview(ctx, { docType: d.type, companyId: company.id, pattern }) : null,
        numberedWhen: d.numberOn ? `when it is ${d.numberOn === 'send' ? 'sent' : d.numberOn}` : 'when it is made',
      });
    }
    // The series of their own (a dispatch's delivery challan): the last number is the counter's, the next its preview
    for (const d of this.types.listSeries()) {
      const mine = own.find((o) => o.docType === d.type);
      const pattern = mine?.pattern ?? d.numberPattern;
      out.push({
        docType: d.type, label: d.label, pattern, defaultPattern: d.numberPattern, own: !!mine, updatedAt: mine?.updatedAt ?? null,
        resets: resetsOf(pattern), last: null, next: company ? await this.preview(ctx, { docType: d.type, companyId: company.id, pattern }) : null,
        numberedWhen: 'when it is dispatched (none typed)',
      });
    }
    return out.sort((a, b) => a.label.localeCompare(b.label));
  }
}
