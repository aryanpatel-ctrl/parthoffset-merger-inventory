/**
 * Aggressive QA of the stage Material Requisition → Review (per-line decisions) → Send for RFQ, through the HTTP API
 * (real routes, validators, permission checks) on the in-memory database. Every small step, forward and backward,
 * many times, as store / approver / buyer employees do it, with concurrent clicks (Promise.all) where people race.
 *
 * After every step: the shared invariants (expectConsistent) plus this file's own (check):
 *   - MR counters in step with its lines: awaitingRfqSend = any line rfqSendPending, linesInReview = lines "pending",
 *     rejectedOpen = rejected lines not accepted (approved MRs)
 *   - rfq-plan: nothing negative; toRfq ≤ toBuy ≤ required; a blocked (hold / pending / rejected) line has toBuy 0;
 *     a line waiting for its Send for RFQ has toRfq 0
 *   - a line inside an active RFQ / live PO is approved and sent (never on hold, pending, rejected or unsent)
 *   - every reviewHistory entry names who and when
 *   - Job Card MRs: the main MR (+ non-exempt supplementary MRs) never ask more paper than the Job Card needs
 * Tests named "fixed: ..." assert the expected behaviour and fail on the current product (findings).
 */
const mongoose = require('mongoose');
const db = require('../helpers/db');
const fx = require('../helpers/fixtures');
const { api, makeUser } = require('../helpers/http');
const { expectConsistent } = require('../helpers/invariants');
const Supplier = require('../../modules/master/models/supplier.model');
const { Role } = require('../../core/models');
const Paper = require('../../modules/master/models/paper.model');
const JobSheetPreparation = require('../../modules/production/models/jobSheetPreparation.model');
const { JobCardGenerate } = require('../../modules/process_approval/models');
const { Client, Product, Category, PaperType, OrderMode, InkAndChemical } = require('../../modules/master/models');
const mrService = require('../../modules/inventory/services/materialRequisition.service');

const { MaterialRequisition, VendorRFQ, PurchaseOrder } = fx.models;

beforeAll(db.connect);
afterAll(db.disconnect);

const day = (n) => new Date(Date.now() + n * 864e5).toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' });
const idOf = (v) => String(v?._id || v);
const rowsOf = (r) => (Array.isArray(r) ? r : r?.data || r?.rows || []);
const MR = '/inventory/material-requisition';

// ------------------------------------------------------------------------------------------------ counted clients
let calls = 0;
const counted = (c) => {
  const wrap = (o) => Object.fromEntries(['get', 'post', 'put', 'patch', 'delete'].map((m) => [m, (...a) => { calls += 1; return o[m](...a); }]));
  return { ...wrap(c), ok: wrap(c.ok) };
};
afterAll(() => { console.log(`aggrMrReview: ${calls} HTTP calls`); }); // eslint-disable-line no-console

let R; let R2; let B; let C; let Buyer; // requester, second store user, approver, second approver, buyer (all super admin)
let users;
let supplier; let paperSupplier; let paper350;
let masters;

beforeAll(async () => {
  users = {
    R: await makeUser({ name: 'Requester', superAdmin: true }),
    R2: await makeUser({ name: 'Storekeeper', superAdmin: true }),
    B: await makeUser({ name: 'Approver', superAdmin: true }),
    C: await makeUser({ name: 'Approvertwo', superAdmin: true }),
    Buyer: await makeUser({ name: 'Buyer', superAdmin: true }),
  };
  R = counted(api(users.R)); R2 = counted(api(users.R2)); B = counted(api(users.B)); C = counted(api(users.C)); Buyer = counted(api(users.Buyer));
  supplier = await Supplier.create({ supplierName: 'Aggr Supplier', gstRegistrationType: 'unregistered', state: 'Gujarat', status: 1 });
  paperSupplier = await Supplier.create({ supplierName: 'Aggr Paper Mill', gstRegistrationType: 'unregistered', state: 'Gujarat', status: 1, itemTypes: ['paper'] });
  paper350 = await Paper.create({ quality: 'Art Card', gsm: 350, mill: 'ITC', sizeWidth: '23', sizeLength: '36', stockUom: 'Sheets', hsnCode: '4810', status: 1 });
  masters = {
    client: await Client.create({ clientCode: 'AGGR01', clientName: 'Aggr Pharma Pvt Ltd', officeAddress: 'Ahmedabad', status: 1 }),
    product: await Product.create({ productName: 'Aggr 500 mg Carton', status: 1 }),
    box: await Category.create({ name: 'Box', status: 1 }),
    artCard: await PaperType.create({ name: 'Art Card', status: 1 }),
    email: await OrderMode.create({ name: 'Email', status: 1 }),
    paper: await Paper.create({ quality: 'Art Card', gsm: 300, mill: 'ITC', sizeWidth: '23', sizeLength: '36', stockUom: 'Sheets', hsnCode: '4810', purchaseRate: '9', status: 1 }),
  };
  for (const name of ['Cyan', 'Magenta', 'Yellow', 'Black']) {
    // eslint-disable-next-line no-await-in-loop
    await InkAndChemical.create({ materialName: `Process ${name}`, unitSymbol: 'Kg', stockUom: 'Kg', hsnCode: '3215', status: 1 });
  }
  masters.p186 = await InkAndChemical.create({ materialName: 'Pantone 186 C', unitSymbol: 'Kg', stockUom: 'Kg', hsnCode: '3215', status: 1 });
});

// ------------------------------------------------------------------------------------------------ helpers
const draftMr = (items, who = R, extra = {}) => who.ok.post(MR, {
  origin: 'advance_purchase', purpose: { category: 'safety_stock', text: 'buffer' }, requestingDepartment: 'production',
  requiredDate: day(10), items: items.map(([itemName, quantity]) => ({ itemType: 'other', itemName, quantity, unit: 'Nos' })), ...extra,
});
const get = (mr) => R.ok.get(`${MR}/${idOf(mr)}`);
const raw = (mr) => MaterialRequisition.findById(idOf(mr)).lean();
const submit = (mr, who = R) => who.post(`${MR}/${idOf(mr)}/submit`);
const submittedMr = async (items) => { const mr = await draftMr(items); expect((await submit(mr)).status).toBe(200); return get(mr); };
const lineOf = (mr, name) => mr.items.find((l) => l.itemName === name);
const lineId = (mr, name) => idOf(lineOf(mr, name)._id);
const decide = async (mr, decisions, who = B, comment) => {
  const fresh = await raw(mr);
  return who.post(`${MR}/${idOf(mr)}/review-lines`, { ...(comment !== undefined ? { comment } : {}), lines: Object.entries(decisions).map(([name, d]) => ({ lineId: lineId(fresh, name), ...d })) });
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
const planOf = async (mr) => Object.fromEntries((await R.ok.get(`${MR}/${idOf(mr)}/rfq-plan`)).items.map((p) => [p.itemName, {
  need: p.need, required: p.required, toBuy: p.toBuy, toRfq: p.toRfq,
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
const directPo = async (mr, name, quantity, who = Buyer) => {
  const fresh = await raw(mr);
  const index = fresh.items.findIndex((l) => l.itemName === name);
  return who.post('/inventory/purchase-order', {
    supplier: idOf(supplier), materialRequisition: idOf(mr), expectedDeliveryDate: day(5),
    items: [{ itemType: 'other', itemName: name, quantity, unit: 'Nos', rate: 10, mrItemIndex: index }],
  });
};
const waitingOf = async (mr) => rowsOf(await R.ok.get('/inventory/rfq?rfqStatus=waiting_for_rfq&limit=500')).filter((r) => idOf(r.materialRequisition?._id) === idOf(mr));
const actions = async (mr) => (await raw(mr)).reviewHistory.map((h) => h.action);
const statusesOf = (results) => results.map((r) => r.status).sort();

/** Business invariants of one MR (plus the shared ones) */
const check = async (label, mr = null) => {
  await expectConsistent(label);
  if (!mr) return;
  const doc = await raw(mr);
  if (!doc || doc.status === 2) return;
  const items = doc.items || [];
  const decision = (l) => l.review?.decision || null;
  expect({ label, awaitingRfqSend: !!doc.awaitingRfqSend }).toEqual({ label, awaitingRfqSend: items.some((l) => l.rfqSendPending === true) });
  expect({ label, linesInReview: doc.linesInReview || 0 }).toEqual({ label, linesInReview: items.filter((l) => decision(l) === 'pending').length });
  if (doc.approvedAt && ['approved', 'partially_fulfilled'].includes(doc.mrStatus)) {
    expect({ label, rejectedOpen: doc.rejectedOpen || 0 }).toEqual({ label, rejectedOpen: items.filter((l) => decision(l) === 'rejected' && !l.review?.rejectionAccepted).length });
  }
  (doc.reviewHistory || []).forEach((h, i) => expect({ label, i, action: h.action, by: !!h.by, at: !!h.at }).toEqual({ label, i, action: h.action, by: true, at: true }));
  if (!['draft', 'cancelled'].includes(doc.mrStatus)) {
    const plan = await R.ok.get(`${MR}/${idOf(mr)}/rfq-plan`);
    plan.items.forEach((p, i) => {
      const line = items[i] || {};
      const bad = ['need', 'required', 'toBuy', 'toRfq', 'rfqQty', 'onOrder'].filter((f) => Number(p[f]) < -1e-9);
      expect({ label, line: p.itemName, negative: bad }).toEqual({ label, line: p.itemName, negative: [] });
      expect({ label, line: p.itemName, order: p.toRfq <= p.toBuy + 1e-9 && p.toBuy <= p.required + 1e-9 }).toEqual({ label, line: p.itemName, order: true });
      if (['hold', 'pending', 'rejected'].includes(decision(line))) expect({ label, line: p.itemName, blockedToBuy: p.toBuy }).toEqual({ label, line: p.itemName, blockedToBuy: 0 });
      if (line.rfqSendPending === true) expect({ label, line: p.itemName, unsentToRfq: p.toRfq }).toEqual({ label, line: p.itemName, unsentToRfq: 0 });
    });
  }
  // A line in an active RFQ / live PO is approved and sent
  const [rfqs, pos] = await Promise.all([
    VendorRFQ.find({ materialRequisition: doc._id, status: { $ne: 2 }, rfqStatus: { $ne: 'cancelled' } }).lean(),
    PurchaseOrder.find({ materialRequisition: doc._id, status: { $ne: 2 }, poStatus: { $ne: 'cancelled' } }).lean(),
  ]);
  [...rfqs, ...pos].forEach((d) => (d.items || []).forEach((it) => {
    const line = items.find((l) => String(l._id) === String(it.mrItemId)) || items[it.mrItemIndex];
    if (!line) return;
    const ok = !['hold', 'pending', 'rejected'].includes(decision(line)) && line.rfqSendPending !== true;
    expect({ label, doc: d.rfqNumber || 'PO', line: line.itemName, approvedAndSent: ok }).toEqual({ label, doc: d.rfqNumber || 'PO', line: line.itemName, approvedAndSent: true });
  }));
  if (doc.jobCard) await checkJobCard(label, doc.jobCard);
};

/** Paper of the Job Card's MRs (main + non-exempt supplementary) never above what the Job Card needs */
const checkJobCard = async (label, jobCardId) => {
  const jc = await JobCardGenerate.findById(idOf(jobCardId)).lean();
  const need = Number(jc?.totalSheet || jc?.jobSheetQuantity) || 0;
  if (!need) return;
  const mrs = await MaterialRequisition.find({ jobCard: jc._id, status: { $ne: 2 }, mrStatus: { $ne: 'cancelled' }, isReorder: { $ne: true }, 'supplementaryReason.category': { $nin: ['wastage', 'reorder'] } }).lean();
  const asked = mrs.reduce((t, m) => t + (m.items || []).filter((l) => l.itemType === 'paper').reduce((s, l) => s + (m.mrStatus === 'closed' ? Math.max(l.poQty || 0, l.issuedQty || 0) : l.quantity || 0), 0), 0);
  expect({ label, jobCardPaperOver: asked > need + 1e-9, asked, need }).toEqual({ label, jobCardPaperOver: false, asked, need });
};

let jcSeq = 0;
const simpleJobCard = async (totalSheet = 1000, gsm = 350) => {
  jcSeq += 1;
  const sheet = await JobSheetPreparation.create({ jobCardNo: `JC-AGG-${jcSeq}`, status: 1 });
  return JobCardGenerate.create({ jobCardNo: sheet._id, status: 1, jobCardStatus: 'pending', quality: 'Art Card', gsm, mill: 'ITC', sheetSize: '23x36', totalSheet });
};

// A Sales Order all the way to its Job Card (the factory flow: Order → SOB → ArtWork → Job Sheet → Job Card)
let orderSeq = 0;
const jobCardFromOrder = async ({ cartons = 10000, sheets = 1750, gsm = 300 } = {}) => {
  orderSeq += 1;
  const tag = `AG${orderSeq}`;
  const id = (x) => idOf(x);
  const A = R;
  const created = await A.ok.post('/order-received', {
    date: new Date(Date.now() - 60e3).toISOString(), orderMode: id(masters.email), client: id(masters.client), products: [id(masters.product)],
    category: id(masters.box), paperType: id(masters.artCard), poNo: `AGG/PO/${tag}`, poDate: new Date(Date.now() - 864e5).toISOString(),
    gsm, totalQuantity: cartons, deliveryAt: 'office', deliveryAtAddress: 'Aggr Pharma, Ahmedabad', isBatchRequired: 'false',
    artWorkNumber: `AW-${tag}`, extraNotes: 'carton',
  });
  const order = Array.isArray(created) ? created[0] : created;
  await A.ok.patch(`/order-received/${id(order)}`, { orderReceivedStatus: 'complete' });
  const sobRes = await A.ok.get(`/sales-order-booking/by-order/${id(order)}`);
  const sob = rowsOf(sobRes)[0] || sobRes;
  const front = { colors: { c: true, m: true, y: true, k: true, pantone: true }, pantoneInkCodes: [id(masters.p186)] };
  const back = { colors: { c: false, m: false, y: false, k: true, pantone: false }, pantoneInkCodes: [] };
  await A.ok.patch(`/sales-order-booking/${id(sob)}`, {
    sizeInMm: '125x60x70', boxStyle: 'Crash Lock Bottom', artWork: 'new', printingFrontSide: front, printingBackSide: back,
    frontLamination: ['Gloss Thermal'], backLamination: [], foilsFrontSide: 'no', foilsBackSide: 'no',
    dieCut: 'yes', emboss: 'no', cutting: 'yes', folding: 'yes', pesting: 'Side+Bottom', salesOrderBookingStatus: 'complete',
  });
  const awRes = await A.ok.get(`/art-work/by-sob/${id(sob)}`);
  const artWork = rowsOf(awRes)[0] || awRes;
  await A.ok.patch(`/art-work/${id(artWork)}`, { artWorkStatus: 'complete', sendForApproval: { status: 'no' }, correctionInformation: { correctionRequire: 'no', markAsFinalRevision: false } });
  const sheet = await A.ok.post('/job-sheet-preparation', {
    jobCardNo: `JC-AG-${2000 + orderSeq}`, category: id(masters.box), paperType: id(masters.artCard), artWork: [id(artWork)],
    jobPaperSize: '23x36', jobSheetQuantity: String(sheets - Math.round(sheets * 0.05)), quality: 'Art Card', mill: 'ITC', totalSheet: sheets, wastage: Math.round(sheets * 0.05),
    printingFrontSide: front, printingBackSide: back,
    frontImage: 'https://res.cloudinary.com/demo/image/upload/job-sheet-front.jpg', // required since the merge (team rule)
    artWorkDetails: [{
      productId: id(masters.product), sobNo: sob.sobNo, artWorkNo: `AW-${tag}`, clientName: masters.client.clientName, poNo: `AGG/PO/${tag}`,
      productName: masters.product.productName, paper: 'Art Card', gsm, ups: 6, orderQuantity: cartons, productionQty: cartons, pendingQty: 0,
      printingFrontSide: front, printingBackSide: back, frontPantoneInkCode: [id(masters.p186)], backPantoneInkCode: [], artWorkStatus: 'complete',
    }],
  });
  await A.ok.patch(`/job-sheet-preparation/${id(sheet)}`, { jobSheetStatus: 'complete' });
  const made = await A.ok.post(`/job-sheet-preparation/create-job-card/${id(sheet)}`, {});
  const jobCard = made.jobCard || made;
  return { order, sob, jobCard };
};
const cardOf = async (jobCard, sob) => {
  const jc = await JobCardGenerate.findById(idOf(jobCard)).lean();
  return { qty: jc.artWorkDetails.find((a) => a.sobNo === sob.sobNo).orderQuantity, sheets: jc.totalSheet };
};

// ================================================================================================ A. MR page
describe('A. MR page: create / edit / submit / delete', () => {
  test('create refusals: zero, negative, text, unsafe-huge quantity, no items, no date, no purpose, Sales Order origin; nothing is saved', async () => {
    const before = await MaterialRequisition.countDocuments({});
    const base = { origin: 'advance_purchase', purpose: { category: 'safety_stock' }, requestingDepartment: 'production', requiredDate: day(10) };
    const line = (quantity) => [{ itemType: 'other', itemName: 'Gum', quantity, unit: 'Nos' }];
    const cases = {
      zero: { ...base, items: line(0) },
      negative: { ...base, items: line(-5) },
      text: { ...base, items: line('ten') },
      unsafe: { ...base, items: line(1e17) },
      noItems: { ...base, items: [] },
      noDate: { ...base, requiredDate: undefined, items: line(5) },
      noPurpose: { ...base, purpose: undefined, items: line(5) },
      badPurpose: { ...base, purpose: { category: 'because' }, items: line(5) },
      salesOrder: { ...base, origin: 'sales_order', items: line(5) },
      noUnit: { ...base, items: [{ itemType: 'other', itemName: 'Gum', quantity: 5 }] },
      badType: { ...base, items: [{ itemType: 'cheese', itemName: 'Gum', quantity: 5, unit: 'Nos' }] },
    };
    for (const [name, body] of Object.entries(cases)) {
      // eslint-disable-next-line no-await-in-loop
      const res = await R.post(MR, body);
      expect({ name, status: res.status }).toEqual({ name, status: 400 });
      expect(res.body.message).toBeTruthy();
    }
    expect(await MaterialRequisition.countDocuments({})).toBe(before);
    // Sales Order origin: the message tells the employee where material is asked from
    expect((await R.post(MR, cases.salesOrder)).body.message).toMatch(/requested from the Job Card/);
    // A huge quantity (a typo of 1,000,000,000,000) is refused: at most 1,00,00,000 per line (2026-10-26)
    const huge = await R.post(MR, { ...base, items: line(1e12) });
    expect(huge.status).toBe(400);
    expect(await MaterialRequisition.countDocuments({})).toBe(before);
    const atLimit = await R.post(MR, { ...base, items: line(1e7) });
    expect(atLimit.status).toBe(201);
    await check('create refusals', atLimit.body.data);
  });

  test('draft edited many times keeps its line ids; submit; after submit nothing can be edited; double submit refused', async () => {
    const mr = await draftMr([['Glue', 10], ['Tape', 5]]);
    // Observation: the unit "Nos" is saved as "Pcs"; an edit that sends "Nos" again is a different line (new ids)
    expect(mr.items.map((l) => l.unit)).toEqual(['Pcs', 'Pcs']);
    const glueId = lineId(mr, 'Glue');
    for (const q of [11, 12, 13, 12]) {
      // eslint-disable-next-line no-await-in-loop
      const ed = await R.ok.put(`${MR}/${mr._id}`, { items: [{ _id: glueId, itemType: 'other', itemName: 'Glue', quantity: q, unit: 'Pcs' }, { itemType: 'other', itemName: 'Tape', quantity: 5, unit: 'Pcs' }] });
      expect(lineId(ed, 'Glue')).toBe(glueId);
      expect(lineOf(ed, 'Glue').quantity).toBe(q);
    }
    expect((await R.put(`${MR}/${mr._id}`, { items: [{ itemType: 'other', itemName: 'Glue', quantity: 0, unit: 'Nos' }] })).status).toBe(400);
    expect((await R.put(`${MR}/${mr._id}`, { items: [{ itemType: 'other', itemName: 'Glue', quantity: -1, unit: 'Nos' }] })).status).toBe(400);
    expect((await R.put(`${MR}/${mr._id}`, {})).status).toBe(400);
    // Review / send on a draft: refused
    expect((await decide(mr, { Glue: { decision: 'approved' }, Tape: { decision: 'approved' } })).status).toBe(400);
    expect((await sendFor(mr)).status).toBe(400);
    await check('draft edited', mr);

    expect((await submit(mr)).status).toBe(200);
    const sub = await get(mr);
    expect(sub).toMatchObject({ mrStatus: 'pending_approval' });
    expect(sub.submittedAt).toBeTruthy();
    // Edit after submit: items, remarks, date all refused, with the reason
    const e1 = await R.put(`${MR}/${mr._id}`, { items: [{ itemType: 'other', itemName: 'Glue', quantity: 99, unit: 'Nos' }] });
    expect(e1.status).toBe(400);
    expect(e1.body.message).toMatch(/waiting for review/);
    expect((await R.put(`${MR}/${mr._id}`, { remarks: 'late note' })).status).toBe(400);
    expect((await R.put(`${MR}/${mr._id}`, { requiredDate: day(20) })).status).toBe(400);
    expect((await submit(mr)).status).toBe(400);
    const after = await raw(mr);
    expect(after.items.map((l) => l.quantity)).toEqual([12, 5]);
    expect(after.remarks || null).toBeNull();
    await check('edit after submit refused', mr);
  });

  test('double / triple submit at the same moment: exactly one goes through', async () => {
    for (let k = 0; k < 4; k += 1) {
      // eslint-disable-next-line no-await-in-loop
      const mr = await draftMr([[`Race item ${k}`, 3]]);
      // eslint-disable-next-line no-await-in-loop
      const results = await Promise.all([submit(mr), submit(mr), submit(mr, R2)]);
      expect(results.filter((r) => r.status === 200)).toHaveLength(1);
      results.filter((r) => r.status !== 200).forEach((r) => { expect(r.status).toBeGreaterThanOrEqual(400); expect(r.status).toBeLessThan(500); });
      // eslint-disable-next-line no-await-in-loop
      const doc = await raw(mr);
      expect(doc.mrStatus).toBe('pending_approval');
      expect(doc.reviewHistory).toEqual([]);
      // eslint-disable-next-line no-await-in-loop
      await check(`triple submit ${k}`, mr);
    }
  });

  test('delete a draft (twice), and a deleted MR cannot be submitted, reviewed or sent; its Job Card is free again', async () => {
    const jc = await simpleJobCard(500);
    const mr = await R.ok.post(`${MR}/simple-from-job-card/${jc._id}`, {});
    expect((await R.post(`${MR}/simple-from-job-card/${jc._id}`, {})).status).toBe(409);
    expect((await R.delete(`${MR}/${mr._id}`)).status).toBe(200);
    expect((await R.get(`${MR}/${mr._id}`)).status).toBe(404);
    expect((await R.delete(`${MR}/${mr._id}`)).status).toBe(404);
    expect((await submit(mr)).status).toBe(404);
    expect((await B.post(`${MR}/${mr._id}/send-for-rfq`)).status).toBe(404);
    expect((await B.post(`${MR}/${mr._id}/review-lines`, { lines: [{ lineId: idOf(mr.items[0]._id), decision: 'approved' }] })).status).toBe(404);
    const again = await R.post(`${MR}/simple-from-job-card/${jc._id}`, {});
    expect(again.status).toBe(201);
    expect((await JobCardGenerate.findById(jc._id).lean()).materialRequisitionId?.toString()).toBe(idOf(again.body.data));
    await check('deleted draft', again.body.data);
  });

  test('a submitted (pending) MR can still be deleted by the requester, without any reason (cancel needs one)', async () => {
    const mr = await submittedMr([['Delete me', 4]]);
    expect((await R.post(`${MR}/${mr._id}/cancel`, {})).status).toBe(400); // cancel: reason required
    const del = await R.delete(`${MR}/${mr._id}`);
    // Observed: allowed (the approver's queue item disappears with no reason recorded)
    expect(del.status).toBe(200);
    expect((await R.get(`${MR}/${mr._id}`)).status).toBe(404);
    await check('pending deleted');
  });

  test('Job Card MR: never more paper than the Job Card needs (create, edit, supplementary, resubmit); two creates at once: one MR', async () => {
    const jc = await simpleJobCard(1000);
    const lines = await R.ok.get(`${MR}/job-card-lines/${jc._id}`);
    expect(lines[0]).toMatchObject({ itemType: 'paper', quantity: 1000, unit: 'Sheets' });
    const paperLine = (quantity) => [{ ...lines[0], quantity }];
    const body = (quantity, extra = {}) => ({ jobCard: idOf(jc), requiredDate: day(5), requestingDepartment: 'production', items: paperLine(quantity), ...extra });
    const over = await R.post(MR, body(1200));
    expect(over.status).toBe(400);
    expect(over.body.message).toMatch(/needs 1,000 sheets/);
    // Two "Create MR" clicks at once on the Job Card: one MR
    const both = await Promise.all([R.post(`${MR}/simple-from-job-card/${jc._id}`, {}), R2.post(`${MR}/simple-from-job-card/${jc._id}`, {})]);
    expect(statusesOf(both)[0]).toBe(201);
    // The second click is refused (409 "already has" or 400 paper limit: the message then speaks of wastage, not of the MR just made)
    const loser = both.find((r) => r.status !== 201);
    expect([400, 409]).toContain(loser.status);
    const main = both.find((r) => r.status === 201).body.data;
    expect(await MaterialRequisition.countDocuments({ jobCard: jc._id, status: 1 })).toBe(1);
    await check('job card MR made', main);
    const pid = idOf(main.items[0]._id);
    expect((await R.put(`${MR}/${main._id}`, { items: [{ ...lines[0], _id: pid, quantity: 1001 }] })).status).toBe(400);
    expect((await R.ok.put(`${MR}/${main._id}`, { items: [{ ...lines[0], _id: pid, quantity: 900 }] })).items[0].quantity).toBe(900);
    // Supplementary "other": counts toward the 1,000 (900 + 150 refused; 100 fits)
    const supp = (q, category = 'other') => R.post(MR, body(q, { mrType: 'supplementary', supplementaryReason: { category, text: 'extra sheets needed' } }));
    expect((await supp(150)).status).toBe(400);
    const s100 = await supp(100);
    expect(s100.status).toBe(201);
    // Wastage is extra on purpose
    expect((await supp(500, 'wastage')).status).toBe(201);
    await check('supplementary MRs', s100.body.data);
    // Main MR submitted, rejected; the requester tries 1,000 again: 900 + 100 (supplementary) already make 1,000
    expect((await submit(main)).status).toBe(200);
    expect((await decide(main, { [main.items[0].itemName]: { decision: 'rejected', reason: 'job sheet being redone' } })).status).toBe(200);
    expect((await raw(main)).mrStatus).toBe('rejected');
    expect((await R.put(`${MR}/${main._id}`, { items: [{ ...lines[0], _id: pid, quantity: 1000 }] })).status).toBe(400);
    expect((await submit(main)).status).toBe(200);
    // Rejected whole, given a second line, resubmitted; paper rejected, the other line approved
    await B.ok.post(`${MR}/${main._id}/reject`, { reason: 'add the corrugated sheets too' });
    await R.ok.put(`${MR}/${main._id}`, { items: [{ ...lines[0], _id: pid, quantity: 900 }, { itemType: 'other', itemName: 'Corrugated', quantity: 30, unit: 'Pcs' }] });
    expect((await submit(main)).status).toBe(200);
    expect((await decide(main, { [main.items[0].itemName]: { decision: 'rejected', reason: 'wrong GSM on the job sheet' }, Corrugated: { decision: 'approved' } })).status).toBe(200);
    await check('paper rejected, corrugated approved', main);
    // The requester resubmits the paper above the Job Card limit (900 + 100 supplementary already = 1,000): refused
    const rl = (quantity) => R.post(`${MR}/${main._id}/rejected-lines`, { lines: [{ lineId: pid, action: 'resubmit', quantity }] });
    const tooMuch = await rl(1000);
    expect(tooMuch.status).toBe(400);
    expect(tooMuch.body.message).toMatch(/needs 1,000 sheets/);
    expect((await rl(900)).status).toBe(200);
    await check('job card limit holds', main);
  });

  test('advance purchase MR: purpose required and editable on a draft; the plan buys the full quantity once sent', async () => {
    const res = await R.post(MR, { origin: 'advance_purchase', requestingDepartment: 'production', requiredDate: day(10), items: [{ itemType: 'other', itemName: 'Buffer board', quantity: 40, unit: 'Nos' }] });
    expect(res.status).toBe(400);
    expect(res.body.message).toMatch(/advance purchase/);
    const mr = await draftMr([['Buffer board', 40]]);
    expect(mr.origin).toBe('advance_purchase');
    const ed = await R.ok.put(`${MR}/${mr._id}`, { purpose: { category: 'price_increase', text: 'price goes up next month' } });
    expect(ed.purpose.category).toBe('price_increase');
    await submit(mr);
    expect((await decide(mr, { 'Buffer board': { decision: 'approved' } })).status).toBe(200);
    expect(await planOf(mr)).toEqual({ 'Buffer board': { need: 40, required: 40, toBuy: 40, toRfq: 0 } });
    expect((await sendFor(mr)).status).toBe(200);
    expect(await planOf(mr)).toEqual({ 'Buffer board': { need: 40, required: 40, toBuy: 40, toRfq: 40 } });
    // Approved: only remarks / date change; items refused, purpose ignored
    expect((await R.put(`${MR}/${mr._id}`, { items: [{ itemType: 'other', itemName: 'Buffer board', quantity: 400, unit: 'Nos' }] })).status).toBe(400);
    expect((await R.ok.put(`${MR}/${mr._id}`, { remarks: 'urgent please' })).remarks).toBe('urgent please');
    await check('advance purchase sent', mr);
  });
});

// ================================================================================================ B. Review
describe('B. Review: per-line decisions', () => {
  test('every decision on one MR: approve, approve less, hold, reject; flags, plan and history per line', async () => {
    const mr = await submittedMr([['Screen', 500], ['Battery', 300], ['Screw', 1000], ['Socket', 200]]);
    const res = await decide(mr, {
      Screen: { decision: 'approved', approvedQty: 300, reason: 'only 300 phones' },
      Battery: { decision: 'approved' },
      Screw: { decision: 'hold' },
      Socket: { decision: 'rejected', reason: 'old model' },
    });
    expect(res.status).toBe(200);
    expect(res.body.data).toMatchObject({ outcome: 'approved', counts: { approved: 2, cut: 1, hold: 1, rejected: 1 } });
    const doc = await raw(mr);
    const by = (n) => doc.items.find((l) => l.itemName === n);
    expect(doc.mrStatus).toBe('approved');
    expect(String(doc.approvedBy)).toBe(users.B.id);
    expect(by('Screen').review).toMatchObject({ decision: 'approved', approvedQty: 300, reason: 'only 300 phones' });
    expect(by('Battery').review.approvedQty).toBeUndefined();
    expect(String(by('Screw').review.by)).toBe(users.B.id);
    expect(doc.items.map((l) => [l.itemName, l.rfqSendPending === true])).toEqual([['Screen', true], ['Battery', true], ['Screw', false], ['Socket', false]]);
    expect(doc.rejectedOpen).toBe(1);
    expect(by('Socket').rejectionLog.map((e) => e.event)).toEqual(['rejected']);
    expect(doc.reviewHistory.at(-1)).toMatchObject({ action: 'approved' });
    expect(String(doc.reviewHistory.at(-1).by)).toBe(users.B.id);
    expect(await planOf(mr)).toEqual({
      Screen: { need: 300, required: 300, toBuy: 300, toRfq: 0 }, Battery: { need: 300, required: 300, toBuy: 300, toRfq: 0 },
      Screw: { need: 1000, required: 1000, toBuy: 0, toRfq: 0 }, Socket: { need: 0, required: 0, toBuy: 0, toRfq: 0 },
    });
    await check('every decision', mr);
    expect((await sendFor(mr)).status).toBe(200);
    expect((await planOf(mr)).Screen.toRfq).toBe(300);
    expect((await waitingOf(mr)).map((r) => r.itemsToRfq)).toEqual([2]);
    // Held / rejected cannot be bought, nor more than approved
    expect((await rfqFor(mr, 'Screw', 10)).body.message).toMatch(/on hold/);
    expect((await rfqFor(mr, 'Socket', 10)).body.message).toMatch(/rejected/);
    expect((await rfqFor(mr, 'Screen', 301)).status).toBe(400);
    expect((await directPo(mr, 'Screen', 301)).status).toBe(400);
    await check('every decision sent', mr);
  });

  test('approve less, then later more: only through Send back → re-decided in full', async () => {
    const mr = await submittedMr([['Board', 10]]);
    expect((await decide(mr, { Board: { decision: 'approved', approvedQty: 6 } })).body.message).toMatch(/reason for approving less/);
    expect((await decide(mr, { Board: { decision: 'approved', approvedQty: 6, reason: 'abc' } })).status).toBe(400);
    expect((await decide(mr, { Board: { decision: 'approved', approvedQty: 11, reason: 'more is better' } })).body.message).toMatch(/more than the 10/);
    expect((await decide(mr, { Board: { decision: 'approved', approvedQty: 6, reason: 'six for now' } })).status).toBe(200);
    expect((await planOf(mr)).Board).toEqual({ need: 6, required: 6, toBuy: 6, toRfq: 0 });
    expect((await sendFor(mr)).status).toBe(200);
    await check('approved 6 of 10, sent', mr);
    // The approver cannot simply raise it to 10 on the approved MR
    const more = await decide(mr, { Board: { decision: 'approved' } });
    expect(more.status).toBe(400);
    expect(more.body.message).toMatch(/only items on hold or resubmitted/);
    // The buyer sends it back; the approver now approves the full 10
    expect((await sendBack(mr, ['Board'], 'supplier offers 10 at the same price')).status).toBe(200);
    expect((await planOf(mr)).Board).toEqual({ need: 10, required: 10, toBuy: 0, toRfq: 0 });
    await check('sent back', mr);
    expect((await decide(mr, { Board: { decision: 'approved', approvedQty: 12, reason: 'twelve' } })).status).toBe(400);
    expect((await decide(mr, { Board: { decision: 'approved', approvedQty: 10 } })).status).toBe(200);
    const doc = await raw(mr);
    expect(doc.items[0].review.approvedQty).toBeUndefined();
    expect(doc.items[0].rfqSendPending).toBe(true);
    expect(doc.items[0].rejectionLog.map((e) => e.event)).toEqual(['sent_back', 'approved']);
    expect((await sendFor(mr)).status).toBe(200);
    expect((await planOf(mr)).Board).toEqual({ need: 10, required: 10, toBuy: 10, toRfq: 10 });
    expect((await rfqFor(mr, 'Board', 10)).status).toBe(201);
    expect(await actions(mr)).toEqual(['approved', 'sent_for_rfq', 'sent_back', 'lines_reviewed', 'sent_for_rfq']);
    await check('approved 10 after send back', mr);
  });

  test('hold → still in review → decide later (every line again) → release one hold, keep another, reject the last', async () => {
    const mr = await submittedMr([['A1', 5], ['B1', 50], ['C1', 7]]);
    expect((await decide(mr, { A1: { decision: 'hold' }, B1: { decision: 'hold' }, C1: { decision: 'hold' } })).body.data.outcome).toBe('held');
    expect((await raw(mr)).mrStatus).toBe('under_review');
    expect((await sendFor(mr)).status).toBe(400);
    await check('all held', mr);
    // Still a first decision: every line must be decided again
    expect((await decide(mr, { A1: { decision: 'approved' } })).body.message).toMatch(/Decide every item/);
    expect((await decide(mr, { A1: { decision: 'approved' }, B1: { decision: 'hold' }, C1: { decision: 'hold' } })).body.data.outcome).toBe('approved');
    await check('A1 approved, two held', mr);
    // Release B1 for less; C1 held longer
    const rel = await decide(mr, { B1: { decision: 'approved', approvedQty: 30, reason: 'thirty is enough' }, C1: { decision: 'hold' } });
    expect(rel.body.data.outcome).toBe('released');
    let doc = await raw(mr);
    expect(doc.items.map((l) => [l.itemName, l.review?.decision, l.rfqSendPending === true])).toEqual([['A1', 'approved', true], ['B1', 'approved', true], ['C1', 'hold', false]]);
    expect(doc.reviewHistory.at(-1).action).toBe('hold_released');
    await check('B1 released', mr);
    // A1 cannot be re-decided (not held)
    expect((await decide(mr, { A1: { decision: 'rejected', reason: 'changed my mind' } })).status).toBe(400);
    // C1 rejected later: reason needed
    expect((await decide(mr, { C1: { decision: 'rejected' } })).status).toBe(400);
    expect((await decide(mr, { C1: { decision: 'rejected', reason: 'not needed after all' } })).status).toBe(200);
    doc = await raw(mr);
    expect(doc.rejectedOpen).toBe(1);
    expect((await sendFor(mr, ['B1'])).status).toBe(200);
    expect((await sendFor(mr, ['A1'])).status).toBe(200);
    expect(await planOf(mr)).toEqual({ A1: { need: 5, required: 5, toBuy: 5, toRfq: 5 }, B1: { need: 30, required: 30, toBuy: 30, toRfq: 30 }, C1: { need: 0, required: 0, toBuy: 0, toRfq: 0 } });
    await check('hold cycle done', mr);
  });

  test('reject a line → requester resubmits with a new quantity (refusals; two clicks at once) → approved → sent', async () => {
    const mr = await submittedMr([['Keep', 2], ['Again', 40]]);
    await decide(mr, { Keep: { decision: 'approved' }, Again: { decision: 'rejected', reason: 'too many, ask 20' } });
    const rl = (body, who = R) => who.post(`${MR}/${mr._id}/rejected-lines`, body);
    const fresh = await raw(mr);
    const again = lineId(fresh, 'Again');
    const keep = lineId(fresh, 'Keep');
    for (const q of [0, -3, 'x']) {
      // eslint-disable-next-line no-await-in-loop
      const r = await rl({ lines: [{ lineId: again, action: 'resubmit', quantity: q }] });
      expect({ q, status: r.status }).toEqual({ q, status: 400 });
    }
    expect((await rl({ lines: [{ lineId: keep, action: 'resubmit', quantity: 3 }] })).body.message).toMatch(/not a rejected item/);
    expect((await rl({ lines: [{ lineId: again, action: 'dance' }] })).status).toBe(400);
    expect((await rl({ lines: [] })).status).toBe(400);
    await check('resubmit refusals', mr);
    const both = await Promise.all([rl({ lines: [{ lineId: again, action: 'resubmit', quantity: 20 }] }), rl({ lines: [{ lineId: again, action: 'resubmit', quantity: 25 }] }, R2)]);
    expect(statusesOf(both)).toEqual([200, 400]);
    let doc = await raw(mr);
    const line = doc.items.find((l) => l.itemName === 'Again');
    expect(line.review.decision).toBe('pending');
    expect([20, 25]).toContain(line.quantity);
    expect(line.rejectionLog.map((e) => e.event)).toEqual(['rejected', 'resubmitted']);
    expect(doc.linesInReview).toBe(1);
    expect((await planOf(mr)).Again.toBuy).toBe(0);
    await check('resubmitted', mr);
    expect((await decide(mr, { Again: { decision: 'approved' } })).status).toBe(200);
    doc = await raw(mr);
    expect(doc.reviewHistory.at(-1).action).toBe('lines_reviewed');
    expect(doc.items.find((l) => l.itemName === 'Again').rejectionLog.map((e) => e.event)).toEqual(['rejected', 'resubmitted', 'approved']);
    expect((await sendFor(mr)).status).toBe(200);
    expect((await planOf(mr)).Again.toRfq).toBe(line.quantity);
    await check('resubmitted line approved and sent', mr);
  });

  test('reject every line → MR rejected → edited → resubmitted (clean) → rejected whole → resubmitted → approved', async () => {
    const mr = await submittedMr([['Film', 10], ['Plate', 4]]);
    expect((await decide(mr, { Film: { decision: 'rejected', reason: 'wrong machine' }, Plate: { decision: 'rejected', reason: 'wrong machine' } })).body.data.outcome).toBe('rejected');
    let doc = await raw(mr);
    expect(doc.mrStatus).toBe('rejected');
    expect(String(doc.rejectedBy)).toBe(users.B.id);
    expect(doc.rejectionReason).toMatch(/Rejected: Film/);
    expect((await sendFor(mr)).status).toBe(400);
    expect((await decide(mr, { Film: { decision: 'approved' }, Plate: { decision: 'approved' } })).status).toBe(400);
    await check('all rejected', mr);
    await R.ok.put(`${MR}/${mr._id}`, { items: [{ itemType: 'other', itemName: 'Film', quantity: 8, unit: 'Nos' }, { itemType: 'other', itemName: 'Plate', quantity: 2, unit: 'Nos' }] });
    expect((await submit(mr)).status).toBe(200);
    doc = await raw(mr);
    expect(doc.items.every((l) => !l.review?.decision && !(l.rejectionLog || []).length)).toBe(true);
    expect(doc.rejectedAt ?? null).toBeNull();
    // Whole-MR reject: reason at least 10 characters
    expect((await B.post(`${MR}/${mr._id}/reject`, { reason: 'too short' })).status).toBe(400);
    expect((await B.post(`${MR}/${mr._id}/reject`, { reason: 'quantities still too high' })).status).toBe(200);
    expect((await submit(mr)).status).toBe(200);
    expect((await decide(mr, { Film: { decision: 'approved' }, Plate: { decision: 'approved' } })).status).toBe(200);
    expect(await actions(mr)).toEqual(['rejected', 'resubmitted', 'rejected', 'resubmitted', 'approved']);
    await check('rejected twice then approved', mr);
  });

  test('maker-checker: the requester cannot decide, approve or reject their own MR (unless his role holds "Approve own MR")', async () => {
    // A supervisor who may approve (not a Super Admin: Super Admin holds every right, the own right too)
    const sup = await makeUser({ name: 'Supervisor', permissions: ['materialRequisition_read', 'materialRequisition_create', 'materialRequisition_update', 'materialRequisition_approve'] });
    const S = api(sup);
    const draft = await draftMr([['Self item', 9]], S);
    expect((await submit(draft, S)).status).toBe(200);
    const mr = await get(draft);
    const self = await decide(mr, { 'Self item': { decision: 'approved' } }, S);
    expect(self.status).toBe(403);
    expect(self.body.message).toMatch(/You requested MR-.*: only a role with 'Approve own MR' may decide its items/);
    const ownApprove = await S.post(`${MR}/${mr._id}/approve`, { comment: 'my own' });
    expect({ status: ownApprove.status, message: ownApprove.body.message }).toEqual({ status: 403, message: expect.stringMatching(/only a role with 'Approve own MR' may approve it/) });
    expect((await raw(mr)).mrStatus).toBe('pending_approval');
    // Reject has the same self check as approve (default chosen 2026-10-24)
    const selfReject = await S.post(`${MR}/${mr._id}/reject`, { reason: 'withdrawn by the requester' });
    expect(selfReject.status).toBe(403);
    expect((await raw(mr)).mrStatus).toBe('pending_approval');
    // The old setting changes nothing; the own right on his role does
    await fx.setting('mr_allow_self_approval', true, 'approval');
    expect((await decide(mr, { 'Self item': { decision: 'approved' } }, S)).status).toBe(403);
    await fx.setting('mr_allow_self_approval', false, 'approval');
    await Role.updateOne({ _id: sup.role._id }, { $addToSet: { permissions: 'materialRequisition_approveOwn' } });
    expect((await decide(mr, { 'Self item': { decision: 'approved' } }, S)).status).toBe(200);
    await check('self approval with setting', mr);
  });

  test('two approvers decide the same MR at the same moment (approve vs reject): exactly one wins, the state is the winner\'s', async () => {
    for (let k = 0; k < 4; k += 1) {
      // eslint-disable-next-line no-await-in-loop
      const mr = await submittedMr([[`Duo ${k}`, 5], [`Pair ${k}`, 6]]);
      const all = (d) => ({ [`Duo ${k}`]: d, [`Pair ${k}`]: d });
      // eslint-disable-next-line no-await-in-loop
      const [a, r] = await Promise.all([decide(mr, all({ decision: 'approved' }), B), decide(mr, all({ decision: 'rejected', reason: 'not needed now' }), C)]);
      expect(statusesOf([a, r])).toEqual([200, 400]);
      // eslint-disable-next-line no-await-in-loop
      const doc = await raw(mr);
      expect(doc.mrStatus).toBe(a.status === 200 ? 'approved' : 'rejected');
      expect(doc.reviewHistory).toHaveLength(1);
      // eslint-disable-next-line no-await-in-loop
      await check(`approve vs reject ${k}`, mr);
    }
  });

  test('fixed: two approvers at the same moment, one holds every item and one rejects: both are accepted (the second overwrites the first)', async () => {
    const outcomes = [];
    for (let k = 0; k < 6; k += 1) {
      // eslint-disable-next-line no-await-in-loop
      const mr = await submittedMr([[`Hold race ${k}`, 5]]);
      // eslint-disable-next-line no-await-in-loop
      const res = await Promise.all([decide(mr, { [`Hold race ${k}`]: { decision: 'hold' } }, B), decide(mr, { [`Hold race ${k}`]: { decision: 'rejected', reason: 'not needed now' } }, C)]);
      // eslint-disable-next-line no-await-in-loop
      outcomes.push({ k, statuses: res.map((r) => r.status), history: await actions(mr) });
    }
    // Expected (as approve vs reject): at most one decision per moment; the other approver told "decided by someone else"
    outcomes.forEach((o) => expect({ k: o.k, winners: o.statuses.filter((s) => s === 200).length }).toEqual({ k: o.k, winners: 1 }));
  });

  test('review after the send: a sent line cannot be re-decided; nothing changes', async () => {
    const mr = await submittedMr([['Sent one', 12]]);
    await decide(mr, { 'Sent one': { decision: 'approved' } });
    await sendFor(mr);
    const before = await raw(mr);
    for (const d of [{ decision: 'hold' }, { decision: 'rejected', reason: 'changed my mind' }, { decision: 'approved', approvedQty: 5, reason: 'five only' }]) {
      // eslint-disable-next-line no-await-in-loop
      expect((await decide(mr, { 'Sent one': d })).status).toBe(400);
    }
    expect((await B.post(`${MR}/${mr._id}/approve`, { comment: 'again' })).status).toBe(400);
    expect((await B.post(`${MR}/${mr._id}/reject`, { reason: 'reject after send please' })).status).toBe(400);
    const after = await raw(mr);
    expect(after.items[0].review).toEqual(before.items[0].review);
    expect(after.reviewHistory).toHaveLength(before.reviewHistory.length);
    await check('review after send refused', mr);
  });

  test('bad review payloads are refused with no change: unknown line, same line twice, unknown decision, approvedQty 0 / negative / text, no lines', async () => {
    const mr = await submittedMr([['P1', 5], ['P2', 5]]);
    const fresh = await raw(mr);
    const [l1, l2] = fresh.items.map((l) => idOf(l._id));
    const post = (lines) => B.post(`${MR}/${mr._id}/review-lines`, { lines });
    const cases = {
      unknownLine: [{ lineId: idOf(new mongoose.Types.ObjectId()), decision: 'approved' }, { lineId: l2, decision: 'approved' }],
      twice: [{ lineId: l1, decision: 'approved' }, { lineId: l1, decision: 'hold' }, { lineId: l2, decision: 'approved' }],
      badDecision: [{ lineId: l1, decision: 'maybe' }, { lineId: l2, decision: 'approved' }],
      zeroQty: [{ lineId: l1, decision: 'approved', approvedQty: 0, reason: 'zero please' }, { lineId: l2, decision: 'approved' }],
      negQty: [{ lineId: l1, decision: 'approved', approvedQty: -2, reason: 'negative please' }, { lineId: l2, decision: 'approved' }],
      textQty: [{ lineId: l1, decision: 'approved', approvedQty: 'two', reason: 'two please' }, { lineId: l2, decision: 'approved' }],
      badId: [{ lineId: 'abc', decision: 'approved' }],
      none: [],
    };
    for (const [name, lines] of Object.entries(cases)) {
      // eslint-disable-next-line no-await-in-loop
      const r = await post(lines);
      expect({ name, status: r.status }).toEqual({ name, status: 400 });
    }
    const after = await raw(mr);
    expect(after.mrStatus).toBe('pending_approval');
    expect(after.items.every((l) => !l.review?.decision)).toBe(true);
    expect(after.reviewHistory).toEqual([]);
    await check('bad payloads', mr);
  });

  test('review on a draft, a cancelled and a closed MR: refused', async () => {
    const draft = await draftMr([['D', 1]]);
    expect((await decide(draft, { D: { decision: 'approved' } })).status).toBe(400);
    const cancelled = await submittedMr([['X', 1]]);
    await R.ok.post(`${MR}/${cancelled._id}/cancel`, { reason: 'not needed any more' });
    expect((await decide(cancelled, { X: { decision: 'approved' } })).status).toBe(400);
    const closed = await submittedMr([['Y', 1], ['Z', 1]]);
    await decide(closed, { Y: { decision: 'approved' }, Z: { decision: 'hold' } });
    await R.ok.post(`${MR}/${closed._id}/close`, { reason: 'job dropped by the client' });
    const rel = await decide(closed, { Z: { decision: 'approved' } });
    expect(rel.status).toBe(400);
    expect(rel.body.message).toMatch(/closed/);
    await check('review on closed', closed);
  });
});

// ================================================================================================ C. Send for RFQ
describe('C. Send for RFQ, send back, undo send', () => {
  test('three cycles: send → send back → re-review smaller → send → undo send → send; then RFQ; history and trail complete', async () => {
    const mr = await submittedMr([['Board', 100], ['Gum', 10]]);
    await decide(mr, { Board: { decision: 'approved' }, Gum: { decision: 'approved' } });
    expect((await sendFor(mr)).status).toBe(200);
    let q = 100;
    for (let i = 1; i <= 3; i += 1) {
      // eslint-disable-next-line no-await-in-loop
      expect((await sendBack(mr, ['Board'], `cycle ${i}: price doubled`)).status).toBe(200);
      // eslint-disable-next-line no-await-in-loop
      expect((await planOf(mr)).Board).toMatchObject({ toBuy: 0, toRfq: 0 });
      // eslint-disable-next-line no-await-in-loop
      expect((await waitingOf(mr)).map((r) => r.itemsToRfq)).toEqual([1]);
      // eslint-disable-next-line no-await-in-loop
      expect(rowsOf(await B.ok.get(`${MR}/review-queue?reviewStatus=in_process&limit=500`)).some((r) => idOf(r) === idOf(mr))).toBe(true);
      // eslint-disable-next-line no-await-in-loop
      await check(`cycle ${i} sent back`, mr);
      q -= 10;
      // eslint-disable-next-line no-await-in-loop
      expect((await decide(mr, { Board: { decision: 'approved', approvedQty: q, reason: `cycle ${i}: cut to ${q}` } })).status).toBe(200);
      // eslint-disable-next-line no-await-in-loop
      expect((await sendFor(mr, ['Board'])).status).toBe(200);
      // eslint-disable-next-line no-await-in-loop
      expect((await planOf(mr)).Board).toMatchObject({ need: q, toRfq: q });
      // eslint-disable-next-line no-await-in-loop
      expect((await undoSend(mr, ['Gum'])).status).toBe(200);
      // eslint-disable-next-line no-await-in-loop
      expect((await planOf(mr)).Gum).toMatchObject({ toBuy: 10, toRfq: 0 });
      // eslint-disable-next-line no-await-in-loop
      await check(`cycle ${i} gum taken back`, mr);
      // eslint-disable-next-line no-await-in-loop
      expect((await undoSend(mr, ['Gum'])).status).toBe(400); // already taken back
      // eslint-disable-next-line no-await-in-loop
      expect((await sendFor(mr, ['Gum'])).status).toBe(200);
      // eslint-disable-next-line no-await-in-loop
      await check(`cycle ${i} done`, mr);
    }
    expect((await rfqFor(mr, 'Board', 71)).status).toBe(400);
    expect((await rfqFor(mr, 'Board', 70)).status).toBe(201);
    expect((await rfqFor(mr, 'Gum', 10)).status).toBe(201);
    expect((await sendBack(mr, ['Board'])).status).toBe(400);
    expect((await undoSend(mr, ['Gum'])).status).toBe(400);
    const doc = await raw(mr);
    const h = doc.reviewHistory.map((x) => x.action);
    expect(h.filter((a) => a === 'sent_back')).toHaveLength(3);
    expect(h.filter((a) => a === 'send_undone')).toHaveLength(3);
    expect(h.filter((a) => a === 'sent_for_rfq')).toHaveLength(7);
    expect(doc.items[0].rejectionLog.map((e) => e.event)).toEqual(['sent_back', 'approved', 'sent_back', 'approved', 'sent_back', 'approved']);
    // Who: buyer sent back, approver decided / undid
    doc.reviewHistory.filter((x) => x.action === 'sent_back').forEach((x) => expect(String(x.by)).toBe(users.Buyer.id));
    doc.reviewHistory.filter((x) => x.action === 'send_undone').forEach((x) => expect(String(x.by)).toBe(users.B.id));
    await check('three cycles + RFQs', mr);
  });

  test('send at the same moment: whole MR ×3 → one; the same line ×2 → one', async () => {
    const mr = await submittedMr([['S1', 4], ['S2', 4]]);
    await decide(mr, { S1: { decision: 'approved' }, S2: { decision: 'approved' } });
    const whole = await Promise.all([sendFor(mr), sendFor(mr), sendFor(mr, null, C)]);
    expect(whole.filter((r) => r.status === 200)).toHaveLength(1);
    expect(await actions(mr)).toEqual(['approved', 'sent_for_rfq']);
    await check('whole MR sent once', mr);
    const mr2 = await submittedMr([['T1', 4], ['T2', 4]]);
    await decide(mr2, { T1: { decision: 'approved' }, T2: { decision: 'approved' } });
    const same = await Promise.all([sendFor(mr2, ['T1']), sendFor(mr2, ['T1'], C)]);
    expect(statusesOf(same)).toEqual([200, 400]);
    expect((await raw(mr2)).awaitingRfqSend).toBe(true);
    await check('same line sent once', mr2);
  });

  test('fixed: two different lines sent for RFQ at the same moment: both sent, but the MR still says "waiting for Send for RFQ"', async () => {
    const results = [];
    for (let k = 0; k < 4; k += 1) {
      // eslint-disable-next-line no-await-in-loop
      const mr = await submittedMr([[`U1-${k}`, 4], [`U2-${k}`, 4]]);
      // eslint-disable-next-line no-await-in-loop
      await decide(mr, { [`U1-${k}`]: { decision: 'approved' }, [`U2-${k}`]: { decision: 'approved' } });
      // eslint-disable-next-line no-await-in-loop
      const both = await Promise.all([sendFor(mr, [`U1-${k}`]), sendFor(mr, [`U2-${k}`], C)]);
      // eslint-disable-next-line no-await-in-loop
      const doc = await raw(mr);
      results.push({ k, statuses: both.map((r) => r.status), linesPending: doc.items.filter((l) => l.rfqSendPending).length, awaitingRfqSend: doc.awaitingRfqSend });
    }
    // Every line sent (both 200) → the MR flag must say nothing waits
    results.forEach((r) => {
      expect(r.statuses).toEqual([200, 200]);
      expect({ k: r.k, awaitingRfqSend: r.awaitingRfqSend }).toEqual({ k: r.k, awaitingRfqSend: r.linesPending > 0 });
    });
  });

  test('fixed: two lines sent back at the same moment (two buyers): both sent back, but linesInReview counts only one', async () => {
    const results = [];
    for (let k = 0; k < 4; k += 1) {
      // eslint-disable-next-line no-await-in-loop
      const mr = await submittedMr([[`V1-${k}`, 4], [`V2-${k}`, 4]]);
      // eslint-disable-next-line no-await-in-loop
      await decide(mr, { [`V1-${k}`]: { decision: 'approved' }, [`V2-${k}`]: { decision: 'approved' } });
      // eslint-disable-next-line no-await-in-loop
      await sendFor(mr);
      // eslint-disable-next-line no-await-in-loop
      const both = await Promise.all([sendBack(mr, [`V1-${k}`], 'rate went up a lot'), sendBack(mr, [`V2-${k}`], 'supplier stopped this', R2)]);
      // eslint-disable-next-line no-await-in-loop
      const doc = await raw(mr);
      results.push({ k, statuses: both.map((r) => r.status), pending: doc.items.filter((l) => l.review?.decision === 'pending').length, linesInReview: doc.linesInReview });
    }
    results.forEach((r) => {
      expect(r.statuses).toEqual([200, 200]);
      expect({ k: r.k, linesInReview: r.linesInReview }).toEqual({ k: r.k, linesInReview: r.pending });
    });
  });

  test('send back / undo send refused while an RFQ or a draft PO holds the line (naming it); allowed once cancelled', async () => {
    const mr = await submittedMr([['Held by RFQ', 10], ['Held by PO', 5]]);
    await decide(mr, { 'Held by RFQ': { decision: 'approved' }, 'Held by PO': { decision: 'approved' } });
    await sendFor(mr);
    const rfq = (await rfqFor(mr, 'Held by RFQ', 10)).body.data;
    const po = (await directPo(mr, 'Held by PO', 5)).body.data;
    expect(po.poStatus).toBe('draft');
    const sb = await sendBack(mr, ['Held by RFQ']);
    expect(sb.status).toBe(400);
    expect(sb.body.message).toMatch(new RegExp(`${rfq.rfqNumber}.*Cancel that first`));
    const sbPo = await sendBack(mr, ['Held by PO']);
    expect(sbPo.status).toBe(400);
    expect(sbPo.body.message).toMatch(/Draft|PO/);
    expect((await undoSend(mr, ['Held by RFQ'])).status).toBe(400);
    expect((await undoSend(mr, ['Held by PO'])).status).toBe(400);
    await check('held by RFQ / PO', mr);
    await Buyer.ok.post(`/inventory/rfq/${rfq._id}/cancel`, { reason: 'wrong supplier list' });
    await Buyer.ok.post(`/inventory/purchase-order/${po._id}/cancel`, { reason: 'made by mistake' });
    expect((await sendBack(mr, ['Held by RFQ'])).status).toBe(200);
    expect((await undoSend(mr, ['Held by PO'])).status).toBe(200);
    await check('after cancelling RFQ / PO', mr);
  });

  test('race ×5: buyer sends back while another buyer raises the RFQ (Promise.all): exactly one wins, state consistent', async () => {
    for (let k = 0; k < 5; k += 1) {
      // eslint-disable-next-line no-await-in-loop
      const mr = await submittedMr([[`Race board ${k}`, 20]]);
      // eslint-disable-next-line no-await-in-loop
      await decide(mr, { [`Race board ${k}`]: { decision: 'approved' } });
      // eslint-disable-next-line no-await-in-loop
      await sendFor(mr);
      // eslint-disable-next-line no-await-in-loop
      const [back, rfq] = await Promise.all([sendBack(mr, [`Race board ${k}`], 'quantity to confirm', R2), rfqFor(mr, `Race board ${k}`, 20)]);
      expect(statusesOf([back, rfq]).filter((s) => s < 300)).toHaveLength(1);
      [back, rfq].forEach((r) => expect(r.status).toBeLessThan(500));
      // eslint-disable-next-line no-await-in-loop
      const doc = await raw(mr);
      // eslint-disable-next-line no-await-in-loop
      const active = await VendorRFQ.countDocuments({ materialRequisition: doc._id, status: { $ne: 2 }, rfqStatus: { $ne: 'cancelled' } });
      expect({ k, rfq: active, pending: doc.items[0].review?.decision === 'pending' }).toEqual({ k, rfq: rfq.status === 201 ? 1 : 0, pending: back.status === 200 });
      // eslint-disable-next-line no-await-in-loop
      await check(`send back vs RFQ ${k}`, mr);
    }
  });

  test('race ×5: approver undoes the send while the buyer raises the RFQ; and send back vs direct PO ×3', async () => {
    for (let k = 0; k < 5; k += 1) {
      // eslint-disable-next-line no-await-in-loop
      const mr = await submittedMr([[`Undo race ${k}`, 20]]);
      // eslint-disable-next-line no-await-in-loop
      await decide(mr, { [`Undo race ${k}`]: { decision: 'approved' } });
      // eslint-disable-next-line no-await-in-loop
      await sendFor(mr);
      // eslint-disable-next-line no-await-in-loop
      const [undo, rfq] = await Promise.all([undoSend(mr, [`Undo race ${k}`]), rfqFor(mr, `Undo race ${k}`, 20)]);
      expect(statusesOf([undo, rfq]).filter((s) => s < 300)).toHaveLength(1);
      // eslint-disable-next-line no-await-in-loop
      await check(`undo vs RFQ ${k}`, mr);
    }
    for (let k = 0; k < 3; k += 1) {
      // eslint-disable-next-line no-await-in-loop
      const mr = await submittedMr([[`PO race ${k}`, 20]]);
      // eslint-disable-next-line no-await-in-loop
      await decide(mr, { [`PO race ${k}`]: { decision: 'approved' } });
      // eslint-disable-next-line no-await-in-loop
      await sendFor(mr);
      // eslint-disable-next-line no-await-in-loop
      const [back, po] = await Promise.all([sendBack(mr, [`PO race ${k}`], 'quantity to confirm', R2), directPo(mr, `PO race ${k}`, 20)]);
      expect(statusesOf([back, po]).filter((s) => s < 300)).toHaveLength(1);
      // eslint-disable-next-line no-await-in-loop
      await check(`send back vs PO ${k}`, mr);
    }
  });

  test('fixed: buyer sends a line back while the approver undoes its send (same moment): both accepted, the line ends "in review" and "waiting for Send for RFQ" at once', async () => {
    const results = [];
    for (let k = 0; k < 5; k += 1) {
      // eslint-disable-next-line no-await-in-loop
      const mr = await submittedMr([[`W-${k}`, 8]]);
      // eslint-disable-next-line no-await-in-loop
      await decide(mr, { [`W-${k}`]: { decision: 'approved' } });
      // eslint-disable-next-line no-await-in-loop
      await sendFor(mr);
      // eslint-disable-next-line no-await-in-loop
      const [back, und] = await Promise.all([sendBack(mr, [`W-${k}`], 'rate went up a lot'), undoSend(mr, [`W-${k}`])]);
      // eslint-disable-next-line no-await-in-loop
      const line = (await raw(mr)).items[0];
      results.push({ k, winners: [back, und].filter((r) => r.status === 200).length, decision: line.review?.decision, rfqSendPending: line.rfqSendPending });
    }
    // Expected: one of the two wins; the other is told the line changed
    results.forEach((r) => expect({ k: r.k, winners: r.winners, pendingAndUnsent: r.decision === 'pending' && r.rfqSendPending === true })
      .toEqual({ k: r.k, winners: 1, pendingAndUnsent: false }));
  });

  test('send back / undo send refusals: short or no reason, held line, wrong item type, not approved, nothing chosen', async () => {
    const mr = await submittedMr([['Sb1', 5], ['Sb2', 5]]);
    expect((await sendBack(mr, ['Sb1'])).status).toBe(400); // not approved
    expect((await undoSend(mr, ['Sb1'])).status).toBe(400);
    await decide(mr, { Sb1: { decision: 'approved' }, Sb2: { decision: 'hold' } });
    expect((await sendBack(mr, ['Sb1'])).body.message).toMatch(/Nothing .* is waiting to buy/); // approved, not sent
    await sendFor(mr);
    expect((await sendBack(mr, ['Sb1'], 'no')).status).toBe(400);
    expect((await Buyer.post(`${MR}/${mr._id}/send-back`, { lineIds: [lineId(await raw(mr), 'Sb1')] })).status).toBe(400);
    expect((await sendBack(mr, ['Sb2'])).status).toBe(400); // on hold
    expect((await Buyer.post(`${MR}/${mr._id}/send-back`, { itemType: 'paper', reason: 'no paper here' })).status).toBe(400);
    expect((await B.post(`${MR}/${mr._id}/undo-send`, { lineIds: [] })).status).toBe(400);
    expect((await undoSend(mr, ['Sb2'])).status).toBe(400);
    expect(await actions(mr)).toEqual(['approved', 'sent_for_rfq']);
    // By item type (the waiting row): sends back the "other" lines
    expect((await Buyer.post(`${MR}/${mr._id}/send-back`, { itemType: 'other', reason: 'whole row back to review' })).status).toBe(200);
    await check('send back refusals', mr);
  });

  test('approved MR whose lines are all covered by stock: Send for RFQ is refused for ever, the MR keeps "waiting for send"', async () => {
    // Its own paper (400 GSM), so no other scenario's MR holds this stock
    const paper400 = await Paper.create({ quality: 'Art Card', gsm: 400, mill: 'ITC', sizeWidth: '23', sizeLength: '36', stockUom: 'Sheets', hsnCode: '4810', status: 1 });
    const jc = await simpleJobCard(100, 400);
    const lines = await R.ok.get(`${MR}/job-card-lines/${jc._id}`);
    // 100 sheets received into stock first (direct PO → GRN → QC)
    const bin = await fx.location();
    const po = await Buyer.ok.post('/inventory/purchase-order', { supplier: idOf(paperSupplier), expectedDeliveryDate: day(4), items: [{ itemType: 'paper', itemModel: 'Paper', item: idOf(paper400), itemName: lines[0].itemName, quantity: 100, unit: 'Sheets', rate: 8 }] });
    await Buyer.ok.post(`/inventory/purchase-order/${po._id}/submit`);
    await Buyer.ok.post(`/inventory/purchase-order/${po._id}/send-to-vendor`, { sendVia: 'manual' });
    const grn = await R.ok.post('/inventory/grn', { purchaseOrder: po._id, receiptDate: day(0), items: [{ poItemIndex: 0, receivedQty: 100, storageLocation: String(bin._id), batchNumber: 'AGG-STK' }] });
    await R.ok.post(`/inventory/grn/${grn._id}/submit-qc`);
    await R.ok.post(`/inventory/grn/${grn._id}/complete-qc`, { items: [{ itemIndex: 0, acceptedQty: 100 }] });
    await check('stock received');
    const mr = await R.ok.post(`${MR}/simple-from-job-card/${jc._id}`, {});
    await submit(mr);
    expect((await decide(mr, { [mr.items[0].itemName]: { decision: 'approved' } })).status).toBe(200);
    const name = mr.items[0].itemName;
    expect((await planOf(mr))[name]).toMatchObject({ toBuy: 0, toRfq: 0 });
    const sent = await sendFor(mr);
    expect(sent.status).toBe(400);
    expect(sent.body.message).toMatch(/nothing to buy/);
    // Covered by stock at approval: not waiting for Send for RFQ
    expect((await raw(mr)).awaitingRfqSend).toBe(false);
    expect((await sendFor(mr)).status).toBe(400);
    await R.ok.post(`${MR}/${mr._id}/close`, { reason: 'end of this scenario' });
    await check('stock-covered MR', mr);
  });
});

// ================================================================================================ D. Cancel / close / reopen
describe('D. Cancel, close, reopen, amend', () => {
  test('cancel at each status: draft, pending, all held, rejected (refused), approved, approved+sent; afterwards every action is refused', async () => {
    const draft = await draftMr([['Cd', 1]]);
    expect((await R.post(`${MR}/${draft._id}/cancel`, {})).status).toBe(200);
    const pending = await submittedMr([['Cp', 1]]);
    expect((await R.post(`${MR}/${pending._id}/cancel`, {})).status).toBe(400);
    expect((await R.post(`${MR}/${pending._id}/cancel`, { reason: 'oops' })).status).toBe(400);
    expect((await R.post(`${MR}/${pending._id}/cancel`, { reason: 'raised twice by mistake' })).status).toBe(200);
    const held = await submittedMr([['Ch', 1]]);
    await decide(held, { Ch: { decision: 'hold' } });
    expect((await R.post(`${MR}/${held._id}/cancel`, { reason: 'held too long, drop it' })).status).toBe(200);
    const rejected = await submittedMr([['Cr', 1]]);
    await decide(rejected, { Cr: { decision: 'rejected', reason: 'not needed now' } });
    const cr = await R.post(`${MR}/${rejected._id}/cancel`, { reason: 'requester agrees, drop it' });
    expect(cr.status).toBe(400); // a rejected MR is deleted instead (message does not say so)
    const approved = await submittedMr([['Ca', 1]]);
    await decide(approved, { Ca: { decision: 'approved' } });
    expect((await R.post(`${MR}/${approved._id}/cancel`, { reason: 'job dropped by client' })).status).toBe(200);
    const sent = await submittedMr([['Cs', 1]]);
    await decide(sent, { Cs: { decision: 'approved' } });
    await sendFor(sent);
    expect((await R.post(`${MR}/${sent._id}/cancel`, { reason: 'job dropped by client' })).status).toBe(200);
    for (const mr of [draft, pending, held, approved, sent]) {
      // eslint-disable-next-line no-await-in-loop
      const doc = await raw(mr);
      expect(doc.mrStatus).toBe('cancelled');
      expect(String(doc.cancelledBy)).toBe(users.R.id);
      expect(doc.cancelledAt).toBeTruthy();
      const name = doc.items[0].itemName;
      // eslint-disable-next-line no-await-in-loop
      const after = await Promise.all([
        submit(mr), R.put(`${MR}/${mr._id}`, { remarks: 'x' }), decide(mr, { [name]: { decision: 'approved' } }), sendFor(mr),
        sendBack(mr, [name]), undoSend(mr, [name]), R.post(`${MR}/${mr._id}/close`, { reason: 'close it now' }),
        R.post(`${MR}/${mr._id}/cancel`, { reason: 'cancel it again' }), rfqFor(mr, name, 1),
      ]);
      after.forEach((r, i) => expect({ mr: doc.requisitionNo, i, status: r.status >= 400 && r.status < 500 }).toEqual({ mr: doc.requisitionNo, i, status: true }));
      // eslint-disable-next-line no-await-in-loop
      expect((await raw(mr)).mrStatus).toBe('cancelled');
    }
    await check('cancel at each status', rejected);
  });

  test('cancel refused with an open RFQ or a draft PO; allowed once they are cancelled; race cancel vs RFQ ×3 consistent', async () => {
    const mr = await submittedMr([['Cx1', 10], ['Cx2', 10]]);
    await decide(mr, { Cx1: { decision: 'approved' }, Cx2: { decision: 'approved' } });
    await sendFor(mr);
    const rfq = (await rfqFor(mr, 'Cx1', 10)).body.data;
    const po = (await directPo(mr, 'Cx2', 10)).body.data;
    const refused = await R.post(`${MR}/${mr._id}/cancel`, { reason: 'job dropped by client' });
    expect(refused.status).toBe(400);
    expect(refused.body.message).toMatch(new RegExp(rfq.rfqNumber));
    await Buyer.ok.post(`/inventory/rfq/${rfq._id}/cancel`, { reason: 'job dropped by client' });
    expect((await R.post(`${MR}/${mr._id}/cancel`, { reason: 'job dropped by client' })).status).toBe(400);
    await Buyer.ok.post(`/inventory/purchase-order/${po._id}/cancel`, { reason: 'job dropped by client' });
    expect((await R.post(`${MR}/${mr._id}/cancel`, { reason: 'job dropped by client' })).status).toBe(200);
    await check('cancel after RFQ / PO cancelled');
    for (let k = 0; k < 3; k += 1) {
      // eslint-disable-next-line no-await-in-loop
      const m = await submittedMr([[`Cancel race ${k}`, 10]]);
      // eslint-disable-next-line no-await-in-loop
      await decide(m, { [`Cancel race ${k}`]: { decision: 'approved' } });
      // eslint-disable-next-line no-await-in-loop
      await sendFor(m);
      // eslint-disable-next-line no-await-in-loop
      const [c, r] = await Promise.all([R.post(`${MR}/${m._id}/cancel`, { reason: 'job dropped by client' }), rfqFor(m, `Cancel race ${k}`, 10)]);
      expect(statusesOf([c, r]).filter((s) => s < 300)).toHaveLength(1);
      // eslint-disable-next-line no-await-in-loop
      const doc = await raw(m);
      // eslint-disable-next-line no-await-in-loop
      const active = await VendorRFQ.countDocuments({ materialRequisition: doc._id, status: { $ne: 2 }, rfqStatus: { $ne: 'cancelled' } });
      expect({ k, cancelled: doc.mrStatus === 'cancelled', rfq: active }).toEqual({ k, cancelled: c.status === 200, rfq: r.status === 201 ? 1 : 0 });
      // eslint-disable-next-line no-await-in-loop
      await check(`cancel vs RFQ ${k}`, m);
    }
  });

  test('close / reopen: refused while pending or with an open RFQ; closed blocks every buying step; reopen restores; activity shows both', async () => {
    const mr = await submittedMr([['Cl1', 10], ['Cl2', 10]]);
    expect((await R.post(`${MR}/${mr._id}/close`, { reason: 'job dropped by client' })).status).toBe(400);
    await decide(mr, { Cl1: { decision: 'approved' }, Cl2: { decision: 'hold' } });
    await sendFor(mr);
    const rfq = (await rfqFor(mr, 'Cl1', 10)).body.data;
    expect((await R.post(`${MR}/${mr._id}/close`, { reason: 'job dropped by client' })).body.message).toMatch(new RegExp(rfq.rfqNumber));
    await Buyer.ok.post(`/inventory/rfq/${rfq._id}/cancel`, { reason: 'job dropped by client' });
    expect((await R.post(`${MR}/${mr._id}/close`, { reason: 'no' })).status).toBe(400);
    const both = await Promise.all([R.post(`${MR}/${mr._id}/close`, { reason: 'job dropped by client' }), R2.post(`${MR}/${mr._id}/close`, { reason: 'job dropped too' })]);
    expect(statusesOf(both)[0]).toBe(200);
    expect(both.filter((r) => r.status === 200)).toHaveLength(1);
    expect((await raw(mr)).mrStatus).toBe('closed');
    expect(await planOf(mr)).toMatchObject({ Cl1: { required: 0, toBuy: 0, toRfq: 0 }, Cl2: { required: 0, toBuy: 0, toRfq: 0 } });
    expect((await rfqFor(mr, 'Cl1', 10)).status).toBe(400);
    expect((await directPo(mr, 'Cl1', 10)).status).toBe(400);
    expect((await sendFor(mr)).status).toBe(400);
    expect((await decide(mr, { Cl2: { decision: 'approved' } })).status).toBe(400);
    expect((await sendBack(mr, ['Cl1'])).status).toBe(400);
    expect((await R.post(`${MR}/${mr._id}/close`, { reason: 'close it again' })).status).toBe(400);
    await check('closed', mr);
    expect((await R.post(`${MR}/${mr._id}/reopen`)).status).toBe(200);
    expect((await R.post(`${MR}/${mr._id}/reopen`)).status).toBe(400);
    expect((await raw(mr)).mrStatus).toBe('approved');
    expect((await planOf(mr)).Cl1.toRfq).toBe(10);
    await check('reopened', mr);
    const activity = (await R.ok.get(`/inventory/activity/mr/${mr._id}`)).entries;
    const closedEntry = activity.find((e) => /Closed/.test(e.text || ''));
    const reopenEntry = activity.find((e) => /re-opened/.test(e.text || ''));
    expect(closedEntry).toBeTruthy();
    expect(reopenEntry).toBeTruthy();
    expect(closedEntry.actor?.name).toMatch(/^(Requester|Storekeeper)/);
    expect(reopenEntry.actor?.name).toMatch(/^Requester/);
  });

  test('fixed: an MR closed while a draft PO exists: the draft PO can still be submitted and sent to the supplier', async () => {
    const mr = await submittedMr([['Closed buy', 10]]);
    await decide(mr, { 'Closed buy': { decision: 'approved' } });
    await sendFor(mr);
    const po = (await directPo(mr, 'Closed buy', 10)).body.data;
    expect(po.poStatus).toBe('draft');
    const closed = await R.post(`${MR}/${mr._id}/close`, { reason: 'job dropped by client' });
    const submitted = await Buyer.post(`/inventory/purchase-order/${po._id}/submit`);
    const sentPo = submitted.status === 200 ? await Buyer.post(`/inventory/purchase-order/${po._id}/send-to-vendor`, { sendVia: 'manual' }) : { status: 400 };
    const live = await PurchaseOrder.findById(po._id).lean();
    const mrNow = await raw(mr);
    // Expected: either the close is refused (a draft PO is still open) or the PO cannot be submitted on a closed MR
    expect({
      closeRefused: closed.status >= 400,
      submitRefused: submitted.status >= 400,
    }).not.toEqual({ closeRefused: false, submitRefused: false });
    expect({ mrStatus: mrNow.mrStatus, poStatus: live.poStatus, sent: sentPo.status }).not.toMatchObject({ mrStatus: 'closed', poStatus: 'sent_to_vendor' });
  });

  test('fixed: amend a cancelled approved+sent MR: the amendment draft carries the old "sent for RFQ" by/at and the old review stock figures', async () => {
    const mr = await submittedMr([['Amend me', 10]]);
    await decide(mr, { 'Amend me': { decision: 'approved', approvedQty: 8, reason: 'eight is enough' } });
    await sendFor(mr);
    await R.ok.post(`${MR}/${mr._id}/cancel`, { reason: 'wrong department' });
    const am = await R.ok.post(`${MR}/${mr._id}/amend`);
    const doc = await raw(am);
    expect(doc.mrStatus).toBe('draft');
    expect(doc.requisitionNo).toBe(`${mr.requisitionNo}-1`);
    expect(doc.items[0].review).toBeUndefined();
    expect(doc.reviewHistory).toEqual([]);
    expect({
      sentForRfqAt: doc.sentForRfqAt ?? null, sentForRfqBy: doc.sentForRfqBy ?? null, rfqSentAt: doc.items[0].rfqSentAt ?? null, stockAtReview: doc.items[0].stockAtReview ?? null,
    }).toEqual({ sentForRfqAt: null, sentForRfqBy: null, rfqSentAt: null, stockAtReview: null });
    expect((await R.post(`${MR}/${mr._id}/amend`)).status).toBeGreaterThanOrEqual(400);
    await submit(am);
    await decide(am, { 'Amend me': { decision: 'approved' } });
    expect((await raw(am)).items[0].rfqSendPending).toBe(true);
    expect((await sendFor(am)).status).toBe(200);
    await check('amendment sent', am);
  });
});

// ================================================================================================ E. Order increase
describe('E. Order increase → supplementary MR, undo', () => {
  const approvedMainMr = async (jobCard) => {
    const mr = await R.ok.post(`${MR}/simple-from-job-card/${idOf(jobCard)}`, {});
    await submit(mr);
    await B.ok.post(`${MR}/${mr._id}/approve`, { comment: 'approved for production' });
    await B.post(`${MR}/${mr._id}/send-for-rfq`);
    return raw(mr);
  };
  const st = (sob) => R.ok.get(`${MR}/order-increase/${idOf(sob)}`);
  const grow = (sob, who = R) => who.post(`${MR}/order-increase/${idOf(sob)}`);
  const undo = (sob) => R.post(`${MR}/order-increase/${idOf(sob)}/undo`);

  test('increase (two clicks at once: one MR) → submit → review (hold, release less) → send → RFQ blocks undo → cancel RFQ → undo → Job Card back', async () => {
    const { order, sob, jobCard } = await jobCardFromOrder({ cartons: 10000, sheets: 1750 });
    const main = await approvedMainMr(jobCard);
    const start = await cardOf(jobCard, sob);
    await R.ok.put(`/sales-order-booking/${idOf(sob)}/update-quantity`, { newQuantity: 16000, batches: [], reason: "Client Change Request", remark: "test" }); // the team's way since the merge: Order Received is locked once the Job Card exists
    expect(await st(sob)).toMatchObject({ mode: 'increase', canCreate: true, extraSheets: 1000 });
    const clicks = await Promise.all([grow(sob), grow(sob, R2)]);
    expect(statusesOf(clicks)).toEqual([201, 400]);
    const inc = clicks.find((c) => c.status === 201).body.data;
    expect(await MaterialRequisition.countDocuments({ 'supplementaryReason.category': 'order_increase', jobCard: idOf(jobCard), status: 1 })).toBe(1);
    expect(await cardOf(jobCard, sob)).toEqual({ qty: 16000, sheets: start.sheets + 1000 });
    expect(idOf(inc.parentRequisition)).toBe(idOf(main._id));
    await check('increase made', inc);
    // Draft: its paper may not go above the grown Job Card
    const pl = inc.items[0];
    expect((await R.put(`${MR}/${inc._id}`, { items: [{ ...pl, _id: idOf(pl._id), item: idOf(pl.item), quantity: 1001 }] })).status).toBe(400);
    expect((await submit(inc)).status).toBe(200);
    const name = pl.itemName;
    expect((await decide(inc, { [name]: { decision: 'hold' } })).body.data.outcome).toBe('held');
    await check('increase held', inc);
    expect((await decide(inc, { [name]: { decision: 'approved', approvedQty: 800, reason: '200 sheets left from the last run' } })).body.data.outcome).toBe('approved');
    expect((await sendFor(inc)).status).toBe(200);
    await check('increase sent', inc);
    await R.ok.put(`/sales-order-booking/${idOf(sob)}/update-quantity`, { newQuantity: 10000, batches: [], reason: "Client Change Request", remark: "test" }); // the team's way since the merge: Order Received is locked once the Job Card exists
    expect(await st(sob)).toMatchObject({ mode: 'undo', canUndo: true });
    const rfq = (await rfqFor(inc, name, 800)).body.data;
    expect(rfq?.rfqNumber).toBeTruthy();
    const blocked = await undo(sob);
    expect(blocked.status).toBe(400);
    expect(blocked.body.message).toContain(rfq.rfqNumber);
    expect(await cardOf(jobCard, sob)).toEqual({ qty: 16000, sheets: start.sheets + 1000 });
    await Buyer.ok.post(`/inventory/rfq/${rfq._id}/cancel`, { reason: 'order went back down' });
    const undone = await undo(sob);
    expect(undone.status).toBe(200);
    expect((await raw(inc)).mrStatus).toBe('cancelled');
    expect(await cardOf(jobCard, sob)).toEqual(start);
    expect((await undo(sob)).status).toBe(400);
    expect((await raw(main)).mrStatus).toBe('approved');
    await check('increase undone', main);
  });

  test('increase MR rejected by the approver, order back down → undo deletes it; Job Card back', async () => {
    const { order, sob, jobCard } = await jobCardFromOrder({ cartons: 12000, sheets: 2100 });
    await approvedMainMr(jobCard);
    const start = await cardOf(jobCard, sob);
    await R.ok.put(`/sales-order-booking/${idOf(sob)}/update-quantity`, { newQuantity: 18000, batches: [], reason: "Client Change Request", remark: "test" }); // the team's way since the merge: Order Received is locked once the Job Card exists
    const inc = (await grow(sob)).body.data;
    await submit(inc);
    expect((await decide(inc, { [inc.items[0].itemName]: { decision: 'rejected', reason: 'client not confirmed' } })).body.data.outcome).toBe('rejected');
    await R.ok.put(`/sales-order-booking/${idOf(sob)}/update-quantity`, { newQuantity: 12000, batches: [], reason: "Client Change Request", remark: "test" }); // the team's way since the merge: Order Received is locked once the Job Card exists
    expect((await undo(sob)).status).toBe(200);
    expect((await R.get(`${MR}/${inc._id}`)).status).toBe(404);
    expect(await cardOf(jobCard, sob)).toEqual(start);
    await check('rejected increase undone');
  });

  test('fixed: undo of two increases is not all-or-nothing: the older MR gets an RFQ while the undo runs → newest cancelled, Job Card half shrunk', async () => {
    const { order, sob, jobCard } = await jobCardFromOrder({ cartons: 10000, sheets: 1750 });
    await approvedMainMr(jobCard);
    const start = await cardOf(jobCard, sob);
    await R.ok.put(`/sales-order-booking/${idOf(sob)}/update-quantity`, { newQuantity: 16000, batches: [], reason: "Client Change Request", remark: "test" }); // the team's way since the merge: Order Received is locked once the Job Card exists
    const inc1 = (await grow(sob)).body.data;
    await submit(inc1);
    await decide(inc1, { [inc1.items[0].itemName]: { decision: 'approved' } });
    await sendFor(inc1);
    await R.ok.put(`/sales-order-booking/${idOf(sob)}/update-quantity`, { newQuantity: 19000, batches: [], reason: "Client Change Request", remark: "test" }); // the team's way since the merge: Order Received is locked once the Job Card exists
    const inc2 = (await grow(sob)).body.data;
    const top = await cardOf(jobCard, sob);
    expect(top.qty).toBe(19000);
    await R.ok.put(`/sales-order-booking/${idOf(sob)}/update-quantity`, { newQuantity: 10000, batches: [], reason: "Client Change Request", remark: "test" }); // the team's way since the merge: Order Received is locked once the Job Card exists
    expect(await st(sob)).toMatchObject({ mode: 'undo', canUndo: true });
    // The buyer raises an RFQ for the older increase MR at the moment the undo reaches it (between the undo's check and its cancel)
    const real = Object.getPrototypeOf(mrService).cancel;
    let injected = false;
    const spy = jest.spyOn(mrService, 'cancel').mockImplementation(async (id, ...rest) => {
      if (String(id) === idOf(inc1) && !injected) {
        injected = true;
        const r = await rfqFor(inc1, inc1.items[0].itemName, 1000);
        expect(r.status).toBe(201);
      }
      return real.call(mrService, id, ...rest);
    });
    let res;
    try {
      res = await undo(sob);
    } finally {
      spy.mockRestore();
    }
    expect(injected).toBe(true);
    const after = { status: res.status, inc2: (await raw(inc2)).mrStatus, inc1: (await raw(inc1)).mrStatus, card: await cardOf(jobCard, sob) };
    // Expected (all or nothing): refused and nothing changed: both MRs open, the Job Card still at 19,000
    expect(after).toEqual({ status: 400, inc2: 'draft', inc1: 'approved', card: top });
    expect(start.qty).toBe(10000);
  });
});

// ================================================================================================ F. Permissions
describe('F. Permissions (real permission keys from the routes)', () => {
  let requester; let approver; let buyer;
  beforeAll(async () => {
    requester = { user: await makeUser({ name: 'Onlystore', permissions: ['materialRequisition_create', 'materialRequisition_read', 'materialRequisition_update'] }) };
    requester.api = counted(api(requester.user));
    approver = { user: await makeUser({ name: 'Onlyapprover', permissions: ['materialRequisition_approve'] }) };
    approver.api = counted(api(approver.user));
    buyer = { user: await makeUser({ name: 'Onlybuyer', permissions: ['vendorRFQ_create', 'vendorRFQ_read'] }) };
    buyer.api = counted(api(buyer.user));
  });

  test('a store user with only MR create / read / update cannot review, approve, reject, send, undo, send back, cancel or delete', async () => {
    const S = requester.api;
    const mr = await draftMr([['Perm item', 5], ['Perm two', 5]], S);
    expect((await S.ok.put(`${MR}/${mr._id}`, { remarks: 'edited by store' })).remarks).toBe('edited by store');
    expect((await S.post(`${MR}/${mr._id}/submit`)).status).toBe(200);
    const fresh = await raw(mr);
    const lines = fresh.items.map((l) => ({ lineId: idOf(l._id), decision: 'approved' }));
    const tries = {
      reviewLines: await S.post(`${MR}/${mr._id}/review-lines`, { lines }),
      approve: await S.post(`${MR}/${mr._id}/approve`, { comment: 'approve myself' }),
      reject: await S.post(`${MR}/${mr._id}/reject`, { reason: 'reject it myself please' }),
      sendForRfq: await S.post(`${MR}/${mr._id}/send-for-rfq`),
      undoSend: await S.post(`${MR}/${mr._id}/undo-send`, { lineIds: [lines[0].lineId] }),
      sendBack: await S.post(`${MR}/${mr._id}/send-back`, { lineIds: [lines[0].lineId], reason: 'send back by store' }),
      reviewQueue: await S.get(`${MR}/review-queue`),
      reviewStats: await S.get(`${MR}/review-stats`),
      cancel: await S.post(`${MR}/${mr._id}/cancel`, { reason: 'cancel by store user' }),
      delete: await S.delete(`${MR}/${mr._id}`),
      rfq: await S.post('/inventory/rfq', { materialRequisition: mr._id, validUntil: day(5), suppliers: [{ supplier: idOf(supplier) }], items: [{ itemType: 'other', itemName: 'Perm item', quantity: 5, unit: 'Nos', mrItemIndex: 0 }] }),
    };
    Object.entries(tries).forEach(([name, r]) => expect({ name, status: r.status }).toEqual({ name, status: 403 }));
    const doc = await raw(mr);
    expect(doc.mrStatus).toBe('pending_approval');
    expect(doc.reviewHistory).toEqual([]);
    await check('store-only user refused', mr);
  });

  test('an approver with only the approve permission: opens and decides; cannot create, edit, submit, cancel, close or send back', async () => {
    const P = approver.api;
    const mr = await submittedMr([['Ap1', 5]]);
    expect((await P.get(`${MR}/${mr._id}`)).status).toBe(200);
    expect((await P.get(`${MR}/review-queue`, { reviewStatus: 'pending' })).status).toBe(200);
    expect((await P.post(MR, { origin: 'advance_purchase', purpose: { category: 'safety_stock' }, requiredDate: day(5), items: [{ itemType: 'other', itemName: 'x', quantity: 1, unit: 'Nos' }] })).status).toBe(403);
    expect((await P.put(`${MR}/${mr._id}`, { remarks: 'approver edit' })).status).toBe(403);
    expect((await P.post(`${MR}/${mr._id}/submit`)).status).toBe(403);
    expect((await decide(mr, { Ap1: { decision: 'approved' } }, P)).status).toBe(200);
    expect((await sendFor(mr, null, P)).status).toBe(200);
    expect((await P.post(`${MR}/${mr._id}/cancel`, { reason: 'approver cancels' })).status).toBe(403);
    expect((await P.post(`${MR}/${mr._id}/close`, { reason: 'approver closes' })).status).toBe(403);
    expect((await sendBack(mr, ['Ap1'], 'approver sends back', P)).status).toBe(403);
    expect(String((await raw(mr)).reviewHistory.at(-1).by)).toBe(approver.user.id);
    await check('approver-only', mr);
  });

  test('a buyer with RFQ rights: sends back; cannot review, send for RFQ or undo the send', async () => {
    const Y = buyer.api;
    const mr = await submittedMr([['By1', 5]]);
    expect((await decide(mr, { By1: { decision: 'approved' } }, Y)).status).toBe(403);
    await decide(mr, { By1: { decision: 'approved' } });
    expect((await sendFor(mr, null, Y)).status).toBe(403);
    await sendFor(mr);
    expect((await undoSend(mr, ['By1'], Y)).status).toBe(403);
    expect((await sendBack(mr, ['By1'], 'buyer: price doubled', Y)).status).toBe(200);
    expect(String((await raw(mr)).reviewHistory.at(-1).by)).toBe(buyer.user.id);
    await check('buyer send back', mr);
  });

  test('observation: the store user (update permission) can close an approved MR and re-open one the buyer side closed', async () => {
    const S = requester.api;
    const mr = await submittedMr([['Store closes', 5]]);
    await decide(mr, { 'Store closes': { decision: 'approved' } });
    expect((await S.post(`${MR}/${mr._id}/close`, { reason: 'store closes it' })).status).toBe(200);
    expect((await S.post(`${MR}/${mr._id}/reopen`)).status).toBe(200);
    await check('store closes / reopens', mr);
  });
});

// ================================================================================================ G. Traceability
describe('G. Traceability: who did what, when', () => {
  test('fixed: the activity timeline shows a buyer\'s "Send back" and an approver\'s "Undo send" as "resubmitted this for review"', async () => {
    const mr = await submittedMr([['Trace1', 5], ['Trace2', 5]]);
    await decide(mr, { Trace1: { decision: 'approved' }, Trace2: { decision: 'approved' } });
    await sendFor(mr);
    await sendBack(mr, ['Trace1'], 'rate doubled, confirm quantity');
    await undoSend(mr, ['Trace2']);
    const { entries } = await R.ok.get(`/inventory/activity/mr/${mr._id}`);
    const back = entries.find((e) => /Sent back to Review/.test(e.comment || ''));
    const undone = entries.find((e) => /Taken back from the RFQ list/.test(e.comment || ''));
    expect(back?.actor?.name).toMatch(/^Buyer/);
    expect({
      backType: back?.type ?? null, backSaysResubmitted: /resubmitted/.test(back?.text || ''), undoShown: !!undone, undoType: undone?.type ?? null,
    }).toEqual({ backType: 'sent_back', backSaysResubmitted: false, undoShown: true, undoType: 'send_undone' });
  });

  test('an MR submitted by another store user is shown as submitted by that user', async () => {
    const mr = await draftMr([['Proxy submit', 3]]);
    expect((await submit(mr, R2)).status).toBe(200);
    const { entries } = await R.ok.get(`/inventory/activity/mr/${mr._id}`);
    const submitted = entries.find((e) => e.type === 'submitted');
    expect(submitted).toBeTruthy();
    expect(submitted.actor?.name).toMatch(/^Storekeeper/);
  });

  test('a long back-and-forth leaves a complete history: every action with its user, in order', async () => {
    const mr = await submittedMr([['Hist1', 10], ['Hist2', 10]]);
    await decide(mr, { Hist1: { decision: 'hold' }, Hist2: { decision: 'hold' } });
    await decide(mr, { Hist1: { decision: 'approved' }, Hist2: { decision: 'hold' } }, C);
    await sendFor(mr);
    await decide(mr, { Hist2: { decision: 'rejected', reason: 'supplier closed down' } });
    await R.ok.post(`${MR}/${mr._id}/rejected-lines`, { lines: [{ lineId: lineId(await raw(mr), 'Hist2'), action: 'resubmit', quantity: 6 }] });
    await decide(mr, { Hist2: { decision: 'approved' } }, C);
    await sendFor(mr, ['Hist2']);
    await sendBack(mr, ['Hist1'], 'rate doubled, confirm quantity');
    await decide(mr, { Hist1: { decision: 'approved', approvedQty: 4, reason: 'four at the new rate' } });
    await undoSend(mr, ['Hist2']);
    await sendFor(mr);
    const doc = await raw(mr);
    const who = { [users.B.id]: 'B', [users.C.id]: 'C', [users.R.id]: 'R', [users.Buyer.id]: 'Buyer' };
    expect(doc.reviewHistory.map((h) => [h.action, who[String(h.by)]])).toEqual([
      ['held', 'B'], ['approved', 'C'], ['sent_for_rfq', 'B'], ['hold_released', 'B'], ['rejected_lines_resubmitted', 'R'],
      ['lines_reviewed', 'C'], ['sent_for_rfq', 'B'], ['sent_back', 'Buyer'], ['lines_reviewed', 'B'], ['send_undone', 'B'], ['sent_for_rfq', 'B'],
    ]);
    const times = doc.reviewHistory.map((h) => new Date(h.at).getTime());
    expect([...times].sort((a, b) => a - b)).toEqual(times);
    expect(await planOf(mr)).toEqual({ Hist1: { need: 4, required: 4, toBuy: 4, toRfq: 4 }, Hist2: { need: 6, required: 6, toBuy: 6, toRfq: 6 } });
    await check('long history', mr);
  });
});
