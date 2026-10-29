/**
 * Chaos walk over the whole inventory pipeline (not a test file itself; used by chaos.*.test.js).
 * A seeded PRNG picks, at every step, one action (forward, backward, or a concurrent pair) on a random eligible
 * document. 4xx = refusal (fine), 5xx = defect. After every action: expectConsistent + extra invariants. Violations
 * are collected (deduplicated by signature) so one run surfaces several defects; the caller asserts none.
 *
 * Procurement follows the current flow (2026-10-22/23): MR → Review (per line: approve / approve less / hold /
 * reject; held / resubmitted lines decided again later; the requester resubmits or accepts a rejection) → Send for
 * RFQ per line (+ Undo send, + the buyer's Send back to Review) → RFQ (send, add / withdraw supplier, staff and
 * portal quotes, cancel) → Quotation Review (setting quotation_review_required ON, 2026-10-25: the buyer sends the
 * quotes for review; the reviewer selects single / split, undoes, sends back, cancels, Send for PO = draft POs without
 * number, re-award / release after a cancelled PO; the RFQ is locked while in review) → PO (Create PO from MR, direct, edit quantity, submit = number, send, hold / resume, revise, short close,
 * cancel, amend, delete draft) → gate entry → GRN; plus the order-increase supplementary MR (and its undo).
 */
const request = require('supertest');
const mongoose = require('mongoose');
const db = require('../helpers/db');
const fx = require('../helpers/fixtures');
const { api, makeUser, server } = require('../helpers/http');
const { expectConsistent } = require('../helpers/invariants');
const { PREVIEW: PO_FROM_MR_PREVIEW, CONFIRM: PO_FROM_MR } = require('../helpers/poFromMr');
const Supplier = require('../../modules/master/models/supplier.model');
const Paper = require('../../modules/master/models/paper.model');
const masterModels = require('../../modules/master/models');
const JobSheetPreparation = require('../../modules/production/models/jobSheetPreparation.model');
const { JobCardGenerate } = require('../../modules/process_approval/models');
const OutboxEvent = require('../../core/models/outboxEvent.model');
const mrService = require('../../modules/inventory/services/materialRequisition.service');
const lineReview = require('../../modules/inventory/services/mrLineReview');
const { quarantineBatchOf } = require('../../modules/inventory/services/shared');

const {
  MaterialRequisition, VendorRFQ, VendorQuote, PurchaseOrder, GRN, PurchaseReturn, DebitNote, MaterialIssue, InventoryStock,
  InventoryLocation, StockTransfer, StockAdjustment, GateEntry, QuotationReview,
} = fx.models;

const day = (n) => new Date(Date.now() + n * 864e5).toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' });
const today = day(0);
const idOf = (v) => String(v?._id || v);
const r4 = (v) => Math.round((Number(v) || 0) * 1e4) / 1e4;
const EPS = 1e-6;
const TOLERANCE = 10; // over_receipt_tolerance_percent
const rowsOf = (r) => (Array.isArray(r) ? r : r?.data || r?.rows || []);

const mulberry32 = (seed) => () => {
  let t = (seed += 0x6d2b79f5);
  t = Math.imul(t ^ (t >>> 15), t | 1);
  t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
};

const OTHER_ITEMS = [
  { itemType: 'other', itemName: 'Chaos glue', unit: 'Kg' },
  { itemType: 'other', itemName: 'Chaos tape', unit: 'Nos' },
  { itemType: 'packing', itemName: 'Chaos carton', unit: 'Nos' },
];

const OPEN_PR = ['draft', 'submitted', 'sent_to_vendor', 'acknowledged'];
const APPROVED_OPEN = ['approved', 'partially_fulfilled'];
const OPEN_RFQ = ['draft', 'sent', 'partially_received', 'all_received', 'closed'];
const LIVE_PO_OPEN = ['draft', 'pending_approval', 'approved', 'sent_to_vendor', 'acknowledged', 'partially_received', 'supplier_rejected'];

/**
 * Concurrent pairs where at most one side may succeed (the second must see the first and be refused). Both
 * succeeding is recorded as a 'doubleWin' violation.
 */
const EXCLUSIVE = new Set([
  'generatePo x2', 'selectQuote x2', 'undoSelection x2', 'undoSelection vs generatePo', 'rfqCancel vs generatePo',
  'poSubmit x2', 'poSendDraft x2', 'poDelete vs poSubmit', 'sendForRfq x2', 'sendBack vs rfqCreate', 'undoSend vs rfqCreate',
  'mrCancel vs rfqCreate', 'sendBack x2', 'undoSend x2', 'addSupplier x2', 'withdraw vs quote', 'poFromMr x2', 'poDirectFull x2',
  'releaseHold x2', 'resolveRejected x2', 'orderIncrease x2', 'dropAward vs reaward', 'rfqCreateFull x2', 'mrApprove x2',
  'poAmend x2', 'orderUndo x2', 'sendBack vs poFromMr', 'undoSend vs poDirectFull', 'sendBack vs undoSend',
  // Quotation Review (selectQuote / undoSelection / generatePo / dropAward vs reaward above run on the CS now)
  'sendForReview x2', 'csSendBack vs select', 'csCancel vs generatePo',
]);

/** One walk; returns { seed, steps, stats, pairs, violations, log } */
const runWalk = async ({ seed, steps = 200, verbose = false }) => {
  await db.clear();
  const rnd = mulberry32(seed);
  const pick = (list) => (list && list.length ? list[Math.floor(rnd() * list.length)] : undefined);
  const between = (lo, hi) => lo + Math.floor(rnd() * (hi - lo + 1));
  const chance = (p) => rnd() < p;
  const subset = (list, p = 0.6) => {
    const out = (list || []).filter(() => chance(p));
    return out.length ? out : (list || []).slice(0, 1);
  };

  // ---------------------------------------------------------------------------------------------- world
  const storeUser = await makeUser({ name: 'Store', superAdmin: true });
  const A = api(storeUser);
  const B = api(await makeUser({ name: 'Approver', superAdmin: true }));
  const Q = api(await makeUser({ name: 'Inspector', permissions: ['grn_read', 'grn_create', 'grn_update', 'inventoryStock_read'] }));
  // Quotation Review on: the store (A) sends RFQs for review, two reviewers decide (never the sender)
  const V = api(await makeUser({ name: 'Reviewer', permissions: ['quotationReview_read', 'quotationReview_approve'] }));
  const V2 = api(await makeUser({ name: 'Reviewer Two', permissions: ['quotationReview_read', 'quotationReview_approve'] }));
  await fx.setting('quotation_review_required', true, 'approval');
  await fx.setting('over_receipt_tolerance_percent', TOLERANCE);
  const bins = [await fx.location(), await fx.location()];
  // Suppliers: all types / any (no types set) / paper only / ink only: an RFQ to a supplier of another type is refused
  const suppliers = [];
  for (const [n, itemTypes] of [['Chaos Mill', ['paper', 'other', 'packing', 'ink']], ['Chaos Traders', []], ['Chaos Supply', []], ['Chaos Paper House', ['paper']], ['Chaos Ink House', ['ink']]]) {
    // eslint-disable-next-line no-await-in-loop
    suppliers.push(await Supplier.create({ supplierName: `${n} ${seed}`, gstRegistrationType: 'unregistered', state: 'Gujarat', status: 1, itemTypes }));
  }
  const sells = (s, type) => !(s.itemTypes || []).length || (s.itemTypes || []).map((t) => (t === 'chemical' ? 'ink' : t)).includes(type === 'chemical' ? 'ink' : type);
  const papers = [];
  for (const gsm of [300, 350]) {
    // eslint-disable-next-line no-await-in-loop
    const master = await Paper.create({ quality: 'Art Card', gsm, mill: 'ITC', sizeWidth: '23', sizeLength: '36', stockUom: 'Sheets', hsnCode: '4810', purchaseRate: '9', status: 1 });
    papers.push({ master, gsm, line: { itemType: 'paper', itemModel: 'Paper', item: idOf(master), itemName: `Art Card - ${gsm} GSM - ITC`, unit: 'Sheets' } });
  }
  const ALL_ITEMS = [...OTHER_ITEMS, ...papers.map((p) => p.line)];

  const stats = {}; // action -> { applied, refused, idle, errors }
  const pairs = {}; // concurrent pair -> { runs, bothOk, oneOk, noneOk, statuses }
  const violations = new Map(); // signature -> { step, action, kind, detail }
  const log = [];
  let step = 0;
  let current = '';
  let jcSeq = 0;
  let batchSeq = 0;
  const bump = (name, what) => {
    stats[name] = stats[name] || { applied: 0, refused: 0, idle: 0, errors: 0 };
    stats[name][what] += 1;
  };
  const violate = (kind, key, detail) => {
    const sig = `${kind}|${key}`;
    if (!violations.has(sig)) violations.set(sig, { seed, step, action: current, kind, key, detail, logTail: log.slice(-12) });
  };

  const ok = (res) => res && res.status < 400 && res.body?.status !== false;
  const data = (res) => (res.body?.data?.data?._id ? res.body.data.data : res.body?.data);
  /** One HTTP call; a 5xx is recorded as a defect (the walk goes on) */
  const call = async (client, method, path, body) => {
    const res = await client[method](path, body);
    if (res.status >= 500) violate('5xx', `${method.toUpperCase()} ${path.replace(/[0-9a-f]{24}/g, ':id')} ${res.status}`, { message: res.body?.message, path, body, text: String(res.text || '').slice(0, 400) });
    return res;
  };
  const portal = async (method, path, body) => {
    const res = await request(server)[method](path).send(body || {});
    if (res.status >= 500) violate('5xx', `${method.toUpperCase()} ${path.replace(/\/api\/[^/]+/, '/api/:token')} ${res.status}`, { message: res.body?.message, body });
    return { status: res.status, body: res.body };
  };
  const tokenOf = (url) => String(url || '').split('/').pop();

  // ---------------------------------------------------------------------------------------------- queries
  const mrs = (statuses, extra = {}) => MaterialRequisition.find({ status: 1, ...(statuses ? { mrStatus: { $in: statuses } } : {}), ...extra }).lean();
  const pos = (statuses, extra = {}) => PurchaseOrder.find({ status: 1, ...(statuses ? { poStatus: { $in: statuses } } : {}), ...extra }).lean();
  const grns = (statuses, extra = {}) => GRN.find({ status: 1, grnStatus: { $in: statuses }, ...extra }).lean();
  const prs = (statuses, extra = {}) => PurchaseReturn.find({ status: { $ne: 2 }, returnStatus: { $in: statuses }, ...extra }).lean();
  const dns = (statuses) => DebitNote.find({ status: { $ne: 2 }, debitNoteStatus: { $in: statuses } }).lean();
  const rfqs = (statuses, extra = {}) => VendorRFQ.find({ status: { $ne: 2 }, rfqStatus: { $in: statuses }, ...extra }).lean();
  // Quotation Reviews: by status; the live one of an RFQ
  const css = (statuses) => QuotationReview.find({ status: { $in: statuses } }).lean();
  const csOfRfq = (rfqId) => QuotationReview.findOne({ openFor: rfqId }).lean();
  const csPath = (cs, action) => `/inventory/quotation-review/${cs._id}/${action}`;
  const reviewer = () => (chance(0.5) ? V : V2);
  const quarantineRows = async () => {
    const q = await InventoryLocation.find({ locationType: 'quarantine' }).select('_id').lean();
    return InventoryStock.find({ status: 1, location: { $in: q.map((l) => l._id) }, quantity: { $gt: 0 } }).lean();
  };
  const normalRows = async () => {
    const q = await InventoryLocation.find({ locationType: { $in: ['quarantine', 'scrap'] } }).select('_id').lean();
    return InventoryStock.find({ status: 1, location: { $nin: q.map((l) => l._id) }, quantity: { $gt: 0 } }).lean();
  };
  const planOf = async (mrId) => {
    const r = await call(A, 'get', `/inventory/material-requisition/${mrId}/rfq-plan`);
    return ok(r) ? (data(r).items || []) : [];
  };
  const typeGroup = (t) => (['ink', 'chemical'].includes(t) ? 'ink' : t);
  /** Approved, open MRs with lines that can go to an RFQ / PO now (sent for RFQ, toRfq > 0): [{ mr, lines }] */
  const buyable = async () => {
    const list = await mrs(APPROVED_OPEN, { approvedAt: { $ne: null } });
    if (!list.length) return [];
    const plans = await mrService.getRfqPlans(list);
    return list.map((mr) => ({ mr, lines: (plans.get(String(mr._id))?.items || []).filter((p) => p.toRfq > EPS) })).filter((x) => x.lines.length);
  };
  /** Lines sent for RFQ (approved, decided, not waiting for the send): those Undo send / Send back act on */
  const sentLines = (mr) => (mr.items || []).filter((l) => !lineReview.isBlocked(l) && lineReview.decisionOf(l) !== 'rejected' && !lineReview.isSendPending(l));
  const rfqLineOf = (p, quantity) => ({ itemType: p.itemType, itemModel: p.itemModel || undefined, item: p.item ? idOf(p.item) : undefined, itemName: p.itemName, quantity, unit: p.unit, mrItemIndex: p.index, mrItemId: idOf(p._id) });
  const poLineBody = (l, quantity) => ({
    _id: idOf(l._id), itemType: l.itemType, item: l.item ? idOf(l.item) : undefined, itemModel: l.item ? l.itemModel : undefined, itemName: l.itemName,
    quantity, unit: l.unit, rate: l.rate, gstPercent: l.gstPercent ?? 18, hsnCode: l.hsnCode || undefined, conversionFactor: l.conversionFactor || undefined,
    stockUom: l.stockUom || undefined, mrItemIndex: l.mrItemIndex ?? undefined, mrItemId: l.mrItemId ? idOf(l.mrItemId) : undefined,
  });
  const supplierFor = (type) => pick(chance(0.92) ? suppliers.filter((s) => sells(s, type)) : suppliers);
  const suppliersFor = (type, n) => {
    const fit = suppliers.filter((s) => chance(0.92) ? sells(s, type) : true);
    const out = [];
    while (out.length < n && fit.length) out.push(fit.splice(Math.floor(rnd() * fit.length), 1)[0]);
    return out.length ? out : [suppliers[0]];
  };
  /** RFQ create body for one buyable MR: one item type (sometimes mixed: refused), sometimes over the plan (refused) */
  const rfqBodyFor = ({ mr, lines }, { full = false } = {}) => {
    const group = typeGroup(pick(lines).itemType);
    let chosen = lines.filter((p) => typeGroup(p.itemType) === group);
    if (!full && chance(0.06)) chosen = lines;
    else if (!full && chosen.length > 1 && chance(0.3)) chosen = subset(chosen);
    const sup = suppliersFor(group, between(1, 3));
    return {
      group,
      chosen,
      body: {
        materialRequisition: idOf(mr._id), validUntil: day(5), suppliers: sup.map((s) => ({ supplier: idOf(s) })),
        items: chosen.map((p) => rfqLineOf(p, !full && chance(0.08) ? r4(p.toRfq + 20) : (!full && chance(0.15) ? Math.max(1, Math.floor(p.toRfq / 2)) : p.toRfq))),
      },
    };
  };

  // ---------------------------------------------------------------------------------------------- building blocks
  const submitPo = async (poId) => {
    const s = await call(A, 'post', `/inventory/purchase-order/${poId}/submit`);
    if (!ok(s)) return s;
    const po = await PurchaseOrder.findById(poId).lean();
    if (po?.poStatus === 'pending_approval' && chance(0.8)) await call(B, 'post', `/inventory/purchase-order/${poId}/approve`, { comment: 'approved in chaos' });
    return s;
  };
  const sendPo = (poId) => call(A, 'post', `/inventory/purchase-order/${poId}/send-to-vendor`, { sendVia: 'manual' });
  /** A draft from "Create PO" with no rate known (no earlier purchase, no master rate): the buyer types the rate (mostly) */
  const fillRates = async (po) => {
    if (po.linkedRfq || po.poStatus !== 'draft' || !(po.items || []).some((l) => !(Number(l.rate) > 0)) || chance(0.1)) return;
    await call(A, 'put', `/inventory/purchase-order/${po._id}`, { items: po.items.map((l) => ({ ...poLineBody(l, l.quantity), rate: Number(l.rate) > 0 ? l.rate : 10 })), __v: po.__v });
  };
  const decisionFor = (l) => {
    const x = rnd();
    if (x < 0.55) return { lineId: idOf(l._id), decision: 'approved' };
    if (x < 0.7 && l.quantity > 1) return { lineId: idOf(l._id), decision: 'approved', approvedQty: Math.max(1, Math.floor(l.quantity * (0.3 + rnd() * 0.6))), reason: chance(0.93) ? 'approve less for now' : '' };
    if (x < 0.85) return { lineId: idOf(l._id), decision: 'hold' };
    return { lineId: idOf(l._id), decision: 'rejected', reason: 'not needed for this job' };
  };
  /** First review: every line decided */
  const reviewLinesBody = (mr) => mr.items.map(decisionFor);
  /** Approved MR: every resubmitted / sent-back line ("pending") and some held lines decided again */
  const releaseBody = (mr) => {
    const pendingLines = mr.items.filter((l) => lineReview.isPendingReview(l));
    const held = mr.items.filter((l) => lineReview.isOnHold(l));
    const lines = [...pendingLines, ...(held.length ? subset(held, 0.7) : [])];
    if (chance(0.05)) lines.push(pick(mr.items)); // a line that is neither: refused
    return [...new Map(lines.filter(Boolean).map((l) => [idOf(l._id), l])).values()].map(decisionFor);
  };
  const approveMr = async (mrId) => {
    await call(A, 'post', `/inventory/material-requisition/${mrId}/submit`);
    await call(B, 'post', `/inventory/material-requisition/${mrId}/approve`, { comment: 'approved in chaos' });
    return call(B, 'post', `/inventory/material-requisition/${mrId}/send-for-rfq`);
  };

  /** Free stock up front (direct PO without MR, received in full) so Job Card MRs can reserve */
  const buyFreeStock = async (line, qty, rate) => {
    const res = await call(A, 'post', '/inventory/purchase-order', { supplier: idOf(suppliers[0]), expectedDeliveryDate: day(3), items: [{ ...line, quantity: qty, rate }] });
    if (!ok(res)) throw new Error(`setup PO refused: ${res.body?.message}`);
    const po = data(res);
    await submitPo(po._id);
    if ((await PurchaseOrder.findById(po._id).lean()).poStatus === 'pending_approval') await call(B, 'post', `/inventory/purchase-order/${po._id}/approve`, { comment: 'setup' });
    await sendPo(po._id);
    batchSeq += 1;
    const g = await call(A, 'post', '/inventory/grn', { purchaseOrder: po._id, receiptDate: today, items: [{ poItemIndex: 0, receivedQty: qty, storageLocation: idOf(bins[0]), batchNumber: `FREE${batchSeq}` }] });
    if (!ok(g)) throw new Error(`setup GRN refused: ${g.body?.message}`);
    await call(A, 'post', `/inventory/grn/${data(g)._id}/submit-qc`);
    await call(A, 'post', `/inventory/grn/${data(g)._id}/complete-qc`, { items: [{ itemIndex: 0, acceptedQty: qty }] });
  };

  // ---------------------------------------------------------------------------------------------- order chain (order increase)
  let masters = null;
  const orderWorlds = []; // { order, sob, jobCard, mrId, qty }
  const ensureMasters = async () => {
    if (masters) return masters;
    const { Client, Product, Category, PaperType, OrderMode, InkAndChemical } = masterModels;
    masters = {
      client: await Client.create({ clientCode: `CH${seed}`, clientName: `Chaos Client ${seed}`, officeAddress: 'Ahmedabad', status: 1 }),
      product: await Product.create({ productName: `Chaos Carton ${seed}`, status: 1 }),
      box: await Category.create({ name: 'Box', status: 1 }),
      artCard: await PaperType.create({ name: 'Art Card', status: 1 }),
      email: await OrderMode.create({ name: 'Email', status: 1 }),
    };
    for (const name of ['Cyan', 'Magenta', 'Yellow', 'Black']) {
      // eslint-disable-next-line no-await-in-loop
      await InkAndChemical.create({ materialName: `Process ${name}`, unitSymbol: 'Kg', stockUom: 'Kg', hsnCode: '3215', status: 1 });
    }
    masters.p186 = await InkAndChemical.create({ materialName: 'Pantone 186 C', unitSymbol: 'Kg', stockUom: 'Kg', hsnCode: '3215', status: 1 });
    return masters;
  };
  /** Order Received → SOB → ArtWork → Job Sheet → Job Card → its MR (approved, sent for RFQ), as factoryFlow does */
  const makeOrderWorld = async () => {
    const m = await ensureMasters();
    jcSeq += 1;
    const tag = `C${seed}-${jcSeq}`;
    const cartons = 10000;
    const sheets = between(1200, 2000);
    const created = await A.ok.post('/order-received', {
      date: new Date(Date.now() - 60e3).toISOString(), orderMode: idOf(m.email), client: idOf(m.client), products: [idOf(m.product)],
      category: idOf(m.box), paperType: idOf(m.artCard), poNo: `CH/PO/${tag}`, poDate: new Date(Date.now() - 864e5).toISOString(),
      gsm: 300, totalQuantity: cartons, deliveryAt: 'office', deliveryAtAddress: 'Ahmedabad', isBatchRequired: 'false', artWorkNumber: `AW-${tag}`, extraNotes: 'chaos',
    });
    const order = Array.isArray(created) ? created[0] : created;
    await A.ok.patch(`/order-received/${idOf(order)}`, { orderReceivedStatus: 'complete' });
    const sobRes = await A.ok.get(`/sales-order-booking/by-order/${idOf(order)}`);
    const sob = rowsOf(sobRes)[0] || sobRes;
    const front = { colors: { c: true, m: true, y: true, k: true, pantone: true }, pantoneInkCodes: [idOf(m.p186)] };
    const back = { colors: { c: false, m: false, y: false, k: true, pantone: false }, pantoneInkCodes: [] };
    await A.ok.patch(`/sales-order-booking/${idOf(sob)}`, {
      sizeInMm: '125x60x70', boxStyle: 'Crash Lock Bottom', artWork: 'new', printingFrontSide: front, printingBackSide: back,
      frontLamination: ['Gloss Thermal'], backLamination: [], foilsFrontSide: 'no', foilsBackSide: 'no',
      dieCut: 'yes', emboss: 'no', cutting: 'yes', folding: 'yes', pesting: 'Side+Bottom', salesOrderBookingStatus: 'complete',
    });
    const awRes = await A.ok.get(`/art-work/by-sob/${idOf(sob)}`);
    const artWork = rowsOf(awRes)[0] || awRes;
    await A.ok.patch(`/art-work/${idOf(artWork)}`, { artWorkStatus: 'complete', sendForApproval: { status: 'no' }, correctionInformation: { correctionRequire: 'no', markAsFinalRevision: false } });
    const sheet = await A.ok.post('/job-sheet-preparation', {
      jobCardNo: `JC-${tag}`, category: idOf(m.box), paperType: idOf(m.artCard), artWork: [idOf(artWork)],
      jobPaperSize: '23x36', jobSheetQuantity: String(sheets - Math.round(sheets * 0.05)), quality: 'Art Card', mill: 'ITC', totalSheet: sheets, wastage: Math.round(sheets * 0.05),
      printingFrontSide: front, printingBackSide: back,
      frontImage: 'https://res.cloudinary.com/demo/image/upload/job-sheet-front.jpg', // required since the merge (team rule)
      artWorkDetails: [{
        productId: idOf(m.product), sobNo: sob.sobNo, artWorkNo: `AW-${tag}`, clientName: m.client.clientName, poNo: `CH/PO/${tag}`,
        productName: m.product.productName, paper: 'Art Card', gsm: 300, ups: 6, orderQuantity: cartons, productionQty: cartons, pendingQty: 0,
        printingFrontSide: front, printingBackSide: back, frontPantoneInkCode: [idOf(m.p186)], backPantoneInkCode: [], artWorkStatus: 'complete',
      }],
    });
    await A.ok.patch(`/job-sheet-preparation/${idOf(sheet)}`, { jobSheetStatus: 'complete' });
    const made = await A.ok.post(`/job-sheet-preparation/create-job-card/${idOf(sheet)}`, {});
    const jobCard = made.jobCard || made;
    const mr = await A.ok.post(`/inventory/material-requisition/simple-from-job-card/${idOf(jobCard)}`, {});
    await approveMr(mr._id);
    const world = { order, sob, jobCard, mrId: idOf(mr._id), qty: cartons, base: cartons };
    orderWorlds.push(world);
    return world;
  };

  // ---------------------------------------------------------------------------------------------- actions
  // Each returns a short outcome string. Outcomes starting with 'skip' are idle (no eligible document).
  const outcome = (res, what) => {
    if (!res) return 'skip';
    return ok(res) ? `ok ${what}` : `refused ${res.status} ${what}: ${String(res.body?.message || '').slice(0, 140)}`;
  };
  /** Two calls at once; pair stats; a 'doubleWin' when both succeed on an exclusive pair */
  const race = async (name, f1, f2) => {
    const [r1, r2] = await Promise.all([f1(), f2()]);
    const s1 = r1?.status; const s2 = r2?.status;
    const ok1 = ok(r1); const ok2 = ok(r2);
    const p = pairs[name] || (pairs[name] = { runs: 0, bothOk: 0, oneOk: 0, noneOk: 0, statuses: {} });
    p.runs += 1;
    if (ok1 && ok2) p.bothOk += 1; else if (ok1 || ok2) p.oneOk += 1; else p.noneOk += 1;
    p.statuses[`${s1},${s2}`] = (p.statuses[`${s1},${s2}`] || 0) + 1;
    if (ok1 && ok2 && EXCLUSIVE.has(name)) violate('doubleWin', name, { r1: r1?.body?.message, r2: r2?.body?.message });
    const msg = (r) => (ok(r) ? '' : ` [${String(r?.body?.message || '').slice(0, 80)}]`);
    return `${name} → ${s1},${s2}${msg(r1)}${msg(r2)}`;
  };

  const actions = {
    // ------------------------------------------------ MR
    async mrCreateAdvance() {
      const n = between(1, 3);
      const items = [];
      const used = new Set();
      for (let i = 0; i < n; i += 1) {
        const it = pick(ALL_ITEMS);
        if (used.has(it.itemName)) continue; // eslint-disable-line no-continue
        used.add(it.itemName);
        items.push({ ...it, quantity: it.itemType === 'paper' ? between(50, 600) : between(5, 80) });
      }
      const res = await call(A, 'post', '/inventory/material-requisition', {
        origin: 'advance_purchase', purpose: { category: pick(['safety_stock', 'bulk_discount', 'price_increase']), text: 'chaos' }, requestingDepartment: 'production',
        requiredDate: day(10), items,
      });
      if (ok(res) && chance(0.85)) await call(A, 'post', `/inventory/material-requisition/${data(res)._id}/submit`);
      return outcome(res, `advance MR ${items.map((i) => `${i.itemName}x${i.quantity}`).join(',')}`);
    },
    async mrCreateJobCard() {
      jcSeq += 1;
      const p = pick(papers);
      const sheet = await JobSheetPreparation.create({ jobCardNo: `JC-C${seed}-${jcSeq}`, status: 1 });
      const jc = await JobCardGenerate.create({ jobCardNo: sheet._id, status: 1, jobCardStatus: 'pending', quality: 'Art Card', gsm: p.gsm, mill: 'ITC', sheetSize: '23x36', totalSheet: between(50, 500) });
      const res = await call(A, 'post', `/inventory/material-requisition/simple-from-job-card/${jc._id}`, {});
      if (!ok(res)) return outcome(res, 'job card MR');
      const draft = data(res);
      if (chance(0.8)) {
        const extra = pick(OTHER_ITEMS);
        const fresh = await MaterialRequisition.findById(draft._id).lean();
        await call(A, 'put', `/inventory/material-requisition/${draft._id}`, { items: [...(draft.items || []).map((l) => ({ ...l, _id: idOf(l._id), item: l.item ? idOf(l.item) : undefined })), { ...extra, quantity: between(2, 30) }], __v: fresh?.__v });
      }
      if (chance(0.85)) await call(A, 'post', `/inventory/material-requisition/${draft._id}/submit`);
      return outcome(res, `job card MR ${draft.requisitionNo}`);
    },
    async mrSubmit() {
      const mr = pick(await mrs(['draft', 'rejected']));
      if (!mr) return 'skip';
      return outcome(await call(A, 'post', `/inventory/material-requisition/${mr._id}/submit`), `submit ${mr.requisitionNo}`);
    },
    async mrApprove() {
      const mr = pick(await mrs(['pending_approval', 'under_review']));
      if (!mr) return 'skip';
      return outcome(await call(B, 'post', `/inventory/material-requisition/${mr._id}/approve`, { comment: 'approve all in chaos' }), `approve ${mr.requisitionNo}`);
    },
    async mrReviewLines() {
      const mr = pick(await mrs(['pending_approval', 'under_review']));
      if (!mr) return 'skip';
      const lines = reviewLinesBody(mr);
      if (chance(0.05) && lines.length > 1) lines.pop(); // a line without a decision: refused
      return outcome(await call(B, 'post', `/inventory/material-requisition/${mr._id}/review-lines`, { comment: 'line review in chaos', lines }), `review-lines ${mr.requisitionNo} ${lines.map((l) => l.decision[0] + (l.approvedQty ? `<${l.approvedQty}` : '')).join('')}`);
    },
    async mrReleaseHold() {
      // Approved MR: held lines released / held longer, resubmitted or sent-back lines decided again
      const mr = pick((await mrs(APPROVED_OPEN)).filter((m) => m.items.some((l) => lineReview.isBlocked(l))));
      if (!mr) return 'skip';
      const lines = releaseBody(mr);
      return outcome(await call(B, 'post', `/inventory/material-requisition/${mr._id}/review-lines`, { comment: 'release in chaos', lines }), `re-decide ${mr.requisitionNo} ${lines.map((l) => l.decision[0]).join('')}`);
    },
    async mrResolveRejected() {
      const mr = pick((await mrs(APPROVED_OPEN)).filter((m) => m.items.some((l) => lineReview.isRejectedOpen(l))));
      if (!mr) return 'skip';
      const lines = subset(mr.items.filter((l) => lineReview.isRejectedOpen(l))).map((l) => (chance(0.6)
        ? { lineId: idOf(l._id), action: 'resubmit', quantity: chance(0.5) ? l.quantity : Math.max(1, Math.floor(l.quantity * (0.4 + rnd() * 0.5))) }
        : { lineId: idOf(l._id), action: 'accept' }));
      return outcome(await call(A, 'post', `/inventory/material-requisition/${mr._id}/rejected-lines`, { lines }), `rejected-lines ${mr.requisitionNo} ${lines.map((l) => l.action[0]).join('')}`);
    },
    async mrSendForRfq() {
      const mr = pick((await mrs(APPROVED_OPEN)).filter((m) => m.items.some((l) => lineReview.isSendPending(l))));
      if (!mr) return 'skip';
      const pendingLines = mr.items.filter((l) => lineReview.isSendPending(l));
      const body = chance(0.4) ? {} : { lineIds: subset(pendingLines, 0.7).map((l) => idOf(l._id)) };
      return outcome(await call(B, 'post', `/inventory/material-requisition/${mr._id}/send-for-rfq`, body), `send-for-rfq ${mr.requisitionNo} ${body.lineIds ? `${body.lineIds.length}/${pendingLines.length}` : 'all'}`);
    },
    async mrUndoSend() {
      const mr = pick((await mrs(APPROVED_OPEN)).filter((m) => sentLines(m).length));
      if (!mr) return 'skip';
      const lineIds = subset(sentLines(mr), 0.5).map((l) => idOf(l._id));
      return outcome(await call(B, 'post', `/inventory/material-requisition/${mr._id}/undo-send`, { lineIds }), `undo-send ${mr.requisitionNo} ${lineIds.length} lines`);
    },
    async mrSendBack() {
      const mr = pick((await mrs(APPROVED_OPEN)).filter((m) => sentLines(m).length));
      if (!mr) return 'skip';
      const lines = sentLines(mr);
      const body = chance(0.25) ? { itemType: typeGroup(pick(lines).itemType), reason: 'check the need again' } : { lineIds: subset(lines, 0.5).map((l) => idOf(l._id)), reason: chance(0.95) ? 'quantity looks wrong, please check' : 'no' };
      return outcome(await call(A, 'post', `/inventory/material-requisition/${mr._id}/send-back`, body), `send-back ${mr.requisitionNo} ${body.lineIds ? body.lineIds.length : body.itemType}`);
    },
    async mrReject() {
      const mr = pick(await mrs(['pending_approval', 'under_review']));
      if (!mr) return 'skip';
      return outcome(await call(B, 'post', `/inventory/material-requisition/${mr._id}/reject`, { reason: 'please check the quantities again' }), `reject ${mr.requisitionNo}`);
    },
    async mrCancel() {
      const mr = pick(await mrs(['draft', 'pending_approval', 'under_review', 'approved', 'rejected', 'partially_fulfilled']));
      if (!mr) return 'skip';
      return outcome(await call(A, 'post', `/inventory/material-requisition/${mr._id}/cancel`, { reason: 'cancelled in chaos' }), `cancel ${mr.requisitionNo} (${mr.mrStatus})`);
    },
    async mrClose() {
      const mr = pick(await mrs(APPROVED_OPEN));
      if (!mr) return 'skip';
      return outcome(await call(A, 'post', `/inventory/material-requisition/${mr._id}/close`, { reason: 'closed in chaos walk' }), `close ${mr.requisitionNo}`);
    },
    async mrReopen() {
      const mr = pick(await mrs(['closed']));
      if (!mr) return 'skip';
      return outcome(await call(A, 'post', `/inventory/material-requisition/${mr._id}/reopen`, { reason: 'needed after all' }), `reopen ${mr.requisitionNo}`);
    },

    // ------------------------------------------------ order increase (sales order grows → Job Card + supplementary MR)
    async orderGrow() {
      let world = pick(orderWorlds);
      if (!world || (orderWorlds.length < 3 && chance(0.35))) world = await makeOrderWorld();
      world.qty += between(1, 6) * 1000;
      await call(A, 'patch', `/order-received/${idOf(world.order)}`, { totalQuantity: world.qty });
      const res = await call(A, 'post', `/inventory/material-requisition/order-increase/${idOf(world.sob)}`);
      if (ok(res) && chance(0.85)) await call(A, 'post', `/inventory/material-requisition/${data(res)._id}/submit`);
      return outcome(res, `order increase ${world.sob.sobNo} → ${world.qty}`);
    },
    async orderUndo() {
      const world = pick(orderWorlds.filter((w) => w.qty > w.base));
      if (!world) return 'skip';
      world.qty = chance(0.5) ? world.base : Math.max(world.base, world.qty - between(1, 6) * 1000);
      await call(A, 'patch', `/order-received/${idOf(world.order)}`, { totalQuantity: world.qty });
      return outcome(await call(A, 'post', `/inventory/material-requisition/order-increase/${idOf(world.sob)}/undo`), `undo increase ${world.sob.sobNo} → ${world.qty}`);
    },

    // ------------------------------------------------ RFQ
    async rfqCreate() {
      const target = pick(await buyable());
      if (!target) return 'skip nothing to request';
      // Sometimes one combined line for two MRs (sources), when another MR wants the same item
      if (chance(0.15)) {
        const others = (await buyable()).filter((x) => String(x.mr._id) !== String(target.mr._id));
        for (const p of target.lines) {
          const o = others.map((x) => ({ x, q: x.lines.find((l) => l.itemType === p.itemType && String(l.itemName).toLowerCase() === String(p.itemName).toLowerCase()) })).find((y) => y.q);
          if (!o) continue; // eslint-disable-line no-continue
          const sources = [{ mr: target.mr, p }, { mr: o.x.mr, p: o.q }].map(({ mr, p: line }) => ({ materialRequisition: idOf(mr._id), mrItemId: idOf(line._id), mrItemIndex: line.index, quantity: line.toRfq }));
          const res = await call(A, 'post', '/inventory/rfq', {
            materialRequisition: idOf(target.mr._id), validUntil: day(5), suppliers: suppliersFor(typeGroup(p.itemType), 2).map((s) => ({ supplier: idOf(s) })),
            items: [{ itemType: p.itemType, itemModel: p.itemModel || undefined, item: p.item ? idOf(p.item) : undefined, itemName: p.itemName, unit: p.unit, quantity: r4(sources.reduce((t, s) => t + s.quantity, 0)), sources }],
          });
          if (ok(res) && chance(0.85)) await call(A, 'post', `/inventory/rfq/${data(res)._id}/send`, { sendVia: 'manual' });
          return outcome(res, `combined RFQ ${target.mr.requisitionNo}+${o.x.mr.requisitionNo} ${p.itemName}`);
        }
      }
      const { body, chosen, group } = rfqBodyFor(target);
      const res = await call(A, 'post', '/inventory/rfq', body);
      if (ok(res) && chance(0.85)) await call(A, 'post', `/inventory/rfq/${data(res)._id}/send`, { sendVia: 'manual' });
      return outcome(res, `RFQ for ${target.mr.requisitionNo} ${chosen.length} lines (${group}) to ${body.suppliers.length}`);
    },
    async rfqSend() {
      const rfq = pick(await rfqs(['draft']));
      if (!rfq) return 'skip';
      return outcome(await call(A, 'post', `/inventory/rfq/${rfq._id}/send`, { sendVia: 'manual' }), `send ${rfq.rfqNumber}`);
    },
    async rfqAddSupplier() {
      const rfq = pick(await rfqs(chance(0.9) ? ['sent', 'partially_received', 'all_received'] : ['closed', 'draft']));
      if (!rfq) return 'skip';
      const on = new Set((rfq.suppliers || []).map((s) => idOf(s.supplier)));
      const type = typeGroup(rfq.items?.[0]?.itemType);
      const candidates = suppliers.filter((s) => !on.has(idOf(s)) && (chance(0.1) || sells(s, type)));
      const s = chance(0.05) ? suppliers.find((x) => on.has(idOf(x))) : pick(candidates);
      if (!s) return 'skip no supplier left';
      return outcome(await call(A, 'post', `/inventory/rfq/${rfq._id}/suppliers`, { supplierIds: [idOf(s)], sendVia: 'manual' }), `add ${s.supplierName} to ${rfq.rfqNumber} (${rfq.rfqStatus})`);
    },
    async rfqWithdrawSupplier() {
      const rfq = pick((await rfqs(['sent', 'partially_received'])).filter((r) => (r.suppliers || []).some((e) => e.responseStatus === 'pending')));
      if (!rfq) return 'skip';
      const entry = chance(0.9) ? pick(rfq.suppliers.filter((e) => e.responseStatus === 'pending')) : pick(rfq.suppliers);
      return outcome(await call(A, 'post', `/inventory/rfq/${rfq._id}/suppliers/${entry._id}/withdraw`, { reason: 'supplier not answering', notifySupplier: false }), `withdraw ${entry.responseStatus} from ${rfq.rfqNumber}`);
    },
    async rfqQuote() {
      const rfq = pick(await rfqs(['sent', 'partially_received']));
      if (!rfq) return 'skip';
      const entry = pick((rfq.suppliers || []).filter((s) => s.responseStatus === 'pending')) || pick(rfq.suppliers || []);
      if (!entry) return 'skip no supplier';
      const res = await call(A, 'post', `/inventory/rfq/${rfq._id}/quote`, {
        supplier: idOf(entry.supplier), validUntil: day(30),
        items: rfq.items.map((l, i) => ({
          rfqItemIndex: i, itemName: l.itemName, unit: l.unit, rate: 8 + between(0, 20) / 10, gstPercent: pick([0, 5, 12, 18]),
          quotedQty: chance(0.05) ? l.quantity + 5 : chance(0.2) ? Math.max(1, Math.floor(l.quantity * 0.6)) : l.quantity,
          isAvailable: !(rfq.items.length > 1 && chance(0.1)),
        })),
      });
      return outcome(res, `quote ${rfq.rfqNumber} (${entry.responseStatus})`);
    },
    async rfqPortalQuote() {
      const rfq = pick(await rfqs(['sent', 'partially_received', 'all_received']));
      if (!rfq) return 'skip';
      const entry = pick((rfq.suppliers || []).filter((s) => s.responseStatus !== 'withdrawn')) || pick(rfq.suppliers || []);
      if (!entry) return 'skip no supplier';
      const link = await call(A, 'get', `/inventory/rfq/${rfq._id}/suppliers/${entry._id}/link`);
      if (!ok(link)) return outcome(link, `portal link ${rfq.rfqNumber}`);
      const token = tokenOf(data(link).url);
      const body = {
        validUntil: day(20), contactName: 'Supplier desk',
        items: rfq.items.map((l, i) => ({ rfqItemIndex: i, isAvailable: true, quotedQty: chance(0.05) ? l.quantity + 3 : chance(0.2) ? Math.max(1, Math.floor(l.quantity * 0.7)) : l.quantity, rate: 7 + between(0, 30) / 10, gstPercent: 0, deliveryDays: between(1, 7) })),
      };
      return outcome(await portal('post', `/vendor-quote/api/${token}/quote`, body), `portal quote ${rfq.rfqNumber} (${entry.responseStatus})`);
    },
    async rfqSendForReview() {
      // Quoted RFQs (sometimes one with nothing quoted, or one already in review: refused)
      const rfq = pick(await rfqs(chance(0.9) ? ['partially_received', 'all_received'] : ['sent', 'closed']));
      if (!rfq) return 'skip';
      return outcome(await call(A, 'post', `/inventory/rfq/${rfq._id}/send-for-review`, { remarks: 'please review' }), `send for review ${rfq.rfqNumber} (${rfq.rfqStatus})`);
    },
    async csSendBack() {
      const cs = pick(await css(chance(0.9) ? ['pending_review'] : ['selected', 'returned']));
      if (!cs) return 'skip';
      return outcome(await call(reviewer(), 'post', csPath(cs, 'send-back'), { remark: chance(0.95) ? 'get one more quotation' : 'x' }), `send back ${cs.csNumber} (${cs.status})`);
    },
    async csCancel() {
      const cs = pick(await css(['pending_review', 'selected', 'returned', ...(chance(0.2) ? ['sent_for_po'] : [])]));
      if (!cs) return 'skip';
      return outcome(await call(reviewer(), 'post', csPath(cs, 'cancel'), { reason: 'review cancelled in chaos' }), `cancel ${cs.csNumber} (${cs.status})`);
    },
    async rfqAward() {
      const cs = pick(await css(['pending_review']));
      if (!cs) return 'skip';
      const rfq = await VendorRFQ.findById(cs.vendorRFQ).lean();
      if (!rfq) return 'skip';
      const quotes = (rfq.suppliers || []).map((e) => e.quoteId).filter(Boolean).map(idOf);
      if (!quotes.length) return 'skip no quote';
      let body;
      if (quotes.length >= 2 && chance(0.45)) {
        // Split each line between two quotations (sometimes over the line: refused)
        const qs = await VendorQuote.find({ _id: { $in: quotes } }).lean();
        const quotedOf = (q, i) => (q?.items || []).find((x, pos) => (x.rfqItemIndex ?? pos) === i);
        body = { awards: rfq.items.flatMap((l, i) => {
          const [qa, qb] = [qs.find((q) => idOf(q._id) === quotes[0]), qs.find((q) => idOf(q._id) === quotes[1])];
          const capA = Number(quotedOf(qa, i)?.quotedQty) || l.quantity;
          const a = Math.max(1, Math.min(capA, Math.floor(l.quantity * (0.3 + rnd() * 0.4))));
          const rest = r4(l.quantity - a);
          return [{ rfqItemIndex: i, quoteId: quotes[0], quantity: a }, ...(rest > 0 && chance(0.85) ? [{ rfqItemIndex: i, quoteId: quotes[1], quantity: chance(0.08) ? l.quantity : Math.min(rest, Number(quotedOf(qb, i)?.quotedQty) || rest) }] : [])];
        }), selectionReason: 'split in chaos' };
      } else body = { quoteId: pick(quotes), selectionReason: 'best in chaos' };
      // The sender itself sometimes tries (a Super Admin: holds "Review own quotation", so it may)
      const res = await call(chance(0.05) ? A : reviewer(), 'post', csPath(cs, 'select'), body);
      if (ok(res) && chance(0.3)) await call(reviewer(), 'post', csPath(cs, 'send-for-po'));
      return outcome(res, `award ${rfq.rfqNumber} on ${cs.csNumber} ${body.awards ? 'split' : 'single'}`);
    },
    async rfqUndoSelection() {
      const cs = pick(await css(chance(0.9) ? ['selected'] : ['sent_for_po', 'pending_review']));
      if (!cs) return 'skip';
      return outcome(await call(reviewer(), 'post', csPath(cs, 'undo-selection'), { reason: chance(0.95) ? 'chosen by mistake, compare again' : '' }), `undo selection ${cs.csNumber} (${cs.status})`);
    },
    async rfqGeneratePo() {
      const cs = pick(await css(['selected']));
      if (!cs) return 'skip';
      const rfq = await VendorRFQ.findById(cs.vendorRFQ).lean();
      const made = await call(reviewer(), 'post', csPath(cs, 'send-for-po'));
      if (ok(made)) {
        for (const po of (data(made).purchaseOrders || [data(made).purchaseOrder]).filter(Boolean)) {
          if (chance(0.4)) await (chance(0.5) ? submitPo(po._id) : sendPo(po._id)); // eslint-disable-line no-await-in-loop
        }
      }
      return outcome(made, `send for PO ${rfq?.rfqNumber} on ${cs.csNumber} → ${ok(made) ? (data(made).purchaseOrders || []).length : 0} drafts`);
    },
    async rfqCancel() {
      const rfq = pick(await rfqs(OPEN_RFQ.concat(chance(0.2) ? ['po_generated'] : [])));
      if (!rfq) return 'skip';
      return outcome(await call(A, 'post', `/inventory/rfq/${rfq._id}/cancel`, { reason: 'cancelled in chaos' }), `cancel ${rfq.rfqNumber} (${rfq.rfqStatus})`);
    },
    async rfqFallback() {
      // A cancelled PO of an RFQ: re-award to another quotation or drop the award
      // Through the RFQ's Quotation Review (the RFQ's own re-award / release are refused while the review is on)
      const po = pick(await pos(['cancelled'], { linkedRfq: { $ne: null } }));
      if (!po) return 'skip';
      const cs = await csOfRfq(po.linkedRfq);
      if (!cs) return outcome(await call(A, 'post', `/inventory/rfq/${po.linkedRfq}/drop-award`, { purchaseOrderId: idOf(po._id), reason: 'ask new suppliers' }), `drop-award on the RFQ ${po.poNumber || 'draft'} (no CS)`);
      const fb = await call(V, 'get', `/inventory/quotation-review/${cs._id}/fallback-options?purchaseOrderId=${po._id}`);
      const option = ((ok(fb) && data(fb)?.options) || []).find((o) => !o.expired);
      if (option && chance(0.6)) {
        const r = await call(reviewer(), 'post', csPath(cs, 'reaward'), { purchaseOrderId: idOf(po._id), quoteId: idOf(option.quoteId), reason: 'other supplier takes it' });
        if (ok(r) && chance(0.6)) await call(reviewer(), 'post', csPath(cs, 'send-for-po'));
        return outcome(r, `reaward ${po.poNumber || 'draft'} on ${cs.csNumber}`);
      }
      return outcome(await call(reviewer(), 'post', csPath(cs, 'drop-award'), { purchaseOrderId: idOf(po._id), reason: 'ask new suppliers' }), `drop-award ${po.poNumber || 'draft'} on ${cs.csNumber}`);
    },

    // ------------------------------------------------ PO
    async poFromMr() {
      const target = pick(await buyable());
      if (!target) return 'skip nothing to buy';
      const group = typeGroup(pick(target.lines).itemType);
      const body = { materialRequisition: idOf(target.mr._id), itemType: chance(0.9) ? group : undefined };
      // Create PO shows the draft first; Confirm sends the preview's fingerprint (a refused preview offers no Confirm)
      const shown = await call(A, 'post', PO_FROM_MR_PREVIEW, body);
      if (!ok(shown)) return outcome(shown, `Create PO preview for ${target.mr.requisitionNo} (${group})`);
      const res = await call(A, 'post', PO_FROM_MR, { ...body, expected: data(shown).fingerprint });
      if (ok(res) && chance(0.4)) {
        await fillRates(await PurchaseOrder.findById(data(res)._id).lean());
        await (chance(0.5) ? submitPo(data(res)._id) : sendPo(data(res)._id));
      }
      return outcome(res, `Create PO from ${target.mr.requisitionNo} (${group})`);
    },
    async poFromOldQuote() {
      // Order-increase / re-order MRs: a draft PO from one of the earlier RFQ's quotes
      const list = (await mrs(APPROVED_OPEN, { $or: [{ 'supplementaryReason.category': 'order_increase' }, { isReorder: true }] }));
      const mr = pick(list);
      if (!mr) return 'skip';
      const src = await call(A, 'get', `/inventory/material-requisition/${mr._id}/shortfall-sourcing`);
      const option = pick((ok(src) && data(src)?.options) || []);
      if (!option) return outcome(ok(src) ? null : src, `sourcing ${mr.requisitionNo}`) || 'skip no old quote';
      const res = await call(A, 'post', '/inventory/purchase-order/from-old-quote', { materialRequisition: idOf(mr._id), quoteId: idOf(option.quoteId) });
      if (ok(res) && chance(0.5)) await sendPo(data(res)._id);
      return outcome(res, `PO from old quote for ${mr.requisitionNo}`);
    },
    async poDirect() {
      const target = pick(await buyable());
      if (!target) return 'skip nothing to buy';
      const group = typeGroup(pick(target.lines).itemType);
      const pre = await call(A, 'get', `/inventory/purchase-order/prefill/${target.mr._id}?itemType=${group}`);
      const lines = ok(pre) ? (data(pre).lines || []) : [];
      if (!lines.length) return outcome(ok(pre) ? null : pre, 'prefill') || 'skip prefill empty';
      const res = await call(A, 'post', '/inventory/purchase-order', {
        supplier: idOf(supplierFor(group)), materialRequisition: idOf(target.mr._id), expectedDeliveryDate: day(4),
        items: lines.map((l) => ({ ...l, rate: 9 + between(0, 10) / 10, quantity: chance(0.1) ? l.quantity + 10 : chance(0.2) ? Math.max(1, Math.floor(l.quantity / 2)) : l.quantity })),
      });
      if (ok(res) && chance(0.6)) { await submitPo(data(res)._id); if (chance(0.7)) await sendPo(data(res)._id); }
      return outcome(res, `direct PO for ${target.mr.requisitionNo}`);
    },
    async poEdit() {
      // Draft / approved-not-sent PO: quantity down or up (RFQ PO: up to the quote; direct: up to what the MR needs), a line dropped
      const po = pick(await pos(['draft', 'approved'], { 'hold.active': { $ne: true } }));
      if (!po) return 'skip';
      let lines = po.items.map((l) => poLineBody(l, Math.max(1, r4(l.quantity * pick([0.4, 0.7, 0.9, 1, 1.15, 1.5])))));
      if (po.linkedRfq && lines.length > 1 && !(po.revision > 0) && chance(0.2)) lines = lines.slice(1);
      const res = await call(A, 'put', `/inventory/purchase-order/${po._id}`, { items: lines, __v: po.__v });
      if (ok(res) && chance(0.4)) await sendPo(po._id);
      return outcome(res, `edit ${po.poNumber || 'draft'} (${po.poStatus}${po.linkedRfq ? ', rfq' : ''}) ${po.items.map((l) => l.quantity).join(',')} → ${lines.map((l) => l.quantity).join(',')}`);
    },
    async poSubmit() {
      const po = pick(await pos(['draft'], chance(0.9) ? { 'hold.active': { $ne: true } } : {}));
      if (!po) return 'skip';
      await fillRates(po);
      return outcome(await call(A, 'post', `/inventory/purchase-order/${po._id}/submit`), `submit ${po.poNumber || 'draft'}`);
    },
    async poApprove() {
      const po = pick(await pos(['pending_approval']));
      if (!po) return 'skip';
      return outcome(await call(B, 'post', `/inventory/purchase-order/${po._id}/approve`, { comment: 'approved in chaos' }), `approve ${po.poNumber}`);
    },
    async poSend() {
      const po = pick(await pos(chance(0.5) ? ['approved'] : ['draft'], chance(0.9) ? { 'hold.active': { $ne: true } } : {}));
      if (!po) return 'skip';
      await fillRates(po);
      return outcome(await sendPo(po._id), `send ${po.poNumber || 'draft'} (${po.poStatus})`);
    },
    async poDelete() {
      const po = pick(await pos(chance(0.9) ? ['draft'] : ['approved', 'sent_to_vendor']));
      if (!po) return 'skip';
      return outcome(await call(A, 'delete', `/inventory/purchase-order/${po._id}`, { reason: 'made by mistake' }), `delete ${po.poNumber || 'draft'} (${po.poStatus}${po.linkedRfq ? ', rfq' : ''})`);
    },
    async poAmend() {
      const po = pick(await pos(['cancelled']));
      if (!po) return 'skip';
      const res = await call(A, 'post', `/inventory/purchase-order/${po._id}/amend`);
      if (ok(res) && chance(0.4)) await sendPo(data(res)._id);
      return outcome(res, `amend ${po.poNumber || 'draft'}${po.linkedRfq ? ' (rfq)' : ''}`);
    },
    async poHold() {
      const po = pick(await pos(['draft', 'pending_approval', 'approved', 'sent_to_vendor', 'acknowledged', 'partially_received']));
      if (!po) return 'skip';
      return outcome(await call(A, 'post', `/inventory/purchase-order/${po._id}/hold`, { reason: 'client payment pending' }), `hold ${po.poNumber || 'draft'} (${po.poStatus})`);
    },
    async poResume() {
      const po = pick(await pos(null, { 'hold.active': true }));
      if (!po) return 'skip';
      return outcome(await call(A, 'post', `/inventory/purchase-order/${po._id}/resume`, { note: 'payment received' }), `resume ${po.poNumber || 'draft'} (${po.poStatus})`);
    },
    async poRevise() {
      // Sometimes a PO with a line already closed short (its released quantity must not come back on the award)
      const shortClosed = chance(0.35) ? await pos(['partially_received'], { 'items.shortClosedQty': { $gt: 0 } }) : [];
      const po = pick(shortClosed.length ? shortClosed : await pos(['sent_to_vendor', 'acknowledged', 'partially_received', 'approved', 'supplier_rejected']));
      if (!po) return 'skip';
      const rev = await call(A, 'post', `/inventory/purchase-order/${po._id}/revise`, { reason: 'supplier changed the quantity or rate' });
      if (!ok(rev)) return outcome(rev, `revise ${po.poNumber}`);
      const fresh = await PurchaseOrder.findById(po._id).lean();
      const items = fresh.items.map((l) => ({ ...poLineBody(l, Math.max(1, Math.round(l.quantity * pick([0.5, 0.8, 1, 1.2, 1.5])))), rate: l.rate + (chance(0.5) ? 0.5 : 0) }));
      const put = await call(A, 'put', `/inventory/purchase-order/${po._id}`, { items, __v: fresh.__v });
      if (chance(0.15)) return outcome(await call(A, 'post', `/inventory/purchase-order/${po._id}/discard-revision`), `revise+discard ${po.poNumber}`);
      if (chance(0.85)) { await submitPo(po._id); if (chance(0.85)) await sendPo(po._id); }
      return outcome(put, `revise ${po.poNumber}${po.linkedRfq ? ' (rfq)' : ''} → ${items.map((i) => i.quantity).join(',')}`);
    },
    async poCancel() {
      const po = pick(await pos(LIVE_PO_OPEN));
      if (!po) return 'skip';
      return outcome(await call(A, 'post', `/inventory/purchase-order/${po._id}/cancel`, { reason: 'cancelled in the chaos walk' }), `cancel ${po.poNumber || 'draft'} (${po.poStatus})`);
    },
    async poShortClose() {
      const po = pick(await pos(chance(0.8) ? ['partially_received'] : ['sent_to_vendor', 'acknowledged']));
      if (!po) return 'skip';
      const l = pick(po.items);
      const pending = r4((l.quantity || 0) - (l.receivedQty || 0) - (l.shortClosedQty || 0));
      const qty = pending > 0 ? (chance(0.15) ? pending + 5 : Math.max(0.5, Math.round(pending * (0.3 + rnd() * 0.7)))) : 1;
      return outcome(await call(A, 'post', `/inventory/purchase-order/${po._id}/short-close`, { lines: [{ poItemId: idOf(l._id), qty }], reason: 'supplier cannot deliver the rest' }), `short-close ${po.poNumber}${po.linkedRfq ? ' (rfq)' : ''} ${qty}/${pending}`);
    },

    // ------------------------------------------------ gate entry → GRN
    async gateEntryGrn() {
      const po = pick(await pos(['sent_to_vendor', 'acknowledged', 'partially_received'], chance(0.9) ? { 'hold.active': { $ne: true } } : {}));
      if (!po) return 'skip';
      // What is still to come: ordered less received, closed short and goods in GRNs not posted yet
      const openGrns = await GRN.find({ status: 1, purchaseOrder: po._id, grnStatus: { $nin: ['posted', 'cancelled'] } }).lean();
      const inOpen = (l) => openGrns.reduce((t, g) => t + (g.items || []).filter((x) => String(x.poItemId) === String(l._id)).reduce((q, x) => q + (Number(x.receivedQty) || 0), 0), 0);
      const lines = po.items.map((l, i) => ({ l, i, pending: Math.max(0, r4((l.quantity || 0) - (l.receivedQty || 0) - (l.shortClosedQty || 0) - (chance(0.9) ? inOpen(l) : 0))) })).filter((x) => x.pending > 0 && chance(0.85));
      if (!lines.length) return 'skip nothing pending';
      const ge = await call(A, 'post', '/inventory/gate-entries', {
        purchaseOrder: idOf(po._id), vehicleNumber: `GJ-01-${step}`, challanNumber: `CH-${seed}-${step}`, driverName: 'Driver',
        items: lines.map(({ l, pending }) => ({ poItemId: idOf(l._id), challanQty: chance(0.85) ? pending : Math.max(1, Math.floor(pending * 0.6)) })),
      });
      if (!ok(ge)) return outcome(ge, `gate entry on ${po.poNumber}`);
      const entry = data(ge);
      if (chance(0.12)) return outcome(await call(A, 'post', `/inventory/gate-entries/${entry._id}/${chance(0.5) ? 'cancel' : 'return'}`, { reason: 'wrong truck at the gate' }), `gate entry back ${po.poNumber}`);
      const items = lines.map(({ i }, k) => {
        const challan = entry.items?.[k]?.challanQty ?? lines[k].pending;
        const variance = chance(0.15);
        batchSeq += 1;
        return { poItemIndex: i, receivedQty: variance ? Math.max(1, challan - 1) : challan, storageLocation: idOf(pick(bins)), batchNumber: `G${seed}-${batchSeq}`, ...(variance && chance(0.8) ? { varianceReason: { code: 'transit_shortage', text: 'one short on the truck' } } : {}) };
      });
      const res = await call(A, 'post', '/inventory/grn', { purchaseOrder: po._id, gateEntry: entry._id, receiptDate: today, items });
      if (ok(res) && chance(0.7)) await call(A, 'post', `/inventory/grn/${data(res)._id}/submit-qc`);
      return outcome(res, `gate entry → GRN on ${po.poNumber} ${items.map((x) => x.receivedQty).join(',')}`);
    },
    async gateEntryGrnFromOpen() {
      const entry = pick(await GateEntry.find({ status: 1, entryStatus: 'open', purchaseOrder: { $ne: null } }).lean());
      if (!entry) return 'skip';
      const po = await PurchaseOrder.findById(entry.purchaseOrder).lean();
      const items = (entry.items || []).map((gl) => {
        const i = po.items.findIndex((l) => String(l._id) === String(gl.poItemId));
        batchSeq += 1;
        return { poItemIndex: Math.max(0, i), receivedQty: gl.challanQty, storageLocation: idOf(pick(bins)), batchNumber: `GO${seed}-${batchSeq}` };
      });
      return outcome(await call(A, 'post', '/inventory/grn', { purchaseOrder: po._id, gateEntry: entry._id, receiptDate: today, items }), `GRN from open gate entry ${entry.gateEntryNumber} (${po.poStatus})`);
    },

    // ------------------------------------------------ GRN
    async grnCreate() {
      const po = pick(await pos(['sent_to_vendor', 'acknowledged', 'partially_received'], chance(0.9) ? { 'hold.active': { $ne: true } } : {}));
      if (!po) return 'skip';
      const lines = po.items.map((l, i) => ({ l, i })).filter(() => chance(0.8));
      if (!lines.length) lines.push({ l: po.items[0], i: 0 });
      const items = lines.map(({ l, i }) => {
        const pending = Math.max(0, (l.quantity || 0) - (l.receivedQty || 0) - (l.shortClosedQty || 0));
        const x = rnd();
        const qty = x < 0.1 ? Math.max(1, Math.round(pending * 1.08)) : x < 0.15 ? Math.round(pending * 1.5) + 1 : x < 0.55 ? Math.max(1, Math.round(pending)) : Math.max(1, Math.round(pending * (0.2 + rnd() * 0.6)));
        batchSeq += 1;
        return { poItemIndex: i, receivedQty: qty, storageLocation: idOf(pick(bins)), batchNumber: chance(0.2) ? 'SAMEBATCH' : `C${seed}-${batchSeq}` };
      });
      const res = await call(A, 'post', '/inventory/grn', { purchaseOrder: po._id, receiptDate: today, items });
      if (ok(res) && chance(0.7)) await call(A, 'post', `/inventory/grn/${data(res)._id}/submit-qc`);
      return outcome(res, `GRN on ${po.poNumber} ${items.map((i) => i.receivedQty).join(',')}`);
    },
    async grnSubmitQc() {
      const g = pick(await grns(['draft']));
      if (!g) return 'skip';
      return outcome(await call(A, 'post', `/inventory/grn/${g._id}/submit-qc`), `submit-qc ${g.grnNumber}`);
    },
    async grnCompleteQc() {
      const g = pick(await grns(['pending_qc']));
      if (!g) return 'skip';
      const items = g.items.map((l, i) => {
        const rec = l.receivedQty || 0;
        const rej = chance(0.65) ? (chance(0.1) ? rec : between(0, Math.max(0, Math.floor(rec / 2)))) : 0;
        return { itemIndex: i, acceptedQty: rec - rej, rejectedQty: rej, ...(rej ? { rejectionReasonCode: pick(['physical_damage', 'gsm_not_matching', 'size_incorrect', 'wrong_shade']) } : {}) };
      });
      const by = chance(0.25) ? Q : A;
      return outcome(await call(by, 'post', `/inventory/grn/${g._id}/complete-qc`, { items }), `complete-qc ${g.grnNumber} rej ${items.map((i) => i.rejectedQty).join(',')}${by === Q ? ' (inspector)' : ''}`);
    },
    async grnSkipQc() {
      const g = pick(await grns(['draft', 'pending_qc']));
      if (!g) return 'skip';
      return outcome(await call(A, 'post', `/inventory/grn/${g._id}/skip-qc`, {}), `skip-qc ${g.grnNumber}`);
    },
    async grnPostOrReset() {
      const g = pick(await grns(['qc_passed', 'qc_failed'], { postedToInventory: { $ne: true } }));
      if (!g) return 'skip';
      if (chance(0.3)) return outcome(await call(A, 'post', `/inventory/grn/${g._id}/reset-qc`), `reset-qc ${g.grnNumber}`);
      return outcome(await call(A, 'post', `/inventory/grn/${g._id}/post`), `post ${g.grnNumber}`);
    },
    async grnCancel() {
      const g = pick(await grns(['posted', 'draft', 'pending_qc']));
      if (!g) return 'skip';
      return outcome(await call(A, 'post', `/inventory/grn/${g._id}/cancel`, { reason: 'wrong lot booked in chaos' }), `cancel ${g.grnNumber} (${g.grnStatus})`);
    },
    async grnAmend() {
      const g = pick(await grns(['cancelled']));
      if (!g) return 'skip';
      const res = await call(A, 'post', `/inventory/grn/${g._id}/amend`);
      return outcome(res, `amend ${g.grnNumber}`);
    },

    // ------------------------------------------------ purchase return
    async prReview() {
      const pr = pick(await prs(OPEN_PR));
      if (!pr) return 'skip';
      const lines = pr.items.filter((l) => (l.returnQty || 0) > 0).map((l) => {
        const open = l.returnQty;
        const part = () => (chance(0.5) ? Math.max(0, Math.floor(open * rnd() * 0.6)) : 0);
        const p = { lineId: idOf(l._id), keep: part(), retest: part(), scrap: part() };
        if (chance(0.1)) p.keep = open + 1; // too much: refused
        if (!p.keep && !p.retest && !p.scrap) p.keep = Math.min(open, 1);
        return p;
      });
      if (!lines.length) return 'skip nothing open';
      return outcome(await call(B, 'post', `/inventory/purchase-return/${pr._id}/review`, { note: 'Material review in chaos', lines }), `review ${pr.returnNumber} ${JSON.stringify(lines.map(({ keep, retest, scrap }) => [keep, retest, scrap]))}`);
    },
    async prRetestResult() {
      const pr = pick(await prs(['draft', 'submitted', 'sent_to_vendor', 'acknowledged', 'disputed', 'debit_note_raised', 'replacement_pending', 'closed'], { 'items.retestQty': { $gt: 0 } }));
      if (!pr) return 'skip';
      const lines = pr.items.filter((l) => (l.retestQty || 0) > 0).map((l) => {
        const passed = between(0, l.retestQty);
        return { lineId: idOf(l._id), passed, failed: l.retestQty - passed };
      });
      return outcome(await call(A, 'post', `/inventory/purchase-return/${pr._id}/retest-result`, { note: 'retest in chaos', lines }), `retest ${pr.returnNumber} (${pr.returnStatus})`);
    },
    async prCancel() {
      const pr = pick(await prs([...OPEN_PR, 'disputed', 'replacement_pending', 'debit_note_raised']));
      if (!pr) return 'skip';
      const disposition = chance(0.5) ? 'kept' : 'scrapped';
      return outcome(await call(B, 'post', `/inventory/purchase-return/${pr._id}/cancel`, { reason: 'decided in chaos', disposition }), `cancel ${pr.returnNumber} as ${disposition} (${pr.returnStatus})`);
    },
    async prSend() {
      const pr = pick(await prs(['draft', 'submitted']));
      if (!pr) return 'skip';
      return outcome(await call(A, 'post', `/inventory/purchase-return/${pr._id}/send-to-vendor`, { sendVia: 'manual' }), `send ${pr.returnNumber}`);
    },
    async prDecision() {
      const pr = pick(await prs(OPEN_PR));
      if (!pr) return 'skip';
      const type = chance(0.5) ? 'replacement' : 'debit_note';
      return outcome(await call(B, 'post', `/inventory/purchase-return/${pr._id}/decision`, { type, ...(type === 'replacement' ? { promisedDate: day(3) } : {}) }), `decision ${type} ${pr.returnNumber} (${pr.returnStatus})`);
    },
    async prPortal() {
      const pr = pick(await prs(['sent_to_vendor', 'acknowledged', 'submitted']));
      if (!pr) return 'skip';
      const link = await call(A, 'get', `/inventory/purchase-return/${pr._id}/supplier-link`);
      if (!ok(link)) return outcome(link, 'link');
      const token = tokenOf(data(link).url);
      const x = rnd();
      const body = x < 0.45 ? { type: 'dispute', disputeReason: 'the goods are within the agreed tolerance', contactName: 'Supplier' }
        : x < 0.75 ? { type: 'replacement', promisedDate: day(4), contactName: 'Supplier' } : { type: 'debit_note', acceptAmount: true, contactName: 'Supplier' };
      return outcome(await portal('post', `/vendor-return/api/${token}/decision`, body), `portal ${body.type} ${pr.returnNumber}`);
    },
    async prResolveDispute() {
      const pr = pick(await prs(['disputed']));
      if (!pr) return 'skip';
      const accept = chance(0.5);
      return outcome(await call(B, 'post', `/inventory/purchase-return/${pr._id}/resolve-supplier-dispute`, { accept, reason: accept ? 'joint inspection says fine' : 're-test confirms the defect' }), `resolve dispute ${pr.returnNumber} accept=${accept}`);
    },
    async prSwitchToDn() {
      const pr = pick(await prs(['replacement_pending']));
      if (!pr) return 'skip';
      return outcome(await call(B, 'post', `/inventory/purchase-return/${pr._id}/switch-to-debit-note`, { reason: 'replacement is late, debit instead' }), `switch ${pr.returnNumber}`);
    },
    async prGoodsReturned() {
      const pr = pick(await prs(['sent_to_vendor', 'acknowledged', 'submitted', 'replacement_pending', 'debit_note_raised', 'disputed', 'draft'], { dispatchDate: null }));
      if (!pr) return 'skip';
      return outcome(await call(A, 'post', `/inventory/purchase-return/${pr._id}/goods-returned`, { dispatchDate: today, dispatchChallanNo: `DC-${step}` }), `dispatch ${pr.returnNumber} (${pr.returnStatus})`);
    },

    // ------------------------------------------------ debit note
    async dnSettle() {
      const dn = pick(await dns(['draft', 'sent', 'accepted', 'partially_settled']));
      if (!dn) return 'skip';
      const left = r4((dn.totalAmount || 0) - (dn.settledAmount || 0));
      const amt = chance(0.15) ? left + 50 : chance(0.5) ? left : Math.max(1, Math.round(left * rnd()));
      return outcome(await call(B, 'post', `/inventory/debit-note/${dn._id}/settle`, { settledAmount: amt, settledAgainst: `Bill ${step}` }), `settle ${dn.debitNoteNumber || dn._id} ${amt}/${left}`);
    },
    async dnDispute() {
      const dn = pick(await dns(['draft', 'sent', 'accepted', 'partially_settled']));
      if (!dn) return 'skip';
      return outcome(await call(A, 'post', `/inventory/debit-note/${dn._id}/dispute`, { reason: 'supplier disputes the amount' }), `dispute DN ${dn.debitNoteStatus}`);
    },
    async dnResolveDispute() {
      const dn = pick(await dns(['disputed']));
      if (!dn) return 'skip';
      const action = chance(0.5) ? 'accept' : 'cancel';
      return outcome(await call(A, 'post', `/inventory/debit-note/${dn._id}/resolve-dispute`, { action, reason: 'settled with the supplier on call' }), `resolve DN ${action}`);
    },
    async dnCancel() {
      const dn = pick(await dns(['draft', 'sent', 'accepted', 'partially_settled', 'disputed']));
      if (!dn) return 'skip';
      return outcome(await call(A, 'post', `/inventory/debit-note/${dn._id}/cancel`, { reason: 'raised by mistake' }), `cancel DN (${dn.debitNoteStatus})`);
    },

    // ------------------------------------------------ material issue
    async issueCreate() {
      const mr = pick((await mrs(APPROVED_OPEN)).filter((m) => m.origin !== 'advance_purchase' || chance(0.1)));
      if (!mr) return 'skip';
      const i = between(0, mr.items.length - 1);
      const l = mr.items[i];
      const allowed = lineReview.allowedQty(l);
      const left = Math.max(0, allowed - (l.issuedQty || 0));
      const qty = chance(0.15) ? left + 5 : Math.max(1, between(1, Math.max(1, left)));
      const res = await call(A, 'post', '/inventory/material-issue', {
        issueDate: today, issuedTo: storeUser.id, materialRequisition: mr._id,
        items: [{ itemType: l.itemType, itemModel: l.itemModel || undefined, item: l.item ? idOf(l.item) : undefined, itemName: l.itemName, issuedQty: qty, unit: l.unit, mrItemIndex: i }],
      });
      if (!ok(res)) return outcome(res, `issue draft ${mr.requisitionNo} ${l.itemName} ${qty}/${left}`);
      const conf = await call(A, 'post', `/inventory/material-issue/${data(res)._id}/issue`);
      return outcome(conf, `issue ${mr.requisitionNo} ${l.itemName} ${qty}/${left}`);
    },
    async issueReturn() {
      const iss = pick(await MaterialIssue.find({ status: 1, issueStatus: { $in: ['issued', 'partially_returned'] } }).lean());
      if (!iss) return 'skip';
      const idx = between(0, iss.items.length - 1);
      const l = iss.items[idx];
      const out = (l.issuedQty || 0) - (l.returnedQty || 0);
      if (out <= 0) return 'skip nothing out';
      const qty = chance(0.1) ? out + 3 : between(1, Math.max(1, Math.floor(out)));
      return outcome(await call(A, 'post', `/inventory/material-issue/${iss._id}/return`, { returnDate: today, returnTo: chance(0.7) ? 'stock' : 'quarantine', returnReason: 'chaos return', items: [{ itemIndex: idx, returnedQty: qty }] }), `issue return ${iss.issueNumber} ${qty}/${out}`);
    },

    // ------------------------------------------------ stock
    async quarantineRelease() {
      const row = pick(await quarantineRows());
      if (!row) return 'skip';
      const qty = chance(0.3) ? row.quantity : Math.max(1, Math.floor(row.quantity * rnd()));
      const t = await call(A, 'post', '/inventory/stock-transfers', { purpose: 'release_from_quarantine', fromLocation: idOf(row.location), toLocation: idOf(pick(bins)), reason: 'released in chaos', items: [{ inventoryStock: idOf(row._id), quantity: qty }] });
      if (!ok(t)) return outcome(t, `release ${row.itemName} ${qty}/${row.quantity}`);
      return outcome(await call(A, 'post', `/inventory/stock-transfers/${data(t)._id}/submit`), `release ${row.itemName} ${qty}/${row.quantity}`);
    },
    async quarantineScrap() {
      const row = pick(await quarantineRows());
      if (!row) return 'skip';
      const qty = chance(0.3) ? row.quantity : Math.max(1, Math.floor(row.quantity * rnd()));
      const t = await call(A, 'post', '/inventory/stock-transfers', { purpose: 'scrap', fromLocation: idOf(row.location), reason: 'scrapped in chaos', items: [{ inventoryStock: idOf(row._id), quantity: qty }] });
      if (!ok(t)) return outcome(t, `scrap ${row.itemName} ${qty}/${row.quantity}`);
      return outcome(await call(A, 'post', `/inventory/stock-transfers/${data(t)._id}/submit`), `scrap ${row.itemName} ${qty}/${row.quantity}`);
    },
    async transferCancel() {
      const t = pick(await StockTransfer.find({ transferStatus: 'submitted', status: 1 }).lean());
      if (!t) return 'skip';
      return outcome(await call(A, 'post', `/inventory/stock-transfers/${t._id}/cancel`, { reason: 'moved by mistake in chaos' }), `cancel transfer ${t.purpose}`);
    },
    async adjust() {
      const quarantine = chance(0.5);
      const row = pick(quarantine ? await quarantineRows() : await normalRows());
      if (!row) return 'skip';
      const down = chance(0.7);
      const qty = Math.max(1, Math.floor(row.quantity * rnd() * 0.8));
      const res = await call(A, 'post', '/inventory/adjustments', {
        adjustmentType: down ? 'write_off' : 'increase', reasonCode: down ? 'damaged' : 'found', reasonDescription: 'chaos count',
        items: [{ itemType: row.itemType, itemName: row.itemName, item: row.item ? idOf(row.item) : undefined, itemModel: row.itemModel || undefined, inventoryStock: idOf(row._id), location: idOf(row.location), batchNumber: row.batchNumber, unit: row.unit, adjustmentQty: down ? -qty : qty, rate: row.rate || 1 }],
      });
      if (!ok(res)) return outcome(res, `adjust ${quarantine ? 'quarantine' : 'normal'} ${row.itemName}`);
      const id = data(res)._id;
      await call(A, 'post', `/inventory/adjustments/${id}/submit`);
      const adj = await StockAdjustment.findById(id).lean();
      if (adj?.adjustmentStatus === 'pending_approval') await call(B, 'post', `/inventory/adjustments/${id}/approve`, { comment: 'ok' });
      return outcome(await call(A, 'post', `/inventory/adjustments/${id}/post`), `adjust ${quarantine ? 'quarantine' : 'normal'} ${row.itemName} ${down ? -qty : qty}`);
    },

    // ------------------------------------------------ a fresh delivery with rejections (feeds the return half)
    async quickReturn() {
      const it = pick(ALL_ITEMS);
      const qty = it.itemType === 'paper' ? between(50, 300) : between(10, 60);
      const mrRes = await call(A, 'post', '/inventory/material-requisition', { origin: 'advance_purchase', purpose: { category: 'safety_stock', text: 'chaos' }, requestingDepartment: 'production', requiredDate: day(10), items: [{ ...it, quantity: qty }] });
      if (!ok(mrRes)) return outcome(mrRes, 'quick MR');
      const mr = data(mrRes);
      await approveMr(mr._id);
      const poRes = await call(A, 'post', '/inventory/purchase-order', { supplier: idOf(supplierFor(it.itemType)), materialRequisition: mr._id, expectedDeliveryDate: day(5), freightCharges: chance(0.5) ? 50 : 0, items: [{ ...it, quantity: qty, rate: 10, mrItemIndex: 0 }] });
      if (!ok(poRes)) return outcome(poRes, 'quick PO');
      const po = data(poRes);
      await sendPo(po._id);
      batchSeq += 1;
      const rec = chance(0.7) ? qty : Math.max(2, Math.floor(qty * 0.7));
      const g = await call(A, 'post', '/inventory/grn', { purchaseOrder: po._id, receiptDate: today, items: [{ poItemIndex: 0, receivedQty: rec, storageLocation: idOf(pick(bins)), batchNumber: chance(0.2) ? 'SAMEBATCH' : `Q${seed}-${batchSeq}` }] });
      if (!ok(g)) return outcome(g, 'quick GRN');
      await call(A, 'post', `/inventory/grn/${data(g)._id}/submit-qc`);
      const rej = Math.max(1, Math.floor(rec * (0.1 + rnd() * 0.5)));
      return outcome(await call(A, 'post', `/inventory/grn/${data(g)._id}/complete-qc`, { items: [{ itemIndex: 0, acceptedQty: rec - rej, rejectedQty: rej, rejectionReasonCode: 'physical_damage' }] }), `quick return ${it.itemName} ${rej}/${rec} on ${po.poNumber}`);
    },
    async dupReturnHalf() {
      const c = [];
      const rt = pick(await prs(['draft', 'submitted'], { 'items.retestQty': { $gt: 0 } }));
      if (rt) {
        const l = rt.items.find((x) => x.retestQty > 0);
        const body = { lines: [{ lineId: idOf(l._id), passed: Math.floor(l.retestQty / 2), failed: l.retestQty - Math.floor(l.retestQty / 2) }] };
        c.push(['retest x2', () => call(A, 'post', `/inventory/purchase-return/${rt._id}/retest-result`, body), () => call(A, 'post', `/inventory/purchase-return/${rt._id}/retest-result`, body)]);
        c.push(['retest vs cancel kept', () => call(A, 'post', `/inventory/purchase-return/${rt._id}/retest-result`, body), () => call(B, 'post', `/inventory/purchase-return/${rt._id}/cancel`, { reason: 'race', disposition: chance(0.5) ? 'kept' : 'scrapped' })]);
        c.push(['retest vs grn cancel', () => call(A, 'post', `/inventory/purchase-return/${rt._id}/retest-result`, body), () => call(A, 'post', `/inventory/grn/${rt.grn}/cancel`, { reason: 'race cancel' })]);
        c.push(['retest vs review', () => call(A, 'post', `/inventory/purchase-return/${rt._id}/retest-result`, body), () => call(B, 'post', `/inventory/purchase-return/${rt._id}/review`, { note: 'race review', lines: [{ lineId: idOf(l._id), keep: 1 }] })]);
      }
      const sent = pick(await prs(['sent_to_vendor', 'acknowledged']));
      if (sent) {
        const link = await call(A, 'get', `/inventory/purchase-return/${sent._id}/supplier-link`);
        const token = ok(link) ? tokenOf(data(link).url) : null;
        if (token) {
          c.push(['portal dispute vs staff decision', () => portal('post', `/vendor-return/api/${token}/decision`, { type: 'dispute', disputeReason: 'the goods are within the agreed tolerance' }), () => call(B, 'post', `/inventory/purchase-return/${sent._id}/decision`, { type: 'debit_note' })]);
          c.push(['portal replacement x staff debit', () => portal('post', `/vendor-return/api/${token}/decision`, { type: 'replacement', promisedDate: day(3) }), () => call(B, 'post', `/inventory/purchase-return/${sent._id}/decision`, { type: 'debit_note' })]);
          c.push(['portal dispute vs dispatch', () => portal('post', `/vendor-return/api/${token}/decision`, { type: 'dispute', disputeReason: 'the goods are within the agreed tolerance' }), () => call(A, 'post', `/inventory/purchase-return/${sent._id}/goods-returned`, { dispatchDate: today })]);
        }
        const l = sent.items.find((x) => x.returnQty > 0);
        if (l) c.push(['dispatch vs review keep', () => call(A, 'post', `/inventory/purchase-return/${sent._id}/goods-returned`, { dispatchDate: today }), () => call(B, 'post', `/inventory/purchase-return/${sent._id}/review`, { note: 'race keep', lines: [{ lineId: idOf(l._id), keep: l.returnQty }] })]);
        c.push(['dispatch x2', () => call(A, 'post', `/inventory/purchase-return/${sent._id}/goods-returned`, { dispatchDate: today }), () => call(A, 'post', `/inventory/purchase-return/${sent._id}/goods-returned`, { dispatchDate: today })]);
      }
      const dp = pick(await prs(['disputed']));
      if (dp) c.push(['resolve accept vs dispatch', () => call(B, 'post', `/inventory/purchase-return/${dp._id}/resolve-supplier-dispute`, { accept: true, reason: 'race accept' }), () => call(A, 'post', `/inventory/purchase-return/${dp._id}/goods-returned`, { dispatchDate: today })]);
      if (dp) c.push(['resolve x2', () => call(B, 'post', `/inventory/purchase-return/${dp._id}/resolve-supplier-dispute`, { accept: true, reason: 'race accept' }), () => call(B, 'post', `/inventory/purchase-return/${dp._id}/resolve-supplier-dispute`, { accept: false, reason: 'race uphold' })]);
      const rp = pick(await prs(['replacement_pending']));
      if (rp) c.push(['switch x2', () => call(B, 'post', `/inventory/purchase-return/${rp._id}/switch-to-debit-note`, { reason: 'race switch one' }), () => call(B, 'post', `/inventory/purchase-return/${rp._id}/switch-to-debit-note`, { reason: 'race switch two' })]);
      if (rp) c.push(['switch vs dispatch', () => call(B, 'post', `/inventory/purchase-return/${rp._id}/switch-to-debit-note`, { reason: 'race switch' }), () => call(A, 'post', `/inventory/purchase-return/${rp._id}/goods-returned`, { dispatchDate: today })]);
      const dd = pick(await dns(['disputed']));
      if (dd) c.push(['dn resolve cancel vs accept', () => call(A, 'post', `/inventory/debit-note/${dd._id}/resolve-dispute`, { action: 'cancel', reason: 'race cancel dn' }), () => call(A, 'post', `/inventory/debit-note/${dd._id}/resolve-dispute`, { action: 'accept' })]);
      if (dd) c.push(['dn resolve cancel x2', () => call(A, 'post', `/inventory/debit-note/${dd._id}/resolve-dispute`, { action: 'cancel', reason: 'race cancel dn' }), () => call(A, 'post', `/inventory/debit-note/${dd._id}/cancel`, { reason: 'race cancel dn 2' })]);
      const dn = pick(await dns(['accepted', 'partially_settled', 'sent']));
      if (dn) c.push(['settle x2 full', () => call(B, 'post', `/inventory/debit-note/${dn._id}/settle`, { settledAmount: r4(dn.totalAmount - (dn.settledAmount || 0)) }), () => call(B, 'post', `/inventory/debit-note/${dn._id}/settle`, { settledAmount: r4(dn.totalAmount - (dn.settledAmount || 0)) })]);
      const pick2 = pick(c);
      if (!pick2) return 'skip';
      return race(pick2[0], pick2[1], pick2[2]);
    },
    // ------------------------------------------------ concurrency: the same action twice at once (stock / returns)
    async dupSame() {
      const candidates = [];
      const pr = pick(await prs(OPEN_PR));
      if (pr) {
        const l = pr.items.find((x) => x.returnQty > 0);
        if (l) candidates.push(['review', () => call(B, 'post', `/inventory/purchase-return/${pr._id}/review`, { note: 'double review chaos', lines: [{ lineId: idOf(l._id), keep: Math.max(1, Math.floor(l.returnQty / 2)) }] })]);
        candidates.push(['decision', () => call(B, 'post', `/inventory/purchase-return/${pr._id}/decision`, { type: 'debit_note' })]);
        candidates.push(['prCancelKept', () => call(B, 'post', `/inventory/purchase-return/${pr._id}/cancel`, { reason: 'double cancel', disposition: 'kept' })]);
      }
      const rt = pick(await prs(['draft', 'submitted'], { 'items.retestQty': { $gt: 0 } }));
      if (rt) {
        const l = rt.items.find((x) => x.retestQty > 0);
        candidates.push(['retest', () => call(A, 'post', `/inventory/purchase-return/${rt._id}/retest-result`, { lines: [{ lineId: idOf(l._id), passed: l.retestQty, failed: 0 }] })]);
      }
      const dn = pick(await dns(['draft', 'sent', 'accepted', 'partially_settled']));
      if (dn) candidates.push(['settle', () => call(B, 'post', `/inventory/debit-note/${dn._id}/settle`, { settledAmount: r4((dn.totalAmount - (dn.settledAmount || 0)) * 0.6) || 1 })]);
      const g = pick(await grns(['pending_qc']));
      if (g) candidates.push(['completeQc', () => call(A, 'post', `/inventory/grn/${g._id}/complete-qc`, { items: g.items.map((l, i) => ({ itemIndex: i, acceptedQty: l.receivedQty - 1, rejectedQty: 1, rejectionReasonCode: 'physical_damage' })) })]);
      const gp = pick(await grns(['posted']));
      if (gp) candidates.push(['grnCancel', () => call(A, 'post', `/inventory/grn/${gp._id}/cancel`, { reason: 'double cancel in chaos' })]);
      const sp = pick(await pos(['sent_to_vendor', 'acknowledged', 'partially_received']));
      if (sp) candidates.push(['poCancel', () => call(A, 'post', `/inventory/purchase-order/${sp._id}/cancel`, { reason: 'double cancel in chaos' })]);
      if (sp) candidates.push(['grnCreate', () => call(A, 'post', '/inventory/grn', { purchaseOrder: sp._id, receiptDate: today, items: [{ poItemIndex: 0, receivedQty: Math.max(1, sp.items[0].quantity - (sp.items[0].receivedQty || 0)), storageLocation: idOf(bins[0]), batchNumber: `DUP${step}` }] })]);
      if (sp) candidates.push(['poShortClose', () => call(A, 'post', `/inventory/purchase-order/${sp._id}/short-close`, { lines: [{ poItemId: idOf(sp.items[0]._id), qty: Math.max(1, r4(sp.items[0].quantity - (sp.items[0].receivedQty || 0) - (sp.items[0].shortClosedQty || 0))) }], reason: 'double short close' })]);
      const am = pick(await mrs(APPROVED_OPEN));
      if (am) candidates.push(['mrClose', () => call(A, 'post', `/inventory/material-requisition/${am._id}/close`, { reason: 'double close in chaos' })]);
      const qr = pick(await quarantineRows());
      if (qr) {
        const t = await call(A, 'post', '/inventory/stock-transfers', { purpose: 'release_from_quarantine', fromLocation: idOf(qr.location), toLocation: idOf(bins[0]), reason: 'double release', items: [{ inventoryStock: idOf(qr._id), quantity: qr.quantity }] });
        if (ok(t)) candidates.push(['transferSubmit', () => call(A, 'post', `/inventory/stock-transfers/${data(t)._id}/submit`)]);
      }
      const iss = pick(await MaterialIssue.find({ status: 1, issueStatus: 'draft' }).lean());
      if (iss) candidates.push(['issueConfirm', () => call(A, 'post', `/inventory/material-issue/${iss._id}/issue`)]);
      const c = pick(candidates);
      if (!c) return 'skip';
      return race(`${c[0]} x2`, c[1], c[1]);
    },
    // ------------------------------------------------ concurrency: two conflicting actions at once (stock / returns)
    async dupConflict() {
      const candidates = [];
      const hp = pick(await pos(['approved']));
      if (hp) candidates.push(['hold vs send', () => call(A, 'post', `/inventory/purchase-order/${hp._id}/hold`, { reason: 'client payment pending' }), () => sendPo(hp._id)]);
      const hp2 = pick(await pos(['sent_to_vendor', 'partially_received'], { 'hold.active': { $ne: true } }));
      if (hp2) candidates.push(['hold vs grn', () => call(A, 'post', `/inventory/purchase-order/${hp2._id}/hold`, { reason: 'client payment pending' }), () => call(A, 'post', '/inventory/grn', { purchaseOrder: hp2._id, receiptDate: today, items: [{ poItemIndex: 0, receivedQty: 1, storageLocation: idOf(bins[0]), batchNumber: `HG${step}` }] })]);
      if (hp2) candidates.push(['cancel vs revise', () => call(A, 'post', `/inventory/purchase-order/${hp2._id}/cancel`, { reason: 'cancel in a race' }), () => call(A, 'post', `/inventory/purchase-order/${hp2._id}/revise`, { reason: 'revise in a race with cancel' })]);
      const held = pick(await pos(null, { 'hold.active': true }));
      if (held) candidates.push(['resume vs cancel', () => call(A, 'post', `/inventory/purchase-order/${held._id}/resume`, {}), () => call(A, 'post', `/inventory/purchase-order/${held._id}/cancel`, { reason: 'cancel in a race with resume' })]);
      const pr = pick(await prs(OPEN_PR));
      if (pr) {
        const l = pr.items.find((x) => x.returnQty > 0);
        if (l) {
          candidates.push(['review vs decision', () => call(B, 'post', `/inventory/purchase-return/${pr._id}/review`, { note: 'race review chaos', lines: [{ lineId: idOf(l._id), keep: Math.max(1, Math.floor(l.returnQty / 2)), retest: chance(0.5) ? 1 : 0 }] }), () => call(B, 'post', `/inventory/purchase-return/${pr._id}/decision`, chance(0.5) ? { type: 'debit_note' } : { type: 'replacement', promisedDate: day(3) })]);
          candidates.push(['grnCancel vs review', () => call(A, 'post', `/inventory/grn/${pr.grn}/cancel`, { reason: 'cancel in a race with review' }), () => call(B, 'post', `/inventory/purchase-return/${pr._id}/review`, { note: 'race review chaos', lines: [{ lineId: idOf(l._id), scrap: 1 }] })]);
          candidates.push(['cancel kept vs dispatch', () => call(B, 'post', `/inventory/purchase-return/${pr._id}/cancel`, { reason: 'race cancel', disposition: 'kept' }), () => call(A, 'post', `/inventory/purchase-return/${pr._id}/goods-returned`, { dispatchDate: today })]);
          candidates.push(['review vs send', () => call(B, 'post', `/inventory/purchase-return/${pr._id}/review`, { note: 'race review chaos', lines: [{ lineId: idOf(l._id), retest: 1 }] }), () => call(A, 'post', `/inventory/purchase-return/${pr._id}/send-to-vendor`, { sendVia: 'manual' })]);
          candidates.push(['review keep vs po hold', () => call(B, 'post', `/inventory/purchase-return/${pr._id}/review`, { note: 'race review chaos', lines: [{ lineId: idOf(l._id), keep: 1 }] }), () => call(A, 'post', `/inventory/purchase-order/${pr.purchaseOrder}/hold`, { reason: 'race hold with review' })]);
        }
      }
      const dn = pick(await dns(['draft', 'sent', 'accepted', 'partially_settled']));
      if (dn) {
        candidates.push(['settle vs dispute', () => call(B, 'post', `/inventory/debit-note/${dn._id}/settle`, { settledAmount: r4(dn.totalAmount - (dn.settledAmount || 0)) || 1 }), () => call(A, 'post', `/inventory/debit-note/${dn._id}/dispute`, { reason: 'race dispute' })]);
        candidates.push(['settle vs cancel', () => call(B, 'post', `/inventory/debit-note/${dn._id}/settle`, { settledAmount: Math.max(1, r4((dn.totalAmount - (dn.settledAmount || 0)) / 2)) }), () => call(A, 'post', `/inventory/debit-note/${dn._id}/cancel`, { reason: 'race cancel' })]);
      }
      const rp = pick(await prs(['replacement_pending']));
      if (rp) {
        const po = await PurchaseOrder.findById(rp.purchaseOrder).lean();
        const idx = Math.max(0, po.items.findIndex((x) => String(x._id) === String(rp.items[0].poItemId)));
        candidates.push(['switch vs replacement GRN', () => call(B, 'post', `/inventory/purchase-return/${rp._id}/switch-to-debit-note`, { reason: 'race switch to debit note' }), async () => {
          const g = await call(A, 'post', '/inventory/grn', { purchaseOrder: po._id, receiptDate: today, items: [{ poItemIndex: idx, receivedQty: rp.items[0].returnQty, storageLocation: idOf(bins[0]), batchNumber: `RPL${step}` }] });
          if (!ok(g)) return g;
          await call(A, 'post', `/inventory/grn/${data(g)._id}/submit-qc`);
          return call(A, 'post', `/inventory/grn/${data(g)._id}/complete-qc`, { items: [{ itemIndex: 0, acceptedQty: rp.items[0].returnQty }] });
        }]);
      }
      const qr = pick(await quarantineRows());
      if (qr) {
        const holder = (await PurchaseReturn.find({ returnStatus: { $in: OPEN_PR }, dispatchDate: null, status: { $ne: 2 }, 'items.itemName': qr.itemName }).lean())[0];
        if (holder) {
          candidates.push(['release vs cancel kept', () => call(A, 'post', '/inventory/stock-transfers', { purpose: 'release_from_quarantine', fromLocation: idOf(qr.location), toLocation: idOf(bins[0]), reason: 'race release', items: [{ inventoryStock: idOf(qr._id), quantity: qr.quantity }] }).then((t) => (ok(t) ? call(A, 'post', `/inventory/stock-transfers/${data(t)._id}/submit`) : t)),
            () => call(B, 'post', `/inventory/purchase-return/${holder._id}/cancel`, { reason: 'race cancel', disposition: 'kept' })]);
          const hl = holder.items.find((x) => x.returnQty > 0);
          if (hl) candidates.push(['adjust quarantine vs review keep', async () => {
            const adj = await call(A, 'post', '/inventory/adjustments', { adjustmentType: 'write_off', reasonCode: 'damaged', reasonDescription: 'race', items: [{ itemType: qr.itemType, itemName: qr.itemName, inventoryStock: idOf(qr._id), location: idOf(qr.location), batchNumber: qr.batchNumber, unit: qr.unit, adjustmentQty: -Math.max(1, Math.floor(qr.quantity / 2)) }] });
            if (!ok(adj)) return adj;
            await call(A, 'post', `/inventory/adjustments/${data(adj)._id}/submit`);
            return call(A, 'post', `/inventory/adjustments/${data(adj)._id}/post`);
          }, () => call(B, 'post', `/inventory/purchase-return/${holder._id}/review`, { note: 'race keep chaos', lines: [{ lineId: idOf(hl._id), keep: hl.returnQty }] })]);
        }
      }
      const am = pick(await mrs(APPROVED_OPEN));
      if (am) {
        const i = between(0, am.items.length - 1);
        const l = am.items[i];
        const d = await call(A, 'post', '/inventory/material-issue', { issueDate: today, issuedTo: storeUser.id, materialRequisition: am._id, items: [{ itemType: l.itemType, itemModel: l.itemModel || undefined, item: l.item ? idOf(l.item) : undefined, itemName: l.itemName, issuedQty: 1, unit: l.unit, mrItemIndex: i }] });
        if (ok(d)) candidates.push(['issue vs mr close', () => call(A, 'post', `/inventory/material-issue/${data(d)._id}/issue`), () => call(A, 'post', `/inventory/material-requisition/${am._id}/close`, { reason: 'race close with issue' })]);
        if (ok(d)) candidates.push(['issue vs mr cancel', () => call(A, 'post', `/inventory/material-issue/${data(d)._id}/issue`), () => call(A, 'post', `/inventory/material-requisition/${am._id}/cancel`, { reason: 'race cancel with issue' })]);
      }
      const pq = pick(await grns(['pending_qc']));
      if (pq) {
        const po = await PurchaseOrder.findById(pq.purchaseOrder).lean();
        candidates.push(['complete-qc vs po cancel', () => call(A, 'post', `/inventory/grn/${pq._id}/complete-qc`, { items: pq.items.map((l, i) => ({ itemIndex: i, acceptedQty: l.receivedQty })) }), () => call(A, 'post', `/inventory/purchase-order/${po._id}/cancel`, { reason: 'race cancel with QC' })]);
        candidates.push(['complete-qc vs po revise', () => call(A, 'post', `/inventory/grn/${pq._id}/complete-qc`, { items: pq.items.map((l, i) => ({ itemIndex: i, acceptedQty: l.receivedQty })) }), () => call(A, 'post', `/inventory/purchase-order/${po._id}/revise`, { reason: 'race revise with QC complete' })]);
        candidates.push(['complete-qc vs short-close', () => call(A, 'post', `/inventory/grn/${pq._id}/complete-qc`, { items: pq.items.map((l, i) => ({ itemIndex: i, acceptedQty: l.receivedQty })) }), () => call(A, 'post', `/inventory/purchase-order/${po._id}/short-close`, { lines: [{ poItemId: idOf(po.items[0]._id), qty: Math.max(1, po.items[0].quantity - (po.items[0].receivedQty || 0) - (po.items[0].shortClosedQty || 0)) }], reason: 'race short close' })]);
      }
      const pm = pick(await mrs(['pending_approval', 'under_review']));
      if (pm) candidates.push(['review-lines vs reject', () => call(B, 'post', `/inventory/material-requisition/${pm._id}/review-lines`, { comment: 'race', lines: reviewLinesBody(pm) }), () => call(B, 'post', `/inventory/material-requisition/${pm._id}/reject`, { reason: 'race reject with review' })]);
      if (pm) candidates.push(['approve vs cancel', () => call(B, 'post', `/inventory/material-requisition/${pm._id}/approve`, { comment: 'race approve' }), () => call(A, 'post', `/inventory/material-requisition/${pm._id}/cancel`, { reason: 'race cancel' })]);
      const c = pick(candidates);
      if (!c) return 'skip';
      return race(c[0], c[1], c[2]);
    },
    // ------------------------------------------------ concurrency: procurement (MR review ↔ RFQ ↔ PO), same document
    async dupProcure() {
      const c = [];
      // before: run once, ahead of the race, when this pair is the one picked (e.g. the Create PO preview)
      const add = (name, f1, f2, before) => c.push([name, f1, f2, before]);
      // MR side
      const pendingMr = pick((await mrs(APPROVED_OPEN)).filter((m) => m.items.some((l) => lineReview.isSendPending(l))));
      if (pendingMr) {
        const lineIds = pendingMr.items.filter((l) => lineReview.isSendPending(l)).map((l) => idOf(l._id));
        add('sendForRfq x2', () => call(B, 'post', `/inventory/material-requisition/${pendingMr._id}/send-for-rfq`, { lineIds }), () => call(B, 'post', `/inventory/material-requisition/${pendingMr._id}/send-for-rfq`, { lineIds }));
      }
      const blockedMr = pick((await mrs(APPROVED_OPEN)).filter((m) => m.items.some((l) => lineReview.isBlocked(l))));
      if (blockedMr) {
        const lines = releaseBody(blockedMr).filter((l) => lineReview.isBlocked(blockedMr.items.find((x) => idOf(x._id) === l.lineId)));
        if (lines.length) add('releaseHold x2', () => call(B, 'post', `/inventory/material-requisition/${blockedMr._id}/review-lines`, { lines }), () => call(B, 'post', `/inventory/material-requisition/${blockedMr._id}/review-lines`, { lines }));
      }
      const rejMr = pick((await mrs(APPROVED_OPEN)).filter((m) => m.items.some((l) => lineReview.isRejectedOpen(l))));
      if (rejMr) {
        const l = rejMr.items.find((x) => lineReview.isRejectedOpen(x));
        add('resolveRejected x2', () => call(A, 'post', `/inventory/material-requisition/${rejMr._id}/rejected-lines`, { lines: [{ lineId: idOf(l._id), action: 'resubmit', quantity: l.quantity }] }), () => call(A, 'post', `/inventory/material-requisition/${rejMr._id}/rejected-lines`, { lines: [{ lineId: idOf(l._id), action: 'accept' }] }));
      }
      const pm = pick(await mrs(['pending_approval', 'under_review']));
      if (pm) add('mrApprove x2', () => call(B, 'post', `/inventory/material-requisition/${pm._id}/approve`, { comment: 'double approve' }), () => call(B, 'post', `/inventory/material-requisition/${pm._id}/review-lines`, { lines: pm.items.map((l) => ({ lineId: idOf(l._id), decision: 'approved' })) }));
      // MR ↔ RFQ / PO on the same lines
      const target = pick(await buyable());
      if (target) {
        const { body } = rfqBodyFor(target, { full: true });
        const lineIds = body.items.map((x) => x.mrItemId);
        const mrId = idOf(target.mr._id);
        const group = typeGroup(body.items[0].itemType);
        add('sendBack vs rfqCreate', () => call(A, 'post', `/inventory/material-requisition/${mrId}/send-back`, { lineIds, reason: 'race with the RFQ' }), () => call(A, 'post', '/inventory/rfq', body));
        add('undoSend vs rfqCreate', () => call(B, 'post', `/inventory/material-requisition/${mrId}/undo-send`, { lineIds }), () => call(A, 'post', '/inventory/rfq', body));
        add('mrCancel vs rfqCreate', () => call(A, 'post', `/inventory/material-requisition/${mrId}/cancel`, { reason: 'race cancel with RFQ' }), () => call(A, 'post', '/inventory/rfq', body));
        add('rfqCreateFull x2', () => call(A, 'post', '/inventory/rfq', body), () => call(A, 'post', '/inventory/rfq', body));
        // Create PO: the draft is shown first (before the race); then its Confirm, with the preview's fingerprint, races
        const poFromMrBody = { materialRequisition: mrId, itemType: group };
        let shownFingerprint = null;
        const showPoDraft = async () => {
          const shown = await call(A, 'post', PO_FROM_MR_PREVIEW, poFromMrBody);
          shownFingerprint = ok(shown) ? data(shown).fingerprint : null;
        };
        const confirmPoDraft = () => call(A, 'post', PO_FROM_MR, { ...poFromMrBody, expected: shownFingerprint });
        add('poFromMr x2', confirmPoDraft, confirmPoDraft, showPoDraft);
        add('sendBack vs poFromMr', () => call(A, 'post', `/inventory/material-requisition/${mrId}/send-back`, { lineIds, reason: 'race with the PO' }), confirmPoDraft, showPoDraft);
        const direct = { supplier: idOf(supplierFor(group)), materialRequisition: mrId, expectedDeliveryDate: day(4), items: body.items.map((x) => ({ ...x, rate: 9.5, mrItemId: undefined })) };
        add('poDirectFull x2', () => call(A, 'post', '/inventory/purchase-order', direct), () => call(A, 'post', '/inventory/purchase-order', direct));
        add('undoSend vs poDirectFull', () => call(B, 'post', `/inventory/material-requisition/${mrId}/undo-send`, { lineIds }), () => call(A, 'post', '/inventory/purchase-order', direct));
        add('mrClose vs poDirect', () => call(A, 'post', `/inventory/material-requisition/${mrId}/close`, { reason: 'race close with PO' }), () => call(A, 'post', '/inventory/purchase-order', direct));
      }
      const sentMr = pick((await mrs(APPROVED_OPEN)).filter((m) => sentLines(m).length));
      if (sentMr) {
        const lineIds = sentLines(sentMr).map((l) => idOf(l._id));
        add('sendBack x2', () => call(A, 'post', `/inventory/material-requisition/${sentMr._id}/send-back`, { lineIds, reason: 'double send back' }), () => call(A, 'post', `/inventory/material-requisition/${sentMr._id}/send-back`, { lineIds, reason: 'double send back' }));
        add('undoSend x2', () => call(B, 'post', `/inventory/material-requisition/${sentMr._id}/undo-send`, { lineIds }), () => call(B, 'post', `/inventory/material-requisition/${sentMr._id}/undo-send`, { lineIds }));
        add('sendBack vs undoSend', () => call(A, 'post', `/inventory/material-requisition/${sentMr._id}/send-back`, { lineIds, reason: 'race with undo send' }), () => call(B, 'post', `/inventory/material-requisition/${sentMr._id}/undo-send`, { lineIds }));
      }
      // RFQ side
      const open = pick(await rfqs(['sent', 'partially_received']));
      if (open) {
        const on = new Set((open.suppliers || []).map((s) => idOf(s.supplier)));
        const extra = suppliers.find((s) => !on.has(idOf(s)) && sells(s, typeGroup(open.items[0]?.itemType)));
        if (extra) add('addSupplier x2', () => call(A, 'post', `/inventory/rfq/${open._id}/suppliers`, { supplierIds: [idOf(extra)], sendVia: 'manual' }), () => call(A, 'post', `/inventory/rfq/${open._id}/suppliers`, { supplierIds: [idOf(extra)], sendVia: 'manual' }));
        const entry = (open.suppliers || []).find((e) => e.responseStatus === 'pending');
        const quoteBody = (e) => ({ supplier: idOf(e.supplier), validUntil: day(30), items: open.items.map((l, i) => ({ rfqItemIndex: i, itemName: l.itemName, quotedQty: l.quantity, unit: l.unit, rate: 9, gstPercent: 0 })) });
        if (entry && open.suppliers.filter((e) => e.responseStatus !== 'withdrawn').length > 1) add('withdraw vs quote', () => call(A, 'post', `/inventory/rfq/${open._id}/suppliers/${entry._id}/withdraw`, { reason: 'race', notifySupplier: false }), () => call(A, 'post', `/inventory/rfq/${open._id}/quote`, quoteBody(entry)));
        if (entry) add('quote vs rfqCancel', () => call(A, 'post', `/inventory/rfq/${open._id}/quote`, quoteBody(entry)), () => call(A, 'post', `/inventory/rfq/${open._id}/cancel`, { reason: 'race cancel with quote' }));
      }
      // Quotation Review: two sends at once, a send racing a new quote
      const quotedOpen = pick(await rfqs(['partially_received', 'all_received'], { quotationReviewLock: null, 'awards.0': { $exists: false } }));
      if (quotedOpen) {
        add('sendForReview x2', () => call(A, 'post', `/inventory/rfq/${quotedOpen._id}/send-for-review`), () => call(A, 'post', `/inventory/rfq/${quotedOpen._id}/send-for-review`));
        const pendingEntry = (quotedOpen.suppliers || []).find((e) => e.responseStatus === 'pending');
        if (pendingEntry) add('sendForReview vs quote', () => call(A, 'post', `/inventory/rfq/${quotedOpen._id}/send-for-review`), () => call(A, 'post', `/inventory/rfq/${quotedOpen._id}/quote`, { supplier: idOf(pendingEntry.supplier), validUntil: day(30), items: quotedOpen.items.map((l, i) => ({ rfqItemIndex: i, itemName: l.itemName, quotedQty: l.quantity, unit: l.unit, rate: 8, gstPercent: 0 })) }));
      }
      // The reviewer's decision, raced (two reviewers; send back / cancel / the RFQ's quotes at the same moment)
      const pendingCs = pick(await css(['pending_review']));
      if (pendingCs) {
        const quoted = await VendorRFQ.findById(pendingCs.vendorRFQ).lean();
        const qid = idOf((quoted?.suppliers || []).map((e) => e.quoteId).find(Boolean));
        if (quoted && qid !== 'undefined') {
          add('selectQuote x2', () => call(V, 'post', csPath(pendingCs, 'select'), { quoteId: qid, selectionReason: 'race one' }), () => call(V2, 'post', csPath(pendingCs, 'select'), { quoteId: qid, selectionReason: 'race two' }));
          add('selectQuote vs rfqCancel', () => call(V, 'post', csPath(pendingCs, 'select'), { quoteId: qid, selectionReason: 'race' }), () => call(A, 'post', `/inventory/rfq/${quoted._id}/cancel`, { reason: 'race cancel' }));
          add('csSendBack vs select', () => call(V, 'post', csPath(pendingCs, 'send-back'), { remark: 'race with the selection' }), () => call(V2, 'post', csPath(pendingCs, 'select'), { quoteId: qid, selectionReason: 'race' }));
          const pendingEntry = (quoted.suppliers || []).find((e) => e.responseStatus === 'pending');
          if (pendingEntry) add('selectQuote vs quote', () => call(V, 'post', csPath(pendingCs, 'select'), { quoteId: qid, selectionReason: 'race' }), () => call(A, 'post', `/inventory/rfq/${quoted._id}/quote`, { supplier: idOf(pendingEntry.supplier), validUntil: day(30), items: quoted.items.map((l, i) => ({ rfqItemIndex: i, itemName: l.itemName, quotedQty: l.quantity, unit: l.unit, rate: 8, gstPercent: 0 })) }));
        }
      }
      const selectedCs = pick(await css(['selected']));
      if (selectedCs) {
        const closedId = selectedCs.vendorRFQ;
        add('generatePo x2', () => call(V, 'post', csPath(selectedCs, 'send-for-po')), () => call(V2, 'post', csPath(selectedCs, 'send-for-po')));
        add('undoSelection vs generatePo', () => call(V, 'post', csPath(selectedCs, 'undo-selection'), { reason: 'race with send for PO' }), () => call(V2, 'post', csPath(selectedCs, 'send-for-po')));
        add('undoSelection x2', () => call(V, 'post', csPath(selectedCs, 'undo-selection'), { reason: 'double undo' }), () => call(V2, 'post', csPath(selectedCs, 'undo-selection'), { reason: 'double undo' }));
        add('rfqCancel vs generatePo', () => call(A, 'post', `/inventory/rfq/${closedId}/cancel`, { reason: 'race cancel' }), () => call(V, 'post', csPath(selectedCs, 'send-for-po')));
        add('csCancel vs generatePo', () => call(V, 'post', csPath(selectedCs, 'cancel'), { reason: 'race cancel review' }), () => call(V2, 'post', csPath(selectedCs, 'send-for-po')));
      }
      const cancelledRfqPo = pick(await pos(['cancelled'], { linkedRfq: { $ne: null } }));
      const fbCs = cancelledRfqPo ? await csOfRfq(cancelledRfqPo.linkedRfq) : null;
      if (cancelledRfqPo && fbCs) {
        const fb = await call(V, 'get', `/inventory/quotation-review/${fbCs._id}/fallback-options?purchaseOrderId=${cancelledRfqPo._id}`);
        const option = ((ok(fb) && data(fb)?.options) || []).find((o) => !o.expired);
        if (option) add('dropAward vs reaward', () => call(V, 'post', csPath(fbCs, 'drop-award'), { purchaseOrderId: idOf(cancelledRfqPo._id), reason: 'race drop' }), () => call(V2, 'post', csPath(fbCs, 'reaward'), { purchaseOrderId: idOf(cancelledRfqPo._id), quoteId: idOf(option.quoteId), reason: 'race reaward' }));
        if (cancelledRfqPo.poNumber) add('poAmend x2', () => call(A, 'post', `/inventory/purchase-order/${cancelledRfqPo._id}/amend`), () => call(A, 'post', `/inventory/purchase-order/${cancelledRfqPo._id}/amend`));
        if (cancelledRfqPo.poNumber) add('amend vs dropAward', () => call(A, 'post', `/inventory/purchase-order/${cancelledRfqPo._id}/amend`), () => call(V, 'post', csPath(fbCs, 'drop-award'), { purchaseOrderId: idOf(cancelledRfqPo._id), reason: 'race drop with amend' }));
      }
      // PO side
      const draft = pick(await pos(['draft'], { 'hold.active': { $ne: true } }));
      if (draft) {
        add('poSubmit x2', () => call(A, 'post', `/inventory/purchase-order/${draft._id}/submit`), () => call(A, 'post', `/inventory/purchase-order/${draft._id}/submit`));
        add('poSendDraft x2', () => sendPo(draft._id), () => sendPo(draft._id));
        add('poDelete vs poSubmit', () => call(A, 'delete', `/inventory/purchase-order/${draft._id}`, { reason: 'race delete' }), () => call(A, 'post', `/inventory/purchase-order/${draft._id}/submit`));
        add('poEdit vs poSend', () => call(A, 'put', `/inventory/purchase-order/${draft._id}`, { items: draft.items.map((l) => poLineBody(l, Math.max(1, Math.floor(l.quantity * 0.8)))), __v: draft.__v }), () => sendPo(draft._id));
        add('poCancel vs poSend', () => call(A, 'post', `/inventory/purchase-order/${draft._id}/cancel`, { reason: 'race cancel with send' }), () => sendPo(draft._id));
        const draftCs = draft.linkedRfq ? await csOfRfq(draft.linkedRfq) : null;
        if (draftCs) add('poDelete vs undoSelection', () => call(A, 'delete', `/inventory/purchase-order/${draft._id}`, { reason: 'race delete' }), () => call(V, 'post', csPath(draftCs, 'undo-selection'), { reason: 'race undo with delete' }));
        if (draftCs) add('poEditDown vs generatePo', () => call(A, 'put', `/inventory/purchase-order/${draft._id}`, { items: draft.items.slice(draft.items.length > 1 ? 1 : 0).map((l) => poLineBody(l, Math.max(1, Math.floor(l.quantity * 0.5)))), __v: draft.__v }), () => call(V, 'post', csPath(draftCs, 'send-for-po')));
        add('poHold vs poSubmit', () => call(A, 'post', `/inventory/purchase-order/${draft._id}/hold`, { reason: 'client payment pending' }), () => call(A, 'post', `/inventory/purchase-order/${draft._id}/submit`));
      }
      const sentPo = pick(await pos(['sent_to_vendor', 'partially_received'], { linkedRfq: { $ne: null } }));
      if (sentPo) {
        const sentCs = await csOfRfq(sentPo.linkedRfq);
        if (sentCs) add('poCancel vs rfqUndo', () => call(A, 'post', `/inventory/purchase-order/${sentPo._id}/cancel`, { reason: 'race cancel' }), () => call(V, 'post', csPath(sentCs, 'undo-selection'), { reason: 'race undo with cancel' }));
        add('poShortClose vs poCancel', () => call(A, 'post', `/inventory/purchase-order/${sentPo._id}/short-close`, { lines: [{ poItemId: idOf(sentPo.items[0]._id), qty: 1 }], reason: 'race short close' }), () => call(A, 'post', `/inventory/purchase-order/${sentPo._id}/cancel`, { reason: 'race cancel with short close' }));
      }
      // Order increase
      const world = pick(orderWorlds);
      if (world) {
        // The order grows first; then the same increase is created twice at once (one MR at most)
        world.qty += 1000;
        await call(A, 'patch', `/order-received/${idOf(world.order)}`, { totalQuantity: world.qty });
        // As the SOB page does: both clicks send what the page showed (a stale second click is refused)
        const shown = data(await call(A, 'get', `/inventory/material-requisition/order-increase/${idOf(world.sob)}`)) || {};
        const expected = { expected: { mode: shown.mode, to: shown.to, extraSheets: shown.extraSheets } };
        add('orderIncrease x2', () => call(A, 'post', `/inventory/material-requisition/order-increase/${idOf(world.sob)}`, expected), () => call(A, 'post', `/inventory/material-requisition/order-increase/${idOf(world.sob)}`, expected));
        if (world.qty > world.base) add('orderUndo x2', () => call(A, 'post', `/inventory/material-requisition/order-increase/${idOf(world.sob)}/undo`), () => call(A, 'post', `/inventory/material-requisition/order-increase/${idOf(world.sob)}/undo`));
      }
      const pc = pick(c);
      if (!pc) return 'skip';
      if (pc[3]) await pc[3]();
      return race(pc[0], pc[1], pc[2]);
    },
  };

  // ---------------------------------------------------------------------------------------------- invariants
  const seenResumeEvents = new Set();
  /** The procurement chain: MR line covers, RFQ awards ↔ POs, PO numbers */
  const checkProcurement = async (allMrs, allPos) => {
    const decided = allMrs.filter((m) => m.approvedAt && ['approved', 'partially_fulfilled', 'closed'].includes(m.mrStatus));
    const plans = decided.length ? await mrService.getRfqPlans(decided) : new Map();
    decided.forEach((mr) => {
      const plan = plans.get(String(mr._id));
      (mr.items || []).forEach((l, i) => {
        const p = plan?.items?.[i];
        if (!p) return;
        const rfqQty = Number(p.rfqQty) || 0;
        const onOrder = Number(p.onOrder) || 0;
        const poQty = Number(l.poQty) || 0;
        // What is in RFQs + still on order never exceeds what the approver allowed (less what re-orders cover)
        const cap = Math.max(0, lineReview.allowedQty(l) - (Number(p.replacedQty) || 0));
        if (rfqQty + onOrder > cap + 1e-4) violate('coverOverApproved', `${mr.requisitionNo}|${i}`, { mrStatus: mr.mrStatus, item: l.itemName, quantity: l.quantity, decision: l.review?.decision, approvedQty: l.review?.approvedQty, replacedQty: p.replacedQty, rfqQty, onOrder, poQty, receivedQty: p.receivedQty, issuedQty: l.issuedQty, isAdvance: plan.summary?.isAdvancePurchase });
        // A line on hold / waiting for review / rejected / not sent for RFQ is in no RFQ and on no PO
        const why = lineReview.isBlocked(l) ? `blocked(${lineReview.decisionOf(l)})` : lineReview.decisionOf(l) === 'rejected' ? 'rejected' : lineReview.isSendPending(l) ? 'sendPending' : null;
        if (why && (rfqQty > EPS || poQty > EPS)) violate('blockedLineBought', `${mr.requisitionNo}|${i}|${why}`, { item: l.itemName, why, rfqQty, poQty, review: l.review, rfqSendPending: l.rfqSendPending });
        if (rfqQty < -EPS || onOrder < -EPS || (Number(p.toRfq) || 0) < -EPS) violate('negativePlan', `${mr.requisitionNo}|${i}`, { rfqQty, onOrder, toRfq: p.toRfq });
      });
    });
    // MRs a live PO / open RFQ serves are not cancelled
    const mrById = new Map(allMrs.map((m) => [String(m._id), m]));
    const mrIdsOf = (doc) => [...new Set([doc.materialRequisition, ...(doc.materialRequisitions || []), ...(doc.items || []).flatMap((l) => (l.sources || []).map((s) => s.materialRequisition))].filter(Boolean).map(String))];
    const livePos = allPos.filter((p) => p.poStatus !== 'cancelled');
    livePos.forEach((po) => mrIdsOf(po).forEach((id) => {
      if (mrById.get(id)?.mrStatus === 'cancelled') violate('liveDocOnCancelledMr', `PO ${po.poNumber || po._id}|${mrById.get(id).requisitionNo}`, { poStatus: po.poStatus });
    }));
    const allRfqs = await VendorRFQ.find({ status: { $ne: 2 } }).lean();
    allRfqs.filter((r) => OPEN_RFQ.includes(r.rfqStatus)).forEach((r) => mrIdsOf(r).forEach((id) => {
      if (mrById.get(id)?.mrStatus === 'cancelled') violate('liveDocOnCancelledMr', `RFQ ${r.rfqNumber}|${mrById.get(id).requisitionNo}`, { rfqStatus: r.rfqStatus });
    }));
    // PO numbers unique
    const seen = new Map();
    allPos.filter((p) => p.poNumber).forEach((p) => {
      if (seen.has(p.poNumber)) violate('duplicatePoNumber', p.poNumber, { a: seen.get(p.poNumber), b: String(p._id) });
      seen.set(p.poNumber, String(p._id));
    });
    // RFQ awards ↔ POs
    const poById = new Map(allPos.map((p) => [String(p._id), p]));
    const deleted = new Set((await PurchaseOrder.find({ status: { $ne: 1 } }).select('_id').lean()).map((p) => String(p._id)));
    allRfqs.forEach((r) => {
      const awards = r.awards || [];
      (r.items || []).forEach((it, i) => {
        const total = awards.filter((a) => a.rfqItemIndex === i).reduce((t, a) => t + (Number(a.quantity) || 0), 0);
        if (total > (Number(it.quantity) || 0) + 1e-4) violate('awardOverRfqLine', `${r.rfqNumber}|${i}`, { rfqStatus: r.rfqStatus, quantity: it.quantity, awards: awards.filter((a) => a.rfqItemIndex === i).map((a) => ({ q: a.quantity, po: a.purchaseOrder && String(a.purchaseOrder), releasedFrom: a.releasedFrom && String(a.releasedFrom) })) });
      });
      awards.forEach((a) => {
        if (!a.purchaseOrder) return;
        const po = poById.get(String(a.purchaseOrder));
        if (!po || po.poStatus === 'cancelled' || deleted.has(String(a.purchaseOrder))) violate('awardOnDeadPo', `${r.rfqNumber}|${a.rfqItemIndex}`, { po: String(a.purchaseOrder), poStatus: po?.poStatus || (deleted.has(String(a.purchaseOrder)) ? 'deleted' : 'missing'), rfqStatus: r.rfqStatus });
      });
      if (r.rfqStatus === 'po_generated' && (!awards.length || awards.some((a) => !a.purchaseOrder))) violate('rfqStatusStuck', `${r.rfqNumber}|po_generated`, { awards: awards.map((a) => ({ q: a.quantity, po: !!a.purchaseOrder, releasedFrom: !!a.releasedFrom })) });
      // Closed with no award = released (its only award's PO was cancelled, vendorRFQ isReleased): valid, as long as
      // it can still move on (another supplier chosen, or cancelled); stuck only when cancel would be refused
      if (r.rfqStatus === 'closed' && !awards.length && (r.purchaseOrderGenerated || (r.purchaseOrders || []).length)) violate('rfqStatusStuck', `${r.rfqNumber}|closed-no-award`, { purchaseOrders: (r.purchaseOrders || []).length, purchaseOrderGenerated: !!r.purchaseOrderGenerated });
    });
    // Quotation Review: the RFQ lock is held by exactly its live CS pending review / selected; the CS status follows the
    // RFQ's awards; an award exists only through a CS (the review is on from the first step); POs from an RFQ name it
    const allCs = await QuotationReview.find({}).lean();
    const liveCsOf = new Map();
    allCs.filter((c) => c.openFor).forEach((c) => {
      if (liveCsOf.has(String(c.openFor))) violate('twoLiveCs', String(c.rfqNumber), { a: liveCsOf.get(String(c.openFor)).csNumber, b: c.csNumber });
      liveCsOf.set(String(c.openFor), c);
      if (c.status === 'cancelled') violate('cancelledCsStillOpen', c.csNumber, {});
    });
    const { deriveStatus } = require('../../modules/inventory/services/quotationReview.service');
    allRfqs.forEach((r) => {
      const cs = liveCsOf.get(String(r._id));
      const shouldLock = cs && ['pending_review', 'selected'].includes(cs.status) ? String(cs._id) : null;
      const lock = r.quotationReviewLock ? String(r.quotationReviewLock) : null;
      if (r.rfqStatus !== 'cancelled' && lock !== shouldLock) violate('rfqLockMismatch', `${r.rfqNumber}|${cs?.status || 'no CS'}`, { lock, cs: cs && { csNumber: cs.csNumber, status: cs.status } });
      if (r.rfqStatus === 'cancelled' && cs && ['pending_review', 'selected'].includes(cs.status)) violate('cancelledRfqInReview', `${r.rfqNumber}|${cs.status}`, {});
      if ((r.awards || []).length && r.rfqStatus !== 'cancelled' && !(cs && ['selected', 'sent_for_po'].includes(cs.status))) violate('awardWithoutCs', `${r.rfqNumber}|${cs?.status || 'no CS'}`, { awards: r.awards.length });
      if (cs && ['selected', 'sent_for_po', 'pending_review'].includes(cs.status) && r.rfqStatus !== 'cancelled') {
        const want = deriveStatus(r);
        if (want && want !== cs.status) violate('csStatusOffRfq', `${cs.csNumber}|${cs.status}->${want}`, { rfqStatus: r.rfqStatus, awards: (r.awards || []).map((a) => ({ q: a.quantity, po: !!a.purchaseOrder, releasedFrom: !!a.releasedFrom })) });
      }
    });
    livePos.filter((po) => po.linkedRfq && !po.quotationReview).forEach((po) => violate('rfqPoWithoutCs', po.poNumber || String(po._id), { poStatus: po.poStatus }));
    // Every live PO line made from an RFQ is that RFQ's award: same supplier, award quantity = line quantity less closed short
    const rfqById = new Map(allRfqs.map((r) => [String(r._id), r]));
    // A debit note / scrapped return closes a PO line short without touching the old RFQ (user decision 2026-10-20:
    // the re-order MR covers it): that part stays in the award. Only a plain short close takes it off the award.
    const rfqPoIds = livePos.filter((po) => po.linkedRfq).map((po) => po._id);
    const debitedByLine = new Map();
    (rfqPoIds.length ? await PurchaseReturn.find({ purchaseOrder: { $in: rfqPoIds }, status: { $ne: 2 } }).lean() : []).forEach((pr) => (pr.items || []).forEach((it) => {
      const k = String(it.poItemId);
      debitedByLine.set(k, (debitedByLine.get(k) || 0) + (Number(it.shortClosedQty) || 0) + (Number(it.scrapClosedQty) || 0));
    }));
    livePos.filter((po) => po.linkedRfq).forEach((po) => {
      const r = rfqById.get(String(po.linkedRfq));
      if (!r) { violate('poOnMissingRfq', po.poNumber || String(po._id), {}); return; }
      (po.items || []).forEach((l, i) => {
        const idx = l.rfqItemId ? (r.items || []).findIndex((it) => String(it._id) === String(l.rfqItemId)) : -1;
        if (idx === -1) { violate('poLineWithoutRfqLine', `${po.poNumber || po._id}|${i}`, { rfq: r.rfqNumber, rfqItemId: l.rfqItemId && String(l.rfqItemId) }); return; }
        const mine = (r.awards || []).filter((a) => a.rfqItemIndex === idx && String(a.purchaseOrder) === String(po._id));
        const awarded = mine.reduce((t, a) => t + (Number(a.quantity) || 0), 0);
        const debited = debitedByLine.get(String(l._id)) || 0;
        const expected = Math.max(0, (Number(l.quantity) || 0) - Math.max(0, (Number(l.shortClosedQty) || 0) - debited));
        if (Math.abs(awarded - expected) > 1e-4) violate('awardPoMismatch', `${po.poNumber || po._id}|${i}`, { rfq: r.rfqNumber, rfqStatus: r.rfqStatus, poStatus: po.poStatus, revision: po.revision, quantity: l.quantity, shortClosedQty: l.shortClosedQty, debited, receivedQty: l.receivedQty, awarded, awards: (r.awards || []).filter((a) => a.rfqItemIndex === idx).map((a) => ({ q: a.quantity, po: a.purchaseOrder && String(a.purchaseOrder), releasedFrom: a.releasedFrom && String(a.releasedFrom) })) });
        if (mine.some((a) => String(a.supplier) !== String(po.supplier))) violate('awardSupplierMismatch', `${po.poNumber || po._id}|${i}`, { rfq: r.rfqNumber });
      });
    });
  };

  const checkAll = async () => {
    try {
      await expectConsistent(`seed ${seed} step ${step}`);
    } catch (e) {
      const msg = String(e.message).replace(/\u001b\[[0-9;]*m/g, '');
      const sig = (msg.match(/"(po|mr|item)": "([^"]+)"/) || [])[0] || msg.split('\n').slice(0, 6).join(' ').replace(/seed \d+ step \d+/g, '');
      violate('expectConsistent', sig.replace(/seed \d+ step \d+/g, ''), msg.split('\n').slice(0, 40).join('\n'));
    }
    const rows = await InventoryStock.find({ status: 1 }).lean();
    rows.forEach((r) => {
      if (r.quantity < -EPS || (r.reservedQty || 0) < -EPS || (r.availableQty || 0) < -EPS) violate('negativeStock', `${r.itemName}|${r.batchNumber}`, { quantity: r.quantity, reservedQty: r.reservedQty, availableQty: r.availableQty });
      if ((r.reservedQty || 0) > r.quantity + EPS) violate('reservedOverOnHand', `${r.itemName}|${r.batchNumber}|${r.location}`, { quantity: r.quantity, reservedQty: r.reservedQty });
    });
    // Quarantine holds what the open returns hold
    const qLocs = new Set((await InventoryLocation.find({ locationType: 'quarantine' }).select('_id').lean()).map((l) => String(l._id)));
    const qty = new Map();
    rows.filter((r) => qLocs.has(String(r.location))).forEach((r) => {
      const k = `${String(r.itemName).toLowerCase()}|${r.batchNumber || ''}`;
      qty.set(k, (qty.get(k) || 0) + r.quantity);
    });
    const allPrs = await PurchaseReturn.find({ status: { $ne: 2 } }).lean();
    const grnCache = new Map();
    const held = new Map();
    for (const pr of allPrs) {
      if (pr.returnStatus === 'cancelled' || pr.dispatchDate) continue; // eslint-disable-line no-continue
      if (!grnCache.has(String(pr.grn))) grnCache.set(String(pr.grn), await GRN.findById(pr.grn).lean()); // eslint-disable-line no-await-in-loop
      const g = grnCache.get(String(pr.grn));
      (pr.items || []).forEach((l) => {
        const gl = (g?.items || []).find((x) => l.grnItemId && String(x._id) === String(l.grnItemId)) || (g?.items || [])[l.grnItemIndex];
        // The GRN line's quarantine row: "QC-<GRN no>" since 2026-10-29 (older GRNs: the supplier lot)
        const k = `${String(l.itemName).toLowerCase()}|${quarantineBatchOf(gl) || ''}`;
        held.set(k, (held.get(k) || 0) + (l.returnQty || 0) + (l.retestQty || 0));
      });
    }
    held.forEach((h, k) => { if (h > (qty.get(k) || 0) + EPS) violate('quarantineBelowHeld', k, { held: r4(h), inQuarantine: r4(qty.get(k) || 0) }); });
    // Return lines: conservation, stuck states
    for (const pr of allPrs) {
      (pr.items || []).forEach((l, i) => {
        const parts = r4((l.returnQty || 0) + (l.keptQty || 0) + (l.retestQty || 0) + (l.scrappedQty || 0));
        if (Math.abs(parts - r4(l.rejectedQty)) > EPS && pr.returnStatus !== 'cancelled') violate('returnLineNotConserved', `${pr.returnNumber}|${i}`, { status: pr.returnStatus, rejectedQty: l.rejectedQty, returnQty: l.returnQty, keptQty: l.keptQty, retestQty: l.retestQty, scrappedQty: l.scrappedQty });
        ['returnQty', 'keptQty', 'retestQty', 'scrappedQty', 'replacedQty', 'shortClosedQty'].forEach((f) => { if ((l[f] || 0) < -EPS) violate('negativeReturnQty', `${pr.returnNumber}|${f}`, { [f]: l[f] }); });
        if ((l.retestQty || 0) > EPS && !['draft', 'submitted'].includes(pr.returnStatus)) violate('stuckRetest', `${pr.returnNumber}`, { status: pr.returnStatus, retestQty: l.retestQty });
      });
      if (OPEN_PR.includes(pr.returnStatus) && (pr.items || []).every((l) => (l.returnQty || 0) <= EPS && (l.retestQty || 0) <= EPS)) violate('stuckEmptyReturn', pr.returnNumber, { status: pr.returnStatus, items: pr.items.map((l) => ({ returnQty: l.returnQty, keptQty: l.keptQty, scrappedQty: l.scrappedQty })) });
      if (pr.returnStatus === 'replacement_received') {
        // eslint-disable-next-line no-await-in-loop
        const po = await PurchaseOrder.findById(pr.purchaseOrder).lean();
        (pr.items || []).forEach((l) => {
          if ((l.replacedQty || 0) + EPS < (l.returnQty || 0)) {
            const pl = (po?.items || []).find((x) => String(x._id) === String(l.poItemId));
            const full = pl && (pl.receivedQty || 0) + (pl.shortClosedQty || 0) >= (pl.quantity || 0) - EPS;
            if (!full) violate('replacementReceivedShort', pr.returnNumber, { replacedQty: l.replacedQty, returnQty: l.returnQty, poLine: pl && { quantity: pl.quantity, receivedQty: pl.receivedQty, shortClosedQty: pl.shortClosedQty } });
          }
        });
      }
    }
    // GRN retest flag with no open retest
    const retestGrns = await GRN.find({ status: 1, retestPending: true }).lean();
    retestGrns.forEach((g) => {
      if (!allPrs.some((pr) => String(pr.grn) === String(g._id) && pr.returnStatus !== 'cancelled' && (pr.items || []).some((l) => (l.retestQty || 0) > 0))) violate('stuckGrnRetestFlag', g.grnNumber, { grnStatus: g.grnStatus });
    });
    // Debit notes
    const allDns = await DebitNote.find({ status: { $ne: 2 } }).lean();
    allDns.forEach((d) => {
      if ((d.settledAmount || 0) > (d.totalAmount || 0) + 0.01) violate('dnOverSettled', String(d.debitNoteNumber || d._id), { settledAmount: d.settledAmount, totalAmount: d.totalAmount, status: d.debitNoteStatus });
      if (d.debitNoteStatus === 'disputed' && (d.settledAmount || 0) > 0) violate('dnDisputedWithMoney', String(d.debitNoteNumber || d._id), { settledAmount: d.settledAmount });
      if ((d.totalAmount || 0) < -EPS || (d.settledAmount || 0) < -EPS) violate('dnNegative', String(d._id), { totalAmount: d.totalAmount, settledAmount: d.settledAmount });
    });
    // PO lines: received within tolerance; hold on a finished PO
    const allPos = await PurchaseOrder.find({ status: 1 }).lean();
    allPos.forEach((po) => {
      (po.items || []).forEach((l, i) => {
        if ((l.receivedQty || 0) > (l.quantity || 0) * (1 + TOLERANCE / 100) + EPS) violate('poOverReceived', `${po.poNumber}|${i}`, { quantity: l.quantity, receivedQty: l.receivedQty, shortClosedQty: l.shortClosedQty, poStatus: po.poStatus });
        ['receivedQty', 'shortClosedQty', 'quantity'].forEach((f) => { if ((l[f] || 0) < -EPS) violate('negativePoQty', `${po.poNumber}|${f}`, { [f]: l[f] }); });
        if ((l.shortClosedQty || 0) > (l.quantity || 0) + EPS) violate('poShortClosedOverOrdered', `${po.poNumber}|${i}`, { quantity: l.quantity, shortClosedQty: l.shortClosedQty });
      });
      if (po.hold?.active && ['closed', 'received', 'cancelled'].includes(po.poStatus)) violate('heldTerminalPo', po.poNumber, { poStatus: po.poStatus, hold: po.hold });
      if (po.poStatus !== 'draft' && po.poStatus !== 'cancelled' && !po.poNumber) violate('submittedPoWithoutNumber', String(po._id), { poStatus: po.poStatus });
    });
    const resumed = await OutboxEvent.find({ type: 'po.holdNotice', 'payload.kind': 'resumed' }).lean();
    for (const ev of resumed) {
      if (seenResumeEvents.has(String(ev._id))) continue; // eslint-disable-line no-continue
      seenResumeEvents.add(String(ev._id));
      const po = allPos.find((p) => String(p._id) === String(ev.payload?.poId));
      // A "resumed" notice queued before the order was cancelled is in order (resume came first); the sender skips it
      // anyway once the PO is finished. Only a notice queued AFTER the order finished is a defect.
      const finishedAt = po?.cancelledAt || po?.updatedAt;
      const queuedBefore = po?.poStatus === 'cancelled' && po.cancelledAt && ev.createdAt && new Date(ev.createdAt) <= new Date(po.cancelledAt);
      if (po && ['closed', 'received', 'cancelled'].includes(po.poStatus) && !queuedBefore && finishedAt) violate('resumeNoticeOnFinishedPo', po.poNumber, { poStatus: po.poStatus });
    }
    // MR lines: issued within what is allowed
    const allMrs = await MaterialRequisition.find({ status: 1 }).lean();
    allMrs.forEach((mr) => {
      (mr.items || []).forEach((l, i) => {
        const allowed = lineReview.allowedQty(l);
        if ((l.issuedQty || 0) > allowed + EPS) violate('mrOverIssued', `${mr.requisitionNo}|${i}`, { mrStatus: mr.mrStatus, quantity: l.quantity, approvedQty: l.review?.approvedQty, decision: l.review?.decision, issuedQty: l.issuedQty });
        ['issuedQty', 'poQty', 'quantity'].forEach((f) => { if ((l[f] || 0) < -EPS) violate('negativeMrQty', `${mr.requisitionNo}|${f}`, { [f]: l[f] }); });
      });
    });
    // Material issues: returned <= issued
    const issues = await MaterialIssue.find({ status: 1 }).lean();
    issues.forEach((iss) => (iss.items || []).forEach((l, i) => {
      if ((l.returnedQty || 0) > (l.issuedQty || 0) + EPS) violate('issueOverReturned', `${iss.issueNumber}|${i}`, { issuedQty: l.issuedQty, returnedQty: l.returnedQty });
    }));
    try {
      await checkProcurement(allMrs, await PurchaseOrder.find({ status: 1 }).lean());
    } catch (e) {
      violate('harnessError', `checkProcurement: ${String(e.message).slice(0, 80)}`, { stack: String(e.stack).split('\n').slice(0, 6).join('\n') });
    }
  };

  // ---------------------------------------------------------------------------------------------- the walk
  // Initial free stock (some of each item) so Job Card MRs reserve and issues have something to take
  for (const it of ALL_ITEMS) {
    if (chance(0.7)) await buyFreeStock(it, it.itemType === 'paper' ? between(100, 400) : between(10, 40), 5 + between(0, 5)); // eslint-disable-line no-await-in-loop
  }
  await checkAll();

  // Weights: procurement (MR review → RFQ → PO) gets most of the steps; the return / stock half keeps running
  const W = {
    mrCreateAdvance: 5, mrCreateJobCard: 3, mrSubmit: 2, mrApprove: 4, mrReviewLines: 5, mrReleaseHold: 3, mrResolveRejected: 2,
    mrSendForRfq: 8, mrUndoSend: 2, mrSendBack: 2, mrReject: 1, mrCancel: 1, mrClose: 1, mrReopen: 1,
    orderGrow: 2, orderUndo: 1,
    rfqCreate: 9, rfqSend: 3, rfqAddSupplier: 2, rfqWithdrawSupplier: 2, rfqQuote: 10, rfqPortalQuote: 3, rfqAward: 9, rfqUndoSelection: 3,
    rfqGeneratePo: 8, rfqCancel: 1, rfqFallback: 3, rfqSendForReview: 8, csSendBack: 2, csCancel: 1,
    poFromMr: 3, poFromOldQuote: 2, poDirect: 3, poEdit: 4, poSubmit: 4, poApprove: 1, poSend: 6, poDelete: 2, poAmend: 2,
    poHold: 2, poResume: 2, poRevise: 3, poCancel: 2, poShortClose: 3,
    gateEntryGrn: 4, gateEntryGrnFromOpen: 1,
    grnCreate: 3, grnSubmitQc: 2, grnCompleteQc: 4, grnSkipQc: 1, grnPostOrReset: 1, grnCancel: 2, grnAmend: 1,
    prReview: 2, prRetestResult: 1, prCancel: 1, prSend: 1, prDecision: 2, prPortal: 1, prResolveDispute: 1, prSwitchToDn: 1, prGoodsReturned: 1,
    dnSettle: 1, dnDispute: 1, dnResolveDispute: 1, dnCancel: 1,
    issueCreate: 3, issueReturn: 1,
    quarantineRelease: 1, quarantineScrap: 1, transferCancel: 1, adjust: 1,
    dupSame: 2, dupConflict: 3, dupProcure: 10, quickReturn: 2, dupReturnHalf: 2,
  };
  const weighted = Object.entries(W).flatMap(([n, w]) => Array(w).fill(n));

  // Pipeline push: on some steps the forward procurement actions are tried first (in random order), so documents
  // really travel MR → Review → RFQ → quotes → award → Send for PO → PO → GRN instead of piling up at the start
  const PUSH = ['mrSubmit', 'mrApprove', 'mrReviewLines', 'mrSendForRfq', 'rfqCreate', 'rfqSend', 'rfqQuote', 'rfqSendForReview', 'rfqAward', 'rfqGeneratePo', 'poSend', 'gateEntryGrn', 'grnCompleteQc'];
  for (step = 1; step <= steps; step += 1) {
    const shuffled = weighted.map((n) => [n, rnd()]).sort((a, b) => a[1] - b[1]).map(([n]) => n);
    const order = chance(0.35) ? [...PUSH.map((n) => [n, rnd()]).sort((a, b) => a[1] - b[1]).map(([n]) => n), ...shuffled] : shuffled;
    const tried = new Set();
    let out = 'skip';
    let name = '';
    for (const candidate of order) {
      if (tried.has(candidate)) continue; // eslint-disable-line no-continue
      tried.add(candidate);
      name = candidate;
      current = name;
      try {
        out = String(await actions[name]()); // eslint-disable-line no-await-in-loop
      } catch (e) {
        bump(name, 'errors');
        violate('harnessError', `${name}: ${String(e.message).slice(0, 80)}`, { stack: String(e.stack).split('\n').slice(0, 6).join('\n') });
        out = `error ${e.message}`;
      }
      if (!out.startsWith('skip')) break;
      bump(name, 'idle');
    }
    if (out.startsWith('ok') || /→ 2\d\d/.test(out)) bump(name, 'applied');
    else if (out.startsWith('refused') || /→ [45]\d\d,[45]\d\d/.test(out)) bump(name, 'refused');
    else if (!out.startsWith('skip') && !out.startsWith('error')) bump(name, 'applied');
    log.push(`${step}. ${name}: ${out}`);
    if (verbose) console.log(`[${seed}] ${step}. ${name}: ${out}`); // eslint-disable-line no-console
    await checkAll(); // eslint-disable-line no-await-in-loop
  }
  return { seed, steps, stats, pairs, violations: [...violations.values()], log };
};

module.exports = { runWalk };
