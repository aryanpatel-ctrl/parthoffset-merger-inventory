import { pushTo } from '../../../common/collections';
import { legacyId } from '../../compat-ids';
import { oldCode, oldWord } from '../../compat-shapes';

/**
 * The RFQ area's mappings (pure: no database, no clock but `today` given): the platform's RFQ, quotes, quotation
 * review and change documents in the current app's shapes, codes and words (main:backend/modules/inventory/models
 * vendorRFQ / vendorQuote / quotationReview, services/activity.service.js 'rfq' and 'quotationReview'). Nothing here
 * decides anything: it renames, regroups and words what the platform answered.
 */

type Row = Record<string, unknown>;
const L = (v: string | null | undefined): string | null => (v ? (legacyId(v) as string) : null);
const r2 = (v: number) => Math.round((Number(v) || 0) * 100) / 100;

/** A day the platform keeps (YYYY-MM-DD) as the current app's Date: the end of that day in India */
export const endOfDay = (day: string | null | undefined): string | null => (day ? new Date(`${day}T23:59:59.999+05:30`).toISOString() : null);

/** ₹6,726.00 (the current app's inr) */
export const inr = (n: number) => `₹${Number(n || 0).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

/** The current Material models of a typed item (Paper / InkAndChemical): its items[].itemModel */
export const itemModelOf = (itemType: string | null | undefined) => (itemType === 'paper' ? 'Paper' : itemType === 'ink' ? 'InkAndChemical' : null);

// ------------------------------------------------------------------ statuses

export interface SupplierState { status: string; response: string }

/**
 * The current app's rfqStatus of a platform RFQ: draft / cancelled as they are; sent (and sent for review, which the
 * current app keeps underneath its review) from the answers of the suppliers still asked (rfqStatusFromResponses: no
 * quote yet sent, every one quoted or declined all_received, else partially_received); a supplier chosen on its
 * review (pending, awards made) closed; closed (its review sent for PO) po_generated
 */
export const rfqStatusOf = (status: string, suppliers: SupplierState[], reviewHasAwards = false, allOrdered = true): string => {
  if (status === 'draft' || status === 'cancelled') return status;
  // Closed (sent for PO): po_generated while every award is on a live PO; closed (awarded, not all ordered: a draft
  // deleted, a PO cancelled and its award released or re-awarded; nothing awarded: Released) otherwise (S5c)
  if (status === 'closed') return allOrdered ? 'po_generated' : 'closed';
  if (reviewHasAwards) return 'closed';
  const asked = suppliers.filter((s) => s.status === 'invited');
  const quoted = asked.filter((s) => s.response === 'quoted').length;
  if (!quoted) return 'sent';
  const answered = asked.filter((s) => s.response === 'quoted' || s.response === 'declined').length;
  return answered === asked.length ? 'all_received' : 'partially_received';
};

/** The same from a list row's counts (suppliers still asked, quotes, quotes + declines) */
export const rfqListStatusOf = (status: string, counts: { suppliers: number; quotes: number; responses: number }, reviewHasAwards = false, allOrdered = true): string => {
  if (status === 'draft' || status === 'cancelled') return status;
  if (status === 'closed') return allOrdered ? 'po_generated' : 'closed';
  if (reviewHasAwards) return 'closed';
  if (!counts.quotes) return 'sent';
  return counts.responses >= counts.suppliers ? 'all_received' : 'partially_received';
};

/** A quotation review's status in the current app's codes (QUOTATION_REVIEW_STATUS) */
export const csStatusOf = (status: string, hasAwards: boolean, toOrder = false): string => {
  if (status === 'pending') return hasAwards ? 'selected' : 'pending_review';
  // Sent for PO with something chosen not on a PO (a draft deleted, a line taken off, re-awarded): selected again (S5c)
  if (status === 'sent_for_po' && toOrder) return 'selected';
  if (status === 'sent_back') return 'returned';
  return status;
};

export const CS_LABELS: Record<string, string> = { pending_review: 'Pending review', selected: 'Supplier selected', sent_for_po: 'Sent for PO', returned: 'Sent back', cancelled: 'Cancelled' };

/** The current list's rfqStatus words (one or a comma list) as the platform RFQ list's status words; waiting: its "Waiting to buy" rows asked */
export const rfqStatusQuery = (value: unknown): { statuses: string[] | null; waiting: boolean } => {
  const words = String(typeof value === 'string' ? value : '').split(',').map((w) => w.trim()).filter(Boolean);
  if (!words.length) return { statuses: null, waiting: true };
  const map: Record<string, string[]> = {
    draft: ['draft'], sent: ['awaiting'], partially_received: ['awaiting'], all_received: ['quotes_in'], sent_for_review: ['sent_for_review', 'closed'],
    po_generated: ['closed'], cancelled: ['cancelled'],
    // The RFQ's own selection is the review's on the platform (UNMAPPED_CURRENT_KEYS vendorRFQ_approve): none
    closed: ['selected_on_rfq'],
  };
  const statuses = [...new Set(words.flatMap((w) => map[w] ?? (w === 'waiting_for_rfq' ? [] : ['unknown_status'])))];
  return { statuses, waiting: words.includes('waiting_for_rfq') };
};

/** The current Quotation Review list's ?status (a CS status, or all) as the platform's review list status words */
export const csStatusQuery = (value: unknown): string | undefined => {
  const words = String(typeof value === 'string' ? value : '').split(',').map((w) => w.trim()).filter(Boolean);
  if (!words.length || words.includes('all')) return undefined;
  return words.join(',');
};

/** A review list row's stage (pending_review / supplier_selected / sent_for_po / sent_back / cancelled) as its CS status */
export const csStageCode = (stage: string) => ({ supplier_selected: 'selected', sent_back: 'returned' } as Record<string, string>)[stage] ?? stage;

// ------------------------------------------------------------------ quotes

export interface PlatformQuote {
  id: string; docId: string; number: string | null; supplierId: string; supplierName: string; revision: number; status: string; source: string; contactName: string | null;
  validUntil: string | null; paymentTerms: string; isInterState: boolean; discountPercent: number; freightCharges: number; packingCharges: number; otherCharges: number;
  taxableAmount: number; cgstAmount: number; sgstAmount: number; igstAmount: number; totalAmount: number; gstCreditable: boolean; landedAmount: number; removedReason: string | null; createdAt: Date | string;
  lines: { rfqLineId: string; quantity: number; uom: string; rate: number; gstPercent: number; deliveryDays: number | null; taxableAmount: number; gstAmount: number; amount: number; discountPercent: number | null; landedAmount: number }[];
}

export interface OldLineRef { id: string; index: number; itemName: string; itemType: string; unit: string }

/**
 * A quote as the current app's VendorQuote (populated on rfq.suppliers[].quoteId): its id is the quote document's
 * (QT-…), which every revision keeps, as the current app keeps one quotation through its revisions (revision counted
 * from 0); money as recorded (subtotal = taxable, totalGst, grandTotal); lines by the RFQ line's index
 */
export const oldQuote = (q: PlatformQuote, rfqId: string, lines: OldLineRef[], supplier: unknown = null, today?: string): Row => {
  const totalGst = r2(q.cgstAmount + q.sgstAmount + q.igstAmount);
  return {
    _id: L(q.docId), id: L(q.docId), revisionId: L(q.id), quoteNumber: q.number, vendorRFQ: L(rfqId), supplier: supplier ?? L(q.supplierId), supplierName: q.supplierName,
    isInterState: q.isInterState, quoteDate: q.createdAt, validUntil: endOfDay(q.validUntil), isExpired: !!(today && q.validUntil && q.validUntil < today),
    items: q.lines.map((l) => {
      const line = lines.find((x) => x.id === l.rfqLineId);
      return {
        rfqItemIndex: line?.index ?? 0, rfqItemId: L(l.rfqLineId), itemType: line?.itemType ?? 'other', itemName: line?.itemName ?? '', quotedQty: l.quantity, unit: l.uom,
        rate: l.rate, discountPercent: l.discountPercent ?? 0, gstPercent: l.gstPercent, amount: l.taxableAmount, gstAmount: l.gstAmount, totalAmount: l.amount,
        deliveryDays: l.deliveryDays ?? undefined, isAvailable: true, landedUnitCost: l.quantity ? r2(l.landedAmount / l.quantity) : undefined,
      };
    }),
    subtotal: q.taxableAmount, totalGst, grandTotal: q.totalAmount, discountPercent: q.discountPercent, freightCharges: q.freightCharges, packingCharges: q.packingCharges, otherCharges: q.otherCharges,
    landedTotal: q.landedAmount, itcEligible: q.gstCreditable, paymentTerms: q.paymentTerms, quoteStatus: q.status === 'removed' ? 'rejected' : 'received',
    status: q.status === 'removed' ? 2 : 1, submittedVia: q.source === 'supplier_link' ? 'vendor_link' : 'manual', submittedBy: q.contactName ? { name: q.contactName } : undefined,
    revision: q.revision - 1, removedReason: q.removedReason ?? undefined, createdAt: q.createdAt, updatedAt: q.createdAt,
  };
};

// ------------------------------------------------------------------ the frozen comparison (CS snapshot)

export interface Comparison {
  lines: { rfqLineId: string; lineNo: number; itemName: string; quantity: number; uom: string; offers: { quoteId: string; quoteNumber: string | null; supplierId: string; supplierName: string; quantity: number; uom: string; rate: number; gstPercent: number; deliveryDays: number | null; amount: number; validUntil: string | null; lowest?: boolean }[] }[];
  suppliers: { quoteId: string; quoteNumber: string | null; supplierId: string; supplierName: string; taxableAmount: number; gstAmount: number; charges: number; totalAmount: number; landedAmount: number; paymentTerms: string; validUntil: string | null; complete: boolean; lowest: boolean }[];
}

/**
 * The comparison the review froze, as the current app's CS snapshot (lines with a cell per quote, suppliers with
 * their totals): quote ids as the quote documents' (docOf: a quote revision's id → its document's), quantities in the
 * unit the RFQ asks in (the RFQ's lines), expired against `today`
 */
export const oldSnapshot = (c: Comparison, at: unknown, version: number, lines: (OldLineRef & { quantity: number })[], docOf: (quoteId: string) => string, today: string): Row => {
  const days = new Map<string, number[]>();
  return {
    at, version,
    lines: c.lines.map((l) => {
      const line = lines.find((x) => x.id === l.rfqLineId);
      return {
        rfqItemIndex: line?.index ?? l.lineNo - 1, rfqItemId: L(l.rfqLineId), itemName: l.itemName, itemType: line?.itemType ?? 'other', unit: line?.unit ?? l.uom, quantity: line?.quantity ?? l.quantity,
        quotes: l.offers.map((o) => {
          if (o.deliveryDays !== null && o.deliveryDays !== undefined) days.set(o.quoteId, [...(days.get(o.quoteId) ?? []), o.deliveryDays]);
          return {
            quoteId: L(docOf(o.quoteId)), quoteNumber: o.quoteNumber, supplier: L(o.supplierId), supplierName: o.supplierName, quotedQty: o.quantity, rate: o.rate, gstPercent: o.gstPercent,
            amount: o.amount, deliveryDays: o.deliveryDays ?? undefined, validUntil: endOfDay(o.validUntil), expired: !!(o.validUntil && o.validUntil < today), lowest: !!o.lowest, available: true,
          };
        }),
      };
    }),
    suppliers: c.suppliers.map((s) => ({
      supplier: L(s.supplierId), supplierName: s.supplierName, quoteId: L(docOf(s.quoteId)), quoteNumber: s.quoteNumber, subtotal: s.taxableAmount, gstAmount: s.gstAmount, charges: s.charges,
      grandTotal: s.totalAmount, landedTotal: s.landedAmount, complete: s.complete, lowest: s.lowest, deliveryDays: days.get(s.quoteId)?.length ? Math.max(...(days.get(s.quoteId) as number[])) : undefined,
      validUntil: endOfDay(s.validUntil), expired: !!(s.validUntil && s.validUntil < today), paymentTerms: s.paymentTerms,
    })),
  };
};

// ------------------------------------------------------------------ change documents → the current histories

/** One change document as the platform keeps it (AuditService.history) */
export interface ChangeRow { action: string; changes: { field: string; from: unknown; to: unknown }[]; reason: string | null; userId: string | null; at: Date | string }

const statusTo = (c: ChangeRow) => c.changes.find((x) => x.field === 'status');
const lineAward = (x: { field: string; to: unknown }) => /^line \d+$/.test(x.field) && Array.isArray(x.to);
const lineUndo = (x: { field: string; from: unknown; to: unknown }) => /^line \d+$/.test(x.field) && x.to === null && x.from === 'chosen';
/** Several change documents of one step (one transaction: one time, one person) */
const sameStep = (a: ChangeRow, b: ChangeRow) => new Date(a.at).getTime() === new Date(b.at).getTime() && a.userId === b.userId;

export interface HistoryEntry { type: string; by: string | null; at: Date | string; comment?: string; version?: number; detail?: Row }

/**
 * A quotation review's history as the current app's cs.history, from its change documents: made → sent_for_review,
 * sent again → sent_for_review (its next version), a choice → selected (the lines chosen in one step are one entry;
 * the suppliers named), a choice undone → selection_undone ("Was: … . reason"), sent back → sent_back, sent for PO →
 * sent_for_po, cancelled → cancelled; each with the step's remark. nameOf: a supplier id's name
 */
export const reviewHistory = (rows: ChangeRow[], nameOf: (supplierId: string) => string, poCount = 0): HistoryEntry[] => {
  const out: HistoryEntry[] = [];
  let version = 1;
  // What is chosen on each line now (for "Was: …" of an undo)
  const chosen = new Map<string, string[]>();
  for (let i = 0; i < rows.length; i += 1) {
    const r = rows[i];
    const st = statusTo(r);
    const base = { by: r.userId, at: r.at, ...(r.reason ? { comment: r.reason } : {}) };
    if (r.action === 'create') { out.push({ type: 'sent_for_review', ...base, version: 1 }); continue; }
    if (st && r.action !== 'update') {
      if (st.to === 'pending' && st.from === 'sent_back') { version += 1; chosen.clear(); out.push({ type: 'sent_for_review', ...base, version }); continue; }
      if (st.to === 'sent_back') { chosen.clear(); out.push({ type: 'sent_back', ...base, version }); continue; }
      if (st.to === 'sent_for_po') {
        const names = [...new Set([...chosen.values()].flat())];
        out.push({ type: 'sent_for_po', ...base, version, comment: `${poCount || names.length} draft PO${(poCount || names.length) === 1 ? '' : 's'} for ${names.join(', ')}` });
        continue;
      }
      if (st.to === 'cancelled') { chosen.clear(); out.push({ type: 'cancelled', ...base, version }); continue; }
      continue;
    }
    // A choice (or its undo): the lines of one step together
    const group = [r];
    while (i + 1 < rows.length && rows[i + 1].action === 'update' && sameStep(rows[i + 1], r) && rows[i + 1].changes.some((x) => lineAward(x) || lineUndo(x))) group.push(rows[(i += 1)]);
    const awards = group.flatMap((g) => g.changes.filter(lineAward));
    const undos = group.flatMap((g) => g.changes.filter(lineUndo));
    if (awards.length) {
      // A new selection replacing an earlier one in the same step: the lines it leaves out are undone first
      for (const u of undos) chosen.delete(u.field);
      for (const a of awards) chosen.set(a.field, (a.to as { supplierId: string }[]).map((x) => nameOf(x.supplierId)));
      const names = [...new Set([...chosen.values()].flat())];
      const reason = group.map((g) => g.reason).find(Boolean);
      out.push({ type: 'selected', by: r.userId, at: r.at, ...(reason ? { comment: reason } : {}), version, detail: { suppliers: names, split: names.length > 1 } });
    } else if (undos.length) {
      const was = [...new Set(undos.flatMap((u) => chosen.get(u.field) ?? []))];
      for (const u of undos) chosen.delete(u.field);
      const reason = group.map((g) => g.reason).find(Boolean) || 'Undone in Quotation Review';
      out.push({ type: 'selection_undone', by: r.userId, at: r.at, comment: `Was: ${was.join(', ') || 'the supplier'}. ${reason}`, version });
    }
  }
  return out;
};

/** Who chose last and why (the current app's selectedBy / selectedAt / selectionReason): the latest selected entry */
export const lastSelection = (history: HistoryEntry[]) => {
  let last: HistoryEntry | null = null;
  for (const h of history) {
    if (h.type === 'selected') last = h;
    if (['selection_undone', 'sent_back', 'cancelled'].includes(h.type) || (h.type === 'sent_for_review' && (h.version ?? 1) > 1)) last = null;
  }
  return last;
};

export interface ActivityEntry { kind: 'major' | 'minor'; type: string; workflow?: boolean; actor?: string | null; actorName?: string; at: Date | string; text: string; comment?: string; link?: Row; change?: Row }

/** The CS's activity (activity.service buildQuotationReview): its history in sentences */
export const reviewActivity = (history: HistoryEntry[], rfq: { id: string; number: string }, poNumbers: string[] = []): ActivityEntry[] => history.map((h) => {
  const base = { kind: 'major' as const, actor: h.by, at: h.at, ...(h.comment ? { comment: h.comment } : {}) };
  const link = { type: 'rfq', id: L(rfq.id), label: rfq.number };
  switch (h.type) {
    case 'sent_for_review': return { ...base, type: 'sent', workflow: true, text: `sent ${rfq.number} for review (version ${h.version || 1})`, link };
    case 'selected': {
      const names = (h.detail?.suppliers as string[] | undefined) ?? [];
      return { ...base, type: 'selected', workflow: true, text: names.length > 1 ? `split the award: ${names.join(', ')}` : `selected ${names[0] || 'a supplier'}` };
    }
    case 'selection_undone': return { ...base, type: 'withdrawn', workflow: true, text: 'undid the supplier selection' };
    case 'sent_back': return { ...base, type: 'withdrawn', workflow: true, text: 'sent it back to the buyer' };
    case 'sent_for_po': return { ...base, type: 'po', workflow: true, text: `sent it for PO${poNumbers.length ? ` (${poNumbers.join(', ')})` : ''}` };
    case 'cancelled': return { ...base, type: 'cancelled', workflow: true, text: 'cancelled the review' };
    default: return { ...base, type: h.type, text: h.type.replace(/_/g, ' ') };
  }
});

/** An event of the RFQ's own transaction that names the supplier its change document does not (RFQ.quote_link, RFQ.supplier_withdrawn) */
export interface SupplierEvent { type: string; at: Date | string; supplierId: string | null; supplierName: string | null; why?: string | null }

const FIELD_LABELS: Record<string, string> = {
  paymentTerms: 'Payment Terms', deliveryTerms: 'Delivery Terms', quoteDeadline: 'Valid Until', validityDays: 'Quotation Validity', remarks: 'Remarks', lines: 'Items', suppliers: 'Suppliers',
};

/**
 * The RFQ's activity (activity.service buildRFQ + communicationEntries) from its change documents: made (for its
 * MRs), sent to N suppliers, a supplier added / withdrawn (named from its transaction's event), a quote recorded
 * ("recorded a quote from X · ₹…"; through the supplier's link: the supplier "submitted a quotation online"), changed,
 * removed, a decline, the deadline changed, a quote link sent again, sent for Quotation Review (with its CS), sent
 * back by the review, cancelled; field edits of a draft as minor entries. `reviewSide`: its reviews' steps (selected,
 * undone, sent for PO, cancelled) told on the RFQ as the current app logs them (qr_*)
 */
export const rfqActivity = (
  rows: ChangeRow[], opts: { mrs: { id: string; number: string }[]; suppliersAtSend: (at: Date | string) => number; events: SupplierEvent[]; reviewNumberAt: (at: Date | string) => string | null },
): ActivityEntry[] => {
  const out: ActivityEntry[] = [];
  const eventAt = (at: Date | string, type: string) => opts.events.find((e) => e.type === type && new Date(e.at).getTime() === new Date(at).getTime());
  for (const r of rows) {
    const base = { kind: 'major' as const, actor: r.userId, at: r.at, ...(r.reason ? { comment: r.reason } : {}) };
    const st = statusTo(r);
    if (r.action === 'create') {
      const mr = opts.mrs[0];
      out.push({ ...base, type: 'created', workflow: true, text: opts.mrs.length ? `created this for ${opts.mrs.map((m) => m.number).join(', ')}` : 'created this', ...(mr ? { link: { type: 'mr', id: L(mr.id), label: mr.number } } : {}) });
      continue;
    }
    if (st && r.action !== 'update') {
      if (st.to === 'sent' && st.from === 'draft') { const n = opts.suppliersAtSend(r.at); out.push({ ...base, type: 'sent', workflow: true, text: `sent this to ${n} supplier${n === 1 ? '' : 's'}` }); }
      else if (st.to === 'sent_for_review') out.push({ ...base, type: 'sent', workflow: true, text: `sent this for Quotation Review ${opts.reviewNumberAt(r.at) ?? ''}`.trim() });
      else if (st.to === 'sent' && st.from === 'sent_for_review') {
        const cs = opts.reviewNumberAt(r.at) ?? 'Quotation Review';
        const cancelled = /^CS-\S+ cancelled: /.test(r.reason ?? '');
        out.push({ ...base, type: cancelled ? 'cancelled' : 'withdrawn', workflow: true, text: cancelled ? `${cs} cancelled` : `${cs} sent back to the buyer` });
      } else if (st.to === 'cancelled') out.push({ ...base, type: 'cancelled', workflow: true, text: 'Cancelled' });
      continue;
    }
    for (const c of r.changes) {
      const quoteOf = /^quote of (.+)$/.exec(c.field);
      const answerOf = /^answer of (.+)$/.exec(c.field);
      const linkOf = /^quote link of (.+)$/.exec(c.field);
      if (c.field === 'supplier' && c.to === 'invited') {
        const e = eventAt(r.at, 'RFQ.quote_link');
        out.push({ ...base, type: 'supplier_added', text: `added ${e?.supplierName || 'a supplier'} to the RFQ` });
      } else if (c.field === 'supplier' && c.to === 'withdrawn') {
        const e = eventAt(r.at, 'RFQ.supplier_withdrawn');
        out.push({ ...base, type: 'withdrawn', text: `withdrew the RFQ from ${e?.supplierName || 'a supplier'}` });
      } else if (quoteOf && c.to === 'removed') {
        out.push({ ...base, type: 'withdrawn', text: `removed the quotation of ${quoteOf[1]}` });
      } else if (quoteOf) {
        const m = /revision (\d+): ([\d.]+)$/.exec(String(c.to ?? ''));
        const revision = Number(m?.[1] ?? 1);
        const total = Number(m?.[2] ?? 0);
        if (!r.userId) out.push({ kind: 'major', actorName: quoteOf[1], at: r.at, type: 'quote', text: revision > 1 ? 'revised the quotation online' : 'submitted a quotation online', comment: `${String(c.to ?? '')}` });
        else out.push({ ...base, type: 'quote', text: revision > 1 ? `changed the quotation of ${quoteOf[1]} · ${inr(total)}` : `recorded a quote from ${quoteOf[1]} · ${inr(total)}` });
      } else if (answerOf && c.to === 'declined') {
        out.push({ ...base, type: 'declined', text: `recorded that ${answerOf[1]} declined to quote` });
      } else if (linkOf) {
        out.push({ ...base, type: 'link', text: `replaced the quotation link of ${linkOf[1]}` });
      } else if (c.field === 'released award') {
        // S5c: its review let go of what a cancelled PO left (the current app's award_dropped)
        out.push({ ...base, type: 'released', workflow: true, text: 'released an open award', comment: /^Released [\s\S]+? to a new RFQ: ([\s\S]*)$/.exec(r.reason ?? '')?.[1] ?? r.reason ?? undefined });
      } else if (c.field === 'reawarded') {
        const m = /^Re-awarded ([\s\S]+?) to (\S+) \(([^)]*)\): ([\s\S]*)$/.exec(r.reason ?? '');
        out.push({ ...base, type: 'selected', workflow: true, text: `re-awarded ${m?.[1] ?? 'the open award'} to ${m?.[3] ?? 'another supplier'}`, comment: m?.[4] ?? r.reason ?? undefined });
      } else if (/^validity extension of (.+)$/.test(c.field) && c.to === 'asked') {
        // S5c: the buyer asked the supplier to extend its quotation (the current app's extension_requested)
        out.push({ ...base, type: 'extension', text: `asked to extend ${/^validity extension of (.+)$/.exec(c.field)?.[1]}`, comment: /: ([\s\S]*)$/.exec(r.reason ?? '')?.[1] ?? undefined });
      } else if (c.field === 'quoteDeadline' && r.changes.length === 1) {
        out.push({ ...base, type: 'deadline', text: 'changed the response deadline', comment: [`${c.from ?? '—'} → ${c.to ?? '—'}`, r.reason].filter(Boolean).join(': ') });
      } else if (FIELD_LABELS[c.field]) {
        out.push({ kind: 'minor', type: 'field_change', actor: r.userId, at: r.at, text: `changed the value of ${FIELD_LABELS[c.field]}`, change: { field: c.field, label: FIELD_LABELS[c.field], from: c.field === 'lines' || c.field === 'suppliers' ? null : c.from, to: c.field === 'lines' || c.field === 'suppliers' ? null : c.to } });
      }
    }
  }
  return out;
};

/** A review's steps as the RFQ's activity tells them (the current app's qr_selected / qr_undone / qr_sent_for_po lines) */
export const reviewStepsOnRfq = (history: HistoryEntry[], csNumber: string): ActivityEntry[] => history.flatMap((h): ActivityEntry[] => {
  const base = { kind: 'major' as const, actor: h.by, at: h.at, ...(h.comment ? { comment: h.comment } : {}) };
  if (h.type === 'selected') return [{ ...base, type: 'selected', workflow: true, text: `${csNumber}: ${((h.detail?.suppliers as string[]) ?? []).join(', ')} selected` }];
  if (h.type === 'selection_undone') return [{ ...base, type: 'withdrawn', workflow: true, text: `${csNumber}: undid the supplier selection` }];
  if (h.type === 'sent_for_po') return [{ ...base, type: 'po', workflow: true, text: `${csNumber}: sent for PO` }];
  return [];
});

// ------------------------------------------------------------------ the "Waiting to buy" rows

export interface WaitingLine {
  mrLineId: string; mrId: string; mrNumber: string; mrType: string; lineNo: number; itemType: string; itemName: string; toBuy: number; inRfq: number; requiredBy: string | null;
  urgency: string; sentForRfqAt: unknown; reorderOf: string | null; itemId?: string; uom?: string;
}

/**
 * The platform's waiting lines (one per MR line) as the current RFQ list's waiting rows: one per MR and item type
 * ("<MR id>:<type>", toWaitingRows), newest first by when they started waiting; totals: an MR's lines per type
 */
export const waitingRows = (lines: WaitingLine[], totals: Map<string, number> = new Map()): Row[] => {
  // The same item waiting on several MRs (owner 2026-11-11: one RFQ buys it for all of them, each part keeping its job)
  const byItem = new Map<string, WaitingLine[]>();
  for (const l of lines) if (l.itemId) pushTo(byItem, l.itemId, l);
  const alsoOn = (ls: WaitingLine[]) => [...new Set(ls.map((l) => l.itemId).filter((x): x is string => !!x))].flatMap((itemId) => {
    const all = byItem.get(itemId) ?? [];
    const others = [...new Set(all.filter((l) => l.mrId !== ls[0].mrId).map((l) => l.mrNumber))];
    if (!others.length) return [];
    return [{ itemName: all[0].itemName, mrs: others, total: Math.round(all.reduce((t, l) => t + l.toBuy, 0) * 1000) / 1000, unit: all[0].uom ?? '', count: new Set(all.map((l) => l.mrId)).size }];
  });
  const groups = new Map<string, WaitingLine[]>();
  for (const l of lines) {
    const key = `${l.mrId}:${l.itemType}`;
    pushTo(groups, key, l);
  }
  const rows = [...groups.entries()].map(([key, ls]) => {
    const first = ls[0];
    const since = ls.map((l) => (l.sentForRfqAt ? new Date(l.sentForRfqAt as string).getTime() : 0)).reduce((a, b) => Math.max(a, b), 0);
    return {
      _id: `${L(first.mrId)}:${first.itemType}`, id: `${L(first.mrId)}:${first.itemType}`, rowType: 'mr_waiting', rfqNumber: null, rfqStatus: 'waiting_for_rfq',
      materialRequisition: { _id: L(first.mrId), requisitionNo: first.mrNumber }, itemType: first.itemType, itemTypeLabel: oldWord('itemType', first.itemType),
      itemsToRfq: ls.length, totalItems: totals.get(key) ?? ls.length, isAdvancePurchase: first.mrType === 'advance', requiredDate: endOfDay(first.requiredBy), urgencyLevel: first.urgency,
      approvedAt: since ? new Date(since).toISOString() : null, createdAt: since ? new Date(since).toISOString() : null, approvedBy: null, hasOpenRfq: ls.some((l) => l.inRfq > 0),
      reorderOf: null, orderIncreaseOf: null, suppliers: [], items: [], alsoOn: alsoOn(ls),
    };
  });
  return rows.sort((a, b) => String(b.approvedAt ?? '').localeCompare(String(a.approvedAt ?? '')));
};

/** The MRs ready for an RFQ (GET /rfq/ready-for-rfq): one per MR of the waiting lines, as the current planner lists them */
export const readyMrs = (lines: WaitingLine[], totals: Map<string, number> = new Map()): Row[] => {
  const byMr = new Map<string, WaitingLine[]>();
  for (const l of lines) pushTo(byMr, l.mrId, l);
  return [...byMr.values()].map((ls) => {
    const first = ls[0];
    const types = [...new Set(ls.map((l) => l.itemType))];
    return {
      _id: L(first.mrId), id: L(first.mrId), requisitionNo: first.mrNumber, mrNumber: first.mrNumber, requiredDate: endOfDay(first.requiredBy), urgencyLevel: first.urgency,
      rfqPlanSummary: {
        itemsToRfq: ls.length, totalItems: types.reduce((t, ty) => t + (totals.get(`${first.mrId}:${ty}`) ?? ls.filter((l) => l.itemType === ty).length), 0), isAdvancePurchase: first.mrType === 'advance',
        byType: types.map((ty) => ({ itemType: ty, label: oldWord('itemType', ty), toRfq: ls.filter((l) => l.itemType === ty).length, items: totals.get(`${first.mrId}:${ty}`) ?? ls.filter((l) => l.itemType === ty).length })),
      },
    };
  });
};

// ------------------------------------------------------------------ the current app's words for the platform's refusals

/**
 * An RFQ create / edit refusal in the current app's words (validateAgainstMR): "Line 1: MR-2026-0001 line 1 still needs
 * only 50 (asked 80)" → "Limit glue: only 50 Kg still needs an RFQ (requested 80)." (asked in another unit: "… (requested
 * 1500 Sheets = 3 Ream)."); `lines`: what each request line was (its item, the MR line's unit, what it asked)
 */
export const rfqLineMessage = (message: string, lines: { itemName: string; unit: string; askedQuantity: number; askedUnit: string }[]): string => {
  const m = /^Line (\d+): .* still needs only ([\d.]+) \(asked ([\d.]+)\)$/.exec(message);
  if (m) {
    const l = lines[Number(m[1]) - 1];
    if (!l) return message;
    const other = l.askedUnit !== l.unit ? ` ${l.unit} = ${l.askedQuantity} ${l.askedUnit}` : '';
    return `${l.itemName}: only ${Number(m[2])} ${l.unit} still needs an RFQ (requested ${Number(m[3])}${other}).`;
  }
  const n = /^Line (\d+): nothing left to ask for (.*)$/.exec(message);
  if (n) {
    const l = lines[Number(n[1]) - 1];
    return l ? `${l.itemName}: only 0 ${l.unit} still needs an RFQ (requested ${l.askedQuantity}${l.askedUnit !== l.unit ? ` ${l.askedUnit}` : ''}).` : message;
  }
  return message;
};

/** A quote refusal in the current app's words (assertQuoteQuantities): more than the RFQ line asks */
export const quoteLineMessage = (message: string, rfqNumber: string, lines: { itemName: string; quantity: number; unit: string }[]): string => {
  const m = /^Quote line (\d+): ([\d.]+) (\S+) is more than the /.exec(message);
  if (m) {
    const l = lines[Number(m[1]) - 1];
    if (l) return `${l.itemName}: ${rfqNumber} asks for ${l.quantity} ${l.unit}; the quoted quantity cannot be more.`;
  }
  return message;
};

/** The platform's own-review refusal in the current app's words (assertNotSelf): `action` what it was asked to do */
export const selfReviewMessage = (message: string, action: string): string => {
  const m = /^You sent (\S+) for review: choosing the supplier needs the right /.exec(message);
  return m ? `You sent ${m[1]} for review: only a role with 'Review own quotation' may ${action}. Ask a reviewer, or log in as one.` : message;
};

/** A PO of the RFQ as the current app populates rfq.purchaseOrders ({ _id, poNumber, poStatus, supplier, totalAmount }) */
export const oldPoRef = (p: { id: string; number: string | null; status: string; supplierId: string; totalAmount: number | string; createdAt: unknown }) => ({
  _id: L(p.id), id: L(p.id), poNumber: p.number, poStatus: oldCode('po', p.status), supplier: L(p.supplierId), totalAmount: Number(p.totalAmount), createdAt: p.createdAt,
});
