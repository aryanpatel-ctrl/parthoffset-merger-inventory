import { Injectable } from '@nestjs/common';
import { z } from 'zod';
import { SettingDefinition, SettingsService } from '../../core/settings/settings.service';
import { Ctx } from '../../db/db.service';

/**
 * The manufacturing settings (spec, settings; M0g), per tenant, company or plant with these defaults. Every Job Card
 * follows the one flow (release, issue to work in process, production entries, finished goods): no switch, no second flow
 */
export const MANUFACTURING = {
  overAllowance: 'manufacturing.waste.over_allowance',
  stepTolerancePct: 'manufacturing.step_tolerance_pct',
  fgOverReceiptPct: 'manufacturing.fg_over_receipt_pct',
  fgQcSkipCategories: 'manufacturing.fg_qc_skip_categories',
  consumablesRule: 'manufacturing.consumables_rule',
  shiftDay: 'manufacturing.shift_day',
  releaseNeedsRates: 'manufacturing.release_needs_rates',
} as const;

const ALL = ['tenant', 'company', 'plant'] as const;

export const MANUFACTURING_SETTINGS: SettingDefinition[] = [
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
  // A job's cost is its material at its rates: a material with no rate anywhere (its stock's value, a PO, the item) stops
  // its release, never counted as 0 (the blueprint: missing is not zero). Off: it only warns
  { key: MANUFACTURING.releaseNeedsRates, label: 'A job is released only when every material it uses has a known rate', schema: z.boolean(), default: true, scopes: [...ALL] },
];

export interface ManufacturingSettings {
  overAllowance: 'warn' | 'approve' | 'block';
  stepTolerancePct: number;
  fgOverReceiptPct: number;
  fgQcSkipCategories: string[];
  consumablesRule: 'at_close' | 'per_entry';
  shiftDay: 'shift_start' | 'calendar_day';
  releaseNeedsRates: boolean;
}

/** The settings as a plant has them (its own, its company's, the tenant's, or the default) */
@Injectable()
export class ManufacturingSettingsService {
  constructor(private readonly settings: SettingsService) {}

  async of(ctx: Ctx, plantId: string): Promise<ManufacturingSettings> {
    const out: Record<string, unknown> = {};
    for (const [name, key] of Object.entries(MANUFACTURING)) out[name] = (await this.settings.get(ctx, key, { plantId })).value;
    return out as unknown as ManufacturingSettings;
  }
}
