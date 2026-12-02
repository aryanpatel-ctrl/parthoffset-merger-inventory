import { DomainError } from '../../../core/domain-error';
import { roundTo } from '../../../common/numbers';

/**
 * Stock adjustments and stock counts (domain: no database), as the current app (stockAdjustment.service.js,
 * inventoryAudit.service.js):
 *  - a reconciliation's kind gives the sign its lines may have: opening stock only adds, a Stock Reconciliation (and a
 *    count's) carries each line's own sign; increases and decreases are Stock Entries (0232)
 *  - a line is worth |quantity| × the lot's moving average (the rate of stock found in an empty lot as given)
 *  - a count's difference is counted − the book quantity AT THE COUNT (the recount's when there is one): movements
 *    after the count are real and stay (SAP: freeze book inventory; Odoo); a line whose lot moved since is flagged
 *  - no double correction: a lot another count's adjustment corrected after this line was counted is not corrected
 *    again, and one with another count's adjustment still waiting holds this one back
 */
/**
 * The Stock Reconciliation's kinds as the current screens name them (ERPNext comparison 2026-12-01; package P4, 0232):
 * its purpose (ERPNext: Opening Stock or Stock Reconciliation) and whether a stock count made it. The manual increases
 * and decreases are Stock Entries now (Material Receipt, Material Issue)
 */
export const ADJUSTMENT_TYPES: Record<string, string> = {
  correction: 'Stock Reconciliation',
  opening: 'Opening Stock',
  // Made by a stock count only
  audit: 'Stock Reconciliation (stock count)',
};
/** ERPNext's purposes of a Stock Reconciliation */
export const RECONCILIATION_PURPOSES: Record<string, string> = { opening_stock: 'Opening Stock', stock_reconciliation: 'Stock Reconciliation' };
/** What the old kinds became (ERPNext: a Stock Entry's purpose) */
export const MOVED_TO_STOCK_ENTRY: Record<string, string> = { increase: 'Material Receipt', decrease: 'Material Issue', write_off: 'Material Issue' };

export const COUNT_TYPES: Record<string, string> = { full: 'Full', partial: 'Partial', cycle: 'Cycle count', spot: 'Spot check' };

const SIGN_OF_TYPE: Record<string, 1 | -1> = { opening: 1 };

export const adjustmentTypeOf = (value: string | undefined, fromCount = false): string => {
  const type = value || 'correction';
  if (MOVED_TO_STOCK_ENTRY[type]) throw new DomainError(`Stock is ${type === 'increase' ? 'added' : 'taken out'} by a Stock Entry of type ${MOVED_TO_STOCK_ENTRY[type]} now (Inventory › Stock Entry); a Stock Reconciliation sets what a lot holds`, 422);
  if (!ADJUSTMENT_TYPES[type]) throw new DomainError(`The Stock Reconciliation's purpose is one of: ${Object.keys(ADJUSTMENT_TYPES).filter((t) => t !== 'audit').join(', ')}`, 422);
  if (type === 'audit' && !fromCount) throw new DomainError('A stock count\'s Stock Reconciliation is made by its stock count, not by hand', 422);
  return type;
};

/** A reconciliation's purpose from its kind, and back */
export const purposeOfType = (type: string): 'opening_stock' | 'stock_reconciliation' => (type === 'opening' ? 'opening_stock' : 'stock_reconciliation');
export const typeOfPurpose = (purpose: string, fromCount: boolean): string => (purpose === 'opening_stock' ? 'opening' : fromCount ? 'audit' : 'correction');

/**
 * Why the stock is adjusted: one of the Reasons master's (kind stock_adjustment; owner 2026-11-21, was a list in the
 * code), by its code (lower case, as the adjustment keeps it). `allowed`: the active ones' codes
 */
export const adjustmentReasonOf = (value: string | undefined, allowed: readonly string[]): string => {
  const v = String(value ?? '').trim().toLowerCase();
  if (!v) throw new DomainError(`Why is the stock adjusted? (reason: ${allowed.join(', ')})`, 422);
  if (!allowed.includes(v)) throw new DomainError(`The reason is one of: ${allowed.join(', ')}`, 422);
  return v;
};

export const countTypeOf = (value: string | undefined): string => {
  const type = value || 'full';
  if (!COUNT_TYPES[type]) throw new DomainError(`The count type is one of: ${Object.keys(COUNT_TYPES).join(', ')}`, 422);
  return type;
};

/** The sign each line may have for the type (a correction and a count's adjustment: any) */
export const checkSigns = (type: string, lines: { itemName: string; quantity: number }[]): void => {
  const want = SIGN_OF_TYPE[type];
  if (!want) return;
  const wrong = lines.filter((l) => (want > 0 ? l.quantity < 0 : l.quantity > 0));
  if (wrong.length) {
    const name = ADJUSTMENT_TYPES[type].toLowerCase();
    throw new DomainError(`${/^[aeiou]/.test(name) ? 'An' : 'A'} ${name} reconciliation can only ${want > 0 ? 'add' : 'remove'} stock: ${wrong.map((l) => `${l.itemName} (${l.quantity})`).join(', ')}. Use the purpose Stock Reconciliation to add on some lines and remove on others.`, 422);
  }
};

/** A line's value: |quantity| × rate, in rupees and paise */
export const lineValue = (quantity: number, rate: number): number => roundTo(Math.abs(quantity) * rate, 2);

/** A counted line as stored: the count, the recount (when there is one) and the book quantities when each was entered */
export interface CountedLine {
  counted: number | null;
  bookAtCount: number | null;
  countedAt: Date | null;
  recounted: number | null;
  bookAtRecount: number | null;
  recountedAt: Date | null;
}

/** What the line counts as: the recount when there is one */
export const finalCount = (l: CountedLine): number | null => (l.recounted !== null ? l.recounted : l.counted);

/** The book quantity the count that is used was made against (count-time basis) */
export const bookAtCount = (l: CountedLine): number | null => (l.recounted !== null ? l.bookAtRecount : l.bookAtCount);

/** When the count that is used was entered */
export const countedAt = (l: CountedLine): Date | null => (l.recounted !== null ? l.recountedAt : l.countedAt);

/** The adjustment a counted line needs: counted − book at the count, to the unit's decimals (0: none) */
export const countDifference = (l: CountedLine, decimals: number): number => {
  const counted = finalCount(l);
  const book = bookAtCount(l);
  if (counted === null || book === null) return 0;
  return roundTo(counted - book, decimals);
};

/** Another count's adjustment of the same lot, for the no-double-correction rule */
export interface OtherCorrection { number: string; countNumber: string; status: string; postedAt: Date | null }

/**
 * For one counted line: the other counts' adjustments of its lot posted after this line was counted (that count
 * already brought the shelf to what this one saw: not corrected again) and those not posted yet (they hold this one
 * back). Cancelled ones don't count
 */
export const otherCorrections = (line: CountedLine, others: OtherCorrection[]): { postedAfter: string[]; waiting: string[] } => {
  const at = countedAt(line);
  const live = others.filter((o) => o.status !== 'cancelled');
  const label = (o: OtherCorrection) => `${o.number} of ${o.countNumber}`;
  return {
    postedAfter: live.filter((o) => o.status === 'posted' && o.postedAt && (!at || o.postedAt > at)).map(label),
    waiting: live.filter((o) => o.status !== 'posted').map(label),
  };
};
