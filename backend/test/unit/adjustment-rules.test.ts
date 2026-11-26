/**
 * Stock adjustment and count rules (no database): types, reasons and the signs they allow, line values, the count
 * difference at count time, and no double correction.
 */
import { describe, expect, test } from 'vitest';
import { adjustmentReasonOf, adjustmentTypeOf, bookAtCount, checkSigns, countDifference, CountedLine, countTypeOf, finalCount, lineValue, otherCorrections } from '../../src/modules/stock/domain/adjustment-rules';

describe('adjustments', () => {
  test('types and reasons as the current app; a stock count adjustment only from its count', () => {
    expect(adjustmentTypeOf(undefined)).toBe('correction');
    expect(adjustmentTypeOf('write_off')).toBe('write_off');
    expect(() => adjustmentTypeOf('audit')).toThrow('A stock count adjustment is made by its stock count, not by hand');
    expect(adjustmentTypeOf('audit', true)).toBe('audit');
    expect(() => adjustmentTypeOf('theft')).toThrow('The adjustment type is one of: increase, decrease, write_off, correction, opening');
    expect(() => adjustmentReasonOf(undefined, ['damaged', 'lost', 'found', 'expired', 'correction', 'opening', 'transfer', 'audit', 'other'])).toThrow('Why is the stock adjusted? (reason: damaged, lost, found, expired, correction, opening, transfer, audit, other)');
    expect(adjustmentReasonOf('damaged', ['damaged', 'lost', 'found', 'expired', 'correction', 'opening', 'transfer', 'audit', 'other'])).toBe('damaged');
    expect(countTypeOf(undefined)).toBe('full');
    expect(() => countTypeOf('yearly')).toThrow('The count type is one of: full, partial, cycle, spot');
  });

  test('increase / opening only add, decrease / write-off only remove, a correction either', () => {
    const lines = [{ itemName: 'Art Card', quantity: 100 }, { itemName: 'Cyan', quantity: -2 }];
    expect(() => checkSigns('increase', lines)).toThrow('An increase adjustment can only add stock: Cyan (-2). Use a correction to add on some lines and remove on others.');
    expect(() => checkSigns('write_off', lines)).toThrow('A write off adjustment can only remove stock: Art Card (100).');
    expect(() => checkSigns('correction', lines)).not.toThrow();
    expect(() => checkSigns('audit', lines)).not.toThrow();
    expect(() => checkSigns('opening', [{ itemName: 'Art Card', quantity: 100 }])).not.toThrow();
  });

  test('a line is worth |quantity| × rate, in rupees and paise', () => {
    expect(lineValue(-600, 4)).toBe(2400);
    expect(lineValue(3, 10.3333)).toBe(31);
    expect(lineValue(7, 0.125)).toBe(0.88);
  });
});

describe('counts', () => {
  const at = (h: number) => new Date(Date.UTC(2026, 9, 30, h));
  const line = (o: Partial<CountedLine>): CountedLine => ({ counted: null, bookAtCount: null, countedAt: null, recounted: null, bookAtRecount: null, recountedAt: null, ...o });

  test('the difference is counted − book AT THE COUNT; the recount (and its book quantity) wins; uncounted: none', () => {
    // 90 in the books at the count, 100 counted, then 5 issued: +10 (the shelf ends at 95)
    const counted = line({ counted: 100, bookAtCount: 90, countedAt: at(9) });
    expect([finalCount(counted), bookAtCount(counted), countDifference(counted, 0)]).toEqual([100, 90, 10]);
    const recounted = line({ counted: 100, bookAtCount: 90, countedAt: at(9), recounted: 97, bookAtRecount: 85, recountedAt: at(11) });
    expect([finalCount(recounted), bookAtCount(recounted), countDifference(recounted, 0)]).toEqual([97, 85, 12]);
    expect(countDifference(line({}), 0)).toBe(0);
    expect(countDifference(line({ counted: 4.1235, bookAtCount: 4, countedAt: at(9) }), 3)).toBe(0.124);
  });

  test('another count\'s adjustment posted after this count corrected it already; one not posted yet holds it back; cancelled ones count for nothing', () => {
    const l = line({ counted: 100, bookAtCount: 90, countedAt: at(9) });
    const others = [
      { number: 'ADJ-2026-0001', countNumber: 'AUD-2026-0001', status: 'posted', postedAt: at(8) },
      { number: 'ADJ-2026-0002', countNumber: 'AUD-2026-0002', status: 'posted', postedAt: at(10) },
      { number: 'ADJ-2026-0003', countNumber: 'AUD-2026-0003', status: 'pending_approval', postedAt: null },
      { number: 'ADJ-2026-0004', countNumber: 'AUD-2026-0004', status: 'cancelled', postedAt: null },
    ];
    expect(otherCorrections(l, others)).toEqual({ postedAfter: ['ADJ-2026-0002 of AUD-2026-0002'], waiting: ['ADJ-2026-0003 of AUD-2026-0003'] });
    // Recounted at 11: the one posted at 10 came before the count that is used
    expect(otherCorrections({ ...l, recounted: 95, bookAtRecount: 88, recountedAt: at(11) }, others).postedAfter).toEqual([]);
  });
});
