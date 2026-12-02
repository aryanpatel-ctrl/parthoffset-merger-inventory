import { DomainError } from '../../../core/domain-error';
import { optionalText } from '../../../common/fields';

/**
 * Dispatch rules (domain: no database), as the current app's Dispatch form and service have them, with the
 * platform's checks on top:
 *  - a line is an order (or one of its batches: an order in batches is dispatched per batch) of the dispatch's
 *    client and plant; its ordered quantity is the order's (the batch's), the produced quantity what went and what it
 *    may take of the order's usable finished goods (shareOf)
 *  - more than ordered may go, as the current app's "Completed (Extra)", up to what its Job Cards produced (the
 *    over-delivery limit, as SAP's over-delivery tolerance; owner decision 2026-10-31): also once the order (batch) is
 *    fully dispatched, when its Job Cards produce more (a reopened order on a new Job Sheet). Nothing produced beyond
 *    what went: refused, saying so (the current form skips a fully dispatched line as a duplicate). A closed order
 *    takes nothing until it is reopened for dispatch (the dispatch service)
 *  - the line keeps the figures it was checked on (ordered, produced, dispatched before, balance, status), as the
 *    current app saves them
 *  - the challan number is typed, or (none typed, or typing switched off: dispatch.challan_number_typed) the next of
 *    the DCH series when the dispatch goes; saved once per company (whatever its letter case) while not cancelled
 */

/** The current app's line statuses */
export const LINE_STATUSES = ['Open', 'Partial', 'Completed', 'Completed (Extra)'] as const;
export type LineStatus = (typeof LINE_STATUSES)[number];

/** Fields that may still change once dispatched (the transport details often come later); the rest is fixed */
export const TRANSPORT_FIELDS = ['transporter', 'lrDocketNo', 'vehicleNo', 'eWayBillNo', 'boxesCount', 'grossWeight'] as const;

/** At most this many lines on one dispatch */
export const MAX_LINES = 100;

/** A line's status for what has gone in all (before and with this line) against what was ordered */
export const lineStatusOf = (ordered: number, shipped: number): LineStatus => {
  if (shipped > ordered) return 'Completed (Extra)';
  if (shipped === ordered && shipped > 0) return 'Completed';
  return shipped > 0 ? 'Partial' : 'Open';
};

/** The current app's balance: still to go, or (Completed (Extra)) how much more than ordered went */
export const balanceOf = (ordered: number, shipped: number): number => (shipped > ordered ? shipped - ordered : ordered - shipped);

/** What an order (or batch) stands at for a dispatch line: ordered, produced, dispatched before it */
export interface LineFigures {
  ordered: number;
  produced: number;
  dispatched: number;
}

/**
 * A line's quantity checked against its order (batch): up to what was produced, beyond what was ordered too (Completed
 * (Extra)) unless the plant caps it (`overPct`: ERPNext's over delivery allowance, at most that % above what was ordered;
 * none: no cap but what was produced). Returns the figures the line keeps (point in time)
 */
export const checkLine = (label: string, quantity: number, f: LineFigures, overPct: number | null = null, mayExceed = false) => {
  if (f.produced <= 0) throw new DomainError(`${label}: nothing is produced for it yet`, 409);
  if (f.dispatched >= f.ordered && f.dispatched >= f.produced) {
    throw new DomainError(`${label} is fully dispatched (${f.dispatched} of ${f.ordered}) and nothing more is produced for it (${f.produced} produced): more goes once its Job Cards make more`, 409);
  }
  if (f.dispatched + quantity > f.produced) {
    const left = Math.max(0, f.produced - f.dispatched);
    throw new DomainError(`${label}: at most ${left} more can go (${f.produced} produced, ${f.dispatched} dispatched)`, 422);
  }
  const shipped = f.dispatched + quantity;
  if (overPct !== null && overPct !== undefined) {
    const cap = Math.floor(f.ordered * (1 + overPct / 100));
    // Beyond the allowance only for whoever holds overDeliveryReceipt_allow, with a reason (the caller asks for it)
    // ERPNext's words (status_updater: over delivery allowance), ours after them
    if (shipped > cap && !mayExceed) throw new DomainError(`This document is over limit by ${shipped - cap} for ${label}. ${label}: at most ${Math.max(0, cap - f.dispatched)} more can go: ${f.ordered} ordered, ${f.dispatched} dispatched, and ${overPct}% more than ordered is allowed (more needs the right overDeliveryReceipt_allow and a reason)`, 422);
  }
  return { ordered: f.ordered, produced: f.produced, alreadyDispatched: f.dispatched, balance: balanceOf(f.ordered, shipped), lineStatus: lineStatusOf(f.ordered, shipped) };
};

/** Does a line go beyond its over-delivery allowance (none: no cap but what was produced)? */
export const beyondAllowance = (quantity: number, f: { ordered: number; dispatched: number }, overPct: number | null): boolean =>
  overPct !== null && overPct !== undefined && f.dispatched + quantity > Math.floor(f.ordered * (1 + overPct / 100));

/** A typed challan number, or none (the DCH series gives it when it is dispatched): up to 50 characters */
export const optionalChallanNoOf = (value: unknown): string | null => {
  const text = typeof value === 'string' ? value.trim() : typeof value === 'number' ? String(value) : '';
  if (!text) return null;
  if (text.length > 50) throw new DomainError('The challan number is at most 50 characters', 422);
  return text;
};

/** One position of an order (the order itself, or each of its batches): ordered and dispatched */
export interface Position { ordered: number; dispatched: number }

/** An order's dispatch status from its positions: fully once every position has gone, partly once any has */
export const dispatchStatusOf = (positions: Position[]): 'not_dispatched' | 'partly_dispatched' | 'fully_dispatched' => {
  if (positions.length && positions.every((p) => p.dispatched >= p.ordered)) return 'fully_dispatched';
  return positions.some((p) => p.dispatched > 0) ? 'partly_dispatched' : 'not_dispatched';
};

/** What is still to go and what went beyond the order, per position */
export const pendingOf = (p: Position) => ({ pending: Math.max(0, p.ordered - p.dispatched), extra: Math.max(0, p.dispatched - p.ordered) });

/**
 * What a position (the order, or one of its batches) may take of the order's usable finished goods (manufacturing F7:
 * the stock is the order's, shared by its batches): up to what it still needs, and beyond that (Completed (Extra)) only
 * what the other batches don't still need
 */
export const shareOf = (usable: number, pending: number, othersPending: number): number => Math.max(0, Math.min(usable, Math.max(pending, usable - othersPending)));

/** What may still go of a position: what was produced for it and has not gone (beyond the order too: Completed (Extra)) */
export const canGoOf = (p: { produced: number; dispatched: number }) => Math.max(0, p.produced - p.dispatched);

/** The challan number: required, as typed (trimmed), up to 50 characters */
export const challanNoOf = (value: unknown): string => {
  const text = typeof value === 'string' ? value.trim() : typeof value === 'number' ? String(value) : '';
  if (!text) throw new DomainError('Challan Number and Client are required', 422);
  if (text.length > 50) throw new DomainError('The challan number is at most 50 characters', 422);
  return text;
};

/** A challan date: not after today (the company's) */
export const checkChallanDate = (date: string, today: string) => {
  if (date > today) throw new DomainError(`The challan date can't be in the future (${date})`, 422);
};

/** Optional transport text; the current form's "-" (nothing read from the challan) is none */
export const transportText = (value: unknown, what: string, max: number): string | null => {
  const text = optionalText(value, what, max);
  return text === '-' ? null : text;
};

/** An e-way bill number: 12 digits (spaces aside), or none */
export const eWayBillOf = (value: unknown): string | null => {
  const text = transportText(value, 'E-way bill number', 20);
  if (text === null) return null;
  const digits = text.replace(/\s+/g, '');
  if (!/^\d{12}$/.test(digits)) throw new DomainError(`An e-way bill number is 12 digits ("${text}")`, 422);
  return digits;
};

/** The boxes on the vehicle: a whole number, 0 or more */
export const boxesOf = (value: unknown): number => {
  if (value === undefined || value === null || value === '') return 0;
  if (!(typeof value === 'number' && Number.isInteger(value) && value >= 0 && value <= 1_000_000)) throw new DomainError('The boxes count is a whole number, 0 or more', 422);
  return value;
};

/** The gross weight in Kg: 0 or more, at most 3 decimals */
export const grossWeightOf = (value: unknown): number => {
  if (value === undefined || value === null || value === '') return 0;
  if (!(typeof value === 'number' && Number.isFinite(value) && value >= 0 && value < 1e11 && Math.abs(Math.round(value * 1000) - value * 1000) < 1e-6)) {
    throw new DomainError('The gross weight is 0 or more Kg, at most 3 decimals', 422);
  }
  return value;
};

/** A line's pieces: a whole number, more than 0 */
export const dispatchQtyOf = (value: unknown, line: number): number => {
  if (!(typeof value === 'number' && Number.isInteger(value) && value > 0 && value <= 1_000_000_000)) throw new DomainError(`Line ${line}: the dispatch quantity is a whole number of pieces, more than 0`, 422);
  return value;
};
