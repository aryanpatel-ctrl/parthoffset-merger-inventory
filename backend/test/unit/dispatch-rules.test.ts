/**
 * Dispatch rules (no database): the current app's line statuses and balance, a line up to what was produced (more than
 * ordered allowed within it, also once fully dispatched: the over-delivery limit, owner decision 2026-10-31), an
 * order's dispatch status, and the header's fields (challan, e-way bill, boxes, gross weight, the form's "-").
 */
import { describe, expect, test } from 'vitest';
import { DomainError } from '../../src/core/domain-error';
import {
  balanceOf, boxesOf, canGoOf, challanNoOf, checkChallanDate, checkLine, dispatchQtyOf, dispatchStatusOf, eWayBillOf, grossWeightOf, lineStatusOf, pendingOf, shareOf, transportText,
} from '../../src/modules/dispatch/domain/dispatch-rules';

const refused = (f: () => unknown) => {
  try {
    f();
  } catch (e) {
    if (e instanceof DomainError) return e.message;
    throw e;
  }
  return null;
};

describe('line status and balance (as the current form saves them)', () => {
  test('Open, Partial, Completed, Completed (Extra); the balance is what is left, or the extra', () => {
    expect([lineStatusOf(1000, 0), lineStatusOf(1000, 400), lineStatusOf(1000, 1000), lineStatusOf(1000, 1050)]).toEqual(['Open', 'Partial', 'Completed', 'Completed (Extra)']);
    expect([balanceOf(1000, 400), balanceOf(1000, 1000), balanceOf(1000, 1050)]).toEqual([600, 0, 50]);
    expect([pendingOf({ ordered: 1000, dispatched: 400 }), pendingOf({ ordered: 1000, dispatched: 1050 })]).toEqual([{ pending: 600, extra: 0 }, { pending: 0, extra: 50 }]);
  });
});

describe('a line against its order', () => {
  test('within what is produced: the figures it keeps', () => {
    expect(checkLine('OR-1', 400, { ordered: 1000, produced: 1100, dispatched: 0 })).toEqual({ ordered: 1000, produced: 1100, alreadyDispatched: 0, balance: 600, lineStatus: 'Partial' });
    expect(checkLine('OR-1', 600, { ordered: 1000, produced: 1100, dispatched: 400 })).toMatchObject({ alreadyDispatched: 400, balance: 0, lineStatus: 'Completed' });
    // More than ordered goes, as the current app's Completed (Extra), within what was produced
    expect(checkLine('OR-1', 700, { ordered: 1000, produced: 1100, dispatched: 400 })).toMatchObject({ balance: 100, lineStatus: 'Completed (Extra)' });
  });

  test('fully dispatched, more goes up to what was produced (Completed (Extra)): the over-delivery limit (owner decision 2026-10-31)', () => {
    expect(checkLine('OR-1', 100, { ordered: 1000, produced: 1100, dispatched: 1000 })).toEqual({ ordered: 1000, produced: 1100, alreadyDispatched: 1000, balance: 100, lineStatus: 'Completed (Extra)' });
    expect(checkLine('OR-1', 50, { ordered: 1000, produced: 1100, dispatched: 1050 })).toMatchObject({ balance: 100, lineStatus: 'Completed (Extra)' });
    expect(refused(() => checkLine('OR-1', 101, { ordered: 1000, produced: 1100, dispatched: 1000 }))).toBe('OR-1: at most 100 more can go (1100 produced, 1000 dispatched)');
    expect([canGoOf({ produced: 1100, dispatched: 1000 }), canGoOf({ produced: 1000, dispatched: 1000 }), canGoOf({ produced: 900, dispatched: 1000 })]).toEqual([100, 0, 0]);
  });

  test('refused once fully dispatched with nothing more produced, with nothing produced, and beyond what was produced', () => {
    expect(refused(() => checkLine('OR-1', 1, { ordered: 1000, produced: 1000, dispatched: 1000 }))).toBe('OR-1 is fully dispatched (1000 of 1000) and nothing more is produced for it (1000 produced): more goes once its Job Cards make more');
    expect(refused(() => checkLine('OR-1', 1, { ordered: 1000, produced: 1100, dispatched: 1100 }))).toBe('OR-1 is fully dispatched (1100 of 1000) and nothing more is produced for it (1100 produced): more goes once its Job Cards make more');
    expect(refused(() => checkLine('OR-1', 1, { ordered: 1000, produced: 0, dispatched: 0 }))).toBe('OR-1: nothing is produced for it yet');
    expect(refused(() => checkLine('OR-1', 701, { ordered: 1000, produced: 1100, dispatched: 400 }))).toBe('OR-1: at most 700 more can go (1100 produced, 400 dispatched)');
    // Produced less than ordered (the rest on another Job Card later): only what was produced goes
    expect(refused(() => checkLine('OR-1', 600, { ordered: 1000, produced: 500, dispatched: 0 }))).toBe('OR-1: at most 500 more can go (500 produced, 0 dispatched)');
  });

  test('an order\'s dispatch status from its positions (the order, or each batch)', () => {
    expect(dispatchStatusOf([{ ordered: 1000, dispatched: 0 }])).toBe('not_dispatched');
    expect(dispatchStatusOf([{ ordered: 600, dispatched: 600 }, { ordered: 400, dispatched: 0 }])).toBe('partly_dispatched');
    expect(dispatchStatusOf([{ ordered: 600, dispatched: 650 }, { ordered: 400, dispatched: 400 }])).toBe('fully_dispatched');
    expect(dispatchStatusOf([])).toBe('not_dispatched');
  });
});

describe('the header', () => {
  test('challan number required (the current app\'s message), as typed, at most 50; not dated after today', () => {
    expect(refused(() => challanNoOf('  '))).toBe('Challan Number and Client are required');
    expect(challanNoOf(' DC/26/101 ')).toBe('DC/26/101');
    expect(challanNoOf(4521)).toBe('4521');
    expect(refused(() => challanNoOf('x'.repeat(51)))).toBe('The challan number is at most 50 characters');
    expect(refused(() => checkChallanDate('2026-10-31', '2026-10-30'))).toBe('The challan date can\'t be in the future (2026-10-31)');
    expect(refused(() => checkChallanDate('2026-10-30', '2026-10-30'))).toBeNull();
  });

  test('transport details: the form\'s "-" is none; an e-way bill is 12 digits; boxes and weight', () => {
    expect([transportText('-', 'Transporter', 100), transportText(' VRL ', 'Transporter', 100), transportText(null, 'Transporter', 100)]).toEqual([null, 'VRL', null]);
    expect(eWayBillOf('3412 5678 9012')).toBe('341256789012');
    expect(eWayBillOf('-')).toBeNull();
    expect(refused(() => eWayBillOf('12345'))).toBe('An e-way bill number is 12 digits ("12345")');
    expect([boxesOf(undefined), boxesOf(12)]).toEqual([0, 12]);
    expect(refused(() => boxesOf(-1))).toBe('The boxes count is a whole number, 0 or more');
    expect(refused(() => boxesOf(1.5))).toBe('The boxes count is a whole number, 0 or more');
    expect([grossWeightOf(''), grossWeightOf(152.125)]).toEqual([0, 152.125]);
    expect(refused(() => grossWeightOf(1.2345))).toBe('The gross weight is 0 or more Kg, at most 3 decimals');
    expect(refused(() => grossWeightOf(-2))).toBe('The gross weight is 0 or more Kg, at most 3 decimals');
  });

  test('a line\'s pieces: whole, more than 0', () => {
    expect(dispatchQtyOf(500, 1)).toBe(500);
    for (const bad of [0, -5, 2.5, '500', null]) expect(refused(() => dispatchQtyOf(bad, 2))).toBe('Line 2: the dispatch quantity is a whole number of pieces, more than 0');
  });

  test('a position takes of its order\'s usable stock what it still needs, and beyond that only what the other batches don\'t need (manufacturing F7)', () => {
    // An order without batches: all of it
    expect(shareOf(800, 500, 0)).toBe(800);
    // B1 sent in full, B2 still needs 4000 of the 4000 in stock: nothing more for B1
    expect(shareOf(4000, 0, 4000)).toBe(0);
    // 400 more than B2 needs: B1 may take that much extra
    expect(shareOf(4400, 0, 4000)).toBe(400);
    // Less in stock than it needs: what there is
    expect([shareOf(300, 500, 4000), shareOf(0, 500, 0)]).toEqual([300, 0]);
  });
});
