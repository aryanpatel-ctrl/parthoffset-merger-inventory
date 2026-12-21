/**
 * The Job Sheet's technical checks: the owner's example (a 23.3 × 18.7 PDF on a 23 × 18 sheet) warns, a page that fits
 * says nothing either way round, a Cut compares areas and never guesses a layout, what can't be checked says so; a thin
 * plate warns, an empty one doesn't; a separated sheet is all three figures or none and has to come out of the printed sheet.
 */
import { describe, expect, test } from 'vitest';
import { InkPlate, plateWarnings } from '../../src/modules/production/domain/ink-rules';
import { checkSeparated, pageAgainstSheet, separatedAgainstSheet, unseparatedLamination } from '../../src/modules/production/domain/sheet-checks';

const size = (widthIn: number, lengthIn: number) => ({ widthIn, lengthIn });
const plate = (name: string, kind: InkPlate['kind'], coveragePct: number, colour: InkPlate['colour'] = null): InkPlate => ({ name, kind, colour, coveragePct, inkedSqm: 0 });

describe('the PDF page against the sheet', () => {
  test('the owner\'s example warns, and nothing is cropped', () => {
    expect(pageAgainstSheet('front', size(23.3, 18.7), size(23, 18), 1)).toEqual(['The front PDF page is 23.3 × 18.7, bigger than the 23 × 18 sheet. Nothing is cropped: check it with prepress']);
  });

  test('a page that fits says nothing, either way round, and a dot of reading is not a warning', () => {
    expect(pageAgainstSheet('front', size(23, 18), size(23, 18), 1)).toEqual([]);
    expect(pageAgainstSheet('back', size(18, 23), size(23, 18), 1)).toEqual([]);
    expect(pageAgainstSheet('front', size(23.01, 18.01), size(23, 18), 1)).toEqual([]);
  });

  test('a Cut compares the area left, without guessing how the paper was cut', () => {
    expect(pageAgainstSheet('front', size(18, 23), size(23, 36), 2)).toEqual([]);
    expect(pageAgainstSheet('front', size(23, 36), size(23, 36), 2)[0]).toContain('bigger than one of 2 cut from the 23 × 36 paper');
  });

  test('a page far smaller than the printing sheet (one carton, not the imposed sheet) is said (owner 2026-12-12)', () => {
    // The dev demo's 13.89 × 13.89 page on a 28 × 20 sheet: 34% of it
    expect(pageAgainstSheet('front', size(13.89, 13.89), size(28, 20), 1)).toEqual(['The front PDF page is 13.89 × 13.89, much smaller than the 28 × 20 sheet: is it one carton instead of the whole printing sheet? Its ink is worked out for that page only, so it would be far too little. Upload the imposed sheet PDF']);
    // An imposed sheet a little inside the paper (gripper and margins) says nothing; nor does one of 2 cut
    expect(pageAgainstSheet('front', size(27, 19), size(28, 20), 1)).toEqual([]);
    expect(pageAgainstSheet('front', size(18, 23), size(23, 36), 2)).toEqual([]);
    expect(pageAgainstSheet('front', size(10, 10), size(23, 36), 2)[0]).toContain('much smaller than one of 2 cut from the 23 × 36 paper');
  });

  test('what can\'t be checked is said, never passed in silence', () => {
    expect(pageAgainstSheet('front', null, size(23, 18), 1)[0]).toContain('upload it again');
    expect(pageAgainstSheet('back', size(23, 18), null, 1)[0]).toContain('no width and length in its master');
  });
});

describe('plates', () => {
  test('a colour under 0.05% warns; an empty plate and a real colour do not', () => {
    const plates = [plate('Cyan', 'process', 0.03, 'c'), plate('Magenta', 'process', 0), plate('Black', 'process', 12.5, 'k')];
    expect(plateWarnings('front', plates)).toEqual(['Cyan (front) covers only 0.03%: it is left out as printers\' marks. If it is a real colour, check the PDF']);
  });

  test('a die or cut plate is said, as the ink calculation says it', () => {
    expect(plateWarnings('back', [plate('Die Line', 'technical', 2)])).toEqual(['Die Line (back) is left out: it reads as a cutting or finishing shape, not an ink']);
    expect(plateWarnings('back', [plate('Die Line', 'technical', 0)])).toEqual([]);
  });
});

describe('the separated sheet', () => {
  test('all three, none, or refused', () => {
    expect(checkSeparated({}, 'Row 1')).toEqual({ separatedWidthIn: null, separatedLengthIn: null, separatedSheetsPerParent: null });
    expect(checkSeparated({ separatedWidthIn: '', separatedLengthIn: null, separatedSheetsPerParent: '' }, 'Row 1').separatedWidthIn).toBeNull();
    expect(checkSeparated({ separatedWidthIn: 11.5, separatedLengthIn: '18', separatedSheetsPerParent: 2 }, 'Row 1')).toEqual({ separatedWidthIn: 11.5, separatedLengthIn: 18, separatedSheetsPerParent: 2 });
    expect(() => checkSeparated({ separatedWidthIn: 11.5 }, 'Row 1')).toThrow(/Row 1: give the separated sheet's width, its length and how many/);
    expect(() => checkSeparated({ separatedWidthIn: -1, separatedLengthIn: 18, separatedSheetsPerParent: 2 }, 'Row 1')).toThrow(/size in inches/);
    expect(() => checkSeparated({ separatedWidthIn: 11, separatedLengthIn: 18, separatedSheetsPerParent: 1.5 }, 'Row 1')).toThrow(/one printed sheet/);
  });

  test('stacks have to come out of the printed sheet', () => {
    const fine = { separatedWidthIn: 11.5, separatedLengthIn: 18, separatedSheetsPerParent: 2 };
    expect(separatedAgainstSheet('OR-6', fine, size(23, 18), 1)).toEqual([]);
    expect(separatedAgainstSheet('OR-6', { ...fine, separatedSheetsPerParent: 3 }, size(23, 18), 1)[0]).toContain('3 separated sheets of 11.5 × 18 don\'t fit');
    expect(separatedAgainstSheet('OR-6', { ...fine, separatedWidthIn: 19, separatedLengthIn: 19 }, size(23, 18), 1)[0]).toContain('bigger than the 23 × 18 sheet');
    expect(separatedAgainstSheet('OR-6', { ...fine, separatedWidthIn: 18, separatedLengthIn: 23, separatedSheetsPerParent: 1 }, size(23, 36), 2)).toEqual([]);
    expect(separatedAgainstSheet('OR-6', fine, null, 1)).toEqual([]);
  });
});

describe('rows printed together', () => {
  test('only a part of the sheet laminated asks those rows for their separated sheet', () => {
    const r = (orderNumber: string, laminated: boolean, separated: boolean) => ({ orderNumber, laminated, separated });
    expect(unseparatedLamination([r('OR-1', true, false), r('OR-2', true, false)])).toEqual([]);
    expect(unseparatedLamination([r('OR-1', false, false), r('OR-2', false, false)])).toEqual([]);
    expect(unseparatedLamination([r('OR-1', true, true), r('OR-2', false, false)])).toEqual([]);
    expect(unseparatedLamination([r('OR-1', true, false), r('OR-2', false, false)])).toHaveLength(1);
  });
});
