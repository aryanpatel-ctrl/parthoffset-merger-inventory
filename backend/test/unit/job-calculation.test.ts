import { BUILT_IN_CATALOGUE } from '../../src/modules/masters/domain/operations';
/**
 * A job's material calculation (owner 2026-11-17: no material rules). Paper comes from the Job Sheet and ink from the
 * Ink Calculator, counted once for the whole sheet; everything else is what is typed on the Job Card, asked as typed,
 * once for the job. A step that uses a bought material with nothing typed is said, and stops nothing.
 */
import { describe, expect, test } from 'vitest';
import { calculateJob, CalcInput, CalcRow, enteredReminder, sharesOf } from '../../src/modules/production/domain/job-calculation';

const MM = 1 / 25.4;
const row = (rowId: string, over: Partial<CalcRow> = {}): CalcRow => ({
  rowId, sobId: rowId, orderNumber: `OR-${rowId}`, productName: rowId, ups: 4, productionQty: 1000, piecesPerPack: 100, separatedWidthIn: 300 * MM, separatedLengthIn: 200 * MM, ...over,
});
const FILM = { itemId: 'film', itemName: 'BOPP Film', quantity: 72, uom: 'Sqm', remark: 'Front, Melaclean only' };
const GLUE = { itemId: 'glue', itemName: 'Carton Glue', quantity: 5, uom: 'Kg', remark: null };
const input = (over: Partial<CalcInput> = {}): CalcInput => ({
  paper: { itemId: 'paper', name: 'FBB 350 GSM' }, paperSheets: 300, printingSheets: 330, kinds: BUILT_IN_CATALOGUE,
  rows: [row('mel'), row('eye')],
  steps: [
    { operation: 'printing', sobId: null, plannedIn: 330 }, { operation: 'lamination', sobId: 'mel', plannedIn: 1200 }, { operation: 'die_cut', sobId: 'mel', plannedIn: 1200 },
    { operation: 'pasting', sobId: 'mel', plannedIn: 1000 }, { operation: 'pasting', sobId: 'eye', plannedIn: 1000 },
  ],
  entered: [FILM, GLUE],
  ink: [{ itemId: 'cyan', itemName: 'Cyan Ink', quantity: 0.12, for: ['Cyan'] }, { itemId: 'black', itemName: 'Black Ink', quantity: 0.11, for: ['Black'] }],
  ...over,
});
const of = (d: ReturnType<typeof calculateJob>, itemId: string) => d.lines.filter((l) => l.itemId === itemId);

describe('what a job asks', () => {
  test('paper and ink are the sheet\'s, counted once however many products share it', () => {
    const d = calculateJob(input());
    expect(of(d, 'paper').map((l) => [l.quantity, l.uom, l.scope, l.methodLabel, l.source, l.how])).toEqual([[300, 'Sheets', 'shared', 'Parent-sheet calculator', 'Job Sheet', '300 parent sheets for 330 printing sheets']]);
    expect(of(d, 'cyan').map((l) => [l.quantity, l.scope, l.methodLabel])).toEqual([[0.12, 'shared', 'Ink Calculator']]);
  });

  test('what is typed on the Job Card is asked as typed, once, in its own unit, its remark saying what it is for', () => {
    const d = calculateJob(input());
    expect(of(d, 'film').map((l) => [l.quantity, l.uom, l.scope, l.orderNumber, l.operation, l.method, l.methodLabel, l.source, l.how]))
      .toEqual([[72, 'Sqm', 'shared', null, null, 'entered', 'Entered on the Job Card', 'Job Card', 'Front, Melaclean only']]);
    // No remark: the line says where it came from
    expect(of(d, 'glue').map((l) => [l.quantity, l.uom, l.how])).toEqual([[5, 'Kg', 'Entered on the Job Card']]);
    expect(d.lines.map((l) => l.itemId)).toEqual(['paper', 'cyan', 'black', 'film', 'glue']);
    expect(d.unanswered).toEqual([]);
    expect(d.notes).toEqual([]);
  });
});

describe('what is said, and stops nothing', () => {
  test('a step that uses a material with nothing typed on the card is a note, never a stop (owner 2026-11-17)', () => {
    const d = calculateJob(input({ entered: [] }));
    expect(d.notes).toEqual(['Lamination, Pasting are on this job: no other material is entered']);
    expect(d.unanswered).toEqual([]);
    expect(d.lines.map((l) => l.itemId)).toEqual(['paper', 'cyan', 'black']);
  });

  test('the reminder names only the steps that use a material, and goes once anything is typed', () => {
    expect(enteredReminder(['printing', 'die_cut', 'packing'], 0, BUILT_IN_CATALOGUE)).toBeNull();
    expect(enteredReminder(['printing', 'coating'], 0, BUILT_IN_CATALOGUE)).toBe('Coating is on this job: no other material is entered');
    expect(enteredReminder(['printing', 'coating', 'foil'], 1, BUILT_IN_CATALOGUE)).toBeNull();
  });

  test('a printed job with no ink worked out is said, and does not stop it (owner 2026-11-04)', () => {
    const none = calculateJob(input({ ink: [] }));
    expect(none.notes).toContain('Printing: no ink could be worked out. Read the imposed PDF, or set the process inks');
    expect(none.unanswered).toEqual([]);
  });
});

test('a product\'s share of what is shared is its positions on the sheet', () => {
  expect(sharesOf([{ rowId: 'a', orderNumber: 'OR-1', ups: 4 }, { rowId: 'b', orderNumber: 'OR-2', ups: 4 }, { rowId: 'c', orderNumber: 'OR-3', ups: 8 }]).map((s) => s.sharePct)).toEqual([25, 25, 50]);
});
