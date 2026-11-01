import { randomInt } from 'node:crypto';
import { DomainError } from '../../../core/domain-error';

/**
 * Password rules (domain: no database). bcrypt reads only the first 72 bytes of a password, so a longer one would
 * match anything starting the same: refused rather than cut. The shortest length is the tenant's setting
 * (auth.password_min_length); the current app asked for 6.
 */
export const MAX_PASSWORD_BYTES = 72;
export const HASH_ROUNDS = 10;

/** A password typed in a request: plain text, the tenant's least length, at most 72 bytes, not only spaces */
export const checkNewPassword = (value: unknown, minLength: number, what = 'The new password'): string => {
  if (value === undefined || value === null || value === '') throw new DomainError(`${what} is required`, 422);
  if (typeof value !== 'string') throw new DomainError(`${what} must be plain text`, 422);
  if (!value.trim()) throw new DomainError(`${what} can't be only spaces`, 422);
  if ([...value].length < minLength) throw new DomainError(`${what} has at least ${minLength} characters`, 422);
  if (Buffer.byteLength(value, 'utf8') > MAX_PASSWORD_BYTES) throw new DomainError(`${what} is at most ${MAX_PASSWORD_BYTES} characters (fewer with letters outside English)`, 422);
  return value;
};

const UPPER = 'ABCDEFGHJKLMNPQRSTUVWXYZ';
const LOWER = 'abcdefghijkmnopqrstuvwxyz';
const DIGITS = '23456789';
const SPECIAL = '@#$%&*!';
const pick = (set: string) => set[randomInt(set.length)];

/**
 * A temporary password for an administrator to hand over (the current app's generator, with a secure random source):
 * 12 characters with a capital, a small letter, a digit and a sign; no look-alikes (0 O 1 l I)
 */
export const generatePassword = (length = 12): string => {
  const all = UPPER + LOWER + DIGITS + SPECIAL;
  const chars = [pick(UPPER), pick(LOWER), pick(DIGITS), pick(SPECIAL)];
  while (chars.length < length) chars.push(pick(all));
  // Fisher-Yates: the required kinds are not always in front
  for (let i = chars.length - 1; i > 0; i -= 1) {
    const j = randomInt(i + 1);
    [chars[i], chars[j]] = [chars[j], chars[i]];
  }
  return chars.join('');
};
