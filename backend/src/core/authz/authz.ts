import { DomainError } from '../domain-error';

/**
 * Authorisation (domain: no database). A user holds permissions through roles; each role assignment is for the
 * whole tenant or limited to one company or one plant. A check names the permission and the organisation of the
 * document it is about; a grant counts when its scope covers that organisation.
 *   - tenant-wide grant: any company, any plant
 *   - company grant: that company's documents, at company level or at any of its plants
 *   - plant grant: only documents of that plant (not company-level documents)
 * The all-rights role (the Super Admin, told by its all_rights flag) holds every permission ('*') within its scope, as
 * in the current app.
 */
export const ALL = '*';

export interface Grant {
  permission: string;
  companyId: string | null;
  plantId: string | null;
}

/** Who is calling: set on every signed-in request */
export interface Principal {
  userId: string;
  tenantId: string;
  userName: string;
  name: string;
  roles: string[];
  /** Every permission held anywhere (for the screens); checks use the grants */
  permissions: string[];
  /** Super Admin for the whole tenant */
  superAdmin: boolean;
  grants: Grant[];
  /** The login session the request comes from (logout ends it) */
  sessionId?: string | null;
  /** An administrator acting as this user (impersonation): who */
  impersonatedBy?: { userId: string; userName: string; name: string } | null;
}

export interface OrgRef {
  companyId: string;
  plantId?: string | null;
}

const covers = (g: Grant, org?: OrgRef): boolean => {
  if (!org) return true;
  if (g.companyId && g.companyId !== org.companyId) return false;
  if (g.plantId && g.plantId !== (org.plantId ?? null)) return false;
  return true;
};

/** May this user do `permission` for a document of this company / plant? (no org: anywhere at all) */
export const can = (who: Pick<Principal, 'grants'>, permission: string, org?: OrgRef): boolean => who.grants
  .some((g) => (g.permission === permission || g.permission === ALL) && covers(g, org));

export const assertCan = (who: Pick<Principal, 'grants'>, permission: string, org?: OrgRef, what?: string): void => {
  if (!can(who, permission, org)) {
    throw new DomainError(`You do not have the right to ${what || permission}${org ? ' for this company / plant' : ''} (${permission})`, 403);
  }
};

/**
 * Where a user may do `permission`: 'all', or the companies and plants they may (for list filters: a company id
 * covers all its plants, a plant id only that plant)
 */
export const scopesFor = (who: Pick<Principal, 'grants'>, permission: string): 'all' | { companyIds: string[]; plantIds: string[] } => {
  const held = who.grants.filter((g) => g.permission === permission || g.permission === ALL);
  if (held.some((g) => !g.companyId && !g.plantId)) return 'all';
  return {
    companyIds: [...new Set(held.filter((g) => g.companyId && !g.plantId).map((g) => g.companyId as string))],
    plantIds: [...new Set(held.filter((g) => g.plantId).map((g) => g.plantId as string))],
  };
};
