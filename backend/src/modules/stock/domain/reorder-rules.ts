import { DomainError } from '../../../core/domain-error';
import { LineState } from './mr-rules';
import { roundTo } from '../../../common/numbers';

/**
 * Reorder levels and projected stock (domain: no database), as agreed for the current app on 2026-10-26 (ERPNext's
 * item reorder and projected quantity, without the automatic submit):
 *  - one rule per item for the whole company: reorder level, reorder quantity, lead time in days (0 to 365, 7 when
 *    not given), in the item's stock unit
 *  - projected = usable on hand + on order (open PO lines, drafts included) + in RFQ + requested (what MRs will still
 *    buy) − wanted (what approved job MR lines still need); job MRs waiting for approval are shown, not subtracted
 *  - low: projected at or below the level; the suggestion is the reorder quantity, plus what is still missing to the
 *    level when even that leaves the item at or below it, rounded up to the unit
 */
const EPS = 1e-9;
export const STOCK_READ = 'stock_read';
export const STOCK_UPDATE = 'stock_update';
/** A planning policy's and reorder level's records in the change log */
export const REORDER_RULE = 'ITEM_REORDER';
export const MAX_REORDER_QUANTITY = 10_000_000;
export const DEFAULT_LEAD_TIME_DAYS = 7;
/**
 * The setting (owner 2026-11-22: 7 was typed in each place): the days a supplier takes when nothing says otherwise (no
 * planning policy lead time, an MR with no required date, a quote with no delivery days); DEFAULT_LEAD_TIME_DAYS its start
 */
export const DEFAULT_LEAD_DAYS = 'stock.default_lead_days';

export interface ReorderRuleValues {
  reorderLevel: number;
  reorderQty: number;
  leadTimeDays: number;
}

/** A quantity of a rule: more than 0 (in the unit's decimals), at most ten million */
const positive = (value: unknown, what: string, uom: string, decimals: number): number => {
  if (typeof value !== 'number' || !Number.isFinite(value)) throw new DomainError(`${what} must be a number of ${uom}`, 422);
  const q = roundTo(value, decimals);
  if (q <= 0) throw new DomainError(`${what} must be more than 0 ${uom}`, 422);
  if (q > MAX_REORDER_QUANTITY) throw new DomainError(`${what} can't be more than ${MAX_REORDER_QUANTITY.toLocaleString('en-IN')} ${uom}`, 422);
  return q;
};

/** A rule's figures, checked (the ones not given taken from `before`, a rule being edited) */
export const checkRuleValues = (input: { reorderLevel?: unknown; reorderQty?: unknown; leadTimeDays?: unknown }, uom: string, decimals: number, before?: ReorderRuleValues): ReorderRuleValues => {
  const lead = input.leadTimeDays === undefined || input.leadTimeDays === null ? (before?.leadTimeDays ?? DEFAULT_LEAD_TIME_DAYS) : input.leadTimeDays;
  if (!(typeof lead === 'number' && Number.isInteger(lead) && lead >= 0 && lead <= 365)) throw new DomainError('Lead time is a whole number of days from 0 to 365', 422);
  return {
    reorderLevel: positive(input.reorderLevel ?? before?.reorderLevel, 'The reorder level', uom, decimals),
    reorderQty: positive(input.reorderQty ?? before?.reorderQty, 'The reorder quantity', uom, decimals),
    leadTimeDays: lead,
  };
};

export interface StockProjection {
  /** Usable stock: unrestricted, in store and production locations of the company's plants */
  onHand: number;
  /** What approved job MR lines hold of it (their reservations); freeNow = onHand − held (information only) */
  heldForMrs: number;
  freeNow: number;
  /** Still to arrive on open POs (drafts included): ordered − received − closed short */
  onOrder: number;
  /** On POs past their delivery date and not at the gate: shown, not counted as coming until the PO has a new date */
  late: number;
  /** Asked in open RFQs (not on a PO yet) */
  inRfq: number;
  /** What MRs will still buy (ERPNext "indented"): advance and re-order MRs, and approved job MR lines short of stock */
  requested: number;
  /** What approved job MR lines (held ones too) still need: still to issue */
  wanted: number;
  /** Job MRs waiting for approval: shown, not subtracted (owner decision 2026-10-26: only approved MRs take stock) */
  waiting: number;
  projected: number;
}

export const projectedOf = (f: Omit<StockProjection, 'projected' | 'freeNow'>): StockProjection => {
  const r = (v: number) => roundTo(v, 3);
  return {
    onHand: r(f.onHand), heldForMrs: r(f.heldForMrs), freeNow: r(f.onHand - f.heldForMrs), onOrder: r(f.onOrder), late: r(f.late), inRfq: r(f.inRfq), requested: r(f.requested),
    wanted: r(f.wanted), waiting: r(f.waiting), projected: r(f.onHand + f.onOrder + f.inRfq + f.requested - f.wanted),
  };
};

/**
 * What an advance or re-order MR line will still buy: as asked (approved for less: that; rejected: nothing), less
 * what its own re-order MRs cover, what is ordered for it on POs (received included, closed short not) and what is in
 * its open RFQs. A held or undecided line counts: it may still be bought (the current app's "requested")
 */
export const stillToBuy = (l: LineState, f: { ordered: number; inRfq: number }): number => {
  if (l.decision === 'rejected') return 0;
  const asked = l.decision === 'approved' ? (l.approvedQty ?? l.quantity) : l.quantity;
  return Math.max(0, asked - l.reorderedQty - f.ordered - f.inRfq);
};

/** At or below the reorder level (the current app) */
export const isLow = (rule: { reorderLevel: number }, projected: number): boolean => projected <= rule.reorderLevel + EPS;

/** How far below: critical (at or below a quarter of the level), high (half), else medium (the dashboard's split) */
export const severityOf = (rule: { reorderLevel: number }, projected: number): 'critical' | 'high' | 'medium' => {
  if (projected <= rule.reorderLevel * 0.25 + EPS) return 'critical';
  if (projected <= rule.reorderLevel * 0.5 + EPS) return 'high';
  return 'medium';
};

/**
 * What to buy at this projected stock: the reorder quantity; when the projected stock plus that would still be at or
 * below the level, what is missing to the level is added (the current app's rule, as the owner gave it); rounded up to
 * the unit's decimals (whole sheets)
 */
export const suggestedQty = (rule: { reorderLevel: number; reorderQty: number }, projected: number, decimals: number): number => {
  let qty = rule.reorderQty;
  if (projected + qty <= rule.reorderLevel + EPS) qty += rule.reorderLevel - projected;
  const f = 10 ** decimals;
  return Math.ceil(roundTo(qty * f, 6) - EPS) / f;
};

/**
 * One buy of an item at or below its reorder point, before the MOQ and packs: the policy's lot sizing, or as it always
 * was with none set. Min-Max fills to the Max. Lot for lot buys the gap; standing exactly on the level there is no gap, so
 * it buys the reorder quantity as before
 */
export const lotQty = (rule: { reorderLevel: number; reorderQty: number }, projected: number, decimals: number, lot?: { lotSizing: string | null; maxStock: number | null }): number => {
  const f = 10 ** decimals;
  const up = (q: number) => Math.ceil(roundTo(q * f, 6) - EPS) / f;
  if (lot?.lotSizing === 'min_max' && lot.maxStock !== null && lot.maxStock > projected) return up(lot.maxStock - projected);
  if (lot?.lotSizing === 'lot_for_lot' && rule.reorderLevel > projected) return up(rule.reorderLevel - projected);
  return suggestedQty(rule, projected, decimals);
};

/** The low-stock list's order: furthest below the level first (relative to the level), then by name */
export const lowStockOrder = (a: { reorderLevel: number; projected: number; itemName: string }, b: { reorderLevel: number; projected: number; itemName: string }): number =>
  (a.projected - a.reorderLevel) / (a.reorderLevel || 1) - (b.projected - b.reorderLevel) / (b.reorderLevel || 1) || a.itemName.localeCompare(b.itemName);
