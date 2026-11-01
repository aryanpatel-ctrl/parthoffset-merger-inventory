import { DomainError } from '../../../core/domain-error';

/** Field checks shared by the masters (domain) */

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Text from a request: trimmed; a number is taken as text, anything else as none */
export const textOf = (value: unknown): string => (typeof value === 'string' ? value.trim() : typeof value === 'number' ? String(value) : '');

/** A record's name: trimmed, inner spaces made single (so "Art  Paper" is "Art Paper"), never empty */
export const masterName = (value: unknown, what: string, max = 100): string => {
  const name = typeof value === 'string' ? value.trim().replace(/\s+/g, ' ') : '';
  if (!name) throw new DomainError(`${what} needs a name`, 422);
  if (name.length > max) throw new DomainError(`${what}'s name is at most ${max} characters`, 422);
  return name;
};

/** Optional text: trimmed, empty is none, at most `max` characters */
export const optionalText = (value: unknown, what: string, max = 500): string | null => {
  if (value === null || value === undefined) return null;
  if (typeof value !== 'string' && typeof value !== 'number') throw new DomainError(`${what} must be text`, 422);
  const text = String(value).trim();
  if (text.length > max) throw new DomainError(`${what} is at most ${max} characters`, 422);
  return text || null;
};

/** The id of a linked record, or a refusal (a malformed id never reaches the database) */
export const idOf = (value: unknown, what: string): string => {
  if (value === null || value === undefined || value === '') throw new DomainError(`Choose the ${what}`, 422);
  if (typeof value !== 'string' || !UUID.test(value)) throw new DomainError(`Not a valid ${what} id: ${String(value)}`, 422);
  return value.toLowerCase();
};

/** A code given by hand: capital letters, digits, / _ or -, up to 30 characters */
export const handCode = (value: string, what: string): string => {
  const code = value.trim().toUpperCase();
  if (!/^[A-Z0-9][A-Z0-9/_-]{0,29}$/.test(code)) throw new DomainError(`${what} code: capital letters, digits, / _ or -, up to 30 characters ("${code}")`, 422);
  return code;
};

/** Status of a master: 1 active, 0 inactive */
export const statusOf = (value: unknown): 0 | 1 => {
  if (value !== 0 && value !== 1) throw new DomainError('Status is 1 (active) or 0 (inactive)', 422);
  return value;
};

/** An item's shelf life: whole days, 1 to 36,500 (none: it does not expire) */
export const shelfLifeOf = (value: unknown): number | null => {
  if (value === null || value === undefined) return null;
  if (!(typeof value === 'number' && Number.isInteger(value) && value >= 1 && value <= 36500)) throw new DomainError('Shelf life is a whole number of days from 1 to 36500', 422);
  return value;
};
