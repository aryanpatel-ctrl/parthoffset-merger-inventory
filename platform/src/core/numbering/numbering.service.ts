import { Injectable } from '@nestjs/common';
import { and, eq, isNull, or, sql } from 'drizzle-orm';
import { Ctx } from '../../db/db.service';
import { companies, numberRanges } from '../../db/schema';
import { DocumentTypeRegistry } from '../documents/document-types';
import { DomainError } from '../domain-error';
import { formatNumber, localDate, periodKey, validatePattern } from './pattern';

/**
 * Document numbers (SAP: number ranges; Dynamics 365: number sequences). The number is taken inside the document's
 * own transaction: the counter row stays locked until it commits, so two documents never get the same number, and a
 * document that is rolled back gives its number back (no gaps, as GST invoice series need).
 */
@Injectable()
export class NumberingService {
  constructor(private readonly types: DocumentTypeRegistry) {}

  /** The pattern in force: the company's own, else the tenant's, else the document type's default */
  async patternFor(ctx: Ctx, docType: string, companyId: string): Promise<string> {
    const [custom] = await ctx.tx.select({ pattern: numberRanges.pattern }).from(numberRanges)
      .where(and(eq(numberRanges.docType, docType), or(eq(numberRanges.companyId, companyId), isNull(numberRanges.companyId))))
      .orderBy(sql`${numberRanges.companyId} is null`)
      .limit(1);
    return custom?.pattern ?? this.types.get(docType).numberPattern;
  }

  async next(ctx: Ctx, { docType, companyId, at = new Date() }: { docType: string; companyId: string; at?: Date }): Promise<string> {
    const [company] = await ctx.tx.select({ timeZone: companies.timeZone, fyStartMonth: companies.fyStartMonth })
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
    return formatNumber(pattern, Number(res.rows[0].value), date, company.fyStartMonth);
  }

  /** A company's own pattern for a document type (companyId null: every company of the tenant) */
  async setPattern(ctx: Ctx, { docType, companyId = null, pattern }: { docType: string; companyId?: string | null; pattern: string }): Promise<void> {
    this.types.get(docType);
    validatePattern(pattern);
    await ctx.tx.execute(sql`
      insert into number_ranges (tenant_id, doc_type, company_id, pattern)
      values (${ctx.tenantId}, ${docType}, ${companyId}, ${pattern})
      on conflict (tenant_id, doc_type, (coalesce(company_id, '00000000-0000-0000-0000-000000000000'::uuid)))
      do update set pattern = excluded.pattern, updated_at = now()`);
  }
}
