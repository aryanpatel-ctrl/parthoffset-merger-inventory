/**
 * Stock reservation in ERPNext's words (BUILD-PLAN Phase 4, 2026-12-01; no database). Holds are derived (ReservationService):
 * these words only name what a job MR line, and a job, hold now.
 *   a line   Reserved (holds all it still needs) · Partially Reserved · Not Reserved · Unreserved (gave its hold up) ·
 *            Partially Delivered (some issued, the rest held) · Delivered (all issued) · Closed · Cancelled
 *   a job    "Stock Reserved" when every line still needing stock holds all of it; "Stock Partially Reserved" when any holds
 *            less, a line holding nothing included (ERPNext says Stock Reserved with an item at 0: its bug 19); none when
 *            nothing is held at all
 */
export type LineReservation = 'Reserved' | 'Partially Reserved' | 'Not Reserved' | 'Unreserved' | 'Partially Delivered' | 'Delivered' | 'Closed' | 'Cancelled';
export type JobReservation = 'Stock Reserved' | 'Stock Partially Reserved' | null;

const EPS = 1e-9;

export interface LineHold { mrStatus: string; decision: string; toIssue: number; issued: number; reserved: number; released: boolean; open: boolean }

export const lineReservation = (l: LineHold): LineReservation => {
  if (l.mrStatus === 'cancelled') return 'Cancelled';
  if (l.decision === 'rejected') return 'Closed';
  if (l.decision === 'approved' && l.toIssue <= EPS) return l.issued > EPS ? 'Delivered' : 'Closed';
  if (!l.open) return l.reserved > EPS ? 'Partially Reserved' : 'Closed';
  if (l.decision !== 'approved') return 'Not Reserved';
  if (l.reserved + EPS >= l.toIssue) return l.issued > EPS ? 'Partially Delivered' : 'Reserved';
  if (l.reserved > EPS) return 'Partially Reserved';
  return l.released ? 'Unreserved' : 'Not Reserved';
};

/** The job's word, from its lines still needing stock ({ need, reserved }) */
export const jobReservation = (lines: { need: number; reserved: number }[]): JobReservation => {
  const needing = lines.filter((l) => l.need > EPS);
  if (!needing.length || !needing.some((l) => l.reserved > EPS)) return null;
  return needing.every((l) => l.reserved + EPS >= l.need) ? 'Stock Reserved' : 'Stock Partially Reserved';
};
