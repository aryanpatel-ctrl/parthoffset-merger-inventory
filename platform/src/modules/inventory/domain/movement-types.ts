import { DomainError } from '../../../core/domain-error';

/**
 * Movement types (domain; SAP: movement types, Dynamics 365: inventory transaction types). What each kind of stock
 * change does, what it needs, and whether a person may post it directly (the others come from their documents:
 * a receipt from its GRN, a return from its purchase return, a count difference from its approved stock adjustment).
 */
export const STOCK_TYPES = ['unrestricted', 'quality', 'blocked'] as const;
export type StockType = (typeof STOCK_TYPES)[number];

export interface MovementType {
  label: string;
  /** in: adds to the lot; out: takes from it; transfer: from one lot to another (location, stock type or batch) */
  direction: 'in' | 'out' | 'transfer';
  /** An in movement valued at the rate it brings (receipt, opening); otherwise at the lot's own rate */
  needsRate: boolean;
  /** Posted from a document (GRN, purchase return …), never typed directly */
  fromDocument: boolean;
  /** The nearest SAP movement type, for whoever knows SAP */
  sap: string;
}

export const MOVEMENT_TYPES: Record<string, MovementType> = {
  opening: { label: 'Opening stock', direction: 'in', needsRate: true, fromDocument: false, sap: '561' },
  receipt: { label: 'Goods receipt', direction: 'in', needsRate: true, fromDocument: true, sap: '101' },
  issue: { label: 'Issue to production', direction: 'out', needsRate: false, fromDocument: false, sap: '261' },
  issue_return: { label: 'Return from production', direction: 'in', needsRate: false, fromDocument: false, sap: '262' },
  return_supplier: { label: 'Return to supplier', direction: 'out', needsRate: false, fromDocument: true, sap: '122' },
  scrap: { label: 'Scrap', direction: 'out', needsRate: false, fromDocument: false, sap: '551' },
  // Posted only by an approved stock adjustment (a count's or one by hand)
  adjustment_in: { label: 'Count difference (more)', direction: 'in', needsRate: false, fromDocument: true, sap: '701' },
  adjustment_out: { label: 'Count difference (less)', direction: 'out', needsRate: false, fromDocument: true, sap: '702' },
  transfer: { label: 'Transfer', direction: 'transfer', needsRate: false, fromDocument: false, sap: '311 / 321 / 344' },
};

export const movementTypeOf = (code: string): MovementType => {
  const type = MOVEMENT_TYPES[code];
  if (!type) throw new DomainError(`Unknown movement type "${code}" (use one of: ${Object.keys(MOVEMENT_TYPES).join(', ')})`, 422);
  return type;
};

export const stockTypeOf = (value: string | undefined): StockType => {
  const type = (value || 'unrestricted') as StockType;
  if (!STOCK_TYPES.includes(type)) throw new DomainError(`Stock type is one of: ${STOCK_TYPES.join(', ')}`, 422);
  return type;
};

/** Round to the unit's decimals (Sheets: whole sheets) and money to 4 places */
export const roundTo = (value: number, decimals: number): number => {
  const f = 10 ** decimals;
  // Half away from zero on both sides (Math.round alone rounds -2.5 to -2): an issue and its reversal round alike
  const r = Math.round((Math.abs(value) + Number.EPSILON) * f) / f;
  return r === 0 ? 0 : (value < 0 ? -r : r);
};
