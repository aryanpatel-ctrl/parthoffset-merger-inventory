import { describe, expect, test } from 'vitest';
import { lotStanding, markPoints, qcFinishWhy, splitWhy, TemplatePoint } from '../../src/modules/manufacturing/domain/in-process-qc-rules';

const printing: TemplatePoint[] = [
  { parameter: 'Registration', numeric: false, min: null, max: null, expected: 'Pass', unit: null },
  { parameter: 'Shade', numeric: false, min: null, max: null, expected: 'Pass', unit: null },
  { parameter: 'Carton length', numeric: true, min: 199.5, max: 200.5, expected: null, unit: 'mm' },
];

describe('in-process QC rules (PDF pages 12, 25, 32)', () => {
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
    expect(after).toMatchObject({ pending: 0, accepted: 988, held: 0, rework: 0, rejected: 12, word: '988 accepted, 12 rejected' });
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
});
