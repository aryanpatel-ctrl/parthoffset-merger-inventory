import { DomainError } from '../../../core/domain-error';

/**
 * MR rules (domain: no database), as agreed for the current app:
 *  - line figures, each with one owner (2026-10-16): still to issue = approved (or asked, before the decision) −
 *    issued − re-ordered; available = this line's reservation + free stock; short = still to issue − available;
 *    to RFQ = short − in RFQ − on order
 *  - per-line review (2026-10-22): approve (or approve less, with a reason), hold, reject (with a reason); any line
 *    approved → the MR is approved; only holds → under review; every line rejected → rejected
 *  - reservations: job (and supplementary) MRs reserve usable stock, oldest submission first
 *  - an advance purchase says why it is bought ahead (2026-10-16), the same item + specification never twice on one
 *    MR (2026-10-26), a rejected line accepted by the requester (2026-10-23)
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
/** A job's demand: a job or supplementary MR, or a re-order MR replacing goods for a job (it is issued to that job) */
export const isJobDemand = (type: MrType, jobDocId: string | null | undefined): boolean => reservesStock(type) || (type === 'reorder' && !!jobDocId);
/** What is left of a quantity after rounding: no real stock */
const HELD_EPS = 1e-9;
/** MRs waiting for a decision: submitted, or held at review */
export const MR_IN_REVIEW = ['pending_approval', 'under_review'];
/**
 * MRs whose approved job lines hold a reservation (an MR still in review may have some lines approved; a Job Card's MR sent
 * back over what it asks more keeps holding what was approved before)
 */
export const MR_RESERVING = [...MR_IN_REVIEW, 'approved', 'sent_back'];
/** MRs whose lines still count (a closed, fulfilled, cancelled or rejected MR asks for nothing more) */
export const MR_OPEN = ['draft', ...MR_RESERVING];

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

/**
 * What an approved line may still take at an issue: what it still needs and the over-issue allowance on what it asks
 * (owner 2026-11-17: paper goes in reams and ink in tins, so the last issue may round up; ERPNext: Over Transfer
 * Allowance). 0%: never more than it still needs
 */
export const issueRoomOf = (l: LineState, overPercent: number): number => {
  if (l.decision !== 'approved') return 0;
  const base = l.approvedQty ?? l.quantity;
  return Math.max(0, Math.round((base * (1 + Math.max(0, overPercent) / 100) - l.issuedQty - l.reorderedQty) * 1000) / 1000);
};

export interface LineFigures {
  stillToIssue: number;
  reserved: number;
  free: number;
  available: number;
  short: number;
  inRfq: number;
  onOrder: number;
  /** Received on its PO lines (stock units) */
  received: number;
  /** What open POs and RFQs of this item, not this line's own, cover of it, and which ones */
  coming: number;
  comingOn: string[];
  /** A floor item's shortage: bought from the Buying List, not from this MR */
  onBuyingList: number;
  toRfq: number;
}

export const lineFigures = (l: LineState, type: MrType, f: { reserved: number; free: number; inRfq: number; onOrder: number; received?: number; coming?: number; comingOn?: string[]; floor?: boolean }): LineFigures => {
  const toIssue = stillToIssue(l);
  // An advance MR shows the free stock (for information, as the current app) but buys its full quantity
  const available = reservesStock(type) ? f.reserved + f.free : f.free;
  const short = reservesStock(type) ? Math.max(0, toIssue - available) : toIssue;
  // A job line's received goods are in its reservation (available); an advance or re-order line's are free stock,
  // so what was received for it is not bought again
  const received = f.received ?? 0;
  const bought = f.inRfq + f.onOrder + (reservesStock(type) ? 0 : received);
  // A held line still needs what it asks, but nothing is bought for it until it is decided (the current app)
  // What is already coming for this item covers it first (coverFromSupply): only the rest is bought
  const coming = f.coming ?? 0;
  const open = l.decision === 'held' ? 0 : Math.max(0, short - bought - coming);
  // Floor material is bought by the factory (SAP: collective requirements): the job's line goes to the Buying List, never to RFQ
  const floor = !!f.floor && reservesStock(type);
  return { stillToIssue: toIssue, reserved: f.reserved, free: f.free, available, short, inRfq: f.inRfq, onOrder: f.onOrder, received, coming, comingOn: f.comingOn ?? [], onBuyingList: floor ? open : 0, toRfq: floor ? 0 : open };
};

/**
 * The net requirement of an item's job lines (SAP: stock, then receipts, then a proposal for the shortage): `spare` is what
 * open POs and RFQs bring with no job line behind them (an advance purchase, a direct PO). A line's own RFQ or PO covers it
 * first and what it brings beyond its shortage is spare too (a whole tin for a few grams). The rest goes down the lines
 * in the holds' order; what is left stays for a line not approved yet.
 */
/**
 * Stock Complete: an approved job MR with every line decided and all it still needs held in stock for it (owner
 * 2026-11-05; SAP: an order's material status, worked out and never typed). Only physical stock held counts: nothing on
 * order, in an RFQ or a requisition does. Release goes only then.
 */
export const isStockComplete = (mr: { status: string; mrType: MrType; jobDocId: string | null; lines: { id: string; decision: LineDecision }[] }, figures: Map<string, LineFigures> | undefined): boolean => {
  if (!figures || mr.status !== 'approved' || !isJobDemand(mr.mrType, mr.jobDocId)) return false;
  const lines = mr.lines.filter((l) => l.decision !== 'rejected');
  return lines.length > 0 && lines.every((l) => {
    const f = figures.get(l.id);
    return l.decision === 'approved' && !!f && f.stillToIssue - f.reserved <= HELD_EPS;
  });
};

export const coverFromSupply = (lines: { lineId: string; short: number; own: number }[], spare: number) => {
  let left = lines.reduce((t, l) => t + Math.max(0, l.own - l.short), Math.max(0, spare));
  const coming = new Map<string, number>();
  for (const l of lines) {
    const take = Math.min(left, Math.max(0, l.short - l.own));
    coming.set(l.lineId, take);
    left -= take;
  }
  return { coming, left };
};

/**
 * Usable stock given to the open demands in order; what is left is free. What a line bought and received comes to it
 * first (`own`; SAP: individual requirements, D365: marking): a job's own paper is not taken by another job in the queue.
 * A line the reviewer chose to buy part of (owner 2026-11-19) takes free stock only up to its `cap`
 */
/**
 * What a line still means to buy rather than take from stock (owner 2026-11-19): the reviewer's buy quantity less what
 * was received for it; the most it holds is then what it still needs less that. None chosen: no limit
 */
export const stockCapOf = (toIssue: number, buyQty: number | null | undefined, received: number): number | null =>
  (buyQty === null || buyQty === undefined ? null : Math.max(0, toIssue - Math.max(0, buyQty - received)));

export const allocate = (onHand: number, demands: { lineId: string; quantity: number; own?: number; cap?: number | null }[]) => {
  let left = Math.max(0, onHand);
  const reserved = new Map<string, number>();
  for (const d of demands) {
    const r = Math.min(left, Math.max(0, Math.min(d.own ?? 0, d.quantity)));
    reserved.set(d.lineId, r);
    left -= r;
  }
  // `cap`: the most the line holds in all (the reviewer's choice: what it needs less what is still to be bought for it)
  for (const d of demands) {
    const has = reserved.get(d.lineId) ?? 0;
    const limit = d.cap === undefined || d.cap === null ? d.quantity : Math.min(d.quantity, Math.max(has, d.cap));
    const r = Math.min(left, Math.max(0, limit - has));
    reserved.set(d.lineId, has + r);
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
  if (!Array.isArray(decisions)) throw new DomainError('The decisions are a list: one for each line decided', 422);
  const byId = new Map(lines.map((l) => [l.id, l]));
  const chosen = new Map<string, ReviewDecision>();
  for (const d of decisions) {
    if (!d || typeof d !== 'object' || typeof d.lineId !== 'string') throw new DomainError('Each decision names its line (lineId) and the decision', 422);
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

/**
 * The review's note, in the current app's words (materialRequisition.service reviewLines): the reviewer's own
 * comment, then what was approved for less, held and rejected, in the order decided:
 * "Approved for less: <item> <approved> of <asked> <unit> (<reason>). On hold: <item>. Rejected: <item> (<reason>)",
 * the two joined by " · "; null when there is neither
 */
export const reviewNote = (
  lines: { id: string; itemName: string; quantity: number; uom: string }[], chosen: Map<string, ReviewDecision>, comment: string | null = null,
): string | null => {
  const r6 = (v: number) => Math.round(v * 1e6) / 1e6;
  const cut: string[] = [];
  const hold: string[] = [];
  const rejected: string[] = [];
  for (const [lineId, d] of chosen) {
    const line = lines.find((l) => l.id === lineId);
    if (!line) continue;
    const reason = d.reason?.trim() || '';
    if (d.decision === 'approve') {
      if (d.quantity !== undefined && r6(d.quantity) < r6(line.quantity)) cut.push(`${line.itemName} ${r6(d.quantity)} of ${r6(line.quantity)} ${line.uom} (${reason})`);
    } else if (d.decision === 'hold') hold.push(line.itemName);
    else rejected.push(`${line.itemName} (${reason})`);
  }
  const summary = [
    cut.length ? `Approved for less: ${cut.join('; ')}` : '',
    hold.length ? `On hold: ${hold.join('; ')}` : '',
    rejected.length ? `Rejected: ${rejected.join('; ')}` : '',
  ].filter(Boolean).join('. ');
  return [comment?.trim() || '', summary].filter(Boolean).join(' · ') || null;
};

/**
 * A line's rejection trail (the current app's rejectionLog), from the line itself: rejected (by, when, why), then
 * accepted by the requester (by, when); empty for a line not rejected
 */
export const rejectionLogOf = (l: {
  decision: LineDecision; decidedAt: Date | null; decidedBy: string | null; decisionReason: string | null; rejectionAcceptedAt: Date | null; rejectionAcceptedBy: string | null;
}) => {
  if (l.decision !== 'rejected') return [];
  return [
    { event: 'rejected' as const, at: l.decidedAt, by: l.decidedBy, reason: l.decisionReason },
    ...(l.rejectionAcceptedAt ? [{ event: 'accepted' as const, at: l.rejectionAcceptedAt, by: l.rejectionAcceptedBy, reason: null }] : []),
  ];
};

/** The MR's status from its lines' decisions (null: no decision made yet) */
export const mrOutcome = (decisions: LineDecision[]): 'approved' | 'under_review' | 'rejected' | null => {
  if (decisions.some((d) => d === 'approved')) return 'approved';
  if (decisions.some((d) => d === 'pending')) return null;
  if (decisions.some((d) => d === 'held')) return 'under_review';
  return 'rejected';
};

/**
 * Why an advance purchase is bought ahead (the current app's purpose categories): reorder_level is the one an MR made
 * from the low-stock list carries; "other" says what it is in the purpose text
 */
export const PURPOSE_CATEGORIES = ['price_increase', 'bulk_discount', 'safety_stock', 'long_lead_time', 'reorder_level', 'other'] as const;
export type PurposeCategory = (typeof PURPOSE_CATEGORIES)[number];
export const PURPOSE_LABELS: Record<PurposeCategory, string> = {
  price_increase: 'Price increase expected', bulk_discount: 'Bulk discount', safety_stock: 'Safety stock', long_lead_time: 'Long lead time', reorder_level: 'Reorder level', other: 'Other',
};

/**
 * How urgent an MR is (the current app's urgencyLevel: normal, high, critical; normal unless said), and the order the
 * buying queue takes them in (critical first, as the current app's MRs needing a PO)
 */
export const URGENCIES = ['normal', 'high', 'critical'] as const;
export type Urgency = (typeof URGENCIES)[number];
export const URGENCY_LABELS: Record<Urgency, string> = { normal: 'Normal', high: 'High', critical: 'Critical' };
export const URGENCY_RANK: Record<Urgency, number> = { critical: 0, high: 1, normal: 2 };

/** An MR's urgency, checked (none given: normal; the current app's words in any case) */
export const urgencyOf = (value: unknown): Urgency => {
  if (value === undefined || value === null || value === '') return 'normal';
  const v = typeof value === 'string' ? value.trim().toLowerCase() : value;
  if (!URGENCIES.includes(v as Urgency)) throw new DomainError(`The urgency is one of: ${URGENCIES.join(', ')}`, 422);
  return v as Urgency;
};

/**
 * An MR's purpose category, checked: only an advance purchase has one; it needs one when the company's setting says
 * so (mr.advance_purchase_purpose_required, on by default, as the current app); "other" needs its text
 */
/** Why a supplementary MR asks more for its job (S5c, the current app's supplementaryReason.category) */
export const SUPPLEMENTARY_REASONS = ['wastage', 'other', 'order_increase'] as const;

export const checkPurpose = (type: MrType, category: string | null | undefined, text: string | null | undefined, required: boolean): PurposeCategory | null => {
  const c = typeof category === 'string' ? category.trim() : category ?? null;
  if (type === 'supplementary' && c) {
    if (!(SUPPLEMENTARY_REASONS as readonly string[]).includes(c)) throw new DomainError(`A supplementary MR's reason is one of: ${SUPPLEMENTARY_REASONS.join(', ')}`, 422);
    return c as unknown as PurposeCategory;
  }
  if (type !== 'advance') {
    if (c) throw new DomainError('Only an advance purchase has a purpose category', 422);
    return null;
  }
  if (!c) {
    if (required) throw new DomainError(`An advance purchase needs its purpose: why is it bought ahead? (${PURPOSE_CATEGORIES.join(', ')})`, 422);
    return null;
  }
  if (!PURPOSE_CATEGORIES.includes(c as PurposeCategory)) throw new DomainError(`The purpose category is one of: ${PURPOSE_CATEGORIES.join(', ')}`, 422);
  if (c === 'other' && !text?.trim()) throw new DomainError('Purpose "other": say what it is in the purpose', 422);
  return c as PurposeCategory;
};

/** A specification as two lines are compared by: spaces and case aside, "23" and "23.00" the same (the current app) */
export const specificationKey = (specification: string | null | undefined): string => {
  const t = String(specification ?? '').trim().replace(/\s+/g, ' ').toLowerCase();
  return t !== '' && Number.isFinite(Number(t)) ? String(Number(t)) : t;
};

/**
 * The same item + specification twice (owner decision 2026-10-26: refused on create, edit and submit, so an item's
 * need, reservation, RFQ and PO sit on one line): the first repeat, with the line it repeats; null when none
 */
export const repeatedLine = (lines: { lineNo: number; itemId: string; specification: string | null }[]): { lineNo: number; repeats: number } | null => {
  const first = new Map<string, number>();
  for (const l of lines) {
    const key = `${l.itemId}|${specificationKey(l.specification)}`;
    const seen = first.get(key);
    if (seen !== undefined) return { lineNo: l.lineNo, repeats: seen };
    first.set(key, l.lineNo);
  }
  return null;
};

export const assertNoRepeatedLine = (lines: { lineNo: number; itemId: string; specification: string | null }[]): void => {
  const r = repeatedLine(lines);
  if (r) throw new DomainError(`Line ${r.lineNo} repeats line ${r.repeats} (same item and specification): change the quantity there instead`, 422);
};

/**
 * A rejected line waiting for its requester (the current app's isRejectedOpen): rejected, not accepted, on an MR still
 * open (approved). It needs nothing either way; accepting it only says the requester has seen it
 */
export const rejectionOpen = (line: { decision: LineDecision; rejectionAcceptedAt: Date | string | null }, mrStatus: string): boolean =>
  mrStatus === 'approved' && line.decision === 'rejected' && !line.rejectionAcceptedAt;

/**
 * The lines whose rejection the requester accepts (the current app's "Accept rejection", 2026-10-23): on an approved,
 * open MR (a wholly rejected MR is edited and submitted again instead), each a rejected line not accepted yet, once
 */
export const checkAcceptRejection = (
  mr: { number: string; status: string; lines: { id: string; lineNo: number; itemName: string; decision: LineDecision; rejectionAcceptedAt: Date | string | null }[] },
  lineIds: unknown,
) => {
  if (mr.status !== 'approved') {
    throw new DomainError(`${mr.number} is ${mr.status.replace(/_/g, ' ')}: a rejection is accepted on an approved, open MR (a rejected MR is edited and submitted again)`, 409);
  }
  if (!Array.isArray(lineIds) || lineIds.length === 0) throw new DomainError('Choose the rejected lines to accept', 422);
  const byId = new Map(mr.lines.map((l) => [l.id, l]));
  const chosen: typeof mr.lines = [];
  for (const id of lineIds) {
    const line = byId.get(String(id));
    if (!line) throw new DomainError(`A line is not on ${mr.number}`, 422);
    if (chosen.includes(line)) throw new DomainError(`Line ${line.lineNo} is given twice`, 422);
    if (!rejectionOpen(line, mr.status)) throw new DomainError(`Line ${line.lineNo} (${line.itemName}) is not a rejected line waiting for you`, 409);
    chosen.push(line);
  }
  return chosen;
};

/**
 * Who reads MRs, and so their list: the MR type's readers (DocumentType.readRights, inventory.module.ts: its readers,
 * its approvers and the buyers, as the current app's MR page), any one of them, each for its companies and plants
 */
export const MR_READERS = ['materialRequisition_read', 'materialRequisition_approve', 'rfq_read'];
/** Who sends an MR's lines back to Review: the buyers (they make or send RFQs) */
export const BUYERS = ['rfq_create', 'rfq_send'];

/** Re-order MR statuses that cover nothing of their original line */
export const CLOSED_REORDER = ['cancelled', 'rejected'];
