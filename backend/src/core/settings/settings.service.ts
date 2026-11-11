import { Injectable } from '@nestjs/common';
import { eq, sql } from 'drizzle-orm';
import { z } from 'zod';
import { Ctx } from '../../db/db.service';
import { plants } from '../../db/schema';
import { AuditService } from '../audit/audit.service';
import { DomainError } from '../domain-error';

export type SettingScope = 'tenant' | 'company' | 'plant';

export interface SettingDefinition<T = unknown> {
  key: string;
  label: string;
  schema: z.ZodType<T>;
  default: T;
  /** Where it may be set (the most specific set value wins when read) */
  scopes: SettingScope[];
}

/**
 * Settings (SAP: customizing; Dynamics 365: parameters). Each setting is defined once in code (its type, default and
 * where it may be set); a value set for a plant wins over its company's, which wins over the tenant's, which wins
 * over the default. Values are checked against the definition when set.
 */
@Injectable()
export class SettingsService {
  private readonly defs = new Map<string, SettingDefinition>();

  constructor(private readonly audit: AuditService) {}

  define<T>(def: SettingDefinition<T>): void {
    if (this.defs.has(def.key)) throw new Error(`Setting ${def.key} is defined twice`);
    def.schema.parse(def.default);
    this.defs.set(def.key, def as SettingDefinition);
  }

  /** Every setting as defined, for a screen that lists them */
  definitions(): SettingDefinition[] {
    return [...this.defs.values()];
  }

  private def(key: string): SettingDefinition {
    const def = this.defs.get(key);
    if (!def) throw new DomainError(`Unknown setting ${key}`, 404);
    return def;
  }

  /** The scope of a plant includes its company: a plant id alone is enough */
  private async scopeOf(ctx: Ctx, scope: { companyId?: string | null; plantId?: string | null }) {
    if (!scope.plantId) return { companyId: scope.companyId ?? null, plantId: null };
    const [plant] = await ctx.tx.select({ companyId: plants.companyId }).from(plants).where(eq(plants.id, scope.plantId)).limit(1);
    if (!plant) throw new DomainError('Plant not found', 404);
    if (scope.companyId && scope.companyId !== plant.companyId) throw new DomainError('That plant belongs to another company', 422);
    return { companyId: plant.companyId, plantId: scope.plantId };
  }

  async get<T = unknown>(ctx: Ctx, key: string, scope: { companyId?: string | null; plantId?: string | null } = {}): Promise<{ value: T; from: SettingScope | 'default' }> {
    const def = this.def(key);
    const { companyId, plantId } = await this.scopeOf(ctx, scope);
    const res = await ctx.tx.execute<{ value: unknown; company_id: string | null; plant_id: string | null }>(sql`
      select value, company_id, plant_id from settings
      where key = ${key}
        and (plant_id = ${plantId} or (plant_id is null and company_id = ${companyId}) or (plant_id is null and company_id is null))
      order by (plant_id is not null) desc, (company_id is not null) desc
      limit 1`);
    const row = res.rows[0];
    if (!row) return { value: def.default as T, from: 'default' };
    const parsed = def.schema.safeParse(row.value);
    // A stored value that no longer fits the definition (changed in code) falls back to the default
    if (!parsed.success) return { value: def.default as T, from: 'default' };
    return { value: parsed.data as T, from: row.plant_id ? 'plant' : row.company_id ? 'company' : 'tenant' };
  }

  /** The value set at exactly this level taken off, so the wider level or the default reads again; audited */
  async clear(ctx: Ctx, key: string, scope: { companyId?: string | null; plantId?: string | null } = {}): Promise<void> {
    this.def(key);
    const { companyId, plantId } = await this.scopeOf(ctx, scope);
    const before = await this.get(ctx, key, { companyId, plantId });
    const res = await ctx.tx.execute<{ id: string }>(sql`
      delete from settings where key = ${key}
        and coalesce(company_id, '00000000-0000-0000-0000-000000000000'::uuid) = coalesce(${companyId}::uuid, '00000000-0000-0000-0000-000000000000'::uuid)
        and coalesce(plant_id, '00000000-0000-0000-0000-000000000000'::uuid) = coalesce(${plantId}::uuid, '00000000-0000-0000-0000-000000000000'::uuid)
      returning id`);
    const after = await this.get(ctx, key, { companyId, plantId });
    if (res.rows[0]) await this.audit.record(ctx, { docType: 'SETTING', docId: res.rows[0].id, action: 'delete', changes: [{ field: key, from: before.value, to: after.value }] });
  }

  async set(ctx: Ctx, key: string, value: unknown, scope: { companyId?: string | null; plantId?: string | null } = {}): Promise<void> {
    const def = this.def(key);
    const { companyId, plantId } = await this.scopeOf(ctx, scope);
    const level: SettingScope = plantId ? 'plant' : companyId ? 'company' : 'tenant';
    if (!def.scopes.includes(level)) throw new DomainError(`${def.label} can't be set for a ${level} (only: ${def.scopes.join(', ')})`, 422);
    const parsed = def.schema.safeParse(value);
    if (!parsed.success) throw new DomainError(`${def.label}: ${parsed.error.issues.map((i) => i.message).join('; ')}`, 422);
    const before = await this.get(ctx, key, { companyId, plantId });
    const res = await ctx.tx.execute<{ id: string }>(sql`
      insert into settings (tenant_id, company_id, plant_id, key, value, updated_by)
      values (${ctx.tenantId}, ${companyId}, ${plantId}, ${key}, ${JSON.stringify(parsed.data)}::jsonb, ${ctx.userId})
      on conflict (tenant_id, (coalesce(company_id, '00000000-0000-0000-0000-000000000000'::uuid)), (coalesce(plant_id, '00000000-0000-0000-0000-000000000000'::uuid)), key)
      do update set value = excluded.value, updated_by = excluded.updated_by, updated_at = now()
      returning id`);
    await this.audit.record(ctx, { docType: 'SETTING', docId: res.rows[0].id, action: 'update', changes: [{ field: key, from: before.value, to: parsed.data }] });
  }
}
