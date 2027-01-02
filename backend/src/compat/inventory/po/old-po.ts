import { WAITING_FOR_WHATSAPP } from '../../../integration/messaging/outbound.service';
import { versionOf } from '../../compat-version';
import { stateNameOfCode } from '../../../core/tax/indian-states';
import { conditionsOn, mongoIds, oldCode, OldListQuery } from '../../compat-shapes';

/**
 * Purchase orders as the current app answers them (main:backend/modules/inventory/models/purchaseOrder.model.js and
 * purchaseOrder.service.js), from the platform's PoService.get / InventoryListsService.pos (pure: no database).
 *
 * What the platform has no such thing for is answered TRUE and empty: no revisions (revision 0, revisions []), no
 * approval (requiresApproval false), no supplier confirmation (supplierResponse pending), no delivery schedules, no
 * rate contracts, no supplier link views counted here.
 */

type Row = Record<string, unknown>;
const round = (n: number, d = 3) => Math.round(n * 10 ** d) / 10 ** d;
const round2 = (n: number) => Math.round(n * 100) / 100;

/** The current app's poStatus: draft, sent_to_vendor, partially_received, received, closed, cancelled */

/** The platform's PO source as the current app's source.kind (poSource.js): a direct PO is its 'manual' */
export const oldSourceKind = (source: unknown): unknown => (source === 'direct' ? 'manual' : source);
/** A sent version of a PO as the current app's revisions[].snapshot: its lines and totals as they were sent */
const versionSnapshot = (head: Record<string, unknown>, lines: Row[], po: Row) => {
  const supplier = (head.supplierSnapshot ?? {}) as Record<string, unknown>;
  const charges = ['freightCharges', 'packingCharges', 'otherCharges'].reduce((t, k) => t + (Number(head[k]) || 0), 0);
  return {
    items: lines.map((l) => ({ itemName: l.itemName, quantity: l.quantity, unit: l.uom, rate: l.rate, gstPercent: l.gstPercent, hsnCode: l.hsnCode ?? null, amount: l.amount, taxableAmount: l.taxableAmount })),
    subtotal: head.taxableAmount ?? null, taxableAmount: head.taxableAmount ?? null, cgstAmount: head.cgstAmount ?? 0, sgstAmount: head.sgstAmount ?? 0, igstAmount: head.igstAmount ?? 0,
    totalAmount: head.totalAmount ?? null, chargesAmount: charges, discountAmount: 0, isInterState: !!po.isInterState,
    expectedDeliveryDate: head.deliveryDate ?? null, supplierGstNo: (supplier.gstin as string) ?? null,
    supplierSnapshot: { name: supplier.name ?? null, gstNo: supplier.gstin ?? null, address: supplier.address ?? null, email: supplier.email ?? null, phoneNo: supplier.phone ?? null },
  };
};

export const oldPoStatus = (status: string): string => oldCode('po', status);

/** The current app's "Draft PO" for a PO with no number yet (services/poLabel.js) */
export const poLabelOf = (number: string | null | undefined) => number || 'Draft PO';

export interface PlatformPoLine {
  id: string; lineNo: number; itemId: string; itemName: string; stockUom: string; mrLineId: string | null; rfqLineId: string | null; quantity: number; uom: string;
  quantityStock: number; factor: number; rate: number; rateLocked: boolean; discountPercent: number; gstPercent: number; taxableAmount: number; gstAmount: number; amount: number;
  receivedStock: number; closedShortStock: number; receivedQty?: number; closedShortQty?: number; status: string; hsnCode?: string | null;
  /** Its own delivery date, else the PO's */
  deliveryDate?: string | null;
}

export interface LineItem { itemType: string; code: string; hsnCode?: string | null; /** A paper's quality, GSM and size */ specification?: string | null }

/** A PO line as the current app's items[]: quantities in the line's unit; received / closed short too */
export const oldPoLine = (l: PlatformPoLine, item: LineItem | undefined, isInterState: boolean) => {
  const factor = l.factor;
  const inLineUnit = (stock: number) => (factor > 0 ? round(stock / factor) : 0);
  // As the PO line keeps them in its own unit (SAP: the PO history in the order unit), else from the stock figures
  const receivedQty = l.receivedQty ?? inLineUnit(l.receivedStock);
  const shortClosedQty = l.closedShortQty ?? inLineUnit(l.closedShortStock);
  const half = round2(l.gstAmount / 2);
  const itemType = item?.itemType ?? 'other';
  return {
    _id: l.id, id: l.id, lineNo: l.lineNo, itemType,
    // The current app's lines point at their Paper / InkAndChemical master; the platform's one item master for every type
    item: l.itemId, itemModel: itemType === 'paper' ? 'Paper' : itemType === 'ink' ? 'InkAndChemical' : null, itemCode: item?.code ?? null, itemName: l.itemName,
    specification: item?.specification || null, hsnCode: l.hsnCode ?? item?.hsnCode ?? null, quantity: l.quantity, unit: l.uom, rate: l.rate, rateLocked: l.rateLocked, gstPercent: l.gstPercent, discountPercent: l.discountPercent,
    taxableAmount: l.taxableAmount, cgstAmount: isInterState ? 0 : half, sgstAmount: isInterState ? 0 : round2(l.gstAmount - half), igstAmount: isInterState ? l.gstAmount : 0, amount: l.amount,
    conversionFactor: round(factor, 6), stockUom: l.stockUom,
    // A line ordered from a quote can't order more than it was made with (PoService.update)
    quotedQty: l.quantity,
    receivedQty, shortClosedQty, pendingQty: Math.max(0, round(l.quantity - receivedQty - shortClosedQty)),
    // Its own delivery date (report 2026-12-01 item 18), and when what is still to come is due
    deliveryDate: l.deliveryDate ?? null,
    lineStatus: l.status === 'closed' ? 'closed_short' : l.status, deliverySchedule: [], nextDue: ['open', 'partially_received'].includes(l.status) ? l.deliveryDate ?? null : null, sources: [],
    mrItemId: l.mrLineId, mrItemIndex: null, rfqItemId: l.rfqLineId,
  };
};

export interface PoExtras {
  supplier: Row | null;
  items: Map<string, LineItem>;
  mrs: { id: string; number: string | null; requiredBy: string | null }[];
  /** By MR line: the job (or MR) it was bought for, since cancelled */
  jobCancelled?: Map<string, { job: string | null; mr: string | null }>;
  /** By MR line: the jobs (work orders) it buys for and how much of it each (stock units): the work order tag */
  forJobs?: Map<string, { job: string; quantity: number }[]>;
  rfqNumber: string | null;
  review: { id: string; number: string | null; status: string } | null;
  grns: { id: string; number: string | null; status: string }[];
  /** By PO line: what GRNs not yet checked (a draft, at QC) are receiving, in the line's unit, and their numbers */
  openGrns?: Map<string, { quantity: number; numbers: string }>;
  createdBy: unknown; createdAt: unknown; updatedAt: unknown;
  heldBy: unknown;
  cancelled: { by: unknown; at: unknown; reason: string | null } | null;
  overdue: { dueDate: string; daysLate: number } | null;
  /** The versions sent (po_versions), oldest first: the earlier ones are the current app's revisions[] */
  versions?: { revision: number; reason: string | null; head: unknown; lines: unknown; sentVia: string | null; sentAt: unknown }[];
  messages: { channel: string; status: string; recipient: string | null; cc: unknown; sentAt: unknown; lastError: string | null; deliveredAt: unknown; readAt: unknown }[];
  /** Its files (S5c, the current app's attachments[]) */
  attachments?: Row[];
  /** The cancelled PO this one amends (S5c, the current app's amendedFrom) */
  amendedFrom?: { id: string; number: string | null } | null;
  /** Delivery reminders sent or noted (S5c, the current app's communicationLog delivery_reminder*, lastReminderAt) */
  reminders?: { type: string; at: unknown; detail: string | null; by: unknown }[];
}

/** The supplier's copy on the PO in the current app's words (gstNo, state …): the frozen copy once sent, the master's while a draft */
export const oldSupplierSnapshot = (snap: Row | null, live: Row | null) => {
  const s = snap ?? live ?? {};
  return {
    name: s.name ?? null, code: s.code ?? null, gstNo: s.gstin ?? null, gstRegistrationType: s.gstRegistrationType ?? null,
    state: stateNameOfCode(s.stateCode as string | null) ?? (live?.state as string | null) ?? null, city: s.city ?? null, pincode: s.pincode ?? null,
    address: s.address ?? null, email: s.email ?? null, phone: s.phone ?? null,
  };
};

const message = (rows: PoExtras['messages'], channel: string) => {
  const own = rows.filter((m) => m.channel === channel);
  const last = own[own.length - 1];
  const sent = own.filter((m) => m.status === 'sent');
  // queued: the outbox sends it after the commit (the current app's "sending"); skipped (not allowed, WhatsApp off): failed
  const status = !last ? 'not_sent' : last.status === 'queued' ? 'sending' : last.status === 'sent' ? 'sent' : 'failed';
  const cc = Array.isArray(last?.cc) ? last?.cc : typeof last?.cc === 'string' && last.cc ? last.cc.split(',').map((c) => c.trim()) : [];
  return { last, status, count: sent.length, sentAt: sent[sent.length - 1]?.sentAt ?? null, cc };
};

/** The PO as the current app's GET /:id answers it (populated: supplier, MR, RFQ, review, GRNs, users) */
export const oldPo = (po: Row & { lines: PlatformPoLine[] }, x: PoExtras) => {
  const lines = po.lines.map((l) => {
    const line = oldPoLine(l, x.items.get(l.itemId), !!po.isInterState);
    // Still open to receive (owner 2026-11-16): what is pending less what GRNs not yet checked already hold (the server
    // refuses more: GrnService.lineValues); a new GRN offers this, and names those GRNs
    const open = x.openGrns?.get(l.id);
    const inOpenGrnsQty = open ? round(open.quantity) : 0;
    return {
      ...line, jobCancelled: (l.mrLineId && x.jobCancelled?.get(l.mrLineId)) || null,
      forJobs: (l.mrLineId && x.forJobs?.get(l.mrLineId)) || [],
      inOpenGrnsQty, openGrnNumbers: open?.numbers ?? null, openToReceiveQty: Math.max(0, round(line.pendingQty - inOpenGrnsQty)),
    };
  });
  const subtotal = round2(po.lines.reduce((t, l) => t + l.quantity * l.rate, 0));
  const taxable = Number(po.taxableAmount) || 0;
  const charges = round2((Number(po.freightCharges) || 0) + (Number(po.packingCharges) || 0) + (Number(po.otherCharges) || 0));
  const gst = round2((Number(po.cgstAmount) || 0) + (Number(po.sgstAmount) || 0) + (Number(po.igstAmount) || 0));
  const live = x.supplier;
  const snapshot = oldSupplierSnapshot(po.supplierSnapshot as Row | null, live ? { ...live, name: live.name } : null);
  const held = !!po.onHold && !['received', 'closed', 'cancelled'].includes(String(po.status));
  const rfq = po.rfqId ? { _id: po.rfqId, rfqNumber: x.rfqNumber } : null;
  const email = message(x.messages, 'email');
  const wa = message(x.messages, 'whatsapp');
  const via = po.sentVia as string | null;
  const [mr] = x.mrs;
  return mongoIds({
    // A revision being prepared is the current app's draft of a numbered PO (docstatus 1, revision n)
    // A draft has no number: the current app leaves poNumber out (undefined), not null
    _id: po.id, id: po.id, poNumber: po.number ?? undefined, label: poLabelOf(po.number as string | null), poStatus: po.revisionOpen ? 'draft' : oldPoStatus(String(po.status)),
    // ERPNext's word and per_received (owner 2026-12-01)
    statusWord: po.statusWord ?? null, perReceived: po.perReceived ?? 0, docstatus: po.status === 'draft' ? 0 : po.status === 'cancelled' ? 2 : 1,
    companyId: po.companyId, plantId: po.plantId,
    supplier: live ? {
      _id: live.id, supplierName: live.name, supplierCode: live.code ?? null, email: live.email ?? null, concernPersonEmail: live.contactEmail ?? null, phoneNo: live.phone ?? null,
      gstNo: live.gstin ?? null, state: live.state ?? null, officeAddress: live.address ?? null, factoryAddress: live.factoryAddress ?? null, concernPersonName: live.contactName ?? null,
      concernPersonPhoneNo: live.contactPhone ?? null, whatsappNumber: live.whatsappNumber ?? null, whatsappGroupId: live.whatsappGroupId ?? null, whatsappConsent: live.whatsappConsent ?? null,
    } : po.supplierId,
    supplierName: snapshot.name ?? po.supplierName, supplierSnapshot: snapshot,
    companySnapshot: po.companySnapshot ? { ...(po.companySnapshot as Row), gstNo: (po.companySnapshot as Row).gstin ?? null } : null,
    supplierGstNo: snapshot.gstNo, supplierAddress: snapshot.address, contactPerson: po.contactPerson ?? live?.contactName ?? null, contactPhone: po.contactPhone ?? live?.contactPhone ?? live?.phone ?? null,
    gstRegistrationType: snapshot.gstRegistrationType, placeOfSupply: snapshot.state,
    materialRequisition: mr ? { _id: mr.id, requisitionNo: mr.number, requiredDate: mr.requiredBy } : null,
    materialRequisitions: x.mrs.map((m) => ({ _id: m.id, requisitionNo: m.number, requiredDate: m.requiredBy })),
    // linkedRfq: only a PO of the RFQ's own award (the current app); an earlier RFQ's quote reused is source.rfq
    linkedRfq: po.source === 'rfq' ? rfq : null,
    amendedFrom: x.amendedFrom ? { _id: x.amendedFrom.id, poNumber: x.amendedFrom.number } : null,
    attachments: x.attachments ?? [],
    quotationReview: x.review ? { _id: x.review.id, csNumber: x.review.number, status: oldCode('quotationReview', x.review.status) } : null,
    sourceQuote: po.sourceQuoteId ? { _id: po.sourceQuoteId, quoteNumber: po.sourceRef ?? null, vendorRFQ: rfq } : null,
    source: { kind: oldSourceKind(po.source), rfq: po.source === 'old_quote' ? rfq : null, reason: po.sourceReason ?? null, ref: po.source === 'old_quote' ? null : po.sourceRef ?? null },
    items: lines,
    subtotal, discountPercent: po.discountPercent, discountAmount: round2(subtotal - taxable), taxableAmount: taxable,
    cgstAmount: po.cgstAmount, sgstAmount: po.sgstAmount, igstAmount: po.igstAmount, totalGstAmount: gst, isInterState: !!po.isInterState,
    freightCharges: po.freightCharges, packingCharges: po.packingCharges, otherCharges: po.otherCharges, chargesAmount: charges, totalAmount: po.totalAmount, itcEligible: null,
    expectedDeliveryDate: po.deliveryDate ?? null, modeOfTransport: po.modeOfTransport ?? null, paymentTerms: po.paymentTerms, termsLocked: !!po.termsLocked,
    deliverToVendor: po.deliverToSupplierId ? { _id: po.deliverToSupplierId, supplierName: (po.deliverTo as Row | null)?.name ?? null } : null, deliverToKind: po.deliverToKind ?? null,
    deliveryAddress: null, termsAndConditions: null, specialInstructions: null, authorizedSignatory: null, poValidity: null, remarks: po.remarks ?? null,
    requiresApproval: false, revision: Number(po.revision ?? 0), revisionReason: po.revisionReason ?? null,
    // The versions sent before the current one, as they were (point in time)
    revisions: (x.versions ?? []).filter((v) => v.revision < Number(po.revision ?? 0)).map((v) => {
      const head = v.head as Record<string, unknown>;
      return {
        // Why and when it was replaced: the revision that followed it (the current app's revisions[].replacedReason / replacedAt)
        revision: v.revision, reason: v.reason,
        replacedReason: (x.versions ?? []).find((n) => n.revision === v.revision + 1)?.reason ?? (v.revision + 1 === Number(po.revision ?? 0) ? po.revisionReason ?? null : null),
        replacedAt: (x.versions ?? []).find((n) => n.revision === v.revision + 1)?.sentAt ?? null, sentAt: v.sentAt, sentVia: v.sentVia, expectedDeliveryDate: head.deliveryDate ?? null, totalAmount: head.totalAmount ?? null,
        subtotal: head.taxableAmount ?? null, items: (v.lines as Row[]).map((l) => ({ itemName: l.itemName, quantity: l.quantity, unit: l.uom, rate: l.rate, gstPercent: l.gstPercent, totalAmount: l.amount })),
        // The version as it was sent (its "View" and PDF read only this, never today's figures)
        snapshot: versionSnapshot(head, v.lines as Row[], po),
      };
    }),
    holdHistory: [], communicationLog: (x.reminders ?? []).map((r) => ({ type: r.type, at: r.at, createdAt: r.at, detail: r.detail, by: r.by })),
    hold: { active: held, reason: held ? po.holdReason ?? null : null, by: held ? x.heldBy : null, at: held ? po.heldAt ?? null : null, reminders: 0, remindedAt: null },
    supplierResponse: { status: 'pending' }, confirmedDeliveryDate: null, vendorAcknowledgedAt: null, vendorReferenceNo: null,
    sentToVendorAt: po.sentAt ?? null, sentVia: via,
    emailStatus: email.status, emailTo: email.last?.recipient ?? null, emailCc: email.cc, emailSentAt: email.sentAt, emailCount: email.count, emailError: email.status === 'failed' ? email.last?.lastError ?? null : null,
    waStatus: wa.status === 'sending' && wa.last?.lastError === WAITING_FOR_WHATSAPP ? 'waiting' : wa.status, waTo: wa.last?.recipient ?? null, waSentAt: wa.sentAt, waCount: wa.count, waError: wa.status === 'failed' ? wa.last?.lastError ?? null : null,
    waDeliveredAt: wa.last?.deliveredAt ?? null, waReadAt: wa.last?.readAt ?? null,
    supplierFirstViewedAt: null, supplierLastViewedAt: null, supplierViewCount: 0,
    overdue: x.overdue,
    grns: x.grns.map((g) => ({ _id: g.id, grnNumber: g.number, grnStatus: oldCode('grn', g.status) })),
    cancelledBy: x.cancelled?.by ?? null, cancelledAt: x.cancelled?.at ?? null, cancellationReason: x.cancelled?.reason ?? null,
    createdBy: x.createdBy, createdAt: x.createdAt, updatedAt: x.updatedAt, status: 1,
    // Its version (the current app's __v): when its row was last written, sent back by the form on save
    __v: versionOf(x.updatedAt as Date | string | null),
  });
};

export interface PlatformPoRow {
  id: string; number: string | null; status: string; onHold: boolean; stage: string; supplierId: string; supplierName: string; supplierGstin: string | null; mrNumbers: string[];
  rfqId: string | null; rfqNumber: string | null; mrIds?: string[]; source: string; items: number; totalAmount: number; deliveryDate: string | null; overdue: boolean; modeOfTransport: string | null;
  sentAt: Date | string | null; createdAt: Date | string; companyId: string; plantId: string;
  /** ERPNext's word and per_received (report 2026-12-01 items 19; owner 2026-12-01) */
  statusWord?: string; perReceived?: number;
}

/** A PO list row (the current app's getAll rows: populated names, its items, hold.active, rowParty's supplier) */
export const oldPoRow = (r: PlatformPoRow, lines: ReturnType<typeof oldPoLine>[]) => mongoIds({
  _id: r.id, id: r.id, poNumber: r.number, revision: 0, poStatus: oldPoStatus(r.status), statusWord: r.statusWord ?? null, perReceived: r.perReceived ?? 0, docstatus: r.status === 'draft' ? 0 : r.status === 'cancelled' ? 2 : 1,
  supplier: { _id: r.supplierId, supplierName: r.supplierName }, supplierName: r.supplierName, supplierSnapshot: { name: r.supplierName, gstNo: r.supplierGstin }, supplierGstNo: r.supplierGstin,
  materialRequisition: r.mrNumbers[0] ? { _id: r.mrIds?.[0] ?? null, requisitionNo: r.mrNumbers[0] } : null, materialRequisitions: r.mrNumbers.map((n, i) => ({ _id: r.mrIds?.[i] ?? null, requisitionNo: n })),
  linkedRfq: r.source === 'rfq' && r.rfqId ? { _id: r.rfqId, rfqNumber: r.rfqNumber } : null,
  source: { kind: oldSourceKind(r.source), rfq: r.source === 'old_quote' && r.rfqId ? { _id: r.rfqId, rfqNumber: r.rfqNumber } : null },
  items: lines, totalAmount: r.totalAmount, hold: { active: r.stage === 'on_hold' }, supplierResponse: { status: 'pending' },
  expectedDeliveryDate: r.deliveryDate, overdue: r.overdue ? { dueDate: r.deliveryDate } : null, modeOfTransport: r.modeOfTransport, sentToVendorAt: r.sentAt,
  companyId: r.companyId, plantId: r.plantId, createdAt: r.createdAt, status: 1,
});

/**
 * The PO list's query (ListingLayout: search, page, limit, the PO_VIEWS filter { poStatus: { $in }, "hold.active" },
 * ?overdue=true) as the platform list's: status words (the platform reads the current codes: PO_STATUS_WORDS),
 * onHold, overdue, q. The filter's other conditions are not read (the screens send none for this list).
 */
export const poListQuery = (q: OldListQuery, raw: Record<string, unknown>) => {
  const status = conditionsOn(q.filter, 'poStatus');
  const hold = conditionsOn(q.filter, 'hold.active');
  const statuses = status.in ?? (status.eq !== undefined ? [status.eq] : undefined);
  const onHold = hold.eq === true || hold.eq === 'true' ? 'true' : hold.ne === true ? 'false' : undefined;
  return {
    ...(statuses && onHold !== 'true' ? { status: statuses.map(String).join(',') } : {}),
    ...(onHold ? { onHold } : {}),
    ...(String(raw.overdue) === 'true' ? { overdue: 'true' } : {}),
    ...(q.search ? { q: q.search } : {}),
  };
};

/** The KPI cards and the list buttons' counts (getStats: the current keys) from the platform's PO counts */
export const oldPoStats = (c: { total: number; byStatus: Record<string, number>; views: Record<string, number> }) => {
  const b = (k: string) => c.byStatus[k] ?? 0;
  return {
    total: c.total, draft: b('draft'), pendingApproval: 0, approved: 0, sent: b('sent'), partiallyReceived: b('partly_received'), received: b('received'), cancelled: b('cancelled'),
    supplierRejected: 0, onHold: b('on_hold'), open: c.total - b('received') - b('cancelled'),
    views: { draft: b('draft'), sent: b('sent'), partlyReceived: b('partly_received'), onHold: b('on_hold'), received: b('received'), cancelled: b('cancelled'), overdue: c.views.overdue ?? 0 },
  };
};

/** The PUT body's lines (items[] with their _id, in the line's unit) the platform changes: a lowered quantity, a rate (refused there when locked) */
export const changedLines = (items: unknown, stored: PlatformPoLine[], lineIdOf: (raw: string) => string | undefined) => {
  if (!Array.isArray(items)) return { lines: undefined, added: 0, removed: [] as PlatformPoLine[] };
  const out: { lineId: string; quantity: number; rate?: number; deliveryDate?: string | null }[] = [];
  const seen = new Set<string>();
  let added = 0;
  for (const raw of items as Row[]) {
    const id = typeof raw?._id === 'string' ? lineIdOf(raw._id) : undefined;
    const line = id ? stored.find((l) => l.id === id) : undefined;
    if (!line) { added += 1; continue; }
    seen.add(line.id);
    const quantity = Number(raw.quantity);
    const rate = raw.rate === undefined ? undefined : Number(raw.rate);
    // A line's own delivery date (the PO form's per-line date column); '' is the PO's
    const date = raw.deliveryDate === undefined ? undefined : typeof raw.deliveryDate === 'string' && raw.deliveryDate ? raw.deliveryDate.slice(0, 10) : null;
    const dateChanged = date !== undefined && (date ?? null) !== (line.deliveryDate ?? null);
    if (quantity !== line.quantity || (rate !== undefined && rate !== line.rate) || dateChanged) out.push({ lineId: line.id, quantity, ...(rate !== undefined ? { rate } : {}), ...(dateChanged ? { deliveryDate: date } : {}) });
  }
  return { lines: out.length ? out : undefined, added, removed: stored.filter((l) => !seen.has(l.id) && l.status !== 'cancelled') };
};

/** The platform's refusals in the current app's words, where the screens and tests read them */
export const oldPoMessage = (text: string, po?: { label: string; holdReason?: string | null }): string => {
  if (/^The delivery date can't be in the past/.test(text)) return 'Expected delivery date cannot be in the past';
  const missing = /needs (.+) before it is sent$/.exec(text);
  if (missing) {
    const names = missing[1].split(' and ').map((m) => (m === 'a delivery date' ? 'Expected delivery' : m === 'a mode of transport' ? 'Mode of transport' : m));
    return `Fill in first: ${names.join(', ')}.`;
  }
  if (/has passed: set a new one$/.test(text)) return 'The expected delivery date is in the past. Update it before submitting.';
  if (po && /is on hold: resume it first$/.test(text)) return `${po.label} is on hold${po.holdReason ? ` (${po.holdReason})` : ''}. Resume it before you send it.`;
  if (po && /is already on hold$/.test(text)) return `${po.label} is already on hold.`;
  if (po && /is not on hold$/.test(text)) return `${po.label} is not on hold.`;
  if (po && /has goods received: it can't be cancelled/.test(text)) return `Goods were already received against ${po.label}, so it cannot be cancelled.`;
  // A GRN still open on it (the current app's assertNoOpenGrn): "Cancel GRN-… first: it is a goods receipt for this PO."
  const grn = /^Can't cancel \S+: (GRN-\S+) \([^)]*\) is still open\. Deal with it first\.$/.exec(text);
  if (grn) return `Cancel ${grn[1]} first: it is a goods receipt for this PO.`;
  return text;
};

const FIELD_LABELS: Record<string, [string, string]> = {
  deliveryDate: ['expectedDeliveryDate', 'Expected Delivery'], modeOfTransport: ['modeOfTransport', 'Transport'], remarks: ['remarks', 'Remarks'],
  deliverToSupplierId: ['deliverToVendor', 'Deliver to'], deliverToKind: ['deliverToKind', 'Counts there as'],
  freightCharges: ['freightCharges', 'Freight'], packingCharges: ['packingCharges', 'Packing'], otherCharges: ['otherCharges', 'Other Charges'],
};
const inr = (n: unknown) => `₹${Number(n || 0).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

export interface HistoryRow { action: string; changes: unknown; reason: string | null; userId: string | null; at: Date | string }

/**
 * The PO's activity (the current app's activity.service buildPO texts) from its change documents: created, sent,
 * received, closed, cancelled, held / resumed, the delivery reminder, and the edited fields (minor). Newest first
 */
export const oldPoActivity = (
  history: HistoryRow[],
  po: { id: string; totalAmount: unknown; supplierName: string | null; rfqNumber: string | null; mrNumber: string | null },
  actorOf: (userId: string | null) => { id: string; name: string | null } | null,
) => {
  const supplier = po.supplierName || 'the supplier';
  const entries: Row[] = [];
  for (const h of history) {
    const changes = (Array.isArray(h.changes) ? h.changes : []) as { field: string; from: unknown; to: unknown }[];
    const base = { kind: 'major', workflow: true, actor: actorOf(h.userId), at: new Date(h.at).toISOString() };
    const status = changes.find((c) => c.field === 'status');
    if (h.action === 'create') {
      const source = po.rfqNumber ? ` from ${po.rfqNumber}` : po.mrNumber ? ` for ${po.mrNumber}` : '';
      entries.push({ ...base, type: 'created', text: `created this${source} · ${inr(po.totalAmount)}` });
      continue;
    }
    if (h.action === 'cancel') { entries.push({ ...base, type: 'cancelled', text: 'Cancelled', comment: h.reason || undefined }); continue; }
    if (h.action === 'transition' && status) {
      // Opened again (S5b: a posted GRN cancelled, a debit note cancelled after a dispute): never "sent this"
      if (['received', 'closed'].includes(String(status.from)) || (String(status.from) === 'partially_received' && String(status.to) === 'sent')) {
        entries.push({ ...base, type: 'reopened', text: 'opened this again: the goods are due again', ...(h.reason ? { comment: h.reason } : {}) });
        continue;
      }
      const text = { sent: `sent this to ${supplier}`, partially_received: 'received part of the goods', received: 'received all the goods', closed: 'closed the order: the rest will not come' }[String(status.to)];
      if (text) entries.push({ ...base, type: status.to === 'sent' ? 'sent' : 'received', text, ...(h.reason ? { comment: h.reason } : {}) });
      continue;
    }
    for (const c of changes) {
      if (c.field === 'on hold') entries.push({ ...base, type: c.to ? 'hold' : 'resumed', text: c.to ? 'put this on hold' : 'resumed this (off hold)', comment: h.reason || undefined });
      else if (c.field === 'delivery reminder') entries.push({ ...base, workflow: false, type: 'reminder', text: `reminded ${supplier} about the delivery`, comment: h.reason || String(c.to ?? '') || undefined });
      else if (FIELD_LABELS[c.field] || /^line \d+ quantity$/.test(c.field)) {
        const [field, label] = FIELD_LABELS[c.field] ?? ['items', 'Items'];
        entries.push({ kind: 'minor', type: 'field_change', actor: base.actor, at: base.at, text: `changed the value of ${label}`, change: { field, label, from: c.from ?? null, to: c.to ?? null } });
      }
    }
  }
  entries.sort((a, b) => String(b.at).localeCompare(String(a.at)));
  return mongoIds({ docType: 'po', docId: po.id, entries: entries.map((e, i) => ({ id: `po-${i}`, ...e })) });
};
