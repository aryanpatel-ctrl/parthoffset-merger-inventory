/** Material rules (no database, decision 18): what a job's rules ask, per sheet, m², piece or plate, on each side */
import { describe, expect, test } from 'vitest';
import { DomainError } from '../../src/core/domain-error';
import { checkBasis, JobFigures, MaterialRule, materialsFor, normBasisOf, normQuantityOf } from '../../src/modules/masters/domain/material-norms';

const refusal = (work: () => unknown) => {
  try {
    work();
    return null;
  } catch (e) {
    return e instanceof DomainError ? e.message : String(e);
  }
};

const side = (over: Record<string, unknown> = {}) => ({ colors: { c: false, m: false, y: false, k: false, pantone: false }, pantoneInkIds: [], coatingIds: [], laminationIds: [], foils: false, spotUv: false, ...over });
const cmyk = { c: true, m: true, y: true, k: true, pantone: false };
const rule = (over: Partial<MaterialRule>): MaterialRule => ({ id: 'r', operation: 'printing', processOptionId: null, optionName: null, itemId: 'item', itemName: 'Item', basis: 'per_sheet', quantity: 1, uom: 'Nos', ...over });
const job = (sobs: JobFigures['process']['sobs'], over: Partial<JobFigures> = {}): JobFigures => ({
  printingSheets: 1000, sheetAreaSqm: 0.5, process: { paperCut: 1, sobs }, piecesBySob: new Map(sobs.map((s, i) => [s.sobId, (i + 1) * 4000])), ...over,
});
const sob = (n: number, over: Record<string, unknown> = {}) => ({ sobId: `sob-${n}`, sobNumber: `SOB-${n}`, processSide: 'front', front: side({ colors: cmyk }), back: side(), finishing: {}, ...over });

describe('what a job\'s rules ask', () => {
  test('both sides laminated count twice; a rule of another option is not asked; per piece counts the SOBs that ask it', () => {
    const both = job([sob(1, { processSide: 'both', front: side({ colors: cmyk, laminationIds: ['gloss'] }), back: side({ colors: { ...cmyk, c: false }, laminationIds: ['gloss'] }), finishing: { pestingId: 'side' } }), sob(2)]);
    const out = materialsFor(both, [
      rule({ id: 'film', operation: 'lamination', processOptionId: 'gloss', optionName: 'Gloss', itemId: 'film', basis: 'per_sqm', quantity: 1.1, uom: 'Sqm' }),
      rule({ id: 'matt', operation: 'lamination', processOptionId: 'matt', optionName: 'Matt', itemId: 'mattFilm', basis: 'per_sqm', quantity: 1.1, uom: 'Sqm' }),
      rule({ id: 'glue', operation: 'pasting', itemId: 'glue', basis: 'per_piece', quantity: 0.0005, uom: 'Kg' }),
      rule({ id: 'pack', operation: 'packing', itemId: 'box', basis: 'per_piece', quantity: 0.01, uom: 'Nos' }),
    ]);
    expect(out.lines.map((l) => [l.ruleId, l.quantity])).toEqual([['film', 1100], ['glue', 2], ['pack', 120]]);
    expect(out.lines[0].for).toBe('Lamination (Gloss): 1.1 Sqm per m² of printing sheet × 500 m² × 2 sides');
    expect(out.skipped).toEqual([]);
  });

  test('plates: every colour the ganged sheet prints on a side, once (process colours, each Pantone); a coated side one plate', () => {
    const ganged = job([
      sob(1, { processSide: 'both', front: side({ colors: { ...cmyk, pantone: true }, pantoneInkIds: ['186c'], coatingIds: ['drip'] }), back: side({ colors: { c: false, m: false, y: false, k: true, pantone: false } }) }),
      sob(2, { processSide: 'both', front: side({ colors: { ...cmyk, pantone: true }, pantoneInkIds: ['186c', '032c'], coatingIds: ['drip'] }), back: side({ colors: { c: false, m: false, y: false, k: true, pantone: false } }) }),
    ]);
    const out = materialsFor(ganged, [
      rule({ id: 'ctp', operation: 'printing', basis: 'per_plate', quantity: 1, uom: 'Nos' }),
      rule({ id: 'coat', operation: 'coating', processOptionId: 'drip', optionName: 'Drip off', basis: 'per_plate', quantity: 1, uom: 'Nos' }),
    ]);
    // Front: C, M, Y, K, 186C, 032C = 6; back: K = 1
    expect(out.lines.map((l) => [l.ruleId, l.quantity, l.for])).toEqual([
      ['ctp', 7, 'Printing: 1 Nos per plate × 7 plates'], ['coat', 1, 'Coating (Drip off): 1 Nos per plate × 1 plates'],
    ]);
  });

  test('per sheet, per side for foils; nothing asked of an operation the job does not run; a per-m² rule without a sheet size is said', () => {
    const foiled = job([sob(1, { front: side({ colors: cmyk, foils: true }) })], { sheetAreaSqm: null });
    const out = materialsFor(foiled, [
      rule({ id: 'foil', operation: 'foil', itemId: 'foil', basis: 'per_sheet', quantity: 0.02, uom: 'Mtr' }),
      rule({ id: 'uv', operation: 'spot_uv', itemId: 'uv', basis: 'per_sheet', quantity: 0.001, uom: 'Kg' }),
      rule({ id: 'film', operation: 'printing', itemName: 'Plate film', itemId: 'film', basis: 'per_sqm', quantity: 1, uom: 'Sqm' }),
    ]);
    expect(out.lines.map((l) => [l.ruleId, l.quantity])).toEqual([['foil', 20]]);
    expect(out.skipped).toEqual(['Printing: Plate film is per m², and the paper has no sheet size']);
  });

  test('the basis and quantity: a plate only for printing and coating; a quantity above 0, 6 decimals at most', () => {
    expect(normBasisOf('per_sqm')).toBe('per_sqm');
    expect(refusal(() => normBasisOf('per_year'))).toBe('The quantity is per_sheet, per_sqm, per_piece, per_plate, per_impression, fixed_setup, per_kg (not per_year)');
    expect(refusal(() => checkBasis('lamination', 'per_plate'))).toBe('Lamination makes no plates: its quantity is per sheet, per m² or per piece');
    expect(checkBasis('coating', 'per_plate')).toBeUndefined();
    expect([normQuantityOf('0.0005'), normQuantityOf(1.05)]).toEqual([0.0005, 1.05]);
    expect(refusal(() => normQuantityOf(0))).toBe('The quantity per basis is a number above 0');
    expect(refusal(() => normQuantityOf(0.0000001))).toBe('The quantity per basis has at most 6 decimals');
  });
});

describe('the bases of phase 2 and the allowance', () => {
  const printed = job([sob(1)]); // 4 colours on the front, 1,000 sheets
  test('per impression is sheets × passes: 4 colours on a 2-colour press take 2 passes', () => {
    const r = rule({ basis: 'per_impression', quantity: 0.01, uom: 'Ltr' });
    expect(materialsFor({ ...printed, coloursPerPass: 2 }, [r]).lines[0]).toMatchObject({ quantity: 20, for: expect.stringContaining('1,000 sheets × 2 passes') });
    expect(materialsFor({ ...printed, coloursPerPass: 4 }, [r]).lines[0].quantity).toBe(10);
    expect(materialsFor({ ...printed, coloursPerPass: null }, [r]).lines[0].quantity).toBe(10);
  });
  test('a fixed setup is one amount whatever the run', () => {
    const r = rule({ basis: 'fixed_setup', quantity: 2, uom: 'Ltr' });
    expect(materialsFor(printed, [r]).lines[0]).toMatchObject({ quantity: 2, for: expect.stringContaining('this job') });
    expect(materialsFor({ ...printed, printingSheets: 90000 }, [r]).lines[0].quantity).toBe(2);
  });
  test('per Kg goes by the weight of the sheets, and is said when the paper has no size or GSM', () => {
    const r = rule({ basis: 'per_kg', quantity: 0.5, uom: 'Kg', itemName: 'Glue' });
    expect(materialsFor({ ...printed, sheetsKg: 150 }, [r]).lines[0].quantity).toBe(75);
    expect(materialsFor({ ...printed, sheetsKg: null }, [r])).toMatchObject({ lines: [], skipped: [expect.stringContaining('Glue is per Kg')] });
  });
  test('the allowance adds on top, and an empty one changes nothing', () => {
    const r = rule({ basis: 'per_sheet', quantity: 0.1, uom: 'Kg', wastePct: 5 });
    expect(materialsFor(printed, [r]).lines[0]).toMatchObject({ quantity: 105, for: expect.stringContaining('+ 5% allowance') });
    expect(materialsFor(printed, [rule({ basis: 'per_sheet', quantity: 0.1, uom: 'Kg' })]).lines[0].quantity).toBe(100);
  });
});

describe('a rate per 1,000', () => {
  test('2.5 Kg per 1,000 pieces on 4,000 pieces is 10 Kg, said in words', () => {
    const out = materialsFor(job([sob(1, { finishing: { pestingId: 'side' } })], { piecesBySob: new Map([['sob-1', 4000]]) }), [rule({ operation: 'pasting', basis: 'per_piece', quantity: 2.5, ratePer: 1000, uom: 'Kg' })]);
    expect(out.lines[0]).toMatchObject({ quantity: 10, for: expect.stringContaining('for each 1,000') });
  });
  test('none set is per one, as before', () => {
    expect(materialsFor(job([sob(1)]), [rule({ basis: 'per_sheet', quantity: 2, uom: 'Kg' })]).lines[0].quantity).toBe(2000);
  });
});
