/**
 * The document-flow rules of report 2026-12-01 items 16–20 (no database): the short financial year in a number
 * pattern (a GST delivery challan's 26-27/D/00204), overdue by each PO line's own date, an MR's stored progress, a
 * Customer PO's roll-up, the over-delivery allowance with the right to exceed it, a hold's refusal.
 */
import { describe, expect, test } from 'vitest';
import { formatNumber, periodKey, validatePattern } from '../../src/core/numbering/pattern';
import { resetsOf } from '../../src/core/numbering/numbering.service';
import { beyondAllowance, checkLine, optionalChallanNoOf } from '../../src/modules/dispatch/domain/dispatch-rules';
import { overdueOf, poStatusWord } from '../../src/modules/purchasing/domain/po-receipt-rules';
import { cpoStatusOf, cpoStatusWord, holdReasonOf, holdRefusal, orderStatusWord, percentOf } from '../../src/modules/sales/domain/holds';
import { mrBuyingOf, mrStatusWord } from '../../src/modules/stock/domain/mr-status-word';
import { mrProgressOf } from '../../src/modules/stock/mr-progress.service';

describe('the delivery challan series', () => {
  test('{YY-YY} is the short financial year, its counter resets each financial year', () => {
    const p = '{YY-YY}/D/{#####}';
    validatePattern(p);
    expect(formatNumber(p, 204, { year: 2026, month: 12 }, 4)).toBe('26-27/D/00204');
    expect(formatNumber(p, 1, { year: 2027, month: 3 }, 4)).toBe('26-27/D/00001');
    expect(formatNumber(p, 1, { year: 2027, month: 4 }, 4)).toBe('27-28/D/00001');
    expect(periodKey(p, { year: 2027, month: 3 }, 4)).toBe('FY2026');
    expect(resetsOf(p)).toBe('financial_year');
    expect(() => validatePattern('{YY-YY}/{YYYY}/{#}')).toThrow('Use either the financial year {FY} or the calendar year');
  });

  test('a typed challan is optional (none: the series gives it), at most 50 characters', () => {
    expect(optionalChallanNoOf('  ')).toBeNull();
    expect(optionalChallanNoOf(' DC/1 ')).toBe('DC/1');
    expect(() => optionalChallanNoOf('x'.repeat(51))).toThrow('The challan number is at most 50 characters');
  });
});

describe('overdue by the PO lines\' own dates', () => {
  const po = (lines: { status: string; deliveryDate?: string | null }[]) => ({ status: 'partially_received', onHold: false, deliveryDate: '2026-12-01', lines });
  test('late once a line still to come is past its date; its due date is that line\'s', () => {
    expect(overdueOf(po([{ status: 'received', deliveryDate: '2026-11-20' }, { status: 'open', deliveryDate: '2026-12-10' }]), 1, '2026-12-05')).toBeNull();
    expect(overdueOf(po([{ status: 'open', deliveryDate: '2026-11-20' }, { status: 'open', deliveryDate: '2026-12-10' }]), 2, '2026-12-05')).toEqual({ dueDate: '2026-11-20', daysLate: 15 });
    // A line with no date of its own is due on the PO's
    expect(overdueOf(po([{ status: 'partially_received', deliveryDate: null }]), 1, '2026-12-03')).toEqual({ dueDate: '2026-12-01', daysLate: 2 });
    expect(overdueOf({ ...po([{ status: 'open', deliveryDate: '2026-11-01' }]), onHold: true }, 1, '2026-12-03')).toBeNull();
  });
});

describe('an MR\'s stored progress and its ERPNext word', () => {
  const line = (over: Partial<Parameters<typeof mrProgressOf>[0][number]> = {}) => ({ decision: 'approved', asked: 100, received: 0, onOrder: 0, issued: 0, ...over });
  test('per_ordered / per_received / per_issued over its approved lines, each up to what it asks (status_updater), 3 decimals', () => {
    expect(mrProgressOf([line({ onOrder: 100 }), line({ received: 150 })])).toEqual({ perOrdered: 100, perReceived: 50, perIssued: 0 });
    expect(mrProgressOf([line({ onOrder: 30 }), line()])).toEqual({ perOrdered: 15, perReceived: 0, perIssued: 0 });
    expect(mrProgressOf([line({ asked: 3, onOrder: 1 })]).perOrdered).toBe(33.333);
    expect(mrProgressOf([line({ decision: 'pending' })])).toEqual({ perOrdered: 0, perReceived: 0, perIssued: 0 });
  });
  test('the word as ERPNext\'s set_status (the last rule that holds wins), the review\'s steps before, the issue step after', () => {
    const w = (status: string, perOrdered: number, perReceived = 0, perIssued = 0) => mrStatusWord({ status, perOrdered, perReceived, perIssued });
    expect([w('draft', 0), w('pending_approval', 0), w('under_review', 0), w('sent_back', 0), w('closed', 50), w('cancelled', 0)])
      .toEqual(['Draft', 'Pending Approval', 'In Review', 'Sent Back', 'Stopped', 'Cancelled']);
    expect([w('approved', 0), w('approved', 40), w('approved', 100), w('approved', 100, 30), w('approved', 60, 30), w('fulfilled', 100, 100)])
      .toEqual(['Pending', 'Partially Ordered', 'Ordered', 'Partially Received', 'Partially Ordered', 'Received']);
    expect([w('approved', 100, 100, 40), w('fulfilled', 0, 0, 100)]).toEqual(['Partially Issued', 'Issued']);
    expect([mrBuyingOf({ status: 'approved', perOrdered: 40, perReceived: 0 }), mrBuyingOf({ status: 'approved', perOrdered: 100, perReceived: 100 }), mrBuyingOf({ status: 'draft', perOrdered: 0, perReceived: 0 })])
      .toEqual(['partly_ordered', 'received', null]);
  });
});

describe('a Customer PO\'s roll-up, holds and ERPNext\'s Sales Order words', () => {
  test('To Deliver until every live Order is closed, then Completed (no "partly" status: per_delivered says how far)', () => {
    expect(cpoStatusOf([])).toBeNull();
    expect(cpoStatusOf([{ status: 'complete' }, { status: 'cancelled' }])).toBe('accepted');
    expect(cpoStatusOf([{ status: 'complete' }, { status: 'closed' }])).toBe('accepted');
    expect(cpoStatusOf([{ status: 'closed' }, { status: 'cancelled' }])).toBe('completed');
    expect(percentOf(1, 3)).toBe(33.333);
    expect(percentOf(5, 3)).toBe(100);
  });
  test('the words: Draft, To Deliver, Completed, On Hold, Closed, Cancelled; an Order closed short is Closed, one delivered Completed', () => {
    expect(['received', 'accepted', 'completed', 'closed', 'cancelled'].map((s) => cpoStatusWord(s, null))).toEqual(['Draft', 'To Deliver', 'Completed', 'Closed', 'Cancelled']);
    expect([cpoStatusWord('accepted', new Date()), cpoStatusWord('completed', new Date())]).toEqual(['On Hold', 'Completed']);
    expect([orderStatusWord('pending', 0, null), orderStatusWord('complete', 40, null), orderStatusWord('closed', 100, null), orderStatusWord('closed', 25, null), orderStatusWord('complete', 0, '2026-12-01')])
      .toEqual(['Draft', 'To Deliver', 'Completed', 'Closed', 'On Hold']);
  });
  test('a hold\'s reason is asked; its refusal names the order, since when and why', () => {
    expect(() => holdReasonOf('abc', 'OR-1')).toThrow('Say why OR-1 is put on hold (at least 5 characters)');
    const e = holdRefusal({ number: 'OR-7', heldAt: '2026-12-01T05:00:00Z', holdReason: 'payment overdue', heldWithCpo: true }, 'dispatch it', 'CPO-2026-0001');
    expect([e.message, e.httpStatus]).toEqual(['OR-7 is on hold since 2026-12-01 (with Customer PO CPO-2026-0001): payment overdue. Resume it to dispatch it', 409]);
  });
  test('a PO\'s words as ERPNext\'s Purchase Order', () => {
    expect([poStatusWord('draft', false), poStatusWord('pending_approval', false), poStatusWord('sent', false), poStatusWord('partially_received', true), poStatusWord('received', false), poStatusWord('closed', false), poStatusWord('cancelled', false)])
      .toEqual(['Draft', 'Pending Approval', 'To Receive', 'On Hold', 'Completed', 'Closed', 'Cancelled']);
  });
});

describe('the over-delivery allowance and the right to exceed it', () => {
  const f = { ordered: 1000, produced: 1200, dispatched: 0 };
  test('beyond the % refused without the right; with it the line goes (the caller asks the reason)', () => {
    expect(() => checkLine('Line 1: OR-1', 1100, f, 5)).toThrow('Line 1: OR-1: at most 1050 more can go: 1000 ordered, 0 dispatched, and 5% more than ordered is allowed (more needs the right overDeliveryReceipt_allow and a reason)');
    expect(checkLine('Line 1: OR-1', 1100, f, 5, true)).toMatchObject({ lineStatus: 'Completed (Extra)', balance: 100 });
    expect(beyondAllowance(1100, f, 5)).toBe(true);
    expect(beyondAllowance(1050, f, 5)).toBe(false);
    expect(beyondAllowance(1200, f, null)).toBe(false);
    // Never beyond what was produced, right or not
    expect(() => checkLine('Line 1: OR-1', 1300, f, 5, true)).toThrow('Line 1: OR-1: at most 1200 more can go (1200 produced, 0 dispatched)');
  });
});
