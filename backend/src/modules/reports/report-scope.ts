import { AnyColumn, SQL, sql } from 'drizzle-orm';
import { Principal, scopesFor } from '../../core/authz/authz';

/** Where a report may look: every company, or these companies (all their plants) and plants */
export type ReportScope = 'all' | { companyIds: string[]; plantIds: string[] };

/** The companies and plants where the user holds any of these rights (a report readable with any of them) */
export const scopeOfAny = (who: Principal, rights: string[]): ReportScope => {
  const scopes = rights.map((r) => scopesFor(who, r));
  if (scopes.includes('all')) return 'all';
  const held = scopes as { companyIds: string[]; plantIds: string[] }[];
  return { companyIds: [...new Set(held.flatMap((s) => s.companyIds))], plantIds: [...new Set(held.flatMap((s) => s.plantIds))] };
};

/** A row of this company and plant is in the scope (undefined: no filter needed) */
export const inScope = (scope: ReportScope, companyId: AnyColumn | SQL, plantId: AnyColumn | SQL): SQL | undefined => {
  if (scope === 'all') return undefined;
  const parts = [
    ...(scope.companyIds.length ? [sql`${companyId} in ${scope.companyIds}`] : []),
    ...(scope.plantIds.length ? [sql`${plantId} in ${scope.plantIds}`] : []),
  ];
  return parts.length ? sql`(${sql.join(parts, sql` or `)})` : sql`false`;
};

/** Is one document (its company and plant) in the scope? */
export const covers = (scope: ReportScope, companyId: string, plantId: string | null): boolean =>
  scope === 'all' || scope.companyIds.includes(companyId) || (!!plantId && scope.plantIds.includes(plantId));
