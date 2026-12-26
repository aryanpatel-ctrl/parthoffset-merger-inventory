import { DomainError } from '../../../core/domain-error';
import { MOVEMENT_TYPES } from './movement-types';
import { MIN_REASON } from '../../../core/documents/lifecycle';

/**
 * Batches: their expiry and quality (domain: no database), as agreed for the current app (S10: an expired lot is never
 * issued; it waits for a retest that gives it a new expiry date, or is scrapped) and SAP batch management (shelf-life
 * expiration date, batch derivation, recurring inspection with its usage decision):
 *  - a delivery's expiry: the supplier's batch expiry entered at the GRN, else the receipt date + the item's shelf life
 *    days when it has one, else none; a batch has one expiry date (a later delivery of it brings the same or none)
 *  - expired from the day after its expiry date (usable on the day itself, as the current app)
 *  - a batch made by moving stock out of another one follows that batch's expiry and status (SAP: batch derivation)
 *  - an expired batch, or one a failed retest blocked, is never issued and never moved into usable stock; stock never
 *    moves into another batch that would give it a longer life
 *  - a retest (QC): pass gives a new expiry date after the QC date; fail blocks the batch
 *  - an extension: a later expiry date, with its reason and the QC result it rests on
 *  - a Quality Hold (owner 2026-12-21, plan.txt step 25: "a blocked lot must remain unavailable even after it has been
 *    issued to a job"): held wherever it is, a job's work in process and a job worker too. Its stock is never issued,
 *    sent to a job worker, supplied, delivered or used by a Material Issue, and never moved into usable stock; what a job
 *    already used is still booked (Job consumption), and it may go out as a return to the supplier, scrap or a count.
 *    Rejected on its hold: the same, for good (no retest or release brings it back)
 */
export const BATCH_STATUSES = ['usable', 'blocked', 'held', 'rejected'] as const;
export type BatchStatus = (typeof BATCH_STATUSES)[number];

/** What a batch is now: its own expiry and status, or those of the batch it follows */
export interface BatchState { batch: string; expiryDate: string | null; status: BatchStatus }

const DATE = /^\d{4}-\d{2}-\d{2}$/;

/** A real calendar date 'YYYY-MM-DD' (2026-02-30 is not one) */
export const isDate = (value: unknown): value is string => typeof value === 'string' && DATE.test(value)
  && !Number.isNaN(Date.parse(`${value}T00:00:00Z`)) && new Date(`${value}T00:00:00Z`).toISOString().slice(0, 10) === value;

export const checkDate = (value: unknown, what: string): string => {
  if (!isDate(value)) throw new DomainError(`${what} is a date like 2026-10-30 ("${String(value)}")`, 422);
  return value;
};

export const addDays = (date: string, days: number): string => new Date(Date.parse(`${date}T00:00:00Z`) + days * 864e5).toISOString().slice(0, 10);

export const isExpired = (state: Pick<BatchState, 'expiryDate'> | null, onDate: string): boolean => !!state?.expiryDate && state.expiryDate < onDate;

/** May stock of this batch be used on that date? (not expired, not blocked by a failed retest) */
export const isUsableBatch = (state: BatchState | null, onDate: string): boolean => !state || (state.status === 'usable' && !isExpired(state, onDate));

export type ExpiryFrom = 'supplier' | 'shelf_life' | 'batch';

/**
 * The expiry a delivery's batch comes with: the one entered (the supplier's), else the batch's own when it is already
 * known (an earlier delivery of the same supplier batch), else the receipt date + the item's shelf life, else none
 */
export const receivedExpiry = (at: string, input: { entered?: string | null; receiptDate: string; shelfLifeDays: number | null; batch: BatchState | null }): { expiryDate: string | null; from: ExpiryFrom | null } => {
  if (input.entered) {
    const entered = checkDate(input.entered, `${at}: the expiry date`);
    if (input.batch?.expiryDate && input.batch.expiryDate !== entered) {
      throw new DomainError(`${at}: batch ${input.batch.batch} already has the expiry date ${input.batch.expiryDate} (one batch, one expiry date)`, 422);
    }
    return { expiryDate: entered, from: 'supplier' };
  }
  if (input.batch?.expiryDate) return { expiryDate: input.batch.expiryDate, from: 'batch' };
  if (input.shelfLifeDays) return { expiryDate: addDays(input.receiptDate, input.shelfLifeDays), from: 'shelf_life' };
  return { expiryDate: null, from: null };
};

/** On a Quality Hold, or rejected on one: out of use wherever its stock is */
export const isHeld = (state: Pick<BatchState, 'status'> | null): boolean => state?.status === 'held' || state?.status === 'rejected';

/** Movements a held (or rejected) batch never makes, besides an issue: its stock goes on to no work and no customer */
const HELD_STOPS = ['to_job_worker', 'supply_to_job_worker', 'to_tool_vendor', 'delivery', 'material_issue', 'repack_out'];

/** Why stock of this batch can't be used on that date, in words (null: it can) */
export const unusableWhy = (itemName: string, state: BatchState | null, onDate: string): string | null => {
  if (!state) return null;
  if (state.status === 'blocked') return `batch ${state.batch} of ${itemName} failed its retest: it is blocked (a retest that passes releases it)`;
  if (state.status === 'held') return `batch ${state.batch} of ${itemName} is on a Quality Hold: it is not used until QC releases it`;
  if (state.status === 'rejected') return `batch ${state.batch} of ${itemName} was rejected on its Quality Hold: it is only returned to the supplier or scrapped`;
  if (isExpired(state, onDate)) return `batch ${state.batch} of ${itemName} expired on ${state.expiryDate}`;
  return null;
};

/** One stock movement as the batch rules see it */
export interface BatchMove {
  at: string;
  movementType: string;
  itemName: string;
  /** The batch the stock leaves (an out movement or a transfer) */
  from: BatchState | null;
  /** A transfer: where the stock goes (usable: unrestricted stock at a store or production location), the batch it ends in, and whether that batch is the same as or follows the same batch as the one it leaves */
  into?: { usable: boolean; state: BatchState | null; batchChange: boolean; sameRoot: boolean };
}

/**
 * The batch rules of one movement on its posting date: an expired or blocked batch is never issued and never moved
 * into usable stock; a batch change never gives stock a longer life, and stock of a blocked batch stays in it
 */
export const checkBatchMove = (m: BatchMove, postingDate: string): void => {
  const why = unusableWhy(m.itemName, m.from, postingDate);
  if (MOVEMENT_TYPES[m.movementType]?.issues && why) {
    throw new DomainError(`${m.at}: ${why}: ${m.from?.status !== 'usable' ? 'its stock is never issued' : 'expired stock is never issued (retest it with a new expiry date, or scrap it)'}`, 409);
  }
  if (isHeld(m.from) && HELD_STOPS.includes(m.movementType)) throw new DomainError(`${m.at}: ${why}: its stock goes nowhere it would be used`, 409);
  if (!m.into) return;
  if (m.into.usable && why) throw new DomainError(`${m.at}: ${why}: its stock can't be moved into usable stock (only into blocked stock, a quarantine or a scrap location)`, 409);
  const target = unusableWhy(m.itemName, m.into.state, postingDate);
  if (m.into.usable && target) throw new DomainError(`${m.at}: ${target}: stock can't be moved into it as usable stock`, 409);
  if (!m.into.batchChange || m.into.sameRoot || !m.from) return;
  if (m.from.status === 'blocked') throw new DomainError(`${m.at}: batch ${m.from.batch} of ${m.itemName} failed its retest: its stock stays in its own batch`, 409);
  if (isHeld(m.from)) throw new DomainError(`${m.at}: ${unusableWhy(m.itemName, m.from, postingDate)}: its stock stays in its own batch`, 409);
  const to = m.into.state;
  if (m.from.expiryDate && (!to?.expiryDate || to.expiryDate > m.from.expiryDate)) {
    throw new DomainError(`${m.at}: batch ${to?.batch ?? 'the new batch'} ${to?.expiryDate ? `keeps until ${to.expiryDate}` : 'has no expiry date'}, batch ${m.from.batch} only until ${m.from.expiryDate}: moving the stock into it would give it a longer life (retest or extend batch ${m.from.batch} first)`, 409);
  }
};

export const RETEST_RESULTS = ['pass', 'fail'] as const;
export type RetestResult = (typeof RETEST_RESULTS)[number];
export interface RetestInput { result?: string; newExpiryDate?: string | null; inspectedOn?: string | null; notes?: string | null }

/** The QC date: today when none, never in the future */
const qcDate = (value: string | null | undefined, today: string): string => {
  const on = value ? checkDate(value, 'The QC date') : today;
  if (on > today) throw new DomainError(`The QC date can't be in the future (${on})`, 422);
  return on;
};

/**
 * A retest of a batch (SAP: recurring inspection, usage decision): pass gives a new expiry date after the QC date and
 * not in the past (it may be earlier than the old one: the test decides), and releases a batch a failed retest
 * blocked; fail blocks the batch, with what was found
 */
export const checkRetest = (state: BatchState, input: RetestInput, today: string): { result: RetestResult; newExpiryDate: string | null; inspectedOn: string; notes: string | null } => {
  const result = input.result as RetestResult;
  if (!RETEST_RESULTS.includes(result)) throw new DomainError(`The retest result is ${RETEST_RESULTS.join(' or ')}`, 422);
  const inspectedOn = qcDate(input.inspectedOn, today);
  const notes = input.notes?.trim() || null;
  if (isHeld(state)) throw new DomainError(`Batch ${state.batch} is ${state.status === 'held' ? 'on a Quality Hold: its hold is released or rejected, not retested' : 'rejected on its Quality Hold: it is not retested'}`, 409);
  if (result === 'fail') {
    if (input.newExpiryDate) throw new DomainError('A failed retest gives no new expiry date: the batch is blocked', 422);
    if (!notes || notes.length < MIN_REASON) throw new DomainError(`Write what the retest found (at least ${MIN_REASON} characters)`, 422);
    if (state.status === 'blocked') throw new DomainError(`Batch ${state.batch} is already blocked by a failed retest`, 409);
    return { result, newExpiryDate: null, inspectedOn, notes };
  }
  if (!input.newExpiryDate) throw new DomainError('A retest that passes gives the batch its new expiry date', 422);
  const newExpiryDate = checkDate(input.newExpiryDate, 'The new expiry date');
  if (newExpiryDate <= inspectedOn || newExpiryDate < today) throw new DomainError(`The new expiry date ${newExpiryDate} must be after the QC date (${inspectedOn}) and not in the past`, 422);
  return { result, newExpiryDate, inspectedOn, notes };
};

export interface ExtensionInput { newExpiryDate?: string | null; reason?: string | null; qcResult?: string | null; inspectedOn?: string | null }

/** An extension of a batch's expiry: later than the one it has, not in the past, with its reason and the QC result */
export const checkExtension = (state: BatchState, input: ExtensionInput, today: string): { newExpiryDate: string; reason: string; qcResult: string; inspectedOn: string } => {
  if (state.status === 'blocked') throw new DomainError(`Batch ${state.batch} failed its retest: only a retest that passes releases it`, 409);
  if (isHeld(state)) throw new DomainError(`Batch ${state.batch} is ${state.status === 'held' ? 'on a Quality Hold' : 'rejected on its Quality Hold'}: its expiry is not extended`, 409);
  if (!state.expiryDate) throw new DomainError(`Batch ${state.batch} has no expiry date: there is nothing to extend`, 409);
  const reason = input.reason?.trim() || '';
  if (reason.length < MIN_REASON) throw new DomainError(`Give the reason for extending the expiry (at least ${MIN_REASON} characters)`, 422);
  const qcResult = input.qcResult?.trim() || '';
  if (!qcResult) throw new DomainError('Give the QC result the extension rests on (the test and what it found)', 422);
  const inspectedOn = qcDate(input.inspectedOn, today);
  if (!input.newExpiryDate) throw new DomainError('Give the new expiry date', 422);
  const newExpiryDate = checkDate(input.newExpiryDate, 'The new expiry date');
  if (newExpiryDate <= state.expiryDate) throw new DomainError(`An extension gives a later expiry date than ${state.expiryDate} (${newExpiryDate})`, 422);
  if (newExpiryDate < today) throw new DomainError(`The new expiry date ${newExpiryDate} is in the past`, 422);
  return { newExpiryDate, reason, qcResult, inspectedOn };
};
