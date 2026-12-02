import { DomainError } from '../../../core/domain-error';
import { BUYING_TYPES, LOT_SIZINGS, PolicyFigures, REVIEW_METHODS } from './planning-policy-rules';

/** The Excel sheet of planning policies: its headings, in order; a row names an item by its code, or a whole item type */
export const SHEET = {
  itemCode: 'Item Code', itemName: 'Item Name', itemType: 'Item Type', plantCode: 'Plant Code', buyingType: 'Buying Type', reorderPoint: 'Reorder Point', reorderQty: 'Reorder Quantity', maxStock: 'Max', lotSizing: 'Lot Sizing', reviewMethod: 'Review Method', reviewDays: 'Review Days', safetyStock: 'Safety Stock',
  leadTimeDays: 'Lead Time Days', bufferDays: 'Buffer Time', moq: 'MOQ', packMultiple: 'Pack Multiple', supplierCode: 'Preferred Supplier Code', autoRequisition: 'Auto Requisition', effectiveFrom: 'Start Date', effectiveTo: 'End Date',
} as const;

export interface SheetRow { row: number; cells: Record<string, unknown> }

const words = (v: unknown) => (v === undefined || v === null ? '' : String(v).trim());
const number = (v: unknown, heading: string) => {
  if (v === undefined || v === null || v === '') return null;
  const n = Number(v);
  if (!Number.isFinite(n)) throw new DomainError(`${heading} must be a number`, 422);
  return n;
};
/** A choice of the sheet, in any spacing and case; what isn't one goes on, for checkPolicy to refuse by name */
const choice = (list: readonly string[], v: unknown) => {
  const w = words(v).toLowerCase().replace(/[-\s]+/g, '_');
  return w ? (list.find((b) => b === w) ?? w) : null;
};
const NUMBERS = ['reorderPoint', 'reorderQty', 'maxStock', 'safetyStock', 'leadTimeDays', 'bufferDays', 'moq', 'packMultiple', 'reviewDays'] as const;

/** A sheet row's values, before its codes are found; a number that isn't one is refused here, by its heading */
export const sheetValues = (c: Record<string, unknown>) => ({
  itemCode: words(c[SHEET.itemCode]) || null, plantCode: words(c[SHEET.plantCode]) || null, supplierCode: words(c[SHEET.supplierCode]) || null,
  input: {
    itemType: words(c[SHEET.itemType]).toLowerCase() || null, buyingType: choice(BUYING_TYPES, c[SHEET.buyingType]), lotSizing: choice(LOT_SIZINGS, c[SHEET.lotSizing]), reviewMethod: choice(REVIEW_METHODS, c[SHEET.reviewMethod]), autoRequisition: /^(yes|y|true|1)$/i.test(words(c[SHEET.autoRequisition])), effectiveFrom: words(c[SHEET.effectiveFrom]) || undefined, effectiveTo: words(c[SHEET.effectiveTo]) || undefined,
    ...Object.fromEntries(NUMBERS.map((k) => [k, c[SHEET[k]]])),
  },
});

/** Numbers as checkPolicy wants them; a wrong one refused with the row's other faults */
export const sheetNumbers = (input: Record<string, unknown>) => {
  const out = { ...input };
  for (const k of NUMBERS) out[k] = number(input[k], SHEET[k]);
  return out;
};

const FIGURES = ['buyingType', 'lotSizing', 'reviewMethod', ...NUMBERS, 'preferredSupplierId', 'autoRequisition'] as const;
/** Nothing to change: a row of the file that says what is already in force */
export const sameFigures = (a: PolicyFigures & { autoRequisition: boolean }, b: PolicyFigures & { autoRequisition: boolean }) => FIGURES.every((f) => a[f] === b[f]);
