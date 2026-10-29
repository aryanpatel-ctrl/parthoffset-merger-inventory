const mongoose = require('mongoose');
const ApiError = require('../../../core/utils/ApiError');
const { MaterialRequisition, VendorRFQ, VendorQuote, PurchaseOrder, PurchaseReturn, GRN, MaterialIssue, StockAdjustment, DebitNote, GateEntry } = require('../models');
const { supplierOf } = require('./partySnapshot');

/**
 * Activity timeline for a document (Material Requisition, Vendor RFQ, Purchase Order, GRN, Gate Entry, ...).
 *
 * Built from the audit log (who changed what, when) plus the business records that carry their own
 * history (review decisions with comments, RFQs raised for an MR, supplier quotes on an RFQ).
 * Records created before the audit log covered them still get a timeline from their own
 * timestamps and user fields.
 *
 * Entry: { id, kind: 'major'|'minor', type, actor: {id, name}|null, at, text, comment?, change?, link? }
 *   major = workflow steps (shown by default), minor = individual field changes ("Show all activity").
 */

const STATUS_LABELS = {
  // Same words as the MR status pill (frontend shared/doc/statusRegistry.js), sentence case
  mr: {
    draft: 'Draft',
    pending_approval: 'Pending approval',
    under_review: 'In review',
    approved: 'Approved',
    rejected: 'Rejected',
    partially_fulfilled: 'Partly issued',
    fulfilled: 'Fulfilled',
    cancelled: 'Cancelled',
    closed: 'Closed',
  },
  rfq: {
    draft: 'Draft',
    sent: 'Sent',
    partially_received: 'Partial Quotes',
    all_received: 'All Quotes In',
    closed: 'Supplier Selected',
    po_generated: 'PO Generated',
    cancelled: 'Cancelled',
  },
  po: {
    draft: 'Draft',
    pending_approval: 'Pending Approval',
    approved: 'Approved',
    sent_to_vendor: 'Sent to Supplier',
    acknowledged: 'Confirmed by Supplier',
    supplier_rejected: 'Rejected by Supplier',
    partially_received: 'Partially Received',
    received: 'Received',
    cancelled: 'Cancelled',
  },
};

// Fields that appear as "changed the value of X" entries; everything else is internal
const FIELD_LABELS = {
  mr: {
    mrStatus: 'Status',
    requiredDate: 'Required by',
    urgencyLevel: 'Urgency',
    department: 'Department',
    requestingDepartment: 'Department',
    customerName: 'Customer',
    remarks: 'Remarks',
    items: 'Items',
    jobCard: 'Job Card',
  },
  rfq: {
    rfqStatus: 'Status',
    validUntil: 'Response Deadline',
    expectedDeliveryDate: 'Expected Delivery',
    paymentTerms: 'Payment Terms',
    deliveryTerms: 'Delivery Terms',
    specialInstructions: 'Special Instructions',
    remarks: 'Remarks',
    items: 'Items',
    suppliers: 'Suppliers',
  },
  po: {
    expectedDeliveryDate: 'Expected Delivery',
    paymentTerms: 'Payment Terms',
    deliveryAddress: 'Delivery Address',
    modeOfTransport: 'Transport',
    freightCharges: 'Freight',
    packingCharges: 'Packing',
    otherCharges: 'Other Charges',
    totalAmount: 'Total',
    items: 'Items',
    remarks: 'Remarks',
  },
};

const DATE_FIELDS = ['requiredDate', 'validUntil', 'expectedDeliveryDate', 'challanDate', 'supplierInvoiceDate', 'receiptDate', 'gateInAt'];
const SAME_MOMENT_MS = 10 * 1000;

const istDate = (value) =>
  new Intl.DateTimeFormat('en-IN', { timeZone: 'Asia/Kolkata', day: '2-digit', month: 'short', year: 'numeric' })
    .format(new Date(value));

const inr = (value) =>
  new Intl.NumberFormat('en-IN', { style: 'currency', currency: 'INR', maximumFractionDigits: 2 }).format(Number(value) || 0);

const { idOf } = require('./shared');
const { poLabel } = require('./poLabel');
const near = (a, b) => Math.abs(new Date(a) - new Date(b)) <= SAME_MOMENT_MS;

/**
 * Equal once internal ids are removed: the computed "id" (history saved before 2026-10-14 included it) and
 * the "_id" of rows, which a draft save re-creates although nothing in the row changed. Keys are compared in
 * order of name: a save that rewrites a row may store its fields in another order.
 */
const withoutComputed = (value) => {
  if (Array.isArray(value)) return value.map(withoutComputed);
  // ObjectIds (e.g. a changed supplier) and dates are values, compared as text
  if (value && (value._bsontype || typeof value.toHexString === 'function')) return String(value);
  if (value instanceof Date) return value.toISOString();
  if (value && typeof value === 'object') {
    return Object.fromEntries(Object.entries(value).filter(([k]) => k !== 'id' && k !== '_id').sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)).map(([k, v]) => [k, withoutComputed(v)]));
  }
  return value;
};
// MR line counters kept up to date by other documents (RFQ / PO / issue): bookkeeping, not an edit of the MR;
// those documents appear in the MR's Activity themselves ("raised RFQ-…", "ordered on PO-…")
const MR_LINE_COUNTERS = ['poQty', 'issuedQty', 'reorderedQty', 'availableStock', 'receivedQty', 'rfqQty', 'reservedQty', 'returnedQty', 'review', 'rfqSendPending', 'rfqSentAt', 'stockAtReview', 'rejectionLog'];  // review / Send for RFQ: their own entries (reviewHistory)
const withoutCounters = (items) => (Array.isArray(items)
  ? items.map((i) => (i && typeof i === 'object' ? Object.fromEntries(Object.entries(i).filter(([k]) => !MR_LINE_COUNTERS.includes(k))) : i))
  : items);

// PO line figures kept up to date by the system: received / pending / short-closed quantities (GRN posting, close,
// debit note: each has its own entry), the stock unit filled in from the item, and the amounts the GST engine
// recomputes from rate x quantity (a real change of rate or quantity still shows)
const PO_LINE_DERIVED = ['receivedQty', 'pendingQty', 'shortClosedQty', 'stockUom', 'taxableAmount', 'cgstAmount', 'sgstAmount', 'igstAmount', 'amount', 'sources'];
const withoutPoDerived = (items) => (Array.isArray(items)
  ? items.map((i) => (i && typeof i === 'object'
    ? Object.fromEntries(Object.entries(i).filter(([k, v]) => !PO_LINE_DERIVED.includes(k) && v !== null && v !== undefined && v !== '' && !(Array.isArray(v) && !v.length)))
    : i))
  : items);

const sameIgnoringComputed = (from, to) =>
  from !== undefined && to !== undefined && from !== null && typeof from === 'object' &&
  JSON.stringify(withoutComputed(from)) === JSON.stringify(withoutComputed(to));

class ActivityService {
  /** @param {'mr'|'rfq'|'po'|'pr'} docType */
  async getActivity(docType, id) {
    if (!mongoose.Types.ObjectId.isValid(id)) throw ApiError.badRequest('Invalid document id');
    const builders = {
      mr: this.buildMR, rfq: this.buildRFQ, po: this.buildPO, pr: this.buildPR, purchaseReturn: this.buildPR,
      grn: this.buildGRN, issue: this.buildIssue, adjustment: this.buildAdjustment, debitNote: this.buildDebitNote,
      gateEntry: this.buildGateEntry, quotationReview: this.buildQuotationReview,
    };
    const builder = builders[docType] || null;
    if (!builder) throw ApiError.notFound('Unknown document type');

    const entries = await builder.call(this, id);
    await this.attachActors(entries);
    entries.sort((a, b) => new Date(b.at) - new Date(a.at));
    return { docType, docId: String(id), entries: entries.map((e, i) => ({ id: `${docType}-${i}`, ...e })) };
  }

  async loadAuditLogs(modelName, id) {
    const AuditLog = mongoose.model('AuditLog');
    return AuditLog.find({ moduleName: modelName, documentId: id, status: 1 }).sort({ createdAt: 1 }).lean();
  }

  /** "changed the value of X from A to B" entries for the labelled fields of each UPDATE log */
  fieldChanges(docType, logs) {
    const labels = FIELD_LABELS[docType];
    const statusLabels = STATUS_LABELS[docType];
    const entries = [];

    // An update recorded without the new values (one older entry) tells nothing reliable: skip it
    logs.filter((l) => l.action === 'UPDATE' && l.newData).forEach((log) => {
      (log.changedFields || []).forEach((field) => {
        const label = labels[field];
        if (!label) return;
        const from = log.previousData?.[field];
        const to = log.newData?.[field];
        // RFQ supplier list edited in place (email / response tracking): already shown as communication entries
        if (field === 'suppliers' && Array.isArray(from) && Array.isArray(to) && from.length === to.length) return;
        // Older history recorded computed fields (e.g. an "id" on each item) as a change: nothing really changed
        if (sameIgnoringComputed(from, to)) return;
        if (docType === 'mr' && field === 'items' && sameIgnoringComputed(withoutCounters(from), withoutCounters(to))) return;
        if (docType === 'po' && field === 'items' && sameIgnoringComputed(withoutPoDerived(from), withoutPoDerived(to))) return;
        // A date saved again at another time of the same day (e.g. 21 Oct 00:00 vs 05:30) is not a change
        if (DATE_FIELDS.includes(field) && from && to && istDate(from) === istDate(to)) return;
        entries.push({
          kind: 'minor',
          type: 'field_change',
          actor: log.userId,
          at: log.createdAt,
          text: `changed the value of ${label}`,
          change: { field, label, ...this.formatChange(field, from, to, statusLabels) },
        });
      });
    });
    return entries;
  }

  formatChange(field, from, to, statusLabels) {
    const fmt = (v) => {
      if (v === null || v === undefined || v === '') return null;
      if (field === 'mrStatus' || field === 'rfqStatus') return statusLabels[v] || v;
      if (DATE_FIELDS.includes(field)) return istDate(v);
      if (['totalAmount', 'freightCharges', 'packingCharges', 'otherCharges'].includes(field) && Number.isFinite(Number(v))) return inr(v);
      if (Array.isArray(v)) return `${v.length} ${field === 'suppliers' ? 'supplier' : 'item'}${v.length === 1 ? '' : 's'}`;
      if (typeof v === 'object' || mongoose.Types.ObjectId.isValid(String(v)) && String(v).length === 24) return null;
      const s = String(v);
      return s.length > 80 ? `${s.slice(0, 77)}...` : s;
    };
    const fromText = fmt(from);
    const toText = fmt(to);
    // Same length arrays (edited lines) or references: no meaningful "from / to" text
    if (fromText === toText) return { from: null, to: null };
    return { from: fromText, to: toText };
  }

  // ---------------------------------------------------------------- Material Requisition
  async buildMR(id) {
    const mr = await MaterialRequisition.findById(id).lean();
    if (!mr || mr.status === 2) throw ApiError.notFound('Material Requisition not found');
    const logs = await this.loadAuditLogs('MaterialRequisition', id);
    const entries = [];

    // Created
    const createLog = logs.find((l) => l.action === 'CREATE');
    entries.push({
      kind: 'major',
      type: 'created',
      actor: createLog?.userId || mr.createdBy || mr.requestedBy,
      at: createLog?.createdAt || mr.createdAt,
      text: 'created this',
    });

    // Workflow steps from status changes in the audit log
    const steps = [];
    logs.filter((l) => l.action === 'UPDATE' && (l.changedFields || []).includes('mrStatus')).forEach((log) => {
      const from = log.previousData?.mrStatus;
      const to = log.newData?.mrStatus;
      const step = this.mrStep(from, to, log.newData, mr);
      if (step) steps.push({ ...step, actor: log.userId, at: log.createdAt });
    });

    // Review decisions recorded on the MR (comments), and older records without audit entries
    const stepTypeFor = { approved: 'approved', rejected: 'rejected', resubmitted: 'resubmitted' };
    (mr.reviewHistory || []).forEach((h) => {
      // A substitute accepted on a line / linked to its Job Card (raised for the SOB before it existed)
      // Per-line review: every item held (the MR stays in review) / held items decided later
      // Send for RFQ, and rejected items changed / resubmitted / accepted on the MR side (per line, 2026-10-23)
      // A buyer's Send back (to Review) and an approver's Undo send (taken back from the RFQ list) are their own steps
      const EXTRA_TEXT = {
        substituted: 'accepted a substitute',
        substitute_signed_off: 'signed off the substitute',
        substitute_refused: 'refused the substitute',
        linked_job_card: 'Linked to its Job Card',
        held: 'put the items on hold',
        hold_released: 'decided the items on hold',
        lines_reviewed: 'decided the resubmitted items',
        sent_for_rfq: 'sent it for RFQ',
        rejected_lines_resubmitted: 'resubmitted rejected items for review',
        rejection_accepted: 'accepted the rejection',
        sent_back: 'sent items back to Review',
        send_undone: 'took items back from the RFQ list',
        // Edit decisions on an approved MR: "changed Screw from Approved to On hold: <reason>" (one entry per item)
        decision_changed: 'changed',
      };
      if (EXTRA_TEXT[h.action]) {
        // Held / resubmitted items decided later: every item decided in that step, with its decision
        const decided = ['lines_reviewed', 'hold_released'].includes(h.action) ? this.mrDecidedLines(logs, mr, h) : '';
        steps.push({
          kind: 'major',
          // Not 'edited': the MR page hides plain edits when its side panel is shown
          type: h.action,
          actor: h.by,
          at: h.at,
          text: h.action === 'decision_changed' ? `changed ${h.comment || 'a decision'}`
            : decided ? `${EXTRA_TEXT[h.action]}: ${decided}` : EXTRA_TEXT[h.action],
          comment: h.action === 'decision_changed' ? undefined : h.comment || undefined,
          workflow: true,
          extra: true,
        });
        return;
      }
      const type = stepTypeFor[h.action];
      const match = steps.find((s) => s.type === type && !s.extra && near(s.at, h.at));
      if (match) {
        if (!match.comment && h.comment) match.comment = h.comment;
        if (!match.actor && h.by) match.actor = h.by;
        return;
      }
      steps.push({
        kind: 'major',
        type,
        actor: h.by,
        at: h.at,
        text: type === 'approved' ? 'Approved' : type === 'rejected' ? 'Rejected' : 'resubmitted this for review',
        comment: h.comment || undefined,
        workflow: true,
      });
    });

    // Fallbacks from the MR's own fields when no audit / history entry exists
    if (mr.submittedAt && !steps.some((s) => ['submitted', 'resubmitted'].includes(s.type))) {
      steps.push({ kind: 'major', type: 'submitted', actor: mr.requestedBy, at: mr.submittedAt, text: 'submitted this for review', workflow: true });
    }
    if (mr.approvedAt && !steps.some((s) => s.type === 'approved' && !s.extra)) {
      steps.push({ kind: 'major', type: 'approved', actor: mr.approvedBy, at: mr.approvedAt, text: 'Approved', comment: mr.approvalComment || undefined, workflow: true });
    }
    if (mr.rejectedAt && !steps.some((s) => s.type === 'rejected')) {
      steps.push({ kind: 'major', type: 'rejected', actor: mr.rejectedBy, at: mr.rejectedAt, text: 'Rejected', comment: mr.rejectionReason || undefined, workflow: true });
    }
    if (mr.cancelledAt && !steps.some((s) => s.type === 'cancelled')) {
      steps.push({ kind: 'major', type: 'cancelled', actor: mr.cancelledBy, at: mr.cancelledAt, text: 'Cancelled', comment: mr.cancelReason || undefined, workflow: true });
    }
    entries.push(...steps);

    // RFQs raised for this MR
    const rfqs = await VendorRFQ.find({ ...require('./mrLinks').ofMr(id), status: { $ne: 2 } })
      .select('rfqNumber rfqStatus createdBy createdAt materialRequisition')
      .lean();
    rfqs.forEach((rfq) => {
      // An RFQ raised for another MR that this one took a share of later (a re-order MR after a debit note takes
      // over the open quantity): "linked to", when this MR was made, not "raised" before it existed
      const own = String(rfq.materialRequisition) === String(mr._id) || new Date(rfq.createdAt) >= new Date(mr.createdAt);
      entries.push({
        kind: 'major',
        type: 'rfq',
        actor: own ? rfq.createdBy : mr.createdBy,
        at: own ? rfq.createdAt : mr.createdAt,
        text: own ? `raised ${rfq.rfqNumber}` : `took over its quantity on ${rfq.rfqNumber}`,
        badge: STATUS_LABELS.rfq[rfq.rfqStatus] || rfq.rfqStatus,
        link: { type: 'rfq', id: String(rfq._id), label: rfq.rfqNumber },
      });
    });

    // Purchase orders for this MR (from an RFQ or straight from the MR)
    const pos = await PurchaseOrder.find({ $or: [{ _id: { $in: mr.purchaseOrders || [] } }, { materialRequisition: mr._id }], status: { $ne: 2 } })
      .select('poNumber poStatus createdBy createdAt')
      .sort({ createdAt: 1 })
      .lean();
    pos.forEach((po) => {
      entries.push({
        kind: 'major',
        type: 'po',
        actor: po.createdBy,
        at: po.createdAt,
        text: po.poNumber ? `ordered on ${po.poNumber}` : 'made a draft PO (not ordered yet)',
        link: { type: 'po', id: String(po._id), label: poLabel(po) },
      });
    });

    entries.push(...this.fieldChanges('mr', logs));
    this.addLastEdited(entries, mr);
    return entries;
  }

  /**
   * The items decided in one review step ("Hist1 approved, Hist2 approved for 4 of 10 Kg, Hist3 rejected"): the
   * lines whose review was written at that moment, read from that save in the audit log (a later decision on the
   * same line overwrites its review on the MR), else from the MR as it is now
   */
  mrDecidedLines(logs, mr, h) {
    const sameMoment = (a, b) => a && b && new Date(a).getTime() === new Date(b).getTime();
    const log = logs.find((l) => l.action === 'UPDATE' && (l.changedFields || []).includes('items') && Array.isArray(l.newData?.items)
      && l.newData.items.some((line) => sameMoment(line?.review?.at, h.at)));
    const lines = (log ? log.newData.items : mr.items || []).filter((line) => sameMoment(line?.review?.at, h.at));
    const WORDS = { approved: 'approved', rejected: 'rejected', hold: 'on hold' };
    return lines.map((line) => {
      const r = line.review || {};
      const cut = r.decision === 'approved' && Number.isFinite(Number(r.approvedQty)) && r.approvedQty !== null && r.approvedQty !== undefined;
      const unit = line.unit ? ` ${line.unit}` : '';
      return `${line.itemName} ${cut ? `approved for ${Number(r.approvedQty).toLocaleString('en-IN')} of ${Number(line.quantity || 0).toLocaleString('en-IN')}${unit}` : WORDS[r.decision] || r.decision}`;
    }).join(', ');
  }

  mrStep(from, to, newData = {}, mr) {
    const base = { kind: 'major', workflow: true };
    switch (to) {
      case 'pending_approval':
        return from === 'rejected'
          ? { ...base, type: 'resubmitted', text: 'resubmitted this for review' }
          : { ...base, type: 'submitted', text: 'submitted this for review' };
      case 'under_review':
        return { ...base, type: 'review_started', text: 'started the stock review' };
      case 'approved':
        if (from === 'closed') return { ...base, type: 'edited', text: 're-opened this' };
        if (from === 'partially_fulfilled' || from === 'fulfilled') return null;
        return { ...base, type: 'approved', text: 'Approved', comment: newData.approvalComment || undefined };
      case 'rejected':
        return { ...base, type: 'rejected', text: 'Rejected', comment: newData.rejectionReason || undefined };
      case 'closed':
        return { ...base, type: 'cancelled', text: 'Closed: nothing more is bought for it', comment: newData.closeReason || mr.closeReason || undefined };
      case 'partially_fulfilled':
        if (from === 'closed') return { ...base, type: 'edited', text: 're-opened this' };
        return { ...base, workflow: false, type: 'progress', text: (newData.approvedAt || mr.approvedAt) ? 'issued part of the material' : 'ordered part of the shortfall' };
      case 'fulfilled':
        return { ...base, workflow: false, type: 'progress', text: 'marked this fulfilled' };
      case 'cancelled':
        // Reason: its own field (newer MRs) or the old "Cancelled: <reason>" remarks
        return { ...base, type: 'cancelled', text: 'Cancelled', comment: newData.cancelReason || mr.cancelReason || this.cancelReason(newData.remarks) };
      default:
        return null;
    }
  }

  // ---------------------------------------------------------------- Vendor RFQ
  async buildRFQ(id) {
    const rfq = await VendorRFQ.findById(id)
      .populate('materialRequisition', 'requisitionNo')
      .populate('materialRequisitions', 'requisitionNo')
      .populate('selectedSupplier', 'supplierName')
      .populate('suppliers.supplier', 'supplierName')
      .lean();
    if (!rfq || rfq.status === 2) throw ApiError.notFound('Vendor RFQ not found');
    const logs = await this.loadAuditLogs('VendorRFQ', id);
    const entries = [];

    const createLog = logs.find((l) => l.action === 'CREATE');
    const mrNo = rfq.materialRequisition?.requisitionNo;
    // A combined RFQ serves several MRs (#9): all are named, the first is linked
    const mrNos = [...new Set([mrNo, ...(rfq.materialRequisitions || []).map((m) => m?.requisitionNo)].filter(Boolean))];
    entries.push({
      kind: 'major',
      type: 'created',
      actor: createLog?.userId || rfq.createdBy,
      at: createLog?.createdAt || rfq.createdAt,
      text: mrNos.length ? `created this for ${mrNos.join(', ')}` : 'created this',
      link: rfq.materialRequisition ? { type: 'mr', id: String(rfq.materialRequisition._id), label: mrNo } : undefined,
    });

    const steps = [];
    const supplierCount = (rfq.suppliers || []).length;
    // Who got the order: one supplier, or each supplier's share when the award was split ("Aryan 72 Sheets, Shree 50 Sheets").
    // As at the award (point-in-time rule): the names and quantities stored on the award (the audit entry of that step
    // when there is one), not the renamed master or the quantity a later PO edit left on the award
    const nameById = new Map((rfq.suppliers || []).map((e) => [String(e.supplier?._id || e.supplier), supplierOf(e).name || e.supplier?.supplierName]));
    const selectedTextOf = (awards = []) => {
      const awardedIds = [...new Set(awards.map((a) => String(a.supplier)))];
      const nameOf = (sid) => awards.map((a) => (String(a.supplier) === sid && a.supplierSnapshot?.name) || '').find(Boolean) || nameById.get(sid);
      return awardedIds.length > 1
        ? `split the order: ${awardedIds.map((sid) => {
          const qty = awards.filter((a) => String(a.supplier) === sid);
          const unit = rfq.items?.length === 1 ? ` ${rfq.items[0].unit || ''}`.trimEnd() : '';
          return `${nameOf(sid) || 'a supplier'} ${qty.length && unit ? `${qty.reduce((t, a) => t + (Number(a.awardedQty ?? a.quantity) || 0), 0)}${unit}` : ''}`.trim();
        }).join(', ')}`
        : `selected ${(awardedIds.length && nameOf(awardedIds[0])) || rfq.selectedSupplier?.supplierName || 'a supplier'}`;
    };
    const selectedText = selectedTextOf(rfq.awards || []);
    const statusLogs = logs.filter((l) => l.action === 'UPDATE' && (l.changedFields || []).includes('rfqStatus'));
    // "PO generated" back to "supplier selected" is no selection: a PO of this RFQ was cancelled, closed short or its
    // draft deleted (vendorRFQ.service releaseAwardsOfPo). Which PO: the one that left purchaseOrders, else the one a
    // new open award was released from (awards[].releasedFrom)
    const idsOf = (list, pick) => (Array.isArray(list) ? list : []).map(pick).filter(Boolean).map(String);
    const releasedBy = (log) => {
      const kept = idsOf(log.newData?.purchaseOrders, (x) => x);
      const gone = idsOf(log.previousData?.purchaseOrders, (x) => x).filter((x) => !kept.includes(x));
      const before = idsOf(log.previousData?.awards, (a) => a?.releasedFrom);
      return { gone, released: idsOf(log.newData?.awards, (a) => a?.releasedFrom).filter((x) => !before.includes(x)) };
    };
    const freedIds = statusLogs.filter((l) => l.previousData?.rfqStatus === 'po_generated' && l.newData?.rfqStatus === 'closed')
      .flatMap((l) => { const r = releasedBy(l); return [...r.gone, ...r.released]; });
    const freedPos = new Map(freedIds.length
      ? (await PurchaseOrder.find({ _id: { $in: [...new Set(freedIds)] } }).select('poNumber poStatus status cancellationReason').lean()).map((p) => [String(p._id), p])
      : []);
    const freedText = (log) => {
      const { gone, released } = releasedBy(log);
      const po = freedPos.get(gone[0] || released[0]);
      const name = po?.poNumber || 'the PO';
      if (po && po.status === 2) return { type: 'revision', text: `${po.poNumber ? `deleted the draft ${po.poNumber}` : 'deleted the draft PO'}: the selected quantity waits for Send for PO again` };
      if (po?.poStatus === 'cancelled') return { text: `${name} cancelled: its quantity is open again on this RFQ`, comment: po.cancellationReason || undefined };
      if (po && !gone.length) return { text: `${name} closed short: the rest of its quantity is open again on this RFQ` };
      return { text: 'a PO of this RFQ was cancelled or changed: its quantity is open again on this RFQ' };
    };
    statusLogs.forEach((log) => {
      const to = log.newData?.rfqStatus;
      const base = { kind: 'major', actor: log.userId, at: log.createdAt };
      if (to === 'sent') steps.push({ ...base, type: 'sent', workflow: true, text: `sent this to ${supplierCount} supplier${supplierCount === 1 ? '' : 's'}` });
      // reviewSide: selecting and the PO are Quotation Review's when the RFQ went through it (left out below)
      if (to === 'closed' && log.previousData?.rfqStatus === 'po_generated') steps.push({ ...base, type: 'cancelled', workflow: true, reviewSide: true, ...freedText(log) });
      else if (to === 'closed') steps.push({ ...base, type: 'selected', workflow: true, reviewSide: true, text: Array.isArray(log.newData?.awards) && log.newData.awards.length ? selectedTextOf(log.newData.awards) : selectedText, comment: log.newData?.selectionReason || rfq.selectionReason || undefined });
      if (to === 'cancelled') steps.push({ ...base, type: 'cancelled', workflow: true, text: 'Cancelled', comment: log.newData?.cancelReason || rfq.cancelReason || this.cancelReason(log.newData?.remarks || rfq.remarks) });
    });

    // Fallbacks for records without audit entries
    const sentAt = (rfq.suppliers || []).map((s) => s.sentAt).filter(Boolean).sort()[0];
    if (sentAt && !steps.some((s) => s.type === 'sent')) {
      // "Send to Suppliers" on the create form sends at creation time: that is the creator
      const actor = near(sentAt, rfq.createdAt) ? rfq.createdBy : null;
      steps.push({ kind: 'major', type: 'sent', workflow: true, actor, at: sentAt, text: `sent this to ${supplierCount} supplier${supplierCount === 1 ? '' : 's'}` });
    }
    if (rfq.selectedAt && !steps.some((s) => s.type === 'selected')) {
      steps.push({ kind: 'major', type: 'selected', workflow: true, reviewSide: true, actor: rfq.selectedBy, at: rfq.selectedAt, text: selectedText, comment: rfq.selectionReason || undefined });
    }
    if (rfq.rfqStatus === 'cancelled' && !steps.some((s) => s.type === 'cancelled')) {
      steps.push({ kind: 'major', type: 'cancelled', workflow: true, actor: rfq.updatedBy, at: rfq.updatedAt, text: 'Cancelled', comment: rfq.cancelReason || this.cancelReason(rfq.remarks) });
    }
    entries.push(...steps);

    // Purchase Orders generated from this RFQ (one per awarded supplier; read from the POs themselves)
    const poIds = [...new Set([rfq.purchaseOrder, ...(rfq.purchaseOrders || [])].filter(Boolean).map(String))];
    if (poIds.length) {
      const pos = await PurchaseOrder.find({ _id: { $in: poIds } }).select('poNumber createdBy createdAt').sort({ createdAt: 1 }).lean();
      pos.forEach((po) => entries.push({
        kind: 'major',
        type: 'po',
        workflow: true,
        reviewSide: true,
        actor: po.createdBy,
        at: po.createdAt,
        text: po.poNumber ? `generated ${po.poNumber}` : 'sent for PO (a draft PO was made)',
      }));
    }

    // Supplier quotes typed in by staff (quotes submitted on the supplier link come from the communication log)
    // Name and total as recorded: from the "recorded" log entry of that step (quotes recorded before it kept them: the
    // quote's own copy of the supplier, else the master, and its current total)
    const quotes = await VendorQuote.find({ vendorRFQ: id, status: { $ne: 2 }, submittedVia: { $ne: 'vendor_link' } })
      .populate('supplier', 'supplierName')
      .select('supplier supplierSnapshot grandTotal createdBy createdAt quoteStatus')
      .lean();
    const recordedLogs = new Map((rfq.communicationLog || []).filter((l) => l.type === 'quote_recorded' && l.quote).map((l) => [String(l.quote), l]));
    quotes.forEach((q) => {
      const log = recordedLogs.get(String(q._id));
      const name = log?.supplierName || supplierOf(q).name || 'a supplier';
      entries.push({
        kind: 'major',
        type: 'quote',
        actor: q.createdBy,
        at: q.createdAt,
        text: `recorded a quote from ${name} · ${inr(log?.amount ?? q.grandTotal)}`,
      });
    });

    // Went through Quotation Review (user decision 2026-10-25): the RFQ's history ends at "sent for Quotation Review"
    // (and a send back / cancel of the review); selecting the supplier and the PO are on the review's page, so their
    // status changes (supplier selected, PO generated) are left out here too
    const { QuotationReview } = require('../models');
    const viaReview = !!(await QuotationReview.exists({ vendorRFQ: rfq._id }));
    const REVIEW_STATUSES = ['closed', 'po_generated'];
    const ownLogs = viaReview
      ? logs.filter((l) => !(REVIEW_STATUSES.includes(l.newData?.rfqStatus) || REVIEW_STATUSES.includes(l.previousData?.rfqStatus)))
      : logs;
    entries.push(...this.communicationEntries(rfq));
    entries.push(...this.fieldChanges('rfq', ownLogs));
    this.addLastEdited(entries, rfq);
    return viaReview ? entries.filter((e) => !e.reviewSide) : entries;
  }

  /** Emails, reminders, link activity and supplier responses recorded on the RFQ */
  communicationEntries(rfq) {
    const supplierNames = new Map();
    (rfq.suppliers || []).forEach((s) => {
      // The name the RFQ went out under (its copy), else the master's
      const name = s.supplierSnapshot?.name || s.supplier?.supplierName;
      if (name) supplierNames.set(String(s.supplier?._id || s.supplier), name);
    });
    const nameOf = (log) => log.supplierName || supplierNames.get(String(log.supplier)) || 'a supplier';
    const staff = (log) => (log.automatic ? { actorName: 'System' } : { actor: log.by });
    const csOf = (log) => (String(log.detail || '').match(/CS-\d{4}-\d+/) || [''])[0];
    const vendor = (log) => ({ actorName: log.byName ? `${log.byName} (${nameOf(log)})` : nameOf(log) });

    return (rfq.communicationLog || []).map((log) => {
      const base = { kind: 'major', at: log.at };
      switch (log.type) {
        case 'email_sent':
          return { ...base, ...staff(log), type: 'email', text: `${log.automatic ? 'automatically ' : ''}emailed ${nameOf(log)}`, comment: log.detail };
        case 'email_failed':
          return { ...base, ...staff(log), type: 'email_failed', text: `could not email ${nameOf(log)}`, comment: log.detail };
        case 'reminder_sent':
          return { ...base, ...staff(log), type: 'reminder', text: `${log.automatic ? 'automatically ' : ''}reminded ${nameOf(log)}`, comment: log.detail };
        case 'reminder_failed':
          return { ...base, ...staff(log), type: 'email_failed', text: `could not remind ${nameOf(log)}`, comment: log.detail };
        case 'manual_sent':
          return { ...base, ...staff(log), type: 'link', text: 'chose to contact the suppliers outside the system', comment: log.detail };
        case 'link_opened':
          return { ...base, actorName: nameOf(log), kind: 'minor', type: 'viewed', text: 'opened the quotation page' };
        case 'link_regenerated':
          return { ...base, ...staff(log), type: 'link', text: `replaced the quotation link of ${nameOf(log)}`, comment: log.detail };
        case 'quote_submitted':
          return { ...base, ...vendor(log), type: 'quote', text: 'submitted a quotation online', comment: log.detail };
        case 'quote_revised':
          return { ...base, ...vendor(log), type: 'quote', text: 'revised the quotation online', comment: log.detail };
        case 'declined':
          return { ...base, ...vendor(log), type: 'declined', text: 'declined to quote', comment: log.detail };
        case 'deadline_extended':
          return { ...base, ...staff(log), type: 'deadline', text: 'changed the response deadline', comment: log.detail };
        case 'whatsapp_sent':
          return { ...base, ...staff(log), type: 'whatsapp', text: `${log.automatic ? 'automatically ' : ''}messaged ${nameOf(log)} on WhatsApp`, comment: log.detail };
        case 'whatsapp_failed':
          return { ...base, ...(log.by || log.automatic ? staff(log) : { actorName: 'WhatsApp' }), type: 'email_failed', text: `could not reach ${nameOf(log)} on WhatsApp`, comment: log.detail };
        case 'whatsapp_read':
          return { ...base, actorName: nameOf(log), kind: 'minor', type: 'viewed', text: 'read the WhatsApp message', comment: log.detail };
        case 'whatsapp_reply':
          return { ...base, ...vendor(log), type: 'whatsapp', text: 'replied on WhatsApp', comment: log.detail };
        case 'supplier_added':
          return { ...base, ...staff(log), type: 'supplier_added', text: `added ${nameOf(log)} to the RFQ`, comment: log.detail };
        case 'supplier_withdrawn':
          return { ...base, ...staff(log), type: 'withdrawn', text: `withdrew the RFQ from ${nameOf(log)}`, comment: log.detail };
        case 'quote_extended':
          return { ...base, ...vendor(log), type: 'quote', text: 'extended the validity of the quotation', comment: log.detail };
        case 'quote_extended_by_buyer':
          return { ...base, ...staff(log), type: 'quote', text: `recorded a validity extension from ${nameOf(log)}`, comment: log.detail };
        case 'extension_requested':
          return { ...base, ...staff(log), type: 'email', text: `asked ${nameOf(log)} to extend the quotation`, comment: log.detail };
        case 'revision_opened':
          return { ...base, ...staff(log), type: 'deadline', text: `reopened the quotation of ${nameOf(log)} for revision`, comment: log.detail };
        case 'selection_undone':
          return { ...base, ...staff(log), type: 'withdrawn', workflow: true, text: 'undid the supplier selection (choose again on Compare)', comment: log.detail };
        case 'award_dropped':
          return { ...base, ...staff(log), type: 'withdrawn', text: 'released an open award back to the MR (new RFQ)', comment: log.detail };
        case 'quote_removed':
          return { ...base, ...staff(log), type: 'withdrawn', text: `removed the quotation of ${nameOf(log)}`, comment: log.detail };
        // Quotation Review (CS) steps: their detail names the CS ("CS-2026-0001: Alpha selected")
        case 'qr_sent':
          return { ...base, ...staff(log), type: 'sent', workflow: true, text: `sent this for Quotation Review ${csOf(log)}`.trim(), comment: log.detail };
        case 'qr_selected':
          return { ...base, ...staff(log), reviewSide: true, type: 'selected', workflow: true, text: `${csOf(log)}: ${String(log.detail || '').replace(/^CS-\d{4}-\d+: /, '').replace(/: .*$/, '')}`, comment: log.detail };
        case 'qr_undone':
          return { ...base, ...staff(log), reviewSide: true, type: 'withdrawn', workflow: true, text: `${csOf(log)}: undid the supplier selection`, comment: log.detail };
        case 'qr_returned':
          return { ...base, ...staff(log), type: 'withdrawn', workflow: true, text: `${csOf(log)} sent back to the buyer`, comment: log.detail };
        case 'qr_sent_for_po':
          return { ...base, ...staff(log), reviewSide: true, type: 'po', workflow: true, text: `${csOf(log)}: sent for PO`, comment: log.detail };
        case 'qr_cancelled':
          return { ...base, ...staff(log), type: 'cancelled', workflow: true, text: `${csOf(log)} cancelled`, comment: log.detail };
        case 'qr_award_dropped':
          return { ...base, ...staff(log), reviewSide: true, type: 'withdrawn', text: `${csOf(log)}: released an open award back to the MR (new RFQ)`, comment: log.detail };
        case 'qr_reawarded':
          return { ...base, ...staff(log), reviewSide: true, type: 'selected', text: `${csOf(log)}: gave an open award to another supplier`, comment: log.detail };
        // A quotation changed by staff (rate / quantity / terms typed again): its detail says what changed
        case 'quote_edited':
        case 'quote_updated':
        case 'quote_changed':
          return { ...base, ...staff(log), type: 'quote', text: `changed the quotation of ${nameOf(log)}`, comment: log.detail };
        default:
          return null; // quote_recorded: already shown from the quote itself
      }
    }).filter(Boolean);
  }

  // ---------------------------------------------------------------- Quotation Review (CS)
  /**
   * The CS's own history (every action with who / when / why): sent for review (vN), selected (split), undo, sent
   * back (remark), sent for PO (the draft POs, numbered once submitted), cancelled, released / re-awarded
   */
  async buildQuotationReview(id) {
    const { QuotationReview } = require('../models');
    const cs = await QuotationReview.findById(id).populate('purchaseOrders', 'poNumber').lean();
    if (!cs) throw ApiError.notFound('Quotation Review not found');
    const rfqLink = { type: 'rfq', id: String(cs.vendorRFQ), label: cs.rfqNumber };
    const poNames = (ids = []) => {
      const byId = new Map((cs.purchaseOrders || []).map((p) => [String(p._id), p.poNumber]));
      const list = ids.map((x) => byId.get(String(x))).filter(Boolean);
      return list.length ? ` (${list.join(', ')})` : '';
    };
    return (cs.history || []).map((h) => {
      const base = { kind: 'major', actor: h.by, at: h.at, comment: h.comment || undefined };
      switch (h.type) {
        case 'sent_for_review':
          return { ...base, type: 'sent', workflow: true, text: `sent ${cs.rfqNumber} for review (version ${h.version || 1})`, link: rfqLink };
        case 'selected': {
          const names = h.detail?.suppliers || [];
          return { ...base, type: 'selected', workflow: true, text: names.length > 1 || h.detail?.split ? `split the award: ${names.join(', ')}` : `selected ${names[0] || 'a supplier'}` };
        }
        case 'selection_undone':
          return { ...base, type: 'withdrawn', workflow: true, text: 'undid the supplier selection' };
        case 'sent_back':
          return { ...base, type: 'withdrawn', workflow: true, text: 'sent it back to the buyer' };
        case 'sent_for_po':
          return { ...base, type: 'po', workflow: true, text: `sent it for PO${poNames(h.detail?.purchaseOrders)}` };
        case 'cancelled':
          return { ...base, type: 'cancelled', workflow: true, text: 'cancelled the review' };
        case 'award_dropped':
          return { ...base, type: 'withdrawn', text: 'released an open award back to the MR (new RFQ)' };
        case 'reawarded':
          return { ...base, type: 'selected', text: 'gave an open award to another supplier' };
        case 'status_changed':
          return { ...base, actorName: h.by ? undefined : 'System', type: 'revision', text: 'status follows the RFQ' };
        default:
          return { ...base, type: h.type, text: String(h.type).replace(/_/g, ' ') };
      }
    });
  }

  // ---------------------------------------------------------------- Purchase Order
  async buildPO(id) {
    const po = await PurchaseOrder.findById(id)
      .populate('linkedRfq', 'rfqNumber')
      .populate('materialRequisition', 'requisitionNo')
      .populate('supplier', 'supplierName')
      .lean();
    if (!po || po.status === 2) throw ApiError.notFound('Purchase Order not found');
    const logs = await this.loadAuditLogs('PurchaseOrder', id);
    const entries = [];
    const supplierName = po.supplier?.supplierName || 'the supplier';

    const createLog = logs.find((l) => l.action === 'CREATE');
    const source = po.linkedRfq ? `from ${po.linkedRfq.rfqNumber}` : po.materialRequisition ? `for ${po.materialRequisition.requisitionNo}` : '';
    entries.push({
      kind: 'major',
      type: 'created',
      actor: createLog?.userId || po.createdBy,
      at: createLog?.createdAt || po.createdAt,
      // The amount when it was created (later revisions change the current total)
      text: `created this${source ? ` ${source}` : ''} · ${inr((po.revisions || []).find((r) => r.revision === 0)?.totalAmount ?? po.totalAmount)}`,
      link: po.linkedRfq ? { type: 'rfq', id: String(po.linkedRfq._id), label: po.linkedRfq.rfqNumber } : po.materialRequisition ? { type: 'mr', id: String(po.materialRequisition._id), label: po.materialRequisition.requisitionNo } : undefined,
    });

    // Revision in force at a moment (revisions started up to then)
    const revisionAt = (at) => (po.revisions || []).filter((r) => r.replacedAt && new Date(r.replacedAt) <= new Date(at)).length;
    const revLabel = (at) => (revisionAt(at) ? `revision ${revisionAt(at)}` : 'this');

    // A receipt cancelled (grn.service cancelPosted) takes its GRN off po.grns and moves the status back with the
    // receipts (e.g. partly received → sent to supplier): told as that cancel, never as a send or a receipt
    const grnNos = new Map((await GRN.find({ purchaseOrder: po._id }).select('grnNumber').lean()).map((g) => [String(g._id), g.grnNumber]));
    const backTo = { sent_to_vendor: 'Sent to supplier', acknowledged: 'Confirmed by supplier', partially_received: 'Partly received' };

    // Workflow from status changes (supplier answers and revisions come from the communication log)
    logs.filter((l) => l.action === 'UPDATE' && (l.changedFields || []).includes('poStatus')).forEach((log) => {
      // Starting or discarding a revision: shown from the communication log with its reason
      if ((log.changedFields || []).includes('revision')) return;
      const from = log.previousData?.poStatus;
      const to = log.newData?.poStatus;
      const base = { kind: 'major', workflow: true, actor: log.userId, at: log.createdAt };
      const rev = revLabel(log.createdAt);
      const kept = (log.newData?.grns || []).map(String);
      const dropped = (log.changedFields || []).includes('grns') ? (log.previousData?.grns || []).map(String).filter((g) => !kept.includes(g)) : [];
      if (dropped.length && to !== 'cancelled') {
        const nos = dropped.map((g) => grnNos.get(g)).filter(Boolean);
        entries.push({ ...base, type: 'cancelled', text: `goods receipt ${nos.length ? nos.join(', ') : ''} cancelled${backTo[to] ? `: back to ${backTo[to]}` : ''}`.replace(/\s+/g, ' ') });
        return;
      }
      if (to === 'pending_approval') entries.push({ ...base, type: 'submitted', text: `submitted ${rev} for approval` });
      if (to === 'approved') {
        entries.push({
          ...base,
          type: 'approved',
          // A PO has no approval step (user decision 2026-10-23): submit approves it at once, whatever its value.
          // From pending approval: an older PO approved by an approver
          text: from !== 'draft' ? 'Approved' : `submitted ${rev} and approved it (POs have no approval step)`,
        });
      }
      if (to === 'draft' && from === 'pending_approval') entries.push({ ...base, type: 'rejected', text: 'Rejected', comment: log.newData?.rejectionReason || po.rejectionReason || undefined });
      // An approved PO (not sent yet) saved with changes: back to draft, approval cleared (purchaseOrder.service update)
      if (to === 'draft' && from === 'approved') entries.push({ ...base, type: 'revision', text: 'Approval cleared: edited after approval' });
      // Sent again after a rejection: the "reopened" log entry explains it
      if (to === 'sent_to_vendor' && from !== 'supplier_rejected') entries.push({ ...base, type: 'sent', text: `sent ${rev} to ${supplierName}` });
      if (to === 'acknowledged' && log.userId) entries.push({ ...base, type: 'approved', text: `recorded that ${supplierName} confirmed the order` });
      if (to === 'partially_received') entries.push({ ...base, type: 'received', text: 'received part of the goods' });
      if (to === 'received') entries.push({ ...base, type: 'received', text: 'received all the goods' });
      if (to === 'closed') entries.push({ ...base, type: 'received', text: 'closed the order: the rest will not come' });
      if (to === 'cancelled') entries.push({ ...base, type: 'cancelled', text: 'Cancelled', comment: po.cancellationReason || undefined });
    });

    const staff = (log) => ({ actor: log.by });
    const vendor = (log) => ({ actorName: log.byName ? `${log.byName} (${supplierName})` : supplierName });
    (po.communicationLog || []).forEach((log) => {
      const base = { kind: 'major', at: log.at };
      if (log.type === 'email_sent') entries.push({ ...base, ...staff(log), type: 'email', text: `emailed the PO to ${supplierName}`, comment: log.detail });
      if (log.type === 'email_failed' || log.type === 'cancel_email_failed') entries.push({ ...base, ...staff(log), type: 'email_failed', text: `could not email ${supplierName}`, comment: log.detail });
      if (log.type === 'cancel_email_sent') entries.push({ ...base, ...staff(log), type: 'email', text: `told ${supplierName} the PO is cancelled`, comment: log.detail });
      if (log.type === 'manual_sent') entries.push({ ...base, ...staff(log), type: 'link', text: 'chose to send the PO outside the system' });
      if (log.type === 'link_opened') entries.push({ ...base, actorName: supplierName, kind: 'minor', type: 'viewed', text: 'opened the purchase order' });
      if (log.type === 'confirmed') entries.push({ ...base, ...vendor(log), type: 'approved', text: 'confirmed the order', comment: log.detail });
      if (log.type === 'declined') entries.push({ ...base, ...vendor(log), type: 'declined', text: 'cannot accept the order', comment: log.detail });
      if (log.type === 'revision_started') entries.push({ ...base, ...staff(log), type: 'revision', text: 'started a revision of the order', comment: log.detail });
      if (log.type === 'revision_discarded') entries.push({ ...base, ...staff(log), type: 'revision', text: 'discarded the revision', comment: log.detail });
      if (log.type === 'whatsapp_sent') entries.push({ ...base, ...staff(log), type: 'whatsapp', text: `sent the PO to ${supplierName} on WhatsApp`, comment: log.detail });
      if (log.type === 'whatsapp_failed') entries.push({ ...base, ...(log.by ? staff(log) : { actorName: 'WhatsApp' }), type: 'email_failed', text: `could not reach ${supplierName} on WhatsApp`, comment: log.detail });
      if (log.type === 'whatsapp_read') entries.push({ ...base, actorName: supplierName, kind: 'minor', type: 'viewed', text: 'read the WhatsApp message', comment: log.detail });
      if (log.type === 'whatsapp_reply') entries.push({ ...base, actorName: log.byName || supplierName, type: 'whatsapp', text: 'replied on WhatsApp', comment: log.detail });
      if (log.type === 'reopened') entries.push({ ...base, ...staff(log), type: 'sent', text: `sent the order to ${supplierName} again unchanged`, comment: log.detail });
      // Hold notices go out after the commit (outbox worker), reminders from the hourly job: "System" when nobody clicked
      const sender = log.by ? staff(log) : { actorName: 'System' };
      if (log.type === 'hold_notice_sent') {
        const what = /^On-hold reminder/.test(log.detail || '') ? `reminded ${supplierName} that the order is still on hold`
          : /^Resume notice/.test(log.detail || '') ? `told ${supplierName} the order can go ahead` : `told ${supplierName} the order is on hold`;
        entries.push({ ...base, ...sender, type: 'hold', text: what, comment: log.detail });
      }
      if (log.type === 'hold_notice_failed') entries.push({ ...base, ...sender, type: 'email_failed', text: `could not tell ${supplierName} about the hold`, comment: log.detail });
      if (log.type === 'delivery_reminder_sent' || log.type === 'delivery_reminder_noted') entries.push({ ...base, ...sender, type: 'reminder', text: `reminded ${supplierName} about the delivery`, comment: log.detail });
      if (log.type === 'delivery_reminder_failed') entries.push({ ...base, ...sender, type: 'email_failed', text: `could not remind ${supplierName} about the delivery`, comment: log.detail });
    });

    // Hold / resume (e.g. the client's payment is pending): who and why, kept after the PO is resumed
    (po.holdHistory || []).forEach((h) => {
      const base = { kind: 'major', workflow: true, at: h.at, comment: h.reason || undefined };
      if (h.action === 'held') entries.push({ ...base, actor: h.by, type: 'hold', text: 'put this on hold' });
      if (h.action === 'resumed') entries.push({ ...base, actor: h.by, type: 'resumed', text: 'resumed this (off hold)' });
      // The order finished while on hold (received / closed / cancelled): the hold ended with it
      if (h.action === 'ended') entries.push({ ...base, workflow: false, actorName: 'System', type: 'resumed', text: 'ended the hold: the order is finished' });
    });

    entries.push(...this.fieldChanges('po', logs).filter((e) => e.change?.field !== 'poStatus'));
    this.addLastEdited(entries, po);
    return entries;
  }

  // ---------------------------------------------------------------- Purchase Return
  /** Every step of a return is in its communication log (created from the GRN, sent, supplier's answer, ...) */
  async buildPR(id) {
    const pr = await PurchaseReturn.findById(id)
      .populate('supplier', 'supplierName')
      .populate('purchaseOrder', 'poNumber')
      .populate('urgentRequisition', 'requisitionNo')
      .lean();
    if (!pr || pr.status === 2) throw ApiError.notFound('Purchase Return not found');
    const supplierName = pr.supplier?.supplierName || 'the supplier';
    const staff = (log) => ({ actor: log.by });
    const urgentLink = pr.urgentRequisition ? { type: 'mr', id: String(pr.urgentRequisition._id), label: pr.urgentRequisition.requisitionNo } : undefined;
    const entries = [];

    (pr.communicationLog || []).forEach((log) => {
      const base = { kind: 'major', at: log.at };
      const detail = log.detail || undefined;
      switch (log.type) {
        case 'created':
          entries.push({ ...base, ...staff(log), actor: log.by || pr.createdBy, type: 'created', text: 'created this from the quality check', comment: detail,
            link: pr.purchaseOrder ? { type: 'po', id: String(pr.purchaseOrder._id), label: pr.purchaseOrder.poNumber } : undefined });
          break;
        case 'email_sent':
          if (/^Marked as sent/.test(log.detail || '')) entries.push({ ...base, ...staff(log), type: 'link', text: `marked this as sent (shared with ${supplierName} outside the system)` });
          else if (/^Debit note/.test(log.detail || '')) entries.push({ ...base, ...(log.by ? staff(log) : { actorName: 'System' }), type: 'debit_note', text: `emailed the debit note to ${supplierName}`, comment: detail });
          else entries.push({ ...base, ...staff(log), type: 'email', text: `emailed the return to ${supplierName}`, comment: detail });
          break;
        case 'email_failed':
          entries.push({ ...base, ...(log.by ? staff(log) : { actorName: 'System' }), type: 'email_failed', text: `could not email ${supplierName}`, comment: detail });
          break;
        case 'link_opened':
          entries.push({ ...base, actorName: supplierName, kind: 'minor', type: 'viewed', text: 'opened the return page' });
          break;
        case 'decision': {
          const isReplacement = /^Replacement/.test(log.detail || '');
          const who = log.by ? staff(log) : { actorName: log.byName ? `${log.byName} (${supplierName})` : supplierName };
          const what = isReplacement ? 'replacement goods' : 'a debit note';
          entries.push({ ...base, ...who, type: isReplacement ? 'replacement' : 'debit_note',
            text: log.by ? `recorded that ${supplierName} chose ${what}` : `chose ${what}`, comment: detail,
            link: isReplacement ? undefined : urgentLink });
          break;
        }
        case 'decision_changed':
          entries.push({ ...base, ...staff(log), type: 'debit_note', text: 'switched the rest of the replacement to a debit note', comment: detail, link: urgentLink });
          break;
        case 'reminder_sent':
          entries.push({ ...base, ...staff(log), type: 'reminder', text: `reminded ${supplierName} about the replacement`, comment: detail });
          break;
        case 'goods_returned':
          entries.push({ ...base, ...staff(log), type: 'goods_returned', text: `sent the rejected goods back to ${supplierName}`, comment: detail });
          break;
        case 'replacement_received':
          entries.push({ ...base, ...staff(log), type: 'received', text: 'received replacement goods', comment: detail });
          break;
        case 'debit_note_settled':
          entries.push({ ...base, ...staff(log), type: 'approved', text: 'settled the debit note', comment: detail });
          break;
        case 'cancelled':
          entries.push({ ...base, ...staff(log), type: 'cancelled', text: 'Cancelled', comment: detail });
          break;
        // Finished with nothing owed (e.g. goods beyond the order, only taken back): closed by the system or a person
        case 'closed':
          entries.push({ ...base, ...(log.by ? staff(log) : { actorName: 'System' }), type: 'received', text: 'closed this', comment: detail });
          break;
        default:
          break;
      }
    });
    return entries;
  }

  // ---------------------------------------------------------------- GRN / Issue / Adjustment / Debit Note
  /**
   * Documents whose history is their audit log: "created", one entry per status change (worded per doctype),
   * the labelled field changes, "last edited". `say(from, to, log, doc)` returns { type, text, comment } or null;
   * `more(logs, doc)` returns any further steps of the doctype.
   */
  async buildFromStatusLog({ Model, modelName, statusField, id, notFound, say, labels = {}, populate = [], more = null }) {
    let query = Model.findById(id);
    populate.forEach(([path, select]) => { query = query.populate(path, select); });
    const doc = await query.lean();
    if (!doc || doc.status === 2) throw ApiError.notFound(notFound);
    const logs = await this.loadAuditLogs(modelName, id);
    const createLog = logs.find((l) => l.action === 'CREATE');
    const entries = [{ kind: 'major', type: 'created', actor: createLog?.userId || doc.createdBy, at: createLog?.createdAt || doc.createdAt, text: 'created this' }];
    logs.filter((l) => l.action === 'UPDATE' && (l.changedFields || []).includes(statusField)).forEach((log) => {
      const from = log.previousData?.[statusField];
      const to = log.newData?.[statusField];
      if (!to || from === to) return;
      const said = say(from, to, log, doc);
      if (said) entries.push({ kind: 'major', workflow: true, actor: log.userId, at: log.createdAt, ...said });
    });
    // Field changes of the labelled fields (the status itself is told above)
    const statusLabels = {};
    const labelled = { ...labels };
    const saved = FIELD_LABELS[modelName];
    FIELD_LABELS[modelName] = labelled;
    STATUS_LABELS[modelName] = statusLabels;
    try {
      entries.push(...this.fieldChanges(modelName, logs).filter((e) => e.change?.field !== statusField));
    } finally {
      if (saved) FIELD_LABELS[modelName] = saved; else delete FIELD_LABELS[modelName];
      delete STATUS_LABELS[modelName];
    }
    if (more) entries.push(...more(logs, doc));
    this.addLastEdited(entries, doc);
    return entries;
  }

  async buildGRN(id) {
    return this.buildFromStatusLog({
      Model: GRN, modelName: 'GRN', statusField: 'grnStatus', id, notFound: 'GRN not found',
      labels: { receiptDate: 'receipt date', challanNumber: 'challan number', challanDate: 'challan date', supplierInvoiceNo: 'supplier invoice', vehicleNumber: 'vehicle', transporterName: 'transporter', lrNumber: 'LR number', remarks: 'remarks' },
      say: (from, to, log, grn) => {
        const rejected = (grn.items || []).reduce((t, l) => t + (l.rejectedQty || 0), 0);
        // Reset QC (grn.service resetQC): a checked GRN back to "pending QC" is the inspector's undo, not a submit
        if (to === 'pending_qc' && ['qc_passed', 'qc_failed'].includes(from)) return { type: 'revision', text: 'reset the quality check' };
        if (to === 'pending_qc') return { type: 'submitted', text: 'submitted this for quality check' };
        const accepted = (grn.items || []).reduce((t, l) => t + (l.acceptedQty || 0), 0);
        if (to === 'qc_passed') return { type: 'approved', text: rejected > 0 ? `completed the quality check: ${accepted} accepted, ${rejected} rejected` : 'passed the quality check', comment: grn.qualityCheckNotes || undefined };
        if (to === 'qc_failed') return { type: 'rejected', text: `failed the quality check: ${rejected} rejected`, comment: grn.qualityCheckNotes || undefined };
        if (to === 'posted') return { type: 'received', text: rejected > 0 ? 'posted this: accepted goods to stock, rejected goods to quarantine' : 'posted this to stock' };
        if (to === 'draft' && from !== 'draft') return { type: 'revision', text: 'reset the quality check' };
        if (to === 'cancelled') return { type: 'cancelled', text: 'Cancelled', comment: this.cancelReason(log.newData?.remarks || grn.remarks) };
        return null;
      },
    });
  }

  async buildIssue(id) {
    return this.buildFromStatusLog({
      Model: MaterialIssue, modelName: 'MaterialIssue', statusField: 'issueStatus', id, notFound: 'Material Issue not found',
      labels: { issueDate: 'issue date', issuedTo: 'issued to', operator: 'operator', department: 'department', remarks: 'remarks' },
      say: (from, to, log, issue) => {
        if (to === 'issued') return { type: 'approved', text: 'issued the material' };
        if (to === 'partially_returned') return { type: 'received', text: 'recorded a return of part of the material' };
        if (to === 'returned') return { type: 'received', text: 'recorded the return of all the material' };
        if (to === 'cancelled') return { type: 'cancelled', text: 'Cancelled', comment: this.cancelReason(log.newData?.remarks || issue.remarks) };
        return null;
      },
    });
  }

  async buildAdjustment(id) {
    return this.buildFromStatusLog({
      Model: StockAdjustment, modelName: 'StockAdjustment', statusField: 'adjustmentStatus', id, notFound: 'Stock Adjustment not found',
      labels: { adjustmentDate: 'date', adjustmentType: 'type', reasonCode: 'reason', reasonDescription: 'reason details', remarks: 'remarks' },
      say: (from, to, log, adj) => {
        if (to === 'pending_approval') return { type: 'submitted', text: 'submitted this for approval' };
        if (to === 'approved') return { type: 'approved', text: from === 'pending_approval' ? 'Approved' : 'submitted this (approved automatically, below the approval limit)' };
        if (to === 'rejected') return { type: 'rejected', text: 'Rejected', comment: log.newData?.rejectionReason || adj.rejectionReason || undefined };
        if (to === 'posted') return { type: 'received', text: `posted this to stock · ${inr(adj.totalValue)}` };
        if (to === 'cancelled') return { type: 'cancelled', text: 'Cancelled', comment: this.cancelReason(log.newData?.remarks || adj.remarks) };
        return null;
      },
    });
  }

  async buildDebitNote(id) {
    return this.buildFromStatusLog({
      Model: DebitNote, modelName: 'DebitNote', statusField: 'debitNoteStatus', id, notFound: 'Debit Note not found',
      populate: [['supplier', 'supplierName']],
      labels: { debitNoteDate: 'date', dueDate: 'due date', remarks: 'remarks', settledAmount: 'settled amount' },
      say: (from, to, log, dn) => {
        const supplierName = dn.supplier?.supplierName || 'the supplier';
        if (to === 'sent') return { type: 'sent', text: `sent this to ${supplierName}` };
        if (to === 'accepted') return { type: 'approved', text: `recorded that ${supplierName} accepted the debit note` };
        if (to === 'disputed') return { type: 'declined', text: `recorded that ${supplierName} disputes the debit note`, comment: log.newData?.settlementRemarks || undefined };
        if (to === 'partially_settled') return { type: 'received', text: `recorded a part settlement · ${inr(log.newData?.settledAmount ?? dn.settledAmount)} settled so far` };
        if (to === 'settled') return { type: 'received', text: `settled this · ${inr(dn.totalAmount)}` };
        if (to === 'cancelled') return { type: 'cancelled', text: 'Cancelled', comment: log.newData?.cancellationReason || dn.cancellationReason || undefined };
        return null;
      },
    });
  }

  /**
   * Gate entry (the truck at the gate): recorded, header / challan changes, linked to a PO, received by a GRN (or
   * opened again when that GRN was cancelled), sent back at the gate, cancelled
   */
  async buildGateEntry(id) {
    return this.buildFromStatusLog({
      Model: GateEntry, modelName: 'GateEntry', statusField: 'entryStatus', id, notFound: 'Gate entry not found',
      populate: [['purchaseOrder', 'poNumber'], ['grn', 'grnNumber']],
      labels: {
        gateInAt: 'gate-in time', vehicleNumber: 'vehicle', driverName: 'driver', driverPhone: 'driver phone', transporterName: 'transporter',
        lrNumber: 'LR number', challanNumber: 'challan number', challanDate: 'challan date', supplierInvoiceNo: 'supplier invoice',
        supplierInvoiceDate: 'supplier invoice date', numberOfPackages: 'packages', items: 'challan lines', remarks: 'remarks',
      },
      say: (from, to, log, ge) => {
        if (to === 'received') {
          const grnNumber = String(log.newData?.grn || '') === String(ge.grn?._id || '') ? ge.grn?.grnNumber : null;
          return { type: 'received', text: grnNumber ? `received the goods on ${grnNumber}` : 'received the goods on a GRN',
            link: grnNumber ? { type: 'grn', id: String(ge.grn._id), label: grnNumber } : undefined };
        }
        if (to === 'open' && from === 'received') return { type: 'revision', text: 'opened this again (its GRN was cancelled)' };
        if (to === 'returned') return { type: 'declined', text: 'sent the delivery back at the gate', comment: log.newData?.returnReason || ge.returnReason || undefined };
        if (to === 'cancelled') return { type: 'cancelled', text: 'Cancelled', comment: log.newData?.returnReason || ge.returnReason || undefined };
        return null;
      },
      // An unordered delivery linked to a PO (#34): one step, not only "changed the value of ..."
      more: (logs, ge) => logs.filter((l) => l.action === 'UPDATE' && l.previousData?.unordered === true && l.newData?.unordered === false).map((log) => {
        const poNumber = String(log.newData?.purchaseOrder || '') === String(ge.purchaseOrder?._id || '') ? ge.purchaseOrder.poNumber : null;
        return { kind: 'major', workflow: true, type: 'po', actor: log.userId, at: log.createdAt, text: poNumber ? `linked this to ${poNumber}` : 'linked this to a purchase order',
          link: poNumber ? { type: 'po', id: String(ge.purchaseOrder._id), label: poNumber } : undefined };
      }),
    });
  }

  cancelReason(remarks) {
    if (!remarks) return undefined;
    return String(remarks).replace(/^Cancelled:\s*/i, '') || undefined;
  }

  /** "X last edited this" when the latest save is not already explained by another entry */
  addLastEdited(entries, doc) {
    if (!doc.updatedAt || near(doc.updatedAt, doc.createdAt)) return;
    const covered = entries.some((e) => near(e.at, doc.updatedAt) && (!doc.updatedBy || !e.actor || idOf(e.actor) === idOf(doc.updatedBy)));
    if (covered) return;
    entries.push({ kind: 'major', type: 'edited', actor: doc.updatedBy, at: doc.updatedAt, text: 'last edited this' });
  }

  /** Replace actor ids with { id, name } */
  async attachActors(entries) {
    const ids = [...new Set(entries.map((e) => idOf(e.actor)).filter((v) => v && mongoose.Types.ObjectId.isValid(v)))];
    const User = mongoose.model('User');
    const users = ids.length ? await User.find({ _id: { $in: ids } }).select('name userName').lean() : [];
    const names = new Map(users.map((u) => [String(u._id), u.name || u.userName || 'Unknown user']));
    entries.forEach((e) => {
      // Suppliers (and automatic jobs) are not users: their name is given directly
      if (e.actorName) {
        e.actor = { id: null, name: e.actorName, external: true };
        delete e.actorName;
        e.at = e.at ? new Date(e.at).toISOString() : null;
        return;
      }
      const actorId = idOf(e.actor);
      e.actor = actorId ? { id: actorId, name: names.get(actorId) || 'Unknown user' } : null;
      e.at = e.at ? new Date(e.at).toISOString() : null;
    });
  }
}

module.exports = new ActivityService();
