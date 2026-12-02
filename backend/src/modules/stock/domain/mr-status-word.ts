/**
 * An MR's status as ERPNext's Material Request shows it (owner 2026-12-01: the same as ERPNext, in the words on screen),
 * domain: no database. Our lifecycle codes stay (history); the word is worked out from the code and the stored per_*:
 *  - before approval, the review's own steps (ERPNext: the workflow state): Draft, Pending Approval, In Review,
 *    Rejected, Sent Back;
 *  - approved or fulfilled, as ERPNext's set_status for a Purchase request, the last rule that holds winning: Pending
 *    (nothing ordered), Ordered (per_ordered 100), Received (per_received 100), Partially Received, Partially Ordered;
 *    our issue step after it (ERPNext's Material Issue): Partially Issued, Issued (per_issued 100);
 *  - closed: Stopped (ERPNext's Stop); cancelled: Cancelled.
 */
export const MR_STATUS_WORDS = [
  'Draft', 'Pending Approval', 'In Review', 'Rejected', 'Sent Back', 'Pending', 'Partially Ordered', 'Ordered', 'Partially Received', 'Received',
  'Partially Issued', 'Issued', 'Stopped', 'Cancelled',
] as const;
export type MrStatusWord = (typeof MR_STATUS_WORDS)[number];

const BEFORE: Record<string, MrStatusWord> = {
  draft: 'Draft', pending_approval: 'Pending Approval', under_review: 'In Review', rejected: 'Rejected', sent_back: 'Sent Back', closed: 'Stopped', cancelled: 'Cancelled',
};

export const mrStatusWord = (m: { status: string; perOrdered: number; perReceived: number; perIssued: number }): MrStatusWord => {
  if (BEFORE[m.status]) return BEFORE[m.status];
  if (m.perIssued >= 100) return 'Issued';
  if (m.perIssued > 0) return 'Partially Issued';
  // ERPNext status_updater's Material Request rules, in its order: the last one that holds is the status
  let word: MrStatusWord = 'Pending';
  if (m.perOrdered >= 100) word = 'Ordered';
  if (m.perReceived >= 100) word = 'Received';
  if (m.perReceived > 0 && m.perReceived < 100) word = 'Partially Received';
  if (m.perOrdered > 0 && m.perOrdered < 100) word = 'Partially Ordered';
  return word;
};

/** How far its buying got, for planning's Purchase Requisitions (approved or fulfilled only) */
export const mrBuyingOf = (m: { status: string; perOrdered: number; perReceived: number }): 'to_buy' | 'partly_ordered' | 'ordered' | 'received' | null => {
  if (m.status !== 'approved' && m.status !== 'fulfilled') return null;
  if (m.perReceived >= 100) return 'received';
  if (m.perOrdered >= 100) return 'ordered';
  return m.perOrdered > 0 ? 'partly_ordered' : 'to_buy';
};
