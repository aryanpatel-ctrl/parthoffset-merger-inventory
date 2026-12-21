/**
 * Order rules without a database: batch months, batches and the order's quantity, order and PO dates, a side's
 * printing.
 */
import { describe, expect, test } from 'vitest';
import { assertExpiryAfterMfg, checkBatches, checkOrderDates, monthOf, printSideOf, quantityOf } from '../../src/modules/sales/domain/order-rules';

describe('batches', () => {
  test('months as the form sends them (MM/YYYY) or as dates, kept as the first of the month', () => {
    expect([monthOf('3/2027', 'Mfg'), monthOf('10/2026', 'Mfg'), monthOf('2026-10-17', 'Mfg'), monthOf('', 'Mfg')]).toEqual(['2027-03-01', '2026-10-01', '2026-10-01', null]);
    expect(() => monthOf('13/2026', 'Mfg')).toThrow('Mfg: 13/2026 is not a month (MM/YYYY)');
    expect(() => monthOf('Oct 2026', 'Mfg')).toThrow('Mfg is a month like 10/2026');
  });

  test('each named once, whole pieces, expiry not before manufacture; the order\'s quantity is their sum', () => {
    const batches = checkBatches([{ name: 'B-101', quantity: 6000, mfgDate: '10/2026', expDate: '09/2028' }, { name: ' B-102 ', quantity: 4000 }]);
    expect(batches.map((b) => [b.name, b.quantity, b.mfgDate, b.expDate])).toEqual([['B-101', 6000, '2026-10-01', '2028-09-01'], ['B-102', 4000, null, null]]);
    expect(quantityOf(undefined, batches)).toBe(10000);
    expect(quantityOf(10000, batches)).toBe(10000);
    expect(() => quantityOf(16000, batches)).toThrow('The batches add up to 10000, not the 16000 given');
    expect(quantityOf(500, [])).toBe(500);
    expect(() => quantityOf(undefined, [])).toThrow('The quantity is a whole number of pieces, more than 0');
    expect(() => checkBatches([{ name: 'B1', quantity: 1 }, { name: 'b1', quantity: 2 }])).toThrow('Batch 2: batch b1 is already batch 1');
    expect(() => checkBatches([{ name: 'B1', quantity: 2.5 }])).toThrow("Batch 1's quantity is a whole number of pieces");
    expect(() => checkBatches([{ name: '', quantity: 2 }])).toThrow('Batch 1 needs its name');
    expect(() => checkBatches([{ name: 'B1', quantity: 2, mfgDate: '10/2026', expDate: '09/2026' }])).toThrow('Batch 1: it expires before it is made (2026-09 before 2026-10)');
  });

  test('an order\'s batch expires after it is made, as TEAM\'s form (the same month refused); a kept batch\'s months are not checked again', () => {
    const same = checkBatches([{ id: 'b1', name: 'B1', quantity: 2, mfgDate: '10/2026', expDate: '10/2026' }]);
    expect(() => assertExpiryAfterMfg(same)).toThrow('Batch 1 (B1): Exp Date must be after Mfg Date (2026-10 is not after 2026-10)');
    expect(() => assertExpiryAfterMfg(checkBatches([{ name: 'B1', quantity: 2, mfgDate: '10/2026', expDate: '11/2026' }]))).not.toThrow();
    expect(() => assertExpiryAfterMfg(same, [{ id: 'b1', mfgDate: '2026-10-01', expDate: '2026-10-01' }])).not.toThrow();
    expect(() => assertExpiryAfterMfg(same, [{ id: 'b1', mfgDate: '2026-09-01', expDate: '2026-10-01' }])).toThrow('Exp Date must be after Mfg Date');
  });
});

describe('dates', () => {
  const today = '2026-10-30';
  test('never in the future; a new order within the days back allowed, its PO at most 3 months back and not after the order', () => {
    expect(() => checkOrderDates('2026-10-31', null, today, { creating: true, maxDaysBack: 6 })).toThrow("The order date can't be in the future (2026-10-31)");
    expect(() => checkOrderDates('2026-10-23', null, today, { creating: true, maxDaysBack: 6 })).toThrow('The order date 2026-10-23 is more than 6 days back');
    expect(() => checkOrderDates('2026-10-24', '2026-07-29', today, { creating: true, maxDaysBack: 6 })).toThrow('The PO date 2026-07-29 is more than 3 months back');
    expect(() => checkOrderDates('2026-10-24', '2026-10-25', today, { creating: true, maxDaysBack: 6 })).toThrow('The PO date 2026-10-25 is after the order date 2026-10-24');
    expect(() => checkOrderDates('2026-10-24', '2026-07-30', today, { creating: true, maxDaysBack: 6 })).not.toThrow();
    // An edit refuses only the future
    expect(() => checkOrderDates('2026-01-05', '2025-06-01', today, { creating: false, maxDaysBack: 6 })).not.toThrow();
  });
});

describe('a side\'s printing', () => {
  test('Pantone names its inks; foils say what is foiled; pages are up to 15 letters or digits', () => {
    expect(printSideOf({ colors: { c: true, m: true, y: true, k: true }, coatingIds: ['a', 'a'] }, 'front')).toMatchObject({ colors: { c: true, m: true, y: true, k: true, pantone: false }, coatingIds: ['a'], foils: false });
    expect(() => printSideOf({ colors: { pantone: true } }, 'front')).toThrow('The front side prints Pantone: name its Pantone inks');
    expect(() => printSideOf({ pantoneInkIds: ['x'] }, 'back')).toThrow('The back side has Pantone inks but no Pantone colour');
    expect(() => printSideOf({ foils: true }, 'front')).toThrow('The front side has foils: say what is foiled');
    expect(printSideOf({ foils: false, foilsDetails: ['gold logo'] }, 'front').foilsDetails).toEqual([]);
    // As the old team's: "8" and "16" are pages too; anything but letters or digits, or past 15, is refused
    expect(printSideOf({ pages: '8' }, 'front').pages).toBe('8');
    expect(() => printSideOf({ pages: '8 pages' }, 'front')).toThrow('The front pages are up to 15 letters or digits ("8 pages")');
    expect(() => printSideOf({ pages: 'x'.repeat(16) }, 'front')).toThrow('The front pages are up to 15 letters or digits');
    expect(() => printSideOf({ coatingIds: 'x' as unknown as string[] }, 'front')).toThrow('The front coatings is a list of ids');
  });
});
