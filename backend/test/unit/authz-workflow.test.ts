/**
 * Authorisation by organisation level and approval-rule choice (pure rules, no database).
 */
import { describe, expect, test } from 'vitest';
import { ALL, can, scopesFor } from '../../src/core/authz/authz';
import { pickRule, RuleCandidate, validateBand, validateSteps } from '../../src/core/workflow/rules';

const C1 = 'company-1';
const C2 = 'company-2';
const P1 = 'plant-1'; // of C1
const P2 = 'plant-2'; // of C1

describe('authorisation by organisation level', () => {
  const tenantWide = { grants: [{ permission: 'mr_approve', companyId: null, plantId: null }] };
  const companyOnly = { grants: [{ permission: 'mr_approve', companyId: C1, plantId: null }] };
  const plantOnly = { grants: [{ permission: 'mr_approve', companyId: C1, plantId: P1 }] };
  const scopedSuperAdmin = { grants: [{ permission: ALL, companyId: C2, plantId: null }] };

  test('a tenant-wide grant covers every company and plant', () => {
    expect([can(tenantWide, 'mr_approve', { companyId: C2 }), can(tenantWide, 'mr_approve', { companyId: C1, plantId: P2 })]).toEqual([true, true]);
  });

  test('a company grant covers that company and all its plants, not another company', () => {
    expect([can(companyOnly, 'mr_approve', { companyId: C1 }), can(companyOnly, 'mr_approve', { companyId: C1, plantId: P2 }), can(companyOnly, 'mr_approve', { companyId: C2 })])
      .toEqual([true, true, false]);
  });

  test('a plant grant covers only that plant\'s documents, not company-level ones', () => {
    expect([can(plantOnly, 'mr_approve', { companyId: C1, plantId: P1 }), can(plantOnly, 'mr_approve', { companyId: C1, plantId: P2 }), can(plantOnly, 'mr_approve', { companyId: C1 })])
      .toEqual([true, false, false]);
  });

  test('another permission never counts; a scoped Super Admin holds everything only in its scope', () => {
    expect(can(tenantWide, 'po_approve', { companyId: C1 })).toBe(false);
    expect([can(scopedSuperAdmin, 'po_approve', { companyId: C2 }), can(scopedSuperAdmin, 'po_approve', { companyId: C1 })]).toEqual([true, false]);
    // A route check ("anywhere") passes for a scoped grant; the service then checks the document's own org
    expect(can(plantOnly, 'mr_approve')).toBe(true);
  });

  test('list scopes', () => {
    expect(scopesFor(tenantWide, 'mr_approve')).toBe('all');
    expect(scopesFor({ grants: [...companyOnly.grants, { permission: 'mr_approve', companyId: C2, plantId: P1 }] }, 'mr_approve')).toEqual({ companyIds: [C1], plantIds: [P1] });
    expect(scopesFor(plantOnly, 'po_approve')).toEqual({ companyIds: [], plantIds: [] });
  });
});

describe('approval rule choice', () => {
  const step = (label: string) => [{ label, permission: `${label}_perm` }];
  const rule = (id: string, scope: Partial<RuleCandidate>, at = '2026-10-01'): RuleCandidate => ({
    id, companyId: null, plantId: null, minAmount: null, maxAmount: null, steps: step(id), createdAt: new Date(at), ...scope,
  });
  const rules = [
    rule('tenant-any', {}),
    rule('tenant-big', { minAmount: 100000 }),
    rule('company-any', { companyId: C1 }),
    rule('plant-mid', { companyId: C1, plantId: P1, minAmount: 50000, maxAmount: 500000 }),
  ];
  const pick = (doc: { companyId: string; plantId?: string | null; amount: number | null }) => pickRule(rules, { plantId: null, ...doc })?.id;

  test('the most specific rule that matches: plant, then company, then tenant', () => {
    expect(pick({ companyId: C1, plantId: P1, amount: 60000 })).toBe('plant-mid');
    expect(pick({ companyId: C1, plantId: P1, amount: 10000 })).toBe('company-any'); // below the plant band
    expect(pick({ companyId: C1, plantId: P2, amount: 60000 })).toBe('company-any');
    expect(pick({ companyId: C2, amount: 250000 })).toBe('tenant-big'); // narrower band than tenant-any
    expect(pick({ companyId: C2, amount: 5000 })).toBe('tenant-any');
  });

  test('bands: min included, max excluded; a document without an amount only meets rules without a band', () => {
    expect(pick({ companyId: C1, plantId: P1, amount: 500000 })).toBe('company-any');
    expect(pick({ companyId: C1, plantId: P1, amount: 50000 })).toBe('plant-mid');
    expect(pick({ companyId: C2, amount: null })).toBe('tenant-any');
    expect(pickRule([rule('only-big', { minAmount: 1 })], { companyId: C2, plantId: null, amount: null })).toBeNull();
  });

  test('the newest rule wins a tie', () => {
    expect(pickRule([rule('old', {}, '2026-01-01'), rule('new', {}, '2026-06-01')], { companyId: C1, plantId: null, amount: 1 })?.id).toBe('new');
  });

  test('rules are checked when made', () => {
    expect(() => validateSteps([])).toThrow('1 to 10 steps');
    // S5b: no steps for a band with an upper amount (no approval below it)
    expect(validateSteps([], { bounded: true })).toEqual([]);
    expect(() => validateSteps([{ label: 'Head', permission: '' }])).toThrow('Step 1 needs a label and a permission');
    expect(() => validateBand(100, 100)).toThrow('upper amount must be above');
    expect(() => validateBand(-1, null)).toThrow('below 0');
  });
});
