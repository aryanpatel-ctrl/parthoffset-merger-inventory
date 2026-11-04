import { roundTo } from '../../../common/numbers';
import { DomainError } from '../../../core/domain-error';

/**
 * Units of measure (domain). The spelling is the current app's (Sheets, Kg, Ream …), which its screens and stored
 * documents use. Conversions between an item's units are per item (item_uoms): 1 Ream of one paper is 500 Sheets,
 * 1 Kg of another is 6.24 Sheets.
 */
export const UNITS: Record<string, { label: string; decimals: number }> = {
  Sheets: { label: 'Sheets', decimals: 0 },
  Ream: { label: 'Ream', decimals: 3 },
  Kg: { label: 'Kilogram', decimals: 3 },
  g: { label: 'Gram', decimals: 0 },
  Ltr: { label: 'Litre', decimals: 3 },
  ml: { label: 'Millilitre', decimals: 0 },
  Nos: { label: 'Numbers', decimals: 0 },
  Pcs: { label: 'Pieces', decimals: 0 },
  Box: { label: 'Box', decimals: 0 },
  Pkt: { label: 'Packet', decimals: 0 },
  Roll: { label: 'Roll', decimals: 0 },
  Mtr: { label: 'Metre', decimals: 2 },
  Sqm: { label: 'Square metre', decimals: 3 },
  Set: { label: 'Set', decimals: 0 },
};

/** The unit as spelled in the list (matched without regard to case), or a refusal */
export const unitOf = (value: string): string => {
  const found = Object.keys(UNITS).find((u) => u.toLowerCase() === String(value || '').trim().toLowerCase());
  if (!found) throw new DomainError(`Unknown unit "${value}" (use one of: ${Object.keys(UNITS).join(', ')})`, 422);
  return found;
};

/** A quantity converted into a unit, to the decimals that unit keeps (480.773 Kg of a paper: 3000 whole Sheets) */
export const inUnitDecimals = (value: number, uom: string): number => roundTo(value, UNITS[uom]?.decimals ?? 3);

/**
 * A quantity as typed has no more decimals than its unit keeps (SAP: the unit's decimal places): refused in words,
 * never rounded silently (2999.5 Sheets, 5.0005 Kg); the receiving rules' words (assertUnitQuantity)
 */
export const assertUnitDecimals = (value: number, uom: string, at: string): void => {
  const decimals = UNITS[uom]?.decimals ?? 3;
  if (roundTo(value, decimals) === value) return;
  throw new DomainError(`${at}: ${value} is not a quantity of ${uom} (${decimals ? `at most ${decimals} decimals` : 'whole numbers only'})`, 422);
};
