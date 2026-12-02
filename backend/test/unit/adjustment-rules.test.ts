/**
 * Stock adjustment and count rules (no database): types, reasons and the signs they allow, line values, the count
 * difference at count time, and no double correction.
 */
import { describe, expect, test } from 'vitest';
import { adjustmentReasonOf, adjustmentTypeOf, bookAtCount, checkSigns, countDifference, CountedLine, countTypeOf, finalCount, lineValue, otherCorrections, purposeOfType, typeOfPurpose } from '../../src/modules/stock/domain/adjustment-rules';

describe('adjustments', () => {
  test('a Stock Reconciliation\'s purposes (ERPNext, 0232) and reasons; increases and decreases are Stock Entries; a stock count\'s only from its count', () => {
    expect(adjustmentTypeOf(undefined)).toBe('correction');
    expect(adjustmentTypeOf('opening')).toBe('opening');
    expect(() => adjustmentTypeOf('increase')).toThrow('Stock is added by a Stock Entry of type Material Receipt now (Inventory › Stock Entry); a Stock Reconciliation sets what a lot holds');
    expect(() => adjustmentTypeOf('write_off')).toThrow('Stock is taken out by a Stock Entry of type Material Issue now (Inventory › Stock Entry)');
    expect(() => adjustmentTypeOf('decrease')).toThrow('Stock is taken out by a Stock Entry of type Material Issue now');
    expect(() => adjustmentTypeOf('audit')).toThrow('A stock count\'s Stock Reconciliation is made by its stock count, not by hand');
    expect(adjustmentTypeOf('audit', true)).toBe('audit');
    expect(() => adjustmentTypeOf('theft')).toThrow('The Stock Reconciliation\'s purpose is one of: correction, opening');
    // ERPNext's purpose field and back: a count's reconciliation is a Stock Reconciliation
    expect(['correction', 'opening', 'audit'].map(purposeOfType)).toEqual(['stock_reconciliation', 'opening_stock', 'stock_reconciliation']);
    expect([typeOfPurpose('opening_stock', false), typeOfPurpose('stock_reconciliation', false), typeOfPurpose('stock_reconciliation', true)]).toEqual(['opening', 'correction', 'audit']);
    expect(() => adjustmentReasonOf(undefined, ['damaged', 'lost', 'found', 'expired', 'correction', 'opening', 'transfer', 'audit', 'other'])).toThrow('Why is the stock adjusted? (reason: damaged, lost, found, expired, correction, opening, transfer, audit, other)');
    expect(adjustmentReasonOf('damaged', ['damaged', 'lost', 'found', 'expired', 'correction', 'opening', 'transfer', 'audit', 'other'])).toBe('damaged');
    expect(countTypeOf(undefined)).toBe('full');
    expect(() => countTypeOf('yearly')).toThrow('The count type is one of: full, partial, cycle, spot');
  });

  test('opening stock only adds; a Stock Reconciliation (by hand or from a count) either', () => {
    const lines = [{ itemName: 'Art Card', quantity: 100 }, { itemName: 'Cyan', quantity: -2 }];
    expect(() => checkSigns('opening', lines)).toThrow('An opening stock reconciliation can only add stock: Cyan (-2). Use the purpose Stock Reconciliation to add on some lines and remove on others.');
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
