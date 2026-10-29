/**
 * Review fixes on the MR stage and the issue against an MR (2026-10-29), through the HTTP API on the in-memory
 * database. Each test asserts the behaviour the fix gives:
 *   1. an issue line must take the goods its MR line reserves (also lines without a master): another MR's reserved
 *      lot is refused; a master-linked lot carrying the MR line's name (alias) is still issued
 *   2. undo of an order increase: the cancel right on the route; a rejected increase MR (deleted) needs the delete right
 *   3. production refusing a substitute an open RFQ holds: refused, naming the RFQ (no orphan RFQ line, no double buy)
 *   4. re-order cover follows the re-order MR's decisions: a rejected line / a rejected MR covers nothing, a line
 *      approved for less covers that
 *   5. a substitute with a master gets that master's factor and HSN; a missing / wrong-kind master is refused
 *   6. rfqSentAt is cleared when a line is sent back / taken back: decided again, it is not "sent" by itself
 *   7. review queue: reviewStatus=constructor / toString never lists every MR (drafts too)
 *   8. an issue against an MR is for the MR's Job Card (another one refused, on create and on update)
 *   9. earlier-RFQ panel: an MR reader without the RFQ right sees no rates, totals or PO amounts
 */
const mongoose = require('mongoose');
const db = require('../helpers/db');
const fx = require('../helpers/fixtures');
const { api, makeUser } = require('../helpers/http');
const { expectConsistent } = require('../helpers/invariants');
const { build, MR, day, idOf, rowsOf } = require('../break/mr/setup');
const Supplier = require('../../modules/master/models/supplier.model');
const Paper = require('../../modules/master/models/paper.model');
const { Client, Product, Category, PaperType, OrderMode, InkAndChemical } = require('../../modules/master/models');
const { JobCardGenerate } = require('../../modules/process_approval/models');
const { postStockMovement } = require('../../modules/inventory/services/stockLedger.service');
const withTransaction = require('../../core/utils/withTransaction');

const { MaterialRequisition, InventoryStock } = fx.models;

beforeAll(db.connect);
afterAll(db.disconnect);

let h;
beforeAll(async () => {
  h = await build();
});

const listOf = (r) => (Array.isArray(r) ? r : r?.rows || r?.data || []);
let lotSeq = 0;
/** Opening stock through the ledger (a master-linked lot when item / itemModel are given) */
const opening = async ({ itemType = 'other', itemName, item, itemModel, unit = 'Kg', qty }) => {
  lotSeq += 1;
  const { stock } = await withTransaction((session) => postStockMovement({
    itemType, itemName, item, itemModel, itemCode: `RFM-${lotSeq}`, location: h.bin._id, locationName: h.bin.fullName, batchNumber: `RFM${lotSeq}`,
    unit, qty, rate: 10, transactionType: 'opening', referenceType: 'Opening', referenceNumber: 'Opening stock',
    idempotencyKey: `rfm-open-${lotSeq}-${Date.now()}`, userId: fx.userId(), remarks: 'Opening stock',
  }, session));
  return stock;
};
/** A Job Card MR (POST /material-requisition), submitted and approved by B */
const jobCardMr = async (items) => {
  const jc = await h.simpleJobCard(1000);
  const mr = await h.R.ok.post(MR, { origin: 'job_card', jobCard: idOf(jc), requestingDepartment: 'production', requiredDate: day(10), items });
  expect((await h.submit(mr)).status).toBe(200);
  await h.B.ok.post(`${MR}/${mr._id}/approve`, { comment: 'approved in the review-fix test' });
  return { jc, mr: await h.raw(mr) };
};
const freeStock = async (line) => h.R.ok.get(`${MR}/free-stock`, line);
const holdersOf = (f) => Object.fromEntries((f.reservedFor || []).map((x) => [x.requisitionNo, x.qty]));

// ================================================================================================ 1 + 8. issue against an MR
describe('1 + 8. Material issue against an MR line', () => {
  test('a lot of another item (reserved for another MR) is refused on a no-master MR line; the alias lot of the same goods is issued; the Job Card is the MR\'s', async () => {
    const cyan = await InkAndChemical.create({ materialName: 'RF Process Cyan', unitSymbol: 'Kg', stockUom: 'Kg', hsnCode: '3215', status: 1 });
    const kraft = await InkAndChemical.create({ materialName: 'RF Kraft varnish', unitSymbol: 'Kg', stockUom: 'Kg', hsnCode: '3208', status: 1 });
    const cyanLot = await opening({ itemType: 'ink', itemName: 'RF Process Cyan', item: cyan._id, itemModel: 'InkAndChemical', qty: 10 });
    // The MR line's own goods: a master-linked lot whose name is the MR line's (the alias rule of the reservations)
    const kraftLot = await opening({ itemType: 'ink', itemName: 'RF Kraft varnish', item: kraft._id, itemModel: 'InkAndChemical', qty: 5 });

    // MR-A reserves all the cyan; MR-B asks for the varnish by name only (no master)
    const { mr: mrA } = await jobCardMr([{ itemType: 'ink', item: idOf(cyan), itemModel: 'InkAndChemical', itemName: 'RF Process Cyan', quantity: 10, unit: 'Kg' }]);
    const { jc: jcB, mr: mrB } = await jobCardMr([{ itemType: 'ink', itemName: 'RF Kraft varnish', quantity: 5, unit: 'Kg' }]);
    const lineB = mrB.items[0];
    expect(lineB.item || null).toBeNull();
    expect(holdersOf(await freeStock({ itemType: 'ink', item: idOf(cyan) }))).toEqual({ [mrA.requisitionNo]: 10 });

    const issueBody = (items, extra = {}) => ({ issueDate: day(0), issuedTo: h.users.R.id, materialRequisition: idOf(mrB), ...extra, items });
    // The cyan lot on MR-B's varnish line: other goods (the reservation checked would be the varnish's)
    const wrongLot = await h.R.post('/inventory/material-issue', issueBody([{ itemType: 'ink', itemName: 'RF Kraft varnish', mrItemId: idOf(lineB._id), inventoryStock: idOf(cyanLot._id), issuedQty: 5, unit: 'Kg' }]));
    expect(wrongLot.status).toBe(400);
    expect(wrongLot.body.message).toMatch(/is not the item on line 1 of .*RF Kraft varnish/);
    // The cyan master without a lot: the same
    const wrongItem = await h.R.post('/inventory/material-issue', issueBody([{ itemType: 'ink', item: idOf(cyan), itemModel: 'InkAndChemical', itemName: 'RF Kraft varnish', mrItemId: idOf(lineB._id), issuedQty: 5, unit: 'Kg' }]));
    expect(wrongItem.status).toBe(400);
    expect(wrongItem.body.message).toMatch(/is not the item on line 1/);
    // Two lines without a master: another name is another item
    const wrongName = await h.R.post('/inventory/material-issue', issueBody([{ itemType: 'ink', itemName: 'RF Other varnish', mrItemId: idOf(lineB._id), issuedQty: 1, unit: 'Kg' }]));
    expect(wrongName.status).toBe(400);
    expect(wrongName.body.message).toMatch(/is not the item on line 1/);

    // 8. Another Job Card than the MR's: refused (create)
    const otherJc = await h.simpleJobCard(500);
    const wrongJob = await h.R.post('/inventory/material-issue', issueBody([{ itemType: 'ink', itemName: 'RF Kraft varnish', mrItemId: idOf(lineB._id), inventoryStock: idOf(kraftLot._id), issuedQty: 5, unit: 'Kg' }], { jobCard: idOf(otherJc) }));
    expect(wrongJob.status).toBe(400);
    expect(wrongJob.body.message).toMatch(/another Job Card/);

    // The varnish lot (master-linked, same name): the MR line's own goods; the issue is for the MR's Job Card
    const draft = await h.R.ok.post('/inventory/material-issue', issueBody([{ itemType: 'ink', itemName: 'RF Kraft varnish', mrItemId: idOf(lineB._id), inventoryStock: idOf(kraftLot._id), issuedQty: 5, unit: 'Kg' }]));
    expect(idOf(draft.jobCard)).toBe(idOf(jcB));
    // 8. ... and stays so: another Job Card on update is refused; the MR's own is accepted
    const moved = await h.R.put(`/inventory/material-issue/${draft._id}`, { jobCard: idOf(otherJc) });
    expect(moved.status).toBe(400);
    expect(moved.body.message).toMatch(/another Job Card/);
    expect((await h.R.put(`/inventory/material-issue/${draft._id}`, { jobCard: idOf(jcB), remarks: 'same job' })).status).toBe(200);

    expect((await h.R.post(`/inventory/material-issue/${draft._id}/issue`)).status).toBe(200);
    expect((await h.raw(mrB)).items[0].issuedQty).toBe(5);
    expect((await InventoryStock.findById(kraftLot._id).lean()).quantity).toBe(0);
    // MR-A's reservation is untouched: the cyan lot is whole and still held for it
    expect((await InventoryStock.findById(cyanLot._id).lean()).quantity).toBe(10);
    expect(holdersOf(await freeStock({ itemType: 'ink', item: idOf(cyan) }))).toEqual({ [mrA.requisitionNo]: 10 });
    expect((await h.raw(mrA)).items[0].issuedQty || 0).toBe(0);
    await expectConsistent('issue against a no-master MR line');
  });
});

// ================================================================================================ 2. order increase undo rights
// A Sales Order all the way to its Job Card (Order → SOB → ArtWork → Job Sheet → Job Card), as fixMr.http.test.js
let masters;
let orderSeq = 0;
const jobCardFromOrder = async ({ cartons = 10000, sheets = 1750, gsm = 300 } = {}) => {
  const { R } = h;
  if (!masters) {
    masters = {
      client: await Client.create({ clientCode: 'RFM01', clientName: 'RFM Pharma Pvt Ltd', officeAddress: 'Ahmedabad', status: 1 }),
      product: await Product.create({ productName: 'RFM 500 mg Carton', status: 1 }),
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
  }
  orderSeq += 1;
  const tag = `RFM${orderSeq}`;
  const id = (x) => idOf(x);
  const created = await R.ok.post('/order-received', {
    date: new Date(Date.now() - 60e3).toISOString(), orderMode: id(masters.email), client: id(masters.client), products: [id(masters.product)],
    category: id(masters.box), paperType: id(masters.artCard), poNo: `RFM/PO/${tag}`, poDate: new Date(Date.now() - 864e5).toISOString(),
    gsm, totalQuantity: cartons, deliveryAt: 'office', deliveryAtAddress: 'RFM Pharma, Ahmedabad', isBatchRequired: 'false',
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
    jobCardNo: `JC-RFM-${4000 + orderSeq}`, category: id(masters.box), paperType: id(masters.artCard), artWork: [id(artWork)],
    jobPaperSize: '23x36', jobSheetQuantity: String(sheets - Math.round(sheets * 0.05)), quality: 'Art Card', mill: 'ITC', totalSheet: sheets, wastage: Math.round(sheets * 0.05),
    printingFrontSide: front, printingBackSide: back,
    frontImage: 'https://res.cloudinary.com/demo/image/upload/job-sheet-front.jpg',
    artWorkDetails: [{
      productId: id(masters.product), sobNo: sob.sobNo, artWorkNo: `AW-${tag}`, clientName: masters.client.clientName, poNo: `RFM/PO/${tag}`,
      productName: masters.product.productName, paper: 'Art Card', gsm, ups: 6, orderQuantity: cartons, productionQty: cartons, pendingQty: 0,
      printingFrontSide: front, printingBackSide: back, frontPantoneInkCode: [id(masters.p186)], backPantoneInkCode: [], artWorkStatus: 'complete',
    }],
  });
  await R.ok.patch(`/job-sheet-preparation/${id(sheet)}`, { jobSheetStatus: 'complete' });
  const made = await R.ok.post(`/job-sheet-preparation/create-job-card/${id(sheet)}`, {});
  return { order, sob, jobCard: made.jobCard || made };
};
const orderQtyOf = async (jobCard, sob) => (await JobCardGenerate.findById(idOf(jobCard)).lean()).artWorkDetails.find((a) => a.sobNo === sob.sobNo).orderQuantity;
const setOrderQty = (sob, newQuantity) => h.R.ok.put(`/sales-order-booking/${idOf(sob)}/update-quantity`, { newQuantity, batches: [], reason: 'Client Change Request', remark: 'review-fix test' });

describe('2. Undo of an order increase: cancel right on the route, delete right for a rejected increase MR', () => {
  test('create-only → 403; cancel without delete on a rejected increase MR → 403, nothing changed; with both rights → done', async () => {
    const { sob, jobCard } = await jobCardFromOrder({ cartons: 10000, sheets: 1750 });
    const main = await h.R.ok.post(`${MR}/simple-from-job-card/${idOf(jobCard)}`, {});
    await h.submit(main);
    await h.B.ok.post(`${MR}/${main._id}/approve`, { comment: 'approved for production' });
    await h.B.post(`${MR}/${main._id}/send-for-rfq`);
    await setOrderQty(sob, 16000);
    const inc = (await h.R.post(`${MR}/order-increase/${idOf(sob)}`)).body.data;
    expect(inc?.requisitionNo).toBeTruthy();
    expect((await h.submit(inc)).status).toBe(200);
    expect((await h.B.post(`${MR}/${inc._id}/reject`, { reason: 'extra sheets not needed yet' })).status).toBe(200);
    expect((await h.raw(inc)).mrStatus).toBe('rejected');
    await setOrderQty(sob, 10000);
    expect(await orderQtyOf(jobCard, sob)).toBe(16000);

    const creator = api(await makeUser({ name: 'Creator', permissions: ['materialRequisition_read', 'materialRequisition_create'] }));
    const canceller = api(await makeUser({ name: 'Canceller', permissions: ['materialRequisition_read', 'materialRequisition_cancel'] }));
    expect((await creator.post(`${MR}/order-increase/${idOf(sob)}/undo`)).status).toBe(403);
    const noDelete = await canceller.post(`${MR}/order-increase/${idOf(sob)}/undo`);
    expect(noDelete.status).toBe(403);
    expect(noDelete.body.message).toMatch(new RegExp(`deletes ${inc.requisitionNo}.*right to delete`));
    expect({ status: (await h.raw(inc)).status, mrStatus: (await h.raw(inc)).mrStatus, qty: await orderQtyOf(jobCard, sob) }).toEqual({ status: 1, mrStatus: 'rejected', qty: 16000 });

    const both = api(await makeUser({ name: 'Undoer', permissions: ['materialRequisition_read', 'materialRequisition_cancel', 'materialRequisition_delete'] }));
    expect((await both.post(`${MR}/order-increase/${idOf(sob)}/undo`)).status).toBe(200);
    expect({ status: (await h.raw(inc)).status, qty: await orderQtyOf(jobCard, sob) }).toEqual({ status: 2, qty: 10000 });
    await expectConsistent('increase undone with the delete right');
  });
});

// ================================================================================================ 3. substitute refusal with an open RFQ
const setSetting = (settingKey, settingValue) => mongoose.model('InventorySettings').collection.updateOne(
  { settingKey }, { $set: { settingKey, settingValue, status: 1, category: 'general', valueType: 'boolean' } }, { upsert: true }
);

describe('3. Production refuses a substitute an open RFQ holds', () => {
  test('refused naming the RFQ (the line stays, nothing moves back); once the RFQ is cancelled the refusal reverts the split', async () => {
    await setSetting('substitute_signoff_required', true);
    try {
      const mr = await h.approvedSent([['RF Divider board', 100]]);
      const original = mr.items[0];
      const subBody = (quantity) => ({ lineId: idOf(original._id), quantity, reason: 'mill out of stock', substitute: { itemName: 'RF Divider board B' } });
      expect((await h.B.post(`${MR}/${mr._id}/substitute`, subBody(20))).status).toBe(200);
      let doc = await h.raw(mr);
      const sub = doc.items.find((l) => l.substituteOf);
      expect(sub.signOff.status).toBe('pending');
      await h.B.ok.post(`${MR}/${mr._id}/substitute-signoff`, { lineId: idOf(sub._id), approve: true });
      // An RFQ on the signed-off substitute line, then more of the same substitute (needs sign-off again)
      const rfq = await h.rfqFor(mr, 'RF Divider board B', 20);
      expect(rfq.status).toBe(201);
      expect((await h.B.post(`${MR}/${mr._id}/substitute`, subBody(10))).status).toBe(200);
      doc = await h.raw(mr);
      expect(doc.items.map((l) => [l.itemName, l.quantity, l.signOff?.status || null])).toEqual([['RF Divider board', 70, null], ['RF Divider board B', 30, 'pending']]);

      const refused = await h.B.post(`${MR}/${mr._id}/substitute-signoff`, { lineId: idOf(sub._id), approve: false, note: 'wrong board grade' });
      expect(refused.status).toBe(400);
      expect(refused.body.message).toContain(rfq.body.data.rfqNumber);
      expect(refused.body.message).toMatch(/cancel it first/);
      doc = await h.raw(mr);
      expect(doc.items.map((l) => [l.itemName, l.quantity, l.signOff?.status || null])).toEqual([['RF Divider board', 70, null], ['RF Divider board B', 30, 'pending']]);

      // RFQ cancelled: the refusal goes through and the quantity goes back on the original line
      await h.Buyer.ok.post(`/inventory/rfq/${rfq.body.data._id}/cancel`, { reason: 'substitute refused by production' });
      expect((await h.B.post(`${MR}/${mr._id}/substitute-signoff`, { lineId: idOf(sub._id), approve: false, note: 'wrong board grade' })).status).toBe(200);
      doc = await h.raw(mr);
      expect(doc.items.map((l) => [l.itemName, l.quantity])).toEqual([['RF Divider board', 100]]);
      await expectConsistent('substitute refusal after the RFQ was cancelled');
    } finally {
      await setSetting('substitute_signoff_required', false);
    }
  });
});

// ================================================================================================ 4. re-order cover
describe('4. Re-order cover follows the re-order MR\'s decisions', () => {
  const replacedOf = async (mr) => (await h.R.ok.get(`${MR}/${idOf(mr)}/rfq-plan`)).items.map((p) => p.replacedQty || 0);
  const asReorderOf = async (child, parent) => MaterialRequisition.collection.updateOne(
    { _id: new mongoose.Types.ObjectId(idOf(child)) }, { $set: { isReorder: true, parentRequisition: new mongoose.Types.ObjectId(idOf(parent)) } }
  );

  test('a line rejected covers nothing, a line approved for less covers that, a rejected re-order MR covers nothing', async () => {
    const parent = await h.approvedSent([['RF Cover board', 100], ['RF Cover tape', 50]]);
    const r1 = await h.draftMr([['RF Cover board', 30], ['RF Cover tape', 20]]);
    await asReorderOf(r1, parent);
    // Not decided yet: it counts in full (as before)
    expect(await replacedOf(parent)).toEqual([30, 20]);
    expect((await h.submit(r1)).status).toBe(200);
    const decided = await h.decide(r1, {
      'RF Cover board': { decision: 'approved', approvedQty: 10, reason: 'only ten needed now' },
      'RF Cover tape': { decision: 'rejected', reason: 'not needed any more' },
    });
    expect(decided.status).toBe(200);
    expect(await replacedOf(parent)).toEqual([10, 0]);

    const r2 = await h.draftMr([['RF Cover board', 15]]);
    await asReorderOf(r2, parent);
    expect(await replacedOf(parent)).toEqual([25, 0]);
    expect((await h.submit(r2)).status).toBe(200);
    expect((await h.B.post(`${MR}/${r2._id}/reject`, { reason: 'the original MR buys it' })).status).toBe(200);
    expect((await h.raw(r2)).mrStatus).toBe('rejected');
    expect(await replacedOf(parent)).toEqual([10, 0]);
  });
});

// ================================================================================================ 5. substitute with a master
describe('5. A substitute with a master: its own factor and HSN; the master must exist and be of the line\'s kind', () => {
  test('Ream factor and HSN from the substitute\'s master; unknown master and an ink master for paper → 400', async () => {
    const p1 = await Paper.create({ quality: 'RF Art Card', gsm: 300, mill: 'ITC', sizeWidth: '23', sizeLength: '36', stockUom: 'Sheets', hsnCode: '4810', status: 1 });
    const p2 = await Paper.create({ quality: 'RF Duplex', gsm: 280, mill: 'JK', sizeWidth: '23', sizeLength: '36', stockUom: 'Sheets', hsnCode: '4802', purchaseUoms: [{ uom: 'Ream', conversionFactor: 250 }], status: 1 });
    const ink = await InkAndChemical.create({ materialName: 'RF Not paper', unitSymbol: 'Kg', stockUom: 'Kg', hsnCode: '3215', status: 1 });
    const mr = await h.R.ok.post(MR, {
      origin: 'advance_purchase', purpose: { category: 'safety_stock', text: 'buffer' }, requestingDepartment: 'production', requiredDate: day(10),
      items: [{ itemType: 'paper', item: idOf(p1), itemModel: 'Paper', itemName: 'RF Art Card 300', quantity: 10, unit: 'Ream' }],
    });
    expect((await h.submit(mr)).status).toBe(200);
    expect((await h.decide(mr, { 'RF Art Card 300': { decision: 'approved' } })).status).toBe(200);
    expect((await h.sendFor(mr)).status).toBe(200);
    const line = (await h.raw(mr)).items[0];
    expect({ factor: line.conversionFactor, stockUom: line.stockUom, hsn: line.hsnCode }).toEqual({ factor: 500, stockUom: 'Sheets', hsn: '4810' });
    const body = (substitute) => ({ lineId: idOf(line._id), quantity: 2, reason: 'mill out of stock', substitute });

    const missing = await h.B.post(`${MR}/${mr._id}/substitute`, body({ item: idOf(new mongoose.Types.ObjectId()), itemModel: 'Paper', itemName: 'RF Ghost board' }));
    expect(missing.status).toBe(400);
    expect(missing.body.message).toMatch(/not found in the item master/);
    const wrongKind = await h.B.post(`${MR}/${mr._id}/substitute`, body({ item: idOf(ink), itemModel: 'InkAndChemical', itemName: 'RF Not paper' }));
    expect(wrongKind.status).toBe(400);
    expect(wrongKind.body.message).toMatch(/not a paper item master/);
    expect((await h.raw(mr)).items).toHaveLength(1);

    expect((await h.B.post(`${MR}/${mr._id}/substitute`, body({ item: idOf(p2), itemModel: 'Paper', itemName: 'RF Duplex 280' }))).status).toBe(200);
    const sub = (await h.raw(mr)).items.find((l) => l.substituteOf);
    expect({ item: idOf(sub.item), model: sub.itemModel, unit: sub.unit, factor: sub.conversionFactor, stockUom: sub.stockUom, hsn: sub.hsnCode, qty: sub.quantity })
      .toEqual({ item: idOf(p2), model: 'Paper', unit: 'Ream', factor: 250, stockUom: 'Sheets', hsn: '4802', qty: 2 });
    await expectConsistent('substitute with its own master');
  });
});

// ================================================================================================ 6. rfqSentAt cleared
describe('6. A line sent back / taken back is no longer "sent for RFQ"', () => {
  test('sent back, stock covers it at the new approval: not shown as sent, no "Sent for RFQ" lock on Edit decisions', async () => {
    const { mr } = await jobCardMr([{ itemType: 'other', itemName: 'RF Sent glue', quantity: 10, unit: 'Kg' }]);
    expect((await h.sendFor(mr)).status).toBe(200);
    expect((await h.raw(mr)).items[0].rfqSentAt).toBeTruthy();
    // Stock arrives (free); the buyer sends the line back; the approver approves it again: stock covers it now
    await opening({ itemName: 'RF Sent glue', qty: 10 });
    expect((await h.sendBack(mr, ['RF Sent glue'])).status).toBe(200);
    expect((await h.raw(mr)).items[0].rfqSentAt || null).toBeNull();
    expect((await h.decide(mr, { 'RF Sent glue': { decision: 'approved' } })).status).toBe(200);
    const line = (await h.raw(mr)).items[0];
    expect({ pending: line.rfqSendPending, sentAt: line.rfqSentAt || null, toRfq: line.stockAtReview.toRfq }).toEqual({ pending: false, sentAt: null, toRfq: 0 });
    const locks = await h.B.ok.get(`${MR}/${mr._id}/decision-locks`);
    expect(locks.lines[0].locked).toBe('');
    // Its decision can be changed (it was never sent under this decision)
    expect((await h.editDecide(mr, { 'RF Sent glue': { decision: 'hold', reason: 'wait for the job date' } })).status).toBe(200);
  });

  test('undo send clears it as well', async () => {
    const mr = await h.approvedSent([['RF Undo tape', 10]]);
    expect((await h.raw(mr)).items[0].rfqSentAt).toBeTruthy();
    expect((await h.undoSend(mr, ['RF Undo tape'])).status).toBe(200);
    const line = (await h.raw(mr)).items[0];
    expect({ pending: line.rfqSendPending, sentAt: line.rfqSentAt || null }).toEqual({ pending: true, sentAt: null });
  });
});

// ================================================================================================ 7. review queue scope
describe('7. Review queue: an unknown reviewStatus is "all", never every MR', () => {
  test('reviewStatus=constructor / toString / hasOwnProperty do not list drafts', async () => {
    const draft = await h.draftMr([['RF Queue draft', 3]]);
    const rowsFor = async (reviewStatus) => listOf(await h.B.ok.get(`${MR}/review-queue`, { reviewStatus, search: draft.requisitionNo, limit: 50 }))
      .map((r) => r.requisitionNo);
    for (const reviewStatus of ['constructor', 'toString', 'hasOwnProperty', 'valueOf', 'all']) {
      // eslint-disable-next-line no-await-in-loop
      expect({ reviewStatus, rows: await rowsFor(reviewStatus) }).toEqual({ reviewStatus, rows: [] });
    }
    // Submitted: in review, listed under "all" and under the odd names alike
    expect((await h.submit(draft)).status).toBe(200);
    expect(await rowsFor('constructor')).toEqual([draft.requisitionNo]);
    expect(await rowsFor('pending')).toEqual([draft.requisitionNo]);
  });
});

// ================================================================================================ 9. earlier-RFQ money
describe('9. Earlier-RFQ panel: no money for an MR reader without the RFQ right', () => {
  test('MR reader sees suppliers, quotes and POs without rates / totals; an RFQ reader sees them', async () => {
    const { R: A, B, bin } = h;
    let seq = 0;
    const makeSupplier = async (name) => { seq += 1; return Supplier.create({ supplierName: `RF ${name} ${seq}`, gstRegistrationType: 'unregistered', state: 'Gujarat', status: 1, itemTypes: ['other'] }); };
    const sA = await makeSupplier('Board A');
    const sB = await makeSupplier('Board B');
    const mr = await A.ok.post(MR, {
      origin: 'advance_purchase', purpose: { category: 'safety_stock', text: 'buffer for the season' }, requestingDepartment: 'production', requiredDate: day(10),
      items: [{ itemType: 'other', itemName: 'RF White board', quantity: 100, unit: 'Kg' }],
    });
    await A.ok.post(`${MR}/${mr._id}/submit`);
    await B.ok.post(`${MR}/${mr._id}/approve`, { comment: 'approved in the test' });
    await B.post(`${MR}/${mr._id}/send-for-rfq`);
    const rfq = await A.ok.post('/inventory/rfq', {
      materialRequisition: mr._id, validUntil: day(5), suppliers: [sA, sB].map((s) => ({ supplier: idOf(s) })),
      items: [{ itemType: 'other', itemName: 'RF White board', quantity: 100, unit: 'Kg', mrItemIndex: 0 }],
    });
    await A.ok.post(`/inventory/rfq/${rfq._id}/send`, { sendVia: 'manual' });
    const quote = async (s, rate) => (await A.ok.post(`/inventory/rfq/${rfq._id}/quote`, {
      supplier: idOf(s), validUntil: day(30), freightCharges: 50, items: [{ rfqItemIndex: 0, itemName: 'RF White board', quotedQty: 100, unit: 'Kg', rate, gstPercent: 12, deliveryDays: 4 }],
    })).quote;
    const qA = await quote(sA, 10);
    await quote(sB, 11);
    await A.ok.post(`/inventory/rfq/${rfq._id}/select-quote`, { quoteId: idOf(qA) });
    const { purchaseOrder: po } = await A.ok.post(`/inventory/rfq/${rfq._id}/generate-po`);
    await A.ok.post(`/inventory/purchase-order/${po._id}/submit`);
    await A.ok.post(`/inventory/purchase-order/${po._id}/send-to-vendor`, { sendVia: 'manual' });
    const grn = await A.ok.post('/inventory/grn', { purchaseOrder: po._id, receiptDate: day(0), items: [{ poItemIndex: 0, receivedQty: 100, storageLocation: String(bin._id), batchNumber: 'RFWB' }] });
    await A.ok.post(`/inventory/grn/${grn._id}/submit-qc`);
    await A.ok.post(`/inventory/grn/${grn._id}/complete-qc`, { items: [{ itemIndex: 0, acceptedQty: 90, rejectedQty: 10, rejectionReasonCode: 'physical_damage' }] });
    const pr = listOf(await A.ok.get(`/inventory/purchase-return/by-grn/${grn._id}`)).find((r) => !['cancelled', 'closed'].includes(r.returnStatus));
    const decided = await A.ok.post(`/inventory/purchase-return/${pr._id}/decision`, { type: 'debit_note' });
    const urgentId = idOf(decided.urgentRequisition);

    const rfqReader = api(await makeUser({ name: 'RFQ reader', permissions: ['materialRequisition_read', 'vendorRFQ_read'] }));
    const mrReader = api(await makeUser({ name: 'MR reader', permissions: ['materialRequisition_read'] }));
    const full = await rfqReader.ok.get(`${MR}/${urgentId}/earlier-rfq`);
    expect(full.quotes).toHaveLength(2);
    expect(full.quotes[0]).toMatchObject({ grandTotal: expect.any(Number), freightCharges: 50 });
    expect(full.quotes[0].lines[0].rate).toBe(10); // cheapest first for those who see the money
    expect(full.after[0].totalAmount).toEqual(expect.any(Number));
    expect(full.after[0].lines[0].rate).toBe(10);
    expect(full.why.failedPo.rates[0].rate).toBe(10);

    const bare = await mrReader.ok.get(`${MR}/${urgentId}/earlier-rfq`);
    // Which RFQ, suppliers, quotes and POs there were ...
    expect(bare.rfq.rfqNumber).toBe(full.rfq.rfqNumber);
    expect(bare.suppliers).toHaveLength(2);
    expect(bare.quotes.map((q) => q.quoteNumber).sort()).toEqual(full.quotes.map((q) => q.quoteNumber).sort());
    expect(bare.after.map((p) => p.poNumber)).toEqual(full.after.map((p) => p.poNumber));
    expect(bare.quotes[0].lines[0]).toMatchObject({ quotedQty: 100, deliveryDays: 4 });
    // ... without their money
    const money = ['subtotal', 'totalGst', 'freightCharges', 'packingCharges', 'otherCharges', 'grandTotal', 'landedTotal'];
    bare.quotes.forEach((q) => {
      expect(money.filter((f) => q[f] !== undefined)).toEqual([]);
      q.lines.forEach((l) => expect(l.rate).toBeUndefined());
    });
    bare.after.forEach((p) => {
      expect(p.totalAmount).toBeUndefined();
      p.lines.forEach((l) => expect(l.rate).toBeUndefined());
    });
    expect(bare.why.failedPo.rates[0]).toEqual({ itemName: 'RF White board', unit: 'Kg' });
  });
});
