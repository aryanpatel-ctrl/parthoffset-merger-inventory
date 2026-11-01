import { DomainError } from '../../../core/domain-error';

/** The masters' own field checks (domain); the checks every module uses are in common/fields */

/** A code given by hand: capital letters, digits, / _ or -, up to 30 characters */
export const handCode = (value: string, what: string): string => {
  const code = value.trim().toUpperCase();
  if (!/^[A-Z0-9][A-Z0-9/_-]{0,29}$/.test(code)) throw new DomainError(`${what} code: capital letters, digits, / _ or -, up to 30 characters ("${code}")`, 422);
  return code;
};

/** An item's shelf life: whole days, 1 to 36,500 (none: it does not expire) */
export const shelfLifeOf = (value: unknown): number | null => {
  if (value === null || value === undefined) return null;
  if (!(typeof value === 'number' && Number.isInteger(value) && value >= 1 && value <= 36500)) throw new DomainError('Shelf life is a whole number of days from 1 to 36500', 422);
  return value;
};
