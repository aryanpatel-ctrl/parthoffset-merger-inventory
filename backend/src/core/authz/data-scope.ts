import { AnyColumn, SQL, sql } from 'drizzle-orm';
import { Principal, scopesFor } from './authz';

/**
 * Where a user may look (a list, a report, a document): every company, or these companies (all their plants) and
 * plants, from the rights they hold there (SAP: authorisation by organisation level)
 */
export type DataScope = 'all' | { companyIds: string[]; plantIds: string[] };

/** The companies and plants where the user holds any of these rights (a report readable with any of them) */
export const scopeOfAny = (who: Principal, rights: string[]): DataScope => {
  const scopes = rights.map((r) => scopesFor(who, r));
  if (scopes.includes('all')) return 'all';
  const held = scopes as { companyIds: string[]; plantIds: string[] }[];
  return { companyIds: [...new Set(held.flatMap((s) => s.companyIds))], plantIds: [...new Set(held.flatMap((s) => s.plantIds))] };
};

/** A row of this company and plant is in the scope (undefined: no filter needed) */
export const inScope = (scope: DataScope, companyId: AnyColumn | SQL, plantId: AnyColumn | SQL): SQL | undefined => {
  if (scope === 'all') return undefined;
  const parts = [
    ...(scope.companyIds.length ? [sql`${companyId} in ${scope.companyIds}`] : []),
    ...(scope.plantIds.length ? [sql`${plantId} in ${scope.plantIds}`] : []),
  ];
  return parts.length ? sql`(${sql.join(parts, sql` or `)})` : sql`false`;
};

/** Is one document (its company and plant) in the scope? */
export const covers = (scope: DataScope, companyId: string, plantId: string | null): boolean =>
  scope === 'all' || scope.companyIds.includes(companyId) || (!!plantId && scope.plantIds.includes(plantId));
