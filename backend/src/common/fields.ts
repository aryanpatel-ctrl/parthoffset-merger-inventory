import { z } from 'zod';
import { DomainError } from '../core/domain-error';

/**
 * Field checks every module uses (domain: no database): text, names, ids, statuses, emails, phones, web addresses and
 * dates from a request, each refused in plain words. A module's own fields stay in its domain/ (a master's code, an
 * item's shelf life, an order's batch month).
 */

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
/**
 * An id in a stored value (a setting, an item's attributes): any well-formed uuid, as Postgres takes it. Not zod's
 * uuid(), which takes only RFC versions and variants: the ids brought over from the current app are not (6879f44f-
 * 5d0b-6aea-ee4f-8f9e00000000)
 */
export const zId = () => z.string().regex(UUID, 'Invalid id');
const DATE = /^\d{4}-\d{2}-\d{2}$/;
const PHONE = /^\+?[0-9][0-9 -]{5,19}$/;
const email = z.string().email();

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

/** Status of a master: 1 active, 0 inactive */
export const statusOf = (value: unknown): 0 | 1 => {
  if (value !== 0 && value !== 1) throw new DomainError('Status is 1 (active) or 0 (inactive)', 422);
  return value;
};

/** An email (or none), lower case */
export const checkEmail = (value: unknown, field: string): string | null => {
  const text = optionalText(value, field, 200);
  if (text && !email.safeParse(text).success) throw new DomainError(`Not a valid ${field}: ${text}`, 422);
  return text?.toLowerCase() ?? null;
};

/** A phone number (or none): digits, spaces and dashes, a + first */
export const checkPhone = (value: unknown, field: string): string | null => {
  const text = optionalText(value, field, 25);
  if (text && !PHONE.test(text)) throw new DomainError(`Not a valid ${field}: ${text}`, 422);
  return text;
};

/** Text that must be a string (a number is refused), trimmed, empty is none */
const strictText = (value: unknown, what: string, max: number): string | null => {
  if (value === null || value === undefined) return null;
  if (typeof value !== 'string') throw new DomainError(`${what} must be text`, 422);
  const t = value.trim();
  if (t.length > max) throw new DomainError(`${what} is at most ${max} characters`, 422);
  return t || null;
};

/** A web address (http or https), at most 2000 characters */
export const urlOf = (value: unknown, what: string): string | null => {
  const t = strictText(value, what, 2000);
  if (!t) return null;
  let u: URL;
  try {
    u = new URL(t);
  } catch {
    throw new DomainError(`${what} is not a web address: ${t}`, 422);
  }
  if (u.protocol !== 'https:' && u.protocol !== 'http:') throw new DomainError(`${what} is not a web address: ${t}`, 422);
  return t;
};

/** A web address, or a file uploaded to the platform (the path the upload answered: files/<id>) */
export const fileOrUrlOf = (value: unknown, what: string): string | null => {
  const t = strictText(value, what, 2000);
  return t && /^files\/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(t) ? t : urlOf(value, what);
};

/** An email given as text (a number is refused), lower case */
export const emailOf = (value: unknown, what: string): string | null => {
  const t = strictText(value, what, 200);
  if (t && !email.safeParse(t).success) throw new DomainError(`Not a valid ${what}: ${t}`, 422);
  return t?.toLowerCase() ?? null;
};

/** A real calendar date 'YYYY-MM-DD' */
export const isDate = (v: string): boolean => DATE.test(v) && !Number.isNaN(Date.parse(`${v}T00:00:00Z`)) && new Date(`${v}T00:00:00Z`).toISOString().slice(0, 10) === v;

/** A date 'YYYY-MM-DD' (or none), checked */
export const dateOf = (value: unknown, what: string): string | null => {
  if (value === undefined || value === null || value === '') return null;
  if (typeof value !== 'string' || !isDate(value)) throw new DomainError(`${what} is a date like 2026-10-30`, 422);
  return value;
};
