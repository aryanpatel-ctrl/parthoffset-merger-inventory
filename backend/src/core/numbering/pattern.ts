import { DomainError } from '../domain-error';

/**
 * Document number patterns (domain: no database). Tokens:
 *   {YYYY} 2026   {YY} 26   {FY} 2026-27 (the financial year; resets the counter each financial year)
 *   {YY-YY} 26-27 (the financial year, short: a GST delivery challan's 26-27/D/00204; resets as {FY})
 *   {#} the running number; {####} zero-padded to 4 digits (more digits are kept, never cut)
 *   {CO} the company's code (ERPNext's company abbreviation in a naming series): two companies of one tenant each keep
 *   their own series, PO-PO1-2026-27-0001 and PO-PO2-2026-27-0001, where one pattern for both would skip numbers
 * {YYYY} / {YY} restart the counter each calendar year, {FY} / {YY-YY} each financial year, neither: never.
 * Dates are the company's local dates (an MR made at 00:30 on 1 April in India belongs to the new financial year).
 */
const TOKEN = /\{(YYYY|YY-YY|YY|FY|CO|#+)\}/g;
const isFinancial = (pattern: string) => pattern.includes('{FY}') || pattern.includes('{YY-YY}');

export interface LocalDate {
  year: number;
  month: number;
}

export const localDate = (at: Date, timeZone: string): LocalDate => {
  const parts = new Intl.DateTimeFormat('en-CA', { timeZone, year: 'numeric', month: '2-digit' }).formatToParts(at);
  const get = (type: string) => Number(parts.find((p) => p.type === type)?.value);
  return { year: get('year'), month: get('month') };
};

/** The calendar year the financial year containing this date started in */
export const financialYearStart = ({ year, month }: LocalDate, fyStartMonth: number): number => (month >= fyStartMonth ? year : year - 1);

export const validatePattern = (pattern: string): void => {
  const tokens = [...pattern.matchAll(TOKEN)].map((m) => m[1]);
  const counters = tokens.filter((t) => t.startsWith('#'));
  if (counters.length !== 1) throw new DomainError(`A number pattern needs exactly one running number ({#} or {####}): "${pattern}"`, 422);
  const unknown = pattern.replace(TOKEN, '').match(/\{[^}]*\}/);
  if (unknown) throw new DomainError(`Unknown part ${unknown[0]} in the number pattern "${pattern}" (use {YYYY}, {YY}, {FY}, {YY-YY}, {CO}, {#})`, 422);
  if ((tokens.includes('FY') || tokens.includes('YY-YY')) && tokens.some((t) => t === 'YYYY' || t === 'YY')) {
    throw new DomainError(`Use either the financial year {FY} or the calendar year in "${pattern}", not both`, 422);
  }
};

/** Which counter a number belongs to: '' (never resets), 'Y2026' or 'FY2026' */
export const periodKey = (pattern: string, date: LocalDate, fyStartMonth: number): string => {
  if (isFinancial(pattern)) return `FY${financialYearStart(date, fyStartMonth)}`;
  if (pattern.includes('{YYYY}') || pattern.includes('{YY}')) return `Y${date.year}`;
  return '';
};

export const formatNumber = (pattern: string, value: number, date: LocalDate, fyStartMonth: number, companyCode = ''): string => pattern.replace(TOKEN, (_, token: string) => {
  if (token === 'CO') return companyCode;
  if (token === 'YYYY') return String(date.year);
  if (token === 'YY') return String(date.year % 100).padStart(2, '0');
  if (token === 'YY-YY') {
    const start = financialYearStart(date, fyStartMonth);
    return `${String(start % 100).padStart(2, '0')}-${String((start + 1) % 100).padStart(2, '0')}`;
  }
  if (token === 'FY') {
    const start = financialYearStart(date, fyStartMonth);
    return fyStartMonth === 1 ? String(start) : `${start}-${String((start + 1) % 100).padStart(2, '0')}`;
  }
  return String(value).padStart(token.length === 1 ? 0 : token.length, '0');
});
