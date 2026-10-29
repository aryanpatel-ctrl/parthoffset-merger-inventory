/**
 * FORWARD–BACK LADDER (QA, 2026-10-24): every step of the purchase flow goes forward, is undone with the undo the
 * product offers at that step, and goes forward again, leaving nothing stuck and no figure wrong.
 *
 * One advance-purchase MR with two lines: a paper stocked in Sheets and bought in Ream (1 Ream = 500 Sheets) and an
 * "other" item (glue, Kg). One RFQ per item type (product rule), so steps S5..S15 act on two tracks (paper, other).
 * People: requester R, approver B (≠ R), buyer / store A, quality inspector Q (only grn_read + grn_qc, so QC does not
 * post; the store posts), reviewer V (only quotationReview_read + quotationReview_approve). A = receiver, Q = inspector
 * (receiver ≠ inspector). Quotation Review is ON (2026-10-25): A sends the quotes for review, V selects and sends for PO.
 *
 *   step                         forward                                   back (the product's undo)
 *   S1  MR created (draft)       R creates                                  R deletes the draft
 *   S2  MR submitted             R submits                                  B rejects (→ back to the requester) + R edits
 *   S3  MR reviewed              B: paper approved 4000 of 5000, glue 100   R cancels + amends (-1 draft) + submits
 *   S4  sent for RFQ             B sends                                    B "undo send"
 *   S5  RFQs created (draft)     A: paper 8 Ream, glue 100 Kg, 2 suppliers  A deletes the drafts
 *   S6  RFQs sent                A sends                                    A cancels the RFQs + makes them again (draft)
 *   S7  quotes recorded          A records both suppliers' quotes           A removes the quotes (suppliers waiting)
 *   S8  sent for Quotation Rev.  A sends the RFQs for review (CS)           V sends the CS back to the buyer
 *   S9  award selected           V selects supplier 1 on the CS             V "undo selection" on the CS
 *   S10 Send for PO              V on the CS: draft POs (no number)         A deletes the draft POs
 *   S11 PO sent                  A sends to the supplier                    A cancels the POs + amends (-1 draft)
 *   S12 gate entry               A records the challans                     A cancels the gate entries
 *   S13 GRN created              A: GRN from the gate entry                 A deletes the draft GRNs (entry open again)
 *   S14 GRN sent to QC           A                                          A cancels the GRNs + amends (-1 draft)
 *   S15 QC completed             Q: paper 6/2 Ream, glue 90/10 Kg           Q resets QC
 *   S16 posted to stock          A posts (rejected → quarantine + return)   A cancels the posted GRNs (stock reversed,
 *                                                                           return cancelled) + amends + QC again
 *
 * THE CHECK: snapshot() is the business state (no ids, numbers, timestamps or history): MR lines (asked, decision,
 * approved, rfqSendPending, poQty, issued, plan: need / toRfq / rfqQty / onOrder / required / toBuy / received), RFQ
 * lines + suppliers + awards + in review, live Quotation Reviews (status, selected suppliers), quotes, PO lines (qty, rate, received, pending, shortClosed, hold, revision), gate
 * entries, GRN lines, stock rows (qty, rate, value, ledger net), purchase returns, live document counts.
 *   A) LADDER k = 1..15: fresh DB → forward to S_k → back one step at a time to S0, each back must give exactly the
 *      snapshot before that forward step → forward again to S15, each step equal to the reference run.
 *   B) ZIG-ZAG: forward → back → forward at every step (+ hold/resume and revise/discard at S10).
 *   C) back actions the product refuses at a state: 4xx (never 5xx) and the snapshot unchanged.
 * expectConsistent (stock = ledger, PO received = posted GRNs, MR poQty = live POs) after every action.
 *
 * WHITELIST (the only differences accepted, applied in snapshot()):
 *   W1 MR status "rejected" is shown as "draft": the product's way back from "submitted" is the approver's rejection;
 *      a rejected MR is a docstatus-0 draft the requester edits and submits again (as a draft).
 *   W2 cancelled / deleted documents are history, not state (only live documents are in the snapshot); document
 *      numbers (a re-made RFQ, an amendment "-1") are not compared.
 *   W3 a stock row left at quantity 0 with a net-zero ledger (by a reversal) is the same as no row.
 *   W4 a Quotation Review sent back (or cancelled) is history: only live ones (pending review / selected / sent for PO)
 *      are in the snapshot; sent again it is the same CS in a new version (versions are not compared).
 * Tests named "fixed: ..." fail on purpose: a real product bug (see the report in the test name / message).
 */
const db = require('../helpers/db');
const fx = require('../helpers/fixtures');
const { api, makeUser } = require('../helpers/http');
const { expectConsistent } = require('../helpers/invariants');
const Supplier = require('../../modules/master/models/supplier.model');
const Paper = require('../../modules/master/models/paper.model');
const lineReview = require('../../modules/inventory/services/mrLineReview');

const {
  MaterialRequisition, VendorRFQ, VendorQuote, PurchaseOrder, GateEntry, GRN, PurchaseReturn, DebitNote,
  InventoryStock, InventoryLocation, InventoryTransaction, QuotationReview,
} = fx.models;

jest.setTimeout(60 * 60 * 1000);
beforeAll(db.connect);
afterAll(db.disconnect);

const T0 = Date.now();
afterAll(() => {
  // eslint-disable-next-line no-console
  console.log(`ladderForwardBack: ${Math.round((Date.now() - T0) / 1000)} s, ${stats.http} HTTP calls, ${stats.snapshots} snapshots, ${stats.refused} refusals checked`);
});

const day = (n) => new Date(Date.now() + n * 864e5).toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' });
const idOf = (v) => String(v?._id || v);
const r4 = (v) => Math.round((Number(v) || 0) * 1e4) / 1e4;
const stats = { http: 0, snapshots: 0, refused: 0 };

// ------------------------------------------------------------------ people and masters (made again on every fresh DB)
let R; let B; let A; let Q; let V; let s1; let s2; let paper; let bin;
const PAPER = 'Ladder Art Card - 300 GSM';
const GLUE = 'Ladder Glue';
const TRACKS = ['paper', 'other'];

const counted = (c) => {
  const out = { ok: {} };
  ['get', 'post', 'put', 'patch', 'delete'].forEach((m) => {
    out[m] = (...a) => { stats.http += 1; return c[m](...a); };
    out.ok[m] = (...a) => { stats.http += 1; return c.ok[m](...a); };
  });
  return out;
};

const fresh = async () => {
  await db.clear();
  // The requester's role (not a Super Admin): MR rights, approve included (other people's MRs) but not "Approve own MR",
  // so deciding his own MR is refused by the own-right rule (2026-10-25)
  R = counted(api(await makeUser({ name: 'Requester', permissions: ['materialRequisition_read', 'materialRequisition_create', 'materialRequisition_update', 'materialRequisition_delete', 'materialRequisition_cancel', 'materialRequisition_approve'] })));
  B = counted(api(await makeUser({ name: 'Approver', superAdmin: true })));
  A = counted(api(await makeUser({ name: 'Store', superAdmin: true })));
  Q = counted(api(await makeUser({ name: 'Inspector', permissions: ['grn_read', 'grn_qc'] })));
  V = counted(api(await makeUser({ name: 'Reviewer', permissions: ['quotationReview_read', 'quotationReview_approve'] })));
  await fx.setting('quotation_review_required', true, 'approval');
  const base = { gstRegistrationType: 'unregistered', state: 'Gujarat', status: 1, itemTypes: ['paper', 'other'] };
  s1 = await Supplier.create({ ...base, supplierName: 'Ladder Mill One' });
  s2 = await Supplier.create({ ...base, supplierName: 'Ladder Mill Two' });
  paper = await Paper.create({ quality: 'Ladder Art Card', gsm: 300, stockUom: 'Sheets', purchaseUoms: [{ uom: 'Ream', conversionFactor: 500 }], status: 1 });
  bin = await fx.location();
  return newCtx();
};
const newCtx = () => ({ mr: null, rfq: {}, quotes: {}, cs: {}, po: {}, ge: {}, grn: {} });

// ------------------------------------------------------------------ the snapshot

const supplierName = new Map();
const nameOf = async (id) => {
  const key = idOf(id);
  if (!supplierName.has(key)) supplierName.set(key, (await Supplier.findById(key).select('supplierName').lean())?.supplierName || key);
  return supplierName.get(key);
};
const byKey = (rows) => rows.sort((a, b) => JSON.stringify(a).localeCompare(JSON.stringify(b)));

const snapshot = async () => {
  stats.snapshots += 1;
  // MRs: live = not deleted, not cancelled (W2); rejected shown as draft (W1)
  const mrs = await MaterialRequisition.find({ status: { $ne: 2 }, mrStatus: { $ne: 'cancelled' } }).lean();
  const mr = [];
  for (const m of mrs) {
    // eslint-disable-next-line no-await-in-loop
    const plan = await A.ok.get(`/inventory/material-requisition/${m._id}/rfq-plan`);
    mr.push({
      status: m.mrStatus === 'rejected' ? 'draft' : m.mrStatus,
      origin: m.origin,
      lines: m.items.map((l, i) => {
        const p = plan.items[i] || {};
        return {
          item: l.itemName, unit: l.unit, asked: r4(l.quantity), decision: lineReview.decisionOf(l), approvedQty: l.review?.approvedQty ?? null,
          allowed: r4(lineReview.allowedQty(l)), rfqSendPending: !!l.rfqSendPending, poQty: r4(l.poQty), issued: r4(l.issuedQty),
          plan: { need: r4(p.need), toRfq: r4(p.toRfq), rfqQty: r4(p.rfqQty), onOrder: r4(p.onOrder), required: r4(p.required), toBuy: r4(p.toBuy), received: r4(p.receivedQty) },
        };
      }),
    });
  }
  const rfqDocs = await VendorRFQ.find({ status: { $ne: 2 }, rfqStatus: { $ne: 'cancelled' } }).lean();
  const rfq = [];
  for (const r of rfqDocs) {
    const awards = [];
    // eslint-disable-next-line no-restricted-syntax
    for (const a of r.awards || []) {
      // eslint-disable-next-line no-await-in-loop
      awards.push({ line: r.items[a.rfqItemIndex]?.itemName, supplier: await nameOf(a.supplier), quantity: r4(a.quantity), awardedQty: a.awardedQty === undefined || a.awardedQty === null ? null : r4(a.awardedQty), hasPo: !!a.purchaseOrder, released: !!a.releasedFrom });
    }
    const suppliers = [];
    // eslint-disable-next-line no-restricted-syntax
    for (const s of r.suppliers || []) {
      // eslint-disable-next-line no-await-in-loop
      suppliers.push({ name: await nameOf(s.supplier), responseStatus: s.responseStatus || null, quoteReceived: !!s.quoteReceived });
    }
    rfq.push({
      status: r.rfqStatus, poGenerated: !!r.purchaseOrderGenerated, inReview: !!r.quotationReviewLock,
      lines: r.items.map((l) => ({ item: l.itemName, unit: l.unit, quantity: r4(l.quantity), factor: l.conversionFactor || 1 })),
      suppliers: byKey(suppliers), awards: byKey(awards),
    });
  }
  const liveRfqIds = rfqDocs.map((r) => r._id);
  // Live Quotation Reviews (W4: sent back / cancelled are history)
  const cs = (await QuotationReview.find({ vendorRFQ: { $in: liveRfqIds }, status: { $in: ['pending_review', 'selected', 'sent_for_po'] } }).lean())
    .map((c) => ({ status: c.status, selected: [...(c.selectedSuppliers || [])].sort() }));
  const quoteDocs = await VendorQuote.find({ status: { $ne: 2 }, vendorRFQ: { $in: liveRfqIds } }).lean();
  const quotes = [];
  for (const q of quoteDocs) {
    // eslint-disable-next-line no-await-in-loop
    quotes.push({ supplier: await nameOf(q.supplier), status: q.quoteStatus, lines: q.items.map((l) => ({ item: l.itemName, unit: l.unit, qty: r4(l.quotedQty), rate: r4(l.rate) })) });
  }
  const poDocs = await PurchaseOrder.find({ status: { $ne: 2 }, poStatus: { $ne: 'cancelled' } }).lean();
  const po = [];
  for (const p of poDocs) {
    po.push({
      // eslint-disable-next-line no-await-in-loop
      supplier: await nameOf(p.supplier), status: p.poStatus, onHold: !!p.hold?.active, revision: p.revision || 0, total: r4(p.totalAmount),
      lines: p.items.map((l) => ({ item: l.itemName, unit: l.unit, factor: l.conversionFactor || 1, quantity: r4(l.quantity), rate: r4(l.rate), received: r4(l.receivedQty), pending: r4(l.pendingQty ?? l.quantity), shortClosed: r4(l.shortClosedQty) })),
    });
  }
  const gate = (await GateEntry.find({ status: 1, entryStatus: { $in: ['open', 'received'] } }).lean())
    .map((g) => ({ status: g.entryStatus, unordered: !!g.unordered, lines: g.items.map((l) => ({ item: l.itemName, challanQty: r4(l.challanQty) })) }));
  const grn = (await GRN.find({ status: { $ne: 2 }, grnStatus: { $ne: 'cancelled' } }).lean())
    .map((g) => ({ status: g.grnStatus, posted: !!g.postedToInventory, fromGate: !!g.gateEntry, lines: g.items.map((l) => ({ item: l.itemName, unit: l.unit, received: r4(l.receivedQty), accepted: r4(l.acceptedQty), rejected: r4(l.rejectedQty), qc: l.qcStatus || null, batch: l.batchNumber || null })) }));
  const returns = (await PurchaseReturn.find({ status: { $ne: 2 }, returnStatus: { $ne: 'cancelled' } }).lean())
    .map((x) => ({ status: x.returnStatus, lines: x.items.map((l) => ({ item: l.itemName, unit: l.unit, rejected: r4(l.rejectedQty), returnQty: r4(l.returnQty) })) }));
  const debitNotes = await DebitNote.countDocuments({ status: { $ne: 2 }, debitNoteStatus: { $ne: 'cancelled' } });
  // Stock rows with their ledger net (W3: a row at 0 with a net-zero ledger is no row)
  const quarantine = await InventoryLocation.find({ locationType: 'quarantine' }).select('_id').lean();
  const qIds = new Set(quarantine.map((l) => String(l._id)));
  const ledger = new Map((await InventoryTransaction.aggregate([{ $match: { inventoryStock: { $ne: null } } }, { $group: { _id: '$inventoryStock', qty: { $sum: '$quantity' }, value: { $sum: '$value' } } }]))
    .map((x) => [String(x._id), x]));
  const stock = (await InventoryStock.find({ status: { $ne: 2 } }).lean())
    .map((s) => {
      const l = ledger.get(String(s._id)) || { qty: 0, value: 0 };
      // Rejected goods sit in their receipt's own quarantine row "QC-<GRN no>" (2026-10-29): going back cancels the GRN
      // and forward again makes a new one with the next number, so the row is compared as "QC-<GRN>", not by number
      const batch = /^QC-/.test(String(s.batchNumber || '')) ? 'QC-<GRN>' : (s.batchNumber || null);
      return { item: s.itemName, unit: s.unit, at: String(s.location) === String(bin._id) ? 'bin' : qIds.has(String(s.location)) ? 'quarantine' : String(s.locationName), batch, qty: r4(s.quantity), rate: r4(s.rate), value: r4(s.value), ledgerQty: r4(l.qty) };
    })
    .filter((s) => !(s.qty === 0 && s.ledgerQty === 0));
  // The work lists where a stuck document shows (W1/W2: the Review "rejected" and "ended" tabs are history)
  const total = (data) => (Array.isArray(data) ? data.length : data?.pagination?.total ?? (data?.data || data?.rows || []).length);
  const review = await A.ok.get('/inventory/material-requisition/review-stats');
  const ready = await A.ok.get('/inventory/rfq/ready-for-rfq');
  const lists = {
    review: { pending: review.pending, inProcess: review.inProcess, approved: review.approved },
    readyForRfq: total(ready),
    rfqPending: total(await A.ok.get('/inventory/rfq/pending')),
    poPendingReceipt: total(await A.ok.get('/inventory/purchase-order/pending-receipt')),
    grnPendingQc: total(await A.ok.get('/inventory/grn/pending-qc')),
    grnReadyToPost: total(await A.ok.get('/inventory/grn/ready-to-post')),
  };
  const flags = mrs.map((m) => ({ awaitingRfqSend: !!m.awaitingRfqSend, rejectedOpen: m.rejectedOpen || 0, linesInReview: m.linesInReview || 0 }));
  return {
    lists,
    mrFlags: byKey(flags),
    counts: { mr: mr.length, rfq: rfq.length, cs: cs.length, quote: quotes.length, po: po.length, gate: gate.length, grn: grn.length, return: returns.length, debitNote: debitNotes },
    mr: byKey(mr), rfq: byKey(rfq), cs: byKey(cs), quotes: byKey(quotes), po: byKey(po), gate: byKey(gate), grn: byKey(grn), returns: byKey(returns), stock: byKey(stock),
  };
};

/** Paths where two snapshots differ: "po[0].lines[1].received: expected 0, got 90" */
const diff = (want, got, path = '') => {
  if (JSON.stringify(want) === JSON.stringify(got)) return [];
  if (want && got && typeof want === 'object' && typeof got === 'object' && Array.isArray(want) === Array.isArray(got)) {
    const keys = [...new Set([...Object.keys(want), ...Object.keys(got)])];
    return keys.flatMap((k) => diff(want[k], got[k], Array.isArray(want) ? `${path}[${k}]` : path ? `${path}.${k}` : k));
  }
  return [`${path}: expected ${JSON.stringify(want)}, got ${JSON.stringify(got)}`];
};
const expectSame = (got, want, label) => {
  expect({ label, differences: diff(want, got) }).toEqual({ label, differences: [] });
};

// ------------------------------------------------------------------ the steps

const both = async (fn) => { for (const t of TRACKS) await fn(t); }; // eslint-disable-line no-restricted-syntax, no-await-in-loop
const mrLines = async (ctx) => (await R.ok.get(`/inventory/material-requisition/${ctx.mr}`)).items;
const lineIdOf = async (ctx, name) => idOf((await mrLines(ctx)).find((l) => l.itemName === name)._id);

const MR_BODY = () => ({
  origin: 'advance_purchase', purpose: { category: 'safety_stock', text: 'ladder test' }, requestingDepartment: 'production', requiredDate: day(20),
  items: [
    { itemType: 'paper', item: idOf(paper), itemModel: 'Paper', itemName: PAPER, quantity: 5000, unit: 'Sheets' },
    { itemType: 'other', itemName: GLUE, quantity: 100, unit: 'Kg' },
  ],
});
const RFQ_LINE = {
  paper: () => ({ itemType: 'paper', item: idOf(paper), itemModel: 'Paper', itemName: PAPER, quantity: 8, unit: 'Ream', mrItemIndex: 0 }),
  other: () => ({ itemType: 'other', itemName: GLUE, quantity: 100, unit: 'Kg', mrItemIndex: 1 }),
};
const RATES = { paper: [2000, 2100], other: [40, 44] };
// GRN: received / accepted / rejected per track (paper in Ream, glue in Kg)
const RECEIPT = { paper: { received: 8, accepted: 6, rejected: 2, batch: 'LP1' }, other: { received: 100, accepted: 90, rejected: 10, batch: 'LG1' } };

const makeRfqs = async (ctx) => both(async (t) => {
  const rfq = await A.ok.post('/inventory/rfq', { materialRequisition: ctx.mr, validUntil: day(7), suppliers: [{ supplier: idOf(s1) }, { supplier: idOf(s2) }], items: [RFQ_LINE[t]()] });
  ctx.rfq[t] = idOf(rfq);
});
const amendGrns = async (ctx) => both(async (t) => {
  ctx.grn[t] = idOf(await A.ok.post(`/inventory/grn/${ctx.grn[t]}/amend`));
});
const qc = async (ctx) => both(async (t) => {
  const { accepted, rejected } = RECEIPT[t];
  const res = await Q.ok.post(`/inventory/grn/${ctx.grn[t]}/complete-qc`, { items: [{ itemIndex: 0, acceptedQty: accepted, rejectedQty: rejected, rejectionReasonCode: 'physical_damage' }] });
  expect(res.posted).toBe(false); // the inspector may not post
});

/**
 * Each step: forward(ctx) and back(ctx, at) — at(j, label) checks an intermediate state of a composite back action
 * against the snapshot after step j of the same run.
 */
const STEPS = [
  {
    name: 'S1 MR created (draft)',
    forward: async (ctx) => { ctx.mr = idOf(await R.ok.post('/inventory/material-requisition', MR_BODY())); },
    back: async (ctx) => { await R.ok.delete(`/inventory/material-requisition/${ctx.mr}`); ctx.mr = null; },
  },
  {
    name: 'S2 MR submitted',
    forward: async (ctx) => { await R.ok.post(`/inventory/material-requisition/${ctx.mr}/submit`); },
    back: async (ctx) => {
      await B.ok.post(`/inventory/material-requisition/${ctx.mr}/reject`, { reason: 'please check the quantities again' });
      await R.ok.put(`/inventory/material-requisition/${ctx.mr}`, { remarks: 'checked after the rejection' });
    },
  },
  {
    name: 'S3 MR reviewed (paper approved 4000 of 5000, glue approved)',
    forward: async (ctx) => {
      await B.ok.post(`/inventory/material-requisition/${ctx.mr}/review-lines`, {
        lines: [
          { lineId: await lineIdOf(ctx, PAPER), decision: 'approved', approvedQty: 4000, reason: 'only 8 ream needed now' },
          { lineId: await lineIdOf(ctx, GLUE), decision: 'approved' },
        ],
      });
    },
    // No "undo decision" exists on an approved MR: cancel it, amend (a -1 draft copy), submit the copy
    back: async (ctx) => {
      await R.ok.post(`/inventory/material-requisition/${ctx.mr}/cancel`, { reason: 'decision to be taken again' });
      ctx.mr = idOf(await R.ok.post(`/inventory/material-requisition/${ctx.mr}/amend`));
      await R.ok.post(`/inventory/material-requisition/${ctx.mr}/submit`);
    },
  },
  {
    name: 'S4 sent for RFQ',
    forward: async (ctx) => { await B.ok.post(`/inventory/material-requisition/${ctx.mr}/send-for-rfq`); },
    back: async (ctx) => { await B.ok.post(`/inventory/material-requisition/${ctx.mr}/undo-send`, { lineIds: [await lineIdOf(ctx, PAPER), await lineIdOf(ctx, GLUE)] }); },
  },
  {
    name: 'S5 RFQs created (draft)',
    forward: makeRfqs,
    back: async (ctx) => both(async (t) => { await A.ok.delete(`/inventory/rfq/${ctx.rfq[t]}`); ctx.rfq[t] = null; }),
  },
  {
    name: 'S6 RFQs sent to 2 suppliers',
    forward: async (ctx) => both(async (t) => { await A.ok.post(`/inventory/rfq/${ctx.rfq[t]}/send`, { sendVia: 'manual' }); }),
    // A sent RFQ is not "unsent": it is cancelled and made again as a draft
    back: async (ctx, at) => {
      await both(async (t) => { await A.ok.post(`/inventory/rfq/${ctx.rfq[t]}/cancel`, { reason: 'wrong deadline, sent again' }); });
      await at(4, 'S6 back: RFQs cancelled = sent for RFQ, nothing in an RFQ');
      await makeRfqs(ctx);
    },
  },
  {
    name: 'S7 quotes recorded (both suppliers)',
    forward: async (ctx) => both(async (t) => {
      const rfq = await A.ok.get(`/inventory/rfq/${ctx.rfq[t]}`);
      const line = rfq.items[0];
      ctx.quotes[t] = [];
      for (const [i, s] of [s1, s2].entries()) { // eslint-disable-line no-restricted-syntax
        // eslint-disable-next-line no-await-in-loop
        const { quote } = await A.ok.post(`/inventory/rfq/${ctx.rfq[t]}/quote`, { supplier: idOf(s), validUntil: day(30), items: [{ rfqItemIndex: 0, itemName: line.itemName, quotedQty: line.quantity, unit: line.unit, rate: RATES[t][i] }] });
        ctx.quotes[t].push(idOf(quote));
      }
    }),
    back: async (ctx) => both(async (t) => {
      for (const q of ctx.quotes[t]) await A.ok.post(`/inventory/rfq/${ctx.rfq[t]}/quotes/${q}/remove`, { reason: 'entered by mistake' }); // eslint-disable-line no-restricted-syntax, no-await-in-loop
      ctx.quotes[t] = [];
    }),
  },
  {
    name: 'S8 sent for Quotation Review (CS)',
    forward: async (ctx) => both(async (t) => { ctx.cs[t] = idOf(await A.ok.post(`/inventory/rfq/${ctx.rfq[t]}/send-for-review`, { remarks: 'please review' })); }),
    // The reviewer sends it back: the RFQ is the buyer's again (sent again later: the same CS, next version)
    back: async (ctx) => both(async (t) => { await V.ok.post(`/inventory/quotation-review/${ctx.cs[t]}/send-back`, { remark: 'compare again please' }); }),
  },
  {
    name: 'S9 award selected on the CS (supplier one)',
    forward: async (ctx) => both(async (t) => { await V.ok.post(`/inventory/quotation-review/${ctx.cs[t]}/select`, { quoteId: ctx.quotes[t][0], selectionReason: 'cheapest' }); }),
    back: async (ctx) => both(async (t) => { await V.ok.post(`/inventory/quotation-review/${ctx.cs[t]}/undo-selection`, { reason: 'compare again please' }); }),
  },
  {
    name: 'S10 Send for PO on the CS (draft PO)',
    forward: async (ctx) => both(async (t) => {
      const made = await V.ok.post(`/inventory/quotation-review/${ctx.cs[t]}/send-for-po`);
      expect(made.purchaseOrders).toHaveLength(1);
      ctx.po[t] = idOf(made.purchaseOrders[0]);
    }),
    back: async (ctx) => both(async (t) => { await A.ok.delete(`/inventory/purchase-order/${ctx.po[t]}`); ctx.po[t] = null; }),
  },
  {
    name: 'S11 PO sent to the supplier',
    forward: async (ctx) => both(async (t) => { await A.ok.post(`/inventory/purchase-order/${ctx.po[t]}/send-to-vendor`, { sendVia: 'manual' }); }),
    // A sent PO is not "unsent": it is cancelled (award released) and amended (a -1 draft taking the award back)
    back: async (ctx) => both(async (t) => {
      await A.ok.post(`/inventory/purchase-order/${ctx.po[t]}/cancel`, { reason: 'sent too early' });
      ctx.po[t] = idOf(await A.ok.post(`/inventory/purchase-order/${ctx.po[t]}/amend`));
    }),
  },
  {
    name: 'S12 gate entry',
    forward: async (ctx) => both(async (t) => {
      const po = await A.ok.get(`/inventory/purchase-order/${ctx.po[t]}`);
      const res = await A.post('/inventory/gate-entries', { purchaseOrder: ctx.po[t], vehicleNumber: 'GJ01LD0001', challanNumber: `CH-${t}`, items: [{ poItemId: idOf(po.items[0]._id), challanQty: RECEIPT[t].received }] });
      if (res.status >= 400) throw new Error(`gate entry → ${res.status}: ${res.body?.message}`);
      ctx.ge[t] = idOf(res.body.data);
    }),
    back: async (ctx) => both(async (t) => {
      const res = await A.post(`/inventory/gate-entries/${ctx.ge[t]}/cancel`, { reason: 'entered twice' });
      if (res.status >= 400) throw new Error(`gate entry cancel → ${res.status}: ${res.body?.message}`);
      ctx.ge[t] = null;
    }),
  },
  {
    name: 'S13 GRN created (from the gate entry)',
    forward: async (ctx) => both(async (t) => {
      const po = await A.ok.get(`/inventory/purchase-order/${ctx.po[t]}`);
      const grn = await A.ok.post('/inventory/grn', { purchaseOrder: ctx.po[t], gateEntry: ctx.ge[t], receiptDate: day(0), items: [{ poItemId: idOf(po.items[0]._id), receivedQty: RECEIPT[t].received, storageLocation: idOf(bin), batchNumber: RECEIPT[t].batch }] });
      ctx.grn[t] = idOf(grn);
    }),
    back: async (ctx) => both(async (t) => { await A.ok.delete(`/inventory/grn/${ctx.grn[t]}`, { reason: 'made by mistake' }); ctx.grn[t] = null; }),
  },
  {
    name: 'S14 GRN sent to QC',
    forward: async (ctx) => both(async (t) => { await A.ok.post(`/inventory/grn/${ctx.grn[t]}/submit-qc`); }),
    // Not "unsent" from QC: cancelled (gate entry open again) and amended (-1 draft, takes the gate entry again)
    back: async (ctx, at) => {
      await both(async (t) => { await A.ok.post(`/inventory/grn/${ctx.grn[t]}/cancel`, { reason: 'wrong bin chosen' }); });
      await at(12, 'S14 back: GRNs cancelled = gate entries open again');
      await amendGrns(ctx);
    },
  },
  {
    name: 'S15 QC completed (accept part, reject part)',
    forward: qc,
    back: async (ctx) => both(async (t) => { await Q.ok.post(`/inventory/grn/${ctx.grn[t]}/reset-qc`); }),
  },
  {
    name: 'S16 posted to stock (rejected → quarantine + purchase return)',
    forward: async (ctx) => both(async (t) => { await A.ok.post(`/inventory/grn/${ctx.grn[t]}/post`); }),
    back: async (ctx, at) => {
      await both(async (t) => { await A.ok.post(`/inventory/grn/${ctx.grn[t]}/cancel`, { reason: 'posted against the wrong challan' }); });
      await at(12, 'S16 back: posted GRNs cancelled = gate entries open, nothing in stock, returns cancelled');
      await amendGrns(ctx);
      await both(async (t) => { await A.ok.post(`/inventory/grn/${ctx.grn[t]}/submit-qc`); });
      await qc(ctx);
    },
  },
];
const N = STEPS.length;

// ------------------------------------------------------------------ runners

const REF = []; // snapshots of the reference run: REF[j] = after step j (REF[0] = nothing)

/** Forward step j (1-based), invariants, snapshot; compared with the reference run when there is one */
const forward = async (ctx, j, label) => {
  await STEPS[j - 1].forward(ctx);
  await expectConsistent(`${label} ${STEPS[j - 1].name}`);
  const snap = await snapshot();
  if (REF[j]) expectSame(snap, REF[j], `${label} ${STEPS[j - 1].name} = reference`);
  return snap;
};
/** Back from step j: must give the state before step j (snaps[j - 1]) */
const back = async (ctx, j, snaps, label) => {
  const at = async (i, what) => {
    await expectConsistent(`${label} ${what}`);
    expectSame(await snapshot(), snaps[i], `${label} ${what}`);
  };
  await STEPS[j - 1].back(ctx, at);
  await expectConsistent(`${label} back ${STEPS[j - 1].name}`);
  expectSame(await snapshot(), snaps[j - 1], `${label} back ${STEPS[j - 1].name} = state before it`);
};

test('reference run: S1 → S16 forward, figures at the end', async () => {
  const ctx = await fresh();
  REF[0] = await snapshot();
  for (let j = 1; j <= N; j += 1) {
    REF[j] = await forward(ctx, j, 'ref'); // eslint-disable-line no-await-in-loop
    // Every step changes the business state (the snapshot is not blind to it)
    expect({ step: STEPS[j - 1].name, changed: diff(REF[j - 1], REF[j]).length > 0 }).toEqual({ step: STEPS[j - 1].name, changed: true });
  }
  // The end state, in figures: paper 4000 of 5000 approved = 8 Ream; 6 Ream = 3000 Sheets in stock at 4 / Sheet,
  // 2 Ream = 1000 Sheets in quarantine; glue 90 Kg in stock at 40, 10 in quarantine; two returns (2 Ream, 10 Kg)
  const end = REF[N];
  expect(end.counts).toEqual({ mr: 1, rfq: 2, cs: 2, quote: 4, po: 2, gate: 2, grn: 2, return: 2, debitNote: 0 });
  expect(end.cs).toEqual([{ status: 'sent_for_po', selected: ['Ladder Mill One'] }, { status: 'sent_for_po', selected: ['Ladder Mill One'] }]);
  expect(end.stock.map((s) => [s.item, s.at, s.qty, s.rate, s.value])).toEqual(expect.arrayContaining([
    [PAPER, 'bin', 3000, 4, 12000], [PAPER, 'quarantine', 1000, 4, 4000], [GLUE, 'bin', 90, 40, 3600], [GLUE, 'quarantine', 10, 40, 400],
  ]));
  expect(end.mr[0].lines.map((l) => [l.item, l.allowed, l.poQty, l.plan.onOrder, l.plan.toRfq])).toEqual([[PAPER, 4000, 4000, 4000, 0], [GLUE, 100, 100, 100, 0]]);
  expect(end.returns.map((r) => [r.status, r.lines[0].item, r.lines[0].returnQty]).sort()).toEqual([['draft', PAPER, 2], ['draft', GLUE, 10]]);
});

// ------------------------------------------------------------------ A) the ladder

for (let k = 1; k <= N; k += 1) {
  const name = `ladder k=${k}: forward to ${STEPS[k - 1].name}, back to S0 one step at a time, forward again to S16`;
  test(name, async () => {
    expect(REF[N]).toBeTruthy();
    const ctx = await fresh();
    const snaps = [await snapshot()];
    expectSame(snaps[0], REF[0], `k=${k} S0`);
    for (let j = 1; j <= k; j += 1) snaps[j] = await forward(ctx, j, `k=${k} fwd`); // eslint-disable-line no-await-in-loop
    for (let j = k; j >= 1; j -= 1) await back(ctx, j, snaps, `k=${k}`); // eslint-disable-line no-await-in-loop
    for (let j = 1; j <= N; j += 1) await forward(ctx, j, `k=${k} fwd again`); // eslint-disable-line no-await-in-loop
    expectSame(await snapshot(), REF[N], `k=${k} final = reference final`);
  });
}

// ------------------------------------------------------------------ B) zig-zag

test('zig-zag: at every step forward → back → forward again, plus hold / resume and revise / discard at S11; same end state', async () => {
  expect(REF[N]).toBeTruthy();
  const ctx = await fresh();
  const snaps = [await snapshot()];
  for (let j = 1; j <= N; j += 1) {
    snaps[j] = await forward(ctx, j, 'zz'); // eslint-disable-line no-await-in-loop
    await back(ctx, j, snaps, 'zz'); // eslint-disable-line no-await-in-loop
    snaps[j] = await forward(ctx, j, 'zz again'); // eslint-disable-line no-await-in-loop
    if (j === 11) {
      // Loops that must leave the sent PO exactly as it was
      // eslint-disable-next-line no-await-in-loop
      await both(async (t) => {
        await A.ok.post(`/inventory/purchase-order/${ctx.po[t]}/hold`, { reason: 'client payment pending' });
        await A.ok.post(`/inventory/purchase-order/${ctx.po[t]}/resume`, { note: 'payment received' });
      });
      await expectConsistent('zz S11 hold + resume'); // eslint-disable-line no-await-in-loop
      expectSame(await snapshot(), snaps[11], 'zz S11 hold + resume'); // eslint-disable-line no-await-in-loop
      // eslint-disable-next-line no-await-in-loop
      await both(async (t) => {
        await A.ok.post(`/inventory/purchase-order/${ctx.po[t]}/revise`, { reason: 'supplier asked for a change of date' });
        await A.ok.post(`/inventory/purchase-order/${ctx.po[t]}/discard-revision`);
      });
      await expectConsistent('zz S11 revise + discard'); // eslint-disable-line no-await-in-loop
      expectSame(await snapshot(), snaps[11], 'zz S11 revise + discard'); // eslint-disable-line no-await-in-loop
    }
  }
  expectSame(await snapshot(), REF[N], 'zig-zag final = reference final');
});

// ------------------------------------------------------------------ B2) the alternative undos

test('alternative undos: hold → release at review, send back to Review, withdraw + re-add a supplier, quote removed + re-entered, other supplier selected on the CS then undone and sent back; each lands on the same state', async () => {
  expect(REF[N]).toBeTruthy();
  const ctx = await fresh();
  const snaps = [await snapshot()];
  const lines = async () => ({ paper: await lineIdOf(ctx, PAPER), glue: await lineIdOf(ctx, GLUE) });
  for (let j = 1; j <= 2; j += 1) snaps[j] = await forward(ctx, j, 'alt'); // eslint-disable-line no-await-in-loop

  // S3 by another road: paper on hold, glue approved → the hold released (approved 4000) = the same review
  let ids = await lines();
  await B.ok.post(`/inventory/material-requisition/${ctx.mr}/review-lines`, { lines: [{ lineId: ids.paper, decision: 'hold' }, { lineId: ids.glue, decision: 'approved' }] });
  await expectConsistent('alt S3 paper held');
  await B.ok.post(`/inventory/material-requisition/${ctx.mr}/review-lines`, { lines: [{ lineId: ids.paper, decision: 'approved', approvedQty: 4000, reason: 'only 8 ream needed now' }] });
  await expectConsistent('alt S3 hold released');
  snaps[3] = await snapshot();
  expectSame(snaps[3], REF[3], 'alt S3 via hold → release = reviewed');
  snaps[4] = await forward(ctx, 4, 'alt');

  // S4 → back by the buyer: send back to Review (both lines) → the approver decides again → = reviewed (S3)
  ids = await lines();
  await A.ok.post(`/inventory/material-requisition/${ctx.mr}/send-back`, { lineIds: [ids.paper, ids.glue], reason: 'please check the paper size' });
  await expectConsistent('alt S4 sent back');
  await B.ok.post(`/inventory/material-requisition/${ctx.mr}/review-lines`, { lines: [{ lineId: ids.paper, decision: 'approved', approvedQty: 4000, reason: 'only 8 ream needed now' }, { lineId: ids.glue, decision: 'approved' }] });
  await expectConsistent('alt S4 decided again');
  expectSame(await snapshot(), snaps[3], 'alt S4 send back + decide again = reviewed (S3)');
  snaps[4] = await forward(ctx, 4, 'alt again');
  for (let j = 5; j <= 6; j += 1) snaps[j] = await forward(ctx, j, 'alt'); // eslint-disable-line no-await-in-loop

  // S6: supplier two withdrawn, then added back (it has not quoted): the RFQ asks both again
  await both(async (t) => {
    const rfq = await A.ok.get(`/inventory/rfq/${ctx.rfq[t]}`);
    const entry = rfq.suppliers.find((e) => idOf(e.supplier) === idOf(s2));
    await A.ok.post(`/inventory/rfq/${ctx.rfq[t]}/suppliers/${idOf(entry._id)}/withdraw`, { reason: 'asked by mistake', notifySupplier: false });
  });
  await expectConsistent('alt S6 supplier withdrawn');
  const withdrawn = await snapshot();
  expect(withdrawn.rfq.map((r) => r.suppliers.map((s) => s.responseStatus))).toEqual([['pending', 'withdrawn'], ['pending', 'withdrawn']]);
  await both(async (t) => { await A.ok.post(`/inventory/rfq/${ctx.rfq[t]}/suppliers`, { supplierIds: [idOf(s2)], sendVia: 'manual' }); });
  await expectConsistent('alt S6 supplier added back');
  const readded = await snapshot();
  // Observed, not whitelisted: is supplier two asked once again, or listed twice (withdrawn + asked)?
  expectSame(readded, snaps[6], 'alt S6 withdraw + add back = sent to both');
  snaps[7] = await forward(ctx, 7, 'alt');

  // S7: one quote removed and entered again = the same quotes
  await both(async (t) => {
    await A.ok.post(`/inventory/rfq/${ctx.rfq[t]}/quotes/${ctx.quotes[t][1]}/remove`, { reason: 'wrong rate typed' });
    const rfq = await A.ok.get(`/inventory/rfq/${ctx.rfq[t]}`);
    const line = rfq.items[0];
    const { quote } = await A.ok.post(`/inventory/rfq/${ctx.rfq[t]}/quote`, { supplier: idOf(s2), validUntil: day(30), items: [{ rfqItemIndex: 0, itemName: line.itemName, quotedQty: line.quantity, unit: line.unit, rate: RATES[t][1] }] });
    ctx.quotes[t][1] = idOf(quote);
  });
  await expectConsistent('alt S7 quote re-entered');
  expectSame(await snapshot(), snaps[7], 'alt S7 remove + re-enter a quote = quoted');

  // S8/S9: sent for review, the reviewer selects supplier two, undoes it and sends it back = quoted; then the reference
  // road (sent again: the same CS, version 2; supplier one selected)
  await both(async (t) => {
    ctx.cs[t] = idOf(await A.ok.post(`/inventory/rfq/${ctx.rfq[t]}/send-for-review`));
    await V.ok.post(`/inventory/quotation-review/${ctx.cs[t]}/select`, { quoteId: ctx.quotes[t][1], selectionReason: 'faster delivery' });
    await V.ok.post(`/inventory/quotation-review/${ctx.cs[t]}/undo-selection`, { reason: 'price matters more' });
  });
  await expectConsistent('alt S9 other supplier selected and undone');
  const undoneOnCs = await snapshot();
  expect(undoneOnCs.cs).toEqual([{ status: 'pending_review', selected: [] }, { status: 'pending_review', selected: [] }]);
  await both(async (t) => { await V.ok.post(`/inventory/quotation-review/${ctx.cs[t]}/send-back`, { remark: 'check the delivery dates' }); });
  await expectConsistent('alt S8 sent back');
  expectSame(await snapshot(), snaps[7], 'alt S8/S9 select supplier two + undo + send back = quoted');
  for (let j = 8; j <= N; j += 1) await forward(ctx, j, 'alt'); // eslint-disable-line no-await-in-loop
  expectSame(await snapshot(), REF[N], 'alt final = reference final');
});

// ------------------------------------------------------------------ a stage skipped at the gate (found by the ladder's C part)

test('fixed: S12 back skipping a stage: the PO is cancelled while its delivery is at the gate; the open gate entry is left on the cancelled PO (every other stage refuses this)', async () => {
  expect(REF[N]).toBeTruthy();
  const ctx = await fresh();
  for (let j = 1; j <= 12; j += 1) await forward(ctx, j, 'gate'); // eslint-disable-line no-await-in-loop
  const before = await snapshot();
  const res = await A.post(`/inventory/purchase-order/${ctx.po.paper}/cancel`, { reason: 'supplier backed out' });
  await expectConsistent('gate PO cancelled');
  const ge = await GateEntry.findById(ctx.ge.paper).lean();
  const po = await PurchaseOrder.findById(ctx.po.paper).lean();
  const amended = res.status < 400 ? await A.post(`/inventory/purchase-order/${ctx.po.paper}/amend`) : null;
  const newPo = amended && amended.status < 400 ? idOf(amended.body.data) : null;
  if (newPo) await A.post(`/inventory/purchase-order/${newPo}/send-to-vendor`, { sendVia: 'manual' });
  const grn = newPo ? await A.post('/inventory/grn', { purchaseOrder: newPo, gateEntry: ctx.ge.paper, receiptDate: day(0), items: [{ poItemId: idOf((await PurchaseOrder.findById(newPo).lean()).items[0]._id), receivedQty: 8, storageLocation: idOf(bin), batchNumber: 'LP1' }] }) : null;
  // The way out: link the entry to the amended PO (link-po), then receive from it
  const link = newPo ? await A.post(`/inventory/gate-entries/${ctx.ge.paper}/link-po`, { purchaseOrder: newPo, items: [{ poItemId: idOf((await PurchaseOrder.findById(newPo).lean()).items[0]._id), challanQty: 8 }] }) : null;
  // eslint-disable-next-line no-console
  console.log('BUG S11 observed', JSON.stringify({ cancel: res.status, message: res.body?.message, poStatus: po.poStatus, gateEntry: ge.entryStatus, amend: amended?.status, grnFromOldEntry: grn && [grn.status, grn.body?.message], linkToAmended: link && [link.status, link.body?.message] }));
  // The rule every other stage follows: a back action that skips a later stage is refused and changes nothing
  expect({ status: res.status >= 400 && res.status < 500 ? '4xx' : res.status, gateEntry: ge.entryStatus, poStatus: po.poStatus }).toEqual({ status: '4xx', gateEntry: 'open', poStatus: 'sent_to_vendor' });
  expectSame(await snapshot(), before, 'gate PO cancel refused: nothing changed');
});

// ------------------------------------------------------------------ C) refused back actions

/** A back action the product refuses here: 4xx (not 5xx, not 2xx) and nothing changed */
const REFUSED = [];
const refusedNoChange = async (state, label, call) => {
  const before = await snapshot();
  const res = await call();
  stats.refused += 1;
  REFUSED.push(`${state}: ${label} → ${res.status} ${String(res.body?.message || '').slice(0, 140)}`);
  expect({ state, label, status: res.status >= 400 && res.status < 500 ? '4xx' : res.status }).toEqual({ state, label, status: '4xx' });
  await expectConsistent(`${state} ${label} refused`);
  expectSame(await snapshot(), before, `${state} ${label} refused: nothing changed`);
};
afterAll(() => {
  // eslint-disable-next-line no-console
  if (REFUSED.length) console.log(`Refused back actions (expected):\n  ${REFUSED.join('\n  ')}`);
});

test('refused back actions: at each state the actions that would skip a stage are refused with a 4xx and change nothing', async () => {
  expect(REF[N]).toBeTruthy();
  const ctx = await fresh();
  const mrPost = (who, path, body) => () => who.post(`/inventory/material-requisition/${ctx.mr}${path}`, body);
  const lines = async () => [await lineIdOf(ctx, PAPER), await lineIdOf(ctx, GLUE)];
  const checks = {
    2: async () => {
      await refusedNoChange('S2', 'requester approves own MR', async () => R.post(`/inventory/material-requisition/${ctx.mr}/review-lines`, { lines: (await lines()).map((lineId) => ({ lineId, decision: 'approved' })) }));
      await refusedNoChange('S2', 'requester rejects own MR', mrPost(R, '/reject', { reason: 'withdrawing my own request' }));
      await refusedNoChange('S2', 'edit items while waiting for review', async () => R.put(`/inventory/material-requisition/${ctx.mr}`, { items: MR_BODY().items.map((l) => ({ ...l, quantity: l.quantity + 1 })) }));
    },
    3: async () => {
      await refusedNoChange('S3', 'send back lines not sent for RFQ', async () => A.post(`/inventory/material-requisition/${ctx.mr}/send-back`, { lineIds: await lines(), reason: 'not needed now' }));
      await refusedNoChange('S3', 'undo send of lines not sent', async () => B.post(`/inventory/material-requisition/${ctx.mr}/undo-send`, { lineIds: await lines() }));
      await refusedNoChange('S3', 'delete an approved MR', () => R.delete(`/inventory/material-requisition/${ctx.mr}`));
      await refusedNoChange('S3', 'reject an approved MR', mrPost(B, '/reject', { reason: 'changed my mind on this one' }));
    },
    5: async () => {
      await refusedNoChange('S5', 'undo send while an RFQ holds the lines', async () => B.post(`/inventory/material-requisition/${ctx.mr}/undo-send`, { lineIds: await lines() }));
      await refusedNoChange('S5', 'send back while an RFQ holds the lines', async () => A.post(`/inventory/material-requisition/${ctx.mr}/send-back`, { lineIds: await lines(), reason: 'not needed now' }));
      await refusedNoChange('S5', 'cancel the MR with open RFQs', mrPost(R, '/cancel', { reason: 'not needed any more' }));
    },
    6: async () => {
      await refusedNoChange('S6', 'delete a sent RFQ', () => A.delete(`/inventory/rfq/${ctx.rfq.paper}`));
      await refusedNoChange('S6', 'undo selection with nothing selected', () => A.post(`/inventory/rfq/${ctx.rfq.paper}/undo-selection`, { reason: 'nothing to undo here' }));
    },
    7: async () => {
      await refusedNoChange('S7', 'select on the RFQ directly (Quotation Review on)', () => A.post(`/inventory/rfq/${ctx.rfq.paper}/select-quote`, { quoteId: ctx.quotes.paper[0], selectionReason: 'cheapest' }));
    },
    8: async () => {
      // In review: the quotations are locked (each refusal names the CS); the buyer cannot decide
      await refusedNoChange('S8', 'remove a quote while in review', () => A.post(`/inventory/rfq/${ctx.rfq.paper}/quotes/${ctx.quotes.paper[1]}/remove`, { reason: 'entered by mistake' }));
      await refusedNoChange('S8', 'cancel the RFQ while in review', () => A.post(`/inventory/rfq/${ctx.rfq.paper}/cancel`, { reason: 'not needed any more' }));
      await refusedNoChange('S8', 'select on the RFQ directly', () => A.post(`/inventory/rfq/${ctx.rfq.paper}/select-quote`, { quoteId: ctx.quotes.paper[0], selectionReason: 'cheapest' }));
      await refusedNoChange('S8', 'send for review twice', () => A.post(`/inventory/rfq/${ctx.rfq.paper}/send-for-review`));
      await refusedNoChange('S8', 'send for PO with nothing selected', () => V.post(`/inventory/quotation-review/${ctx.cs.paper}/send-for-po`));
      // (the sender here, A, is a Super Admin and holds "Review own quotation"; the sender rule for roles without it is
      // covered by quotationReview / ownRights.http.test.js)
      await refusedNoChange('S8', 'someone without the review right selects', () => R.post(`/inventory/quotation-review/${ctx.cs.paper}/select`, { quoteId: ctx.quotes.paper[0] }));
    },
    9: async () => {
      await refusedNoChange('S9', 'remove a quote once a supplier is selected', () => A.post(`/inventory/rfq/${ctx.rfq.paper}/quotes/${ctx.quotes.paper[1]}/remove`, { reason: 'entered by mistake' }));
    },
    10: async () => {
      await refusedNoChange('S10', 'undo selection on the CS with a draft PO', () => V.post(`/inventory/quotation-review/${ctx.cs.paper}/undo-selection`, { reason: 'compare again please' }));
      await refusedNoChange('S10', 'cancel the CS with a draft PO', () => V.post(`/inventory/quotation-review/${ctx.cs.paper}/cancel`, { reason: 'not needed any more' }));
      await refusedNoChange('S10', 'cancel the RFQ with a draft PO', () => A.post(`/inventory/rfq/${ctx.rfq.paper}/cancel`, { reason: 'not needed any more' }));
      await refusedNoChange('S10', 'cancel the MR with a draft PO', mrPost(R, '/cancel', { reason: 'not needed any more' }));
      await refusedNoChange('S10', 'discard a revision that does not exist', () => A.post(`/inventory/purchase-order/${ctx.po.paper}/discard-revision`));
    },
    11: async () => {
      await refusedNoChange('S11', 'delete a sent PO', () => A.delete(`/inventory/purchase-order/${ctx.po.paper}`));
      await refusedNoChange('S11', 'undo selection on the CS with a sent PO', () => V.post(`/inventory/quotation-review/${ctx.cs.paper}/undo-selection`, { reason: 'compare again please' }));
      await refusedNoChange('S11', 'amend a PO that is not cancelled', () => A.post(`/inventory/purchase-order/${ctx.po.paper}/amend`));
    },
    13: async () => {
      await refusedNoChange('S13', 'cancel a gate entry received by a GRN', () => A.post(`/inventory/gate-entries/${ctx.ge.paper}/cancel`, { reason: 'entered twice' }));
      await refusedNoChange('S13', 'cancel the PO with a GRN', () => A.post(`/inventory/purchase-order/${ctx.po.paper}/cancel`, { reason: 'supplier backed out' }));
      await refusedNoChange('S13', 'revise the PO with a GRN in progress', () => A.post(`/inventory/purchase-order/${ctx.po.paper}/revise`, { reason: 'supplier asked for a change' }));
      await refusedNoChange('S13', 'reset QC of a draft GRN', () => Q.post(`/inventory/grn/${ctx.grn.paper}/reset-qc`));
    },
    14: async () => {
      await refusedNoChange('S14', 'delete a GRN in QC', () => A.delete(`/inventory/grn/${ctx.grn.paper}`, { reason: 'made by mistake' }));
      await refusedNoChange('S14', 'post a GRN before QC', () => A.post(`/inventory/grn/${ctx.grn.paper}/post`));
    },
    15: async () => {
      await refusedNoChange('S15', 'inspector posts to stock (no grn_post)', () => Q.post(`/inventory/grn/${ctx.grn.paper}/post`));
      await refusedNoChange('S15', 'cancel the PO while its GRN waits to post', () => A.post(`/inventory/purchase-order/${ctx.po.paper}/cancel`, { reason: 'supplier backed out' }));
    },
    16: async () => {
      await refusedNoChange('S16', 'reset QC of a posted GRN', () => Q.post(`/inventory/grn/${ctx.grn.paper}/reset-qc`));
      await refusedNoChange('S16', 'delete a posted GRN', () => A.delete(`/inventory/grn/${ctx.grn.paper}`, { reason: 'made by mistake' }));
      await refusedNoChange('S16', 'cancel the PO with goods received', () => A.post(`/inventory/purchase-order/${ctx.po.paper}/cancel`, { reason: 'supplier backed out' }));
      await refusedNoChange('S16', 'delete the PO', () => A.delete(`/inventory/purchase-order/${ctx.po.paper}`));
      await refusedNoChange('S16', 'undo selection on the CS', () => V.post(`/inventory/quotation-review/${ctx.cs.paper}/undo-selection`, { reason: 'compare again please' }));
      await refusedNoChange('S16', 'undo selection on the RFQ directly', () => A.post(`/inventory/rfq/${ctx.rfq.paper}/undo-selection`, { reason: 'compare again please' }));
      await refusedNoChange('S16', 'cancel the RFQ', () => A.post(`/inventory/rfq/${ctx.rfq.paper}/cancel`, { reason: 'not needed any more' }));
      await refusedNoChange('S16', 'remove a quote', () => A.post(`/inventory/rfq/${ctx.rfq.paper}/quotes/${ctx.quotes.paper[0]}/remove`, { reason: 'entered by mistake' }));
      await refusedNoChange('S16', 'cancel the MR', mrPost(R, '/cancel', { reason: 'not needed any more' }));
      await refusedNoChange('S16', 'undo send for RFQ', async () => B.post(`/inventory/material-requisition/${ctx.mr}/undo-send`, { lineIds: await lines() }));
      await refusedNoChange('S16', 'send back to review', async () => A.post(`/inventory/material-requisition/${ctx.mr}/send-back`, { lineIds: await lines(), reason: 'not needed now' }));
      await refusedNoChange('S16', 'cancel a received gate entry', () => A.post(`/inventory/gate-entries/${ctx.ge.paper}/cancel`, { reason: 'entered twice' }));
      await refusedNoChange('S16', 'amend a posted GRN', () => A.post(`/inventory/grn/${ctx.grn.paper}/amend`));
    },
  };
  for (let j = 1; j <= N; j += 1) {
    await forward(ctx, j, 'C'); // eslint-disable-line no-await-in-loop
    if (checks[j]) await checks[j](); // eslint-disable-line no-await-in-loop
  }
  expectSame(await snapshot(), REF[N], 'C final = reference final');
});
