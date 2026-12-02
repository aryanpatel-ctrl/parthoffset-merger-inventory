import { Body, Delete, Get, HttpCode, Param, Put, Query } from '@nestjs/common';
import { Principal } from '../../../core/authz/authz';
import { assertHoldsAt } from '../../../core/authz/grants';
import { DomainError } from '../../../core/domain-error';
import { NumberingService } from '../../../core/numbering/numbering.service';
import { SettingsService } from '../../../core/settings/settings.service';
import { MasterCodesService } from '../../../modules/masters/master-codes.service';
import { mainPlant } from '../../../core/org/main-plant';
import { DbService } from '../../../db/db.service';
import { Auth, RequirePermission } from '../../../modules/auth/auth.guard';
import { CompatController, oldOk } from '../../compat-http';
import { read, run } from '../shared';
import { masterListAsk, pageOfRows } from './master-list-ask';

type Body = { pattern?: unknown; reason?: unknown };
const textOf = (v: unknown) => (typeof v === 'string' ? v : undefined);
/** A pattern here is for every company: changed with settings_manage for the whole tenant */
const EVERY_COMPANY = { companyId: null, plantId: null };

/**
 * The Number Series screen (owner 2026-11-17; SAP: number ranges; ERPNext: Naming Series): each document type's
 * pattern, the default or the factory's own for every company, when it resets, the last number and the next one. A
 * pattern tried shows the number it would give before it is saved. Settings' rights
 */
@CompatController('inventory/number-series')
export class CompatNumberSeriesController {
  constructor(private readonly db: DbService, private readonly numbering: NumberingService, private readonly codes: MasterCodesService, private readonly settings: SettingsService) {}

  /**
   * The master codes (clients, products, suppliers, machines, shop-floor people, items of each type): each kind's
   * pattern (setting code_pattern.<kind>), its default, whether the factory set its own, and the next code
   */
  @Get('master-codes')
  @RequirePermission('settings_read')
  async masterCodes(@Auth() who: Principal) {
    return oldOk('Master codes', await read(this.db, who, async (ctx) => (await this.codes.list(ctx)).map((r) => ({ ...r, _id: r.kind }))));
  }

  /** The code a master code pattern would give next (?pattern=, none: the one in force), nothing saved */
  @Get('master-codes/:kind/preview')
  @RequirePermission('settings_read')
  async masterCodePreview(@Auth() who: Principal, @Param('kind') kind: string, @Query('pattern') pattern?: string) {
    return oldOk('Next code', await read(this.db, who, async (ctx) => ({ next: await this.codes.preview(ctx, kind, textOf(pattern)?.trim() || undefined) })));
  }

  /** Its own master code pattern: { pattern }, checked against the kind's own rules (one running number, its parts) */
  @Put('master-codes/:kind')
  @HttpCode(200)
  @RequirePermission('settings_manage')
  async setMasterCode(@Auth() who: Principal, @Param('kind') kind: string, @Body() body: Body) {
    return oldOk('Master code pattern saved: new records take it, the codes already given stay', await run(this.db, who, async (ctx) => {
      assertHoldsAt(who, 'settings_manage', EVERY_COMPANY, 'change the master codes');
      await this.codes.preview(ctx, kind, String(body?.pattern ?? '').trim());
      await this.settings.set(ctx, `code_pattern.${kind}`, String(body?.pattern ?? '').trim());
      return (await this.codes.list(ctx)).find((r) => r.kind === kind);
    }));
  }

  /** A master code back to its default pattern */
  @Delete('master-codes/:kind')
  @RequirePermission('settings_manage')
  async clearMasterCode(@Auth() who: Principal, @Param('kind') kind: string) {
    return oldOk('Back to the default pattern', await run(this.db, who, async (ctx) => {
      assertHoldsAt(who, 'settings_manage', EVERY_COMPANY, 'change the master codes');
      await this.codes.preview(ctx, kind);
      await this.settings.clear(ctx, `code_pattern.${kind}`);
      return (await this.codes.list(ctx)).find((r) => r.kind === kind);
    }));
  }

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
      // The main plant's company: the one documents made without a plant take
      const main = await mainPlant(ctx);
      if (!main) throw new DomainError('No company is set up yet', 422);
      return { next: await this.numbering.preview(ctx, { docType, companyId: main.companyId, pattern: textOf(pattern)?.trim() || undefined }) };
    }));
  }

  /** Its own pattern for every company: { pattern, reason } */
  @Put(':docType')
  @HttpCode(200)
  @RequirePermission('settings_manage')
  async set(@Auth() who: Principal, @Param('docType') docType: string, @Body() body: Body) {
    return oldOk('Number series saved: new documents take it, the numbers already given stay', await run(this.db, who, async (ctx) => {
      assertHoldsAt(who, 'settings_manage', EVERY_COMPANY, 'change the number series');
      await this.numbering.setPattern(ctx, { docType, pattern: String(body?.pattern ?? ''), reason: textOf(body?.reason) ?? null });
      return (await this.numbering.series(ctx)).find((r) => r.docType === docType);
    }));
  }

  /** Back to the default pattern */
  @Delete(':docType')
  @RequirePermission('settings_manage')
  async clear(@Auth() who: Principal, @Param('docType') docType: string, @Query('reason') reason?: string) {
    return oldOk('Back to the default pattern', await run(this.db, who, async (ctx) => {
      assertHoldsAt(who, 'settings_manage', EVERY_COMPANY, 'change the number series');
      await this.numbering.clearPattern(ctx, { docType, reason: reason ?? null });
      return (await this.numbering.series(ctx)).find((r) => r.docType === docType);
    }));
  }
}
