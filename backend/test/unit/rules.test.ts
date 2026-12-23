/**
 * The pure rules of the core (no database): number patterns, the financial year, lifecycles, change diffs.
 */
import { describe, expect, test } from 'vitest';
import { diff } from '../../src/core/audit/diff';
import { defineLifecycle, nextStatus } from '../../src/core/documents/lifecycle';
import { formatNumber, localDate, periodKey, validatePattern } from '../../src/core/numbering/pattern';

describe('number patterns', () => {
  const oct = { year: 2026, month: 10 };
  test('tokens', () => {
    expect(formatNumber('OR-{#}', 58, oct, 4)).toBe('OR-58');
    expect(formatNumber('MR-{YYYY}-{####}', 11, oct, 4)).toBe('MR-2026-0011');
    expect(formatNumber('PO/{FY}/{#####}', 7, oct, 4)).toBe('PO/2026-27/00007');
    expect(formatNumber('INV{YY}{###}', 12345, oct, 4)).toBe('INV2612345'); // more digits than the width: kept
    // The company's code (ERPNext's abbreviation in a naming series): each company of a tenant its own series
    expect(formatNumber('PO-{CO}-{FY}-{####}', 1, oct, 4, 'PO2')).toBe('PO-PO2-2026-27-0001');
    expect(() => validatePattern('PO-{CO}-{####}')).not.toThrow();
  });

  test('the financial year turns on 1 April in the company\'s own time zone', () => {
    const lastMinute = localDate(new Date('2027-03-31T18:29:00Z'), 'Asia/Kolkata'); // 31 Mar 23:59 IST
    const firstMinute = localDate(new Date('2027-03-31T18:31:00Z'), 'Asia/Kolkata'); // 1 Apr 00:01 IST
    expect([periodKey('PO/{FY}/{#}', lastMinute, 4), periodKey('PO/{FY}/{#}', firstMinute, 4)]).toEqual(['FY2026', 'FY2027']);
    expect(formatNumber('PO/{FY}/{#}', 1, firstMinute, 4)).toBe('PO/2027-28/1');
    // The same instant is still 31 March in UTC
    expect(periodKey('PO/{FY}/{#}', localDate(new Date('2027-03-31T18:31:00Z'), 'UTC'), 4)).toBe('FY2026');
  });

  test('which counter: never reset, by calendar year, by financial year', () => {
    expect(periodKey('OR-{#}', { year: 2026, month: 2 }, 4)).toBe('');
    expect(periodKey('MR-{YYYY}-{####}', { year: 2026, month: 2 }, 4)).toBe('Y2026');
    expect(periodKey('PO/{FY}/{#}', { year: 2026, month: 2 }, 4)).toBe('FY2025');
  });

  test('a pattern needs exactly one running number and only known parts', () => {
    expect(() => validatePattern('OR-{YYYY}')).toThrow(/exactly one running number/);
    expect(() => validatePattern('OR-{#}-{##}')).toThrow(/exactly one running number/);
    expect(() => validatePattern('OR-{MM}-{#}')).toThrow(/Unknown part \{MM\}/);
    expect(() => validatePattern('OR-{FY}-{YYYY}-{#}')).toThrow(/either the financial year/);
    expect(() => validatePattern('MR-{YYYY}-{####}')).not.toThrow();
  });
});

describe('lifecycle', () => {
  const mr = defineLifecycle({
    initial: 'draft',
    closed: ['cancelled', 'closed'],
    actions: {
      submit: { from: ['draft'], to: 'pending_approval' },
      approve: { from: ['pending_approval'], to: 'approved' },
      cancel: { from: ['draft', 'pending_approval', 'approved'], to: 'cancelled', requiresReason: true },
      close: { from: ['approved'], to: 'closed' },
    },
  });

  test('allowed moves', () => {
    expect(nextStatus(mr, 'draft', 'submit', 'MR-1')).toBe('pending_approval');
    expect(nextStatus(mr, 'approved', 'cancel', 'MR-1', 'job dropped')).toBe('cancelled');
    // A reason says something: "no" is refused, as the current app
    expect(() => nextStatus(mr, 'approved', 'cancel', 'MR-1', ' no ')).toThrow('The reason to cancel MR-1 needs at least 5 characters');
  });

  test('refusals say why', () => {
    expect(() => nextStatus(mr, 'approved', 'submit', 'MR-2026-0012')).toThrow("Can't submit MR-2026-0012: it is approved");
    expect(() => nextStatus(mr, 'draft', 'cancel', 'MR-1')).toThrow('A reason is required to cancel MR-1');
    expect(() => nextStatus(mr, 'draft', 'fly', 'MR-1')).toThrow('Unknown action "fly"');
  });

  test('closed statuses must exist in the lifecycle', () => {
    expect(() => defineLifecycle({ initial: 'a', closed: ['z'], actions: { go: { from: ['a'], to: 'b' } } })).toThrow(/not reachable/);
  });
});

describe('change diff', () => {
  test('only the changed fields, objects compared by value whatever their key order', () => {
    expect(diff({ qty: 10, unit: 'Kg', spec: { gsm: 300, size: '23x36' } }, { qty: 12, unit: 'Kg', spec: { size: '23x36', gsm: 300 } }))
      .toEqual([{ field: 'qty', from: 10, to: 12 }]);
    expect(diff({ a: 1 }, { b: 2 })).toEqual([{ field: 'a', from: 1, to: null }, { field: 'b', from: null, to: 2 }]);
    expect(diff({ a: 1, b: 1 }, { a: 2, b: 2 }, ['b'])).toEqual([{ field: 'b', from: 1, to: 2 }]);
  });
});
