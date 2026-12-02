import { DomainError } from '../domain-error';
import { ALL, Grant, Principal } from './authz';

/**
 * Comparing rights (domain: no database): whether one person's rights reach as far as another's. Used wherever a
 * person could hand over more than they hold: giving a role, adding rights to a role, setting someone's password or
 * email, acting as someone (impersonation). Old rule of the current app (review of 2026-10-29), with the
 * organisation levels: "you can't give rights you don't have yourself", there.
 */
/** The name the all-rights role is made with (and shown by); the role is told by its all_rights flag, never this name */
export const SUPER_ADMIN_ROLE = 'Super Admin';

/**
 * A role name that reads as the Super Admin's (spaces and case aside): only a Super Admin may give a role such a name,
 * and a role made with it is the all-rights role
 */
export const isSuperAdminName = (name: string): boolean => name.toLowerCase().replace(/\s+/g, '') === 'superadmin';

export interface Scope {
  companyId: string | null;
  plantId: string | null;
}

/**
 * Does a grant at `outer` reach everywhere a grant at `inner` does? Tenant-wide reaches all; a company reaches itself
 * and its plants; a plant only itself. (A plant scope always carries its company.)
 */
export const scopeCovers = (outer: Scope, inner: Scope): boolean => {
  if (!outer.companyId && !outer.plantId) return true;
  if (outer.plantId) return inner.plantId === outer.plantId;
  return inner.companyId === outer.companyId;
};

/** Does this person hold `permission` everywhere `scope` reaches? ('*' holds them all) */
export const holdsAt = (who: Pick<Principal, 'grants'>, permission: string, scope: Scope): boolean => who.grants
  .some((g) => (g.permission === permission || g.permission === ALL) && scopeCovers(g, scope));

/**
 * Refused unless this person holds `permission` everywhere `scope` reaches: a change for all companies (tenant-wide
 * settings, numbering, rules) needs the right for the whole tenant, as a plant's grant does not reach its company. A
 * plant scope carries its company
 */
export const assertHoldsAt = (who: Pick<Principal, 'grants'>, permission: string, scope: Scope, what: string): void => {
  if (!holdsAt(who, permission, scope)) {
    throw new DomainError(`You do not have the right to ${what} for ${scope.companyId || scope.plantId ? 'this company / plant' : 'all companies'} (${permission})`, 403);
  }
};

/** The grants of `target` that `who` does not hold as far (a Super Admin grant only by a Super Admin as wide) */
export const uncoveredGrants = (who: Pick<Principal, 'grants'>, target: Grant[]): Grant[] => target.filter((t) => (t.permission === ALL
  ? !who.grants.some((g) => g.permission === ALL && scopeCovers(g, t))
  : !holdsAt(who, t.permission, t)));

/** The grants a role gives at a scope (the all-rights role, the Super Admin: every right) */
export const roleGrants = (role: { allRights: boolean; permissions: string[] }, scope: Scope): Grant[] => (role.allRights ? [ALL] : role.permissions)
  .map((permission) => ({ permission, companyId: scope.companyId, plantId: scope.plantId }));

/** A person's own rights on top of their roles (the current app's extraPermissions and revokedPermissions) */
export interface UserRights {
  extraPermissions: string[];
  revokedPermissions: string[];
}

/**
 * A person's grants: their roles' grants less the revoked rights (taken from every role, at every scope), plus their
 * extra rights for the whole tenant, as the current app (roles + extra − revoked: a right both extra and revoked is
 * revoked). The Super Admin role's every right is never revoked (in the current app a Super Admin holds every right
 * whatever the lists say).
 */
export const withUserRights = (grants: Grant[], rights: UserRights): Grant[] => {
  const revoked = new Set(rights.revokedPermissions);
  return [
    ...grants.filter((g) => g.permission === ALL || !revoked.has(g.permission)),
    ...[...new Set(rights.extraPermissions)].filter((p) => !revoked.has(p)).map((permission) => ({ permission, companyId: null, plantId: null })),
  ];
};

/** "a, b, c and 4 more": the rights named in a refusal */
export const shortList = (list: string[], max = 5): string => {
  const names = [...new Set(list.map((p) => (p === ALL ? 'every right (Super Admin)' : p)))];
  return `${names.slice(0, max).join(', ')}${names.length > max ? ` and ${names.length - max} more` : ''}`;
};
