import { FLOOR_SUPPLY_ON_SUBMIT } from '../../../modules/manufacturing/machine-planning.service';
import { CLIENT_MAX_FACTORIES } from '../../../modules/masters/domain/parties';
import { LABEL_LAYOUT_SETTING } from '../../../modules/dispatch/domain/shipping-label-rules';
import { ARTWORK_MAX_REMINDERS } from '../../../modules/artwork/domain/artwork-rules';
import { DUE_SOON_SETTING } from '../../../modules/dashboard/domain/dashboard-rules';
import { AT_RISK_SETTING } from '../../../modules/reports/domain/progress-rules';
import { AGING_LIMITS } from '../../../modules/reports/domain/stock-report-rules';
import { DEFAULT_PAYMENT_TERMS, QUOTE_VALIDITY_DAYS } from '../../../modules/purchasing/domain/payment-terms';
import { paymentTermsList, transportModesList } from '../../../modules/purchasing/terms-views';
import { COMING_IN_DAYS } from '../../../modules/purchasing/incoming-supply.service';
import { DEFAULT_LEAD_DAYS } from '../../../modules/stock/domain/reorder-rules';
import { PAPER_GSM_MATCH, PAPER_TYPE_MATCH } from '../../../modules/production/job-sheet.service';
import { Delete, Body, Get, Param, Put, Query } from '@nestjs/common';
import { asc, eq, inArray } from 'drizzle-orm';
import { z } from 'zod';
import { can, Principal, scopesFor } from '../../../core/authz/authz';
import { DomainError } from '../../../core/domain-error';
import { SettingDefinition, SettingScope, SettingsService } from '../../../core/settings/settings.service';
import { Ctx, DbService } from '../../../db/db.service';
import { categories, companies, plants } from '../../../db/schema';
import { ARTWORK_LINK_DAYS, ARTWORK_PREPRESS_REQUIRED } from '../../../modules/artwork/artwork.service';
import { Auth, RequirePermission } from '../../../modules/auth/auth.guard';
import { INK_COVERAGE_FROM_PDFS, INK_COVERAGE_UNREAD, INK_RATES, MAX_OVER_ORDER, PROCESS_INKS } from '../../../modules/production/production-types';
import { CLOSE_NEEDS_LEFTOVERS_BACK, REOPEN_CLOSED, SUBMIT_NEEDS_STOCK_COMPLETE } from '../../../modules/manufacturing/production-job.service';
import { START_EACH_OPERATION } from '../../../modules/manufacturing/operation-readiness.service';
import { CHECK_BY, PROCESS_FLOW, PROCESS_FLOW_FROM, CHECK_MISSING, CHECK_REJECTED } from '../../../modules/manufacturing/domain/in-process-check';
import { QC_COUNTS_ONLY } from '../../../modules/manufacturing/domain/qc-readings';
import { DESK_TIME_CHECK, ENFORCE_TIME_LOGS, FINAL_ENTRY_FLOOR_USE, START_NEEDS_FLOOR_SHARE, WASTE_OVER_ALLOWANCE } from '../../../modules/manufacturing/operation-card.service';
import { EXTRA_PIECES, FG_QC_SKIP_CATEGORIES, OVER_PRODUCTION_PCT, REWORK_COST_IN_FG } from '../../../modules/manufacturing/production-receipt.service';
import { FG_QC_NOT_BY_RECEIVER } from '../../../modules/manufacturing/fg-quality.service';
import { NIGHTLY_MRP } from '../../../modules/planning/planning.service';
import { MR_CONSIDER_MOQ, MR_CONSIDER_PROJECTED_QTY, MR_INCLUDE_SAFETY_STOCK, MR_REQUIRED_BY } from '../../../modules/planning/material-plan.service';
import { ALLOW_OVERTIME, JOB_WORK_DAYS, MINS_BETWEEN_OPERATIONS, NO_SLOT, PLANNING_DAYS, STOP_RELEASES_BOOKINGS, PLAN_ON_SUBMIT, PRODUCTION_ON_HOLIDAYS, WORKING_DAYS } from '../../../modules/manufacturing/machine-planning.service';
import { SCRAP_ITEM } from '../../../modules/manufacturing/scrap.service';
import { PS_LINK_DAYS } from '../../../modules/process-steps/process-steps.service';
import { VALUE_INCLUDES_CHARGES, GST_INPUT_CREDIT } from '../../../modules/purchasing/po.service';
import { QUOTE_LINK_GRACE_DAYS } from '../../../modules/purchasing/quote-link.service';
import { DEFAULT_TRANSPORT } from '../../../modules/purchasing/po.service';
import { RFQ_BY_ITEM_TYPE } from '../../../modules/purchasing/rfq.service';
import { DEFAULT_GST } from '../../../modules/purchasing/domain/direct-po-rules';
import { CHARGES_GST } from '../../../modules/receiving/debit-note.service';
import { BATCH_REQUIRED, COUNT_TOLERANCE_PERCENT, OVER_RECEIPT_PERCENT } from '../../../modules/receiving/grn.service';
import { SUPPLIER_INVOICE_UNIQUE } from '../../../modules/receiving/gate-entry.service';
import { AGING_RETEST_DAYS } from '../../../modules/reports/stock-reports.service';
import { BATCH_MFG_MONTHS_BACK, BATCH_VALIDITY_MONTHS, ORDER_DEFAULT_DAYS, ORDER_LEAD_DAYS, ORDER_MAX_DAYS_BACK, ORDER_PO_MONTHS_BACK } from '../../../modules/sales/orders.service';
import { CREDIT_ON_INCREASE } from '../../../modules/sales/order-flow.service';
import { CHALLAN_TYPED, OVER_DELIVERY_PCT, DISPATCH_ORDERS_FROM } from '../../../modules/dispatch/dispatch.service';
import { SHORT_DELIVERY_OWED } from '../../../modules/dispatch/delivery.service';
import { COA_PRINTING_METHOD } from '../../../modules/dispatch/certificate-of-analysis.service';
import { OPERATOR_CHECK } from '../../../modules/masters/floor-people.service';
import { BUYING_PRICE_LIST, priceListChoices, SELLING_PRICE_LIST } from '../../../modules/masters/item-prices.service';
import { VARIANT_FIELDS, VARIANT_UPDATE } from '../../../modules/masters/domain/item-attributes';
import { JOB_DEMAND_BUTTON, JOB_DEMAND_REVIEW } from '../../../modules/production/domain/job-demand';
import { OVER_ISSUE_PERCENT, PURPOSE_REQUIRED } from '../../../modules/stock/mr.service';
import { FROZEN_UPTO, FROZEN_UPTO_DAYS } from '../../../modules/stock/stock-ledger.service';
import { HOLD_ORDER } from '../../../modules/stock/reservation.service';
import { DOCUMENT_WORDING, LETTERHEAD, RFQ_AUTO_REMINDER, MAIL_ALERTS, MAIL_REPLY_TO, PO_HOLD_REMINDER_DAYS, WHATSAPP_MONTHLY_LIMIT } from '../../../integration/integration-settings';
import { CompatController, CompatError, oldOk } from '../../compat-http';
import { platformId, platformIds } from '../../compat-ids';
import { mongoIds } from '../../compat-shapes';
import { read, run } from '../shared';

const READ = 'settings_read';
const MANAGE = 'settings_manage';
const NOT_FOUND = 'Not found (removed in the meantime?). Reload the page.';
const WHERE: Record<SettingScope, string> = { tenant: 'All companies', company: 'a company', plant: 'a plant' };

interface Shown {
  group: string;
  /** An enum's values in plain words */
  words?: Record<string, string>;
  /** Read by the platform without a company, so a company's value would do nothing: set for all companies only */
  wholeBusiness?: true;
  /** Stored, but no code reads it yet: the screen says so. Take this off when the production entries read it */
  notYetActedOn?: true;
  /** A setting of several values: a box for each */
  form?: { key: string; label: string; type: 'number' | 'text' | 'list' }[];
  /** A list's fixed choices with their words (the working days: 0 Sunday … 6 Saturday) */
  choices?: { value: string | number; label: string }[];
}

const PRODUCTION = 'Production';
/** ERPNext's Manufacturing Settings: capacity planning and the job card's rules, on their own */
const MANUFACTURING = 'Manufacturing Settings';
const PURCHASING = 'Purchasing';
const RECEIVING = 'Receiving';
const STOCK = 'Stock';
const LINKS = 'Orders and links';
const MESSAGES = 'Messages';
const SIGN_IN = 'Sign-in and passwords';
const GENERAL = 'General';

/** The settings a person changes on this screen, in the order shown. Anything else is refused here */
export const SHOWN: Record<string, Shown> = {
  // Acted on at Submit to Production (manufacturing F2): short material stops it, or only warns
  [SUBMIT_NEEDS_STOCK_COMPLETE]: { group: PRODUCTION },
  // Owner 2026-11-19: each operation starts on its own material and tools (cutting while the ink is still coming)
  [START_EACH_OPERATION]: { group: PRODUCTION },
  // Owner 2026-11-21: a step's output and its in-process quality check (ERPNext: Stop or Warn)
  [CHECK_MISSING]: { group: PRODUCTION, words: { stop: 'Wait for the check (next step locked)', warn: 'Warn only' } },
  [CHECK_REJECTED]: { group: PRODUCTION, words: { stop: 'Wait for a new accepted check (next step locked)', warn: 'Warn only' } },
  [QC_COUNTS_ONLY]: { group: PRODUCTION },
  // Acted on at Start / an entry: the operator's machines and skills (Employees)
  [OPERATOR_CHECK]: { group: PRODUCTION, words: { refuse: 'Refuse anyone not authorised', off: 'Anyone may run it' } },
  [PROCESS_FLOW]: { group: PRODUCTION },
  [PROCESS_FLOW_FROM]: { group: PRODUCTION },
  [CHECK_BY]: { group: PRODUCTION, words: { quantity: 'By quantity (accepted go on, rejected to a Rejection Note)', whole: 'Whole card (accepted or rejected)' } },
  // Acted on at an Operation Card's entry (manufacturing F4, D6)
  [WASTE_OVER_ALLOWANCE]: { group: PRODUCTION, words: { warn: 'Allow it (shown as over the allowance)', block: 'Block it' } },
  // Acted on at a Production Receipt (manufacturing F5)
  [OVER_PRODUCTION_PCT]: { group: MANUFACTURING },
  [EXTRA_PIECES]: { group: MANUFACTURING, words: { stock: 'Keep them in finished goods (with the order\'s stock, not counted as received)', off: 'Leave them out (not received)' } },
  // Acted on at a Production Receipt (manufacturing F6, D7): these categories' pieces skip their QC
  [FG_QC_SKIP_CATEGORIES]: { group: PRODUCTION },
  [FG_QC_NOT_BY_RECEIVER]: { group: PRODUCTION },
  [DESK_TIME_CHECK]: { group: MANUFACTURING, words: { stop: 'Refuse more time than the shift has', off: 'Let it be' } },
  [REWORK_COST_IN_FG]: { group: PRODUCTION },
  [PLAN_ON_SUBMIT]: { group: MANUFACTURING },
  // Acted on at a closed job's Re-open (backend/docs/erpnext-gap-review.md W3)
  [REOPEN_CLOSED]: { group: MANUFACTURING },
  [CLOSE_NEEDS_LEFTOVERS_BACK]: { group: MANUFACTURING },
  // Acted on when a job's steps are booked (Machine Planning; ERPNext: Manufacturing Settings' capacity planning)
  [MINS_BETWEEN_OPERATIONS]: { group: MANUFACTURING },
  [ALLOW_OVERTIME]: { group: MANUFACTURING },
  [PRODUCTION_ON_HOLIDAYS]: { group: MANUFACTURING },
  [PLANNING_DAYS]: { group: MANUFACTURING },
  [JOB_WORK_DAYS]: { group: MANUFACTURING },
  // Owner 2026-12-01: a step with no free slot (ERPNext: CapacityError), and a stopped job's bookings
  [NO_SLOT]: { group: MANUFACTURING, words: { warn: 'Warn: the step is not booked, said at submit and on the job', refuse: 'Refuse: nothing is booked (ERPNext)' } },
  [STOP_RELEASES_BOOKINGS]: { group: MANUFACTURING },
  // ERPNext's Production Plan › Material Request Planning options and the nightly MRP (BUILD-PLAN Phase 4)
  [NIGHTLY_MRP]: { group: MANUFACTURING },
  [MR_CONSIDER_PROJECTED_QTY]: { group: MANUFACTURING },
  [MR_INCLUDE_SAFETY_STOCK]: { group: MANUFACTURING },
  [MR_CONSIDER_MOQ]: { group: MANUFACTURING },
  [MR_REQUIRED_BY]: { group: MANUFACTURING, words: { delivery_date: 'The job\'s delivery date', lead_time: 'Today + the material\'s lead time' } },
  // ERPNext: the Holiday List's weekly off; here the plant's working days, picked by name
  [WORKING_DAYS]: { group: MANUFACTURING, choices: ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'].map((label, value) => ({ value, label })) },
  // ERPNext's Manufacturing Settings › Enforce Time Logs: acted on at an Operation Card's final entry
  [ENFORCE_TIME_LOGS]: { group: MANUFACTURING },
  [FINAL_ENTRY_FLOOR_USE]: { group: MANUFACTURING },
  [START_NEEDS_FLOOR_SHARE]: { group: MANUFACTURING },
  [MAX_OVER_ORDER]: { group: PRODUCTION },
  // A Job Card's MR waits for its review (Inventory › Review) before stock is held for it (owner 2026-11-11)
  [JOB_DEMAND_REVIEW]: { group: PRODUCTION },
  // A Job Card's MR is made by its Create MR button (owner 2026-11-11)
  [JOB_DEMAND_BUTTON]: { group: PRODUCTION },
  [INK_RATES]: {
    group: PRODUCTION,
    form: [{ key: 'coatedGsm', label: 'Coated paper (g/m²)', type: 'number' }, { key: 'uncoatedGsm', label: 'Uncoated paper (g/m²)', type: 'number' }, { key: 'uncoatedQualities', label: 'Uncoated qualities, for a paper with no Paper Type (a type says it itself: Master › Paper Type › Uncoated)', type: 'list' }, { key: 'spotMinimumKg', label: 'Least Pantone for a job (Kg)', type: 'number' }],
  },
  // Owner 2026-11-23: a job sent to production asks the store for the floor items the floor lacks
  [FLOOR_SUPPLY_ON_SUBMIT]: { group: PRODUCTION },
  [PAPER_TYPE_MATCH]: { group: PRODUCTION, words: { warn: 'Warn', stop: 'Stop completing the Job Sheet' } },
  [PAPER_GSM_MATCH]: { group: PRODUCTION, words: { warn: 'Warn', stop: 'Stop completing the Job Sheet' } },
  // Acted on at a Job Card's MR for a side with no PDF read: its ink estimated at this coverage (owner 2026-12-12: was a fixed Kg a colour)
  [INK_COVERAGE_UNREAD]: { group: PRODUCTION },
  [INK_COVERAGE_FROM_PDFS]: { group: PRODUCTION },
  [RFQ_BY_ITEM_TYPE]: { group: PURCHASING },
  // A purchase line with no GST and an item with no GST rate (owner 2026-11-17: no silent 18%)
  [DEFAULT_GST]: { group: PURCHASING },
  [QUOTE_LINK_GRACE_DAYS]: { group: PURCHASING },
  // A new RFQ / PO's starting terms and validity (owner 2026-11-22: were typed net_30 and 30 days)
  [DEFAULT_PAYMENT_TERMS]: { group: PURCHASING },
  [QUOTE_VALIDITY_DAYS]: { group: PURCHASING },
  [COMING_IN_DAYS]: { group: PURCHASING },
  'stock.issue_receiver_confirms': { group: STOCK },
  'stock.short_issue': { group: STOCK, words: { post: 'Post what is there (the rest stays open on the MR)', refuse: 'Refuse the whole slip' } },
  'stock.floor_top_up': { group: STOCK, words: { off: 'Off: the store is asked by hand', request: 'Ask the store by itself (draft transfer)' } },
  [DEFAULT_TRANSPORT]: { group: PURCHASING },
  [PO_HOLD_REMINDER_DAYS]: { group: PURCHASING },
  // The RFQ's automatic reminder (owner 2026-11-22: were typed 24 and 12 hours)
  [RFQ_AUTO_REMINDER]: { group: PURCHASING, wholeBusiness: true, form: [{ key: 'hoursBefore', label: 'Hours before the quote deadline (0: no automatic reminder)', type: 'number' }, { key: 'minHoursAfterInvite', label: 'At least hours after the supplier was invited', type: 'number' }] },
  [OVER_RECEIPT_PERCENT]: { group: RECEIVING },
  [COUNT_TOLERANCE_PERCENT]: { group: RECEIVING },
  [BATCH_REQUIRED]: { group: RECEIVING },
  [SUPPLIER_INVOICE_UNIQUE]: { group: RECEIVING },
  [CHARGES_GST]: { group: RECEIVING },
  [VALUE_INCLUDES_CHARGES]: { group: STOCK },
  [GST_INPUT_CREDIT]: { group: STOCK },
  // Stock Settings (ERPNext): frozen stock; who may back-date or edit frozen stock are rights on the Roles screen
  [FROZEN_UPTO]: { group: STOCK },
  [FROZEN_UPTO_DAYS]: { group: STOCK },
  [PURPOSE_REQUIRED]: { group: STOCK },
  // Acted on at a Material Issue (owner 2026-11-17: reams and tins round up)
  [OVER_ISSUE_PERCENT]: { group: STOCK },
  // Which job gets the stock first (owner 2026-11-17: firm holds by default)
  [HOLD_ORDER]: { group: STOCK, words: { first_held: 'The job that held it first keeps it (Move hold gives it to another, with a reason)', need_date: 'The job needing it soonest (jobs in production first)' } },
  [AGING_RETEST_DAYS]: { group: STOCK },
  // The stock aging buckets (owner 2026-11-22: were typed 30, 60, 90, 180)
  [AGING_LIMITS]: { group: STOCK, wholeBusiness: true },
  // A supplier's days when nothing says (owner 2026-11-22: was a typed 7)
  [DEFAULT_LEAD_DAYS]: { group: STOCK },
  [ORDER_MAX_DAYS_BACK]: { group: LINKS, wholeBusiness: true },
  [CLIENT_MAX_FACTORIES]: { group: LINKS, wholeBusiness: true },
  [ORDER_LEAD_DAYS]: { group: LINKS },
  [CREDIT_ON_INCREASE]: { group: LINKS },
  [ORDER_DEFAULT_DAYS]: { group: LINKS },
  [BATCH_VALIDITY_MONTHS]: { group: LINKS },
  [BATCH_MFG_MONTHS_BACK]: { group: LINKS },
  // Reports (owner 2026-11-22: were typed 7 and 2 days)
  [DUE_SOON_SETTING]: { group: LINKS, wholeBusiness: true },
  [AT_RISK_SETTING]: { group: LINKS, wholeBusiness: true },
  [ORDER_PO_MONTHS_BACK]: { group: LINKS, wholeBusiness: true },
  // Acted on at a dispatch's lines (ERPNext: over delivery allowance)
  [OVER_DELIVERY_PCT]: { group: LINKS },
  [DISPATCH_ORDERS_FROM]: { group: LINKS },
  // Acted on at a delivery's proof of delivery: pieces short stay owed on their order, or the order is settled
  [SHORT_DELIVERY_OWED]: { group: LINKS },
  // The delivery challan number: typed on the dispatch, or always the next of its number series
  [CHALLAN_TYPED]: { group: LINKS },
  // The Certificate of Analysis's Printing Method when the SOB names none (was typed "Offset Printing" in the old team's code)
  [COA_PRINTING_METHOD]: { group: LINKS },
  // The shipping label sheet (owner 2026-11-22: was typed 2 × 4 of 95 × 67 mm)
  [LABEL_LAYOUT_SETTING]: {
    group: LINKS,
    form: [{ key: 'columns', label: 'Labels across', type: 'number' }, { key: 'rows', label: 'Labels down', type: 'number' }, { key: 'labelWidthMm', label: 'Label width (mm)', type: 'number' }, { key: 'labelHeightMm', label: 'Label height (mm)', type: 'number' }, { key: 'gapMm', label: 'Gap (mm)', type: 'number' }],
  },
  [ARTWORK_LINK_DAYS]: { group: LINKS },
  [ARTWORK_MAX_REMINDERS]: { group: LINKS },
  [ARTWORK_PREPRESS_REQUIRED]: { group: LINKS },
  [PS_LINK_DAYS]: { group: LINKS },
  [MAIL_REPLY_TO]: { group: MESSAGES },
  // Owner 2026-11-22: the sign-offs and each PDF's note were typed
  [DOCUMENT_WORDING]: {
    group: MESSAGES,
    form: [
      { key: 'purchaseDepartment', label: 'Purchase emails: department signing off', type: 'text' }, { key: 'purchaseTeam', label: 'Purchase emails: name when the buyer is not known', type: 'text' },
      { key: 'productionDepartment', label: 'Job-work emails: department signing off', type: 'text' },
      { key: 'poNote', label: 'PO PDF: Please note', type: 'text' }, { key: 'rfqNote', label: 'RFQ PDF: Please note', type: 'text' },
      { key: 'debitNoteNote', label: 'Debit note PDF: Please note ({return} is the return number)', type: 'text' },
      { key: 'jobWorkNote', label: 'Job-work challan PDF: Please note ({challan} its number, {dueBack} the day it comes back)', type: 'text' },
    ],
  },
  [MAIL_ALERTS]: {
    group: MESSAGES,
    form: [{ key: 'purchase', label: 'Purchase alerts, emails with commas', type: 'list' }, { key: 'artwork', label: 'ArtWork alerts, emails with commas', type: 'list' }, { key: 'processSteps', label: 'Process step alerts, emails with commas', type: 'list' }],
  },
  [LETTERHEAD]: {
    group: MESSAGES,
    form: [{ key: 'address', label: 'Address', type: 'text' }, { key: 'phone', label: 'Phone', type: 'text' }, { key: 'email', label: 'Email', type: 'text' }, { key: 'website', label: 'Website', type: 'text' }, { key: 'logoUrl', label: 'Logo web address', type: 'text' }],
  },
  [WHATSAPP_MONTHLY_LIMIT]: { group: MESSAGES },
  'masters.time_zone': { group: GENERAL },
  'masters.hsn_min_digits': { group: GENERAL },
  // A paper saved only with its sheet size (owner 2026-12-12: ink, coating and sheet checks need it)
  'masters.paper_needs_size': { group: GENERAL },
  'masters.paper_needs_type': { group: GENERAL },
  'masters.press_needs_colours': { group: GENERAL },
  // A quality, mill or HSN typed on an item that its master lacks: added (on, as before) or refused (report 2026-12-01)
  'masters.add_typed_values': { group: GENERAL },
  'masters.finished_goods_hsn': { group: GENERAL },
  'masters.category_code_prefix': { group: GENERAL },
  // ERPNext's Item Variant Settings (report 2026-12-01): what a variant copies from its template, and whether a
  // template's change reaches its variants
  [VARIANT_FIELDS]: {
    group: GENERAL,
    words: {
      description: 'Description', stockUom: 'Stock unit', itemGroupId: 'Item Group', hsnCode: 'HSN code', taxes: 'Item Tax rows', purchaseUom: 'Purchase unit',
      paperTypeId: 'Paper Type', shelfLifeDays: 'Shelf life (days)', stockSection: 'Stock section', overDeliveryReceiptAllowance: 'Over delivery / receipt allowance',
    },
  },
  [VARIANT_UPDATE]: { group: GENERAL },
  // ERPNext's Selling Settings / Buying Settings: the price list a line's rate starts from when its party names none
  [SELLING_PRICE_LIST]: { group: LINKS },
  [BUYING_PRICE_LIST]: { group: PURCHASING },
  'masters.paper_type_code_prefix': { group: GENERAL },
  'auth.login_max_failures': { group: SIGN_IN },
  'auth.login_window_minutes': { group: SIGN_IN },
  'auth.reset_max_attempts': { group: SIGN_IN },
  'auth.reset_window_minutes': { group: SIGN_IN },
  'auth.reset_link_valid_minutes': { group: SIGN_IN },
  'auth.welcome_link_valid_hours': { group: SIGN_IN },
  'auth.password_min_length': { group: SIGN_IN },
  'auth.impersonation_minutes': { group: SIGN_IN },
};

/** Defined but not shown here, and why (code_pattern.* too: internal). A new setting must be put in one of the two */
export const LEFT_OUT: Record<string, string> = {
  [PROCESS_INKS]: 'has its own screen, Process Inks',
  [SCRAP_ITEM]: 'an item, made by the platform the first time scrap comes in ("Paper scrap", in Kg); its rate is the item\'s',
};
export const isLeftOut = (key: string) => key in LEFT_OUT || key.startsWith('code_pattern.');

type MasterList = (ctx: Ctx, opts?: { all?: boolean }) => Promise<{ value: string; label: string }[]>;
/**
 * Settings whose value is a code of a Master › Reasons list (BUYING-07): chosen from the factory's list, in its words,
 * never a list typed here. `none`: the value may be left empty, said in these words
 */
const FROM_MASTER: Record<string, { list: MasterList; none?: string }> = {
  [DEFAULT_PAYMENT_TERMS]: { list: paymentTermsList },
  [DEFAULT_TRANSPORT]: { list: transportModesList, none: 'None: the buyer fills it in' },
  // Master › Price List: the selling lists, the buying lists (by name, as the setting keeps it)
  [SELLING_PRICE_LIST]: { list: priceListChoices('selling') },
  [BUYING_PRICE_LIST]: { list: priceListChoices('buying') },
};

interface Level { companyId: string | null; plantId: string | null }
const kindOf = (at: Level): SettingScope => (at.plantId ? 'plant' : at.companyId ? 'company' : 'tenant');

/** A right at this level: all companies needs it for the whole tenant, as a plant's grant does not reach its company */
const orgOf = (at: Level) => ({ companyId: at.companyId as string, plantId: at.plantId });
const mayRead = (who: Principal, at: Level) => (at.companyId ? can(who, READ, orgOf(at)) : scopesFor(who, READ) === 'all');
const mayManage = (who: Principal, at: Level) => (at.companyId ? can(who, MANAGE, orgOf(at)) : scopesFor(who, MANAGE) === 'all');
const noRight = (what: string, at: Level, right: string) => new DomainError(`You do not have the right to ${what} for ${at.companyId ? 'this company / plant' : 'all companies'} (${right})`, 403);

/** The control a setting's value takes, read from its own schema (so its limits are the schema's, never repeated here) */
const controlOf = (def: SettingDefinition, shown: Shown) => {
  if (shown.form) return { control: 'form', fields: shown.form };
  if (shown.choices) return { control: 'multiPick', choices: shown.choices };
  const nullable = def.schema instanceof z.ZodNullable;
  const schema = (nullable ? (def.schema as z.ZodNullable<z.ZodType>).unwrap() : def.schema) as z.ZodType;
  if (schema instanceof z.ZodEnum) return { control: 'choice', choices: (schema.options as string[]).map((value) => ({ value, label: shown.words?.[value] ?? value })) };
  if (schema instanceof z.ZodBoolean) return { control: 'yesNo' };
  if (schema instanceof z.ZodNumber) return { control: 'number', min: schema.minValue, max: schema.maxValue, whole: schema.isInt };
  // Numbers, as many as wanted (the stock aging limits): typed with commas
  if (schema instanceof z.ZodArray && schema.element instanceof z.ZodNumber) return { control: 'numberList' };
  // Fixed choices, as many as wanted (the fields an item variant copies): the schema's, in words
  if (schema instanceof z.ZodArray && schema.element instanceof z.ZodEnum) {
    return { control: 'multiPick', choices: (schema.element.options as string[]).map((value) => ({ value, label: shown.words?.[value] ?? value })) };
  }
  if (schema instanceof z.ZodArray) return { control: 'multiPick' };
  return { control: 'text', nullable };
};

/**
 * The System Settings screen, over SettingsService: each setting's value for all companies, a company or a plant, its
 * default and the control its schema calls for. Saving goes through SettingsService.set, which checks the value
 * against the setting's own schema and where it may be set, and records the audit (SETTING, from and to). Clearing takes
 * off the value set at this level, so the wider level or the default reads again. Rights:
 * settings_read to see and settings_manage to change, each for the level asked.
 */
@CompatController('inventory/system-settings')
export class CompatSystemSettingsController {
  constructor(private readonly db: DbService, private readonly settings: SettingsService) {}

  /** The ids sent, as platform ids of real rows (SettingsService then refuses a plant of another company) */
  private async levelOf(ctx: Ctx, companyId: unknown, plantId: unknown): Promise<Level> {
    const plant = plantId ? await platformId(ctx.tx, plants, plantId, NOT_FOUND) : null;
    const company = companyId ? await platformId(ctx.tx, companies, companyId, NOT_FOUND) : null;
    const [ofPlant] = plant ? await ctx.tx.select({ companyId: plants.companyId }).from(plants).where(eq(plants.id, plant)).limit(1) : [];
    if (plant && !ofPlant) throw new CompatError(404, NOT_FOUND);
    if (company && !(await ctx.tx.select({ id: companies.id }).from(companies).where(eq(companies.id, company)).limit(1)).length) throw new CompatError(404, NOT_FOUND);
    return { companyId: company ?? ofPlant?.companyId ?? null, plantId: plant };
  }

  /** Where this user may look: all companies, their active companies and plants */
  private async levels(ctx: Ctx, who: Principal) {
    const [cs, ps] = await Promise.all([
      ctx.tx.select({ id: companies.id, name: companies.name, status: companies.status }).from(companies).orderBy(asc(companies.code)),
      ctx.tx.select({ id: plants.id, companyId: plants.companyId, name: plants.name, status: plants.status }).from(plants).orderBy(asc(plants.code)),
    ]);
    const all = [
      { companyId: null, plantId: null, kind: 'tenant', label: 'All companies' },
      ...cs.filter((c) => c.status === 1).flatMap((c) => [
        { companyId: c.id, plantId: null, kind: 'company', label: c.name },
        ...ps.filter((p) => p.companyId === c.id && p.status === 1).map((p) => ({ companyId: c.id, plantId: p.id, kind: 'plant', label: `${c.name} › ${p.name}` })),
      ]),
    ];
    return all.filter((l) => mayRead(who, l));
  }

  /** The categories a multi-pick offers: the active ones, and an inactive one it holds */
  private async categoryChoices(ctx: Ctx, held: string[]) {
    const rows = await ctx.tx.select({ id: categories.id, name: categories.name, status: categories.status }).from(categories).orderBy(asc(categories.name));
    return rows.filter((c) => c.status === 1 || held.includes(c.id)).map((c) => ({ value: c.id, label: c.status === 1 ? c.name : `${c.name} (inactive)` }));
  }

  /** A multi-pick's ids are sent as the screen holds them: back to platform ids of real rows */
  private async sentValue(ctx: Ctx, key: string, value: unknown) {
    if (key !== FG_QC_SKIP_CATEGORIES || !Array.isArray(value)) return value;
    const ids = await platformIds(ctx.tx, categories, value, NOT_FOUND);
    const found = ids.length ? await ctx.tx.select({ id: categories.id }).from(categories).where(inArray(categories.id, ids)) : [];
    if (found.length !== new Set(ids).size) throw new CompatError(404, NOT_FOUND);
    return ids;
  }

  /** A master list's choices: its active ones, and the value held when the list no longer has it active */
  private async masterChoices(ctx: Ctx, master: { list: MasterList; none?: string }, held: unknown) {
    const active = await master.list(ctx);
    const kept = typeof held === 'string' && held && !active.some((t) => t.value === held)
      ? [{ value: held, label: `${(await master.list(ctx, { all: true })).find((t) => t.value === held)?.label ?? held} (inactive)` }] : [];
    return { control: 'choice', choices: [...(master.none ? [{ value: '', label: master.none }] : []), ...active.map(({ value, label }) => ({ value, label })), ...kept], nullable: !!master.none };
  }

  private async row(ctx: Ctx, who: Principal, def: SettingDefinition, at: Level) {
    const shown = SHOWN[def.key];
    const { value, from } = await this.settings.get(ctx, def.key, { companyId: at.companyId, plantId: at.plantId });
    const scopes = shown.wholeBusiness ? (['tenant'] as SettingScope[]) : def.scopes;
    const setHere = scopes.includes(kindOf(at));
    const control = FROM_MASTER[def.key] ? await this.masterChoices(ctx, FROM_MASTER[def.key], value) : controlOf(def, shown);
    return {
      key: def.key, label: def.label, group: shown.group, value, default: def.default, from, scopes, ...control,
      ...(def.key === FG_QC_SKIP_CATEGORIES ? { choices: await this.categoryChoices(ctx, value as string[]) } : {}),
      canChange: setHere && mayManage(who, at),
      clearable: setHere && from === kindOf(at) && mayManage(who, at),
      setUnder: setHere ? null : scopes.map((s) => WHERE[s]).join(' or '),
      notYetActedOn: !!shown.notYetActedOn,
    };
  }

  private shownDefinitions() {
    const defs = new Map(this.settings.definitions().map((d) => [d.key, d]));
    return Object.keys(SHOWN).map((key) => defs.get(key)).filter((d): d is SettingDefinition => !!d);
  }

  /** ?companyId or ?plantId, or ?level=tenant for all companies; none of them: the first company the user may see */
  @Get()
  @RequirePermission(READ)
  async list(@Auth() who: Principal, @Query('companyId') companyId?: string, @Query('plantId') plantId?: string, @Query('level') level?: string) {
    return oldOk('System settings', await read(this.db, who, async (ctx) => {
      const levels = await this.levels(ctx, who);
      const asked = companyId || plantId || level === 'tenant';
      const at = asked ? await this.levelOf(ctx, companyId, plantId) : levels.find((l) => l.kind === 'company') ?? levels[0];
      if (!at || !mayRead(who, at)) throw noRight('see the settings', at ?? { companyId: null, plantId: null }, READ);
      const here = levels.find((l) => l.companyId === at.companyId && l.plantId === at.plantId);
      if (!here) throw new CompatError(404, NOT_FOUND);
      const settings = [];
      for (const def of this.shownDefinitions()) settings.push(await this.row(ctx, who, def, at));
      return mongoIds({ levels, level: here, mayChange: mayManage(who, at), settings });
    }));
  }

  /** One setting saved for all companies (no ids), a company or a plant; the answer is its row as it now stands */
  @Put(':key')
  @RequirePermission(MANAGE)
  async save(@Auth() who: Principal, @Param('key') key: string, @Body() body: Record<string, unknown>) {
    return oldOk('Setting saved', await run(this.db, who, async (ctx) => {
      const def = SHOWN[key] && this.shownDefinitions().find((d) => d.key === key);
      if (!def) throw new CompatError(404, 'That setting is not changed on this screen');
      const at = await this.levelOf(ctx, body?.companyId, body?.plantId);
      if (!mayManage(who, at)) throw noRight('change the settings', at, MANAGE);
      const sent = await this.sentValue(ctx, key, body?.value);
      // A master list's code: one of its active ones
      const master = FROM_MASTER[key];
      if (master && typeof sent === 'string' && sent && !(await master.list(ctx)).some((t) => t.value === sent)) {
        throw new CompatError(422, `"${sent}" is not an active choice of its Master › Reasons list: choose one from the list`);
      }
      await this.settings.set(ctx, key, sent, { companyId: at.companyId, plantId: at.plantId });
      return mongoIds(await this.row(ctx, who, def, at));
    }));
  }

  /** ?companyId, plantId: the value set at that level taken off */
  @Delete(':key')
  @RequirePermission(MANAGE)
  async clear(@Auth() who: Principal, @Param('key') key: string, @Query('companyId') companyId?: string, @Query('plantId') plantId?: string) {
    return oldOk('Setting back to the default', await run(this.db, who, async (ctx) => {
      const def = SHOWN[key] && this.shownDefinitions().find((d) => d.key === key);
      if (!def) throw new CompatError(404, 'That setting is not changed on this screen');
      const at = await this.levelOf(ctx, companyId, plantId);
      if (!mayManage(who, at)) throw noRight('change the settings', at, MANAGE);
      await this.settings.clear(ctx, key, { companyId: at.companyId, plantId: at.plantId });
      return mongoIds(await this.row(ctx, who, def, at));
    }));
  }
}
