import { describe, expect, test } from 'vitest';
import { judge, judgeAll, specOf } from '../../src/modules/manufacturing/domain/qc-readings';

describe('QC readings (ERPNext: Quality Inspection readings against the template)', () => {
  const gsm = { parameter: 'GSM', numeric: true, min: 290, max: 310, unit: 'g/m²' };
  const colour = { parameter: 'Colour', numeric: false, expected: 'Matches OK sheet' };
  const look = { parameter: 'Look', numeric: false };

  test('a numeric parameter passes with every reading within its min and max; none, or one outside, fails', () => {
    expect(judge({ ...gsm, readings: [295, 300, 308] })).toBe('pass');
    expect(judge({ ...gsm, readings: [295, 312] })).toBe('fail');
    expect(judge({ ...gsm, readings: [] })).toBe('fail');
    expect(judge({ ...gsm, readings: [null, 300] })).toBe('pass');
    expect(judge({ parameter: 'Caliper', numeric: true, min: 0.4, readings: [0.45] })).toBe('pass');
    expect(judge({ parameter: 'Caliper', numeric: true, max: 0.4, readings: [0.45] })).toBe('fail');
  });

  test('a text parameter is its expected value, case and spaces aside; one with none, and a manual row, keep the result given', () => {
    expect(judge({ ...colour, value: '  matches ok   SHEET' })).toBe('pass');
    expect(judge({ ...colour, value: 'off shade' })).toBe('fail');
    expect(judge({ ...look, result: 'na' })).toBe('na');
    expect(judge({ ...gsm, readings: [400], manual: true, result: 'pass' })).toBe('pass');
  });

  test('every parameter of the list judged from what is given; a manual one needs its result; readings are numbers, 10 at most', () => {
    const out = judgeAll([gsm, colour, look], [{ parameter: 'gsm', readings: [300] }, { parameter: 'Colour', value: 'Matches OK sheet' }, { parameter: 'Look', result: 'fail' }]);
    expect([out.error, out.rows.map((r) => r.result)]).toEqual([null, ['pass', 'pass', 'fail']]);
    expect(judgeAll([look], []).error).toBe('Look: pass, fail or not applicable');
    expect(judgeAll([gsm], [{ parameter: 'GSM', readings: [Number('x')] }]).error).toBe('GSM: a reading is a number');
    expect(judgeAll([gsm], [{ parameter: 'GSM', readings: Array(11).fill(300) }]).error).toBe('GSM: at most 10 readings');
  });

  test('a request saying "manual" with a pass does not skip a number\'s min and max, nor an expected text', () => {
    const out = judgeAll([gsm, colour], [{ parameter: 'GSM', manual: true, result: 'pass' }, { parameter: 'Colour', manual: true, result: 'pass', value: 'off shade' }]);
    expect([out.error, out.rows.map((r) => [r.manual, r.result])]).toEqual([null, [[false, 'fail'], [false, 'fail']]]);
    expect(judgeAll([gsm], [{ parameter: 'GSM', manual: true, result: 'pass', readings: [400] }]).rows[0].result).toBe('fail');
  });

  test('what a parameter asks, in words', () => {
    expect([specOf(gsm), specOf(colour), specOf(look), specOf({ parameter: 'x', numeric: true, min: 2 })]).toEqual(['290 to 310 g/m²', 'Is "Matches OK sheet"', 'Judged by hand', 'At least 2']);
  });
});
