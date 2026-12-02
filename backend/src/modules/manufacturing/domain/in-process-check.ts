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

export type CheckState = 'none' | 'pending' | 'rejected' | 'accepted';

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
  state === 'pending' ? `Quality Inspection of ${label} is not submitted` : state === 'rejected' ? `Quality Inspection of ${label} is rejected` : null;
