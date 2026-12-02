import { Doc, num, round } from './core';
import { isDeleted } from './context';
import type { Check, CheckCtx } from './reconcile';
import {
  ADJUSTMENT_STATUS, ADJUSTMENT_TO_ENTRY, COUNT_STATUS, DEBIT_NOTE_STATUS, deletedDraft, entryStatusOf, GRN_STATUS, MR_STATUS, PO_STATUS, RETURN_STATUS, REVIEW_STATUS, RFQ_STATUS,
} from './steps/inventory';

/**
 * The inventory documents, read from both sides: each document once with its number, its status as mapped (the same
 * rules, worked out again from the current app's own fields), the money of POs, returns and debit notes, the GRNs'
 * quantities and value, and the open quantities (what the MRs still have to buy, what the POs still have to receive).
 */
const f = (l: Doc) => (Number(l.conversionFactor) > 0 ? Number(l.conversionFactor) : 1);
const close = (a: number, b: number, d = 3) => Math.abs(round(a, d) - round(b, d)) < 10 ** -d / 2 + 1e-9;

/** The status each document should have on the platform (the move's rules, from the current app's fields) */
const expected: Record<string, { coll: string; number: string; status: (d: Doc, c: CheckCtx) => string; only?: (d: Doc) => boolean }> = {
  MR: { coll: 'materialrequisitions', number: 'requisitionNo', status: (d) => (deletedDraft(d, 'mrStatus') ? 'draft' : isDeleted(d) ? 'cancelled' : MR_STATUS[d.mrStatus]) },
  RFQ: {
    coll: 'vendorrfqs', number: 'rfqNumber', status: (d, c) => {
      if (isDeleted(d)) return 'cancelled';
      const s = RFQ_STATUS[d.rfqStatus];
      const reviewing = c.src.all('quotationreviews').some((r) => String(r.vendorRFQ) === String(d._id) && ['pending_review', 'selected'].includes(r.status) && !r.sentForPoAt && !isDeleted(r));
      return s === 'sent' && reviewing ? 'sent_for_review' : s;
    },
  },
  QT: { coll: 'vendorquotes', number: 'quoteNumber', status: (d) => (isDeleted(d) ? 'removed' : 'current') },
  QR: { coll: 'quotationreviews', number: 'csNumber', status: (d) => (isDeleted(d) ? 'cancelled' : REVIEW_STATUS[d.status] === 'pending' && d.sentForPoAt ? 'sent_for_po' : REVIEW_STATUS[d.status]) },
  PO: { coll: 'purchaseorders', number: 'poNumber', status: (d) => (deletedDraft(d, 'poStatus') ? 'draft' : isDeleted(d) ? 'cancelled' : PO_STATUS[d.poStatus]) },
  GRN: { coll: 'grns', number: 'grnNumber', status: (d) => (isDeleted(d) ? 'cancelled' : GRN_STATUS[d.grnStatus]) },
  PRET: { coll: 'purchasereturns', number: 'returnNumber', status: (d) => (isDeleted(d) ? 'closed' : d.closedAt && RETURN_STATUS[d.returnStatus] !== 'draft' ? 'closed' : RETURN_STATUS[d.returnStatus]) },
  DN: { coll: 'debitnotes', number: 'debitNoteNumber', status: (d) => DEBIT_NOTE_STATUS[d.debitNoteStatus] },
  // The adjustments: increases and decreases are Stock Entries (0232), the rest Stock Reconciliations
  ADJ: { coll: 'stockadjustments', number: 'adjustmentNumber', status: (d) => (isDeleted(d) ? 'cancelled' : ADJUSTMENT_STATUS[d.adjustmentStatus]), only: (d) => !ADJUSTMENT_TO_ENTRY[String(d.adjustmentType)] },
  STE: { coll: 'stockadjustments', number: 'adjustmentNumber', status: (d) => (isDeleted(d) ? 'cancelled' : entryStatusOf(ADJUSTMENT_STATUS[d.adjustmentStatus])), only: (d) => !!ADJUSTMENT_TO_ENTRY[String(d.adjustmentType)] },
  AUD: { coll: 'inventoryaudits', number: 'auditNumber', status: (d) => (isDeleted(d) ? 'cancelled' : COUNT_STATUS[d.auditStatus]) },
};

const money = (c: CheckCtx, what: string, pairs: [string, unknown, unknown][]) => {
  for (const [field, a, b] of pairs) {
    c.compared();
    if (!close(num(a), num(b), 2)) c.diff(`${what}: ${field}`, num(a), num(b));
  }
};

export const inventoryChecks: Check[] = [
  {
    name: 'inventory documents: each once, numbers and statuses',
    run: async (c) => {
      const rows = await c.q<{ id: string; doc_type: string; number: string | null; status: string }>(`select id, doc_type, number, status from documents where doc_type = any($1)`, [Object.keys(expected)]);
      const byId = new Map(rows.map((r) => [r.id, r]));
      for (const [docType, e] of Object.entries(expected)) {
        const docs = c.src.all(e.coll).filter((d) => !e.only || e.only(d));
        const target = rows.filter((r) => r.doc_type === docType);
        if (target.length !== docs.length) c.diff(`${docType}: documents`, docs.length, target.length);
        const numbers = new Map<string, number>();
        for (const r of target) if (r.number) numbers.set(r.number, (numbers.get(r.number) ?? 0) + 1);
        for (const d of docs) {
          c.compared();
          const r = byId.get(c.id(e.coll, d._id));
          const label = `${docType} ${d[e.number] ?? '(no number)'} (${d._id})`;
          if (!r) { c.diff(label, 'present', 'missing'); continue; }
          if ((d[e.number] ?? null) !== r.number) c.diff(`${label}: number`, d[e.number] ?? null, r.number);
          if (d[e.number] && numbers.get(d[e.number]) !== 1) c.diff(`${label}: its number on the platform`, 'once', numbers.get(d[e.number]) ?? 0);
          const want = e.status(d, c);
          if (want !== r.status) c.diff(`${label}: status (current app "${d.mrStatus ?? d.rfqStatus ?? d.poStatus ?? d.grnStatus ?? d.returnStatus ?? d.debitNoteStatus ?? d.adjustmentStatus ?? d.auditStatus ?? d.status}")`, want, r.status);
        }
      }
    },
  },
  {
    name: 'inventory money: PO, purchase return and debit note totals and GST',
    run: async (c) => {
      const pos = new Map((await c.q('select * from purchase_orders')).map((r) => [r.id, r]));
      for (const po of c.src.all('purchaseorders')) {
        const r = pos.get(c.id('purchaseorders', po._id));
        if (!r) { c.diff(`PO ${po.poNumber} (${po._id})`, 'present', 'missing'); continue; }
        money(c, `PO ${po.poNumber ?? po._id}`, [['taxable', po.taxableAmount ?? po.subtotal, r.taxable_amount], ['CGST', po.cgstAmount, r.cgst_amount], ['SGST', po.sgstAmount, r.sgst_amount], ['IGST', po.igstAmount, r.igst_amount], ['total', po.totalAmount, r.total_amount]]);
      }
      const lines = await c.q('select pl.id, pl.taxable_amount, pl.gst_amount, pl.amount from po_lines pl');
      const byLine = new Map(lines.map((r) => [r.id, r]));
      for (const po of c.src.all('purchaseorders')) (po.items ?? []).forEach((l: Doc, i: number) => {
        const r = byLine.get(c.id('purchaseorders.items', l._id ?? `${po._id}:${i}`));
        if (!r) { c.diff(`PO ${po.poNumber} line ${i + 1}`, 'present', 'missing'); return; }
        money(c, `PO ${po.poNumber ?? po._id} line ${i + 1}`, [['taxable', l.taxableAmount, r.taxable_amount], ['GST', num(l.cgstAmount) + num(l.sgstAmount) + num(l.igstAmount), r.gst_amount], ['amount', l.amount, r.amount]]);
      });
      const prs = new Map((await c.q('select * from purchase_returns')).map((r) => [r.id, r]));
      for (const pr of c.src.all('purchasereturns')) {
        const r = prs.get(c.id('purchasereturns', pr._id));
        if (!r) { c.diff(`Purchase return ${pr.returnNumber}`, 'present', 'missing'); continue; }
        money(c, `Purchase return ${pr.returnNumber}`, [['taxable', pr.subtotal, r.taxable_amount], ['CGST', pr.cgstAmount, r.cgst_amount], ['SGST', pr.sgstAmount, r.sgst_amount], ['IGST', pr.igstAmount, r.igst_amount], ['total', pr.totalAmount, r.total_amount]]);
      }
      const dns = new Map((await c.q('select * from debit_notes')).map((r) => [r.id, r]));
      const dnLines = await c.q<{ debit_note_id: string; amount: string }>('select debit_note_id, amount from debit_note_lines');
      for (const dn of c.src.all('debitnotes')) {
        const r = dns.get(c.id('debitnotes', dn._id));
        if (!r) { c.diff(`Debit note ${dn.debitNoteNumber}`, 'present', 'missing'); continue; }
        money(c, `Debit note ${dn.debitNoteNumber}`, [['taxable', dn.subtotal, r.taxable_amount], ['CGST', dn.cgstAmount, r.cgst_amount], ['SGST', dn.sgstAmount, r.sgst_amount], ['IGST', dn.igstAmount, r.igst_amount], ['total', dn.totalAmount, r.total_amount],
          ['lines', dn.totalAmount, dnLines.filter((x) => x.debit_note_id === r.id).reduce((t, x) => t + num(x.amount), 0)]]);
      }
    },
  },
  {
    name: 'GRNs: received, accepted and rejected per line, and value',
    run: async (c) => {
      const lines = new Map((await c.q(`select gl.id, gl.received_stock, gl.quantity, il.accepted_stock, il.rejected_stock, pl.rate, pl.quantity as po_qty, pl.quantity_stock as po_stock
        from grn_lines gl join po_lines pl on pl.id = gl.po_line_id left join grn_inspection_lines il on il.grn_line_id = gl.id`)).map((r) => [r.id, r]));
      for (const grn of c.src.all('grns')) {
        let value = 0;
        (grn.items ?? []).forEach((l: Doc, i: number) => {
          c.compared();
          const what = `GRN ${grn.grnNumber} line ${i + 1}`;
          const r = lines.get(c.id('grns.items', l._id ?? `${grn._id}:${i}`));
          if (!r) { c.diff(what, 'present', 'missing'); return; }
          if (!close(num(l.receivedQty) * f(l), num(r.received_stock))) c.diff(`${what}: received (stock units)`, num(l.receivedQty) * f(l), num(r.received_stock));
          if (grn.grnStatus === 'posted') {
            if (!close(num(l.acceptedQty) * f(l), num(r.accepted_stock))) c.diff(`${what}: accepted`, num(l.acceptedQty) * f(l), num(r.accepted_stock));
            if (!close(num(l.rejectedQty) * f(l), num(r.rejected_stock))) c.diff(`${what}: rejected`, num(l.rejectedQty) * f(l), num(r.rejected_stock));
            value += (num(r.accepted_stock) * num(r.po_qty) / num(r.po_stock)) * num(r.rate);
          }
        });
        if (grn.grnStatus === 'posted') { c.compared(); if (!close(value, num(grn.subtotal), 2)) c.diff(`GRN ${grn.grnNumber}: value of the accepted goods at the PO rate`, num(grn.subtotal), round(value, 2)); }
      }
    },
  },
  {
    name: 'open quantities: what MRs still have to buy, what POs still have to receive',
    run: async (c) => {
      const mrLines = new Map((await c.q(`select ml.id, ml.decision, ml.approved_qty, ml.quantity,
          coalesce((select sum(pl.quantity_stock) from po_lines pl join documents d on d.id = pl.po_id where pl.mr_line_id = ml.id and d.status <> 'cancelled'), 0) as ordered
        from mr_lines ml`)).map((r) => [r.id, r]));
      const cancelledPos = new Set(c.src.all('purchaseorders').filter((p) => p.poStatus === 'cancelled' || isDeleted(p)).map((p) => String(p._id)));
      for (const mr of c.src.all('materialrequisitions')) (mr.items ?? []).forEach((l: Doc, i: number) => {
        c.compared();
        const what = `MR ${mr.requisitionNo} line ${i + 1} (${l.itemName})`;
        const r = mrLines.get(c.id('materialrequisitions.items', l._id ?? `${mr._id}:${i}`));
        if (!r) { c.diff(what, 'present', 'missing'); return; }
        const ordered = c.src.all('purchaseorders').filter((p) => !cancelledPos.has(String(p._id))).flatMap((p) => p.items ?? []).filter((x: Doc) => String(x.mrItemId) === String(l._id)).reduce((t: number, x: Doc) => t + num(x.quantity) * f(x), 0);
        if (!close(ordered, num(r.ordered))) c.diff(`${what}: ordered on POs (stock units)`, ordered, num(r.ordered));
        // A line rejected on its own, or of an MR rejected as a whole (older MRs, no line review): nothing to buy
        const approved = l.review?.decision === 'rejected' || (mr.mrStatus === 'rejected' && !l.review?.decision) ? 0
          : l.review?.approvedQty !== undefined && l.review?.approvedQty !== null ? num(l.review.approvedQty) * f(l) : num(l.quantity) * f(l);
        const toBuy = Math.max(0, approved - ordered);
        const got = r.decision === 'rejected' ? 0 : Math.max(0, (r.approved_qty === null ? num(r.quantity) : num(r.approved_qty)) - num(r.ordered));
        if (!close(toBuy, got)) c.diff(`${what}: still to order (stock units)`, toBuy, got);
      });
      const poLines = new Map((await c.q('select id, quantity_stock, received_stock, closed_short_stock from po_lines')).map((r) => [r.id, r]));
      for (const po of c.src.all('purchaseorders')) (po.items ?? []).forEach((l: Doc, i: number) => {
        c.compared();
        const what = `PO ${po.poNumber ?? po._id} line ${i + 1} (${l.itemName})`;
        const r = poLines.get(c.id('purchaseorders.items', l._id ?? `${po._id}:${i}`));
        if (!r) { c.diff(what, 'present', 'missing'); return; }
        const open = Math.max(0, (num(l.quantity) - num(l.receivedQty) - num(l.shortClosedQty)) * f(l));
        const got = Math.max(0, num(r.quantity_stock) - num(r.received_stock) - num(r.closed_short_stock));
        if (!close(open, got)) c.diff(`${what}: still to receive (stock units)`, open, got);
      });
    },
  },
];
