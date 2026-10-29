/**
 * Order-flow problems 1–4 (found 2026-10-29 by the order-flow test on the merged app, problem 1 also seen on a real
 * UAT order through our code). Through the API as the screens call it: Order → SOB → ArtWork → Job Sheet → Job Card.
 *  1. Update Quantity wrote the carton count into the Job Sheet's sheet count (the Job Card / MR then asked for
 *     16,000 sheets for 16,000 cartons at 6 UPS)
 *  2. On a repeat order (same artwork number), editing order Y changed order X's Job Sheet, Job Card and ArtWork
 *  3. Every Job Sheet save reset its Foils / Emboss records (what the foils team typed was lost); an artwork taken
 *     off the sheet had its record hard-deleted
 *  4. Deleting a Job Sheet deleted its Job Card even with an open MR (the Job Card's own delete refuses that)
 */
const mongoose = require('mongoose');
const db = require('../helpers/db');
const { api, makeUser } = require('../helpers/http');
const { Client, Product, Category, PaperType, OrderMode, InkAndChemical } = require('../../modules/master/models');
const Paper = require('../../modules/master/models/paper.model');

beforeAll(db.connect);
afterAll(db.disconnect);
jest.setTimeout(5 * 60 * 1000);

const MR = '/inventory/material-requisition';
const idOf = (v) => String(v?._id || v);
const front = () => ({ colors: { c: true, m: true, y: true, k: true, pantone: false }, pantoneInkCodes: [] });
const back = () => ({ colors: { c: false, m: false, y: false, k: false, pantone: false }, pantoneInkCodes: [] });
const blackOnly = () => ({ colors: { c: false, m: false, y: false, k: true, pantone: false }, pantoneInkCodes: [] });
const IMG = 'https://res.cloudinary.com/demo/image/upload/job-sheet-front.jpg';

let A; let m;
beforeAll(async () => {
  A = api(await makeUser({ name: 'Planner', superAdmin: true }));
  m = {
    client: await Client.create({ clientCode: 'OFX01', clientName: 'Flow Pharma Pvt Ltd', officeAddress: 'Ahmedabad', status: 1 }),
    product: await Product.create({ productName: 'Flow 500 mg Carton', status: 1 }),
    box: await Category.create({ name: 'Box', status: 1 }),
    artCard: await PaperType.create({ name: 'Art Card', status: 1 }),
    email: await OrderMode.create({ name: 'EMail', status: 1 }),
    paper: await Paper.create({ quality: 'Art Card', gsm: 300, mill: 'ITC', sizeWidth: '23', sizeLength: '36', stockUom: 'Sheets', hsnCode: '4810', purchaseRate: '9', status: 1 }),
  };
  for (const name of ['Cyan', 'Magenta', 'Yellow', 'Black']) {
    // eslint-disable-next-line no-await-in-loop
    await InkAndChemical.create({ materialName: `Process ${name}`, unitSymbol: 'Kg', stockUom: 'Kg', hsnCode: '3215', status: 1 });
  }
});

let seq = 0;
/** Order (complete) → SOB (complete) → ArtWork (complete). repeatOf: a repeat order with the same artwork number */
const orderToArtWork = async ({ tag, artWorkNumber, repeat = false, foils = false, emboss = false, processFields = true } = {}) => {
  seq += 1;
  const t = tag || `OF${seq}`;
  const created = await A.ok.post('/order-received', {
    date: new Date(Date.now() - 60e3).toISOString(), poDate: new Date(Date.now() - 864e5).toISOString(), orderMode: idOf(m.email),
    client: idOf(m.client), products: [idOf(m.product)], category: idOf(m.box), paperType: idOf(m.artCard), poNo: `PO-${t}`, gsm: 300,
    totalQuantity: 10000, deliveryAt: 'office', deliveryAtAddress: 'Ahmedabad', isBatchRequired: 'false',
    artWork: repeat ? 'repeat' : 'new', artWorkNumber: artWorkNumber || `AW-${t}`, extraNotes: 'carton',
  });
  const order = created.allCreated ? created.allCreated[0] : (Array.isArray(created) ? created[0] : created);
  await A.ok.patch(`/order-received/${idOf(order)}`, { orderReceivedStatus: 'complete' });
  const sobRes = await A.ok.get(`/sales-order-booking/by-order/${idOf(order)}`);
  const sob = Array.isArray(sobRes) ? sobRes[0] : sobRes;
  await A.ok.patch(`/sales-order-booking/${idOf(sob)}`, processFields ? {
    sizeInMm: '125x60x70', boxStyle: 'Crash Lock Bottom', artWork: repeat ? 'repeat' : 'new', printingFrontSide: front(), printingBackSide: back(),
    frontLamination: [], backLamination: [], foilsFrontSide: foils ? 'yes' : 'no', foilsFrontSideDetails: foils ? ['Gold'] : [], foilsBackSide: 'no',
    emboss: emboss ? 'yes' : 'no', dieCut: 'yes', cutting: 'yes', folding: 'yes', salesOrderBookingStatus: 'complete',
  } : { salesOrderBookingStatus: 'complete' });
  const awRes = await A.ok.get(`/art-work/by-sob/${idOf(sob)}`);
  const artWork = Array.isArray(awRes) ? awRes[0] : awRes;
  await A.ok.patch(`/art-work/${idOf(artWork)}`, { artWorkStatus: 'complete', sendForApproval: { status: 'no' }, correctionInformation: { correctionRequire: 'no', markAsFinalRevision: false } });
  return { order, sob: await A.ok.get(`/sales-order-booking/${idOf(sob)}`), artWork: await A.ok.get(`/art-work/${idOf(artWork)}`), t };
};
const rowOf = ({ sob, artWork }, { foils = false, emboss = false } = {}) => ({
  artWorkId: idOf(artWork), productId: idOf(m.product), sobNo: sob.sobNo, artWorkNo: artWork.artWorkNumber, clientName: m.client.clientName, poNo: sob.poNo,
  productName: m.product.productName, paper: 'Art Card', gsm: 300, ups: 6, orderQuantity: 10000, productionQty: 10000, pendingQty: 0,
  printingFrontSide: front(), printingBackSide: back(), frontPantoneInkCode: [], backPantoneInkCode: [], dieCut: 'yes', artWorkStatus: 'complete',
  ...(foils ? { frontFoils: 'yes', frontFoilsDetails: ['Gold'] } : {}), ...(emboss ? { emboss: 'yes' } : {}),
});
/** A complete Job Sheet (no Job Card) over these orders' artworks, 10,000 cartons each at 6 UPS */
const jobSheetOf = async (orders, opts = {}) => {
  seq += 1;
  const rows = orders.map((o) => rowOf(o, opts));
  const sheet = await A.ok.post('/job-sheet-preparation', {
    jobCardNo: `JC-OF-${seq}`, category: idOf(m.box), paperType: idOf(m.artCard), paperTypes: [idOf(m.artCard)], artWork: orders.map((o) => idOf(o.artWork)),
    jobPaperSize: '23x36', jobSheetQuantity: String(Math.ceil((10000 * rows.length) / (6 * rows.length))), quality: 'Art Card', mill: 'ITC',
    printingFrontSide: front(), printingBackSide: back(), frontImage: IMG, extraNotes: 'first notes', artWorkDetails: rows,
  });
  await A.ok.patch(`/job-sheet-preparation/${idOf(sheet)}`, { jobSheetStatus: 'complete' });
  return A.ok.get(`/job-sheet-preparation/${idOf(sheet)}`);
};
const jobCardOf = async (sheet) => {
  const made = await A.ok.post(`/job-sheet-preparation/create-job-card/${idOf(sheet)}`, {});
  return made.jobCard || made;
};
const raw = (collection, id) => mongoose.connection.collection(collection).findOne({ _id: new mongoose.Types.ObjectId(idOf(id)) });
const updateQuantity = (sob, newQuantity) => A.put(`/sales-order-booking/${idOf(sob)}/update-quantity`, { newQuantity, batches: [], reason: 'Client Change Request', remark: 'test' });

describe('problem 1: Update Quantity and the Job Sheet sheet count', () => {
  test('16,000 cartons at 6 UPS: the planned sheet keeps 1,667 sheets and shows 6,000 still to plan; Job Card and MR ask for sheets, not cartons', async () => {
    const o = await orderToArtWork();
    const sheet = await jobSheetOf([o]);
    expect(sheet.jobSheetQuantity).toBe('1667');

    const res = await updateQuantity(o.sob, 16000);
    expect(res.status).toBe(200);
    const after = await raw('jobsheetpreparations', sheet);
    expect(after.jobSheetQuantity).toBe('1667'); // was '16000' (the carton count)
    expect(after.artWorkDetails[0]).toMatchObject({ orderQuantity: 16000, productionQty: 10000, pendingQty: -6000, ups: 6 });

    const card = await jobCardOf(sheet);
    const jc = await raw('jobcardgenerates', card);
    expect(Number(jc.totalSheet)).toBe(1667); // was 16,000
    const mr = await A.ok.post(`${MR}/simple-from-job-card/${idOf(card)}`, {});
    const paper = (mr.items || []).find((l) => l.itemType === 'paper');
    expect(paper).toMatchObject({ quantity: 1667, unit: 'Sheets' }); // was 16,000 sheets
  });

  test('a sheet count typed by the planner is kept when production does not change', async () => {
    const o = await orderToArtWork();
    const sheet = await jobSheetOf([o]);
    await A.ok.patch(`/job-sheet-preparation/${idOf(sheet)}`, { jobSheetQuantity: '1700' });
    expect((await updateQuantity(o.sob, 12000)).status).toBe(200);
    expect((await raw('jobsheetpreparations', sheet)).jobSheetQuantity).toBe('1700');
  });
});

describe('problem 2: repeat orders share the artwork number', () => {
  test('editing order Y\'s SOB and its quantity changes only order Y, never order X\'s Job Sheet, Job Card or ArtWork', async () => {
    const X = await orderToArtWork({ artWorkNumber: 'AW-REPEAT-1' });
    const xSheet = await jobSheetOf([X]);
    const xCard = await jobCardOf(xSheet);
    const Y = await orderToArtWork({ artWorkNumber: 'AW-REPEAT-1', repeat: true, processFields: false });
    expect(Y.artWork.artWorkNumber).toBe(X.artWork.artWorkNumber);
    const rowsNow = async () => ({
      sheet: (await raw('jobsheetpreparations', xSheet)).artWorkDetails.map((r) => [r.sobNo, r.poNo, r.printingFrontSide?.colors]),
      card: (await raw('jobcardgenerates', xCard)).artWorkDetails.map((r) => [r.sobNo, r.poNo, r.printingFrontSide?.colors]),
    });
    const before = await rowsNow();
    expect(before.sheet[0][1]).toBe(X.sob.poNo);

    // Order Y's SOB: Process Selection → black only (the screen sends the whole SOB, with Y's PO number)
    await A.ok.patch(`/sales-order-booking/${idOf(Y.sob)}`, { printingFrontSide: blackOnly(), printingBackSide: back(), poNo: Y.sob.poNo });
    expect(await rowsNow()).toEqual(before); // was: X's rows took PO-<Y> and black only

    // Order Y's quantity → 7,777: Y's ArtWork follows, X's stays 10,000
    expect((await updateQuantity(Y.sob, 7777)).status).toBe(200);
    expect((await raw('artworks', Y.artWork)).totalQuantity).toBe(7777);
    expect((await raw('artworks', X.artWork)).totalQuantity).toBe(10000); // was 7,777
  });

  test('order X\'s own SOB edit still reaches its own Job Sheet and Job Card rows', async () => {
    const X = await orderToArtWork({ artWorkNumber: 'AW-REPEAT-2' });
    const xSheet = await jobSheetOf([X]);
    const xCard = await jobCardOf(xSheet);
    await A.ok.patch(`/sales-order-booking/${idOf(X.sob)}`, { printingFrontSide: blackOnly(), printingBackSide: back(), poNo: X.sob.poNo });
    expect((await raw('jobsheetpreparations', xSheet)).artWorkDetails[0].printingFrontSide.colors).toEqual(blackOnly().colors);
    expect((await raw('jobcardgenerates', xCard)).artWorkDetails[0].printingFrontSide.colors).toEqual(blackOnly().colors);
  });
});

describe('problem 3: Foils / Emboss records and Job Sheet saves', () => {
  const recordsOf = (collection, sheet) => mongoose.connection.collection(collection).find({ jobCardNo: new mongoose.Types.ObjectId(idOf(sheet)) }).toArray();

  test('a Job Sheet save keeps what the foils team entered (status, mode, description)', async () => {
    const o = await orderToArtWork({ foils: true });
    const sheet = await jobSheetOf([o], { foils: true });
    await A.ok.post(`/job-sheet-preparation/send-to-process-approval/${idOf(sheet)}`, { processType: 'foils' });
    const [foil] = await recordsOf('foils', sheet);
    expect(foil).toMatchObject({ foilsStatus: 'pending', modeFront: 'new', status: 1 });
    await A.ok.put(`/foils/${foil._id}`, { foilsFrontDesc: 'Gold foil on logo', foilsStatus: 'draft', modeFront: 'repeat' });

    await A.ok.patch(`/job-sheet-preparation/${idOf(sheet)}`, { extraNotes: 'changed only the notes' });
    const [after] = await recordsOf('foils', sheet);
    expect(String(after._id)).toBe(String(foil._id));
    expect(after).toMatchObject({ foilsFrontDesc: 'Gold foil on logo', foilsStatus: 'draft', modeFront: 'repeat', status: 1 }); // was '' / pending / new
  });

  test('an artwork taken off the sheet: its Foils record is cancelled with the reason (kept), the other keeps its entries', async () => {
    const one = await orderToArtWork({ foils: true });
    const two = await orderToArtWork({ foils: true });
    const sheet = await jobSheetOf([one, two], { foils: true });
    await A.ok.post(`/job-sheet-preparation/send-to-process-approval/${idOf(sheet)}`, { processType: 'foils' });
    const records = await recordsOf('foils', sheet);
    expect(records).toHaveLength(2);
    for (const r of records) {
      // eslint-disable-next-line no-await-in-loop
      await A.ok.put(`/foils/${r._id}`, { foilsFrontDesc: `typed for ${r.artWorkId}`, foilsStatus: 'draft' });
    }

    await A.ok.patch(`/job-sheet-preparation/${idOf(sheet)}`, { artWork: [idOf(one.artWork)], artWorkDetails: [rowOf(one, { foils: true })] });
    const after = await recordsOf('foils', sheet);
    expect(after).toHaveLength(2); // was 1: hard-deleted
    const removed = after.find((r) => String(r.artWorkId) === idOf(two.artWork));
    const kept = after.find((r) => String(r.artWorkId) === idOf(one.artWork));
    expect(removed).toMatchObject({ status: 3, foilsStatus: 'cancelled' });
    expect(removed.cancelReason).toMatch(/Artwork removed from Job Sheet/);
    expect(kept).toMatchObject({ status: 1, foilsStatus: 'draft', foilsFrontDesc: `typed for ${idOf(one.artWork)}` });
  });

  test('Emboss: a Job Sheet save keeps what the emboss team entered', async () => {
    const o = await orderToArtWork({ emboss: true });
    const sheet = await jobSheetOf([o], { emboss: true });
    await A.ok.post(`/job-sheet-preparation/send-to-process-approval/${idOf(sheet)}`, { processType: 'emboss' });
    const [rec] = await recordsOf('embosses', sheet);
    expect(rec).toMatchObject({ embossStatus: 'pending', mode: 'new' });
    await A.ok.put(`/emboss/${rec._id}`, { embossDesc: 'Blind emboss on brand name', mode: 'repeat' });
    await A.ok.patch(`/job-sheet-preparation/${idOf(sheet)}`, { extraNotes: 'changed only the notes' });
    const [after] = await recordsOf('embosses', sheet);
    expect(after).toMatchObject({ embossDesc: 'Blind emboss on brand name', mode: 'repeat', status: 1 });
  });
});

describe('problem 4: deleting a Job Sheet whose Job Card has an open MR', () => {
  test('refused while the MR is open (the Job Card and MR stay); allowed once the MR is cancelled; a deleted sheet is not deleted again', async () => {
    const o = await orderToArtWork();
    const sheet = await jobSheetOf([o]);
    const card = await jobCardOf(sheet);
    const mr = await A.ok.post(`${MR}/simple-from-job-card/${idOf(card)}`, {});

    const refused = await A.delete(`/job-sheet-preparation/${idOf(sheet)}`, { reason: 'test' });
    expect(refused.status).toBe(400);
    expect(refused.body.message).toMatch(new RegExp(`${mr.requisitionNo}.*then delete the Job Sheet`));
    expect((await raw('jobsheetpreparations', sheet)).status).toBe(1);
    expect((await raw('jobcardgenerates', card)).status).toBe(1); // was 2: deleted with its MR open

    await A.ok.post(`${MR}/${mr._id}/cancel`, { reason: 'job dropped' });
    expect((await A.delete(`/job-sheet-preparation/${idOf(sheet)}`, { reason: 'test' })).status).toBeLessThan(300);
    expect((await raw('jobsheetpreparations', sheet)).status).toBe(2);
    expect((await raw('jobcardgenerates', card)).status).toBe(2);
    expect((await A.delete(`/job-sheet-preparation/${idOf(sheet)}`, { reason: 'again' })).status).toBe(404);
  });
});
