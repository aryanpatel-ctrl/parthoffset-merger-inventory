import { DEFAULT_TIME_ZONE } from '../../common/local-dates';
/**
 * How values are written in messages and PDFs (the current app's formats): dates in the company's time zone
 * ("30 Oct 2026"), rupees with Indian grouping ("₹49,790.50"), quantities as the current app shows them.
 */

const dayFormat = new Map<string, Intl.DateTimeFormat>();
const dayTimeFormat = new Map<string, Intl.DateTimeFormat>();

/** A date-only value ("2026-10-30") is that day; anything else is a moment, shown in the time zone */
const asDate = (v: Date | string): Date => (typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v) ? new Date(`${v}T12:00:00Z`) : new Date(v));

/** "30 Oct 2026" ('-' for none) */
export const day = (v: Date | string | null | undefined, timeZone = DEFAULT_TIME_ZONE): string => {
  if (!v) return '-';
  const isDateOnly = typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v);
  const tz = isDateOnly ? 'UTC' : timeZone;
  if (!dayFormat.has(tz)) dayFormat.set(tz, new Intl.DateTimeFormat('en-IN', { timeZone: tz, day: '2-digit', month: 'short', year: 'numeric' }));
  return (dayFormat.get(tz) as Intl.DateTimeFormat).format(asDate(v));
};

/** "16 Oct 2026, 6:00 pm IST" for a moment; a date-only value is that day */
export const dayTime = (v: Date | string | null | undefined, timeZone = DEFAULT_TIME_ZONE): string => {
  if (!v) return '-';
  if (typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v)) return day(v);
  if (!dayTimeFormat.has(timeZone)) dayTimeFormat.set(timeZone, new Intl.DateTimeFormat('en-IN', { timeZone, day: '2-digit', month: 'short', year: 'numeric', hour: 'numeric', minute: '2-digit', hour12: true }));
  const zone = timeZone === DEFAULT_TIME_ZONE ? 'IST' : timeZone;
  return `${(dayTimeFormat.get(timeZone) as Intl.DateTimeFormat).format(asDate(v))} ${zone}`;
};

/** 49790.5 → "49,790.50" */
export const num = (v: unknown): string => (Number(v) || 0).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
/** 49790.5 → "₹49,790.50" */
export const inr = (v: unknown): string => `₹${num(v)}`;
/** How long something lasts, from minutes: 60 → "1 hour", 4320 → "72 hours", 30 → "30 minutes" */
export const duration = (minutes: number): string => {
  const m = Math.max(0, Math.round(Number(minutes) || 0));
  if (m >= 60 && m % 60 === 0) return `${m / 60} hour${m === 60 ? '' : 's'}`;
  return `${m} minute${m === 1 ? '' : 's'}`;
};
/** A quantity as it is (no forced decimals): 3000 → "3,000", 2.5 → "2.5" */
export const qty = (v: unknown): string => (Number(v) || 0).toLocaleString('en-IN', { maximumFractionDigits: 3 });

export const esc = (value: unknown): string => String(value ?? '')
  .replace(/&/g, '&amp;')
  .replace(/</g, '&lt;')
  .replace(/>/g, '&gt;')
  .replace(/"/g, '&quot;')
  .replace(/'/g, '&#39;');

/** "Art Card 300 GSM: 1,000 Sheets; Process Cyan: 5 Kg" (short enough for a message; four lines, then "and N more") */
export const itemSummary = (lines: { itemName: string; quantity: number; uom: string }[]): string => {
  const parts = lines.slice(0, 4).map((l) => `${l.itemName}: ${qty(l.quantity)} ${l.uom}`);
  if (lines.length > 4) parts.push(`and ${lines.length - 4} more`);
  return parts.join('; ') || '-';
};

/** Indian number words: 49790.5 → "Forty Nine Thousand Seven Hundred Ninety Rupees and Fifty Paise Only" (the current app's) */
const ONES = ['', 'One', 'Two', 'Three', 'Four', 'Five', 'Six', 'Seven', 'Eight', 'Nine', 'Ten', 'Eleven', 'Twelve', 'Thirteen', 'Fourteen', 'Fifteen', 'Sixteen', 'Seventeen', 'Eighteen', 'Nineteen'];
const TENS = ['', '', 'Twenty', 'Thirty', 'Forty', 'Fifty', 'Sixty', 'Seventy', 'Eighty', 'Ninety'];
const twoDigits = (n: number): string => (n < 20 ? ONES[n] : `${TENS[Math.floor(n / 10)]}${n % 10 ? ` ${ONES[n % 10]}` : ''}`);
const threeDigits = (n: number): string => [n >= 100 ? `${ONES[Math.floor(n / 100)]} Hundred` : '', twoDigits(n % 100)].filter(Boolean).join(' ');
export const inWords = (amount: number): string => {
  const total = Math.round((Number(amount) || 0) * 100);
  let rupees = Math.floor(total / 100);
  const paise = total % 100;
  if (rupees === 0 && paise === 0) return 'Zero Rupees Only';
  const parts = [];
  const crore = Math.floor(rupees / 1e7); rupees %= 1e7;
  const lakh = Math.floor(rupees / 1e5); rupees %= 1e5;
  const thousand = Math.floor(rupees / 1e3); rupees %= 1e3;
  if (crore) parts.push(`${crore >= 100 ? threeDigits(crore) : twoDigits(crore)} Crore`);
  if (lakh) parts.push(`${twoDigits(lakh)} Lakh`);
  if (thousand) parts.push(`${twoDigits(thousand)} Thousand`);
  if (rupees) parts.push(threeDigits(rupees));
  const words = parts.join(' ');
  return `${words ? `${words} Rupees` : ''}${paise ? `${words ? ' and ' : ''}${twoDigits(paise)} Paise` : ''} Only`;
};

export const TRANSPORT_LABELS: Record<string, string> = { road: 'Road', rail: 'Rail', air: 'Air', sea: 'Sea', courier: 'Courier', other: 'Other' };
