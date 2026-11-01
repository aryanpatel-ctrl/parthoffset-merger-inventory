import { DomainError } from '../../../core/domain-error';
import { roundTo } from '../../../common/numbers';

/**
 * Stock adjustments and stock counts (domain: no database), as the current app (stockAdjustment.service.js,
 * inventoryAudit.service.js):
 *  - an adjustment's type gives the sign its lines may have: increase / opening only add, decrease / write-off only
 *    remove, a correction (and a count's adjustment) carries each line's own sign
 *  - a line is worth |quantity| × the lot's moving average (the rate of stock found in an empty lot as given)
 *  - a count's difference is counted − the book quantity AT THE COUNT (the recount's when there is one): movements
 *    after the count are real and stay (SAP: freeze book inventory; Odoo); a line whose lot moved since is flagged
 *  - no double correction: a lot another count's adjustment corrected after this line was counted is not corrected
 *    again, and one with another count's adjustment still waiting holds this one back
 */
export const ADJUSTMENT_TYPES: Record<string, string> = {
  increase: 'Increase',
  decrease: 'Decrease',
  write_off: 'Write off',
  correction: 'Correction',
  opening: 'Opening stock',
  // Made by a stock count only
  audit: 'Stock count',
};

export const ADJUSTMENT_REASONS: Record<string, string> = {
  damaged: 'Damaged',
  lost: 'Lost',
  found: 'Found',
  expired: 'Expired',
  correction: 'Correction',
  opening: 'Opening stock',
  transfer: 'Transfer',
  audit: 'Stock count',
  other: 'Other',
};

export const COUNT_TYPES: Record<string, string> = { full: 'Full', partial: 'Partial', cycle: 'Cycle count', spot: 'Spot check' };

const SIGN_OF_TYPE: Record<string, 1 | -1> = { increase: 1, opening: 1, decrease: -1, write_off: -1 };

export const adjustmentTypeOf = (value: string | undefined, fromCount = false): string => {
  const type = value || 'correction';
  if (!ADJUSTMENT_TYPES[type]) throw new DomainError(`The adjustment type is one of: ${Object.keys(ADJUSTMENT_TYPES).filter((t) => t !== 'audit').join(', ')}`, 422);
  if (type === 'audit' && !fromCount) throw new DomainError('A stock count adjustment is made by its stock count, not by hand', 422);
  return type;
};

export const adjustmentReasonOf = (value: string | undefined): string => {
  if (!value) throw new DomainError(`Why is the stock adjusted? (reason: ${Object.keys(ADJUSTMENT_REASONS).join(', ')})`, 422);
  if (!ADJUSTMENT_REASONS[value]) throw new DomainError(`The reason is one of: ${Object.keys(ADJUSTMENT_REASONS).join(', ')}`, 422);
  return value;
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
    throw new DomainError(`${/^[aeiou]/.test(name) ? 'An' : 'A'} ${name} adjustment can only ${want > 0 ? 'add' : 'remove'} stock: ${wrong.map((l) => `${l.itemName} (${l.quantity})`).join(', ')}. Use a correction to add on some lines and remove on others.`, 422);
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
