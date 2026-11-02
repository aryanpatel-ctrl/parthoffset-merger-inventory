/**
 * The Job Card form's Save with a Job Card Status picked (reported 2026-11-02: "This Job Card is already complete" on
 * completing a card). The server's save applies the status itself, once: Complete with the edit right (as the
 * Complete action), a stock verification only with the verify-stock right (as that action). The screen no longer
 * calls the action again after an edit, because a second Complete is refused. Built on the real factory flow (Order →
 * SOB → ArtWork → Job Sheet → Job Card), as the order-increase suite does.
 */
const db = require('../helpers/db');
const { api, makeUser } = require('../helpers/http');
const { build, idOf, rowsOf, models } = require('../break/mr/setup');
const { Client, Product, Category, PaperType, OrderMode, InkAndChemical } = require('../../modules/master/models');
const Paper = require('../../modules/master/models/paper.model');

beforeAll(db.connect);
afterAll(db.disconnect);
jest.setTimeout(10 * 60 * 1000);

let h; let masters;
beforeAll(async () => {
  h = await build();
  masters = {
    client: await Client.create({ clientCode: 'JCS01', clientName: 'Status Pharma Pvt Ltd', officeAddress: 'Ahmedabad', status: 1 }),
    product: await Product.create({ productName: 'Status 500 mg Carton', status: 1 }),
    box: await Category.create({ name: 'Box', status: 1 }),
    artCard: await PaperType.create({ name: 'Art Card', status: 1 }),
    email: await OrderMode.create({ name: 'Email', status: 1 }),
    paper: await Paper.create({ quality: 'Art Card', gsm: 300, mill: 'ITC', sizeWidth: '23', sizeLength: '36', stockUom: 'Sheets', hsnCode: '4810', purchaseRate: '9', status: 1 }),
  };
  for (const name of ['Cyan', 'Magenta', 'Yellow', 'Black']) {
    // eslint-disable-next-line no-await-in-loop
    await InkAndChemical.create({ materialName: `Process ${name}`, unitSymbol: 'Kg', stockUom: 'Kg', hsnCode: '3215', status: 1 });
  }
});

let seq = 0;
const jobCard = async () => {
  seq += 1;
  const tag = `JCS${seq}`;
  const A = h.R;
  const created = await A.ok.post('/order-received', {
    date: new Date(Date.now() - 60e3).toISOString(), orderMode: idOf(masters.email), client: idOf(masters.client), products: [idOf(masters.product)],
    category: idOf(masters.box), paperType: idOf(masters.artCard), poNo: `JCS/PO/${tag}`, poDate: new Date(Date.now() - 864e5).toISOString(),
    gsm: 300, totalQuantity: 10000, deliveryAt: 'office', deliveryAtAddress: 'Status Pharma, Ahmedabad', isBatchRequired: 'false',
    artWorkNumber: `AW-${tag}`, extraNotes: 'carton',
  });
  const order = Array.isArray(created) ? created[0] : created;
  await A.ok.patch(`/order-received/${idOf(order)}`, { orderReceivedStatus: 'complete' });
  const sobRes = await A.ok.get(`/sales-order-booking/by-order/${idOf(order)}`);
  const sob = rowsOf(sobRes)[0] || sobRes;
  const front = { colors: { c: true, m: true, y: true, k: true, pantone: false }, pantoneInkCodes: [] };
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
    jobCardNo: `JC-ST-${4000 + seq}`, category: idOf(masters.box), paperType: idOf(masters.artCard), artWork: [idOf(artWork)],
    jobPaperSize: '23x36', jobSheetQuantity: '1663', quality: 'Art Card', mill: 'ITC', totalSheet: 1750, wastage: 87,
    printingFrontSide: front, printingBackSide: back,
    frontImage: 'https://res.cloudinary.com/demo/image/upload/job-sheet-front.jpg',
    artWorkDetails: [{
      productId: idOf(masters.product), sobNo: sob.sobNo, artWorkNo: `AW-${tag}`, clientName: masters.client.clientName, poNo: `JCS/PO/${tag}`,
      productName: masters.product.productName, paper: 'Art Card', gsm: 300, ups: 6, orderQuantity: 10000, productionQty: 10000, pendingQty: 0,
      printingFrontSide: front, printingBackSide: back, frontPantoneInkCode: [], backPantoneInkCode: [], artWorkStatus: 'complete',
    }],
  });
  await A.ok.patch(`/job-sheet-preparation/${idOf(sheet)}`, { jobSheetStatus: 'complete' });
  const made = await A.ok.post(`/job-sheet-preparation/create-job-card/${idOf(sheet)}`, {});
  return idOf(made.jobCard || made);
};
const statusOf = async (id) => (await models.JobCardGenerate.findById(id).lean()).jobCardStatus;
// The form's Save: the card's sheet figures with the status picked
const save = async (who, id, jobCardStatus, extra = {}) => {
  const card = await models.JobCardGenerate.findById(id).lean();
  return who.put(`/job-card-generate/${id}`, { jobSheetQuantity: card.jobSheetQuantity, paperCut: card.paperCut || 1, wastage: card.wastage || 0, jobCardStatus, ...extra });
};

describe('Job Card Status picked on the form, then Save', () => {
  test('Complete: the save completes the card once; a second Complete (what the screen used to send) is refused', async () => {
    const id = await jobCard();
    expect(await statusOf(id)).toBe('pending');
    const res = await save(h.R, id, 'complete');
    expect(res.status).toBe(200);
    expect(await statusOf(id)).toBe('complete');
    const again = await h.R.put(`/job-card-generate/${id}/complete`, {});
    expect(again.status).toBe(400);
    expect(again.body.message).toBe('This Job Card is already complete');
    expect(await statusOf(id)).toBe('complete');
  });

  test('Complete needs only the edit right (as the Complete action)', async () => {
    const id = await jobCard();
    const editor = api(await makeUser({ name: 'Editor', permissions: ['jobcardgenerate_read', 'jobcardgenerate_update'] }));
    expect((await save(editor, id, 'complete')).status).toBe(200);
    expect(await statusOf(id)).toBe('complete');
  });

  test('Stock Available needs the verify-stock right (as the Verify Stock action): refused without it, nothing changed', async () => {
    const id = await jobCard();
    const editor = api(await makeUser({ name: 'Editor', permissions: ['jobcardgenerate_read', 'jobcardgenerate_update'] }));
    const refused = await save(editor, id, 'stock_available');
    expect(refused.status).toBe(403);
    expect(refused.body.message).toBe('You do not have permission to verify stock on a Job Card');
    expect(await statusOf(id)).toBe('pending');

    const store = api(await makeUser({ name: 'Store', permissions: ['jobcardgenerate_read', 'jobcardgenerate_update', 'jobcardgenerate_stock_update'] }));
    expect((await save(store, id, 'stock_available')).status).toBe(200);
    expect(await statusOf(id)).toBe('stock_available');
  });

  test('Stock Shortfall through the save keeps the filled rows only (the form also sends its blank row)', async () => {
    const id = await jobCard();
    const row = { itemType: 'paper', item: idOf(masters.paper), itemName: 'Art Card 300', required: 1750, available: 1000, shortfall: 750, unit: 'Sheets' };
    const blank = { itemType: '', item: null, itemName: '', required: '', available: '', shortfall: '', unit: '' };
    const res = await save(h.R, id, 'stock_shortfall', { shortfallItems: [row, blank] });
    expect(res.status).toBe(200);
    const card = await models.JobCardGenerate.findById(id).lean();
    expect(card.jobCardStatus).toBe('stock_shortfall');
    expect(card.shortfallItems).toHaveLength(1);
    expect(String(card.shortfallItems[0].item)).toBe(idOf(masters.paper));
    expect(card.shortfallItems[0].shortfall).toBe(750);
    // Only blank rows: no shortfall named, refused as before
    const other = await jobCard();
    const none = await save(h.R, other, 'stock_shortfall', { shortfallItems: [blank] });
    expect(none.status).toBe(400);
    expect(none.body.message).toBe('At least one shortfall item is required when status is stock_shortfall');
  });
});
