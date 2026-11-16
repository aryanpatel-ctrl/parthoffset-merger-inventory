import { DomainError } from '../../../core/domain-error';

/**
 * The shop floor's own masters (manufacturing spec, M0): the reasons an entry gives (waste, downtime, a QC reject, a
 * job closed short, a reprint), the shifts a plant runs, and its people (no login: decision 11). Rules only, no
 * database.
 */
export const REASON_KINDS = {
  waste: 'Waste',
  downtime: 'Downtime',
  qc_reject: 'QC reject',
  close_short: 'Close short',
  reprint: 'Reprint',
  grn_reject: 'GRN QC reject',
} as const;
/** The GRN QC's ten reject reasons built in (lower-case codes, as a GRN line keeps them); a company's own replace them */
export const GRN_REJECT_BUILT_IN: Record<string, string> = {
  gsm_not_matching: 'GSM not matching', size_incorrect: 'Size incorrect', physical_damage: 'Physical damage', wrong_shade: 'Wrong shade / colour',
  moisture_high: 'Moisture content high', poor_surface: 'Poor surface quality', wrong_brand: 'Wrong brand', expired: 'Expired',
  quantity_mismatch: 'Quantity mismatch', other: 'Other',
};
export type ReasonKind = keyof typeof REASON_KINDS;
export const REASON_KIND_LIST = Object.keys(REASON_KINDS) as ReasonKind[];

/** A reason kind, in our words (qc_reject) or spaced ("QC reject", "close-short") */
export const reasonKindOf = (value: unknown): ReasonKind => {
  const v = typeof value === 'string' ? value.trim().toLowerCase().replace(/[-\s]+/g, '_') : '';
  if (!(v in REASON_KINDS)) throw new DomainError(`A reason is for one of: ${REASON_KIND_LIST.join(', ')}${value ? ` (not ${String(value)})` : ''}`, 422);
  return v as ReasonKind;
};

/** A reason's code: capitals, digits, - or _, up to 20 ("PAPER-TEAR"), as the entries and reports show it */
export const reasonCodeOf = (value: unknown): string => {
  const v = typeof value === 'string' ? value.trim().toUpperCase().replace(/\s+/g, '_') : '';
  if (!/^[A-Z0-9][A-Z0-9_-]{0,19}$/.test(v)) throw new DomainError('A reason\'s code: capital letters, digits, - or _, up to 20 characters', 422);
  return v;
};

/** A time of day as "HH:MM", 00:00 to 23:59 ("6:00", "06:00", "18:30:00" taken) */
export const timeOfDayOf = (value: unknown, what: string): string => {
  const m = typeof value === 'string' ? /^\s*(\d{1,2}):(\d{2})(?::00)?\s*$/.exec(value) : null;
  if (!m || Number(m[1]) > 23 || Number(m[2]) > 59) throw new DomainError(`${what} is a time of day, HH:MM (00:00 to 23:59)`, 422);
  return `${m[1].padStart(2, '0')}:${m[2]}`;
};

const minutesOfDay = (hhmm: string) => Number(hhmm.slice(0, 2)) * 60 + Number(hhmm.slice(3, 5));

/**
 * A shift's times: it starts and ends at different times; one ending at or before its start runs past midnight (a
 * night shift, whose entries take the day it started: E7). Its length in hours
 */
export const shiftTimesOf = (start: unknown, end: unknown) => {
  const startsAt = timeOfDayOf(start, 'The start');
  const endsAt = timeOfDayOf(end, 'The end');
  if (startsAt === endsAt) throw new DomainError('A shift ends at another time than it starts', 422);
  const crossesMidnight = minutesOfDay(endsAt) < minutesOfDay(startsAt);
  const hours = Math.round(((minutesOfDay(endsAt) - minutesOfDay(startsAt) + (crossesMidnight ? 1440 : 0)) / 60) * 100) / 100;
  return { startsAt, endsAt, crossesMidnight, hours };
};
