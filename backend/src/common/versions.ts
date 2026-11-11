import { addDays } from './local-dates';
import { DomainError } from '../core/domain-error';

/** A record with dates of validity: a change is a new row, the old one closed the day before (owner 2026-11-06) */
export interface Dated { id: string; effectiveFrom: string; effectiveTo: string | null }

/**
 * What a row starting on `from` does to the live rows of the same subject: closes the one in force the day before,
 * corrects the one that starts that day, or is the first. Any other meeting of dates is refused: they never overlap
 */
export const versionChange = (rows: Dated[], from: string): { kind: 'first' } | { kind: 'correct'; id: string } | { kind: 'close'; id: string; closeOn: string } => {
  const same = rows.find((r) => r.effectiveFrom === from);
  if (same) return { kind: 'correct', id: same.id };
  const open = rows.find((r) => r.effectiveFrom < from && !r.effectiveTo);
  if (rows.some((r) => r.id !== open?.id && (r.effectiveFrom > from || (r.effectiveTo !== null && r.effectiveTo >= from)))) throw new DomainError('These dates overlap another version: pick a start date after it', 409);
  return open ? { kind: 'close', id: open.id, closeOn: addDays(from, -1) } : { kind: 'first' };
};

export const realDate = (v: unknown, what: string): string => {
  const ok = typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v) && !Number.isNaN(Date.parse(`${v}T00:00:00Z`)) && new Date(`${v}T00:00:00Z`).toISOString().slice(0, 10) === v;
  if (!ok) throw new DomainError(`${what} must be a date`, 422);
  return v;
};

/** The start and end of a new version, checked: a start in the past would rewrite what was already used */
export const checkDates = (input: { effectiveFrom?: unknown; effectiveTo?: unknown }, today: string) => {
  const effectiveFrom = realDate(input.effectiveFrom, 'The start date');
  if (effectiveFrom < today) throw new DomainError('The start date can\'t be in the past: what was already used stays as it was', 422);
  const effectiveTo = input.effectiveTo === undefined || input.effectiveTo === null || input.effectiveTo === '' ? null : realDate(input.effectiveTo, 'The end date');
  if (effectiveTo && effectiveTo < effectiveFrom) throw new DomainError('The end date can\'t be before the start date', 422);
  return { effectiveFrom, effectiveTo };
};
