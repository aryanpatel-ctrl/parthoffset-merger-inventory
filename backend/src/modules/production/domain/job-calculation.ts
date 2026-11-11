import { JobFigures, materialsFor, MaterialRule, USES_MATERIAL } from '../../masters/domain/material-norms';
import { OPERATION_KINDS, OperationKind, ProcessAsked } from '../../masters/domain/operations';

/**
 * A job's material calculation (final flow stage 9; no database): the approved material rules, the Job Sheet's parameters,
 * the planned steps and the Ink Calculator brought together. Paper and ink are the sheet's, counted once. A material used at
 * a step all products share is counted once; one used at a product's own step is that product's, on the planned input of
 * that step and its separated sheet. What no rule answers is said, never guessed. Quantities come from materialsFor, the
 * one calculator of bases.
 */
export const CALCULATOR_VERSION = 1;
const SQM_PER_SQ_IN = 0.0254 ** 2;

/** How a line's quantity is worked out, in the factory's words. Follows from the line, so it can't disagree with it */
export const CALCULATION_METHODS = { parent_sheet: 'Parent-sheet calculator', ink: 'Ink Calculator', area: 'Area-based calculator', rate: 'Consumption rate' } as const;
export type CalculationMethod = keyof typeof CALCULATION_METHODS;
/** A material rule's line: by area on a quantity per square metre, at a rate otherwise */
const methodOf = (basis: string): CalculationMethod => (basis === 'per_sqm' ? 'area' : 'rate');

export type CalcScope = 'shared' | 'product';
export interface CalcRow {
  rowId: string; sobId: string; orderNumber: string; productName: string; ups: number; productionQty: number; piecesPerPack: number | null;
  separatedWidthIn: number | null; separatedLengthIn: number | null;
}
export interface CalcStep { operation: OperationKind; sobId: string | null; plannedIn: number }
export interface CalcInput {
  paper: { itemId: string; name: string; gsm: number | null }; paperSheets: number; printingSheets: number; sheetAreaSqm: number | null; paperCut: number;
  coloursPerPass: number | null; sobs: ProcessAsked['sobs']; rows: CalcRow[]; steps: CalcStep[]; rules: MaterialRule[];
  ink: { itemId: string; itemName: string; quantity: number; for: string[] }[];
  /** Its steps are planned from its routing; if not, `steps` are what its process asks, on the sheet's quantities */
  planned: boolean;
  /** What stands in the way of its steps being planned */
  planBlocks: string[];
  /** Up to the item's unit, as the MR asks it */
  roundUp: (quantity: number, uom: string) => number;
}
export interface CalcLine {
  scope: CalcScope; orderNumber: string | null; rowId: string | null; itemId: string; itemName: string; operation: string | null; operationLabel: string | null;
  quantity: number; uom: string; method: CalculationMethod; methodLabel: string; source: string; how: string;
}

const line = (l: Omit<CalcLine, 'operationLabel' | 'methodLabel'>): CalcLine => ({ ...l, operationLabel: l.operation ? OPERATION_KINDS[l.operation as OperationKind].label : null, methodLabel: CALCULATION_METHODS[l.method] });

/** A product's share of what the sheet shares: the positions it takes on it. For costing and tracing, never more demand */
export const sharesOf = (rows: { rowId: string; orderNumber: string; ups: number }[]) => {
  const total = rows.reduce((t, r) => t + r.ups, 0);
  return rows.map((r) => ({ rowId: r.rowId, orderNumber: r.orderNumber, ups: r.ups, sharePct: total ? Math.round((r.ups / total) * 10000) / 100 : 0 }));
};

export const calculateJob = (input: CalcInput) => {
  const lines: CalcLine[] = [];
  const notes: string[] = [];
  const unanswered: string[] = [];
  const { steps, rows, sobs } = input;

  // Paper and ink: the sheet's, once
  lines.push(line({ scope: 'shared', orderNumber: null, rowId: null, itemId: input.paper.itemId, itemName: input.paper.name, operation: 'printing', quantity: input.paperSheets, uom: 'Sheets', method: 'parent_sheet', source: 'Job Sheet', how: `${input.paperSheets.toLocaleString('en-IN')} parent sheets for ${input.printingSheets.toLocaleString('en-IN')} printing sheets` }));
  for (const i of input.ink) lines.push(line({ scope: 'shared', orderNumber: null, rowId: null, itemId: i.itemId, itemName: i.itemName, operation: 'printing', quantity: i.quantity, uom: 'Kg', method: 'ink', source: 'Ink Calculator', how: i.for.join(', ') }));

  // Owner 2026-11-04: an ink that can't be worked out is skipped and said, not a stop
  if (!input.ink.length) notes.push('Printing: no ink could be worked out. Read the imposed PDF, or set the process inks');
  if (!input.planned) unanswered.push(`The job's steps are not planned, so its materials are not all known: ${input.planBlocks.join('. ') || 'check its routing'}`);

  /** materialsFor on one step's own figures, each rule's line kept with where it came from */
  const figure = (rules: MaterialRule[], figures: Omit<JobFigures, 'process' | 'coloursPerPass'>, sobsOf: ProcessAsked['sobs'], scope: CalcScope, row: CalcRow | null, shown: OperationKind | null) => {
    // The step is planned, so its material is asked even if no SOB asked the operation (a routing's required step)
    const done = materialsFor({ ...figures, process: { paperCut: input.paperCut, sobs: sobsOf }, coloursPerPass: input.coloursPerPass, planned: shown ? [shown] : [] }, rules);
    notes.push(...done.skipped);
    for (const l of done.lines) {
      const rule = rules.find((r) => r.id === l.ruleId) as MaterialRule;
      lines.push(line({ scope, orderNumber: row?.orderNumber ?? null, rowId: row?.rowId ?? null, itemId: l.itemId, itemName: rule.itemName, operation: shown, quantity: input.roundUp(l.quantity, l.uom), uom: l.uom, method: methodOf(rule.basis), source: 'Material rule', how: l.for }));
    }
    return done.lines.length > 0;
  };
  const kgOf = (sheets: number, area: number | null) => (area && input.paper.gsm ? (sheets * area * input.paper.gsm) / 1000 : null);
  const piecesOf = (list: CalcRow[]) => { const m = new Map<string, number>(); for (const r of list) m.set(r.sobId, (m.get(r.sobId) ?? 0) + r.productionQty); return m; };

  // The steps they all share: counted once
  const sharedKinds = [...new Set(steps.filter((s) => s.sobId === null).map((s) => s.operation))];
  for (const op of sharedKinds) {
    const step = steps.find((s) => s.sobId === null && s.operation === op) as CalcStep;
    const figures = { printingSheets: step.plannedIn, sheetAreaSqm: input.sheetAreaSqm, piecesBySob: piecesOf(rows), sheetsKg: kgOf(step.plannedIn, input.sheetAreaSqm) };
    const answered = figure(input.rules.filter((x) => x.operation === op), figures, sobs, 'shared', null, op);
    if (!answered && USES_MATERIAL.includes(op)) unanswered.push(`${OPERATION_KINDS[op].label}: no material rule says what it uses`);
  }

  // Each product's own steps, on its planned input and its separated sheet
  for (const r of rows) {
    const own = sobs.filter((s) => s.sobId === r.sobId);
    const area = r.separatedWidthIn && r.separatedLengthIn ? r.separatedWidthIn * r.separatedLengthIn * SQM_PER_SQ_IN : input.sheetAreaSqm;
    const kinds = [...new Set(steps.filter((s) => s.sobId === r.sobId).map((s) => s.operation))];
    for (const op of kinds) {
      const step = steps.find((s) => s.sobId === r.sobId && s.operation === op) as CalcStep;
      const figures = { printingSheets: step.plannedIn, sheetAreaSqm: area, piecesBySob: piecesOf([r]), sheetsKg: kgOf(step.plannedIn, area) };
      const answered = figure(input.rules.filter((x) => x.operation === op), figures, own, 'product', r, op);
      if (!answered && USES_MATERIAL.includes(op)) unanswered.push(`${r.orderNumber}: no material rule says what ${OPERATION_KINDS[op].label} uses`);
    }
  }
  return { lines, notes: [...new Set(notes)], unanswered: [...new Set(unanswered)], shares: sharesOf(rows) };
};
