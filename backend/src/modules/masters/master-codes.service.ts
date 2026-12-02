import { Injectable } from '@nestjs/common';
import { sql } from 'drizzle-orm';
import { z } from 'zod';
import { DomainError } from '../../core/domain-error';
import { SettingsService } from '../../core/settings/settings.service';
import { Ctx } from '../../db/db.service';
import { formatNumber } from '../../core/numbering/pattern';
import { checkCodePattern, renderCode, sameNumberRegex } from './domain/code-patterns';

/**
 * Master codes (PAP00001, PARS0001 …): a running number per tenant and kind, with a pattern each tenant may set
 * (setting code_pattern.<kind>). Parth Offset keeps PARS0001 for suppliers; a new customer gets the neutral default.
 * A code given by hand (an import keeping its old codes) is skipped by the counter, never issued twice.
 * A kind may have named parts filled in from the record (products: {CAT}, the category's code, as in P00001BO).
 */
type Taken = (code: string, sameNumber: string) => Promise<boolean>;

/** One kind of master code as the Number Series screen shows it */
export interface MasterCodeKind { kind: string; label: string; pattern: string; defaultPattern: string; own: boolean; parts: readonly string[]; next: string }

@Injectable()
export class MasterCodesService {
  private readonly parts = new Map<string, readonly string[]>();
  private readonly kinds = new Map<string, { label: string; defaultPattern: string; schema: z.ZodType<string> }>();

  constructor(private readonly settings: SettingsService) {}

  /** Define the pattern setting of one kind of master (called once by the module that owns the master) */
  defineKind(kind: string, label: string, defaultPattern: string, parts: readonly string[] = []): void {
    const extra = parts.length ? `; it may have ${parts.map((p) => `{${p}}`).join(', ')}` : '';
    const schema = z.string().trim().min(1).max(40).refine((p) => {
      try { checkCodePattern(p, parts); } catch { return false; }
      return true;
    }, `must have exactly one running number {#…} and no date parts${extra}`);
    this.settings.define({ key: `code_pattern.${kind}`, label: `${label} code pattern`, schema, default: defaultPattern, scopes: ['tenant'] });
    this.parts.set(kind, parts);
    this.kinds.set(kind, { label, defaultPattern, schema });
  }

  private kindOf(kind: string) {
    const k = this.kinds.get(kind);
    if (!k) throw new DomainError(`No master code ${kind}`, 404);
    return k;
  }

  /**
   * The code the next record of this kind gets with this pattern (none: the one in force), by the counter alone (a
   * code given by hand is skipped on save); a part such as {CAT} stays shown as the part. A pattern it refuses: 422
   */
  async preview(ctx: Ctx, kind: string, pattern?: string): Promise<string> {
    const k = this.kindOf(kind);
    const tried = pattern === undefined ? (await this.settings.get<string>(ctx, `code_pattern.${kind}`)).value : pattern;
    const parsed = k.schema.safeParse(tried);
    if (!parsed.success) throw new DomainError(`${k.label} code pattern: ${parsed.error.issues.map((i) => i.message).join('; ')}`, 422);
    const res = await ctx.tx.execute<{ value: string }>(sql`select next_value as value from master_code_counters where kind = ${kind}`);
    const value = res.rows.length ? Number(res.rows[0].value) : 1;
    return formatNumber(parsed.data, value, { year: 2000, month: 1 }, 4);
  }

  /** Every kind with its pattern in force, its default, whether the factory set its own, and the next code */
  async list(ctx: Ctx): Promise<MasterCodeKind[]> {
    const out: MasterCodeKind[] = [];
    for (const [kind, k] of this.kinds) {
      const got = await this.settings.get<string>(ctx, `code_pattern.${kind}`);
      out.push({ kind, label: k.label, pattern: got.value, defaultPattern: k.defaultPattern, own: got.from !== 'default', parts: this.parts.get(kind) ?? [], next: await this.preview(ctx, kind) });
    }
    return out;
  }

  /**
   * The next free code of this kind. `taken(code, sameNumber)` says whether a code is already used (in the caller's
   * table); `sameNumber` is a regular expression for every code with the same running number (whatever its parts),
   * for kinds with parts. The counter moves on past codes given by hand.
   */
  async next(ctx: Ctx, kind: string, taken: Taken, parts: Record<string, string> = {}): Promise<string> {
    const { value: pattern } = await this.settings.get<string>(ctx, `code_pattern.${kind}`);
    for (let attempt = 0; attempt < 1000; attempt += 1) {
      const res = await ctx.tx.execute<{ value: string }>(sql`
        insert into master_code_counters (tenant_id, kind, next_value) values (${ctx.tenantId}, ${kind}, 2)
        on conflict (tenant_id, kind) do update set next_value = master_code_counters.next_value + 1
        returning next_value - 1 as value`);
      const value = Number(res.rows[0].value);
      if (!(await taken(renderCode(pattern, value, parts), sameNumberRegex(pattern, value, this.parts.get(kind))))) return renderCode(pattern, value, parts);
    }
    throw new DomainError(`No free ${kind} code: check the code pattern`, 409);
  }

  /** The code the next record of this kind would get now, for the new-record form (nothing is taken: saving may give another) */
  async peek(ctx: Ctx, kind: string, taken: Taken, parts: Record<string, string> = {}): Promise<string> {
    const { value: pattern } = await this.settings.get<string>(ctx, `code_pattern.${kind}`);
    const res = await ctx.tx.execute<{ value: string }>(sql`select next_value as value from master_code_counters where kind = ${kind}`);
    let value = res.rows.length ? Number(res.rows[0].value) : 1;
    for (let attempt = 0; attempt < 1000; attempt += 1, value += 1) {
      if (!(await taken(renderCode(pattern, value, parts), sameNumberRegex(pattern, value, this.parts.get(kind))))) return renderCode(pattern, value, parts);
    }
    throw new DomainError(`No free ${kind} code: check the code pattern`, 409);
  }
}
