import { APPROVED_LESS } from '../../../modules/stock/domain/mr-rules';
import { inWholePacks } from '../../../modules/masters/domain/item-types';
import { isStockComplete, LineFigures, MrType } from '../../../modules/stock/domain/mr-rules';
import type { StockProjection } from '../../../modules/stock/domain/reorder-rules';
import type { MrService } from '../../../modules/stock/mr.service';
import type { ItemProjection } from '../../../modules/stock/projected-stock.service';
import { displayWord } from '../../../common/display-words';
import { legacyId } from '../../compat-ids';
import { conditionsOn, OldListQuery } from '../../compat-shapes';

/**
 * The current app's material requisition shapes (main:backend/modules/inventory/models/materialRequisition.model.js, its
 * controller and services/mrPlanning.service.js getRfqPlan, services/activity.service.js buildMR) from the platform's MR
 * (MrService.get / figures, ProjectedStockService, the MR's change documents). Pure: no database. Only names, units and
 * the current app's words; every figure is the platform's:
 *   - type: job → origin job_card / mrType main; supplementary → job_card / supplementary; advance → advance_purchase /
 *     main; reorder → mrType supplementary, isReorder (supplementaryReason.category reorder)
 *   - a line's quantity and unit are the ones typed (the platform's entry quantity and unit); the platform's figures, in
 *     the item's stock unit, are given in the line's unit (× entry quantity ÷ stock quantity)
 *   - decisions: pending → no review yet ({}), held → 'hold'; approvedQty only when approved for less (as the current
 *     app stores it); the figures decided on (atReview) → stockAtReview
 *   - the RFQ plan from the line figures: need = short, toBuy = the platform's toRfq (0 for a held line, and for a
 *     line back in Review), sendPending = approved, not sent for RFQ and something to buy, toRfq = toBuy unless
 *     waiting for its Send for RFQ
 *   - the dates and people of the steps (approvedAt / By, rejectedAt, cancelledAt …), reviewHistory and the activity
 *     timeline from the change documents (status transitions, the review's line decisions and note, sends for RFQ,
 *     rejections accepted, field edits)
 */

export type PlatformMr = Awaited<ReturnType<MrService['get']>>;
export type PlatformMrLine = PlatformMr['lines'][number];
export interface ChangeEntry { action: string; changes: unknown; reason: string | null; userId: string | null; at: Date | string; kind?: string | null; meta?: unknown }
export interface PersonRef { _id: string; id: string; name: string | null }
export type PersonOf = (userId: string | null | undefined) => PersonRef | null;
type Row = Record<string, unknown>;

const L = (v: string | null | undefined): string | null => (v ? (legacyId(v) as string) : null);
const r6 = (v: number) => Math.round(v * 1e6) / 1e6;
const iso = (v: Date | string | null | undefined): string | null => (v ? new Date(v).toISOString() : null);
const EPS = 1e-9;

/** The current app's MR origin / mrType / isReorder of a platform MR type */
export const oldTypeOf = (mrType: string, hasJob: boolean) => {
  if (mrType === 'job') return { origin: 'job_card', mrType: 'main', isReorder: false };
  if (mrType === 'supplementary') return { origin: 'job_card', mrType: 'supplementary', isReorder: false };
  if (mrType === 'reorder') return { origin: hasJob ? 'job_card' : 'advance_purchase', mrType: 'supplementary', isReorder: true };
  return { origin: 'advance_purchase', mrType: 'main', isReorder: false };
};

/** The current app's "Material is requested from the Job Card" refusal of a Sales Order MR (no such MR type on the platform) */
export const SALES_ORDER_MR_REFUSED = "An MR for a Sales Order is made from its job, not here.";

/** The platform MR type of a current-app create body (origin, mrType, isReorder, supplementaryReason), or 'sales_order' */
export const platformTypeOf = (body: Row): string => {
  const reason = (body.supplementaryReason ?? {}) as Row;
  if (body.isReorder === true || reason.category === 'reorder') return 'reorder';
  if (body.mrType === 'supplementary') return 'supplementary';
  if (body.origin === 'sales_order') return 'sales_order';
  if (body.origin === 'job_card' || (body.origin === undefined && body.jobCard)) return 'job';
  return 'advance';
};

/** Line units per stock unit (the line's own unit as typed against the item's stock unit) */
const factorOf = (l: { quantity: number; entryQuantity: number }) => (l.quantity > 0 && l.entryQuantity > 0 ? l.entryQuantity / l.quantity : 1);
/** A figure in the item's stock unit, in the line's unit */
export const inLineUnit = (l: { quantity: number; entryQuantity: number }, v: number | null | undefined) => r6((Number(v) || 0) * factorOf(l));
/** A quantity in the line's unit, in the item's stock unit (an approved quantity typed on the review) */
export const inStockUnit = (l: { quantity: number; entryQuantity: number }, v: number) => r6(v / factorOf(l));

/** A projection's figures as the current app keeps them (projection.unit: the item's stock unit) */
export const oldProjection = (p: StockProjection & { docs?: ItemProjection['docs'] }, unit: string) => ({
  unit, onHand: p.onHand, heldForMrs: p.heldForMrs, freeNow: p.freeNow, onOrder: p.onOrder, late: p.late ?? 0, inRfq: p.inRfq, requested: p.requested,
  wantedByApproved: p.wanted, waitingApproval: p.waiting, projected: p.projected,
  // The documents behind each figure (the breakdown's "PO-… (40)"); a document not numbered yet by what it is
  ...(p.docs ? { docs: projectionDocs(p.docs) } : {}),
});

const UNNUMBERED: Record<string, string> = { onOrder: 'Draft PO', late: 'Draft PO', inRfq: 'Draft RFQ' };
const projectionDocs = (docs: ItemProjection['docs']) => Object.fromEntries(Object.entries(docs).map(([figure, list]) => [
  figure,
  (list as { docId: string; number: string | null; qty: number; kind?: string }[]).map((d) => ({ _id: legacyId(d.docId), number: d.number ?? UNNUMBERED[figure] ?? 'Draft', qty: d.qty, ...(d.kind ? { kind: d.kind } : {}) })),
]));

/** A line's decision as the current app's review subdocument ({} before any decision) */
export const oldReview = (l: PlatformMrLine, personOf: PersonOf): Row => {
  if (l.decision === 'pending') {
    // Waiting for the approver again (the current app's review.previousReason): sent back by the buyer, or a rejected
    // item the requester resubmitted (its rejection's reason)
    const back = /^Sent back by the buyer: ([\s\S]*)$/.exec(l.decisionReason ?? '');
    if (back) return { decision: 'pending', sentBack: true, previousReason: back[1] };
    const again = /^Resubmitted \(rejected: ([\s\S]*)\)$/.exec(l.decisionReason ?? '');
    if (again) return { decision: 'pending', previousReason: again[1] === 'no reason' ? null : again[1] };
    return {};
  }
  const cut = l.decision === 'approved' && l.approvedQty !== null && l.approvedQty < l.quantity - EPS;
  return {
    decision: l.decision === 'held' ? 'hold' : l.decision,
    ...(cut ? { approvedQty: inLineUnit(l, l.approvedQty) } : {}),
    askedQty: l.entryQuantity,
    // Approved for less (owner 2026-11-23): the reviewer's words, without the platform's marker
    ...(l.decisionReason ? { reason: l.decisionReason.startsWith(APPROVED_LESS) ? l.decisionReason.slice(APPROVED_LESS.length).trim() : l.decisionReason } : {}),
    by: personOf(l.decidedBy),
    at: iso(l.decidedAt),
    ...(l.decision === 'rejected'
      ? { rejectionAccepted: !!l.rejectionAcceptedAt, acceptedBy: personOf(l.rejectionAcceptedBy), acceptedAt: iso(l.rejectionAcceptedAt) }
      : {}),
  };
};

/** The figures the decision was made on (the current app's stockAtReview), in the line's unit */
export const oldStockAtReview = (l: PlatformMrLine) => {
  const a = l.atReview;
  if (!a) return null;
  return {
    available: inLineUnit(l, a.available), toRfq: inLineUnit(l, a.toRfq), at: a.at,
    ...(typeof a.projected === 'number' ? { projected: inLineUnit(l, a.projected) } : {}),
    ...(a.projection ? { projection: oldProjection(a.projection, l.uom) } : {}),
  };
};

/** Approved, not sent for RFQ yet, something to buy (what Send for RFQ sends) */
export const sendPendingOf = (l: PlatformMrLine, mrStatus: string, f: LineFigures | undefined) =>
  mrStatus === 'approved' && l.decision === 'approved' && !l.sentForRfqAt && (f?.toRfq ?? 0) > EPS;

export interface LineContext { itemType: string | null; personOf: PersonOf; figures?: LineFigures; mrStatus: string; systemDemand?: boolean }

/** An MR line as the current app's items[i] */
export const oldMrLine = (l: PlatformMrLine, index: number, c: LineContext) => {
  const f = c.figures;
  const itemType = c.itemType ?? 'other';
  return {
    _id: L(l.id), id: L(l.id), lineNo: l.lineNo, index,
    itemType, item: L(l.itemId), itemModel: itemType === 'paper' ? 'Paper' : itemType === 'ink' ? 'InkAndChemical' : undefined,
    itemCode: l.itemCode, itemName: l.itemName, hsnCode: l.hsnCode, specification: l.specification || '',
    quantity: l.entryQuantity, unit: l.entryUom, stockUom: l.uom, conversionFactor: l.entryQuantity > 0 ? r6(l.quantity / l.entryQuantity) : 1,
    issueMax: inLineUnit(l, l.issueRoom ?? l.stillToIssue), issuedQty: inLineUnit(l, l.issuedQty), reorderedQty: inLineUnit(l, l.reorderedQty), replacedQty: inLineUnit(l, l.reorderedQty),
    reorderedOn: (l.reorderedOn ?? []).map((r) => ({ ...r, quantity: inLineUnit(l, r.quantity) })),
    poQty: f ? inLineUnit(l, f.onOrder + f.received) : 0,
    ...(f ? { availableStock: inLineUnit(l, f.available), comingQty: inLineUnit(l, f.coming), comingOn: f.comingOn, onBuyingList: inLineUnit(l, f.onBuyingList) } : {}),
    // A Job Card's MR waiting for its review: an approved item its Job Card now asks more of waits for a decision on the
    // extra, its approved part still held (owner 2026-11-11)
    review: c.systemDemand && ['pending_approval', 'approved'].includes(c.mrStatus) && l.decision === 'approved' && l.approvedQty !== null && l.approvedQty < l.quantity - EPS && !(l.decisionReason ?? '').startsWith('Extra rejected:') && !(l.decisionReason ?? '').startsWith(APPROVED_LESS)
      ? { decision: 'pending', jobCard: true, previousReason: `Approved ${inLineUnit(l, l.approvedQty)} ${l.entryUom}; the job now asks ${l.entryQuantity}` }
      // An item its Job Card added after the MR was approved (owner 2026-11-23: the MR stays approved, the item waits)
      : c.systemDemand && c.mrStatus === 'approved' && l.decision === 'pending' && !l.alternativeOf && !/^(Sent back by the buyer|Resubmitted)/.test(l.decisionReason ?? '')
        ? { decision: 'pending', jobCard: true, previousReason: 'Added on the job after the MR was approved' }
        : oldReview(l, c.personOf),
    rejectionLog: l.rejectionLog.map((e) => ({ event: e.event, at: iso(e.at), by: c.personOf(e.by), ...(e.reason ? { reason: e.reason } : {}) })),
    // Its own part as chosen in Stock ▸ before the decision (another paper covers the rest)
    ...(l.decision !== 'approved' && l.reviewQty !== null && l.reviewQty !== undefined ? { chosenQty: inLineUnit(l, l.reviewQty) } : {}),
    rfqSendPending: sendPendingOf(l, c.mrStatus, f),
    rfqSentAt: iso(l.sentForRfqAt),
    stockAtReview: oldStockAtReview(l),
    remarks: '',
    parentLineId: L(l.parentLineId),
    // Another paper taken for that line (owner 2026-11-23): it follows that line's decision, never decided on its own
    alternativeOf: L((l as { alternativeOf?: string | null }).alternativeOf ?? null),
    // Its own sign-off (0374): who chose it, who signed it and how it was agreed
    ...(l.alternativeOf ? { substitute: { by: c.personOf(l.substituteBy), ok: !!l.substituteOkAt, okAt: iso(l.substituteOkAt), okBy: c.personOf(l.substituteOkBy), note: l.substituteNote } } : {}),
  };
};

export interface JobRef { id: string; number: string | null; status?: string; rows: { sobNumber?: string; clientName?: string }[] }

/** The Job Card as the current app populates it on an MR: jobCard → jobCardNo (its Job Sheet) → jobCardNo, artWorkDetails */
export const oldJobCard = (job: JobRef | null) => {
  if (!job) return null;
  const artWorkDetails = job.rows.map((r) => ({ sobNo: r.sobNumber ?? null, clientName: r.clientName ?? null }));
  return { _id: L(job.id), id: L(job.id), jobCardNo: { _id: L(job.id), jobCardNo: job.number, artWorkDetails }, artWorkDetails, jobCardStatus: job.status };
};

// ---------------------------------------------------------------------------------------------- the change documents

interface Change { field: string; from: unknown; to: unknown }
const changesOf = (h: ChangeEntry): Change[] => (Array.isArray(h.changes) ? (h.changes as Change[]) : []);
const statusTo = (h: ChangeEntry) => changesOf(h).find((c) => c.field === 'status');
const LINE = /^line (\d+)$/;

/** A step of the MR (the current app's reviewHistory entry and activity step) */
export interface MrStep {
  type: string;
  at: string;
  userId: string | null;
  text: string;
  comment?: string;
  /** The reviewHistory entry's comment when it is not the activity's (a decision changed: "<item> from Approved to On hold: <reason>") */
  historyComment?: string;
  extra?: boolean;
  workflow: boolean;
  kind: 'major' | 'minor';
  change?: { field: string; label: string; from: string | null; to: string | null };
  /** Written by the system (no one signed in: a batch found expired) */
  system?: boolean;
}

/** The current app's activity field labels (activity.service FIELD_LABELS.mr) for the platform's MR fields */
const FIELD_LABELS: Record<string, [string, string]> = {
  remarks: ['remarks', 'Remarks'], requiredBy: ['requiredDate', 'Required by'], urgency: ['urgencyLevel', 'Urgency'], department: ['department', 'Department'],
  lines: ['items', 'Items'], purpose: ['purpose', 'Purpose'], purposeCategory: ['purpose', 'Purpose'],
};

const textOf = (field: string, v: unknown): string | null => {
  if (v === null || v === undefined || v === '') return null;
  if (Array.isArray(v)) return `${v.length} item${v.length === 1 ? '' : 's'}`;
  if (typeof v === 'object') return null;
  if (field === 'requiredBy' && /^\d{4}-\d{2}-\d{2}$/.test(String(v))) { const [y, m, d] = String(v).split('-'); return `${d}/${m}/${y}`; }
  const s = String(v);
  return s.length > 80 ? `${s.slice(0, 77)}...` : s;
};

/** "approved 30 of 50" (the platform's change) → "approved for 30 of 50 Kg" (the current app's words) */
const DECISION_REOPENED = /^line (\d+) decision$/;
const DECISION_CHANGED = /^line (\d+) decision changed$/;
const SENT_FOR_RFQ = /^line (\d+) sent for RFQ$/;
/** A line's decision in the current app's words (wordOf): Approved, Approved 30 of 50 Kg, On hold, Rejected */
const decisionWord = (code: unknown, unit: string) => {
  const t = String(code ?? '');
  const less = /^approved (\S+) of (\S+)$/.exec(t);
  if (less) return `Approved ${Number(less[1]).toLocaleString('en-IN')} of ${Number(less[2]).toLocaleString('en-IN')}${unit ? ` ${unit}` : ''}`;
  return ({ approved: 'Approved', held: 'On hold', rejected: 'Rejected', pending: 'Resubmitted' } as Record<string, string>)[t] ?? t;
};

const decisionWords = (to: unknown, unit: string) => {
  const t = String(to ?? '');
  const less = /^approved (\S+) of (\S+)$/.exec(t);
  if (less) return `approved for ${less[1]} of ${less[2]} ${unit}`.trim();
  return t === 'held' ? 'on hold' : t;
};

/**
 * The MR's steps from its change documents, oldest first: created, submitted / resubmitted, held, approved, rejected,
 * cancelled, closed, fulfilled (status transitions; a review's line decisions and note are the comment of the
 * transition they caused), held items decided later, lines sent for RFQ, rejections accepted, and field edits (minor)
 */
export const mrSteps = (history: ChangeEntry[], lineOf: (lineNo: number) => { itemName: string; uom: string } | undefined): MrStep[] => {
  const out: MrStep[] = [];
  let pendingNote: string | null = null;
  history.forEach((h, i) => {
    const at = iso(h.at) as string;
    const base = { at, userId: h.userId, workflow: true, kind: 'major' as const };
    if (h.action === 'create') { out.push({ ...base, type: 'created', text: 'created this', workflow: false }); return; }
    const status = statusTo(h);
    if (status) {
      const note = pendingNote ?? h.reason ?? undefined;
      pendingNote = null;
      const comment = note || undefined;
      switch (status.to) {
        case 'pending_approval':
          out.push({ ...base, type: status.from === 'rejected' ? 'resubmitted' : 'submitted', text: status.from === 'rejected' ? 'resubmitted this for review' : 'submitted this for review' });
          return;
        case 'under_review': out.push({ ...base, type: 'held', text: 'put the items on hold', comment, extra: true }); return;
        case 'approved': out.push({ ...base, type: 'approved', text: 'Approved', comment }); return;
        case 'rejected': out.push({ ...base, type: 'rejected', text: 'Rejected', comment }); return;
        case 'cancelled': out.push({ ...base, type: 'cancelled', text: 'Cancelled', comment }); return;
        case 'closed': out.push({ ...base, type: 'closed', text: 'Closed: nothing more is bought for it', comment }); return;
        case 'fulfilled': out.push({ ...base, type: 'fulfilled', text: 'marked this fulfilled', workflow: false }); return;
        default: return;
      }
    }
    if (h.action !== 'update') return;
    const changes = changesOf(h);
    // The buyer's Send back (decisions back to pending, not sent for RFQ) and the approver's undo of a send (only not
    // sent any more), as the current app's sent_back / send_undone entries with the step's reason
    const unsent = changes.filter((c) => SENT_FOR_RFQ.test(c.field) && c.to === null);
    if (unsent.length && changes.every((c) => SENT_FOR_RFQ.test(c.field) || (DECISION_REOPENED.test(c.field) && c.to === 'pending'))) {
      const back = unsent.length < changes.length;
      out.push({ ...base, type: back ? 'sent_back' : 'send_undone', text: back ? 'sent items back to Review' : 'took items back from the RFQ list', comment: h.reason || undefined, extra: true });
      return;
    }
    // Decisions edited on an approved MR (S5c): the lines opened again are a step of the edit, not shown; each line
    // changed is its own entry, as the current app's: "changed <item> from Approved to On hold: <reason>"
    if (changes.length && changes.every((c) => DECISION_REOPENED.test(c.field))) return;
    if (changes.length && changes.every((c) => DECISION_CHANGED.test(c.field))) {
      for (const c of changes) {
        const line = lineOf(Number(DECISION_CHANGED.exec(c.field)?.[1]));
        const what = `${line?.itemName ?? c.field} from ${decisionWord(c.from, line?.uom ?? '')} to ${decisionWord(c.to, line?.uom ?? '')}${h.reason ? `: ${h.reason}` : ''}`;
        out.push({ ...base, type: 'decision_changed', text: `changed ${what}`, historyComment: what, extra: true });
      }
      return;
    }
    const lines = changes.filter((c) => LINE.test(c.field));
    // The review an edit of decisions ran (followed by its per-line entries, the same user at the same moment): shown by them
    const later = history.slice(i + 1, i + 4).find((n) => !statusTo(n));
    if (lines.length && later && later.userId === h.userId && Math.abs(new Date(later.at).getTime() - new Date(h.at).getTime()) < 5000
      && changesOf(later).length && changesOf(later).every((c) => DECISION_CHANGED.test(c.field))) return;
    if (lines.length) {
      if (lines.every((c) => c.to === 'sent for RFQ')) { out.push({ ...base, type: 'sent_for_rfq', text: 'sent it for RFQ', extra: true }); return; }
      if (lines.every((c) => c.to === 'rejection accepted')) { out.push({ ...base, type: 'rejection_accepted', text: 'accepted the rejection', comment: h.reason || undefined, extra: true }); return; }
      // A review: its note goes with the status change it caused (the next change document, same user, same moment)
      const next = history[i + 1];
      if (next && statusTo(next) && next.userId === h.userId && Math.abs(new Date(next.at).getTime() - new Date(h.at).getTime()) < 5000) { pendingNote = h.reason; return; }
      const decided = lines.map((c) => {
        const line = lineOf(Number(LINE.exec(c.field)?.[1]));
        return `${line?.itemName ?? c.field} ${decisionWords(c.to, line?.uom ?? '')}`;
      }).join(', ');
      out.push({ ...base, type: 'hold_released', text: `decided the items on hold: ${decided}`, comment: h.reason || undefined, extra: true });
      return;
    }
    for (const c of changes) {
      const label = FIELD_LABELS[c.field];
      if (!label) continue;
      const from = textOf(c.field, c.from);
      const to = textOf(c.field, c.to);
      out.push({
        ...base, kind: 'minor', workflow: false, type: 'field_change', text: `changed the value of ${label[1]}`,
        change: { field: label[0], label: label[1], ...(from === to ? { from: null, to: null } : { from, to }) },
      });
    }
  });
  return out;
};

/**
 * The MR's hold history (owner 2026-11-17; HoldHistoryService): each change to what a line holds, in its own words ("held
 * 1,350 Sheets of FBB; 0 short"), its reason as the comment. Only in the activity: never a step of the review (the
 * review page's version is its steps)
 */
export const holdSteps = (history: ChangeEntry[]): MrStep[] => history
  .filter((h) => h.action === 'event' && h.kind === 'hold')
  .map((h) => ({
    type: 'hold', at: iso(h.at) as string, userId: h.userId, text: String((h.meta as { text?: string } | null)?.text ?? 'changed what a line holds'),
    ...(h.reason ? { comment: h.reason } : {}), workflow: false, kind: 'major' as const, ...(h.userId ? {} : { system: true }),
  }));

/** The current app's reviewHistory (its length is the review page's version): the steps after the MR was made */
export const oldReviewHistory = (steps: MrStep[], personOf: PersonOf) => steps
  .filter((s) => s.kind === 'major' && s.type !== 'created')
  .map((s) => ({ action: s.type, comment: s.historyComment ?? s.comment, by: personOf(s.userId), at: s.at }));

/** A review step as the current app words "MR-… was just <words> by <name>" (materialRequisition.service REVIEW_STEP_WORDS) */
const STEP_WORDS: Record<string, string> = {
  approved: 'approved', rejected: 'rejected', held: 'put on hold', hold_released: 'decided (items on hold)', sent_for_rfq: 'sent for RFQ',
  sent_back: 'sent back to Review', send_undone: 'taken back from the RFQ list',
  rejection_accepted: 'changed (a rejection accepted)', resubmitted: 'resubmitted', submitted: 'submitted', cancelled: 'cancelled', closed: 'closed', fulfilled: 'fulfilled',
};

/** The current app's refusal when the review page's version is not the MR's any more (changedInMeantime) */
export const changedInMeantime = (number: string, last: { action: string; by: PersonRef | null } | undefined) =>
  `${number} was just ${(last && STEP_WORDS[last.action]) || 'changed'} by ${last?.by?.name || 'someone else'}. Reload it to see where it stands now, then decide again.`;

/** The dates and people of the steps, as the current app keeps them on the MR */
export const stepFacts = (steps: MrStep[], personOf: PersonOf) => {
  const last = (type: string) => [...steps].reverse().find((s) => s.type === type);
  const lastSubmit = [...steps].reverse().find((s) => s.type === 'submitted' || s.type === 'resubmitted');
  const after = (s: MrStep | undefined) => (s && (!lastSubmit || s.at >= lastSubmit.at) ? s : undefined);
  const approved = after(last('approved'));
  const rejected = after(last('rejected'));
  const cancelled = last('cancelled');
  const closed = last('closed');
  const sent = last('sent_for_rfq');
  return {
    approvedAt: approved?.at ?? null, approvedBy: personOf(approved?.userId), approvalComment: approved?.comment ?? null,
    rejectedAt: rejected?.at ?? null, rejectedBy: personOf(rejected?.userId), rejectionReason: rejected?.comment ?? null,
    cancelledAt: cancelled?.at ?? null, cancelledBy: personOf(cancelled?.userId), cancelReason: cancelled?.comment ?? null,
    closedAt: closed?.at ?? null, closedBy: personOf(closed?.userId), closeReason: closed?.comment ?? null,
    sentForRfqAt: sent?.at ?? null, sentForRfqBy: personOf(sent?.userId),
  };
};

export interface MrExtras {
  personOf: PersonOf;
  history: ChangeEntry[];
  createdAt: Date | string | null;
  updatedAt: Date | string | null;
  createdBy: string | null;
  job: JobRef | null;
  /** The MR a supplementary / re-order MR adds to (the job's main MR) */
  parent: { id: string; number: string; status: string } | null;
  itemTypes: Map<string, string>;
  figures?: Map<string, LineFigures>;
  /** Each item's attributes (a paper's quality, GSM, size in inches) */
  attributes?: Map<string, Record<string, unknown>>;
  /** The order increase a supplementary MR was made for (JobCardService.increaseOfMr) */
  increase?: { from: number; to: number; extraSheets: number; sobNumber: string | null } | null;
}

/** An MR made for an order increase: marked so when made (purposeCategory), or worded so (MRs made before the mark) */
export const isOrderIncrease = (mr: { mrType: string; purposeCategory?: string | null; purpose?: string | null }) =>
  mr.mrType === 'supplementary' && (mr.purposeCategory === 'order_increase' || /^Order increase:/.test(mr.purpose ?? ''));

/** The current app's mrStatus: an approved MR with stock issued to it is partially_fulfilled */
export const oldMrStatus = (mr: PlatformMr) => (mr.status === 'approved' && mr.lines.some((l) => l.issuedQty > 0) ? 'partially_fulfilled' : mr.status);

/** The current app's MR document */
export const oldMr = (mr: PlatformMr, x: MrExtras) => {
  const status = oldMrStatus(mr);
  const type = oldTypeOf(mr.mrType, !!mr.jobDocId);
  const steps = mrSteps(x.history, (lineNo) => mr.lines.find((l) => l.lineNo === lineNo));
  const decided = stepFacts(steps, x.personOf);
  // A Job Material Demand approved by the system as it was made (review off, or made before the review, owner 2026-11-11),
  // with no approval step: the screens read it as approved then. One waiting for its review or sent back is not approved
  const facts = mr.systemDemand && !decided.approvedAt && ['approved', 'fulfilled', 'closed'].includes(mr.status)
    ? { ...decided, approvedAt: mr.submittedAt, approvalComment: 'Made by the system with its job' } : decided;
  const items = mr.lines.map((l, i) => {
    const line = oldMrLine(l, i, { itemType: x.itemTypes.get(l.itemId) ?? null, personOf: x.personOf, figures: x.figures?.get(l.id), mrStatus: mr.status, systemDemand: !!mr.systemDemand });
    const a = x.attributes?.get(l.itemId);
    // A paper's quality, GSM and size (inches) as the current app keeps them on the line
    return a && line.itemType === 'paper' ? { ...line, paperType: a.quality ?? undefined, gsm: a.gsm ?? undefined, length: a.lengthIn ?? undefined, width: a.widthIn ?? undefined } : line;
  });
  // A resubmitted item: who resubmitted it and when (its change document), as the current app's review keeps them
  for (const [i, l] of mr.lines.entries()) {
    const review = items[i].review as Row;
    if (review.sentBack) continue;
    const back = [...x.history].reverse();
    const at = back.find((h) => changesOf(h).some((c) => c.field === `line ${l.lineNo} decision` && c.from === 'rejected' && c.to === 'pending'));
    if (!at) continue;
    if (review.decision === 'pending') Object.assign(review, { resubmittedBy: x.personOf(at.userId), resubmittedAt: iso(at.at) });
    // Its trail as the current app's rejectionLog: rejected (when, who, why) → resubmitted (the quantity from → to)
    const rejected = back.find((h) => new Date(h.at).getTime() <= new Date(at.at).getTime() && changesOf(h).some((c) => c.field === `line ${l.lineNo}` && c.to === 'rejected'));
    const qty = changesOf(at).find((c) => c.field === `line ${l.lineNo} quantity`);
    const why = changesOf(at).find((c) => c.field === `line ${l.lineNo} rejection reason`)?.from as string | null | undefined;
    items[i].rejectionLog = [
      { event: 'rejected', at: iso(rejected?.at), by: x.personOf(rejected?.userId ?? null), ...((why ?? review.previousReason) ? { reason: (why ?? review.previousReason) as string } : {}) },
      { event: 'resubmitted', at: iso(at.at), by: x.personOf(at.userId), quantityFrom: qty ? inLineUnit(l, Number(qty.from)) : l.entryQuantity, quantityTo: l.entryQuantity },
      // Decided again since: approved / on hold / rejected again (with its reason)
      ...(l.decision !== 'pending' ? [{ event: l.decision === 'held' ? 'hold' : l.decision, at: iso(l.decidedAt), by: x.personOf(l.decidedBy), ...(l.decisionReason && l.decision !== 'approved' ? { reason: l.decisionReason } : {}) }] : []),
    ] as never;
  }
  const sentAt = mr.lines.map((l) => l.sentForRfqAt).filter(Boolean).map((d) => iso(d) as string).sort().pop() ?? facts.sentForRfqAt;
  const supplementary = type.mrType === 'supplementary';
  return {
    _id: L(mr.id), id: L(mr.id), requisitionNo: mr.number, mrStatus: status, status: 1,
    // Its progress as the server keeps it and ERPNext's word for it (report 2026-12-01 item 19; owner 2026-12-01): the
    // screens show these, no longer work them out
    statusWord: mr.statusWord, perOrdered: mr.perOrdered, perReceived: mr.perReceived, perIssued: mr.perIssued,
    // A Job Card's MR (its demand): reviewed whole, Approve or Send back, never line by line (owner 2026-11-11)
    systemDemand: !!mr.systemDemand,
    stockComplete: isStockComplete({ ...mr, mrType: mr.mrType as MrType }, x.figures),
    ...type,
    jobCard: oldJobCard(x.job),
    sobNo: x.job?.rows.map((r) => r.sobNumber).filter(Boolean)[0] ?? null,
    customerName: x.job?.rows.map((r) => r.clientName).filter(Boolean)[0] ?? null,
    parentRequisition: x.parent ? { _id: L(x.parent.id), id: L(x.parent.id), requisitionNo: x.parent.number, mrStatus: x.parent.status } : null,
    supplementaryReason: supplementary ? {
      category: type.isReorder ? 'reorder' : isOrderIncrease(mr) ? 'order_increase' : mr.purposeCategory ?? null,
      // The current app's words for an increase: "Order increased 10,000 → 16,000 (SOB-…)"
      text: x.increase ? `Order increased ${indian(x.increase.from)} → ${indian(x.increase.to)}${x.increase.sobNumber ? ` (${x.increase.sobNumber})` : ''}` : mr.purpose,
    } : null,
    // The current app's orderIncrease on its increase MR: the order before and after, the paper sheets asked, the job sheets added
    orderIncrease: x.increase ? {
      sobNo: x.increase.sobNumber, from: x.increase.from, to: x.increase.to, sheets: mr.lines.reduce((t, l) => t + l.quantity, 0), jobSheets: x.increase.extraSheets, grewJobCard: true,
    } : null,
    purpose: { category: supplementary ? null : mr.purposeCategory, text: supplementary ? null : mr.purpose },
    requestedBy: x.personOf(mr.requestedBy), createdBy: x.personOf(x.createdBy ?? mr.requestedBy),
    department: mr.departmentId ? { _id: L(mr.departmentId), id: L(mr.departmentId), name: mr.departmentName } : null,
    requestingDepartment: mr.departmentName ? mr.departmentName.trim().toLowerCase().replace(/\s+/g, '-') : null,
    requiredDate: mr.requiredBy ? `${mr.requiredBy}T00:00:00.000Z` : null,
    urgencyLevel: mr.urgency,
    remarks: mr.remarks ?? '',
    items,
    submittedAt: iso(mr.submittedAt),
    ...facts,
    sentForRfqAt: sentAt,
    awaitingRfqSend: items.some((l) => l.rfqSendPending),
    rejectedOpen: mr.rejectedOpen,
    // Items waiting for the approver again on an approved MR (resubmitted, sent back by the buyer)
    linesInReview: mr.status === 'approved' ? mr.lines.filter((l) => l.decision === 'pending').length : 0,
    reviewHistory: oldReviewHistory(steps, x.personOf),
    createdAt: iso(x.createdAt), updatedAt: iso(x.updatedAt),
  };
};

// -------------------------------------------------------------------------------------------------------- the plan

const TYPE_ORDER = ['paper', 'ink', 'films', 'packing', 'other'];

/** The current app's RFQ plan (GET /:id/rfq-plan) from the line figures and the items' projected stock */
export const oldRfqPlan = (
  mr: PlatformMr, x: { packs?: Map<string, number>; buyUnits?: Map<string, { unit: string; perUnit: number }[]>; purchaseUoms?: Map<string, string | null>; itemTypes: Map<string, string>; figures: Map<string, LineFigures>; projected: Map<string, ItemProjection>; personOf: PersonOf; rfqs: { id: string; number: string | null; status: string; createdAt: Date | string }[] },
) => {
  const isAdvancePurchase = mr.mrType === 'advance' || mr.mrType === 'reorder';
  const items = mr.lines.map((l, index) => {
    const f = x.figures.get(l.id);
    const line = oldMrLine(l, index, { itemType: x.itemTypes.get(l.itemId) ?? null, personOf: x.personOf, figures: f, mrStatus: mr.status, systemDemand: !!mr.systemDemand });
    // A line of an approved MR waiting for its decision again (sent back to Review, or resubmitted) buys nothing until
    // it is decided (the current app's isPendingReview); required: what it needs whatever its decision
    const required = f ? inLineUnit(l, f.toRfq) : 0;
    const toBuy = l.decision === 'pending' && mr.status === 'approved' ? 0 : required;
    const p = x.projected.get(l.itemId);
    return {
      ...line,
      availableStock: f ? inLineUnit(l, f.available) : 0,
      reservedQty: f ? inLineUnit(l, f.reserved) : 0,
      need: f ? inLineUnit(l, f.short) : 0,
      rfqQty: f ? inLineUnit(l, f.inRfq) : 0,
      onOrder: f ? inLineUnit(l, f.onOrder) : 0,
      required,
      toBuy,
      toRfq: line.rfqSendPending ? 0 : toBuy,
      // What is already coming for it, so nothing is bought twice (an advance purchase's PO), and which documents
      comingQty: f ? inLineUnit(l, f.coming) : 0,
      comingOn: f?.comingOn ?? [],
      // A floor item's shortage: bought from the Buying List, not from this MR
      onBuyingList: f ? inLineUnit(l, f.onBuyingList) : 0,
      // What an RFQ asks for it: an ink in whole packs
      rfqQuantity: x.packs?.has(l.itemId) ? inWholePacks(toBuy, x.packs.get(l.itemId) as number) : toBuy,
      // A paper is counted in sheets and bought by the Kg: the units an RFQ may ask it in
      buyUnits: x.buyUnits?.get(l.itemId) ?? [],
      // The unit the item is bought in (its purchase unit, report 2026-12-01): the RFQ line starts in it
      purchaseUom: x.purchaseUoms?.get(l.itemId) ?? null,
      sendPending: line.rfqSendPending,
      sendAgain: false,
      receivedQty: f ? inLineUnit(l, f.received) : 0,
      received: f ? inLineUnit(l, f.received) : 0,
      ...(p ? { projected: { ...oldProjection(p, l.uom), inLineUnit: inLineUnit(l, p.projected) } } : {}),
    };
  });
  const groups = new Map<string, { itemType: string; label: string; items: number; toRfq: number; inRfq: number; rfqs: { _id: string | null; rfqNumber: string | null }[] }>();
  for (const i of items) {
    const g = groups.get(i.itemType) ?? { itemType: i.itemType, label: displayWord('itemType', i.itemType), items: 0, toRfq: 0, inRfq: 0, rfqs: [] };
    g.items += 1;
    if (i.toRfq > 0) g.toRfq += 1;
    if (i.rfqQty > 0) g.inRfq += 1;
    groups.set(i.itemType, g);
  }
  return {
    items,
    rfqs: x.rfqs.map((r) => ({ _id: L(r.id), id: L(r.id), rfqNumber: r.number, rfqStatus: r.status, createdAt: iso(r.createdAt) })),
    summary: {
      requisitionNo: mr.number,
      isAdvancePurchase,
      hasJobCard: !isAdvancePurchase,
      origin: oldTypeOf(mr.mrType, !!mr.jobDocId).origin,
      sobNo: null,
      totalItems: items.length,
      itemsToRfq: items.filter((i) => i.toRfq > 0).length,
      itemsToSend: items.filter((i) => i.sendPending && i.toBuy > 0).length,
      byType: [...groups.values()].sort((a, b) => TYPE_ORDER.indexOf(a.itemType) - TYPE_ORDER.indexOf(b.itemType)),
      isApproved: mr.status === 'approved',
      latePos: [],
      jobCardPaper: null,
    },
    reorderOf: null,
    orderIncreaseOf: null,
  };
};

// ---------------------------------------------------------------------------------------------------- the messages

const indian = (v: string | number) => Number(v).toLocaleString('en-IN', { maximumFractionDigits: 3 });

/** The current app's words for a decision on one's own MR (assertNotSelfApproval) */
const ownWords = (number: string, action: 'approve' | 'decide' | 'reject') => (action === 'reject'
  ? `You requested ${number}: only a role with 'Approve own MR' may reject it. To withdraw your own MR, delete it (or cancel it).`
  : `You requested ${number}: only a role with 'Approve own MR' may ${action === 'approve' ? 'approve it' : 'decide its items'}. Ask another approver, or log in as one.`);

/**
 * A platform refusal in the current app's words, where they differ (the specs check these): the quantity, an MR waiting
 * for review, one's own MR, the Job Card's paper limit and its one main MR
 */
export const oldMrMessage = (message: string, action: 'approve' | 'decide' | 'reject' = 'decide'): string => {
  if (/^Line \d+: the quantity must be more than 0$/.test(message)) return 'Quantity must be a positive number';
  let m = /^(\S+) is waiting for review: to change it, the approver rejects it$/.exec(message);
  if (m) return `${m[1]} is waiting for review, so it cannot be changed. To change it, the approver rejects it; then edit it and submit it again.`;
  m = /^(\S+) is your own: deciding it needs the right materialRequisition_approve_own$/.exec(message);
  if (m) return ownWords(m[1], action);
  m = /^(\S+) needs ([\d.]+) paper sheets\. (?:(.+?) already (asks?) ([\d.]+); )?this MR asks ([\d.]+)\. (?:Reduce it to ([\d.]+) sheets, or raise a supplementary MR for wastage\.|(Raise a supplementary MR for wastage if more sheets are really needed\.))$/.exec(message);
  if (m) {
    const [, card, need, others, verb, already, mine, left] = m;
    return `${card} needs ${indian(need)} sheets of paper. ${others ? `${others} already request${verb === 'asks' ? 's' : ''} ${indian(already)}; ` : ''}this MR asks ${indian(mine)}. `
      + (left ? `Reduce it to ${indian(left)} sheets, or raise a supplementary MR for wastage.` : 'Raise a supplementary MR for wastage if more sheets are really needed.');
  }
  if (/^\S+ already has \S+\. For extra material, raise a supplementary MR/.test(message)) return message;
  // Cancel / close refused while buying is open on it (the current app's words: "… is already being purchased. Cancel RFQ-… first.")
  m = /^Can't (?:cancel|close) (\S+): (.+) (?:is|are) still open\. Deal with (?:it|them) first\.$/.exec(message);
  if (m && /^(MR|PRQ)-/.test(m[1])) return `${m[1]} is already being purchased. Cancel ${m[2].replace(/ \([^)]*\)/g, '')} first.`;
  return message;
};

/** The current app's submit refusal of an MR not in draft or rejected (submitInSession) */
export const cannotSubmit = (status: string) => `Cannot submit MR in '${status}' status. Only draft or rejected MRs can be submitted.`;

// -------------------------------------------------------------------------------------------------------- the lists

/**
 * The MR list's query (ListingLayout: page, limit, search, filter) as the platform's MR list query: the list buttons'
 * filters (listConfigs.js MR_VIEWS: mrStatus $in, rejectedOpen, the Rejected button's $or) as the list's own status
 * words, other mrStatus conditions as statuses (partially_fulfilled is approved there); search → q. Other conditions
 * of the filter (approvedAt, the columns' own filters) are not read
 */
export const mrListStatus = (filter: Record<string, unknown> | null): string | undefined => {
  if (!filter) return undefined;
  const text = JSON.stringify(filter);
  if (/"\$or"/.test(text) && /"rejectedOpen"/.test(text) && /"rejected"/.test(text)) return 'rejected';
  const c = conditionsOn(filter, 'mrStatus');
  const list = (c.in ?? (c.eq !== undefined ? [c.eq] : [])).map(String);
  if (!list.length) return undefined;
  const key = [...new Set(list)].sort().join(',');
  const views: Record<string, string> = { draft: 'draft', 'pending_approval,under_review': 'submitted', 'approved,partially_fulfilled': 'approved', fulfilled: 'fulfilled', closed: 'closed', cancelled: 'cancelled' };
  if (views[key] && /"rejectedOpen"/.test(text)) return views[key];
  return [...new Set(list.map((s) => (s === 'partially_fulfilled' ? 'approved' : s)))].join(',');
};

/** The list's status-word filter (filter.statusWord: one ERPNext word or $in), on the stored progress */
export const mrListProgress = (filter: Record<string, unknown> | null): string | undefined => {
  if (!filter) return undefined;
  const c = conditionsOn(filter, 'statusWord');
  const list = (c.in ?? (c.eq !== undefined ? [c.eq] : [])).map(String).filter(Boolean);
  return list.length ? list.join(',') : undefined;
};

export const mrListQuery = (q: OldListQuery, extra: Record<string, string | undefined> = {}) => ({
  ...(q.search ? { q: q.search } : {}),
  ...(mrListStatus(q.filter) ? { status: mrListStatus(q.filter) } : {}),
  ...(mrListProgress(q.filter) ? { statusWord: mrListProgress(q.filter) } : {}),
  ...Object.fromEntries(Object.entries(extra).filter(([, v]) => v !== undefined)),
});

/** The MR list's KPI counts (getStats) from the platform's list counts */
export const oldMrStats = (c: { total: number; byStatus: Record<string, number> }, pendingApproval: number) => ({
  total: c.total, pendingApproval, approved: c.byStatus.approved ?? 0, rejected: c.byStatus.rejected ?? 0, draft: c.byStatus.draft ?? 0,
  fulfilled: c.byStatus.fulfilled ?? 0, submitted: c.byStatus.submitted ?? 0, cancelled: c.byStatus.cancelled ?? 0, closed: c.byStatus.closed ?? 0,
  approvedOpen: c.byStatus.approved ?? 0,
});

/** The Review queue's KPI counts (getReviewStats) from the platform's review tab counts */
export const oldReviewStats = (r: { total: number; byTab: Record<string, number> }) => ({
  pending: r.byTab.pending ?? 0, inProcess: r.byTab.in_process ?? 0, approved: r.byTab.approved ?? 0, rejected: r.byTab.rejected ?? 0, ended: r.byTab.ended ?? 0, total: r.total,
});

/** A review-lines / edit decision (approved / hold / rejected, approvedQty in the line's unit) as the platform's */
export const platformDecision = (d: Row, line: PlatformMrLine) => {
  const decision = d.decision === 'approved' ? 'approve' : d.decision === 'hold' ? 'hold' : d.decision === 'rejected' ? 'reject' : String(d.decision ?? '');
  const qty = d.approvedQty === undefined || d.approvedQty === null || d.approvedQty === '' ? undefined : Number(d.approvedQty);
  return {
    lineId: line.id, decision: decision as 'approve' | 'hold' | 'reject',
    ...(decision === 'approve' && qty !== undefined && Number.isFinite(qty) ? { quantity: inStockUnit(line, qty) } : {}),
    ...(typeof d.reason === 'string' && d.reason.trim() ? { reason: d.reason } : {}),
  };
};

/** What a review step's decisions count (the current app's counts: approved / hold / rejected) */
export const decisionCounts = (decisions: { decision: string }[]) => ({
  approved: decisions.filter((d) => d.decision === 'approve').length,
  hold: decisions.filter((d) => d.decision === 'hold').length,
  rejected: decisions.filter((d) => d.decision === 'reject').length,
});

/** The current app's review-lines message (materialRequisition.controller reviewLines) */
export const reviewLinesMessage = (outcome: string, counts: { approved: number; hold: number; rejected: number }, shortItems: number) => {
  const parts = [counts.approved && `${counts.approved} approved`, counts.hold && `${counts.hold} on hold`, counts.rejected && `${counts.rejected} rejected`].filter(Boolean).join(', ');
  if (outcome === 'approved') return `Material requisition approved (${parts}).${shortItems ? ` ${shortItems} item(s) are short in stock: send them for RFQ in step 3 (Approved).` : ''}`;
  // Some approved and some on hold (2026-11-26: it said "Every item is on hold" with 6 of 7 approved)
  if (outcome === 'held') return counts.approved ? `${parts}: the MR stays in review until the items on hold are decided; the approved items hold their stock now.` : `Every item is on hold: the MR stays in review until they are released (${parts}).`;
  if (outcome === 'rejected') return 'Every item was rejected: the MR went back to the requester.';
  // A Job Card's MR with an item rejected goes back for its Job Card to be corrected; its approved items stay held
  if (outcome === 'sent_back') return `${parts}: the MR went back for its job to be corrected; the approved items are held.`;
  return `Held items decided (${parts}).`;
};

/** The activity timeline's entries (newest first), as activity.service getActivity answers them */
export const oldMrActivity = (
  steps: MrStep[], docs: { type: 'rfq' | 'po'; id: string; number: string | null; status: string; createdBy: string | null; createdAt: Date | string }[],
  actorOf: (userId: string | null) => { id: string | null; name: string } | null, docId: string,
) => {
  const entries: Row[] = steps.map((s) => ({
    kind: s.kind, type: s.type, actor: actorOf(s.userId) ?? (s.system ? { id: null, name: 'The system' } : null), at: s.at, text: s.text,
    ...(s.comment ? { comment: s.comment } : {}), ...(s.change ? { change: s.change } : {}), ...(s.workflow ? { workflow: true } : {}), ...(s.extra ? { extra: true } : {}),
  }));
  for (const d of docs) {
    entries.push(d.type === 'rfq'
      ? { kind: 'major', type: 'rfq', actor: actorOf(d.createdBy), at: iso(d.createdAt), text: `raised ${d.number}`, badge: displayWord('rfq', d.status), link: { type: 'rfq', id: L(d.id), label: d.number } }
      : { kind: 'major', type: 'po', actor: actorOf(d.createdBy), at: iso(d.createdAt), text: d.number ? `ordered on ${d.number}` : 'made a draft PO (not ordered yet)', link: { type: 'po', id: L(d.id), label: d.number ?? 'Draft PO' } });
  }
  entries.sort((a, b) => new Date(String(b.at)).getTime() - new Date(String(a.at)).getTime());
  return { docType: 'mr', docId: L(docId), entries: entries.map((e, i) => ({ id: `mr-${i}`, ...e })) };
};
