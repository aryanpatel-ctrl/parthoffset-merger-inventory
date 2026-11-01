/**
 * Stock rules (no database): posting dates in the company's time zone, movement and stock types, rounding.
 */
import { describe, expect, test } from 'vitest';
import { movementTypeOf, stockTypeOf } from '../../src/modules/inventory/domain/movement-types';
import { roundTo } from '../../src/common/numbers';
import { openPeriodFrom, postingMoment } from '../../src/modules/inventory/domain/posting-date';
import { endOfLocalDay, localToday } from '../../src/common/local-dates';

describe('posting dates', () => {
  const now = new Date('2026-10-30T20:00:00Z'); // 31 Oct 01:30 in India, still 30 Oct in UTC

  test('"today" is the company\'s local date', () => {
    expect(localToday('Asia/Kolkata', now)).toBe('2026-10-31');
    expect(localToday('UTC', now)).toBe('2026-10-30');
  });

  test('today: placed now; an earlier day: at the end of that day there (23:59:59.999 IST = 18:29:59.999 UTC)', () => {
    expect(postingMoment(undefined, 'Asia/Kolkata', now)).toEqual({ postingDate: '2026-10-31', moment: now });
    expect(postingMoment('2026-10-29', 'Asia/Kolkata', now).moment.toISOString()).toBe('2026-10-29T18:29:59.999Z');
    expect(endOfLocalDay('2026-03-08', 'America/New_York').toISOString()).toBe('2026-03-09T03:59:59.999Z'); // a daylight-saving day
  });

  test('a future date or a non-date is refused', () => {
    expect(() => postingMoment('2026-11-01', 'Asia/Kolkata', now)).toThrow("Stock can't be posted on a future date (2026-11-01)");
    expect(() => postingMoment('31-10-2026', 'Asia/Kolkata', now)).toThrow('Posting date is a date like');
  });

  test('open stock periods: this month and the months back the company keeps open; earlier is refused', () => {
    expect([openPeriodFrom('2026-10-31', 1), openPeriodFrom('2026-01-15', 1), openPeriodFrom('2026-03-31', 0), openPeriodFrom('2026-01-15', 12)]).toEqual(['2026-09-01', '2025-12-01', '2026-03-01', '2025-01-01']);
    expect(postingMoment('2026-09-01', 'Asia/Kolkata', now, '2026-09-01').postingDate).toBe('2026-09-01');
    expect(() => postingMoment('2026-08-31', 'Asia/Kolkata', now, '2026-09-01')).toThrow("Stock can't be posted on 2026-08-31: that stock period is closed (open from 2026-09-01)");
  });
});

describe('movement and stock types', () => {
  test('known codes only; unrestricted by default', () => {
    expect(movementTypeOf('receipt')).toMatchObject({ direction: 'in', needsRate: true, fromDocument: true, sap: '101' });
    expect(() => movementTypeOf('gift')).toThrow('Unknown movement type "gift"');
    expect([stockTypeOf(undefined), stockTypeOf('quality')]).toEqual(['unrestricted', 'quality']);
    expect(() => stockTypeOf('damaged')).toThrow('Stock type is one of');
  });

  test('rounding: half away from zero, also below zero', () => {
    expect([roundTo(2.5, 0), roundTo(-2.5, 0), roundTo(1.005, 2), roundTo(6.2399484, 3)]).toEqual([3, -3, 1.01, 6.24]);
  });
});
