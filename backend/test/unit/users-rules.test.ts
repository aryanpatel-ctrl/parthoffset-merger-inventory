/**
 * Users admin rules without the database: comparing rights by organisation level (giving a role, impersonating,
 * setting a password), passwords, the lock-out's keys and words, user names.
 */
import { describe, expect, test } from 'vitest';
import { ALL, Grant } from '../../src/core/authz/authz';
import { holdsAt, isSuperAdminName, roleGrants, scopeCovers, shortList, uncoveredGrants, withUserRights } from '../../src/core/authz/grants';
import { attemptKey, lockoutMessage } from '../../src/modules/auth/domain/lockout';
import { checkNewPassword, generatePassword } from '../../src/modules/auth/domain/passwords';
import { personName, roleGrantsOf, suggestUserName, userEmailOf, userNameOf } from '../../src/modules/users/domain/user-rules';

const C1 = 'c1';
const C2 = 'c2';
const P1 = 'p1';
const P2 = 'p2';
const g = (permission: string, companyId: string | null = null, plantId: string | null = null): Grant => ({ permission, companyId, plantId });
const tenant = { companyId: null, plantId: null };

describe('scopes', () => {
  test('tenant-wide reaches all; a company itself and its plants; a plant only itself', () => {
    expect(scopeCovers(tenant, { companyId: C1, plantId: P1 })).toBe(true);
    expect(scopeCovers(tenant, tenant)).toBe(true);
    expect(scopeCovers({ companyId: C1, plantId: null }, { companyId: C1, plantId: P1 })).toBe(true);
    expect(scopeCovers({ companyId: C1, plantId: null }, { companyId: C1, plantId: null })).toBe(true);
    expect(scopeCovers({ companyId: C1, plantId: null }, { companyId: C2, plantId: P2 })).toBe(false);
    expect(scopeCovers({ companyId: C1, plantId: null }, tenant)).toBe(false);
    expect(scopeCovers({ companyId: C1, plantId: P1 }, { companyId: C1, plantId: P1 })).toBe(true);
    expect(scopeCovers({ companyId: C1, plantId: P1 }, { companyId: C1, plantId: null })).toBe(false);
    expect(scopeCovers({ companyId: C1, plantId: P1 }, { companyId: C1, plantId: 'p3' })).toBe(false);
  });

  test('holding a right as far: the right itself or every right, at a scope that reaches', () => {
    const who = { grants: [g('stock_read', C1), g('grn_qc', C1, P1)] };
    expect(holdsAt(who, 'stock_read', { companyId: C1, plantId: P1 })).toBe(true);
    expect(holdsAt(who, 'stock_read', tenant)).toBe(false);
    expect(holdsAt(who, 'grn_qc', { companyId: C1, plantId: null })).toBe(false);
    expect(holdsAt(who, 'grn_read', { companyId: C1, plantId: P1 })).toBe(false);
    expect(holdsAt({ grants: [g(ALL, C1)] }, 'anything_at_all', { companyId: C1, plantId: P2 })).toBe(true);
  });

  test("a target's rights the actor does not hold as far; Super Admin only by a Super Admin as wide", () => {
    const store = { grants: [g('stock_read', C1), g('grn_qc', C1)] };
    expect(uncoveredGrants(store, [g('stock_read', C1, P1), g('grn_qc', C1, P2)])).toEqual([]);
    expect(uncoveredGrants(store, [g('stock_read'), g('grn_qc', C2), g('rfq_read', C1)])).toEqual([g('stock_read'), g('grn_qc', C2), g('rfq_read', C1)]);
    expect(uncoveredGrants({ grants: [g(ALL, C1)] }, [g('rfq_read', C1, P1), g(ALL, C1, P1)])).toEqual([]);
    expect(uncoveredGrants({ grants: [g(ALL, C1)] }, [g(ALL)])).toEqual([g(ALL)]);
    // Holding every right one by one is not the Super Admin role
    expect(uncoveredGrants(store, [g(ALL, C1, P1)])).toEqual([g(ALL, C1, P1)]);
  });

  test('a role at a scope; the all-rights role is every right (its flag, never its name); the name in any spelling', () => {
    expect(roleGrants({ allRights: false, permissions: ['stock_read', 'grn_qc'] }, { companyId: C1, plantId: P1 })).toEqual([g('stock_read', C1, P1), g('grn_qc', C1, P1)]);
    expect(roleGrants({ allRights: true, permissions: ['stock_read'] }, tenant)).toEqual([g(ALL)]);
    expect(['Super Admin', 'super admin', 'SUPERADMIN', ' Super  Admin '].map(isSuperAdminName)).toEqual([true, true, true, true]);
    expect(['Super Admins', 'Admin', 'Super'].map(isSuperAdminName)).toEqual([false, false, false]);
    expect(shortList(['a', 'b', 'a', 'c', 'd', 'e', 'f', 'g'])).toBe('a, b, c, d, e and 2 more');
    expect(shortList([ALL])).toBe('every right (Super Admin)');
  });

  test("a person's own rights: the roles' less the revoked ones (every scope), plus the extra ones for the whole tenant; revoked wins; never the Super Admin's", () => {
    const roles = [g('stock_read', C1), g('stock_read', C1, P1), g('grn_qc', C1, P1)];
    expect(withUserRights(roles, { extraPermissions: [], revokedPermissions: [] })).toEqual(roles);
    expect(withUserRights(roles, { extraPermissions: ['rfq_read', 'rfq_read', 'grn_qc'], revokedPermissions: ['stock_read'] }))
      .toEqual([g('grn_qc', C1, P1), g('rfq_read'), g('grn_qc')]);
    expect(withUserRights(roles, { extraPermissions: ['rfq_read'], revokedPermissions: ['rfq_read', 'grn_qc'] })).toEqual([g('stock_read', C1), g('stock_read', C1, P1)]);
    expect(withUserRights([g(ALL)], { extraPermissions: [], revokedPermissions: ['stock_read', ALL] })).toEqual([g(ALL)]);
  });
});

describe('passwords', () => {
  test("the tenant's least length, at most 72 bytes (bcrypt reads no more), plain text, not only spaces", () => {
    expect(checkNewPassword('Secret#123', 8)).toBe('Secret#123');
    const refusal = (v: unknown, min = 8) => { try { checkNewPassword(v, min); return null; } catch (e) { return (e as Error).message; } };
    expect(refusal('')).toBe('The new password is required');
    expect(refusal(12345678)).toBe('The new password must be plain text');
    expect(refusal('        ')).toBe("The new password can't be only spaces");
    expect(refusal('Short1!')).toBe('The new password has at least 8 characters');
    expect(refusal('Short1!', 6)).toBeNull();
    expect(refusal('a'.repeat(72))).toBeNull();
    expect(refusal('a'.repeat(73))).toBe('The new password is at most 72 characters (fewer with letters outside English)');
    // 25 Gujarati letters are 75 bytes
    expect(refusal('ક'.repeat(25))).toBe('The new password is at most 72 characters (fewer with letters outside English)');
  });

  test('temporary passwords: 12 characters (or the length asked), every kind, no look-alikes, never the same', () => {
    const made = Array.from({ length: 200 }, () => generatePassword());
    for (const p of made) {
      expect(p).toHaveLength(12);
      expect(p).toMatch(/[A-Z]/);
      expect(p).toMatch(/[a-z]/);
      expect(p).toMatch(/[0-9]/);
      expect(p).toMatch(/[@#$%&*!]/);
      expect(p).not.toMatch(/[0O1lI]/);
    }
    expect(new Set(made).size).toBe(200);
    expect(generatePassword(20)).toHaveLength(20);
  });
});

describe('the lock-out', () => {
  test('counted per IP and user name as typed (case and spaces aside); words as the current app', () => {
    expect(attemptKey('::ffff:10.0.0.7', ' Ravi ')).toBe('::ffff:10.0.0.7|ravi');
    expect(attemptKey(null)).toBe('unknown|');
    expect(lockoutMessage('login', 15)).toBe('Too many login attempts, please try again after 15 minutes.');
    expect(lockoutMessage('password', 1)).toBe('Too many password checks, please try again after 1 minute.');
    expect(lockoutMessage('reset', 60)).toBe('Too many password reset attempts, please try again after 1 hour.');
    expect(lockoutMessage('reset', 120)).toBe('Too many password reset attempts, please try again after 2 hours.');
  });
});

describe('users', () => {
  test('user names: 3 to 50 of letters, digits, . _ - @; made from the name and designation as the current app', () => {
    expect(userNameOf(' ravi.store ')).toBe('ravi.store');
    expect(() => userNameOf('ra')).toThrow('A user name is 3 to 50 letters, digits, . _ - or @, without spaces ("ra")');
    expect(() => userNameOf('ravi kumar')).toThrow('without spaces');
    expect(() => userNameOf(42)).toThrow('("42")');
    expect(suggestUserName('Shubh Dave', 'Helper', 320)).toBe('shubhdave_helper320');
    expect(suggestUserName('Zoë  Müller', null, 7)).toBe('zoemuller_user007');
    expect(suggestUserName('???', '!!', 101)).toBe('user_user101');
    expect(userNameOf(suggestUserName('A'.repeat(80), 'B'.repeat(40), 999))).toHaveLength(49);
  });

  test('a name, an email (required, small letters), roles as { roleId, companyId?, plantId? }', () => {
    expect(personName('  Ravi   Kumar ')).toBe('Ravi Kumar');
    expect(() => personName('')).toThrow('A user needs a name');
    expect(userEmailOf(' Patelaryan2707+Ravi@Gmail.Com ')).toBe('patelaryan2707+ravi@gmail.com');
    expect(() => userEmailOf('')).toThrow('A user needs an email (their password links go to it)');
    expect(() => userEmailOf('ravi@')).toThrow('Not a valid email: ravi@');
    const id = '7b0e2f0c-1111-4222-8333-944455556666';
    expect(roleGrantsOf([{ roleId: id, plantId: id }, id])).toEqual([{ roleId: id, companyId: null, plantId: id }, { roleId: id, companyId: null, plantId: null }]);
    expect(() => roleGrantsOf('x')).toThrow('Roles are a list of { roleId, companyId?, plantId? }');
    expect(() => roleGrantsOf([{ roleId: 'nope' }])).toThrow('Not a valid role id: nope');
  });
});
