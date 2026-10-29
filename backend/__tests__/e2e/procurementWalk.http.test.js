/**
 * Aggressive test of the procurement flow on its current actions (MR → Review → RFQ → PO → GRN), forward and
 * backward, in an order nobody scripted.
 *
 * 1. Random walk: several MRs, three suppliers; every step picks a random action that can do something now —
 *    per-item review (approve / approve less / hold / reject), release a hold, accept or resubmit a rejection,
 *    Send for RFQ, undo send, send back, RFQ (sent or kept as a draft), add a supplier after sending, quotes, select
 *    (one supplier or split), Undo selection, Send for PO, delete a draft PO, Send to supplier, hold / resume, cancel a
 *    PO (then re-award or release), cancel an RFQ, Create PO from the MR, GRN (part or full), cancel a GRN, short
 *    close, cancel an MR. Some actions are sent with wrong figures on purpose (they must be refused, never a 500).
 *    After every step: the system invariants (expectConsistent) and the flow's own (flowInvariants below).
 * 2. Races: the same or opposite actions sent at the same moment; exactly one wins, the books stay straight.
 */
const db = require('../helpers/db');
const fx = require('../helpers/fixtures');
const { api, makeUser } = require('../helpers/http');
const { expectConsistent } = require('../helpers/invariants');
const Supplier = require('../../modules/master/models/supplier.model');

const { MaterialRequisition, VendorRFQ, PurchaseOrder, GRN } = fx.models;

beforeAll(db.connect);
afterAll(db.disconnect);

const day = (n) => new Date(Date.now() + n * 864e5).toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' });
const idOf = (v) => String(v?._id || v);
const EPS = 1e-6;
let A; let B; let SUP; let bin;

beforeAll(async () => {
  A = api(await makeUser({ name: 'Walk buyer', superAdmin: true }));
  B = api(await makeUser({ name: 'Walk approver', superAdmin: true }));
  const base = { gstRegistrationType: 'unregistered', state: 'Gujarat', status: 1, itemTypes: ['other'] };
  SUP = [];
  for (const n of ['Walk Supplier One', 'Walk Supplier Two', 'Walk Supplier Three']) SUP.push(await Supplier.create({ ...base, supplierName: n })); // eslint-disable-line no-await-in-loop
  bin = await fx.location();
});

const mulberry32 = (seed) => () => {
  let t = (seed += 0x6d2b79f5);
  t = Math.imul(t ^ (t >>> 15), t | 1);
  t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
};

const decisionOf = (l) => l.review?.decision || 'pending';
const allowedOf = (l) => {
  const d = decisionOf(l);
  if (d === 'rejected') return 0;
  const q = Number(l.quantity) || 0;
  return d === 'approved' && Number.isFinite(Number(l.review?.approvedQty)) && l.review?.approvedQty !== null ? Math.min(q, Number(l.review.approvedQty)) : q;
};

/**
 * The flow's own rules, on top of expectConsistent (stock = ledger, PO received = GRNs, MR ordered = live POs):
 *  - an MR line is never bought or requested beyond what was approved: on order + in open RFQs ≤ approved
 *  - an RFQ never awards more of an item than it asks for; "Sent for PO" only when every award has a live PO
 *  - a live PO from an RFQ is backed by an award of that RFQ (nothing ordered that was not selected)
 *  - a PO line never receives more than it ordered; "received" only when every line has it all
 *  - a draft PO (never sent) has no number; a sent one has one; numbers are unique
 */
const flowInvariants = async (label, mrIds) => {
  const fail = (what) => { throw new Error(`${label}: ${what}`); };
  for (const id of mrIds) {
    const mr = await MaterialRequisition.findById(id).lean(); // eslint-disable-line no-await-in-loop
    if (!mr || mr.status !== 1 || mr.mrStatus === 'cancelled') continue; // eslint-disable-line no-continue
    const plan = await A.ok.get(`/inventory/material-requisition/${id}/rfq-plan`); // eslint-disable-line no-await-in-loop
    plan.items.forEach((p) => {
      const line = mr.items[p.index];
      const allowed = allowedOf(line);
      if ((p.onOrder || 0) + (p.rfqQty || 0) > allowed + EPS) fail(`${mr.requisitionNo} ${p.itemName}: on order ${p.onOrder} + in RFQ ${p.rfqQty} > approved ${allowed}`);
      if ((p.toRfq || 0) < -EPS || (p.toBuy || 0) < -EPS) fail(`${mr.requisitionNo} ${p.itemName}: negative toRfq/toBuy`);
    });
  }
  const rfqs = await VendorRFQ.find({ status: { $ne: 2 }, materialRequisition: { $in: mrIds } }).lean();
  for (const rfq of rfqs) {
    (rfq.items || []).forEach((it, i) => {
      const awarded = (rfq.awards || []).filter((a) => a.rfqItemIndex === i).reduce((t, a) => t + (a.quantity || 0), 0);
      if (awarded > (it.quantity || 0) + EPS) fail(`${rfq.rfqNumber} item ${i}: awarded ${awarded} > asked ${it.quantity}`);
    });
    const awardPos = (rfq.awards || []).map((a) => a.purchaseOrder).filter(Boolean);
    // eslint-disable-next-line no-await-in-loop
    const live = await PurchaseOrder.find({ _id: { $in: awardPos }, status: 1, poStatus: { $ne: 'cancelled' } }).select('_id').lean();
    if (rfq.rfqStatus === 'po_generated' && (rfq.awards || []).some((a) => !a.purchaseOrder || !live.some((p) => String(p._id) === String(a.purchaseOrder)))) {
      fail(`${rfq.rfqNumber} is "Sent for PO" but an award has no live PO`);
    }
    // eslint-disable-next-line no-await-in-loop
    const fromRfq = await PurchaseOrder.find({ linkedRfq: rfq._id, status: 1, poStatus: { $ne: 'cancelled' } }).lean();
    fromRfq.forEach((po) => {
      if (!(rfq.awards || []).some((a) => String(a.purchaseOrder) === String(po._id))) fail(`${po.poNumber || 'draft PO'} from ${rfq.rfqNumber} has no award behind it`);
      // An award on a PO is that PO line's live quantity (the award follows the PO)
      (rfq.awards || []).filter((a) => String(a.purchaseOrder) === String(po._id)).forEach((a) => {
        const line = po.items.find((l) => String(l.rfqItemId) === String(rfq.items[a.rfqItemIndex]?._id));
        if (!line) fail(`${rfq.rfqNumber} award on item ${a.rfqItemIndex} points at ${po.poNumber || 'a draft PO'} that has no such line`);
        // (a short close keeps on the PO's award only what was not closed short; the closed part is its own award)
        else if (Math.abs((line.quantity || 0) - (line.shortClosedQty || 0) - (a.quantity || 0)) > EPS) fail(`${rfq.rfqNumber} award ${a.quantity} ≠ ${po.poNumber || 'draft PO'} line ${line.quantity} − closed short ${line.shortClosedQty || 0} (${line.itemName})`);
      });
    });
  }
  const pos = await PurchaseOrder.find({ status: 1, $or: [{ materialRequisition: { $in: mrIds } }, { materialRequisitions: { $in: mrIds } }] }).lean();
  pos.forEach((po) => {
    const name = po.poNumber || `draft ${po._id}`;
    po.items.forEach((l, i) => {
      if ((l.receivedQty || 0) > (l.quantity || 0) + EPS) fail(`${name} line ${i}: received ${l.receivedQty} > ordered ${l.quantity}`);
    });
    if (po.poStatus === 'received' && po.items.some((l) => (l.receivedQty || 0) + (l.shortClosedQty || 0) < (l.quantity || 0) - EPS)) fail(`${name} is received but a line is still open`);
    if (po.poStatus === 'draft' && !(po.revision > 0) && po.poNumber) fail(`${name}: a never-sent draft has a number`);
    if (['sent_to_vendor', 'partially_received', 'received'].includes(po.poStatus) && !po.poNumber) fail(`a ${po.poStatus} PO has no number`);
  });
  const numbers = (await PurchaseOrder.find({ status: 1, poNumber: { $exists: true, $ne: null } }).select('poNumber').lean()).map((p) => p.poNumber);
  if (new Set(numbers).size !== numbers.length) fail('two POs share a number');
};

describe('1. random walk over every action of the flow', () => {
  // 5..41: forward-leaning; 101..139: backward-heavy (every undo / cancel / delete as likely as a step forward)
  const SEEDS = [5, 17, 29, 41, 101, 113, 127, 139];
  const STEPS = 70;
  const NAMES = ['Walk Board', 'Walk Glue', 'Walk Tape', 'Walk Ink', 'Walk Foil', 'Walk Twine'];

  const covered = new Set();
  test.each(SEEDS)('seed %i: no 500, nothing bought twice or beyond approval, the books straight after every step', async (seed) => {
    const rnd = mulberry32(seed);
    const pick = (list) => list[Math.floor(rnd() * list.length)];
    const between = (lo, hi) => lo + Math.floor(rnd() * (hi - lo + 1));
    const chance = (p) => rnd() < p;
    // The gate of a backward action: much more likely in the backward-heavy walks
    const back = (p) => chance(seed >= 100 ? Math.max(p, 0.7) : p);
    const mine = [];
    const log = [];
    let batchNo = 0;

    const call = async (who, label, method, path, body) => {
      const res = await who[method](path, body);
      if (res.status >= 500) throw new Error(`${label}: ${method.toUpperCase()} ${path} → ${res.status} ${res.body?.message}`);
      return res;
    };
    const ok = (res) => res.status < 400 && res.body?.status !== false;
    const data = (res) => (res.body?.data?.data?._id ? res.body.data.data : res.body?.data);
    const said = (res) => `${res.status}${ok(res) ? '' : ` (${String(res.body?.message || '').slice(0, 90)})`}`;

    const mrs = async (statuses) => MaterialRequisition.find({ _id: { $in: mine }, status: 1, ...(statuses ? { mrStatus: { $in: statuses } } : {}) }).lean();
    const planOf = async (mrId) => (await A.ok.get(`/inventory/material-requisition/${mrId}/rfq-plan`)).items;
    const rfqsOf = async (statuses) => VendorRFQ.find({ materialRequisition: { $in: mine }, status: { $ne: 2 }, ...(statuses ? { rfqStatus: { $in: statuses } } : {}) }).lean();
    const posOf = async (filter = {}) => PurchaseOrder.find({ status: 1, $or: [{ materialRequisition: { $in: mine } }, { materialRequisitions: { $in: mine } }], ...filter }).lean();
    const linesWhere = async (statuses, test) => {
      const out = [];
      for (const mr of await mrs(statuses)) mr.items.forEach((l) => { if (test(l, mr)) out.push({ mr, l }); }); // eslint-disable-line no-await-in-loop
      return out;
    };
    const planLines = async (test) => {
      const out = [];
      for (const mr of await mrs(['approved', 'partially_fulfilled', 'under_review', 'pending_approval'])) {
        (await planOf(mr._id)).forEach((p) => { if (test(p)) out.push({ mr, p }); }); // eslint-disable-line no-await-in-loop
      }
      return out;
    };

    const actions = {
      async newMr() {
        if (mine.length >= 10 || (await mrs()).filter((m) => m.mrStatus !== 'cancelled').length >= 5) return 'skip';
        const names = [...NAMES].sort(() => rnd() - 0.5).slice(0, between(1, 3));
        const res = await call(A, 'newMr', 'post', '/inventory/material-requisition', {
          origin: 'advance_purchase', purpose: { category: 'safety_stock', text: `walk ${seed}` }, requestingDepartment: 'production', requiredDate: day(14),
          items: names.map((itemName) => ({ itemType: 'other', itemName, quantity: between(2, 12) * 10, unit: 'Nos' })),
        });
        if (!ok(res)) return `refused ${said(res)}`;
        const mr = data(res);
        mine.push(idOf(mr));
        const sub = await call(A, 'submit', 'post', `/inventory/material-requisition/${mr._id}/submit`);
        return `${mr.requisitionNo} ${names.join('+')} submit ${said(sub)}`;
      },
      async review() {
        const found = await linesWhere(['pending_approval', 'under_review'], (l) => decisionOf(l) === 'pending');
        if (!found.length) return 'skip';
        const { mr } = pick(found);
        const lines = mr.items.filter((l) => decisionOf(l) === 'pending').map((l) => {
          const r = rnd();
          if (r < 0.5) return { lineId: idOf(l._id), decision: 'approved' };
          if (r < 0.65) return { lineId: idOf(l._id), decision: 'approved', approvedQty: Math.max(1, Math.floor(l.quantity * 0.6)), reason: 'less is enough now' };
          if (r < 0.8) return { lineId: idOf(l._id), decision: 'hold', reason: 'check the old stock first' };
          return { lineId: idOf(l._id), decision: 'rejected', reason: 'not needed this month' };
        });
        const res = await call(B, 'review', 'post', `/inventory/material-requisition/${mr._id}/review-lines`, { lines });
        return `${mr.requisitionNo} ${lines.map((x) => x.decision[0] + (x.approvedQty ? '<' : '')).join('')} ${said(res)}`;
      },
      async release() {
        const found = await linesWhere(null, (l) => decisionOf(l) === 'hold');
        if (!found.length) return 'skip';
        const { mr, l } = pick(found);
        const decision = chance(0.8) ? 'approved' : 'rejected';
        const res = await call(B, 'release', 'post', `/inventory/material-requisition/${mr._id}/review-lines`, { lines: [{ lineId: idOf(l._id), decision, ...(decision === 'rejected' ? { reason: 'old stock is enough' } : {}) }] });
        return `${mr.requisitionNo} ${l.itemName} hold → ${decision} ${said(res)}`;
      },
      async rejection() {
        const found = await linesWhere(null, (l) => decisionOf(l) === 'rejected' && !l.review?.rejectionAccepted);
        if (!found.length) return 'skip';
        const { mr, l } = pick(found);
        const action = chance(0.5) ? 'accept' : 'resubmit';
        const res = await call(A, 'rejection', 'post', `/inventory/material-requisition/${mr._id}/rejected-lines`, { lines: [{ lineId: idOf(l._id), action, ...(action === 'resubmit' ? { quantity: Math.max(1, Math.floor(l.quantity / 2)) } : {}) }] });
        return `${mr.requisitionNo} ${l.itemName} ${action} ${said(res)}`;
      },
      async sendForRfq() {
        const found = await planLines((p) => p.sendPending && p.toBuy > 0);
        if (!found.length) return 'skip';
        const { mr } = pick(found);
        const ids = found.filter((f) => String(f.mr._id) === String(mr._id)).map((f) => idOf(f.p._id));
        const res = await call(B, 'sendForRfq', 'post', `/inventory/material-requisition/${mr._id}/send-for-rfq`, { lineIds: ids });
        return `${mr.requisitionNo} ${ids.length} lines ${said(res)}`;
      },
      async undoSend() {
        if (!back(0.3)) return 'skip';
        const found = await planLines((p) => p.toRfq > 0 && !(p.rfqQty > 0) && !(p.onOrder > 0));
        if (!found.length) return 'skip';
        const { mr, p } = pick(found);
        return `${mr.requisitionNo} ${p.itemName} ${said(await call(B, 'undoSend', 'post', `/inventory/material-requisition/${mr._id}/undo-send`, { lineIds: [idOf(p._id)] }))}`;
      },
      async sendBack() {
        if (!back(0.3)) return 'skip';
        const found = await planLines((p) => p.toRfq > 0);
        if (!found.length) return 'skip';
        const { mr, p } = pick(found);
        return `${mr.requisitionNo} ${p.itemName} ${said(await call(A, 'sendBack', 'post', `/inventory/material-requisition/${mr._id}/send-back`, { lineIds: [idOf(p._id)], reason: 'needs a second look' }))}`;
      },
      async createRfq() {
        const found = await planLines((p) => p.toRfq > 0);
        if (!found.length) return 'skip';
        const { mr } = pick(found);
        const lines = found.filter((f) => String(f.mr._id) === String(mr._id)).map((f) => f.p);
        const over = chance(0.1);
        const suppliers = [...SUP].sort(() => rnd() - 0.5).slice(0, between(1, 2));
        const res = await call(A, 'createRfq', 'post', '/inventory/rfq', {
          materialRequisition: mr._id, validUntil: day(10), suppliers: suppliers.map((s) => ({ supplier: idOf(s) })),
          items: lines.map((p) => ({ itemType: 'other', itemName: p.itemName, quantity: over ? p.toRfq + 5 : (chance(0.2) ? Math.max(1, Math.floor(p.toRfq / 2)) : p.toRfq), unit: p.unit, mrItemIndex: p.index })),
        });
        if (over) { expect(res.status).toBe(400); return `over the need: refused ${said(res)}`; }
        if (!ok(res)) return `refused ${said(res)}`;
        const rfq = data(res);
        if (chance(0.85)) await call(A, 'sendRfq', 'post', `/inventory/rfq/${rfq._id}/send`, { sendVia: 'manual' });
        return `${rfq.rfqNumber} for ${mr.requisitionNo} (${lines.length} items)`;
      },
      async sendDraftRfq() {
        const rfq = pick(await rfqsOf(['draft']));
        if (!rfq) return 'skip';
        return `${rfq.rfqNumber} send ${said(await call(A, 'sendDraftRfq', 'post', `/inventory/rfq/${rfq._id}/send`, { sendVia: 'manual' }))}`;
      },
      async addSupplier() {
        if (!chance(0.4)) return 'skip';
        const rfq = pick(await rfqsOf(['sent', 'partially_received', 'all_received']));
        if (!rfq) return 'skip';
        const missing = SUP.filter((s) => !(rfq.suppliers || []).some((e) => idOf(e.supplier) === idOf(s)));
        if (!missing.length) return 'all suppliers in';
        return `${rfq.rfqNumber} + supplier ${said(await call(A, 'addSupplier', 'post', `/inventory/rfq/${rfq._id}/suppliers`, { supplierIds: [idOf(missing[0])], sendVia: 'manual' }))}`;
      },
      async quote() {
        const rfq = pick(await rfqsOf(['sent', 'partially_received']));
        if (!rfq) return 'skip';
        const entry = pick((rfq.suppliers || []).filter((e) => e.responseStatus === 'pending'));
        if (!entry) return 'nothing pending';
        const over = chance(0.1);
        const res = await call(A, 'quote', 'post', `/inventory/rfq/${rfq._id}/quote`, {
          supplier: idOf(entry.supplier), validUntil: day(30),
          items: rfq.items.map((it, i) => ({ rfqItemIndex: i, itemName: it.itemName, quotedQty: over ? it.quantity + 10 : it.quantity, unit: it.unit, rate: between(5, 20) })),
        });
        if (over) { expect(res.status).toBe(400); return `quote over the RFQ: refused ${said(res)}`; }
        return `${rfq.rfqNumber} quote ${said(res)}`;
      },
      async select() {
        const rfq = pick(await rfqsOf(['partially_received', 'all_received']));
        if (!rfq) return 'skip';
        const full = await A.ok.get(`/inventory/rfq/${rfq._id}`);
        const quotes = (full.suppliers || []).map((e) => e.quoteId).filter(Boolean).map(idOf);
        if (!quotes.length) return 'no quote';
        if (quotes.length >= 2 && chance(0.35)) {
          // Split: item 0 between two quotes, the rest to the first
          const q0 = Math.floor(rfq.items[0].quantity / 2);
          const awards = [
            { rfqItemIndex: 0, quoteId: quotes[0], quantity: q0 }, { rfqItemIndex: 0, quoteId: quotes[1], quantity: rfq.items[0].quantity - q0 },
            ...rfq.items.slice(1).map((it, k) => ({ rfqItemIndex: k + 1, quoteId: quotes[0], quantity: it.quantity })),
          ].filter((a) => a.quantity > 0);
          return `${rfq.rfqNumber} split ${said(await call(A, 'split', 'post', `/inventory/rfq/${rfq._id}/select-quote`, { awards, selectionReason: 'split the first item' }))}`;
        }
        return `${rfq.rfqNumber} select ${said(await call(A, 'select', 'post', `/inventory/rfq/${rfq._id}/select-quote`, { quoteId: pick(quotes), selectionReason: 'best for us' }))}`;
      },
      async undoSelection() {
        if (!back(0.5)) return 'skip';
        const rfq = pick(await rfqsOf(['closed']));
        if (!rfq) return 'skip';
        return `${rfq.rfqNumber} ${said(await call(A, 'undoSelection', 'post', `/inventory/rfq/${rfq._id}/undo-selection`, { reason: 'compare once more' }))}`;
      },
      async sendForPo() {
        const rfq = pick(await rfqsOf(['closed']));
        if (!rfq) return 'skip';
        return `${rfq.rfqNumber} ${said(await call(A, 'sendForPo', 'post', `/inventory/rfq/${rfq._id}/generate-po`))}`;
      },
      async deleteDraftPo() {
        if (!back(0.5)) return 'skip';
        const po = pick(await posOf({ poStatus: 'draft', revision: { $in: [0, null] } }));
        if (!po) return 'skip';
        return `draft PO delete ${said(await call(A, 'deleteDraftPo', 'delete', `/inventory/purchase-order/${po._id}`))}`;
      },
      async editDraftPo() {
        // A never-sent draft: lower a line, drop a line (an RFQ line's award is selected again), or raise one (refused
        // beyond the quotation / what the MR still needs)
        const po = pick(await posOf({ poStatus: 'draft', revision: { $in: [0, null] } }));
        if (!po) return 'skip';
        const lines = po.items.map((l) => ({ _id: idOf(l._id), itemType: l.itemType, itemName: l.itemName, quantity: l.quantity, rate: l.rate, gstPercent: l.gstPercent, unit: l.unit, mrItemIndex: l.mrItemIndex, mrItemId: l.mrItemId ? idOf(l.mrItemId) : undefined }));
        const r = rnd();
        let what; let items;
        if (r < 0.4) { const k = between(0, lines.length - 1); items = lines.map((l, i) => (i === k ? { ...l, quantity: Math.max(1, Math.floor(l.quantity / 2)) } : l)); what = `lower ${lines[k].itemName}`; }
        else if (r < 0.7 && lines.length > 1) { const k = between(0, lines.length - 1); items = lines.filter((_, i) => i !== k); what = `drop ${lines[k].itemName}`; }
        else { const k = between(0, lines.length - 1); items = lines.map((l, i) => (i === k ? { ...l, quantity: l.quantity + 5 } : l)); what = `raise ${lines[k].itemName}`; }
        return `${po.linkedRfq ? 'RFQ' : 'direct'} draft PO ${what} ${said(await call(A, 'editDraftPo', 'put', `/inventory/purchase-order/${po._id}`, { items }))}`;
      },
      async sendPo() {
        const po = pick(await posOf({ poStatus: 'draft' }));
        if (!po) return 'skip';
        const res = await call(A, 'sendPo', 'post', `/inventory/purchase-order/${po._id}/send-to-vendor`, { sendVia: 'manual' });
        return `send PO ${said(res)} ${ok(res) ? (await PurchaseOrder.findById(po._id).lean()).poNumber : ''}`;
      },
      async holdResume() {
        const po = pick(await posOf({ poStatus: { $in: ['sent_to_vendor', 'partially_received'] } }));
        if (!po) return 'skip';
        if (po.hold?.active) return `${po.poNumber} resume ${said(await call(A, 'resume', 'post', `/inventory/purchase-order/${po._id}/resume`, { note: 'payment received' }))}`;
        if (!back(0.4)) return 'skip';
        return `${po.poNumber} hold ${said(await call(A, 'hold', 'post', `/inventory/purchase-order/${po._id}/hold`, { reason: 'client payment pending' }))}`;
      },
      async cancelPo() {
        // Mostly a PO nothing was received on (cancellable); now and then a partly received one (must be refused)
        const all = await posOf({ poStatus: { $in: ['sent_to_vendor', 'partially_received'] } });
        const po = chance(0.85) ? pick(all.filter((p) => p.poStatus === 'sent_to_vendor' && !p.hold?.active)) : pick(all);
        if (!po) return 'skip';
        const res = await call(A, 'cancelPo', 'post', `/inventory/purchase-order/${po._id}/cancel`, { reason: 'supplier backed out' });
        if (!ok(res) || !po.linkedRfq) return `${po.poNumber} cancel ${said(res)}`;
        const fb = await call(A, 'fallback', 'get', `/inventory/rfq/${po.linkedRfq}/fallback-options?purchaseOrderId=${po._id}`);
        const option = (data(fb)?.options || []).find((o) => o.enough && !o.expired);
        if (option && chance(0.5)) {
          const r = await call(A, 'reaward', 'post', `/inventory/rfq/${po.linkedRfq}/reaward`, { purchaseOrderId: idOf(po._id), quoteId: idOf(option.quoteId), reason: 'the other supplier takes it over' });
          return `${po.poNumber} cancel → re-award ${said(r)}`;
        }
        const d = await call(A, 'drop', 'post', `/inventory/rfq/${po.linkedRfq}/drop-award`, { purchaseOrderId: idOf(po._id), reason: 'request it again later' });
        return `${po.poNumber} cancel → release ${said(d)}`;
      },
      async cancelRfq() {
        if (!back(0.4)) return 'skip';
        const rfq = pick(await rfqsOf(['draft', 'sent', 'partially_received', 'all_received', 'closed']));
        if (!rfq) return 'skip';
        return `${rfq.rfqNumber} cancel ${said(await call(A, 'cancelRfq', 'post', `/inventory/rfq/${rfq._id}/cancel`, { reason: 'not needed this way' }))}`;
      },
      async poFromMr() {
        if (!chance(0.4)) return 'skip';
        const found = await planLines((p) => p.toRfq > 0);
        if (!found.length) return 'skip';
        const { mr } = pick(found);
        const pre = await call(A, 'prefill', 'get', `/inventory/purchase-order/prefill/${mr._id}?itemType=other`);
        const lines = ok(pre) ? (data(pre)?.lines || []) : [];
        if (!lines.length) return 'nothing to buy';
        const over = chance(0.15);
        const res = await call(A, 'poFromMr', 'post', '/inventory/purchase-order', { supplier: idOf(pick(SUP)), materialRequisition: mr._id, expectedDeliveryDate: day(6), items: lines.map((l) => ({ ...l, rate: between(5, 20), quantity: over ? l.quantity + 5 : l.quantity })) });
        if (over) { expect(res.status).toBe(400); return `PO over the need: refused ${said(res)}`; }
        return `PO from ${mr.requisitionNo} ${said(res)}`;
      },
      async grn() {
        const po = pick((await posOf({ poStatus: { $in: ['sent_to_vendor', 'partially_received'] } })).filter((p) => !p.hold?.active));
        if (!po) return 'skip';
        const items = po.items.map((l, i) => ({ l, i, open: Math.max(0, (l.quantity || 0) - (l.receivedQty || 0) - (l.shortClosedQty || 0)) })).filter((x) => x.open > 0);
        if (!items.length) return 'nothing open';
        const over = chance(0.1);
        batchNo += 1;
        const res = await call(A, 'grn', 'post', '/inventory/grn', {
          purchaseOrder: po._id, receiptDate: day(0),
          items: items.filter(() => chance(0.8)).concat(items.slice(0, 1)).filter((x, k, all) => all.indexOf(x) === k)
            .map((x) => ({ poItemIndex: x.i, receivedQty: over ? x.open + 3 : (chance(0.5) ? x.open : between(1, x.open)), storageLocation: String(bin._id), batchNumber: `W${seed}-${batchNo}-${x.i}` })),
        });
        if (over) { expect(res.status).toBe(400); return `${po.poNumber} over-receipt refused`; }
        if (!ok(res)) return `${po.poNumber} GRN refused ${said(res)}`;
        const grn = data(res);
        await call(A, 'submitQc', 'post', `/inventory/grn/${grn._id}/submit-qc`);
        const qc = await call(A, 'qc', 'post', `/inventory/grn/${grn._id}/complete-qc`, { items: grn.items.map((l, k) => ({ itemIndex: k, acceptedQty: l.receivedQty })) });
        return `${po.poNumber} ${grn.grnNumber} ${grn.items.map((l) => l.receivedQty).join('+')} posted ${said(qc)}`;
      },
      async cancelGrn() {
        if (!back(0.5)) return 'skip';
        const poIds = (await posOf()).map((p) => p._id);
        const grn = pick(await GRN.find({ purchaseOrder: { $in: poIds }, grnStatus: 'posted', status: 1 }).lean());
        if (!grn) return 'skip';
        return `${grn.grnNumber} cancel ${said(await call(A, 'cancelGrn', 'post', `/inventory/grn/${grn._id}/cancel`, { reason: 'booked on the wrong lot' }))}`;
      },
      async shortClose() {
        if (!back(0.3)) return 'skip';
        const po = pick((await posOf({ poStatus: 'partially_received' })).filter((p) => !p.hold?.active));
        if (!po) return 'skip';
        const line = po.items.find((l) => (l.quantity || 0) - (l.receivedQty || 0) - (l.shortClosedQty || 0) > 0);
        if (!line) return 'nothing open';
        const qty = line.quantity - line.receivedQty - (line.shortClosedQty || 0);
        return `${po.poNumber} short close ${qty} ${said(await call(A, 'shortClose', 'post', `/inventory/purchase-order/${po._id}/short-close`, { lines: [{ poItemId: idOf(line._id), qty }], reason: 'supplier cannot send the rest' }))}`;
      },
      async closeMr() {
        if (!back(0.25)) return 'skip';
        const mr = pick(await mrs(['approved', 'partially_fulfilled']));
        if (!mr) return 'skip';
        return `${mr.requisitionNo} close ${said(await call(A, 'closeMr', 'post', `/inventory/material-requisition/${mr._id}/close`, { reason: 'no more needed now' }))}`;
      },
      async reopenMr() {
        const mr = pick(await mrs(['closed']));
        if (!mr) return 'skip';
        return `${mr.requisitionNo} re-open ${said(await call(A, 'reopenMr', 'post', `/inventory/material-requisition/${mr._id}/reopen`))}`;
      },
      async amendMr() {
        // Mostly a cancelled MR not amended yet; now and then one already amended (must be refused)
        const cancelled = await mrs(['cancelled']);
        const amended = new Set((await MaterialRequisition.find({ amendedFrom: { $in: cancelled.map((m) => m._id) }, status: 1 }).select('amendedFrom').lean()).map((m) => String(m.amendedFrom)));
        const mr = chance(0.85) ? pick(cancelled.filter((m) => !amended.has(String(m._id)))) : pick(cancelled);
        if (!mr) return 'skip';
        const res = await call(A, 'amendMr', 'post', `/inventory/material-requisition/${mr._id}/amend`);
        if (!ok(res)) return `${mr.requisitionNo} amend ${said(res)}`;
        const copy = data(res);
        mine.push(idOf(copy));
        await call(A, 'submit', 'post', `/inventory/material-requisition/${copy._id}/submit`);
        return `${mr.requisitionNo} amended as ${copy.requisitionNo}, submitted`;
      },
      async cancelMr() {
        if (!back(0.15)) return 'skip';
        const mr = pick(await mrs(['draft', 'pending_approval', 'under_review', 'approved']));
        if (!mr) return 'skip';
        return `${mr.requisitionNo} cancel ${said(await call(A, 'cancelMr', 'post', `/inventory/material-requisition/${mr._id}/cancel`, { reason: 'job dropped by the client' }))}`;
      },
    };
    // Forward more often than backward, so the walk reaches GRN and back many times
    const weighted = [
      ...Array(2).fill('newMr'), ...Array(3).fill('review'), 'release', 'rejection', ...Array(3).fill('sendForRfq'), 'undoSend', 'sendBack',
      ...Array(3).fill('createRfq'), 'sendDraftRfq', 'addSupplier', ...Array(4).fill('quote'), ...Array(3).fill('select'), 'undoSelection',
      ...Array(3).fill('sendForPo'), 'deleteDraftPo', ...Array(2).fill('editDraftPo'), ...Array(3).fill('sendPo'), 'holdResume', 'cancelPo', 'cancelRfq', 'poFromMr',
      ...Array(4).fill('grn'), 'cancelGrn', 'shortClose', 'cancelMr', 'closeMr', 'reopenMr', 'amendMr',
    ];
    // Backward-heavy walks: phase 1 only goes forward (builds POs and GRNs), phase 2 adds every backward action
    // several times over, so each stage is unwound from deep state
    const BACKWARD = new Set(['undoSend', 'sendBack', 'undoSelection', 'deleteDraftPo', 'holdResume', 'cancelPo', 'cancelRfq', 'cancelGrn', 'shortClose', 'cancelMr', 'closeMr']);
    const forwardOnly = weighted.filter((n) => !BACKWARD.has(n));
    const backHeavy = [...weighted, ...['undoSend', 'sendBack', 'undoSelection', 'deleteDraftPo', 'holdResume', 'cancelPo', 'cancelRfq', 'cancelGrn', 'shortClose'].flatMap((n) => Array(4).fill(n)), ...Array(3).fill('closeMr'), ...Array(2).fill('cancelMr')];
    const steps = seed >= 100 ? 90 : STEPS;
    const weightsAt = (step) => (seed < 100 ? weighted : step <= 45 ? forwardOnly : backHeavy);
    const idle = (o) => /^(skip|nothing|no quote|all suppliers)/.test(o);
    const did = new Set();
    for (let step = 1; step <= steps; step += 1) {
      const order = [...new Set(weightsAt(step).map((n) => [n, rnd()]).sort((a, b) => a[1] - b[1]).map(([n]) => n))];
      let name; let outcome = 'skip';
      for (const candidate of order) {
        name = candidate;
        try {
          outcome = await actions[name](); // eslint-disable-line no-await-in-loop
        } catch (e) {
          throw new Error(`seed ${seed} step ${step} (${name}) failed: ${e.message}\nwalk so far:\n${log.join('\n')}`);
        }
        if (!idle(outcome)) break;
      }
      log.push(`${step}. ${name}: ${outcome}`);
      if (!idle(outcome) && !/^(refused|.* refused)/.test(outcome)) did.add(name);
      try {
        await expectConsistent(`seed ${seed} step ${step} ${name}`); // eslint-disable-line no-await-in-loop
        await flowInvariants(`seed ${seed} step ${step} ${name} (${outcome})`, mine); // eslint-disable-line no-await-in-loop
      } catch (e) {
        throw new Error(`seed ${seed} step ${step} (${name}: ${outcome}) broke an invariant:\n${e.message}\nwalk so far:\n${log.join('\n')}`);
      }
    }
    console.log(`procurement walk seed ${seed} (${did.size} kinds of action done: ${[...did].sort().join(' ')}):\n${log.join('\n')}`);
    // The walk did real work, through to receiving
    expect(log.filter((l) => !/: (skip|nothing|no quote|all suppliers)/.test(l)).length).toBeGreaterThan(steps * 0.6);
    // Record what this walk did first, so the "together" test below still sees it
    did.forEach((n) => covered.add(n));
    // A walk may not reach the end of the flow on a different machine (the path depends on the database state and timing),
    // so each walk must only get through the early stages; the end of the flow is checked across all the walks together
    expect([...did]).toEqual(expect.arrayContaining(['review', 'createRfq', 'quote']));
  }, 600000);

  test('together the walks did every action of the flow at least once', () => {
    expect([...covered].sort()).toEqual(['addSupplier', 'amendMr', 'cancelGrn', 'cancelMr', 'cancelPo', 'cancelRfq', 'closeMr', 'createRfq', 'deleteDraftPo', 'editDraftPo', 'grn', 'holdResume', 'newMr', 'poFromMr',
      'quote', 'rejection', 'release', 'reopenMr', 'review', 'select', 'sendBack', 'sendDraftRfq', 'sendForPo', 'sendForRfq', 'sendPo', 'shortClose', 'undoSelection', 'undoSend']);
  });
});

describe('2. the same or opposite actions at the same moment', () => {
  // An approved, sent-for-RFQ MR with one item, an RFQ sent to two suppliers, both quoted
  const ready = async (name, qty = 30) => {
    const mr = await A.ok.post('/inventory/material-requisition', { origin: 'advance_purchase', purpose: { category: 'safety_stock', text: 'race' }, requestingDepartment: 'production', requiredDate: day(10), items: [{ itemType: 'other', itemName: name, quantity: qty, unit: 'Nos' }] });
    await A.ok.post(`/inventory/material-requisition/${mr._id}/submit`);
    await B.ok.post(`/inventory/material-requisition/${mr._id}/review-lines`, { lines: [{ lineId: idOf(mr.items[0]._id), decision: 'approved' }] });
    await B.ok.post(`/inventory/material-requisition/${mr._id}/send-for-rfq`, { lineIds: [idOf(mr.items[0]._id)] });
    return mr;
  };
  const quotedRfq = async (mr, qty = 30) => {
    const rfq = await A.ok.post('/inventory/rfq', { materialRequisition: mr._id, validUntil: day(10), suppliers: [{ supplier: idOf(SUP[0]) }, { supplier: idOf(SUP[1]) }], items: [{ itemType: 'other', itemName: mr.items[0].itemName, quantity: qty, unit: 'Nos', mrItemIndex: 0 }] });
    await A.ok.post(`/inventory/rfq/${rfq._id}/send`, { sendVia: 'manual' });
    const quotes = [];
    for (const [s, rate] of [[SUP[0], 7], [SUP[1], 8]]) {
      // eslint-disable-next-line no-await-in-loop
      quotes.push((await A.ok.post(`/inventory/rfq/${rfq._id}/quote`, { supplier: idOf(s), validUntil: day(30), items: [{ rfqItemIndex: 0, itemName: mr.items[0].itemName, quotedQty: qty, unit: 'Nos', rate }] })).quote);
    }
    return { rfq, quotes };
  };
  const statuses = (results) => results.map((r) => r.status).sort();
  const noServerError = (results) => results.forEach((r) => expect(r.status).toBeLessThan(500));
  const check = async (label, mr) => { await expectConsistent(label); await flowInvariants(label, [idOf(mr._id)]); };

  test('two RFQs for the whole need at once: one is made, the other refused', async () => {
    const mr = await ready('Race RFQ');
    const body = { materialRequisition: mr._id, validUntil: day(10), suppliers: [{ supplier: idOf(SUP[0]) }], items: [{ itemType: 'other', itemName: 'Race RFQ', quantity: 30, unit: 'Nos', mrItemIndex: 0 }] };
    const res = await Promise.all([A.post('/inventory/rfq', body), A.post('/inventory/rfq', body)]);
    noServerError(res);
    expect(res.filter((r) => r.status < 300)).toHaveLength(1);
    expect(await VendorRFQ.countDocuments({ materialRequisition: mr._id, status: { $ne: 2 } })).toBe(1);
    await check('two RFQs at once', mr);
  });

  test('two selections at once (different suppliers): one wins', async () => {
    const mr = await ready('Race Select');
    const { rfq, quotes } = await quotedRfq(mr);
    const res = await Promise.all(quotes.map((q) => A.post(`/inventory/rfq/${rfq._id}/select-quote`, { quoteId: idOf(q), selectionReason: 'race' })));
    noServerError(res);
    expect(res.filter((r) => r.status < 300)).toHaveLength(1);
    expect((await VendorRFQ.findById(rfq._id).lean()).awards).toHaveLength(1);
    await check('two selections at once', mr);
  });

  test('Send for PO twice at once: one set of POs', async () => {
    const mr = await ready('Race SendForPo');
    const { rfq, quotes } = await quotedRfq(mr);
    await A.ok.post(`/inventory/rfq/${rfq._id}/select-quote`, { quoteId: idOf(quotes[0]), selectionReason: 'cheapest' });
    const res = await Promise.all([1, 2, 3].map(() => A.post(`/inventory/rfq/${rfq._id}/generate-po`)));
    noServerError(res);
    expect(res.filter((r) => r.status < 300)).toHaveLength(1);
    expect(await PurchaseOrder.countDocuments({ linkedRfq: rfq._id, status: 1 })).toBe(1);
    await check('Send for PO at once', mr);
  });

  test('Undo selection and Send for PO at once: either the selection is undone with no PO, or the PO is made and the selection stays', async () => {
    const mr = await ready('Race UndoVsPo');
    const { rfq, quotes } = await quotedRfq(mr);
    await A.ok.post(`/inventory/rfq/${rfq._id}/select-quote`, { quoteId: idOf(quotes[0]), selectionReason: 'cheapest' });
    const res = await Promise.all([A.post(`/inventory/rfq/${rfq._id}/undo-selection`, { reason: 'compare again' }), A.post(`/inventory/rfq/${rfq._id}/generate-po`)]);
    noServerError(res);
    const after = await VendorRFQ.findById(rfq._id).lean();
    const pos = await PurchaseOrder.countDocuments({ linkedRfq: rfq._id, status: 1 });
    if (pos) expect(after.awards.every((a) => a.purchaseOrder)).toBe(true);
    else expect(after.awards).toEqual([]);
    expect(res.filter((r) => r.status < 300)).toHaveLength(1);
    await check('undo vs Send for PO', mr);
  });

  test('Send to supplier twice at once: one number, sent once', async () => {
    const mr = await ready('Race SendPo');
    const { rfq, quotes } = await quotedRfq(mr);
    await A.ok.post(`/inventory/rfq/${rfq._id}/select-quote`, { quoteId: idOf(quotes[0]), selectionReason: 'cheapest' });
    const po = (await A.ok.post(`/inventory/rfq/${rfq._id}/generate-po`)).purchaseOrders[0];
    await A.ok.put(`/inventory/purchase-order/${po._id}`, { modeOfTransport: 'road' });
    const res = await Promise.all([1, 2].map(() => A.post(`/inventory/purchase-order/${po._id}/send-to-vendor`, { sendVia: 'manual' })));
    noServerError(res);
    const after = await PurchaseOrder.findById(po._id).lean();
    expect(after.poStatus).toBe('sent_to_vendor');
    expect(after.poNumber).toMatch(/^PO-\d{4}-\d{4}$/);
    expect(await PurchaseOrder.countDocuments({ poNumber: after.poNumber })).toBe(1);
    await check('send twice at once', mr);
  });

  test('delete the draft and Send to supplier at once: one wins', async () => {
    const mr = await ready('Race DeleteVsSend');
    const { rfq, quotes } = await quotedRfq(mr);
    await A.ok.post(`/inventory/rfq/${rfq._id}/select-quote`, { quoteId: idOf(quotes[0]), selectionReason: 'cheapest' });
    const po = (await A.ok.post(`/inventory/rfq/${rfq._id}/generate-po`)).purchaseOrders[0];
    await A.ok.put(`/inventory/purchase-order/${po._id}`, { modeOfTransport: 'road' });
    const res = await Promise.all([A.post(`/inventory/purchase-order/${po._id}/send-to-vendor`, { sendVia: 'manual' }), A.delete(`/inventory/purchase-order/${po._id}`)]);
    noServerError(res);
    expect(statuses(res).filter((s) => s < 300)).toHaveLength(1);
    const after = await PurchaseOrder.findById(po._id).lean();
    expect(after.status === 1 ? after.poStatus : 'deleted').toMatch(/^(sent_to_vendor|deleted)$/);
    await check('delete vs send', mr);
  });

  test('cancel the MR and make an RFQ for it at once: never both', async () => {
    const mr = await ready('Race CancelVsRfq');
    const res = await Promise.all([
      A.post(`/inventory/material-requisition/${mr._id}/cancel`, { reason: 'job dropped by the client' }),
      A.post('/inventory/rfq', { materialRequisition: mr._id, validUntil: day(10), suppliers: [{ supplier: idOf(SUP[0]) }], items: [{ itemType: 'other', itemName: 'Race CancelVsRfq', quantity: 30, unit: 'Nos', mrItemIndex: 0 }] }),
    ]);
    noServerError(res);
    const cancelled = (await MaterialRequisition.findById(mr._id).lean()).mrStatus === 'cancelled';
    const rfqs = await VendorRFQ.countDocuments({ materialRequisition: mr._id, status: { $ne: 2 }, rfqStatus: { $ne: 'cancelled' } });
    expect(cancelled && rfqs > 0).toBe(false);
    await expectConsistent('cancel MR vs RFQ');
  });

  test('send an item back and make an RFQ for it at once: never both', async () => {
    const mr = await ready('Race BackVsRfq');
    const res = await Promise.all([
      A.post(`/inventory/material-requisition/${mr._id}/send-back`, { lineIds: [idOf(mr.items[0]._id)], reason: 'needs a second look' }),
      A.post('/inventory/rfq', { materialRequisition: mr._id, validUntil: day(10), suppliers: [{ supplier: idOf(SUP[0]) }], items: [{ itemType: 'other', itemName: 'Race BackVsRfq', quantity: 30, unit: 'Nos', mrItemIndex: 0 }] }),
    ]);
    noServerError(res);
    const sentBack = (await MaterialRequisition.findById(mr._id).lean()).items[0].review?.sentBack === true;
    const rfqs = await VendorRFQ.countDocuments({ materialRequisition: mr._id, status: { $ne: 2 }, rfqStatus: { $ne: 'cancelled' } });
    expect(sentBack && rfqs > 0).toBe(false);
    await check('send back vs RFQ', mr);
  });

  test('undo send and make an RFQ for it at once: never both', async () => {
    const mr = await ready('Race UndoSendVsRfq');
    const res = await Promise.all([
      B.post(`/inventory/material-requisition/${mr._id}/undo-send`, { lineIds: [idOf(mr.items[0]._id)] }),
      A.post('/inventory/rfq', { materialRequisition: mr._id, validUntil: day(10), suppliers: [{ supplier: idOf(SUP[0]) }], items: [{ itemType: 'other', itemName: 'Race UndoSendVsRfq', quantity: 30, unit: 'Nos', mrItemIndex: 0 }] }),
    ]);
    noServerError(res);
    const takenBack = (await MaterialRequisition.findById(mr._id).lean()).items[0].rfqSendPending === true;
    const rfqs = await VendorRFQ.countDocuments({ materialRequisition: mr._id, status: { $ne: 2 }, rfqStatus: { $ne: 'cancelled' } });
    expect(takenBack && rfqs > 0).toBe(false);
    await check('undo send vs RFQ', mr);
  });

  test('two GRNs for the whole PO at once, and cancel the PO during a receipt: never more than ordered', async () => {
    const mr = await ready('Race Grn');
    const { rfq, quotes } = await quotedRfq(mr);
    await A.ok.post(`/inventory/rfq/${rfq._id}/select-quote`, { quoteId: idOf(quotes[0]), selectionReason: 'cheapest' });
    const po = (await A.ok.post(`/inventory/rfq/${rfq._id}/generate-po`)).purchaseOrders[0];
    await A.ok.post(`/inventory/purchase-order/${po._id}/send-to-vendor`, { sendVia: 'manual' });
    const body = (b) => ({ purchaseOrder: po._id, receiptDate: day(0), items: [{ poItemIndex: 0, receivedQty: 30, storageLocation: String(bin._id), batchNumber: b }] });
    const res = await Promise.all([A.post('/inventory/grn', body('RG1')), A.post('/inventory/grn', body('RG2')), A.post(`/inventory/purchase-order/${po._id}/cancel`, { reason: 'supplier backed out' })]);
    noServerError(res);
    const grns = await GRN.find({ purchaseOrder: po._id, status: 1 }).lean();
    const poNow = await PurchaseOrder.findById(po._id).lean();
    // At most one receipt for the 30; a cancelled PO has no receipt in progress
    expect(grns.length).toBeLessThanOrEqual(1);
    if (poNow.poStatus === 'cancelled') expect(grns).toHaveLength(0);
    for (const g of grns) {
      await A.ok.post(`/inventory/grn/${g._id}/submit-qc`); // eslint-disable-line no-await-in-loop
      await A.ok.post(`/inventory/grn/${g._id}/complete-qc`, { items: [{ itemIndex: 0, acceptedQty: 30 }] }); // eslint-disable-line no-await-in-loop
    }
    await check('two GRNs + cancel at once', mr);
  });
});
