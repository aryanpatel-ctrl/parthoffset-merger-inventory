/**
 * Receiving and return rules (no database): challan variance, QC quantities, PO line and PO status, open quantity,
 * return line buckets, review and retest checks, and "replacement counts last".
 */
import { describe, expect, test } from 'vitest';
import { itcEligible, landedLines } from '../../src/modules/purchasing/domain/landed-cost';
import { checkQc, checkVariance } from '../../src/modules/receiving/domain/receiving-rules';
import { openOnLine, poLineStatus, poReceiptAction } from '../../src/modules/purchasing/domain/po-receipt-rules';
import { allocateReplacements, checkRetest, checkReview, checkSettlement, inBlocked, owed, toReturn } from '../../src/modules/receiving/domain/return-rules';

// The Reasons master's grn_variance codes (owner 2026-11-21: was a list in the code)
const VARIANCE = ['transit_shortage', 'transit_damage', 'excess_supplied', 'counting_error', 'other'];

describe('GRN lines', () => {
  test('counted ≠ challan needs one of the variance reasons; equal or no challan needs none', () => {
    expect(checkVariance('Line 1', { quantity: 6 }, VARIANCE)).toBeNull();
    expect(checkVariance('Line 1', { quantity: 6, challanQuantity: 6 }, VARIANCE)).toBeNull();
    expect(() => checkVariance('Line 1', { quantity: 5.5, challanQuantity: 6 }, VARIANCE)).toThrow('Line 1: the challan says 6, 5.5 were counted: give the reason (transit_shortage, transit_damage, excess_supplied, counting_error, other)');
    expect(() => checkVariance('Line 1', { quantity: 5.5, challanQuantity: 6, varianceReason: 'lost' }, VARIANCE)).toThrow('Line 1: the variance reason is one of: transit_shortage, transit_damage, excess_supplied, counting_error, other');
    expect(checkVariance('Line 1', { quantity: 5.5, challanQuantity: 6, varianceReason: 'transit_damage' }, VARIANCE)).toBe('transit_damage');
  });

  test('open on a line: ordered − received − closed short − in GRNs not yet checked, never below 0', () => {
    expect(openOnLine({ quantityStock: 3000, receivedStock: 2700, closedShortStock: 0 }, 0)).toBe(300);
    expect(openOnLine({ quantityStock: 3000, receivedStock: 2000, closedShortStock: 200 }, 500)).toBe(300);
    expect(openOnLine({ quantityStock: 3000, receivedStock: 3000, closedShortStock: 0 }, 10)).toBe(0);
  });
});

describe('QC', () => {
  const lines = [{ id: 'a', lineNo: 1, receivedStock: 3000, uom: 'Sheets', decimals: 0 }, { id: 'b', lineNo: 2, receivedStock: 5, uom: 'Kg', decimals: 3 }];

  test('accepted + rejected = received exactly; one of them may be left out; every line once', () => {
    const r = checkQc(lines, [{ lineId: 'a', rejected: 300, reason: 'gsm_not_matching' }, { lineId: 'b', accepted: 5 }]);
    expect(r.get('a')).toEqual({ accepted: 2700, rejected: 300, acceptedQty: 2700, rejectedQty: 300, reason: 'gsm_not_matching', note: null, remarks: null });
    expect(r.get('b')).toMatchObject({ accepted: 5, rejected: 0, reason: null });
    expect(() => checkQc(lines, [{ lineId: 'a', accepted: 2000, rejected: 300, reason: 'other' }, { lineId: 'b', accepted: 5 }])).toThrow('Line 1: accepted (2000) + rejected (300) must be the 3000 Sheets received');
    expect(() => checkQc(lines, [{ lineId: 'a', accepted: 3000 }])).toThrow('Every line needs its QC result (line 2 has none)');
    expect(() => checkQc(lines, [{ lineId: 'a', accepted: 3000 }, { lineId: 'a', accepted: 3000 }])).toThrow('Line 1 has two QC results');
    expect(() => checkQc(lines, [{ lineId: 'a', accepted: 2999.5, rejected: 0.5, reason: 'other', note: 'x' }, { lineId: 'b', accepted: 5 }])).toThrow('Line 1: 2999.5 is not a quantity of Sheets (whole numbers only)');
    expect(() => checkQc(lines, [{ lineId: 'a', accepted: 3100, rejected: -100 }, { lineId: 'b', accepted: 5 }])).toThrow("Line 1: quantities can't be negative");
  });

  test('rejected needs a reason code; "other" needs a description', () => {
    expect(() => checkQc(lines, [{ lineId: 'a', rejected: 10 }, { lineId: 'b', accepted: 5 }])).toThrow('Line 1: choose the rejection reason (gsm_not_matching, size_incorrect, physical_damage, wrong_shade, moisture_high, poor_surface, wrong_brand, expired, quantity_mismatch, other)');
    expect(() => checkQc(lines, [{ lineId: 'a', rejected: 10, reason: 'other' }, { lineId: 'b', accepted: 5 }])).toThrow('Line 1: describe the rejection reason');
    expect(checkQc(lines, [{ lineId: 'a', rejected: 10, reason: 'other', note: 'torn edges' }, { lineId: 'b', accepted: 5 }]).get('a')?.note).toBe('torn edges');
  });
});

describe('PO status from its lines', () => {
  test('a line: open → partly received → received; closed short when the rest was closed; cancelled stays', () => {
    const l = { status: 'open', quantityStock: 3000, receivedStock: 0, closedShortStock: 0 };
    expect(poLineStatus(l)).toBe('open');
    expect(poLineStatus({ ...l, receivedStock: 2700 })).toBe('partially_received');
    expect(poLineStatus({ ...l, receivedStock: 3000 })).toBe('received');
    expect(poLineStatus({ ...l, receivedStock: 2700, closedShortStock: 300 })).toBe('closed_short');
    expect(poLineStatus({ ...l, closedShortStock: 100 })).toBe('partially_received');
    expect(poLineStatus({ ...l, status: 'cancelled' })).toBe('cancelled');
  });

  test('the PO: received when every line is done, partly received when any moved, no change otherwise', () => {
    expect(poReceiptAction('sent', ['received', 'closed_short'])).toBe('receive_all');
    expect(poReceiptAction('sent', ['partially_received', 'open'])).toBe('receive_part');
    expect(poReceiptAction('partially_received', ['partially_received', 'open'])).toBeNull();
    expect(poReceiptAction('sent', ['open', 'open'])).toBeNull();
    expect(poReceiptAction('received', ['received'])).toBeNull();
  });
});

describe('return lines', () => {
  const l = { rejected: 300, kept: 50, retestOpen: 30, retestPassed: 20, scrapped: 40, returned: 0, debited: 0 };
  test('still to go back, still in blocked stock, still owed', () => {
    expect(toReturn(l)).toBe(160);
    expect(inBlocked(l)).toBe(190);
    expect(owed({ ...l, debited: 60 }, 40)).toBe(60);
    expect(owed(l, 500)).toBe(0);
  });

  test('review: never more than still to decide; retest only when allowed; something to do', () => {
    const lines = [{ id: 'r1', lineNo: 1, decidable: 300, uom: 'Sheets', decimals: 0 }];
    const opts = { retestAllowed: false, retestRefusal: 'sent already' };
    expect(checkReview(lines, [{ lineId: 'r1', keep: 100, scrap: 50 }], opts).get('r1')).toEqual({ keep: 100, retest: 0, scrap: 50, discount: 0 });
    expect(() => checkReview(lines, [{ lineId: 'r1', keep: 250, scrap: 100 }], opts)).toThrow('Line 1: 350 Sheets is more than the 300 Sheets still to decide');
    expect(() => checkReview(lines, [{ lineId: 'r1', retest: 10 }], opts)).toThrow('sent already');
    expect(() => checkReview(lines, [{ lineId: 'r1', keep: 0 }], opts)).toThrow('Give a quantity to keep, retest or scrap on at least one line');
    expect(() => checkReview(lines, [{ lineId: 'r1', keep: -1 }], opts)).toThrow('Line 1: the quantity to keep must be 0 or more');
  });

  test('retest: passed + failed = what was sent; every waiting line', () => {
    const lines = [{ id: 'r1', lineNo: 1, retestOpen: 30, uom: 'Sheets', decimals: 0 }, { id: 'r2', lineNo: 2, retestOpen: 0, uom: 'Sheets', decimals: 0 }];
    expect(checkRetest(lines, [{ lineId: 'r1', passed: 20, failed: 10 }]).get('r1')).toEqual({ passed: 20, failed: 10 });
    expect(() => checkRetest(lines, [{ lineId: 'r1', passed: 20 }])).toThrow('Line 1: passed (20) + failed (0) must be the 30 Sheets sent to retest');
    expect(() => checkRetest(lines, [])).toThrow('Give the retest result of line 1 too');
    expect(() => checkRetest(lines, [{ lineId: 'r1', passed: 30 }, { lineId: 'r2', passed: 1 }])).toThrow('Line 2 is not waiting for a retest');
  });
});

describe('replacement counts last', () => {
  const base = { ordered: 3000, closedByOthers: 0, closedShort: 0 };
  test('deliveries fill the normal quantity first; only what comes beyond it replaces, and only returns raised before', () => {
    // 1000 came, 200 rejected (R1); then 1000 more: still the normal balance, nothing replaced
    const two = allocateReplacements({ ...base, received: 1800, deliveries: [{ seq: 1, received: 1000, rejected: 200 }, { seq: 2, received: 1000, rejected: 0 }], claims: [{ key: 'R1', raisedSeq: 1, owedBefore: 200 }] });
    expect(two.get('R1')).toBe(0);
    // then 1200: 1000 normal + 200 replacement
    const three = allocateReplacements({ ...base, received: 3000, deliveries: [{ seq: 1, received: 1000, rejected: 200 }, { seq: 2, received: 1000, rejected: 0 }, { seq: 3, received: 1200, rejected: 0 }], claims: [{ key: 'R1', raisedSeq: 1, owedBefore: 200 }] });
    expect(three.get('R1')).toBe(200);
  });

  test('rejected goods in the replacement part replace nothing; the oldest return is replaced first', () => {
    const got = allocateReplacements({
      ...base, received: 2600,
      deliveries: [{ seq: 1, received: 3000, rejected: 300 }, { seq: 2, received: 300, rejected: 100 }],
      claims: [{ key: 'R2', raisedSeq: 2, owedBefore: 100 }, { key: 'R1', raisedSeq: 1, owedBefore: 300 }],
    });
    expect(got.get('R1')).toBe(200);
    expect(got.get('R2')).toBe(0);
  });

  test('a line that has everything (received + closed short) owes nothing more to a return goods came after', () => {
    const got = allocateReplacements({
      ...base, received: 2800, closedShort: 200,
      deliveries: [{ seq: 1, received: 1000, rejected: 200 }, { seq: 2, received: 2200, rejected: 200 }],
      claims: [{ key: 'R1', raisedSeq: 1, owedBefore: 200 }, { key: 'R2', raisedSeq: 2, owedBefore: 0 }],
    });
    expect(got.get('R1')).toBe(200);
    expect(got.get('R2')).toBe(0);
  });
});

describe('the supplier\'s settlement of a return', () => {
  const lines = [{ id: 'a', lineNo: 1, owed: 300, uom: 'Sheets', decimals: 0 }, { id: 'b', lineNo: 2, owed: 0, uom: 'Kg', decimals: 3 }, { id: 'c', lineNo: 3, owed: 2.5, uom: 'Kg', decimals: 3 }];
  test('the whole return one way: every owed line', () => {
    const { kind, parts } = checkSettlement(lines, { decision: 'debit_note' });
    expect([kind, [...parts]]).toEqual(['debit_note', [['a', { replacement: 0, debit: 300 }], ['c', { replacement: 0, debit: 2.5 }]]]);
    expect(() => checkSettlement(lines, { decision: 'credit' })).toThrow("The supplier's decision is replacement or debit_note");
  });
  test('split per line, exactly what is owed; every owed line decided', () => {
    const { kind, parts } = checkSettlement(lines, { lines: [{ lineId: 'a', replacement: 200, debitNote: 100 }, { lineId: 'c', replacement: 2.5 }] });
    expect([kind, parts.get('a'), parts.get('c')]).toEqual(['mixed', { replacement: 200, debit: 100 }, { replacement: 2.5, debit: 0 }]);
    expect(checkSettlement(lines, { lines: [{ lineId: 'a', replacement: 300 }, { lineId: 'c', replacement: 2.5 }] }).kind).toBe('replacement');
    expect(() => checkSettlement(lines, { lines: [{ lineId: 'a', replacement: 300 }] })).toThrow('Say how line 3 is settled');
    expect(() => checkSettlement(lines, { lines: [{ lineId: 'a', replacement: 300.5 }, { lineId: 'c', replacement: 2.5 }] })).toThrow('Line 1: 300.5 is not a quantity of Sheets');
    expect(() => checkSettlement(lines, { lines: [{ lineId: 'a', replacement: -1, debitNote: 301 }] })).toThrow('Line 1: the quantity to replace must be 0 or more');
    expect(() => checkSettlement(lines, { lines: [{ lineId: 'b', debitNote: 1 }] })).toThrow('Line 2: 0 Kg are owed');
    expect(() => checkSettlement(lines, { lines: [{ lineId: 'a', debitNote: 300 }, { lineId: 'a', debitNote: 300 }] })).toThrow('Line 1 is given twice');
    expect(() => checkSettlement(lines, { lines: [{ lineId: 'x' }] })).toThrow('A decision is for a line that is not on this return');
  });
});

describe('landed cost (the current app\'s formula)', () => {
  const lines = [{ quantity: 3000, taxable: 26220, gst: 3146.4 }, { quantity: 5, taxable: 3800, gst: 684 }];
  test('charges shared by taxable value; GST left out while it is claimed back', () => {
    expect(landedLines(lines, { charges: 500 })).toEqual([
      { unitCost: 8.88557, total: 26656.71, chargeShare: 436.71, gstInCost: 0 },
      { unitCost: 772.658228, total: 3863.29, chargeShare: 63.29, gstInCost: 0 },
    ]);
  });
  test('GST in the cost when it can\'t be claimed back; charges left out when the setting says so; by quantity when nothing is taxable', () => {
    expect(landedLines(lines, { charges: 500, gstCreditable: false })[0]).toEqual({ unitCost: 9.93437, total: 29803.11, chargeShare: 436.71, gstInCost: 3146.4 });
    expect(landedLines(lines, { charges: 500, includeCharges: false }).map((l) => l.unitCost)).toEqual([8.74, 760]);
    expect(landedLines([{ quantity: 30, taxable: 0, gst: 0 }, { quantity: 10, taxable: 0, gst: 0 }], { charges: 100 }).map((l) => l.chargeShare)).toEqual([75, 25]);
  });
  test('input tax credit from registered and SEZ suppliers only', () => {
    expect(['registered', 'sez', 'composition', 'unregistered', 'overseas'].map(itcEligible)).toEqual([true, true, false, false, false]);
  });
});
