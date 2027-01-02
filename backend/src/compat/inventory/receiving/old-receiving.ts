import type { TabCounts } from '../../../common/list-counts';
import type { DebitNoteService } from '../../../modules/receiving/debit-note.service';
import type { GrnService } from '../../../modules/receiving/grn.service';
import type { PoService } from '../../../modules/purchasing/po.service';
import type { PurchaseReturnService } from '../../../modules/receiving/purchase-return.service';
import { roundTo } from '../../../common/numbers';
import { oldPoStatus } from '../po/old-po';
import { L, type PersonRef, type SupplierRef } from '../shared';

/**
 * The receiving documents (GRN / Quality Check, purchase return, debit note) in the current app's shapes, words and
 * status codes (pure: no database). How the platform's answers are put in the current shapes (names and units only):
 *  - quantities: the platform keeps the QC, the return and the debit note in stock units (Sheets); the current
 *    screens show a GRN's lines in the PO line's unit (Ream). A line's factor is its received stock ÷ its quantity
 *  - GRN status: sent_to_qc → pending_qc, qc_passed / qc_failed (the QC recorded, its stock posting waiting for
 *    someone with grn_post: the current app's Post to stock), qc_done → posted
 *  - return status: sent → sent_to_vendor; closed with a replacement → replacement_received
 *  - debit note status: raised → accepted (the platform raises it from the supplier's decision, so it is agreed)
 */

export type Grn = Awaited<ReturnType<GrnService['get']>>;
export type Po = Awaited<ReturnType<PoService['get']>>;

/**
 * The POs of one GRN or gate entry as one PO for the screens (report 2026-12-01 item 18: a receipt may take several POs
 * of the supplier): the first PO's header, every PO's number comma-joined, and all their lines (the first PO's first,
 * so a line's index on a GRN of one PO is as before)
 */
export const mergedPo = (list: Po[]): Po => (list.length <= 1 ? list[0] : {
  ...list[0], label: list.map((p) => p.label).join(', '), number: list.map((p) => p.number ?? p.label).join(', '), lines: list.flatMap((p) => p.lines),
});
export type Pr = Awaited<ReturnType<PurchaseReturnService['get']>>;
export type Dn = Awaited<ReturnType<DebitNoteService['get']>>;
type Row = Record<string, unknown>;

const roundTo3 = (n: number) => Math.round(n * 1000) / 1000;
export const round6 = (n: number) => Math.round((Number(n) || 0) * 1e6) / 1e6;
const round2 = (n: number) => Math.round((Number(n) || 0) * 100) / 100;
const round4 = (n: number) => Math.round((Number(n) || 0) * 1e4) / 1e4;
/** "35 Kg" as the current app writes a quantity in a sentence (en-IN, at most 3 decimals) */
export const fmtQty = (q: number, unit: string | null | undefined) => `${round6(q).toLocaleString('en-IN', { maximumFractionDigits: 3 })} ${unit || ''}`.trim();
const iso = (v: unknown) => (v instanceof Date ? v.toISOString() : (v ?? null));

// ------------------------------------------------------------------------------------------------ statuses
export const GRN_STATUS_OLD: Record<string, string> = { draft: 'draft', sent_to_qc: 'pending_qc', qc_passed: 'qc_passed', qc_failed: 'qc_failed', qc_done: 'posted', cancelled: 'cancelled' };
/** The current app's GRN codes (and the platform's) as the platform's statuses */
export const GRN_STATUS_IN: Record<string, string | null> = {
  draft: 'draft', pending_qc: 'sent_to_qc', pending: 'sent_to_qc', sent_to_qc: 'sent_to_qc', posted: 'qc_done', qc_done: 'qc_done', cancelled: 'cancelled', qc_passed: 'qc_passed', qc_failed: 'qc_failed',
};
export const PR_STATUS_IN: Record<string, string | null> = {
  draft: 'draft', submitted: 'draft', not_sent: 'draft', sent_to_vendor: 'sent', acknowledged: 'sent', disputed: 'sent', sent: 'sent',
  replacement_pending: 'replacement_pending', debit_note_raised: 'debit_note_raised', closed: 'closed', replacement_received: 'closed', credit_received: 'closed', cancelled: 'cancelled',
};
export const DN_STATUS_IN: Record<string, string | null> = {
  draft: 'raised', sent: 'raised', accepted: 'raised', disputed: 'disputed', unsettled: 'raised', raised: 'raised', settled: 'settled', partially_settled: null, cancelled: 'cancelled',
};
export const oldGrnStatus = (s: string) => GRN_STATUS_OLD[s] ?? s;
/** A return not sent cancelled from the screens (kept / scrapped) closes on the platform with this reason: "cancelled" to them */
export const CANCELLED_UNSENT = /^Cancelled \((kept|scrapped)\): /;
export const oldPrStatus = (s: string, decision: string | null, closeReason?: string | null) => (s === 'sent' ? 'sent_to_vendor'
  : s === 'closed' && closeReason && CANCELLED_UNSENT.test(closeReason) ? 'cancelled'
  : s === 'closed' && decision === 'replacement' ? 'replacement_received' : s);
export const oldDnStatus = (s: string) => (s === 'raised' ? 'accepted' : s);

/**
 * The statuses a list is asked for (the current app's codes), as the platform's: undefined = none asked (all);
 * [] = asked only for statuses the platform never has (the list is empty)
 */
export const platformStatuses = (asked: unknown[] | undefined, map: Record<string, string | null>): string[] | undefined => {
  if (!asked || !asked.length) return undefined;
  return [...new Set(asked.map((s) => map[String(s)] ?? (String(s) in map ? null : String(s))).filter((s): s is string => !!s))];
};

const zeros = (codes: string[]) => Object.fromEntries(codes.map((c) => [c, 0]));
const GRN_CODES = ['draft', 'pending_qc', 'qc_passed', 'qc_failed', 'posted', 'cancelled'];
const PR_CODES = ['draft', 'submitted', 'sent_to_vendor', 'acknowledged', 'disputed', 'replacement_pending', 'debit_note_raised', 'closed', 'replacement_received', 'credit_received', 'cancelled'];
const DN_CODES = ['draft', 'sent', 'accepted', 'partially_settled', 'settled', 'disputed', 'cancelled'];
export const GATE_ENTRY_CODES = ['open', 'received', 'returned', 'cancelled'];

/**
 * GET /grn/counts as the current app (listCounts.statusCounts): { total, byStatus, retestPending, sentToQc }, every
 * status code present; from the platform's GRN list counts (all GRNs, and those sent to QC)
 */
export const oldGrnCounts = (all: TabCounts, inQc: TabCounts) => {
  const b = all.byStatus;
  const q = inQc.byStatus;
  return {
    total: all.total,
    byStatus: { ...zeros(GRN_CODES), draft: b.draft ?? 0, pending_qc: b.sent_to_qc ?? 0, qc_passed: b.qc_passed ?? 0, qc_failed: b.qc_failed ?? 0, posted: b.qc_done ?? 0, cancelled: b.cancelled ?? 0 },
    retestPending: { ...zeros(GRN_CODES), posted: all.views?.retest ?? 0 },
    sentToQc: { ...zeros(GRN_CODES), pending_qc: q.sent_to_qc ?? 0, qc_passed: q.qc_passed ?? 0, qc_failed: q.qc_failed ?? 0, posted: q.qc_done ?? 0, cancelled: q.cancelled ?? 0 },
  };
};
/** Every closed return under 'closed' (the list's Closed button sums closed, replacement received and credit received) */
export const oldReturnCounts = (c: TabCounts) => ({
  total: c.total,
  byStatus: { ...zeros(PR_CODES), draft: c.byStatus.not_sent ?? 0, sent_to_vendor: c.byStatus.sent ?? 0, replacement_pending: c.byStatus.replacement ?? 0, debit_note_raised: c.byStatus.debit_note ?? 0, closed: c.byStatus.closed ?? 0, cancelled: c.byStatus.cancelled ?? 0 },
});
export const oldDebitNoteCounts = (c: TabCounts) => ({ total: c.total, byStatus: { ...zeros(DN_CODES), accepted: c.byStatus.unsettled ?? 0, disputed: c.byStatus.disputed ?? 0, settled: c.byStatus.settled ?? 0, cancelled: c.byStatus.cancelled ?? 0 } });
export const emptyPage = (page: number, limit: number) => ({ data: [], pagination: { total: 0, page, limit, totalPages: 0, hasNextPage: false, hasPrevPage: page > 1 } });

// ------------------------------------------------------------------------------------------------ GRN
/** A GRN line's factor: stock units per unit of its PO line (Sheets per Ream; 1 for the same unit) */
export const factorOf = (l: { quantity: number; receivedStock: number }) => (l.quantity > 0 ? l.receivedStock / l.quantity : 1);

export interface GrnExtras {
  po: Po;
  itemTypes: Map<string, string>;
  /** What each paper was ordered as: its quality, GSM and size */
  specs?: Map<string, string>;
  people: Map<string, PersonRef>;
  supplier: SupplierRef | null;
  location: { code: string | null };
  /** The history of the return its QC made (the retest results for the after-QC story) */
  prHistory?: HistoryRow[];
  /** The gate entry the goods came in by (its driver, transporter, supplier invoice, packages), null: none */
  gate?: { id: string; number: string; status: string; transporterName: string | null; driverName: string | null; supplierInvoiceNo: string | null; supplierInvoiceDate: string | null; packages: number | null } | null;
  /** The return its QC made (null: nothing rejected) */
  pr: Pr | null;
  /** The PO lines' value per stock unit in stock (landed), for the stock value */
  landed: Map<string, number> | null;
  createdAt: Date | string | null;
  updatedAt: Date | string | null;
  /** When the QC (and so the posting) was recorded */
  qcAt: Date | string | null;
  /** Why it was cancelled (its change history) */
  cancelReason: string | null;
}

const qcStatusOf = (accepted: number, rejected: number) => (rejected <= 0 ? 'passed' : accepted > 0 ? 'partial' : 'failed');

/** The lines in the PO's unit with their QC result (accepted = received until the QC, as the current app) */
/** What the challan says of a PO line's goods, in the stock unit (sheets), over all its pallets */
const challanSheetsOf = (grn: Grn, poLineId: string) => grn.lines.filter((l) => l.poLineId === poLineId)
  .reduce((t, l) => t + (l.challanQuantity === null || l.challanQuantity === l.quantity ? l.countedStock ?? l.receivedStock : Math.round(l.challanQuantity * factorOf(l))), 0);
const grnItems = (grn: Grn, x: GrnExtras) => grn.lines.map((l, i) => {
  const f = factorOf(l);
  const pl = x.po.lines.find((p) => p.id === l.poLineId);
  const fpo = pl ? pl.factor : f;
  // Back in the PO's unit to the decimals it keeps (what the screens show and take back: 129.968 Kg, never 129.967949)
  const accepted = l.qc ? l.qc.acceptedQty : l.quantity;
  const rejected = l.qc ? l.qc.rejectedQty : 0;
  // What one unit really cost: the PO line's taxable value per unit (after discounts), as the current app's rate
  const rate = pl && pl.quantity > 0 ? round4(pl.taxableAmount / pl.quantity) : 0;
  const itemType = x.itemTypes.get(l.itemId) ?? 'other';
  return {
    _id: l.id, id: l.id, poItemIndex: pl ? x.po.lines.indexOf(pl) : null, poItemId: l.poLineId, itemType, item: l.itemId, itemModel: itemType === 'paper' ? 'Paper' : 'InkAndChemical',
    itemCode: null, itemName: l.itemName, specification: x.specs?.get(l.itemId) ?? null, hsnCode: pl?.hsnCode ?? null, unit: l.uom, stockUom: l.stockUom, conversionFactor: round6(f),
    orderedQty: pl?.quantity ?? null, previousReceivedQty: pl ? pl.receivedQty : 0, pendingQty: pl ? Math.max(0, roundTo3(pl.quantity - pl.receivedQty - pl.closedShortQty)) : 0,
    receivedQty: l.quantity, acceptedQty: accepted, rejectedQty: rejected, sampleDestroyedQty: 0, rate, amount: round2(accepted * rate),
    challanQty: l.challanQuantity, varianceReason: l.varianceReason ? { code: l.varianceReason, text: l.varianceNote } : null,
    // A delivery bought by weight and counted (catch weight): the stock units its weight gives and the count, if any
    expectedStockQty: l.receivedStock, countedStockQty: l.countedStock, countDifference: l.countedStock === null ? null : round6(l.countedStock - l.receivedStock),
    // Paper in sheets, a line a pallet (owner 2027-01-01): what was counted, what the challan said, what QC took
    pallet: l.batch, countedSheets: l.countedStock ?? l.receivedStock, challanSheets: grn.lines.findIndex((o) => o.poLineId === l.poLineId) === i ? challanSheetsOf(grn, l.poLineId) : null, pallets: grn.lines.filter((o) => o.poLineId === l.poLineId).length,
    acceptedStockQty: l.qc ? l.qc.accepted : null, rejectedStockQty: l.qc ? l.qc.rejected : null, orderedStockQty: pl?.quantityStock ?? null,
    batchNumber: l.supplierBatch || null, expiryDate: l.expiryDate, storageLocation: { _id: grn.storageLocationId, fullName: grn.storageLocation, locationCode: x.location.code },
    // deliveredTo: the tooling vendor the goods went straight to, not our store
    locationName: grn.storageLocation, deliveredTo: l.deliveredTo, quarantineBatch: rejected > 0 ? `QC-${grn.number}` : null,
    qcStatus: l.qc ? qcStatusOf(accepted, rejected) : 'pending', rejectionReasonCode: l.qc?.reason ?? null, rejectionReason: l.qc?.note ?? null, qcRemarks: l.qc?.remarks ?? null,
  };
});

/** What the PO's charges and value make of the accepted goods in stock (the current app's stockValue), null before the QC */
const stockValueOf = (grn: Grn, x: GrnExtras) => {
  if (grn.status !== 'qc_done' || !x.landed) return null;
  const lines = grn.lines.filter((l) => (l.qc?.accepted ?? 0) > 0).map((l) => {
    const landed = x.landed?.get(l.poLineId) ?? 0;
    const accepted = l.qc?.accepted ?? 0;
    const value = round2(accepted * landed);
    // Counted (catch weight): the accepted goods took the count, at the same value
    const quantity = l.countedStock === null ? accepted : round6(accepted + l.countedStock - l.receivedStock);
    return { itemName: l.itemName, unit: l.stockUom, quantity, rate: round4(quantity > 0 ? value / quantity : landed), value };
  });
  return { lines, total: round2(lines.reduce((t, l) => t + l.value, 0)) };
};

/**
 * What happened to the rejected goods after QC (the current app's grnAfterQc.afterQcOf), from the return the QC made:
 * per line its parts (kept, retest, scrapped, to go back …) in the PO's unit, the story and one sentence for the notice
 */
export const afterQcOf = (grn: Grn, x: GrnExtras, all: ReturnType<typeof grnItems>) => {
  // Paper bought by weight is told in the sheets counted (owner 2027-01-01), everything else in its PO's unit
  const inSheets = (i: number) => all[i]?.itemType === 'paper' && all[i].unit !== grn.lines[i].stockUom;
  const factorAt = (i: number) => (i < 0 || inSheets(i) ? 1 : factorOf(grn.lines[i]));
  const items = all.map((l, i) => {
    if (!inSheets(i)) return l;
    const accepted = l.acceptedStockQty ?? 0;
    return { ...l, unit: grn.lines[i].stockUom, receivedQty: l.countedSheets, acceptedQty: accepted > 0 ? accepted + l.countedSheets - l.expectedStockQty : 0, rejectedQty: l.rejectedStockQty ?? 0 };
  });
  if (!items.some((l) => l.rejectedQty > 0) || !x.pr) return null;
  const pr = x.pr;
  const prStatus = oldPrStatus(pr.status, pr.decision, pr.closeReason);
  const lines = items.map((line, index) => {
    if (!(line.rejectedQty > 0)) return null;
    const gl = grn.lines[index];
    const f = factorAt(index);
    const unit = line.unit;
    const mine = pr.lines.filter((p) => p.grnLineId === gl.id);
    // In the GRN line's unit (the PO line's: each return line keeps its decimals)
    const sum = (k: 'kept' | 'retestPassed' | 'retestOpen' | 'scrapped' | 'toReturn' | 'replaced' | 'debited') => roundTo(mine.reduce((t, p) => t + (p.rejected > 0 && !inSheets(index) ? (p[k] * p.rejectedQty) / p.rejected : p[k] / f), 0), mine[0]?.orderDecimals ?? 3);
    const passed = sum('retestPassed');
    const kept = sum('kept');
    const retest = sum('retestOpen');
    const scrapped = sum('scrapped');
    const toReturn = sum('toReturn');
    const replaced = sum('replaced');
    const parts: { kind: string; qty: number; text: string; open?: boolean }[] = [];
    if (passed > 0) parts.push({ kind: 'retest_passed', qty: passed, text: `${fmtQty(passed, unit)} passed retest (in stock)` });
    if (kept > 0) parts.push({ kind: 'kept', qty: kept, text: `${fmtQty(kept, unit)} kept, use as is (in stock)` });
    if (retest > 0) parts.push({ kind: 'retest', qty: retest, text: `${fmtQty(retest, unit)} waiting for retest`, open: true });
    if (scrapped > 0) parts.push({ kind: 'scrapped', qty: scrapped, text: `${fmtQty(scrapped, unit)} scrapped` });
    if (toReturn > 0) {
      let text: string;
      let open = false;
      if (pr.status === 'draft') { text = `${fmtQty(toReturn, unit)} to be returned (${pr.number} not sent yet)`; open = true; } else if (pr.status === 'sent' && !pr.decision) { text = `${fmtQty(toReturn, unit)} to be returned (${pr.number} sent, supplier to choose)`; open = true; } else {
        const day = pr.dispatchDate ? new Date(`${pr.dispatchDate}T12:00:00+05:30`).toLocaleDateString('en-GB', { day: '2-digit', month: 'short', year: 'numeric', timeZone: 'Asia/Kolkata' }) : null;
        text = `${fmtQty(toReturn, unit)} ${day ? `returned to the supplier on ${day}` : 'to go back to the supplier'}`;
        if (replaced > 0) text += `, ${fmtQty(replaced, unit)} replaced`;
        if (sum('debited') > 0) text += pr.debitNoteStatus === 'settled' ? ', debit note settled' : ', debit note raised';
        if (pr.status === 'replacement_pending') { text += ', replacement expected'; open = true; }
      }
      parts.push({ kind: 'returned', qty: toReturn, text, open });
    }
    const accounted = round6(kept + passed + retest + scrapped + toReturn);
    if (line.rejectedQty - accounted > 1e-6) parts.push({ kind: 'quarantine', qty: round6(line.rejectedQty - accounted), text: `${fmtQty(line.rejectedQty - accounted, unit)} in quarantine, waiting for review`, open: true });
    return {
      grnItemId: line._id, index, itemName: line.itemName, unit, receivedQty: line.receivedQty, acceptedAtQc: line.acceptedQty, rejectedAtQc: line.rejectedQty, parts,
      text: parts.map((p) => p.text).join(' · '), inStockQty: round6(line.acceptedQty + kept + passed), open: parts.some((p) => p.open), returns: [pr.number],
    };
  }).filter((l): l is NonNullable<typeof l> => !!l);
  const inspector = x.people.get(grn.inspection?.inspectedBy ?? '')?.name ?? '';
  const qcText = items.map((l) => `${fmtQty(l.acceptedQty, l.unit)} accepted${l.rejectedQty > 0 ? `, ${fmtQty(l.rejectedQty, l.unit)} rejected${l.rejectionReasonCode ? ` (${l.rejectionReasonCode.replace(/_/g, ' ')})` : ''}` : ''} of ${l.itemName}`).join('; ');
  const rejectedText = pr.lines.map((p) => {
    const at = grn.lines.findIndex((g) => g.id === p.grnLineId);
    return `${fmtQty(round6(p.rejected / factorAt(at)), items[at]?.unit ?? p.uom)} ${p.itemName}`;
  }).join(', ');
  const events = [
    { at: iso(x.qcAt), by: inspector, text: `QC: ${qcText}`, doc: null },
    { at: iso(x.qcAt), by: inspector, text: `${pr.number} opened for the rejected goods (${rejectedText}), held in quarantine`, doc: { id: L(pr.id), number: pr.number } },
  ];
  // The retest results recorded on its return (its history, S5b), in the GRN line's unit
  for (const h of x.prHistory ?? []) {
    for (const c of (Array.isArray(h.changes) ? h.changes : []) as { field?: string; to?: { passed?: number; failed?: number } }[]) {
      const m = /^line (\d+) retest$/.exec(String(c.field ?? ''));
      const pl = m ? pr.lines.find((l) => l.lineNo === Number(m[1])) : null;
      if (!pl) continue;
      const at = grn.lines.findIndex((g) => g.id === pl.grnLineId);
      const f = factorAt(at);
      const unit = items[at]?.unit ?? pl.uom;
      const by = x.people.get(String(h.userId ?? ''))?.name ?? '';
      if (Number(c.to?.passed) > 0) events.push({ at: iso(h.at), by, text: `Retest passed: ${fmtQty(round6(Number(c.to?.passed) / f), unit)} ${pl.itemName} moved from quarantine into stock`, doc: { id: L(pr.id), number: pr.number } });
      if (Number(c.to?.failed) > 0) events.push({ at: iso(h.at), by, text: `Retest failed: ${fmtQty(round6(Number(c.to?.failed) / f), unit)} ${pl.itemName} to be returned to the supplier`, doc: { id: L(pr.id), number: pr.number } });
    }
  }
  if (prStatus === 'closed' || prStatus === 'replacement_received') events.push({ at: iso(pr.closedAt), by: '', text: `${pr.number} closed${pr.closeReason ? `: ${pr.closeReason}` : ''}`, doc: { id: L(pr.id), number: pr.number } });
  const units = [...new Set(items.map((l) => l.unit))];
  const received = items.reduce((t, l) => t + l.receivedQty, 0);
  const inStock = round6(items.reduce((t, l) => t + l.acceptedQty, 0) + lines.reduce((t, l) => t + (l.inStockQty - l.acceptedAtQc), 0));
  const story = lines.length === 1 && items.length === 1 ? lines[0].text : lines.map((l) => `${l.itemName}: ${l.text}`).join('; ');
  const total = units.length === 1 ? ` In stock from this receipt: ${inStock.toLocaleString('en-IN', { maximumFractionDigits: 3 })} of ${fmtQty(received, units[0])}.` : '';
  // The rejected goods that entered stock after QC (kept / passed a retest), at the value they entered at
  const released = grn.lines.map((gl) => {
    const q = pr.lines.filter((p) => p.grnLineId === gl.id).reduce((t, p) => t + p.kept + p.retestPassed, 0);
    const rate = x.landed?.get(gl.poLineId) ?? 0;
    return { itemName: gl.itemName, unit: gl.stockUom, quantity: round6(q), value: round2(q * rate) };
  }).filter((l) => l.quantity > 0);
  return {
    lines, events, summary: `${story}.${total}`, open: lines.some((l) => l.open),
    releasedValue: released.length ? { lines: released, total: round2(released.reduce((t, l) => t + l.value, 0)) } : null,
  };
};

/** A GRN as the current app's GET /grn/:id answers it (populated parties, lines in the PO's unit, stockValue, afterQc) */
export const oldGrn = (grn: Grn, x: GrnExtras): Row => {
  const items = grnItems(grn, x);
  const status = oldGrnStatus(grn.status);
  const who = (id: string | null | undefined) => (id ? x.people.get(id) ?? { _id: L(id), id: L(id), name: null, userName: null } : null);
  const posted = grn.status === 'qc_done';
  const remarks = [grn.remarks, grn.status === 'cancelled' && x.cancelReason ? `Cancelled: ${x.cancelReason}` : null].filter(Boolean).join('\n') || null;
  const pr = x.pr;
  return {
    _id: L(grn.id), id: L(grn.id), grnNumber: grn.number, grnStatus: status, docstatus: status === 'cancelled' ? 2 : posted ? 1 : 0,
    purchaseOrder: { _id: L(x.po.id), poNumber: x.po.label, poStatus: oldPoStatus(x.po.status), expectedDeliveryDate: x.po.deliveryDate, supplier: x.supplier ? { _id: x.supplier._id, supplierName: x.supplier.supplierName, supplierCode: x.supplier.supplierCode } : null },
    supplier: x.supplier, supplierSnapshot: { name: grn.supplierName },
    receiptDate: grn.receiptDate, challanNumber: grn.challanNo, challanDate: grn.challanDate, vehicleNumber: grn.vehicleNo, lrNumber: grn.lrNo,
    // Not kept on the platform's GRN
    transporterName: x.gate?.transporterName ?? null, driverName: x.gate?.driverName ?? null, supplierInvoiceNo: x.gate?.supplierInvoiceNo ?? null, supplierInvoiceDate: x.gate?.supplierInvoiceDate ?? null,
    lotNumber: null, numberOfPackages: x.gate?.packages ?? 0, gateEntry: x.gate ? { _id: L(x.gate.id), gateEntryNumber: x.gate.number, entryStatus: x.gate.status } : null,
    receivingWarehouse: { _id: L(grn.storageLocationId), fullName: grn.storageLocation, locationCode: x.location.code },
    receivedBy: who(grn.createdBy), createdBy: who(grn.createdBy), qcSubmittedAt: iso(grn.sentToQcAt), qcSubmittedBy: who(grn.sentToQcBy),
    qualityCheckRequired: true, qualityCheckDone: !!grn.inspection, qualityCheckDate: grn.inspection ? iso(x.qcAt) : null, qualityCheckNotes: grn.inspection?.notes ?? null,
    qualityCheckedBy: who(grn.inspection?.inspectedBy), postedToInventory: posted, postedAt: posted ? iso(grn.postedAt ?? x.qcAt) : null, postedBy: posted ? who(grn.postedBy ?? grn.inspection?.inspectedBy) : null,
    inventoryTransactions: posted ? [grn.receiptDocId, grn.postedDocId ?? grn.inspection?.materialDocId, grn.vendorDocId].filter(Boolean).map((v) => L(v as string)) : [],
    // Delivered straight to a tooling vendor: who, which count of ours there, how many once posted
    deliveredToVendors: grn.vendors.map((v) => ({ _id: L(v.id), supplierName: v.name, kind: v.kind, quantity: v.quantity })),
    retestPending: !!pr && pr.lines.some((l) => l.retestOpen > 0),
    purchaseReturn: pr ? { _id: L(pr.id), returnNumber: pr.number, returnStatus: oldPrStatus(pr.status, pr.decision, pr.closeReason), totalAmount: pr.totalAmount, decision: pr.decision ? { type: pr.decision } : null } : null,
    items, subtotal: round2(items.reduce((t, l) => t + l.amount, 0)), totalGstAmount: 0, totalAmount: round2(items.reduce((t, l) => t + l.amount, 0)),
    remarks, attachments: [], status: 1, __v: 0, createdAt: iso(x.createdAt), updatedAt: iso(x.updatedAt),
    stockValue: stockValueOf(grn, x), afterQc: afterQcOf(grn, x, items),
  };
};

/** A GRN list row (the GRN and Quality Check lists): the platform's list row with its lines (count, quantities) */
export const oldGrnRow = (r: Row, items: Row[]): Row => ({
  _id: L(r.id as string), id: L(r.id as string), grnNumber: r.number, grnStatus: oldGrnStatus(r.status as string), docstatus: r.status === 'cancelled' ? 2 : r.status === 'qc_done' ? 1 : 0,
  purchaseOrder: { _id: L(r.poId as string), poNumber: r.poNumber }, supplier: { _id: L(r.supplierId as string), supplierName: r.supplierName }, supplierSnapshot: { name: r.supplierName },
  receiptDate: r.receiptDate, challanNumber: r.challanNo, challanDate: r.challanDate, vehicleNumber: r.vehicleNo, qcSubmittedAt: iso(r.sentToQcAt),
  qualityCheckRequired: true, postedToInventory: r.status === 'qc_done', retestPending: !!r.retestPending,
  purchaseReturn: r.returnNumber ? { returnNumber: r.returnNumber } : null, receivingWarehouse: { _id: L(r.storageLocationId as string), fullName: r.storageLocationName },
  items, createdAt: iso(r.createdAt), status: 1,
});

/** "GRN-… completed: 50 accepted added to stock; 10 rejected: purchase return PR-… created." (grn.controller postedMessage); goods
 * delivered straight to a tooling vendor: "500 accepted, delivered to Ajanta Plates" */
export const postedMessage = (grn: Row, prNumber: string | null) => {
  const items = (grn.items as { acceptedQty: number; rejectedQty: number; deliveredTo?: string | null }[]) || [];
  const acceptedBy = (to: string | null) => items.filter((i) => (i.deliveredTo ?? null) === to).reduce((s, i) => s + (i.acceptedQty || 0), 0);
  const accepted = acceptedBy(null);
  const vendors = [...new Set(items.map((i) => i.deliveredTo).filter((v): v is string => !!v))].map((name) => ({ name, quantity: acceptedBy(name) })).filter((v) => v.quantity > 0);
  const rejected = items.reduce((s, i) => s + (i.rejectedQty || 0), 0);
  const parts = vendors.map((v) => `${v.quantity.toLocaleString('en-IN')} accepted, delivered to ${v.name}`);
  if (accepted > 0) parts.push(`${accepted.toLocaleString('en-IN')} accepted added to stock`);
  if (!parts.length) parts.push('nothing added to stock');
  if (prNumber) parts.push(`${rejected.toLocaleString('en-IN')} rejected: purchase return ${prNumber} created`);
  return `${grn.grnNumber} completed: ${parts.join('; ')}.`;
};

// ------------------------------------------------------------------------------------------------ messages
/**
 * A platform refusal of a GRN or its QC in the current app's words where its tests read them (the item named, the
 * quantities in the PO's unit). `lines`: the GRN's (or PO's) lines in order with their names, units and factors
 */
export const oldGrnMessage = (message: string, ctx: {
  number?: string;
  /** decimals: the line's unit's (Master › Units) */
  lines: { itemName: string; uom: string; decimals: number; factor: number; ordered?: number; receivedStock?: number; closedShortStock?: number; receivedQty?: number; closedShortQty?: number }[];
  qc?: { accepted: number | null; rejected: number | null; received: number }[];
}): string => {
  const lineOf = (n: string) => ctx.lines[Number(n) - 1];
  let m = /^Line (\d+): only (\S+) \S+ (?:is|are) still open on \S+(?: \(with (\S+)% over-receipt allowed\))?(?: \((\S+) \S+ in (.+), not checked yet\))?$/.exec(message);
  if (m && lineOf(m[1])) {
    const l = lineOf(m[1]);
    // The platform's open figures are in the PO line's unit; what it accepted and closed short, as the PO line keeps them
    const inPo = (stock: number) => roundTo(stock / l.factor, l.decimals);
    const received = l.receivedQty ?? inPo(l.receivedStock ?? 0);
    const closedShort = l.closedShortQty ?? inPo(l.closedShortStock ?? 0);
    const parts = [`ordered ${l.ordered ?? ''}${m[3] ? ` (+${m[3]}% allowed)` : ''}`.trim(), `accepted so far ${received}`];
    if (closedShort > 0) parts.push(`closed short ${closedShort}`);
    if (m[4]) parts.push(`in other open GRNs ${Number(m[4])} (${m[5]})`);
    return `"${l.itemName}": only ${Number(m[2])} ${l.uom} can still be received (${parts.join(', ')}).`;
  }
  m = /^Line (\d+): a batch \/ lot number is required on every receipt/.exec(message);
  if (m && lineOf(m[1])) return `"${lineOf(m[1]).itemName}": a batch / lot number is required on every receipt (setting require_batch_number).`;
  m = /^(.+) is a (quarantine|scrap|\S+) location: goods are received into a store location$/.exec(message);
  if (m && ctx.lines[0]) return `"${ctx.lines[0].itemName}": ${m[1]} is a ${m[2]} bin, not a store bin. Choose a store bin for the receipt (rejected goods go to quarantine on their own when the GRN is posted).`;
  m = /^Line (\d+): accepted \(.+\) \+ rejected \(.+\) must be the .+ received$/.exec(message);
  if (m && lineOf(m[1]) && ctx.qc?.[Number(m[1]) - 1]) {
    const q = ctx.qc[Number(m[1]) - 1];
    return `"${lineOf(m[1]).itemName}": accepted (${q.accepted ?? round6(q.received - (q.rejected ?? 0))}) + rejected (${q.rejected ?? round6(q.received - (q.accepted ?? 0))}) must equal received (${q.received})`;
  }
  m = /^Line (\d+): choose the rejection reason/.exec(message);
  if (m && lineOf(m[1])) return `"${lineOf(m[1]).itemName}": choose the rejection reason`;
  m = /^Line (\d+): describe the rejection reason$/.exec(message);
  if (m && lineOf(m[1])) return `"${lineOf(m[1]).itemName}": describe the rejection reason`;
  m = /^You received (\S+): recording its QC needs the right grn_qc_own/.exec(message);
  if (m) return `You received ${m[1]}: only a role with 'QC own receipt' may record its quality check (the receiver is not the inspector). Ask a QC inspector, or log in as one.`;
  return message;
};

// ------------------------------------------------------------------------------------------------ purchase return
export interface ReturnExtras {
  grn: Grn | null;
  po: Po | null;
  dn: Dn | null;
  reorderMr: { id: string; number: string | null; status: string } | null;
  people: Map<string, PersonRef>;
  supplier: SupplierRef | null;
  itemTypes: Map<string, string>;
  /** What a debit note raised now would carry for the PO's freight and charges (platform debitNoteCharges) */
  charges: { amount: number; gstPercent: number } | null;
  /** The supplier's discounts on its goods kept, each a debit note */
  discounts?: { id: string; number: string; status: string; totalAmount: number }[];
  /** Its history (the review and retest steps for reviewLog, S5b) */
  history?: HistoryRow[];
}

/**
 * The review of the rejected goods, step by step (the current app's reviewLog), from the return's history: each
 * review's keep / retest / scrap per line and each retest's passed / failed, in the GRN line's unit (S5b)
 */
export const reviewLogOf = (pr: Pr, grn: Grn | null, history: HistoryRow[], people: Map<string, PersonRef>) => {
  const factors = returnFactors(pr, grn);
  const out: Row[] = [];
  for (const h of history) {
    const by = h.userId ? (people.get(h.userId) ?? { _id: L(h.userId), id: L(h.userId), name: null, userName: null }) : null;
    for (const c of (Array.isArray(h.changes) ? h.changes : []) as { field?: string; to?: Record<string, number> }[]) {
      const m = /^line (\d+)( retest)?$/.exec(String(c.field ?? ''));
      const line = m ? pr.lines.find((l) => l.lineNo === Number(m[1])) : null;
      if (!line || !c.to || typeof c.to !== 'object') continue;
      const f = factors.get(line.id) ?? { factor: 1, unit: line.uom };
      const steps: [string, number][] = m?.[2] ? [['retest_passed', c.to.passed], ['retest_failed', c.to.failed]] : [['accepted', c.to.keep], ['retest', c.to.retest], ['scrapped', c.to.scrap]];
      for (const [action, q] of steps) {
        if (Number(q) > 0) out.push({ action, qty: round6(Number(q) / f.factor), unit: f.unit, itemName: line.itemName, itemIndex: line.lineNo - 1, note: h.reason ?? null, discount: action === 'accepted' ? Number(c.to.discount) || null : null, by, at: iso(h.at) });
      }
    }
  }
  return out;
};

/** Bought in another unit than the sheets it is counted in: Kg is said on the RFQ and the PO only, everywhere else sheets (owner 2027-01-01) */
export const countedInSheets = (stockUom: string, uom: string | null | undefined) => stockUom === 'Sheets' && uom !== 'Sheets';
/**
 * A return line's stock units per unit the screens say it in: sheets for paper, else its PO line's unit (its own ratio:
 * rejected stock ÷ quantity rejected at QC)
 */
export const returnFactors = (pr: Pr, grn: Grn | null) => new Map(pr.lines.map((l) => {
  if (countedInSheets(l.uom, l.orderUom)) return [l.id, { factor: 1, unit: l.uom, decimals: 6 }];
  const gl = grn?.lines.find((g) => g.id === l.grnLineId);
  const factor = l.rejectedQty > 0 ? l.rejected / l.rejectedQty : gl ? factorOf(gl) : 1;
  return [l.id, { factor, unit: l.orderUom ?? gl?.uom ?? l.uom, decimals: 6 }];
}));

const dnTotals = (dn: Dn) => {
  const settled = dn.status === 'settled' ? dn.totalAmount : 0;
  return { settledAmount: settled, pendingAmount: round2(dn.totalAmount - settled) };
};

/** A purchase return as the current app's GET /purchase-return/:id and /:id/full answer it */
export const oldReturn = (pr: Pr, x: ReturnExtras): Row => {
  const factors = returnFactors(pr, x.grn);
  const who = (id: string | null | undefined) => (id ? x.people.get(id) ?? { _id: L(id), id: L(id), name: null, userName: null } : null);
  const items = pr.lines.map((l) => {
    const { factor: f, unit } = factors.get(l.id) as { factor: number; unit: string };
    const sheets = countedInSheets(l.uom, l.orderUom);
    const inOrderUnit = (v: number) => (v === l.rejected ? l.rejectedQty : roundTo((v * l.rejectedQty) / l.rejected, l.orderDecimals));
    const q = (v: number) => (sheets ? round6(v) : v === l.rejected ? l.rejectedQty : roundTo(v / f, l.orderDecimals));
    // The money stays the PO's (its rate on its unit); paper's rate is said per sheet
    const rate = sheets && l.rejected > 0 ? round2((l.orderUnitValue * l.rejectedQty) / l.rejected) : l.orderUnitValue;
    const itemType = x.itemTypes.get(l.itemId) ?? 'other';
    return {
      _id: l.id, id: l.id, grnItemId: l.grnLineId, poItemId: l.poLineId, itemType, item: l.itemId, itemName: l.itemName, specification: null, hsnCode: l.hsnCode ?? null, unit,
      rejectedQty: q(l.rejected), returnQty: q(l.toReturn), keptQty: q(l.kept + l.retestPassed), retestQty: q(l.retestOpen), scrappedQty: q(l.scrapped), replacedQty: q(l.replaced),
      shortClosedQty: q(l.debited + l.scrapClosed), returnedQty: q(l.returned), excessQty: 0, rate, amount: round2(sheets && l.rejected > 0 ? inOrderUnit(l.toReturn) * l.orderUnitValue : q(l.toReturn) * rate), gstPercent: l.gstPercent,
      rejectionReasonCode: l.rejectionReason, rejectionReason: null, quarantineBatch: l.blockedBatch, locationName: l.blockedLocation, remarks: null,
    };
  });
  const status = oldPrStatus(pr.status, pr.decision, pr.closeReason);
  const replacing = pr.decision === 'replacement' || pr.decision === 'mixed';
  const dn = x.dn;
  return {
    _id: L(pr.id), id: L(pr.id), returnNumber: pr.number, returnStatus: status, docstatus: status === 'draft' ? 0 : 1, returnType: 'rejection', returnDate: iso(pr.sentAt) ?? null,
    grn: x.grn ? { _id: L(x.grn.id), grnNumber: x.grn.number, receiptDate: x.grn.receiptDate } : { _id: L(pr.grnId), grnNumber: pr.grnNumber },
    purchaseOrder: { _id: L(pr.poId), poNumber: pr.poNumber, poStatus: x.po ? oldPoStatus(x.po.status) : null }, supplier: x.supplier, supplierSnapshot: { name: pr.supplierName },
    items, isInterState: pr.isInterState, subtotal: pr.taxableAmount, cgstAmount: pr.cgstAmount, sgstAmount: pr.sgstAmount, igstAmount: pr.igstAmount, totalAmount: pr.totalAmount,
    sentToVendorAt: iso(pr.sentAt), sentToVendorBy: who(pr.sentBy), sentVia: pr.sentVia, emailStatus: pr.sentVia === 'email' ? 'sent' : 'not_sent', emailSentAt: pr.sentVia === 'email' ? iso(pr.sentAt) : null,
    emailTo: pr.sentVia === 'email' ? x.supplier?.email ?? null : null, emailCount: pr.sentVia === 'email' ? 1 : 0, emailError: null,
    decision: pr.decision ? { type: pr.decision, promisedDate: pr.promisedDate, at: iso(pr.decisionAt), by: who(pr.decisionBy), remarks: pr.decisionRemarks, via: 'staff' } : null,
    decisionHistory: [],
    replacement: replacing ? { expectedQty: round6(items.reduce((t, l) => t + l.returnQty, 0)), receivedQty: round6(items.reduce((t, l) => t + l.replacedQty, 0)), grns: [], reminderCount: 0, lastReminderAt: null, receivedAt: null } : null,
    debitNote: dn ? { _id: L(dn.id), debitNoteNumber: dn.number, debitNoteStatus: oldDnStatus(dn.status), totalAmount: dn.totalAmount, ...dnTotals(dn) } : null,
    discountNotes: (x.discounts ?? []).map((d) => ({ _id: L(d.id), debitNoteNumber: d.number, debitNoteStatus: oldDnStatus(d.status), totalAmount: d.totalAmount })),
    urgentRequisition: x.reorderMr ? { _id: L(x.reorderMr.id), requisitionNo: x.reorderMr.number, mrStatus: x.reorderMr.status } : null,
    dispatchDate: pr.dispatchDate, dispatchChallanNo: pr.dispatchChallanNo, vehicleNumber: pr.dispatchVehicleNo, lrNumber: pr.dispatchLrNo, transporterName: null,
    // A return cancelled before it was sent: what happened to its goods (kept / scrapped, as its cancel note says)
    closedAt: iso(pr.closedAt), closedBy: null, disposition: status === 'cancelled' ? CANCELLED_UNSENT.exec(pr.closeReason ?? '')?.[1] ?? null : null, dispositionRemarks: pr.closeReason, cancellationReason: null, cancelledAt: null, cancelledBy: null,
    reviewLog: x.history ? reviewLogOf(pr, x.grn, x.history, x.people) : [], supplierDispute: null, supplierViewCount: 0, supplierFirstViewedAt: null, supplierLastViewedAt: null, remarks: null, createdBy: who(pr.createdBy),
    proposedRecoveredCharges: !pr.decision && x.charges ? { freight: x.charges.amount, unloading: 0 } : { freight: 0, unloading: 0 },
    debitNotePreview: !pr.decision && x.charges ? { totalAmount: pr.totalAmount, chargesGstPercent: x.charges.gstPercent } : null,
  };
};

export const oldReturnRow = (r: Row): Row => ({
  _id: L(r.id as string), id: L(r.id as string), returnNumber: r.number, returnStatus: oldPrStatus(r.status as string, r.decision as string | null, r.closeReason as string | null),
  grn: { _id: L(r.grnId as string), grnNumber: r.grnNumber }, purchaseOrder: { _id: L(r.poId as string), poNumber: r.poNumber }, supplier: { _id: L(r.supplierId as string), supplierName: r.supplierName },
  supplierSnapshot: { name: r.supplierName }, totalAmount: r.totalAmount, decision: r.decision ? { type: r.decision, promisedDate: r.promisedDate } : null,
  debitNote: r.debitNoteId ? { _id: L(r.debitNoteId as string), debitNoteNumber: r.debitNoteNumber } : null, returnDate: iso(r.sentAt), createdAt: iso(r.createdAt), items: [], status: 1,
});

// ------------------------------------------------------------------------------------------------ debit note
/** A debit note as the current app's GET /debit-note/:id answers it; goods lines in the GRN line's unit */
/** A debit note's re-order chain (the side panel's Re-order MR / RFQ / PO / GRN), in the current app's shape */
export interface DnReplacement { requisition: Row; rfqs: Row[]; purchaseOrders: Row[]; grns: Row[] }

export const oldDebitNote = (dn: Dn, x: { pr: Pr | null; grn: Grn | null; people: Map<string, PersonRef>; replacement?: DnReplacement | null }): Row => {
  const factors = x.pr ? returnFactors(x.pr, x.grn) : new Map();
  const who = (id: string | null | undefined) => (id ? x.people.get(id) ?? { _id: L(id), id: L(id), name: null, userName: null } : null);
  const s = (dn.supplierSnapshot || {}) as Record<string, string | null>;
  const items = dn.lines.map((l) => {
    const fu = l.returnLineId ? factors.get(l.returnLineId) : null;
    // A goods line in the PO's unit as it is; an older one in stock units, by its return line's factor
    const sheets = l.kind === 'goods' && fu?.unit === 'Sheets' && l.uom !== 'Sheets' && l.quantityStock > 0;
    const f = sheets ? l.quantity / l.quantityStock : l.kind === 'goods' && fu && l.uom !== fu.unit ? fu.factor : 1;
    const quantity = round6(l.quantity / f);
    return {
      _id: l.id, id: l.id, kind: l.kind, description: l.itemName, item: l.itemId, quantity, unit: l.kind === 'goods' ? fu?.unit ?? l.uom : l.kind === 'discount' ? l.uom : 'Lot', rate: sheets ? round2(l.unitValue * f) : round4(l.unitValue * f),
      amount: l.taxableAmount, gstPercent: l.gstPercent, cgstAmount: l.cgstAmount, sgstAmount: l.sgstAmount, igstAmount: l.igstAmount, totalAmount: l.amount, hsnCode: l.hsnCode ?? null,
    };
  });
  const status = oldDnStatus(dn.status);
  const settled = dn.status === 'settled';
  return {
    _id: L(dn.id), id: L(dn.id), debitNoteNumber: dn.number, debitNoteStatus: status, docstatus: 1, debitNoteType: dn.isDiscount ? 'discount' : 'rejection', debitNoteDate: null,
    purchaseReturn: x.pr ? { _id: L(x.pr.id), returnNumber: x.pr.number, returnStatus: oldPrStatus(x.pr.status, x.pr.decision, (x.pr as { closeReason?: string | null }).closeReason) } : { _id: L(dn.returnId) },
    purchaseOrder: { _id: L(dn.poId), poNumber: x.pr?.poNumber ?? null }, grn: x.grn ? { _id: L(x.grn.id), grnNumber: x.grn.number } : null,
    supplier: { _id: L(dn.supplierId), supplierName: s.name ?? null, email: s.email ?? null, gstNo: s.gstin ?? null, phoneNo: s.phone ?? null },
    supplierSnapshot: { name: s.name ?? null, gstNo: s.gstin ?? null, email: s.email ?? null, phoneNo: s.phone ?? null, city: s.city ?? null, address: s.address ?? null },
    items, isInterState: dn.isInterState, subtotal: dn.taxableAmount, cgstAmount: dn.cgstAmount, sgstAmount: dn.sgstAmount, igstAmount: dn.igstAmount, totalAmount: dn.totalAmount,
    goodsAmount: dn.goodsAmount, chargesAmount: dn.chargesAmount, chargesLeftOut: dn.chargesLeftOut, charges: dn.charges,
    settledAmount: settled ? dn.totalAmount : 0, pendingAmount: settled ? 0 : dn.totalAmount, settledDate: iso(dn.settledAt), settledBy: who(dn.settledBy), settledAgainst: dn.settlementReference,
    settlementRemarks: dn.settlementRemarks,
    settlementHistory: settled ? [{ amount: dn.totalAmount, settledAgainst: dn.settlementReference, remarks: dn.settlementRemarks, at: iso(dn.settledAt), by: who(dn.settledBy) }] : [],
    replacement: x.replacement ?? null, bankDetails: null, dueDate: null, remarks: null, sentToVendorAt: null, sentToVendorBy: null, vendorAcknowledgedAt: null,
    createdBy: who(dn.createdBy), cancellationReason: null, cancelledAt: null, cancelledBy: null, status: 1,
  };
};

export const oldDebitNoteRow = (r: Row): Row => ({
  _id: L(r.id as string), id: L(r.id as string), debitNoteNumber: r.number, debitNoteStatus: oldDnStatus(r.status as string), debitNoteDate: r.createdOn,
  purchaseReturn: { _id: L(r.returnId as string), returnNumber: r.returnNumber }, purchaseOrder: { _id: L(r.poId as string), poNumber: r.poNumber },
  supplier: { _id: L(r.supplierId as string), supplierName: r.supplierName }, totalAmount: r.totalAmount, settledAmount: r.settledAmount, settledAgainst: r.settlementReference,
  createdAt: iso(r.createdAt), status: 1,
});

// ------------------------------------------------------------------------------------------------ activity
export interface HistoryRow { action: string; changes: unknown; reason: string | null; userId: string | null; at: Date | string }
type Change = { field?: string; from?: unknown; to?: unknown };

/**
 * The fields whose change the current app lists as its own small entry ("changed the value of vehicle", with from and
 * to: activity.service fieldChanges), by the platform's field names, in its words
 */
const FIELD_LABELS: Partial<Record<'grn' | 'pr' | 'debitNote' | 'gateEntry' | 'issue', Record<string, string>>> = {
  gateEntry: {
    gateInAt: 'gate-in time', vehicleNo: 'vehicle', driverName: 'driver', driverPhone: 'driver phone', transporterName: 'transporter',
    lrNo: 'LR number', challanNo: 'challan number', challanDate: 'challan date', supplierInvoiceNo: 'supplier invoice',
    supplierInvoiceDate: 'supplier invoice date', packages: 'packages', lines: 'challan lines', remarks: 'remarks',
  },
};
const shown = (v: unknown) => (v === null || v === undefined || v === '' ? null : typeof v === 'object' ? null : String(v));

/** The words of one change-history row of a receiving document, as the current app's activity timeline says it */
const sayRow = (docType: 'grn' | 'pr' | 'debitNote' | 'gateEntry' | 'issue', h: HistoryRow, doc: { grn?: Row | null; pr?: Pr | null }): { type: string; text: string; comment?: string } | null => {
  const changes = (Array.isArray(h.changes) ? h.changes : []) as Change[];
  const status = changes.find((c) => c.field === 'status');
  if (h.action === 'create') {
    return { type: 'created', text: docType === 'pr' ? 'created this from the quality check' : docType === 'debitNote' ? 'raised this from the purchase return' : 'created this' };
  }
  const comment = h.reason || undefined;
  if (status && (h.action === 'transition' || h.action === 'cancel')) {
    const to = String(status.to);
    if (to === 'cancelled') return { type: 'cancelled', text: 'Cancelled', comment };
    // A material issue slip, in the current app's words (activity.service MaterialIssue)
    if (docType === 'issue') {
      if (to === 'issued') return { type: 'approved', text: 'issued the material', comment };
      if (to === 'partially_returned') return { type: 'received', text: 'recorded a return of part of the material', comment };
      if (to === 'returned') return { type: 'received', text: 'recorded the return of all the material', comment };
    }
    if (docType === 'grn') {
      if (to === 'sent_to_qc' && !String(status.from ?? '').startsWith('qc_')) return { type: 'submitted', text: 'submitted this for quality check' };
      const items = ((doc.grn?.items as { acceptedQty: number; rejectedQty: number }[]) || []);
      const accepted = items.reduce((t, l) => t + l.acceptedQty, 0);
      const rejected = items.reduce((t, l) => t + l.rejectedQty, 0);
      // The current app's words (activity.service grn): passed when nothing was rejected, completed with both counts
      // when part was, failed when it all was
      if (to === 'qc_passed') {
        return { type: 'approved', text: rejected > 0 ? `completed the quality check: ${accepted} accepted, ${rejected} rejected` : 'passed the quality check', comment: (doc.grn?.qualityCheckNotes as string) || undefined };
      }
      if (to === 'qc_failed') return { type: 'rejected', text: `failed the quality check: ${rejected} rejected`, comment: (doc.grn?.qualityCheckNotes as string) || undefined };
      if (to === 'sent_to_qc' && status.from && String(status.from).startsWith('qc_')) return { type: 'updated', text: 'reset the quality check', comment };
      if (to === 'qc_done' && String(status.from) !== 'sent_to_qc') {
        return { type: 'approved', text: rejected > 0 ? 'posted this: accepted goods to stock, rejected goods to quarantine' : 'posted this to stock' };
      }
      if (to === 'qc_done') {
        // The platform posts at the QC: one step says both
        return rejected > 0
          ? { type: 'approved', text: `completed the quality check: ${accepted} accepted, ${rejected} rejected; posted this: accepted goods to stock, rejected goods to quarantine`, comment: (doc.grn?.qualityCheckNotes as string) || undefined }
          : { type: 'approved', text: 'passed the quality check; posted this to stock', comment: (doc.grn?.qualityCheckNotes as string) || undefined };
      }
    }
    if (docType === 'pr') {
      if (to === 'sent') return doc.pr?.sentVia === 'manual' ? { type: 'link', text: 'marked this as sent', comment } : { type: 'email', text: 'emailed the return to the supplier', comment };
      if (to === 'replacement_pending') return { type: 'decision', text: "recorded the supplier's choice: replacement", comment };
      if (to === 'debit_note_raised') return { type: 'decision', text: "recorded the supplier's choice: debit note", comment };
      if (to === 'closed') return { type: 'closed', text: 'closed this', comment };
    }
    if (docType === 'debitNote' && to === 'settled') return { type: 'settled', text: 'recorded this as settled', comment };
    if (docType === 'debitNote' && to === 'disputed') return { type: 'disputed', text: 'recorded the supplier\'s dispute', comment };
    if (docType === 'debitNote' && to === 'raised' && String(status.from) === 'disputed') return { type: 'accepted', text: 'recorded that the supplier agreed after all', comment };
    if (docType === 'gateEntry') {
      if (to === 'returned') return { type: 'returned', text: 'sent the delivery back at the gate', comment };
      if (to === 'received') return { type: 'received', text: 'received this (GRN)', comment };
      if (to === 'open') return { type: 'reopened', text: 'opened this again (its GRN was cancelled)', comment };
    }
    return { type: 'status', text: `moved this to ${to.replace(/_/g, ' ')}`, comment };
  }
  if (h.action === 'update') {
    const fields = changes.map((c) => String(c.field || ''));
    if (docType === 'pr') {
      if (fields.some((f) => / retest$/.test(f))) return { type: 'retest', text: 'recorded the retest result', comment };
      if (fields.some((f) => / sent back$/.test(f))) return { type: 'goods_returned', text: 'recorded the goods sent back to the supplier', comment };
      if (fields.some((f) => /^line \d+$/.test(f))) return { type: 'reviewed', text: 'reviewed the rejected goods', comment };
    }
    if (docType === 'debitNote') return { type: 'edited', text: `set the ${fields.join(', ')}`, comment };
    return { type: 'edited', text: 'edited this', comment };
  }
  return null;
};

/** The activity timeline (newest first) in the current app's shape: { docType, docId, entries: [{ id, type, text, at, actor, comment }] } */
export const oldActivity = (docType: 'grn' | 'pr' | 'purchaseReturn' | 'debitNote' | 'gateEntry' | 'issue', docId: string, history: HistoryRow[], people: Map<string, PersonRef>, doc: { grn?: Row | null; pr?: Pr | null } = {}) => {
  const kind = docType === 'purchaseReturn' ? 'pr' : docType;
  const entries = history.map((h) => {
    const said = sayRow(kind, h, doc);
    if (!said) return null;
    const p = h.userId ? people.get(h.userId) : null;
    return { kind: 'major', workflow: said.type !== 'edited', ...said, at: iso(h.at), actor: h.userId ? { _id: L(h.userId), id: L(h.userId), name: p?.name ?? null } : null, actorName: p?.name ?? (h.userId ? null : 'System') };
  }).filter((e): e is NonNullable<typeof e> => !!e);
  // Each labelled field an edit changed, as its own small entry with its old and new value (the current app's)
  const labels = FIELD_LABELS[kind] ?? {};
  for (const h of history.filter((x) => x.action === 'update')) {
    const p = h.userId ? people.get(h.userId) : null;
    for (const c of (Array.isArray(h.changes) ? h.changes : []) as Change[]) {
      const label = labels[String(c.field ?? '')];
      if (!label || JSON.stringify(c.from ?? null) === JSON.stringify(c.to ?? null)) continue;
      entries.push({
        kind: 'minor', workflow: false, type: 'field_change', text: `changed the value of ${label}`,
        change: { field: c.field, label, from: shown(c.from), to: shown(c.to) },
        at: iso(h.at), actor: h.userId ? { _id: L(h.userId), id: L(h.userId), name: p?.name ?? null } : null, actorName: p?.name ?? null,
      } as unknown as (typeof entries)[number]);
    }
  }
  entries.sort((a, b) => new Date(String(b.at)).getTime() - new Date(String(a.at)).getTime());
  return { docType, docId: L(docId), entries: entries.map((e, i) => ({ id: `${docType}-${i}`, ...e })) };
};
