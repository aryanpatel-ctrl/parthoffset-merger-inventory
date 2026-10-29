import { Injectable } from '@nestjs/common';
import { sql } from 'drizzle-orm';
import { z } from 'zod';
import { DomainError } from '../../core/domain-error';
import { formatNumber, validatePattern } from '../../core/numbering/pattern';
import { SettingsService } from '../../core/settings/settings.service';
import { Ctx } from '../../db/db.service';

/**
 * Master codes (PAP00001, PARS0001 …): a running number per tenant and kind, with a pattern each tenant may set
 * (setting code_pattern.<kind>). Parth Offset keeps PARS0001 for suppliers; a new customer gets the neutral default.
 * A code given by hand (an import keeping its old codes) is skipped by the counter, never issued twice.
 */
const DATE_TOKEN = /\{(YYYY|YY|FY)\}/;

@Injectable()
export class MasterCodesService {
  constructor(private readonly settings: SettingsService) {}

  /** Define the pattern setting of one kind of master (called once by the module that owns the master) */
  defineKind(kind: string, label: string, defaultPattern: string): void {
    const schema = z.string().trim().min(1).max(40).refine((p) => {
      try { validatePattern(p); } catch { return false; }
      return !DATE_TOKEN.test(p);
    }, 'must have exactly one running number {#…} and no date parts');
    this.settings.define({ key: `code_pattern.${kind}`, label: `${label} code pattern`, schema, default: defaultPattern, scopes: ['tenant'] });
  }

  /**
   * The next free code of this kind. `taken(code)` says whether a code is already used (in the caller's table); the
   * counter moves on past codes given by hand.
   */
  async next(ctx: Ctx, kind: string, taken: (code: string) => Promise<boolean>): Promise<string> {
    const { value: pattern } = await this.settings.get<string>(ctx, `code_pattern.${kind}`);
    for (let attempt = 0; attempt < 1000; attempt += 1) {
      const res = await ctx.tx.execute<{ value: string }>(sql`
        insert into master_code_counters (tenant_id, kind, next_value) values (${ctx.tenantId}, ${kind}, 2)
        on conflict (tenant_id, kind) do update set next_value = master_code_counters.next_value + 1
        returning next_value - 1 as value`);
      const code = formatNumber(pattern, Number(res.rows[0].value), { year: 2000, month: 1 }, 4);
      if (!(await taken(code))) return code;
    }
    throw new DomainError(`No free ${kind} code: check the code pattern`, 409);
  }
}
