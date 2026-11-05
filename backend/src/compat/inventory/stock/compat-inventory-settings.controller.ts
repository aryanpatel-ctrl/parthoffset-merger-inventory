import { Get, Query } from '@nestjs/common';
import { can, Principal } from '../../../core/authz/authz';
import { Ctx, DbService } from '../../../db/db.service';
import { items, plants, storageLocations } from '../../../db/schema';
import { Auth, RequirePermission, SignedIn } from '../../../modules/auth/auth.guard';
import { scopeOfAny } from '../../../core/authz/data-scope';
import { INVENTORY_REPORT_READ, StockReportQuery, StockReportsService } from '../../../modules/reports/stock-reports.service';
import { CompatController, oldOk } from '../../compat-http';
import { mongoIds } from '../../compat-shapes';
import { defaultOrg, optionalIdIn, read } from '../shared';
import { SettingsService } from '../../../core/settings/settings.service';
import { OVER_RECEIPT_PERCENT } from '../../../modules/receiving/grn.service';
import { lotIdOf } from './lot-id';
import { inventoryEnums } from './old-enums';

/** The current app's own-work rights' words (core/utils/hasPermission OWN_RIGHTS); the platform's right for each below */
const OWN_RIGHT_LABELS = { mr: 'Approve own MR', quotationReview: 'Review own quotation', qc: 'QC own receipt', adjustment: 'Approve own adjustment' };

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
  async enums() {
    return oldOk('Inventory enums', inventoryEnums());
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
