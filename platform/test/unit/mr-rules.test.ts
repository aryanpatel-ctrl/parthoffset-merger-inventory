/**
 * MR rules (no database): allocation oldest first, the MR's outcome from its lines, review checks, line figures.
 */
import { describe, expect, test } from 'vitest';
import { allocate, checkReview, lineFigures, mrOutcome, stillToIssue } from '../../src/modules/inventory/domain/mr-rules';

describe('allocation', () => {
  test('oldest first, never more than each needs; the rest is free; nothing on hand → nothing reserved', () => {
    const a = allocate(1000, [{ lineId: 'a', quantity: 600 }, { lineId: 'b', quantity: 700 }, { lineId: 'c', quantity: 50 }]);
    expect([...a.reserved.entries()]).toEqual([['a', 600], ['b', 400], ['c', 0]]);
    expect(a.free).toBe(0);
    expect(allocate(100, [{ lineId: 'a', quantity: 30 }]).free).toBe(70);
    expect(allocate(-5, [{ lineId: 'a', quantity: 30 }]).reserved.get('a')).toBe(0);
  });
});

describe('outcome and figures', () => {
  test('any approved → approved; undecided lines → none yet; only holds → under review; all rejected → rejected', () => {
    expect(mrOutcome(['approved', 'held', 'rejected'])).toBe('approved');
    expect(mrOutcome(['pending', 'held'])).toBeNull();
    expect(mrOutcome(['held', 'rejected'])).toBe('under_review');
    expect(mrOutcome(['rejected', 'rejected'])).toBe('rejected');
  });

  test('still to issue follows the approved quantity, issues and re-orders; a rejected line needs nothing', () => {
    const base = { quantity: 700, decision: 'approved' as const, approvedQty: 500, issuedQty: 120, reorderedQty: 30 };
    expect(stillToIssue(base)).toBe(350);
    expect(stillToIssue({ ...base, decision: 'pending', approvedQty: null })).toBe(550);
    expect(stillToIssue({ ...base, decision: 'rejected' })).toBe(0);
    expect(lineFigures(base, 'job', { reserved: 200, free: 50, inRfq: 40, onOrder: 10 })).toEqual({ stillToIssue: 350, reserved: 200, free: 50, available: 250, short: 100, inRfq: 40, onOrder: 10, toRfq: 50 });
    // An advance MR shows the free stock (for information) but buys its full quantity
    expect(lineFigures(base, 'advance', { reserved: 0, free: 50, inRfq: 0, onOrder: 0 })).toMatchObject({ available: 50, toRfq: 350 });
  });
});

describe('review checks', () => {
  const lines = [{ id: 'l1', lineNo: 1, quantity: 100, decision: 'pending' as const }, { id: 'l2', lineNo: 2, quantity: 50, decision: 'held' as const }];
  test('a held line may stay held; more than asked, none, or a stranger line are refused', () => {
    expect(checkReview(lines, [{ lineId: 'l1', decision: 'approve' }]).size).toBe(1);
    expect(() => checkReview(lines, [{ lineId: 'l1', decision: 'approve', quantity: 120, reason: 'x' }])).toThrow("can't approve more than asked (100)");
    expect(() => checkReview(lines, [{ lineId: 'l1', decision: 'approve', quantity: 0, reason: 'x' }])).toThrow('to approve none of it, reject it');
    expect(() => checkReview(lines, [{ lineId: 'zz', decision: 'approve' }])).toThrow('not on this MR');
    expect(() => checkReview(lines, [{ lineId: 'l1', decision: 'approve' }, { lineId: 'l1', decision: 'hold' }])).toThrow('Line 1 has two decisions');
  });
});
