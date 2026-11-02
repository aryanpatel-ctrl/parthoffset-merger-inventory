import { Injectable } from '@nestjs/common';
import { eq } from 'drizzle-orm';
import { z } from 'zod';
import { localToday } from '../../common/local-dates';
import { SettingDefinition, SettingsService } from '../../core/settings/settings.service';
import { Ctx } from '../../db/db.service';
import { companies, plants } from '../../db/schema';

/**
 * The manufacturing settings (spec, settings; M0g), per tenant, company or plant with these defaults. A plant follows
 * the manufacturing flow (release, issue to work in process, production entries, finished goods) only once it is
 * switched on and from its start date; a plant switched off keeps today's flow exactly (rule 9)
 */
export const MANUFACTURING = {
  enabled: 'manufacturing.enabled',
  startDate: 'manufacturing.start_date',
  inkShort: 'manufacturing.release.ink_short',
  overAllowance: 'manufacturing.waste.over_allowance',
  stepTolerancePct: 'manufacturing.step_tolerance_pct',
  fgOverReceiptPct: 'manufacturing.fg_over_receipt_pct',
  fgQcSkipCategories: 'manufacturing.fg_qc_skip_categories',
  consumablesRule: 'manufacturing.consumables_rule',
  shiftDay: 'manufacturing.shift_day',
} as const;

const ALL = ['tenant', 'company', 'plant'] as const;
const DAY = /^\d{4}-\d{2}-\d{2}$/;

export const MANUFACTURING_SETTINGS: SettingDefinition[] = [
  { key: MANUFACTURING.enabled, label: 'The plant follows the manufacturing flow (from its start date)', schema: z.boolean(), default: false, scopes: ['plant'] },
  { key: MANUFACTURING.startDate, label: 'The day the plant\'s new Job Cards follow the manufacturing flow', schema: z.string().regex(DAY).nullable(), default: null, scopes: ['plant'] },
  // Short paper always refuses the release
  { key: MANUFACTURING.inkShort, label: 'Inks and other materials short at release: warn (a reason to go on) or block', schema: z.enum(['warn', 'block']), default: 'warn', scopes: [...ALL] },
  // Decision 3: warn and ask a reason
  { key: MANUFACTURING.overAllowance, label: 'Waste above the allowance: warn (a reason), approve (a second person) or block', schema: z.enum(['warn', 'approve', 'block']), default: 'warn', scopes: [...ALL] },
  { key: MANUFACTURING.stepTolerancePct, label: 'How much an operation may take above what the step before gave (%)', schema: z.number().min(0).max(100), default: 0, scopes: [...ALL] },
  // The owner sets it: 0 until then (anything above the order needs a reason)
  { key: MANUFACTURING.fgOverReceiptPct, label: 'Finished goods received above the order before a reason is needed (%)', schema: z.number().min(0).max(100), default: 0, scopes: [...ALL] },
  // Decision 10: final QC per category, on for all at the start
  { key: MANUFACTURING.fgQcSkipCategories, label: 'The categories whose finished goods skip final QC (none: every category is checked)', schema: z.array(z.string().uuid()).max(500), default: [], scopes: [...ALL] },
  // Decision 9: inks and glue used = issued − returned, posted at close
  { key: MANUFACTURING.consumablesRule, label: 'Inks and glue used: at close (issued − returned) or weighed at each entry', schema: z.enum(['at_close', 'per_entry']), default: 'at_close', scopes: [...ALL] },
  // E7: a night shift's entries are reported on the day the shift started; postings keep their real moment
  { key: MANUFACTURING.shiftDay, label: 'The report day of a shift\'s entries: the day the shift started, or the calendar day', schema: z.enum(['shift_start', 'calendar_day']), default: 'shift_start', scopes: [...ALL] },
];

export interface ManufacturingSettings {
  enabled: boolean;
  startDate: string | null;
  inkShort: 'warn' | 'block';
  overAllowance: 'warn' | 'approve' | 'block';
  stepTolerancePct: number;
  fgOverReceiptPct: number;
  fgQcSkipCategories: string[];
  consumablesRule: 'at_close' | 'per_entry';
  shiftDay: 'shift_start' | 'calendar_day';
}

/** On for that day: switched on, with a start date, and the day on or after it */
export const manufacturingOn = (s: Pick<ManufacturingSettings, 'enabled' | 'startDate'>, day: string): boolean => s.enabled && !!s.startDate && day >= s.startDate;

/** The settings as a plant has them (its own, its company's, the tenant's, or the default) */
@Injectable()
export class ManufacturingSettingsService {
  constructor(private readonly settings: SettingsService) {}

  async of(ctx: Ctx, plantId: string): Promise<ManufacturingSettings> {
    const out: Record<string, unknown> = {};
    for (const [name, key] of Object.entries(MANUFACTURING)) out[name] = (await this.settings.get(ctx, key, { plantId })).value;
    return out as unknown as ManufacturingSettings;
  }

  /** Whether the plant follows the manufacturing flow on that day (rule 9: plants off keep today's flow) */
  async onFor(ctx: Ctx, plantId: string, day: string): Promise<boolean> {
    return manufacturingOn(await this.of(ctx, plantId), day);
  }

  /** Whether the plant follows it today (its company's day) */
  async onToday(ctx: Ctx, plantId: string): Promise<boolean> {
    const [p] = await ctx.tx.select({ timeZone: companies.timeZone }).from(plants).innerJoin(companies, eq(companies.id, plants.companyId)).where(eq(plants.id, plantId)).limit(1);
    return this.onFor(ctx, plantId, localToday(p?.timeZone ?? 'Asia/Kolkata'));
  }
}
