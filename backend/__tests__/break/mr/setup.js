/**
 * Shared harness for the MR / Review break tests (in-memory DB only, real Express app through helpers/http).
 * Not a test file (no .test.js): each test file calls build() in its beforeAll.
 */
const mongoose = require('mongoose');
const fx = require('../../helpers/fixtures');
const { api, makeUser } = require('../../helpers/http');
const { expectConsistent } = require('../../helpers/invariants');
const Supplier = require('../../../modules/master/models/supplier.model');
const Paper = require('../../../modules/master/models/paper.model');
const JobSheetPreparation = require('../../../modules/production/models/jobSheetPreparation.model');
const { JobCardGenerate } = require('../../../modules/process_approval/models');
const lineReview = require('../../../modules/inventory/services/mrLineReview');
const { postStockMovement } = require('../../../modules/inventory/services/stockLedger.service');
const withTransaction = require('../../../core/utils/withTransaction');

const { MaterialRequisition, VendorRFQ, PurchaseOrder } = fx.models;
const MR = '/inventory/material-requisition';
// India date, n days from today
const day = (n) => new Date(Date.now() + n * 864e5).toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' });
const idOf = (v) => String(v?._id || v);
const rowsOf = (r) => (Array.isArray(r) ? r : r?.data || r?.rows || []);

let jcSeq = 0;
let stockSeq = 0;

const build = async () => {
  const users = {
    R: await makeUser({ name: 'Requester', superAdmin: true }),
    R2: await makeUser({ name: 'Storetwo', superAdmin: true }),
    B: await makeUser({ name: 'Approver', superAdmin: true }),
    C: await makeUser({ name: 'Approvertwo', superAdmin: true }),
    Buyer: await makeUser({ name: 'Buyer', superAdmin: true }),
  };
  const R = api(users.R); const R2 = api(users.R2); const B = api(users.B); const C = api(users.C); const Buyer = api(users.Buyer);
  const supplier = await Supplier.create({ supplierName: 'Break Supplier', gstRegistrationType: 'unregistered', state: 'Gujarat', status: 1 });
  const paperSupplier = await Supplier.create({ supplierName: 'Break Paper Mill', gstRegistrationType: 'unregistered', state: 'Gujarat', status: 1, itemTypes: ['paper'] });
  const paper350 = await Paper.create({ quality: 'Art Card', gsm: 350, mill: 'ITC', sizeWidth: '23', sizeLength: '36', stockUom: 'Sheets', hsnCode: '4810', status: 1 });
  const bin = await fx.location({ fullName: 'Break store' });

  const draftMr = (items, who = R, extra = {}) => who.ok.post(MR, {
    origin: 'advance_purchase', purpose: { category: 'safety_stock', text: 'buffer' }, requestingDepartment: 'production',
    requiredDate: day(10), items: items.map(([itemName, quantity]) => ({ itemType: 'other', itemName, quantity, unit: 'Nos' })), ...extra,
  });
  const raw = (mr) => MaterialRequisition.findById(idOf(mr)).lean();
  const get = (mr) => R.ok.get(`${MR}/${idOf(mr)}`);
  const submit = (mr, who = R) => who.post(`${MR}/${idOf(mr)}/submit`);
  const submittedMr = async (items, who = R) => { const mr = await draftMr(items, who); const s = await submit(mr, who); if (s.status !== 200) throw new Error(`submit ${s.status} ${s.body?.message}`); return raw(mr); };
  const lineOf = (mr, name) => mr.items.find((l) => l.itemName === name);
  const lineId = (mr, name) => idOf(lineOf(mr, name)._id);
  const decide = async (mr, decisions, who = B, extra = {}) => {
    const fresh = await raw(mr);
    return who.post(`${MR}/${idOf(mr)}/review-lines`, { ...extra, lines: Object.entries(decisions).map(([name, d]) => ({ lineId: lineId(fresh, name), ...d })) });
  };
  const editDecide = async (mr, decisions, who = B) => {
    const fresh = await raw(mr);
    return who.put(`${MR}/${idOf(mr)}/review-lines/edit`, { lines: Object.entries(decisions).map(([name, d]) => ({ lineId: lineId(fresh, name), ...d })) });
  };
  const sendFor = async (mr, names = null, who = B) => {
    const fresh = await raw(mr);
    return who.post(`${MR}/${idOf(mr)}/send-for-rfq`, names ? { lineIds: names.map((n) => lineId(fresh, n)) } : {});
  };
  const sendBack = async (mr, names, reason = 'price changed, confirm quantity', who = Buyer) => {
    const fresh = await raw(mr);
    return who.post(`${MR}/${idOf(mr)}/send-back`, { lineIds: names.map((n) => lineId(fresh, n)), reason });
  };
  const undoSend = async (mr, names, who = B) => {
    const fresh = await raw(mr);
    return who.post(`${MR}/${idOf(mr)}/undo-send`, { lineIds: names.map((n) => lineId(fresh, n)) });
  };
  const rejectedLines = async (mr, actions, who = R) => {
    const fresh = await raw(mr);
    return who.post(`${MR}/${idOf(mr)}/rejected-lines`, { lines: Object.entries(actions).map(([name, a]) => ({ lineId: lineId(fresh, name), ...a })) });
  };
  const planOf = async (mr) => Object.fromEntries((await R.ok.get(`${MR}/${idOf(mr)}/rfq-plan`)).items.map((p) => [p.itemName, {
    need: p.need, required: p.required, toBuy: p.toBuy, toRfq: p.toRfq, available: p.availableStock,
  }]));
  const rfqFor = async (mr, name, quantity, who = Buyer) => {
    const fresh = await raw(mr);
    const index = fresh.items.findIndex((l) => l.itemName === name);
    const line = fresh.items[index];
    return who.post('/inventory/rfq', {
      materialRequisition: idOf(mr), validUntil: day(5), suppliers: [{ supplier: idOf(line.itemType === 'paper' ? paperSupplier : supplier) }],
      items: [{ itemType: line.itemType, itemModel: line.itemModel, item: line.item ? idOf(line.item) : undefined, itemName: name, quantity, unit: line.unit, mrItemIndex: index }],
    });
  };
  /** An approved (all lines approved) and sent advance-purchase MR */
  const approvedSent = async (items) => {
    const mr = await submittedMr(items);
    const d = await decide(mr, Object.fromEntries(items.map(([n]) => [n, { decision: 'approved' }])));
    if (d.status !== 200) throw new Error(`decide ${d.status} ${d.body?.message}`);
    const s = await sendFor(mr);
    if (s.status !== 200) throw new Error(`send ${s.status} ${s.body?.message}`);
    return raw(mr);
  };

  /** Opening stock of an item (through the ledger) */
  const addStock = async ({ itemType = 'other', itemName, item = null, unit = 'Pcs', qty }) => {
    stockSeq += 1;
    return withTransaction((session) => postStockMovement({
      itemType, itemName, item, itemCode: `BRK-${stockSeq}`, location: bin._id, batchNumber: `B${stockSeq}`, unit, qty, rate: 10,
      transactionType: 'opening', referenceType: 'Opening', referenceNumber: 'Opening stock', idempotencyKey: `break-open-${stockSeq}-${Date.now()}`, userId: fx.userId(), remarks: 'Opening stock',
    }, session));
  };

  const simpleJobCard = async (totalSheet = 1000, gsm = 350) => {
    jcSeq += 1;
    const sheet = await JobSheetPreparation.create({ jobCardNo: `JC-BRK-${jcSeq}-${Date.now() % 1e6}`, status: 1 });
    return JobCardGenerate.create({ jobCardNo: sheet._id, status: 1, jobCardStatus: 'pending', quality: 'Art Card', gsm, mill: 'ITC', sheetSize: '23x36', totalSheet });
  };

  /** Paper sheets the Job Card's counted MRs ask, by the product's own rule (allowedQty; closed: max(po, issued)) */
  const jobCardPaper = async (jobCardId) => {
    const jc = await JobCardGenerate.findById(idOf(jobCardId)).lean();
    const need = Number(jc?.totalSheet || jc?.jobSheetQuantity) || 0;
    const mrs = await MaterialRequisition.find({ jobCard: jc._id, status: { $ne: 2 }, mrStatus: { $ne: 'cancelled' }, isReorder: { $ne: true }, 'supplementaryReason.category': { $nin: ['wastage', 'reorder'] } }).lean();
    const asked = mrs.reduce((t, m) => t + (m.items || []).filter((l) => l.itemType === 'paper' && /sheet/i.test(String(l.unit || '')))
      .reduce((s, l) => s + (m.mrStatus === 'closed' ? Math.max(l.poQty || 0, l.issuedQty || 0) : lineReview.allowedQty(l)), 0), 0);
    return { need, asked };
  };

  /** Shared invariants + the MR's own counters and rfq-plan sanity */
  const check = async (label, mr = null) => {
    await expectConsistent(label);
    if (!mr) return;
    const doc = await raw(mr);
    if (!doc || doc.status === 2) return;
    const items = doc.items || [];
    const decision = (l) => l.review?.decision || null;
    expect({ label, awaitingRfqSend: !!doc.awaitingRfqSend }).toEqual({ label, awaitingRfqSend: items.some((l) => l.rfqSendPending === true) });
    expect({ label, linesInReview: doc.linesInReview || 0 }).toEqual({ label, linesInReview: items.filter((l) => decision(l) === 'pending').length });
    if (!['draft', 'cancelled'].includes(doc.mrStatus)) {
      const plan = await R.ok.get(`${MR}/${idOf(mr)}/rfq-plan`);
      plan.items.forEach((p, i) => {
        const line = items[i] || {};
        const bad = ['need', 'required', 'toBuy', 'toRfq', 'rfqQty', 'onOrder', 'availableStock'].filter((f) => Number(p[f]) < -1e-9 || (p[f] !== undefined && p[f] !== null && !Number.isFinite(Number(p[f]))));
        expect({ label, line: p.itemName, bad }).toEqual({ label, line: p.itemName, bad: [] });
        expect({ label, line: p.itemName, order: p.toRfq <= p.toBuy + 1e-9 && p.toBuy <= p.required + 1e-9 }).toEqual({ label, line: p.itemName, order: true });
        if (['hold', 'pending', 'rejected'].includes(decision(line))) expect({ label, line: p.itemName, blockedToBuy: p.toBuy }).toEqual({ label, line: p.itemName, blockedToBuy: 0 });
        if (line.rfqSendPending === true) expect({ label, line: p.itemName, unsentToRfq: p.toRfq }).toEqual({ label, line: p.itemName, unsentToRfq: 0 });
      });
    }
    (doc.reviewHistory || []).forEach((h, i) => expect({ label, i, by: !!h.by, at: !!h.at }).toEqual({ label, i, by: true, at: true }));
    if (doc.jobCard) {
      const { need, asked } = await jobCardPaper(doc.jobCard);
      if (need) expect({ label, jobCardPaperOver: asked > need + 1e-9, asked, need }).toEqual({ label, jobCardPaperOver: false, asked, need });
    }
  };

  return {
    users, R, R2, B, C, Buyer, supplier, paperSupplier, paper350, bin,
    draftMr, raw, get, submit, submittedMr, lineOf, lineId, decide, editDecide, sendFor, sendBack, undoSend, rejectedLines, planOf, rfqFor,
    approvedSent, addStock, simpleJobCard, jobCardPaper, check,
  };
};

const statuses = (results) => results.map((r) => r.status).sort();

module.exports = { build, MR, day, idOf, rowsOf, statuses, models: { MaterialRequisition, VendorRFQ, PurchaseOrder, JobCardGenerate }, mongoose };
