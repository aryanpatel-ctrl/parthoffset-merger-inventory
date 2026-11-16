import { Injectable } from '@nestjs/common';
import { MIN_REASON } from '../../core/documents/lifecycle';
import { eq } from 'drizzle-orm';
import { AuditService } from '../../core/audit/audit.service';
import { assertCan, Principal } from '../../core/authz/authz';
import { DomainError } from '../../core/domain-error';
import { SettingsService } from '../../core/settings/settings.service';
import { Ctx } from '../../db/db.service';
import { companies, stockPeriodCloses, users } from '../../db/schema';
import { localToday } from '../../common/local-dates';
import { monthBefore, openPeriodFrom } from './domain/posting-date';
import { OPEN_MONTHS_BACK, StockLedgerService } from './stock-ledger.service';

export const PERIOD_CLOSE = 'stockPeriod_close';
export const PERIOD_REOPEN = 'stockPeriod_reopen';
const MONTH = /^\d{4}-(0[1-9]|1[0-2])$/;

/**
 * Closing stock periods (SAP: MMPV closes the material periods, MMRV keeps the previous one open; Dynamics 365: closed
 * inventory periods). Two rules decide the first day stock may be posted on, and the later one wins:
 *   - the open window: this month and `stock.open_months_back` months before it (a setting, moving with the calendar)
 *   - the close: stock closed through a month takes nothing on or before that month's last day, whatever the window says
 * A month is closed once it is over (never the current one), all months before it with it. Reopened only with its own
 * right and a reason: the close moves back to the month before. Each change is kept in the change log.
 */
@Injectable()
export class StockPeriodService {
  constructor(
    private readonly settings: SettingsService,
    private readonly ledger: StockLedgerService,
    private readonly audit: AuditService,
  ) {}

  private async company(ctx: Ctx, companyId: string) {
    const [c] = await ctx.tx.select({ id: companies.id, name: companies.name, timeZone: companies.timeZone }).from(companies).where(eq(companies.id, companyId)).limit(1);
    if (!c) throw new DomainError('Company not found', 404);
    return c;
  }

  /** Where the company's stock periods stand: closed through which month (who, when), the window, the first open day */
  async status(ctx: Ctx, companyId: string) {
    const c = await this.company(ctx, companyId);
    const [row] = await ctx.tx.select({ closedThrough: stockPeriodCloses.closedThrough, updatedAt: stockPeriodCloses.updatedAt, by: users.name })
      .from(stockPeriodCloses).leftJoin(users, eq(users.id, stockPeriodCloses.updatedBy)).where(eq(stockPeriodCloses.companyId, companyId)).limit(1);
    const { value: monthsBack } = await this.settings.get<number>(ctx, OPEN_MONTHS_BACK, { companyId });
    const today = localToday(c.timeZone);
    return {
      companyId, companyName: c.name, today, closedThrough: row?.closedThrough ?? null, closedBy: row?.by ?? null, closedAt: row?.updatedAt ?? null,
      monthsBack, windowFrom: openPeriodFrom(today, monthsBack), openFrom: await this.ledger.openFrom(ctx, companyId),
    };
  }

  /** Close the stock of a company through a month that is over (the months before it with it) */
  async close(ctx: Ctx, actor: Principal, input: { companyId?: string; month?: unknown }) {
    const companyId = input.companyId ?? '';
    const c = await this.company(ctx, companyId);
    assertCan(actor, PERIOD_CLOSE, { companyId }, 'close a stock period');
    const month = typeof input.month === 'string' ? input.month.trim() : '';
    if (!MONTH.test(month)) throw new DomainError('The month to close is a month like 2026-10', 422);
    const thisMonth = localToday(c.timeZone).slice(0, 7);
    if (month >= thisMonth) throw new DomainError(`${month} isn't over yet: a month is closed once it has ended`, 422);
    const before = await this.status(ctx, companyId);
    if (before.closedThrough && month <= before.closedThrough) throw new DomainError(`Stock of ${c.name} is already closed through ${before.closedThrough}`, 409);
    await this.save(ctx, companyId, month);
    await this.audit.record(ctx, { docType: 'STOCK_PERIOD', docId: companyId, action: 'update', changes: [{ field: 'closedThrough', from: before.closedThrough, to: month }] });
    return this.status(ctx, companyId);
  }

  /** Open a closed month again (and every month after it), with a reason: the close moves back to the month before it */
  async reopen(ctx: Ctx, actor: Principal, input: { companyId?: string; month?: unknown; reason?: unknown }) {
    const companyId = input.companyId ?? '';
    const c = await this.company(ctx, companyId);
    assertCan(actor, PERIOD_REOPEN, { companyId }, 'reopen a stock period');
    const month = typeof input.month === 'string' ? input.month.trim() : '';
    if (!MONTH.test(month)) throw new DomainError('The month to reopen is a month like 2026-10', 422);
    const reason = typeof input.reason === 'string' ? input.reason.trim() : '';
    if (reason.length < MIN_REASON) throw new DomainError(`Say why the period is reopened (at least ${MIN_REASON} characters)`, 422);
    const before = await this.status(ctx, companyId);
    if (!before.closedThrough || month > before.closedThrough) throw new DomainError(`${month} is not closed for ${c.name}${before.closedThrough ? ` (closed through ${before.closedThrough})` : ''}`, 409);
    const to = monthBefore(month);
    // Back to before any close at all: the row stays, a month long past (the window decides alone)
    await this.save(ctx, companyId, to);
    await this.audit.record(ctx, { docType: 'STOCK_PERIOD', docId: companyId, action: 'update', changes: [{ field: 'closedThrough', from: before.closedThrough, to }], reason });
    return this.status(ctx, companyId);
  }

  private async save(ctx: Ctx, companyId: string, closedThrough: string) {
    await ctx.tx.insert(stockPeriodCloses).values({ tenantId: ctx.tenantId, companyId, closedThrough, updatedBy: ctx.userId })
      .onConflictDoUpdate({ target: [stockPeriodCloses.tenantId, stockPeriodCloses.companyId], set: { closedThrough, updatedBy: ctx.userId, updatedAt: new Date() } });
  }
}

