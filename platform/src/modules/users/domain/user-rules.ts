import { DomainError } from '../../../core/domain-error';
import { idOf, masterName } from '../../masters/domain/fields';
import { checkEmail } from '../../masters/domain/parties';
import { isKnownRight } from './permission-catalogue';

/** Users and roles: field checks (domain: no database) */

const USER_NAME = /^[A-Za-z0-9._@-]{3,50}$/;

/** A user name as typed: 3 to 50 letters, digits, . _ - or @, no spaces (the current app: 3 to 50 characters) */
export const userNameOf = (value: unknown): string => {
  const text = typeof value === 'string' ? value.trim() : '';
  if (!USER_NAME.test(text)) throw new DomainError(`A user name is 3 to 50 letters, digits, . _ - or @, without spaces ("${typeof value === 'string' ? value : String(value)}")`, 422);
  return text;
};

/**
 * The user name made for a user created without one, as the current app: name and designation run together, small
 * letters, and three digits (Shubh Dave, Helper → shubhdave_helper320)
 */
export const suggestUserName = (name: string, designation: string | null, digits: number): string => {
  const clean = (s: string) => s.toLowerCase().normalize('NFKD').replace(/[^a-z0-9]/g, '');
  const first = (clean(name) || 'user').slice(0, 30);
  const second = (clean(designation || '') || 'user').slice(0, 15);
  return `${first}_${second}${String(digits).padStart(3, '0')}`;
};

/** A person's name: trimmed, single spaces, 1 to 100 characters */
export const personName = (value: unknown): string => masterName(value, 'A user');

/** A user's email: required (password links go to it), one address, small letters */
export const userEmailOf = (value: unknown): string => {
  const email = checkEmail(value, 'email');
  if (!email) throw new DomainError('A user needs an email (their password links go to it)', 422);
  return email;
};

export interface RoleGrantInput {
  roleId: string;
  companyId: string | null;
  plantId: string | null;
}

/** The roles given with a new user: [{ roleId, companyId?, plantId? }] */
export const roleGrantsOf = (value: unknown): RoleGrantInput[] => {
  if (value === undefined || value === null) return [];
  if (!Array.isArray(value)) throw new DomainError('Roles are a list of { roleId, companyId?, plantId? }', 422);
  return value.map((v) => {
    const r = (v && typeof v === 'object' ? v : { roleId: v }) as { roleId?: unknown; companyId?: unknown; plantId?: unknown };
    return {
      roleId: idOf(r.roleId, 'role'),
      companyId: r.companyId ? idOf(r.companyId, 'company') : null,
      plantId: r.plantId ? idOf(r.plantId, 'plant') : null,
    };
  });
};

/** A role's (or a user's extra or revoked) rights as given: known rights only (never '*': that comes only with the Super Admin role), once each, sorted */
export const roleRightsOf = (value: unknown, what = "A role's rights"): string[] => {
  if (value === undefined || value === null) return [];
  if (!Array.isArray(value)) throw new DomainError(`${what} are a list of right names`, 422);
  const list = value.map((v) => (typeof v === 'string' ? v.trim() : v));
  if (list.includes('*')) throw new DomainError('Every right ("*") comes only with the role named Super Admin', 422);
  const unknown = list.filter((v) => typeof v !== 'string' || !isKnownRight(v));
  if (unknown.length) throw new DomainError(`Not a right the platform checks: ${unknown.map(String).join(', ')} (the list: GET /admin/permissions)`, 422);
  return [...new Set(list as string[])].sort();
};

/**
 * The right a user picker asks for (GET /admin/users/pick?right=artWork_update: the designers), or null for none: a
 * right the platform checks (never '*'), else refused (422)
 */
export const pickRightOf = (value: unknown): string | null => {
  if (value === undefined || value === null || (typeof value === 'string' && !value.trim())) return null;
  const right = typeof value === 'string' ? value.trim() : '';
  if (!right || !isKnownRight(right)) throw new DomainError(`Not a right the platform checks: ${String(value).slice(0, 100)} (the list: GET /admin/permissions)`, 422);
  return right;
};
