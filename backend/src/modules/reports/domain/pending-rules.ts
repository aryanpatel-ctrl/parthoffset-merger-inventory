import { producedOf, remainingOf } from '../../production/domain/production-rules';

/**
 * The Pending Qty report's rules (domain: no database), as the current app's report shows an order's pending, with
 * the owner's plan of 2026-10-30:
 *  - per order and, for an order in batches, per batch: its quantity, then each Job Sheet that plans it (not cancelled,
 *    oldest first) with the larger of what it produced and what it plans, and each Set to 0, as a running balance;
 *    what is left is signed (below 0: more was planned than ordered, the current app's "+ exceeded")
 *  - the figures are production's own (what is left = production's remainingOf), so the report, the Job Sheets'
 *    pending and the order's still to plan never disagree
 *  - Set to 0 only on the latest Job Sheet line of an order (or batch) with something left
 *  - the active view: orders with something left on the order or on any batch, and only those batches; history:
 *    every Set to 0 with the figures it was closed on (point in time), the earlier pending and the reason
 */
export interface PlannedEntry {
  sheetId: string;
  sheetNumber: string;
  sheetStatus: string;
  sheetAt: Date;
  jobCardNumbers: string[];
  /** The order's batch it plans (null: a row of an order not in batches) */
  batchId: string | null;
  productionQty: number;
  completedQty: number;
  /** What its closed job never gave the order: counted as still to plan */
  lostQty?: number;
}

export interface ClosureEntry {
  id: string;
  sheetId: string;
  sheetNumber: string;
  jobCardNumbers: string[];
  batchId: string | null;
  batchName: string | null;
  orderQty: number;
  producedQty: number;
  pendingQty: number;
  reason: string;
  closedBy: string | null;
  closedByName: string | null;
  closedAt: Date;
}

export interface OrderQuantities {
  quantity: number;
  batchRequired: boolean;
  batches: { id: string; name: string; quantity: number }[];
}

export interface PendingLine {
  kind: 'sheet' | 'closed';
  at: Date;
  jobSheetId: string;
  jobSheetNumber: string;
  jobSheetStatus: string | null;
  jobCardNumbers: string[];
  batchId: string | null;
  batchName: string | null;
  /** What was left before it (the current app's order qty of the line) */
  orderQty: number;
  /** What the sheet counts: the larger of produced and planned (0 on a Set to 0) */
  productionQty: number;
  /** What was closed by hand (0 on a sheet) */
  closedQty: number;
  /** What is left after it, signed */
  pendingQty: number;
  canClose: boolean;
  closure: { id: string; reason: string; closedBy: string | null; closedByName: string | null; closedAt: Date } | null;
}

export interface PendingGroup {
  batchId: string | null;
  batchName: string | null;
  orderQty: number;
  productionQty: number;
  closedQty: number;
  pendingQty: number;
  /** On at least one Job Sheet */
  planned: boolean;
  lines: PendingLine[];
}

/**
 * The order's pending per group (the order, or each of its batches now): the Job Sheets and Set to 0s in the order
 * they happened, as a running balance from the quantity. A batch the order no longer has is not counted (its sheets
 * keep it by name only), as production counts it.
 */
export const pendingGroupsOf = (order: OrderQuantities, planned: PlannedEntry[], closures: ClosureEntry[]): PendingGroup[] => {
  const keys = order.batchRequired
    ? order.batches.map((b) => ({ batchId: b.id as string | null, batchName: b.name as string | null, quantity: b.quantity }))
    : [{ batchId: null, batchName: null, quantity: order.quantity }];
  return keys.map((k) => {
    const sheets = planned.filter((p) => p.batchId === k.batchId).sort((a, b) => a.sheetAt.getTime() - b.sheetAt.getTime() || a.sheetNumber.localeCompare(b.sheetNumber));
    const closed = closures.filter((c) => c.batchId === k.batchId).sort((a, b) => a.closedAt.getTime() - b.closedAt.getTime());
    // In the order they happened (a sheet and a close at the same moment: the sheet first)
    const events = [
      ...sheets.map((s) => ({ at: s.sheetAt, sheet: s, closure: null as ClosureEntry | null })),
      ...closed.map((c) => ({ at: c.closedAt, sheet: null as PlannedEntry | null, closure: c })),
    ].sort((a, b) => a.at.getTime() - b.at.getTime() || (a.sheet ? 0 : 1) - (b.sheet ? 0 : 1));
    let left = k.quantity;
    const lines: PendingLine[] = events.map((e) => {
      const before = left;
      if (e.sheet) {
        const produced = producedOf([e.sheet]);
        left -= produced;
        return {
          kind: 'sheet', at: e.at, jobSheetId: e.sheet.sheetId, jobSheetNumber: e.sheet.sheetNumber, jobSheetStatus: e.sheet.sheetStatus, jobCardNumbers: e.sheet.jobCardNumbers,
          batchId: k.batchId, batchName: k.batchName, orderQty: before, productionQty: produced, closedQty: 0, pendingQty: left, canClose: false, closure: null,
        };
      }
      const c = e.closure as ClosureEntry;
      left -= c.pendingQty;
      return {
        kind: 'closed', at: e.at, jobSheetId: c.sheetId, jobSheetNumber: c.sheetNumber, jobSheetStatus: null, jobCardNumbers: c.jobCardNumbers, batchId: k.batchId,
        batchName: k.batchName, orderQty: before, productionQty: 0, closedQty: c.pendingQty, pendingQty: left, canClose: false,
        closure: { id: c.id, reason: c.reason, closedBy: c.closedBy, closedByName: c.closedByName, closedAt: c.closedAt },
      };
    });
    const closedQty = closed.reduce((t, c) => t + c.pendingQty, 0);
    const pendingQty = remainingOf(k.quantity, sheets, closedQty);
    // Set to 0 only on the latest Job Sheet of the group, and only while something is left
    const latest = [...lines].reverse().find((l) => l.kind === 'sheet');
    if (latest && pendingQty !== 0) latest.canClose = true;
    return {
      batchId: k.batchId, batchName: k.batchName, orderQty: k.quantity, productionQty: producedOf(sheets),
      closedQty, pendingQty, planned: sheets.length > 0, lines,
    };
  });
};

/** The order's figures from its groups: what is left net, and apart what is short and what is over (the current app's pending / exceed totals) */
export const orderPendingOf = (groups: PendingGroup[]) => ({
  orderQty: groups.reduce((t, g) => t + g.orderQty, 0),
  productionQty: groups.reduce((t, g) => t + g.productionQty, 0),
  closedQty: groups.reduce((t, g) => t + g.closedQty, 0),
  pendingQty: groups.reduce((t, g) => t + g.pendingQty, 0),
  pendingQtyTotal: groups.reduce((t, g) => t + Math.max(0, g.pendingQty), 0),
  exceedQtyTotal: groups.reduce((t, g) => t + Math.max(0, -g.pendingQty), 0),
});

/** Still to plan on new Job Sheets: what is short, per group (an excess elsewhere does not make up for it) */
export const stillToPlanOf = (groups: PendingGroup[]): number => groups.reduce((t, g) => t + Math.max(0, g.pendingQty), 0);

/** The active view keeps the groups with something left (short or over); an order without one is not shown */
export const activeGroupsOf = (groups: PendingGroup[]): PendingGroup[] => groups.filter((g) => g.pendingQty !== 0);

/** The current app's display of a pending figure: short as "-4000", over as "+500", nothing as "0" */
export const pendingDisplayOf = (value: number): string => (value > 0 ? `-${value}` : value < 0 ? `+${-value}` : '0');

/** Does any of these texts hold the search (spaces and case aside)? An empty search matches everything */
export const matchesSearch = (texts: (string | null | undefined)[], q: string): boolean => {
  const want = q.trim().toLowerCase();
  if (!want) return true;
  return texts.some((t) => !!t && t !== '-' && t.toLowerCase().includes(want));
};

/** The columns of the current app's Excel download (Pending Qty Report), for the exporter: keys on the order and on each line */
export const PENDING_COLUMNS = [
  { key: 'date', header: 'Date' },
  { key: 'productName', header: 'Product Name' },
  { key: 'poNo', header: 'PO NO.' },
  { key: 'artworkNumber', header: 'Artwork No' },
  { key: 'sobNumber', header: 'SOB ID' },
  { key: 'batchName', header: 'Batch No.' },
  { key: 'clientName', header: 'Client' },
  { key: 'categoryName', header: 'Category' },
  { key: 'paperTypeName', header: 'Paper Type' },
  { key: 'jobCardNumber', header: 'Job Sheet No.' },
  { key: 'orderQty', header: 'Order Qty' },
  { key: 'productionQty', header: 'Prod. Qty' },
  { key: 'pendingQtyDisplay', header: 'Pending Qty' },
] as const;

/** The history download's columns: the same, with the earlier pending and the reason (OLD PENDING QTY, CLOSED REASON) */
export const HISTORY_COLUMNS = [...PENDING_COLUMNS, { key: 'earlierPendingQtyDisplay', header: 'OLD PENDING QTY' }, { key: 'closedReason', header: 'CLOSED REASON' }] as const;
