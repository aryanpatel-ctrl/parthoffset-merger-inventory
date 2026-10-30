import { DomainError } from '../../../core/domain-error';

/**
 * MR rules (domain: no database), as agreed for the current app:
 *  - line figures, each with one owner (2026-10-16): still to issue = approved (or asked, before the decision) −
 *    issued − re-ordered; available = this line's reservation + free stock; short = still to issue − available;
 *    to RFQ = short − in RFQ − on order
 *  - per-line review (2026-10-22): approve (or approve less, with a reason), hold, reject (with a reason); any line
 *    approved → the MR is approved; only holds → under review; every line rejected → rejected
 *  - reservations: job (and supplementary) MRs reserve usable stock, oldest submission first
 */
export const MR_TYPES = ['job', 'advance', 'supplementary', 'reorder'] as const;
export type MrType = (typeof MR_TYPES)[number];
export type LineDecision = 'pending' | 'approved' | 'held' | 'rejected';

export const mrTypeOf = (value: string): MrType => {
  if (!MR_TYPES.includes(value as MrType)) throw new DomainError(`MR type is one of: ${MR_TYPES.join(', ')}`, 422);
  return value as MrType;
};

/** Job MRs (and their supplementary MRs) use stock already there; advance and re-order MRs buy their full quantity */
export const reservesStock = (type: MrType): boolean => type === 'job' || type === 'supplementary';

export interface LineState {
  quantity: number;
  decision: LineDecision;
  approvedQty: number | null;
  issuedQty: number;
  reorderedQty: number;
}

export const stillToIssue = (l: LineState): number => {
  if (l.decision === 'rejected') return 0;
  const base = l.decision === 'approved' ? (l.approvedQty ?? l.quantity) : l.quantity;
  return Math.max(0, base - l.issuedQty - l.reorderedQty);
};

export interface LineFigures {
  stillToIssue: number;
  reserved: number;
  free: number;
  available: number;
  short: number;
  inRfq: number;
  onOrder: number;
  toRfq: number;
}

export const lineFigures = (l: LineState, type: MrType, f: { reserved: number; free: number; inRfq: number; onOrder: number }): LineFigures => {
  const toIssue = stillToIssue(l);
  // An advance MR shows the free stock (for information, as the current app) but buys its full quantity
  const available = reservesStock(type) ? f.reserved + f.free : f.free;
  const short = reservesStock(type) ? Math.max(0, toIssue - available) : toIssue;
  // A held line still needs what it asks, but nothing is bought for it until it is decided (the current app)
  const toRfq = l.decision === 'held' ? 0 : Math.max(0, short - f.inRfq - f.onOrder);
  return { stillToIssue: toIssue, reserved: f.reserved, free: f.free, available, short, inRfq: f.inRfq, onOrder: f.onOrder, toRfq };
};

/** Usable stock given to the open demands in order (oldest submission first); what is left is free */
export const allocate = (onHand: number, demands: { lineId: string; quantity: number }[]) => {
  let left = Math.max(0, onHand);
  const reserved = new Map<string, number>();
  for (const d of demands) {
    const r = Math.min(left, Math.max(0, d.quantity));
    reserved.set(d.lineId, r);
    left -= r;
  }
  return { reserved, free: left };
};

export interface ReviewDecision {
  lineId: string;
  decision: 'approve' | 'hold' | 'reject';
  /** Approve less: the quantity approved (less than asked) */
  quantity?: number;
  reason?: string;
}

/**
 * A reviewer's decisions, checked against the lines: every line waiting for a decision gets one (a held line may
 * stay held), a decided line is never decided again, approve less needs a reason and a quantity below the one asked,
 * reject needs a reason
 */
export const checkReview = (lines: { id: string; lineNo: number; quantity: number; decision: LineDecision }[], decisions: ReviewDecision[]): Map<string, ReviewDecision> => {
  const byId = new Map(lines.map((l) => [l.id, l]));
  const chosen = new Map<string, ReviewDecision>();
  for (const d of decisions) {
    const line = byId.get(d.lineId);
    if (!line) throw new DomainError('A decision is for a line that is not on this MR', 422);
    const at = `Line ${line.lineNo}`;
    if (chosen.has(d.lineId)) throw new DomainError(`${at} has two decisions`, 422);
    if (line.decision === 'approved' || line.decision === 'rejected') throw new DomainError(`${at} is already ${line.decision}`, 409);
    if (!['approve', 'hold', 'reject'].includes(d.decision)) throw new DomainError(`${at}: the decision is approve, hold or reject`, 422);
    if (d.decision === 'reject' && !d.reason?.trim()) throw new DomainError(`${at}: a reason is required to reject`, 422);
    if (d.decision === 'approve' && d.quantity !== undefined && d.quantity !== line.quantity) {
      if (!(typeof d.quantity === 'number' && d.quantity > 0)) throw new DomainError(`${at}: to approve none of it, reject it`, 422);
      if (d.quantity > line.quantity) throw new DomainError(`${at}: can't approve more than asked (${line.quantity})`, 422);
      if (!d.reason?.trim()) throw new DomainError(`${at}: a reason is required to approve less than asked`, 422);
    }
    chosen.set(d.lineId, d);
  }
  const undecided = lines.filter((l) => l.decision === 'pending' && !chosen.has(l.id));
  if (undecided.length) throw new DomainError(`Every line needs a decision (line ${undecided.map((l) => l.lineNo).join(', ')} has none)`, 422);
  return chosen;
};

/** The MR's status from its lines' decisions (null: no decision made yet) */
export const mrOutcome = (decisions: LineDecision[]): 'approved' | 'under_review' | 'rejected' | null => {
  if (decisions.some((d) => d === 'approved')) return 'approved';
  if (decisions.some((d) => d === 'pending')) return null;
  if (decisions.some((d) => d === 'held')) return 'under_review';
  return 'rejected';
};
