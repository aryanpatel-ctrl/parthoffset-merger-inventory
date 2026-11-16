import { Body, Get, Put, Query } from '@nestjs/common';
import { and, asc, eq, inArray } from 'drizzle-orm';
import { assertCan, can, Principal } from '../../../core/authz/authz';
import { Ctx, DbService } from '../../../db/db.service';
import { items, plants, storageLocations } from '../../../db/schema';
import { Auth, RequirePermission, SignedIn } from '../../../modules/auth/auth.guard';
import { scopeOfAny } from '../../../core/authz/data-scope';
import { INVENTORY_REPORT_READ, StockReportQuery, StockReportsService } from '../../../modules/reports/stock-reports.service';
import { CompatController, CompatError, oldOk } from '../../compat-http';
import { mongoIds } from '../../compat-shapes';
import { defaultOrg, optionalIdIn, read, run } from '../shared';
import { SettingsService } from '../../../core/settings/settings.service';
import { PROCESS_INKS } from '../../../modules/production/production-types';
import { OVER_RECEIPT_PERCENT } from '../../../modules/receiving/grn.service';
import { lotIdOf } from './lot-id';
import { inventoryEnums } from './old-enums';
import { grnRejectReasons } from '../../../modules/receiving/grn-reject-views';

/** The current app's own-work rights' words (core/utils/hasPermission OWN_RIGHTS); the platform's right for each below */
const OWN_RIGHT_LABELS = { mr: 'Approve own MR', quotationReview: 'Review own quotation', qc: 'QC own receipt', adjustment: 'Approve own adjustment' };
const COLOURS = ['c', 'm', 'y', 'k'] as const;

/**
 * The inventory forms' settings (backend routes/settings.routes.js /gst, /approval-rules, /enums), for anyone signed
 * in as there and as the platform's forms' settings (GET /admin/form-settings, @SignedIn). Each answers what the
 * platform does, in the current app's shape:
 *   gst             roundOff: false (the platform's money engine never rounds GST to whole rupees: no setting turns
 *                   it on), overReceiptTolerance: the receiving setting receiving.over_receipt_percent at the default
 *                   plant (a form setting, S5b)
 *   approval-rules  ownRights from the user's own-work rights (the platform's _own rights); selfApproval.po false
 *                   (the platform has no PO approval step); quotationReviewRequired: true (the platform always selects
 *                   a supplier on a Quotation Review)
 *   enums           old-enums.ts: the platform's values with the current app's words
 */
@CompatController('inventory/settings')
export class CompatInventorySettingsController {
  constructor(private readonly db: DbService, private readonly settings: SettingsService) {}

  @Get('gst')
  @SignedIn()
  async gst(@Auth() who: Principal) {
    const overReceiptTolerance = await read(this.db, who, async (ctx) => {
      const org = await defaultOrg(ctx).catch(() => null);
      return org ? (await this.settings.get<number>(ctx, OVER_RECEIPT_PERCENT, { companyId: org.companyId, plantId: org.plantId })).value : 0;
    });
    return oldOk('GST settings', { roundOff: false, overReceiptTolerance });
  }

  @Get('approval-rules')
  @SignedIn()
  async approvalRules(@Auth() who: Principal) {
    return oldOk('Approval rules', {
      ownRights: {
        mr: can(who, 'materialRequisition_approve_own'), quotationReview: can(who, 'quotationReview_approve_own'), qc: can(who, 'grn_qc_own'),
        adjustment: can(who, 'stockAdjustment_approve_own'),
      },
      ownRightLabels: OWN_RIGHT_LABELS,
      selfApproval: { po: false },
      quotationReviewRequired: true,
    });
  }

  @Get('enums')
  @SignedIn()
  async enums(@Auth() who: Principal) {
    // The GRN QC's reject reasons are the tenant's own (Reasons master, kind grn_reject)
    const reasons = await read(this.db, who, (ctx) => grnRejectReasons(ctx));
    return oldOk('Inventory enums', { ...inventoryEnums(), rejectionReasons: reasons.active.map((value) => ({ value, label: reasons.labels[value] ?? value })) });
  }

  /** The plant the page is about: the one asked, else the main plant */
  private async plantOf(ctx: Ctx, asked: unknown) {
    const plantId = (await optionalIdIn(ctx.tx, plants, asked || null, 'Plant not found')) ?? (await defaultOrg(ctx)).plantId;
    const [plant] = await ctx.tx.select({ id: plants.id, companyId: plants.companyId }).from(plants).where(eq(plants.id, plantId)).limit(1);
    return plant;
  }

  /**
   * The ink item of each process colour at a plant (setting production.process_inks), which a Job Card's MR asks: what
   * the screen shows, with the plant's plants to choose from and the active inks. Rights: settings_read for that plant
   */
  @Get('process-inks')
  @RequirePermission('settings_read')
  async processInks(@Auth() who: Principal, @Query('plantId') plantId?: string) {
    return oldOk('Process inks', await read(this.db, who, async (ctx) => {
      const plant = await this.plantOf(ctx, plantId);
      assertCan(who, 'settings_read', { companyId: plant.companyId, plantId: plant.id }, 'see the process inks');
      const set = (await this.settings.get<Partial<Record<(typeof COLOURS)[number], string | null>>>(ctx, PROCESS_INKS, { plantId: plant.id })).value;
      const chosen = COLOURS.map((c) => set[c]).filter((id): id is string => !!id);
      const inks = await ctx.tx.select({ id: items.id, code: items.code, name: items.name }).from(items).where(and(eq(items.itemType, 'ink'), eq(items.status, 1))).orderBy(asc(items.name));
      // An ink set before it was made inactive still shows, so the page says what is really set
      const others = chosen.length ? await ctx.tx.select({ id: items.id, code: items.code, name: items.name }).from(items).where(inArray(items.id, chosen)) : [];
      const list = await ctx.tx.select({ id: plants.id, name: plants.name }).from(plants).where(eq(plants.status, 1)).orderBy(asc(plants.name));
      return mongoIds({
        plantId: plant.id, plants: list, inks: [...inks, ...others.filter((o) => !inks.some((i) => i.id === o.id))],
        colours: Object.fromEntries(COLOURS.map((c) => [c, set[c] ?? null])),
      });
    }));
  }

  /** The process inks of a plant, saved. Each is an active ink; a colour left empty is said on the Job Card. Rights: settings_manage for that plant */
  @Put('process-inks')
  @RequirePermission('settings_manage')
  async saveProcessInks(@Auth() who: Principal, @Body() body: { plantId?: string; colours?: Partial<Record<(typeof COLOURS)[number], string | null>> }) {
    return oldOk('Process inks saved', await run(this.db, who, async (ctx) => {
      const plant = await this.plantOf(ctx, body?.plantId);
      assertCan(who, 'settings_manage', { companyId: plant.companyId, plantId: plant.id }, 'change the process inks');
      const value: Partial<Record<(typeof COLOURS)[number], string>> = {};
      for (const c of COLOURS) {
        const id = await optionalIdIn(ctx.tx, items, body?.colours?.[c] || null, `${c.toUpperCase()}: ink not found`);
        if (!id) continue;
        const [ink] = await ctx.tx.select({ name: items.name, itemType: items.itemType, status: items.status }).from(items).where(eq(items.id, id)).limit(1);
        if (ink.itemType !== 'ink') throw new CompatError(400, `${c.toUpperCase()}: ${ink.name} is not an ink`);
        if (ink.status !== 1) throw new CompatError(400, `${c.toUpperCase()}: ${ink.name} is inactive`);
        value[c] = id;
      }
      await this.settings.set(ctx, PROCESS_INKS, value, { plantId: plant.id });
      return mongoIds({ plantId: plant.id, colours: Object.fromEntries(COLOURS.map((c) => [c, value[c] ?? null])) });
    }));
  }
}

/**
 * The inventory reports (backend routes/reports.routes.js /stock-aging, /stock-summary) on the platform's
 * StockReportsService, the same right (inventoryReport_read). Ids in the current app's form: a bin, item or plant
 * sent as its 24-hex id, every id answered as one, a lot's stockId as its stock row id (lot-id.ts).
 */
@CompatController('inventory/reports')
export class CompatInventoryReportsController {
  constructor(private readonly db: DbService, private readonly reports: StockReportsService) {}

  private async query(ctx: Ctx, q: Record<string, unknown>): Promise<StockReportQuery> {
    const t = (v: unknown) => (typeof v === 'string' && v.trim() && v !== 'all' ? v.trim() : undefined);
    const location = await optionalIdIn(ctx.tx, storageLocations, t(q.location) ?? t(q.storageLocationId) ?? null, 'Location not found');
    const itemId = await optionalIdIn(ctx.tx, items, t(q.itemId) ?? t(q.item) ?? null, 'Item not found');
    const plantId = await optionalIdIn(ctx.tx, plants, t(q.plantId) ?? null, 'Plant not found');
    return {
      asOf: t(q.asOf), itemType: t(q.itemType), section: t(q.section), itemId: itemId ?? undefined, storageLocationId: location ?? undefined, plantId: plantId ?? undefined,
      stockType: t(q.stockType), bucket: t(q.bucket), groupBy: t(q.groupBy), page: t(q.page), limit: t(q.limit),
    };
  }

  @Get('stock-aging')
  @RequirePermission(INVENTORY_REPORT_READ)
  async aging(@Auth() who: Principal, @Query() q: Record<string, unknown>) {
    const report = await read(this.db, who, async (ctx) => this.reports.aging(ctx, await this.query(ctx, q || {}), scopeOfAny(who, [INVENTORY_REPORT_READ])));
    return oldOk('Stock aging report generated', mongoIds({
      ...report, data: report.data.map((r) => ({ ...r, stockId: lotIdOf({ storageLocationId: String(r.storageLocationId), itemId: String(r.itemId), batch: String(r.batchNumber ?? ''), stockType: String(r.stockType) }) })),
    }));
  }

  @Get('stock-summary')
  @RequirePermission(INVENTORY_REPORT_READ)
  async summary(@Auth() who: Principal, @Query() q: Record<string, unknown>) {
    const report = await read(this.db, who, async (ctx) => this.reports.balance(ctx, await this.query(ctx, q || {}), scopeOfAny(who, [INVENTORY_REPORT_READ])));
    return oldOk('Stock summary report generated', mongoIds({
      ...report,
      data: report.data.map((r) => ('stockId' in r && 'locationId' in r ? { ...r, stockId: lotIdOf({ storageLocationId: String(r.locationId), itemId: String(r.itemId), batch: String(r.batchNumber), stockType: String(r.stockType) }) } : r)),
    }));
  }
}
