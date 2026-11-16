import { DomainError } from '../core/domain-error';

/**
 * A value the database could not read as its column's type (an id that is not an id, a date that is not a date, a
 * number too large, a text too long) is the caller's mistake, not the server's: refused (422; 400 on the screens'
 * routes) in plain words instead of a 500. PostgreSQL's codes, on the error itself or on the driver error it wraps
 */
const REFUSALS: Record<string, string> = {
  '22P02': 'A value sent is not in its right form (an id, a number or a choice): check what was sent',
  '22007': 'A date sent is not a real date: check what was sent',
  '22008': 'A date sent is not a real date: check what was sent',
  '22003': 'A number sent is too large',
  '22001': 'A text sent is too long',
};

/** Two people's postings waited on each other and the database stopped one: nothing was saved, and trying again works */
const DEADLOCK = '40P01';
/** A second record with what must be one of a kind (a number, a code): no service caught it first */
const UNIQUE = '23505';
/** A record that points at one that is not there, or one still used by others when it is removed */
const FOREIGN_KEY = '23503';

export const inputRefusal = (error: unknown): DomainError | null => {
  for (let e: unknown = error, depth = 0; e && depth < 4; e = (e as { cause?: unknown }).cause, depth++) {
    const code = (e as { code?: unknown }).code;
    if (code === DEADLOCK) return new DomainError('Someone else was changing the same stock at this moment: nothing was saved, try again', 409);
    if (code === UNIQUE) return new DomainError('This is already recorded: a second one with the same number or code is not allowed', 409, 'DUPLICATE');
    if (code === FOREIGN_KEY) {
      const detail = String((e as { detail?: unknown }).detail ?? '');
      return /still referenced/i.test(detail)
        ? new DomainError('It is still used by other records, so it can\'t be removed', 409, 'IN_USE')
        : new DomainError('Something it points to is not there (removed, or of another company or plant)', 422, 'MISSING_LINK');
    }
    if (typeof code === 'string' && REFUSALS[code]) return new DomainError(REFUSALS[code], 422);
  }
  return null;
};
