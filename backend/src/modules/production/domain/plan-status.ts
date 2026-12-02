/**
 * The Job Sheet as ERPNext's Production Plan (production planning Phase 3, A-WP2/WP5/WP6): its status rolled up from
 * the sheet, its Job Card (our Work Order) and that card's MR, with ERPNext's words; its quantities per row. Worked out
 * on read, never stored, so they can't drift.
 *
 * ERPNext's set_status (pp.py:709) with its bug left out (spec A, S-quirk): there "Material Requested" is reached only
 * while no Work Order is submitted. Here the stages are in the order of the work, Draft < Submitted < Material
 * Requested < In Process < Completed, and the furthest one reached is the status; Closed and Cancelled end it.
 */

/** ERPNext's Production Plan statuses (its "Not Started" is only the list's label for Submitted) */
export const PLAN_STATUSES = ['Draft', 'Submitted', 'Material Requested', 'In Process', 'Completed', 'Closed', 'Cancelled'] as const;
export type PlanStatus = (typeof PLAN_STATUSES)[number];

/** A Job Card submitted to production and still running (ERPNext: a Work Order submitted, not Completed nor Closed) */
export const CARD_IN_PROCESS = ['not_started', 'in_process', 'stopped'] as const;
/** The card's Job Material Demand once its MR is made (ERPNext: a submitted Material Request; a draft does not count) */
export const DEMAND_REQUESTED = ['pending_approval', 'approved', 'sent_back', 'closed', 'fulfilled'] as const;

export interface PlanFacts {
  /** The Job Sheet's own status: pending, complete, cancelled */
  sheetStatus: string;
  /** Its live Job Card's status (not cancelled), none when no card is made yet */
  cardStatus: string | null;
  /** The card's MR is made (its demand's status is one of DEMAND_REQUESTED) */
  materialRequested: boolean;
  /** Pieces received for it so far */
  produced: number;
}

export function planStatusOf(f: PlanFacts): PlanStatus {
  if (f.sheetStatus === 'cancelled') return 'Cancelled';
  if (f.sheetStatus !== 'complete') return 'Draft';
  // A closed job keeps its plan closed (ERPNext: a closed plan stays closed on every recalculation)
  if (f.cardStatus === 'closed') return 'Closed';
  if (f.cardStatus === 'completed') return 'Completed';
  if ((CARD_IN_PROCESS as readonly string[]).includes(f.cardStatus ?? '') || f.produced > 0) return 'In Process';
  if (f.materialRequested) return 'Material Requested';
  return 'Submitted';
}

/** ERPNext's list indicator (production_plan_list.js): Submitted shows as "Not Started" */
export const PLAN_INDICATORS: Record<PlanStatus, { label: string; color: 'red' | 'orange' | 'yellow' | 'green' | 'gray' }> = {
  Draft: { label: 'Draft', color: 'red' },
  Submitted: { label: 'Not Started', color: 'orange' },
  'Material Requested': { label: 'Material Requested', color: 'yellow' },
  'In Process': { label: 'In Process', color: 'orange' },
  Completed: { label: 'Completed', color: 'green' },
  Closed: { label: 'Closed', color: 'gray' },
  Cancelled: { label: 'Cancelled', color: 'gray' },
};

/** A plan status asked by a list, in any case ("not started" is Submitted) */
export const planStatusAsked = (word: string): PlanStatus | null => {
  const w = word.trim().toLowerCase().replace(/_/g, ' ');
  if (w === 'not started') return 'Submitted';
  return PLAN_STATUSES.find((s) => s.toLowerCase() === w) ?? null;
};

/**
 * One sheet row's (or one order's) quantities, as ERPNext's Production Plan Item: Planned Qty (what it plans), Ordered
 * Qty (on its Job Card sent to production and not closed: ERPNext's Work Order qty), Produced Qty (pieces received),
 * Pending Qty = planned − produced, never below 0 (ERPNext: pending tracks production, not Work Order creation)
 */
export const rowQuantities = (planned: number, ordered: number, produced: number) => ({
  plannedQty: planned, orderedQty: ordered, producedQty: produced, pendingQty: Math.max(0, planned - produced),
});

/** ERPNext's progress title (pp.js show_progress): "Item {0}: {1} qty produced. " for each row with something made */
export const progressTitle = (rows: { item: string; produced: number }[]) => rows.filter((r) => r.produced > 0).map((r) => `Item ${r.item}: ${r.produced} qty produced.`).join(' ');

/** The share produced of what is planned, 0 to 100 (ERPNext's progress bar: total_produced_qty / total_planned_qty) */
export const percentProduced = (planned: number, produced: number) => (planned > 0 ? Math.min(100, Math.round((produced * 1000) / planned) / 10) : 0);

/**
 * The Production Plan Summary's lines for one product (ERPNext's production_plan_summary.py, with its bug B9 left out):
 * each document that makes it with its order qty, produced and pending; then the product's total line. A product with
 * nothing made yet shows its whole planned qty pending (ERPNext showed 0)
 */
export interface SummaryDoc { documentType: string; documentName: string; produced: number }
export const summaryLines = (planned: number, docs: SummaryDoc[]) => {
  let orderQty = planned;
  let total = 0;
  const lines = docs.map((d) => {
    const pending = Math.max(0, orderQty - d.produced);
    const line = { documentType: d.documentType, documentName: d.documentName, orderQty, producedQty: d.produced, pendingQty: pending };
    total += d.produced;
    orderQty = pending;
    return line;
  });
  return { lines, total: { orderQty: planned, producedQty: total, pendingQty: Math.max(0, planned - total) } };
};
