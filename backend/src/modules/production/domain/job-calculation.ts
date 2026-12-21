import { OperationCatalogue, OperationKind } from '../../masters/domain/operations';

/**
 * A job's material calculation (final flow stage 9; no database): the Job Sheet's paper, the Ink Calculator's inks and
 * what is typed on the Job Card (owner 2026-11-17: no material rules; film, foil, varnish, glue, plates and packing are
 * entered on the card). Paper and ink are the sheet's, counted once; an entered material is the job's, once, as typed.
 * A step that uses a bought material with nothing entered is said, and stops nothing.
 */
// 2: entered materials in place of the material rules (owner 2026-11-17)
// 3: coating and lamination worked out from their options' rates, like the ink (owner 2026-12-10)
export const CALCULATOR_VERSION = 3;

/** How a line's quantity is worked out, in the factory's words. Follows from the line, so it can't disagree with it */
export const CALCULATION_METHODS = { parent_sheet: 'Parent-sheet calculator', ink: 'Ink Calculator', ink_estimated: 'Ink estimated (no PDF)', coating: 'Coating Calculator', lamination: 'Lamination Calculator', entered: 'Entered on the Job Card' } as const;
export type CalculationMethod = keyof typeof CALCULATION_METHODS;
/** Where an entered line comes from, on the demand and the MR */
export const ENTERED_SOURCE = 'Job Card';


/**
 * The soft reminder (owner 2026-11-17): a step on the job that uses a material, and nothing entered on the card. The
 * factory's own process types say whether they take one (Setup › Process Types: Takes a material)
 */
export const enteredReminder = (asked: OperationKind[], enteredCount: number, kinds: OperationCatalogue) => {
  const using = kinds.list().filter((d) => d.usesMaterial && asked.includes(d.code)).map((d) => d.label);
  if (!using.length || enteredCount > 0) return null;
  return `${using.join(', ')} ${using.length > 1 ? 'are' : 'is'} on this job: no other material is entered`;
};

export type CalcScope = 'shared' | 'product';
export interface CalcRow {
  rowId: string; sobId: string; orderNumber: string; productName: string; ups: number; productionQty: number; piecesPerPack: number | null;
  separatedWidthIn: number | null; separatedLengthIn: number | null;
}
/** A step of the job: its planned steps, or what its process asks while none are planned */
export interface CalcStep { operation: OperationKind; sobId: string | null; plannedIn: number }
export interface CalcInput {
  paper: { itemId: string; name: string }; paperSheets: number; printingSheets: number;
  rows: CalcRow[]; steps: CalcStep[];
  /** What is typed on the Job Card: each line as it stands, in its own unit, with the process chosen for it (none: by its type) */
  entered: { itemId: string; itemName: string; quantity: number; uom: string; remark: string | null; operation?: string | null }[];
  /** `estimated`: a side with no PDF read, its ink estimated from the sheet (not measured) */
  ink: { itemId: string; itemName: string; quantity: number; for: string[]; estimated?: boolean }[];
  /** The coating and lamination worked out from their options' rates (finish-rules), each in Kg */
  finish?: { itemId: string; itemName: string; kind: 'coating' | 'lamination'; quantity: number; for: string[] }[];
  /** The tenant's process types (what takes a material) */
  kinds: OperationCatalogue;
}
export interface CalcLine {
  scope: CalcScope; orderNumber: string | null; rowId: string | null; itemId: string; itemName: string; operation: string | null; operationLabel: string | null;
  quantity: number; uom: string; method: CalculationMethod; methodLabel: string; source: string; how: string;
}

/** A line with its words: the process's label as the factory names it (its Process Master), the method's */
const lineIn = (kinds: OperationCatalogue) => (l: Omit<CalcLine, 'operationLabel' | 'methodLabel'>): CalcLine => ({ ...l, operationLabel: l.operation ? kinds.label(l.operation as OperationKind) : null, methodLabel: CALCULATION_METHODS[l.method] });

/** A product's share of what the sheet shares: the positions it takes on it. For costing and tracing, never more demand */
export const sharesOf = (rows: { rowId: string; orderNumber: string; ups: number }[]) => {
  const total = rows.reduce((t, r) => t + r.ups, 0);
  return rows.map((r) => ({ rowId: r.rowId, orderNumber: r.orderNumber, ups: r.ups, sharePct: total ? Math.round((r.ups / total) * 10000) / 100 : 0 }));
};

export const calculateJob = (input: CalcInput) => {
  const lines: CalcLine[] = [];
  const notes: string[] = [];
  const { steps, rows } = input;
  const line = lineIn(input.kinds);

  // Paper and ink: the sheet's, once
  lines.push(line({ scope: 'shared', orderNumber: null, rowId: null, itemId: input.paper.itemId, itemName: input.paper.name, operation: 'printing', quantity: input.paperSheets, uom: 'Sheets', method: 'parent_sheet', source: 'Job Sheet', how: `${input.paperSheets.toLocaleString('en-IN')} parent sheets for ${input.printingSheets.toLocaleString('en-IN')} printing sheets` }));
  for (const i of input.ink) lines.push(line({ scope: 'shared', orderNumber: null, rowId: null, itemId: i.itemId, itemName: i.itemName, operation: 'printing', quantity: i.quantity, uom: 'Kg', method: i.estimated ? 'ink_estimated' : 'ink', source: i.estimated ? CALCULATION_METHODS.ink_estimated : 'Ink Calculator', how: i.for.join(', ') }));

  // Coating and lamination (owner 2026-12-10): the sheet's, once, from their options' rates
  for (const f of input.finish ?? []) lines.push(line({ scope: 'shared', orderNumber: null, rowId: null, itemId: f.itemId, itemName: f.itemName, operation: f.kind, quantity: f.quantity, uom: 'Kg', method: f.kind, source: CALCULATION_METHODS[f.kind], how: f.for.join(', ') }));

  // Owner 2026-11-04: an ink that can't be worked out is skipped and said, not a stop
  if (!input.ink.length) notes.push('Printing: no ink could be worked out. Read the imposed PDF, or set the process inks');

  // What is typed on the Job Card: the job's, once, as entered
  for (const e of input.entered) lines.push(line({ scope: 'shared', orderNumber: null, rowId: null, itemId: e.itemId, itemName: e.itemName, operation: e.operation ?? null, quantity: e.quantity, uom: e.uom, method: 'entered', source: ENTERED_SOURCE, how: e.remark || CALCULATION_METHODS.entered }));
  // No general "no other material is entered" note (owner 2026-12-04: the Work Order's check says it per process)
  return { lines, notes: [...new Set(notes)], unanswered: [] as string[], shares: sharesOf(rows) };
};
