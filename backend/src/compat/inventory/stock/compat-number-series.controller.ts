import { Body, Delete, Get, HttpCode, Param, Put, Query } from '@nestjs/common';
import { Principal } from '../../../core/authz/authz';
import { DomainError } from '../../../core/domain-error';
import { NumberingService } from '../../../core/numbering/numbering.service';
import { DbService } from '../../../db/db.service';
import { companies } from '../../../db/schema';
import { asc } from 'drizzle-orm';
import { Auth, RequirePermission } from '../../../modules/auth/auth.guard';
import { CompatController, oldOk } from '../../compat-http';
import { read, run } from '../shared';
import { masterListAsk, pageOfRows } from './master-list-ask';

type Body = { pattern?: unknown; reason?: unknown };
const textOf = (v: unknown) => (typeof v === 'string' ? v : undefined);

/**
 * The Number Series screen (owner 2026-11-17; SAP: number ranges; ERPNext: Naming Series): each document type's
 * pattern, the default or the factory's own for every company, when it resets, the last number and the next one. A
 * pattern tried shows the number it would give before it is saved. Settings' rights
 */
@CompatController('inventory/number-series')
export class CompatNumberSeriesController {
  constructor(private readonly db: DbService, private readonly numbering: NumberingService) {}

  /** The Job Sheet style list: ?search= (its name or pattern), a page of them; without the layout's words, all of them */
  @Get()
  @RequirePermission('settings_read')
  async list(@Auth() who: Principal, @Query() query: Record<string, unknown>) {
    const ask = masterListAsk(query, 'seriesStatus');
    const q = (ask.q ?? '').toLowerCase();
    return oldOk('Number series', await read(this.db, who, async (ctx) => {
      const rows = (await this.numbering.series(ctx)).filter((r) => !q || r.label.toLowerCase().includes(q) || r.pattern.toLowerCase().includes(q) || r.docType.toLowerCase().includes(q))
        .map((r) => ({ ...r, _id: r.docType }));
      return ask.layout || query.page !== undefined ? pageOfRows(rows, query) : rows;
    }));
  }

  /** The number a pattern would give next (?pattern=, none: the one in force), nothing saved */
  @Get(':docType/preview')
  @RequirePermission('settings_read')
  async preview(@Auth() who: Principal, @Param('docType') docType: string, @Query('pattern') pattern?: string) {
    return oldOk('Next number', await read(this.db, who, async (ctx) => {
      const [company] = await ctx.tx.select({ id: companies.id }).from(companies).orderBy(asc(companies.name)).limit(1);
      if (!company) throw new DomainError('No company is set up yet', 422);
      const companyId = company.id;
      return { next: await this.numbering.preview(ctx, { docType, companyId, pattern: textOf(pattern)?.trim() || undefined }) };
    }));
  }

  /** Its own pattern for every company: { pattern, reason } */
  @Put(':docType')
  @HttpCode(200)
  @RequirePermission('settings_manage')
  async set(@Auth() who: Principal, @Param('docType') docType: string, @Body() body: Body) {
    return oldOk('Number series saved: new documents take it, the numbers already given stay', await run(this.db, who, async (ctx) => {
      await this.numbering.setPattern(ctx, { docType, pattern: String(body?.pattern ?? ''), reason: textOf(body?.reason) ?? null });
      return (await this.numbering.series(ctx)).find((r) => r.docType === docType);
    }));
  }

  /** Back to the default pattern */
  @Delete(':docType')
  @RequirePermission('settings_manage')
  async clear(@Auth() who: Principal, @Param('docType') docType: string, @Query('reason') reason?: string) {
    return oldOk('Back to the default pattern', await run(this.db, who, async (ctx) => {
      await this.numbering.clearPattern(ctx, { docType, reason: reason ?? null });
      return (await this.numbering.series(ctx)).find((r) => r.docType === docType);
    }));
  }
}
