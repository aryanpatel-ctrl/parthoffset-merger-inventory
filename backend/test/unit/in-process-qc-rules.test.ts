import { describe, expect, test } from 'vitest';
import { decisionWhy, lotStanding, makeUpShare, markPoints, readingsOf, piecesShort, qcFinishWhy, splitWhy, TemplatePoint } from '../../src/modules/manufacturing/domain/in-process-qc-rules';

const printing: TemplatePoint[] = [
  { parameter: 'Registration', numeric: false, min: null, max: null, expected: 'Pass', unit: null },
  { parameter: 'Shade', numeric: false, min: null, max: null, expected: 'Pass', unit: null },
  { parameter: 'Carton length', numeric: true, min: 199.5, max: 200.5, expected: null, unit: 'mm' },
];

describe('in-process QC rules (PDF pages 12, 25, 32)', () => {
  test('a point read on several samples (0368): every sample is asked, each within the limits, their average kept with the target and the instrument', () => {
    const shade: TemplatePoint[] = [{ parameter: 'Delta-E', numeric: true, min: null, max: 2, expected: null, unit: 'dE', target: 1, instrument: 'Spectrophotometer', samples: 3 }];
    const ok = markPoints(shade, [{ parameter: 'Delta-E', value: '0.8, 1.2 1.6' }]);
    expect(ok.result).toBe('approved');
    expect(ok.marks[0]).toMatchObject({ value: '0.8, 1.2, 1.6', pass: true, readings: [0.8, 1.2, 1.6], average: 1.2, target: 1, instrument: 'Spectrophotometer' });
    // One sample outside: the point fails though the average is inside
    const bad = markPoints(shade, [{ parameter: 'Delta-E', value: [0.5, 0.5, 2.4] }]);
    expect([bad.result, bad.marks[0].pass, bad.marks[0].average]).toEqual(['rejected', false, 1.1333]);
    // Too few or too many readings, or one that is not a number: asked again
    expect(markPoints(shade, [{ parameter: 'Delta-E', value: '0.8, 1.2' }]).missing).toEqual(['Delta-E (3 readings)']);
    expect(markPoints(shade, [{ parameter: 'Delta-E', value: '0.8, 1.2, 1, 1' }]).missing).toEqual(['Delta-E (3 readings)']);
    expect(markPoints(shade, [{ parameter: 'Delta-E', value: '0.8, x, 1' }]).missing).toEqual(['Delta-E (3 readings)']);
    expect(readingsOf(' 1; 2 ,3 ')).toEqual([1, 2, 3]);
    expect(readingsOf(4.5)).toEqual([4.5]);
  });

  test('every point passed gives Approved; a number outside its limits is a Fail; an empty point is asked', () => {
    expect(markPoints(printing, [{ parameter: 'Registration', value: 'pass' }, { parameter: 'shade', value: 'Pass' }, { parameter: 'Carton length', value: '200.2' }]).result).toBe('approved');
    const out = markPoints(printing, [{ parameter: 'Registration', value: 'Pass' }, { parameter: 'Shade', value: 'Pass' }, { parameter: 'Carton length', value: 201 }]);
    expect(out.result).toBe('rejected');
    expect(out.marks.find((m) => m.parameter === 'Carton length')).toMatchObject({ value: '201', pass: false });
    expect(markPoints(printing, [{ parameter: 'Registration', value: 'Fail' }, { parameter: 'Shade', value: 'Pass' }, { parameter: 'Carton length', value: 200 }]).result).toBe('rejected');
    const empty = markPoints(printing, [{ parameter: 'Registration', value: 'Pass' }, { parameter: 'Carton length', value: '' }]);
    expect(empty.missing).toEqual(['Shade', 'Carton length']);
    expect(empty.result).toBe('rejected');
    // Edges are inside the limits
    expect(markPoints(printing, [{ parameter: 'Registration', value: 'Pass' }, { parameter: 'Shade', value: 'Pass' }, { parameter: 'Carton length', value: 199.5 }]).result).toBe('approved');
  });

  test('a lot: 1,000 checked, 900 accepted and 100 held; the held 100 later pass; nothing left waiting', () => {
    const lot = lotStanding(1000, [{ kind: 'lot', fromBucket: null, quantity: 1000, accepted: 900, held: 100, rework: 0, rejected: 0 }]);
    expect(lot).toMatchObject({ pending: 0, accepted: 900, held: 100, rework: 0, rejected: 0, word: 'Held (900 accepted, 100 held)' });
    const after = lotStanding(1000, [
      { kind: 'lot', fromBucket: null, quantity: 1000, accepted: 900, held: 100, rework: 0, rejected: 0 },
      { kind: 'recheck', fromBucket: 'held', quantity: 100, accepted: 60, held: 0, rework: 30, rejected: 10 },
      { kind: 'recheck', fromBucket: 'rework', quantity: 30, accepted: 28, held: 0, rework: 0, rejected: 2 },
    ]);
    expect(after).toMatchObject({ pending: 0, accepted: 988, held: 0, rework: 0, rejected: 12, word: 'Rejected: decide (988 accepted, 12 rejected)' });
    expect(lotStanding(500, []).word).toBe('Waiting for QC');
  });

  test('the split adds up, a failed point accepts nothing, a hold says why, rework only where the process allows it', () => {
    const base = { kind: 'lot' as const, result: 'approved' as const, available: 1000, quantity: 1000, accepted: 900, held: 100, rework: 0, rejected: 0, holdReason: 'Shade to confirm', reworkAllowed: true };
    expect(splitWhy(base)).toBeNull();
    expect(splitWhy({ ...base, held: 90 })).toMatch(/add up to 990/);
    expect(splitWhy({ ...base, quantity: 1001, accepted: 901 })).toMatch(/Only 1000/);
    expect(splitWhy({ ...base, result: 'rejected' })).toMatch(/nothing can be accepted/);
    expect(splitWhy({ ...base, holdReason: null })).toMatch(/why it is held/);
    expect(splitWhy({ ...base, held: 0, rework: 100, reworkAllowed: false })).toMatch(/sends nothing to rework/);
    expect(splitWhy({ ...base, accepted: 899.5, held: 100.5 })).toMatch(/whole number/);
    expect(splitWhy({ ...base, available: 0 })).toMatch(/Nothing of this lot/);
    // The PDF test: 900 released; a further one before the hold is decided finds nothing waiting
    expect(splitWhy({ ...base, available: 0, quantity: 1, accepted: 1, held: 0 })).toMatch(/Nothing of this lot is waiting/);
    expect(splitWhy({ ...base, kind: 'first_sheet', quantity: 0, accepted: 0, held: 0 })).toBeNull();
  });

  test('an operation finishes only once QC has accounted for every lot', () => {
    expect(qcFinishWhy([{ entryNo: 1, standing: lotStanding(1000, [{ kind: 'lot', fromBucket: null, quantity: 1000, accepted: 900, held: 100, rework: 0, rejected: 0 }]) }, { entryNo: 2, standing: lotStanding(200, []) }]))
      .toBe('QC first: 200 wait for QC (entry 2); 100 held (entry 1)');
    expect(qcFinishWhy([{ entryNo: 1, standing: lotStanding(1000, [{ kind: 'lot', fromBucket: null, quantity: 1000, accepted: 1000, held: 0, rework: 0, rejected: 0 }]) }])).toBeNull();
  });

  test('rejected sheets are decided (owner 2026-12-26): sorted good and use as is go on, rework is checked again, scrap is counted', () => {
    const lot = { kind: 'lot' as const, fromBucket: null, quantity: 1000, accepted: 980, held: 0, rework: 0, rejected: 20 };
    const st = lotStanding(1000, [lot], [{ quantity: 20, sorted: 8, useAsIs: 2, rework: 5, scrap: 5 }]);
    expect(st).toMatchObject({ accepted: 990, rejected: 0, rework: 5, sorted: 8, useAsIs: 2, scrapped: 5, word: 'Rework (990 accepted (2 used as is), 5 in rework, 5 scrapped)' });
    // Its rework checked again: 4 pass, 1 rejected, which waits for its own decision
    const again = lotStanding(1000, [lot, { kind: 'recheck', fromBucket: 'rework', quantity: 5, accepted: 4, held: 0, rework: 0, rejected: 1 }], [{ quantity: 20, sorted: 8, useAsIs: 2, rework: 5, scrap: 5 }]);
    expect([again.rejected, again.accepted, again.word]).toEqual([1, 994, 'Rejected: decide (994 accepted (2 used as is), 1 rejected, 5 scrapped)']);
    expect(qcFinishWhy([{ entryNo: 3, standing: again }])).toBe('QC first: 1 rejected wait for a decision (entry 3)');
    // Part decided: the rest still waits
    expect(lotStanding(1000, [lot], [{ quantity: 15, sorted: 0, useAsIs: 0, rework: 0, scrap: 15 }]).rejected).toBe(5);
  });

  test('a decision adds up to the rejected decided, uses as is only with why, reworks only where the process allows it', () => {
    const base = { available: 20, quantity: 20, sorted: 8, useAsIs: 2, rework: 5, scrap: 5, concession: 'Customer OK', reworkAllowed: true };
    expect(decisionWhy(base)).toBeNull();
    expect(decisionWhy({ ...base, scrap: 4 })).toMatch(/add up to 19: they must make the 20 rejected/);
    expect(decisionWhy({ ...base, concession: ' ' })).toMatch(/why it is used as is/);
    expect(decisionWhy({ ...base, useAsIs: 0, sorted: 10, concession: null })).toBeNull();
    expect(decisionWhy({ ...base, reworkAllowed: false })).toMatch(/sends nothing to rework/);
    expect(decisionWhy({ ...base, quantity: 21, scrap: 6 })).toBe('Only 20 rejected wait for a decision (21 given)');
    expect(decisionWhy({ ...base, available: 0 })).toBe('Nothing rejected on this lot waits for a decision');
    expect(decisionWhy({ ...base, sorted: 7.5, scrap: 5.5 })).toMatch(/whole number/);
  });

  test('pieces short by scrap: its sheets as the last operation\'s output, rounded up; a make-up\'s share of the plan', () => {
    expect(piecesShort(3, 1000, 8000)).toBe(24);
    expect(piecesShort(5, 3000, 1000)).toBe(2);
    expect(piecesShort(0, 1000, 8000)).toBe(0);
    expect(piecesShort(7, 0, 8000)).toBe(7);
    expect(makeUpShare(1100, 24, 8000, true)).toBe(4);
    expect(makeUpShare(12.5, 24, 8000, false)).toBe(0.038);
    expect(makeUpShare(1100, 8000, 8000, true)).toBe(1100);
  });
});
