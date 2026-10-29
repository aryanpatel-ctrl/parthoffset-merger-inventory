/**
 * Fixes on the MR stage (MR → Review → Send for RFQ, close, order increase), through the HTTP API on the in-memory
 * database. Each test asserts the behaviour the fix gives, including the races (Promise.all) that used to leave the
 * MR's counters stale or let two opposite actions both succeed:
 *   1. close refused while a draft PO (not sent yet) or an open RFQ exists, naming them
 *   2. two lines sent for RFQ at once: the MR's "waiting for Send for RFQ" follows its lines
 *   3. two lines sent back at once: linesInReview counts both
 *   4. send back vs undo send, and the same line sent back twice: exactly one wins
 *   5. hold vs reject by two approvers (and a stale page): the second is refused, naming who decided
 *   6. undo of two order increases: all or nothing
 *   7. amendment of an order-increase MR: carries no increase and never shrinks the Job Card
 *   8. submit: claim and save in one transaction
 *   9. self reject refused (unless the self-approval setting is on); a rejected MR is deleted, not cancelled; a Job
 *      Card MR stock covers does not wait for a Send for RFQ
 *  10. connections: gate entries and stock ledger movements of the MR's POs
 *  11. releasing a held line: the decision and what follows it commit together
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
const poService = require('../../modules/inventory/services/purchaseOrder.service');

const { MaterialRequisition, VendorRFQ, PurchaseOrder } = fx.models;

beforeAll(db.connect);
afterAll(db.disconnect);

const day = (n) => new Date(Date.now() + n * 864e5).toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' });
const idOf = (v) => String(v?._id || v);
const rowsOf = (r) => (Array.isArray(r) ? r : r?.data || r?.rows || []);
const MR = '/inventory/material-requisition';

let R; let B; let C; let Buyer; let Buyer2;
let users;
let supplier; let paperSupplier;
let masters;

beforeAll(async () => {
  users = {
    R: await makeUser({ name: 'Requester', superAdmin: true }),
    B: await makeUser({ name: 'Approver', superAdmin: true }),
    C: await makeUser({ name: 'Approvertwo', superAdmin: true }),
    Buyer: await makeUser({ name: 'Buyer', superAdmin: true }),
    Buyer2: await makeUser({ name: 'Buyertwo', superAdmin: true }),
  };
  R = api(users.R); B = api(users.B); C = api(users.C); Buyer = api(users.Buyer); Buyer2 = api(users.Buyer2);
  supplier = await Supplier.create({ supplierName: 'Fix Supplier', gstRegistrationType: 'unregistered', state: 'Gujarat', status: 1 });
  paperSupplier = await Supplier.create({ supplierName: 'Fix Paper Mill', gstRegistrationType: 'unregistered', state: 'Gujarat', status: 1, itemTypes: ['paper'] });
  masters = {
    client: await Client.create({ clientCode: 'FIX01', clientName: 'Fix Pharma Pvt Ltd', officeAddress: 'Ahmedabad', status: 1 }),
    product: await Product.create({ productName: 'Fix 500 mg Carton', status: 1 }),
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
const draftMr = (items, who = R) => who.ok.post(MR, {
  origin: 'advance_purchase', purpose: { category: 'safety_stock', text: 'buffer' }, requestingDepartment: 'production',
  requiredDate: day(10), items: items.map(([itemName, quantity]) => ({ itemType: 'other', itemName, quantity, unit: 'Nos' })),
});
const raw = (mr) => MaterialRequisition.findById(idOf(mr)).lean();
const submit = (mr, who = R) => who.post(`${MR}/${idOf(mr)}/submit`);
const submittedMr = async (items) => { const mr = await draftMr(items); expect((await submit(mr)).status).toBe(200); return raw(mr); };
const lineId = (mr, name) => idOf(mr.items.find((l) => l.itemName === name)._id);
const decide = async (mr, decisions, who = B, extra = {}) => {
  const fresh = await raw(mr);
  return who.post(`${MR}/${idOf(mr)}/review-lines`, { ...extra, lines: Object.entries(decisions).map(([name, d]) => ({ lineId: lineId(fresh, name), ...d })) });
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
const approvedSent = async (items) => {
  const mr = await submittedMr(items);
  expect((await decide(mr, Object.fromEntries(items.map(([n]) => [n, { decision: 'approved' }])))).status).toBe(200);
  expect((await sendFor(mr)).status).toBe(200);
  return raw(mr);
};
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
const statusesOf = (results) => results.map((r) => r.status).sort();
const winners = (results) => results.filter((r) => r.status === 200).length;

/** The MR's counters always match its lines (the state every race below must leave) */
const countersMatch = async (label, mr) => {
  const doc = await raw(mr);
  const decision = (l) => l.review?.decision || null;
  expect({ label, awaitingRfqSend: !!doc.awaitingRfqSend, linesInReview: doc.linesInReview || 0 }).toEqual({
    label, awaitingRfqSend: doc.items.some((l) => l.rfqSendPending === true), linesInReview: doc.items.filter((l) => decision(l) === 'pending').length,
  });
  // A line in review never waits for a Send for RFQ at the same time
  doc.items.forEach((l) => expect({ label, line: l.itemName, both: decision(l) === 'pending' && l.rfqSendPending === true }).toEqual({ label, line: l.itemName, both: false }));
  (doc.reviewHistory || []).forEach((h) => expect({ label, by: !!h.by, at: !!h.at }).toEqual({ label, by: true, at: true }));
  await expectConsistent(label);
  return doc;
};

// A Sales Order all the way to its Job Card (Order → SOB → ArtWork → Job Sheet → Job Card)
let orderSeq = 0;
const jobCardFromOrder = async ({ cartons = 10000, sheets = 1750, gsm = 300 } = {}) => {
  orderSeq += 1;
  const tag = `FX${orderSeq}`;
  const id = (x) => idOf(x);
  const created = await R.ok.post('/order-received', {
    date: new Date(Date.now() - 60e3).toISOString(), orderMode: id(masters.email), client: id(masters.client), products: [id(masters.product)],
    category: id(masters.box), paperType: id(masters.artCard), poNo: `FIX/PO/${tag}`, poDate: new Date(Date.now() - 864e5).toISOString(),
    gsm, totalQuantity: cartons, deliveryAt: 'office', deliveryAtAddress: 'Fix Pharma, Ahmedabad', isBatchRequired: 'false',
    artWorkNumber: `AW-${tag}`, extraNotes: 'carton',
  });
  const order = Array.isArray(created) ? created[0] : created;
  await R.ok.patch(`/order-received/${id(order)}`, { orderReceivedStatus: 'complete' });
  const sobRes = await R.ok.get(`/sales-order-booking/by-order/${id(order)}`);
  const sob = rowsOf(sobRes)[0] || sobRes;
  const front = { colors: { c: true, m: true, y: true, k: true, pantone: true }, pantoneInkCodes: [id(masters.p186)] };
  const back = { colors: { c: false, m: false, y: false, k: true, pantone: false }, pantoneInkCodes: [] };
  await R.ok.patch(`/sales-order-booking/${id(sob)}`, {
    sizeInMm: '125x60x70', boxStyle: 'Crash Lock Bottom', artWork: 'new', printingFrontSide: front, printingBackSide: back,
    frontLamination: ['Gloss Thermal'], backLamination: [], foilsFrontSide: 'no', foilsBackSide: 'no',
    dieCut: 'yes', emboss: 'no', cutting: 'yes', folding: 'yes', pesting: 'Side+Bottom', salesOrderBookingStatus: 'complete',
  });
  const awRes = await R.ok.get(`/art-work/by-sob/${id(sob)}`);
  const artWork = rowsOf(awRes)[0] || awRes;
  await R.ok.patch(`/art-work/${id(artWork)}`, { artWorkStatus: 'complete', sendForApproval: { status: 'no' }, correctionInformation: { correctionRequire: 'no', markAsFinalRevision: false } });
  const sheet = await R.ok.post('/job-sheet-preparation', {
    jobCardNo: `JC-FX-${3000 + orderSeq}`, category: id(masters.box), paperType: id(masters.artCard), artWork: [id(artWork)],
    jobPaperSize: '23x36', jobSheetQuantity: String(sheets - Math.round(sheets * 0.05)), quality: 'Art Card', mill: 'ITC', totalSheet: sheets, wastage: Math.round(sheets * 0.05),
    printingFrontSide: front, printingBackSide: back,
    frontImage: 'https://res.cloudinary.com/demo/image/upload/job-sheet-front.jpg', // required since the merge (team rule)
    artWorkDetails: [{
      productId: id(masters.product), sobNo: sob.sobNo, artWorkNo: `AW-${tag}`, clientName: masters.client.clientName, poNo: `FIX/PO/${tag}`,
      productName: masters.product.productName, paper: 'Art Card', gsm, ups: 6, orderQuantity: cartons, productionQty: cartons, pendingQty: 0,
      printingFrontSide: front, printingBackSide: back, frontPantoneInkCode: [id(masters.p186)], backPantoneInkCode: [], artWorkStatus: 'complete',
    }],
  });
  await R.ok.patch(`/job-sheet-preparation/${id(sheet)}`, { jobSheetStatus: 'complete' });
  const made = await R.ok.post(`/job-sheet-preparation/create-job-card/${id(sheet)}`, {});
  return { order, sob, jobCard: made.jobCard || made };
};
const cardOf = async (jobCard, sob) => {
  const jc = await JobCardGenerate.findById(idOf(jobCard)).lean();
  return { qty: jc.artWorkDetails.find((a) => a.sobNo === sob.sobNo).orderQuantity, sheets: jc.totalSheet };
};
const approvedMainMr = async (jobCard) => {
  const mr = await R.ok.post(`${MR}/simple-from-job-card/${idOf(jobCard)}`, {});
  await submit(mr);
  await B.ok.post(`${MR}/${mr._id}/approve`, { comment: 'approved for production' });
  await B.post(`${MR}/${mr._id}/send-for-rfq`);
  return raw(mr);
};
const grow = (sob, who = R) => who.post(`${MR}/order-increase/${idOf(sob)}`);
const undo = (sob) => R.post(`${MR}/order-increase/${idOf(sob)}/undo`);
let jcSeq = 0;
const simpleJobCard = async (totalSheet, gsm) => {
  jcSeq += 1;
  const sheet = await JobSheetPreparation.create({ jobCardNo: `JC-FXS-${jcSeq}`, status: 1 });
  return JobCardGenerate.create({ jobCardNo: sheet._id, status: 1, jobCardStatus: 'pending', quality: 'Art Card', gsm, mill: 'ITC', sheetSize: '23x36', totalSheet });
};

// ================================================================================================ 1. close
describe('1. Close: refused while something not sent to the supplier still buys for it', () => {
  test('a draft PO blocks the close (named); deleted → closed; the draft cannot come back on the closed MR', async () => {
    const mr = await approvedSent([['Close glue', 10]]);
    const po = (await directPo(mr, 'Close glue', 10)).body.data;
    expect(po.poStatus).toBe('draft');
    const refused = await R.post(`${MR}/${mr._id}/close`, { reason: 'job dropped by client' });
    expect(refused.status).toBe(400);
    expect(refused.body.message).toMatch(/a draft PO not sent yet \(Draft PO\)\. Delete it or send it first/);
    expect((await raw(mr)).mrStatus).toBe('approved');
    await Buyer.ok.delete(`/inventory/purchase-order/${po._id}`);
    expect((await R.post(`${MR}/${mr._id}/close`, { reason: 'job dropped by client' })).status).toBe(200);
    expect((await directPo(mr, 'Close glue', 10)).status).toBe(400);
    await expectConsistent('closed after the draft was deleted');
  });

  test('race ×3: close and draft PO create at the same moment never leave a closed MR with a live draft PO', async () => {
    for (let k = 0; k < 3; k += 1) {
      // eslint-disable-next-line no-await-in-loop
      const mr = await approvedSent([[`Close race ${k}`, 10]]);
      // eslint-disable-next-line no-await-in-loop
      const [closed, po] = await Promise.all([R.post(`${MR}/${mr._id}/close`, { reason: 'job dropped by client' }), directPo(mr, `Close race ${k}`, 10)]);
      [closed, po].forEach((r) => expect(r.status).toBeLessThan(500));
      // eslint-disable-next-line no-await-in-loop
      const live = await PurchaseOrder.countDocuments({ materialRequisition: mr._id, status: { $ne: 2 }, poStatus: 'draft' });
      // eslint-disable-next-line no-await-in-loop
      const doc = await raw(mr);
      expect({ k, closedWithDraft: doc.mrStatus === 'closed' && live > 0 }).toEqual({ k, closedWithDraft: false });
      expect({ k, wins: [closed, po].filter((r) => r.status < 300).length }).toEqual({ k, wins: 1 });
    }
  });
});

// ================================================================================================ 2-4. send / send back / undo races
describe('2-4. Send for RFQ, send back, undo send at the same moment', () => {
  test('two different lines sent for RFQ at once (×4): both sent, nothing left "waiting for Send for RFQ"', async () => {
    for (let k = 0; k < 4; k += 1) {
      // eslint-disable-next-line no-await-in-loop
      const mr = await submittedMr([[`U1-${k}`, 4], [`U2-${k}`, 4]]);
      // eslint-disable-next-line no-await-in-loop
      await decide(mr, { [`U1-${k}`]: { decision: 'approved' }, [`U2-${k}`]: { decision: 'approved' } });
      // eslint-disable-next-line no-await-in-loop
      const both = await Promise.all([sendFor(mr, [`U1-${k}`]), sendFor(mr, [`U2-${k}`], C)]);
      expect(statusesOf(both)).toEqual([200, 200]);
      // eslint-disable-next-line no-await-in-loop
      const doc = await countersMatch(`send two lines ${k}`, mr);
      expect(doc.awaitingRfqSend).toBe(false);
      expect(doc.reviewHistory.filter((h) => h.action === 'sent_for_rfq')).toHaveLength(2);
    }
  });

  test('two lines sent back at once by two buyers (×4): both in Review, linesInReview 2', async () => {
    for (let k = 0; k < 4; k += 1) {
      // eslint-disable-next-line no-await-in-loop
      const mr = await approvedSent([[`V1-${k}`, 4], [`V2-${k}`, 4]]);
      // eslint-disable-next-line no-await-in-loop
      const both = await Promise.all([sendBack(mr, [`V1-${k}`], 'rate went up a lot'), sendBack(mr, [`V2-${k}`], 'supplier stopped this', Buyer2)]);
      expect(statusesOf(both)).toEqual([200, 200]);
      // eslint-disable-next-line no-await-in-loop
      const doc = await countersMatch(`send back two lines ${k}`, mr);
      expect(doc.linesInReview).toBe(2);
    }
  });

  test('the same line sent back twice at once (×6): one send back, one history entry, one trail entry', async () => {
    for (let k = 0; k < 6; k += 1) {
      // eslint-disable-next-line no-await-in-loop
      const mr = await approvedSent([[`Race ${k}`, 10]]);
      // eslint-disable-next-line no-await-in-loop
      const rs = await Promise.all([sendBack(mr, [`Race ${k}`], 'race one please'), sendBack(mr, [`Race ${k}`], 'race two please', Buyer2)]);
      expect({ k, statuses: statusesOf(rs) }).toEqual({ k, statuses: [200, 400] });
      expect(rs.find((r) => r.status === 400).body.message).toMatch(/in Review already/);
      // eslint-disable-next-line no-await-in-loop
      const doc = await countersMatch(`send back twice ${k}`, mr);
      expect(doc.reviewHistory.filter((h) => h.action === 'sent_back')).toHaveLength(1);
      expect(doc.items[0].rejectionLog.map((e) => e.event)).toEqual(['sent_back']);
    }
  });

  test('send back vs undo send at once (×6): exactly one wins; the line is never "in Review" and "waiting to send" at once', async () => {
    const outcomes = { sentBack: 0, undone: 0 };
    for (let k = 0; k < 6; k += 1) {
      // eslint-disable-next-line no-await-in-loop
      const mr = await approvedSent([[`Race undo ${k}`, 10]]);
      // eslint-disable-next-line no-await-in-loop
      const [back, und] = await Promise.all([sendBack(mr, [`Race undo ${k}`], 'race one please'), undoSend(mr, [`Race undo ${k}`])]);
      expect({ k, wins: winners([back, und]) }).toEqual({ k, wins: 1 });
      [back, und].forEach((r) => expect(r.status).toBeLessThan(500));
      // eslint-disable-next-line no-await-in-loop
      const doc = await countersMatch(`send back vs undo ${k}`, mr);
      const line = doc.items[0];
      if (back.status === 200) {
        outcomes.sentBack += 1;
        expect({ decision: line.review?.decision, pending: line.rfqSendPending }).toEqual({ decision: 'pending', pending: false });
      } else {
        outcomes.undone += 1;
        expect({ decision: line.review?.decision || null, pending: line.rfqSendPending }).toEqual({ decision: 'approved', pending: true });
      }
    }
    expect(outcomes.sentBack + outcomes.undone).toBe(6);
  });
});

// ================================================================================================ 5. two approvers
describe('5. Two approvers decide at the same moment: the second is refused, naming the first', () => {
  test('hold vs reject (×6): one decision, the other told who decided', async () => {
    for (let k = 0; k < 6; k += 1) {
      // eslint-disable-next-line no-await-in-loop
      const mr = await submittedMr([[`Hold race ${k}`, 5]]);
      // eslint-disable-next-line no-await-in-loop
      const res = await Promise.all([decide(mr, { [`Hold race ${k}`]: { decision: 'hold' } }, B), decide(mr, { [`Hold race ${k}`]: { decision: 'rejected', reason: 'not needed now' } }, C)]);
      expect({ k, statuses: statusesOf(res) }).toEqual({ k, statuses: [200, 400] });
      const lost = res.find((r) => r.status === 400);
      expect(lost.body.message).toMatch(/was just (put on hold|rejected) by Approver/);
      // eslint-disable-next-line no-await-in-loop
      const doc = await countersMatch(`hold vs reject ${k}`, mr);
      expect(doc.reviewHistory).toHaveLength(1);
      expect(doc.mrStatus).toBe(doc.reviewHistory[0].action === 'held' ? 'under_review' : 'rejected');
    }
  });

  test('hold (per line) vs whole-MR reject / approve at once: one decision', async () => {
    for (const [k, other] of [[0, 'reject'], [1, 'approve'], [2, 'reject'], [3, 'approve']]) {
      // eslint-disable-next-line no-await-in-loop
      const mr = await submittedMr([[`Whole race ${k}`, 5]]);
      const body = other === 'reject' ? { reason: 'not needed any more now' } : { comment: 'approve all of it' };
      // eslint-disable-next-line no-await-in-loop
      const res = await Promise.all([decide(mr, { [`Whole race ${k}`]: { decision: 'hold' } }, B), C.post(`${MR}/${mr._id}/${other}`, body)]);
      expect({ k, other, wins: winners(res) }).toEqual({ k, other, wins: 1 });
      // eslint-disable-next-line no-await-in-loop
      expect((await raw(mr)).reviewHistory).toHaveLength(1);
      // eslint-disable-next-line no-await-in-loop
      await countersMatch(`hold vs ${other} ${k}`, mr);
    }
  });

  test('a decision from a page loaded before someone else\'s step (reviewVersion) is refused, naming them; reloaded it goes through', async () => {
    const mr = await submittedMr([['Stale page', 5]]);
    const loaded = (await raw(mr)).reviewHistory.length;
    expect((await decide(mr, { 'Stale page': { decision: 'hold' } }, C)).status).toBe(200);
    const stale = await decide(mr, { 'Stale page': { decision: 'approved' } }, B, { reviewVersion: loaded });
    expect(stale.status).toBe(400);
    expect(stale.body.message).toMatch(/was just put on hold by Approvertwo .*Reload it/);
    expect((await raw(mr)).items[0].review.decision).toBe('hold');
    const fresh = await decide(mr, { 'Stale page': { decision: 'approved' } }, B, { reviewVersion: (await raw(mr)).reviewHistory.length });
    expect(fresh.status).toBe(200);
    await countersMatch('stale page', mr);
  });
});

// ================================================================================================ 6-7. order increase
describe('6-7. Order increase: undo all or nothing; an amendment never shrinks the Job Card', () => {
  test('undo of two increases: the second MR cannot be cancelled → refused, nothing changed (newest MR open, Job Card at the top)', async () => {
    const { order, sob, jobCard } = await jobCardFromOrder({ cartons: 10000, sheets: 1750 });
    await approvedMainMr(jobCard);
    await R.ok.put(`/sales-order-booking/${idOf(sob)}/update-quantity`, { newQuantity: 16000, batches: [], reason: "Client Change Request", remark: "test" }); // the team's way since the merge: Order Received is locked once the Job Card exists
    const inc1 = (await grow(sob)).body.data;
    await submit(inc1);
    await decide(inc1, { [inc1.items[0].itemName]: { decision: 'approved' } });
    await sendFor(inc1);
    await R.ok.put(`/sales-order-booking/${idOf(sob)}/update-quantity`, { newQuantity: 19000, batches: [], reason: "Client Change Request", remark: "test" }); // the team's way since the merge: Order Received is locked once the Job Card exists
    const inc2 = (await grow(sob)).body.data;
    const top = await cardOf(jobCard, sob);
    await R.ok.put(`/sales-order-booking/${idOf(sob)}/update-quantity`, { newQuantity: 10000, batches: [], reason: "Client Change Request", remark: "test" }); // the team's way since the merge: Order Received is locked once the Job Card exists
    // The older one's cancel fails after the newest one was cancelled (in the same transaction)
    const real = Object.getPrototypeOf(mrService).cancel;
    const spy = jest.spyOn(mrService, 'cancel').mockImplementation(async (id, ...rest) => {
      if (String(id) === idOf(inc1)) throw require('../../core/utils/ApiError').badRequest('refused for the test');
      return real.call(mrService, id, ...rest);
    });
    let res;
    try {
      res = await undo(sob);
    } finally {
      spy.mockRestore();
    }
    expect(res.status).toBe(400);
    expect({ inc2: (await raw(inc2)).mrStatus, inc1: (await raw(inc1)).mrStatus, card: await cardOf(jobCard, sob) }).toEqual({ inc2: 'draft', inc1: 'approved', card: top });
    expect(await mongoose.model('OutboxEvent').countDocuments({ type: 'jobCard.mrCancelled', 'payload.mrId': { $in: [inc1._id, inc2._id].map((x) => new mongoose.Types.ObjectId(idOf(x))) } })).toBe(0);
    // An RFQ on the older one: refused before anything changes, naming it
    const rfq = (await rfqFor(inc1, inc1.items[0].itemName, 1000)).body.data;
    const blocked = await undo(sob);
    expect(blocked.status).toBe(400);
    expect(blocked.body.message).toContain(rfq.rfqNumber);
    expect(await cardOf(jobCard, sob)).toEqual(top);
    // RFQ cancelled: the undo goes through, both MRs off, the Job Card back
    await Buyer.ok.post(`/inventory/rfq/${rfq._id}/cancel`, { reason: 'order went back down' });
    expect((await undo(sob)).status).toBe(200);
    expect({ inc2: (await raw(inc2)).mrStatus, inc1: (await raw(inc1)).mrStatus, qty: (await cardOf(jobCard, sob)).qty }).toEqual({ inc2: 'cancelled', inc1: 'cancelled', qty: 10000 });
    await expectConsistent('increases undone');
  });

  test('double click on "Create supplementary MR" while the Job Card also lacks sheets: one MR; the stale second click is refused, never a silent "missing sheets" MR (chaos seed 110)', async () => {
    const { order, sob, jobCard } = await jobCardFromOrder({ cartons: 10000, sheets: 1750 });
    await approvedMainMr(jobCard);
    // The Job Card already needs 500 sheets more than its MRs ask (e.g. raised by hand)
    await JobCardGenerate.updateOne({ _id: idOf(jobCard) }, { $inc: { totalSheet: 500, jobSheetQuantity: 500 } });
    await R.ok.put(`/sales-order-booking/${idOf(sob)}/update-quantity`, { newQuantity: 12000, batches: [], reason: "Client Change Request", remark: "test" }); // the team's way since the merge: Order Received is locked once the Job Card exists
    const shown = (await R.ok.get(`${MR}/order-increase/${idOf(sob)}`));
    expect({ mode: shown.mode, to: shown.to, extraSheets: shown.extraSheets }).toEqual({ mode: 'increase', to: 12000, extraSheets: 334 });
    const expected = { mode: shown.mode, to: shown.to, extraSheets: shown.extraSheets };
    const before = await MaterialRequisition.countDocuments({ jobCard: idOf(jobCard), mrType: 'supplementary' });
    const [a, b] = await Promise.all([R.post(`${MR}/order-increase/${idOf(sob)}`, { expected }), R.post(`${MR}/order-increase/${idOf(sob)}`, { expected })]);
    expect([a.status, b.status].sort()).toEqual([201, 409]);
    expect([a, b].find((r) => r.status === 409).body.message).toMatch(/changed in the meantime.*Reload/);
    expect(await MaterialRequisition.countDocuments({ jobCard: idOf(jobCard), mrType: 'supplementary' })).toBe(before + 1);
    expect(await cardOf(jobCard, sob)).toEqual({ qty: 12000, sheets: 1750 + 500 + 334 });
    // Reloaded, the page shows the missing sheets; that click (what it shows) goes through
    const now = await R.ok.get(`${MR}/order-increase/${idOf(sob)}`);
    expect({ mode: now.mode, extraSheets: now.extraSheets }).toEqual({ mode: 'missing', extraSheets: 500 });
    expect((await R.post(`${MR}/order-increase/${idOf(sob)}`, { expected: { mode: now.mode, to: now.to, extraSheets: now.extraSheets } })).status).toBe(201);
    // The old page's click again: refused, nothing made
    expect((await R.post(`${MR}/order-increase/${idOf(sob)}`, { expected })).status).toBe(409);
    expect(await MaterialRequisition.countDocuments({ jobCard: idOf(jobCard), mrType: 'supplementary' })).toBe(before + 2);
    await expectConsistent('double click order increase');
  });

  test('an amended increase MR carries no increase: deleting it (or an older copy that still carries one) leaves the Job Card', async () => {
    const { order, sob, jobCard } = await jobCardFromOrder({ cartons: 12000, sheets: 2100 });
    await approvedMainMr(jobCard);
    const start = await cardOf(jobCard, sob);
    await R.ok.put(`/sales-order-booking/${idOf(sob)}/update-quantity`, { newQuantity: 18000, batches: [], reason: "Client Change Request", remark: "test" }); // the team's way since the merge: Order Received is locked once the Job Card exists
    const inc = (await grow(sob)).body.data;
    await submit(inc);
    await R.ok.post(`${MR}/${inc._id}/cancel`, { reason: 'order not confirmed yet' });
    // The cancel shrank the Job Card back
    expect(await cardOf(jobCard, sob)).toEqual(start);
    const am = await R.ok.post(`${MR}/${inc._id}/amend`);
    const doc = await raw(am);
    expect(doc.orderIncrease ?? null).toBeNull();
    expect(doc.supplementaryReason?.category).toBe('order_increase');
    // The Job Card is at 18,000 again (changed on its page) and an amendment made before this fix still carries the
    // original's increase: deleting it must not shrink the Job Card (it never grew it)
    await JobCardGenerate.updateOne({ _id: idOf(jobCard), 'artWorkDetails.sobNo': sob.sobNo }, { $set: { 'artWorkDetails.$.orderQuantity': 18000 }, $inc: { totalSheet: 1000, jobSheetQuantity: 1000 } });
    const grown = await cardOf(jobCard, sob);
    expect(grown).toEqual({ qty: 18000, sheets: start.sheets + 1000 });
    await MaterialRequisition.updateOne({ _id: am._id }, { $set: { orderIncrease: (await raw(inc)).orderIncrease } });
    expect((await R.delete(`${MR}/${am._id}`)).status).toBe(200);
    expect(await cardOf(jobCard, sob)).toEqual(grown);
    // Nor does cancelling one: a new amendment (the deleted copy no longer counts), carrying the old increase, submitted
    // and cancelled
    const am2 = await R.ok.post(`${MR}/${inc._id}/amend`);
    expect((await raw(am2)).orderIncrease ?? null).toBeNull();
    await MaterialRequisition.updateOne({ _id: am2._id }, { $set: { orderIncrease: (await raw(inc)).orderIncrease } });
    expect((await R.post(`${MR}/${am2._id}/cancel`, {})).status).toBe(200);
    expect(await cardOf(jobCard, sob)).toEqual(grown);
  });
});

// ================================================================================================ 8. submit
describe('8. Submit in one transaction', () => {
  test('a save that fails after the status claim leaves the MR a draft; triple submit at once: one', async () => {
    const mr = await draftMr([['Atomic submit', 3]]);
    const save = jest.spyOn(MaterialRequisition.prototype, 'save').mockRejectedValueOnce(new Error('disk full'));
    let res;
    try {
      res = await submit(mr);
    } finally {
      save.mockRestore();
    }
    expect(res.status).toBe(500);
    expect((await raw(mr)).mrStatus).toBe('draft');
    expect((await raw(mr)).submittedAt ?? null).toBeNull();
    const three = await Promise.all([submit(mr), submit(mr), submit(mr, B)]);
    expect(winners(three)).toBe(1);
    three.filter((r) => r.status !== 200).forEach((r) => expect(r.status).toBeLessThan(500));
    expect((await raw(mr)).mrStatus).toBe('pending_approval');
  });
});

// ================================================================================================ 9. defaults chosen
describe('9. Self reject, a rejected MR, a Job Card MR stock covers', () => {
  test('the requester cannot reject their own MR (whole or per line) unless his role holds "Approve own MR"', async () => {
    // A supervisor who may approve other people's MRs (not a Super Admin: Super Admin holds every right)
    const sup = await makeUser({ name: 'Supervisor', permissions: ['materialRequisition_read', 'materialRequisition_create', 'materialRequisition_update', 'materialRequisition_approve'] });
    const S = api(sup);
    const mr = await draftMr([['Self reject', 4]], S);
    expect((await submit(mr, S)).status).toBe(200);
    const whole = await S.post(`${MR}/${mr._id}/reject`, { reason: 'withdrawn by the requester' });
    expect(whole.status).toBe(403);
    expect(whole.body.message).toMatch(/You requested MR-.*: only a role with 'Approve own MR' may reject it\. To withdraw your own MR, delete it/);
    expect((await decide(mr, { 'Self reject': { decision: 'rejected', reason: 'withdrawn by me' } }, S)).status).toBe(403);
    expect((await raw(mr)).mrStatus).toBe('pending_approval');
    await Role.updateOne({ _id: sup.role._id }, { $addToSet: { permissions: 'materialRequisition_approveOwn' } });
    expect((await S.post(`${MR}/${mr._id}/reject`, { reason: 'withdrawn by the requester' })).status).toBe(200);
    // Another person rejects as before
    const other = await submittedMr([['Other reject', 4]]);
    expect((await B.post(`${MR}/${other._id}/reject`, { reason: 'not needed this month' })).status).toBe(200);
  });

  test('a rejected MR: cancel is refused with a message pointing to delete; delete works', async () => {
    const mr = await submittedMr([['Rejected one', 4]]);
    await decide(mr, { 'Rejected one': { decision: 'rejected', reason: 'not needed now' } });
    const res = await R.post(`${MR}/${mr._id}/cancel`, { reason: 'requester agrees, drop it' });
    expect(res.status).toBe(400);
    expect(res.body.message).toMatch(/is rejected, so there is nothing to cancel: delete it/);
    expect((await R.delete(`${MR}/${mr._id}`)).status).toBe(200);
  });

  test('a Job Card MR stock covers: approved, not "waiting for Send for RFQ"; Send is refused with "nothing to buy"', async () => {
    const paper410 = await Paper.create({ quality: 'Art Card', gsm: 410, mill: 'ITC', sizeWidth: '23', sizeLength: '36', stockUom: 'Sheets', hsnCode: '4810', status: 1 });
    const jc = await simpleJobCard(100, 410);
    const lines = await R.ok.get(`${MR}/job-card-lines/${jc._id}`);
    const bin = await fx.location();
    const po = await Buyer.ok.post('/inventory/purchase-order', { supplier: idOf(paperSupplier), expectedDeliveryDate: day(4), items: [{ itemType: 'paper', itemModel: 'Paper', item: idOf(paper410), itemName: lines[0].itemName, quantity: 100, unit: 'Sheets', rate: 8 }] });
    await Buyer.ok.post(`/inventory/purchase-order/${po._id}/submit`);
    await Buyer.ok.post(`/inventory/purchase-order/${po._id}/send-to-vendor`, { sendVia: 'manual' });
    const grn = await R.ok.post('/inventory/grn', { purchaseOrder: po._id, receiptDate: day(0), items: [{ poItemIndex: 0, receivedQty: 100, storageLocation: String(bin._id), batchNumber: 'FIX-STK' }] });
    await R.ok.post(`/inventory/grn/${grn._id}/submit-qc`);
    await R.ok.post(`/inventory/grn/${grn._id}/complete-qc`, { items: [{ itemIndex: 0, acceptedQty: 100 }] });
    const mr = await R.ok.post(`${MR}/simple-from-job-card/${jc._id}`, {});
    await submit(mr);
    expect((await decide(mr, { [mr.items[0].itemName]: { decision: 'approved' } })).status).toBe(200);
    const doc = await countersMatch('stock-covered', mr);
    expect({ awaitingRfqSend: doc.awaitingRfqSend, pending: doc.items[0].rfqSendPending, toRfq: doc.items[0].stockAtReview.toRfq }).toEqual({ awaitingRfqSend: false, pending: false, toRfq: 0 });
    const sent = await sendFor(mr);
    expect(sent.status).toBe(400);
    expect(sent.body.message).toMatch(/nothing to buy/);
    const one = await sendFor(mr, [mr.items[0].itemName]);
    expect(one.body.message).toMatch(/Nothing to buy .*stock covered it when approved/);
    // Closed: its reservation ends; whole-MR approve of the next one follows the same rule
    await R.ok.post(`${MR}/${mr._id}/close`, { reason: 'end of this scenario' });
    const jc2 = await simpleJobCard(50, 410);
    const mr2 = await R.ok.post(`${MR}/simple-from-job-card/${jc2._id}`, {});
    await submit(mr2);
    await B.ok.post(`${MR}/${mr2._id}/approve`, { comment: 'approved, in stock' });
    expect((await countersMatch('stock-covered whole approve', mr2)).awaitingRfqSend).toBe(false);
    await R.ok.post(`${MR}/${mr2._id}/close`, { reason: 'end of this scenario' });
  });
});

// ================================================================================================ 10. connections
describe('10. Connections: gate entries and the stock ledger of the MR', () => {
  test('MR → PO → gate entry → GRN → QC: the MR lists the gate entry and its ledger rows', async () => {
    const mr = await approvedSent([['Traced board', 20]]);
    const po = (await directPo(mr, 'Traced board', 20)).body.data;
    await Buyer.ok.post(`/inventory/purchase-order/${po._id}/submit`);
    await Buyer.ok.post(`/inventory/purchase-order/${po._id}/send-to-vendor`, { sendVia: 'manual' });
    const full = await PurchaseOrder.findById(po._id).lean();
    const ge = await R.ok.post('/inventory/gate-entries', { purchaseOrder: po._id, vehicleNumber: 'GJ-01-AB-1234', challanNumber: 'CH-FIX-1', driverName: 'Raju', items: full.items.map((l) => ({ poItemId: idOf(l._id), challanQty: 20 })) });
    const bin = await fx.location();
    const grn = await R.ok.post('/inventory/grn', { purchaseOrder: po._id, gateEntry: idOf(ge), receiptDate: day(0), items: [{ poItemIndex: 0, receivedQty: 20, storageLocation: String(bin._id), batchNumber: 'FIX-TR' }] });
    await R.ok.post(`/inventory/grn/${grn._id}/submit-qc`);
    await R.ok.post(`/inventory/grn/${grn._id}/complete-qc`, { items: [{ itemIndex: 0, acceptedQty: 20 }] });
    const conn = await R.ok.get(`${MR}/${mr._id}/connections`);
    expect(conn.docs.gateEntry.map((d) => idOf(d._id))).toEqual([idOf(ge)]);
    expect(conn.counts.gateEntry).toBe(1);
    expect(conn.docs.grn.map((d) => idOf(d._id))).toEqual([idOf(grn)]);
    expect(conn.counts.stockMovement).toBeGreaterThan(0);
    conn.docs.stockMovement.forEach((m) => expect({ ref: idOf(m.referenceId), item: m.itemName }).toEqual({ ref: idOf(grn), item: 'Traced board' }));
  });
});

// ================================================================================================ 11. release in one transaction
describe('11. Releasing a held line: the decision and what follows commit together', () => {
  test('a failure after the decision (MR quantities recalculated) leaves the line on hold, no history entry', async () => {
    const mr = await submittedMr([['Rel A', 5], ['Rel B', 5]]);
    await decide(mr, { 'Rel A': { decision: 'approved' }, 'Rel B': { decision: 'hold' } });
    const before = await raw(mr);
    const spy = jest.spyOn(poService, 'recomputeMrPoQty').mockRejectedValueOnce(new Error('lost connection'));
    let res;
    try {
      res = await decide(mr, { 'Rel B': { decision: 'approved' } });
    } finally {
      spy.mockRestore();
    }
    expect(res.status).toBe(500);
    const after = await raw(mr);
    expect(after.items[1].review.decision).toBe('hold');
    expect(after.reviewHistory).toHaveLength(before.reviewHistory.length);
    expect((await decide(mr, { 'Rel B': { decision: 'approved' } })).body.data.outcome).toBe('released');
    await countersMatch('released', mr);
  });
});


// ================================================================================================ 12. sent back, then rejected
describe('12. An item the buyer sent back and the approver then rejects: never "fulfilled"', () => {
  test('the only item: the MR is rejected as at the first review (draft again, approval withdrawn); the requester edits and resubmits it', async () => {
    const mr = await approvedSent([['Sent back board', 30]]);
    expect((await sendBack(mr, ['Sent back board'])).status).toBe(200);
    const res = await decide(mr, { 'Sent back board': { decision: 'rejected', reason: 'job card is being revised' } });
    expect(res.status).toBe(200);
    expect(res.body.data.outcome).toBe('rejected');
    const doc = await raw(mr);
    expect({ status: doc.mrStatus, docstatus: doc.docstatus, approvedAt: doc.approvedAt ?? null, rejectedOpen: doc.rejectedOpen, linesInReview: doc.linesInReview, awaiting: doc.awaitingRfqSend })
      .toEqual({ status: 'rejected', docstatus: 0, approvedAt: null, rejectedOpen: 0, linesInReview: 0, awaiting: false });
    expect(doc.rejectionReason).toMatch(/job card is being revised/);
    expect(doc.reviewHistory.map((h) => h.action).slice(-2)).toEqual(['sent_back', 'rejected']);
    await countersMatch('rejected after send back', mr);
    // Like any rejected MR: the requester changes it and submits it again; the approver decides it afresh
    await R.ok.put(`${MR}/${mr._id}`, { items: [{ ...doc.items[0], quantity: 20 }] });
    expect((await submit(mr)).status).toBe(200);
    expect((await raw(mr)).mrStatus).toBe('pending_approval');
    expect((await decide(mr, { 'Sent back board': { decision: 'approved' } })).body.data.outcome).toBe('approved');
    const again = await raw(mr);
    expect({ status: again.mrStatus, docstatus: again.docstatus, qty: again.items[0].quantity, pending: again.items[0].rfqSendPending }).toEqual({ status: 'approved', docstatus: 1, qty: 20, pending: true });
    await countersMatch('approved again', mr);
  });

  test('another item on order: the MR stays approved with an open rejection; the requester resubmits it with a new quantity', async () => {
    const mr = await approvedSent([['Kept board', 10], ['Dropped board', 6]]);
    expect((await directPo(mr, 'Kept board', 10)).status).toBe(201);
    expect((await sendBack(mr, ['Dropped board'])).status).toBe(200);
    expect((await decide(mr, { 'Dropped board': { decision: 'rejected', reason: 'not needed for this job' } })).status).toBe(200);
    const doc = await raw(mr);
    expect({ status: doc.mrStatus, docstatus: doc.docstatus, rejectedOpen: doc.rejectedOpen }).toEqual({ status: 'approved', docstatus: 1, rejectedOpen: 1 });
    const res = await R.post(`${MR}/${mr._id}/rejected-lines`, { lines: [{ lineId: lineId(doc, 'Dropped board'), action: 'resubmit', quantity: 4 }] });
    expect(res.status).toBe(200);
    const after = await raw(mr);
    expect({ status: after.mrStatus, rejectedOpen: after.rejectedOpen, linesInReview: after.linesInReview, qty: after.items[1].quantity, decision: after.items[1].review.decision })
      .toEqual({ status: 'approved', rejectedOpen: 0, linesInReview: 1, qty: 4, decision: 'pending' });
    await countersMatch('resubmitted', mr);
  });

  test('everything else received: the open rejection keeps the MR open (not fulfilled) until the requester accepts it', async () => {
    const mr = await approvedSent([['Received board', 8], ['Refused board', 3]]);
    const po = (await directPo(mr, 'Received board', 8)).body.data;
    expect((await sendBack(mr, ['Refused board'])).status).toBe(200);
    expect((await decide(mr, { 'Refused board': { decision: 'rejected', reason: 'bought locally already' } })).status).toBe(200);
    await Buyer.ok.post(`/inventory/purchase-order/${po._id}/submit`);
    await Buyer.ok.post(`/inventory/purchase-order/${po._id}/send-to-vendor`, { sendVia: 'manual' });
    const bin = await fx.location();
    const grn = await R.ok.post('/inventory/grn', { purchaseOrder: po._id, receiptDate: day(0), items: [{ poItemIndex: 0, receivedQty: 8, storageLocation: String(bin._id), batchNumber: 'FIX-RJ' }] });
    await R.ok.post(`/inventory/grn/${grn._id}/submit-qc`);
    await R.ok.post(`/inventory/grn/${grn._id}/complete-qc`, { items: [{ itemIndex: 0, acceptedQty: 8 }] });
    if ((await fx.models.GRN.findById(grn._id).lean()).grnStatus !== 'posted') await R.ok.post(`/inventory/grn/${grn._id}/post`);
    const doc = await raw(mr);
    expect({ status: doc.mrStatus, rejectedOpen: doc.rejectedOpen }).toEqual({ status: 'approved', rejectedOpen: 1 });
    await R.ok.post(`${MR}/${mr._id}/rejected-lines`, { lines: [{ lineId: lineId(doc, 'Refused board'), action: 'accept' }] });
    const after = await raw(mr);
    expect({ status: after.mrStatus, rejectedOpen: after.rejectedOpen }).toEqual({ status: 'fulfilled', rejectedOpen: 0 });
  });
});
