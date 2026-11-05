/**
 * MR rules (no database): allocation oldest first, the MR's outcome from its lines, review checks, line figures; an
 * advance purchase's purpose, the same item twice, a rejected line accepted by its requester.
 */
import { describe, expect, test } from 'vitest';
import {
  allocate, assertNoRepeatedLine, checkAcceptRejection, checkPurpose, checkReview, lineFigures, mrOutcome, rejectionOpen, repeatedLine, specificationKey, stillToIssue, URGENCY_RANK, urgencyOf,
} from '../../src/modules/stock/domain/mr-rules';

describe('urgency (the current app\'s urgencyLevel, owner decision 2026-10-31)', () => {
  test('normal, high or critical (any case); none given: normal; critical first in the buying queue', () => {
    expect([urgencyOf(undefined), urgencyOf(null), urgencyOf(''), urgencyOf('High'), urgencyOf(' critical '), urgencyOf('normal')]).toEqual(['normal', 'normal', 'normal', 'high', 'critical', 'normal']);
    for (const bad of ['urgent', 'low', 3]) expect(() => urgencyOf(bad)).toThrow('The urgency is one of: normal, high, critical');
    expect(Object.entries(URGENCY_RANK).sort((a, b) => a[1] - b[1]).map(([u]) => u)).toEqual(['critical', 'high', 'normal']);
  });
});

describe('allocation', () => {
  test('oldest first, never more than each needs; the rest is free; nothing on hand → nothing reserved', () => {
    const a = allocate(1000, [{ lineId: 'a', quantity: 600 }, { lineId: 'b', quantity: 700 }, { lineId: 'c', quantity: 50 }]);
    expect([...a.reserved.entries()]).toEqual([['a', 600], ['b', 400], ['c', 0]]);
    expect(a.free).toBe(0);
    expect(allocate(100, [{ lineId: 'a', quantity: 30 }]).free).toBe(70);
    expect(allocate(-5, [{ lineId: 'a', quantity: 30 }]).reserved.get('a')).toBe(0);
    // What a line bought and received comes to it first, whatever its place in the queue
    const own = allocate(100, [{ lineId: 'a', quantity: 100 }, { lineId: 'b', quantity: 80, own: 80 }]);
    expect(own.reserved.get('b')).toBe(80);
    expect(own.reserved.get('a')).toBe(20);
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
    expect(lineFigures(base, 'job', { reserved: 200, free: 50, inRfq: 40, onOrder: 10 })).toEqual({ stillToIssue: 350, reserved: 200, free: 50, available: 250, short: 100, inRfq: 40, onOrder: 10, received: 0, coming: 0, comingOn: [], onBuyingList: 0, toRfq: 50 });
    // An advance MR shows the free stock (for information) but buys its full quantity
    expect(lineFigures(base, 'advance', { reserved: 0, free: 50, inRfq: 0, onOrder: 0 })).toMatchObject({ available: 50, toRfq: 350 });
    // What was received for an advance or re-order line is free stock now: not bought again; a job line's is in its reservation
    expect(lineFigures(base, 'advance', { reserved: 0, free: 350, inRfq: 0, onOrder: 50, received: 300 })).toMatchObject({ received: 300, toRfq: 0 });
    expect(lineFigures(base, 'reorder', { reserved: 0, free: 100, inRfq: 0, onOrder: 0, received: 100 })).toMatchObject({ toRfq: 250 });
    expect(lineFigures(base, 'job', { reserved: 300, free: 0, inRfq: 0, onOrder: 0, received: 300 })).toMatchObject({ short: 50, toRfq: 50 });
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

describe('purpose of an advance purchase', () => {
  test('a category from the list, required while the setting is on; "other" says what; only an advance purchase has one', () => {
    expect(checkPurpose('advance', 'price_increase', null, true)).toBe('price_increase');
    expect(checkPurpose('advance', ' safety_stock ', '', true)).toBe('safety_stock');
    expect(() => checkPurpose('advance', null, 'the mill raises its price', true)).toThrow('An advance purchase needs its purpose: why is it bought ahead?');
    // The setting off: none needed (a category given is still checked)
    expect(checkPurpose('advance', null, null, false)).toBeNull();
    expect(() => checkPurpose('advance', 'cheap', null, false)).toThrow('The purpose category is one of: price_increase, bulk_discount, safety_stock, long_lead_time, reorder_level, other');
    expect(() => checkPurpose('advance', 'other', '  ', true)).toThrow('Purpose "other": say what it is in the purpose');
    expect(checkPurpose('advance', 'other', 'trial run for a new client', true)).toBe('other');
    expect(checkPurpose('job', null, null, true)).toBeNull();
    expect(() => checkPurpose('reorder', 'bulk_discount', null, true)).toThrow('Only an advance purchase has a purpose category');
  });
});

describe('the same item twice', () => {
  test('item + specification, spaces, case and "23" / "23.00" aside; another specification is another line', () => {
    expect(specificationKey('  23 x  36 IN ')).toBe('23 x 36 in');
    expect(specificationKey('23.00')).toBe(specificationKey('23'));
    expect(specificationKey(null)).toBe('');
    const lines = [{ lineNo: 1, itemId: 'p', specification: 'Spare' }, { lineNo: 2, itemId: 'i', specification: '' }, { lineNo: 3, itemId: 'p', specification: ' spare ' }];
    expect(repeatedLine(lines)).toEqual({ lineNo: 3, repeats: 1 });
    expect(repeatedLine([lines[0], lines[1], { lineNo: 3, itemId: 'p', specification: '20x30' }])).toBeNull();
    expect(() => assertNoRepeatedLine(lines)).toThrow('Line 3 repeats line 1 (same item and specification): change the quantity there instead');
  });
});

describe('accepting a rejected line', () => {
  const mr = (status: string) => ({
    number: 'MR-2026-0007', status,
    lines: [
      { id: 'a', lineNo: 1, itemName: 'Art Card', decision: 'approved' as const, rejectionAcceptedAt: null },
      { id: 'b', lineNo: 2, itemName: 'Process Black', decision: 'rejected' as const, rejectionAcceptedAt: null },
      { id: 'c', lineNo: 3, itemName: 'Process Cyan', decision: 'rejected' as const, rejectionAcceptedAt: '2026-10-30T10:00:00Z' },
    ],
  });
  test('open only while rejected, not accepted, on an approved MR; each once; nothing else', () => {
    expect(rejectionOpen(mr('approved').lines[1], 'approved')).toBe(true);
    expect(rejectionOpen(mr('approved').lines[2], 'approved')).toBe(false);
    // A fulfilled, closed or cancelled MR waits for nobody
    expect(rejectionOpen(mr('approved').lines[1], 'fulfilled')).toBe(false);
    expect(checkAcceptRejection(mr('approved'), ['b']).map((l) => l.lineNo)).toEqual([2]);
    expect(() => checkAcceptRejection(mr('rejected'), ['b'])).toThrow('MR-2026-0007 is rejected: a rejection is accepted on an approved, open MR (a rejected MR is edited and submitted again)');
    expect(() => checkAcceptRejection(mr('approved'), [])).toThrow('Choose the rejected lines to accept');
    expect(() => checkAcceptRejection(mr('approved'), ['zz'])).toThrow('A line is not on MR-2026-0007');
    expect(() => checkAcceptRejection(mr('approved'), ['b', 'b'])).toThrow('Line 2 is given twice');
    expect(() => checkAcceptRejection(mr('approved'), ['a'])).toThrow('Line 1 (Art Card) is not a rejected line waiting for you');
    expect(() => checkAcceptRejection(mr('approved'), ['c'])).toThrow('Line 3 (Process Cyan) is not a rejected line waiting for you');
  });
});
