/**
 * A job's material calculation. The golden case is the owner's Melaclean example: 1,200 laminated sheets of 300 × 200 mm on
 * one side is 72 SQM of film, 2.5 Kg of glue per 1,000 cartons is 2.5 Kg, and 10 boxes per 1,000 is 10, each from its
 * approved material rule. Paper and ink are counted once for the whole sheet; a product's film follows its own stream;
 * what no rule answers is said.
 */
import { describe, expect, test } from 'vitest';
import { calculateJob, CalcInput, CalcRow, sharesOf } from '../../src/modules/production/domain/job-calculation';
import type { MaterialRule } from '../../src/modules/masters/domain/material-norms';

const MM = 1 / 25.4;
const side = (over: Record<string, unknown> = {}) => ({ colors: { c: true, m: true, y: true, k: true, pantone: false }, pantoneInkIds: [], coatingIds: [], laminationIds: [], foils: false, spotUv: false, ...over });
const sob = (sobId: string, laminated: boolean) => ({ sobId, sobNumber: sobId, processSide: 'front', front: side(laminated ? { laminationIds: ['bopp'] } : {}), back: side({ colors: {} }), finishing: { dieCut: true, pestingId: 'side' } }) as unknown as CalcInput['sobs'][number];
const rule = (id: string, over: Partial<MaterialRule>): MaterialRule => ({ id, operation: 'printing', processOptionId: null, optionName: null, itemId: id, itemName: id, basis: 'per_piece', quantity: 1, uom: 'Kg', ratePer: 1, wastePct: null, ...over });
const FILM = rule('film', { itemName: 'BOPP Film', operation: 'lamination', basis: 'per_sqm', quantity: 1, uom: 'Sqm' });
const GLUE = rule('glue', { itemName: 'Carton Glue', operation: 'pasting', basis: 'per_piece', quantity: 2.5, ratePer: 1000, uom: 'Kg' });
const BOX = rule('box', { itemName: 'Packing Box', operation: 'packing', basis: 'per_piece', quantity: 10, ratePer: 1000, uom: 'Pcs' });
const row = (rowId: string, over: Partial<CalcRow> = {}): CalcRow => ({
  rowId, sobId: rowId, orderNumber: `OR-${rowId}`, productName: rowId, ups: 4, productionQty: 1000, piecesPerPack: 100, separatedWidthIn: 300 * MM, separatedLengthIn: 200 * MM, ...over,
});
const input = (over: Partial<CalcInput> = {}): CalcInput => ({
  paper: { itemId: 'paper', name: 'FBB 350 GSM', gsm: 350 }, paperSheets: 300, printingSheets: 300, sheetAreaSqm: 0.3, paperCut: 1, coloursPerPass: 4,
  sobs: [sob('mel', true), sob('eye', false)],
  rows: [row('mel'), row('eye')],
  steps: [
    { operation: 'printing', sobId: null, plannedIn: 300 }, { operation: 'gang_separation', sobId: null, plannedIn: 300 },
    { operation: 'lamination', sobId: 'mel', plannedIn: 1200 }, { operation: 'die_cut', sobId: 'mel', plannedIn: 1200 }, { operation: 'pasting', sobId: 'mel', plannedIn: 1000 }, { operation: 'packing', sobId: 'mel', plannedIn: 1000 },
    { operation: 'die_cut', sobId: 'eye', plannedIn: 1200 }, { operation: 'pasting', sobId: 'eye', plannedIn: 1000 }, { operation: 'packing', sobId: 'eye', plannedIn: 1000 },
  ],
  planned: true, planBlocks: [], rules: [FILM, GLUE, BOX], ink: [{ itemId: 'cyan', itemName: 'Cyan Ink', quantity: 0.12, for: ['Cyan'] }, { itemId: 'black', itemName: 'Black Ink', quantity: 0.11, for: ['Black'] }],
  roundUp: (q) => Math.ceil(q * 1000 - 1e-9) / 1000, ...over,
});
const of = (d: ReturnType<typeof calculateJob>, itemId: string, order?: string) => d.lines.filter((l) => l.itemId === itemId && (!order || l.orderNumber === order));

describe('the owner\'s Melaclean example', () => {
  test('72 SQM of film, 2.5 Kg of glue, 10 boxes, each with its method and source', () => {
    const d = calculateJob(input());
    expect(of(d, 'film').map((l) => [l.quantity, l.uom, l.scope, l.orderNumber, l.methodLabel, l.source])).toEqual([[72, 'Sqm', 'product', 'OR-mel', 'Area-based calculator', 'Material rule']]);
    expect(of(d, 'glue', 'OR-mel').map((l) => [l.quantity, l.methodLabel])).toEqual([[2.5, 'Consumption rate']]);
    expect(of(d, 'box', 'OR-mel').map((l) => [l.quantity, l.methodLabel])).toEqual([[10, 'Consumption rate']]);
    expect(d.unanswered).toEqual([]);
  });

  test('paper and ink are the sheet\'s, counted once however many products share it', () => {
    const d = calculateJob(input());
    expect(of(d, 'paper').map((l) => [l.quantity, l.scope, l.methodLabel, l.source])).toEqual([[300, 'shared', 'Parent-sheet calculator', 'Job Sheet']]);
    expect(of(d, 'cyan').map((l) => [l.quantity, l.scope, l.methodLabel])).toEqual([[0.12, 'shared', 'Ink Calculator']]);
  });

  test('film follows only the product laminated; each product\'s glue and box stay its own', () => {
    const d = calculateJob(input());
    expect(of(d, 'film', 'OR-eye')).toEqual([]);
    expect(of(d, 'glue').map((l) => l.orderNumber)).toEqual(['OR-mel', 'OR-eye']);
  });
});

describe('where a quantity comes from', () => {
  test('a material at a shared step is counted once for the whole sheet', () => {
    const wash = rule('wash', { itemName: 'Wash', operation: 'printing', basis: 'fixed_setup', quantity: 2, uom: 'Ltr' });
    const d = calculateJob(input({ rules: [wash, FILM, GLUE, BOX] }));
    expect(of(d, 'wash').map((l) => [l.quantity, l.scope, l.source])).toEqual([[2, 'shared', 'Material rule']]);
  });

  test('the approved rule answers; no rule, it is said and not guessed', () => {
    const film = rule('rule-film', { itemName: 'Rule Film', operation: 'lamination', basis: 'per_sqm', quantity: 1.1, uom: 'Sqm' });
    expect(of(calculateJob(input({ rules: [film, GLUE, BOX] })), 'rule-film').map((l) => [l.quantity, l.source])).toEqual([[79.2, 'Material rule']]);
    expect(calculateJob(input({ rules: [GLUE, BOX] })).unanswered).toEqual(['OR-mel: no material rule says what Lamination uses']);
  });

  test('a printed job with no ink worked out is said, and does not stop it (owner 2026-11-04)', () => {
    const none = calculateJob(input({ ink: [] }));
    expect(none.notes).toContain('Printing: no ink could be worked out. Read the imposed PDF, or set the process inks');
    expect(none.unanswered).toEqual([]);
    expect(calculateJob(input()).unanswered).toEqual([]);
    expect(calculateJob(input({ planned: false, planBlocks: ['Box has no active routing at this plant'] })).unanswered).toContain("The job's steps are not planned, so its materials are not all known: Box has no active routing at this plant");
  });

  test('a rule\'s waste is added', () => {
    const wasted = calculateJob(input({ rules: [{ ...FILM, wastePct: 5 }, GLUE, BOX] }));
    expect(of(wasted, 'film')[0].quantity).toBe(75.6);
  });
});

test('a step its routing always runs is calculated though no SOB asks it: its rule answers it, and without one it is said', () => {
  const glue = rule('rule-glue', { itemName: 'Rule Glue', operation: 'pasting', basis: 'per_piece', quantity: 2.5, ratePer: 1000, uom: 'Kg' });
  const plain = (sobId: string) => ({ ...sob(sobId, false), finishing: { dieCut: true } }) as unknown as CalcInput['sobs'][number];
  const steps = [{ operation: 'printing' as const, sobId: null, plannedIn: 300 }, { operation: 'pasting' as const, sobId: 'a', plannedIn: 1000 }];
  const d = calculateJob(input({ sobs: [plain('a')], rows: [row('a')], steps, rules: [glue] }));
  expect(d.lines.filter((l) => l.itemId === 'rule-glue').map((l) => [l.quantity, l.orderNumber, l.source])).toEqual([[2.5, 'OR-a', 'Material rule']]);
  expect(calculateJob(input({ sobs: [plain('a')], rows: [row('a')], steps, rules: [] })).unanswered).toEqual(['OR-a: no material rule says what Pasting uses']);
});

test('a product\'s share of what is shared is its positions on the sheet', () => {
  expect(sharesOf([{ rowId: 'a', orderNumber: 'OR-1', ups: 4 }, { rowId: 'b', orderNumber: 'OR-2', ups: 4 }, { rowId: 'c', orderNumber: 'OR-3', ups: 8 }]).map((s) => s.sharePct)).toEqual([25, 25, 50]);
});
