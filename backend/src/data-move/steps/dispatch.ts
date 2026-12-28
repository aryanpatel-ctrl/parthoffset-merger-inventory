import { dispatches, dispatchLines, shippingLabels } from '../../db/schema';
import { DomainError } from '../../core/domain-error';
import { boxesOf, challanNoOf, eWayBillOf, grossWeightOf, LINE_STATUSES, transportText } from '../../modules/dispatch/domain/dispatch-rules';
import { checkLabel } from '../../modules/dispatch/domain/shipping-label-rules';
import { Doc, dateOf, localDay, refId, text } from '../core';
import { Move, Step } from '../context';
import { auditIndex, cancelReasonOf, createdOf, numbered } from './shared';
import { unitName } from './items-suppliers';

/** The platform's dispatch document type, its flow relation order → dispatch, and the shipping label's change documents */
export const DSP = 'DSP';
export const DISPATCHED_AS = 'dispatched_as';
export const SHIPPING_LABEL = 'SHIPPING_LABEL';

const low = (v: unknown) => String(v ?? '').trim().toLowerCase();
const key = (v: unknown) => low(v).replace(/\s+/g, ' ');
/** A line's batch typed as none: empty, "-", or the form's "without batch" */
export const NO_BATCH = /^(-|without\s*batch|with\s*out\s*batch|no\s*batch)?$/i;

/** The platform's own check of a value, its refusal as a stop */
const checked = <T>(m: Move, rule: string, what: string, f: () => T): T | null => {
  try { return f(); } catch (e) {
    if (e instanceof DomainError) { m.problems.stop(rule, `${what}: ${e.message}`); return null; }
    throw e;
  }
};
const whole = (m: Move, v: unknown, what: string, nullAs: number | null = null): number | null => {
  if ((v === null || v === undefined || v === '') && nullAs !== null) return nullAs;
  const n = Number(v);
  if (!(Number.isInteger(n) && n >= 0)) { m.problems.stop('dispatch.figures', `${what} is ${JSON.stringify(v)}: a whole number of pieces, 0 or more`); return null; }
  return n;
};

/**
 * The SOB a dispatch line names by its number (rule dispatch.lines): the one not deleted with that number (case and
 * spaces aside), else the only one; none or several stop the move
 */
export const sobOfLine = (m: Move, sobNo: unknown, what: string, batchNo?: unknown): Doc | null => {
  const k = key(sobNo);
  if (!k || k === '-') {
    // No SOB on the line but its batch (lead decision 2026-11-03 on the UAT data): the SOB of the one order holding
    // that batch, noted
    const batch = key(batchNo);
    const orders = batch ? m.src.all('orderreceiveds').filter((o) => o.status !== 2 && ((o.batches ?? []) as Doc[]).some((x) => key(x.batchName) === batch)) : [];
    const sob = orders.length === 1 ? m.src.all('salesorderbookings').find((x) => refId(x.orderReceivedId) === String(orders[0]._id) && x.status !== 2) : undefined;
    if (sob) { m.problems.note(`${what}: no SOB named: ${sob.sobNo}, of order ${orders[0].orderNo} holding batch ${String(batchNo)}`); return sob; }
    // Neither its SOB nor a batch that tells it: the line is not moved, noted (the dispatch keeps its other lines)
    m.problems.note(`${what} names no SOB (and no batch tells it): line not moved`);
    return null;
  }
  const all = m.src.all('salesorderbookings').filter((s) => key(s.sobNo) === k);
  const live = all.filter((s) => s.status !== 2);
  const pick = live.length === 1 ? live[0] : !live.length && all.length === 1 ? all[0] : null;
  if (!pick) m.problems.stop('dispatch.lines', `${what} names SOB ${String(sobNo)}, which ${all.length ? `is ${all.length} SOBs` : 'the current app does not have'}`);
  return pick;
};

/** An order's batch by the name a line typed (rule dispatch.batches), with its moved id */
export const batchOfLine = (m: Move, order: Doc, batchNo: string): { id: string; name: string } | null => {
  const batches: Doc[] = order.batches ?? [];
  const i = batches.findIndex((x) => key(x.batchName) === key(batchNo));
  if (i < 0) return null;
  const b = batches[i];
  return { id: m.id('orderreceiveds.batches', b._id ?? `${order._id}:${i}`), name: text(b.batchName) ?? batchNo };
};

/**
 * The client a challan is for (rule dispatch.client): its orders' one client; when they are of several, the one whose
 * name the challan itself carries (live data 2026-12-28: an order entered under the customer's other name)
 */
export const clientOfDispatch = (m: Move, d: Doc, clients: string[]): string | null => {
  if (clients.length <= 1) return clients[0] ?? null;
  const named = clients.filter((c) => key(m.src.byId('clients', c)?.clientName) === key(d.client));
  return named.length === 1 ? named[0] : null;
};

/** A dispatch's status (rule dispatch.status): deleted is cancelled; saved is dispatched (the current app saves no drafts) */
export const dispatchStatusOf = (m: Move, d: Doc, what: string): 'dispatched' | 'cancelled' | null => {
  if (d.status === 2 || d.status === '2' || d.isDeleted === true) return 'cancelled';
  if ((d.status === 1 || d.status === '1') && ['', 'open'].includes(low(d.dispatchStatus))) return 'dispatched';
  m.problems.stop('dispatch.status', `${what}: status ${JSON.stringify(d.status)}, dispatch status "${d.dispatchStatus ?? ''}" (no rule maps it)`);
  return null;
};

/**
 * Dispatches (rules dispatch.*): each saved challan a dispatched dispatch (a deleted one cancelled), numbered
 * DSP-{YYYY}-{####} in the order they were made; its lines found through their SOB numbers (the order, its batch by
 * name), with the figures the current app saved; the flow order → dispatch. Nothing posted to stock (none is kept).
 */
export const dispatchStep: Step = {
  type: 'dispatches',
  label: 'Dispatches (delivery challans) and their lines',
  plan: (m: Move) => {
    const b = m.builder('dispatches', 'Dispatches (delivery challans) and their lines');
    const audit = auditIndex(m);
    const notes: string[] = [];
    const heads: Record<string, unknown>[] = [];
    const lines: Record<string, unknown>[] = [];
    const challans = new Map<string, string>();
    const counts: Record<string, number> = {};
    for (const { d, number, createdAt } of numbered(m, m.src.all('dispatches'), DSP)) {
      b.read += 1;
      const what = `Dispatch ${number} (challan ${d.challanNo ?? ''}, ${d._id})`;
      const id = m.id('dispatches', d._id);
      const status = dispatchStatusOf(m, d, what);
      const challanNo = checked(m, 'dispatch.challan', what, () => challanNoOf(d.challanNo));
      const challanDate = localDay(dateOf(d.challanDate), m.cfg.timeZone);
      if (!challanDate) m.problems.stop('dispatch.challan', `${what}: no challan date`);
      if (challanNo && status === 'dispatched') {
        const k = challanNo.toLowerCase();
        if (challans.has(k)) m.problems.stop('dispatch.challan', `${what}: challan ${challanNo} is also ${challans.get(k)}'s (once per company while not cancelled)`);
        else challans.set(k, number);
      }
      // Lines: the order through the SOB number, its batch by name, the figures as saved
      const clients = new Set<string>();
      const orders: string[] = [];
      const seen = new Map<string, Record<string, unknown>>();
      let lineNo = 0;
      (d.lines ?? []).forEach((l: Doc, i: number) => {
        const at = `${what} line ${i + 1} (SOB ${l.sobNo ?? ''}${text(l.batchNo) ? `, batch ${text(l.batchNo)}` : ''})`;
        const sob = sobOfLine(m, l.sobNo, at, l.batchNo);
        if (!sob) return;
        const order = m.src.byId('orderreceiveds', sob.orderReceivedId);
        if (!order) { m.problems.stop('reference.dangling', `${at}: SOB ${sob.sobNo} names order ${refId(sob.orderReceivedId)}, which the current app does not have`); return; }
        if (refId(order.client)) clients.add(String(refId(order.client)));
        const batchNo = text(l.batchNo);
        let batch: { id: string; name: string } | null = null;
        if (batchNo && !NO_BATCH.test(batchNo)) {
          batch = batchOfLine(m, order, batchNo);
          // Live data 2026-12-28: a batch typed on the challan only. Its name stays on the line, linked to none
          if (!batch) notes.push(`${at}: order ${order.orderNo ?? order._id} has no batch "${batchNo}": moved with the name as typed`);
        }
        const uom = unitName(l.uom || 'pcs');
        if (uom !== 'Pcs' && uom !== 'Nos') { m.problems.stop('dispatch.lines', `${at}: counted in "${l.uom}": the platform's lines are pieces`); return; }
        const quantity = whole(m, l.dispatchQty, `${at}: the dispatch quantity`);
        const ordered = whole(m, l.ordered, `${at}: ordered`, 0);
        const produced = whole(m, l.produced, `${at}: produced`, 0);
        const already = whole(m, l.alreadyDisp, `${at}: dispatched before`, 0);
        const balance = whole(m, l.balance, `${at}: balance`, 0);
        const lineStatus = text(l.status) ?? 'Open';
        if (!(LINE_STATUSES as readonly string[]).includes(lineStatus)) m.problems.stop('dispatch.lines', `${at}: line status "${l.status}" (Open, Partial, Completed or Completed (Extra))`);
        const productName = text(l.productName) ?? text(m.src.byId('products', order.product)?.productName);
        if (!productName) m.problems.stop('dispatch.lines', `${at}: no product name, and its order names no product`);
        if (quantity === null || ordered === null || produced === null || already === null || balance === null || !productName) return;
        const orderId = m.id('orderreceiveds', order._id);
        if (!orders.includes(orderId)) orders.push(orderId);
        if (quantity === 0) { notes.push(`${at}: 0 pieces went: the line is not moved (nothing was dispatched on it)`); return; }
        const pos = `${orderId}|${batch?.id ?? ''}`;
        // The same order (and batch) again on the challan: one line, its pieces added (live data 2026-12-28)
        const first = seen.get(pos);
        if (first) {
          notes.push(`${at}: the same order${batch ? ' and batch' : ''} is on another line of the challan: one line, ${first.quantity} + ${quantity} pieces`);
          Object.assign(first, { quantity: Number(first.quantity) + quantity, balance, lineStatus });
          if (l._id) b.map('dispatches.lines', l._id, 'dispatch_lines', String(first.id));
          return;
        }
        if (l.produced === null || l.produced === undefined || l.produced === '') notes.push(`${at}: saved without a produced figure: kept as 0`);
        if (!batch && (order.batches ?? []).length) notes.push(`${at}: its order is in batches and the line names none: moved without a batch`);
        lineNo += 1;
        const row = {
          id: m.id('dispatches.lines', l._id ?? `${d._id}:${i}`), tenantId: m.tenantId, dispatchId: id, lineNo, orderId, sobId: m.id('salesorderbookings', sob._id),
          batchId: batch?.id ?? null, batchName: batch ? batch.name : batchNo && !NO_BATCH.test(batchNo) ? batchNo : null, productName, quantity, ordered, produced,
          alreadyDispatched: already, balance, lineStatus,
        };
        lines.push(row);
        seen.set(pos, row);
        if (l._id) b.map('dispatches.lines', l._id, 'dispatch_lines', m.id('dispatches.lines', l._id));
      });
      if (!(d.lines ?? []).length) m.problems.stop('dispatch.lines', `${what} has no lines: its client and orders can't be found`);
      const clientOld = clientOfDispatch(m, d, [...clients]);
      if (clients.size > 1 && !clientOld) m.problems.stop('dispatch.client', `${what}: its lines' orders are of ${clients.size} clients (a dispatch is for one), and it names none of them`);
      else if (clients.size > 1) notes.push(`${what}: its lines' orders are of ${clients.size} clients: moved for ${d.client}, as the challan says`);
      const client = clientOld ? m.src.byId('clients', clientOld) : undefined;
      if (clientOld && !client) m.problems.stop('reference.dangling', `${what}: its orders name client ${clientOld}, which the current app does not have`);
      if (client && key(client.clientName) !== key(d.client)) notes.push(`${what}: typed client "${d.client}" is the orders' client ${client.clientName}: moved for ${client.clientName}`);
      const transporter = checked(m, 'dispatch.transport', what, () => transportText(d.transporter, 'Transporter', 100));
      const lr = checked(m, 'dispatch.transport', what, () => transportText(d.lrDocketNo, 'LR / docket number', 50));
      const vehicle = checked(m, 'dispatch.transport', what, () => transportText(d.vehicleNo, 'Vehicle number', 20));
      const eWay = checked(m, 'dispatch.transport', what, () => eWayBillOf(d.eWayBillNo));
      const boxes = checked(m, 'dispatch.transport', what, () => boxesOf(d.boxesCount));
      const weight = checked(m, 'dispatch.transport', what, () => grossWeightOf(d.grossWeight));
      const poNo = text(d.poNo);
      const shipTo = text(d.shipToAddress);
      const type = text(d.dispatchType) ?? 'standard';
      if (poNo && poNo.length > 200) m.problems.stop('dispatch.transport', `${what}: the PO number is over 200 characters`);
      if (shipTo && shipTo.length > 1000) m.problems.stop('dispatch.transport', `${what}: the ship-to address is over 1000 characters`);
      if (type.length > 30) m.problems.stop('dispatch.transport', `${what}: the dispatch type is over 30 characters`);
      if (!status || !challanNo || !challanDate || !client || boxes === null || weight === null) continue;
      const updatedAt = dateOf(d.updatedAt) ?? createdAt;
      const cancelReason = status === 'cancelled' ? cancelReasonOf(d, audit.get(`Dispatch|${d._id}`) ?? []) : null;
      const createdBy = m.user(d.createdBy, `${what}: who saved it`);
      heads.push({
        id, tenantId: m.tenantId, companyId: m.companyId, plantId: m.plantId, challanNo, challanDate, dispatchType: type, clientId: m.id('clients', client._id), poNo, shipToAddress: shipTo,
        transporter, lrDocketNo: lr, vehicleNo: vehicle ? vehicle.toUpperCase() : null, eWayBillNo: eWay, boxesCount: boxes, grossWeight: String(weight),
        figuresAt: createdAt, dispatchedAt: createdAt, cancelledAt: status === 'cancelled' ? updatedAt : null, cancelReason, createdBy, createdAt, updatedAt,
      });
      b.doc({
        id, docType: DSP, number, status, createdBy, createdAt, updatedAt,
        source: { collection: 'dispatches', id: String(d._id), status: `status ${d.status}; dispatchStatus ${d.dispatchStatus ?? 'none'}` },
        from: orders.map((o) => ({ id: o, relation: DISPATCHED_AS })),
      });
      if (status === 'cancelled') b.change({ docType: DSP, docId: id, action: 'cancel', userId: m.user(d.updatedBy, `${what}: who deleted it`), at: updatedAt, changes: [{ field: 'status', from: 'dispatched', to: 'cancelled' }], reason: cancelReason });
      counts[status] = (counts[status] ?? 0) + 1;
    }
    b.rows(dispatches, heads);
    b.rows(dispatchLines, lines);
    b.note(`${heads.length} dispatches (${Object.entries(counts).map(([s, n]) => `${n} ${s}`).join(', ') || 'none'}), ${lines.length} lines; no drafts (the current app saves a challan dispatched)`);
    for (const x of notes) b.note(x);
    return b.build();
  },
};

/** "6,000" → 6000 (a label's quantity is text in the current app) */
const piecesText = (v: unknown) => (typeof v === 'string' ? v.replace(/[,\s]/g, '') : v);

/**
 * Shipping labels (rules shipping_labels.*): each label as saved, checked as the platform's form checks it (NOS and
 * Bundle, the shippers); the sender the company when none was saved; not linked to a dispatch (the current app keeps
 * no link); deleted ones kept deleted
 */
export const shippingLabelStep: Step = {
  type: 'shipping_labels',
  label: 'Shipping labels',
  plan: (m: Move) => {
    const b = m.builder('shipping_labels', 'Shipping labels');
    const rows: Record<string, unknown>[] = [];
    const notes: string[] = [];
    const sender = m.cfg.company.legalName ?? m.cfg.company.name;
    for (const d of m.src.all('shippinglabels')) {
      b.read += 1;
      const what = `Shipping label ${d._id} (${d.companyName ?? ''}, ${d.productName ?? ''})`;
      if (![1, 2].includes(Number(d.status ?? 1))) { m.problems.stop('shipping_labels.status', `${what}: status ${JSON.stringify(d.status)} (1 active or 2 deleted)`); continue; }
      if (!text(d.senderCompanyName)) notes.push(`${what}: no sender saved: ${sender} (the company), as the platform's form fills it`);
      // No leftover handling chosen (older labels, lead decision 2026-11-03 on the UAT data): read from its own shipper
      // count (one more than the full shippers: a separate one; as many: added to the last), else separate; noted
      let partialShipperHandling = text(d.partialShipperHandling);
      const q = Number(piecesText(d.quantity)); const per = Number(d.nos) * Number(d.bundle);
      if (!partialShipperHandling && q > 0 && per > 0 && q % per !== 0) {
        partialShipperHandling = Number(d.totalBoxes) === Math.floor(q / per) ? 'add_to_last' : 'separate';
        notes.push(`${what}: no leftover handling chosen: ${partialShipperHandling === 'add_to_last' ? 'added to the last shipper' : 'a separate shipper'} (from its ${d.totalBoxes ?? 'no'} shippers)`);
      }
      // More than 10,000 shippers (its NOS × Bundle typed too small): one label for the whole quantity, noted
      let nos = d.nos; let bundle = d.bundle; let totalBoxes = d.totalBoxes;
      if ((q > 0 && per > 0 && Math.ceil(q / per) > 10_000) || Number(d.totalBoxes) > 10_000) {
        notes.push(`${what}: ${per > 0 ? Math.ceil(q / per) : d.totalBoxes} shippers (${d.nos ?? '-'} × ${d.bundle ?? '-'}, ${d.totalBoxes ?? '-'} boxes): moved without NOS / Bundle and boxes (one label)`);
        nos = null; bundle = null; partialShipperHandling = null; totalBoxes = 1;
      }
      const v = checked(m, 'shipping_labels.values', what, () => checkLabel({
        companyName: d.companyName, senderCompanyName: text(d.senderCompanyName) ?? sender, contact: d.contact, productName: d.productName, packing: d.packing,
        quantity: piecesText(d.quantity), nos, bundle, shipperDimension: d.shipperDimension, netWt: d.netWt, grossWt: d.grossWt, shippingAddress: d.shippingAddress,
        deliveryAtType: d.deliveryAtType, consigneeName: d.consigneeName, consigneeAddress: d.consigneeAddress, consigneeGst: d.consigneeGst, billingAddress: d.billingAddress,
        totalBoxes, partialShipperHandling,
      }));
      const createdBy = m.user(d.createdBy, `${what}: who made it`);
      if (!v) continue;
      const id = m.id('shippinglabels', d._id);
      const createdAt = createdOf(d);
      rows.push({
        id, tenantId: m.tenantId, companyId: m.companyId, plantId: m.plantId, dispatchId: null, dispatchLineId: null, ...v,
        deliveryAtType: v.deliveryAtType ?? 'office', status: Number(d.status ?? 1), createdBy, createdAt, updatedAt: dateOf(d.updatedAt) ?? createdAt,
      });
      b.movedRecord(SHIPPING_LABEL, id, { collection: 'shippinglabels', id: String(d._id) }, createdBy, createdAt, Number(d.status) === 2 ? 'deleted there' : undefined);
      if (Number(d.status) === 2) b.change({ docType: SHIPPING_LABEL, docId: id, action: 'delete', userId: m.user(d.updatedBy, `${what}: who deleted it`), at: dateOf(d.updatedAt) ?? createdAt, changes: [{ field: 'status', from: 1, to: 2 }], reason: text(d.cancelReason) && d.cancelReason !== 'No reason provided' ? text(d.cancelReason) : 'Deleted in the current app' });
      b.map('shippinglabels', d._id, 'shipping_labels', id);
    }
    b.rows(shippingLabels, rows);
    b.note(`${rows.length} shipping labels (${rows.filter((r) => r.status === 2).length} deleted); none linked to a dispatch (the current app keeps no link)`);
    for (const x of notes) b.note(x);
    return b.build();
  },
};

export const dispatchSteps: Step[] = [dispatchStep, shippingLabelStep];
