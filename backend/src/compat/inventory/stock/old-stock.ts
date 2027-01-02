import { legacyId } from '../../compat-ids';
import { OldPage } from '../../compat-shapes';
import { USABLE_KINDS } from '../../../modules/stock/reservation.service';
import { lotIdOf } from './lot-id';

/**
 * The current app's stock shapes from the platform's lots, documents and figures (pure: no database; the lookups are
 * in stock-view.service.ts). Words and codes as the current screens read them:
 *
 *   a lot's state   usable     unrestricted stock in a store / production location, its batch usable and not expired
 *                   quarantine blocked stock, stock in a quarantine / scrap location, or of a batch a retest
 *                              blocked (the current app's "held" bins)
 *                   expired    usable but its batch's expiry date is past
 *                   on_way     sent on a stock transfer, not received yet (0375): nobody can take it
 *                   in_qc      quality-inspection stock (a GRN sent to QC): the current app has no stock row for it yet
 *                              (its goods are "received, not in stock yet"), so it is left out of the stock rows and
 *                              shown as a receipt waiting on the item page
 *   reservations    the platform reserves per item and plant (ReservationService, derived); the current app shows a
 *                   share on each stock row: the item's reserved quantity spread over its usable lots in issue order
 *                   (expiring first, then the oldest receipt), as its stockReservation.decorateRows does
 */

const L = (v: string | null | undefined) => (v ? (legacyId(v) as string) : null);
export const round2 = (n: number) => Math.round((Number(n) || 0) * 100) / 100;
export const round3 = (n: number) => Math.round((Number(n) || 0) * 1000) / 1000;
const iso = (d: Date | string | null | undefined) => (d ? new Date(d).toISOString() : null);

/** Storage locations whose unrestricted stock is usable: the platform's own list, never kept twice */
export { USABLE_KINDS };

/** A platform storage location kind as the current app's bin type (InventoryLocation.locationType) */
export const LOCATION_TYPE_OF_KIND: Record<string, string> = { store: 'warehouse', quarantine: 'quarantine', production: 'production', scrap: 'scrap', transit: 'in_transit' };
/** The current app's bin type as a platform kind (receiving bins are stores; at a vendor has no kind of its own) */
export const KIND_OF_LOCATION_TYPE: Record<string, string> = { warehouse: 'store', receiving: 'store', quarantine: 'quarantine', production: 'production', scrap: 'scrap', in_transit: 'transit' };

/** The current app's master of an item type (lines and stock rows name it) */
export const itemModelOf = (itemType: string): string | null => (itemType === 'paper' ? 'Paper' : itemType === 'ink' ? 'InkAndChemical' : null);

export type LotState = 'usable' | 'quarantine' | 'expired' | 'in_qc' | 'on_way';

export const lotStateOf = (l: { stockType: string; locationKind: string; batchStatus: string | null; expired: boolean }): LotState => {
  if (l.stockType === 'quality') return 'in_qc';
  if (l.locationKind === 'transit' && l.stockType === 'unrestricted') return 'on_way';
  if (l.stockType !== 'unrestricted' || !USABLE_KINDS.includes(l.locationKind) || (l.batchStatus ?? 'usable') !== 'usable') return 'quarantine';
  return l.expired ? 'expired' : 'usable';
};

export interface ViewLot {
  lotId: string; itemId: string; itemCode: string; itemName: string; itemType: string; stockSection: string; uom: string; minStock: number;
  storageLocationId: string; locationName: string; locationCode: string; locationKind: string; plantId: string; plantName: string; companyId: string;
  batch: string; stockType: string; quantity: number; value: number; rate: number; expiryDate: string | null; batchStatus: string | null; expired: boolean;
  state: LotState; firstIn: Date | null; lastIn: Date | null; lastOut: Date | null; lastAt: Date | null; reserved: number; available: number;
}

export interface Holder { mrId: string; requisitionNo: string; reserved: number; lineId: string; jobCardId?: string | null; jobCardNo?: string | null }

/** Which inventory a lot stands in: the production floor's, or the store's (quarantine included) */
export const sectionOfLot = (l: { locationKind: string }) => (l.locationKind === 'production' ? 'floor' : 'store');

/**
 * Each item's reservation at a plant (key item|plant) spread over its usable lots, its own inventory first (owner
 * 2026-11-05: a floor item's jobs are served from the floor, then the store), then in issue order; held and expired
 * lots hold none and have nothing available (the current app's decorateRows)
 */
export const shareReservations = (lots: ViewLot[], reservedByKey: Map<string, number>): ViewLot[] => {
  const left = new Map(reservedByKey);
  const otherPlace = (l: ViewLot) => (sectionOfLot(l) === (l.stockSection ?? 'store') ? 0 : 1);
  const order = (a: ViewLot, b: ViewLot) => otherPlace(a) - otherPlace(b) || (a.expiryDate ?? '9999-12-31').localeCompare(b.expiryDate ?? '9999-12-31')
    || (a.firstIn?.getTime() ?? 0) - (b.firstIn?.getTime() ?? 0) || a.lotId.localeCompare(b.lotId);
  for (const lot of [...lots].sort(order)) {
    if (lot.state !== 'usable') { lot.reserved = 0; lot.available = 0; continue; }
    const key = `${lot.itemId}|${lot.plantId}`;
    const take = round3(Math.min(left.get(key) ?? 0, Math.max(0, lot.quantity)));
    lot.reserved = take;
    lot.available = round3(Math.max(0, lot.quantity - take));
    left.set(key, round3((left.get(key) ?? 0) - take));
  }
  return lots;
};

/** A storage location as the current app's bin (InventoryLocation) */
export const oldLocation = (l: { id: string; code: string; name: string; kind: string; status: number; plantId: string; plantName: string | null; createdAt?: Date | null; path?: string }) => ({
  // fullName, what every picker shows: its path in the racks and bins tree (Main store › Rack A › Bin 3; a top-level one: its name)
  _id: L(l.id), id: L(l.id), locationCode: l.code, fullName: l.path ?? l.name, name: l.name, warehouse: l.plantName, zone: null, rack: null,
  locationType: LOCATION_TYPE_OF_KIND[l.kind] ?? l.kind, isActive: l.status === 1, status: l.status === 1 ? 1 : 0, plant: L(l.plantId),
  createdAt: iso(l.createdAt ?? null),
});

/** The bin a stock row is populated with ({ _id, locationCode, fullName, warehouse }) */
const binOf = (lot: ViewLot) => ({ _id: L(lot.storageLocationId), locationCode: lot.locationCode, fullName: lot.locationName, warehouse: lot.plantName, locationType: LOCATION_TYPE_OF_KIND[lot.locationKind] ?? lot.locationKind });

const holderOut = (h: Holder) => ({ mrId: L(h.mrId), requisitionNo: h.requisitionNo, reserved: h.reserved, jobCardId: L(h.jobCardId), jobCardNo: h.jobCardNo ?? null });

/** A lot as the current app's stock row (InventoryStock, with reservedQty / availableQty / itemTotal as its getAll adds them) */
export const oldStockRow = (lot: ViewLot, extra: { itemTotal?: number; holders?: Holder[] } = {}) => ({
  _id: lot.lotId, id: lot.lotId,
  itemType: lot.itemType, item: L(lot.itemId), itemModel: itemModelOf(lot.itemType), itemCode: lot.itemCode, itemName: lot.itemName, specification: null,
  location: binOf(lot), locationName: lot.locationName, batchNumber: lot.batch || null, expiryDate: lot.expiryDate,
  quantity: lot.quantity, reservedQty: lot.reserved, availableQty: lot.available, unit: lot.uom, stockUom: lot.uom, rate: lot.rate, value: round2(lot.value),
  minLevel: lot.minStock || null, maxLevel: null, reorderLevel: null,
  firstInDate: iso(lot.firstIn), lastInDate: iso(lot.lastIn), lastOutDate: iso(lot.lastOut),
  // The platform's own words for what the row is (the current app has bins for these)
  stockType: lot.stockType, held: lot.state === 'quarantine' || undefined, expired: lot.state === 'expired' || undefined,
  reservedFor: (extra.holders ?? []).map(holderOut), itemTotal: extra.itemTotal ?? lot.quantity, status: 1,
  createdAt: iso(lot.firstIn), updatedAt: iso(lot.lastAt),
});

/** The Stock Balance status of an item (stockItems.service statusOf) */
export const itemStatusOf = (it: { quantity: number; itemTotal: number; minLevel: number; maxLevel: number }) => {
  const EPS = 1e-9;
  if (it.quantity <= EPS) return it.itemTotal > EPS ? 'not_usable' : 'out_of_stock';
  if (it.minLevel > 0 && it.quantity <= it.minLevel) return 'low_stock';
  if (it.maxLevel > 0 && it.quantity > it.maxLevel) return 'overstocked';
  return 'in_stock';
};

export interface ItemFacts {
  itemId: string; itemType: string; stockSection: string; itemName: string; itemCode: string; uom: string; minStock: number;
  reserved: number; free: number; holders: Holder[]; lastMovementAt: Date | null;
}

/** One Stock Balance row: an item over all its lots and bins (stockItems.service summarise) */
export const oldItemRow = (facts: ItemFacts, lots: ViewLot[]) => {
  const ref = L(facts.itemId) as string;
  let quantity = 0; let quarantine = 0; let expired = 0; let itemTotal = 0; let value = 0;
  const bins = new Set<string>();
  let count = 0;
  for (const l of lots) {
    if (l.state === 'quarantine') quarantine += l.quantity;
    else if (l.state === 'expired') expired += l.quantity;
    else quantity += l.quantity;
    itemTotal += l.quantity;
    value += l.value;
    if (l.quantity > 1e-9) { count += 1; bins.add(l.storageLocationId); }
  }
  const out = {
    _id: `${facts.itemType}/${encodeURIComponent(ref)}`, key: `id:${ref}`, item: ref, itemModel: itemModelOf(facts.itemType), itemType: facts.itemType,
    itemName: facts.itemName, itemCode: facts.itemCode, unit: facts.uom, ref,
    quantity: round3(quantity), quarantine: round3(quarantine), expired: round3(expired), itemTotal: round3(itemTotal), value: round2(value),
    minLevel: facts.minStock || 0, maxLevel: 0, lots: count, bins: bins.size,
    reserved: round3(facts.reserved), free: round3(facts.free), reservedFor: facts.holders.map(holderOut),
    rate: itemTotal > 1e-9 ? round2(value / itemTotal) : 0, lastMovementAt: iso(facts.lastMovementAt), status: '',
    // Over the whole item: what a Stock Balance section (oldSectionRow) keeps beside its own figures
    stockSection: facts.stockSection, sectionTotal: round3(itemTotal), allQuantity: round3(quantity),
  };
  out.status = itemStatusOf(out);
  return out;
};

/**
 * The holders' share of one inventory, in reservation order: `firstHeld` is what the item's own inventory holds, so the
 * first holders stand there and the rest in the other one
 */
export const holdersOfSection = (holders: Holder[], firstHeld: number, ownInventory: boolean): Holder[] => {
  let left = firstHeld;
  const out: Holder[] = [];
  for (const h of holders) {
    const there = Math.min(left, h.reserved);
    left = round3(left - there);
    const share = round3(ownInventory ? there : h.reserved - there);
    if (share > 0) out.push({ ...h, reserved: share });
  }
  return out;
};

/**
 * One row of a Stock Balance section (Store Inventory or Floor Inventory; owner 2026-11-05): the item's quantities,
 * value and hold in that inventory; itemTotal and allQuantity stay the whole item's, and its reorder level is judged on
 * the whole item. An item with none here says where its stock is. `holdersAt` gives a plant's holders.
 */
export const oldSectionRow = (facts: ItemFacts, lots: ViewLot[], section: string, holdersAt: (plantId: string) => Holder[]) => {
  const whole = oldItemRow(facts, lots);
  const here = lots.filter((l) => sectionOfLot(l) === section);
  const row = oldItemRow(facts, here);
  const own = section === facts.stockSection;
  const holders = [...new Set(lots.map((l) => l.plantId))].flatMap((plantId) => {
    const firstHeld = lots.filter((l) => l.plantId === plantId && sectionOfLot(l) === facts.stockSection).reduce((t, l) => t + l.reserved, 0);
    return holdersOfSection(holdersAt(plantId), round3(firstHeld), own);
  });
  const EPS = 1e-9;
  const status = row.quantity > EPS ? whole.status
    : row.quarantine + row.expired > EPS ? 'not_usable'
      : whole.quantity > EPS ? (section === 'floor' ? 'only_in_store' : 'only_on_floor')
        : 'out_of_stock';
  return {
    ...row, reserved: round3(here.reduce((t, l) => t + l.reserved, 0)), free: round3(here.reduce((t, l) => t + l.available, 0)), reservedFor: holders.map(holderOut),
    itemTotal: whole.itemTotal, sectionTotal: row.itemTotal, allQuantity: whole.quantity, inStore: section === 'floor' ? round3(whole.quantity - row.quantity) : row.quantity, status,
  };
};

/** A lot on the item page (stockItems.service detail: lots) */
export const oldItemLot = (l: ViewLot) => ({
  _id: l.lotId, batchNumber: l.batch || '', location: { _id: L(l.storageLocationId), name: l.locationName, code: l.locationCode },
  quantity: l.quantity, reserved: l.reserved, free: l.available, rate: l.rate, value: round2(l.value),
  receivedOn: iso(l.firstIn), lastIn: iso(l.lastIn), lastOut: iso(l.lastOut), expiryDate: l.expiryDate, retestDate: null,
  minLevel: l.minStock || 0, maxLevel: 0, state: l.state === 'in_qc' ? 'quarantine' : l.state, unit: l.uom, stockType: l.stockType,
  batchStatus: l.batchStatus ?? null,
});

/** The documents behind a projected figure ({ docId, number, qty } → the current app's { _id, number, qty }) */
const docsOut = (list: { docId: string; number: string; qty: number }[] = []) => list.map((d) => ({ _id: L(d.docId), number: d.number, qty: d.qty }));

export interface PlatformProjection {
  onHand: number; heldForMrs: number; freeNow: number; onOrder: number; late?: number; inRfq: number; requested: number; wanted: number; waiting: number; projected: number;
  docs?: Record<'held' | 'onOrder' | 'late' | 'inRfq' | 'requested' | 'wanted' | 'waiting', { docId: string; number: string; qty: number }[]>;
  openReorderMrs?: { docId: string; number: string }[];
}

/** Projected stock in the current app's words (projectedStock.service: wantedByApproved, waitingApproval, docs.reorderMrs) */
export const oldProjection = (p: PlatformProjection, openReorderMrs: { docId: string; number: string }[] = p.openReorderMrs ?? []) => ({
  onHand: p.onHand, heldForMrs: p.heldForMrs, freeNow: p.freeNow, onOrder: p.onOrder, late: p.late ?? 0, inRfq: p.inRfq, requested: p.requested,
  wantedByApproved: p.wanted, waitingApproval: p.waiting, projected: p.projected,
  docs: {
    held: docsOut(p.docs?.held), onOrder: docsOut(p.docs?.onOrder), late: docsOut(p.docs?.late), inRfq: docsOut(p.docs?.inRfq), requested: docsOut(p.docs?.requested),
    wanted: docsOut(p.docs?.wanted), waiting: docsOut(p.docs?.waiting), reorderMrs: openReorderMrs.map((m) => ({ _id: L(m.docId), number: m.number })),
  },
});

export interface PlatformRule {
  id: string; companyId: string; itemId: string; itemCode: string; itemName: string; itemType: string; uom: string; reorderLevel: number; reorderQty: number; leadTimeDays: number;
  projected: PlatformProjection; isLow: boolean; severity: string | null; suggestedQty: number; openReorderMrs: { docId: string; number: string }[]; createdAt?: Date; updatedAt?: Date;
  /** On the Buying List for jobs' shortage, with no reorder level of its own */
  fromJobs?: boolean;
}

/** A reorder level as the current app's ItemReorderRule row with its projected stock (reorder.service decorate) */
export const oldReorderRule = (r: PlatformRule) => ({
  _id: L(r.id), id: L(r.id), itemType: r.itemType, item: L(r.itemId), itemModel: itemModelOf(r.itemType), itemName: r.itemName, itemCode: r.itemCode, unit: r.uom,
  reorderLevel: r.reorderLevel, reorderQty: r.reorderQty, leadTimeDays: r.leadTimeDays, status: 'active',
  projected: { itemType: r.itemType, item: L(r.itemId), itemName: r.itemName, unit: r.uom, ...oldProjection(r.projected, r.openReorderMrs) },
  isLow: r.isLow, severity: r.severity, suggestedQty: r.suggestedQty, fromJobs: !!r.fromJobs, openReorderMrs: r.openReorderMrs.map((m) => ({ _id: L(m.docId), number: m.number })),
  createdAt: iso(r.createdAt ?? null), updatedAt: iso(r.updatedAt ?? null),
});

/** A ledger movement's kind in the current app's words (utils/stockMovement.js MOVEMENT_LABELS keys) */
export const oldMovementType = (m: { movementType: string; quantity: number; stockType: string; locationKind: string; pairStockType?: string | null; pairLocationKind?: string | null }) => {
  switch (m.movementType) {
    case 'opening': return 'opening';
    case 'receipt': return 'receipt';
    case 'issue': return 'issue';
    case 'issue_return': return 'issue_return';
    case 'return_supplier': return 'return_to_supplier';
    case 'scrap': return 'scrap';
    case 'to_transit': case 'from_transit': return 'transfer';
    case 'transit_lost': return 'scrap';
    case 'to_tool_vendor': return 'sent_to_vendor';
    case 'blank_in': case 'reuse_in': return 'receipt';
    case 'blank_out': case 'reuse_out': return 'issue';
    case 'reuse_move': return 'transfer';
    case 'adjustment_in': case 'adjustment_out': return 'adjustment';
    // ERPNext's Stock Reconciliation (a new valuation rate) and Stock Entry rows (package P4): adjustments to the current screens
    case 'revaluation': case 'material_receipt': case 'material_issue': case 'repack_out': case 'repack_in': case 'repack_finished': return 'adjustment';
    // The count of a delivery bought by weight (catch weight): a count difference to the current screens
    case 'receipt_count_more': case 'receipt_count_less': return 'adjustment';
    // A job's material, seen from the free stock it leaves or comes back to (the current app: an issue, a return)
    case 'issue_to_job': return 'issue';
    case 'return_from_job': return 'issue_return';
    case 'transfer': {
      // Into held stock: to quarantine; out of held stock into usable: released; out of quality inspection: put away
      const heldHere = m.stockType === 'blocked' || !USABLE_KINDS.includes(m.locationKind);
      const heldThere = m.pairStockType === 'blocked' || (m.pairLocationKind ? !USABLE_KINDS.includes(m.pairLocationKind) : false);
      const qcThere = m.pairStockType === 'quality';
      if (m.quantity > 0 && heldHere) return 'to_quarantine';
      if (m.quantity < 0 && heldThere) return 'to_quarantine';
      // Out of quality inspection into usable stock: the receipt (the current app has no inspection stock: its goods
      // enter stock as a receipt when the GRN is posted); its reversal (a posted GRN cancelled) too (S5b)
      if (qcThere && m.stockType === 'unrestricted' && USABLE_KINDS.includes(m.locationKind)) return 'receipt';
      if (m.quantity > 0 && qcThere) return 'putaway';
      if (m.quantity < 0 && m.stockType === 'quality') return 'putaway';
      if ((m.quantity > 0 && heldThere) || (m.quantity < 0 && heldHere)) return 'from_quarantine';
      return 'transfer';
    }
    default: return m.movementType;
  }
};

/** A platform document type as the current app's ledger reference type (utils/stockMovement.js REFERENCE keys) */
export const REFERENCE_TYPE: Record<string, string> = {
  GRN: 'GRN', ADJ: 'StockAdjustment', STE: 'StockEntry', PR: 'PurchaseReturn', AUD: 'InventoryAudit', MR: 'MaterialRequisition', MATDOC: 'MaterialDocument',
  MI: 'MaterialIssue', TRF: 'StockTransfer',
  // Manufacturing's documents that post stock (the screens name each and open its page)
  OPC: 'OperationCard', PRD: 'ProductionReceipt', JWC: 'JobWorkChallan', FQC: 'FgQualityCheck', SCS: 'ScrapSale', JC: 'WorkOrder', DSP: 'Dispatch', CRT: 'CustomerReturn', FGM: 'FgStockMove',
};

/** The current app's list page from rows already filtered and sorted (core/utils/pagination buildPaginationResponse) */
export const pageOfRows = <T>(rows: T[], query: { page?: unknown; limit?: unknown }, defaultLimit = 10): OldPage<T> => {
  const page = Math.max(1, Math.floor(Number(query.page) || 1));
  const limit = Math.min(100000, Math.max(1, Math.floor(Number(query.limit) || defaultLimit)));
  const data = rows.slice((page - 1) * limit, page * limit);
  return { data, pagination: { total: rows.length, page, limit, totalPages: Math.ceil(rows.length / limit), hasNextPage: page * limit < rows.length, hasPrevPage: page > 1 } };
};

/** Text search over some fields (the current app's searchFields: case-insensitive "contains") */
export const matches = (row: Record<string, unknown>, fields: string[], text: string) => {
  const t = text.trim().toLowerCase();
  if (!t) return true;
  return fields.some((f) => String(row[f] ?? '').toLowerCase().includes(t));
};

// ---------------------------------------------------------------- stock adjustments

export interface PlatformAdjustmentLine {
  id: string; lineNo: number; itemId: string; itemName: string; uom: string; storageLocationId: string; storageLocation: string; batch: string; stockType: string;
  quantity: number; entryQuantity: number; entryUom: string; givenRate: number | null; remarks: string | null; countLineId: string | null;
  systemQty: number; rate: number; value: number; expiryDate: string | null; posted: { value: number; lotBefore: number | null; lotAfter: number | null } | null;
}
export interface PlatformAdjustment {
  id: string; number: string; status: string; companyId: string; plantId: string; adjustmentType: string; reasonCode: string; reasonText: string | null; remarks: string | null;
  postingDate: string; countId: string | null; countNumber: string | null; submittedValue: number | null; postedValue: number | null; createdBy: string | null;
  submittedBy: string | null; submittedAt: Date | null; postedBy: string | null; postedAt: Date | null; postingDocId: string | null; reversalDocId: string | null;
  lines: PlatformAdjustmentLine[];
}
export interface Approval { status: string; decisions: { decision: string; comment: string | null; userId: string; at: Date }[] }
type Person = { _id: string; id: string; name: string | null; userName: string | null } | null;

/** A local day as the current app stores a date picked on a form (its midnight UTC: what new Date('YYYY-MM-DD') gives) */
export const dayAsDate = (day: string | null) => (day ? `${day}T00:00:00.000Z` : null);

/**
 * A stock adjustment as the current app's StockAdjustment (its getById, populated): lines in the item's stock unit
 * (the stock row's unit), their figures as submitted, and as posted once posted; approvals from the workflow (the
 * latest approval's decision); the cancel reason as the current app keeps it, a "Cancelled: <reason>" line of remarks
 */
export const oldAdjustment = (
  adj: PlatformAdjustment,
  x: {
    person: (id: string | null | undefined) => Person; approvals: Approval[]; cancelReason: string | null; doc: { createdAt: Date; updatedAt: Date } | null;
    items: Map<string, { code: string; itemType: string }>; locations: Map<string, { code: string }>;
  },
) => {
  const latest = x.approvals[0] ?? null;
  const decided = latest?.decisions.filter((d) => d.decision === (latest.status === 'rejected' ? 'reject' : 'approve')).pop() ?? null;
  const items = adj.lines.map((l) => {
    const item = x.items.get(l.itemId);
    const before = l.posted?.lotBefore ?? l.systemQty;
    const after = l.posted?.lotAfter ?? round3(l.systemQty + l.quantity);
    return {
      _id: L(l.id), id: L(l.id), itemType: item?.itemType ?? 'other', item: L(l.itemId), itemModel: itemModelOf(item?.itemType ?? 'other'), itemName: l.itemName,
      itemCode: item?.code ?? null, specification: null,
      inventoryStock: lotIdOf(l), location: { _id: L(l.storageLocationId), fullName: l.storageLocation, locationCode: x.locations.get(l.storageLocationId)?.code ?? null },
      locationName: l.storageLocation, batchNumber: l.batch || null, stockType: l.stockType, pendingReceiptQty: 0,
      systemQty: before, adjustmentQty: l.quantity, newQty: after, unit: l.uom, rate: l.rate, value: round2(l.posted ? Math.abs(l.posted.value) : l.value),
      remarks: l.remarks, transactionId: null, expiryDate: l.expiryDate,
    };
  });
  const lineTotal = round2(items.reduce((t, i) => t + Math.abs(i.value), 0));
  const remarks = [adj.remarks, adj.status === 'cancelled' && x.cancelReason ? `Cancelled: ${x.cancelReason}` : null].filter(Boolean).join('\n') || null;
  return {
    _id: L(adj.id), id: L(adj.id), adjustmentNumber: adj.number, adjustmentDate: dayAsDate(adj.postingDate), adjustmentType: adj.adjustmentType, reasonCode: adj.reasonCode,
    reasonDescription: adj.reasonText, inventoryAudit: adj.countId ? { _id: L(adj.countId), auditNumber: adj.countNumber } : null,
    items, totalValue: adj.postedValue ?? adj.submittedValue ?? lineTotal, adjustmentStatus: adj.status,
    // The platform approves every adjustment through its workflow (no value below which it is approved by itself)
    requiresApproval: true, approvalThreshold: null,
    approvedBy: latest?.status === 'approved' && decided ? x.person(decided.userId) : null, approvedAt: latest?.status === 'approved' && decided ? iso(decided.at) : null,
    rejectedBy: latest?.status === 'rejected' && decided ? x.person(decided.userId) : null, rejectedAt: latest?.status === 'rejected' && decided ? iso(decided.at) : null,
    rejectionReason: latest?.status === 'rejected' ? decided?.comment ?? null : null,
    postedToInventory: !!adj.postingDocId, postedAt: iso(adj.postedAt), postedBy: x.person(adj.postedBy),
    submittedAt: iso(adj.submittedAt), submittedBy: x.person(adj.submittedBy),
    remarks, status: 1, createdBy: x.person(adj.createdBy), updatedBy: null,
    createdAt: iso(x.doc?.createdAt ?? null), updatedAt: iso(x.doc?.updatedAt ?? null),
  };
};

const inr = (value: unknown) => new Intl.NumberFormat('en-IN', { style: 'currency', currency: 'INR', maximumFractionDigits: 2 }).format(Number(value) || 0);
const ADJ_FIELD_LABELS: Record<string, string> = { postingDate: 'date', adjustmentType: 'type', reasonCode: 'reason', reasonText: 'reason details', remarks: 'remarks' };

export interface ChangeEntry { action: string; changes: unknown; reason: string | null; userId: string | null; at: Date }

/**
 * A stock adjustment's activity as the current app's timeline (activity.service buildAdjustment): created, each step
 * of its life from the change log (submitted, approved, rejected with the reason, posted with its value, cancelled
 * with the reason), and the labelled fields changed; actors as { id, name }; newest first
 */
export const adjustmentActivity = (adj: PlatformAdjustment, log: ChangeEntry[], person: (id: string | null | undefined) => Person, docId: string) => {
  const entries: Record<string, unknown>[] = [];
  const actor = (id: string | null) => { const p = person(id); return p ? { id: p._id, name: p.name || p.userName || 'Unknown user' } : null; };
  for (const e of log) {
    const changes = Array.isArray(e.changes) ? (e.changes as { field: string; from: unknown; to: unknown }[]) : [];
    const base = { kind: 'major', actor: actor(e.userId), at: iso(e.at) };
    if (e.action === 'create') { entries.push({ ...base, type: 'created', text: 'created this' }); continue; }
    const status = changes.find((c) => c.field === 'status');
    if ((e.action === 'transition' || e.action === 'cancel') && status) {
      const to = String(status.to);
      const from = String(status.from);
      if (to === 'pending_approval') entries.push({ ...base, workflow: true, type: 'submitted', text: 'submitted this for approval' });
      else if (to === 'approved') entries.push({ ...base, workflow: true, type: 'approved', text: from === 'pending_approval' ? 'Approved' : 'submitted this (approved automatically, below the approval limit)', ...(e.reason ? { comment: e.reason } : {}) });
      else if (to === 'rejected') entries.push({ ...base, workflow: true, type: 'rejected', text: 'Rejected', comment: e.reason ?? undefined });
      else if (to === 'posted') entries.push({ ...base, workflow: true, type: 'received', text: `posted this to stock · ${inr(adj.postedValue)}` });
      else if (to === 'cancelled') entries.push({ ...base, workflow: true, type: 'cancelled', text: 'Cancelled', comment: e.reason ?? undefined });
      continue;
    }
    if (e.action === 'update') {
      for (const c of changes) {
        const label = ADJ_FIELD_LABELS[c.field];
        if (!label) continue;
        const text = (v: unknown) => (v === null || v === undefined || v === '' ? null : String(v).length > 80 ? `${String(v).slice(0, 77)}...` : String(v));
        entries.push({ kind: 'minor', type: 'field_change', actor: actor(e.userId), at: iso(e.at), text: `changed the value of ${label}`, change: { field: c.field, label, from: text(c.from), to: text(c.to) } });
      }
    }
  }
  entries.sort((a, b) => new Date(String(b.at)).getTime() - new Date(String(a.at)).getTime());
  const out: Record<string, unknown>[] = entries.map((e, i) => ({ id: `adjustment-${i}`, ...e }));
  return { docType: 'adjustment', docId, entries: out };
};
