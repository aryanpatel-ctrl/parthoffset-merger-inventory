/**
 * The cross-cutting audit fixes of 2026-11-28 (pure rules): a change for all companies needs the right for the whole
 * tenant; an MR / PRQ approval rule takes one step; a step's right is on the catalogue; the Audit Logs action filter
 * covers what the list shows under that word; the home page's "due soon" words; the upload limit; the health check's
 * local call; the screens' page for a report asked once.
 */
import { describe, expect, test } from 'vitest';
import { platformAction } from '../../src/compat/admin/admin-shapes';
import { oldPagingOf } from '../../src/compat/compat-shapes';
import { assertHoldsAt } from '../../src/core/authz/grants';
import { assertDecidable } from '../../src/core/workflow/rules';
import { uploadOptions } from '../../src/integration/files/files.service';
import { dueSoonWords, HOME_CARDS } from '../../src/modules/dashboard/domain/dashboard-rules';
import { isLocalCall } from '../../src/modules/health/health.controller';
import { actionFilter } from '../../src/modules/users/domain/audit-views';
import { stepRight } from '../../src/modules/users/domain/step-rights';

const refusal = (work: () => unknown) => { try { work(); return null; } catch (e) { return (e as Error).message; } };
const CO = '11111111-1111-4111-8111-111111111111';
const PLANT = '22222222-2222-4222-8222-222222222222';

describe('a change for all companies needs the right for the whole tenant (BACKEND-SHARED-01)', () => {
  const plantOnly = { grants: [{ permission: 'settings_manage', companyId: CO, plantId: PLANT }] };
  const tenant = { grants: [{ permission: 'settings_manage', companyId: null, plantId: null }] };
  test('a plant\'s grant reaches its plant, not its company, not the tenant', () => {
    expect(refusal(() => assertHoldsAt(plantOnly, 'settings_manage', { companyId: CO, plantId: PLANT }, 'change this setting'))).toBeNull();
    expect(refusal(() => assertHoldsAt(plantOnly, 'settings_manage', { companyId: CO, plantId: null }, 'change this setting'))).toBe('You do not have the right to change this setting for this company / plant (settings_manage)');
    expect(refusal(() => assertHoldsAt(plantOnly, 'settings_manage', { companyId: null, plantId: null }, 'change this setting'))).toBe('You do not have the right to change this setting for all companies (settings_manage)');
  });
  test('the tenant\'s grant and every right (*) reach everywhere', () => {
    expect(refusal(() => assertHoldsAt(tenant, 'settings_manage', { companyId: null, plantId: null }, 'x'))).toBeNull();
    expect(refusal(() => assertHoldsAt({ grants: [{ permission: '*', companyId: null, plantId: null }] }, 'workflow_manage', { companyId: CO, plantId: null }, 'x'))).toBeNull();
  });
});

describe('approval rules, the same checks on both route families (BACKEND-SHARED-02)', () => {
  test('an MR or PRQ rule takes one step; other types more', () => {
    const two = [{ label: 'A', permission: 'materialRequisition_approve' }, { label: 'B', permission: 'materialRequisition_approve' }];
    expect(refusal(() => assertDecidable('MR', two))).toBe('An MR takes one approval step: the MR screens can\'t decide a second one, so MRs would stay waiting');
    expect(refusal(() => assertDecidable('PRQ', two))).not.toBeNull();
    expect(refusal(() => assertDecidable('MR', two.slice(0, 1)))).toBeNull();
    expect(refusal(() => assertDecidable('PO', two))).toBeNull();
  });
  test('a step\'s right is on the catalogue and not an "_own" right', () => {
    expect([stepRight('purchaseOrder_approve'), stepRight('po_aprove'), stepRight('materialRequisition_approve_own')]).toEqual([true, false, false]);
  });
});

describe('the Audit Logs action filter (BACKEND-SHARED-03)', () => {
  test('the screen\'s word as every platform action the list shows under it', () => {
    expect(platformAction('UPDATE')).toEqual(['update', 'transition', 'impersonate']);
    expect(platformAction('create')).toEqual(['create']);
    expect(platformAction('EVENT')).toEqual(['event']);
    expect(platformAction('PRINT')).toEqual(['print']);
    expect(platformAction('All Actions')).toBeUndefined();
  });
  test('the platform filter takes every action a change records, one or several', () => {
    expect(actionFilter(['update', 'transition'])).toEqual(['update', 'transition']);
    expect(actionFilter('event,print')).toEqual(['event', 'print']);
    expect(actionFilter('all')).toBeNull();
    expect(refusal(() => actionFilter('erase'))).toBe('The action is one of: create, update, transition, cancel, delete, impersonate, event, print');
  });
});

describe('the home page (BACKEND-SHARED-08)', () => {
  test('"due soon" says the setting\'s days', () => {
    expect(dueSoonWords(7)).toEqual({ title: 'Orders due in 7 days', hint: 'Not dispatched yet, due within 7 days' });
    expect(dueSoonWords(1)).toEqual({ title: 'Orders due in 1 day', hint: 'Not dispatched yet, due within 1 day' });
  });
  test('no card opens the removed Material Planning page', () => {
    expect(HOME_CARDS.filter((c) => c.path.includes('material-planning'))).toEqual([]);
    expect(HOME_CARDS.find((c) => c.key === 'lowStock')?.path).toBe('/admin/inventory/material-requisition?view=low');
  });
});

describe('uploads are read to FILE_MAX_MB only (BACKEND-SHARED-09)', () => {
  test('one byte over the limit, so a file just over it is refused in words', () => {
    expect(uploadOptions({ FILE_MAX_MB: 10 })).toEqual({ limits: { fileSize: 10 * 1024 * 1024 + 1 } });
    expect(uploadOptions({ FILE_MAX_MB: 0.5 }).limits.fileSize).toBe(524289);
  });
});

describe('the reports asked once at the screen\'s limit (BACKEND-SHARED-10)', () => {
  test('any limit up to the current app\'s largest', () => {
    expect(oldPagingOf({ page: '2', limit: '500' })).toEqual({ page: 2, limit: 500, offset: 500 });
    expect(oldPagingOf({})).toEqual({ page: 1, limit: 10, offset: 0 });
    expect(oldPagingOf({ limit: 10 ** 9 }).limit).toBe(100000);
  });
});

describe('the health check names the database only on the server itself (BACKEND-SHARED-19)', () => {
  test('a loopback call with no proxy in between', () => {
    expect([isLocalCall('127.0.0.1', undefined), isLocalCall('::1', undefined), isLocalCall('::ffff:127.0.0.1', undefined)]).toEqual([true, true, true]);
    expect([isLocalCall('127.0.0.1', '203.0.113.9'), isLocalCall('203.0.113.9', undefined), isLocalCall(undefined, undefined)]).toEqual([false, false, false]);
  });
});
