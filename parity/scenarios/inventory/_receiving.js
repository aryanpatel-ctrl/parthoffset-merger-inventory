/**
 * Shared receiving steps (GRN → QC → purchase return → debit note) of the current app, through the API as the GRN,
 * QC and Purchase Return screens call it. Quantities in the PO's unit (Ream of 500 Sheets) where the screens take
 * them; stock in Sheets.
 *
 * The PO: the job MR's paper (2,000 Sheets) bought through the review from the local supplier (Gujarat, CGST + SGST):
 * 4 Ream at 2,000 a Ream (12% GST) with 400 freight on the quotation, completed and sent (manual). Landed cost of a
 * Sheet: (8,000 + 400) ÷ 2,000 = 4.2 (GST claimed back).
 */
import { idOf, rowsOf } from '../../lib/client.js';
import {
  PAPER, SHEETS_PER_REAM, answer, day, mrSentForRfq, sentRfq, paperRfqLine, quoteOk, sendForReview, csPath, poPath, completeAndSend, planLine,
} from './_setup.js';

export const r3 = (v) => Math.round((Number(v) + Number.EPSILON) * 1000) / 1000;
const r2 = (v) => Math.round((Number(v) + Number.EPSILON) * 100) / 100;

/** MR sent for RFQ → 4 Ream RFQ to the local and outside suppliers → quotes (local with 400 freight) → review → PO sent */
export const paperPoSent = async (t, m) => {
  const { local, outside } = m.suppliers;
  const mr = await mrSentForRfq(t, m);
  const rfq = await sentRfq(t, mr, [paperRfqLine(m, mr, 4)], [local, outside]);
  const quote = await quoteOk(t, rfq, local, [{ itemName: PAPER, quotedQty: 4, unit: 'Ream', rate: 2000, gstPercent: 12, deliveryDays: 3 }], { freightCharges: 400 });
  await quoteOk(t, rfq, outside, [{ itemName: PAPER, quotedQty: 4, unit: 'Ream', rate: 2100, gstPercent: 12, deliveryDays: 5 }]);
  const cs = await sendForReview(t, rfq);
  await t.approver.ok.post(`${csPath(cs)}/select`, { quoteId: idOf(quote), selectionReason: 'lowest landed cost' });
  const sent = await t.approver.ok.post(`${csPath(cs)}/send-for-po`);
  const po = await completeAndSend(t, sent.purchaseOrders[0]);
  return { mr, po };
};

/** The PO's paper line as the PO page shows it (Ream) and its status */
export const poLineFacts = async (t, po) => {
  const p = await t.api.ok.get(poPath(po));
  const l = p.items[0];
  return { status: p.poStatus, onHold: !!p.hold?.active, ordered: l.quantity, received: r3(l.receivedQty || 0), closedShort: r3(l.shortClosedQty || 0), pending: r3(l.pendingQty ?? 0) };
};

/**
 * The paper in stock (Sheets): usable in the store, in quarantine (rejected), in quality inspection (the current app
 * puts nothing in stock before the QC is complete: 0), and the value of all of it
 */
export const paperStockFacts = async (t, m) => {
  const filter = encodeURIComponent(JSON.stringify({ itemName: PAPER }));
  const rows = rowsOf(await t.api.ok.get(`/inventory/stock?filter=${filter}&limit=200`)).filter((r) => r.status === undefined || r.status === 1);
  const sum = (f) => r3(rows.filter(f).reduce((s, r) => s + Number(r.quantity || 0), 0));
  const store = idOf(m.store);
  return {
    usable: sum((r) => idOf(r.location) === store),
    quarantine: sum((r) => idOf(r.location) !== store),
    inQc: 0,
    value: r2(rows.reduce((s, r) => s + Number(r.value || 0), 0)),
  };
};

export const grnPath = (grn) => `/inventory/grn/${idOf(grn)}`;
let challans = 0;
/** A GRN (draft) on the PO's paper line: quantity in Ream, the store, the supplier's batch, its own challan */
export const grnBody = (m, po, quantity, { batch = 'MILL-B1', challanQty, varianceReason, receiptDate = day(0) } = {}) => {
  challans += 1;
  return {
    purchaseOrder: idOf(po), receiptDate, challanNumber: `CH-${challans}`,
    items: [{
      poItemIndex: 0, receivedQty: quantity, storageLocation: idOf(m.store), batchNumber: batch,
      ...(challanQty !== undefined ? { challanQty } : {}), ...(varianceReason ? { varianceReason: { code: varianceReason, text: '' } } : {}),
    }],
  };
};
export const makeGrn = (t, m, po, quantity, opts) => t.api.post('/inventory/grn', grnBody(m, po, quantity, opts));
export const grnOk = async (t, m, po, quantity, opts) => {
  const res = await makeGrn(t, m, po, quantity, opts);
  if (res.status >= 400) throw new Error(`GRN → ${res.status}: ${res.body?.message}`);
  return res.body.data;
};
export const sendToQc = (t, grn) => t.api.post(`${grnPath(grn)}/submit-qc`);
/** The QC result (approver: not the receiver), in Ream */
export const recordQc = (t, grn, accepted, rejected) => t.approver.post(`${grnPath(grn)}/complete-qc`, {
  items: [{ itemIndex: 0, acceptedQty: accepted, rejectedQty: rejected, ...(rejected ? { rejectionReasonCode: 'physical_damage' } : {}) }],
});
export const cancelGrn = (t, grn, reason) => t.api.post(`${grnPath(grn)}/cancel`, { reason });
/** A GRN checked but not posted (its PO was on hold at the QC) posted now */
export const postIfChecked = async (t, grn) => {
  const g = await t.api.ok.get(grnPath(grn));
  if (g.grnStatus === 'qc_passed' || g.grnStatus === 'qc_failed') return t.api.post(`${grnPath(grn)}/post`);
  return null;
};

export const grnFacts = async (t, grn) => {
  const g = await t.api.ok.get(grnPath(grn));
  const l = g.items[0];
  // The QC result once it is recorded (a GRN not yet checked shows its whole quantity as accepted)
  const checked = ['qc_passed', 'qc_failed', 'posted'].includes(g.grnStatus);
  return {
    status: g.grnStatus,
    line: {
      quantity: l.receivedQty, unit: l.unit, challan: l.challanQty ?? null, variance: l.varianceReason?.code || null, batch: l.batchNumber || null,
      accepted: checked ? l.acceptedQty : null, rejected: checked ? l.rejectedQty : null,
    },
  };
};
export const returnOfGrn = async (t, grn) => {
  const g = await t.api.ok.get(grnPath(grn));
  return g.purchaseReturn ? idOf(g.purchaseReturn) : null;
};

// ------------------------------------------------------------------------------------------------ purchase returns
export const prPath = (pr) => `/inventory/purchase-return/${idOf(pr)}`;

/** A return as the Purchase Return page shows it: status, decision, money, per line its parts (Ream) */
export const returnFacts = async (t, pr) => {
  const p = await t.api.ok.get(prPath(pr));
  return {
    status: p.returnStatus, decision: p.decision?.type || null, dispatched: !!p.dispatchDate,
    lines: (p.items || []).map((l) => ({
      rejected: r3(l.rejectedQty), kept: r3(l.keptQty || 0), retest: r3(l.retestQty || 0), scrapped: r3(l.scrappedQty || 0), toReturn: r3(l.returnQty), replaced: r3(l.replacedQty || 0),
    })),
    taxable: p.subtotal ?? null, gst: r2((p.cgstAmount || 0) + (p.sgstAmount || 0) + (p.igstAmount || 0)), total: p.totalAmount ?? null,
  };
};
const lineIdOf = async (t, pr) => idOf((await t.api.ok.get(prPath(pr))).items[0]._id);
/** The manager's review (approver: purchaseReturn_resolve), in Ream: { keep, retest, scrap } */
export const reviewReturn = async (t, pr, part, note = 'checked by the store manager') => t.approver.post(`${prPath(pr)}/review`, { note, lines: [{ lineId: await lineIdOf(t, pr), ...part }] });
/** The retest result by Quality Check (approver), in Ream */
export const retestReturn = async (t, pr, passed, failed) => t.approver.post(`${prPath(pr)}/retest-result`, { note: 'retested', lines: [{ lineId: await lineIdOf(t, pr), passed, failed }] });
export const sendReturn = (t, pr) => t.api.post(`${prPath(pr)}/send-to-vendor`, { sendVia: 'manual' });
/** The supplier's decision recorded by staff: replacement (promised in 5 days) or debit note; a split per line */
export const decideReturn = async (t, pr, decision, split = null) => {
  if (split) return t.approver.post(`${prPath(pr)}/decision`, { lines: [{ lineId: await lineIdOf(t, pr), ...split }] });
  return t.approver.post(`${prPath(pr)}/decision`, decision === 'replacement' ? { type: 'replacement', promisedDate: day(5) } : { type: 'debit_note' });
};
export const dispatchReturn = (t, pr) => t.api.post(`${prPath(pr)}/goods-returned`, { dispatchChallanNo: 'DC-1' });

/** The debit note a return raised, as the Debit Note page shows it */
export const debitNoteFacts = async (t, pr) => {
  const p = await t.api.ok.get(prPath(pr));
  if (!p.debitNote) return null;
  const dn = await t.api.ok.get(`/inventory/debit-note/${idOf(p.debitNote)}`);
  return {
    status: dn.debitNoteStatus, lines: (dn.items || []).map((l) => ({ qty: r3(l.quantity), unit: l.unit, rate: l.rate })),
    taxable: dn.subtotal, gst: r2((dn.cgstAmount || 0) + (dn.sgstAmount || 0) + (dn.igstAmount || 0)), total: dn.totalAmount,
  };
};
export const settleDebitNote = async (t, pr) => {
  const p = await t.api.ok.get(prPath(pr));
  const dn = await t.api.ok.get(`/inventory/debit-note/${idOf(p.debitNote)}`);
  return t.api.post(`/inventory/debit-note/${idOf(p.debitNote)}/settle`, { settledAmount: dn.totalAmount, settledAgainst: 'next bill', settlementRemarks: 'adjusted' });
};

/** The re-order MR a debit note raised (current app: the return's urgent requisition): status, lines, for the job */
export const reorderFacts = async (t, pr, mr) => {
  const p = await t.api.ok.get(prPath(pr));
  if (!p.urgentRequisition) return null;
  const r = await t.api.ok.get(`/inventory/material-requisition/${idOf(p.urgentRequisition)}`);
  return {
    status: r.mrStatus, sameJob: idOf(r.jobCard?._id || r.jobCard || '') === idOf(mr.jobCard?._id || mr.jobCard || ''),
    lines: (r.items || []).map((l) => ({ item: l.itemName, qty: r3(l.quantity), unit: l.unit })),
  };
};

/** The job MR's paper as the MR page shows it now */
export const mrPaperFacts = async (t, mr) => {
  const p = await planLine(t, mr, PAPER);
  return { available: p.available, reserved: p.reserved, need: p.need, onOrder: p.onOrder, toBuy: p.toBuy };
};

export { PAPER, SHEETS_PER_REAM, answer, day };
