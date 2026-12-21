/**
 * The in-process quality check between two steps (owner 2026-11-21; ERPNext: the operation's Quality Inspection
 * Required, the Job Card not completed without its Quality Inspection, and Stock Settings' "Action if Quality Inspection
 * is not submitted / is rejected": Stop or Warn, both Stop by default). A process the Process Master ticks, with a
 * check list for its product, needs one check per Operation Card (ERPNext: one Quality Inspection per Job Card):
 *   - nothing entered yet: nothing to check;
 *   - entered, no check yet: pending; its output waits (Stop) or goes on with a warning (Warn);
 *   - its latest check rejected: rejected; it waits again until a new check is accepted (a corrective card reworks it);
 *   - its latest check accepted: everything it gave goes on, later entries too.
 * Rules only, no database
 */

/** The settings: what a step's output does while its check is not done, and while it is rejected */
export const CHECK_MISSING = 'manufacturing.in_process_check_missing';
export const CHECK_REJECTED = 'manufacturing.in_process_check_rejected';
export const CHECK_ACTIONS = ['stop', 'warn'] as const;
export type CheckAction = (typeof CHECK_ACTIONS)[number];

export type CheckState = 'none' | 'pending' | 'on_hold' | 'rejected' | 'accepted';

/**
 * The final flow (owner 2026-12-14, "compulsory": production, QC approval and transfer are separate events): a step's
 * Complete raises an IPQC Request for its output batch (a process whose QC is required); QC splits that batch into
 * accepted, rejected, rework and on hold; only accepted output goes on, on a WIP Transfer the next step receives (an
 * outward step's challan is its own movement). Off: QC counts what the step made, and the next step takes accepted
 * output straight away (as before)
 */
export const PROCESS_FLOW = 'manufacturing.process_qc_transfer';
/**
 * The final flow's cutover (owner 2026-12-15, "complete the setup on dev, then live"): entries made before this moment
 * count as checked and handed on, as before the flow (their own checks made then still count); only later entries go
 * through IPQC and WIP Transfer, so a job half-way on the floor at switch-on does not stall. Unset: every entry
 */
export const PROCESS_FLOW_FROM = 'manufacturing.process_qc_transfer_from';

export const checkStateOf = (s: { required: boolean; entered: number; latest: 'accepted' | 'rejected' | null }): CheckState => {
  if (!s.required) return 'none';
  if (s.latest === 'accepted') return 'accepted';
  if (s.latest === 'rejected') return 'rejected';
  return s.entered > 0 ? 'pending' : 'none';
};

/** Whether its output waits for the check (Stop), or goes on with a warning (Warn) */
export const checkHolds = (state: CheckState, actions: { missing: CheckAction; rejected: CheckAction }) =>
  (state === 'pending' && actions.missing === 'stop') || (state === 'rejected' && actions.rejected === 'stop');

/** What the next step says of it, in words */
export const checkWords = (state: CheckState, label: string) =>
  // ERPNext's words (Job Card: "Quality Inspection {0} is not submitted / is rejected for the item: {1}")
  state === 'pending' ? `Quality Inspection of ${label} is not submitted` : state === 'rejected' ? `Quality Inspection of ${label} is rejected`
    : state === 'on_hold' ? `Quality Inspection of ${label} is on hold` : null;

/**
 * QC by quantity (owner 2026-12-13, the setting CHECK_BY; ERPNext's Quality Inspection has an inspected, accepted and
 * rejected quantity): each check says how many of what the step made it accepted and rejected, out of what is still to
 * inspect. Only the accepted go on to the next step (what is still to inspect goes on too under Warn); the rejected wait
 * for a Rejection Note's decision (rework: a corrective card, its pieces inspected again; scrap; waste). A check without
 * quantities (Whole card, or one made before) judges the whole card as above
 */
export const CHECK_BY = 'manufacturing.in_process_check_by';
export const CHECK_BY_WAYS = ['quantity', 'whole'] as const;
export type CheckBy = (typeof CHECK_BY_WAYS)[number];

const q3 = (n: number) => Math.round(n * 1000) / 1000;

export interface QuantityCheckFacts {
  required: boolean;
  /** What the step made that may be inspected (its good, and what its rejection notes' corrective cards reworked), in its unit in */
  made: number;
  /** Its live checks' accepted and rejected, summed */
  accepted: number;
  rejected: number;
  /** Of the rejected, what submitted Rejection Notes decided */
  decided: number;
  /**
   * Quality Hold (owner 2026-12-14, the flowchart's Hold → Quality Hold → back to QC): what its checks put on hold and no
   * later check decided yet. Neither to inspect nor rejected; never goes on (not under Warn either)
   */
  onHold?: number;
}

export const quantityCheckOf = (s: QuantityCheckFacts, missing: CheckAction) => {
  const onHold = s.required ? Math.max(0, q3(s.onHold ?? 0)) : 0;
  const toInspect = s.required ? Math.max(0, q3(s.made - s.accepted - s.rejected - onHold)) : 0;
  const rejectedWaiting = s.required ? Math.max(0, q3(s.rejected - s.decided)) : 0;
  const state: CheckState = !s.required ? 'none' : toInspect > 0 ? 'pending' : onHold > 0 ? 'on_hold' : rejectedWaiting > 0 ? 'rejected' : s.accepted + s.rejected > 0 ? 'accepted' : 'none';
  // What may go on, in its unit in (never more than it made: an entry reversed after its check is refused, but be safe)
  const passed = !s.required ? s.made : Math.min(s.made, q3(s.accepted + (missing === 'warn' ? toInspect : 0)));
  // Nothing passed yet while some waits: the next step waits for the check, said in its words
  // (or all that is not passed is on hold)
  const held = s.required && passed <= 0 && ((missing === 'stop' && toInspect > 0) || (toInspect <= 0 && onHold > 0));
  // What the next step sees of it: pending while it holds (or Warn lets it on), on hold while only held pieces wait
  const nextSees: CheckState = toInspect > 0 && (held || missing === 'warn') ? 'pending' : held && onHold > 0 ? 'on_hold' : 'none';
  return { state, toInspect, rejectedWaiting, passed, held, nextSees, onHold };
};
