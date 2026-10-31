/**
 * The receiving steps (GRN → QC → purchase return → debit note) on the NEW PLATFORM, through its own API
 * (/admin/grns, /admin/purchase-returns, /admin/debit-notes, /admin/stock/balances). Same steps, PO and fact shapes as
 * scenarios/inventory/_receiving.js.
 *
 * How the platform's answers are put in the current app's shapes (names and units only):
 *   - GRN, QC, review, retest, decision and debit-note quantities: the platform takes and keeps them in stock units
 *     (Sheets), the current app's screens in the PO's unit (Ream of 500 Sheets): converted at the PO line's factor
 *   - GRN status: sent_to_qc → pending_qc, qc_done → posted (the current app posts at the QC); PO status: sent →
 *     sent_to_vendor, received with a line closed short → closed (the current app's settled status: closed when
 *     something was closed short, else received); return status: sent → sent_to_vendor; a replacement return closed →
 *     replacement_received (the current app's closed state of a replaced return); a return decided both ways (split)
 *     → its decision 'mixed'; a debit note raised → accepted (the current app accepts the one a decision raises at
 *     once)
 *   - stock: unrestricted at the store = usable; blocked (anywhere) = quarantine; quality inspection stock = inQc (the
 *     platform posts a delivery into quality inspection when it is sent to QC; the current app posts nothing before
 *     the QC); value = the value of all of it
 *   - a return line's "kept" = kept + passed the retest (the current app adds a passed retest to kept)
 *   - the quarantine location: the current app makes its quarantine bin by itself; here it is made with the masters
 *   - a debit note's line rate per Ream (the platform keeps the value per Sheet); a re-order MR's line in Ream (the
 *     current app's re-order MR asks in the PO's unit; the platform's MR lines are in stock units)
 */
import { idOf } from '../../lib/client.js';
import {
  PAPER, SHEETS_PER_REAM, answer, day, mrSentForRfq, sentRfq, paperRfqLine, quoteOk, sendForReview, choose, csPath, poPath, completeAndSend, planLine,
} from './_setup.js';

export const r3 = (v) => Math.round((Number(v) + Number.EPSILON) * 1000) / 1000;
const r2 = (v) => Math.round((Number(v) + Number.EPSILON) * 100) / 100;
const reams = (sheets) => r3(Number(sheets) / SHEETS_PER_REAM);
const sheets = (ream) => Math.round(Number(ream) * SHEETS_PER_REAM * 1000) / 1000;

const PO_STATUS = { sent: 'sent_to_vendor' };
const GRN_STATUS = { sent_to_qc: 'pending_qc', qc_done: 'posted' };
const PR_STATUS = { sent: 'sent_to_vendor' };

/** The plant's quarantine location (the current app makes its own quarantine bin the first time goods are rejected) */
export const withQuarantine = async (t, m) => ({
  ...m, quarantine: await t.api.ok.post('/org/storage-locations', { plantId: t.session.org.plantId, code: 'PAR-Q1', name: 'Parity Quarantine', kind: 'quarantine' }),
});

/** MR sent for RFQ → 4 Ream RFQ to the local and outside suppliers → quotes (local with 400 freight) → review → PO sent */
export const paperPoSent = async (t, m) => {
  const { local, outside } = m.suppliers;
  const mr = await mrSentForRfq(t, m);
  const rfq = await sentRfq(t, mr, [paperRfqLine(m, mr, 4)], [local, outside]);
  await quoteOk(t, rfq, local, [{ itemName: PAPER, quotedQty: 4, unit: 'Ream', rate: 2000, gstPercent: 12, deliveryDays: 3 }], { freightCharges: 400 });
  await quoteOk(t, rfq, outside, [{ itemName: PAPER, quotedQty: 4, unit: 'Ream', rate: 2100, gstPercent: 12, deliveryDays: 5 }]);
  const cs = await sendForReview(t, rfq);
  const chosen = await choose(t, cs, { supplier: local, remark: 'lowest landed cost' });
  if (chosen.status >= 400) throw new Error(`award → ${chosen.status}: ${chosen.body?.message}`);
  const sent = await t.approver.ok.post(`${csPath(cs)}/send-for-po`);
  const po = await completeAndSend(t, sent.poIds[0]);
  return { mr, po };
};

/** The PO's paper line as the PO page shows it (Ream) and its status */
export const poLineFacts = async (t, po) => {
  const p = await t.api.ok.get(poPath(po));
  const l = p.lines[0];
  const f = l.quantityStock / l.quantity;
  return {
    status: p.status === 'received' && p.lines.some((x) => x.closedShortStock > 0) ? 'closed' : (PO_STATUS[p.status] || p.status), onHold: !!p.onHold, ordered: l.quantity, received: r3(l.receivedStock / f), closedShort: r3(l.closedShortStock / f),
    pending: r3(Math.max(0, l.quantityStock - l.receivedStock - l.closedShortStock) / f),
  };
};

/** The paper in stock (Sheets): usable at the store, blocked (quarantine), in quality inspection, and the value of all */
export const paperStockFacts = async (t, m) => {
  const rows = await t.api.ok.get(`/stock/balances?itemId=${m.paper.id}`);
  const sum = (f) => r3(rows.filter(f).reduce((s, r) => s + r.quantity, 0));
  return {
    usable: sum((r) => r.stockType === 'unrestricted' && r.storageLocationId === m.store.id),
    quarantine: sum((r) => r.stockType === 'blocked'),
    inQc: sum((r) => r.stockType === 'quality'),
    value: r2(rows.reduce((s, r) => s + r.value, 0)),
  };
};

export const grnPath = (grn) => `/grns/${idOf(grn.id || grn)}`;
let challans = 0;
/** A GRN (draft) on the PO's paper line: quantity in Ream, the store, the supplier's batch, its own challan */
export const grnBody = (m, po, quantity, { batch = 'MILL-B1', challanQty, varianceReason, receiptDate = day(0) } = {}) => {
  challans += 1;
  return {
    poId: po.id, storageLocationId: m.store.id, receiptDate, challanNo: `CH-${challans}`,
    lines: [{ poLineId: po.lines[0].id, quantity, batch, ...(challanQty !== undefined ? { challanQuantity: challanQty } : {}), ...(varianceReason ? { varianceReason } : {}) }],
  };
};
export const makeGrn = (t, m, po, quantity, opts) => t.api.post('/grns', grnBody(m, po, quantity, opts));
export const grnOk = async (t, m, po, quantity, opts) => {
  const res = await makeGrn(t, m, po, quantity, opts);
  if (res.status >= 400) throw new Error(`GRN → ${res.status}: ${res.body?.message}`);
  return res.body.data;
};
export const sendToQc = (t, grn) => t.api.post(`${grnPath(grn)}/send-to-qc`);
/** The QC result (approver: not the receiver), given in Ream as the current app's screen, recorded in Sheets */
export const recordQc = async (t, grn, accepted, rejected) => {
  const g = await t.api.ok.get(grnPath(grn));
  return t.approver.post(`${grnPath(grn)}/qc`, {
    lines: [{ lineId: g.lines[0].id, accepted: sheets(accepted), rejected: sheets(rejected), ...(rejected ? { reason: 'physical_damage' } : {}) }],
  });
};
export const cancelGrn = (t, grn, reason) => t.api.post(`${grnPath(grn)}/cancel`, { reason });
/** The platform posts at the QC: nothing is waiting to be posted */
export const postIfChecked = async () => null;

export const grnFacts = async (t, grn) => {
  const g = await t.api.ok.get(grnPath(grn));
  const l = g.lines[0];
  const f = l.receivedStock / l.quantity;
  return {
    status: GRN_STATUS[g.status] || g.status,
    line: {
      quantity: l.quantity, unit: l.uom, challan: l.challanQuantity, variance: l.varianceReason, batch: l.supplierBatch || null,
      accepted: l.qc ? r3(l.qc.accepted / f) : null, rejected: l.qc ? r3(l.qc.rejected / f) : null,
    },
  };
};
/** The purchase return a GRN's QC made (its document flow), or null */
export const returnOfGrn = async (t, grn) => {
  const { flow } = await t.api.ok.get(`/documents/${idOf(grn.id || grn)}/flow`);
  return flow.find((f) => f.docType === 'PR' && f.depth === 1)?.id ?? null;
};

// ------------------------------------------------------------------------------------------------ purchase returns
export const prPath = (pr) => `/purchase-returns/${idOf(pr.id || pr)}`;

export const returnFacts = async (t, pr) => {
  const p = await t.api.ok.get(prPath(pr));
  const status = p.status === 'closed' && p.decision === 'replacement' ? 'replacement_received' : (PR_STATUS[p.status] || p.status);
  return {
    status, decision: p.decision || null, dispatched: !!p.dispatchDate,
    lines: p.lines.map((l) => ({
      rejected: reams(l.rejected), kept: reams(l.kept + l.retestPassed), retest: reams(l.retestOpen), scrapped: reams(l.scrapped), toReturn: reams(l.toReturn), replaced: reams(l.replaced),
    })),
    taxable: p.taxableAmount, gst: r2(p.cgstAmount + p.sgstAmount + p.igstAmount), total: p.totalAmount,
  };
};
const lineIdOf = async (t, pr) => (await t.api.ok.get(prPath(pr))).lines[0].id;
const inSheets = (part) => Object.fromEntries(Object.entries(part).map(([k, v]) => [k, sheets(v)]));
/** The manager's review (approver: purchaseReturn_resolve), given in Ream, recorded in Sheets */
export const reviewReturn = async (t, pr, part, note = 'checked by the store manager') => t.approver.post(`${prPath(pr)}/review`, { note, lines: [{ lineId: await lineIdOf(t, pr), ...inSheets(part) }] });
export const retestReturn = async (t, pr, passed, failed) => t.approver.post(`${prPath(pr)}/retest-result`, { note: 'retested', lines: [{ lineId: await lineIdOf(t, pr), passed: sheets(passed), failed: sheets(failed) }] });
export const sendReturn = (t, pr) => t.api.post(`${prPath(pr)}/send`, { via: 'manual' });
/** The supplier's decision recorded by staff: replacement (promised in 5 days) or debit note; split: { replacement, debitNote } in Ream */
export const decideReturn = async (t, pr, decision, split = null) => {
  if (split) return t.approver.post(`${prPath(pr)}/decision`, { lines: [{ lineId: await lineIdOf(t, pr), ...inSheets(split) }], promisedDate: day(5) });
  return t.approver.post(`${prPath(pr)}/decision`, decision === 'replacement' ? { decision: 'replacement', promisedDate: day(5) } : { decision: 'debit_note' });
};
export const dispatchReturn = (t, pr) => t.api.post(`${prPath(pr)}/dispatch`, { challanNo: 'DC-1' });

export const debitNoteFacts = async (t, pr) => {
  const p = await t.api.ok.get(prPath(pr));
  if (!p.debitNoteId) return null;
  const dn = await t.api.ok.get(`/debit-notes/${p.debitNoteId}`);
  return {
    // The goods lines (the platform's "Freight and charges on rejected goods" line, owner decision 2026-10-31, is in
    // the totals only)
    status: dn.status === 'raised' ? 'accepted' : dn.status, lines: dn.lines.filter((l) => l.kind !== 'charges').map((l) => ({ qty: reams(l.quantity), unit: 'Ream', rate: r2(l.unitValue * SHEETS_PER_REAM) })),
    taxable: dn.taxableAmount, gst: r2(dn.cgstAmount + dn.sgstAmount + dn.igstAmount), total: dn.totalAmount,
  };
};
export const settleDebitNote = async (t, pr) => {
  const p = await t.api.ok.get(prPath(pr));
  return t.api.post(`/debit-notes/${p.debitNoteId}/settle`, { reference: 'next bill', remarks: 'adjusted' });
};

/** The re-order MR the debit note raised (the return's document flow): status, lines (Sheets), for the same job */
export const reorderFacts = async (t, pr, mr) => {
  const { flow } = await t.api.ok.get(`/documents/${idOf(pr.id || pr)}/flow`);
  const made = flow.find((f) => f.docType === 'MR' && f.depth === 1);
  if (!made) return null;
  const r = await t.api.ok.get(`/material-requisitions/${made.id}`);
  return { status: r.status, sameJob: r.jobDocId === mr.jobDocId, lines: r.lines.map((l) => ({ item: l.itemName, qty: reams(l.quantity), unit: 'Ream' })) };
};

export const mrPaperFacts = async (t, mr) => {
  const p = await planLine(t, mr, PAPER);
  return { available: p.available, reserved: p.reserved, need: p.need, onOrder: p.onOrder, toBuy: p.toBuy };
};

export { PAPER, SHEETS_PER_REAM, answer, day };
