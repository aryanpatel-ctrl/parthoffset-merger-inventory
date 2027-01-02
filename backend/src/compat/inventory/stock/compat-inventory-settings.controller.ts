import { CLIENT_MAX_FACTORIES } from '../../../modules/masters/domain/parties';
import { AGING_LIMITS, agingBucketsOf } from '../../../modules/reports/domain/stock-report-rules';
import { DEFAULT_PAYMENT_TERMS, QUOTE_VALIDITY_DAYS } from '../../../modules/purchasing/domain/payment-terms';
import { paymentTermsList } from '../../../modules/purchasing/terms-views';
import { DEFAULT_LEAD_DAYS } from '../../../modules/stock/domain/reorder-rules';
import { DISPATCH_ORDERS_FROM, OVER_DELIVERY_PCT } from '../../../modules/dispatch/dispatch.service';
import { BATCH_MFG_MONTHS_BACK, BATCH_VALIDITY_MONTHS, ORDER_DEFAULT_DAYS, ORDER_MAX_DAYS_BACK, ORDER_PO_MONTHS_BACK } from '../../../modules/sales/orders.service';
import { MAX_ETC_DAYS } from '../../../modules/sales/domain/order-rules';
import { DEFAULT_GST } from '../../../modules/purchasing/domain/direct-po-rules';
import { Body, Get, Put, Query } from '@nestjs/common';
import { and, asc, eq, inArray } from 'drizzle-orm';
import { assertCan, can, Principal } from '../../../core/authz/authz';
import { Ctx, DbService } from '../../../db/db.service';
import { companies, items, plants, storageLocations } from '../../../db/schema';
import { Auth, RequirePermission, SignedIn } from '../../../modules/auth/auth.guard';
import { scopeOfAny } from '../../../core/authz/data-scope';
import { INVENTORY_REPORT_READ, StockReportQuery, StockReportsService } from '../../../modules/reports/stock-reports.service';
import { CompatController, CompatError, oldOk } from '../../compat-http';
import { mongoIds } from '../../compat-shapes';
import { defaultOrg, optionalIdIn, read, run } from '../shared';
import { SettingsService } from '../../../core/settings/settings.service';
import { MAX_OVER_ORDER, PROCESS_INKS } from '../../../modules/production/production-types';
import { OVER_RECEIPT_PERCENT } from '../../../modules/receiving/grn.service';
import { lotIdOf } from './lot-id';
import { inventoryEnums, unitEnums } from './old-enums';
import { unitsOf } from '../../../modules/masters/unit-views';
import { activeReasonsOf, fixedOptionsOf, ReasonView } from '../../../modules/masters/reason-views';
import { MADE_BY_THE_PLATFORM } from '../../../modules/stock/domain/mr-rules';
import { grnRejectReasons } from '../../../modules/receiving/grn-reject-views';
import { LETTERHEAD } from '../../../integration/integration-settings';
import { PAPER_NEEDS_TYPE } from '../../../modules/masters/items.service';
import { withSpecs } from '../../../modules/inventory-desk/item-views';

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

  /**
   * Our company as the screens show and compute it (owner 2026-11-21: never a name, state or address typed in a screen):
   * its name, legal name, GSTIN and GST state code (the code, else the GSTIN's first two digits), and its letterhead's
   * address, phone and email (Settings › company letterhead). The GST state decides IGST against CGST + SGST
   */
  @Get('company')
  @SignedIn()
  async company(@Auth() who: Principal) {
    return oldOk('Company', await read(this.db, who, async (ctx) => {
      const org = await defaultOrg(ctx).catch(() => null);
      if (!org) return null;
      const [c] = await ctx.tx.select().from(companies).where(eq(companies.id, org.companyId)).limit(1);
      const [p] = await ctx.tx.select({ address: plants.address }).from(plants).where(eq(plants.id, org.plantId)).limit(1);
      const { value } = await this.settings.get<{ address?: string; phone?: string; email?: string; website?: string; logoUrl?: string }>(ctx, LETTERHEAD, { companyId: org.companyId });
      return {
        name: c.name, legalName: c.legalName ?? c.name, gstin: c.gstin ?? null,
        stateCode: c.stateCode || (c.gstin && /^\d{2}/.test(c.gstin) ? c.gstin.slice(0, 2) : null),
        address: value?.address || p?.address || null, phone: value?.phone || null, email: value?.email || null, website: value?.website || null,
        // Owner 2026-11-22: every screen's "today" and time label, and the logo on the prints (were typed in the screens)
        timeZone: c.timeZone ?? null, logoUrl: value?.logoUrl || null,
      };
    }));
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

  /**
   * The order form's own settings (owner 2026-11-22: were typed in the form): how many days back an order may be
   * dated, how many months back its PO, and a new order's days to deliver; anyone signed in, as the form needs them
   */
  @Get('order-form')
  @SignedIn()
  async orderForm(@Auth() who: Principal) {
    return oldOk('Order form settings', await read(this.db, who, async (ctx) => {
      const org = await defaultOrg(ctx).catch(() => null);
      const at = org ? { companyId: org.companyId, plantId: org.plantId } : {};
      const [company] = org ? await ctx.tx.select({ timeZone: companies.timeZone }).from(companies).where(eq(companies.id, org.companyId)).limit(1) : [];
      return {
        maxDaysBack: (await this.settings.get<number>(ctx, ORDER_MAX_DAYS_BACK, at)).value,
        poMonthsBack: (await this.settings.get<number>(ctx, ORDER_PO_MONTHS_BACK, at)).value,
        defaultDaysToDeliver: (await this.settings.get<number>(ctx, ORDER_DEFAULT_DAYS, at)).value,
        // The most days to deliver an order may take (its ETC box's limit and words; the server's check)
        maxDaysToDeliver: MAX_ETC_DAYS,
        // The batch forms: validity months offered, how far back a batch may be made
        batchValidityMonths: (await this.settings.get<number[]>(ctx, BATCH_VALIDITY_MONTHS, at)).value,
        batchMfgMonthsBack: (await this.settings.get<number>(ctx, BATCH_MFG_MONTHS_BACK, at)).value,
        // The client form: how many factory addresses (the main factory and its other units)
        clientMaxFactories: (await this.settings.get<number>(ctx, CLIENT_MAX_FACTORIES)).value,
        // The dispatch form: the orders it offers are those booked from this day, and how far above ordered a line may go
        dispatchOrdersFrom: (await this.settings.get<string | null>(ctx, DISPATCH_ORDERS_FROM, at)).value,
        overDeliveryPct: (await this.settings.get<number | null>(ctx, OVER_DELIVERY_PCT, at)).value,
        timeZone: company?.timeZone ?? null,
        // New RFQ / PO / MR defaults (owner 2026-11-22: were typed net_30, 30 and 7 days on the forms)
        paymentTerms: (await this.settings.get<string>(ctx, DEFAULT_PAYMENT_TERMS, at)).value,
        quoteValidityDays: (await this.settings.get<number>(ctx, QUOTE_VALIDITY_DAYS, at)).value,
        leadDays: (await this.settings.get<number>(ctx, DEFAULT_LEAD_DAYS, at)).value,
        // The Job Sheet form: how many pieces a row may plan above what is pending (a saved sheet sends its plant's)
        maxOverOrder: (await this.settings.get<number>(ctx, MAX_OVER_ORDER, at)).value,
        // The paper form: whether a paper is saved only with its Paper Type
        paperNeedsType: (await this.settings.get<boolean>(ctx, PAPER_NEEDS_TYPE)).value !== false,
      };
    }));
  }

  @Get('enums')
  @SignedIn()
  async enums(@Auth() who: Principal) {
    // The GRN QC's reject reasons are the tenant's own (Reasons master, kind grn_reject)
    // and so are the adjustment, challan variance and MR purpose / extra reasons (owner 2026-11-21: were lists in the code)
    const { reject, ...lists } = await read(this.db, who, async (ctx) => ({
      reject: await grnRejectReasons(ctx),
      adjustmentReasons: await activeReasonsOf(ctx, 'stock_adjustment'),
      varianceReasons: await activeReasonsOf(ctx, 'grn_variance'),
      // what a person picks: the ones the platform gives itself (reorder level, order increase) are not offered
      mrPurposes: (await activeReasonsOf(ctx, 'mr_purpose')).filter((r) => !MADE_BY_THE_PLATFORM.includes(r.code)),
      supplementaryReasons: (await activeReasonsOf(ctx, 'mr_supplementary')).filter((r) => !MADE_BY_THE_PLATFORM.includes(r.code)),
      // A PO's and an RFQ's choices (owner 2026-11-21: masters, not code): Master › Reasons
      transportModes: await activeReasonsOf(ctx, 'transport_mode'),
    }));
    // The active Payment Terms Templates (0216): the code a document keeps, the name, the schedule in words (the forms show it)
    const terms = await read(this.db, who, async (ctx) => (await paymentTermsList(ctx)).map(({ value, label, scheduleWords, active }) => ({ value, label, scheduleWords, active })));
    const asOptions = (list: ReasonView[]) => list.map((r) => ({ value: r.code, label: r.label, needsNote: r.needsNote }));
    // The GST % a purchase line takes when neither it nor its item has one (purchasing.default_gst_percent; owner
    // 2026-11-22: the screens typed 18)
    const defaultGstPercent = await read(this.db, who, async (ctx) => {
      const org = await defaultOrg(ctx);
      return (await this.settings.get<number>(ctx, DEFAULT_GST, { companyId: org.companyId, plantId: org.plantId })).value;
    });
    // The stock aging buckets of the tenant's limits (setting reports.stock_aging_limits)
    const agingBuckets = await read(this.db, who, async (ctx) => agingBucketsOf((await this.settings.get<number[]>(ctx, AGING_LIMITS)).value));
    // The unit boxes' lists: Master › Units (were lists in the code)
    const unitLists = await read(this.db, who, async (ctx) => unitEnums(await unitsOf(ctx)));
    // The return lists (audit 2026-11-30: were fixed words here): the platform's codes in Master › Reasons' words, each
    // with whether it is offered (active); a form offers the active ones, a document shows any one's words
    const returnLists = await read(this.db, who, async (ctx) => ({
      returnDecisions: await fixedOptionsOf(ctx, 'return_decision'),
      returnDispositions: await fixedOptionsOf(ctx, 'return_disposition'),
      issueReturnTargets: await fixedOptionsOf(ctx, 'issue_return_target'),
      qcStatuses: await fixedOptionsOf(ctx, 'qc_status'),
      issueTypes: await fixedOptionsOf(ctx, 'issue_type'),
      returnTypes: await fixedOptionsOf(ctx, 'return_type'),
      debitNoteTypes: await fixedOptionsOf(ctx, 'debit_note_type'),
    }));
    return oldOk('Inventory enums', {
      ...inventoryEnums(),
      ...unitLists,
      ...returnLists,
      agingBuckets: agingBuckets.map((b) => ({ value: b.key, label: b.label, maxDays: b.maxDays })),
      // Every reason, the inactive ones too (an older GRN shows its reason's words); a QC offers only the active ones
      rejectionReasons: [...reject.active, ...Object.keys(reject.labels).filter((v) => !reject.active.includes(v))]
        .map((value) => ({ value, label: reject.labels[value] ?? value, needsNote: reject.needsNote.has(value), active: reject.active.includes(value) })),
      ...Object.fromEntries(Object.entries(lists).map(([key, list]) => [key, asOptions(list)])),
      paymentTerms: terms,
      defaultGstPercent,
    });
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
      stockType: t(q.stockType), bucket: t(q.bucket), groupBy: t(q.groupBy), page: t(q.page), limit: t(q.limit), freeOnly: t(q.freeOnly),
    };
  }

  @Get('stock-aging')
  @RequirePermission(INVENTORY_REPORT_READ)
  async aging(@Auth() who: Principal, @Query() q: Record<string, unknown>) {
    const report = await read(this.db, who, async (ctx) => {
      const out = await this.reports.aging(ctx, await this.query(ctx, q || {}), scopeOfAny(who, [INVENTORY_REPORT_READ]));
      return { ...out, data: await withSpecs(ctx, out.data as (typeof out.data)[number][], (r) => ('itemId' in r ? String(r.itemId) : null)) };
    });
    return oldOk('Stock aging report generated', mongoIds({
      ...report, data: report.data.map((r) => ({ ...r, stockId: lotIdOf({ storageLocationId: String(r.storageLocationId), itemId: String(r.itemId), batch: String(r.batchNumber ?? ''), stockType: String(r.stockType) }) })),
    }));
  }

  @Get('stock-summary')
  @RequirePermission(INVENTORY_REPORT_READ)
  async summary(@Auth() who: Principal, @Query() q: Record<string, unknown>) {
    const report = await read(this.db, who, async (ctx) => {
      const out = await this.reports.balance(ctx, await this.query(ctx, q || {}), scopeOfAny(who, [INVENTORY_REPORT_READ]));
      return { ...out, data: await withSpecs(ctx, out.data as (typeof out.data)[number][], (r) => ('itemId' in r ? String(r.itemId) : null)) };
    });
    return oldOk('Stock summary report generated', mongoIds({
      ...report,
      data: report.data.map((r) => ('stockId' in r && 'locationId' in r ? { ...r, stockId: lotIdOf({ storageLocationId: String(r.locationId), itemId: String(r.itemId), batch: String(r.batchNumber), stockType: String(r.stockType) }) } : r)),
    }));
  }
}
